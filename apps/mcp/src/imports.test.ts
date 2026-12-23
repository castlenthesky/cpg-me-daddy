// imports (U10.1 part 2b, sprint 90h, C-MCP I-30; controller decisions 269, 270, 273) over a fake
// source and a real temp workspace. Expected values are read off the hand-built payloads below by
// imports.ts's doc and the graph facts it cites: C-EXTRACT I26 (bound_names and bound_imports, entry k
// for site <IMPORT id>#k, '' imported for a whole-module binding), C-RESOLVE INV-28 and
// applyResolutions (the carrier: resolution_status, resolution_reason, target_module, '' for a site
// that wrote an edge, absent when every site did; one IMPORTS edge per IMPORT and SYMBOL, status
// only), 04-schema (resolution_status values, IMPORT flags). Never from running code.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { IMPORTS_DEFAULT_LIMIT, importRecordsOf, imports } from './imports';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const APP_PATH = 'src/app.py';
const APP =
  'import os\nfrom m import a, b\nfrom n import x, missing\nfrom k import only\nimport pkg.mod as pm\n';
const REV = sha(APP);
const TS_PATH = 'src/view.ts';
const VIEW = "import './side';\nimport type { T } from './types';\n";

const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

let top = '';
let root = '';

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'cpg-mcp-imports-'));
  root = join(top, 'ws');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, APP_PATH), APP);
  await writeFile(join(root, TS_PATH), VIEW);
});

afterAll(async () => {
  await rm(top, { recursive: true, force: true });
});

