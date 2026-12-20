// TsPathResolver REFERENCE rule 5b (BMO-229 R1a, decisions 378, 379). Every expected value comes
// from ts-path.ts rule 5b (lines 830-850), worked out by hand over a hand-built DefinitionLookup.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupDeclaredReturn,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

type FileSpec = { defs?: string; types?: string; exports?: string; imports?: ImportBindingRef[] };
type Files = Record<string, FileSpec>;
type Members = Record<string, LookupTypeMember[]>;
type Returns = Record<string, LookupDeclaredReturn[]>;
type Opts = { members?: Members; missing?: string[]; noTM?: true; noSN?: true; returns?: Returns };
type Extra = Partial<
  Pick<
    RefSite,
    | 'kind'
    | 'receiverType'
    | 'boundLocally'
    | 'computedReceiver'
    | 'receiverBuiltin'
    | 'receiverMemberTested'
    | 'receiverCall'
  >
>;

const mKey = (t: string, n: string) => `${t}\0${n}`;
const rows = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));
const bind = (module: string, local: string, imp?: string, rex?: true): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  ...(imp ? { imported: imp } : {}),
  ...(rex ? { reexport: rex } : {}),
});

function toks(raw?: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const t of (raw ?? '').split(' ').filter(Boolean))
    out.set(t.endsWith('-') ? t.slice(0, -1) : t, !t.endsWith('-'));
  return out;
}

// Types first: symbolNamed then answers the `#` fqn, so a name with two meanings tests "alone".
const fqnsOf = (files: Files, f: string, n: string): string[] => [
  ...(toks(files[f]?.types).has(n) ? [`\`${f}\`/${n}#`] : []),
  ...(toks(files[f]?.defs).has(n) ? [`\`${f}\`/${n}().`] : []),
];

function makeLookup(files: Files, opts: Opts = {}): DefinitionLookup {
  const miss = new Set(opts.missing ?? []);
  const mem = opts.members ?? {};
  const ret = opts.returns;
  return {
    symbolAt: () => undefined,
    symbolNamed: (f, n) => fqnsOf(files, f, n)[0],
    hasSymbol: (f) => !miss.has(f),
    isIndexed: (f) => Object.hasOwn(files, f),
    importBindings: (f) => files[f]?.imports ?? [],
    dunderAll: () => undefined,
    moduleExports: (f) => {
      const raw = files[f]?.exports;
      if (raw === undefined) return undefined;
      return {
        entries: raw
          .split(' ')
          .filter(Boolean)
          .map((n) => ({ name: n, local: n })),
        complete: true,
      };
    },
    definerExported: (f, n) => toks(files[f]?.defs).get(n) ?? toks(files[f]?.types).get(n),
    ...(opts.noSN ? {} : { symbolsNamed: (f, n) => fqnsOf(files, f, n) }),
    ...(opts.noTM ? {} : { typeMembers: (t, n) => mem[mKey(t, n)] ?? [] }),
    ...(ret === undefined ? {} : { declaredReturns: (fqn) => ret[fqn] ?? [] }),
  };
}

function makeSite(file: string, dotted: string, n: number, extra: Extra = {}): RefSite {
  const kind = extra.kind ?? 'call';
  const nodeId = `file:${file}:${kind === 'base' ? 'TYPE_DECL' : 'CALL'}:f:${String(n)}`;
  return {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(file),
    kind,
    scope: '$root',
    position: { row: n, column: 2 },
    nameParts: dotted.split('.'),
    ...extra,
  };
}

