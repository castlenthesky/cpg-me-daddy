// The three marks `cpg analyze` reads from the extractor (loop 13 decision 587, sprint 13M; schema
// version 21): METHOD.seat_stub, IMPORT.type_specifiers_only and CALL.resolves_module. Each is present
// only where it applies. Expected values were written by hand from:
// - seat_stub: the brief's item 3 and its S1 match forms: the function's body is one `throw` of
//   `new <X>(m)` or `<X>(m)`, <X> a name that is Error or ends in Error, m the first argument, a string
//   or a template literal whose text starts exactly `SEAT:`;
// - type_specifiers_only: tsc 5.9.3's AST for the same text (every ImportSpecifier or ExportSpecifier
//   isTypeOnly, and the clause itself not: no default name, no namespace, no `import type`);
// - resolves_module: item 5: the literal first argument of require.resolve or import.meta.resolve, read
//   by the dynamic import() rule (decision 376: a non-empty string, or a template with no substitution).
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

/** Each node of `label` as `<name>` or `<name>=<mark>` when it holds the property, in source order. */
async function marks(
  source: string,
  path: string,
  label: string,
  name: string,
  mark: string,
): Promise<string[]> {
  const file = await extract(source, path);
  return file.nodes
    .filter((n) => n.label === label)
    .map((n) => {
      const held = Object.hasOwn(n.properties, mark) ? `=${String(n.properties[mark])}` : '';
      return `${String(n.properties[name])}${held}`;
    });
}
const stubs = (source: string, path = 'a.ts') => marks(source, path, 'METHOD', 'name', 'seat_stub');
const typeSpecifiers = (source: string, path = 'a.ts') =>
  marks(source, path, 'IMPORT', 'source_text', 'type_specifiers_only');
const reexports = (source: string, path = 'a.ts') =>
  marks(source, path, 'IMPORT', 'source_text', 'is_reexport');
const resolved = (source: string, path = 'a.ts') =>
  marks(source, path, 'CALL', 'callee_name', 'resolves_module');

// ECMA-262 16.2.3: `export .. from` binds no name in the file that writes it.
describe('IMPORT.is_reexport (loop 14 decision 665)', () => {
  it.each([
    ['a name', "export { f } from './b';"],
    ['a name under another', "export { f as g } from './b';"],
    ['the default', "export { default } from './b';"],
    ['every name', "export * from './b';"],
    ['the module as one name', "export * as ns from './b';"],
    ['a type', "export type { T } from './b';"],
    ['a specifier that is a type', "export { type T } from './b';"],
  ])('marks an export of %s from another module', async (_what, source) => {
    expect(await reexports(`${source}\n`)).toEqual(['./b=true']);
    expect(await reexports(`${source}\n`, 'a.tsx')).toEqual(['./b=true']);
  });

  it('in JavaScript too', async () => {
    const source = "export { f } from './b';\nexport * from './c';\n";
    for (const path of ['a.js', 'a.mjs', 'a.jsx']) {
      // oxlint-disable-next-line no-await-in-loop -- three small sources
      expect([path, await reexports(source, path)]).toEqual([path, ['./b=true', './c=true']]);
    }
  });

  it.each([
    ['an import', "import { f } from './b';", './b'],
    ['an import that another statement exports', "import { f } from './b';\nexport { f };", './b'],
    ['an import whose default is exported', "import f from './b';\nexport default f;", './b'],
    ['a load', "import './b';", './b'],
    ['an export of nothing', "export {} from './b';", './b'],
    ['a dynamic import', "export const m = import('./b');", './b'],
    ['an import-equals', "import b = require('./b');\nexport { b };", './b'],
  ])('does not mark %s', async (_what, source, module) => {
    expect(await reexports(`${source}\n`)).toEqual([module]);
  });

  it('marks the one statement of a file, not the import beside it', async () => {
    const source = "import { f } from './b';\nexport { g } from './b';\nf();\n";
    expect(await reexports(source)).toEqual(['./b', './b=true']);
  });

  it('nothing in Python, where a package hands a name on with an import', async () => {
    const file = await extract('from .b import f\n\n__all__ = ["f"]\n', 'pkg/__init__.py');
    const imports = file.nodes.filter((n) => n.label === 'IMPORT');
    expect(imports.map((n) => Object.hasOwn(n.properties, 'is_reexport'))).toEqual([false]);
  });
});

