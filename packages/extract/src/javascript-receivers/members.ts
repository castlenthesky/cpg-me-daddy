// What a JavaScript file's call sites and owners are told (javascript-receivers.ts, SITES, FIELD VALUES,
// INSTANCES). An INSTANCE takes its owner's name where something here first names it, so the order counts.

import type { RefSite, TypeMember } from '../contract';
import { isFunctionValue } from '../class-this';
import type { Scope } from '../local-functions';
import type { HeldAt, Told } from '../object-shapes';
import { isWritten, settle, type Settling, toldOf, typeOf } from './instances';
import {
  ANY,
  type FieldWrite,
  type Held,
  type Id,
  type Origin,
  type OutsideWrite,
} from './reading';

/** The fields of a site that tell its receiver. */
type ToldReceiver = Pick<
  RefSite,
  'receiverType' | 'receiverTypes' | 'receiverPath' | 'receiverOpen' | 'receiverBuiltin'
>;

export const valueOf = (typeFqn: string, name: string): TypeMember => ({
  typeFqn: `${typeFqn}=`,
  name,
  kind: 'property',
  static: false,
  overwritten: true,
});

/** What a site is told of a receiver that holds `settled`; nothing where a part of it is UNKNOWN. */
function receiverOf(settled: readonly Origin[], isVariable: boolean): ToldReceiver | undefined {
  const [builtin, ...otherBuiltins] = new Set(settled.map((origin) => origin.builtin));
  const isLiteral = settled.every(({ path }) => path.length === 0);
  if (isVariable && builtin !== undefined && otherBuiltins.length === 0 && isLiteral) {
    return { receiverBuiltin: builtin };
  }
  const distinct = new Map(settled.map((o) => [[o.type, String(o.open), ...o.path].join('\n'), o]));
  const types = new Set([...distinct.values()].flatMap(({ type }) => type ?? []));
  const [first, ...others] = distinct.values();
  if (first?.type === undefined || settled.some(({ type }) => type === undefined)) return undefined;
  if (others.length === 0) {
    const path = first.path.length > 0 && {
      receiverPath: first.path,
      ...(first.open === true && { receiverOpen: true as const }),
    };
    return { receiverType: first.type, ...path };
  }
  if (!settled.every(({ path }) => path.length === 0)) return undefined;
  const [type = '', ...more] = types;
  return more.length > 0 ? { receiverTypes: [...types] } : { receiverType: type };
}

/**
 * The start of `by`, when each variable that `held` is read through is one of that function's own: what
 * they hold is then what this run of it made.
 */
function ownFunction(ctx: Settling, held: Held, by: Scope | undefined): number | undefined {
  if (by === undefined) return undefined;
  const { startIndex, endIndex } = by.node;
  const seen = new Set<string>();
  const isOwn = (some: Held): boolean =>
    some.every(({ key }) => {
      if (key === undefined || seen.has(key)) return true;
      seen.add(key);
      const [, start = -1, end = -1] = (/^\w+:(\d+):(\d+)\n/.exec(key) ?? []).map(Number);
      return startIndex <= start && end <= endIndex && isOwn(ctx.writes.get(key) ?? []);
    });
  return isOwn(held) ? startIndex : undefined;
}

export function sitesOf(ctx: Settling, refSites: readonly RefSite[]): readonly RefSite[] {
  const out = [...refSites];
  for (const { index, held, own, isVariable, by } of ctx.receivers) {
    const site = out[index];
    const name = site?.nameParts.at(-1) ?? '';
    if (site === undefined || (own !== undefined && isWritten(ctx, own, name))) continue;
    const settled = (settle(ctx, held, name) ?? []).map((origin) => {
      const type = typeOf(ctx, origin, origin.path[0] ?? name, ownFunction(ctx, held, by));
      return { ...origin, ...(type !== undefined && { type }) };
    });
    const told = receiverOf(settled, isVariable);
    if (told !== undefined) out[index] = { ...site, ...told };
  }
  return out;
}

/** The names the file writes on what may be an object of a class, through no `this` of it. */
function writtenElsewhere(ctx: Settling): ReadonlySet<string> {
  const elsewhere = new Set<string>();
  for (const { name, object } of ctx.outside) {
    const isPlain = settle(ctx, object)?.every(
      ({ type, path }) => (type === undefined || type.endsWith('.')) && path.length === 0,
    );
    if (name !== ANY && isPlain !== true) elsewhere.add(name);
  }
  return elsewhere;
}

/** The entries of the field `name` of the class `fqn`, given all its `writes`. */
function fieldValues(
  ctx: Settling,
  fqn: string,
  name: string,
  writes: readonly FieldWrite[],
  isElsewhere: boolean,
): readonly TypeMember[] {
  // Each class the writes store, `''` for UNKNOWN, with whether every write that does is certain.
  const held = new Map<string, { readonly told: Told; readonly isSettled: boolean }>();
  for (const { held: stored, isCertain } of writes) {
    for (const told of toldOf(ctx, settle(ctx, stored)) ?? [{}]) {
      const key = JSON.stringify(told);
      held.set(key, { told, isSettled: held.get(key)?.isSettled !== false && isCertain });
    }
  }
  // Only the class's own body can name `#f`.
  if (name.startsWith('#') && isElsewhere) held.set('{}', { told: {}, isSettled: false });
  const isCertain = writes.some((one) => one.isCertain) && { certain: true as const };
  const base = { ...valueOf(fqn, name), ...isCertain };
  const settled = { settled: true as const };
  if (held.size === 0) {
    return [{ ...base, nullable: true, ...(writes.every((w) => w.isCertain) && settled) }];
  }
  return [...held.values()].map(({ told, isSettled }) => ({
    ...base,
    ...told,
    ...(isSettled && settled),
  }));
}

