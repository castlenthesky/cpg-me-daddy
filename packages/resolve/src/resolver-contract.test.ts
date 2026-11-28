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
} from '../test/resolver-contract';
import { ChainResolver } from './chain';
import type { Resolution } from './contract';
import { NullResolver } from './null';
import { PythonPathResolver } from './python-path';

const CONFORMING: readonly (readonly [string, MakeResolver])[] = [
  ['null', () => new NullResolver()],
  ['python-path', () => new PythonPathResolver()],
  ['python-path with sourceRoots', () => new PythonPathResolver({ sourceRoots: [wsPath('lib')] })],
];

const pyThenNull: MakeResolver = () =>
  new ChainResolver([new PythonPathResolver(), new NullResolver()]);

const line = (r: Resolution): string =>
  `${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${r.target?.filePath ?? '-'} ${String(r.confidence)}`;

describe('verifyResolverContract: the real resolvers conform', () => {
  it.each(CONFORMING)('%s', async (name, make) => {
    expect(await verifyResolverContract(name, make)).toEqual([]);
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
