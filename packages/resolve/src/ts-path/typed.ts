// Rule 5b: a receiver whose type the source declares.
import { readRequiredName, typedefOwner, type WorkspacePath } from '@cpg/model';
import type { LookupTypeMember, RefSite, Resolution } from '../contract';
import { ES_PROTOTYPE_MEMBERS } from '../es-prototypes';
import { unresolved } from '../resolution';
import { eachOf, resolved, severalAnswer } from './answers';
import { importBindsName } from './bindings';
import { prototypeAnswer, withArgs } from './builtins';
import {
  classMemberAnswer,
  inheritedMembers,
  instanceProperty,
  mayBeNarrowed,
  propertyAnswer,
} from './class-members';
import { type Declared, type Resolving, RESOLVER_ID } from './context';
import { findModule } from './find-module';
import { heldByField, jsdocField } from './fields';
import { declaredOf, withTwins } from './members';
import { findDeclared } from './names';
import { fieldAnswer, givenAnswer, instanceAnswer, objectAnswer } from './objects';
import { isJavaScriptFile } from './specifier';
import { MAX_CALL_RESULT_HOPS, type Walk } from './walk';

/**
 * REAL (BMO-229 R1a, R1-lib, BMO-270): REFERENCE rule 5b, the `receiverMemberTested`
 * refusal when D is found, and the built-in fallback when D is not found. Its answer for a site 5b applies
 * to, else `undefined` so the later rules answer. A site carrying `receiverType` always gets an
 * answer here.
 *
 * 5b. Checked right after rule 5c, before rule 1 and before rule 4 (its receiver is a local binding by
 *    design): a `call` site carrying `receiverType` T (the extractor's: the plain type name the
 *    receiver's declaration declares; BMO-229 R1a, controller decisions 378 and 379) in one of three
 *    shapes, with N its last name part: two name parts X and N and no computedReceiver; three name
 *    parts `this`, P and N and no computedReceiver (R1b, decision 409: `this.P.N`, T the type the
 *    class's own property P declares); or computedReceiver with the one name part N (R1b:
 *    `this.#P.N`). A site of any other shape is left to the later rules, whatever it carries. D, the
 *    declared type:
 *    - `symbolNamed(F, T)` is an fqn ending `#` that `symbolsNamed(F, T)` holds alone, and no PLAIN
 *      element of `importBindings(F)` has `local` T: D is that fqn, declared in F;
 *    - else `symbolNamed(F, T)` is undefined, the PLAIN elements with `local` T are exactly one
 *      binding B, and B read from F with hop count 0 (an import site's answer for B, `resolveBinding`) is
 *      `resolved` with a target whose fqn ends `#`: D is that fqn, declared in the target's file;
 *    - else D is not found (BMO-229 R1-lib). When `symbolNamed(F, T)` is undefined, no element of
 *      `importBindings(F)` without a `reexport` mark has `local` T (a plain, default, namespace `*`
 *      or type-only import of T all bind T: every such element, not the PLAIN filter, which excludes
 *      `imported === '*'`; a re-export binds nothing in F), and T is a key of ES_PROTOTYPE_MEMBERS:
 *      `external`, no target, confidence 0.6, reason `builtin` when N is in T's set, else unresolved
 *      `receiver-unknown`. `receiverMemberTested` does not refuse this built-in answer. Anything else
 *      stays unresolved `receiver-unknown` (T bound by an external package import, a T that is no key
 *      such as `Headers` or `Iterator`, two meanings, a value that is no type).
 *    Then M = `typeMembers(D, N)` or, when D declares no N, the nearest declaration of N among D's
 *    `extends` bases (BMO-229 R1f, controller decision 419: `typeBases`, each base name read in the
 *    file of the entry that lists it with find-D, at most 5 base hops per lookup; an incomplete
 *    entry, a base not found, a cycle, a deeper chain, or bases answering two fqns refuse; the
 *    `inheritedMembers` helper). Each receiverPath step reads its member the same way: `resolved`,
 *    target `{ fqn, filePath: D's file, or the declaring base's file when inherited }`, confidence 0.8,
 *    when M is not empty, `hasSymbol(fqn)`, and either every entry of M is a `method` with `static`
 *    false and the same defined `fqn` (overloads), or (R1e, decision 409) every entry of M is a
 *    `property` with `static` false and the same defined `fqn` (a property signature or a class
 *    field, a constructor parameter property included, whose MEMBER's SYMBOL is `D#N.`). Else unresolved
 *    `receiver-unknown`: an accessor (tsc answers the getter, but the call runs the value it returns), a
 *    property with no `fqn`, a method beside a property, a static member
 *    beside or instead of the instance one (they share one fqn), a type alias or an enum (no
 *    members), a lookup without `typeMembers`.
 *    When no class of D's chain declares N, or M is a method, and the code of one writes N, the INSTANCE
 *    PROPERTY N (rule 5a) answers instead (decisions 498 and 516).
 *    The edge points at the member the receiver's declared type declares, tsc's answer, an
 *    interface's method signature or property signature included (decisions 378 and 409): dispatch
 *    to overrides and implementations is not followed, and neither is the function value a property
 *    holds. A site carrying `receiverType` that 5b does not resolve is never answered by a
 *    later rule.
 */
