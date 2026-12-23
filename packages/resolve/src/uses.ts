// The answer of a use of a function or a class as a value (RefSite kind `reference`; loop 13 decisions 596,
// 597; classes since 2026-12-22).

import type { DefinitionLookup, RefSite, Resolution, ResolutionTarget } from './contract';

/** The site a link answers for `ref`: a use of `e` as the call `e()` at its place, any other as it is. */
export const asCall = (ref: RefSite): RefSite =>
  ref.kind === 'reference' || ref.kind === 'type' ? { ...ref, kind: 'call' } : ref;

/** A class: the one thing a name written as a type uses (2026-12-22). */
const isClass = ({ fqn }: ResolutionTarget): boolean => fqn.endsWith('#');

/** A function, a class (2026-12-22, owner request: a class read as a value is used), or a field that holds a function. */
const isUsable = (
  { fqn, filePath }: ResolutionTarget,
  definitions: Pick<DefinitionLookup, 'holdsFunction'>,
): boolean =>
  fqn.endsWith('().') ||
  fqn.endsWith('#') ||
  (filePath !== undefined && definitions.holdsFunction?.(filePath, fqn) === true);

/**
 * `answer`, the answer of `asCall(ref)`, as the answer of `ref`. A use names functions and classes
 * alone, so it keeps the target and the candidates that are the SYMBOL of a function (fqn ending
 * `().`), of a class (fqn ending `#`: since 2026-12-22, owner request, a class read as a value, as
 * `isinstance(x, C)` or `f(C)` reads it, is used though not called), or of a field that holds a
 * function (DefinitionLookup.holdsFunction); with a target dropped, the first candidate kept is the
 * target. The status stays: `resolved` with no target is a use of a variable. A `type` site (a name
 * written as a type, 2026-12-22) is answered the same way but keeps classes alone: a function or a
 * field named in an annotation is no type use.
 */
export function answerOfUse(
  ref: RefSite,
  answer: Resolution,
  definitions: Pick<DefinitionLookup, 'holdsFunction'>,
): Resolution {
  if ((ref.kind !== 'reference' && ref.kind !== 'type') || answer.target === undefined) {
    return answer;
  }
  const { target, candidates, definition, ...said } = answer;
  const keeps = (one: ResolutionTarget): boolean =>
    ref.kind === 'type' ? isClass(one) : isUsable(one, definitions);
  const reached = (candidates ?? [target]).filter(keeps);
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
