import type { EdgeElement, RefSite } from '@cpg/extract';
import { validateRowDelta } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { declares, defines, extracted, node, seal } from '../test/files';
import { FixtureResolver, type FixtureAnswer } from '../test/fixture-resolver';
import { applyResolutions } from './apply';
import { ChainResolver } from './chain';
import type { Resolution, ResolveBatch, ResolveReport, Resolver } from './contract';
import { createDefinitionLookup } from './lookup';
import { NullResolver } from './null';

// ── Rung 06 (fixtures/ladder/06-import): main.py imports helper from util.py and calls it. ──

const MAIN = wsPath('main.py');
const UTIL = wsPath('util.py');
const HELPER = '`util.py`/helper().';
const IMPORT_ID = 'file:main.py:IMPORT:$root:0';
const CALL_ID = 'file:main.py:CALL:main:0';

const importSite: RefSite = {
  id: `${IMPORT_ID}#0`,
  nodeId: IMPORT_ID,
  filePath: MAIN,
  kind: 'import',
  scope: '$root',
  position: { row: 0, column: 17 },
  nameParts: ['helper'],
  importBinding: { module: 'util', relativeDepth: 0, imported: 'helper', local: 'helper' },
};
const callSite: RefSite = {
  id: CALL_ID,
  nodeId: CALL_ID,
  filePath: MAIN,
  kind: 'call',
  scope: 'file:main.py:METHOD:main',
  position: { row: 4, column: 4 },
  nameParts: ['helper'],
};

const main = extracted(MAIN, {
  nodes: [
    node('MODULE', 'file:main.py:MODULE:$root', MAIN, [0, 0, 5, 0], { name: 'main' }),
    node('IMPORT', IMPORT_ID, MAIN, [0, 0, 0, 23], {
      source_text: 'util',
      imported_names: ['helper'],
    }),
    node('METHOD', 'file:main.py:METHOD:main', MAIN, [3, 0, 4, 12], { name: 'main' }, [3, 4, 3, 8]),
    node('CALL', CALL_ID, MAIN, [4, 4, 4, 12], { callee_name: 'helper', args_count: 0 }),
  ],
  symbols: ['`main.py`/', '`main.py`/main().'],
  edges: [
    defines('MODULE', 'file:main.py:MODULE:$root', '`main.py`/'),
    declares('MODULE', 'file:main.py:MODULE:$root', 'IMPORT', IMPORT_ID),
    declares('MODULE', 'file:main.py:MODULE:$root', 'METHOD', 'file:main.py:METHOD:main'),
    defines('METHOD', 'file:main.py:METHOD:main', '`main.py`/main().'),
  ],
  refSites: [importSite, callSite],
});
const util = extracted(UTIL, {
  nodes: [
    node('MODULE', 'file:util.py:MODULE:$root', UTIL, [0, 0, 2, 0], { name: 'util' }),
    node(
      'METHOD',
      'file:util.py:METHOD:helper',
      UTIL,
      [0, 0, 1, 8],
      { name: 'helper' },
      [0, 4, 0, 10],
    ),
  ],
  symbols: ['`util.py`/', HELPER],
  edges: [
    defines('MODULE', 'file:util.py:MODULE:$root', '`util.py`/'),
    declares('MODULE', 'file:util.py:MODULE:$root', 'METHOD', 'file:util.py:METHOD:helper'),
    defines('METHOD', 'file:util.py:METHOD:helper', HELPER),
  ],
});
const RUNG_06 = seal(main, util);

const AT_HELPER = { filePath: UTIL, position: { row: 0, column: 4 } };

async function resolveMain(links: readonly Resolver[]) {
  const chain = new ChainResolver(links);
  await chain.open({ rootPath: '/ws', definitions: createDefinitionLookup(RUNG_06) });
  const batch = await chain.resolve(MAIN, RUNG_06.files.get(MAIN)?.refSites ?? []);
  return applyResolutions(RUNG_06, [batch]);
}

const ZERO_KINDS = {
  call: 0,
  import: 0,
  receiver: 0,
  'receiver-type': 0,
  base: 0,
  reference: 0,
  type: 0,
};
const EMPTY_KINDS = {
  call: {},
  import: {},
  receiver: {},
  'receiver-type': {},
  base: {},
  reference: {},
  type: {},
};

describe('applyResolutions: rung 06 through chain(fixture > null)', () => {
  it('writes the rung [resolution] lines: CALLS and IMPORTS to util.py SYMBOL', async () => {
    const fixture = new FixtureResolver([
      {
        kind: 'import',
        from: MAIN,
        row: 0,
        column: 17,
        answer: { status: 'resolved', definition: AT_HELPER, confidence: 1 },
      },
      {
        kind: 'call',
        from: MAIN,
        row: 4,
        column: 4,
        answer: { status: 'resolved', definition: AT_HELPER, confidence: 1 },
      },
    ]);
    const { edges, report } = await resolveMain([fixture, new NullResolver()]);
    expect(edges).toStrictEqual([
      {
        type: 'CALLS',
        from: { by: 'id', label: 'CALL', key: CALL_ID },
        to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
        properties: { status: 'resolved', confidence: 1, resolvedBy: 'fixture' },
      },
      {
        type: 'IMPORTS',
        from: { by: 'id', label: 'IMPORT', key: IMPORT_ID },
        to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
        properties: { status: 'resolved' },
      },
    ]);
    expect(fixture.unmatched()).toEqual([]);
    expect(report).toStrictEqual({
      siteCount: { ...ZERO_KINDS, call: 1, import: 1 },
      statusCount: { ...EMPTY_KINDS, call: { resolved: 1 }, import: { resolved: 1 } },
      reasonCount: {},
      byResolver: { fixture: 2 },
      unresolvedRate: { call: 0, import: 0 },
      degradedBatches: 0,
      backendRestarts: 0,
      edgeCount: 2,
      droppedNoSymbol: 0,
    });
  });

  it('the null control: no edge, every site unresolved no-resolver, counted', async () => {
    const { edges, report } = await resolveMain([new NullResolver()]);
    expect(edges).toEqual([]);
    expect(report).toStrictEqual({
      siteCount: { ...ZERO_KINDS, call: 1, import: 1 },
      statusCount: { ...EMPTY_KINDS, call: { unresolved: 1 }, import: { unresolved: 1 } },
      reasonCount: { 'no-resolver': 2 },
      byResolver: { null: 2 },
      unresolvedRate: { call: 1, import: 1 },
      degradedBatches: 0,
      backendRestarts: 0,
      edgeCount: 0,
      droppedNoSymbol: 0,
    });
  });
});

// ── A synthetic workspace: a.py defines f and holds the print builtin; b.py's sites are answered
// by hand-written batches; c.py has a site and no batch. ──

const A_PY = wsPath('a.py');
const B_PY = wsPath('b.py');
const C_PY = wsPath('c.py');
const F = '`a.py`/f().';
const PRINT = 'site:python-stdlib`print().';
const GHOST = '`a.py`/ghost().';
/** g DEFINES this fqn, but no symbols channel holds it. */
const UNLISTED = '`a.py`/g().';

const a = extracted(A_PY, {
  nodes: [
    node('MODULE', 'file:a.py:MODULE:$root', A_PY, [0, 0, 6, 0], { name: 'a' }),
    node('METHOD', 'file:a.py:METHOD:f', A_PY, [0, 0, 2, 8], { name: 'f' }, [0, 4, 0, 5]),
    node('METHOD', 'file:a.py:METHOD:g', A_PY, [3, 0, 4, 8], { name: 'g' }, [3, 4, 3, 5]),
  ],
  symbols: ['`a.py`/', F],
  builtins: [PRINT],
  edges: [
    defines('MODULE', 'file:a.py:MODULE:$root', '`a.py`/'),
    declares('MODULE', 'file:a.py:MODULE:$root', 'METHOD', 'file:a.py:METHOD:f'),
    defines('METHOD', 'file:a.py:METHOD:f', F),
    declares('MODULE', 'file:a.py:MODULE:$root', 'METHOD', 'file:a.py:METHOD:g'),
    defines('METHOD', 'file:a.py:METHOD:g', UNLISTED),
  ],
});

const callId = (n: number) => `file:b.py:CALL:$root:${String(n)}`;
const importId = (n: number) => `file:b.py:IMPORT:$root:${String(n)}`;

function call(n: number): RefSite {
  const id = callId(n);
  return {
    id,
    nodeId: id,
    filePath: B_PY,
    kind: 'call',
    scope: '$root',
    position: { row: n, column: 0 },
    nameParts: ['f'],
  };
}
function receiver(
  n: number,
  kind: 'receiver' | 'receiver-type',
  declined?: 'receiver-unknown',
): RefSite {
  const suffix = kind === 'receiver' ? 'recv' : 'type';
  return {
    id: `${callId(n)}#${suffix}`,
    nodeId: callId(n),
    filePath: B_PY,
    kind,
    scope: '$root',
    position: { row: n, column: 0 },
    nameParts: ['g'],
    ...(declined === undefined ? {} : { declined }),
  };
}
function binding(n: number, k: number): RefSite {
  return {
    id: `${importId(n)}#${String(k)}`,
    nodeId: importId(n),
    filePath: B_PY,
    kind: 'import',
    scope: '$root',
    position: { row: 20 + n, column: 7 + k },
    nameParts: ['f'],
    importBinding: { module: 'a', relativeDepth: 0, imported: 'f', local: 'f' },
  };
}

const C_SITE: RefSite = {
  ...call(0),
  id: 'file:c.py:CALL:$root:0',
  nodeId: 'file:c.py:CALL:$root:0',
  filePath: C_PY,
};

const b = extracted(B_PY, {
  refSites: [
    call(1),
    receiver(1, 'receiver'),
    receiver(1, 'receiver-type'),
    receiver(10, 'receiver', 'receiver-unknown'),
    call(11),
    call(12),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map(call),
    binding(0, 0),
    binding(0, 1),
    binding(0, 2),
    binding(1, 0),
  ],
});
const c = extracted(C_PY, { refSites: [C_SITE] });
const SET = seal(a, b, c);

const at = (row: number, column: number) => ({ filePath: A_PY, position: { row, column } });
const outside = { filePath: wsPath('site-packages/x.py'), position: { row: 0, column: 0 } };

function r(
  refId: string,
  resolvedBy: string,
  rest: Omit<Resolution, 'refId' | 'resolvedBy'>,
): Resolution {
  return { refId, resolvedBy, ...rest };
}

function batchOf(
  path: string,
  resolutions: readonly Resolution[],
  degraded: boolean,
): ResolveBatch {
  return {
    resolutions,
    diagnostics: {
      resolverId: 'test',
      filePath: wsPath(path),
      siteCount: resolutions.length,
      backend: degraded ? 'degraded' : 'ready',
      degraded,
      elapsedMs: 1,
      timedOutSites: 0,
    },
  };
}

