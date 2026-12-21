// The per-payload call index (U10.1 part 1c, C-MCP I-22, I-23): every CALL site with its enclosing
// body (IN_SCOPE) and the answers the resolver wrote for it, and the SYMBOL links a call's target is
// read through (DEFINES, ALIAS_OF). Like indexOf, it is built once per payload object. Every value is
// the payload's own: nothing is derived from an id, and a call's callee is never inferred from its name.

import type { GraphPayload } from '@cpg/model';
import { indexOf } from './graph-index';
import type { Declaration } from './graph-index';

/** One CALLS edge of a call site, to a SYMBOL node. Keys as tools print them. */
export interface CallEdge {
  /** The edge's target: a SYMBOL node's id. */
  readonly symbol: string;
  /** That SYMBOL's data.fqn when a string, else null. */
  readonly fqn: string | null;
  /** The edge's data.status when a string (04-schema resolution_status), else null. */
  readonly resolution: string | null;
  /** The edge's data.reason when a string, else null. */
  readonly reason: string | null;
}

/** One CALL node. Keys as tools print them. */
export interface CallSite {
  readonly id: string;
  /** data.file. */
  readonly file: string;
  /** data.range when a string, else null. */
  readonly range: string | null;
  /** data.callee_name when a string, else null. */
  readonly callee_name: string | null;
  /** data.receiver_text when a string, else null. */
  readonly receiver_text: string | null;
  /** data.kind when a string (04-schema call_kind: call, new, decorator, await), else null. */
  readonly kind: string | null;
  /** data.args_count when a number, else null. */
  readonly args_count: number | null;
  /** data.status (the node's lifecycle status) when a string, else null. */
  readonly status: string | null;
  /** The rule Declaration.stale states (graph-index.ts), for this node and the FILE at `file`. */
  readonly stale: boolean;
  /** data.resolution_status when a string: the resolver's answer for a call it wrote no edge for. */
  readonly resolution_status: string | null;
  /** data.resolution_reason when a string. */
  readonly resolution_reason: string | null;
  /** The target of the first IN_SCOPE edge, in payload order, whose source is this call; else null. */
  readonly scope: string | null;
  /** Its CALLS edges whose target is a SYMBOL node, in payload order. */
  readonly edges: readonly CallEdge[];
}

export interface CallIndex {
  /** Every CALL node whose data.file is a string, in payload order. */
  readonly calls: readonly CallSite[];
  /** indexOf(payload)'s declarations, by id. */
  readonly declarations: ReadonlyMap<string, Declaration>;
  /**
   * A declaration's SYMBOL: the target of its first DEFINES edge, in payload order, to a SYMBOL node
   * whose data.fqn is a string (the edge Declaration.fqn is read from). A declaration with none has
   * no entry.
   */
  readonly symbolOf: ReadonlyMap<string, string>;
  /**
   * A SYMBOL's declaration: the source of the first DEFINES edge, in payload order, into the SYMBOL
   * from a declaration (an id in `declarations`). A SYMBOL no declaration defines, as an external
   * one, has no entry.
   */
  readonly declarationOf: ReadonlyMap<string, string>;
  /** Each string data.fqn of a SYMBOL node, to the id of the first SYMBOL node in payload order with it. */
  readonly symbolByFqn: ReadonlyMap<string, string>;
  /**
   * Each SYMBOL node's id, to the data.fqn of the first SYMBOL node in payload order with that id
   * when a string, else null. An id no SYMBOL node has has no entry.
   */
  readonly symbolFqn: ReadonlyMap<string, string | null>;
  /**
   * Each SYMBOL's ALIAS_OF targets: the targets of the ALIAS_OF edges whose source is the SYMBOL and
   * whose target is a SYMBOL node other than it, in payload order. (An alias, such as a re-export,
   * points at the symbol it re-exports.)
   */
  readonly aliasOf: ReadonlyMap<string, readonly string[]>;
}

const INDEXES = new WeakMap<GraphPayload, CallIndex>();

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function targetOf(d: Declaration): Target {
  return { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn, file: d.file };
}

