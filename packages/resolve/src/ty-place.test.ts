// Which definers a ty answer reaches (loop 15 decisions 679, 682 to 685 and 694; sprint 15A). The replies are
// the shapes ty 1.5.0 was seen to give, and the expected links are read off those decisions, never off the
// code. engine-ty-real.test.ts asks the real server.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { loc } from '../test/fake-lsp';
import type { DefinitionLookup, LookupPythonClass, RefSite, Resolution } from './contract';
import type { PlaceContext } from './lsp/link';
import type { SuperAsk } from './ty-bases';
import {
  isBehindSuper,
  placeBlanked,
  placeKnown,
  placeSuper,
  placeTy,
  withinReach,
} from './ty-place';

const M = wsPath('m.py');
const W = wsPath('w.py');
/** Row of `m.py`, to the definer whose name stands there; any other row is a variable. */
const DEFINERS: readonly string[] = [
  'one().',
  'two().',
  'Base#',
  'Child#',
  'Tool#__call__().',
  'Pick#__call__().',
  'H#cb.',
  'H#go().',
  '',
  'P#y.',
  'P#y().',
  'Q#y().',
];
const fqn = (name: string) => `\`m.py\`/${name}`;
const VARIABLE = 50;
const at = (...names: readonly (string | number)[]) =>
  names.map((name) =>
    loc('file:///ws/m.py', typeof name === 'number' ? name : DEFINERS.indexOf(name), 4),
  );

const ctx: PlaceContext = {
  canonical: async (uri) => wsPath(uri.replace('file:///ws/', '')),
  isIndexed: () => true,
  symbolAt: (_, row) => {
    const name = DEFINERS[row];
    return name === undefined ? undefined : fqn(name);
  },
  warming: false,
  resolvedBy: 'ty',
};
const DEFINITIONS: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: () => undefined,
  hasSymbol: (name) => name === '`w.py`/len().',
  isIndexed: () => true,
  importBindings: () => [],
  dunderAll: () => undefined,
  exactDunderAll: () => undefined,
};
const site = (name: string, over: Partial<RefSite> = {}): RefSite => ({
  id: 's',
  nodeId: 's',
  filePath: M,
  kind: 'call',
  scope: 'use',
  position: { row: 90, column: 0 },
  nameParts: [name],
  ...over,
});
const sources = (hover?: string, types: readonly unknown[] = [], over = {}) => ({
  definitions: { ...DEFINITIONS, ...over },
  ask: async (method: string) =>
    method === 'textDocument/hover'
      ? hover === undefined
        ? null
        : { contents: { kind: 'plaintext', value: hover } }
      : types,
});
const links = ({ status, target, candidates }: Resolution) => [
  status,
  ...(candidates ?? (target === undefined ? [] : [target])).map((one) => one.fqn),
];

