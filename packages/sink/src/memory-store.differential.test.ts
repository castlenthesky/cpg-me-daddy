// The differential test for BMO-153 (controller decision 167): seeded random op sequences through
// the shipped MemoryStore and through the oracle (../test/oracle, the whole-graph store of master
// 833e244, kept test-only) give byte-identical results: each op's receipt or error, and after each
// op readAll (node and edge order included), inspect, fileStates, staleNodes, stats, nodeKeys per
// label, readFile per file and the audit log. Small alphabets of files, ids, SYMBOLs, names and
// values make collisions, orphans, re-adds, repeated triples, stale seqs and unchanged revisions
// happen; the anti-vacuity counts check that they did. After the implementation (S64-1 reversed): a
// snapshot may repeat a node id, as verify's id-uniqueness tests plant one, and the writes after it
// must treat each copy as the oracle does. BMO-153 part 2 (controller decision 169): merge-filesystem,
// the delta apply and the reads leave the whole payload, so the sequences also reach the shapes they
// index (nested and repeated removals, entries keyed by id, every delta outcome, a re-add into the
// last of a repeated id), the reads cover more paths, and readShared must equal readAll and stay as
// it was read through every later step.

import type { GraphDelta, GraphEdge, GraphNode, NodeLabel, WorkspacePath } from '@cpg/model';
import { isWorkspacePath, makeNodeId, NODE_LABELS, removedIdsOf } from '@cpg/model';
import type { EdgeRow, NodeRow, Properties, WriteOp } from '@cpg/store';
import { storeErrorCode } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { createMemoryStore as createOracle } from '../test/oracle/memory-store';
import { makeDelta } from './delta';
import { createMemoryStore, type MemoryStore } from './memory-store';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

// ── a test-local generator: an LCG read from its high bits (its low bits alternate) ──
interface Rng {
  int(n: number): number;
  chance(p: number): boolean;
  pick<T>(xs: readonly T[]): T;
}
function rng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state >>> 16;
  };
  return {
    int: (n) => next() % n,
    chance: (p) => next() / 65_536 < p,
    pick: (xs) => {
      const value = xs[next() % xs.length];
      if (value === undefined) throw new Error('test bug: pick from an empty list');
      return value;
    },
  };
}
function shuffled<T>(r: Rng, xs: readonly T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = r.int(i + 1);
    const a = out[i];
    const b = out[j];
    if (a === undefined || b === undefined) throw new Error('test bug: shuffle');
    out[i] = b;
    out[j] = a;
  }
  return out;
}

// ── the alphabets ──
const FILES = ['a.py', 'b.py', 'pkg/c.py'] as const;
const DIRS = ['.', 'pkg'] as const;
// BMO-153 part 2: a nested directory and its file, written by merge-filesystem alone.
const NESTED_DIR = 'pkg/sub';
const NESTED_FILE = 'pkg/sub/d.py';
const REVS = ['a1'.repeat(32), 'b2'.repeat(32)] as const;
const SYMS = ['`a.py`/', '`a.py`/f().', '`b.py`/g().', '`pkg/c.py`/h().', '`ext`/x.'] as const;
const TAGS = ['t1', 't2'] as const;
const SYMBOL_IDS: ReadonlySet<string> = new Set(SYMS);
const NAMES = ['f', 'g', null] as const;
const STATUSES = ['resolved', 'unresolved', null] as const;
// BMO-186 (C-STORE INV-30): the extraction builds a replace-file names.
const BUILDS = ['e1'.repeat(32), 'e2'.repeat(32)] as const;
type OwnedLabel = 'MODULE' | 'METHOD' | 'CALL' | 'IMPORT';
const OWNED_PARTS: readonly (readonly [OwnedLabel, string])[] = [
  ['MODULE', '$root'],
  ['METHOD', 'm0'],
  ['METHOD', 'm1'],
  ['CALL', '$root:0'],
  ['CALL', '$root:1'],
  ['IMPORT', '$root:0'],
];
const fileId = (path: string): string => makeNodeId({ form: 'file', path: wp(path) });
const dirId = (path: string): string => makeNodeId({ form: 'directory', path: wp(path) });
const ownedId = (file: string, [label, part]: readonly [OwnedLabel, string]): string =>
  `${fileId(file)}:${label}:${part}`;
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const LABELS = NODE_LABELS.map((spec) => spec.label);

