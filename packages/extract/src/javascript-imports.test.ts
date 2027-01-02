// JavaScript imports on real trees (BMO-170 part 1, sprint J1; controller decision 338 and its S1
// answer C1), through the Extractor. Expected values were written by hand from:
// - the J1 checkpoint's Q1 option A as answer C1.1 rules it (reports/J1-checkpoint.md;
//   javascript.ts's doc states the rule): F1 `const x = require('m')`, F2 `const { a, b: c } =
//   require('m')` and F3 `require('m');`, counted only under the file's own require names: a free
//   `require` (nothing in the file binds the name), or a module-level `const N = createRequire(..)`
//   whose createRequire is imported from node:module (or module). A shadowed `require` records
//   nothing, a non-literal argument records nothing, and `require.resolve('m')` is no import;
// - Node.js's module rules: CommonJS gives each module a free `require` (the module wrapper), an ES
//   module has none (Node's docs, esm.md, section "No require, exports, or module.exports": a call
//   there is the file's own binding or a runtime error, never a module import; controller answer
//   C2.b), and `module.createRequire` makes one; ECMA-262 12.9.4: a string literal is a quoted
//   string, never a template;
// - C1.1's soundness narrowing, by decision 338c (a form that cannot be extracted soundly is left out
//   and named): an F1 or F2 binds only directly under the program, where its scope is the module's,
//   as TypeScript's `import x = require('m')`; below that its require() stays a CALL (a gap row);
// - the IMPORT shape of decisions 203, 205 and 270 (typescript-imports.test.ts): a whole-module
//   binding's site is its module string, a named binding's is its imported name, an alias only for a
//   lone renamed binding, one DECLARES from the lexical container, and an IMPORT is never descended,
//   so its require() is no CALL;
// - C1.4: the exports table is `complete: false` when the file holds `exports.` or `module.exports`,
//   read as the checkpoint states it (the conservative reading; round two, review B D5): when the
//   file holds the identifier `exports` anywhere, `module.exports`, or `module['exports']`.
// Round two (two independent reviews of the red commit): the cases marked `r2` fix named defects.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath, requiredName } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ModuleExports, PropertyValue } from './contract';
import { createExtractor } from './extractor';
import { javaScriptAdapter } from './javascript';
import { typeScriptAdapter } from './typescript';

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

/** Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function extract(source: string, path = 'main.cjs'): Promise<ExtractedFile> {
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
    return withoutUses(outcome.file);
  } finally {
    parsed.handle.release();
  }
}

const list = (value: PropertyValue | undefined): string =>
  Array.isArray(value) ? value.join(',') : String(value);

/**
 * Each IMPORT, sorted, as one text: `<scope:ordinal> <range> <source> names=.. bound=.. from=..`,
 * then ` alias=<a>` when it has one, ` by <container>` (its one DECLARES), and one line per ref site:
 * `  <line:col> <nameParts> <imported or (module)>-><local>[ reexport] in <scope>`.
 */
function imports(file: ExtractedFile): string[] {
  const prefix = `file:${file.path}:`;
  return file.nodes
    .filter((n) => n.label === 'IMPORT')
    .map((n) => {
      const p = n.properties;
      const by = file.edges
        .filter((e) => e.type === 'DECLARES' && e.to.key === n.id)
        .map((e) => e.from.key.slice(prefix.length));
      const head = [
        n.id.slice(`${prefix}IMPORT:`.length),
        formatRange(n.range),
        String(p['source_text']),
        `names=${list(p['imported_names'])}`,
        `bound=${list(p['bound_names'])}`,
        `from=${list(p['bound_imports'])}`,
        ...(p['alias'] === undefined ? [] : [`alias=${String(p['alias'])}`]),
        ...(p['is_type_only'] === false ? [] : ['TYPE-ONLY?']),
        `by ${by.join(',')}`,
      ].join(' ');
      const sites = file.refSites
        .filter((s) => s.nodeId === n.id)
        .map((s) => {
          const b = s.importBinding;
          const scope = s.scope === '$root' ? '$root' : s.scope.slice(prefix.length);
          return `  ${String(s.position.row + 1)}:${String(s.position.column)} ${s.nameParts.join('.')} ${b?.imported ?? '(module)'}->${b?.local ?? '?'}${b?.reexport === true ? ' reexport' : ''} in ${scope}`;
        });
      return [head, ...sites].join('\n');
    })
    .toSorted();
}