describe('a called variable: all that its type names, or nothing (decision 682)', () => {
  it.each<
    readonly [string, readonly (string | number)[], string, readonly string[], readonly string[]]
  >([
    ['one function', ['one().', VARIABLE], 'def one() -> None', [], ['resolved', 'one().']],
    [
      'two functions',
      ['one().', 'two().', VARIABLE],
      '(def one() -> None) | (def two() -> None)',
      [],
      ['ambiguous', 'one().', 'two().'],
    ],
    [
      'a function that returns a union is one function',
      ['one().', VARIABLE],
      'def one() -> int | str',
      [],
      ['resolved', 'one().'],
    ],
    [
      'one of two functions',
      ['one().', VARIABLE],
      '(def one() -> None) | (def two() -> None)',
      [],
      ['unresolved'],
    ],
    [
      'a function or a value of no known type',
      ['one().', VARIABLE],
      'Unknown | (def one() -> None)',
      [],
      ['unresolved'],
    ],
    ['one object', ['Tool#__call__().', VARIABLE], 'Tool', [], ['resolved', 'Tool#__call__().']],
    [
      'an object of a generic class',
      ['Tool#__call__().', VARIABLE],
      'Tool[int | str]',
      [],
      ['resolved', 'Tool#__call__().'],
    ],
    ['an object or None', ['Tool#__call__().', VARIABLE], 'Tool | None', [], ['unresolved']],
    ['a bare signature', ['one().', VARIABLE], '() -> None', [], ['unresolved']],
    ['a class', [VARIABLE], 'type[Child]', ['Child#'], ['resolved', 'Child#']],
    ['a class, written out', [VARIABLE], "<class 'Child'>", ['Child#'], ['resolved', 'Child#']],
    [
      'two classes',
      [VARIABLE],
      'type[Base | Child]',
      ['Base#', 'Child#'],
      ['ambiguous', 'Base#', 'Child#'],
    ],
    [
      'two classes, one of them not named',
      [VARIABLE],
      'type[Base | Child]',
      ['Base#'],
      ['unresolved'],
    ],
    ['a class or an unknown one', [VARIABLE], 'type[Base | Unknown]', ['Base#'], ['unresolved']],
    [
      'a class or a function',
      ['one().', VARIABLE],
      'type[Base] | (def one() -> None)',
      ['Base#'],
      ['unresolved'],
    ],
    ['a value of no known type', ['Tool#__call__().', VARIABLE], 'Unknown', [], ['unresolved']],
    ['an unknown class', [VARIABLE], 'type[Unknown]', ['Base#'], ['unresolved']],
  ])('%s', async (_, definition, hover, types, expected) => {
    const answer = await placeTy(site('g'), at(...definition), ctx, sources(hover, at(...types)));
    const [status, ...targets] = expected;
    expect(links(answer)).toEqual([status, ...targets.map(fqn)]);
  });

  it('no hover: nothing is known of it', async () => {
    const answer = await placeTy(site('g'), at('one().', VARIABLE), ctx, sources());
    expect(links(answer)).toEqual(['unresolved']);
  });

  it('a variable that is read and not called gets no target (C-RESOLVE: a use names functions and classes)', async () => {
    const read = site('g', { kind: 'reference' });
    const answer = await placeTy(read, at('one().', VARIABLE), ctx, sources('def one() -> None'));
    expect(links(answer)).toEqual(['unresolved']);
  });
});

const BASE: LookupPythonClass = {
  name: 'Base',
  position: { row: 2, column: 6 },
  typeFqn: fqn('Base#'),
  container: 'module',
  decorators: [],
  bases: [],
  members: [
    {
      name: 'make',
      kind: 'def',
      conditional: false,
      node: 'make',
      receiver: 'cls',
      captures: ['inner'],
    },
  ],
  writes: [],
};

describe('`cls(...)` in a method is its class (decision 682)', () => {
  it.each<readonly [string, RefSite, Partial<LookupPythonClass>, readonly string[]]>([
    ['in the method', site('cls', { scope: 'make' }), {}, ['resolved', 'Base#']],
    ['in a function inside it', site('cls', { scope: 'inner' }), {}, ['resolved', 'Base#']],
    ['in another function', site('cls', { scope: 'use' }), {}, ['unresolved']],
    [
      'another name there, which may hold an outer class',
      site('other', { scope: 'make' }),
      {},
      ['unresolved'],
    ],
    [
      'a class whose text does not parse whole',
      site('cls', { scope: 'make' }),
      { damaged: true },
      ['unresolved'],
    ],
  ])('%s', async (_, ref, over, expected) => {
    const pythonClasses = () => ({ classes: [{ ...BASE, ...over }], variables: [] });
    const given = sources('type[Self@make]', [], { pythonClasses });
    const answer = await placeTy(ref, at(VARIABLE), ctx, given);
    const [status, ...targets] = expected;
    expect(links(answer)).toEqual([status, ...targets.map(fqn)]);
  });
});

describe('a name that is a definer itself (decisions 679, 683, 684)', () => {
  it.each<readonly [string, string, readonly string[], string | undefined, readonly string[]]>([
    [
      'a method over what decorates it',
      'go',
      ['H#go().', 'Tool#__call__().'],
      'Tool',
      ['resolved', 'H#go().'],
    ],
    [
      'a field that holds one object with __call__',
      'cb',
      ['H#cb.', 'Tool#__call__().'],
      'Tool',
      ['resolved', 'Tool#__call__().'],
    ],
    [
      'a field that may hold something else',
      'cb',
      ['H#cb.', 'Tool#__call__().'],
      'Tool | Unknown',
      ['resolved', 'H#cb.'],
    ],
    ['a method known under another name', 'alias', ['H#go().'], undefined, ['resolved', 'H#go().']],
    [
      'two methods known under another name',
      'alias',
      ['H#go().', 'one().'],
      undefined,
      ['ambiguous', 'H#go().', 'one().'],
    ],
  ])('%s', async (_, name, definition, hover, expected) => {
    const answer = await placeTy(site(name), at(...definition), ctx, sources(hover));
    const [status, ...targets] = expected;
    expect(links(answer)).toEqual([status, ...targets.map(fqn)]);
  });
});

