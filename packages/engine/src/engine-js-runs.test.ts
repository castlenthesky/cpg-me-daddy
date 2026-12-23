// Loop 13, sprint 13P: what a call in a JavaScript file runs, end to end through createEngine, the memory
// store and ts-path, beside what Node runs. Each program is one plain script. The test runs it in Node, over
// every branch it has, and checks the functions a row names; those were worked out by hand from ECMA-262:
// - 13.15.2, 14.3.2.1: an assignment and a declarator bind a name to the object itself, so a property written
//   through one name is there under every other (6.1.7, 10.1.9.2);
// - 13.13, 13.14, 13.16: `a || b`, `a ?? b`, `a && b`, `c ? a : b` and `a, b` give the value of one operand;
// - 15.7.14, 13.2.5.4: a class's computed member names run where the class stands, with the `this` there;
// - 13.3.6.2: the `this` of `o.go()` is o, whatever function o.go holds.
// A call that may run either of two functions links to both (decision 510); one that may run a function the
// source does not tell refuses (decision 502). A set wider than Node's is written out as `answer`.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(source: string, file: string) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-js-runs-'));
  roots.push(root);
  await writeFile(join(root, file), source);
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  return memory.readAll();
}

/** `<row> <callee> -> <functions, less the file>` of every call of the one file; `? <reason>` for none. */
async function callsOf(source: string, file = 'a.js'): Promise<string[]> {
  const { nodes, edges } = await graphOf(source, file);
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present') return [];
      const { startRow: row, startColumn: col } = loc.value.range;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => e.target.replace(`\`${file}\`/`, ''))
        .toSorted();
      const what =
        runs.length > 0 ? runs.join(' | ') : `? ${String(n.data?.['resolution_reason'])}`;
      return [
        { row, col, text: `${String(row + 1)} ${String(n.data?.['callee_name'])} -> ${what}` },
      ];
    })
    .toSorted((a, b) => a.row - b.row || a.col - b.col)
    .map(({ text }) => text);
}

/** `<row> <callee> <- <the METHOD the call is in>` of every call of a.js, in order of place. */
async function callersOf(source: string): Promise<string[]> {
  const { nodes, edges } = await graphOf(source, 'a.js');
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present') return [];
      const [scope] = edges.filter((e) => e.type === 'IN_SCOPE' && e.source === n.id);
      const [, method] = scope?.target.split(':METHOD:') ?? [];
      const row = loc.value.range.startRow + 1;
      const text = `${String(row)} ${String(n.data?.['callee_name'])} <- ${method ?? 'the module'}`;
      return [{ row, text }];
    })
    .toSorted((a, b) => a.row - b.row)
    .map(({ text }) => text);
}

const REFUSED = '? receiver-unknown';

/** `runs`: the functions Node runs. */
type Row = readonly [what: string, body: string, runs: string];

/** Another object, with an m of its own. */
const thing = (): object => ({ m: () => {} });

const aliasProgram = (body: string): string =>
  [
    "class X { m() { hit('X#m().'); } }",
    "class Y { m() { hit('Y#m().'); } }",
    "function other() { hit('other().'); }",
    "function other2() { hit('other2().'); }",
    'function t(c, n, q, p) {',
    `  ${body}`,
    '  x.m();',
    '}',
    '',
  ].join('\n');

/** The functions x.m() runs, over every branch: c, 0 to 2 turns of a loop, and what q() and p give. */
function aliasRuns(body: string): string {
  const ran = new Set<string>();
  let finished = 0;
  for (const c of [true, false]) {
    for (const n of [0, 1, 2]) {
      for (const q of [thing, () => null]) {
        for (const p of [undefined, thing()]) {
          const scope = { hit: (what: string) => ran.add(what), args: [c, n, q, p] };
          try {
            runInNewContext(`${aliasProgram(body)}t(...args);`, scope);
            finished += 1;
          } catch (error) {
            // A write on null: the call after it never runs.
            if (!String(error).startsWith('TypeError: Cannot set properties')) throw error;
          }
        }
      }
    }
  }
  expect(finished).toBeGreaterThan(0);
  return [...ran].toSorted().join(' | ');
}

