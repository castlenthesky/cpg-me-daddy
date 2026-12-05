// wait_for_ready (U10.1 part 1b.2, C-MCP I-20): waits until the graph is ready and holds the bytes the
// named files hold on disk, or until the time runs out, and says how each file stands. It polls the
// source's status: it adds nothing to graph-source.ts.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import type { GraphPayload } from '@cpg/model';
import { answerEnvelope, errorEnvelope } from './envelope';
import { indexOf } from './graph-index';
import { freshnessOf, readDisk, workspacePathOf } from './paths';
import type { Freshness } from './paths';
import { graphUnavailable } from './symbols';

export const WAIT_DEFAULT_TIMEOUT_MS = 10_000;

/** The pause between checks, by store: memory's graph is in-process; a falkor check reads it whole. */
export const POLL_MS = { memory: 100, falkor: 1000 } as const;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Date.now, and a setTimeout that resolves after `ms`. */
// REAL
export const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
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
// REAL
export async function waitForReady(
  source: GraphSource,
  args: WaitArgs,
  clock: Clock = SYSTEM_CLOCK,
): Promise<Envelope> {
  const status0 = source.status();
  const files: string[] = [];
  for (const path of args.paths ?? []) {
    const file = workspacePathOf(status0.root, path);
    if (file === null) {
      return errorEnvelope(
        status0.state,
        'invalid-path',
        `not a path inside the workspace: ${path}`,
      );
    }
    if (!files.includes(file)) files.push(file);
  }
  const start = clock.now();
  const deadline = start + (args.timeout_ms ?? WAIT_DEFAULT_TIMEOUT_MS);
  let known: { path: string; freshness: Freshness }[] | null = args.paths === undefined ? [] : null;
  let first = true;
  for (;;) {
    const status = first ? status0 : source.status();
    first = false;
    const answer = (ready: boolean): Envelope =>
      answerEnvelope(
        status.state,
        {
          ready,
          waited_ms: clock.now() - start,
          generation: status.generation,
          error: status.error,
          files: known,
        },
        [],
      );
    if (status.state === 'error') return answer(false);
    if (status.state === 'ready') {
      if (files.length === 0) return answer(true);
      let payload: GraphPayload | null;
      try {
        // oxlint-disable-next-line no-await-in-loop -- each check reads the graph afresh
        payload = await source.read();
      } catch (error: unknown) {
        return errorEnvelope(
          status.state,
          'read-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
      if (payload === null) return graphUnavailable(status.state, status.error);
      const index = indexOf(payload);
      const checked: { path: string; freshness: Freshness }[] = [];
      for (const path of files) {
        // oxlint-disable-next-line no-await-in-loop -- each check reads the disk afresh
        const disk = await readDisk(status.root, path);
        checked.push({ path, freshness: freshnessOf(disk, index.files.get(path)) });
      }
      known = checked;
      if (checked.every((f) => f.freshness === 'fresh' || f.freshness === 'absent')) {
        return answer(true);
      }
    }
    if (clock.now() >= deadline) return answer(false);
    // oxlint-disable-next-line no-await-in-loop -- the poll pause between checks
    await clock.sleep(Math.min(POLL_MS[status.store ?? 'memory'], deadline - clock.now()));
  }
}
