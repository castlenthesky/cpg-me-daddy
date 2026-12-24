// Which conditions decide whether a line runs (sprint 14B, loop 14 decision 651). Beside each line stand its
// counts, `<conditions> <hidden>`, worked out by hand from the doc comment of conditions.ts, never from a run:
// a line's hidden conditions are those that do not stand around it. `- -` is a line with no way out, which has
// no count. A line that has a node and no count written beside it fails its test. The programs are indexed for
// real: the counts are of the graph the extractor writes.

import type { GraphPayload } from '@cpg/model';
import { beforeAll, describe, expect, it } from 'vitest';
import { indexWith } from '../../test/support/indexed';
import { createEngine } from '../engine';
import { conditionsOf, depthOf, type LineConditions, type MethodConditions } from './conditions';
import { flowGraph, rangeOf } from './flow';

const indexed = (files: Readonly<Record<string, string>>) =>
  indexWith(
    createEngine({
      version: '0',
      consumers: { inspect: false, store: 'memory', vscode: false },
    }),
    files,
  );

const TS: Readonly<Record<string, string>> = {
  'guards: nothing around the last line, two conditions decide it': `
export function f(x: any, y: any) {
  if (!x) return; // 0 0
  if (!y) return; // 1 1
  work(); // 2 2
}`,
  'the same two conditions around the line hide nothing': `
export function f(x: any, y: any) {
  if (x) { // 0 0
    if (y) { // 1 0
      work(); // 2 0
    }
  }
  work(); // 0 0
}`,
  'a break leaves the inner loop only': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    for (const y of x) { // 1 0
      if (y) break; // 2 0
      work(); // 3 1
    }
    work(); // 1 0
  }
  work(); // 0 0
}`,
  'a break to a label leaves both': `
export function f(xs: any[]) {
  outer: for (const x of xs) { // 0 0
    for (const y of x) { // 1 0
      if (y.stop) break outer; // 2 0
      use(y); // 3 1
    }
    row(x); // 3 2
  }
  done(); // 0 0
}`,
  'a return in a loop decides what is after the loop': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    if (x) { // 1 0
      return x; // 2 0
    }
    work(); // 2 1
  }
  work(); // 2 2
}`,
  'a continue, in a for with an update': `
export function f(xs: any[]) {
  for (let i = 0; i < xs.length; i += 1) { // 0 0
    if (!xs[i]) continue; // 1 0
    use(xs[i]); // 2 1
  }
  done(); // 0 0
}`,
  'what decided the round before is no condition of the first line': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    first(x); // 1 0
    if (x.last) break; // 1 0
    second(x); // 2 1
  }
  end(); // 0 0
}`,
  'a do is none for its own body, and one after it': `
export function f(x: any) {
  do { // 0 0
    work(); // 0 0
    if (x.stop) return; // 0 0
    other(); // 1 1
  } while (x.more);
  work(); // 2 2
}`,
  'one if is one condition, whatever is in it': `
export function f(a: any, b: any) {
  if (a && b) return; // 0 0
  a ? one() : two(); // 1 1
}`,
  'an if and its else ifs are one': `
export function f(x: any) {
  if (x === 1) { // 0 0
    work(); // 1 0
  } else if (x === 2) { // 0 0
    return; // 1 0
  } else {
    other(); // 1 0
  }
  work(); // 1 1
}`,
  'an if in the braces of an else is one of its own': `
export function f(x: any) {
  if (x === 1) { // 0 0
    return; // 1 0
  } else {
    if (x === 2) { // 1 0
      return; // 2 0
    }
  }
  end(); // 2 2
}`,
  'a switch and its cases are one': `
