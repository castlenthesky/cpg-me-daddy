// file_outline (U10.1 part 1b.2, C-MCP I-18, I-19) over a fake source and a real temp workspace. The
// expected rows, their order (DECLARES pre-order; siblings by start line and column numerically,
// unparsable ranges last, then id), parents and depths are read off the hand-built payload below by
// outline.ts's doc; each FILE's revision_id is the sha256 of the bytes the test writes (04-schema).

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { FILE_OUTLINE_DEFAULT_LIMIT, fileOutline } from './outline';
import { tokensOf } from './page';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const SHAPE = 'class Shape:\n    side = 1\n';
const OTHER = 'X = 1\n';
const RAW = 'import os\n';
const OLD = 'old\n';
const NEW = 'new\n';

const S = 'src/shape.py';

let top = '';
let root = '';

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'cpg-mcp-outline-'));
  root = join(top, 'ws');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, S), SHAPE);
  await writeFile(join(root, 'src/other.py'), OTHER);
  await writeFile(join(root, 'src/raw.py'), RAW);
  await writeFile(join(root, 'src/edited.py'), NEW);
  await writeFile(join(root, 'src/new.py'), NEW);
  await symlink(join(root, S), join(root, 'link.py'));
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

function fileNode(path: string, data: Record<string, unknown>): GraphNode {
  return { id: `file:${path}`, type: 'FILE', data: { path, ...data } };
}

function decl(
  id: string,
  type: string,
  name: string,
  range: string | null,
  extra: Record<string, unknown> = {},
): GraphNode {
  return {
    id,
    type,
    data: { name, file: S, revision_id: sha(SHAPE), status: 'ready', range, ...extra },
  };
}

const declares = (source: string, target: string): GraphEdge => ({
  source,
  target,
  type: 'DECLARES',
});

const SHAPE_FILE = { language: 'python', status: 'ready', version: 2, loc: 40 };

