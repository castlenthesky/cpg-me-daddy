// verifyResolverContract (the resolver half of C-RESOLVE's suite, stop-list 208) run on the real
// resolvers, and each case shown to fail a deliberately broken one, so no case passes vacuously.
import { describe, expect, it } from 'vitest';
import { ans, at, link, wsPath } from '../test/chain-contract';
import { FixtureResolver } from '../test/fixture-resolver';
import {
  CALL_HELPER,
  CALL_MAIN,
  CALL_MISSING,
  CALL_PRINT,
  HELPER_FQN,
  MAIN_FQN,
  ODD_SITES,
  RESOLVER_CASES,
  runResolverCase,
  SUITE_FILE,
  SUITE_UTIL,
  suiteFixture,
  verifyResolverContract,
  type MakeResolver,
  type ResolverFixture,
} from '../test/resolver-contract';
import { ChainResolver } from './chain';
import type { DefinitionLookup, ImportBindingRef, RefSite, Resolution } from './contract';
import { NullResolver } from './null';
import { PythonPathResolver } from './python-path';
import { TsPathResolver } from './ts-path';

const CONFORMING: readonly (readonly [string, MakeResolver])[] = [
  ['null', () => new NullResolver()],
  ['python-path', () => new PythonPathResolver()],
  ['python-path with sourceRoots', () => new PythonPathResolver({ sourceRoots: [wsPath('lib')] })],
  ['ts-path', () => new TsPathResolver()],
];

const pyTsNull: MakeResolver = () =>
  new ChainResolver([new PythonPathResolver(), new TsPathResolver(), new NullResolver()]);

// ── A TypeScript fixture (controller decision 205): m.ts imports from util.ts, which exports
// helper. Its import sites are all relative, so ts-path looks at every one (INV-14 applies: .ts
// is a declared extension). A bare or non-code specifier is outside ts-path's scope (decisions
// 205(b), 206.2) and is answered in the chain test below, not here. ──

const TS_FILE = wsPath('m.ts');
const TS_UTIL = wsPath('util.ts');
const TS_HELPER = '`util.ts`/helper().';

const named = (module: string, imported: string) => ({
  module,
  relativeDepth: 0,
  imported,
  local: imported,
});

/**
 * m.ts's module-level bindings, in source order: `import { helper }`, `{ x } from './gone'`,
 * `export *`, `import * as u`, `{ missing }` (sprint 88b: the lookup now agrees with m.ts's import
 * sites, as createDefinitionLookup's does, so its calls bind through them).
 */
const TS_BINDINGS: readonly ImportBindingRef[] = [
  named('./util', 'helper'),
  named('./gone', 'x'),
  { module: './util', relativeDepth: 0, imported: '*', local: '*', reexport: true },
  { module: './util', relativeDepth: 0, local: 'u' },
  named('./util', 'missing'),
];

const TS_DEFINITIONS: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (file, name) => (file === TS_UTIL && name === 'helper' ? TS_HELPER : undefined),
  hasSymbol: (fqn) => ['`m.ts`/', '`util.ts`/', TS_HELPER].includes(fqn),
  isIndexed: (file) => file === TS_FILE || file === TS_UTIL,
  importBindings: (file) => (file === TS_FILE ? TS_BINDINGS : []),
  dunderAll: () => undefined,
  moduleExports: (file) => {
    if (file === TS_UTIL) return { entries: [{ name: 'helper', local: 'helper' }], complete: true };
    return file === TS_FILE ? { entries: [], complete: true } : undefined;
  },
  definerExported: (file, name) => (file === TS_UTIL && name === 'helper' ? true : undefined),
  symbolsNamed: (file, name) => (file === TS_UTIL && name === 'helper' ? [TS_HELPER] : []),
};

function tsImport(row: number, binding: ImportBindingRef): RefSite {
  const nodeId = `file:m.ts:IMPORT:$root:${String(row)}`;
  return {
    id: `${nodeId}#0`,
    nodeId,
    filePath: TS_FILE,
    kind: 'import',
    scope: '$root',
    position: { row, column: 9 },
    nameParts: [binding.imported ?? binding.module],
    importBinding: binding,
  };
}

