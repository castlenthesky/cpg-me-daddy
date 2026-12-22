// Rule 5d: a receiver that is what another call of the file returns.
import type { WorkspacePath } from '@cpg/model';
import type { RefSite, Resolution } from '../contract';
import { ES_ELEMENT_RETURNS, ES_PROTOTYPE_RETURNS, ES_STATIC_RETURNS } from '../es-prototypes';
import { unresolved } from '../resolution';
import { externalRootAnswer, hostRoot, prototypeAnswer, withArgs } from './builtins';
import { type Resolving, RESOLVER_ID } from './context';
import { typedAnswer } from './typed';
import { type BuiltinOrigin, MAX_CALL_RESULT_HOPS, sameArgs, type SiteAnswer } from './walk';

/**
 * REAL (BMO-229 R1c): REFERENCE rule 5d. The answer is final. `innerSite` is S and `inner` is A.
 *
 * 5d. Checked right after rule 5b, before rule 1 and before rule 4 (BMO-229 R1c, controller decision
 *    411): a `call` site carrying `receiverCall` I (the extractor's: the id of the call site, in F,
 *    whose result the receiver is) in one of two shapes, with N its last name part: two name parts X
 *    and N and no computedReceiver, or computedReceiver with the one name part N. A site of another
 *    shape is left to the later rules. The answer is final: a later rule never answers the site.
 *    - S, the site of this batch (the `refs` of this `resolve` call) whose id is I; none:
 *      unresolved `receiver-unknown`.
 *    - A, this resolver's answer for S under these rules, the inner call first (the second phase).
 *      Answers are memoized per batch, so a site is answered once and A is the answer this batch
 *      returns for S. Following `receiverCall` from a site to S is one hop; a chain of hops longer
 *      than 5 (S's own answer would need a sixth) is unresolved `receiver-unknown`.
 *    - (R1g, decision 418) A `external` with a reason other than `builtin`, the site carrying
 *      `receiverCallClosed`, hops plus `receiverPath`'s length at most 5, and S not host-rooted (S
 *      has two or more name parts and its first is in HOST_GLOBAL_ROOTS with no definer and no
 *      binding in F): `external`, no target, confidence 0.6, reason `external-root`. A host call's
 *      literal key can select a workspace type (`HTMLElementTagNameMap`), so it never propagates.
 *    - A not `resolved`, or with no target: unresolved `receiver-unknown`.
 *    - R = `declaredReturns(A.target.fqn)`. R empty, a lookup without `declaredReturns`, or entries
 *      that disagree (two entries with a different `returnType` or `returnBuiltin`, or one entry
 *      with neither: decision 411 Q3, overloads must agree because tsc picks one by its arguments):
 *      unresolved `receiver-unknown`.
 *    - R's `returnBuiltin` K: rule 5c's answer for K (`external` builtin when N is in K's set of
 *      ES_PROTOTYPE_MEMBERS, else unresolved `receiver-unknown`).
 *    - R's `returnType` T, written in G (R's `filePath`; decision 394: T is read where it is
 *      written): D, the declared type, is found by rule 5b's three bullets with G for F, the
 *      built-in fallback included (G's definers and import bindings, never F's). Then rule 5b's
 *      `receiverMemberTested` refusal (when D is found and the test may narrow it) and its member rule
 *      `typeMembers(D, N)` answer it, confidence 0.8, exactly as for a site carrying `receiverType`.
 *    The edge points at the member the callee's declared return type declares (decisions 378 and
 *    409). The return type is never inferred from a body; a callee with no declared return, an
 *    accessor, a property holding a function, and a `this`, alias, union or type-parameter return
 *    leave the site unresolved `receiver-unknown`.
 */
export function resolveCallResult(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  innerSite: RefSite,
  inner: SiteAnswer,
): SiteAnswer {
  const hops = inner.hops + 1;
  const { status, reason, target } = inner.resolution;
  if (status === 'external' && reason === 'builtin') {
    return { resolution: builtinResult(ctx, filePath, ref, innerSite, inner), hops };
  }
  const isNear = hops + (ref.receiverPath ?? []).length <= MAX_CALL_RESULT_HOPS;
  // R1g: a closed call on an import-rooted external chain stays external. A builtin inner result
  // is often a type parameter the caller fills, and a host root's literal key can select a
  // workspace type (`HTMLElementTagNameMap`), so neither propagates.
  if (
    status === 'external' &&
    ref.receiverCallClosed === true &&
    isNear &&
    !isHostRooted(ctx, filePath, innerSite)
  ) {
    return { resolution: externalRootAnswer(ctx, ref), hops };
  }
  const resolution =
    status === 'resolved' && isNear && target !== undefined
      ? returnedAnswer(ctx, ref, target.fqn)
      : unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  return { resolution, hops };
}

/** Whether `site` calls a member of a host global. */
function isHostRooted(ctx: Resolving, filePath: WorkspacePath, site: RefSite): boolean {
  const [head] = site.nameParts;
  return site.nameParts.length >= 2 && head !== undefined && hostRoot(ctx, filePath, head);
}

