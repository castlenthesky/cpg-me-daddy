// METHOD.name_unread and MODULE.private_names (loop 13 decision 625; schema version 24): what a file says
// of the names of its functions, for cpg analyze's unused-function. Expected values come by hand from the
// rules at the head of unread-names.ts, and those from the languages:
// - ECMA-262: a module's top-level bindings are its own, a script's are the page's; a `#m` is named only as
//   `#m` and only inside its class; a direct `eval` reads any binding in scope;
// - the TypeScript handbook (JSX, JSDoc): a JSX pragma or a JSX transform calls a function the file may not
//   name, and `typeof f` in a JSDoc type reads f;
// - the Python reference (6.2.1): `__m` is `_C__m` outside class C; `getattr` and its kin take any string.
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
      ['a', 'f=true', 'b', 'f=true'],
    ],
    [
      'the private methods of two classes that share a name',
      'export class A { #m() {} }\nexport class B { #m() {} }',
      ['#m=true', '#m=true'],
    ],
  ])('marks %s that no code names', async (_what, source, want) => {
    expect(await methodsOf(`export {};\n${source}\n`, 'a.ts')).toEqual(want);
  });

  it.each([
    ['an exported function', 'export function f() {}', ['f']],
    ['one a list exports', 'function f() {}\nexport { f };', ['f']],
    ['one a list exports under another name', 'function f() {}\nexport { f as g };', ['f']],
    ['a default export', 'export default function f() {}', ['f']],
    ['a public method', 'export class C { m() {} }', ['m']],
    ["TypeScript's private method", 'export class C { private m() {} }', ['m']],
    ['a constructor', 'export class C { constructor() {} }', ['constructor']],
    ['private accessors', 'export class C { get #a() { return 1; } set #b(v) {} }', ['#a', '#b']],
    ['a member of an object', 'export const o = { f() {} };', ['f']],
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
    ).toEqual(['a', 'f', 'b', 'f']);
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
    ['a bare require', 'a.js', "require('./b');"],
    ['a require of a const', 'a.js', "const b = require('./b');"],
    ['a require of a var, among others', 'a.js', "var x = 1, b = require('./b');"],
    ['a member of a require', 'a.js', "const { c } = require('./b').b;"],
    ['module.exports', 'a.js', 'module.exports = 1;'],
    ['a member of module.exports', 'a.js', 'module.exports.x = 1;'],
    ['exports', 'a.js', 'exports.x = 1;'],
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
    ['a require in a function', 'a.js', "(() => { require('./b'); })();"],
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
  });
});

