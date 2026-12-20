// TsPathResolver rule 5d through a built-in inner result (controller decision 529, amending 418).
// Every expected answer is worked out by hand from decision 529's text (C-RESOLVE) and the ES lib's
// declared return types; none is read from running code.
//
// Where A, the inner site's answer, is `external` builtin for member N on built-in K, K' is the key
// the lib's return type names (`self`: K, Array for ReadonlyArray; `builtin` B; `iterator` I) and
// the site is answered as rule 5c answers receiverBuiltin K': BUILTIN when its own member is in
// K''s set, else RECV. `open` (a type parameter, `any`, a union, `void`, a type with no key) stays
// RECV. A static (`Object.keys`) inner call is read the same way. The augmentation refusal applies
// to both members, a host-rooted inner call stays refused, hops count against 5, the answer is
// final, and no CALLS edge is written (the answer has no target).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupAugmentation,
  LookupDeclaredReturn,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

const USE = 'src/use.ts';
const F_FQN = '`src/use.ts`/f().';
const BOX = '`src/use.ts`/Box#';

const BUILTIN = 'external builtin - 0.6';
const RECV = 'unresolved receiver-unknown - 0';
const F = `resolved - ${F_FQN} 0.9`;

type Carrier = Partial<
  Pick<
    RefSite,
    'receiverBuiltin' | 'receiverType' | 'receiverPath' | 'computedReceiver' | 'receiverCallClosed'
  >
> & { readonly call?: string };

/** A site spec: `dotted.name.parts` then carriers; `call` names an earlier row's id (receiverCall). */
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

function lookupOf(augmented: (name: string) => LookupAugmentation): DefinitionLookup {
  const returns: Readonly<Record<string, LookupDeclaredReturn[]>> = {
    [F_FQN]: [{ filePath: wsPath(USE), returnBuiltin: 'String' }],
  };
  const fqns = (file: string, name: string): string[] => {
    if (file !== USE) return [];
    if (name === 'f') return [F_FQN];
    return name === 'Box' ? [BOX] : [];
  };
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqns(file, name)[0],
    hasSymbol: () => true,
    isIndexed: (file) => file === USE,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => undefined,
    definerExported: (file, name) => (fqns(file, name).length > 0 ? false : undefined),
    symbolsNamed: (file, name) => fqns(file, name),
    // `class Box { items: string[] }`: a property whose type is the built-in Array.
    typeMembers: (type, name) =>
      type === BOX && name === 'items'
        ? [{ name, kind: 'property', static: false, filePath: wsPath(USE), typeBuiltin: 'Array' }]
        : [],
    declaredReturns: (fqn) => returns[fqn] ?? [],
    augmented,
  };
}

async function answers(
  rows: readonly Row[],
  augmented: (name: string) => LookupAugmentation = () => NONE,
): Promise<string[]> {
  const resolver = new TsPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookupOf(augmented) });
  const sites = rows.map(siteOf);
  const { resolutions } = await resolver.resolve(wsPath(USE), sites);
  return resolutions.map(
    (r, i) =>
      `${rows[i]?.id ?? '?'}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`,
  );
}

const expected = (rows: readonly Row[]): string[] => rows.map((row) => `${row.id}: ${row.want}`);

const chained = (call: string): Carrier => ({ computedReceiver: true, call });
const str: Carrier = { receiverBuiltin: 'String' };
const arr: Carrier = { receiverBuiltin: 'Array' };

