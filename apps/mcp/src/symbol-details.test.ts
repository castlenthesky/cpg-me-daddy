// symbol_details (U10.1 part 2a, sprint 90g, C-MCP I-28) over a fake source and a real temp workspace.
// Every expected value is read off the hand-built payload below by symbol-details.ts's doc, calls.ts's
// resolveTarget, outline.ts's compareSiblings, 04-schema (PARAM has no status; a node is stale when its
// revision_id differs from its FILE's) and C-MCP I-26 to I-28; each FILE's revision_id is the sha256
// of the bytes the test writes. None comes from running code.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { SYMBOL_DETAILS_DEFAULT_LIMIT, symbolDetails } from './symbol-details';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const SHAPE = 'class Shape:\n    side = 1\n';
const OLD = 'old\n';
const NEW = 'new\n';
const BROKEN = 'def left(:\n';
const RAW = 'def raw(): pass\n';
const HELD = 'def held(): pass\n';
const STALE = 'def kept(): pass\n';
const STALE_REASON = 'file:src/base.py, file:src/shape.py';
const SECRET = 'secret\n';

const S = 'src/shape.py';
const NOT_READY_SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

let top = '';
let root = '';

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'cpg-mcp-details-'));
  root = join(top, 'ws');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, S), SHAPE);
  await writeFile(join(root, 'src/edited.py'), NEW);
  await writeFile(join(root, 'src/broken.py'), BROKEN);
  await writeFile(join(root, 'src/raw.py'), RAW);
  await writeFile(join(root, 'src/held.py'), HELD);
  await writeFile(join(root, 'src/stale.py'), STALE);
  // Outside the workspace, with the bytes the graph's '../outside.py' FILE claims.
  await writeFile(join(top, 'outside.py'), SECRET);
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

const fileNode = (path: string, data: Record<string, unknown>): GraphNode => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, ...data },
});

/** A declaration node of `file`, ready, holding `revision` (the file's own by default). */
function decl(
  id: string,
  type: string,
  name: string,
  range: string | null,
  extra: Record<string, unknown> = {},
  file = S,
  revision = sha(SHAPE),
): GraphNode {
  return {
    id,
    type,
    data: { name, file, revision_id: revision, status: 'ready', range, ...extra },
  };
}

function param(
  id: string,
  data: Record<string, unknown>,
  file = S,
  revision = sha(SHAPE),
): GraphNode {
  return { id, type: 'PARAM', data: { file, revision_id: revision, ...data } };
}

const edge = (type: string, source: string, target: string): GraphEdge => ({
  source,
  target,
  type,
});

const sym = (id: string, fqn: string): GraphNode => ({ id, type: 'SYMBOL', data: { fqn } });

const SHAPE_FQN = '`src/shape.py`/Shape#';
const AREA_FQN = '`src/shape.py`/Shape#area().';