const TS_CALL: RefSite = {
  id: 'file:m.ts:CALL:main:0',
  nodeId: 'file:m.ts:CALL:main:0',
  filePath: TS_FILE,
  kind: 'call',
  scope: 'file:m.ts:METHOD:main',
  position: { row: 7, column: 2 },
  nameParts: ['helper'],
};

/** Sprint 88b (decision 233): `u.helper()`, its receiver `u`, and `class K extends helper`. */
const TS_NS_CALL: RefSite = {
  ...TS_CALL,
  id: 'file:m.ts:CALL:main:1',
  nodeId: 'file:m.ts:CALL:main:1',
  position: { row: 8, column: 4 },
  nameParts: ['u', 'helper'],
};
const TS_RECEIVER: RefSite = {
  ...TS_NS_CALL,
  id: 'file:m.ts:CALL:main:1#recv',
  kind: 'receiver',
  position: { row: 8, column: 2 },
  nameParts: ['u'],
};
const TS_BASE: RefSite = {
  id: 'file:m.ts:TYPE_DECL:K#base0',
  nodeId: 'file:m.ts:TYPE_DECL:K',
  filePath: TS_FILE,
  kind: 'base',
  scope: '$root',
  position: { row: 10, column: 16 },
  nameParts: ['helper'],
};

/** m.ts's import sites (TS_BINDINGS), a call, a namespace call, its receiver, a base. */
const TS_REFS: readonly RefSite[] = [
  ...TS_BINDINGS.map((binding, row) => tsImport(row, binding)),
  TS_CALL,
  TS_NS_CALL,
  TS_RECEIVER,
  TS_BASE,
];

const tsFixture = (): ResolverFixture => ({
  workspace: { rootPath: '/ws', definitions: TS_DEFINITIONS },
  filePath: TS_FILE,
  localSymbols: new Set(['`m.ts`/', '`util.ts`/', TS_HELPER]),
  refs: TS_REFS,
});

const withModule = (r: Resolution): string => `${line(r)} ${r.module ?? '-'}`;

// Controller decision 210 (sprint 86c): INV-14 is per site. A bare specifier is outside ts-path's
// scope by its form, so declining it (`no-resolver`) is not looking; the fixture declares it so.
const TS_BARE = tsImport(5, named('react', 'useState'));
const tsBareFixture = (): ResolverFixture => ({
  ...tsFixture(),
  refs: [...TS_REFS, TS_BARE],
  outOfScope: new Set([TS_BARE.id]),
});
const INV_14 = RESOLVER_CASES.find((c) => c.id === 'INV-14');
const tsPath: MakeResolver = () => new TsPathResolver();

const pyThenNull: MakeResolver = () =>
  new ChainResolver([new PythonPathResolver(), new NullResolver()]);

const line = (r: Resolution): string =>
  `${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${r.target?.filePath ?? '-'} ${String(r.confidence)}`;