describe('x.m(), where a name that may be x is given another m', () => {
  const EITHER = 'X#m(). | other().';
  /** x is in the field g of an object that is in a field. */
  const DEEP =
    'class W { constructor() { this.g = new X(); } } class V { constructor() { this.f = new W(); } } const x = new V().f.g;';
  const ALIAS = 'const x = new X(); let y = x; if (c) y = q();';

  it.each<Row>([
    ['a name worked out', `${ALIAS} const k = 'm'; if (y) y[k] = other;`, EITHER],
    ['a condition gives it a value of a call', `${ALIAS} if (y) y.m = other;`, EITHER],
    [
      'a condition gives it another object',
      'const x = new X(); let y = x; if (c) y = new X(); y.m = other;',
      EITHER,
    ],
    [
      'a condition gives it x',
      'const x = new X(); let y = q(); if (c) y = x; if (y) y.m = other;',
      EITHER,
    ],
    ['c ? x : a call', 'const x = new X(); const y = c ? x : q(); if (y) y.m = other;', EITHER],
    ['a call || x', 'const x = new X(); const y = q() || x; y.m = other;', EITHER],
    ['a call ?? x', 'const x = new X(); const y = q() ?? x; y.m = other;', EITHER],
    ['c && x', 'const x = new X(); const y = c && x; if (y) y.m = other;', EITHER],
    ['y ||= x', 'const x = new X(); let y = q(); y ||= x; y.m = other;', EITHER],
    [
      'the value of y ||= x',
      'const x = new X(); let z = q(); const y = (z ||= x); y.m = other;',
      EITHER,
    ],
    [
      'the value of y ??= x',
      'const x = new X(); let z = q(); const y = (z ??= x); y.m = other;',
      EITHER,
    ],
    [
      'an object literal beside x',
      'const x = new X(); let y = x; if (c) y = {}; y.m = other;',
      EITHER,
    ],
    [
      'a function beside x',
      'const x = new X(); let y = x; if (c) y = other2; y.m = other;',
      EITHER,
    ],
    [
      'a parameter beside x',
      'const x = new X(); let y = x; if (c) y = p; if (y) y.m = other;',
      EITHER,
    ],
    ['a parameter given x', 'const x = new X(); if (c) p = x; if (p) p.m = other;', EITHER],
    ['a default', 'const x = new X(); const g = (y = x) => { y.m = other; }; g(p);', EITHER],
    [
      'a default in a pattern',
      'const x = new X(); const { y = x } = { y: p }; y.m = other;',
      EITHER,
    ],
    [
      'a default in an array pattern',
      'const x = new X(); const [y = x] = [p]; y.m = other;',
      EITHER,
    ],
    [
      'a default in an assigned pattern',
      'const x = new X(); let y; ({ y = x } = { y: p }); y.m = other;',
      EITHER,
    ],
    [
      'a caught error given x',
      'const x = new X(); try { q().z(); } catch (y) { if (c) y = x; y.m = other; }',
      EITHER,
    ],
    [
      "a function's name given x",
      'const x = new X(); function g() {} if (c) g = x; g.m = other;',
      EITHER,
    ],
    ['a name no scope declares', 'const x = new X(); z = c ? x : p; if (z) z.m = other;', EITHER],
    [
      'a loop gives it a value of a call',
      'const x = new X(); let y = x; for (; n > 0; n--) y = q() || y; y.m = other;',
      EITHER,
    ],
    [
      "a loop's header does",
      'const x = new X(); for (let y = x; n > 0; y = q() || y) { n--; y.m = other; }',
      EITHER,
    ],
    [
      'a loop walks a list, the last written',
      'const x = new X(); x.next = c ? new Y() : null; let y = x; while (y.next) y = y.next; y.m = other;',
      EITHER,
    ],
    [
      'a function inside gives it a value',
      'const x = new X(); let y = x; const g = () => { y = q(); }; if (c) g(); if (y) y.m = other;',
      EITHER,
    ],
    ['by way of a second name', `${ALIAS} const z = y; if (z) z.m = other;`, EITHER],
    ['Object.assign on it', `${ALIAS} if (y) Object.assign(y, { m: other });`, EITHER],
    [
      'two names, two functions',
      `${ALIAS} if (y) y.m = other; let z = x; if (n) z = q(); if (z) z.m = other2;`,
      `${EITHER} | other2().`,
    ],
    // The object with no name in between, and the other ways to write (review 3, 5, 9).
    ['no name at all', 'const x = new X(); (q() || x).m = other;', EITHER],
    ['y &&= x', 'const x = new X(); let y = q(); y &&= x; if (y) y.m = other;', EITHER],
    [
      'one of two objects the file makes',
      'const x = new X(); const w = new Y(); const y = c ? x : w; y.m = other;',
      EITHER,
    ],
  ])('%s: either', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
  });

  it('x is one of two objects: any of the three', async () => {
    const body = 'const x = n ? new X() : new Y(); let y = x; if (c) y = q(); if (y) y.m = other;';
    const all = 'X#m(). | Y#m(). | other().';
    expect(aliasRuns(body)).toBe(all);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${all}`);
  });

  it('a name its class lacks: the one function written', async () => {
    const source = [
      'class X {}',
      "function other() { hit('other().'); }",
      `function t(c, q) { ${ALIAS} y.k = other; if (!c) x.k(); }`,
      '',
    ].join('\n');
    const ran: string[] = [];
    runInNewContext(`${source}t(false);`, { hit: (what: string) => ran.push(what) });
    expect(ran).toEqual(['other().']);
    expect((await callsOf(source)).at(-1)).toBe('3 k -> other().');
  });

  // No order of writes is read, so a set may be wider than Node's: never narrower.
  it.each<readonly [...Row, answer: string]>([
    [
      'it is given x after',
      'const x = new X(); let y = q(); y = x; y.m = other;',
      'other().',
      EITHER,
    ],
    ['a comma', 'const x = new X(); const y = (c, x); y.m = other;', 'other().', EITHER],
    // x.m is always other2 at first, so X#m never runs; whether it stays so is not worked out.
    [
      'x is written on for certain first',
      `const x = new X(); x.m = other2; let y = x; if (c) y = q(); if (y) y.m = other;`,
      'other(). | other2().',
      'other(). | other2().',
    ],
    [
      'a value waited for: the call here comes first',
      'const x = new X(); (async () => { const y = await x; y.m = other; })();',
      'X#m().',
      EITHER,
    ],
  ])('%s: more than Node runs', async (_what, body, runs, answer) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${answer}`);
  });

  // The function a parameter or another object's holder is given is none the source ties to x (502).
  it.each<Row>([
    ['given to a function', `${ALIAS} const g = (z) => { z.m = other; }; if (y) g(y);`, EITHER],
    [
      'given to a function, x written too',
      `${ALIAS} x.m = other2; const g = (z) => { z.m = other; }; if (y) g(y);`,
      'other(). | other2().',
    ],
    [
      'returned',
      `${ALIAS} const g = () => { return y; }; const z = g(); if (z) z.m = other;`,
      EITHER,
    ],
    ['an element of an array', `${ALIAS} for (const z of [y]) if (z) z.m = other;`, EITHER],
    [
      'kept in two objects',
      `${ALIAS} const a = new Y(), b = new Y(); a.f = y; b.f = y; const g = (o) => { if (o.f) o.f.m = other; }; g(b);`,
      EITHER,
    ],
    [
      'a value no rule reads',
      'const x = new X(); const y = p ?? x; y.m = [other, other2][n % 2];',
      `${EITHER} | other2().`,
    ],
    [
      'Object.defineProperty',
      `${ALIAS} if (y) Object.defineProperty(y, 'm', { value: other });`,
      EITHER,
    ],
    ['Reflect.set', `${ALIAS} if (y) Reflect.set(y, 'm', other);`, EITHER],
    ['a pattern', `${ALIAS} if (y) ({ m: y.m } = { m: other });`, EITHER],
    [
      'given with no name in between',
      'const x = new X(); const g = (z) => { if (z) z.m = other; }; g(c ? x : q());',
      EITHER,
    ],
    [
      'returned with no name in between',
      'const x = new X(); const g = () => { return c ? x : q(); }; const z = g(); if (z) z.m = other;',
      EITHER,
    ],
    [
      'given away, and written through an element',
      'const x = new X(); const l = [x]; const y = l[0]; if (c) y.m = other;',
      EITHER,
    ],
    ['two fields down, a parameter given it', `${DEEP} if (c) q = x; q.m = other;`, EITHER],
    [
      'two fields down, or an object made here',
      `${DEEP} const w = new X(); const y = c ? x : w; y.m = other;`,
      EITHER,
    ],
  ])('%s: refuses', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${REFUSED}`);
  });

  it.each<Row>([
    ['nothing written', ALIAS, 'X#m().'],
    ['another name written', `${ALIAS} if (y) y.k = other;`, 'X#m().'],
    [
      'null written, which no call runs',
      'const x = new X(); let y = c ? null : q(); if (y) y.m = null;',
      'X#m().',
    ],
    ['y is always x', 'const x = new X(); const y = x; y.m = other;', 'other().'],
    ['y is x or null', 'const x = new X(); let y = null; y = x; y.m = other;', 'other().'],
    [
      'y is never x',
      'const x = new X(); let y = q(); if (c) y = new X(); if (y) y.m = other;',
      'X#m().',
    ],
    [
      'y is x, or a name the file gives no value: that write throws',
      'const x = new X(); let w; const y = c ? x : w; y.m = other;',
      'other().',
    ],
    ['given to a function that writes nothing', `${ALIAS} const g = (z) => z; g(y);`, 'X#m().'],
    [
      'given to a function that writes another name',
      `${ALIAS} const g = (z) => { z.k = other; }; if (y) g(y);`,
      'X#m().',
    ],
    [
      'another object, by the value of y &&= w',
      'const x = new X(); let y = x; const w = new Y(); const z = (y &&= w); z.m = other;',
      'X#m().',
    ],
    [
      'another name no scope declares',
      'const x = new X(); zz = x; ww = new Y(); ww.m = other;',
      'X#m().',
    ],
    [
      'an object in it, and two names given each other',
      'const x = new X(); let y = x; let z = y; if (c) y = z; y.f = {}; y.f.m = other;',
      'X#m().',
    ],
  ])('%s: one function', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
  });
});

describe('this.m(), where a name that may be `this` is given another m', () => {
  const EITHER = 'X#m(). | other().';
  it.each<Row>([
    [
      'a condition gives it another value',
      'let y = this; if (c) y = q(); if (y) y.m = other;',
      EITHER,
    ],
    ['c ? this : a call', 'const y = c ? this : q(); if (y) y.m = other;', EITHER],
    ['a parameter given this', 'if (c) q = this; q.m = other;', EITHER],
    ['a call || this', 'const y = (c ? null : q({})) || this; y.m = other;', EITHER],
    [
      'the value of z ||= this',
      'let z = c ? null : q(); const y = (z ||= this); y.m = other;',
      EITHER,
    ],
    ['a default', 'const g = (z = this) => { z.m = other; }; g(c ? undefined : q());', EITHER],
    [
      'a default in a pattern',
      'const { y = this } = { y: c ? undefined : q() }; y.m = other;',
      EITHER,
    ],
    [
      'by way of a second name',
      'let y = this; if (c) y = q(); const z = y; if (z) z.m = other;',
      EITHER,
    ],
    [
      'the value of z &&= this',
      'let z = c ? null : q({}); const y = (z &&= this); if (y) y.m = other;',
      EITHER,
    ],
    ['a comma', 'let y = null; if (c) y = (0, this); if (y) y.m = other;', EITHER],
    ['c && this', 'const y = c && this; if (y) y.m = other;', EITHER],
    [
      'written in a function inside',
      'let y = this; if (c) y = q(); (function () { if (y) y.m = other; })();',
      EITHER,
    ],
    ['null written, which no call runs', 'const y = c ? null : q(); if (y) y.m = null;', 'X#m().'],
  ])('%s: either', async (_what, body, runs) => {
    const program = (head: string): string =>
      [
        "class X { m() { hit('X#m().'); }",
        `  ${head} { ${body}`,
        '  }',
        '  run() { this.m(); }',
        '}',
        "function other() { hit('other().'); }",
        '',
      ].join('\n');
    // In a constructor no other code runs first, yet the write may be on another object.
    for (const [head, use] of [
      ['go(c, q)', 'const x = new X(); x.go(...args); x.run();'],
      ['constructor(c, q)', 'new X(...args).run();'],
    ] as const) {
      const ran = new Set<string>();
      for (const c of [true, false]) {
        const args = [c, thing];
        runInNewContext(program(head) + use, { args, hit: (what: string) => ran.add(what) });
      }
      expect([...ran].toSorted().join(' | ')).toBe(runs);
      const calls = await callsOf(program(head));
      expect(calls.find((line) => line.startsWith('4 m'))).toBe(`4 m -> ${runs}`);
    }
  });

  it.each<
    readonly [what: string, lines: readonly string[], use: string, answers: readonly string[]]
  >([
    [
      'null written through it, which no call runs',
      [
        "class X { m() { hit('X#m().'); }",
        '  constructor(c) { let y = this; if (c) y = {}; y.m = null; }',
        '  run() { this.m(); }',
        '}',
      ],
      'new X(true).run();',
      ['3 m -> X#m().'],
    ],
    [
      'a class inside has a `this` of its own',
      [
        'function F(c) { let y = this; if (c) y = {};',
        "  class Z { m() { hit('Z#m().'); } set() { y.m = other; } }",
        '  const z = new Z(); z.set();',
        '  z.m();',
        '}',
        "function other() { hit('other().'); }",
      ],
      'new F(false);',
      ['4 m -> F().Z#m().'],
    ],
    [
      'an object two fields keep',
      [
        "class X { m() { hit('X#m().'); } }",
        "function other() { hit('other().'); }",
        'class K { constructor(c, q) { const x = new X(); this.a = c ? x : q(); this.b = x; }',
        '  set() { this.a.m = other; }',
        '  run() { this.b.m(); }',
        '}',
      ],
      'const k = new K(true); k.run(); k.set(); k.run();',
      ['5 m -> ? receiver-unknown'],
    ],
    [
      'read in a computed name, before the constructor writes it',
      [
        "class X { m() { hit('X#m().'); }",
        '  constructor() { const self = this;',
        '    class C { [self.m()]() {} }',
        '    this.m = other; } }',
        "function other() { hit('other().'); }",
      ],
      'new X();',
      ['3 m -> X#m().'],
    ],
    ...[
      ['a parameter', 'function set(C, l) { const y = new C(l);'],
      ['the value of a call', 'function set(C, l) { const y = new (((D) => D)(C))(l);'],
    ].map(
      ([what, head]) =>
        [
          `a field written through what the constructor ${what ?? ''} gives`,
          [
            "class X { m() { hit('X#m().'); } }",
            "class Y { m() { hit('Y#m().'); } }",
            'class K { constructor() { this.f = new X(); }',
            '  run() { this.f.m(); } }',
            `${head ?? ''} y.f = new Y(); }`,
          ],
          'const k = new K(); k.run(); set(function (l) { return l[0]; }, [k]); k.run();',
          ['4 m -> ? receiver-unknown'],
        ] as const,
    ),
    [
      'a field or another object, in the constructor',
      [
        "class X { m() { hit('X#m().'); } }",
        "function other() { hit('other().'); }",
        'class K { constructor(c) { this.a = new X(); const w = new X();',
        '    (c ? this.a : w).m = other; }',
        '  run() { this.a.m(); }',
        '}',
      ],
      'new K(true).run(); new K(false).run();',
      ['5 m -> X#m(). | other().'],
    ],
  ])('%s', async (_what, lines, use, answers) => {
    const source = `${lines.join('\n')}\n`;
    const ran = new Set<string>();
    runInNewContext(source + use, { hit: (what: string) => ran.add(what) });
    // Node runs one of the functions each answer names, or the answer is a refusal.
    const named = answers.join(' ');
    for (const what of named.includes(REFUSED) ? [] : ran) expect(named).toContain(what);
    expect(ran.size).toBeGreaterThan(0);
    const calls = await callsOf(source);
    const rows = answers.map((answer) => answer.replace(/ -> .*/, ' ->'));
    expect(calls.filter((line) => rows.some((row) => line.startsWith(row)))).toEqual(answers);
  });
});

describe('a call in the computed name of a class member', () => {
  const PROGRAM = [
    "function name() { hit('name'); return 'a'; }", // 1
    "class Base { key() { hit('Base.key'); return 'b'; } }", // 2
    'class K extends Base {', // 3
    "  own() { hit('K.own'); return 'c'; }", // 4
    '  make() {', // 5
    '    const k = this;', // 6
    '    class In {', // 7
    '      [name()]() {}', // 8
    '      get [this.own()]() { return 1; }', // 9
    '      static [super.key()] = 1;', // 10
    '      [this.key()] = 2;', // 11
    '      static async *[k.own()]() {}', // 12
    "      own() { hit('In.own'); return 'd'; }", // 13
    '      deep() {', // 14
    '        return class { [name()]() {} };', // 15
    '      }', // 16
    '    }', // 17
    '    const i = new In();', // 18
    '    i.deep();', // 19
    '    return class Out { [(() => this.own())()]() {} };', // 20
    '  }', // 21
    '}', // 22
    'const made = () => class { static [name()] = 4; };', // 23
    'class Top { [name()]() {} }', // 24
    'const late = class { set [name()](v) {} };', // 25
    'function run() { new K().make(); made(); }', // 26
    '',
  ].join('\n');

  const NAMES = [
    '8 name -> name().',
    '9 own -> K#own().',
    '10 key -> Base#key().',
    '11 key -> Base#key().',
    '12 own -> K#own().',
    '15 name -> name().',
    '20 own -> K#own().',
    '23 name -> name().',
    '24 name -> name().',
    '25 name -> name().',
  ];

  it('Node runs each where the class stands', () => {
    const ran: string[] = [];
    runInNewContext(`${PROGRAM}run();`, { hit: (what: string) => ran.push(what) });
    // Rows 24 and 25 as the script loads; 8 to 12, 15 and 20 in make(); 23 in made().
    expect(ran.join(' ')).toBe('name name name K.own Base.key Base.key K.own name K.own name');
  });

  it.each(['a.js', 'a.ts'])('is a CALL with its edge, at any depth: %s', async (file) => {
    const calls = await callsOf(PROGRAM, file);
    expect(calls.filter((line) => /^\d+ (?:name|own|key) /.test(line))).toEqual(NAMES);
  });

  it("a class expression's own name hides the function in its computed names", async () => {
    // 15.7.14 step 3: the name is bound, not yet initialized, while they run.
    const source = 'function name() {}\nconst c = () => class name { [name()]() {} };\n';
    expect(() => {
      runInNewContext(`${source}c();`);
    }).toThrow(/before initialization/);
    expect(await callsOf(source)).toEqual(['2 name -> ? no-definition']);
  });

  it('is a call of the function around the class', async () => {
    const callers = await callersOf(PROGRAM);
    expect(callers.filter((line) => /^(?:8|9|1[0-5]|2[0-5]) (?:name|own|key) /.test(line))).toEqual(
      [
        ...['8 name', '9 own', '10 key', '11 key', '12 own'].map((at) => `${at} <- K.make`),
        '15 name <- K.make.In.deep',
        '20 own <- K.make',
        '23 name <- made',
        '24 name <- the module',
        '25 name <- the module',
      ],
    );
  });

  it.each<readonly [what: string, source: string, runs: string, answer: string]>([
    [
      'a function of the function around the class',
      "function f() { function name() { hit('f().name().'); } class C { [name()]() {} } }",
      'f().name().',
      'f().name().',
    ],
    [
      'a parameter of it',
      'function f(name) { class C { [name()]() {} } }',
      'given',
      '? no-definition',
    ],
    [
      'a class in a block',
      'function f() { if (true) { class C { [name()]() {} } } }',
      'name().',
      'name().',
    ],
  ])('reads the scope the class stands in: %s', async (_what, body, runs, answer) => {
    const source = `function name() { hit('name().'); }\n${body}\n`;
    const ran: string[] = [];
    const given = (): void => void ran.push('given');
    runInNewContext(`${source}f(given);`, { given, hit: (what: string) => ran.push(what) });
    expect(ran).toEqual([runs]);
    const calls = await callsOf(source);
    expect(calls.filter((line) => line.startsWith('2 name'))).toEqual([`2 name -> ${answer}`]);
  });

  it.each([
    ['a class in a block of the module', 'if (true) { class C { [name()]() {} } }'],
    ['a class expression that is stored', 'const o = {}; o.C = class { [name()]() {} };'],
    ['a class expression that is an argument', 'String(class { static [name()]() {} });'],
    ['a class expression with a name of its own', 'const C = class K { [name()]() {} };'],
  ])('at the top level: %s', async (_what, body) => {
    const source = `function name() { hit('name().'); }\n${body}\n`;
    const ran: string[] = [];
    runInNewContext(source, { hit: (what: string) => ran.push(what) });
    expect(ran).toEqual(['name().']);
    expect((await callsOf(source)).filter((line) => line.startsWith('2 name'))).toEqual([
      '2 name -> name().',
    ]);
  });

  // TypeScript erases an abstract member and a `declare` field; it keeps a field with no value.
  it.each([
    ['abstract class C { abstract [name()](): void; }', []],
    ['abstract class C { abstract [name()]: string; }', []],
    ['class C { declare [name()]: string; }', []],
    ['class C { [name()]?: string; }', ['3 name -> name().']],
  ])('in TypeScript: %s', async (cls, want) => {
    const source = `function name(): 'a' { return 'a'; }\nfunction f() {\n  ${cls}\n}\n`;
    expect(await callsOf(source, 'a.ts')).toEqual(want);
  });

  it('a signature makes no member, so its name runs no call', async () => {
    const source = [
      "function name(): 'a' { return 'a'; }", // 1
      'function f() {', // 2
      '  class C {', // 3
      '    [name()](x: string): void;', // 4
      '    [name()](x: unknown): void {}', // 5
      '  }', // 6
      '  return C;', // 7
      '}', // 8
      '',
    ].join('\n');
    expect(await callsOf(source, 'a.ts')).toEqual(['5 name -> name().']);
  });

  it("hides a name with the class expression's own at the top level too", async () => {
    const source = "function name() { return 'a'; }\nconst C = class name { [name()]() {} };\n";
    expect(() => runInNewContext(source, {})).toThrow("Cannot access 'name' before initialization");
    // The name is the class's, in its dead zone (15.7.14 step 3): the class C, as `class C { [C()]() {} }` gives
    // (loop 13 decision 617), never the function.
    expect((await callsOf(source)).at(-1)).toBe('2 name -> C#');
  });

  it('hides an import with a parameter around a class expression that has a name', async () => {
    const source = [
      "import { made as name } from './a.js';",
      'export function made() {}',
      'function f(name) { return class K { [name()]() {} }; }',
      'function g() { return class K { [name()]() {} }; }',
      '',
    ].join('\n');
    expect(await callsOf(source)).toEqual(['3 name -> ? no-definition', '4 name -> made().']);
  });

  it('reads a declared type in TypeScript, of a parameter and of a field of the outer `this`', async () => {
    const source = [
      "class X { key(): 'a' { return 'a'; } own(): 'b' { return 'b'; } }",
      'class K { constructor(readonly x: X) {} make(x: X) {',
      '  class C { [x.key()]() {}',
      '    [this.x.own()]() {} } } }',
      '',
    ].join('\n');
    expect(await callsOf(source, 'a.ts')).toEqual(['3 key -> X#key().', '4 own -> X#own().']);
  });

  it.each([
    [
      'of an object',
      ["const o = { m() { hit('o.m().'); }, set() {", '}, run() {', '} };'],
      'o.set(); o.run();',
      'o.m(). | other().',
    ],
    [
      'the file does not tell',
      ["const o = { m() { hit('o.m().'); } }; function set() {", '} o.run = function () {', '};'],
      'set.call(o); o.run();',
      REFUSED,
    ],
  ])('a write on the `this` %s', async (_what, [open, next, close], use, answer) => {
    const write = "  class C { [(this.m = other, 'k')]() {} }";
    const lines = [
      "function other() { hit('other().'); }",
      open,
      write,
      next,
      '  this.m();',
      close,
      '',
    ];
    const source = lines.join('\n');
    const ran: string[] = [];
    runInNewContext(source + use, { hit: (what: string) => ran.push(what) });
    expect(ran).toEqual(['other().']);
    expect((await callsOf(source)).find((line) => line.startsWith('5 m'))).toBe(`5 m -> ${answer}`);
  });

  it('a write in one is a write on the `this` outside the class', async () => {
    const source = [
      "class K { go() { hit('K#go().'); }", // 1
      '  set() { class In { [(this.go = other, 1)]() {} } }', // 2
      '  run() { this.go(); }', // 3
      '}', // 4
      "function other() { hit('other().'); }", // 5
      '',
    ].join('\n');
    const ran: string[] = [];
    const use = 'const k = new K(); k.run(); k.set(); k.run();';
    runInNewContext(source + use, { hit: (what: string) => ran.push(what) });
    expect(ran).toEqual(['K#go().', 'other().']);
    const calls = await callsOf(source);
    expect(calls.find((line) => line.startsWith('3 go'))).toBe('3 go -> K#go(). | other().');
  });
});

const thisProgram = (before: string, after: string, use: string): string =>
  [
    "class X { a() { hit('X#a().'); } }",
    'const x = new X();',
    "function other() { hit('other().'); }",
    before,
    '    this.go();',
    after,
    `function t() { ${use} }`,
    '',
  ].join('\n');

function thisRuns(source: string): string {
  const ran = new Set<string>();
  runInNewContext(`${source}t();`, { module: {}, hit: (what: string) => ran.add(what) });
  return [...ran].toSorted().join(' | ');
}

const answerOf = async (source: string): Promise<string | undefined> =>
  (await callsOf(source)).find((line) => line.startsWith('5 go'));

describe('this.go(), in a function of an object that holds one read from another', () => {
  const RUN = 'const o = { go: x.a, run() {';

  type ThisRow = readonly [what: string, before: string, after: string, use: string, runs: string];

  it.each<ThisRow>([
    ['go is that one', RUN, '} };', 'o.run();', 'X#a().'],
    ['go stored after', 'const o = { run() {', '} }; o.go = x.a;', 'o.run();', 'X#a().'],
    [
      'go is its own, beside that one',
      "const o = { t: x.a, go() { hit('o.go().'); }, run() {",
      '} };',
      'o.run();',
      'o.go().',
    ],
    [
      'in an arrow',
      'const o = { go: x.a, run() { const f = () => {',
      '}; f(); } };',
      'o.run();',
      'X#a().',
    ],
    [
      'an object in an object',
      'const w = { o: { go: x.a, run() {',
      '} } };',
      'w.o.run();',
      'X#a().',
    ],
    [
      'one that holds a declared function of another too',
      'function sh() {} const o = { sh, go: x.a, run() {',
      '} }; const w = {}; w.sh = sh;',
      'o.run();',
      'X#a().',
    ],
    [
      'run is in an object with no go too',
      RUN,
      '} }; const w = { run: o.run };',
      'o.run();',
      'X#a().',
    ],
    [
      'go is that one, or another stored later',
      RUN,
      '} }; function set() { o.go = other; }',
      'o.run(); set(); o.run();',
      'X#a(). | other().',
    ],
    [
      'another function of it is called by name',
      RUN,
      '}, end() {} };',
      'o.run(); o.end();',
      'X#a().',
    ],
    ['run is called with o itself', RUN, '} };', 'o.run.call(o); o.run.bind(o)();', 'X#a().'],
    [
      'run is only looked at',
      RUN,
      '} }; if (o.run) o.run(); o.run && o.run(); typeof o.run; o.run === other;',
      'o.run();',
      'X#a().',
    ],
    [
      'o has a second name, and so has its `this`',
      RUN,
      '}, end() { const self = this; self.run(); } }; const p = o;',
      'p.end();',
      'X#a().',
    ],
    [
      'what it holds is used',
      RUN,
      '}, list: [], add() { this.list.push(1); } };',
      'o.run(); o.add();',
      'X#a().',
    ],
    [
      'what it holds is called',
      RUN,
      '}, sub: new X(), add() { this.sub.a(); } };',
      'o.run(); o.add();',
      'X#a().',
    ],
    [
      'a list it holds is read',
      RUN,
      '}, list: [], add() { return this.list; } };',
      'o.run(); o.add();',
      'X#a().',
    ],
    [
      'a function it has from another is taken off it',
      'const p = { b() {} }; const o = { go: x.a, b: p.b, run() {',
      '} }; const f = o.b;',
      'o.run(); f();',
      'X#a().',
    ],
    ['it is exported', RUN, '} }; module.exports = o;', 'o.run();', 'X#a().'],
    ['it is exported in a list', RUN, '} }; module.exports = { o };', 'o.run();', 'X#a().'],
    [
      'its own, copied with run to an object that holds a declared function of another',
      "const o = { go() { hit('o.go().'); }, run() {",
      '} }; function f() {} const p = {}; p.f = f; const w = { ...o, f };',
      'o.run(); w.run();',
      'o.go().',
    ],
    [
      'run is a declared function a statement stores',
      'function run() {',
      '} const o = { go: x.a }; o.run = run;',
      'o.run();',
      'X#a().',
    ],
  ])('%s: what o.go() runs', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${runs}`);
  });

  it('in TypeScript too', async () => {
    const source = [
      'const p = { a() {} };',
      'const o = { go: p.a, run() { this.go(); } };',
      'o.go(); export type O = typeof o; export { o }; export default o;',
      'export const w = {} as typeof o;',
      '',
    ].join('\n');
    expect(await callsOf(source, 'a.ts')).toEqual(['2 go -> p.a().', '3 go -> p.a().']);
  });

  // The call runs with the `this` of either object, and the file tells what each has under go.
  it.each<ThisRow>([
    [
      'another object holds run, with a go of its own',
      RUN,
      '} }; const w = { go: other, run: o.run };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is written there',
      RUN,
      '} }; const w = { go: other }; w.run = o.run;',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'a declared run, held by both',
      'const o = { go: x.a, run }; const w = { go: other }; w.run = run; function run() {',
      '}',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'o is copied over a go',
      RUN,
      '} }; const w = Object.assign({}, o, { go: other });',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'o is spread before a go',
      RUN,
      '} }; const w = { ...o, go: other };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is called with another `this`',
      RUN,
      '} }; const w = { go: other };',
      'o.run(); o.run.call(w);',
      'X#a(). | other().',
    ],
    [
      'run is bound to another `this`',
      RUN,
      '} }; const w = { go: other };',
      'o.run(); o.run.bind(w)();',
      'X#a(). | other().',
    ],
    [
      'run is given to Reflect.apply',
      RUN,
      '} }; const w = { go: other };',
      'o.run(); Reflect.apply(o.run, w, []);',
      'X#a(). | other().',
    ],
    [
      'run is read by a pattern',
      RUN,
      '} }; const { run } = o; const w = { go: other, run };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is read by a name worked out',
      RUN,
      "} }; const k = 'run'; const w = { go: other, run: o[k] };",
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is one of two values',
      RUN,
      '} }; const w = { go: other, run: o.run || other };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is in an object with no name',
      RUN,
      '} };',
      'o.run(); ({ go: other, run: o.run }).run();',
      'X#a(). | other().',
    ],
    [
      'run is a property of a function',
      RUN,
      '} }; function F() {} F.go = other; F.run = o.run;',
      'o.run(); F.run();',
      'X#a(). | other().',
    ],
    [
      'o is a prototype, by __proto__',
      RUN,
      '} }; const w = { __proto__: o, go: other };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'o is a prototype, by Object.setPrototypeOf',
      RUN,
      '} }; const w = { go: other }; Object.setPrototypeOf(w, o);',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'o has a second name, that run is read from',
      RUN,
      '} }; const p = o; const w = { go: other, run: p.run };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'a function of o hands out its own run',
      RUN,
      '}, give() { return this.run; } }; const w = { go: other, run: o.give() };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'o is given to a function o holds',
      RUN,
      '}, end(v) { ({ go: other, run: v.run }).run(); } };',
      'o.run(); o.end(o);',
      'X#a(). | other().',
    ],
    [
      'run is stored by an assignment whose value is used too',
      RUN,
      '} }; const w = {}; const v = { go: other }; v.f = w.run = o.run;',
      'o.run(); v.f();',
      'X#a(). | other().',
    ],
    [
      'run is the right side of &&',
      RUN,
      '} }; const w = { go: other, run: true && o.run };',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'the object around it is given away',
      'const w = { o: { go: x.a, run() {',
      '} } }; const h = (v) => { ({ go: other, run: v.o.run }).run(); };',
      'w.o.run(); h(w);',
      'X#a(). | other().',
    ],
    [
      'run of an object in an object is called with another `this`',
      'const w = { o: { go: x.a, run() {',
      '} } }; const v = { go: other };',
      'w.o.run(); w.o.run.call(v);',
      'X#a(). | other().',
    ],
    [
      'it is given away where it is stored',
      'const h = (v) => { ({ go: other, run: v.run }).run(); }; const p = {}; h(p.o = { go: x.a, run() {',
      '} });',
      'p.o.run();',
      'X#a(). | other().',
    ],
    [
      'an object that has its run is given away',
      RUN,
      '} }; const w = { run: o.run }; const h = (v) => { ({ go: other, run: v.run }).run(); };',
      'o.run(); h(w);',
      'X#a(). | other().',
    ],
    [
      'a declared run a statement stores is called with another `this`',
      'function run() {',
      '} const o = { go: x.a }; o.run = run; const w = { go: other };',
      'o.run(); run.call(w);',
      'X#a(). | other().',
    ],
  ])('%s: either', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${runs}`);
  });

  // Each refuses, as on master: an object the file does not tell is given run (a parameter), what w or W
  // inherits under go is `x.a`, a method read off an instance, or run is a declared function, not one of o's.
  it.each<ThisRow>([
    [
      'run is stored on a parameter',
      RUN,
      '} }; const h = (w) => { w.run = o.run; w.run(); };',
      'o.run(); h({ go: other });',
      'X#a(). | other().',
    ],
    [
      'o is a prototype, by Object.create',
      RUN,
      '} }; const w = Object.create(o); w.go = other;',
      'o.run(); w.run();',
      'X#a(). | other().',
    ],
    [
      'run is given to a call of another function of o',
      RUN,
      '}, end(w, f) { f.call(w); } }; const w = { go: other };',
      'o.run(); o.end(w, o.run);',
      'X#a(). | other().',
    ],
    [
      'a declared run is called with another `this`',
      'function run() {',
      '} const o = { go: x.a, run }; const w = { go: other };',
      'o.run(); run.call(w);',
      'X#a(). | other().',
    ],
    [
      'run is stored on an object, and on a parameter by the same assignment',
      RUN,
      '} }; const w = {}; const h = (v) => { v.f = w.run = o.run; v.f(); };',
      'o.run(); h({ go: other });',
      'X#a(). | other().',
    ],
  ])('%s: refuses', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${REFUSED}`);
  });

  // 15.7.14: no code gives a class another prototype, so W's is told (loop 13, decision 583). W#go runs other.
  it('run is on the prototype of a class: the go of either', async () => {
    const source = thisProgram(
      RUN,
      '} }; class W { go() { other(); } } W.prototype.run = o.run;',
      'o.run(); new W().run();',
    );
    expect(thisRuns(source)).toBe('X#a(). | other().');
    expect(await answerOf(source)).toBe('5 go -> W#go(). | X#a().');
  });
});

