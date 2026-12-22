// The answer of a use of a function as a value (RefSite kind `reference`; loop 13 decisions 596, 597).

import type { DefinitionLookup, RefSite, Resolution } from './contract';

/** The site a link answers for `ref`: a use of `e` as the call `e()` at its place, any other as it is. */
// SEAT
export const asCall = (_ref: RefSite): RefSite => {
  throw new Error('SEAT: uses.ts asCall (loop 13 decision 596)');
};

/**
 * `answer`, the answer of `asCall(ref)`, as the answer of `ref`. A use names functions alone, so it
 * keeps the target and the candidates that are the SYMBOL of a function, or of a field that holds one
 * (DefinitionLookup.holdsFunction); with a target dropped, the first candidate kept is the target. The
 * status stays: `resolved` with no target is a use of a class, a variable or a module.
 */
// SEAT
export function answerOfUse(
  _ref: RefSite,
  _answer: Resolution,
  _definitions: Pick<DefinitionLookup, 'holdsFunction'>,
): Resolution {
  throw new Error('SEAT: uses.ts answerOfUse (loop 13 decision 596)');
}
