// callers_of and callees_of (U10.1 part 1c, C-MCP I-22, I-23): who calls a declaration, and what a
// body calls, as the graph's CALLS, IN_SCOPE, DEFINES and ALIAS_OF edges say. A call the resolver could
// not answer is listed as such, with its reason, and is never counted as a caller or given a callee.

import { callIndexOf, followAliases, resolveTarget } from './calls';
import type { CallEdge, CallIndex, CallSite, ResolvedTarget, Target } from './calls';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState } from './graph-source';
import { indexOf } from './graph-index';
import type { Declaration } from './graph-index';
import { pageOf } from './page';
import { graphUnavailable, positionOf } from './symbols';

export const CALLS_DEFAULT_LIMIT = 50;

/** The arguments of either tool, as the input schema admits them. */
export interface CallsArgs {
  /** A declaration id, or an exact SYMBOL fqn (calls.ts resolveTarget). */
  readonly target: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

function cmp(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePosition(a: string | null, b: string | null): number {
  const pa = positionOf(a);
  const pb = positionOf(b);
  if (pa === null) return pb === null ? 0 : 1;
  if (pb === null) return -1;
  return cmp(pa[0], pb[0]) || cmp(pa[1], pb[1]);
}

type Prologue =
  | { readonly kind: 'failed'; readonly envelope: Envelope }
  | {
      readonly kind: 'read';
      readonly state: GraphState;
      readonly index: CallIndex;
      readonly resolved: ResolvedTarget | null;
      /** indexOf(payload).notReadyFiles: the envelope's not_ready (decision 266). */
      readonly notReadyFiles: number;
    };

async function prologue(source: GraphSource, target: string): Promise<Prologue> {
  const { state, error } = source.status();
  let payload;
  try {
    payload = await source.read();
  } catch (caught: unknown) {
    return {
      kind: 'failed',
      envelope: errorEnvelope(
        state,
        'read-failed',
        caught instanceof Error ? caught.message : String(caught),
      ),
    };
  }
  if (payload === null) return { kind: 'failed', envelope: graphUnavailable(state, error) };
  const index = callIndexOf(payload);
  return {
    kind: 'read',
    state,
    index,
    resolved: resolveTarget(index, target),
    notReadyFiles: indexOf(payload).notReadyFiles,
  };
}

interface CallerRow {
  readonly id: string;
  readonly file: string;
  readonly range: string | null;
  readonly callee_name: string | null;
  readonly receiver_text: string | null;
  readonly kind: string | null;
  readonly args_count: number | null;
  readonly status: string | null;
  readonly stale: boolean;
  readonly resolution: string | null;
  readonly reason: string | null;
  readonly attributed: boolean;
  readonly via: string | null;
  readonly caller: {
    readonly id: string;
    readonly name: string;
    readonly kind: string | null;
    readonly fqn: string | null;
  } | null;
}

function targetOrNull(resolved: ResolvedTarget | null): Target | null {
  return resolved?.target ?? null;
}

function callerOf(index: CallIndex, call: CallSite): CallerRow['caller'] {
  if (call.scope === null) return null;
  const d = index.declarations.get(call.scope);
  return d === undefined ? null : { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn };
}

function compareCallers(a: CallerRow, b: CallerRow): number {
  return (
    cmp(a.attributed ? 0 : 1, b.attributed ? 0 : 1) ||
    cmp(a.file, b.file) ||
    comparePosition(a.range, b.range) ||
    cmp(a.id, b.id)
  );
}

/**
 * Where callerRows looks a target up instead of scanning every call (2026-12-13 performance research
 * R5): positions in `index.calls`, ascending.
 * - `bySymbol`: each SYMBOL a call's CALLS edge targets, or that edge's target stands for
 *   (followAliases), to the calls with such an edge;
 * - `byCallee`: each callee_name of a call with no CALLS edge, to those calls.
 * Built on the first callers_of of a CallIndex, kept with it.
 */
interface CallerLookup {
  readonly bySymbol: ReadonlyMap<string, readonly number[]>;
  readonly byCallee: ReadonlyMap<string, readonly number[]>;
}

const LOOKUPS = new WeakMap<CallIndex, CallerLookup>();

function push(map: Map<string, number[]>, key: string, at: number): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [at]);
  else if (list.at(-1) !== at) list.push(at);
}

function lookupOf(index: CallIndex): CallerLookup {
  const cached = LOOKUPS.get(index);
  if (cached !== undefined) return cached;
  const bySymbol = new Map<string, number[]>();
  const byCallee = new Map<string, number[]>();
  for (const [at, call] of index.calls.entries()) {
    if (call.edges.length === 0) {
      if (call.callee_name !== null) push(byCallee, call.callee_name, at);
      continue;
    }
    for (const e of call.edges) {
      push(bySymbol, e.symbol, at);
      push(bySymbol, followAliases(index, e.symbol), at);
    }
  }
  const built = { bySymbol, byCallee };
  LOOKUPS.set(index, built);
  return built;
}

