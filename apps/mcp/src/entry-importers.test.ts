// importers' `module` rows and imports' `loads` (BMO-204, controller decisions 354 and 354a; C-MCP
// I-30 and I-31 amended) over a fake source. Expected values are read off the hand-built payload
// below by importers.ts's and imports.ts's docs and the graph facts they cite: a LOADS edge goes from
// an IMPORT to the own SYMBOL of each module file the statement loads (the one its MODULE DEFINES),
// with no properties, one per IMPORT and SYMBOL. Never from running code. CPython: `from pkg import f`
// runs pkg/__init__.py; `import pkg.impl` and `from pkg import impl` run pkg/__init__.py then
// pkg/impl.py; pkg/__init__.py's own `from .impl import f` runs pkg/impl.py alone.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { importers } from './importers';
import { imports } from './imports';

const ROOT = '/ws-entry-importers-not-on-disk';
const INIT = 'pkg/__init__.py';
const IMPL = 'pkg/impl.py';
const modFqn = (file: string) => `\`${file}\`/`;
const F = '`pkg/impl.py`/f().';

const status: SourceStatus = {
  state: 'ready',
  root: ROOT,
  store: 'memory',
  engine: null,
  configFile: null,
  warnings: [],
  generation: 1,
  updatedAt: null,
  error: null,
};
const fixed = (payload: GraphPayload): GraphSource => ({
  status: () => status,
  read: () => Promise.resolve(payload),
  query: () => Promise.resolve(null),
  analyzeConfig: () => null,
  close: () => Promise.resolve(),
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
function rowsOf(env: Envelope): Record<string, unknown>[] {
  const result = isRecord(env.result) ? env.result : {};
  const rows = result['rows'];
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}
const keysOf = (env: Envelope): string[] =>
  rowsOf(env).map((r) => `${String(r['import'])}/${String(r['via'])}/${String(r['k'])}`);

const rev = (path: string): string => `R:${path}`;
const fileNode = (path: string): GraphNode => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', status: 'ready', revision_id: rev(path) },
});
const moduleNode = (id: string, name: string, file: string): GraphNode => ({
  id,
  type: 'MODULE',
  data: { name, file, revision_id: rev(file), status: 'ready' },
});
const symbol = (fqn: string): GraphNode => ({ id: `sym:${fqn}`, type: 'SYMBOL', data: { fqn } });
const edge = (
  type: string,
  source: string,
  target: string,
  data?: Record<string, unknown>,
): GraphEdge => ({
  source,
  target,
  type,
  ...(data === undefined ? {} : { data }),
});
function imp(
  id: string,
  file: string,
  line: number,
  sourceText: string,
  data: Record<string, unknown>,
): GraphNode {
  return {
    id,
    type: 'IMPORT',
    data: {
      file,
      revision_id: rev(file),
      status: 'ready',
      range: `${String(line)}:0-${String(line)}:20`,
      source_text: sourceText,
      ...data,
    },
  };
}
const carrier = (module: string) => ({
  resolution_status: ['unresolved'],
  resolution_reason: ['module-binding'],
  target_module: [module],
});

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [
    ...[INIT, IMPL, 'app.py', 'use.py', 'tool.py', 'other.py'].map(fileNode),
    moduleNode('mod:init', 'pkg', INIT),
    moduleNode('mod:impl', 'impl', IMPL),
    {
      id: 'impl:f',
      type: 'METHOD',
      data: { name: 'f', kind: 'function', file: IMPL, revision_id: rev(IMPL), status: 'ready' },
    },
    symbol(modFqn(INIT)),
    symbol(modFqn(IMPL)),
    symbol(F),
    // from pkg import f: its IMPORTS edge reaches impl.py's f, through the package
    imp('imp:a', 'app.py', 1, 'from pkg import f', { bound_names: ['f'], bound_imports: ['f'] }),
    // import pkg.impl: a whole-module binding, answered by the carrier
    imp('imp:b', 'use.py', 1, 'import pkg.impl', {
      bound_names: ['pkg'],
      bound_imports: [''],
      ...carrier(IMPL),
    }),
    // from pkg import impl: the submodule, answered by the carrier; LOADS init twice in the payload
    imp('imp:c', 'tool.py', 1, 'from pkg import impl', {
      bound_names: ['impl'],
      bound_imports: ['impl'],
      ...carrier(IMPL),
    }),
    // the package's own from .impl import f
    imp('imp:d', INIT, 1, 'from .impl import f', { bound_names: ['f'], bound_imports: ['f'] }),
    // a LOADS edge to a SYMBOL a METHOD defines: no MODULE stands for it (never written: INV-13)
    imp('imp:e', 'other.py', 1, 'import odd', { bound_names: ['odd'], bound_imports: [''] }),
  ],
  edges: [
    edge('DEFINES', 'mod:init', `sym:${modFqn(INIT)}`),
    edge('DEFINES', 'mod:impl', `sym:${modFqn(IMPL)}`),
    edge('DEFINES', 'impl:f', `sym:${F}`),
    edge('IMPORTS', 'imp:a', `sym:${F}`, { status: 'resolved' }),
    edge('LOADS', 'imp:a', `sym:${modFqn(INIT)}`),
    edge('LOADS', 'imp:b', `sym:${modFqn(INIT)}`),
    edge('LOADS', 'imp:b', `sym:${modFqn(IMPL)}`),
    edge('LOADS', 'imp:c', `sym:${modFqn(INIT)}`),
    edge('LOADS', 'imp:c', `sym:${modFqn(IMPL)}`),
    edge('LOADS', 'imp:c', `sym:${modFqn(INIT)}`),
    edge('IMPORTS', 'imp:d', `sym:${F}`, { status: 'resolved' }),
    edge('LOADS', 'imp:d', `sym:${modFqn(IMPL)}`),
    edge('LOADS', 'imp:e', `sym:${F}`),
  ],
};
const WITHOUT_LOADS: GraphPayload = {
  ...PAYLOAD,
  edges: PAYLOAD.edges.filter((e) => e.type !== 'LOADS'),
};