describe('verifyResolverContract: the real resolvers conform', () => {
  it.each(CONFORMING)('%s', async (name, make) => {
    expect(await verifyResolverContract(name, make)).toEqual([]);
  });

  it('ts-path on a TypeScript file conforms on every case, INV-14 included', async () => {
    expect(
      await verifyResolverContract('ts-path (m.ts)', () => new TsPathResolver(), tsFixture()),
    ).toEqual([]);
  });

  it('ts-path conforms beside a bare specifier the fixture declares out of scope (decision 210)', async () => {
    expect(
      await verifyResolverContract(
        'ts-path (m.ts, bare)',
        () => new TsPathResolver(),
        tsBareFixture(),
      ),
    ).toEqual([]);
  });

  it('INV-14 passes over only the sites declared out of scope, by id', async () => {
    if (INV_14 === undefined) throw new Error('no INV-14 case');
    const flagged = [`INV-14: ${TS_BARE.id} (import) answered no-resolver`];
    const { outOfScope: _declared, ...undeclared } = tsBareFixture();
    expect(await runResolverCase(INV_14, tsPath, undeclared)).toEqual(flagged);
    const other = { ...tsBareFixture(), outOfScope: new Set([TS_REFS[0]?.id ?? '']) };
    expect(await runResolverCase(INV_14, tsPath, other)).toEqual(flagged);
    expect(await runResolverCase(INV_14, tsPath, tsBareFixture())).toEqual([]);
  });

  it('ts-path answers the TypeScript fixture as ts-path.ts says (the cases are not vacuous)', async () => {
    const f = tsFixture();
    const resolver = new TsPathResolver();
    await resolver.open(f.workspace);
    const { resolutions } = await resolver.resolve(f.filePath, f.refs);
    expect(resolutions.map(withModule)).toEqual([
      `resolved - ${TS_HELPER} util.ts 0.6 -`,
      'unresolved module-not-found - - 0 -',
      'unresolved wildcard - - 0 util.ts',
      'unresolved module-binding - - 0 util.ts',
      'unresolved name-not-exported - - 0 util.ts',
      // Reworked in sprint 88b's RED (REFERENCE, decision 233): the call through `import { helper }`
      // and `u.helper()` through `import * as u` resolve, 0.8; a receiver is never looked at; a base
      // naming a function (`helper().`, no `#`) is receiver-unknown.
      `resolved - ${TS_HELPER} util.ts 0.8 -`,
      `resolved - ${TS_HELPER} util.ts 0.8 -`,
      'unresolved no-resolver - - 0 -',
      'unresolved receiver-unknown - - 0 -',
    ]);
  });

  // Decision 205: the shipped chain. ts-path answers a .py file `no-resolver` (it never looked), so
  // every python-path answer stands, exactly as in chain(python-path > null) above.
  it('chain(python-path > ts-path > null) keeps every python-path answer on a .py file', async () => {
    const f = suiteFixture();
    const chain = pyTsNull();
    await chain.open(f.workspace);
    const { resolutions } = await chain.resolve(f.filePath, f.refs);
    expect(resolutions.map((r) => `${r.status} ${r.reason ?? '-'} ${r.resolvedBy}`)).toEqual([
      'resolved - python-path',
      'unresolved module-not-found python-path',
      'unresolved wildcard python-path',
      'resolved - python-path',
      'external builtin python-path',
      'unresolved receiver-unknown python-path',
      'unresolved receiver-unknown python-path',
      'unresolved receiver-unknown python-path',
      'unresolved no-definition python-path',
      'resolved - python-path',
      'resolved - python-path',
    ]);
    expect(await verifyResolverContract('chain(python-path > ts-path > null)', pyTsNull)).toEqual(
      [],
    );
  });

  // Decision 205: python-path's `no-resolver` for a .ts file lets ts-path's answers stand; a site
  // ts-path declines (a call, a bare or non-code specifier) keeps the first `no-resolver`.
  it('chain(python-path > ts-path > null) on a .ts file: ts-path answers every relative import', async () => {
    const f = tsFixture();
    const refs = [
      ...f.refs,
      tsImport(5, named('react', 'useState')),
      tsImport(6, { module: './defaults.json', relativeDepth: 0, imported: 'default', local: 'd' }),
    ];
    const chain = pyTsNull();
    await chain.open(f.workspace);
    const { resolutions } = await chain.resolve(f.filePath, refs);
    expect(
      resolutions.map((r) => `${r.status} ${r.reason ?? '-'} ${r.resolvedBy} ${r.module ?? '-'}`),
    ).toEqual([
      'resolved - ts-path -',
      'unresolved module-not-found ts-path -',
      'unresolved wildcard ts-path util.ts',
      'unresolved module-binding ts-path util.ts',
      'unresolved name-not-exported ts-path util.ts',
      // Reworked in sprint 88b's RED: ts-path answers the calls and the base; the receiver keeps the
      // first `no-resolver` (no link looks at it), as do the bare and the non-code specifier.
      'resolved - ts-path -',
      'resolved - ts-path -',
      'unresolved no-resolver python-path -',
      'unresolved receiver-unknown ts-path -',
      'unresolved no-resolver python-path -',
      'unresolved no-resolver python-path -',
    ]);
    // Sprint 88b: ts-path now looks at the calls and bases the chain declares for .ts files, so the
    // chain conforms there too (the bare specifier is out of scope, decision 210).
    expect(
      await verifyResolverContract(
        'chain(python-path > ts-path > null) (m.ts, bare)',
        pyTsNull,
        tsBareFixture(),
      ),
    ).toEqual([]);
  });

  it('chain(python-path > null) conforms on every case, INV-14 included', async () => {
    expect(await verifyResolverContract('chain(python-path > null)', pyThenNull)).toEqual([]);
  });

  // Decision 127 settles the sprint 44 stop-list item: null's "I never looked" no longer replaces a
  // reason python-path inspected (INV-9 amended: the last INSPECTING answer), so the chain says why.
  it('chain(python-path > null) keeps every python-path answer, the open ones included', async () => {
    const f = suiteFixture();
    const chain = pyThenNull();
    await chain.open(f.workspace);
    const { resolutions } = await chain.resolve(f.filePath, f.refs);
    expect(resolutions.map((r) => `${r.status} ${r.reason ?? '-'} ${r.resolvedBy}`)).toEqual([
      'resolved - python-path',
      'unresolved module-not-found python-path',
      'unresolved wildcard python-path',
      'resolved - python-path',
      'external builtin python-path',
      'unresolved receiver-unknown python-path',
      'unresolved receiver-unknown python-path',
      'unresolved receiver-unknown python-path',
      'unresolved no-definition python-path',
      'resolved - python-path',
      'resolved - python-path',
    ]);
  });

  it('python-path answers the suite fixture as python-path.ts says (the cases are not vacuous)', async () => {
    const f = suiteFixture();
    const resolver = new PythonPathResolver();
    await resolver.open(f.workspace);
    const { resolutions } = await resolver.resolve(f.filePath, f.refs);
    expect(resolutions.map(line)).toEqual([
      `resolved - ${HELPER_FQN} util.py 0.6`,
      'unresolved module-not-found - - 0',
      'unresolved wildcard - - 0',
      `resolved - ${HELPER_FQN} util.py 0.8`,
      'external builtin site:python-stdlib`print(). - 1',
      'unresolved receiver-unknown - - 0',
      'unresolved receiver-unknown - - 0',
      'unresolved receiver-unknown - - 0',
      'unresolved no-definition - - 0',
      `resolved - ${MAIN_FQN} m.py 0.9`,
      // decision 126: `class K(helper)`, bound by the $root import of helper
      `resolved - ${HELPER_FQN} util.py 0.8`,
    ]);
  });
});

