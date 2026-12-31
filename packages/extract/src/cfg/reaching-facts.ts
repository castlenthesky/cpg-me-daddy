// The facts that reach each node of one METHOD: the least fixpoint of the equations `reachingDefinitions`
// (dataflow.ts) states, which reads the definitions off it. Pure.

import { type Facts, factSets, NO_FACTS, union } from './facts';
import type {
  CfgEdge,
  CfgNode,
  ExpandedCfg,
  FlowEvent,
  FlowHook,
  MethodCfg,
  NodeFlow,
} from './types';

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

type Structure = Extract<CfgNode, { label: 'CONTROL_STRUCTURE' }>;

/** What an event does to the facts: the ones from `from` up to `to` go, and `fact` comes. */
interface Change {
  readonly kind: 'change';
  readonly from: number;
  readonly to: number;
  readonly fact: number;
}
type Step = Change | { readonly kind: 'raise'; readonly unbound?: Change } | undefined;

const isRaise = (event: FlowEvent): boolean => event.kind === 'raise';
const edgeKey = ({ from, to, kind }: CfgEdge): string => `${String(from)}\0${String(to)}\0${kind}`;

/** The positions in `steps` that a `next`, `true` or `false` edge of a node of this type cuts at. */
function normalCuts(
  type: string | undefined,
  kind: string,
  steps: readonly FlowEvent[],
  testRunsWhole: boolean,
): number[] {
  if (kind !== 'false' || testRunsWhole) return [steps.length];
  if (type === 'FOR') return [Math.max(steps.findIndex(isRaise), 0)];
  if (type === 'CATCH') return [Math.max(steps.findLastIndex(isRaise), 0)];
  if (type === 'CASE') {
    const firstDef = steps.findIndex((event) => event.kind === 'def');
    const lastDef = steps.findLastIndex((event) => event.kind === 'def');
    const cuts = [firstDef < 0 ? steps.length : firstDef];
    if (lastDef >= 0 && steps.slice(lastDef).some(isRaise)) cuts.push(steps.length);
    return cuts;
  }
  return [steps.length];
}

/** The nodes the METHOD (node 0) reaches, each before those it leads to but by a back edge. */
function reversePostorder(ways: readonly (readonly CfgEdge[])[]): number[] {
  const order: number[] = [];
  const seen = new Set([0]);
  const stack = [{ node: 0, next: 0 }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const edge = ways[top.node]?.[top.next];
    top.next += 1;
    if (edge === undefined) {
      order.push(top.node);
      stack.pop();
    } else if (!seen.has(edge.to)) {
      seen.add(edge.to);
      stack.push({ node: edge.to, next: 0 });
    }
  }
  return order.toReversed();
}

/**
 * REAL (loop 15, sprint 15I): the least fixpoint, by a worklist in reverse postorder: a node is worked out
 * again only when the facts it starts with have grown, so code with no loop costs one turn an edge. It
 * leans on one promise of facts.ts, that `union` gives its first set back when the second adds nothing.
 */
