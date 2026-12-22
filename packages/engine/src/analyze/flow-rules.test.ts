// L5a (U11.6.1 part 1; controller decision 294, C1 and C2): the flow rules unreachable-code,
// constant-condition and always-raises over the stored statement tier. Expected values: the three rules'
// doc comments, applied by hand to the hand-built payloads below and to the fixture sources. For the
// fixtures, each expected finding was also confirmed against CPython 3.12, never by running the rules:
// - unreachable-code: the head's line has no bytecode in the function's code object (`co_lines()`), and
//   the CPython-ast CFG oracle of L2b (node_modules/.ctl/l5a/oracle) finds the same heads;
// - constant-condition: the `if`/`while` test is an `ast.Constant`;
// - always-raises: the code object has no RETURN_VALUE or RETURN_CONST and has a RAISE_VARARGS or
//   RERAISE (dis), except where a comment says why the rule and dis differ on purpose.
// Each near-miss is named for the shape it guards and must give no finding. Lines are 1-based and
// columns 0-based, as the source shows them (`Finding.range.startRow + 1`, `startColumn`).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { analyze } from './analyze';
import { alwaysRaises } from './always-raises';
import { constantConditions } from './constant-condition';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding } from './types';
import { unreachableCode } from './unreachable-code';

// ---------------------------------------------------------------------------------------------- fixtures

const UNREACHABLE_PY = `import os
import sys
from contextlib import suppress
from typing import TYPE_CHECKING, NoReturn


def stop() -> NoReturn:
    raise SystemExit(1)


def after_return(a):
    return a
    print(a)
    a += 1


def after_raise(a):
    raise ValueError(a)
    print(a)


def after_break_and_continue(items):
    for item in items:
        if item:
            break
            print(item)
        else:
            continue
            print(item)
    return items


def after_endless_loop():
    while True:
        print("tick")
    print("never")


def after_while_one_return(n):
    while 1:
        if n:
            return n
        n += 1
    print(n)


def dead_branches(n):
    if False:
        print(n)
    while 0:
        print(n)
    return n


def elif_after_true(n):
    if True:
        return 1
    elif n:
        return 2
    else:
        return 3


def try_all_return(f):
    try:
        return f()
    except ValueError:
        return None
    print(f)


def try_finally_return(f):
    try:
        return f()
    finally:
        print(f)
    print("after")


def dead_loop_after_return(xs):
    return xs
    for x in xs:
        print(x)


def near_while_true_break(n):
    while True:
        if n:
            break
        n -= 1
    return n


def near_after_exit_calls(n):
    if n:
        sys.exit(1)
        print("a")
    if n:
        os._exit(1)
        print("b")
    stop()
    print("c")


def near_handler_returns(f):
    try:
        x = f()
    except ValueError:
        return None
    return x


def near_with_suppress():
    with suppress(ValueError):
        raise ValueError()
    print("suppressed")


def near_for_else_break(xs):
    for x in xs:
        if x:
            break
    else:
        print("none")
    return xs


def near_match(v):
    match v:
        case 1:
            return "one"
        case [a, b]:
            return a
    return "other"


def near_type_checking():
    if TYPE_CHECKING:
        print("typing")
    if __debug__:
        print("debug")


def near_handler_of_constant_body():
    try:
        x = 1
    except KeyboardInterrupt:
        x = 2
    return x


def near_continue_loop(xs):
    for x in xs:
        if x:
            continue
        else:
            print(x)
    return xs


def near_finally_after_endless():
    try:
        while True:
            pass
    finally:
        print("cleanup")


def after_return_same_row(a):
    return a; b = 1; c = 2


def near_with_two_items(path):
    with suppress(OSError), open(path):
        return True
    return False


def with_then_dead(path):
    try:
        with open(path) as f:
            data = f.read()
        return data
    except OSError:
        return None
    return 0


def near_with_endless_loop(lock):
    with lock:
        while True:
            pass
    print("after")


def near_try_except_endless_finally():
    try:
        while True:
            pass
    except KeyboardInterrupt:
        print("stopped")
    finally:
        print("cleanup")
    print("after")


def near_with_attribute_target(o):
    with suppress(AttributeError) as o.ctx:
        return True
    return False
`;

const CONSTANT_PY = `from typing import TYPE_CHECKING

if False:
    print("module level: no tier")


def numbers(n):
    if 0:
        n += 1
    if 0x0:
        n += 2
    if 0.0:
        n += 3
    if 7:
        n += 4
    if (0):
        n += 5
    if 0j:
        n += 6
    return n


def singletons(n):
    if True:
        n += 1
    if None:
        n += 2
    if ...:
        n += 3
    return n


def strings(n):
    if "":
        n += 1
    if "x":
        n += 2
    if b"":
        n += 3
    if "" "":
        n += 4
    if "" "y":
        n += 5
    return n


def elif_literal(n):
    if n:
        return 1
    elif 1:
        return 2
    return 3


def while_false(n):
    while False:
        n += 1
    while 0.0:
        n += 2
    return n


def near_while_true(n):
    while True:
        if n:
            break
        n -= 1
    while 1:
        return n


def near_if_in_unentered_finally(x):
    try:
        while True:
            pass
    finally:
        if x:
            print(x)


def near_not_literals(n):
    if not 0:
        n += 1
    if -1:
        n += 2
    if 1 == 1:
        n += 3
    if ():
        n += 4
    if (1,):
        n += 5
    if f"":
        n += 6
    if __debug__:
        n += 7
    if TYPE_CHECKING:
        n += 8
    if (m := 0):
        n += m
    return n
`;

const RAISES_PY = `import sys
from contextlib import suppress


def stub(self):
    raise NotImplementedError


def both_branches(n):
    if n:
        raise ValueError(n)
    else:
        raise TypeError(n)


def reraise(f):
    try:
        f()
        raise ValueError()
    except ValueError:
        print("logged")
        raise


def unmatched(f):
    try:
        raise KeyError()
    except ValueError:
        raise TypeError()


def loop_raises(q):
    while True:
        if q.get():
            raise RuntimeError("stop")


async def async_stub():
    raise NotImplementedError


def gen_raises():
    yield 1
    raise StopAsyncIteration


def near_handler_returns(f):
    try:
        raise ValueError(f)
    except ValueError:
        return None


def near_with_suppress():
    with suppress(ValueError):
        raise ValueError()


def near_assert():
    assert False


def near_exit():
    sys.exit(1)


def near_finally_return():
    try:
        raise ValueError()
    finally:
        return 1


def near_conditional(n):
    if n:
        raise ValueError(n)
    return n


def near_endless():
    while True:
        pass


def near_bare_except():
    try:
        raise ValueError()
    except:
        pass


def near_kb_handler(flag):
    if flag:
        raise ValueError(flag)
    try:
        while True:
            pass
    except KeyboardInterrupt:
        return 0


def near_assert_loop(c):
    while True:
        assert c
`;

/**
 * One TypeScript METHOD with no statement tier, so each flow rule counts it `no-tier`. L6.2b: TypeScript
 * has the tier (CPG layers phase 5), so the METHOD holds a `using` declaration, which the grammar damages
 * and which gets no tier (decision 326).
 */
const NOTIER_TS = `export function t(): number {
  using r = open();
  return 1;
}
`;

