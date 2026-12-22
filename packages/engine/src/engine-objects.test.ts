// BMO-272 (controller decision 528): calls through an object literal's variable, end to end through createEngine,
// the memory store and the resolvers, on one planted workspace in JavaScript and TypeScript. The JavaScript one
// runs as it stands, and each expected edge is the function the call then runs (ECMA-262 13.2.5.5, 13.3.2.1,
// 14.7.5.6, 16.2.1.6). `?` is a call whose function the source does not tell, with its reason; a call with two
// edges may run either.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

type Workspace = Readonly<Record<string, readonly string[]>>;

/** Both languages hold the same text but for the annotations of two parameters. */
const workspace = (ext: 'js' | 'ts'): Workspace => {
  const any = ext === 'ts' ? ': any' : '';
  return {
    'package.json': ['{ "type": "module" }'],
    [`util.${ext}`]: [
      `export const extend = (a${any}, b${any}) => {`, // 1
      '  for (const k in b) { a[k] = b[k]; }', // 2
      '  return a;', // 3
      '};', // 4
      `export function most(a${any}, b${any}) {`, // 5
      "  for (const k in b) { if (k !== 'off') a[k] = b[k]; }", // 6
      '}', // 7
    ],
    [`lib.${ext}`]: [
      "import * as Util from './util.js';", // 1
      'function ready() {}', // 2
      'export class Focus { go() {} }', // 3
      'const shared = { on() {}, off: ready };', // 4
      'export const all = {};', // 5
      'Util.extend(all, { ...shared, more() {}, off() {} });', // 6
      'export const some = {};', // 7
      'Util.most(some, { on: ready });', // 8
      'export const api = {', // 9
      '  ready, slide() { this.sync(); }, sync() {}, Focus,', // 10
      '  deep: { er() { this.sub(); }, sub: () => {} }, focus: new Focus(), n: 1,', // 11
      '};', // 12
    ],
    [`index.${ext}`]: [
      "export { api as default, all as every } from './lib.js';", // 1
      "export * from './lib.js';", // 2
    ],
    [`main.${ext}`]: [
      "import api, { every, some } from './index.js';", // 1
      "import * as lib from './lib.js';", // 2
      'api.ready();', // 3
      'api.slide();', // 4
      'api.deep.er();', // 5
      'api.focus.go();', // 6
      'lib.api.sync();', // 7
      'lib.api.deep.er();', // 8
      'every.on();', // 9
      'every.off();', // 10
      'every.more();', // 11
      'some.on();', // 12
      'function local() {', // 13
      '  const own = { ...api, sync() {}, run: lib.api.slide };', // 14
      '  own.sync();', // 15
      '  own.run();', // 16
      '  own.ready();', // 17
      '}', // 18
      'local();', // 19
      'const two = { a() {}, b: api.ready };', // 20
      'if (Math.random() < 0.5) two.a = api.ready;', // 21
      'two.a();', // 22
      'two.b();', // 23
      'let late = { a() {} };', // 24
      'if (Math.random() < 0.5) late = { a: api.ready };', // 25
      'late.a();', // 26
      'const { slide } = api;', // 27
      'const group = { api, lib };', // 28
      'group.api.ready();', // 29
      'group.lib.api.sync();', // 30
      'new lib.api.Focus();', // 31
      `function given(api${any}) { api.ready(); }`, // 32
      'given({ ready() {} });', // 33
    ],
  };
};

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<row> <callee> -> <what it runs, and the confidence>` of every call of `file`, in order of place. */
async function callsOf(files: Workspace, file: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-objects-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, text]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, `${text.join('\n')}\n`);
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
  const { nodes, edges } = await memory.readAll();
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) return [];
      const { startRow, startColumn } = loc.value.range;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => `${e.target.replaceAll('`', '')} ${String(e.data?.['confidence'])}`)
        .toSorted();
      const why = [n.data?.['resolution_status'], n.data?.['resolution_reason']]
        .filter((part) => typeof part === 'string')
        .join(' ');
      const what = runs.length > 0 ? runs.join(', ') : `? ${why}`;
      const text = `${String(startRow + 1)} ${String(n.data?.['callee_name'])} -> ${what}`;
      return [{ startRow, startColumn, text }];
    })
    .toSorted((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn)
    .map(({ text }) => text);
}

describe.each(['js', 'ts'] as const)(
  'a call through an object of the workspace (528, .%s)',
  (ext) => {
    it('runs what the object holds under the name, wherever the object is reached from', async () => {
      const main = `main.${ext}`;
      const lib = `lib.${ext}`;
      const unknown = '? unresolved receiver-unknown';
      expect(await callsOf(workspace(ext), main)).toEqual([
        `3 ready -> ${lib}/ready(). 0.8`,
        `4 slide -> ${lib}/api.slide(). 0.8`,
        `5 er -> ${lib}/api.deep.er(). 0.8`,
        `6 go -> ${lib}/Focus#go(). 0.8`,
        `7 sync -> ${lib}/api.sync(). 0.8`,
        `8 er -> ${lib}/api.deep.er(). 0.8`,
        // A COPY HELPER copies the spread's names and the literal's own, the later one last.
        `9 on -> ${lib}/shared.on(). 0.8`,
        `10 off -> ${lib}/all.off(). 0.8`,
        `11 more -> ${lib}/all.more(). 0.8`,
        // `most` leaves a name out, so what it copies is not told.
        `12 on -> ${unknown}`,
        `15 sync -> ${main}/local().own.sync(). 0.8`,
        `16 run -> ${lib}/api.slide(). 0.8`,
        // The spread object is another file's.
        `17 ready -> ${unknown}`,
        `19 local -> ${main}/local(). 0.9`,
        '21 random -> ? external builtin',
        `22 a -> ${lib}/ready(). 0.5, ${main}/two.a(). 0.5`,
        `23 b -> ${lib}/ready(). 0.8`,
        '25 random -> ? external builtin',
        `26 a -> ${unknown}`,
        `29 ready -> ${lib}/ready(). 0.8`,
        `30 sync -> ${lib}/api.sync(). 0.8`,
        `31 Focus -> ${lib}/Focus# 0.8`,
        // The parameter hides the import.
        `32 ready -> ${unknown}`,
        `33 given -> ${main}/given(). 0.9`,
      ]);
    });

    it('`this` in its functions is the object, unless they are copied beside another of the name', async () => {
      const lib = `lib.${ext}`;
      expect(await callsOf(workspace(ext), lib)).toEqual([
        `6 extend -> util.${ext}/extend(). 0.8`,
        `8 most -> util.${ext}/most(). 0.8`,
        // own.run() in main runs slide on an object with its own sync.
        '10 sync -> ? unresolved receiver-unknown',
        `11 sub -> ${lib}/api.deep.sub(). 0.8`,
        `11 Focus -> ${lib}/Focus# 0.9`,
      ]);
    });
  },
);

