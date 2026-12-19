// CpgEngine.watch (U4.2.1 part a, BMO-60; controller decisions 59-63): index, then a @cpg/watch
// session seeded from the walk, each batch written as one merge-filesystem op, and the C-CLI
// WatchEvent stream. The CLI verb is part b. Sprint 26 (decisions 81, 82): each batch event carries
// one GraphDelta per change, built from the op, and the watch's one graph seq. U6a.3-3 (BMO-43 part
// 3; controller decisions 102 and the reversal of 110): each batch also writes the code tier
// (delete-file, merge-filesystem, replace-file) and carries one `producer: 'code'` delta per code write.

import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import { join } from 'node:path';
import {
  isWorkspacePath,
  makeNodeId,
  WORKSPACE_ROOT,
  type GraphDelta,
  type GraphEdge,
  type GraphNode,
  type WorkspacePath,
} from '@cpg/model';
import type { ResolveBatch, TsProjectConfig } from '@cpg/resolve';
import { toWriteOp, type EdgeRow, type NodeRow, type WriteOp, type WriteReceipt } from '@cpg/store';
import {
  createWatchSession,
  type EntryKind,
  type NormalizedChange,
  type TimerApi,
  type WatchBackend,
  type WatchError,
  type WatchSession,
  type ChangeBatch,
  type WatchSink,
} from '@cpg/watch';
import {
  attachSourceFile,
  errorFileOp,
  errorReason,
  failureWarnings,
  type CodeTier,
  type CodeTierFailure,
  type ReplaceFileOp,
} from './code-tier';
import {
  compactFile,
  rebuildReplaceFile,
  sliceMismatch,
  type FileSlice,
  type HeldFile,
} from './held-files';
import type {
  IndexProgress,
  IndexReport,
  IndexRequest,
  WatchEvent,
  WatchFailure,
  WatchRequest,
} from './port';
import { ReadIndex, type FileReads } from './cascade';
import type { ValidatedFiles } from './python-validity';
import { isPythonProjectFile } from './python-projects';
import { isPyprojectFile, type PythonTargets } from './python-versions';
import type { ResolvePassOptions, ResolvePassOutcome } from './resolve-pass';
import {
  buildTsProject,
  decodeConfigText,
  isTsProjectFile,
  tsProjectWarnings,
  unreadLinkerFiles,
  type LinkerWalk,
} from './ts-project';
import { isNpmManifest, npmManifestOp } from './manifests';
import { attachPackageImports, packageScopeOf, type PackageScope } from './package-imports';
import { pypiManifestOp } from './pyproject-manifest';
import { ambientExclude, DAMAGED_AUGMENTATION } from './ambient';
import { createAdmission } from './walker/admission';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from './walker/defaults';
import { filesystemTier } from './walker/filesystem-tier';
import type { WalkedDirectory, WalkedFile, WalkResult } from './walker/walker';
import { createWatchProbe, lookLinkerFile, type NodeWatchProbe } from './watch-probe';

/** What `index()` computed: its report, the walk it wrote, and the code tier it left held. */
export interface IndexRun {
  readonly report: IndexReport;
  readonly walk: WalkResult;
  /**
   * The code tier's file-owned node ids per file, as the store holds them after this index
   * (controller decision 102: the watch's HeldCode starts from it). With a session: from the one
   * store read index() already makes (decision 77), every node whose label is file-owned and whose
   * `data.file` is a string, grouped by that file in payload order; then each delete-file this index
   * wrote forgets its file, and each replace-file whose first receipt is `applied` holds its file's
   * NodeElement ids (`ExtractedFile.nodes`, in order). A file with no ids is absent. A dry run, or an
   * index interrupted before it wrote: empty.
   */
  readonly heldCode: ReadonlyMap<WorkspacePath, readonly string[]>;
  /** The `reported` set `failureWarnings` left after this index's code-tier warnings. */
  readonly reportedFailures: ReadonlySet<string>;
  /**
   * Each extracted file in its compact held form (`compactFile`), by path, in codeResults order
   * (BMO-157: seeds the watch's held files for batch resolve passes, keeping no extraction's nodes
   * or full edges). Empty for a dry run or an interrupted run.
   */
  readonly heldFiles: ReadonlyMap<WorkspacePath, HeldFile>;
  /**
   * The ResolveBatch applied to each file by the index's resolve pass (`pass.batches` when it
   * resolved, else empty; empty for an interrupted run). Seeds the watch's held batches.
   */
  readonly resolved: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /**
   * U7.1.1: the index's resolve pass's `reads` (each file's recorded queries) when it resolved;
   * absent or undefined otherwise (an interrupted run, a failed pass, an untracked read). Seeds the
   * watch's held reads; without it the watch's first resolve pass resolves every held file whole.
   */
  readonly reads?: ReadonlyMap<WorkspacePath, FileReads> | undefined;
  /**
   * The walk's configuration files (sprint 87, controller decision 214 (a)): every walked path that
   * `isTsProjectFile` accepts, mapped to `decodeConfigText` of the bytes the walk read, in walk order;
   * the input of the index's `buildTsProject`. Empty for an interrupted run. Seeds the watch's held
   * configuration.
   */
  readonly configTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  /**
   * The root linker files present on disk that the walk did not read (sprint W1, controller decision
   * 349b (a)), each mapped to its reason: `unreadLinkerFiles`' result, the index's `buildTsProject`'s
   * `unread`. Empty for an interrupted run. Seeds the watch's held configuration with `configTexts`.
   */
  readonly configUnread: ReadonlyMap<WorkspacePath, string>;
  /**
   * Schema version 15 (ND-17, U5b): each walked pyproject.toml's text (`undefined` when unreadable),
   * for the Python half of the package scope; and (BMO-258) each walked setup.cfg's, for what the
   * Python projects ship (`isPythonProjectFile`). Empty for an
   * interrupted run.
   */
  readonly pyprojectTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  /**
   * BMO-191 (PV1a): the Python targets of the index, `buildPythonTargets(the walk's pyproject texts,
   * config.pythonRequiresPython)`, interrupted or not. The watch judges every batch against them.
   */
  readonly pythonTargets: PythonTargets;
  /**
   * BMO-237 (decision 428): the augmentation channel of each source `.d.ts` the index read (see
   * readAmbient), by path; no node was written for any. Empty for an interrupted run. Seeds the
   * watch's held ambient files.
   */
  readonly ambient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  /** The walk's revision_id of each source `.d.ts` it read, to seed the watch session (decision 428). */
  readonly ambientRevisions: ReadonlyMap<WorkspacePath, string>;
}

/** What `runWatch` takes from createEngine. */
export interface WatchDeps {
  /** `index()`'s own code (decision 60): the walk, the one op through every sink, the report. */
  readonly runIndex: (
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
  ) => Promise<IndexRun>;
  /** `index()`'s write: every sink in order, one after another; resolves with the first's receipt. */
  readonly write: (op: WriteOp) => Promise<WriteReceipt>;
  /** The registry's language for a path, as the walk uses it. */
  readonly languageOf: (path: string) => string | undefined;
  readonly backend: WatchBackend;
  /** The one clock: `WatchEvent.at`, the session's `clock.settledAt`, and the write's end (T3). */
  readonly now: () => number;
  /** The session's timers (debounce, retry backoff). Default: the global ones. */
  readonly timers?: TimerApi;
  /** `index()`'s code tier (one ParseService per engine): each batch runs it (decision 102). */
  readonly codeTier: CodeTier;
  /**
   * BMO-191 (PV1a): judges a batch's extracted Python files (`validateFiles` over the watch's one
   * validator; EngineDeps.locatePython says when and how). Absent: the watch judges nothing.
   */
  readonly validatePython?: (
    targets: PythonTargets,
    files: readonly { readonly file: ExtractedFile; readonly bytes: Uint8Array }[],
  ) => Promise<ValidatedFiles>;
  /** The store's write seq (decision 98a): every replace-file and delete-file takes the next. */
  readonly nextWriteSeq: () => number;
  /**
   * BMO-186 (C-STORE INV-30): the engine's extractBuild. The session asks it right before each
   * replace-file it writes (a saved file's, an error FILE's, or a dependent's or drained file's
   * rebuild), and that replace-file carries its answer; a rejection fails that batch or drain step
   * as a throw from `write` does (a batch is retried whole).
   */
  readonly extractBuild: () => Promise<string>;
  /**
   * Runs one resolve pass over `files`, reusing `held` for files not named in `resolve` (U6c.2a),
   * its links given `tsProject` (sprint 87), and, when `cascade` is given, resolving whole only the
   * held files its index says a changed answer reaches (U7.1.1: `ResolvePassOptions.cascade`).
   * `extra` (U7.1.1 part 2, controller decision 264) is `ResolvePassOptions.stale` and `.budget`,
   * passed through as given.
   */
  readonly resolvePass: (
    files: readonly (ExtractedFile | HeldFile)[],
    held: ReadonlyMap<WorkspacePath, ResolveBatch>,
    resolve: ReadonlySet<WorkspacePath>,
    tsProject: TsProjectConfig,
    cascade?: {
      readonly index: ReadIndex;
      readonly before: ReadonlyMap<WorkspacePath, HeldFile | undefined>;
    },
    extra?: Pick<ResolvePassOptions, 'stale' | 'budget' | 'ambient' | 'projects'>,
  ) => Promise<ResolvePassOutcome>;
  /** The built-in memory store's `readFile` (BMO-157): reads a dependent's slice before rebuilding its replace-file. */
  readonly readFile: (file: WorkspacePath) => Promise<FileSlice>;
  /** Records the batch's resolve outcome and its last code-tier write seq for `verify()` (U6c.2a). */
  readonly recordResolve: (outcome: ResolvePassOutcome, throughSeq: number) => void;
}

/**
 * After a configuration change (decisions 470 (e) and 473): builds with a fresh `wanted` set and
 * reads into `texts` each wanted path the texts lack that is a file the walk admits and does not
 * ignore, until none is new (a refused path is looked at once). Returns the final wanted set;
 * undefined when `stopped()` holds after an await.
 */
async function readNewExtends(
  texts: Map<WorkspacePath, string | undefined>,
  root: string,
  unread: ReadonlyMap<WorkspacePath, string>,
  probe: NodeWatchProbe,
  walk: LinkerWalk,
  stopped: () => boolean,
): Promise<ReadonlySet<WorkspacePath> | undefined> {
  const tried = new Set<WorkspacePath>();
  for (;;) {
    const wanted = new Set<WorkspacePath>();
    buildTsProject(texts, root, unread, wanted);
    const fresh = [...wanted].filter((path) => !texts.has(path) && !tried.has(path));
    if (fresh.length === 0) return wanted;
    for (const path of fresh) {
      tried.add(path);
      // oxlint-disable-next-line no-await-in-loop -- one path at a time, as the surrounding reads
      const look = await lookLinkerFile(probe, path);
      if (stopped()) return undefined;
      if (look?.kind !== 'file' || walk.ignored(path)) continue;
      if (walk.check(path, look.sizeBytes) !== 'admitted') continue;
      let text: string | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        text = decodeConfigText(await probe.read(path));
      } catch {
        text = undefined;
      }
      if (stopped()) return undefined;
      texts.set(path, text);
    }
  }
}

function parentOf(path: WorkspacePath): WorkspacePath {
  const slash = path.lastIndexOf('/');
  if (slash === -1) return WORKSPACE_ROOT;
  const parent = path.slice(0, slash);
  return isWorkspacePath(parent) ? parent : WORKSPACE_ROOT;
}