const BATCHES: readonly ResolveBatch[] = [
  batchOf(
    'b.py',
    [
      r(callId(1), 'r1', { status: 'resolved', definition: at(0, 4), confidence: 0.9 }),
      r(`${callId(1)}#recv`, 'r2', { status: 'resolved', definition: at(0, 4), confidence: 1 }),
      r(`${callId(1)}#type`, 'r2', { status: 'resolved', target: { fqn: F }, confidence: 1 }),
      // decision 193: an answer's definition maps only at a name token; f's is 0:4
      r(callId(2), 'r1', { status: 'ambiguous', definition: at(0, 4), confidence: 0.5 }),
      r(callId(3), 'r1', {
        status: 'resolved',
        target: { fqn: F },
        definition: at(5, 0),
        confidence: 0.8,
      }),
      r(callId(4), 'r1', {
        status: 'resolved',
        target: { fqn: GHOST },
        definition: at(0, 4),
        confidence: 1,
      }),
      r(callId(5), 'r2', {
        status: 'external',
        target: { fqn: PRINT },
        reason: 'builtin',
        confidence: 1,
      }),
      r(callId(6), 'r2', { status: 'external', reason: 'builtin', confidence: 1 }),
      r(callId(7), 'r1', { status: 'resolved', definition: outside, confidence: 1 }),
      r(callId(8), 'r1', { status: 'resolved', definition: at(0, 4), confidence: 1 }),
      r(callId(9), 'r2', { status: 'dynamic', target: { fqn: F }, confidence: 0 }),
      r(callId(12), 'r1', { status: 'resolved', definition: at(3, 4), confidence: 1 }),
      r(`${importId(0)}#0`, 'r1', { status: 'ambiguous', definition: at(0, 4), confidence: 0.5 }),
      r(`${importId(0)}#1`, 'r3', { status: 'resolved', definition: at(0, 4), confidence: 1 }),
      r(`${importId(0)}#2`, 'r2', {
        status: 'external',
        target: { fqn: PRINT },
        reason: 'builtin',
        confidence: 1,
      }),
      r(`${importId(1)}#0`, 'r2', {
        status: 'external',
        target: { fqn: PRINT },
        reason: 'builtin',
        confidence: 1,
      }),
      r('nope', 'r1', { status: 'resolved', target: { fqn: F }, confidence: 1 }),
      r(C_SITE.id, 'r1', { status: 'resolved', target: { fqn: F }, confidence: 1 }),
    ],
    true,
  ),
  batchOf(
    'b.py',
    [r(callId(8), 'r2', { status: 'unresolved', reason: 'no-definition', confidence: 0 })],
    false,
  ),
  batchOf('a.py', [], true),
];

const callsEdge = (n: number, to: string, properties: EdgeElement['properties']): EdgeElement => ({
  type: 'CALLS',
  from: { by: 'id', label: 'CALL', key: callId(n) },
  to: { by: 'fqn', label: 'SYMBOL', key: to },
  properties,
});
const importsEdge = (n: number, to: string, status: string): EdgeElement => ({
  type: 'IMPORTS',
  from: { by: 'id', label: 'IMPORT', key: importId(n) },
  to: { by: 'fqn', label: 'SYMBOL', key: to },
  properties: { status },
});

const EXPECTED_EDGES: readonly EdgeElement[] = [
  callsEdge(1, F, { status: 'resolved', confidence: 0.9, resolvedBy: 'r1' }),
  callsEdge(2, F, { status: 'ambiguous', confidence: 0.5, resolvedBy: 'r1' }),
  callsEdge(3, F, { status: 'resolved', confidence: 0.8, resolvedBy: 'r1' }),
  callsEdge(5, PRINT, { status: 'external', reason: 'builtin', confidence: 1, resolvedBy: 'r2' }),
  importsEdge(0, F, 'ambiguous'),
  importsEdge(0, PRINT, 'external'),
  importsEdge(1, PRINT, 'external'),
];

const EXPECTED_REPORT: ResolveReport = {
  siteCount: {
    call: 11,
    import: 4,
    receiver: 2,
    'receiver-type': 1,
    base: 0,
    reference: 0,
    type: 0,
  },
  statusCount: {
    call: { resolved: 5, ambiguous: 1, external: 2, unresolved: 2, dynamic: 1 },
    import: { ambiguous: 1, resolved: 1, external: 2 },
    receiver: { resolved: 1, unresolved: 1 },
    'receiver-type': { resolved: 1 },
    base: {},
    reference: {},
    type: {},
  },
  reasonCount: { builtin: 4, 'no-definition': 1, 'receiver-unknown': 1, 'no-resolver': 1 },
  byResolver: { r1: 7, r2: 8, r3: 1 },
  unresolvedRate: { call: 2 / 11, import: 0, receiver: 0.5, 'receiver-type': 0 },
  degradedBatches: 2,
  backendRestarts: 0,
  edgeCount: 7,
  droppedNoSymbol: 6,
};

const applied = () => applyResolutions(SET, BATCHES);

describe('applyResolutions: edges', () => {
  it('CALLS carry status, reason, confidence, resolvedBy; IMPORTS status alone; set order; one per (type, from, to)', () => {
    expect(applied().edges).toStrictEqual(EXPECTED_EDGES);
  });

  it('every edge passes the model schema (CALL/IMPORT -> SYMBOL, declared properties only)', () => {
    const rows = applied().edges.map((e) => ({
      type: e.type,
      fromLabel: e.from.label,
      toLabel: e.to.label,
      properties: { ...e.properties },
    }));
    expect(rows).toHaveLength(EXPECTED_EDGES.length);
    expect(validateRowDelta({ nodes: [], edges: rows })).toEqual({ ok: true, problems: [] });
  });

  it('INV-13: the target wins over the definition, and an fqn the set lacks yields no edge', () => {
    const { edges } = applied();
    const from = (n: number) => edges.filter((e) => e.from.key === callId(n)).map((e) => e.to.key);
    expect([from(3), from(4)]).toEqual([[F], []]);
    expect(edges.some((e) => e.to.key === GHOST)).toBe(false);
  });

  it('INV-13: a definition whose definer fqn no symbols channel holds yields no edge', () => {
    const { edges } = applied();
    expect(edges.some((e) => e.from.key === callId(12) || e.to.key === UNLISTED)).toBe(false);
  });

  it('an open answer (rank <= 1) yields no edge even when it names a symbol', () => {
    expect(applied().edges.some((e) => e.from.key === callId(9))).toBe(false);
  });

  it('IMPORTS: one IMPORT reaches two targets; of two sites on one edge the first keeps it', () => {
    const fromImport0 = applied().edges.filter((e) => e.from.key === importId(0));
    expect(fromImport0).toStrictEqual([
      importsEdge(0, F, 'ambiguous'),
      importsEdge(0, PRINT, 'external'),
    ]);
  });

  // BMO-266 (C-RESOLVE INV-31, controller decision 510). a.py's SYMBOLs: PRINT is external, F is f.
  it('an ambiguous call: one CALLS edge per candidate, in fqn order, the same properties on each', () => {
    const answer = {
      status: 'ambiguous',
      target: { fqn: PRINT },
      candidates: [{ fqn: GHOST }, { fqn: PRINT }, { fqn: F, filePath: A_PY }],
      confidence: 0.5,
    } as const;
    const { edges, report, nodeProperties } = applyResolutions(SET, [
      batchOf('b.py', [r(callId(1), 'r1', answer), r(callId(2), 'r1', answer)], false),
    ]);
    const properties = { status: 'ambiguous', confidence: 0.5, resolvedBy: 'r1' };
    // GHOST has no SYMBOL (INV-13). F's '`' (96) sorts before PRINT's 's' (115).
    expect(edges).toStrictEqual([
      callsEdge(1, F, properties),
      callsEdge(1, PRINT, properties),
      callsEdge(2, F, properties),
      callsEdge(2, PRINT, properties),
    ]);
    // A call is one site and one status, however many edges it has.
    expect(report.statusCount.call['ambiguous']).toBe(2);
    expect([report.edgeCount, report.byResolver['r1'], report.droppedNoSymbol]).toEqual([4, 2, 0]);
    // It writes edges, so no carrier (decision 148).
    expect([nodeProperties.has(callId(1)), nodeProperties.has(callId(2))]).toEqual([false, false]);
  });

  // Round two (test review, #4): a held answer may outlive its target's def.
  it('an ambiguous call whose target has no SYMBOL keeps the edges to the candidates that have one; it is dropped when none has', () => {
    const gone = { status: 'ambiguous', target: { fqn: GHOST }, confidence: 0.5 } as const;
    const { edges, report, nodeProperties } = applyResolutions(SET, [
      batchOf(
        'b.py',
        [
          r(callId(1), 'r1', { ...gone, candidates: [{ fqn: F }, { fqn: GHOST }] }),
          r(callId(2), 'r1', { ...gone, candidates: [{ fqn: GHOST }, { fqn: UNLISTED }] }),
        ],
        false,
      ),
    ]);
    expect(edges).toStrictEqual([
      callsEdge(1, F, { status: 'ambiguous', confidence: 0.5, resolvedBy: 'r1' }),
    ]);
    expect([report.edgeCount, report.droppedNoSymbol]).toEqual([1, 1]);
    expect(nodeProperties.has(callId(1))).toBe(false);
    expect(nodeProperties.get(callId(2))).toStrictEqual({ resolution_status: 'ambiguous' });
  });

  it('an ambiguous call that knows one target writes that edge alone', () => {
    const one = { status: 'ambiguous', target: { fqn: F }, confidence: 0.5 } as const;
    const { edges } = applyResolutions(SET, [batchOf('b.py', [r(callId(1), 'r1', one)], false)]);
    expect(edges).toStrictEqual([
      callsEdge(1, F, { status: 'ambiguous', confidence: 0.5, resolvedBy: 'r1' }),
    ]);
  });

  it('an ambiguous import writes its target alone: target_symbol has one entry per name (INV-28)', () => {
    const { edges, nodeProperties } = applyResolutions(SET, [
      batchOf(
        'b.py',
        [
          r(`${importId(1)}#0`, 'r1', {
            status: 'ambiguous',
            target: { fqn: F },
            candidates: [{ fqn: F }, { fqn: PRINT }],
            confidence: 0.5,
          }),
        ],
        false,
      ),
    ]);
    expect(edges).toStrictEqual([importsEdge(1, F, 'ambiguous')]);
    expect(nodeProperties.get(importId(1))).toStrictEqual({ target_symbol: [F] });
  });

  it('edges follow the set order across files, not the batch order', () => {
    const { edges } = applyResolutions(SET, [
      batchOf(
        'c.py',
        [r(C_SITE.id, 'r1', { status: 'resolved', target: { fqn: F }, confidence: 1 })],
        false,
      ),
      batchOf(
        'b.py',
        [r(callId(1), 'r2', { status: 'resolved', target: { fqn: F }, confidence: 1 })],
        false,
      ),
    ]);
    expect(edges.map((e) => e.from.key)).toEqual([callId(1), C_SITE.nodeId]);
  });

  it('a batch answers only its own file: a stray answer for another file site is dropped there too', () => {
    const { edges, report } = applyResolutions(SET, [
      batchOf(
        'b.py',
        [r(C_SITE.id, 'r1', { status: 'resolved', target: { fqn: F }, confidence: 1 })],
        false,
      ),
      batchOf('c.py', [], false),
    ]);
    expect(edges).toEqual([]);
    expect(report.byResolver).toStrictEqual({});
    expect(report.statusCount.call).toStrictEqual({ unresolved: 12 });
    expect(report.reasonCount).toStrictEqual({ 'no-resolver': 18, 'receiver-unknown': 1 });
  });

  it('a receiver answer yields no edge and leaves its call edge as the call answer said', () => {
    const { edges } = applied();
    expect(edges.filter((e) => e.from.key === callId(1))).toStrictEqual([EXPECTED_EDGES[0]]);
  });

  it('the later batch answer for a site counts; answers for sites outside the batch file are ignored', () => {
    const { edges } = applied();
    expect(edges.some((e) => e.from.key === callId(8))).toBe(false);
    expect(edges.some((e) => e.from.key === C_SITE.nodeId)).toBe(false);
  });
});

