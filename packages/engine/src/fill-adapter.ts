// REAL (BMO-161, decision 323b): the adapter that puts the checker last under `fill`.
import { unresolved, type Resolution, type Resolver } from '@cpg/resolve';

/**
 * Decision 323b: under fill the checker may only ADD resolved, external or ambiguous answers;
 * every other answer it gives becomes unresolved no-resolver (which ChainResolver never lets replace a
 * kept answer), so every site the shipped links answer or leave open is exactly what off writes. An
 * adapter, not a resolver: it is not run through verifyResolverContract. The batch's diagnostics
 * (timedOutSites, degraded, backend) pass through untouched, and so do its rounds (loop 15 decision 809).
 */
export function fillAdapter(checker: Resolver): Resolver {
  const nextRound = checker.nextRound?.bind(checker);
  return {
    ...(nextRound === undefined ? {} : { nextRound }),
    id: checker.id,
    precision: checker.precision,
    capabilities: checker.capabilities,
    open: (workspace) => checker.open(workspace),
    fileChanged: (filePath, text) => checker.fileChanged(filePath, text),
    status: () => checker.status(),
    close: () => checker.close(),
    async resolve(filePath, refs, ctx) {
      const batch = await checker.resolve(filePath, refs, ctx);
      const byId = new Map(refs.map((ref) => [ref.id, ref]));
      const resolutions: Resolution[] = batch.resolutions.map((r) => {
        if (r.status === 'resolved' || r.status === 'external' || r.status === 'ambiguous')
          return r;
        const ref = byId.get(r.refId);
        return ref === undefined ? r : unresolved(ref, checker.id, 'no-resolver');
      });
      return { ...batch, resolutions };
    },
  };
}
