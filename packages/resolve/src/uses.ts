// The answer of a use of a function as a value (RefSite kind `reference`; loop 13 decisions 596, 597).

import type { DefinitionLookup, RefSite, Resolution, ResolutionTarget } from './contract';

/** The site a link answers for `ref`: a use of `e` as the call `e()` at its place, any other as it is. */
export const asCall = (ref: RefSite): RefSite =>
  ref.kind === 'reference' ? { ...ref, kind: 'call' } : ref;

const isFunction = (
  { fqn, filePath }: ResolutionTarget,
  definitions: Pick<DefinitionLookup, 'holdsFunction'>,
): boolean =>
  fqn.endsWith('().') ||
  (filePath !== undefined && definitions.holdsFunction?.(filePath, fqn) === true);

/**
 * `answer`, the answer of `asCall(ref)`, as the answer of `ref`. A use names functions alone, so it
 * keeps the target and the candidates that are the SYMBOL of a function, or of a field that holds one
 * (DefinitionLookup.holdsFunction); with a target dropped, the first candidate kept is the target. The
 * status stays: `resolved` with no target is a use of a class or a variable.
 */
export function answerOfUse(
  ref: RefSite,
  answer: Resolution,
  definitions: Pick<DefinitionLookup, 'holdsFunction'>,
): Resolution {
  if (ref.kind !== 'reference' || answer.target === undefined) return answer;
  const { target, candidates, definition, ...said } = answer;
  const reached = (candidates ?? [target]).filter((one) => isFunction(one, definitions));
  const named = reached.find((one) => one.fqn === target.fqn);
  const kept = named ?? reached[0];
  if (kept === undefined) return said;
  return {
    ...said,
    target: kept,
    ...(named !== undefined && definition !== undefined ? { definition } : {}),
    ...(reached.length > 1 ? { candidates: reached } : {}),
  };
}
