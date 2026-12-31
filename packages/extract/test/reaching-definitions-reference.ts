// The reaching definitions as they were worked out before loop 15 (sprint 15I): every edge in every round,
// with a fresh set of strings for each. Slow (it grew with the cube of a function), and short enough to
// check against the contract in src/cfg/dataflow.ts by eye: the property test holds the new one to it.
import { expandFinally } from '../src/cfg/build';
import type { FlowInput, ReachingDefinition } from '../src/cfg/dataflow';
import type { CfgEdge, FlowEvent, NodeFlow } from '../src/cfg/types';

type FlowSource = ReachingDefinition['from'];
type FlowReader = ReachingDefinition['to'];

const NO_FLOW: NodeFlow = { entry: [], steps: [], deferred: [] };

// A fact is a string: `p\0name` (a parameter's definition), `n\0index\0name` (a node's, by original
// index) or `u\0name` (the local may be unbound there, decision 282).
const paramKey = (name: string): string => `p\0${name}`;
const nodeKey = (index: number, name: string): string => `n\0${String(index)}\0${name}`;
const unboundKey = (name: string): string => `u\0${name}`;
const factName = (fact: string): string => fact.slice(fact.lastIndexOf('\0') + 1);

/** `facts` after the first `position` events of node `orig`: the contract's `transfer`. */
function apply(
  orig: number,
  events: readonly FlowEvent[],
  position: number,
  facts: ReadonlySet<string>,
): Set<string> {
  const state = new Set(facts);
  const drop = (name: string): void => {
    for (const fact of state) if (factName(fact) === name) state.delete(fact);
  };
  for (const [index, event] of events.entries()) {
    if (index >= position) break;
    if (event.kind === 'def') {
      if (event.definite) drop(event.name);
      state.add(nodeKey(orig, event.name));
    } else if (event.kind === 'kill') {
      drop(event.name);
      state.add(unboundKey(event.name));
    }
  }
  return state;
}

const edgeKey = (edge: CfgEdge): string => `${String(edge.from)}\0${String(edge.to)}\0${edge.kind}`;

/** The states the exception edge carries, one per `raise` of `events` (decisions 274 and 282). */
function exceptionCuts(
  orig: number,
  events: readonly FlowEvent[],
  facts: ReadonlySet<string>,
  start = 0,
): Set<string>[] {
  const cuts: Set<string>[] = [];
  events.forEach((event, position) => {
    if (event.kind !== 'raise' || position < start) return;
    const state = apply(orig, events, position, facts);
    if (event.unbound === undefined) {
      cuts.push(state);
    } else if (state.has(unboundKey(event.unbound))) {
      // It can only be loading or deleting that local while it is unbound: no definition of it.
      for (const fact of state) {
        if (factName(fact) === event.unbound && fact !== unboundKey(event.unbound)) {
          state.delete(fact);
        }
      }
      cuts.push(state);
    }
  });
  return cuts;
}

/** The positions in `steps` that a `next`, `true` or `false` edge of a node of this type cuts at. */
function normalCuts(
  type: string | undefined,
  kind: string,
  steps: readonly FlowEvent[],
  testRunsWhole: boolean,
): number[] {
  if (kind !== 'false' || testRunsWhole) return [steps.length];
  if (type === 'FOR')
    return [
      Math.max(
        steps.findIndex((event) => event.kind === 'raise'),
        0,
      ),
    ];
  if (type === 'CATCH')
    return [
      Math.max(
        steps.findLastIndex((event) => event.kind === 'raise'),
        0,
      ),
    ];
  if (type === 'CASE') {
    const firstDef = steps.findIndex((event) => event.kind === 'def');
    const lastDef = steps.findLastIndex((event) => event.kind === 'def');
    const cuts = [firstDef < 0 ? steps.length : firstDef];
    if (lastDef >= 0 && steps.slice(lastDef).some((event) => event.kind === 'raise')) {
      cuts.push(steps.length);
    }
    return cuts;
  }
  return [steps.length];
}

