// importers (U10.1 part 2b, sprint 90h, C-MCP I-31; controller decisions 269, 273) over a fake
// source. Expected values are read off the hand-built payloads below by importers.ts's doc and the
// graph facts it cites: an IMPORTS edge goes from the IMPORT to a SYMBOL with only `status` (resolved,
// ambiguous or external), one per IMPORT and SYMBOL; the carrier (resolution_status,
// resolution_reason, target_module, entry k for site k, C-RESOLVE INV-28) answers a name that wrote no
// edge, its target_module the indexed module file found (`from m import missing` included); a
// re-export is a SYMBOL with one ALIAS_OF target. Never from running code.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { IMPORTERS_DEFAULT_LIMIT, importers } from './importers';

const ROOT = '/ws-importers-not-on-disk';
const LIB = 'src/lib.py';

const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

function status(state: GraphState, error: string | null = null): SourceStatus {
  return {
    state,
    root: ROOT,
    store: 'memory',
    engine: null,
    configFile: null,
    warnings: [],
    generation: 1,
    updatedAt: null,
    error,
  };
}

interface Probe {
  readonly source: GraphSource;
  readonly calls: { status: number; read: number };
}

function probe(
  read: () => Promise<GraphPayload | null>,
  states: () => SourceStatus = () => status('ready'),
): Probe {
  const calls = { status: 0, read: 0 };
  return {
    calls,
    source: {
      status: () => {
        calls.status += 1;
        return states();
      },
      read: () => {
        calls.read += 1;
        return read();
      },
      query: () => Promise.resolve(null),
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    },
  };
}

const fixed = (payload: GraphPayload): GraphSource => probe(() => Promise.resolve(payload)).source;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function resultOf(env: Envelope): Record<string, unknown> {
  return isRecord(env.result) ? env.result : {};
}