export function f(x: any) {
  switch (x) { // 0 0
    case 1: // 0 0
      work(); // 1 0
      break; // 1 0
    case 2: // 0 0
      return; // 1 0
    case 3: // 0 0
      work(); // 1 0
      break; // 1 0
    default:
      other(); // 1 0
  }
  work(); // 1 1
}`,
  'a break of a switch is none of its loop, a continue in it is': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    switch (x.kind) { // 1 0
      case 1: // 1 0
        one(); // 2 0
      case 2: // 1 0
        two(); // 2 0
        break; // 2 0
      case 3: // 1 0
        continue; // 2 0
    }
    rest(x); // 2 1
  }
}`,
  'a try is none for its body, one for its handler, none after it when the handler goes on': `
export function f(x: any) {
  try { // 0 0
    risky(x); // 0 0
    more(x); // 0 0
  } catch (e) { // 0 0
    log(e); // 1 0
  }
  work(); // 0 0
}`,
  'a handler that leaves makes the try one for the lines after it': `
export function f(x: any) {
  try { // 0 0
    if (x) { // 0 0
      risky(x); // 1 0
    }
    work(); // 0 0
  } catch (e) { // 0 0
    return; // 1 0
  }
  work(); // 1 1
}`,
  'a try in a loop whose handler continues': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    try { // 1 0
      risky(x); // 1 0
      work(); // 1 0
    } catch (e) { // 1 0
      continue; // 2 0
    }
    work(); // 2 1
  }
}`,
  'a guard in a try counts past what may raise': `
export function f(x: any) {
  try { // 0 0
    if (!x) return; // 0 0
    risky(x); // 1 1
    work(); // 1 1
  } catch (e) { // 0 0
    log(e); // 1 0
  }
  work(); // 1 1
}`,
  'an if before a throw decides the handler': `
export function f(x: any) {
  try { // 0 0
    if (x.bad) throw new Error(); // 0 0
    one(); // 1 1
  } catch (e) { // 1 1
    log(e); // 2 1
  }
  four(); // 0 0
}`,
  'a return through a finally: the finally runs, the line after it may not': `
export function f(x: any) {
  try { // 0 0
    if (!x) return; // 0 0
    risky(x); // 1 1
  } finally { // 0 0
    cleanup(); // 0 0
  }
  work(); // 1 1
}`,
  'a return through two': `
export function f(x: any) {
  try { // 0 0
    try { // 0 0
      if (x.skip) return; // 0 0
      one(); // 1 1
    } finally { // 0 0
      two(); // 0 0
    }
    three(); // 1 1
  } finally { // 0 0
    four(); // 0 0
  }
  five(); // 1 1
}`,
  'a throw through a finally to a handler': `