/** L6.2b (decision 326d): the flow rules on TypeScript's tier: one planted violation each. */
const FLOW_TS = `export function u(): number {
  return 1;
  console.log('dead');
}

export function k(): void {
  if (true) {
    console.log('k');
  }
}

export function r(): never {
  throw new Error('x');
}
`;

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-flow-rules-'));
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  try {
    const engine = createEngine({
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    });
    const session = await engine.connect(TARGET, { readOnly: false });
    const never = new AbortController().signal;
    await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
    return await engine.inspect(session, { root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** `<file>:<line>:<col> <severity> <message>`, line 1-based and column 0-based. */
const place = (f: Finding): string =>
  `${f.file}:${String(f.range.startRow + 1)}:${String(f.range.startColumn)} ${f.severity} ${f.message}`;

const COVERAGE_SUFFIX =
  /; (?:calls in functions|calls|functions): (?:none|\d+ of \d+ (?:resolved \([\d.]+\), \d+ external \([\d.]+\)|with a statement tier \([\d.]+\)))$/;

function stripCoverage(finding: Finding): Finding {
  const { coverage: _coverage, ...rest } = finding;
  return { ...rest, message: rest.message.replace(COVERAGE_SUFFIX, '') };
}

const unreachable = (file: string, at: string, what: string, method: string): string =>
  `${file}:${at} warning unreachable code in ${method}: no path from its entry reaches this ${what}`;
const ifTrue = (file: string, at: string, method: string): string =>
  `${file}:${at} warning constant condition in ${method}: this if is always true`;
const ifFalse = (file: string, at: string, method: string): string =>
  `${file}:${at} warning constant condition in ${method}: this if is always false; its body never runs`;
const whileFalse = (file: string, at: string, method: string): string =>
  `${file}:${at} warning constant condition in ${method}: this while is always false; its body never runs`;
const raises = (file: string, at: string, method: string): string =>
  `${file}:${at} info always raises: every path through ${method} ends in a raise`;

const U = 'flow/unreachable.py';
const C = 'flow/constant.py';
const R = 'flow/raises.py';
const NO_TIER = { CFG: { 'no-tier': 1 } };

describe('the flow rules on a TypeScript tier (L6.2b, decision 326d)', () => {
  let payload: GraphPayload;
  beforeAll(async () => {
    payload = await indexedPayload({ 'flow/ts.ts': FLOW_TS });
  });
  const T = 'flow/ts.ts';

  it('unreachable-code: the statement after a return, at its head', () => {
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      unreachable(T, '3:2', 'expression', 'u'),
    ]);
    expect(outcome.skipped).toStrictEqual({});
  });

  it('constant-condition: if (true) is always true', () => {
    const outcome = constantConditions(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      ifTrue(T, '7:2', 'k'),
    ]);
    expect(outcome.skipped).toStrictEqual({});
  });

  it('always-raises: a function whose one path throws, at its name', () => {
    const outcome = alwaysRaises(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      raises(T, '12:16', 'r'),
    ]);
    expect(outcome.skipped).toStrictEqual({});
  });
});