describe('METHOD.name_unread: Python', () => {
  it.each([
    ['a private function', 'def _f():\n    pass\n', ['_f=true']],
    ['an async one', 'async def _f():\n    pass\n', ['_f=true']],
    ['a private method', 'class C:\n    def _m(self):\n        pass\n', ['_m=true']],
    ['a mangled one', 'class C:\n    def __m(self):\n        pass\n', ['__m=true']],
    ['a nested function', 'def g():\n    def f():\n        pass\n', ['g', 'f=true']],
    ['a private nested one', 'def g():\n    def _f():\n        pass\n', ['g', '_f=true']],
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
  ])('marks %s that no code names', async (_what, source, want) => {
    expect(await methodsOf(source, 'a.py')).toEqual(want);
  });

  it.each([
    ['a public function', 'def f():\n    pass\n', ['f']],
    ['a public method', 'class C:\n    def m(self):\n        pass\n', ['m']],
    [
      'a public method of a class in a function',
      'def g():\n    class C:\n        def m(self):\n            pass\n    return C\n',
      ['g', 'm'],
    ],
    [
      'a dunder',
      'class C:\n    def __init__(self):\n        pass\n    def __call__(self):\n        pass\n',
      ['__init__', '__call__'],
    ],
    // `_` is written for anything (`for _ in x`), so no list holds it.
    ['a function named _', 'def _(text):\n    return text\n', ['_']],
    ['a function in a function named _', 'def g():\n    def _(x):\n        pass\n', ['g', '_']],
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
    ['a string', 'x = "f"', 'f=true'],
    ['a comment', 'pass  # f()', 'f=true'],
    ['a longer word', 'fx = xf = _f = 1', 'f=true'],
  ])('a nested name and %s', async (_what, line, want) => {
    const got = await methodsOf(`def g():\n    def f():\n        pass\n    ${line}\n`, 'a.py');
    expect(got).toEqual(['g', want]);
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
    ['a string', 'x = "_f"\n', ['_f']],
    ['a mangled name', 'o._C__m()\n', ['_C__m']],
    ['a docstring', '"""Runs _f."""\n', ['_f']],
    ['each once, by code unit', '_b(_a, _b, _B)\n', ['_B', '_a', '_b']],
    ['a function named elsewhere too', 'def _f():\n    pass\n_f()\n', ['_f']],
    ['a code word that ends in _', '_on_ = 1\n', ['_on_']],
    ['a word after an escape', 'x = "a\\n_f()"\n', ['_f']],
    ['a string that asks for one', 'x = n.startswith(m) or "_on" in n\n', ['_on']],
    ['two strings of a list', 'x = ["_a", "_b"]\n', ['_a', '_b']],
    ['a docstring before a string', '"""Runs _f"""\nx = "y"\n', ['_f']],
  ])('holds the names of %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });

  it.each([
    ['%s', 'x = "_on_%s" % n\n', ['_on_', '_on_*']],
    ['%s after a letter', 'x = "_on%s" % n\n', ['_on', '_on*']],
    ['%(n)s', 'x = "_on%(n)s" % n\n', ['_on', '_on*']],
    ['an f-string', 'x = f"_on{n}"\n', ['_on', '_on*']],
    ['str.format', 'x = "_on{}".format(n)\n', ['_on', '_on*']],
    ['string.Template', 'x = Template("_on$n")\n', ['_on', '_on*']],
    ['+', 'x = "_on" + n\n', ['_on', '_on*']],
    ['a string that ends in _', 'x = n.startswith("_on_")\n', ['_on_', '_on_*']],
    ['after a dot', 'x = "mod._on%s" % n\n', ['_on', '_on*']],
    ['two strings side by side', 'x = ("_on"\n     f"{n}")\n', ['_on', '_on*']],
    ['startswith', 'x = n.startswith("_on")\n', ['_on', '_on*']],
    ['a pattern', 'x = fnmatch(n, "_on*")\n', ['_on', '_on*']],
  ])('holds the start of a name built with %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });

  it('a value before the word is where the name starts, so the word starts none', async () => {
    expect(await privateNames('x = f"{key}_on_{n}"\n')).toEqual(['_on_']);
    expect(await privateNames('getattr(o, f"{key}_{n}")\n')).toBe('absent');
  });

  it.each([
    ['getattr', 'getattr(o, "_%s" % n)\n', ['_*']],
    ['getattr and +', 'getattr(o, "_" + n)\n', ['_*']],
    ['getattr and an f-string', 'getattr(o, f"_{n}")\n', ['_*']],
    ['attrgetter', 'attrgetter("_" + n)(o)\n', ['_*']],
    ['methodcaller', 'methodcaller("_" + n)(o)\n', ['_*']],
    ['a listing', 'x = ["_" + n for n in names if "_" + n in dir(o)]\n', ['_*']],
    ['no read by name', 'x = "_" + n\n', 'absent'],
    ['a _ nothing is added to', 'getattr(o, "_".join(n))\n', 'absent'],
    // `if not n.startswith("_")` leaves the private names out.
    [
      'a _ startswith asks for',
      'x = [getattr(o, n) for n in dir(o) if not n.startswith("_")]\n',
      'absent',
    ],
  ])('_ alone, with %s', async (_what, source, want) => {
    expect(await privateNames(source)).toEqual(want);
  });
});
