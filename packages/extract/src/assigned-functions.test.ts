// BMO-263 and BMO-250 (controller decisions 514a to 514h): the functions code stores on a property of
// something the file names, through createExtractor on real trees in TypeScript and JavaScript: their
// SYMBOLs, the typeMembers entries that say what a name may hold, and RefSite.receiverObject. Every
// expected value is worked out by hand from assigned-functions.ts's header (PLACES, WRITES, SYMBOLS,
// MEMBERS, SITES), C-EXTRACT's docs and ECMA-262, never from running code:
// - 13.15.2: `a.p = b.p = v` stores one value under both names, the innermost target first.
// - 10.2.1.2: a function called as `o.m()` runs with o as `this`; 10.2.1.1: an arrow has none of its own.
// - 10.1.9.2: `o.m = v` makes or replaces o's own property; what it held before is gone.
// - 20.1.2.1, 20.1.2.4: Object.assign and Object.defineProperty write the first argument's properties.
// - Node's CommonJS wrapper: `exports` and `module.exports` start as one object, and `module.exports = v`
//   leaves `exports` behind.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const reg = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) reg.register(lang);
reg.freeze();
const load = async (r: { readonly wasmFile: string }) => ({
  ok: true as const,
  bytes: new Uint8Array(await readFile(join(WASM, r.wasmFile))),
  origin: r.wasmFile,
});
const service = createParseService({ registry: reg, source: { describe: () => WASM, load } });
afterAll(() => service.dispose());

async function extract(path: string, ...lines: readonly string[]): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const source = [...lines, ''].join('\n');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const out = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    if (out.file.syntaxError !== undefined) throw new Error(`${path}: ${out.file.syntaxError}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

/** An fqn less its file: `MODULE` for the module's own SYMBOL, `*` for the object no file tells. */
const short = (file: ExtractedFile, fqn: string): string =>
  fqn.replace(`\`${file.path}\`/`, '') || 'MODULE';

/** `<METHOD path> -> <fqn> <SYMBOL kind>` per inline METHOD that DEFINES a SYMBOL, in edge order. */
const stored = (file: ExtractedFile): string[] => {
  const inline = new Set(
    file.nodes
      .filter((n) => n.label === 'METHOD' && n.properties['inline'] === true)
      .map((n) => n.id),
  );
  const kinds = new Map(file.symbols.map((s) => [s.fqn, String(s.properties['kind'])]));
  return file.edges
    .filter((e) => e.type === 'DEFINES' && inline.has(e.from.key))
    .map(
      (e) =>
        `${e.from.key.replace(`file:${file.path}:METHOD:`, '')} -> ${short(file, e.to.key)} ${kinds.get(e.to.key) ?? 'NO SYMBOL'}`,
    );
};

/** `<owner> [own ]<name> -> <fqn>`, or `-> ?` for a name with an unknown value. No class declaration's. */
const members = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.typeFqn !== '*')
    .map((m) => {
      const shape =
        m.overwritten === true ? `${m.kind === 'property' ? '' : `${m.kind} `}?` : m.kind;
      const held = m.fqn === undefined ? shape : short(file, m.fqn);
      return `${short(file, m.typeFqn)} ${m.static ? 'own ' : ''}${m.name} -> ${held}`;
    });

/** The names listed under `*`, in channel order. */
const elsewhere = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? []).filter((m) => m.typeFqn === '*').map((m) => m.name);

/** `<row> <name parts> on <owner>[ own]` per call site that carries receiverObject, in source order. */
const sites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.receiverObject !== undefined)
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map(
      (s) =>
        `${String(s.position.row)} ${s.nameParts.join('.')} on ${short(file, s.receiverObject ?? '')}${s.receiverStatic === true ? ' own' : ''}`,
    );

const PATHS = ['src/a.ts', 'src/a.js'] as const;