async function run(
  files: Files,
  from: string,
  sites: RefSite[],
  opts: Opts = {},
): Promise<string[]> {
  const r = new TsPathResolver();
  await r.open({ rootPath: '/ws', definitions: makeLookup(files, opts) });
  return (await r.resolve(wsPath(from), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy} ${x.module ?? '-'}`,
  );
}

/** `run`'s rendering of a batch's resolutions. */
const shown = (batch: Awaited<ReturnType<TsPathResolver['resolve']>>): string[] =>
  batch.resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy} ${x.module ?? '-'}`,
  );

function parseMembers(name: string, spec: string): LookupTypeMember[] {
  if (spec === 'empty') return [];
  return spec.split(',').map((item) => {
    const [kind, stat, fqn] = item.split(':');
    const k: LookupTypeMember['kind'] =
      kind === 'property' || kind === 'accessor' ? kind : 'method';
    // BMO-229 R1d: the holding file, read off the fqn (src/a.ts without one); only a receiverPath
    // walk reads it.
    const file = /^`([^`]+)`/.exec(fqn ?? '')?.[1] ?? 'src/a.ts';
    const base: LookupTypeMember = {
      name,
      kind: k,
      static: stat === 'static',
      filePath: wsPath(file),
    };
    return fqn === undefined || fqn === '-' ? base : { ...base, fqn };
  });
}

function parseImports(spec: string): ImportBindingRef[] {
  if (spec === '-') return [];
  return spec.split(',').map((s) => {
    const [m = '', i = '', l = i] = s.split(':');
    return bind(m, l, i);
  });
}

const ok = (f: string, q: string, c = 0.8) => `resolved - ${q} ${f} ${String(c)} ts-path -`;
const RECV = 'unresolved receiver-unknown - - 0 ts-path -';
const NO_DEF = 'unresolved no-definition - - 0 ts-path -';
const BUILTIN = 'external builtin - - 0.6 ts-path -';
const A = 'src/a.ts';
const USE = 'src/use.ts';
const STORE = 'src/store.ts';
const BARREL = 'src/barrel.ts';
const A_STORE = '`src/a.ts`/Store#';
const A_PUT = '`src/a.ts`/Store#put().';
const A_GET = '`src/a.ts`/Store#get().';
const S_PUT = '`src/store.ts`/Store#put().';
const EXP: FileSpec = { types: 'Store', exports: 'Store' };
const COMMON: Members = {
  [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
  [mKey('`src/store.ts`/Store#', 'put')]: parseMembers('put', `method:inst:${S_PUT}`),
  [mKey('`src/store.ts`/make().', 'put')]: parseMembers('put', `method:inst:${S_PUT}`),
};

// label :: memberName :: memberSpec :: missingSymbol
const MEMBER_REFUSALS = rows(`
property entry :: onChange :: property:inst:- :: -
accessor entry :: run :: accessor:inst:- :: -
static method alone :: open :: method:static:\`src/a.ts\`/Store#open(). :: -
static beside instance method :: both :: method:static:\`src/a.ts\`/Store#both().,method:inst:\`src/a.ts\`/Store#both(). :: -
property beside instance method :: mix :: method:inst:\`src/a.ts\`/Store#mix().,property:inst:- :: -
method with undefined fqn :: ghost :: method:inst:- :: -
no entries (inherited, alias, enum) :: missing :: empty :: -
hasSymbol false :: put :: method:inst:\`src/a.ts\`/Store#put(). :: \`src/a.ts\`/Store#put().
`);

// label :: aDefs :: aTypes :: aImports :: storeKind :: rt :: flag
const TYPE_REFUSALS = rows(`
lookup without typeMembers :: - :: Store :: - :: exp :: Store :: noTM
symbolsNamed has two fqns :: Store :: Store :: - :: exp :: Store :: -
lookup without symbolsNamed :: - :: Store :: - :: exp :: Store :: noSN
local definer not ending # :: Store :: - :: - :: exp :: Store :: -
import beside local definer :: - :: Store :: ./store:Store :: exp :: Store :: -
two plain imports of T :: - :: - :: ./store:Store,./barrel:Store :: exp :: Store :: -
T neither defined nor imported (Map) :: - :: - :: - :: exp :: Map :: -
import resolves to function (not #) :: - :: - :: ./store:make :: fn :: make :: -
import unexported (no module carried) :: - :: - :: ./store:Store :: priv :: Store :: -
import missing module :: - :: - :: ./missing:Store :: exp :: Store :: -
`);

// kind :: dotted :: receiverType :: flag :: expectedKey. BMO-229 R1d REWORK: o.s.put carrying
// receiverType Store is a chain the extractor folded (`o: { s: Store }`, 9G Gherkin row r02), read
// with N its last name part.
const BOUNDARIES = rows(`
call :: o.s.put :: Store :: local :: A_STORE_PUT
call :: s.put :: Store :: computed :: RECV
base :: s.put :: Store :: - :: RECV
base :: Intl.Collator :: Foo :: - :: BUILTIN
call :: put :: Store :: - :: A_PUT_VAL
call :: missing :: Store :: - :: NO_DEF
call :: JSON.parse :: Foo :: - :: RECV
call :: ns.helper :: Foo :: - :: RECV
call :: s.put :: - :: local :: RECV
call :: JSON.parse :: - :: - :: BUILTIN
call :: ns.helper :: - :: - :: S_HELPER
`);

const STORE_V: Record<string, FileSpec> = {
  exp: EXP,
  fn: { defs: 'make', exports: 'make' },
  priv: { types: 'Store-', exports: '' },
};
const EXPECT: Record<string, string> = {
  RECV,
  NO_DEF,
  BUILTIN,
  A_PUT_VAL: ok(A, '`src/a.ts`/put().', 0.9),
  A_STORE_PUT: ok(A, A_PUT),
  S_HELPER: ok(STORE, '`src/store.ts`/helper().'),
};

describe('TsPathResolver rule 5b (BMO-229 R1a)', () => {
  it('resolves local types (with/without boundLocally, unexported, beside re-export) and overloads', async () => {
    const files: Files = {
      [A]: { types: 'Store Local-', imports: [bind('./other', 'Store', 'Store', true)] },
      'src/other.ts': EXP,
    };
    const members: Members = {
      [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
      [mKey(A_STORE, 'get')]: parseMembers('get', `method:inst:${A_GET},method:inst:${A_GET}`),
      [mKey('`src/a.ts`/Local#', 'run')]: parseMembers(
        'run',
        'method:inst:`src/a.ts`/Local#run().',
      ),
    };
    const sites = [
      makeSite(A, 's.put', 0, { receiverType: 'Store' }),
      makeSite(A, 's.put', 1, { receiverType: 'Store', boundLocally: true }),
      makeSite(A, 's.get', 2, { receiverType: 'Store', boundLocally: true }),
      makeSite(A, 'l.run', 3, { receiverType: 'Local', boundLocally: true }),
    ];
    expect(await run(files, A, sites, { members })).toEqual([
      ok(A, A_PUT),
      ok(A, A_PUT),
      ok(A, A_GET),
      ok(A, '`src/a.ts`/Local#run().'),
    ]);
  });

  it('resolves imported types (direct, aliased, and via re-export barrel) to the declaring file', async () => {
    const files: Files = {
      [USE]: {
        imports: parseImports('./store:Store,./store:Store:MyStore,./barrel:Store:BarrelStore'),
      },
      [BARREL]: { exports: '', imports: [bind('./store', 'Store', 'Store', true)] },
      [STORE]: EXP,
    };
    const sites = ['Store', 'MyStore', 'BarrelStore'].map((t, i) =>
      makeSite(USE, 's.put', i, { receiverType: t, boundLocally: true }),
    );
    expect(await run(files, USE, sites, { members: COMMON })).toEqual([
      ok(STORE, S_PUT),
      ok(STORE, S_PUT),
      ok(STORE, S_PUT),
    ]);
  });

  it.each(MEMBER_REFUSALS)('member refusal: %s', async (_l, name = '', spec = '', miss = '-') => {
    const members: Members = { [mKey(A_STORE, name)]: parseMembers(name, spec) };
    const sites = [makeSite(A, `s.${name}`, 0, { receiverType: 'Store', boundLocally: true })];
    expect(
      await run({ [A]: { types: 'Store' } }, A, sites, {
        members,
        missing: miss === '-' ? [] : [miss],
      }),
    ).toEqual([RECV]);
  });

  // Decision 514e, replacing this file's refusal of it: code can store a second function on a class's
  // prototype, and the call may run either one.
  it('two methods with different fqns: ambiguous, the first as the target', async () => {
    const members: Members = {
      [mKey(A_STORE, 'dup')]: parseMembers('dup', `method:inst:${A_PUT},method:inst:${A_GET}`),
    };
    const sites = [makeSite(A, 's.dup', 0, { receiverType: 'Store', boundLocally: true })];
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      `ambiguous - ${A_PUT} ${A} 0.5 ts-path -`,
    ]);
  });

  it.each(TYPE_REFUSALS)(
    'type refusal: %s',
    async (_l, defs = '-', types = '-', imps = '-', sk = 'exp', rt = '', flag = '-') => {
      const files: Files = {
        [A]: {
          ...(defs === '-' ? {} : { defs }),
          ...(types === '-' ? {} : { types }),
          imports: parseImports(imps),
        },
        [STORE]: STORE_V[sk] ?? EXP,
        [BARREL]: EXP,
      };
      const opts: Opts = {
        members: COMMON,
        ...(flag === 'noTM' ? { noTM: true } : {}),
        ...(flag === 'noSN' ? { noSN: true } : {}),
      };
      expect(
        await run(
          files,
          A,
          [makeSite(A, 's.put', 0, { receiverType: rt, boundLocally: true })],
          opts,
        ),
      ).toEqual([RECV]);
    },
  );

  it('non-5b shapes follow other rules; failed 5b never falls through; no receiverType keeps today', async () => {
    const files: Files = {
      [A]: { defs: 'put', types: 'Store', imports: [bind('./store', 'ns')] },
      [STORE]: { defs: 'helper', types: 'Store', exports: 'helper Store' },
    };
    const sites = BOUNDARIES.map(([kind = 'call', dotted = '', rt = '-', flag = '-'], i) =>
      makeSite(A, dotted, i, {
        kind: kind === 'base' ? 'base' : 'call',
        ...(rt === '-' ? {} : { receiverType: rt }),
        ...(flag === 'local' ? { boundLocally: true as const } : {}),
        ...(flag === 'computed' ? { computedReceiver: true as const } : {}),
      }),
    );
    expect(await run(files, A, sites, { members: COMMON })).toEqual(
      BOUNDARIES.map(([, , , , w = '']) => EXPECT[w]),
    );
  });
});

