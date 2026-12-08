// MemoryStore-specific behaviour beyond the shared GraphSink suite (sink.conformance.test.ts).

import type { GraphPayload, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { EdgeRow, NodeRow, WriteOp } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { classifyFailure } from './delta';
import { createIndexedGraph } from './indexed-graph';
import type { GraphCell } from './memory-graph-store';
import { createMemoryStore, createSinkHalf, type MemoryStore } from './memory-store';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

describe('createMemoryStore', () => {
  it('is a durable sink that degrades rather than resyncing by snapshot (C-SINK Q1)', () => {
    const store = createMemoryStore();
    expect(store.id).toBe('memory');
    expect(store.capabilities).toMatchObject({ durability: 'durable', resyncBySnapshot: false });
    expect(createMemoryStore({ id: 'm2' }).id).toBe('m2');
  });

  it('reports a COMPLETE nodeIds list', async () => {
    const store = createMemoryStore();
    await store.onSnapshot(
      { seq: 0, nodes: [{ id: 'dir:.', type: 'DIRECTORY', data: { path: '.' } }], edges: [] },
      { seq: 0, cause: 'initial' },
    );
    expect((await store.inspect()).nodeIds).toEqual(['dir:.']);
  });

  it('rejects every delivery after dispose as permanent', async () => {
    const store = createMemoryStore();
    await store.dispose();
    const kind = await store
      .onSnapshot({ seq: 0, nodes: [], edges: [] }, { seq: 0, cause: 'initial' })
      .then(
        () => 'resolved',
        (error: unknown) => classifyFailure(error),
      );
    const deltaKind = await store
      .onDelta(
        {
          seq: 0,
          file: wp('a.py'),
          revision_id: 'r',
          producer: 'code',
          addedNodes: [],
          addedEdges: [],
          removedNodeIds: ['x'],
        },
        { seq: 0, cause: 'live' },
      )
      .then(
        () => 'resolved',
        (error: unknown) => classifyFailure(error),
      );
    expect([kind, deltaKind]).toEqual(['permanent', 'permanent']);
  });
});

// U2b.1 part 3b: readAll, the whole-graph read C-CLI Q6 names ("MemoryStore's readFile/readAll"),
// which CpgEngine.inspect reads. A store-half read, so it needs open() like the others.
describe('MemoryStore.readAll', () => {
  const graph = {
    seq: 3,
    nodes: [
      { id: 'd', type: 'DIRECTORY', name: '.', data: { path: '.' } },
      {
        id: 'f',
        type: 'FILE',
        name: 'a.ts',
        data: { path: 'a.ts', revision_id: 'r1', location: { span: [1, 2] } },
      },
    ],
    edges: [{ source: 'd', target: 'f', type: 'HAS_ENTRY', data: { weight: { w: 1 } } }],
  };

  it('before open() it throws STORE_NOT_OPEN, like every read', async () => {
    await expect(createMemoryStore().readAll()).rejects.toMatchObject({
      name: 'StoreError',
      code: 'STORE_NOT_OPEN',
    });
  });

  it('after close() it throws STORE_NOT_OPEN', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.close();
    await expect(store.readAll()).rejects.toMatchObject({ code: 'STORE_NOT_OPEN' });
  });

  it('a fresh store is the empty graph at seq -1', async () => {
    const store = createMemoryStore();
    await store.open();
    expect(await store.readAll()).toEqual({ seq: -1, nodes: [], edges: [] });
  });

  it('returns the whole graph: every node and edge, and the seq', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.onSnapshot(graph, { seq: 3, cause: 'initial' });
    expect(await store.readAll()).toEqual(graph);
  });

  it('is a deep copy: changing the result changes nothing in the store', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.onSnapshot(graph, { seq: 3, cause: 'initial' });
    const first = await store.readAll();
    const [node] = first.nodes;
    if (node?.data !== undefined) Reflect.set(node.data, 'path', 'changed');
    Reflect.set(first.edges, 'length', 0);
    expect(await store.readAll()).toEqual(graph);
    expect((await store.inspect()).edgeCount).toBe(1);
  });

  // Round two (review a10): every level is copied, not only the top-level arrays.
  it('nested nodes, edges and their data are copies too', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.onSnapshot(graph, { seq: 3, cause: 'initial' });
    const first = await store.readAll();
    const [, file] = first.nodes;
    const location = file?.data?.['location'];
    if (typeof location === 'object' && location !== null) Reflect.set(location, 'span', []);
    const [edge] = first.edges;
    if (edge !== undefined) Reflect.set(edge, 'source', 'changed');
    const weight = edge?.data?.['weight'];
    if (typeof weight === 'object' && weight !== null) Reflect.set(weight, 'w', 2);
    if (file !== undefined) Reflect.set(file, 'id', 'changed');
    expect(await store.readAll()).toEqual(graph);
  });
});

