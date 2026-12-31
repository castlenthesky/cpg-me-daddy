// Downloads one pinned build of ty and puts it in place, whole or not at all (sprint 15D). SEAT.
import type { TyBuild } from './release';

/** How long a download may take, in ms. */
export interface TyLimits {
  /** To the answer that has the file: name lookup, connects and redirects included. */
  readonly answerMs: number;
  /** To the last byte. */
  readonly wholeMs: number;
}
export const TY_LIMITS: TyLimits = { answerMs: 10_000, wholeMs: 120_000 };

/** Where a redirect goes. It keeps the scheme, so what begins on https is never followed off it. */
export function redirected(_from: URL, _location: string | undefined): URL {
  throw new Error('SEAT: redirected (sprint 15D)');
}

export interface TyRequest {
  readonly url: string;
  /** The host's environment: HTTPS_PROXY and NO_PROXY are honoured, in either case. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  readonly limits?: TyLimits;
}

/**
 * Puts `build`'s program at `to`, whose folder is made. In order: the folder can be written; the download;
 * its sha256; the one file taken out of it, whatever else the archive names; that file's sha256; the write.
 * So `to` is never there in part: not after a kill, not on a full disk, not with two processes at once.
 * Rejects with an Error whose message says what failed.
 */
export function installTy(_build: TyBuild, _to: string, _request: TyRequest): Promise<void> {
  return Promise.reject(new Error('SEAT: installTy (sprint 15D)'));
}
