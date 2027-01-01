// What reach.ts has worked out of a file, kept while it holds (javascript-receivers.ts, REACH).
//
// reachOf goes over the whole file again until a pass adds nothing, and most of what a pass reads is as the pass
// before left it. So what a piece of work gave is kept, and the work is done again only when something it read has
// changed since.
// - A CELL is a part of what the passes build that changes by itself: what a Slots keeps under one name, all that
//   it keeps, whether a Members has one id. It has the time of its last change. The time counts the changes.
// - A VALUE is what a piece of work gave, with each cell the work read, by itself or through other work kept here.
//   It holds until one of those cells changes after the work began.
//
// The result is the one that doing all the work in every pass gives, each set in the same order:
// - Work reads what changes through a Slots or a Members alone. These note each read and mark each change, so work
//   that is not done again would read the same and give the same.
// - Work that gives nothing adds ids to sets, and no id is ever taken away. Done again with the same reads, it
//   would add what is there already.
// - Work that changes a cell it has read marks it after it began, and so is done again.
// A change that no cell has needs `forget`.

import type { Id } from './reading';

interface Cell {
  /** The time of its last change. */
  changed: number;
  /** The number of the work that noted it last, which need not note it again. */
  noted: number;
}

interface Value<T> {
  readonly result: T;
  readonly cells: readonly Cell[];
  /** The last time it was known to hold: first, when its work began. */
  checked: number;
}

/** What the value of a key is: what was kept while that holds, else what `work` gives now. */
type Recall<K, T> = (key: K, work: () => T) => T;

/** The time, and the work under way. */
export class Memory {
  #time = 0;
  /** No value from before it holds. */
  #start = 0;
  #count = 0;
  #work: { readonly number: number; readonly cells: Cell[] } | undefined;

  /** The work under way reads `cell`. */
  note(cell: Cell): void {
    const work = this.#work;
    if (work === undefined || cell.noted === work.number) return;
    cell.noted = work.number;
    work.cells.push(cell);
  }

  /** `cell` changes. */
  mark(cell: Cell): void {
    this.#time += 1;
    cell.changed = this.#time;
  }

  /** Lets no value hold any longer. */
  forget(): void {
    this.#time += 1;
    this.#start = this.#time;
  }

  /** The values of one kind, by their keys. */
  recaller<K, T>(): Recall<K, T> {
    const known = new Map<K, Value<T>>();
    return (key, work) => {
      const kept = known.get(key);
      const value = kept !== undefined && this.#holds(kept) ? kept : this.#do(work);
      known.set(key, value);
      // The work around this one has read them too.
      for (const cell of value.cells) this.note(cell);
      return value.result;
    };
  }

  #do<T>(work: () => T): Value<T> {
    const outer = this.#work;
    const checked = this.#time;
    const cells: Cell[] = [];
    this.#count += 1;
    this.#work = { number: this.#count, cells };
    const result = work();
    this.#work = outer;
    return { result, cells, checked };
  }

  #holds(value: Value<unknown>): boolean {
    if (value.checked < this.#start) return false;
    if (value.checked === this.#time) return true;
    for (const { changed } of value.cells) if (changed > value.checked) return false;
    value.checked = this.#time;
    return true;
  }
}

interface Slot extends Cell {
  ids?: Set<Id>;
}

/** The ids kept under each name. */
export class Slots<K = string> {
  readonly #memory: Memory;
  readonly #slots = new Map<K, Slot>();
  readonly #kept: (readonly [K, ReadonlySet<Id>])[] = [];
  readonly #all: Cell = { changed: 0, noted: 0 };

  constructor(memory: Memory) {
    this.#memory = memory;
  }

  /** What is kept under `name`; undefined when nothing was ever added there, not even no ids. */
  get(name: K): ReadonlySet<Id> | undefined {
    const slot = this.#slotOf(name);
    this.#memory.note(slot);
    return slot.ids;
  }

  /** Each name that was added to, in the order they came, and what is kept there. Names added later are in it too. */
  all(): readonly (readonly [K, ReadonlySet<Id>])[] {
    this.#memory.note(this.#all);
    return this.#kept;
  }

  /** Adds `ids` under `name`; whether one is new there. */
  add(name: K, ids: Iterable<Id>): boolean {
    const slot = this.#slotOf(name);
    const isFirst = slot.ids === undefined;
    const own = (slot.ids ??= new Set());
    if (isFirst) this.#kept.push([name, own]);
    const { size } = own;
    for (const id of ids) own.add(id);
    const isNew = own.size > size;
    // A name given no ids reads as an empty set, and not as undefined any more.
    if (isNew || isFirst) {
      this.#memory.mark(slot);
      this.#memory.mark(this.#all);
    }
    return isNew;
  }

  #slotOf(name: K): Slot {
    const slot = this.#slots.get(name) ?? { changed: 0, noted: 0 };
    this.#slots.set(name, slot);
    return slot;
  }
}

/** A set of ids that only grows. `has` alone is noted: no work kept here may read its size or go through it. */
export class Members extends Set<Id> {
  readonly #memory: Memory;
  readonly #cells = new Map<Id, Cell>();

  constructor(memory: Memory) {
    super();
    this.#memory = memory;
  }

  override has(id: Id): boolean {
    this.#memory.note(this.#cellOf(id));
    return super.has(id);
  }

  override add(id: Id): this {
    if (super.has(id)) return this;
    this.#memory.mark(this.#cellOf(id));
    return super.add(id);
  }

  #cellOf(id: Id): Cell {
    const cell = this.#cells.get(id) ?? { changed: 0, noted: 0 };
    this.#cells.set(id, cell);
    return cell;
  }
}