function rowsOf(env: Envelope): Record<string, unknown>[] {
  const rows = resultOf(env)['rows'];
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

/** Each row as `<import>/<via>/<k>`, to read an order at a glance. */
const keysOf = (env: Envelope): string[] =>
  rowsOf(env).map((r) => `${String(r['import'])}/${String(r['via'])}/${String(r['k'])}`);

/** The revision each file's nodes carry: its FILE's. */
const rev = (path: string): string => `R:${path}`;

function fileNode(path: string, data: Record<string, unknown> = {}): GraphNode {
  return {
    id: `file:${path}`,
    type: 'FILE',
    data: { path, language: 'python', status: 'ready', revision_id: rev(path), ...data },
  };
}

function imp(id: string, file: string, data: Record<string, unknown>): GraphNode {
  return { id, type: 'IMPORT', data: { file, revision_id: rev(file), status: 'ready', ...data } };
}

const importsEdge = (source: string, target: string, edgeStatus?: string): GraphEdge => ({
  source,
  target,
  type: 'IMPORTS',
  ...(edgeStatus === undefined ? {} : { data: { status: edgeStatus } }),
});

const symbol = (fqn: string): GraphNode => ({ id: `sym:${fqn}`, type: 'SYMBOL', data: { fqn } });
const defines = (source: string, fqn: string): GraphEdge => ({
  source,
  target: `sym:${fqn}`,
  type: 'DEFINES',
});
const aliasOf = (from: string, to: string): GraphEdge => ({
  source: `sym:${from}`,
  target: `sym:${to}`,
  type: 'ALIAS_OF',
});

function method(id: string, name: string, file: string, kind = 'function'): GraphNode {
  return {
    id,
    type: kind === 'class' ? 'TYPE_DECL' : 'METHOD',
    data: { name, kind, file, revision_id: rev(file), status: 'ready' },
  };
}

// src/lib.py declares f and C; src/other.py declares g. pkg.f re-exports lib.f; amb.f is an alias
// with two targets, which stands for neither (followAliases).
const DECLS: GraphNode[] = [
  fileNode(LIB),
  fileNode('src/other.py'),
  method('lib:f', 'f', LIB),
  method('lib:C', 'C', LIB, 'class'),
  method('other:g', 'g', 'src/other.py'),
  symbol('lib.f'),
  symbol('lib.C'),
  symbol('other.g'),
  symbol('pkg.f'),
  symbol('amb.f'),
  symbol('os'),
];

const DECL_EDGES: GraphEdge[] = [
  defines('lib:f', 'lib.f'),
  defines('lib:C', 'lib.C'),
  defines('other:g', 'other.g'),
  aliasOf('pkg.f', 'lib.f'),
  aliasOf('amb.f', 'lib.f'),
  aliasOf('amb.f', 'other.g'),
];

// Payload order is not the answer's order.
const IMPORTER_FILES = [
  'src/f.py',
  'src/c.py',
  'src/b.py',
  'src/a.py',
  'src/B.py',
  'src/d.py',
  'src/e.py',
];

const IMPORTS_NODES: GraphNode[] = [
  // f.py: an edge with no status, to lib.C: no importer (decision 269 counts a resolved edge) and
  // not ambiguous (round two, both reviewers).
  imp('f:1', 'src/f.py', {
    range: '1:0-1:17',
    source_text: 'from lib import C',
    bound_names: ['C'],
    bound_imports: ['C'],
  }),
  // c.py: a carrier answer the resolver found lib for, ambiguous (apart), and one resolved whose
  // symbol the graph lacks (INV-26: the carrier keeps its status), counted.
  imp('c:2', 'src/c.py', {
    range: '2:0-2:17',
    source_text: 'from lib import h',
    bound_names: ['h'],
    bound_imports: ['h'],
    resolution_status: ['resolved'],
    resolution_reason: [''],
    target_module: [LIB],
  }),
  imp('c:1', 'src/c.py', {
    range: '1:0-1:17',
    source_text: 'from lib import *',
    // A star binds `*` and imports `*` (04-schema bound_names, bound_imports).
    bound_names: ['*'],
    bound_imports: ['*'],
    resolution_status: ['ambiguous'],
    resolution_reason: ['wildcard'],
    target_module: [LIB],
  }),
  // b.py: through the re-export, stale by its own revision; then one name in the carrier (lib found,
  // the name not) and one by the edge.
  imp('b:1', 'src/b.py', {
    range: '1:0-1:17',
    source_text: 'from pkg import f',
    revision_id: 'OLD',
    bound_names: ['f'],
    bound_imports: ['f'],
  }),
  imp('b:2', 'src/b.py', {
    range: '2:0-2:26',
    source_text: 'from lib import missing, f',
    bound_names: ['missing', 'f'],
    bound_imports: ['missing', 'f'],
    resolution_status: ['unresolved', ''],
    resolution_reason: ['name-not-exported', ''],
    target_module: [LIB, ''],
  }),
  // a.py, given after its second import: two names by two edges, then a whole-module import.
  imp('a:2', 'src/a.py', {
    range: '2:0-2:10',
    source_text: 'import lib',
    bound_names: ['lib'],
    bound_imports: [''],
    resolution_status: ['unresolved'],
    resolution_reason: ['module-binding'],
    target_module: [LIB],
  }),
  imp('a:1', 'src/a.py', {
    range: '1:0-1:20',
    source_text: 'from lib import f, C',
    bound_names: ['f', 'C'],
    bound_imports: ['f', 'C'],
  }),
  // B.py ('B' before 'a' in code-unit order): an ambiguous edge, apart.
  imp('B:1', 'src/B.py', {
    range: '1:0-1:17',
    source_text: 'from lib import f',
    bound_names: ['f'],
    bound_imports: ['f'],
  }),
  // d.py: not importers of lib: an external edge, an edge to another file's declaration, an alias
  // with two targets, a carrier naming another module, a carrier naming no module.
  imp('d:1', 'src/d.py', {
    range: '1:0-1:9',
    bound_names: ['os'],
    bound_imports: [''],
  }),
  imp('d:2', 'src/d.py', {
    range: '2:0-2:19',
    bound_names: ['g'],
    bound_imports: ['g'],
  }),
  imp('d:3', 'src/d.py', {
    range: '3:0-3:19',
    bound_names: ['f'],
    bound_imports: ['f'],
  }),
  imp('d:4', 'src/d.py', {
    range: '4:0-4:19',
    bound_names: ['g', 'q'],
    bound_imports: ['g', 'q'],
    resolution_status: ['unresolved', 'unresolved'],
    resolution_reason: ['name-not-exported', 'module-not-found'],
    target_module: ['src/other.py', ''],
  }),
  // e.py: a carrier that breaks INV-28 (one list missing): damaged, read for nothing by position.
  imp('e:1', 'src/e.py', {
    range: '1:0-1:17',
    bound_names: ['f'],
    bound_imports: ['f'],
    resolution_status: ['unresolved'],
    target_module: [LIB],
  }),
  // An IMPORT with no string file is not read, though it names lib.
  {
    id: 'x:1',
    type: 'IMPORT',
    data: {
      bound_names: ['f'],
      bound_imports: ['f'],
      resolution_status: ['unresolved'],
      resolution_reason: [''],
      target_module: [LIB],
    },
  },
];

const IMPORTS_EDGES: GraphEdge[] = [
  importsEdge('f:1', 'sym:lib.C'),
  importsEdge('b:1', 'sym:pkg.f', 'resolved'),
  importsEdge('b:2', 'sym:lib.f', 'resolved'),
  // a:1's C edge first in payload order: its rows follow it.
  importsEdge('a:1', 'sym:lib.C', 'resolved'),
  importsEdge('a:1', 'sym:lib.f', 'resolved'),
  // A second edge to lib.f: one entry per IMPORT and SYMBOL, the first's.
  importsEdge('a:1', 'sym:lib.f', 'ambiguous'),
  // An IMPORTS edge to a declaration, not a SYMBOL: not read.
  importsEdge('a:1', 'lib:f', 'resolved'),
  importsEdge('B:1', 'sym:lib.f', 'ambiguous'),
  importsEdge('d:1', 'sym:os', 'external'),
  importsEdge('d:2', 'sym:other.g', 'resolved'),
  importsEdge('d:3', 'sym:amb.f', 'resolved'),
  // Another edge type into lib.f: not read.
  { source: 'd:2', target: 'sym:lib.f', type: 'CALLS' },
];

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [...IMPORTER_FILES.map((p) => fileNode(p)), ...DECLS, ...IMPORTS_NODES],
  edges: [...DECL_EDGES, ...IMPORTS_EDGES],
};

