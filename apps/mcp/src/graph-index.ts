// The per-payload index of the graph (U10.1 part 1b.1, C-MCP I-17; sprint 90's stop-list item 4). It
// is built once per payload object: a memory store's read() gives one payload per generation, so the
// tools of one generation share one index; a falkor read is fresh per call, and so is its index.
// Every value comes from the payload as it is: nothing is derived from an id or a name.

import type { GraphPayload } from '@cpg/model';

/** One declaration: a row of find_symbol before its match. Keys are as tools print them. */
export interface Declaration {
  readonly id: string;
  /** data.name. */
  readonly name: string;
  /** TYPE_DECL and METHOD: data.kind when a string, else null. MODULE: 'module'. MEMBER: 'member'. */
  readonly kind: string | null;
  /** data.fqn of the SYMBOL the node's first DEFINES edge to a SYMBOL with a string fqn reaches; else null. */
  readonly fqn: string | null;
  /** data.file: the workspace path of the file that declares it. */
  readonly file: string;
  /** data.range when a string, else null. */
  readonly range: string | null;
  /** data.name_range when a string, else null. */
  readonly name_range: string | null;
  /** data.signature when a string, else null. */
  readonly signature: string | null;
  /** data.exported when a boolean, else null. */
  readonly exported: boolean | null;
  /** data.status when a string, else null. */
  readonly status: string | null;
  /** data.version of the FILE whose data.path is `file`, when a number; else null. */
  readonly file_version: number | null;
  /**
   * 04-schema's reconciliation rule plus the node's status: true when `status` is a string other
   * than `ready`, or when no FILE has data.path `file`, or when the node's data.revision_id and that
   * FILE's data.revision_id are not both strings and equal.
   */
  readonly stale: boolean;
}

export interface GraphIndex {
  /**
   * Every MODULE, TYPE_DECL, METHOD and MEMBER node whose data.name and data.file are strings, in
   * payload order. No other node type is a declaration.
   */
  readonly declarations: readonly Declaration[];
}

/**
 * The index of `payload`: the same object for the same payload object, built on its first call; a
 * different payload object gets its own.
 */
// SEAT
export function indexOf(_payload: GraphPayload): GraphIndex {
  throw new Error('SEAT: indexOf');
}
