// BMO-188 (controller decisions 348b, 348c): what one read of a workspace path came to. Unreadable is
// never deleted: only a path confirmed gone (ENOENT, ENOTDIR) is, and every other failure is named,
// with its reason, by whoever asked. Shared by the walker (part 1) and the watch probe (part 2).

import type { WorkspacePath } from '@cpg/model';

/** One read: its value, the path confirmed gone, or the path unreadable with a reason. */
export type ReadOutcome<T> =
  | { readonly kind: 'read'; readonly value: T }
  | { readonly kind: 'gone' }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** The codes that say the path is not there: confirmed by one lstat before they mean gone. */
export const GONE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);

/** The codes read again, once and at once (controller decision 348c Q3): no timer. */
export const RETRIED_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EMFILE', 'EIO', 'EAGAIN']);

/** The error's string `code` property (a Node system error's), else `'UNKNOWN'`. */
export function errorCode(error: unknown): string {
  // SEAT: BMO-188 part 1
  throw new Error(`SEAT: errorCode (${String(error)})`);
}

/**
 * The reason an unreadable path carries: the error's message with every occurrence of `absPath`
 * replaced by `path` (the graph never holds an absolute path), prefixed with `<code>: ` (errorCode)
 * unless it already starts with it. A Node system error's message already does: reading a locked
 * `e.py` gives `EACCES: permission denied, open 'e.py'`, listing a locked `locked` gives
 * `EACCES: permission denied, scandir 'locked'`. A non-Error is `String(error)`.
 */
export function unreadableReason(error: unknown, absPath: string, path: WorkspacePath): string {
  // SEAT: BMO-188 part 1
  throw new Error(`SEAT: unreadableReason (${String(error)} ${absPath} ${path})`);
}

/**
 * One read of `path` (absolute `absPath`) through `read`, judged (controller decision 348c):
 * 1. `read()` resolves: `read` with its value.
 * 2. It rejects with a code in RETRIED_CODES: `read()` once more, at once. Resolved: `read`. Rejected:
 *    that second error is the one judged below; nothing is retried again for a transient code.
 * 3. The judged error's code is in GONE_CODES: one `lstat(absPath)` confirms it. lstat rejects with a
 *    GONE_CODES code: `gone`. lstat rejects with another: `unreadable` with the lstat error's reason.
 *    lstat resolves (the path is there again, as after an atomic save): `read()` one last time:
 *    resolved, `read`; rejected with a GONE_CODES code, `gone`; else `unreadable` with its reason.
 * 4. Any other code (EACCES, EPERM, ELOOP, EISDIR, ..., or none): `unreadable`, with that error's
 *    reason (unreadableReason).
 * So `read` runs at most three times. It never throws: every rejection of `read` is judged.
 */
export async function readPath<T>(
  absPath: string,
  path: WorkspacePath,
  read: () => Promise<T>,
): Promise<ReadOutcome<T>> {
  // SEAT: BMO-188 part 1
  throw new Error(`SEAT: readPath (${absPath} ${path} ${typeof read})`);
}