describe('the flow rules on an indexed workspace (planted violations and near-misses)', () => {
  let payload: GraphPayload;
  beforeAll(async () => {
    payload = await indexedPayload({
      [U]: UNREACHABLE_PY,
      [C]: CONSTANT_PY,
      [R]: RAISES_PY,
      'flow/notier.ts': NOTIER_TS,
    });
  });

  it('unreachable-code: one finding per dead region, at its head; no near-miss', () => {
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      // after_break_and_continue, ..., in compareFindings order (file, then line, then column)
      unreachable(C, '9:8', 'aug assignment', 'numbers'), // if 0:
      unreachable(C, '11:8', 'aug assignment', 'numbers'), // if 0x0:
      unreachable(C, '13:8', 'aug assignment', 'numbers'), // if 0.0:
      unreachable(C, '17:8', 'aug assignment', 'numbers'), // if (0):
      unreachable(C, '19:8', 'aug assignment', 'numbers'), // if 0j:
      unreachable(C, '27:8', 'aug assignment', 'singletons'), // if None:
      unreachable(C, '35:8', 'aug assignment', 'strings'), // if "":
      unreachable(C, '39:8', 'aug assignment', 'strings'), // if b"":
      unreachable(C, '41:8', 'aug assignment', 'strings'), // if "" "":
      unreachable(C, '52:4', 'return', 'elif_literal'), // after if n: return / elif 1: return
      unreachable(C, '57:8', 'aug assignment', 'while_false'), // while False:
      unreachable(C, '59:8', 'aug assignment', 'while_false'), // while 0.0:
      // L5d (decision 311): CPython 3.12 folds () at optimize 0 and 1 (dis: line 89 has no instruction)
      unreachable(C, '89:8', 'aug assignment', 'near_not_literals'), // if ():
      unreachable(U, '13:4', 'expression', 'after_return'), // line 14 follows it: not a head
      unreachable(U, '19:4', 'expression', 'after_raise'),
      unreachable(U, '26:12', 'expression', 'after_break_and_continue'), // after break
      unreachable(U, '29:12', 'expression', 'after_break_and_continue'), // after continue
      unreachable(U, '36:4', 'expression', 'after_endless_loop'), // while True with no break
      unreachable(U, '44:4', 'expression', 'after_while_one_return'), // while 1, left only by return
      unreachable(U, '49:8', 'expression', 'dead_branches'), // if False:
      unreachable(U, '51:8', 'expression', 'dead_branches'), // while 0:
      unreachable(U, '58:4', 'if', 'elif_after_true'), // the elif after if True; its else follows it
      unreachable(U, '69:4', 'expression', 'try_all_return'), // body and handler both return
      unreachable(U, '77:4', 'expression', 'try_finally_return'), // after try/finally that returns
      unreachable(U, '82:4', 'for', 'dead_loop_after_return'), // its body's back edge starts after it
      // b = 1 and c = 2 share the return's row (dis cannot tell them apart by line: by hand); c follows
      // b on the same row, so b alone is the head
      unreachable(U, '170:14', 'assignment', 'after_return_same_row'),
      // L5b: compileall.main's shape. The body and the handler both return; the reached with before them
      // once hid this (dis: no instruction on line 186).
      unreachable(U, '186:4', 'return', 'with_then_dead'),
    ]);
    // Near-misses, none above: code after while True with a break; after sys.exit(), os._exit() and a
    // NoReturn call (not provably raising); after a try whose handler returns but whose body falls
    // through; after `with suppress(...)` around a raise; a for-else whose body breaks; after a match
    // with no irrefutable case; the finally body; TYPE_CHECKING and __debug__ bodies; the CATCH of a
    // try whose body is `x = 1` (dis keeps the handler, line 147: a CATCH counts as reached); an if/else
    // with a continue in a loop; the finally after an endless loop (line 165: no modelled way in, but
    // KeyboardInterrupt runs it, and its body compiles); `return False` after `with suppress(OSError),
    // open(path): return True` (line 176: dis has it, and a missing path returns False; the code after a
    // reached WITH counts as reached). raises.py and constant.py's finally (line 76) have no other dead
    // statement. L5b: the finally after an endless loop and `return False` after the two-item with are now
    // reached by stored edges, not by a seed, and so are print("after") behind `with lock: while True:
    // pass` (line 193: lock.__exit__ may suppress a KeyboardInterrupt; dis has it). print("after") behind
    // try/while True/except KeyboardInterrupt/finally (line 204: dis has it) is reached through the CATCH
    // seed with or without the loop's new edge (build.test.ts pins that edge). Round two (review B):
    // `return False` after `with suppress(AttributeError) as o.ctx: return True` (the last function: the
    // store raises inside suppress's own __exit__ protection, which may suppress it; dis has it).
    expect(outcome.findings.every((f) => f.ruleId === 'unreachable-code')).toBe(true);
    expect(outcome.skipped).toStrictEqual(NO_TIER);
  });

  it('constant-condition: every literal if and elif, a literal-false while; no near-miss', () => {
    const outcome = constantConditions(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      ifFalse(C, '8:4', 'numbers'), // 0
      ifFalse(C, '10:4', 'numbers'), // 0x0
      ifFalse(C, '12:4', 'numbers'), // 0.0
      ifTrue(C, '14:4', 'numbers'), // 7
      ifFalse(C, '16:4', 'numbers'), // (0): parentheses removed
      ifFalse(C, '18:4', 'numbers'), // 0j
      ifTrue(C, '24:4', 'singletons'), // True
      ifFalse(C, '26:4', 'singletons'), // None
      ifTrue(C, '28:4', 'singletons'), // ...
      ifFalse(C, '34:4', 'strings'), // ""
      ifTrue(C, '36:4', 'strings'), // "x"
      ifFalse(C, '38:4', 'strings'), // b""
      ifFalse(C, '40:4', 'strings'), // "" "": every part empty
      ifTrue(C, '42:4', 'strings'), // "" "y": one part is not
      ifTrue(C, '50:4', 'elif_literal'), // elif 1: the elif clause's own range
      whileFalse(C, '56:4', 'while_false'), // while False
      whileFalse(C, '58:4', 'while_false'), // while 0.0
      // L5d (decision 311): folded by CPython 3.12 at optimize 0 and 1 (reports/L5d-checkpoint.md §2)
      ifTrue(C, '82:4', 'near_not_literals'), // not 0
      ifTrue(C, '84:4', 'near_not_literals'), // -1
      ifFalse(C, '88:4', 'near_not_literals'), // ()
      ifTrue(C, '90:4', 'near_not_literals'), // (1,)
      ifFalse(U, '48:4', 'dead_branches'), // if False
      whileFalse(U, '50:4', 'dead_branches'), // while 0
      ifTrue(U, '56:4', 'elif_after_true'), // if True
    ]);
    // Near-misses, none above: the module-level `if False:` (no tier); `while True:` with a break and
    // `while 1:` with a return (constant.py 64 and 68), and every other while True / while 1 in the
    // fixtures; 1 == 1, f"", __debug__ (D1: True at optimize 0, False at 1), TYPE_CHECKING and a walrus
    // (CPython keeps both exits; L5d); `if x:` in a finally that no modelled path enters (line 77: the builder emits no
    // way out of that finally, so the IF has only its true edge, but it is not reached).
    expect(outcome.findings.every((f) => f.ruleId === 'constant-condition')).toBe(true);
    expect(outcome.skipped).toStrictEqual(NO_TIER);
  });

  it('always-raises: each function every path of which raises; no near-miss', () => {
    const outcome = alwaysRaises(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      raises(R, '5:4', 'stub'), // raise NotImplementedError
      raises(R, '9:4', 'both_branches'), // if and else both raise
      raises(R, '16:4', 'reraise'), // the handler re-raises; the body raises
      raises(R, '25:4', 'unmatched'), // CATCH false (no match) and the handler's raise
      raises(R, '32:4', 'loop_raises'), // while True, left only by its raise
      raises(R, '38:10', 'async_stub'), // async def: the name starts at column 10
      raises(R, '42:4', 'gen_raises'), // a generator that raises after its yield
      raises(U, '7:4', 'stop'), // the NoReturn helper itself raises
      raises(U, '17:4', 'after_raise'), // its dead print does not reach METHOD_RETURN
    ]);
    // Near-misses, none above: a handler that returns; `with suppress(...)` around a raise (dis: it
    // returns after __exit__ suppresses; the stored CFG's edge from the raise comes from within the
    // WITH); `assert False` alone (dis compiles it to a raise, but python -O strips it: by design no
    // finding); a body that only calls sys.exit(); try/raise with finally/return; a conditional raise;
    // an endless `while True: pass` (never returns, never raises); a raise a bare except swallows;
    // near_kb_handler (line 92): its handler, reached only by KeyboardInterrupt out of the endless loop,
    // returns 0 (dis has a RETURN), so the CATCH counts as reached; near_assert_loop (line 102): the
    // assert's exception edge is its only way to METHOD_RETURN, but python -O strips it (dis without -O
    // does report a raise only: by design no finding).
    expect(outcome.findings.every((f) => f.ruleId === 'always-raises')).toBe(true);
    expect(outcome.skipped).toStrictEqual(NO_TIER);
  });

  it('analyze runs the three after size, each with its tally, and info never fails a run', () => {
    const result = analyze(payload, ANALYZE_DEFAULTS);
    expect(result.skipped['unreachable-code']).toStrictEqual(NO_TIER);
    expect(result.skipped['constant-condition']).toStrictEqual(NO_TIER);
    expect(result.skipped['always-raises']).toStrictEqual(NO_TIER);
    const counts = new Map<string, number>();
    for (const f of result.findings) counts.set(f.ruleId, (counts.get(f.ruleId) ?? 0) + 1);
    expect([
      counts.get('unreachable-code'),
      counts.get('constant-condition'),
      counts.get('always-raises'),
    ]).toStrictEqual([27, 24, 9]); // L5b: with_then_dead
  });

  it('a rule switched off is not run, and the config severity reaches the findings', () => {
    const config: AnalyzeConfig = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        'unreachable-code': { enabled: true, severity: 'error' },
        'constant-condition': { enabled: false, severity: 'warning' },
        'always-raises': { enabled: true, severity: 'warning' },
      },
    };
    const result = analyze(payload, config);
    expect(result.skipped['constant-condition']).toBeUndefined();
    expect(result.findings.some((f) => f.ruleId === 'constant-condition')).toBe(false);
    const dead = result.findings.filter((f) => f.ruleId === 'unreachable-code');
    const raising = result.findings.filter((f) => f.ruleId === 'always-raises');
    expect([dead.length, raising.length]).toStrictEqual([27, 9]);
    expect(dead.every((f) => f.severity === 'error')).toBe(true);
    expect(raising.every((f) => f.severity === 'warning')).toBe(true);
    const severe = analyze(payload, {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        'unreachable-code': { enabled: true, severity: 'info' },
        'constant-condition': { enabled: true, severity: 'error' },
      },
    }).findings;
    const constant = severe.filter((f) => f.ruleId === 'constant-condition');
    expect(constant.length).toBe(24);
    expect(constant.every((f) => f.severity === 'error')).toBe(true);
    expect(
      severe.filter((f) => f.ruleId === 'unreachable-code').every((f) => f.severity === 'info'),
    ).toBe(true);
  });
});

// ----------------------------------------------------------------------------------- hand-built tiers

/**
 * A hand-built statement tier. `method(id, name?, line?)` adds a METHOD named `name` (no name: none)
 * at `line:0` with name range `line:4-line:(4 + name length)`; `node(m, id, type, prop, at)` adds a
 * tier node of `type` with `range` `at` (no `at`: no range) and the property `prop` (a STATEMENT's
 * `statement_type`, a CONTROL_STRUCTURE's `control_structure_type`), and a CONTAINS edge from `m`;
 * `cfg(from, to, kind)` a CFG edge.
 */