describe('a stored function gets a SYMBOL its place names (514b)', () => {
  it.each(PATHS)('an object, a function, a class and their prototypes (%s)', async (path) => {
    const file = await extract(
      path,
      'export const app = {};', // 0
      'app.use = function use() {};',
      'app.get = () => {};', // 2
      'export function View() {}',
      'View.prototype.render = function () {};', // 4
      'View.create = function* () {};',
      'export class Box {}', // 6
      'Box.prototype.open = function () {};',
      'Box.make = () => {};', // 8
    );
    expect(stored(file)).toEqual([
      'app.use -> app.use(). function',
      'app.get -> app.get(). function',
      'View.prototype.render -> View.prototype.render(). method',
      'View.create -> View.create(). function',
      'Box.prototype.open -> Box#open(). method',
      'Box.make -> Box#make(). method',
    ]);
    expect(members(file)).toEqual([
      'app. own use -> app.use().',
      'app. own get -> app.get().',
      'View(). render -> View.prototype.render().',
      'View(). own create -> View.create().',
      'Box# open -> Box#open().',
      'Box# own make -> Box#make().',
    ]);
    expect(elsewhere(file)).toEqual([]);
  });

  it('the SYMBOL is local, in the file language, and each METHOD stays inline with one DEFINES', async () => {
    const file = await extract('src/a.js', 'const app = {};', 'app.use = function () {};');
    expect(file.symbols.find((s) => s.fqn === '`src/a.js`/app.use().')).toEqual({
      fqn: '`src/a.js`/app.use().',
      origin: 'local',
      language: 'javascript',
      properties: { kind: 'function' },
    });
    const id = 'file:src/a.js:METHOD:app.use';
    expect(file.nodes.find((n) => n.id === id)?.properties['inline']).toBe(true);
    expect(file.edges.filter((e) => e.type === 'DEFINES' && e.from.key === id)).toEqual([
      {
        type: 'DEFINES',
        from: { by: 'id', label: 'METHOD', key: id },
        to: { by: 'fqn', label: 'SYMBOL', key: '`src/a.js`/app.use().' },
        properties: {},
      },
    ]);
  });

  it.each([
    ['an object literal', 'const o = {};'],
    ['an array', 'const o = [];'],
    ['new', 'const o = new Map();'],
    ['a call', 'var o = Object.create(null);'],

    ['a class expression', 'const o = class {};'],
    ['a let never assigned again', 'let o = {};'],
    ['an assignment chain', 'var o = globalThis.o = {};'],
  ])('a variable given an object of its own is an owner: %s', async (_name, first) => {
    const file = await extract('src/a.js', first, 'o.m = function () {};');
    expect(stored(file)).toContain('o.m -> o.m(). function');
    expect(members(file)).toEqual(['o. own m -> o.m().']);
  });

  it('a const function is a declared one: its SYMBOL is the function, not a variable', async () => {
    const file = await extract('src/a.js', 'const o = () => {};', 'o.m = function () {};');
    expect(members(file)).toEqual(['o(). own m -> o.m().']);
  });

  it.each([
    ['an import', ["import o from './o.js';", 'o.m = function () {};']],
    ['a require', ["const o = require('./o.js');", 'o.m = function () {};']],
    ['another name for an object', ['const p = {};', 'const o = p;', 'o.m = function () {};']],
    ['a property of another object', ['const o = globalThis.o;', 'o.m = function () {};']],
    ['one of two objects', ['const o = globalThis.o || {};', 'o.m = function () {};']],
    ['a variable assigned again', ['let o = {};', 'o = {};', 'o.m = function () {};']],
    ['a name declared twice', ['var o = {};', 'function o() {}', 'o.m = function () {};']],
    ['an undeclared name', ['o.m = function () {};']],
    ['a parameter', ['const o = {};', 'function f(o) {', '  o.m = function () {};', '}']],
    ['a local', ['const o = {};', 'function f() {', '  const o = {};', '  o.m = () => {};', '}']],
    ['a deeper path', ['const o = { p: {} };', 'o.p.m = function () {};']],
    ['the top level this', ['this.m = function () {};']],
  ])('no SYMBOL and no entry for a name that is no owner there: %s', async (_name, lines) => {
    const file = await extract('src/a.js', ...lines);
    expect(stored(file)).toEqual([]);
    expect(members(file)).toEqual([]);
  });

  it('an ambient variable is no owner; a cast, an annotation and a quoted name change nothing', async () => {
    const file = await extract(
      'src/a.ts',
      'declare const host: any;',
      'host.m = function () {};',
      'const app = {} as any;',
      '(app as any).m = function () {};',
      'const api: Record<string, unknown> = {};',
      'api.m = (() => {}) as () => void;',
      "api['n'] = function () {};",
      "api['o p'] = function () {};",
    );
    expect(stored(file)).toEqual([
      'app.m -> app.m(). function',
      'api.m -> api.m(). function',
      'api.n -> api.n(). function',
    ]);
    expect(members(file)).toEqual([
      'app. own m -> app.m().',
      'api. own m -> api.m().',
      'api. own n -> api.n().',
    ]);
  });
});

