// Loop 13, sprint 13V (loop 13 decisions 601 and 628): what is reached through a callee in parentheses, and through a
// function, a class or a module that one of several declarators holds, end to end through createEngine, the memory
// store and the default resolvers.
//
// The bar: the code links exactly as the same code in its plain form does. `(f)()` is `f()` (ECMA-262 13.2.9.2), and
// `const a = 1, b = 2;` is `const a = 1; const b = 2;` (14.3.1.2, 14.3.2.1). The twins state it whole. The tables give
// the answers by hand; where a program is one plain script, Node runs it too, and says which functions run.
// Under a cast a call gives what the cast's type says (TypeScript handbook, type assertions), so nothing is read from
// what the function declares: such a call is linked, and a call on its result is refused, never guessed (decision 502).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { type GraphPayload, readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

type Files = Readonly<Record<string, string>>;

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Files): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-plain-forms-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, text]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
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

const plain = (fqn: string): string => fqn.replaceAll('`', '');

/** `<row> <callee> -> <targets>` of every call of `file` but those of `hit`, in order; `?` for none. */
function callsIn({ nodes, edges }: GraphPayload, file: string): string[] {
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) return [];
      const { startRow, startColumn, endColumn } = loc.value.range;
      const targets = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => plain(e.target))
        .toSorted();
      const callee = String(n.data?.['callee_name']);
      if (callee === 'hit') return [];
      const text = `${String(startRow + 1)} ${callee} -> ${targets.join(' | ') || '?'}`;
      return [{ row: startRow, column: startColumn, end: endColumn, text }];
    })
    .toSorted((a, b) => a.row - b.row || a.column - b.column || b.end - a.end)
    .map(({ text }) => text);
}

const idsOf = ({ nodes }: GraphPayload, type: string): string[] =>
  nodes
    .filter((n) => n.type === type)
    .map((n) => plain(n.id))
    .toSorted();

const CODE = new Set(['TYPE_DECL', 'METHOD', 'MEMBER', 'PARAM', 'CALL', 'IMPORT', 'SYMBOL']);
const FACTS = [
  'name',
  'kind',
  'exported',
  'base_names',
  'name_unread',
  'signature',
  'type_text',
  'source_text',
  'imported_names',
  'bound_names',
  'bound_imports',
  'alias',
  'callee_name',
  'args_count',
  'resolution_status',
  'resolution_reason',
];
const EDGE = ['status', 'confidence', 'line', 'column'];
// One statement of several declarators is one STATEMENT, and its twin several.
const TIER = new Set(['CFG', 'CDG', 'CONTAINS', 'HAS_CALL']);

const pick = (data: Readonly<Record<string, unknown>> | undefined, keys: readonly string[]) =>
  keys.map((key) => JSON.stringify(data?.[key]) ?? '-').join(' ');

/** Each code node of a graph with what it is told, and each edge with its place. */
const said = ({ nodes, edges }: GraphPayload): string[] =>
  [
    ...nodes.filter(({ type }) => CODE.has(type)).map((n) => `${n.id} ${pick(n.data, FACTS)}`),
    ...edges
      .filter(({ type }) => !TIER.has(type ?? ''))
      .map((e) => `${e.type} ${e.source} -> ${e.target} ${pick(e.data, EDGE)}`),
  ]
    .filter((line) => !line.includes(':REVISION:'))
    .toSorted();

/** The declarators under `head` in one statement, or each in its own; no name of them moves. */
const several = (head: string, parts: readonly string[]): string =>
  `${head} ${parts.join(`,\n${' '.repeat(head.length + 1)}`)};\n`;
const single = (head: string, parts: readonly string[]): string =>
  `${parts.map((part) => `${head} ${part};`).join('\n')}\n`;
type Join = typeof several;

// ── The twins ──

const LIB = (list: Join): string =>
  [
    list('const', [
      'base = () => leaf()',
      'n = base()',
      'shared = { on() { base(); }, off: base }',
    ]),
    'function leaf() { return 1; }\n',
    list('export const', [
      'a = (x) => base(x)',
      'K = class { m() { return a(1); } static s() { return new K(); } }',
      'L = class extends K { m() { return super.m(); } }',
      'api = { a, run: () => a(2), deep: { go() { shared.on(); } } }',
      'count = a(3)',
    ]),
    'export function outer(cb) {\n',
    list('const', ['i = () => leaf()', 'k = new K()', 'j = () => { i(); k.m(); cb(i); }']),
    'return j();\n}\n',
  ].join('');