class Tier {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];

  method(id: string, name?: string, line = 1): this {
    const data: Record<string, unknown> = {
      file: 'm.py',
      range: `${String(line)}:0-${String(line + 40)}:0`,
    };
    if (name !== undefined)
      data['name_range'] = `${String(line)}:4-${String(line)}:${String(4 + name.length)}`;
    this.nodes.push(
      name === undefined ? { id, type: 'METHOD', data } : { id, type: 'METHOD', name, data },
    );
    return this;
  }

  node(m: string, id: string, type: string, prop?: string, at?: string): this {
    const data: Record<string, unknown> = { file: 'm.py' };
    if (at !== undefined) data['range'] = at;
    if (type === 'STATEMENT' && prop !== undefined) data['statement_type'] = prop;
    if (type === 'CONTROL_STRUCTURE' && prop !== undefined) data['control_structure_type'] = prop;
    this.nodes.push({ id, type, data });
    this.edges.push({ source: m, target: id, type: 'CONTAINS' });
    return this;
  }

  cfg(from: string, to: string, kind: string): this {
    this.edges.push({ source: from, target: to, type: 'CFG', data: { kind } });
    return this;
  }

  payload(): GraphPayload {
    return { seq: 1, nodes: this.nodes, edges: this.edges };
  }
}

const at = (f: Finding): string =>
  `${String(f.range.startRow + 1)}:${String(f.range.startColumn)} ${f.message} [${f.nodeIds.join(' ')}]`;

describe('unreachable-code on hand-built tiers', () => {
  it("a dead loop after a return: its head, though its body's back edge reaches it", () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '3:4-4:16')
      .node('m', 's', 'STATEMENT', 'aug_assignment', '4:8-4:14')
      .node('m', 'after', 'IMPORT', undefined, '5:4-5:13')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('w', 's', 'true')
      .cfg('s', 'w', 'next')
      .cfg('w', 'after', 'false')
      .cfg('after', 'mr', 'next');
    const outcome = unreachableCode(t.payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => at(stripCoverage(f)))).toStrictEqual([
      '3:4 unreachable code in f: no path from its entry reaches this while [w m]',
    ]);
    expect(outcome.skipped).toStrictEqual({});
  });

  it('a dead region has one head; an unreachable predecessor that starts later does not count', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'a', 'STATEMENT', 'expression', '3:4-3:9')
      .node('m', 'b', 'STATEMENT', 'pass', '4:4-4:8')
      .node('m', 'c', 'IMPORT', undefined, '6:4-6:13')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('a', 'b', 'next')
      .cfg('c', 'a', 'next') // c starts after a: a is still a head
      .cfg('b', 'mr', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '3:4 unreachable code in f: no path from its entry reaches this expression [a m]',
      '6:4 unreachable code in f: no path from its entry reaches this import [c m]',
    ]);
  });

  it('a CATCH head is no finding, nor is the body it leads; METHOD_RETURN never is', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'try', 'CONTROL_STRUCTURE', 'TRY', '2:4-5:16')
      .node('m', 'x', 'STATEMENT', 'assignment', '3:8-3:13')
      .node('m', 'catch', 'CONTROL_STRUCTURE', 'CATCH', '4:4-5:16')
      .node('m', 'h', 'STATEMENT', 'assignment', '5:8-5:13')
      .node('m', 'loop', 'CONTROL_STRUCTURE', 'WHILE', '6:4-7:12')
      .node('m', 'p', 'STATEMENT', 'pass', '7:8-7:12')
      .cfg('m', 'try', 'next')
      .cfg('try', 'x', 'next')
      .cfg('x', 'loop', 'next')
      .cfg('catch', 'h', 'true')
      .cfg('h', 'loop', 'next')
      .cfg('loop', 'p', 'true')
      .cfg('p', 'loop', 'next'); // an endless loop: METHOD_RETURN is unreachable
    expect(unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it("only the METHOD's CONTAINS targets of the four labels count; a head with no range gives none", () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'norange', 'STATEMENT', 'expression')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('norange', 'mr', 'next');
    t.nodes.push({
      id: 'stray',
      type: 'STATEMENT',
      data: { file: 'm.py', range: '9:4-9:8', statement_type: 'pass' },
    });
    t.nodes.push({ id: 'call', type: 'CALL', data: { file: 'm.py', range: '8:4-8:9' } });
    t.edges.push({ source: 'm', target: 'call', type: 'CONTAINS' });
    expect(unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it('a METHOD with no CFG edge out of it is no-tier, counted once per id; name falls back to the id', () => {
    const t = new Tier()
      .method('ts', 'g')
      .method('ts', 'g')
      .method('py')
      .node('py', 'mr', 'METHOD_RETURN')
      .node('py', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('py', 'd', 'STATEMENT', 'expression', '3:4-3:9')
      .cfg('py', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('d', 'mr', 'next');
    const outcome = unreachableCode(t.payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => at(stripCoverage(f)))).toStrictEqual([
      '3:4 unreachable code in py: no path from its entry reaches this expression [d py]',
    ]);
    expect(outcome.skipped).toStrictEqual({ CFG: { 'no-tier': 1 } });
  });
});

/** IF and WHILE nodes with each combination of true and false out edges (L5a constant-condition). */
const constantTier = (): Tier =>
  new Tier()
    .method('m', 'f')
    .node('m', 'mr', 'METHOD_RETURN')
    .node('m', 'i1', 'CONTROL_STRUCTURE', 'IF', '2:4-3:12')
    .node('m', 'i2', 'CONTROL_STRUCTURE', 'IF', '4:4-5:12')
    .node('m', 'i3', 'CONTROL_STRUCTURE', 'IF', '6:4-7:12')
    .node('m', 'w1', 'CONTROL_STRUCTURE', 'WHILE', '8:4-9:12')
    .node('m', 'w2', 'CONTROL_STRUCTURE', 'WHILE', '10:4-11:12')
    .node('m', 'w3', 'CONTROL_STRUCTURE', 'WHILE', '12:4-13:12')
    .node('m', 'i4', 'CONTROL_STRUCTURE', 'IF', '14:4-15:12')
    .node('m', 'p', 'STATEMENT', 'pass', '16:4-16:8')
    .cfg('m', 'i1', 'next')
    .cfg('i1', 'i2', 'true') // always true
    .cfg('i2', 'i3', 'false') // always false
    .cfg('i3', 'w1', 'true')
    .cfg('i3', 'w1', 'false') // both: no finding
    .cfg('w1', 'w2', 'false') // while always false
    .cfg('w2', 'w2', 'true') // while always true: never a finding
    .cfg('w3', 'p', 'true')
    .cfg('w3', 'p', 'false') // unreachable, both: no finding
    .cfg('i4', 'p', 'false') // unreached, always false: no finding (only reached ones count)
    .cfg('p', 'mr', 'next');

describe('constant-condition on hand-built tiers', () => {
  it("reads each reached IF and WHILE's true and false out edges", () => {
    const outcome = constantConditions(constantTier().payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => at(stripCoverage(f)))).toStrictEqual([
      '2:4 constant condition in f: this if is always true [i1 m]',
      '4:4 constant condition in f: this if is always false; its body never runs [i2 m]',
      '8:4 constant condition in f: this while is always false; its body never runs [w1 m]',
    ]);
    expect(outcome.skipped).toStrictEqual({});
  });

  it('an IF or WHILE with no CFG out edge, or of another type, gives none', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '2:4-3:12')
      .node('m', 'for', 'CONTROL_STRUCTURE', 'FOR', '4:4-5:12')
      .node('m', 'catch', 'CONTROL_STRUCTURE', 'CATCH', '6:4-7:12')
      .cfg('m', 'for', 'next')
      .cfg('for', 'mr', 'false')
      .cfg('catch', 'mr', 'true');
    expect(constantConditions(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });
});