describe('exports and module.exports (514b)', () => {
  it('are the module itself when nothing replaces them', async () => {
    const file = await extract(
      'src/a.js',
      'exports.parse = function () {};',
      'module.exports.format = () => {};',
      'exports.parse();',
      'module.exports.format();',
    );
    expect(stored(file)).toEqual([
      'exports.parse -> exports.parse(). function',
      'module.exports.format -> module.exports.format(). function',
    ]);
    expect(members(file)).toEqual([
      'MODULE own parse -> exports.parse().',
      'MODULE own format -> module.exports.format().',
    ]);
    expect(sites(file)).toEqual([
      '2 exports.parse on MODULE own',
      '3 module.exports.format on MODULE own',
    ]);
  });

  it('a chain with a variable makes all three one object, spelled as the code spells them', async () => {
    const file = await extract(
      'src/a.js',
      'var app = exports = module.exports = {};',
      'app.a = function () {};',
      'exports.b = function () {};',
      'module.exports.c = function () { this.a(); };',
    );
    expect(members(file)).toEqual([
      'app. own a -> app.a().',
      'app. own b -> exports.b().',
      'app. own c -> module.exports.c().',
    ]);
    expect(sites(file)).toEqual(['3 this.a on app. own']);
  });

  it('`module.exports = V` is the owner V names, and leaves `exports` behind unless the chain has it', async () => {
    const lines = ['exports.lost = function () {};', 'module.exports.kept = function () {};'];
    const make = 'function make() {}';
    expect(members(await extract('src/a.js', 'module.exports = make;', make, ...lines))).toEqual([
      'make(). own kept -> module.exports.kept().',
    ]);
    expect(
      members(await extract('src/a.js', 'exports = module.exports = make;', make, ...lines)),
    ).toEqual([
      'make(). own lost -> exports.lost().',
      'make(). own kept -> module.exports.kept().',
    ]);
    expect(members(await extract('src/a.js', 'module.exports = {};', ...lines))).toEqual([
      'MODULE own kept -> module.exports.kept().',
    ]);
  });

  it.each([
    ['a second whole write', ['module.exports = {};', 'if (x) module.exports = {};']],
    ['a whole write in a function', ['function f() { module.exports = {}; }']],
    ['a write of exports alone', ['exports = {};']],
    ['an ES module', ['export const x = 1;']],
    ['a declared exports', ["const exports = require('./o.js');"]],
  ])('are nothing after %s', async (_name, lines) => {
    const file = await extract('src/a.js', ...lines, 'exports.m = function () {};');
    expect(stored(file)).toEqual([]);
    expect(members(file)).toEqual([]);
  });
});

