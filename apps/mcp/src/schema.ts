// The cpg://schema resource (U10.1 part 1c, C-MCP I-24): the graph's schema as deterministic JSON,
// adapted from the archive's packages/engine/src/schema/serialize.ts (11-salvage). It needs no graph:
// it is CPG_SCHEMA, the object the engine writes by, sorted.

import { CPG_SCHEMA } from '@cpg/model';
import type {
  EdgeTypeSpec,
  NodeLabelSpec,
  SchemaConstraintSpec,
  SchemaIndexSpec,
} from '@cpg/model';

export const SCHEMA_URI = 'cpg://schema';

/** The parts of a CPG_SCHEMA-shaped object the resource holds. */
export interface SchemaShape {
  readonly version: number;
  readonly idRule: string;
  readonly nodes: readonly NodeLabelSpec[];
  readonly edges: readonly EdgeTypeSpec[];
  readonly indexes: readonly SchemaIndexSpec[];
  readonly constraints: readonly SchemaConstraintSpec[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byName(a: { readonly name: string }, b: { readonly name: string }): number {
  return cmp(a.name, b.name);
}

function byLabelThenProperties(
  a: { readonly label: string; readonly properties: readonly string[] },
  b: { readonly label: string; readonly properties: readonly string[] },
): number {
  return cmp(a.label, b.label) || cmp(a.properties.join(','), b.properties.join(','));
}

/**
 * A new, deterministically ordered copy of `schema` (the input is not changed):
 * `{ version, idRule, nodes, edges, indexes, constraints }`, where
 * - nodes are sorted by label and edges by type, each with its properties sorted by name, every
 *   other field as it is;
 * - indexes and constraints are sorted by label, then by their properties joined with ',';
 * - every sort is plain code-unit order (`<`), never localeCompare: ICU collation would order '_',
 *   case and the like by the host's locale, and two hosts must give the same bytes.
 * Nothing else of the schema is copied (CPG_SCHEMA's reservedEdges are not admitted names, DQ-09).
 */
// REAL
export function schemaToJson(schema: SchemaShape): SchemaShape {
  return {
    version: schema.version,
    idRule: schema.idRule,
    nodes: schema.nodes
      .map((n) => ({ ...n, properties: n.properties.toSorted(byName) }))
      .toSorted((a, b) => cmp(a.label, b.label)),
    edges: schema.edges
      .map((e) => ({ ...e, properties: e.properties.toSorted(byName) }))
      .toSorted((a, b) => cmp(a.type, b.type)),
    indexes: schema.indexes.toSorted(byLabelThenProperties),
    constraints: schema.constraints.toSorted(byLabelThenProperties),
  };
}

let text: string | undefined;

/** The resource's text: JSON.stringify(schemaToJson(CPG_SCHEMA)), with no indentation. */
// REAL
export function schemaText(): string {
  text ??= JSON.stringify(schemaToJson(CPG_SCHEMA));
  return text;
}