/** The calls callerRows may answer with for `sym` and `declaration`, in payload order. */
function candidates(
  index: CallIndex,
  sym: string | null,
  declaration: Declaration | null,
): readonly CallSite[] {
  const lookup = lookupOf(index);
  const direct = sym === null ? [] : (lookup.bySymbol.get(sym) ?? []);
  const named =
    declaration === null || declaration.kind === 'module'
      ? []
      : (lookup.byCallee.get(declaration.name) ?? []);
  const at = named.length === 0 ? direct : [...direct, ...named].toSorted((x, y) => x - y);
  const calls: CallSite[] = [];
  for (const i of at) {
    const call = index.calls[i];
    if (call !== undefined) calls.push(call);
  }
  return calls;
}

function callerRows(index: CallIndex, resolved: ResolvedTarget | null): CallerRow[] {
  const sym = resolved?.symbol ?? null;
  const declaration = resolved?.declaration ?? null;
  const rows: CallerRow[] = [];
  for (const call of candidates(index, sym, declaration)) {
    const common = {
      id: call.id,
      file: call.file,
      range: call.range,
      callee_name: call.callee_name,
      receiver_text: call.receiver_text,
      kind: call.kind,
      args_count: call.args_count,
      status: call.status,
      stale: call.stale,
    };
    const edge =
      sym === null
        ? undefined
        : call.edges.find((e) => e.symbol === sym || followAliases(index, e.symbol) === sym);
    if (edge !== undefined) {
      rows.push({
        ...common,
        resolution: edge.resolution,
        reason: edge.reason,
        attributed: true,
        via: edge.symbol === sym ? null : edge.fqn,
        caller: callerOf(index, call),
      });
    } else if (
      declaration !== null &&
      declaration.kind !== 'module' &&
      call.edges.length === 0 &&
      call.callee_name === declaration.name
    ) {
      rows.push({
        ...common,
        resolution: call.resolution_status,
        reason: call.resolution_reason,
        attributed: false,
        via: null,
        caller: callerOf(index, call),
      });
    }
  }
  return rows;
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
 * The envelope is pagedEnvelope's with notReadyFiles indexOf(payload).notReadyFiles (controller
 * decision 266): a call in a code FILE that is not ready is missing, so over such a graph the answer
 * (a null target included) is partial and carries not_ready.
 *
 * Failures, as find_symbol's: a rejected read is `read-failed` with the error's message (String() of a
 * non-Error); a null read is `graph-unavailable` with find_symbol's messages; a refused cursor is its
 * code and message. Each is under the state read first.
 */
// REAL
export async function callersOf(source: GraphSource, args: CallsArgs): Promise<Envelope> {
  const pro = await prologue(source, args.target);
  if (pro.kind === 'failed') return pro.envelope;
  const { state, index, resolved, notReadyFiles } = pro;
  const rows = callerRows(index, resolved).toSorted(compareCallers);
  const attributed = rows.filter((r) => r.attributed).length;
  const page = pageOf(rows, {
    tool: 'callers_of',
    args: { target: args.target },
    limit: args.limit ?? CALLS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const stale = page.rows.filter((r) => r.stale).map((r) => r.id);
  return pagedEnvelope(
    state,
    {
      target: targetOrNull(resolved),
      total: page.total,
      attributed,
      offset: page.offset,
      rows: page.rows,
    },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    notReadyFiles,
  );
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
 * with `target` as callers_of's. stale_nodes: the page's stale rows. The envelope carries not_ready as
 * callers_of's does (decision 266): a target or callee declared in a code FILE that is not ready is
 * missing.
 */
// REAL
export async function calleesOf(source: GraphSource, args: CallsArgs): Promise<Envelope> {
  const pro = await prologue(source, args.target);
  if (pro.kind === 'failed') return pro.envelope;
  const { state, index, resolved, notReadyFiles } = pro;
  const declaration = resolved?.declaration ?? null;
  const rows = (declaration === null ? [] : index.calls.filter((c) => c.scope === declaration.id))
    .map((call) => {
      const first = call.edges[0];
      return {
        id: call.id,
        file: call.file,
        range: call.range,
        callee_name: call.callee_name,
        receiver_text: call.receiver_text,
        kind: call.kind,
        args_count: call.args_count,
        status: call.status,
        stale: call.stale,
        resolution: first === undefined ? call.resolution_status : first.resolution,
        reason: first === undefined ? call.resolution_reason : first.reason,
        callees: call.edges.map((e: CallEdge) => {
          const id = index.declarationOf.get(followAliases(index, e.symbol));
          const d = id === undefined ? undefined : index.declarations.get(id);
          return {
            fqn: e.fqn,
            resolution: e.resolution,
            reason: e.reason,
            declaration:
              d === undefined ? null : { id: d.id, name: d.name, kind: d.kind, file: d.file },
          };
        }),
      };
    })
    .toSorted((a, b) => comparePosition(a.range, b.range) || cmp(a.id, b.id));
  const page = pageOf(rows, {
    tool: 'callees_of',
    args: { target: args.target },
    limit: args.limit ?? CALLS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const stale = page.rows.filter((r) => r.stale).map((r) => r.id);
  return pagedEnvelope(
    state,
    { target: targetOrNull(resolved), total: page.total, offset: page.offset, rows: page.rows },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    notReadyFiles,
  );
}