describe('uses that are no call (decision 685)', () => {
  it.each<readonly [RefSite['kind'], string, readonly string[]]>([
    ['type', 'Base#', [fqn('Base#')]],
    ['type', 'one().', []],
    ['reference', 'one().', [fqn('one().')]],
    ['reference', 'H#cb.', []],
  ])('%s of %s', async (kind, name, expected) => {
    const answer = await placeTy(site('x', { kind }), at(name), ctx, sources());
    expect(links(answer).slice(1)).toEqual(expected);
  });
});

describe('a module is no target (C-RESOLVE)', () => {
  it.each<readonly [RefSite['kind'], string]>([
    ['import', 'module-binding'],
    ['call', 'no-definition'],
  ])('%s', async (kind, reason) => {
    const answer = await placeTy(site('m', { kind }), at(''), ctx, sources());
    expect(answer).toMatchObject({ status: 'unresolved', reason });
  });
});

const TWO_NAMES = () => [
  { module: 'w', relativeDepth: 0, imported: 'Base', local: 'Base' },
  { module: 'v', relativeDepth: 0, imported: 'Child', local: 'Child' },
];
const ONE_IN_W = (file: string) =>
  file === W ? [{ module: 'x', relativeDepth: 0, imported: 'one', local: 'one' }] : [];

describe('the other branch of a hidden import (loop 15 decisions 694, 698)', () => {
  it.each<readonly [string, string, string, readonly string[]]>([
    ['half of what the name may be', 'Base#', "<class 'Base'> | Unknown", ['unresolved']],
    ['all of it: the import is not in the union', 'Base#', "<class 'Base'>", ['resolved', 'Base#']],
    [
      'a name that no hidden import binds',
      'Child#',
      "<class 'Child'> | Unknown",
      ['resolved', 'Child#'],
    ],
  ])('%s', async (_, name, hover, expected) => {
    const answer = await placeBlanked(
      site(name.replace('#', '')),
      at(name),
      ctx,
      sources(hover, [], { importBindings: TWO_NAMES }),
      { modules: new Set(['w']), wildcards: [] },
    );
    const [status, ...targets] = expected;
    expect(links(answer)).toEqual([status, ...targets.map(fqn)]);
  });
});

describe('in a file with a hidden wildcard import (decision 694)', () => {
  const hidden = { modules: new Set(['w']), wildcards: [W] };
  it('a name the wildcard declares is not what else has that name; another name is', async () => {
    const name = await placeBlanked(site('len'), at('one().'), ctx, sources(), hidden);
    const other = await placeBlanked(site('one'), at('one().'), ctx, sources(), hidden);
    expect([links(name), links(other)]).toEqual([['unresolved'], ['resolved', fqn('one().')]]);
  });

  it('nor what the wildcard file itself imports', async () => {
    const given = sources(undefined, [], { importBindings: ONE_IN_W });
    expect(links(await placeBlanked(site('one'), at('one().'), ctx, given, hidden))).toEqual([
      'unresolved',
    ]);
  });

  it('a method of the same name is no name of the wildcard', async () => {
    const method = site('len', { computedReceiver: true });
    const answer = await placeBlanked(method, at('H#go().'), ctx, sources(), hidden);
    expect(links(answer)).toEqual(['resolved', fqn('H#go().')]);
  });
});

const rowOf = (file: string, row: number) => loc(`file:///ws/${file}`, row, 4);
const reach = (...rows: readonly number[]): Pick<RefSite, 'reaches'> => ({
  reaches: rows.map((row) => ({ position: { row, column: 4 }, fqn: fqn(DEFINERS[row] ?? '') })),
});

