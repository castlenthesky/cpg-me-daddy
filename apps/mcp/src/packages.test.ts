// Schema version 15 (ND-17, U8a): packages in the imports and importers tools. Expected values are read
// off the payload below by packages.ts's, imports.ts's and importers.ts's doc comments. Never from
// running code.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { graphStatus } from './answers';
import { importers } from './importers';
import { imports } from './imports';
import { packageIndexOf, packageStatusOf } from './packages';

const ROOT = '/ws-packages-not-on-disk';
const STATUS: SourceStatus = {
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
const source = (payload: GraphPayload): GraphSource => ({
  status: () => STATUS,
  read: () => Promise.resolve(payload),
  query: () => Promise.resolve(null),
  analyzeConfig: () => null,
  close: () => Promise.resolve(),
});

const rev = (path: string): string => `R:${path}`;
const fileNode = (path: string): GraphNode => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'typescript', status: 'ready', revision_id: rev(path) },
});
const imp = (
  id: string,
  file: string,
  range: string,
  extra: Record<string, unknown> = {},
): GraphNode => ({
  id,
  type: 'IMPORT',
  data: {
    file,
    range,
    source_text: `src ${id}`,
    revision_id: rev(file),
    status: 'ready',
    ...extra,
  },
});
const to = (from: string, target: string, type = 'IMPORTS_PACKAGE'): GraphEdge => ({
  source: from,
  target,
  type,
});

const CORE = 'pkg:npm/%40x/core';
const nodes: GraphNode[] = [
  fileNode('a.ts'),
  fileNode('b.ts'),
  { id: CORE, type: 'PACKAGE', data: { purl: CORE, name: '@x/core', ecosystem: 'npm' } },
  {
    id: 'pkg:npm/lodash',
    type: 'PACKAGE',
    data: { purl: 'pkg:npm/lodash', name: 'lodash', ecosystem: 'npm' },
  },
  { id: 'pkg:npm/bare', type: 'PACKAGE', data: {} },
  // A later node of CORE's id is never read.
  { id: CORE, type: 'PACKAGE', data: { purl: 'other', name: 'other', ecosystem: 'pypi' } },
  { id: 'MF', type: 'MANIFEST', data: { file: 'package.json' } },
  imp('i1', 'a.ts', '2:0-2:30'),
  imp('i2', 'b.ts', '1:0-1:30'),
  imp('i3', 'a.ts', '1:0-1:30'),
  // Stale: its revision is not its FILE's.
  imp('i5', 'a.ts', '3:0-3:30', { revision_id: 'old' }),
  imp('i6', 'a.ts', '4:0-4:30'),
];
const edges: GraphEdge[] = [
  to('MF', CORE, 'DECLARES_PACKAGE'),
  to('i1', CORE),
  to('i1', 'pkg:npm/lodash'),
  to('i1', CORE), // one per PACKAGE
  to('i2', CORE),
  to('i3', 'nowhere'), // no PACKAGE node: none
  to('i5', CORE),
  to('i6', 'pkg:npm/bare'),
  to('i6', 'pkg:npm/lodash', 'REQUIRES'), // not an IMPORTS_PACKAGE edge
];
const PAYLOAD: GraphPayload = { seq: 1, nodes, edges };

const CORE_VIEW = { purl: CORE, name: '@x/core', ecosystem: 'npm', first_party: true };
const LODASH_VIEW = {
  purl: 'pkg:npm/lodash',
  name: 'lodash',
  ecosystem: 'npm',
  first_party: false,
};
const BARE_VIEW = { purl: 'pkg:npm/bare', name: null, ecosystem: null, first_party: false };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const resultOf = (env: Envelope): Record<string, unknown> =>
  isRecord(env.result) ? env.result : {};
const rowsOf = (env: Envelope): Record<string, unknown>[] => {
  const rows = resultOf(env)['rows'];
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
};

const pkgRow = (id: string, file: string, range: string, stale: boolean) => ({
  import: id,
  file,
  range,
  source_text: `src ${id}`,
  via: 'package',
  k: null,
  site: null,
  bound_name: null,
  whole_module: null,
  status: null,
  reason: null,
  declaration: null,
  stale,
});

