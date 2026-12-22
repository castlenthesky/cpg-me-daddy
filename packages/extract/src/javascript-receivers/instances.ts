// The objects a JavaScript file makes with `new`, once its writes are read (javascript-receivers.ts, INSTANCES).

import type { RefSite, SyntaxNode, TypeMember } from '../contract';
import { isFunctionValue, isNotCallable, propertyOf } from '../class-this';
import type { Spelled, Told } from '../object-shapes';
import { ANY_THIS, BOUND, FUNCTION, mayBeOf, OTHER, type Reach, reachOf } from './reach';
import {
  ANY,
  type Held,
  type Id,
  isUntold,
  isWhole,
  type Origin,
  type OutsideWrite,
  prototypeKey,
  staticKey,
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
  /** It does once the function with this start, which makes the object, returned: not before. */
  returnedBy?: number | undefined;
}

/** What the `this` of a class or a function may be, and what it may hold under one name. */
interface ThisOwner {
  readonly name: string;
  readonly types: readonly Partial<TypeMember>[];
  readonly writes: readonly OutsideWrite[];
  readonly held: readonly Id[];
}

/** The file, read: what each write is listed under. */
export interface Settling extends Reading {
  /** The names written on each object no rule below lists them for, by its `objectKey`. */
  readonly written: Map<string, Set<string>>;
  /** The owner of the fields of each class, by what spells the class. */
  readonly typeFqns: ReadonlyMap<string | undefined, string>;
  readonly instances: Map<number, Instance>;
  readonly onFields: (OutsideWrite & { readonly owner: string; readonly isStatic?: boolean })[];
  /** What is written on each object, OTHER for one the file does not tell. */
  readonly writesOn: Map<Id, OutsideWrite[]>;
  /** The owner of what a call `this.N()` reads, by its site; and all such an owner lists. */
  readonly thisAt: Map<number, string>;
  readonly ofThis: Map<string, ThisOwner>;
  readonly loose: Set<string>;
  /** The fields whose value the file gives away, by owner and name. */
  readonly givenFields: Set<string>;
  /** The owner each INSTANCE some entry or site names is listed under. */
  readonly owners: Map<
    string,
    { readonly made: number; readonly owner: string; readonly isGiven: boolean }
  >;
  readonly taken: Set<string>;
  readonly entries: Map<string, TypeMember>;
  /** Where the file writes on objects that are all told, by the start of what the text has there (`traceOf`). */
  readonly told: Map<number, boolean>;
  readonly reach: Reach;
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

/** Each object `origin` may be, when all are objects this file makes of classes it spells. */
function objectsIn(ctx: Settling, origin: Origin): Held | undefined {
  const makers = [...ctx.reach.objectsOf([origin])].map((id) => ctx.makers.get(id));
  const told = makers.flatMap((maker) =>
    maker === undefined || ctx.rebound.has(maker.by ?? '') ? [] : [maker],
  );
  return told.length === makers.length ? told : undefined;
}

/**
 * `held` with every variable replaced by what it holds, one met again, and a field read beside another value, by
 * each object it may be. Undefined when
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
    if (seen.has(key) || (held.length > 1 && path.length > 0)) {
      // `x = x.f`, or `if (c) x = y.f`: x may be what that field of any object the name before it holds is.
      const more = objectsIn(ctx, origin);
      if (more !== undefined) return [...all, ...more];
      if (seen.has(key)) return undefined;
    }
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

/** The owner of what is written on the OBJECT, function or class `id`, whatever name reaches it; `''` for none. */
const ownerOf = (ctx: Settling, id: string): string | undefined =>
  id.endsWith('.') ? id : (ctx.symbols.get(id) ?? prototypeOf(ctx, id));

/** The SYMBOL of the class whose prototype `id` is. */
const prototypeOf = (ctx: Settling, id: Id): string | undefined =>
  [...ctx.bases.keys()].find((fqn) => prototypeKey(fqn) === id);
/** The class `id` is, where a static member names it. */
const staticOf = (ctx: Settling, id: Id): string | undefined =>
  [...ctx.bases.keys()].find((fqn) => staticKey(fqn) === id);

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

/** Whether a write stores nothing a call runs, nor a name is read from. */
const isIdle = ({ value }: OutsideWrite): boolean =>
  value !== undefined && isNotCallable(value) && !/^(?:object|array)$/.test(value.type);

/**
 * What the file writes on an object is listed under the INSTANCE, or under the field that holds it. Lists
 * `one` under each that its object may be.
 */
function place(ctx: Settling, one: OutsideWrite): void {
  const { name, node, object } = one;
  const origins = mayHold(ctx, object);
  const isOne = origins.length === 1;
  for (const origin of origins) {
    const instance = instanceOf(ctx, origin);
    const owner = holderOf(ctx, origin);
    if (isIdle(one)) continue;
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

/** Lists `one`, which may not happen, under the object `owner`, unless assigned-functions.ts does. */
function listOn(ctx: Settling, one: OutsideWrite, id: string): void {
  const owner = ownerOf(ctx, id);
  const isPlaced = one.name !== ANY && ctx.file.placed.get(one.node.startIndex) === owner;
  // A value the file does not tell, under a name it does not tell, is not read (loop 13, decision 514g).
  const isUnread = one.name === ANY && one.value === undefined;
  if (!owner || isPlaced || isUnread) return;
  const isStatic = prototypeOf(ctx, id) === undefined;
  ctx.onFields.push({ ...one, owner, isStatic, isCertain: false });
}

/**
 * Whether this pass lists what is written on `held` under every object it may be; `isNamed` when each is an
 * OBJECT, an undeclared name, or a literal with no other functions. One copied onto any other object runs with
 * a `this` that no name reads.
 */
function traceOf(ctx: Settling, held: Held): { readonly isNamed: boolean } | undefined {
  const ids = [...ctx.reach.objectsOf(held)];
  const isListedBy = (id: Id): boolean => typeof id === 'number' || ownerOf(ctx, id) !== undefined;
  const isPlain = (id: Id): boolean =>
    typeof id === 'number' ? !ctx.news.has(id) && ctx.reach.isAlone(id) : /^\n|\.$/.test(id);
  return ids.length > 0 && ids.every(isListedBy) ? { isNamed: ids.every(isPlain) } : undefined;
}

/** Whether the file tells what `one` stores. */
const isTold = (ctx: Settling, { value, held }: OutsideWrite): boolean =>
  value !== undefined &&
  (isFunctionValue(value) ||
    /^(?:pair|method_definition)$/.test(value.type) ||
    ctx.file.storedAt.has(value.startIndex) ||
    settle(ctx, held)?.every(({ type }) => type !== undefined) === true);

const noteOn = (ctx: Settling, id: Id, one: OutsideWrite): void => {
  const on = ctx.writesOn.get(id) ?? [];
  ctx.writesOn.set(id, on);
  on.push(one);
};

/** Lists `one`, which may not happen, under each other object it reaches, through the fields that keep it too. */
function placeThrough(ctx: Settling, one: OutsideWrite): void {
  const direct = new Set(
    mayHold(ctx, one.object).flatMap(({ made, path }) => (path.length === 0 && made) || []),
  );
  const reached = ctx.reach.reachedBy(one.object);
  // An object the file does not tell may be any that other code has; what it does not tell of both is not read.
  const isOther =
    (reached.has(OTHER) || (reached.has(ANY_THIS) && !ctx.file.placed.has(one.node.startIndex))) &&
    isUntold(ctx, one.object) &&
    one.name !== ANY &&
    isTold(ctx, one);
  if (isOther) noteOn(ctx, OTHER, one);
  const others = isOther ? [...ctx.reach.open].filter((id) => typeof id === 'string') : [];
  for (const id of new Set([...reached, ...others])) {
    if (id !== OTHER) noteOn(ctx, id, one);
    if (typeof id === 'string') {
      // assigned-functions.ts has the name of every OBJECT, where one of them is not told.
      const isUnlisted = id.endsWith('.') && one.name !== ANY && !ctx.told.has(one.node.startIndex);
      if (!isUnlisted) listOn(ctx, one, id);
      continue;
    }
    const maker = direct.has(id) ? undefined : ctx.makers.get(id);
    if (maker !== undefined) instanceOf(ctx, maker)?.writes.push({ ...one, isCertain: false });
  }
}

function placeWrites(ctx: Settling): void {
  for (const one of ctx.outside) {
    const { name, node, object, key } = one;
    const trace = traceOf(ctx, object);
    if (trace !== undefined) ctx.told.set(node.startIndex, trace.isNamed);
    place(ctx, one);
    if (!isIdle(one)) placeThrough(ctx, one);
    const held = settle(ctx, object);
    if (held?.every((origin) => isListed(ctx, origin)) === true) continue;
    if (key !== undefined) ctx.written.set(key, (ctx.written.get(key) ?? new Set()).add(name));
    // A function or a literal is no instance.
    const isPlain = held?.every((o) => o.type === undefined && o.path.length === 0) === true;
    const field = propertyOf(node)?.name;
    if (field !== undefined && !isPlain) ctx.loose.add(`${field}.${name}`);
    // Through a variable given a field of what the file does not tell.
    for (const { isUnknown, path } of mayHold(ctx, object)) {
      const [read = ANY, more] = path;
      if (isUnknown === true && more === undefined && read !== ANY)
        ctx.loose.add(`${read}.${name}`);
    }
  }
}

/** A name written through a field is not certain where the file writes it on the same object another way. */
function weigh(ctx: Settling): void {
  for (const [i, one] of ctx.onFields.entries()) {
    const isOther = ({ node, name }: OutsideWrite): boolean =>
      node !== one.node && (name === ANY || one.name.endsWith(`.${name}`));
    const isShared = (id: Id): boolean =>
      typeof id === 'number' && ctx.instances.get(id)?.writes.some(isOther) === true;
    if (one.isCertain && [...ctx.reach.reachedBy(one.object)].some(isShared)) {
      ctx.onFields[i] = { ...one, isCertain: false };
    }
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
  for (const { held } of ctx.given) {
    for (const origin of mayHold(ctx, held)) {
      const owner = holderOf(ctx, origin);
      if (owner !== undefined) ctx.givenFields.add(`${owner}\n${origin.path[0] ?? ''}()`);
    }
  }
  const { given, outright } = ctx.reach;
  for (const id of given) {
    // A `new` with no name of its own is read through what it was given to alone.
    if (typeof id !== 'number' || !ctx.madeAt.has(id)) continue;
    const maker = ctx.makers.get(id);
    const instance = maker && instanceOf(ctx, maker);
    if (instance === undefined) continue;
    if (outright.has(id)) instance.isGiven = true;
    else instance.returnedBy = ctx.madeIn.get(id);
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

/** The owner `path` spells, `~1` and so on after one taken. */
function takeOwner(ctx: Settling, name: string, under: Partial<Spelled> = {}): string {
  let owner = '';
  for (let k = 0; owner === '' || ctx.taken.has(owner); k++) {
    owner = `${ctx.file.spell({ ...under, path: [k === 0 ? name : `${name}~${String(k)}`] })}=`;
  }
  ctx.taken.add(owner);
  return owner;
}

/**
 * Gives each call `this.N()` an owner where the object may be another than its class or OBJECT tells, or have
 * another N: written there through another name, or where a function runs that was taken off its object.
 */
function placeThis(ctx: Settling, refSites: readonly RefSite[]): void {
  const known = new Map<string, string>();
  for (const { name, of, index } of ctx.thisCalls) {
    const isClass = typeof of === 'string';
    const own = refSites[index]?.receiverObject;
    if (name.startsWith('#')) continue;
    // What another call copies is not followed here.
    if (!isClass && ctx.file.isMixed) continue;
    const list = isClass ? ofClass(ctx, of, name) : ofFunction(ctx, own ?? '', of, name);
    if (list === undefined) continue;
    const key = JSON.stringify([of, name]);
    const owner = known.get(key) ?? takeOwner(ctx, 'this');
    known.set(key, owner);
    ctx.ofThis.set(owner, list);
    ctx.thisAt.set(index, owner);
  }
}

/** Whether a write may put a told value under `name`: a computed one of any other is not read (decision 514g). */
const isNamed = (name: string) => (one: OutsideWrite) =>
  one.name === name || (one.name === ANY && one.value !== undefined);

function ofClass(ctx: Settling, of: string, name: string): ThisOwner | undefined {
  const ids = [...ctx.reach.thisOf(of)];
  const on = ctx.reach.isThisOpen(of) ? [...ids, OTHER] : ids;
  const writes = [...new Set(on.flatMap((id) => ctx.writesOn.get(id) ?? []))].filter(isNamed(name));
  const type = ctx.symbols.get(of) ?? of;
  const own = { type, open: true, settled: true, static: type !== of } as const;
  return writes.length === 0 ? undefined : { name, types: [own], writes, held: [] };
}

const isAnyObject = (id: Id): boolean => id === OTHER || id === ANY_THIS;

function ofFunction(ctx: Settling, own: string, of: Id, name: string): ThisOwner | undefined {
  const { inherited, isBlurred, isLent, isLoose, isOwn, isPatched, storedOn, thisOf, thisToo } =
    ctx.reach;
  // A call throws on an object that no code gives the name.
  const mayHave = (id: Id): boolean => {
    const cls = staticOf(ctx, id);
    const type = cls ?? ctx.news.get(Number(id)) ?? prototypeOf(ctx, id);
    if (storedOn(id, name).size > 0) return true;
    if (!type) return false;
    const key = cls === undefined ? prototypeKey : staticKey;
    const isGiven = [...ctx.bases].some(
      ([base, { instance, statics }]) =>
        mayBeOf(ctx.bases, type, base) &&
        ((cls === undefined ? instance : statics).has(name) || storedOn(key(base), name).size > 0),
    );
    return isGiven || mayBeOf(ctx.bases, type, OTHER);
  };
  const isMade = (id: Id): boolean => !isAnyObject(id) && id !== own;
  // One that keeps a value the file does not tell, which may be this function, counts where it has the name.
  const ran = [...thisOf(of), ...[...thisToo(of)].filter((id) => isMade(id) && mayHave(id))];
  const found = [...ran, ...ran.flatMap((id) => [...inherited(id)].filter(isMade))];
  const others = [...new Set(found)].filter((id) => isAnyObject(id) || (isMade(id) && mayHave(id)));
  if (others.length === 0) return undefined;
  const types: Partial<TypeMember>[] = [{ type: own }];
  // `{ go, ...p }`: p may have given it another N. So may an object that inherits from it, not told
  // which, a class the file does not declare, or code that has one with no N and writes there.
  const isUnread = (id: Id): boolean =>
    isBlurred(id, name, of) ||
    isLent(id) ||
    ctx.news.get(Number(id)) === '' ||
    (isMade(id) && !mayHave(id) && isPatched(id, name));
  const held: Id[] = isLoose(of) || ran.some(isUnread) ? [OTHER] : [];
  // A function under a computed name may be its N.
  const isFunction = (id: Id): boolean =>
    id === FUNCTION ||
    id === BOUND ||
    ctx.functions.has(Number(id)) ||
    ctx.symbols.get(String(id))?.endsWith('().') === true;
  for (const id of ran) held.push(...[...storedOn(id, ANY)].filter(isFunction));
  for (const id of others) {
    const maker = ctx.makers.get(id);
    const ofPrototype = prototypeOf(ctx, id);
    const cls = staticOf(ctx, id);
    if (ofPrototype !== undefined) types.push({ type: ofPrototype });
    else if (cls !== undefined) types.push({ type: cls, open: true, settled: true, static: true });
    else if (isAnyObject(id)) held.push(OTHER);
    else if (String(id).endsWith('.') && isOwn(id, name)) types.push({ type: String(id) });
    else if (ctx.news.has(Number(id)))
      types.push(maker === undefined ? {} : { type: typeOf(ctx, maker, name) ?? '' });
    else held.push(...storedOn(id, name));
  }
  return { name, types, writes: [], held };
}

/** What the walk `reading` read, with each write under the object it is on. */
export function settlingOf(reading: Reading, refSites: readonly RefSite[]): Settling {
  const ctx: Settling = {
    ...reading,
    written: new Map(),
    typeFqns: new Map([...reading.classAt.values()].map(({ fqn, type }) => [type, `${fqn}=`])),
    instances: new Map(),
    onFields: [],
    writesOn: new Map(),
    thisAt: new Map(),
    ofThis: new Map(),
    loose: new Set(),
    givenFields: new Set(),
    owners: new Map(),
    taken: new Set(),
    entries: new Map(),
    told: new Map(),
    reach: reachOf(reading),
  };
  placeWrites(ctx);
  weigh(ctx);
  shareWritten(ctx);
  markGiven(ctx);
  markKept(ctx);
  placeThis(ctx, refSites);
  return ctx;
}

/**
 * The type of `origin`, or its INSTANCE when the file writes a name it is read by (any, with none asked). It is
 * read in the function with the start `by`, through variables of that function alone.
 */
export function typeOf(
  ctx: Settling,
  origin: Origin,
  next?: string,
  by?: number,
): string | undefined {
  const { made, type } = origin;
  const instance = made === undefined ? undefined : ctx.instances.get(made);
  if (made === undefined || instance === undefined) return type;
  const { returnedBy } = instance;
  const isGiven = instance.isGiven || (returnedBy !== undefined && returnedBy !== by);
  const isRead = instance.writes.some(
    ({ name }) => next === undefined || name === next || name === ANY,
  );
  if (!isRead && !isGiven) return type;
  const key = `${String(made)} ${String(isGiven)}`;
  const known = ctx.owners.get(key);
  if (known !== undefined) return known.owner;
  const { path = [], ...under } = ctx.madeAt.get(made)?.spelled ?? {};
  const owner = takeOwner(ctx, path[0] ?? 'new', under);
  ctx.owners.set(key, { made, owner, isGiven });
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
