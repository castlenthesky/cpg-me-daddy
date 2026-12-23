// applyFile, sumTallies and reportOf (loop 13 decision 606). Expected values are worked out by hand from
// the doc comments of apply.ts for one hand-built file; where the contract is "the sum over the files",
// the other side is applyResolutions, whose own rules apply.test.ts pins. Nothing is captured from a run.

import type { EdgeElement, FileOwnedLabel, RefSite } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { defines, extracted, node, seal } from '../test/files';
import { applyFile, applyResolutions, reportOf, sumTallies, type ApplyTally } from './apply';
import type { DefinitionLookup, RefKind, Resolution, ResolveBatch } from './contract';
import { createDefinitionLookup } from './lookup';

const M = wsPath('m.py');
const O = wsPath('o.py');
const GONE = wsPath('gone.py');
const HELPER = '`o.py`/helper().';
const OTHER = '`o.py`/other().';
const BASE = '`o.py`/Base#';
const LOST = '`o.py`/lost().';

const K_ID = 'file:m.py:TYPE_DECL:K';
const MAIN_ID = 'file:m.py:METHOD:main';
const IMPORT_ID = 'file:m.py:IMPORT:$root:0';
const BARE_ID = 'file:m.py:IMPORT:$root:1';
const call = (n: number): string => `file:m.py:CALL:main:${String(n)}`;

const site = (id: string, kind: RefKind, nodeId: string, row: number, column: number): RefSite => ({
  id,
  nodeId,
  filePath: M,
  kind,
  scope: kind === 'import' || kind === 'base' ? '$root' : MAIN_ID,
  position: { row, column },
  nameParts: ['x'],
});

// The IMPORT's second name stands first in the text and last by id, so its carrier's order (by position)
// is not the order its sites are visited in (by id). `Z1` is first by code unit and last by locale.
const SITES: readonly RefSite[] = [
  site('v1', 'receiver', call(0), 5, 0),
  site('Z1', 'call', call(4), 10, 0),
  site('c4', 'call', call(3), 9, 0),
  site('c2', 'call', call(1), 7, 0),
  site('i0#1', 'import', IMPORT_ID, 0, 14),
  site('i0#2', 'import', IMPORT_ID, 0, 30),
  site('c1', 'call', call(0), 6, 0),
  site('i0#0', 'import', IMPORT_ID, 0, 22),
  site('r1', 'reference', MAIN_ID, 6, 9),
  site('b1', 'base', K_ID, 2, 8),
  site('c3', 'call', call(2), 8, 0),
];
const i11: EdgeElement = {
  type: 'CALLS',
  from: { by: 'id', label: 'CALL', key: call(3) },
  to: { by: 'fqn', label: 'SYMBOL', key: '`m.py`/main().' },
  properties: { status: 'resolved' },
};
const m = extracted(M, {
  nodes: [
    node('IMPORT', IMPORT_ID, M, [0, 0, 0, 36], {}),
    node('IMPORT', BARE_ID, M, [1, 0, 1, 8], {}),
  ],
  symbols: ['`m.py`/', '`m.py`/main().', '`m.py`/K#'],
  edges: [i11],
  refSites: SITES,
});
const o = extracted(O, {
  nodes: [node('TYPE_DECL', 'file:o.py:TYPE_DECL:Base', O, [3, 0, 4, 8], {}, [3, 6, 3, 10])],
  symbols: ['`o.py`/', HELPER, OTHER, BASE],
  edges: [defines('TYPE_DECL', 'file:o.py:TYPE_DECL:Base', BASE)],
});
const SET = seal(m, o);

const said = (refId: string, over: Partial<Resolution>): Resolution => ({
  refId,
  status: 'resolved',
  confidence: 0.8,
  resolvedBy: 'r9',
  ...over,
});
const batchOf = (
  filePath: WorkspacePath,
  resolutions: readonly Resolution[],
  loads?: ResolveBatch['loads'],
  degraded = false,
): ResolveBatch => ({
  resolutions,
  diagnostics: {
    resolverId: 'r9',
    filePath,
    siteCount: resolutions.length,
    backend: 'ready',
    degraded,
    elapsedMs: 0,
    timedOutSites: 0,
  },
  ...(loads === undefined ? {} : { loads }),
});
const toHelper = { target: { fqn: HELPER, filePath: O } };
const ANSWERS: readonly Resolution[] = [
  // No target: the symbol at the definition.
  said('b1', { definition: { filePath: O, position: { row: 3, column: 6 } }, resolvedBy: 'lsp' }),
  said('c1', toHelper),
  said('c2', {
    status: 'ambiguous',
    reason: 'module-binding',
    confidence: 0.5,
    target: { fqn: OTHER, filePath: O },
    candidates: [{ fqn: OTHER }, { fqn: LOST }, { fqn: HELPER }],
  }),
  said('c3', { target: { fqn: LOST, filePath: O } }),
  said('c4', { status: 'unresolved', reason: 'no-definition', confidence: 0 }),
  said('i0#0', toHelper),
  said('i0#1', toHelper),
  said('i0#2', { status: 'unresolved', reason: 'name-not-exported', confidence: 0, module: O }),
  said('r1', toHelper),
  said('v1', toHelper),
  said('Z1', { target: { fqn: OTHER, filePath: O } }),
];
const LOADS = { [IMPORT_ID]: [O, M, GONE], [BARE_ID]: [O], 'file:m.py:IMPORT:ghost': [O] };
const BATCH = batchOf(M, ANSWERS, LOADS);