describe('packageIndexOf (ND-17, U8a)', () => {
  it('each PACKAGE by id, the first node of each; each IMPORT to its PACKAGEs, once each', () => {
    const index = packageIndexOf(PAYLOAD);
    expect([...index.byId]).toStrictEqual([
      [CORE, CORE_VIEW],
      ['pkg:npm/lodash', LODASH_VIEW],
      ['pkg:npm/bare', BARE_VIEW],
    ]);
    expect([...index.ofImport]).toStrictEqual([
      ['i1', [CORE, 'pkg:npm/lodash']],
      ['i2', [CORE]],
      ['i5', [CORE]],
      ['i6', ['pkg:npm/bare']],
    ]);
    expect(packageIndexOf(PAYLOAD)).toBe(index);
  });
});

describe('imports: each row names its packages (ND-17, U8a)', () => {
  it('packages per row, in edge order; [] for none', async () => {
    const env = await imports(source(PAYLOAD), { path: 'a.ts' });
    expect(rowsOf(env).map((r) => [r['id'], r['packages']])).toStrictEqual([
      ['i3', []],
      ['i1', [CORE_VIEW, LODASH_VIEW]],
      ['i5', [CORE_VIEW]],
      ['i6', [BARE_VIEW]],
    ]);
  });
});

describe('importers of a package (ND-17, U8a)', () => {
  it('a purl: its importers by file and position, the package, the stale ones named', async () => {
    const env = await importers(source(PAYLOAD), { path: CORE });
    expect(env.result).toStrictEqual({
      path: CORE,
      file: null,
      package: CORE_VIEW,
      total: 3,
      offset: 0,
      rows: [
        pkgRow('i1', 'a.ts', '2:0-2:30', false),
        pkgRow('i5', 'a.ts', '3:0-3:30', true),
        pkgRow('i2', 'b.ts', '1:0-1:30', false),
      ],
      ambiguous: [],
      damaged: [],
    });
    expect([env.partial, env.stale_nodes]).toStrictEqual([true, ['i5']]);
  });

  it('an importer whose FILE is not read whole is stale (loop 13 decision 630)', async () => {
    const partial: GraphPayload = {
      ...PAYLOAD,
      nodes: nodes.map((n) =>
        n.id === 'file:b.ts' ? { ...n, data: { ...n.data, unextracted: ['calls'] } } : n,
      ),
    };
    const env = await importers(source(partial), { path: CORE });
    expect(env.stale_nodes).toStrictEqual(['i5', 'i2']);
  });

  it('a purl the payload holds no PACKAGE of: package null, no row', async () => {
    const env = await importers(source(PAYLOAD), { path: 'pkg:npm/nope' });
    expect(resultOf(env)).toMatchObject({
      path: 'pkg:npm/nope',
      package: null,
      total: 0,
      rows: [],
    });
    expect(env.error).toBeUndefined();
  });

  it('pages a package by its purl', async () => {
    const first = await importers(source(PAYLOAD), { path: CORE, limit: 2 });
    expect(rowsOf(first).map((r) => r['import'])).toStrictEqual(['i1', 'i5']);
    expect(first.truncated).toBe(true);
    const next = await importers(source(PAYLOAD), {
      path: CORE,
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect(rowsOf(next).map((r) => r['import'])).toStrictEqual(['i2']);
  });

  it('a file path keeps its result keys: no package key', async () => {
    const env = await importers(source(PAYLOAD), { path: 'a.ts' });
    expect(Object.keys(resultOf(env))).toStrictEqual([
      'path',
      'file',
      'total',
      'offset',
      'rows',
      'ambiguous',
      'damaged',
    ]);
  });
});

// Round two (test review). A second payload: purls that are not ids, data that is not strings, edge
// order against node order, positions against ids, an importer in a FILE that is not ready.
const P2_NODES: GraphNode[] = [
  fileNode('a.ts'),
  {
    id: 'file:c.ts',
    type: 'FILE',
    data: { path: 'c.ts', language: 'typescript', status: 'parsing', revision_id: rev('c.ts') },
  },
  { id: CORE, type: 'PACKAGE', data: { purl: CORE, name: '@x/core', ecosystem: 'npm' } },
  {
    id: 'pkg:npm/lodash',
    type: 'PACKAGE',
    data: { purl: 'pkg:npm/lodash', name: 'lodash', ecosystem: 'npm' },
  },
  {
    id: 'pkg:npm/p9-id',
    type: 'PACKAGE',
    data: { purl: 'pkg:npm/alias', name: 'alias', ecosystem: 'npm' },
  },
  { id: 'W', type: 'PACKAGE', data: { purl: 7, name: 7, ecosystem: ['npm'] } },
  { id: 'pkg:npm/nodata', type: 'PACKAGE' },
  { id: 'MF2', type: 'MANIFEST', data: { file: 'package.json' } },
  // Importers of alias: ids and payload order run against their positions.
  imp('a3', 'a.ts', '10:0-10:30'),
  imp('m2', 'a.ts', '2:0-2:30'),
  imp('z1', 'a.ts', '1:5-1:30'),
  imp('c1', 'c.ts', '1:0-1:30'), // its FILE is not ready: stale
  { id: 'nofile', type: 'IMPORT', data: { file: 7, range: '1:0-1:9' } },
  imp('ord', 'a.ts', '20:0-20:30'),
  imp('tomf', 'a.ts', '21:0-21:30'),
  imp('w1', 'a.ts', '22:0-22:30'),
];
const P2_EDGES: GraphEdge[] = [
  ...['a3', 'm2', 'z1', 'c1', 'nofile'].map((id) => to(id, 'pkg:npm/p9-id')),
  to('ord', 'pkg:npm/lodash'), // edge order: lodash, then core
  to('ord', CORE),
  to('tomf', 'MF2'), // a node, but no PACKAGE
  to('w1', 'W'),
  to('w1', 'pkg:npm/nodata'),
];
const P2: GraphPayload = { seq: 2, nodes: P2_NODES, edges: P2_EDGES };
const ALIAS_VIEW = { purl: 'pkg:npm/alias', name: 'alias', ecosystem: 'npm', first_party: false };
const W_VIEW = { purl: 'W', name: null, ecosystem: null, first_party: false };
const NODATA_VIEW = { purl: 'pkg:npm/nodata', name: null, ecosystem: null, first_party: false };
const CORE2_VIEW = { ...CORE_VIEW, first_party: false };

const stateSource = (read: () => Promise<GraphPayload | null>): GraphSource => ({
  ...source(PAYLOAD),
  status: () => ({ ...STATUS, state: 'indexing' }),
  read,
});

describe('packages, round two (ND-17, U8a)', () => {
  it('a purl that is not its id, data that is not a string, the order of the edges', () => {
    const index = packageIndexOf(P2);
    expect(index).not.toBe(packageIndexOf(PAYLOAD));
    expect([...index.byId]).toStrictEqual([
      [CORE, CORE2_VIEW],
      ['pkg:npm/lodash', LODASH_VIEW],
      ['pkg:npm/p9-id', ALIAS_VIEW],
      ['W', W_VIEW],
      ['pkg:npm/nodata', NODATA_VIEW],
    ]);
    expect(index.ofImport.get('ord')).toStrictEqual(['pkg:npm/lodash', CORE]);
    expect(index.ofImport.has('tomf')).toBe(false);
  });

  it('imports lists packages in edge order; a non-PACKAGE target gives none', async () => {
    const env = await imports(source(P2), { path: 'a.ts' });
    const byId = new Map(rowsOf(env).map((r) => [r['id'], r['packages']]));
    expect([byId.get('ord'), byId.get('tomf'), byId.get('w1')]).toStrictEqual([
      [LODASH_VIEW, CORE2_VIEW],
      [],
      [W_VIEW, NODATA_VIEW],
    ]);
  });

  it('importers by purl, never by id: by file, then line and column; a not-ready FILE makes its row stale', async () => {
    const env = await importers(source(P2), { path: 'pkg:npm/alias' });
    expect(env.result).toStrictEqual({
      path: 'pkg:npm/alias',
      file: null,
      package: ALIAS_VIEW,
      total: 4,
      offset: 0,
      rows: [
        pkgRow('z1', 'a.ts', '1:5-1:30', false),
        pkgRow('m2', 'a.ts', '2:0-2:30', false),
        pkgRow('a3', 'a.ts', '10:0-10:30', false),
        pkgRow('c1', 'c.ts', '1:0-1:30', true),
      ],
      ambiguous: [],
      damaged: [],
    });
    expect(env.stale_nodes).toStrictEqual(['c1']);
    expect(env.not_ready?.code_files).toBe(1);
    const byId = await importers(source(P2), { path: 'pkg:npm/p9-id' });
    expect(resultOf(byId)).toMatchObject({ package: null, rows: [] });
  });

  it('a not-ready FILE makes even a page without its row partial', async () => {
    const env = await importers(source(P2), { path: 'pkg:npm/alias', limit: 1 });
    expect([env.stale_nodes, env.partial, env.not_ready?.code_files]).toStrictEqual([[], true, 1]);
  });

  it('a purl whose package has no data.purl falls back to its id', async () => {
    const env = await importers(source(PAYLOAD), { path: 'pkg:npm/bare' });
    expect(resultOf(env)).toMatchObject({ package: BARE_VIEW, total: 1 });
    expect(rowsOf(env).map((r) => r['import'])).toStrictEqual(['i6']);
  });

  it('pages: total and offset, the stale nodes of the page only, the cursor bound to the purl', async () => {
    const one = await importers(source(PAYLOAD), { path: CORE, limit: 1 });
    expect([
      resultOf(one)['total'],
      resultOf(one)['offset'],
      one.stale_nodes,
      one.partial,
    ]).toStrictEqual([3, 0, [], false]);
    const first = await importers(source(PAYLOAD), { path: CORE, limit: 2 });
    const next = await importers(source(PAYLOAD), {
      path: CORE,
      limit: 2,
      cursor: first.cursor ?? '',
    });
    expect([resultOf(next)['total'], resultOf(next)['offset'], next.truncated]).toStrictEqual([
      3,
      2,
      false,
    ]);
    const two = await importers(source(PAYLOAD), {
      path: CORE,
      limit: 2,
      cursor: one.cursor ?? '',
    });
    expect([two.stale_nodes, two.partial]).toStrictEqual([['i5'], true]);
    for (const path of ['pkg:npm/lodash', 'a.ts']) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const other = await importers(source(PAYLOAD), {
        path,
        limit: 2,
        cursor: first.cursor ?? '',
      });
      expect(other.error?.code).toBe('cursor-invalid');
    }
  });

  it('a purl is never refused as a path, and is echoed as given', async () => {
    for (const path of ['pkg:npm/../../x', 'pkg:npm//x']) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const env = await importers(source(PAYLOAD), { path });
      expect(env.error).toBeUndefined();
      expect(env.result).toStrictEqual({
        path,
        file: null,
        package: null,
        total: 0,
        offset: 0,
        rows: [],
        ambiguous: [],
        damaged: [],
      });
      expect([env.partial, env.stale_nodes]).toStrictEqual([false, []]);
    }
  });

  it('only a path that starts with pkg: is a purl', async () => {
    for (const path of ['pkg/a.ts', 'pkgs.ts']) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const env = await importers(source(PAYLOAD), { path });
      expect(Object.keys(resultOf(env))).not.toContain('package');
    }
  });

  it('failures on a purl, each under the state read first', async () => {
    const failed = await importers(
      stateSource(() => Promise.reject(new Error('socket closed'))),
      { path: CORE },
    );
    expect([failed.status, failed.error]).toStrictEqual([
      'indexing',
      { code: 'read-failed', message: 'socket closed' },
    ]);
    // oxlint-disable-next-line prefer-promise-reject-errors -- a non-Error rejection, on purpose
    const odd = await importers(
      stateSource(() => Promise.reject('down')),
      { path: CORE },
    );
    expect(odd.error).toStrictEqual({ code: 'read-failed', message: 'down' });
    const none = await importers(
      stateSource(() => Promise.resolve(null)),
      { path: CORE },
    );
    expect([none.status, none.error?.code]).toStrictEqual(['indexing', 'graph-unavailable']);
    const bad = await importers(source(PAYLOAD), { path: CORE, cursor: 'garbage' });
    expect(bad.error?.code).toBe('cursor-invalid');
  });
});