describe('what a name may hold (514e)', () => {
  it('several functions: one entry each, a taken name spelled m~1', async () => {
    const file = await extract(
      'src/a.js',
      'const app = {};',
      'function help() {}',
      'app.m = function () {};',
      'if (help) app.m = () => {};',
      'app.m = help;',
    );
    expect(stored(file)).toEqual([
      'app.m -> app.m(). function',
      'app.m:1 -> app.`m~1`(). function',
    ]);
    expect(members(file)).toEqual([
      'app. own m -> app.m().',
      'app. own m -> app.`m~1`().',
      'app. own m -> help().',
    ]);
  });

  it('a chain stores one function under every name, its SYMBOL named by the last target', async () => {
    const file = await extract(
      'src/a.js',
      'const app = {};',
      'const other = {};',
      'app.a = app.b = function () { this.b(); };',
      'app.c = other.d = function () { this.d(); };',
    );
    expect(stored(file)).toEqual(['app.b -> app.b(). function', 'other.d -> other.d(). function']);
    expect(members(file).toSorted()).toEqual([
      'app. own a -> app.b().',
      'app. own b -> app.b().',
      'app. own c -> other.d().',
      'other. own d -> other.d().',
    ]);
    // The second function runs with app or other as `this`.
    expect(sites(file)).toEqual(['2 this.b on app. own']);
  });

  it.each([
    ['null', 'app.m = null;'],
    ['undefined', 'app.m = undefined;'],
    ['void 0', 'app.m = void 0;'],
    ['an object', 'app.m = { a: 1 };'],
    ['a string', "app.m = 'x';"],
    ['an assigned key that is no function', 'Object.assign(app, { m: 1 });'],
    ['another name', 'app.n = wrap();'],
    ['a dynamic name', 'app[k] = wrap();'],
    ['another object', 'const b = {}; b.m = wrap();'],
    ['the prototype', 'app.prototype.m = wrap();'],
    ['a call that takes the object beside no literal', 'register(app, opts);'],
    ['a call with a literal of other keys', 'register(app, { n() {} });'],
    ['Object.setPrototypeOf', 'Object.setPrototypeOf(app, base);'],
    ['a destructuring target on another object', '[b.m] = x;'],
    [
      'a call beside an object functions are stored on',
      'const lib = {}; lib.m = f; mixin(app, lib);',
    ],
    ['a property of another name', "Object.defineProperty(app, 'n', { value: wrap() });"],
  ])('a write that gives m no other function leaves one entry: %s', async (_name, line) => {
    const file = await extract('src/a.js', 'const app = {};', 'app.m = function () {};', line);
    expect(members(file).filter((m) => m.startsWith('app. own m'))).toEqual([
      'app. own m -> app.m().',
    ]);
  });

  it.each([
    ['a call', 'app.m = wrap(app.m);'],
    ['a name that is no function', 'app.m = handler;'],
    ['a conditional', 'app.m = x ? f : g;'],
    ['new, which may give a callable proxy', 'app.m = new Proxy(f, {});'],
    ['an operator assignment', 'app.m ??= function () {};'],
    ['a destructuring target', '({ m: app.m } = x);'],
    ['an array pattern', '[app.m] = x;'],
    ['a for head', 'for (app.m of x) {}'],
    ['a quoted name', "app['m'] = wrap();"],
    ['defineProperty', "Object.defineProperty(app, 'm', { value: wrap() });"],
    ['Object.assign of a literal', 'Object.assign(app, { m: wrap() });'],
    ['a literal with a method, handed to another call', 'extend(app, { m() {} });'],
    ['Object.assign of any object', 'Object.assign(app, x);'],
  ])('an unknown value leaves one entry with no fqn: %s', async (_name, line) => {
    const file = await extract('src/a.js', 'const app = {};', 'app.m = function () {};', line);
    expect(members(file).filter((m) => m.startsWith('app. own m'))).toEqual(['app. own m -> ?']);
    expect(stored(file)).toContain('app.m -> app.m(). function');
  });

  it.each([
    ['a method', 'const app = { m() {} };'],
    ['a function', 'const app = { m: function () {} };'],
    ['a shorthand', 'const app = { m };'],
  ])("the variable's own literal gives m a value too: %s", async (_name, first) => {
    const file = await extract('src/a.js', first, 'app.m = function () {};');
    expect(members(file)).toEqual(['app. own m -> ?']);
  });

  it('a local that shares the name of a function declaration is an unknown value', async () => {
    const file = await extract(
      'src/a.js',
      'const app = {};',
      'function help() {}',
      'app.good = help;',
      'function set(help) { app.bad = help; app.bad = () => {}; }',
    );
    expect(members(file)).toEqual(['app. own good -> help().', 'app. own bad -> ?']);
  });

  it('a name with unknown values alone is listed for a class, which may declare it, and for nothing else', async () => {
    const file = await extract(
      'src/a.js',
      'export class Box { open() {} }',
      'Box.prototype.open = wrap();',
      'const app = {};',
      'app.open = wrap();',
    );
    expect(members(file)).toEqual(['Box# open -> Box#open().', 'Box# open -> ?']);
  });

  it("a class's declared method and the function stored over it are two entries", async () => {
    const file = await extract(
      'src/a.ts',
      'export class Box { open() {} }',
      'Box.prototype.open = function () {};',
    );
    expect(members(file)).toEqual(['Box# open -> Box#open().', 'Box# open -> Box#`open~1`().']);
  });

  it.each([
    ['a literal writes its keys', 'V.prototype = { constructor: V, m() {} };', ['m']],
    ['Object.create writes none', 'V.prototype = Object.create(Base.prototype);', []],
    ['anything else may hold every name', 'V.prototype = new Base();', ['m', 'n']],
  ])('replacing a prototype: %s', async (_name, line, unknown) => {
    const file = await extract(
      'src/a.js',
      'function V() {}',
      line,
      'V.prototype.m = function () {};',
      'V.prototype.n = function () {};',
      'V.make = function () {};',
    );
    const held = (m: string): string => (unknown.includes(m) ? '?' : `V.prototype.${m}().`);
    expect(members(file)).toEqual([
      `V(). m -> ${held('m')}`,
      `V(). n -> ${held('n')}`,
      'V(). own make -> V.make().',
    ]);
  });
});

