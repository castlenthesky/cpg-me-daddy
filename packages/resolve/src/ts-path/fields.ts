// The FIELD VALUES of rule 5b: what a field holds, by the JavaScript classes that write it.
import type { LookupTypeMember, RefSite } from '../contract';
import type { ClassRef, Subclass } from '../ts-constructors';
import { subclassesOf } from './asks';
import type { Resolving } from './context';
import { isCertain, isOpen, untold } from './members';
import { findDeclared } from './names';
import { isJavaScriptFile } from './specifier';
import type { FieldValues } from './walk';

/** What the classes read so far say of one field. */
interface Gathered {
  readonly name: string;
  readonly values: { entry: LookupTypeMember; owner: string; self: ClassRef }[];
  readonly owners: Map<string, boolean>;
  /** Some class defines the field; one that does is TypeScript's; some class has another member of the name. */
  isField: boolean;
  isTyped: boolean;
  isOther: boolean;
}

/**
 * REAL (BMO-268): the FIELD VALUES (rule 5b) that the field `name` of an object of the class
 * `found` holds; one with no `type` says the source does not tell. Undefined when no JavaScript class
 * has a say: `declared`, the nearest declarations of the name, are then read by their own type. `isThis`: the object is some `this` of the class, so the
 * classes that extend it have a say too.
 *
 * - a `receiverPath` step f on a class D of a JavaScript file, or on one with no declaration of f in a
 *   TypeScript file, reads the FIELD VALUES f of the classes K of D's chain, nearest first
 *   (`typeMembers('K=', f)`, and `'*'` there, which stands for every name but a `#f`), less the
 *   SETTLED ones of a K below which another class defines the field f or writes it with a CERTAIN
 *   write: a class's definitions and constructor run after its base's (ECMA-262 13.3.7.1, 15.7.14).
 *   Each is a class by its `type`, read in the file that lists it; one with `nullable` adds nothing.
 *   Unresolved `receiver-unknown` when none is left, when one has no `type`, when K declares an
 *   accessor or a method f and no class of the chain a field f (a setter takes the write), when a
 *   TypeScript K declares f, and, but for a `#f`, when `typeMembers('*', f)` or
 *   `typeMembers('*=', f)` holds an entry: some file writes f on an object it does not tell. What a
 *   base class not found writes is not seen. With no such value and a TypeScript declaration of f,
 *   the step reads that declaration as rule 5b says;
 */
export function heldByField(
  ctx: Resolving,
  ref: RefSite,
  found: ClassRef,
  name: string,
  declared: readonly LookupTypeMember[],
  isThis: boolean,
): FieldValues | undefined {
  const isPrivate = name.startsWith('#');
  const below = isThis && !isPrivate ? subclassesOf(ctx, ref, found) : [];
  const isTypeScript = !isJavaScriptFile(found.file);
  if (isTypeScript && declared.some((m) => !isJavaScriptFile(m.filePath))) return undefined;
  const field: Gathered = {
    name,
    values: [],
    owners: new Map(),
    isField: false,
    isTyped: false,
    isOther: false,
  };
  readChain(ctx, ref, field, found, found.fqn, false, new Set());
  for (const sub of below) readSubclass(ctx, field, sub);
  if (field.isTyped && field.values.length === 0) return undefined;
  const isWritten = !isPrivate && isOpen(ctx.definitions, name, true);
  // An accessor takes the write, unless a field definition made the property (ECMA-262 10.1.9.2).
  const isUntold = field.isTyped || isWritten || (field.isOther && !field.isField);
  const held = field.values
    .filter(({ entry }) => entry.nullable !== true || entry.overwritten !== true)
    .map(({ entry, owner, self }) => ({
      entry: isUntold ? untold(entry) : entry,
      owner,
      self: { ...self, field: entry.settled === true ? name : undefined },
    }));
  return { values: held, owners: field.owners };
}