describe('x.m(), where another m is written through what keeps x', () => {
  const EITHER = 'X#m(). | other().';
  const KEPT = 'const x = new X(); const y = new Y(); y.f = x;';

  // 13.15.2: `y.f.m = other` evaluates y.f to the object itself, so its m is x's (6.1.7).
  it.each<Row>([
    ['a name worked out', `${KEPT} const k = 'm'; if (c) y.f[k] = other;`, EITHER],
    ['a field of an object of a class', `${KEPT} if (c) y.f.m = other;`, EITHER],
    [
      'a field given to a literal',
      'const x = new X(); const y = {}; y.f = x; if (c) y.f.m = other;',
      EITHER,
    ],
    [
      'an entry of a literal',
      'const x = new X(); const y = { f: x }; if (c) y.f.m = other;',
      EITHER,
    ],
    [
      'an entry of a literal, by its name alone',
      'const f = new X(); const x = f; const y = { f }; if (c) y.f.m = other;',
      EITHER,
    ],
    [
      'a field of a parameter',
      'const x = new X(); if (p) { p.f = x; if (c) p.f.m = other; }',
      EITHER,
    ],
    [
      'a field of what a call gives',
      'const x = new X(); const y = q(); if (y) { y.f = x; if (c) y.f.m = other; }',
      EITHER,
    ],
    [
      'a field of a function',
      'const x = new X(); const y = () => {}; y.f = x; if (c) y.f.m = other;',
      EITHER,
    ],
    [
      'a static field',
      'const x = new X(); class K { static f = x; } if (c) K.f.m = other;',
      EITHER,
    ],
    ['a field of its own', 'const x = new X(); x.f = x; if (c) x.f.m = other;', EITHER],
    [
      'a field that holds x or another object',
      'const x = new X(); const y = new Y(); y.f = c ? x : new X(); y.f.m = other;',
      EITHER,
    ],
    [
      'a field that holds x or what the source does not tell',
      'const x = new X(); const y = new Y(); y.f = c ? x : q(); if (y.f) y.f.m = other;',
      EITHER,
    ],
    ['a field given another object later', `${KEPT} if (c) y.f = new Y(); y.f.m = other;`, EITHER],
    ['a name of the field', `${KEPT} const z = y.f; if (c) z.m = other;`, EITHER],
    ['a name of the object that has it', `${KEPT} const z = y; if (c) z.f.m = other;`, EITHER],
    [
      'a field of a field',
      'const x = new X(); const y = { f: { g: x } }; if (c) y.f.g.m = other;',
      EITHER,
    ],
    ['a name taken out by a pattern', `${KEPT} const { f } = y; if (c) f.m = other;`, EITHER],
    ['a new name in a pattern', `${KEPT} const { f: z } = y; if (c) z.m = other;`, EITHER],
    [
      'a pattern in a pattern',
      'const x = new X(); const y = { f: { g: x } }; const { f: { g: z } } = y; if (c) z.m = other;',
      EITHER,
    ],
    ['a pattern that is assigned', `${KEPT} let z; ({ f: z } = y); if (c) z.m = other;`, EITHER],
    [
      'a field stored under a name worked out',
      "const x = new X(); const y = {}; const k = 'f'; y[k] = x; if (c) y.f.m = other;",
      EITHER,
    ],
    ['a field read by a name worked out', `${KEPT} const k = 'f'; if (c) y[k].m = other;`, EITHER],
    [
      'an element of an array',
      'const x = new X(); const y = []; y[0] = x; if (c) y[0].m = other;',
      EITHER,
    ],
    [
      'an entry after a spread the source does not tell',
      'const x = new X(); const y = { ...q(), f: x }; if (c) y.f.m = other;',
      EITHER,
    ],
    ['Object.assign on the field', `${KEPT} if (c) Object.assign(y.f, { m: other });`, EITHER],
    [
      'a copy by spread',
      'const x = new X(); const y = { f: x }; const z = { ...y }; if (c) z.f.m = other;',
      EITHER,
    ],
    [
      'a copy by Object.assign',
      'const x = new X(); const y = { f: x }; const z = Object.assign({}, y); if (c) z.f.m = other;',
      EITHER,
    ],
    [
      'a function inside writes it',
      `${KEPT} const w = () => { y.f.m = other; }; if (c) w();`,
      EITHER,
    ],
    [
      'a field of what an arrow gives back',
      'const x = new X(); const g = () => ({ f: x }); if (c) g().f.m = other;',
      EITHER,
    ],
    [
      'a function given the object that has it',
      `${KEPT} const w = (o) => { o.f.m = other; }; if (c) w(y);`,
      EITHER,
    ],
    [
      'two names of the object, two functions',
      `${KEPT} if (c) y.f.m = other; const z = y; if (n) z.f.m = other2;`,
      `${EITHER} | other2().`,
    ],
    [
      'a function whose parameter is a pattern, given the object that has it',
      `${KEPT} const w = ({ f }) => { f.m = other; }; if (c) w(y);`,
      EITHER,
    ],
    [
      'an entry of a literal that an undeclared name holds',
      'const x = new X(); zz = { f: x }; if (c) zz.f.m = other;',
      EITHER,
    ],
    [
      'a field Object.assign stores',
      'const x = new X(); const y = new Y(); Object.assign(y, { f: x }); if (c) y.f.m = other;',
      EITHER,
    ],
    ['a field, by &&=', `${KEPT} if (c) y.f.m &&= other;`, EITHER],
  ])('%s: either', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
  });

  // 13P read a comma, so y is x, and these three spellings answered X#m alone.
  it.each([
    ['a comma', 'const y = (0, x);'],
    ['an assigned comma', 'let y; y = (0, x);'],
    ['a plain name', 'const y = x;'],
  ])('y.m(), where x keeps y in a field: %s', async (_what, name) => {
    const body = `const x = new X(); ${name} x.f = y; if (c) x.f.m = other; y.m();`;
    expect(aliasRuns(body)).toBe(EITHER);
    const calls = await callsOf(aliasProgram(body));
    expect(calls.filter((line) => / m /.test(line))).toEqual([
      `6 m -> ${EITHER}`,
      `7 m -> ${EITHER}`,
    ]);
  });

  it.each<Row>([
    [
      'by Object.defineProperty',
      `${KEPT} if (c) Object.defineProperty(y.f, 'm', { value: other });`,
      EITHER,
    ],
    [
      'a value no rule reads',
      `${KEPT} if (c) y.f.m = [other, other2][n % 2];`,
      `${EITHER} | other2().`,
    ],
    // 15.3.4: an arrow whose body is an expression gives back its value.
    [
      'through what an arrow gives back',
      'const x = new X(); const g = () => x; if (c) g().m = other;',
      EITHER,
    ],
    [
      'through what an arrow gives back in parentheses',
      'const x = new X(); const g = () => (x); if (c) g().m = other;',
      EITHER,
    ],
    [
      'through one of two values an arrow gives back',
      'const x = new X(); const g = () => (c ? x : q()); const z = g(); if (z) z.m = other;',
      EITHER,
    ],
    [
      'a field given to a function',
      `${KEPT} const w = (o) => { o.m = other; }; if (c) w(y.f);`,
      EITHER,
    ],
    ['a field an arrow gives back', `${KEPT} const g = () => y.f; if (c) g().m = other;`, EITHER],
    [
      'each element of an array',
      'const x = new X(); const y = []; y[0] = x; for (const z of y) if (c) z.m = other;',
      EITHER,
    ],
    [
      'each value of a literal',
      'const x = new X(); const y = { f: x }; for (const z of Object.values(y)) if (c) z.m = other;',
      EITHER,
    ],
    [
      'an accessor that gives x back',
      'const x = new X(); const y = { get f() { return x; } }; if (c) y.f.m = other;',
      EITHER,
    ],
  ])('%s: refuses', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${REFUSED}`);
  });

  it.each<Row>([
    ['another field written through', `${KEPT} y.g = new X(); if (c) y.g.m = other;`, 'X#m().'],
    ['another name written', `${KEPT} if (c) y.f.k = other;`, 'X#m().'],
    [
      'null written, which no call runs',
      `const x = new X(); const y = { f: c ? null : new Y() }; if (y.f) y.f.m = null; y.g = x;`,
      'X#m().',
    ],
    [
      'the same field of another object',
      `${KEPT} const z = new Y(); z.f = new X(); if (c) z.f.m = other;`,
      'X#m().',
    ],
    ['the field itself written', `${KEPT} if (c) y.m = other;`, 'X#m().'],
    [
      'another field, by a pattern',
      `${KEPT} y.g = new Y(); const { g } = y; g.m = other;`,
      'X#m().',
    ],
    [
      'a literal beside x, in a copy of what keeps x under a name worked out',
      "const x = new X(); const k = 'f'; if (p) { p[k] = x; const y = { ...p, g: {} }; if (c) y.g.m = other; }",
      'X#m().',
    ],
    ['kept by an object that is given to a function', `${KEPT} q(y);`, 'X#m().'],
    [
      'through an arrow that gives back another object',
      'const x = new X(); const w = new Y(); const g = () => w; g().m = other;',
      'X#m().',
    ],
    [
      'through an arrow that gives back a field of x',
      'const x = new X(); x.k = new Y(); const g = () => x.k; if (c) g().m = other;',
      'X#m().',
    ],
    [
      'an arrow that gives back what x.m() gives',
      'const x = new X(); const g = () => x.m(); if (c) g(); if (p) p.m = other;',
      'X#m().',
    ],
  ])('%s: one function', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
  });

  // `x = x.f` stores what the field holds of any object x held. No order is read, so x may be each of them.
  it.each<readonly [...Row, answer: string]>([
    ['x = x.f', 'let x = new X(); x.f = new Y(); x = x.f;', 'Y#m().', 'X#m(). | Y#m().'],
    [
      'in a condition',
      'let x = new X(); x.f = new Y(); if (c) x = x.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'in a loop',
      'let x = new X(); x.f = new Y(); for (; n > 0 && x.f; n--) x = x.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'twice',
      'let x = new Y(); const w = new Y(); x.f = w; w.f = new X(); x = x.f; if (c) x = x.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'a list whose class keeps the next one',
      "class N { constructor(f) { this.f = f; } m() { hit('t().N#m().'); } } let x = new N(new Y()); x = x.f;",
      'Y#m().',
      'Y#m(). | t().N#m().',
    ],
    [
      'the field given what the source does not tell',
      'let x = new X(); x.f = c ? new Y() : q(); if (x.f) x = x.f;',
      'X#m(). | Y#m().',
      REFUSED,
    ],
    [
      'the field is an accessor',
      'class N { get f() { return new Y(); } m() {} } let x = new N(); x = x.f;',
      'Y#m().',
      REFUSED,
    ],
    [
      'by way of a second name',
      'let x = new X(); x.f = new Y(); let y = x; if (c) x = y.f; y = x;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'through another name',
      'let x = new X(); const y = x; y.f = new Y(); if (c) x = y.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'through another name of another name',
      'let x = new X(); const y = x; const z = y; z.f = new Y(); if (c) x = z.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'through another name, a field that nothing stores',
      'let x = new X(); const y = x; if (n < 0) x = y.f;',
      'X#m().',
      'X#m().',
    ],
    [
      'through another name, the field given what the source does not tell',
      'let x = new X(); const y = x; y.f = c ? new Y() : q(); if (y.f) x = y.f;',
      'X#m(). | Y#m().',
      REFUSED,
    ],
    [
      'a field of another object, beside a value',
      'let x = new X(); const y = new X(); y.f = new Y(); if (c) x = y.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'fields of two objects',
      'const y = new X(); y.f = new Y(); const z = new Y(); z.f = new X(); const x = c ? y.f : z.f;',
      'X#m(). | Y#m().',
      'X#m(). | Y#m().',
    ],
    [
      'a field of another object, given what the source does not tell',
      'let x = new X(); const y = new X(); y.f = q(); if (y.f) x = y.f;',
      'X#m().',
      REFUSED,
    ],
  ])('x takes the value of its own field: %s', async (_what, body, runs, answer) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${answer}`);
  });
});

/** What the call `name` of the row that ends `// here` runs in Node, with `use` after `lines`, and its answer. */
async function hereOf(
  lines: readonly string[],
  use: string,
  name = 'm',
): Promise<{ readonly runs: string; readonly answer: string | undefined }> {
  const source = `${lines.join('\n')}\n`;
  const row = lines.findIndex((line) => line.endsWith('// here')) + 1;
  const ran = new Set<string>();
  const module = { exports: {} };
  const hit = (what: string): unknown => ran.add(what);
  /** What no file tells: a function, with an m of its own. */
  const outside = Object.assign(() => hit('outside().'), { m: () => hit('outside.m().') });
  runInNewContext(source + use, { hit, q: () => null, module, outside });
  const call = (await callsOf(source)).find((line) => line.startsWith(`${String(row)} ${name} `));
  return { runs: [...ran].toSorted().join(' | '), answer: call?.split(' -> ')[1] };
}

type Here = readonly [
  what: string,
  lines: readonly string[],
  use: string,
  runs: string,
  answer: string,
];

const CLASSES = [
  "class X { m() { hit('X#m().'); } }",
  "class Y { m() { hit('Y#m().'); } }",
  "function other() { hit('other().'); }",
  "function other2() { hit('other2().'); }",
];

