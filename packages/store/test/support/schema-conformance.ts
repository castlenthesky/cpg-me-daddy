// The live-graph half of the schema gate (U5.1.3; ported from 27361a3 packages/engine/test/support/
// schema-conformance.ts, the cross-package relative import replaced by '@cpg/model', reads over
// GRAPH.RO_QUERY through FalkorGraphClient). REAL: every export.
//
// test/support/invariants.ts asks whether the graph's CONTENT is self-consistent; this asks whether
// its SHAPE matches CPG_SCHEMA. Deliberately separate functions; every integration test ends by
// calling both.
//
// FalkorDB v4.20.4 mechanics (verified live against the archive's own harness on 6381):
//   - `CALL db.labels()`, `CALL db.relationshipTypes()`, `CALL db.indexes()` and
//     `CALL db.constraints()` all work over GRAPH.RO_QUERY.
//   - `CALL db.propertyKeys()` is GRAPH-GLOBAL, not per-label: per label, use
//     `MATCH (n:X) UNWIND keys(n) AS k RETURN DISTINCT k` instead.
//   - The label/relationship-type registry is STICKY: deleting every node of a label does not
//     remove it from db.labels(). So a registry hit is never itself a problem, only a registry hit
//     with a live, non-zero count is. Count nodes; never trust db.labels() alone.
//   - db.indexes() returns ONE row per label with every indexed property merged into one
//     `properties` array (CPG(id) + CPG(file) come back as one row), so the bootstrap check matches
//     by containment. db.constraints() is one row per constraint: deep equality there.
//
// Names from the registry reach Cypher text only backtick-quoted (test support, own test graph);
// values reach it only as parameters.

import type { NodeLabelSpec, VerifyResult } from '@cpg/model';
import { edgeSpec, NODE_LABELS, nodeSpec, SCHEMA_CONSTRAINTS, SCHEMA_INDEXES } from '@cpg/model';
import { FILE_CODE_REVISION, FILE_CODE_SEQ } from '../../src/falkor/cypher';
import type { FalkorGraphClient } from '../../src/falkor/types';

/**
 * Store bookkeeping a label may carry beyond CPG_SCHEMA: the code tier's record on FILE (the
 * planner's FILE_CODE_SEQ / FILE_CODE_REVISION, MemoryStore's codeTier map). readFile never returns
 * them. Integrator decision for the U5 skeleton; declaring them in @cpg/model instead would bump
 * CPG_SCHEMA.version and is left to the refinement sprint.
 */
const STORE_BOOKKEEPING: Readonly<Record<string, readonly string[]>> = {
  FILE: [FILE_CODE_SEQ, FILE_CODE_REVISION],
};

/**
 * Controller decision 176c (sprint 70): a code-owned cardinality-'one' property of FILE (status,
 * version) is required only on a FILE a replace-file has written, which FILE_CODE_REVISION marks
 * (the replace sets it, delete-file removes it). MemoryStore holds neither property on a FILE that
 * only merge-filesystem wrote, nor on one a delete-file reached before any replace-file (the FILE
 * keeps every property), and FalkorStore must match it. Decision 176c named FILE_CODE_SEQ as the
 * mark; that one would also flag the delete-only FILE, which MemoryStore holds the same way.
 */
const CODE_WRITTEN: Readonly<Record<string, string>> = { FILE: FILE_CODE_REVISION };

/** NODE_LABELS widened to its interface type, so optional fields like enumValues are visible. */
const NODE_SPECS: readonly NodeLabelSpec[] = NODE_LABELS;

export interface ConformanceOptions {
  /** Also require every SCHEMA_INDEXES entry and SCHEMA_CONSTRAINTS entry (after bootstrapSchema). */
  readonly requireIndexes?: boolean;
}

/** A backtick-quoted Cypher name. */
const q = (name: string): string => `\`${name.replaceAll('`', '``')}\``;

async function liveCount(
  client: FalkorGraphClient,
  cypher: string,
  params?: Readonly<Record<string, unknown>>,
): Promise<number> {
  const { data } = await client.roQuery<{ n: number }>(cypher, params);
  return data[0]?.n ?? 0;
}

