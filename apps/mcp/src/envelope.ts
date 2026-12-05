// Every tool result's top level (U10.1.1, C-MCP; the U10 gate): the graph's state, whether the
// answer may be incomplete, the nodes it names that are not fresh, and the paging fields, which a tool
// that answers in rows takes from pageOf (U10.1 part 1b.1).

import type { GraphState } from './graph-source';

/**
 * `read-failed`: the store refused a read, or a tool body threw. `cursor-invalid` and `cursor-stale`:
 * pageOf refused the cursor. `graph-unavailable`: no graph is open to answer from. `invalid-path`: a
 * path names nothing inside the workspace (part 1b.2).
 */
export type EnvelopeErrorCode =
  | 'read-failed'
  | 'cursor-invalid'
  | 'cursor-stale'
  | 'graph-unavailable'
  | 'invalid-path';

/** A page's continuation: truncated is true exactly when cursor is not null. */
export interface Paging {
  readonly truncated: boolean;
  readonly cursor: string | null;
}

export interface Envelope {
  readonly status: GraphState;
  /** True when `status` is not `ready`, `stale_nodes` is not empty, or `error` is present. */
  readonly partial: boolean;
  /** The ids of the nodes the answer names that are not fresh, each once, in first-named order. */
  readonly stale_nodes: readonly string[];
  /** True when the answer continues past this result; `cursor` then fetches the rest. */
  readonly truncated: boolean;
  readonly cursor: string | null;
  /** The answer; null with `error`. */
  readonly result: unknown;
  readonly error?: { readonly code: EnvelopeErrorCode; readonly message: string };
}

/** Each id once, in first-named order. A new array: the caller's list is not kept. */
function unique(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The envelope of a whole answer: `stale` deduplicated in first-named order, not truncated, cursor
 * null, `partial` by its rule.
 */
// REAL
export function answerEnvelope(
  status: GraphState,
  result: unknown,
  stale: readonly string[],
): Envelope {
  const staleNodes = unique(stale);
  return {
    status,
    partial: status !== 'ready' || staleNodes.length > 0,
    stale_nodes: staleNodes,
    truncated: false,
    cursor: null,
    result,
  };
}

/**
 * The envelope of one page of an answer: answerEnvelope's, with truncated and cursor from `paging`.
 * A page that continues does not make the answer partial: `partial` keeps answerEnvelope's rule.
 */
// REAL
export function pagedEnvelope(
  status: GraphState,
  result: unknown,
  stale: readonly string[],
  paging: Paging,
): Envelope {
  return {
    ...answerEnvelope(status, result, stale),
    truncated: paging.truncated,
    cursor: paging.cursor,
  };
}

/** The envelope of a failure: `partial` true, no stale nodes, not truncated, `result` null. */
// REAL
export function errorEnvelope(
  status: GraphState,
  code: EnvelopeErrorCode,
  message: string,
): Envelope {
  return {
    status,
    partial: true,
    stale_nodes: [],
    truncated: false,
    cursor: null,
    result: null,
    error: { code, message },
  };
}