const NODES: GraphNode[] = [
  fileNode(S, {
    language: 'python',
    status: 'ready',
    version: 3,
    loc: 12,
    revision_id: sha(SHAPE),
  }),
  fileNode('src/edited.py', {
    language: 'python',
    status: 'ready',
    version: 2,
    loc: 4,
    revision_id: sha(OLD),
  }),
  fileNode('src/broken.py', {
    language: 'python',
    status: 'error',
    error_reason: 'no-tree: the parser gave no tree',
    version: 5,
    revision_id: sha(BROKEN),
  }),
  // Unparsed (I-21): a language and no status.
  fileNode('src/raw.py', { language: 'python', revision_id: sha(RAW) }),
  fileNode('src/held.py', { language: 'python', status: 'indexing', revision_id: sha(HELD) }),
  // Stale (sprint 90h, decision 264): its code is held but not recomputed since the saves it names.
  fileNode('src/stale.py', {
    language: 'python',
    status: 'stale',
    stale_reason: STALE_REASON,
    version: 4,
    revision_id: sha(STALE),
  }),
  // A FILE at a path that is not a workspace path, whose bytes sit outside the root.
  fileNode('../outside.py', { language: 'python', status: 'ready', revision_id: sha(SECRET) }),
  fileNode('src/gone.py', { language: 'python', status: 'ready', revision_id: sha(OLD) }),
  // A ready FILE that holds no revision: every PARAM at it is stale.
  fileNode('src/norev.py', { language: 'python', status: 'ready' }),

  decl('m:shape', 'MODULE', 'src.shape', '1:0-12:0'),
  decl('t:Shape', 'TYPE_DECL', 'Shape', '1:0-11:0', {
    kind: 'class',
    exported: true,
    docstring_head: 'A shape.',
    structural: false,
  }),
  // Shape's members, in payload order unlike their order: by line then column numerically, then id,
  // a null range last.
  decl('y:nopos', 'METHOD', 'nopos', null, { kind: 'method' }, S, sha(OLD)),
  decl('e:tie', 'METHOD', 'tie', '11:0-11:5', { kind: 'method' }),
  decl('a:area', 'METHOD', 'area', '10:4-11:0', {
    kind: 'method',
    signature: 'area(self, scale: int = 2, *rest)',
    exported: true,
    async: false,
    name_range: '10:8-10:12',
    // Not a schema property: a key the graph holds is still a property (code-unit order traps).
    nameZ: 'trap',
  }),
  decl('c:corner', 'METHOD', 'corner', '9:4-9:20', { kind: 'method', signature: 'corner(how)' }),
  decl('b:side', 'MEMBER', 'side', '2:10-2:14', { type_text: 'int' }),
  decl('d:tie', 'METHOD', 'tie', '11:0-11:5', { kind: 'method' }),
  decl('z:early', 'METHOD', 'early', '2:4-2:9', { kind: 'method', signature: 'early(self)' }),
  // area's own member, not Shape's.
  decl('g:inner', 'METHOD', 'inner', '10:8-10:30', {
    kind: 'function',
    signature: 'inner()',
    exported: false,
  }),
  { id: 'imp', type: 'IMPORT', data: { file: S, revision_id: sha(SHAPE), source_text: 'os' } },
  // nopos's own parameters and members, in payload order unlike their order. y:norev holds no
  // revision, and no string name, default or range; y:nullfile holds no revision, at a FILE that
  // holds none; y:pa and y:pz have no ordinal.
  param('y:pz', { name: 'z', ordinal: null }),
  { id: 'y:nullfile', type: 'PARAM', data: { file: 'src/norev.py', name: 'w', ordinal: 2 } },
  param('y:pa', { name: 'a' }),
  {
    id: 'y:norev',
    type: 'PARAM',
    data: { file: S, name: 7, ordinal: 1, type_text: 'T', default: 0, range: 12 },
  },
  param('y:p0', { name: 'self', ordinal: 0 }),
  decl('y:ok', 'METHOD', 'ok', '21:4-21:9', { kind: 'method' }),
  decl('y:sub', 'METHOD', 'sub', '20:4-20:9', { kind: 'method' }, S, sha(OLD)),
  // A later node with nopos's id: nopos's properties are the first node's data, not this one's.
  { id: 'y:nopos', type: 'NOTE', data: { name: 'dup', file: S } },

  // area's parameters, in payload order unlike their order: by ordinal numerically, then id, a
  // missing ordinal last.
  param('p4', { name: 'twin', ordinal: 2 }),
  param('p9', { name: 'odd', ordinal: '1' }),
  param('p0', { name: 'rest', ordinal: 10, type_text: 5, range: '10:35-10:40' }),
  param('p2', { name: 'scale', ordinal: 2, type_text: 'int', default: '2', range: '10:19-10:33' }),
  param('p3', { name: 'self', ordinal: 0, range: '10:13-10:17' }),
  // corner's: one behind its file, one with no file.
  param('q:old', { name: 'how', ordinal: 0 }, S, sha(OLD)),
  { id: 'q:nofile', type: 'PARAM', data: { name: 'more', ordinal: 1, revision_id: sha(SHAPE) } },

  // edited.py: the graph holds the old bytes; the disk holds new ones.
  decl('ed:fn', 'METHOD', 'fn', '1:0-3:0', { kind: 'function' }, 'src/edited.py', sha(OLD)),
  decl('ed:sub2', 'METHOD', 'sub2', '3:4-3:9', {}, 'src/edited.py', sha(OLD)),
  decl('ed:sub1', 'METHOD', 'sub1', '2:4-2:9', {}, 'src/edited.py', sha(OLD)),
  param('ed:p2', { name: 'b', ordinal: 1 }, 'src/edited.py', sha(OLD)),
  param('ed:p1', { name: 'a', ordinal: 0 }, 'src/edited.py', sha(OLD)),

  // broken.py: an error FILE still holding nodes (no store leaves them; C-STORE INV-26), each with
  // its FILE's revision, so each is stale by no rule but the FILE's status.
  decl('k:left', 'METHOD', 'left', '1:0-1:9', { kind: 'function' }, 'src/broken.py', sha(BROKEN)),
  decl('k:sub', 'METHOD', 'sub', '1:4-1:8', {}, 'src/broken.py', sha(BROKEN)),
  param('k:p', { name: 'x', ordinal: 0 }, 'src/broken.py', sha(BROKEN)),

  decl('r:fn', 'METHOD', 'raw', '1:0-1:15', {}, 'src/raw.py', sha(RAW)),
  decl('hd:fn', 'METHOD', 'held', '1:0-1:16', {}, 'src/held.py', sha(HELD)),
  decl('st:fn', 'METHOD', 'kept', '1:0-1:16', {}, 'src/stale.py', sha(STALE)),
  decl('o:fn', 'METHOD', 'out', '1:0-1:9', {}, '../outside.py', sha(SECRET)),
  decl('gn:fn', 'METHOD', 'gone', '1:0-1:9', {}, 'src/gone.py', sha(OLD)),
  decl('nf:fn', 'METHOD', 'nofile', '1:0-1:9', {}, 'src/nofile.py', sha(OLD)),

  sym('sym:Shape', SHAPE_FQN),
  sym('sym:area', AREA_FQN),
  // A re-export of Shape.
  sym('sym:reexp', '`src/pkg.py`/Shape#'),
  // An external symbol, and a workspace one no declaration defines.
  sym('sym:ext', 'site:node`console.log().'),
  sym('sym:lost', '`src/broken.py`/lost().'),
  // A SYMBOL Shape defines whose fqn is side's id: the id names side (resolveTarget).
  sym('sym:trick', 'b:side'),
];