const sources = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => n.label === 'IMPORT').map((n) => String(n.properties['source_text']));
const calls = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => String(n.properties['callee_name']))
    .toSorted();
const members = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => n.label === 'MEMBER').map((n) => String(n.properties['name']));
/** An exports table with no entry. */
const none = (complete: boolean): ModuleExports => ({ entries: [], complete });

describe('ES module imports and `export ... from` (decision 203, read as TypeScript)', () => {
  it('default, named, namespace and side-effect imports; a named and a star re-export', async () => {
    const file = await extract(
      [
        "import a, { b as c } from './m.mjs';",
        "import * as ns from 'node:fs';",
        "import './side.js';",
        "export { x as y } from './x.js';",
        "export * from './all.js';",
        '',
      ].join('\n'),
      'main.mjs',
    );
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:36 ./m.mjs names=default,b bound=a,c from=default,b by MODULE:$root',
        '  1:7 default default->a in $root',
        '  1:12 b b->c in $root',
      ].join('\n'),
      [
        '$root:1 2:0-2:30 node:fs names= bound=ns from= alias=ns by MODULE:$root',
        '  2:20 node:fs (module)->ns in $root',
      ].join('\n'),
      '$root:2 3:0-3:19 ./side.js names= bound= from= by MODULE:$root',
      [
        '$root:3 4:0-4:32 ./x.js names=x bound=y from=x alias=y by MODULE:$root',
        '  4:9 x x->y reexport in $root',
      ].join('\n'),
      [
        '$root:4 5:0-5:25 ./all.js names=* bound=* from=* by MODULE:$root',
        '  5:14 * *->* reexport in $root',
      ].join('\n'),
    ]);
    expect(calls(file)).toEqual([]);
  });
});

describe('`default` in a specifier (BMO-249): a keyword to this grammar, a name to ECMA-262', () => {
  it('is the name an import asks for, and the name an export gives', async () => {
    const file = await extract(
      [
        "import { default as a } from './a.js';",
        "export { default } from './b.js';",
        "export { default as c } from './c.js';",
        "export { x as default } from './d.js';",
        '',
      ].join('\n'),
      'main.mjs',
    );
    expect(file.refSites.map((s) => s.importBinding)).toEqual([
      { module: './a.js', relativeDepth: 0, imported: 'default', local: 'a' },
      { module: './b.js', relativeDepth: 0, imported: 'default', local: 'default', reexport: true },
      { module: './c.js', relativeDepth: 0, imported: 'default', local: 'c', reexport: true },
      { module: './d.js', relativeDepth: 0, imported: 'x', local: 'default', reexport: true },
    ]);
  });

  it('names the local an ES module exports as its default', async () => {
    const file = await extract('function f() {}\nexport { f as default, f as g };\n', 'main.mjs');
    expect(file.exports).toEqual({
      entries: [
        { name: 'default', local: 'f' },
        { name: 'g', local: 'f' },
      ],
      complete: true,
    });
  });
});

