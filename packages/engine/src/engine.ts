// createEngine: the engine's one constructor. Only a front door (apps/*) calls it (03-architecture §2
// rule 3, check-deps rule engine-call-site); this package defines it and never calls it.

import { realpath } from 'node:fs/promises';
import { createExtractor, type ExtractedFile, type Extractor } from '@cpg/extract';
import {
  CPG_SCHEMA,
  isWorkspacePath,
  NODE_LABELS,
  WORKSPACE_ROOT,
  type GraphPayload,
  type SchemaDocInput,
  type WorkspacePath,
} from '@cpg/model';
import {
  BUILTIN_LANGUAGES,
  createLanguageRegistry,
  createParseService,
  type ParseService,
  type ParseServiceOptions,
} from '@cpg/parse';
import {
  NullResolver,
  PythonPathResolver,
  type ProcessHost,
  type PythonPathOptions,
  type Resolver,
} from '@cpg/resolve';
import { createMemoryStore, type GraphSink, type MemoryStore } from '@cpg/sink';
import {
  toWriteOp,
  type EdgeRow,
  type GraphStore,
  type NodeRow,
  type WriteOp,
  type WriteReceipt,
} from '@cpg/store';
import { createParcelWatchBackend, type TimerApi, type WatchBackend } from '@cpg/watch';
import {
  attachSourceFile,
  createCodeTier,
  failureWarnings,
  type CodeTierFailure,
  type CodeTierResult,
} from './code-tier';
import { createNullGraphStore } from './null-graph-store';
import type {
  ConsumerSwitches,
  CpgEngine,
  EngineSession,
  IndexConfig,
  IndexedFile,
  IndexProgress,
  IndexReport,
  IndexRequest,
  IndexWalk,
  StoreTarget,
  VerifyConfig,
  VerifyReport,
  WatchEvent,
  WatchRequest,
} from './port';
import {
  runResolvePass,
  type ResolvedFile,
  type ResolvePassOutcome,
  type SourceRootsSetting,
} from './resolve-pass';
import { verifyStore, type ResolveRecord } from './verify';
import { filesystemTier, type FilesystemTier } from './walker/filesystem-tier';
import { walkWorkspace, type WalkedFile, type WalkResult } from './walker/walker';
import { runWatch, type IndexRun } from './watch';

export interface EngineConfig {
  /** identity.version: the front door's manifest version, never a literal (C-CLI I-13). */
  readonly version: string;
  /** The resolved switches: the engine builds only the sinks they enable (owner decision 5). */
  readonly consumers: ConsumerSwitches;
  /**
   * The grammar directory the front door chose, absolute (controller decision 100; C-PARSE I11's
   * `explicit` rule: the CLI passes CPG_GRAMMAR_DIR resolved against its cwd). Absent: the grammar
   * package's own directory. A directory that does not hold the grammar is a warning, never fatal.
   */
  readonly grammarDir?: string;
  /**
   * The folder holding web-tree-sitter's own `web-tree-sitter.wasm`, absolute (stop-list 192;
   * C-PARSE Q1): the code tier's ParseServiceOptions.runtimeDir. The VS Code extension gives the
   * folder of its install that `bun run compile` copies it into. Absent: web-tree-sitter's own folder,
   * so CPG_GRAMMAR_DIR still names a folder of grammars only. A folder without it is a warning
   * (`runtime-unavailable`), never fatal.
   */
  readonly runtimeDir?: string;
}

/** A durable store sink: MemoryStore now, FalkorStore at U5. */
export type EngineSink = GraphSink & GraphStore;

/**
 * The chain links the resolve pass builds when `EngineDeps.createResolvers` is absent, fresh on
 * every call, given python-path's options: `[new PythonPathResolver(options), new NullResolver()]`
 * (C-RESOLVE default_chains v1_python_cli). Exported so a caller that wraps the links (the resolver
 * harness, U6c.3a) wraps the ones that ship.
 */
export function defaultResolvers(_options: PythonPathOptions): readonly Resolver[] {
  throw new Error('SEAT: defaultResolvers (U6c.3a)');
}