describe('applyResolutions: report', () => {
  it('counts every site of the batched files by kind, status, reason and resolver', () => {
    expect(applied().report).toStrictEqual(EXPECTED_REPORT);
  });

  it('INV-21: unresolvedRate per kind over that kind own sites', () => {
    expect(applied().report.unresolvedRate).toStrictEqual({
      call: 2 / 11,
      import: 0,
      receiver: 0.5,
      'receiver-type': 0,
    });
  });

  it('INV-25: degradedBatches counts each degraded batch, one with no sites included', () => {
    expect(applied().report.degradedBatches).toBe(2);
  });

  it('INV-25: the degraded flag counts, not the backend state', () => {
    const flagged = {
      ...batchOf('b.py', [], true),
      diagnostics: { ...batchOf('b.py', [], true).diagnostics, backend: 'warming' as const },
    };
    const unflagged = {
      ...batchOf('a.py', [], false),
      diagnostics: { ...batchOf('a.py', [], false).diagnostics, backend: 'degraded' as const },
    };
    // Two flagged on a warming backend, one unflagged on a degraded one: 2, where the state gives 1.
    const batches = [flagged, unflagged, flagged];
    expect(applyResolutions(SET, batches).report.degradedBatches).toBe(2);
  });

  it('INV-26: answered-but-edgeless is droppedNoSymbol, keeps its status, never counts as unresolved', () => {
    const { report } = applied();
    expect(report.droppedNoSymbol).toBe(6);
    expect(report.statusCount.call).toStrictEqual(EXPECTED_REPORT.statusCount.call);
    expect(report.unresolvedRate.call).toBe(2 / 11);
  });

  it('a file with no batch is not counted, and a kind with no sites has no rate', () => {
    const only = applyResolutions(SET, [
      batchOf(
        'c.py',
        [r(C_SITE.id, 'r1', { status: 'unresolved', reason: 'module-not-found', confidence: 0 })],
        false,
      ),
    ]);
    expect(only.edges).toEqual([]);
    expect(only.report).toStrictEqual({
      siteCount: { ...ZERO_KINDS, call: 1 },
      statusCount: { ...EMPTY_KINDS, call: { unresolved: 1 } },
      reasonCount: { 'module-not-found': 1 },
      byResolver: { r1: 1 },
      unresolvedRate: { call: 1 },
      degradedBatches: 0,
      backendRestarts: 0,
      edgeCount: 0,
      droppedNoSymbol: 0,
    });
  });

  it('no batches: no edges and an empty report', () => {
    expect(applyResolutions(SET, [])).toStrictEqual({
      edges: [],
      nodeProperties: new Map(),
      report: {
        siteCount: ZERO_KINDS,
        statusCount: EMPTY_KINDS,
        reasonCount: {},
        byResolver: {},
        unresolvedRate: {},
        degradedBatches: 0,
        backendRestarts: 0,
        edgeCount: 0,
        droppedNoSymbol: 0,
      },
    });
  });
});

// ── Controller decision 122: a declined site keeps its declined reason when its answer is rank 0
// with reason no-resolver ("I never looked", INV-14), from any link; any other answer wins. ──

const D_PY = wsPath('d.py');
type DKind = 'call' | 'receiver' | 'receiver-type';
const dSite = (
  n: number,
  kind: DKind,
  declined?: 'receiver-unknown' | 'unsupported-kind',
): RefSite => ({
  id: `d${String(n)}`,
  nodeId: `file:d.py:CALL:$root:${String(n)}`,
  filePath: D_PY,
  kind,
  scope: '$root',
  position: { row: n, column: 0 },
  nameParts: ['g'],
  ...(declined === undefined ? {} : { declined }),
});
const RU = 'receiver-unknown';
const D_SET = seal(
  extracted(D_PY, {
    refSites: [
      ...[0, 1, 2, 3, 4].map((n) => dSite(n, 'receiver', RU)),
      dSite(5, 'call'),
      dSite(6, 'receiver', RU),
      dSite(7, 'receiver-type', RU),
      dSite(8, 'call', 'unsupported-kind'),
      dSite(9, 'receiver'),
      dSite(10, 'receiver', RU),
      dSite(11, 'receiver-type', RU),
    ],
  }),
);
const open0 = (n: number, by: string, reason: NonNullable<Resolution['reason']>) =>
  r(`d${String(n)}`, by, { status: 'unresolved', confidence: 0, reason });
const D_BATCH = batchOf(
  'd.py',
  [
    open0(0, 'null', 'no-resolver'),
    open0(1, 'chain(a>null)', 'no-resolver'),
    open0(2, 'python-path', 'no-definition'),
    open0(3, 'null', 'cancelled'),
    r('d4', 'r9', { status: 'dynamic', confidence: 0, reason: 'no-resolver' }),
    open0(5, 'null', 'no-resolver'),
    r('d6', 'r9', { status: 'external', confidence: 1, reason: 'builtin' }),
    open0(7, 'null', 'no-resolver'),
    open0(8, 'null', 'no-resolver'),
    open0(9, 'null', 'no-resolver'),
    r('d10', 'r9', { status: 'unresolved', confidence: 0 }),
    open0(11, 'chain(a>null)', 'no-resolver'),
  ],
  false,
);

describe('applyResolutions: controller decision 122', () => {
  it('a declined site of any kind keeps its own declined reason over a rank-0 no-resolver from any link; nothing else changes', () => {
    const { edges, report } = applyResolutions(D_SET, [D_BATCH]);
    expect(edges).toEqual([]);
    expect(report).toStrictEqual({
      siteCount: { ...ZERO_KINDS, call: 2, receiver: 8, 'receiver-type': 2 },
      statusCount: {
        ...EMPTY_KINDS,
        call: { unresolved: 2 },
        receiver: { unresolved: 6, dynamic: 1, external: 1 },
        'receiver-type': { unresolved: 2 },
      },
      reasonCount: {
        'receiver-unknown': 4,
        'no-definition': 1,
        cancelled: 1,
        'no-resolver': 3,
        builtin: 1,
        'unsupported-kind': 1,
      },
      byResolver: { null: 6, 'chain(a>null)': 2, 'python-path': 1, r9: 3 },
      unresolvedRate: { call: 1, receiver: 6 / 8, 'receiver-type': 1 },
      degradedBatches: 0,
      backendRestarts: 0,
      edgeCount: 0,
      droppedNoSymbol: 1,
    });
  });

  it('through chain(null): every declined site counts under its declined reason, the others no-resolver', async () => {
    const chain = new ChainResolver([new NullResolver()]);
    await chain.open({ rootPath: '/ws', definitions: createDefinitionLookup(D_SET) });
    const sites = D_SET.files.get(D_PY)?.refSites ?? [];
    const { report } = applyResolutions(D_SET, [await chain.resolve(D_PY, sites)]);
    expect([report.reasonCount, report.byResolver]).toStrictEqual([
      { 'receiver-unknown': 9, 'unsupported-kind': 1, 'no-resolver': 2 },
      { null: 12 },
    ]);
  });
});

// ── Controller decision 193 (C-RESOLVE amendment, BMO-156): a target-less definition maps to an fqn
// only through the exact symbolAt, at a definition's name token (a MODULE at 0:0). Off every point,
// the answer writes no edge and is droppedNoSymbol with its own status (INV-26), never unresolved. ──

const X_PY = wsPath('x.py');
const xCall = (n: number): RefSite => ({
  id: `file:x.py:CALL:$root:${String(n)}`,
  nodeId: `file:x.py:CALL:$root:${String(n)}`,
  filePath: X_PY,
  kind: 'call',
  scope: '$root',
  position: { row: n, column: 0 },
  nameParts: ['f'],
});
const X_SET = seal(a, extracted(X_PY, { refSites: [0, 1, 2, 3, 4, 5, 6].map(xCall) }));
const X_BATCH = batchOf(
  'x.py',
  [
    r(xCall(0).id, 'p', { status: 'resolved', definition: at(0, 4), confidence: 1 }), // f's token
    r(xCall(1).id, 'p', { status: 'resolved', definition: at(0, 0), confidence: 1 }), // the MODULE
    r(xCall(2).id, 'p', { status: 'resolved', definition: at(1, 2), confidence: 1 }), // f's body
    r(xCall(3).id, 'p', { status: 'resolved', definition: at(0, 5), confidence: 1 }), // f's token end
    r(xCall(4).id, 'p', { status: 'ambiguous', definition: at(2, 0), confidence: 0.5 }), // f's body
    r(xCall(5).id, 'p', { status: 'ambiguous', definition: at(0, 4), confidence: 0.5 }), // f's token
    r(xCall(6).id, 'p', { status: 'resolved', definition: at(0, 1), confidence: 1 }), // `def` keyword
  ],
  false,
);
const xEdge = (n: number, to: string, status: string, confidence: number): EdgeElement => ({
  type: 'CALLS',
  from: { by: 'id', label: 'CALL', key: xCall(n).id },
  to: { by: 'fqn', label: 'SYMBOL', key: to },
  properties: { status, confidence, resolvedBy: 'p' },
});

