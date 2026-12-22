// REAL (U2b.1 part 2a, BMO-35): ported from 21754b4:packages/graph-visualizer/src/visualizer.ts (ADAPT).

import type { Graph } from '@cosmos.gl/graph' with { 'resolution-mode': 'import' };
import {
  removedIdsOf,
  type CommunityMap,
  type GraphDelta,
  type GraphNode,
  type GraphPayload,
} from '@cpg/model';
import { BufferStore, deltaParents, isFiniteNumber } from './buffer-store';
import { CAMERA_FOLLOW_THROTTLE_MS, CameraFollow } from './camera';
import { CommunityState, type CommunityLabel, type CommunityScene } from './community-scene';
import { EdgeStore, visibleLinks, type LinkBuffers } from './edge-store';
import { FULL_GRAPH_KEY, fullGraphRow, layerRows, layerView, type LayerView } from './layers';
import { createMulberry32, DEFAULT_PARENT_TABLE, layoutPayload, type ParentTable } from './layout';
import { nodeLegendRows, relationshipLegendRows, type LegendRow } from './legend';
import { REGISTRY_NODE_COLORS, type NodeColors } from './node-types';
import { relationshipKey } from './relationship-types';
import type { DrawnGraph } from './render-report';
import { COMMUNITY_VIEW_CONFIG, GRAPH_VIEW_CONFIG } from './surface-config';
import { linkTooltipText, nodeTooltipText, TOOLTIP_GAP_PX } from './tooltip';

/** The slice of cosmos.gl's Graph the visualizer calls; part 2b passes a real Graph. */
export type GraphSurface = Pick<
  Graph,
  | 'setPointPositions'
  | 'setPointColors'
  | 'setPointSizes'
  | 'setLinks'
  | 'setLinkWidths'
  | 'setLinkArrows'
  | 'setLinkColors'
  | 'setLinkStrength'
  | 'setPointClusters'
  | 'setClusterPositions'
  | 'getClusterPositions'
  | 'setConfigPartial'
  | 'setPinnedPoints'
  | 'render'
  | 'start'
  | 'unpause'
  | 'fitView'
  | 'fitViewByPointPositions'
  | 'getPointPositions'
  | 'spaceToScreenPosition'
  | 'spaceToScreenRadius'
  | 'getPointRadiusByIndex'
  | 'destroy'
>;

/** The cosmos.gl config callbacks the visualizer handles; part 2b spreads them into the config. */
export interface SurfaceEvents {
  readonly onSimulationTick: () => void;
  readonly onSimulationEnd: () => void;
  readonly onZoomStart: (event: unknown, userDriven: boolean) => void;
  readonly onZoom: () => void;
  readonly onPointMouseOver: (index: number, pointPosition: [number, number]) => void;
  readonly onPointMouseOut: () => void;
  readonly onPointClick: (index: number) => void;
  readonly onLinkMouseOver: (linkIndex: number) => void;
  readonly onLinkMouseOut: () => void;
  /** A position transition ended; `interrupted` when another replaced it (sprint 26, decision 85). */
  readonly onTransitionEnd: (interrupted: boolean) => void;
}

/** Where the layers and the two legends go (part 2b writes the buttons); `onToggle` gets a row's key. */
export interface LegendView {
  showLayers(rows: readonly LegendRow[], onToggle: (key: string) => void): void;
  /** The communities view's choices; no rows when it is off. */
  showCommunityOptions(rows: readonly LegendRow[], onPress: (key: string) => void): void;
  showNodeTypes(rows: readonly LegendRow[], onToggle: (key: string) => void): void;
  showRelationshipTypes(rows: readonly LegendRow[], onToggle: (key: string) => void): void;
}

/** The one tooltip both hovers write into; `left`/`top` are screen pixels. */
export interface TooltipView {
  show(text: string, left: number, top: number): void;
  hide(): void;
}

/** The communities' names on the canvas. */
export interface LabelView {
  show(labels: readonly CommunityLabel[], onPress: (key: string) => void): void;
  /** Screen pixels for each label last shown, in order; undefined hides it. */
  move(places: readonly (readonly [number, number] | undefined)[]): void;
}