/** The entries `owner` has under the field's name, and under `*` unless the field is a `#f`. */
function givenBy({ definitions }: Resolving, owner: string, name: string): LookupTypeMember[] {
  return [
    ...(definitions.typeMembers?.(owner, name) ?? []),
    ...(name.startsWith('#') ? [] : (definitions.typeMembers?.(owner, '*') ?? [])),
  ];
}

/**
 * Adds what the class `typeFqn` and the classes it extends say. `self` is the class of the object, and
 * `isReplaced` says that a class below `typeFqn` replaces what its constructor stores.
 */
function readChain(
  ctx: Resolving,
  ref: RefSite,
  field: Gathered,
  self: ClassRef,
  typeFqn: string,
  isReplaced: boolean,
  visited: ReadonlySet<string>,
): void {
  if (visited.has(typeFqn)) return;
  const { definitions } = ctx;
  const own = (definitions.typeMembers?.(typeFqn, field.name) ?? []).filter((m) => !m.static);
  const fields = own.filter((m) => m.kind === 'property' && m.overwritten !== true);
  field.isField ||= fields.length > 0;
  field.isTyped ||= fields.some((m) => !isJavaScriptFile(m.filePath));
  field.isOther ||= own.some((m) => m.kind !== 'property');
  // A base's constructor is done before the class's own field definitions and statements run.
  const owner = `${typeFqn}=`;
  const given = givenBy(ctx, owner, field.name);
  field.owners.set(owner, true);
  for (const entry of given) {
    if (!isReplaced || entry.settled !== true) field.values.push({ entry, owner, self });
  }
  const isLast = isReplaced || isCertain(given);
  const chain = new Set(visited).add(typeFqn);
  for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
    for (const base of entry.bases) {
      const next = findDeclared(ctx, entry.filePath, ref, base);
      if (next !== undefined) readChain(ctx, ref, field, self, next.fqn, isLast, chain);
    }
  }
}

/** Adds what `sub`, a class that extends the object's, says. */
function readSubclass(ctx: Resolving, field: Gathered, sub: Subclass): void {
  const { fqn, file, isSure } = sub;
  const own = (ctx.definitions.typeMembers?.(fqn, field.name) ?? []).filter((m) => !m.static);
  const owner = `${fqn}=`;
  const given = [...givenBy(ctx, owner, field.name), ...(isJavaScriptFile(file) ? [] : own)];
  field.owners.set(owner, isSure);
  field.values.push(...given.map((m) => ({ entry: isSure ? m : untold(m), owner, self: sub })));
  // A getter there hides what this class writes, unless a field definition makes the property.
  field.isOther ||= own.some((m) => m.kind === 'accessor');
}

/**
 * REAL (issue 125): the type that a JSDoc comment gives the field `name` of an object of the JavaScript class `typeFqn`
 * (`typeMembers('C#:', name)`): that of the nearest class of its chain with one, when no nearer class defines the
 * field or stores a value in it while the object is made, whose type no comment tells. `[]` for none.
 */
export function jsdocField(
  ctx: Resolving,
  ref: RefSite,
  typeFqn: string,
  name: string,
  visited: ReadonlySet<string> = new Set(),
): readonly LookupTypeMember[] {
  const { definitions } = ctx;
  const own = definitions.typeMembers?.(`${typeFqn}:`, name) ?? [];
  const isMade = (definitions.typeMembers?.(`${typeFqn}=`, name) ?? []).some(
    (m) => m.certain === true,
  );
  if (own.length > 0 || isMade || visited.has(typeFqn)) return own;
  const chain = new Set(visited).add(typeFqn);
  for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
    for (const base of entry.bases) {
      const next = findDeclared(ctx, entry.filePath, ref, base);
      const found = next === undefined ? [] : jsdocField(ctx, ref, next.fqn, name, chain);
      if (found.length > 0) return found;
    }
  }
  return [];
}