type Ref = readonly [NodeLabel, string];
const row = (label: NodeLabel, key: string, properties: Properties): NodeRow => ({
  label,
  key,
  properties,
});
const edgeRow = (
  type: EdgeRow['type'],
  [fromLabel, fromKey]: Ref,
  [toLabel, toKey]: Ref,
  properties: Properties = {},
): EdgeRow => ({
  type,
  fromLabel,
  fromKey,
  toLabel,
  toKey,
  properties,
});
/** A row or edge whose value structuredClone refuses (a DataCloneError on the way in). */
const UNCLONABLE: Properties = { call: () => 1 };

// ── the op generators ──
interface Step {
  readonly kind: 'write' | 'delta' | 'snapshot' | 'seq';
  readonly op?: WriteOp;
  readonly delta?: GraphDelta;
  readonly snapshot?: { readonly payload: unknown; readonly seq: number };
}

function replaceOp(r: Rng, seq: number): WriteOp {
  const file = r.pick(FILES);
  const rev = r.pick(REVS);
  // A well-formed op names only its own rows and defines each SYMBOL it writes, so it applies and
  // its identity edges outlive the sweep; the others draw from everything, and most are refused.
  const wellFormed = r.chance(0.5);
  const rows: NodeRow[] = [];
  for (const part of OWNED_PARTS) {
    if (!r.chance(0.6)) continue;
    const properties: Record<string, unknown> = {
      file,
      revision_id: rev,
      name: r.pick(NAMES),
      range: r.pick(['1:0-2:0', '3:0-4:0']),
    };
    if (part[0] === 'CALL' || part[0] === 'IMPORT') {
      properties['resolution_status'] = r.pick(STATUSES);
    }
    rows.push(row(part[0], ownedId(file, part), properties));
  }
  for (const fqn of SYMS) {
    if (r.chance(0.3))
      rows.push(row('SYMBOL', fqn, { fqn, kind: r.pick(['function', 'module', null]) }));
  }
  for (const tag of TAGS) {
    if (r.chance(0.15)) rows.push(row('TAG', tag, { name: tag }));
  }
  if (r.chance(0.5)) {
    rows.push(row('FILE', file, { interface_hash: r.pick(REVS), loc: r.pick([1, 2, null]) }));
  }
  const odd = !wellFormed;
  if (odd && r.chance(0.08))
    rows.push(row('SYMBOL', '`ext`/bad.', { fqn: '`ext`/bad.', ...UNCLONABLE }));
  if (odd && r.chance(0.06))
    rows.push(
      Object.assign(row('METHOD', `${fileId(file)}:METHOD:z`, { file }), { label: 'BOGUS' }),
    );
  if (odd && r.chance(0.08)) {
    const other = r.pick(FILES);
    rows.push(row('METHOD', ownedId(other, ['METHOD', 'm0']), { file: other, revision_id: rev }));
  }

  // Endpoints: this op's rows, or held nodes (another file's id, a SYMBOL or TAG it does not write).
  const own = (label: OwnedLabel): Ref => {
    const mine = rows.filter((x) => x.label === label && x.key.startsWith(`${fileId(file)}:`));
    if (mine.length > 0 && (wellFormed || r.chance(0.85))) {
      const chosen = r.pick(mine);
      return [chosen.label, chosen.key];
    }
    const parts = OWNED_PARTS.filter((part) => part[0] === label);
    if (wellFormed) {
      const added = row(label, ownedId(file, r.pick(parts)), { file, revision_id: rev });
      if (!rows.some((x) => x.label === label && x.key === added.key)) rows.push(added);
      return [label, added.key];
    }
    return [label, ownedId(r.chance(0.8) ? file : r.pick(FILES), r.pick(parts))];
  };
  const symbolRef = (): Ref => {
    const written = rows.filter((x) => x.label === 'SYMBOL' && x.key !== '`ext`/bad.');
    if (wellFormed && written.length > 0 && r.chance(0.8)) return ['SYMBOL', r.pick(written).key];
    return ['SYMBOL', r.pick(SYMS)];
  };
  const edges: EdgeRow[] = [];
  if (wellFormed) {
    for (const symbol of rows.filter((x) => x.label === 'SYMBOL')) {
      edges.push(edgeRow('DEFINES', own('MODULE'), ['SYMBOL', symbol.key]));
    }
  }
  const count = r.int(8);
  for (let i = 0; i < count; i += 1) {
    if (edges.length > 0 && r.chance(0.15)) {
      const again = r.pick(edges);
      edges.push({ ...again, properties: { status: r.pick(STATUSES), weight: r.pick([1, 2]) } });
      continue;
    }
    const shape = r.int(9);
    if (shape === 0)
      edges.push(edgeRow('DECLARES', own('MODULE'), own(r.chance(0.5) ? 'METHOD' : 'IMPORT')));
    else if (shape === 1)
      edges.push(edgeRow('DEFINES', own(r.chance(0.5) ? 'MODULE' : 'METHOD'), symbolRef()));
    else if (shape === 2)
      edges.push(edgeRow('CALLS', own('CALL'), symbolRef(), { status: r.pick(STATUSES) }));
    else if (shape === 3)
      edges.push(edgeRow('IMPORTS', own('IMPORT'), symbolRef(), { status: r.pick(STATUSES) }));
    else if (shape === 4) edges.push(edgeRow('IN_SCOPE', own('CALL'), own('MODULE')));
    else if (shape === 5)
      edges.push(
        edgeRow('SOURCE_FILE', own('MODULE'), [
          'FILE',
          wellFormed || r.chance(0.9) ? file : r.pick(FILES),
        ]),
      );
    else if (shape === 6)
      edges.push(edgeRow('ALIAS_OF', symbolRef(), symbolRef(), { via: r.pick(['x', 'y', null]) }));
    else if (shape === 7) edges.push(edgeRow('TAGGED_BY', symbolRef(), ['TAG', r.pick(TAGS)]));
    else edges.push(edgeRow('INHERITS_FROM', own('METHOD'), symbolRef()));
  }
  if (odd && r.chance(0.08)) edges.push(edgeRow('ALIAS_OF', symbolRef(), symbolRef(), UNCLONABLE));
  if (odd && r.chance(0.04)) edges.push(edgeRow('DEPENDS_ON', ['FILE', file], ['FILE', file]));
  const nodes = shuffled(r, rows);
  // BMO-186 (INV-30), drawn last: mostly the first build, so replays stay revision-unchanged;
  // sometimes the second, which rewrites a file at its own revision; an odd op sometimes none or ''.
  const build: unknown =
    odd && r.chance(0.06)
      ? r.chance(0.5)
        ? undefined
        : ''
      : r.chance(0.8)
        ? BUILDS[0]
        : BUILDS[1];
  const op = {
    kind: 'replace-file',
    file: wp(file),
    seq,
    revision_id: rev,
    ...(build === undefined ? {} : { build }),
    nodes,
    edges,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an odd op is ill-typed on purpose
  return op as WriteOp;
}

function mergeOp(r: Rng, everything: boolean): WriteOp {
  const directories = DIRS.filter(() => everything || r.chance(0.4)).map((path) =>
    row('DIRECTORY', path, { path, name: base(path), status: r.pick(['ready', 'scanning', null]) }),
  );
  const files = FILES.filter(() => everything || r.chance(0.5)).map((path) =>
    row('FILE', path, {
      path,
      name: base(path),
      language: 'python',
      content_hash: r.pick(REVS),
      revision_id: r.pick(REVS),
      size: r.pick([1, 2, null]),
    }),
  );
  const LINKS: readonly (readonly [Ref, Ref])[] = [
    [
      ['DIRECTORY', '.'],
      ['DIRECTORY', 'pkg'],
    ],
    [
      ['DIRECTORY', '.'],
      ['FILE', 'a.py'],
    ],
    [
      ['DIRECTORY', '.'],
      ['FILE', 'b.py'],
    ],
    [
      ['DIRECTORY', 'pkg'],
      ['FILE', 'pkg/c.py'],
    ],
  ];
  const links = LINKS.filter(() => everything || r.chance(0.3)).map(([from, to]) =>
    edgeRow('HAS_ENTRY', from, to, { weight: r.pick([1, null]) }),
  );
  if (r.chance(0.3)) {
    directories.push(row('DIRECTORY', NESTED_DIR, { path: NESTED_DIR, name: 'sub' }));
    files.push(row('FILE', NESTED_FILE, { path: NESTED_FILE, name: 'd.py', size: r.pick([1, 2]) }));
    links.push(edgeRow('HAS_ENTRY', ['DIRECTORY', 'pkg'], ['DIRECTORY', NESTED_DIR]));
    links.push(edgeRow('HAS_ENTRY', ['DIRECTORY', NESTED_DIR], ['FILE', NESTED_FILE]));
  }
  if (!everything && r.chance(0.1) && links.length > 0) links.push(r.pick(links));
  const removals: WorkspacePath[] = [];
  if (!everything && r.chance(0.25)) {
    const pool = [
      'a.py',
      'b.py',
      'pkg/c.py',
      'pkg',
      'nope.py',
      NESTED_DIR,
      NESTED_FILE,
      'file:a.py',
    ];
    removals.push(wp(r.pick(pool)));
    if (r.chance(0.3)) removals.push(wp(r.pick(pool)));
  }
  if (!everything && r.chance(0.02)) removals.push(wp('.'));
  if (!everything && r.chance(0.02)) directories.push(row('FILE', 'pkg', { path: 'pkg' }));
  return { kind: 'merge-filesystem', directories, files, links, moves: [], removals };
}

function deltaOf(
  r: Rng,
  highWater: number,
  held: readonly GraphNode[],
  heldEdges: readonly GraphEdge[],
): GraphDelta | undefined {
  const file = r.pick(FILES);
  // BMO-153 part 2: a fractional seq passes the sink's own checks and is applyGraphDelta's gap.
  const seqRoll = r.int(100);
  const seq =
    seqRoll < 80
      ? highWater + 1
      : seqRoll < 87
        ? highWater + 2
        : seqRoll < 94
          ? highWater
          : highWater + 0.5;
  const producer = r.chance(0.6) ? 'code' : 'filesystem';
  const removedNodeIds: string[] = [];
  const count = r.int(3);
  for (let i = 0; i < count; i += 1) removedNodeIds.push(ownedId(file, r.pick(OWNED_PARTS)));
  const removedSymbolIds = r.chance(0.15) ? [r.pick(SYMS)] : undefined;
  const addedNodes: GraphNode[] = [];
  const nodeCount = r.int(4);
  for (let i = 0; i < nodeCount; i += 1) {
    const shape = r.int(6);
    const owner = r.pick(FILES);
    if (shape === 0) {
      const part = r.pick(OWNED_PARTS);
      addedNodes.push({
        id: ownedId(owner, part),
        type: part[0],
        data: { file: owner, name: 'd' },
      });
    } else if (shape === 1) {
      const fqn = r.pick(SYMS);
      addedNodes.push({
        id: fqn,
        type: 'SYMBOL',
        data: { fqn, kind: r.pick(['function', 'class']) },
      });
    } else if (shape === 2) {
      addedNodes.push({
        id: fileId(owner),
        type: 'FILE',
        data: { path: owner, interface_hash: r.pick(REVS) },
      });
    } else if (shape === 3) {
      // A label outside the schema: file-owned by rule, and a re-add merges its data shallowly,
      // so its file can change in place.
      addedNodes.push({
        id: `${fileId(file)}:WIDGET:w${String(r.int(2))}`,
        type: 'WIDGET',
        data: { file: owner },
      });
    } else if (shape === 4 && held.length > 0) {
      const other = r.pick(held);
      addedNodes.push({
        id: other.id,
        type: r.chance(0.2) ? 'TAG' : other.type,
        data: { note: r.int(3) },
      });
    } else {
      addedNodes.push({ id: r.pick(TAGS), type: 'TAG', data: { name: 't' } });
    }
  }
  // BMO-153 part 2: the same id added twice in one delta (the second merges into the first).
  const twice = addedNodes.at(-1);
  if (twice !== undefined && r.chance(0.15)) {
    addedNodes.push({ ...twice, name: 'again', data: { ...twice.data, again: r.int(2) } });
  }
  const pool = [...held.map((node) => node.id), ...addedNodes.map((node) => node.id), 'ghost'];
  const addedEdges: GraphEdge[] = [];
  // A delta concatenates its edges, so one that repeats a held edge leaves its triple twice.
  if (heldEdges.length > 0 && r.chance(0.3)) {
    // Mostly an edge from a SYMBOL: a replace-file merges onto those, never onto its own file's.
    const fromSymbols = heldEdges.filter((edge) => SYMBOL_IDS.has(edge.source));
    const again = r.pick(fromSymbols.length > 0 && r.chance(0.8) ? fromSymbols : heldEdges);
    addedEdges.push({ ...again, data: { via: r.pick(['x', 'y']) } });
  }
  const edgeCount = r.int(3);
  for (let i = 0; i < edgeCount; i += 1) {
    addedEdges.push({
      source: r.pick(pool),
      target: r.pick(pool),
      type: r.pick(['ALIAS_OF', 'CALLS', 'TAGGED_BY']),
      ...(r.chance(0.5) ? { data: { via: r.pick(['x', 'y']) } } : {}),
    });
  }
  return makeDelta({
    seq,
    file: wp(file),
    revision_id: r.pick(REVS),
    producer,
    addedNodes,
    addedEdges,
    removedNodeIds,
    ...(removedSymbolIds === undefined ? {} : { removedSymbolIds }),
  });
}

function snapshotOf(
  r: Rng,
  highWater: number,
  held: readonly GraphNode[],
  edges: readonly GraphEdge[],
): Step {
  const drop = held.length > 0 && r.chance(0.7) ? r.pick(held).id : undefined;
  const nodes = held.filter((node) => node.id !== drop);
  const kept = edges.filter((edge) => edge.source !== drop && edge.target !== drop);
  if (r.chance(0.2) && !nodes.some((node) => node.id === 'snap')) {
    nodes.push({ id: 'snap', type: 'TAG', data: { name: 'snap' } });
  }
  if (r.chance(0.1)) kept.push({ source: 'snap', target: 'nowhere' });
  // After the implementation: a copy of a held id, with its own data, placed among the others.
  if (nodes.length > 0 && r.chance(0.35)) {
    const copy = r.pick(nodes);
    const at = r.int(nodes.length + 1);
    const data = r.chance(0.5) ? { ...copy.data, copy: r.int(3) } : { file: r.pick(FILES) };
    nodes.splice(at, 0, { ...copy, data });
  }
  const seq = r.chance(0.85) ? highWater + 1 + r.int(3) : highWater;
  return { kind: 'snapshot', snapshot: { payload: { seq, nodes, edges: kept }, seq } };
}

// ── running a step on a store, and reading everything a caller can read back ──
function describeError(error: unknown): unknown {
  if (!(error instanceof Error)) return { thrown: String(error) };
  const kind: unknown = 'kind' in error ? error.kind : undefined;
  // Round two (review 12): a SinkError's sink id and seq too.
  const sinkId: unknown = 'sinkId' in error ? error.sinkId : undefined;
  const seq: unknown = 'seq' in error ? error.seq : undefined;
  return {
    name: error.name,
    code: storeErrorCode(error),
    kind,
    message: error.message,
    sinkId,
    seq,
  };
}

/** The oracle is master's store, which has no readShared (BMO-153 part 2) and no raiseWriteSeq (U5). */
type Store = Omit<MemoryStore, 'readShared' | 'raiseWriteSeq'>;

async function run(store: Store, step: Step): Promise<string> {
  try {
    if (step.kind === 'write' && step.op !== undefined) {
      return JSON.stringify({ receipt: await store.write(step.op) });
    }
    if (step.kind === 'delta' && step.delta !== undefined) {
      const delta = makeDelta(step.delta);
      if (delta === undefined) return 'nothing to deliver';
      await store.onDelta(delta, { seq: step.delta.seq, cause: 'live' });
      return 'delivered';
    }
    if (step.kind === 'snapshot' && step.snapshot !== undefined) {
      const { payload, seq } = step.snapshot;
      if (!isPayloadShape(payload)) throw new Error('test bug: snapshot shape');
      await store.onSnapshot(payload, { seq, cause: 'resync' });
      return 'snapshotted';
    }
    return JSON.stringify({ seq: store.nextWriteSeq() });
  } catch (error) {
    return JSON.stringify({ error: describeError(error) });
  }
}

function isPayloadShape(value: unknown): value is Parameters<MemoryStore['onSnapshot']>[0] {
  return typeof value === 'object' && value !== null && 'nodes' in value && 'edges' in value;
}

const READS = [...FILES, 'pkg', NESTED_FILE, 'file:a.py', 'nope.py'];

async function observe(store: Store): Promise<string> {
  return JSON.stringify({
    all: await store.readAll(),
    inspect: await store.inspect(),
    files: await store.fileStates(),
    stale: await store.staleNodes(),
    stats: await store.stats(),
    keys: await Promise.all(LABELS.map((label) => store.nodeKeys(label))),
    read: await Promise.all(READS.map((file) => store.readFile(wp(file)))),
    audit: store.auditLog(),
  });
}

// ── the shapes the sequences must reach (anti-vacuity on the inputs) ──
interface Seen {
  [shape: string]: number;
}
const bump = (seen: Seen, shape: string): void => {
  seen[shape] = (seen[shape] ?? 0) + 1;
};
const tripleOf = (edge: GraphEdge): string => JSON.stringify([edge.source, edge.type, edge.target]);
function refId([label, key]: Ref): string {
  if (label === 'FILE') return fileId(key);
  if (label === 'DIRECTORY') return dirId(key);
  return key;
}

function tally(seen: Seen, step: Step, outcome: string, before: Graphish, after: Graphish): void {
  if (outcome.includes('"removedSymbolIds"')) bump(seen, 'sweep');
  if (outcome.includes('"revision-unchanged"')) bump(seen, 'revision-unchanged');
  if (outcome.includes('"stale-seq"')) bump(seen, 'stale-seq');
  for (const code of ['WRITE_SHAPE_VIOLATION', 'OWNERSHIP_VIOLATION', 'UNSAFE_DELETE_REFUSED']) {
    if (outcome.includes(`"${code}"`)) bump(seen, code);
  }
  if (outcome.includes('"DataCloneError"')) bump(seen, 'DataCloneError');
  if (outcome.includes('"malformed"')) bump(seen, `malformed ${step.kind}`);
  if (outcome.includes('"out-of-order"')) bump(seen, 'out-of-order');
  if (step.kind === 'snapshot' && outcome === 'snapshotted') bump(seen, 'snapshot');
  const ids = before.nodes.map((node) => node.id);
  if (
    new Set(ids).size < ids.length &&
    step.kind === 'write' &&
    outcome.includes('"applied":true')
  ) {
    bump(seen, `${step.op?.kind ?? 'write'} on a graph holding a repeated id`);
  }
  const counts = new Map<string, number>();
  for (const edge of before.edges)
    counts.set(tripleOf(edge), (counts.get(tripleOf(edge)) ?? 0) + 1);
  if ([...counts.values()].some((n) => n > 1)) bump(seen, 'graph with a repeated triple');
  const op = step.op;
  if (op?.kind === 'replace-file') {
    const fileBuild = before.nodes.find((node) => node.id === fileId(op.file))?.data?.[
      'extract_build'
    ];
    if (
      outcome.includes('"applied":true') &&
      typeof fileBuild === 'string' &&
      fileBuild !== op.build
    ) {
      bump(seen, 'replace-file over a FILE another build wrote');
    }
    if (
      (typeof op.build !== 'string' || op.build === '') &&
      outcome.includes('"WRITE_SHAPE_VIOLATION"')
    ) {
      bump(seen, 'replace-file with no build');
    }
  }
  if (op?.kind === 'replace-file' && outcome.includes('"applied":true')) {
    const owned = new Set(
      before.nodes.filter((node) => node.data?.['file'] === op.file).map((node) => node.id),
    );
    for (const edge of op.edges) {
      const triple = JSON.stringify([
        refId([edge.fromLabel, edge.fromKey]),
        edge.type,
        refId([edge.toLabel, edge.toKey]),
      ]);
      const held = counts.get(triple) ?? 0;
      if (held > 0 && !owned.has(refId([edge.fromLabel, edge.fromKey])))
        bump(seen, 'merge onto a held edge');
      if (held > 1 && !owned.has(refId([edge.fromLabel, edge.fromKey]))) {
        bump(seen, 'merge onto the first of a repeated triple');
      }
    }
  }
  if (op?.kind === 'merge-filesystem' && outcome.includes('"applied":true')) {
    if (
      op.links.some((link) =>
        counts.has(
          JSON.stringify([
            refId([link.fromLabel, link.fromKey]),
            link.type,
            refId([link.toLabel, link.toKey]),
          ]),
        ),
      )
    ) {
      bump(seen, 'link already held');
    }
  }
  for (const entry of after.audit.slice(before.audit.length)) {
    if (entry.scope.kind === 'subtree' && entry.nodesDeleted >= 2) bump(seen, 'subtree removal');
  }
  // C-STORE INV-29 (sprint 89g, decision 291): fileStates reports such a file's path.
  const filePaths = new Set(
    after.nodes.filter((node) => node.type === 'FILE').map((node) => node.data?.['path']),
  );
  if (
    after.nodes.some(
      (node) =>
        node.type !== 'FILE' &&
        typeof node.data?.['file'] === 'string' &&
        !filePaths.has(node.data['file']),
    )
  ) {
    bump(seen, 'code with no FILE');
  }
  const beforeIds = new Map(before.nodes.map((node) => [node.id, node]));
  for (const node of after.nodes) {
    const prior = beforeIds.get(node.id);
    if (prior !== undefined && prior.data?.['file'] !== node.data?.['file']) {
      bump(seen, 'a node changed its file');
    }
  }
  const afterIds = new Set(after.nodes.map((node) => node.id));
  for (const id of before.removedEver) {
    if (afterIds.has(id) && !beforeIds.has(id)) bump(seen, 'a removed id came back');
  }
  tallyPart2(seen, step, outcome, before, after);
}

const isEntry = (node: GraphNode): boolean => node.type === 'DIRECTORY' || node.type === 'FILE';

/** The shapes BMO-153 part 2 (decision 169) indexes: deltas, removals, entry keys, files. */
function tallyPart2(
  seen: Seen,
  step: Step,
  outcome: string,
  before: Graphish,
  after: Graphish,
): void {
  const idCounts = new Map<string, number>();
  for (const node of before.nodes) idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
  const delta = step.delta;
  if (step.kind === 'delta' && delta !== undefined) {
    if (!Number.isInteger(delta.seq) && outcome.includes('"out-of-order"')) bump(seen, 'delta gap');
    for (const code of ['readd-without-removal', 'type-conflict']) {
      if (outcome.includes(code)) bump(seen, `delta ${code}`);
    }
    const removed = new Set(removedIdsOf(delta));
    const added = delta.addedNodes.map((node) => node.id);
    if (outcome === 'delivered' && delta.seq === before.seq + 1) {
      if (added.some((id) => !removed.has(id) && (idCounts.get(id) ?? 0) > 1)) {
        bump(seen, 'delta merges into the last of a repeated id');
      }
      if (new Set(added).size < added.length) bump(seen, 'delta adds an id twice');
    }
  }
  const op = step.op;
  if (op?.kind === 'merge-filesystem') {
    if (outcome.includes('dangling link')) bump(seen, 'merge-filesystem dangling link');
    const takenEarlier = op.removals.some((path, at) =>
      op.removals.slice(0, at).some((prior) => path === prior || path.startsWith(`${prior}/`)),
    );
    if (takenEarlier && outcome.includes('"applied":true')) {
      bump(seen, 'a removal after one that took its path');
    }
    for (const entry of after.audit.slice(before.audit.length)) {
      if (entry.scope.kind === 'subtree' && entry.nodesDeleted >= 3)
        bump(seen, 'nested subtree removal');
    }
  }
  if (before.nodes.some((node) => isEntry(node) && typeof node.data?.['path'] !== 'string')) {
    bump(seen, 'a graph holding an entry keyed by its id');
  }
  const unowned = new Set(['SYMBOL', 'TAG', 'FILE', 'DIRECTORY']);
  if (
    before.nodes.some((node) => unowned.has(node.type) && typeof node.data?.['file'] === 'string')
  ) {
    bump(seen, 'a graph holding a file on a label no file owns');
  }
}

interface Graphish {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly audit: readonly {
    readonly scope: { readonly kind: string };
    readonly nodesDeleted: number;
  }[];
  readonly removedEver: ReadonlySet<string>;
  /** Round two (review 14): the graph's seq, so a no-op delta is told from an applied one. */
  readonly seq: number;
}

const BATCHES = [1, 31, 61, 91, 121, 151, 181, 211, 241, 271];
const SEEDS_PER_BATCH = 30;
const STEPS = 60;
const SHAPES = [
  'sweep',
  'revision-unchanged',
  'stale-seq',
  'WRITE_SHAPE_VIOLATION',
  'OWNERSHIP_VIOLATION',
  'UNSAFE_DELETE_REFUSED',
  'DataCloneError',
  'malformed delta',
  'malformed snapshot',
  'out-of-order',
  'snapshot',
  'graph with a repeated triple',
  'merge onto a held edge',
  'merge onto the first of a repeated triple',
  'link already held',
  'subtree removal',
  'a node changed its file',
  'a removed id came back',
  'replace-file on a graph holding a repeated id',
  'delete-file on a graph holding a repeated id',
  'merge-filesystem on a graph holding a repeated id',
  'delta gap',
  'delta readd-without-removal',
  'delta type-conflict',
  'delta merges into the last of a repeated id',
  'delta adds an id twice',
  'merge-filesystem dangling link',
  'a removal after one that took its path',
  'nested subtree removal',
  'a graph holding an entry keyed by its id',
  'a graph holding a file on a label no file owns',
  'code with no FILE',
  'replace-file over a FILE another build wrote',
  'replace-file with no build',
];

/** One seeded sequence through both stores: the first divergence, or undefined. */
async function runSeed(seed: number, seen: Seen): Promise<string | undefined> {
  const r = rng(seed * 7919);
  const shipped = createMemoryStore({ now: () => 7 });
  const oracle: Store = createOracle({ now: () => 7 });
  await Promise.all([shipped.open(), oracle.open()]);
  const removedEver = new Set<string>();
  let seq = 0;
  for (let index = 0; index < STEPS; index += 1) {
    // oxlint-disable-next-line no-await-in-loop
    const before = await oracle.readAll();
    const highWater = before.seq;
    const roll = index === 0 ? 0 : r.int(100);
    let step: Step;
    if (roll < 15) step = { kind: 'write', op: mergeOp(r, index === 0) };
    else if (roll < 60) {
      seq = r.chance(0.1) ? Math.max(0, seq - r.int(6)) : seq + 1;
      step = { kind: 'write', op: replaceOp(r, seq) };
    } else if (roll < 70) {
      seq = r.chance(0.1) ? Math.max(0, seq - r.int(6)) : seq + 1;
      step = { kind: 'write', op: { kind: 'delete-file', file: wp(r.pick(FILES)), seq } };
    } else if (roll < 90) {
      const delta = deltaOf(r, highWater, before.nodes, before.edges);
      step = delta === undefined ? { kind: 'seq' } : { kind: 'delta', delta };
    } else if (roll < 94) step = snapshotOf(r, highWater, before.nodes, before.edges);
    else step = { kind: 'seq' };

    const auditBefore = oracle.auditLog();
    // oxlint-disable-next-line no-await-in-loop
    const shared = await shipped.readShared();
    const sharedText = JSON.stringify(shared);
    // oxlint-disable-next-line no-await-in-loop
    const [got, want] = await Promise.all([run(shipped, step), run(oracle, step)]);
    // oxlint-disable-next-line no-await-in-loop
    const [gotState, wantState] = await Promise.all([observe(shipped), observe(oracle)]);
    const what = step.op?.kind ?? step.kind;
    if (got !== want || gotState !== wantState) {
      return `seed ${String(seed)} step ${String(index)} ${what}: ${got === want ? 'state' : `${got} vs ${want}`}`;
    }
    // oxlint-disable-next-line no-await-in-loop
    const [sharedNow, copied] = await Promise.all([shipped.readShared(), shipped.readAll()]);
    if (
      JSON.stringify(sharedNow) !== JSON.stringify(copied) ||
      JSON.stringify(shared) !== sharedText
    ) {
      return `seed ${String(seed)} step ${String(index)} ${what}: readShared`;
    }
    // oxlint-disable-next-line no-await-in-loop
    const after = await oracle.readAll();
    const afterIds = new Set(after.nodes.map((node) => node.id));
    tally(
      seen,
      step,
      want,
      {
        nodes: before.nodes,
        edges: before.edges,
        audit: auditBefore,
        removedEver,
        seq: before.seq,
      },
      {
        nodes: after.nodes,
        edges: after.edges,
        audit: oracle.auditLog(),
        removedEver,
        seq: after.seq,
      },
    );
    for (const node of before.nodes) if (!afterIds.has(node.id)) removedEver.add(node.id);
  }
  return undefined;
}

describe('MemoryStore against the whole-graph oracle (BMO-153, controller decision 167)', () => {
  const seen: Seen = {};

  // Round two (review d): ten batches of 30 seeds, each with its own timeout, instead of one test.
  it.each(BATCHES)(
    `gives the same results on ${String(SEEDS_PER_BATCH)} seeded sequences of ${String(STEPS)} steps from seed %i`,
    async (first) => {
      const problems: string[] = [];
      for (let seed = first; seed < first + SEEDS_PER_BATCH; seed += 1) {
        // oxlint-disable-next-line no-await-in-loop
        const problem = await runSeed(seed, seen);
        if (problem !== undefined) problems.push(problem);
      }
      expect(problems).toEqual([]);
    },
    60_000,
  );

  it('reached every shape the sequences are about, at least three times', () => {
    expect(SHAPES.filter((shape) => (seen[shape] ?? 0) < 3)).toEqual([]);
  });
});