const edge = (
  type: EdgeElement['type'],
  [label, key]: readonly [FileOwnedLabel, string],
  to: string,
  properties: EdgeElement['properties'],
): EdgeElement => ({
  type,
  from: { by: 'id', label, key },
  to: { by: 'fqn', label: 'SYMBOL', key: to },
  properties,
});
const SURE = { status: 'resolved', confidence: 0.8, resolvedBy: 'r9' };
const MAYBE = {
  status: 'ambiguous',
  reason: 'module-binding',
  confidence: 0.5,
  resolvedBy: 'r9',
};
/** By site id: Z1, b1, c1, c2 (two that exist, by fqn), c3 and c4 (none), i0#0 (i0#1 lands on it), r1. */
const SITE_EDGES = [
  edge('CALLS', ['CALL', call(4)], OTHER, SURE),
  edge('INHERITS_FROM', ['TYPE_DECL', K_ID], BASE, { relation: 'extends' }),
  edge('CALLS', ['CALL', call(0)], HELPER, SURE),
  edge('CALLS', ['CALL', call(1)], HELPER, MAYBE),
  edge('CALLS', ['CALL', call(1)], OTHER, MAYBE),
  edge('IMPORTS', ['IMPORT', IMPORT_ID], HELPER, { status: 'resolved' }),
  edge('REFERENCES', ['METHOD', MAIN_ID], HELPER, { line: 7, column: 9, ...SURE }),
];
/** Not the file itself, not a file the set does not hold, not a key that is no IMPORT of the file. */
const LOAD_EDGES = [
  edge('LOADS', ['IMPORT', IMPORT_ID], '`o.py`/', {}),
  edge('LOADS', ['IMPORT', BARE_ID], '`o.py`/', {}),
];
const TALLY: ApplyTally = {
  siteCount: {
    call: 5,
    import: 3,
    receiver: 1,
    'receiver-type': 0,
    base: 1,
    reference: 1,
    type: 0,
  },
  statusCount: {
    call: { resolved: 3, ambiguous: 1, unresolved: 1 },
    import: { resolved: 2, unresolved: 1 },
    receiver: { resolved: 1 },
    'receiver-type': {},
    base: { resolved: 1 },
    reference: { resolved: 1 },
    type: {},
  },
  reasonCount: { 'module-binding': 1, 'no-definition': 1, 'name-not-exported': 1 },
  byResolver: { lsp: 1, r9: 10 },
  // c3's lost symbol, and v1: a receiver has no edge.
  droppedNoSymbol: 2,
  edgesByType: { INHERITS_FROM: 1, CALLS: 4, IMPORTS: 1, REFERENCES: 1, LOADS: 2 },
};

/** `lookup`, throwing on every member but `allowed`. */
function only(lookup: DefinitionLookup, allowed: readonly string[]): DefinitionLookup {
  return new Proxy(lookup, {
    get(target, member) {
      if (!allowed.includes(String(member))) {
        throw new Error(`applyFile read ${String(member)}, which the pass does not record for it`);
      }
      return Reflect.get(target, member) as unknown;
    },
  });
}

