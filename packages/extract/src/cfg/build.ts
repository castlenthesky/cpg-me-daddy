// The statement-level CFG of one METHOD body (CPG layers phase 2, BMO-159; ND-14, controller decisions
// 220, 231 and 235). Pure: no I/O, no graph write. Nothing in the extractor calls it yet (L2c does).

import { CFG_KIND } from '@cpg/model';
import type { SyntaxNode } from '../contract';
import type {
  CfgEdge,
  CfgKind,
  CfgNode,
  Clause,
  ControlStructureType,
  ExpandedCfg,
  ForKind,
  Header,
  MethodCfg,
  StatementHook,
  StatementShape,
} from './types';

type Headed = Exclude<CfgNode, { readonly label: 'METHOD' | 'METHOD_RETURN' }>;

/** One way control leaves a node, linked later as an edge of `kind`. */
interface Pair {
  readonly from: number;
  readonly kind: CfgKind;
  /** A WITH's way on (L5b): the edge it makes is listed in `ExpandedCfg.onward` unless an unmarked pair also makes it. */
  readonly onward?: true;
}

/**
 * A way into a finally: `exception`, `return`, `normal`, or `break:L` / `continue:L` for a label L
 * (`''` the innermost: what Python's jumps are).
 */
type Way = string;

/** One finally: the ways that entered it and its FINALLY node per way (one node unless expanding). */
interface Site {
  readonly header: Header;
  readonly exc: readonly Dest[];
  /** The ways that entered, in the order they first did. */
  readonly ways: Set<Way>;
  readonly copies: Map<Way, number>;
}

/** A node, a with's collector, or a finally that records which way entered. */
type Dest =
  | { readonly type: 'node'; readonly index: number }
  | { readonly type: 'collect'; readonly pairs: Pair[] }
  | { readonly type: 'finally'; readonly site: Site; readonly way: Way };

/** Jump targets by label; `''` is the innermost (what an unlabelled jump takes). */
type Targets = ReadonlyMap<string, readonly Dest[]>;

/** Targets of one region. `brk` and `cont` exist only inside a loop (`brk` also a switch). */
interface Ctx {
  readonly exc: readonly Dest[];
  readonly raise: readonly Dest[];
  readonly ret: readonly Dest[];
  readonly brk?: Targets;
  readonly cont?: Targets;
}

/** The node fields only some CONTROL_STRUCTUREs carry (U11.5). */
interface Extra {
  readonly forKind?: ForKind;
  readonly jumpLabel?: string;
  readonly inSwitch?: true;
}

const KIND_RANK = new Map<CfgKind, number>(CFG_KIND.map((kind, index) => [kind, index]));
const pair = (from: number, kind: CfgKind): Pair => ({ from, kind });
const ctrl = (type: ControlStructureType, header: Header, extra: Extra = {}): Headed => ({
  label: 'CONTROL_STRUCTURE',
  type,
  header,
  ...extra,
});
/** `targets` with `labels` all leading to `dests`. */
const withTargets = (
  targets: Targets | undefined,
  labels: readonly string[],
  dests: readonly Dest[],
): Targets => {
  const next = new Map(targets ?? []);
  for (const label of labels) next.set(label, dests);
  return next;
};
const startOf = (node: CfgNode): number => ('header' in node ? node.header.node.startIndex : 0);

