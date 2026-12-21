// TsPathResolver rule 5d through a built-in member that returns one of its key's type parameters
// (controller decision 533, amending 529). Every expected answer is worked out by hand from decision
// 533's text (C-RESOLVE) and the ES lib's declarations; none is read from running code.
//
// The inner site carries a built-in K and the type arguments the source writes for it
// (`receiverTypeArgs`, or a declared return's `returnTypeArgs`). When its member N's lib return names
// K's type parameter P (Map#get V, Array#at, pop and shift T, all `| undefined`), the next site is
// answered from P's argument: a built-in key as rule 5c answers it, a workspace type through rule 5b
// (read in the file where the argument is written), and only when the use is null-safe at the site.
// A member whose overloads disagree (Array#find's type-predicate overload, reduce) stays `open`, an
// argument that is not readable gives none, and a `self` result (filter) keeps no argument.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupAugmentation,
  LookupDeclaredReturn,
  LookupTypeArgument,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

const USE = 'src/use.ts';
const LIB = 'src/lib.ts';
const FOO = '`src/use.ts`/Foo#';
const FOO_RUN = '`src/use.ts`/Foo#run().';
const BAR = '`src/lib.ts`/Bar#';
const BAR_RUN = '`src/lib.ts`/Bar#run().';
const G = '`src/use.ts`/g().';
const H = '`src/use.ts`/h().';
const MAP_CLASS = '`src/use.ts`/Map#';
const MAP_GET = '`src/use.ts`/Map#get().';
const BOX = '`src/use.ts`/Box#';

const BUILTIN = 'external builtin - 0.6';
const RECV = 'unresolved receiver-unknown - 0';
const FOO_EDGE = `resolved - ${FOO_RUN} 0.8`;
const BAR_EDGE = `resolved - ${BAR_RUN} 0.8`;

type Carrier = Partial<
  Pick<
    RefSite,
    | 'receiverBuiltin'
    | 'receiverType'
    | 'receiverPath'
    | 'computedReceiver'
    | 'receiverTypeArgs'
    | 'receiverCallNullSafe'
  >
> & { readonly call?: string };

interface Row {
  readonly id: string;
  readonly parts: string;
  readonly carrier?: Carrier;
  readonly want: string;
}

const siteId = (id: string): string => `file:${USE}:CALL:f:${id}#0`;

function siteOf(row: Row, index: number): RefSite {
  const { call, ...rest } = row.carrier ?? {};
  return {
    id: siteId(row.id),
    nodeId: `file:${USE}:CALL:f:${row.id}`,
    filePath: wsPath(USE),
    kind: 'call',
    scope: '$root',
    position: { row: index, column: 2 },
    nameParts: row.parts.split('.'),
    ...rest,
    ...(call !== undefined ? { receiverCall: siteId(call) } : {}),
  };
}

const NONE: LookupAugmentation = { named: false, carried: false, merged: false };

const S: LookupTypeArgument = { builtin: 'String' };
const FOO_ARG: LookupTypeArgument = { type: 'Foo' };
const BAR_ARG: LookupTypeArgument = { type: 'Bar' };
const HOLE: LookupTypeArgument = {};

interface World {
  readonly augmented?: (name: string) => LookupAugmentation;
  /** `class Map` declared in src/use.ts (a workspace type that shadows the built-in). */
  readonly ownMap?: boolean;
  readonly returns?: Readonly<Record<string, readonly LookupDeclaredReturn[]>>;
}

