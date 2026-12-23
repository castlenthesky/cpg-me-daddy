// Loop 13, sprint 13S (loop 13 decisions 595 and 617): what a call, a base and a use reach when the class is a
// class expression at module level, end to end through createEngine, the memory store and the default resolvers.
//
// The bar (decision 617): `var K = class {..}` links exactly as `class K {..}` in its place, since ECMA-262
// 15.7.14 and 15.7.15 make `class K {..}` the statement `let K = class K {..}`. (A class with no name of its own
// cannot read K in its static initialisers, which run before K has it; so the one here that does has the name.) The first test states it whole. The tables after it give the
// answers by hand; where a program is one plain script, Node runs it too, and says which functions run.
// Where K may be more than the class (written again, annotated, a type K beside it, declared twice), a call on
// an instance of K is refused, never guessed (decision 502).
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
  const root = await mkdtemp(join(tmpdir(), 'cpg-class-expressions-'));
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

/** `<row> <callee> -> <targets>` of every call of `file` but those of `hit`, in order; `? <reason>` for none. */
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
      const what =
        targets.length > 0 ? targets.join(' | ') : `? ${String(n.data?.['resolution_reason'])}`;
      const callee = String(n.data?.['callee_name']);
      if (callee === 'hit') return [];
      const text = `${String(startRow + 1)} ${callee} -> ${what}`;
      return [{ row: startRow, column: startColumn, end: endColumn, text }];
    })
    .toSorted((a, b) => a.row - b.row || a.column - b.column || a.end - b.end)
    .map(({ text }) => text);
}

/** `<source> -> <target>` of each edge of `type`, sorted. */
const edgesOf = ({ edges }: GraphPayload, type: string): string[] =>
  edges
    .filter((e) => e.type === type)
    .map((e) => `${plain(e.source)} -> ${plain(e.target)}`)
    .toSorted();

// ── The bar ──

/** `files` with each `var K = class` as `class K`, nothing after it moved. */
const asDeclared = (files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      text.replaceAll(/\bvar (\w+) = class\b(?: \1\b)?/g, (all, name: string) =>
        `class ${name}`.padEnd(all.length),
      ),
    ]),
  );

const LIBRARY = [
  'var Base = class {',
  '  own() { return this.over(); }',
  '  over() {}',
  '  static make() { return new this(); }',
  '};',
  'var Log = class { write() {} static to() { return new Log(); } };',
  'export var K = class K extends Base {',
  '  field = new Log();',
  '  h = () => this.helper();',
  '  static one = new K(new Log());',
  '  static { K.t(); this.s(); }',
  '  constructor(log) { super(); this.log = log; this.cb = () => this.own(); }',
  '  over() { super.over(); this.helper(); }',
  '  helper() { on(this.over); on(K.make); return this; }',
  '  static s() { return K.t(); }',
  '  static t() { return new K(new Log()).over(); }',
  '  run() { this.log.write(); this.#p(); this.cb(); this.later(); }',
  '  #p() { const self = this; [1].map(() => self.helper()); }',
  '  go() { this.field.write(); this.h(); this.helper().run(); }',
  '  get view() { return this.helper(); }',
  '  [key()]() { this.go(); }',
  '};',
  'function key() {}',
  'function on(f) { f(); }',
  'export const k = new K(new Log());',
  'k.run(); k.go(); k.over(); k.own(); K.s(); Base.make(); K.one.run();',
  'on(K.s); on(k.run); on(K);',
  'K.extra = function () { this.s(); }; K.extra();',
  'K.prototype.later = function () { this.helper(); }; k.later();',
  'export { Log, Base as Root };',
  '',
].join('\n');

const USER = [
  "import { K, Log, Root, k } from './lib';",
  "import * as lib from './lib';",
  'new K(new Log()).run(); K.s(); K.extra(); lib.K.t(); new lib.K().over(); Log.to();',
  'k.go(); Log.to().write();',
  'export class M extends K { over() { super.over(); this.run(); this.own(); } }',
  'var N = class extends lib.Root { over() { this.own(); } };',
  'new M().over(); new N().own(); M.make();',
  'export const made = [K.s, k.run].map((f) => f());',
  '',
].join('\n');

