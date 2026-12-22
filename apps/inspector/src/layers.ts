// REAL: the named layers of the graph and what each one draws. A layer is a view of the payload the page
// already holds: a set of edge types, and the nodes those edges touch.

import type { GraphEdge } from '@cpg/model';
import type { LegendRow } from './legend';

/** The edges of `type`; with `from` or `to`, only those whose source or target is of that node type. */
interface EdgeRule {
  readonly type: string;
  readonly from?: string;
  readonly to?: string;
}

export interface Layer {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** The edges that are the layer. */
  readonly edgeTypes: readonly EdgeRule[];
  /** Edges drawn only onto a node the layer already has. */
  readonly joins: readonly EdgeRule[];
}

/** In the order the page lists them. */
export const LAYERS: readonly Layer[] = [
  {
    key: 'control-flow',
    label: 'Control flow',
    color: '#FFD700',
    edgeTypes: [{ type: 'CFG' }],
    joins: [],
  },
  {
    // A program dependence graph is control dependence plus data dependence.
    key: 'program-dependence',
    label: 'Program dependence',
    color: '#DA70D6',
    edgeTypes: [{ type: 'CDG' }, { type: 'REACHING_DEF' }],
    joins: [],
  },
  {
    // DECLARES says where an import statement is, and is all an import of nothing indexed has (`import os`);
    // the join says whose symbol it reaches.
    key: 'imports',
    label: 'Imports',
    color: '#C586C0',
    edgeTypes: [
      { type: 'IMPORTS' },
      { type: 'LOADS' },
      { type: 'IMPORTS_PACKAGE' },
      { type: 'DECLARES', to: 'IMPORT' },
    ],
    joins: [{ type: 'DEFINES', from: 'MODULE' }],
  },
];

/** What the layers that are on draw. */
export interface LayerView {
  readonly nodeIds: ReadonlySet<string>;
  /** The layers' own edges and their joins. */
  readonly edges: ReadonlySet<GraphEdge>;
  /** The layers' own edges: the ones drawn with an arrow. */
  readonly arrows: ReadonlySet<GraphEdge>;
}

type TypeOf = (id: string) => string | undefined;

function matches(rules: readonly EdgeRule[], edge: GraphEdge, typeOf: TypeOf): boolean {
  return rules.some(
    ({ type, from, to }) =>
      type === edge.type &&
      (from === undefined || from === typeOf(edge.source)) &&
      (to === undefined || to === typeOf(edge.target)),
  );
}

function viewOf(layer: Layer, edges: readonly GraphEdge[], typeOf: TypeOf): LayerView {
  const arrows = new Set<GraphEdge>();
  const own = new Set<string>();
  for (const edge of edges) {
    if (!matches(layer.edgeTypes, edge, typeOf)) continue;
    arrows.add(edge);
    own.add(edge.source);
    own.add(edge.target);
  }
  const nodeIds = new Set(own);
  const all = new Set(arrows);
  for (const edge of edges) {
    if (!own.has(edge.target) || !matches(layer.joins, edge, typeOf)) continue;
    all.add(edge);
    nodeIds.add(edge.source);
  }
  return { nodeIds, edges: all, arrows };
}

/**
 * The union of the layers whose keys are in `active`, over `edges` (the edges drawn, both ends live).
 * undefined when none is on: the whole graph is shown.
 */
export function layerView(
  active: ReadonlySet<string>,
  edges: readonly GraphEdge[],
  typeOf: TypeOf,
): LayerView | undefined {
  const views = LAYERS.filter(({ key }) => active.has(key)).map((layer) =>
    viewOf(layer, edges, typeOf),
  );
  if (views.length === 0) return undefined;
  return {
    nodeIds: new Set(views.flatMap(({ nodeIds }) => [...nodeIds])),
    edges: new Set(views.flatMap((view) => [...view.edges])),
    arrows: new Set(views.flatMap(({ arrows }) => [...arrows])),
  };
}

/** The key of the button that shows everything again; no layer has it. */
export const FULL_GRAPH_KEY = 'full-graph';

/** The button that turns every layer off and shows every hidden type; `pressed` when nothing is filtered. */
export function fullGraphRow(pressed: boolean): LegendRow {
  return {
    key: FULL_GRAPH_KEY,
    text: 'Full graph',
    title: pressed
      ? 'The whole graph is shown'
      : 'Show the whole graph: no layers, no hidden types',
    color: 'currentColor',
    pressed,
  };
}

/**
 * A row per layer the graph has edges of, with the count of nodes it draws; `pressed` is on. A layer that is
 * on keeps its row when its last edge goes, so it can be turned off.
 */
export function layerRows(
  active: ReadonlySet<string>,
  edges: readonly GraphEdge[],
  typeOf: TypeOf,
): LegendRow[] {
  const rows: LegendRow[] = [];
  for (const layer of LAYERS) {
    const { nodeIds } = viewOf(layer, edges, typeOf);
    const pressed = active.has(layer.key);
    if (nodeIds.size === 0 && !pressed) continue;
    const name = layer.label.toLowerCase();
    rows.push({
      key: layer.key,
      text: `${layer.label} (${nodeIds.size})`,
      title: pressed
        ? `Stop isolating ${name}`
        : `Show only ${name}, with any other layer that is on`,
      color: layer.color,
      pressed,
    });
  }
  return rows;
}