describe('require(): F1, F2, F3 and F4 under a free `require` (a CommonJS file)', () => {
  it('F1: const, let and var bind the whole module at its string; no MEMBER, no CALL', async () => {
    const file = await extract(
      "const fs = require('node:fs');\nlet a = require(\"a\");\nvar b = require('b');\n",
    );
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:30 node:fs names= bound=fs from= by MODULE:$root',
        '  1:19 node:fs (module)->fs in $root',
      ].join('\n'),
      [
        '$root:1 2:0-2:21 a names= bound=a from= by MODULE:$root',
        '  2:16 a (module)->a in $root',
      ].join('\n'),
      [
        '$root:2 3:0-3:21 b names= bound=b from= by MODULE:$root',
        '  3:16 b (module)->b in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([[], []]);
    expect(file.symbols.map((s) => s.fqn)).toEqual(['`main.cjs`/']);
  });

  // Loop 13 decision 628: ECMA-262 14.3.1.2, each declarator is what it is in a statement of its own.
  it('several declarators: an IMPORT each, at its declarator; what is no require stays a MEMBER', async () => {
    const file = await extract("var fs = require('fs'), { a } = require('m'), n = f(1);\n");
    expect(imports(file)).toEqual([
      [
        '$root:0 1:4-1:22 fs names= bound=fs from= by MODULE:$root',
        '  1:17 fs (module)->fs in $root',
      ].join('\n'),
      ['$root:1 1:24-1:44 m names=a bound=a from=a by MODULE:$root', '  1:26 a a->a in $root'].join(
        '\n',
      ),
    ]);
    expect([members(file), calls(file)]).toEqual([['n'], ['f']]);
  });

  it('F2: one named binding per shorthand or key-to-name property, at the key; a lone pair is an alias', async () => {
    const file = await extract(
      [
        "const { readFile, join: j, 'x-y': xy, z = 1, w: v = 2, ...rest } = require('m');",
        "const { a: b } = require('n');",
        '',
      ].join('\n'),
    );
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:80 m names=readFile,join,x-y,z,w bound=readFile,j,xy,z,v from=readFile,join,x-y,z,w by MODULE:$root',
        '  1:8 readFile readFile->readFile in $root',
        '  1:18 join join->j in $root',
        '  1:27 x-y x-y->xy in $root',
        '  1:38 z z->z in $root',
        '  1:45 w w->v in $root',
      ].join('\n'),
      [
        '$root:1 2:0-2:30 n names=a bound=b from=a alias=b by MODULE:$root',
        '  2:8 a a->b in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([[], []]);
  });

  it('F2 with no binding left (a nested pattern, a computed key, a numeric key) is no form: the require() is an IMPORT of no name', async () => {
    // r2 (review A 6b): the numeric key `0: d` added.
    const file = await extract("const { a: { b }, [k]: c, 0: d } = require('o');\n");
    expect([imports(file), calls(file)]).toEqual([
      ['$root:0 1:35-1:47 o names= bound= from= by MODULE:$root\n  1:43 o (module)-> in $root'],
      [],
    ]);
  });

  it('F2: a nested pattern, a computed key and a numeric key bind nothing; their siblings keep theirs (r2)', async () => {
    // r2 (review B D8): one binding is left, a pair, so it is the alias.
    const file = await extract("const { a: { b }, [k]: c, 0: e, f: g } = require('o');\n");
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:54 o names=f bound=g from=f alias=g by MODULE:$root',
        '  1:32 f f->g in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([[], []]);
  });

  it('F4: one name of the module, as F2 binds it, at the name; another local name is its alias (BMO-267)', async () => {
    const file = await extract(
      ["const b = require('m').b;", "var c = require('./n').default;", ''].join('\n'),
    );
    expect(imports(file)).toEqual([
      ['$root:0 1:0-1:25 m names=b bound=b from=b by MODULE:$root', '  1:23 b b->b in $root'].join(
        '\n',
      ),
      [
        '$root:1 2:0-2:31 ./n names=default bound=c from=default alias=c by MODULE:$root',
        '  2:23 default default->c in $root',
      ].join('\n'),
    ]);
    expect([calls(file), members(file)]).toEqual([[], []]);
  });

  it('F4 below module level is the IMPORT of its require call; under a `require` the file binds, a CALL', async () => {
    const nested = await extract("function f() {\n  const b = require('m').b;\n}\n");
    const local = requiredName({ module: 'm', imported: 'b' });
    expect([imports(nested), calls(nested)]).toEqual([
      [`f:0 2:12-2:24 m names=b bound=b from=b by METHOD:f\n  2:25 b b->${local} in METHOD:f`],
      [],
    ]);
    const bound = await extract("function require() {}\nconst b = require('m').b;\n");
    expect([imports(bound), calls(bound), members(bound)]).toEqual([[], ['require'], ['b']]);
  });

  it('F2: a rest element binds nothing, so a lone pair beside it is the alias (r2)', async () => {
    // r2 (review A 6a): `alias` counts bindings, not properties.
    const file = await extract("const { a: b, ...rest } = require('m');\n");
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:39 m names=a bound=b from=a alias=b by MODULE:$root',
        '  1:8 a a->b in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([[], []]);
  });

  it('F3: the module is the exact text between the quotes, an escape kept (r2)', async () => {
    // r2 (review A 4): readStringLiteral's rule; the probe gives two string_fragments and an escape.
    const file = await extract("require('./a\\'b');\n");
    expect(sources(file)).toEqual(["./a\\'b"]);
    expect(calls(file)).toEqual([]);
  });

  it('F3: a require() statement, at any depth, is an IMPORT with no binding, declared by its container', async () => {
    const file = await extract(
      [
        "require('./polyfill');",
        'function f() {',
        "  require('./lazy');",
        '}',
        'if (x) {',
        "  require('./maybe');",
        '}',
        '',
      ].join('\n'),
    );
    expect(imports(file)).toEqual([
      '$root:0 1:0-1:22 ./polyfill names= bound= from= by MODULE:$root',
      '$root:1 6:2-6:21 ./maybe names= bound= from= by MODULE:$root',
      'f:0 3:2-3:20 ./lazy names= bound= from= by METHOD:f',
    ]);
    expect(calls(file)).toEqual([]);
  });

  // Issue 126: the require call is the IMPORT, so the declaration around it stays a statement of its function.
  // Issue 125: the ref site's local is the name its uses read as; `bound_names` has the one the file writes.
  it('F1 and F2 below module level (a function, a block, an inline function) are IMPORTs, late in a function', async () => {
    const file = await extract(
      [
        'function g() {',
        "  const fs = require('fs');",
        "  const { a, b: c } = require('a');",
        '}',
        'if (x) {',
        "  const y = require('y');",
        '}',
        'app.get(() => {',
        "  const db = require('./db');",
        '});',
        '',
      ].join('\n'),
    );
    const [fs, a, b, y, db] = [
      { module: 'fs' },
      { module: 'a', imported: 'a' },
      { module: 'a', imported: 'b' },
      { module: 'y' },
      { module: './db' },
    ].map(requiredName);
    expect(imports(file)).toEqual([
      `$root:0 6:12-6:24 y names= bound=y from= by MODULE:$root\n  6:20 y (module)->${y} in $root`,
      `g:0 2:13-2:26 fs names= bound=fs from= by METHOD:g\n  2:21 fs (module)->${fs} in METHOD:g`,
      `g:1 3:22-3:34 a names=a,b bound=a,c from=a,b by METHOD:g\n  3:10 a a->${a} in METHOD:g\n  3:13 b b->${b} in METHOD:g`,
      `get():0 9:13-9:28 ./db names= bound=db from= by METHOD:get()\n  9:21 ./db (module)->${db} in METHOD:get()`,
    ]);
    const late = file.nodes.filter((n) => n.properties['is_deferred'] === true);
    expect(late.map((n) => n.properties['source_text'])).toEqual(['fs', 'a', './db']);
    expect(calls(file)).toEqual(['get']);
    expect(members(file)).toEqual([]);
  });

  it('a name that may hold something else has no local of its own, and keeps its bound name', async () => {
    const file = await extract("function g(x) {\n  let a = require('a');\n  a = x;\n}\n");
    expect(imports(file)).toEqual([
      'g:0 2:10-2:22 a names= bound=a from= by METHOD:g\n  2:18 a (module)-> in METHOD:g',
    ]);
  });

  it.each([
    ['an array pattern', "const [a] = require('m');", '1:12-1:24', []],
    // F4 (BMO-267) is one plain name of the module, bound to one plain name.
    ['a member of a member', "const c = require('m').b.c;", '1:10-1:22', []],
    ['an optional member', "const b = require('m')?.b;", '1:10-1:22', []],
    ['a pattern on a member', "const { c } = require('m').b;", '1:14-1:26', []],
    ['a call of a member', "const b = require('m').b();", '1:10-1:22', ['b']],
    ['a member, not bound', "require('m').b;", '1:0-1:12', []],
    ['a member assigned', "b = require('m').b;", '1:4-1:16', []],
    ['an argument', "f(require('m'));", '1:2-1:14', ['f']],
    ['an assignment', "module.exports = require('m');", '1:17-1:29', []],
    ['a parenthesised call', "(require('m'));", '1:1-1:13', []],
    // r2 (review B D9): F3 is a statement whose expression is the require call itself.
    ['a call on the result', "require('m').init();", '1:0-1:12', ['init']],
  ])(
    '%s is no form, so the require call itself is the IMPORT, of no name (126)',
    async (_n, source, at, want) => {
      const file = await extract(`${source}\n`);
      expect(imports(file).map((text) => text.split('\n')[0])).toEqual([
        `$root:0 ${at} m names= bound= from= by MODULE:$root`,
      ]);
      expect(calls(file)).toEqual(want);
      expect(file.nodes.some((n) => n.properties['is_deferred'] === true)).toBe(false);
    },
  );

  it.each([
    ['a variable argument', 'require(x);', ['require']],
    ['a template with no substitution', 'require(`m`);', ['require']],
    ['a template with a substitution', 'require(`m${v}`);', ['require']],
    ['a concatenation', "require('a' + 'b');", ['require']],
    ['a second argument', "require('m', 1);", ['require']],
    ['no argument', 'require();', ['require']],
    ['an empty string', "require('');", ['require']],
    ['require.resolve', "require.resolve('m');", ['resolve']],
    ['module.require', "module.require('m');", ['require']],
    ['an optional call', "require?.('m');", ['require']],
    // r2 (review A 4): an ERROR inside the string (U+0000) leaves no module string.
    ['U+0000 in the string', "require('a\u0000b');", ['require']],
  ])(
    '%s imports nothing that the file tells: no IMPORT, the CALLs as TypeScript reads them',
    async (_n, source, want) => {
      const file = await extract(`${source}\n`);
      expect([imports(file), calls(file)]).toEqual([[], want]);
    },
  );
});