const COMMON = [
  'var A = class { a() { this.b(); } b() {} static c() { return new A(); } };',
  'var B = class extends A { b() { super.b(); A.c().a(); } };',
  'module.exports = { A, B, make: () => new B() };',
  'module.exports.A.c().a();',
  '',
].join('\n');
const COMMON_USER = [
  "const { A, B } = require('./common');",
  "const all = require('./common');",
  'new B().a(); A.c().b(); new all.B().b(); all.make().a();',
  '',
].join('\n');

const CODE = new Set(['TYPE_DECL', 'METHOD', 'MEMBER', 'PARAM', 'CALL', 'STATEMENT', 'RETURN']);

const FACTS = ['name', 'kind', 'exported', 'base_names', 'callee_name', 'receiver_text'];
const ANSWER = ['resolution_status', 'resolution_reason'];
const EDGE = ['status', 'confidence', 'line', 'column'];

const pick = (data: Readonly<Record<string, unknown>> | undefined, keys: readonly string[]) =>
  keys.map((key) => JSON.stringify(data?.[key]) ?? '-').join(' ');

/** Each code node of a graph with its answer, and each edge; no range, since the name of K stands elsewhere. */
const said = ({ nodes, edges }: GraphPayload): string[] =>
  [
    ...nodes
      .filter(({ type }) => CODE.has(type))
      .map((n) => `${n.id} ${pick(n.data, [...FACTS, ...ANSWER])}`),
    ...edges.map((e) => `${e.type} ${e.source} -> ${e.target} ${pick(e.data, EDGE)}`),
  ]
    .filter((line) => !line.includes(':REVISION:'))
    .toSorted();

describe('`var K = class {..}` and `class K {..}` in its place are the same class', () => {
  it.each([
    ['JavaScript modules', { 'lib.js': LIBRARY, 'user.js': USER }, 'lib.js'],
    ['TypeScript', { 'lib.ts': LIBRARY, 'user.ts': USER }, 'lib.ts'],
    ['CommonJS', { 'common.js': COMMON, 'user.js': COMMON_USER }, 'common.js'],
  ])('%s: every node, answer and edge is the same', async (_title, files, lib) => {
    const twins = asDeclared(files);
    // The twins differ, no line of them moved, and no class expression is left.
    expect(Object.values(twins).join('')).not.toMatch(/= class\b/);
    expect(Object.values(twins).join('')).toHaveLength(Object.values(files).join('').length);
    const [graph, twin] = [await graphOf(files), await graphOf(twins)];
    expect(said(graph)).toEqual(said(twin));
    expect(edgesOf(graph, 'CALLS').filter((e) => e.startsWith(`file:${lib}`))).not.toEqual([]);
  });

  it('and the links are these', async () => {
    const graph = await graphOf({ 'lib.js': LIBRARY, 'user.js': USER });
    expect(callsIn(graph, 'user.js').filter((line) => line.startsWith('3 '))).toEqual([
      '3 K -> lib.js/K#',
      '3 run -> lib.js/K#run().',
      '3 Log -> lib.js/Log#',
      '3 s -> lib.js/K#s().',
      '3 extra -> lib.js/K#extra().',
      '3 t -> lib.js/K#t().',
      '3 K -> lib.js/K#',
      '3 over -> lib.js/K#over().',
      '3 to -> lib.js/Log#to().',
    ]);
    expect(edgesOf(graph, 'INHERITS_FROM')).toEqual([
      'file:lib.js:TYPE_DECL:K -> lib.js/Base#',
      'file:user.js:TYPE_DECL:M -> lib.js/K#',
      'file:user.js:TYPE_DECL:N -> lib.js/Base#',
    ]);
    // `k.run` in user.js gives none, as `k.go()` there no link: an import tells no class of an instance.
    expect(edgesOf(graph, 'REFERENCES')).toEqual([
      'file:lib.js:METHOD:K.helper -> lib.js/Base#make().',
      'file:lib.js:METHOD:K.helper -> lib.js/K#over().',
      'file:lib.js:MODULE:$root -> lib.js/K#run().',
      'file:lib.js:MODULE:$root -> lib.js/K#s().',
      'file:user.js:MODULE:$root -> lib.js/K#s().',
    ]);
  });
});

