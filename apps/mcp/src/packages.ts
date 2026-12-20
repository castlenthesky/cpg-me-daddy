/**
 * The packages of a payload, as the MCP tools show them (schema version 15, ND-17, U8a). Expected values
 * come from this doc comment, never from this code.
 */
import type { GraphPayload } from '@cpg/model';

/** A PACKAGE as a tool shows it. */
interface PackageView {
  /** The PACKAGE's data.purl when a string, else its id. */
  readonly purl: string;
  /** Its data.name when a string, else null. */
  readonly name: string | null;
  /** Its data.ecosystem when a string, else null. */
  readonly ecosystem: string | null;
  /** True exactly when some DECLARES_PACKAGE edge targets the PACKAGE's id. */
  readonly first_party: boolean;
}

/** One payload's packages: each PACKAGE (the first node of each id) by id, and each IMPORT's. */
export interface PackageIndex {
  readonly byId: ReadonlyMap<string, PackageView>;
  /**
   * Each IMPORT id to the ids of the PACKAGEs its IMPORTS_PACKAGE edges reach, one per PACKAGE, in
   * payload order of the edges; an edge whose target is no PACKAGE node gives none. An IMPORT with none
   * has no entry.
   */
  readonly ofImport: ReadonlyMap<string, readonly string[]>;
}

/** The PackageIndex of `payload`, built once per payload object. */
const INDEXES = new WeakMap<GraphPayload, PackageIndex>();

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

// REAL
export function packageIndexOf(payload: GraphPayload): PackageIndex {
  const kept = INDEXES.get(payload);
  if (kept !== undefined) return kept;
  // Index loops, not for-of, over the whole graph: see graph-index.ts build (R9).
  const nodes = payload.nodes;
  const edges = payload.edges;
  const declared = new Set<string>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e !== undefined && e.type === 'DECLARES_PACKAGE') declared.add(e.target);
  }
  const byId = new Map<string, PackageView>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'PACKAGE' || byId.has(n.id)) continue;
    byId.set(n.id, {
      purl: str(n.data?.['purl']) ?? n.id,
      name: str(n.data?.['name']),
      ecosystem: str(n.data?.['ecosystem']),
      first_party: declared.has(n.id),
    });
  }
  const ofImport = new Map<string, string[]>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'IMPORTS_PACKAGE' || !byId.has(e.target)) continue;
    const list = ofImport.get(e.source) ?? [];
    if (!list.includes(e.target)) list.push(e.target);
    ofImport.set(e.source, list);
  }
  const built = { byId, ofImport };
  INDEXES.set(payload, built);
  return built;
}

/** graph_status's `packages` (schema version 15, ND-17, U8b). */
export interface PackageStatus {
  readonly first_party: readonly {
    readonly purl: string;
    readonly name: string | null;
    readonly ecosystem: string | null;
    readonly root: string | null;
    readonly importers: number;
  }[];
  readonly external: number;
  readonly coupling: readonly {
    readonly from: string;
    readonly to: string;
    readonly imports: number;
  }[];
}

/**
 * graph_status's `packages` of `payload`, read through packageIndexOf:
 * - first_party: each first-party PACKAGE (PackageView first_party) as `{ purl, name, ecosystem, root,
 *   importers }`, by purl in code-unit order: purl, name and ecosystem its PackageView's; root the
 *   data.root of the first MANIFEST in payload order whose data.root is a string and that has a
 *   DECLARES_PACKAGE edge to it (a MANIFEST with no root is passed over), else null; importers the count of IMPORT ids whose ofImport entry holds it.
 * - external: the count of PACKAGEs that are not first-party.
 * - coupling: which first-party package imports which. For each IMPORT node (the first of each id)
 *   whose data.file is a string, and each first-party PACKAGE T of its ofImport entry: its governor is
 *   the MANIFEST whose string data.ecosystem is T's ecosystem and whose string data.root holds the file
 *   (root `.`, or the file starts with root + '/'), the longest root, the first in payload order among
 *   equals; its own package O is that MANIFEST's first DECLARES_PACKAGE target in payload order that is
 *   a PACKAGE. No governor, no O, or O equal to T adds nothing. One row `{ from: O's purl, to: T's purl,
 *   imports }` per pair, imports counting its IMPORTs; by imports descending, then from, then to (code
 *   units).
 */
// REAL
export function packageStatusOf(payload: GraphPayload): PackageStatus {
  const index = packageIndexOf(payload);
  // Index loops, not for-of, over the whole graph: see graph-index.ts build (R9).
  const nodes = payload.nodes;
  const edges = payload.edges;
  const manifests = new Map<string, { ecosystem: string | null; root: string | null }>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'MANIFEST' || manifests.has(n.id)) continue;
    manifests.set(n.id, { ecosystem: str(n.data?.['ecosystem']), root: str(n.data?.['root']) });
  }
  const declares = new Map<string, string[]>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'DECLARES_PACKAGE' || !index.byId.has(e.target)) continue;
    declares.set(e.source, [...(declares.get(e.source) ?? []), e.target]);
  }
  const rootOf = (id: string): string | null => {
    for (const [m, { root }] of manifests) {
      if (root !== null && declares.get(m)?.includes(id) === true) return root;
    }
    return null;
  };
  const importers = new Map<string, number>();
  for (const ids of index.ofImport.values()) {
    for (const id of ids) importers.set(id, (importers.get(id) ?? 0) + 1);
  }
  const firstParty = [...index.byId]
    .filter(([, view]) => view.first_party)
    .map(([id, view]) => ({
      purl: view.purl,
      name: view.name,
      ecosystem: view.ecosystem,
      root: rootOf(id),
      importers: importers.get(id) ?? 0,
    }))
    .toSorted((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));
  const governor = (file: string, ecosystem: string | null): string | undefined => {
    let best: { id: string; length: number } | undefined;
    for (const [id, m] of manifests) {
      if (m.ecosystem === null || m.ecosystem !== ecosystem || m.root === null) continue;
      if (m.root !== '.' && !file.startsWith(`${m.root}/`)) continue;
      const length = m.root === '.' ? 0 : m.root.length;
      if (best === undefined || length > best.length) best = { id, length };
    }
    return best?.id;
  };
  const pairs = new Map<string, { from: string; to: string; imports: number }>();
  const seen = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'IMPORT' || seen.has(n.id)) continue;
    seen.add(n.id);
    const file = str(n.data?.['file']);
    if (file === null) continue;
    for (const target of index.ofImport.get(n.id) ?? []) {
      const view = index.byId.get(target);
      if (view?.first_party !== true) continue;
      const g = governor(file, view.ecosystem);
      const own = g === undefined ? undefined : declares.get(g)?.[0];
      const ownView = own === undefined ? undefined : index.byId.get(own);
      if (own === undefined || own === target || ownView === undefined) continue;
      const key = `${own}
${target}`;
      const row = pairs.get(key) ?? { from: ownView.purl, to: view.purl, imports: 0 };
      pairs.set(key, { ...row, imports: row.imports + 1 });
    }
  }
  const coupling = [...pairs.values()].toSorted(
    (a, b) =>
      b.imports - a.imports ||
      (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) ||
      (a.to < b.to ? -1 : a.to > b.to ? 1 : 0),
  );
  return {
    first_party: firstParty,
    external: [...index.byId.values()].filter((v) => !v.first_party).length,
    coupling,
  };
}