const NODES: GraphNode[] = [
  fileNode(S, { ...SHAPE_FILE, revision_id: sha(SHAPE) }),
  fileNode('src/other.py', {
    language: 'python',
    status: 'ready',
    version: 1,
    revision_id: sha(OTHER),
  }),
  fileNode('src/raw.py', { language: 'python', revision_id: sha(RAW) }),
  fileNode('src/edited.py', {
    language: 'python',
    status: 'ready',
    version: 5,
    revision_id: sha(OLD),
  }),
  fileNode('src/removed.py', {
    language: 'python',
    status: 'ready',
    version: 1,
    revision_id: sha(OLD),
  }),
  fileNode('link.py', { language: 'python', status: 'ready', version: 1, revision_id: sha(SHAPE) }),
  // A child sharing its parent's start, with an id that sorts before the parent's.
  decl('z:mod', 'MODULE', 'src.shape', '1:0-40:0'),
  decl('a:helper', 'METHOD', 'helper', '1:0-3:10', { kind: 'function', signature: 'helper()' }),
  decl('c:Shape', 'TYPE_DECL', 'Shape', '5:0-20:0', {
    kind: 'class',
    exported: true,
    name_range: '5:6-5:11',
  }),
  decl('d:init', 'METHOD', '__init__', '6:4-8:0', { kind: 'constructor' }),
  decl('e:side', 'MEMBER', 'side', '7:8-7:20'),
  // Line 9 before line 10: numeric, not text, order.
  decl('f:reset', 'METHOD', 'reset', '9:4-9:30', { kind: 'method' }),
  // Behind its FILE: stale by the index's rule.
  decl('g:area', 'METHOD', 'area', '10:4-12:0', {
    kind: 'method',
    signature: 'area(self)',
    revision_id: sha(OLD),
  }),
  // area's child starts after its next sibling w: pre-order puts it first all the same.
  decl('h:inner', 'METHOD', 'inner', '11:8-11:30', { kind: 'function' }),
  decl('b:w', 'MEMBER', 'w', '11:2-11:9'),
  // One start position: by id.
  decl('t2', 'MEMBER', 't2', '15:0-15:4'),
  decl('t1', 'MEMBER', 't1', '15:0-15:4'),
  // One line, two columns: 4 before 10 (numeric), against id order and text order (round two).
  decl('a:col10', 'MEMBER', 'col10', '17:10-17:12'),
  decl('z:col4', 'MEMBER', 'col4', '17:4-17:6'),
  // One start: code-unit id order puts 'B' before 'a', where localeCompare would not (round two).
  decl('a:low', 'MEMBER', 'low', '18:0-18:1'),
  decl('B:up', 'MEMBER', 'up', '18:0-18:1'),
  // No parsable range: after every parsable one, by id.
  decl('y:norange', 'MEMBER', 'norange', null),
  decl('x:badrange', 'MEMBER', 'badrange', 'x'),
  // Roots: a parent in another file, and none at all.
  decl('j:orphan', 'METHOD', 'orphan', '30:0-31:0', { kind: 'function' }),
  decl('k:cross', 'METHOD', 'cross', '25:0-26:0', { kind: 'function' }),
  // Declared first by j:orphan, then by z:mod: once, under its index parent j:orphan (round two).
  decl('dup', 'METHOD', 'dup', '30:4-30:9', { kind: 'function' }),
  // A DECLARES cycle no root reaches, on lines before two roots: its trees come after every root's,
  // and the member that starts first (with the larger id) starts first (round two).
  decl('q:c1', 'METHOD', 'c1', '23:0-23:9', { kind: 'function' }),
  decl('r:c2', 'METHOD', 'c2', '22:0-22:9', { kind: 'function' }),
  // Not rows: another file's declaration, and nodes that are not declarations.
  {
    id: 'o:mod',
    type: 'MODULE',
    data: {
      name: 'src.other',
      file: 'src/other.py',
      revision_id: sha(OTHER),
      range: '1:0-1:5',
      status: 'ready',
    },
  },
  {
    id: 's:stmt',
    type: 'STATEMENT',
    data: { file: S, range: '2:4-2:12', revision_id: sha(SHAPE) },
  },
  { id: 'p:self', type: 'PARAM', data: { name: 'self', file: S, revision_id: sha(SHAPE) } },
  { id: 'sym:mod', type: 'SYMBOL', data: { fqn: '`src/shape.py`/' } },
  { id: 'sym:Shape', type: 'SYMBOL', data: { fqn: '`src/shape.py`/Shape#' } },
  // One declaration in each other file the freshness tests read.
  {
    id: 'm:edited',
    type: 'MODULE',
    data: {
      name: 'src.edited',
      file: 'src/edited.py',
      revision_id: sha(OLD),
      range: '1:0-1:3',
      status: 'ready',
    },
  },
  {
    id: 'm:removed',
    type: 'MODULE',
    data: {
      name: 'src.removed',
      file: 'src/removed.py',
      revision_id: sha(OLD),
      range: '1:0-1:3',
      status: 'ready',
    },
  },
  {
    id: 'm:link',
    type: 'MODULE',
    data: {
      name: 'link',
      file: 'link.py',
      revision_id: sha(SHAPE),
      range: '1:0-1:3',
      status: 'ready',
    },
  },
];

const EDGES: GraphEdge[] = [
  declares('z:mod', 'a:helper'),
  declares('z:mod', 'c:Shape'),
  declares('c:Shape', 'd:init'),
  declares('c:Shape', 'e:side'),
  declares('c:Shape', 'f:reset'),
  declares('c:Shape', 'g:area'),
  declares('g:area', 'h:inner'),
  declares('c:Shape', 'b:w'),
  declares('c:Shape', 't2'),
  declares('c:Shape', 't1'),
  declares('c:Shape', 'y:norange'),
  declares('c:Shape', 'x:badrange'),
  declares('c:Shape', 'a:col10'),
  declares('c:Shape', 'z:col4'),
  declares('c:Shape', 'a:low'),
  declares('c:Shape', 'B:up'),
  declares('j:orphan', 'dup'),
  declares('z:mod', 'dup'),
  declares('o:mod', 'k:cross'),
  declares('q:c1', 'r:c2'),
  declares('r:c2', 'q:c1'),
  declares('z:mod', 'p:self'),
  { source: 'z:mod', target: 'sym:mod', type: 'DEFINES' },
  { source: 'c:Shape', target: 'sym:Shape', type: 'DEFINES' },
];

const PAYLOAD: GraphPayload = { seq: -1, nodes: NODES, edges: EDGES };

interface Row {
  id: string;
  name: string;
  kind: string | null;
  fqn: string | null;
  range: string | null;
  name_range: string | null;
  signature: string | null;
  exported: boolean | null;
  status: string | null;
  stale: boolean;
  parent: string | null;
  depth: number;
}

