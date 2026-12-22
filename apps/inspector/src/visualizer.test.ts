// The visualizer (BMO-35 line 2: the split of 21754b4:packages/graph-visualizer/src/visualizer.ts,
// with the edge-only early return at :290 removed). A fake surface records what cosmos.gl would be
// handed; its getPointPositions reads back the last positions pushed, which a test may move to
// stand in for the simulation. Payload P1 is d (DIRECTORY) holding f and g (FILEs): the layout puts
// d at index 0, then f, then g, with sizes 20, 17.6, 17.6, so each HAS_ENTRY link is
// (20 + 17.6) / 2 * 0.2 = 3.76 wide. The fake maps space (x, y) to screen (2x, 3y), radius r to 10r,
// and every point radius is 1.5. Sprint 26 (controller decision 85): a delta never moves the camera,
// never re-runs the layout and never restarts the simulation at full energy; a removed point goes to
// NaN, which cosmos.gl 3.6 fades out in place on render() unless start() or unpause() ends the
// transition (their doc comments), so the gentle restart waits for onTransitionEnd(false).

import {
  isWorkspacePath,
  type CommunityMap,
  type GraphDelta,
  type GraphEdge,
  type GraphNode,
  type GraphPayload,
  type WorkspacePath,
} from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommunityLabel } from './community-scene';
import { layoutPayload } from './layout';
import type { LegendRow } from './legend';
import { hexToRgba, REGISTRY_NODE_COLORS } from './node-types';
import { GRAPH_VIEW_CONFIG } from './surface-config';
import {
  GraphVisualizer,
  type GraphSurface,
  type GraphVisualizerOptions,
  type LabelView,
  type LegendView,
  type SurfaceEvents,
  type TooltipView,
} from './visualizer';

class FakeSurface implements GraphSurface {
  readonly log: string[] = [];
  failOn: string | undefined;
  live: number[] = [];
  positions: number[] = [];
  colors: number[] = [];
  sizes: number[] = [];
  links: number[] = [];
  linkWidths: number[] = [];
  linkArrows: boolean[] = [];
  pinned: number[] | null = null;
  readonly starts: (number | undefined)[] = [];
  /** The arguments of each render() call. */
  readonly renders: unknown[][] = [];
  readonly fits: (number | undefined)[] = [];
  readonly framed: { positions: number[]; duration: number | undefined }[] = [];
  destroyed = false;

  private record(name: string): void {
    this.log.push(name);
    if (name === this.failOn) throw new Error(`fake ${name} failed`);
  }
  setPointPositions(pointPositions: Float32Array): void {
    this.record('setPointPositions');
    this.positions = Array.from(pointPositions);
    this.live = Array.from(pointPositions);
  }
  setPointColors(pointColors: Float32Array): void {
    this.record('setPointColors');
    this.colors = Array.from(pointColors);
  }
  setPointSizes(pointSizes: Float32Array): void {
    this.record('setPointSizes');
    this.sizes = Array.from(pointSizes);
  }
  setLinks(links: Float32Array): void {
    this.record('setLinks');
    this.links = Array.from(links);
  }
  setLinkWidths(linkWidths: Float32Array): void {
    this.record('setLinkWidths');
    this.linkWidths = Array.from(linkWidths);
  }
  setLinkArrows(linkArrows: boolean[]): void {
    this.record('setLinkArrows');
    this.linkArrows = [...linkArrows];
  }
  linkColors: number[] = [];
  linkStrength: number[] = [];
  clusters: (number | undefined)[] = [];
  clusterPlaces: (number | undefined)[] = [];
  config: Record<string, unknown> = {};
  setLinkColors(linkColors: Float32Array): void {
    this.record('setLinkColors');
    this.linkColors = Array.from(linkColors);
  }
  setLinkStrength(linkStrength: Float32Array): void {
    this.record('setLinkStrength');
    this.linkStrength = Array.from(linkStrength);
  }
  setPointClusters(pointClusters: (number | undefined)[]): void {
    this.record('setPointClusters');
    this.clusters = [...pointClusters];
  }
  setClusterPositions(clusterPositions: (number | undefined)[]): void {
    this.record('setClusterPositions');
    this.clusterPlaces = [...clusterPositions];
  }
  setConfigPartial(config: object): void {
    this.record('setConfigPartial');
    this.config = { ...this.config, ...config };
  }
  /** Cluster n is at (n + 1, n + 1). */
  getClusterPositions(): number[] {
    return this.clusterPlaces.map((_, i) => Math.floor(i / 2) + 1);
  }
  setPinnedPoints(pinnedIndices: number[] | null): void {
    this.record('setPinnedPoints');
    this.pinned = pinnedIndices === null ? null : [...pinnedIndices];
  }
  render(...args: unknown[]): void {
    this.record('render');
    this.renders.push(args);
  }
  start(alpha?: number): void {
    this.record('start');
    this.starts.push(alpha);
  }
  unpause(): void {
    this.record('unpause');
  }
  fitView(duration?: number): void {
    this.record('fitView');
    this.fits.push(duration);
  }
  fitViewByPointPositions(positions: number[], duration?: number): void {
    this.record('fitViewByPointPositions');
    this.framed.push({ positions: [...positions], duration });
  }
  getPointPositions(): number[] {
    return [...this.live];
  }
  spaceToScreenPosition(spacePosition: [number, number]): [number, number] {
    return [spacePosition[0] * 2, spacePosition[1] * 3];
  }
  spaceToScreenRadius(spaceRadius: number): number {
    return spaceRadius * 10;
  }
  getPointRadiusByIndex(_index: number): number | undefined {
    return 1.5;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

class FakeLegend implements LegendView {
  nodeRows: readonly LegendRow[] = [];
  relationshipRows: readonly LegendRow[] = [];
  layerRows: readonly LegendRow[] = [];
  private nodeToggle: ((key: string) => void) | undefined;
  private relationshipToggle: ((key: string) => void) | undefined;
  private layerToggle: ((key: string) => void) | undefined;

  showNodeTypes(rows: readonly LegendRow[], onToggle: (key: string) => void): void {
    this.nodeRows = rows;
    this.nodeToggle = onToggle;
  }
  showRelationshipTypes(rows: readonly LegendRow[], onToggle: (key: string) => void): void {
    this.relationshipRows = rows;
    this.relationshipToggle = onToggle;
  }
  showLayers(rows: readonly LegendRow[], onToggle: (key: string) => void): void {
    this.layerRows = rows;
    this.layerToggle = onToggle;
  }
  optionRows: readonly LegendRow[] = [];
  private optionPress: ((key: string) => void) | undefined;
  showCommunityOptions(rows: readonly LegendRow[], onPress: (key: string) => void): void {
    this.optionRows = rows;
    this.optionPress = onPress;
  }
  pressOption(key: string): void {
    if (this.optionPress === undefined) throw new Error('no options yet');
    this.optionPress(key);
  }
  toggleLayer(key: string): void {
    if (this.layerToggle === undefined) throw new Error('no layers yet');
    this.layerToggle(key);
  }
  toggleNode(key: string): void {
    if (this.nodeToggle === undefined) throw new Error('no node legend yet');
    this.nodeToggle(key);
  }
  toggleRelationship(key: string): void {
    if (this.relationshipToggle === undefined) throw new Error('no relationship legend yet');
    this.relationshipToggle(key);
  }
  texts(which: 'node' | 'relationship'): string[] {
    return (which === 'node' ? this.nodeRows : this.relationshipRows).map((row) => row.text);
  }
}

class FakeLabels implements LabelView {
  shown: readonly CommunityLabel[] = [];
  places: readonly (readonly [number, number] | undefined)[] = [];
  press: (key: string) => void = () => {};
  show(labels: readonly CommunityLabel[], onPress: (key: string) => void): void {
    this.shown = labels;
    this.press = onPress;
  }
  move(places: readonly (readonly [number, number] | undefined)[]): void {
    this.places = places;
  }
}

class FakeTooltip implements TooltipView {
  shown: { text: string; left: number; top: number } | undefined;
  visible = false;
  show(text: string, left: number, top: number): void {
    this.shown = { text, left, top };
    this.visible = true;
  }
  hide(): void {
    this.visible = false;
  }
}

interface Mounted {
  readonly viz: GraphVisualizer;
  readonly surface: FakeSurface;
  readonly events: SurfaceEvents;
  readonly legend: FakeLegend;
  readonly tooltip: FakeTooltip;
  readonly labels: FakeLabels;
  readonly clicks: GraphNode[];
  readonly setNow: (ms: number) => void;
}

function mount(seed = 7, layout: Pick<GraphVisualizerOptions, 'parentTable'> = {}): Mounted {
  const surface = new FakeSurface();
  const legend = new FakeLegend();
  const tooltip = new FakeTooltip();
  const labels = new FakeLabels();
  const clicks: GraphNode[] = [];
  const clock = { now: 0 };
  const box: { events?: SurfaceEvents } = {};
  const options: GraphVisualizerOptions = {
    seed,
    ...layout,
    onNodeClick: (node) => {
      clicks.push(node);
    },
    now: () => clock.now,
  };
  const viz = new GraphVisualizer(
    (events) => {
      box.events = events;
      return surface;
    },
    { legend, tooltip, labels },
    options,
  );
  const events = box.events;
  if (events === undefined) throw new Error('makeSurface was not called');
  const setNow = (ms: number): void => {
    clock.now = ms;
  };
  return { viz, surface, events, legend, tooltip, labels, clicks, setNow };
}

const failingSurface = (): GraphSurface => {
  throw new Error('no WebGL');
};

function workspacePath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

const node = (id: string, type = 'FILE', name?: string): GraphNode =>
  name === undefined ? { id, type } : { id, type, name };
const edge = (source: string, target: string, type?: string): GraphEdge =>
  type === undefined ? { source, target } : { source, target, type };
const entry = (source: string, target: string): GraphEdge => edge(source, target, 'HAS_ENTRY');

const D = node('d', 'DIRECTORY');
const F = node('f', 'FILE', 'f.ts');
const G = node('g', 'FILE', 'g.ts');
const P1: GraphPayload = { seq: 0, nodes: [D, F, G], edges: [entry('d', 'f'), entry('d', 'g')] };
/** d holds f, and f DEFINES s: the layout adopts s under f, and double-counts that edge in its links. */
const P2: GraphPayload = {
  seq: 0,
  nodes: [D, F, node('s', 'SYMBOL', 'sym')],
  edges: [entry('d', 'f'), edge('f', 's', 'DEFINES')],
};
/** Two roots: index 0 is the synthetic centre, then a and b. */
const P3: GraphPayload = { seq: 0, nodes: [node('a', 'FILE', 'a.ts'), node('b')], edges: [] };
const IMPORTS = edge('f', 'g', 'IMPORTS');

function delta(
  parts: Partial<
    Pick<GraphDelta, 'addedNodes' | 'addedEdges' | 'removedNodeIds' | 'removedSymbolIds'>
  >,
): GraphDelta {
  return {
    seq: 1,
    file: workspacePath('src/f.ts'),
    revision_id: 'r1',
    producer: 'filesystem',
    addedNodes: [],
    addedEdges: [],
    removedNodeIds: [],
    ...parts,
  };
}
const edgeOnly = (...addedEdges: GraphEdge[]): GraphDelta => delta({ addedEdges });

/** Moves f to (500, 600), adds h under it, and returns h's offset from there. */
function deltaOffset(m: Mounted): number[] {
  m.surface.live[2] = 500;
  m.surface.live[3] = 600;
  m.viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('f', 'h')] }));
  return [(m.surface.positions[6] ?? NaN) - 500, (m.surface.positions[7] ?? NaN) - 600];
}

