// BMO-267 (controller decision 518): what a CommonJS file exports, `ExtractedFile.exports` with
// `commonJs`, through the Extractor on real wasm parse trees. Every expected value is worked out by
// hand from Node's CommonJS rules (the module's value is what `module.exports` holds once the file has
// run; `exports` is a variable that starts as the same object, and assigning it changes nothing a
// `require` sees) and ECMA-262 (assignment, object literals), then checked by loading the same source
// in Node:
// - `export=` is `module.exports` itself, any other name a property of it;
// - an entry says what the export holds: a module-level name, a function the statement writes (its
//   SYMBOL), what another module gives, or `?`, a value the file does not tell;
// - a write the file always runs replaces the ones before it; one it may run, or that a function
//   runs, is a second entry; a value no call can run is no entry;
// - a write to an object that is no longer `module.exports` is no export.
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

async function extract(source: string, path = 'src/a.js'): Promise<ExtractedFile> {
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

/** Two functions and a class every source below follows. */
const DECLARED = 'function f() {}\nfunction g() {}\nclass C {}\n';

/** Each entry as `<name> <what it holds>`: `=local`, the SYMBOL less its file, `./m` or `./m#name`, `?`. */
async function exported(source: string, path = 'src/a.js'): Promise<string[]> {
  const { exports } = await extract(DECLARED + source, path);
  return (exports?.entries ?? []).map(({ name, local, fqn, module, imported }) =>
    [
      name,
      ...(local === undefined ? [] : [`=${local}`]),
      ...(fqn === undefined ? [] : [fqn.replace(`\`${path}\`/`, '')]),
      ...(module === undefined ? [] : [imported === undefined ? module : `${module}#${imported}`]),
      ...(local === undefined && fqn === undefined && module === undefined ? ['?'] : []),
    ].join(' '),
  );
}

describe('module.exports = X: the module is X (518c)', () => {
  it.each([
    ['a declared function', 'module.exports = f;', ['export= =f']],
    ['a declared class', 'module.exports = C;', ['export= =C']],
    ['a variable', 'const app = {};\nmodule.exports = app;', ['export= =app']],
    ['an import', "const m = require('./m');\nmodule.exports = m;", ['export= =m']],
    ['parentheses', 'module.exports = (f);', ['export= =f']],
    ["module['exports']", "module['exports'] = f;", ['export= =f']],
    ['a function expression', 'module.exports = function () {};', ['export= module.exports().']],
    ['a named one', 'module.exports = function make() {};', ['export= module.exports().']],
    ['an arrow function', 'module.exports = () => {};', ['export= module.exports().']],
    ['a generator', 'module.exports = function* () {};', ['export= module.exports().']],
    ['an async arrow', 'module.exports = async () => {};', ['export= module.exports().']],
    ['both names in one chain', 'exports = module.exports = f;', ['export= =f']],
    ['the chain the other way round', 'module.exports = exports = f;', ['export= =f']],
    ['a variable of the chain', 'var app = exports = module.exports = {};', ['export= =app']],
    [
      'a variable of the chain and a function: both, the function is what a call runs',
      'const make = module.exports = function () {};',
      ['export= =make module.exports().'],
    ],
    ['another module', "module.exports = require('./m');", ['export= ./m']],
    ['one name of another module', "module.exports = require('./m').p;", ['export= ./m#p']],
    [
      'one name of a required module',
      "const m = require('./m');\nmodule.exports = m.p;",
      ['export= ./m#p'],
    ],
    ['the last of two writes', 'module.exports = f;\nmodule.exports = g;', ['export= =g']],
    [
      'either of two, when the file may run each',
      'if (x) {\n  module.exports = f;\n} else {\n  module.exports = g;\n}',
      ['export= =f', 'export= =g'],
    ],
    [
      'either of two, when the first may throw',
      "try {\n  module.exports = require('./a');\n} catch (e) {\n  module.exports = require('./b');\n}",
      ['export= ./a', 'export= ./b'],
    ],
    [
      'either of two, when a function may run the other later',
      'function set() {\n  module.exports = f;\n}\nmodule.exports = g;',
      ['export= =f', 'export= =g'],
    ],
    [
      'either of two, after a statement that may end the file',
      'module.exports = f;\nif (x) return;\nmodule.exports = g;',
      ['export= =f', 'export= =g'],
    ],
    [
      'a class expression beside a function: a call may run either',
      'module.exports = f;\nif (x) module.exports = class D {};',
      // The class of `module.exports#`, by the name no code can spell (loop 13 decision 617).
      ['export= =f', 'export= =module/exports'],
    ],
    ['a class expression', 'module.exports = class {};', ['export= =module/exports']],
    [
      'a variable of the chain and another module',
      "const m = module.exports = require('./m');",
      ['export= =m ./m'],
    ],
    [
      'a name that only a parameter of the same name is assigned under',
      'function set(f) {\n  f = g;\n}\nmodule.exports = f;',
      ['export= =f'],
    ],
  ])('%s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });

  it.each([
    [
      'a name a function declares',
      '(function () {\n  function f() {}\n  module.exports = f;\n})();',
    ],
    ['a name a block declares', 'if (x) {\n  const f = g;\n  module.exports = f;\n}'],
    ['a name a function assigns again', 'function set() {\n  f = g;\n}\nmodule.exports = f;'],
    [
      "a module named by the file's own `require`",
      "function require() {}\nmodule.exports = require('./m');",
    ],
    [
      'a name of a variable assigned again',
      "let m = require('./m');\nm = g;\nmodule.exports = m.p;",
    ],
    ['the result of a call', 'module.exports = f();'],
    ['an instance', 'module.exports = new C();'],
    ['one of two values', 'module.exports = x ? f : g;'],
    ['a variable assigned again', 'let h = f;\nh = g;\nmodule.exports = h;'],
    ['a function declared, then replaced', 'f = g;\nmodule.exports = f;'],
    ['a name that is a parameter there', 'function set(f) {\n  module.exports = f;\n}'],
    ['a member of an unknown object', 'module.exports = f.p;'],
    ['a module named by no literal', 'module.exports = require(f);'],
  ])('is unknown, and never left out: %s', async (_name, source) => {
    expect(await exported(source)).toEqual(['export= ?']);
  });

  it.each([
    ['an object literal', 'module.exports = {};'],
    ['a string', "module.exports = 'f';"],
    ['an array', 'module.exports = [f];'],
    ['undefined', 'module.exports = undefined;'],
  ])('is no entry when no call can run it: %s', async (_name, source) => {
    expect((await extract(DECLARED + source)).exports).toEqual({ entries: [], complete: false });
  });
});

describe('a variable one statement declares beside module.exports', () => {
  it.each([
    ['holds the function it names', 'const app = module.exports = f;', ['export= =f']],
    ['is not the module once it is assigned again', 'let app = module.exports = {};\napp = f;', []],
    [
      'is none of the file when a function declares it',
      '(() => {\n  var f = module.exports = {};\n})();',
      [],
    ],
  ])('%s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });

  it('a parameter named require gives what its caller passes', async () => {
    const source = "(function (require) {\n  module.exports = require('./m');\n})(f);";
    expect(await exported(source)).toEqual(['export= ?']);
  });
});

describe('exports.p = X: a named export (518c)', () => {
  it.each([
    ['exports.p', 'exports.p = f;', ['p =f']],
    ['module.exports.p', 'module.exports.p = f;', ['p =f']],
    ["exports['p']", "exports['p'] = f;", ['p =f']],
    ['default', 'exports.default = f;', ['default =f']],
    ['a function', 'exports.p = function () {};', ['p exports.p().']],
    ['a function on module.exports', 'module.exports.p = () => {};', ['p module.exports.p().']],
    ['two names of one value', 'exports.p = exports.q = f;', ['p =f', 'q =f']],
    ['a required module', "exports.p = require('./m');", ['p ./m']],
    ['a name of one', "exports.p = require('./m').q;", ['p ./m#q']],
    ['an unknown value', 'exports.p = f();', ['p ?']],
    ['the last of two writes', 'exports.p = f;\nexports.p = g;', ['p =g']],
    ['a compiler placeholder first', 'exports.p = void 0;\nexports.p = f;', ['p =f']],
    ['a write the file may run', 'exports.p = f;\nif (x) exports.p = g;', ['p =f', 'p =g']],
    ['a later write it always runs', 'if (x) exports.p = f;\nexports.p = g;', ['p =g']],
    [
      'a write in a function, which may run at any time',
      'function set() {\n  exports.p = f;\n}\nexports.p = g;',
      ['p =f', 'p =g'],
    ],
    ['a write in a short circuit', 'exports.p = f;\nx && (exports.p = g);', ['p =f', 'p =g']],
    [
      'a write in a switch',
      'exports.p = f;\nswitch (x) {\n  case 1:\n    exports.p = g;\n}',
      ['p =f', 'p =g'],
    ],
    [
      'a write in a bare block, which always runs',
      'exports.p = f;\n{\n  exports.p = g;\n}',
      ['p =g'],
    ],
  ])('%s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });

  it.each([
    ['its write', '(function () {\n  exports.p = f;\n})();', ['p =f']],
    ['it replaces', 'exports.p = g;\n(function () {\n  exports.p = f;\n})();', ['p =f']],
    ['and is replaced', '(function () {\n  exports.p = f;\n})();\nexports.p = g;', ['p =g']],
    ['an arrow', 'exports.p = g;\n(() => {\n  exports.p = f;\n})();', ['p =f']],
    ['an operator', 'exports.p = g;\n!function () {\n  exports.p = f;\n}();', ['p =f']],
    ['.call(..)', 'exports.p = g;\n(function () {\n  exports.p = f;\n}).call(this);', ['p =f']],
    [
      'not by .bind(..), which calls nothing',
      'exports.p = g;\n(function () {\n  exports.p = f;\n}).bind(this);',
      ['p =g', 'p =f'],
    ],
    [
      'it may return before the write',
      'exports.p = g;\n(function () {\n  if (x) return;\n  exports.p = f;\n})();',
      ['p =g', 'p =f'],
    ],
    [
      'a return in a function of its own ends only that one',
      'exports.p = g;\n(function () {\n  f(() => {\n    return 1;\n  });\n  exports.p = f;\n})();',
      ['p =f'],
    ],
    [
      'an async one, which may wait',
      'exports.p = g;\n(async () => {\n  await 0;\n  exports.p = f;\n})();',
      ['p =g', 'p =f'],
    ],
    [
      'a generator, whose body no call runs',
      'exports.p = g;\n(function* () {\n  exports.p = f;\n})();',
      ['p =g', 'p =f'],
    ],
    [
      'in a branch',
      'exports.p = g;\nif (x) {\n  (function () {\n    exports.p = f;\n  })();\n}\nexports.p = C;',
      ['p =C'],
    ],
  ])('a function called where it is written: %s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });

  it.each([
    ['exports.default = module.exports', ['export= =f']],
    ['module.exports.default = module.exports', ['export= =f']],
    ['module.exports.default = f', ['export= =f', 'default =f']],
    ['module.exports.self = module.exports', ['export= =f', 'self ?']],
  ])('the module under a name of its own: %s', async (write, want) => {
    expect(await exported(`exports = module.exports = f;\n${write};`)).toEqual(want);
  });

  it('a name whose last value no call can run is no entry', async () => {
    expect(await exported('exports.p = f;\nexports.p = undefined;')).toEqual([]);
    expect(await exported('exports.p = 1;\nexports.q = f;')).toEqual(['q =f']);
  });
});

describe('names stored around module.exports = X', () => {
  it.each([
    ['before it: on the old object', 'exports.p = f;\nmodule.exports = g;', ['export= =g']],
    [
      'on `exports` after it: the old object',
      'module.exports = g;\nexports.p = f;',
      ['export= =g'],
    ],
    [
      'on `exports` after a chain with both',
      'exports = module.exports = g;\nexports.p = f;',
      ['export= =g', 'p =f'],
    ],
    [
      'on module.exports after it',
      'module.exports = g;\nmodule.exports.p = f;',
      ['export= =g', 'p =f'],
    ],
    [
      'in a function written before it, which runs later',
      'function set() {\n  module.exports.p = f;\n}\nmodule.exports = g;',
      ['p =f', 'export= =g'],
    ],
    [
      'on `exports` in a function that runs after it: the old object',
      'function set() {\n  exports.p = f;\n}\nmodule.exports = g;',
      ['export= =g'],
    ],
    [
      'before a write the file may run: a module that has a p has this one',
      'exports.p = f;\nif (x) module.exports = g;',
      ['p =f', 'export= =g'],
    ],
    [
      'on `exports` after a write the file may run: the same object when it does not',
      'if (x) module.exports = g;\nexports.p = f;',
      ['export= =g', 'p =f'],
    ],
    [
      'before it, in a branch: on the old object',
      'if (x) module.exports.p = f;\nmodule.exports = g;',
      ['export= =g'],
    ],
    [
      'on `exports` once it is the module again',
      'module.exports = g;\nexports = module.exports;\nexports.p = f;',
      ['export= =g', 'p =f'],
    ],
    [
      'on `exports` before it is the module again: the old object',
      'module.exports = g;\nexports.p = f;\nexports = module.exports;',
      ['export= =g'],
    ],
    [
      'on `exports` in a function, before it is the module again: it runs later',
      'module.exports = g;\nfunction set() {\n  exports.p = f;\n}\nexports = module.exports;',
      ['export= =g', 'p =f'],
    ],
    [
      'when `exports` alone is given another object: unknown',
      'exports = {};\nexports.p = f;',
      ['p ?'],
    ],
  ])('%s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });
});

describe('module.exports = { ... }: each key is a named export', () => {
  it('a name, a value, a function, a method and what another module gives', async () => {
    expect(
      await exported(
        [
          'module.exports = {',
          '  f,',
          '  a: g,',
          "  'b': C,",
          '  c: function () {},',
          '  d: () => {},',
          '  e() {},',
          '  async h() {},',
          '  *i() {},',
          "  j: require('./m'),",
          "  k: require('./m').p,",
          '  l: f(),',
          '  n: 1,',
          '};',
        ].join('\n'),
      ),
    ).toEqual([
      'f =f',
      'a =g',
      'b =C',
      'c module.exports.c().',
      'd module.exports.d().',
      'e module.exports.e().',
      'h module.exports.h().',
      'i module.exports.i().',
      'j ./m',
      'k ./m#p',
      'l ?',
    ]);
  });

  it.each([
    [
      'a getter: what it returns is not told',
      'module.exports = {\n  get p() {\n    return f;\n  },\n};',
      ['p ?'],
    ],
    [
      'under a guard, as a file that also runs in a browser writes it',
      "if (typeof module !== 'undefined') {\n  module.exports = { p: f };\n}",
      ['p =f'],
    ],
    [
      'one of two objects: either',
      'if (x) module.exports = { p: f };\nelse module.exports = { p: g };',
      ['p =f', 'p =g'],
    ],
    ['a later write replaces it', 'module.exports = { p: f };\nmodule.exports.p = g;', ['p =g']],
    [
      'a spread may replace the keys before it, not the ones after',
      'module.exports = { p: f, ...x, q: g };',
      ['p =f', 'p ?', 'q =g'],
    ],
    [
      'a computed key may be any key before it',
      'module.exports = { p: f, [x]: g, q: g };',
      ['p =f', 'p ?', 'q =g'],
    ],
    [
      'in a chain with a variable: what the variable holds is the module too',
      'const app = module.exports = { p: f };',
      ['export= =app', 'p =f'],
    ],
  ])('%s', async (_name, source, want) => {
    expect(await exported(source)).toEqual(want);
  });
});

describe('which files have one', () => {
  it('the table says commonJs, and stays incomplete: other code may add a name', async () => {
    expect((await extract('exports.p = f;\nfunction f() {}\n')).exports).toEqual({
      entries: [{ name: 'p', local: 'f' }],
      complete: false,
      commonJs: true,
    });
  });

  it.each([
    ['.cjs', 'src/a.cjs'],
    ['.jsx', 'src/a.jsx'],
  ])('a %s file', async (_ext, path) => {
    expect(await exported('module.exports = f;', path)).toEqual(['export= =f']);
  });

  it.each([
    ['a variable named module', 'var module = {};\nmodule.exports = f;'],
    ['a variable named exports', 'var exports = {};\nexports.p = f;'],
    ['an import named exports', "var exports = require('./m');\nexports.p = f;"],
    ['a parameter named module', '(function (module) {\n  module.exports = f;\n})({});'],
    ['a parameter named exports', '(function (exports) {\n  exports.p = f;\n})({});'],
    ['exports of another object', 'const o = {};\no.exports = f;\no.exports.p = f;'],
    ['no write', 'f(module.exports, exports.p);'],
  ])('%s is not the module: no entry', async (_name, source) => {
    const { exports } = await extract(DECLARED + source);
    expect([exports?.entries, exports?.commonJs]).toEqual([[], undefined]);
  });

  it('an ES module keeps its own table, and a TypeScript file has none of these', async () => {
    expect((await extract('export const a = 1;\nmodule.exports = a;\n')).exports).toEqual({
      entries: [{ name: 'a', local: 'a' }],
      complete: false,
    });
    expect((await extract('module.exports = f;\nfunction f() {}\n', 'src/a.ts')).exports).toEqual({
      entries: [],
      complete: true,
    });
  });
});

/** `<METHOD> -> <SYMBOL>` of each DEFINES a METHOD of src/a.js has. */
const inlineSymbols = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'DEFINES' && e.from.key.startsWith('file:src/a.js:METHOD:'))
    .map((e) => `${e.from.key.replace('file:src/a.js:METHOD:', '')} -> ${e.to.key}`);

describe('the SYMBOL of an exported function', () => {
  it('is the one its METHOD DEFINES, a local function of the file', async () => {
    const file = await extract('module.exports = function () {};\n');
    expect(inlineSymbols(file)).toEqual(['module.exports -> `src/a.js`/module.exports().']);
    expect(file.symbols.filter((s) => s.fqn.endsWith('().'))).toEqual([
      {
        fqn: '`src/a.js`/module.exports().',
        origin: 'local',
        language: 'javascript',
        properties: { kind: 'function' },
      },
    ]);
  });

  it('is the one the function already has: one name, one SYMBOL', async () => {
    const chain = await extract('exports.p = module.exports.q = function () {};\n');
    const [symbol, ...others] = inlineSymbols(chain).map((row) => row.split(' -> ')[1]);
    expect([typeof symbol, others]).toEqual(['string', []]);
    expect(chain.exports?.entries).toEqual([
      { name: 'p', fqn: symbol },
      { name: 'q', fqn: symbol },
    ]);
    // Decision 514 names a function stored on a class by the class.
    const stored = await extract('class C {}\nexports.make = C.make = function () {};\n');
    expect(inlineSymbols(stored)).toEqual(['C.make -> `src/a.js`/C#make().']);
    expect(stored.exports?.entries).toEqual([{ name: 'make', fqn: '`src/a.js`/C#make().' }]);
  });

  it('is not given to a function the module does not export', async () => {
    const file = await extract(
      [
        'module.exports = { p: function () {} };',
        'module.exports = { q: function () {} };',
        '',
      ].join('\n'),
    );
    expect(inlineSymbols(file)).toEqual(['q -> `src/a.js`/module.exports.q().']);
  });
});

// ── loop 13, decision 560: whether the exports hold a function under a name no entry has ──

/** Whether the file says that its exports hold no function under any other name. */
const isClosed = async (source: string, path = 'src/a.js'): Promise<boolean> =>
  ((await extract(DECLARED + source, path)).typeMembers ?? []).some(
    (m) => m.typeFqn === `\`${path}\`/` && m.name === '*' && m.settled === true && m.static,
  );

describe('a file that names all it exports says so (loop 13, decision 560)', () => {
  it.each([
    ['names written on exports', 'exports.p = f;\nmodule.exports.q = g;'],
    ['a literal', 'module.exports = { p: f, g, n: 1 };'],
    ['a function with names of its own', 'module.exports = f;\nmodule.exports.p = g;'],
    ['another module', "module.exports = require('./v');"],
    ['both at once', 'exports = module.exports = f;\nexports.p = g;'],
    [
      'the exports as their own default',
      'module.exports = f;\nmodule.exports.default = module.exports;',
    ],
    ['a variable of the statement', 'const app = module.exports = { p: f };\napp.q = g;'],
    ['a value no call can run', "exports.version = '1';\nexports.p = f;"],
    ['a name read back', 'exports.p = f;\nexports.p();\nif (exports.q) f(exports.p);'],
    ['module compared', 'exports.p = f;\nif (require.main === module) f();'],
    ['module tested', "if (typeof module !== 'undefined') module.exports = { p: f };"],
    ['another property of module', 'exports.p = f;\nf(module.id);'],
    ['a parameter of the name', 'exports.p = f;\nfunction h(exports) { f(exports); }'],
    ['this in a function', 'exports.p = function () { this.q = f; };'],
  ])('%s', async (_name, source) => {
    expect(await isClosed(source)).toBe(true);
  });

  it.each([
    ['a computed name', 'exports.p = f;\nexports[k] = g;'],
    ['a computed name of module.exports', 'module.exports = f;\nmodule.exports[k] = g;'],
    ['a spread', 'module.exports = { p: f, ...x };'],
    ['a computed key', 'module.exports = { p: f, [k]: g };'],
    ['a call given the exports', 'exports.p = f;\nmix(exports, x);'],
    ['a call given module.exports', 'exports.p = f;\nObject.assign(module.exports, x);'],
    ['a property defined', "exports.p = f;\nObject.defineProperty(exports, 'q', x);"],
    ['a call given module', 'exports.p = f;\nmix(module);'],
    ['another name for them', 'exports.p = f;\nconst e = exports;\ne.q = g;'],
    ['another name for module.exports', 'const e = (module.exports);\ne.q = g;\nexports.p = f;'],
    ['an operator', 'exports.p = f;\nexports.q ||= g;'],
    ['a pattern', 'exports.p = f;\n[exports.q] = x;'],
    ['the head of a loop', 'exports.p = f;\nfor (exports.q of x) f();'],
    ['this of the file', 'exports.p = f;\nthis.q = g;'],
    // Survivors of the sabotage.
    ['a call given the exports, compared', 'exports.p = f;\nif (mix(exports) === x) f();'],
    ['module under another operator', 'exports.p = f;\nconst m = module || x;\nm.exports.q = g;'],
    [
      'a variable given the exports by a chain',
      'const e = exports = module.exports;\ne.q = g;\nexports.p = f;',
    ],
    [
      'a name given the exports by a chain',
      'let e;\ne = exports = module.exports;\ne.q = g;\nexports.p = f;',
    ],
    [
      'a spread in one of two literals',
      'if (x) module.exports = { ...x };\nelse module.exports = { p: f };',
    ],
    ['no mention', 'f();'],
    ['an ES module', 'export { f as p };\nmodule.exports.q = g;'],
  ])('%s: no', async (_name, source) => {
    expect([await isClosed('exports.p = f;'), await isClosed(source)]).toEqual([true, false]);
  });

  it('a TypeScript file does not say', async () => {
    const source = 'module.exports = { p: f };';
    expect([await isClosed(source), await isClosed(source, 'src/a.ts')]).toEqual([true, false]);
  });
});
