// BMO-255 (loop 13 decisions 590 and 591): where `await` is a keyword in JavaScript, `await (x).y()` awaits
// the call of y on `(x)`, and nothing calls a function named `await`; where it is a name, `await (x)` calls
// that function and y is called on what it gives. tree-sitter-javascript reads the second everywhere.
//
// The oracle is ECMA-262 and V8 (Node 24 ran or refused each source with a global function `await`):
// - 15.8.1: the body and parameters of an async function, arrow, method and async generator have [+Await];
// - 15.2, 15.3, 15.4, 15.5: those of any other function have [~Await], whatever is around it;
// - 15.7: a field's value has [~Await]; a computed name and the heritage have the class's own;
// - 16.2: a module's top level has [+Await]; 16.1: a script's has not. What only a module can hold (an
//   import, an export, `import.meta`, an await no script can parse) says which a file is, and so does `.mjs`.
// What each form after `await` gives is in the TS/JS twin of javascript-nested.test.ts.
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
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** `<kind> <receiver_text>.<callee_name>` of each CALL, sorted. */
const callsOf = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map(({ properties: p }) =>
      [String(p['kind']), [p['receiver_text'], p['callee_name']].filter(Boolean).join('.')].join(
        ' ',
      ),
    )
    .toSorted();

const ranges = (file: ExtractedFile) =>
  file.nodes.filter((n) => n.label === 'CALL').map((n) => [n.properties['callee_name'], n.range]);

/** The CALLs of `await (<of>).<name>()` where `await` is a keyword, and where it is a name. */
const awaited = (of: string, name: string): string[] => [`await (${of}).${name}`];
const called = (of: string, name: string): string[] => [`call await`, `call await (${of}).${name}`];

describe('JavaScript: `await (x).k()` in async code, beside `await (x).n()` where await is a name', () => {
  it.each([
    ['a function', 'async function f(x) { await (x).k(); } function g(x) { await (x).n(); }'],
    ['an arrow', 'const f = async (x) => { await (x).k(); }; const g = (x) => { await (x).n(); };'],
    ['an expression body', 'const f = async (x) => await (x).k(); const g = (x) => await (x).n();'],
    [
      'an arrow with a bare parameter',
      'const f = async x => await (x).k(); const g = x => await (x).n();',
    ],
    [
      'a function expression',
      'const f = async function (x) { await (x).k(); }; const g = function (x) { await (x).n(); };',
    ],
    ['a generator', 'async function* f(x) { await (x).k(); } function* g(x) { await (x).n(); }'],
    [
      'a generator expression',
      'const f = async function* (x) { await (x).k(); }; const g = function* (x) { await (x).n(); };',
    ],
    ['a method', 'class C { async f(x) { await (x).k(); } g(x) { await (x).n(); } }'],
    [
      'a static method',
      'class C { static async f(x) { await (x).k(); } static g(x) { await (x).n(); } }',
    ],
    [
      'an object method',
      'const o = { async f(x) { await (x).k(); }, get g() { return await (x).n(); } };',
    ],
    [
      'a function in another',
      'async function f(x) { await (x).k(); function g() { await (x).n(); } }',
    ],
    [
      'an arrow in another',
      'function f(x) { await (x).n(); use(async () => { await (x).k(); }); }',
    ],
    [
      'an arrow in an async one',
      'async function f(x) { await (x).k(); use(() => { await (x).n(); }); }',
    ],
    [
      'an object method in an async function',
      'async function f(x) { await (x).k(); const o = { g() { await (x).n(); } }; }',
    ],
    [
      'a function named async',
      'const o = { async f(x) { await (x).k(); }, async(x) { await (x).n(); } };',
    ],
    [
      'a key named async',
      'const o = { f: async function (x) { await (x).k(); }, async: function (x) { await (x).n(); } };',
    ],
    [
      'a comment that says async',
      'async function f(x) { await (x).k(); } /* async */ function /* async */ g(x) { await (x).n(); }',
    ],
    [
      "a class's computed name, and its field's value",
      'async function f(x) { class C { [await (x).k()]() {} v = () => await (x).n(); } }',
    ],
    [
      "a parameter's default",
      'async function f(x) { await (x).k(); use(function (a = await (x).n()) {}); }',
    ],
  ])('%s', async (_title, source) => {
    const calls = callsOf(await extract(source, 'a.js')).filter((call) => call !== 'call use');
    expect(calls).toEqual([...awaited('x', 'k'), ...called('x', 'n')]);
  });
});

