// wait_for_ready (U10.1 part 1b.2, C-MCP I-20): waits until the graph is ready and holds the bytes the
// named files hold on disk, or until the time runs out, and says how each file stands. It polls the
// source's status: it adds nothing to graph-source.ts.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

export const WAIT_DEFAULT_TIMEOUT_MS = 10_000;

/** The pause between checks, by store: memory's graph is in-process; a falkor check reads it whole. */
export const POLL_MS = { memory: 100, falkor: 1000 } as const;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Date.now, and a setTimeout that resolves after `ms`. */
// SEAT
export const SYSTEM_CLOCK: Clock = {
  now: () => {
    throw new Error('SEAT: SYSTEM_CLOCK.now');
  },
  sleep: () => {
    throw new Error('SEAT: SYSTEM_CLOCK.sleep');
  },
};

export interface WaitArgs {
  readonly paths?: readonly string[] | undefined;
  readonly timeout_ms?: number | undefined;
}

/**
 * wait_for_ready.
 *
 * First, status0 = source.status(). Each of `paths` is workspacePathOf(status0.root, path) (paths.ts).
 * The first one that gives null is `invalid-path`, "not a path inside the workspace: <path as given>",
 * under status0.state, before any wait or read. The files are the workspace paths, each once, in
 * first-named order.
 *
 * Then, from start = clock.now(), with deadline = start + (timeout_ms ?? WAIT_DEFAULT_TIMEOUT_MS), it
 * checks, each check in order:
 * 1. status = source.status() (the first check reuses status0).
 * 2. state `error`: it answers, not ready.
 * 3. state `ready` and no files: it answers, ready. Nothing is read.
 * 4. state `ready` and files: payload = source.read(). A rejection is `read-failed` with the error's
 *    message (String() of a non-Error), and null is `graph-unavailable` with find_symbol's messages,
 *    each under status.state. Each file's freshness is freshnessOf(readDisk(status.root, file),
 *    indexOf(payload).files.get(file)). When every file is `fresh` or `absent`, it answers, ready.
 * 5. clock.now() >= deadline: it answers, not ready.
 * 6. It awaits clock.sleep(min(POLL_MS[store], deadline - clock.now())), store being status.store
 *    (memory's when null), and checks again.
 *
 * The answer is `{ ready, waited_ms, generation, error, files }` under the last status's state, with
 * no stale node: waited_ms is clock.now() when it answers minus start; generation and error are the
 * last status's; files is `[{ path, freshness }]` for every file, in order, from the last check that
 * read the graph, or null when files were named and no check read it, or [] when none were named.
 */
// SEAT
export function waitForReady(
  _source: GraphSource,
  _args: WaitArgs,
  _clock: Clock = SYSTEM_CLOCK,
): Promise<Envelope> {
  throw new Error('SEAT: waitForReady');
}
