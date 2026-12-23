// A TypeScript module's own export table, `ExtractedFile.exports` (controller decision 205), through
// the Extractor on real trees. Expected values were written by hand from:
// - typescript.ts's `moduleExports` doc comment: only the root's direct `export_statement`s with no
//   `source`, in source order, repeats kept; `export <declaration>` gives `{ name: n, local: n }` per
//   declared name; `export default <declaration>` `{ name: 'default', local: n }`; `export default
//   <identifier>;` `{ name: 'default', local }`; any other default value `{ name: 'default' }`;
//   `export { a, b as c }` `{ name: alias ?? name, local: name }`; `export as namespace` none;
//   `export =`, a destructuring declarator, a string module name, `declare global`, a string local
//   in a clause, or an ERROR anywhere in the statement make it unreadable (no entry, `complete`
//   false), and so does an ERROR child of the root.
// - extractor.ts's `extractFile` doc comment: `exports` is the adapter's `moduleExports(root)`, the
//   same object, when the adapter has that hook, the root is not an ERROR and the hook gives an
//   object; otherwise the file has no `exports` key (Python's adapter has no hook).
// The parse trees these cases stand on were read from the pinned grammar before the cases were
// written (node_modules/.ctl/wx.mjs, sprint 86); they are the extractor's input, never its output.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  ExtractedFile,
  LanguageAdapter,
  ModuleExport,
  ModuleExports,
  SyntaxNode,
} from './contract';
import { interfaceHash } from './digest';
import { createExtractor, extractFile } from './extractor';
import { adapterFor } from './registry';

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

const revisionOf = (source: string): string => createHash('sha256').update(source).digest('hex');

/** Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function extract(source: string, path = 'main.ts'): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: revisionOf(source),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** `{ name, local }`, or `{ name }` when `local` is undefined. */
const E = (name: string, local?: string): ModuleExport =>
  local === undefined ? { name } : { name, local };
/** An entry exported under its own name. */
const own = (name: string): ModuleExport => ({ name, local: name });

type Case = [what: string, source: string, entries: readonly ModuleExport[], complete: boolean];

describe('export <declaration>: each declared name under itself', () => {
  it.each<Case>([
    ['a function', 'export function f() {}', [own('f')], true],
    ['an async function', 'export async function f() {}', [own('f')], true],
    ['a generator', 'export function* g() {}', [own('g')], true],
    [
      'overload signatures and the body: repeats kept',
      'export function f(a: string): void;\nexport function f(a: unknown) {}',
      [own('f'), own('f')],
      true,
    ],
    ['a class', 'export class C {}', [own('C')], true],
    ['an abstract class', 'export abstract class A {}', [own('A')], true],
    ['a decorated class', '@d export class C {}', [own('C')], true],
    ['an interface', 'export interface I {}', [own('I')], true],
    ['a type alias', 'export type T = number;', [own('T')], true],
    ['an enum', 'export enum E { A }', [own('E')], true],
    ['a const enum', 'export const enum K { A }', [own('K')], true],
    [
      'a namespace of nothing (loop 13 decision 642)',
      'export namespace N {}',
      [{ ...own('N'), typeOnlyNamespace: true }],
      true,
    ],
    [
      'a module block with a name',
      'export module M {}',
      [{ ...own('M'), typeOnlyNamespace: true }],
      true,
    ],
    ['an import alias', 'export import A = B.C;', [own('A')], true],
    ['a declare function', 'export declare function g(): void;', [own('g')], true],
    ['a declare const', 'export declare const k: number;', [own('k')], true],
    ['a declare class', 'export declare class D {}', [own('D')], true],
    [
      'a declare namespace',
      'export declare namespace NS {}',
      [{ ...own('NS'), typeOnlyNamespace: true }],
      true,
    ],
    ['two const declarators, in order', 'export const a = 1, b = 2;', [own('a'), own('b')], true],
    ['a let with no value', 'export let x;', [own('x')], true],
    ['a var', 'export var y = 1;', [own('y')], true],
    // Round two (review F2): `default` in a comment, a decorator or a value is not the keyword.
    ['a comment saying default', 'export /* default */ function f() {}', [own('f')], true],
    ['a decorator argument saying default', "@dec('default') export class C {}", [own('C')], true],
    ['a value saying default', "export const k = 'default';", [own('k')], true],
    [
      'only the namespace itself, never what it exports inside',
      'export namespace N {\n  export const z = 1;\n}',
      [own('N')],
      true,
    ],
  ])('%s', async (_what, source, entries, complete) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete });
  });
});

