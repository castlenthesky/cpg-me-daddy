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
// SEAT: every function below (RED, sprint F1); the two constants are REAL.

import type { StoreError } from '../contract';
import { storeError } from '../error';
import type { FalkorGraphClient } from './types';

type Row = Readonly<Record<string, unknown>>;

/** The command that reads the cap: GRAPH.CONFIG GET RESULTSET_SIZE. */
export const RESULTSET_SIZE_COMMAND: readonly string[] = ['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE'];

/**
 * FalkorDB's own counts in ONE row (`labels`, `relTypes`, `nodeCount`, `relCount`, ...), read from
 * the graph's counters without a scan.
 */
export const META_STATS = 'CALL db.meta.stats()';

function seat(name: string): StoreError {
  return storeError('BACKEND', `SEAT: not built yet: ${name} (BMO-203, sprint F1)`);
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
  // SEAT: BMO-203 (sprint F1)
  await Promise.resolve(client);
  throw seat('readReplyCap');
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
  // SEAT: BMO-203 (sprint F1)
  void data;
  void branches;
  throw seat(`collectedRows (${read})`);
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
  // SEAT: BMO-203 (sprint F1)
  void rows;
  void cap;
  throw seat('assertUnderCap');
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
  // SEAT: BMO-203 (sprint F1)
  void data;
  throw seat('graphCountsOf');
}

/** What readAll's windows read, counted as db.meta.stats() counts. */
export interface ReadCounts {
  /** Node rows read per schema label (a payload node's type), META_DATA's included. */
  readonly labels: Readonly<Record<string, number>>;
  /** Edges read per type. */
  readonly types: Readonly<Record<string, number>>;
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
  // SEAT: BMO-203 (sprint F1)
  void before;
  void after;
  void read;
  throw seat('checkReadAll');
}
