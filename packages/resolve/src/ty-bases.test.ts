// What the second look leaves out of a class statement, and the copies that `super().m()` is asked at (loop
// 15 decision 715, sprint 15C). The rule is C1's: a name the second look gives comes from the class itself
// or from a base before the first unresolved one. Expected cuts are read off Python's order of the bases by
// hand, expected texts are written out, and nothing is captured from running the code.
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionSite, LookupPythonClass, RefSite } from './contract';
import type { PythonFile } from './python-scripts';
import { basesToCut, withoutBases, withSupers, type BaseAnswer } from './ty-bases';
import { UNBOUND } from './ty-search';

type Position = DefinitionSite['position'];

const classOf = (over: Partial<LookupPythonClass> & Pick<LookupPythonClass, 'name'>) => ({
  position: { row: 0, column: 6 },
  container: 'module' as const,
  decorators: [],
  bases: [],
  members: [],
  writes: [],
  ...over,
});
const siteOf = (over: Partial<RefSite> & Pick<RefSite, 'id' | 'kind'>): RefSite => ({
  nodeId: over.id,
  filePath: wsPath('m.py'),
  scope: '$root',
  position: { row: 0, column: 0 },
  nameParts: [over.id],
  ...over,
});

const LIBRARY: BaseAnswer = { isUnknown: false, places: [undefined] };
const UNKNOWN: BaseAnswer = { isUnknown: true, places: [] };

/**
 * `file.py: A(B, C); D(call())`, one class per row. A base is what `given` says; else UNKNOWN for `Unres`,
 * the library's for `Lib`, `Generic`, `Protocol` and `ABC`, and the class of that name in any of the files.
 * `call()` and `*more` have no `base` site, as in the extraction.
 */
function cutsOf(
  source: readonly string[],
  given: Readonly<Record<string, BaseAnswer | 'nothing said'>> = {},
  damaged: readonly string[] = [],
): Readonly<Record<string, readonly number[]>> {
  const files = new Map<WorkspacePath, PythonFile>();
  const places = new Map<string, DefinitionSite>();
  const names = new Map<string, string>();
  for (const line of source) {
    const [path = '', body = ''] = line.split(': ');
    const filePath = wsPath(path);
    const classes = body.split('; ').map((text, row) => {
      const [, name = '', inside = ''] = /^(\w+)\((.*)\)$/.exec(text) ?? [];
      const position = { row, column: 6 };
      places.set(name, { filePath, position });
      names.set(`${path}:${String(row)}`, name);
      const bases = inside
        .split(', ')
        .filter(Boolean)
        .map((base) =>
          /^\w+$/.test(base)
            ? { parts: [base], subscript: false, site: base }
            : { subscript: false },
        );
      return classOf({
        name,
        position,
        bases,
        ...(damaged.includes(name) ? { damaged: true as const } : {}),
      });
    });
    files.set(filePath, { pythonClasses: { classes, renames: [] }, refSites: [] });
  }
  const cuts = basesToCut(files, (_, base) => {
    const said = given[base];
    if (said === 'nothing said') return undefined;
    if (said !== undefined) return said;
    if (base === 'Unres') return UNKNOWN;
    const place = places.get(base);
    return place === undefined ? LIBRARY : { isUnknown: false, places: [place] };
  });
  return Object.fromEntries(
    [...cuts].flatMap(([path, all]) =>
      all.map(({ bases, position }) => [
        names.get(`${path}:${String(position.row)}`) ?? '?',
        [...bases].toSorted((a, b) => a - b),
      ]),
    ),
  );
}

/** The class on `row` of `m.py`. */
const classOnRow = (row: number): DefinitionSite => ({
  filePath: wsPath('m.py'),
  position: { row, column: 6 },
});

/** Python's order (C3) of a class with these `bases`, whose own orders `orders` has; undefined: it has none. */
function orderOf(
  name: string,
  bases: readonly string[],
  orders: ReadonlyMap<string, readonly string[]>,
): readonly string[] | undefined {
  let left = [...bases.map((base) => orders.get(base) ?? [base]), bases];
  const order = [name];
  for (;;) {
    left = left.filter((list) => list.length > 0);
    if (left.length === 0) return order;
    const next = left
      .map(([first]) => first)
      .find((first) => left.every((list) => list.indexOf(first ?? '') <= 0));
    if (next === undefined) return undefined;
    order.push(next);
    left = left.map((list) => (list[0] === next ? list.slice(1) : list));
  }
}