describe('export default: the name default, local the declared name or the identifier', () => {
  it.each<Case>([
    ['a named function', 'export default function f() {}', [E('default', 'f')], true],
    ['a named async function', 'export default async function g() {}', [E('default', 'g')], true],
    ['a named class', 'export default class K {}', [E('default', 'K')], true],
    ['a named abstract class', 'export default abstract class A {}', [E('default', 'A')], true],
    ['an interface', 'export default interface I {}', [E('default', 'I')], true],
    [
      'a comment between export and default',
      'export /* c */ default function f() {}',
      [E('default', 'f')],
      true,
    ],
    ['a decorated class', '@d export default class C {}', [E('default', 'C')], true],
    ['an identifier', 'export default a;', [E('default', 'a')], true],
    // BMO-248: the anonymous function is METHOD `default`, so its local is `default`.
    [
      'an anonymous function: local default',
      'export default function () {}',
      [E('default', 'default')],
      true,
    ],
    // Loop 13 decision 617: the class `default`.
    [
      'an anonymous class: local default',
      'export default class {}',
      [E('default', 'default')],
      true,
    ],
    ['a parenthesised identifier: no local', 'export default (a);', [E('default')], true],
    ['a member expression: no local', 'export default a.b;', [E('default')], true],
    ['a literal: no local', 'export default 42;', [E('default')], true],
    [
      'an arrow function: local default',
      'export default () => 1;',
      [E('default', 'default')],
      true,
    ],
    [
      'never the declared name itself',
      'export default function f() {}\nfunction g() {}',
      [E('default', 'f')],
      true,
    ],
  ])('%s', async (_what, source, entries, complete) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete });
  });
});

describe('export { ... } with no source: the alias, or the name, over the local name', () => {
  it.each<Case>([
    [
      'names, a renamed one and one as the default',
      'export { a, b as c, d as default };',
      [own('a'), E('c', 'b'), E('default', 'd')],
      true,
    ],
    ['a string alias read as its content', "export { a as 'x-y' };", [E('x-y', 'a')], true],
    ['export type { T }', 'export type { T };', [own('T')], true],
    ['an inline type specifier', 'export { type T, x };', [own('T'), own('x')], true],
    ['export {}: none', 'export {};', [], true],
    ['braces holding only a comment: none', 'export { /* c */ };', [], true],
    [
      'an imported name exported by a clause is an entry',
      "import { a } from './m';\nexport { a };",
      [own('a')],
      true,
    ],
  ])('%s', async (_what, source, entries, complete) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete });
  });
});

describe('what gives no entry and leaves the table complete', () => {
  it.each<Case>([
    ['export as namespace', 'export as namespace X;', [], true],
    ['export * from', "export * from './m';", [], true],
    ['export * as ns from', "export * as ns from './m';", [], true],
    ['a named re-export', "export { a, b as c } from './m';", [], true],
    ['a default re-export', "export { default } from './m';", [], true],
    ['declarations not exported', 'function f() {}\nclass C {}\nconst a = 1;', [], true],
    ['an import alone', "import { a } from './m';", [], true],
    // Round two (review F1): only the root's own statements, never one inside a block.
    ['an export inside a namespace block', 'namespace N { export const z = 1; }', [], true],
    [
      'an export inside a declare module block',
      "declare module 'x' { export function f(): void; }",
      [],
      true,
    ],
    // Round two (review F3): an ERROR inside another statement is no ERROR child of the root.
    [
      'an ERROR inside a function that is not exported',
      'function broken() { @ }\nexport const a = 1;',
      [own('a')],
      true,
    ],
    ['an empty file', '', [], true],
  ])('%s', async (_what, source, entries, complete) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete });
  });
});

