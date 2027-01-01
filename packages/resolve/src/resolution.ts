// REAL (U6c.1a): the shared status rank and the one spelling of "couldn't answer".
import type {
  DefinitionLookup,
  RefSite,
  Resolution,
  ResolutionReason,
  ResolutionStatus,
  ResolutionTarget,
} from './contract';

const STATUS_RANK = { unresolved: 0, dynamic: 1, external: 2, ambiguous: 3, resolved: 4 } as const;

/**
 * C-RESOLVE shared_vocabulary.status_rank: unresolved 0, dynamic 1, external 2, ambiguous 3,
 * resolved 4. Rank <= 1 is OPEN (a chain asks the next link); rank >= 2 is an ANSWER (it stops).
 */
export function statusRank(status: ResolutionStatus): number {
  return STATUS_RANK[status];
}

/** `{ refId: ref.id, status: 'unresolved', resolvedBy, confidence: 0, reason }`, nothing else. */
export function unresolved(ref: RefSite, resolvedBy: string, reason: ResolutionReason): Resolution {
  return { refId: ref.id, status: 'unresolved', resolvedBy, confidence: 0, reason };
}

/**
 * An `ambiguous` answer with no `candidates` (every location mapped to one fqn: an overload set's
 * signatures, a merged declaration, a definition per branch) as that fqn's `resolved` answer: same target
 * and definition, confidence 1 (decision 546). Any other answer is itself.
 */
export function oneTarget(answer: Resolution): Resolution {
  if (answer.status !== 'ambiguous' || answer.candidates !== undefined) return answer;
  // ambiguous() gives an answer without candidates no reason, so there is none to drop
  return { ...answer, status: 'resolved', confidence: 1 };
}

/**
 * The `ambiguous` answer, at confidence 0.5, of a call that may reach any of `first` and `others`
 * (BMO-266): `target` is `first`, and `candidates` is every distinct fqn among them (its first entry
 * kept), in code-unit order of fqn, when there are two or more; else there is no `candidates` key.
 */
export function ambiguous(
  ref: RefSite,
  resolvedBy: string,
  first: ResolutionTarget,
  others: readonly ResolutionTarget[] = [],
): Resolution {
  const byFqn = new Map<string, ResolutionTarget>();
  for (const t of [first, ...others]) if (!byFqn.has(t.fqn)) byFqn.set(t.fqn, t);
  const candidates = [...byFqn.values()].toSorted((a, b) => (a.fqn < b.fqn ? -1 : 1));
  return {
    refId: ref.id,
    status: 'ambiguous',
    target: first,
    ...(candidates.length > 1 ? { candidates } : {}),
    resolvedBy,
    confidence: 0.5,
  };
}

/**
 * `answer`, `ambiguous` when it is certain of what may not be there (loop 15 decision 736): a target
 * that is an import's fallback (DefinitionLookup.importFallbacks), or a member of one, runs only where the
 * import fails, and that depends on the machine. What stands in the fallback itself runs only then too, so
 * there the answer stays certain. A fallback variable is no such target.
 *
 * It stays certain too where order leaves that def or class alone (RefSite.reaches): all that the name can
 * reach has its SYMBOL, so it is the one above the import, or the fallback in its own handler. A site with no
 * `reaches` says nothing of it, nor does a name through which something else is read, a variable say.
 */
export function weighFallback(
  ref: RefSite,
  answer: Resolution,
  definitions: DefinitionLookup,
): Resolution {
  const { fqn, filePath } = answer.target ?? {};
  // Only Python has the mark: no other file is asked.
  if (answer.status !== 'resolved' || filePath === undefined || !/\.pyi?$/.test(filePath))
    return answer;
  const reader = filePath === ref.filePath ? ref.position : undefined;
  const fallbacks = definitions.importFallbacks?.(filePath, reader) ?? [];
  const reached = new Set(ref.reaches?.map((reach) => reach.fqn));
  return fallbacks.some(
    (fallback) =>
      fqn?.startsWith(fallback) === true && !(reached.size === 1 && reached.has(fallback)),
  )
    ? { ...answer, status: 'ambiguous', confidence: 0.5 }
    : answer;
}