// BMO-153 (controller decision 167). After the implementation: the RED's reading S64-1 (refuse a
// snapshot that repeats a node id) contradicted decision 167's frozen behaviour and four engine
// tests that plant a repeated id for verify's id-uniqueness check, so it is reversed: the store
// holds the snapshot as given, every copy in its place, as master's did. A dangling edge is still
// refused first.
describe('MemoryStore.onSnapshot and a repeated node id (C-MODEL I-4, BMO-153)', () => {
  const dir = { id: 'dir:.', type: 'DIRECTORY', data: { path: '.' } };
  const file = { id: 'file:a.py', type: 'FILE', data: { path: 'a.py' } };
  const held = { seq: 3, nodes: [dir, file], edges: [{ source: 'dir:.', target: 'file:a.py' }] };

  it('holds every copy of a repeated id in its place, for verify to find', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.onSnapshot(held, { seq: 3, cause: 'initial' });
    const twice = { seq: 4, nodes: [file, dir, { ...file, name: 'again' }], edges: [] };
    await store.onSnapshot(twice, { seq: 4, cause: 'resync' });
    expect(await store.readAll()).toStrictEqual(twice);
    expect((await store.inspect()).nodeIds).toEqual(['file:a.py', 'dir:.', 'file:a.py']);
    expect(await store.nodeKeys('FILE')).toEqual(['a.py', 'a.py']);
    expect((await store.stats()).nodeCount).toBe(3);
  });

  // Round two (BMO-153 review): the seq gate comes first (C-SINK INV-5).
  it('answers a repeated-id snapshot at or below its high-water seq as a no-op', async () => {
    const store = createMemoryStore();
    await store.onSnapshot(held, { seq: 3, cause: 'initial' });
    const before = await store.inspect();
    const twice = { seq: 3, nodes: [file, file], edges: [] };
    await expect(store.onSnapshot(twice, { seq: 3, cause: 'resync' })).resolves.toBeUndefined();
    expect(await store.inspect()).toEqual(before);
  });

  it('names a dangling edge first when the snapshot has both defects', async () => {
    const store = createMemoryStore();
    const both = { seq: 0, nodes: [dir, dir], edges: [{ source: 'dir:.', target: 'nowhere' }] };
    await expect(store.onSnapshot(both, { seq: 0, cause: 'initial' })).rejects.toMatchObject({
      message: 'dangling edge dir:. -> nowhere',
    });
  });
});

