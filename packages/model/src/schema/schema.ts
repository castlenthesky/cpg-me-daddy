/**
 * The assembled v1 CPG schema: lookup maps, indexes/constraints for the M0.4
 * store bootstrap, and the id rule. This is `CPG_SCHEMA` — the single object
 * `SCHEMA_VERSION`, the validator, the golden serializer and the future
 * `cpg://schema` MCP resource all read.
 */
import { EDGE_TYPES } from './edges';
import { NODE_LABELS } from './nodes';
import { RESERVED_EDGES } from './reserved';
import type { EdgeTypeSpec, NodeLabelSpec, SchemaConstraintSpec, SchemaIndexSpec } from './types';

/**
 * `path:kind:qualifiedScopePath[:ordinal|:bodyHash]`. No file content hash —
 * that would change every id in a file on every save (AM1/D31, which
 * reverses planning README design rule 1's original hash-based formula).
 * `CALL` ordinals are parent-scope-relative, not file-relative, so
 * "insert above -> 0 id changes" holds for two identical calls in one method.
 * Mint and read ids only with `makeNodeId` / `parseNodeId` (`./ids`); never concatenate one by hand.
 */
export const ID_RULE = 'path:kind:qualifiedScopePath[:ordinal|:bodyHash]';

/**
 * Feeds the M0.4a bootstrap and the live conformance check's optional index
 * assertion. `SYMBOL(fqn)` is here, not just implied by the UNIQUE constraint
 * below: FalkorDB refuses a UNIQUE constraint without a supporting exact-match
 * index on the same properties (M0.4a bug fix — this entry was missing).
 */
export const SCHEMA_INDEXES: readonly SchemaIndexSpec[] = [
  { label: 'CPG', properties: ['id'], kind: 'RANGE' },
  { label: 'CPG', properties: ['file'], kind: 'RANGE' },
  { label: 'FILE', properties: ['path'], kind: 'RANGE' },
  { label: 'DIRECTORY', properties: ['path'], kind: 'RANGE' },
  { label: 'SYMBOL', properties: ['fqn'], kind: 'RANGE' },
  { label: 'PACKAGE', properties: ['purl'], kind: 'RANGE' },
];

export const SCHEMA_CONSTRAINTS: readonly SchemaConstraintSpec[] = [
  { type: 'UNIQUE', label: 'SYMBOL', properties: ['fqn'], entityType: 'NODE' },
  { type: 'UNIQUE', label: 'PACKAGE', properties: ['purl'], entityType: 'NODE' },
];