describe('x.m(), where a class keeps x and writes another m on it', () => {
  const EITHER = 'X#m(). | other().';

  it.each<Here>([
    [
      'what a constructor is given',
      [
        ...CLASSES,
        'class K { constructor(v) { this.f = v; } set() { this.f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'what a constructor writes on what it is given',
      [
        ...CLASSES,
        'class K { constructor(v, c) { if (c) v.m = other; } }',
        'function t(c) { const x = new X(); new K(x, c);',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a method that keeps it',
      [
        ...CLASSES,
        'const x = new X();',
        'class K { keep() { this.f = x; } set() { this.f.m = other; } }',
        'function t(c) { const k = new K(); k.keep(); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a private field',
      [
        ...CLASSES,
        'class K { #f; constructor(v) { this.#f = v; } set() { this.#f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a private field of another object of the class',
      [
        ...CLASSES,
        'class K { #f; constructor(v) { this.#f = v; } set(k) { k.#f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) new K(null).set(k);',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a method of the class it extends',
      [
        ...CLASSES,
        'class B { set() { this.f.m = other; } }',
        'class K extends B { constructor(v) { super(); this.f = v; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'what super is given',
      [
        ...CLASSES,
        'class B { constructor(v) { this.f = v; } set() { this.f.m = other; } }',
        'class K extends B { constructor(a) { super(a); } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a constructor of a class other code has',
      [
        ...CLASSES,
        'class K { constructor(v) { this.f = v; } set() { this.f.m = other; } }',
        'q(K);',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a class with no constructor of its own',
      [
        ...CLASSES,
        'class B { constructor(v) { this.f = v; } set() { this.f.m = other; } }',
        'class K extends B {}',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a method of a literal',
      [
        ...CLASSES,
        'function t(c) { const x = new X(); const k = { f: x, set() { this.f.m = other; } }; if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a static method',
      [
        ...CLASSES,
        'const x = new X();',
        'class K { static f = x; static set() { this.f.m = other; } }',
        'function t(c) { if (c) K.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a class that keeps x and writes on another field',
      [
        ...CLASSES,
        'class K { constructor(v) { this.f = v; this.g = new Y(); } set() { this.g.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      'X#m().',
      'X#m().',
    ],
    [
      'a private field of the same name, of another class',
      [
        ...CLASSES,
        'class B { #f = new X(); run() {',
        '  this.#f.m(); // here',
        '} }',
        'class K extends B { #f = new Y(); set() { this.#f.m = other; } }',
        'function t() { const k = new K(); k.run(); k.set(); k.run(); }',
      ],
      't();',
      'X#m().',
      'X#m().',
    ],
    [
      'a constructor that keeps it, written from outside',
      [
        ...CLASSES,
        'class K { constructor(v) { this.f = v; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.f.m = other;',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a field written from outside, and a method that writes on it',
      [
        ...CLASSES,
        'class K { set() { this.f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(); k.f = x; if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a property written later, and a method of the literal',
      [
        ...CLASSES,
        'function t(c) { const x = new X(); const k = { set() { this.f.m = other; } }; k.f = x; if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'kept by the class it extends, written by a method of its own',
      [
        ...CLASSES,
        'class B { constructor(v) { this.f = v; } }',
        'class K extends B { set() { this.f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      EITHER,
    ],
    [
      'a method that gives the field to a function',
      [
        ...CLASSES,
        'function wr(o) { o.m = other; }',
        'class K { constructor(v) { this.f = v; } set() { wr(this.f); } }',
        'function t(c) { const x = new X(); const k = new K(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      REFUSED,
    ],
    [
      'a method that is given it',
      [
        ...CLASSES,
        'class K { keep(v) { this.f = v; } set() { this.f.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(); k.keep(x); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      EITHER,
      REFUSED,
    ],
    [
      'the same field of another class',
      [
        ...CLASSES,
        'class K { constructor(v) { this.f = v; } }',
        'class J { constructor(v) { this.f = v; } set() { this.f.m = other; } }',
        'function t(c) { const x = new X(); new K(x); const j = new J(new X()); if (c) j.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      'X#m().',
      'X#m().',
    ],
    [
      'another argument of the constructor',
      [
        ...CLASSES,
        'class K { constructor(a, b) { this.f = a; this.g = b; } set() { this.g.m = other; } }',
        'function t(c) { const x = new X(); const k = new K(x, new Y()); if (c) k.set();',
        '  x.m(); // here',
        '}',
      ],
      't(false); t(true);',
      'X#m().',
      'X#m().',
    ],
    // 5b: `const z = y.f; z.m = other` is `y.f.m = other`, so this.f is no more told there than here.
    ...(
      [
        ['a name of a field of a parameter', 'const z = y.f; z.m = other;'],
        ['a pattern that reads a parameter', 'const { f: z } = y; z.m = other;'],
        ['a field of a parameter', 'y.f.m = other;'],
        ['a name of what has it, a field of a parameter', 'const z = y.k; if (z) z.f.m = other;'],
      ] as const
    ).map(([what, write]): Here => [
      `this.f.m(), and ${what}`,
      [
        ...CLASSES,
        'class K { constructor() { this.f = new X(); } run() {',
        '  this.f.m(); // here',
        '} }',
        `function set(y) { ${write} }`,
        'function t() { const k = new K(); k.k = k; k.run(); set(k); k.run(); }',
      ],
      't();',
      EITHER,
      '? receiver-unknown',
    ]),
    [
      'this.f.m(), and a parameter that is a pattern',
      [
        ...CLASSES,
        'class K { constructor() { this.f = new X(); } run() {',
        '  this.f.m(); // here',
        '} }',
        'function set({ f: z }) { z.m = other; }',
        'function t() { const k = new K(); k.run(); set(k); k.run(); }',
      ],
      't();',
      EITHER,
      REFUSED,
    ],
    [
      'this.f.m(), and a name of another field of a parameter',
      [
        ...CLASSES,
        'class K { constructor() { this.f = new X(); this.g = new Y(); } run() {',
        '  this.f.m(); // here',
        '} }',
        'function set(y) { const z = y.g; z.m = other; }',
        'function t() { const k = new K(); k.run(); set(k); k.run(); }',
      ],
      't();',
      'X#m().',
      'X#m().',
    ],
    [
      'k.f.m(), certain in the constructor, written through another name after',
      [
        ...CLASSES,
        'function t(c) { const x = new X();',
        '  class K { constructor() { this.f = x; this.f.m = other; } }',
        '  const k = new K(); if (c) x.m = other2;',
        '  k.f.m(); // here',
        '}',
      ],
      't(false); t(true);',
      'other(). | other2().',
      'X#m(). | other(). | other2().',
    ],
  ])('%s', async (_what, lines, use, runs, answer) => {
    expect(await hereOf(lines, use)).toEqual({ runs, answer });
  });
});

/** What the calls of `source`, whose t takes c and q, run in Node. */
const runsOf = (source: string): string => {
  const ran = new Set<string>();
  for (const c of [true, false]) {
    for (const q of [thing, () => null]) {
      runInNewContext(`${source}t(...args);`, {
        hit: (what: string) => ran.add(what),
        args: [c, q],
      });
    }
  }
  return [...ran].toSorted().join(' | ');
};
/** What o.m() and the this.m() of o answer. */
const answersOf = async (source: string): Promise<readonly (string | undefined)[]> => {
  const calls = await callsOf(source);
  const last = source.split('\n').length - 3;
  return [
    calls.find((line) => line.startsWith('8 m ')),
    calls.find((line) => line.startsWith(`${String(last)} m `)),
  ].map((line) => line?.split(' -> ')[1]);
};

describe('an undeclared name given an object that has a name is another name for it', () => {
  // 6.2.5.6 step 5, 9.1.1.4.6: the assignment makes a property of the global object that holds the object itself.
  const O = [
    'const o = {',
    "  m() { hit('o.m().'); },",
    '  run() {',
    '    this.m();',
    '  },',
    '};',
  ];
  const program = (body: string): string =>
    [...CLASSES, ...O, 'function t(c, q) {', `  ${body}`, '  o.m();', '  o.run();', '}', ''].join(
      '\n',
    );
  const EITHER = 'o.m(). | other().';

  it.each<Row>([
    ['a plain assignment', 'zz = o; if (c) zz.m = other;', EITHER],
    ['in a condition', 'zz = null; if (c) zz = o; if (zz) zz.m = other;', EITHER],
    [
      'two names in one statement',
      'zz = yy = o; if (c) yy.m = other; if (!q()) zz.m = other2;',
      `${EITHER} | other2().`,
    ],
    ['a name of the name', 'zz = o; const y = zz; if (c) y.m = other;', EITHER],
    ['a name given it from a name', 'const y = o; zz = y; if (c) zz.m = other;', EITHER],
    ['a comma', 'zz = (0, o); if (c) zz.m = other;', EITHER],
    ['one of two objects', 'zz = c ? o : {}; zz.m = other;', EITHER],
    ['||=', 'zz = null; zz ||= o; if (c) zz.m = other;', EITHER],
    [
      'written in another function',
      'const w = () => { zz.m = other; }; zz = o; if (c) w();',
      EITHER,
    ],
    ['a declared name given it later', 'let zz; zz = o; if (c) zz.m = other;', EITHER],
    ['a declared name', 'const zz = o; if (c) zz.m = other;', EITHER],
  ])('%s: either', async (_what, body, runs) => {
    const source = program(body);
    expect(runsOf(source)).toBe(runs);
    expect(await answersOf(source)).toEqual([runs, runs]);
  });

  it.each<Row>([
    ['given a value of a call too', 'zz = o; if (c) zz = q(); if (zz) zz.m = other;', EITHER],
    ['given it by a call', 'const id = (v) => v; zz = id(o); if (c) zz.m = other;', EITHER],
    ['a call || o', 'zz = q() || o; zz.m = other;', EITHER],
    [
      'given to a function that writes on it',
      'zz = o; const w = (v) => { v.m = other; }; if (c) w(zz);',
      EITHER,
    ],
    ['given back by an arrow', 'zz = o; const g = () => zz; if (c) g().m = other;', EITHER],
  ])('%s: refuses', async (_what, body, runs) => {
    const source = program(body);
    expect(runsOf(source)).toBe(runs);
    expect(await answersOf(source)).toEqual([REFUSED, REFUSED]);
  });

  // A name given an object of its own is no other name for o: nothing written on it reaches o.
  it.each<readonly [what: string, body: string]>([
    ['an object of its own', 'zz = {}; zz.m = other;'],
    ['an object of its own, once', 'globalThis.zz = c ? {} : null; zz = zz || {}; zz.m = other;'],
    ['an object of a class', 'zz = new X(); zz.m = other;'],
    ['a function', 'zz = function () {}; zz.m = other;'],
    ['a name the source gives no value', 'globalThis.zz = {}; zz.m = other;'],
    ['another object with a name', 'const w = {}; zz = w; zz.m = other;'],
    ['another name written', 'zz = o; zz.k = other;'],
    ['null written, which no call runs', 'zz = c ? {} : null; if (zz) zz.m = null;'],
  ])('%s: o keeps its own', async (_what, body) => {
    const source = program(body);
    expect(runsOf(source)).toBe('o.m().');
    expect(await answersOf(source)).toEqual(['o.m().', 'o.m().']);
  });

  it.each<Here>([
    ...(
      [
        ['an undeclared name', 'zz = g; if (c) zz.m = other;'],
        ['a declared name', 'let zz; zz = g; if (c) zz.m = other;'],
        ['a field', 'const h = { g }; if (c) h.g.m = other;'],
      ] as const
    ).flatMap(([what, body]): readonly Here[] => [
      [
        `${what} for a function`,
        [
          ...CLASSES,
          'function g() {}',
          'g.m = other2;',
          `function t(c) { ${body}`,
          '  g.m(); // here',
          '}',
        ],
        't(false); t(true);',
        'other(). | other2().',
        'other(). | other2().',
      ],
      [
        `${what} for an arrow`,
        [
          ...CLASSES,
          'const g = () => {};',
          'g.m = other2;',
          `function t(c) { ${body}`,
          '  g.m(); // here',
          '}',
        ],
        't(false); t(true);',
        'other(). | other2().',
        'other(). | other2().',
      ],
      [
        `${what} for a class`,
        [
          ...CLASSES,
          "class g { static m() { hit('g#m().'); } }",
          `function t(c) { ${body}`,
          '  g.m(); // here',
          '}',
        ],
        't(false); t(true);',
        'g#m(). | other().',
        'g#m(). | other().',
      ],
    ]),
    [
      'an object in a function',
      [
        ...CLASSES,
        "function t(c) { const o = { m() { hit('t().o.m().'); } }; zz = o; if (c) zz.m = other;",
        '  o.m(); // here',
        '}',
      ],
      't(false); t(true);',
      'other(). | t().o.m().',
      'other(). | t().o.m().',
    ],
  ])('%s', async (_what, lines, use, runs, answer) => {
    expect(await hereOf(lines, use)).toEqual({ runs, answer });
  });
});

describe('o.a(), where a name that may be o is given another a', () => {
  // The rows of object-shapes.test.ts (528b) and assigned-functions.test.ts (514b) that name a function, in Node.
  const HEAD = [
    "function f() { hit('f().'); }",
    "const o = { a() { hit('o.a().'); } };",
    'const p = {};',
  ];
  const EITHER = 'f(). | o.a().';

  it.each<readonly [what: string, body: string]>([
    ['one of two values', 'const r = c ? o : p; r.a = f;'],
    ['one value or null', 'const r = c ? o : null; if (r) r.a = f;'],
    ['a variable given another value', 'let r = o; if (c) r.a = f; r = null;'],
    ['a property of another object', 'const r = { o }; if (c) r.o.a = f;'],
  ])('%s: either', async (_what, body) => {
    const lines = [
      ...HEAD,
      `function set(c) { ${body} }`,
      'function t() {',
      '  o.a(); // here',
      '}',
    ];
    const got = await hereOf(lines, 'set(false); t(); set(true); t();', 'a');
    expect(got).toEqual({ runs: EITHER, answer: EITHER });
  });

  // 7.3.25: a copy has the same objects in its properties.
  it.each<readonly [what: string, write: string]>([
    ['a copy by spread', 'const r = { ...w }; if (c) r.in.a = f;'],
    ['a copy by Object.assign', 'const r = Object.assign({}, w); if (c) r.in.a = f;'],
    ['a name for it', 'const r = w.in; if (c) r.a = f;'],
    ['an undeclared name for it', 'zz = w.in; if (c) zz.a = f;'],
    ['an undeclared name for what has it', 'zz = w; if (c) zz.in.a = f;'],
    ['a field that keeps it', 'const r = {}; r.g = w.in; if (c) r.g.a = f;'],
  ])('w.in.a(), where it is written through %s: either', async (_what, write) => {
    const lines = [
      ...HEAD,
      "const w = { in: { a() { hit('w.in.a().'); } } };",
      `function set(c) { ${write} }`,
      'function t() {',
      '  w.in.a(); // here',
      '}',
    ];
    const got = await hereOf(lines, 'set(false); t(); set(true); t();', 'a');
    expect(got).toEqual({ runs: 'f(). | w.in.a().', answer: 'f(). | w.in.a().' });
  });

  it('a name it did not have: the one function written', async () => {
    const lines = [
      ...HEAD,
      'function set(c) { const r = c ? o : null; if (r) r.late = f; }',
      'function t() {',
      '  o.late(); // here',
      '}',
    ];
    expect(await hereOf(lines, 'set(true); t();', 'late')).toEqual({
      runs: 'f().',
      answer: 'f().',
    });
  });

  it('a name given another value later: each function written on it', async () => {
    const lines = [
      'const app = {};',
      'const a = app;',
      'let c = app;',
      "app.m = function () { hit('app.m().'); };",
      'function seta() {',
      "  a.m = () => { hit('a.m().'); }; }",
      'function setc() {',
      "  c.m = () => { hit('c.m().'); }; }",
      'function t() {',
      '  app.m(); // here',
      '}',
      'function drop() { c = {}; }',
    ];
    const { runs, answer } = await hereOf(
      lines,
      't(); seta(); t(); setc(); t(); drop(); setc(); t();',
    );
    expect(runs).toBe('a.m(). | app.m(). | c.m().');
    expect(answer).toBe(runs);
  });
});

describe('w.m(), where other is written on a name that may be w', () => {
  const HEAD = [
    "class X { m() { hit('X#m().'); } }",
    "class Y { m() { hit('Y#m().'); } }",
    "function other() { hit('other().'); }",
    "const o = { m() { hit('o.m().'); } };",
    "const w = { m() { hit('w.m().'); } };",
  ];
  type Way = readonly [what: string, decls: readonly string[], body: string];
  const at = async (
    decls: readonly string[],
    body: string,
    call: string,
  ): Promise<{ readonly runs: string; readonly answer: string | undefined }> => {
    const lines = [...HEAD, ...decls, `function t(c, q) { ${body}`, `  ${call}.m(); // here`, '}'];
    return hereOf(lines, 't(true, () => null); t(false, () => null);');
  };
  const PICK = 'const h = new K(); const r = c ? o : h.f; r.m = other;';
  const BASE = 'function mk() { return class { get f() { return w; } set f(v) {} }; }';
  const RUN = 'run() { const r = this.f || o; r.m = other; }';
  const MAKE = 'function reg(C) { Object.assign(new C(), { f: w }).run(); }';

  // 10.1.8.1, 10.2.2: what h.f gives is no store of the file on h, or not that alone.
  it.each<Way>([
    ['a getter', ['class K { get f() { return w; } }'], PICK],
    [
      'a getter whose name is worked out',
      ["const key = 'f';", 'class K { get [key]() { return w; } }'],
      PICK,
    ],
    ['a base the file works out', [BASE, 'class K extends mk() {}'], PICK],
    [
      'an accessor of such a base, though h.f is written',
      [BASE, 'class K extends mk() {}'],
      'const h = new K(); h.f = o; const r = h.f; r.m = other;',
    ],
    [
      'an accessor of a class the file works out',
      [BASE, 'const K = mk();'],
      'const h = new K(); h.f = o; const r = h.f; r.m = other;',
    ],
    [
      'code that is given h',
      ['function reg(h) { h.f = w; }'],
      'const h = { f: o }; reg(h); const r = h.f; r.m = other;',
    ],
    [
      'a copy of what code was given',
      ['function reg(h) { h.f = w; }'],
      'const h = { f: o }; reg(h); const g = { ...h }; const r = g.f; r.m = other;',
    ],
    [
      'code that is given what keeps h',
      ['function reg(h) { h.g.f = w; }'],
      'const h = { g: { f: o } }; reg(h); const r = h.g.f; r.m = other;',
    ],
    [
      'code that is given what keeps h, which has a name',
      ['function reg(h) { h.g.f = w; }'],
      'const g = { f: o }; const h = { g }; reg(h); const r = g.f; r.m = other;',
    ],
    [
      'code that is given an undeclared name',
      ['globalThis.yy = {};', 'function reg(h) { h.f = w; }'],
      'reg(yy); yy.f.m = other;',
    ],
    [
      'a call, though other is written on o in the source too',
      ['function set(r) { r.m = other; }'],
      'const h = { f: o }; h.f.m = other; set(w);',
    ],
    [
      'a field of a parameter',
      [],
      'const set = (a) => { const r = c ? o : a.f; r.m = other; }; set({ f: w });',
    ],
    [
      'a function that writes on its `this`',
      ['function init() { this.f = w; }'],
      'const h = { f: o, init }; h.init(); const r = h.f; r.m = other;',
    ],
    ['code that makes the class', [`class K { ${RUN} }`, MAKE], 'reg(K);'],
    [
      'code that makes a class below it',
      [`class K { ${RUN} }`, 'class S extends K {}', MAKE],
      'reg(S);',
    ],
    [
      'a `new` of the class through a field',
      [`class K { ${RUN} }`, 'const h = { C: K };'],
      'Object.assign(new h.C(), { f: w }).run();',
    ],
    [
      'what other code gives the constructor',
      [
        'class H { constructor(p) { this.f = p; } set() { this.f.m = other; } }',
        'function reg(C) { new C(w).set(); }',
      ],
      'const h = new H(o); h.set(); reg(H);',
    ],
  ])('by %s: refuses', async (_what, decls, body) => {
    const { runs, answer } = await at(decls, body, 'w');
    expect(runs).toContain('other().');
    expect(answer).toBe(REFUSED);
  });

  // 15.7.14: no code gives a class another prototype, so what K's keeps is told (loop 13, decision 583).
  it('by the prototype: its own and other', async () => {
    const both = 'other(). | w.m().';
    expect(await at(['class K {}', 'K.prototype.f = w;'], PICK, 'w')).toEqual({
      runs: both,
      answer: both,
    });
  });

  it.each<Way>([
    [
      'a field a constructor gives o',
      ['class H { constructor(p) { this.f = p; } }'],
      'const h = new H(o); h.f.m = other;',
    ],
    [
      'a field a class above gives o',
      [
        'class H { constructor(p) { this.f = p; } }',
        'class S extends H { constructor(k, a) { super(a); } }',
      ],
      'const h = new S(1, o); h.f.m = other;',
    ],
    ['a field that holds o or null', [], 'const h = { f: o }; h.f.m = other; h.f = null;'],
    ['a field that holds o or a number', [], 'const h = { f: o }; h.f.m = other; h.f = 5;'],
    ['an undeclared name given o', [], 'zz = o; zz.m = other;'],
    ['a function in the function', [], 'function g() {} const h = {}; h.f = g; h.f.m = other;'],
  ])('the name is told, %s: its own', async (_what, decls, body) => {
    expect(await at(decls, body, 'w')).toEqual({ runs: 'w.m().', answer: 'w.m().' });
  });

  // 8.6.2, 14.3.3: what a pattern takes from h is the object h has.
  it.each<Way>([
    ['a string', [], "const h = { f: x }; const { 'f': r } = h; r.m = other;"],
    [
      'a name worked out',
      ["const key = 'f';"],
      'const h = { f: x }; const { [key]: r } = h; r.m = other;',
    ],
    ['a default', [], 'const h = { f: x }; const { f: r = null } = h; r.m = other;'],
    [
      'a name alone, with a default',
      [],
      'const h = { f: x }; const { f = null } = h; f.m = other;',
    ],
    ['an array', [], 'const l = []; l[0] = x; const [r] = l; r.m = other;'],
    [
      'an array, of a parameter',
      ['function set([r]) { r.f.m = other; }'],
      'const h = { f: x }; set([h]);',
    ],
    [
      'an object with a default, of a parameter',
      ['function set({ r } = {}) { r.f.m = other; }'],
      'const h = { f: x }; set({ r: h });',
    ],
    [
      'a name worked out in the literal',
      ["const key = 'f';"],
      'const h = { [key]: x }; h.f.m = other;',
    ],
    [
      'an argument after a comment',
      ['class H { constructor(p) { this.f = p; } }'],
      'const h = new H(/* it */ x); h.f.m = other;',
    ],
    [
      'an argument of super',
      [
        'class H { constructor(p) { this.f = p; } }',
        'class S extends H { constructor(a) { super(a); } }',
      ],
      'const h = new S(x); h.f.m = other;',
    ],
    [
      'an object with a default, of a parameter that is given it',
      ['function set({ r } = {}) { r.m = other; }'],
      'set({ r: x });',
    ],
    [
      'an argument of super, in another place',
      [
        'class H { constructor(p) { this.f = p; } }',
        'class S extends H { constructor(k, a) { super(a); } }',
      ],
      'const h = new S(1, x); h.f.m = other;',
    ],
    [
      'the `this` of a class in the function, stored in one below it',
      [],
      'class B { set() { this.f.m = other; } } class K extends B { constructor() { super(); this.f = x; } } new K().set();',
    ],
    [
      'a name that is given another before that one is given x',
      [],
      'const go = (a) => { let y; let b; for (const i of [1, 2]) { y = b; b = a.f; } y.m = other; }; go({ f: x });',
    ],
    [
      'the `this` of a function, or a value of a call',
      ['function init(q) { const y = q() || this; y.f.m = other; }'],
      'const h = { f: x, init }; h.init(() => null);',
    ],
  ])('x.m(), written through %s: either', async (_what, decls, body) => {
    expect(await at(decls, `const x = new X(); ${body}`, 'x')).toEqual({
      runs: 'other().',
      answer: 'X#m(). | other().',
    });
  });

  // 23.1.3.15, 13.2.4.1, 13.3.8.1: each hands on every element.
  it.each<Way>([
    ['a method of an array', [], 'const l = []; l[0] = x; l.forEach((r) => { r.m = other; });'],
    ['a spread in an array', [], 'const l = []; l[0] = x; const g = [...l]; g[0].m = other;'],
    [
      'a spread in a call',
      ['function set(r) { r.m = other; }'],
      'const l = []; l[0] = x; set(...l);',
    ],
    [
      'a base the file works out',
      [
        'const mk = () => class { constructor(p) { p.m = other; } };',
        'class S extends mk() { constructor(a) { super(a); } }',
      ],
      'new S(x);',
    ],
    [
      'an undeclared name that code gives it',
      ['let kept;', 'const code = (v) => { if (v) kept = v; return kept; };'],
      'code(x); zz = code(); zz.m = other;',
    ],
  ])('x.m(), written by way of %s: refuses', async (_what, decls, body) => {
    expect(await at(decls, `const x = new X(); ${body}`, 'x')).toEqual({
      runs: 'other().',
      answer: REFUSED,
    });
  });

  // Right on master, where some m is written on an object the file does not tell.
  const SET = 'function set(r) { r.m = other; }';
  it.each<Way>([
    [
      'for..in goes through what keeps it',
      [SET],
      'const l = {}; l.a = 1; l[c] = x; for (const i in l) q(i); set({});',
    ],
    [
      'an untold object keeps it, and another has a method called',
      [SET],
      'const put = (a) => { a[c] = x; }; put({}); q.toString(); set({});',
    ],
    ['a field that holds it is given a number', [], 'const h = { f: x }; if (q()) h.f.m = 1;'],
    [
      'another field is read by a pattern',
      [],
      "const y = new Y(); const h = { f: x, g: y }; const { 'g': r } = h; r.m = other;",
    ],
  ])('x.m(), where %s: its own', async (_what, decls, body) => {
    expect(await at(decls, `const x = new X(); ${body}`, 'x')).toEqual({
      runs: 'X#m().',
      answer: 'X#m().',
    });
  });

  // Its class gives some object away: which one, and what other code does with it, is not followed (13Q2).
  it.each<Way>([
    [
      'gives its `this` away',
      [SET, "class Z { m() { hit('Z#m().'); } go(q) { q(this); } }"],
      'const x = new Z(); x.go(q); set({});',
    ],
  ])('x.m(), where its class %s: its own', async (_what, decls, body) => {
    expect(await at(decls, body, 'x')).toEqual({ runs: 'Z#m().', answer: 'Z#m().' });
  });

  it('this.f.m(), where a method returns some field: its own', async () => {
    const lines = [
      ...HEAD,
      SET,
      'class K {',
      '  constructor() { this.f = new X(); }',
      '  get(key) { return this[key]; }',
      '  run() {',
      '    this.f.m(); // here',
      '  }',
      '}',
      "function t() { const k = new K(); k.get('g'); set({}); k.run(); }",
    ];
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'X#m().', answer: 'X#m().' });
  });

  it('g.m(), a function with an m of its own, where m is written on an untold object: its own', async () => {
    const decls = [SET, 'function g() {}', 'g.m = other;'];
    expect(await at(decls, 'set({});', 'g')).toEqual({ runs: 'other().', answer: 'other().' });
  });

  it('x.in.m(), where another object is stored in x.in through a field: refuses', async () => {
    const body = 'const x = new X(); const h = { f: x }; x.in = o; h.f.in = { m: other };';
    expect(await at([], body, 'x.in')).toEqual({ runs: 'other().', answer: REFUSED });
  });

  it('x.m(), where x is a field of either of two objects whose class has a base not told: that field', async () => {
    const decls = [
      'const mix = (B) => B;',
      'class K extends mix(Object) { constructor() { super(); this.f = new X(); } }',
    ];
    const body = 'const a = new K(); const b = new K(); const x = c ? a.f : b.f;';
    expect(await at(decls, body, 'x')).toEqual({ runs: 'X#m().', answer: 'X#m().' });
  });

  it('x.m(), where x = x.f and the class of what f has is given another value: refuses', async () => {
    const decls = [
      'class N { constructor(f) { this.f = f; } m() {} }',
      'class K { m() {} }',
      'K = Y;',
    ];
    expect(await at(decls, 'let x = new N(new K()); x = x.f;', 'x')).toEqual({
      runs: 'Y#m().',
      answer: REFUSED,
    });
  });

  // 14.7.5.6, 13.15.5: a loop and a pattern give an undeclared name an object that has another.
  it.each<Way>([
    ['a loop', [], 'for (zz of [o]) zz.m = other;'],
    ['an array pattern', [], '[zz] = [o]; zz.m = other;'],
    ['an object pattern', [], '({ a: zz } = { a: o }); zz.m = other;'],
    ['a name alone in a pattern', [], '({ zz } = { zz: o }); zz.m = other;'],
    ['a pattern with a default', [], '[zz = null] = [o]; zz.m = other;'],
    ['a pattern in a loop', [], 'for ([zz] of [[o]]) zz.m = other;'],
  ])('o.m(), where an undeclared name is given it by %s: refuses', async (_what, decls, body) => {
    expect(await at(decls, body, 'o')).toEqual({ runs: 'other().', answer: REFUSED });
  });

  it.each<Way>([
    ['undefined, then a new object', [], 'zz = undefined; zz = {}; zz.m = other;'],
    ['itself or a new object', [], 'zz = null; zz = zz || {}; zz.m = other;'],
    ['a new object where it has none', [], 'zz = null; zz ||= {}; zz.m = other;'],
  ])('o.m(), where an undeclared name is given %s: its own', async (_what, decls, body) => {
    expect(await at(decls, body, 'o')).toEqual({ runs: 'o.m().', answer: 'o.m().' });
  });
});

it('o.m() in TypeScript, where an undeclared name is given a new object: its own', async () => {
  const lines = ['const o = { m() {} };', 'zz = {};', 'zz.m = () => {};', 'o.m();', ''];
  expect(await callsOf(lines.join('\n'), 'a.ts')).toEqual(['4 m -> o.m().']);
});

describe('a call on an object that is read in two ways', () => {
  const HEAD = [
    "class X { m() { hit('X#m().'); } }",
    "class Y { m() { hit('Y#m().'); } }",
    "function other() { hit('other().'); }",
    "function other2() { hit('other2().'); }",
    'function set(r) { r.m = other2; }',
  ];
  const twice = (here: string, late: string): string[] => [
    ...HEAD,
    'function make(c, out) {',
    '  const i = new X();',
    '  if (c) i.m = other;',
    `  i.m();${here}`,
    '  out.go = () => {',
    `    i.m();${late}`,
    '  };',
    '  return i;',
    '}',
  ];

  it('i.m(), in the function that makes i and returns it: told', async () => {
    expect(await hereOf(twice(' // here', ''), 'make(true, {}); make(false, {});')).toEqual({
      runs: 'X#m(). | other().',
      answer: 'X#m(). | other().',
    });
  });

  it('i.m(), in a function inside, which runs later: refuses', async () => {
    const use = 'const out = {}; const i = make(false, out); set(i); out.go();';
    expect(await hereOf(twice('', ' // here'), use)).toEqual({
      runs: 'X#m(). | other2().',
      answer: REFUSED,
    });
  });

  it('i.m(), where i is what an earlier run returned: refuses', async () => {
    const lines = [
      ...HEAD,
      'let last;',
      'function make() {',
      '  const i = last;',
      '  if (i) i.m(); // here',
      '  last = new X();',
      '  return last;',
      '}',
    ];
    expect(await hereOf(lines, 'set(make()); make();')).toEqual({
      runs: 'other2().',
      answer: REFUSED,
    });
  });

  it('this.f.m(), written by a name worked out through another field too: refuses', async () => {
    const lines = [
      ...HEAD,
      "const key = 'm';",
      'class K {',
      '  constructor(g) {',
      '    const y = new Y();',
      '    this.f = y;',
      '    this.f.m = other;',
      '    g.f = y;',
      '    g.f[key] = other2;',
      '  }',
      '  run() {',
      '    this.f.m(); // here',
      '  }',
      '}',
      'function t() { new K({}).run(); }',
    ];
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'other2().', answer: REFUSED });
  });
});

describe('this.z() of an object whose functions another object is given', () => {
  // 13.3.7.1, 10.2.1.2: `y.run()` runs with y as `this`, whatever object the function was written on, so what the
  // file writes on y is what this.z() reads there.
  const other = "() => { hit('other().'); }";
  type Copied = readonly [what: string, body: string, before?: string];

  // Each refuses, as on master: code that copies names nothing tells, a z written on a function with no name,
  // and `U.prototype = p` of a function are not followed.
  it.each<Copied>([
    [
      'a declared function in a function, by code that copies',
      `function y() {} mix(y, p); y.z = ${other}; y.run();`,
      'function mix(a, b) { for (const k in b) a[k] = b[k]; }',
    ],
    [
      'one of two literals, by code that copies',
      `const y = c ? {} : {}; mix(y, p); y.z = ${other}; y.run();`,
      'function mix(a, b) { for (const k in b) a[k] = b[k]; }',
    ],
    [
      'an object with a name or a function, by two assigns',
      `const k = {}; const y = c ? k : function () {}; Object.assign(y, p); Object.assign(y, { z: ${other} }); y.run();`,
    ],
    [
      'a `new` of a function with p as its prototype',
      `const y = new U(); const h = { f: y }; h.f.z = ${other}; y.run();`,
      'function U() {} U.prototype = p;',
    ],
  ])('%s: refuses', async (_what, body, before = '') => {
    const lines = [
      'const p = {',
      '  run() {',
      '    this.z(); // here',
      '  },',
      "  z() { hit('p.z().'); },",
      '};',
      before,
      `function t(c) { ${body} }`,
    ];
    expect(await hereOf(lines, 't(true); t(false);', 'z')).toEqual({
      runs: 'other().',
      answer: REFUSED,
    });
  });

  // The file tells what y has under run and under z. The graph names the function by where it is written.
  it.each<readonly [what: string, body: string, before: string, z: string]>([
    [
      'a function in a function, by two assigns',
      `const y = function () {}; Object.assign(y, p); Object.assign(y, { z: ${other} }); y.run();`,
      '',
      'new.z().',
    ],
    [
      'an arrow function, by two assigns',
      `const y = () => {}; Object.assign(y, p); Object.assign(y, { z: ${other} }); y.run();`,
      '',
      'new.z().',
    ],
    [
      'an array, by two assigns',
      `const y = []; Object.assign(y, p); Object.assign(y, { z: ${other} }); y.run();`,
      '',
      'new.z().',
    ],
    [
      'a declared function in a function, one of them',
      `function y() {} y.run = p.run; y.z = ${other}; y.run();`,
      '',
      'new.z().',
    ],
    [
      'one of two literals, in the literal',
      `const y = c ? { run: p.run } : { ...p }; y.z = ${other}; y.run();`,
      '',
      'new.z().',
    ],
    [
      'one of two copies',
      `const y = c ? { ...p } : { ...p }; y.z = ${other}; y.run();`,
      '',
      'new.z().',
    ],
    [
      'a copy, or an object with a name',
      `const k = {}; const y = c ? k : { ...p }; y.z = ${other}; if (y.run) y.run();`,
      '',
      't().y.z().',
    ],
    [
      'a function, where z is written on a literal too',
      `const k = c ? {} : {}; k.z = null; k.z = zk; const y = function () {}; Object.assign(y, p); Object.assign(y, { z: ${other} }); y.run();`,
      'function zk() {}',
      'new.z().',
    ],
    [
      'one of two literals, by a call',
      `const y = c ? {} : {}; y.z = ${other}; p.run.call(y);`,
      '',
      'new.z().',
    ],
    [
      'one of two literals, one of them',
      `const y = c ? {} : {}; y.run = p.run; y.z = ${other}; y.run();`,
      '',
      'new.z().',
    ],
    [
      'a literal a constructor stores, one of them',
      `const h = new H({}); h.f.run = p.run; h.f.z = ${other}; h.f.run();`,
      'class H { constructor(f) { this.f = f; } }',
      't().h.f.z().',
    ],
  ])('%s: that z, or the one of p', async (_what, body, before, z) => {
    const lines = [
      'const p = {',
      '  run() {',
      '    this.z(); // here',
      '  },',
      "  z() { hit('p.z().'); },",
      '};',
      before,
      `function t(c) { ${body} }`,
    ];
    const { runs, answer } = await hereOf(lines, 't(true); t(false);', 'z');
    expect(runs).toBe('other().');
    expect(answer?.split(' | ').toSorted()).toEqual(['p.z().', z].toSorted());
  });

  it('y.run(), which code copies from p: the one of p', async () => {
    const lines = [
      "const p = { run() { hit('p.run().'); }, z() {} };",
      'function mix(a, b) { for (const k in b) a[k] = b[k]; }',
      'function t() {',
      '  const l = { a: {} };',
      '  const y = l.a;',
      '  mix(y, p);',
      '  y.z = () => {};',
      '  y.run(); // here',
      '}',
    ];
    expect(await hereOf(lines, 't();', 'run')).toEqual({ runs: 'p.run().', answer: 'p.run().' });
  });
});

describe('i.m(), in the function that makes i and returns it (decision 532c, amended in 13Q)', () => {
  const WR = 'function wr(o) { o.m = other; }';

  // Code that gets i by the return has it only when the function is over: 10.2.1.4, 14.10.
  it.each<Here>([
    [
      'a statement before the return',
      ['const mk = () => { const i = new X();', '  i.m(); // here', '  return i; };'],
      'wr(mk()); mk();',
      'X#m().',
      'X#m().',
    ],
    [
      'a comma in the return',
      ['const mk = () => { const i = new X(); return (', '  i.m(), // here', '  i); };'],
      'wr(mk()); mk();',
      'X#m().',
      'X#m().',
    ],
    [
      'a function declaration, in a condition',
      ['function mk(c) { const i = new X(); if (c)', '  i.m(); // here', '  return i; }'],
      'wr(mk(true)); mk(true);',
      'X#m().',
      'X#m().',
    ],
    [
      'another m written there',
      [
        'function mk(c) { const i = new X(); if (c) i.m = other2;',
        '  i.m(); // here',
        '  return i; }',
      ],
      'wr(mk(true)); mk(false);',
      'X#m(). | other2().',
      'X#m(). | other2().',
    ],
    [
      'in an object that is returned',
      ['const mk = () => { const i = new X();', '  i.m(); // here', '  return { i }; };'],
      'wr(mk().i); mk();',
      'X#m().',
      'X#m().',
    ],
    [
      'a function inside that runs later',
      [
        'let late; const mk = () => { const i = new X(); late = () => {',
        '  i.m(); // here',
        '  }; return i; };',
      ],
      'const o = mk(); late(); wr(o); late();',
      'X#m(). | other().',
      '? receiver-unknown',
    ],
    [
      'a variable outside it, from the run before',
      ['let i = null; function mk() { if (i)', '  i.m(); // here', '  i = new X(); return i; }'],
      'mk(); mk(); wr(mk()); mk();',
      'X#m(). | other().',
      '? receiver-unknown',
    ],
    [
      'an object made outside it',
      ['const i = new X(); function mk() {', '  i.m(); // here', '  return i; }'],
      'wr(mk()); mk();',
      'X#m(). | other().',
      '? receiver-unknown',
    ],
    [
      'given to a function before too',
      ['function mk(c) { const i = new X(); if (c) wr(i);', '  i.m(); // here', '  return i; }'],
      'mk(true); mk(false);',
      'X#m(). | other().',
      '? receiver-unknown',
    ],
    [
      'the caller, after it is over',
      ['const mk = () => { const i = new X(); return i; }; const o = mk();', '  o.m(); // here'],
      '',
      'X#m().',
      '? receiver-unknown',
    ],
    [
      'kept in a field too, and read there',
      [
        'class K { mk() { const i = new X(); this.l = i; return i; } run() {',
        '  this.l.m(); // here',
        '} }',
      ],
      'const k = new K(); const o = k.mk(); k.run(); wr(o); k.run();',
      'X#m(). | other().',
      REFUSED,
    ],
    [
      'kept in a variable too, and read there',
      [
        'let last = null; function mk() { const i = new X(); last = i; return i; }',
        'function run() {',
        '  last.m(); // here',
        '}',
      ],
      'const o = mk(); run(); wr(o); run();',
      'X#m(). | other().',
      REFUSED,
    ],
    [
      'one of an earlier run, by a variable that keeps it',
      [
        'let last = null; function mk() { const i = new X(); if (last)',
        '  last.m(); // here',
        '  last = i; return i; }',
      ],
      'mk(); mk(); wr(mk()); mk();',
      'X#m(). | other().',
      REFUSED,
    ],
    [
      'a call that stands after another return',
      ['function mk(c) { const i = new X(); if (c) return i;', '  i.m(); // here', '  return i; }'],
      'wr(mk(true)); wr(mk(false)); mk(false);',
      'X#m().',
      'X#m().',
    ],
    [
      'an argument inside the return',
      ['function mk() { const i = new X(); return (wr(i),', '  i.m(), // here', '  i); }'],
      'mk();',
      'other().',
      REFUSED,
    ],
  ])('%s', async (_what, lines, use, runs, answer) => {
    expect(await hereOf([...CLASSES, WR, ...lines], use)).toEqual({ runs, answer });
  });
});

describe('a computed name of a TypeScript member that no code makes', () => {
  const NAME = "function name(): 'a' { return 'a'; }";

  // TypeScript erases each: the JavaScript it writes has no such member, so 15.7.14 evaluates no name.
  it.each<readonly [what: string, lines: readonly string[]]>([
    ['an abstract method', ['abstract class C {', '  abstract [name()](): void;', '}']],
    ['an abstract field', ['abstract class C {', '  abstract [name()]: string;', '}']],
    ['an abstract getter', ['abstract class C {', '  abstract get [name()](): string;', '}']],
    ['a `declare` field', ['class C {', '  declare [name()]: string;', '}']],
    [
      'an exported class',
      ['export abstract class C {', '  protected abstract [name()](): void;', '}'],
    ],
    ['a property of an interface', ['interface C {', '  [name()]: string;', '}']],
    ['a method of an interface', ['interface C {', '  [name()](): void;', '}']],
    ['a `declare` class', ['declare class C {', '  [name()](): void;', '}']],
    ['a field of a `declare` class', ['declare class C {', '  [name()]: string;', '}']],
    [
      'a field of a class in a `declare` namespace',
      ['declare namespace N {', '  class C {', '    [name()]: string;', '  }', '}'],
    ],
    ['a type', ['type C = {', '  [name()]: string;', '};']],
  ])('%s: no call', async (_what, lines) => {
    expect(await callsOf([NAME, ...lines, ''].join('\n'), 'a.ts')).toEqual([]);
  });

  it('an overload signature gives none; the member it is of does', async () => {
    const lines = ['class C {', '  [name()](): void;', '  [name()](x?: number): void {}', '}', ''];
    expect(await callsOf([NAME, ...lines].join('\n'), 'a.ts')).toEqual(['4 name -> name().']);
  });

  it('every member that is made keeps its call, a field with no value too', async () => {
    const lines = [
      NAME,
      'abstract class C {', // 2
      '  [name()]() {}', // 3
      '  [name()] = 1;', // 4
      '  static [name()]: string;', // 5
      '  get [name()]() { return 1; }', // 6
      '  abstract other: string;',
      '}',
      '',
    ];
    expect(await callsOf(lines.join('\n'), 'a.ts')).toEqual([
      '3 name -> name().',
      '4 name -> name().',
      '5 name -> name().',
      '6 name -> name().',
    ]);
  });

  // With experimentalDecorators tsc writes `__decorate([dec()], C.prototype, name(), void 0)` for each.
  it.each(['abstract', 'declare'])('a decorated `%s` field keeps both calls', async (word) => {
    const lines = [
      NAME,
      'function dec(): PropertyDecorator { return () => {}; }',
      'abstract class C {',
      `  @dec() ${word} [name()]: string;`,
      '}',
      '',
    ];
    const calls = await callsOf(lines.join('\n'), 'a.ts');
    expect(calls.toSorted()).toEqual(['4 dec -> dec().', '4 name -> name().']);
  });

  it('a decorator of an abstract member keeps its call', async () => {
    const lines = [
      'function dec(): PropertyDecorator { return () => {}; }',
      'abstract class C {',
      '  @dec() abstract name: string;',
      '}',
      '',
    ];
    expect(await callsOf(lines.join('\n'), 'a.ts')).toEqual(['3 dec -> dec().']);
  });
});

// ── loop 13, sprint 13Q2 ──

/** `m` of `name`, called after `body` in `t`, which Node runs with c false and then true. */
const callOf = (decls: readonly string[], body: string, name: string): readonly string[] => [
  "class X { m() { hit('X#m().'); } }",
  "class K { static m() { hit('K#m().'); } }",
  "function other() { hit('other().'); }",
  "function g() {} g.m = () => { hit('g.m().'); };",
  "const o = { m() { hit('o.m().'); } };",
  'const id = (v) => v;',
  ...decls,
  `function t(c) { ${body}`,
  `  ${name}.m(); // here`,
  '}',
];
const TWICE = 't(false); t(true);';

type Given = readonly [what: string, name: string, decls: readonly string[], body: string];

describe('m of a function or a class, written on what a call hands back (13Q2, 1a)', () => {
  const HOLDER = 'class C { constructor(v) { this.f = v; } get() { return this.f; } }';
  const SET = 'function set(z) { z.m = other; }';

  // 10.2, 15.7: a function and a class are objects. 13.3.6.1: a call gives the object that is returned itself,
  // so a name written on it is there under every other name.
  it.each<Given>([
    ['an arrow gives the class', 'K', [], 'const n = () => K; if (c) n().m = other;'],
    ['an arrow gives the function', 'g', [], 'const n = () => g; if (c) n().m = other;'],
    ['a declared function', 'K', ['function n() { return K; }'], 'if (c) n().m = other;'],
    ['a function inside', 'K', [], 'function n() { return K; } if (c) n().m = other;'],
    ['a function called at once', 'K', [], 'if (c) (() => K)().m = other;'],
    [
      'through another function',
      'K',
      [],
      'const n = () => K; const p = () => n(); if (c) p().m = other;',
    ],
    ['the function it is given', 'K', [], 'if (c) id(K).m = other;'],
    ['one of two', 'K', [], 'const n = () => (c ? K : o); n().m = other;'],
    ['a variable of the call', 'K', [], 'const n = () => K; const z = n(); if (c) z.m = other;'],
    [
      'a method gives a field, the class',
      'K',
      [HOLDER],
      'const s = new C(K); if (c) s.get().m = other;',
    ],
    [
      'a method gives a field, the function',
      'g',
      [HOLDER],
      'const s = new C(g); if (c) s.get().m = other;',
    ],
    [
      'Object.assign on what a method gives',
      'g',
      [HOLDER],
      'const s = new C(g); if (c) Object.assign(s.get(), { m: other });',
    ],
    [
      'an inherited method',
      'K',
      [HOLDER, 'class D extends C {}'],
      'const s = new D(K); if (c) s.get().m = other;',
    ],
    [
      'a static method',
      'K',
      ['class C { static get() { return K; } }'],
      'if (c) C.get().m = other;',
    ],
    [
      'a method of an object',
      'K',
      ['const h = { get() { return K; } };'],
      'if (c) h.get().m = other;',
    ],
    [
      'a function stored on an object',
      'K',
      ['const h = {}; h.get = () => K;'],
      'if (c) h.get().m = other;',
    ],
    ['a getter', 'K', ['const h = { get k() { return K; } };'], 'if (c) h.k.m = other;'],
    ['a parameter that is the class', 'K', [SET], 'if (c) set(K);'],
    ['a parameter that is the function', 'g', [SET], 'if (c) set(g);'],
    [
      'a default of a parameter',
      'K',
      ['const set = (z = K) => { z.m = other; };'],
      'if (c) set();',
    ],
    [
      'what a constructor is given',
      'K',
      ['class W { constructor(z) { z.m = other; } }'],
      'if (c) new W(K);',
    ],
    ['each element of an array', 'K', [], 'if (c) [K].forEach((z) => { z.m = other; });'],
    [
      'the class itself, from its own method',
      'S',
      ["class S { static m() { hit('S#m().'); } static self() { return this; } }"],
      'if (c) S.self().m = other;',
    ],
  ])('%s: its own, or the other', async (_what, name, decls, body) => {
    const own = name === 'g' ? 'g.m().' : `${name}#m().`;
    const both = [own, 'other().'].join(' | ');
    expect(await hereOf(callOf(decls, body, name), TWICE)).toEqual({ runs: both, answer: both });
  });

  it.each<Given>([
    ['an instance it makes', 'K', [], 'const n = () => new X(); if (c) n().m = other;'],
    ['another name written', 'K', [], 'const n = () => K; if (c) n().k = other;'],
    ['an object of its own', 'g', [], 'const n = () => ({}); if (c) n().m = other;'],
    ['a number', 'g', [], 'const n = () => 1; if (c) n().m = other;'],
    ['an object given to a function', 'K', [SET], 'if (c) set(o);'],
    [
      'an object a constructor keeps',
      'K',
      [HOLDER],
      'const s = new C(o); if (c) s.get().m = other;',
    ],
  ])('%s, written on: its own', async (_what, name, decls, body) => {
    const own = name === 'g' ? 'g.m().' : `${name}#m().`;
    expect(await hereOf(callOf(decls, body, name), TWICE)).toEqual({ runs: own, answer: own });
  });

  // Post-implementation: `this` of static code is the class it is called on (13.3.6.2), which may be one below.
  it('the class below, from a static method it inherits: either', async () => {
    const S = "class S { static m() { hit('S#m().'); } static self() { return this; } }";
    const D = "class D extends S { static m() { hit('D#m().'); } }";
    const both = 'D#m(). | other().';
    expect(await hereOf(callOf([S, D], 'if (c) D.self().m = other;', 'D'), TWICE)).toEqual({
      runs: both,
      answer: both,
    });
  });

  // Post-implementation: 10.1.8.1, a name an object does not have is read from its prototype.
  it.each<readonly [what: string, of: string, decls: readonly string[]]>([
    ['its class', 'H', ['class H {}']],
    ['the class it extends', 'G', ['class G {} class H extends G {}']],
  ])('on what the prototype of %s keeps: either', async (_what, of, decls) => {
    const body = `const y = new X(); ${of}.prototype.f = y; const h = new H(); if (c) h.f.m = other;`;
    const both = 'X#m(). | other().';
    expect(await hereOf(callOf(decls, body, 'y'), TWICE)).toEqual({ runs: both, answer: both });
  });

  it('m that a class below inherits: either', async () => {
    const lines = callOf(['class D extends K {}'], 'const n = () => K; if (c) n().m = other;', 'D');
    const both = 'K#m(). | other().';
    expect(await hereOf(lines, TWICE)).toEqual({ runs: both, answer: both });
  });

  // Wider than Node: what a call hands back may be anything that a function of the file returns.
  it('what a function inside returns, written on what the outer one returns: either', async () => {
    const body = 'function n() { const f = () => K; f(); return {}; } if (c) n().m = other;';
    expect(await hereOf(callOf([], body, 'K'), TWICE)).toEqual({
      runs: 'K#m().',
      answer: 'K#m(). | other().',
    });
  });

  // The graph has no METHOD for a function written on what a call hands back, so there is nothing to link.
  it('a function written there and then: refuses', async () => {
    const lines = callOf([], "const n = () => K; if (c) n().m = () => { hit('this one'); };", 'K');
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'K#m(). | this one', answer: REFUSED });
  });

  it('a value the file does not tell, written on the class by its name: refuses', async () => {
    const lines = callOf([], 'if (c) K.m = q();', 'K');
    expect(await hereOf(lines, 't(false);')).toEqual({ runs: 'K#m().', answer: REFUSED });
  });

  // CommonJS: `module.exports` is one object of the file until the file gives it another, so what is written on
  // it is on no instance. Then it is the object it is given (13.15.2).
  it.each<readonly [what: string, before: string, runs: string, answer: string]>([
    ['the object it has', '', 'X#m().', 'X#m().'],
    ['an instance it is given', 'module.exports = new X();', 'other().', 'X#m(). | other().'],
    ['a prototype it is given', 'module.exports = X.prototype;', 'other().', 'X#m(). | other().'],
  ])('this.m(), where m is written on module.exports, %s', async (_what, before, runs, answer) => {
    const lines = [
      "class X { m() { hit('X#m().'); } me() { return this; } run() {",
      '  this.m(); // here',
      '} }',
      "function other() { hit('other().'); }",
      before,
      'module.exports.m = other;',
      'function t() { const e = module.exports; const x = e.run ? e : new X(); x.me(); x.run(); }',
    ];
    expect(await hereOf(lines, 't();')).toEqual({ runs, answer });
  });
});

describe('a name worked out, whose value the file tells (13Q2, 1b)', () => {
  const KEYS = "const key = 'f'; const l = { m() { hit('l.m().'); } };";

  // 13.3.3, 13.15.2: `e[k] = v` writes the name k has when it runs, which may be the one that is read.
  it.each<
    readonly [what: string, name: string, own: string, stored: string, decls: string, body: string]
  >([
    [
      'an object, on a literal',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      'const e = { f: l }; if (c) e[key] = o;',
    ],
    [
      'a function, on a literal',
      'e.f',
      'l.m().',
      'g.m().',
      '',
      'const e = { f: l }; if (c) e[key] = g;',
    ],
    ['at the top level', 'e.f', 'l.m().', 'o.m().', 'const e = { f: l };', 'if (c) e[key] = o;'],
    [
      'an instance, on a literal',
      'e.f',
      'l.m().',
      'X#m().',
      '',
      'const e = { f: l }; if (c) e[key] = new X();',
    ],
    [
      'a field written before',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      'const e = {}; e.f = l; if (c) e[key] = o;',
    ],
    [
      'on an object in an object',
      'e.a.f',
      'l.m().',
      'o.m().',
      '',
      'const e = { a: { f: l } }; if (c) e.a[key] = o;',
    ],
    [
      'through a second name',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      'const e = { f: l }; const z = e; if (c) z[key] = o;',
    ],
    [
      'through a field',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      'const e = { f: l }; const d = { e }; if (c) d.e[key] = o;',
    ],
    [
      'in a loop over names',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      'const e = { f: l }; for (const k in c ? { f: 1 } : {}) e[k] = o;',
    ],
    [
      'a function, called by the name',
      'e',
      'e.m().',
      'other().',
      "const e = { m() { hit('e.m().'); } };",
      "e[c ? 'm' : 'z'] = other;",
    ],
    [
      'a number first, a name later',
      'e.f',
      'l.m().',
      'o.m().',
      '',
      "const e = { f: l }; let i = 0; if (c) i = 'f'; e[i] = o;",
    ],
    ['a function, on a function', 'g', 'g.m().', 'other().', '', "g[c ? 'm' : 'z'] = other;"],
    ['a function, on a class', 'K', 'K#m().', 'other().', '', "K[c ? 'm' : 'z'] = other;"],
    [
      'a function, on an instance',
      'e',
      'X#m().',
      'other().',
      '',
      "const e = new X(); e[c ? 'm' : 'z'] = other;",
    ],
    [
      'a function, on a prototype',
      'e',
      'X#m().',
      'other().',
      '',
      "const e = new X(); X.prototype[c ? 'm' : 'z'] = other;",
    ],
  ])('%s: either', async (_what, name, own, stored, decls, body) => {
    const both = [own, stored].toSorted().join(' | ');
    expect(await hereOf(callOf([KEYS, decls], body, name), TWICE)).toEqual({
      runs: both,
      answer: both,
    });
  });

  // 7.1.19: a number is the key '0', and a symbol is no string. Neither is a name that `e.f` or `e.m` reads.
  it.each<readonly [what: string, name: string, own: string, decls: string, body: string]>([
    ['a number', 'e.f', 'l.m().', '', 'const e = { f: l }; e[0] = o;'],
    ['a count', 'e.f', 'l.m().', '', 'const e = { f: l }; let i = 0; e[i++] = o; e[i * 2] = o;'],
    [
      'a symbol',
      'e.f',
      'l.m().',
      "const S = Symbol('f');",
      'const e = { f: l }; e[S] = o; e[Symbol.iterator] = o;',
    ],
    [
      'a value that is no object',
      'e.f',
      'l.m().',
      "const z = 'z';",
      'const e = { f: l }; e[z] = 5;',
    ],
  ])('%s: its own', async (_what, name, own, decls, body) => {
    expect(await hereOf(callOf([KEYS, decls], body, name), TWICE)).toEqual({
      runs: own,
      answer: own,
    });
  });

  // Wider than Node: what a variable holds is not worked out, so its name may be any.
  it.each<readonly [what: string, body: string]>([
    ['the count of a loop', 'const e = { f: l }; for (let i = 0; i < 2; i++) e[i] = o;'],
    ['a variable with another name', "const z = 'z'; const e = { f: l }; e[z] = o;"],
  ])('%s: either', async (_what, body) => {
    expect(await hereOf(callOf([KEYS], body, 'e.f'), TWICE)).toEqual({
      runs: 'l.m().',
      answer: 'l.m(). | o.m().',
    });
  });

  // As on master: what is copied under a name worked out is not told.
  it('Object.assign of a literal with a name worked out: refuses', async () => {
    const lines = callOf(
      [KEYS],
      'const e = { f: l }; if (c) Object.assign(e, { [key]: o });',
      'e.f',
    );
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'l.m(). | o.m().', answer: REFUSED });
  });

  // 13.15.3: `+` may join two strings.
  it('a sum of two names: either', async () => {
    const lines = callOf([KEYS], "const e = { ff: l }; if (c) e[key + 'f'] = o;", 'e.ff');
    expect(await hereOf(lines, TWICE)).toEqual({
      runs: 'l.m(). | o.m().',
      answer: 'l.m(). | o.m().',
    });
  });

  // 20.1.2.4: the keys of a descriptor are not names of the object.
  it('Object.defineProperty with a name the file does not tell: `get` of the descriptor is no name of o', async () => {
    const lines = [
      "const r = { get() { hit('r.get().'); }, run() {",
      '  this.get(); // here',
      '} };',
      'function def(on, name, getter) {',
      '  Object.defineProperty(on, name, { configurable: true, get: getter });',
      '}',
      "def(r, 'z', () => 1);",
      'module.exports = r;',
    ];
    expect(await hereOf(lines, 'r.run();', 'get')).toEqual({
      runs: 'r.get().',
      answer: 'r.get().',
    });
  });
});

/** `this.m()` in run of the class X, which has `members` too; `t` is run with c false and then true. */
const inClass = (
  members: string,
  body = 'const x = new X(); if (c) x.go(); x.run();',
  decls = '',
): readonly string[] => [
  "function other() { hit('other().'); }",
  decls,
  `class X { m() { hit('X#m().'); } ${members}`,
  '  run() {',
  '    this.m(); // here',
  '  }',
  '}',
  `function t(c) { ${body} }`,
];

describe('this.m(), where the class gives its `this` away (13Q2, 2)', () => {
  const EITHER = 'X#m(). | other().';
  const SET = 'function set(z) { z.m = other; }';
  type InClass = readonly [
    what: string,
    members: string,
    body?: string | undefined,
    decls?: string,
  ];
  const MAKE = 'const x = new X();';

  // 13.2.1, 10.2.1.2: `this` is the object the method is called on, and any name given it is that object too.
  it.each<InClass>([
    ['to an arrow', 'go() { const f = (z) => { z.m = other; }; f(this); }'],
    ['to a function of the module', 'go() { set(this); }', undefined, SET],
    ['in a literal', 'go() { const h = { y: this }; h.y.m = other; }'],
    ['in an array pattern', 'go() { const [y] = [this]; y.m = other; }'],
    ['by a method that returns it', 'me() { return this; } go() { this.me().m = other; }'],
    [
      'by a method called outside',
      'me() { return this; }',
      `${MAKE} if (c) x.me().m = other; x.run();`,
    ],
    [
      'in a variable of the module, written on by another function',
      'go() { y = this; }',
      `${MAKE} x.go(); if (c) w(); x.run();`,
      'let y; function w() { y.m = other; }',
    ],
    ['in an element', 'go() { list[0] = this; list[0].m = other; }', undefined, 'const list = [];'],
    [
      'in a list, by push',
      'go() { list.push(this); }',
      `${MAKE} if (c) x.go(); for (const y of list) y.m = other; x.run();`,
      'const list = [];',
    ],
    [
      'in a field of another object',
      'go() { reg.cur = this; }',
      `${MAKE} x.go(); if (c) reg.cur.m = other; x.run();`,
      'const reg = {};',
    ],
    [
      'through Object.assign',
      'go() { Object.assign(id(this), { m: other }); }',
      undefined,
      'const id = (v) => v;',
    ],
    ['in its constructor', 'constructor(c) { if (c) set(this); }', 'new X(c).run();', SET],
    [
      'to a constructor',
      'go() { new W(this); }',
      undefined,
      'class W { constructor(z) { z.m = other; } }',
    ],
    [
      'to a constructor that keeps it',
      'go() { new W(this).set(); }',
      undefined,
      'class W { constructor(z) { this.z = z; } set() { this.z.m = other; } }',
    ],
    [
      'to a function of an object',
      'go() { reg.add(this); }',
      undefined,
      'const reg = { add(z) { z.m = other; } };',
    ],
    [
      'as the `this` of a function, by call',
      'go() { put.call(this); }',
      undefined,
      'function put() { this.m = other; }',
    ],
    [
      'as the `this` of a function, by apply',
      'go() { put.apply(this, []); }',
      undefined,
      'function put() { this.m = other; }',
    ],
    [
      'as the `this` of a function, by bind',
      'go() { put.bind(this)(); }',
      undefined,
      'function put() { this.m = other; }',
    ],
  ])('%s: either', async (_what, members = '', body, decls) => {
    expect(await hereOf(inClass(members, body, decls), TWICE)).toEqual({
      runs: EITHER,
      answer: EITHER,
    });
  });

  // The object is written on outside the class.
  it.each<readonly [what: string, body: string, decls?: string]>([
    ['by its name', `${MAKE} if (c) x.m = other; x.run();`],
    [
      'through a literal that keeps it',
      'const h = { y: new X() }; if (c) h.y.m = other; h.y.run();',
    ],
    ['by a function it is given to', `${MAKE} if (c) set(x); x.run();`, SET],
    ['on its prototype', `${MAKE} if (c) X.prototype.m = other; x.run();`],
    ['on its prototype, by a function', `${MAKE} if (c) set(X.prototype); x.run();`, SET],
  ])('m of the object is written %s: either', async (_what, body, decls) => {
    expect(await hereOf(inClass('', body, decls), TWICE)).toEqual({ runs: EITHER, answer: EITHER });
  });

  it.each<InClass>([
    [
      'another name is written on it',
      'go() { set(this); }',
      undefined,
      'function set(z) { z.k = other; }',
    ],
    [
      'it is given away and nothing is written',
      'go() { list.push(this); }',
      undefined,
      'const list = [];',
    ],
    [
      'm is written on another object alone, and it stays in the class',
      '',
      'const y = {}; if (c) set(y); new X().run();',
      SET,
    ],
  ])('%s: its own', async (_what, members = '', body, decls) => {
    expect(await hereOf(inClass(members, body, decls), TWICE)).toEqual({
      runs: 'X#m().',
      answer: 'X#m().',
    });
  });

  // Wider than Node: once other code has `this`, a parameter that is written on may be it.
  it.each<InClass>([
    [
      'given to a function that writes m on another parameter',
      'go() { set({}, this); }',
      undefined,
      'function set(z, w) { z.m = other; }',
    ],
    [
      'given to a list, and m is written on another object',
      'go() { list.push(this); set({}); }',
      undefined,
      `const list = []; ${SET}`,
    ],
  ])('%s: either', async (_what, members = '', body, decls) => {
    expect(await hereOf(inClass(members, body, decls), TWICE)).toEqual({
      runs: 'X#m().',
      answer: EITHER,
    });
  });

  it('a function written there and then, by a function it is given to: either', async () => {
    const set = "function set(z) { z.m = () => { hit('set().z.m().'); }; }";
    const both = 'X#m(). | set().z.m().';
    expect(await hereOf(inClass('go() { set(this); }', undefined, set), TWICE)).toEqual({
      runs: both,
      answer: both,
    });
  });

  it('a value the file does not tell, written on the object by its name: refuses', async () => {
    const lines = inClass('', `${MAKE} if (c) x.m = q; x.run();`);
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'X#m().', answer: REFUSED });
  });

  // As on master: a name written on an object the file does not tell is told of no object literal that has it.
  it('an object that gives its `this` to a function that writes m on it: refuses', async () => {
    const lines = [
      "function other() { hit('other().'); }",
      SET,
      "const o = { m() { hit('o.m().'); }, go() { set(this); }, run() {",
      '  this.m(); // here',
      '} };',
      'function t(c) { if (c) o.go(); o.run(); }',
    ];
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'o.m(). | other().', answer: REFUSED });
  });

  it.each<readonly [what: string, lines: readonly string[], use: string, own: string]>([
    [
      'the class below gives it away',
      [
        SET,
        "class B { m() { hit('B#m().'); }",
        '  run() {',
        '    this.m(); // here',
        '  }',
        '}',
        'class X extends B { go() { set(this); } }',
        'function t(c) { const x = new X(); if (c) x.go(); x.run(); }',
      ],
      TWICE,
      'B#m().',
    ],
    [
      'the constructor of the base gives it away',
      [
        SET,
        'class B { constructor(c) { if (c) set(this); } }',
        "class X extends B { m() { hit('X#m().'); }",
        '  run() {',
        '    this.m(); // here',
        '  }',
        '}',
        'function t(c) { new X(c).run(); }',
      ],
      TWICE,
      'X#m().',
    ],
    [
      'm is the one of the base',
      [
        SET,
        "class B { m() { hit('B#m().'); } }",
        'class X extends B { go() { set(this); }',
        '  run() {',
        '    this.m(); // here',
        '  }',
        '}',
        'function t(c) { const x = new X(); if (c) x.go(); x.run(); }',
      ],
      TWICE,
      'B#m().',
    ],
    [
      'the class itself, in static methods',
      [
        SET,
        "class X { static m() { hit('X#m().'); } static go() { set(this); }",
        '  static run() {',
        '    this.m(); // here',
        '  }',
        '}',
        'function t(c) { if (c) X.go(); X.run(); }',
      ],
      TWICE,
      'X#m().',
    ],
    [
      'an object, by a name worked out',
      [
        "const o = { m() { hit('o.m().'); }, set(k) { this[k] = other; }, run() {",
        '  this.m(); // here',
        '} };',
        "function t(c) { if (c) o.set('m'); o.run(); }",
      ],
      TWICE,
      'o.m().',
    ],
  ])('%s: either', async (_what, lines, use, own) => {
    const both = `${own} | other().`;
    const all = ["function other() { hit('other().'); }", ...lines];
    expect(await hereOf(all, use)).toEqual({ runs: both, answer: both });
  });

  // As on master: the prototype of a function is not followed.
  it('a function with a prototype, which gives its `this` away: refuses', async () => {
    const lines = [
      "function other() { hit('other().'); }",
      SET,
      "function F() {} F.prototype.m = function () { hit('F.prototype.m().'); };",
      'F.prototype.go = function () { set(this); };',
      'F.prototype.run = function () {',
      '  this.m(); // here',
      '};',
      'function t(c) { const x = new F(); if (c) x.go(); x.run(); }',
    ];
    expect(await hereOf(lines, TWICE)).toEqual({
      runs: 'F.prototype.m(). | other().',
      answer: REFUSED,
    });
  });

  // Loop 13, decision 576: a class's own `this` is not followed to each `new` of it.
  it('x.m() outside the class: its own', async () => {
    const lines = [
      "function other() { hit('other().'); }",
      SET,
      "class X { m() { hit('X#m().'); } go() { set(this); } }",
      'function t() { const x = new X(); x.go(); const y = new X();',
      '  y.m(); // here',
      '}',
    ];
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'X#m().', answer: 'X#m().' });
  });
});

const borrowed = (body: string, decls = ''): readonly string[] => [
  "function other() { hit('other().'); }",
  "function other2() { hit('other2().'); }",
  "const o = { go() { hit('o.go().'); }, run() {",
  '  this.go(); // here',
  '}, me() { return this; } };',
  decls,
  `function t() { o.run(); ${body} }`,
];

describe('this.go(), in a method taken off its object (13Q2, 3)', () => {
  const BOTH = 'o.go(). | other().';
  type Borrowed = readonly [what: string, body: string, decls?: string];

  // 13.3.7.1, 10.2.1.2: a call runs the function with the object it is read from, or the one it is given.
  it.each<Borrowed>([
    ['by call', 'const w = { go: other }; o.run.call(w);'],
    ['by apply', 'const w = { go: other }; o.run.apply(w, []);'],
    ['by bind', 'const w = { go: other }; o.run.bind(w)();'],
    ['by Reflect.apply', 'const w = { go: other }; Reflect.apply(o.run, w, []);'],
    ['from a variable, by call', 'const w = { go: other }; const r = o.run; r.call(w);'],
    ['from a pattern, by call', 'const w = { go: other }; const { run } = o; run.call(w);'],
    ['into a literal', 'const w = { go: other, run: o.run }; w.run();'],
    ['into a frozen literal', 'const w = Object.freeze({ go: other, run: o.run }); w.run();'],
    ['by an assignment', 'const w = { go: other }; w.run = o.run; w.run();'],
    ['by a spread', 'const w = { ...o, go: other }; w.run();'],
    ['by Object.assign', 'const w = Object.assign({}, o, { go: other }); w.run();'],
    ['by Object.create', 'const w = Object.create(o); w.go = other; w.run();'],
    ['by __proto__', 'const w = { go: other, __proto__: o }; w.run();'],
    ['by Object.setPrototypeOf', 'const w = { go: other }; Object.setPrototypeOf(w, o); w.run();'],
    ['from an array', 'const l = [o.run]; const w = { go: other, r: l[0] }; w.r();'],
    [
      'by call, beside an object it never has',
      'const w = { go: other }; const v = { go: other2 }; o.run.call(w);',
    ],
    [
      'to an instance, by its constructor',
      'const w = new W(o.run); w.go = other; w.run();',
      'class W { constructor(r) { this.run = r; } }',
    ],
  ])('%s: the go of either object', async (_what, body = '', decls = '') => {
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs: BOTH, answer: BOTH });
  });

  it('to two objects: the go of each', async () => {
    const body =
      'const w = { go: other, run: o.run }; const v = { go: other2, run: w.run }; w.run(); v.run();';
    const all = 'o.go(). | other(). | other2().';
    expect(await hereOf(borrowed(body), 't();', 'go')).toEqual({ runs: all, answer: all });
  });

  it('to the prototype of a class: the go of the class too', async () => {
    const decls = "class W { go() { hit('W#go().'); } } W.prototype.run = o.run;";
    const both = 'W#go(). | o.go().';
    expect(await hereOf(borrowed('new W().run();', decls), 't();', 'go')).toEqual({
      runs: both,
      answer: both,
    });
  });

  it.each<Borrowed>([
    ['with o itself, by call', 'o.run.call(o);'],
    ['with o itself, by bind', 'o.run.bind(o)();'],
    ['not taken, but a function beside it, by call', 'const w = { go: other }; o.me.call(w);'],
    ['by an object with the same go', 'const w = { go: o.go, run: o.run }; w.run();'],
    // 13.3.6.1: calling undefined throws.
    ['by an object with no go', 'const w = { run: o.run }; try { w.run(); } catch {}'],
    ['by one that inherits go, by Object.create', 'const w = Object.create(o); w.run();'],
    ['by one that inherits go, by __proto__', 'const w = { __proto__: o }; w.run();'],
    [
      'by one that inherits go, by Object.setPrototypeOf',
      'const w = {}; Object.setPrototypeOf(w, o); w.run();',
    ],
  ])('run %s: the go of o', async (_what, body = '', decls = '') => {
    const own = 'o.go().';
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs: own, answer: own });
  });

  // Post-implementation: an object with no name of its own refused, though the file tells its go too (loop 13,
  // decision 502).
  it.each<Borrowed>([
    ['in a literal', '({ go: p.a, run: o.run }).run();'],
    ['in a literal it is called with', 'o.run.call({ go: p.a });'],
    ['in one of two literals', 'const w = id ? { go: p.a, run: o.run } : {}; w.run();'],
    ['by a variable', 'const f = p.a; o.run.call({ go: f });'],
    ['through another object', 'const m = { k: p.a }; o.run.call({ go: m.k });'],
    ['through a field', 'const m = { p }; o.run.call({ go: m.p.a });'],
  ])('by an object whose go is read %s: the go of either', async (_what, body = '') => {
    const decls = "const id = (v) => v; const p = { a() { hit('p.a().'); } };";
    const both = 'o.go(). | p.a().';
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs: both, answer: both });
  });
  it('by an object whose go the file does not tell: refuses', async () => {
    const lines = borrowed('const w = { go: outside, run: o.run }; w.run();');
    expect(await hereOf(lines, 't();', 'go')).toEqual({
      runs: 'o.go(). | outside().',
      answer: REFUSED,
    });
  });

  // As on master: w has a function of o, and which of them it runs is not followed.
  it('by none, but another object has a function beside it: refuses', async () => {
    const lines = borrowed('const w = { go: other, me: o.me }; w.me();');
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: 'o.go().', answer: REFUSED });
  });

  it('by an object the file does not tell: refuses', async () => {
    const lines = borrowed('h({ go: other });', 'const h = (w) => { o.run.call(w); };');
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: BOTH, answer: REFUSED });
  });

  it('a function an entry of a literal keeps, inherited by Object.create: that one', async () => {
    const lines = [
      'const cache = {',
      '  save: function () {',
      '    const me = this;',
      '    me.prune(); // here',
      '  },',
      "  prune: function () { hit('cache.prune().'); },",
      '};',
      'function make() { const obj = Object.create(cache); return obj; }',
    ];
    const own = 'cache.prune().';
    expect(await hereOf(lines, 'make().save();', 'prune')).toEqual({ runs: own, answer: own });
  });
});