// Round two (review 1b): a found type whose member 5b refuses is never answered by a later rule. No
// site is boundLocally, so rule 4 cannot hide a fall-through: rule 7 would answer each as builtin.
describe('TsPathResolver rule 5b: a refused member never falls through (BMO-229 R1a)', () => {
  it('JSON.parse (a property), JSON.stringify (static), Math.max (no entry): receiver-unknown', async () => {
    const members: Members = {
      [mKey(A_STORE, 'parse')]: parseMembers('parse', 'property:inst:-'),
      [mKey(A_STORE, 'stringify')]: parseMembers('stringify', `method:static:${A_PUT}`),
    };
    const sites = ['JSON.parse', 'JSON.stringify', 'Math.max'].map((d, i) =>
      makeSite(A, d, i, { receiverType: 'Store' }),
    );
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      RECV,
      RECV,
      RECV,
    ]);
  });
});

// Sabotage B#5 pinned "a property with an fqn is refused". R1e (decision 409) reverses the property
// half: a non-static property with one held fqn resolves. An accessor with an fqn stays refused.
const BUILTIN_RECEIVERS = [
  'String',
  'Number',
  'Boolean',
  'BigInt',
  'Symbol',
  'Array',
  'ReadonlyArray',
  'RegExp',
] as const;

function builtinReceiver(name: string): (typeof BUILTIN_RECEIVERS)[number] {
  const found = BUILTIN_RECEIVERS.find((item) => item === name);
  if (found === undefined) throw new Error(`bad receiverBuiltin ${name}`);
  return found;
}

/** `b=String,local` / `t=Map,tested` / `b=RegExp,computed`. `-` sets nothing. */
function extraOf(spec: string): Extra {
  let receiverBuiltin: Extra['receiverBuiltin'];
  let receiverType: string | undefined;
  let boundLocally: true | undefined;
  let computedReceiver: true | undefined;
  let receiverMemberTested: true | undefined;
  if (spec !== '-' && spec !== '') {
    for (const part of spec.split(',')) {
      if (part.startsWith('b=')) receiverBuiltin = builtinReceiver(part.slice(2));
      else if (part.startsWith('t=')) receiverType = part.slice(2);
      else if (part === 'local') boundLocally = true;
      else if (part === 'computed') computedReceiver = true;
      else if (part === 'tested') receiverMemberTested = true;
      else throw new Error(`bad extra ${part}`);
    }
  }
  return {
    ...(receiverBuiltin !== undefined ? { receiverBuiltin } : {}),
    ...(receiverType !== undefined ? { receiverType } : {}),
    ...(boundLocally !== undefined ? { boundLocally } : {}),
    ...(computedReceiver !== undefined ? { computedReceiver } : {}),
    ...(receiverMemberTested !== undefined ? { receiverMemberTested } : {}),
  };
}

