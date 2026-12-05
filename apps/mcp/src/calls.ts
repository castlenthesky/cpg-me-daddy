// The per-payload call index (U10.1 part 1c, C-MCP I-22, I-23): every CALL site with its enclosing
// body (IN_SCOPE) and the answers the resolver wrote for it, and the SYMBOL links a call's target is
// read through (DEFINES, ALIAS_OF). Like indexOf, it is built once per payload object. Every value is
// the payload's own: nothing is derived from an id, and a call's callee is never inferred from its name.

import type { GraphPayload } from '@cpg/model';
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
   * Each SYMBOL's ALIAS_OF targets: the targets of the ALIAS_OF edges whose source is the SYMBOL and
   * whose target is a SYMBOL node other than it, in payload order. (An alias, such as a re-export,
   * points at the symbol it re-exports.)
   */
  readonly aliasOf: ReadonlyMap<string, readonly string[]>;
}

/**
 * The call index of `payload`: the same object for the same payload object, built on its first
 * call; a different payload object gets its own.
 */
// SEAT
export function callIndexOf(_payload: GraphPayload): CallIndex {
  throw new Error('SEAT: callIndexOf');
}

/**
 * The SYMBOL `symbol` stands for, read through ALIAS_OF: `symbol` itself when a declaration defines
 * it (declarationOf) or it has no ALIAS_OF target or more than one (an alias with several targets is
 * ambiguous and stands for none of them); else what its one ALIAS_OF target stands for. Each symbol is
 * visited once: when the one target was already visited (a cycle), the walk stops at the symbol
 * before it. A symbol not in the index stands for itself.
 */
// SEAT
export function followAliases(_index: CallIndex, _symbol: string): string {
  throw new Error('SEAT: followAliases');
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
// SEAT
export function resolveTarget(_index: CallIndex, _target: string): ResolvedTarget | null {
  throw new Error('SEAT: resolveTarget');
}
