// The rows of an adapter's CoverageManifest (C-EXTRACT I13): one frozen Disposition or ConstructGap
// each. python.ts, typescript.ts and javascript.ts build their tables with these.

import type { ConstructGap, Disposition } from './contract';

/** The adapter emits the label or edge from these grammar node types. */
export const emits = (...fromNodeTypes: readonly string[]): Disposition =>
  Object.freeze({ state: 'emits', fromNodeTypes: Object.freeze([...fromNodeTypes]) });

/** Another tier or pass writes it. */
export const notMine = (
  owner: 'filesystem-tier' | 'resolve-pass' | 'analysis-pass' | 'manifest-pass' | 'meta',
): Disposition => Object.freeze({ state: 'not-mine', owner });

/** The language has it and the adapter does not emit it yet. */
export const declaredNotEmitted = (reason: string, trackingId: string): Disposition =>
  Object.freeze({ state: 'declared-not-emitted', reason, trackingId });

/** One construct the adapter reads and does not emit, under a label it does. */
export const gap = (
  construct: string,
  nodeTypes: readonly string[],
  reason: string,
  trackingId = 'BMO-45',
): ConstructGap =>
  Object.freeze({ construct, nodeTypes: Object.freeze([...nodeTypes]), reason, trackingId });