export interface EngineDeps {
  /** Host-adapter sinks (e.g. the VS Code panel's, U3), written after the built-in ones. */
  readonly sinks?: readonly EngineSink[];
  /**
   * The instance to use as the built-in memory store; a test plants graphs in it. A MemoryStore,
   * because inspect reads it whole (`readAll`).
   */
  readonly memoryStore?: MemoryStore;
  /**
   * The resolve pass's chain links, in chain order, built afresh for each pass (index, and each
   * watch batch that writes the code tier), given python-path's options (`sourceRoots` from config,
   * decision 131). Default: `[new PythonPathResolver(options), new NullResolver()]` (C-RESOLVE
   * default_chains v1_python_cli).
   */
  readonly createResolvers?: (options: PythonPathOptions) => readonly Resolver[];
  /** SEAT: accepted and unused until the LSP driver (U8). */
  readonly processHost?: ProcessHost;
  /**
   * The backend `watch` subscribes with. Default: @parcel/watcher (`createParcelWatchBackend`), on
   * `now`, with node's `realpath` so macOS real paths map back onto the root.
   */
  readonly watchBackend?: WatchBackend;
  /**
   * The clock `watch` stamps with: WatchEvent `at`, the session's `clock.settledAt`, the end of a
   * write, and the default backend's `observedAt` (C-CLI I-30). Default `Date.now`, looked up at
   * each call.
   */
  readonly now?: () => number;
  /** The watch session's timers (debounce, retry backoff). Default: the global ones. */
  readonly timers?: TimerApi;
  /**
   * The code tier's extractor; its `grammars` are the languages the code tier runs for (decision
   * 96). Default: `createExtractor()` from @cpg/extract.
   */
  readonly extractor?: Extractor;
  /**
   * Builds the engine's one ParseService, on the first file the code tier parses (decision 100).
   * Default: @cpg/parse's `createParseService`.
   */
  readonly createParseService?: (options: ParseServiceOptions) => ParseService;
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

/**
 * Paths the store still holds as FILE or DIRECTORY nodes that the walk did not find for that label
 * (decision 77, S25-2): never the root `'.'` (C-STORE INV-7), never non-workspace paths, no
 * duplicates. Every other node type is ignored.
 */
function stalePaths(payload: GraphPayload, walk: WalkResult): readonly WorkspacePath[] {
  const walkedFiles = new Set<string>(walk.files.map((file) => file.path));
  const walkedDirs = new Set<string>(walk.directories.map((dir) => dir.path));
  const removals = new Set<WorkspacePath>();
  for (const node of payload.nodes) {
    if (node.type !== 'FILE' && node.type !== 'DIRECTORY') continue;
    const path = node.data?.['path'];
    if (typeof path !== 'string' || path === WORKSPACE_ROOT || !isWorkspacePath(path)) continue;
    if (node.type === 'FILE' ? !walkedFiles.has(path) : !walkedDirs.has(path)) {
      removals.add(path);
    }
  }
  return [...removals];
}

const FILE_OWNED_LABELS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.ownership === 'file-owned').map((spec) => spec.label),
);

interface CodeTierEntry {
  readonly file: WalkedFile & { readonly language: string };
  readonly result: CodeTierResult;
}

/**
 * File-owned node ids grouped by their `data.file` string in `payload` order (decisions 101, 102):
 * decides which removed paths need a `delete-file` op and seeds `IndexRun.heldCode`.
 */
function heldCodeFromPayload(payload: GraphPayload): Map<WorkspacePath, string[]> {
  const held = new Map<WorkspacePath, string[]>();
  for (const node of payload.nodes) {
    if (!FILE_OWNED_LABELS.has(node.type)) continue;
    const file = node.data?.['file'];
    if (typeof file !== 'string' || !isWorkspacePath(file)) continue;
    const ids = held.get(file);
    if (ids !== undefined) {
      ids.push(node.id);
    } else {
      held.set(file, [node.id]);
    }
  }
  return held;
}

function unbuiltConsumers(consumers: ConsumerSwitches): readonly string[] {
  const parts: string[] = [];
  if (consumers.store === 'falkor') parts.push('consumers.store falkor (FalkorStore, U5)');
  return parts;
}