function lookupOf(world: World): DefinitionLookup {
  const fqns = (file: string, name: string): string[] => {
    if (file === USE) {
      if (name === 'Foo') return [FOO];
      if (name === 'Box') return [BOX];
      if (name === 'g') return [G];
      if (name === 'h') return [H];
      if (name === 'Map' && world.ownMap === true) return [MAP_CLASS];
    }
    if (file === LIB && name === 'Bar') return [BAR];
    return [];
  };
  const members: Readonly<Record<string, LookupTypeMember>> = {
    [`${FOO}|run`]: {
      name: 'run',
      kind: 'method',
      static: false,
      fqn: FOO_RUN,
      filePath: wsPath(USE),
    },
    [`${BAR}|run`]: {
      name: 'run',
      kind: 'method',
      static: false,
      fqn: BAR_RUN,
      filePath: wsPath(LIB),
    },
    // `class Box { items: string[] }`
    [`${BOX}|items`]: {
      name: 'items',
      kind: 'property',
      static: false,
      filePath: wsPath(USE),
      typeBuiltin: 'Array',
    },
    [`${MAP_CLASS}|get`]: {
      name: 'get',
      kind: 'method',
      static: false,
      fqn: MAP_GET,
      filePath: wsPath(USE),
    },
  };
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqns(file, name)[0],
    hasSymbol: () => true,
    isIndexed: (file) => file === USE || file === LIB,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => undefined,
    definerExported: (file, name) => (fqns(file, name).length > 0 ? false : undefined),
    symbolsNamed: (file, name) => fqns(file, name),
    typeMembers: (type, name) => {
      const member = members[`${type}|${name}`];
      return member === undefined ? [] : [member];
    },
    declaredReturns: (fqn) => world.returns?.[fqn] ?? [],
    augmented: world.augmented ?? (() => NONE),
  };
}

async function answers(rows: readonly Row[], world: World = {}): Promise<string[]> {
  const resolver = new TsPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookupOf(world) });
  const { resolutions } = await resolver.resolve(wsPath(USE), rows.map(siteOf));
  return resolutions.map(
    (r, i) =>
      `${rows[i]?.id ?? '?'}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`,
  );
}

const expected = (rows: readonly Row[]): string[] => rows.map((row) => `${row.id}: ${row.want}`);

/** `C!.N()` / `C?.N()`: computedReceiver, one name part, the result null-safe at the site. */
const safe = (call: string): Carrier => ({
  computedReceiver: true,
  call,
  receiverCallNullSafe: true,
});
/** `C.N()` with no null-safety. */
const bare = (call: string): Carrier => ({ computedReceiver: true, call });

const map = (...args: LookupTypeArgument[]): Carrier => ({
  receiverType: 'Map',
  receiverTypeArgs: args,
});
const array = (...args: LookupTypeArgument[]): Carrier => ({
  receiverBuiltin: 'Array',
  receiverTypeArgs: args,
});

