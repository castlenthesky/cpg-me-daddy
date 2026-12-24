/**
 * Which conditions decide whether a line runs (loop 14, sprint 14B, loop 14 decision 651): control dependence
 * (Ferrante, Ottenstein and Warren, "The Program Dependence Graph and Its Use in Optimization", 1987) as a
 * reader sees it. In `if (!x) return; if (!y) return; work()` nothing stands around `work()`, and two
 * conditions decide whether it runs.
 *
 * A line here is a node of a METHOD's statement tier: a STATEMENT, CONTROL_STRUCTURE, RETURN or IMPORT.
 *
 * This is not the stored CDG, which answers "what can stop this statement", a raise that nobody wrote
 * included. The same rule runs here on the stored CFG without those raises, because in the stored CDG
 * - a statement that may raise in a `try` is a condition of the ones after it: `try: a(); b()`;
 * - so are handlers that never skip a line: the last typed `except` can let the exception out;
 * - a guard may be reached only through such a statement, and is lost when that is left out:
 *   `try: if a: return; s(); y()`;
 * - each `case` and each `else if` is a condition of its own.
 * Where a METHOD has no `try`, `with`, `finally` or loop, the pairs are the stored CDG's.
 *
 * A line's conditions are the decisions it depends on, directly or through others, itself not counted:
 * - `if`, `for`, `while`, `do` and `assert`: one each, whatever `&&`, `or` or ternary is in it;
 * - an `if` with its `else if`s or `elif`s, a `switch` or `match` with its cases, and a `try` with its
 *   handlers ("did it raise"): one each. An `if` in the braces of an `else` is one of its own;
 * - a `try` is one for the lines of its handlers and its `else`, and for a line after it when a handler can
 *   jump past that line or only a handler leads there (`try { return a(); } catch {} b();`). Not when its
 *   handlers go on where the `try` does, and never for its own body. An `if` before a `throw` in it is one for
 *   its handlers;
 * - none for a raise that nobody wrote, nor for a `with` that may suppress one;
 * - a `finally` runs whenever its `try` does, so its lines have the `try`'s conditions. A jump through it
 *   leads where it would without it: code after the `finally` keeps the guards before it;
 * - a line in a loop is taken one round at a time. What decided the round before is none, and an `if` that
 *   goes on to the next round on both ways decides nothing below it: `first(); if (x) break; second()` has the
 *   loop alone for `first()`. For a line after the loop all its rounds count;
 * - what starts after the line is none, also where it runs before it: a `do` line has nothing of its body;
 * - a `do` is none for its own body, which runs once whatever it decides;
 * - a `for` or `while` is not around its Python `else`, which has it as a condition only when something in the
 *   loop can skip the `else`;
 * - what has one way out is none: an endless loop, an `if` that leads into one, a `try` whose body is one. A
 *   line with no way out, in such a loop or before it, has no conditions to count: it is no entry of `lines`.
 */
import { immediateDominators } from '@cpg/model';
import type { GraphNode, SourceRange } from '@cpg/model';
import { before, dataString, edgeKind, rangeOf } from './flow';
import type { FlowGraph, FlowMethod } from './flow';
import { present } from './graph';

/** A line and the conditions that decide whether it runs, each its first node, in source order. */
export interface LineConditions {
  readonly node: GraphNode;
  /** All of them: their number is the line's depth. */
  readonly conditions: readonly GraphNode[];
  /** Those of them that do not stand around the line: an exit above can skip it. */
  readonly hidden: readonly GraphNode[];
  /** The `init` or `update` in the head of a `for (;;)`; an update that is all the loop does is not one. */
  readonly head: boolean;
}

/** A place where control leaves before a line and does not come to it, but in a later round of a loop around it. */
export interface LineExit {
  /** The `return`, `throw`, `break`, `continue` or `assert`. */
  readonly node: GraphNode;
  /** A `return`, `break` or `continue`: nobody is told. A `throw` or an `assert` tells the caller. */
  readonly silent: boolean;
  /** How many of the line's hidden conditions stand around it; a `try` or a `do` does not, around its body. */
  readonly under: number;
}