function expectClose(actual: readonly number[], expected: readonly number[], digits = 4): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, digits));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GraphVisualizer construction', () => {
  it('survives a surface that fails to build, then logs instead of drawing', () => {
    const error = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const legend = new FakeLegend();
    const viz = new GraphVisualizer(
      failingSurface,
      { legend, tooltip: new FakeTooltip(), labels: new FakeLabels() },
      { seed: 1 },
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(() => viz.render(P1)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(2);
    expect(() => viz.applyDelta(edgeOnly(IMPORTS))).not.toThrow();
    expect(error).toHaveBeenCalledTimes(3);
    expect(() => {
      viz.fitView();
      viz.dispose();
    }).not.toThrow();
    expect(legend.nodeRows).toEqual([]);
  });
});

describe('GraphVisualizer.render', () => {
  it('pushes the layout, with links built from the edge set rather than the layout links', () => {
    const { viz, surface } = mount();
    viz.render(P2);
    const layout = layoutPayload(P2, { seed: 7 });
    expect(surface.colors).toEqual(Array.from(layout.colors));
    expect(surface.sizes).toEqual(Array.from(layout.sizes));
    expect(surface.positions).toEqual(Array.from(layout.positions));
    // The layout carries f→s twice (tree link plus the DEFINES union, stop-list 49); the edge set once.
    expect(layout.links).toHaveLength(6);
    expect(surface.links).toEqual([0, 1, 1, 2]);
    expectClose(surface.linkWidths, [3.76, ((17.6 + 17.6 * 0.88) / 2) * 0.2]);
  });

  it('pins point 0 after the positions, renders after every push, frames, then starts at alpha 1', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    const at = (name: string): number => surface.log.indexOf(name);
    for (const push of [
      'setPointColors',
      'setPointSizes',
      'setLinks',
      'setLinkWidths',
      'setPointPositions',
    ]) {
      expect(at(push)).toBeGreaterThanOrEqual(0);
      expect(at(push)).toBeLessThan(at('render'));
    }
    expect(at('setPinnedPoints')).toBeGreaterThan(at('setPointPositions'));
    // round two (review a9): a pin set after render() is not applied on that render.
    expect(at('setPinnedPoints')).toBeLessThan(at('render'));
    expect(surface.pinned).toEqual([0]);
    expect(at('start')).toBeGreaterThan(at('render'));
    expect(surface.starts).toEqual([1]);
    expect(surface.framed).toEqual([
      { positions: Array.from(layoutPayload(P1, { seed: 7 }).positions), duration: 0 },
    ]);
    expect(surface.links).toEqual([0, 1, 0, 2]);
    expectClose(surface.linkWidths, [3.76, 3.76]);
  });

  it('draws the same payload and seed identically, and a different seed elsewhere', () => {
    const one = mount(7);
    const two = mount(7);
    const other = mount(8);
    for (const m of [one, two, other]) m.viz.render(P1);
    expect(two.surface.positions).toEqual(one.surface.positions);
    expect(two.surface.colors).toEqual(one.surface.colors);
    expect(two.surface.sizes).toEqual(one.surface.sizes);
    expect(two.surface.links).toEqual(one.surface.links);
    expect(two.surface.linkWidths).toEqual(one.surface.linkWidths);
    expect(other.surface.positions).not.toEqual(one.surface.positions);
  });

  it('hides the tooltip and refreshes both legends', () => {
    const { viz, events, legend, tooltip } = mount();
    viz.render(P1);
    events.onPointMouseOver(1, [10, 20]);
    expect(tooltip.visible).toBe(true);
    viz.render(P1);
    expect(tooltip.visible).toBe(false);
    expect(legend.texts('node')).toEqual(['Directories (1)', 'Files (2)']);
    expect(legend.texts('relationship')).toEqual(['Has entry (2)']);
  });

  // round two (review a11): a render replaces the edge set, it does not merge into it.
  it('drops the edges a delta added when a fresh payload renders', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    viz.render(P1);
    expect(surface.links).toEqual([0, 1, 0, 2]);
    expect(legend.texts('relationship')).toEqual(['Has entry (2)']);
  });

  it('leaves the synthetic root out of the node legend', () => {
    const { viz, legend } = mount();
    viz.render(P3);
    expect(legend.texts('node')).toEqual(['Files (2)']);
  });

  it('never calls Math.random, in a render or a delta', () => {
    const random = vi.spyOn(Math, 'random');
    const { viz } = mount();
    viz.render(P1);
    viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('f', 'h')] }));
    viz.applyDelta(delta({ addedNodes: [node('i')] }));
    expect(random).not.toHaveBeenCalled();
  });

  it('logs and survives an error thrown by the surface', () => {
    const error = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { viz, surface } = mount();
    surface.failOn = 'setPointColors';
    expect(() => viz.render(P1)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('GraphVisualizer.applyDelta', () => {
  it('delivers an edge-only delta (C-EXT I-6; the archive returned early at :290)', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    expect(surface.links).toEqual([0, 1, 0, 2, 1, 2]);
    expectClose(surface.linkWidths, [3.76, 3.76, 17.6 * 0.2]);
    expect(legend.texts('relationship')).toEqual(['Has entry (2)', 'Imports (1)']);
  });

  // Reworked in sprint 26 (decision 85): no unpause() or start() here, since either cuts the fade.
  it('pushes, re-pins point 0 and renders, and neither restarts the simulation nor moves the camera', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    surface.log.length = 0;
    surface.pinned = null;
    viz.applyDelta(edgeOnly(IMPORTS));
    const at = (name: string): number => surface.log.indexOf(name);
    for (const push of [
      'setPointColors',
      'setPointSizes',
      'setLinks',
      'setLinkWidths',
      'setPointPositions',
    ]) {
      expect(at(push)).toBeGreaterThanOrEqual(0);
      expect(at(push)).toBeLessThan(at('render'));
    }
    expect(at('setPinnedPoints')).toBeGreaterThan(at('setPointPositions'));
    // round two (review a9)
    expect(at('setPinnedPoints')).toBeLessThan(at('render'));
    expect(surface.pinned).toEqual([0]);
    // render() with no arguments: the transition animates (render(_, 0) would snap it).
    expect([surface.renders.at(-1), surface.starts, surface.framed.length]).toEqual([[], [1], 1]);
    expect(surface.log.filter((name) => /^(unpause|start|fitView)/.test(name))).toEqual([]);
  });

  it('restarts the simulation once, at 0.1, when the transition a delta began ends uninterrupted', () => {
    const { viz, surface, events } = mount();
    viz.render(P1);
    events.onTransitionEnd(false);
    viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('f', 'h')] }));
    viz.applyDelta(delta({ removedNodeIds: ['g'] }));
    events.onTransitionEnd(true);
    expect(surface.starts).toEqual([1]);
    surface.log.length = 0;
    events.onTransitionEnd(false);
    expect([surface.log, surface.starts]).toEqual([
      ['unpause', 'start'],
      [1, 0.1],
    ]);
    events.onTransitionEnd(false);
    expect(surface.starts).toEqual([1, 0.1]);
    // Round two (R12): a later delta arms it again.
    viz.applyDelta(edgeOnly(IMPORTS));
    events.onTransitionEnd(false);
    expect(surface.starts).toEqual([1, 0.1, 0.1]);
  });

  it('never restarts after a render or a legend toggle has started the simulation itself', () => {
    const { viz, surface, events, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    viz.render(P1);
    events.onTransitionEnd(false);
    viz.applyDelta(edgeOnly(IMPORTS));
    legend.toggleNode('FILE');
    events.onTransitionEnd(false);
    expect(surface.starts).toEqual([1, 1, 0.1]);
  });

  it('keeps following with a glide (fitView 250), never a snap, and stays put once the user zoomed', () => {
    const { viz, surface, events, setNow } = mount();
    viz.render(P1);
    viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('f', 'h')] }));
    events.onTransitionEnd(false);
    setNow(300);
    events.onSimulationTick();
    expect([surface.fits, surface.framed.length]).toEqual([[250], 1]);
    events.onZoomStart(undefined, true);
    viz.applyDelta(delta({ removedNodeIds: ['h'] }));
    events.onTransitionEnd(false);
    setNow(10_000);
    events.onSimulationTick();
    events.onSimulationEnd();
    expect([surface.fits, surface.framed.length]).toEqual([[250], 1]);
  });

  it('keeps every point where the simulation left it (the archive pushed stale seed positions)', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    const seeded = [...surface.positions];
    surface.live[2] = 500;
    surface.live[3] = 600;
    viz.applyDelta(edgeOnly(IMPORTS));
    expect(surface.positions).toEqual([seeded[0], seeded[1], 500, 600, seeded[4], seeded[5]]);
  });

  it("tombstones a removed node, drops its links and lowers its type's count", () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    viz.applyDelta(delta({ removedNodeIds: ['g'] }));
    expect(surface.positions.slice(4)).toEqual([NaN, NaN]);
    expect(surface.links).toEqual([0, 1]);
    expect(legend.texts('node')).toEqual(['Directories (1)', 'Files (1)']);
    expect(legend.texts('relationship')).toEqual(['Has entry (1)']);
  });

  // Owner decision 2026-11-29 (BMO-147): a code delta names the SYMBOLs its write swept apart from
  // its file's ids; the page drops them the same way.
  it('tombstones a SYMBOL its removedSymbolIds names and drops its links, with removedNodeIds', () => {
    const { viz, surface, legend } = mount();
    viz.render(P2);
    expect(surface.links).toEqual([0, 1, 1, 2]);
    viz.applyDelta(delta({ removedSymbolIds: ['s'] }));
    expect(surface.positions.slice(4)).toEqual([NaN, NaN]);
    expect(surface.links).toEqual([0, 1]);
    expect(legend.texts('node')).toEqual(['Directories (1)', 'Files (1)']);
    viz.applyDelta(delta({ removedNodeIds: ['f'], removedSymbolIds: [] }));
    expect(surface.positions.slice(2)).toEqual([NaN, NaN, NaN, NaN]);
    expect(surface.links).toEqual([]);
  });

  // Post-implementation (sabotage #72): a removed node's edges leave the edge set, so re-adding the
  // node does not resurrect them (the archive's phantom-edge hazard).
  // Post-implementation (sabotage inspector #3): a swept SYMBOL's edges leave the edge set too, so
  // re-adding the SYMBOL does not resurrect them (the phantom-edge hazard of sabotage #72).
  it("does not bring back a swept SYMBOL's edges when the SYMBOL is re-added", () => {
    const { viz, surface, legend } = mount();
    viz.render(P2);
    viz.applyDelta(delta({ removedSymbolIds: ['s'] }));
    expect(legend.texts('relationship')).toEqual(['Has entry (1)']);
    viz.applyDelta(delta({ addedNodes: [node('s', 'SYMBOL', 'sym')] }));
    expect(surface.links).toEqual([0, 1]);
  });

  it("does not bring back a removed node's edges when the node is re-added", () => {
    const { viz, surface } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    viz.applyDelta(delta({ removedNodeIds: ['g'] }));
    viz.applyDelta(delta({ addedNodes: [G] }));
    expect(surface.links).toEqual([0, 1]);
  });

  it('draws a re-delivered edge once (the archive appended, so link springs stacked)', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    viz.applyDelta(edgeOnly(IMPORTS, entry('d', 'f')));
    expect(surface.links).toEqual([0, 1, 0, 2, 1, 2]);
  });

  it('draws an edge that arrived before its endpoint once the endpoint arrives', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(edge('g', 'h', 'CALLS')));
    expect(surface.links).toEqual([0, 1, 0, 2]);
    viz.applyDelta(delta({ addedNodes: [node('h')] }));
    expect(surface.links).toEqual([0, 1, 0, 2, 2, 3]);
  });

  it('seeds an added node within one link distance of where its parent is now, and links it', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    surface.live[2] = 500;
    surface.live[3] = 600;
    viz.applyDelta(
      delta({ addedNodes: [node('h', 'FILE', 'h.ts')], addedEdges: [entry('f', 'h')] }),
    );
    expect(surface.positions).toHaveLength(8);
    expect(Math.abs((surface.positions[6] ?? NaN) - 500)).toBeLessThanOrEqual(20);
    expect(Math.abs((surface.positions[7] ?? NaN) - 600)).toBeLessThanOrEqual(20);
    expect(surface.sizes[3]).toBeCloseTo(17.6 * 0.88, 4);
    expect(surface.colors.slice(12)).toEqual(
      Array.from(Float32Array.from([77 / 255, 179 / 255, 1, 1])),
    );
    expect(surface.links).toEqual([0, 1, 0, 2, 1, 3]);
  });

  it('places a delta node the same way for the same seed', () => {
    const one = mount(7);
    const two = mount(7);
    for (const m of [one, two]) {
      m.viz.render(P1);
      m.viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('f', 'h')] }));
    }
    expect(two.surface.positions).toEqual(one.surface.positions);
  });

  // round two (review a8): the jitter is the seed's, non-zero, and restarts with every render.
  it('jitters a delta node by the seed, and re-seeds the jitter on every render', () => {
    const seven = mount(7);
    const eight = mount(8);
    seven.viz.render(P1);
    eight.viz.render(P1);
    const first = deltaOffset(seven);
    expect(first.every((offset) => offset !== 0 && Math.abs(offset) <= 20)).toBe(true);
    expect(deltaOffset(eight)).not.toEqual(first);
    seven.viz.render(P1);
    expect(deltaOffset(seven)).toEqual(first);
  });

  // round two (review b1): the hierarchy and fallback options reach the layout and the delta seeding.
  // Sprint 33 rework (BMO-100): the two options are one parent table.
  it("lays out and seeds deltas by the configured parent table's rows", () => {
    const options = {
      parentTable: {
        hierarchy: [{ type: 'CONTAINS', parent: 'source' as const }],
        fallback: [{ type: 'REF', parent: 'source' as const }],
      },
    };
    const m = mount(7, options);
    const chain: GraphPayload = {
      seq: 0,
      nodes: [D, F, G],
      edges: [edge('d', 'f', 'CONTAINS'), edge('f', 'g', 'CONTAINS')],
    };
    m.viz.render(chain);
    // Under the default HAS_ENTRY all three would be roots around a synthetic fourth point.
    expect(m.surface.positions).toEqual(
      Array.from(layoutPayload(chain, { seed: 7, ...options }).positions),
    );
    expect(m.surface.positions).toHaveLength(6);
    m.surface.live[4] = 900;
    m.surface.live[5] = 900;
    m.viz.applyDelta(
      delta({
        addedNodes: [node('h'), node('i')],
        addedEdges: [edge('g', 'h', 'CONTAINS'), entry('d', 'i'), edge('g', 'i', 'REF')],
      }),
    );
    for (const at of [6, 7, 8, 9]) {
      expect(Math.abs((m.surface.positions[at] ?? NaN) - 900)).toBeLessThanOrEqual(20);
    }
  });

  it('seeds a delta node by the default DEFINES fallback when it has no hierarchy edge', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    surface.live[2] = 500;
    surface.live[3] = 600;
    viz.applyDelta(
      delta({ addedNodes: [node('s', 'SYMBOL')], addedEdges: [edge('f', 's', 'DEFINES')] }),
    );
    expect(Math.abs((surface.positions[6] ?? NaN) - 500)).toBeLessThanOrEqual(20);
    expect(Math.abs((surface.positions[7] ?? NaN) - 600)).toBeLessThanOrEqual(20);
  });

  // Sprint 33 (BMO-100, controller decisions 85 and 103): by default the code tier is placed by
  // the parent table, both in the layout and when a save re-adds the file's code nodes. Reworked for
  // controller decision 111 (sprint 34): the MODULE a save removes and re-adds keeps its live
  // position, and what the save adds beneath it is seeded beside it.
  it('places a MODULE by its FILE; a save that removes and re-adds it keeps it where it is, children beside it', () => {
    const { viz, surface } = mount();
    const code: GraphPayload = {
      seq: 0,
      nodes: [D, F, node('m', 'MODULE')],
      edges: [entry('d', 'f'), edge('m', 'f', 'SOURCE_FILE')],
    };
    viz.render(code);
    // d, f, m and no synthetic centre: m is not a root.
    expect(surface.positions).toEqual(Array.from(layoutPayload(code, { seed: 7 }).positions));
    expect(surface.positions).toHaveLength(6);
    surface.live = [100, 100, 500, 600, 900, 900];
    const before = { framed: surface.framed.length, starts: [...surface.starts] };
    viz.applyDelta(
      delta({
        removedNodeIds: ['m'],
        addedNodes: [node('c', 'CALL'), node('t', 'METHOD'), node('m', 'MODULE')],
        addedEdges: [
          edge('c', 't', 'IN_SCOPE'),
          edge('m', 't', 'DECLARES'),
          edge('m', 'f', 'SOURCE_FILE'),
        ],
      }),
    );
    // m stays at its live (900, 900); t beside m, c beside t: within 20 and 40 of m on each axis.
    expect(surface.positions).toHaveLength(10);
    expect(surface.positions.slice(0, 6)).toEqual([100, 100, 500, 600, 900, 900]);
    const far = [6, 8].filter((at, i) => {
      const dx = Math.abs((surface.positions[at] ?? NaN) - 900);
      const dy = Math.abs((surface.positions[at + 1] ?? NaN) - 900);
      return !(dx <= 20 * (i + 1) && dy <= 20 * (i + 1));
    });
    expect(far).toEqual([]);
    expect({ framed: surface.framed.length, starts: surface.starts }).toEqual(before);
  });

  // Round two (review 10, sprint 34): decision 111 is positions only. The save removes m, so every
  // edge it had goes (C-MODEL I-8), and only the edges it re-adds come back.
  it('a save that removes and re-adds a MODULE drops the edges it does not re-add', () => {
    const { viz, surface } = mount();
    viz.render({
      seq: 0,
      nodes: [D, F, node('m', 'MODULE'), node('s', 'SYMBOL')],
      edges: [entry('d', 'f'), edge('m', 'f', 'SOURCE_FILE'), edge('m', 's', 'DEFINES')],
    });
    expect(surface.links).toHaveLength(6);
    viz.applyDelta(
      delta({
        removedNodeIds: ['m'],
        addedNodes: [node('m', 'MODULE')],
        addedEdges: [edge('m', 'f', 'SOURCE_FILE')],
      }),
    );
    expect(surface.links).toHaveLength(4);
  });

  // round two (review b2)
  it('keeps a hidden relationship type hidden through a delta, new edges of that type included', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    legend.toggleRelationship('HAS_ENTRY');
    viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('d', 'h'), IMPORTS] }));
    expect(surface.links).toEqual([1, 2]);
    expect(legend.relationshipRows.map((row) => [row.text, row.pressed])).toEqual([
      ['Has entry (3)', false],
      ['Imports (1)', true],
    ]);
  });

  it('keeps a hidden node type hidden through a delta, new nodes of that type included', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    legend.toggleNode('FILE');
    viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('d', 'h')] }));
    expect(surface.positions.slice(2)).toEqual([NaN, NaN, NaN, NaN, NaN, NaN]);
    expect(Number.isFinite(surface.positions[0])).toBe(true);
    expect(legend.texts('node')).toEqual(['Directories (1)', 'Files (3)']);
  });

  it('logs and survives an error thrown by the surface', () => {
    const error = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { viz, surface } = mount();
    viz.render(P1);
    surface.failOn = 'setLinks';
    expect(() => viz.applyDelta(edgeOnly(IMPORTS))).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('GraphVisualizer legend toggles', () => {
  it('hides a node type by NaN position and reheats gently', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    surface.log.length = 0;
    legend.toggleNode('FILE');
    expect(surface.positions.slice(2)).toEqual([NaN, NaN, NaN, NaN]);
    expect(surface.positions.slice(0, 2).every(Number.isFinite)).toBe(true);
    expect(surface.log.indexOf('render')).toBeGreaterThan(surface.log.indexOf('setPointPositions'));
    expect(surface.log.indexOf('unpause')).toBeGreaterThan(surface.log.indexOf('render'));
    // round two (review a9): a start before render() is paused again by the position transition.
    expect(surface.log.indexOf('start')).toBeGreaterThan(surface.log.indexOf('render'));
    expect(surface.starts).toEqual([1, 0.1]);
    expect(legend.nodeRows.find((row) => row.key === 'FILE')?.pressed).toBe(false);
    expect(legend.texts('node')).toEqual(['Directories (1)', 'Files (2)']);
  });

  it('brings a re-shown type back where it was when hidden (the archive restored its seed)', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    surface.live[2] = 500;
    surface.live[3] = 600;
    legend.toggleNode('FILE');
    legend.toggleNode('FILE');
    expect(surface.positions.slice(2, 4)).toEqual([500, 600]);
    expect(legend.nodeRows.find((row) => row.key === 'FILE')?.pressed).toBe(true);
  });

  it('keeps a hidden node type hidden across a render, and frames the unmasked layout', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    legend.toggleNode('FILE');
    viz.render(P1);
    expect(surface.positions.slice(2)).toEqual([NaN, NaN, NaN, NaN]);
    expect(surface.starts.at(-1)).toBe(1);
    expect(surface.framed.at(-1)?.positions.every(Number.isFinite)).toBe(true);
    expect(legend.nodeRows.find((row) => row.key === 'FILE')?.pressed).toBe(false);
  });

  it('hides a relationship type by dropping its links, without moving a point', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    surface.log.length = 0;
    legend.toggleRelationship('HAS_ENTRY');
    expect(surface.links).toEqual([1, 2]);
    expectClose(surface.linkWidths, [17.6 * 0.2]);
    expect(surface.log).not.toContain('setPointPositions');
    expect(surface.log).toContain('render');
    expect(legend.relationshipRows.map((row) => [row.text, row.pressed])).toEqual([
      ['Has entry (2)', false],
      ['Imports (1)', true],
    ]);
    legend.toggleRelationship('HAS_ENTRY');
    expect(surface.links).toEqual([0, 1, 0, 2, 1, 2]);
  });

  it('keeps a hidden relationship type hidden across a render', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    legend.toggleRelationship('HAS_ENTRY');
    viz.render(P1);
    expect(surface.links).toEqual([]);
    expect(legend.relationshipRows.map((row) => row.pressed)).toEqual([false]);
  });
});