// Each of these links the function of the class or object alone, where Node runs another one too: wrong, on
// master as well. A row that starts to answer both, or to refuse, is mended: move it to the rows above.
// Post-implementation: a row for each line of this unit whose loss no test above noticed.
describe('this.m(), where the class gives its `this` away, by other ways (13Q2, 2)', () => {
  const SET = 'function set(z) { z.m = other; }';
  const STATIC = [
    "class X { static m() { hit('X#m().'); }",
    '  static run() {',
    '    this.m(); // here',
    '  }',
    '}',
    'class D extends X {}',
    "function other() { hit('other().'); }",
  ];
  type Ways = readonly [what: string, lines: readonly string[], runs: string];

  it.each<Ways>([
    // 13.3.6.2: `this` of static code is the class it is called on.
    [
      'static code run on a class below, which is written on',
      [...STATIC, 'function t(c) { if (c) D.m = other; D.run(); }'],
      'X#m(). | other().',
    ],
    [
      'static code run on a class below, which is given away',
      [...STATIC, SET, 'function t(c) { if (c) set(D); D.run(); }'],
      'X#m(). | other().',
    ],
    [
      'the code of a class below',
      [
        ...inClass('', 'const x = new module.exports.D(); if (c) x.go(); x.run();'),
        'class D extends X { go() { const h = { y: this }; h.y.m = other; } }',
        'module.exports.D = D;',
      ],
      'X#m(). | other().',
    ],
    [
      'an ALIAS of `this`',
      inClass('go() { set(this); }', undefined, SET).map((line) =>
        line.replace('this.m();', 'const self = this; self.m();'),
      ),
      'X#m(). | other().',
    ],
    [
      'the `this` a callback is given',
      inClass('go() { [1].forEach(function () { this.m = other; }, this); }'),
      'X#m(). | other().',
    ],
    [
      'a name worked out, on another name for it',
      inClass('go() { const h = { y: this }; h.y[key] = other; }', undefined, "const key = 'm';"),
      'X#m(). | other().',
    ],
    [
      'module.exports, which a call gives',
      inClass(
        'me() { return this; }',
        'const x = new X(); module.exports = x.me(); if (c) module.exports.m = other; x.run();',
      ),
      'X#m(). | other().',
    ],
    // A call runs a function alone: any other value under a name worked out changes no answer (decision 514g).
    [
      'a value the file does not tell, under a name worked out',
      inClass('go() { const h = { y: this }; h.y[String(1)] = Math.random(); }'),
      'X#m().',
    ],
    [
      'an instance, under a name worked out',
      inClass('go() { const h = { y: this }; h.y[String(1)] = new Y(); }', undefined, 'class Y {}'),
      'X#m().',
    ],
    [
      'an object, under a name worked out',
      inClass('go() { const h = { y: this }; h.y[String(1)] = y; }', undefined, 'const y = {};'),
      'X#m().',
    ],
  ])('%s', async (_what, lines, runs) => {
    expect(await hereOf(lines, TWICE)).toEqual({ runs, answer: runs });
  });

  // The graph has no METHOD for a function stored on a `this` that may be any (loop 13, decision 516b).
  it('a function that stores another on its `this`: refuses', async () => {
    const put = "function put() { this.m = () => { hit('new'); }; }";
    const lines = inClass('go() { put.call(this); }', undefined, put);
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'X#m(). | new', answer: REFUSED });
  });

  // A name of a class in a function has no owner of its own here.
  it('a class in a function: refuses', async () => {
    const lines = [
      'function t() {',
      ...inClass('go() { set(this); }', '', SET).slice(0, -1),
      '  const x = new X(); x.go(); x.run();',
      '}',
    ];
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'other().', answer: REFUSED });
  });
});