export interface MethodConditions {
  /** Every line that has a way out, in source order. */
  readonly lines: readonly LineConditions[];
  /** How many lines control reaches and has no way out from. */
  readonly endless: number;
  /** The exits that skip `line`, one of `lines`: those that a hidden condition of it stands around, or is. */
  readonly exitsBefore: (line: LineConditions) => readonly LineExit[];
}

/** The METHOD and its METHOD_RETURN; the lines follow in source order, so a lower number starts first. */
const ENTRY = 0;
const EXIT = 1;

const LOOPS: ReadonlySet<string> = new Set(['WHILE', 'DO', 'FOR']);
const SWITCHES: ReadonlySet<string> = new Set(['SWITCH', 'MATCH']);
const JUMPS: ReadonlySet<string> = new Set(['RETURN', 'THROW', 'BREAK', 'CONTINUE']);
const DECISIONS: ReadonlySet<string> = new Set([...LOOPS, 'IF', 'CASE', 'CATCH', 'assert']);

interface Edge {
  readonly from: number;
  readonly to: number;
  readonly kind: string | undefined;
}

/** One METHOD's lines by number, and what stands around what. */
class Code {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly Edge[];
  readonly python: boolean;
  /** The first handler, the finally, and the first line of a loop's Python `else`, by their TRY or loop. */
  readonly handler = new Map<number, number>();
  readonly cleanup = new Map<number, number>();
  readonly loopElse = new Map<number, number>();
  /** The first line of each loop's body, by the loop. */
  readonly #body = new Map<number, number>();
  /** The `init` of each `for (;;)`: it leads to the head of the loop, and nothing in the loop leads to it. */
  readonly #inits: ReadonlySet<number>;
  readonly #ranges: readonly SourceRange[];
  readonly #kinds: readonly string[];
  /** The innermost node around each. */
  readonly #outer: number[];

  constructor(
    graph: FlowGraph,
    [method, methodReturn]: readonly [GraphNode, GraphNode],
    lines: readonly { readonly node: GraphNode; readonly range: SourceRange }[],
  ) {
    const sorted = lines.toSorted((a, b) => order(a.range, b.range));
    const none = { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 };
    this.nodes = [method, methodReturn, ...sorted.map(({ node }) => node)];
    this.#ranges = [none, none, ...sorted.map(({ range }) => range)];
    this.#kinds = this.nodes.map((node, i) => (i <= EXIT ? '' : kindOf(node)));
    this.python = /\.pyi?$/.test(dataString(method, 'file') ?? '');

    const at = new Map(this.nodes.map((node, i) => [node.id, i]));
    this.edges = this.nodes.flatMap((node, from) =>
      from === EXIT
        ? []
        : graph.index.out('CFG', node.id).flatMap((edge) => {
            const to = at.get(edge.target);
            return to === undefined ? [] : [{ from, to, kind: edgeKind(edge) }];
          }),
    );

    this.#outer = this.nodes.map(() => ENTRY);
    for (const i of this.lines()) {
      let around = i === EXIT + 1 ? ENTRY : i - 1;
      while (around !== ENTRY && !this.holds(around, i)) around = this.outer(around);
      this.#outer[i] = around;
    }
    for (const i of this.lines()) {
      const of = this.around(i, (x) => this.is(x, 'TRY'));
      if (this.is(i, 'CATCH') && !this.handler.has(of)) this.handler.set(of, i);
      if (this.is(i, 'FINALLY')) this.cleanup.set(of, i);
    }
    for (const { from, to, kind } of this.edges) {
      if (kind === 'false' && this.is(from, 'WHILE', 'FOR') && this.holds(from, to))
        this.loopElse.set(from, to);
      // A loop with nothing in it goes round to itself: all there is stands in its head.
      if (kind === 'true' && this.is(from, 'FOR'))
        this.#body.set(from, to === from ? Infinity : to);
    }
    const inside = new Set(
      this.edges
        .filter(({ from, to }) => from === this.outer(to) || this.holds(this.outer(to), from))
        .map(({ to }) => to),
    );
    this.#inits = new Set(this.lines().filter((i) => this.isHead(i) && !inside.has(i)));
  }

