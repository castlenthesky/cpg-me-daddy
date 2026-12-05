// The statement tier's writer (CPG layers phase 2, BMO-159; ND-14, controller decisions 220 and 231):
// one walked METHOD's CFG (build.ts) and CDG (cdg.ts) as nodes and edges, written by Pass B right
// after it walks the METHOD's body, so every CALL and IMPORT of that body already has its id.

import { makeNodeId, type SourceRange, type WorkspacePath } from '@cpg/model';
import type { ElementBuilder } from '../builder';
import type { EndpointRef, SyntaxNode } from '../contract';
import { buildMethodCfg, expandFinally } from './build';
import { controlDependences } from './cdg';
import type { CfgNode, StatementHook } from './types';

const rangeOf = (node: SyntaxNode): SourceRange => ({
  startRow: node.startPosition.row,
  startColumn: node.startPosition.column,
  endRow: node.endPosition.row,
  endColumn: node.endPosition.column,
});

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
 * REAL (L2c): writes one walked METHOD's statement tier into `builder` from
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
 * Then one CFG edge per edge of the CFG, in its order, properties `{ kind }`; then one CDG edge per
 * pair of `controlDependences` over the CFG with each finally copied per way in (`expandFinally`),
 * in its order (L3). When that expansion is undefined, nothing is written. Every other edge has
 * properties `{}`, and every endpoint is `by: 'id'` with the node's label.
 */
export function emitMethodTier(
  tier: MethodTier,
  hook: StatementHook,
  builder: ElementBuilder,
): void {
  const cfg = buildMethodCfg(tier.body, hook);
  if (cfg === undefined) return;
  const expanded = expandFinally(tier.body, hook, cfg);
  if (expanded === undefined) return;
  const { path, revision_id, method, ids, ordinals } = tier;

  // Pass B's ids, every one, before anything is counted or written: a missing one leaves no trace.
  const imports = new Map<CfgNode, string>();
  const calls = new Map<CfgNode, readonly string[]>();
  for (const node of cfg.nodes) {
    if (node.label === 'IMPORT') {
      const id = ids.get(nodeKey(node.header.node));
      if (id === undefined) return;
      imports.set(node, id);
    } else if ('header' in node) {
      const found = node.header.calls.flatMap((call) => ids.get(nodeKey(call)) ?? []);
      if (found.length !== node.header.calls.length) return;
      calls.set(node, found);
    }
  }

  const scoped = (kind: string, ordinal?: number): string =>
    ordinal === undefined
      ? makeNodeId({ form: 'scoped', path, kind, scope: method.scope })
      : makeNodeId({ form: 'scoped', path, kind, scope: method.scope, ordinal });
  /** A STATEMENT, CONTROL_STRUCTURE or RETURN takes the next ordinal of its label in the scope. */
  const idOf = (node: CfgNode): string => {
    if (node.label === 'METHOD') return method.id;
    if (node.label === 'METHOD_RETURN') return scoped('METHOD_RETURN', method.ordinal);
    const given = imports.get(node);
    if (given !== undefined) return given;
    const base = scoped(node.label);
    const k = ordinals.get(base) ?? 0;
    ordinals.set(base, k + 1);
    return scoped(node.label, k);
  };
  const placed = cfg.nodes.map((node) => {
    const ref: EndpointRef = { by: 'id', label: node.label, key: idOf(node) };
    return { node, ref };
  });
  const owner: EndpointRef = { by: 'id', label: 'METHOD', key: method.id };

  for (const { node, ref } of placed) {
    if (node.label === 'METHOD') continue;
    if (node.label !== 'IMPORT') {
      builder.addNode({
        label: node.label,
        id: ref.key,
        file: path,
        revision_id,
        tier: 'cfg',
        range: 'header' in node ? rangeOf(node.header.node) : method.range,
        properties:
          node.label === 'STATEMENT'
            ? { statement_type: node.type }
            : node.label === 'CONTROL_STRUCTURE'
              ? { control_structure_type: node.type }
              : {},
      });
    }
    builder.addEdge({ type: 'CONTAINS', from: owner, to: ref, properties: {} });
    for (const call of calls.get(node) ?? []) {
      const to: EndpointRef = { by: 'id', label: 'CALL', key: call };
      builder.addEdge({ type: 'HAS_CALL', from: ref, to, properties: {} });
    }
  }
  for (const edge of cfg.edges) {
    const from = placed[edge.from]?.ref;
    const to = placed[edge.to]?.ref;
    if (from !== undefined && to !== undefined) {
      builder.addEdge({ type: 'CFG', from, to, properties: { kind: edge.kind } });
    }
  }
  for (const item of controlDependences(expanded)) {
    const from = placed[item.from]?.ref;
    const to = placed[item.to]?.ref;
    if (from !== undefined && to !== undefined) {
      builder.addEdge({ type: 'CDG', from, to, properties: {} });
    }
  }
}