/** A WITH at 2:4-3:24 and a THROW at `throwAt` whose exception edge is the only way out. */
const withTier = (throwAt: string): Tier =>
  new Tier()
    .method('m', 'f')
    .node('m', 'mr', 'METHOD_RETURN')
    .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '2:4-3:24')
    .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', throwAt)
    .cfg('m', 'w', 'next')
    .cfg('w', 't', 'next')
    .cfg('t', 'mr', 'exception');

describe('always-raises on hand-built tiers', () => {
  it('reached in-edges all raising: METHOD, then their sources in range order; a dead normal edge is ignored', () => {
    const t = new Tier()
      .method('m', 'f', 3)
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'try', 'CONTROL_STRUCTURE', 'TRY', '4:4-7:16')
      .node('m', 't1', 'CONTROL_STRUCTURE', 'THROW', '5:8-5:24')
      .node('m', 'catch', 'CONTROL_STRUCTURE', 'CATCH', '6:4-7:16')
      .node('m', 't2', 'CONTROL_STRUCTURE', 'THROW', '7:8-7:24')
      .node('m', 'dead', 'RETURN', undefined, '8:4-8:12')
      .cfg('m', 'try', 'next')
      .cfg('try', 't1', 'next')
      .cfg('t1', 'catch', 'exception')
      .cfg('catch', 't2', 'true')
      .cfg('catch', 'mr', 'false')
      .cfg('t2', 'mr', 'exception')
      .cfg('dead', 'mr', 'next');
    const outcome = alwaysRaises(t.payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => at(stripCoverage(f)))).toStrictEqual([
      '3:4 always raises: every path through f ends in a raise [m catch t2]',
    ]);
    expect(outcome.findings[0]?.severity).toBe('info');
    expect(outcome.skipped).toStrictEqual({});
  });

  it('a raise from within a WITH is a normal exit; one outside it still raises', () => {
    expect(alwaysRaises(withTier('3:8-3:24').payload(), ANALYZE_DEFAULTS).findings).toStrictEqual(
      [],
    );
    // the WITH's own start and end are within it too
    expect(alwaysRaises(withTier('2:4-3:24').payload(), ANALYZE_DEFAULTS).findings).toStrictEqual(
      [],
    );
    expect(
      alwaysRaises(withTier('4:4-4:20').payload(), ANALYZE_DEFAULTS).findings.map((f) =>
        at(stripCoverage(f)),
      ),
    ).toStrictEqual(['1:4 always raises: every path through f ends in a raise [m t]']);
  });

  it('a next, an IF false or a FOR false into METHOD_RETURN is a normal exit', () => {
    for (const [type, kind] of [
      ['IF', 'false'],
      ['FOR', 'false'],
      ['THROW', 'next'],
    ] as const) {
      const t = new Tier()
        .method('m', 'f')
        .node('m', 'mr', 'METHOD_RETURN')
        .node('m', 'x', 'CONTROL_STRUCTURE', type, '2:4-3:24')
        .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', '3:8-3:24')
        .cfg('m', 'x', 'next')
        .cfg('x', 't', 'true')
        .cfg('t', 'mr', 'exception')
        .cfg('x', 'mr', kind);
      expect(alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
    }
  });

  it('an unreachable METHOD_RETURN, or none, gives no finding; a METHOD with no tier is counted', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '2:4-3:12')
      .node('m', 'dead', 'CONTROL_STRUCTURE', 'THROW', '4:4-4:20')
      .cfg('m', 'w', 'next')
      .cfg('w', 'w', 'true')
      .cfg('dead', 'mr', 'exception')
      .method('n', 'g', 10)
      .node('n', 'nt', 'CONTROL_STRUCTURE', 'THROW', '11:4-11:20')
      .cfg('n', 'nt', 'next')
      .method('ts', 'h', 20);
    const outcome = alwaysRaises(t.payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings).toStrictEqual([]);
    expect(outcome.skipped).toStrictEqual({ CFG: { 'no-tier': 1 } });
  });

  it('findings in compareFindings order across METHODs; the name falls back to the id', () => {
    const raising = (t: Tier, m: string, line: number): Tier =>
      t
        .node(m, `${m}.mr`, 'METHOD_RETURN')
        .node(
          m,
          `${m}.t`,
          'CONTROL_STRUCTURE',
          'THROW',
          `${String(line + 1)}:4-${String(line + 1)}:20`,
        )
        .cfg(m, `${m}.t`, 'next')
        .cfg(`${m}.t`, `${m}.mr`, 'exception');
    let t = new Tier().method('late', 'late', 30);
    t = raising(t, 'late', 30).method('early', undefined, 10);
    t = raising(t, 'early', 10);
    expect(
      alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '10:0 always raises: every path through early ends in a raise [early early.t]',
      '30:4 always raises: every path through late ends in a raise [late late.t]',
    ]);
  });
});

// Round two (L5a RED reviews A and B): the shapes the first round left open.
describe('round two: ordering, ids, the no-tier count and locations', () => {
  it('"starts before" compares rows then columns as numbers, never payload order or text', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'x', 'STATEMENT', 'expression', '10:4-10:9') // pushed first, starts later
      .node('m', 'y', 'STATEMENT', 'expression', '9:4-9:9')
      .node('m', 'q', 'STATEMENT', 'assignment', '12:12-12:17') // same row, later column
      .node('m', 'p', 'STATEMENT', 'assignment', '12:8-12:11')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('x', 'y', 'next')
      .cfg('y', 'x', 'next')
      .cfg('q', 'p', 'next')
      .cfg('p', 'q', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '9:4 unreachable code in f: no path from its entry reaches this expression [y m]',
      '12:8 unreachable code in f: no path from its entry reaches this assignment [p m]',
    ]);
  });

  it('always-raises sources: distinct, by start (numbers), then id in code-unit order', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'a', 'CONTROL_STRUCTURE', 'THROW', '12:8-12:20')
      .node('m', 'B', 'CONTROL_STRUCTURE', 'THROW', '12:8-12:20')
      .node('m', 'zz', 'CONTROL_STRUCTURE', 'THROW', '9:8-9:20')
      .node('m', 'k', 'CONTROL_STRUCTURE', 'CATCH', '10:4-11:20')
      .cfg('m', 'a', 'next')
      .cfg('m', 'B', 'next')
      .cfg('m', 'zz', 'next')
      .cfg('m', 'k', 'next')
      .cfg('a', 'mr', 'exception')
      .cfg('B', 'mr', 'exception')
      .cfg('k', 'mr', 'false')
      .cfg('k', 'mr', 'exception') // one source, two raising edges: listed once
      .cfg('zz', 'mr', 'exception');
    expect(
      alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual(['1:4 always raises: every path through f ends in a raise [m zz k B a]']);
  });

  it('a repeated METHOD id is one METHOD: one finding, one no-tier, in every rule', () => {
    const t = new Tier()
      .method('m', 'f')
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '2:4-3:12')
      .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', '3:8-3:20')
      .node('m', 'dead', 'STATEMENT', 'pass', '4:4-4:8')
      .cfg('m', 'i', 'next')
      .cfg('i', 't', 'true')
      .cfg('t', 'mr', 'exception')
      .cfg('dead', 'mr', 'next')
      .method('ts', 'g', 20)
      .method('ts', 'g', 20);
    const p = t.payload();
    const tally = { CFG: { 'no-tier': 1 } };
    const dead = unreachableCode(p, ANALYZE_DEFAULTS);
    const constant = constantConditions(p, ANALYZE_DEFAULTS);
    const raising = alwaysRaises(p, ANALYZE_DEFAULTS);
    expect([dead.findings.length, constant.findings.length, raising.findings.length]).toStrictEqual(
      [1, 1, 1],
    );
    expect([dead.skipped, constant.skipped, raising.skipped]).toStrictEqual([tally, tally, tally]);
  });

  it('a nameless METHOD is named by its id; a node with no location gives no finding', () => {
    const t = new Tier()
      .method('m')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '2:4-3:12')
      .node('m', 'j', 'CONTROL_STRUCTURE', 'IF') // always true, but no range
      .node('m', 'p', 'STATEMENT', 'pass', '3:8-3:12')
      .cfg('m', 'i', 'next')
      .cfg('i', 'j', 'true')
      .cfg('j', 'p', 'true')
      .cfg('p', 'mr', 'next');
    expect(
      constantConditions(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual(['2:4 constant condition in m: this if is always true [i m]']);
    const nowhere: GraphPayload = {
      seq: 1,
      nodes: [
        { id: 'm', type: 'METHOD', name: 'f', data: { file: 'm.py' } },
        { id: 'mr', type: 'METHOD_RETURN', data: { file: 'm.py' } },
        {
          id: 't',
          type: 'CONTROL_STRUCTURE',
          data: { file: 'm.py', range: '2:4-2:20', control_structure_type: 'THROW' },
        },
      ],
      edges: [
        { source: 'm', target: 'mr', type: 'CONTAINS' },
        { source: 'm', target: 't', type: 'CONTAINS' },
        { source: 'm', target: 't', type: 'CFG', data: { kind: 'next' } },
        { source: 't', target: 'mr', type: 'CFG', data: { kind: 'exception' } },
      ],
    };
    expect(alwaysRaises(nowhere, ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it('<what> falls back to the label in lower case when the property is not a string', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 's', 'STATEMENT', undefined, '3:4-3:9')
      .node('m', 'c', 'CONTROL_STRUCTURE', undefined, '5:4-6:9')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('s', 'mr', 'next')
      .cfg('c', 'mr', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '3:4 unreachable code in f: no path from its entry reaches this statement [s m]',
      '5:4 unreachable code in f: no path from its entry reaches this control_structure [c m]',
    ]);
  });
});