describe('GraphVisualizer tooltips', () => {
  it('shows TYPE: name just above a hovered point, and hides on mouse-out', () => {
    const { viz, events, tooltip } = mount();
    viz.render(P1);
    events.onPointMouseOver(1, [10, 20]);
    expect(tooltip.shown).toEqual({ text: 'FILE: f.ts', left: 20, top: 60 - 15 - 6 });
    expect(tooltip.visible).toBe(true);
    events.onPointMouseOut();
    expect(tooltip.visible).toBe(false);
  });

  it('hides for the synthetic root, an absent point or a hidden type', () => {
    const { viz, events, tooltip, legend } = mount();
    viz.render(P3);
    const shown = (): void => {
      events.onPointMouseOver(1, [1, 1]);
      expect(tooltip.visible).toBe(true);
    };
    shown();
    events.onPointMouseOver(0, [2048, 2048]);
    expect(tooltip.visible).toBe(false);
    shown();
    events.onPointMouseOver(2, [NaN, NaN]);
    expect(tooltip.visible).toBe(false);
    shown();
    legend.toggleNode('FILE');
    events.onPointMouseOver(2, [1, 1]);
    expect(tooltip.visible).toBe(false);
  });

  it('hides for a tombstone', () => {
    const { viz, events, tooltip } = mount();
    viz.render(P1);
    viz.applyDelta(delta({ removedNodeIds: ['f'] }));
    events.onPointMouseOver(2, [1, 1]);
    expect(tooltip.visible).toBe(true);
    events.onPointMouseOver(1, [1, 1]);
    expect(tooltip.visible).toBe(false);
  });

  it("anchors a link tooltip at the endpoints' live midpoint, and hides on mouse-out", () => {
    const { viz, surface, events, tooltip } = mount();
    viz.render(P1);
    surface.live.splice(0, 4, 300, 400, 100, 200);
    events.onLinkMouseOver(0);
    expect(tooltip.shown).toEqual({ text: 'Has entry: d → f.ts', left: 400, top: 900 - 6 });
    events.onLinkMouseOut();
    expect(tooltip.visible).toBe(false);
  });

  it('reads a link hover index against the visible links, not all of them', () => {
    const { viz, surface, events, tooltip, legend } = mount();
    viz.render(P1);
    viz.applyDelta(edgeOnly(IMPORTS));
    legend.toggleRelationship('HAS_ENTRY');
    // round two (review a10): the endpoints come from the visible link too, not from all links.
    surface.live.splice(2, 4, 100, 200, 300, 600);
    events.onLinkMouseOver(0);
    expect(tooltip.shown).toEqual({ text: 'Imports: f.ts → g.ts', left: 400, top: 1200 - 6 });
  });

  it('hides for a link with an absent endpoint or an index past the visible links', () => {
    const { viz, surface, events, tooltip } = mount();
    viz.render(P1);
    events.onLinkMouseOver(1);
    expect(tooltip.visible).toBe(true);
    events.onLinkMouseOver(2);
    expect(tooltip.visible).toBe(false);
    events.onLinkMouseOver(1);
    surface.live[4] = NaN;
    events.onLinkMouseOver(1);
    expect(tooltip.visible).toBe(false);
  });
});

