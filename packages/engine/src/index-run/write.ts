// The write stage: one merge-filesystem op, then the code tier in its fixed order (each walked file's
// replace-file, the manifests, the kept error FILEs, the delete-files), then the mark-stale of a failed
// pass, through every sink with a session and to a NullGraphStore without one.

import type { WorkspacePath } from '@cpg/model';
import { toWriteOp, type EdgeRow, type NodeRow, type WriteOp, type WriteReceipt } from '@cpg/store';
import { attachSourceFile, errorFileOp, errorReason, type ReplaceFileOp } from '../code-tier';
import { isNpmManifest, npmManifestOp } from '../manifests';
import { createNullGraphStore } from '../null-graph-store';
import { attachPackageImports } from '../package-imports';
import { pypiManifestOp } from '../pyproject-manifest';
import {
  failureMarks,
  passFailure,
  type ResolvedFile,
  type ResolvePassOutcome,
} from '../resolve-pass';
import { filesystemTier, type FilesystemTier } from '../walker/filesystem-tier';
import type { ProjectConfiguration } from './configuration';
import type { CodeTierEntry, IndexContext, IndexDeps } from './context';
import type { JudgedFiles } from './judge';
import { heldCodeFromPayload, keptPaths, readStored, removalsOf, type KeptError } from './stored';
import type { WalkedWorkspace } from './walk';

/* oxlint-disable no-await-in-loop -- each write is awaited before the next (write order) */

/** What the stages before the writes found. */
export interface IndexStages {
  readonly walked: WalkedWorkspace;
  readonly configuration: ProjectConfiguration;
  readonly judged: JudgedFiles;
  readonly pass: ResolvePassOutcome;
}

/** What the writes did. */
export interface WrittenGraph {
  nodesWritten: number;
  edgesWritten: number;
  /** Each covered file's counts, for its report entry. */
  readonly fileCounts: Map<WorkspacePath, { readonly nodes: number; readonly edges: number }>;
  /** `IndexRun.heldCode`; empty for a dry run. */
  readonly heldCode: Map<WorkspacePath, readonly string[]>;
}

/** The code tier's writes of one run. */
interface CodeWrites {
  readonly write: (op: WriteOp) => Promise<WriteReceipt>;
  /** BMO-186: asked once, before the run's first write; '' when no replace-file will carry it. */
  readonly build: string;
  readonly written: WrittenGraph;
  /** The seq of the last replace-file or delete-file. */
  lastCodeSeq: number | undefined;
  /** Each replace-file the store applied, with the ids it holds for the file ([]: no code). */
  readonly appliedReplaces: {
    readonly file: WorkspacePath;
    readonly ids: readonly string[];
  }[];
}

/**
 * Turns a walked filesystem tier into ONE `merge-filesystem` WriteOp, carrying `removals` for any
 * stale store paths to drop before upserting (decision 77; empty on dry runs).
 */
function toMergeFilesystemOp(
  tier: FilesystemTier,
  removals: readonly WorkspacePath[] = [],
): WriteOp {
  const directories: NodeRow[] = [];
  const files: NodeRow[] = [];
  const byId = new Map<string, NodeRow>();

  for (const node of tier.nodes) {
    const path = node.data?.['path'];
    if (typeof path !== 'string') continue;
    if (node.type !== 'DIRECTORY' && node.type !== 'FILE') continue;
    const row: NodeRow = { label: node.type, key: path, properties: { ...node.data } };
    if (node.type === 'DIRECTORY') directories.push(row);
    else files.push(row);
    byId.set(node.id, row);
  }

  const links: EdgeRow[] = [];
  for (const edge of tier.edges) {
    if (edge.type !== 'HAS_ENTRY') continue;
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (from === undefined || to === undefined) continue;
    links.push({
      type: 'HAS_ENTRY',
      fromLabel: 'DIRECTORY',
      fromKey: from.key,
      toLabel: to.label,
      toKey: to.key,
      properties: {},
    });
  }

  return { kind: 'merge-filesystem', directories, files, links, moves: [], removals };
}

function countReceipt(written: WrittenGraph, receipt: WriteReceipt): void {
  written.nodesWritten += receipt.nodesWritten;
  written.edgesWritten += receipt.edgesWritten;
}

