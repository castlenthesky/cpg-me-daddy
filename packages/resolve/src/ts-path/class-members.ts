// What an object of a class, its prototypes and its constructors hold under a name (rules 5a and 5b).
import type { LookupTypeMember, RefSite, Resolution } from '../contract';
import { unresolved } from '../resolution';
import { memberAnswer, severalAnswer } from './answers';
import { subclassesOf } from './asks';
import { type InheritedOptions, type Resolving, RESOLVER_ID } from './context';
import {
  computedOf,
  declaredOf,
  heldByClass,
  heldByPrototype,
  isCertain,
  sameFqns,
  withTwins,
} from './members';
import { findDeclared } from './names';
import { isJavaScriptFile } from './specifier';
import { MAX_CALL_RESULT_HOPS } from './walk';

/**
 * Rule 5a on a site carrying `receiverType` C beside `thisMethod`: the answer when an instance
 * property of one of C's bases HIDES the method, else undefined. C's own code the extractor judged.
 */
export function ownMethodHidden(ctx: Resolving, ref: RefSite): Resolution | undefined {
  const { thisMethod, receiverType } = ref;
  const name = ref.nameParts[1];
  if (thisMethod === undefined || receiverType === undefined || name === undefined) {
    return undefined;
  }
  const typeFqn = thisMethod.slice(0, thisMethod.lastIndexOf('#') + 1);
  const hiding = instanceProperty(ctx, ref, typeFqn, name, new Set(), true);
  return hiding.length === 0 ? undefined : propertyAnswer(ctx, ref, typeFqn, name, hiding);
}

/**
 * The instance property `name` that objects of the class `typeFqn` hold (rule 5a): the
 * class field of the nearest class on the `extends` chain that declares one; failing that, what the
 * code of its classes writes; `[]` for neither. A base that is not found, or an incomplete entry, adds
 * nothing. `skipOwn` starts at the class's bases.
 *
 * The INSTANCE PROPERTY N of a class (BMO-174, decisions 498 and 503) HIDES every method N of its
 * chain, since an own property is read before any prototype (ECMA-262 10.1.8.1). It is the class
 * field N of the nearest class that declares one, among the class and those its `extends` chain
 * reaches (`typeBases`, each base read with find-D in its entry's file, with no hop limit), answered
 * as rule 5b answers a field; failing that, what the code of those classes writes on `this` (C-EXTRACT's
 * overwritten names), every class of the chain; but a class with a CERTAIN write replaces what its
 * bases' SETTLED entries store, which are left out. A base that is not found, or an incomplete
 * entry, adds nothing. A written name answers (BMO-263, controller decision 516) M, the functions the entries
 * name, and, when no write is certain, the prototypes' N as well, since the call may run before the
 * write: one function in M `resolved` at 0.8, several `ambiguous` at 0.5 with every one in
 * `candidates` and the first as the target (the written ones, nearest class first, then the
 * prototype's). Unresolved `receiver-unknown` when an entry has no `fqn` (a value the source does not
 * tell), when the nearest N of a prototype is an accessor, which takes the write, and, with no certain
 * write and no N on a nearer prototype, when a base is not found: it may hold an N.
 */
export function instanceProperty(
  ctx: Resolving,
  ref: RefSite,
  typeFqn: string,
  name: string,
  visited: ReadonlySet<string>,
  skipOwn = false,
): readonly LookupTypeMember[] {
  const { definitions } = ctx;
  const own = skipOwn ? [] : (definitions.typeMembers?.(typeFqn, name) ?? []);
  const properties = own.filter((m) => !m.static && m.kind === 'property');
  const fields = properties.filter((m) => m.overwritten !== true);
  if (fields.length > 0) return withTwins(own, fields);
  if (visited.has(typeFqn)) return properties;
  const chain = new Set(visited).add(typeFqn);
  for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
    for (const base of entry.bases) {
      const found = findDeclared(ctx, entry.filePath, ref, base);
      if (found === undefined) continue;
      const got = instanceProperty(ctx, ref, found.fqn, name, chain);
      if (got.length === 0) continue;
      if (got[0]?.overwritten !== true) return got;
      // A constructor's statements run after its base's: a certain write replaces the settled ones.
      const isLast = isCertain(properties);
      return [...properties, ...got.filter((m) => !isLast || m.settled !== true)];
    }
  }
  return properties;
}