describe('applyResolutions: a target-less definition maps only at a name token (decision 193)', () => {
  it("writes an edge for a definition at a name token or the MODULE's 0:0, and none inside a definition", () => {
    expect(applyResolutions(X_SET, [X_BATCH]).edges).toStrictEqual([
      xEdge(0, F, 'resolved', 1),
      xEdge(1, '`a.py`/', 'resolved', 1),
      xEdge(5, F, 'ambiguous', 0.5),
    ]);
  });

  it('INV-26: each definition off every point is droppedNoSymbol, keeps its status, never unresolved', () => {
    const { report } = applyResolutions(X_SET, [X_BATCH]);
    expect([
      report.edgeCount,
      report.droppedNoSymbol,
      report.statusCount.call,
      report.unresolvedRate.call,
      report.reasonCount,
    ]).toStrictEqual([3, 4, { resolved: 5, ambiguous: 2 }, 0, {}]);
  });

  it('an off-point definition writes no edge and carries its status on its CALL (the carrier)', () => {
    const { nodeProperties } = applyResolutions(X_SET, [X_BATCH]);
    expect([2, 3, 4, 6].map((n) => nodeProperties.get(xCall(n).id)?.['resolution_status'])).toEqual(
      ['resolved', 'resolved', 'ambiguous', 'resolved'],
    );
    expect([0, 1, 5].map((n) => nodeProperties.has(xCall(n).id))).toEqual([false, false, false]);
  });
});

// ── Bases (controller decision 126): a base answer resolved or external writes INHERITS_FROM ──

// k.py, 0-based rows; base.py: 0 class Shape:
//  0 from base import Shape
//  1 class Square(Shape): pass                  Square#base0 Shape (13)
//  2 class Tile(Square, Mixin, Shape, Shape):    Tile#base0..3 at 11, 19, 26, 33
//  3 class Odd(object, Ghost, Amb): pass        Odd#base0..2 at 10, 18, 25
//  4 def f(): Square()                          CALL:f:0 at 9
const K_PY = wsPath('k.py');
const BASE_PY = wsPath('base.py');
const SHAPE = '`base.py`/Shape#';
const SQUARE = '`k.py`/Square#';
const OBJECT = 'site:python-stdlib`object().';
const cid = (rest: string) => `file:k.py:${rest}`;
const baseSite = (cls: string, k: number, row: number, column: number, name: string): RefSite => ({
  id: `${cid(`TYPE_DECL:${cls}`)}#base${String(k)}`,
  nodeId: cid(`TYPE_DECL:${cls}`),
  filePath: K_PY,
  kind: 'base',
  scope: '$root',
  position: { row, column },
  nameParts: [name],
});
const K_BASES = seal(
  extracted(K_PY, {
    nodes: [
      node('MODULE', cid('MODULE:$root'), K_PY, [0, 0, 5, 0], { name: 'k' }),
      // Each TYPE_DECL with its name token, as the extractor records it since decision 193.
      node(
        'TYPE_DECL',
        cid('TYPE_DECL:Square'),
        K_PY,
        [1, 0, 1, 25],
        { name: 'Square' },
        [1, 6, 1, 12],
      ),
      node(
        'TYPE_DECL',
        cid('TYPE_DECL:Tile'),
        K_PY,
        [2, 0, 2, 40],
        { name: 'Tile' },
        [2, 6, 2, 10],
      ),
      node('TYPE_DECL', cid('TYPE_DECL:Odd'), K_PY, [3, 0, 3, 35], { name: 'Odd' }, [3, 6, 3, 9]),
      node('METHOD', cid('METHOD:f'), K_PY, [4, 0, 4, 17], { name: 'f' }, [4, 4, 4, 5]),
      node('CALL', cid('CALL:f:0'), K_PY, [4, 9, 4, 17], { callee_name: 'Square' }),
    ],
    symbols: ['`k.py`/', SQUARE, '`k.py`/Tile#', '`k.py`/Odd#', '`k.py`/f().'],
    builtins: [OBJECT],
    // r2 (review 1): the definers, so Amb's ambiguous definition names Square# (symbolAt, at its name
    // token 1:6 since decision 193) and is dropped for its status, never for a missing fqn.
    edges: [
      defines('MODULE', cid('MODULE:$root'), '`k.py`/'),
      defines('TYPE_DECL', cid('TYPE_DECL:Square'), SQUARE),
      defines('TYPE_DECL', cid('TYPE_DECL:Tile'), '`k.py`/Tile#'),
      defines('TYPE_DECL', cid('TYPE_DECL:Odd'), '`k.py`/Odd#'),
      defines('METHOD', cid('METHOD:f'), '`k.py`/f().'),
    ],
    refSites: [
      baseSite('Square', 0, 1, 13, 'Shape'),
      baseSite('Tile', 0, 2, 11, 'Square'),
      baseSite('Tile', 1, 2, 19, 'Mixin'),
      baseSite('Tile', 2, 2, 26, 'Shape'),
      baseSite('Tile', 3, 2, 33, 'Shape'),
      baseSite('Odd', 0, 3, 10, 'object'),
      baseSite('Odd', 1, 3, 18, 'Ghost'),
      baseSite('Odd', 2, 3, 25, 'Amb'),
      {
        id: cid('CALL:f:0'),
        nodeId: cid('CALL:f:0'),
        filePath: K_PY,
        kind: 'call',
        scope: cid('METHOD:f'),
        position: { row: 4, column: 9 },
        nameParts: ['Square'],
      },
    ],
  }),
  extracted(BASE_PY, {
    nodes: [
      node('MODULE', 'file:base.py:MODULE:$root', BASE_PY, [0, 0, 2, 0], { name: 'base' }),
      node(
        'TYPE_DECL',
        'file:base.py:TYPE_DECL:Shape',
        BASE_PY,
        [0, 0, 1, 8],
        { name: 'Shape' },
        [0, 6, 0, 11],
      ),
    ],
    symbols: ['`base.py`/', SHAPE],
    edges: [defines('TYPE_DECL', 'file:base.py:TYPE_DECL:Shape', SHAPE)],
  }),
);
const onC = (kind: RefSite['kind'], row: number, column: number, answer: FixtureAnswer) => ({
  kind,
  from: K_PY,
  row,
  column,
  answer,
});
const BASE_ANSWERS = new FixtureResolver([
  onC('base', 1, 13, {
    status: 'resolved',
    target: { fqn: SHAPE, filePath: BASE_PY },
    confidence: 0.8,
  }),
  onC('base', 2, 11, {
    status: 'resolved',
    target: { fqn: SQUARE, filePath: K_PY },
    confidence: 0.9,
  }),
  onC('base', 2, 19, { status: 'unresolved', reason: 'no-definition', confidence: 0 }),
  // by its definition alone: the TYPE_DECL Shape's name token in base.py (symbolAt, exact, decision 193)
  onC('base', 2, 26, {
    status: 'resolved',
    definition: { filePath: BASE_PY, position: { row: 0, column: 6 } },
    confidence: 1,
  }),
  onC('base', 2, 33, { status: 'resolved', target: { fqn: SHAPE }, confidence: 0.8 }),
  onC('base', 3, 10, {
    status: 'external',
    target: { fqn: OBJECT },
    confidence: 1,
    reason: 'builtin',
  }),
  onC('base', 3, 18, { status: 'resolved', target: { fqn: '`k.py`/Ghost#' }, confidence: 0.9 }),
  onC('base', 3, 25, {
    status: 'ambiguous',
    definition: { filePath: K_PY, position: { row: 1, column: 6 } },
    confidence: 0.5,
  }),
  onC('call', 4, 9, {
    status: 'resolved',
    target: { fqn: SQUARE, filePath: K_PY },
    confidence: 0.9,
  }),
]);

async function appliedBases() {
  await BASE_ANSWERS.open({ rootPath: '/ws', definitions: createDefinitionLookup(K_BASES) });
  const batch = await BASE_ANSWERS.resolve(K_PY, K_BASES.files.get(K_PY)?.refSites ?? []);
  return applyResolutions(K_BASES, [batch]);
}

const inherits = (cls: string, to: string): EdgeElement => ({
  type: 'INHERITS_FROM',
  from: { by: 'id', label: 'TYPE_DECL', key: cid(`TYPE_DECL:${cls}`) },
  to: { by: 'fqn', label: 'SYMBOL', key: to },
  properties: { relation: 'extends' },
});
const edgeKey = (e: EdgeElement) => `${e.type} ${e.from.key} ${e.to.key}`;
const byKey = (x: EdgeElement, y: EdgeElement): number => (edgeKey(x) < edgeKey(y) ? -1 : 1);

describe('applyResolutions: bases write INHERITS_FROM (decision 126)', () => {
  it('a resolved or external base: INHERITS_FROM {relation: extends}, TYPE_DECL -> SYMBOL, one per pair', async () => {
    const { edges } = await appliedBases();
    expect(edges.filter((e) => e.type === 'INHERITS_FROM').toSorted(byKey)).toStrictEqual(
      [
        inherits('Square', SHAPE),
        inherits('Tile', SQUARE),
        inherits('Tile', SHAPE),
        inherits('Odd', OBJECT),
      ].toSorted(byKey),
    );
  });

  it("r2 (review 1): Amb's ambiguous definition names an existing symbol, so only its status drops it", () => {
    const definitions = createDefinitionLookup(K_BASES);
    const fqn = definitions.symbolAt(K_PY, 1, 6);
    expect([fqn, fqn !== undefined && definitions.hasSymbol(fqn)]).toEqual([SQUARE, true]);
  });

  it('a base never yields CALLS or IMPORTS, and a call beside it keeps its own CALLS', async () => {
    const { edges } = await appliedBases();
    expect(edges.filter((e) => e.type !== 'INHERITS_FROM').map(edgeKey)).toEqual([
      `CALLS ${cid('CALL:f:0')} ${SQUARE}`,
    ]);
  });

  it('every INHERITS_FROM passes the model schema (TYPE_DECL -> SYMBOL, relation alone)', async () => {
    const rows = (await appliedBases()).edges.map((e) => ({
      type: e.type,
      fromLabel: e.from.label,
      toLabel: e.to.label,
      properties: { ...e.properties },
    }));
    expect(rows.filter((row) => row.type === 'INHERITS_FROM')).toHaveLength(4);
    expect(validateRowDelta({ nodes: [], edges: rows })).toEqual({ ok: true, problems: [] });
  });

  it('report: base is its own kind and denominator (INV-21); ambiguous and absent fqns are droppedNoSymbol (INV-26)', async () => {
    const { report } = await appliedBases();
    expect(report).toStrictEqual({
      siteCount: { ...ZERO_KINDS, call: 1, base: 8 },
      statusCount: {
        ...EMPTY_KINDS,
        call: { resolved: 1 },
        base: { resolved: 5, unresolved: 1, external: 1, ambiguous: 1 },
      },
      reasonCount: { 'no-definition': 1, builtin: 1 },
      byResolver: { fixture: 9 },
      unresolvedRate: { call: 0, base: 0.125 },
      degradedBatches: 0,
      backendRestarts: 0,
      edgeCount: 5,
      droppedNoSymbol: 2,
    });
  });
});