/** Writes and counts one replace-file or delete-file. */
async function writeCode(
  writes: CodeWrites,
  op: Extract<WriteOp, { readonly kind: 'replace-file' | 'delete-file' }>,
): Promise<WriteReceipt> {
  const receipt = await writes.write(op);
  writes.lastCodeSeq = op.seq;
  countReceipt(writes.written, receipt);
  return receipt;
}

/** Writes one replace-file; applied, `ids` are what the store now holds for the file. */
async function writeReplace(
  writes: CodeWrites,
  op: ReplaceFileOp,
  file: WorkspacePath,
  ids: () => readonly string[],
): Promise<void> {
  const receipt = await writeCode(writes, op);
  if (receipt.applied) writes.appliedReplaces.push({ file, ids: ids() });
}

/** One covered file: its extraction with the pass's edges, or its error FILE. */
async function writeCovered(
  deps: IndexDeps,
  ctx: IndexContext,
  { configuration, pass }: IndexStages,
  writes: CodeWrites,
  { file: { path, revision_id }, result }: CodeTierEntry,
): Promise<void> {
  const { fileCounts } = writes.written;
  if (result.kind === 'failed') {
    const seq = deps.memory.nextWriteSeq();
    const reason = errorReason(result.code, result.message);
    await writeReplace(
      writes,
      errorFileOp(path, revision_id, seq, reason, writes.build),
      path,
      () => [],
    );
    fileCounts.set(path, { nodes: 0, edges: 0 });
    return;
  }
  if (result.kind !== 'extracted') return;
  const resolved: ResolvedFile | undefined =
    pass.kind === 'resolved' ? pass.files.get(path) : undefined;
  const seq = deps.memory.nextWriteSeq();
  const sourced = attachSourceFile(
    toWriteOp(resolved?.file ?? result.file, resolved?.resolved ?? [], seq, writes.build),
  );
  const op = attachPackageImports(sourced.op, configuration.packageScope);
  if (!sourced.attached) {
    ctx.warnings.push(`code tier: ${path}: no MODULE, so no SOURCE_FILE edge`);
  }
  await writeReplace(writes, op, path, () => result.file.nodes.map((node) => node.id));
  fileCounts.set(path, { nodes: result.file.nodes.length, edges: op.edges.length });
}

/** Schema version 15 (ND-17): each walked manifest is one replace-file, an error one over the row limit. */
async function writeManifests(
  deps: IndexDeps,
  ctx: IndexContext,
  { manifestFiles, tsProject }: ProjectConfiguration,
  writes: CodeWrites,
): Promise<void> {
  for (const file of manifestFiles) {
    const seq = deps.memory.nextWriteSeq();
    const made = isNpmManifest(file.path)
      ? npmManifestOp(
          file.path,
          file.revision_id,
          ctx.configTexts.get(file.path),
          tsProject.packageJsons.get(file.parent === '.' ? '' : file.parent),
          seq,
          writes.build,
        )
      : pypiManifestOp(
          file.path,
          file.revision_id,
          ctx.pyprojectTexts.get(file.path),
          seq,
          writes.build,
        );
    const { op, warning } = deps.rowLimit.fitManifest(made);
    if (warning !== undefined) ctx.warnings.push(warning);
    await writeReplace(writes, op, file.path, () =>
      warning === undefined ? [op.nodes[0]?.key ?? ''] : [],
    );
  }
}

/** Loop 13 decisions 560, 562: one mark-stale for what a failed pass, or each failed file, left; if any. */
async function markUnresolved(
  deps: IndexDeps,
  pass: ResolvePassOutcome,
  writes: CodeWrites,
): Promise<void> {
  const files =
    pass.kind === 'failed'
      ? pass.unresolved.map((file) => ({ file, stale_reason: passFailure(pass.message) }))
      : failureMarks(pass.failedFiles);
  if (files.length === 0) return;
  const op: WriteOp = { kind: 'mark-stale', seq: deps.memory.nextWriteSeq(), files };
  countReceipt(writes.written, await writes.write(op));
}

