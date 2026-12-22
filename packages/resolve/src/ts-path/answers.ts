// What one answer, or several, come to: the answer of the members a lookup gave, of each class or value a
// receiver may be, of an import read at a call, and rule 8.
import type { LookupTypeMember, RefSite, Resolution, ResolutionTarget } from '../contract';
import { ambiguous, unresolved } from '../resolution';
import { type Resolving, RESOLVER_ID } from './context';
import { REPEATED } from './walk';

/** `target` at `confidence`. */
export function resolved(ref: RefSite, target: ResolutionTarget, confidence: number): Resolution {
  return { refId: ref.id, status: 'resolved', target, resolvedBy: RESOLVER_ID, confidence };
}

/** The answer when the lookup gave `members`: the one method or property they all declare. */
export function memberAnswer(
  ctx: Resolving,
  ref: RefSite,
  members: readonly LookupTypeMember[],
  isStatic: boolean,
): Resolution {
  const { definitions } = ctx;
  const [first] = members;
  const agreed =
    first?.fqn !== undefined &&
    first.kind !== 'accessor' &&
    members.every((m) => m.kind === first.kind && m.static === isStatic && m.fqn === first.fqn) &&
    definitions.hasSymbol(first.fqn);
  if (!agreed || first?.fqn === undefined) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  return resolved(ref, { fqn: first.fqn, filePath: first.filePath }, 0.8);
}

/**
 * REAL (BMO-263): `ambiguous` with each function when `members` are functions of two fqns or more.
 */
export function severalAnswer(
  ctx: Resolving,
  ref: RefSite,
  members: readonly LookupTypeMember[],
): Resolution | undefined {
  const { definitions } = ctx;
  const targets = new Map<string, ResolutionTarget>();
  for (const { fqn, kind, filePath, static: isStatic, overwritten } of members) {
    const isSame = isStatic === members[0]?.static;
    const isKnown = fqn !== undefined && definitions.hasSymbol(fqn);
    const isFunction = kind === 'method' || overwritten === true;
    if (!isKnown || !isFunction || !isSame) return undefined;
    if (!targets.has(fqn)) targets.set(fqn, { fqn, filePath });
  }
  const [target, ...others] = targets.values();
  return target === undefined || others.length === 0
    ? undefined
    : ambiguous(ref, RESOLVER_ID, target, others);
}

/**
 * What a call answers when its receiver is one of several classes: what it answers for each.
 *
 * - several classes, from `receiverTypes` or from such a step: each is answered on its own.
 *   `external` `builtin` when every one is, unresolved `receiver-unknown` when one has no target; else
 *   `resolved` with the one target they share, or `ambiguous` at 0.5 with every one in `candidates`
 *   (decision 510).
 */
export function eachOf(ref: RefSite, all: readonly Resolution[]): Resolution {
  const answers = all.filter((answer) => !REPEATED.has(answer));
  if (answers.length === 0 && all[0] !== undefined) return all[0];
  const [first, ...rest] = answers;
  if (first === undefined) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const isBuiltin = answers.every((a) => a.status === 'external' && a.reason === first.reason);
  if (rest.length === 0 || isBuiltin) return first;
  const targets = new Map<string, ResolutionTarget>();
  for (const { target, candidates = [] } of answers) {
    if (target === undefined) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
    for (const one of [target, ...candidates]) {
      if (!targets.has(one.fqn)) targets.set(one.fqn, one);
    }
  }
  const [target, ...others] = targets.values();
  return target === undefined || others.length === 0
    ? first
    : ambiguous(ref, RESOLVER_ID, target, others);
}

/** The one answer of several values an export may hold: a set when all are known and differ. */
export function oneOf(answers: readonly Resolution[], ref: RefSite): Resolution {
  const targets = new Map<string, ResolutionTarget>();
  for (const { candidates = [], target } of answers) {
    const known = target === undefined ? candidates : [target, ...candidates];
    if (known.length === 0 && answers.length > 1) {
      return unresolved(ref, RESOLVER_ID, 'no-definition');
    }
    for (const one of known) targets.set(one.fqn, one);
  }
  const [target, ...others] = targets.values();
  return target !== undefined && others.length > 0
    ? ambiguous(ref, RESOLVER_ID, target, others)
    : (answers[0] ?? unresolved(ref, RESOLVER_ID, 'no-definition'));
}

/** A's reading in REFERENCE rule 6: resolved at 0.8, external as it is, else no-definition. */
export function readAnswer(ref: RefSite, answer: Resolution): Resolution {
  if (answer.status === 'external' || answer.status === 'ambiguous') return answer;
  if (answer.status === 'resolved') {
    return {
      refId: ref.id,
      status: 'resolved',
      ...(answer.target === undefined ? {} : { target: answer.target }),
      resolvedBy: RESOLVER_ID,
      confidence: 0.8,
    };
  }
  return unresolved(ref, RESOLVER_ID, 'no-definition');
}

/**
 * REFERENCE rule 8: a base with a target or a candidate that does not end `#` is receiver-unknown.
 *
 * 8. A `base` site whose answer by rule 6 or 7 has a target or a candidate not ending `#` (a
 *    variable or a function, not a TYPE_DECL's SYMBOL; an fqn ends with its last descriptor's suffix,
 *    schema 04 SYMBOL.fqn): unresolved `receiver-unknown` (controller decision 233 (c)).
 */
export function typeDeclBase(ref: RefSite, answer: Resolution): Resolution {
  const targets = answer.candidates ?? (answer.target === undefined ? [] : [answer.target]);
  return ref.kind === 'base' && targets.some(({ fqn }) => !fqn.endsWith('#'))
    ? unresolved(ref, RESOLVER_ID, 'receiver-unknown')
    : answer;
}

/** `answer`; none when it links, and code no rule follows `mayBe` writing the name on the object. */
export function unlessReplaced(ref: RefSite, answer: Resolution, mayBe: boolean): Resolution {
  return mayBe && answer.target !== undefined
    ? unresolved(ref, RESOLVER_ID, 'receiver-unknown')
    : answer;
}
