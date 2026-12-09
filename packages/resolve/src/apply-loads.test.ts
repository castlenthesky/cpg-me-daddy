// applyResolutions' LOADS edges (BMO-204, controller decisions 354 and 354a). Expected values are
// written from apply.ts's LOADS paragraph and the schema's LOADS row (IMPORT -> SYMBOL, no
// properties), never from running the code: an entry counts only for an IMPORT of the batch's own
// file, the later batch's entry for an IMPORT counts, a file yields an edge to its own module SYMBOL
// only when that SYMBOL exists (INV-13) and the file is not the importer, one edge per (IMPORT,
// SYMBOL), after every site's edge.
import type { EdgeElement, RefSite } from '@cpg/extract';
import { validateRowDelta } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { declares, defines, extracted, node, seal } from '../test/files';
import { applyResolutions } from './apply';
import type { ResolveBatch } from './contract';

const moduleFqn = (file: string) => `\`${file}\`/`;
const IMPORT = (file: string, n: number) => `file:${file}:IMPORT:$root:${String(n)}`;
const MODULE = (file: string) => `file:${file}:MODULE:$root`;
const CALL0 = 'file:app.py:CALL:$root:0';
const HELD_IMPORT = 'file:held.py:IMPORT:file:held.py:METHOD:f:0';

/** A module file whose MODULE DEFINES its own SYMBOL, holding IMPORTs `imports` (0..n-1). */
function moduleFile(file: string, imports = 0, extra: { call?: boolean; symbol?: boolean } = {}) {
  const ids = Array.from({ length: imports }, (_, n) => IMPORT(file, n));
  const withSymbol = extra.symbol ?? true;
  return extracted(file, {
    nodes: [
      node('MODULE', MODULE(file), wsPath(file), [0, 0, 9, 0], { name: file }),
      ...ids.map((id, n) =>
        node('IMPORT', id, wsPath(file), [n, 0, n, 20], { source_text: 'pkg', imported_names: [] }),
      ),
      ...(extra.call === true
        ? [node('CALL', CALL0, wsPath(file), [8, 0, 8, 5], { callee_name: 'f', args_count: 0 })]
        : []),
    ],
    symbols: withSymbol ? [moduleFqn(file)] : [],
    edges: [
      ...(withSymbol ? [defines('MODULE', MODULE(file), moduleFqn(file))] : []),
      ...ids.map((id) => declares('MODULE', MODULE(file), 'IMPORT', id)),
    ],
    refSites: file === 'app.py' ? [IMPORT_SITE] : [],
  });
}

/** app.py's IMPORT 0 is `from pkg import impl`; its one site answers the module pkg/impl.py. */
const IMPORT_SITE: RefSite = {
  id: `${IMPORT('app.py', 0)}#0`,
  nodeId: IMPORT('app.py', 0),
  filePath: wsPath('app.py'),
  kind: 'import',
  scope: '$root',
  position: { row: 0, column: 16 },
  nameParts: ['impl'],
  importBinding: { module: 'pkg', relativeDepth: 0, imported: 'impl', local: 'impl' },
};

const SET = seal(
  moduleFile('app.py', 2, { call: true }),
  moduleFile('other.py', 1),
  moduleFile('pkg/__init__.py'),
  moduleFile('pkg/impl.py'),
  // indexed, but its module SYMBOL is in no symbols channel
  moduleFile('pkg/bare.py', 0, { symbol: false }),
  // a held file: no IMPORT node (a function-level import is not declared by the MODULE), one site
  extracted('held.py', {
    refSites: [{ ...IMPORT_SITE, id: 'held#0', nodeId: HELD_IMPORT, filePath: wsPath('held.py') }],
  }),
);

function batch(
  file: string,
  loads: ResolveBatch['loads'],
  resolutions: ResolveBatch['resolutions'] = [],
): ResolveBatch {
  return {
    resolutions,
    diagnostics: {
      resolverId: 'test',
      filePath: wsPath(file),
      siteCount: resolutions.length,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    },
    ...(loads === undefined ? {} : { loads }),
  };
}

const ANSWER = {
  refId: IMPORT_SITE.id,
  resolvedBy: 'test',
  status: 'resolved',
  target: { fqn: moduleFqn('pkg/impl.py') },
  confidence: 0.9,
} as const;

const loadsEdge = (from: string, file: string): EdgeElement => ({
  type: 'LOADS',
  from: { by: 'id', label: 'IMPORT', key: from },
  to: { by: 'fqn', label: 'SYMBOL', key: moduleFqn(file) },
  properties: {},
});
const importsEdge: EdgeElement = {
  type: 'IMPORTS',
  from: { by: 'id', label: 'IMPORT', key: IMPORT('app.py', 0) },
  to: { by: 'fqn', label: 'SYMBOL', key: moduleFqn('pkg/impl.py') },
  properties: { status: 'resolved' },
};

