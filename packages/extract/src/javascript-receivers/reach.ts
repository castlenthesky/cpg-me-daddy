// Which objects of a JavaScript file an expression may be, read through the fields that keep them
// (javascript-receivers.ts, REACH).

import {
  ANY,
  type Held,
  type Id,
  type Origin,
  prototypeKey,
  type Reading,
  staticKey,
} from './reading';

export interface Reach {
  /** Each object `held` may be; OTHER is among them unless the file tells them all. */
  readonly objectsOf: (held: Held) => ReadonlySet<Id>;
  /** Those, and each that an object the file does not tell may keep under the names read from it. */
  readonly reachedBy: (held: Held) => ReadonlySet<Id>;
  /** The objects given to code that no rule here follows. What such an object keeps is not among them. */
  readonly given: ReadonlySet<Id>;
  /** Of those, the ones it has before the function that made them returned. */
  readonly outright: ReadonlySet<Id>;
  /** Whether each function the object `id` has is one the file writes there by name, and no other code has it. */
  readonly isAlone: (id: Id) => boolean;
  /** Those given and all they keep: what code writes on an object the file does not tell may be on each. */
  readonly open: ReadonlySet<Id>;
  /** What the `this` of the class `id` may be. */
  readonly thisOf: (id: Id) => ReadonlySet<Id>;
  /** Whether other code may have the `this` of the class `id`, or a prototype it reads. */
  readonly isThisOpen: (id: Id) => boolean;
}

/** Any object the file does not tell. */
export const OTHER = '';
/** The `this` of a function that is no member of a class: it may be any object. */
export const ANY_THIS = 'this';
/** The key of the name `module`, which no code of the file declares. */
const MODULE = '\nmodule';

type Slots = Map<string, Set<Id>>;

/** Adds `ids` to the set `slots` has under `name`; whether one is new there. */
function addTo(slots: Slots, name: string, ids: Iterable<Id>): boolean {
  const slot = slots.get(name) ?? new Set();
  const { size } = slot;
  for (const id of ids) slot.add(id);
  slots.set(name, slot);
  return slot.size !== size;
}

/** Whether two names of a property may be one: `#x` may be `#x` with the class that declares it. */
const isSame = (a: string, b: string): boolean =>
  a === b || (a.startsWith('#') && (a.startsWith(`${b} `) || b.startsWith(`${a} `)));

/** Whether an object of the class `of` may be the `this` of the class `cls`: its own, or one it extends. */
function mayBeOf(
  bases: Reading['bases'],
  of: string,
  cls: string,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (of === cls) return true;
  const { base } = bases.get(of) ?? {};
  if (base === undefined || seen.has(of)) return false;
  const named = [...bases].filter(([, { name }]) => name === base);
  // `extends mix(K)`, or a variable that holds K.
  return (
    named.length === 0 || named.some(([fqn]) => mayBeOf(bases, fqn, cls, new Set(seen).add(of)))
  );
}