const EDGES: GraphEdge[] = [
  edge('DECLARES', 'm:shape', 't:Shape'),
  ...['y:nopos', 'e:tie', 'a:area', 'c:corner', 'b:side', 'd:tie', 'z:early'].map((m) =>
    edge('DECLARES', 't:Shape', m),
  ),
  edge('DECLARES', 'a:area', 'g:inner'),
  // A repeated edge, a self-loop, and a second parent for corner after its first: index.parents
  // keeps the first DECLARES edge into each declaration and no self-loop, so none adds a member.
  edge('DECLARES', 't:Shape', 'b:side'),
  edge('DECLARES', 'a:area', 'a:area'),
  edge('DECLARES', 'a:area', 'c:corner'),
  // An IMPORT is no declaration, so no member.
  edge('DECLARES', 't:Shape', 'imp'),
  edge('HAS_PARAM', 'a:area', 'p4'),
  edge('HAS_PARAM', 'a:area', 'p9'),
  edge('HAS_PARAM', 'a:area', 'p0'),
  edge('HAS_PARAM', 'a:area', 'p2'),
  edge('HAS_PARAM', 'a:area', 'p3'),
  // Once each; not a PARAM; no node at all.
  edge('HAS_PARAM', 'a:area', 'p2'),
  edge('HAS_PARAM', 'a:area', 'b:side'),
  edge('HAS_PARAM', 'a:area', 'ghost'),
  edge('HAS_PARAM', 'c:corner', 'q:old'),
  edge('HAS_PARAM', 'c:corner', 'q:nofile'),
  edge('DECLARES', 'ed:fn', 'ed:sub2'),
  edge('DECLARES', 'ed:fn', 'ed:sub1'),
  edge('HAS_PARAM', 'ed:fn', 'ed:p2'),
  edge('HAS_PARAM', 'ed:fn', 'ed:p1'),
  edge('DECLARES', 'k:left', 'k:sub'),
  edge('HAS_PARAM', 'k:left', 'k:p'),
  edge('HAS_PARAM', 'y:nopos', 'y:pz'),
  edge('HAS_PARAM', 'y:nopos', 'y:nullfile'),
  edge('HAS_PARAM', 'y:nopos', 'y:pa'),
  edge('HAS_PARAM', 'y:nopos', 'y:norev'),
  edge('HAS_PARAM', 'y:nopos', 'y:p0'),
  edge('DECLARES', 'y:nopos', 'y:ok'),
  edge('DECLARES', 'y:nopos', 'y:sub'),
  edge('DEFINES', 't:Shape', 'sym:Shape'),
  edge('DEFINES', 'a:area', 'sym:area'),
  // After Shape's own DEFINES: Shape's fqn and SYMBOL stay sym:Shape's.
  edge('DEFINES', 't:Shape', 'sym:trick'),
  edge('ALIAS_OF', 'sym:reexp', 'sym:Shape'),
];

const GRAPH: GraphPayload = { seq: -1, nodes: NODES, edges: EDGES };

// Four code FILEs are not ready (broken: error; raw: unparsed; held: indexing; stale: stale).
const NOT_READY = { code_files: 4, see: NOT_READY_SEE };

// The same graph with every FILE ready: those three, and their nodes, left out.
const NOT_READY_FILES = new Set(['src/broken.py', 'src/raw.py', 'src/held.py', 'src/stale.py']);
const READY_GRAPH: GraphPayload = {
  seq: -1,
  nodes: NODES.filter((n) => {
    const at = n.type === 'FILE' ? n.data?.['path'] : n.data?.['file'];
    return typeof at !== 'string' || !NOT_READY_FILES.has(at);
  }),
  edges: EDGES,
};

const SHAPE_FILE = {
  language: 'python',
  status: 'ready',
  version: 3,
  loc: 12,
  error_reason: null,
  stale_reason: null,
};

const SHAPE_TARGET = { id: 't:Shape', name: 'Shape', kind: 'class', fqn: SHAPE_FQN, file: S };

