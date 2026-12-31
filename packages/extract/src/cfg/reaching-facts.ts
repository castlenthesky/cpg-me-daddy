// SEAT (loop 15, sprint 15I): the facts that reach each node of one METHOD. See reaching-facts.property.test.ts.

import type { ExpandedCfg, FlowHook, MethodCfg, NodeFlow } from './types';

/** Where a definition is: a parameter (bound at METHOD entry), or a node of `MethodCfg.nodes`. */
export type FlowSource =
  | { readonly kind: 'param'; readonly name: string }
  | { readonly kind: 'node'; readonly index: number };

/** A fact of a name: a definition of it, or that the local may be unbound (decision 282). */
export type Fact = FlowSource | { readonly kind: 'unbound' };

export interface ReachingFacts {
  /** Whether the METHOD reaches the expanded node `copy`. */
  isReached(copy: number): boolean;
  /**
   * The facts of `name` that the `entry` (a FOR's alone) or the `steps` of the reached `copy` start with:
   * unbound first, then the parameter, then the nodes by index.
   */
  factsAt(copy: number, part: 'entry' | 'steps', name: string): readonly Fact[];
  /** How many times an edge's facts were worked out: a test counts it, for the cost of a function. */
  readonly evaluations: number;
}

/** SEAT */
export function reachingFacts(
  _cfg: MethodCfg,
  _expanded: ExpandedCfg,
  /** By the index of `cfg.nodes`. */
  _flows: readonly NodeFlow[],
  _locals: ReadonlySet<string>,
  _params: readonly string[],
  _handlerName: FlowHook['handlerName'],
): ReachingFacts {
  throw new Error('SEAT: sprint 15I');
}