describe('RefSite.receiverObject (514c)', () => {
  it.each(PATHS)(
    'this.m() in a function stored on an object, through arrows alone (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export const app = {};', // 0
        'app.m = function () {};',
        'app.run = function () {', // 2
        '  this.m();',
        '  [1].forEach(() => this.m());', // 4
        '  [1].forEach(function () { this.m(); });',
        '  return { go() { this.m(); } };', // 6
        '};',
        "app['x' + 1] = function () { this.other(); };", // 8
        'app.arrow = () => { this.m(); };',
        'this.m();', // 10
        'export function free() { this.m(); }',
      );
      expect(sites(file)).toEqual([
        '3 this.m on app. own',
        '4 this.m on app. own',
        '8 this.other on app. own',
      ]);
    },
  );

  it('this in a constructor function and on a prototype is the prototype, and its writes are too', async () => {
    const file = await extract(
      'src/a.js',
      'function View() {', // 0
      '  this.render();',
      '  this.late = function () { this.render(); };', // 2
      '}',
      'View.prototype.render = function () { this.late(); };', // 4
      'const Pane = function () { this.draw(); };',
      'Pane.prototype.draw = function () {};', // 6
      'function plain() { this.render(); }',
      'function outer() { function View() { this.render(); } }', // 8,
    );
    expect(stored(file)).toContain('View.this.late -> View.prototype.late(). method');
    expect(members(file)).toEqual([
      'View(). late -> View.prototype.late().',
      'View(). render -> View.prototype.render().',
      'Pane(). draw -> Pane.prototype.draw().',
    ]);
    expect(sites(file)).toEqual([
      '1 this.render on View().',
      '2 this.render on View().',
      '4 this.late on View().',
      '5 this.draw on Pane().',
    ]);
  });

  it('O.m(), O.prototype.m() and new O().m() where the file writes m there', async () => {
    const file = await extract(
      'src/a.js',
      'export const app = {};', // 0
      'app.m = function () {};',
      'export function View() {}', // 2
      'View.prototype.render = function () {};',
      'app.m();', // 4
      'app.none();',
      'new View().render();', // 6
      'new View().none();',
      'View.prototype.render();', // 8
      'View.render();',
      'export function f(app) { app.m(); }', // 10
      'app.m.call(null);',
      'export const g = () => app.m();', // 12
    );
    expect(sites(file)).toEqual([
      '4 app.m on app. own',
      '6 render on View().',
      '8 View.prototype.render on View().',
      '12 app.m on app. own',
    ]);
  });

  it('a class: this in a function stored on its prototype, whatever it calls, and its own methods untouched', async () => {
    const file = await extract(
      'src/a.js',
      'export class Box { open() { this.close(); } }',
      'Box.prototype.close = function () { this.open(); };',
      'Box.make = function () { this.make(); };',
      'new Box().close();',
    );
    expect(sites(file)).toEqual([
      '1 this.open on Box#',
      '2 this.make on Box# own',
      '3 close on Box#',
    ]);
  });

  it('never beside receiverType: a declared variable type answers, and `this` is still the object', async () => {
    const file = await extract(
      'src/a.ts',
      'class T { m() {} }',
      'const app: T = new T();',
      'app.m = function () { this.m(); };',
      'app.m();',
    );
    expect(sites(file)).toEqual(['2 this.m on app. own']);
    expect(file.refSites.filter((s) => s.receiverType === 'T').map((s) => s.position.row)).toEqual([
      3,
    ]);
  });
});