describe('GraphVisualizer clicks', () => {
  it('hands a click on a live, shown node to onNodeClick', () => {
    const { viz, events, clicks } = mount();
    viz.render(P1);
    events.onPointClick(1);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toBe(F);
  });

  it('ignores a click on the synthetic root, a hidden type or a tombstone', () => {
    const { viz, events, clicks, legend } = mount();
    viz.render(P3);
    events.onPointClick(0);
    legend.toggleNode('FILE');
    events.onPointClick(1);
    viz.render(P1);
    legend.toggleNode('FILE');
    viz.applyDelta(delta({ removedNodeIds: ['g'] }));
    events.onPointClick(2);
    expect(clicks).toEqual([]);
    events.onPointClick(1);
    expect(clicks).toEqual([F]);
  });

  it('needs no onNodeClick', () => {
    const box: { events?: SurfaceEvents } = {};
    const viz = new GraphVisualizer(
      (events) => {
        box.events = events;
        return new FakeSurface();
      },
      { legend: new FakeLegend(), tooltip: new FakeTooltip(), labels: new FakeLabels() },
      { seed: 1 },
    );
    viz.render(P1);
    expect(() => box.events?.onPointClick(1)).not.toThrow();
  });
});

describe('GraphVisualizer camera', () => {
  it('follows the settling simulation, throttled, until the user zooms; a render follows again', () => {
    const { viz, surface, events, setNow } = mount();
    viz.render(P1);
    setNow(300);
    events.onSimulationTick();
    expect(surface.fits).toEqual([250]);
    setNow(400);
    events.onSimulationTick();
    expect(surface.fits).toEqual([250]);
    events.onSimulationEnd();
    expect(surface.fits).toEqual([250, undefined]);
    events.onZoomStart(undefined, false);
    setNow(1000);
    events.onSimulationTick();
    expect(surface.fits).toEqual([250, undefined, 250]);
    events.onZoomStart(undefined, true);
    setNow(10_000);
    events.onSimulationTick();
    events.onSimulationEnd();
    expect(surface.fits).toEqual([250, undefined, 250]);
    viz.render(P1);
    setNow(20_000);
    events.onSimulationTick();
    expect(surface.fits).toEqual([250, undefined, 250, 250]);
  });

  // round two (review b3): an unbound performance.now throws ERR_INVALID_THIS, so it is wrapped.
  it('defaults the camera clock to performance.now', () => {
    const box: { events?: SurfaceEvents } = {};
    const surface = new FakeSurface();
    const viz = new GraphVisualizer(
      (events) => {
        box.events = events;
        return surface;
      },
      { legend: new FakeLegend(), tooltip: new FakeTooltip(), labels: new FakeLabels() },
      { seed: 1 },
    );
    viz.render(P1);
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const events = box.events;
    if (events === undefined) throw new Error('makeSurface was not called');
    events.onSimulationTick();
    expect(now).toHaveBeenCalled();
    expect(surface.fits).toEqual([250]);
  });

  it('fitView reframes the surface and dispose destroys it', () => {
    const { viz, surface } = mount();
    viz.render(P1);
    viz.fitView();
    expect(surface.fits).toEqual([undefined]);
    viz.dispose();
    expect(surface.destroyed).toBe(true);
  });
});