export function createEngine(config: EngineConfig, deps: EngineDeps = {}): CpgEngine {
  // REAL
  const memory: MemoryStore = deps.memoryStore ?? createMemoryStore({ id: 'memory' });
  const hostSinks: readonly EngineSink[] = deps.sinks ?? [];
  const sinks: readonly EngineSink[] = [memory, ...hostSinks];
  const registry = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) {
    registry.register(lang);
  }
  registry.freeze();
  const languageOf = (p: string): string | undefined => registry.languageForPath(p);
  const extractor = deps.extractor ?? createExtractor();
  const codeTier = createCodeTier({
    registry,
    extractor,
    createParseService: deps.createParseService ?? createParseService,
    ...(config.grammarDir !== undefined ? { grammarDir: config.grammarDir } : {}),
    ...(config.runtimeDir !== undefined ? { runtimeDir: config.runtimeDir } : {}),
  });

  const createLinks =
    deps.createResolvers ??
    ((options: PythonPathOptions): readonly Resolver[] => [
      new PythonPathResolver(options),
      new NullResolver(),
    ]);
  let resolveRecord: ResolveRecord | undefined;

  function recordResolve(outcome: ResolvePassOutcome, throughSeq: number): void {
    resolveRecord =
      outcome.kind === 'resolved'
        ? { kind: 'resolved', summary: outcome.summary, throughSeq }
        : { kind: 'failed', message: outcome.message, throughSeq };
  }

  async function writeAll(op: WriteOp): Promise<WriteReceipt> {
    // Sequential by design: write each sink in order, never Promise.all.
    const first = await memory.write(op);
    /* oxlint-disable no-await-in-loop */
    for (const sink of hostSinks) {
      await sink.write(op);
    }
    /* oxlint-enable no-await-in-loop */
    return first;
  }

  /**
   * Walks the workspace and writes one `merge-filesystem` op, followed by one `replace-file` per
   * extracted file (walk order) and one `delete-file` per removed path that held file-owned nodes
   * (with a session). With a session, reads the built-in memory store once so paths the walk did
   * not find for their label are removed across every sink (decisions 77, 101); a dry run
   * (`session === null`) reads nothing and writes `merge-filesystem` and `replace-file` ops (no
   * `delete-file`s) to a NullGraphStore.
   */
  async function runIndex(
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
  ): Promise<IndexRun> {
    if (req.resumeFrom !== null) {
      throw new Error('SEAT: resumeFrom: v1 index is not resumable; pass null');
    }
    const start = performance.now();
    const codeResults: CodeTierEntry[] = [];
    const walkResult = await walkWorkspace({
      root: req.config.root,
      languageOf,
      ...(req.config.include !== undefined ? { include: req.config.include } : {}),
      ...(req.config.exclude !== undefined ? { exclude: req.config.exclude } : {}),
      ...(req.config.maxFileSizeBytes !== undefined
        ? { maxFileSizeBytes: req.config.maxFileSizeBytes }
        : {}),
      onFile: async (file, bytes) => {
        if (signal.aborted || file.language === null || !codeTier.covers(file.language)) {
          return;
        }
        const coveredFile: WalkedFile & { readonly language: string } = {
          ...file,
          language: file.language,
        };
        const result = await codeTier.run(coveredFile, bytes);
        codeResults.push({ file: coveredFile, result });
      },
    });
    onProgress({ phase: 'walked', filesTotal: walkResult.files.length });

    const { stats } = walkResult;
    const walk: IndexWalk = {
      filesSeen: stats.filesSeen,
      filesIndexed: walkResult.files.length - stats.filesUnsupported,
      filesExcluded: stats.filesExcluded,
      filesUnsupported: stats.filesUnsupported,
      filesTooLarge: stats.filesTooLarge,
      filesFailed: stats.filesFailed,
    };

    const warnings: string[] = [];
    const uncovered = new Set<string>();
    for (const file of walkResult.files) {
      if (file.language !== null && !codeTier.covers(file.language)) {
        uncovered.add(file.language);
      }
    }
    if (uncovered.size > 0) {
      const langs = [...uncovered].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      warnings.push(`no extractor for ${langs.join(', ')} yet (U6b)`);
    }

    const reportedFailures = new Set<string>();
    const failures: CodeTierFailure[] = [];
    for (const entry of codeResults) {
      if (entry.result.kind === 'failed') {
        failures.push({
          path: entry.file.path,
          language: entry.file.language,
          code: entry.result.code,
          message: entry.result.message,
        });
      }
    }
    warnings.push(...failureWarnings(failures, reportedFailures));

    if (signal.aborted) {
      if (walk.filesIndexed === 0) {
        warnings.push(`no files indexed under ${req.config.root}`);
      }
      return {
        report: {
          root: req.config.root,
          walk,
          files: [],
          nodesWritten: 0,
          edgesWritten: 0,
          durationMs: performance.now() - start,
          dryRun: req.session === null,
          interrupted: true,
          warnings,
          // SEAT: FalkorStore (U5) will report the target it dialled; the memory store dials none.
          target: null,
          consumers: [],
        },
        walk: walkResult,
        // REAL
        heldCode: new Map(),
        reportedFailures,
        extracted: new Map(),
        resolved: new Map(),
      };
    }

    const extractedFiles: ExtractedFile[] = [];
    for (const entry of codeResults) {
      if (entry.result.kind === 'extracted') {
        extractedFiles.push(entry.result.file);
      }
    }
    const sourceRoots: SourceRootsSetting = req.config.resolve?.python?.sourceRoots ?? 'auto';
    const pass = await runResolvePass(extractedFiles, {
      rootPath: req.config.root,
      sourceRoots,
      createLinks,
    });
    if (pass.kind === 'failed') {
      warnings.push(`resolve pass failed: ${pass.message}`);
    }

    const tier = filesystemTier(walkResult);
    const fileCounts = new Map<WorkspacePath, { readonly nodes: number; readonly edges: number }>();
    const heldCode = new Map<WorkspacePath, readonly string[]>();
    let nodesWritten = 0;
    let edgesWritten = 0;

    async function writeCodeTier(
      write: (op: WriteOp) => Promise<WriteReceipt>,
      deletes: readonly WorkspacePath[],
      trackHeld: Map<WorkspacePath, readonly string[]> | undefined,
    ): Promise<number | undefined> {
      const appliedReplaces: { readonly file: WorkspacePath; readonly ids: readonly string[] }[] =
        [];
      let lastCodeSeq: number | undefined;
      /* oxlint-disable no-await-in-loop */
      for (const entry of codeResults) {
        if (entry.result.kind !== 'extracted') continue;
        const resolved: ResolvedFile | undefined =
          pass.kind === 'resolved' ? pass.files.get(entry.file.path) : undefined;
        const seq = memory.nextWriteSeq();
        const { op, attached } = attachSourceFile(
          toWriteOp(resolved?.file ?? entry.result.file, resolved?.resolved ?? [], seq),
        );
        if (!attached) {
          warnings.push(`code tier: ${entry.file.path}: no MODULE, so no SOURCE_FILE edge`);
        }
        const receipt = await write(op);
        lastCodeSeq = seq;
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
        fileCounts.set(entry.file.path, {
          nodes: entry.result.file.nodes.length,
          edges: op.edges.length,
        });
        if (receipt.applied) {
          appliedReplaces.push({
            file: entry.file.path,
            ids: entry.result.file.nodes.map((node) => node.id),
          });
        }
      }
      for (const file of deletes) {
        const seq = memory.nextWriteSeq();
        const receipt = await write({ kind: 'delete-file', file, seq });
        lastCodeSeq = seq;
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
      }
      /* oxlint-enable no-await-in-loop */
      if (trackHeld !== undefined) {
        for (const file of deletes) {
          trackHeld.delete(file);
        }
        for (const { file, ids } of appliedReplaces) {
          if (ids.length > 0) {
            trackHeld.set(file, ids);
          } else {
            trackHeld.delete(file);
          }
        }
      }
      return lastCodeSeq;
    }

    if (req.session === null) {
      const op = toMergeFilesystemOp(tier);
      const nullStore = createNullGraphStore();
      await nullStore.open();
      try {
        const receipt = await nullStore.write(op);
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
        await writeCodeTier((nextOp) => nullStore.write(nextOp), [], undefined);
      } finally {
        await nullStore.close();
      }
    } else {
      const payload = await memory.readAll();
      const removals = stalePaths(payload, walkResult);
      const op = toMergeFilesystemOp(tier, removals);
      const receipt = await writeAll(op);
      nodesWritten += receipt.nodesWritten;
      edgesWritten += receipt.edgesWritten;
      for (const [file, ids] of heldCodeFromPayload(payload)) {
        heldCode.set(file, ids);
      }
      const deletes = removals.filter((file) => heldCode.has(file));
      const lastCodeSeq = await writeCodeTier(writeAll, deletes, heldCode);
      recordResolve(pass, lastCodeSeq ?? resolveRecord?.throughSeq ?? -1);
    }

    if (walk.filesIndexed === 0) {
      warnings.push(`no files indexed under ${req.config.root}`);
    }

    onProgress({ phase: 'written', filesTotal: walkResult.files.length });

    const files: IndexedFile[] = walkResult.files
      .filter((f) => f.language !== null)
      .map((f) => {
        const counts = fileCounts.get(f.path);
        return {
          path: f.path,
          revision_id: f.revision_id,
          nodes: counts?.nodes ?? 0,
          edges: counts?.edges ?? 0,
        };
      })
      .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const extracted = new Map<WorkspacePath, ExtractedFile>();
    if (req.session !== null) {
      for (const file of extractedFiles) {
        extracted.set(file.path, file);
      }
    }

    return {
      report: {
        root: req.config.root,
        walk,
        files,
        nodesWritten,
        edgesWritten,
        durationMs: performance.now() - start,
        dryRun: req.session === null,
        interrupted: false,
        warnings,
        // SEAT: FalkorStore (U5) will report the target it dialled; the memory store dials none.
        target: null,
        consumers: req.session === null ? [] : sinks.map((s) => s.id),
      },
      walk: walkResult,
      // REAL
      heldCode,
      reportedFailures,
      extracted,
      resolved: pass.kind === 'resolved' ? pass.batches : new Map(),
    };
  }

  return {
    identity: {
      name: '@cpg/engine',
      version: config.version,
      languages: registry.ids(),
    },

    async connect(
      target: StoreTarget,
      _opts: { readonly readOnly: boolean },
    ): Promise<EngineSession> {
      const unbuilt = unbuiltConsumers(config.consumers);
      if (unbuilt.length > 0) {
        throw new Error(`SEAT: not built yet: ${unbuilt.join('; ')}`);
      }
      // SEAT: FalkorStore at U5 — does not dial target.
      /* oxlint-disable no-await-in-loop */
      for (const sink of sinks) {
        await sink.open();
      }
      /* oxlint-enable no-await-in-loop */
      return {
        target,
        async close(): Promise<void> {
          /* oxlint-disable no-await-in-loop */
          for (const sink of sinks) {
            await sink.close();
          }
          /* oxlint-enable no-await-in-loop */
        },
      };
    },

    async index(
      req: IndexRequest,
      onProgress: (progress: IndexProgress) => void,
      signal: AbortSignal,
    ): Promise<IndexReport> {
      return (await runIndex(req, onProgress, signal)).report;
    },

    watch(
      req: WatchRequest,
      onEvent: (event: WatchEvent) => void,
      signal: AbortSignal,
    ): Promise<void> {
      const readNow = (): number => (deps.now ?? Date.now)();
      const backend = deps.watchBackend ?? createParcelWatchBackend({ now: readNow, realpath });
      return runWatch(
        {
          runIndex,
          write: writeAll,
          languageOf,
          codeTier,
          nextWriteSeq: () => memory.nextWriteSeq(),
          resolvePass: (files, held, resolve) =>
            runResolvePass(files, {
              rootPath: req.config.root,
              sourceRoots: req.config.resolve?.python?.sourceRoots ?? 'auto',
              createLinks,
              held,
              resolve,
            }),
          recordResolve,
          backend,
          now: readNow,
          ...(deps.timers !== undefined ? { timers: deps.timers } : {}),
        },
        req,
        onEvent,
        signal,
      );
    },

    async verify(
      _session: EngineSession,
      verifyConfig: VerifyConfig,
      expected: IndexReport | null,
    ): Promise<VerifyReport> {
      // REAL; SEAT: _session is unused because dialling a target is U5 — every session reaches
      // the built-in memory store.
      if (expected !== null) {
        throw new Error(
          'SEAT: verify against an expected IndexReport lands with its first caller (C-CLI Q9)',
        );
      }
      return verifyStore(memory, verifyConfig, languageOf, resolveRecord);
    },

    async inspect(_session: EngineSession, _config: IndexConfig): Promise<GraphPayload> {
      // REAL; SEAT: _session is unused until a store dials a target (U5) — every session reaches
      // the built-in memory store.
      return memory.readAll();
    },

    schema(): SchemaDocInput {
      // REAL
      return CPG_SCHEMA;
    },
  };
}
