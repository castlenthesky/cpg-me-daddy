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
import { withoutUses } from '../test/without-uses';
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

/** The CONSTRUCTOR USES' owners (BMO-272, decision 530), which constructor-uses.test.ts reads. */
const ofUses = /^\*new|#(?:new|super)$/;

/**
 * `<owner> [own ]<name> -> <fqn>`, or `-> ?` for a name with an unknown value. No class declaration's, no field value
 * (BMO-268), and not that an object holds no other name (loop 13, decision 560), which commonjs-exports.test.ts reads.
 */
const members = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.typeFqn !== '*' && !m.typeFqn.endsWith('=') && !ofUses.test(m.typeFqn))
    .filter((m) => m.name !== '*' || m.settled !== true)
    .map((m) => {
      const shape =
        m.overwritten === true ? `${m.kind === 'property' ? '' : `${m.kind} `}?` : m.kind;
      const held =
        m.fqn === undefined ? (m.type ? short(file, m.type) : shape) : short(file, m.fqn);
      return `${short(file, m.typeFqn)} ${m.static ? 'own ' : ''}${m.name} -> ${held}`;
    });

/** The names listed under `*`, in channel order. */
const elsewhere = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? []).filter((m) => m.typeFqn === '*').map((m) => m.name);

/** `<row> <name parts> on <owner>[ own]` per call site that carries receiverObject, in source order. */
const sites = (file: ExtractedFile): string[] =>
  withoutUses(file)
    .refSites.filter((s) => s.receiverObject !== undefined)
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

    ['a let never assigned again', 'let o = {};'],
    ['an assignment chain', 'var o = globalThis.o = {};'],
  ])('a variable given an object of its own is an owner: %s', async (_name, first) => {
    const file = await extract('src/a.js', first, 'o.m = function () {};');
    expect(stored(file)).toContain('o.m -> o.m(). function');
    expect(members(file)).toEqual(['o. own m -> o.m().']);
  });

  // Loop 13 decision 617: `const o = class {}` is the class o, whose own property is a static method.
  it.each(['const o = class {};', 'class o {}'])('a class is no variable: %s', async (first) => {
    const file = await extract('src/a.js', first, 'o.m = function () {};');
    expect(stored(file)).toContain('o.m -> o#m(). method');
  });

  it('a const function is a declared one: its SYMBOL is the function, not a variable', async () => {
    const file = await extract('src/a.js', 'const o = () => {};', 'o.m = function () {};');
    expect(members(file)).toEqual(['o(). own m -> o.m().']);
  });

  it.each([
    ['an import', ["import o from './o.js';", 'o.m = function () {};']],
    ['a require', ["const o = require('./o.js');", 'o.m = function () {};']],
    ['a property of another object', ['const o = globalThis.o;', 'o.m = function () {};']],
    ['one of two objects', ['const o = globalThis.o || {};', 'o.m = function () {};']],
    ['a variable assigned again', ['let o = {};', 'o = {};', 'o.m = function () {};']],
    ['a name declared twice', ['var o = {};', 'function o() {}', 'o.m = function () {};']],
    ['an undeclared name', ['o.m = function () {};']],
    ['a parameter', ['const o = {};', 'function f(o) {', '  o.m = function () {};', '}']],
    ['the top level this', ['this.m = function () {};']],
  ])('no SYMBOL and no entry for a name that is no owner there: %s', async (_name, lines) => {
    const file = await extract('src/a.js', ...lines);
    expect(stored(file)).toEqual([]);
    expect(members(file)).toEqual([]);
  });

  // BMO-272 (decision 528b): a variable made by an object literal is an object of the file wherever it is
  // declared, and so is a literal in it.
  it.each([
    [
      'a local',
      ['const o = {};', 'function f() {', '  const o = {};', '  o.m = () => {};', '}'],
      'f.o.m -> f().o.m(). function',
      ['f().o. own m -> f().o.m().'],
    ],
    [
      'a deeper path',
      ['const o = { p: {} };', 'o.p.m = function () {};'],
      'o.p.m -> o.p.m(). function',
      ['o. own p -> o.p.', 'o.p. own m -> o.p.m().'],
    ],
  ])(
    'an object literal below the top level has both: %s',
    async (_name, lines, symbol, entries) => {
      const file = await extract('src/a.js', ...lines);
      expect(stored(file)).toEqual([symbol]);
      expect(members(file)).toEqual(entries);
    },
  );

  // `c` is `app` until the last line, so `c.m = ..` is the write that stays: m is not told (BMO-272, S4).
  it('a variable given an owner is another name for it; one assigned again, or given an import, is not', async () => {
    const file = await extract(
      'src/a.js',
      "import host from './host.js';",
      'const app = {};',
      'const a = app;',
      'const b = a;',
      'let c = app;',
      'const d = host;',
      'app.m = function () {};',
      'a.m = () => {};',
      'b.n = () => {};',
      'c.m = () => {};',
      'd.m = () => {};',
      'a.n();', // 11
      'c = host;',
    );
    expect(members(file)).toEqual(['app. own m -> ?', 'app. own n -> b.n().']);
    expect(sites(file)).toEqual(['11 a.n on app. own']);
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

  it('the keys of the literal `module.exports` is given are its own', async () => {
    const file = await extract(
      'src/a.js',
      'module.exports = { m: g, n: 1 };',
      'if (x) module.exports.m = function () {};',
      'module.exports.n = function () {};',
    );
    expect(members(file)).toEqual(['MODULE own m -> ?', 'MODULE own n -> module.exports.n().']);
  });

  it.each([
    ['a second whole write', ['module.exports = {};', 'if (x) module.exports = {};']],
    ['a write of exports alone', ['exports = {};']],
    ['an ES module', ['export const x = 1;']],
    ['a declared exports', ["const exports = require('./o.js');"]],
  ])('are nothing after %s', async (_name, lines) => {
    const file = await extract('src/a.js', ...lines, 'exports.m = function () {};');
    expect(stored(file)).toEqual([]);
    expect(members(file)).toEqual([]);
  });

  it('are no owner after a whole write in a function; what it exports until then has its SYMBOL (BMO-267)', async () => {
    const file = await extract(
      'src/a.js',
      'function f() { module.exports = {}; }',
      'exports.m = function () {};',
    );
    expect(stored(file)).toEqual(['exports.m -> exports.m(). function']);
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
    ['false', 'app.m = false;'],
    ['true', 'app.m = true;'],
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
    ['properties of other names', 'Object.defineProperties(app, { n: { value: wrap() } });'],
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
    ['defineProperties', "Object.defineProperties(app, { 'm': { value: f }, n: { get() {} } });"],
    ['Object.assign of a literal', 'Object.assign(app, { m: wrap() });'],
    ['Object.assign of any object', 'Object.assign(app, x);'],
  ])('an unknown value leaves one entry with no fqn: %s', async (_name, line) => {
    const file = await extract('src/a.js', 'const app = {};', 'app.m = function () {};', line);
    // `app. own m()` says that another call has what m holds (decision 532), not what that is.
    expect(members(file).filter((m) => m.startsWith('app. own m '))).toEqual(['app. own m -> ?']);
    expect(stored(file)).toContain('app.m -> app.m(). function');
  });

  // BMO-272 (decision 528b): the function of a literal has a SYMBOL, so m may hold either.
  it.each([
    ['a method', 'const app = { m() {} };'],
    ['a function', 'const app = { m: function () {} };'],
  ])("the variable's own literal gives m a value too: %s", async (_name, first) => {
    const file = await extract('src/a.js', first, 'app.m = function () {};');
    expect(members(file)).toEqual(['app. own m -> app.m().', 'app. own m -> app.`m~1`().']);
  });

  it("the variable's own literal holds a name nothing declares: m is unknown", async () => {
    const file = await extract('src/a.js', 'const app = { m };', 'app.m = function () {};');
    expect(members(file)).toEqual(['app. own m -> ?']);
  });

  it('a literal with a method, handed to another call: the call may store it (528c)', async () => {
    const lines = ['const app = {};', 'app.m = function () {};', 'extend(app, { m() {} });'];
    const file = await extract('src/a.js', ...lines);
    expect(members(file)).toEqual(['app. own m -> app.m().', 'app. own m -> app.`m~1`().']);
    expect((file.typeMembers ?? []).map((m) => m.by)).toEqual([undefined, 'extend']);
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
    ['Object.create writes none', 'V.prototype = Object.create(Base.prototype);', []],
    ['what comes after another value stays', 'V.prototype = new Base();', ['m']],
    ['and so after Object.assign', 'Object.assign(V.prototype, x);', ['m']],
    ['in a block, any name may be gone', 'if (x) { V.prototype = new Base(); }', ['m', 'n']],
    ['in a function too', 'function f() { Object.assign(V.prototype, x); }', ['m', 'n']],
  ])('replacing a prototype: %s', async (_name, line, unknown) => {
    const file = await extract(
      'src/a.js',
      'function V() {}',
      'V.prototype.m = function () {};',
      line,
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

  it('replacing a prototype: a literal writes its keys', async () => {
    const file = await extract(
      'src/a.js',
      'function V() {}',
      'V.prototype.m = function () {};',
      'V.prototype = { constructor: V, m() {} };',
    );
    expect(members(file)).toEqual([
      'V(). m -> V.prototype.m().',
      'V(). m -> V.prototype.`m~1`().',
      'V(). constructor -> V().',
    ]);
  });

  // x is copied after a and before b (20.1.2.1), so a may be one of x's and b is not.
  it("the variable's own Object.assign: the keys of every literal it is given", async () => {
    const file = await extract(
      'src/a.js',
      'const app = Object.assign({ a() {} }, x, { b() {} });',
      'app.a = () => {};',
      'app.b = () => {};',
      'app.c = () => {};',
    );
    expect(members(file)).toEqual([
      'app. own a -> ?',
      'app. own b -> app.b().',
      'app. own b -> app.`b~1`().',
      'app. own c -> app.c().',
    ]);
  });

  it('this.m = V in a function stored on an object writes that object', async () => {
    const file = await extract(
      'src/a.js',
      'const app = {};',
      'app.m = function () {};',
      'app.init = function () { this.m = wrap(); this.late = () => {}; };',
    );
    expect(members(file)).toEqual([
      'app. own m -> ?',
      'app. own init -> app.init().',
      'app. own late -> app.late().',
    ]);
    expect(elsewhere(file)).toEqual([]);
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

  it('an own function comes before the declared type of the variable; other names keep the type', async () => {
    const file = await extract(
      'src/a.ts',
      'class T { m() {} n() {} }',
      'const app: T = new T();',
      'app.m = function () { this.m(); this.n(); };',
      'app.m();',
      'app.n();',
    );
    expect(sites(file)).toEqual([
      '2 this.m on app. own',
      '2 this.n on app. own',
      '3 app.m on app. own',
    ]);
    const typed = file.refSites.filter((s) => s.receiverType !== undefined);
    expect(typed.map((s) => `${String(s.position.row)} ${s.nameParts.join('.')}`)).toEqual([
      '4 app.n',
    ]);
  });

  it('a name with no stored function leaves the site as it was: its declared type still answers', async () => {
    const file = await extract(
      'src/a.ts',
      'interface Codec { decode(): void; encode(): void }',
      'const codec: Codec = { decode() {}, encode() {} };',
      'codec.encode = wrap();',
      'codec.decode();',
      'codec.encode();',
    );
    expect(sites(file)).toEqual([]);
    expect(file.refSites.filter((s) => s.receiverType === 'Codec')).toHaveLength(2);
  });

  it('a declared function the top level stores: its `this` is that object, or what `new` makes when the file names its prototype', async () => {
    const file = await extract(
      'src/a.js',
      'function use() { this.mount(); }', // 0
      'const app = {};',
      'app.use = app.add = use;',
      'app.mount = function () {};',
      'exports.View = View;',
      'function View() { this.draw(); }', // 5
      'View.prototype.draw = function () {};',
      'const other = {};',
      'function both() { this.mount(); }', // 8
      'app.both = both;',
      'other.both = both;',
      'function inside() { this.mount(); }', // 11
      'function f() { app.inside = inside; }',
    );
    expect(sites(file)).toEqual(['0 this.mount on app. own', '5 this.draw on View().']);
  });

  it('a declared `this` parameter says what `this` is: not the object the function is stored on', async () => {
    const file = await extract(
      'src/a.ts',
      'export const handlers = {} as any;',
      'handlers.remove = function () {};',
      'handlers.click = function (this: Widget) { this.remove(); };', // 2
      'handlers.tap = use;',
      'function use(this: Widget) { (() => this.remove())(); }', // 4
      'export function View(this: Widget) { this.remove(); }',
      'View.prototype.remove = function () {};',
      'handlers.plain = function (that: Widget) { this.remove(); };', // 7
    );
    expect(sites(file)).toEqual(['7 this.remove on handlers. own']);
  });

  it('a function stored on an object and on its prototype runs with either as `this`', async () => {
    const file = await extract(
      'src/a.js',
      'function V() {}',
      'V.m = V.prototype.m = function () { this.n(); };',
      'V.n = () => {};',
      'V.prototype.n = () => {};',
    );
    expect(sites(file)).toEqual([]);
  });

  it.each(PATHS)(
    "v.m() where v is a variable that holds a new O: O's prototype, after v's own (%s)",
    async (path) => {
      const file = await extract(
        path,
        'export function View() {}',
        'View.prototype.render = function () {};',
        'const v = new View();',
        'v.render();', // 3
        'v.other();',
        'function f() { const w = new View(); w.render(); }', // 5
        'function g() { let w = new View(); w = h(); w.render(); }',
        'function h(v) { v.render(); }',
        'const own = new View();',
        'own.render = () => {};',
        'own.render();', // 10
      );
      expect(sites(file)).toEqual([
        '3 v.render on View().',
        '5 w.render on View().',
        '10 own.render on own. own',
      ]);
    },
  );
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
    ['a value no call can run', ['function f(o) { o.a = true; o.b = false; o.c = null; }'], []],
    [
      'defineProperties',
      ['function f(o) { Object.defineProperties(o, { a: { value: 1 } }); }'],
      ['a'],
    ],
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
      'a local given a literal that spreads one',
      [...TWO, '() => { const o = { ...p }; o.z = () => {}; return o; };'],
      ['z'],
    ],
    [
      'and then another source',
      [...TWO, '() => { const o = { ...p }; mixin(o, q); return o; };'],
      [P, Q],
    ],
    [
      'an owner given a literal that spreads one',
      [...TWO, 'const o = { ...p };', 'o.z = () => {};', 'o.y = 1;'],
      ['z'],
    ],
    [
      'and then one more',
      [...TWO, 'const o = { ...p };', 'o.z = () => {};', 'mixin(o, q);'],
      [OWN, P, Q, 'z'],
    ],
    [
      'an owner given Object.assign',
      [...TWO, 'const o = Object.assign({ x() {} }, p, { y() {} });', 'o.z = () => {};'],
      ['x', 'y', 'z'],
    ],
    [
      'an owner given what another call was given first',
      [...TWO, 'const o = extend({}, p);', 'o.z = () => {};'],
      ['z'],
    ],
    ['two calls onto a parameter', [...TWO, 'function f(o) { mixin(o, p); mixin(o, q); }'], [P, Q]],
    ['a literal beside a source', [...TWO, 'mixin({}, p, { z() {}, y: 1 });'], ['z']],
    [
      'a literal assigned to a local',
      [...TWO, made('mixin(o, p);', 'Object.assign(o, { z() {} });')],
      ['z'],
    ],
    [
      'Object.assign onto what the file does not tell',
      [...TWO, 'function f(o) { Object.assign(o, p); }'],
      [P],
    ],
    [
      'Object.assign of an owner onto it',
      [...APP, 'function f(o) { Object.assign(o, app); }'],
      [OWN, 'm'],
    ],
    ['Object.assign of one onto a literal', [...TWO, 'f(Object.assign({}, p));'], []],
    ['Object.assign of one onto a local made there', [...TWO, made('Object.assign(o, p);')], []],
    [
      "an owner's literal keys count as its names",
      [...APP, 'const lib = { n() {}, k: 1 };', 'mixin(app, lib);'],
      ['m', 'n'],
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

/** The names under `*`, and whether each is `certain`. */
const marked = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.typeFqn === '*')
    .map((m) => `${m.name}${m.certain === true ? ' certain' : ''}`);
/** The names under `*` where a parameter is given `value` under `m`. */
const givenName = async (value: string): Promise<string[]> =>
  elsewhere(await extract('src/a.js', `function h(q, r) { q.m = ${value}; }`));

// BMO-272 (decision 530): a reader that has an object at hand asks whether some object the file does not tell
// was given the name; one that only knows a `this` asks whether any was.
describe('names under the owner `*`: on told objects alone, or not (530b)', () => {
  // o holds p's function, whose `this` is then p or o.
  const SHARED = ['const p = { a() {} };', 'const o = { a: p.a, b() {} };'];

  it.each<readonly [string, string, readonly string[]]>([
    ['the names of an object that holds the function of another', '', ['a certain', 'b certain']],
    ['one is written on a parameter too', 'function h(q) { q.b = g(); }', ['a certain', 'b']],
    ['on what a call gives', 'g().a = () => {};', ['a', 'b certain']],
    [
      'copied onto a parameter',
      'function h(q) { Object.assign(q, { b() {} }); }',
      ['a certain', 'b'],
    ],
    ['another name', 'function h(q) { q.c = g(); }', ['a certain', 'b certain', 'c']],
    // A value tells an instance's class alone, so no object lists what x was given.
    [
      'on an instance that has the functions of an object',
      'class X {} function h() { const x = new X(); Object.assign(x, o); x.b = g(); }',
      ['a certain', 'b'],
    ],
  ])('%s', async (_what, line, want) => {
    expect(marked(await extract('src/a.js', ...SHARED, line))).toEqual(want);
  });
});

describe('a value an operator gives (530b, ECMA-262 13.10, 13.11, 13.15.3)', () => {
  it.each('+ - * / % ** << >> >>> & | ^ < > <= >= == != === !== in instanceof'.split(' '))(
    'q %s r is no function, so the name is given none',
    async (operator) => {
      expect(await givenName(`q ${operator} r`)).toEqual([]);
    },
  );

  it.each(['&&', '||', '??'])('q %s r is one of the two', async (operator) => {
    expect(await givenName(`q ${operator} r`)).toEqual(['m']);
  });
});

/** Each name under `*`, with the one object it is from. */
const from = async (...source: string[]): Promise<string[]> => {
  const file = await extract('src/a.js', ...source);
  return (file.typeMembers ?? [])
    .filter((m) => m.typeFqn === '*')
    .map(({ name, type }) => `${name}: ${type?.replace('`src/a.js`/', '') ?? 'none'}`);
};

// Loop 13, sprint 13P: `this.m()` in a function of o has to know whether the m under `*` is o's own.
describe('the one object a name under the owner `*` is from', () => {
  const TAKES = ['const p = { a() {} };', 'const o = { a: p.a, b() {} };'];

  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['an object that holds the function of another', TAKES, ['a: o.', 'b: o.']],
    [
      'two such objects, a name in both',
      [...TAKES, 'const q = { t: p.a, b() {} };'],
      ['a: o.', 'b: none', 't: q.'],
    ],
    [
      'an object with a declared function that another is given',
      ['function sh() {}', 'const o = { sh, b() {} };', 'const w = {};', 'w.sh = sh;'],
      ['b: o.', 'sh: o.'],
    ],
    [
      'a name written on an object the file does not tell too',
      [...TAKES, 'function h(q) { q.b = g(); }'],
      ['a: o.', 'b: none'],
    ],
    [
      'a name copies bring together',
      [...TAKES, 'const r = { b() {} };', 'const s = Object.assign({}, r, p);'],
      ['a: none', 'b: none'],
    ],
  ])('%s', async (_what, source, want) => {
    expect(await from(...source)).toEqual(want);
  });
});
