// BMO-188 (controller decisions 348b, 348c): what one read of a workspace path came to. Unreadable is
// never deleted: only a path confirmed gone (ENOENT, ENOTDIR) is, and every other failure is named,
// with its reason, by whoever asked. Shared by the walker (part 1) and the watch probe (part 2).

import { lstat } from 'node:fs/promises';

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
  // REAL
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return 'UNKNOWN';
}

/**
 * The reason an unreadable path carries: the error's message with every occurrence of `absPath`
 * replaced by `path` (the graph never holds an absolute path), prefixed with `<code>: ` (errorCode)
 * unless it already starts with it. A Node system error's message already does: reading a locked
 * `e.py` gives `EACCES: permission denied, open 'e.py'`, listing a locked `locked` gives
 * `EACCES: permission denied, scandir 'locked'`. A non-Error is `String(error)`.
 */
export function unreadableReason(error: unknown, absPath: string, path: WorkspacePath): string {
  // REAL
  const code = errorCode(error);
  const raw = error instanceof Error ? error.message : String(error);
  const message = absPath === '' ? raw : raw.split(absPath).join(path);
  return message.startsWith(`${code}: `) ? message : `${code}: ${message}`;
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
  // REAL
  let error: unknown;
  try {
    return { kind: 'read', value: await read() };
  } catch (first) {
    error = first;
  }
  if (RETRIED_CODES.has(errorCode(error))) {
    try {
      return { kind: 'read', value: await read() };
    } catch (second) {
      error = second;
    }
  }
  if (!GONE_CODES.has(errorCode(error))) {
    return { kind: 'unreadable', reason: unreadableReason(error, absPath, path) };
  }
  try {
    await lstat(absPath);
  } catch (statError) {
    if (GONE_CODES.has(errorCode(statError))) return { kind: 'gone' };
    return { kind: 'unreadable', reason: unreadableReason(statError, absPath, path) };
  }
  try {
    return { kind: 'read', value: await read() };
  } catch (last) {
    if (GONE_CODES.has(errorCode(last))) return { kind: 'gone' };
    return { kind: 'unreadable', reason: unreadableReason(last, absPath, path) };
  }
}
