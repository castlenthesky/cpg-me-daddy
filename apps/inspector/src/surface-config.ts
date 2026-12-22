// REAL (U2b.1 part 2b, BMO-35): the cosmos.gl config from 21754b4:packages/graph-visualizer/src/visualizer.ts
// (the constructor's `new Graph(container, { ... })`).

import type { GraphConfig } from '@cosmos.gl/graph' with { 'resolution-mode': 'import' };
import { LINK_DISTANCE, SPACE_SIZE } from './layout';
import { DEFAULT_LINK_COLOR_HEX } from './node-types';
import type { SurfaceEvents } from './visualizer';

/** Colours the page reads from its own computed style (controller decision 14). */
export interface PageColours {
  /** The canvas background: the body's computed background-color. */
  readonly background: string;
  /** The hovered point's ring and the hovered link: the body's computed color. */
  readonly hover: string;
}

/** Whether a computed `rgb(...)` colour is nearer white than black; false for one that is not in that form. */
export function isLight(colour: string): boolean {
  const [r, g, b] = (/^rgba?\(([^)]*)\)$/.exec(colour)?.[1] ?? '').split(',').map(Number);
  if (r === undefined || g === undefined || b === undefined) return false;
  return 0.299 * r + 0.587 * g + 0.114 * b > 127;
}

/**
 * The config fields that follow the page's colours, for setConfigPartial when a theme arrives
 * (controller decision 32). graphConfig uses them too, so the two cannot drift apart.
 */
export function colourConfig(
  colours: PageColours,
): Pick<GraphConfig, 'backgroundColor' | 'hoveredPointRingColor' | 'hoveredLinkColor'> {
  return {
    backgroundColor: colours.background,
    hoveredPointRingColor: colours.hover,
    hoveredLinkColor: colours.hover,
  };
}

/** What differs between the graph's own edges and the communities view. */
export const GRAPH_VIEW_CONFIG = {
  // Each link's RGB is interpolated from its two endpoint points' own colours (set via setPointColors)
  // instead of a flat per-link colour: a directory-to-directory edge reads as solid directory orange, a
  // directory-to-file edge fades from orange to blue. linkDefaultColor still supplies the alpha channel
  // (and the RGB fallback for an untyped point).
  linkColorInterpolateFromEndpoints: true,
  // cosmos.gl's defaults: a link fades as it gets longer.
  linkVisibilityMinTransparency: 0.25,
  simulationCluster: 0.1,
  simulationLinkDistance: LINK_DISTANCE,
} satisfies GraphConfig;

/** The communities view gives each link its own colour, and pulls each module to its community's place. */
export const COMMUNITY_VIEW_CONFIG = {
  linkColorInterpolateFromEndpoints: false,
  // The long links are the ones between communities: they stay visible.
  linkVisibilityMinTransparency: 0.8,
  simulationCluster: 0.15,
  simulationLinkDistance: LINK_DISTANCE * 3,
} satisfies GraphConfig;

/**
 * The config the page constructs cosmos.gl's Graph with: the archive's physics, sizing and hover
 * settings, with the visualizer's `events` as the callbacks and `colours` for the canvas and the
 * hover highlight, so the picture follows light or dark mode (controller decision 14). Node and link
 * colours stay the registry palette (stop-list 45).
 */
export function graphConfig(events: SurfaceEvents, colours: PageColours): GraphConfig {
  return {
    ...colourConfig(colours),
    spaceSize: SPACE_SIZE,
    randomSeed: 'cpg-me-daddy',
    // We frame the camera ourselves once real data exists (see GraphVisualizer.render's
    // fitViewByPointPositions) — fitViewOnInit would instead frame the empty canvas at init.
    fitViewOnInit: false,
    pointDefaultSize: 8,
    linkDefaultColor: DEFAULT_LINK_COLOR_HEX,
    ...GRAPH_VIEW_CONFIG,
    // Only a layer's links have arrows (layers.ts); at 1 they are too small to read a direction from.
    linkArrowsSizeScale: 1.5,
    // The seed layout (see layout.ts) is already centred on spaceSize/2 — cosmos.gl's gravity
    // target — so gravity only needs to gently compact the tree, not haul it in from a corner.
    simulationGravity: 0.15,
    // Higher than the 1.0 default so the physics visibly reshapes the jittered seed (unconnected
    // branches pushing apart into organic clusters) instead of barely moving it.
    simulationRepulsion: 1.4,
    // Dense sibling clusters (many points with no link between them, all pulled toward the same
    // parent) settle by pushing apart on contact instead of relying solely on many-body repulsion
    // to keep them separated.
    simulationCollision: 0.5,
    // Damps residual oscillation faster than the 0.85 default, working with simulationDecay below
    // to settle without overshooting.
    simulationFriction: 0.8,
    // Alpha decays as e^(-6.9 * tick / simulationDecay), so this settles in ~10s at 60fps — long
    // enough to actually see the layout reshape, well short of the 5000 default's ~83s.
    simulationDecay: 600,
    renderHoveredPointRing: true,
    hoveredPointCursor: 'pointer',
    hoveredLinkCursor: 'pointer',
    hoveredLinkWidthIncrease: 2,
    // Spreads the visualizer's eight callbacks, including onPointClick (never the canvas-wide
    // onClick, which also fires on empty canvas clicks with an undefined index).
    ...events,
  };
}