// ── One script, run by Node ──

/** What it is, the program, each call's link but `hit`'s. Each function hits its own SYMBOL. */
type Program = readonly [what: string, lines: readonly string[], links: readonly string[]];

const PROGRAMS: readonly Program[] = [
  [
    'a variable',
    [
      "const K = class { m() { hit('K#m().'); } static s() { hit('K#s().'); } };",
      'new K().m(); K.s();',
    ],
    ['2 K -> K#', '2 m -> K#m().', '2 s -> K#s().'],
  ],
  [
    'its own name, inside it',
    [
      'const K = class N { m() { N.s(); hit("K#m()."); } static s() { hit("K#s()."); } };',
      'function s() {} class M { static s() {} }',
      'new K().m();',
    ],
    ['1 s -> K#s().', '3 K -> K#', '3 m -> K#m().'],
  ],
  [
    'its own name is a class of the module outside it',
    [
      'const K = class N { m() { N.s(); hit("K#m()."); } static s() { hit("K#s()."); } };',
      'class N { static s() { hit("N#s()."); } }',
      'new K().m(); N.s();',
    ],
    ['1 s -> K#s().', '3 K -> K#', '3 m -> K#m().', '3 s -> N#s().'],
  ],
  [
    'its own name is a parameter there',
    [
      'const K = class N { m(N) { N.s(); hit("K#m()."); } static s() { hit("K#s()."); } };',
      'new K().m({ s() {} });',
    ],
    ['1 s -> ?', '2 K -> K#', '2 m -> K#m().'],
  ],
  [
    "a prototype's",
    [
      'function X() {}',
      "X.prototype.Y = class { m() { this.n(); hit('X.prototype.Y#m().'); } n() { hit('X.prototype.Y#n().'); } };",
      'const y = new X.prototype.Y(); y.n(); String(y);',
    ],
    // Through its path no class is read, one declared and then stored there neither.
    [
      '2 n -> X.prototype.Y#n().',
      '3 Y -> ? receiver-unknown',
      '3 n -> ? receiver-unknown',
      '3 String -> ?',
    ],
  ],
  [
    'a base with no name',
    [
      "class D extends class { m() { hit('class.$class#m().'); } static s() { hit('class.$class#s().'); } } {}",
      'new D().m(); D.s();',
    ],
    ['2 D -> D#', '2 m -> class.$class#m().', '2 s -> class.$class#s().'],
  ],
  [
    'made at once',
    ["new (class { m() { hit('class.$class#m().'); } })().m();"],
    ['1 m -> class.$class#m().'],
  ],
  [
    'one made by another beside it, in a block',
    [
      '{',
      "  const A = class { a() { hit('class.A#a().'); } };",
      '  const B = class { b() { new A().a(); hit("class.B#b()."); } };',
      '  new B().b();',
      '}',
    ],
    // What a block binds is told inside its classes alone: outside them it names no class, declared or not.
    ['3 A -> class.A#', '3 a -> class.A#a().', '4 B -> ? no-definition', '4 b -> ?'],
  ],
  [
    "a name a block binds is not the module's",
    [
      'function y() { hit("y()."); }',
      '{ const y = () => { hit("the block"); }; const K = class { m() { y(); } }; new K().m(); }',
    ],
    ['2 y -> ? no-definition', '2 K -> ?', '2 m -> ?'],
  ],
];

describe('one script', () => {
  it.each(PROGRAMS)('Node runs the function of each link: %s', (_what, lines, links) => {
    const ran = new Set<string>();
    runInNewContext(lines.join('\n'), { hit: (name: string) => ran.add(name) });
    const linked = links.map((link) => link.split(' -> ')[1] ?? '');
    expect(linked.filter((target) => target.endsWith('().') && !ran.has(target))).toEqual([]);
  });

  it.each(PROGRAMS)('%s', async (_what, lines, links) => {
    const calls = callsIn(await graphOf({ 'a.js': lines.join('\n') }), 'a.js');
    const got = calls.map((line) => line.replaceAll('a.js/', ''));
    for (const link of links) expect(got).toContainEqual(expect.stringContaining(link));
    expect(got).toHaveLength(links.length);
  });
});