export function reachOf(ctx: Reading): Reach {
  const variables: Slots = new Map();
  /** What each object keeps under each name, and what any does. */
  const fields = new Map<Id, Slots>();
  const anywhere: Slots = new Map();
  const given = new Set<Id>([OTHER]);
  const outright = new Set<Id>([OTHER]);
  /** Those given, what they keep, and so on: other code may write on each. */
  const open = new Set<Id>([OTHER]);
  /** The classes whose own code gives their `this` away. */
  const escaped = new Set<Id>();
  /** The classes with a base the file does not declare; `''` is that of a `new` of one. */
  const untold = new Set<Id>(['']);
  /** What the `this` of each class may be. */
  const kinds = new Map<Id, readonly Id[]>();
  const statics = new Map<Id, string>();
  for (const cls of ctx.bases.keys()) {
    if (mayBeOf(ctx.bases, cls, OTHER)) untold.add(cls);
    const own = [...ctx.news].filter(([, of]) => mayBeOf(ctx.bases, of, cls));
    kinds.set(cls, [cls, ...own.map(([start]) => start)]);
    statics.set(staticKey(cls), cls);
  }
  /** Every store of the file is read: a name with none is not told. */
  let isRead = false;

  /** Adds to `out` what `slots` has under `name`, by any name that may be the same with `isWide`; whether there is any. */
  const read = (out: Set<Id>, slots: Slots | undefined, name: string, isWide: boolean): boolean => {
    let isFound = false;
    const add = (ids: Iterable<Id> = []): void => {
      for (const id of ids) {
        out.add(id);
        isFound = true;
      }
    };
    const isAll = isWide && name === ANY;
    if (isAll || name.startsWith('#')) {
      for (const [slot, ids] of slots ?? []) if (isAll || isSame(slot, name)) add(ids);
      return isFound;
    }
    add(slots?.get(name));
    if (isWide) add(slots?.get(ANY));
    return isFound;
  };
  /** Whether `slots` has something under `name`, or under a name the file does not tell. */
  const isKept = (slots: Slots | undefined, name: string): boolean =>
    slots !== undefined &&
    (name === ANY || name.startsWith('#')
      ? [...slots].some(([slot, ids]) => ids.size > 0 && (name === ANY || isSame(slot, name)))
      : [name, ANY].some((one) => (slots.get(one)?.size ?? 0) > 0));
  /** Whether other code may make an object of the class `cls`, or of one that extends it. */
  const isMadeElsewhere = (cls: string): boolean =>
    [...ctx.symbols].some(
      ([key, of]) =>
        mayBeOf(ctx.bases, of, cls) &&
        (open.has(key) || [...anywhere.values()].some((ids) => ids.has(key))),
    );
  /** Whether no code gives an object of the class `cls` a property `name`: it is undefined there. */
  const isLacking = (cls: string, name: string): boolean => {
    const { base, members } = ctx.bases.get(cls) ?? {};
    const isDeclared = members === undefined || members.has(name) || members.has(ANY);
    const isPatched = [OTHER, prototypeKey(cls)].some((id) => isKept(fields.get(id), name));
    return base === undefined && !isDeclared && !isPatched && !isMadeElsewhere(cls);
  };
  /** Adds to `out` what the object `id` may keep under `name`. */
  const readObject = (out: Set<Id>, id: Id, name: string): void => {
    const cls = statics.get(id);
    if (cls !== undefined && name === 'prototype') out.add(prototypeKey(cls));
    if (id === OTHER || id === ANY_THIS) out.add(OTHER);
    else readFields(out, id, name);
  };
  const readFields = (out: Set<Id>, id: Id, name: string): void => {
    const isStored = read(out, fields.get(id), name, true);
    if (!isRead) return;
    // An accessor, a prototype, a base in another file, or a `this` that may be it, may tell it too.
    const cls = String(ctx.news.get(Number(id)) ?? id);
    const isTold = !open.has(id) && (isStored ? !untold.has(cls) : isLacking(cls, name));
    // What the constructor of a class that stays in the file is given is told under each `new`.
    const isTheirs = name.startsWith('(') && kinds.has(id) && !isMadeElsewhere(String(id));
    if (isKept(fields.get(ANY_THIS), name)) out.add(OTHER);
    if (isTold || isTheirs) return;
    // What a global has before the file gives the name another object is its own, as the global is.
    out.add(String(id).startsWith('\n') && !open.has(id) ? id : OTHER);
  };
  const thisOf = (id: Id): ReadonlySet<Id> => {
    if (kinds.has(id)) {
      const own = [...ctx.bases.keys()].filter((of) => mayBeOf(ctx.bases, of, String(id)));
      return new Set([...(kinds.get(id) ?? []), ...own, ...own.map(prototypeKey)]);
    }
    const cls = statics.get(id);
    if (cls !== undefined) {
      return new Set([...statics].flatMap(([key, of]) => (mayBeOf(ctx.bases, of, cls) ? key : [])));
    }
    return new Set();
  };
  const baseOf = (origin: Origin, names: Slots): Iterable<Id> => {
    const { key, made, is, type, isThis, isModule } = origin;
    // What the file gives `module.exports`, or the object it is before.
    if (isModule === true) return fields.get(MODULE)?.get('exports') ?? [OTHER];
    if (key !== undefined) return names.get(key) ?? [];
    if (made !== undefined) return [made];
    if (is !== undefined) return kinds.get(is) ?? [is];
    if (type?.endsWith('.') === true) return [type];
    return [isThis === true ? ANY_THIS : OTHER];
  };
  /** `name` read from `origin` itself: with its class, where that one declares `#x`. */
  const slotOf = ({ is = '', path }: Origin, name: string): string =>
    path.length === 0 && name.startsWith('#') && ctx.bases.get(is)?.members.has(name) === true
      ? `${name} ${is}`
      : name;
  const follow = (
    held: Held,
    names: Slots,
    next: (out: Set<Id>, on: ReadonlySet<Id>, name: string) => void,
  ): ReadonlySet<Id> => {
    const all = new Set<Id>();
    for (const origin of held) {
      let on = new Set<Id>(baseOf(origin, names));
      for (const [i, name] of origin.path.entries()) {
        const out = new Set<Id>();
        next(out, on, i === 0 ? slotOf({ ...origin, path: [] }, name) : name);
        on = out;
      }
      for (const id of on) all.add(id);
    }
    return all;
  };
  const objectsOf = (held: Held): ReadonlySet<Id> =>
    follow(held, variables, (out, on, name) => {
      for (const id of on) readObject(out, id, name);
    });
  /** What the objects in `open` keep under each name, once every store is read. */
  const ofOpen: Slots = new Map();
  /** The same, for a variable that is given what `reachedBy` tells. */
  const reached: Slots = new Map();
  /** An object the file does not tell keeps, under a name, what any object other code has does. */
  const reachedBy = (held: Held): ReadonlySet<Id> =>
    follow(held, reached, (out, on, name) => {
      for (const id of on) readObject(out, id, name);
      read(out, fields.get(ANY_THIS), name, false);
      if (on.has(ANY_THIS)) read(out, anywhere, name, false);
      if (on.has(OTHER)) read(out, ofOpen, name, false);
    });

  const keep = (id: Id, name: string, ids: ReadonlySet<Id>): boolean => {
    const own = fields.get(id) ?? new Map<string, Set<Id>>();
    fields.set(id, own);
    addTo(anywhere, name, ids);
    return addTo(own, name, ids);
  };
  const copied = new Set<Id>();
  const copy = (id: Id, from: ReadonlySet<Id>): boolean => {
    let isNew = false;
    copied.add(id);
    for (const source of from) {
      if (open.has(source)) isNew = keep(id, ANY, new Set([OTHER])) || isNew;
      for (const [name, ids] of fields.get(source) ?? []) {
        // What some object the file does not tell keeps under a name it does not tell: OTHER, as when it is read.
        if (source !== OTHER || name !== ANY) isNew = keep(id, name, ids) || isNew;
      }
    }
    return isNew;
  };
  /** Notes that other code has the objects `ids`; `by` the function that returns them. */
  const give = (ids: Iterable<Id> = [], by?: number): void => {
    for (const id of ids) {
      given.add(id);
      open.add(id);
      if (by === undefined || ctx.madeIn.get(id) !== by) outright.add(id);
    }
  };
  const step = (): boolean => {
    let isNew = false;
    for (const [key, held] of ctx.writes) isNew = addTo(variables, key, objectsOf(held)) || isNew;
    for (const { object, name, held, isCopy } of ctx.stores) {
      const from = objectsOf(held);
      for (const origin of object) {
        for (const id of objectsOf([origin])) {
          isNew =
            (isCopy === true ? copy(id, from) : keep(id, slotOf(origin, name), from)) || isNew;
        }
      }
    }
    for (const { held, by } of ctx.given) {
      for (const ids of held.map((origin) => [...objectsOf([origin])])) {
        // Where a class's code gives its own `this` away is not followed to each `new` (loop 13 decision 576).
        const ofThis = new Set(ids.flatMap((id) => kinds.get(id) ?? []));
        for (const id of ids) if (kinds.has(id)) escaped.add(id);
        give(
          ids.filter((id) => !ofThis.has(id)),
          by,
        );
      }
    }
    for (const { held, isAll } of ctx.iterated) {
      for (const id of objectsOf(held)) {
        // What is stored on an object the file does not tell, under a name it does not tell, is not followed.
        if (id === OTHER || id === ANY_THIS) continue;
        const own = fields.get(id);
        give(
          isAll === true ? [...(own?.values() ?? [])].flatMap((ids) => [...ids]) : own?.get(ANY),
        );
      }
    }
    // Code that has an object has what it keeps: a Set visits what is added on the way.
    for (const id of open) {
      for (const ids of fields.get(id)?.values() ?? []) for (const one of ids) open.add(one);
    }
    return isNew;
  };
  while (step());
  isRead = true;
  while (step());
  for (const id of open) for (const [name, ids] of fields.get(id) ?? []) addTo(ofOpen, name, ids);
  const stepReached = (): boolean => {
    let isNew = false;
    for (const [key, held] of ctx.writes) isNew = addTo(reached, key, reachedBy(held)) || isNew;
    return isNew;
  };
  while (stepReached());
  const isAlone = (id: Id): boolean =>
    !open.has(id) &&
    !copied.has(id) &&
    ![...(fields.get(id)?.values() ?? [])].some((ids) => ids.has(OTHER));
  const fromOwn = [...escaped].map(String);
  const ofEscaped = new Set(
    [...ctx.bases.keys()].filter((cls) =>
      fromOwn.some((of) => mayBeOf(ctx.bases, cls, of) || mayBeOf(ctx.bases, of, cls)),
    ),
  );
  const isEscaped = (id: Id): boolean => ofEscaped.has(String(ctx.news.get(Number(id)) ?? id));
  const isThisOpen = (id: Id): boolean =>
    [...thisOf(id)].some((one) => open.has(one)) || (kinds.has(id) && isEscaped(id));
  return {
    objectsOf,
    reachedBy,
    given,
    outright,
    isAlone,
    open,
    thisOf,
    isThisOpen,
  };
}