// graph_status's packages (U8b): read off this payload by packageStatusOf's doc comment.
const A = 'pkg:npm/%40x/a';
const B = 'pkg:npm/%40x/b';
const C = 'pkg:npm/%40x/c';
const OTHER = 'pkg:npm/other';
const ROOTPKG = 'pkg:npm/root';
const PY = 'pkg:pypi/core';
const pk = (purl: string, name: string, ecosystem: string): GraphNode => ({
  id: purl,
  type: 'PACKAGE',
  data: { purl, name, ecosystem },
});
const mf = (id: string, ecosystem: string, root?: string): GraphNode => ({
  id,
  type: 'MANIFEST',
  data: root === undefined ? { ecosystem } : { ecosystem, root },
});
const at = (id: string, file: string): GraphNode => ({ id, type: 'IMPORT', data: { file } });
const STATUS_PAYLOAD: GraphPayload = {
  seq: 3,
  nodes: [
    pk(A, '@x/a', 'npm'),
    pk(B, '@x/b', 'npm'),
    pk(C, '@x/c', 'npm'),
    pk(OTHER, 'other', 'npm'),
    pk(ROOTPKG, 'root', 'npm'),
    pk(PY, 'core', 'pypi'),
    pk('pkg:npm/lodash', 'lodash', 'npm'),
    pk('pkg:npm/zz', 'zz', 'npm'),
    mf('MR', 'npm', '.'),
    mf('MA', 'npm', 'libs/a'),
    mf('MB', 'npm', 'libs/b'),
    mf('MB2', 'npm', 'libs/b'), // the same root, later: MB governs
    mf('MC1', 'npm', 'libs/c'),
    mf('MC2', 'npm', 'libs/c2'),
    mf('MX', 'npm'), // no root: never a governor, never a root
    mf('MPA', 'pypi', 'libs/a/deep'), // another ecosystem: governs no npm import
    mf('MP', 'pypi', 'py'),
    at('i1', 'libs/a/x.ts'),
    at('i2', 'libs/a/y.ts'),
    at('i3', 'libs/b/z.ts'),
    at('i4', 'app.ts'),
    at('i5', 'libs/ab/w.ts'), // libs/a does not hold libs/ab
    at('i6', 'py/m.py'),
    at('i7', 'libs/a/q.ts'),
    { id: 'i8', type: 'IMPORT', data: {} }, // no file: an importer, never a coupling
    at('i9', 'libs/a/deep/k.ts'),
    at('i10', 'py/m.py'),
    at('i3', 'app.ts'), // a later node of i3's id is never read
  ],
  edges: [
    to('MR', ROOTPKG, 'DECLARES_PACKAGE'),
    to('MA', 'ghost', 'DECLARES_PACKAGE'), // no PACKAGE: MA's own package is A
    to('MA', A, 'DECLARES_PACKAGE'),
    to('MB', B, 'DECLARES_PACKAGE'),
    to('MB2', OTHER, 'DECLARES_PACKAGE'),
    to('MC2', C, 'DECLARES_PACKAGE'),
    to('MC1', C, 'DECLARES_PACKAGE'), // MC1 is first in node order: C's root
    to('MX', C, 'DECLARES_PACKAGE'),
    to('MP', PY, 'DECLARES_PACKAGE'),
    to('MPA', PY, 'DECLARES_PACKAGE'), // MPA is first in node order: PY's root
    to('i1', B),
    to('i2', B),
    to('i2', 'pkg:npm/lodash'), // external: no coupling
    to('i2', A), // its own package: no coupling
    to('i3', A),
    to('i4', A),
    to('i5', B),
    to('i6', A),
    to('i7', B),
    to('i7', B),
    to('i8', B),
    to('i9', B),
    to('i10', PY), // its own package
  ],
};