// ── The resolution carrier (controller decisions 148, 155): the answers that write no edge become
// node properties. Expected values from apply.ts's doc: an IMPORT's names in source order (its
// sites' positions; the sealed set sorts sites by id, so `#10` and `#11` come before `#2` there),
// '' for a name that wrote an edge; a CALL's own call site, only when no CALLS edge leaves it. ──

const E_PY = wsPath('e.py');
const E_F = '`e.py`/f().';
const E_GHOST = '`e.py`/ghost().';
const eImport = (n: number) => `file:e.py:IMPORT:$root:${String(n)}`;
const eCall = (n: number) => `file:e.py:CALL:$root:${String(n)}`;
const eName = (n: number, k: number, column: number): RefSite => ({
  id: `${eImport(n)}#${String(k)}`,
  nodeId: eImport(n),
  filePath: E_PY,
  kind: 'import',
  scope: '$root',
  position: { row: n, column },
  nameParts: [`f${String(k)}`],
  importBinding: {
    module: 'm',
    relativeDepth: 0,
    imported: `f${String(k)}`,
    local: `f${String(k)}`,
  },
});
const eCallSite = (n: number, declined?: 'unsupported-kind'): RefSite => ({
  id: eCall(n),
  nodeId: eCall(n),
  filePath: E_PY,
  kind: 'call',
  scope: '$root',
  position: { row: 20 + n, column: 0 },
  nameParts: ['f'],
  ...(declined === undefined ? {} : { declined }),
});
const eReceiver = (n: number): RefSite => ({
  ...eCallSite(n),
  id: `${eCall(n)}#recv`,
  kind: 'receiver',
  nameParts: ['g'],
});
const TWELVE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const e = extracted(E_PY, {
  symbols: ['`e.py`/', E_F],
  edges: [
    {
      type: 'CALLS',
      from: { by: 'id', label: 'CALL', key: eCall(1) },
      to: { by: 'fqn', label: 'SYMBOL', key: E_F },
      properties: { status: 'resolved' },
    },
  ],
  refSites: [
    ...TWELVE.map((k) => eName(0, k, 30 + 3 * k)),
    eName(1, 0, 10),
    eName(1, 1, 14),
    eName(2, 0, 10),
    eName(3, 0, 10),
    // A wrapped `from m import (f0, f1,\n f2)`: f2's row is later, its column smaller.
    eName(4, 0, 30),
    eName(4, 1, 40),
    { ...eName(4, 2, 4), position: { row: 5, column: 4 } },
    eCallSite(0),
    eCallSite(1),
    eCallSite(2),
    eReceiver(2),
    eCallSite(3),
    eCallSite(4),
    eCallSite(5, 'unsupported-kind'),
    eReceiver(6),
    {
      id: 'file:e.py:TYPE_DECL:K#base0',
      nodeId: 'file:e.py:TYPE_DECL:K',
      filePath: E_PY,
      kind: 'base',
      scope: '$root',
      position: { row: 40, column: 8 },
      nameParts: ['Nope'],
    },
  ],
});
const gImport = 'file:g.py:IMPORT:$root:0';
const g = extracted(wsPath('g.py'), {
  refSites: [{ ...eName(0, 0, 5), id: `${gImport}#0`, nodeId: gImport, filePath: wsPath('g.py') }],
});
const CARRIER_SET = seal(e, g, extracted(wsPath('m.py'), {}), extracted(wsPath('pkg/sub.py'), {}));

const toF = { status: 'resolved', target: { fqn: E_F }, confidence: 0.6 } as const;
const unresolvedWith = (reason: NonNullable<Resolution['reason']>, module?: string) => ({
  status: 'unresolved' as const,
  reason,
  confidence: 0,
  ...(module === undefined ? {} : { module: wsPath(module) }),
});
const CARRIER_BATCH = batchOf(
  'e.py',
  [
    ...TWELVE.filter((k) => k !== 11).map((k) =>
      r(
        `${eImport(0)}#${String(k)}`,
        'p',
        k === 1
          ? unresolvedWith('name-not-exported', 'm.py')
          : k === 10
            ? unresolvedWith('module-binding', 'pkg/sub.py')
            : toF,
      ),
    ),
    r(`${eImport(1)}#0`, 'p', toF),
    r(`${eImport(1)}#1`, 'p', toF),
    r(`${eImport(2)}#0`, 'p', { status: 'resolved', target: { fqn: E_GHOST }, confidence: 0.6 }),
    r(`${eImport(3)}#0`, 'p', unresolvedWith('module-binding', 'nowhere.py')),
    r(`${eImport(4)}#0`, 'p', toF),
    r(`${eImport(4)}#1`, 'p', toF),
    r(`${eImport(4)}#2`, 'p', unresolvedWith('module-not-found')),
    r(eCall(0), 'p', unresolvedWith('no-definition')),
    r(eCall(1), 'p', unresolvedWith('no-definition')),
    r(eCall(2), 'p', { ...toF, confidence: 0.9 }),
    r(`${eCall(2)}#recv`, 'p', unresolvedWith('receiver-unknown')),
    r(eCall(3), 'p', { status: 'external', target: { fqn: E_GHOST }, confidence: 1 }),
    r(`${eCall(6)}#recv`, 'p', unresolvedWith('receiver-unknown')),
    r('file:e.py:TYPE_DECL:K#base0', 'p', unresolvedWith('no-definition')),
  ],
  false,
);
const blanks = (n: number) => Array.from({ length: n }, () => '');

describe('applyResolutions: the resolution carrier (decisions 148, 155)', () => {
  it('an IMPORT: one entry per name in source order, blank where the name wrote an edge', () => {
    const { nodeProperties } = applyResolutions(CARRIER_SET, [CARRIER_BATCH]);
    expect(nodeProperties.get(eImport(0))).toStrictEqual({
      resolution_status: ['', 'unresolved', ...blanks(8), 'unresolved', 'unresolved'],
      resolution_reason: ['', 'name-not-exported', ...blanks(8), 'module-binding', 'no-resolver'],
      target_module: ['', 'm.py', ...blanks(8), 'pkg/sub.py', ''],
      // Sprint 89c (decision 273): the SYMBOL each name's IMPORTS edge goes to, '' for none.
      target_symbol: [E_F, '', ...Array.from({ length: 8 }, () => E_F), '', ''],
    });
  });

  // Sprint 89c reworks this test (decisions 270 Q4, 272, 273): every IMPORT with a site in a file
  // with a batch now carries target_symbol, even when every name wrote an edge (eImport(1)), and a
  // base site's TYPE_DECL carries the four base lists (K). Receivers, edge-writing CALLs and a file
  // with no batch (g.py) still carry nothing.
  it('every carrier: an IMPORT always has target_symbol, a base its TYPE_DECL lists; nothing for a receiver or a file with no batch', () => {
    const { nodeProperties } = applyResolutions(CARRIER_SET, [CARRIER_BATCH]);
    expect(new Map(nodeProperties)).toStrictEqual(
      new Map<string, unknown>([
        [eImport(0), nodeProperties.get(eImport(0))],
        // Every name wrote an edge: no status lists, but the SYMBOL of each name's edge.
        [eImport(1), { target_symbol: [E_F, E_F] }],
        // A rank-2 answer whose fqn the set lacks writes no edge: its status, and no reason.
        [
          eImport(2),
          {
            resolution_status: ['resolved'],
            resolution_reason: [''],
            target_module: [''],
            target_symbol: [''],
          },
        ],
        // A module the set does not hold is never a target_module.
        [
          eImport(3),
          {
            resolution_status: ['unresolved'],
            resolution_reason: ['module-binding'],
            target_module: [''],
            target_symbol: [''],
          },
        ],
        // Source order is row, then column.
        [
          eImport(4),
          {
            resolution_status: ['', '', 'unresolved'],
            resolution_reason: ['', '', 'module-not-found'],
            target_module: ['', '', ''],
            target_symbol: [E_F, E_F, ''],
          },
        ],
        [
          'file:e.py:TYPE_DECL:K',
          {
            base_resolution_status: ['unresolved'],
            base_resolution_reason: ['no-definition'],
            base_target_symbol: [''],
            base_target_module: [''],
          },
        ],
        [eCall(0), { resolution_status: 'unresolved', resolution_reason: 'no-definition' }],
        [eCall(3), { resolution_status: 'external' }],
        [eCall(4), { resolution_status: 'unresolved', resolution_reason: 'no-resolver' }],
        [eCall(5), { resolution_status: 'unresolved', resolution_reason: 'unsupported-kind' }],
      ]),
    );
    expect(nodeProperties.size).toBe(10);
  });

  it('the edges and the report are what they were without the carrier', () => {
    const { edges, report } = applyResolutions(CARRIER_SET, [CARRIER_BATCH]);
    expect(edges.map((x) => `${x.type} ${x.from.key}`)).toStrictEqual([
      `CALLS ${eCall(2)}`,
      `IMPORTS ${eImport(0)}`,
      `IMPORTS ${eImport(1)}`,
      `IMPORTS ${eImport(4)}`,
    ]);
    expect([report.edgeCount, report.droppedNoSymbol, report.siteCount.import]).toEqual([4, 2, 19]);
  });

  // Sprint 89c rework (decision 273): eImport(1), all of whose names wrote edges, now carries
  // target_symbol alone (asserted above); the CALLs still carry nothing.
  it('a CALL whose answer wrote no edge but which keeps an extracted CALLS edge carries nothing', () => {
    const { nodeProperties } = applyResolutions(CARRIER_SET, [CARRIER_BATCH]);
    expect([eCall(1), eCall(2), eCall(6)].map((id) => nodeProperties.has(id))).toEqual([
      false,
      false,
      false,
    ]);
    expect(nodeProperties.get(eImport(1))).toStrictEqual({ target_symbol: [E_F, E_F] });
  });
});

