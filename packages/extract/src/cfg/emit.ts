// The statement tier's writer (CPG layers phase 2, BMO-159; ND-14, controller decisions 220 and 231):
// one walked METHOD's CFG (build.ts) as nodes and edges, written by Pass B right after it walks the
// METHOD's body, so every CALL and IMPORT of that body already has its id.

import type { SourceRange, WorkspacePath } from '@cpg/model';
import type { ElementBuilder } from '../builder';
import type { SyntaxNode } from '../contract';
import type { StatementHook } from './types';

/** The key Pass B files a CALL's or an IMPORT's id under: its node's type and its start and end. */
export function nodeKey(node: SyntaxNode): string {
  return `${node.type}@${String(node.startIndex)}-${String(node.endIndex)}`;
}

/** What Pass B knows about one walked METHOD when it has walked its body. */
export interface MethodTier {
  readonly path: WorkspacePath;
  readonly revision_id: string;
  /** The METHOD's id, its id scope (`main`, `Box.grow`), its range, and its repeat ordinal (`K.m:1`). */
  readonly method: {
    readonly id: string;
    readonly scope: readonly [string, ...string[]];
    readonly range: SourceRange;
    readonly ordinal?: number;
  };
  /** The METHOD's body (`MethodInfo.body`). */
  readonly body: SyntaxNode;
  /** Pass B's CALL and IMPORT ids of the file so far, by `nodeKey` of the node it classified. */
  readonly ids: ReadonlyMap<string, string>;
  /**
   * Pass B's per-scope ordinal counts, by the ordinal-free id (`makeNodeId` without `ordinal`): this
   * writer counts each label in it too, so a repeated METHOD continues its scope's count.
   */
  readonly ordinals: Map<string, number>;
}

/**
 * SEAT (L2c): writes one walked METHOD's statement tier into `builder` from
 * `buildMethodCfg(tier.body, hook)`; writes nothing when that is `undefined` (a damaged body or a
 * statement the hook cannot read: no tier rather than a guessed one, decision 220).
 *
 * Nothing is written either (the METHOD gets no tier) when a node of the CFG has no id to stand on:
 * an IMPORT whose header node, or a STATEMENT, CONTROL_STRUCTURE or RETURN with a header call, whose
 * `nodeKey` is not in `tier.ids`. An edge is never guessed. All or nothing: when nothing is written,
 * `tier.ordinals` is left as it was.
 *
 * Ids (L1 design note §3; every one through `makeNodeId`, form `scoped`, path `tier.path`, scope
 * `tier.method.scope`):
 * - METHOD is `tier.method.id`; an IMPORT is Pass B's id for its header node (no new node);
 * - METHOD_RETURN: kind `METHOD_RETURN` with `tier.method.ordinal` when present (the METHOD's own
 *   parts: `METHOD_RETURN:K.m:1` for `METHOD:K.m:1`), never parsed from an id;
 * - STATEMENT, CONTROL_STRUCTURE and RETURN: kind its label and ordinal k, k the count of that
 *   label's nodes already counted in `tier.ordinals` under the label's ordinal-free id, taken in the
 *   CFG's node order (source order of the headers), each node adding one.
 *
 * Elements, in the CFG's node order, METHOD skipped:
 * - each node but an IMPORT: a NodeElement, `file` the path, the revision_id, tier `cfg`, no
 *   nameRange, range its header node's (METHOD_RETURN: `tier.method.range`), properties
 *   `{ statement_type }` for a STATEMENT, `{ control_structure_type }` for a CONTROL_STRUCTURE, `{}`
 *   for RETURN and METHOD_RETURN;
 * - then, for every node, an IMPORT included: a CONTAINS edge from the METHOD to it; then one
 *   HAS_CALL from it to the CALL of each of its header's calls, in order (an IMPORT has none).
 * Then one CFG edge per edge of the CFG, in its order, properties `{ kind }`. Every other edge has
 * properties `{}`, and every endpoint is `by: 'id'` with the node's label.
 */
export function emitMethodTier(
  tier: MethodTier,
  hook: StatementHook,
  builder: ElementBuilder,
): void {
  void tier;
  void hook;
  void builder;
  throw new Error('SEAT: emitMethodTier (L2c)');
}
