// FalkorDB's reply cap (BMO-203, C-STORE INV-31; controller decisions 353, 353a; owner decision
// 346: "Silent failures are unacceptable"). FalkorDB cuts every reply, a write's included, at
// RESULTSET_SIZE rows and says nothing (measured on v4.20.4: under a cap of 50, a statement created
// 100 nodes and returned 50 rows). The cap can change while the server runs; -1 is none, and 0
// answers every query with no row. The image's built-in arguments set 10000 (so cpg's store.mode
// docker runs with it); cpg's compose files replace those arguments and run with none. cpg never
// changes a server's cap: a shared server is not cpg's to configure.
//
// This module reads the cap and holds the proofs FalkorStore runs so that no read gives a short
// answer: the one-row shape of every whole-set read, read()'s refusal of a reply at the cap, and
// readAll's check against FalkorDB's own counts (db.meta.stats()).
// REAL: every export.

import { NODE_LABELS } from '@cpg/model';

import { storeError, storeErrorCode } from '../error';
import { toStoreError } from './timeout';
import type { FalkorGraphClient } from './types';

type Row = Readonly<Record<string, unknown>>;

/** The command that reads the cap: GRAPH.CONFIG GET RESULTSET_SIZE. */
export const RESULTSET_SIZE_COMMAND: readonly string[] = ['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE'];

/**
 * FalkorDB's own counts in ONE row (`labels`, `relTypes`, `nodeCount`, `relCount`, ...), read from
 * the graph's counters without a scan.
 */
export const META_STATS = 'CALL db.meta.stats()';

const OWNER_NOTE = "(cpg never changes a server's RESULTSET_SIZE; the server's owner can raise it)";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function capValueOf(reply: unknown): { found: boolean; value?: unknown } {
  if (!Array.isArray(reply)) {
    return { found: false };
  }
  if (reply.length === 2 && reply[0] === 'RESULTSET_SIZE') {
    return { found: true, value: reply[1] };
  }
  if (reply.length === 1) {
    const inner: unknown = reply[0];
    if (Array.isArray(inner) && inner.length === 2 && inner[0] === 'RESULTSET_SIZE') {
      return { found: true, value: inner[1] };
    }
  }
  return { found: false };
}

function safeIntegerOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

function unreadable(
  why: string,
  cause?: unknown,
  code: 'BACKEND' | 'TIMEOUT' | 'CONNECTION_LOST' = 'BACKEND',
) {
  const error = storeError(
    code,
    `cannot read FalkorDB's reply cap (GRAPH.CONFIG GET RESULTSET_SIZE): ${why}. cpg needs it because FalkorDB cuts every reply at RESULTSET_SIZE rows without saying so, and cpg must know an answer was not cut`,
  );
  return cause === undefined ? error : Object.assign(error, { cause });
}

/**
 * FalkorDB's reply cap: ONE `client.raw(RESULTSET_SIZE_COMMAND)`. The reply is
 * `['RESULTSET_SIZE', v]` (v4.20.4) or `[['RESULTSET_SIZE', v]]`, v a safe integer or the decimal
 * digits of one (a leading '-' allowed). v >= 2: v. v < 0 (-1, no cap): Infinity.
 *
 * Refusals, each a StoreError BACKEND unless said otherwise, so the store does not open (controller
 * decision 353a Q5):
 * - v = 0, exactly: `FalkorDB's RESULTSET_SIZE is 0: it answers every query with no rows, so cpg
 *   cannot read this graph (cpg never changes a server's RESULTSET_SIZE; the server's owner can
 *   raise it)`
 * - v = 1, exactly (round two, review A6: a whole-set read answers up to 2 rows, one per UNION ALL
 *   branch): `FalkorDB's RESULTSET_SIZE is 1: cpg's reads answer up to 2 rows, one per UNION ALL
 *   branch, so cpg cannot read this graph (cpg never changes a server's RESULTSET_SIZE; the
 *   server's owner can raise it)`
 * - the command rejects, or the reply has any other shape: `cannot read FalkorDB's reply cap
 *   (GRAPH.CONFIG GET RESULTSET_SIZE): <why>. cpg needs it because FalkorDB cuts every reply at
 *   RESULTSET_SIZE rows without saying so, and cpg must know an answer was not cut`, <why> being
 *   the rejection's message (String() of a non-Error) or `unexpected reply <JSON.stringify(reply)>`.
 *   A rejection that toStoreError (timeout.ts) classifies TIMEOUT or CONNECTION_LOST keeps that
 *   code (round two, review A5: a lost or timed-out connection is reported as any read's is, never
 *   as FalkorDB refusing the query); every other rejection is BACKEND.
 */