// label :: dotted :: extra :: expectKey. Rule 5c (receiverBuiltin) and rule 5b (ii) (unbound T).
// Expected values from S4 and S5, by hand: listed member -> BUILTIN, anything else -> RECV.
const BUILTIN_ROWS = rows(`
String trim :: s.trim :: b=String :: BUILTIN
String substr, Annex B :: s.substr :: b=String :: RECV
Number toFixed :: n.toFixed :: b=Number :: BUILTIN
Number trim :: n.trim :: b=Number :: RECV
Boolean valueOf :: b.valueOf :: b=Boolean :: BUILTIN
Boolean trim :: b.trim :: b=Boolean :: RECV
BigInt toString :: b.toString :: b=BigInt :: BUILTIN
BigInt toFixed :: b.toFixed :: b=BigInt :: RECV
Symbol toString :: s.toString :: b=Symbol :: BUILTIN
Symbol trim :: s.trim :: b=Symbol :: RECV
Array map :: xs.map :: b=Array :: BUILTIN
Array push :: xs.push :: b=Array :: BUILTIN
Array hasOwnProperty, Object's chain :: xs.hasOwnProperty :: b=Array :: BUILTIN
Array substr :: xs.substr :: b=Array :: RECV
ReadonlyArray join :: xs.join :: b=ReadonlyArray :: BUILTIN
ReadonlyArray push :: xs.push :: b=ReadonlyArray :: RECV
RegExp test :: r.test :: b=RegExp :: BUILTIN
RegExp trim :: r.trim :: b=RegExp :: RECV
computed RegExp test :: test :: b=RegExp,computed :: BUILTIN
computed String split :: split :: b=String,computed :: BUILTIN
computed Array join :: join :: b=Array,computed :: BUILTIN
computed String substr :: substr :: b=String,computed :: RECV
computed ReadonlyArray push :: push :: b=ReadonlyArray,computed :: RECV
boundLocally String trim :: s.trim :: b=String,local :: BUILTIN
boundLocally String substr :: s.substr :: b=String,local :: RECV
JSON.parse carrying String does not fall through :: JSON.parse :: b=String :: RECV
Math.max carrying Number does not fall through :: Math.max :: b=Number :: RECV
Array.isArray carrying Array does not fall through :: Array.isArray :: b=Array :: RECV
unbound Map get :: m.get :: t=Map :: BUILTIN
unbound Map getOrInsert :: m.getOrInsert :: t=Map :: RECV
unbound Map hasOwnProperty :: m.hasOwnProperty :: t=Map :: BUILTIN
unbound Map toString :: m.toString :: t=Map :: BUILTIN
unbound ReadonlyMap set :: m.set :: t=ReadonlyMap :: RECV
unbound ReadonlyMap get :: m.get :: t=ReadonlyMap :: BUILTIN
unbound ReadonlySet add :: r.add :: t=ReadonlySet :: RECV
unbound ReadonlySet has :: r.has :: t=ReadonlySet :: BUILTIN
unbound ReadonlyArray push :: xs.push :: t=ReadonlyArray :: RECV
unbound ReadonlyArray at :: xs.at :: t=ReadonlyArray :: BUILTIN
unbound TypeError toString, Error's chain :: e.toString :: t=TypeError :: BUILTIN
unbound TypeError captureStackTrace :: e.captureStackTrace :: t=TypeError :: RECV
unbound Uint8Array subarray :: b.subarray :: t=Uint8Array :: BUILTIN
unbound Uint8Array push :: b.push :: t=Uint8Array :: RECV
unbound Headers :: h.get :: t=Headers :: RECV
unbound Iterator :: it.next :: t=Iterator :: RECV
unbound PromiseLike :: p.then :: t=PromiseLike :: RECV
unbound Promise then :: p.then :: t=Promise :: BUILTIN
unbound Date getTime :: d.getTime :: t=Date :: BUILTIN
unbound WeakRef deref :: r.deref :: t=WeakRef :: BUILTIN
unbound DataView getUint8 :: v.getUint8 :: t=DataView :: BUILTIN
unbound ArrayBuffer resize :: b.resize :: t=ArrayBuffer :: BUILTIN
unbound Function call :: g.call :: t=Function :: BUILTIN
unbound Object hasOwnProperty :: o.hasOwnProperty :: t=Object :: BUILTIN
unbound Map get, member was tested :: m.get :: t=Map,tested :: BUILTIN
unbound Map nope, member was tested :: m.nope :: t=Map,tested :: RECV
`);

const A_MAP = '`src/a.ts`/Map#';
const A_MAP_GET = '`src/a.ts`/Map#get().';
const MY = 'src/my-map.ts';
const MY_MAP = '`src/my-map.ts`/Map#';
const MY_GET = '`src/my-map.ts`/Map#get().';

describe('TsPathResolver rules 5c and 5b built-in fallback (BMO-229 R1-lib)', () => {
  it('a receiverBuiltin site and an unbound built-in name answer from the prototype table', async () => {
    const sites = BUILTIN_ROWS.map(([, dotted = '', extra = ''], index) =>
      makeSite(A, dotted, index, extraOf(extra)),
    );
    expect(await run({ [A]: {} }, A, sites)).toEqual(
      BUILTIN_ROWS.map(([, , , want = '']) => EXPECT[want]),
    );
  });

  it('a real binding of T wins; only a re-export leaves the built-in; a tested workspace member stays unresolved', async () => {
    const localMembers: Members = {
      [mKey(A_MAP, 'get')]: parseMembers('get', `method:inst:${A_MAP_GET}`),
      [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
    };
    const importedMembers: Members = {
      [mKey(MY_MAP, 'get')]: parseMembers('get', `method:inst:${MY_GET}`),
    };
    const whole: ImportBindingRef = { module: './my-map', relativeDepth: 0, local: 'Map' };
    const starAs: ImportBindingRef = {
      module: './lib',
      relativeDepth: 0,
      local: 'Map',
      reexport: true,
    };
    const local = await run(
      { [A]: { types: 'Map Store' } },
      A,
      [
        makeSite(A, 'm.get', 0, { receiverType: 'Map' }),
        makeSite(A, 'm.clear', 1, { receiverType: 'Map' }),
        makeSite(A, 's.put', 2, { receiverType: 'Store', receiverMemberTested: true }),
      ],
      { members: localMembers },
    );
    const imported = await run(
      {
        [USE]: { imports: [bind('./my-map', 'Map', 'Map')] },
        [MY]: { types: 'Map', exports: 'Map' },
      },
      USE,
      [makeSite(USE, 'm.get', 0, { receiverType: 'Map' })],
      { members: importedMembers },
    );
    // A type-only import has the same shape as the plain workspace import above, so it binds T and
    // rule 5b answers that workspace type. A default import binds T too (the missing-module row).
    const external = await run({ [USE]: { imports: [bind('immutable', 'Set', 'Set')] } }, USE, [
      makeSite(USE, 'x.has', 0, { receiverType: 'Set' }),
    ]);
    const namespace = await run({ [USE]: { imports: [whole] } }, USE, [
      makeSite(USE, 'm.get', 0, { receiverType: 'Map' }),
    ]);
    const reexport = await run({ [USE]: { imports: [bind('./lib', 'Map', 'Map', true)] } }, USE, [
      makeSite(USE, 'm.get', 0, { receiverType: 'Map' }),
    ]);
    const reexportStar = await run({ [USE]: { imports: [starAs] } }, USE, [
      makeSite(USE, 'm.get', 0, { receiverType: 'Map' }),
    ]);
    const defaultImport = await run(
      { [USE]: { imports: [bind('./missing', 'Map', 'default')] } },
      USE,
      [makeSite(USE, 'm.get', 0, { receiverType: 'Map' })],
    );
    const twoImports = await run(
      { [USE]: { imports: [bind('./a', 'Map', 'Map'), bind('./b', 'Map', 'Map')] } },
      USE,
      [makeSite(USE, 'm.get', 0, { receiverType: 'Map' })],
    );
    // Round two (review): F defines a value Map, or a value and a type Map (two meanings), so
    // symbolNamed(F, Map) is defined and D is not found: rule 5b (ii) does not apply (S4).
    const valueDef = await run({ [A]: { defs: 'Map' } }, A, [
      makeSite(A, 'm.get', 0, { receiverType: 'Map' }),
    ]);
    const twoMeanings = await run({ [A]: { types: 'Map', defs: 'Map' } }, A, [
      makeSite(A, 'm.get', 0, { receiverType: 'Map' }),
    ]);
    expect([
      ...local,
      ...imported,
      ...external,
      ...namespace,
      ...reexport,
      ...reexportStar,
      ...defaultImport,
      ...twoImports,
      ...valueDef,
      ...twoMeanings,
    ]).toEqual([
      ok(A, A_MAP_GET),
      RECV,
      RECV,
      ok(MY, MY_GET),
      RECV,
      RECV,
      BUILTIN,
      BUILTIN,
      RECV,
      RECV,
      RECV,
      RECV,
    ]);
  });
});

describe('TsPathResolver rule 5b: a property with a held fqn resolves, an accessor stays refused (BMO-229 R1e)', () => {
  it('the field s.handler resolves to its fqn; the getter s.run stays receiver-unknown', async () => {
    const members: Members = {
      [mKey(A_STORE, 'handler')]: parseMembers('handler', `property:inst:${A_PUT}`),
      [mKey(A_STORE, 'run')]: parseMembers('run', `accessor:inst:${A_PUT}`),
    };
    const sites = ['s.handler', 's.run'].map((d, i) =>
      makeSite(A, d, i, { receiverType: 'Store' }),
    );
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      ok(A, A_PUT),
      RECV,
    ]);
  });
});