/** Every code-tier write of the run, in write order. */
async function writeCodeTier(
  deps: IndexDeps,
  ctx: IndexContext,
  stages: IndexStages,
  writes: CodeWrites,
  keptErrors: readonly KeptError[],
  deletes: readonly WorkspacePath[],
): Promise<void> {
  for (const entry of ctx.codeResults) await writeCovered(deps, ctx, stages, writes, entry);
  await writeManifests(deps, ctx, stages.configuration, writes);
  for (const kept of keptErrors) {
    const seq = deps.memory.nextWriteSeq();
    const reason = `unreadable: ${kept.reason}`;
    const op = errorFileOp(kept.path, kept.revision, seq, reason, writes.build);
    await writeReplace(writes, op, kept.path, () => []);
  }
  for (const file of deletes) {
    await writeCode(writes, { kind: 'delete-file', file, seq: deps.memory.nextWriteSeq() });
  }
  await markUnresolved(deps, stages.pass, writes);
}

/** No session: nothing stored is read or removed, and a NullGraphStore takes the writes. */
async function writeDryRun(
  deps: IndexDeps,
  ctx: IndexContext,
  stages: IndexStages,
  written: WrittenGraph,
): Promise<void> {
  const covered = ctx.codeResults.length > 0 || stages.configuration.manifestFiles.length > 0;
  const build = covered ? await deps.runExtractBuild() : '';
  const op = toMergeFilesystemOp(filesystemTier(stages.walked.result));
  const nullStore = createNullGraphStore();
  await nullStore.open();
  try {
    countReceipt(written, await nullStore.write(op));
    const writes: CodeWrites = {
      write: (nextOp) => nullStore.write(nextOp),
      build,
      written,
      lastCodeSeq: undefined,
      appliedReplaces: [],
    };
    await writeCodeTier(deps, ctx, stages, writes, [], []);
  } finally {
    await nullStore.close();
  }
}

/** Each deleted file is forgotten; each applied replace-file holds its ids, or nothing for none. */
function advanceHeldCode(
  heldCode: Map<WorkspacePath, readonly string[]>,
  deletes: readonly WorkspacePath[],
  { appliedReplaces }: CodeWrites,
): void {
  for (const file of deletes) {
    heldCode.delete(file);
  }
  for (const { file, ids } of appliedReplaces) {
    if (ids.length > 0) {
      heldCode.set(file, ids);
    } else {
      heldCode.delete(file);
    }
  }
}

/** With a session: what is stored is read first, then every sink takes each write in order. */
async function writeSession(
  deps: IndexDeps,
  ctx: IndexContext,
  stages: IndexStages,
  written: WrittenGraph,
): Promise<void> {
  const { walked, configuration, pass } = stages;
  const stored = await readStored(deps);
  const storedCode = new Set<string>(
    stored.states.filter((state) => state.nodeCount > 0).map((state) => state.file),
  );
  const removals = removalsOf(stored, walked);
  const kept = keptPaths(deps, stored, walked);
  const covered =
    ctx.codeResults.length > 0 || kept.errors.length > 0 || configuration.manifestFiles.length > 0;
  const build = covered ? await deps.runExtractBuild() : '';
  const tier = filesystemTier({
    files: [...walked.result.files, ...kept.files],
    directories: [...walked.result.directories, ...kept.directories],
  });
  countReceipt(written, await deps.writeAll(toMergeFilesystemOp(tier, removals)));
  const { heldCode } = written;
  for (const [file, ids] of heldCodeFromPayload(stored.payload)) {
    heldCode.set(file, ids);
  }
  const deletes = removals.filter((file) => heldCode.has(file) || storedCode.has(file));
  const writes: CodeWrites = {
    write: deps.writeAll,
    build,
    written,
    lastCodeSeq: undefined,
    appliedReplaces: [],
  };
  await writeCodeTier(deps, ctx, stages, writes, kept.errors, deletes);
  advanceHeldCode(heldCode, deletes, writes);
  deps.recordPass(pass, writes.lastCodeSeq);
}

export async function writeGraph(
  deps: IndexDeps,
  ctx: IndexContext,
  stages: IndexStages,
): Promise<WrittenGraph> {
  const written: WrittenGraph = {
    nodesWritten: 0,
    edgesWritten: 0,
    fileCounts: new Map(),
    heldCode: new Map(),
  };
  if (ctx.req.session === null) await writeDryRun(deps, ctx, stages, written);
  else await writeSession(deps, ctx, stages, written);
  return written;
}
