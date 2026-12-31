// The facts that reach each node, and the edges read off them, against the old analysis kept in
// test/reaching-definitions-reference.ts (loop 15, sprint 15I, decisions 759 and 760): the same facts at
// every node the METHOD reaches, and the same edges in the same order. Two kinds of graph: a random Python
// function through the real builder (finally copies, handlers that unbind their name, a with's way on), and
// a random graph no program makes (any edge between any nodes, any event). The cost is a count of the edges
// worked out, never seconds.
import * as fc from 'fast-check';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { referenceDefinitions } from '../../test/reaching-definitions-reference';
import type { SyntaxNode } from '../contract';
import { parameterNames, pythonStatements } from '../python';
import { pythonFlow } from '../python-flow';
import { buildMethodCfg, expandFinally } from './build';
import { type FlowInput, reachingDefinitions } from './dataflow';
import { type Fact, type ReachingFacts, reachingFacts } from './reaching-facts';
import type {
  CfgEdge,
  CfgNode,
  ExpandedCfg,
  FlowEvent,
  FlowHook,
  MethodCfg,
  NodeFlow,
} from './types';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
const PATH = 'main.py';
beforeAll(async () => {
  const python = isWorkspacePath(PATH) ? registry.languageForPath(PATH) : undefined;
  if (python !== undefined) await service.ensureReady([python]);
});
afterAll(() => service.dispose());

/** The analysis' input for the one function `source` holds. */
async function withFunction<T>(source: string, use: (input: FlowInput) => T): Promise<T> {
  if (!isWorkspacePath(PATH)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const { root } = parsed.handle;
    const definition = root.namedChildren.find((node) => node.type === 'function_definition');
    const body = definition?.childForFieldName('body') ?? null;
    if (root.hasError === true || definition === undefined || body === null) {
      throw new Error(`not a function:\n${source}`);
    }
    const cfg = buildMethodCfg(body, pythonStatements);
    if (cfg === undefined) throw new Error(`no CFG:\n${source}`);
    const params = parameterNames(definition.childForFieldName('parameters'));
    return use({
      definition,
      body,
      statements: pythonStatements,
      flow: pythonFlow,
      cfg,
      params,
    });
  } finally {
    parsed.handle.release();
  }
}

interface Solved {
  readonly expanded: ExpandedCfg;
  readonly names: readonly string[];
  readonly facts: ReachingFacts;
}

function solve(input: FlowInput): Solved {
  const { cfg, flow } = input;
  const locals = flow.locals(input.definition);
  const expanded = expandFinally(input.body, input.statements, cfg);
  if (locals === undefined || expanded === undefined) throw new Error('no analysis');
  const flows: NodeFlow[] = cfg.nodes.map((node) =>
    'header' in node ? flow.flow(node.header.node, locals) : { entry: [], steps: [], deferred: [] },
  );
  const facts = reachingFacts(cfg, expanded, flows, locals, input.params, (clause) =>
    flow.handlerName(clause),
  );
  const bound = flows.flatMap(({ entry, steps }) =>
    [...entry, ...steps].flatMap((event) => ('name' in event ? [event.name] : [])),
  );
  return { expanded, names: [...new Set([...locals, ...bound])], facts };
}

/** A fact as the reference writes it. */
const spelled = (name: string, fact: Fact): string =>
  fact.kind === 'node'
    ? `n\0${String(fact.index)}\0${name}`
    : `${fact.kind === 'param' ? 'p' : 'u'}\0${name}`;

/** Holds the new analysis to the old one on `input`: the facts at every node reached, then the edges. */
function agree(input: FlowInput): Solved {
  const solved = solve(input);
  const old = referenceDefinitions(input);
  if (old === undefined) throw new Error('the reference has no analysis');
  const at = (copy: number, part: 'entry' | 'steps'): string[] =>
    solved.names
      .flatMap((name) => solved.facts.factsAt(copy, part, name).map((fact) => spelled(name, fact)))
      .toSorted();
  const reached = solved.expanded.origin.flatMap((_, copy) =>
    solved.facts.isReached(copy) ? [copy] : [],
  );
  expect(
    reached.map((copy) => ({ copy, steps: at(copy, 'steps'), entry: at(copy, 'entry') })),
  ).toEqual(
    old.facts.map(({ copy, steps, entry }) => ({
      copy,
      steps: [...steps].toSorted(),
      entry: [...entry].toSorted(),
    })),
  );
  expect(reachingDefinitions(input)).toEqual(old.found);
  return solved;
}