function isWatchError(value: unknown): value is WatchError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'message' in value &&
    typeof value.message === 'string' &&
    'fatal' in value &&
    typeof value.fatal === 'boolean'
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toFailure(error: unknown, root: string): WatchFailure {
  if (isWatchError(error)) {
    return {
      kind: 'workspace',
      path: typeof error.path === 'string' ? error.path : root,
      message: `${error.code}: ${error.message}`,
    };
  }
  return { kind: 'engine-rejected', message: errorMessage(error) };
}

type Stop =
  | { readonly reason: 'signal' }
  | { readonly reason: 'error'; readonly failure: WatchFailure };

/** A WatchEvent before the emitter stamps its `seq` and `at`. */
type WatchEventBody = WatchEvent extends infer E
  ? E extends WatchEvent
    ? Omit<E, 'seq' | 'at'>
    : never
  : never;

const noop = (): void => {};

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type ResolvedOutcome = Extract<ResolvePassOutcome, { readonly kind: 'resolved' }>;

/**
 * One batch's changes as ONE merge-filesystem op (decision 62), with filesystemTier's row shapes:
 * - a created or changed file: a FILE row `{ path, name, language, content_hash, revision_id }`
 *   (`language` from `languageOf`, else null; both hashes the change's `revision_id`), plus a
 *   HAS_ENTRY link from its parent DIRECTORY (`'.'` for a top-level path);
 * - a created or changed directory: a DIRECTORY row `{ path, name, status: 'ready' }` plus its link;
 * - a deleted path: a removal of `path` (a directory removes its subtree in the store);
 * - a moved: a removal of `fromPath`, plus the row and link at `path` for its entry.
 * Node ids derive from the path, so a move is a remove and an add (C-WATCH OQ-8); `moves` is
 * always `[]`. Order within the op carries no meaning: the store applies removals first. A file
 * change with no `revision_id` throws (C-WATCH INV-26: the session mints one for every file it
 * delivers).
 */
export function toBatchOp(
  changes: readonly NormalizedChange[],
  languageOf: (path: string) => string | undefined,
): WriteOp {
  // REAL
  const walkedFiles: WalkedFile[] = [];
  const walkedDirs: WalkedDirectory[] = [];
  const links: EdgeRow[] = [];
  const removals: WorkspacePath[] = [];

  for (const change of changes) {
    if (change.kind === 'deleted') {
      removals.push(change.path);
      continue;
    }
    if (change.kind === 'moved' && change.fromPath !== undefined) {
      removals.push(change.fromPath);
    }
    const parent = parentOf(change.path);
    const isDirectory = change.entry === 'directory';
    links.push({
      type: 'HAS_ENTRY',
      fromLabel: 'DIRECTORY',
      fromKey: parent,
      toLabel: isDirectory ? 'DIRECTORY' : 'FILE',
      toKey: change.path,
      properties: {},
    });
    if (isDirectory) {
      walkedDirs.push({ path: change.path, parent });
    } else {
      if (change.revision_id === undefined) {
        throw new Error(`file change missing revision_id: ${change.path}`);
      }
      walkedFiles.push({
        path: change.path,
        parent,
        language: languageOf(change.path) ?? null,
        sizeBytes: change.sizeBytes ?? 0,
        revision_id: change.revision_id,
      });
    }
  }

  const tier = filesystemTier({ files: walkedFiles, directories: walkedDirs });
  const directories: NodeRow[] = [];
  const files: NodeRow[] = [];
  for (const node of tier.nodes) {
    const path = node.data?.['path'];
    if (typeof path !== 'string') continue;
    if (node.type === 'DIRECTORY') {
      directories.push({ label: 'DIRECTORY', key: path, properties: { ...node.data } });
    } else if (node.type === 'FILE') {
      files.push({ label: 'FILE', key: path, properties: { ...node.data } });
    }
  }

  return { kind: 'merge-filesystem', directories, files, links, moves: [], removals };
}

function nodeIdFor(label: NodeRow['label'], key: string): string {
  if (!isWorkspacePath(key)) {
    throw new Error(`invalid ${label} key: ${key}`);
  }
  return makeNodeId({ form: label === 'DIRECTORY' ? 'directory' : 'file', path: key });
}

function cloneProperty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneProperty);
  if (typeof value === 'object' && value !== null) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneProperty(entry);
    }
    return copy;
  }
  return value;
}

function pruneProperties(properties: NodeRow['properties']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value !== null && value !== undefined) {
      out[key] = cloneProperty(value);
    }
  }
  return out;
}

function endpointId(label: NodeRow['label'], key: string): string {
  return label === 'FILE' || label === 'DIRECTORY' ? nodeIdFor(label, key) : key;
}

function rowToNode(row: NodeRow): GraphNode {
  const data = pruneProperties(row.properties);
  const name = typeof data['name'] === 'string' ? data['name'] : undefined;
  return {
    id: nodeIdFor(row.label, row.key),
    type: row.label,
    ...(name !== undefined ? { name } : {}),
    data,
  };
}

/**
 * The FILE and DIRECTORY paths the watch's sinks hold (controller decision 81): the engine's own
 * record of what it wrote, never a read of the store (C-EXT may_not). runWatch seeds it with the
 * walk's files and directories (`'.'` included), which `index()` made the store hold exactly
 * (decision 77), then advances it with the initial batch and with every batch it writes.
 */
export class HeldPaths {
  private readonly files: Set<WorkspacePath>;
  private readonly directories: Set<WorkspacePath>;

  constructor(files: Iterable<WorkspacePath>, directories: Iterable<WorkspacePath>) {
    // REAL
    this.files = new Set(files);
    this.directories = new Set(directories);
  }

  /**
   * The node ids the store's merge-filesystem removal of `path` drops: when `path` is a held
   * directory, the DIRECTORY id of every held directory and the FILE id of every held file at or
   * under it; else, when `path` is a held file, its FILE id; else none. In no particular order.
   */
  removedBy(path: WorkspacePath): readonly string[] {
    // REAL
    if (this.directories.has(path)) {
      const prefix = `${path}/`;
      const ids: string[] = [];
      for (const dir of this.directories) {
        if (dir === path || dir.startsWith(prefix)) {
          ids.push(makeNodeId({ form: 'directory', path: dir }));
        }
      }
      for (const file of this.files) {
        if (file === path || file.startsWith(prefix)) {
          ids.push(makeNodeId({ form: 'file', path: file }));
        }
      }
      return ids;
    }
    if (this.files.has(path)) {
      return [makeNodeId({ form: 'file', path })];
    }
    return [];
  }

  /**
   * One written change: a deleted forgets `path` (a held directory with everything under it); a
   * moved forgets `fromPath` the same way, then holds `path`; a created or changed holds `path` as
   * its entry (a file, or a directory).
   */
  advance(change: NormalizedChange): void {
    // REAL
    if (change.kind === 'deleted') {
      this.forget(change.path);
      return;
    }
    if (change.kind === 'moved' && change.fromPath !== undefined) {
      this.forget(change.fromPath);
    }
    if (change.entry === 'directory') {
      this.directories.add(change.path);
    } else {
      this.files.add(change.path);
    }
  }

  private forget(path: WorkspacePath): void {
    if (this.directories.has(path)) {
      const prefix = `${path}/`;
      for (const dir of this.directories) {
        if (dir === path || dir.startsWith(prefix)) this.directories.delete(dir);
      }
      for (const file of this.files) {
        if (file === path || file.startsWith(prefix)) this.files.delete(file);
      }
      return;
    }
    this.files.delete(path);
  }
}

/**
 * One GraphDelta per change, in `changes` order (controller decisions 81, 82), each from
 * `toBatchOp([change], languageOf)`, the op's rows for that change alone, so a delta is exactly what
 * the batch op writes for its path:
 * - `seq`: `firstSeq`, then one more for each later delta;
 * - `file`: the change's `path` (a move's delta belongs to the new path); `producer: 'filesystem'`;
 * - `revision_id`: the change's, or `''` when it has none (a deletion, a directory);
 * - `addedNodes`: the op's DIRECTORY and FILE rows as the store holds them: `{ id: makeNodeId(the
 *   row's form and key), type: the label, name: properties.name, data: the properties without the
 *   null or undefined ones }` (the store prunes them);
 * - `addedEdges`: the op's HAS_ENTRY link as `{ source, target, type: 'HAS_ENTRY' }` (no `data`),
 *   so a new file or folder arrives attached to its parent; none for a `changed` file, whose link
 *   the store already holds (S26-1: applyGraphDelta concatenates edges, stop-list 50, so re-sending
 *   it would add one duplicate per save to every host's payload);
 * - `removedNodeIds`: `held.removedBy` of the op's removal (`path` for a deleted, `fromPath` for a
 *   moved), read before the change advances `held`; none otherwise.
 * `held` is advanced by each change once its delta is built, so a later change in the same batch
 * sees the earlier ones. A file change with no `revision_id` throws, as toBatchOp does.
 */
export function toBatchDeltas(
  changes: readonly NormalizedChange[],
  languageOf: (path: string) => string | undefined,
  held: HeldPaths,
  firstSeq: number,
): readonly GraphDelta[] {
  // REAL
  const deltas: GraphDelta[] = [];
  let seq = firstSeq;
  for (const change of changes) {
    const op = toBatchOp([change], languageOf);
    if (op.kind !== 'merge-filesystem') continue;
    const addedNodes: GraphNode[] = [...op.directories.map(rowToNode), ...op.files.map(rowToNode)];
    const addedEdges: GraphEdge[] =
      change.kind === 'changed'
        ? []
        : op.links.map((link) => ({
            source: nodeIdFor(link.fromLabel, link.fromKey),
            target: nodeIdFor(link.toLabel, link.toKey),
            type: 'HAS_ENTRY',
          }));
    const removal = op.removals[0];
    const removedNodeIds = removal !== undefined ? held.removedBy(removal) : [];
    deltas.push({
      seq,
      file: change.path,
      revision_id: change.revision_id ?? '',
      producer: 'filesystem',
      addedNodes,
      addedEdges,
      removedNodeIds,
    });
    held.advance(change);
    seq += 1;
  }
  return deltas;
}

/** The delete-file arm of WriteOp. */
export type DeleteFileOp = Extract<WriteOp, { readonly kind: 'delete-file' }>;

/**
 * The code tier's file-owned node ids per file, as the watch's sinks hold them (controller decision
 * 102): the engine's own record of the replace-files and delete-files it wrote, never a read of the
 * store (C-EXT may_not). runWatch seeds it with `IndexRun.heldCode`. It holds file-owned ids only
 * (an ExtractedFile's NodeElements), never a SYMBOL (C-MODEL I-15): exactly what a replace-file or
 * a delete-file of that file removes from the store.
 */
export class HeldCode {
  private readonly byFile = new Map<WorkspacePath, readonly string[]>();

  /** Copies `entries`; an entry with no ids is not held. */
  constructor(entries: ReadonlyMap<WorkspacePath, readonly string[]>) {
    // REAL
    for (const [file, ids] of entries) {
      if (ids.length > 0) {
        this.byFile.set(file, [...ids]);
      }
    }
  }

  /** The ids held for `file`, in the order they were held; `[]` when it holds none. */
  idsOf(file: WorkspacePath): readonly string[] {
    // REAL
    const ids = this.byFile.get(file);
    return ids === undefined ? [] : [...ids];
  }