const fp = (purl: string, name: string, ecosystem: string, root: string | null, count: number) => ({
  purl,
  name,
  ecosystem,
  root,
  importers: count,
});

describe('packageStatusOf (graph_status packages, ND-17, U8b)', () => {
  it('first-party packages with their roots and importers, the external count, the coupling', () => {
    expect(packageStatusOf(STATUS_PAYLOAD)).toStrictEqual({
      first_party: [
        fp(A, '@x/a', 'npm', 'libs/a', 4),
        fp(B, '@x/b', 'npm', 'libs/b', 6),
        fp(C, '@x/c', 'npm', 'libs/c', 0),
        fp(OTHER, 'other', 'npm', 'libs/b', 0),
        fp(ROOTPKG, 'root', 'npm', '.', 0),
        fp(PY, 'core', 'pypi', 'libs/a/deep', 1),
      ],
      external: 2,
      coupling: [
        { from: A, to: B, imports: 4 },
        { from: ROOTPKG, to: A, imports: 2 },
        { from: B, to: A, imports: 1 },
        { from: ROOTPKG, to: B, imports: 1 },
      ],
    });
  });

  it('a payload with no package: nothing listed', () => {
    expect(packageStatusOf({ seq: 0, nodes: [], edges: [] })).toStrictEqual({
      first_party: [],
      external: 0,
      coupling: [],
    });
  });
});

