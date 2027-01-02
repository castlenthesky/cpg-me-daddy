// Issue 113, C-STORE INV-25 on a real FalkorDB: a seeded sequence of file replacements and deletes, each sent to
// the memory store and to FalkorDB. After every one the two hold the same nodes and edges and answer the same
// receipt: what was swept, symbols and packages, and how many nodes went. The memory store is the oracle: it
// finds its orphans by plain reachability, not by the statement's anchor and BFS. The files share symbols,
// aliases chain and close loops across them, and packages are required and imported by several files.
import type { EdgeType, GraphEdge, NodeLabel, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import {
  bootstrapSchema,
  createFalkorStore,
  type EdgeRow,
  type FalkorGraphClient,
  type NodeRow,
  type WriteOp,
  type WriteReceipt,
} from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { canonicalLines } from '../test/support/index-removal-cases';

const available = harnessAvailable();

const CODE = ['a.py', 'b.py', 'c.py', 'pkg/d.py'] as const;
const MANIFESTS = ['package.json', 'pkg/package.json'] as const;
const PACKAGES = ['pkg:npm/one', 'pkg:npm/two', 'pkg:npm/three', 'pkg:npm/four'] as const;
const SYMBOLS_PER_FILE = 5;
const STEPS = 60;

/** mulberry32 */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return path;
}
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const node = (label: NodeLabel, key: string, properties: NodeRow['properties']): NodeRow => ({
  label,
  key,
  properties,
});
const edge = (type: EdgeType, from: NodeRow, to: NodeRow): EdgeRow => ({
  type,
  fromLabel: from.label,
  fromKey: from.key,
  toLabel: to.label,
  toKey: to.key,
  properties: type === 'REQUIRES' ? { group: 'dependencies', spec: '1', link: 'remote' } : {},
});
const symbol = (fqn: string): NodeRow =>
  node('SYMBOL', fqn, { fqn, language: 'python', kind: 'variable' });
const pkg = (purl: string): NodeRow =>
  node('PACKAGE', purl, { purl, ecosystem: 'npm', name: purl.slice('pkg:npm/'.length) });

const TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: ['.', 'pkg'].map((path) =>
    node('DIRECTORY', path, { path, name: path, status: 'ready' }),
  ),
  files: [...CODE, ...MANIFESTS].map((path) =>
    node('FILE', path, {
      path,
      name: baseOf(path),
      language: 'python',
      content_hash: '0'.repeat(64),
      revision_id: '0'.repeat(64),
    }),
  ),
  links: [],
  moves: [],
  removals: [],
};

/** A file's next write: a delete one time in five, else a replacement whose rows `next` picks. */
function writeOf(path: string, seq: number, next: () => number): WriteOp {
  const file = wp(path);
  if (next() < 0.2) return { kind: 'delete-file', file, seq };
  const pick = <T>(from: readonly T[]): T => {
    const item = from[Math.floor(next() * from.length)];
    if (item === undefined) throw new Error('nothing to pick from');
    return item;
  };
  const revision = seq.toString(16).padStart(64, '0');
  const own = { file: path, revision_id: revision, range: '1:0-2:0', status: 'ready' };
  const rows = new Map<string, NodeRow>();
  const add = (row: NodeRow): NodeRow => {
    rows.set(`${row.label} ${row.key}`, row);
    return row;
  };
  const edges = new Map<string, EdgeRow>();
  const connect = (type: EdgeType, from: NodeRow, to: NodeRow): void => {
    edges.set(`${type} ${from.key} ${to.key}`, edge(type, from, to));
  };
  const times = (most: number, act: (i: number) => void): void => {
    const count = Math.floor(next() * (most + 1));
    for (let i = 0; i < count; i++) act(i);
  };
  const isManifest = MANIFESTS.some((m) => m === path);
  if (isManifest) {
    const manifest = add(
      node('MANIFEST', `file:${path}:MANIFEST:$root`, {
        file: path,
        revision_id: revision,
        ecosystem: 'npm',
        root: path === 'package.json' ? '.' : 'pkg',
        status: 'ready',
        name: 'it',
      }),
    );
    times(1, () => connect('DECLARES_PACKAGE', manifest, add(pkg(pick(PACKAGES)))));
    times(3, () => connect('REQUIRES', manifest, add(pkg(pick(PACKAGES)))));
  } else {
    const symbolOf = (of: string): NodeRow =>
      add(symbol(`\`${of}\`/s${String(Math.floor(next() * SYMBOLS_PER_FILE))}.`));
    const module = add(node('MODULE', `file:${path}:MODULE:$root`, { name: path, ...own }));
    times(3, () => connect('DEFINES', module, symbolOf(path)));
    times(2, (i) => {
      const call = node('CALL', `file:${path}:CALL:$root:${String(i)}`, {
        callee_name: 'x',
        args_count: 0,
        kind: 'call',
        ...own,
      });
      connect('CALLS', add(call), symbolOf(pick(CODE)));
    });
    times(4, () => {
      const [from, to] = [symbolOf(pick(CODE)), symbolOf(pick(CODE))];
      if (from.key !== to.key) connect('ALIAS_OF', from, to);
    });
    times(2, (i) => {
      const specifier = node('IMPORT', `file:${path}:IMPORT:$root:${String(i)}`, {
        module_specifier: 'x',
        ...own,
      });
      connect('IMPORTS_PACKAGE', add(specifier), add(pkg(pick(PACKAGES))));
    });
  }
  return {
    kind: 'replace-file',
    file,
    seq,
    revision_id: revision,
    build: '1'.repeat(64),
    nodes: [...rows.values()],
    edges: [...edges.values()],
  };
}