  /**
   * Every held file that is `path` or lies under it (starts with `path` + `/`), sorted by code-unit
   * order; never a file that only shares the prefix (`pkg2/a.py` is not under `pkg`).
   */
  filesAt(path: WorkspacePath): readonly WorkspacePath[] {
    // REAL
    const prefix = `${path}/`;
    const files: WorkspacePath[] = [];
    for (const file of this.byFile.keys()) {
      if (file === path || file.startsWith(prefix)) {
        files.push(file);
      }
    }
    return files.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Holds `ids` (copied) for `file`, replacing what it held; an empty `ids` forgets the file. */
  hold(file: WorkspacePath, ids: readonly string[]): void {
    // REAL
    if (ids.length === 0) {
      this.byFile.delete(file);
      return;
    }
    this.byFile.set(file, [...ids]);
  }

  /** Forgets `file`; a file it does not hold is a no-op. */
  forget(file: WorkspacePath): void {
    // REAL
    this.byFile.delete(file);
  }
}

/** One batch's code-tier writes (decision 102), as planCodeWrites lists them. */
export interface CodeWritePlan {
  /**
   * The delete-files: for each deleted change (its `path`) and each moved change (its `fromPath`),
   * in `changes` order, every file `held.filesAt` that path, in that order. A file is listed once per
   * batch: the first change that names it takes it. `change` is that change's index in `changes`.
   */
  readonly deletes: readonly { readonly change: number; readonly file: WorkspacePath }[];
  /**
   * The replace-files, in `changes` order: each created, changed or moved change whose `entry` is
   * `'file'`, which carries a `revision_id`, and whose `languageOf(path)` is a language `covers`
   * accepts. `change` is its index in `changes`; `language` is that language.
   */
  readonly replaces: readonly { readonly change: number; readonly language: string }[];
}

/** Lists one batch's code-tier writes (decision 102). Pure: `held` is read, never changed. */
export function planCodeWrites(
  changes: readonly NormalizedChange[],
  held: HeldCode,
  languageOf: (path: string) => string | undefined,
  covers: (language: string | null) => boolean,
): CodeWritePlan {
  // REAL
  const deletes: { readonly change: number; readonly file: WorkspacePath }[] = [];
  const replaces: { readonly change: number; readonly language: string }[] = [];
  const seenDeletes = new Set<WorkspacePath>();

  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i];
    if (change === undefined) continue;
    const removePath =
      change.kind === 'deleted'
        ? change.path
        : change.kind === 'moved'
          ? change.fromPath
          : undefined;
    if (removePath !== undefined) {
      for (const file of held.filesAt(removePath)) {
        if (seenDeletes.has(file)) continue;
        seenDeletes.add(file);
        deletes.push({ change: i, file });
      }
    }
    if (
      (change.kind === 'created' || change.kind === 'changed' || change.kind === 'moved') &&
      change.entry === 'file' &&
      change.revision_id !== undefined
    ) {
      const language = languageOf(change.path);
      if (language !== undefined && covers(language)) {
        replaces.push({ change: i, language });
      }
    }
  }

  return { deletes, replaces };
}

/** What a code write's sweeps removed: its receipt's two lists (BMO-147; schema version 15). */
type SweptIds = Pick<WriteReceipt, 'removedSymbolIds' | 'removedPackageIds'>;

/**
 * The code tier's GraphDelta for one code op the batch wrote (decision 102): `seq`, `file` = the
 * op's file, `producer: 'code'`, and
 * - `revision_id`: a replace-file's `revision_id`; `''` for a delete-file;
 * - `addedNodes` (replace-file only; `[]` for a delete-file): every node row of the op except the
 *   FILE row, in op order, as the store holds a node it creates: `{ id: the row's key, type: the
 *   label, name: properties.name when it is a string, data: the properties without the null or
 *   undefined ones }`. The FILE's code-owned half is not sent (S34-1: its `version` is the store's
 *   read-modify-write);
 * - `addedEdges` (replace-file only): every edge row, in op order, as `{ source, target, type, data }`:
 *   an endpoint is `makeNodeId` of its key for a FILE or DIRECTORY and its key otherwise; `data` is
 *   the properties without the null or undefined ones, left out when that is empty;
 * - `removedNodeIds`: `removed` as given (the ids HeldCode held for the file before the op; never a
 *   SYMBOL, C-MODEL I-15).
 * - `removedSymbolIds` (owner decision 2026-11-29, BMO-147): `swept` as given (the op's receipt's
 *   `removedSymbolIds`: the SYMBOLs the store's orphan sweep removed), present only when it is not
 *   empty. The store did not keep them, so `addedNodes` leaves out every node row whose key is in
 *   `swept`, and `addedEdges` every edge row with an endpoint id in `swept`.
 * - `removedPackageIds` (schema version 15, ND-17): `sweptPackages` (the receipt's
 *   `removedPackageIds`) by the same rule: present only when not empty, its rows and the edges
 *   ending on one left out.
 * Undefined when all four lists are empty (C-SINK INV-3: the all-empty delta is unrepresentable).
 * Pure: the op is not changed and the delta shares no array with it or with `swept`.
 */
export function toCodeDelta(
  op: ReplaceFileOp | DeleteFileOp,
  removed: readonly string[],
  seq: number,
  swept: readonly string[] = [],
  sweptPackages: readonly string[] = [],
): GraphDelta | undefined {
  // REAL
  const removedNodeIds = [...removed];
  const removedSymbolIds = swept.length > 0 ? [...swept] : undefined;
  const removedPackageIds = sweptPackages.length > 0 ? [...sweptPackages] : undefined;
  const sweptLists = {
    ...(removedSymbolIds === undefined ? {} : { removedSymbolIds }),
    ...(removedPackageIds === undefined ? {} : { removedPackageIds }),
  };
  const sweptNone = removedSymbolIds === undefined && removedPackageIds === undefined;
  if (op.kind === 'delete-file') {
    if (removedNodeIds.length === 0 && sweptNone) return undefined;
    return {
      seq,
      file: op.file,
      revision_id: '',
      producer: 'code',
      addedNodes: [],
      addedEdges: [],
      removedNodeIds,
      ...sweptLists,
    };
  }

  const sweptIds = new Set([...swept, ...sweptPackages]);
  const addedNodes: GraphNode[] = [];
  for (const row of op.nodes) {
    if (row.label === 'FILE' || sweptIds.has(row.key)) continue;
    const data = pruneProperties(row.properties);
    const name = typeof data['name'] === 'string' ? data['name'] : undefined;
    addedNodes.push({
      id: row.key,
      type: row.label,
      ...(name !== undefined ? { name } : {}),
      data,
    });
  }

  const addedEdges: GraphEdge[] = [];
  for (const edge of op.edges) {
    const source = endpointId(edge.fromLabel, edge.fromKey);
    const target = endpointId(edge.toLabel, edge.toKey);
    if (sweptIds.has(source) || sweptIds.has(target)) continue;
    const data = pruneProperties(edge.properties);
    addedEdges.push({
      source,
      target,
      type: edge.type,
      ...(Object.keys(data).length > 0 ? { data } : {}),
    });
  }

  if (
    addedNodes.length === 0 &&
    addedEdges.length === 0 &&
    removedNodeIds.length === 0 &&
    sweptNone
  ) {
    return undefined;
  }

  return {
    seq,
    file: op.file,
    revision_id: op.revision_id,
    producer: 'code',
    addedNodes,
    addedEdges,
    removedNodeIds,
    ...sweptLists,
  };
}

