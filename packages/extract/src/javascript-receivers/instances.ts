// The objects a JavaScript file makes with `new`, once its writes are read (javascript-receivers.ts, INSTANCES).

import type { SyntaxNode, TypeMember } from '../contract';
import { isNotCallable, propertyOf } from '../class-this';
import type { Told } from '../object-shapes';
import {
  ANY,
  type Held,
  isWhole,
  type Origin,
  type OutsideWrite,
  type Reading,
  selfOf,
  UNKNOWN,
} from './reading';

/** The writes on the object of one `new X()`. */
interface Instance {
  readonly type: string;
  readonly writes: OutsideWrite[];
  /** Code that no rule here follows holds the object too. */
  isGiven: boolean;
}

/** The file, read: what each write is listed under. */
export interface Settling extends Reading {
  /** The names written on each object no rule below lists them for, by its `objectKey`. */
  readonly written: Map<string, Set<string>>;
  /** The owner of the fields of each class, by what spells the class. */
  readonly typeFqns: ReadonlyMap<string | undefined, string>;
  readonly instances: Map<number, Instance>;
  readonly onFields: (OutsideWrite & { readonly owner: string })[];
  readonly loose: Set<string>;
  /** The fields whose value the file gives away, by owner and name. */
  readonly givenFields: Set<string>;
  /** The owner each INSTANCE some entry or site names is listed under. */
  readonly owners: Map<number, string>;
  readonly taken: Set<string>;
  readonly entries: Map<string, TypeMember>;
}