export function resolveTypedReceiver(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
): Resolution | undefined {
  const { receiverType, receiverTypes, nameParts } = ref;
  const types = receiverTypes ?? (receiverType === undefined ? [] : [receiverType]);
  if (ref.kind !== 'call' || types.length === 0) return undefined;
  const shaped =
    ref.receiverPath !== undefined
      ? nameParts.length >= 1
      : ref.computedReceiver === true
        ? nameParts.length === 1
        : nameParts.length >= 2;
  if (!shaped) return undefined;
  const memberName = nameParts[nameParts.length - 1];
  if (memberName === undefined) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  // Decision 533: a built-in reached with no path keeps the type arguments the site carries.
  const args = ref.receiverPath === undefined ? ref.receiverTypeArgs : undefined;
  return eachOf(
    ref,
    types.map((type) =>
      withArgs(
        ctx,
        typedAnswer(ctx, filePath, ref, type, memberName, ref.receiverPath, {
          ref,
          isThis: ref.receiverOpen === true,
          isBefore: ref.beforeCopies === true && type.endsWith('.'),
        }),
        args,
        filePath,
      ),
    ),
  );
}

/** A type name, and the file it is written in. */
interface Written {
  readonly file: WorkspacePath;
  readonly name: string;
}

/**
 * REAL (BMO-229 R1a, R1-lib, R1c, R1d): rule 5b's find-D (`findDeclared`), the `receiverPath` walk
 * and the member answer for type name `receiverType` written in `filePath` (the site's file for 5b,
 * the callee's file G for 5d). Each member step reads the next type name in that entry's file.
 */
export function typedAnswer(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  receiverType: string,
  memberName: string,
  path: readonly string[] = ref.receiverPath ?? [],
  walk: Walk = { ref },
): Resolution {
  if (path.length > MAX_CALL_RESULT_HOPS) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  if (receiverType.endsWith('.')) {
    return objectAnswer(ctx, walk, receiverType, [...path, memberName]);
  }
  if (receiverType.endsWith('=')) {
    return instanceAnswer(ctx, walk, receiverType, [...path, memberName]);
  }
  const [param, ...names] = [...path, memberName];
  if (param !== undefined && param.startsWith('(')) {
    const cls = { fqn: receiverType, file: filePath };
    return givenAnswer(ctx, walk, cls, Number(param.slice(1, -1)), names);
  }
  const last = followPath(ctx, walk, { file: filePath, name: receiverType }, path, memberName);
  if ('status' in last) return last;
  const declared = findDeclared(ctx, last.file, ref, last.name);
  return declared === undefined
    ? undeclaredAnswer(ctx, ref, last, memberName)
    : declaredAnswer(ctx, ref, declared, memberName, path.length === 0 && walk.hops === undefined);
}