function status(state: GraphState, error: string | null = null): SourceStatus {
  return {
    state,
    root,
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

const idsOf = (env: Envelope): unknown[] => rowsOf(env).map((r) => r['id']);

function fileNode(path: string, data: Record<string, unknown>): GraphNode {
  return { id: `file:${path}`, type: 'FILE', data: { path, ...data } };
}

/** An IMPORT of src/app.py, fresh and ready unless `data` says otherwise. */
function imp(id: string, data: Record<string, unknown>): GraphNode {
  return {
    id,
    type: 'IMPORT',
    data: { file: APP_PATH, revision_id: REV, status: 'ready', ...data },
  };
}

const importsEdge = (source: string, target: string, edgeStatus: unknown): GraphEdge => ({
  source,
  target,
  type: 'IMPORTS',
  data: { status: edgeStatus },
});

const defines = (source: string, target: string): GraphEdge => ({
  source,
  target,
  type: 'DEFINES',
});

const symbol = (fqn: string): GraphNode => ({ id: `sym:${fqn}`, type: 'SYMBOL', data: { fqn } });

// The declarations the imports reach, in other files.
const TARGETS: GraphNode[] = [
  fileNode('src/m.py', { language: 'python', status: 'ready', revision_id: 'RM' }),
  fileNode('src/n.py', { language: 'python', status: 'ready', revision_id: 'RN' }),
  fileNode('src/k.py', { language: 'python', status: 'ready', revision_id: 'RK' }),
  fileNode('src/pkg/mod.py', { language: 'python', status: 'ready', revision_id: 'RP' }),
  {
    id: 'm:a',
    type: 'METHOD',
    data: { name: 'a', kind: 'function', file: 'src/m.py', revision_id: 'RM', status: 'ready' },
  },
  {
    id: 'm:b',
    type: 'TYPE_DECL',
    data: { name: 'b', kind: 'class', file: 'src/m.py', revision_id: 'RM', status: 'ready' },
  },
  {
    id: 'n:x',
    type: 'METHOD',
    data: { name: 'x', kind: 'function', file: 'src/n.py', revision_id: 'RN', status: 'ready' },
  },
  {
    id: 'k:real',
    type: 'METHOD',
    data: { name: 'real', kind: 'function', file: 'src/k.py', revision_id: 'RK', status: 'ready' },
  },
  symbol('m.a'),
  symbol('m.b'),
  symbol('n.x'),
  symbol('k.real'),
  // k.only: k's re-export of real, defined by no declaration (an alias, ALIAS_OF k.real).
  symbol('k.only'),
  // os: external, defined by no declaration and no alias.
  symbol('os'),
];

const TARGET_EDGES: GraphEdge[] = [
  defines('m:a', 'sym:m.a'),
  defines('m:b', 'sym:m.b'),
  defines('n:x', 'sym:n.x'),
  defines('k:real', 'sym:k.real'),
  { source: 'sym:k.only', target: 'sym:k.real', type: 'ALIAS_OF' },
];

// Payload order is not range order: multi, pkg, os, alias, mixed.
const APP_IMPORTS: GraphNode[] = [
  // Two names, both resolved: two IMPORTS edges, and nothing ties either to a site (decision 273).
  imp('imp:multi', {
    range: '2:0-2:18',
    source_text: 'from m import a, b',
    bound_names: ['a', 'b'],
    bound_imports: ['a', 'b'],
  }),
  // A whole-module import the resolver found the module of, and no symbol: the carrier.
  imp('imp:pkg', {
    range: '5:0-5:20',
    source_text: 'import pkg.mod as pm',
    is_main_only: true,
    bound_names: ['pm'],
    bound_imports: [''],
    resolution_status: ['unresolved'],
    resolution_reason: ['module-binding'],
    target_module: ['src/pkg/mod.py'],
  }),
  // A whole-module import of a dependency: external, one edge to an external SYMBOL.
  imp('imp:os', {
    range: '1:0-1:9',
    source_text: 'import os',
    bound_names: ['os'],
    bound_imports: [''],
  }),
  // One name, resolved to a re-export: the edge's SYMBOL stands for k's real.
  imp('imp:alias', {
    range: '4:0-4:18',
    source_text: 'from k import only',
    import_fallback: true,
    bound_names: ['only'],
    bound_imports: ['only'],
  }),
  // One name wrote an edge, one did not: the carrier with '' for the first, and one edge.
  imp('imp:mixed', {
    range: '3:0-3:24',
    source_text: 'from n import x, missing',
    bound_names: ['x', 'missing'],
    bound_imports: ['x', 'missing'],
    resolution_status: ['', 'unresolved'],
    resolution_reason: ['', 'name-not-exported'],
    target_module: ['', 'src/n.py'],
  }),
];

const APP_EDGES: GraphEdge[] = [
  // m.b's edge first in payload order: edges are listed in payload order, not by name.
  importsEdge('imp:multi', 'sym:m.b', 'resolved'),
  importsEdge('imp:multi', 'sym:m.a', 'resolved'),
  // A second edge to m.b: one entry per target SYMBOL, the first's (no store writes two).
  importsEdge('imp:multi', 'sym:m.b', 'ambiguous'),
  importsEdge('imp:os', 'sym:os', 'external'),
  // An IMPORTS edge to a node that is not a SYMBOL is not an edge entry.
  importsEdge('imp:os', 'm:a', 'resolved'),
  importsEdge('imp:alias', 'sym:k.only', 'resolved'),
  importsEdge('imp:mixed', 'sym:n.x', 'resolved'),
  // Another edge type from an IMPORT is not read.
  { source: 'imp:mixed', target: 'sym:m.a', type: 'CALLS' },
];

const APP_FILE = fileNode(APP_PATH, {
  language: 'python',
  status: 'ready',
  version: 5,
  loc: 5,
  revision_id: REV,
});

// An IMPORT of another file, and one with no string file: neither is a row of src/app.py.
const ELSEWHERE: GraphNode[] = [
  {
    id: 'imp:other',
    type: 'IMPORT',
    data: { file: 'src/n.py', range: '1:0-1:9', bound_names: ['os'], bound_imports: [''] },
  },
  { id: 'imp:nofile', type: 'IMPORT', data: { range: '1:0-1:9', bound_names: [] } },
];

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [APP_FILE, ...APP_IMPORTS, ...TARGETS, ...ELSEWHERE],
  edges: [...APP_EDGES, ...TARGET_EDGES],
};

const E_MB = {
  symbol: 'sym:m.b',
  fqn: 'm.b',
  status: 'resolved',
  declaration: { id: 'm:b', name: 'b', kind: 'class', file: 'src/m.py' },
};
const E_MA = {
  symbol: 'sym:m.a',
  fqn: 'm.a',
  status: 'resolved',
  declaration: { id: 'm:a', name: 'a', kind: 'function', file: 'src/m.py' },
};
const E_OS = { symbol: 'sym:os', fqn: 'os', status: 'external', declaration: null };
const E_ONLY = {
  symbol: 'sym:k.only',
  fqn: 'k.only',
  status: 'resolved',
  declaration: { id: 'k:real', name: 'real', kind: 'function', file: 'src/k.py' },
};
const E_NX = {
  symbol: 'sym:n.x',
  fqn: 'n.x',
  status: 'resolved',
  declaration: { id: 'n:x', name: 'x', kind: 'function', file: 'src/n.py' },
};

/** A site that wrote an edge, paired (`target` given) or not (null). */
function edgeSite(
  id: string,
  k: number,
  name: string,
  imported: string,
  target: unknown,
): Record<string, unknown> {
  return {
    site: `${id}#${String(k)}`,
    k,
    bound_name: name,
    bound_import: imported,
    whole_module: imported === '',
    answer: 'edge',
    status: isRecord(target) ? target['status'] : null,
    reason: null,
    target_module: null,
    target,
    target_paired: target !== null,
  };
}

/** A site the carrier answers. */
function carrierSite(
  id: string,
  k: number,
  name: string,
  imported: string,
  answer: { status: string; reason: string | null; module: string | null },
): Record<string, unknown> {
  return {
    site: `${id}#${String(k)}`,
    k,
    bound_name: name,
    bound_import: imported,
    whole_module: imported === '',
    answer: 'carrier',
    status: answer.status,
    reason: answer.reason,
    target_module: answer.module,
    target: null,
    target_paired: null,
  };
}

const ROW_OS = {
  id: 'imp:os',
  range: '1:0-1:9',
  source_text: 'import os',
  is_type_only: null,
  is_main_only: false,
  import_fallback: false,
  status: 'ready',
  stale: false,
  damaged: false,
  sites: [edgeSite('imp:os', 0, 'os', '', E_OS)],
  edges: [E_OS],
  loads: [],
  packages: [],
};

const ROW_MULTI = {
  id: 'imp:multi',
  range: '2:0-2:18',
  source_text: 'from m import a, b',
  is_type_only: null,
  is_main_only: false,
  import_fallback: false,
  status: 'ready',
  stale: false,
  damaged: false,
  // Two edges: neither site is paired, and neither is unresolved.
  sites: [edgeSite('imp:multi', 0, 'a', 'a', null), edgeSite('imp:multi', 1, 'b', 'b', null)],
  edges: [E_MB, E_MA],
  loads: [],
  packages: [],
};

const ROW_MIXED = {
  id: 'imp:mixed',
  range: '3:0-3:24',
  source_text: 'from n import x, missing',
  is_type_only: null,
  is_main_only: false,
  import_fallback: false,
  status: 'ready',
  stale: false,
  damaged: false,
  // One edge: the one site that wrote an edge wrote it.
  sites: [
    edgeSite('imp:mixed', 0, 'x', 'x', E_NX),
    carrierSite('imp:mixed', 1, 'missing', 'missing', {
      status: 'unresolved',
      reason: 'name-not-exported',
      module: 'src/n.py',
    }),
  ],
  edges: [E_NX],
  loads: [],
  packages: [],
};

const ROW_ALIAS = {
  id: 'imp:alias',
  range: '4:0-4:18',
  source_text: 'from k import only',
  is_type_only: null,
  is_main_only: false,
  import_fallback: true,
  status: 'ready',
  stale: false,
  damaged: false,
  sites: [edgeSite('imp:alias', 0, 'only', 'only', E_ONLY)],
  edges: [E_ONLY],
  loads: [],
  packages: [],
};

const ROW_PKG = {
  id: 'imp:pkg',
  range: '5:0-5:20',
  source_text: 'import pkg.mod as pm',
  is_type_only: null,
  is_main_only: true,
  import_fallback: false,
  status: 'ready',
  stale: false,
  damaged: false,
  sites: [
    carrierSite('imp:pkg', 0, 'pm', '', {
      status: 'unresolved',
      reason: 'module-binding',
      module: 'src/pkg/mod.py',
    }),
  ],
  edges: [],
  loads: [],
  packages: [],
};

const APP_RESULT_FILE = {
  language: 'python',
  status: 'ready',
  syntax_error: null,
  unextracted: null,
  version: 5,
  loc: 5,
  error_reason: null,
  stale_reason: null,
};

describe('imports: the rows', () => {
  it('answers each IMPORT of the file in source order, each site with the answer the graph holds', async () => {
    expect(await imports(fixed(PAYLOAD), { path: APP_PATH })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        path: APP_PATH,
        freshness: 'fresh',
        file: APP_RESULT_FILE,
        total: 5,
        offset: 0,
        rows: [ROW_OS, ROW_MULTI, ROW_MIXED, ROW_ALIAS, ROW_PKG],
      },
    });
  });

  it('accepts an absolute path inside the workspace as the same file', async () => {
    const env = await imports(fixed(PAYLOAD), { path: join(root, APP_PATH) });
    expect(resultOf(env)['path']).toBe(APP_PATH);
    expect(idsOf(env)).toStrictEqual(['imp:os', 'imp:multi', 'imp:mixed', 'imp:alias', 'imp:pkg']);
  });

  it('never pairs a site with one of two edges: not by name, not by order (decision 273)', async () => {
    // a's name matches E_MA's declaration and b's matches E_MB's, and each order matches one: an
    // implementation that pairs by either gives a target here. The graph does not say.
    const row = rowsOf(await imports(fixed(PAYLOAD), { path: APP_PATH }))[1];
    expect(row?.['sites']).toStrictEqual([
      edgeSite('imp:multi', 0, 'a', 'a', null),
      edgeSite('imp:multi', 1, 'b', 'b', null),
    ]);
    expect(row?.['sites']).toMatchObject([
      { answer: 'edge', target_paired: false, status: null },
      { answer: 'edge', target_paired: false, status: null },
    ]);
  });

  it('pairs a site with the one edge even when two sites wrote it, and never by name', async () => {
    // from m import a, b as a2 both resolving to m.a: one edge, and the second site's name differs.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:same', {
          range: '1:0-1:25',
          bound_names: ['a', 'a2'],
          bound_imports: ['a', 'b'],
        }),
        ...TARGETS,
      ],
      edges: [importsEdge('imp:same', 'sym:m.a', 'resolved'), ...TARGET_EDGES],
    };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['sites']).toStrictEqual([
      edgeSite('imp:same', 0, 'a', 'a', E_MA),
      edgeSite('imp:same', 1, 'a2', 'b', E_MA),
    ]);
    expect(row?.['edges']).toStrictEqual([E_MA]);
  });

  it('pairs an edge-writing site of a carrier IMPORT with its one edge, when other sites wrote none', async () => {
    const row = rowsOf(await imports(fixed(PAYLOAD), { path: APP_PATH }))[2];
    expect(row?.['sites']).toMatchObject([
      { k: 0, answer: 'edge', target: E_NX, target_paired: true, status: 'resolved' },
      { k: 1, answer: 'carrier', target: null, target_paired: null, status: 'unresolved' },
    ]);
  });

  it('leaves an edge-writing site unpaired when its carrier IMPORT has two edges', async () => {
    // from m import a, b, missing: a and b wrote edges, missing did not.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:three', {
          range: '1:0-1:30',
          bound_names: ['a', 'b', 'missing'],
          bound_imports: ['a', 'b', 'missing'],
          resolution_status: ['', '', 'unresolved'],
          resolution_reason: ['', '', 'name-not-exported'],
          target_module: ['', '', 'src/m.py'],
        }),
        ...TARGETS,
      ],
      edges: [
        importsEdge('imp:three', 'sym:m.a', 'resolved'),
        importsEdge('imp:three', 'sym:m.b', 'resolved'),
        ...TARGET_EDGES,
      ],
    };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['sites']).toStrictEqual([
      edgeSite('imp:three', 0, 'a', 'a', null),
      edgeSite('imp:three', 1, 'b', 'b', null),
      carrierSite('imp:three', 2, 'missing', 'missing', {
        status: 'unresolved',
        reason: 'name-not-exported',
        module: 'src/m.py',
      }),
    ]);
    expect(row?.['edges']).toStrictEqual([E_MA, E_MB]);
  });

  it('gives an answer of null for a site the graph holds no answer for: no carrier, no edge', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:raw', { range: '1:0-1:15', bound_names: ['z'], bound_imports: ['z'] }),
      ],
      edges: [],
    };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['sites']).toStrictEqual([
      {
        site: 'imp:raw#0',
        k: 0,
        bound_name: 'z',
        bound_import: 'z',
        whole_module: false,
        answer: null,
        status: null,
        reason: null,
        target_module: null,
        target: null,
        target_paired: null,
      },
    ]);
    expect(row?.['edges']).toStrictEqual([]);
  });

  it("reads a carrier's '' reason and '' module as null, and keeps a carrier status of any value", async () => {
    // An answer of rank >= 2 whose fqn has no SYMBOL writes the carrier with its status (resolved,
    // ambiguous, external), INV-26; a dynamic one with no reason; '' module when none was indexed.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:carried', {
          range: '1:0-1:40',
          bound_names: ['p', 'q', 'r', 's'],
          bound_imports: ['p', 'q', 'r', ''],
          resolution_status: ['resolved', 'ambiguous', 'dynamic', 'unresolved'],
          resolution_reason: ['', 'wildcard', '', 'module-not-found'],
          target_module: ['src/m.py', 'src/n.py', '', ''],
        }),
      ],
      edges: [],
    };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['sites']).toStrictEqual([
      carrierSite('imp:carried', 0, 'p', 'p', {
        status: 'resolved',
        reason: null,
        module: 'src/m.py',
      }),
      carrierSite('imp:carried', 1, 'q', 'q', {
        status: 'ambiguous',
        reason: 'wildcard',
        module: 'src/n.py',
      }),
      carrierSite('imp:carried', 2, 'r', 'r', { status: 'dynamic', reason: null, module: null }),
      carrierSite('imp:carried', 3, 's', '', {
        status: 'unresolved',
        reason: 'module-not-found',
        module: null,
      }),
    ]);
    expect(row?.['damaged']).toBe(false);
  });

  it('gives an IMPORT with no site a row with no sites: a TypeScript side-effect import', async () => {
    const tsRev = sha(VIEW);
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(TS_PATH, { language: 'typescript', status: 'ready', revision_id: tsRev }),
        {
          id: 'ts:side',
          type: 'IMPORT',
          data: {
            file: TS_PATH,
            revision_id: tsRev,
            status: 'ready',
            range: '1:0-1:16',
            source_text: "import './side';",
            is_type_only: false,
            bound_names: [],
            bound_imports: [],
          },
        },
        {
          id: 'ts:type',
          type: 'IMPORT',
          data: {
            file: TS_PATH,
            revision_id: tsRev,
            status: 'ready',
            range: '2:0-2:33',
            is_type_only: true,
            bound_names: ['T'],
            bound_imports: ['T'],
          },
        },
      ],
      edges: [],
    };
    const env = await imports(fixed(payload), { path: TS_PATH });
    expect(resultOf(env)['freshness']).toBe('fresh');
    expect(rowsOf(env)).toMatchObject([
      { id: 'ts:side', is_type_only: false, source_text: "import './side';", sites: [], edges: [] },
      { id: 'ts:type', is_type_only: true, source_text: null, damaged: false },
    ]);
    expect(env.partial).toBe(false);
  });

  it('reads a flag as true only when it is true, and is_type_only as a boolean or null', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:odd', {
          range: '1:0-1:9',
          is_type_only: 'yes',
          is_main_only: 'true',
          import_fallback: 1,
          source_text: 7,
          status: 3,
          bound_names: [],
          bound_imports: [],
        }),
      ],
      edges: [],
    };
    expect(rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0]).toMatchObject({
      is_type_only: null,
      is_main_only: false,
      import_fallback: false,
      source_text: null,
      status: null,
    });
  });

  it('gives no rows, whole, for a file with no IMPORT, and file null for a path the graph lacks', async () => {
    const none = await imports(fixed(PAYLOAD), { path: 'src/m.py' });
    expect(resultOf(none)).toMatchObject({ total: 0, rows: [] });
    const lacking = await imports(fixed(PAYLOAD), { path: 'src/nowhere.py' });
    expect(resultOf(lacking)).toMatchObject({
      file: null,
      freshness: 'absent',
      total: 0,
      rows: [],
    });
  });
});