export async function readReplyCap(client: Pick<FalkorGraphClient, 'raw'>): Promise<number> {
  let reply: unknown;
  try {
    reply = await client.raw(RESULTSET_SIZE_COMMAND);
  } catch (error) {
    const mapped = storeErrorCode(toStoreError(error, ''));
    const code = mapped === 'TIMEOUT' || mapped === 'CONNECTION_LOST' ? mapped : 'BACKEND';
    const why = error instanceof Error ? error.message : String(error);
    throw unreadable(why, error, code);
  }
  const found = capValueOf(reply);
  const v = found.found ? safeIntegerOf(found.value) : undefined;
  if (v === undefined) {
    throw unreadable(`unexpected reply ${JSON.stringify(reply)}`);
  }
  if (v >= 2) {
    return v;
  }
  if (v < 0) {
    return Infinity;
  }
  if (v === 0) {
    throw storeError(
      'BACKEND',
      `FalkorDB's RESULTSET_SIZE is 0: it answers every query with no rows, so cpg cannot read this graph ${OWNER_NOTE}`,
    );
  }
  throw storeError(
    'BACKEND',
    `FalkorDB's RESULTSET_SIZE is 1: cpg's reads answer up to 2 rows, one per UNION ALL branch, so cpg cannot read this graph ${OWNER_NOTE}`,
  );
}

/**
 * The rows of a whole-set read (INV-31): its statement answers exactly `branches` rows by
 * construction (one aggregate per UNION ALL branch), each holding its rows as the list in column
 * `rows`, which no cap can cut. Returns the lists concatenated in branch order. A reply of any other
 * row count (a cap of 0 set after open answers none), or a row whose `rows` is not an array, is
 * StoreError BACKEND `<read>: expected <branches> row(s), each holding its rows as one list; got
 * <data.length>` (the same text for both).
 */
export function collectedRows(data: readonly Row[], branches: number, read: string): unknown[] {
  const out: unknown[] = [];
  let ok = data.length === branches;
  for (const row of data) {
    const list: unknown = row['rows'];
    if (Array.isArray(list)) {
      // One push per element: a spread of a list this long would pass the engine's argument limit.
      for (const element of list as unknown[]) out.push(element);
    } else {
      ok = false;
    }
  }
  if (!ok) {
    throw storeError(
      'BACKEND',
      `${read}: expected ${String(branches)} row(s), each holding its rows as one list; got ${String(data.length)}`,
    );
  }
  return out;
}

/**
 * read(cypher)'s rule (INV-31; controller decision 353a Q2): caller Cypher has no row count to
 * check, so a reply of `rows` rows at or over `cap` may have been cut, and is StoreError CAPACITY,
 * never rows:
 *   `the answer reached FalkorDB's reply cap: <rows> rows came back and RESULTSET_SIZE is <cap>, so
 *   it may be cut (FalkorDB cuts every reply at RESULTSET_SIZE rows without saying so). Page it below
 *   <cap> rows with ORDER BY and SKIP/LIMIT, or return an aggregate (count(), collect())`
 * Under the cap, or with no cap (Infinity), it returns.
 */
export function assertUnderCap(rows: number, cap: number): void {
  if (rows >= cap) {
    throw storeError(
      'CAPACITY',
      `the answer reached FalkorDB's reply cap: ${String(rows)} rows came back and RESULTSET_SIZE is ${String(cap)}, so it may be cut (FalkorDB cuts every reply at RESULTSET_SIZE rows without saying so). Page it below ${String(cap)} rows with ORDER BY and SKIP/LIMIT, or return an aggregate (count(), collect())`,
    );
  }
}

/** FalkorDB's own counts, as META_STATS gives them. */
export interface GraphCounts {
  /** nodeCount. */
  readonly nodes: number;
  /** relCount. */
  readonly edges: number;
  /** labels: nodes per label, the CPG co-label and any label outside the schema included. */
  readonly labels: Readonly<Record<string, number>>;
  /** relTypes: edges per type. */
  readonly types: Readonly<Record<string, number>>;
}

/**
 * META_STATS's reply as GraphCounts: exactly one row whose `nodeCount` and `relCount` are
 * non-negative safe integers and whose `labels` and `relTypes` are plain objects whose values all
 * are. Anything else is StoreError BACKEND `readAll: db.meta.stats() gave no counts to check the
 * read against (<JSON.stringify(data)>)`.
 */