/** Entry order is not node order: IMPORT 1 is first, and two keys name no IMPORT of app.py. */
const APP_LOADS = {
  [IMPORT('app.py', 1)]: ['ghost.py', 'pkg/bare.py', 'app.py', 'pkg/__init__.py'].map(wsPath),
  [CALL0]: [wsPath('pkg/impl.py')],
  [IMPORT('other.py', 0)]: [wsPath('pkg/impl.py')],
  [IMPORT('app.py', 0)]: ['pkg/__init__.py', 'pkg/impl.py', 'pkg/impl.py'].map(wsPath),
};

describe('applyResolutions: LOADS', () => {
  it('per IMPORT of the batch file, after the site edges, in file then node then entry order; INV-13, no self, one per (IMPORT, SYMBOL)', () => {
    const { edges } = applyResolutions(SET, [
      batch('other.py', { [IMPORT('other.py', 0)]: [wsPath('pkg/__init__.py')] }),
      batch('app.py', APP_LOADS, [ANSWER]),
    ]);
    expect(edges).toStrictEqual([
      importsEdge,
      loadsEdge(IMPORT('app.py', 0), 'pkg/__init__.py'),
      loadsEdge(IMPORT('app.py', 0), 'pkg/impl.py'),
      loadsEdge(IMPORT('app.py', 1), 'pkg/__init__.py'),
      loadsEdge(IMPORT('other.py', 0), 'pkg/__init__.py'),
    ]);
  });

  it("the later batch's entry for an IMPORT counts; a batch with no loads, or no entry for it, changes nothing", () => {
    const { edges } = applyResolutions(SET, [
      batch('app.py', {
        [IMPORT('app.py', 0)]: [wsPath('pkg/impl.py')],
        [IMPORT('app.py', 1)]: [wsPath('pkg/impl.py')],
      }),
      batch('app.py', { [IMPORT('app.py', 1)]: [wsPath('pkg/__init__.py')] }),
      batch('app.py', undefined),
    ]);
    expect(edges).toStrictEqual([
      loadsEdge(IMPORT('app.py', 0), 'pkg/impl.py'),
      loadsEdge(IMPORT('app.py', 1), 'pkg/__init__.py'),
    ]);
  });

  it("a key naming an import site's nodeId counts with no IMPORT node (a held file's function-level import)", () => {
    const { edges } = applyResolutions(SET, [
      batch('held.py', {
        [HELD_IMPORT]: [wsPath('pkg/impl.py')],
        'file:held.py:IMPORT:$root:9': [wsPath('pkg/__init__.py')],
      }),
    ]);
    expect(edges).toStrictEqual([loadsEdge(HELD_IMPORT, 'pkg/impl.py')]);
  });

  // Round two (review): only an `import` site's nodeId counts; a call site's names its CALL.
  it("a key naming a call site's nodeId is ignored", () => {
    const callSite: RefSite = {
      id: 'calls#0',
      nodeId: 'file:calls.py:CALL:$root:0',
      filePath: wsPath('calls.py'),
      kind: 'call',
      scope: '$root',
      position: { row: 1, column: 0 },
      nameParts: ['impl'],
    };
    const set = seal(moduleFile('pkg/impl.py'), extracted('calls.py', { refSites: [callSite] }));
    const { edges } = applyResolutions(set, [
      batch('calls.py', { [callSite.nodeId]: [wsPath('pkg/impl.py')] }),
    ]);
    expect(edges).toStrictEqual([]);
  });

  // Post-implementation (sabotage gap): the site must be one of the batch's own file.
  it("a key naming another file's import site is ignored", () => {
    const { edges } = applyResolutions(SET, [
      batch('app.py', { [HELD_IMPORT]: [wsPath('pkg/impl.py')] }),
    ]);
    expect(edges).toStrictEqual([]);
  });

  it('every LOADS edge passes the model schema (IMPORT -> SYMBOL, no properties)', () => {
    const { edges } = applyResolutions(SET, [batch('app.py', APP_LOADS)]);
    const rows = edges.map((e) => ({
      type: e.type,
      fromLabel: e.from.label,
      toLabel: e.to.label,
      properties: { ...e.properties },
    }));
    expect(rows.map((row) => row.type)).toEqual(['LOADS', 'LOADS', 'LOADS']);
    expect(validateRowDelta({ nodes: [], edges: rows })).toEqual({ ok: true, problems: [] });
  });

  it('edgeCount counts LOADS; site counts and the carrier are as with no loads', () => {
    const without = applyResolutions(SET, [batch('app.py', undefined, [ANSWER])]);
    const withLoads = applyResolutions(SET, [batch('app.py', APP_LOADS, [ANSWER])]);
    expect(withLoads.report).toEqual({ ...without.report, edgeCount: 4 });
    expect(withLoads.nodeProperties).toEqual(without.nodeProperties);
  });
});