describe('METHOD.seat_stub (loop 13 decision 587, item 3)', () => {
  it.each([
    ['a single-quoted message', "throw new Error('SEAT: later');"],
    ['a double-quoted message', 'throw new Error("SEAT: later");'],
    ['a template with no substitution', 'throw new Error(`SEAT: later`);'],
    ['a template with a substitution after the label', 'throw new Error(`SEAT: ${job} lands`);'],
    ['the label alone', "throw new Error('SEAT:');"],
    ['Error called without new', "throw Error('SEAT: later');"],
    ['a builtin subclass', "throw new TypeError('SEAT: later');"],
    ['a class whose name ends in Error', "throw new StoreError('SEAT: later');"],
    ['comments around the throw', "// SEAT: U10\n  throw new Error('SEAT: later'); // until then"],
    ['a comment after throw', "throw /* c */ new Error('SEAT: later');"],
    ['a comment before the message', "throw new Error(/* m */ 'SEAT: later');"],
    ['a second argument', "throw new Error('SEAT: later', { cause: job });"],
    ['a message on its own line', "throw new Error(\n    'SEAT: later',\n  );"],
  ])('marks a body that is one throw: %s', async (_name, body) => {
    expect(await stubs(`function f(job) {\n  ${body}\n}\n`)).toEqual(['f=true']);
  });

  it.each([
    ['another message', "throw new Error('not yet implemented (U10)');"],
    ['a label only in a comment', "// SEAT: U10\n  throw new Error('later');"],
    ['a space before the label', "throw new Error(' SEAT: later');"],
    ['the label further on', "throw new Error('later SEAT: x');"],
    ['another case', "throw new Error('Seat: later');"],
    ['no colon', "throw new Error('SEAT later');"],
    ['a longer word', "throw new Error('SEATS: later');"],
    ['a substitution before the label', 'throw new Error(`${job}SEAT: later`);'],
    ['a concatenation', "throw new Error('SEAT: ' + job);"],
    ['a label in the second argument', "throw new StoreError('WRITE', 'SEAT: later');"],
    ['a name that does not end in Error', "throw fail('SEAT: later');"],
    ['a name that only holds Error', "throw new Errors('SEAT: later');"],
    ['a member of a namespace', "throw new errors.StoreError('SEAT: later');"],
    ['a thrown string', "throw 'SEAT: later';"],
    ['no message', 'throw new Error();'],
    ['a statement before the throw', "job();\n  throw new Error('SEAT: later');"],
    ['a statement after the throw', "throw new Error('SEAT: later');\n  job();"],
    ['a throw on one path', "if (job) throw new Error('SEAT: later');"],
    ['a throw in a block of its own', "{ throw new Error('SEAT: later'); }"],
    ['a returned error', "return new Error('SEAT: later');"],
    ['an empty body', ''],
  ])('does not mark %s', async (_name, body) => {
    expect(await stubs(`function f(job) {\n  ${body}\n}\n`)).toEqual(['f']);
  });

  it('marks every kind of function with a body, and only the function that throws', async () => {
    const source = [
      'class C {',
      "  a() { throw new Error('SEAT: a'); }",
      "  static async b() { throw new Error('SEAT: b'); }",
      "  get c() { throw new Error('SEAT: c'); }",
      '  d() { return 1; }',
      '}',
      "const e = () => { throw new Error('SEAT: e'); };",
      "const o = { g() { throw new Error('SEAT: g'); } };",
      "function outer() { function inner() { throw new Error('SEAT: i'); } return inner; }",
      'function sig(): void;',
      '',
    ].join('\n');
    expect((await stubs(source)).toSorted()).toEqual([
      'a=true',
      'b=true',
      'c=true',
      'd',
      'e=true',
      'g=true',
      'inner=true',
      'outer',
      'sig',
    ]);
  });

  it('reads TSX and JavaScript as TypeScript, and leaves Python alone', async () => {
    const body = "function f() { throw new Error('SEAT: later'); }\n";
    for (const path of ['a.tsx', 'a.js', 'a.mjs', 'a.cjs']) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      expect([path, await stubs(body, path)]).toEqual([path, ['f=true']]);
    }
    expect(await stubs("def f():\n    raise NotImplementedError('SEAT: later')\n", 'a.py')).toEqual(
      ['f'],
    );
  });
});