/** The old analysis: what it finds, and the facts IN and ENTRY of each expanded node the METHOD reaches. */
export function referenceDefinitions(input: FlowInput):
  | {
      readonly found: readonly ReachingDefinition[];
      readonly facts: readonly {
        readonly copy: number;
        readonly steps: ReadonlySet<string>;
        readonly entry: ReadonlySet<string>;
      }[];
    }
  | undefined {
  const { cfg, flow: hook } = input;
  const locals = hook.locals(input.definition);
  if (locals === undefined) return undefined;
  const expanded = expandFinally(input.body, input.statements, cfg);
  if (expanded === undefined) return undefined;

  // Events per original node index.
  const flows: NodeFlow[] = cfg.nodes.map((node, index) =>
    index < 2 || !('header' in node) ? NO_FLOW : hook.flow(node.header.node, locals),
  );
  const flowOf = (orig: number): NodeFlow => flows[orig] ?? NO_FLOW;
  const count = expanded.origin.length;
  const origin = (x: number): number => expanded.origin[x] ?? 0;

  const within = (inner: number, outer: number): boolean => {
    const a = cfg.nodes[inner];
    const b = cfg.nodes[outer];
    if (a === undefined || b === undefined || !('header' in a) || !('header' in b)) return false;
    return (
      a.header.node.startIndex >= b.header.node.startIndex &&
      a.header.node.endIndex <= b.header.node.endIndex
    );
  };
  const typeOf = (orig: number): string | undefined => {
    const node = cfg.nodes[orig];
    return node?.label === 'CONTROL_STRUCTURE' ? node.type : undefined;
  };

  // Handlers: the name a CATCH unbinds on the way out of its body, and which nodes are its body.
  const handlerNames = new Set<string>();
  const handlers: { readonly name: string; readonly body: readonly boolean[] }[] = [];
  cfg.nodes.forEach((node, catchIndex) => {
    if (node.label !== 'CONTROL_STRUCTURE' || node.type !== 'CATCH') return;
    const name = hook.handlerName(node.header.node);
    if (name === undefined) return;
    handlerNames.add(name);
    if (!locals.has(name)) return;
    handlers.push({
      name,
      body: cfg.nodes.map((_, index) => index !== catchIndex && within(index, catchIndex)),
    });
  });

  // The METHOD's out: its parameters, and every other local unbound.
  const methodOut = new Set<string>();
  for (const name of locals)
    methodOut.add(input.params.includes(name) ? paramKey(name) : unboundKey(name));

  const outEdges: CfgEdge[][] = Array.from({ length: count }, () => []);
  for (const edge of expanded.edges) outEdges[edge.from]?.push(edge);
  const isBackEdge = (edge: CfgEdge): boolean => {
    const target = origin(edge.to);
    const source = origin(edge.from);
    return typeOf(target) === 'FOR' && source !== target && within(source, target);
  };

  // A WHILE whose header does not raise: its exception out takes BACK, not IN (L5b).
  const isQuietWhile = (orig: number): boolean => {
    const node = cfg.nodes[orig];
    return node?.label === 'CONTROL_STRUCTURE' && node.type === 'WHILE' && !node.header.raises;
  };
  const onwardKeys = new Set((expanded.onward ?? []).map(edgeKey));
  const reached = new Set<number>([0]);
  for (const stack = [0]; stack.length > 0;) {
    const at = stack.pop() ?? 0;
    for (const edge of outEdges[at] ?? []) {
      if (reached.has(edge.to)) continue;
      reached.add(edge.to);
      stack.push(edge.to);
    }
  }
  const isBackJump = (edge: CfgEdge): boolean => {
    const target = origin(edge.to);
    const source = origin(edge.from);
    return (
      isQuietWhile(target) && source !== target && within(source, target) && reached.has(edge.from)
    );
  };

  const edgeOut = (
    edge: CfgEdge,
    inSets: Set<string>[],
    entrySets: Set<string>[],
    backSets: Set<string>[],
  ): Set<string> => {
    const orig = origin(edge.from);
    const result = new Set<string>();
    if (!reached.has(edge.from)) return result;
    const add = (facts: Set<string>): void => {
      for (const fact of facts) result.add(fact);
    };
    if (edge.from === 0) {
      add(methodOut);
    } else {
      const { entry, steps } = flowOf(orig);
      const incoming = inSets[edge.from] ?? new Set<string>();
      const type = typeOf(orig);
      if (edge.kind === 'exception') {
        const quiet = isQuietWhile(orig);
        const start = onwardKeys.has(edgeKey(edge)) ? (flowOf(orig).onward ?? 0) : 0;
        const base = quiet ? (backSets[edge.from] ?? new Set<string>()) : incoming;
        for (const set of exceptionCuts(orig, steps, base, start)) add(set);
        if (type === 'FOR') {
          for (const set of exceptionCuts(orig, entry, entrySets[edge.from] ?? new Set<string>()))
            add(set);
        }
      } else {
        const node = cfg.nodes[orig];
        // U11.5: a classic FOR's and a switch CASE's test ran whole before its false edge.
        const testRunsWhole =
          node?.label === 'CONTROL_STRUCTURE' &&
          ((node.type === 'FOR' && node.forKind === 'classic') || node.inSwitch === true);
        for (const position of normalCuts(type, edge.kind, steps, testRunsWhole))
          add(apply(orig, steps, position, incoming));
      }
    }
    const to = origin(edge.to);
    for (const handler of handlers) {
      // Only an edge that carries a state: an empty one is a way no execution takes.
      if (result.size > 0 && handler.body[orig] && !handler.body[to]) {
        for (const fact of result) if (factName(fact) === handler.name) result.delete(fact);
        result.add(unboundKey(handler.name));
      }
    }
    return result;
  };

  // The least fixpoint of IN (and ENTRY of a FOR).
  let inSets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  let entrySets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  let backSets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  for (let changed = true; changed;) {
    changed = false;
    const nextIn: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    const nextEntry: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    const nextBack: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    for (let x = 0; x < count; x += 1) {
      for (const edge of outEdges[x] ?? []) {
        const out = edgeOut(edge, inSets, entrySets, backSets);
        if (isBackJump(edge)) for (const fact of out) nextBack[edge.to]?.add(fact);
        const isFor = typeOf(origin(edge.to)) === 'FOR';
        const target = isFor && !isBackEdge(edge) ? nextEntry[edge.to] : nextIn[edge.to];
        for (const fact of out) target?.add(fact);
      }
    }
    for (let x = 0; x < count; x += 1) {
      if (typeOf(origin(x)) !== 'FOR') continue;
      const { entry } = flowOf(origin(x));
      const entered = apply(origin(x), entry, entry.length, nextEntry[x] ?? new Set<string>());
      for (const fact of entered) nextIn[x]?.add(fact);
    }
    for (let x = 0; x < count; x += 1) {
      if (
        nextIn[x]?.size !== inSets[x]?.size ||
        nextEntry[x]?.size !== entrySets[x]?.size ||
        nextBack[x]?.size !== backSets[x]?.size
      ) {
        changed = true;
      }
    }
    inSets = nextIn;
    entrySets = nextEntry;
    backSets = nextBack;
  }

  // Reads.
  const found = new Map<
    string,
    ReachingDefinition & { readonly order: readonly (number | string)[] }
  >();
  const record = (fact: string, to: FlowReader, variable: string, readerOrder: number[]): void => {
    const from: FlowSource = fact.startsWith('p\0')
      ? { kind: 'param', name: variable }
      : { kind: 'node', index: Number(fact.split('\0')[1]) };
    const key = `${fact}\0${readerOrder.join(',')}\0${variable}`;
    if (found.has(key)) return;
    const sourceOrder = from.kind === 'param' ? input.params.indexOf(from.name) : from.index;
    found.set(key, {
      from,
      to,
      variable,
      order: [...readerOrder, from.kind === 'param' ? 0 : 1, sourceOrder, variable],
    });
  };
  const readPart = (
    orig: number,
    events: readonly FlowEvent[],
    facts: ReadonlySet<string>,
  ): void => {
    const satisfied = new Set<string>();
    const read = (name: string, to: FlowReader, readerOrder: number[]): void => {
      if (satisfied.has(name)) return;
      for (const fact of facts) {
        if (!fact.startsWith('u\0') && factName(fact) === name) record(fact, to, name, readerOrder);
      }
    };
    for (const event of events) {
      if (event.kind === 'use') {
        read(event.name, { kind: 'node', index: orig }, [0, orig]);
      } else if (event.kind === 'call') {
        for (const name of new Set(event.args)) {
          if (!locals.has(name)) continue;
          read(name, { kind: 'call', index: orig, call: event.call }, [
            1,
            orig,
            event.call.startIndex,
            event.call.endIndex,
          ]);
        }
      } else if ((event.kind === 'def' && event.definite) || event.kind === 'kill') {
        satisfied.add(event.name);
      }
    }
  };
  for (let x = 0; x < count; x += 1) {
    const orig = origin(x);
    if (orig < 2 || !reached.has(x)) continue;
    const { entry, steps } = flowOf(orig);
    if (typeOf(orig) === 'FOR') readPart(orig, entry, entrySets[x] ?? new Set<string>());
    readPart(orig, steps, inSets[x] ?? new Set<string>());
  }

  // Deferred calls (Option B).
  const defCount = new Map<string, number>();
  const defSite = new Map<string, string>();
  // The original index of a name's last definition node; -1 for a parameter.
  const defOrig = new Map<string, number>();
  const reachedOrig = new Set<number>();
  for (const x of reached) reachedOrig.add(origin(x));
  const killed = new Set<string>();
  for (const name of input.params) {
    if (!locals.has(name)) continue;
    defCount.set(name, (defCount.get(name) ?? 0) + 1);
    defSite.set(name, paramKey(name));
    defOrig.set(name, -1);
  }
  flows.forEach((nodeFlow, orig) => {
    for (const event of [...nodeFlow.entry, ...nodeFlow.steps]) {
      if (event.kind === 'def') {
        defCount.set(event.name, (defCount.get(event.name) ?? 0) + 1);
        defSite.set(event.name, nodeKey(orig, event.name));
        defOrig.set(event.name, orig);
      } else if (event.kind === 'kill') {
        killed.add(event.name);
      }
    }
  });
  for (const [nodeOrig, nodeFlow] of flows.entries()) {
    if (!reachedOrig.has(nodeOrig)) continue;
    for (const deferred of nodeFlow.deferred) {
      for (const name of new Set(deferred.args)) {
        const site = defSite.get(name);
        if (site === undefined || defCount.get(name) !== 1) continue;
        const defAt = defOrig.get(name) ?? -1;
        if (defAt >= 0 && !reachedOrig.has(defAt)) continue;
        if (killed.has(name) || handlerNames.has(name)) continue;
        record(site, { kind: 'deferred', call: deferred.call }, name, [
          2,
          deferred.call.startIndex,
          deferred.call.endIndex,
        ]);
      }
    }
  }

  const list = [...found.values()]
    .toSorted((a, b) => {
      for (let i = 0; i < a.order.length; i += 1) {
        const left = a.order[i] ?? '';
        const right = b.order[i] ?? '';
        if (left !== right) return left < right ? -1 : 1;
      }
      return 0;
    })
    .map(({ from, to, variable }) => ({ from, to, variable }));
  const facts = [...reached]
    .toSorted((a, b) => a - b)
    .map((copy) => ({
      copy,
      steps: inSets[copy] ?? new Set(),
      entry: entrySets[copy] ?? new Set(),
    }));
  return { found: list, facts };
}
