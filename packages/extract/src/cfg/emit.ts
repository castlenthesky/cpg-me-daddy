// The statement tier's writer (CPG layers phase 2, BMO-159; ND-14, controller decisions 220 and 231):
// one walked METHOD's CFG (build.ts), CDG (cdg.ts) and REACHING_DEF (dataflow.ts, L4b.2) as nodes and edges, written by Pass B right
// after it walks the METHOD's body, so every CALL and IMPORT of that body already has its id.

import { formatRange, makeNodeId, type SourceRange, type WorkspacePath } from '@cpg/model';
import type { ElementBuilder } from '../builder';
import type { EndpointRef, PropertyValue, SyntaxNode } from '../contract';
import { buildMethodCfg, expandFinally } from './build';
import { controlDependences } from './cdg';
import { complexityOf } from './complexity';
import { reachingDefinitions } from './dataflow';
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
  /** The METHOD's definition node, as Pass B holds it (what `hook.flow.locals` reads). Absent: no REACHING_DEF is written. */
  readonly definition?: SyntaxNode;
  /** The METHOD's body (`MethodInfo.body`). */
  readonly body: SyntaxNode;
  /** Its parameter list, where its own code holds the defaults (`MethodCode.parameters`). */
  readonly parameters?: SyntaxNode;
  /** The bodies of the file's nested METHODs, by `bodyKey` (`MethodCode.methodBodies`). */
  readonly methodBodies: ReadonlySet<string>;
  /** The METHOD's PARAMs from Pass A, in order: the name and the PARAM's id. Absent: none. */
  readonly params?: readonly { readonly name: string; readonly id: string }[];
  /** Pass B's CALL and IMPORT ids of the file so far, by `nodeKey` of the node it classified. */
  readonly ids: ReadonlyMap<string, string>;
  /**
   * Pass B's per-scope ordinal counts, by the ordinal-free id (`makeNodeId` without `ordinal`): this
   * writer counts each label in it too, so a repeated METHOD continues its scope's count.
   */
  readonly ordinals: Map<string, number>;
}

/**
 * REAL (L2c, L4b.2): writes one walked METHOD's statement tier into `builder` from
 * `buildMethodCfg(tier.body, hook)`; writes nothing when that is `undefined` (a damaged body or a
 * statement the hook cannot read: no tier rather than a guessed one, decision 220). Returns `true`
 * when it wrote the tier, `false` at every early return (nothing written).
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
 *   for RETURN and METHOD_RETURN; U11.5 (decision 314) adds, only when present: `for_kind` (a FOR's
 *   `forKind`) and `label` (a BREAK's or CONTINUE's `jumpLabel`) on a CONTROL_STRUCTURE, and on a
 *   STATEMENT, CONTROL_STRUCTURE or RETURN `closures`, the `formatRange` string of each node of
 *   `header.closures`, in order, when that list is not empty (Python's nodes carry none of the three);
 * - then, for every node, an IMPORT included: a CONTAINS edge from the METHOD to it; then one
 *   HAS_CALL from it to the CALL of each of its header's calls, in order (an IMPORT has none).
 * Then one CFG edge per edge of the CFG, in its order, properties `{ kind }`; then one CDG edge per
 * pair of `controlDependences` over the CFG with each finally copied per way in (`expandFinally`),
 * in its order (L3). When that expansion is undefined, nothing is written. Every other edge has
 * properties `{}`, and every endpoint is `by: 'id'` with the node's label.
 *
 * Then, when `hook.flow` is present, one REACHING_DEF edge per item of `reachingDefinitions` (over
 * `tier.definition`, `tier.body`, `hook`, the same CFG, and `tier.params`' names in order), in its
 * order, properties `{ variable }`. From: a parameter name gives that PARAM's id (label PARAM); a node
 * index gives that node's ref. To: a node index gives that node's ref; a call or deferred call gives
 * the CALL id `tier.ids.get(nodeKey(call))` (label CALL). An edge with an endpoint that has no id is
 * skipped, never guessed. When `reachingDefinitions` is `undefined`, no REACHING_DEF is written and
 * the rest of the tier stays.
 */
export function emitMethodTier(
  tier: MethodTier,
  hook: StatementHook,
  builder: ElementBuilder,
): boolean {
  const cfg = buildMethodCfg(tier.body, hook);
  if (cfg === undefined) return false;
  const expanded = expandFinally(tier.body, hook, cfg);
  if (expanded === undefined) return false;
  const { path, revision_id, method, ids, ordinals } = tier;

  // Pass B's ids, every one, before anything is counted or written: a missing one leaves no trace.
  const imports = new Map<CfgNode, string>();
  const calls = new Map<CfgNode, readonly string[]>();
  for (const node of cfg.nodes) {
    if (node.label === 'IMPORT') {
      const id = ids.get(nodeKey(node.header.node));
      if (id === undefined) return false;
      imports.set(node, id);
    } else if ('header' in node) {
      const found = node.header.calls.flatMap((call) => ids.get(nodeKey(call)) ?? []);
      if (found.length !== node.header.calls.length) return false;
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
        properties: propertiesOf(node),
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
  const { definition, params = [] } = tier;
  if (hook.flow !== undefined && definition !== undefined) {
    const found = reachingDefinitions({
      definition,
      body: tier.body,
      statements: hook,
      flow: hook.flow,
      cfg,
      params: params.map((param) => param.name),
    });
    // The first of a name, as the analysis reads them.
    const paramIds = new Map(params.map(({ name, id }) => [name, id] as const).toReversed());
    for (const item of found ?? []) {
      let from: EndpointRef | undefined;
      if (item.from.kind === 'node') {
        from = placed[item.from.index]?.ref;
      } else {
        const id = paramIds.get(item.from.name);
        from = id === undefined ? undefined : { by: 'id', label: 'PARAM', key: id };
      }
      let to: EndpointRef | undefined;
      if (item.to.kind === 'node') {
        to = placed[item.to.index]?.ref;
      } else {
        const call = ids.get(nodeKey(item.to.call));
        to = call === undefined ? undefined : { by: 'id', label: 'CALL', key: call };
      }
      if (from !== undefined && to !== undefined) {
        builder.addEdge({
          type: 'REACHING_DEF',
          from,
          to,
          properties: { variable: item.variable },
        });
      }
    }
  }
  const { cyclomatic, cognitive, nesting } = complexityOf(cfg, tier);
  builder.setNodeProperty(method.id, 'cyclomatic_complexity', cyclomatic);
  builder.setNodeProperty(method.id, 'cognitive_complexity', cognitive);
  builder.setNodeProperty(method.id, 'max_nesting_depth', nesting);
  return true;
}

/** A node's properties; U11.5's `for_kind`, `label` and `closures` only when it has them. */
function propertiesOf(
  node: Exclude<CfgNode, { label: 'METHOD' | 'IMPORT' }>,
): Record<string, PropertyValue> {
  const closures = 'header' in node ? (node.header.closures ?? []) : [];
  return {
    ...(node.label === 'STATEMENT'
      ? { statement_type: node.type }
      : node.label === 'CONTROL_STRUCTURE'
        ? {
            control_structure_type: node.type,
            ...(node.forKind === undefined ? {} : { for_kind: node.forKind }),
            ...(node.jumpLabel === undefined ? {} : { label: node.jumpLabel }),
          }
        : {}),
    ...(closures.length === 0 ? {} : { closures: closures.map((c) => formatRange(rangeOf(c))) }),
  };
}