// Sprint 90h: the order. Lines and columns compared as numbers (line 10 after line 9; column 10
// after column 9), a null or unparsable range after every parsable one, then id in code-unit order
// ('B' before 'a'). Payload order is the reverse of the expected order.
/** An IMPORT of src/app.py at `range`, with no site. */
const at = (id: string, range: unknown): GraphNode =>
  imp(id, { range, bound_names: [], bound_imports: [] });

describe('imports: the order', () => {
  it('orders by start line, then start column numerically, unparsable last, then id', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        at('a', 'junk'),
        at('B', null),
        at('z', '10:0-10:5'),
        at('y', '9:10-9:20'),
        at('x', '9:9-9:12'),
        at('w', '2:4-2:9'),
        at('v2', '2:4-2:9'),
        at('V2', '2:4-2:9'),
      ],
      edges: [],
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(idsOf(env)).toStrictEqual(['V2', 'v2', 'w', 'x', 'y', 'z', 'B', 'a']);
  });
});

// C-EXTRACT I26 and C-RESOLVE INV-28: the lists are aligned by k. When a graph breaks that, nothing
// is read by position (imports.ts's doc: damaged).
/** src/app.py with one IMPORT, imp:d, holding `data`, and one IMPORTS edge, to m.a. */
const one = (data: Record<string, unknown>): GraphPayload => ({
  seq: -1,
  nodes: [APP_FILE, imp('imp:d', { range: '1:0-1:9', ...data }), ...TARGETS],
  edges: [importsEdge('imp:d', 'sym:m.a', 'resolved'), ...TARGET_EDGES],
});