export function f(x: any) {
  try { // 0 0
    try { // 0 0
      if (x.bad) throw new Error(); // 0 0
      one(); // 1 1
    } finally { // 0 0
      two(); // 0 0
    }
    three(); // 1 1
  } catch (e) { // 1 1
    log(e); // 2 1
  }
  four(); // 0 0
}`,
  'a break of the loop through a finally, which has an if of its own': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    try { // 1 0
      if (x.done) break; // 1 0
      use(x); // 2 1
    } finally { // 1 0
      if (x.open) { // 1 0
        close(x); // 2 0
      }
    }
    after(x); // 2 1
  }
  done(); // 0 0
}`,
  'a break of a loop in the try does not go through its finally': `
export function f(xs: any[]) {
  try { // 0 0
    for (const x of xs) { // 0 0
      if (x.done) break; // 1 0
      use(x); // 2 1
    }
    after(); // 0 0
  } finally { // 0 0
    close(); // 0 0
  }
  done(); // 0 0
}`,
  'a break of a switch through a finally': `
export function f(x: any) {
  switch (x.kind) { // 0 0
    case 1: // 0 0
      try { // 1 0
        if (x.skip) break; // 1 0
        one(); // 2 1
      } finally { // 1 0
        two(); // 1 0
      }
      three(); // 2 1
      break; // 2 1
    case 2: // 0 0
      four(); // 1 0
  }
  end(); // 0 0
}`,
  'a break through two finallies': `
export function f(xs: any[]) {
  for (const x of xs) { // 0 0
    try { // 1 0
      try { // 1 0
        if (x.done) break; // 1 0
        one(x); // 2 1
      } finally { // 1 0
        two(x); // 1 0
      }
      three(x); // 2 1
    } finally { // 1 0
      four(x); // 1 0
    }
    five(x); // 2 1
  }
  six(); // 0 0
}`,
  'a continue of a handler through its finally, in a for with an update': `
export function f(xs: any[]) {
  for (let i = 0; i < 3; i += 1) { // 0 0
    try { // 1 0
      one(i); // 1 0
    } catch (e) { // 1 0
      if (e) continue; // 2 0
      log(e); // 3 1
    } finally { // 1 0
      two(i); // 1 0
    }
    three(i); // 3 2
  }
  four(); // 0 0
}`,
  'an endless loop is no condition, and its lines have none to count': `
export function f(q: any) {
  while (true) { // - -
    if (q.a) { // - -
      work(); // - -
    }
  }
}`,
  'nor have the lines that lead only into it': `
export function f(q: any) {
  if (!q) { // 0 0
    return; // 0 0
  }
  start(); // - -
  while (true) { // - -
    step(); // - -
  }
}`,
  'a loop that a return ends is not endless': `
export function f(q: any) {
  while (true) { // 0 0
    if (q.a) return; // 0 0
    work(); // 1 1
  }
}`,
  'a function in a function has its own lines': `
export function f(xs: any[], a: any) {
  if (!a) return; // 0 0
  xs.forEach((x) => { // 1 1
    if (!x) return; // 0 0
    use(x); // 1 1
  });
}`,
  'exits in blocks above decide with the ifs around them': `
export function f(m: any) {
  if (m) { // 0 0
    const c = get(m); // 1 0
    if (c) return c; // 1 0
  }
  work(); // 2 2
}`,
};

const PY: Readonly<Record<string, string>> = {
  'the else of a for: the loop and the if of the break, neither around it': `
def f(xs):
    for x in xs:  # 0 0
        if x:  # 1 0
            break  # 2 0
    else:
        work()  # 2 2
    work()  # 0 0`,
  'the else of a while that a return skips': `
def f(q):
    while q.more:  # 0 0
        if q.bad:  # 1 0
            return  # 2 0
        q.step()  # 2 1
    else:
        tidy()  # 2 2
    end()  # 2 2`,
  'an assert is one': `
def f(x):
    assert x  # 0 0
    work()  # 1 1`,
  'an assert in a try decides its handler': `
def f(x):
    try:  # 0 0
        assert x  # 0 0
        one()  # 1 1
    except AssertionError:  # 1 1
        log(x)  # 2 1
    end()  # 0 0`,
  'an if and its elifs are one': `
def f(x):
    if x == 1:  # 0 0
        work()  # 1 0
    elif x == 2:  # 0 0
        return  # 1 0
    elif x == 3:  # 0 0
        work()  # 1 0
    else:
        other()  # 1 0
    work()  # 1 1`,
  'an if in an else is one of its own': `
def f(x):
    if x == 1:  # 0 0
        return  # 1 0
    else:
        if x == 2:  # 1 0
            return  # 2 0
    end()  # 2 2`,
  'a match and its cases are one': `
def f(x):
    match x:  # 0 0
        case 1:  # 0 0
            one()  # 1 0
        case 2 if x.ok:  # 0 0
            return  # 1 0
        case _:  # 0 0
            other()  # 1 0
    end()  # 1 1`,
  'typed handlers: the try is one for them and its else, and after it when one leaves': `
def f(x):
    try:  # 0 0
        risky(x)  # 0 0
    except ValueError:  # 0 0
        log(x)  # 1 0
    except KeyError:  # 0 0
        return  # 1 0
    else:
        other()  # 1 0
    work()  # 1 1`,
  'typed handlers that all go on: none after it, though they may let the raise out': `
def f(x):
    try:  # 0 0
        risky(x)  # 0 0
    except ValueError:  # 0 0
        log(x)  # 1 0
    except KeyError:  # 0 0
        log(x)  # 1 0
    work()  # 0 0`,
  'a with that may suppress is none, the if of a raise in it is one': `
def f(x):
    with ctx():  # 0 0
        if x:  # 0 0
            raise ValueError  # 1 0
        work()  # 1 1
    work()  # 1 1`,
  'a continue through a finally that ends the loop body': `
def f(xs):
    for x in xs:  # 0 0
        try:  # 1 0
            if not x:  # 1 0
                continue  # 2 0
            one(x)  # 2 1
        finally:  # 1 0
            two(x)  # 1 0
    three()  # 0 0`,
  'a finally in a with leads to the next line of the with': `
def f(x):
    with lock():  # 0 0
        if x:  # 0 0
            return  # 1 0
        try:  # 1 1
            one()  # 1 1
        finally:  # 1 1
            two()  # 1 1
        three()  # 1 1
    four()  # 1 1`,
};