/**
 * REAL (CPG layers phase 2): `body`'s CFG through `hook`; `undefined` when `hook.methodBody(body)` is
 * undefined (a damaged body) or `hook.statement` cannot read a statement at any depth: no statement
 * tier rather than a guessed one (reading 3.5).
 *
 * Nodes (MethodCfg): one per shape part. `statement` a STATEMENT of its type; `import` an IMPORT;
 * `return` a RETURN; `throw`, `break`, `continue` a CONTROL_STRUCTURE THROW, BREAK, CONTINUE; an IF per
 * if branch; WHILE; FOR; WITH; a TRY, a CATCH per handler and a FINALLY for `final`; a MATCH and a
 * CASE per case. Every statement list is built, even one no pair enters (after a jump, under a
 * literal condition that never holds): its nodes are unreachable, and their edges and out are kept.
 *
 * Edges are built with a frontier, the (node, kind) pairs control leaves a statement list by: linking
 * a frontier to a node gives each pair an edge of its own kind. A list runs its statements in turn,
 * each taking the previous one's out. The context holds the targets: `exc` (where an observed raise
 * of a may-raise header goes), `raise` (where an explicit raise goes; always a superset of `exc`),
 * `ret`, and inside a loop `brk` and `cont`. At the METHOD: `exc` none (a raise outside any try or
 * with is not modelled), `raise` and `ret` METHOD_RETURN, no loop. The body starts from
 * `(METHOD, next)` and its out links to METHOD_RETURN.
 * - A statement is linked from its list's frontier; a CATCH, a FINALLY, a later IF branch and a CASE
 *   from the pairs named below. Any node whose `header.raises` has an `exception` edge to each `exc`
 *   target of the context it runs in (a rule below may send it to `raise` instead).
 * - STATEMENT, IMPORT: out `(it, next)`. An `assert` STATEMENT goes to the `raise` targets instead.
 * - RETURN: `next` to each `ret` target; out none. THROW: `exception` to each `raise` target; out
 *   none. BREAK, CONTINUE: `next` to each `brk` / `cont` target (none outside a loop); out none.
 * - IF, each branch in turn: the first takes the frontier, a later one the previous `(IF, false)`.
 *   Its body takes `(IF, true)` unless `truth === false`; `(IF, false)` exists unless
 *   `truth === true`, and the last one's goes to `orelse` (or is out). Out: every body's out and the
 *   else part's.
 * - WHILE: its body takes `(WHILE, true)` unless `truth === false`, with `brk` collecting into the
 *   loop's out and `cont` the WHILE; the body's out links back to the WHILE. `(WHILE, false)`, unless
 *   `truth === true`, goes to `orelse` (or is out). Out: that, plus the breaks. A WHILE whose header
 *   does not raise and whose `truth` is not `false` (`while True`, `while 1`) gets the `exception`
 *   edge a raising header has, to each `exc` target of its context, when control comes back to it: an
 *   edge into it from a node built inside it (its body's out, a `continue`, or the end of a finally a
 *   `continue` leaves through) that the METHOD reaches (L5b, decision 300). CPython's back jump
 *   (JUMP_BACKWARD) checks for an asynchronous exception, a KeyboardInterrupt or a signal handler's
 *   raise, and the exception table sends it to the enclosing handler, finally or with. With no back
 *   jump (`while True: return 1`, or one only from unreachable code: `while True: return 1; x = 2`)
 *   there is no edge.
 * - FOR: as WHILE with no truth (`true` an item, `false` none left).
 * - WITH: its body runs with a collector put before `exc` and `raise`: what the body raises also
 *   leaves the WITH (`__exit__` may suppress it). Out: the body's out plus the collected pairs, plus
 *   `(WITH, exception)`, its way on, when `items >= 2` or `storeRaises` (L5b, decision 300): what a
 *   later item's expression or `__enter__` raises, or an item's `as` store (`as o.y`, `as (p, q)`),
 *   goes to an earlier or that item's `__exit__`, which may suppress it, and control then leaves the
 *   with. Its `exception` edge to each `exc` target (what the first item's expression or `__enter__`
 *   raises: no `__exit__` suppresses it) stays. `expandFinally` lists the edges only a way on makes.
 * - TRY: the body starts from `(TRY, next)`; with handlers, its `exc` and `raise` are the first
 *   CATCH. The handlers and `orelse` run in the try's own context (the finally context below, else
 *   the enclosing one): `orelse` takes the body's out; each handler body takes `(CATCH, true)`;
 *   unless `catchAll`, `(CATCH, false)` goes to the next CATCH, or from the last to each `raise`
 *   target. Normal out: the body's (or orelse's) and every handler body's. With `star` (except*,
 *   PEP 654: each clause tests what earlier ones left), a handler body's out also goes to the next
 *   CATCH, and the last's also to each `raise` target (reading 3.2).
 * - With `final`, the body and the handlers run in a context whose `exc`, `raise`, `ret`, `brk` and
 *   `cont` (each only where the outer context has it) all lead to the FINALLY, recording the way in:
 *   exception, return, break, continue. The normal out (the way normal, when not empty) links to the
 *   FINALLY. The finally body runs in the outer context from `(FINALLY, next)`; its out, each pair
 *   keeping its own kind (reading 3.1), goes to the outer `raise` targets for the way exception,
 *   `ret` for return, `brk` for break, `cont` for continue, and is the try's out for the way normal.
 * - MATCH: the first CASE takes `(MATCH, next)`, each later one the previous `(CASE, false)` unless
 *   that case is irrefutable. Each case body takes `(CASE, true)` unless its `truth === false` (a guard
 *   the compiler folds false, L5d). Out: every case body's out, plus the last case's `(CASE, false)`
 *   unless it is irrefutable.
 *
 * U11.5 (TypeScript; controller decisions 312 and 314). Python's hook gives none of what follows (no
 * `label`, `forKind`, `backJumpRaises`, `init`, `update` or for `truth`, no `do`, `switch`, `labeled` or
 * `block` shape), and for it every node, edge, order and finally copy is exactly as above.
 * - Targets by label: the context's break and continue targets are kept per label, `''` the innermost
 *   (what an unlabelled jump takes). A loop (WHILE, FOR, DO) sets `''` for both; a SWITCH sets `''` for
 *   break only (a `continue` in a switch goes to the enclosing loop); `labeled` sets its label (below).
 *   BREAK and CONTINUE with `label` L go `next` to the targets for L (none when the context has none);
 *   without, to `''`'s. The node carries `jumpLabel` L.
 * - finally: each label is a way in of its own: break-for-L and continue-for-L, each delivered to the
 *   FINALLY recording that way, and the finally body's out going to the outer targets for that label
 *   (one FINALLY copy per way and label when expanding). The finally context has break and continue
 *   targets for exactly the labels the outer context has. Within the four kinds the order is as above
 *   (exception, return, break, continue, normal); labels of one kind in the order their ways first
 *   entered.
 * - WHILE with `backJumpRaises === false`: never the back-jump `exception` edge (decision 314); every
 *   other WHILE rule holds.
 * - FOR with `forKind`: the node carries it. `in`, `of` and `await` follow the FOR rules above.
 *   `classic`:
 *   - `init`, when present, is a STATEMENT of its type taking the frontier (an `exception` edge to each
 *     `exc` target when its header raises); the FOR takes `(init, next)` instead of the frontier.
 *   - The body takes `(FOR, true)` unless `truth === false`; `(FOR, false)`, unless `truth === true`,
 *     goes to `orelse` (or is out).
 *   - `update`, when present, is a STATEMENT taking the body's out and every `continue` of the loop
 *     (its `''` continue target, and its labels'); `(update, next)` links to the FOR (an `exception`
 *     edge when its header raises). Built even when nothing enters it. Without `update`, the body's
 *     out and the continues go to the FOR.
 *   - Out: the false way's (and orelse's) out, plus the breaks.
 *   - No FOR, of any `forKind`, gets the WHILE back-jump `exception` edge (as before: that rule is the
 *     WHILE's alone).
 * - DO: the body takes the frontier and `(DO, true)` unless `truth === false`, with breaks collecting
 *   into the loop's out and continues going to the DO; the body's out links to the DO, which has an
 *   `exception` edge to each `exc` target when its header raises. Out: `(DO, false)` unless
 *   `truth === true`, plus the breaks. No back-jump edge.
 * - SWITCH: takes the frontier (an `exception` edge when its header raises). Each non-default clause, in
 *   source order, is a CASE carrying `inSwitch`: the first takes `(SWITCH, next)`, each later one the
 *   previous `(CASE, false)`; an `exception` edge when its header raises. The default clause, wherever
 *   it stands, has no node: its body's way in is the last CASE's `(CASE, false)` (`(SWITCH, next)` when
 *   there is no non-default clause). The clause bodies run in source order, each taking its own way in
 *   (`(CASE, true)`, or the default's) plus the previous body's out (fall-through). Out: the last body's
 *   out, plus the breaks, plus, with no default clause, the last CASE's `(CASE, false)` (or
 *   `(SWITCH, next)`). A switch with no clause: out `(SWITCH, next)`.
 * - `labeled` L: its body statement runs with break targets for L collecting into its out; when the
 *   body is a loop (directly, or through more `labeled`), that loop also sets continue targets for L
 *   (its own continue target). Out: the body's out plus the breaks for L. No node.
 * - `block`: its statements run in turn from the frontier; out the list's out. No node.
 */