const USER = (list: Join): string =>
  [
    "import { a, K, L, api, count, outer } from './lib';\nimport * as lib from './lib';\n",
    list('const', ['k = new K()', 'use = () => { k.m(); a(count); lib.a(1); new lib.L().m(); }']),
    'use(); K.s().m(); api.run(); api.a(1); api.deep.go(); outer(a);\n',
    'export { use, k as made };\n',
  ].join('');
const COMMON = (list: Join): string =>
  [
    list('var', ["a = require('./a')", "b = require('./b')", 'n = a.run()']),
    list('const', [
      "{ run, stop: end } = require('./a')",
      "B = require('./b').B",
      'go = () => run()',
    ]),
    'a.run(); b(); new B().m(); end(); go(); module.exports = { go, a, again: b };\n',
  ].join('');
const A = 'exports.run = function () { return 1; };\nexports.stop = () => exports.run();\n';
const B = 'module.exports = function b() {};\nmodule.exports.B = class { m() {} };\n';

describe('several declarators in one statement, and a statement for each', () => {
  it.each([
    ['JavaScript modules', (list: Join) => ({ 'lib.js': LIB(list), 'user.js': USER(list) })],
    ['TypeScript', (list: Join) => ({ 'lib.ts': LIB(list), 'user.ts': USER(list) })],
    [
      'CommonJS',
      (list: Join) => ({
        'a.js': A,
        'b.js': B,
        'main.js': COMMON(list),
        'user.js': "const { go, a, again } = require('./main');\ngo(); a.run(); again();\n",
      }),
    ],
  ])('%s: every node, answer and edge is the same', async (_title, files) => {
    const [graph, twin] = [await graphOf(files(several)), await graphOf(files(single))];
    expect(said(graph)).toEqual(said(twin));
  });

  it('and the links of the modules are these', async () => {
    const graph = await graphOf({ 'lib.js': LIB(several), 'user.js': USER(several) });
    expect(
      idsOf(graph, 'METHOD').filter((id) => !id.includes(':K.') && !id.includes(':L.')),
    ).toEqual(
      [
        'lib.js:METHOD:a',
        'lib.js:METHOD:api.deep.go',
        'lib.js:METHOD:api.run',
        'lib.js:METHOD:base',
        'lib.js:METHOD:leaf',
        'lib.js:METHOD:outer',
        'lib.js:METHOD:outer.i',
        'lib.js:METHOD:outer.j',
        'lib.js:METHOD:shared.on',
        'user.js:METHOD:use',
      ].map((id) => `file:${id}`),
    );
    expect(callsIn(graph, 'user.js')).toEqual([
      '3 K -> lib.js/K#',
      '4 m -> lib.js/K#m().',
      '4 a -> lib.js/a().',
      '4 a -> lib.js/a().',
      '4 m -> lib.js/L#m().',
      '4 L -> lib.js/L#',
      '5 use -> user.js/use().',
      '5 m -> ?',
      '5 s -> lib.js/K#s().',
      '5 run -> lib.js/api.run().',
      '5 a -> lib.js/a().',
      '5 go -> lib.js/api.deep.go().',
      '5 outer -> lib.js/outer().',
    ]);
  });

  it('and those of the `require`d ones', async () => {
    const graph = await graphOf({ 'a.js': A, 'b.js': B, 'main.js': COMMON(several) });
    const modules = graph.nodes
      .filter((n) => n.type === 'IMPORT')
      .map((n) => String(n.data?.['source_text']));
    expect(modules.toSorted()).toEqual(['./a', './a', './b', './b']);
    expect(callsIn(graph, 'main.js')).toEqual([
      '3 run -> a.js/exports.run().',
      '6 run -> a.js/exports.run().',
      '7 run -> a.js/exports.run().',
      '7 b -> b.js/module.exports().',
      '7 m -> b.js/module.exports.B#m().',
      '7 B -> b.js/module.exports.B#',
      '7 end -> a.js/exports.stop().',
      '7 go -> main.js/go().',
    ]);
  });

  // 13S, stop item 4: the class was walked, but an importer of it had nothing to link to.
  it.each(['ts', 'js'])('an importer reaches the class of one of several (%s)', async (ext) => {
    const graph = await graphOf({
      [`lib.${ext}`]: 'export const A = class { m() {} static s() {} }, B = 1;\n',
      [`user.${ext}`]: "import { A } from './lib';\nnew A().m(); A.s();\n",
    });
    expect(callsIn(graph, `user.${ext}`)).toEqual([
      `2 m -> lib.${ext}/A#m().`,
      `2 A -> lib.${ext}/A#`,
      `2 s -> lib.${ext}/A#s().`,
    ]);
  });
});