/**
 * CpgEngine.watch. Resolves after `closed`, never rejects, and emits nothing after `closed`.
 *
 * Start (decision 60):
 * 1. `runIndex({ config: req.config, session: req.session, resumeFrom: null }, ...)`. If it throws:
 *    `error { engine-rejected }`, then `closed { reason: 'error' }`. If `signal` has aborted by the
 *    time it returns: `closed { reason: 'signal' }`, and no session is created.
 * 2. `createWatchSession` over `req.config.root` with `deps.backend`, the node probe
 *    (`createWatchProbe`, entering only directories the admission admits), `admit` = the walker's
 *    `createAdmission(req.config).admits`, with a path the probe last saw as a symlink passed as
 *    `'symlink'`, `seed` = the walk's files (path -> revision_id, every walked file) and directories
 *    (every walked directory but `'.'`), `trailingMs`/`ceilingMs` when given, `now`, `timers`.
 * 3. A rejected `createWatchSession`: `error` (a WatchError-shaped rejection, such as root-missing,
 *    is `workspace`; anything else `engine-rejected`), then `closed { reason: 'error' }`.
 *
 * The sink (decisions 62, 63, 80, 102; U6c.2a, BMO-50; BMO-157). `heldCode` is a HeldCode of
 * `IndexRun.heldCode`; beside it sit a held file map of compact `HeldFile`s seeded from
 * `IndexRun.heldFiles` and held batches seeded from `IndexRun.resolved`. A batch with changes is
 * written through `deps.write`, each write awaited before the next:
 * 1. First, before any write: `plan = planCodeWrites(changes, heldCode, deps.languageOf,
 *    deps.codeTier.covers)` and the merge-filesystem op `toBatchOp(changes, deps.languageOf)` (so a
 *    file change with no `revision_id` throws before anything is written).
 * 2. One `{ kind: 'delete-file', file, seq: deps.nextWriteSeq() }` per `plan.deletes` entry, in order.
 * 3. The merge-filesystem op.
 * 4. Per `plan.replaces` entry, in order: the file's bytes, read once now (`probe.read(path)`); then
 *    `deps.codeTier.run({ path, parent: its parent directory ('.' for a top-level path), language,
 *    sizeBytes: change.sizeBytes ?? 0, revision_id: change.revision_id }, bytes)`. Nothing re-hashes
 *    (C-WATCH INV-26): the nodes carry the change's `revision_id` even when the bytes changed after
 *    the session's digest, and the batch that change brings rewrites them. Each extracted file is
 *    collected in plan order (not written yet). A read that rejects is a failure
 *    `{ code: 'read-failed', message: the rejection's message }`. A failure (decisions 258, 259)
 *    writes, before the next planned file is read, `errorFileOp(path, change.revision_id,
 *    deps.nextWriteSeq(), errorReason(code, message))`, held as the change's replace op with no
 *    ids; the file is then CODELESS for the batch: for the resolve pass it is as a deleted file is
 *    (dropped from the pass's files, its HeldFile before the batch in `before`, and enough on its
 *    own to run the pass), and after the batch it is forgotten from the held files and the held
 *    reads. Its code delta removes what HeldCode held (none when it held nothing).
 * 4b. Configuration (sprint 87 part 1, controller decision 214 (f)), from a copy of the held
 *    configuration texts (`IndexRun.configTexts` at the start): for each change in order, every
 *    held path equal to, or under, a deleted change's `path` or a moved change's `fromPath` is
 *    dropped; then a created, changed or moved change whose `entry` is `'file'` and whose path
 *    `isTsProjectFile` accepts is read now, `decodeConfigText(await probe.read(path))`, `undefined`
 *    when the read rejects, and set by its path. Then (sprint W1, controller decision 349b (a)), for
 *    every batch, `unread = await unreadLinkerFiles(those texts, look, walk)`, `look` through the
 *    session's probe and `walk` the watch's admission, as `runIndex` builds them; each path
 *    whose `unread` entry differs from the held configuration's (added, removed or another reason)
 *    counts as dropped or read. The texts keep a path `unread` holds: `buildTsProject` reads
 *    `unread` first, and a file the session refused (grown past the size limit, made a symlink) and
 *    then restored byte for byte brings no change of its own, so its held text is still its text. A
 *    refused change brings no batch of its own: the next batch sees it.
 *    When at least one path was dropped or read (the batch CHANGED CONFIGURATION), the batch's
 *    `tsProject` is `buildTsProject(those texts, req.config.root, unread)`, and its
 *    `tsProjectWarnings` are the batch's config warnings; else it is the held one. Sprint 11G
 *    (decisions 470 (e) and 473): the held configuration also holds the extends targets its texts
 *    name (the `wanted` set `buildTsProject` fills, `heldExtends`); a created, changed, moved or
 *    deleted held target is a configuration change as a tsconfig is, and it is re-read the same
 *    way. After a configuration change the batch builds with a fresh `wanted` set and reads each
 *    wanted path the texts lack that is a file the walk admits and does not ignore
 *    (`lookLinkerFile`, `linkerWalk.check` `'admitted'`, `ignored` false), repeating until none is
 *    new; then drops every text that is neither `isTsProjectFile` nor in the final wanted set. That
 *    final set is the batch's held extends, committed with the other held configuration. The held
 *    configuration (texts and unread, seeded from `IndexRun.configUnread`) advances with the batch,
 *    as the texts did.
 * 4c. The Python project texts (BMO-258, controller decisions 488 (f) and 489), from a copy of the held
 *    ones (`IndexRun.pyprojectTexts` at the start), by step 4b's rule for the changes but with
 *    `isPythonProjectFile`. A path whose text is another than the held one, or is there on one side
 *    alone, is a CHANGED PROJECT FILE. Both maps go to the pass as `projects`: `{ now: the batch's,
 *    before: the held }`, and a drain step's pass has `{ now: the held }`.
 * 5. When the batch wrote at least one delete-file, extracted at least one file, has a changed project
 *    file (BMO-258), or changed configuration: `files` = the held file map (`HeldFile`s) without the paths of this batch's
 *    delete-files, then each extracted `ExtractedFile` set over it by path; `outcome = await
 *    deps.resolvePass([...files.values()], heldBatches, new Set(the extracted files' paths), the
 *    batch's tsProject, cascade)`. U7.1.1 (controller decisions 237, 239): `cascade` is `{ index:
 *    the held reads, before }`, where `before` maps each of this batch's delete-file paths, then
 *    each extracted file's path, to the HeldFile the held file map holds for it (undefined when
 *    none), unless the batch changed configuration or the held reads are INCOMPLETE; then it is
 *    undefined, and the pass resolves every held file whole. So a save re-resolves exactly the held
 *    files a changed answer reaches (none for a body-only edit), a configuration change every held
 *    file, and no stale edge survives either (step 7's dependents). A failed outcome adds `resolve
 *    pass failed: <message>` to the batch's code warnings (emitted after the no-MODULE warnings and
 *    the config warnings). U7.1.1 part 2 (controller decision 264): the call's sixth argument is
 *    `{ budget: { deadline: batch.clock.settledAt + BUDGET, now: deps.now, atLeast: 0 } }`, BUDGET
 *    being `req.config.cascadeBudgetMs ?? 1000`, so the pass starts no cascade file once the clock
 *    reads at least the deadline; the cascade files it leaves are `outcome.deferred`.
 * 6. For each collected extracted file, in plan order:
 *    `attachSourceFile(toWriteOp(r?.file ?? file, r?.resolved ?? [], deps.nextWriteSeq()))` is
 *    written with `r` from `outcome.files` when the pass resolved (no MODULE: the warning
 *    `code tier: <path>: no MODULE, so no SOURCE_FILE edge`, as index() gives).
 * 7. When the pass resolved, for each path of `outcome.cascade`, in order, that is in
 *    `outcome.dependents` or is STALE (see "Stale files and the drain" below; decision 264: a stale
 *    file the pass resolved whole is rewritten even when its answers did not change, so it is ready
 *    again), the CASCADE REWRITES (U6c.2b, BMO-157: none of them extracted now): `slice = await
 *    deps.readFile(path)` is read from the built-in memory store right before building that
 *    dependent's op (after the batch's earlier writes), with `heldFile = heldFiles.get(path)` and
 *    `parts = outcome.compact.get(path)`. When `sliceMismatch(heldFile, slice)` gives a reason
 *    (controller decision 197: the store holds the file at another revision, or other counts, after
 *    a degraded batch), nothing is written for that file: the warning `<reason>; not rebuilt, a
 *    rescan re-delivers it` is emitted after the batch's resolve warnings, and the batch then calls
 *    `session.rescan()` (disarming the countdown, as a rescan command does). The batch itself is
 *    written, held and emitted as any other, never degraded by it. The rescan re-delivers the file as
 *    a changed file: the session still holds its earlier revision, since the batch that wrote part of
 *    it was degraded and advanced nothing (C-WATCH INV-22). It is the next batch unless a live window
 *    was already queued. Otherwise `attachSourceFile(rebuildReplaceFile(heldFile, slice, parts,
 *    deps.nextWriteSeq()))` is written (a throw from `readFile` rejects the batch, which the session
 *    retries then reports degraded). Its `revision_id` is the held one, so the store applies it only
 *    when its resolve edges or carrier differ from what it holds (controller decision 138) and
 *    answers `revision-unchanged` otherwise (never for a stale FILE: C-STORE INV-26 as amended by
 *    decision 264). No no-MODULE warning (that was said when the file was written).
 * 7b. Then, when `outcome.deferred` is not empty (decision 264): ONE write `{ kind: 'mark-stale',
 *    seq: deps.nextWriteSeq(), files }` (C-STORE INV-27), one entry per deferred path, in order,
 *    `{ file, stale_reason }`. Each deferred file's ORIGINS become the batch's ORIGINS united with
 *    the origins it was stale for (none when it was not stale), and its `stale_reason` is those
 *    origins as FILE ids (`makeNodeId({ form: 'file', path })`), code-unit order of the paths,
 *    joined by `, `. The batch's ORIGINS are the paths of its delete-files, its codeless files, its
 *    extracted files, the configuration paths step 4b dropped or read, and the changed project files,
 *    distinct, code-unit order.
 * Once a stop has begun, the job writes nothing more and emits nothing. The batch is acknowledged
 * only after every write resolved (C-SINK INV-19); a rejected write rejects the batch, which the
 * session retries whole, re-planned from the same held state (`heldCode`, held files, held
 * batches; the held configuration; the held reads). When every write has resolved and no stop has
 * begun, the held state advances (the held configuration texts and tsProject become the batch's
 * when it changed configuration):
 * `heldCode` forgets each deleted file and holds each extracted file's written replace-file's
 * NodeElement ids (`ExtractedFile.nodes`; a dependent's ids are held already, its extraction
 * unchanged); the held file map forgets the deleted files' paths and sets `compactFile` of each
 * extracted file (keeping no `ExtractedFile` after the batch); when a pass ran, held batches become
 * `outcome.batches` when it resolved else an empty map (so the next pass resolves every file), and
 * `deps.recordResolve(outcome, the seq of the batch's last delete-file or replace-file)` records
 * the pass (a mark-stale is neither; resolution-health says stale while any FILE is stale, since it
 * reads their status: resolutionHealth's `stalePaths`, round two). The held
 * STALE files (decision 264) forget the batch's deleted, codeless and extracted files and its
 * cascade rewrites, then hold each deferred file with its new origins. The held reads (U7.1.1, a ReadIndex seeded from `IndexRun.reads`, INCOMPLETE when that
 * is absent or undefined) forget each deleted file; when a pass ran, they hold each entry of
 * `outcome.reads` when it resolved, and are INCOMPLETE from then on exactly when the pass failed
 * or its `reads` is undefined. An empty batch writes nothing. Then, with `at = now()`:
 * - the initial batch emits `ready { root: req.config.root, report, graphSeq: 0 }`, the first event
 *   (seq 0), and carries no deltas (what it wrote is in the snapshot a host reads after ready);
 * - every other batch emits `batch { cause: batch.cause, changes, write: { nodesWritten,
 *   edgesWritten, statementCount }, each summed over every receipt the batch's writes returned but
 *   step 7's and 7b's, latencyMs: { t0_t1: null, t1_t2: settledAt - firstEventAt, t2_t3: at -
 *   settledAt, total: t1_t2 + t2_t3 }, deltas, graphSeq }`;
 * - then, at once and with the same `at`, when step 7 or 7b wrote anything (decision 264): `batch {
 *   cause: 'cascade', origins: the batch's ORIGINS, changes: [], write: summed over step 7's and
 *   7b's receipts, latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: the batch's, total: the same },
 *   deltas: the cascade deltas, graphSeq }`;
 * - then the batch's code-tier failures, as `failureWarnings(failures, reported)` in plan order, each
 *   a `warning` (`reported` starts as a copy of `IndexRun.reportedFailures`, so one group is said
 *   once per watch), then its no-MODULE warnings, then its config warnings (step 4b), then any
 *   resolve-pass failure warning.
 * A throw from `onEvent` is contained: it never rejects the batch (that would rewrite it).
 *
 * Deltas (decisions 81, 82, 102): one graph seq counter per watch. `ready` carries `graphSeq: 0`. A
 * batch event's `deltas` are built once its writes have resolved and only when the event is
 * emitted, change by change in `changes` order: the change's filesystem delta (`toBatchDeltas` of
 * that change alone, on `held`), then its code deltas: `toCodeDelta(delete-file op, the ids
 * heldCode held for its file before the batch)` for each of its `plan.deletes` in order, then
 * `toCodeDelta(replace-file op, the ids heldCode held for its path before the batch)` when its
 * replace-file was written. The CASCADE DELTAS (decision 264: the cascade event's, after the batch
 * event's last delta) are `toCodeDelta(the rewrite's replace-file op, the ids heldCode holds for its
 * file)` for each cascade rewrite (step 7) whose first receipt is `applied`, in step 7's order: a
 * rewrite the store did not apply changed nothing, and sends nothing. Each code delta's `swept` is the `removedSymbolIds` of the receipt its own op's
 * write returned (none when absent; BMO-147), so the views drop the SYMBOLs the store's orphan
 * sweep removed. Each delta takes the next graph seq; an undefined one takes none. The
 * batch's `graphSeq` is then its last delta's. `held` is a HeldPaths of the walk's files and
 * directories; the initial batch advances it with its changes. A batch whose event is not emitted
 * takes no graph seq.
 *
 * Stale files and the drain (U7.1.1 part 2, controller decisions 237 (c), 264). While the watch holds
 * any STALE file and no stop has begun, a DRAIN STEP is scheduled with a 0 ms timeout on
 * `deps.timers ?? globalThis` after each batch (the initial one included) and after each step: one
 * step at a time, none while a batch runs. A step forgets the stale files no longer held, then,
 * when any remain: `start = deps.now()`; `outcome = await deps.resolvePass([...the held files],
 * heldBatches, new Set(), the held tsProject, { index: the held reads, before: new Map() }, {
 * stale: the stale paths, budget: { deadline: start + BUDGET, now: () => (a batch is waiting ?
 * Infinity : deps.now()), atLeast: 1 } })`, so it resolves whole at least one stale file, in path
 * order, and more until its budget or a waiting batch. When it resolved, each path of
 * `outcome.cascade`, in order, that is in `outcome.dependents` or is stale is rewritten as step 7
 * rewrites (the same slice check, warning and rescan; a file whose slice mismatches is no longer
 * stale either, but it is not a rewritten file: it adds no origins and, alone, no event). A
 * dependent that is not stale is a held file the held batches did not cover: after
 * a save's failed pass, every held file (INV-28), so the step rewrites what that pass left without
 * its resolve edges (round two, sprint 89b). Then the held batches become
 * `outcome.batches`, the held reads hold each entry of `outcome.reads` (INCOMPLETE exactly when it
 * is undefined), `deps.recordResolve(outcome, the last rewrite's seq)` when it wrote any, and each
 * rewritten file is no longer stale. Then, when it rewrote any file, with `at = now()`: `batch {
 * cause: 'cascade', origins: the union of the rewritten files' origins (distinct, code-unit order),
 * changes: [], write: summed over its receipts, latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: at -
 * start, total: the same }, deltas: the applied rewrites' code deltas, in order, graphSeq }`, then
 * its slice-mismatch warnings. A failed outcome or a rejected write emits the warning `cascade
 * drain failed: <message>; <n> file(s) stay stale until a save resolves them`, empties the held
 * batches, makes the held reads INCOMPLETE and schedules no further step until the next batch
 * (whose pass then resolves every held file whole). A batch that arrives while a step runs cancels
 * any scheduled step and waits for the running one only: from then on that step's `now` answers
 * Infinity, so it starts no further file. Readers never wait for the drain: it holds no lock on the
 * store, and a stale FILE says so (status 'stale', stale_reason) until its rewrite lands. A file
 * the code tier fails is not held, so it is never stale: its FILE stays 'error' (error wins). Once a
 * stop has begun, no step is scheduled and the running one writes and emits nothing more; the stop
 * does not wait for it (decision 51), and the files it had not rewritten stay stale in the store
 * until the next index or watch rewrites them.
 *
 * Drift crawl (decisions 78, 79; S25-1, S25-3): `interval = req.config.rescanIntervalMs ?? 0`.
 * `onRescanDone` re-arms a single countdown timer (`deps.timers ?? globalThis`) for `interval` ms
 * whenever `interval > 0` and no stop has begun; when it fires, it calls `session.rescan()`. After
 * `createWatchSession` resolves (and only if no stop has begun), the countdown is armed once and
 * `req.rescan` is subscribed: each command clears any armed timer and calls `session.rescan()`.
 *
 * Warnings and errors (decision 63): `onDegraded(paths, error)` is a `warning` whose message names
 * every path; a non-fatal backend error is a `warning` whose message starts with its code. A
 * warning that arrives before `ready` is held and emitted right after it, so `ready` is seq 0. A
 * fatal backend error is `error { workspace }`, then `closed { reason: 'error' }`, once the session
 * has closed; its rejection of a start in progress is not reported twice.
 *
 * Stop: `signal` aborting clears any armed rescan timer and unsubscribes `req.rescan` before
 * closing the session, then `closed { reason: 'signal' }`. Once a stop has begun
 * (abort, or a fatal error), nothing is armed or fires, only `closed` follows: no `ready`, `batch`
 * or `warning`, and a write still in flight is not awaited (a hung sink must not hang the stop;
 * decision 51).
 */