// case :: rows (each answered; the last rows are the ones decision 529 changes).
const CASES: Readonly<Record<string, readonly Row[]>> = {
  // `s.split(',').join(' ')`: String#split returns Array; Array has join.
  'builtin B: String#split -> Array, then join': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    { id: 'join', parts: 'join', carrier: chained('split'), want: BUILTIN },
  ],
  // `const parts = s.split(','); parts.map(f)`: receiverCall form (A), two name parts.
  'builtin B through a local (form A)': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    { id: 'map', parts: 'parts.map', carrier: { call: 'split' }, want: BUILTIN },
  ],
  // Array has no trim: K' is Array, not String.
  'a member K-prime lacks is receiver-unknown': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: chained('split'), want: RECV },
  ],
  // `xs.filter(f).map(g)`, then `.join('')`: self twice, then builtin String, then String#trim.
  'self: Array#filter -> Array, three hops': [
    { id: 'filter', parts: 'xs.filter', carrier: arr, want: BUILTIN },
    { id: 'map', parts: 'map', carrier: chained('filter'), want: BUILTIN },
    { id: 'join', parts: 'join', carrier: chained('map'), want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: chained('join'), want: BUILTIN },
  ],
  // ReadonlyArray#filter returns T[] (Array): push is Array's, not ReadonlyArray's.
  'self of ReadonlyArray is Array': [
    {
      id: 'filter',
      parts: 'xs.filter',
      carrier: { receiverBuiltin: 'ReadonlyArray' },
      want: BUILTIN,
    },
    { id: 'push', parts: 'push', carrier: chained('filter'), want: BUILTIN },
  ],
  // Array#find returns T | undefined (a type parameter): open.
  'open: Array#find': [
    { id: 'find', parts: 'xs.find', carrier: arr, want: BUILTIN },
    { id: 'toString', parts: 'toString', carrier: chained('find'), want: RECV },
  ],
  // Array#at, pop, shift, reduce: each a type parameter.
  'open: Array#at, pop, shift, reduce': [
    { id: 'at', parts: 'xs.at', carrier: arr, want: BUILTIN },
    { id: 'at1', parts: 'valueOf', carrier: chained('at'), want: RECV },
    { id: 'pop', parts: 'xs.pop', carrier: arr, want: BUILTIN },
    { id: 'pop1', parts: 'valueOf', carrier: chained('pop'), want: RECV },
    { id: 'shift', parts: 'xs.shift', carrier: arr, want: BUILTIN },
    { id: 'shift1', parts: 'valueOf', carrier: chained('shift'), want: RECV },
    { id: 'reduce', parts: 'xs.reduce', carrier: arr, want: BUILTIN },
    { id: 'reduce1', parts: 'valueOf', carrier: chained('reduce'), want: RECV },
  ],
  // Array#forEach returns void: open.
  'open: void': [
    { id: 'each', parts: 'xs.forEach', carrier: arr, want: BUILTIN },
    { id: 'each1', parts: 'toString', carrier: chained('each'), want: RECV },
  ],
  // String#match returns RegExpMatchArray | null: no key, open.
  'open: a type the table has no key for': [
    { id: 'match', parts: 's.match', carrier: str, want: BUILTIN },
    { id: 'match1', parts: 'map', carrier: chained('match'), want: RECV },
  ],
  // Array#valueOf is Object's (returns Object): Object has hasOwnProperty, not map.
  'Object#valueOf returns Object, not the receiver': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    { id: 'value', parts: 'valueOf', carrier: chained('split'), want: BUILTIN },
    { id: 'own', parts: 'hasOwnProperty', carrier: chained('value'), want: BUILTIN },
    { id: 'value2', parts: 'valueOf', carrier: chained('split'), want: BUILTIN },
    { id: 'map', parts: 'map', carrier: chained('value2'), want: RECV },
  ],
  // Array#includes and RegExp#test return boolean; Number#toFixed returns string.
  'builtin Boolean and String': [
    { id: 'inc', parts: 'xs.includes', carrier: arr, want: BUILTIN },
    { id: 'inc1', parts: 'valueOf', carrier: chained('inc'), want: BUILTIN },
    { id: 'inc2', parts: 'trim', carrier: chained('inc'), want: RECV },
    { id: 'test', parts: 're.test', carrier: { receiverBuiltin: 'RegExp' }, want: BUILTIN },
    { id: 'test1', parts: 'toString', carrier: chained('test'), want: BUILTIN },
    { id: 'fixed', parts: 'n.toFixed', carrier: { receiverBuiltin: 'Number' }, want: BUILTIN },
    { id: 'fixed1', parts: 'padStart', carrier: chained('fixed'), want: BUILTIN },
  ],
  // Array#keys returns ArrayIterator: next and toArray are its members, push is not.
  'iterator: Array#keys -> ArrayIterator': [
    { id: 'keys', parts: 'xs.keys', carrier: arr, want: BUILTIN },
    { id: 'toArray', parts: 'toArray', carrier: chained('keys'), want: BUILTIN },
    { id: 'next', parts: 'next', carrier: chained('keys'), want: BUILTIN },
    { id: 'push', parts: 'push', carrier: chained('keys'), want: RECV },
    { id: 'join', parts: 'join', carrier: chained('toArray'), want: BUILTIN },
  ],
  // Iterator#map returns IteratorObject (no key): open. `filter` and `map` are members of Array and
  // of ArrayIterator alike, so reading the helper's result as either would answer them.
  'iterator helper map is open': [
    { id: 'values', parts: 'xs.values', carrier: arr, want: BUILTIN },
    { id: 'map', parts: 'map', carrier: chained('values'), want: BUILTIN },
    { id: 'map1', parts: 'toArray', carrier: chained('map'), want: RECV },
    { id: 'map2', parts: 'filter', carrier: chained('map'), want: RECV },
    { id: 'map3', parts: 'map', carrier: chained('map'), want: RECV },
  ],
  // One member name, two keys, two kinds: String#slice and String#at return String, Array#slice
  // returns Array, Array#at is open.
  'a member is read on its own key': [
    { id: 'aslice', parts: 'xs.slice', carrier: arr, want: BUILTIN },
    { id: 'aslice1', parts: 'map', carrier: chained('aslice'), want: BUILTIN },
    { id: 'aslice2', parts: 'trim', carrier: chained('aslice'), want: RECV },
    { id: 'sslice', parts: 's.slice', carrier: str, want: BUILTIN },
    { id: 'sslice1', parts: 'map', carrier: chained('sslice'), want: RECV },
    { id: 'sslice2', parts: 'trim', carrier: chained('sslice'), want: BUILTIN },
    { id: 'sat', parts: 's.at', carrier: str, want: BUILTIN },
    { id: 'sat1', parts: 'trim', carrier: chained('sat'), want: BUILTIN },
    { id: 'aat', parts: 'xs.at', carrier: arr, want: BUILTIN },
    { id: 'aat1', parts: 'trim', carrier: chained('aat'), want: RECV },
  ],
  // `box.items.map(f).filter(g)`: a receiverPath step whose property type is the built-in Array.
  'a receiverPath built-in inner': [
    {
      id: 'map',
      parts: 'box.items.map',
      carrier: { receiverType: 'Box', receiverPath: ['items'] },
      want: BUILTIN,
    },
    { id: 'filter', parts: 'filter', carrier: chained('map'), want: BUILTIN },
    { id: 'trim', parts: 'trim', carrier: chained('map'), want: RECV },
  ],
  // ES global constructors called (rule 6) are not statics: `String(x).trim()`, `Array(3).fill(0)`.
  'a global constructor inner result stays refused': [
    { id: 'str', parts: 'String', want: BUILTIN },
    { id: 'str1', parts: 'trim', carrier: chained('str'), want: RECV },
    { id: 'arr', parts: 'Array', want: BUILTIN },
    { id: 'arr1', parts: 'fill', carrier: chained('arr'), want: RECV },
  ],
  // Math.max returns number, Date.now returns number, Number.isInteger returns boolean.
  'statics of Math, Date and Number': [
    { id: 'max', parts: 'Math.max', want: BUILTIN },
    { id: 'max1', parts: 'toFixed', carrier: chained('max'), want: BUILTIN },
    { id: 'max2', parts: 'trim', carrier: chained('max'), want: RECV },
    { id: 'now', parts: 'Date.now', want: BUILTIN },
    { id: 'now1', parts: 'toString', carrier: chained('now'), want: BUILTIN },
    { id: 'int', parts: 'Number.isInteger', want: BUILTIN },
    { id: 'int1', parts: 'valueOf', carrier: chained('int'), want: BUILTIN },
  ],
  // A receiverType naming a built-in nothing binds (rule 5b's fallback) is an inner built-in too.
  'rule 5b built-in inner: Promise, Map, Uint8Array': [
    { id: 'then', parts: 'p.then', carrier: { receiverType: 'Promise' }, want: BUILTIN },
    { id: 'catch', parts: 'catch', carrier: chained('then'), want: BUILTIN },
    { id: 'finally', parts: 'finally', carrier: chained('catch'), want: BUILTIN },
    { id: 'then1', parts: 'run', carrier: chained('then'), want: RECV },
    { id: 'set', parts: 'm.set', carrier: { receiverType: 'Map' }, want: BUILTIN },
    { id: 'get', parts: 'get', carrier: chained('set'), want: BUILTIN },
    { id: 'add', parts: 'add', carrier: chained('set'), want: RECV },
    { id: 'mget', parts: 'm.get', carrier: { receiverType: 'Map' }, want: BUILTIN },
    { id: 'mget1', parts: 'has', carrier: chained('mget'), want: RECV },
    { id: 'sub', parts: 'b.subarray', carrier: { receiverType: 'Uint8Array' }, want: BUILTIN },
    { id: 'sub1', parts: 'set', carrier: chained('sub'), want: BUILTIN },
  ],
  // Set#union returns Set; Set#add returns this (Set).
  'self: Set#add and Set#union': [
    { id: 'add', parts: 's.add', carrier: { receiverType: 'Set' }, want: BUILTIN },
    { id: 'union', parts: 'union', carrier: chained('add'), want: BUILTIN },
    { id: 'has', parts: 'has', carrier: chained('union'), want: BUILTIN },
    { id: 'push', parts: 'push', carrier: chained('union'), want: RECV },
  ],
  // Statics: Object.keys, entries, values, Array.from, Array.of -> Array; JSON.stringify -> String;
  // JSON.parse (any), Object.assign (an intersection) open.
  'static inner calls': [
    { id: 'keys', parts: 'Object.keys', want: BUILTIN },
    { id: 'keys1', parts: 'toSorted', carrier: chained('keys'), want: BUILTIN },
    { id: 'entries', parts: 'Object.entries', want: BUILTIN },
    { id: 'entries1', parts: 'filter', carrier: chained('entries'), want: BUILTIN },
    { id: 'values', parts: 'Object.values', want: BUILTIN },
    { id: 'values1', parts: 'some', carrier: chained('values'), want: BUILTIN },
    { id: 'from', parts: 'Array.from', want: BUILTIN },
    { id: 'from1', parts: 'map', carrier: chained('from'), want: BUILTIN },
    { id: 'of', parts: 'Array.of', want: BUILTIN },
    { id: 'of1', parts: 'join', carrier: chained('of'), want: BUILTIN },
    { id: 'json', parts: 'JSON.stringify', want: BUILTIN },
    { id: 'json1', parts: 'slice', carrier: chained('json'), want: BUILTIN },
    { id: 'parse', parts: 'JSON.parse', want: BUILTIN },
    { id: 'parse1', parts: 'map', carrier: chained('parse'), want: RECV },
    { id: 'assign', parts: 'Object.assign', want: BUILTIN },
    { id: 'assign1', parts: 'toString', carrier: chained('assign'), want: RECV },
    { id: 'keys2', parts: 'trim', carrier: chained('keys'), want: RECV },
  ],
  // `const ks = Object.keys(o); ks.sort()`: a static through a local.
  'static through a local (form A)': [
    { id: 'keys', parts: 'Object.keys', want: BUILTIN },
    { id: 'sort', parts: 'ks.sort', carrier: { call: 'keys' }, want: BUILTIN },
  ],
  // A static's member is a static member, never the prototype's: Array.from is static, Array#from
  // does not exist, and Promise.resolve returns Promise.
  'static Promise.resolve -> Promise': [
    { id: 'res', parts: 'Promise.resolve', want: BUILTIN },
    { id: 'res1', parts: 'then', carrier: chained('res'), want: BUILTIN },
  ],
  // ES global functions (rule 6) are not statics: decision 529 does not follow them.
  'a global function inner result stays refused': [
    { id: 'pi', parts: 'parseInt', want: BUILTIN },
    { id: 'pi1', parts: 'toFixed', carrier: chained('pi'), want: RECV },
  ],
  // The outer site comes first in the batch: answers are memoized, order does not matter.
  'outer before inner': [
    { id: 'join', parts: 'join', carrier: chained('split'), want: BUILTIN },
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
  ],
  // A workspace callee's declared returnBuiltin String (rule 5d), then a built-in chain from it.
  'after a workspace returnBuiltin': [
    { id: 'f', parts: 'f', want: F },
    { id: 'split', parts: 'split', carrier: chained('f'), want: BUILTIN },
    { id: 'map', parts: 'map', carrier: chained('split'), want: BUILTIN },
  ],
  // Hops: the base call has 0, each receiverCall hop adds 1, and more than 5 refuses.
  'hops count against 5': [
    { id: 'h0', parts: 's.trim', carrier: str, want: BUILTIN },
    { id: 'h1', parts: 'trim', carrier: chained('h0'), want: BUILTIN },
    { id: 'h2', parts: 'trim', carrier: chained('h1'), want: BUILTIN },
    { id: 'h3', parts: 'trim', carrier: chained('h2'), want: BUILTIN },
    { id: 'h4', parts: 'trim', carrier: chained('h3'), want: BUILTIN },
    { id: 'h5', parts: 'trim', carrier: chained('h4'), want: BUILTIN },
    { id: 'h6', parts: 'trim', carrier: chained('h5'), want: RECV },
    { id: 'h7', parts: 'trim', carrier: chained('h6'), want: RECV },
  ],
  // A receiverPath after a built-in result (`s.split(',').length.toFixed()`) is refused, as a
  // returnBuiltin with a path is.
  'a receiverPath after a built-in result is refused': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    {
      id: 'len',
      parts: 'parts.length.toFixed',
      carrier: { call: 'split', receiverPath: ['length'] },
      want: RECV,
    },
    // `join` is Array's: answering the path as Array would read it there, not on `length`'s type.
    {
      id: 'len2',
      parts: 'parts.length.join',
      carrier: { call: 'split', receiverPath: ['length'] },
      want: RECV,
    },
  ],
  // A host-rooted inner call stays refused (decision 418), whatever its own answer.
  'a host-rooted inner call is refused': [
    { id: 'host', parts: 'process.trim', carrier: str, want: BUILTIN },
    { id: 'host1', parts: 'split', carrier: chained('host'), want: RECV },
  ],
  // receiverCallClosed does not matter to a built-in inner result.
  'receiverCallClosed changes nothing': [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    {
      id: 'join',
      parts: 'join',
      carrier: { ...chained('split'), receiverCallClosed: true },
      want: BUILTIN,
    },
  ],
};

