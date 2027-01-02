// The calls the graph holds no CALLS edge for (issue 127, C-MCP I-37): an answer read from call edges
// cannot show them, so query_cypher says how many there are, and graph_status counts them for the project.

import { callIndexOf } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { cmp } from './util';

export interface UnlinkedCalls {
  /** CALLs with no CALLS edge that may hide a call an answer misses: all but the external ones. */
  readonly total: number;
  /** `total` by the call's resolution_reason, else its resolution_status, else `no-edge`; keys in code-unit order. */
  readonly by_reason: Readonly<Record<string, number>>;
  /** CALLs with no CALLS edge whose resolution_status is external: known to call outside code, no gap. */
  readonly external: number;
  /** Every CALL. */
  readonly of_calls: number;
}

/**
 * One row per (status, reason, linked). `outdegree` and not `NOT (c)-[:CALLS]->()`: on webpack's 48,535
 * calls it takes 24 ms, the pattern 500.
 */
export const UNLINKED_CALLS_QUERY =
  "MATCH (c:CALL) RETURN c.resolution_status AS status, c.resolution_reason AS reason, outdegree(c, 'CALLS') > 0 AS linked, count(c) AS n";

/** Lists the calls `total` counts that are written with the name $name. */
export const UNLINKED_CALLS_BY_NAME =
  "MATCH (c:CALL {callee_name: $name}) WHERE outdegree(c, 'CALLS') = 0 AND coalesce(c.resolution_status, '') <> 'external' RETURN c.file, c.range, c.receiver_text, coalesce(c.resolution_reason, c.resolution_status) AS reason ORDER BY c.file, c.range";

/** What the counts mean, and what no count can hold: the graph has no node or edge for either. */
export const UNLINKED_CALLS_NOTE =
  'No CALLS edge does not mean no call: your rows may miss any of total. external ones call outside code. Not in the graph at all: computed calls (obj[key](), f()()) and value reads with no REFERENCES edge.';

/**
 * The texts that may read a CALLS or REFERENCES edge. FalkorDB takes an edge's type only as a name written
 * in the query, so a query is clear of them when it writes neither name and no edge without a type.
 */
const CALL_EDGE_SIGNS: readonly RegExp[] = [
  /\b(?:CALLS|REFERENCES)\b/,
  // --, -->, <--, with any spaces between: an edge of any type.
  /-\s*-/,
  // An edge's bracket with no type after its name: [], [r], [*1..3], [r {status: 'x'}].
  /-\s*\[(?!\s*(?:\w+|`[^`]*`)?\s*:)/,
  // Counts edges, of any type when it names none.
  /\b(?:in|out)degree\b/i,
  // A procedure, or a function that is not Cypher's: either may walk any edge.
  /\bCALL\s+[\w`]+\s*\.|[\w`]\s*\.\s*[\w`]+\s*\(/i,
  // A comment may stand inside an edge and split what the other signs look for.
  /\/[/*]/,
];

/**
 * Whether `query` may read CALLS or REFERENCES edges: true for every query that does, and for some that do
 * not (an edge name inside a string, a procedure that reads no edge). Never decided by what the query
 * returns. UNLINKED_CALLS_BY_NAME itself is false: its rows are the calls the note is about.
 */
// REAL
export function readsCallEdges(query: string): boolean {
  return query !== UNLINKED_CALLS_BY_NAME && CALL_EDGE_SIGNS.some((sign) => sign.test(query));
}

interface Tally {
  readonly reasons: Map<string, number>;
  external: number;
  calls: number;
}

function add(
  tally: Tally,
  call: {
    readonly status: string | null;
    readonly reason: string | null;
    readonly linked: boolean;
  },
  n: number,
): void {
  tally.calls += n;
  if (call.linked) return;
  if (call.status === 'external') {
    tally.external += n;
    return;
  }
  const reason = call.reason ?? call.status ?? 'no-edge';
  tally.reasons.set(reason, (tally.reasons.get(reason) ?? 0) + n);
}

function countsOf({ reasons, external, calls }: Tally): UnlinkedCalls {
  const entries = [...reasons].toSorted(([a], [b]) => cmp(a, b));
  return {
    total: entries.reduce((sum, [, n]) => sum + n, 0),
    by_reason: Object.fromEntries(entries),
    external,
    of_calls: calls,
  };
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The counts of UNLINKED_CALLS_QUERY's rows; null when a row has no usable count or link. */
// REAL
export function unlinkedCallsIn(
  rows: readonly Readonly<Record<string, unknown>>[],
): UnlinkedCalls | null {
  const tally: Tally = { reasons: new Map(), external: 0, calls: 0 };
  for (const { status, reason, linked, n } of rows) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return null;
    if (typeof linked !== 'boolean') return null;
    add(tally, { status: textOrNull(status), reason: textOrNull(reason), linked }, n);
  }
  return countsOf(tally);
}

/** The counts of a payload: what UNLINKED_CALLS_QUERY counts on the same graph in FalkorDB. */
// REAL
export function unlinkedCallsOf(payload: GraphPayload): UnlinkedCalls {
  const tally: Tally = { reasons: new Map(), external: 0, calls: 0 };
  for (const call of callIndexOf(payload).calls) {
    const { resolution_status: status, resolution_reason: reason, edges } = call;
    add(tally, { status, reason, linked: edges.length > 0 }, 1);
  }
  return countsOf(tally);
}