// ── Broken resolvers: each case must fail at least one. FixtureResolver checks no lifecycle and
// ignores the token, so it is the broken resolver for INV-6 and INV-20 as it stands. ──

const ODD_IMPORT = ODD_SITES[0]?.id;
const at0 = (row: number) => ({ filePath: SUITE_UTIL, position: { row, column: 4 } });
const rejectOdd = (rs: readonly Resolution[]) => {
  if (rs.some((r) => r.refId === ODD_IMPORT)) throw new Error('no importBinding');
  return rs;
};
let flakyRuns = 0;
const flaky = (rs: readonly Resolution[]) => {
  flakyRuns += 1;
  return flakyRuns % 2 === 1 ? rs : rs.map((r) => ({ ...r, reason: 'module-not-found' as const }));
};
const unaskedTarget = { target: { fqn: HELPER_FQN }, confidence: 0 } as const;
const MUTE = { status: 'unresolved', confidence: 0 } as const;
const VAGUE = { status: 'external', target: { fqn: HELPER_FQN }, confidence: 1 } as const;
/** INV-31 (BMO-266): an ambiguous answer on helper with these candidates (m.py's fqns sort before util.py's). */
const amb = (...fqns: readonly string[]) => ({
  status: 'ambiguous' as const,
  target: { fqn: HELPER_FQN },
  candidates: fqns.map((fqn) => ({ fqn })),
  confidence: 0.5,
});
const ambLink = (answer: Omit<Resolution, 'refId' | 'resolvedBy'>) => () =>
  link('amb', [at(CALL_HELPER, answer)]);

