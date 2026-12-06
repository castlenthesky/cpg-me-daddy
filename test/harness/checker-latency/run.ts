// SEAT (BMO-161 RED, controller decision 323): one run of one configuration on a fresh copy of the
// workspace: the index, then (unless auto-index) a watch session with the per-save loop, the export
// changes and the renames, memory sampled throughout. In-process, built packages, the real watcher.
import type { Resolver } from '@cpg/resolve';
import type { MachineLoad } from '../resolver/latency';
import type { ConfigName } from './args';
import type { ActionTiming } from './events';
import type { FileRow } from './sample';
import type { LinkTiming } from './timing';

/** Decision 323 Q2: on every G and B+G number. */
export const EMULATED = 'emulated session server';

/** The label a configuration's numbers carry: EMULATED for G and BG, '' otherwise. */
export function labelOf(_config: ConfigName): string {
  throw new Error('SEAT: labelOf');
}

export interface Samples {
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

export interface SaveRecord {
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

export interface CascadeRecord {
  readonly file: string;
  readonly round: number;
  readonly change: 'add' | 'remove';
  readonly timing: ActionTiming;
}

export interface RenameRecord {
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
 * 6. restAfterLoops; abort the watch and await it; dispose the session; closeMs; serversLeft; load.
 * Every action's timing is matchActions over the watch's events, once the action is done.
 */
export async function runConfig(_options: RunOptions, _io: RunIo): Promise<RunResult> {
  throw new Error('SEAT: runConfig');
}