describe('round two: what an asynchronous exception or a WITH can reach', () => {
  // L5b: a FINALLY seeds nothing; the stored CFG enters every finally its try reaches.
  it('a FINALLY no edge enters is unreachable: the head of its dead region', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'try', 'CONTROL_STRUCTURE', 'TRY', '2:4-6:20')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '3:8-4:16')
      .node('m', 'p', 'STATEMENT', 'pass', '4:12-4:16')
      .node('m', 'fin', 'CONTROL_STRUCTURE', 'FINALLY', '5:4-6:20')
      .node('m', 'e', 'STATEMENT', 'expression', '6:8-6:20')
      .cfg('m', 'try', 'next')
      .cfg('try', 'w', 'next')
      .cfg('w', 'p', 'true')
      .cfg('p', 'w', 'next')
      .cfg('fin', 'e', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '5:4 unreachable code in f: no path from its entry reaches this finally [fin m]',
    ]);
    // with the edge the stored CFG now has (the literal while's back jump), nothing is dead
    const entered = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'try', 'CONTROL_STRUCTURE', 'TRY', '2:4-6:20')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '3:8-4:16')
      .node('m', 'p', 'STATEMENT', 'pass', '4:12-4:16')
      .node('m', 'fin', 'CONTROL_STRUCTURE', 'FINALLY', '5:4-6:20')
      .node('m', 'e', 'STATEMENT', 'expression', '6:8-6:20')
      .cfg('m', 'try', 'next')
      .cfg('try', 'w', 'next')
      .cfg('w', 'p', 'true')
      .cfg('p', 'w', 'next')
      .cfg('w', 'fin', 'exception')
      .cfg('fin', 'e', 'next')
      .cfg('e', 'mr', 'next');
    expect(unreachableCode(entered.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it('an IF there, with only its true edge, is not reached: no constant-condition finding', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '3:8-4:16')
      .node('m', 'fin', 'CONTROL_STRUCTURE', 'FINALLY', '5:4-7:20')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '6:8-7:20')
      .node('m', 'e', 'STATEMENT', 'expression', '7:12-7:20')
      .cfg('m', 'w', 'next')
      .cfg('w', 'w', 'true')
      .cfg('fin', 'i', 'next')
      .cfg('i', 'e', 'true');
    expect(constantConditions(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it('a normal exit behind a CATCH that no edge enters keeps always-raises quiet', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '2:4-3:24')
      .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', '3:8-3:24')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '5:8-6:16')
      .node('m', 'k', 'CONTROL_STRUCTURE', 'CATCH', '7:4-8:16')
      .node('m', 'r', 'RETURN', undefined, '8:8-8:16')
      .cfg('m', 'i', 'next')
      .cfg('i', 't', 'true')
      .cfg('i', 'w', 'false')
      .cfg('w', 'w', 'true')
      .cfg('t', 'mr', 'exception')
      .cfg('k', 'r', 'true')
      .cfg('r', 'mr', 'next');
    expect(alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  // L5b: the code after a WITH seeds nothing; `with a, b:` leads on by its own exception edge.
  it('the code after a reached WITH is reached only by an edge', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '2:4-3:19')
      .node('m', 'r1', 'RETURN', undefined, '3:8-3:19')
      .node('m', 'r2', 'RETURN', undefined, '4:4-4:16')
      .node('m', 'r3', 'RETURN', undefined, '5:4-5:16')
      .cfg('m', 'w', 'next')
      .cfg('w', 'r1', 'next')
      .cfg('r1', 'mr', 'next')
      .cfg('r2', 'mr', 'next')
      .cfg('r3', 'mr', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '4:4 unreachable code in f: no path from its entry reaches this return [r2 m]',
      '5:4 unreachable code in f: no path from its entry reaches this return [r3 m]',
    ]);
    const led = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '2:4-3:19')
      .node('m', 'r1', 'RETURN', undefined, '3:8-3:19')
      .node('m', 'r2', 'RETURN', undefined, '4:4-4:16')
      .cfg('m', 'w', 'next')
      .cfg('w', 'r1', 'next')
      .cfg('w', 'r2', 'exception')
      .cfg('r1', 'mr', 'next')
      .cfg('r2', 'mr', 'next');
    expect(unreachableCode(led.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
    // an unreached WITH seeds nothing: the dead WITH is the head
    const dead = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r0', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '3:4-4:19')
      .node('m', 'r1', 'RETURN', undefined, '4:8-4:19')
      .node('m', 'r2', 'RETURN', undefined, '5:4-5:16')
      .cfg('m', 'r0', 'next')
      .cfg('r0', 'mr', 'next')
      .cfg('w', 'r1', 'next')
      .cfg('r1', 'mr', 'next')
      .cfg('r2', 'mr', 'next');
    expect(
      unreachableCode(dead.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '3:4 unreachable code in f: no path from its entry reaches this with [w m]',
      '5:4 unreachable code in f: no path from its entry reaches this return [r2 m]',
    ]);
  });

  it('an assert edge is never raising', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WHILE', '2:4-3:16')
      .node('m', 'a', 'STATEMENT', 'assert', '3:8-3:16')
      .cfg('m', 'w', 'next')
      .cfg('w', 'a', 'true')
      .cfg('a', 'w', 'next')
      .cfg('a', 'mr', 'exception');
    expect(alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it("WITH containment: the same METHOD's WITH only, start and end both inside", () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', '4:8-4:20')
      .cfg('m', 't', 'next')
      .cfg('t', 'mr', 'exception')
      .method('n', 'g', 1) // another METHOD whose WITH's range covers m's THROW
      .node('n', 'nmr', 'METHOD_RETURN')
      .node('n', 'nw', 'CONTROL_STRUCTURE', 'WITH', '3:4-6:0')
      .cfg('n', 'nw', 'next')
      .cfg('nw', 'nmr', 'next')
      .method('o', 'h', 20)
      .node('o', 'omr', 'METHOD_RETURN')
      .node('o', 'ow', 'CONTROL_STRUCTURE', 'WITH', '22:4-24:20')
      .node('o', 'ot', 'CONTROL_STRUCTURE', 'THROW', '21:4-23:10') // starts before the WITH
      .cfg('o', 'ot', 'next')
      .cfg('ot', 'omr', 'exception');
    expect(
      alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '1:4 always raises: every path through f ends in a raise [m t]',
      '20:4 always raises: every path through h ends in a raise [o ot]',
    ]);
  });
});

