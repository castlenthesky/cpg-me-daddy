// SEAT (loop 15, sprint 15L): what reach.ts has worked out of a file, kept while it holds. A piece of work is done
// again only when something it read has changed since it began. Nothing here works yet; remembered.test.ts says
// what it has to do.

import type { Id } from './reading';

const seat = (): never => {
  throw new Error('SEAT: remembered.ts');
};

/** What the value of a key is: what was kept while that holds, else what `work` gives now. */
type Recall<K, T> = (key: K, work: () => T) => T;

/** The work under way, and the time, which counts the changes. */
export class Memory {
  /** Lets no value hold any longer. */
  forget(): void {
    seat();
  }

  /** The values of one kind, by their keys. */
  recaller<K, T>(): Recall<K, T> {
    return seat;
  }
}

/** The ids kept under each name. */
export class Slots<K = string> {
  readonly memory: Memory;

  constructor(memory: Memory) {
    this.memory = memory;
  }

  /** What is kept under `name`; undefined when nothing was ever added there, not even no ids. */
  get(_name: K): ReadonlySet<Id> | undefined {
    return seat();
  }

  /** Each name that was added to, in the order they came, and what is kept there. Names added later are in it too. */
  all(): readonly (readonly [K, ReadonlySet<Id>])[] {
    return seat();
  }

  /** Adds `ids` under `name`; whether one is new there. */
  add(_name: K, _ids: Iterable<Id>): boolean {
    return seat();
  }
}

/** A set of ids that only grows. `has` alone is noted: no work kept here may read its size or go through it. */
export class Members extends Set<Id> {
  readonly memory: Memory;

  constructor(memory: Memory) {
    super();
    this.memory = memory;
  }

  override has(_id: Id): boolean {
    return seat();
  }

  override add(_id: Id): this {
    return seat();
  }
}