// U3.1.1 part 3 (controller decision 32): a theme's node colours reach the points and the legend.
const colours = (...hex: string[]): number[] =>
  Array.from(Float32Array.from(hex.flatMap((value) => [...hexToRgba(value)])));
const swatches = (legend: FakeLegend): string[] => legend.nodeRows.map((row) => row.color);

describe('GraphVisualizer.setNodeColors', () => {
  const THEME = {
    nodeColors: { FILE: '#336699', DIRECTORY: '#000000' },
    defaultNodeColor: '#ff0000',
  };

  it('hands the surface nothing before the first render, which then draws in them', () => {
    const { viz, surface, legend } = mount();
    viz.setNodeColors(THEME);
    expect(surface.log).toEqual([]);
    expect(legend.nodeRows).toEqual([]);
    viz.render(P1);
    expect(surface.colors).toEqual(colours('#000000', '#336699', '#336699'));
    expect(swatches(legend)).toEqual(['#000000', '#336699']);
  });

  it('recolours what is drawn at once, and only that: no move, no links, no simulation, no camera', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    surface.live[2] = 500;
    const before = { positions: surface.positions, starts: surface.starts.length };
    surface.log.length = 0;
    viz.setNodeColors(THEME);
    expect(surface.log).toEqual(['setPointColors', 'render']);
    expect(surface.colors).toEqual(colours('#000000', '#336699', '#336699'));
    expect(swatches(legend)).toEqual(['#000000', '#336699']);
    expect(surface.live[2]).toBe(500);
    expect(surface.positions).toBe(before.positions);
    expect(surface.starts).toHaveLength(before.starts);
  });

  it('keeps them for later deltas and renders, until the next ones', () => {
    const { viz, surface } = mount();
    viz.setNodeColors(THEME);
    viz.render(P1);
    viz.applyDelta(delta({ addedNodes: [node('m', 'MODULE')], addedEdges: [entry('d', 'm')] }));
    expect(surface.colors.slice(12)).toEqual(colours('#ff0000'));
    viz.render(P3);
    // The synthetic centre has no type of its own, so it takes the default.
    expect(surface.colors).toEqual(colours('#ff0000', '#336699', '#336699'));
    viz.setNodeColors(REGISTRY_NODE_COLORS);
    expect(surface.colors).toEqual(Array.from(layoutPayload(P3, { seed: 7 }).colors));
  });

  it('leaves a hidden type hidden and its legend row unpressed', () => {
    const { viz, surface, legend } = mount();
    viz.render(P1);
    legend.toggleNode('FILE');
    viz.setNodeColors(THEME);
    expect(legend.nodeRows.map((row) => [row.key, row.color, row.pressed])).toEqual([
      ['DIRECTORY', '#000000', true],
      ['FILE', '#336699', false],
    ]);
    expect(surface.positions.slice(2).every(Number.isNaN)).toBe(true);
    legend.toggleNode('FILE');
    expect(surface.positions.some(Number.isNaN)).toBe(false);
    expect(swatches(legend)).toEqual(['#000000', '#336699']);
  });

  it('logs a surface that fails to recolour, and does nothing without one', () => {
    const error = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const m = mount();
    m.viz.render(P1);
    m.surface.failOn = 'setPointColors';
    expect(() => m.viz.setNodeColors(THEME)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    const views = {
      legend: new FakeLegend(),
      tooltip: new FakeTooltip(),
      labels: new FakeLabels(),
    };
    const broken = new GraphVisualizer(failingSurface, views, { seed: 1 });
    expect(() => broken.setNodeColors(THEME)).not.toThrow();
    expect(views.legend.nodeRows).toEqual([]);
  });
});

