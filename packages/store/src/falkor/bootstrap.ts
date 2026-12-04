// Schema bootstrap (U5.1.1, bootstrap module): ported from 27361a3
// packages/engine/src/store/bootstrap.ts and adapted to FalkorGraphClient. REAL: bootstrapSchema,
// readSchemaVersion.
//
// Order of work:
//   1. Read META_DATA.schema_version (roQuery). Different from CPG_SCHEMA.version -> REBUILD: the
//      graph is a cache with no migration path (CPG_SCHEMA.version doc), so dropGraph(), then
//      query('RETURN 1') to re-materialise the empty key. (The archive reported 'mismatch' and left
//      the rebuild to its caller; U5.1.1 puts it here.) Reading first means a rebuild never creates
//      indexes only to drop them.
//   2. Create only the missing indexes. CREATE INDEX is not idempotent on FalkorDB, and
//      db.indexes() returns ONE row per label with every indexed property merged into it
//      (CPG(id) + CPG(file) come back as `CPG [id, file]`), so presence is containment against the
//      merged set, never row equality. SCHEMA_INDEXES lists SYMBOL(fqn), and step 3 runs after
//      step 2, so the supporting index exists before the UNIQUE constraint (FalkorDB refuses the
//      constraint without it).
//   3. The UNIQUE SYMBOL(fqn) constraint is not Cypher: GRAPH.CONSTRAINT CREATE via raw(). Its
//      reply is "PENDING"; db.constraints() is polled to OPERATIONAL. FAILED, or no OPERATIONAL
//      within constraintTimeoutMs -> StoreError SCHEMA_INVALID.
//   4. The META_DATA singleton is written (MERGE, keyless) when absent or rebuilt; untouched when
//      matched.
//
// Every query/roQuery passes { timeoutMs } (trailing TIMEOUT, C-STORE INV-18); every read is
// roQuery (INV-17). Labels and property names in the DDL text come from the SCHEMA_* constants,
// never from caller input (DDL cannot take them as parameters); META_DATA values are parameters.

import { CPG_SCHEMA, SCHEMA_CONSTRAINTS, SCHEMA_INDEXES } from '@cpg/model';
import type { SchemaConstraintSpec, SchemaIndexSpec } from '@cpg/model';
import { storeError } from '../error';
import { toStoreError } from './timeout';
import type {
  BootstrapOptions,
  BootstrapReport,
  FalkorGraphClient,
  QueryOptions,
  SchemaVersionResult,
} from './types';

const DEFAULT_CONSTRAINT_TIMEOUT_MS = 5_000;
const DEFAULT_CONSTRAINT_POLL_INTERVAL_MS = 100;
const DEFAULT_TIMEOUT_MS = 30_000;

const SCHEMA_VERSION_QUERY =
  'MATCH (m:META_DATA) RETURN m.schema_version AS schema_version LIMIT 1';

const META_DATA_MERGE =
  'MERGE (m:META_DATA) ON CREATE SET m.schema_version = $version, ' +
  'm.engine_version = $engineVersion, m.overlays = [], m.created_at = $createdAt';

interface IndexRow {
  readonly label: string;
  readonly properties: readonly string[];
}

interface ConstraintRow {
  readonly type: string;
  readonly label: string;
  readonly properties: readonly string[];
  readonly status: string;
}

interface MetadataRow {
  readonly schema_version: number | null;
}