/**
 * REAL (issue 125): what the `@typedef` that `name` names in `file` gives its property `key` (`=`: the type it is another
 * name of), from the JavaScript file that has it; `[]` when `name` is no name a comment imports.
 */
function typedefMembers(
  { definitions, project }: Resolving,
  { file, name }: Written,
  key: string,
): readonly LookupTypeMember[] {
  const { module, imported } = readRequiredName(name) ?? {};
  if (module === undefined || imported === undefined) return [];
  const found =
    module === ''
      ? ({ kind: 'found', file } as const)
      : findModule(file, module, definitions, project);
  return found.kind === 'found' && isJavaScriptFile(found.file)
    ? (definitions.typeMembers?.(typedefOwner(found.file, imported), key) ?? [])
    : [];
}

/** `written`, or the type it is another name of, when a `@typedef` says so. */
function named(ctx: Resolving, written: Written): Written {
  let at = written;
  for (let i = 0; i < MAX_CALL_RESULT_HOPS; i++) {
    const next = typeRead(typedefMembers(ctx, at, '='), false, false);
    if (next === undefined || 'builtin' in next) return at;
    at = next;
  }
  return at;
}

/**
 * The type that `path`, read from an object of the type `from`, ends at; the site's answer when a step
 * decides it: a field whose values the code tells, a built-in, or a step with no one type.
 */
function followPath(
  ctx: Resolving,
  walk: Walk,
  from: Written,
  path: readonly string[],
  memberName: string,
): Written | Resolution {
  const { ref } = walk;
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  let at = named(ctx, from);
  for (let i = 0; i < path.length; i++) {
    const step = path[i];
    if (step === undefined || step === '[]') return refused;
    const isNullSafe = step.endsWith('?');
    const field = isNullSafe ? step.slice(0, -1) : step;
    const found = findDeclared(ctx, at.file, ref, at.name);
    let members =
      found === undefined
        ? typedefMembers(ctx, at, field)
        : (inheritedMembers(ctx, ref, found.fqn, field, { depth: 0, visited: new Set() }) ?? []);
    const isThis = i === 0 && walk.isThis === true;
    const held =
      found === undefined
        ? undefined
        : heldByField(
            ctx,
            ref,
            { fqn: found.fqn, file: found.filePath ?? at.file },
            field,
            members,
            isThis,
          );
    if (found !== undefined && held !== undefined) {
      const rest = [...path.slice(i + 1), memberName];
      const answer = fieldAnswer(ctx, { ...walk, isReached: true }, field, held, rest);
      const isTold = answer.reason !== 'receiver-unknown' || ref.jsdocReceiver?.narrowed === true;
      // What the values do not tell, the type a comment gives the field may.
      members = isTold ? [] : jsdocField(ctx, ref, found.fqn, field);
      if (members.length === 0) return answer;
    }
    const isElement = path[i + 1] === '[]';
    const next = typeRead(members, isNullSafe, isElement);
    if (isElement) i++;
    if (next === undefined) return refused;
    if ('builtin' in next) {
      return i === path.length - 1 ? prototypeAnswer(ctx, ref, next.builtin) : refused;
    }
    at = named(ctx, next);
  }
  return at;
}

/** The type of what a step reads, `members` being all its name declares: its elements' when `isElement`. */
function typeRead(
  members: readonly LookupTypeMember[],
  isNullSafe: boolean,
  isElement: boolean,
): Written | { readonly builtin: string } | undefined {
  const [entry, extra] = members;
  if (
    entry === undefined ||
    extra !== undefined ||
    entry.kind !== 'property' ||
    entry.static ||
    (entry.nullable === true && !isNullSafe)
  ) {
    return undefined;
  }
  const builtin = isElement ? entry.elementBuiltin : entry.typeBuiltin;
  if (builtin !== undefined) return { builtin };
  const name = isElement ? entry.elementType : entry.type;
  return name === undefined ? undefined : { file: entry.filePath, name };
}