describe.each(['js', 'ts'] as const)('`this` in a function two objects hold (528, .%s)', (ext) => {
  // Each `this.b()` runs the b of the object the function is called on, which is not p's (F8). A JavaScript file
  // tells both objects (sprint 13Q2); in TypeScript the call refuses.
  const either = (file: string): string =>
    ext === 'js'
      ? `1 b -> ${file}/o.b(). 0.5, ${file}/p.b(). 0.5`
      : '1 b -> ? unresolved receiver-unknown';

  it.each<readonly [string, readonly string[]]>([
    ['by a spread', ['const o = { ...p, b() {} };', 'o.a();']],
    ['by its name', ['const o = { a: p.a, b() {} };', 'o.a();']],
    ['by a later write', ['const o = { b() {} };', 'o.a = p.a;', 'o.a();']],
  ])('%s', async (_what, lines) => {
    const file = `self.${ext}`;
    const files = { [file]: ['const p = { a() { this.b(); }, b() {} };', ...lines] };
    expect(await callsOf(files, file)).toEqual([
      either(file),
      `${String(lines.length + 1)} a -> ${file}/p.a(). 0.8`,
    ]);
  });

  it('a function read from an object of another file', async () => {
    const files = {
      [`lib.${ext}`]: ['export const p = { a() { this.b(); }, b() {} };'],
      [`main.${ext}`]: ["import { p } from './lib.js';", 'const o = { a: p.a, b() {} };', 'o.a();'],
    };
    expect((await callsOf(files, `lib.${ext}`))[0]).toBe('1 b -> ? unresolved receiver-unknown');
    expect(await callsOf(files, `main.${ext}`)).toEqual([`3 a -> lib.${ext}/p.a(). 0.8`]);
  });

  it('a declared function the file stores on both', async () => {
    const file = `self.${ext}`;
    const lines = [
      'function f() { this.b(); }',
      'const p = { b() {} };',
      'p.a = f;',
      'const o = { a: f, b() {} };',
      'o.a();',
    ];
    expect(await callsOf({ [file]: lines }, file)).toEqual([
      either(file),
      `5 a -> ${file}/f(). 0.8`,
    ]);
  });

  it('a name the other object does not write stays the first one’s', async () => {
    const file = `self.${ext}`;
    const lines = ['const p = { a() { this.b(); }, b() {} };', 'const o = { c: p.a };', 'p.a();'];
    expect(await callsOf({ [file]: lines }, file)).toEqual([
      `1 b -> ${file}/p.b(). 0.8`,
      `3 a -> ${file}/p.a(). 0.8`,
    ]);
  });

  it('a literal that a call takes beside an object, which may not be put on it', async () => {
    const file = `self.${ext}`;
    const lines = ['const o = { b() {} };', 'on(o, { a() { this.b(); } });'];
    expect((await callsOf({ [file]: lines }, file))[1]).toBe(
      '2 b -> ? unresolved receiver-unknown',
    );
  });
});