describe('TsPathResolver rule 5d: built-in inner results (decision 529)', () => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    const rows = CASES[name] ?? [];
    expect(await answers(rows)).toEqual(expected(rows));
  });
});

const named =
  (only: string) =>
  (name: string): LookupAugmentation =>
    name === only ? { ...NONE, named: true } : NONE;

describe('decision 529: the augmentation refusal applies to K and to K-prime', () => {
  const rows: readonly Row[] = [
    { id: 'split', parts: 's.split', carrier: str, want: BUILTIN },
    { id: 'join', parts: 'join', carrier: chained('split'), want: BUILTIN },
  ];

  it('a workspace block naming the outer member refuses the outer site', async () => {
    expect(await answers(rows, named('join'))).toEqual([`split: ${BUILTIN}`, `join: ${RECV}`]);
  });
  it('a workspace block naming the inner member refuses both', async () => {
    expect(await answers(rows, named('split'))).toEqual([`split: ${RECV}`, `join: ${RECV}`]);
  });
  it('a merged block refuses both', async () => {
    expect(await answers(rows, () => ({ ...NONE, merged: true }))).toEqual([
      `split: ${RECV}`,
      `join: ${RECV}`,
    ]);
  });
  it('a carried block alone refuses neither (it refuses external-root answers only)', async () => {
    expect(await answers(rows, () => ({ ...NONE, carried: true }))).toEqual(expected(rows));
  });
});

describe('decision 529: the augmentation refusal through a static inner call', () => {
  // `Object.keys(o).sort()`.
  const rows: readonly Row[] = [
    { id: 'keys', parts: 'Object.keys', want: BUILTIN },
    { id: 'sort', parts: 'sort', carrier: chained('keys'), want: BUILTIN },
  ];

  it('a workspace block naming the outer member refuses the outer site', async () => {
    expect(await answers(rows, named('sort'))).toEqual([`keys: ${BUILTIN}`, `sort: ${RECV}`]);
  });
  it('a workspace block naming the static refuses both', async () => {
    expect(await answers(rows, named('keys'))).toEqual([`keys: ${RECV}`, `sort: ${RECV}`]);
  });
  it('a merged block refuses both', async () => {
    expect(await answers(rows, () => ({ ...NONE, merged: true }))).toEqual([
      `keys: ${RECV}`,
      `sort: ${RECV}`,
    ]);
  });
});