export interface GraphViews {
  readonly labels: LabelView;
  readonly legend: LegendView;
  readonly tooltip: TooltipView;
}

export interface GraphVisualizerOptions {
  /** Seeds the layout and the jitter of delta-added nodes (re-seeded on every render). */
  readonly seed: number;
  /** Places the layout's points and a delta's new ones; default `DEFAULT_PARENT_TABLE` (BMO-100). */
  readonly parentTable?: ParentTable;
  /** A click on a live, shown node; never the synthetic root, a tombstone or a hidden type. */
  readonly onNodeClick?: (node: GraphNode) => void;
  /** The camera throttle's clock; default performance.now. */
  readonly now?: () => number;
}

const EMPTY_LINKS: LinkBuffers = {
  links: new Float32Array(0),
  linkWidths: new Float32Array(0),
  linkEdges: [],
};

/** How much wider a link is drawn while a layer is on. */
const LAYER_LINK_SCALE = 2;

/** The labels follow the simulation this often: each time reads positions back from the GPU. */
const LABEL_THROTTLE_MS = 60;

function toggleSet(set: Set<string>, key: string): void {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

/**
 * Renders payloads and deltas onto a surface. If `makeSurface` throws, construction still
 * completes (the page must still announce ready) and every later call logs and returns. Hidden
 * node and relationship types persist across renders, and so do the layers that are on: with any on, only
 * their nodes and edges are shown and the legends list only those (layers.ts); hidden types stay hidden.
 * The full graph button clears all three.
 * The communities view (community-scene.ts) is a picture of its own: layers and hidden types wait for its end.
 */
export class GraphVisualizer {
  private readonly surface: GraphSurface | undefined;
  private readonly views: GraphViews;
  private readonly seed: number;
  private readonly parentTable: ParentTable;
  private readonly onNodeClick: ((node: GraphNode) => void) | undefined;
  private readonly camera: CameraFollow;
  private readonly points = new BufferStore();
  private readonly edges = new EdgeStore();
  private readonly hiddenTypes = new Set<string>();
  private readonly hiddenEdgeTypes = new Set<string>();
  private readonly activeLayers = new Set<string>();
  /** What the layers that are on draw of `allLinks`; undefined when none is on. */
  private layers: LayerView | undefined;
  private readonly communities = new CommunityState();
  /** What the communities view draws; undefined when it is off. */
  private scene: CommunityScene | undefined;
  private labelledAt = 0;
  private readonly now: () => number;
  private nodeColors: NodeColors = REGISTRY_NODE_COLORS;
  private random: () => number;
  private allLinks: LinkBuffers = EMPTY_LINKS;
  // What cosmos.gl was last handed: a link index from a hover means an offset into this, never allLinks.
  private shownLinks: LinkBuffers = EMPTY_LINKS;
  private settlePending = false;

  constructor(
    makeSurface: (events: SurfaceEvents) => GraphSurface,
    views: GraphViews,
    options: GraphVisualizerOptions,
  ) {
    this.views = views;
    this.seed = options.seed;
    this.parentTable = options.parentTable ?? DEFAULT_PARENT_TABLE;
    this.onNodeClick = options.onNodeClick;
    this.now = options.now ?? (() => performance.now());
    this.camera = new CameraFollow(this.now);
    this.random = createMulberry32(this.seed);

    const events: SurfaceEvents = {
      onSimulationTick: () => {
        if (this.camera.tick()) this.surface?.fitView(CAMERA_FOLLOW_THROTTLE_MS);
        if (this.now() - this.labelledAt >= LABEL_THROTTLE_MS) this.placeLabels();
      },
      onSimulationEnd: () => {
        if (this.camera.following) this.surface?.fitView();
        this.placeLabels();
      },
      onZoomStart: (_event, userDriven) => this.camera.zoomStarted(userDriven),
      onZoom: () => this.placeLabels(),
      onPointMouseOver: (index, pos) => this.showPointTooltip(index, pos),
      onPointMouseOut: () => this.views.tooltip.hide(),
      onPointClick: (index) => this.handlePointClick(index),
      onLinkMouseOver: (linkIndex) => this.showLinkTooltip(linkIndex),
      onLinkMouseOut: () => this.views.tooltip.hide(),
      onTransitionEnd: (interrupted) => this.handleTransitionEnd(interrupted),
    };

    try {
      this.surface = makeSurface(events);
    } catch (error) {
      console.error('@cpg/inspector: failed to construct GraphSurface', error);
    }
  }

  render(payload: GraphPayload): void {
    const surface = this.surface;
    if (!surface) {
      console.error('@cpg/inspector: got a payload but surface failed to initialize');
      return;
    }
    try {
      const layout = layoutPayload(payload, { seed: this.seed, parentTable: this.parentTable });
      this.random = createMulberry32(this.seed);
      this.points.load(layout, payload);
      this.points.recolour(this.nodeColors);
      this.edges.replace(payload.edges);
      this.views.tooltip.hide();
      this.settlePending = false;
      this.pushBuffers(surface);
      surface.setPinnedPoints([0]);
      surface.render();
      surface.fitViewByPointPositions(Array.from(layout.positions), 0);
      this.camera.reset();
      surface.start(1);
      this.refreshLegends(surface);
    } catch (error) {
      console.error('@cpg/inspector: failed to render graph', error);
    }
  }

  /**
   * Draws a delta where the picture already is (controller decision 85). No early return on node-empty
   * deltas, so edge-only deltas are delivered (fixes archive :290). Live positions are synced first, so
   * a surviving point stays where the simulation left it; a new point starts next to its parent
   * (deltaParents); a removed point's position becomes NaN, which cosmos.gl fades out in place on the
   * next render. Then the buffers are pushed, point 0 re-pinned and `render()` called, starting that
   * transition. Neither `unpause()` nor `start()` is called here: either ends the transition at once,
   * cutting the fade. The simulation restarts at alpha 0.1 (never 1) when a transition a delta began
   * ends uninterrupted (`onTransitionEnd(false)`): once for any number of deltas, and never for one
   * after a full render or a legend toggle. The camera is not moved: no `fitViewByPointPositions`, no
   * follow reset; the throttled follow (`fitView(250)`) glides while the user has not zoomed.
   */
  applyDelta(delta: GraphDelta): void {
    const surface = this.surface;
    if (!surface) {
      console.error('@cpg/inspector: got a delta but surface failed to initialize');
      return;
    }
    try {
      // Sync live simulation positions first so existing points never snap back to their seeds.
      this.points.syncLive(surface.getPointPositions());
      const parents = deltaParents(delta.addedEdges, this.parentTable);
      this.points.applyDelta(delta, parents, this.random);
      this.edges.apply(removedIdsOf(delta), delta.addedEdges);
      this.pushBuffers(surface);
      surface.setPinnedPoints([0]);
      surface.render();
      this.settlePending = true;
      this.refreshLegends(surface);
    } catch (error) {
      console.error('@cpg/inspector: failed to apply graph delta', error);
    }
  }

  /**
   * Draws the points and the node legend's swatches in `colors`, now and on every later render and
   * delta (controller decision 32). It only recolours: positions, links, hidden types, the camera and
   * the simulation are untouched, and before the first render it hands the surface nothing.
   */
  setNodeColors(colors: NodeColors): void {
    const surface = this.surface;
    if (!surface) return;
    this.nodeColors = colors;
    this.points.recolour(colors);
    // The communities view has its own colours.
    if (this.points.length === 0 || this.scene !== undefined) return;
    try {
      surface.setPointColors(this.points.colors);
      surface.render();
      this.refreshNodeLegend(surface);
    } catch (error) {
      console.error('@cpg/inspector: failed to recolour graph', error);
    }
  }

  /** Whether the page is light: the communities view picks its hues by it. */
  setLight(light: boolean): void {
    this.communities.setLight(light);
    if (this.surface !== undefined && this.scene !== undefined) this.redraw(this.surface, () => {});
  }

  /**
   * The communities to offer, undefined when there are none. With the view on it is redrawn in place: each
   * community keeps its colour, and the simulation only settles.
   */
  setCommunities(map: CommunityMap | undefined): void {
    const { surface } = this;
    if (surface === undefined) return;
    if (this.scene === undefined) {
      this.communities.setMap(map);
      if (this.points.length > 0) this.refreshLayerLegend(surface);
      return;
    }
    this.redraw(surface, () => this.communities.setMap(map));
    surface.unpause();
    surface.start(0.1);
  }

  fitView(): void {
    this.surface?.fitView();
  }

  /**
   * What is drawn now, for the render-report: a payload id is drawn when it has a live point (never
   * the synthetic root), and edgeCount is the edges drawn, legend toggles ignored (part 3a-i).
   */
  drawn(): DrawnGraph {
    return {
      isDrawn: (id) => this.points.liveIndex(id) !== undefined,
      edgeCount: this.allLinks.linkEdges.length,
    };
  }

  dispose(): void {
    this.surface?.destroy();
  }

  private pushBuffers(surface: GraphSurface): void {
    this.allLinks = this.edges.build((id) => this.points.liveIndex(id), this.points.sizes);
    this.pushView(surface);
  }

  /** Everything the surface draws, of `allLinks` and the choices made. */
  private pushView(surface: GraphSurface): void {
    this.layers = layerView(this.activeLayers, this.allLinks.linkEdges, this.typeOf);
    const wasOn = this.scene !== undefined;
    this.scene = this.communities.scene();
    if (this.scene !== undefined) {
      this.pushScene(surface, this.scene);
      return;
    }
    if (wasOn) {
      surface.setConfigPartial(GRAPH_VIEW_CONFIG);
      surface.setPointClusters([]);
      surface.setClusterPositions([]);
      surface.setLinkColors(new Float32Array(0));
      surface.setLinkStrength(new Float32Array(0));
    }
    surface.setPointColors(this.points.colors);
    surface.setPointSizes(this.points.sizes);
    this.pushLinks(surface);
    this.pushPositions(surface);
  }

  private pushScene(surface: GraphSurface, scene: CommunityScene): void {
    const colors = this.points.colors;
    const sizes = this.points.sizes;
    const clusters = Array.from<number | undefined>({ length: this.points.length });
    const shown = new Set<string>();
    for (const point of scene.points) {
      const index = this.points.liveIndex(point.id);
      if (index === undefined) continue;
      shown.add(point.id);
      colors.set(point.color, index * 4);
      sizes[index] = point.size;
      clusters[index] = point.cluster;
    }
    // A module the graph has lost since the communities were found takes its links with it.
    const links = scene.links.filter(
      ({ source, target }) => shown.has(source) && shown.has(target),
    );
    this.shownLinks = {
      links: new Float32Array(
        links.flatMap(({ source, target }) => [
          this.points.liveIndex(source) ?? 0,
          this.points.liveIndex(target) ?? 0,
        ]),
      ),
      linkWidths: new Float32Array(links.map(({ width }) => width)),
      linkEdges: links.map(({ source, target, note }) => ({ source, target, type: note })),
    };
    surface.setConfigPartial(COMMUNITY_VIEW_CONFIG);
    surface.setPointColors(colors);
    surface.setPointSizes(sizes);
    surface.setPointClusters(clusters);
    surface.setClusterPositions([...scene.clusterPositions]);
    surface.setLinks(this.shownLinks.links);
    surface.setLinkWidths(this.shownLinks.linkWidths);
    surface.setLinkArrows(links.map(() => false));
    surface.setLinkColors(new Float32Array(links.flatMap(({ color }) => [...color])));
    surface.setLinkStrength(new Float32Array(links.map(({ strength }) => strength)));
    surface.setPointPositions(this.points.masked(new Set(), shown));
  }

  private placeLabels(): void {
    const { surface, scene } = this;
    if (surface === undefined || scene === undefined) return;
    this.labelledAt = this.now();
    const centres = surface.getClusterPositions();
    this.views.labels.move(
      scene.labels.map(({ cluster }) => {
        const x = centres[cluster * 2];
        const y = centres[cluster * 2 + 1];
        return isFiniteNumber(x) && isFiniteNumber(y)
          ? surface.spaceToScreenPosition([x, y])
          : undefined;
      }),
    );
  }

  private pushPositions(surface: GraphSurface): void {
    surface.setPointPositions(this.points.masked(this.hiddenTypes, this.layers?.nodeIds));
  }

  private pushLinks(surface: GraphSurface): void {
    this.shownLinks = visibleLinks(this.allLinks, this.hiddenEdgeTypes, this.layers?.edges);
    surface.setLinks(this.shownLinks.links);
    // cosmos.gl fades a link as it gets longer, and an arrowhead is as big as its link is wide.
    const scale = this.layers === undefined ? 1 : LAYER_LINK_SCALE;
    surface.setLinkWidths(this.shownLinks.linkWidths.map((width) => width * scale));
    surface.setLinkArrows(
      this.shownLinks.linkEdges.map((edge) => this.layers?.arrows.has(edge) === true),
    );
  }

  private readonly typeOf = (id: string): string | undefined => this.points.node(id)?.type;

  private isShown(node: GraphNode): boolean {
    if (this.scene !== undefined) return this.scene.points.some(({ id }) => id === node.id);
    return !this.hiddenTypes.has(node.type) && this.layers?.nodeIds.has(node.id) !== false;
  }

  private refreshLegends(surface: GraphSurface): void {
    this.refreshLayerLegend(surface);
    const { scene } = this;
    this.views.legend.showCommunityOptions(scene?.optionRows ?? [], (key) =>
      this.refilter(surface, () => this.communities.option(key)),
    );
    this.views.labels.show(scene?.labels ?? [], (key) =>
      this.redraw(surface, () => this.communities.toggleFocus(key)),
    );
    this.placeLabels();
    if (scene === undefined) {
      this.refreshNodeLegend(surface);
      this.refreshRelationshipLegend(surface);
      return;
    }
    const toggle = (key: string): void =>
      this.redraw(surface, () => this.communities.toggleHidden(key));
    this.views.legend.showNodeTypes(scene.groupRows, toggle);
    this.views.legend.showRelationshipTypes(scene.linkRows, toggle);
  }

  private refreshLayerLegend(surface: GraphSurface): void {
    const communities = this.communities.row();
    this.views.legend.showLayers(
      [
        fullGraphRow(this.isUnfiltered()),
        ...layerRows(this.activeLayers, this.allLinks.linkEdges, this.typeOf),
        ...(communities === undefined ? [] : [communities]),
      ],
      (key) => {
        if (key === FULL_GRAPH_KEY) this.showFullGraph(surface);
        else if (key === communities?.key) this.toggleCommunities(surface);
        else this.toggleLayer(surface, key);
      },
    );
  }

  private refreshNodeLegend(surface: GraphSurface): void {
    this.views.legend.showNodeTypes(
      nodeLegendRows(
        this.points.liveTypes(this.layers?.nodeIds),
        this.hiddenTypes,
        this.nodeColors,
      ),
      (key) => this.toggleNodeType(surface, key),
    );
  }

  private refreshRelationshipLegend(surface: GraphSurface): void {
    this.views.legend.showRelationshipTypes(
      relationshipLegendRows(
        [...(this.layers?.edges ?? this.allLinks.linkEdges)].map((edge) =>
          relationshipKey(edge.type),
        ),
        this.hiddenEdgeTypes,
      ),
      (key) => this.toggleRelationshipType(surface, key),
    );
  }

  private toggleNodeType(surface: GraphSurface, key: string): void {
    // Snapshot live positions before the masked push turns the hidden ones NaN (the archive
    // snapshotted after toggling, so a just-hidden type came back at its seed).
    this.points.syncLive(surface.getPointPositions());
    toggleSet(this.hiddenTypes, key);
    this.settlePending = false;
    this.pushPositions(surface);
    surface.render();
    surface.unpause();
    surface.start(0.1);
    this.refreshLayerLegend(surface);
    this.refreshNodeLegend(surface);
  }

  private isUnfiltered(): boolean {
    return (
      !this.communities.on &&
      this.activeLayers.size === 0 &&
      this.hiddenTypes.size === 0 &&
      this.hiddenEdgeTypes.size === 0
    );
  }

  private toggleLayer(surface: GraphSurface, key: string): void {
    this.refilter(surface, () => {
      this.communities.setOn(false);
      toggleSet(this.activeLayers, key);
    });
  }

  private toggleCommunities(surface: GraphSurface): void {
    this.refilter(surface, () => {
      this.activeLayers.clear();
      this.communities.setOn(!this.communities.on);
    });
  }

  /** Turns every layer off and shows every hidden type; does nothing when the whole graph is shown already. */
  private showFullGraph(surface: GraphSurface): void {
    if (this.isUnfiltered()) return;
    this.refilter(surface, () => {
      this.communities.setOn(false);
      this.activeLayers.clear();
      this.hiddenTypes.clear();
      this.hiddenEdgeTypes.clear();
    });
  }

  /**
   * Draws what is left after `change`. Unlike a type toggle, that is a different graph: it is laid out at
   * full energy, from where its points are, and the camera follows it again.
   */
  private refilter(surface: GraphSurface, change: () => void): void {
    this.redraw(surface, change);
    this.camera.reset();
    surface.unpause();
    surface.start(1);
  }

  /** Draws what is left after `change` with every point where it is. */
  private redraw(surface: GraphSurface, change: () => void): void {
    // Before the push below, which turns the points it hides NaN.
    this.points.syncLive(surface.getPointPositions());
    change();
    this.settlePending = false;
    this.views.tooltip.hide();
    this.pushView(surface);
    surface.render();
    this.refreshLegends(surface);
  }

  private handleTransitionEnd(interrupted: boolean): void {
    if (interrupted || !this.settlePending) return;
    this.settlePending = false;
    const surface = this.surface;
    if (!surface) return;
    try {
      surface.unpause();
      surface.start(0.1);
    } catch (error) {
      console.error('@cpg/inspector: failed to settle graph after delta', error);
    }
  }

  private toggleRelationshipType(surface: GraphSurface, key: string): void {
    toggleSet(this.hiddenEdgeTypes, key);
    this.pushLinks(surface);
    surface.render();
    this.refreshLayerLegend(surface);
    this.refreshRelationshipLegend(surface);
  }

  private showPointTooltip(index: number, pointPosition: [number, number]): void {
    const node = this.points.nodeAt(index);
    if (!this.surface || !node || !this.isShown(node) || !Number.isFinite(pointPosition[0])) {
      this.views.tooltip.hide();
      return;
    }
    const [screenX, screenY] = this.surface.spaceToScreenPosition(pointPosition);
    const radius = this.surface.spaceToScreenRadius(this.surface.getPointRadiusByIndex(index) ?? 0);
    const group = this.scene?.points.find(({ id }) => id === node.id)?.note;
    const text = nodeTooltipText(node) + (group === undefined ? '' : ` — ${group}`);
    this.views.tooltip.show(text, screenX, screenY - radius - TOOLTIP_GAP_PX);
  }

  private showLinkTooltip(linkIndex: number): void {
    const edge = this.shownLinks.linkEdges[linkIndex];
    if (!this.surface || !edge) {
      this.views.tooltip.hide();
      return;
    }
    const sourceIndex = Number(this.shownLinks.links[linkIndex * 2]);
    const targetIndex = Number(this.shownLinks.links[linkIndex * 2 + 1]);
    const live = this.surface.getPointPositions();
    const x1 = live[sourceIndex * 2];
    const y1 = live[sourceIndex * 2 + 1];
    const x2 = live[targetIndex * 2];
    const y2 = live[targetIndex * 2 + 1];
    if (!isFiniteNumber(x1) || !isFiniteNumber(y1) || !isFiniteNumber(x2) || !isFiniteNumber(y2)) {
      this.views.tooltip.hide();
      return;
    }
    const [screenX, screenY] = this.surface.spaceToScreenPosition([(x1 + x2) / 2, (y1 + y2) / 2]);
    this.views.tooltip.show(
      linkTooltipText(edge, this.points.node(edge.source), this.points.node(edge.target)),
      screenX,
      screenY - TOOLTIP_GAP_PX,
    );
  }

  private handlePointClick(index: number): void {
    const node = this.points.nodeAt(index);
    if (!node || !this.isShown(node)) return;
    this.onNodeClick?.(node);
  }
}