function row(
  id: string,
  name: string,
  kind: string | null,
  range: string | null,
  parent: string | null,
  depth: number,
  extra: Partial<Row> = {},
): Row {
  return {
    id,
    name,
    kind,
    fqn: null,
    range,
    name_range: null,
    signature: null,
    exported: null,
    status: 'ready',
    stale: false,
    parent,
    depth,
    ...extra,
  };
}

const ORDER: readonly Row[] = [
  row('z:mod', 'src.shape', 'module', '1:0-40:0', null, 0, { fqn: '`src/shape.py`/' }),
  row('a:helper', 'helper', 'function', '1:0-3:10', 'z:mod', 1, { signature: 'helper()' }),
  row('c:Shape', 'Shape', 'class', '5:0-20:0', 'z:mod', 1, {
    fqn: '`src/shape.py`/Shape#',
    exported: true,
    name_range: '5:6-5:11',
  }),
  row('d:init', '__init__', 'constructor', '6:4-8:0', 'c:Shape', 2),
  row('e:side', 'side', 'member', '7:8-7:20', 'c:Shape', 2),
  row('f:reset', 'reset', 'method', '9:4-9:30', 'c:Shape', 2),
  row('g:area', 'area', 'method', '10:4-12:0', 'c:Shape', 2, {
    signature: 'area(self)',
    stale: true,
  }),
  row('h:inner', 'inner', 'function', '11:8-11:30', 'g:area', 3),
  row('b:w', 'w', 'member', '11:2-11:9', 'c:Shape', 2),
  row('t1', 't1', 'member', '15:0-15:4', 'c:Shape', 2),
  row('t2', 't2', 'member', '15:0-15:4', 'c:Shape', 2),
  row('z:col4', 'col4', 'member', '17:4-17:6', 'c:Shape', 2),
  row('a:col10', 'col10', 'member', '17:10-17:12', 'c:Shape', 2),
  row('B:up', 'up', 'member', '18:0-18:1', 'c:Shape', 2),
  row('a:low', 'low', 'member', '18:0-18:1', 'c:Shape', 2),
  row('x:badrange', 'badrange', 'member', 'x', 'c:Shape', 2),
  row('y:norange', 'norange', 'member', null, 'c:Shape', 2),
  row('k:cross', 'cross', 'function', '25:0-26:0', null, 0),
  row('j:orphan', 'orphan', 'function', '30:0-31:0', null, 0),
  row('dup', 'dup', 'function', '30:4-30:9', 'j:orphan', 1),
  row('r:c2', 'c2', 'function', '22:0-22:9', 'q:c1', 0),
  row('q:c1', 'c1', 'function', '23:0-23:9', 'r:c2', 1),
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function resultOf(env: Envelope): Record<string, unknown> {
  if (!isRecord(env.result)) throw new Error(`no result in ${JSON.stringify(env)}`);
  return env.result;
}

function idsOf(env: Envelope): string[] {
  const rows = resultOf(env)['rows'];
  return Array.isArray(rows) ? rows.map((r: unknown) => (isRecord(r) ? String(r['id']) : '')) : [];
}

describe('file_outline: rows', () => {
  it('lists the file declarations in DECLARES pre-order, with parent and depth', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: S });
    expect(env.error).toBeUndefined();
    expect(resultOf(env)).toStrictEqual({
      path: S,
      freshness: 'fresh',
      file: {
        ...SHAPE_FILE,
        syntax_error: null,
        unextracted: null,
        error_reason: null,
        stale_reason: null,
      },
      total: ORDER.length,
      offset: 0,
      rows: ORDER,
    });
    expect(env.truncated).toBe(false);
    expect(env.cursor).toBeNull();
  });

  it('names the stale rows when the disk holds the graph bytes', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: S });
    expect(env.status).toBe('ready');
    expect(env.stale_nodes).toStrictEqual(['g:area']);
    expect(env.partial).toBe(true);
  });

  it('is not partial for a fresh file with no stale row', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: 'src/other.py' });
    expect(resultOf(env)).toMatchObject({ freshness: 'fresh', total: 1 });
    expect(idsOf(env)).toStrictEqual(['o:mod']);
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(false);
  });

  it('takes an absolute path inside the workspace, or one with ./ and //', async () => {
    for (const path of [join(root, S), `./${S}`, 'src//shape.py']) {
      // oxlint-disable-next-line no-await-in-loop -- one call per spelling
      const env = await fileOutline(fixed(PAYLOAD), { path });
      expect(resultOf(env)['path']).toBe(S);
      expect(idsOf(env)).toStrictEqual(ORDER.map((r) => r.id));
    }
  });

  it('reports a code file the code tier never wrote: its facts, no row, partial', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: 'src/raw.py' });
    expect(resultOf(env)).toStrictEqual({
      path: 'src/raw.py',
      freshness: 'fresh',
      file: {
        language: 'python',
        status: null,
        syntax_error: null,
        unextracted: null,
        version: null,
        loc: null,
        error_reason: null,
        stale_reason: null,
      },
      total: 0,
      offset: 0,
      rows: [],
    });
    expect(env.error).toBeUndefined();
    // Sprint 90e (I-26): an unparsed FILE is not ready, so its empty outline is partial.
    expect(env.partial).toBe(true);
    expect(env.stale_nodes).toStrictEqual([]);
  });

  it('lists declarations the graph holds for a path it holds no FILE for, each stale', async () => {
    const ghost: GraphPayload = {
      seq: -1,
      nodes: [
        {
          id: 'g1',
          type: 'MODULE',
          data: {
            name: 'gone',
            file: 'src/gone.py',
            revision_id: 'R',
            range: '1:0-1:1',
            status: 'ready',
          },
        },
      ],
      edges: [],
    };
    const env = await fileOutline(fixed(ghost), { path: 'src/gone.py' });
    expect(resultOf(env)).toMatchObject({ freshness: 'absent', file: null, total: 1 });
    expect(idsOf(env)).toStrictEqual(['g1']);
    expect(env.stale_nodes).toStrictEqual(['g1']);
  });
});