const CASES: Readonly<Record<string, readonly Row[]>> = {
  // `m: Map<string, Foo>; m.get(k)!.run()`: Map#get returns V | undefined; V is Foo.
  'Map#get V, a workspace type, `!`': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('get'), want: FOO_EDGE },
  ],
  // Same through receiverCall form (A): `const x = m.get(k)!; x.run()` (two name parts).
  'Map#get V through a form (A) local': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    {
      id: 'run',
      parts: 'x.run',
      carrier: { call: 'get', receiverCallNullSafe: true },
      want: FOO_EDGE,
    },
  ],
  // Not null-safe: tsc reports `possibly undefined`; the decision refuses it.
  'Map#get V without a null-safe use is refused': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: bare('get'), want: RECV },
  ],
  'a form (A) local without a null-safe use is refused': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'x.run', carrier: { call: 'get' }, want: RECV },
  ],
  // `m: Map<string, string>; m.get(k)!.trim()`: V is the built-in String, answered as rule 5c.
  'Map#get V, a built-in key': [
    { id: 'get', parts: 'm.get', carrier: map(S, S), want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: safe('get'), want: BUILTIN },
  ],
  // String has no push: rule 5c's answer for a member K lacks.
  'Map#get V, a built-in key that lacks the member': [
    { id: 'get', parts: 'm.get', carrier: map(S, S), want: BUILTIN },
    { id: 'push', parts: 'push', carrier: safe('get'), want: RECV },
  ],
  // The index matters: get names V (the second argument), never K.
  'Map#get reads V, not K': [
    { id: 'get', parts: 'm.get', carrier: map(FOO_ARG, S), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('get'), want: RECV },
  ],
  // V not readable (a union, `any`, a bound name): none.
  'an unreadable argument gives none': [
    { id: 'get', parts: 'm.get', carrier: map(S, HOLE), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('get'), want: RECV },
  ],
  // Map with no type arguments written: none (the decision reads only what the source writes).
  'no type arguments gives none': [
    { id: 'get', parts: 'm.get', carrier: { receiverType: 'Map' }, want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('get'), want: RECV },
  ],
  // ReadonlyMap#get and WeakMap#get are V too.
  'ReadonlyMap#get V': [
    {
      id: 'get',
      parts: 'm.get',
      carrier: { receiverType: 'ReadonlyMap', receiverTypeArgs: [S, FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('get'), want: FOO_EDGE },
  ],
  'WeakMap#get V': [
    {
      id: 'get',
      parts: 'm.get',
      carrier: { receiverType: 'WeakMap', receiverTypeArgs: [HOLE, FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('get'), want: FOO_EDGE },
  ],
  // `xs: Foo[]; xs.at(0)?.run()`: receiverBuiltin Array, T is Foo.
  'Array#at T (receiverBuiltin)': [
    { id: 'at', parts: 'xs.at', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('at'), want: FOO_EDGE },
  ],
  'Array#pop T': [
    { id: 'pop', parts: 'xs.pop', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('pop'), want: FOO_EDGE },
  ],
  'Array#shift T, a built-in key': [
    { id: 'shift', parts: 'xs.shift', carrier: array(S), want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: safe('shift'), want: BUILTIN },
  ],
  // `xs: Array<Foo>` carries receiverType Array (the built-in fallback answers it).
  'Array#at T through receiverType Array': [
    {
      id: 'at',
      parts: 'xs.at',
      carrier: { receiverType: 'Array', receiverTypeArgs: [FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('at'), want: FOO_EDGE },
  ],
  'ReadonlyArray#at T': [
    {
      id: 'at',
      parts: 'xs.at',
      carrier: { receiverBuiltin: 'ReadonlyArray', receiverTypeArgs: [FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('at'), want: FOO_EDGE },
  ],
  // find's type-predicate overload returns its own S, so its overloads disagree: open.
  'Array#find stays open': [
    { id: 'find', parts: 'xs.find', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('find'), want: RECV },
  ],
  'Array#reduce stays open': [
    { id: 'reduce', parts: 'xs.reduce', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('reduce'), want: RECV },
  ],
  // filter's result (`self`, and S[] under a predicate) keeps no argument: at then gives none.
  'a self result keeps no argument': [
    { id: 'filter', parts: 'xs.filter', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'at', parts: 'at', carrier: bare('filter'), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('at'), want: RECV },
  ],
  // Set has no member that returns T directly: `s.has(x)` stays a Boolean chain.
  'Set: has is Boolean, not the element': [
    {
      id: 'has',
      parts: 's.has',
      carrier: { receiverType: 'Set', receiverTypeArgs: [FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('has'), want: RECV },
    { id: 'valueOf', parts: 'valueOf', carrier: bare('has'), want: BUILTIN },
  ],
  // An argument that names a built-in type by name (`Map<string, Set<Foo>>`): the built-in fallback.
  'an argument naming a built-in type answers as that built-in': [
    { id: 'get', parts: 'm.get', carrier: map(S, { type: 'Set' }), want: BUILTIN },
    { id: 'add', parts: 'add', carrier: safe('get'), want: BUILTIN },
  ],
  // An argument type found nowhere: rule 5b's refusal.
  'an argument type not found is refused': [
    { id: 'get', parts: 'm.get', carrier: map(S, { type: 'Nowhere' }), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('get'), want: RECV },
  ],
  // A path after the element (`m.get(k)!.p.run()`) stays refused, as decision 529 refuses one.
  'a receiverPath after the element is refused': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    {
      id: 'run',
      parts: 'run',
      carrier: { ...safe('get'), receiverPath: ['p'] },
      want: RECV,
    },
  ],
  // A static's result keeps no argument (`Array.from(x).at(0)!.run()`).
  'a static result keeps no argument': [
    { id: 'from', parts: 'Array.from', want: BUILTIN },
    { id: 'at', parts: 'at', carrier: bare('from'), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('at'), want: RECV },
  ],
  // Sabotage row: arguments a site carries belong to its root, not to the end of its path.
  "arguments beside a receiverPath are not the path end's": [
    {
      id: 'at',
      parts: 'b.items.at',
      carrier: { receiverType: 'Box', receiverPath: ['items'], receiverTypeArgs: [FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: safe('at'), want: RECV },
  ],
  // ── round two (test review) ──
  // Every nullable member needs the null-safe use, not only Map#get.
  'Array#at without a null-safe use': [
    { id: 'at', parts: 'xs.at', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: bare('at'), want: RECV },
  ],
  'Array#pop without a null-safe use': [
    { id: 'pop', parts: 'xs.pop', carrier: array(FOO_ARG), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: bare('pop'), want: RECV },
  ],
  'Array#shift without a null-safe use': [
    { id: 'shift', parts: 'xs.shift', carrier: array(S), want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: bare('shift'), want: RECV },
  ],
  'ReadonlyMap#get without a null-safe use': [
    {
      id: 'get',
      parts: 'm.get',
      carrier: { receiverType: 'ReadonlyMap', receiverTypeArgs: [S, FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: bare('get'), want: RECV },
  ],
  'WeakMap#get without a null-safe use': [
    {
      id: 'get',
      parts: 'm.get',
      carrier: { receiverType: 'WeakMap', receiverTypeArgs: [HOLE, FOO_ARG] },
      want: BUILTIN,
    },
    { id: 'run', parts: 'run', carrier: bare('get'), want: RECV },
  ],
  // A workspace argument is answered by rule 5b's member rule: Foo declares no stop.
  'a workspace argument that lacks the member is refused': [
    { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: BUILTIN },
    { id: 'stop', parts: 'stop', carrier: safe('get'), want: RECV },
  ],
  // `m: Map<string, Foo[]>`: V is Array; its own element is not carried.
  'an Array argument answers as Array, and its element is open': [
    { id: 'get', parts: 'm.get', carrier: map(S, { builtin: 'Array' }), want: BUILTIN },
    { id: 'at', parts: 'at', carrier: safe('get'), want: BUILTIN },
    { id: 'run', parts: 'run', carrier: safe('at'), want: RECV },
  ],
};

describe('TsPathResolver rule 5d: element types of built-in collections (decision 533)', () => {
  it.each(Object.entries(CASES))('%s', async (_name, rows) => {
    expect(await answers(rows)).toEqual(expected(rows));
  });
});

describe('decision 533: a declared return keeps its type arguments, read where they are written', () => {
  // `function g(): Map<string, Bar>` declared in src/lib.ts, where Bar is declared; src/use.ts
  // declares no Bar. `g().get(k)!.run()` reads Bar in src/lib.ts (decision 394).
  const gRow: Row = { id: 'g', parts: 'g', want: `resolved - ${G} 0.9` };
  const getRow: Row = { id: 'get', parts: 'get', carrier: bare('g'), want: BUILTIN };
  const runRow: Row = { id: 'run', parts: 'run', carrier: safe('get'), want: BAR_EDGE };
  const rows: Row[] = [gRow, getRow, runRow];
  it('returnType Map with its arguments', async () => {
    const returns = {
      [G]: [{ filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, BAR_ARG] }],
    };
    expect(await answers(rows, { returns })).toEqual(expected(rows));
  });
  it('returnBuiltin Array with its argument (`(): Bar[]`)', async () => {
    const own: Row[] = [
      gRow,
      { id: 'get', parts: 'pop', carrier: bare('g'), want: BUILTIN },
      runRow,
    ];
    const returns = {
      [G]: [{ filePath: wsPath(LIB), returnBuiltin: 'Array' as const, returnTypeArgs: [BAR_ARG] }],
    };
    expect(await answers(own, { returns })).toEqual(expected(own));
  });
  it('overloads whose arguments disagree keep none (the member still answers)', async () => {
    const returns = {
      [G]: [
        { filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, BAR_ARG] },
        { filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, S] },
      ],
    };
    const want: Row[] = [gRow, getRow, { ...runRow, want: RECV }];
    expect(await answers(rows, { returns })).toEqual(expected(want));
  });
  it('overloads that agree on their arguments keep them', async () => {
    const returns = {
      [G]: [
        { filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, BAR_ARG] },
        { filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, BAR_ARG] },
      ],
    };
    expect(await answers(rows, { returns })).toEqual(expected(rows));
  });
  it('a declared return read through a path keeps no argument (sabotage row)', async () => {
    const own: Row[] = [
      gRow,
      { id: 'at', parts: 'at', carrier: { ...bare('g'), receiverPath: ['items'] }, want: BUILTIN },
      { id: 'run', parts: 'run', carrier: safe('at'), want: RECV },
    ];
    const returns = {
      [G]: [{ filePath: wsPath(USE), returnType: 'Box', returnTypeArgs: [FOO_ARG] }],
    };
    expect(await answers(own, { returns })).toEqual(expected(own));
  });
  it('an overload without arguments keeps none', async () => {
    const returns = {
      [G]: [
        { filePath: wsPath(LIB), returnType: 'Map', returnTypeArgs: [S, BAR_ARG] },
        { filePath: wsPath(LIB), returnType: 'Map' },
      ],
    };
    const want: Row[] = [gRow, getRow, { ...runRow, want: RECV }];
    expect(await answers(rows, { returns })).toEqual(expected(want));
  });
});

const namesTrim = (name: string): LookupAugmentation =>
  name === 'trim' ? { ...NONE, named: true } : NONE;
const mergesGet = (name: string): LookupAugmentation =>
  name === 'get' ? { ...NONE, merged: true } : NONE;

describe('decision 533: every existing refusal holds', () => {
  const getRow: Row = { id: 'get', parts: 'm.get', carrier: map(S, S), want: BUILTIN };
  const trimRow: Row = { id: 'trim', parts: 'trim', carrier: safe('get'), want: BUILTIN };
  const rows: Row[] = [getRow, trimRow];
  it('a workspace block naming the outer member refuses it', async () => {
    expect(await answers(rows, { augmented: namesTrim })).toEqual(
      expected([getRow, { ...trimRow, want: RECV }]),
    );
  });
  it('a workspace block naming the inner member refuses both', async () => {
    expect(await answers(rows, { augmented: mergesGet })).toEqual(
      expected([
        { ...getRow, want: RECV },
        { ...trimRow, want: RECV },
      ]),
    );
  });
  it('an argument naming a type the file declares is that workspace type (rule 5b)', async () => {
    const own: Row[] = [
      {
        id: 'get',
        parts: 'm.get',
        carrier: { receiverType: 'ReadonlyMap', receiverTypeArgs: [S, { type: 'Map' }] },
        want: BUILTIN,
      },
      { id: 'inner', parts: 'get', carrier: safe('get'), want: `resolved - ${MAP_GET} 0.8` },
    ];
    expect(await answers(own, { ownMap: true })).toEqual(expected(own));
  });
  it('a workspace class Map is no built-in: its get answers, and no element follows', async () => {
    const own: Row[] = [
      { id: 'get', parts: 'm.get', carrier: map(S, FOO_ARG), want: `resolved - ${MAP_GET} 0.8` },
      { id: 'run', parts: 'run', carrier: safe('get'), want: RECV },
    ];
    expect(await answers(own, { ownMap: true })).toEqual(expected(own));
  });
});