// Issue 125: a call on what a `require` gives is on a name that `requiredName` spells, which no code can.
describe('a call on a require itself', () => {
  it('at the top of the file, in a function, and on a member', async () => {
    const file = await extract(
      "require('./a').f(); function g() { require('./a').f(); new (require('./b').C)().m(); }",
    );
    const sites = file.refSites.filter(({ kind }) => kind === 'call');
    const a = requiredName({ module: './a' });
    expect(sites.map(({ nameParts }) => nameParts)).toEqual([
      [a, 'f'],
      [a, 'f'],
      ['m'],
      [requiredName({ module: './b' }), 'C'],
    ]);
  });
});

describe('a shadowed `require` records nothing (C1.1: the file binds the name)', () => {
  it.each([
    ['a parameter', "function f(require) {\n  require('m');\n}\nrequire('n');"],
    ['an arrow parameter', "const g = (require) => require('m');\nrequire('n');"],
    ['a local', "function h() {\n  const require = () => 1;\n  require('m');\n}\nrequire('n');"],
    ['a function name', "function require(m) {}\nrequire('n');"],
    ['a catch parameter', "try {} catch (require) {}\nrequire('n');"],
    ['a destructuring pattern', "const { require } = globalThis;\nrequire('n');"],
    ['a for-of head', "for (const require of []) {}\nrequire('n');"],
    ['an assignment', "require = null;\nrequire('n');"],
    // r2 (review B D3): the other binding forms javascript.ts's doc lists.
    ['a bare arrow parameter', "const g = require => require('m');\nrequire('n');"],
    ['a parameter pattern', "function f({ require }) {}\nrequire('n');"],
    ['an update', "require++;\nrequire('n');"],
    ['an operator assignment', "require += '';\nrequire('n');"],
    ['a for-in head with no declaration', "for (require in o) {}\nrequire('n');"],
    ['a class name', "class require {}\nrequire('n');"],
    ['a function expression name', "const h = function require() {};\nrequire('n');"],
    // r2 (review A 3): a catch pattern, a default, a rest parameter, a var array pattern.
    ['a catch pattern', "try {} catch ({ require }) {}\nrequire('n');"],
    ['a parameter with a default', "function f(a, require = 1) {}\nrequire('n');"],
    ['a rest parameter', "function f(...require) {}\nrequire('n');"],
    ['a var array pattern', "var [require] = x;\nrequire('n');"],
  ])('by %s: no require() anywhere in the file is an IMPORT', async (_n, source) => {
    const file = await extract(`${source}\n`);
    expect(sources(file)).toEqual([]);
    expect(calls(file)).toContain('require');
  });

  it('by an import: only the import statement is an IMPORT', async () => {
    const file = await extract("import { require } from './r.mjs';\nrequire('n');\n", 'main.mjs');
    expect(sources(file)).toEqual(['./r.mjs']);
    expect(calls(file)).toEqual(['require']);
  });

  it('by an import below the program, in a file that is no ES module: only that import (r2)', async () => {
    // r2 (review B D2): the import binds `require` though it does not make the file an ES module.
    const file = await extract(
      "function f() {\n  import { require } from './r.mjs';\n}\nrequire('n');\n",
    );
    expect(sources(file)).toEqual(['./r.mjs']);
    expect(calls(file)).toEqual(['require']);
  });
});