// Sabotage gaps (L5a sabotage A6 and F4, which survived): the WITH guard's exact reach.
describe('sabotage gaps: what a reached WITH makes reached', () => {
  // L5b: reached only by edges. Without the edge the stored CFG now has (the loop's back jump, which the
  // with's __exit__ may suppress), the return is dead and every reached exit raises; with it, the function
  // returns. One item, so the WITH itself has no way on (round two, review B).
  it('always-raises: the code after a WITH is reached by its edge (with s: while True: pass)', () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'i', 'CONTROL_STRUCTURE', 'IF', '2:4-3:24')
      .node('m', 't', 'CONTROL_STRUCTURE', 'THROW', '3:8-3:24')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '4:4-6:20')
      .node('m', 'loop', 'CONTROL_STRUCTURE', 'WHILE', '5:8-6:20')
      .node('m', 'p', 'STATEMENT', 'pass', '6:12-6:16')
      .node('m', 'r', 'RETURN', undefined, '7:4-7:12')
      .cfg('m', 'i', 'next')
      .cfg('i', 't', 'true')
      .cfg('i', 'w', 'false')
      .cfg('t', 'mr', 'exception')
      .cfg('w', 'loop', 'next')
      .cfg('loop', 'p', 'true')
      .cfg('p', 'loop', 'next')
      .cfg('r', 'mr', 'next');
    expect(
      alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => f.nodeIds),
    ).toStrictEqual([['m', 't']]);
    t.cfg('loop', 'r', 'exception');
    expect(alwaysRaises(t.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([]);
  });

  it("unreachable-code: only what starts at or after the WITH's end; dead code in its body stays dead", () => {
    const t = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'w', 'CONTROL_STRUCTURE', 'WITH', '2:4-4:16')
      .node('m', 'r', 'RETURN', undefined, '3:8-3:16')
      .node('m', 'x', 'STATEMENT', 'expression', '4:8-4:16')
      .cfg('m', 'w', 'next')
      .cfg('w', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('x', 'mr', 'next');
    expect(
      unreachableCode(t.payload(), ANALYZE_DEFAULTS).findings.map((f) => at(stripCoverage(f))),
    ).toStrictEqual([
      '4:8 unreachable code in f: no path from its entry reaches this expression [x m]',
    ]);
  });
});

// BMO-224 (decisions 372, 376, 392): no-body apart from no-tier, and function coverage on flow findings.
const BODILESS_T_TS = [
  'interface I { m(): void; }',
  'abstract class A { abstract n(): void; k(): void {} }',
  'function o(x: string): void;',
  'function o(x: unknown): void {}',
  'export function outer(): number { const inc = (x: number) => x + 1; return inc(1); }',
  'export const add = (a: number) => a + 1;',
  '',
].join('\n');

describe('no-body apart from no-tier and function coverage (BMO-224)', () => {
  // catches: a bodied nested arrow counted no-body, or no-tier (decision 396, BMO-228: it has its
  // own statement tier); every no-CFG METHOD counted no-body is caught below (damaged content, j.js)
  it('flow rules tally no-body apart from no-tier', async () => {
    const payload = await indexedPayload({ 't.ts': BODILESS_T_TS });
    const want = { CFG: { 'no-body': 3 } };
    expect([
      unreachableCode(payload, ANALYZE_DEFAULTS).skipped,
      constantConditions(payload, ANALYZE_DEFAULTS).skipped,
      alwaysRaises(payload, ANALYZE_DEFAULTS).skipped,
    ]).toStrictEqual([want, want, want]);
  });

  // catches: reading an absent property as bodiless
  it('a payload with no bodiless property reads as before', () => {
    const payload = new Tier().method('m1', 'f1', 1).method('m2', 'f2', 10).payload();
    const want = { CFG: { 'no-tier': 2 } };
    expect([
      unreachableCode(payload, ANALYZE_DEFAULTS).skipped,
      constantConditions(payload, ANALYZE_DEFAULTS).skipped,
      alwaysRaises(payload, ANALYZE_DEFAULTS).skipped,
    ]).toStrictEqual([want, want, want]);
  });

  // catches: no-body written with a count of 0
  it('a bodied METHOD with damaged content stays no-tier', async () => {
    const payload = await indexedPayload({ 'flow/notier.ts': NOTIER_TS });
    const want = { CFG: { 'no-tier': 1 } };
    expect([
      unreachableCode(payload, ANALYZE_DEFAULTS).skipped,
      constantConditions(payload, ANALYZE_DEFAULTS).skipped,
      alwaysRaises(payload, ANALYZE_DEFAULTS).skipped,
    ]).toStrictEqual([want, want, want]);
  });

  // catches: a damaged declaration read as a signature counted no-body (decision 393: tree-sitter
  // reads this body `{}` as the damaged return type, so the node is a function_signature)
  it('a damaged signature is not bodiless and stays no-tier', async () => {
    const payload = await indexedPayload({ 'flow/t2.ts': 'function h(): @@ {}\n' });
    const want = { CFG: { 'no-tier': 1 } };
    expect([
      unreachableCode(payload, ANALYZE_DEFAULTS).skipped,
      constantConditions(payload, ANALYZE_DEFAULTS).skipped,
      alwaysRaises(payload, ANALYZE_DEFAULTS).skipped,
    ]).toStrictEqual([want, want, want]);
  });

  // catches: bodiless counted in the total (8 of 12); a no-tier METHOD left out (9 of 9); a per-file figure (3 of 3); seen counted in tier nodes; the suffix missing on one rule
  // (decision 396, BMO-228: outer's nested inc has its own tier. Loop 13 decision 589: so has j.js's h, which
  // was the one no-tier; w's `with` statement gives it none, so 9 of 10)
  it('each flow finding says how many functions had a statement tier', async () => {
    const payload = await indexedPayload({
      'flow/t.ts': BODILESS_T_TS,
      'flow/ts.ts': FLOW_TS,
      'flow/j.js': 'function h() {}\nfunction w(o) {\n  with (o) {\n    h();\n  }\n}\n',
    });
    const dead = unreachableCode(payload, ANALYZE_DEFAULTS);
    const constant = constantConditions(payload, ANALYZE_DEFAULTS);
    const raising = alwaysRaises(payload, ANALYZE_DEFAULTS);
    const suffix = '; functions: 9 of 10 with a statement tier (0.9)';
    expect([
      dead.findings.map(place),
      constant.findings.map(place),
      raising.findings.map(place),
    ]).toStrictEqual([
      [`${unreachable('flow/ts.ts', '3:2', 'expression', 'u')}${suffix}`],
      [`${ifTrue('flow/ts.ts', '7:2', 'k')}${suffix}`],
      [`${raises('flow/ts.ts', '12:16', 'r')}${suffix}`],
    ]);
    const cov = { seen: 9, total: 10, unit: 'functions' };
    expect([
      dead.findings[0]?.coverage,
      constant.findings[0]?.coverage,
      raising.findings[0]?.coverage,
    ]).toStrictEqual([cov, cov, cov]);
    const wantSkipped = { CFG: { 'no-body': 3, 'no-tier': 1 } };
    expect([dead.skipped, constant.skipped, raising.skipped]).toStrictEqual([
      wantSkipped,
      wantSkipped,
      wantSkipped,
    ]);
  });

  // Loop 13 decision 589: the rules read JavaScript as they read TypeScript. FLOW_TS less its types, so each
  // finding is at FLOW_TS's own place; the callback is JavaScript's most common function.
  // catches: a rule that filters by language; a nested callback left out
  it.each([['js'], ['mjs'], ['cjs'], ['jsx']])(
    'a .%s file gives the three rules what TypeScript gives them',
    async (extension) => {
      const path = `flow/a.${extension}`;
      const source = FLOW_TS.replaceAll(/\): (number|void|never) \{/g, ') {');
      const callback = 'on(() => {\n  return 1;\n  late();\n});\n';
      const payload = await indexedPayload({ [path]: `${source}${callback}` });
      const suffix = '; functions: 4 of 4 with a statement tier (1)';
      expect(
        [
          unreachableCode(payload, ANALYZE_DEFAULTS),
          constantConditions(payload, ANALYZE_DEFAULTS),
          alwaysRaises(payload, ANALYZE_DEFAULTS),
        ].map(({ findings, skipped }) => [findings.map(place), skipped]),
      ).toStrictEqual([
        [
          [
            `${unreachable(path, '3:2', 'expression', 'u')}${suffix}`,
            `${unreachable(path, '17:2', 'expression', 'on()')}${suffix}`,
          ],
          {},
        ],
        [[`${ifTrue(path, '7:2', 'k')}${suffix}`], {}],
        [[`${raises(path, '12:16', 'r')}${suffix}`], {}],
      ]);
    },
  );

  // catches: no-tier METHODs left out of the total; an absent property read as bodiless
  it('a hand-built payload with no bodiless property', () => {
    const payload = new Tier()
      .method('m', 'f')
      .node('m', 'mr', 'METHOD_RETURN')
      .node('m', 'r', 'RETURN', undefined, '2:4-2:12')
      .node('m', 'd', 'STATEMENT', 'expression', '3:4-3:9')
      .cfg('m', 'r', 'next')
      .cfg('r', 'mr', 'next')
      .cfg('d', 'mr', 'next')
      .method('nt', 'g', 20)
      .payload();
    const outcome = unreachableCode(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings).toHaveLength(1);
    const [only] = outcome.findings;
    expect(only?.message).toBe(
      'unreachable code in f: no path from its entry reaches this expression; functions: 1 of 2 with a statement tier (0.5)',
    );
    expect(only?.coverage).toStrictEqual({ seen: 1, total: 2, unit: 'functions' });
    expect(outcome.skipped).toStrictEqual({ CFG: { 'no-tier': 1 } });
  });
});

