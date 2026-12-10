// Schema version 15 (ND-17, U8a): packages in the imports and importers tools. Expected values are read
// off the payload below by packages.ts's, imports.ts's and importers.ts's doc comments. Never from
// running code.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { importers } from './importers';
import { imports } from './imports';
import { packageIndexOf } from './packages';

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