const D_F = { id: 'lib:f', name: 'f', kind: 'function', fqn: 'lib.f' };
const D_C = { id: 'lib:C', name: 'C', kind: 'class', fqn: 'lib.C' };

interface Of {
  readonly import: string;
  readonly file: string;
  readonly range: string | null;
  readonly source_text: string | null;
}

function edgeRow(of: Of, edgeStatus: string | null, declaration: unknown, stale = false) {
  return {
    ...of,
    via: 'edge',
    k: null,
    site: null,
    bound_name: null,
    whole_module: null,
    status: edgeStatus,
    reason: null,
    declaration,
    stale,
  };
}

function carrierRow(
  of: Of,
  k: number,
  name: string,
  whole: boolean,
  answer: { status: string; reason: string | null },
  stale = false,
) {
  return {
    ...of,
    via: 'carrier',
    k,
    site: `${of.import}#${String(k)}`,
    bound_name: name,
    whole_module: whole,
    status: answer.status,
    reason: answer.reason,
    declaration: null,
    stale,
  };
}

const OF = {
  B1: { import: 'B:1', file: 'src/B.py', range: '1:0-1:17', source_text: 'from lib import f' },
  a1: { import: 'a:1', file: 'src/a.py', range: '1:0-1:20', source_text: 'from lib import f, C' },
  a2: { import: 'a:2', file: 'src/a.py', range: '2:0-2:10', source_text: 'import lib' },
  b1: { import: 'b:1', file: 'src/b.py', range: '1:0-1:17', source_text: 'from pkg import f' },
  b2: {
    import: 'b:2',
    file: 'src/b.py',
    range: '2:0-2:26',
    source_text: 'from lib import missing, f',
  },
  c1: { import: 'c:1', file: 'src/c.py', range: '1:0-1:17', source_text: 'from lib import *' },
  c2: { import: 'c:2', file: 'src/c.py', range: '2:0-2:17', source_text: 'from lib import h' },
} as const;

const ROWS = [
  edgeRow(OF.a1, 'resolved', D_C),
  edgeRow(OF.a1, 'resolved', D_F),
  carrierRow(OF.a2, 0, 'lib', true, { status: 'unresolved', reason: 'module-binding' }),
  edgeRow(OF.b1, 'resolved', D_F, true),
  edgeRow(OF.b2, 'resolved', D_F),
  carrierRow(OF.b2, 0, 'missing', false, { status: 'unresolved', reason: 'name-not-exported' }),
  carrierRow(OF.c2, 0, 'h', false, { status: 'resolved', reason: null }),
];

const AMBIGUOUS = [
  edgeRow(OF.B1, 'ambiguous', D_F),
  carrierRow(OF.c1, 0, '*', false, { status: 'ambiguous', reason: 'wildcard' }),
];

const LIB_FILE = {
  language: 'python',
  status: 'ready',
  syntax_error: null,
  unextracted: null,
  version: null,
  loc: null,
  error_reason: null,
  stale_reason: null,
};

/** The keys of a value, in order; [] when it is not an object (L5f, R11's key order). */
const propertyKeys = (value: unknown): string[] =>
  typeof value === 'object' && value !== null ? Object.keys(value) : [];

