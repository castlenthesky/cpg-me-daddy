// verifySchemaRoundTrip (issue 114): a store gives back every edge type between every pair of labels the
// schema allows. The rows are made from CPG_SCHEMA and name no label's key, so a new label, key or edge type
// is covered by itself, and the first test fails by name for a pair this file does not write. MemoryStore
// (packages/sink/src/memory-store.round-trip.test.ts) and FalkorStore (src/falkor/round-trip.integration.
// test.ts) run this identical suite. Expected values are the rows written, never another store's answer.

import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  PropertySpec,
} from '@cpg/model';
import { EDGE_TYPES, makeNodeId, NODE_LABELS, nodeSpec } from '@cpg/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EdgeRow, GraphStore, NodeRow, WriteOp } from '../../src/contract';
import { contractFixtures as f } from './graph-store-contract';

export interface SchemaRoundTripHarness {
  readonly store: GraphStore;
  /** The store's whole-graph read (controller decision 198a). */
  readAll(): Promise<GraphPayload>;
  /** Adds overlay rows, which no WriteOp carries while planOverlay is a SEAT (U10). */
  writeOverlay(nodes: readonly NodeRow[], edges: readonly EdgeRow[]): Promise<void>;
  /** Run after each test (FalkorStore: schema conformance and the graph invariants). */
  verify?(): Promise<void>;
  teardown(): Promise<void>;
}

const FILE = 'a.py';

function valueOf(spec: PropertySpec): unknown {
  if (spec.type === 'string[]') return [`${spec.name} 1`, `${spec.name} 2`];
  if (spec.type === 'int') return 3;
  if (spec.type === 'float') return 0.5;
  if (spec.type === 'bool') return true;
  return spec.enumValues?.[0] ?? `a ${spec.name}`;
}
const valuesOf = (specs: readonly PropertySpec[]): Record<string, unknown> =>
  Object.fromEntries(specs.map((spec) => [spec.name, valueOf(spec)]));

/** Two rows of `label` with every property the schema gives it, or the two files of f.TREE. */
function rowsOf(label: NodeLabel): readonly NodeRow[] {
  const spec = nodeSpec(label);
  const keyProp = spec?.key[0];
  if (spec === undefined || keyProp === undefined) return [];
  if (label === 'FILE') return [FILE, 'pkg/b.py'].map((key) => ({ label, key, properties: {} }));
  if (label === 'DIRECTORY') return ['.', 'pkg'].map((key) => ({ label, key, properties: {} }));
  const fileOwned = spec.ownership === 'file-owned';
  // An id travels in the row's key alone; any other key is a property too (FalkorStore.readAll's contract).
  const values = valuesOf(spec.properties.filter((property) => property.name !== 'id'));
  return [0, 1].map((n) => {
    const key = fileOwned ? `file:${FILE}:${label}:x${n}` : `the ${label} ${n}`;
    const own = fileOwned ? { file: FILE, revision_id: f.REV_A } : {};
    return {
      label,
      key,
      properties: { ...values, ...own, ...(keyProp === 'id' ? {} : { [keyProp]: key }) },
    };
  });
}
const ROWS: ReadonlyMap<string, readonly NodeRow[]> = new Map(
  NODE_LABELS.map((spec) => [spec.label, rowsOf(spec.label)]),
);

/**
 * For each pair of labels `type` may join: the first row of the one to each row of the other but itself. A
 * file's own write may reach no FILE but its own (C-STORE L-03).
 */
function edgesOf(type: EdgeType): EdgeRow[] {
  const spec = EDGE_TYPES.find((each) => each.type === type);
  if (spec === undefined) return [];
  const mayReach = (to: NodeRow): boolean =>
    spec.ownership !== 'file-owned' || to.label !== 'FILE' || to.key === FILE;
  return spec.from.flatMap((fromLabel) =>
    spec.to.flatMap((toLabel) => {
      const [from] = ROWS.get(fromLabel) ?? [];
      if (from === undefined) return [];
      return (ROWS.get(toLabel) ?? [])
        .filter((to) => to !== from && mayReach(to))
        .map((to) => ({
          type,
          fromLabel,
          fromKey: from.key,
          toLabel,
          toKey: to.key,
          properties: valuesOf(spec.properties),
        }));
    }),
  );
}
const owned = (...ownerships: readonly string[]) => ({
  nodes: NODE_LABELS.filter((spec) => ownerships.includes(spec.ownership)).flatMap(
    (spec) => ROWS.get(spec.label) ?? [],
  ),
  edges: EDGE_TYPES.filter((spec) => ownerships.includes(spec.ownership)).flatMap((spec) =>
    edgesOf(spec.type),
  ),
});
const TREE = owned('filesystem');
const CODE = owned('file-owned', 'identity');
const OVERLAY = owned('overlay');
const ALL_EDGES: readonly EdgeRow[] = [...TREE.edges, ...CODE.edges, ...OVERLAY.edges];

