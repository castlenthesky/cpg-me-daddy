// Which definers a ty answer reaches (loop 15 decisions 679, 682 to 685 and 694; sprint 15A). The replies are
// the shapes ty 1.5.0 was seen to give, and the expected links are read off those decisions, never off the
// code. engine-ty-real.test.ts asks the real server.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { loc } from '../test/fake-lsp';
import type { DefinitionLookup, LookupPythonClass, RefSite, Resolution } from './contract';
import type { PlaceContext } from './lsp/link';
import { placeBlanked, placeTy } from './ty-place';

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