/** In Cypher, the id the memory store's payload gives `n`: a FILE's and a DIRECTORY's carry their kind. */
const idOf = (n: string): string =>
  `CASE WHEN ${n}:FILE THEN 'file:' + ${n}.path WHEN ${n}:DIRECTORY THEN 'dir:' + ${n}.path ` +
  `ELSE coalesce(${n}.id, ${n}.fqn, ${n}.purl) END`;

/** All the graph holds but its META_DATA, the store's own record on a FILE, and a node's id twice. */
async function held(client: FalkorGraphClient): Promise<string[]> {
  const nodes = await client.roQuery<{
    id: string;
    labels: string[];
    data: Record<string, unknown>;
  }>(
    `MATCH (n) WHERE NOT n:META_DATA RETURN ${idOf('n')} AS id, labels(n) AS labels, properties(n) AS data`,
  );
  const edges = await client.roQuery<GraphEdge>(
    `MATCH (a)-[r]->(b) RETURN type(r) AS type, ${idOf('a')} AS source, ${idOf('b')} AS target, properties(r) AS data`,
  );
  return canonicalLines({
    nodes: nodes.data.map(({ id, labels, data: { id: _id, code_revision_id: _own, ...data } }) => ({
      id,
      type: labels.find((label) => label !== 'CPG') ?? '',
      data,
    })),
    edges: [...edges.data],
  });
}

const answer = ({ applied, nodesDeleted, removedSymbolIds, removedPackageIds }: WriteReceipt) => ({
  applied,
  nodesDeleted,
  removedSymbolIds: removedSymbolIds ?? [],
  removedPackageIds: removedPackageIds ?? [],
});

describe.skipIf(!available)('the orphan sweep of a file statement (issue 113, INV-25)', () => {
  it.each([1, 2, 3, 4])(
    'after each write of a random sequence FalkorDB holds what the memory store holds, and answers as it does (seed %i)',
    { timeout: 60_000 },
    async (seed) => {
      const graph = await openTestGraph('replace sweep');
      const memory = createMemoryStore({ id: 'memory' });
      try {
        await bootstrapSchema(graph.client);
        const falkor = createFalkorStore({ client: graph.client });
        await falkor.open();
        await memory.open();
        await falkor.write(TREE);
        await memory.write(TREE);
        const next = random(seed);
        const swept = { symbols: 0, packages: 0 };
        for (let step = 1; step <= STEPS; step++) {
          const paths = [...CODE, ...MANIFESTS];
          const op = writeOf(paths[Math.floor(next() * paths.length)] ?? 'a.py', step, next);
          /* oxlint-disable no-await-in-loop -- each write on the graph the last left */
          const expected = answer(await memory.write(op));
          const receipt = answer(await falkor.write(op));
          const { nodes, edges } = await memory.readAll();
          const now = { step, receipt, lines: await held(graph.client) };
          /* oxlint-enable no-await-in-loop */
          expect(now).toEqual({ step, receipt: expected, lines: canonicalLines({ nodes, edges }) });
          swept.symbols += receipt.removedSymbolIds.length;
          swept.packages += receipt.removedPackageIds.length;
        }
        expect(swept.symbols).toBeGreaterThan(20);
        expect(swept.packages).toBeGreaterThan(3);
      } finally {
        await memory.close();
        await graph.close();
      }
    },
  );
});