function build(payload: GraphPayload): CallIndex {
  const nodes = payload.nodes;
  const edges = payload.edges;
  const base = indexOf(payload);
  // Index loops, not for-of: see graph-index.ts build (R9).
  const declarations = new Map<string, Declaration>();
  for (let i = 0; i < base.declarations.length; i += 1) {
    const d = base.declarations[i];
    if (d !== undefined) declarations.set(d.id, d);
  }
  const symbolFqn = new Map<string, string | null>();
  const symbolByFqn = new Map<string, string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'SYMBOL') continue;
    const fqn = str(n.data?.['fqn']);
    if (!symbolFqn.has(n.id)) symbolFqn.set(n.id, fqn);
    if (fqn !== null && !symbolByFqn.has(fqn)) symbolByFqn.set(fqn, n.id);
  }
  const symbolOf = new Map<string, string>();
  const declarationOf = new Map<string, string>();
  const aliasOf = new Map<string, string[]>();
  const scopes = new Map<string, string>();
  const callEdges = new Map<string, CallEdge[]>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined) continue;
    if (e.type === 'DEFINES') {
      if (!declarations.has(e.source) || !symbolFqn.has(e.target)) continue;
      if (symbolFqn.get(e.target) !== null && !symbolOf.has(e.source)) {
        symbolOf.set(e.source, e.target);
      }
      if (!declarationOf.has(e.target)) declarationOf.set(e.target, e.source);
    } else if (e.type === 'ALIAS_OF') {
      if (!symbolFqn.has(e.source) || !symbolFqn.has(e.target) || e.source === e.target) continue;
      const list = aliasOf.get(e.source);
      if (list === undefined) aliasOf.set(e.source, [e.target]);
      else list.push(e.target);
    } else if (e.type === 'IN_SCOPE') {
      if (!scopes.has(e.source)) scopes.set(e.source, e.target);
    } else if (e.type === 'CALLS') {
      if (!symbolFqn.has(e.target)) continue;
      const edge: CallEdge = {
        symbol: e.target,
        fqn: symbolFqn.get(e.target) ?? null,
        resolution: str(e.data?.['status']),
        reason: str(e.data?.['reason']),
      };
      const list = callEdges.get(e.source);
      if (list === undefined) callEdges.set(e.source, [edge]);
      else list.push(edge);
    }
  }
  const calls: CallSite[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'CALL') continue;
    const data = n.data ?? {};
    const file = str(data['file']);
    if (file === null) continue;
    const status = str(data['status']);
    const revision = str(data['revision_id']);
    const fileEntry = base.files.get(file);
    calls.push({
      id: n.id,
      file,
      range: str(data['range']),
      callee_name: str(data['callee_name']),
      receiver_text: str(data['receiver_text']),
      kind: str(data['kind']),
      args_count: num(data['args_count']),
      status,
      stale:
        (status !== null && status !== 'ready') ||
        fileEntry === undefined ||
        revision === null ||
        fileEntry.revision_id === null ||
        revision !== fileEntry.revision_id,
      resolution_status: str(data['resolution_status']),
      resolution_reason: str(data['resolution_reason']),
      scope: scopes.get(n.id) ?? null,
      edges: callEdges.get(n.id) ?? [],
    });
  }
  return { calls, declarations, symbolOf, declarationOf, symbolByFqn, symbolFqn, aliasOf };
}

/**
 * The call index of `payload`: the same object for the same payload object, built on its first
 * call; a different payload object gets its own.
 */
// REAL
export function callIndexOf(payload: GraphPayload): CallIndex {
  const cached = INDEXES.get(payload);
  if (cached !== undefined) return cached;
  const built = build(payload);
  INDEXES.set(payload, built);
  return built;
}

/**
 * The SYMBOL `symbol` stands for, read through ALIAS_OF: `symbol` itself when a declaration defines
 * it (declarationOf) or it has no ALIAS_OF target or more than one (an alias with several targets is
 * ambiguous and stands for none of them); else what its one ALIAS_OF target stands for. Each symbol is
 * visited once: when the one target was already visited (a cycle), the walk stops at the symbol
 * before it. A symbol not in the index stands for itself.
 */
// REAL
export function followAliases(index: CallIndex, symbol: string): string {
  let current = symbol;
  const seen = new Set([symbol]);
  for (;;) {
    if (index.declarationOf.has(current)) return current;
    const targets = index.aliasOf.get(current) ?? [];
    if (targets.length !== 1) return current;
    const next = targets[0];
    if (next === undefined || seen.has(next)) return current;
    seen.add(next);
    current = next;
  }
}

/** What a tool's `target` names, as tools print it. */
export interface Target {
  /** The declaration's id, or null when the target is a SYMBOL no declaration defines. */
  readonly id: string | null;
  readonly name: string | null;
  readonly kind: string | null;
  readonly fqn: string | null;
  readonly file: string | null;
}

export interface ResolvedTarget {
  readonly target: Target;
  /** The declaration the target names, or null. */
  readonly declaration: Declaration | null;
  /** The SYMBOL node the target names, or null. */
  readonly symbol: string | null;
}

/**
 * What `target` names in `index`, by the first rule that applies:
 * 1. a declaration whose id is `target`: that declaration, and its symbolOf entry (null if none);
 * 2. a SYMBOL whose fqn is `target` (symbolByFqn): the SYMBOL it stands for (followAliases), and
 *    the declaration that SYMBOL's declarationOf entry names (null if none), so a re-export's fqn
 *    names what it re-exports;
 * 3. else null: the graph holds nothing the target names.
 * `target` is the declaration's `{ id, name, kind, fqn, file }` when there is a declaration, else
 * `{ id: null, name: null, kind: null, fqn: <target>, file: null }`. Exact matches only: an id or fqn
 * is never matched by case, prefix or name.
 */
// REAL
export function resolveTarget(index: CallIndex, target: string): ResolvedTarget | null {
  const byId = index.declarations.get(target);
  if (byId !== undefined) {
    return {
      target: targetOf(byId),
      declaration: byId,
      symbol: index.symbolOf.get(byId.id) ?? null,
    };
  }
  const named = index.symbolByFqn.get(target);
  if (named === undefined) return null;
  const symbol = followAliases(index, named);
  const declarationId = index.declarationOf.get(symbol);
  const declaration =
    declarationId === undefined ? null : (index.declarations.get(declarationId) ?? null);
  return {
    target:
      declaration === null
        ? { id: null, name: null, kind: null, fqn: target, file: null }
        : targetOf(declaration),
    declaration,
    symbol,
  };
}
