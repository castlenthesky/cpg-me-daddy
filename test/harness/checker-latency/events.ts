// REAL (BMO-161 RED, controller decision 323): what each save, export change or rename cost, read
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
  actions: readonly Action[],
  events: readonly WatchEvent[],
): ActionTiming[] {
  const batches = events.filter(
    (e): e is Extract<WatchEvent, { kind: 'batch' }> => e.kind === 'batch',
  );
  return actions.map((action, i) => {
    const next = actions[i + 1];
    const window = batches.filter(
      (e) => e.at >= action.t0 && (next === undefined || e.at < next.t0),
    );
    const liveIndex = window.findIndex(
      (e) =>
        (e.cause === 'live' || e.cause === 'rescan') &&
        e.changes.some((c) => action.paths.includes(c.path)),
    );
    const live = liveIndex < 0 ? undefined : window[liveIndex];
    const cascades =
      live === undefined
        ? []
        : window
            .slice(liveIndex + 1)
            .filter(
              (e) =>
                e.cause === 'cascade' && (e.origins ?? []).some((o) => action.paths.includes(o)),
            );
    const codeFiles = (e: (typeof cascades)[number]): Set<string> =>
      new Set(e.deltas.filter((d) => d.producer === 'code').map((d) => d.file));
    const drain = new Set<string>();
    for (const e of cascades.slice(1)) for (const f of codeFiles(e)) drain.add(f);
    const first = cascades[0];
    const last = cascades[cascades.length - 1];
    return {
      id: action.id,
      live: live === undefined ? null : live.at - action.t0,
      pipeline: live === undefined ? null : live.latencyMs.t2_t3,
      done: live === undefined ? null : (last ?? live).at - action.t0,
      cascadeEvents: cascades.length,
      cascadeFiles: first === undefined ? 0 : codeFiles(first).size,
      drainFiles: drain.size,
    };
  });
}