describe('m of a function, a class or an object, by other ways (13Q2, 1)', () => {
  type Ways = readonly [
    what: string,
    name: string,
    decls: readonly string[],
    body: string,
    runs: string,
  ];

  it.each<Ways>([
    [
      'a name of module.exports',
      'K',
      [],
      'module.exports.x = K; if (c) module.exports.x.m = other;',
      'K#m(). | other().',
    ],
    ['a number below zero', 'o', [], 'if (c) o[-1] = other;', 'o.m().'],
    [
      'a name worked out, by a function read out of an array',
      'K',
      ['const l = [function (k, v) { this[k] = v; }];'],
      "const h = { f: g, put: l[0] }; h.put('f', K); if (c) h.f.m = other;",
      'K#m(). | other().',
    ],
    [
      'module.exports in a variable',
      'K',
      [],
      'const e = module.exports; e.x = K; if (c) e.x.m = other;',
      'K#m(). | other().',
    ],
    [
      'a variable named module',
      'K',
      [],
      'const module = { exports: K }; if (c) module.exports.m = other;',
      'K#m(). | other().',
    ],
    // 7.1.19: only a number or a symbol is no name that `o.m` reads.
    [
      'typeof under a name worked out',
      'e.string',
      ["const l = { m() { hit('l.m().'); } };"],
      "const e = { string: l }; if (c) e[typeof ''] = o;",
      'l.m(). | o.m().',
    ],
    [
      'a variable that held a symbol',
      'e.f',
      ["const l = { m() { hit('l.m().'); } };"],
      "let s = Symbol('f'); if (c) s = 'f'; const e = { f: l }; e[s] = o;",
      'l.m(). | o.m().',
    ],
    [
      'a value nothing tells, under a name worked out that is another',
      'K',
      [],
      "if (c) K[id('k')] = outside;",
      'K#m().',
    ],
    // What is written on the class itself is on no instance, and the other way round.
    [
      'a name worked out of the prototype',
      'K',
      ["const key = 'm';"],
      'K.prototype[key] = other;',
      'K#m().',
    ],
    // 20.1.2.1: every name of the source; the graph has a METHOD for the function there.
    [
      'Object.assign with a method',
      'K',
      [],
      "const n = () => K; if (c) Object.assign(n(), { m() { hit('new.m().'); } });",
      'K#m(). | new.m().',
    ],
    // `this` of a function of a prototype is an instance, whoever has the class.
    [
      'a function of a prototype, that writes on `this`',
      'K',
      [],
      'X.prototype.put = function () { this.m = other; }; new X().put(); module.exports.K = K;',
      'K#m().',
    ],
    [
      'a function that is given an object, and stores on a field of it',
      'k',
      ["function put() { this.k.m = () => { hit('new.k.m().'); }; }"],
      'const k = new X(); if (c) put.call({ k });',
      'X#m(). | new.k.m().',
    ],
  ])('%s', async (_what, name, decls, body, runs) => {
    expect(await hereOf(callOf(decls, body, name), TWICE)).toEqual({ runs, answer: runs });
  });

  it('e.f.m(), f a function: what the function has under m', async () => {
    const lines = callOf([], 'const e = { f: g };', 'e.f');
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'g.m().', answer: 'g.m().' });
  });

  // What d.k.h is, the file does not tell: it may be g.
  it('e.f.m(), f a function, where m is written on what the file does not tell: refuses', async () => {
    const lines = callOf(
      [],
      'const e = { f: g }; const d = {}; try { d.k.h.m = other; } catch {}',
      'e.f',
    );
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'g.m().', answer: REFUSED });
  });

  // One write is on an object the file tells, the other on one it does not: m is not told for x.
  it('x.m(), where one of two writes is traced: refuses', async () => {
    const body =
      'const x = new X(); const e = { f: o }; e.f.m = other; const n = () => (0, x); n().m = other;';
    const lines = callOf([], body, 'x');
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'other().', answer: REFUSED });
  });

  it('K.m(), where m is written on a field that holds what a native call gives: either', async () => {
    const holder = 'class C { constructor(v) { this.f = v; } set() { this.f.m = other; } }';
    const lines = callOf([holder], 'const s = new C([K].at(0)); if (c) s.set();', 'K');
    const both = 'K#m(). | other().';
    expect(await hereOf(lines, TWICE)).toEqual({ runs: both, answer: both });
  });

  it('a private field, by a function read out of an array: either', async () => {
    const lines = [
      "function g() {} g.m = () => { hit('g.m().'); };",
      "function other() { hit('other().'); }",
      "class K { static m() { hit('K#m().'); } }",
      'class X { #f = g; go() {',
      '  const l = [function () { this.#f = K; }]; this.put = l[0]; this.put(); this.#f.m = other;',
      '} }',
      'function t(c) { if (c) new X().go();',
      '  K.m(); // here',
      '}',
    ];
    const both = 'K#m(). | other().';
    expect(await hereOf(lines, TWICE)).toEqual({ runs: both, answer: both });
  });
});