/** Text that may run other code, or leave the list. */
const RUNS = /\(|`|\b(?:return|throw|break|continue|await|yield|new)\b/;

/** Whether `node` has `name` as a value: not as the object of a property. */
const isValueIn = (node: SyntaxNode, name: string): boolean =>
  /^(?:shorthand_property_)?identifier$/.test(node.type)
    ? node.text === name
    : node.namedChildren.some(
        (child) =>
          (child.type !== 'identifier' ||
            propertyOf(node)?.object.startIndex !== child.startIndex) &&
          isValueIn(child, name),
      );

export const isWritten = (ctx: Settling, key: string, name: string): boolean =>
  ctx.written.get(key)?.has(name) === true || ctx.written.get(key)?.has(ANY) === true;

/**
 * `held` with every variable replaced by what it holds; a variable met again adds nothing. Undefined when
 * a part of it is UNKNOWN, or when the property read next, `next` after the last field, is one the file
 * writes on that object.
 */
export const settle = (
  ctx: Settling,
  held: Held,
  next?: string,
  seen: ReadonlySet<string> = new Set(),
): Held | undefined => {
  if (!isWhole(held)) return undefined;
  return held.reduce<Held | undefined>((all, origin) => {
    const { by, key, path } = origin;
    if (all === undefined || (by !== undefined && ctx.rebound.has(by))) return undefined;
    if (key === undefined) return [...all, origin];
    if (seen.has(key)) return all;
    const name = next === undefined ? undefined : (path[0] ?? next);
    if (name !== undefined && !ctx.objects.has(key) && isWritten(ctx, key, name)) return undefined;
    const inner = settle(ctx, ctx.writes.get(key) ?? UNKNOWN, name, new Set(seen).add(key));
    return inner && [...all, ...inner.map((o) => ({ ...o, path: [...o.path, ...path] }))];
  }, []);
};

/**
 * Each value `held` may be, with the field read from it: an UNKNOWN beside an object, or a write of the
 * field, does not take the object away. With one value here, `held` can be nothing else.
 */
function mayHold(ctx: Settling, held: Held): readonly Origin[] {
  const origins: Origin[] = [];
  const seen = new Set<string>();
  const add = (some: Held, read: readonly string[]): void => {
    for (const origin of some) {
      const { key } = origin;
      const path = [...origin.path, ...read];
      const at = [key, ...path].join('\n');
      // No entry is listed under two fields.
      if (key === undefined || path.length > 1) origins.push({ ...origin, path });
      else if (!seen.has(at)) {
        seen.add(at);
        add(ctx.writes.get(key) ?? UNKNOWN, path);
      }
    }
  };
  add(held, []);
  return origins;
}

/** The owner of the writes on what the one field of `origin` holds. */
function holderOf(ctx: Settling, { type, path: [field = '(', extra] }: Origin): string | undefined {
  if (type === undefined || extra !== undefined || field.startsWith('(')) return undefined;
  return type.endsWith('.') ? type : ctx.typeFqns.get(type);
}

function instanceOf(ctx: Settling, { made, type, path }: Origin): Instance | undefined {
  if (made === undefined || type === undefined || path.length > 0) return undefined;
  const known = ctx.instances.get(made) ?? { type, writes: [], isGiven: false };
  ctx.instances.set(made, known);
  return known;
}

const isDeleted = (ctx: Settling, name: string): boolean =>
  ctx.deleted.has(name) || ctx.deleted.has(ANY);

/** Whether `node` reads `this`, or an ALIAS of it. */
const isSelfIn = (ctx: Settling, node: SyntaxNode): boolean =>
  selfOf(ctx, node) !== undefined ||
  node.type === 'this' ||
  node.namedChildren.some((child) => isSelfIn(ctx, child));

/** Whether every code that has the object has what `write` stores: nothing else ran since its `new`. */
function isSure(
  ctx: Settling,
  { name, node: on, step: to }: OutsideWrite,
  { made }: Origin,
): boolean {
  if (name === ANY || isDeleted(ctx, name)) return false;
  if (on.type === 'new_expression') return true;
  const { node, step: from } = ctx.madeAt.get(made ?? -1) ?? {};
  if (node === undefined || to === undefined || from?.list !== to.list) return false;
  // A constructor given `this` may keep its object in a field of it and call back at once.
  let maker: SyntaxNode | undefined = from.at;
  while (maker !== undefined && (maker.type !== 'new_expression' || maker.startIndex !== made)) {
    maker = maker.namedChildren.find(
      (c) => c.startIndex <= (made ?? -1) && (made ?? -1) < c.endIndex,
    );
  }
  const args = maker?.childForFieldName('arguments')?.namedChildren ?? [];
  if (args.some((child) => isSelfIn(ctx, child))) return false;
  // The statement that makes it may keep it too: `const x = (this.x = new X())`.
  let isOut = /\bthis\b|=.*=/s.test(from.at.text);
  return to.list.namedChildren
    .filter(({ startIndex: i }) => i > from.at.startIndex && i < to.at.startIndex)
    .every((statement) => {
      isOut ||= isValueIn(statement, node.text);
      return !isOut || !RUNS.test(statement.text);
    });
}

/** Whether `one`, in a constructor, is on what the same constructor always stored in `field` before. */
function isAfter(ctx: Settling, one: OutsideWrite, owner: string, field: string): boolean {
  const stored = ctx.fields.get(owner.slice(0, -1))?.get(field) ?? [];
  const start = one.node.startIndex;
  return (
    one.isCertain &&
    !isDeleted(ctx, one.name) &&
    stored.length > 0 &&
    stored.every(({ isCertain, value }) => isCertain && (value?.startIndex ?? 0) < start)
  );
}

/** Whether an INSTANCE, or the field that holds it, lists what is written on `origin`. */
const isListed = (ctx: Settling, origin: Origin): boolean =>
  (instanceOf(ctx, origin) ?? holderOf(ctx, origin)) !== undefined;

/**
 * What the file writes on an object is listed under the INSTANCE, or under the field that holds it. Lists
 * `one` under each that its object may be.
 */
function place(ctx: Settling, one: OutsideWrite): void {
  const { name, node, object, value } = one;
  // Nothing a call runs, nor a name is read from.
  const isIdle =
    value !== undefined && isNotCallable(value) && !/^(?:object|array)$/.test(value.type);
  const origins = mayHold(ctx, object);
  const isOne = origins.length === 1;
  for (const origin of origins) {
    const instance = instanceOf(ctx, origin);
    const owner = holderOf(ctx, origin);
    if (isIdle) continue;
    if (instance !== undefined) {
      instance.writes.push({ ...one, isCertain: isOne && isSure(ctx, one, origin) });
    } else if (owner !== undefined) {
      if (owner.endsWith('.') && ctx.file.placed.has(node.startIndex)) continue;
      const [field = ''] = origin.path;
      const isCertain = isOne && isAfter(ctx, one, owner, field);
      ctx.onFields.push({ ...one, owner, name: `${field}.${name}`, isCertain });
    }
  }
}

function placeWrites(ctx: Settling): void {
  for (const one of ctx.outside) {
    const { name, node, object, key } = one;
    place(ctx, one);
    const held = settle(ctx, object);
    if (held?.every((origin) => isListed(ctx, origin)) === true) continue;
    if (key !== undefined) ctx.written.set(key, (ctx.written.get(key) ?? new Set()).add(name));
    // A function or a literal is no instance.
    const isPlain = held?.every((o) => o.type === undefined && o.path.length === 0) === true;
    const field = propertyOf(node)?.name;
    if (field !== undefined && !isPlain) ctx.loose.add(`${field}.${name}`);
  }
}

// What is written on an object through one variable is there under every other that holds it.
function sameObject(ctx: Settling, key: string, seen = new Set<string>()): ReadonlySet<string> {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const origin of ctx.writes.get(key) ?? []) {
    if (origin.key !== undefined && origin.path.length === 0) sameObject(ctx, origin.key, seen);
  }
  return seen;
}

function shareWritten(ctx: Settling): void {
  for (const [key, names] of [...ctx.written].map(([k, own]) => [k, [...own]] as const)) {
    for (const same of sameObject(ctx, key)) {
      // What each of its objects lists needs no other word.
      const held = settle(ctx, ctx.writes.get(same) ?? UNKNOWN);
      if (held?.every((origin) => isListed(ctx, origin)) === true) continue;
      ctx.written.set(same, new Set([...(ctx.written.get(same) ?? []), ...names]));
    }
  }
}

/** Marks as GIVEN what the file gives away. */
function markGiven(ctx: Settling): void {
  for (const held of ctx.given) {
    for (const origin of mayHold(ctx, held)) {
      const instance = instanceOf(ctx, origin);
      const owner = holderOf(ctx, origin);
      if (instance !== undefined) instance.isGiven = true;
      else if (owner !== undefined) ctx.givenFields.add(`${owner}\n${origin.path[0] ?? ''}()`);
    }
  }
}

/** Marks as GIVEN each object that two fields, properties or arguments keep. */
function markKept(ctx: Settling): void {
  const kept = new Map<number, number>();
  const ofFields = [...ctx.fields.values()].flatMap((byName) =>
    [...byName.values()].map((list) => list.flatMap(({ held }) => mayHold(ctx, held))),
  );
  for (const held of [...ofFields, ...ctx.keeps.map((one) => mayHold(ctx, one))]) {
    const makers = held.flatMap((origin) => (instanceOf(ctx, origin) && origin.made) ?? []);
    for (const made of new Set(makers)) kept.set(made, (kept.get(made) ?? 0) + 1);
  }
  for (const [made, count] of kept) {
    const instance = ctx.instances.get(made);
    if (instance !== undefined && count > 1) instance.isGiven = true;
  }
}

/** What the walk `reading` read, with each write under the object it is on. */
export function settlingOf(reading: Reading): Settling {
  const ctx: Settling = {
    ...reading,
    written: new Map(),
    typeFqns: new Map([...reading.classAt.values()].map(({ fqn, type }) => [type, `${fqn}=`])),
    instances: new Map(),
    onFields: [],
    loose: new Set(),
    givenFields: new Set(),
    owners: new Map(),
    taken: new Set(),
    entries: new Map(),
  };
  placeWrites(ctx);
  shareWritten(ctx);
  markGiven(ctx);
  markKept(ctx);
  return ctx;
}

/** The type of `origin`, or its INSTANCE when the file writes a name it is read by (any, with none asked). */
export function typeOf(ctx: Settling, origin: Origin, next?: string): string | undefined {
  const { made, type } = origin;
  const instance = made === undefined ? undefined : ctx.instances.get(made);
  if (made === undefined || instance === undefined) return type;
  const isRead = instance.writes.some(
    ({ name }) => next === undefined || name === next || name === ANY,
  );
  if (!isRead && !instance.isGiven) return type;
  const known = ctx.owners.get(made);
  if (known !== undefined) return known;
  const { path = [], ...under } = ctx.madeAt.get(made)?.spelled ?? {};
  let owner = '';
  for (let k = 0; owner === '' || ctx.taken.has(owner); k++) {
    const name = `${path[0] ?? 'new'}${k === 0 ? '' : `~${String(k)}`}`;
    owner = `${ctx.file.spell({ ...under, path: [name] })}=`;
  }
  ctx.owners.set(made, owner);
  ctx.taken.add(owner);
  return owner;
}

/** `held` as entries spell it; undefined when a part of it names no class and no object. */
export const toldOf = (ctx: Settling, held: Held | undefined): readonly Told[] | undefined =>
  held?.every(({ type }) => type !== undefined) === true
    ? held.map((origin) => ({
        type: typeOf(ctx, origin) ?? '',
        ...(origin.path.length > 0 && { path: origin.path }),
        ...(origin.open === true && { open: true as const }),
      }))
    : undefined;