async function liveUndeclared(
  client: FalkorGraphClient,
  registryQuery: string,
  registryField: string,
  isDeclared: (name: string) => boolean,
  countFor: (name: string) => string,
): Promise<string[]> {
  const registered = await client.roQuery<Record<string, string>>(registryQuery);
  const candidates = registered.data.flatMap((row) => {
    const name = row[registryField];
    return name === undefined || isDeclared(name) ? [] : [name];
  });
  const hits = await Promise.all(
    candidates.map(async (name) => {
      const count = await liveCount(client, countFor(name));
      return count > 0 ? `${name} (${count} live)` : undefined;
    }),
  );
  return hits.filter((h): h is string => h !== undefined);
}

async function checkUndeclaredLabels(client: FalkorGraphClient): Promise<string[]> {
  const undeclared = await liveUndeclared(
    client,
    'CALL db.labels() YIELD label RETURN label',
    'label',
    (label) => nodeSpec(label) !== undefined || label === 'CPG',
    (label) => `MATCH (n:${q(label)}) RETURN count(n) AS n`,
  );
  return undeclared.length > 0
    ? [`undeclared node label(s) with live nodes: ${undeclared.join(', ')}`]
    : [];
}

async function checkUndeclaredRelationshipTypes(client: FalkorGraphClient): Promise<string[]> {
  const undeclared = await liveUndeclared(
    client,
    'CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType',
    'relationshipType',
    (type) => edgeSpec(type) !== undefined,
    (type) => `MATCH ()-[r:${q(type)}]->() RETURN count(r) AS n`,
  );
  return undeclared.length > 0
    ? [`undeclared edge type(s) with live edges: ${undeclared.join(', ')}`]
    : [];
}

async function checkOneLabelProperties(
  client: FalkorGraphClient,
  spec: NodeLabelSpec,
): Promise<string[]> {
  const label = q(spec.label);
  if ((await liveCount(client, `MATCH (n:${label}) RETURN count(n) AS n`)) === 0) return [];
  const declared = new Set([
    ...spec.properties.map((p) => p.name),
    ...spec.key,
    ...(STORE_BOOKKEEPING[spec.label] ?? []),
  ]);

  const [observed, ...checks] = await Promise.all([
    client.roQuery<{ k: string }>(`MATCH (n:${label}) UNWIND keys(n) AS k RETURN DISTINCT k`),
    ...spec.properties
      .filter((p) => p.cardinality === 'one')
      .map(async (prop): Promise<string[]> => {
        const mark = prop.owner === 'code' ? CODE_WRITTEN[spec.label] : undefined;
        const written = mark === undefined ? '' : ` AND n.${q(mark)} IS NOT NULL`;
        const missing = await liveCount(
          client,
          `MATCH (n:${label}) WHERE n.${q(prop.name)} IS NULL${written} RETURN count(n) AS n`,
        );
        return missing > 0
          ? [`${spec.label}: ${missing} live node(s) missing required property '${prop.name}'`]
          : [];
      }),
    ...spec.properties
      .filter((p) => p.enumValues !== undefined)
      .map(async (prop): Promise<string[]> => {
        const allowed = [...(prop.enumValues ?? [])];
        const bad = await client.roQuery<{ v: unknown }>(
          `MATCH (n:${label}) WHERE n.${q(prop.name)} IS NOT NULL AND NOT n.${q(prop.name)} IN $allowed ` +
            `RETURN DISTINCT n.${q(prop.name)} AS v`,
          { allowed },
        );
        return bad.data.map(
          (r) =>
            `${spec.label}.${prop.name} = ${JSON.stringify(r.v)} is not one of [${allowed.join(', ')}]`,
        );
      }),
  ]);

  const problems = observed.data
    .filter(({ k }) => !declared.has(k))
    .map(({ k }) => `${spec.label}: live nodes carry undeclared property '${k}'`);
  for (const c of checks) problems.push(...c);
  return problems;
}

async function checkOneLabelStructure(
  client: FalkorGraphClient,
  spec: NodeLabelSpec,
): Promise<string[]> {
  const label = q(spec.label);
  const [cpgViolations, fileViolations] = await Promise.all([
    liveCount(
      client,
      spec.cpgCoLabel
        ? `MATCH (n:${label}) WHERE NOT n:CPG RETURN count(n) AS n`
        : `MATCH (n:${label}) WHERE n:CPG RETURN count(n) AS n`,
    ),
    liveCount(
      client,
      spec.hasFileProperty
        ? `MATCH (n:${label}) WHERE n.file IS NULL RETURN count(n) AS n`
        : `MATCH (n:${label}) WHERE n.file IS NOT NULL RETURN count(n) AS n`,
    ),
  ]);
  const problems: string[] = [];
  if (cpgViolations > 0) {
    problems.push(
      spec.cpgCoLabel
        ? `${spec.label}: ${cpgViolations} live node(s) missing the :CPG co-label`
        : `${spec.label}: ${cpgViolations} live node(s) wrongly carry the :CPG label`,
    );
  }
  if (fileViolations > 0) {
    problems.push(
      spec.hasFileProperty
        ? `${spec.label}: ${fileViolations} live node(s) missing the required 'file' property`
        : `${spec.label}: ${fileViolations} live node(s) wrongly carry a 'file' property (breaks per-file replace safety)`,
    );
  }
  return problems;
}

