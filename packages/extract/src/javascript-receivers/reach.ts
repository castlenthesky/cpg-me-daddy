// Which objects of a JavaScript file an expression may be, read through the fields that keep them
// (javascript-receivers.ts, REACH).

import {
  ANY,
  type Held,
  type Id,
  isUntold,
  type Origin,
  prototypeKey,
  type Reading,
  staticKey,
} from './reading';
import { Members, Memory, Slots } from './remembered';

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
  /** What the `this` of the class or function `id` may be. */
  readonly thisOf: (id: Id) => ReadonlySet<Id>;
  /** What else the `this` of the function `id` may be, where a value the file does not tell is that function. */
  readonly thisToo: (id: Id) => ReadonlySet<Id>;
  /** Whether the object `id` has what it has under `name` from no prototype alone. */
  readonly isOwn: (id: Id, name: string) => boolean;
  /** Whether an object the file does not tell inherits from the object `id`. */
  readonly isLent: (id: Id) => boolean;
  /** Whether the function `id` is stored on an object the file does not tell. */
  readonly isLoose: (id: Id) => boolean;
  /** Whether the file writes `name` on an object it does not tell, which may be `id`, one that other code has. */
  readonly isPatched: (id: Id, name: string) => boolean;
  /** The objects that the object `id` inherits from. */
  readonly inherited: (id: Id) => ReadonlySet<Id>;
  /** Whether other code may have the `this` of the class `id`, or a prototype it reads. */
  readonly isThisOpen: (id: Id) => boolean;
  /** What the file stores under `name` of the object `id`: with it, what it tells of a name it does not tell. */
  readonly storedOn: (id: Id, name: string) => ReadonlySet<Id>;
  /**
   * Whether the object `id`, which the function `of` runs with, may have, in place of what the file tells under
   * `name`, what it does not tell.
   */
  readonly isBlurred: (id: Id, name: string, of: Id) => boolean;
}

/** Any object the file does not tell. */
export const OTHER = '';
/** The `this` of a function that is no member of a class: it may be any object. */
export const ANY_THIS = 'this';
/** What `bind` gives: no name reaches the function in it. */
export const BOUND = 'bound';
/** The key of the name `module`, which no code of the file declares. */
const MODULE = '\nmodule';
/** A function no call `this.N()` asks for. */
export const FUNCTION = 'function';

/** Adds `ids` to the set `sets` has under `name`. */
function addTo<K>(sets: Map<K, Set<Id>>, name: K, ids: Iterable<Id>): void {
  const own = sets.get(name) ?? new Set();
  for (const id of ids) own.add(id);
  sets.set(name, own);
}

/** Whether `held` is read under a name the file does not tell. */
const isAny = (held: Held): boolean => held.some(({ path }) => path.includes(ANY));

/** Whether two names of a property may be one: `#x` may be `#x` with the class that declares it. */
const isSame = (a: string, b: string): boolean =>
  a === b || (a.startsWith('#') && (a.startsWith(`${b} `) || b.startsWith(`${a} `)));

/** Adds to `out` what `slots` has under `name`, by any name that may be the same with `isWide`; whether there is any. */
const read = (out: Set<Id>, slots: Slots, name: string, isWide: boolean): boolean => {
  let isFound = false;
  const add = (ids: Iterable<Id> = []): void => {
    for (const id of ids) {
      out.add(id);
      isFound = true;
    }
  };
  const isAll = isWide && name === ANY;
  if (isAll || name.startsWith('#')) {
    for (const [slot, ids] of slots.all()) if (isAll || isSame(slot, name)) add(ids);
    return isFound;
  }
  add(slots.get(name));
  if (isWide) add(slots.get(ANY));
  return isFound;
};

/** Whether `slots` has something under `name`, or under a name the file does not tell. */
const isKept = (slots: Slots, name: string): boolean =>
  name === ANY || name.startsWith('#')
    ? slots.all().some(([slot, ids]) => ids.size > 0 && (name === ANY || isSame(slot, name)))
    : [name, ANY].some((one) => (slots.get(one)?.size ?? 0) > 0);