const D_INIT = { id: 'mod:init', name: 'pkg', kind: 'module', fqn: modFqn(INIT) };
function moduleRow(id: string, file: string, line: number, sourceText: string) {
  return {
    import: id,
    file,
    range: `${String(line)}:0-${String(line)}:20`,
    source_text: sourceText,
    via: 'module',
    k: null,
    site: null,
    bound_name: null,
    whole_module: null,
    status: 'resolved',
    reason: null,
    declaration: D_INIT,
    stale: false,
  };
}

describe('importers: a package entry file (decision 354a)', () => {
  it("answers every statement that loads pkg/__init__.py by its LOADS edge, once per IMPORT, the package's own import of its submodule not among them", async () => {
    const env = await importers(fixed(PAYLOAD), { path: INIT });
    expect(rowsOf(env)).toStrictEqual([
      moduleRow('imp:a', 'app.py', 1, 'from pkg import f'),
      moduleRow('imp:c', 'tool.py', 1, 'from pkg import impl'),
      moduleRow('imp:b', 'use.py', 1, 'import pkg.impl'),
    ]);
    expect(isRecord(env.result) ? env.result['total'] : null).toBe(3);
  });

  it('a module that defines what its importers import: the rows are those with no LOADS edge, and none is a module row', async () => {
    const withLoads = await importers(fixed(PAYLOAD), { path: IMPL });
    const without = await importers(fixed(WITHOUT_LOADS), { path: IMPL });
    expect(keysOf(withLoads)).toStrictEqual([
      'imp:a/edge/null',
      'imp:d/edge/null',
      'imp:c/carrier/0',
      'imp:b/carrier/0',
    ]);
    expect(withLoads.result).toStrictEqual(without.result);
  });

  it('gives no row for a pkg/__init__.py with no LOADS edge: a graph written before schema 14', async () => {
    expect(rowsOf(await importers(fixed(WITHOUT_LOADS), { path: INIT }))).toStrictEqual([]);
  });
});

const loadsOf = async (path: string) =>
  rowsOf(await imports(fixed(PAYLOAD), { path }))[0]?.['loads'];
const entry = (file: string) => ({ symbol: `sym:${modFqn(file)}`, fqn: modFqn(file), file });

describe("imports: each statement's loads (decision 354a Q5)", () => {
  it('names each module file the statement loads, in payload order, one per SYMBOL', async () => {
    expect(await loadsOf('use.py')).toStrictEqual([entry(INIT), entry(IMPL)]);
    expect(await loadsOf('tool.py')).toStrictEqual([entry(INIT), entry(IMPL)]);
    expect(await loadsOf('app.py')).toStrictEqual([entry(INIT)]);
    expect(await loadsOf(INIT)).toStrictEqual([entry(IMPL)]);
  });

  it('a LOADS target no MODULE stands for has file null; no LOADS edge, []', async () => {
    expect(await loadsOf('other.py')).toStrictEqual([{ symbol: `sym:${F}`, fqn: F, file: null }]);
    const env = await imports(fixed(WITHOUT_LOADS), { path: 'use.py' });
    expect(rowsOf(env)[0]?.['loads']).toStrictEqual([]);
  });
});