// Round two (test review): node order against purl order, ids that are not purls, the coupling's
// tie-breaks, a manifest with two packages, no governor and no own package, roots that are null.
const Z = 'p:zzz'; // its purl is pkg:npm/aaa
const D = 'pkg:npm/d';
const E = 'pkg:npm/e';
const P3: GraphPayload = {
  seq: 4,
  nodes: [
    { id: Z, type: 'PACKAGE', data: { purl: 'pkg:npm/aaa', name: 'aaa', ecosystem: 'npm' } },
    pk(PY, 'core', 'pypi'),
    pk(ROOTPKG, 'root', 'npm'),
    pk(E, 'e', 'npm'),
    pk(D, 'd', 'npm'),
    pk(B, '@x/b', 'npm'),
    pk(A, '@x/a', 'npm'),
    { id: 'X', type: 'FILE', data: { path: 'x' } },
    mf('MR', 'npm', '.'),
    mf('MA', 'npm', 'libs/a'),
    mf('MB', 'npm', 'libs/b'),
    mf('MD', 'npm', 'libs/d'), // declares no PACKAGE: no own package, and no fallback to MR
    mf('MY', 'npm'), // no root, first to declare E: passed over for E's root
    mf('MZ', 'npm', 'libs/e'),
    mf('MP', 'pypi', 'py'),
    at('j1', 'app.ts'),
    at('j2', 'app.ts'),
    at('j3', 'libs/b/x.ts'),
    at('j4', 'app.ts'),
    at('j5', 'libs/a/y.ts'),
    at('j6', 'libs/d/x.ts'),
    at('j7', 'other/m.py'), // no pypi MANIFEST holds it
  ],
  edges: [
    to('MR', ROOTPKG, 'DECLARES_PACKAGE'),
    to('MA', A, 'DECLARES_PACKAGE'),
    to('MA', Z, 'DECLARES_PACKAGE'), // MA's own package is its first: A
    to('MB', B, 'DECLARES_PACKAGE'),
    to('MD', 'ghost', 'DECLARES_PACKAGE'),
    to('X', D, 'DECLARES_PACKAGE'), // first-party, declared by no MANIFEST: root null
    to('MY', E, 'DECLARES_PACKAGE'),
    to('MZ', E, 'DECLARES_PACKAGE'),
    to('MP', PY, 'DECLARES_PACKAGE'),
    to('j1', B),
    to('j2', A),
    to('j3', A),
    to('j4', Z),
    to('j5', B),
    to('j6', B),
    to('j7', PY),
  ],
};
const P3_STATUS = {
  first_party: [
    { purl: A, name: '@x/a', ecosystem: 'npm', root: 'libs/a', importers: 2 },
    { purl: B, name: '@x/b', ecosystem: 'npm', root: 'libs/b', importers: 3 },
    { purl: 'pkg:npm/aaa', name: 'aaa', ecosystem: 'npm', root: 'libs/a', importers: 1 },
    { purl: D, name: 'd', ecosystem: 'npm', root: null, importers: 0 },
    { purl: E, name: 'e', ecosystem: 'npm', root: 'libs/e', importers: 0 },
    { purl: ROOTPKG, name: 'root', ecosystem: 'npm', root: '.', importers: 0 },
    { purl: PY, name: 'core', ecosystem: 'pypi', root: 'py', importers: 1 },
  ],
  external: 0,
  coupling: [
    { from: A, to: B, imports: 1 },
    { from: B, to: A, imports: 1 },
    { from: ROOTPKG, to: A, imports: 1 },
    { from: ROOTPKG, to: B, imports: 1 },
    { from: ROOTPKG, to: 'pkg:npm/aaa', imports: 1 },
  ],
};

describe('packageStatusOf, round two (ND-17, U8b)', () => {
  it('purl order, purls not ids, tie-breaks by from then to, the first own package, nothing without one', () => {
    expect(packageStatusOf(P3)).toStrictEqual(P3_STATUS);
  });

  it('graph_status answers packages from its payload', async () => {
    const env = await graphStatus(source(P3));
    expect(resultOf(env)['packages']).toStrictEqual(P3_STATUS);
  });
});
