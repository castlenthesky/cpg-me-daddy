// TsPathResolver on a site that carries receiverGuardCalls (controller decision 531, builtin-chains D1).
// Every expected answer is worked out by hand from decision 531's text (C-EXTRACT): the site is
// unresolved `receiver-unknown` unless, for every `K#M`, M is in ES_PROTOTYPE_MEMBERS for K, nothing in
// the site's file binds K (no definer, no import binding), and `augmented(M)` is neither named nor
// merged. A site that passes is answered as it would be without the field. Table facts used: Array has
// push and join, Map has set and get, Set has add and has (ECMA-262 23.1.3, 24.1.3, 24.2.3); `isArray`
// is a static of Array (23.1.2.2), not a prototype member; `Foo` is no key.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ImportBindingRef, LookupAugmentation, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const USE = 'src/use.ts';
const OTHER = 'src/other.ts';
const BOX = '`src/use.ts`/Box#';
const RUN = '`src/use.ts`/Box#run().';

const BUILTIN = 'external builtin - 0.6';
const RECV = 'unresolved receiver-unknown - 0';
const RUN_OK = `resolved - ${RUN} 0.8`; // rule 5b (class doc: confidence 0.8)

type Carrier = Partial<
  Pick<
    RefSite,
    'receiverBuiltin' | 'receiverType' | 'receiverGuardCalls' | 'receiverPath' | 'thisMethod'
  >
>;

interface Row {
  readonly id: string;
  readonly parts: string;
  readonly carrier: Carrier;
  readonly want: string;
}

const NONE: LookupAugmentation = { named: false, carried: false, merged: false };

interface World {
  /** Names the file defines at module level besides Box. */
  readonly defines?: readonly string[];
  /** Names a plain import of the file binds. */
  readonly imports?: readonly string[];
  /** Names a re-export of the file names (binding nothing in it). */
  readonly reexports?: readonly string[];
  /** Names another file defines. */
  readonly otherDefines?: readonly string[];
  readonly augmented?: (name: string) => LookupAugmentation;
}

function lookupOf(world: World): DefinitionLookup {
  const fqns = (file: string, name: string): string[] => {
    if (file === OTHER)
      return (world.otherDefines ?? []).includes(name) ? [`\`${OTHER}\`/${name}#`] : [];
    if (file !== USE) return [];
    if (name === 'Box') return [BOX];
    return (world.defines ?? []).includes(name) ? [`\`${USE}\`/${name}#`] : [];
  };
  const imports: ImportBindingRef[] = [
    ...(world.imports ?? []).map((name) => ({
      module: './other',
      relativeDepth: 0,
      local: name,
      imported: name,
    })),
    ...(world.reexports ?? []).map((name) => ({
      module: './other',
      relativeDepth: 0,
      local: name,
      imported: name,
      reexport: true as const,
    })),
  ];
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqns(file, name)[0],
    hasSymbol: () => true,
    isIndexed: (file) => file === USE,
    importBindings: (file) => (file === USE ? imports : []),
    dunderAll: () => undefined,
    moduleExports: () => undefined,
    definerExported: (file, name) => (fqns(file, name).length > 0 ? false : undefined),
    symbolsNamed: (file, name) => fqns(file, name),
    // `class Box { run(): void; xs: string[] }`.
    typeMembers: (type, name) => {
      if (type !== BOX) return [];
      if (name === 'run') {
        return [{ name, kind: 'method', static: false, fqn: RUN, filePath: wsPath(USE) }];
      }
      return name === 'xs'
        ? [{ name, kind: 'property', static: false, filePath: wsPath(USE), typeBuiltin: 'Array' }]
        : [];
    },
    augmented: world.augmented ?? (() => NONE),
  };
}

async function answers(rows: readonly Row[], world: World = {}): Promise<string[]> {
  const resolver = new TsPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookupOf(world) });
  const sites: RefSite[] = rows.map((row, index) => ({
    id: `file:${USE}:CALL:f:${row.id}#0`,
    nodeId: `file:${USE}:CALL:f:${row.id}`,
    filePath: wsPath(USE),
    kind: 'call',
    scope: '$root',
    position: { row: index, column: 2 },
    nameParts: row.parts.split('.'),
    ...row.carrier,
  }));
  const { resolutions } = await resolver.resolve(wsPath(USE), sites);
  return resolutions.map(
    (r, i) =>
      `${rows[i]?.id ?? '?'}: ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}`,
  );
}

const expected = (rows: readonly Row[]): string[] => rows.map((row) => `${row.id}: ${row.want}`);

const arr = (...guards: string[]): Carrier => ({
  receiverBuiltin: 'Array',
  receiverGuardCalls: guards,
});
const box = (...guards: string[]): Carrier => ({ receiverType: 'Box', receiverGuardCalls: guards });