/** A member row: the Declaration's fields of those names. */
function member(
  id: string,
  name: string,
  kind: string | null,
  range: string | null,
  more: { fqn?: string; signature?: string; exported?: boolean; stale?: boolean } = {},
) {
  return {
    id,
    name,
    kind,
    fqn: more.fqn ?? null,
    range,
    name_range: null,
    signature: more.signature ?? null,
    exported: more.exported ?? null,
    status: 'ready',
    stale: more.stale ?? false,
  };
}

const SHAPE_MEMBERS = [
  member('z:early', 'early', 'method', '2:4-2:9', { signature: 'early(self)' }),
  member('b:side', 'side', 'member', '2:10-2:14'),
  member('c:corner', 'corner', 'method', '9:4-9:20', { signature: 'corner(how)' }),
  {
    ...member('a:area', 'area', 'method', '10:4-11:0', {
      fqn: AREA_FQN,
      signature: 'area(self, scale: int = 2, *rest)',
      exported: true,
    }),
    name_range: '10:8-10:12',
  },
  member('d:tie', 'tie', 'method', '11:0-11:5'),
  member('e:tie', 'tie', 'method', '11:0-11:5'),
  member('y:nopos', 'nopos', 'method', null, { stale: true }),
];

const AREA_RESULT = {
  target: { id: 'a:area', name: 'area', kind: 'method', fqn: AREA_FQN, file: S },
  declaration: {
    id: 'a:area',
    name: 'area',
    kind: 'method',
    fqn: AREA_FQN,
    file: S,
    range: '10:4-11:0',
    name_range: '10:8-10:12',
    signature: 'area(self, scale: int = 2, *rest)',
    exported: true,
    status: 'ready',
    stale: false,
    parent: { id: 't:Shape', name: 'Shape', kind: 'class', fqn: SHAPE_FQN },
    properties: {
      async: false,
      exported: true,
      file: S,
      kind: 'method',
      name: 'area',
      nameZ: 'trap',
      name_range: '10:8-10:12',
      range: '10:4-11:0',
      revision_id: sha(SHAPE),
      signature: 'area(self, scale: int = 2, *rest)',
      status: 'ready',
    },
  },
  file: SHAPE_FILE,
  freshness: 'fresh',
  parameters: [
    {
      id: 'p3',
      name: 'self',
      ordinal: 0,
      type_text: null,
      default: null,
      range: '10:13-10:17',
      stale: false,
    },
    {
      id: 'p2',
      name: 'scale',
      ordinal: 2,
      type_text: 'int',
      default: '2',
      range: '10:19-10:33',
      stale: false,
    },
    {
      id: 'p4',
      name: 'twin',
      ordinal: 2,
      type_text: null,
      default: null,
      range: null,
      stale: false,
    },
    {
      id: 'p0',
      name: 'rest',
      ordinal: 10,
      type_text: null,
      default: null,
      range: '10:35-10:40',
      stale: false,
    },
    {
      id: 'p9',
      name: 'odd',
      ordinal: null,
      type_text: null,
      default: null,
      range: null,
      stale: false,
    },
  ],
  total: 1,
  offset: 0,
  rows: [
    member('g:inner', 'inner', 'function', '10:8-10:30', { signature: 'inner()', exported: false }),
  ],
};

function resultOf(env: Envelope): Record<string, unknown> {
  const { result } = env;
  if (typeof result !== 'object' || result === null) throw new Error(JSON.stringify(env));
  return { ...result };
}

