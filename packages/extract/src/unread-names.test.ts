// METHOD.name_unread and MODULE.private_names (loop 13 decision 625; schema version 24; exported and public
// functions since version 28, loop 14 decision 665): what a file says of the names of its functions, for
// cpg analyze's unused-function. Expected values come by hand from the
// rules at the head of unread-names.ts, and those from the languages:
// - ECMA-262: a module's top-level bindings are its own, a script's are the page's; a `#m` is named only as
//   `#m` and only inside its class; a direct `eval` reads any binding in scope;
// - the TypeScript handbook (JSX, JSDoc): a JSX pragma or a JSX transform calls a function the file may not
//   name, and `typeof f` in a JSDoc type reads f;
// - the Python reference (6.2.1): `__m` is `_C__m` outside class C; `getattr` and its kin take any string; a
//   metaclass is called with the class's namespace (3.3.3), and so holds every method.
// A name read by mistake costs a finding; one missed makes a wrong one. So `reads` below is the longer list.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

async function extract(source: string, path: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** The METHODs in source order, `<name>` or, when it holds the property, `<name>=<name_unread>`. */
async function methodsOf(source: string, path: string): Promise<string[]> {
  const file = await extract(source, path);
  return file.nodes
    .filter((n) => n.label === 'METHOD')
    .toSorted(
      (a, b) => a.range.startRow - b.range.startRow || a.range.startColumn - b.range.startColumn,
    )
    .map(({ properties: p }) => {
      const mark = Object.hasOwn(p, 'name_unread') ? `=${String(p['name_unread'])}` : '';
      return `${String(p['name'])}${mark}`;
    });
}

/** The MODULE's private_names, or 'absent' when it has no such property. */
async function privateNames(source: string, path = 'a.py'): Promise<unknown> {
  const { nodes } = await extract(source, path);
  const properties = nodes.find((n) => n.label === 'MODULE')?.properties ?? {};
  return Object.hasOwn(properties, 'private_names') ? properties['private_names'] : 'absent';
}

describe('METHOD.name_unread: TypeScript and JavaScript', () => {
  it.each([
    ['a function declaration', 'function f() {}', ['f=true']],
    ['an async one', 'async function f() {}', ['f=true']],
    ['a generator', 'function* f() {}', ['f=true']],
    ['a const arrow', 'const f = () => 1;', ['f=true']],
    ['a const function expression', 'const f = function () {};', ['f=true']],
    ['a function in a function', 'function g() { function f() {} }\ng();', ['g', 'f=true']],
    ['a const function in one', 'function g() { const f = () => 1; }\ng();', ['g', 'f=true']],
    ['a function in a method', 'new (class { m() { function f() {} } })();', ['m', 'f=true']],
    ['a private method', 'export class C { #m() {} }', ['#m=true']],
    ['a static async private one', 'export class C { static async #m() {} }', ['#m=true']],
    ['a private generator', 'export class C { *#m() {} }', ['#m=true']],
    [
      'every overload of a function',
      'function f(a: string): void;\nfunction f(a: number): void;\nfunction f(a: unknown) {}',
      ['f=true', 'f=true', 'f=true'],
    ],
    [
      'two functions of one name',
      'export function a() { function f() {} }\nexport function b() { function f() {} }',
      ['a=true', 'f=true', 'b=true', 'f=true'],
    ],
    [
      'the private methods of two classes that share a name',
      'export class A { #m() {} }\nexport class B { #m() {} }',
      ['#m=true', '#m=true'],
    ],
    ['names beyond ASCII', 'function größe() {}\nfunction grö() {}', ['größe=true', 'grö=true']],
  ])('marks %s that no code names', async (_what, source, want) => {
    expect(await methodsOf(`export {};\n${source}\n`, 'a.ts')).toEqual(want);
  });

  it.each([
    ['a public method', 'export class C { m() {} }', ['m']],
    ["TypeScript's private method", 'export class C { private m() {} }', ['m']],
    ['a constructor', 'export class C { constructor() {} }', ['constructor']],
    ['private accessors', 'export class C { get #a() { return 1; } set #b(v) {} }', ['#a', '#b']],
    ['a member of an object', 'export const o = { f() {} };', ['f']],
    ['an arrow in an object', 'export const o = { f: () => 1 };', ['f']],
    [
      'a function in an object in a function',
      'export function g() { const o = { f: function () {} }; }',
      ['g=true', 'f'],
    ],
  ])('never marks %s', async (_what, source, want) => {
    expect(await methodsOf(`${source}\n`, 'a.ts')).toEqual(want);
  });

  const F = 'function f() {}\n';
  it.each([
    ['a call', 'f();'],
    ['a call in parentheses', '(f)();'],
    ['a call in an arrow in a loop at the top level', 'for (const x of [1]) [x].map((y) => f(y));'],
    ['a call of its own', 'const g = 1;\n{ f(); }'],
    ['an optional call', 'f?.();'],
    ['a construction', 'new f();'],
    ['a tag of a template', 'f`x`;'],
    ['an argument', 'setTimeout(f, 1);'],
    ['a shorthand property', 'export const o = { f };'],
    ['a value of a property', 'export const o = { g: f };'],
    ['a computed key', 'export const o = { [f.name]: 1 };'],
    ['a member of it', 'f.x = 1;'],
    ['a substitution in a template', 'export const s = `${f}`;'],
    ['a substitution in a type', 'export type T = ReturnType<typeof f>;'],
    ['a decorator', 'export class C { @f m() {} }'],
    ['a class it is the base of', 'export class C extends f {}'],
    ['an assignment to it', 'f = null;'],
    ['a default of a parameter', 'export function g(x = f) {}'],
    ['a namespace it merges with', 'namespace f { export const x = 1; }'],
    ['another binding of the name', 'export function g(f) { return f; }'],
    ['CommonJS exports', 'exports.g = f;'],
    ['a name beyond ASCII beside it', 'export const ö = f;'],
  ])('%s reads the name', async (_what, use) => {
    const got = await methodsOf(`export {};\n${F}${use}\n`, 'a.ts');
    expect(got.filter((name) => name.startsWith('f'))).toEqual(['f']);
  });

  it('a call inside the function itself reads it, and one use keeps every function of the name', async () => {
    expect(await methodsOf('export {};\nfunction f() { f(); }\n', 'a.ts')).toEqual(['f']);
    expect(
      await methodsOf(
        'export function a() { function f() {} }\nexport function b() { function f() {} f(); }\n',
        'a.ts',
      ),
    ).toEqual(['a=true', 'f', 'b=true', 'f']);
  });

  it.each([
    ['a comment', '// f() is gone\n/* f */ /** {@link f} */'],
    ['a string', 'export const s = \'f\' + "f";'],
    ['the text of a template', 'export const s = `f ${1} f`;'],
    ['a regular expression', 'export const s = /f/f;'],
    ['a property', 'export const s = Math.f;'],
    ['a call of a property', 'Math.f();'],
    ['a key', 'export const s = { f: 1 };'],
    ['a method of the name', 'export class C { f() {} }'],
    ['a private name', 'export class C { #f = 1; g() { return this.#f; } }'],
    ['a label', 'f: for (;;) break f;'],
    ['a longer word', 'export const fx = 1, xf = 2, $f = 3, f$ = 4, _f = 5, f1 = 6;'],
    ['a longer word beyond ASCII', 'export const fö = 1, öf = 2;'],
  ])('%s does not read it', async (_what, other) => {
    const got = await methodsOf(`export {};\n${F}${other}\n`, 'a.ts');
    expect(got[0]).toBe('f=true');
  });

  it('JSX: an element reads its name, text does not', async () => {
    const source =
      'export {};\nconst F = () => null;\nconst G = () => null;\nconst K = () => null;\n' +
      'export const e = <F>G <K.x /></F>;\n';
    expect(await methodsOf(source, 'a.tsx')).toEqual(['F', 'G=true', 'K']);
  });

  it.each([
    ['@jsx', '/** @jsx f */'],
    ['@jsxFrag', '/* @jsxFrag f */'],
    ['typeof in a JSDoc type', '/** @type {ReturnType<typeof f>} */'],
  ])('a comment with %s reads the name after it', async (_what, comment) => {
    expect(await methodsOf(`${comment}\nexport let x;\nfunction f() {}\n`, 'a.jsx')).toEqual(['f']);
  });

  it('in a file with JSX, a function named as a JSX transform calls one is read; elsewhere it is not', async () => {
    const names = ['h', 'jsx', 'jsxs', 'jsxDEV', 'createElement', 'Fragment', 'render'];
    const functions = `export {};\n${names.map((n) => `function ${n}() {}`).join('\n')}\n`;
    expect(await methodsOf(`${functions}export const e = <div />;\n`, 'a.jsx')).toEqual([
      ...names.slice(0, -1),
      'render=true',
    ]);
    expect(await methodsOf(functions, 'a.jsx')).toEqual(names.map((n) => `${n}=true`));
  });

  it.each([
    ['this', 'g() { this.#m(); }'],
    ['another object', 'g(o) { o.#m(); }'],
    ['the class', 'static g() { C.#m(); }'],
    ['a value', 'g() { return this.#m; }'],
    ['a test of an object', 'g(o) { return #m in o; }'],
    ['an optional chain', 'g(o) { return o?.#m(); }'],
  ])('a private method is read through %s', async (_what, member) => {
    expect(await methodsOf(`export class C { #m() {} ${member} }\n`, 'a.ts')).toEqual(['#m', 'g']);
  });

  it('and by nothing else of the same letters', async () => {
    const source =
      "export class C { #m() {} g(m) { this.m(); this['#m'](); return m; } }\n// this.#m()\n" +
      'export const s = `.#m`;\n';
    expect(await methodsOf(source, 'a.ts')).toEqual(['#m=true', 'g']);
  });

  it.each([
    ['before it', '@reg #m() {}'],
    ['called, on a static one', '@reg() static #m() {}'],
    ['with a comment between', '@reg\n  /* why */\n  #m() {}'],
    ['the first of two', '@reg @other #m() {}'],
  ])(
    'a private method with a decorator %s is not marked, the next one is',
    async (_what, member) => {
      const source = `import { reg, other } from './b';\nother;\nexport class C {\n  ${member}\n  #n() {}\n}\n`;
      expect(await methodsOf(source, 'a.ts')).toEqual(['#m', '#n=true']);
      expect(await methodsOf(source, 'a.js')).toEqual(['#m', '#n=true']);
    },
  );

  it("a public member's decorator is not the next member's", async () => {
    const source = "import { reg } from './b';\nexport class C {\n  @reg a() {}\n  #m() {}\n}\n";
    expect(await methodsOf(source, 'a.ts')).toEqual(['a', '#m=true']);
  });

  it.each([
    ['an import', 'a.js', "import './b.js';"],
    ['an export', 'a.js', 'export const x = 1;'],
    ['an export from', 'a.js', "export * from './b.js';"],
    ['import.meta', 'a.js', 'console.log(import.meta.url);'],
    ['module.exports', 'a.js', 'module.exports = 1;'],
    ['a member of module.exports', 'a.js', 'module.exports.x = 1;'],
    ['exports', 'a.js', 'exports.x = 1;'],
    ['a #! line', 'a.js', '#!/usr/bin/env node'],
    ['an .mjs name', 'a.mjs', ''],
    ['a .cjs name', 'a.cjs', ''],
    ['an .mts name', 'a.mts', ''],
    ['a .cts name', 'a.cts', ''],
  ])('a file is a module by %s: its top level is its own', async (_what, path, line) => {
    expect(await methodsOf(`${line}\nfunction f() {}\nconst g = () => 1;\n`, path)).toEqual([
      'f=true',
      'g=true',
    ]);
  });

  it.each([
    ['nothing', 'a.js', ''],
    ['nothing, in TypeScript', 'a.ts', ''],
    ['a dynamic import', 'a.js', "import('./b.js');"],
    // Electron's pages and RequireJS's have a require, and share their globals.
    ['a require', 'a.js', "const { ipcRenderer } = require('electron');"],
    ['a bare require', 'a.js', "require('./b');"],
    ["RequireJS's require", 'a.js', "require(['app'], function (app) { app.start(); });"],
    [
      'exports only where there is a module',
      'a.js',
      "if (typeof module !== 'undefined') module.exports = { x: 1 };",
    ],
    ['the same in braces', 'a.js', "if (typeof exports === 'object') {\n  exports.x = 1;\n}"],
    [
      'a wrapper for every loader',
      'a.js',
      "(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.X = factory();\n})(this, function () {});",
    ],
    ['a read of module.exports', 'a.js', 'console.log(module.exports);'],
    ['an export of a namespace alone', 'a.ts', 'namespace App { export const x = 1; }'],
    ['a comment', 'a.js', '// import.meta, module.exports = 1'],
    ['a string', 'a.js', "'import.meta';"],
    ['another object with exports', 'a.js', 'my.exports = 1;'],
  ])('a file with %s is a script: its functions are globals', async (_what, path, line) => {
    const got = await methodsOf(`${line}\nfunction f() {}\nconst g = () => 1;\n`, path);
    expect(got.filter((name) => /^[fg]/.test(name))).toEqual(['f', 'g']);
  });

  it('in a script, a function in a function and a private method are no globals', async () => {
    const source = 'function g() { function f() {} }\nclass C { #m() {} }\n';
    expect(await methodsOf(source, 'a.js')).toEqual(['g', 'f=true', '#m=true']);
  });

  it('marks none in a file with damage, nor in one that evaluates code', async () => {
    const functions = 'export {};\nfunction f() { function g() {} }\nexport class C { #m() {} }\n';
    expect(await methodsOf(functions, 'a.ts')).toEqual(['f=true', 'g=true', '#m=true']);
    expect(await methodsOf(`${functions}const x = = 1;\n`, 'a.ts')).toEqual(['f', 'g', '#m']);
    expect(await methodsOf(`${functions}eval('f' + '()');\n`, 'a.ts')).toEqual(['f', 'g', '#m']);
    expect(await methodsOf(`${functions}export const e = eval;\n`, 'a.ts')).toEqual([
      'f',
      'g',
      '#m',
    ]);
    // eval in a comment, a string and as another object's property runs nothing here.
    expect(
      await methodsOf(`${functions}// eval\nexport const e = 'eval' + Math.eval;\n`, 'a.ts'),
    ).toEqual(['f=true', 'g=true', '#m=true']);
  });

  it('finds the names after characters of two code units, and in a file with leading blanks', async () => {
    const source =
      "\n\n  // 😀\nexport const s = '😀😀';\nfunction f() {}\nfunction g() {}\ng();\n";
    expect(await methodsOf(source, 'a.ts')).toEqual(['f=true', 'g']);
    const meta = "\n\n\n\nconsole.log('import.meta', import.meta.url);\nfunction f() {}\n";
    expect(await methodsOf(meta, 'a.js')).toEqual(['f=true']);
    const python = '\n\n\n# 😀 _g\ndef _f():\n    pass\ndef _g():\n    pass\n_g()\n';
    expect(await methodsOf(python, 'a.py')).toEqual(['_f=true', '_g']);
  });
});

// Loop 14 decision 665: with `exported`, the mark says that the file itself does not use the function. What
// exports a name is ECMA-262 16.2.3 (and TypeScript's `export =`): it reads nothing when the module runs.
describe('METHOD.name_unread: exported functions of TypeScript and JavaScript', () => {
  it.each([
    ['a declaration', 'export function f() {}', ['f=true']],
    ['an async one', 'export async function f() {}', ['f=true']],
    ['a generator', 'export function* f() {}', ['f=true']],
    ['a const arrow', 'export const f = () => 1;', ['f=true']],
    ['the second of two declarators', 'export const x = 1, f = function () {};', ['f=true']],
    ['a list', 'function f() {}\nexport { f };', ['f=true']],
    ['a list above it', 'export { f };\nfunction f() {}', ['f=true']],
    ['a list, a const', 'const f = () => 1;\nexport { f };', ['f=true']],
    ['a list with others', 'const a = 1, b = 2;\nfunction f() {}\nexport { a, f, b };', ['f=true']],
    ['another name', 'function f() {}\nexport { f as g };', ['f=true']],
    ['two names', 'function f() {}\nexport { f, f as g };', ['f=true']],
    ['the name default', 'function f() {}\nexport { f as default };', ['f=true']],
    ['export default', 'function f() {}\nexport default f;', ['f=true']],
    ['export default, declared there', 'export default function f() {}', ['f=true']],
    ['export =', 'function f() {}\nexport = f;', ['f=true']],
    [
      'each overload',
      'export function f(a: string): void;\nexport function f(a: number): void;\nexport function f(a: unknown) {}',
      ['f=true', 'f=true', 'f=true'],
    ],
    [
      'the name of another',
      'function f() {}\nfunction g() {}\nexport { f as h, g as f };',
      ['f=true', 'g=true'],
    ],
    [
      'its own name, beside the same name of another module',
      "export function f() {}\nexport { f as g } from './b';",
      ['f=true'],
    ],
    ['no name: a function', 'export default function () {}', ['default=true']],
    ['no name: an async generator', 'export default async function* () {}', ['default=true']],
    ['no name: an arrow', 'export default () => 1;', ['default=true']],
    [
      'no name: an arrow, beside a switch with a default',
      'export default () => 1;\nexport function g(x: number) { switch (x) { default: return 1; } }',
      ['default=true', 'g=true'],
    ],
    [
      'no name: a function, beside the default of another module',
      "export default function () {}\nexport { default as q } from './b';",
      ['default=true'],
    ],
  ])('marks one that no code names, exported by %s', async (_what, source, want) => {
    expect(await methodsOf(`${source}\n`, 'a.ts')).toEqual(want);
  });

  it.each([
    ['a call', 'f();'],
    ['a call that gives the default export', 'export default f();'],
    ['another export that holds it', 'export const g = f;'],
    ['a default export of an object with it', 'export default { f };'],
    ['a default export of a list with it', 'export default [f];'],
    ['an exported object', 'export const o = { f };'],
    ['the base of an exported class', 'export default class extends f {}'],
    ['a default of an exported function', 'export function g(x = f) {}'],
    ['module.exports', 'module.exports = f;'],
    ['a member of exports', 'exports.g = f;'],
    ['a decorator', '@f\nexport class C {}'],
    // Compiled to CommonJS, an exported f is a property of `exports`, and a test's stub is put there.
    ['a call through exports', 'exports.f();'],
    ['a call through module.exports', 'module.exports.f();'],
    ['a name in brackets on exports', "exports['f']();"],
    ['a type', 'export type T = ReturnType<typeof f>;'],
    ['typeof in a JSDoc type', '/** @type {typeof f} */\nexport let x;'],
  ])('%s reads the name, though the function is exported', async (_what, use) => {
    for (const exporting of ['export function f() {}', 'function f() {}\nexport { f };']) {
      // oxlint-disable-next-line no-await-in-loop -- two small sources
      const got = await methodsOf(`${exporting}\n${use}\n`, 'a.ts');
      expect([exporting, got[0]]).toEqual([exporting, 'f']);
    }
  });

  // ECMA-262 16.2.3: each exports the value of an expression that reads f. The extractor says `exported` of
  // none of them, so a mark would make unused-function report f.
  it.each([
    ['parentheses', 'export default (f);'],
    ['a type assertion', 'export default f as X;'],
    ['satisfies', 'export default f satisfies X;'],
    ['a non-null assertion', 'export default f!;'],
    ['an object', 'export = { f };'],
    ['an alias', 'export import g = f;'],
  ])('an export of the name in %s reads it', async (_what, use) => {
    expect(await methodsOf(`function f() {}\n${use}\n`, 'a.ts')).toEqual(['f']);
  });

  it("another object's f is not that of exports", async () => {
    const source = 'export function f() {}\nmyexports.f();\nexports.o.f();\n';
    expect(await methodsOf(source, 'a.ts')).toEqual(['f=true']);
  });

  it('a call inside the function itself reads it', async () => {
    expect(await methodsOf('export function f() { f(); }\n', 'a.ts')).toEqual(['f']);
    expect(await methodsOf('export default function f() { f(); }\n', 'a.ts')).toEqual(['f']);
  });

  it.each([
    ['a comment', '// f() is gone'],
    ['a string', "export const s = 'f';"],
    ['a property', 'export const s = Math.f;'],
    ['a longer word', 'export const fx = 1, xf = 2;'],
    ['a method of the name', 'export class C { f() {} }'],
  ])('%s does not read it', async (_what, other) => {
    const got = await methodsOf(`export function f() {}\n${other}\n`, 'a.ts');
    expect(got[0]).toBe('f=true');
  });

  it('one that a namespace exports is not marked, one of its name at the top of the file is', async () => {
    const source = 'export function f() {}\nexport namespace A { export function f() {} }\n';
    expect(await methodsOf(source, 'a.ts')).toEqual(['f=true', 'f']);
    // Which of the two comes first in the file says nothing.
    const other = 'export namespace A { export const f = () => 1; }\nexport const f = () => 2;\n';
    expect(await methodsOf(other, 'a.ts')).toEqual(['f', 'f=true']);
  });

  it('JSX: an element reads an exported component, and a transform may call an exported h', async () => {
    const source =
      'export const F = () => null;\nexport function h() {}\nexport default () => <F />;\n';
    expect(await methodsOf(source, 'a.jsx')).toEqual(['F', 'h', 'default=true']);
  });

  it('marks none in a file with damage, nor in one that evaluates code', async () => {
    const functions = 'export function f() {}\nexport default () => 1;\n';
    expect(await methodsOf(functions, 'a.ts')).toEqual(['f=true', 'default=true']);
    expect(await methodsOf(`${functions}const x = = 1;\n`, 'a.ts')).toEqual(['f', 'default']);
    expect(await methodsOf(`${functions}eval('f()');\n`, 'a.ts')).toEqual(['f', 'default']);
  });

  it('a class member is no function of the file, whatever exports the class', async () => {
    const source = 'export class C { m() {} static s() {} get g() { return 1; } }\n';
    expect(await methodsOf(source, 'a.ts')).toEqual(['m', 's', 'g']);
  });
});

describe('METHOD.name_unread: Python', () => {
  // Loop 14 decision 665: a public function at the top of its file is what another file may import.
  it.each([
    ['a public function', 'def f():\n    pass\n', ['f=true']],
    ['an async one', 'async def f():\n    pass\n', ['f=true']],
    ['one with a decorator', '@app.get("/")\ndef f():\n    pass\n', ['f=true']],
    [
      'one in each branch of an if',
      'if x:\n    def f():\n        pass\nelse:\n    def f():\n        pass\n',
      ['f=true', 'f=true'],
    ],
    [
      'one in a try',
      'try:\n    import m\nexcept ImportError:\n    def f():\n        pass\n',
      ['f=true'],
    ],
  ])('marks %s at the top of the file that no code names', async (_what, source, want) => {
    expect(await methodsOf(source, 'a.py')).toEqual(want);
  });

  it.each([
    ['a call', 'f()', 'f'],
    ['a value', 'x = f', 'f'],
    ['an attribute', 'o.f()', 'f'],
    ['a decorator', '@f\ndef g():\n    pass', 'f'],
    ['an import of the name', 'from m import f', 'f'],
    ['a string', 'getattr(m, "f")', 'f'],
    ['a word of a string', 'x = "see mod.f here"', 'f'],
    ['a name in __all__', '__all__ = ["f"]', 'f'],
    ['a list of every name', 'x = globals()', 'f'],
    ['a comment', '# f()', 'f=true'],
    ['a longer word', 'fx = x_f = _f = 1', 'f=true'],
    ['a longer word of a string', 'x = "fx on_f"', 'f=true'],
  ])('a public function and %s', async (_what, line, want) => {
    const got = await methodsOf(`def f():\n    pass\n${line}\n`, 'a.py');
    expect(got[0]).toBe(want);
  });

  // PEP 562: the interpreter calls them.
  it.each(['__getattr__', '__dir__'])('never marks %s of the module', async (name) => {
    expect(await methodsOf(`def ${name}(*a):\n    pass\n`, 'a.py')).toEqual([name]);
  });

  // 1: with its own module as an object, a file reads its functions by names it works out.
  it.each([
    'getattr(sys.modules[__name__], "do_" + cmd)()',
    'here = sys.modules.get(__name__)',
    'here = modules[__name__]',
    'here = modules.get( __name__ )',
    'here = importlib.import_module(__name__)',
    'here = __import__(__name__)',
    'here = sys.modules[cls.__module__]',
  ])('marks no public function in a file with %s, and others as ever', async (line) => {
    const functions = 'def do_start():\n    def inner():\n        pass\ndef _f():\n    pass\n';
    const got = await methodsOf(`${functions}${line}\n`, 'a.py');
    expect(got).toEqual(['do_start', 'inner=true', '_f=true']);
  });

  it.each(['getattr(o, "do_" + cmd)()', 'importlib.import_module("m")', 'modules = [__name__]'])(
    'marks them as ever with %s',
    async (line) => {
      expect(await methodsOf(`def do_start():\n    pass\n${line}\n`, 'a.py')).toEqual([
        'do_start=true',
      ]);
    },
  );

  it('never marks a public method, a static one or one of a class under an if', async () => {
    const source =
      'class C:\n    @staticmethod\n    def s():\n        pass\n    @classmethod\n    def c(cls):\n        pass\n' +
      'if x:\n    class D:\n        def m(self):\n            pass\n';
    expect(await methodsOf(source, 'a.py')).toEqual(['s', 'c', 'm']);
    const under =
      'class C:\n    if x:\n        def m(self):\n            pass\n        @staticmethod\n        def s():\n            pass\n';
    expect(await methodsOf(under, 'a.py')).toEqual(['m', 's']);
  });

  it.each([
    ['a private function', 'def _f():\n    pass\n', ['_f=true']],
    ['an async one', 'async def _f():\n    pass\n', ['_f=true']],
    ['a private method', 'class C:\n    def _m(self):\n        pass\n', ['_m=true']],
    ['a mangled one', 'class C:\n    def __m(self):\n        pass\n', ['__m=true']],
    ['a nested function', 'def g():\n    def f():\n        pass\n', ['g=true', 'f=true']],
    ['a private nested one', 'def g():\n    def _f():\n        pass\n', ['g=true', '_f=true']],
    [
      'a function in a method',
      'class C:\n    def m(self):\n        def f():\n            pass\n',
      ['m', 'f=true'],
    ],
    [
      'both definitions of a function',
      'if x:\n    def _f():\n        pass\nelse:\n    def _f():\n        pass\n',
      ['_f=true', '_f=true'],
    ],
    [
      'one beyond ASCII',
      'def _größe():\n    pass\ndef _gr():\n    pass\n',
      ['_größe=true', '_gr=true'],
    ],
  ])('marks %s that no code names', async (_what, source, want) => {
    expect(await methodsOf(source, 'a.py')).toEqual(want);
  });

  it.each([
    ['a public method', 'class C:\n    def m(self):\n        pass\n', ['m']],
    [
      'a public method of a class in a function',
      'def g():\n    class C:\n        def m(self):\n            pass\n    return C\n',
      ['g=true', 'm'],
    ],
    [
      'a dunder',
      'class C:\n    def __init__(self):\n        pass\n    def __call__(self):\n        pass\n',
      ['__init__', '__call__'],
    ],
    // `_` is written for anything (`for _ in x`), so no list holds it.
    ['a function named _', 'def _(text):\n    return text\n', ['_']],
    [
      'a function in a function named _',
      'def g():\n    def _(x):\n        pass\n',
      ['g=true', '_'],
    ],
  ])('never marks %s', async (_what, source, want) => {
    expect(await methodsOf(source, 'a.py')).toEqual(want);
  });

  it.each([
    ['a call', '_f()'],
    ['a value', 'x = _f'],
    ['an attribute', 'o._f()'],
    ['a string', 'getattr(o, "_f")'],
    ['a word of a string', 'x = "see mod._f here"'],
    ['a value in an f-string', 'x = f"{_f()}"'],
    ['a name in __all__', '__all__ = ["_f"]'],
    ['a decorator', '@_f\ndef g():\n    pass'],
    ['an import', 'from m import _f'],
    ['an assignment', '_f = 1'],
    ['a keyword argument', 'g(_f=1)'],
    ['a parameter', 'lambda _f: 1'],
  ])('%s reads a private name', async (_what, use) => {
    const got = await methodsOf(`def _f():\n    pass\n${use}\n`, 'a.py');
    expect(got[0]).toBe('_f');
  });

  it.each([
    ['a comment', '# _f()'],
    ['a longer word', '_fx = x_f = __f = 1'],
    ['getattr of another name', 'getattr(o, name)'],
    ['a function whose name ends as one that lists names', 'os.chdir(p); medieval(p); my_vars(p)'],
  ])('%s does not', async (_what, other) => {
    const got = await methodsOf(`def _f():\n    pass\n${other}\n`, 'a.py');
    expect(got[0]).toBe('_f=true');
  });

  it.each([
    ['a call', 'f()', 'f'],
    ['a value', 'return f', 'f'],
    ['an attribute', 'o.f', 'f'],
    ['a value in an f-string', 'x = f"{f()}"', 'f'],
    // A string may be run where the function is: patsy's formulas, pandas' queries.
    ['a string', 'x = "f"', 'f'],
    ['a word of a string', 'x = df.query("a > @f(b)")', 'f'],
    ['a word after an escape', 'x = "a\\nf(b)"', 'f'],
    ['a longer word of a string', 'x = "fx xf"', 'f=true'],
    ['a comment', 'pass  # f()', 'f=true'],
    ['a longer word', 'fx = xf = _f = 1', 'f=true'],
  ])('a nested name and %s', async (_what, line, want) => {
    const got = await methodsOf(`def g():\n    def f():\n        pass\n    ${line}\n`, 'a.py');
    expect(got).toEqual(['g=true', want]);
  });

  it.each([
    'dir(o)',
    'vars(o)',
    'globals()',
    'locals()',
    'inspect.getmembers(o)',
    'eval("1")',
    'exec("")',
    'o.__dict__',
    'o.__dir__()',
    'inspect.getmembers_static(o)',
    'inspect.classify_class_attrs(C)',
    'sys._getframe().f_locals["g"]',
    'sys._getframe(1).f_globals',
    'h.__globals__',
  ])('marks none in a file with %s', async (listing) => {
    const functions =
      'def _f():\n    def g():\n        pass\nclass C:\n    def _m(self):\n        pass\n';
    expect(await methodsOf(functions, 'a.py')).toEqual(['_f=true', 'g=true', '_m=true']);
    expect(await methodsOf(`${functions}x = ${listing}\n`, 'a.py')).toEqual(['_f', 'g', '_m']);
  });
});

const classWith = (bases: string): string =>
  `class C(${bases}):\n    def _m(self):\n        pass\n`;

describe('METHOD.name_unread: a class with a metaclass, which is handed every method', () => {
  it.each(['metaclass=Meta', 'B, metaclass = lib.Meta', 'metaclass=types.Meta', 'metaclass=typed'])(
    'marks none with %s',
    async (bases) => {
      expect(await methodsOf(classWith(bases), 'a.py')).toEqual(['_m']);
    },
  );

  it('nor in another class of the file, which may be below it', async () => {
    const source =
      'class A(metaclass=Meta):\n    pass\nclass B(A):\n    def _m(self):\n        pass\n';
    expect(await methodsOf(source, 'a.py')).toEqual(['_m']);
  });

  it.each(['metaclass=type', 'metaclass=ABCMeta', 'metaclass = abc.ABCMeta', 'B, meta=Meta'])(
    'marks as ever with %s',
    async (bases) => {
      expect(await methodsOf(classWith(bases), 'a.py')).toEqual(['_m=true']);
    },
  );
});

describe('MODULE.private_names', () => {
  it.each([
    ['no such name', 'def f():\n    return x\n'],
    [
      'only a function of that name',
      'def _f():\n    pass\nclass C:\n    def _m(self):\n        pass\n',
    ],
    ['only a comment', 'x = 1  # _f\n'],
    ['only _ and dunders', '__all__ = []\nfor _ in x:\n    x.__init__(_)\ns = "_ __call__"\n'],
    ['a name with _ inside', 'a_b = c_ = 1\n'],
  ])('is absent with %s', async (_what, source) => {
    expect(await privateNames(source)).toBe('absent');
  });

  it('is absent in TypeScript and JavaScript', async () => {
    expect(await privateNames('export const _x = _y();\n', 'a.ts')).toBe('absent');
    expect(await privateNames('module.exports = _y();\n', 'a.js')).toBe('absent');
  });

  it.each([
    ['code', '_f()\n', ['_f']],
    ['an attribute', 'o._m()\n', ['_m']],
    ['both names of an import', 'from m import _a as _b\n', ['_a', '_b']],
    ['a mangled name', 'o._C__m()\n', ['_C__m']],
    ['a value in an f-string', 'x = f"{_f()}"\n', ['_f']],
    ['each once, by code unit', '_b(_a, _b, _B)\n', ['_B', '_a', '_b']],
    ['a function named elsewhere too', 'def _f():\n    pass\n_f()\n', ['_f']],
    ['a word that ends in _', '_on_ = 1\n', ['_on_']],
    ['letters beyond ASCII', 'o._größe()\n', ['_größe']],
  ])('holds the names of code: %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });

  // The file may build the name, or look for one, in more ways than a list of them holds.
  it.each([
    ['the name', 'x = "_f"\n', ['_f*']],
    ['a docstring', '"""Runs _f."""\n', ['_f*']],
    ['after an escape', 'x = "a\\n_f()"\n', ['_f*']],
    ['two in a list', 'x = ["_a", "_b"]\n', ['_a*', '_b*']],
    ['beside the same name in code', 'x = _f, "_f"\n', ['_f', '_f*']],
    ['a constant that ends in _', 'PREFIX = "_on_"\n', ['_on_*']],
    ['a constant that does not', 'PREFIX = "_on"\n', ['_on*']],
    ['%', 'x = "_on%s" % n\n', ['_on*']],
    ['%(n)s after _', 'x = "_on_%(n)s" % n\n', ['_on_*']],
    ['an f-string', 'x = f"_on{n}"\n', ['_on*']],
    ['str.format', 'x = "_on{}".format(n)\n', ['_on*']],
    ['string.Template', 'x = Template("_on$n")\n', ['_on*']],
    ['+', 'x = "_on" + n\n', ['_on*']],
    ['a choice', 'x = ("_enable" if on else "_disable") + "_" + n\n', ['_disable*', '_enable*']],
    ['join', 'x = "_".join(["_on", n])\n', ['_on*']],
    ['two strings side by side', 'x = ("_on"\n     f"{n}")\n', ['_on*']],
    ['the end of a path', 'x = "mod._on%s" % n\n', ['_on*']],
    ['a value earlier in the path', 'x = f"{app}.hooks._on_{n}"\n', ['_on_*']],
    ['a value right before', 'x = f"{app}_on_{n}"\n', ['_on_*']],
    ['startswith', 'x = n.startswith("_on")\n', ['_on*']],
    ['startswith and a tuple', 'x = n.startswith(("_on", "_do"))\n', ['_do*', '_on*']],
    ['in', 'x = "_on" in n\n', ['_on*']],
    ['a slice', 'x = n[:3] == "_on"\n', ['_on*']],
    ['a pattern', 'x = fnmatch(n, "_on*")\n', ['_on*']],
    ['a regular expression', 'x = re.match(r"_on[A-Z]", n)\n', ['_on*']],
    ['the start of a mangled name', 'x = "_C__on_" + n\n', ['_C__on_*']],
    ['letters beyond ASCII', 'x = "_größe"\n', ['_größe*']],
  ])('holds a word of a string as the start of a name: %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });

  it.each([
    ['getattr', 'getattr(o, "_%s" % n)\n', ['_*']],
    ['getattr and +', 'getattr(o, "_" + n)\n', ['_*']],
    ['getattr and an f-string', 'getattr(o, f"_{n}")\n', ['_*']],
    ['getattr_static', 'inspect.getattr_static(o, "_" + n)\n', ['_*']],
    ['attrgetter', 'attrgetter("_" + n)(o)\n', ['_*']],
    ['methodcaller', 'methodcaller("_" + n)(o)\n', ['_*']],
    ['__getattribute__', 'o.__getattribute__("_" + n)\n', ['_*']],
    ['resolve_name', 'pkgutil.resolve_name("_" + n)\n', ['_*']],
    ['import_string', 'import_string("_" + n)\n', ['_*']],
    ['a listing', 'x = ["_" + n for n in names if "_" + n in dir(o)]\n', ['*', '_*']],
    ['a dotted path', 'queue.enqueue("app.tasks._" + n)\n', ['_*']],
    ['a path with a colon', 'x = f"app.tasks:_{n}"\n', ['_*']],
    ['no read by name', 'x = "_" + n\n', 'absent'],
    ['the letters of a pattern', 'x = r"[a-z0-9._%+-]+@"\n', 'absent'],
    ['a value right before it', 'getattr(o, f"{key}_{n}")\n', 'absent'],
    ['a _ nothing is added to', 'getattr(o, "_".join(n))\n', 'absent'],
    // `if not n.startswith("_")` leaves the private names out.
    [
      'a _ startswith asks for',
      'x = [getattr(o, n) for n in names if not n.startswith("_")]\n',
      'absent',
    ],
  ])('holds every name for a _ alone only where one is built: %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });

  it.each([
    ['lists names', 'x = vars(o)\n', ['*']],
    ['runs text', 'exec(x)\n', ['*']],
    ['gives a class a metaclass', 'class C(metaclass=Meta):\n    pass\n', ['*']],
    ['gives one ABCMeta', 'class C(metaclass=ABCMeta):\n    pass\n', 'absent'],
    ['lists names, before the others', 'x = dir(_o)\n', ['*', '_o']],
  ])('holds * for a file that %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });
});
