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
  const declared = new Set<string>();
  for (const e of payload.edges) if (e.type === 'DECLARES_PACKAGE') declared.add(e.target);
  const byId = new Map<string, PackageView>();
  for (const n of payload.nodes) {
    if (n.type !== 'PACKAGE' || byId.has(n.id)) continue;
    byId.set(n.id, {
      purl: str(n.data?.['purl']) ?? n.id,
      name: str(n.data?.['name']),
      ecosystem: str(n.data?.['ecosystem']),
      first_party: declared.has(n.id),
    });
  }
  const ofImport = new Map<string, string[]>();
  for (const e of payload.edges) {
    if (e.type !== 'IMPORTS_PACKAGE' || !byId.has(e.target)) continue;
    const list = ofImport.get(e.source) ?? [];
    if (!list.includes(e.target)) list.push(e.target);
    ofImport.set(e.source, list);
  }
  const built = { byId, ofImport };
  INDEXES.set(payload, built);
  return built;
}