// BMO-153 part 2 (controller decision 169): readShared is readAll without the copy, for the
// engine's verify. Expected values from its doc comment: the same payload as readAll, fresh arrays,
// the store's own objects, and a payload that no later write changes.
const FILE_ID = 'file:a.py';
const MOD_ID = `${FILE_ID}:MODULE:$root`;
const REV = 'e1'.repeat(32);
// C-STORE INV-30 (BMO-186): the extraction build each replace-file here carries.
const BUILD = 'build-1';
const SNAP: GraphPayload = {
  seq: 3,
  nodes: [
    { id: 'd', type: 'DIRECTORY', name: '.', data: { path: '.' } },
    { id: 'f', type: 'FILE', data: { path: 'a.ts', revision_id: 'r1' } },
  ],
  edges: [{ source: 'd', target: 'f', type: 'HAS_ENTRY', data: { w: 1 } }],
};
const tree = (size: number, removals: readonly WorkspacePath[] = []): WriteOp => ({
  kind: 'merge-filesystem',
  directories: [{ label: 'DIRECTORY', key: '.', properties: { path: '.', name: '.' } }],
  files: [{ label: 'FILE', key: 'a.py', properties: { path: 'a.py', name: 'a.py', size } }],
  links: [
    {
      type: 'HAS_ENTRY',
      fromLabel: 'DIRECTORY',
      fromKey: '.',
      toLabel: 'FILE',
      toKey: 'a.py',
      properties: {},
    },
  ],
  moves: [],
  removals,
});

describe('MemoryStore.readShared', () => {
  it('throws STORE_NOT_OPEN before open() and after close(), like every read', async () => {
    const store = createMemoryStore();
    await expect(store.readShared()).rejects.toMatchObject({ code: 'STORE_NOT_OPEN' });
    await store.open();
    await store.close();
    await expect(store.readShared()).rejects.toMatchObject({ code: 'STORE_NOT_OPEN' });
  });

  it("reads what readAll reads: fresh arrays holding the store's own node and edge objects", async () => {
    const store = createMemoryStore();
    await store.open();
    await store.onSnapshot(SNAP, { seq: 3, cause: 'initial' });
    const first = await store.readShared();
    const second = await store.readShared();
    expect(first).toStrictEqual(await store.readAll());
    expect([
      first.nodes === second.nodes,
      first.edges === second.edges,
      first.nodes[1] === second.nodes[1],
      first.edges[0] === second.edges[0],
    ]).toEqual([false, false, true, true]);
    Reflect.set(first.nodes, 'length', 0);
    Reflect.set(first.edges, 'length', 0);
    expect(await store.readShared()).toStrictEqual(second);
    expect((await store.stats()).nodeCount).toBe(2);
  });

  it('a later write of every kind leaves a payload read before it as it was', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.write(tree(1));
    const replace: WriteOp = {
      kind: 'replace-file',
      file: wp('a.py'),
      seq: 0,
      revision_id: REV,
      build: BUILD,
      nodes: [{ label: 'MODULE', key: MOD_ID, properties: { file: 'a.py', revision_id: REV } }],
      edges: [],
    };
    await store.write(replace);
    const before = await store.readShared();
    const kept = structuredClone(before);
    await store.write(tree(2));
    await store.write({ ...replace, seq: 1, revision_id: 'e2'.repeat(32) });
    await store.onDelta(
      {
        seq: 0,
        file: wp('a.py'),
        revision_id: REV,
        producer: 'code',
        addedNodes: [
          { id: FILE_ID, type: 'FILE', data: { path: 'a.py', interface_hash: 'h' } },
          { id: 't', type: 'TAG', data: { name: 't' } },
        ],
        addedEdges: [{ source: MOD_ID, target: 't', type: 'TAGGED_BY' }],
        removedNodeIds: [],
      },
      { seq: 0, cause: 'live' },
    );
    await store.write({ kind: 'delete-file', file: wp('a.py'), seq: 2 });
    await store.write(tree(3, [wp('a.py')]));
    expect(before).toStrictEqual(kept);
    expect(await store.readShared()).not.toStrictEqual(kept);
  });
});