/**
 * The answer when D is not found: a built-in that nothing in the file binds, or what `new F()` makes.
 *
 * - when D is not found and T is a function's name by the same reading, its fqn O ending `().`
 *   (`new F()`): the functions the code stores on O's prototype under N, as rule 5e answers them;
 */
function undeclaredAnswer(
  ctx: Resolving,
  ref: RefSite,
  { file, name }: Written,
  memberName: string,
): Resolution {
  const { definitions } = ctx;
  if (
    definitions.symbolNamed(file, name) === undefined &&
    !importBindsName(definitions, file, name) &&
    ES_PROTOTYPE_MEMBERS.has(name)
  ) {
    return prototypeAnswer(ctx, ref, name);
  }
  const maker = isJavaScriptFile(file) ? findDeclared(ctx, file, ref, name, '().') : undefined;
  return maker === undefined
    ? unresolved(ref, RESOLVER_ID, 'receiver-unknown')
    : objectAnswer(ctx, { ref }, maker.fqn, [memberName], false);
}

/** The answer for N on the type D, `declared`. `isDirect`: D is the receiver's own type, no value's. */
function declaredAnswer(
  ctx: Resolving,
  ref: RefSite,
  declared: Declared,
  memberName: string,
  isDirect: boolean,
): Resolution {
  const { fqn: typeFqn } = declared;
  if (ref.receiverMemberTested === true && mayBeNarrowed(ctx, ref, typeFqn)) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  const [head] = ref.nameParts;
  if (isDirect && ref.nameParts.length === 2 && (head === 'this' || head === 'super')) {
    return classMemberAnswer(ctx, ref, typeFqn, memberName);
  }
  const entries =
    inheritedMembers(ctx, ref, typeFqn, memberName, { depth: 0, visited: new Set() }) ?? [];
  // A static entry is not on the instance; one that shares an instance entry's fqn still refuses below.
  const members = withTwins(
    entries,
    entries.filter((m) => !m.static),
  );
  // A name the class's code writes is the instance's own, so no method of the chain is what it reads.
  const property =
    members[0]?.kind === 'property'
      ? []
      : instanceProperty(ctx, ref, typeFqn, memberName, new Set());
  return property[0]?.overwritten === true
    ? propertyAnswer(ctx, ref, typeFqn, memberName, property)
    : instanceMember(ctx, ref, declared, memberName, members);
}

/** The answer when `members` are what D, or its nearest base that has one, declares under N. */
function instanceMember(
  ctx: Resolving,
  ref: RefSite,
  declared: Declared,
  memberName: string,
  members: readonly LookupTypeMember[],
): Resolution {
  const { definitions } = ctx;
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const [first] = members;
  if (first === undefined) return refused;
  // R1f: an inherited answer targets the declaring base's file (its member entry's); D's own
  // member keeps D's file, as before R1f.
  const own = declaredOf(definitions.typeMembers?.(declared.fqn, memberName) ?? []).length > 0;
  const filePath = own ? declared.filePath : first.filePath;
  const { fqn } = first;
  if (fqn === undefined) return refused;
  const several = first.static ? undefined : severalAnswer(ctx, ref, members);
  if (several !== undefined) return several;
  const kind = first.kind === 'property' ? 'property' : 'method';
  const isAgreed = members.every((m) => m.kind === kind && !m.static && m.fqn === fqn);
  if (!isAgreed || !definitions.hasSymbol(fqn)) return refused;
  return resolved(ref, filePath === undefined ? { fqn } : { fqn, filePath }, 0.8);
}