// Round two (review 1-3): an edge-writing name whose answer has a reason and a module, of every
// edge-writing status; a dropped CALL answer of every rank-2 status; two batches for one file, the
// later counting for the carrier as for everything else (apply.ts: "the later batch's answer counts").
const F_PY = wsPath('f.py');
const F_F = '`f.py`/f().';
const F_PRINT = 'site:python-stdlib`print().';
const fImport = (n: number) => `file:f.py:IMPORT:$root:${String(n)}`;
const fCall = (n: number) => `file:f.py:CALL:$root:${String(n)}`;
const fName = (n: number, k: number): RefSite => ({
  ...eName(n, k, 10 + 5 * k),
  id: `${fImport(n)}#${String(k)}`,
  nodeId: fImport(n),
  filePath: F_PY,
});
const fCallSite = (n: number): RefSite => ({
  ...eCallSite(n),
  id: fCall(n),
  nodeId: fCall(n),
  filePath: F_PY,
});
const f = extracted(F_PY, {
  symbols: ['`f.py`/', F_F],
  builtins: [F_PRINT],
  refSites: [
    fName(0, 0),
    fName(0, 1),
    fName(0, 2),
    fName(1, 0),
    fCallSite(0),
    fCallSite(1),
    fCallSite(2),
    fCallSite(3),
    fCallSite(4),
  ],
});
const F_SET = seal(f, extracted(wsPath('m.py'), {}), extracted(wsPath('pkg/sub.py'), {}));
const withModule = { module: wsPath('m.py') };
const F_EARLIER = batchOf(
  'f.py',
  [
    r(`${fImport(0)}#0`, 'p', {
      status: 'external',
      target: { fqn: F_PRINT },
      reason: 'builtin',
      confidence: 1,
      ...withModule,
    }),
    r(`${fImport(0)}#1`, 'p', {
      status: 'ambiguous',
      target: { fqn: F_F },
      reason: 'self',
      confidence: 0.5,
      ...withModule,
    }),
    r(`${fImport(0)}#2`, 'p', unresolvedWith('name-not-exported', 'm.py')),
    r(`${fImport(1)}#0`, 'p', unresolvedWith('module-binding', 'm.py')),
    r(fCall(0), 'p', { status: 'resolved', target: { fqn: E_GHOST }, confidence: 0.9 }),
    r(fCall(1), 'p', { status: 'ambiguous', target: { fqn: E_GHOST }, confidence: 0.5 }),
    r(fCall(2), 'p', {
      status: 'external',
      target: { fqn: E_GHOST },
      reason: 'builtin',
      confidence: 1,
    }),
    r(fCall(3), 'p', { status: 'resolved', target: { fqn: F_F }, confidence: 0.9 }),
    r(fCall(4), 'p', unresolvedWith('no-definition')),
  ],
  false,
);
const F_LATER = batchOf(
  'f.py',
  [
    r(`${fImport(1)}#0`, 'p', unresolvedWith('name-not-exported', 'pkg/sub.py')),
    r(fCall(3), 'p', unresolvedWith('receiver-unknown')),
    r(fCall(4), 'p', { status: 'resolved', target: { fqn: F_F }, confidence: 0.9 }),
  ],
  false,
);

describe('applyResolutions: the resolution carrier, round two (review 1-3)', () => {
  it('a name that writes an edge is blank whatever its answer says: external or ambiguous, a reason, a module', () => {
    const { nodeProperties } = applyResolutions(F_SET, [F_EARLIER]);
    expect(nodeProperties.get(fImport(0))).toStrictEqual({
      resolution_status: ['', '', 'unresolved'],
      resolution_reason: ['', '', 'name-not-exported'],
      target_module: ['', '', 'm.py'],
      // Sprint 89c (decision 273): an external and an ambiguous name both wrote IMPORTS.
      target_symbol: [F_PRINT, F_F, ''],
    });
  });

  it('a dropped CALL answer carries its status, whichever rank-2 status, and its reason when it has one', () => {
    const { nodeProperties } = applyResolutions(F_SET, [F_EARLIER]);
    expect([0, 1, 2].map((n) => nodeProperties.get(fCall(n)))).toStrictEqual([
      { resolution_status: 'resolved' },
      { resolution_status: 'ambiguous' },
      { resolution_status: 'external', resolution_reason: 'builtin' },
    ]);
  });

  it('with two batches for the file, the later answer is the carrier', () => {
    const { nodeProperties, edges } = applyResolutions(F_SET, [F_EARLIER, F_LATER]);
    expect(nodeProperties.get(fImport(1))).toStrictEqual({
      resolution_status: ['unresolved'],
      resolution_reason: ['name-not-exported'],
      target_module: ['pkg/sub.py'],
      target_symbol: [''],
    });
    expect(nodeProperties.get(fCall(3))).toStrictEqual({
      resolution_status: 'unresolved',
      resolution_reason: 'receiver-unknown',
    });
    expect(nodeProperties.has(fCall(4))).toBe(false);
    expect(edges.filter((x) => x.type === 'CALLS').map((x) => x.from.key)).toEqual([fCall(4)]);
  });
});

// ── L3c (controller decision 270; C-RESOLVE INV-28, C-EXTRACT I26): the extractor's carrier on an
// IMPORT (bound_names, bound_imports: entry k for site #k) and the three arrays applyResolutions
// writes for it have one length and one site order, entry k for site #k. The extractor's sites
// strictly increase in position with k (I26), so the arrays' source order is that order. Twelve
// sites over two rows, handed to the set out of order: #10 and #11 sort before #2 as text, and the
// second row's columns are smaller than the first's, so only (row, column) order matches k. ──

const N_PY = wsPath('n.py');
const N_IMPORT = 'file:n.py:IMPORT:$root:0';
const N_F = '`n.py`/f().';
const N_LOCALS = ['q0', 'b1', 'z2', 'k3', 'j4', 'h5', 'g6', 'e7', 'd8', 'p9', 'a10', 'c11'];
const N_IMPORTED = ['Q', 'B', '', 'K', 'J', 'H', 'G', 'E', 'D', 'P', 'A', 'C'];
const nSite = (k: number): RefSite => ({
  id: `${N_IMPORT}#${String(k)}`,
  nodeId: N_IMPORT,
  filePath: N_PY,
  kind: 'import',
  scope: '$root',
  position: k < 8 ? { row: 0, column: 20 + 6 * k } : { row: 1, column: 4 + 6 * (k - 8) },
  nameParts: [N_LOCALS[k] ?? ''],
  importBinding: {
    module: 'm',
    relativeDepth: 0,
    ...(N_IMPORTED[k] === '' ? {} : { imported: N_IMPORTED[k] }),
    local: N_LOCALS[k] ?? '',
  },
});
const n = extracted(N_PY, {
  nodes: [
    node('IMPORT', N_IMPORT, N_PY, [0, 0, 1, 30], {
      source_text: 'm',
      imported_names: N_IMPORTED.filter((name) => name !== ''),
      bound_names: N_LOCALS,
      bound_imports: N_IMPORTED,
    }),
  ],
  symbols: ['`n.py`/', N_F],
  refSites: [11, 3, 0, 10, 7, 2, 9, 5, 1, 8, 6, 4].map(nSite),
});
const N_BATCH = batchOf(
  'n.py',
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k) =>
    r(
      `${N_IMPORT}#${String(k)}`,
      'p',
      k === 1
        ? unresolvedWith('name-not-exported')
        : k === 2
          ? unresolvedWith('module-binding')
          : k === 10
            ? unresolvedWith('module-not-found')
            : k === 11
              ? unresolvedWith('wildcard')
              : { status: 'resolved', target: { fqn: N_F }, confidence: 0.6 },
    ),
  ),
  false,
);

describe('applyResolutions: the carrier and the arrays share one site order (INV-28, decision 270)', () => {
  it('entry k of every array is site #k, the site whose name is bound_names[k]', () => {
    const { nodeProperties } = applyResolutions(seal(n), [N_BATCH]);
    const props = nodeProperties.get(N_IMPORT) ?? {};
    const status = props['resolution_status'];
    const reason = props['resolution_reason'];
    const module = props['target_module'];
    expect(
      [status, reason, module].map((list) => (Array.isArray(list) ? list.length : -1)),
    ).toEqual([N_LOCALS.length, N_LOCALS.length, N_LOCALS.length]);
    expect(
      N_LOCALS.map((name, k) => [
        name,
        Array.isArray(status) ? status[k] : undefined,
        Array.isArray(reason) ? reason[k] : undefined,
      ]),
    ).toStrictEqual([
      ['q0', '', ''],
      ['b1', 'unresolved', 'name-not-exported'],
      ['z2', 'unresolved', 'module-binding'],
      ['k3', '', ''],
      ['j4', '', ''],
      ['h5', '', ''],
      ['g6', '', ''],
      ['e7', '', ''],
      ['d8', '', ''],
      ['p9', '', ''],
      ['a10', 'unresolved', 'module-not-found'],
      ['c11', 'unresolved', 'wildcard'],
    ]);
  });

  it('the set holds the sites in id order, which is not k order: the test is not vacuous', () => {
    const order = seal(n).refSites.map((s) => s.id.slice(N_IMPORT.length));
    expect(order).toEqual([
      '#0',
      '#1',
      '#10',
      '#11',
      '#2',
      '#3',
      '#4',
      '#5',
      '#6',
      '#7',
      '#8',
      '#9',
    ]);
  });
});

// ── Sprint 89c (controller decisions 270 Q4, 272 and 273; C-RESOLVE INV-29): the base carrier and
// IMPORT.target_symbol. For every TYPE_DECL with a base site in a file with a batch, four lists, entry
// k for site #base<k> in position order (row, then column):
// - base_resolution_status: its status, for EVERY base (an edge-writing one included);
// - base_resolution_reason: its reason, '' when it has none;
// - base_target_symbol: the fqn of the INHERITS_FROM edge it wrote (an edge another site already
//   wrote counts), '' when it wrote none;
// - base_target_module: the indexed module its answer found when it wrote no edge, else ''.
// Every IMPORT with an import site in a file with a batch carries target_symbol, entry k for site #k:
// the fqn of the IMPORTS edge it wrote, '' when it wrote none, even when every name wrote an edge.
// Expected values from that rule and the fixtures' answers, by hand. ──