  /** The number of every line. */
  lines(): number[] {
    return this.nodes.map((_, i) => i).slice(EXIT + 1);
  }

  is(i: number, ...kinds: readonly string[]): boolean {
    return kinds.includes(this.kind(i));
  }

  kind(i: number): string {
    return this.#kinds[i] ?? '';
  }

  range(i: number): SourceRange {
    return present(this.#ranges[i]);
  }

  outer(i: number): number {
    return this.#outer[i] ?? ENTRY;
  }

  /** Whether `b` is in `a`, a construct, anywhere; ENTRY holds every line. */
  holds(a: number, b: number): boolean {
    if (b <= EXIT || a === EXIT || a >= b) return false;
    return a === ENTRY || !endsBefore(this.range(a), this.range(b));
  }

  /** The innermost construct around `i` that passes, else ENTRY. */
  around(i: number, passes: (construct: number) => boolean): number {
    let at = this.outer(i);
    while (at !== ENTRY && !passes(at)) at = this.outer(at);
    return at;
  }

  /** Whether `i` is of the loop's own body: not of its Python `else`. */
  inLoop(loop: number, i: number): boolean {
    return this.holds(loop, i) && i < (this.loopElse.get(loop) ?? Infinity);
  }

  /** Whether `i` is of the try's own body: before its handlers, its `else` and its finally. */
  inTry(of: number, i: number): boolean {
    const end = this.handler.get(of) ?? this.cleanup.get(of) ?? Infinity;
    return this.holds(of, i) && i < end;
  }

  /** Whether `i` is the `init` or `update` in the head of a `for (;;)`; an update that is all it does is not. */
  isHead(i: number): boolean {
    const loop = this.outer(i);
    return this.is(loop, 'FOR') && i < (this.#body.get(loop) ?? ENTRY);
  }

  /** Whether an edge begins another round of `loop`: a `do` goes from its test to its body, others to their head. */
  goesRound(loop: number, from: number, to: number): boolean {
    if (this.is(loop, 'DO')) return from === loop && this.holds(loop, to);
    return to === loop && this.inLoop(loop, from) && !this.#inits.has(from);
  }

  /** The innermost loop whose body has `i`, else ENTRY. */
  loopOf(i: number): number {
    return this.around(i, (x) => LOOPS.has(this.kind(x)) && this.inLoop(x, i));
  }

  /** Whether the condition `x` stands around `i`: not a loop around its `else`, nor a try or do its body. */
  stands(x: number, i: number): boolean {
    if (this.is(x, 'WHILE', 'FOR')) return this.inLoop(x, i);
    return this.holds(x, i) && !this.is(x, 'DO') && !(this.is(x, 'TRY') && this.inTry(x, i));
  }
}

/** Outer constructs before what starts with them. */
function order(a: SourceRange, b: SourceRange): number {
  if (before(a.startRow, a.startColumn, b.startRow, b.startColumn)) return -1;
  if (before(b.startRow, b.startColumn, a.startRow, a.startColumn)) return 1;
  return endsBefore(b, a) ? -1 : 1;
}

const endsBefore = (a: SourceRange, b: SourceRange): boolean =>
  before(a.endRow, a.endColumn, b.endRow, b.endColumn);

function kindOf(node: GraphNode): string {
  if (node.type === 'CONTROL_STRUCTURE') return dataString(node, 'control_structure_type') ?? '';
  if (node.type === 'RETURN') return 'RETURN';
  return dataString(node, 'statement_type') === 'assert' ? 'assert' : '';
}

/** Where control goes from each line, as a reader sees it. */
interface Flow {
  readonly next: readonly (readonly number[])[];
  /** Where each `throw` and `assert` that raises leads. */
  readonly raised: ReadonlyMap<number, number>;
}

/**
 * The stored CFG without the raises nobody wrote: a `throw` or an `assert` leads to the nearest handler, else
 * out; a try leads to its first handler, and the last handler has no way past itself. A finally keeps one way
 * out, where its try leads when it completes, and a jump through it goes where it leads. Undefined for a jump
 * to a label that goes to a finally.
 */
function flowOf(code: Code): Flow | undefined {
  const next: number[][] = code.nodes.map(() => []);
  const link = (from: number, to: number): void => {
    const list = present(next[from]);
    if (!list.includes(to)) list.push(to);
  };
  const raised = new Map<number, number>();
  const rank = (to: number): number =>
    code.is(to, 'CATCH') ? 0 : code.is(to, 'FINALLY') ? 1 : to === EXIT ? 2 : 3;
  for (const { from, to, kind } of code.edges) {
    if (kind !== 'exception' || !code.is(from, 'THROW', 'assert')) continue;
    if (rank(to) < rank(raised.get(from) ?? ENTRY)) raised.set(from, to);
  }
  const cleanups = new Cleanups(code);
  for (const { from, to, kind } of code.edges) {
    const raise = kind === 'exception';
    if (raise && raised.get(from) !== to) continue;
    if (code.is(to, 'FINALLY') && (raise || JUMPS.has(code.kind(from)))) {
      if (dataString(code.nodes[from], 'label') !== undefined) return undefined;
      const target = cleanups.through(from, to);
      if (raise) raised.set(from, target);
      link(from, target);
    } else if (isWritten(code, from, to, kind) && !cleanups.isOtherWay(from, to)) link(from, to);
  }
  for (const [of, handler] of code.handler) link(of, handler);
  return { next, raised };
}

/** Not the way into a handler of a raise nobody wrote, nor the way out past the last handler. */
function isWritten(code: Code, from: number, to: number, kind: string | undefined): boolean {
  if (code.is(to, 'CATCH') && !code.is(from, 'THROW', 'CATCH', 'assert')) return false;
  if (!code.is(from, 'CATCH') || kind !== 'false') return true;
  return code.is(to, 'CATCH') && code.outer(to) === code.outer(from);
}

/** The ways out of each finally of a METHOD. */
class Cleanups {
  readonly #code: Code;
  /** Where the lines of each finally lead out of it, in source order, but for the METHOD_RETURN. */
  readonly #ways = new Map<number, readonly number[]>();
  /** The one of them its try leads to when it completes. */
  readonly #normal = new Map<number, number>();

  constructor(code: Code) {
    this.#code = code;
    for (const [of, cleanup] of code.cleanup) {
      const ways = code.edges
        .filter(({ from, to }) => this.#leaves(cleanup, from, to) && to !== EXIT)
        .map(({ to }) => to);
      this.#ways.set(
        cleanup,
        [...new Set(ways)].toSorted((a, b) => a - b),
      );
      this.#normal.set(cleanup, this.#after(of, this.#waysOf(cleanup)));
    }
  }

  /** Whether the edge leaves a finally by another way than the one its try leads to. */
  isOtherWay(from: number, to: number): boolean {
    if (JUMPS.has(this.#code.kind(from))) return false;
    return [...this.#normal].some(
      ([cleanup, way]) => way !== to && this.#leaves(cleanup, from, to),
    );
  }

  /** Where a jump or a raise that goes to `cleanup` leads: `cleanup` itself when it stays in the try. */
  through(jump: number, cleanup: number): number {
    const code = this.#code;
    if (code.is(jump, 'RETURN')) return EXIT;
    const ways = this.#waysOf(cleanup);
    const raises = code.is(jump, 'THROW', 'assert');
    const handler = ways.find((way) => code.is(way, 'CATCH'));
    if (raises && handler !== undefined) return handler;
    const left = raises ? ENTRY : this.#left(jump);
    const of = code.outer(cleanup);
    if (!code.holds(left, of)) return cleanup;
    const outer = ways.find((way) => code.is(way, 'FINALLY') && code.holds(left, code.outer(way)));
    if (outer !== undefined) return this.through(jump, outer);
    if (raises) return EXIT;
    return code.is(jump, 'BREAK') ? this.#after(left, ways) : (this.#round(left, of, ways) ?? EXIT);
  }

  /** The loop, or for a `break` the switch, that a jump with no label leaves or goes round. */
  #left(jump: number): number {
    const loop = this.#code.loopOf(jump);
    if (this.#code.is(jump, 'CONTINUE')) return loop;
    return Math.max(
      loop,
      this.#code.around(jump, (x) => SWITCHES.has(this.#code.kind(x))),
    );
  }

  #waysOf(cleanup: number): readonly number[] {
    return this.#ways.get(cleanup) ?? [];
  }

  #leaves(cleanup: number, from: number, to: number): boolean {
    const inside = (i: number): boolean => i === cleanup || this.#code.holds(cleanup, i);
    return inside(from) && !inside(to);
  }

  /** Which of `ways` leads on when `construct` completes: the next line of its loop, round it, or past it. */
  #after(construct: number, ways: readonly number[]): number {
    const code = this.#code;
    const loop = code.loopOf(construct);
    const next = ways.filter(
      (way) => way > construct && !code.holds(construct, way) && !code.is(way, 'CATCH'),
    );
    const inLoop = next.find((way) => code.holds(loop, way));
    return inLoop ?? this.#round(loop, construct, ways) ?? next[0] ?? EXIT;
  }

  /** The way round `loop` from `construct` in it: its header, or the update of a `for (;;)`. */
  #round(loop: number, construct: number, ways: readonly number[]): number | undefined {
    return ways.find((way) => way === loop || (this.#code.holds(loop, way) && way < construct));
  }
}

/** The flow of one round of a loop and of the loops around it: a way back to the head of one ends the METHOD. */
interface Round {
  readonly next: readonly (readonly number[])[];
  /** The first line that every way out from a line meets; undefined where there is no way out. */
  readonly after: readonly (number | undefined)[];
  /** What each line depends on directly. */
  readonly parents: readonly (readonly number[])[];
}

/** One round of `loop`; the METHOD as it is for ENTRY. */
function roundOf(code: Code, flow: Flow['next'], loop: number): Round {
  const loops: number[] = [];
  for (let at = loop; at !== ENTRY; at = code.loopOf(at)) loops.push(at);
  const next = flow.map((ways, from) =>
    ways.map((to) => (loops.some((of) => code.goesRound(of, from, to)) ? EXIT : to)),
  );
  const back: number[][] = code.nodes.map(() => []);
  next.forEach((ways, from) => {
    for (const to of ways) present(back[to]).push(from);
  });
  const after = immediateDominators(back, EXIT);
  return { next, after, parents: dependence(code, next, after) };
}

/** Whether every way out from `from` meets `y`. */
function alwaysMeets({ after }: Round, from: number, y: number): boolean {
  let at: number | undefined = from;
  while (at !== undefined && at !== y) at = after[at];
  return at === y;
}

/** Whether some way leads from one of `from` to `y`, but one through `avoided`. */
function leadsTo({ next }: Round, from: readonly number[], y: number, avoided?: number): boolean {
  const seen = new Set(from);
  for (const at of seen) for (const way of present(next[at])) if (way !== avoided) seen.add(way);
  return seen.has(y);
}

/** Ferrante, Ottenstein and Warren's rule, on one round's flow. */
function dependence(
  code: Code,
  next: Round['next'],
  after: Round['after'],
): readonly (readonly number[])[] {
  const parents = code.nodes.map(() => new Set<number>());
  for (const x of code.lines()) {
    const ways = present(next[x]).filter((way) => way === EXIT || after[way] !== undefined);
    if (ways.length < 2) continue;
    for (const way of ways) {
      for (let y: number | undefined = way; y !== undefined && y !== after[x]; y = after[y])
        parents[y]?.add(x);
    }
  }
  const lists = parents.map((set) => [...set]);
  // A finally runs whenever its try does: outside it, its lines depend on what the try depends on.
  for (const [of, cleanup] of code.cleanup) {
    const inside = (i: number): boolean => i === cleanup || code.holds(cleanup, i);
    for (const i of code.lines().filter(inside)) {
      const own = present(lists[i]).filter(inside);
      lists[i] = own.some((x) => x < i) ? own : [...own, ...present(lists[of])];
    }
  }
  return lists;
}

/** The first node of each decision: an if for its `else if`s, a switch for its cases, a try for its handlers. */
function firstNodes(code: Code): readonly number[] {
  const first = code.nodes.map((_, i) => i);
  for (const i of code.lines()) {
    if (code.is(i, 'CASE')) first[i] = code.around(i, (x) => SWITCHES.has(code.kind(x)));
    if (code.is(i, 'CATCH')) first[i] = code.outer(i);
  }
  const elses = code.edges
    .filter(({ from, to, kind }) => kind === 'false' && code.is(from, 'IF') && code.is(to, 'IF'))
    .toSorted((a, b) => a.to - b.to);
  for (const { from, to } of elses) {
    const chain = present(first[from]);
    // An `elif` stands in the column of its `if`; an `else if` ends where the `if` before it ends.
    const isElseIf = code.python
      ? code.holds(chain, to) && code.range(to).startColumn === code.range(chain).startColumn
      : code.holds(from, to) && !endsBefore(code.range(to), code.range(from));
    if (isElseIf) first[to] = chain;
  }
  return first;
}

/** Why a METHOD that has a statement tier has no counts: the key it is skipped under (types.ts). */
export type NoConditions = 'finally-label' | 'unlocated';

/**
 * The conditions of every line of a METHOD that has a statement tier, or why it has none:
 * - `finally-label`: a `break` or `continue` to a label goes to a `finally`. The graph does not say where the
 *   label is, so not whether the jump leaves the `try` or only ends a loop in it, nor where it leads;
 * - `unlocated`: a line has no readable range, or the METHOD no METHOD_RETURN. Left out, a line would take the
 *   conditions it is with it.
 */
// REAL
export function conditionsOf(graph: FlowGraph, flow: FlowMethod): MethodConditions | NoConditions {
  const { method, methodReturn, tier } = flow;
  const lines = tier.flatMap((node) => {
    const range = rangeOf(node);
    return range === undefined ? [] : [{ node, range }];
  });
  if (methodReturn === undefined || lines.length < tier.length) return 'unlocated';
  const code = new Code(graph, [method, methodReturn], lines);
  const ways = flowOf(code);
  if (ways === undefined) return 'finally-label';
  const { next, raised } = ways;
  const first = firstNodes(code);
  const whole = roundOf(code, next, ENTRY);
  const rounds = new Map([[ENTRY, whole]]);
  /** The round of the innermost loop that `y` is in, or heads. */
  const around = (y: number): Round => {
    const loop = LOOPS.has(code.kind(y)) ? y : code.loopOf(y);
    const round = rounds.get(loop) ?? roundOf(code, next, loop);
    rounds.set(loop, round);
    return round;
  };

  const decides = (x: number, y: number): boolean =>
    DECISIONS.has(code.kind(x)) && x < y && !(code.is(x, 'DO') && code.holds(x, y));
  /** Where the jumps and raises in the handlers of a try lead, but for where the try itself goes on. */
  const jumpsOf = (of: number, round: Round): number[] => {
    const out = code
      .lines()
      .filter((i) => code.holds(of, i))
      .flatMap((from) => present(round.next[from]).map((to) => ({ from, to })))
      .filter(({ to }) => !code.holds(of, to))
      .map(({ from, to }) => ({
        from,
        to,
        jumps: JUMPS.has(code.kind(from)) || raised.get(from) === to,
      }));
    const on = new Set(out.filter(({ jumps }) => !jumps).map(({ to }) => to));
    const isCaught = (i: number): boolean =>
      code.around(i, (x) => code.is(x, 'CATCH') && code.outer(x) === of) !== ENTRY;
    return out.filter(({ from, to }) => isCaught(from) && !on.has(to)).map(({ to }) => to);
  };
  /** Whether a raise in the try `of` decides whether `y` runs, which depends on it or on a line of its body. */
  const raiseDecides = (of: number, y: number, round: Round): boolean => {
    if (code.holds(of, y)) return !code.inTry(of, y);
    const handler = code.handler.get(of) ?? ENTRY;
    const body = present(round.next[of]).filter((way) => way !== handler);
    return (
      jumpsOf(of, round).some((to) => !alwaysMeets(round, to, y)) ||
      !leadsTo(round, body, y, handler)
    );
  };
  const conditions = (y: number): number[] => {
    const round = around(y);
    const seen = new Set<number>();
    const found = new Set<number>();
    const work = [y];
    for (let at = work.pop(); at !== undefined; at = work.pop()) {
      for (const x of present(round.parents[at])) {
        if (decides(x, y)) found.add(present(first[x]));
        for (let construct = x; construct !== ENTRY; construct = code.outer(construct)) {
          if (!code.is(construct, 'TRY') || !(construct === x || code.inTry(construct, x)))
            continue;
          if (construct < y && raiseDecides(construct, at, round)) found.add(construct);
        }
        if (seen.has(x)) continue;
        seen.add(x);
        work.push(x);
      }
    }
    return [...found].filter((x) => x !== first[y]).toSorted((a, b) => a - b);
  };

  const node = (i: number): GraphNode => present(code.nodes[i]);
  const numbers = new Map<string, { readonly y: number; readonly hidden: readonly number[] }>();
  const counted = code
    .lines()
    .filter((y) => whole.after[y] !== undefined)
    .map((y): LineConditions => {
      const all = conditions(y);
      const hidden = all.filter((x) => !code.stands(x, y));
      numbers.set(node(y).id, { y, hidden });
      return {
        node: node(y),
        conditions: all.map(node),
        hidden: hidden.map(node),
        head: code.isHead(y),
      };
    });
  return {
    lines: counted,
    endless: endlessLines(code, whole),
    exitsBefore: (line) => {
      const { y, hidden } = present(numbers.get(line.node.id));
      const round = around(y);
      return code.lines().flatMap((jump): LineExit[] => {
        const kind = code.kind(jump);
        if (jump >= y || !(JUMPS.has(kind) || kind === 'assert')) return [];
        const under = hidden.filter((x) => code.stands(x, jump)).length;
        if (under === 0 && !hidden.includes(jump)) return [];
        const target = raised.get(jump);
        const from = target === undefined ? present(round.next[jump]) : [target];
        if (leadsTo(round, from, y)) return [];
        return [{ node: node(jump), silent: kind !== 'THROW' && kind !== 'assert', under }];
      });
    },
  };
}

/** How many lines control reaches from the METHOD and has no way out from. */
function endlessLines(code: Code, { next, after }: Round): number {
  const seen = new Set([ENTRY]);
  for (const at of seen) for (const way of present(next[at])) seen.add(way);
  return code.lines().filter((i) => seen.has(i) && after[i] === undefined).length;
}

/**
 * The METHOD's depth: the most conditions of one line, and the mean over its lines. 0 where no line has one,
 * undefined (never 0) where there are lines and none has a way out.
 */
// REAL
export function depthOf({
  lines,
  endless,
}: MethodConditions): { readonly max: number; readonly mean: number } | undefined {
  if (lines.length === 0) return endless === 0 ? { max: 0, mean: 0 } : undefined;
  const depths = lines.map(({ conditions }) => conditions.length);
  const sum = depths.reduce((total, depth) => total + depth, 0);
  return { max: depths.reduce((a, b) => Math.max(a, b), 0), mean: sum / depths.length };
}