describe('this.go(), in a method taken off its object, by other ways (13Q2, 3)', () => {
  const OWN = 'o.go().';
  const BOTH = 'o.go(). | other().';
  const ID = 'const id = (v) => v;';
  type Ways = readonly [what: string, body: string, decls: string, runs: string];

  it.each<Ways>([
    [
      'a function given to a variable later',
      'o.run.call({ go: f });',
      "let f; f = () => { hit('new.f().'); };",
      'new.f(). | o.go().',
    ],
    ['call with nothing', 'try { o.run.call(); } catch {}', '', OWN],
    // 20.2.3.2: a bound function runs with the `this` it was bound to, whoever keeps it.
    [
      'bound, kept by another object',
      'const w = { go: other }; const v = { go: other2, run: o.run.bind(w) }; v.run();',
      '',
      BOTH,
    ],
    [
      'bound, called with another object',
      'const w = { go: other }; const f = o.run.bind(w); f.call({ go: other2 });',
      '',
      BOTH,
    ],
    [
      'a function a call hands back, called with an object',
      'const f = id(o.run); f.call({ go: other });',
      ID,
      BOTH,
    ],
    // The constructor drops it, so no object has it.
    [
      'given to a constructor that keeps nothing',
      'new W(o.run).go();',
      'class W { constructor(r) { this.k = 1; } go() {} }',
      OWN,
    ],
    [
      'kept by a constructor, off an object a call gives',
      'new W((() => o)().run).run();',
      "class W { constructor(r) { this.run = r; } go() { hit('W#go().'); } }",
      'W#go(). | o.go().',
    ],
    [
      'by an object made from one that has it from a call',
      'const v = { run: (() => o.run)() }; const w = Object.create(v); w.go = other; w.run();',
      '',
      BOTH,
    ],
    [
      'by an object made from what a method gives',
      'const v = o.me(); const w = Object.create(v); w.go = other; w.run();',
      '',
      BOTH,
    ],
    [
      'by Object.assign of the method',
      'const w = { go: other }; Object.assign(w, { run: o.run }); w.run();',
      '',
      BOTH,
    ],
    [
      'by Object.assign of the object',
      'const w = {}; Object.assign(w, o, { go: other }); w.run();',
      '',
      BOTH,
    ],
    [
      'beside a call of Object that keeps nothing',
      'Object.is(w, o); o.run.call(w);',
      'const w = { go: other };',
      BOTH,
    ],
  ])('%s', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs, answer: runs });
  });

  it.each<Ways>([
    // An accessor gives what the file does not tell.
    [
      'by an object whose go is an accessor',
      '({ get go() { return other; }, run: o.run }).run();',
      '',
      BOTH,
    ],
    // Whoever has start may call it with any object.
    [
      'by a function other code has, on its own `this`',
      'start.call({ go: other });',
      'function start() { o.run.call(this); } module.exports.start = start;',
      BOTH,
    ],
    // What the other function copies is not followed.
    [
      'beside a function that copies one object to another',
      'const w = { go: other }; mix(w, o); w.run(); o.run.call({ go: other2 });',
      'function mix(a, b) { for (const k in b) if (!(k in a)) a[k] = b[k]; }',
      `${BOTH} | other2().`,
    ],
  ])('%s: refuses', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs, answer: REFUSED });
  });

  // Wider than Node: the name worked out may be another one.
  it('by an object with a go worked out beside its own: either', async () => {
    const body = "const w = id ? { go: other2, run: o.run } : {}; w[id('go')] = other; w.run();";
    expect(await hereOf(borrowed(body, ID), 't();', 'go')).toEqual({
      runs: BOTH,
      answer: `${BOTH} | other2().`,
    });
  });

  it('called before and after a function inside', async () => {
    const lines = borrowed('o.run.call({ go: other });').map((line) =>
      line.replace('this.go();', 'const f = function () {}; this.go(); f();'),
    );
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: BOTH, answer: BOTH });
  });

  // 10.1.6.3: a property descriptor is read, and never the `this` of a function in it.
  it('in a getter that a descriptor holds: its own object', async () => {
    const lines = [
      "function other() { hit('other().'); }",
      'const r = { get() {',
      '  this.set(); // here',
      "}, set() { hit('r.set().'); } };",
      "function t() { r.get(); Object.defineProperty({}, 'z', { get: r.get, set: other }); }",
    ];
    expect(await hereOf(lines, 't();', 'set')).toEqual({ runs: 'r.set().', answer: 'r.set().' });
  });

  // 10.1.6.3: `get` is a name of the descriptor, and none that the object is given.
  it.each<readonly [what: string, define: string]>([
    ['Object.defineProperty', 'Object.defineProperty(on, name, { get: getter });'],
    ['Reflect.defineProperty', 'Reflect.defineProperty(on, name, { get: getter });'],
    ['Reflect.set', 'Reflect.set(on, name, { get: getter });'],
  ])('beside %s with a name the file does not tell: its own object', async (_what, define) => {
    const lines = [
      'const o = Object.create(q() || {});',
      "o.get = () => { hit('o.get().'); };",
      'o.run = function () {',
      '  this.get(); // here',
      '};',
      `function define(on, name, getter) { ${define} }`,
      "define(o, 'k', () => {});",
      'module.exports = o;',
      'function t() { o.run(); }',
    ];
    const own = 'o.get().';
    expect(await hereOf(lines, 't();', 'get')).toEqual({ runs: own, answer: own });
  });

  it('in the object a constructor function is given as its prototype: as if no object borrowed it', async () => {
    const lines = [
      'const F = module.exports = function () {};',
      'F.prototype = {',
      "  go() { hit('F.prototype.go().'); },",
      '  run() {',
      '    this.go(); // here',
      '  },',
      '};',
      'function t() { new F().run(); }',
    ];
    const own = 'F.prototype.go().';
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: own, answer: own });
  });
});