describe('applyResolutions: the base carrier (decisions 270 Q4, 272; INV-29)', () => {
  it('every base of every TYPE_DECL, edge-writing ones included, aligned with its sites', async () => {
    const { nodeProperties } = await appliedBases();
    expect(new Map(nodeProperties)).toStrictEqual(
      new Map<string, unknown>([
        [
          cid('TYPE_DECL:Square'),
          {
            base_resolution_status: ['resolved'],
            base_resolution_reason: [''],
            base_target_symbol: [SHAPE],
            base_target_module: [''],
          },
        ],
        // Mixin is unresolved; Shape twice: two sites, one edge, both name it.
        [
          cid('TYPE_DECL:Tile'),
          {
            base_resolution_status: ['resolved', 'unresolved', 'resolved', 'resolved'],
            base_resolution_reason: ['', 'no-definition', '', ''],
            base_target_symbol: [SQUARE, '', SHAPE, SHAPE],
            base_target_module: ['', '', '', ''],
          },
        ],
        // object is external with its reason; Ghost's fqn is no SYMBOL (dropped, still resolved);
        // Amb is ambiguous (no edge, decision 126) though its definition names Square.
        [
          cid('TYPE_DECL:Odd'),
          {
            base_resolution_status: ['external', 'resolved', 'ambiguous'],
            base_resolution_reason: ['builtin', '', ''],
            base_target_symbol: [OBJECT, '', ''],
            base_target_module: ['', '', ''],
          },
        ],
      ]),
    );
  });

  it('per TYPE_DECL, the non-empty base_target_symbol entries are exactly its INHERITS_FROM targets', async () => {
    const { nodeProperties, edges } = await appliedBases();
    for (const cls of ['Square', 'Tile', 'Odd']) {
      const listed = nodeProperties.get(cid(`TYPE_DECL:${cls}`))?.['base_target_symbol'];
      const targets = edges
        .filter(
          (edge) => edge.type === 'INHERITS_FROM' && edge.from.key === cid(`TYPE_DECL:${cls}`),
        )
        .map((edge) => edge.to.key);
      expect(
        Array.isArray(listed)
          ? [...new Set(listed.filter((x) => x !== '').map(String))].toSorted((x, y) =>
              x.localeCompare(y),
            )
          : listed,
      ).toStrictEqual(targets.toSorted((x, y) => x.localeCompare(y)));
    }
  });

  it('the edges and the report are what they were without the carrier', async () => {
    const { edges, report } = await appliedBases();
    expect(edges.map(edgeKey).toSorted()).toStrictEqual(
      [
        edgeKey(inherits('Square', SHAPE)),
        edgeKey(inherits('Tile', SQUARE)),
        edgeKey(inherits('Tile', SHAPE)),
        edgeKey(inherits('Odd', OBJECT)),
        `CALLS ${cid('CALL:f:0')} ${SQUARE}`,
      ].toSorted(),
    );
    expect([report.edgeCount, report.droppedNoSymbol, report.siteCount.base]).toEqual([5, 2, 8]);
  });
});

// Twelve bases of one class over two rows, handed to the set out of order (#base10 and #base11 sort
// before #base2 as text; the second row's columns are smaller than the first's), with every kind of
// answer: an edge, an edge another site already wrote, an indexed module with no edge, a module that
// is not indexed, an ambiguous answer naming a real SYMBOL, an fqn that is no SYMBOL, no answer.
//  0 class Q(QB0, U1, N2, A3, C4, O5, G6, X7,        row 0, column 8 + 5k
//  1     QB8, QB9, U10, QC11): pass                    row 1, column 4 + 5(k - 8)
const Q_PY = wsPath('q.py');
const QBASE_PY = wsPath('qbase.py');
const Q_ID = 'file:q.py:TYPE_DECL:Q';
const QB = '`qbase.py`/QB#';
const QC = '`qbase.py`/QC#';
const qSite = (k: number): RefSite => ({
  id: `${Q_ID}#base${String(k)}`,
  nodeId: Q_ID,
  filePath: Q_PY,
  kind: 'base',
  scope: '$root',
  position: k < 8 ? { row: 0, column: 8 + 5 * k } : { row: 1, column: 4 + 5 * (k - 8) },
  nameParts: [`B${String(k)}`],
});
const Q_SET = seal(
  extracted(Q_PY, {
    nodes: [node('TYPE_DECL', Q_ID, Q_PY, [0, 0, 1, 30], { name: 'Q' }, [0, 6, 0, 7])],
    symbols: ['`q.py`/', '`q.py`/Q#'],
    builtins: [OBJECT],
    refSites: [11, 3, 0, 10, 7, 2, 9, 5, 1, 8, 6, 4].map(qSite),
  }),
  extracted(QBASE_PY, { symbols: ['`qbase.py`/', QB, QC] }),
);
const qModule = { module: QBASE_PY };
const Q_BATCH = batchOf(
  'q.py',
  [
    r(`${Q_ID}#base0`, 'p', { status: 'resolved', target: { fqn: QB }, confidence: 0.9 }),
    r(`${Q_ID}#base1`, 'p', unresolvedWith('no-definition', 'qbase.py')),
    // #base2: no answer.
    r(`${Q_ID}#base3`, 'p', {
      status: 'ambiguous',
      target: { fqn: QB },
      confidence: 0.5,
      ...qModule,
    }),
    r(`${Q_ID}#base4`, 'p', {
      status: 'resolved',
      target: { fqn: QC },
      confidence: 0.9,
      ...qModule,
    }),
    r(`${Q_ID}#base5`, 'p', {
      status: 'external',
      target: { fqn: OBJECT },
      reason: 'builtin',
      confidence: 1,
    }),
    r(`${Q_ID}#base6`, 'p', {
      status: 'resolved',
      target: { fqn: '`qbase.py`/Gone#' },
      confidence: 0.9,
    }),
    r(`${Q_ID}#base7`, 'p', unresolvedWith('no-definition', 'nowhere.py')),
    r(`${Q_ID}#base8`, 'p', { status: 'resolved', target: { fqn: QB }, confidence: 0.9 }),
    r(`${Q_ID}#base9`, 'p', { status: 'resolved', target: { fqn: QB }, confidence: 0.9 }),
    r(`${Q_ID}#base10`, 'p', unresolvedWith('no-definition')),
    r(`${Q_ID}#base11`, 'p', { status: 'resolved', target: { fqn: QC }, confidence: 0.9 }),
  ],
  false,
);

describe('applyResolutions: twelve bases share one site order (INV-29, decision 272)', () => {
  it('entry k of every list is site #base<k>', () => {
    const { nodeProperties } = applyResolutions(Q_SET, [Q_BATCH]);
    expect(nodeProperties.get(Q_ID)).toStrictEqual({
      base_resolution_status: [
        'resolved',
        'unresolved',
        'unresolved',
        'ambiguous',
        'resolved',
        'external',
        'resolved',
        'unresolved',
        'resolved',
        'resolved',
        'unresolved',
        'resolved',
      ],
      base_resolution_reason: [
        '',
        'no-definition',
        'no-resolver',
        '',
        '',
        'builtin',
        '',
        'no-definition',
        '',
        '',
        'no-definition',
        '',
      ],
      base_target_symbol: [QB, '', '', '', QC, OBJECT, '', '', QB, QB, '', QC],
      base_target_module: ['', 'qbase.py', '', 'qbase.py', '', '', '', '', '', '', '', ''],
    });
    expect(nodeProperties.size).toBe(1);
  });

  it('three INHERITS_FROM edges for six edge-writing sites; two dropped', () => {
    const { edges, report } = applyResolutions(Q_SET, [Q_BATCH]);
    expect(edges.map((edge) => edge.to.key).toSorted()).toStrictEqual([OBJECT, QB, QC].toSorted());
    expect([report.siteCount.base, report.droppedNoSymbol]).toEqual([12, 2]);
  });

  // Round two (reviews A G1, B W1): the base lists are written only for a file with a batch.
  it('a TYPE_DECL with base sites in a file with no batch carries nothing', () => {
    expect(applyResolutions(Q_SET, []).nodeProperties.size).toBe(0);
    expect(applyResolutions(K_BASES, []).nodeProperties.size).toBe(0);
    const other = batchOf('qbase.py', [], false);
    expect(applyResolutions(Q_SET, [other]).nodeProperties.size).toBe(0);
  });

  it('the set holds the sites in id order, which is not k order: the test is not vacuous', () => {
    expect(Q_SET.refSites.map((s) => s.id.slice(Q_ID.length))).toEqual([
      '#base0',
      '#base1',
      '#base10',
      '#base11',
      '#base2',
      '#base3',
      '#base4',
      '#base5',
      '#base6',
      '#base7',
      '#base8',
      '#base9',
    ]);
  });
});

// IMPORT.target_symbol (decision 273): the twelve-name IMPORT of n.py (INV-28's fixture above), and an
// IMPORT whose three names all write edges, two of them to one SYMBOL (one IMPORTS edge for both).
const J_PY = wsPath('j.py');
const J_IMPORT = 'file:j.py:IMPORT:$root:0';
const J_A = '`jm.py`/a().';
const J_B = '`jm.py`/b().';
const jSite = (k: number, local: string): RefSite => ({
  id: `${J_IMPORT}#${String(k)}`,
  nodeId: J_IMPORT,
  filePath: J_PY,
  kind: 'import',
  scope: '$root',
  position: { row: 0, column: 15 + 8 * k },
  nameParts: [local],
  importBinding: { module: 'jm', relativeDepth: 0, imported: local, local },
});
const J_SET = seal(
  extracted(J_PY, {
    nodes: [
      node('IMPORT', J_IMPORT, J_PY, [0, 0, 0, 40], {
        source_text: 'jm',
        imported_names: ['a', 'b', 'a2'],
        bound_names: ['a', 'b', 'a2'],
        bound_imports: ['a', 'b', 'a2'],
      }),
    ],
    symbols: ['`j.py`/'],
    refSites: [jSite(2, 'a2'), jSite(0, 'a'), jSite(1, 'b')],
  }),
  // Round two (review A W1): jm.py's def a, so an answer naming it by definition alone finds J_A.
  extracted(wsPath('jm.py'), {
    nodes: [
      node('MODULE', 'file:jm.py:MODULE:$root', wsPath('jm.py'), [0, 0, 2, 0], { name: 'jm' }),
      node(
        'METHOD',
        'file:jm.py:METHOD:a',
        wsPath('jm.py'),
        [0, 0, 1, 8],
        { name: 'a' },
        [0, 4, 0, 5],
      ),
    ],
    symbols: ['`jm.py`/', J_A, J_B],
    edges: [
      defines('MODULE', 'file:jm.py:MODULE:$root', '`jm.py`/'),
      declares('MODULE', 'file:jm.py:MODULE:$root', 'METHOD', 'file:jm.py:METHOD:a'),
      defines('METHOD', 'file:jm.py:METHOD:a', J_A),
    ],
  }),
);
const J_BATCH = batchOf(
  'j.py',
  [
    r(`${J_IMPORT}#0`, 'p', { status: 'resolved', target: { fqn: J_A }, confidence: 1 }),
    r(`${J_IMPORT}#1`, 'p', { status: 'resolved', target: { fqn: J_B }, confidence: 1 }),
    // Round two (review A W1): an edge written through definition alone (symbolAt), no target.
    r(`${J_IMPORT}#2`, 'p', {
      status: 'resolved',
      definition: { filePath: wsPath('jm.py'), position: { row: 0, column: 4 } },
      confidence: 1,
    }),
  ],
  false,
);