describe("JavaScript: `await (x).k()` at a file's top level", () => {
  it.each([
    ['an import', 'a.js', "import x from './x.js';\nawait (x).k();\n"],
    ['an import below', 'a.js', "await (x).k();\nimport x from './x.js';\n"],
    ['an export', 'a.js', 'await (x).k();\nexport {};\n'],
    ['an export around it', 'a.js', 'export const y = await (x).k();\n'],
    ['import.meta', 'a.js', 'const u = import.meta.url;\nif (u) {\n  await (x).k();\n}\n'],
    ['import.meta in a function', 'a.js', 'const u = () => import.meta.url;\nawait (x).k();\n'],
    ['a for await', 'a.js', 'for await (const y of x) {\n}\nawait (x).k();\n'],
    ['an await in a block', 'a.js', 'if (y) {\n  await x;\n}\nawait (x).k();\n'],
    ['the name of a module', 'a.mjs', 'await (x).k();\n'],
  ])('a module, by %s: an await', async (_title, path, source) => {
    expect(callsOf(await extract(source, path))).toEqual(awaited('x', 'k'));
  });

  it.each(['x', '$x', "'x'", '"x"', '1', '{}', '!x'])(
    'a module, by `await %s`, which no script can hold: an await',
    async (operand) => {
      const source = `const y = await ${operand};\nawait (x).k();\n`;
      expect(callsOf(await extract(source, 'a.js'))).toEqual(awaited('x', 'k'));
    },
  );

  // Each script holds an async function too, so its own `await (x).k()` is an await all the same.
  it.each([
    ['nothing else', ''],
    ['new.target', 'function g() { return new.target; }\n'],
    ['an import()', "const m = import('./m.js');\n"],
    ['an await in a function', 'async function g(y) { await y; for await (const z of y) {} }\n'],
    [
      'awaits in an arrow and a method',
      'const g = async (y) => { await y; };\nconst o = { async m(y) { await y; } };\n',
    ],
    ['the name `await` alone, a line above another', 'await\nx\n'],
    ['the name `await` in a sum', 'await + x;\n'],
    ['the name `await` in a difference', 'await -x;\n'],
    // V8 runs these four too: a call, a subscript, a tagged template and two divisions.
    ['`await (x)` alone', 'await (x);\n'],
    ['`await [x]` alone', 'await [x];\n'],
    ['`` await `t` `` alone', 'await `t`;\n'],
    ['`await /x/g` alone', 'await /x/g;\n'],
  ])('a script, with %s: a call', async (_title, more) => {
    const source = `${more}await (x).n();\nasync function f(x) { await (x).k(); }\n`;
    const calls = callsOf(await extract(source, 'a.js')).filter((call) => !call.includes('import'));
    expect(calls).toEqual([...awaited('x', 'k'), ...called('x', 'n')]);
  });

  it('a CommonJS file: a call', async () => {
    const source = 'await (x).n();\nexports.f = async (x) => { await (x).k(); };\n';
    expect(callsOf(await extract(source, 'a.cjs'))).toEqual([
      ...awaited('x', 'k'),
      ...called('x', 'n'),
    ]);
  });
});

// 15.7: a field's value has [~Await], so in a script it is a name there too; V8 calls it.
it("JavaScript: `await` in the value of a script's class field is a name", async () => {
  const source = 'class C { v = await (x).n(); }\nasync function f(x) { await (x).k(); }\n';
  expect(callsOf(await extract(source, 'a.js'))).toEqual([
    ...awaited('x', 'k'),
    ...called('x', 'n'),
  ]);
});

it('JavaScript: what is awaited on a later line starts there', async () => {
  const source = 'async function f(x) {\n  await\n    (x).k()\n      .m();\n}\n';
  const js = ranges(await extract(source, 'a.js'));
  expect(js).toContainEqual(['k', { startRow: 2, startColumn: 4, endRow: 2, endColumn: 11 }]);
  expect(js).toEqual(ranges(await extract(source, 'a.ts')));
});

describe('JavaScript: what is no await of parentheses', () => {
  it('an array and a template after the name `await` are its subscript and its argument', async () => {
    const source =
      'async function f(x) { await (x).k(); }\nfunction g(x) { await [x].n(); await `t`.n(); }\n';
    expect(callsOf(await extract(source, 'a.js'))).toEqual([
      'await (x).k',
      'call await',
      'call await [x].n',
      'call await `t`.n',
    ]);
  });

  // V8 refuses both in async code, so neither has an operand to await.
  it.each(['await ().n()', 'await (...x).n()'])('`%s` is read as written', async (code) => {
    const calls = callsOf(await extract(`async function f(x) { ${code}; await (x).k(); }`, 'a.js'));
    expect(calls).toEqual([
      ...awaited('x', 'k'),
      'call await',
      `call ${code.slice(0, code.indexOf(').') + 1)}.n`,
    ]);
  });

  // The call is y's on `(new C())` and `(this.s)`, so its RefSite says what they are, as with no await.
  it('what is awaited keeps the receiver it is called on', async () => {
    const source = [
      'class C { k() {} }',
      'class K {',
      '  s = new C();',
      '  async f() { await (this.s).k(); }',
      '}',
      'async function g() { await (new C()).k(); }',
    ].join('\n');
    const file = await extract(source, 'a.js');
    const sites = file.refSites.filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'k');
    expect(sites).toHaveLength(2);
    expect(sites.find((s) => s.position.row === 3)).toMatchObject({
      receiverType: 'K',
      receiverPath: ['s'],
    });
    expect(sites.find((s) => s.position.row === 5)).toMatchObject({ receiverType: 'C' });
  });

  it('a file with a syntax error elsewhere reads its awaits too', async () => {
    const source = 'async function f(x) {\n  await (x).k();\n}\nfunction g() { let = ; }\n';
    const file = await extract(source, 'a.js');
    expect(callsOf(file)).toEqual(awaited('x', 'k'));
    expect(file.syntaxError).toBeDefined();
  });
});