describe("applyFile: one file's answers", () => {
  const lookup = createDefinitionLookup(SET);
  const applied = () => applyFile(m, [BATCH], lookup);

  it('its site edges in site id order whatever the order of refSites, then its LOADS edges apart', () => {
    const { siteEdges, loadEdges } = applied();
    expect(siteEdges).toStrictEqual(SITE_EDGES);
    expect(loadEdges).toStrictEqual(LOAD_EDGES);
  });

  it("LOADS from an import site's IMPORT the file does not hold as a node (a held file); none to a file with no module SYMBOL", () => {
    const blank = extracted('blank.py', {});
    const withBlank = createDefinitionLookup(seal(m, o, blank));
    expect([withBlank.isIndexed(blank.path), withBlank.hasSymbol('`blank.py`/')]).toEqual([
      true,
      false,
    ]);
    const batch = batchOf(M, ANSWERS, { ...LOADS, [IMPORT_ID]: [blank.path, O] });
    expect(applyFile({ ...m, nodes: [] }, [batch], withBlank).loadEdges).toStrictEqual(
      LOAD_EDGES.slice(0, 1),
    );
  });

  it("its nodes' carriers, an IMPORT's names in source order; none for a call that has an edge", () => {
    expect([...applied().nodeProperties]).toStrictEqual([
      [
        K_ID,
        {
          base_resolution_status: ['resolved'],
          base_resolution_reason: [''],
          base_target_symbol: [BASE],
          base_target_module: [''],
        },
      ],
      [call(2), { resolution_status: 'resolved' }],
      [
        IMPORT_ID,
        {
          target_symbol: [HELPER, HELPER, ''],
          resolution_status: ['', '', 'unresolved'],
          resolution_reason: ['', '', 'name-not-exported'],
          target_module: ['', '', 'o.py'],
        },
      ],
    ]);
  });

  it('its tally: every site by kind, status, reason and resolver; what it dropped; its edges by type', () => {
    expect(applied().tally).toEqual(TALLY);
  });

  it('changes neither the file nor the batch', () => {
    const file = { ...m, refSites: Object.freeze([...SITES]), edges: Object.freeze([i11]) };
    const batch = { ...BATCH, resolutions: Object.freeze([...ANSWERS]) };
    applyFile(file, Object.freeze([batch]), lookup);
    expect([file.refSites, batch.resolutions]).toEqual([SITES, ANSWERS]);
  });

  it('several batches: the later answer and the later loads entry count; an answer for no site of the file is ignored', () => {
    const later = batchOf(
      M,
      [
        said('c1', { status: 'unresolved', reason: 'no-definition', confidence: 0 }),
        said('zz', toHelper),
      ],
      { [IMPORT_ID]: [GONE] },
    );
    const { siteEdges, loadEdges, tally } = applyFile(m, [BATCH, later], lookup);
    expect(siteEdges).toStrictEqual(SITE_EDGES.filter((e) => e.from.key !== call(0)));
    expect(loadEdges).toStrictEqual(LOAD_EDGES.slice(1));
    expect(tally).toEqual({
      ...TALLY,
      statusCount: { ...TALLY.statusCount, call: { resolved: 2, ambiguous: 1, unresolved: 2 } },
      reasonCount: { 'module-binding': 1, 'no-definition': 2, 'name-not-exported': 1 },
      edgesByType: { INHERITS_FROM: 1, CALLS: 3, IMPORTS: 1, REFERENCES: 1, LOADS: 1 },
    });
  });

  it('a site no batch answers counts unresolved, for no resolver; a file with no answer at all has no edge', () => {
    const { siteEdges, loadEdges, nodeProperties, tally } = applyFile(m, [batchOf(M, [])], lookup);
    expect([siteEdges, loadEdges]).toEqual([[], []]);
    // Every node but the CALL extraction gave an edge.
    expect([...nodeProperties.keys()]).toEqual([
      call(4),
      K_ID,
      call(0),
      call(1),
      call(2),
      IMPORT_ID,
    ]);
    expect(tally).toEqual({
      siteCount: TALLY.siteCount,
      statusCount: {
        call: { unresolved: 5 },
        import: { unresolved: 3 },
        receiver: { unresolved: 1 },
        'receiver-type': {},
        base: { unresolved: 1 },
        reference: { unresolved: 1 },
        type: {},
      },
      reasonCount: { 'no-resolver': 11 },
      byResolver: {},
      droppedNoSymbol: 0,
      edgesByType: {},
    });
  });

  // Loop 13 decision 611: every input of an answer is a recorded read. Which (method, argument) pairs are
  // recorded is resolve-pass-tallies.test.ts's; no other member is read at all.
  it('reads nothing of the lookup but hasSymbol, symbolAt and isIndexed', () => {
    const strict = only(lookup, ['hasSymbol', 'symbolAt', 'isIndexed']);
    expect(applyFile(m, [BATCH], strict).siteEdges).toStrictEqual(SITE_EDGES);
  });
});