// What a CommonJS file exports from one of several, by hand from the names each function has in the single form.
describe('an export among several declarators', () => {
  const FILES: Files = {
    'app.js':
      'var app = exports = module.exports = {}, n = 1;\napp.run = function () { return n; };\n',
    'api.js': 'const n = 1, api = module.exports = { run() {}, go: () => api.run() };\n',
    'one.js': 'const n = 1, x = exports.x = function () {};\n',
    'min.js': 'var a=1,b=()=>2;module.exports={b:b};\n',
    'user.js': [
      "const app = require('./app'), api = require('./api'), one = require('./one');",
      'app.run(); api.run(); api.go(); one.x();',
      "var{run}=require('./app'),c=require('./app');run();c.run();",
      '',
    ].join('\n'),
    'user.mjs': [
      "import { createRequire } from 'node:module';",
      "const require = createRequire(import.meta.url), app = require('./app.js');",
      'app.run();',
      '',
    ].join('\n'),
  };

  it('is what a `require` of the file reaches', async () => {
    const graph = await graphOf(FILES);
    expect(callsIn(graph, 'user.js')).toEqual([
      '2 run -> app.js/app.run().',
      '2 run -> api.js/module.exports.run().',
      '2 go -> api.js/module.exports.go().',
      '2 x -> one.js/exports.x().',
      '3 run -> app.js/app.run().',
      '3 run -> app.js/app.run().',
    ]);
    expect(callsIn(graph, 'user.mjs')).toEqual([
      '2 createRequire -> ?',
      '3 run -> app.js/app.run().',
    ]);
    expect(callsIn(graph, 'api.js')).toEqual(['1 run -> api.js/module.exports.run().']);
  });

  it('and as a statement for each', async () => {
    const singles = Object.fromEntries(
      Object.entries(FILES).map(([name, text]) => [
        name,
        text.replace(
          /^(var|const) (\w+ = (?:\d|[^,;]*?\{\}|require\([^)]*\)|createRequire\([^)]*\))), /gm,
          '$1 $2; $1 ',
        ),
      ]),
    );
    expect(singles['app.js']).toContain('= {}; var n = 1;');
    expect(singles['api.js']).toContain('n = 1; const api =');
    expect(singles['user.mjs']).toContain('; const app = require(');
    const [graph, twin] = [await graphOf(FILES), await graphOf(singles)];
    for (const file of Object.keys(FILES)) {
      expect([file, callsIn(graph, file)]).toEqual([file, callsIn(twin, file)]);
    }
    expect(idsOf(graph, 'METHOD')).toEqual(idsOf(twin, 'METHOD'));
    expect(idsOf(graph, 'SYMBOL')).toEqual(idsOf(twin, 'SYMBOL'));
  });
});

/** Every name or member access that is called, in parentheses or not. */
const CALLER = (open: string, close: string): string =>
  [
    "import { a, K } from './lib';",
    "import * as lib from './lib';",
    'const o = { run() { return @a@(1); } };',
    'class C extends K { m() { return @this.n@(@a@); } n(cb) { return @cb@(1); } }',
    'function make() { return new @C@(); }',
    'export function all(v) {',
    '  const c = new @C@(), i = () => @o.run@();',
    '  @c.m@(); c.m(); @i@(); @lib.a@(1); @a@`x`; new @K@().m(); new @lib.K@(); return @make@();',
    '}',
    '@all@(1); @K.s@(); new @K@().m(); @lib.K.s@();',
    '',
  ]
    .join('\n')
    .replaceAll(/@([\w.]+)@/g, (_all, name: string) => `${open}${name}${close}`);
const CALLED =
  'export function a(v) {}\nexport class K { m() {} static s() { return new K(); } }\n';