const programs = [
  ...Object.entries(TS).map(([name, text], k) => ({ name, text, path: `t${String(k)}.ts` })),
  ...Object.entries(PY).map(([name, text], k) => ({ name, text, path: `p${String(k)}.py` })),
];

interface Read {
  readonly file: string;
  readonly method: string;
  readonly of: MethodConditions | undefined;
  /** The first node of each source line: its counts, or `- -`. */
  readonly counts: ReadonlyMap<number, string>;
}

const lineOf = (node: Parameters<typeof rangeOf>[0]): number => (rangeOf(node)?.startRow ?? -1) + 1;

/** Every METHOD of `payload` that has a tier. */
const read = (payload: GraphPayload): Read[] => {
  const graph = flowGraph(payload);
  return graph.methods.map((flow) => {
    const of = conditionsOf(graph, flow);
    const byId = new Map(of?.lines.map((line) => [line.node.id, line]));
    const column = (node: (typeof flow.tier)[number]) => rangeOf(node)?.startColumn ?? -1;
    const counts = new Map<number, string>();
    for (const node of flow.tier.toSorted((a, b) => column(a) - column(b))) {
      const line = byId.get(node.id);
      const text = line ? `${String(line.conditions.length)} ${String(line.hidden.length)}` : '- -';
      if (!counts.has(lineOf(node))) counts.set(lineOf(node), text);
    }
    return { file: String(flow.method.data?.['file']), method: flow.method.name ?? '', of, counts };
  });
};