// The layers (layers.ts says what each draws; here, what the surface is handed). P4 is f (FILE) holding
// method m, whose body is s then the exit x, beside g (FILE): indexes by id through `at`.
describe('GraphVisualizer layers', () => {
  const P4: GraphPayload = {
    seq: 0,
    nodes: [
      D,
      F,
      G,
      node('m', 'METHOD'),
      node('s', 'STATEMENT', 'x = 1'),
      node('x', 'METHOD_RETURN'),
    ],
    edges: [
      entry('d', 'f'),
      entry('d', 'g'),
      edge('f', 'm', 'DECLARES'),
      edge('m', 's', 'CONTAINS'),
      edge('m', 's', 'CFG'),
      edge('s', 'x', 'CFG'),
    ],
  };
  const order = layoutPayload(P4, { seed: 7 }).ids;
  const at = (id: string): number => order.indexOf(id);
  const shownIds = (m: Mounted): string[] =>
    order.filter((_, i) => Number.isFinite(m.surface.positions[i * 2])).toSorted();
  const pairs = (...ids: [string, string][]): number[] => ids.flatMap(([a, b]) => [at(a), at(b)]);
  const isolated = (): Mounted => {
    const m = mount();
    m.viz.render(P4);
    m.legend.toggleLayer('control-flow');
    return m;
  };

  it('starts with every layer off: the whole graph, no arrows', () => {
    const m = mount();
    m.viz.render(P4);
    expect(m.legend.layerRows.map(({ text, pressed }) => [text, pressed])).toEqual([
      ['Full graph', true],
      ['Control flow (3)', false],
    ]);
    // Every point, the synthetic root included.
    expect(shownIds(m)).toEqual([...order].toSorted());
    expect(m.surface.linkArrows).toEqual([false, false, false, false, false, false]);
  });

  it('isolates a layer: its nodes, its links with arrows, legends that count only it', () => {
    const m = isolated();
    expect(shownIds(m)).toEqual(['m', 's', 'x']);
    expect(m.surface.links).toEqual(pairs(['m', 's'], ['s', 'x']));
    // Twice as wide as in the whole graph, so the direction reads.
    const whole = mount();
    whole.viz.render(P4);
    expectClose(
      m.surface.linkWidths,
      whole.surface.linkWidths.slice(4).map((width) => width * 2),
    );
    expect(m.surface.linkArrows).toEqual([true, true]);
    expect(m.legend.layerRows.map(({ pressed }) => pressed)).toEqual([false, true]);
    expect(m.legend.texts('node')).toEqual(['Methods (1)', 'Statements (1)', 'Method exits (1)']);
    expect(m.legend.texts('relationship')).toEqual(['Control flow (2)']);
  });

  it('lays the layer out afresh and frames it, even after the user zoomed', () => {
    const m = mount();
    m.viz.render(P4);
    m.events.onZoomStart(undefined, true);
    m.setNow(10_000);
    m.events.onSimulationTick();
    expect(m.surface.fits).toEqual([]);
    m.surface.log.length = 0;
    m.legend.toggleLayer('control-flow');
    expect(m.surface.log.indexOf('start')).toBeGreaterThan(m.surface.log.indexOf('render'));
    expect(m.surface.starts).toEqual([1, 1]);
    m.events.onSimulationTick();
    expect(m.surface.fits).toEqual([250]);
  });

  it('brings everything back where it was when the layer is turned off', () => {
    const m = mount();
    m.viz.render(P4);
    m.surface.live[at('g') * 2] = 123;
    m.legend.toggleLayer('control-flow');
    m.legend.toggleLayer('control-flow');
    expect(shownIds(m)).toEqual([...order].toSorted());
    expect(m.surface.positions[at('g') * 2]).toBe(123);
    expect(m.surface.links).toHaveLength(12);
    expect(m.surface.linkArrows).toEqual([false, false, false, false, false, false]);
  });

  it('the full graph button undoes layers and hidden types together, each point where it was', () => {
    const m = mount();
    m.viz.render(P4);
    m.surface.live[at('g') * 2] = 123;
    m.legend.toggleLayer('control-flow');
    m.legend.toggleNode('STATEMENT');
    m.legend.toggleRelationship('CFG');
    m.events.onZoomStart(undefined, true);
    m.legend.toggleLayer('full-graph');
    expect(shownIds(m)).toEqual([...order].toSorted());
    expect(m.surface.positions[at('g') * 2]).toBe(123);
    expect(m.surface.links).toHaveLength(12);
    expect(m.surface.linkArrows).toEqual([false, false, false, false, false, false]);
    expect(m.legend.layerRows.map(({ pressed }) => pressed)).toEqual([true, false]);
    const typeRows = [...m.legend.nodeRows, ...m.legend.relationshipRows];
    expect(typeRows.filter(({ pressed }) => !pressed)).toEqual([]);
    // Laid out afresh and framed, though the user had zoomed.
    expect(m.surface.starts.at(-1)).toBe(1);
    m.setNow(10_000);
    m.events.onSimulationTick();
    expect(m.surface.fits).toEqual([250]);
  });

  it('the full graph button is on only while nothing is filtered, and then does nothing', () => {
    const m = mount();
    m.viz.render(P4);
    const isFull = (): boolean | undefined =>
      m.legend.layerRows.find(({ key }) => key === 'full-graph')?.pressed;
    m.surface.log.length = 0;
    m.legend.toggleLayer('full-graph');
    expect(m.surface.log).toEqual([]);
    m.legend.toggleNode('STATEMENT');
    expect(isFull()).toBe(false);
    m.legend.toggleNode('STATEMENT');
    expect(isFull()).toBe(true);
    m.legend.toggleRelationship('CFG');
    expect(isFull()).toBe(false);
    m.legend.toggleLayer('full-graph');
    expect([isFull(), m.surface.links.length]).toEqual([true, 12]);
  });

  it('keeps hidden types hidden inside a layer, and still listed', () => {
    const m = isolated();
    m.legend.toggleNode('STATEMENT');
    expect(shownIds(m)).toEqual(['m', 'x']);
    expect(m.legend.nodeRows.find(({ key }) => key === 'STATEMENT')?.pressed).toBe(false);
    m.legend.toggleRelationship('CFG');
    expect([m.surface.links, m.surface.linkArrows]).toEqual([[], []]);
    expect(m.legend.texts('relationship')).toEqual(['Control flow (2)']);
  });

  it('stays on through a delta: new flow joins the picture, a new file does not', () => {
    const m = isolated();
    m.viz.applyDelta(
      delta({
        addedNodes: [node('h'), node('t', 'STATEMENT')],
        addedEdges: [entry('d', 'h'), edge('s', 't', 'CFG')],
      }),
    );
    const finite = (index: number): boolean => Number.isFinite(m.surface.positions[index * 2]);
    expect([finite(order.length), finite(order.length + 1)]).toEqual([false, true]);
    expect(m.surface.links).toEqual([...pairs(['m', 's'], ['s', 'x']), at('s'), order.length + 1]);
    expect(m.legend.layerRows[1]?.text).toBe('Control flow (4)');
  });

  it('hides the tooltip, whose node may be gone, and is the one restart after a delta', () => {
    const m = mount();
    m.viz.render(P4);
    m.viz.applyDelta(delta({ addedNodes: [node('h')], addedEdges: [entry('d', 'h')] }));
    m.events.onPointMouseOver(at('g'), [1, 1]);
    expect(m.tooltip.visible).toBe(true);
    m.legend.toggleLayer('control-flow');
    expect(m.tooltip.visible).toBe(false);
    m.events.onTransitionEnd(false);
    expect(m.surface.starts).toEqual([1, 1]);
  });

  it('stays on across a render', () => {
    const m = isolated();
    m.viz.render(P4);
    expect(shownIds(m)).toEqual(['m', 's', 'x']);
  });

  it('gives a node outside the layer no tooltip and no click', () => {
    const m = isolated();
    m.events.onPointMouseOver(at('g'), [1, 1]);
    m.events.onPointClick(at('g'));
    expect([m.tooltip.visible, m.clicks]).toEqual([false, []]);
    m.events.onPointMouseOver(at('s'), [1, 1]);
    m.events.onPointClick(at('s'));
    expect([m.tooltip.shown?.text, m.clicks.map(({ id }) => id)]).toEqual([
      'STATEMENT: x = 1',
      ['s'],
    ]);
  });

  it('still reports the whole graph as drawn: a layer is a view, not a dropped node', () => {
    const m = isolated();
    expect([m.viz.drawn().isDrawn('g'), m.viz.drawn().edgeCount]).toEqual([true, 6]);
  });
});