describe('importers: the rows', () => {
  it('answers every importer of the file by edge and by carrier, ambiguous apart, damaged named', async () => {
    expect(await importers(fixed(PAYLOAD), { path: LIB })).toStrictEqual({
      status: 'ready',
      partial: true,
      // b:1 is stale by its own revision; e:1 is damaged and may hide an importer.
      stale_nodes: ['b:1', 'e:1'],
      truncated: false,
      cursor: null,
      result: {
        path: LIB,
        file: LIB_FILE,
        total: 7,
        offset: 0,
        rows: ROWS,
        ambiguous: AMBIGUOUS,
        damaged: ['e:1'],
      },
    });
  });

  it("reads a re-export's edge through ALIAS_OF to the declaration it stands for", async () => {
    const env = await importers(fixed(PAYLOAD), { path: LIB });
    expect(rowsOf(env).find((r) => r['import'] === 'b:1')).toMatchObject({
      via: 'edge',
      declaration: D_F,
    });
  });

  it('counts a carrier site whatever its status but ambiguous, whole_module from bound_imports', async () => {
    const env = await importers(fixed(PAYLOAD), { path: LIB });
    expect(
      rowsOf(env)
        .filter((r) => r['via'] === 'carrier')
        .map((r) => [r['site'], r['status'], r['whole_module']]),
    ).toStrictEqual([
      ['a:2#0', 'unresolved', true],
      ['b:2#0', 'unresolved', false],
      ['c:2#0', 'resolved', false],
    ]);
  });

  it("answers another file's importers from the same graph: other.py by the edge and the carrier", async () => {
    const env = await importers(fixed(PAYLOAD), { path: 'src/other.py' });
    expect(keysOf(env)).toStrictEqual(['d:2/edge/null', 'd:4/carrier/0']);
    expect(rowsOf(env)[0]).toMatchObject({
      declaration: { id: 'other:g', name: 'g', kind: 'function', fqn: 'other.g' },
    });
    expect(rowsOf(env)[1]).toMatchObject({
      site: 'd:4#0',
      bound_name: 'g',
      status: 'unresolved',
      reason: 'name-not-exported',
    });
    expect(resultOf(env)['ambiguous']).toStrictEqual([]);
    // e:1 is damaged whatever path is asked: it may hide an importer of any file.
    expect(resultOf(env)['damaged']).toStrictEqual(['e:1']);
  });

  it('gives no rows for a file nothing imports, and file null for a path the graph lacks', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [fileNode(LIB), fileNode('src/a.py'), method('lib:f', 'f', LIB), symbol('lib.f')],
      edges: [defines('lib:f', 'lib.f')],
    };
    expect(await importers(fixed(payload), { path: 'src/a.py' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        path: 'src/a.py',
        file: { ...LIB_FILE },
        total: 0,
        offset: 0,
        rows: [],
        ambiguous: [],
        damaged: [],
      },
    });
    const lacking = await importers(fixed(payload), { path: 'src/nowhere.py' });
    expect(resultOf(lacking)).toMatchObject({ file: null, total: 0, rows: [], ambiguous: [] });
  });

  it('accepts an absolute path inside the workspace as the same file', async () => {
    const env = await importers(fixed(PAYLOAD), { path: `${ROOT}/${LIB}` });
    expect(resultOf(env)['path']).toBe(LIB);
    expect(resultOf(env)['total']).toBe(7);
  });

  it('reads no IMPORTS edge of another IMPORT: the edges a carrier IMPORT holds are its own', async () => {
    // One IMPORT, two names: f by the edge to lib.f, g in the carrier naming lib. Two rows, the edge's
    // first, and the edge names no site (decision 273).
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        method('lib:f', 'f', LIB),
        symbol('lib.f'),
        imp('a:9', 'src/a.py', {
          range: '1:0-1:20',
          bound_names: ['g', 'f'],
          bound_imports: ['g', 'f'],
          resolution_status: ['unresolved', ''],
          resolution_reason: ['', ''],
          target_module: [LIB, ''],
        }),
      ],
      edges: [defines('lib:f', 'lib.f'), importsEdge('a:9', 'sym:lib.f', 'resolved')],
    };
    const env = await importers(fixed(payload), { path: LIB });
    const of = { import: 'a:9', file: 'src/a.py', range: '1:0-1:20', source_text: null };
    expect(rowsOf(env)).toStrictEqual([
      edgeRow(of, 'resolved', { ...D_F }),
      // A carrier reason of '' reads as null.
      carrierRow(of, 0, 'g', false, { status: 'unresolved', reason: null }),
    ]);
    expect(env.partial).toBe(false);
  });
});

// Order: the IMPORT's file in code-unit order, then its start line and column as numbers (line 10
// after line 9; column 10 after 9), an unparsable range last, then its id in code-unit order.
/** An IMPORT of `file` at `range`, binding f. */
const one = (id: string, file: string, range: unknown): GraphNode =>
  imp(id, file, { range, bound_names: ['f'], bound_imports: ['f'] });

describe('importers: the order', () => {
  it('orders by file, then range numerically with unparsable last, then id', async () => {
    const nodes = [
      one('p', 'src/z.py', '1:0-1:5'),
      one('o', 'src/a.py', null),
      one('n', 'src/a.py', '10:0-10:5'),
      one('m', 'src/a.py', '9:10-9:12'),
      one('l', 'src/a.py', '9:9-9:12'),
      one('k2', 'src/a.py', '2:0-2:5'),
      one('K2', 'src/a.py', '2:0-2:5'),
      one('j', 'src/A.py', '5:0-5:5'),
    ];
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        fileNode('src/A.py'),
        fileNode('src/z.py'),
        method('lib:f', 'f', LIB),
        symbol('lib.f'),
        ...nodes,
      ],
      edges: [
        defines('lib:f', 'lib.f'),
        ...nodes.map((n) => importsEdge(n.id, 'sym:lib.f', 'resolved')),
      ],
    };
    const env = await importers(fixed(payload), { path: LIB });
    expect(rowsOf(env).map((r) => r['import'])).toStrictEqual([
      'j',
      'K2',
      'k2',
      'l',
      'm',
      'n',
      'o',
      'p',
    ]);
  });

  it('orders ambiguous by the same rule, unpaged', async () => {
    const nodes = [
      one('q3', 'src/b.py', '1:0-1:5'),
      one('q2', 'src/a.py', '10:0-10:5'),
      one('q1', 'src/a.py', '9:0-9:5'),
    ];
    const payload: GraphPayload = {
      seq: -1,
      nodes: [fileNode(LIB), method('lib:f', 'f', LIB), symbol('lib.f'), ...nodes],
      edges: [
        defines('lib:f', 'lib.f'),
        ...nodes.map((n) => importsEdge(n.id, 'sym:lib.f', 'ambiguous')),
      ],
    };
    const env = await importers(fixed(payload), { path: LIB, limit: 1 });
    const listed = resultOf(env)['ambiguous'];
    expect(
      Array.isArray(listed) ? listed.map((r: unknown) => isRecord(r) && r['import']) : [],
    ).toStrictEqual(['q1', 'q2', 'q3']);
    expect(resultOf(env)['total']).toBe(0);
    expect(env.truncated).toBe(false);
  });
});