// Round two (review 3, 4, 14). Expected values from createSinkHalf's and readShared's doc comments
// and from @cpg/model's applyGraphDelta (defects in addedNodes order; a re-add merges into the last
// copy of its id, in that copy's place).
const SYM_F = '`b.py`/f().';
const SYM_G = '`b.py`/g().';
const B_MOD = 'file:b.py:MODULE:$root';
const symbolRow = (fqn: string): NodeRow => ({ label: 'SYMBOL', key: fqn, properties: { fqn } });
const alias = (via: string): EdgeRow => ({
  type: 'ALIAS_OF',
  fromLabel: 'SYMBOL',
  fromKey: SYM_F,
  toLabel: 'SYMBOL',
  toKey: SYM_G,
  properties: { via },
});
const defines = (from: string, fqn: string): EdgeRow => ({
  type: 'DEFINES',
  fromLabel: 'MODULE',
  fromKey: from,
  toLabel: 'SYMBOL',
  toKey: fqn,
  properties: {},
});
const B_TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: [],
  files: [{ label: 'FILE', key: 'b.py', properties: { path: 'b.py', name: 'b.py' } }],
  links: [],
  moves: [],
  removals: [],
};

/** Whether `write` left a payload readShared gave just before it as it was, and changed the graph. */
async function keepsWhatWasRead(
  store: MemoryStore,
  write: () => Promise<unknown>,
): Promise<boolean[]> {
  const before = await store.readShared();
  const kept = JSON.stringify(before);
  await write();
  return [JSON.stringify(before) === kept, JSON.stringify(await store.readShared()) !== kept];
}

