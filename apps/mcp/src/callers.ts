// callers_of and callees_of (U10.1 part 1c, C-MCP I-22, I-23): who calls a declaration, and what a
// body calls, as the graph's CALLS, IN_SCOPE, DEFINES and ALIAS_OF edges say. A call the resolver could
// not answer is listed as such, with its reason, and is never counted as a caller or given a callee.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

export const CALLS_DEFAULT_LIMIT = 50;

/** The arguments of either tool, as the input schema admits them. */
export interface CallsArgs {
  /** A declaration id, or an exact SYMBOL fqn (calls.ts resolveTarget). */
  readonly target: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * callers_of, answered from callIndexOf(the payload source.read() gives), under
 * source.status().state read before the read. The target is resolveTarget(index, args.target).
 *
 * A CALLS edge reaches the target when the target has a SYMBOL and the edge's symbol is that SYMBOL
 * or stands for it (calls.ts followAliases): a call through a re-export calls what it re-exports
 * (04-schema TARGETS).
 *
 * Rows, one per call site:
 * - Attributed: each call with a CALLS edge (CallSite.edges) that reaches the target. Its
 *   `resolution` and `reason` are that edge's (the first such edge's, when it has several), `via` is
 *   that edge's fqn when its symbol is not the target's SYMBOL, else null, and `attributed` is true.
 * - Unattributed, only when the target names a declaration that is not a module: each call with no
 *   CALLS edge at all whose callee_name equals the declaration's name. Its `resolution` and `reason`
 *   are its resolution_status and resolution_reason, `via` is null, and `attributed` is false. These
 *   are not callers the graph knows: they are listed so that what the answer may miss is visible.
 * A call with a CALLS edge to some other symbol only is no row.
 *
 * Each row is `{ id, file, range, callee_name, receiver_text, kind, args_count, status, stale,
 * resolution, reason, attributed, via, caller }`, the first nine the CallSite's; `caller` is the
 * declaration the call's scope names, as `{ id, name, kind, fqn }`, or null when its scope is null or
 * names no declaration.
 *
 * Order: attributed rows before unattributed ones; then file (code-unit order), the range's start
 * line, its start column (the two leading integers of `L:C-L:C`, a null or unparsable range after every
 * parsable one), then id (code-unit order).
 *
 * The rows are paged by pageOf: tool `callers_of`, args `{ target }` as given, limit `limit` or
 * CALLS_DEFAULT_LIMIT, and the cursor. The result is `{ target, total, attributed, offset, rows }`:
 * `target` the resolved Target, or null when the graph holds nothing it names (then no row), and
 * `attributed` the number of attributed rows in the whole answer. stale_nodes: the page's stale rows.
 *
 * Failures, as find_symbol's: a rejected read is `read-failed` with the error's message (String() of a
 * non-Error); a null read is `graph-unavailable` with find_symbol's messages; a refused cursor is its
 * code and message. Each is under the state read first.
 */
// SEAT
export function callersOf(_source: GraphSource, _args: CallsArgs): Promise<Envelope> {
  throw new Error('SEAT: callersOf');
}

/**
 * callees_of, read as callers_of is (one status, one read, resolveTarget, the same failures).
 *
 * Rows: each call whose scope is the target's declaration (so a call inside a nested function's
 * body belongs to that function, not to this one); none when the target names no declaration. Each
 * row is `{ id, file, range, callee_name, receiver_text, kind, args_count, status, stale, resolution,
 * reason, callees }`, the first nine the CallSite's:
 * - `resolution` and `reason`: its first CALLS edge's, when it has one; else its resolution_status and
 *   resolution_reason (an unresolved or dynamic call, with why);
 * - `callees`: one `{ fqn, resolution, reason, declaration }` per CALLS edge, in order, `declaration`
 *   being `{ id, name, kind, file }` of the declaration that defines the SYMBOL the edge's symbol
 *   stands for (followAliases; declarationOf), or null, as for an external symbol. A call with no
 *   CALLS edge has `callees` [].
 *
 * Order: the range's start line, then start column (a null or unparsable range after every parsable
 * one), then id (code-unit order). Paged by pageOf: tool `callees_of`, args `{ target }` as given,
 * limit `limit` or CALLS_DEFAULT_LIMIT, and the cursor. The result is `{ target, total, offset, rows }`
 * with `target` as callers_of's. stale_nodes: the page's stale rows.
 */
// SEAT
export function calleesOf(_source: GraphSource, _args: CallsArgs): Promise<Envelope> {
  throw new Error('SEAT: calleesOf');
}