// C-MCP I-31: partial. A row's stale is its IMPORT's own rule or its FILE not ready; damaged IMPORTs
// are named; the graph's not-ready code FILEs give not_ready (I-27, decision 269).
describe('importers: partial and stale', () => {
  it.each(['stale', 'indexing', 'error'])(
    "names an importer's row stale when its FILE is %s, and carries not_ready",
    async (fileStatus) => {
      const nodes = PAYLOAD.nodes.map((n) =>
        n.id === 'file:src/a.py' ? fileNode('src/a.py', { status: fileStatus }) : n,
      );
      const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
      expect(
        rowsOf(env)
          .filter((r) => r['file'] === 'src/a.py')
          .map((r) => r['stale']),
      ).toStrictEqual([true, true, true]);
      expect(env.stale_nodes).toStrictEqual(['a:1', 'a:2', 'b:1', 'e:1']);
      expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
      expect(env.partial).toBe(true);
    },
  );

  it('names an importer stale when its FILE is gone: the rule Declaration.stale states', async () => {
    // Round two: c.py, since f:1 is no importer. c:1, ambiguous, is stale too, but never a stale node.
    const nodes = PAYLOAD.nodes.filter((n) => n.id !== 'file:src/c.py');
    const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
    expect(rowsOf(env).find((r) => r['import'] === 'c:2')).toMatchObject({ stale: true });
    const listed = resultOf(env)['ambiguous'];
    expect(Array.isArray(listed) ? listed[1] : undefined).toMatchObject({
      import: 'c:1',
      stale: true,
    });
    expect(env.stale_nodes).toStrictEqual(['b:1', 'c:2', 'e:1']);
  });

  it('marks an ambiguous entry stale by the same rule, but never names it in stale_nodes', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === 'B:1' ? imp('B:1', 'src/B.py', { ...n.data, status: 'indexing' }) : n,
    );
    const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
    const listed = resultOf(env)['ambiguous'];
    expect(Array.isArray(listed) ? listed[0] : undefined).toMatchObject({
      import: 'B:1',
      stale: true,
    });
    expect(env.stale_nodes).toStrictEqual(['b:1', 'e:1']);
  });

  it('carries not_ready when the file asked about is itself stale, and shows its stale_reason', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === `file:${LIB}`
        ? fileNode(LIB, { status: 'stale', stale_reason: 'file:src/other.py' })
        : n,
    );
    const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
    expect(resultOf(env)['file']).toStrictEqual({
      ...LIB_FILE,
      status: 'stale',
      stale_reason: 'file:src/other.py',
    });
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    // The rows are the importers', and none of their FILEs is the stale one.
    expect(env.stale_nodes).toStrictEqual(['b:1', 'e:1']);
    expect(resultOf(env)['total']).toBe(7);
  });

  it('prints the unextracted of the file asked about, and counts it not ready (loop 13 decision 630)', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === `file:${LIB}` ? fileNode(LIB, { unextracted: ['bases', 'imports'] }) : n,
    );
    const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
    expect(resultOf(env)['file']).toStrictEqual({ ...LIB_FILE, unextracted: ['bases', 'imports'] });
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  // L5f (owner decision 328: damage is never silent; controller decisions 328b, 328d; R9, R11).
  it('shows the syntax_error of the file asked about right after status, and counts it not ready', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === `file:${LIB}` ? fileNode(LIB, { syntax_error: '4:0 error' }) : n,
    );
    const env = await importers(fixed({ ...PAYLOAD, nodes }), { path: LIB });
    expect(resultOf(env)['file']).toStrictEqual({ ...LIB_FILE, syntax_error: '4:0 error' });
    expect(propertyKeys(resultOf(env)['file'])).toStrictEqual([
      'language',
      'status',
      'syntax_error',
      'unextracted',
      'version',
      'loc',
      'error_reason',
      'stale_reason',
    ]);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    // The rows are the importers', and none of their FILEs is the damaged one.
    expect(env.stale_nodes).toStrictEqual(['b:1', 'e:1']);
  });

  it('is whole with no stale importer, no damage and every code FILE ready', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        method('lib:f', 'f', LIB),
        symbol('lib.f'),
        imp('a:1', 'src/a.py', { range: '1:0-1:9', bound_names: ['f'], bound_imports: ['f'] }),
        // A FILE with no language and no status is no code FILE: not counted.
        { id: 'file:notes.txt', type: 'FILE', data: { path: 'notes.txt' } },
      ],
      edges: [defines('lib:f', 'lib.f'), importsEdge('a:1', 'sym:lib.f', 'resolved')],
    };
    const env = await importers(fixed(payload), { path: LIB });
    expect(env.partial).toBe(false);
    expect(env.stale_nodes).toStrictEqual([]);
    expect('not_ready' in env).toBe(false);
    expect(resultOf(env)['total']).toBe(1);
  });

  it.each([
    ['bound_names missing', { bound_names: undefined }],
    ['the bound lists of different lengths', { bound_names: ['f', 'g'], bound_imports: ['f'] }],
    [
      'a carrier list shorter than the sites',
      { resolution_status: [], resolution_reason: [], target_module: [] },
    ],
    [
      'a carrier entry not a string',
      { resolution_status: [1], resolution_reason: [''], target_module: [LIB] },
    ],
  ])('names an IMPORT damaged when %s, and gives it no carrier row', async (_what, data) => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', {
          range: '1:0-1:9',
          bound_names: ['f'],
          bound_imports: ['f'],
          resolution_status: ['unresolved'],
          resolution_reason: ['name-not-exported'],
          target_module: [LIB],
          ...data,
        }),
      ],
      edges: [],
    };
    const env = await importers(fixed(payload), { path: LIB });
    expect(resultOf(env)).toMatchObject({ total: 0, rows: [], ambiguous: [], damaged: ['a:1'] });
    expect(env.stale_nodes).toStrictEqual(['a:1']);
    expect(env.partial).toBe(true);
  });

  it('does not name an IMPORT with broken bound lists and no carrier damaged: no carrier to misread', async () => {
    // Its edge still makes it an importer: the edge belongs to the IMPORT, not a site.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        method('lib:f', 'f', LIB),
        symbol('lib.f'),
        imp('a:1', 'src/a.py', { range: '1:0-1:9', bound_names: 'f' }),
      ],
      edges: [defines('lib:f', 'lib.f'), importsEdge('a:1', 'sym:lib.f', 'resolved')],
    };
    const env = await importers(fixed(payload), { path: LIB });
    expect(keysOf(env)).toStrictEqual(['a:1/edge/null']);
    expect(resultOf(env)['damaged']).toStrictEqual([]);
    expect(env.partial).toBe(false);
  });
});