// BMO-229 R1b + R1e (decisions 378, 406, 409). Expected answers from ts-path.ts rule 5b, by hand.
const A_CHANGE = '`src/a.ts`/Store#onChange.';

// label :: memberName :: memberSpec :: missingSymbol. Each is receiver-unknown on s.N and on this.s.N.
const PROPERTY_REFUSALS = rows(`
property with no fqn :: onChange :: property:inst:- :: -
static property :: open :: property:static:\`src/a.ts\`/Store#open. :: -
fqn not held :: onChange :: property:inst:\`src/a.ts\`/Store#onChange. :: \`src/a.ts\`/Store#onChange.
two properties, different fqns :: onChange :: property:inst:\`src/a.ts\`/Store#onChange.,property:inst:\`src/a.ts\`/Store#onMaybe. :: -
property beside a method :: mix :: method:inst:\`src/a.ts\`/Store#mix().,property:inst:\`src/a.ts\`/Store#mix. :: -
accessor with a held fqn :: run :: accessor:inst:\`src/a.ts\`/Store#run. :: -
static property beside an instance one :: both :: property:static:\`src/a.ts\`/Store#both.,property:inst:\`src/a.ts\`/Store#both. :: -
instance property before a static one :: both :: property:inst:\`src/a.ts\`/Store#both.,property:static:\`src/a.ts\`/Store#both. :: -
method and property sharing one fqn :: mix :: method:inst:\`src/a.ts\`/Store#mix().,property:inst:\`src/a.ts\`/Store#mix(). :: -
property and method sharing one fqn :: mix :: property:inst:\`src/a.ts\`/Store#mix.,method:inst:\`src/a.ts\`/Store#mix. :: -
`);

