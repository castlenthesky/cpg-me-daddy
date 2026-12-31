// REAL (BMO-161 RED, controller decision 323): one run of one configuration on a fresh copy of the
// workspace: the index, then (unless auto-index) a watch session with the per-save loop, the export
// changes and the renames, memory sampled throughout. In-process, built packages, the real watcher.
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import {
  createEngine,
  defaultResolvers,
  type CpgEngine,
  type EngineDeps,
  type StoreTarget,
  type WatchEvent,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import type { Resolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { bucketOf, type MachineLoad } from '../resolver/latency';
import type { ConfigName } from './args';
import { matchActions, type Action, type ActionTiming } from './events';
import { callsLinks, linkedCalls } from './links';
import { CALL_BUCKETS, type FileRow } from './sample';
import { sessionChecker, type SessionChecker } from './session';
import { timed, type LinkTiming } from './timing';

/** Decision 323 Q2: on every G and B+G number. */
export const EMULATED = 'emulated session server';

/** The label a configuration's numbers carry: EMULATED for G and BG, '' otherwise. */
export function labelOf(config: ConfigName): string {
  return config === 'G' || config === 'BG' ? EMULATED : '';
}

interface Samples {
  readonly saves: readonly FileRow[];
  readonly cascade: readonly FileRow[];
  readonly renames: readonly FileRow[];
}

export interface RunOptions {
  /** The run's own copy of the workspace (absolute); the run writes in it. */
  readonly root: string;
  readonly config: ConfigName;
  /** 1-based, for the record. */
  readonly run: number;
  readonly samples: Samples;
  /** Saves per file, and export changes and renames per file. */
  readonly rounds: number;
  /** An action is done when no event came for this long after its last one (cap 60 s). */
  readonly quietMs: number;
  /** Memory sampled this often through the run. */
  readonly sampleEveryMs: number;
  /** FalkorDB on localhost at this port instead of the memory store. */
  readonly falkordbPort: number | null;
  /** Only the index and the per-save loop. */
  readonly savesOnly: boolean;
  /** Called once with the index's graph, as read at ready. Optional: main.ts dumps its CALLS links. */
  readonly onIndexGraph?: (graph: GraphPayload) => void;
}

export interface MemorySample {
  /** VmRSS of the harness process and of all its child processes, summed per side (kB). */
  readonly engineRssKiB: number;
  readonly childrenRssKiB: number;
  /** VmHWM, the same way (kB). */
  readonly engineHwmKiB: number;
  readonly childrenHwmKiB: number;
}

export interface RunIo {
  /** A new checker link: in a measured run, BasedpyrightResolver over basedpyright-langserver. */
  readonly makeChecker: () => Resolver;
  readonly memory: () => MemorySample;
  readonly machineLoad: () => MachineLoad;
  /** Checker server processes still alive (after the session closed: should be 0). */
  readonly serversLeft: () => number;
}

interface SaveRecord {
  readonly file: string;
  /** Its CALL_BUCKETS label. */
  readonly bucket: string;
  /** 1-based. */
  readonly round: number;
  readonly timing: ActionTiming;
  /** Every link resolve() timed between this save's t0 and its done. */
  readonly links: readonly LinkTiming[];
  /** CALLS edges from the file's CALLs: at the index, and once the save is done. */
  readonly callsEdges: { readonly index: number; readonly now: number };
}

interface CascadeRecord {
  readonly file: string;
  readonly round: number;
  readonly change: 'add' | 'remove';
  readonly timing: ActionTiming;
}

interface RenameRecord {
  readonly from: string;
  readonly to: string;
  readonly move: 'rename' | 'move';
  readonly phase: 'away' | 'back';
  readonly round: number;
  readonly timing: ActionTiming;
  /** Phase back: whether the store's CALLS and IMPORTS edges equal those just before away. Away: null. */
  readonly restored: boolean | null;
}

export interface RunResult {
  readonly config: ConfigName;
  readonly label: string;
  readonly run: number;
  readonly load: { readonly start: MachineLoad; readonly end: MachineLoad };
  readonly index: {
    readonly wallMs: number;
    readonly calls: number;
    readonly linked: number;
    /** `<status> <resolvedBy>` of every CALLS edge, counted. */
    readonly edgesBy: Readonly<Record<string, number>>;
    readonly degradedBatches: number;
    readonly timedOutSites: number;
    readonly links: readonly LinkTiming[];
  };
  readonly saves: readonly SaveRecord[];
  readonly cascades: readonly CascadeRecord[];
  readonly renames: readonly RenameRecord[];
  readonly memory: {
    /** engine + children VmRSS once the index is ready and the session is quiet. */
    readonly restAfterReadyKiB: number;
    /** The same after the last action. */
    readonly restAfterLoopsKiB: number;
    /** The largest engine + children VmRSS sampled. */
    readonly peakKiB: number;
    readonly hwmEngineKiB: number;
    readonly hwmChildrenKiB: number;
  };
  /** From the abort to the watch settling, and the session checker disposed. */
  readonly closeMs: number;
  readonly serversLeft: number;
}

const now = (): number => performance.now();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const callsEdgesOf = (graph: GraphPayload, file: string): number =>
  callsLinks(graph).filter((l) => l.call.startsWith(`file:${file}:`)).length;

const hasStaleFile = (graph: GraphPayload): boolean =>
  graph.nodes.some((n) => n.type === 'FILE' && n.data?.status === 'stale');

const edgeKeys = (graph: GraphPayload): string[] =>
  graph.edges
    .filter((e) => e.type === 'CALLS' || e.type === 'IMPORTS')
    .map((e) => `${String(e.type)} ${e.source} -> ${e.target}`)
    .toSorted();

/**
 * One run. The chain, by configuration (every link wrapped by timed(); config.resolve.python.basedpyright):
 * - A: off; createResolvers the defaults.
 * - B: fill; locateChecker found, createChecker `io.makeChecker()` (one per index pass, the engine's rule).
 * - auto-index: auto, the same createChecker; the index alone (engine.index), no session.
 * - G: off; one sessionChecker over `io.makeChecker()` for the run; createResolvers
 *   `[session link, ...defaults]` for the index and every save.
 * - BG: off; the same session; createResolvers `[...defaults, session link]`.
 * Steps:
 * 1. machine load; memory sampling starts.
 * 2. engine.watch on `root` (or engine.index for auto-index); wallMs from the call to `ready`. The
 *    index record reads the store at ready: calls and linked (links.ts linkedCalls), edgesBy, the
 *    ready report's resolve counts, and the link timings so far. Then wait quietMs; restAfterReady.
 * 3. Saves: for round 1..rounds, each save file in sample order: append `# cpg161 save <round>\n`
 *    (a line of its own) to its text, write it, wait until done; record.
 * 4. Unless savesOnly, cascades: for each cascade file, each round: append
 *    `\n\ndef _cpg161_<round>():\n    pass\n` (change add), wait; write back the text before it
 *    (remove), wait.
 * 5. Unless savesOnly, renames: for each rename file, each round: `rename` to `<dir>/<stem>_cpg161.py`,
 *    then back; then `move` to `<dir of its dir>/<base>` (when taken, `<dir of its dir>/<stem>_cpg161m.py`),
 *    then back. A file at the workspace top is renamed, never moved. Each away and back is an action;
 *    a record's from and to are workspace paths.
 * 6. restAfterLoops; abort the watch and await it; dispose the session; closeMs; serversLeft (polled
 *    up to 5 s, as a server's close does not await its exit); load.
 * Every action's timing is matchActions over the watch's events, once the action is done: no FILE is
 * stale any more, and quietMs passed without an event.
 */
export async function runConfig(options: RunOptions, io: RunIo): Promise<RunResult> {
  const { root, config } = options;
  const loadStart = io.machineLoad();

  // Link timings go to the index list until ready, then to the current action's list.
  const indexTimings: LinkTiming[] = [];
  let sink: LinkTiming[] = indexTimings;
  const record = (t: LinkTiming): void => {
    sink.push(t);
  };
  const wrap = (link: Resolver): Resolver => timed(link, record, now);

  let session: SessionChecker | undefined;
  const deps: { -readonly [K in keyof EngineDeps]: EngineDeps[K] } = {};
  if (config === 'B' || config === 'auto-index') {
    deps.locateChecker = () => ({ kind: 'found', command: 'basedpyright-langserver' });
    deps.createChecker = () => wrap(io.makeChecker());
  }
  if (config === 'G' || config === 'BG') {
    const live = sessionChecker(io.makeChecker(), async (file) => {
      try {
        return await readFile(join(root, file), 'utf8');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }
    });
    session = live;
    deps.createResolvers = (o) => {
      const shipped = defaultResolvers(o).map(wrap);
      return config === 'G' ? [wrap(live.link), ...shipped] : [...shipped, wrap(live.link)];
    };
  } else {
    deps.createResolvers = (o) => defaultResolvers(o).map(wrap);
  }

  // The memory store never dials its target; port 0 names no server.
  const target: StoreTarget = {
    host: 'localhost',
    port: options.falkordbPort ?? 0,
    graph: 'cpg161',
  };
  if (options.falkordbPort === null) deps.memoryStore = createMemoryStore();
  const engine: CpgEngine = createEngine(
    {
      version: '0',
      consumers: {
        inspect: false,
        store: options.falkordbPort === null ? 'memory' : 'falkor',
        vscode: false,
      },
    },
    deps,
  );
  const indexConfig = {
    root,
    resolve: {
      python: { basedpyright: config === 'B' ? 'fill' : config === 'auto-index' ? 'auto' : 'off' },
    },
  } as const;

  const writeSession = await engine.connect(target, { readOnly: false });
  const readSession = await engine.connect(target, { readOnly: true });
  const readGraph = (): Promise<GraphPayload> => engine.inspect(readSession, { root });

  // Memory sampled throughout.
  let peakKiB = 0;
  let hwmEngineKiB = 0;
  let hwmChildrenKiB = 0;
  const sample = (): number => {
    const m = io.memory();
    const total = m.engineRssKiB + m.childrenRssKiB;
    peakKiB = Math.max(peakKiB, total);
    hwmEngineKiB = Math.max(hwmEngineKiB, m.engineHwmKiB);
    hwmChildrenKiB = Math.max(hwmChildrenKiB, m.childrenHwmKiB);
    return total;
  };
  const timer = setInterval(sample, options.sampleEveryMs);
  const controller = new AbortController();
  const events: WatchEvent[] = [];
  let lastEventAt = Date.now();
  let watchError: unknown = null;
  let watching: Promise<void> = Promise.resolve();

  try {
    // 2. The index.
    const indexStart = now();
    let wallMs = 0;
    let warnings: readonly string[] = [];
    if (config === 'auto-index') {
      const report = await engine.index(
        { config: indexConfig, session: writeSession, resumeFrom: null },
        () => {},
        controller.signal,
      );
      wallMs = now() - indexStart;
      warnings = report.warnings;
    } else {
      watching = engine
        .watch(
          { config: indexConfig, session: writeSession },
          (e) => {
            events.push(e);
            lastEventAt = Date.now();
          },
          controller.signal,
        )
        .catch((error: unknown) => {
          watchError = error;
        });
      while (!events.some((e) => e.kind === 'ready')) {
        if (watchError !== null) throw watchError;
        await sleep(20);
      }
      wallMs = now() - indexStart;
      const ready = events.find((e) => e.kind === 'ready');
      warnings = ready?.kind === 'ready' ? ready.report.warnings : [];
    }
    const indexLinks = [...indexTimings];
    sink = [];
    const indexGraph = await readGraph();
    const indexCalls = linkedCalls(indexGraph);
    options.onIndexGraph?.(indexGraph);
    const indexEdges = callsLinks(indexGraph);
    const edgesBy: Record<string, number> = {};
    for (const l of indexEdges) {
      const key = `${l.status} ${l.resolvedBy}`;
      edgesBy[key] = (edgesBy[key] ?? 0) + 1;
    }
    const degraded = /(\d+) degraded batch/.exec(warnings.join('\n'))?.[1];
    await sleep(options.quietMs);
    const restAfterReadyKiB = sample();

    // Actions.
    let nextId = 1;
    /**
     * Done: the live batch came, no FILE is stale, and quietMs passed since the last event and since a
     * FILE was last seen stale (the watch rewrites an importer after the batch when the save took the
     * cascade budget, and tells of it after the write); or 60 s passed.
     */
    const actionDone = async (action: Action): Promise<ActionTiming> => {
      const limit = Date.now() + 60_000;
      let lastStaleAt = 0;
      for (;;) {
        if (watchError !== null) throw watchError;
        const timing = matchActions([action], events)[0];
        if (
          timing !== undefined &&
          timing.live !== null &&
          Date.now() - Math.max(lastEventAt, lastStaleAt) >= options.quietMs
        ) {
          const eventsBefore = events.length;
          const isStale = hasStaleFile(await readGraph());
          if (!isStale && events.length === eventsBefore) return timing;
          if (isStale) lastStaleAt = Date.now();
        }
        if (Date.now() >= limit) {
          return (
            timing ?? {
              id: action.id,
              live: null,
              pipeline: null,
              done: null,
              cascadeEvents: 0,
              cascadeFiles: 0,
              drainFiles: 0,
            }
          );
        }
        await sleep(20);
      }
    };
    /** Runs `act` as one action: its timing and the link timings made during it. */
    const perform = async (
      kind: Action['kind'],
      paths: readonly string[],
      act: () => Promise<void>,
    ): Promise<{ timing: ActionTiming; links: LinkTiming[] }> => {
      const links: LinkTiming[] = [];
      sink = links;
      const action: Action = { id: nextId, kind, paths, t0: Date.now() };
      nextId += 1;
      await act();
      const timing = await actionDone(action);
      sink = [];
      return { timing, links };
    };
    const abs = (file: string): string => join(root, file);
    const saves: SaveRecord[] = [];
    const cascades: CascadeRecord[] = [];
    const renames: RenameRecord[] = [];

    if (config !== 'auto-index') {
      // 3. Saves.
      for (let round = 1; round <= options.rounds; round += 1) {
        for (const row of options.samples.saves) {
          const text = await readFile(abs(row.file), 'utf8');
          const next = `${text}${text.endsWith('\n') || text === '' ? '' : '\n'}# cpg161 save ${String(round)}\n`;
          const done = await perform('save', [row.file], () => writeFile(abs(row.file), next));
          saves.push({
            file: row.file,
            bucket: bucketOf(CALL_BUCKETS, row.calls),
            round,
            timing: done.timing,
            links: done.links,
            callsEdges: {
              index: callsEdgesOf(indexGraph, row.file),
              now: callsEdgesOf(await readGraph(), row.file),
            },
          });
        }
      }

      if (!options.savesOnly) {
        // 4. Cascades.
        for (const row of options.samples.cascade) {
          for (let round = 1; round <= options.rounds; round += 1) {
            const before = await readFile(abs(row.file), 'utf8');
            const added = `${before}\n\ndef _cpg161_${String(round)}():\n    pass\n`;
            const add = await perform('cascade', [row.file], () => writeFile(abs(row.file), added));
            cascades.push({ file: row.file, round, change: 'add', timing: add.timing });
            const remove = await perform('cascade', [row.file], () =>
              writeFile(abs(row.file), before),
            );
            cascades.push({ file: row.file, round, change: 'remove', timing: remove.timing });
          }
        }

        // 5. Renames and moves.
        const pair = async (
          from: string,
          to: string,
          move: 'rename' | 'move',
          round: number,
        ): Promise<void> => {
          const before = edgeKeys(await readGraph());
          const away = await perform('rename', [from, to], () => rename(abs(from), abs(to)));
          renames.push({
            from,
            to,
            move,
            phase: 'away',
            round,
            timing: away.timing,
            restored: null,
          });
          const back = await perform('rename', [to, from], () => rename(abs(to), abs(from)));
          const after = edgeKeys(await readGraph());
          renames.push({
            from: to,
            to: from,
            move,
            phase: 'back',
            round,
            timing: back.timing,
            restored: before.length === after.length && before.every((k, i) => k === after[i]),
          });
        };
        for (const row of options.samples.renames) {
          const dir = dirname(row.file);
          const ext = extname(row.file);
          const stem = basename(row.file, ext);
          const prefix = dir === '.' ? '' : `${dir}/`;
          for (let round = 1; round <= options.rounds; round += 1) {
            await pair(row.file, `${prefix}${stem}_cpg161${ext}`, 'rename', round);
            if (dir === '.') continue;
            const up = dirname(dir);
            const upPrefix = up === '.' ? '' : `${up}/`;
            let moved = `${upPrefix}${basename(row.file)}`;
            if (existsSync(abs(moved))) moved = `${upPrefix}${stem}_cpg161m${ext}`;
            await pair(row.file, moved, 'move', round);
          }
        }
      }
    }

    // 6. Close.
    await sleep(options.quietMs);
    const restAfterLoopsKiB = sample();
    const closeStart = now();
    controller.abort();
    await watching;
    await session?.dispose();
    const closeMs = now() - closeStart;
    // A server's close sends exit without awaiting the process: give it up to 5 s to go.
    const exitBy = Date.now() + 5000;
    let serversLeft = io.serversLeft();
    while (serversLeft > 0 && Date.now() < exitBy) {
      await sleep(50);
      serversLeft = io.serversLeft();
    }
    return {
      config,
      label: labelOf(config),
      run: options.run,
      load: { start: loadStart, end: io.machineLoad() },
      index: {
        wallMs,
        calls: indexCalls.calls,
        linked: indexCalls.linked,
        edgesBy,
        degradedBatches: degraded === undefined ? 0 : Number(degraded),
        timedOutSites: indexLinks.reduce((sum, t) => sum + t.timedOut, 0),
        links: indexLinks,
      },
      saves,
      cascades,
      renames,
      memory: { restAfterReadyKiB, restAfterLoopsKiB, peakKiB, hwmEngineKiB, hwmChildrenKiB },
      closeMs,
      serversLeft,
    };
  } finally {
    clearInterval(timer);
    controller.abort();
    await watching;
    await session?.dispose();
    await Promise.all([writeSession.close(), readSession.close()]);
  }
}