// The communities view (community-scene.ts says what is drawn; here, what the surface is handed). Modules ma
// and mb are one community, mc and md the other; mb-mc is the only link between them.
const keys = (m: Mounted): [string, boolean][] =>
  m.legend.layerRows.map(({ key, pressed }) => [key, pressed]);

describe('GraphVisualizer communities', () => {
  const MODULES = ['ma', 'mb', 'mc', 'md'];
  const P5: GraphPayload = {
    seq: 0,
    nodes: [D, F, ...MODULES.map((id) => node(id, 'MODULE'))],
    edges: [entry('d', 'f'), edge('ma', 'f', 'SOURCE_FILE'), edge('mb', 'f', 'SOURCE_FILE')],
  };
  const order = layoutPayload(P5, { seed: 7 }).ids;
  const at = (id: string): number => order.indexOf(id);
  const MAP: CommunityMap = {
    modules: MODULES.map((id) => ({ id, package: id === 'md' ? 1 : 0 })),
    packages: ['p', 'q'],
    links: [
      [0, 1, 3],
      [1, 2, 1],
      [2, 3, 2],
    ],
    partitions: [
      {
        scope: null,
        modularity: 0.4,
        communities: [
          { label: 'x/a.ts', cohesion: 0.5, members: [0, 1] },
          { label: 'x/c.ts', cohesion: 0.5, members: [2, 3] },
        ],
      },
      { scope: 0, modularity: 0.1, communities: [] },
    ],
  };
  const shownIds = (m: Mounted): string[] =>
    order.filter((_, i) => Number.isFinite(m.surface.positions[i * 2])).toSorted();
  const opened = (): Mounted => {
    const m = mount();
    m.viz.render(P5);
    m.viz.setCommunities(MAP);
    m.legend.toggleLayer('communities');
    return m;
  };

  it('offers the view only once there are communities, whichever came first', () => {
    const m = mount();
    m.viz.render(P5);
    expect(keys(m)).toEqual([['full-graph', true]]);
    m.viz.setCommunities(MAP);
    expect(keys(m)).toEqual([
      ['full-graph', true],
      ['communities', false],
    ]);
    m.viz.setCommunities(undefined);
    expect(keys(m)).toEqual([['full-graph', true]]);
  });

  it('draws the modules alone, clustered, with a link per pair that is not an edge of the graph', () => {
    const m = opened();
    expect(shownIds(m)).toEqual(MODULES);
    expect(m.surface.links).toEqual([at('ma'), at('mb'), at('mb'), at('mc'), at('mc'), at('md')]);
    expect(MODULES.map((id) => m.surface.clusters[at(id)])).toEqual([0, 0, 1, 1]);
    expect(m.surface.clusters[at('f')]).toBeUndefined();
    expect(m.surface.linkColors).toHaveLength(12);
    const [inside, between] = m.surface.linkStrength;
    expect(between).toBeLessThan(inside ?? 0);
    expect(m.surface.config['linkColorInterpolateFromEndpoints']).toBe(false);
    expect(m.surface.starts).toEqual([1, 1]);
    expect(keys(m)).toEqual([
      ['full-graph', false],
      ['communities', true],
    ]);
  });

  it('gives back the graph as it was: its colours, links and physics', () => {
    const plain = mount();
    plain.viz.render(P5);
    const m = opened();
    m.legend.toggleLayer('full-graph');
    expect(shownIds(m)).toEqual([...order].toSorted());
    expect([m.surface.colors, m.surface.sizes, m.surface.links, m.surface.linkWidths]).toEqual([
      plain.surface.colors,
      plain.surface.sizes,
      plain.surface.links,
      plain.surface.linkWidths,
    ]);
    expect([m.surface.clusters, m.surface.linkColors, m.surface.linkStrength]).toEqual([
      [],
      [],
      [],
    ]);
    expect(m.surface.config).toEqual(GRAPH_VIEW_CONFIG);
    expect([m.legend.optionRows, m.labels.shown]).toEqual([[], []]);
    expect(keys(m)[0]).toEqual(['full-graph', true]);
  });

  it('is left by pressing it again', () => {
    const m = opened();
    m.legend.toggleLayer('communities');
    expect(shownIds(m)).toEqual([...order].toSorted());
  });

  it('shows modules though the graph view hides them, and they are still hidden after', () => {
    const m = mount();
    m.viz.render(P5);
    m.viz.setCommunities(MAP);
    m.legend.toggleNode('MODULE');
    m.legend.toggleLayer('communities');
    expect(shownIds(m)).toEqual(MODULES);
    m.legend.toggleLayer('communities');
    expect(shownIds(m).filter((id) => MODULES.includes(id))).toEqual([]);
  });

  it('hides a community from the legend without a new layout', () => {
    const m = opened();
    const key = m.legend.nodeRows[1]?.key ?? '';
    m.legend.toggleNode(key);
    expect(shownIds(m)).toEqual(['ma', 'mb']);
    expect(m.surface.links).toEqual([at('ma'), at('mb')]);
    expect(m.surface.starts).toEqual([1, 1]);
    m.legend.toggleRelationship('inside');
    expect(m.surface.links).toEqual([]);
  });

  it('narrows to one package', () => {
    const m = opened();
    m.legend.pressOption('scope:p');
    expect(shownIds(m)).toEqual(['ma', 'mb', 'mc']);
    expect(m.legend.texts('node')).toEqual(['No clear communities (3)']);
  });

  it('names the communities where they are, and follows a zoom', () => {
    const m = opened();
    expect(m.labels.shown.map(({ text }) => text)).toEqual(['x/a.ts', 'x/c.ts']);
    // Cluster n is at (n + 1, n + 1); the fake screen is twice as wide and three times as tall.
    const placed = [
      [2, 3],
      [4, 6],
    ];
    expect(m.labels.places).toEqual(placed);
    m.labels.places = [];
    m.events.onZoom();
    expect(m.labels.places).toEqual(placed);
  });

  it('a press on a name dims the others, and a second press stops', () => {
    const m = opened();
    const alpha = (id: string): number => m.surface.colors[at(id) * 4 + 3] ?? Number.NaN;
    m.labels.press(m.labels.shown[0]?.key ?? '');
    expect([alpha('ma'), alpha('mc') < 0.5]).toEqual([1, true]);
    expect(m.labels.shown.map(({ pressed }) => pressed)).toEqual([true, false]);
    m.labels.press(m.labels.shown[0]?.key ?? '');
    expect(alpha('mc')).toBe(1);
  });

  it('stays through a delta: a removed module takes its links, and a new file waits', () => {
    const m = opened();
    m.viz.applyDelta(delta({ removedNodeIds: ['mb'], addedNodes: [node('e', 'MODULE')] }));
    expect(shownIds(m)).toEqual(['ma', 'mc', 'md']);
    expect(m.surface.links).toEqual([at('mc'), at('md')]);
    expect(Number.isFinite(m.surface.positions[order.length * 2])).toBe(false);
  });

  it('settles, and never restarts, when newer communities arrive', () => {
    const m = opened();
    m.viz.setCommunities({ ...MAP, links: [[0, 1, 3]] });
    expect(m.surface.links).toEqual([at('ma'), at('mb')]);
    expect(m.surface.starts).toEqual([1, 1, 0.1]);
  });

  it('says which community a module is in, what a link is, and opens a module on a click', () => {
    const m = opened();
    m.events.onPointMouseOver(at('ma'), [1, 1]);
    expect(m.tooltip.shown?.text).toBe('MODULE: ma — x/a.ts');
    m.events.onLinkMouseOver(1);
    expect(m.tooltip.shown?.text).toBe('Between communities, weight 1: mb → mc');
    m.events.onPointClick(at('ma'));
    m.events.onPointClick(at('f'));
    expect(m.clicks.map(({ id }) => id)).toEqual(['ma']);
  });

  it('keeps its colours when the theme recolours the graph, and changes hue for a light page', () => {
    const m = opened();
    const before = m.surface.colors;
    m.viz.setNodeColors({ nodeColors: { MODULE: '#010203' }, defaultNodeColor: '#040506' });
    expect(m.surface.colors).toEqual(before);
    m.viz.setLight(true);
    expect(m.surface.colors).not.toEqual(before);
  });

  it('moves the names with the simulation, at most every 60 ms, and once more when it ends', () => {
    const m = opened();
    const movedBy = (event: () => void): boolean => {
      m.labels.places = [];
      event();
      return m.labels.places.length > 0;
    };
    m.setNow(1000);
    expect(movedBy(() => m.events.onSimulationTick())).toBe(true);
    m.setNow(1059);
    expect(movedBy(() => m.events.onSimulationTick())).toBe(false);
    m.setNow(1060);
    expect(movedBy(() => m.events.onSimulationTick())).toBe(true);
    expect(movedBy(() => m.events.onSimulationEnd())).toBe(true);
  });

  it('replaces a layer, which does not come back', () => {
    const m = mount();
    m.viz.render({ ...P5, edges: [...P5.edges, edge('ma', 'mb', 'CFG')] });
    m.viz.setCommunities(MAP);
    m.legend.toggleLayer('control-flow');
    m.legend.toggleLayer('communities');
    m.legend.toggleLayer('communities');
    expect(keys(m)[0]).toEqual(['full-graph', true]);
  });

  it('a layer replaces it', () => {
    const m = mount();
    m.viz.render({ ...P5, edges: [...P5.edges, edge('ma', 'mb', 'CFG')] });
    m.viz.setCommunities(MAP);
    m.legend.toggleLayer('communities');
    m.legend.toggleLayer('control-flow');
    expect(shownIds(m)).toEqual(['ma', 'mb']);
    expect(keys(m)).toEqual([
      ['full-graph', false],
      ['control-flow', true],
      ['communities', false],
    ]);
  });

  it('still reports the whole graph as drawn', () => {
    const m = opened();
    expect([m.viz.drawn().isDrawn('f'), m.viz.drawn().edgeCount]).toEqual([true, 3]);
  });
});