describe('imports: a damaged IMPORT', () => {
  it.each([
    ['bound_names missing', { bound_imports: ['a'] }],
    ['bound_imports missing', { bound_names: ['a'] }],
    ['the two of different lengths', { bound_names: ['a', 'b'], bound_imports: ['a'] }],
    ['a bound name not a string', { bound_names: [1], bound_imports: ['a'] }],
    ['bound_imports not an array', { bound_names: ['a'], bound_imports: 'a' }],
  ])('gives no sites when %s, is damaged, and names the row stale', async (_what, data) => {
    const env = await imports(fixed(one(data)), { path: APP_PATH });
    expect(rowsOf(env)[0]).toMatchObject({
      id: 'imp:d',
      damaged: true,
      stale: false,
      sites: [],
      edges: [E_MA],
    });
    expect(env.stale_nodes).toStrictEqual(['imp:d']);
    expect(env.partial).toBe(true);
  });

  it.each([
    [
      'resolution_status shorter',
      { resolution_status: [], resolution_reason: [''], target_module: [''] },
    ],
    ['resolution_reason missing', { resolution_status: ['unresolved'], target_module: [''] }],
    ['target_module alone', { target_module: ['src/m.py'] }],
    [
      'a status not a string',
      { resolution_status: [null], resolution_reason: [''], target_module: [''] },
    ],
    [
      'a list longer than the sites',
      { resolution_status: ['', 'x'], resolution_reason: ['', ''], target_module: ['', ''] },
    ],
  ])(
    'keeps the sites but reads no answer when the carrier breaks INV-28: %s',
    async (_what, carrier) => {
      const env = await imports(
        fixed(one({ bound_names: ['a'], bound_imports: ['a'], ...carrier })),
        { path: APP_PATH },
      );
      expect(rowsOf(env)[0]).toMatchObject({
        damaged: true,
        sites: [
          {
            site: 'imp:d#0',
            k: 0,
            bound_name: 'a',
            bound_import: 'a',
            whole_module: false,
            answer: null,
            status: null,
            reason: null,
            target_module: null,
            target: null,
            target_paired: null,
          },
        ],
        edges: [E_MA],
      });
      expect(env.stale_nodes).toStrictEqual(['imp:d']);
    },
  );

  it('reads a carrier of three empty lists for no site as whole, not damaged', async () => {
    const env = await imports(
      fixed(
        one({
          bound_names: [],
          bound_imports: [],
          resolution_status: [],
          resolution_reason: [],
          target_module: [],
        }),
      ),
      { path: APP_PATH },
    );
    expect(rowsOf(env)[0]).toMatchObject({ damaged: false, sites: [] });
    expect(env.stale_nodes).toStrictEqual([]);
  });
});

