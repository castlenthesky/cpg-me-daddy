// The cpg://schema resource (U10.1 part 1c, C-MCP I-24): the graph's schema as deterministic JSON,
// adapted from the archive's packages/engine/src/schema/serialize.ts (11-salvage). It needs no graph:
// it is CPG_SCHEMA, the object the engine writes by, sorted.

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
// SEAT
export function schemaToJson(_schema: SchemaShape): SchemaShape {
  throw new Error('SEAT: schemaToJson');
}

/** The resource's text: JSON.stringify(schemaToJson(CPG_SCHEMA)), with no indentation. */
// SEAT
export function schemaText(): string {
  throw new Error('SEAT: schemaText');
}