const BROKEN: readonly (readonly [string, string, MakeResolver])[] = [
  ['INV-1', 'drops the last answer', () => link('drop', [], { mangle: (rs) => rs.slice(0, -1) })],
  ['INV-1', 'answers in reverse', () => link('rev', [], { mangle: (rs) => rs.toReversed() })],
  [
    'INV-2',
    'answers a call it does not declare',
    () =>
      link('kinds', [at(CALL_HELPER, ans('resolved'))], { capabilities: { kinds: ['import'] } }),
  ],
  ['INV-6', 'answers before open', () => new FixtureResolver([])],
  [
    'INV-8',
    'rejects a site with no importBinding',
    () => link('strict', [], { mangle: rejectOdd }),
  ],
  ['INV-8', 'an unresolved answer with no reason', () => link('mute', [at(CALL_MISSING, MUTE)])],
  [
    'INV-13',
    'invents an fqn',
    () =>
      link('inventor', [
        at(CALL_MISSING, { status: 'resolved', target: { fqn: '`m.py`/nope().' }, confidence: 1 }),
      ]),
  ],
  ['INV-31', 'one candidate', ambLink(amb(HELPER_FQN))],
  ['INV-31', 'candidates out of order', ambLink(amb(HELPER_FQN, MAIN_FQN))],
  ['INV-31', 'one candidate twice', ambLink(amb(HELPER_FQN, HELPER_FQN))],
  ['INV-31', 'a target that is no candidate', ambLink(amb('`m.py`/', MAIN_FQN))],
  ['INV-31', 'a candidate with no SYMBOL', ambLink(amb('`m.py`/nope().', HELPER_FQN))],
  [
    'INV-31',
    'candidates on a resolved answer',
    ambLink({ ...amb(MAIN_FQN, HELPER_FQN), status: 'resolved' }),
  ],
  [
    'INV-14',
    'says no-resolver after looking',
    () =>
      link('lazy', [
        at(CALL_MISSING, { status: 'unresolved', reason: 'no-resolver', confidence: 0 }),
      ]),
  ],
  ['INV-20', 'ignores the token', () => new FixtureResolver([])],
  ['INV-22', 'answers differently on a second run', () => link('flaky', [], { mangle: flaky })],
  [
    'vocabulary',
    'confidence above 1',
    () =>
      link('loud', [
        at(CALL_MAIN, { status: 'resolved', target: { fqn: MAIN_FQN }, confidence: 1.5 }),
      ]),
  ],
  [
    'vocabulary',
    'an open answer with confidence',
    () => link('hopeful', [at(CALL_MISSING, { status: 'dynamic', confidence: 0.3 })]),
  ],
  [
    'shape',
    'an external with a definition',
    () =>
      link('ext', [
        at(CALL_PRINT, {
          status: 'external',
          definition: at0(9),
          confidence: 1,
          reason: 'builtin',
        }),
      ]),
  ],
  [
    'shape',
    'an open answer with a target',
    () =>
      link('open', [
        at(CALL_MISSING, { status: 'unresolved', reason: 'no-definition', ...unaskedTarget }),
      ]),
  ],
  [
    'shape',
    'a resolved answer naming nothing',
    () => link('blank', [at(CALL_MISSING, { status: 'resolved', confidence: 1 })]),
  ],
  [
    'self',
    'points at the reference itself',
    () =>
      link('mirror', [
        at(CALL_MAIN, {
          status: 'resolved',
          definition: { filePath: SUITE_FILE, position: CALL_MAIN.position },
          confidence: 1,
        }),
      ]),
  ],
  [
    'paths',
    'a definition outside the index (another spelling of the path)',
    () =>
      link('abs', [
        at(CALL_HELPER, {
          status: 'resolved',
          definition: { filePath: wsPath('private/util.py'), position: { row: 0, column: 4 } },
          confidence: 1,
        }),
      ]),
  ],
  [
    'paths',
    'an external inside an indexed file',
    () =>
      link('inside', [
        at(CALL_HELPER, {
          status: 'external',
          target: { fqn: HELPER_FQN, filePath: SUITE_UTIL },
          confidence: 1,
        }),
      ]),
  ],
  [
    'paths',
    'an external naming a local fqn, no filePath',
    () => link('vague', [at(CALL_HELPER, VAGUE)]),
  ],
  [
    'lifecycle',
    'reports a negative restart count',
    () => link('odd', [], { status: { restarts: -1 } }),
  ],
  [
    'diagnostics',
    'times out a site without degrading',
    () => link('slow', [], { diagnostics: { timedOutSites: 1 } }),
  ],
];

describe('verifyResolverContract: every case fails a deliberately broken resolver', () => {
  it('every case is broken by at least one row below', () => {
    expect(new Set(BROKEN.map(([id]) => id))).toEqual(new Set(RESOLVER_CASES.map((c) => c.id)));
  });

  it.each(BROKEN)('%s: %s', async (id, _what, make) => {
    const c = RESOLVER_CASES.find((x) => x.id === id);
    const problems = c === undefined ? [] : await runResolverCase(c, make);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p) => p.startsWith(id))).toBe(true);
  });
});