// C-MCP I-30: partial. The file's own state (I-26's rule) names every row; an IMPORT stale by its own
// status or revision names itself; the graph's not-ready code FILEs give not_ready (I-27).
describe('imports: partial and stale', () => {
  it('names a row stale by its own status or revision, and only that row', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:old', {
          range: '1:0-1:9',
          revision_id: 'OLD',
          bound_names: [],
          bound_imports: [],
        }),
        imp('imp:busy', {
          range: '2:0-2:9',
          status: 'indexing',
          bound_names: [],
          bound_imports: [],
        }),
        imp('imp:norev', { range: '3:0-3:9', revision_id: 4, bound_names: [], bound_imports: [] }),
        imp('imp:ok', { range: '4:0-4:9', bound_names: [], bound_imports: [] }),
      ],
      edges: [],
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(rowsOf(env).map((r) => [r['id'], r['stale']])).toStrictEqual([
      ['imp:old', true],
      ['imp:busy', true],
      ['imp:norev', true],
      ['imp:ok', false],
    ]);
    expect(env.stale_nodes).toStrictEqual(['imp:old', 'imp:busy', 'imp:norev']);
    expect(env.partial).toBe(true);
    expect('not_ready' in env).toBe(false);
  });

  it('names every row stale when the disk differs from the graph (changed)', async () => {
    const changed: GraphPayload = {
      ...PAYLOAD,
      nodes: PAYLOAD.nodes.map((n) =>
        n.id === APP_FILE.id
          ? fileNode(APP_PATH, { language: 'python', status: 'ready', revision_id: 'R0' })
          : n,
      ),
    };
    const env = await imports(fixed(changed), { path: APP_PATH });
    expect(resultOf(env)['freshness']).toBe('changed');
    expect(env.stale_nodes).toStrictEqual([
      'imp:os',
      'imp:multi',
      'imp:mixed',
      'imp:alias',
      'imp:pkg',
    ]);
    // The rows' own stale is their own rule: the IMPORTs' revision is not the FILE's.
    expect(rowsOf(env).every((r) => r['stale'] === true)).toBe(true);
    expect(env.partial).toBe(true);
  });

  it.each(['stale', 'indexing', 'error'])(
    'names every row stale when the file is %s, fresh as it is, partial even with rows fresh',
    async (fileStatus) => {
      const nodes = PAYLOAD.nodes.map((n) =>
        n.id === APP_FILE.id
          ? fileNode(APP_PATH, {
              language: 'python',
              status: fileStatus,
              version: 5,
              loc: 5,
              revision_id: REV,
              stale_reason: fileStatus === 'stale' ? 'file:src/m.py' : undefined,
            })
          : n,
      );
      const env = await imports(fixed({ ...PAYLOAD, nodes }), { path: APP_PATH });
      expect(resultOf(env)['freshness']).toBe('fresh');
      expect(env.stale_nodes).toStrictEqual([
        'imp:os',
        'imp:multi',
        'imp:mixed',
        'imp:alias',
        'imp:pkg',
      ]);
      expect(rowsOf(env).map((r) => r['stale'])).toStrictEqual([false, false, false, false, false]);
      expect(env.partial).toBe(true);
      // The file is itself not ready: graph-wide, one code FILE is.
      expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
      expect(resultOf(env)['file']).toMatchObject({
        status: fileStatus,
        stale_reason: fileStatus === 'stale' ? 'file:src/m.py' : null,
      });
    },
  );

  it('is partial with no row when the file is not ready: never an empty whole answer', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(APP_PATH, {
          language: 'python',
          status: 'error',
          error_reason: 'no-tree: x',
          revision_id: REV,
        }),
      ],
      edges: [],
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        path: APP_PATH,
        freshness: 'fresh',
        file: {
          language: 'python',
          status: 'error',
          syntax_error: null,
          unextracted: null,
          version: null,
          loc: null,
          error_reason: 'no-tree: x',
          stale_reason: null,
        },
        total: 0,
        offset: 0,
        rows: [],
      },
      not_ready: { code_files: 1, see: SEE },
    });
  });

  it('carries not_ready when another code FILE is not ready: an answer may be unresolved for it (I-27)', async () => {
    const payload: GraphPayload = {
      ...PAYLOAD,
      nodes: [
        ...PAYLOAD.nodes,
        fileNode('src/broken.py', { language: 'python', status: 'error' }),
        fileNode('src/raw.py', { language: 'python' }),
        fileNode('src/later.py', { language: 'python', status: 'stale', stale_reason: 'file:x' }),
      ],
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(env.not_ready).toStrictEqual({ code_files: 3, see: SEE });
    expect(env.partial).toBe(true);
    // The file itself is fresh and ready: no row is stale.
    expect(env.stale_nodes).toStrictEqual([]);
    expect(rowsOf(env)).toHaveLength(5);
  });

  it('carries no not_ready key in a graph whose code FILEs are all ready', async () => {
    const env = await imports(fixed(PAYLOAD), { path: APP_PATH });
    expect('not_ready' in env).toBe(false);
  });
});