describe('unreadable: no entry from that statement, and the table incomplete', () => {
  it.each<Case>([
    ['export = an identifier', 'export = f;', [], false],
    ['export = an object', 'export = { a: 1 };', [], false],
    ['an object destructuring declarator', 'export const { p, q: r } = o;', [], false],
    ['an array destructuring declarator', 'export const [x] = arr;', [], false],
    [
      // Loop 13 decision 628: as `export const a = 1; export const { b } = o;`.
      'a destructuring declarator beside a plain one: the plain one listed',
      'export const a = 1, { b } = o;',
      [own('a')],
      false,
    ],
    ['a declare module with a string name', "export declare module 'x' {}", [], false],
    ['declare global', 'export declare global {}', [], false],
    ['a string local in a clause', "export { 'a' as b };", [], false],
    ['an ERROR in a clause: no name of it listed', 'export { a b };', [], false],
    ['an ERROR after an alias', 'export { a as b c };', [], false],
    // After the implementation (sabotage #7, sprint 86): a MISSING (empty) default value is unreadable.
    ['a MISSING default value', 'export default ;', [], false],
    // Round two (review F4): a statement is read whole; its readable specifiers are not listed either.
    ['a string local after a readable specifier', "export { a, 'b' as c };", [], false],
    // Round two (review F9): an ERROR anywhere in the statement, not only in a clause.
    ['an ERROR in an exported function body', 'export function f() { @ }', [], false],
    ['an ERROR in a default function body', 'export default function () { @ }', [], false],
    ['an ERROR inside a specifier', 'export { a as , b };', [], false],
    [
      'an ERROR child of the root: the readable statements still listed',
      'export const a = 1;\n)\nexport const b = 2;',
      [own('a'), own('b')],
      false,
    ],
    [
      'an unreadable statement between readable ones',
      'export function f() {}\nexport = g;\nexport class C {}',
      [own('f'), own('C')],
      false,
    ],
  ])('%s', async (_what, source, entries, complete) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete });
  });
});

describe('source order across statements', () => {
  it('lists each statement in turn, whatever its form', async () => {
    const source = [
      'export const a = 1;',
      'export default b;',
      "export { x } from './m';",
      'export { c as d };',
      'function e() {}',
      'export function e2() {}',
    ].join('\n');
    expect((await extract(source)).exports).toStrictEqual({
      entries: [own('a'), E('default', 'b'), E('d', 'c'), own('e2')],
      complete: true,
    });
  });
});