describe('file_outline: freshness against the disk (I-19)', () => {
  it('is changed when the disk holds other bytes: every page row is stale, the row flags stay', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: 'src/edited.py' });
    expect(resultOf(env)).toMatchObject({
      freshness: 'changed',
      file: { language: 'python', status: 'ready', version: 5, loc: null },
    });
    expect(resultOf(env)['rows']).toMatchObject([{ id: 'm:edited', stale: false }]);
    expect(env.stale_nodes).toStrictEqual(['m:edited']);
    expect(env.partial).toBe(true);
  });

  it('is deleted when the disk holds nothing there', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: 'src/removed.py' });
    expect(resultOf(env)).toMatchObject({ freshness: 'deleted', total: 1 });
    expect(env.stale_nodes).toStrictEqual(['m:removed']);
  });

  it('is unreadable through a link, and vouches for no row', async () => {
    const env = await fileOutline(fixed(PAYLOAD), { path: 'link.py' });
    expect(resultOf(env)).toMatchObject({ freshness: 'unreadable', total: 1 });
    expect(env.stale_nodes).toStrictEqual(['m:link']);
    expect(env.partial).toBe(true);
  });

  it('is not-indexed for a file only the disk holds, and absent for one neither holds', async () => {
    const fresh = await fileOutline(fixed(PAYLOAD), { path: 'src/new.py' });
    expect(resultOf(fresh)).toStrictEqual({
      path: 'src/new.py',
      freshness: 'not-indexed',
      file: null,
      total: 0,
      offset: 0,
      rows: [],
    });
    const none = await fileOutline(fixed(PAYLOAD), { path: 'src/nowhere.py' });
    expect(resultOf(none)).toMatchObject({ freshness: 'absent', file: null, total: 0 });
    expect(none.error).toBeUndefined();
    expect(none.partial).toBe(false);
  });

  it('reads the disk after the graph', async () => {
    // The read writes the bytes the graph holds: a disk read made first would see the old ones.
    const late = 'src/late.py';
    await writeFile(join(root, late), OLD);
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode(late, { language: 'python', status: 'ready', version: 1, revision_id: sha(NEW) }),
      ],
      edges: [],
    };
    const p = probe(async () => {
      await writeFile(join(root, late), NEW);
      return payload;
    });
    const env = await fileOutline(p.source, { path: late });
    expect(resultOf(env)['freshness']).toBe('fresh');
  });
});