// ty names every binding of a name in its scope, wherever it stands; RefSite.reaches says which can have run.
// Rows 9 to 11 of `m.py`: `y = property(f)` in P, a def `y` in P, a def `y` in Q.
describe('what ty names for a name, by what the name can reach there', () => {
  const imported = { module: 'w', relativeDepth: 0, imported: 'y', local: 'y' };

  it.each<readonly [string, readonly unknown[], Partial<RefSite>, readonly string[]]>([
    // Python runs a decorator before its def has the name: `@y.setter` reads the field, which is no function.
    ['`@y.setter`: not the def it decorates', [rowOf('m.py', 9), rowOf('m.py', 10)], reach(9), []],
    ['nor a def below that', [rowOf('m.py', 9), rowOf('m.py', 11)], reach(9), []],
    ['but the getter above it', [rowOf('m.py', 10), rowOf('m.py', 11)], reach(10), ['P#y().']],
    [
      'both where both can have run',
      [rowOf('m.py', 10), rowOf('m.py', 11)],
      reach(10, 11),
      ['P#y().', 'Q#y().'],
    ],
    [
      'and all it names where order does not decide',
      [rowOf('m.py', 10), rowOf('m.py', 11)],
      {},
      ['P#y().', 'Q#y().'],
    ],
    [
      'a place in another file is no binding of this one',
      [rowOf('w.py', 10)],
      reach(9),
      ['P#y().'],
    ],
    ['nor is a place of another name', [rowOf('m.py', 0)], reach(9), ['one().']],
    [
      'a member, `x.y`, is not the name',
      [rowOf('m.py', 10)],
      { ...reach(9), nameParts: ['x', 'y'] },
      ['P#y().'],
    ],
    ['nothing for the builtin', [rowOf('m.py', 10)], { reaches: [{ builtin: true }] }, []],
    // The loop variable may hold anything, so the def beside it is not the answer.
    [
      'nothing beside a loop variable',
      [rowOf('m.py', 10)],
      { reaches: [...(reach(10).reaches ?? []), { position: { row: 12, column: 4 } }] },
      [],
    ],
    // ty left the import out: what it says at the import itself.
    [
      'what an import that is reached names',
      [rowOf('m.py', 10)],
      { reaches: [{ position: { row: 2, column: 14 }, binding: imported }] },
      ['two().'],
    ],
  ])('%s', async (_, result, over, expected) => {
    const ref = site('y', { kind: 'reference', ...over });
    const given = {
      ...sources(),
      ask: async (method: string, position?: { row: number; column: number }) =>
        method === 'textDocument/definition' && position?.row === 2 && position.column === 14
          ? [rowOf('w.py', 1)]
          : null,
    };
    const answer = await placeTy(ref, await withinReach(ref, result, ctx, given), ctx, given);
    expect(links(answer).slice(1)).toEqual(expected.map(fqn));
  });
});

// After a `del` the name is nothing at all, whatever ty still says of the import it had.
describe('what ty names for a name that can reach nothing', () => {
  it.each([
    ['the name in this file', rowOf('m.py', 10)],
    ['the name in another file', rowOf('w.py', 10)],
    ['what another file calls by another name', rowOf('w.py', 0)],
  ])('not %s, and ty is asked nothing else', async (_, place) => {
    const asked: string[] = [];
    const ask = async (method: string) => void asked.push(method);
    const ref = site('y', { kind: 'reference', reaches: [] });
    expect(await withinReach(ref, [place], ctx, { ...sources(), ask })).toEqual([]);
    expect(asked).toEqual([]);
  });
});