describe('which files carry a table (extractFile)', () => {
  it('a .tsx file: the same table', async () => {
    const file = await extract(
      'export default function App() {\n  return <div />;\n}\nexport const n = 1;',
      'src/app.tsx',
    );
    expect(file.exports).toStrictEqual({
      entries: [E('default', 'App'), own('n')],
      complete: true,
    });
  });

  it('a Python file: no exports key (its adapter has no moduleExports)', async () => {
    const file = await extract('def f():\n    pass\n', 'pkg/m.py');
    expect('exports' in file).toBe(false);
  });

  it("the adapter's object itself, asked once with the root; none for an ERROR root or an undefined answer", async () => {
    const ts = adapterFor('typescript');
    if (ts === undefined) throw new Error('no typescript adapter');
    const given: ModuleExports = { entries: [own('z')], complete: true };
    const asked: string[] = [];
    const spy = (answer: ModuleExports | undefined): LanguageAdapter => ({
      ...ts,
      moduleExports: (root: SyntaxNode) => {
        asked.push(root.type);
        return answer;
      },
    });
    const source = '}\nexport const a = 1;';
    const path = 'main.ts';
    if (!isWorkspacePath(path)) throw new Error('main.ts is not a workspace path');
    const parsed = await service.parse({ key: path, text: source });
    if (!parsed.ok) throw new Error(parsed.error.message);
    try {
      const root = parsed.handle.root;
      const errorNode = root.namedChildren.find((child) => child.type === 'ERROR');
      if (errorNode === undefined) throw new Error('precondition: the tree has an ERROR child');
      const request = (r: SyntaxNode) => ({
        path,
        grammarId: 'typescript',
        root: r,
        revision_id: revisionOf(source),
        lineCount: 2,
      });
      const files = [
        extractFile(request(root), spy(given)),
        extractFile(request(errorNode), spy(given)),
        extractFile(request(root), spy(undefined)),
      ].map((outcome) => {
        if (outcome.kind === 'failed') throw new Error(JSON.stringify(outcome.error));
        return outcome.file;
      });
      expect(files[0]?.exports).toBe(given);
      expect(files.slice(1).map((f) => 'exports' in f)).toEqual([false, false]);
      expect(asked).toEqual(['program', 'program']);
    } finally {
      parsed.handle.release();
    }
  });

  it('round two (review F10): a walk stopped on the budget still carries the table', async () => {
    const source = 'export const a = 1;\nexport const b = 2;';
    const path = 'main.ts';
    if (!isWorkspacePath(path)) throw new Error('main.ts is not a workspace path');
    const parsed = await service.parse({ key: path, text: source });
    if (!parsed.ok) throw new Error(parsed.error.message);
    try {
      const outcome = createExtractor().extract({
        path,
        grammarId: parsed.handle.language,
        root: parsed.handle.root,
        revision_id: revisionOf(source),
        lineCount: 2,
        budget: { maxNodes: 1 },
      });
      if (outcome.kind === 'failed') throw new Error(JSON.stringify(outcome.error));
      expect(outcome.kind).toBe('truncated');
      expect(outcome.file.exports).toStrictEqual({ entries: [own('a'), own('b')], complete: true });
    } finally {
      parsed.handle.release();
    }
  });

  it('gives an equal table for a second parse of the same text (I3)', async () => {
    const source = 'export function f() {}\nexport default g;\nexport { h as i };';
    const first = (await extract(source)).exports;
    expect(first?.entries.length).toBe(3);
    expect((await extract(source)).exports).toStrictEqual(first);
  });
});

// Controller decision 206.1: FILE.interface_hash sees the file's own export table, so a change of
// exported NAME alone moves it (before it, each pair below hashed the same: sprint 86's probe).
describe('interfaceHash sees the export table (controller decision 206.1)', () => {
  it.each([
    [
      '`export { a as b }` vs `export { a as c }`',
      'function a() {}\nexport { a as b };',
      'function a() {}\nexport { a as c };',
    ],
    [
      '`export function f` vs `function f; export default f`',
      'export function f() {}',
      'function f() {}\nexport default f;',
    ],
    [
      '`export { f }` vs `export { f as default }`',
      'function f() {}\nexport { f };',
      'function f() {}\nexport { f as default };',
    ],
    [
      'a complete table vs an incomplete one, the same entries',
      'export function f() {}',
      'export function f() {}\nexport = g;',
    ],
  ])('%s hash differently', async (_what, one, other) => {
    expect((await extract(one)).interfaceHash).not.toBe((await extract(other)).interfaceHash);
  });

  it('the statement order of the same entries does not move it', async () => {
    const one = await extract('function a() {}\nfunction b() {}\nexport { a, b };');
    const other = await extract('function a() {}\nfunction b() {}\nexport { b };\nexport { a };');
    expect(other.interfaceHash).toBe(one.interfaceHash);
  });

  it("a TypeScript file's hash is the one over its nodes and its table; a Python file's has no table", async () => {
    const ts = await extract('export function f() {}\nconst g = 1;\nexport default g;');
    expect(ts.exports?.entries.length).toBe(2);
    expect(ts.interfaceHash).toBe(interfaceHash(ts.nodes, [], ts.exports));
    expect(ts.interfaceHash).not.toBe(interfaceHash(ts.nodes));
    const py = await extract('def f():\n    pass\n', 'pkg/m.py');
    expect(py.interfaceHash).toBe(interfaceHash(py.nodes));
  });
});