/** Whether an object of the class `of` may be the `this` of the class `cls`: its own, or one it extends. */
export function mayBeOf(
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

/** The functions whose `this` some call `this.N()` asks for, and those that may be such an N. */
function askedFor(ctx: Reading): ReadonlySet<Id> {
  const calls = ctx.thisCalls.filter(({ of }) => typeof of === 'number');
  const names = new Set(calls.map(({ name }) => name));
  const asked = new Set<Id>(calls.map(({ of }) => of));
  const storedAs = (): readonly Held[] =>
    ctx.stores.filter(({ name }) => names.has(name)).map(({ held }) => held);
  // `{ go: p.a }`: what p has under a is one of them.
  for (let size = 0; size !== names.size;) {
    size = names.size;
    for (const { path } of [...ctx.writes.values(), ...storedAs()].flat()) {
      const last = path.at(-1);
      if (last !== undefined) names.add(last);
    }
  }
  const stored = storedAs();
  for (const { made } of [...ctx.writes.values(), ...stored].flat()) {
    if (made !== undefined && ctx.functions.has(made)) asked.add(made);
  }
  // `set(k, v) { this[k] = v; }` and `set(v) { this.go = v; }` write on the object that has it.
  const values = ctx.stores
    .filter(({ name }) => name === ANY || names.has(name))
    .map(({ object }) => object);
  // `me() { return this; }` gives it to a call `this.N()`.
  if (asked.size > 0) {
    values.push(
      ...ctx.writes.values(),
      ...[...ctx.stores, ...ctx.given, ...ctx.runs].map(({ held }) => held),
    );
  }
  // A field of `this` alone gives no call its object, and following it costs time.
  for (const { home, path } of values.flat()) {
    if (home !== undefined && path.length === 0) asked.add(home);
  }
  for (const [start, name] of ctx.nameOf) if (asked.has(start)) asked.add(name);
  return asked;
}

export function reachOf(ctx: Reading): Reach {
  /**
   * Keeps what the passes work out. Whatever a pass changes and a later one works from is a Slots or a Members of
   * it, or is `isRead`: in a plain Map or Set, the change would not be seen.
   */
  const memory = new Memory();
  const variables = new Slots(memory);
  /** What each object keeps under each name, and what any does. */
  const fields = new Map<Id, Slots>();
  const fieldsOf = (id: Id): Slots => {
    const own = fields.get(id) ?? new Slots(memory);
    fields.set(id, own);
    return own;
  };
  /** What `id` keeps under each name. */
  const allOf = (id: Id): readonly ReadonlySet<Id>[] =>
    fieldsOf(id)
      .all()
      .map(([, ids]) => ids);
  const anywhere = new Slots(memory);
  /** The objects each name is written on; and those given a prototype. */
  const writtenOn = new Map<string, Set<Id>>();
  const heirs = new Set<Id>();
  const given = new Set<Id>([OTHER]);
  const outright = new Set<Id>([OTHER]);
  /** Those given, what they keep, and so on: other code may write on each. */
  const open = new Members(memory).add(OTHER);
  /** The classes whose own code gives their `this` away. */
  const escaped = new Set<Id>();
  /** The classes with a base the file does not declare; `''` is that of a `new` of one. */
  const untold = new Set<Id>(['']);
  /** What the `this` of each class may be. */
  const kinds = new Map<Id, readonly Id[]>();
  const statics = new Map<Id, string>();
  /** By a class, or its prototype: the instances and prototypes that have what it keeps; by its key, the classes. */
  const heirsOf = new Map<Id, readonly Id[]>();
  for (const cls of ctx.bases.keys()) {
    if (mayBeOf(ctx.bases, cls, OTHER)) untold.add(cls);
    const own = [...ctx.news].filter(([, of]) => mayBeOf(ctx.bases, of, cls));
    kinds.set(cls, [cls, ...own.map(([start]) => start)]);
    statics.set(staticKey(cls), cls);
    const below = [...ctx.bases.keys()].filter((of) => mayBeOf(ctx.bases, of, cls));
    const theirs = [...own.map(([start]) => start), ...below.map(prototypeKey)];
    for (const id of [cls, prototypeKey(cls)]) heirsOf.set(id, theirs);
    heirsOf.set(staticKey(cls), below.map(staticKey));
  }
  /** What each function has run with as `this`: each object that keeps it, and what it is called on. */
  const ranOn = new Slots<Id>(memory);
  const ranToo = new Map<Id, Set<Id>>();
  /** What each is called on. */
  const calledOn = new Map<Id, Set<Id>>();
  /** The objects made with each as their prototype, and the prototypes of each. */
  const madeOf = new Slots<Id>(memory);
  const prototypes = new Map<Id, Set<Id>>();
  /** `ids`, and all that inherits from one of them. */
  const withHeirs = (ids: Iterable<Id>): Set<Id> => {
    const all = new Set(ids);
    // A Set visits what is added on the way.
    for (const id of all) {
      for (const one of [...(heirsOf.get(id) ?? []), ...(madeOf.get(id) ?? [])]) all.add(one);
    }
    return all;
  };
  /** The prototypes of some object the file does not tell. */
  const lent = new Set<Id>();
  const inherited = (id: Id): ReadonlySet<Id> => {
    const all = new Set(prototypes.get(id));
    for (const one of all) for (const more of prototypes.get(one) ?? []) all.add(more);
    return all;
  };
  const runsOf = (from: Pick<Slots<Id>, 'get'>, id: Id): ReadonlySet<Id> => {
    const name = ctx.nameOf.get(Number(id));
    const all = [...(from.get(id) ?? []), ...((name && from.get(name)) || [])];
    return withHeirs(all.filter((one) => !ctx.descriptors.has(one)));
  };
  const functions = askedFor(ctx);
  /** Every store of the file is read: a name with none is not told. */
  let isRead = false;

  /** The class `cls`, if it is one, and those it extends. */
  const above = new Map<string, readonly string[]>();
  const basesOf = (cls: string): readonly string[] => {
    const known =
      above.get(cls) ?? [...ctx.bases.keys()].filter((of) => mayBeOf(ctx.bases, cls, of));
    above.set(cls, known);
    return known;
  };
  /** Whether other code may make an object of the class `cls`, or of one that extends it. */
  const isMadeElsewhere = (cls: string): boolean =>
    [...ctx.symbols].some(
      ([key, of]) =>
        mayBeOf(ctx.bases, of, cls) &&
        (open.has(key) || anywhere.all().some(([, ids]) => ids.has(key))),
    );
  /** Whether no code gives an object of the class `cls` a property `name`: it is undefined there. */
  const isLacking = (cls: string, name: string): boolean => {
    const { base, members } = ctx.bases.get(cls) ?? {};
    const isDeclared = members === undefined || members.has(name) || members.has(ANY);
    const isPatched = isKept(fieldsOf(OTHER), name);
    return base === undefined && !isDeclared && !isPatched && !isMadeElsewhere(cls);
  };
  /** Adds to `out` what the object `id` may keep under `name`. */
  const readObject = (out: Set<Id>, id: Id, name: string): void => {
    const cls = statics.get(id);
    // No code gives a class another prototype (ECMA-262 15.7.14).
    if (cls !== undefined && name === 'prototype') out.add(prototypeKey(cls));
    else if (id === OTHER || id === ANY_THIS) out.add(OTHER);
    else readFields(out, id, name);
  };
  const readFields = (out: Set<Id>, id: Id, name: string): void => {
    const cls = String(ctx.news.get(Number(id)) ?? id);
    const isStored = read(out, fieldsOf(id), name, true);
    for (const of of basesOf(cls)) read(out, fieldsOf(prototypeKey(of)), name, true);
    if (!isRead) return;
    // An accessor, a prototype, a base in another file, or a `this` that may be it, may tell it too.
    const isTold = !open.has(id) && (isStored ? !untold.has(cls) : isLacking(cls, name));
    // What the constructor of a class that stays in the file is given is told under each `new`.
    const isTheirs = name.startsWith('(') && kinds.has(id) && !isMadeElsewhere(String(id));
    if (isKept(fieldsOf(ANY_THIS), name)) out.add(OTHER);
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
      return new Set(heirsOf.get(id));
    }
    return runsOf(ranOn, id);
  };
  const baseOf = (origin: Origin, names: Slots): Iterable<Id> => {
    const { key, made, is, type, open: isOpen, isThis, isBound, isModule, home } = origin;
    if (isThis === true && home !== undefined) return [ANY_THIS, ...thisOf(home)];
    if (isBound === true) return [BOUND];
    // What the file gives `module.exports`, or the object it is before.
    if (isModule === true) return fieldsOf(MODULE).get('exports') ?? [OTHER];
    if (key !== undefined) return names.get(key) ?? [];
    if (made !== undefined)
      return [ctx.functions.has(made) && !functions.has(made) ? FUNCTION : made];
    // `this` of static code, which a class below runs too.
    if (is !== undefined && isOpen === true && statics.has(is)) return thisOf(is);
    if (is !== undefined) return kinds.get(is) ?? [is];
    if (type?.endsWith('.') === true) return [type];
    return [isThis === true ? ANY_THIS : OTHER];
  };
  /** `name` read from `origin` itself: with its class, where that one declares `#x`. */
  const slotOf = ({ is = '', path }: Origin, name: string): string =>
    path.length === 0 && name.startsWith('#') && ctx.bases.get(is)?.members.has(name) === true
      ? `${name} ${is}`
      : name;
  type Read = (on: ReadonlySet<Id>, name: string) => ReadonlySet<Id>;
  const follow = (held: Held, names: Slots, next: Read): ReadonlySet<Id> => {
    const all = new Set<Id>();
    for (const origin of held) {
      let on: ReadonlySet<Id> = new Set(baseOf(origin, names));
      for (const [i, name] of origin.path.entries()) {
        on = next(on, i === 0 ? slotOf({ ...origin, path: [] }, name) : name);
      }
      for (const id of on) all.add(id);
    }
    return all;
  };
  /** What `next` adds for some objects and a name, kept by both: many expressions of a file come to the same ones. */
  const reading = (next: (out: Set<Id>, on: ReadonlySet<Id>, name: string) => void): Read => {
    const recall = memory.recaller<string, ReadonlySet<Id>>();
    return (on, name) =>
      recall(JSON.stringify([name, ...on]), () => {
        const out = new Set<Id>();
        next(out, on, name);
        return out;
      });
  };
  const readTold = reading((out, on, name) => {
    for (const id of on) readObject(out, id, name);
  });
  const objectsOf = (held: Held): ReadonlySet<Id> => follow(held, variables, readTold);
  /** What the objects in `open` keep under each name, once every store is read. */
  const ofOpen = new Slots(memory);
  /** The same, for a variable that is given what `reachedBy` tells. */
  const reached = new Slots(memory);
  /** An object the file does not tell keeps, under a name, what any object other code has does. */
  const readReached = reading((out, on, name) => {
    for (const id of on) readObject(out, id, name);
    read(out, fieldsOf(ANY_THIS), name, false);
    if (on.has(ANY_THIS)) read(out, anywhere, name, false);
    if (on.has(OTHER)) read(out, ofOpen, name, false);
  });
  const reachedBy = (held: Held): ReadonlySet<Id> => follow(held, reached, readReached);

  const keep = (id: Id, name: string, ids: ReadonlySet<Id>): boolean => {
    // What a constructor is given is kept under no name a call reads.
    if (id !== OTHER && !name.startsWith('(')) {
      for (const one of ids) if (functions.has(one)) ranOn.add(one, [id]);
    }
    anywhere.add(name, ids);
    return fieldsOf(id).add(name, ids);
  };
  const copied = new Set<Id>();
  const copy = (id: Id, from: ReadonlySet<Id>): boolean => {
    let isNew = false;
    copied.add(id);
    for (const source of from) {
      if (open.has(source)) isNew = keep(id, ANY, new Set([OTHER])) || isNew;
      for (const [name, ids] of fieldsOf(source).all()) {
        // What some object the file does not tell keeps under a name it does not tell: OTHER, as when it is read.
        if (source !== OTHER || name !== ANY) isNew = keep(id, name, ids) || isNew;
      }
    }
    return isNew;
  };
  /** Notes that other code has the objects `ids`; `by` the function that returns them. */
  const give = (ids: Iterable<Id> = [], by?: number): void => {
    for (const id of ids) {
      // One that is there is in the other two as well.
      if (outright.has(id)) continue;
      given.add(id);
      open.add(id);
      if (by === undefined || ctx.madeIn.get(id) !== by) outright.add(id);
    }
  };
  // What each pass does for a variable, for a store, call or gift, and for an object other code has.
  const write = memory.recaller<string, void>();
  const note = memory.recaller<object, void>();
  const opened = memory.recaller<Id, void>();
  const step = (): boolean => {
    let isNew = false;
    for (const [key, held] of ctx.writes) {
      write(key, () => {
        isNew = variables.add(key, objectsOf(held)) || isNew;
      });
    }
    for (const store of ctx.stores) {
      note(store, () => {
        const { object, name, held, isCopy, isPrototype } = store;
        const from = objectsOf(held);
        for (const origin of object) {
          for (const id of objectsOf([origin])) {
            const slot = slotOf(origin, name);
            isNew = (isCopy === true ? copy(id, from) : keep(id, slot, from)) || isNew;
            if (isCopy !== true) addTo(writtenOn, slot, [id]);
            if (isPrototype !== true) continue;
            if (id === OTHER || id === ANY_THIS) {
              for (const one of from) lent.add(one);
              continue;
            }
            heirs.add(id);
            addTo(prototypes, id, from);
            for (const one of from) {
              if (one !== OTHER && one !== ANY_THIS) isNew = madeOf.add(one, [id]) || isNew;
            }
          }
        }
      });
    }
    for (const run of ctx.runs) {
      note(run, () => {
        for (const one of objectsOf(run.held)) {
          addTo(calledOn, one, objectsOf(run.on));
          isNew = ranOn.add(one, objectsOf(run.on)) || isNew;
        }
      });
    }
    for (const gift of ctx.given) {
      note(gift, () => {
        for (const ids of gift.held.map((origin) => [...objectsOf([origin])])) {
          // Where a class's code gives its own `this` away is not followed to each `new` (loop 13 decision 576).
          const ofThis = new Set(ids.flatMap((id) => kinds.get(id) ?? []));
          for (const id of ids) if (kinds.has(id)) escaped.add(id);
          give(
            ids.filter((id) => !ofThis.has(id)),
            gift.by,
          );
        }
      });
    }
    for (const loop of ctx.iterated) {
      note(loop, () => {
        for (const id of objectsOf(loop.held)) {
          // What is stored on an object the file does not tell, under a name it does not tell, is not followed.
          if (id === OTHER || id === ANY_THIS) continue;
          give(loop.isAll === true ? allOf(id).flatMap((ids) => [...ids]) : fieldsOf(id).get(ANY));
        }
      });
    }
    // Code that has an object has what it keeps: a Set visits what is added on the way.
    for (const id of open) {
      opened(id, () => {
        for (const ids of allOf(id)) for (const one of ids) open.add(one);
      });
    }
    return isNew;
  };
  while (step());
  isRead = true;
  memory.forget();
  while (step());
  for (const id of open) for (const [name, ids] of fieldsOf(id).all()) ofOpen.add(name, ids);
  const writeReached = memory.recaller<string, void>();
  const stepReached = (): boolean => {
    let isNew = false;
    for (const [key, held] of ctx.writes) {
      writeReached(key, () => {
        isNew = reached.add(key, reachedBy(held)) || isNew;
      });
    }
    return isNew;
  };
  while (stepReached());
  /** A function the file does not tell may be any of `from`, functions other code has; those of `ids` too. */
  const noteRan = (ids: ReadonlySet<Id>, from: ReadonlySet<Id>, on: Held): void => {
    const all = [...ids, ...(ids.has(OTHER) ? from : [])].filter((id) => functions.has(id));
    if (all.length === 0) return;
    const told = [...objectsOf(on)].filter((id) => id !== OTHER && id !== ANY_THIS);
    for (const id of all) addTo(ranToo, id, told);
  };
  const taken = new Set(open);
  // One read from an object the file does not tell is told no more where it is kept.
  const handed = new Set([...given, ...ctx.given.flatMap(({ held }) => [...reachedBy(held)])]);
  for (const held of [...ctx.writes.values(), ...ctx.stores.map((one) => one.held)]) {
    const ids = reachedBy(held);
    if (ids.has(OTHER)) for (const id of ids) handed.add(id);
  }
  for (const { object, name, held, isCopy } of ctx.stores) {
    const ids = reachedBy(held);
    if (isCopy === true) {
      const kept = [...ids].flatMap(allOf);
      noteRan(new Set(kept.flatMap((some) => [...some])), handed, object);
      if (ids.has(OTHER)) noteRan(new Set([OTHER]), taken, object);
    } else if (!name.startsWith('(')) {
      noteRan(ids, isAny(held) ? taken : handed, object);
      // `p.run = o.run`, p an object the file does not tell; `module.exports` is one it does.
      const told = [...objectsOf(held)];
      const isTold = told.length > 0 && told.every((id) => functions.has(id));
      const isOther = isUntold(ctx, object) && objectsOf(object).has(OTHER);
      if (isTold && isOther) for (const id of told) ranOn.add(id, [OTHER]);
    }
  }
  for (const { held, on } of ctx.runs) noteRan(reachedBy(held), isAny(held) ? taken : handed, on);
  const isAlone = (id: Id): boolean =>
    !open.has(id) && !copied.has(id) && !allOf(id).some((ids) => ids.has(OTHER));
  const storedOn = (id: Id, name: string): ReadonlySet<Id> => {
    const named = fieldsOf(id).get(name) ?? new Set<Id>();
    const any = [...(fieldsOf(id).get(ANY) ?? [])].filter((one) => one !== OTHER);
    return new Set([...named, ...(named.size > 0 ? any : [])]);
  };
  const isOwn = (id: Id, name: string): boolean =>
    !heirs.has(id) || writtenOn.get(name)?.has(id) === true;
  /** The stores that may give an object any name. */
  const wide = ctx.stores
    .filter(({ name, isCopy }) => isCopy === true || name === ANY)
    .map((one) => ({ ...one, on: objectsOf(one.object), from: objectsOf(one.held) }));
  const isSure = (id: Id, name: string): boolean =>
    ![name, ANY].some((one) => ctx.deleted.has(one)) &&
    ctx.stores.some(
      (one) => one.isSure === true && one.name === name && objectsOf(one.object).has(id),
    );
  /** Whether `id` has the function `of` by itself, and not from a prototype alone. */
  const isKeeper = (id: Id, of: Id): boolean => {
    const own = fieldsOf(id).all();
    return (
      calledOn.get(of)?.has(id) === true ||
      own.some(([name, ids]) => ids.has(of) && isOwn(id, name))
    );
  };
  const isBlurred = (id: Id, name: string, of: Id, met: ReadonlySet<Id> = new Set()): boolean =>
    wide.some(({ on, from, isCopy, isPrototype, after }) => {
      // A sure name of its own hides what its prototype has, and one after a copy what the copy gave. With the
      // function from a prototype the file tells, the name is from there too.
      const isHidden = isPrototype === true && (isSure(id, name) || !isKeeper(id, of));
      if (!on.has(id) || isHidden || after?.has(name) === true) return false;
      if (from.has(OTHER) || from.has(ANY_THIS)) return true;
      const sources = isCopy === true ? [...from].filter((one) => one !== id && !met.has(one)) : [];
      return sources.some((one) => isBlurred(one, name, of, new Set([...met, id])));
    });
  const thisToo = (id: Id): ReadonlySet<Id> => runsOf(ranToo, id);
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
    thisToo,
    isOwn,
    inherited,
    isLent: (id) => lent.has(id),
    isPatched: (id, name) => open.has(id) && isKept(fieldsOf(OTHER), name),
    isLoose: (id) => [OTHER, ANY_THIS].some((on) => allOf(on).some((ids) => ids.has(id))),
    isThisOpen,
    storedOn,
    isBlurred,
  };
}
