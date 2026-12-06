// SEAT (BMO-161 RED, controller decision 323): the EMULATED SESSION SERVER of configurations G and
// B+G. One checker link (the real BasedpyrightResolver in a run) lives for the whole watch session
// instead of one per pass. This is the harness's stand-in for 91b, never a product: it leaves out a
// server's start and restart inside a session, a crash, and what a long session does to its memory.
import type { WorkspacePath } from '@cpg/model';
import type { Resolver } from '@cpg/resolve';

export interface SessionChecker {
  /** The link every pass's chain holds. */
  readonly link: Resolver;
  /** How many times `link.open` was called (one per pass). */
  readonly opens: number;
  /** Closes the inner link once, if it was ever opened; a second call does nothing. */
  dispose(): Promise<void>;
}

/**
 * `inner` kept open across passes:
 * - `link.id`, `precision`, `capabilities`: inner's. `link.status()`: inner's. `link.close()`:
 *   resolves and does nothing (dispose closes).
 * - `link.open(ws)`: makes `ws.definitions` the current lookup. The first call opens inner with
 *   `{ rootPath: ws.rootPath, definitions: L }`, L a lookup whose every member (the optional ones
 *   too) answers what the current lookup's member answers at call time (undefined for an optional
 *   member the current lookup lacks). A later call never opens inner again: it reads every path in
 *   the `sent` record (below), in the order first recorded; for each that reads null it awaits
 *   `inner.fileChanged(path, null)` and forgets it.
 * - `link.resolve(file, refs, ctx)`: reads the file. When the text is not null: if `sent` holds the
 *   file with other text, awaits `inner.fileChanged(file, text)`; then records the text (a file
 *   resolved for the first time is not sent: the server reads it itself). Returns inner's batch.
 * - `link.fileChanged(file, text)`: passes it to inner; then records the text, or forgets the file
 *   when it is null.
 */
export function sessionChecker(
  _inner: Resolver,
  _readText: (file: WorkspacePath) => Promise<string | null>,
): SessionChecker {
  throw new Error('SEAT: sessionChecker');
}
