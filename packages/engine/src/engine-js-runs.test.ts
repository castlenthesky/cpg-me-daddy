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

/** `<row> <callee> -> <functions, less the file>` of every call of the one file; `? <reason>` for none. */
async function callsOf(source: string, file = 'a.js'): Promise<string[]> {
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
  const { nodes, edges } = await memory.readAll();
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
  ])('%s: either', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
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
  ])('%s: one function', async (_what, body, runs) => {
    expect(aliasRuns(body)).toBe(runs);
    expect((await callsOf(aliasProgram(body))).at(-1)).toBe(`7 m -> ${runs}`);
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
    const [answer] = (await callsOf(source)).filter((line) => line.startsWith('3 go'));
    expect(answer).not.toBe('3 go -> K#go().');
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
  runInNewContext(`${source}t();`, { hit: (what: string) => ran.add(what) });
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
  ])('%s: what o.go() runs', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${runs}`);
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
  ])('%s: refuses', async (_what, before, after, use, runs) => {
    const source = thisProgram(before, after, use);
    expect(thisRuns(source)).toBe(runs);
    expect(await answerOf(source)).toBe(`5 go -> ${REFUSED}`);
  });
});