describe('basesToCut: which bases the second look leaves out', () => {
  it.each<readonly [string, readonly string[], Readonly<Record<string, readonly number[]>>]>([
    ['every base known: nothing, a call among them', ['m.py: R(Lib); A(R); C(call(), A)'], {}],
    ['the unknown base', ['m.py: A(Unres)'], { A: [0] }],
    ['a known base before it stays', ['m.py: R(); A(R, Unres)'], { A: [1] }],
    ['a known base after it goes with it', ['m.py: R(); A(Unres, R)'], { A: [0, 1] }],
    ['also a base of the library after it', ['m.py: A(Unres, Lib)'], { A: [0, 1] }],
    ['every one after it, not only the next', ['m.py: R(); S(); A(Unres, R, S)'], { A: [0, 1, 2] }],
    [
      'a subclass of an open class keeps it, and loses what comes after it',
      ['m.py: R(); A(Unres); B(A, R)'],
      { A: [0], B: [1] },
    ],
    ['what comes before the open class stays', ['m.py: R(); A(Unres); B(R, A)'], { A: [0] }],
    [
      'the unknown base is two modules up',
      ['a.py: A(Unres)', 'b.py: B(A)', 'c.py: R(); C(B, R)'],
      { A: [0], C: [1] },
    ],
    [
      'Generic, Protocol and ABC stay: they declare no name a program calls',
      ['m.py: A(Unres, Generic); B(Unres, Protocol, ABC); C(Unres, Lib, Generic)'],
      { A: [0], B: [0], C: [0, 1] },
    ],
    [
      'a class of the workspace named Generic is a base like any other',
      ['m.py: Generic(); A(Unres, Generic)'],
      { A: [0, 1] },
    ],
    [
      'a call and a splat may be an open class: they stay, what follows goes',
      ['m.py: R(); U(Unres); A(call(), R); B(*more, R)'],
      { U: [0], A: [1], B: [1] },
    ],
    [
      'after an unknown base a call and a splat go too',
      ['m.py: R(); A(Unres, call()); B(Unres, *more, R)'],
      { A: [0, 1], B: [0, 1, 2] },
    ],
    [
      'a class is open by the call above it alone',
      ['m.py: R(); U(Unres); X(call()); A(X, R)'],
      { U: [0], A: [1] },
    ],
    // Python puts a class after every class that is listed before it anywhere: A, Mixin, Unres, Late.
    [
      'a class that stands after the unknown base is reached through no earlier one either',
      ['m.py: Late(); First(); Mixin(Late); A(First, Mixin, Unres, Late)'],
      { A: [1, 2, 3] },
    ],
    [
      'also when it is the second base of the earlier one',
      ['m.py: Late(); One(); Mixin(One, Late); A(Mixin, Unres, Late)'],
      { A: [0, 1, 2] },
    ],
    [
      'a base goes too when one that is left out shares a class with it: A, P, Q, X, Unres, Late',
      ['m.py: X(); Late(); P(X); Q(X, Late); A(P, Q, Unres, Late)'],
      { A: [0, 1, 2, 3] },
    ],
    [
      'nor when an open base has it after its own unknown one: B, R, O, Unres, Late',
      ['m.py: Late(); O(Unres, Late); R(Late); B(R, O)'],
      { O: [0, 1], B: [0, 1] },
    ],
    [
      'a class of the library may be the one after; Generic is no such class',
      ['m.py: M(Lib); A(M, Unres, Lib); G(Generic); B(G, Unres, Generic)'],
      { A: [0, 1, 2], B: [1] },
    ],
    [
      'classes that are above themselves are not known',
      ['m.py: R(); U(Unres); A(B); B(A); C(A, R)'],
      { U: [0], C: [1] },
    ],
  ])('%s', (_, source, expected) => {
    expect(cutsOf(source)).toEqual(expected);
  });

  // The review of the code (sprint 15C). Python's order is written out in each title; `U` and `V` are
  // two unknown bases, `Made` is what a call gave: it may be, or lead to, any class of the workspace.
  it.each<readonly [string, string, Readonly<Record<string, readonly number[]>>]>([
    [
      'the open base itself leads to a class after the unknown one: C, Mid, V, Base, U',
      'Base(U); Mid(Base); C(Mid, V, Base)',
      { Base: [0], C: [0, 1, 2] },
    ],
    [
      'an unknown base that is one of two classes: A, Mixin, One or Two, Late',
      'Late(); Mixin(Late); One(Late); Two(Late); A(Mixin, Either)',
      { A: [0, 1] },
    ],
    [
      'what they do not lead to stays: A, First, Up, One or Two, Late',
      'Late(); Up(); One(Late); Two(Late); First(Up); A(First, Either)',
      { A: [1] },
    ],
    [
      'what a call gave may lead to a base’s parent: A, Mixin, then Late or Made',
      'Late(); Mixin(Late); A(Mixin, Made)',
      { A: [0, 1] },
    ],
    [
      'but not to a base listed before it, which Python refuses: A, First, Made',
      'First(); A(First, Made)',
      { A: [1] },
    ],
    [
      'a call after the unknown base may lead there too: A, Mixin, U, then Late',
      'Late(); Mixin(Late); A(Mixin, U, call())',
      { A: [0, 1, 2] },
    ],
    [
      'a call after an open base goes too: C, Base, U, and what the call gave',
      'Base(U); C(Base, call()); D(call(), Base)',
      { Base: [0], C: [1], D: [0, 1] },
    ],
    [
      'a call goes when a base after it leads to what the call may give: B, call(), Kid, Late',
      'Late(); Kid(Late); One(); O(U); B(call(), Kid); C(call(), One); D(Kid, call(), Late); E(call(), One, Late)',
      { O: [0], B: [0, 1], C: [1], D: [0, 1, 2], E: [0, 1, 2] },
    ],
    [
      'a base whose next class waits for a later base: C, K, I, H, Low, U, then Late',
      'Late(); Low(); K(Low, U, Late); I(Late); H(Low); C(K, I, H)',
      { K: [1, 2], C: [0, 1, 2] },
    ],
    [
      'one of two classes, one of them open: C, I, Late, Two or C, I, One, U, Late',
      'Late(); I(Late); One(U, Late); Two(); C(I, Either)',
      { One: [0, 1], C: [0, 1] },
    ],
    [
      'a class of the library before one of the workspace: A, Err, U, Lib, Late when U is a Lib',
      'Late(); Err(Lib, Late); A(Err, U)',
      { A: [0, 1] },
    ],
    [
      'after it, it hides nothing of the workspace: A, Err, Late, then Lib or U',
      'Late(); Err(Late, Lib); A(Err, U)',
      { A: [1] },
    ],
  ])('%s', (_, source, expected) => {
    const variable = { filePath: wsPath('m.py'), position: { row: 70, column: 0 } };
    const given = {
      U: UNKNOWN,
      V: UNKNOWN,
      Made: { isUnknown: true, places: [variable] },
      Either: { isUnknown: true, places: [classOnRow(2), classOnRow(3)] },
    };
    expect(cutsOf([`m.py: ${source}`], given)).toEqual(expected);
  });

  // The property itself, over class trees no one chose: the order the second look gives a class is how
  // Python's own starts, as far as its first unknown base. `U2` may stand on `U1`, and `U1` on `U0`.
  it('in 4,000 random class trees, what is left is how Python’s order starts', () => {
    let state = 15;
    const draw = (n: number): number => {
      // mulberry32
      state = (state + 0x6d_2b_79_f5) | 0;
      let bits = Math.imul(state ^ (state >>> 15), 1 | state);
      bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits;
      return Math.floor((((bits ^ (bits >>> 14)) >>> 0) / 4_294_967_296) * n);
    };
    const wrong: unknown[] = [];
    const sources = new Set<string>();
    let known = 0;
    for (let t = 0; t < 4000; t += 1) {
      const python = new Map<string, readonly string[]>([['U0', ['U0']]]);
      python.set('U1', draw(3) === 0 ? ['U1', 'U0'] : ['U1']);
      python.set('U2', draw(3) === 0 ? ['U2', ...(python.get('U1') ?? [])] : ['U2']);
      const tree = new Map<string, readonly string[]>();
      for (let i = 0; i < 9; i += 1) {
        const pool = [...tree.keys()];
        const bases = Array.from({ length: Math.min(draw(4), pool.length) }).flatMap(() =>
          pool.splice(draw(pool.length), 1),
        );
        if (draw(3) === 0) bases.splice(draw(bases.length + 1), 0, `U${String(draw(3))}`);
        const order = orderOf(`C${String(i)}`, bases, python);
        if (order === undefined) continue;
        tree.set(`C${String(i)}`, bases);
        python.set(`C${String(i)}`, order);
      }
      const source = `m.py: ${[...tree].map(([name, bases]) => `${name}(${bases.join(', ')})`).join('; ')}`;
      sources.add(source);
      const cuts = cutsOf([source], { U0: UNKNOWN, U1: UNKNOWN, U2: UNKNOWN });
      const second = new Map<string, readonly string[]>();
      for (const [name, bases] of tree) {
        const left = bases.filter((_, i) => !(cuts[name] ?? []).includes(i));
        const order = orderOf(name, left, second) ?? ['none'];
        second.set(name, order);
        const starts = python.get(name)?.slice(0, order.length);
        const isSure = order.every((one) => !one.startsWith('U'));
        known += order.length - 1;
        if (!isSure || starts?.join() !== order.join()) wrong.push({ source, name, order });
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(sources.size).toBeGreaterThan(3900);
    // Leaving every base out would do that too.
    expect(known).toBeGreaterThan(20_000);
  });

  it('a class listed again after the one that leads to it stays: E, D, C, Base, U, V', () => {
    const source = ['m.py: Base(U); C(Base, V); D(C); E(D, Base); F(D, V2, Base)'];
    const given = { U: UNKNOWN, V: UNKNOWN, V2: UNKNOWN };
    const { E: own = [], ...others } = cutsOf(source, given);
    // Without its second base, E has the same classes above it.
    expect(own).not.toContain(0);
    expect(others).toEqual({ Base: [0], C: [1], F: [0, 1, 2] });
  });

  it('`object` stays, and is no class that two bases share', () => {
    const source = ['m.py: M(object); A(M, Unres, Lib); B(Unres, object)'];
    expect(cutsOf(source, { object: LIBRARY })).toEqual({ A: [1, 2], B: [0] });
  });

  it('a base ty did not speak of may be open: it stays, what follows goes', () => {
    const source = ['m.py: R(); U(Unres); X(); A(X, R)'];
    expect(cutsOf(source, { X: 'nothing said' })).toEqual({ U: [0], A: [1] });
  });

  it('so may a name that is no class statement, such as `X = make()`', () => {
    const variable = { filePath: wsPath('m.py'), position: { row: 70, column: 0 } };
    const source = ['m.py: R(); U(Unres); A(X, R)'];
    expect(cutsOf(source, { X: { isUnknown: false, places: [variable] } })).toEqual({
      U: [0],
      A: [1],
    });
    expect(cutsOf(source, { X: { isUnknown: false, places: [] } })).toEqual({ U: [0], A: [1] });
  });

  it('a base that is one of two classes is open when either is', () => {
    const source = ['m.py: R(); U(Unres); A(X, R)'];
    const either = { X: { isUnknown: false, places: [classOnRow(0), classOnRow(1)] } };
    expect(cutsOf(source, either)).toEqual({ U: [0], A: [1] });
    expect(cutsOf(source, { X: { isUnknown: false, places: [classOnRow(0)] } })).toEqual({
      U: [0],
    });
  });

  it('a class above a damaged one may lead to what a base before it does: C, I, K, Broken, then Late', () => {
    const source = 'Late(); I(Late); Broken(); K(Broken); O(U); C(I, K)';
    expect(cutsOf([`m.py: ${source}`], { U: UNKNOWN }, ['Broken'])).toEqual({ O: [0], C: [0, 1] });
  });

  it('a class that is written nowhere may lead to what a base before it does: A, Mixin, X, then Late', () => {
    const source = ['m.py: Late(); Mixin(Late); O(U); A(Mixin, X)'];
    const given = { U: UNKNOWN, X: { isUnknown: false, places: [] } };
    expect(cutsOf(source, given)).toEqual({ O: [0], A: [0, 1] });
  });

  it('a class whose statement is damaged may have any base', () => {
    const source = ['m.py: R(); U(Unres); X(); A(X, R)'];
    expect(cutsOf(source, {}, ['X'])).toEqual({ U: [0], A: [1] });
  });
});

/** Where the name of the class `name` stands in `text`. */
function classAt(text: string, name: string): Position {
  const row = text.split('\n').findIndex((line) => line.includes(`class ${name}`));
  return { row, column: (text.split('\n')[row] ?? '').indexOf(`class ${name}`) + 6 };
}

/** The names hidden of `Open(Unres)`, `Known` and `Kid(Known, Unres)`, by class. */
function namesOf(members: Readonly<Record<string, readonly string[]>>) {
  const rows = [
    { name: 'Open', bases: ['Unres'] },
    { name: 'Known', bases: [] },
    { name: 'Kid', bases: ['Known', 'Unres'] },
    { name: 'Apart', bases: [] },
  ];
  const classes = rows.map(({ name, bases }, row) =>
    classOf({
      name,
      position: { row, column: 6 },
      bases: bases.map((base) => ({ parts: [base], subscript: false, site: base })),
      members: (members[name] ?? []).map((member) => ({
        name: member,
        kind: 'def' as const,
        conditional: false,
      })),
    }),
  );
  const cuts = basesToCut(
    new Map([[wsPath('m.py'), { pythonClasses: { classes, renames: [] }, refSites: [] }]]),
    (_, base) => (base === 'Unres' ? UNKNOWN : { isUnknown: false, places: [classOnRow(1)] }),
  );
  return Object.fromEntries(
    (cuts.get(wsPath('m.py')) ?? []).flatMap(({ names, position }) =>
      names === undefined ? [] : [[rows[position.row]?.name, names]],
    ),
  );
}

// An unknown base may have the name whose absence they rest on: `__iter__`, `__add__`, the attribute itself.
describe('basesToCut: names that Python runs only because another is absent', () => {
  it.each<
    readonly [
      string,
      Readonly<Record<string, readonly string[]>>,
      Readonly<Record<string, readonly string[]>>,
    ]
  >([
    [
      'of an open class',
      { Open: ['__getattr__', 'go', '__getattribute__', '__getitem__', '__add__'] },
      { Open: ['__getattr__', '__getattribute__', '__getitem__'] },
    ],
    ['`__getitem__` stays beside an `__iter__`', { Open: ['__getitem__', '__iter__'] }, {}],
    [
      'of a base that an open class shows, where it is written',
      { Known: ['__getattr__', '__getitem__'] },
      { Known: ['__getattr__', '__getitem__'] },
    ],
    [
      'its `__iter__` counts for `__getitem__` of the class',
      { Known: ['__iter__'], Kid: ['__getitem__'] },
      {},
    ],
    ['not of a class that no open one shows', { Apart: ['__getattr__', '__getitem__'] }, {}],
    [
      'a reflected operator of any class: the left side may be the open one',
      { Apart: ['__radd__', '__rmatmul__', '__repr__', '__round__'] },
      { Apart: ['__radd__', '__rmatmul__'] },
    ],
  ])('%s', (_, members, expected) => {
    expect(namesOf(members)).toEqual(expected);
  });
});

describe('withoutBases: the text without them', () => {
  it('a hidden name is another of its length, wherever the whole name stands', () => {
    const source =
      'class A(U):\n    def __radd__(self, o): return self.__radd__\n    def my__radd__(self): pass\n';
    const shown = withoutBases(source, [
      { position: { row: 0, column: 6 }, bases: new Set([0]), names: ['__radd__'] },
    ]);
    expect(shown).toHaveLength(source.length);
    expect(shown).toBe(
      `class A( ):\n    def ${UNBOUND}_radd__(self, o): return self.${UNBOUND}_radd__\n    def my__radd__(self): pass\n`,
    );
  });

  it.each<readonly [string, string, readonly number[], string]>([
    ['the only base', 'class A(Unres): pass', [0], 'class A(     ): pass'],
    [
      'the first of two: its comma goes too',
      'class A(Unres, Generic[T]): pass',
      [0],
      'class A(       Generic[T]): pass',
    ],
    ['the last of two', 'class A(Root, Unres): pass', [1], 'class A(Root,      ): pass'],
    [
      'the middle one, with no space between them',
      'class A(Root,m.Unres,Generic[T]): pass',
      [1],
      'class A(Root,        Generic[T]): pass',
    ],
    [
      'a metaclass and other keywords stay',
      'class A(Unres, metaclass=Meta, flag=x == 1): pass',
      [0],
      'class A(       metaclass=Meta, flag=x == 1): pass',
    ],
    [
      'a keyword before a base is not counted; `**` is none',
      'class A(flag=True, Unres, **more): pass',
      [0],
      'class A(flag=True,        **more): pass',
    ],
    [
      'a call, a splat and a comparison are bases of their own',
      'class A(make(a, b=1), *more, X if v >= (3, 9) else Y, Unres): pass',
      [1, 3],
      `class A(make(a, b=1), ${' '.repeat('*more,'.length)} X if v >= (3, 9) else Y,      ): pass`,
    ],
    [
      'a subscript with commas, brackets and a string in it',
      'class A(Unres[dict[str, int], "x,)]"], Root): pass',
      [0],
      'class A(                               Root): pass',
    ],
    [
      'a string with an escaped quote, and one of three quotes',
      `class A(Unres["a\\")"], Lib['''it's, ('''], Root): pass`,
      [0, 1],
      `class A(${' '.repeat(`Unres["a\\")"], Lib['''it's, ('''], `.length)}Root): pass`,
    ],
    [
      'type parameters with brackets of their own',
      'class A[T: (int, str)](Unres, Root): pass',
      [0],
      'class A[T: (int, str)](       Root): pass',
    ],
    [
      'a character of two units: what follows keeps its column',
      'class A(Unres["𝒳"], Root): pass',
      [0],
      `class A(${' '.repeat('Unres["𝒳"],'.length)} Root): pass`,
    ],
    ['no brackets at all', 'class A: x = (1, 2)', [0], 'class A: x = (1, 2)'],
  ])('%s', (_, source, cut, expected) => {
    expect(withoutBases(source, [{ position: classAt(source, 'A'), bases: new Set(cut) }])).toBe(
      expected,
    );
  });

  it.each(['\n', '\r\n'])(
    'bases over several lines (%j), with comments that hold commas, brackets and quotes',
    (br) => {
      const source = [
        'x = "é𝒳"',
        'class Z(Unres): pass',
        'class A(',
        "    Root,  # it's (the, first",
        '    m.Unres[',
        '        int,',
        '    ],',
        '    # Other,',
        '    Last,',
        '    metaclass=Meta,',
        '):',
        '    y = (Unres, Last)',
      ].join(br);
      const expected = [
        'x = "é𝒳"',
        'class Z(Unres): pass',
        'class A(',
        "    Root,  # it's (the, first",
        '            ',
        '            ',
        '      ',
        '    # Other,',
        '         ',
        '    metaclass=Meta,',
        '):',
        '    y = (Unres, Last)',
      ].join(br);
      const cuts = [{ position: classAt(source, 'A'), bases: new Set([1, 2]) }];
      expect(withoutBases(source, cuts)).toBe(expected);
    },
  );

  it('several classes of one file, and no other token moves', () => {
    const source = '𝒳 = 1\nclass A(Unres): pass\nclass B(A, Root): pass\n';
    const shown = withoutBases(source, [
      { position: classAt(source, 'A'), bases: new Set([0]) },
      { position: classAt(source, 'B'), bases: new Set([1]) },
    ]);
    expect(shown).toBe('𝒳 = 1\nclass A(     ): pass\nclass B(A,     ): pass\n');
    expect(shown).toHaveLength(source.length);
  });
});

/** The text of a line from `at` to the end of the name there. */
const wordAt = (text: string, { row, column }: Position): string | undefined =>
  /^[\p{ID_Continue}]+/u.exec((text.split('\n')[row] ?? '').slice(column))?.[0];

const CM = [
  'class Root(Top): pass',
  'class Kid(',
  '    lib.Mixin[T],  # a comment',
  '    Root,',
  '    metaclass=Meta,',
  '):',
  '    def held(self):',
  '        with super().held() as one, super( ) . other() as two: pass',
  '        self.held(); up.super().held(); mysuper().held()',
].join('\n');
/** The first `name` at or after `row` of `text`. */
const nameAt = (text: string, row: number, before: string): Position => ({
  row,
  column: (text.split('\n')[row] ?? '').indexOf(before) + before.length,
});
const call = (id: string, position: Position, over: Partial<RefSite> = {}): RefSite =>
  siteOf({ id, kind: 'call', position, scope: 'held', computedReceiver: true, ...over });
const KID = classOf({
  name: 'Kid',
  position: { row: 1, column: 6 },
  bases: [
    { parts: ['lib', 'Mixin'], subscript: true, site: 'b0' },
    { parts: ['Root'], subscript: false, site: 'b1' },
  ],
  members: [{ name: 'held', kind: 'def', conditional: false, node: 'held' }],
});
const BASES = [
  siteOf({ id: 'b0', kind: 'base', position: { row: 2, column: 8 }, nameParts: ['lib', 'Mixin'] }),
  siteOf({ id: 'b1', kind: 'base', position: { row: 3, column: 4 }, nameParts: ['Root'] }),
];
const CALLS = [
  call('held', nameAt(CM, 7, 'super().')),
  call('other', nameAt(CM, 7, 'super( ) . ')),
];

describe('withSupers: a copy of the class, to ask what `super().m` is', () => {
  const file = (over: Partial<LookupPythonClass> = {}, sites = [...BASES, ...CALLS]) => ({
    pythonClasses: { classes: [{ ...KID, ...over }], renames: [] },
    refSites: sites,
  });

  it('nothing of the file moves or changes: the copy comes after its last line', () => {
    for (const text of [CM, `${CM}\n`]) {
      const shown = withSupers(text, file()).text;
      expect(shown.startsWith(`${text}\n`)).toBe(true);
      // A name no source can hold, so that no name of the file is bound again.
      const added = shown.slice(text.length).split('\n');
      expect(added.filter((line) => /^\s*class /.test(line))).toEqual([
        expect.stringMatching(/^class ǃ\d+\(/u),
      ]);
      expect(added.some((line) => /^\s*(?:Kid|Root|held)\b/.test(line))).toBe(false);
    }
  });

  it('the copy has the bases of the class, in their order, and not its metaclass', () => {
    const shown = withSupers(CM, file()).text.slice(CM.length);
    expect(shown).toMatch(/class ǃ\d+\(\s*lib\.Mixin\[T\]\s*,\s*Root\s*,?\s*\)\s*:\s*pass/u);
    expect(shown).not.toContain('Meta');
  });

  it('each `super().m` is asked where `m` is read of the copy, and of an object of it', () => {
    const { asks, text } = withSupers(CM, file());
    expect([...asks.keys()].toSorted()).toEqual(['held', 'other']);
    for (const [id, { names }] of asks) {
      const rows = text.split('\n');
      const before = names.map(({ row, column }) => (rows[row] ?? '').slice(0, column));
      expect(names.map((position) => wordAt(text, position))).toEqual([id, id]);
      expect(before[0]).toMatch(/(?:^|\W)ǃ\d+\.$/u);
      expect(before[1]).toMatch(/ǃ\d+\(\)\.$/u);
    }
  });

  // Sprint 15C2-1: `super().p` that is read, as a property is, is asked as one that is called.
  it('a member that is read and not called is asked in the same way', () => {
    const text = 'class Kid(Root):\n    def held(self):\n        return super().p, self.p';
    const { asks, text: shown } = withSupers(text, {
      pythonClasses: {
        renames: [],
        classes: [
          {
            ...KID,
            position: { row: 0, column: 6 },
            bases: [{ parts: ['Root'], subscript: false, site: 'b1' }],
          },
        ],
      },
      refSites: [
        siteOf({ id: 'b1', kind: 'base', position: { row: 0, column: 10 } }),
        call('p', nameAt(text, 2, 'super().'), { kind: 'reference' }),
        call('own', nameAt(text, 2, 'super().p, self.'), {
          kind: 'reference',
          nameParts: ['self', 'p'],
        }),
      ],
    });
    expect([...asks.keys()]).toEqual(['p']);
    const { bases, names } = asks.get('p') ?? { bases: [], names: [] };
    expect(names.map((position) => wordAt(shown, position))).toEqual(['p', 'p']);
    expect(bases.map(([own]) => own)).toEqual([{ row: 0, column: 10 }]);
  });

  it('each base of the class is paired with the same base of the copy', () => {
    const { asks, text } = withSupers(CM, file());
    const bases = asks.get('held')?.bases ?? [];
    expect(bases.map(([own]) => own)).toEqual([
      { row: 2, column: 8 },
      { row: 3, column: 4 },
    ]);
    expect(bases.map(([, copied]) => wordAt(text, copied))).toEqual(['Mixin', 'Root']);
    for (const [, { row }] of bases) expect(row).toBeGreaterThanOrEqual(CM.split('\n').length);
  });

  it('two classes have a copy each', () => {
    const two = `${CM}\nclass Two(Root):\n    def m(self): super().held()`;
    const { asks, text } = withSupers(two, {
      pythonClasses: {
        renames: [],
        classes: [
          KID,
          classOf({
            name: 'Two',
            position: { row: 9, column: 6 },
            bases: [{ parts: ['Root'], subscript: false, site: 'b2' }],
            members: [{ name: 'm', kind: 'def', conditional: false, node: 'm' }],
          }),
        ],
      },
      refSites: [
        ...BASES,
        siteOf({ id: 'b2', kind: 'base', position: { row: 9, column: 10 } }),
        ...CALLS,
        call('again', nameAt(two, 10, 'super().'), { scope: 'm', nameParts: ['held'] }),
      ],
    });
    const copyOf = (id: string): string | undefined => {
      const at = asks.get(id)?.names[0];
      return at && /(ǃ\d+)\.$/u.exec((text.split('\n')[at.row] ?? '').slice(0, at.column))?.[1];
    };
    expect(copyOf('held')).toMatch(/^ǃ\d+$/u);
    expect(copyOf('again')).toMatch(/^ǃ\d+$/u);
    expect(copyOf('again')).not.toBe(copyOf('held'));
    expect(asks.get('again')?.bases).toHaveLength(1);
  });

  // `super(Root, self)` is what comes after Root, which no copy of Kid says.
  it('`super()` alone is asked, also when the member is on the next line', () => {
    const own = 'class Kid(Root):\n    def held(self):\n        ';
    const asksIn = (body: string, before: string, row: number) => {
      const text = own + body;
      const sites = [BASES[1] ?? siteOf({ id: 'b1', kind: 'base' })].map((site) => ({
        ...site,
        position: { row: 0, column: 10 },
      }));
      const bases = [{ parts: ['Root'], subscript: false, site: 'b1' }];
      const given = file({ position: { row: 0, column: 6 }, bases }, [
        ...sites,
        call('held', nameAt(text, row, before)),
      ]);
      const { asks, text: shown } = withSupers(text, given);
      return [[...asks.keys()], shown === text];
    };
    expect(asksIn('super().held()', 'super().', 2)).toEqual([['held'], false]);
    expect(asksIn('(super()\n            .held())', '.', 3)).toEqual([['held'], false]);
    expect(asksIn('super(Root, self).held()', 'super(Root, self).', 2)).toEqual([[], true]);
  });

  it.each<readonly [string, PythonFile]>([
    ['no class', { refSites: CALLS }],
    ['no call of a member', file({}, BASES)],
    [
      'a call on something else than `super()`',
      file({}, [
        ...BASES,
        call('self', nameAt(CM, 8, 'self.'), { nameParts: ['held'] }),
        call('up', nameAt(CM, 8, 'up.super().'), { nameParts: ['held'] }),
        call('my', nameAt(CM, 8, 'mysuper().'), { nameParts: ['held'] }),
      ]),
    ],
    ['a class in a function: its names are not the module’s', file({ container: 'function' })],
    ['a class in a class', file({ container: 'class' })],
    [
      'a def of no class',
      file(
        {},
        CALLS.map((site) => ({ ...site, scope: 'elsewhere' })),
      ),
    ],
  ])('%s: the text is as it was', (_, given) => {
    const { asks, text } = withSupers(CM, given);
    expect(text).toBe(CM);
    expect(asks.size).toBe(0);
  });
});