export function graphCountsOf(data: readonly Row[]): GraphCounts {
  const bad = (): never => {
    throw storeError(
      'BACKEND',
      `readAll: db.meta.stats() gave no counts to check the read against (${JSON.stringify(data)})`,
    );
  };
  const count = (v: unknown): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : bad();
  const table = (v: unknown): Record<string, number> => {
    if (!isRecord(v)) {
      return bad();
    }
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(v)) {
      out[k] = count(n);
    }
    return out;
  };
  if (data.length !== 1) {
    return bad();
  }
  const row = data[0];
  if (row === undefined) {
    return bad();
  }
  return {
    nodes: count(row['nodeCount']),
    edges: count(row['relCount']),
    labels: table(row['labels']),
    types: table(row['relTypes']),
  };
}

/** What readAll's windows read, counted as db.meta.stats() counts. */
export interface ReadCounts {
  /** Node rows read per schema label (a payload node's type), META_DATA's included. */
  readonly labels: Readonly<Record<string, number>>;
  /** Edges read per type. */
  readonly types: Readonly<Record<string, number>>;
}

type Table = Readonly<Record<string, number>>;

function at(table: Table, key: string): number {
  return Object.hasOwn(table, key) ? (table[key] ?? 0) : 0;
}

function names(...tables: Table[]): string[] {
  return [...new Set(tables.flatMap((t) => Object.keys(t)))];
}

function sum(table: Table): number {
  return Object.values(table).reduce((a, b) => a + b, 0);
}

function byUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function differing(keys: string[], r: Table, h: Table): string[] {
  return keys
    .filter((k) => at(r, k) !== at(h, k))
    .toSorted(byUnit)
    .map((k) => `${k} ${String(at(r, k))} of ${String(at(h, k))}`);
}

/**
 * readAll's completeness proof (INV-31; controller decision 353a Q1, the E1 finding behind C1):
 * `before` and `after` are META_STATS read before readAll's first read and after its last, `read`
 * what its windows gave. It returns when FalkorDB's counts did not move and the read equals them.
 * Otherwise it throws StoreError BACKEND naming the store read, so a short graph never reaches a
 * caller (verify would blame the user's code for edges the read lost):
 * 1. Moved: `before` and `after` differ in nodes, in edges, or in any label's or type's count (an
 *    absent one is 0): `FalkorStore.readAll: FalkorDB's counts moved during the read
 *    (db.meta.stats() before and after: <before.nodes> -> <after.nodes> nodes, <before.edges> ->
 *    <after.edges> edges), so a write ran while it read; nothing is returned (read again)`. No
 *    retry here (controller decision 353a Q4).
 * 2. Short or long: compared are each schema node label (NODE_LABELS, META_DATA included; the CPG
 *    co-label and labels outside the schema are not, the totals cover them), read.labels[l] against
 *    after.labels[l]; each edge type in after.types or read.types, read.types[t] against
 *    after.types[t] (absent = 0); and the totals, the sum of read.labels against after.nodes and the
 *    sum of read.types against after.edges. Any difference: `FalkorStore.readAll read <sum of
 *    read.labels> of FalkorDB's <after.nodes> nodes and <sum of read.types> of its <after.edges>
 *    edges (db.meta.stats(), unchanged during the read): <entries>`, <entries> being `<name> <read>
 *    of <held>` for each label that differs and then each type that differs, each group in
 *    code-unit order, joined by '; ', or `no label or type differs` when only a total does.
 * Numbers are written as String() writes them.
 */
export function checkReadAll(before: GraphCounts, after: GraphCounts, read: ReadCounts): void {
  const moved =
    before.nodes !== after.nodes ||
    before.edges !== after.edges ||
    names(before.labels, after.labels).some((k) => at(before.labels, k) !== at(after.labels, k)) ||
    names(before.types, after.types).some((k) => at(before.types, k) !== at(after.types, k));
  if (moved) {
    throw storeError(
      'BACKEND',
      `FalkorStore.readAll: FalkorDB's counts moved during the read (db.meta.stats() before and after: ${String(before.nodes)} -> ${String(after.nodes)} nodes, ${String(before.edges)} -> ${String(after.edges)} edges), so a write ran while it read; nothing is returned (read again)`,
    );
  }
  const labelEntries = differing(
    NODE_LABELS.map((spec) => spec.label as string),
    read.labels,
    after.labels,
  );
  const typeEntries = differing(names(after.types, read.types), read.types, after.types);
  const readNodes = sum(read.labels);
  const readEdges = sum(read.types);
  const all = [...labelEntries, ...typeEntries];
  if (all.length > 0 || readNodes !== after.nodes || readEdges !== after.edges) {
    throw storeError(
      'BACKEND',
      `FalkorStore.readAll read ${String(readNodes)} of FalkorDB's ${String(after.nodes)} nodes and ${String(readEdges)} of its ${String(after.edges)} edges (db.meta.stats(), unchanged during the read): ${all.length > 0 ? all.join('; ') : 'no label or type differs'}`,
    );
  }
}
