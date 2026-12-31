// The CpgEngine port (C-CLI), `watch`: its request and its events. What runs it is ../watch.ts. Types
// only; see ../port.ts.

import type { GraphDelta, WorkspacePath } from '@cpg/model';
import type { NormalizedChange } from '@cpg/watch';
import type { IndexConfig, IndexReport } from './index-run';
import type { EngineSession } from './session';

/**
 * A command to crawl now (controller decision 79), which a front door fires: SIGHUP in the CLI,
 * `cpg.rescan` in VS Code. `subscribe` returns the call that removes `listener`.
 */
export interface RescanTrigger {
  subscribe(listener: () => void): () => void;
}

/**
 * CpgEngine.watch's request (controller decision 59): the walk scope plus the debounce window. A
 * session is required: there is no dry-run watch.
 */
export interface WatchRequest {
  readonly config: IndexConfig & {
    /** Default 100 (C-WATCH budget_boundary.T1_T2). */
    readonly trailingMs?: number;
    /** Default 500 (C-WATCH budget_boundary.T1_T2). */
    readonly ceilingMs?: number;
    /**
     * The drift crawl's interval in ms (decision 78): a rescan this long after the watch started
     * and after each rescan ended. 0 or absent: none (the config default, 300000, is the front
     * door's to pass).
     */
    readonly rescanIntervalMs?: number;
    /**
     * U7.1.1 part 2 (controller decision 264): the per-save cascade budget in ms, counted from the
     * batch's `clock.settledAt` (T2): a save's resolve pass starts no cascade file once the clock
     * reads at least settledAt + this, and marks the rest stale for the drain. Absent: 1000 (the
     * config default too, `watch.cascadeBudgetMs`, the front door's to pass). 0: every cascade file
     * goes stale. A non-negative safe integer.
     */
    readonly cascadeBudgetMs?: number;
  };
  readonly session: EngineSession;
  /** Subscribed once the watch has started, unsubscribed when it stops (decision 79). */
  readonly rescan?: RescanTrigger;
}

/**
 * The C-CLI CliError kinds a watch reports, a subset of C-CLI's CliError union. `workspace` is a
 * WatchError (root-missing, a fatal backend error): `path` is the error's path, else the root, and
 * `message` starts with its code. `engine-rejected` is any other failure (the index, a sink's last
 * rejection of the initial batch, a probe that throws there), with the error's message.
 */
export type WatchFailure =
  | { readonly kind: 'workspace'; readonly path: string; readonly message: string }
  | { readonly kind: 'engine-rejected'; readonly message: string };

/**
 * The three intervals of C-WATCH budget_boundary, in ms. `t0_t1` is always null: T0 is outside our
 * code, and the benchmark measures it from outside (C-CLI amended, decision 63).
 */
export interface WatchLatency {
  readonly t0_t1: number | null;
  /** settledAt - firstEventAt: the debounce window. */
  readonly t1_t2: number;
  /** When every sink's write resolved, minus settledAt: the pipeline. */
  readonly t2_t3: number;
  /** t1_t2 + t2_t3. */
  readonly total: number;
}

/**
 * One event of CpgEngine.watch (C-CLI). `seq` is dense from 0 across every kind and `closed` is
 * always last (I-23); `at` is the engine's injected `now()` when the event is emitted (I-30).
 */
export type WatchEvent =
  | {
      readonly kind: 'ready';
      readonly seq: number;
      readonly at: number;
      /** The absolute root being watched: the request's `config.root`. */
      readonly root: string;
      /** The IndexReport of the index the watch started with. */
      readonly report: IndexReport;
      /**
       * The graph seq (controller decision 82): 0. A host stamps the snapshot it reads after ready
       * with it, and the first batch's first delta is 1.
       */
      readonly graphSeq: number;
      /**
       * How many files resolution-health names as without a type checker's answers (C-WATCH INV-36);
       * absent when no checker is on. SEAT (sprint 15K-1): never set yet.
       */
      readonly filesWithoutChecker?: number;
    }
  | {
      readonly kind: 'batch';
      readonly seq: number;
      readonly at: number;
      /**
       * The session batch's cause: a settled window, or a rescan (decision 80). `'cascade'` (U7.1.1
       * part 2, controller decision 264): no session batch, but the cascade writes of the batch just
       * before it (its rewritten and its stale-marked files), or one step of the drain.
       */
      readonly cause: 'live' | 'rescan' | 'cascade';
      /**
       * A cascade event's alone (decision 264): the files it answers for, distinct, code-unit order.
       * After a batch, every path that batch extracted, deleted, failed (codeless) or changed as
       * configuration or as an ambient `.d.ts` (which has no FILE node); after a drain step, the union
       * of the origins its rewritten files were stale for (none for a file a failed index left stale);
       * after a batch that was lost for good, the paths that batch named (loop 14 decision 662).
       * A cascade event's `changes` is `[]`.
       */
      readonly origins?: readonly WorkspacePath[];
      readonly changes: readonly NormalizedChange[];
      /**
       * Every write of the attempt that landed, summed (controller decision 102): its delete-files, its
       * merge-filesystem op and its replace-files, each the first sink's receipt (the built-in memory
       * store), as IndexReport counts them. Decision 264: a live or rescan batch's own writes; the
       * cascade writes (the dependents' and stale files' replace-files and the mark-stale) are its
       * cascade event's. Loop 14 decision 662: the event of a batch or a drain step that was lost for good
       * sums the writes its deltas tell of, each the receipt of the store they follow.
       */
      readonly write: {
        readonly nodesWritten: number;
        readonly edgesWritten: number;
        readonly statementCount: number;
      };
      readonly latencyMs: WatchLatency;
      /**
       * What the session's store took, in the order it took it, each write told once (loop 14 decision
       * 662): one per entry of `changes`, in that order (controller decision 81), then one `producer:
       * 'code'` delta per delete-file and replace-file (decision 102), whichever attempt of the batch wrote
       * it; all built from the ops, never from a read of the store (C-EXT may_not). Decision 264: a cascade
       * event carries those of the replace-files it rewrote. Each takes the next graph seq; one that skips a
       * seq says that a host must read the store again (C-WATCH INV-35).
       */
      readonly deltas: readonly GraphDelta[];
      /** The graph seq after this batch: its last delta's (decision 82). */
      readonly graphSeq: number;
      /** As ready's, after this batch. SEAT (sprint 15K-1): never set yet. */
      readonly filesWithoutChecker?: number;
    }
  | {
      readonly kind: 'warning';
      readonly seq: number;
      readonly at: number;
      readonly message: string;
    }
  | {
      readonly kind: 'error';
      readonly seq: number;
      readonly at: number;
      readonly error: WatchFailure;
    }
  | {
      readonly kind: 'closed';
      readonly seq: number;
      readonly at: number;
      readonly reason: 'signal' | 'error' | 'eof';
    };
