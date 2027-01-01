// The contract in the header of remembered.ts (loop 15, sprint 15L): work is done again when something it read
// has changed since it began, and only then. Each expected count is how often the contract says the work runs,
// never read off the code. reach.property.test.ts holds what reachOf makes of it to the code before.
import { describe, expect, it } from 'vitest';
import { Members, Memory, Slots } from './remembered';
import type { Id } from './reading';

/** `read`, kept under one key: each call gives what it gives, and `runs` tells how often it ran. */
function kept<T>(memory: Memory, read: () => T): { readonly runs: number; readonly ask: () => T } {
  const recall = memory.recaller<string, T>();
  let runs = 0;
  return {
    get runs() {
      return runs;
    },
    ask: () =>
      recall('key', () => {
        runs += 1;
        return read();
      }),
  };
}

const ids = (some: ReadonlySet<Id> | undefined): Id[] | undefined => some && [...some];

describe('remembered work', () => {
  it('is done once while nothing changes', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    slots.add('a', [1]);
    const work = kept(memory, () => ids(slots.get('a')));
    expect([work.ask(), work.ask(), work.ask()]).toEqual([[1], [1], [1]]);
    expect(work.runs).toBe(1);
  });

  it('is done for each key by itself, and for each recaller', () => {
    const memory = new Memory();
    const one = memory.recaller<Id, string>();
    const other = memory.recaller<Id, string>();
    expect([
      one(1, () => 'a'),
      one('1', () => 'b'),
      one(1, () => 'c'),
      other(1, () => 'd'),
    ]).toEqual(['a', 'b', 'a', 'd']);
  });

  it('is done again after a change of the name it read, and not of another', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    slots.add('a', [1]);
    const work = kept(memory, () => ids(slots.get('a')));
    work.ask();
    slots.add('b', [2]);
    expect([work.ask(), work.runs]).toEqual([[1], 1]);
    slots.add('a', [3]);
    expect([work.ask(), work.runs]).toEqual([[1, 3], 2]);
    // That it held for a while does not hide a later change.
    slots.add('b', [4]);
    work.ask();
    slots.add('a', [5]);
    expect([work.ask(), work.runs]).toEqual([[1, 3, 5], 3]);
  });

  it('is done again after a change of any one of the cells it read, the first or the last', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const work = kept(memory, () => ['a', 'b', 'c'].map((name) => ids(slots.get(name)) ?? []));
    work.ask();
    for (const [i, name] of ['a', 'b', 'c'].entries()) {
      slots.add(name, [i]);
      work.ask();
      expect(work.runs).toBe(i + 2);
    }
    expect(work.ask()).toEqual([[0], [1], [2]]);
  });

  it('is done again after a change of what it read the last time, and not of what it read before', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const work = kept(memory, () =>
      ids(slots.get('a')) === undefined ? ids(slots.get('b')) : ids(slots.get('c')),
    );
    work.ask();
    slots.add('a', [1]);
    work.ask();
    // It reads `c` now, and `b` no more.
    slots.add('b', [2]);
    expect([work.ask(), work.runs]).toEqual([undefined, 2]);
    slots.add('c', [3]);
    expect([work.ask(), work.runs]).toEqual([[3], 3]);
  });

  it('is not done again when what is added was there', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const members = new Members(memory);
    slots.add('a', [1, 2]);
    members.add(1);
    const work = kept(memory, () => [ids(slots.get('a')), slots.all().length, members.has(1)]);
    work.ask();
    expect(slots.add('a', [2, 1])).toBe(false);
    members.add(1);
    work.ask();
    expect(work.runs).toBe(1);
  });

  it('is done again when a name it read is given no ids for the first time', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const work = kept(memory, () => ids(slots.get('a')) ?? 'never');
    expect(work.ask()).toBe('never');
    expect(slots.add('a', [])).toBe(false);
    expect([work.ask(), work.runs]).toEqual([[], 2]);
    slots.add('a', []);
    expect([work.ask(), work.runs]).toEqual([[], 2]);
  });

  it('is done again after any change of a Slots it read all of', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const other = new Slots(memory);
    slots.add('a', [1]);
    const work = kept(memory, () => slots.all().map(([name, some]) => [name, ids(some)]));
    expect(work.ask()).toEqual([['a', [1]]]);
    other.add('a', [9]);
    expect([work.ask(), work.runs]).toEqual([[['a', [1]]], 1]);
    slots.add('a', [2]);
    expect(work.ask()).toEqual([['a', [1, 2]]]);
    slots.add('b', []);
    expect(work.ask()).toEqual([
      ['a', [1, 2]],
      ['b', []],
    ]);
    expect(work.runs).toBe(3);
  });

  it('is done again after a Members has the id it asked for, and not another', () => {
    const memory = new Memory();
    const members = new Members(memory);
    const work = kept(memory, () => members.has(1));
    expect(work.ask()).toBe(false);
    members.add(2).add('1');
    expect([work.ask(), work.runs]).toEqual([false, 1]);
    members.add(1);
    expect([work.ask(), work.runs]).toEqual([true, 2]);
  });

  it('is done again after a change that work inside it read', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    slots.add('a', [1]);
    const inner = kept(memory, () => ids(slots.get('a')));
    const outer = kept(memory, () => inner.ask());
    // The second has what it reads from a value that was kept before.
    const late = kept(memory, () => inner.ask());
    expect([outer.ask(), late.ask(), inner.runs]).toEqual([[1], [1], 1]);
    slots.add('a', [2]);
    expect([outer.ask(), late.ask()]).toEqual([
      [1, 2],
      [1, 2],
    ]);
    expect([inner.runs, outer.runs, late.runs]).toEqual([2, 2, 2]);
  });

  it('has what it reads after work inside it, of a name that work read too', () => {
    const memory = new Memory();
    const slots = new Slots(memory);
    const inner = kept(memory, () => ids(slots.get('a')));
    const outer = kept(memory, () => {
      const first = ids(slots.get('b'));
      inner.ask();
      return [first, ids(slots.get('a')), ids(slots.get('c'))];
    });
    outer.ask();
    for (const name of ['a', 'b', 'c']) slots.add(name, [name]);
    expect(outer.ask()).toEqual([['b'], ['a'], ['c']]);
    // What the outer work read is not the inner's.
    slots.add('c', [1]);
    outer.ask();
    expect([inner.runs, outer.runs]).toEqual([2, 3]);
  });

  it('is done again when it changed what it had read, until it changes it no more', () => {
    const memory = new Memory();
    const slots = new Slots<Id>(memory);
    slots.add('a', [0]);
    // Gives `a` the number after its last, up to 3.
    const work = kept(memory, () => {
      const last = Number(ids(slots.get('a'))?.at(-1));
      if (last < 3) slots.add('a', [last + 1]);
    });
    for (let i = 0; i < 8; i += 1) work.ask();
    expect(ids(slots.get('a'))).toEqual([0, 1, 2, 3]);
    // Three that add, and one that finds 3 there.
    expect(work.runs).toBe(4);
  });

  it('is done again after `forget`, once', () => {
    const memory = new Memory();
    let isRead = false;
    const work = kept(memory, () => isRead);
    work.ask();
    isRead = true;
    expect(work.ask()).toBe(false);
    memory.forget();
    expect([work.ask(), work.ask(), work.runs]).toEqual([true, true, 2]);
  });
});