// ── Another K, which is not the file's ──

describe('a K that another scope binds leaves the class the only K of the file', () => {
  const M = '{ m() {} static s() {} }';
  it.each([
    ['a parameter', 'a.js', 'function f(K) { K = 1; }'],
    ['a parameter with a type', 'a.ts', "function f(K: string) { K = 'a'; }"],
    ['a block, and a function', 'a.js', '{ let K = 1; K = 2; } function g() { var K; K = 3; }'],
    ["a function's type", 'a.ts', 'function f() { type K = string; }'],
    ["a block's interface", 'a.ts', '{ interface K { p: 1 } }'],
  ])('%s (%s): %s', async (_what, file, line) => {
    const graph = await graphOf({
      [file]: `const K = class ${M};\n${line}\nnew K().m(); K.s();\n`,
    });
    expect(callsIn(graph, file)).toEqual([
      `3 K -> ${file}/K#`,
      `3 m -> ${file}/K#m().`,
      `3 s -> ${file}/K#s().`,
    ]);
  });
});

// ── K is not only the class ──

describe('K may be more than the class: a call on an instance of K is refused', () => {
  const M = '{ m() {} static s() {} }';
  const REFUSED = '?';
  // A constant that nothing writes holds that very class, whatever type it is given, so `K.s()` runs its s: the
  // answer of `const K: Ctor = D` for a class D declared above it. In every other row K.s is refused too.
  it.each([
    ['written again', 'a.js', `let K = class ${M}; K = q();`, REFUSED],
    ['written by a pattern', 'a.js', `let K = class ${M}; ({ K } = q());`, REFUSED],
    ['declared, then given it', 'a.js', `let K; K = class ${M};`, REFUSED],
    ['given it by `??=`', 'a.js', `let K; K ??= class ${M};`, REFUSED],
    ['written again, with a class', 'a.js', `let K = class ${M}; K = class ${M};`, REFUSED],
    ['written again (TypeScript)', 'a.ts', `let K = class ${M}; K = q();`, REFUSED],
    ['annotated', 'a.ts', `const K: Ctor = class ${M};`, 'a.ts/class.K#s().'],
    [
      'annotated with a type of the file',
      'a.ts',
      `interface Ctor { new (): { m(): void }; s(): void } const K: Ctor = class ${M};`,
      'a.ts/class.K#s().',
    ],
    ['a type K beside it', 'a.ts', `const K = class ${M}; type K = string;`, REFUSED],
    ['an interface K beside it', 'a.ts', `const K = class ${M}; interface K { p: 1 }`, REFUSED],
    ['declared twice', 'a.js', `var K = class ${M}; var K = class ${M};`, REFUSED],
    ['declared twice (TypeScript)', 'a.ts', `var K = class ${M}; var K = class ${M};`, REFUSED],
  ])('%s (%s): %s', async (_what, file, source, held) => {
    const graph = await graphOf({ [file]: `${source}\nnew K().m();\nK.s();\n` });
    const links = callsIn(graph, file).filter((line) => /^[23] /.test(line));
    expect(links).toEqual([
      expect.not.stringContaining('class.K'),
      expect.stringContaining('2 m -> ? '),
      expect.stringContaining(`3 s -> ${held}`),
    ]);
    // The class is walked all the same.
    expect(graph.nodes.map((n) => n.id)).toContain(`file:${file}:METHOD:class.K.m`);
  });

  it.each([
    ['written again', 'a.js', `let K = class ${M}; K = q();`],
    ['declared, then given it', 'a.js', `let K; K = class ${M};`],
    ['annotated', 'a.ts', `const K: Ctor = class ${M};`],
    ['declared twice', 'a.js', `var K = class ${M}; var K = class ${M};`],
  ])('`new K()` reaches the variable, which is no class: %s (%s)', async (_what, file, source) => {
    const calls = callsIn(await graphOf({ [file]: `${source}\nnew K();\n` }), file);
    expect(calls.at(-1)).toBe(`2 K -> ${file}/K.`);
  });

  // Its own name keeps it the class K#, but the variable may hold another by then (decision 617, naming 1).
  it('written again, its own name K: refused as well', async () => {
    const source = `let K = class K ${M}; K = q();\nnew K().m();\nK.s();\n`;
    const graph = await graphOf({ 'a.js': source });
    expect(callsIn(graph, 'a.js').filter((line) => /^[23] [ms] /.test(line))).toEqual([
      expect.stringContaining('2 m -> ? '),
      expect.stringContaining('3 s -> ? '),
    ]);
    expect(graph.nodes.map((n) => n.id)).toContain('file:a.js:METHOD:K.m');
  });

  it('an interface K that declares m is the type of an instance of K for no one', async () => {
    const source = `const K = class ${M};\ninterface K { m(): void }\nnew K().m();\n`;
    const calls = callsIn(await graphOf({ 'a.ts': source }), 'a.ts');
    expect(calls.at(-1)).toMatch(/^3 m -> \? /);
  });
});