describe('IMPORT.type_specifiers_only (loop 13 decision 587, item 4)', () => {
  it.each([
    "import { type A } from 'm';",
    "import { type A, type B as C } from 'm';",
    "import { type A, } from 'm';",
    "import { type /* c */ A } from 'm';",
    "import { /* c */ type A } from 'm';",
    "import {\n  type A,\n  // c\n  type B,\n} from 'm';",
    "import { type type } from 'm';",
    "import { type 'x-y' as H } from 'm';",
    "export { type A } from 'm';",
    "export { type A as Z, type B } from 'm';",
  ])('marks %j', async (text) => {
    expect(await typeSpecifiers(`${text}\n`)).toEqual(['m=true']);
  });

  it.each([
    "import { type } from 'm';",
    "import { type as D } from 'm';",
    "import { type, type A } from 'm';",
    "import { type A, B } from 'm';",
    "import { B, type A } from 'm';",
    "import { A } from 'm';",
    "import d, { type A } from 'm';",
    "import d from 'm';",
    "import * as ns from 'm';",
    "import {} from 'm';",
    "export {} from 'm';",
    "import 'm';",
    "import type { A } from 'm';",
    "import type d from 'm';",
    // Post-implementation (sabotage): syntax errors, which tsc reports; none is read as `type X`.
    "import type { type A } from 'm';",
    "import { typeof A } from 'm';",
    "import { type A, type B as @ C } from 'm';",
    "export { A } from 'm';",
    "export { A, type B } from 'm';",
    "export * from 'm';",
    "export type { A } from 'm';",
  ])('does not mark %j', async (text) => {
    expect(await typeSpecifiers(`${text}\n`)).toEqual(['m']);
  });

  it('reads TSX as TypeScript', async () => {
    expect(await typeSpecifiers("import { type A } from 'm';\n", 'a.tsx')).toEqual(['m=true']);
  });

  it('leaves is_type_only as it was: false for the inline form, true for the statement form', async () => {
    const source = "import { type A } from 'm';\nimport type { B } from 'n';\n";
    expect(await marks(source, 'a.ts', 'IMPORT', 'source_text', 'is_type_only')).toEqual([
      'm=false',
      'n=true',
    ]);
  });
});

describe('CALL.resolves_module (loop 13 decision 587, item 5)', () => {
  it.each([
    ["require.resolve('p/package.json')", 'p/package.json'],
    ['require.resolve("@s/p")', '@s/p'],
    ['require.resolve(`p`)', 'p'],
    ["require.resolve(/* c */ 'p')", 'p'],
    ["require.resolve('p', { paths: [] })", 'p'],
    ["require.resolve('./local')", './local'],
    ["import.meta.resolve('p/sub')", 'p/sub'],
    ['import.meta.resolve(`p`)', 'p'],
  ])('%s names %s', async (call, name) => {
    expect(await resolved(`const x = ${call};\n`)).toEqual([`resolve=${name}`]);
  });

  it('reads an awaited call too', async () => {
    expect(
      await resolved("export async function f() { return await import.meta.resolve('p'); }\n"),
    ).toEqual(['resolve=p']);
  });

  it.each([
    ['a computed name', 'require.resolve(name)', 'resolve'],
    ['a template with a substitution', 'require.resolve(`${name}/package.json`)', 'resolve'],
    ['a concatenation', "require.resolve(name + '/package.json')", 'resolve'],
    ['a name in the second argument', "require.resolve(name, 'p')", 'resolve'],
    ['an empty name', "require.resolve('')", 'resolve'],
    ['no argument', 'require.resolve()', 'resolve'],
    ['require.resolve.paths', "require.resolve.paths('p')", 'paths'],
    ['another resolve', "path.resolve('p')", 'resolve'],
    ['a bare resolve', "resolve('p')", 'resolve'],
    ['another object that has a require', "m.require.resolve('p')", 'resolve'],
    ['another member of import.meta', "import.meta.other('p')", 'other'],
    ['a deeper member of import.meta', "import.meta.env.resolve('p')", 'resolve'],
    ['new', "new require.resolve('p')", 'resolve'],
  ])('is absent for %s', async (_name, call, callee) => {
    expect(await resolved(`const x = ${call};\n`)).toEqual([callee]);
  });

  it('reads TSX and JavaScript as TypeScript', async () => {
    for (const path of ['a.tsx', 'a.cjs', 'a.js', 'a.mjs']) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      expect([path, await resolved("const x = require.resolve('p');\n", path)]).toEqual([
        path,
        ['resolve=p'],
      ]);
    }
  });
});