/**
 * REAL (BMO-263): the answer for N that the INSTANCE PROPERTY N (rule 5a) of an instance of
 * `typeFqn` decides: a class field, or the functions the code writes, with what the prototypes hold
 * when no write is certain.
 */
export function propertyAnswer(
  ctx: Resolving,
  ref: RefSite,
  typeFqn: string,
  name: string,
  property: readonly LookupTypeMember[],
  below: readonly LookupTypeMember[] = [],
): Resolution {
  if (property[0]?.overwritten !== true) {
    return memberAnswer(ctx, ref, property, false);
  }
  const ofPrototype = inheritedMembers(ctx, ref, typeFqn, name, {
    depth: 0,
    visited: new Set(),
    heldBy: heldByPrototype,
  });
  // A setter takes the write, and an unread base may hold any N.
  const isUnknown = isCertain(property)
    ? ofPrototype?.some((m) => m.kind === 'accessor') === true
    : ofPrototype === undefined;
  if (isUnknown) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const held = [...property, ...(isCertain(property) ? [] : (ofPrototype ?? [])), ...below];
  const members = held.filter(
    (m, i) => held.findIndex((x) => x.fqn === m.fqn && x.static === m.static) === i,
  );
  return severalAnswer(ctx, ref, members) ?? memberAnswer(ctx, ref, members, false);
}

/**
 * Rule 5b's `this.N` and `super.N` forms on the enclosing class `typeFqn`: what the object ECMA-262
 * reads holds under N.
 *
 * The `this` and `super` forms (BMO-174, controller decisions 496 to 503), T the enclosing class C,
 * two name parts and no receiverPath, read what the object ECMA-262 names holds under N, and answer
 * it as rule 5b's M, nearest class first; entries of the other placement are passed over:
 * - an inherited `this.N()`: C's INSTANCE PROPERTY N (rule 5a); failing that, the prototypes' own
 *   instance methods and accessors of C and its bases;
 * - `super.N()` (13.3.7.3): the prototypes' from C's bases on, whatever C declares, with fields and
 *   written names passed over (no prototype holds them; decisions 501 and 503);
 * - with `receiverStatic`, either form: the constructors' own static entries, `super` from C's
 *   bases on: a class's static field, which 15.7.14 defines after its methods, else its methods and
 *   accessors with what its code writes under N (the nearest class that declares N ends the walk,
 *   one that only writes it does not): one function `resolved`, several `ambiguous`, the first as
 *   the target (the nearest class's first, its method before what it writes).
 * A declaration of the other placement with the same fqn refuses (the SYMBOL names both).
 */
export function classMemberAnswer(
  ctx: Resolving,
  ref: RefSite,
  typeFqn: string,
  name: string,
  isStatic = ref.receiverStatic === true,
): Resolution {
  const { definitions } = ctx;
  const isSuper = ref.nameParts[0] === 'super';
  const property = isSuper || isStatic ? [] : instanceProperty(ctx, ref, typeFqn, name, new Set());
  if (property.length > 0) {
    const isWritten = property[0]?.overwritten === true && isJavaScriptFile(ref.filePath);
    const below = isWritten ? subclassesOf(ctx, ref, { fqn: typeFqn, file: ref.filePath }) : [];
    const more = below.flatMap(({ fqn }) =>
      (definitions.typeMembers?.(fqn, name) ?? []).filter(
        (m) => !m.static && m.kind === 'property',
      ),
    );
    return propertyAnswer(ctx, ref, typeFqn, name, property, more);
  }
  const found =
    inheritedMembers(ctx, ref, typeFqn, name, {
      depth: 0,
      visited: new Set(),
      heldBy: isStatic ? heldByClass : heldByPrototype,
      skipOwn: isSuper,
    }) ?? [];
  return severalAnswer(ctx, ref, found) ?? memberAnswer(ctx, ref, found, isStatic);
}