describe("an F1 shape where `require` is no require name is TypeScript's: a MEMBER and a CALL (r2)", () => {
  // r2 (review A 2): classify suppresses the MEMBER only for an F1 the file's require names make.
  it.each([
    [
      'main.mjs',
      "import x from './x.mjs';\nconst fs = require('fs');\nrequire('./side');",
      ['./x.mjs'],
      ['require', 'require'],
    ],
    ['main.cjs', "function require(m) {}\nconst fs = require('fs');", [], ['require']],
  ])('%s: %j', async (path, source, want, wantCalls) => {
    const file = await extract(`${source}\n`, path);
    expect([sources(file), members(file), calls(file)]).toEqual([want, ['fs'], wantCalls]);
  });
});

describe('an ES module has no free `require` (Node: an import or export statement makes one)', () => {
  it.each([
    [
      'main.mjs',
      "import x from './x.mjs';\nconst fs = require('fs');\nrequire('./side');",
      ['./x.mjs'],
    ],
    ['main.js', "export const a = 1;\nrequire('./side');", []],
    ['main.cjs', "export {};\nrequire('m');", []],
    // A dynamic import() is no import statement: the file is still CommonJS. BMO-221: it is an IMPORT.
    ['main.js', "const m = import('./m.mjs');\nrequire('./side');", ['./m.mjs', './side']],
    ['main.jsx', "require('./style.css');\nfunction A() {\n  return <div />;\n}", ['./style.css']],
  ])('%s: %j imports %j', async (path, source, want) => {
    const file = await extract(`${source}\n`, path);
    expect(sources(file)).toEqual(want);
  });

  it('an import statement below the program does not make an ES module (r2)', async () => {
    // r2 (review B D2): "directly under the program" (C2.b).
    const file = await extract(
      "function f() {\n  import { x } from './x.mjs';\n}\nrequire('n');\n",
    );
    expect(sources(file).toSorted()).toEqual(['./x.mjs', 'n']);
  });
});