// L5f (owner decision 328: damage is never silent; controller decisions 328b, 328d; R9, R11): a FILE
// holding a syntax_error is not ready whatever its status, so imports marks it as it marks an error or
// stale FILE (every row stale, partial, counted in not_ready); and the `file` object carries
// syntax_error right after status: data.syntax_error when a string, else null.
/** The keys of a value, in order; [] when it is not an object (L5f, R11's key order). */
const keysOf = (value: unknown): string[] =>
  typeof value === 'object' && value !== null ? Object.keys(value) : [];

/** PAYLOAD with src/app.py's FILE ready, holding `syntaxError` as its data.syntax_error. */
const damagedApp = (syntaxError: unknown): GraphPayload => ({
  ...PAYLOAD,
  nodes: PAYLOAD.nodes.map((n) =>
    n.id === APP_FILE.id
      ? fileNode(APP_PATH, {
          language: 'python',
          status: 'ready',
          version: 5,
          loc: 5,
          revision_id: REV,
          syntax_error: syntaxError,
        })
      : n,
  ),
});

describe('imports: a damaged FILE (L5f)', () => {
  it('names every row stale for a ready FILE with a syntax_error: partial, counted not ready', async () => {
    const env = await imports(fixed(damagedApp('3:0 missing-token')), { path: APP_PATH });
    expect(resultOf(env)['freshness']).toBe('fresh');
    expect(env.stale_nodes).toStrictEqual([
      'imp:os',
      'imp:multi',
      'imp:mixed',
      'imp:alias',
      'imp:pkg',
    ]);
    expect(rowsOf(env).map((r) => r['stale'])).toStrictEqual([false, false, false, false, false]);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it('shows the syntax_error in file, right after status; null for a clean or non-string one', async () => {
    const damaged = await imports(fixed(damagedApp('3:0 missing-token')), { path: APP_PATH });
    expect(resultOf(damaged)['file']).toStrictEqual({
      ...APP_RESULT_FILE,
      syntax_error: '3:0 missing-token',
    });
    expect(keysOf(resultOf(damaged)['file'])).toStrictEqual([
      'language',
      'status',
      'syntax_error',
      'unextracted',
      'version',
      'loc',
      'error_reason',
      'stale_reason',
    ]);
    const odd = await imports(fixed(damagedApp(7)), { path: APP_PATH });
    expect(resultOf(odd)['file']).toStrictEqual(APP_RESULT_FILE);
    const clean = await imports(fixed(PAYLOAD), { path: APP_PATH });
    expect(resultOf(clean)['file']).toStrictEqual(APP_RESULT_FILE);
  });
});

describe('imports: a FILE whose imports nothing reads yet (loop 13 decision 630)', () => {
  it('names each row it has stale, as of any FILE that is not ready', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === APP_FILE.id ? { ...n, data: { ...n.data, unextracted: ['calls'] } } : n,
    );
    const env = await imports(fixed({ ...PAYLOAD, nodes }), { path: APP_PATH });
    expect(resultOf(env)['freshness']).toBe('fresh');
    expect(env.stale_nodes).toStrictEqual([
      'imp:os',
      'imp:multi',
      'imp:mixed',
      'imp:alias',
      'imp:pkg',
    ]);
  });

  it('says so: the list printed, partial, counted not ready, never a whole answer', async () => {
    const payload: GraphPayload = {
      ...PAYLOAD,
      nodes: PAYLOAD.nodes.map((n) =>
        n.id === APP_FILE.id ? { ...n, data: { ...n.data, unextracted: ['imports'] } } : n,
      ),
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(resultOf(env)['file']).toStrictEqual({ ...APP_RESULT_FILE, unextracted: ['imports'] });
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });
});

describe('imports: paging', () => {
  it('pages with limit and the cursor, and names only the page rows stale', async () => {
    const changed: GraphPayload = {
      ...PAYLOAD,
      nodes: PAYLOAD.nodes.map((n) =>
        n.id === APP_FILE.id
          ? fileNode(APP_PATH, { language: 'python', status: 'ready', revision_id: 'R0' })
          : n,
      ),
    };
    const first = await imports(fixed(changed), { path: APP_PATH, limit: 2 });
    expect(idsOf(first)).toStrictEqual(['imp:os', 'imp:multi']);
    expect(first.truncated).toBe(true);
    expect(resultOf(first)).toMatchObject({ total: 5, offset: 0 });
    expect(first.stale_nodes).toStrictEqual(['imp:os', 'imp:multi']);
    const second = await imports(fixed(changed), {
      path: APP_PATH,
      limit: 2,
      cursor: String(first.cursor),
    });
    expect(idsOf(second)).toStrictEqual(['imp:mixed', 'imp:alias']);
    expect(resultOf(second)).toMatchObject({ total: 5, offset: 2 });
    const third = await imports(fixed(changed), {
      path: APP_PATH,
      limit: 2,
      cursor: String(second.cursor),
    });
    expect(idsOf(third)).toStrictEqual(['imp:pkg']);
    expect(third.truncated).toBe(false);
    expect(third.cursor).toBeNull();
  });

  it('refuses a cursor given for another path as cursor-invalid', async () => {
    const first = await imports(fixed(PAYLOAD), { path: APP_PATH, limit: 1 });
    const other = await imports(fixed(PAYLOAD), {
      path: 'src/n.py',
      limit: 1,
      cursor: String(first.cursor),
    });
    expect(other.error?.code).toBe('cursor-invalid');
    expect(other.result).toBeNull();
  });

  it(`pages ${String(IMPORTS_DEFAULT_LIMIT)} rows by default`, async () => {
    expect(IMPORTS_DEFAULT_LIMIT).toBe(100);
    const many: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        ...Array.from({ length: 101 }, (_, i) =>
          imp(`i${String(i).padStart(3, '0')}`, {
            range: `${String(i + 1)}:0-${String(i + 1)}:1`,
            bound_names: [],
            bound_imports: [],
          }),
        ),
      ],
      edges: [],
    };
    const env = await imports(fixed(many), { path: APP_PATH });
    expect(idsOf(env)).toHaveLength(100);
    expect(resultOf(env)['total']).toBe(101);
    expect(env.truncated).toBe(true);
  });
});