describe('file_outline: paging', () => {
  it('continues with the cursor however the same path is spelled; stale_nodes are the page rows', async () => {
    const first = await fileOutline(fixed(PAYLOAD), { path: S, limit: 5 });
    expect(idsOf(first)).toStrictEqual(ORDER.slice(0, 5).map((r) => r.id));
    expect(resultOf(first)).toMatchObject({ total: ORDER.length, offset: 0 });
    expect(first.truncated).toBe(true);
    expect(first.stale_nodes).toStrictEqual([]);
    const second = await fileOutline(fixed(PAYLOAD), {
      path: join(root, S),
      limit: 5,
      cursor: String(first.cursor),
    });
    expect(second.error).toBeUndefined();
    expect(idsOf(second)).toStrictEqual(ORDER.slice(5, 10).map((r) => r.id));
    expect(resultOf(second)).toMatchObject({ offset: 5 });
    expect(second.stale_nodes).toStrictEqual(['g:area']);
  });

  it('continues a cursor at another limit, or none: limit is not one of the arguments (round two)', async () => {
    const first = await fileOutline(fixed(PAYLOAD), { path: S, limit: 5 });
    const three = await fileOutline(fixed(PAYLOAD), {
      path: S,
      limit: 3,
      cursor: String(first.cursor),
    });
    expect(three.error).toBeUndefined();
    expect(idsOf(three)).toStrictEqual(ORDER.slice(5, 8).map((r) => r.id));
    const rest = await fileOutline(fixed(PAYLOAD), { path: S, cursor: String(first.cursor) });
    expect(rest.error).toBeUndefined();
    expect(idsOf(rest)).toStrictEqual(ORDER.slice(5).map((r) => r.id));
    expect(rest.truncated).toBe(false);
  });

  it('refuses a cursor made for another file as cursor-invalid', async () => {
    const first = await fileOutline(fixed(PAYLOAD), { path: S, limit: 5 });
    const env = await fileOutline(fixed(PAYLOAD), {
      path: 'src/other.py',
      cursor: String(first.cursor),
    });
    expect(env.error?.code).toBe('cursor-invalid');
    expect(env.result).toBeNull();
  });

  it('refuses a cursor whose outline changed as cursor-stale', async () => {
    const first = await fileOutline(fixed(PAYLOAD), { path: S, limit: 5 });
    const grown: GraphPayload = {
      seq: -1,
      nodes: [...NODES, decl('n:new', 'METHOD', 'added', '2:0-2:9')],
      edges: [...EDGES, declares('z:mod', 'n:new')],
    };
    const env = await fileOutline(fixed(grown), {
      path: S,
      limit: 5,
      cursor: String(first.cursor),
    });
    expect(env.error?.code).toBe('cursor-stale');
    expect(env.status).toBe('ready');
  });

  it(`pages ${String(FILE_OUTLINE_DEFAULT_LIMIT)} rows by default`, async () => {
    expect(FILE_OUTLINE_DEFAULT_LIMIT).toBe(100);
    const many: GraphPayload = {
      seq: -1,
      nodes: Array.from({ length: 101 }, (_, i) => ({
        id: `m${String(i).padStart(3, '0')}`,
        type: 'MEMBER',
        data: { name: 'v', file: 'src/big.py', range: `${String(i + 1)}:0-${String(i + 1)}:1` },
      })),
      edges: [],
    };
    const env = await fileOutline(fixed(many), { path: 'src/big.py' });
    expect(idsOf(env)).toHaveLength(100);
    expect(resultOf(env)['total']).toBe(101);
    expect(env.truncated).toBe(true);
    // Not fresh (absent): stale_nodes are this page's rows, not the whole answer's (round two).
    expect(resultOf(env)['freshness']).toBe('absent');
    expect(env.stale_nodes).toStrictEqual(idsOf(env));
  });

  it('cuts a page at the default token budget', async () => {
    const wide: GraphPayload = {
      seq: -1,
      nodes: Array.from({ length: 12 }, (_, i) => ({
        id: `w${String(i).padStart(2, '0')}`,
        type: 'METHOD',
        data: {
          name: `f${String(i)}`,
          file: 'src/wide.py',
          range: `${String(i + 1)}:0-${String(i + 1)}:1`,
          signature: 's'.repeat(3000),
        },
      })),
      edges: [],
    };
    const first = await fileOutline(fixed(wide), { path: 'src/wide.py' });
    const rows = resultOf(first)['rows'];
    expect(Array.isArray(rows)).toBe(true);
    const taken = Array.isArray(rows) ? rows : [];
    expect(taken.length).toBeGreaterThan(0);
    expect(taken.length).toBeLessThan(12);
    const used = taken.reduce((sum: number, r: unknown) => sum + tokensOf(r), 0);
    expect(used).toBeLessThanOrEqual(8000);
    const next = await fileOutline(fixed(wide), {
      path: 'src/wide.py',
      cursor: String(first.cursor),
    });
    const after = resultOf(next)['rows'];
    const head: unknown = Array.isArray(after) ? after[0] : undefined;
    expect(used + tokensOf(head)).toBeGreaterThan(8000);
  });
});