// Decision 715 and C1: what `super().m()` is, asked at a copy of its class. ty prints `& Unknown` on what a
// base it does not know may hide.
describe('`super().m()`, from the copy of its class', () => {
  const NAMES = [
    { row: 100, column: 3 },
    { row: 100, column: 8 },
  ] as const;
  const FIRST = [
    { row: 5, column: 9 },
    { row: 99, column: 9 },
  ] as const;
  const SECOND = [
    { row: 5, column: 20 },
    { row: 99, column: 20 },
  ] as const;
  const DEF = 'def go(self) -> int';
  /** What is defined at each place, `row:column`, and the type at the object's name. */
  const from = (
    hover: string | undefined,
    defined: Readonly<Record<string, readonly unknown[]>>,
  ) => ({
    definitions: DEFINITIONS,
    ask: async (method: string, position = { row: -1, column: -1 }) => {
      const { row, column } = position;
      if (method !== 'textDocument/hover')
        return defined[`${String(row)}:${String(column)}`] ?? null;
      const isObject = row === NAMES[1].row && column === NAMES[1].column;
      return isObject && hover !== undefined ? { contents: { value: hover } } : null;
    },
  });
  const GO = at('H#go().');
  const SAME = { '100:3': GO, '100:8': GO, '5:9': at('Base#'), '99:9': at('Base#') };
  const answered = async (
    hover: string | undefined,
    defined: Readonly<Record<string, readonly unknown[]>>,
    asked: SuperAsk = { names: NAMES, bases: [FIRST] },
    context: PlaceContext = ctx,
    name = 'go',
    isBehind = false,
  ) =>
    links(
      await placeSuper(
        site(name, { computedReceiver: true }),
        asked,
        context,
        from(hover, defined),
        isBehind,
      ),
    );

  it('the method both names lead to, each base the class’s own', async () => {
    expect(await answered(DEF, SAME)).toEqual(['resolved', fqn('H#go().')]);
    expect(await answered('_GeneratorContextManager[Part, None, None]', SAME)).toEqual([
      'resolved',
      fqn('H#go().'),
    ]);
  });

  it.each<readonly [string, string | undefined, Readonly<Record<string, readonly unknown[]>>]>([
    ['no type', undefined, SAME],
    ['an unknown type', 'Unknown', SAME],
    ['a base ty does not know may hide it', '(def go(self) -> int) & Unknown', SAME],
    ['one member of a union may be hidden', '(def go(self) -> int) | (int & Unknown)', SAME],
    [
      'the class and its object lead to two things: a metaclass method',
      DEF,
      { ...SAME, '100:3': at('one().') },
    ],
    ['nothing on the object', DEF, { ...SAME, '100:8': [] }],
    ['nothing on either', DEF, { ...SAME, '100:3': [], '100:8': [] }],
    ['the copy’s base is another class: `class A(A)`', DEF, { ...SAME, '99:9': at('Child#') }],
    ['a base with no definition', DEF, { ...SAME, '5:9': [], '99:9': [] }],
    ['a field, not a function', DEF, { ...SAME, '100:3': at('H#cb.'), '100:8': at('H#cb.') }],
    ['a class, not a function', DEF, { ...SAME, '100:3': at('Base#'), '100:8': at('Base#') }],
  ])('%s: no link', async (_, hover, defined) => {
    expect(await answered(hover, defined)).toEqual(['unresolved']);
  });

  it('every base is compared, not the first alone', async () => {
    const both = { names: NAMES, bases: [FIRST, SECOND] };
    const same = { ...SAME, '5:20': at('Child#'), '99:20': at('Child#') };
    expect(await answered(DEF, same, both)).toEqual(['resolved', fqn('H#go().')]);
    expect(await answered(DEF, { ...same, '99:20': at('Tool#') }, both)).toEqual(['unresolved']);
  });

  it('a method of a library is external', async () => {
    const outside: PlaceContext = {
      ...ctx,
      canonical: async () => undefined,
      outside: () => 'library',
    };
    expect(await answered(DEF, SAME, undefined, outside)).toEqual(['external']);
    // Found while reading pydantic-ai: ty names `object.__init__` for the one a dataclass generates.
    expect(await answered('(x: int) -> None', SAME, undefined, outside, '__init__')).toEqual([
      'unresolved',
    ]);
  });

  // A dataclass between the class and a written `__init__` generates its own, which ty shows by its fields
  // and names the written one for. A def shows as one; one under a decorator with no types shows `(...)`.
  it.each<readonly [string, readonly string[]]>([
    ['(x: int) -> None', ['unresolved']],
    ['() -> None', ['unresolved']],
    ['bound method Kid.__init__(x: int) -> None', ['resolved', fqn('H#go().')]],
    ['def __init__(x: int) -> None', ['resolved', fqn('H#go().')]],
    ['(...) -> Unknown', ['resolved', fqn('H#go().')]],
  ])('`super().__init__` of type `%s`', async (type, expected) => {
    expect(await answered(type, SAME, undefined, undefined, '__init__')).toEqual(expected);
  });

  // C3: ty named what stands behind the member at the site itself, so the copy has to name the member.
  it.each<readonly [string, string, readonly (string | number)[], readonly string[]]>([
    ['the def under the decorator', 'go', ['H#go().'], ['resolved', fqn('H#go().')]],
    ['the def and its wrapper', 'go', ['one().', 'H#go().'], ['resolved', fqn('H#go().')]],
    ['a field', 'cb', ['H#cb.'], ['resolved', fqn('H#cb.')]],
    ['the wrapper alone: no link to it', 'go', ['one().'], ['unresolved']],
    ['nothing', 'go', [], ['unresolved']],
  ])('ty named a wrapper at the site, and at the copy %s', async (_, name, places, expected) => {
    const defined = { ...SAME, '100:3': at(...places), '100:8': at(...places) };
    expect(await answered(DEF, defined, undefined, undefined, name, true)).toEqual(expected);
  });

  it.each<readonly [string, readonly (string | number)[], string, Partial<RefSite>, boolean]>([
    ['a wrapper alone', ['one().'], 'super().', {}, true],
    ['two wrappers', ['one().', 'two().'], 'super().', {}, true],
    ['a variable of the workspace', [VARIABLE], 'super().', {}, true],
    ['the member and its wrapper', ['one().', 'H#go().'], 'super().', {}, false],
    ['the member', ['H#go().'], 'super().', {}, false],
    ['nothing', [], 'super().', {}, false],
    ['a wrapper, of another receiver', ['one().'], 'this().', {}, false],
    ['a wrapper, of a site that is no call', ['one().'], 'super().', { kind: 'reference' }, false],
  ])('ty names %s: asked at the copy or not', async (_, places, receiver, over, expected) => {
    const ref = site('go', {
      computedReceiver: true,
      position: { row: 0, column: receiver.length },
      ...over,
    });
    const { ask } = from(DEF, {});
    const read = { definitions: DEFINITIONS, ask, text: `${receiver}go()` };
    expect(await isBehindSuper(ref, at(...places), ctx, read)).toBe(expected);
  });

  it('a type without a name is no generated `__init__` under any other name', async () => {
    expect(await answered('(x: int) -> None', SAME)).toEqual(['resolved', fqn('H#go().')]);
  });

  it('no reply is a lost answer, not none', async () => {
    const answer = await placeSuper(
      site('go', { computedReceiver: true }),
      { names: NAMES, bases: [FIRST] },
      ctx,
      { definitions: DEFINITIONS, ask: async () => undefined },
    );
    expect(answer).toMatchObject({ status: 'unresolved', reason: 'provider-error' });
  });
});