describe('applyResolutions: IMPORT.target_symbol pairs each name with its edge (decision 273, INV-28)', () => {
  it('entry k is the SYMBOL of the IMPORTS edge site #k wrote, in position order, twelve names', () => {
    const { nodeProperties } = applyResolutions(seal(n), [N_BATCH]);
    expect(nodeProperties.get(N_IMPORT)?.['target_symbol']).toStrictEqual([
      N_F,
      '',
      '',
      N_F,
      N_F,
      N_F,
      N_F,
      N_F,
      N_F,
      N_F,
      '',
      '',
    ]);
  });

  it('every name wrote an edge: target_symbol alone, two names on one SYMBOL sharing its one edge, one of them by definition alone', () => {
    const { nodeProperties, edges } = applyResolutions(J_SET, [J_BATCH]);
    expect(nodeProperties.get(J_IMPORT)).toStrictEqual({ target_symbol: [J_A, J_B, J_A] });
    expect(edges.map((edge) => `${edge.type} ${edge.to.key}`)).toStrictEqual([
      `IMPORTS ${J_A}`,
      `IMPORTS ${J_B}`,
    ]);
  });

  it('an IMPORT in a file with no batch carries nothing; a site with no answer is blank', () => {
    const { nodeProperties } = applyResolutions(J_SET, [
      batchOf(
        'j.py',
        [r(`${J_IMPORT}#1`, 'p', { status: 'resolved', target: { fqn: J_B }, confidence: 1 })],
        false,
      ),
    ]);
    expect(nodeProperties.get(J_IMPORT)).toStrictEqual({
      resolution_status: ['unresolved', '', 'unresolved'],
      resolution_reason: ['no-resolver', '', 'no-resolver'],
      target_module: ['', '', ''],
      target_symbol: ['', J_B, ''],
    });
    expect(applyResolutions(J_SET, []).nodeProperties.size).toBe(0);
  });
});

/** An answer of python-path: `resolved` but for `over`. */
const said = (refId: string | undefined, over: Partial<Resolution>): Resolution => ({
  refId: refId ?? '',
  status: 'resolved',
  confidence: 0.8,
  resolvedBy: 'python-path',
  ...over,
});

// Loop 13 decisions 539, 596 and 597. main.py's uses: `f` twice on line 3 of main() and once at module
// level; a class; a name nothing defines. Expected edges from edges.ts's REFERENCES and apply.ts.
describe('applyResolutions: REFERENCES, a function read as a value', () => {
  const MAIN_ID = 'file:main.py:METHOD:main';
  const MODULE_ID = 'file:main.py:MODULE:$root';
  const LOST = '`util.py`/lost().';
  const use = (nodeId: string, row: number, column: number): RefSite => ({
    id: `${nodeId}#use${String(row)}:${String(column)}`,
    nodeId,
    filePath: MAIN,
    kind: 'reference',
    scope: nodeId === MODULE_ID ? '$root' : nodeId,
    position: { row, column },
    nameParts: ['helper'],
  });
  const uses = [
    use(MAIN_ID, 2, 4),
    use(MAIN_ID, 2, 9),
    use(MODULE_ID, 0, 9),
    use(MODULE_ID, 1, 9),
    use(MODULE_ID, 1, 20),
  ];
  const [first, second, third, fourth, fifth] = uses.map((site) => site.id);
  const { path: _path, ...parts } = main;
  const set = seal({ ...parts, path: MAIN, refSites: uses }, util);
  const run = (...resolutions: Resolution[]) =>
    applyResolutions(set, [
      {
        resolutions,
        diagnostics: { ...batchOf('b.py', [], false).diagnostics, filePath: MAIN },
      },
    ]);
  const edge = (label: string, key: string, line: number, column: number, over = {}) => ({
    type: 'REFERENCES',
    from: { by: 'id', label, key },
    to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
    properties: {
      line,
      column,
      status: 'resolved',
      confidence: 0.8,
      resolvedBy: 'python-path',
      ...over,
    },
  });
  const target = { fqn: HELPER, filePath: UTIL };

  it('one edge per use, from its METHOD or the MODULE, with its 1-based line and its column', () => {
    const { edges, report, nodeProperties } = run(
      said(first, { target }),
      said(second, { target }),
      said(third, { target, status: 'ambiguous', reason: 'module-binding', confidence: 0.5 }),
      // The column of the one before it, a line further down.
      said(fourth, { target }),
    );
    expect(edges).toStrictEqual([
      edge('METHOD', MAIN_ID, 3, 4),
      edge('METHOD', MAIN_ID, 3, 9),
      edge('MODULE', MODULE_ID, 1, 9, {
        status: 'ambiguous',
        reason: 'module-binding',
        confidence: 0.5,
      }),
      edge('MODULE', MODULE_ID, 2, 9),
    ]);
    // Written on the edge alone: a METHOD and a MODULE carry no resolution of their uses.
    expect([...nodeProperties]).toEqual([]);
    expect([report.siteCount.reference, report.edgeCount]).toEqual([5, 4]);
    expect(
      validateRowDelta({
        nodes: [],
        edges: edges.map(({ type, from, to, properties }) => ({
          type,
          fromLabel: from.label,
          toLabel: to.label,
          properties: { ...properties },
        })),
      }),
    ).toEqual({ ok: true, problems: [] });
  });

  it('ambiguous: one edge per candidate that has a SYMBOL, in fqn order', () => {
    const itself = { fqn: '`main.py`/main().', filePath: MAIN };
    const { edges } = run(
      said(first, {
        status: 'ambiguous',
        target,
        candidates: [target, { fqn: LOST, filePath: UTIL }, itself],
      }),
    );
    expect(edges.map(({ to }) => to.key)).toEqual([itself.fqn, HELPER]);
  });

  it('counts every use by status; one of no function, or of one outside or untold, has no edge and drops nothing', () => {
    const { edges, report } = run(
      said(first, {}),
      said(second, { status: 'external', reason: 'builtin', target }),
      said(third, { status: 'unresolved', reason: 'no-definition', confidence: 0 }),
      said(fourth, { status: 'dynamic', target }),
      // A function whose SYMBOL the set does not hold is a dropped edge, as a call's is.
      said(fifth, { target: { fqn: LOST, filePath: UTIL } }),
    );
    expect(edges).toEqual([]);
    expect(report.statusCount.reference).toEqual({
      resolved: 2,
      external: 1,
      unresolved: 1,
      dynamic: 1,
    });
    expect([report.droppedNoSymbol, report.unresolvedRate.reference]).toEqual([1, 0.2]);
  });
});

// 2026-12-22 (owner request): a name written as a type writes USES_TYPE, never CALLS or REFERENCES: from
// the METHOD, the TYPE_DECL its `fromLabel` names, or the MODULE, with its place as REFERENCES has it.
describe('applyResolutions: USES_TYPE, a class named as a type', () => {
  const MAIN_ID = 'file:main.py:METHOD:main';
  const CLASS_ID = 'file:main.py:TYPE_DECL:H';
  const MODULE_ID = 'file:main.py:MODULE:$root';
  const LOST = '`util.py`/Lost#';
  const typed = (nodeId: string, row: number, column: number, over = {}): RefSite => ({
    id: `${nodeId}#type${String(row)}:${String(column)}`,
    nodeId,
    filePath: MAIN,
    kind: 'type',
    scope: nodeId === MAIN_ID ? nodeId : '$root',
    position: { row, column },
    nameParts: ['helper'],
    ...over,
  });
  const sites = [
    typed(MAIN_ID, 2, 4),
    typed(CLASS_ID, 4, 9, { fromLabel: 'TYPE_DECL' }),
    typed(MODULE_ID, 6, 3, { fromLabel: 'MODULE' }),
    typed(MODULE_ID, 7, 3, { fromLabel: 'MODULE' }),
    typed(MODULE_ID, 8, 3, { fromLabel: 'MODULE' }),
  ];
  const [first, second, third, fourth, fifth] = sites.map((site) => site.id);
  const { path: _path, ...parts } = main;
  const set = seal({ ...parts, path: MAIN, refSites: sites }, util);
  const run = (...resolutions: Resolution[]) =>
    applyResolutions(set, [
      {
        resolutions,
        diagnostics: { ...batchOf('b.py', [], false).diagnostics, filePath: MAIN },
      },
    ]);
  const target = { fqn: HELPER, filePath: UTIL };
  const edge = (label: string, key: string, line: number, column: number, over = {}) => ({
    type: 'USES_TYPE',
    from: { by: 'id', label, key },
    to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
    properties: {
      line,
      column,
      status: 'resolved',
      confidence: 0.8,
      resolvedBy: 'python-path',
      ...over,
    },
  });

  it('one edge per place, from its METHOD, its class (fromLabel) or the MODULE; no CALLS, no REFERENCES', () => {
    const { edges, report, nodeProperties } = run(
      said(first, { target }),
      said(second, { target }),
      said(third, { target, status: 'ambiguous', reason: 'module-binding', confidence: 0.5 }),
    );
    expect(edges).toStrictEqual([
      // In source-id order, as every edge applyResolutions writes.
      edge('METHOD', MAIN_ID, 3, 4),
      edge('MODULE', MODULE_ID, 7, 3, {
        status: 'ambiguous',
        reason: 'module-binding',
        confidence: 0.5,
      }),
      edge('TYPE_DECL', CLASS_ID, 5, 9),
    ]);
    expect([...nodeProperties]).toEqual([]);
    expect([report.siteCount.type, report.siteCount.reference, report.edgeCount]).toEqual([
      5, 0, 3,
    ]);
    expect(
      validateRowDelta({
        nodes: [],
        edges: edges.map(({ type, from, to, properties }) => ({
          type,
          fromLabel: from.label,
          toLabel: to.label,
          properties: { ...properties },
        })),
      }),
    ).toEqual({ ok: true, problems: [] });
  });

  it('ambiguous: one edge per candidate that has a SYMBOL', () => {
    const itself = { fqn: '`main.py`/main().', filePath: MAIN };
    const { edges } = run(
      said(first, {
        status: 'ambiguous',
        target,
        candidates: [target, { fqn: LOST, filePath: UTIL }, itself],
      }),
    );
    expect(edges.map(({ type, to }) => [type, to.key])).toEqual([
      ['USES_TYPE', itself.fqn],
      ['USES_TYPE', HELPER],
    ]);
  });

  it('counted by status; outside, untold or with no SYMBOL: no edge', () => {
    const { edges, report } = run(
      said(first, {}),
      said(second, { status: 'external', reason: 'builtin', target }),
      said(third, { status: 'unresolved', reason: 'no-definition', confidence: 0 }),
      said(fourth, { status: 'dynamic', target }),
      said(fifth, { target: { fqn: LOST, filePath: UTIL } }),
    );
    expect(edges).toEqual([]);
    expect(report.statusCount.type).toEqual({
      resolved: 2,
      external: 1,
      unresolved: 1,
      dynamic: 1,
    });
    expect([report.droppedNoSymbol, report.unresolvedRate.type]).toEqual([1, 0.2]);
  });
});