export function buildMethodCfg(body: SyntaxNode, hook: StatementHook): MethodCfg | undefined {
  const built = construct(body, hook, false);
  return built === undefined ? undefined : arrange(built.nodes, built.edges);
}

/**
 * `buildMethodCfg`'s nodes and edges before `arrange`. With `expand`, each finally gets one FINALLY
 * node (and one copy of its body) per way in, each copy leaving only by its own way (`expandFinally`).
 */
function construct(
  body: SyntaxNode,
  hook: StatementHook,
  expand: boolean,
): { nodes: CfgNode[]; edges: CfgEdge[]; onward: CfgEdge[] } | undefined {
  const statements = hook.methodBody(body);
  if (statements === undefined) return undefined;

  const nodes: CfgNode[] = [{ label: 'METHOD' }, { label: 'METHOD_RETURN' }];
  const edges: CfgEdge[] = [];
  const seen = new Set<string>();
  // Reachability from the METHOD, kept as edges are added (exact for this builder: see buildMethodCfg).
  const live = new Set<number>([0]);
  // Loop headers that a live edge from a later-built node enters.
  const comesBack = new Set<number>();
  const viaOnward = new Set<string>();
  const viaOther = new Set<string>();
  let failed = false;
  const exit: Dest = { type: 'node', index: 1 };
  const root: Ctx = { exc: [], raise: [exit], ret: [exit] };

  const addEdge = (from: number, to: number, kind: CfgKind, onward?: true): void => {
    const key = `${String(from)}\0${String(to)}\0${kind}`;
    if (live.has(from)) {
      live.add(to);
      if (from > to) comesBack.add(to);
    }
    (onward === true ? viaOnward : viaOther).add(key);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };
  const link = (pairs: readonly Pair[], index: number): void => {
    for (const item of pairs) addEdge(item.from, index, item.kind, item.onward);
  };
  /** The FINALLY node of `site` for `way`: made when first asked, one for every way unless expanding. */
  function finallyOf(site: Site, way: Way): number {
    const key: Way = expand ? way : 'normal';
    const known = site.copies.get(key);
    if (known !== undefined) return known;
    const index = push(ctrl('FINALLY', site.header));
    site.copies.set(key, index);
    tie(index, site.header, [], site.exc);
    return index;
  }
  /** A node edge is stored; a collector records the pair; a finally records the way in. */
  const deliver = (item: Pair, dest: Dest): void => {
    if (dest.type === 'collect') {
      dest.pairs.push(item);
      return;
    }
    if (dest.type === 'node') {
      addEdge(item.from, dest.index, item.kind, item.onward);
      return;
    }
    addEdge(item.from, finallyOf(dest.site, dest.way), item.kind, item.onward);
    dest.site.ways.add(dest.way);
  };
  const emit = (pairs: readonly Pair[], dests: readonly Dest[]): void => {
    for (const item of pairs) for (const dest of dests) deliver(item, dest);
  };
  const tie = (
    index: number,
    header: Header,
    frontier: readonly Pair[],
    exc: readonly Dest[],
  ): void => {
    link(frontier, index);
    if (header.raises) emit([pair(index, 'exception')], exc);
  };
  const spawn = (node: Headed, frontier: readonly Pair[], exc: readonly Dest[]): number => {
    const index = nodes.length;
    nodes.push(node);
    tie(index, node.header, frontier, exc);
    return index;
  };
  const push = (node: Headed): number => {
    nodes.push(node);
    return nodes.length - 1;
  };

  /** `exc`, `raise` and `ret` lead to the FINALLY; `brk` and `cont` (per label) only where the outer context has them. */
  const finallyContext = (outer: Ctx, site: Site): Ctx => {
    const lead = (way: Way): Dest => ({ type: 'finally', site, way });
    const per = (kind: 'break' | 'continue', targets: Targets): Targets =>
      new Map([...targets.keys()].map((label) => [label, [lead(`${kind}:${label}`)]]));
    return {
      exc: [lead('exception')],
      raise: [lead('exception')],
      ret: [lead('return')],
      ...(outer.brk !== undefined ? { brk: per('break', outer.brk) } : {}),
      ...(outer.cont !== undefined ? { cont: per('continue', outer.cont) } : {}),
    };
  };

  function buildList(stmts: readonly SyntaxNode[], frontier: readonly Pair[], ctx: Ctx): Pair[] {
    let incoming = frontier;
    for (const stmt of stmts) {
      if (failed) return [];
      const shape = hook.statement(stmt);
      if (shape === undefined) {
        failed = true;
        return [];
      }
      incoming = buildShape(shape, incoming, ctx);
    }
    return [...incoming];
  }

  /** A straight node: linked from the frontier, out `(it, next)`. `exc` is where a raise goes. */
  const straight = (node: Headed, frontier: readonly Pair[], exc: readonly Dest[]): Pair[] => [
    pair(spawn(node, frontier, exc), 'next'),
  ];

  function buildIf(
    shape: Extract<StatementShape, { kind: 'if' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
  ): Pair[] {
    const outs: Pair[] = [];
    let incoming = frontier;
    for (const [i, branch] of shape.branches.entries()) {
      const index = spawn(ctrl('IF', branch.header), incoming, ctx.exc);
      outs.push(
        ...buildList(branch.body, branch.truth === false ? [] : [pair(index, 'true')], ctx),
      );
      const last = i === shape.branches.length - 1;
      const falseEdge = branch.truth === true ? [] : [pair(index, 'false')];
      if (last) outs.push(...buildList(shape.orelse, falseEdge, ctx));
      else incoming = falseEdge;
    }
    return outs;
  }

  /** A FOR has no truth: `true` an item, `false` none left. A classic FOR (U11.5) has init, update and truth. */
  function buildLoop(
    shape: Extract<StatementShape, { kind: 'while' | 'for' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
    labels: readonly string[],
  ): Pair[] {
    const classic = shape.kind === 'for' && shape.forKind === 'classic';
    let entry = frontier;
    if (classic && shape.init !== undefined) {
      const init = spawn(
        { label: 'STATEMENT', type: shape.init.type, header: shape.init.header },
        frontier,
        ctx.exc,
      );
      entry = [pair(init, 'next')];
    }
    const index = spawn(
      shape.kind === 'while'
        ? ctrl('WHILE', shape.header)
        : ctrl('FOR', shape.header, shape.forKind === undefined ? {} : { forKind: shape.forKind }),
      entry,
      ctx.exc,
    );
    let update: number | undefined;
    if (classic && shape.update !== undefined) {
      update = spawn(
        { label: 'STATEMENT', type: shape.update.type, header: shape.update.header },
        [],
        ctx.exc,
      );
    }
    const back = update ?? index;
    const truth = shape.truth;
    const breaks: Pair[] = [];
    const bodyOut = buildList(shape.body, truth === false ? [] : [pair(index, 'true')], {
      ...ctx,
      brk: withTargets(ctx.brk, [''], [{ type: 'collect', pairs: breaks }]),
      cont: withTargets(ctx.cont, ['', ...labels], [{ type: 'node', index: back }]),
    });
    link(bodyOut, back);
    if (update !== undefined) link([pair(update, 'next')], index);
    if (
      shape.kind === 'while' &&
      shape.backJumpRaises !== false &&
      !shape.header.raises &&
      truth !== false &&
      comesBack.has(index)
    ) {
      emit([pair(index, 'exception')], ctx.exc);
    }
    const leaves = truth === true ? [] : [pair(index, 'false')];
    return [...buildList(shape.orelse, leaves, ctx), ...breaks];
  }

  /** `do body while (cond)`: the body first, then the DO tests; `continue` goes to the DO. */
  function buildDo(
    shape: Extract<StatementShape, { kind: 'do' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
    labels: readonly string[],
  ): Pair[] {
    const index = spawn(ctrl('DO', shape.header), [], ctx.exc);
    const breaks: Pair[] = [];
    const bodyOut = buildList(
      shape.body,
      [...frontier, ...(shape.truth === false ? [] : [pair(index, 'true')])],
      {
        ...ctx,
        brk: withTargets(ctx.brk, [''], [{ type: 'collect', pairs: breaks }]),
        cont: withTargets(ctx.cont, ['', ...labels], [{ type: 'node', index }]),
      },
    );
    link(bodyOut, index);
    return [...(shape.truth === true ? [] : [pair(index, 'false')]), ...breaks];
  }

  function buildSwitch(
    shape: Extract<StatementShape, { kind: 'switch' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
  ): Pair[] {
    const index = spawn(ctrl('SWITCH', shape.header), frontier, ctx.exc);
    // Each non-default clause is a CASE taking the previous one's false; the default has no node.
    let wayOn: readonly Pair[] = [pair(index, 'next')];
    const caseOf = new Map<Clause, number>();
    for (const clause of shape.clauses) {
      if (clause.isDefault) continue;
      const caseAt = spawn(ctrl('CASE', clause.header, { inSwitch: true }), wayOn, ctx.exc);
      caseOf.set(clause, caseAt);
      wayOn = [pair(caseAt, 'false')];
    }
    const breaks: Pair[] = [];
    const inner: Ctx = {
      ...ctx,
      brk: withTargets(ctx.brk, [''], [{ type: 'collect', pairs: breaks }]),
    };
    let previous: readonly Pair[] = [];
    for (const clause of shape.clauses) {
      const caseAt = caseOf.get(clause);
      const wayIn = caseAt === undefined ? wayOn : [pair(caseAt, 'true')];
      previous = buildList(clause.body, [...wayIn, ...previous], inner);
    }
    const hasDefault = shape.clauses.some((clause) => clause.isDefault);
    return [...previous, ...breaks, ...(hasDefault ? [] : wayOn)];
  }

  /** `label: body`: no node. `labels` are the labels of the `labeled` shapes around (for a loop's continue). */
  function buildLabeled(
    shape: Extract<StatementShape, { kind: 'labeled' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
    labels: readonly string[],
  ): Pair[] {
    const inner = hook.statement(shape.body);
    if (inner === undefined) {
      failed = true;
      return [];
    }
    const breaks: Pair[] = [];
    const out = buildShape(
      inner,
      frontier,
      { ...ctx, brk: withTargets(ctx.brk, [shape.label], [{ type: 'collect', pairs: breaks }]) },
      [...labels, shape.label],
    );
    return [...out, ...breaks];
  }

  function buildWith(
    shape: Extract<StatementShape, { kind: 'with' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
  ): Pair[] {
    const index = spawn(ctrl('WITH', shape.header), frontier, ctx.exc);
    const collected: Pair[] = [];
    const collector: Dest = { type: 'collect', pairs: collected };
    const bodyOut = buildList(shape.body, [pair(index, 'next')], {
      ...ctx,
      exc: [collector, ...ctx.exc],
      raise: [collector, ...ctx.raise],
    });
    const wayOn: Pair[] =
      shape.items >= 2 || shape.storeRaises
        ? [{ from: index, kind: 'exception', onward: true }]
        : [];
    return [...bodyOut, ...collected, ...wayOn];
  }

  function buildTry(
    shape: Extract<StatementShape, { kind: 'try' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
  ): Pair[] {
    const index = spawn(ctrl('TRY', shape.header), frontier, ctx.exc);
    const catches = shape.handlers.map((handler) => push(ctrl('CATCH', handler.header)));
    const final = shape.final;
    const site: Site | undefined =
      final === undefined
        ? undefined
        : { header: final.header, exc: ctx.exc, ways: new Set(), copies: new Map() };
    const base = site === undefined ? ctx : finallyContext(ctx, site);
    const first = catches[0];
    const caught: Dest | undefined =
      first === undefined ? undefined : { type: 'node', index: first };
    const bodyCtx: Ctx = caught === undefined ? base : { ...base, exc: [caught], raise: [caught] };
    const bodyOut = buildList(shape.body, [pair(index, 'next')], bodyCtx);
    const handlerOuts: Pair[] = [];
    for (const [i, handler] of shape.handlers.entries()) {
      const catchAt = catches[i];
      if (catchAt === undefined) continue;
      tie(catchAt, handler.header, [], base.exc);
      const handlerOut = buildList(handler.body, [pair(catchAt, 'true')], base);
      handlerOuts.push(...handlerOut);
      const onward = [
        ...(handler.catchAll ? [] : [pair(catchAt, 'false')]),
        ...(shape.star ? handlerOut : []),
      ];
      const next = catches[i + 1];
      if (next !== undefined) link(onward, next);
      else emit(onward, base.raise);
    }
    const normal = [...buildList(shape.orelse, bodyOut, base), ...handlerOuts];
    if (site === undefined || final === undefined) return normal;
    if (normal.length > 0) emit(normal, [{ type: 'finally', site, way: 'normal' }]);
    if (site.copies.size === 0) finallyOf(site, 'normal');
    const out: Pair[] = [];
    for (const [way, at] of site.copies) {
      const ways = expand ? new Set(site.ways.has(way) ? [way] : []) : site.ways;
      const finOut = buildList(final.body, [pair(at, 'next')], ctx);
      if (ways.has('exception')) emit(finOut, ctx.raise);
      if (ways.has('return')) emit(finOut, ctx.ret);
      for (const [kind, targets] of [
        ['break:', ctx.brk],
        ['continue:', ctx.cont],
      ] as const) {
        for (const entered of ways) {
          if (!entered.startsWith(kind)) continue;
          const dests = targets?.get(entered.slice(kind.length));
          if (dests !== undefined) emit(finOut, dests);
        }
      }
      if (ways.has('normal')) out.push(...finOut);
    }
    return out;
  }

  function buildMatch(
    shape: Extract<StatementShape, { kind: 'match' }>,
    frontier: readonly Pair[],
    ctx: Ctx,
  ): Pair[] {
    const index = spawn(ctrl('MATCH', shape.header), frontier, ctx.exc);
    const outs: Pair[] = [];
    let incoming: readonly Pair[] = [pair(index, 'next')];
    for (const [i, item] of shape.cases.entries()) {
      const caseAt = spawn(ctrl('CASE', item.header), incoming, ctx.exc);
      outs.push(...buildList(item.body, item.truth === false ? [] : [pair(caseAt, 'true')], ctx));
      const last = i === shape.cases.length - 1;
      const falseEdge = item.irrefutable ? [] : [pair(caseAt, 'false')];
      if (last) outs.push(...falseEdge);
      else incoming = falseEdge;
    }
    return outs;
  }

  function buildShape(
    shape: StatementShape,
    frontier: readonly Pair[],
    ctx: Ctx,
    labels: readonly string[] = [],
  ): Pair[] {
    switch (shape.kind) {
      case 'statement':
        return straight(
          { label: 'STATEMENT', type: shape.type, header: shape.header },
          frontier,
          shape.type === 'assert' ? ctx.raise : ctx.exc,
        );
      case 'import':
        return straight({ label: 'IMPORT', header: shape.header }, frontier, ctx.exc);
      case 'return': {
        const index = spawn({ label: 'RETURN', header: shape.header }, frontier, ctx.exc);
        emit([pair(index, 'next')], ctx.ret);
        return [];
      }
      case 'throw': {
        const index = push(ctrl('THROW', shape.header));
        link(frontier, index);
        emit([pair(index, 'exception')], ctx.raise);
        return [];
      }
      case 'break':
      case 'continue': {
        const index = spawn(
          ctrl(
            shape.kind === 'break' ? 'BREAK' : 'CONTINUE',
            shape.header,
            shape.label === undefined ? {} : { jumpLabel: shape.label },
          ),
          frontier,
          ctx.exc,
        );
        const dests = (shape.kind === 'break' ? ctx.brk : ctx.cont)?.get(shape.label ?? '');
        if (dests !== undefined) emit([pair(index, 'next')], dests);
        return [];
      }
      case 'if':
        return buildIf(shape, frontier, ctx);
      case 'while':
      case 'for':
        return buildLoop(shape, frontier, ctx, labels);
      case 'do':
        return buildDo(shape, frontier, ctx, labels);
      case 'switch':
        return buildSwitch(shape, frontier, ctx);
      case 'labeled':
        return buildLabeled(shape, frontier, ctx, labels);
      case 'block':
        return buildList(shape.body, frontier, ctx);
      case 'with':
        return buildWith(shape, frontier, ctx);
      case 'try':
        return buildTry(shape, frontier, ctx);
    }
    return buildMatch(shape, frontier, ctx);
  }

  const out = buildList(statements, [pair(0, 'next')], root);
  if (failed) return undefined;
  link(out, 1);
  const onward = edges.filter((edge) => {
    const key = `${String(edge.from)}\0${String(edge.to)}\0${edge.kind}`;
    return viaOnward.has(key) && !viaOther.has(key);
  });
  return { nodes, edges, onward };
}

/**
 * REAL (L3): `cfg` (buildMethodCfg's answer for this `body` and `hook`) with each finally body copied
 * once per way in (L1 design note §2): the graph the CDG is computed on (cdg.ts).
 *
 * When `cfg` holds no FINALLY and no WITH: `{ origin: [0, 1, ..., cfg.nodes.length - 1], edges:
 * cfg.edges }`.
 *
 * Otherwise the body is built again by buildMethodCfg's rules, changed only at a try with `final`:
 * instead of one FINALLY and one finally body, one copy of both per way that enters it (exception,
 * return, break, continue, as buildMethodCfg records each, and normal: the try's normal out), made when
 * that way first enters. A copy is entered only by its own way's pairs, and its finally body's out goes
 * only to its own way's targets: the outer `raise` targets for exception, `ret` for return, `brk` for
 * break, `cont` for continue, and the try's out for normal. A FINALLY no way enters gets one copy with
 * no exit, as stored. A finally body inside a finally body is copied within each copy. Every other
 * node, edge and rule is buildMethodCfg's. With no FINALLY the copies are the nodes themselves.
 *
 * `onward` (L5b): each `exception` edge from a WITH copy that its way on delivers and no delivery to
 * one of its `exc` targets also makes (when a with is the last statement of an outer with's body,
 * both reach the code after the outer with: that edge is not listed). Absent when there is none.
 *
 * `origin[i]` is the index in `cfg.nodes` of the node expanded node i copies, matched by its label, its
 * type (a STATEMENT's or CONTROL_STRUCTURE's) and its header node's start and end offsets: `[0]` the
 * METHOD, `[1]` the METHOD_RETURN. Projecting each expanded edge onto `origin` (kind kept) gives
 * exactly `cfg.edges`, and every node of `cfg` has at least one copy. Expanded nodes are in build
 * order, not sorted; `edges` one per (from, to, kind), in no promised order. `undefined` when the body
 * cannot be built or a copy matches no node of `cfg` (neither happens for the body and hook that built
 * `cfg`).
 */
export function expandFinally(
  body: SyntaxNode,
  hook: StatementHook,
  cfg: MethodCfg,
): ExpandedCfg | undefined {
  const needsBuild = cfg.nodes.some(
    (node) =>
      node.label === 'CONTROL_STRUCTURE' && (node.type === 'FINALLY' || node.type === 'WITH'),
  );
  if (!needsBuild) return { origin: cfg.nodes.map((_, index) => index), edges: cfg.edges };
  const built = construct(body, hook, true);
  if (built === undefined) return undefined;
  const indexOfKey = new Map<string, number>();
  for (const [index, node] of cfg.nodes.entries()) indexOfKey.set(keyOf(node), index);
  const origin: number[] = [];
  for (const node of built.nodes) {
    const index = indexOfKey.get(keyOf(node));
    if (index === undefined) return undefined;
    origin.push(index);
  }
  return {
    origin,
    edges: built.edges,
    ...(built.onward.length > 0 ? { onward: built.onward } : {}),
  };
}

/** A node's identity across the two builds: its label, type and header offsets. */
const keyOf = (node: CfgNode): string => {
  if (!('header' in node)) return node.label;
  const type = node.label === 'STATEMENT' || node.label === 'CONTROL_STRUCTURE' ? node.type : '';
  return `${node.label}:${type}@${String(node.header.node.startIndex)}-${String(node.header.node.endIndex)}`;
};

/** `[0]` METHOD, `[1]` METHOD_RETURN, then header starts; edges by from, to, then CFG_KIND. */
function arrange(nodes: readonly CfgNode[], edges: readonly CfgEdge[]): MethodCfg {
  const sorted = nodes.slice(0, 2);
  const remap = nodes.map((_, index) => index);
  const tail = nodes.slice(2).map((node, offset) => ({ node, old: offset + 2 }));
  tail.sort((a, b) => startOf(a.node) - startOf(b.node));
  for (const item of tail) {
    remap[item.old] = sorted.length;
    sorted.push(item.node);
  }
  const ordered: CfgEdge[] = [];
  for (const edge of edges) {
    const from = remap[edge.from];
    const to = remap[edge.to];
    if (from !== undefined && to !== undefined) ordered.push({ from, to, kind: edge.kind });
  }
  ordered.sort(
    (a, b) =>
      a.from - b.from || a.to - b.to || (KIND_RANK.get(a.kind) ?? 0) - (KIND_RANK.get(b.kind) ?? 0),
  );
  const next: number[][] = sorted.map(() => []);
  for (const edge of ordered) next[edge.from]?.push(edge.to);
  const reach = new Set<number>([0]);
  const stack = [0];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    for (const to of next[current] ?? []) {
      if (reach.has(to)) continue;
      reach.add(to);
      stack.push(to);
    }
  }
  const unreachable: number[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    if (!reach.has(index)) unreachable.push(index);
  }
  return { nodes: sorted, edges: ordered, unreachable };
}