describe('importers: paging', () => {
  it('pages the rows with limit and the cursor; ambiguous and damaged whole on each page', async () => {
    const first = await importers(fixed(PAYLOAD), { path: LIB, limit: 3 });
    expect(keysOf(first)).toStrictEqual(['a:1/edge/null', 'a:1/edge/null', 'a:2/carrier/0']);
    expect(resultOf(first)).toMatchObject({
      total: 7,
      offset: 0,
      ambiguous: AMBIGUOUS,
      damaged: ['e:1'],
    });
    expect(first.truncated).toBe(true);
    // b:1 is not on this page; e:1 is damaged and named on every page.
    expect(first.stale_nodes).toStrictEqual(['e:1']);
    const second = await importers(fixed(PAYLOAD), {
      path: LIB,
      limit: 3,
      cursor: String(first.cursor),
    });
    expect(keysOf(second)).toStrictEqual(['b:1/edge/null', 'b:2/edge/null', 'b:2/carrier/0']);
    expect(resultOf(second)).toMatchObject({ offset: 3, ambiguous: AMBIGUOUS });
    expect(second.stale_nodes).toStrictEqual(['b:1', 'e:1']);
    const third = await importers(fixed(PAYLOAD), {
      path: LIB,
      limit: 3,
      cursor: String(second.cursor),
    });
    expect(keysOf(third)).toStrictEqual(['c:2/carrier/0']);
    expect(third.truncated).toBe(false);
    expect(third.cursor).toBeNull();
  });

  it('refuses a cursor given for another path as cursor-invalid', async () => {
    const first = await importers(fixed(PAYLOAD), { path: LIB, limit: 1 });
    const other = await importers(fixed(PAYLOAD), {
      path: 'src/other.py',
      limit: 1,
      cursor: String(first.cursor),
    });
    expect(other.error?.code).toBe('cursor-invalid');
    expect(other.result).toBeNull();
  });

  it(`pages ${String(IMPORTERS_DEFAULT_LIMIT)} rows by default`, async () => {
    expect(IMPORTERS_DEFAULT_LIMIT).toBe(100);
    const many = Array.from({ length: 101 }, (_, i) =>
      imp(`i${String(i).padStart(3, '0')}`, 'src/a.py', {
        range: `${String(i + 1)}:0-${String(i + 1)}:1`,
        bound_names: ['f'],
        bound_imports: ['f'],
      }),
    );
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(LIB),
        fileNode('src/a.py'),
        method('lib:f', 'f', LIB),
        symbol('lib.f'),
        ...many,
      ],
      edges: [
        defines('lib:f', 'lib.f'),
        ...many.map((n) => importsEdge(n.id, 'sym:lib.f', 'resolved')),
      ],
    };
    const env = await importers(fixed(payload), { path: LIB });
    expect(rowsOf(env)).toHaveLength(100);
    expect(resultOf(env)['total']).toBe(101);
    expect(env.truncated).toBe(true);
  });
});

describe('importers: failures and the state', () => {
  it('refuses a path outside the workspace as invalid-path, before any read', async () => {
    for (const path of ['../x.py', '/elsewhere/x.py', 'src/../../x.py', '.']) {
      const p = probe(
        () => Promise.resolve(PAYLOAD),
        () => status('indexing'),
      );
      // oxlint-disable-next-line no-await-in-loop -- one call per path
      const env = await importers(p.source, { path });
      expect(env).toStrictEqual({
        status: 'indexing',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: null,
        error: { code: 'invalid-path', message: `not a path inside the workspace: ${path}` },
      });
      expect(p.calls.read).toBe(0);
    }
  });

  it('is read-failed when the read rejects, under the state read before it', async () => {
    let state: GraphState = 'indexing';
    const p = probe(
      () => {
        state = 'ready';
        return Promise.reject(new Error('socket closed'));
      },
      () => status(state),
    );
    const env = await importers(p.source, { path: LIB });
    expect(env.status).toBe('indexing');
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    const odd = probe(() => Promise.reject(42));
    expect((await importers(odd.source, { path: LIB })).error).toStrictEqual({
      code: 'read-failed',
      message: '42',
    });
  });

  it('is graph-unavailable when no graph is open', async () => {
    const starting = probe(
      () => Promise.resolve(null),
      () => status('starting'),
    );
    expect(await importers(starting.source, { path: LIB })).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    const failed = probe(
      () => Promise.resolve(null),
      () => status('error', 'cannot connect'),
    );
    expect((await importers(failed.source, { path: LIB })).error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open: cannot connect',
    });
  });

  it('answers under the state read once, before the read', async () => {
    let state: GraphState = 'indexing';
    const p = probe(
      () => {
        state = 'ready';
        return Promise.resolve(PAYLOAD);
      },
      () => status(state),
    );
    const env = await importers(p.source, { path: LIB });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(p.calls.status).toBe(1);
    expect(p.calls.read).toBe(1);
  });
});