// ── loop 13, decision 560: an object that copies onto itself by a function of its own (sprint 13J0) ──

/** The parameters and body of a COPY HELPER. */
const COPY = '(a, b) { for (const k in b) a[k] = b[k]; return a; }';

const NOT = (name: string): string => `${name} -> ? unresolved receiver-unknown`;

const side = (name: string, other: string): readonly string[] => [
  `function mix${COPY}`,
  `const o = { ${name}() {} };`,
  'module.exports = o;',
  `mix(o, require('./${other}'));`,
  'o.x();',
  'o.y();',
];

describe('an object that copies onto itself (loop 13, decision 560)', () => {
  const OTHER = ['module.exports = { bar: function bar() { return 1; } };'];
  /** The calls of `file`, without those of `require` and `mix`. */
  const own = async (files: Workspace, file = 'a.js'): Promise<string[]> =>
    (await callsOf(files, file)).filter((row) => !/^\d+ (?:require|mix) /.test(row));

  it('the reported project: the pass answers, and every other call keeps its link', async () => {
    const files: Workspace = {
      'a.js': [
        'const u = {};',
        `u.extend = function extend${COPY};`,
        "u.extend(u, require('./other'));",
        'u.foo = function foo() { return 2; };',
        'function plain() { return 3; }',
        'plain();',
        'u.foo();',
        'u.bar();',
      ],
      'b.js': [
        `function mix${COPY}`,
        'const v = {};',
        "mix(v, require('./other'));",
        'v.foo = function foo() { return 2; };',
        'function plain2() { return 3; }',
        'plain2();',
        'v.foo();',
        'v.bar();',
      ],
      'other.js': OTHER,
    };
    expect(await own(files)).toEqual([
      '3 extend -> a.js/u.extend(). 0.8',
      '6 plain -> a.js/plain(). 0.9',
      '7 foo -> a.js/u.foo(). 0.8',
      '8 bar -> other.js/module.exports.bar(). 0.8',
    ]);
    expect(await own(files, 'b.js')).toEqual([
      '6 plain2 -> b.js/plain2(). 0.9',
      '7 foo -> b.js/v.foo(). 0.8',
      '8 bar -> other.js/module.exports.bar(). 0.8',
    ]);
  });

  /** `const u = { extend(a, b) {..}, foo() {} }`, then the lines, then calls of its three names. */
  const U = `const u = { extend${COPY}, foo() {} };`;
  const LAST = ['u.extend({}, {});', 'u.foo();', 'u.bar();'];
  const EXTEND = 'extend -> a.js/u.extend(). 0.8';
  const FOO = 'foo -> a.js/u.foo(). 0.8';
  const BAR = 'bar -> other.js/module.exports.bar(). 0.8';
  it.each<readonly [string, readonly string[], readonly string[], Workspace]>([
    ['a module', ["u.extend(u, require('./other'));"], [EXTEND, EXTEND, FOO, BAR], {}],
    [
      'a module that holds its function’s name: the copying call still runs its own',
      ["u.extend(u, require('./other'));"],
      [
        EXTEND,
        'extend -> a.js/u.extend(). 0.5, other.js/exports.extend(). 0.5',
        FOO,
        'bar -> other.js/exports.bar(). 0.8',
      ],
      { 'other.js': ['exports.extend = function () {};', 'exports.bar = function () {};'] },
    ],
    [
      'a module that may export any name',
      ["u.extend(u, require('./other'));"],
      [EXTEND, NOT('extend'), NOT('foo'), 'bar -> other.js/exports.bar(). 0.8'],
      { 'other.js': ['exports.bar = function () {};', 'exports[process.argv[2]] = exports.bar;'] },
    ],
    [
      'an untold object',
      ["u.extend(u, JSON.parse('{}'));"],
      [EXTEND, 'parse -> external', NOT('extend'), NOT('foo'), NOT('bar')],
      {},
    ],
    ['itself', ['u.extend(u, u);'], [EXTEND, EXTEND, FOO, NOT('bar')], {}],
    [
      'a spread of itself',
      ['u.extend(u, { ...u, bar() {} });'],
      [EXTEND, EXTEND, FOO, 'bar -> a.js/u.bar(). 0.8'],
      {},
    ],
    [
      'a literal with another function of the name',
      ['u.extend(u, { extend() {} });'],
      [EXTEND, 'extend -> a.js/u.extend(). 0.5, a.js/u.extend~1(). 0.5', FOO, NOT('bar')],
      {},
    ],
  ])('from %s', async (_what, lines, want, more) => {
    const files = { 'a.js': [U, ...lines, ...LAST], 'other.js': OTHER, ...more };
    const rows = (await own(files)).map((row) => row.replace(/^\d+ /, ''));
    expect(rows.map((row) => (row.startsWith('parse') ? 'parse -> external' : row))).toEqual(want);
  });

  it('Object.assign from itself, alone or in a literal', async () => {
    const lines = [U, 'Object.assign(u, u);', 'Object.assign(u, { ...u, bar() {} });', ...LAST];
    const rows = (await own({ 'a.js': lines })).filter((row) => !row.includes('assign'));
    expect(rows).toEqual([`4 ${EXTEND}`, `5 ${FOO}`, '6 bar -> a.js/u.bar(). 0.8']);
  });

  it('two objects that copy from each other, and two that do it by the other’s function', async () => {
    const shared = [
      `function mix${COPY}`,
      'const p = { a() {} }; const o = { b() {} };',
      'mix(p, o); mix(o, p);',
      'p.a(); p.b(); o.a(); o.b();',
    ];
    const four = ['a.js/p.a().', 'a.js/o.b().', 'a.js/p.a().', 'a.js/o.b().'];
    expect(await own({ 'a.js': shared })).toEqual(
      four.map((target, i) => `4 ${i % 2 === 0 ? 'a' : 'b'} -> ${target} 0.8`),
    );
    const each = [
      `const p = { copy${COPY}, a() {} }; const o = { copy${COPY}, b() {} };`,
      'p.copy(o, p); o.copy(p, o);',
      'p.a(); p.b(); o.a(); o.b();',
    ];
    const rows = (await own({ 'a.js': each })).filter((row) => row.startsWith('3 '));
    expect(rows).toEqual(four.map((t, i) => `3 ${i % 2 === 0 ? 'a' : 'b'} -> ${t} 0.8`));
  });

  it('the copying object is a module, read from another file', async () => {
    const files: Workspace = {
      'u.js': [U, "u.extend(u, require('./other'));", 'module.exports = u;'],
      'other.js': OTHER,
      'a.js': ["const u = require('./u');", 'u.foo();', 'u.bar();'],
    };
    expect(await own(files)).toEqual([
      '2 foo -> u.js/u.foo(). 0.8',
      '3 bar -> other.js/module.exports.bar(). 0.8',
    ]);
  });

  it('a helper that a copy brought copies too, and an importer finds what was copied', async () => {
    const files: Workspace = {
      'w.js': [`module.exports = { copy${COPY}, a() {} };`],
      'u.js': [
        `function mix${COPY}`,
        'const p = { a() {} }; const o = { b() {} };',
        "mix(o, require('./w'));",
        'o.copy(p, o);',
        'p.a(); p.b();',
        'module.exports = { o };',
      ],
      'a.js': ["const { o } = require('./u');", 'o.b(); o.a();'],
    };
    const [COPIED, A_OF_W] = ['w.js/module.exports.copy()', 'w.js/module.exports.a()'];
    expect(await own(files, 'u.js')).toEqual([
      `4 copy -> ${COPIED}. 0.8`,
      `5 a -> u.js/p.a(). 0.5, ${A_OF_W}. 0.5`,
      '5 b -> u.js/o.b(). 0.8',
    ]);
    expect(await own(files)).toEqual(['2 b -> u.js/o.b(). 0.8', `2 a -> ${A_OF_W}. 0.8`]);
  });

  it('a name written through a property whose value the file does not tell', async () => {
    const lines = ['const o = { a() {} };', "o.f = JSON.parse('{}');", 'o.f.m = function () {};'];
    const rows = await own({ 'a.js': [...lines, 'o.f.m();'] });
    expect(rows.at(-1)).toBe('4 m -> a.js/o.f.m(). 0.8');
  });

  it('a module that is a function with names of its own', async () => {
    const files: Workspace = {
      'other.js': ['function f() {}', 'f.bar = function () {};', 'module.exports = f;'],
      'a.js': [U, "u.extend(u, require('./other'));", ...LAST],
    };
    const rows = (await own(files)).map((row) => row.replace(/^\d+ /, ''));
    expect(rows).toEqual([EXTEND, EXTEND, FOO, 'bar -> other.js/f.bar(). 0.8']);
  });

  it('two modules, each copied onto the other', async () => {
    const files: Workspace = { 'a.js': side('x', 'b'), 'b.js': side('y', 'a') };
    const want = ['5 x -> a.js/o.x(). 0.8', '6 y -> b.js/o.y(). 0.8'];
    expect(await own(files)).toEqual(want);
    expect(await own(files, 'b.js')).toEqual(want);
  });
});