describe('imports: failures and the state', () => {
  it('refuses a path outside the workspace as invalid-path, before any read', async () => {
    for (const path of ['../x.py', '/elsewhere/x.py', 'src/../../x.py', '.']) {
      const p = probe(
        () => Promise.resolve(PAYLOAD),
        () => status('indexing'),
      );
      // oxlint-disable-next-line no-await-in-loop -- one call per path
      const env = await imports(p.source, { path });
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
    const env = await imports(p.source, { path: APP_PATH });
    expect(env.status).toBe('indexing');
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    const odd = probe(() => Promise.reject(42));
    expect((await imports(odd.source, { path: APP_PATH })).error).toStrictEqual({
      code: 'read-failed',
      message: '42',
    });
  });

  it('is graph-unavailable when no graph is open', async () => {
    const starting = probe(
      () => Promise.resolve(null),
      () => status('starting'),
    );
    expect(await imports(starting.source, { path: APP_PATH })).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    const failed = probe(
      () => Promise.resolve(null),
      () => status('error', 'cannot connect'),
    );
    expect((await imports(failed.source, { path: APP_PATH })).error).toStrictEqual({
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
    const env = await imports(p.source, { path: APP_PATH });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(p.calls.status).toBe(1);
    expect(p.calls.read).toBe(1);
  });
});

// Round two (sprint 90h, both RED reviewers): the cases the first round left open. Expected values by
// imports.ts's doc, by hand.
describe('imports: round two', () => {
  it('pairs a site with the one SYMBOL an IMPORT reaches even through two edges to it', async () => {
    // No store writes two (one edge per IMPORT and SYMBOL); a reader that counts raw edges would
    // leave this site unpaired.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:dup', { range: '1:0-1:9', bound_names: ['a'], bound_imports: ['a'] }),
        ...TARGETS,
      ],
      edges: [
        importsEdge('imp:dup', 'sym:m.a', 'resolved'),
        importsEdge('imp:dup', 'sym:m.a', 'ambiguous'),
        ...TARGET_EDGES,
      ],
    };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['sites']).toStrictEqual([edgeSite('imp:dup', 0, 'a', 'a', E_MA)]);
    expect(row?.['edges']).toStrictEqual([E_MA]);
  });

  it("reads an edge's status and a SYMBOL's fqn as null when not strings, the paired site's status too", async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:odd', { range: '1:0-1:9', bound_names: ['q'], bound_imports: ['q'] }),
        { id: 'sym:odd', type: 'SYMBOL', data: { fqn: 9 } },
      ],
      edges: [{ source: 'imp:odd', target: 'sym:odd', type: 'IMPORTS', data: { status: 2 } }],
    };
    const odd = { symbol: 'sym:odd', fqn: null, status: null, declaration: null };
    const row = rowsOf(await imports(fixed(payload), { path: APP_PATH }))[0];
    expect(row?.['edges']).toStrictEqual([odd]);
    expect(row?.['sites']).toMatchObject([
      { answer: 'edge', status: null, target: odd, target_paired: true },
    ]);
  });

  it.each([
    ['resolution_status null', { resolution_status: null }],
    ['target_module null alone', { target_module: null }],
  ])('reads a carrier key holding null as present and broken: %s', async (_what, carrier) => {
    const env = await imports(
      fixed(one({ bound_names: ['a'], bound_imports: ['a'], ...carrier })),
      {
        path: APP_PATH,
      },
    );
    expect(rowsOf(env)[0]).toMatchObject({
      damaged: true,
      sites: [{ k: 0, answer: null, status: null, target: null, target_paired: null }],
    });
    expect(env.stale_nodes).toStrictEqual(['imp:d']);
  });

  it('marks a row stale when the graph holds no FILE at its file, or the FILE has no revision', async () => {
    // src/ghost.py: in neither graph nor disk (absent); src/app.py's FILE with revision_id null
    // (changed). Each row's own stale is true by the node rule, whatever freshness adds.
    const ghost: GraphPayload = {
      seq: -1,
      nodes: [
        {
          id: 'imp:ghost',
          type: 'IMPORT',
          data: {
            file: 'src/ghost.py',
            revision_id: 'R',
            status: 'ready',
            range: '1:0-1:9',
            bound_names: [],
            bound_imports: [],
          },
        },
      ],
      edges: [],
    };
    const lost = await imports(fixed(ghost), { path: 'src/ghost.py' });
    expect(resultOf(lost)).toMatchObject({ file: null, freshness: 'absent', total: 1 });
    expect(rowsOf(lost)[0]).toMatchObject({ id: 'imp:ghost', stale: true });
    const norev: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(APP_PATH, { language: 'python', status: 'ready', revision_id: null }),
        imp('imp:r', { range: '1:0-1:9', bound_names: [], bound_imports: [] }),
      ],
      edges: [],
    };
    expect(rowsOf(await imports(fixed(norev), { path: APP_PATH }))[0]).toMatchObject({
      stale: true,
    });
  });

  it('does not mark a row stale for a status that is not a string', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        APP_FILE,
        imp('imp:s', { range: '1:0-1:9', status: 3, bound_names: [], bound_imports: [] }),
      ],
      edges: [],
    };
    const env = await imports(fixed(payload), { path: APP_PATH });
    expect(rowsOf(env)[0]).toMatchObject({ status: null, stale: false });
    expect(env.stale_nodes).toStrictEqual([]);
  });

  it('names every row stale when the file is unparsed (a language and no status), partial', async () => {
    const nodes = PAYLOAD.nodes.map((n) =>
      n.id === APP_FILE.id
        ? fileNode(APP_PATH, { language: 'python', version: 5, loc: 5, revision_id: REV })
        : n,
    );
    const env = await imports(fixed({ ...PAYLOAD, nodes }), { path: APP_PATH });
    expect(resultOf(env)['freshness']).toBe('fresh');
    expect(env.stale_nodes).toStrictEqual([
      'imp:os',
      'imp:multi',
      'imp:mixed',
      'imp:alias',
      'imp:pkg',
    ]);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    expect(env.partial).toBe(true);
  });
});