describe('file_outline: failures and the state', () => {
  it('refuses a path outside the workspace as invalid-path, before any read', async () => {
    for (const path of ['../x.py', '/elsewhere/x.py', 'src/../../x.py', '.']) {
      const p = probe(
        () => Promise.resolve(PAYLOAD),
        () => status('indexing'),
      );
      // oxlint-disable-next-line no-await-in-loop -- one call per path
      const env = await fileOutline(p.source, { path });
      expect(env.status).toBe('indexing');
      expect(env.error).toStrictEqual({
        code: 'invalid-path',
        message: `not a path inside the workspace: ${path}`,
      });
      expect(env.result).toBeNull();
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
    const env = await fileOutline(p.source, { path: S });
    expect(env.status).toBe('indexing');
    expect(env.error).toStrictEqual({ code: 'read-failed', message: 'socket closed' });
    const odd = probe(() => Promise.reject(42));
    expect((await fileOutline(odd.source, { path: S })).error).toStrictEqual({
      code: 'read-failed',
      message: '42',
    });
  });

  it('is graph-unavailable when no graph is open, never an empty outline', async () => {
    const starting = probe(
      () => Promise.resolve(null),
      () => status('starting'),
    );
    expect(await fileOutline(starting.source, { path: S })).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    const failed = probe(
      () => Promise.resolve(null),
      () => status('error', 'cannot connect'),
    );
    expect((await fileOutline(failed.source, { path: S })).error).toStrictEqual({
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
    const env = await fileOutline(p.source, { path: S });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(p.calls.status).toBe(1);
    expect(p.calls.read).toBe(1);
  });

  it('builds the index once per payload: a second outline reads no node again', async () => {
    let reads = 0;
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return NODES;
      },
      get edges() {
        reads += 1;
        return EDGES;
      },
    };
    await fileOutline(fixed(counted), { path: S });
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    await fileOutline(fixed(counted), { path: 'src/other.py' });
    expect(reads).toBe(afterFirst);
  });
});

// Sprint 90e (controller decision 265; C-MCP I-26): a FILE that is not ready. An error FILE holds no
// code (C-STORE INV-26: the error replace-file removes it, and loc with it); error_reason is
// `<code>: <message>`, with `; remedy: <remedy>` for a parser that could not load (04-schema,
// decision 258). Expected values are read off these hand-built graphs by outline.ts's doc.

const BROKEN = 'def broken(:\n';
const HELD = 'def f():\n    pass\n';
const NOTES = 'notes\n';
const BROKEN_PATH = 'src/broken.py';
const HELD_PATH = 'src/held.py';
const REASON =
  'runtime-unavailable: the native parser could not load; remedy: reinstall cpg: its native parser ships for linux-x64 only';

const brokenFile = fileNode(BROKEN_PATH, {
  language: 'python',
  status: 'error',
  error_reason: REASON,
  version: 3,
  revision_id: sha(BROKEN),
});

/** src/held.py's FILE with `data`, and the two declarations it holds, both fresh and ready. */
function heldGraph(data: Record<string, unknown>): GraphPayload {
  const own = { file: HELD_PATH, revision_id: sha(HELD), status: 'ready' };
  return {
    seq: -1,
    nodes: [
      fileNode(HELD_PATH, { language: 'python', version: 2, revision_id: sha(HELD), ...data }),
      { id: 'h:mod', type: 'MODULE', data: { name: 'held', range: '1:0-3:0', ...own } },
      {
        id: 'h:f',
        type: 'METHOD',
        data: { name: 'f', kind: 'function', range: '1:0-2:8', ...own },
      },
    ],
    edges: [declares('h:mod', 'h:f')],
  };
}

describe('file_outline: a FILE that is not ready (sprint 90e)', () => {
  beforeAll(async () => {
    await writeFile(join(root, BROKEN_PATH), BROKEN);
    await writeFile(join(root, HELD_PATH), HELD);
    await writeFile(join(root, 'src/notes.txt'), NOTES);
  });

  it('answers an error FILE with its status and error_reason, partial: never an empty whole outline', async () => {
    const payload: GraphPayload = { seq: -1, nodes: [...NODES, brokenFile], edges: EDGES };
    const env = await fileOutline(fixed(payload), { path: BROKEN_PATH });
    // The envelope's status is the graph's state, not the FILE's; no not_ready key: file says why.
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        path: BROKEN_PATH,
        freshness: 'fresh',
        file: {
          language: 'python',
          status: 'error',
          syntax_error: null,
          unextracted: null,
          version: 3,
          loc: null,
          error_reason: REASON,
          stale_reason: null,
        },
        total: 0,
        offset: 0,
        rows: [],
      },
    });
  });

  it('keeps the graph state as the envelope status for an error FILE while indexing', async () => {
    const payload: GraphPayload = { seq: -1, nodes: [brokenFile], edges: [] };
    const source = probe(
      () => Promise.resolve(payload),
      () => status('indexing'),
    ).source;
    const env = await fileOutline(source, { path: BROKEN_PATH });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(resultOf(env)['file']).toMatchObject({ status: 'error', error_reason: REASON });
  });

  it('names every row stale for an error FILE that still holds declarations', async () => {
    // No store leaves code under an error FILE (INV-26); if a graph does, none of it is vouched for.
    const env = await fileOutline(
      fixed(heldGraph({ status: 'error', error_reason: 'internal: x' })),
      {
        path: HELD_PATH,
      },
    );
    expect(idsOf(env)).toStrictEqual(['h:mod', 'h:f']);
    expect(resultOf(env)['rows']).toMatchObject([
      { id: 'h:mod', stale: false },
      { id: 'h:f', stale: false },
    ]);
    expect(env.stale_nodes).toStrictEqual(['h:mod', 'h:f']);
    expect(env.partial).toBe(true);
    expect(resultOf(env)['file']).toStrictEqual({
      language: 'python',
      status: 'error',
      syntax_error: null,
      unextracted: null,
      version: 2,
      loc: null,
      error_reason: 'internal: x',
      stale_reason: null,
    });
  });

  it.each(['indexing', 'stale'])(
    'treats a FILE whose status is %s as not ready: every row stale, partial',
    async (fileStatus) => {
      const env = await fileOutline(fixed(heldGraph({ status: fileStatus })), { path: HELD_PATH });
      expect(resultOf(env)).toMatchObject({
        freshness: 'fresh',
        file: { status: fileStatus, error_reason: null, stale_reason: null },
        total: 2,
      });
      expect(env.stale_nodes).toStrictEqual(['h:mod', 'h:f']);
      expect(env.partial).toBe(true);
    },
  );

  // Sprint 90h (decision 264; 04-schema FILE.stale_reason): a stale FILE says which saves left it so.
  it('answers a stale FILE with its stale_reason: every row stale, partial, no not_ready key', async () => {
    const reason = 'file:src/base.py, file:src/util.py';
    const env = await fileOutline(fixed(heldGraph({ status: 'stale', stale_reason: reason })), {
      path: HELD_PATH,
    });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['h:mod', 'h:f'],
      truncated: false,
      cursor: null,
      result: {
        path: HELD_PATH,
        freshness: 'fresh',
        file: {
          language: 'python',
          status: 'stale',
          syntax_error: null,
          unextracted: null,
          version: 2,
          loc: null,
          error_reason: null,
          stale_reason: reason,
        },
        total: 2,
        offset: 0,
        rows: resultOf(env)['rows'],
      },
    });
    expect(idsOf(env)).toStrictEqual(['h:mod', 'h:f']);
  });

  it('is whole for a ready FILE, and reports an error_reason it holds as held', async () => {
    const env = await fileOutline(
      fixed(heldGraph({ status: 'ready', error_reason: 'held over' })),
      {
        path: HELD_PATH,
      },
    );
    expect(resultOf(env)['file']).toStrictEqual({
      language: 'python',
      status: 'ready',
      syntax_error: null,
      unextracted: null,
      version: 2,
      loc: null,
      error_reason: 'held over',
      stale_reason: null,
    });
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(false);
  });

  it('is whole for a file no grammar claims: no language and no status is no code FILE', async () => {
    const notes: GraphPayload = {
      seq: -1,
      nodes: [fileNode('src/notes.txt', { revision_id: sha(NOTES) })],
      edges: [],
    };
    const env = await fileOutline(fixed(notes), { path: 'src/notes.txt' });
    expect(resultOf(env)).toStrictEqual({
      path: 'src/notes.txt',
      freshness: 'fresh',
      file: {
        language: null,
        status: null,
        syntax_error: null,
        unextracted: null,
        version: null,
        loc: null,
        error_reason: null,
        stale_reason: null,
      },
      total: 0,
      offset: 0,
      rows: [],
    });
    expect(env.partial).toBe(false);
  });

  it('is not made partial by another FILE that is not ready: the outline reads one file', async () => {
    const payload: GraphPayload = { seq: -1, nodes: [...NODES, brokenFile], edges: EDGES };
    const env = await fileOutline(fixed(payload), { path: 'src/other.py' });
    expect(idsOf(env)).toStrictEqual(['o:mod']);
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(false);
    expect('not_ready' in env).toBe(false);
  });
});

