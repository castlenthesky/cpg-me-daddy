// REAL (BMO-161 RED, controller decision 323): a link wrapped so every resolve() call is timed.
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
  link: Resolver,
  record: (timing: LinkTiming) => void,
  now: () => number,
): Resolver {
  return {
    id: link.id,
    precision: link.precision,
    capabilities: link.capabilities,
    open: (workspace) => link.open(workspace),
    fileChanged: (file, text) => link.fileChanged(file, text),
    status: () => link.status(),
    close: () => link.close(),
    async resolve(file, refs, ctx) {
      const start = now();
      const batch = await link.resolve(file, refs, ctx);
      const ms = now() - start;
      let answered = 0;
      for (const r of batch.resolutions) {
        if (r.status === 'resolved' || r.status === 'external' || r.status === 'ambiguous') {
          answered += 1;
        }
      }
      record({
        link: link.id,
        file,
        sites: refs.length,
        answered,
        timedOut: batch.diagnostics.timedOutSites,
        ms,
      });
      return batch;
    },
  };
}
