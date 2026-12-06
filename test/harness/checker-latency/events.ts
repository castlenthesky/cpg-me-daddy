// SEAT (BMO-161 RED, controller decision 323): what each save, export change or rename cost, read
// from the watch's event stream.
import type { WatchEvent } from '@cpg/engine';

/** One thing the harness did to the workspace. */
export interface Action {
  readonly id: number;
  readonly kind: 'save' | 'cascade' | 'rename';
  /** The workspace paths it touched (a rename: from and to). */
  readonly paths: readonly string[];
  /** Date.now() just before the write or rename. */
  readonly t0: number;
}

export interface ActionTiming {
  readonly id: number;
  /** The live batch's `at` less t0; null when there is none. */
  readonly live: number | null;
  /** The live batch's latencyMs.t2_t3; null when there is none. */
  readonly pipeline: number | null;
  /** The last of the live batch and the action's cascade events, its `at` less t0; null with no live batch. */
  readonly done: number | null;
  /** The action's cascade events. */
  readonly cascadeEvents: number;
  /** Distinct `file`s of the code deltas (producer 'code') of the first cascade event. */
  readonly cascadeFiles: number;
  /** Distinct `file`s of the code deltas of the later cascade events (the drain). */
  readonly drainFiles: number;
}

/**
 * One timing per action, in the order given (`actions` sorted by t0). Action i's window holds the
 * events with `at >= t0` and, when an action follows it, `at` before the next action's t0.
 * - The live batch: the first batch event in the window whose cause is `live` or `rescan` and that
 *   has a change whose path is one of the action's paths.
 * - The action's cascade events: the batch events in the window after the live batch whose cause is
 *   `cascade` and whose origins hold one of the action's paths.
 */
export function matchActions(
  _actions: readonly Action[],
  _events: readonly WatchEvent[],
): ActionTiming[] {
  throw new Error('SEAT: matchActions');
}