// ── Another file ──

describe('a class expression of another file', () => {
  const BODY = '{ m() { this.n(); } n() {} static s() {} }';

  it.each([
    ['a name', `export const K = class ${BODY};`, "import { K } from './k';", 'K#'],
    [
      'a name at the end',
      `const K = class ${BODY};\nexport { K };`,
      "import { K } from './k';",
      'K#',
    ],
    ['the default', `export default class ${BODY}`, "import K from './k';", 'default#'],
    [
      'the default in parentheses',
      `export default (class ${BODY});`,
      "import K from './k';",
      'default#',
    ],
    [
      'the default by name',
      `const K = class ${BODY};\nexport default K;`,
      "import K from './k';",
      'K#',
    ],
  ])('%s of an ES module', async (_what, lib, statement, type) => {
    for (const ext of ['js', 'ts']) {
      const files = { [`k.${ext}`]: lib, [`use.${ext}`]: `${statement}\nnew K().m(); K.s();\n` };
      expect(callsIn(await graphOf(files), `use.${ext}`)).toEqual([
        `2 K -> k.${ext}/${type}`,
        `2 m -> k.${ext}/${type}m().`,
        `2 s -> k.${ext}/${type}s().`,
      ]);
    }
  });

  it.each([
    [
      'module.exports',
      `module.exports = class ${BODY};`,
      "const K = require('./k');",
      'module.exports#',
    ],
    [
      'module.exports, with a name of its own',
      `module.exports = class N ${BODY};`,
      "const K = require('./k');",
      'module.exports#',
    ],
    [
      'a name of exports',
      `exports.K = class ${BODY};`,
      "const { K } = require('./k');",
      'exports.K#',
    ],
    [
      'a name of module.exports',
      `module.exports.K = class ${BODY};`,
      "const K = require('./k').K;",
      'module.exports.K#',
    ],
    [
      'module.exports of a variable',
      `const K = class ${BODY};\nmodule.exports = K;`,
      "const K = require('./k');",
      'K#',
    ],
  ])('%s, by require', async (_what, lib, statement, type) => {
    const files = { 'k.js': lib, 'use.js': `${statement}\nnew K().m(); K.s();\n` };
    expect(callsIn(await graphOf(files), 'use.js').filter((line) => line.startsWith('2 '))).toEqual(
      [`2 K -> k.js/${type}`, `2 m -> k.js/${type}m().`, `2 s -> k.js/${type}s().`],
    );
  });

  // A type and a base are looked up by the name the importer gives them.
  it.each([
    ['a name', 'export const K = class', "import { K } from './k';", 'K#'],
    ['the default', 'export default class', "import K from './k';", 'default#'],
  ])('extended, and a type of an ES module: %s', async (_what, head, statement, type) => {
    const files = {
      'k.ts': `${head} ${BODY};\n`,
      'use.ts': [
        statement,
        'class M extends K {}',
        'new M().m(); M.s();',
        'function f(k: K) { k.m(); }',
        '',
      ].join('\n'),
    };
    const graph = await graphOf(files);
    expect(edgesOf(graph, 'INHERITS_FROM')).toEqual([`file:use.ts:TYPE_DECL:M -> k.ts/${type}`]);
    expect(callsIn(graph, 'use.ts')).toEqual([
      '3 M -> use.ts/M#',
      `3 m -> k.ts/${type}m().`,
      `3 s -> k.ts/${type}s().`,
      `4 m -> k.ts/${type}m().`,
    ]);
  });

  it.each([
    ['module.exports', "const K = require('./k');", 'module.exports#'],
    ['exports.K', "const { K } = require('./k');", 'exports.K#'],
  ])('extended, by require: %s', async (path, statement, type) => {
    const files = {
      'k.js': `${path} = class ${BODY};\n`,
      'use.js': `${statement}\nclass M extends K {}\nnew M().m(); M.s();\n`,
    };
    const graph = await graphOf(files);
    expect(edgesOf(graph, 'INHERITS_FROM')).toEqual([`file:use.js:TYPE_DECL:M -> k.js/${type}`]);
    expect(callsIn(graph, 'use.js').filter((line) => line.startsWith('3 '))).toEqual([
      '3 M -> use.js/M#',
      `3 m -> k.js/${type}m().`,
      `3 s -> k.js/${type}s().`,
    ]);
  });

  // The path nearest the class names it, as it does a function (BMO-263); what stands before gets that class.
  it.each([
    ['const K = exports.K', "const { K } = require('./k');", 'exports.K#', ['K -> K.']],
    ['var K = module.exports', "const K = require('./k');", 'module.exports#', ['K -> K.']],
    ['exports = module.exports', "const K = require('./k');", 'module.exports#', []],
  ])('%s = class, by require', async (head, statement, type, members) => {
    const files = {
      'k.js': `${head} = class ${BODY};\n`,
      'use.js': `${statement}\nnew K().m(); K.s();\n`,
    };
    const graph = await graphOf(files);
    expect(callsIn(graph, 'use.js').filter((line) => line.startsWith('2 '))).toEqual([
      `2 K -> k.js/${type}`,
      `2 m -> k.js/${type}m().`,
      `2 s -> k.js/${type}s().`,
    ]);
    const defined = edgesOf(graph, 'DEFINES').filter((e) => e.startsWith('file:k.js:MEMBER:'));
    expect(defined).toEqual(members.map((m) => `file:k.js:MEMBER:${m.replace('-> ', '-> k.js/')}`));
  });

  // Node: `N is not defined`; `export default class N` would bind it.
  it('the own name of a default class in parentheses is no name of the module', async () => {
    const source = 'export default (class N { static s() {} m() { N.s(); } });\nN.s();\n';
    expect(callsIn(await graphOf({ 'k.js': source }), 'k.js')).toEqual([
      '1 s -> k.js/default#s().',
      expect.stringMatching(/^2 s -> \? /),
    ]);
  });

  it.each([
    ['module.exports', 'module.exports#'],
    ['exports.K', 'exports.K#'],
    ['X.prototype.Y', 'X.prototype.Y#'],
  ])('its own name inside it is the class at %s', async (path, type) => {
    const source = `${path} = class N { m() { N.s(); new N().m(); } static s() {} };\nclass N { m() {} static s() {} }\n`;
    expect(callsIn(await graphOf({ 'k.js': source }), 'k.js')).toEqual([
      `1 s -> k.js/${type}s().`,
      `1 N -> k.js/${type}`,
      `1 m -> k.js/${type}m().`,
    ]);
  });

  it('module.exports may be a function or a class: a call of it runs either (518c)', async () => {
    const lib = `function f() {}\nmodule.exports = f;\nif (q) module.exports = class ${BODY};`;
    const files = { 'k.js': lib, 'use.js': "const K = require('./k');\nnew K();\n" };
    expect(callsIn(await graphOf(files), 'use.js').at(-1)).toBe(
      '2 K -> k.js/f(). | k.js/module.exports#',
    );
  });

  it('a method of one used as a value has its REFERENCES edge (loop 13 decision 596)', async () => {
    const files = {
      'k.js': 'exports.K = class { m() { on(this.n); } n() {} static s() {} };\nfunction on() {}\n',
      'use.js': "const { K } = require('./k');\nconst on = (f) => f();\non(K.s);\n",
    };
    expect(edgesOf(await graphOf(files), 'REFERENCES')).toEqual([
      'file:k.js:METHOD:exports.K.m -> k.js/exports.K#n().',
      'file:use.js:MODULE:$root -> k.js/exports.K#s().',
    ]);
  });
});