// Sprint 15C2-1. An object prints a property as what it gives, the class prints it as `property`: whether a
// base that ty knows nothing of may hide it is said at the class.
describe('placeSuper of a member that is read, not called', () => {
  type Pair = readonly [string, string];
  const [ON_CLASS, ON_OBJECT, OWN, COPIED] = ['9:3', '9:8', '5:9', '8:9'] as const;
  const read = async (
    [classType, objectType]: Pair,
    [onClass, onObject]: Pair,
    [own, copied]: Pair = ['Base#', 'Base#'],
  ) => {
    const defined: Readonly<Record<string, readonly unknown[]>> = {
      [ON_CLASS]: onClass === '' ? [] : at(onClass),
      [ON_OBJECT]: onObject === '' ? [] : at(onObject),
      [OWN]: at(own),
      [COPIED]: at(copied),
    };
    return links(
      await placeSuper(
        site('go', { kind: 'reference', computedReceiver: true }),
        {
          names: [
            { row: 9, column: 3 },
            { row: 9, column: 8 },
          ],
          bases: [
            [
              { row: 5, column: 9 },
              { row: 8, column: 9 },
            ],
          ],
        },
        ctx,
        {
          definitions: DEFINITIONS,
          ask: async (method: string, position = { row: -1, column: -1 }) => {
            const place = `${String(position.row)}:${String(position.column)}`;
            if (method !== 'textDocument/hover') return defined[place] ?? null;
            return { contents: { value: place === ON_CLASS ? classType : objectType } };
          },
        },
      ),
    );
  };
  const GO = 'H#go().';
  const SAME: Pair = ['Base#', 'Base#'];

  it.each<readonly [string, string, string]>([
    ['a property that gives something unknown', 'property', 'Unknown'],
    ['a method', 'def go(self) -> int', 'bound method H.go() -> int'],
  ])('%s is linked', async (_, onClass, onObject) => {
    expect(await read([onClass, onObject], [GO, GO])).toEqual(['resolved', fqn(GO)]);
  });

  it.each<readonly [string, string, Pair, Pair]>([
    ['a base ty does not know may hide it', 'property & Unknown', [GO, GO], SAME],
    ['nothing is known', 'Unknown', [GO, GO], SAME],
    ['a metaclass alone has it', 'property', [GO, ''], SAME],
    ['the class and its object lead to two things', 'property', [GO, 'one().'], SAME],
    ['a field is no function', 'property', ['H#cb.', 'H#cb.'], SAME],
    ['the base of the copy is another class', 'property', [GO, GO], ['Base#', 'Child#']],
  ])('%s: no link', async (_, onClass, places, bases) => {
    expect(await read([onClass, 'int'], places, bases)).toEqual(['unresolved']);
  });
});