describe('applyResolutions is the sum of applyFile over the files in scope', () => {
  it("every file's site edges in set order, then every file's LOADS edges; the carriers; reportOf the summed tallies", () => {
    const N = wsPath('n.py');
    const N_IMPORT = 'file:n.py:IMPORT:$root:0';
    const N_CALL = 'file:n.py:CALL:$root:0';
    const n = extracted(N, {
      nodes: [node('IMPORT', N_IMPORT, N, [0, 0, 0, 8], {})],
      symbols: ['`n.py`/'],
      refSites: [{ ...site('a0', 'call', N_CALL, 1, 0), filePath: N }],
    });
    // Sites, but no batch: out of scope.
    const p = extracted('p.py', {
      refSites: [
        { ...site('p0', 'call', 'file:p.py:CALL:$root:0', 0, 0), filePath: wsPath('p.py') },
      ],
    });
    const set = seal(p, n, o, m);
    const lookup = createDefinitionLookup(set);
    const nBatch = batchOf(N, [said('a0', toHelper)], { [N_IMPORT]: [O] }, true);
    const parts = [applyFile(m, [BATCH], lookup), applyFile(n, [nBatch], lookup)];

    const { edges, nodeProperties, report } = applyResolutions(set, [nBatch, BATCH]);
    expect(edges).toStrictEqual([
      ...SITE_EDGES,
      edge('CALLS', ['CALL', N_CALL], HELPER, SURE),
      ...LOAD_EDGES,
      edge('LOADS', ['IMPORT', N_IMPORT], '`o.py`/', {}),
    ]);
    expect([
      ...parts.flatMap((part) => part.siteEdges),
      ...parts.flatMap((part) => part.loadEdges),
    ]).toStrictEqual(edges);
    expect(new Map(parts.flatMap((part) => [...part.nodeProperties]))).toStrictEqual(
      new Map(nodeProperties),
    );
    expect(reportOf(sumTallies(parts.map((part) => part.tally)), 1)).toStrictEqual(report);
    expect([report.siteCount.call, report.edgeCount, report.degradedBatches]).toEqual([6, 11, 1]);
  });
});

describe('sumTallies', () => {
  const NONE: ApplyTally = {
    siteCount: {
      call: 0,
      import: 0,
      receiver: 0,
      'receiver-type': 0,
      base: 0,
      reference: 0,
      type: 0,
    },
    statusCount: {
      call: {},
      import: {},
      receiver: {},
      'receiver-type': {},
      base: {},
      reference: {},
      type: {},
    },
    reasonCount: {},
    byResolver: {},
    droppedNoSymbol: 0,
    edgesByType: {},
  };
  const LITTLE: ApplyTally = {
    siteCount: { ...NONE.siteCount, call: 2, 'receiver-type': 1 },
    statusCount: {
      ...NONE.statusCount,
      call: { resolved: 1, external: 1 },
      'receiver-type': { dynamic: 1 },
    },
    reasonCount: { builtin: 1, 'module-binding': 4 },
    byResolver: { r9: 2, null: 1 },
    droppedNoSymbol: 5,
    edgesByType: { CALLS: 1, LOADS: 3 },
  };
  const deepFreeze = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    Object.freeze(value);
    for (const part of Object.values(value)) deepFreeze(part);
  };

  it('of none: every kind at zero, nothing seen', () => {
    expect(sumTallies([])).toEqual(NONE);
  });

  it('adds every count by its key, a key only one of them has included, and changes none of them', () => {
    const given = [TALLY, LITTLE, TALLY].map((t) => structuredClone(t));
    deepFreeze(given);
    expect(sumTallies(given)).toEqual({
      siteCount: {
        call: 12,
        import: 6,
        receiver: 2,
        'receiver-type': 1,
        base: 2,
        reference: 2,
        type: 0,
      },
      statusCount: {
        call: { resolved: 7, ambiguous: 2, unresolved: 2, external: 1 },
        import: { resolved: 4, unresolved: 2 },
        receiver: { resolved: 2 },
        'receiver-type': { dynamic: 1 },
        base: { resolved: 2 },
        reference: { resolved: 2 },
        type: {},
      },
      reasonCount: {
        'module-binding': 6,
        'no-definition': 2,
        'name-not-exported': 2,
        builtin: 1,
      },
      byResolver: { lsp: 2, r9: 22, null: 1 },
      droppedNoSymbol: 9,
      edgesByType: { INHERITS_FROM: 2, CALLS: 9, IMPORTS: 2, REFERENCES: 2, LOADS: 7 },
    });
  });

  it('a sum is its own object: adding to it later cannot reach the tally it came from', () => {
    const one = sumTallies([TALLY]);
    expect(one).toEqual(TALLY);
    expect(one.statusCount.call).not.toBe(TALLY.statusCount.call);
    expect([one === TALLY, one.siteCount === TALLY.siteCount]).toEqual([false, false]);
  });
});

describe('reportOf', () => {
  it('the counts as they are, a rate for each kind with sites, every edge, the degraded batches given, no restart', () => {
    const { siteCount, statusCount, reasonCount, byResolver, droppedNoSymbol } = TALLY;
    expect(reportOf(TALLY, 3)).toStrictEqual({
      siteCount,
      statusCount,
      reasonCount,
      byResolver,
      droppedNoSymbol,
      // 1 of 5 calls, 1 of 3 imports; no receiver-type site, so no rate for it.
      unresolvedRate: { call: 1 / 5, import: 1 / 3, receiver: 0, base: 0, reference: 0 },
      degradedBatches: 3,
      backendRestarts: 0,
      edgeCount: 9,
    });
  });
});