// Round two (sprint 90h, both RED reviewers; decision 269 as applied in the doc): the cases the first
// round left open. Each payload holds lib.py's f and C and their SYMBOLs, and pkg.f re-exporting lib.f.
const LIB_NODES: GraphNode[] = [
  fileNode(LIB),
  method('lib:f', 'f', LIB),
  method('lib:C', 'C', LIB, 'class'),
  symbol('lib.f'),
  symbol('lib.C'),
  symbol('pkg.f'),
];
const LIB_EDGES: GraphEdge[] = [
  defines('lib:f', 'lib.f'),
  defines('lib:C', 'lib.C'),
  aliasOf('pkg.f', 'lib.f'),
];
const over = (nodes: GraphNode[], edges: GraphEdge[] = []): GraphPayload => ({
  seq: -1,
  nodes: [...LIB_NODES, ...nodes],
  edges: [...LIB_EDGES, ...edges],
});

describe('importers: round two', () => {
  it('counts only a resolved edge: external and a non-string status are no importer, nor ambiguous', async () => {
    const payload = over(
      [
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', { range: '1:0-1:9', bound_names: ['f'], bound_imports: ['f'] }),
        imp('a:2', 'src/a.py', { range: '2:0-2:9', bound_names: ['C'], bound_imports: ['C'] }),
      ],
      [
        importsEdge('a:1', 'sym:lib.f', 'external'),
        { source: 'a:2', target: 'sym:lib.C', type: 'IMPORTS', data: { status: 3 } },
      ],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(resultOf(env)).toMatchObject({ total: 0, rows: [], ambiguous: [], damaged: [] });
    expect(env.partial).toBe(false);
  });

  it('gives one row per IMPORT and declaration: a second SYMBOL for the same declaration adds none', async () => {
    // from pkg import f, f as g: two edges, lib.f directly and pkg.f, which stands for lib.f.
    const payload = over(
      [
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', {
          range: '1:0-1:9',
          bound_names: ['f', 'g'],
          bound_imports: ['f', 'f'],
        }),
      ],
      [
        importsEdge('a:1', 'sym:pkg.f', 'resolved'),
        importsEdge('a:1', 'sym:lib.f', 'resolved'),
        importsEdge('a:1', 'sym:lib.C', 'resolved'),
      ],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(
      rowsOf(env).map((r) => isRecord(r['declaration']) && r['declaration']['id']),
    ).toStrictEqual(['lib:f', 'lib:C']);
    expect(resultOf(env)['total']).toBe(2);
  });

  it('takes the first edge to a declaration: an ambiguous one first lists it apart, and a later resolved one adds no row', async () => {
    const payload = over(
      [
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', {
          range: '1:0-1:9',
          bound_names: ['f', 'g'],
          bound_imports: ['f', 'g'],
        }),
      ],
      [importsEdge('a:1', 'sym:pkg.f', 'ambiguous'), importsEdge('a:1', 'sym:lib.f', 'resolved')],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(resultOf(env)['total']).toBe(0);
    expect(resultOf(env)['ambiguous']).toMatchObject([
      { import: 'a:1', via: 'edge', status: 'ambiguous' },
    ]);
  });

  it('lists every carrier site of one IMPORT that names the file, in k order', async () => {
    const payload = over([
      fileNode('src/a.py'),
      imp('a:1', 'src/a.py', {
        range: '1:0-1:30',
        bound_names: ['x', 'y', 'z'],
        bound_imports: ['x', 'y', 'z'],
        resolution_status: ['unresolved', 'unresolved', 'dynamic'],
        resolution_reason: ['name-not-exported', 'module-not-found', ''],
        target_module: [LIB, '', LIB],
      }),
    ]);
    const env = await importers(fixed(payload), { path: LIB });
    expect(
      rowsOf(env).map((r) => [r['site'], r['bound_name'], r['status'], r['reason']]),
    ).toStrictEqual([
      ['a:1#0', 'x', 'unresolved', 'name-not-exported'],
      ['a:1#2', 'z', 'dynamic', null],
    ]);
  });

  it("still reads a damaged IMPORT's edges, names it damaged, and lists it once in stale_nodes", async () => {
    // Stale by its own revision too: once in stale_nodes, never twice.
    const payload = over(
      [
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', {
          range: '1:0-1:9',
          revision_id: 'OLD',
          bound_names: ['f', 'm'],
          bound_imports: ['f', 'm'],
          resolution_status: ['', 'unresolved'],
          target_module: ['', LIB],
        }),
      ],
      [importsEdge('a:1', 'sym:lib.f', 'resolved')],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(keysOf(env)).toStrictEqual(['a:1/edge/null']);
    expect(rowsOf(env)[0]).toMatchObject({ stale: true, declaration: { id: 'lib:f' } });
    expect(resultOf(env)['damaged']).toStrictEqual(['a:1']);
    expect(env.stale_nodes).toStrictEqual(['a:1']);
  });

  it.each([
    [
      'resolution_status null',
      { resolution_status: null, resolution_reason: [''], target_module: [LIB] },
    ],
    ['target_module null alone', { target_module: null }],
  ])('reads a carrier key holding null as present and broken: %s', async (_what, carrier) => {
    const payload = over([
      fileNode('src/a.py'),
      imp('a:1', 'src/a.py', {
        range: '1:0-1:9',
        bound_names: ['m'],
        bound_imports: ['m'],
        ...carrier,
      }),
    ]);
    const env = await importers(fixed(payload), { path: LIB });
    expect(resultOf(env)).toMatchObject({ total: 0, damaged: ['a:1'] });
    expect(env.stale_nodes).toStrictEqual(['a:1']);
  });

  it('lists damaged IMPORTs in the answer order, not payload order', async () => {
    const broken = { bound_names: ['f'], bound_imports: ['f'], resolution_status: [] };
    const payload = over([
      fileNode('src/b.py'),
      fileNode('src/a.py'),
      imp('b:1', 'src/b.py', { range: '1:0-1:9', ...broken }),
      imp('a:2', 'src/a.py', { range: '10:0-10:9', ...broken }),
      imp('a:1', 'src/a.py', { range: '9:0-9:9', ...broken }),
    ]);
    const env = await importers(fixed(payload), { path: LIB });
    expect(resultOf(env)['damaged']).toStrictEqual(['a:1', 'a:2', 'b:1']);
    expect(env.stale_nodes).toStrictEqual(['a:1', 'a:2', 'b:1']);
  });

  it('is partial with not_ready alone: a not-ready code FILE elsewhere, every row fresh', async () => {
    const payload = over(
      [
        fileNode('src/a.py'),
        fileNode('src/raw.py', { status: undefined }),
        imp('a:1', 'src/a.py', { range: '1:0-1:9', bound_names: ['f'], bound_imports: ['f'] }),
      ],
      [importsEdge('a:1', 'sym:lib.f', 'resolved')],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    expect(env.partial).toBe(true);
    expect(resultOf(env)['total']).toBe(1);
  });

  it.each([
    ['its own status is not ready', { status: 'indexing' }, {}, true],
    ['its revision_id is not a string', { revision_id: 7 }, {}, true],
    ["its FILE's revision_id is null", {}, { revision_id: null }, true],
    ['both revisions are absent', { revision_id: undefined }, { revision_id: undefined }, true],
    ['its FILE is unparsed (a language, no status)', {}, { status: undefined }, true],
    ['its status is not a string', { status: 4 }, {}, false],
    // L5f (decision 328b; R9): a FILE holding a syntax_error is not ready whatever its status. The
    // second is a guard: a syntax_error that is not a string is none.
    ['its FILE is ready with a syntax_error (L5f)', {}, { syntax_error: '1:4 missing' }, true],
    ['its FILE has a syntax_error that is not a string (L5f)', {}, { syntax_error: 3 }, false],
    ['its FILE has an unextracted list (decision 630)', {}, { unextracted: ['calls'] }, true],
  ])('marks a counted row stale when %s', async (_what, own, file, stale) => {
    const payload = over(
      [
        fileNode('src/a.py', file),
        imp('a:1', 'src/a.py', {
          range: '1:0-1:9',
          bound_names: ['f'],
          bound_imports: ['f'],
          ...own,
        }),
      ],
      [importsEdge('a:1', 'sym:lib.f', 'resolved')],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(rowsOf(env)).toMatchObject([{ import: 'a:1', stale }]);
    expect(env.stale_nodes).toStrictEqual(stale ? ['a:1'] : []);
  });

  it('reads a range or source_text that is not a string as null', async () => {
    const payload = over(
      [
        fileNode('src/a.py'),
        imp('a:1', 'src/a.py', {
          range: 5,
          source_text: ['x'],
          bound_names: ['f'],
          bound_imports: ['f'],
        }),
      ],
      [importsEdge('a:1', 'sym:lib.f', 'resolved')],
    );
    const env = await importers(fixed(payload), { path: LIB });
    expect(rowsOf(env)[0]).toMatchObject({ range: null, source_text: null });
  });
});

// Sabotage (sprint 90h, imports.ts mutant #13, compareRanges shared): within one file and line, the
// column decides the order even against the id order.
describe('importers: sabotage follow-up', () => {
  it('orders two importers on one line by column, numerically, before id', async () => {
    const nodes = [one('a', 'src/a.py', '9:10-9:20'), one('b', 'src/a.py', '9:9-9:12')];
    const payload = over(
      [fileNode('src/a.py'), ...nodes],
      nodes.map((n) => importsEdge(n.id, 'sym:lib.f', 'resolved')),
    );
    expect(
      rowsOf(await importers(fixed(payload), { path: LIB })).map((r) => r['import']),
    ).toStrictEqual(['b', 'a']);
  });
});