/** How many of the graphs had each shape: a property nothing exercised would hold of nothing. */
class Shapes {
  readonly #counts = new Map<string, number>();
  add(cfg: MethodCfg, { expanded, facts }: Solved): void {
    const structures = new Set(
      cfg.nodes.flatMap((node) => (node.label === 'CONTROL_STRUCTURE' ? [node.type] : [])),
    );
    const order = new Map<number, number>();
    const isLoop = (edge: CfgEdge): boolean => {
      // A walk from the edge's end that comes back to its start.
      const seen = new Set([edge.to]);
      for (const node of seen) {
        for (const next of expanded.edges) if (next.from === node) seen.add(next.to);
      }
      return seen.has(edge.from);
    };
    for (const orig of expanded.origin) order.set(orig, (order.get(orig) ?? 0) + 1);
    const has: Record<string, boolean> = {
      loop: expanded.edges.some(isLoop),
      finally: structures.has('FINALLY'),
      'finally copied': [...order.values()].some((copies) => copies > 1),
      unreachable: expanded.origin.some((_, copy) => !facts.isReached(copy)),
      handler: structures.has('CATCH'),
      break: structures.has('BREAK'),
      with: structures.has('WITH'),
      'way on': expanded.onward !== undefined,
      match: structures.has('CASE'),
    };
    for (const [shape, is] of Object.entries(has)) {
      this.#counts.set(shape, (this.#counts.get(shape) ?? 0) + (is ? 1 : 0));
    }
  }
  of(...shapes: string[]): Record<string, number> {
    return Object.fromEntries(shapes.map((shape) => [shape, this.#counts.get(shape) ?? 0]));
  }
}

// A random function body: lines without their indent, nested by `block`.
type Lines = readonly string[];
const name = fc.constantFrom('a', 'b', 'c', 'd');
const indented = (lines: Lines): Lines => lines.map((line) => `    ${line}`);
const simple: fc.Arbitrary<Lines> = fc
  .tuple(
    fc.constantFrom(
      (x: string, y: string) => `${x} = ${y}`,
      (x: string, y: string) => `${x} = g(${y})`,
      (x: string, y: string) => `${x} = 1; g(${y})`,
      (x: string, y: string) => `del ${x}; ${y} = 1`,
      (x: string, y: string) => `g(${x}, (${y} := 1), ${y})`,
      (x: string, y: string) => `${x} and (${y} := g())`,
      (x: string, y: string) => `${x}, ${y} = g()`,
      (x: string, y: string) => `${x} += ${y}`,
      (x: string, y: string) => `h = lambda: g(${x}, ${y})`,
      (x: string) => `del ${x}`,
      (x: string) => `use(${x})`,
      (x: string) => `import ${x}`,
      () => 'pass',
    ),
    name,
    name,
  )
  .map(([make, x, y]) => [make(x, y)]);
const jump: fc.Arbitrary<Lines> = fc
  .tuple(
    fc.constantFrom(
      'break',
      'break',
      'break',
      'continue',
      'continue',
      'return',
      'return g',
      'raise g',
    ),
    name,
  )
  .map(([word, x]) => [word.includes(' g') ? `${word}(${x})` : word]);

const { block } = fc.letrec<{ block: Lines; statement: Lines }>((tie) => ({
  block: fc
    .array(tie('statement'), { minLength: 1, maxLength: 3 })
    .map((statements) => statements.flat()),
  statement: fc.oneof(
    { maxDepth: 3, withCrossShrink: true },
    { arbitrary: simple, weight: 6 },
    { arbitrary: jump, weight: 2 },
    {
      arbitrary: fc
        .tuple(name, tie('block'), fc.option(tie('block')))
        .map(([x, yes, no]) => [
          `if ${x}:`,
          ...indented(yes),
          ...(no === null ? [] : ['else:', ...indented(no)]),
        ]),
      weight: 2,
    },
    {
      arbitrary: fc
        .tuple(
          fc.constantFrom(
            'while a:',
            'while True:',
            'while (b := g(c)):',
            'for a in b:',
            'for c in g((d := a)):',
          ),
          tie('block'),
          fc.option(tie('block')),
        )
        .map(([head, body, otherwise]) => [
          head,
          ...indented(body),
          ...(otherwise === null ? [] : ['else:', ...indented(otherwise)]),
        ]),
      weight: 3,
    },
    {
      arbitrary: fc
        .record({
          body: tie('block'),
          handlers: fc.array(
            fc.tuple(
              fc.constantFrom('except E:', 'except E as a:', 'except (b := E) as c:'),
              tie('block'),
            ),
            { maxLength: 2 },
          ),
          otherwise: fc.option(tie('block')),
          last: fc.option(tie('block')),
        })
        .map(({ body, handlers, otherwise, last }) => [
          'try:',
          ...indented(body),
          ...handlers.flatMap(([head, lines]) => [head, ...indented(lines)]),
          ...(otherwise === null || handlers.length === 0 ? [] : ['else:', ...indented(otherwise)]),
          ...(last === null && handlers.length > 0
            ? []
            : ['finally:', ...indented(last ?? ['pass'])]),
        ]),
      weight: 3,
    },
    {
      arbitrary: fc
        .tuple(
          fc.constantFrom(
            'with g() as a:',
            'with g(b), h() as c:',
            'with a:',
            // Bound before the first `__enter__`: what raises there is not on the with's way on.
            'with g((b := 1)) as a:',
            'with (d := g(c)), h(d) as d:',
          ),
          tie('block'),
        )
        .map(([head, body]) => [head, ...indented(body)]),
      weight: 1,
    },
    {
      arbitrary: fc
        .tuple(
          name,
          tie('block'),
          fc.constantFrom('case b:', 'case [c, 1] if g(c):', 'case _:'),
          tie('block'),
        )
        .map(([x, first, head, second]) => [
          `match ${x}:`,
          ...indented(['case (a, 2):', ...indented(first), head, ...indented(second)]),
        ]),
      weight: 1,
    },
  ),
}));

/** `lines` as a function's body; a break or continue that stands in no loop is a `pass`. */
function functionOf(lines: Lines): string {
  const loops: number[] = [];
  const body = lines.map((line) => {
    const depth = line.length - line.trimStart().length;
    while ((loops.at(-1) ?? -1) >= depth) loops.pop();
    const text = line.trimStart();
    if (/^(?:break|continue)$/.test(text) && loops.length === 0)
      return `    ${line.replace(text, 'pass')}`;
    if (/^(?:while|for)\b/.test(text)) loops.push(depth);
    return `    ${line}`;
  });
  return `def f(a, b):\n${body.join('\n')}\n`;
}

// A random graph: nodes nested as statements are, any edges, any events.
const KINDS: readonly CfgEdge['kind'][] = ['next', 'true', 'false', 'exception'];
const event: fc.Arbitrary<FlowEvent> = fc.oneof(
  name.map((x) => ({ kind: 'use' as const, name: x })),
  fc.record({ kind: fc.constant('def' as const), name, definite: fc.boolean() }),
  name.map((x) => ({ kind: 'kill' as const, name: x })),
  fc.constant({ kind: 'raise' as const }),
  name.map((x) => ({ kind: 'raise' as const, unbound: x })),
);
const events = fc.array(event, { maxLength: 5 });
const rawNode = fc.record({
  depth: fc.nat(3),
  type: fc.constantFrom('STATEMENT', 'IF', 'WHILE', 'FOR', 'CATCH', 'CASE'),
  raises: fc.boolean(),
  classic: fc.boolean(),
  inSwitch: fc.boolean(),
  handles: fc.option(name),
  entry: events,
  steps: events,
});
const rawGraph = fc.array(rawNode, { minLength: 1, maxLength: 9 }).chain((nodes) =>
  fc.record({
    nodes: fc.constant(nodes),
    // A handler may name what is no local (`global e`), as an event here may.
    locals: fc.subarray(['a', 'b', 'c', 'd'], { minLength: 2 }),
    edges: fc.uniqueArray(
      fc.record({
        from: fc.nat(nodes.length + 1).map((at) => (at === 1 ? 0 : at)),
        to: fc.integer({ min: 1, max: nodes.length + 1 }),
        kind: fc.constantFrom(...KINDS),
      }),
      { maxLength: 24, selector: ({ from, to, kind }) => `${String(from)}>${String(to)}${kind}` },
    ),
  }),
);

const nodeAt = (startIndex: number, endIndex: number): SyntaxNode => ({
  type: 'made',
  text: '',
  startIndex,
  endIndex,
  startPosition: { row: startIndex, column: 0 },
  endPosition: { row: endIndex, column: 0 },
  namedChildren: [],
  childForFieldName: () => null,
});

function inputOf({
  nodes,
  edges,
  locals,
}: typeof rawGraph extends fc.Arbitrary<infer T> ? T : never): FlowInput {
  // A node is within the nearest one before it that is less deep, as a statement is within a block's.
  const depths: number[] = [];
  for (const { depth } of nodes) depths.push(Math.min(depth, (depths.at(-1) ?? -1) + 1));
  const headers = nodes.map((_, index) => {
    const after = depths.findIndex((d, at) => at > index && d <= (depths[index] ?? 0));
    return nodeAt(index * 2, (after < 0 ? nodes.length : after) * 2 - 1);
  });
  const made = new Map(headers.map((header, index) => [header.startIndex, nodes[index]]));
  const cfgNodes: CfgNode[] = [{ label: 'METHOD' }, { label: 'METHOD_RETURN' }];
  for (const [index, { type, raises, classic, inSwitch }] of nodes.entries()) {
    const header = { node: headers[index] ?? nodeAt(0, 0), raises, calls: [] };
    cfgNodes.push(
      type === 'STATEMENT'
        ? { label: 'STATEMENT', type: 'expression', header }
        : {
            label: 'CONTROL_STRUCTURE',
            type,
            header,
            ...(type === 'FOR' && classic ? { forKind: 'classic' as const } : {}),
            ...(type === 'CASE' && inSwitch ? { inSwitch: true as const } : {}),
          },
    );
  }
  const flow: FlowHook = {
    locals: () => new Set(locals),
    flow: ({ startIndex }) => {
      const node = made.get(startIndex);
      // Only a FOR that is not classic has steps before its first turn.
      const entry = node?.type === 'FOR' && !node.classic ? node.entry : [];
      return { entry, steps: node?.steps ?? [], deferred: [] };
    },
    handlerName: ({ startIndex }) => made.get(startIndex)?.handles ?? undefined,
  };
  return {
    definition: nodeAt(0, 0),
    body: nodeAt(0, 0),
    statements: pythonStatements,
    flow,
    cfg: { nodes: cfgNodes, edges: [{ from: 0, to: 2, kind: 'next' }, ...edges], unreachable: [] },
    params: ['a', 'b'],
  };
}

describe('reaching facts: the old analysis is the oracle', () => {
  it('finds the same facts at every node and the same edges, on random Python functions', async () => {
    const shapes = new Shapes();
    await fc.assert(
      fc.asyncProperty(block, (lines) =>
        withFunction(functionOf(lines), (input) => shapes.add(input.cfg, agree(input))),
      ),
      { numRuns: 600 },
    );
    for (const [shape, count] of Object.entries(
      shapes.of(
        'loop',
        'finally',
        'finally copied',
        'unreachable',
        'handler',
        'break',
        'with',
        'way on',
        'match',
      ),
    )) {
      expect(count, `functions with: ${shape}`).toBeGreaterThanOrEqual(10);
    }
  }, 120_000);

  it('finds the same on random graphs that no program makes', () => {
    const shapes = new Shapes();
    fc.assert(
      fc.property(rawGraph, (graph) => {
        const input = inputOf(graph);
        shapes.add(input.cfg, agree(input));
      }),
      { numRuns: 1500 },
    );
    for (const [shape, count] of Object.entries(
      shapes.of('loop', 'unreachable', 'handler', 'match'),
    )) {
      expect(count, `graphs with: ${shape}`).toBeGreaterThanOrEqual(50);
    }
  }, 120_000);
});

const lines = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => line(i)).join('');
const costOf = (source: string): Promise<{ evaluations: number; edges: number }> =>
  withFunction(source, (input) => {
    const { facts, expanded } = solve(input);
    return { evaluations: facts.evaluations, edges: expanded.edges.length };
  });

describe('reaching facts: what a function costs, in edges worked out', () => {
  // Every node before those it leads to: with no loop, each edge once.
  it.each([
    ['statements', (n: number) => `def f():\n${lines(n, (i) => `    x${String(i)} = g()\n`)}`],
    ['ifs', (n: number) => `def f(x):\n${lines(n, (i) => `    if x: y${String(i)} = 1\n`)}`],
    [
      'elifs',
      (n: number) => `def f(x):\n    if x: y = 1\n${lines(n, () => '    elif x: y = 2\n')}`,
    ],
    [
      'raising statements in a try',
      (n: number) =>
        `def f():\n    try:\n${lines(n, (i) => `        x${String(i)} = g()\n`)}    except E as e:\n        g(e)\n`,
    ],
    [
      'handlers',
      (n: number) =>
        `def f():\n    try:\n        x = g()\n${lines(n, (i) => `    except E${String(i)} as e:\n        g(e)\n`)}`,
    ],
  ])('works each edge out once for 300 %s', async (_, sourceOf) => {
    const { evaluations, edges } = await costOf(sourceOf(300));
    expect(edges).toBeGreaterThanOrEqual(300);
    expect(evaluations).toBe(edges);
  });

  // Kam and Ullman (1976): in this order, a graph whose loops nest d deep settles in d + 2 rounds.
  it.each([1, 2, 3])('works each edge out at most d + 2 times in loops %i deep', async (depth) => {
    const heads = Array.from(
      { length: depth },
      (_, i) => `${'    '.repeat(i + 1)}while g():\n`,
    ).join('');
    const body = lines(
      200,
      (i) => `${'    '.repeat(depth + 1)}x${String(i)} = x${String(199 - i)}\n`,
    );
    const { evaluations, edges } = await costOf(`def f(x0):\n${heads}${body}    return x0\n`);
    expect(evaluations).toBeGreaterThan(edges);
    expect(evaluations).toBeLessThanOrEqual((depth + 2) * edges);
  });
});
