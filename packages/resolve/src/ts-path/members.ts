// The entries `typeMembers` lists for one owner and name: which of them a lookup reads, and what they say of
// the value the name holds.
import type { DefinitionLookup, LookupTypeMember } from '../contract';

/** Of the entries one type has under a name, those a lookup reads there. */
export type HeldBy = (entries: readonly LookupTypeMember[]) => readonly LookupTypeMember[];

/** A typed receiver's: every declaration. */
export const declaredOf: HeldBy = (entries) => entries.filter((m) => m.overwritten !== true);

/** `chosen` and every declared entry that shares a SYMBOL with one of them (a static and an instance member). */
export function withTwins(
  entries: readonly LookupTypeMember[],
  chosen: readonly LookupTypeMember[],
): readonly LookupTypeMember[] {
  return entries.filter(
    (m) =>
      chosen.includes(m) ||
      (m.fqn !== undefined && m.overwritten !== true && chosen.some((c) => c.fqn === m.fqn)),
  );
}

/** A prototype's: instance methods and accessors. A field is each instance's own property. */
export const heldByPrototype: HeldBy = (entries) =>
  withTwins(
    entries,
    entries.filter((m) => !m.static && m.kind !== 'property'),
  );

/** A constructor's: the static field, which is defined after the methods, else every static entry. */
export const heldByClass: HeldBy = (entries) => {
  const held = entries.filter((m) => m.static);
  const fields = held.filter((m) => m.kind === 'property' && m.overwritten !== true);
  return withTwins(entries, fields.length > 0 ? fields : held);
};

/**
 * Whether `entries`, what code writes under a name, are all that the name may hold: a SETTLED entry with
 * no `fqn` says every write of the name is CERTAIN.
 */
export const isCertain = (entries: readonly LookupTypeMember[]): boolean =>
  entries.some((m) => m.certain === true);

/** Two bases' member answers name one declaration (a diamond): the same fqns, each present (R1f). */
export function sameFqns(a: readonly LookupTypeMember[], b: readonly LookupTypeMember[]): boolean {
  return a.length === b.length && a.every((m, i) => m.fqn !== undefined && m.fqn === b[i]?.fqn);
}

/**
 * Whether some file writes `name` on an object it does not tell, which may be the one at hand; `isRead`
 * counts the writes of a value that no call could run but a name could be read from.
 */
export const isOpen = (definitions: DefinitionLookup, name: string, isRead: boolean): boolean =>
  (isRead ? ['*', '*='] : ['*']).some((owner) =>
    definitions.typeMembers?.(owner, name).some((m) => m.certain !== true),
  );

/** Of the entries `*`, those that tell what a computed name stores, not whose names a call copies (`by`). */
export const computedOf = (entries: readonly LookupTypeMember[]): readonly LookupTypeMember[] =>
  entries.filter((m) => m.by === undefined && (m.fqn !== undefined || m.type !== undefined));

/** Whether the value is an object, which no call can run. */
export const isObject = ({ type, path }: LookupTypeMember): boolean =>
  type?.endsWith('.') === true && path === undefined;

/** `entry` with no word on what it holds. */
export const untold = ({ type: _type, fqn: _fqn, ...rest }: LookupTypeMember): LookupTypeMember =>
  rest;
