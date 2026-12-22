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
    ['a name worked out', `${ALIAS} const k = 'm'; if (y) y[k] = other;`, EITHER],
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
    expect((await callsOf(source)).at(-1)).toBe('2 name -> ? no-definition');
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

  // The call runs with the `this` of either object.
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
      'run is stored on a parameter',
      RUN,
      '} }; const h = (w) => { w.run = o.run; w.run(); };',
      'o.run(); h({ go: other });',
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
      'run is on the prototype of a class',
      RUN,
      '} }; class W { go() { other(); } } W.prototype.run = o.run;',
      'o.run(); new W().run();',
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
      'o is a prototype, by Object.create',
      RUN,
      '} }; const w = Object.create(o); w.go = other;',
      'o.run(); w.run();',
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
      'run is given to a call of another function of o',
      RUN,
      '}, end(w, f) { f.call(w); } }; const w = { go: other };',
      'o.run(); o.end(w, o.run);',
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
      'a declared run is called with another `this`',
      'function run() {',
      '} const o = { go: x.a, run }; const w = { go: other };',
      'o.run(); run.call(w);',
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
      'run is stored on an object, and on a parameter by the same assignment',
      RUN,
      '} }; const w = {}; const h = (v) => { v.f = w.run = o.run; v.f(); };',
      'o.run(); h({ go: other });',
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
  ])('%s: refuses', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${REFUSED}`);
  });
});