describe('TsPathResolver rule 5b: this.P.N and a property member (BMO-229 R1b, R1e)', () => {
  it('a this-site resolves to Store in this file, and to an imported Store in its file', async () => {
    const local = await run(
      { [A]: { types: 'Store' } },
      A,
      [makeSite(A, 'this.s.put', 0, { receiverType: 'Store' })],
      {
        members: { [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`) },
      },
    );
    const imported = await run(
      { [USE]: { imports: [bind('./store', 'Store', 'Store')] }, [STORE]: EXP },
      USE,
      [makeSite(USE, 'this.s.put', 0, { receiverType: 'Store' })],
      { members: COMMON },
    );
    expect([...local, ...imported]).toEqual([ok(A, A_PUT), ok(STORE, S_PUT)]);
  });

  it('reads a one-part computedReceiver before rule 1, and no other shape', async () => {
    const members: Members = {
      [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
    };
    const sites = [
      makeSite(A, 'put', 0, { computedReceiver: true, receiverType: 'Store' }),
      makeSite(A, 'put', 1, { computedReceiver: true }),
      makeSite(A, 'o.s.put', 2, { receiverType: 'Store' }),
      makeSite(A, 'this.s.put.call', 3, { receiverType: 'Store' }),
      makeSite(A, 'this.o.s.put', 4, { receiverType: 'Store' }),
    ];
    // BMO-229 R1d REWORK: o.s.put and this.o.s.put carrying receiverType Store are chains the
    // extractor folded (an inline literal member), read with N their last name part.
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      ok(A, A_PUT),
      RECV,
      ok(A, A_PUT),
      RECV,
      ok(A, A_PUT),
    ]);
  });

  it('an unbound Map on a this-site uses the built-in fallback; a tested workspace type is refused', async () => {
    const members: Members = {
      [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
    };
    const sites = [
      makeSite(A, 'this.m.get', 0, { receiverType: 'Map' }),
      makeSite(A, 'this.m.getOrInsert', 1, { receiverType: 'Map' }),
      makeSite(A, 'this.m.get', 2, { receiverType: 'Map', receiverMemberTested: true }),
      makeSite(A, 'this.s.put', 3, { receiverType: 'Store', receiverMemberTested: true }),
      makeSite(A, 'get', 4, { computedReceiver: true, receiverType: 'Map' }),
      makeSite(A, 'getOrInsert', 5, { computedReceiver: true, receiverType: 'Map' }),
    ];
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      BUILTIN,
      RECV,
      BUILTIN,
      RECV,
      BUILTIN,
      RECV,
    ]);
  });

  it('a non-static property with one held fqn resolves for x.N(), this.p.N() and computedReceiver', async () => {
    const members: Members = {
      [mKey(A_STORE, 'onChange')]: parseMembers('onChange', `property:inst:${A_CHANGE}`),
    };
    const sites = [
      makeSite(A, 's.onChange', 0, { receiverType: 'Store' }),
      makeSite(A, 'this.s.onChange', 1, { receiverType: 'Store' }),
      makeSite(A, 'onChange', 2, { computedReceiver: true, receiverType: 'Store' }),
    ];
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      ok(A, A_CHANGE),
      ok(A, A_CHANGE),
      ok(A, A_CHANGE),
    ]);
  });

  it('several property entries with one fqn resolve (declaration merging)', async () => {
    const members: Members = {
      [mKey(A_STORE, 'onChange')]: parseMembers(
        'onChange',
        `property:inst:${A_CHANGE},property:inst:${A_CHANGE}`,
      ),
    };
    const sites = [makeSite(A, 's.onChange', 0, { receiverType: 'Store' })];
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([
      ok(A, A_CHANGE),
    ]);
  });

  it('a property on an imported type resolves to its fqn in that file', async () => {
    const fqn = '`src/store.ts`/Store#onChange.';
    const members: Members = {
      [mKey('`src/store.ts`/Store#', 'onChange')]: parseMembers('onChange', `property:inst:${fqn}`),
    };
    const sites = ['s.onChange', 'this.s.onChange'].map((d, i) =>
      makeSite(USE, d, i, { receiverType: 'Store' }),
    );
    expect(
      await run(
        { [USE]: { imports: [bind('./store', 'Store', 'Store')] }, [STORE]: EXP },
        USE,
        sites,
        { members },
      ),
    ).toEqual([ok(STORE, fqn), ok(STORE, fqn)]);
  });

  it('receiverMemberTested refuses a property member before typeMembers', async () => {
    const members: Members = {
      [mKey(A_STORE, 'onChange')]: parseMembers('onChange', `property:inst:${A_CHANGE}`),
    };
    const sites = ['s.onChange', 'this.s.onChange'].map((d, i) =>
      makeSite(A, d, i, { receiverType: 'Store', receiverMemberTested: true }),
    );
    expect(await run({ [A]: { types: 'Store' } }, A, sites, { members })).toEqual([RECV, RECV]);
  });

  // ES_STATIC_MEMBERS holds JSON.parse, so a later rule would answer it BUILTIN: a refused property
  // member must not fall through to it (the R1a describe above, for the property half R1e changes).
  it.each([
    ['static property', 'property:static:`src/a.ts`/Store#parse.', '-'],
    ['accessor', 'accessor:inst:`src/a.ts`/Store#parse.', '-'],
    ['fqn not held', 'property:inst:`src/a.ts`/Store#parse.', '`src/a.ts`/Store#parse.'],
  ])('a refused property never falls through: JSON.parse, %s', async (_label, spec, miss) => {
    const members: Members = { [mKey(A_STORE, 'parse')]: parseMembers('parse', spec) };
    const sites = [makeSite(A, 'JSON.parse', 0, { receiverType: 'Store' })];
    expect(
      await run({ [A]: { types: 'Store' } }, A, sites, {
        members,
        missing: miss === '-' ? [] : [miss],
      }),
    ).toEqual([RECV]);
  });

  it.each(PROPERTY_REFUSALS)(
    'property refusal: %s',
    async (_label, name = '', spec = '', miss = '-') => {
      const members: Members = { [mKey(A_STORE, name)]: parseMembers(name, spec) };
      const sites = [
        makeSite(A, `s.${name}`, 0, { receiverType: 'Store' }),
        makeSite(A, `this.s.${name}`, 1, { receiverType: 'Store' }),
      ];
      expect(
        await run({ [A]: { types: 'Store' } }, A, sites, {
          members,
          missing: miss === '-' ? [] : [miss],
        }),
      ).toEqual([RECV, RECV]);
    },
  );
});

// BMO-229 R1c (decision 411): rule 5d. Expected answers from ts-path.ts rule 5d (and rules 5b and 5c,
// which it reuses) over a hand-built lookup with declaredReturns, by hand. Each row runs the outer
// site first, then the inner one (the inner call is answered first whatever the order). The inner
// site is a rule-6 call (a same-file definer, 0.9; an import, 0.8) unless its extra says otherwise.
const TYPES_TS = 'src/types.ts';
const A_OTHER_PUT = '`src/a.ts`/Other#put().';
const A_EV_CHANGE = '`src/a.ts`/Ev#onChange.';
const A_HOLDER_MAKE = '`src/a.ts`/Holder#make.';
const T_BOX_PUT = '`src/types.ts`/Box#put().';
const U_BOX_PUT = '`src/use.ts`/Box#put().';
const Q_NEXT = '`src/a.ts`/Q#next().';
const Q_RUN = '`src/a.ts`/Q#run().';
const A_GONE_PUT = '`src/a.ts`/Gone#put().';

/** `<file>:T=<returnType>`, `<file>:B=<returnBuiltin>` or `<file>:-`, comma-separated. */
function parseReturns(spec: string): LookupDeclaredReturn[] {
  return spec.split(',').map((item) => {
    const [file = '', field = '-'] = item.split(':');
    const filePath = wsPath(file);
    if (field.startsWith('T=')) return { filePath, returnType: field.slice(2) };
    if (field.startsWith('B=')) return { filePath, returnBuiltin: builtinReceiver(field.slice(2)) };
    if (field !== '-') throw new Error(`bad return ${item}`);
    return { filePath };
  });
}

// src/a.ts declares the functions and types; src/store.ts's makeBox and arrowBox return Box, which
// store.ts imports from src/types.ts; src/use.ts imports both and declares a Box of its own.
const R1C_FILES: Files = {
  [A]: {
    defs: 'makeStore same g names index ov inferred mixed ghost ev noret samePlus twoB bPlus makeStat makeAcc makeGone',
    types: 'Store Other Ev Holder Q Stat Acc Gone',
  },
  [STORE]: {
    defs: 'makeBox arrowBox idx',
    exports: 'makeBox arrowBox idx',
    imports: [bind('./types', 'Box', 'Box')],
  },
  [TYPES_TS]: { types: 'Box', exports: 'Box' },
  [USE]: {
    types: 'Box Map',
    imports: parseImports('./store:makeBox,./store:arrowBox,./store:idx'),
  },
};
const R1C_MEMBERS: Members = {
  [mKey(A_STORE, 'put')]: parseMembers('put', `method:inst:${A_PUT}`),
  [mKey('`src/a.ts`/Other#', 'put')]: parseMembers('put', `method:inst:${A_OTHER_PUT}`),
  [mKey('`src/a.ts`/Ev#', 'onChange')]: parseMembers('onChange', `property:inst:${A_EV_CHANGE}`),
  [mKey('`src/a.ts`/Holder#', 'make')]: parseMembers('make', `property:inst:${A_HOLDER_MAKE}`),
  [mKey('`src/types.ts`/Box#', 'put')]: parseMembers('put', `method:inst:${T_BOX_PUT}`),
  [mKey('`src/use.ts`/Box#', 'put')]: parseMembers('put', `method:inst:${U_BOX_PUT}`),
  [mKey('`src/a.ts`/Q#', 'next')]: parseMembers('next', `method:inst:${Q_NEXT}`),
  [mKey('`src/a.ts`/Q#', 'run')]: parseMembers('run', `method:inst:${Q_RUN}`),
  [mKey('`src/a.ts`/Stat#', 'put')]: parseMembers('put', 'method:static:`src/a.ts`/Stat#put().'),
  [mKey('`src/a.ts`/Acc#', 'put')]: parseMembers('put', 'accessor:inst:`src/a.ts`/Acc#put.'),
  [mKey('`src/a.ts`/Gone#', 'put')]: parseMembers('put', `method:inst:${A_GONE_PUT}`),
};
const R1C_RETURNS: Returns = {
  '`src/a.ts`/makeStore().': parseReturns(`${A}:T=Store`),
  '`src/a.ts`/same().': parseReturns(`${A}:T=Store,${A}:T=Store`),
  '`src/a.ts`/g().': parseReturns(`${A}:B=String`),
  '`src/a.ts`/names().': parseReturns(`${A}:B=Array`),
  '`src/a.ts`/index().': parseReturns(`${A}:T=Map`),
  '`src/a.ts`/ov().': parseReturns(`${A}:T=Store,${A}:T=Other,${A}:-`),
  '`src/a.ts`/inferred().': parseReturns(`${A}:-`),
  '`src/a.ts`/mixed().': parseReturns(`${A}:T=Store,${A}:B=String`),
  '`src/a.ts`/ghost().': parseReturns(`${A}:T=Ghost`),
  '`src/a.ts`/ev().': parseReturns(`${A}:T=Ev`),
  '`src/store.ts`/makeBox().': parseReturns(`${STORE}:T=Box`),
  '`src/store.ts`/arrowBox().': parseReturns(`${STORE}:T=Box`),
  [Q_NEXT]: parseReturns(`${A}:T=Q`),
  '`src/a.ts`/samePlus().': parseReturns(`${A}:T=Store,${A}:T=Store,${A}:-`),
  '`src/a.ts`/twoB().': parseReturns(`${A}:B=String,${A}:B=Array`),
  '`src/a.ts`/bPlus().': parseReturns(`${A}:B=String,${A}:-`),
  '`src/a.ts`/makeStat().': parseReturns(`${A}:T=Stat`),
  '`src/a.ts`/makeAcc().': parseReturns(`${A}:T=Acc`),
  '`src/a.ts`/makeGone().': parseReturns(`${A}:T=Gone`),
  '`src/store.ts`/idx().': parseReturns(`${STORE}:T=Map`),
};
// Gone#put() is a member typeMembers lists whose SYMBOL hasSymbol does not hold.
const R1C_OPTS: Opts = { members: R1C_MEMBERS, returns: R1C_RETURNS, missing: [A_GONE_PUT] };

const ANSWERS_5D: Readonly<Record<string, string>> = {
  RECV,
  BUILTIN,
  PUT: ok(A, A_PUT),
  BOX: ok(TYPES_TS, T_BOX_PUT),
  EV: ok(A, A_EV_CHANGE),
  HOLDER: ok(A, A_HOLDER_MAKE),
};

/** The answer key `key` names for a row whose inner call is `inner` in `from`. */
function want5d(key: string, from: string, inner: string): string {
  if (key === 'LOCAL') return ok(from, `\`${from}\`/${inner}().`, 0.9);
  if (key === 'IMPORTED') return ok(STORE, `\`src/store.ts\`/${inner}().`);
  const found = ANSWERS_5D[key];
  if (found === undefined) throw new Error(`bad answer key ${key}`);
  return found;
}

// label :: from :: inner dotted :: inner extra :: outer dotted :: outer extra :: outer answer :: inner answer
const RULE_5D_ROWS = rows(`
f().m(), same-file function :: src/a.ts :: makeStore :: - :: put :: computed :: PUT :: LOCAL
const = call, boundLocally (5d before rule 4) :: src/a.ts :: makeStore :: - :: s.put :: local :: PUT :: LOCAL
module-level const = call :: src/a.ts :: makeStore :: - :: top.put :: - :: PUT :: LOCAL
overloads that agree :: src/a.ts :: same :: - :: put :: computed :: PUT :: LOCAL
property member (R1e) :: src/a.ts :: ev :: - :: onChange :: computed :: EV :: LOCAL
returnBuiltin String, trim :: src/a.ts :: g :: - :: trim :: computed :: BUILTIN :: LOCAL
returnBuiltin String, substr (Annex B) :: src/a.ts :: g :: - :: substr :: computed :: RECV :: LOCAL
returnBuiltin Array, const = call :: src/a.ts :: names :: - :: xs.join :: local :: BUILTIN :: LOCAL
returnType Map unbound in G, get :: src/a.ts :: index :: - :: get :: computed :: BUILTIN :: LOCAL
returnType Map unbound in G, getOrInsert :: src/a.ts :: index :: - :: getOrInsert :: computed :: RECV :: LOCAL
imported function, T read in G not F (394) :: src/use.ts :: makeBox :: - :: put :: computed :: BOX :: IMPORTED
const = imported call :: src/use.ts :: makeBox :: - :: b.put :: local :: BOX :: IMPORTED
arrow-function const :: src/use.ts :: arrowBox :: - :: put :: computed :: BOX :: IMPORTED
overloads that disagree (Q3) :: src/a.ts :: ov :: - :: put :: computed :: RECV :: LOCAL
one entry with neither field :: src/a.ts :: inferred :: - :: put :: computed :: RECV :: LOCAL
returnType beside returnBuiltin :: src/a.ts :: mixed :: - :: put :: computed :: RECV :: LOCAL
no declared return ([]) :: src/a.ts :: noret :: - :: put :: computed :: RECV :: LOCAL
T bound nowhere and no built-in :: src/a.ts :: ghost :: - :: put :: computed :: RECV :: LOCAL
a member the type lacks :: src/a.ts :: makeStore :: - :: nope :: computed :: RECV :: LOCAL
member tested, workspace type (Q4) :: src/a.ts :: makeStore :: - :: s.put :: local,tested :: RECV :: LOCAL
member tested, returnBuiltin keeps its answer (Q4) :: src/a.ts :: g :: - :: s.trim :: local,tested :: BUILTIN :: LOCAL
member tested, unbound Map keeps the built-in :: src/a.ts :: index :: - :: m.get :: local,tested :: BUILTIN :: LOCAL
inner is a property holding a function :: src/a.ts :: h.make :: t=Holder,local :: put :: computed :: RECV :: HOLDER
inner not resolved :: src/a.ts :: o.make :: local :: put :: computed :: RECV :: RECV
inner external, no target :: src/a.ts :: parseInt :: - :: toFixed :: computed :: RECV :: BUILTIN
refused, never rule 7: JSON.parse :: src/a.ts :: makeStore :: - :: JSON.parse :: - :: RECV :: LOCAL
refused, never rule 7: Math.max :: src/a.ts :: g :: - :: Math.max :: - :: RECV :: LOCAL
agreeing overloads beside one with neither (Q3) :: src/a.ts :: samePlus :: - :: put :: computed :: RECV :: LOCAL
two different returnBuiltins (Q3) :: src/a.ts :: twoB :: - :: trim :: computed :: RECV :: LOCAL
a returnBuiltin beside one with neither (Q3) :: src/a.ts :: bPlus :: - :: trim :: computed :: RECV :: LOCAL
built-in fallback reads G, not F's own Map (394) :: src/use.ts :: idx :: - :: get :: computed :: BUILTIN :: IMPORTED
a static member only :: src/a.ts :: makeStat :: - :: put :: computed :: RECV :: LOCAL
an accessor :: src/a.ts :: makeAcc :: - :: put :: computed :: RECV :: LOCAL
a member whose SYMBOL hasSymbol lacks :: src/a.ts :: makeGone :: - :: put :: computed :: RECV :: LOCAL
computedReceiver with two name parts, left to rule 1 :: src/a.ts :: makeStore :: - :: s.put :: computed :: RECV :: LOCAL
`);

/** q.next() (receiverType Q), n - 1 more `.next()` and a `.run()`, each on the one before. */
function chainSites(n: number): RefSite[] {
  let prev = makeSite(A, 'q.next', 0, { receiverType: 'Q', boundLocally: true });
  const sites = [prev];
  for (let i = 1; i <= n; i += 1) {
    prev = makeSite(A, i === n ? 'run' : 'next', i, {
      computedReceiver: true,
      receiverCall: prev.id,
    });
    sites.push(prev);
  }
  return sites;
}

describe('TsPathResolver rule 5d: a receiver that is a resolved call result (BMO-229 R1c)', () => {
  it.each(RULE_5D_ROWS)(
    '%s',
    async (
      _label,
      from = '',
      inner = '',
      innerExtra = '',
      outer = '',
      outerExtra = '',
      wo = '',
      wi = '',
    ) => {
      const innerSite = makeSite(from, inner, 1, extraOf(innerExtra));
      const outerSite = makeSite(from, outer, 0, {
        ...extraOf(outerExtra),
        receiverCall: innerSite.id,
      });
      expect(await run(R1C_FILES, from, [outerSite, innerSite], R1C_OPTS)).toEqual([
        want5d(wo, from, inner),
        want5d(wi, from, inner),
      ]);
    },
  );

  it('an inner site the batch lacks, and a lookup without declaredReturns: receiver-unknown', async () => {
    const inner = makeSite(A, 'makeStore', 1);
    const outer = makeSite(A, 'put', 0, { computedReceiver: true, receiverCall: inner.id });
    const elsewhere = makeSite(A, 'put', 2, {
      computedReceiver: true,
      receiverCall: 'file:src/a.ts:CALL:f:9#0',
    });
    const missing = await run(R1C_FILES, A, [elsewhere, inner], R1C_OPTS);
    const noLookup = await run(R1C_FILES, A, [outer, inner], { members: R1C_MEMBERS });
    expect([...missing, ...noLookup]).toEqual([
      RECV,
      ok(A, '`src/a.ts`/makeStore().', 0.9),
      RECV,
      ok(A, '`src/a.ts`/makeStore().', 0.9),
    ]);
  });

  // Gherkin: depth 5 resolves; at depth 6 the run would need a sixth hop, and the sixth next (five
  // hops) still resolves. Outermost first, and innermost first: the same answers.
  it('the 5-hop limit: five hops resolve, a sixth does not, in either site order', async () => {
    const five = chainSites(5);
    const six = chainSites(6);
    const next = ok(A, Q_NEXT);
    expect([
      await run(R1C_FILES, A, five.toReversed(), R1C_OPTS),
      await run(R1C_FILES, A, six.toReversed(), R1C_OPTS),
      await run(R1C_FILES, A, six, R1C_OPTS),
    ]).toEqual([
      [ok(A, Q_RUN), next, next, next, next, next],
      [RECV, next, next, next, next, next, next],
      [next, next, next, next, next, next, RECV],
    ]);
  });

  // Answers are memoized per batch: a second resolve on the same resolver answers its own sites.
  it('the memo and the site map belong to one batch', async () => {
    const r = new TsPathResolver();
    await r.open({ rootPath: '/ws', definitions: makeLookup(R1C_FILES, R1C_OPTS) });
    const inner = makeSite(A, 'makeStore', 1);
    const sameIdOtherCall = makeSite(A, 'g', 1);
    const put = makeSite(A, 'put', 0, { computedReceiver: true, receiverCall: inner.id });
    const trim = makeSite(A, 'trim', 0, { computedReceiver: true, receiverCall: inner.id });
    const batches = [[put, inner], [trim, sameIdOtherCall], [put]];
    const out: string[][] = [];
    for (const sites of batches) out.push(shown(await r.resolve(wsPath(A), sites)));
    expect(out).toEqual([
      [ok(A, A_PUT), ok(A, '`src/a.ts`/makeStore().', 0.9)],
      [BUILTIN, ok(A, '`src/a.ts`/g().', 0.9)],
      [RECV],
    ]);
  });

  it('a site of another shape is left to the rules below', async () => {
    const inner = makeSite(A, 'makeStore', 3);
    const files: Files = { [A]: { defs: 'makeStore put', types: 'Store' } };
    const sites = [
      makeSite(A, 'put', 0, { receiverCall: inner.id }),
      makeSite(A, 'o.s.put', 1, { receiverCall: inner.id }),
      makeSite(A, 'Store', 2, { kind: 'base', receiverCall: inner.id }),
      inner,
    ];
    expect(await run(files, A, sites, R1C_OPTS)).toEqual([
      ok(A, '`src/a.ts`/put().', 0.9),
      RECV,
      ok(A, A_STORE, 0.9),
      ok(A, '`src/a.ts`/makeStore().', 0.9),
    ]);
  });
});