describe('a callee in parentheses, and without them', () => {
  // In JavaScript a comma takes `this` away, so there the call of a member is the twin of its link alone.
  it.each([
    ['js', '(', ')'],
    ['ts', '(', ')'],
    ['ts', '((', '))'],
    ['ts', '(', '!)'],
    ['ts', '(', ' as any)'],
    ['ts', '(<any>', ')'],
    ['tsx', '(', ' satisfies any)'],
    ['js', '(0, ', ')'],
    ['ts', '(0, ', ' as any)'],
  ])('.%s %sf%s(): every node, answer and edge is the same', async (ext, open, close) => {
    const [lib, user] = [`lib.${ext}`, `user.${ext}`];
    const graph = await graphOf({ [lib]: CALLED, [user]: CALLER(open, close) });
    // Spaces in the place of what is around each name, so that none moves.
    const [before, after] = [open, close].map((text) => ' '.repeat(text.length));
    const twin = await graphOf({ [lib]: CALLED, [user]: CALLER(before ?? '', after ?? '') });
    expect(said(graph)).toEqual(said(twin));
    expect(callsIn(graph, user).filter((line) => line.startsWith('8 '))).toEqual([
      `8 m -> ${user}/C#m().`,
      `8 m -> ${user}/C#m().`,
      `8 i -> ${user}/all().i().`,
      `8 a -> ${lib}/a().`,
      `8 a -> ${lib}/a().`,
      `8 m -> ${lib}/K#m().`,
      `8 K -> ${lib}/K#`,
      `8 K -> ${lib}/K#`,
      `8 make -> ${user}/make().`,
    ]);
  });
});

// ── Scripts, run by Node ──

/** What it is, the program, each call's link but `hit`'s. Each function hits its own SYMBOL. */
type Program = readonly [what: string, lines: readonly string[], links: readonly string[]];

const PROGRAMS: readonly Program[] = [
  [
    'a function',
    [
      'function f() { hit("f()."); return f; }',
      '(f)(); ((f))(); (f)?.(); (f)`x`; new (f)(); (0, f)(); (f)()();',
    ],
    Array.from({ length: 7 }, () => '2 f -> f().'),
  ],
  [
    'a method keeps its `this`, but for behind a comma',
    [
      'class C { m() { hit("C#m()."); return this; } n() { hit("C#n()."); (this.m)(); } }',
      'const c = new (C)(); (c.n)(); (0, c.m)(); (new (C)()).m();',
    ],
    ['1 m -> C#m().', '2 C -> C#', '2 n -> C#n().', '2 m -> C#m().', '2 m -> C#m().', '2 C -> C#'],
  ],
  [
    'what a comma runs first is called too',
    ['function f() { hit("f()."); } function g() { hit("g()."); }', '(g(), f)();'],
    ['2 f -> f().', '2 g -> g().'],
  ],
  [
    'which of two it calls is not told',
    [
      'function f() { hit("f()."); } function g() { hit("g()."); }',
      '(Date ? f : g)(); (g && f)(); (f || g)(); (function () { g(); })();',
      '(0, eval)("1");',
    ],
    ['2 g -> g().'],
  ],
  [
    'functions of one statement',
    ['const a = () => { hit("a()."); b(); }, n = 1, b = function () { hit("b()."); };', 'a();'],
    ['1 b -> b().', '2 a -> a().'],
  ],
  [
    'and in a function',
    [
      'function g() { hit("g().");',
      '  const i = () => { hit("g().i()."); }, j = () => { hit("g().j()."); i(); }; j();',
      '}',
      'g();',
    ],
    ['2 i -> g().i().', '2 j -> g().j().', '4 g -> g().'],
  ],
  [
    'a name declared again in a block is not the one outside it',
    [
      'const a = () => { hit("a()."); }, b = 1;',
      '{ const a = () => { hit("the block"); }, c = 2; a(); }',
      'a();',
    ],
    ['2 a -> ?', '3 a -> a().'],
  ],
  [
    'a function that a comma stores is the one that is called',
    [
      'const o = {}; function g() { hit("g()."); }',
      '(o.cb = () => { hit("o.cb()."); }, g)(); o.cb();',
    ],
    ['2 g -> g().', '2 cb -> o.cb().'],
  ],
  [
    'a name that a comma writes is the function no more',
    [
      'function other() { hit("other()."); } function g() { hit("g()."); }',
      'function outer() { hit("outer()."); function f() {} (f = other, g)(); f(); }',
      'outer();',
    ],
    ['2 g -> g().', '2 f -> ?', '3 outer -> outer().'],
  ],
  [
    'the names in the head of a `for` are the loop`s',
    [
      'function g(h) { hit("g().");',
      '  const a = () => { hit("g().a()."); };',
      '  for (let i = 0, a = h; a(); ) a();',
      '  a();',
      '}',
      'g(() => false);',
    ],
    ['3 a -> ?', '3 a -> ?', '4 a -> g().a().', '6 g -> g().'],
  ],
  [
    'a direct eval may name anything, and an indirect one nothing here',
    [
      'function h() { hit("h()."); function f() {} (eval)("var f = () => {}"); f(); }',
      'function k() { hit("k()."); function f() { hit("k().f()."); } (0, eval)("var f = 1"); f(); }',
      'h(); k();',
    ],
    ['1 eval -> ?', '1 f -> ?', '2 f -> k().f().', '3 h -> h().', '3 k -> k().'],
  ],
  [
    // Every class of a file that calls `eval` may be given away, so `go` is not told either, as for `eval(s)`.
    'nor is `self` sure to be `this` after one',
    [
      'class D { m() { hit("D#m()."); } go(s) { var self = this; (eval)(s); self.m(); } }',
      'new D().go("self = { m() {} }");',
    ],
    ['1 eval -> ?', '1 m -> ?', '2 go -> ?', '2 D -> D#'],
  ],
  [
    'a constructor is given what it is given behind a comma',
    [
      'class C { constructor(o) { this.o = o; } go() { hit("C#go()."); this.o.run(); } }',
      'const o = { run() { hit("o.run()."); } }; const p = { run() { hit("p.run()."); } };',
      'new C(o).go(); new (0, C)(p).go();',
    ],
    [
      '1 run -> o.run(). | p.run().',
      '3 go -> C#go().',
      '3 C -> C#',
      '3 go -> C#go().',
      '3 C -> C#',
    ],
  ],
  [
    'a `var` with no value beside a function of its name is that function',
    [
      'var f; var g, n = 1; var k = 2, m;',
      'function f() { hit("f()."); } function g() { hit("g()."); } function k() {} function m() { hit("m()."); }',
      'f(); g(); m(); typeof k === "function" && k();',
    ],
    ['3 f -> f().', '3 g -> g().', '3 m -> m().', '3 k -> ?'],
  ],
];