// Loop 13 decision 587, item 3: a labelled stub (METHOD.seat_stub) that would be a finding is counted
// in skipped.CFG as seat-stub instead, and is still a function with a statement tier.
/** `f`, whose one statement throws, and `g` the same, each marked by `marks` in turn. */
const pair = (marks: readonly unknown[]): GraphPayload => {
  const t = new Tier();
  for (const [i, id] of ['f', 'g'].entries()) {
    const line = i * 50 + 1;
    t.method(id, id, line)
      .node(id, `${id}-mr`, 'METHOD_RETURN')
      .node(
        id,
        `${id}-t`,
        'CONTROL_STRUCTURE',
        'THROW',
        `${String(line + 1)}:4-${String(line + 1)}:20`,
      )
      .cfg(id, `${id}-t`, 'next')
      .cfg(`${id}-t`, `${id}-mr`, 'exception');
  }
  const { nodes, edges } = t.payload();
  let next = 0;
  const marked = nodes.map((n) =>
    n.type === 'METHOD' && marks[next++] !== undefined
      ? { ...n, data: { ...n.data, seat_stub: marks[next - 1] } }
      : n,
  );
  return { seq: 1, nodes: marked, edges };
};

describe('always-raises leaves labelled stubs out (loop 13 decision 587)', () => {
  it('counts the stub, reports the other, and leaves the coverage as it was', () => {
    const outcome = alwaysRaises(pair([true, undefined]), ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => [f.message, f.nodeIds])).toStrictEqual([
      [
        'always raises: every path through g ends in a raise; functions: 2 of 2 with a statement tier (1)',
        ['g', 'g-t'],
      ],
    ]);
    expect(outcome.skipped).toStrictEqual({ CFG: { 'seat-stub': 1 } });
    expect(alwaysRaises(pair([true, true]), ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { CFG: { 'seat-stub': 2 } },
    });
  });

  it('reads only true as the mark', () => {
    for (const value of [undefined, false, 'true', 1]) {
      const outcome = alwaysRaises(pair([value, value]), ANALYZE_DEFAULTS);
      expect([value, outcome.findings.length, outcome.skipped]).toStrictEqual([value, 2, {}]);
    }
  });

  it('counts only a function that would be a finding', () => {
    // f also leaves normally and g has no location; then neither has a CFG edge.
    const { nodes, edges } = pair([true, true]);
    const normal = edges.map((e) => (e.target === 'f-mr' ? { ...e, data: { kind: 'next' } } : e));
    const unlocated = nodes.map((n) =>
      n.id === 'g' ? { ...n, data: { seat_stub: true, file: 'm.py' } } : n,
    );
    expect(
      alwaysRaises({ seq: 1, nodes: unlocated, edges: normal }, ANALYZE_DEFAULTS),
    ).toStrictEqual({ findings: [], skipped: {} });
    expect(alwaysRaises({ seq: 1, nodes, edges: [] }, ANALYZE_DEFAULTS).skipped).toStrictEqual({
      CFG: { 'no-tier': 2 },
    });
  });

  it('the other flow rules read a stub as any function', () => {
    const payload = pair([true, true]);
    expect(unreachableCode(payload, ANALYZE_DEFAULTS).skipped).toStrictEqual({});
    expect(constantConditions(payload, ANALYZE_DEFAULTS).skipped).toStrictEqual({});
  });

  it('on indexed TypeScript: the SEAT: stubs are counted, the other throws reported', async () => {
    const payload = await indexedPayload({
      'a.ts': [
        "export function seat(): void { throw new Error('SEAT: later'); }",
        "export function plain(): void { throw new Error('not built yet'); }",
        "export class C { m(): void { throw new TypeError('SEAT: later'); } sig?(): void }",
        "export function late(): void { seat(); throw new Error('SEAT: later'); }",
        'export abstract class D { abstract n(): void }',
        '',
      ].join('\n'),
    });
    const outcome = alwaysRaises(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => place(stripCoverage(f)))).toStrictEqual([
      'a.ts:2:16 info always raises: every path through plain ends in a raise',
      'a.ts:4:16 info always raises: every path through late ends in a raise',
    ]);
    expect(outcome.skipped).toStrictEqual({ CFG: { 'no-body': 2, 'seat-stub': 2 } });
  });
});