async function checkEdgeEndpoints(client: FalkorGraphClient): Promise<string[]> {
  const registered = await client.roQuery<{ relationshipType: string }>(
    'CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType',
  );
  const results = await Promise.all(
    registered.data.map(async ({ relationshipType: type }) => {
      const spec = edgeSpec(type);
      if (spec === undefined) return undefined; // reported by checkUndeclaredRelationshipTypes
      const bad = await liveCount(
        client,
        `MATCH (a)-[r:${q(type)}]->(b) ` +
          'WHERE NOT any(l IN labels(a) WHERE l IN $from) OR NOT any(l IN labels(b) WHERE l IN $to) ' +
          'RETURN count(r) AS n',
        { from: [...spec.from], to: [...spec.to] },
      );
      return bad > 0
        ? `${type}: ${bad} live edge(s) with an endpoint label outside the declared from/to sets`
        : undefined;
    }),
  );
  return results.filter((r): r is string => r !== undefined);
}

/** META_DATA is the graph-wide singleton: at most one. */
async function checkSingleton(client: FalkorGraphClient): Promise<string[]> {
  const count = await liveCount(client, 'MATCH (m:META_DATA) RETURN count(m) AS n');
  return count > 1 ? [`META_DATA: ${count} live nodes, expected at most one`] : [];
}

async function checkBootstrap(client: FalkorGraphClient): Promise<string[]> {
  const [indexes, constraints] = await Promise.all([
    client.roQuery<{ label: string; properties: string[] }>('CALL db.indexes()'),
    client.roQuery<{ type: string; label: string; properties: string[] }>('CALL db.constraints()'),
  ]);
  const indexedPropsByLabel = new Map<string, Set<string>>();
  for (const row of indexes.data) {
    const set = indexedPropsByLabel.get(row.label) ?? new Set<string>();
    for (const p of row.properties) set.add(p);
    indexedPropsByLabel.set(row.label, set);
  }
  const problems: string[] = [];
  for (const spec of SCHEMA_INDEXES) {
    const indexed = indexedPropsByLabel.get(spec.label);
    if (indexed === undefined || !spec.properties.every((p) => indexed.has(p))) {
      problems.push(`missing declared index on ${spec.label}(${spec.properties.join(', ')})`);
    }
  }
  for (const spec of SCHEMA_CONSTRAINTS) {
    const found = constraints.data.some(
      (row) =>
        row.type === spec.type &&
        row.label === spec.label &&
        JSON.stringify(row.properties) === JSON.stringify(spec.properties),
    );
    if (!found) {
      problems.push(
        `missing declared constraint ${spec.type} on ${spec.label}(${spec.properties.join(', ')})`,
      );
    }
  }
  return problems;
}

/** Runs every live-graph schema check and reports every problem, not just the first. */
async function checkSchemaConformance(
  client: FalkorGraphClient,
  opts: ConformanceOptions = {},
): Promise<VerifyResult> {
  const groups = await Promise.all([
    checkUndeclaredLabels(client),
    checkUndeclaredRelationshipTypes(client),
    ...NODE_SPECS.map((spec) => checkOneLabelProperties(client, spec)),
    ...NODE_SPECS.map((spec) => checkOneLabelStructure(client, spec)),
    checkEdgeEndpoints(client),
    checkSingleton(client),
    opts.requireIndexes === true ? checkBootstrap(client) : Promise.resolve([]),
  ]);
  const problems = groups.flat();
  return { ok: problems.length === 0, problems };
}

/** Throws unless the live graph satisfies every schema check; lists every problem at once. */
export async function assertSchemaConformance(
  client: FalkorGraphClient,
  opts: ConformanceOptions = {},
): Promise<void> {
  const result = await checkSchemaConformance(client, opts);
  if (!result.ok) {
    const lines = result.problems.map((p) => `  - ${p}`).join('\n');
    throw new Error(`Schema conformance violated in "${client.graphName}":\n${lines}`);
  }
}