const OWN = './src/a';
const P = './src/p';
const Q = './src/q';
const APP = ['const app = {};', 'app.m = () => {};'];
const TWO = ["const p = require('./p.js');", "const q = require('./q.js');"];
const made = (...body: string[]): string =>
  `() => { const o = function () {}; ${body.join(' ')} return o; };`;

describe('names written on an object the file does not tell, under * (514d)', () => {
  it.each<[string, string[], string[]]>([
    [
      'a parameter, sorted, callable values alone',
      ['function f(o) { o.b = g(); o.a = () => {}; o.c = 1; }'],
      ['a', 'b'],
    ],
    ['an import', ["import o from './o.js';", 'o.a = () => {};'], ['a']],
    ['a package import', ["import o from 'pkg';", 'o.a = () => {};'], ['a']],
    ['what a call returns', ['function f() { const o = g(); o.a = () => {}; }'], ['a']],
    ['a deeper path', ['const o = {};', 'o.p.a = () => {};'], ['a']],
    ['this in a free function', ['function f() { this.a = () => {}; }'], ['a']],
    ['a destructuring target', ['function f(o) { [o.a] = g(); }'], ['a']],
    ['defineProperty', ["function f(o) { Object.defineProperty(o, 'a', g()); }"], ['a']],
    ['a local made there', ['function f() { const o = {}; o.a = () => {}; return o; }'], []],
    ['a local function', ['function f() { const o = () => {}; o.a = () => {}; return o; }'], []],
    ['a local assigned again', ['function f(p) { let o = {}; o = p; o.a = () => {}; }'], ['a']],
    ['a global', ['process.a = () => {};'], []],
    ['this in a class', ['class K { m() { this.a = () => {}; } }'], []],
    [
      'this in a callback in a class',
      ['class K { m() { g(function () { this.a = h(); }); } }'],
      ['a'],
    ],
    ['a dynamic name', ['function f(o, k) { o[k] = () => {}; }'], []],
  ])('%s', async (_name, lines, want) => {
    expect(elsewhere(await extract('src/a.js', ...lines))).toEqual(want);
  });

  it.each<[string, string[], string[]]>([
    ['one source onto a local brings one object along', [...TWO, made('mixin(o, p);')], []],
    [
      'names written on that local',
      [...TWO, made('mixin(o, p);', 'o.z = () => {};', 'o.y = 1;')],
      ['z'],
    ],
    ['the same source twice', [...TWO, made('mixin(o, p);', 'mixin(o, p);')], []],
    ['two sources onto a local', [...TWO, made('mixin(o, p);', 'mixin(o, q);')], [P, Q]],
    ['two sources in one call', [...TWO, made('mixin(o, p, q);')], [P, Q]],
    ['two sources onto a parameter', [...TWO, 'function f(o) { mixin(o, p, q); }'], [P, Q]],
    ['one source onto a parameter', [...TWO, 'function f(o) { mixin(o, p); }'], []],
    [
      'one source onto each of two locals',
      [...TWO, made('mixin(o, p);'), made('mixin(o, q);')],
      [],
    ],
    [
      'a source and an object of a package',
      [
        "const E = require('node:events').EventEmitter;",
        ...TWO,
        made('mixin(o, E.prototype);', 'mixin(o, p);'),
      ],
      [],
    ],
    [
      'a source and an object of any other package',
      ["import E from 'some-lib';", ...TWO, made('mixin(o, E, p);')],
      [P],
    ],
    [
      'a package onto an owner',
      ["const E = require('@scope/lib');", ...APP, 'mixin(app, E.api);'],
      [OWN, 'm'],
    ],
    [
      'two packages',
      ["import E from 'some-lib';", "import F from 'lib2';", 'const o = { z() {}, ...E, ...F };'],
      ['z'],
    ],
    [
      "a literal that spreads a subpath of Node's",
      ["import fs from 'fs/promises';", 'const o = { z() {}, ...fs };'],
      [],
    ],
    [
      'a package whose name starts like one of Node',
      ["import E from 'eventsource';", 'const o = { z() {}, ...E };'],
      ['z'],
    ],
    [
      'a literal that spreads a module of Node',
      ["import fs from 'fs';", 'const o = { z() {}, ...fs };'],
      [],
    ],
    ['a module onto an owner', [...APP, ...TWO, 'mixin(app, p);'], [OWN, 'm']],
    ['an owner onto a module', [...APP, ...TWO, 'mixin(p, app);'], [OWN, 'm']],
    [
      'an owner onto an owner',
      [...APP, 'const lib = {};', 'lib.n = f;', 'mixin(app, lib);'],
      ['m', 'n'],
    ],
    ['a property of a module is the module', [...TWO, 'mixin(p.proto, q);'], [P, Q]],
    ['Object.assign', [...TWO, 'Object.assign({}, p, q);'], [P, Q]],
    [
      'Object.assign onto an owner, from what is not shared',
      [...APP, 'Object.assign(app, x);'],
      [],
    ],
    ['a route: a string receives nothing', [...APP, ...TWO, "app.on('/', p, q);"], []],
    ['setPrototypeOf', [...APP, ...TWO, 'Object.setPrototypeOf(p, app);'], []],
    ['a call with no shared object after its first', [...APP, 'start(app, opts, done);'], []],
    ['a literal that spreads one', [...APP, 'const o = { z() {}, y: 1, ...app };'], ['z']],
    ['a literal that spreads two', [...TWO, 'const o = { z() {}, ...p, ...q };'], [P, Q, 'z']],
    ['a literal that spreads something else', ['function f(x) { return { z() {}, ...x }; }'], []],
  ])('a copy: %s', async (_name, lines, want) => {
    expect(elsewhere(await extract('src/a.js', ...lines))).toEqual(want);
  });

  it.each([
    ['./lib/app', './src/lib/app'],
    ['./app.js', './src/app'],
    ['./app.config', './src/app.config'],
    ['../app.mts', './app'],
    ['./lib/', './src/lib'],
    ['.', './src'],
    ['..', '.'],
  ])('the path of %s is %s', async (specifier, want) => {
    const file = await extract(
      'src/a.js',
      `const p = require('${specifier}');`,
      "const q = require('./zz.js');",
      'mixin({}, p, q);',
    );
    expect(elsewhere(file)).toEqual([want, './src/zz']);
  });
});

describe('what stays as it was', () => {
  it('Python, and a file that stores nothing, carry no key of this unit', async () => {
    const py = await extract('src/a.py', 'class A:', '    pass', 'A.m = lambda self: self.m()');
    expect(py.typeMembers).toBeUndefined();
    expect(sites(py)).toEqual([]);
    const ts = await extract('src/a.ts', 'export const x = 1;', 'x.toFixed();');
    expect('typeMembers' in ts).toBe(false);
    expect(ts.refSites.some((s) => 'receiverObject' in s)).toBe(false);
  });
});