/** `<line>: <source> => <counts>` of every line that has them. */
const annotated = (text: string, counts: ReadonlyMap<number, string>): string[] =>
  text.split('\n').flatMap((source, k) => {
    const count = counts.get(k + 1);
    const code = source.replace(/\s*(\/\/|#) \S+ \S+$/, '').trim();
    return count === undefined ? [] : [`${String(k + 1)}: ${code} => ${count}`];
  });

const written = (text: string): ReadonlyMap<number, string> =>
  new Map(
    text.split('\n').flatMap((source, k) => {
      const count = /(?:\/\/|#) (\S+ \S+)$/.exec(source)?.[1];
      return count === undefined ? [] : [[k + 1, count] as const];
    }),
  );

describe('the conditions of each line', () => {
  let methods: Read[] = [];
  beforeAll(async () => {
    methods = read(await indexed(Object.fromEntries(programs.map((p) => [p.path, `${p.text}\n`]))));
  });

  it.each(programs)('$name ($path)', ({ path, text }) => {
    const counts = new Map(
      methods.filter(({ file }) => file === path).flatMap((m) => [...m.counts]),
    );
    expect(annotated(text, counts)).toEqual(annotated(text, written(text)));
  });

  it('every program counts a line', () => {
    expect(programs.filter(({ text }) => written(text).size < 2)).toEqual([]);
  });
});

/** The one METHOD of `source`. */
const only = async (source: string, path = 'a.ts'): Promise<MethodConditions> => {
  const [first] = read(await indexed({ [path]: `${source}\n` }));
  if (first?.of === undefined) throw new Error('no conditions');
  return first.of;
};
const at = (of: MethodConditions, line: number): LineConditions => {
  const found = of.lines.find(({ node }) => lineOf(node) === line);
  if (found === undefined) throw new Error(`no line ${String(line)}`);
  return found;
};

describe('which conditions they are', () => {
  it('each is its first node, in source order: the if of a chain, the switch, the try', async () => {
    const of = await only(`export function f(x: any, xs: any[]) {
  if (x.a) one();
  else if (x.b) return;
  switch (x.c) {
    case 1: return;
  }
  for (const y of xs) {
    try { two(y); } catch (e) { continue; }
    if (y.z) {
      three(y);
    }
  }
}`);
    const three = at(of, 10);
    expect(three.conditions.map(lineOf)).toEqual([2, 4, 7, 8, 9]);
    expect(three.conditions.map((n) => n.data?.['control_structure_type'])).toEqual([
      'IF',
      'SWITCH',
      'FOR',
      'TRY',
      'IF',
    ]);
    expect(three.hidden.map(lineOf)).toEqual([2, 4, 8]);
  });

  it('gives the lines in source order, whatever order the graph has them in', async () => {
    const payload = await indexed({
      'a.ts': 'export function f(x: any) {\n  if (!x) return;\n  one();\n  two();\n}\n',
    });
    const turned = { ...payload, edges: payload.edges.toReversed() };
    for (const graph of [payload, turned]) {
      const lines = read(graph)[0]?.of?.lines.map(({ node }) => [lineOf(node), node.type]);
      expect(lines).toEqual([
        [2, 'CONTROL_STRUCTURE'],
        [2, 'RETURN'],
        [3, 'STATEMENT'],
        [4, 'STATEMENT'],
      ]);
    }
  });
});

/** `<line> <silent|loud> <under>` of each exit that skips `line`. */
const exits = async (source: string, line: number, path?: string): Promise<string[]> => {
  const of = await only(source, path);
  return of
    .exitsBefore(at(of, line))
    .map(
      (exit) =>
        `${String(lineOf(exit.node))} ${exit.silent ? 'silent' : 'loud'} ${String(exit.under)}`,
    );
};

describe('the exits before a line', () => {
  it('a return is silent, a throw is loud; under counts the hidden conditions around it', async () => {
    const source = `export function f(m: any) {
  if (m.a) {
    const c = get(m);
    if (c) return c;
  }
  if (m.b) throw new Error();
  if (m.c) {
    if (m.d) return;
    work();
  }
}`;
    expect(await exits(source, 6)).toEqual(['4 silent 2']);
    // m.c stands around line 9 too: it is not hidden.
    expect(await exits(source, 9)).toEqual(['4 silent 2', '6 loud 1', '8 silent 1']);
  });

  it('a jump that leads on to the line is none: the break of a switch or of a loop above', async () => {
    const source = `export function f(x: any, xs: any[]) {
  switch (x) {
    case 1: one(); break;
    case 2: return;
  }
  for (const y of xs) {
    if (y.stop) break;
    if (y.bad) return;
  }
  work();
}`;
    expect(await exits(source, 10)).toEqual(['4 silent 1', '8 silent 2']);
  });

  it('a break and a continue skip the rest of the round, though the next one comes to it', async () => {
    const source = `export function f(xs: any[]) {
  for (const x of xs) {
    if (x.a) continue;
    if (x.b) break;
    work(x);
  }
}`;
    expect(await exits(source, 5)).toEqual(['3 silent 1', '4 silent 1']);
  });

  it('an assert is one and is loud; what is after the line is none', async () => {
    const source = `def f(x):
    assert x
    if x.a:
        assert x.b
    work()
    if x.c:
        return
    more()`;
    expect(await exits(source, 5, 'a.py')).toEqual(['2 loud 0', '4 loud 1']);
  });

  it('through a finally, and out of a handler', async () => {
    const source = `def f(xs):
    for x in xs:
        try:
            if x.skip:
                continue
            one(x)
        except ValueError:
            return
        finally:
            two(x)
        three(x)`;
    expect(await exits(source, 11, 'a.py')).toEqual(['5 silent 1', '8 silent 1']);
  });
});

/** A jump to a label out of a try with a finally, `after` the last line of the outer try. */
const labelled = (jump: string, after: string) => `export function f(xs: any[]) {
  try {
    outer: for (const x of xs) {
      for (const y of x) {
        try {
          if (y) ${jump} outer;
          one(y);
        } finally {
          two(y);
        }
      }
      row(x);
    }
    ${after}
  } finally {
    close();
  }
}`;
/** A break to a label of a loop in the try. */
const inside = (after: string) => `export function f(xs: any[]) {
  try {
    outer: for (const x of xs) {
      for (const y of x) {
        if (y) break outer;
      }
      row(x);
    }
    ${after}
  } finally {
    close();
  }
}`;

describe('what has no count', () => {
  it('lines with no way out are counted apart', async () => {
    const of = await only(`export function f(m: any) {
  if (m.loop) {
    while (true) {
      tick();
    }
  }
  if (!m.a) return;
  go(m);
}`);
    expect(of.endless).toBe(2);
    // The first if has one way out, so it decides nothing.
    expect(at(of, 8).conditions.map(lineOf)).toEqual([7]);
    expect(of.lines.map(({ node }) => lineOf(node))).toEqual([2, 7, 7, 8]);
  });

  it('a line that nothing reaches is no endless one', async () => {
    const of = await only(`export function f(m: any) {
  return;
  while (true) {
    tick();
  }
}`);
    expect(of.endless).toBe(0);
    expect(of.lines.map(({ node }) => lineOf(node))).toEqual([2]);
  });

  it.each([
    ['a break to a label out of a try with a finally', labelled('break', 'end();')],
    ['a continue to one', labelled('continue', 'end();')],
    // The break goes to the finally here too, though it only ends the loop: the graph has no difference.
    ['a break to a label of a loop that ends the try', inside('')],
  ])('%s: the METHOD has none', async (_name, source) => {
    const methods = read(await indexed({ 'a.ts': `${source}\n` }));
    expect(methods.map(({ of }) => of)).toEqual([undefined]);
  });

  it('a break to a label that stays in the try is as any other', async () => {
    const of = await only(inside('end();'));
    expect(at(of, 7).conditions.map(lineOf)).toEqual([3, 4, 5]);
    expect(at(of, 9).conditions).toEqual([]);
  });
});

describe('depthOf', () => {
  it('the most conditions of one line, and the mean over the lines', async () => {
    // 0, 1 (the return), 1, 2, 2: six over five.
    const of = await only(`export function f(x: any, y: any) {
  if (!x) return;
  if (!y) return;
  work();
}`);
    expect(depthOf(of)).toEqual({ max: 2, mean: 1.2 });
  });

  it('straight-line code and an empty body are 0', async () => {
    expect(depthOf(await only('export function f() { one(); two(); }'))).toEqual({
      max: 0,
      mean: 0,
    });
    expect(depthOf(await only('export function f() {}'))).toEqual({ max: 0, mean: 0 });
  });

  it('a METHOD that is an endless loop has none, never 0', async () => {
    const of = await only('export function f() { while (true) { tick(); } }');
    expect(of.endless).toBe(2);
    expect(depthOf(of)).toBeUndefined();
  });
});