/** The FIELD VALUES of every class, then the names written on what the file does not tell. */
export function fieldValuesOf(ctx: Settling): readonly TypeMember[] {
  const elsewhere = writtenElsewhere(ctx);
  const values = [...ctx.fields].flatMap(([fqn, byName]) =>
    [...byName].flatMap(([name, writes]) =>
      fieldValues(ctx, fqn, name, writes, elsewhere.has(name)),
    ),
  );
  const others = [...[...elsewhere].filter((name) => !name.startsWith('#')), ...ctx.loose];
  return [...values, ...others.toSorted().map((name) => valueOf(ANY, name))];
}

/** What the expressions the walk was asked for hold. */
export function heldAtOf(ctx: Settling): HeldAt {
  const heldAt = new Map<string, readonly Told[]>();
  for (const [key, held] of ctx.answers) {
    const told = toldOf(ctx, settle(ctx, held));
    if (told !== undefined) heldAt.set(key, told);
  }
  return heldAt;
}

/** What a write stores, as entries spell it. */
function storedBy(
  ctx: Settling,
  { value, held, object, spelled }: OutsideWrite,
): readonly Partial<TypeMember>[] {
  if (value === undefined) return [{}];
  if (isFunctionValue(value) || /^(?:pair|method_definition)$/.test(value.type)) {
    // A function stored on a `this` the file does not tell has no SYMBOL (loop 13, decision 516b).
    const isOnThis = object.some(({ isThis, path }) => isThis === true && path.length === 0);
    const fqn = isOnThis ? undefined : ctx.file.symbolOf(value, spelled);
    return [fqn === undefined ? {} : { fqn }];
  }
  const stored = ctx.file.storedAt.get(value.startIndex);
  return stored === undefined ? (toldOf(ctx, settle(ctx, held)) ?? [{}]) : [stored];
}

/** Adds the entry `name` of the owner `typeFqn`, once. */
function addEntry(
  ctx: Settling,
  typeFqn: string,
  name: string,
  more: Partial<TypeMember>,
  { isCertain = false, isStatic = true }: { isCertain?: boolean; isStatic?: boolean } = {},
): void {
  const entry: TypeMember = {
    typeFqn,
    name,
    kind: more.fqn === undefined ? 'property' : 'method',
    static: isStatic,
    ...(more.fqn === undefined && { overwritten: true }),
    ...more,
    ...(isCertain && { certain: true }),
  };
  ctx.entries.set(JSON.stringify(entry), entry);
}

function listAll(
  ctx: Settling,
  owner: string,
  on: readonly (OutsideWrite & { readonly isStatic?: boolean })[],
): void {
  for (const one of on) {
    for (const stored of storedBy(ctx, one)) addEntry(ctx, owner, one.name, stored, one);
  }
}

const isToldValue = ({ fqn, type }: Partial<TypeMember>): boolean => (fqn ?? type) !== undefined;

/** The object `id`, which `this` has under the name called, as an entry spells it. */
function heldAs(ctx: Settling, id: Id): Partial<TypeMember> {
  const fn = ctx.functions.get(Number(id));
  const key = fn === undefined ? id : ctx.nameOf.get(Number(id));
  const fqn =
    fn !== undefined && key === undefined
      ? ctx.file.symbolOf(fn, { path: ['new'] })
      : ctx.symbols.get(String(key));
  return fqn ? { fqn } : {};
}

/** The names written through a field, and every INSTANCE named so far with those written on it. */
export function writtenOn(ctx: Settling): readonly TypeMember[] {
  for (const one of ctx.onFields) listAll(ctx, one.owner, [one]);
  for (const key of ctx.givenFields) {
    const [owner = '', name = ''] = key.split('\n');
    addEntry(ctx, owner, name, {});
  }
  // An INSTANCE may hold another, which is listed in its turn.
  for (const { made, owner, isGiven } of ctx.owners.values()) {
    const { type = '', writes: on = [] } = ctx.instances.get(made) ?? {};
    addEntry(ctx, owner, '', { type, ...(!isGiven && { settled: true }) });
    listAll(ctx, owner, on);
  }
  for (const [owner, { name, types, writes, held }] of ctx.ofThis) {
    for (const type of types) addEntry(ctx, owner, '', type);
    for (const one of writes) {
      for (const stored of storedBy(ctx, one)) {
        if (one.name !== ANY || isToldValue(stored)) addEntry(ctx, owner, one.name, stored);
      }
    }
    for (const id of held) addEntry(ctx, owner, name, heldAs(ctx, id));
  }
  return [...ctx.entries.values()];
}