// L5f (decisions 328b, 328c; R9): a FILE holding a syntax_error is not ready whatever its status, so
// file_outline marks every row stale and the answer partial, as it does for any FILE not ready.
/** The keys of a value, in order; [] when it is not an object (L5f, R11's key order). */
const keysOf = (value: unknown): string[] =>
  typeof value === 'object' && value !== null ? Object.keys(value) : [];

/** file_outline's `file` for src/held.py, its FILE ready with `data` added. */
async function fileOf(data: Record<string, unknown>): Promise<unknown> {
  const env = await fileOutline(fixed(heldGraph({ status: 'ready', ...data })), {
    path: HELD_PATH,
  });
  return resultOf(env)['file'];
}

describe('file_outline: a damaged FILE (L5f)', () => {
  beforeAll(async () => {
    await writeFile(join(root, HELD_PATH), HELD);
  });

  it('a ready FILE with a syntax_error: every row in stale_nodes, partial', async () => {
    const env = await fileOutline(
      fixed(heldGraph({ status: 'ready', syntax_error: '2:4 error' })),
      {
        path: HELD_PATH,
      },
    );
    expect(env.error).toBeUndefined();
    expect(idsOf(env)).toStrictEqual(['h:mod', 'h:f']);
    expect(env.stale_nodes).toStrictEqual(['h:mod', 'h:f']);
    expect(env.partial).toBe(true);
  });

  it('a ready FILE with unextracted: printed, and every row stale (loop 13 decision 630)', async () => {
    const env = await fileOutline(
      fixed(heldGraph({ status: 'ready', unextracted: ['bases', 'calls'] })),
      { path: HELD_PATH },
    );
    expect(resultOf(env)['file']).toMatchObject({
      status: 'ready',
      syntax_error: null,
      unextracted: ['bases', 'calls'],
    });
    expect([env.stale_nodes, env.partial]).toStrictEqual([['h:mod', 'h:f'], true]);
  });

  it('a guard: the same FILE without one is whole', async () => {
    const env = await fileOutline(fixed(heldGraph({ status: 'ready' })), { path: HELD_PATH });
    expect([env.stale_nodes, env.partial]).toStrictEqual([[], false]);
  });

  // Controller decision 328d (R11; owner decision 328: damage is never silent): the `file` object
  // carries syntax_error right after status, data.syntax_error when a string, else null.
  it('shows the syntax_error in file right after status; null for a clean or non-string one', async () => {
    const damagedFile = await fileOf({ syntax_error: '2:4 error' });
    expect(damagedFile).toStrictEqual({
      language: 'python',
      status: 'ready',
      syntax_error: '2:4 error',
      unextracted: null,
      version: 2,
      loc: null,
      error_reason: null,
      stale_reason: null,
    });
    expect(keysOf(damagedFile)).toStrictEqual([
      'language',
      'status',
      'syntax_error',
      'unextracted',
      'version',
      'loc',
      'error_reason',
      'stale_reason',
    ]);
    expect(await fileOf({})).toMatchObject({ status: 'ready', syntax_error: null });
    expect(await fileOf({ syntax_error: 4 })).toMatchObject({ syntax_error: null });
  });
});
