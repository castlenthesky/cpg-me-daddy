// Round two (review 3, BMO-153 part 2, controller decision 169): createMemoryStore wires both halves
// over one graph, and through the public store none of merge-filesystem, replace-file, delete-file,
// onDelta, readFile, fileStates, nodeKeys, staleNodes or stats reads the whole payload or builds a
// new graph. Every graph the store makes is wrapped so that it counts its payload() calls, and the
// factory counts the graphs it makes. readAll, readShared and inspect read the whole payload, and a
// snapshot builds a new graph (anti-vacuity: the counters see those).

import type { GraphPayload, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { WriteOp } from '@cpg/store';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryStore } from './memory-store';

const made = vi.hoisted(() => ({ graphs: 0, payloads: 0 }));

vi.mock('./indexed-graph', async (importOriginal) => {
  const real = await importOriginal<typeof import('./indexed-graph')>();
  return {
    ...real,
    createIndexedGraph: (payload?: GraphPayload) => {
      made.graphs += 1;
      return new Proxy(real.createIndexedGraph(payload), {
        get(target, key) {
          if (key === 'payload') made.payloads += 1;
          return Reflect.get(target, key);
        },
      });
    },
  };
});

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const REV = 'f1'.repeat(32);
// C-STORE INV-30 (BMO-186): the extraction build the replace-file carries.
const BUILD = 'build-1';
const MOD = 'file:a.py:MODULE:$root';
const TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: [{ label: 'DIRECTORY', key: '.', properties: { path: '.', name: '.' } }],
  files: [
    { label: 'FILE', key: 'a.py', properties: { path: 'a.py', name: 'a.py', revision_id: REV } },
    { label: 'FILE', key: 'b.py', properties: { path: 'b.py', name: 'b.py' } },
  ],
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
  removals: [],
};

describe('createMemoryStore over one indexed graph (BMO-153 part 2)', () => {
  it('writes, applies deltas and reads without the whole payload or a new graph', async () => {
    const store = createMemoryStore();
    await store.open();
    const start = { ...made };
    await store.write(TREE);
    await store.write({
      kind: 'replace-file',
      file: wp('a.py'),
      seq: 0,
      revision_id: REV,
      build: BUILD,
      nodes: [{ label: 'MODULE', key: MOD, properties: { file: 'a.py', revision_id: REV } }],
      edges: [],
    });
    await store.onDelta(
      {
        seq: 0,
        file: wp('a.py'),
        revision_id: REV,
        producer: 'code',
        addedNodes: [{ id: 't', type: 'TAG', data: { name: 't' } }],
        addedEdges: [{ source: MOD, target: 't', type: 'TAGGED_BY' }],
        removedNodeIds: [],
      },
      { seq: 0, cause: 'live' },
    );
    await store.onDelta(
      {
        seq: 1,
        file: wp('a.py'),
        revision_id: REV,
        producer: 'code',
        addedNodes: [],
        addedEdges: [],
        removedNodeIds: [MOD],
      },
      { seq: 1, cause: 'live' },
    );
    await store.write({ kind: 'delete-file', file: wp('a.py'), seq: 1 });
    await store.write({ ...TREE, links: [], removals: [wp('b.py')] });
    const reads = [
      (await store.readFile(wp('a.py'))).nodes.length,
      (await store.fileStates()).length,
      await store.nodeKeys('FILE'),
      (await store.staleNodes()).length,
      (await store.stats()).nodeCount,
    ];
    expect(reads).toEqual([1, 2, ['a.py', 'b.py'], 0, 4]);
    expect([made.graphs - start.graphs, made.payloads - start.payloads]).toEqual([0, 0]);

    await store.readAll();
    await store.readShared();
    await store.inspect();
    await store.onSnapshot({ seq: 7, nodes: [], edges: [] }, { seq: 7, cause: 'resync' });
    expect([made.graphs - start.graphs, made.payloads - start.payloads]).toEqual([1, 3]);
  });
});