// Sabotage (sprint 90h, mutant #13): the column decides the order within a line even against the id
// order: 'a' at column 10 after 'b' at column 9. Every earlier fixture had its ids in column order.
describe('imports: sabotage follow-up', () => {
  it('orders two IMPORTs on one line by column, numerically, before id', async () => {
    const payload: GraphPayload = {
      seq: -1,
      nodes: [APP_FILE, at('a', '9:10-9:20'), at('b', '9:9-9:12')],
      edges: [],
    };
    expect(idsOf(await imports(fixed(payload), { path: APP_PATH }))).toStrictEqual(['b', 'a']);
  });
});

describe('importRecordsOf: two SYMBOL nodes with one id (R9)', () => {
  it('reads an IMPORTS or LOADS target through the first SYMBOL node with its id', () => {
    const [record] = importRecordsOf({
      seq: -1,
      nodes: [
        { id: 'i', type: 'IMPORT', data: { file: 'x.py' } },
        { id: 'S', type: 'SYMBOL', data: { fqn: 'first' } },
        { id: 'S', type: 'SYMBOL', data: { fqn: 'second' } },
        { id: 'T', type: 'TAG', data: { fqn: 'tag' } },
      ],
      edges: [
        { source: 'i', target: 'S', type: 'IMPORTS' },
        { source: 'i', target: 'S', type: 'LOADS' },
        // ImportRecord.loads: only LOADS edges whose target is a SYMBOL node.
        { source: 'i', target: 'T', type: 'LOADS' },
      ],
    });
    expect(record?.edges.map((e) => e.fqn)).toStrictEqual(['first']);
    expect(record?.loads.map((e) => e.fqn)).toStrictEqual(['first']);
  });
});