describe('decision 531: each K#M is checked against the table', () => {
  const rows: readonly Row[] = [
    { id: 'push', parts: 'xs.join', carrier: arr('Array#push'), want: BUILTIN },
    { id: 'mapset', parts: 'xs.join', carrier: arr('Map#set'), want: BUILTIN },
    { id: 'two', parts: 'xs.join', carrier: arr('Array#push', 'Set#add'), want: BUILTIN },
    { id: 'nope', parts: 'xs.join', carrier: arr('Array#nope'), want: RECV },
    { id: 'static', parts: 'xs.join', carrier: arr('Array#isArray'), want: RECV },
    { id: 'nokey', parts: 'xs.join', carrier: arr('Foo#m'), want: RECV },
    { id: 'onebad', parts: 'xs.join', carrier: arr('Array#push', 'Map#nope'), want: RECV },
    { id: 'empty', parts: 'xs.join', carrier: arr(), want: BUILTIN },
    // A workspace receiver: the check comes first, then rule 5b as before.
    { id: 'boxok', parts: 'b.run', carrier: box('Set#has'), want: RUN_OK },
    { id: 'boxbad', parts: 'b.run', carrier: box('Set#nope'), want: RECV },
    // Without the field nothing changes.
    { id: 'plain', parts: 'b.run', carrier: { receiverType: 'Box' }, want: RUN_OK },
  ];
  it('passes only when every member is in its key table', async () => {
    expect(await answers(rows)).toEqual(expected(rows));
  });
});

describe('decision 531: K bound in the site file refuses', () => {
  const rows: readonly Row[] = [
    { id: 'map', parts: 'xs.join', carrier: arr('Map#set'), want: RECV },
    { id: 'push', parts: 'xs.join', carrier: arr('Array#push'), want: BUILTIN },
  ];
  it('a module-level definer of Map', async () => {
    expect(await answers(rows, { defines: ['Map'] })).toEqual(expected(rows));
  });
  it('an import binding of Map', async () => {
    expect(await answers(rows, { imports: ['Map'] })).toEqual(expected(rows));
  });
  it('a definer of Array refuses an Array guard member', async () => {
    const own: readonly Row[] = [
      { id: 'push', parts: 'b.run', carrier: box('Array#push'), want: RECV },
      { id: 'map', parts: 'b.run', carrier: box('Map#set'), want: RUN_OK },
    ];
    expect(await answers(own, { defines: ['Array'] })).toEqual(expected(own));
  });
});

const named =
  (member: string) =>
  (name: string): LookupAugmentation => ({ ...NONE, named: name === member });

describe('decision 531: the augmentation of a guard member refuses', () => {
  const rows: readonly Row[] = [
    { id: 'push', parts: 'b.run', carrier: box('Array#push'), want: RECV },
    { id: 'set', parts: 'b.run', carrier: box('Map#set'), want: RUN_OK },
  ];
  it('a block naming the guard member', async () => {
    expect(await answers(rows, { augmented: named('push') })).toEqual(expected(rows));
  });
  it('a merged block refuses every guard member', async () => {
    const all: readonly Row[] = [
      { id: 'push', parts: 'b.run', carrier: box('Array#push'), want: RECV },
      { id: 'plain', parts: 'b.run', carrier: { receiverType: 'Box' }, want: RUN_OK },
    ];
    expect(await answers(all, { augmented: () => ({ ...NONE, merged: true }) })).toEqual(
      expected(all),
    );
  });
  it('a carried block alone does not refuse', async () => {
    const one: readonly Row[] = [
      { id: 'push', parts: 'b.run', carrier: box('Array#push'), want: RUN_OK },
    ];
    expect(await answers(one, { augmented: () => ({ ...NONE, carried: true }) })).toEqual(
      expected(one),
    );
  });
});

// Round two (test review): every rule reads the check first; bindings elsewhere; a re-export.
describe('decision 531: round two', () => {
  it('refuses on every rule, and passes through to the same answer', async () => {
    const rows: readonly Row[] = [
      { id: 'plainbad', parts: 'g', carrier: { receiverGuardCalls: ['Array#nope'] }, want: RECV },
      {
        id: 'thisbad',
        parts: 'this.run',
        carrier: { thisMethod: RUN, receiverGuardCalls: ['Array#nope'] },
        want: RECV,
      },
      {
        id: 'thisok',
        parts: 'this.run',
        carrier: { thisMethod: RUN, receiverGuardCalls: ['Array#push'] },
        want: `resolved - ${RUN} 0.9`,
      },
      {
        id: 'pathbad',
        parts: 'b.xs.join',
        carrier: { receiverType: 'Box', receiverPath: ['xs'], receiverGuardCalls: ['Map#nope'] },
        want: RECV,
      },
      {
        id: 'pathok',
        parts: 'b.xs.join',
        carrier: { receiverType: 'Box', receiverPath: ['xs'], receiverGuardCalls: ['Map#get'] },
        want: BUILTIN,
      },
    ];
    expect(await answers(rows)).toEqual(expected(rows));
  });
  it('a definer of Map in another file does not bind it here', async () => {
    const rows: readonly Row[] = [
      { id: 'map', parts: 'xs.join', carrier: arr('Map#set'), want: BUILTIN },
    ];
    expect(await answers(rows, { otherDefines: ['Map'] })).toEqual(expected(rows));
  });
  it('a re-export of Map binds nothing in the file (rule 5b reads it so)', async () => {
    const rows: readonly Row[] = [
      { id: 'map', parts: 'xs.join', carrier: arr('Map#set'), want: BUILTIN },
    ];
    expect(await answers(rows, { reexports: ['Map'] })).toEqual(expected(rows));
  });
  it('the augmentation of a guard member refuses a built-in site', async () => {
    const rows: readonly Row[] = [
      { id: 'push', parts: 'xs.join', carrier: arr('Array#push'), want: RECV },
      { id: 'set', parts: 'xs.join', carrier: arr('Map#set'), want: BUILTIN },
    ];
    expect(await answers(rows, { augmented: named('push') })).toEqual(expected(rows));
  });
});
