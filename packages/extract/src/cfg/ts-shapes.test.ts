// The shared statement-tier code on TypeScript's shapes (L6.1, U11.5; controller decisions 312 and 314):
// switch, do, labels, blocks, the classic for, the WHILE back-jump flag, and what emit and the dataflow
// cuts do with them. No grammar: a fake hook reads hand-made shapes over fake nodes, so these tests
// pin the builder's own rules. Every expected edge is derived by hand from the U11.5 rules in build.ts's
// buildMethodCfg contract, dataflow.ts's cut rules and emit.ts's property rules, never from running
// the code. A node is named by the text of its header node: METHOD and EXIT (METHOD_RETURN) by label.
import { formatRange, isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { ElementBuilder } from '../builder';
import type { NodeElement, SyntaxNode } from '../contract';
import { buildMethodCfg, expandFinally } from './build';
import { reachingDefinitions } from './dataflow';
import { emitMethodTier, nodeKey } from './emit';
import type {
  CfgNode,
  Clause,
  FlowEvent,
  FlowHook,
  ForKind,
  Header,
  MethodCfg,
  NodeFlow,
  StatementHook,
  StatementShape,
  StatementType,
} from './types';

// ── A tape of fake nodes ──
// Nodes are made in source pre-order: a compound's node opens before its parts and closes after them,
// so a part's start and end lie within its compound's (what dataflow's back-edge rule reads). Row and
// startIndex are the opening count, so source order is the order the helpers are called in.

interface Tape {
  readonly shapes: Map<SyntaxNode, StatementShape>;
  open(name: string): SyntaxNode & { endIndex: number };
  /** Ends a compound at the current count: after its parts, at the next sibling's start. */
  close(node: SyntaxNode & { endIndex: number }): void;
  leaf(name: string): SyntaxNode;
}

function tape(): Tape {
  let count = 0;
  const shapes = new Map<SyntaxNode, StatementShape>();
  const open = (name: string): SyntaxNode & { endIndex: number } => {
    const at = count;
    count += 1;
    const node = {
      type: 'fake',
      text: name,
      startIndex: at,
      endIndex: at + 1,
      startPosition: { row: at, column: 0 },
      endPosition: { row: at, column: 1 },
      namedChildren: [],
      childForFieldName: () => null,
    };
    return node;
  };
  return {
    shapes,
    open,
    close: (node) => {
      node.endIndex = count;
    },
    leaf: (name) => open(name),
  };
}

let T: Tape = tape();
const close = (node: SyntaxNode & { endIndex: number }): void => T.close(node);

interface HeadOptions {
  readonly raises?: boolean;
  readonly calls?: readonly SyntaxNode[];
  readonly closures?: readonly SyntaxNode[];
}
const head = (node: SyntaxNode, options: HeadOptions = {}): Header => ({
  node,
  raises: options.raises ?? false,
  calls: options.calls ?? [],
  ...(options.closures !== undefined ? { closures: options.closures } : {}),
});

function stmt(name: string, options: HeadOptions & { type?: StatementType } = {}): SyntaxNode {
  const node = T.leaf(name);
  T.shapes.set(node, {
    kind: 'statement',
    type: options.type ?? 'expression',
    header: head(node, options),
  });
  return node;
}
function jump(kind: 'break' | 'continue', name: string, label?: string): SyntaxNode {
  const node = T.leaf(name);
  T.shapes.set(node, { kind, header: head(node), ...(label !== undefined ? { label } : {}) });
  return node;
}
const brk = (name: string, label?: string): SyntaxNode => jump('break', name, label);
const cont = (name: string, label?: string): SyntaxNode => jump('continue', name, label);

function ifS(
  name: string,
  body: () => SyntaxNode[],
  orelse: () => SyntaxNode[] = () => [],
): SyntaxNode {
  const node = T.open(name);
  const b = body();
  const e = orelse();
  close(node);
  T.shapes.set(node, {
    kind: 'if',
    branches: [{ header: head(node), truth: undefined, body: b }],
    orelse: e,
  });
  return node;
}

function whileS(
  name: string,
  body: () => SyntaxNode[],
  options: { truth?: boolean; backJumpRaises?: false; raises?: boolean } = {},
): SyntaxNode {
  const node = T.open(name);
  const b = body();
  close(node);
  T.shapes.set(node, {
    kind: 'while',
    header: head(node, { raises: options.raises ?? false }),
    truth: options.truth,
    body: b,
    orelse: [],
    ...(options.backJumpRaises === false ? { backJumpRaises: false } : {}),
  });
  return node;
}

function forOf(name: string, body: () => SyntaxNode[], forKind: ForKind = 'of'): SyntaxNode {
  const node = T.open(name);
  const b = body();
  close(node);
  T.shapes.set(node, { kind: 'for', header: head(node), body: b, orelse: [], forKind });
  return node;
}

/** `for (init; test; update) body`: init and update are named parts (absent when not given). */
function forC(
  name: string,
  parts: {
    init?: string;
    update?: string;
    truth?: boolean;
    raises?: { init?: boolean; update?: boolean };
  },
  body: () => SyntaxNode[],
): SyntaxNode {
  const node = T.open(name);
  const init = parts.init === undefined ? undefined : T.leaf(parts.init);
  const update = parts.update === undefined ? undefined : T.leaf(parts.update);
  const b = body();
  close(node);
  T.shapes.set(node, {
    kind: 'for',
    header: head(node),
    body: b,
    orelse: [],
    forKind: 'classic',
    ...(init !== undefined
      ? { init: { type: 'variable', header: head(init, { raises: parts.raises?.init ?? false }) } }
      : {}),
    ...(update !== undefined
      ? {
          update: {
            type: 'expression',
            header: head(update, { raises: parts.raises?.update ?? false }),
          },
        }
      : {}),
    ...(parts.truth !== undefined ? { truth: parts.truth } : {}),
  });
  return node;
}

function doS(
  name: string,
  body: () => SyntaxNode[],
  options: { truth?: boolean; raises?: boolean } = {},
): SyntaxNode {
  const node = T.open(name);
  const b = body();
  close(node);
  T.shapes.set(node, {
    kind: 'do',
    header: head(node, { raises: options.raises ?? false }),
    truth: options.truth,
    body: b,
  });
  return node;
}

/** A clause: `case <name>:` (a CASE node) or, with `isDefault`, `default:` (none). */
function clause(name: string, body: () => SyntaxNode[], isDefault = false): Clause {
  const node = T.open(name);
  const b = body();
  close(node);
  return { header: head(node), isDefault, body: b };
}
const dflt = (name: string, body: () => SyntaxNode[]): Clause => clause(name, body, true);

function switchS(name: string, clauses: () => Clause[]): SyntaxNode {
  const node = T.open(name);
  const list = clauses();
  close(node);
  T.shapes.set(node, { kind: 'switch', header: head(node), clauses: list });
  return node;
}

function labeled(label: string, body: () => SyntaxNode): SyntaxNode {
  const node = T.open(`${label}:`);
  const b = body();
  close(node);
  T.shapes.set(node, { kind: 'labeled', header: head(node), label, body: b });
  return node;
}

function block(body: () => SyntaxNode[]): SyntaxNode {
  const node = T.open('{}');
  const b = body();
  close(node);
  T.shapes.set(node, { kind: 'block', header: head(node), body: b });
  return node;
}

/** `try { body } catch (K) { handler } finally { final }`: CATCH `K` is catch-all, as in JavaScript. */
function tryS(
  name: string,
  body: () => SyntaxNode[],
  parts: { catch?: [string, () => SyntaxNode[]]; finally?: [string, () => SyntaxNode[]] },
): SyntaxNode {
  const node = T.open(name);
  const b = body();
  const handlers =
    parts.catch === undefined
      ? []
      : (() => {
          const [catchName, handlerBody] = parts.catch;
          const at = T.open(catchName);
          const hb = handlerBody();
          close(at);
          return [{ header: head(at), catchAll: true, body: hb }];
        })();
  const final =
    parts.finally === undefined
      ? undefined
      : (() => {
          const [finName, finBody] = parts.finally;
          const at = T.open(finName);
          const fb = finBody();
          close(at);
          return { header: head(at), body: fb };
        })();
  close(node);
  T.shapes.set(node, {
    kind: 'try',
    header: head(node),
    star: false,
    body: b,
    handlers,
    orelse: [],
    ...(final !== undefined ? { final } : {}),
  });
  return node;
}

/** A METHOD whose body is `statements()`: a fresh tape, the body node, and the hook over it. */
function method(statements: () => SyntaxNode[]): { body: SyntaxNode; hook: StatementHook } {
  T = tape();
  const body = T.open('body');
  const list = statements();
  close(body);
  const shapes = T.shapes;
  return {
    body,
    hook: {
      methodBody: (node) => (node === body ? list : undefined),
      statement: (node) => shapes.get(node),
    },
  };
}

function tag(node: CfgNode | undefined): string {
  if (node === undefined) return '?';
  if (!('header' in node)) return node.label === 'METHOD' ? 'METHOD' : 'EXIT';
  return node.header.node.text;
}

function cfgOf(statements: () => SyntaxNode[]): MethodCfg {
  const { body, hook } = method(statements);
  const cfg = buildMethodCfg(body, hook);
  if (cfg === undefined) throw new Error('no CFG');
  return cfg;
}

/** The edges as `FROM -kind-> TO`, sorted as text, and the unreachable nodes' names, sorted. */
function flow(statements: () => SyntaxNode[]): { edges: string[]; unreachable: string[] } {
  const cfg = cfgOf(statements);
  return {
    edges: cfg.edges
      .map((e) => `${tag(cfg.nodes[e.from])} -${e.kind}-> ${tag(cfg.nodes[e.to])}`)
      .toSorted(),
    unreachable: cfg.unreachable.map((i) => tag(cfg.nodes[i])).toSorted(),
  };
}

function sorted(text: string): string[] {
  return text
    .split('\n')
    .map((row) => row.trim())
    .filter((row) => row !== '')
    .toSorted();
}

/** The CONTROL_STRUCTURE named `text` in `cfg`. */
function control(cfg: MethodCfg, text: string): Extract<CfgNode, { label: 'CONTROL_STRUCTURE' }> {
  const found = cfg.nodes.find((node) => tag(node) === text);
  if (found === undefined || found.label !== 'CONTROL_STRUCTURE') throw new Error(`no ${text}`);
  return found;
}

// ── buildMethodCfg ──

const LABEL_BREAK = (): SyntaxNode[] => [
  labeled('L', () => whileS('W1', () => [whileS('W2', () => [brk('B', 'L')]), stmt('a')])),
  stmt('z'),
];

const LABEL_CONTINUE = (): SyntaxNode[] => [
  labeled('L', () => forOf('F1', () => [forOf('F2', () => [cont('C', 'L')]), stmt('b')])),
];

describe('buildMethodCfg (U11.5): labelled break and continue', () => {
  it('break L leaves the labelled outer loop from an inner one; the BREAK carries jumpLabel L', () => {
    // L: while (W1) { while (W2) { break L; } a; }  z;
    expect(flow(LABEL_BREAK)).toEqual({
      edges: sorted(`
        METHOD -next-> W1
        W1 -true-> W2
        W2 -true-> B
        B -next-> z
        W2 -false-> a
        a -next-> W1
        W1 -false-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
    const cfg = cfgOf(LABEL_BREAK);
    expect(control(cfg, 'B').jumpLabel).toBe('L');
    expect(control(cfg, 'W2').jumpLabel).toBeUndefined();
  });

  it('continue L goes to the labelled outer FOR, not the inner one; FOR carries its forKind', () => {
    // L: for (x of F1) { for (y of F2) { continue L; } b; }
    expect(flow(LABEL_CONTINUE)).toEqual({
      edges: sorted(`
        METHOD -next-> F1
        F1 -true-> F2
        F2 -true-> C
        C -next-> F1
        F2 -false-> b
        b -next-> F1
        F1 -false-> EXIT
      `),
      unreachable: [],
    });
    const cfg = cfgOf(LABEL_CONTINUE);
    expect(control(cfg, 'F1').forKind).toBe('of');
    expect(control(cfg, 'C').jumpLabel).toBe('L');
  });

  it('two labels on one loop: continue A goes back to it, break B leaves it', () => {
    // A: B: while (W) { if (I) { continue A; } break B; }
    expect(
      flow(() => [
        labeled('A', () =>
          labeled('B', () => whileS('W', () => [ifS('I', () => [cont('K', 'A')]), brk('X', 'B')])),
        ),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> W
        W -true-> I
        I -true-> K
        K -next-> W
        I -false-> X
        X -next-> EXIT
        W -false-> EXIT
      `),
      unreachable: [],
    });
  });

  it('break L out of a labelled block goes after the block; the block itself is no node', () => {
    // L: { a; if (I) { break L; } b; }  z;
    expect(
      flow(() => [
        labeled('L', () => block(() => [stmt('a'), ifS('I', () => [brk('B', 'L')]), stmt('b')])),
        stmt('z'),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> a
        a -next-> I
        I -true-> B
        B -next-> z
        I -false-> b
        b -next-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('an unlabelled break inside a labelled block leaves the enclosing loop, not the block', () => {
    // while (W) { L: { if (I) { break; } b; } a; }
    expect(
      flow(() => [
        whileS('W', () => [
          labeled('L', () => block(() => [ifS('I', () => [brk('B')]), stmt('b')])),
          stmt('a'),
        ]),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> W
        W -true-> I
        I -true-> B
        B -next-> EXIT
        I -false-> b
        b -next-> a
        a -next-> W
        W -false-> EXIT
      `),
      unreachable: [],
    });
  });

  it('break L out of a labelled block through a finally: the finally body goes after the block', () => {
    // L: { try { break L; } finally { f; } }  z;
    expect(
      flow(() => [
        labeled('L', () =>
          block(() => [tryS('T', () => [brk('B', 'L')], { finally: ['FIN', () => [stmt('f')]] })]),
        ),
        stmt('z'),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> B
        B -next-> FIN
        FIN -next-> f
        f -next-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('an unlabelled block runs its statements in turn', () => {
    expect(flow(() => [block(() => [stmt('a'), block(() => [stmt('b')])]), stmt('c')])).toEqual({
      edges: sorted(`
        METHOD -next-> a
        a -next-> b
        b -next-> c
        c -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

const SWITCH_MIDDLE_DEFAULT = (): SyntaxNode[] => [
  switchS('S', () => [
    clause('C1', () => [stmt('a')]),
    dflt('D', () => [stmt('d')]),
    clause('C3', () => [stmt('c'), brk('B')]),
  ]),
  stmt('z'),
];

describe('buildMethodCfg (U11.5): switch', () => {
  it('falls through in source order, default in the middle taking the last CASE false', () => {
    // switch (S) { case C1: a; default: d; case C3: c; break; }  z;
    expect(flow(SWITCH_MIDDLE_DEFAULT)).toEqual({
      edges: sorted(`
        METHOD -next-> S
        S -next-> C1
        C1 -true-> a
        C1 -false-> C3
        C3 -true-> c
        C3 -false-> d
        a -next-> d
        d -next-> c
        c -next-> B
        B -next-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
    const cfg = cfgOf(SWITCH_MIDDLE_DEFAULT);
    expect(cfg.nodes.some((node) => tag(node) === 'D')).toBe(false);
    expect(control(cfg, 'C1').inSwitch).toBe(true);
    expect(control(cfg, 'C3').inSwitch).toBe(true);
    expect(control(cfg, 'C1').type).toBe('CASE');
    expect(control(cfg, 'S').type).toBe('SWITCH');
  });

  it('empty case bodies fall into the next one; with no default the last CASE false is out', () => {
    // switch (S) { case C1: case C2: a; break; case C3: b; }  z;
    expect(
      flow(() => [
        switchS('S', () => [
          clause('C1', () => []),
          clause('C2', () => [stmt('a'), brk('B')]),
          clause('C3', () => [stmt('b')]),
        ]),
        stmt('z'),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> S
        S -next-> C1
        C1 -true-> a
        C1 -false-> C2
        C2 -true-> a
        C2 -false-> C3
        a -next-> B
        B -next-> z
        C3 -true-> b
        b -next-> z
        C3 -false-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('only a default: SWITCH next enters its body; no clause at all: SWITCH next is out', () => {
    expect(flow(() => [switchS('S', () => [dflt('D', () => [stmt('d')])]), stmt('z')])).toEqual({
      edges: sorted(`
        METHOD -next-> S
        S -next-> d
        d -next-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
    expect(flow(() => [switchS('S', () => []), stmt('z')])).toEqual({
      edges: sorted(`
        METHOD -next-> S
        S -next-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a default first: its body takes the last CASE false and falls into the first case body', () => {
    // switch (S) { default: d; case C1: a; }
    expect(
      flow(() => [
        switchS('S', () => [dflt('D', () => [stmt('d')]), clause('C1', () => [stmt('a')])]),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> S
        S -next-> C1
        C1 -false-> d
        d -next-> a
        C1 -true-> a
        a -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('in a loop, continue goes to the loop and break leaves only the switch', () => {
    // while (W) { switch (S) { case C: continue; default: break; } a; }
    expect(
      flow(() => [
        whileS('W', () => [
          switchS('S', () => [clause('C', () => [cont('K')]), dflt('D', () => [brk('B')])]),
          stmt('a'),
        ]),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> W
        W -true-> S
        S -next-> C
        C -true-> K
        K -next-> W
        C -false-> B
        B -next-> a
        a -next-> W
        W -false-> EXIT
      `),
      unreachable: [],
    });
  });

  it('break L from inside a switch leaves the labelled loop around it', () => {
    // L: while (W) { switch (S) { case C: break L; } a; }  z;
    expect(
      flow(() => [
        labeled('L', () =>
          whileS('W', () => [switchS('S', () => [clause('C', () => [brk('B', 'L')])]), stmt('a')]),
        ),
        stmt('z'),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> W
        W -true-> S
        S -next-> C
        C -true-> B
        B -next-> z
        C -false-> a
        a -next-> W
        W -false-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a raising SWITCH and CASE each get an exception edge to the enclosing catch', () => {
    // try { switch (S!) { case C!: a; } } catch (K) {}
    const { body, hook } = method(() => [
      tryS(
        'T',
        () => {
          const node = T.open('S');
          const at = T.open('C');
          const a = stmt('a');
          close(at);
          close(node);
          T.shapes.set(node, {
            kind: 'switch',
            header: head(node, { raises: true }),
            clauses: [{ header: head(at, { raises: true }), isDefault: false, body: [a] }],
          });
          return [node];
        },
        { catch: ['K', () => []] },
      ),
    ]);
    const cfg = buildMethodCfg(body, hook);
    if (cfg === undefined) throw new Error('no CFG');
    expect(
      cfg.edges
        .map((e) => `${tag(cfg.nodes[e.from])} -${e.kind}-> ${tag(cfg.nodes[e.to])}`)
        .toSorted(),
    ).toEqual(
      sorted(`
        METHOD -next-> T
        T -next-> S
        S -exception-> K
        S -next-> C
        C -exception-> K
        C -true-> a
        C -false-> EXIT
        a -next-> EXIT
        K -true-> EXIT
      `),
    );
  });
});

describe('buildMethodCfg (U11.5): do-while', () => {
  it('the body runs first; continue goes to the DO; DO true goes back to the body', () => {
    // do { a; if (I) { continue; } b; } while (D);  z;
    expect(
      flow(() => [doS('D', () => [stmt('a'), ifS('I', () => [cont('K')]), stmt('b')]), stmt('z')]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> a
        a -next-> I
        I -true-> K
        K -next-> D
        I -false-> b
        b -next-> D
        D -true-> a
        D -false-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a body that always breaks leaves the DO unreachable, its edges kept', () => {
    // do { break; } while (D);  z;
    expect(flow(() => [doS('D', () => [brk('B')]), stmt('z')])).toEqual({
      edges: sorted(`
        METHOD -next-> B
        B -next-> z
        D -true-> B
        D -false-> z
        z -next-> EXIT
      `),
      unreachable: ['D'],
    });
  });

  it('an empty body loops on the DO itself; while (true) has no false edge', () => {
    expect(flow(() => [doS('D', () => [])])).toEqual({
      edges: sorted(`
        METHOD -next-> D
        D -true-> D
        D -false-> EXIT
      `),
      unreachable: [],
    });
    expect(flow(() => [doS('D', () => [stmt('a')], { truth: true }), stmt('z')])).toEqual({
      edges: sorted(`
        METHOD -next-> a
        a -next-> D
        D -true-> a
        z -next-> EXIT
      `),
      unreachable: ['EXIT', 'z'],
    });
  });

  it('while (false) runs the body once: no true edge', () => {
    expect(flow(() => [doS('D', () => [stmt('a')], { truth: false })])).toEqual({
      edges: sorted(`
        METHOD -next-> a
        a -next-> D
        D -false-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a raising DO condition gets an exception edge to the catch, and no back-jump edge', () => {
    // try { do { a; } while (D!); } catch (K) {}
    const { body, hook } = method(() => [
      tryS('T', () => [doS('D', () => [stmt('a')], { raises: true })], { catch: ['K', () => []] }),
    ]);
    const cfg = buildMethodCfg(body, hook);
    if (cfg === undefined) throw new Error('no CFG');
    expect(
      cfg.edges
        .map((e) => `${tag(cfg.nodes[e.from])} -${e.kind}-> ${tag(cfg.nodes[e.to])}`)
        .toSorted(),
    ).toEqual(
      sorted(`
        METHOD -next-> T
        T -next-> a
        a -next-> D
        D -true-> a
        D -false-> EXIT
        D -exception-> K
        K -true-> EXIT
      `),
    );
  });
});

const CLASSIC_FOR = (): SyntaxNode[] => [
  forC('F', { init: 'I', update: 'U' }, () => [stmt('a'), ifS('X', () => [cont('K')]), stmt('b')]),
  stmt('z'),
];

describe('buildMethodCfg (U11.5): no back-jump edge on a DO or a classic FOR', () => {
  it('a DO whose condition does not raise has no exception edge, so the catch is unreachable', () => {
    // try { do { a; } while (D); } catch (K) {}
    expect(
      flow(() => [tryS('T', () => [doS('D', () => [stmt('a')])], { catch: ['K', () => []] })]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> a
        a -next-> D
        D -true-> a
        D -false-> EXIT
        K -true-> EXIT
      `),
      unreachable: ['K'],
    });
  });

  it('for (;;) with a body that comes back has no exception edge either', () => {
    // try { for (;;) { a; } } catch (K) {}
    expect(
      flow(() => [
        tryS('T', () => [forC('F', { truth: true }, () => [stmt('a')])], {
          catch: ['K', () => []],
        }),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> F
        F -true-> a
        a -next-> F
        K -true-> EXIT
      `),
      unreachable: ['EXIT', 'K'],
    });
  });
});

describe('buildMethodCfg (U11.5): the classic for', () => {
  it('init, then the FOR test; continue and the body go to the update, which goes back to the FOR', () => {
    // for (I; F; U) { a; if (X) { continue; } b; }  z;
    expect(flow(CLASSIC_FOR)).toEqual({
      edges: sorted(`
        METHOD -next-> I
        I -next-> F
        F -true-> a
        a -next-> X
        X -true-> K
        K -next-> U
        X -false-> b
        b -next-> U
        U -next-> F
        F -false-> z
        z -next-> EXIT
      `),
      unreachable: [],
    });
    const cfg = cfgOf(CLASSIC_FOR);
    expect(control(cfg, 'F').forKind).toBe('classic');
    const init = cfg.nodes.find((node) => tag(node) === 'I');
    const update = cfg.nodes.find((node) => tag(node) === 'U');
    expect(init?.label === 'STATEMENT' ? init.type : init?.label).toBe('variable');
    expect(update?.label === 'STATEMENT' ? update.type : update?.label).toBe('expression');
  });

  it('for (;;): no init, no update, no false edge; a break is the only way out', () => {
    expect(
      flow(() => [
        forC('F', { truth: true }, () => [ifS('X', () => [brk('B')]), stmt('a')]),
        stmt('z'),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> F
        F -true-> X
        X -true-> B
        B -next-> z
        X -false-> a
        a -next-> F
        z -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a test that is literally false: the body and the update are built but unreachable', () => {
    expect(
      flow(() => [forC('F', { init: 'I', update: 'U', truth: false }, () => [stmt('a')])]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> I
        I -next-> F
        F -false-> EXIT
        a -next-> U
        U -next-> F
      `),
      unreachable: ['U', 'a'],
    });
  });

  it('an update nothing enters is still built: unreachable, its edge back to the FOR kept', () => {
    // for (I; F; U) { break; }  z;
    expect(
      flow(() => [forC('F', { init: 'I', update: 'U' }, () => [brk('B')]), stmt('z')]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> I
        I -next-> F
        F -true-> B
        B -next-> z
        F -false-> z
        U -next-> F
        z -next-> EXIT
      `),
      unreachable: ['U'],
    });
  });

  it('a raising init and update each get an exception edge to the catch', () => {
    // try { for (I!; F; U!) { a; } } catch (K) {}
    expect(
      flow(() => [
        tryS(
          'T',
          () => [
            forC('F', { init: 'I', update: 'U', raises: { init: true, update: true } }, () => [
              stmt('a'),
            ]),
          ],
          { catch: ['K', () => []] },
        ),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> I
        I -exception-> K
        I -next-> F
        F -true-> a
        a -next-> U
        U -exception-> K
        U -next-> F
        F -false-> EXIT
        K -true-> EXIT
      `),
      unreachable: [],
    });
  });

  it('continue through a finally reaches the update', () => {
    // for (I; F; U) { try { continue; } finally { f; } }
    expect(
      flow(() => [
        forC('F', { init: 'I', update: 'U' }, () => [
          tryS('T', () => [cont('K')], { finally: ['FIN', () => [stmt('f')]] }),
        ]),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> I
        I -next-> F
        F -true-> T
        T -next-> K
        K -next-> FIN
        FIN -next-> f
        f -next-> U
        U -next-> F
        F -false-> EXIT
      `),
      unreachable: [],
    });
  });
});

// try { while (true) { a; } } catch (K) {}   (the header does not raise)
const loop = (backJumpRaises?: false) => (): SyntaxNode[] => [
  tryS(
    'T',
    () => [
      whileS('W', () => [stmt('a')], {
        truth: true,
        ...(backJumpRaises === false ? { backJumpRaises } : {}),
      }),
    ],
    { catch: ['K', () => []] },
  ),
];

describe('buildMethodCfg (U11.5): WHILE backJumpRaises', () => {
  it('absent: the CPython back-jump exception edge stays (Python unchanged)', () => {
    expect(flow(loop())).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> W
        W -true-> a
        a -next-> W
        W -exception-> K
        K -true-> EXIT
      `),
      unreachable: [],
    });
  });

  it('false on a raising WHILE: its header still has its exception edge', () => {
    // try { while (W!) { a; } } catch (K) {}
    expect(
      flow(() => [
        tryS('T', () => [whileS('W', () => [stmt('a')], { raises: true, backJumpRaises: false })], {
          catch: ['K', () => []],
        }),
      ]),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> W
        W -exception-> K
        W -true-> a
        a -next-> W
        W -false-> EXIT
        K -true-> EXIT
      `),
      unreachable: [],
    });
  });

  it('false: no back-jump exception edge, so the catch and the exit are unreachable', () => {
    expect(flow(loop(false))).toEqual({
      edges: sorted(`
        METHOD -next-> T
        T -next-> W
        W -true-> a
        a -next-> W
        K -true-> EXIT
      `),
      unreachable: ['EXIT', 'K'],
    });
  });
});

// L: for (I; F; U) { for (x of G) { try { continue L; } finally { f; } } }
const LABEL_CONTINUE_FINALLY = (): SyntaxNode[] => [
  labeled('L', () =>
    forC('F', { init: 'I', update: 'U' }, () => [
      forOf('G', () => [
        tryS('T', () => [cont('K', 'L')], { finally: ['FIN', () => [stmt('f')]] }),
      ]),
    ]),
  ),
];

// ── expandFinally: one copy per way and label ──

/** Per FINALLY copy, in expanded (build) order: what enters it | where its copy of f goes. */
function finallyCopies(statements: () => SyntaxNode[]): string[] {
  const { body, hook } = method(statements);
  const cfg = buildMethodCfg(body, hook);
  if (cfg === undefined) throw new Error('no CFG');
  const expanded = expandFinally(body, hook, cfg);
  if (expanded === undefined) throw new Error('no expansion');
  const nameOf = (copy: number): string => tag(cfg.nodes[expanded.origin[copy] ?? -1]);
  return expanded.origin.flatMap((_, copy) => {
    if (nameOf(copy) !== 'FIN') return [];
    const into = expanded.edges.filter((e) => e.to === copy).map((e) => nameOf(e.from));
    const fCopies = expanded.edges.filter((e) => e.from === copy).map((e) => e.to);
    const out = expanded.edges.filter((e) => fCopies.includes(e.from)).map((e) => nameOf(e.to));
    return [`${into.toSorted().join(',')}|${out.toSorted().join(',')}`];
  });
}

describe('expandFinally (U11.5): labels are ways of their own', () => {
  it('break O and an unlabelled continue through one finally get one copy each, each leaving its own way', () => {
    // O: while (W1) { while (W2) { try { if (I) { break O; } continue; } finally { f; } } }  z;
    const { body, hook } = method(() => [
      labeled('O', () =>
        whileS('W1', () => [
          whileS('W2', () => [
            tryS('T', () => [ifS('I', () => [brk('B', 'O')]), cont('K')], {
              finally: ['FIN', () => [stmt('f')]],
            }),
          ]),
        ]),
      ),
      stmt('z'),
    ]);
    const cfg = buildMethodCfg(body, hook);
    if (cfg === undefined) throw new Error('no CFG');
    // The stored CFG: one FINALLY, its body leaving both ways.
    expect(
      cfg.edges
        .map((e) => `${tag(cfg.nodes[e.from])} -${e.kind}-> ${tag(cfg.nodes[e.to])}`)
        .toSorted(),
    ).toEqual(
      sorted(`
        METHOD -next-> W1
        W1 -true-> W2
        W2 -true-> T
        T -next-> I
        I -true-> B
        I -false-> K
        B -next-> FIN
        K -next-> FIN
        FIN -next-> f
        f -next-> z
        f -next-> W2
        W2 -false-> W1
        W1 -false-> z
        z -next-> EXIT
      `),
    );
    const expanded = expandFinally(body, hook, cfg);
    if (expanded === undefined) throw new Error('no expansion');
    const nameOf = (copy: number): string => tag(cfg.nodes[expanded.origin[copy] ?? -1]);
    // Per FINALLY copy: what enters it | where its copy of f goes.
    const copies = expanded.origin.flatMap((_, copy) => {
      if (nameOf(copy) !== 'FIN') return [];
      const into = expanded.edges.filter((e) => e.to === copy).map((e) => nameOf(e.from));
      const fCopies = expanded.edges.filter((e) => e.from === copy).map((e) => e.to);
      const out = expanded.edges.filter((e) => fCopies.includes(e.from)).map((e) => nameOf(e.to));
      return [`${into.toSorted().join(',')}|${out.toSorted().join(',')}`];
    });
    expect(copies.toSorted()).toEqual(['B|z', 'K|W2']);
  });

  it('two different labels breaking through one finally get two copies', () => {
    // A: while (W1) { B: while (W2) { try { if (I) { break A; } break B; } finally { f; } } a; }
    const { body, hook } = method(() => [
      labeled('A', () =>
        whileS('W1', () => [
          labeled('B', () =>
            whileS('W2', () => [
              tryS('T', () => [ifS('I', () => [brk('X', 'A')]), brk('Y', 'B')], {
                finally: ['FIN', () => [stmt('f')]],
              }),
            ]),
          ),
          stmt('a'),
        ]),
      ),
    ]);
    const cfg = buildMethodCfg(body, hook);
    if (cfg === undefined) throw new Error('no CFG');
    const expanded = expandFinally(body, hook, cfg);
    if (expanded === undefined) throw new Error('no expansion');
    const nameOf = (copy: number): string => tag(cfg.nodes[expanded.origin[copy] ?? -1]);
    const copies = expanded.origin.flatMap((_, copy) => {
      if (nameOf(copy) !== 'FIN') return [];
      const into = expanded.edges.filter((e) => e.to === copy).map((e) => nameOf(e.from));
      const fCopies = expanded.edges.filter((e) => e.from === copy).map((e) => e.to);
      const out = expanded.edges.filter((e) => fCopies.includes(e.from)).map((e) => nameOf(e.to));
      return [`${into.toSorted().join(',')}|${out.toSorted().join(',')}`];
    });
    // break A leaves both loops (to EXIT); break B leaves W2 only (to a).
    expect(copies.toSorted()).toEqual(['X|EXIT', 'Y|a']);
  });

  it("copies of one kind come in the order their ways first entered, not the labels' nesting order", () => {
    // A: while (W1) { B: while (W2) { try { if (I) { break B; } break A; } finally { f; } } a; }
    // The if's body is built first, so break B (Y) enters the finally before break A (X), though A
    // is the outer label.
    expect(
      finallyCopies(() => [
        labeled('A', () =>
          whileS('W1', () => [
            labeled('B', () =>
              whileS('W2', () => [
                tryS('T', () => [ifS('I', () => [brk('Y', 'B')]), brk('X', 'A')], {
                  finally: ['FIN', () => [stmt('f')]],
                }),
              ]),
            ),
            stmt('a'),
          ]),
        ),
      ]),
    ).toEqual(['Y|a', 'X|EXIT']);
  });

  it("continue L through a finally goes to the labelled classic FOR's update, not the inner loop or the FOR", () => {
    // L: for (I; F; U) { for (x of G) { try { continue L; } finally { f; } } }
    expect(flow(LABEL_CONTINUE_FINALLY)).toEqual({
      edges: sorted(`
        METHOD -next-> I
        I -next-> F
        F -true-> G
        G -true-> T
        T -next-> K
        K -next-> FIN
        FIN -next-> f
        f -next-> U
        G -false-> U
        U -next-> F
        F -false-> EXIT
      `),
      unreachable: [],
    });
    expect(finallyCopies(LABEL_CONTINUE_FINALLY)).toEqual(['K|U']);
  });
});

// ── reachingDefinitions: the two U11.5 cuts ──

const DEF = (n: string): FlowEvent => ({ kind: 'def', name: n, definite: true });
const USE = (n: string): FlowEvent => ({ kind: 'use', name: n });
const RAISE: FlowEvent = { kind: 'raise' };
const plain = (steps: readonly FlowEvent[]): NodeFlow => ({ entry: [], steps, deferred: [] });

function analyse(statements: () => SyntaxNode[], flows: Record<string, NodeFlow>): string[] {
  const { body, hook } = method(statements);
  const cfg = buildMethodCfg(body, hook);
  if (cfg === undefined) throw new Error('no CFG');
  const flowHook: FlowHook = {
    locals: () => new Set(['x']),
    flow: (header) => flows[header.text] ?? plain([]),
    handlerName: () => undefined,
  };
  const found = reachingDefinitions({
    definition: body,
    body,
    statements: hook,
    flow: flowHook,
    cfg,
    params: [],
  });
  if (found === undefined) throw new Error('no analysis');
  return found
    .map((item) => {
      const from = item.from.kind === 'node' ? tag(cfg.nodes[item.from.index]) : 'param';
      const to = item.to.kind === 'node' ? tag(cfg.nodes[item.to.index]) : '?';
      return `${item.variable}: ${from} -> ${to}`;
    })
    .toSorted();
}

describe('reachingDefinitions (U11.5): a classic FOR and a switch CASE cut their false edge at the end', () => {
  it('for (; (x = g()) > 0; ) { a } z: the test binds x before it can fail, so x reaches z from the FOR', () => {
    // F's steps: g() may raise, then x is bound, then the comparison may raise. a reads x and binds it
    // again; z reads x. F's IN is a's definition (the back edge) and x unbound (entry). Python's FOR
    // rule would cut F's false edge before its first raise, so z would read a's definition; the
    // classic rule cuts at the end, after F binds x, so only F's definition reaches z.
    expect(
      analyse(() => [forC('F', {}, () => [stmt('a')]), stmt('z')], {
        F: plain([RAISE, DEF('x'), RAISE]),
        a: plain([USE('x'), DEF('x')]),
        z: plain([USE('x')]),
      }),
    ).toEqual(['x: F -> a', 'x: F -> z']);
  });

  it('for (x of F) { a } z: a for-of keeps the FOR rule, so its binding never reaches z', () => {
    // F's steps: next() may raise, then x is bound. a reads x and binds it again. The false edge (no
    // item left) cuts before the raise: F's IN, which holds a's definition (the back edge) and x
    // unbound (entry), so z reads a's definition and never F's.
    expect(
      analyse(() => [forOf('F', () => [stmt('a')]), stmt('z')], {
        F: plain([RAISE, DEF('x')]),
        a: plain([USE('x'), DEF('x')]),
        z: plain([USE('x')]),
      }),
    ).toEqual(['x: F -> a', 'x: a -> z']);
  });

  it('switch (S) { case (x = g()): a } z: a case test binds x even when it does not match', () => {
    // C's steps: g() may raise, then x is bound (the strict comparison cannot raise). Python's CASE
    // rule would cut its false edge before the def; the switch rule cuts at the end, so C's definition
    // reaches z on the false edge and a on the true edge. a binds x again, so a's definition also
    // reaches z (a -> z): under Python's rule z would read only a's.
    expect(
      analyse(() => [switchS('S', () => [clause('C', () => [stmt('a')])]), stmt('z')], {
        C: plain([RAISE, DEF('x')]),
        a: plain([USE('x'), DEF('x')]),
        z: plain([USE('x')]),
      }),
    ).toEqual(['x: C -> a', 'x: C -> z', 'x: a -> z']);
  });
});

// ── emitMethodTier: the three U11.5 properties ──

/** A closure node, outside the tape: rows row..endRow, columns 4 and 9. */
const fake = (row: number, endRow: number): SyntaxNode => ({
  type: 'arrow_function',
  text: 'closure',
  startIndex: row * 10,
  endIndex: endRow * 10,
  startPosition: { row, column: 4 },
  endPosition: { row: endRow, column: 9 },
  namedChildren: [],
  childForFieldName: () => null,
});

describe('emitMethodTier (U11.5): for_kind, label and closures', () => {
  const PATH: WorkspacePath = (() => {
    const value = 'm.ts';
    if (!isWorkspacePath(value)) throw new Error('bad path');
    return value;
  })();

  function emitted(statements: () => SyntaxNode[]): readonly NodeElement[] {
    const { body, hook } = method(statements);
    const builder = new ElementBuilder(PATH, 'r1');
    builder.addNode({
      label: 'METHOD',
      id: 'file:m.ts:METHOD:f',
      file: PATH,
      revision_id: 'r1',
      tier: 'structural',
      range: { startRow: 0, startColumn: 0, endRow: 100, endColumn: 0 },
      properties: {},
    });
    const wrote = emitMethodTier(
      {
        path: PATH,
        revision_id: 'r1',
        method: {
          id: 'file:m.ts:METHOD:f',
          scope: ['f'],
          range: { startRow: 0, startColumn: 0, endRow: 100, endColumn: 0 },
        },
        body,
        methodBodies: new Set(),
        ids: new Map(),
        ordinals: new Map(),
      },
      hook,
      builder,
    );
    expect(wrote).toBe(true);
    return builder.build().nodes.filter((node) => node.tier === 'cfg');
  }

  it('writes for_kind on a FOR, label on a labelled BREAK and CONTINUE, and nothing extra elsewhere', () => {
    // L: for (x of F) { if (I) { break L; } break; continue L; }
    const nodes = emitted(() => [
      labeled('L', () =>
        forOf('F', () => [ifS('I', () => [brk('B1', 'L')]), brk('B2'), cont('C', 'L')]),
      ),
    ]);
    const props = Object.fromEntries(
      nodes.map((node) => [String(node.range.startRow), node.properties]),
    );
    // Rows are the tape's opening counts: body 0, L: 1, F 2, I 3, B1 4, B2 5, C 6; METHOD_RETURN
    // takes the METHOD's range (row 0).
    // Strict: a property written with the value undefined is a property written.
    expect(props).toStrictEqual({
      '2': { control_structure_type: 'FOR', for_kind: 'of' },
      '3': { control_structure_type: 'IF' },
      '4': { control_structure_type: 'BREAK', label: 'L' },
      '5': { control_structure_type: 'BREAK' },
      '6': { control_structure_type: 'CONTINUE', label: 'L' },
      '0': {},
    });
  });

  it('writes closures as range strings, in order, on a STATEMENT, a CONTROL_STRUCTURE and a RETURN', () => {
    const nodes = emitted(() => {
      // Closures are nodes inside the header's own node; their positions are their own.
      const first = fake(40, 42);
      const second = fake(43, 43);
      const s = stmt('s', { closures: [first, second] });
      const i = T.open('I');
      close(i);
      T.shapes.set(i, {
        kind: 'if',
        branches: [{ header: head(i, { closures: [first] }), truth: undefined, body: [] }],
        orelse: [],
      });
      const r = T.leaf('r');
      T.shapes.set(r, { kind: 'return', header: head(r, { closures: [second] }) });
      const e = stmt('e', { closures: [] });
      return [s, i, r, e];
    });
    const byRow = Object.fromEntries(
      nodes.map((node) => [String(node.range.startRow), node.properties]),
    );
    const a = formatRange({ startRow: 40, startColumn: 4, endRow: 42, endColumn: 9 });
    const b = formatRange({ startRow: 43, startColumn: 4, endRow: 43, endColumn: 9 });
    expect(a).toBe('41:4-43:9');
    // Rows: body 0, s 1, I 2, r 3, e 4 (an empty list writes no property), METHOD_RETURN 0 (the METHOD's).
    expect(byRow['1']).toStrictEqual({ statement_type: 'expression', closures: [a, b] });
    expect(byRow['2']).toStrictEqual({ control_structure_type: 'IF', closures: [a] });
    expect(byRow['3']).toStrictEqual({ closures: [b] });
    expect(byRow['4']).toStrictEqual({ statement_type: 'expression' });
  });

  it('a SWITCH, its CASEs and a DO are written with their types, and the default clause is no node', () => {
    // switch (S) { case C: do { a; } while (D); default: d; }
    const nodes = emitted(() => [
      switchS('S', () => [
        clause('C', () => [doS('D', () => [stmt('a')])]),
        dflt('X', () => [stmt('d')]),
      ]),
    ]);
    const types = nodes.map(
      (node) =>
        `${node.label}:${String(node.properties.control_structure_type ?? node.properties.statement_type ?? '')}`,
    );
    expect(types.toSorted()).toEqual(
      [
        'CONTROL_STRUCTURE:SWITCH',
        'CONTROL_STRUCTURE:CASE',
        'CONTROL_STRUCTURE:DO',
        'STATEMENT:expression',
        'STATEMENT:expression',
        'METHOD_RETURN:',
      ].toSorted(),
    );
  });
});

// nodeKey is part of emit's id contract; referenced so the import list stays the module's public one.
void nodeKey;