/**
 * REAL (BMO-229 R1f, controller decision 419): the member entries named `name` that the type
 * `typeFqn` declares itself or, when it declares none, that its nearest `extends` bases declare:
 * tsc's getSymbolAtLocation answer, since the nearest declaration shadows every farther one (so an
 * own accessor, static or override stops the walk, and the caller's member rule judges it).
 * Each base name is read in the file of the `typeBases` entry that lists it (decision 394), with
 * rule 5b's `findDeclared`, so imports, barrels and two-meaning names answer as they do for D.
 * Merged declarations union their bases. `undefined` refuses, and a refusal anywhere in the walk
 * refuses the whole lookup (a wrong edge is worse than none): an incomplete entry (its unread base
 * may declare `name`), a base not found (external, built-in, two meanings: its members are
 * unknown, even when another base answers), a cycle (`visited` holds the types on the current
 * chain only, so a diamond is not one), more than MAX_CALL_RESULT_HOPS base hops in this lookup
 * (a per-lookup budget, not shared with path steps or call-result hops), and bases answering more
 * than one distinct member fqn (a diamond with one fqn resolves). `[]` when nothing declares it.
 * `heldBy` picks, of the entries a type has under `name`, those the lookup reads there (BMO-174);
 * `skipOwn` (a `super.N()` site) starts at the type's bases.
 */
export function inheritedMembers(
  ctx: Resolving,
  ref: RefSite,
  typeFqn: string,
  name: string,
  { depth, visited, heldBy = declaredOf, skipOwn = false }: InheritedOptions,
): readonly LookupTypeMember[] | undefined {
  const { definitions } = ctx;
  const named = heldBy(definitions.typeMembers?.(typeFqn, name) ?? []);
  // A computed name may be this one: it hides nothing.
  const computed = computedOf(heldBy(definitions.typeMembers?.(typeFqn, '*') ?? []));
  const own = skipOwn ? [] : [...named, ...(named.length > 0 ? computed : [])];
  // A static name that only the class's code writes may still be its base's when the call runs.
  if (own.some((m) => m.overwritten !== true)) return own;
  const entries = definitions.typeBases?.(typeFqn) ?? [];
  if (entries.length === 0) return own;
  if (visited.has(typeFqn) || depth >= MAX_CALL_RESULT_HOPS) return undefined;
  const chain = new Set(visited).add(typeFqn);
  let answer: readonly LookupTypeMember[] = [];
  for (const entry of entries) {
    if (!entry.complete) return undefined;
    for (const base of entry.bases) {
      const found = findDeclared(ctx, entry.filePath, ref, base);
      if (found === undefined) return undefined;
      const got = inheritedMembers(ctx, ref, found.fqn, name, {
        depth: depth + 1,
        visited: chain,
        heldBy,
      });
      if (got === undefined) return undefined;
      if (got.length === 0) continue;
      if (answer.length > 0 && !sameFqns(answer, got)) return undefined;
      answer = got;
    }
  }
  return [...own, ...answer];
}

/** Whether `entry` is an instance of a class that has no member of the one name in `names`. */
export function lacks(
  ctx: Resolving,
  ref: RefSite,
  entry: LookupTypeMember,
  names: readonly string[],
): boolean {
  const [name = '', extra] = names;
  const { type, path, filePath } = entry;
  if (type === undefined || path !== undefined || extra !== undefined || /[.=]$/.test(type)) {
    return false;
  }
  const fqn = findDeclared(ctx, filePath, ref, type)?.fqn;
  return (
    fqn !== undefined &&
    inheritedMembers(ctx, ref, fqn, name, { depth: 0, visited: new Set() })?.length === 0 &&
    instanceProperty(ctx, ref, fqn, name, new Set()).length === 0
  );
}

/**
 * REAL (BMO-270, controller decision 524): rule 5b's MAY NARROW: whether a member that
 * tests the receiver, of the type `typeFqn`, declares `this is S` or is not found.
 *
 * When D is found and the site carries `receiverMemberTested`, the test MAY NARROW the receiver
 * (BMO-270, controller decision 524) when the site has no `receiverTestedBy`, or when one of the
 * names there, read on D as rule 5b reads N (nearest `extends` base included), has no declaration, or one
 * with `thisGuard`: unresolved `receiver-unknown`. Any other member returns a plain value, which
 * narrows nothing, so N is answered as on a site with no test.
 */
export function mayBeNarrowed(ctx: Resolving, ref: RefSite, typeFqn: string): boolean {
  const names = ref.receiverTestedBy ?? [];
  const isGuard = (name: string): boolean => {
    const found = inheritedMembers(ctx, ref, typeFqn, name, { depth: 0, visited: new Set() }) ?? [];
    return found.length === 0 || found.some((member) => member.thisGuard === true);
  };
  return names.length === 0 || names.some(isGuard);
}