describe('symbol_details: a declaration in a fresh, ready file', () => {
  it('gives a method its fields, every property, its parent, parameters in order and members', async () => {
    // The graph holds four code FILEs that are not ready, none of them area's: the answer is whole
    // and carries no not_ready (I-28).
    expect(await symbolDetails(fixed(GRAPH), { target: 'a:area' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: AREA_RESULT,
    });
  });

  it('keys properties in code-unit order', async () => {
    const declaration = resultOf(await symbolDetails(fixed(GRAPH), { target: 'a:area' }))[
      'declaration'
    ];
    const properties =
      typeof declaration === 'object' && declaration !== null && 'properties' in declaration
        ? declaration.properties
        : null;
    // 'Z' (90) before '_' (95): a locale order differs.
    expect(Object.keys(properties ?? {})).toStrictEqual([
      'async',
      'exported',
      'file',
      'kind',
      'name',
      'nameZ',
      'name_range',
      'range',
      'revision_id',
      'signature',
      'status',
    ]);
  });

  it('gives a class its members in sibling order, and lists only the stale ones as stale', async () => {
    expect(await symbolDetails(fixed(GRAPH), { target: 't:Shape' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['y:nopos'],
      truncated: false,
      cursor: null,
      result: {
        target: SHAPE_TARGET,
        declaration: {
          ...SHAPE_TARGET,
          range: '1:0-11:0',
          name_range: null,
          signature: null,
          exported: true,
          status: 'ready',
          stale: false,
          parent: { id: 'm:shape', name: 'src.shape', kind: 'module', fqn: null },
          properties: {
            docstring_head: 'A shape.',
            exported: true,
            file: S,
            kind: 'class',
            name: 'Shape',
            range: '1:0-11:0',
            revision_id: sha(SHAPE),
            status: 'ready',
            structural: false,
          },
        },
        file: SHAPE_FILE,
        freshness: 'fresh',
        parameters: [],
        total: 7,
        offset: 0,
        rows: SHAPE_MEMBERS,
      },
    });
  });

  it('gives a module no parent and its top-level declarations as members', async () => {
    expect(resultOf(await symbolDetails(fixed(GRAPH), { target: 'm:shape' }))).toMatchObject({
      target: { id: 'm:shape', name: 'src.shape', kind: 'module', fqn: null, file: S },
      declaration: { id: 'm:shape', parent: null },
      parameters: [],
      total: 1,
      rows: [{ id: 't:Shape', name: 'Shape', kind: 'class', fqn: SHAPE_FQN }],
    });
  });

  it('lists each parameter that is behind its file, or has none, as stale', async () => {
    const env = await symbolDetails(fixed(GRAPH), { target: 'c:corner' });
    expect(env).toMatchObject({ partial: true, stale_nodes: ['q:old', 'q:nofile'] });
    expect(resultOf(env)['parameters']).toStrictEqual([
      {
        id: 'q:old',
        name: 'how',
        ordinal: 0,
        type_text: null,
        default: null,
        range: null,
        stale: true,
      },
      {
        id: 'q:nofile',
        name: 'more',
        ordinal: 1,
        type_text: null,
        default: null,
        range: null,
        stale: true,
      },
    ]);
  });

  it('lists a stale declaration first, then its stale parameters, then its stale members', async () => {
    // nopos is behind its file (OLD, not SHAPE) in a fresh, ready file. Stale besides it: y:norev
    // (no revision), y:nullfile (its FILE holds none) and y:sub (behind its file).
    const NOPOS_TARGET = { id: 'y:nopos', name: 'nopos', kind: 'method', fqn: null, file: S };
    const none = { type_text: null, default: null, range: null };
    expect(await symbolDetails(fixed(GRAPH), { target: 'y:nopos' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['y:nopos', 'y:norev', 'y:nullfile', 'y:sub'],
      truncated: false,
      cursor: null,
      result: {
        target: NOPOS_TARGET,
        declaration: {
          ...NOPOS_TARGET,
          range: null,
          name_range: null,
          signature: null,
          exported: null,
          status: 'ready',
          stale: true,
          parent: { id: 't:Shape', name: 'Shape', kind: 'class', fqn: SHAPE_FQN },
          properties: {
            file: S,
            kind: 'method',
            name: 'nopos',
            range: null,
            revision_id: sha(OLD),
            status: 'ready',
          },
        },
        file: SHAPE_FILE,
        freshness: 'fresh',
        // By ordinal, then the two with none by id.
        parameters: [
          { id: 'y:p0', name: 'self', ordinal: 0, ...none, stale: false },
          { id: 'y:norev', name: null, ordinal: 1, ...none, type_text: 'T', stale: true },
          { id: 'y:nullfile', name: 'w', ordinal: 2, ...none, stale: true },
          { id: 'y:pa', name: 'a', ordinal: null, ...none, stale: false },
          { id: 'y:pz', name: 'z', ordinal: null, ...none, stale: false },
        ],
        total: 2,
        offset: 0,
        rows: [
          member('y:sub', 'sub', 'method', '20:4-20:9', { stale: true }),
          member('y:ok', 'ok', 'method', '21:4-21:9'),
        ],
      },
    });
  });

  it('takes the parent and members from index.parents, never from every DECLARES edge', async () => {
    // corner's second parent (area), area's self-loop and Shape's repeated edge to side add nothing:
    // AREA_RESULT and SHAPE_MEMBERS above hold area's and Shape's members.
    expect(resultOf(await symbolDetails(fixed(GRAPH), { target: 'c:corner' }))).toMatchObject({
      declaration: {
        id: 'c:corner',
        parent: { id: 't:Shape', name: 'Shape', kind: 'class', fqn: SHAPE_FQN },
      },
      total: 0,
      rows: [],
    });
  });
});

describe('symbol_details: naming the target', () => {
  it('names the same declaration by its fqn as by its id', async () => {
    const byId = await symbolDetails(fixed(GRAPH), { target: 't:Shape' });
    expect(await symbolDetails(fixed(GRAPH), { target: SHAPE_FQN })).toStrictEqual(byId);
  });

  it("names what a re-export re-exports, by the re-export's fqn", async () => {
    const byId = await symbolDetails(fixed(GRAPH), { target: 't:Shape' });
    expect(await symbolDetails(fixed(GRAPH), { target: '`src/pkg.py`/Shape#' })).toStrictEqual(
      byId,
    );
  });

  it('names a declaration by its id before a SYMBOL whose fqn is the same string', async () => {
    // sym:trick's fqn is 'b:side', and Shape defines it: the target is side, not Shape.
    expect(resultOf(await symbolDetails(fixed(GRAPH), { target: 'b:side' }))).toMatchObject({
      target: { id: 'b:side', name: 'side', kind: 'member', fqn: null, file: S },
      declaration: { id: 'b:side', parent: { id: 't:Shape' } },
    });
  });

  it.each([['area'], ['A:AREA'], ['`src/shape.py`/Shape'], ['t:Shape ']])(
    'names nothing by %j: never a name, a case variant or a prefix',
    async (target) => {
      expect(resultOf(await symbolDetails(fixed(GRAPH), { target }))['target']).toBeNull();
    },
  );
});

describe('symbol_details: no declaration (I-27, I-28)', () => {
  const EMPTY = {
    declaration: null,
    file: null,
    freshness: null,
    parameters: [],
    total: 0,
    offset: 0,
    rows: [],
  };

  it('answers a target the graph holds nothing for with nulls, partial with not_ready', async () => {
    expect(await symbolDetails(fixed(GRAPH), { target: 'nothing' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { target: null, ...EMPTY },
      not_ready: NOT_READY,
    });
  });

  it.each([['site:node`console.log().'], ['`src/broken.py`/lost().']])(
    'answers %s, a SYMBOL no declaration defines, the same way with its fqn',
    async (fqn) => {
      expect(await symbolDetails(fixed(GRAPH), { target: fqn })).toStrictEqual({
        status: 'ready',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: { target: { id: null, name: null, kind: null, fqn, file: null }, ...EMPTY },
        not_ready: NOT_READY,
      });
    },
  );

  it('stays whole over a graph whose code FILEs are all ready', async () => {
    expect(await symbolDetails(fixed(READY_GRAPH), { target: 'nothing' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { target: null, ...EMPTY },
    });
  });
});

// L5f (owner decision 328: damage is never silent; controller decision 328b; R9): a FILE holding a
// syntax_error is not ready whatever its status, so symbol_details lists every node of the answer as
// stale, as it does in an error FILE. src/broken.py's FILE is made ready, holding one.
function brokenReady(syntaxError?: string): GraphPayload {
  return {
    ...GRAPH,
    nodes: GRAPH.nodes.map((n) =>
      n.type === 'FILE' && n.data?.['path'] === 'src/broken.py'
        ? {
            ...n,
            data: {
              path: 'src/broken.py',
              language: 'python',
              status: 'ready',
              version: 5,
              revision_id: sha(BROKEN),
              ...(syntaxError === undefined ? {} : { syntax_error: syntaxError }),
            },
          }
        : n,
    ),
  };
}

describe('symbol_details: a ready FILE with a syntax_error (L5f)', () => {
  it('lists every node of the answer as stale, fresh as it is', async () => {
    const env = await symbolDetails(fixed(brokenReady('1:9 error')), { target: 'k:left' });
    expect(env).toMatchObject({
      status: 'ready',
      partial: true,
      stale_nodes: ['k:left', 'k:p', 'k:sub'],
    });
    expect(resultOf(env)).toMatchObject({
      freshness: 'fresh',
      file: { status: 'ready' },
    });
  });

  it('a FILE with unextracted is the same (loop 13 decision 630)', async () => {
    const whole = brokenReady();
    const partial: GraphPayload = {
      ...whole,
      nodes: whole.nodes.map((n) =>
        n.type === 'FILE' && n.data?.['path'] === 'src/broken.py'
          ? { ...n, data: { ...n.data, unextracted: ['calls'] } }
          : n,
      ),
    };
    const env = await symbolDetails(fixed(partial), { target: 'k:left' });
    expect(env).toMatchObject({ partial: true, stale_nodes: ['k:left', 'k:p', 'k:sub'] });
  });

  it('a guard: the same FILE without one lists no stale node and is whole', async () => {
    const env = await symbolDetails(fixed(brokenReady()), { target: 'k:left' });
    expect(env).toMatchObject({ partial: false, stale_nodes: [] });
  });
});

describe('symbol_details: a file that is not fresh, or not ready (I-26, I-28)', () => {
  it('lists every node of the answer as stale when the disk holds other bytes', async () => {
    // ed:fn, its parameters and members are stale by no rule of their own (they hold their FILE's
    // revision): the file is.
    const env = await symbolDetails(fixed(GRAPH), { target: 'ed:fn' });
    expect(env).toMatchObject({
      partial: true,
      stale_nodes: ['ed:fn', 'ed:p1', 'ed:p2', 'ed:sub1', 'ed:sub2'],
    });
    expect(resultOf(env)).toMatchObject({
      freshness: 'changed',
      file: { language: 'python', status: 'ready', version: 2, loc: 4, error_reason: null },
      declaration: { id: 'ed:fn', stale: false },
      parameters: [
        { id: 'ed:p1', stale: false },
        { id: 'ed:p2', stale: false },
      ],
      rows: [
        { id: 'ed:sub1', stale: false },
        { id: 'ed:sub2', stale: false },
      ],
    });
    expect(env.not_ready).toBeUndefined();
  });

  it('lists no parent as stale: the parent is not a node of the answer', async () => {
    const sub = await symbolDetails(fixed(GRAPH), { target: 'ed:sub1' });
    expect(sub).toMatchObject({ partial: true, stale_nodes: ['ed:sub1'] });
    expect(resultOf(sub)).toMatchObject({
      freshness: 'changed',
      declaration: { parent: { id: 'ed:fn' } },
    });
    const kept = await symbolDetails(fixed(GRAPH), { target: 'k:sub' });
    expect(kept).toMatchObject({ partial: true, stale_nodes: ['k:sub'] });
    expect(resultOf(kept)).toMatchObject({ declaration: { parent: { id: 'k:left' } } });
  });

  it('lists the page rows, not every member, when the file is not fresh', async () => {
    const env = await symbolDetails(fixed(GRAPH), { target: 'ed:fn', limit: 1 });
    expect(env).toMatchObject({
      truncated: true,
      stale_nodes: ['ed:fn', 'ed:p1', 'ed:p2', 'ed:sub1'],
    });
  });

  it('lists every node as stale in an error FILE, fresh as it is, and gives its error_reason', async () => {
    const env = await symbolDetails(fixed(GRAPH), { target: 'k:left' });
    expect(env).toMatchObject({
      status: 'ready',
      partial: true,
      stale_nodes: ['k:left', 'k:p', 'k:sub'],
    });
    expect(env.not_ready).toBeUndefined();
    expect(resultOf(env)).toMatchObject({
      freshness: 'fresh',
      file: {
        language: 'python',
        status: 'error',
        version: 5,
        loc: null,
        error_reason: 'no-tree: the parser gave no tree',
      },
    });
  });

  it.each([
    ['an unparsed FILE', 'r:fn'],
    ['an indexing FILE', 'hd:fn'],
  ])('lists every node as stale in %s, fresh as it is', async (_what, target) => {
    const env = await symbolDetails(fixed(GRAPH), { target });
    expect(env).toMatchObject({ partial: true, stale_nodes: [target] });
    expect(resultOf(env)['freshness']).toBe('fresh');
    expect(env.not_ready).toBeUndefined();
  });

  // Sprint 90h (decision 264): a stale FILE holds code it has not recomputed; file says which saves.
  it('lists every node as stale in a stale FILE, fresh as it is, and gives its stale_reason', async () => {
    const env = await symbolDetails(fixed(GRAPH), { target: 'st:fn' });
    expect(env).toMatchObject({ status: 'ready', partial: true, stale_nodes: ['st:fn'] });
    expect(env.not_ready).toBeUndefined();
    expect(resultOf(env)).toMatchObject({
      freshness: 'fresh',
      declaration: { id: 'st:fn', stale: false },
    });
    expect(resultOf(env)['file']).toStrictEqual({
      language: 'python',
      status: 'stale',
      version: 4,
      loc: null,
      error_reason: null,
      stale_reason: STALE_REASON,
    });
  });

  it('never reads a file the graph places outside the workspace: unreadable, not fresh', async () => {
    const env = await symbolDetails(fixed(GRAPH), { target: 'o:fn' });
    expect(env).toMatchObject({ partial: true, stale_nodes: ['o:fn'] });
    expect(resultOf(env)).toMatchObject({
      freshness: 'unreadable',
      file: { language: 'python', status: 'ready' },
    });
  });

  it('says deleted when only the graph holds the file, and absent with no FILE and no bytes', async () => {
    const gone = await symbolDetails(fixed(GRAPH), { target: 'gn:fn' });
    expect(gone).toMatchObject({ partial: true, stale_nodes: ['gn:fn'] });
    expect(resultOf(gone)['freshness']).toBe('deleted');
    const nofile = await symbolDetails(fixed(GRAPH), { target: 'nf:fn' });
    expect(nofile).toMatchObject({ partial: true, stale_nodes: ['nf:fn'] });
    expect(resultOf(nofile)).toMatchObject({ freshness: 'absent', file: null });
  });
});

describe('symbol_details: paging the members', () => {
  it('pages by limit, the cursor continues, and stale_nodes are the page rows', async () => {
    const source = fixed(GRAPH);
    const first = await symbolDetails(source, { target: 't:Shape', limit: 3 });
    expect(first).toMatchObject({
      partial: false,
      stale_nodes: [],
      truncated: true,
      result: { total: 7, offset: 0, rows: SHAPE_MEMBERS.slice(0, 3) },
    });
    const second = await symbolDetails(source, {
      target: 't:Shape',
      limit: 3,
      cursor: first.cursor ?? undefined,
    });
    expect(second).toMatchObject({
      truncated: true,
      result: { offset: 3, rows: SHAPE_MEMBERS.slice(3, 6) },
    });
    const third = await symbolDetails(source, {
      target: 't:Shape',
      cursor: second.cursor ?? undefined,
    });
    expect(third).toMatchObject({
      partial: true,
      stale_nodes: ['y:nopos'],
      truncated: false,
      cursor: null,
      result: { offset: 6, rows: SHAPE_MEMBERS.slice(6) },
    });
  });

  it('refuses a cursor passed with another target as cursor-invalid', async () => {
    const source = fixed(GRAPH);
    const first = await symbolDetails(source, { target: 't:Shape', limit: 3 });
    const env = await symbolDetails(source, {
      target: SHAPE_FQN,
      cursor: first.cursor ?? undefined,
    });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: {
        code: 'cursor-invalid',
        message: 'the cursor belongs to another call: repeat the arguments that produced it',
      },
    });
  });

  it('refuses a cursor over changed members as cursor-stale', async () => {
    const first = await symbolDetails(fixed(GRAPH), { target: 't:Shape', limit: 3 });
    const grown: GraphPayload = {
      seq: -1,
      nodes: [...NODES, decl('a:aa', 'METHOD', 'aa', '3:0-3:5')],
      edges: [...EDGES, edge('DECLARES', 't:Shape', 'a:aa')],
    };
    const env = await symbolDetails(fixed(grown), {
      target: 't:Shape',
      limit: 3,
      cursor: first.cursor ?? undefined,
    });
    expect(env.error).toStrictEqual({
      code: 'cursor-stale',
      message: 'the graph changed since the cursor was issued: call again without it',
    });
  });

  it('refuses a cursor it never issued, with or without a declaration', async () => {
    for (const target of ['t:Shape', 'nothing']) {
      const env = await symbolDetails(fixed(GRAPH), { target, cursor: 'not-a-cursor' });
      expect(env.error).toStrictEqual({
        code: 'cursor-invalid',
        message: 'the cursor is not one this server issued',
      });
    }
  });

  it(`pages ${String(SYMBOL_DETAILS_DEFAULT_LIMIT)} members by default`, async () => {
    expect(SYMBOL_DETAILS_DEFAULT_LIMIT).toBe(100);
    const many = Array.from({ length: 101 }, (_, i) =>
      decl(
        `x${String(1000 + i)}`,
        'MEMBER',
        `x${String(i)}`,
        `${String(i + 2)}:0-${String(i + 2)}:5`,
      ),
    );
    const env = await symbolDetails(
      fixed({
        seq: -1,
        nodes: [...NODES, ...many],
        edges: many.map((m) => edge('DECLARES', 'm:shape', m.id)),
      }),
      { target: 'm:shape' },
    );
    expect(env).toMatchObject({ truncated: true, result: { total: 101, offset: 0 } });
    const rows = resultOf(env)['rows'];
    expect(Array.isArray(rows) && rows.length).toBe(100);
  });
});

describe('symbol_details: the state and failures', () => {
  it('answers under the state read once, before the read, and is partial when not ready', async () => {
    // The store turns ready during the read: the answer stays under the state read before it.
    let state = status('indexing');
    const p = probe(
      () => {
        state = status('ready');
        return Promise.resolve(GRAPH);
      },
      () => state,
    );
    const env = await symbolDetails(p.source, { target: 'a:area' });
    expect(env).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: AREA_RESULT,
    });
    expect(p.calls).toStrictEqual({ status: 1, read: 1 });
  });

  it('is read-failed when the read rejects, with the message', async () => {
    let state = status('indexing');
    const env = await symbolDetails(
      probe(
        () => {
          state = status('ready');
          return Promise.reject(new Error('socket closed'));
        },
        () => state,
      ).source,
      { target: 'a:area' },
    );
    expect(env).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'socket closed' },
    });
    // A rejection that is not an Error: its String().
    const odd = await symbolDetails(probe(() => Promise.reject(42)).source, { target: 'a:area' });
    expect(odd.error).toStrictEqual({ code: 'read-failed', message: '42' });
  });

  it('is graph-unavailable when no graph is open, naming the state or its error', async () => {
    let state = status('starting');
    const starting = await symbolDetails(
      probe(
        () => {
          state = status('error', 'too late');
          return Promise.resolve(null);
        },
        () => state,
      ).source,
      { target: 'a:area' },
    );
    expect(starting).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
    const failed = await symbolDetails(
      probe(
        () => Promise.resolve(null),
        () => status('error', 'connect refused'),
      ).source,
      { target: 'a:area' },
    );
    expect(failed.error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open: connect refused',
    });
  });
});