export function reachingFacts(
  cfg: MethodCfg,
  expanded: ExpandedCfg,
  /** By the index of `cfg.nodes`. */
  flows: readonly NodeFlow[],
  locals: ReadonlySet<string>,
  params: readonly string[],
  handlerName: FlowHook['handlerName'],
): ReachingFacts {
  const { origin } = expanded;

  // Every name's facts stand side by side: unbound, the parameter, then the nodes that define it by index.
  const definers = new Map<string, number[]>([...locals].map((name) => [name, []]));
  for (const [orig, { entry, steps }] of flows.entries()) {
    for (const event of [...entry, ...steps]) {
      const name =
        event.kind === 'raise' ? event.unbound : 'name' in event ? event.name : undefined;
      if (name === undefined) continue;
      const known = definers.get(name) ?? [];
      if (event.kind === 'def' && known.at(-1) !== orig) known.push(orig);
      definers.set(name, known);
    }
  }
  const facts: Fact[] = [];
  /** What unbinds each name: its first fact comes, and all of them go. */
  const unbinds = new Map<string, Change>();
  const factOf = new Map<string, number>();
  for (const [name, nodes] of definers) {
    const from = facts.length;
    facts.push({ kind: 'unbound' }, { kind: 'param', name });
    for (const index of nodes) {
      factOf.set(`${String(index)}\0${name}`, facts.length);
      facts.push({ kind: 'node', index });
    }
    unbinds.set(name, { kind: 'change', from, to: facts.length, fact: from });
  }
  const sets = factSets(facts.length);

  const stepsOf = (orig: number, events: readonly FlowEvent[]): Step[] =>
    events.map((event) => {
      if (event.kind === 'use' || event.kind === 'call') return undefined;
      const all = unbinds.get(event.kind === 'raise' ? (event.unbound ?? '') : event.name);
      if (event.kind === 'raise') {
        return { kind: 'raise', ...(all === undefined ? {} : { unbound: all }) };
      }
      const fact = factOf.get(`${String(orig)}\0${event.name}`);
      if (event.kind === 'kill' || all === undefined || fact === undefined) return all;
      return { ...all, fact, to: event.definite ? all.to : all.from };
    });
  const changed = (set: Facts, { from, to, fact }: Change): Facts =>
    union(sets.without(set, from, to), sets.only(fact));
  /** The facts before each of `steps`, and after the last. */
  const statesFrom = (set: Facts, steps: readonly Step[]): Facts[] => {
    const states = [set];
    let state = set;
    for (const step of steps) {
      if (step?.kind === 'change') state = changed(state, step);
      states.push(state);
    }
    return states;
  };
  /** What an exception edge carries: the states before each raise, from the step `start` on. */
  const raisedIn = (states: readonly Facts[], steps: readonly Step[], start: number): Facts => {
    let out = NO_FACTS;
    for (const [position, step] of steps.entries()) {
      const state = states[position];
      if (step?.kind !== 'raise' || position < start || state === undefined) continue;
      const { unbound: name } = step;
      if (name === undefined) out = union(out, state);
      // It can only be loading or deleting that local while it is unbound: no definition of it.
      else if (sets.within(state, name.from, name.from + 1).length > 0) {
        out = union(out, sets.without(state, name.from + 1, name.to));
      }
    }
    return out;
  };

  // The CATCH around each node, the innermost: the nodes stand by their headers' starts, so one pass finds it.
  const ends = cfg.nodes.map((node) => ('header' in node ? node.header.node.endIndex : Infinity));
  const starts = cfg.nodes.map((node) => ('header' in node ? node.header.node.startIndex : -1));
  const isWithin = (inner: number, outer: number): boolean =>
    inner !== outer &&
    (starts[inner] ?? 0) >= (starts[outer] ?? 0) &&
    (ends[inner] ?? 0) <= (ends[outer] ?? 0);
  const holders: (number | undefined)[] = [];
  let open: number | undefined;
  for (const [index, node] of cfg.nodes.entries()) {
    while (open !== undefined && !isWithin(index, open)) open = holders[open];
    holders.push(open);
    if (node.label === 'CONTROL_STRUCTURE' && node.type === 'CATCH') open = index;
  }
  /** What the ways out of the handlers that hold `from` and not `to` unbind. */
  const leaving = (from: number, to: number): Change[] => {
    const left: Change[] = [];
    for (let at = holders[from]; at !== undefined && !isWithin(to, at); at = holders[at]) {
      const node = cfg.nodes[at];
      const name =
        node !== undefined && 'header' in node ? handlerName(node.header.node) : undefined;
      const unbind = name !== undefined && locals.has(name) ? unbinds.get(name) : undefined;
      if (unbind !== undefined) left.push(unbind);
    }
    return left;
  };

  const structureOf = (orig: number): Structure | undefined => {
    const node = cfg.nodes[orig];
    return node?.label === 'CONTROL_STRUCTURE' ? node : undefined;
  };
  const onward = new Set((expanded.onward ?? []).map(edgeKey));
  const plans = flows.map(({ entry, steps }, orig) => {
    const node = structureOf(orig);
    return {
      type: node?.type,
      entry: stepsOf(orig, entry),
      steps: stepsOf(orig, steps),
      // Its header does not raise (`while True`): its exception out takes BACK, not IN (L5b).
      isQuiet: node?.type === 'WHILE' && !node.header.raises,
      // U11.5: a classic FOR's and a switch CASE's test ran whole before its false edge.
      testRunsWhole:
        (node?.type === 'FOR' && node.forKind === 'classic') || node?.inSwitch === true,
    };
  });
  const edges: CfgEdge[][] = origin.map(() => []);
  for (const edge of expanded.edges) edges[edge.from]?.push(edge);
  const ways = edges.map((out) =>
    out.map((edge) => {
      const from = origin[edge.from] ?? 0;
      const to = origin[edge.to] ?? 0;
      const [plan, target] = [plans[from], plans[to]];
      const { steps, onward: protectedFrom = 0 } = flows[from] ?? { steps: [] };
      const isBack = isWithin(from, to);
      return {
        ...edge,
        start: onward.has(edgeKey(edge)) ? protectedFrom : 0,
        cuts:
          edge.kind === 'exception'
            ? []
            : normalCuts(plan?.type, edge.kind, steps, plan?.testRunsWhole === true),
        leaves: leaving(from, to),
        isEntry: target?.type === 'FOR' && !isBack,
        isBackJump: target?.isQuiet === true && isBack,
      };
    }),
  );

  const order = reversePostorder(edges);
  const inOf: Facts[] = origin.map(() => NO_FACTS);
  const entryOf: Facts[] = origin.map(() => NO_FACTS);
  const backOf: Facts[] = origin.map(() => NO_FACTS);
  let atStart = NO_FACTS;
  for (const name of locals) {
    const first = unbinds.get(name)?.from ?? 0;
    atStart = union(atStart, sets.only(first));
  }
  for (const name of params) {
    const all = locals.has(name) ? unbinds.get(name) : undefined;
    if (all !== undefined) atStart = changed(atStart, { ...all, fact: all.from + 1 });
  }

  // Each node once, in order, then again only those whose facts grew since: a loop's, by its back edges.
  let evaluations = 0;
  const waiting = new Set(order);
  while (waiting.size > 0) {
    for (const x of order) {
      if (!waiting.delete(x)) continue;
      const plan = plans[origin[x] ?? 0];
      if (plan === undefined) continue;
      const entered = statesFrom(entryOf[x] ?? NO_FACTS, plan.entry);
      if (plan.type === 'FOR') inOf[x] = union(inOf[x] ?? NO_FACTS, entered.at(-1) ?? NO_FACTS);
      const states = statesFrom(inOf[x] ?? NO_FACTS, plan.steps);
      const grow = (sums: Facts[], to: number, more: Facts): void => {
        const known = sums[to] ?? NO_FACTS;
        const sum = union(known, more);
        if (sum === known) return;
        sums[to] = sum;
        waiting.add(to);
      };
      for (const way of ways[x] ?? []) {
        evaluations += 1;
        let out = x === 0 ? atStart : NO_FACTS;
        for (const cut of x === 0 ? [] : way.cuts) out = union(out, states[cut] ?? NO_FACTS);
        if (x !== 0 && way.kind === 'exception') {
          const from = plan.isQuiet ? statesFrom(backOf[x] ?? NO_FACTS, plan.steps) : states;
          out = union(raisedIn(from, plan.steps, way.start), raisedIn(entered, plan.entry, 0));
        }
        // Only an edge that carries a state: an empty one is a way no execution takes.
        if (out !== NO_FACTS) for (const left of way.leaves) out = changed(out, left);
        if (way.isBackJump) grow(backOf, way.to, out);
        grow(way.isEntry ? entryOf : inOf, way.to, out);
      }
    }
  }

  const reached = new Set(order);
  return {
    isReached: (copy) => reached.has(copy),
    factsAt: (copy, part, name) => {
      const all = unbinds.get(name);
      const set = (part === 'entry' ? entryOf : inOf)[copy];
      if (all === undefined || set === undefined) return [];
      return sets.within(set, all.from, all.to).flatMap((fact) => facts[fact] ?? []);
    },
    evaluations,
  };
}