interface Ctx {
  readonly client: FalkorGraphClient;
  readonly q: QueryOptions;
  readonly constraintTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly engineVersion: string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeIndex(spec: SchemaIndexSpec): string {
  return `${spec.label}(${spec.properties.join(', ')})`;
}

function describeConstraint(spec: SchemaConstraintSpec): string {
  return `${spec.type} ${spec.label}(${spec.properties.join(', ')})`;
}

function constraintMatches(row: ConstraintRow, spec: SchemaConstraintSpec): boolean {
  return (
    row.type === spec.type &&
    row.label === spec.label &&
    row.properties.length === spec.properties.length &&
    row.properties.every((property, i) => property === spec.properties[i])
  );
}

async function readVersion(
  client: FalkorGraphClient,
  q: QueryOptions,
): Promise<number | undefined> {
  const rows = await client.roQuery<MetadataRow>(SCHEMA_VERSION_QUERY, {}, q);
  const value = rows.data[0]?.schema_version;
  return typeof value === 'number' ? value : undefined;
}

async function createMissingIndexes(ctx: Ctx): Promise<{ created: string[]; existing: string[] }> {
  const rows = await ctx.client.roQuery<IndexRow>('CALL db.indexes()', {}, ctx.q);
  const byLabel = new Map<string, Set<string>>();
  for (const row of rows.data) {
    const set = byLabel.get(row.label) ?? new Set<string>();
    for (const property of row.properties) {
      set.add(property);
    }
    byLabel.set(row.label, set);
  }
  const created: string[] = [];
  const existing: string[] = [];
  /* oxlint-disable no-await-in-loop -- sequential by design: concurrent DDL on one graph is a race */
  for (const spec of SCHEMA_INDEXES) {
    const have = byLabel.get(spec.label);
    if (have !== undefined && spec.properties.every((property) => have.has(property))) {
      existing.push(describeIndex(spec));
      continue;
    }
    for (const property of spec.properties) {
      await ctx.client.query(`CREATE INDEX FOR (n:${spec.label}) ON (n.${property})`, {}, ctx.q);
    }
    created.push(describeIndex(spec));
  }
  /* oxlint-enable no-await-in-loop */
  return { created, existing };
}

async function findConstraint(
  ctx: Ctx,
  spec: SchemaConstraintSpec,
): Promise<ConstraintRow | undefined> {
  const rows = await ctx.client.roQuery<ConstraintRow>('CALL db.constraints()', {}, ctx.q);
  return rows.data.find((row) => constraintMatches(row, spec));
}

/** Polls db.constraints() until the spec's row is OPERATIONAL; FAILED or timeout -> SCHEMA_INVALID. */
async function awaitOperational(
  ctx: Ctx,
  spec: SchemaConstraintSpec,
  first: ConstraintRow | undefined,
): Promise<void> {
  let status = first?.status;
  let waited = 0;
  // Elapsed time is the sum of the (injected) sleeps, so a fake sleep makes the bound deterministic.
  /* oxlint-disable no-await-in-loop -- a readiness poll is sequential by nature */
  while (status !== 'OPERATIONAL' && status !== 'FAILED' && waited < ctx.constraintTimeoutMs) {
    await ctx.sleep(ctx.pollIntervalMs);
    waited += ctx.pollIntervalMs;
    status = (await findConstraint(ctx, spec))?.status;
  }
  /* oxlint-enable no-await-in-loop */
  if (status !== 'OPERATIONAL') {
    throw storeError(
      'SCHEMA_INVALID',
      `GRAPH.CONSTRAINT CREATE for ${describeConstraint(spec)} did not reach OPERATIONAL ` +
        `within ${ctx.constraintTimeoutMs}ms (last observed status: ${status ?? 'not found'}).`,
    );
  }
}

async function createMissingConstraints(
  ctx: Ctx,
): Promise<{ created: string[]; existing: string[] }> {
  const created: string[] = [];
  const existing: string[] = [];
  /* oxlint-disable no-await-in-loop -- each constraint is checked, created and awaited in order */
  for (const spec of SCHEMA_CONSTRAINTS) {
    const found = await findConstraint(ctx, spec);
    if (found !== undefined) {
      // A row left PENDING by an interrupted earlier run is waited for; a FAILED one is an error.
      await awaitOperational(ctx, spec, found);
      existing.push(describeConstraint(spec));
      continue;
    }
    // GRAPH.CONSTRAINT CREATE <graph> UNIQUE NODE <label> PROPERTIES <n> <prop...>
    await ctx.client.raw<string>([
      'GRAPH.CONSTRAINT',
      'CREATE',
      ctx.client.graphName,
      spec.type,
      spec.entityType,
      spec.label,
      'PROPERTIES',
      String(spec.properties.length),
      ...spec.properties,
    ]);
    // The reply is "PENDING", never trusted: read the real status.
    await awaitOperational(ctx, spec, await findConstraint(ctx, spec));
    created.push(describeConstraint(spec));
  }
  /* oxlint-enable no-await-in-loop */
  return { created, existing };
}

async function run(ctx: Ctx): Promise<BootstrapReport> {
  const expected = CPG_SCHEMA.version;
  const found = await readVersion(ctx.client, ctx.q);
  let action: SchemaVersionResult['action'];
  if (found === undefined) {
    action = 'created';
  } else if (found === expected) {
    action = 'matched';
  } else {
    action = 'rebuilt';
    await ctx.client.dropGraph();
    await ctx.client.query('RETURN 1', {}, ctx.q);
  }

  const indexes = await createMissingIndexes(ctx);
  const constraints = await createMissingConstraints(ctx);

  if (action !== 'matched') {
    await ctx.client.query(
      META_DATA_MERGE,
      { version: expected, engineVersion: ctx.engineVersion, createdAt: new Date().toISOString() },
      ctx.q,
    );
  }

  return {
    indexesCreated: indexes.created,
    indexesExisting: indexes.existing,
    constraintsCreated: constraints.created,
    constraintsExisting: constraints.existing,
    schemaVersion: { expected, found, action },
    tiers: { expected: ['SEAT'], found: undefined }, // SEAT (L2d): META_DATA.tiers is not read or written yet
  };
}

/**
 * Bootstraps a graph's indexes, constraint and META_DATA singleton; safe to call repeatedly.
 * Precondition: the key exists (openCpgStore ran RETURN 1). Every read is roQuery. Errors are
 * StoreErrors: SCHEMA_INVALID for a constraint that never becomes OPERATIONAL, anything the client
 * threw mapped by toStoreError (TIMEOUT, CONNECTION_LOST, BACKEND).
 */
export async function bootstrapSchema(
  client: FalkorGraphClient,
  opts: BootstrapOptions = {},
): Promise<BootstrapReport> {
  // REAL
  const ctx: Ctx = {
    client,
    q: { timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS },
    constraintTimeoutMs: opts.constraintTimeoutMs ?? DEFAULT_CONSTRAINT_TIMEOUT_MS,
    pollIntervalMs: opts.constraintPollIntervalMs ?? DEFAULT_CONSTRAINT_POLL_INTERVAL_MS,
    sleep: opts.sleep ?? defaultSleep,
    engineVersion: opts.engineVersion ?? 'unknown',
  };
  try {
    return await run(ctx);
  } catch (error) {
    throw toStoreError(error, `bootstrap ${client.graphName}`);
  }
}

/**
 * META_DATA.schema_version through roQuery, or undefined when there is no META_DATA node (or it
 * carries no numeric schema_version). Errors are StoreErrors via toStoreError.
 */
export async function readSchemaVersion(
  client: FalkorGraphClient,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<number | undefined> {
  // REAL
  try {
    return await readVersion(client, { timeoutMs });
  } catch (error) {
    throw toStoreError(error, `schema_version ${client.graphName}`);
  }
}