export const CPG_SCHEMA = {
  /**
   * Bumped whenever a label, edge type, required property or enum value set
   * changes. The graph is a cache (design rule 7) — there is no migration
   * path, only rebuild: on start the daemon reads `META_DATA.schema_version`
   * and, on mismatch, drops and re-indexes (GE-FR18, GE-UC1).
   * Version 5 (controller decision 220) admits the statement tier. Version 6 (L2c, controller
   * decision 242) writes it and drops DOMINATE and POST_DOMINATE, computed from the stored CFG and
   * never stored (owner decision 229a). Version 7 (L3) writes CDG. Version 8 (L3c, controller
   * decision 270): every IMPORT carries bound_names and bound_imports, so a graph written at 7 is
   * rebuilt rather than mixing IMPORTs with and without them. Version 9 (sprint 89c, decisions
   * 270 Q4, 272, 273): every TYPE_DECL carries base_names and bases_complete, and the resolve pass
   * writes the four base lists and IMPORT.target_symbol. Version 10 (L4b.2, controller decision
   * 281): the extractor writes statement-level REACHING_DEF and the sparse rule changes (Q-B (b),
   * Q-C). Version 11 (sprint 89e, decisions 284, 285): META_DATA.write_seq, the graph-wide write
   * counter. Version 12 (L6.1, U11.5, decisions 312 and 314): SWITCH and DO, the statement_type
   * variable, enum and debugger, and for_kind, label and closures on the statement tier's nodes.
   * Version 13 (L5f, decision 328b): FILE.syntax_error, so a graph written at 12 is rebuilt rather
   * than leaving damaged files unmarked. Version 14 (BMO-204, controller decisions 354 and 354a):
   * the LOADS edge type, so a graph written at 13 is rebuilt rather than reading its IMPORTs as
   * loading nothing. Version 15 (first-party packages): MANIFEST, PACKAGE, DECLARES_PACKAGE,
   * REQUIRES and IMPORTS_PACKAGE, and SOURCE_FILE from a MANIFEST, so a graph written at 14 is rebuilt
   * rather than read as having no packages. Version 16 (BMO-221, decisions 366-368, 376):
   * IMPORT.is_dynamic and IMPORT.is_deferred, and a non-literal TypeScript or JavaScript import()
   * CALL with resolution_status dynamic, so a graph written at 15 is rebuilt rather than read as
   * having no dynamic imports. Version 17 (BMO-224, decisions 372, 376): METHOD.bodiless, so a graph
   * written at 16 is rebuilt rather than read as having no bodiless METHOD. Version 18 (BMO-226,
   * decisions 373, 398): METHOD.body_hash, so a graph written at 17 is rebuilt rather than read as
   * having no body fingerprints. Version 19 (A1, decision 415): METHOD.inline, so a graph written
   * at 18 is rebuilt rather than read as having no object-literal function members. Version 20
   * (A2a, decision 416): METHOD kind lambda, a call or `new` argument function or an IIFE, so a
   * graph written at 19 is rebuilt rather than read as having no callback METHODs. Version 21 (loop 13
   * decision 587): METHOD.seat_stub, IMPORT.type_specifiers_only and CALL.resolves_module, so a graph
   * written at 20 is rebuilt rather than read as having no labelled stub, no import of inline types
   * and no resolve call. Version 22 (loop 13 decision 596): the REFERENCES edge type, so a graph
   * written at 21 is rebuilt rather than read as having no function used as a value. Version 23
   * (2026-12-22, owner request): the USES_TYPE edge type, so a graph written at 22 is rebuilt rather
   * than read as having no class named as a type. Version 24 (loop 13 decision 625):
   * METHOD.name_unread, and private_names on MODULE and MANIFEST, so a graph written at 23 is rebuilt
   * rather than read as having no function whose name nothing reads. Version 25 (loop 13 decision 630):
   * FILE.unextracted and the TYPE_DECL kinds `struct`, `record`, `delegate` and `union`, with C#'s
   * declarations: a graph written at 24 holds each .cs FILE without its code, and is rebuilt.
   * Version 26 (loop 13 decision 636): C#'s local functions, lambdas and anonymous methods as METHODs,
   * and body_hash on C#'s METHODs, so a graph written at 25 is rebuilt rather than read as having none.
   * Version 27 (loop 14 decision 647): METHOD.cognitive_complexity, max_nesting_depth written, and
   * cyclomatic_complexity counting a nested function that is no METHOD and a TypeScript or JavaScript
   * parameter default, so a graph written at 26 is rebuilt rather than read as having no complex function.
   * Version 28 (loop 14 decision 665): MANIFEST.entries, IMPORT.is_reexport, and METHOD.name_unread on
   * exported functions, so a graph written at 27 is rebuilt rather than read as having no package with an
   * entry, no re-export and no exported function that its own file leaves alone.
   * Version 29 (issue 126): a JavaScript `require` with a fixed string in a function or a block is an IMPORT,
   * and is_deferred in a function, so a graph written at 28 is rebuilt rather than read as having no such import.
   */
  version: 29,
  idRule: ID_RULE,
  nodes: NODE_LABELS,
  edges: EDGE_TYPES,
  /** Reserved by name and shape, not admitted (DQ-09). Not rendered into 04-schema.yaml's generated region. */
  reservedEdges: RESERVED_EDGES,
  indexes: SCHEMA_INDEXES,
  constraints: SCHEMA_CONSTRAINTS,
} as const;

const NODE_BY_LABEL = new Map<string, NodeLabelSpec>(NODE_LABELS.map((n) => [n.label, n]));
const EDGE_BY_TYPE = new Map<string, EdgeTypeSpec>(EDGE_TYPES.map((e) => [e.type, e]));

/** The declared spec for a node label, or `undefined` if it is not part of the v1 schema. */
export function nodeSpec(label: string): NodeLabelSpec | undefined {
  return NODE_BY_LABEL.get(label);
}

/** The declared spec for an edge type, or `undefined` if it is not part of the v1 schema. */
export function edgeSpec(type: string): EdgeTypeSpec | undefined {
  return EDGE_BY_TYPE.get(type);
}