describe('createRequire: a module-level `const N = createRequire(..)` makes N a require name', () => {
  it('N named `require` in an ES module: F1, F3 and F2 through it; the const itself is a MEMBER and a CALL', async () => {
    const file = await extract(
      [
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
        "const fs = require('node:fs');",
        "require('./side.cjs');",
        "const { a } = require('./a.cjs');",
        '',
      ].join('\n'),
      'main.mjs',
    );
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:44 node:module names=createRequire bound=createRequire from=createRequire by MODULE:$root',
        '  1:9 createRequire createRequire->createRequire in $root',
      ].join('\n'),
      [
        '$root:1 3:0-3:30 node:fs names= bound=fs from= by MODULE:$root',
        '  3:19 node:fs (module)->fs in $root',
      ].join('\n'),
      '$root:2 4:0-4:22 ./side.cjs names= bound= from= by MODULE:$root',
      [
        '$root:3 5:0-5:33 ./a.cjs names=a bound=a from=a by MODULE:$root',
        '  5:8 a a->a in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([['require'], ['createRequire']]);
  });

  it("an aliased createRequire from 'module': its N imports; a free `require` there still does not", async () => {
    const file = await extract(
      [
        "import { createRequire as cr } from 'module';",
        'const req = cr(import.meta.url);',
        "const x = req('x');",
        "require('z');",
        '',
      ].join('\n'),
      'main.mjs',
    );
    expect(imports(file)).toEqual([
      [
        '$root:0 1:0-1:45 module names=createRequire bound=cr from=createRequire alias=cr by MODULE:$root',
        '  1:9 createRequire createRequire->cr in $root',
      ].join('\n'),
      [
        '$root:1 3:0-3:19 x names= bound=x from= by MODULE:$root',
        '  3:14 x (module)->x in $root',
      ].join('\n'),
    ]);
    expect([members(file), calls(file)]).toEqual([['req'], ['cr', 'require']]);
  });

  const IMPORT_CR = "import { createRequire } from 'node:module';";
  // Loop 13 decision 628.
  it('N is one of several declarators', async () => {
    const source = `${IMPORT_CR}\nconst req = createRequire(u), other = 1;\nreq('x');\n`;
    expect(sources(await extract(source, 'main.mjs'))).toEqual(['node:module', 'x']);
  });

  it('an exported F1 is no form: its call is the IMPORT, and the name stays one the file declares (126)', async () => {
    const source = `${IMPORT_CR}\nconst req = createRequire(u);\nexport const x = req('x');\n`;
    const file = await extract(source, 'main.mjs');
    expect(sources(file)).toEqual(['node:module', 'x']);
    expect(members(file)).toEqual(['req', 'x']);
  });

  it.each([
    ['a let', `${IMPORT_CR}\nlet req = createRequire(u);\nreq('x');`, ['node:module']],
    [
      'a namespace import',
      "import * as mod from 'node:module';\nconst req = mod.createRequire(u);\nreq('x');",
      ['node:module'],
    ],
    [
      'a default import',
      "import mod from 'node:module';\nconst req = mod.createRequire(u);\nreq('x');",
      ['node:module'],
    ],
    [
      'another module',
      "import { createRequire } from './module.mjs';\nconst req = createRequire(u);\nreq('x');",
      ['./module.mjs'],
    ],
    [
      'a function-level const',
      `${IMPORT_CR}\nfunction f() {\n  const req = createRequire(u);\n  req('x');\n}`,
      ['node:module'],
    ],
    [
      'N bound again (a parameter)',
      `${IMPORT_CR}\nconst req = createRequire(u);\nfunction f(req) {\n  req('x');\n}\nreq('y');`,
      ['node:module'],
    ],
    [
      'createRequire bound again (a parameter)',
      `${IMPORT_CR}\nfunction g(createRequire) {}\nconst req = createRequire(u);\nreq('y');`,
      ['node:module'],
    ],
    // Post-implementation (sabotage survivors 2 and 8): javascript.ts's rule (b), C a named import of
    // createRequire that binds at module level, and nothing else in the file binds C.
    [
      'createRequire imported only below the program',
      "function f() {\n  import { createRequire } from 'node:module';\n}\nconst req = createRequire(u);\nreq('x');",
      ['node:module'],
    ],
    [
      'createRequire imported twice',
      `${IMPORT_CR}\nimport { createRequire } from './cr.mjs';\nconst req = createRequire(u);\nreq('x');`,
      ['node:module', './cr.mjs'],
    ],
  ])('%s: no require name, so only the import statement imports', async (_n, source, want) => {
    const file = await extract(`${source}\n`, 'main.mjs');
    expect(sources(file)).toEqual(want);
  });
});