describe('one script', () => {
  it.each(PROGRAMS)('Node runs the function of each link: %s', (_what, lines, links) => {
    const ran = new Set<string>();
    runInNewContext(lines.join('\n'), { hit: (name: string) => ran.add(name) });
    const linked = links.flatMap((link) => (link.split(' -> ')[1] ?? '').split(' | '));
    expect(linked.filter((target) => target.endsWith('().') && !ran.has(target))).toEqual([]);
  });

  it.each(PROGRAMS)('%s', async (_what, lines, links) => {
    const calls = callsIn(await graphOf({ 'a.js': lines.join('\n') }), 'a.js');
    expect(calls.map((line) => line.replaceAll('a.js/', ''))).toEqual(links);
  });
});

// ── Casts ──

const TYPES = [
  'class A { m() {} }',
  'class B extends A { m() {} }',
  'function mk(): A { return new A(); }',
  'const all: A[] = [];',
  '',
].join('\n');

/** The calls of m in `source`, which stands below TYPES. */
const linkOfM = async (source: string): Promise<string[]> =>
  callsIn(await graphOf({ 'a.ts': `${TYPES}${source}\n` }), 'a.ts')
    .filter((line) => line.startsWith('5 m '))
    .map((line) => line.replace('5 m -> ', '').replace('a.ts/', ''));