describe('this.go(), on an object that has names the file does not tell (13Q2, 3)', () => {
  const BOTH = 'o.go(). | other().';
  type Ways = readonly [what: string, body: string, decls: string, runs: string];
  const D = [
    'const id = (v) => v; const l = [{ go: other2 }];',
    'const d = { go: { value: other2, configurable: true, writable: true } };',
  ].join(' ');
  const W = 'const w = { go: other, run: o.run };';
  const THREE = `${BOTH} | other2().`;
  const OF_O = 'o.go().';

  // Each gives w another go, or may: to name o's and w's alone would leave out what runs.
  it.each<Ways>([
    [
      'copied after',
      'const w = { go: other, run: o.run, ...l[0] }; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    ['copied by Object.assign', `${W} w.run(); Object.assign(w, l[0]); w.run();`, '', THREE],
    ['copied to one called on', 'o.run.call({ go: other, ...l[0] });', '', `${OF_O} | other2().`],
    [
      'copied one by one',
      `${W} w.run(); for (const k in l[0]) w[k] = l[0][k]; w.run();`,
      '',
      THREE,
    ],
    [
      'copied from one that has them',
      'const v = { go: other, ...l[0] }; const w = { ...v, run: o.run }; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    ['defined by descriptors', `${W} w.run(); Object.defineProperties(w, d); w.run();`, '', THREE],
    [
      'defined under a name worked out',
      `${W} w.run(); Object.defineProperty(w, id('go'), d.go); w.run();`,
      '',
      THREE,
    ],
    ['made with descriptors', 'Object.create(o, d).run();', '', `${OF_O} | other2().`],
    [
      'made with descriptors written there',
      `${W} w.run(); Object.create(w, { go: { value: other2 } }).run();`,
      '',
      THREE,
    ],
    // These have no go that the file tells, beside a w that has.
    [
      'an instance given descriptors',
      `${W} w.run(); const x = new B(); Object.defineProperties(x, d); x.run();`,
      'class B {} B.prototype.run = o.run;',
      THREE,
    ],
    ['a prototype', `${W} w.run(); ({ __proto__: l[0], run: o.run }).run();`, '', THREE],
    ['the prototype of one called on', `${W} w.run(); o.run.call({ __proto__: l[0] });`, '', THREE],
    [
      'a class the file does not declare',
      `${W} w.run(); const x = new E(); x.run = o.run; x.run();`,
      'const E = [class { go() { other2(); } }][0];',
      THREE,
    ],
    [
      'a base the file does not declare',
      `${W} w.run(); const x = new B(); x.run = o.run; x.run();`,
      'const E = [class { go() { other2(); } }][0]; class B extends E {}',
      THREE,
    ],
    ['an heir', `${W} w.run(); Object.setPrototypeOf(l[0], w); l[0].run();`, '', THREE],
    [
      'an heir of one with no go',
      `${W} w.run(); const v = { run: o.run }; Object.setPrototypeOf(l[0], v); l[0].run();`,
      '',
      THREE,
    ],
    [
      'copied from a literal that copies them',
      'const w = { ...{ go: other, ...l[0] }, run: o.run }; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    [
      'copied from the `this` of a function',
      'put.call(l[0]);',
      'function put() { const w = { go: other, run: o.run, ...this }; w.run(); }',
      `${OF_O} | other2().`,
    ],
    [
      'the `this` of a function that other code calls, as a prototype',
      'globalThis.reg(put); o.run.call({ go: other });',
      'globalThis.reg = (f) => f.call(l[0]); function put() { const w = Object.create(this); w.run = o.run; w.run(); }',
      THREE,
    ],
    [
      'stored on what a caller gives',
      `${W} w.run(); put({ go: other2 });`,
      'function put(p) { p.run = o.run; p.run(); }',
      THREE,
    ],
    [
      'copied to what a caller gives',
      `${W} w.run(); put({ go: other2 });`,
      'function put(p) { Object.assign(p, { run: o.run }); p.run(); }',
      THREE,
    ],
    [
      'filled by a function that copies',
      `${W} w.run(); const v = { run: o.run }; fill(v, { go: other2 }); v.run();`,
      'function fill(p, q) { for (const k in q) p[k] = q[k]; }',
      THREE,
    ],
    // Its own go may not be there when run is called, and then the prototype's runs.
    [
      'a prototype, under a go written on a condition',
      'const w = Object.create(l[0]); if (id(false)) w.go = other; w.run = o.run; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    [
      'a prototype, under a go that a method not called writes',
      'const w = { __proto__: l[0], run: o.run, two() { this.go = other; } }; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    [
      'a prototype, under a go that is deleted',
      'const w = { __proto__: l[0], go: other, run: o.run }; delete w.go; w.run();',
      '',
      `${OF_O} | other2().`,
    ],
    [
      'a prototype, under a go deleted by a name worked out',
      "const w = { __proto__: l[0], go: other, run: o.run }; delete w[id('go')]; w.run();",
      '',
      `${OF_O} | other2().`,
    ],
    // 10.4.6.13: a Proxy of a function is one a call runs, and nothing tells of what.
    [
      'a Proxy under a name worked out, on an object no variable names',
      "({ go: other, run: o.run, [id('go')]: new Proxy(other2, {}) }).run();",
      '',
      `${OF_O} | other2().`,
    ],
    // l[0] has o's run from the prototype of its prototype, and a go of its own.
    [
      'an instance that is the prototype of what the file does not tell',
      'C.prototype.run = o.run; const v = new C(); v.run(); Object.setPrototypeOf(l[0], v); l[0].run();',
      "class C { go() { hit('C#go().'); } }",
      `C#go(). | ${OF_O} | other2().`,
    ],
    // 23.1.3.15: with a third argument too, forEach gives v as `this`. That is not read, but v's go is.
    [
      'a class itself, beside a go written on a function that a copy is made onto',
      'C.run = o.run; C.run(); const v = () => {}; Object.assign(v, { zz() {} }, p); v.go = other2; [1].forEach(o.run, v, 1);',
      "class C { static go() { hit('C#go().'); } } const p = { yy() {} };",
      `C#go(). | ${OF_O} | other2().`,
    ],
    [
      'a prototype read from a field that a class prototype is given',
      `${W} w.run(); class C {} set(C.prototype); const v = { run: o.run }; Object.setPrototypeOf(v, new C().h); v.run();`,
      'function set(p) { p.h = l[0]; }',
      THREE,
    ],
    // No METHOD is made for a function under a name worked out.
    [
      'a function that calls on its `this`, under a name worked out',
      `${W} w.run(); const v = { run: o.run, zz() { hit('v.zz().'); } }; v[id('go')] = function () { this.zz(); }; v.run();`,
      '',
      `${BOTH} | v.zz().`,
    ],
    [
      'an arrow under a name worked out',
      `${W} w.run(); const v = { run: o.run }; v[id('go')] = () => { hit('inline'); }; v.run();`,
      '',
      `inline | ${BOTH}`,
    ],
    [
      'a function under a name worked out',
      `${W} w.run(); ({ run: o.run, [id('go')]: function () { hit('inline'); } }).run();`,
      '',
      `inline | ${BOTH}`,
    ],
    [
      'a method under a name worked out',
      `${W} w.run(); ({ run: o.run, [id('go')]() { hit('inline'); } }).run();`,
      '',
      `inline | ${BOTH}`,
    ],
    [
      'a method under a name worked out, copied',
      `${W} w.run(); const v = Object.create(o); Object.assign(v, { [id('go')]() { hit('inline'); } }); v.run();`,
      '',
      `inline | ${BOTH}`,
    ],
    [
      'a bound function under a name worked out',
      `${W} w.run(); ({ run: o.run, [id('go')]: other2.bind(null) }).run();`,
      '',
      THREE,
    ],
  ])('%s: refuses', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, `${D} ${decls}`), 't();', 'go')).toEqual({
      runs,
      answer: REFUSED,
    });
  });

  // o alone is a known limit (below); beside w, which master refuses, o's go is told no more than w's.
  it.each<readonly [what: string, body: string, runs: string]>([
    [
      'an arrow under a name worked out',
      "o[id('go')] = () => { hit('inline'); };",
      `inline | ${BOTH}`,
    ],
    ['a value the file does not tell, under a name worked out', "o[id('go')] = l[0].go;", THREE],
    ['names copied one by one', 'for (const k in l[0]) o[k] = l[0][k];', THREE],
    ['names defined by descriptors', 'Object.defineProperties(o, d);', THREE],
    ['names copied through a field', 'const h = { f: o }; Object.assign(h.f, l[0]);', THREE],
  ])('o given %s, beside w: refuses', async (_what, body, runs) => {
    expect(await hereOf(borrowed(`${W} w.run(); ${body} o.run();`, D), 't();', 'go')).toEqual({
      runs,
      answer: REFUSED,
    });
  });

  // What no such name can hide.
  it.each<Ways>([
    [
      'copied before its own go',
      'const w = { ...l[0], go: other, run: o.run }; w.run();',
      '',
      BOTH,
    ],
    [
      'its own go, over a prototype',
      'const w = Object.create(l[0]); w.go = other; w.run = o.run; w.run();',
      '',
      BOTH,
    ],
    [
      'an instance as its prototype, beside a helper that writes names on what it is given',
      'const w = { __proto__: new C(), run: o.run }; w.run();',
      "class C { go() { hit('C#go().'); } } function fill(p, q) { for (const k in q) p[k] = q[k]; }",
      `C#go(). | ${OF_O}`,
    ],
    // express, lib/response.js.
    [
      'its own go, one of two names a statement writes, over a prototype',
      'const w = Object.create(l[0]); w.a = w.go = other; w.run = o.run; w.run();',
      '',
      BOTH,
    ],
    [
      'its own go in the literal, over a prototype',
      'const w = { __proto__: l[0], go: other, run: o.run }; w.run();',
      '',
      BOTH,
    ],
    [
      'a go that a method writes',
      `${W} w.run(); const v = { run: o.run, set() { this.go = other2; } }; v.set(); v.run();`,
      '',
      THREE,
    ],
    // 23.1.3.15: the second argument is the `this` of the first.
    [
      'run by forEach with a `this`',
      `${W} w.run(); [1].forEach(o.run, { go: other2 });`,
      '',
      THREE,
    ],
    ['run by some with a `this`', `${W} w.run(); [1].some(o.run, { go: other2 });`, '', THREE],
    [
      'run by call of call',
      `${W} w.run(); Function.prototype.call.call(o.run, { go: other2 });`,
      '',
      THREE,
    ],
    [
      'run by call of its apply',
      `${W} w.run(); o.run.apply.call(o.run, { go: other2 }, []);`,
      '',
      THREE,
    ],
    [
      'a function under a name worked out alone, beside another',
      `${W} w.run(); ({ run: o.run, [id('go')]: other2 }).run();`,
      '',
      THREE,
    ],
    // express, lib/application.js: `this.settings` may inherit from the app, or from an object that has no run.
    [
      'a prototype of one that has run from another alone',
      `${W} w.run(); const v = Object.create(w); v.k = {}; Object.setPrototypeOf(v.k, l[0]); v.run();`,
      '',
      BOTH,
    ],
    [
      'another prototype, for one that has run from the first alone',
      'const w = Object.create(o); w.run(); Object.setPrototypeOf(w, l[0]); try { w.run(); } catch {}',
      '',
      OF_O,
    ],
    [
      'a class the file does not declare, with no go',
      'const x = new E(); x.run = o.run; try { x.run(); } catch {}',
      'const E = [class {}][0];',
      OF_O,
    ],
    [
      'an object under a name worked out',
      `${W} w.run(); try { ({ run: o.run, [id('k')]: { a: 1 } }).run(); } catch {}`,
      '',
      BOTH,
    ],
    [
      'a method under a symbol',
      `${W} w.run(); try { ({ run: o.run, [Symbol.iterator]() { hit('iterator'); } }).run(); } catch {}`,
      '',
      BOTH,
    ],
    [
      'two objects copied to each other',
      'const v = { go: other }; const w = { run: o.run }; Object.assign(v, w); Object.assign(w, v); w.run();',
      '',
      BOTH,
    ],
    // flat-cache, src/cache.js: other code has o, so what a caller gives may be o's run.
    [
      'an object that may have run, and is given no go',
      `${W} w.run(); globalThis.reg?.(o); const v = { ...l[0] }; v.k = l[0].f;`,
      '',
      BOTH,
    ],
  ])('%s: each that may run', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, `${D} ${decls}`), 't();', 'go')).toEqual({
      runs,
      answer: runs,
    });
  });
});

describe('this.go(), in a method that a class keeps (13Q2, 3)', () => {
  const BOTH = 'o.go(). | other().';
  type Ways = readonly [what: string, body: string, decls: string, runs: string];
  const PROTO = 'class B {} B.prototype.go = other; B.prototype.run = o.run;';
  const METHOD = "class B { go() { hit('B#go().'); } } B.prototype.run = o.run;";
  const STATIC = "class B { static go() { hit('B#go().'); } } B.run = o.run;";
  const OF_O = 'o.go().';

  it.each<Ways>([
    ['an instance', 'new B().run();', PROTO, BOTH],
    ['an instance of a class with go', 'new B().run();', METHOD, `B#go(). | ${OF_O}`],
    [
      'an instance given its own go',
      'const w = new B(); w.run(); w.go = other2; w.run();',
      PROTO,
      `${BOTH} | other2().`,
    ],
    [
      'an instance given its own go through a field',
      'const w = new B(); w.run(); const h = { y: w }; h.y.go = other2; w.run();',
      METHOD,
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'an instance given its own go under a name worked out',
      "const w = new B(); w.run(); w[id('go')] = other2; w.run();",
      `${PROTO} const id = (v) => v;`,
      `${BOTH} | other2().`,
    ],
    [
      'an instance of a class below',
      'new B().run(); new D().run();',
      `${METHOD} class D extends B { go() { hit('D#go().'); } }`,
      `B#go(). | D#go(). | ${OF_O}`,
    ],
    [
      'an instance of a class below, by its prototype',
      'new B().run(); new D().run();',
      `${METHOD} class D extends B {} D.prototype.go = other2;`,
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'an object made from an instance',
      'const w = new B(); w.run(); const v = Object.create(w); v.go = other2; v.run();',
      METHOD,
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'an instance that has its own run and go',
      'const w = new B(); w.run(); w.go = other2; w.run();',
      "class B { run = o.run; go() { hit('B#go().'); } }",
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'an object whose prototype is an instance',
      'const w = { __proto__: new B(), run: o.run }; w.run();',
      "class B { go() { hit('B#go().'); } }",
      `B#go(). | ${OF_O}`,
    ],
    [
      'an object two prototypes above which is an instance',
      'const w = Object.create(Object.create(new B())); w.run = o.run; w.run();',
      "class B { go() { hit('B#go().'); } }",
      `B#go(). | ${OF_O}`,
    ],
    [
      'an instance of a class whose base has go, by its prototype',
      'new D().run();',
      'class B {} B.prototype.go = other; class D extends B {} D.prototype.run = o.run;',
      BOTH,
    ],
    [
      'a class whose base is given go',
      'D.run();',
      'class B {} B.go = other; class D extends B {} D.run = o.run;',
      BOTH,
    ],
    ['the class itself', 'B.run();', STATIC, `B#go(). | ${OF_O}`],
    [
      'the class itself, before its go is replaced',
      'B.run(); B.go = other2; B.run();',
      STATIC,
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'the class itself, before its go is replaced through a field',
      'const h = { B }; B.run(); h.B.go = other2; B.run();',
      STATIC,
      `B#go(). | ${OF_O} | other2().`,
    ],
    [
      'a class below itself',
      'B.run(); D.run();',
      `${STATIC} class D extends B { static go() { hit('D#go().'); } }`,
      `B#go(). | D#go(). | ${OF_O}`,
    ],
  ])('%s: each that may run', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs, answer: runs });
  });

  // The call throws on each: o's own go is the one that runs.
  it.each<readonly [what: string, body: string, decls: string]>([
    ['with no go', 'new B().run();', 'class B {} B.prototype.run = o.run;'],
    ['whose go is static', 'new B().run();', STATIC.replace('B.run', 'B.prototype.run')],
    ['itself, whose go is not static', 'B.run();', METHOD.replace('B.prototype.run', 'B.run')],
    ['itself, whose prototype has go', 'B.run();', PROTO.replace('B.prototype.run', 'B.run')],
    [
      'below one with no go',
      'new D().run();',
      'class B {} B.prototype.run = o.run; class D extends B {}',
    ],
  ])('a class %s: the go of o', async (_what, body, decls) => {
    expect(await hereOf(borrowed(`try { ${body} } catch {}`, decls), 't();', 'go')).toEqual({
      runs: OF_O,
      answer: OF_O,
    });
  });
});

describe('beside other code that copies or keeps (13Q2)', () => {
  const BOTH = 'o.go(). | other().';
  type Ways = readonly [what: string, body: string, decls: string, runs: string];
  const MIX = 'function mix(a, b) { for (const k in b) a[k] = b[k]; }';

  it.each<Ways>([
    ['a literal', 'mix({}, o); o.run.call({ go: other });', MIX, BOTH],
    ['what a call gives', 'mix(q() || {}, o); o.run.call({ go: other });', MIX, BOTH],
  ])('o copied to %s: this.go() is each that may run', async (_what, body, decls, runs) => {
    expect(await hereOf(borrowed(body, decls), 't();', 'go')).toEqual({ runs, answer: runs });
  });

  it('run on an object that is then copied: this.go() is each that may run', async () => {
    const body = 'const w = { run: (() => o)().run }; const v = { ...w, go: other }; v.run();';
    expect(await hereOf(borrowed(body), 't();', 'go')).toEqual({ runs: BOTH, answer: BOTH });
  });

  it('run stored on what a caller gives, which has a go: refuses', async () => {
    const lines = borrowed(
      'put({ f: { go: other } });',
      'function put(p) { p.f.run = o.run; p.f.run(); }',
    ).map((line) => line.replace(', me() { return this; }', ''));
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: BOTH, answer: REFUSED });
  });

  // express, lib/application.js: the value may be another function, and a file does this on many objects.
  it('what may be run, stored on what a caller gives: the go of o', async () => {
    const lines = borrowed('put({});', 'function put(p, f) { p.k = f || o.run; }');
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: 'o.go().', answer: 'o.go().' });
  });

  it('a field written on an element that is the object it is read off: refuses', async () => {
    const lines = callOf(
      [],
      'const x = new X(); const l = [x]; if (c) l[0].f = { m: other }; const r = c ? x.f : x;',
      'r',
    );
    expect(await hereOf(lines, TWICE)).toEqual({ runs: 'X#m(). | other().', answer: REFUSED });
  });

  it('a static method that keeps its `this`, called on o, which is then written on: refuses', async () => {
    const lines = callOf(
      ['class L { static s() { h.f = this; } }', 'const h = {};'],
      'L.s.call(o); h.f.m = other;',
      'o',
    );
    expect(await hereOf(lines, 't();')).toEqual({ runs: 'other().', answer: REFUSED });
  });

  it('a name read off an object that another was copied to: refuses', async () => {
    const lines = [
      "const w = { k: { go() { hit('w.k.go().'); } }, go() { hit('w.go().'); } };",
      "const o = { a: { go() { hit('o.a.go().'); } } };",
      MIX,
      'mix(o, w);',
      'function t() {',
      '  o.k.go(); // here',
      '}',
    ];
    expect(await hereOf(lines, 't();', 'go')).toEqual({ runs: 'w.k.go().', answer: REFUSED });
  });
});

describe('what `this` gives away, one step after another (13Q2)', () => {
  // 15.7.14: only the code of C names #f, and z of `set` is the object `go` is called on.
  it('a private name that a static method writes on its `this`: X is one that has m written', async () => {
    const lines = [
      ...CLASSES,
      'class C { #f; static set(z, v) { z.#f = v; } go() { C.set(this, X); this.#f.m = other; } }',
      'function t() { new C().go(); }',
      'function call() {',
      '  X.m(); // here',
      '}',
    ].map((line) => line.replace('class X { m()', 'class X { static m()'));
    const runs = 'X#m(). | other().';
    expect(await hereOf(lines, 'call(); t(); call();')).toEqual({ runs, answer: runs });
  });

  // put runs with w1, then w2, then w3: each is made from what the call before it stored.
  it('objects made from what `this` had: m written on the last is one that runs', async () => {
    const lines = [
      ...CLASSES,
      'const o = { go() {}, run() { this.go(); } }, s = {}, h = {}; let w1, w2, w3;',
      'class C {}',
      'C.prototype.put = put;',
      'function put() { s.k = this.g; s.j = this.j; s.z = this; }',
      'function one() { w1 = Object.create(h.p); w1.g = new C(); }',
      'function first() { h.p = new C(); }',
      'function two() { w2 = Object.create(s.k2); w2.j = new C(); }',
      'function three() { w3 = Object.create(s.j2); w3.g = X; }',
      'function link() { s.k2 = s.k; s.j2 = s.j; }',
      'function t() {',
      '  first(); one(); w1.put(); link(); two(); w2.put(); link(); three(); w3.put();',
      '  s.k.m = other;',
      '}',
      'function call() {',
      '  X.m(); // here',
      '}',
    ].map((line) => line.replace('class X { m()', 'class X { static m()'));
    const runs = 'X#m(). | other().';
    expect(await hereOf(lines, 'call(); t(); call();')).toEqual({ runs, answer: runs });
  });

  // w is made from l[0], and put runs with l[1].
  it('an object with a prototype the file does not tell is not every object it does not tell', async () => {
    const lines = [
      ...CLASSES,
      'const l = [{}, {}], s = {};',
      'function put() { s.j = this.g; s.z = this; }',
      'function t() {',
      '  const w = Object.create(l[0]); w.g = X; l[1].g = {}; put.call(l[1]); s.j.m = other;',
      '}',
      'function call() {',
      '  X.m(); // here',
      '}',
    ].map((line) => line.replace('class X { m()', 'class X { static m()'));
    const runs = 'X#m().';
    expect(await hereOf(lines, 't(); call();')).toEqual({ runs, answer: runs });
  });
});

describe('known limits: a write that is not read (13Q2)', () => {
  it.each<readonly [what: string, lines: readonly string[], runs: string]>([
    // Loop 13, decision 514g: neither the object nor the value is told, and any `z.m = v` of a file would refuse
    // every m of it.
    [
      'a value the file does not tell, on what a call hands back',
      callOf([], 'const n = () => K; if (c) n().m = outside;', 'K'),
      'K#m(). | outside().',
    ],
    [
      'a value the file does not tell, by a function `this` is given to',
      inClass('go() { set(this); }', undefined, 'function set(z) { z.m = outside; }'),
      'X#m(). | outside().',
    ],
    [
      'a value the file does not tell, under a name worked out',
      callOf(["const key = 'm';"], 'if (c) o[key] = outside;', 'o'),
      'o.m(). | outside().',
    ],
    // The graph has no METHOD for the function, so there is nothing to link.
    [
      'a function written there and then, under a name worked out',
      callOf(["const key = 'm';"], "if (c) o[key] = () => { hit('this one'); };", 'o'),
      'o.m(). | this one',
    ],
    [
      'a name worked out, on what a call hands back',
      callOf(["const key = 'm';"], 'const n = () => K; if (c) n()[key] = other;', 'K'),
      'K#m(). | other().',
    ],
    [
      'Object.defineProperty with a name worked out',
      callOf(["const key = 'm';"], 'if (c) Object.defineProperty(o, key, { value: other });', 'o'),
      'o.m(). | other().',
    ],
    [
      'a name worked out, on the `this` of a class',
      inClass('set(k) { this[k] = other; }', "const x = new X(); if (c) x.set('m'); x.run();"),
      'X#m(). | other().',
    ],
    [
      'a name worked out, on the prototype of a class whose base has m',
      callOf(
        ['class D extends X {}', "const key = 'm';"],
        'const d = new D(); if (c) D.prototype[key] = other;',
        'd',
      ),
      'X#m(). | other().',
    ],
    [
      'a method of a class, taken off its object by call',
      inClass('', 'const x = new X(); x.run(); if (c) x.run.call({ m: other });'),
      'X#m(). | other().',
    ],
    [
      'a method of a class, taken off its prototype',
      inClass('', 'new X().run(); const w = { m: other, run: X.prototype.run }; if (c) w.run();'),
      'X#m(). | other().',
    ],
  ])('%s: its own alone', async (_what, lines, runs) => {
    const [own] = runs.split(' | ');
    expect(await hereOf(lines, TWICE)).toEqual({ runs, answer: own });
  });

  // `#m` of one class is no name of another: read as one that may be, it is given false candidates (42 calls in
  // @redis/client).
  it('a private name, on an object given to a static method: its own alone', async () => {
    const lines = [
      "function other() { hit('other().'); }",
      'class X { #m = () => {}; go() { X.set(this); } static set(z) { z.#m = other; }',
      "  constructor() { this.#m = () => { hit('its own'); }; }",
      '  run() {',
      '    this.#m(); // here',
      '  }',
      '}',
      'function t(c) { const x = new X(); if (c) x.go(); x.run(); }',
    ];
    const { runs, answer } = await hereOf(lines, TWICE, '#m');
    expect(runs).toBe('its own | other().');
    expect(answer).not.toContain('other');
  });

  // o gives itself away, so its run may be another function by then: refusing costs 2 calls of express whose
  // answers are right (application.js). Beside another object that keeps run it refuses.
  it('run of an object that other code has, stored on what a caller gives: the go of o', async () => {
    const lines = borrowed('put({ go: other });', 'function put(p) { p.run = o.run; p.run(); }');
    expect(await hereOf(lines, 't();', 'go')).toEqual({
      runs: 'o.go(). | other().',
      answer: 'o.go().',
    });
  });

  // Read, it would refuse 7 calls of express whose answers are right (application.js).
  it('an object whose go is under a name worked out alone: the go of o', async () => {
    const body = "const w = { [id('go')]: other, run: o.run }; w.run();";
    const lines = borrowed(body, 'const id = (v) => v;');
    expect(await hereOf(lines, 't();', 'go')).toEqual({
      runs: 'o.go(). | other().',
      answer: 'o.go().',
    });
  });
});