const knownOf = async (hover: string | undefined, name = 'H#go().') => {
  const ref = site('go', { computedReceiver: true });
  const answer = await placeTy(ref, at(name), ctx, sources());
  return links(await placeKnown(ref, answer, ctx, sources(hover)));
};

// Decision 715: strict for the links only the second look gives.
describe('an answer of the second look', () => {
  it.each([
    'bound method H.go() -> Unknown',
    'bound method H.go() -> int & Unknown',
    '(bound method H.go() -> int) | (bound method Child.go() -> int)',
    'def go(self) -> A | Unknown',
    '(x: int) -> str',
    // The type of what a property gives: the property is still the one named.
    'int | None',
  ])('stands when ty knows what the member is: %s', async (type) => {
    expect(await knownOf(type)).toEqual(['resolved', fqn('H#go().')]);
  });

  it.each([
    'Unknown | (bound method H.go() -> int)',
    '(bound method H.go() -> int) | Unknown',
    '(bound method H.go() -> int) & Unknown',
    'int | ((bound method H.go() -> int) & Unknown)',
    'Any | (bound method H.go() -> int)',
    '(bound method H.go() -> int) & Any',
    // These three are also all that is left of `Unknown | Unknown`, `Any | Any` and `Unknown | object`, for
    // a receiver that is known in part. Nothing here says what the receiver is.
    'Unknown',
    'Any',
    'object',
    '',
  ])('is none when it may be another: %s', async (type) => {
    expect(await knownOf(type)).toEqual(['unresolved']);
  });

  // `self.part.go()`: a type that says too little is looked behind, at `part`; a doubt it shows is enough.
  it.each<readonly [string, string | undefined, readonly string[]]>([
    ['Unknown', 'Part', ['resolved', fqn('H#go().')]],
    ['object', 'Part', ['resolved', fqn('H#go().')]],
    ['Unknown', 'Unknown | Part', ['unresolved']],
    ['Any | (bound method H.go() -> int)', 'Part', ['unresolved']],
    ['Unknown | (bound method H.go() -> int)', 'Part', ['unresolved']],
    ['Unknown', undefined, ['unresolved', 'provider-error']],
  ])('a member of type %s, read of %s', async (type, receiver, expected) => {
    const text = 'self.part.go()';
    const ref = site('go', {
      nameParts: ['self', 'part', 'go'],
      position: { row: 0, column: text.indexOf('go') },
    });
    const answer = await placeTy(ref, at('H#go().'), ctx, sources(type));
    const ask = async (method: string, position?: { row: number; column: number }) => {
      if (position === undefined) return sources(type).ask(method);
      expect(position).toEqual({ row: 0, column: text.indexOf('part') });
      return receiver === undefined ? undefined : sources(receiver).ask(method);
    };
    const known = await placeKnown(ref, answer, ctx, { definitions: DEFINITIONS, ask, text });
    expect([...links(known), ...(receiver === undefined ? [known.reason] : [])]).toEqual(expected);
  });

  it('no type at all is no answer; no reply is a lost one', async () => {
    expect(await knownOf(undefined)).toEqual(['unresolved']);
    const ref = site('go');
    const answer = await placeTy(ref, at('H#go().'), ctx, sources('def go() -> int'));
    const silent = { ...sources(), ask: async () => undefined };
    expect(await placeKnown(ref, answer, ctx, silent)).toMatchObject({
      status: 'unresolved',
      reason: 'provider-error',
    });
  });

  it('nothing found is not asked about', async () => {
    const ref = site('go');
    const none = await placeTy(ref, [], ctx, sources());
    const asked: string[] = [];
    const ask = async (method: string) => asked.push(method);
    expect(await placeKnown(ref, none, ctx, { ...sources(), ask })).toBe(none);
    expect(asked).toEqual([]);
  });
});