describe('what a call gives under a cast is what the cast says', () => {
  // In each row the first has no other type, and the second says B: TypeScript calls B's m there.
  it.each([
    ['the result', '(mk)().m();', '(mk as () => B)().m();'],
    ['the result, by any', '(mk as any)().m();', '(mk as any as () => B)().m();'],
    [
      'by satisfies and !',
      '(mk satisfies () => A)!().m();',
      '(mk satisfies () => A as () => B)!().m();',
    ],
    ['behind a comma', '(0, mk)().m();', '(0, mk as () => B)().m();'],
    ['in the old form', '(<any>mk)().m();', '(<() => B>mk)().m();'],
    ['a variable', 'const x = (mk)(); x.m();', 'const x = (mk as () => B)(); x.m();'],
    ['an instance', 'new (A)().m();', 'new (A as unknown as new () => B)().m();'],
    [
      'a variable given an instance',
      'const x = new (A as any)(); x.m();',
      'const x = new (A as unknown as new () => B)(); x.m();',
    ],
    [
      'a field given an instance',
      'class F { x = new (A)(); go() { this.x.m(); } }',
      'class F { x = new (A as unknown as new () => B)(); go() { this.x.m(); } }',
    ],
    [
      'a test that a type guard makes of it',
      'export function h(x: A) { if ((all.includes)(x)) x.m(); }',
      'export function h(x: A) { if ((all.includes as (x: A) => x is B)(x)) x.m(); }',
    ],
  ])('%s', async (_what, plainly, cast) => {
    expect([await linkOfM(plainly), await linkOfM(cast)]).toEqual([['A#m().'], ['?']]);
  });

  it.each([
    [
      'a property of an object',
      'const o = { x: new (A)() }; o.x.m();',
      'const o = { x: new (A as unknown as new () => B)() }; o.x.m();',
    ],
    [
      'a property given an instance',
      'const o: any = {}; o.x = new A(); (o.x as A).m();',
      'const o: any = {}; o.x = new (A as unknown as new () => B)(); (o.x as B).m();',
    ],
  ])('and so: %s', async (_what, plainly, cast) => {
    expect((await linkOfM(cast)).filter((link) => link.includes('A#'))).toEqual([]);
    expect(await linkOfM(plainly)).toHaveLength(1);
  });

  it('a function of one of several tells its own type, not the next one`s', async () => {
    const source =
      'export function g() { const i = (): A => mk(), j = (): B => new B(), n = 1; i().m(); j().m(); }';
    expect(await linkOfM(source)).toEqual(['A#m().', 'B#m().']);
    expect(await linkOfM('const i = (): B => new B(), n = 1; i().m();')).toEqual(['B#m().']);
  });

  // `isB` tells of `this.p` what its type says, and under a cast to a guard that it is a B.
  it.each([
    ['of a variable', 'export function h(x: A) { if (TEST) x.m(); }', 'x'],
    ['of a field', 'class F { p: A = mk(); go() { if (TEST) this.p.m(); } }', 'this.p'],
  ])('a guard that is a method, under a cast, %s', async (_what, source, tested) => {
    const cast = source.replace('TEST', `(${tested}.isB as () => this is B)()`);
    expect((await linkOfM(cast)).filter((link) => link.includes('A#'))).toEqual([]);
  });

  // G's `is` and the function `is` answer a boolean, which leaves x a G; the cast says that they tell an H.
  it.each([
    [
      'a method of a variable',
      'function h(x: G) { if (TEST()) x.m(); }',
      'x.is',
      '() => this is H',
    ],
    [
      'a method of a field',
      'class F { p: G = make(); go() { if (TEST()) this.p.m(); } }',
      'this.p.is',
      '() => this is H',
    ],
    ['a function', 'function h(x: G) { if (TEST(x)) x.m(); }', 'is', '(v: G) => v is H'],
  ])('a test that is no guard, and is one under a cast: %s', async (_what, code, test, type) => {
    const source = [
      'class G { m() {} is(): boolean { return true; } } class H extends G { m() {} }',
      'function make(): G { return new G(); } function is(v: unknown): boolean { return true; }',
      code,
    ].join(' ');
    const links = await Promise.all(
      [test, `(${test})`, `(${test} as ${type})`].map((callee) =>
        linkOfM(source.replace('TEST', callee)),
      ),
    );
    expect(links).toEqual([['G#m().'], ['G#m().'], ['?']]);
  });

  it.each([
    ['at once', 'new (MAKER)().m();'],
    ['by a variable', 'const a = new (MAKER)(); a.m();'],
  ])('a function that makes objects, %s', async (_what, code) => {
    const source = [
      'function P(this: any) {} P.prototype.m = function () {};',
      'function Q(this: any) {} Q.prototype.m = function () {};',
      code,
    ].join(' ');
    const links = await Promise.all(
      ['P', 'P as any', 'P as unknown as new () => Q'].map((maker) =>
        linkOfM(source.replace('MAKER', maker)),
      ),
    );
    expect(links).toEqual([['P.prototype.m().'], ['P.prototype.m().'], ['?']]);
  });

  it('and the call itself is linked under any', async () => {
    const graph = await graphOf({
      'a.ts': `${TYPES}(mk as () => B)(); new (A as unknown as new () => B)(); (<() => B>mk)();\n`,
    });
    const calls = callsIn(graph, 'a.ts').filter((line) => line.startsWith('5 '));
    expect(calls).toEqual(['5 mk -> a.ts/mk().', '5 A -> a.ts/A#', '5 mk -> a.ts/mk().']);
  });
});