describe('Slots', () => {
  it('tells whether an id is new, and keeps names and ids in the order they were added', () => {
    const slots = new Slots(new Memory());
    // Asked for first, and added last.
    expect(slots.get('c')).toBeUndefined();
    expect(slots.add('b', [2, 1])).toBe(true);
    expect(slots.add('a', [3])).toBe(true);
    expect(slots.add('b', [1, 4])).toBe(true);
    expect(slots.add('b', [4, 2])).toBe(false);
    slots.add('c', []);
    expect(slots.all().map(([name, some]) => [name, ids(some)])).toEqual([
      ['b', [2, 1, 4]],
      ['a', [3]],
      ['c', []],
    ]);
  });

  it('goes through the names added on the way too', () => {
    const slots = new Slots(new Memory());
    slots.add('a', []);
    const met: string[] = [];
    for (const [name] of slots.all()) {
      met.push(name);
      if (name.length < 3) slots.add(`${name}a`, []);
    }
    expect(met).toEqual(['a', 'aa', 'aaa']);
  });
});

describe('Members', () => {
  it('is a set of ids, in the order they were added', () => {
    const members = new Members(new Memory());
    members.add('b').add(1).add('b').add('1');
    expect([...members]).toEqual(['b', 1, '1']);
    expect([members.size, members.has(1), members.has('1'), members.has(2)]).toEqual([
      3,
      true,
      true,
      false,
    ]);
  });
});