/** Rule 5d from R on: the answer read from what the callee `fqn` declares that it returns. */
function returnedAnswer(ctx: Resolving, ref: RefSite, fqn: string): Resolution {
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const returns = ctx.definitions.declaredReturns?.(fqn) ?? [];
  const [first] = returns;
  const memberName = ref.nameParts.at(-1);
  if (first === undefined || memberName === undefined) return refused;
  const { returnType, returnBuiltin, returnTypeArgs, filePath } = first;
  const isAgreed = returns.every(
    (entry) => entry.returnType === returnType && entry.returnBuiltin === returnBuiltin,
  );
  if (!isAgreed) return refused;
  const isDirect = (ref.receiverPath ?? []).length === 0;
  const isSame = returns.every((entry) => sameArgs(entry.returnTypeArgs, returnTypeArgs));
  const args = isSame && isDirect ? returnTypeArgs : undefined;
  if (returnBuiltin !== undefined) {
    return isDirect
      ? withArgs(ctx, prototypeAnswer(ctx, ref, returnBuiltin), args, filePath)
      : refused;
  }
  return returnType === undefined
    ? refused
    : withArgs(ctx, typedAnswer(ctx, filePath, ref, returnType, memberName), args, filePath);
}

/**
 * REAL (controller decision 529): rule 5d where A, the inner site's answer, is `external` builtin
 * for member N on built-in K. K' is the key ES_PROTOTYPE_RETURNS (ES_STATIC_RETURNS for a static)
 * gives for (K, N), and the site is answered as rule 5c answers receiverBuiltin K'. An `open` N
 * (absent from the table), an answer with no recorded origin, a receiverPath, more than 5 hops and
 * a host-rooted inner site are receiver-unknown.
 *
 * - (controller decision 529, amending 418) A `external` builtin for member M (S's last name
 *   part) of built-in K, K as the rule that answered S read it: rule 5c's receiverBuiltin, rule
 *   5b's built-in fallback or path step, this rule's returned or followed built-in, or for a
 *   static `NS.M` rule 7's ES static members (rule 6's global functions and constructors are
 *   not followed). K' = ES_PROTOTYPE_RETURNS(K, M), or ES_STATIC_RETURNS(NS, M) for a static:
 *   the key the lib's declared return names over every overload (`self`, a built-in B, or an
 *   iterator interface I). The site is answered as rule 5c answers receiverBuiltin K'. M absent
 *   from the table (`open`: a type parameter, `any`, a union, `void`, a type with no key, as in
 *   `m.get(k).run()`), a `receiverPath`, more than 5 hops and a host-rooted S are unresolved
 *   `receiver-unknown`. The augmentation refusal applies to M (S's own answer) and to N.
 */
function builtinResult(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  innerSite: RefSite,
  inner: SiteAnswer,
): Resolution {
  const origin = ctx.builtinOrigins.get(inner.resolution);
  const innerName = innerSite.nameParts.at(-1);
  if (
    origin === undefined ||
    innerName === undefined ||
    (ref.receiverPath ?? []).length > 0 ||
    inner.hops + 1 > MAX_CALL_RESULT_HOPS ||
    isHostRooted(ctx, filePath, innerSite)
  ) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  const table = origin.static ? ES_STATIC_RETURNS : ES_PROTOTYPE_RETURNS;
  const next = table.get(origin.key)?.get(innerName);
  return next === undefined
    ? elementAnswer(ctx, ref, origin, innerName)
    : prototypeAnswer(ctx, ref, next);
}

/**
 * Decision 533: a member that returns one of K's type parameters answers from its argument.
 *
 * - (controller decision 533) M absent there but in ES_ELEMENT_RETURNS(K, M), which names K's type
 *   parameter P and whether `| undefined` comes with it, and S's K carrying the type arguments the
 *   source writes (S's `receiverTypeArgs` beside its receiverBuiltin or built-in receiverType with
 *   no path, or the declared return's `returnTypeArgs` when every entry agrees, read in R's file):
 *   the site is answered from P's argument, a built-in key as rule 5c answers it, a type name T
 *   by rule 5b (found in the file the argument is written in, the member rule and its refusals
 *   included). A nullable P needs `receiverCallNullSafe`. No argument, an unreadable one, a static
 *   and a `self` or other result (which keep no argument) are unresolved `receiver-unknown`.
 */
function elementAnswer(
  ctx: Resolving,
  ref: RefSite,
  { key, args, argsFile }: BuiltinOrigin,
  innerName: string,
): Resolution {
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const element = ES_ELEMENT_RETURNS.get(key)?.get(innerName);
  const arg = element === undefined ? undefined : args?.[element.param];
  const memberName = ref.nameParts.at(-1);
  if (
    element === undefined ||
    arg === undefined ||
    memberName === undefined ||
    (element.nullable && ref.receiverCallNullSafe !== true)
  ) {
    return refused;
  }
  if (arg.builtin !== undefined) return prototypeAnswer(ctx, ref, arg.builtin);
  if (arg.type === undefined || argsFile === undefined) return refused;
  return typedAnswer(ctx, argsFile, ref, arg.type, memberName);
}
