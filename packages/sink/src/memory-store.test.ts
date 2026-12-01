// MemoryStore-specific behaviour beyond the shared GraphSink suite (sink.conformance.test.ts).

import type { WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { classifyFailure } from './delta';
import { createMemoryStore } from './memory-store';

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