/** `label`'s node id (C-MODEL): a path's own form, else the key. */
function idOf(label: NodeLabel, key: string): string {
  if (label === 'FILE') return makeNodeId({ form: 'file', path: f.wp(key) });
  if (label === 'DIRECTORY') return makeNodeId({ form: 'directory', path: f.wp(key) });
  return key;
}
/** A row as a payload holds it. */
export function nodeOf({ label, key, properties }: NodeRow): GraphNode {
  const name = properties['name'];
  const node = { id: idOf(label, key), type: label, data: properties };
  return typeof name === 'string' ? { ...node, name } : node;
}
export function edgeOf(row: EdgeRow): GraphEdge {
  const ends = {
    source: idOf(row.fromLabel, row.fromKey),
    target: idOf(row.toLabel, row.toKey),
    type: row.type,
  };
  return Object.keys(row.properties).length > 0 ? { ...ends, data: row.properties } : ends;
}

const textOf = (item: object): string =>
  JSON.stringify(Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1)));
/** In one order, whatever the store's own. */
const sorted = <T extends object>(items: readonly T[]): T[] =>
  items.toSorted((a, b) => (textOf(a) < textOf(b) ? -1 : 1));
const inTree = (node: { readonly type: string }): boolean =>
  node.type === 'FILE' || node.type === 'DIRECTORY';

const writeCode = (seq: number): WriteOp => f.replace(FILE, seq, f.REV_A, CODE.nodes, CODE.edges);

export function verifySchemaRoundTrip(
  name: string,
  createHarness: () => Promise<SchemaRoundTripHarness>,
  options: { readonly skip?: boolean } = {},
): void {
  describe.skipIf(options.skip ?? false)(`${name}: every edge of the schema (issue 114)`, () => {
    let h: SchemaRoundTripHarness;
    beforeEach(async () => {
      h = await createHarness();
      await h.store.open();
      await h.store.write(f.TREE);
      await h.store.write(writeCode(1));
    });
    afterEach(async () => {
      try {
        await h.verify?.();
      } finally {
        await h.teardown();
      }
    });

    it('readAll gives back every edge type between every pair of labels it may join, and every node', async () => {
      await h.writeOverlay(OVERLAY.nodes, OVERLAY.edges);
      const payload = await h.readAll();
      const labels = new Map(payload.nodes.map((node) => [node.id, node.type]));
      const pairs = payload.edges.map(
        (edge) => `${labels.get(edge.source)} -${edge.type}-> ${labels.get(edge.target)}`,
      );
      expect([...new Set(pairs)].toSorted()).toEqual(
        EDGE_TYPES.flatMap((spec) =>
          spec.from.flatMap((from) => spec.to.map((to) => `${from} -${spec.type}-> ${to}`)),
        ).toSorted(),
      );
      // f.TREE links '.' to both its entries and 'pkg' to its file: one HAS_ENTRY more than TREE has.
      expect(sorted(payload.edges.filter((edge) => edge.type !== 'HAS_ENTRY'))).toEqual(
        sorted(ALL_EDGES.filter((edge) => edge.type !== 'HAS_ENTRY').map(edgeOf)),
      );
      expect(sorted(payload.nodes.filter((node) => !inTree(node)))).toEqual(
        sorted([...CODE.nodes, ...OVERLAY.nodes].map(nodeOf)),
      );
      expect(
        payload.nodes
          .filter(inTree)
          .map((node) => node.id)
          .toSorted(),
      ).toEqual(TREE.nodes.map((row) => idOf(row.label, row.key)).toSorted());
    });

    it('readFile gives back every edge that leaves the file, whatever its target is keyed on', async () => {
      await h.writeOverlay(OVERLAY.nodes, OVERLAY.edges);
      const own = new Set([FILE, ...CODE.nodes.map((row) => row.key)]);
      const leaves = (row: EdgeRow): boolean =>
        own.has(row.fromKey) && nodeSpec(row.fromLabel)?.ownership !== 'identity';
      const { nodes, edges } = await h.store.readFile(f.wp(FILE));
      expect(sorted(edges)).toEqual(sorted(ALL_EDGES.filter(leaves)));
      expect(sorted(nodes.filter((row) => row.label !== 'FILE'))).toEqual(
        sorted(CODE.nodes.filter((row) => nodeSpec(row.label)?.ownership === 'file-owned')),
      );
    });

    it('nodeKeys gives back the key of every row', async () => {
      await h.writeOverlay(OVERLAY.nodes, OVERLAY.edges);
      for (const [label, rows] of ROWS) {
        const spec = NODE_LABELS.find((each) => each.label === label);
        if (spec === undefined || rows.length === 0) continue;
        const keys = await h.store.nodeKeys(spec.label);
        expect([label, keys.toSorted()]).toEqual([label, rows.map((row) => row.key).toSorted()]);
      }
    });

    it('the same rows again are unchanged: the comparison finds every edge by its ends', async () => {
      const before = await h.readAll();
      expect(await h.store.write(writeCode(2))).toMatchObject({
        applied: false,
        notApplied: { reason: 'revision-unchanged', revision_id: f.REV_A },
      });
      expect(await h.readAll()).toEqual(before);
    });

    it('delete-file leaves no edge of the file and nothing that only the file reached', async () => {
      await h.store.write(f.del(FILE, 2));
      const payload = await h.readAll();
      expect([...new Set(payload.edges.map((edge) => edge.type))]).toEqual(['HAS_ENTRY']);
      // A TAG is never swept (C-STORE INV-25).
      expect([...new Set(payload.nodes.map((node) => node.type))].toSorted()).toEqual([
        'DIRECTORY',
        'FILE',
        'TAG',
      ]);
    });
  });
}