describe('CommonJS exports leave the exports table incomplete (C1.4)', () => {
  it.each([
    ['exports.a', 'exports.a = 1;', none(false)],
    ['module.exports', 'module.exports = { a: 1 };', none(false)],
    ['module.exports.b', 'module.exports.b = 2;', none(false)],
    ["exports['c']", "exports['c'] = 3;", none(false)],
    ['exports in a function', 'function f() {\n  exports.x = 1;\n}', none(false)],
    // r2 (review B D4, D5): not only an assignment target, and the bare identifier too. Each of
    // these stores no value a call can run, so the table has no entry (BMO-267).
    ['module.exports as an argument', 'Object.assign(module.exports, { a: 1 });', none(false)],
    ['exports as an argument', 'Object.assign(exports, { b: 2 });', none(false)],
    ["module['exports']", "module['exports'] = {};", none(false)],
    [
      'an exports property of another object',
      'const o = { exports: 1 };\no.exports = 2;',
      none(true),
    ],
    ['a plain script', 'const a = 1;', none(true)],
    // r2 (review A 5): a comment and a string are no code.
    [
      'only a comment and a string name them',
      "// exports.a = 1\nconst s = 'module.exports';",
      none(true),
    ],
    [
      'an ES module that also assigns module.exports',
      'export const a = 1;\nmodule.exports = {};',
      { entries: [{ name: 'a', local: 'a' }], complete: false },
    ],
  ])('%s', async (_n, source, want) => {
    const file = await extract(`${source}\n`, 'main.js');
    expect(file.exports).toEqual(want);
  });
});

// r2 (review B D7): javascript.ts's doc, "the unbound adapter (no `forFile` asked) reads as a file with
// no require name": classify and classifyExpression are TypeScript's there; forFile's answer reads F1
// (declaring nothing) and F3.
describe('the adapter forFile was not asked: no require name (javascript.ts)', () => {
  it("its classify and classifyExpression are TypeScript's; forFile's answer reads F1 and F3 (r2)", async () => {
    const path = 'main.cjs';
    if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
    const parsed = await service.parse({
      key: path,
      text: "const x = require('m');\nrequire('n');\n",
    });
    if (!parsed.ok) throw new Error(parsed.error.message);
    try {
      const { root } = parsed.handle;
      const [f1, f3] = root.namedChildren;
      if (f1 === undefined || f3 === undefined) throw new Error('expected two statements');
      expect(javaScriptAdapter.classify(f1, 'MODULE')).toMatchObject({
        declares: 'MEMBER',
        name: 'x',
      });
      expect(javaScriptAdapter.classifyExpression?.(f3)).toEqual(
        typeScriptAdapter.classifyExpression?.(f3),
      );
      const bound = javaScriptAdapter.forFile?.(root);
      if (bound === undefined) throw new Error('no forFile');
      expect(bound.classify(f1, 'MODULE')).toBeUndefined();
      expect(bound.classifyExpression?.(f1)).toMatchObject({
        emits: 'IMPORT',
        sourceText: 'm',
        importedNames: [],
        typeOnly: false,
      });
      expect(bound.classifyExpression?.(f3)).toEqual({
        emits: 'IMPORT',
        sourceText: 'n',
        importedNames: [],
        typeOnly: false,
        bindings: [],
      });
    } finally {
      parsed.handle.release();
    }
  });
});