describe('MemoryStore, part 2, round two', () => {
  it('each write leaves the payload read just before it as it was, a merged held edge included', async () => {
    const store = createMemoryStore();
    await store.open();
    await store.write(tree(1));
    await store.write(B_TREE);
    await store.write({
      kind: 'replace-file',
      file: wp('b.py'),
      seq: 0,
      revision_id: REV,
      build: BUILD,
      nodes: [
        { label: 'MODULE', key: B_MOD, properties: { file: 'b.py', revision_id: REV } },
        symbolRow(SYM_F),
        symbolRow(SYM_G),
      ],
      edges: [defines(B_MOD, SYM_F), defines(B_MOD, SYM_G), alias('x')],
    });
    let aliases: unknown;
    const writes: (() => Promise<unknown>)[] = [
      async () => store.write(tree(2)),
      async () => {
        await store.write({
          kind: 'replace-file',
          file: wp('a.py'),
          seq: 1,
          revision_id: REV,
          build: BUILD,
          nodes: [
            { label: 'MODULE', key: MOD_ID, properties: { file: 'a.py', revision_id: REV } },
            { label: 'SYMBOL', key: SYM_F, properties: { fqn: SYM_F, kind: 'function' } },
          ],
          edges: [alias('y')],
        });
        aliases = (await store.readAll()).edges.filter((held) => held.type === 'ALIAS_OF');
      },
      async () =>
        store.onDelta(
          {
            seq: 0,
            file: wp('a.py'),
            revision_id: REV,
            producer: 'code',
            addedNodes: [
              { id: FILE_ID, type: 'FILE', data: { path: 'a.py', interface_hash: 'h' } },
              { id: 't', type: 'TAG', data: { name: 't' } },
            ],
            addedEdges: [{ source: MOD_ID, target: 't', type: 'TAGGED_BY' }],
            removedNodeIds: [],
          },
          { seq: 0, cause: 'live' },
        ),
      async () => store.write({ kind: 'delete-file', file: wp('a.py'), seq: 2 }),
      async () => store.write(tree(3, [wp('a.py')])),
      async () => store.onSnapshot(SNAP, { seq: 5, cause: 'resync' }),
    ];
    const results: boolean[][] = [];
    for (const write of writes) {
      // oxlint-disable-next-line no-await-in-loop
      results.push(await keepsWhatWasRead(store, write));
    }
    expect(results).toEqual(writes.map(() => [true, true]));
    // Anti-vacuity: the replace-file merged onto b.py's held alias in place.
    expect(aliases).toEqual([
      { source: SYM_F, target: SYM_G, type: 'ALIAS_OF', data: { via: 'y' } },
    ]);
  });

  it('names every defect of a malformed delta in order, and changes nothing (INV-10)', async () => {
    const store = createMemoryStore();
    await store.open();
    const method = { id: 'file:a.py:METHOD:f', type: 'METHOD', data: { file: 'a.py' } };
    const tag = { id: 't', type: 'TAG', data: { name: 't' } };
    await store.onSnapshot(
      { seq: 0, nodes: [method, tag], edges: [] },
      { seq: 0, cause: 'initial' },
    );
    const before = await store.readAll();
    const error = await store
      .onDelta(
        {
          seq: 1,
          file: wp('a.py'),
          revision_id: REV,
          producer: 'code',
          addedNodes: [
            { id: 'n', type: 'TAG' },
            { id: 't', type: 'METHOD' },
            { id: method.id, type: 'METHOD' },
          ],
          addedEdges: [],
          removedNodeIds: [],
        },
        { seq: 1, cause: 'live' },
      )
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expect(error).toMatchObject({
      kind: 'malformed',
      seq: 1,
      message: `delta malformed (type-conflict:t, readd-without-removal:${method.id})`,
    });
    expect(await store.readAll()).toStrictEqual(before);
  });

  it("merges a re-added id into its last copy, in that copy's place, and keeps the first", async () => {
    const store = createMemoryStore();
    await store.open();
    const first = { id: 'w', type: 'WIDGET', data: { file: 'a.py', k: 1 } };
    const tag = { id: 't', type: 'TAG' };
    const last = { id: 'w', type: 'WIDGET', data: { file: 'b.py' } };
    await store.onSnapshot(
      { seq: 0, nodes: [first, tag, last], edges: [] },
      { seq: 0, cause: 'initial' },
    );
    await store.onDelta(
      {
        seq: 1,
        file: wp('a.py'),
        revision_id: REV,
        producer: 'code',
        addedNodes: [
          { id: 'w', type: 'WIDGET', data: { extra: 2 } },
          { id: 'n', type: 'TAG' },
        ],
        addedEdges: [{ source: 'n', target: 'w', type: 'TAGGED_BY' }],
        removedNodeIds: [],
      },
      { seq: 1, cause: 'live' },
    );
    expect(await store.readAll()).toStrictEqual({
      seq: 1,
      nodes: [
        first,
        tag,
        { id: 'w', type: 'WIDGET', data: { file: 'b.py', extra: 2 } },
        { id: 'n', type: 'TAG' },
      ],
      edges: [{ source: 'n', target: 'w', type: 'TAGGED_BY' }],
    });
  });

  it("createSinkHalf names its id in every SinkError and replaces the cell's graph on a snapshot", async () => {
    let graph = createIndexedGraph();
    let sets = 0;
    const cell: GraphCell = {
      get: () => graph,
      set: (next) => {
        sets += 1;
        graph = next;
      },
    };
    const half = createSinkHalf(cell, 'h2');
    await half.onSnapshot(
      { seq: 2, nodes: [{ id: 'n', type: 'TAG' }], edges: [] },
      { seq: 2, cause: 'initial' },
    );
    expect([sets, graph.seq, graph.nodeCount]).toEqual([1, 2, 1]);
    const failure = async (seq: number, edgeTarget: string): Promise<unknown> =>
      half
        .onDelta(
          {
            seq,
            file: wp('a.py'),
            revision_id: REV,
            producer: 'code',
            addedNodes: [{ id: 'm', type: 'TAG' }],
            addedEdges: [{ source: 'n', target: edgeTarget, type: 'TAGGED_BY' }],
            removedNodeIds: [],
          },
          { seq, cause: 'live' },
        )
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
    expect(await failure(5, 'm')).toMatchObject({ kind: 'out-of-order', sinkId: 'h2', seq: 5 });
    expect(await failure(3, 'ghost')).toMatchObject({ kind: 'malformed', sinkId: 'h2', seq: 3 });
    await half.dispose();
    expect(await failure(3, 'm')).toMatchObject({ kind: 'permanent', sinkId: 'h2', seq: 3 });
    expect([(await half.inspect()).highWaterSeq, sets, graph.nodeCount]).toEqual([2, 1, 1]);
  });
});
