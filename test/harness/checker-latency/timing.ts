// SEAT (BMO-161 RED, controller decision 323): a link wrapped so every resolve() call is timed.
import type { Resolver } from '@cpg/resolve';

/** One resolve() call of one link. */
export interface LinkTiming {
  /** The wrapped link's id. */
  readonly link: string;
  readonly file: string;
  /** refs.length. */
  readonly sites: number;
  /** Resolutions whose status is resolved, external or ambiguous. */
  readonly answered: number;
  /** The batch's diagnostics.timedOutSites. */
  readonly timedOut: number;
  /** now() after the batch settled, less now() just before the call. */
  readonly ms: number;
}

/**
 * `link` with every resolve() timed: id, precision and capabilities are the link's own values;
 * open, fileChanged, close and status pass their arguments to the link and return what it returns.
 * resolve(file, refs, ctx) calls the link's, then `record`s one LinkTiming and returns the very batch
 * the link returned. A rejected resolve records nothing and rejects with the same reason.
 */
export function timed(
  _link: Resolver,
  _record: (timing: LinkTiming) => void,
  _now: () => number,
): Resolver {
  throw new Error('SEAT: timed');
}
