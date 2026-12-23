// Every tool result's top level (U10.1.1, C-MCP; the U10 gate): the graph's state, whether the
// answer may be incomplete, the nodes it names that are not fresh, and the paging fields, which a tool
// that answers in rows takes from pageOf (U10.1 part 1b.1), and why an answer read across the whole
// graph may miss rows (not_ready, sprint 90e).

import type { GraphState } from './graph-source';

/**
 * `read-failed`: the store refused a read, or a tool body threw. `cursor-invalid` and `cursor-stale`:
 * pageOf refused the cursor. `graph-unavailable`: no graph is open to answer from. `invalid-path`: a
 * path names nothing inside the workspace (part 1b.2). query_cypher's (sprint 90j, decision 280):
 * `cypher-needs-falkor`, the server's store is memory; `query-rejected`, FalkorDB refused the query
 * (a write clause, a syntax error: an engine-rejected EngineError); `query-timeout`, it ran past
 * timeout_ms (engine-timeout).
 */
export type EnvelopeErrorCode =
  | 'read-failed'
  | 'cursor-invalid'
  | 'cursor-stale'
  | 'graph-unavailable'
  | 'invalid-path'
  | 'cypher-needs-falkor'
  | 'query-rejected'
  | 'query-timeout'
  /** path_between: arguments that belong to the other mode (sprint 90l). */
  | 'invalid-arguments';

/** A page's continuation: truncated is true exactly when cursor is not null. */
export interface Paging {
  readonly truncated: boolean;
  readonly cursor: string | null;
}

/**
 * The pointer every `not_ready` carries (controller decision 266): graph_status names the code FILEs
 * that are not ready, so an answer counts them and lists none. L5f (decisions 328b, 328c): it names
 * damaged_files too, and says waiting does not make a damaged FILE ready, so an agent can tell a
 * damaged file (fix the source) from one still indexing (wait). Exactly: 'graph_status lists the
 * error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the
 * parser could not read them whole, and waiting does not make them ready), says per language what is
 * not read yet (unextracted; loop 13 decision 630), and counts every not-ready
 * code FILE (counts.not_ready_files)'.
 */
const NOT_READY_SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

export interface Envelope {
  readonly status: GraphState;
  /**
   * True when `status` is not `ready`, `stale_nodes` is not empty, `error` is present or `not_ready`
   * is present; file_outline's also when the FILE it reads is not ready (decision 265).
   */
  readonly partial: boolean;
  /** The ids of the nodes the answer names that are not fresh, each once, in first-named order. */
  readonly stale_nodes: readonly string[];
  /** True when the answer continues past this result; `cursor` then fetches the rest. */
  readonly truncated: boolean;
  readonly cursor: string | null;
  /** The answer; null with `error`. */
  readonly result: unknown;
  readonly error?: { readonly code: EnvelopeErrorCode; readonly message: string };
  /**
   * Why an answer read across the whole graph may miss rows (controller decision 266): the graph
   * holds code FILEs that are not ready (graph-index.ts fileNotReady), whose code it does not hold, or
   * holds out of date. `code_files` counts them (GraphIndex.notReadyFiles, 1 or more) and `see` is
   * NOT_READY_SEE: counted, never listed, no path named. Present only on a find_symbol, symbol_details
   * (a target it holds no declaration for), imports, importers (sprint 90h), callers_of, callees_of or
   * query_cypher (sprint 90j: its after count read's code_files_not_ready) answer over such a graph,
   * never with `error`; absent otherwise: no key.
   */
  readonly not_ready?: { readonly code_files: number; readonly see: string };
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
 * `envelope` with `not_ready` `{ code_files: notReadyFiles, see: NOT_READY_SEE }` and `partial`
 * true, every other field as it is. A new object: `envelope` is not changed.
 */
// REAL
function withNotReady(envelope: Envelope, notReadyFiles: number): Envelope {
  return {
    ...envelope,
    partial: true,
    not_ready: { code_files: notReadyFiles, see: NOT_READY_SEE },
  };
}

/**
 * The envelope of a whole answer: `stale` deduplicated in first-named order, not truncated, cursor
 * null, `partial` by its rule. `notReadyFiles` (default 0) counts the code FILEs that are not ready in
 * the graph the answer was read over: above 0, withNotReady adds `not_ready` and makes the answer
 * partial; 0 adds no `not_ready` key (decision 266).
 */
// REAL
export function answerEnvelope(
  status: GraphState,
  result: unknown,
  stale: readonly string[],
  notReadyFiles = 0,
): Envelope {
  const staleNodes = unique(stale);
  const envelope: Envelope = {
    status,
    partial: status !== 'ready' || staleNodes.length > 0,
    stale_nodes: staleNodes,
    truncated: false,
    cursor: null,
    result,
  };
  return notReadyFiles > 0 ? withNotReady(envelope, notReadyFiles) : envelope;
}

/**
 * The envelope of one page of an answer: answerEnvelope's (`notReadyFiles` included), with truncated
 * and cursor from `paging`. A page that continues does not make the answer partial: `partial` keeps
 * answerEnvelope's rule.
 */
// REAL
export function pagedEnvelope(
  status: GraphState,
  result: unknown,
  stale: readonly string[],
  paging: Paging,
  notReadyFiles = 0,
): Envelope {
  return {
    ...answerEnvelope(status, result, stale, notReadyFiles),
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