// BMO-221 (decisions 366, 367, 368, 377): JavaScript reads dynamic import() by the TypeScript rule.
function dynamicJsView(file: ExtractedFile) {
  return {
    imports: file.nodes
      .filter((n) => n.label === 'IMPORT')
      .map((n) => ({ id: n.id, range: n.range, properties: n.properties })),
    declares: file.edges
      .filter((e) => e.type === 'DECLARES' && e.to.label === 'IMPORT')
      .map((e) => `${e.from.key} -> ${e.to.key}`),
    calls: file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => ({ id: n.id, range: n.range, properties: n.properties })),
    inScope: file.edges
      .filter((e) => e.type === 'IN_SCOPE')
      .map((e) => `${e.from.key} -> ${e.to.key}`),
    sites: file.refSites,
  };
}

describe('dynamic import() (BMO-221)', () => {
  it('Scenario JS (amended): arrow METHOD load in a.mjs DECLARES a deferred IMPORT for pkg-x, no CALL', async () => {
    const file = await extract("export const load = () => import('pkg-x');", 'a.mjs');
    const id = 'file:a.mjs:IMPORT:load:0';
    expect(dynamicJsView(file)).toStrictEqual({
      imports: [
        {
          id,
          range: { startRow: 0, startColumn: 26, endRow: 0, endColumn: 41 },
          properties: {
            source_text: 'pkg-x',
            imported_names: [],
            bound_names: [''],
            bound_imports: [''],
            is_type_only: false,
            is_dynamic: true,
            is_deferred: true,
            status: 'ready',
          },
        },
      ],
      declares: [`file:a.mjs:METHOD:load -> ${id}`],
      calls: [],
      inScope: [],
      sites: [
        {
          id: `${id}#0`,
          nodeId: id,
          filePath: 'a.mjs',
          kind: 'import',
          scope: 'file:a.mjs:METHOD:load',
          position: { row: 0, column: 33 },
          nameParts: ['pkg-x'],
          importBinding: { module: 'pkg-x', relativeDepth: 0, local: '' },
        },
      ],
    });
  });

  it('non-literal import(x) at module level in a .js file: dynamic CALL with no IMPORT and no site', async () => {
    const file = await extract('const m = import(x);', 'a.js');
    expect(dynamicJsView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [
        {
          id: 'file:a.js:CALL:$root:0',
          range: { startRow: 0, startColumn: 10, endRow: 0, endColumn: 19 },
          properties: {
            callee_name: 'import',
            args_count: 1,
            kind: 'call',
            status: 'ready',
            resolution_status: 'dynamic',
          },
        },
      ],
      inScope: ['file:a.js:CALL:$root:0 -> file:a.js:MODULE:$root'],
      sites: [],
    });
  });

  // Post-implementation (owner decision 385): JavaScript has no type arguments, so
  // `f<import('./e').Y>(1)` is comparisons that run the import: one IMPORT (TypeScript reads none).
  it("f<import('./e').Y>(1) in a .js file is comparisons around a runtime import(): one IMPORT", async () => {
    const file = await extract("f<import('./e').Y>(1);", 'a.js');
    const id = 'file:a.js:IMPORT:$root:0';
    expect(dynamicJsView(file)).toStrictEqual({
      imports: [
        {
          id,
          range: { startRow: 0, startColumn: 2, endRow: 0, endColumn: 15 },
          properties: {
            source_text: './e',
            imported_names: [],
            bound_names: [''],
            bound_imports: [''],
            is_type_only: false,
            is_dynamic: true,
            status: 'ready',
          },
        },
      ],
      declares: [`file:a.js:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [
        {
          id: `${id}#0`,
          nodeId: id,
          filePath: 'a.js',
          kind: 'import',
          scope: '$root',
          position: { row: 0, column: 9 },
          nameParts: ['./e'],
          importBinding: { module: './e', relativeDepth: 0, local: '' },
        },
      ],
    });
  });
});