export async function runWatch(
  deps: WatchDeps,
  req: WatchRequest,
  onEvent: (event: WatchEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  // REAL
  let seq = 0;
  let closed = false;
  let readyEmitted = false;
  const heldWarnings: string[] = [];

  function emit(body: WatchEventBody, at: number = deps.now()): void {
    if (closed) return;
    const event: WatchEvent = { ...body, seq, at };
    seq += 1;
    if (body.kind === 'closed') closed = true;
    try {
      onEvent(event);
    } catch {
      // A throwing consumer is contained: watch() never rejects and never retries a batch for it.
    }
  }

  function flushWarnings(): void {
    for (const message of heldWarnings.splice(0)) {
      emit({ kind: 'warning', message });
    }
  }

  function emitWarning(message: string): void {
    if (!readyEmitted) {
      heldWarnings.push(message);
      return;
    }
    emit({ kind: 'warning', message });
  }

  let stop: Stop | undefined;
  let resolveStop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });

  function requestStop(next: Stop): void {
    if (stop !== undefined) return;
    stop = next;
    resolveStop?.();
  }

  const onAbort = (): void => requestStop({ reason: 'signal' });
  if (signal.aborted) {
    requestStop({ reason: 'signal' });
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let session: WatchSession | undefined;
  const interval = req.config.rescanIntervalMs ?? 0;
  const timers: TimerApi = deps.timers ?? globalThis;
  /** The armed rescan countdown; a TimerApi handle is `unknown`, so it is boxed. */
  let countdown: { readonly handle: unknown } | undefined;
  let unsubscribe: (() => void) | undefined;
  // U7.1.1 part 2 (decision 264): the drain's state. A TimerApi handle is `unknown`, so it is boxed.
  const budgetMs = req.config.cascadeBudgetMs ?? 1000;
  let drainTimer: { handle: unknown } | undefined;
  let drainRunning: Promise<void> | undefined;
  let drainStepFn: (() => Promise<void>) | undefined;
  let batchWaiting = false;
  let batchRunning = false;
  let drainHalted = false;
  /** The held STALE files, each to its ORIGINS. */
  const staleOrigins = new Map<WorkspacePath, ReadonlySet<WorkspacePath>>();

  function cancelDrainTimer(): void {
    if (drainTimer !== undefined) timers.clearTimeout(drainTimer.handle);
    drainTimer = undefined;
  }

  function scheduleDrain(): void {
    if (
      stop !== undefined ||
      drainHalted ||
      staleOrigins.size === 0 ||
      batchRunning ||
      batchWaiting ||
      drainTimer !== undefined ||
      drainRunning !== undefined ||
      drainStepFn === undefined
    ) {
      return;
    }
    const step = drainStepFn;
    const box: { handle: unknown } = { handle: undefined };
    drainTimer = box;
    box.handle = timers.setTimeout(() => {
      if (drainTimer === box) drainTimer = undefined;
      if (stop !== undefined || batchRunning || batchWaiting || drainRunning !== undefined) return;
      let running: Promise<void> | undefined;
      running = (async (): Promise<void> => {
        try {
          await step();
        } catch {
          // The step reports its own failures; nothing may reject out of the drain.
        } finally {
          if (drainRunning === running) drainRunning = undefined;
          scheduleDrain();
        }
      })();
      drainRunning = running;
    }, 0);
  }

  function disarm(): void {
    if (countdown !== undefined) timers.clearTimeout(countdown.handle);
    countdown = undefined;
  }

  function fire(): void {
    countdown = undefined;
    if (stop === undefined) session?.rescan();
  }

  function arm(): void {
    disarm();
    if (stop !== undefined || interval <= 0) return;
    countdown = { handle: timers.setTimeout(fire, interval) };
  }

  try {
    if (stop === undefined) {
      let indexRun: IndexRun | undefined;
      try {
        indexRun = await deps.runIndex(
          { config: req.config, session: req.session, resumeFrom: null },
          noop,
          signal,
        );
      } catch (error) {
        requestStop({
          reason: 'error',
          failure: { kind: 'engine-rejected', message: errorMessage(error) },
        });
      }

      if (signal.aborted) {
        requestStop({ reason: 'signal' });
      }

      if (stop === undefined && indexRun !== undefined) {
        // The index's .gitignore rules, for as long as this watch lives: a changed .gitignore applies
        // to the next watch.
        const admission = createAdmission({ ...req.config, gitignore: indexRun.walk.gitignore });
        const linkerWalk: LinkerWalk = {
          check: (path, sizeBytes) => admission.check(path, 'file', sizeBytes),
          ignored: (path) => indexRun.walk.gitignore.ignores(path, false),
          maxFileSizeBytes: req.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
        };
        const probe = createWatchProbe(req.config.root, {
          enters: (dir) => admission.admits(dir, 'directory'),
        });
        // BMO-237 (decision 428): a source .d.ts is admitted to the session (not to the graph) when a
        // reduced admission, the exclude list without the default `.d.ts` exclude, admits it. Files only;
        // its size is not judged here (an oversize one is read as the damaged channel).
        const sideAdmission = createAdmission({
          ...req.config,
          exclude: ambientExclude(req.config.exclude),
          gitignore: indexRun.walk.gitignore,
        });
        const sideAdmits = (path: WorkspacePath, entry: EntryKind): boolean =>
          entry === 'file' &&
          path.endsWith('.d.ts') &&
          !probe.isSymlink(path) &&
          sideAdmission.admits(path, 'file');
        /** A path the watch reads for the augmentation channel alone: a `.d.ts` the graph does not admit. */
        const isSidePath = (path: WorkspacePath): boolean =>
          path.endsWith('.d.ts') && !admission.admits(path, 'file');
        const admit = (path: WorkspacePath, entry: EntryKind, sizeBytes?: number): boolean =>
          admission.admits(
            path,
            probe.isSymlink(path) ? 'symlink' : entry === 'directory' ? 'directory' : 'file',
            sizeBytes,
          ) || sideAdmits(path, entry);
        const seedFiles = new Map<WorkspacePath, string>();
        for (const file of indexRun.walk.files) {
          seedFiles.set(file.path, file.revision_id);
        }
        for (const [path, revision] of indexRun.ambientRevisions) seedFiles.set(path, revision);
        const seedDirectories = new Set<WorkspacePath>();
        for (const dir of indexRun.walk.directories) {
          if (dir.path !== WORKSPACE_ROOT) seedDirectories.add(dir.path);
        }
        const held = new HeldPaths(
          indexRun.walk.files.map((file) => file.path),
          indexRun.walk.directories.map((dir) => dir.path),
        );
        const heldCode = new HeldCode(indexRun.heldCode);
        const heldFiles = new Map<WorkspacePath, HeldFile>(indexRun.heldFiles);
        let heldBatches: ReadonlyMap<WorkspacePath, ResolveBatch> = new Map(indexRun.resolved);
        // U7.1.1: the held reads, INCOMPLETE (untrusted) when the index's pass recorded none.
        const heldReads = new ReadIndex(indexRun.reads ?? new Map());
        let readsIncomplete = indexRun.reads === undefined;
        // BMO-237 (decision 428): each source .d.ts's augmentation channel, never a graph file.
        let heldAmbient = new Map(indexRun.ambient);
        let heldConfigTexts = new Map(indexRun.configTexts);
        let heldConfigUnread = new Map(indexRun.configUnread);
        // Decisions 470 (e), 473: the extends targets the held configuration names, held as configuration.
        let heldExtends = new Set<WorkspacePath>();
        let heldTsProject = buildTsProject(
          heldConfigTexts,
          req.config.root,
          heldConfigUnread,
          heldExtends,
        );
        // Schema version 15 (ND-17): each held package.json's revision, for its manifest op.
        let heldPyprojectTexts = new Map(indexRun.pyprojectTexts);
        let heldManifests = new Map<WorkspacePath, string>();
        for (const file of indexRun.walk.files) {
          if (isNpmManifest(file.path)) heldManifests.set(file.path, file.revision_id);
        }
        // REAL (PV1a): the ranges of the index the watch started with, until the next index.
        const heldPythonTargets = indexRun.pythonTargets;
        const reported = new Set<string>(indexRun.reportedFailures);
        let graphSeq = 0;
        const { report } = indexRun;

        type CascadeRewrite =
          | { readonly kind: 'skipped' }
          | { readonly kind: 'mismatch'; readonly message: string }
          | {
              readonly kind: 'written';
              readonly op: ReplaceFileOp;
              readonly receipt: WriteReceipt;
              readonly writeSeq: number;
            };

        /** One cascade rewrite (step 7, and the drain's): the slice check, then the written op. */
        const rewriteCascadeFile = async (
          path: WorkspacePath,
          outcome: ResolvedOutcome,
          scope: PackageScope,
        ): Promise<CascadeRewrite> => {
          const parts = outcome.compact.get(path);
          const heldFile = heldFiles.get(path);
          if (parts === undefined || heldFile === undefined) return { kind: 'skipped' };
          const slice = await deps.readFile(path);
          if (stop !== undefined) return { kind: 'skipped' };
          const mismatch = sliceMismatch(heldFile, slice);
          if (mismatch !== undefined) {
            return {
              kind: 'mismatch',
              message: `${mismatch}; not rebuilt, a rescan re-delivers it`,
            };
          }
          const build = await deps.extractBuild();
          if (stop !== undefined) return { kind: 'skipped' };
          const writeSeq = deps.nextWriteSeq();
          const op = attachPackageImports(
            attachSourceFile(rebuildReplaceFile(heldFile, slice, parts, writeSeq, build)).op,
            scope,
          );
          const receipt = await deps.write(op);
          return { kind: 'written', op, receipt, writeSeq };
        };

        /** One drain step (decision 264): resolves stale files, rewrites them, emits a cascade event. */
        drainStepFn = async (): Promise<void> => {
          for (const path of staleOrigins.keys()) {
            if (!heldFiles.has(path)) staleOrigins.delete(path);
          }
          if (staleOrigins.size === 0 || stop !== undefined) return;
          const start = deps.now();
          const failStep = (message: string): void => {
            emitWarning(
              `cascade drain failed: ${message}; ${String(staleOrigins.size)} file(s) stay stale until a save resolves them`,
            );
            heldBatches = new Map();
            readsIncomplete = true;
            drainHalted = true;
          };
          const outcome = await deps.resolvePass(
            [...heldFiles.values()],
            heldBatches,
            new Set(),
            heldTsProject,
            { index: heldReads, before: new Map() },
            {
              ambient: heldAmbient,
              projects: { now: heldPyprojectTexts },
              stale: new Set(staleOrigins.keys()),
              budget: {
                deadline: start + budgetMs,
                now: () => (batchWaiting ? Infinity : deps.now()),
                atLeast: 1,
              },
            },
          );
          if (stop !== undefined) return;
          if (outcome.kind === 'failed') {
            failStep(outcome.message);
            return;
          }
          const dependents = new Set(outcome.dependents);
          const rewritten: WorkspacePath[] = [];
          const mismatched: WorkspacePath[] = [];
          const warnings: string[] = [];
          const ops: { readonly op: ReplaceFileOp; readonly swept: SweptIds }[] = [];
          let nodesWritten = 0;
          let edgesWritten = 0;
          let statementCount = 0;
          let lastSeq: number | undefined;
          try {
            /* oxlint-disable no-await-in-loop */
            for (const path of outcome.cascade) {
              if (!dependents.has(path) && !staleOrigins.has(path)) continue;
              const result = await rewriteCascadeFile(
                path,
                outcome,
                packageScopeOf(heldTsProject, heldPyprojectTexts),
              );
              if (stop !== undefined) return;
              if (result.kind === 'skipped') continue;
              if (result.kind === 'mismatch') {
                mismatched.push(path);
                warnings.push(result.message);
                continue;
              }
              nodesWritten += result.receipt.nodesWritten;
              edgesWritten += result.receipt.edgesWritten;
              statementCount += result.receipt.statementCount;
              lastSeq = result.writeSeq;
              rewritten.push(path);
              if (result.receipt.applied) {
                ops.push({ op: result.op, swept: result.receipt });
              }
            }
            /* oxlint-enable no-await-in-loop */
          } catch (error) {
            if (stop !== undefined) return;
            failStep(errorMessage(error));
            return;
          }
          if (stop !== undefined) return;

          heldBatches = outcome.batches;
          for (const [path, reads] of outcome.reads ?? []) heldReads.hold(path, reads);
          readsIncomplete = outcome.reads === undefined;
          if (lastSeq !== undefined) deps.recordResolve(outcome, lastSeq);
          const origins = new Set<WorkspacePath>();
          for (const path of rewritten) {
            for (const origin of staleOrigins.get(path) ?? []) origins.add(origin);
          }
          for (const path of [...rewritten, ...mismatched]) staleOrigins.delete(path);

          if (rewritten.length > 0) {
            const at = deps.now();
            const deltas: GraphDelta[] = [];
            for (const { op, swept } of ops) {
              const delta = toCodeDelta(
                op,
                heldCode.idsOf(op.file),
                graphSeq + 1,
                swept.removedSymbolIds,
                swept.removedPackageIds,
              );
              if (delta !== undefined) {
                deltas.push(delta);
                graphSeq = delta.seq;
              }
            }
            const t2_t3 = at - start;
            emit(
              {
                kind: 'batch',
                cause: 'cascade',
                origins: [...origins].toSorted(byCodeUnit),
                changes: [],
                write: { nodesWritten, edgesWritten, statementCount },
                latencyMs: { t0_t1: null, t1_t2: 0, t2_t3, total: t2_t3 },
                deltas,
                graphSeq,
              },
              at,
            );
          }
          for (const message of warnings) emit({ kind: 'warning', message });
          if (mismatched.length > 0) {
            disarm();
            session?.rescan();
          }
        };

        const processBatch = async (rawBatch: ChangeBatch): Promise<void> => {
          if (stop !== undefined) return;
          // BMO-237 (decision 428): split the changes into the graph's and the ambient .d.ts's; a
          // moved change across the two sets is a delete plus a create. No later step sees a side path.
          const graphChanges: NormalizedChange[] = [];
          const sideChanges: NormalizedChange[] = [];
          for (const change of rawBatch.changes) {
            const from = change.fromPath;
            if (change.kind === 'moved' && change.entry === 'file' && from !== undefined) {
              const fromSide = isSidePath(from);
              const toSide = isSidePath(change.path);
              if (fromSide === toSide) {
                (toSide ? sideChanges : graphChanges).push(change);
                continue;
              }
              const { fromPath: _from, ...moved } = change;
              const gone: NormalizedChange = { ...moved, kind: 'deleted', path: from };
              const made: NormalizedChange = { ...moved, kind: 'created' };
              const [goneTo, madeTo] = fromSide
                ? [sideChanges, graphChanges]
                : [graphChanges, sideChanges];
              goneTo.push(gone);
              madeTo.push(made);
              continue;
            }
            (change.entry === 'file' && isSidePath(change.path) ? sideChanges : graphChanges).push(
              change,
            );
          }
          const batch: ChangeBatch = { ...rawBatch, changes: graphChanges };
          let changedAmbient = false;
          let nextAmbient: ReadonlyMap<WorkspacePath, FileAugmentation> = heldAmbient;
          let nodesWritten = 0;
          let edgesWritten = 0;
          let statementCount = 0;
          const deleteOps = new Map<number, DeleteFileOp[]>();
          const replaceOps = new Map<
            number,
            { readonly op: ReplaceFileOp; readonly ids: readonly string[] }
          >();
          /** The cascade rewrites (step 7) the store applied. */
          const cascadeOps: ReplaceFileOp[] = [];
          /** Every path step 7 wrote a rewrite for (applied or not). */
          const rewritten: WorkspacePath[] = [];
          /** The deferred files' new ORIGINS (step 7b). */
          const newStale = new Map<WorkspacePath, ReadonlySet<WorkspacePath>>();
          const configOrigins = new Set<WorkspacePath>();
          let cascadeWrote = false;
          let cascadeNodes = 0;
          let cascadeEdges = 0;
          let cascadeStatements = 0;
          /** Each code op's receipt's swept ids (BMO-147; schema version 15), for that op's delta. */
          const sweptBy = new Map<WriteOp, SweptIds>();
          const deletedFiles: WorkspacePath[] = [];
          /** Decisions 258, 259: the batch's covered files written as ERROR replace-files. */
          const codeless: WorkspacePath[] = [];
          const failures: CodeTierFailure[] = [];
          const noModuleWarnings: string[] = [];
          const resolveWarnings: string[] = [];
          /** Decision 197: one warning per dependent its store slice could not rebuild. */
          const redeliver: string[] = [];
          const extracted: {
            readonly change: number;
            readonly path: WorkspacePath;
            readonly file: ExtractedFile;
          }[] = [];
          /** PV1a: the bytes of each extracted Python file, by its path. */
          const pythonBytes = new Map<WorkspacePath, Uint8Array>();
          let validityWarnings: readonly string[] = [];
          const pyprojectWarnings: string[] = [];
          let resolveOutcome: ResolvePassOutcome | undefined;
          let lastCodeSeq: number | undefined;
          let changedConfig = false;
          let changedProjects = false;
          let batchTsProject = heldTsProject;
          let nextManifests = heldManifests;
          let nextPyprojectTexts: ReadonlyMap<WorkspacePath, string | undefined> =
            heldPyprojectTexts;
          /** The manifest replace-files the store applied (schema version 15). */
          const manifestOps: ReplaceFileOp[] = [];
          let nextConfigTexts: ReadonlyMap<WorkspacePath, string | undefined> = heldConfigTexts;
          let nextConfigUnread: ReadonlyMap<WorkspacePath, string> = heldConfigUnread;
          let nextExtends: ReadonlySet<WorkspacePath> = heldExtends;
          let configWarnings: readonly string[] = [];

          const addReceipt = (receipt: WriteReceipt): void => {
            nodesWritten += receipt.nodesWritten;
            edgesWritten += receipt.edgesWritten;
            statementCount += receipt.statementCount;
          };
          const addCascadeReceipt = (receipt: WriteReceipt): void => {
            cascadeWrote = true;
            cascadeNodes += receipt.nodesWritten;
            cascadeEdges += receipt.edgesWritten;
            cascadeStatements += receipt.statementCount;
          };
          /** The batch's ORIGINS: distinct, code-unit order. */
          const batchOrigins = (): WorkspacePath[] =>
            [
              ...new Set<WorkspacePath>([
                ...deletedFiles,
                ...codeless,
                ...extracted.map((entry) => entry.path),
                ...configOrigins,
              ]),
            ].toSorted(byCodeUnit);

          if (batch.changes.length > 0 || sideChanges.length > 0) {
            const plan = planCodeWrites(batch.changes, heldCode, deps.languageOf, (language) =>
              deps.codeTier.covers(language),
            );
            const fsOp = toBatchOp(batch.changes, deps.languageOf);

            /* oxlint-disable no-await-in-loop */
            for (const entry of plan.deletes) {
              if (stop !== undefined) return;
              const writeSeq = deps.nextWriteSeq();
              const delOp: DeleteFileOp = {
                kind: 'delete-file',
                file: entry.file,
                seq: writeSeq,
              };
              const delReceipt = await deps.write(delOp);
              addReceipt(delReceipt);
              sweptBy.set(delOp, delReceipt);
              lastCodeSeq = writeSeq;
              deletedFiles.push(entry.file);
              const list = deleteOps.get(entry.change);
              if (list !== undefined) list.push(delOp);
              else deleteOps.set(entry.change, [delOp]);
            }

            if (stop !== undefined) return;
            if (batch.changes.length > 0) addReceipt(await deps.write(fsOp));

            /** Writes the file's error replace-file at once, recorded as an extracted write is. */
            const writeCodeless = async (
              entryChange: number,
              path: WorkspacePath,
              revisionId: string,
              code: string,
              message: string,
            ): Promise<void> => {
              const build = await deps.extractBuild();
              if (stop !== undefined) return;
              const writeSeq = deps.nextWriteSeq();
              const reason = errorReason(code, message);
              const errOp = errorFileOp(path, revisionId, writeSeq, reason, build);
              const receipt = await deps.write(errOp);
              addReceipt(receipt);
              sweptBy.set(errOp, receipt);
              lastCodeSeq = writeSeq;
              replaceOps.set(entryChange, { op: errOp, ids: [] });
              codeless.push(path);
            };

            for (const entry of plan.replaces) {
              if (stop !== undefined) return;
              const change = batch.changes[entry.change];
              if (change === undefined || change.revision_id === undefined) continue;
              let bytes: Uint8Array;
              try {
                bytes = await probe.read(change.path);
              } catch (error) {
                failures.push({
                  path: change.path,
                  language: entry.language,
                  code: 'read-failed',
                  message: errorMessage(error),
                });
                await writeCodeless(
                  entry.change,
                  change.path,
                  change.revision_id,
                  'read-failed',
                  errorMessage(error),
                );
                continue;
              }
              if (stop !== undefined) return;
              const result = await deps.codeTier.run(
                {
                  path: change.path,
                  parent: parentOf(change.path),
                  language: entry.language,
                  sizeBytes: change.sizeBytes ?? 0,
                  revision_id: change.revision_id,
                },
                bytes,
              );
              if (stop !== undefined) return;
              if (result.kind === 'failed') {
                failures.push({
                  path: change.path,
                  language: entry.language,
                  code: result.code,
                  message: result.message,
                });
                await writeCodeless(
                  entry.change,
                  change.path,
                  change.revision_id,
                  result.code,
                  result.message,
                );
                continue;
              }
              extracted.push({ change: entry.change, path: change.path, file: result.file });
              if (entry.language === 'python') pythonBytes.set(change.path, bytes);
            }

            // REAL (PV1a): CPython judges the batch's Python files before anything reads them.
            if (deps.validatePython !== undefined) {
              const toJudge = extracted.flatMap((entry) => {
                const bytes = pythonBytes.get(entry.path);
                return bytes === undefined ? [] : [{ file: entry.file, bytes }];
              });
              if (toJudge.length > 0) {
                const judged = await deps.validatePython(heldPythonTargets, toJudge);
                if (stop !== undefined) return;
                const byFile = new Map(judged.files.map((file) => [file.path, file]));
                for (const [i, entry] of extracted.entries()) {
                  const file = byFile.get(entry.path);
                  if (file !== undefined) extracted[i] = { ...entry, file };
                }
                validityWarnings = judged.warnings;
              }
              for (const change of batch.changes) {
                const pyproject = [change.path, change.fromPath].find(
                  (path) => path !== undefined && isPyprojectFile(path),
                );
                if (pyproject !== undefined) {
                  pyprojectWarnings.push(
                    `${pyproject} changed: the watch judges Python files against the ranges read when it started, until the next index`,
                  );
                }
              }
            }

            // Schema version 15 (ND-17, U5b): the batch's pyproject.toml texts, before any code write.
            const pyTexts = new Map(heldPyprojectTexts);
            for (const change of batch.changes) {
              const dropAt =
                change.kind === 'deleted'
                  ? change.path
                  : change.kind === 'moved'
                    ? change.fromPath
                    : undefined;
              if (dropAt !== undefined) {
                for (const key of pyTexts.keys()) {
                  if (key === dropAt || key.startsWith(`${dropAt}/`)) pyTexts.delete(key);
                }
              }
              if (
                change.kind === 'deleted' ||
                change.entry !== 'file' ||
                !isPythonProjectFile(change.path)
              ) {
                continue;
              }
              let pyText: string | undefined;
              try {
                pyText = decodeConfigText(await probe.read(change.path));
              } catch {
                pyText = undefined;
              }
              if (stop !== undefined) return;
              pyTexts.set(change.path, pyText);
            }
            nextPyprojectTexts = pyTexts;
            for (const path of new Set([...pyTexts.keys(), ...heldPyprojectTexts.keys()])) {
              const differs =
                pyTexts.get(path) !== heldPyprojectTexts.get(path) ||
                pyTexts.has(path) !== heldPyprojectTexts.has(path);
              if (differs) {
                configOrigins.add(path);
                changedProjects = true;
              }
            }

            const texts = new Map(heldConfigTexts);
            for (const change of batch.changes) {
              if (stop !== undefined) return;
              const dropAt =
                change.kind === 'deleted'
                  ? change.path
                  : change.kind === 'moved'
                    ? change.fromPath
                    : undefined;
              if (dropAt !== undefined) {
                for (const key of texts.keys()) {
                  if (key === dropAt || key.startsWith(`${dropAt}/`)) {
                    texts.delete(key);
                    configOrigins.add(key);
                    changedConfig = true;
                  }
                }
              }
              if (
                (change.kind === 'created' ||
                  change.kind === 'changed' ||
                  change.kind === 'moved') &&
                change.entry === 'file' &&
                (isTsProjectFile(change.path) || heldExtends.has(change.path))
              ) {
                let text: string | undefined;
                try {
                  text = decodeConfigText(await probe.read(change.path));
                } catch {
                  text = undefined;
                }
                if (stop !== undefined) return;
                texts.set(change.path, text);
                configOrigins.add(change.path);
                changedConfig = true;
              }
            }
            const unread = await unreadLinkerFiles(
              texts,
              (path) => lookLinkerFile(probe, path),
              linkerWalk,
            );
            if (stop !== undefined) return;
            const unreadPaths = new Set<WorkspacePath>([
              ...heldConfigUnread.keys(),
              ...unread.keys(),
            ]);
            for (const path of unreadPaths) {
              if (unread.get(path) !== heldConfigUnread.get(path)) {
                configOrigins.add(path);
                changedConfig = true;
              }
            }
            if (changedConfig) {
              const wanted = await readNewExtends(
                texts,
                req.config.root,
                unread,
                probe,
                linkerWalk,
                () => stop !== undefined,
              );
              if (wanted === undefined) return;
              for (const path of texts.keys()) {
                if (!isTsProjectFile(path) && !wanted.has(path)) texts.delete(path);
              }
              nextExtends = wanted;
              nextConfigTexts = texts;
              nextConfigUnread = unread;
              batchTsProject = buildTsProject(texts, req.config.root, unread);
              configWarnings = tsProjectWarnings(batchTsProject);
            }

            // BMO-237 (decision 428): re-read each created or changed side .d.ts, drop each deleted one
            // (and every one under a deleted or moved directory), and compare the channels.
            if (sideChanges.length > 0 || batch.changes.some((c) => c.entry === 'directory')) {
              const channels = new Map(heldAmbient);
              for (const change of [...batch.changes, ...sideChanges]) {
                const dropAt =
                  change.kind === 'deleted'
                    ? change.path
                    : change.kind === 'moved'
                      ? change.fromPath
                      : undefined;
                if (dropAt === undefined) continue;
                if (change.entry === 'file' && sideChanges.includes(change)) {
                  channels.delete(dropAt);
                  continue;
                }
                if (change.entry !== 'directory') continue;
                for (const key of channels.keys()) {
                  if (key.startsWith(`${dropAt}/`)) channels.delete(key);
                }
              }
              for (const change of sideChanges) {
                if (change.kind === 'deleted') continue;
                let channel: FileAugmentation | undefined;
                try {
                  const bytes = await probe.read(change.path);
                  channel =
                    bytes.length > (req.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES)
                      ? DAMAGED_AUGMENTATION
                      : await deps.codeTier.augment(change.path, bytes);
                } catch {
                  channel = DAMAGED_AUGMENTATION;
                }
                if (channel === undefined) channels.delete(change.path);
                else channels.set(change.path, channel);
              }
              const same =
                channels.size === heldAmbient.size &&
                [...channels].every(
                  ([path, value]) =>
                    JSON.stringify(heldAmbient.get(path)) === JSON.stringify(value),
                );
              if (!same) {
                changedAmbient = true;
                nextAmbient = channels;
              }
            }

            if (
              deletedFiles.length > 0 ||
              codeless.length > 0 ||
              extracted.length > 0 ||
              changedConfig ||
              changedProjects ||
              changedAmbient
            ) {
              const files = new Map<WorkspacePath, ExtractedFile | HeldFile>(heldFiles);
              for (const file of [...deletedFiles, ...codeless]) {
                files.delete(file);
              }
              const toResolve = new Set<WorkspacePath>();
              for (const entry of extracted) {
                files.set(entry.path, entry.file);
                toResolve.add(entry.path);
              }
              // U7.1.1: the HeldFile each deleted, then each extracted, path had before the batch.
              const before = new Map<WorkspacePath, HeldFile | undefined>();
              for (const file of [...deletedFiles, ...codeless]) {
                before.set(file, heldFiles.get(file));
              }
              for (const entry of extracted) {
                before.set(entry.path, heldFiles.get(entry.path));
              }
              resolveOutcome = await deps.resolvePass(
                [...files.values()],
                heldBatches,
                toResolve,
                batchTsProject,
                changedConfig || changedAmbient || readsIncomplete
                  ? undefined
                  : { index: heldReads, before },
                {
                  ambient: nextAmbient,
                  projects: { now: nextPyprojectTexts, before: heldPyprojectTexts },
                  budget: {
                    deadline: batch.clock.settledAt + budgetMs,
                    now: deps.now,
                    atLeast: 0,
                  },
                },
              );
              if (stop !== undefined) return;
              if (resolveOutcome.kind === 'failed') {
                resolveWarnings.push(`resolve pass failed: ${resolveOutcome.message}`);
              }
            }

            for (const entry of extracted) {
              if (stop !== undefined) return;
              const resolved =
                resolveOutcome?.kind === 'resolved'
                  ? resolveOutcome.files.get(entry.path)
                  : undefined;
              const build = await deps.extractBuild();
              if (stop !== undefined) return;
              const writeSeq = deps.nextWriteSeq();
              const sourced = attachSourceFile(
                toWriteOp(resolved?.file ?? entry.file, resolved?.resolved ?? [], writeSeq, build),
              );
              const { attached } = sourced;
              const repOp = attachPackageImports(
                sourced.op,
                packageScopeOf(batchTsProject, nextPyprojectTexts),
              );
              if (!attached) {
                noModuleWarnings.push(
                  `code tier: ${entry.path}: no MODULE, so no SOURCE_FILE edge`,
                );
              }
              const repReceipt = await deps.write(repOp);
              addReceipt(repReceipt);
              sweptBy.set(repOp, repReceipt);
              lastCodeSeq = writeSeq;
              replaceOps.set(entry.change, {
                op: repOp,
                ids: entry.file.nodes.map((node) => node.id),
              });
            }

            // Schema version 15 (ND-17): on a configuration change, each held package.json's
            // manifest at its revision; the store applies those whose rows or links changed.
            if (changedConfig) {
              const manifests = new Map(heldManifests);
              for (const change of batch.changes) {
                const dropAt =
                  change.kind === 'deleted'
                    ? change.path
                    : change.kind === 'moved'
                      ? change.fromPath
                      : undefined;
                if (dropAt !== undefined) {
                  for (const key of manifests.keys()) {
                    if (key === dropAt || key.startsWith(`${dropAt}/`)) manifests.delete(key);
                  }
                }
                if (
                  change.kind !== 'deleted' &&
                  change.entry === 'file' &&
                  change.revision_id !== undefined &&
                  isNpmManifest(change.path)
                ) {
                  manifests.set(change.path, change.revision_id);
                }
              }
              nextManifests = manifests;
              for (const [path, revision] of [...manifests].toSorted(([a], [b]) =>
                byCodeUnit(a, b),
              )) {
                if (stop !== undefined) return;
                const build = await deps.extractBuild();
                if (stop !== undefined) return;
                const writeSeq = deps.nextWriteSeq();
                const dir = parentOf(path);
                const manOp = npmManifestOp(
                  path,
                  revision,
                  nextConfigTexts.get(path),
                  batchTsProject.packageJsons.get(dir === WORKSPACE_ROOT ? '' : dir),
                  writeSeq,
                  build,
                );
                const manReceipt = await deps.write(manOp);
                addReceipt(manReceipt);
                sweptBy.set(manOp, manReceipt);
                lastCodeSeq = writeSeq;
                if (manReceipt.applied) manifestOps.push(manOp);
              }
            }

            // Schema version 15 (ND-17, U5a): a pyproject.toml's manifest reads its own text alone,
            // so only a batch that creates, changes or moves one writes it.
            for (const change of batch.changes) {
              if (
                change.kind === 'deleted' ||
                change.entry !== 'file' ||
                change.revision_id === undefined ||
                !isPyprojectFile(change.path)
              ) {
                continue;
              }
              const build = await deps.extractBuild();
              if (stop !== undefined) return;
              const writeSeq = deps.nextWriteSeq();
              const pyOp = pypiManifestOp(
                change.path,
                change.revision_id,
                nextPyprojectTexts.get(change.path),
                writeSeq,
                build,
              );
              const pyReceipt = await deps.write(pyOp);
              addReceipt(pyReceipt);
              sweptBy.set(pyOp, pyReceipt);
              lastCodeSeq = writeSeq;
              if (pyReceipt.applied) manifestOps.push(pyOp);
            }

            if (resolveOutcome?.kind === 'resolved') {
              const dependentSet = new Set(resolveOutcome.dependents);
              for (const path of resolveOutcome.cascade) {
                if (stop !== undefined) return;
                if (!dependentSet.has(path) && !staleOrigins.has(path)) continue;
                const result = await rewriteCascadeFile(
                  path,
                  resolveOutcome,
                  packageScopeOf(batchTsProject, nextPyprojectTexts),
                );
                if (stop !== undefined) return;
                if (result.kind === 'skipped') continue;
                if (result.kind === 'mismatch') {
                  redeliver.push(result.message);
                  continue;
                }
                addCascadeReceipt(result.receipt);
                sweptBy.set(result.op, result.receipt);
                lastCodeSeq = result.writeSeq;
                rewritten.push(path);
                if (result.receipt.applied) {
                  cascadeOps.push(result.op);
                }
              }

              if (resolveOutcome.deferred.length > 0) {
                if (stop !== undefined) return;
                const origins = batchOrigins();
                const entries: { file: WorkspacePath; stale_reason: string }[] = [];
                for (const path of resolveOutcome.deferred) {
                  const union = new Set<WorkspacePath>([
                    ...origins,
                    ...(staleOrigins.get(path) ?? []),
                  ]);
                  newStale.set(path, union);
                  entries.push({
                    file: path,
                    stale_reason: [...union]
                      .toSorted(byCodeUnit)
                      .map((origin) => makeNodeId({ form: 'file', path: origin }))
                      .join(', '),
                  });
                }
                addCascadeReceipt(
                  await deps.write({
                    kind: 'mark-stale',
                    seq: deps.nextWriteSeq(),
                    files: entries,
                  }),
                );
              }
            }
            /* oxlint-enable no-await-in-loop */
          }

          const at = deps.now();
          if (stop !== undefined) return;

          const advanceHeldCode = (): void => {
            for (const file of [...deletedFiles, ...codeless]) {
              heldCode.forget(file);
              heldFiles.delete(file);
              heldReads.forget(file);
            }
            for (const { op: repOp, ids } of replaceOps.values()) {
              heldCode.hold(repOp.file, ids);
            }
            for (const manOp of manifestOps) {
              heldCode.hold(
                manOp.file,
                manOp.nodes.filter((node) => node.label === 'MANIFEST').map((node) => node.key),
              );
            }
            heldManifests = nextManifests;
            heldPyprojectTexts = new Map(nextPyprojectTexts);
            for (const entry of extracted) {
              heldFiles.set(entry.path, compactFile(entry.file));
            }
            for (const file of [
              ...deletedFiles,
              ...codeless,
              ...extracted.map((entry) => entry.path),
              ...rewritten,
            ]) {
              staleOrigins.delete(file);
            }
            for (const [path, origins] of newStale) staleOrigins.set(path, origins);
            if (changedAmbient) heldAmbient = new Map(nextAmbient);
            if (changedConfig) {
              heldConfigTexts = new Map(nextConfigTexts);
              heldConfigUnread = new Map(nextConfigUnread);
              heldExtends = new Set(nextExtends);
              heldTsProject = batchTsProject;
            }
            if (resolveOutcome !== undefined && lastCodeSeq !== undefined) {
              heldBatches = resolveOutcome.kind === 'resolved' ? resolveOutcome.batches : new Map();
              deps.recordResolve(resolveOutcome, lastCodeSeq);
            } else if (resolveOutcome !== undefined) {
              heldBatches = resolveOutcome.kind === 'resolved' ? resolveOutcome.batches : new Map();
            }
            if (resolveOutcome !== undefined) {
              const passReads =
                resolveOutcome.kind === 'resolved' ? resolveOutcome.reads : undefined;
              for (const [path, reads] of passReads ?? []) {
                heldReads.hold(path, reads);
              }
              readsIncomplete = passReads === undefined;
            }
          };

          const emitCodeWarnings = (): void => {
            if (stop !== undefined) return;
            for (const message of failureWarnings(failures, reported)) {
              emit({ kind: 'warning', message }, at);
            }
            for (const message of noModuleWarnings) {
              emit({ kind: 'warning', message }, at);
            }
            for (const message of [...configWarnings, ...validityWarnings, ...pyprojectWarnings]) {
              emit({ kind: 'warning', message }, at);
            }
            for (const message of resolveWarnings) {
              emit({ kind: 'warning', message }, at);
            }
            for (const message of redeliver) {
              emit({ kind: 'warning', message }, at);
            }
            // Decision 197: a rescan re-delivers each such dependent as a changed file (the session
            // still holds its earlier revision: the batch that wrote part of it was degraded).
            if (redeliver.length > 0) {
              disarm();
              session?.rescan();
            }
          };

          if (batch.cause === 'initial') {
            for (const change of batch.changes) {
              held.advance(change);
            }
            advanceHeldCode();
            emit({ kind: 'ready', root: req.config.root, report, graphSeq: 0 }, at);
            readyEmitted = true;
            flushWarnings();
            emitCodeWarnings();
            return;
          }

          if (batch.changes.length === 0 && sideChanges.length === 0) return;

          const deltas: GraphDelta[] = [];
          for (let i = 0; i < batch.changes.length; i += 1) {
            const change = batch.changes[i];
            if (change === undefined) continue;
            const fsDeltas = toBatchDeltas([change], deps.languageOf, held, graphSeq + 1);
            for (const delta of fsDeltas) {
              deltas.push(delta);
              graphSeq = delta.seq;
            }
            const deletesForChange = deleteOps.get(i);
            if (deletesForChange !== undefined) {
              for (const delOp of deletesForChange) {
                const codeDelta = toCodeDelta(
                  delOp,
                  heldCode.idsOf(delOp.file),
                  graphSeq + 1,
                  sweptBy.get(delOp)?.removedSymbolIds,
                  sweptBy.get(delOp)?.removedPackageIds,
                );
                if (codeDelta !== undefined) {
                  deltas.push(codeDelta);
                  graphSeq = codeDelta.seq;
                }
              }
            }
            const replaceForChange = replaceOps.get(i);
            if (replaceForChange !== undefined) {
              const codeDelta = toCodeDelta(
                replaceForChange.op,
                heldCode.idsOf(replaceForChange.op.file),
                graphSeq + 1,
                sweptBy.get(replaceForChange.op)?.removedSymbolIds,
                sweptBy.get(replaceForChange.op)?.removedPackageIds,
              );
              if (codeDelta !== undefined) {
                deltas.push(codeDelta);
                graphSeq = codeDelta.seq;
              }
            }
          }
          for (const manOp of manifestOps) {
            const codeDelta = toCodeDelta(
              manOp,
              heldCode.idsOf(manOp.file),
              graphSeq + 1,
              sweptBy.get(manOp)?.removedSymbolIds,
              sweptBy.get(manOp)?.removedPackageIds,
            );
            if (codeDelta !== undefined) {
              deltas.push(codeDelta);
              graphSeq = codeDelta.seq;
            }
          }
          const ownGraphSeq = graphSeq;
          const cascadeDeltas: GraphDelta[] = [];
          for (const depOp of cascadeOps) {
            const codeDelta = toCodeDelta(
              depOp,
              heldCode.idsOf(depOp.file),
              graphSeq + 1,
              sweptBy.get(depOp)?.removedSymbolIds,
              sweptBy.get(depOp)?.removedPackageIds,
            );
            if (codeDelta !== undefined) {
              cascadeDeltas.push(codeDelta);
              graphSeq = codeDelta.seq;
            }
          }
          advanceHeldCode();

          const t1_t2 = batch.clock.settledAt - batch.clock.firstEventAt;
          const t2_t3 = at - batch.clock.settledAt;
          emit(
            {
              kind: 'batch',
              cause: batch.cause,
              changes: batch.changes,
              write: { nodesWritten, edgesWritten, statementCount },
              latencyMs: { t0_t1: null, t1_t2, t2_t3, total: t1_t2 + t2_t3 },
              deltas,
              graphSeq: ownGraphSeq,
            },
            at,
          );
          if (cascadeWrote) {
            emit(
              {
                kind: 'batch',
                cause: 'cascade',
                origins: batchOrigins(),
                changes: [],
                write: {
                  nodesWritten: cascadeNodes,
                  edgesWritten: cascadeEdges,
                  statementCount: cascadeStatements,
                },
                latencyMs: { t0_t1: null, t1_t2: 0, t2_t3, total: t2_t3 },
                deltas: cascadeDeltas,
                graphSeq,
              },
              at,
            );
          }
          emitCodeWarnings();
        };

        const sink: WatchSink = {
          async onBatch(batch) {
            if (stop !== undefined) return;
            batchRunning = true;
            batchWaiting = true;
            cancelDrainTimer();
            try {
              // Only the running step is awaited; it starts no further file once `batchWaiting` is set.
              if (drainRunning !== undefined) await drainRunning;
              batchWaiting = false;
              drainHalted = false;
              await processBatch(batch);
            } finally {
              batchRunning = false;
              batchWaiting = false;
              scheduleDrain();
            }
          },
        };

        try {
          session = await createWatchSession({
            root: req.config.root,
            backend: deps.backend,
            // What the walk pruned is not watched: on Linux each watched directory costs one inotify
            // watch. A directory excluded only after this walk is watched, and `admit` drops it.
            ignore: indexRun.walk.skippedDirectories.map((dir) => join(req.config.root, dir)),
            sink,
            probe,
            admit,
            seed: { files: seedFiles, directories: seedDirectories },
            now: deps.now,
            ...(req.config.trailingMs !== undefined ? { trailingMs: req.config.trailingMs } : {}),
            ...(req.config.ceilingMs !== undefined ? { ceilingMs: req.config.ceilingMs } : {}),
            ...(deps.timers !== undefined ? { timers: deps.timers } : {}),
            onRescanDone: arm,
            onError(error) {
              if (stop !== undefined) return;
              if (error.fatal) {
                requestStop({ reason: 'error', failure: toFailure(error, req.config.root) });
                return;
              }
              emitWarning(`${error.code}: ${error.message}`);
            },
            onDegraded(paths, error) {
              if (stop !== undefined) return;
              emitWarning(
                `${paths.length} path(s) not written (${paths.join(', ')}): ${errorMessage(error)}`,
              );
            },
          });
        } catch (error) {
          requestStop({ reason: 'error', failure: toFailure(error, req.config.root) });
        }

        if (session !== undefined && stop === undefined) {
          arm();
          unsubscribe = req.rescan?.subscribe(() => {
            if (stop !== undefined) return;
            disarm();
            session?.rescan();
          });
        }

        if (session !== undefined) {
          await stopped;
        }
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    disarm();
    cancelDrainTimer();
    unsubscribe?.();
    if (session !== undefined) {
      try {
        await session.close();
      } catch {
        // Contain a failing close so `closed` is still emitted and watch() never rejects.
      }
    }
    flushWarnings();
    const finalStop: Stop = stop ?? { reason: 'signal' };
    if (finalStop.reason === 'error') {
      emit({ kind: 'error', error: finalStop.failure });
    }
    emit({ kind: 'closed', reason: finalStop.reason });
  }
}
