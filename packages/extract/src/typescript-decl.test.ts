// The TypeScript and TSX declaration table on real trees (U6b.1a, sprint 84, controller decision 201),
// through the Extractor, so each case is the graph a file gives: its nodes (ids, properties) and edges.
// Expected values were written by hand from:
// - decision 201(a): a MODULE per file; TYPE_DECL for a class (kind class); METHOD for a function, a
//   method, and a function bound by a `const` declarator (C-SCHEMA's METHOD.kind `lambda_named`,
//   04-schema.yaml method_kind); PARAM; MEMBER for a class field and for a variable
//   declarator (each of several since loop 13 decision 628); `exported`; the signature text;
// - decision 201(b): what is not emitted gives no node (typescript.test.ts pins the gap list);
// - decision 106: an exported declaration's range spans its export_statement;
// - the walker's rules (walk.ts; decisions 92, 95, 113, 114, 115, 193): ids, ordinals for a repeated
//   id, `params_count` is the PARAMs written plus one per destructured parameter (BMO-247), a
//   destructured parameter keeps its position and gives no PARAM, U+0000 omits a default or annotation and leaves the signature, an ERROR directly under a
//   container is one UNKNOWN, nested declarations in a METHOD body are its own (exported false);
// - the archive's rules (f18ee71 typescript.ts): a class member is never exported (it has no `export`
//   of its own); a getter, setter and constructor are kinds of their own; the signature is
//   `name<type params>(params): return`, each param as `pattern?: type = default`, `this` kept in the
//   signature with no position;
// - this unit's export reading (contract.ts `exportedNames`): `export { a, b as c }`, `export default
//   a;` and `export = a;` with no `from` make the module-level `a` exported;
// - sprint 86c (U6b.1c; owner decisions 208, 209a; controller decision 211): a module-level variable's
//   MEMBER carries `exported` by the same reading (211a); an interface, a type alias and an enum are
//   TYPE_DECLs of their kind, `structural` false only for an enum, with an interface's properties and
//   method signatures and an enum's members (211b); a class member, an interface property and an enum
//   member carry no `exported`.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type {
  ExtractedFile,
  ExtractOutcome,
  ExtractRequest,
  PropertyValue,
  SyntaxNode,
} from './contract';
import { createExtractor } from './extractor';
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

/**
 * Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it, with the
 * statement tier off (L6.2b: each case here pins a file's declaration elements exactly; the tier each
 * walked METHOD now gets is typescript-tier.test.ts's).
 */
async function extract(source: string, path = 'main.ts'): Promise<ExtractedFile> {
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
      tiers: { cfg: false },
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return withoutUses(outcome.file);
  } finally {
    parsed.handle.release();
  }
}

/** Parses `source` as main.ts and hands its root to `use`, releasing the tree after (review round 2). */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const key = 'main.ts';
  if (!isWorkspacePath(key)) throw new Error(`${key} is not a workspace path`);
  const parsed = await service.parse({ key, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

/** Each node as its id and properties; `file`, `revision_id`, `status`, `range`, `name_range` aside. */
function nodes(file: ExtractedFile): Record<string, PropertyValue>[] {
  return file.nodes.map((n) => {
    const props = Object.fromEntries(
      Object.entries(n.properties).filter(
        // body_hash (BMO-226 U-a) left out: its own suite is body-hash.test.ts
        ([k]) => !['file', 'revision_id', 'status', 'range', 'name_range', 'body_hash'].includes(k),
      ),
    );
    return { id: n.id, ...props };
  });
}

/** Each node's id with its `range` and, when it has one, its `name_range` (ladder README form). */
const ranges = (file: ExtractedFile): string[] =>
  file.nodes.map(
    (n) =>
      `${n.id} ${formatRange(n.range)}${n.nameRange === undefined ? '' : ` ${formatRange(n.nameRange)}`}`,
  );

/** Each edge as `TYPE from -> to`, sorted. */
const edges = (file: ExtractedFile): string[] =>
  file.edges.map((e) => `${e.type} ${e.from.key} -> ${e.to.key}`).toSorted();

const MOD = 'file:main.ts:MODULE:$root';
const moduleNode = (name = 'main', id = MOD) => ({ id, name });
const fn = (id: string, over: Record<string, PropertyValue>) => ({
  id: `file:main.ts:METHOD:${id}`,
  kind: 'function',
  exported: false,
  async: false,
  ...over,
});
const param = (id: string, over: Record<string, PropertyValue>) => ({
  id: `file:main.ts:PARAM:${id}`,
  ...over,
});
const member = (id: string, over: Record<string, PropertyValue> = {}) => ({
  id: `file:main.ts:MEMBER:${id}`,
  ...over,
});

/** A METHOD of the class `Shape` (a class member is never exported). */
const cls = (id: string, over: Record<string, PropertyValue>) =>
  fn(`Shape.${id}`, { kind: 'method', ...over });
/** A node id of `src/view.tsx`. */
const tsxId = (kind: string, id: string) => `file:src/view.tsx:${kind}:${id}`;

describe('functions (decision 201(a))', () => {
  it('an exported function: name, kind, signature with its defaults, params, the export range', async () => {
    const file = await extract(
      'export function greet(name: string, times = 1): string {\n  return name;\n}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('greet', {
        name: 'greet',
        signature: 'greet(name: string, times = 1): string',
        params_count: 2,
        exported: true,
        name_unread: true,
      }),
      param('greet.name', { name: 'name', ordinal: 0, type_text: 'string' }),
      param('greet.times', { name: 'times', ordinal: 1, default: '1' }),
    ]);
    // Decision 106: the export_statement's range; the name token; each parameter node.
    expect(ranges(file)).toEqual([
      `${MOD} 1:0-4:0`,
      'file:main.ts:METHOD:greet 1:0-3:1 1:16-1:21',
      'file:main.ts:PARAM:greet.name 1:22-1:34',
      'file:main.ts:PARAM:greet.times 1:36-1:45',
    ]);
    expect(edges(file)).toEqual([
      'DECLARES file:main.ts:MODULE:$root -> file:main.ts:METHOD:greet',
      'DEFINES file:main.ts:METHOD:greet -> `main.ts`/greet().',
      'DEFINES file:main.ts:MODULE:$root -> `main.ts`/',
      'HAS_PARAM file:main.ts:METHOD:greet -> file:main.ts:PARAM:greet.name',
      'HAS_PARAM file:main.ts:METHOD:greet -> file:main.ts:PARAM:greet.times',
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind, s.language])).toEqual([
      ['`main.ts`/', 'module', 'typescript'],
      ['`main.ts`/greet().', 'function', 'typescript'],
    ]);
  });

  it('overloads, async and generator functions, type parameters', async () => {
    const file = await extract(
      [
        'function a(): void;',
        'function a(x?: number): void {}',
        'async function b() {}',
        'function* c() {}',
        'export async function* d<T>(t: T) {}',
        'export default function e() {}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // A function_signature is a METHOD; the implementation repeats the id and takes ordinal 1.
      // Loop 13 decision 625, loop 14 decision 665: name_unread, on each METHOD, since no code names one.
      fn('a', {
        name: 'a',
        signature: 'a(): void',
        params_count: 0,
        bodiless: true,
        name_unread: true,
      }),
      fn('a:1', {
        name: 'a',
        signature: 'a(x?: number): void',
        params_count: 1,
        name_unread: true,
      }),
      // `a.x` was never minted before, so it takes no ordinal.
      param('a.x', { name: 'x', ordinal: 0, type_text: 'number' }),
      fn('b', { name: 'b', signature: 'b()', params_count: 0, async: true, name_unread: true }),
      fn('c', { name: 'c', signature: 'c()', params_count: 0, name_unread: true }),
      fn('d', {
        name: 'd',
        signature: 'd<T>(t: T)',
        params_count: 1,
        async: true,
        exported: true,
        name_unread: true,
      }),
      param('d.t', { name: 't', ordinal: 0, type_text: 'T' }),
      fn('e', { name: 'e', signature: 'e()', params_count: 0, exported: true, name_unread: true }),
    ]);
    expect(file.symbols.map((s) => s.fqn)).toEqual([
      '`main.ts`/',
      '`main.ts`/a().',
      '`main.ts`/b().',
      '`main.ts`/c().',
      '`main.ts`/d().',
      '`main.ts`/e().',
    ]);
  });

  it('a function bound to one const declarator is a lambda_named METHOD named by the const', async () => {
    const file = await extract(
      [
        'export const add = (a: number, b: number): number => a + b;',
        'const shout = async (s) => s;',
        'const lone = x => x;',
        'const later = async x => x;',
        'const tricky = async => async;',
        'const named = function inner(n: number) { return n; };',
        'const gen = function* () {};',
        'let mutable = () => 1;',
        'var old = function () {};',
        'const notFn = 1;',
        'const typed: number = 2;',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('add', {
        name: 'add',
        kind: 'lambda_named',
        signature: 'add(a: number, b: number): number',
        params_count: 2,
        exported: true,
        // Loop 13 decision 625, loop 14 decision 665: on each function here, since no code of the file names one.
        name_unread: true,
      }),
      param('add.a', { name: 'a', ordinal: 0, type_text: 'number' }),
      param('add.b', { name: 'b', ordinal: 1, type_text: 'number' }),
      fn('shout', {
        name: 'shout',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'shout(s)',
        params_count: 1,
        async: true,
      }),
      param('shout.s', { name: 's', ordinal: 0 }),
      fn('lone', {
        name: 'lone',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'lone(x)',
        params_count: 1,
      }),
      param('lone.x', { name: 'x', ordinal: 0 }),
      fn('later', {
        name: 'later',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'later(x)',
        params_count: 1,
        async: true,
      }),
      param('later.x', { name: 'x', ordinal: 0 }),
      // `async` here is the parameter's name, not the keyword.
      fn('tricky', {
        name: 'tricky',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'tricky(async)',
        params_count: 1,
      }),
      param('tricky.async', { name: 'async', ordinal: 0 }),
      fn('named', {
        name: 'named',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'named(n: number)',
        params_count: 1,
      }),
      param('named.n', { name: 'n', ordinal: 0, type_text: 'number' }),
      fn('gen', {
        name: 'gen',
        kind: 'lambda_named',
        name_unread: true,
        signature: 'gen()',
        params_count: 0,
      }),
      // Only `const` binds a function once; `let` and `var` are variables (MEMBER), each with its
      // `exported` (decision 211a).
      member('mutable', { name: 'mutable', exported: false }),
      member('old', { name: 'old', exported: false }),
      member('notFn', { name: 'notFn', exported: false }),
      member('typed', { name: 'typed', type_text: 'number', exported: false }),
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/add().', 'function'],
      ['`main.ts`/shout().', 'function'],
      ['`main.ts`/lone().', 'function'],
      ['`main.ts`/later().', 'function'],
      ['`main.ts`/tricky().', 'function'],
      ['`main.ts`/named().', 'function'],
      ['`main.ts`/gen().', 'function'],
      ['`main.ts`/mutable.', 'variable'],
      ['`main.ts`/old.', 'variable'],
      ['`main.ts`/notFn.', 'variable'],
      ['`main.ts`/typed.', 'variable'],
    ]);
    // The statement is the range (decision 106 for the exported one); the name is the const's.
    expect(ranges(file).slice(1, 2)).toEqual(['file:main.ts:METHOD:add 1:0-1:59 1:13-1:16']);
    expect(ranges(file).find((r) => r.startsWith('file:main.ts:METHOD:shout '))).toBe(
      'file:main.ts:METHOD:shout 2:0-2:29 2:6-2:11',
    );
    // Review round 2: a variable's MEMBER is its statement, `;` included, and its name_range its
    // name (decision 193).
    expect(ranges(file).slice(-4)).toEqual([
      'file:main.ts:MEMBER:mutable 8:0-8:22 8:4-8:11',
      'file:main.ts:MEMBER:old 9:0-9:25 9:4-9:7',
      'file:main.ts:MEMBER:notFn 10:0-10:16 10:6-10:11',
      'file:main.ts:MEMBER:typed 11:0-11:24 11:6-11:11',
    ]);
  });

  // Review round 2 (decisions 106, 193): an exported variable's range is its export statement.
  it('an exported variable is a MEMBER spanning its export statement, named by its identifier', async () => {
    const file = await extract('export const x = 1;\nexport let y: number;\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('x', { name: 'x', exported: true }),
      member('y', { name: 'y', type_text: 'number', exported: true }),
    ]);
    expect(ranges(file).slice(1)).toEqual([
      'file:main.ts:MEMBER:x 1:0-1:19 1:13-1:14',
      'file:main.ts:MEMBER:y 2:0-2:21 2:11-2:12',
    ]);
  });

  // Loop 13 decision 628 (ECMA-262 14.3.1.2): each declarator is what it is in a statement of its own.
  it('several declarators are a METHOD or MEMBER each, at the declarator', async () => {
    const file = await extract('export const p = 1, q = () => p;\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('p', { name: 'p', exported: true }),
      fn('q', {
        name: 'q',
        kind: 'lambda_named',
        signature: 'q()',
        params_count: 0,
        exported: true,
        name_unread: true,
      }),
    ]);
    expect(ranges(file).slice(1)).toEqual([
      'file:main.ts:MEMBER:p 1:13-1:18 1:13-1:14',
      'file:main.ts:METHOD:q 1:20-1:31 1:20-1:21',
    ]);
  });

  // BMO-247: a destructured parameter is one parameter, so it counts in params_count; `this` does not.
  it('parameters: optional, rest, this (no position), destructured (a position and a count, no PARAM)', async () => {
    const file = await extract(
      'function f(this: Window, { a }: Opts, [b]: number[], c?: string, ...rest: number[]) {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('f', {
        name: 'f',
        signature: 'f(this: Window, { a }: Opts, [b]: number[], c?: string, ...rest: number[])',
        params_count: 4,
      }),
      param('f.c', { name: 'c', ordinal: 2, type_text: 'string' }),
      param('f.rest', { name: 'rest', ordinal: 3, type_text: 'number[]' }),
    ]);
  });

  // Review round 2 (decision 114): the parser's zero-width MISSING name is an empty name. Sprint 86d
  // (decision 215): the MISSING name is a syntax error of the function, one zero-width UNKNOWN.
  it('an empty parameter name gives no PARAM, and the parameters after it keep their positions', async () => {
    const h = await extract('function h(=1, b) {}\n');
    expect(nodes(h)).toEqual([
      moduleNode(),
      fn('h', { name: 'h', signature: 'h(b)', params_count: 1 }),
      param('h.b', { name: 'b', ordinal: 1 }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
    expect(ranges(h).at(-1)).toBe('file:main.ts:UNKNOWN:$root:0 1:11-1:11');
    const k = await extract('function k(a, ?: number, b) {}\n');
    expect(nodes(k)).toEqual([
      moduleNode(),
      fn('k', { name: 'k', signature: 'k(a, b)', params_count: 2 }),
      param('k.a', { name: 'a', ordinal: 0 }),
      param('k.b', { name: 'b', ordinal: 2 }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
    expect(ranges(k).at(-1)).toBe('file:main.ts:UNKNOWN:$root:0 1:13-1:13');
  });

  it('a destructured rest parameter keeps its position, counts one (BMO-247) and gives no PARAM', async () => {
    const file = await extract('function r(b: string, ...[a]: number[]) {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('r', { name: 'r', signature: 'r(b: string, ...[a]: number[])', params_count: 2 }),
      param('r.b', { name: 'b', ordinal: 0, type_text: 'string' }),
    ]);
  });

  // Review round 2 (decision 115, I19): every annotation, not only a parameter's. Sprint 86d (decision
  // 215): the pinned grammar lexes each U+0000 in a string as an ERROR, one UNKNOWN in place. Sprint
  // 86e (decision 218): the return type holds that ERROR, so the signature leaves it out. Sprint 88a2
  // (decision 222(4)): the type parameter's default holds it too, so the signature cuts it.
  it('U+0000 in a variable or field type, a type parameter or a return type: omitted', async () => {
    const file = await extract(
      'const x: "\u0000" = "a";\nclass C {\n  f: "\u0000";\n}\nfunction g<T = "\u0000">(): "\u0000" {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('x', { name: 'x', exported: false }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
      {
        id: 'file:main.ts:TYPE_DECL:C',
        name: 'C',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      member('C.f', { name: 'f' }),
      { id: 'file:main.ts:UNKNOWN:C:0', reason: 'syntax-error' },
      fn('g', { name: 'g', signature: 'g<T>()', params_count: 0 }),
      { id: 'file:main.ts:UNKNOWN:$root:1', reason: 'syntax-error' },
      { id: 'file:main.ts:UNKNOWN:$root:2', reason: 'syntax-error' },
    ]);
    expect(ranges(file).filter((r) => r.includes(':UNKNOWN:'))).toEqual([
      'file:main.ts:UNKNOWN:$root:0 1:10-1:11',
      'file:main.ts:UNKNOWN:C:0 3:6-3:7',
      'file:main.ts:UNKNOWN:$root:1 5:16-5:17',
      'file:main.ts:UNKNOWN:$root:2 5:24-5:25',
    ]);
  });

  // Sprint 86e (decision 218): b's annotation holds the grammar's ERROR, so the signature leaves it
  // out too; a's default is no annotation and keeps decision 115's drop.
  it('a default or an annotation holding U+0000 is omitted; the signature drops U+0000 (decision 115)', async () => {
    const file = await extract('function f(a = "x\u0000y", b: "\u0000" = "z") {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('f', { name: 'f', signature: 'f(a = "xy", b = "z")', params_count: 2 }),
      param('f.a', { name: 'a', ordinal: 0 }),
      param('f.b', { name: 'b', ordinal: 1, default: '"z"' }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
      { id: 'file:main.ts:UNKNOWN:$root:1', reason: 'syntax-error' },
    ]);
    expect(ranges(file).slice(-2)).toEqual([
      'file:main.ts:UNKNOWN:$root:0 1:17-1:19',
      'file:main.ts:UNKNOWN:$root:1 1:26-1:27',
    ]);
  });
});

describe('classes (decision 201(a))', () => {
  const SOURCE = [
    'export abstract class Shape<T> extends Base implements Drawable {',
    '  static readonly unit: number = 1;',
    "  #secret = 'x';",
    '  label?: string;',
    '  [key: string]: unknown;',
    "  ['computed']() {}",
    '  constructor(private readonly repo: Repo, public size = 2) {',
    '    super();',
    '  }',
    '  get area(): number {',
    '    return 0;',
    '  }',
    '  set area(value: number) {}',
    '  static async load(this: void, id?: string, ...rest: number[]): Promise<void> {}',
    '  abstract draw(): void;',
    '  render(): void;',
    '  render(x?: number): void {}',
    '}',
    '',
  ].join('\n');

  it('a TYPE_DECL with its fields, constructor, accessors, methods and signatures', async () => {
    const file = await extract(SOURCE);
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:Shape',
        name: 'Shape',
        kind: 'class',
        exported: true,
        structural: true,
        base_names: ['Base'],
        bases_complete: false,
      },
      member('Shape.unit', { name: 'unit', type_text: 'number' }),
      member('Shape.#secret', { name: '#secret' }),
      member('Shape.label', { name: 'label', type_text: 'string' }),
      // The index signature and the computed name give nothing (gaps).
      cls('constructor', {
        name: 'constructor',
        kind: 'constructor',
        signature: 'constructor(repo: Repo, size = 2)',
        params_count: 2,
      }),
      param('Shape.constructor.repo', { name: 'repo', ordinal: 0, type_text: 'Repo' }),
      param('Shape.constructor.size', { name: 'size', ordinal: 1, default: '2' }),
      // Both parameters declare a field of the class as well (BMO-263, decision 516).
      member('Shape.repo', { name: 'repo', type_text: 'Repo', visibility: 'private' }),
      member('Shape.size', { name: 'size', visibility: 'public' }),
      cls('area', { name: 'area', kind: 'getter', signature: 'area(): number', params_count: 0 }),
      cls('area:1', {
        name: 'area',
        kind: 'setter',
        signature: 'area(value: number)',
        params_count: 1,
      }),
      param('Shape.area.value', { name: 'value', ordinal: 0, type_text: 'number' }),
      cls('load', {
        name: 'load',
        signature: 'load(this: void, id?: string, ...rest: number[]): Promise<void>',
        params_count: 2,
        async: true,
      }),
      param('Shape.load.id', { name: 'id', ordinal: 0, type_text: 'string' }),
      param('Shape.load.rest', { name: 'rest', ordinal: 1, type_text: 'number[]' }),
      cls('draw', { name: 'draw', signature: 'draw(): void', params_count: 0, bodiless: true }),
      cls('render', {
        name: 'render',
        signature: 'render(): void',
        params_count: 0,
        bodiless: true,
      }),
      cls('render:1', { name: 'render', signature: 'render(x?: number): void', params_count: 1 }),
      param('Shape.render.x', { name: 'x', ordinal: 0, type_text: 'number' }),
      // Sprint 88a (decision 224(b)): the constructor's `super()` is a bare call of `super`, after
      // every declaration (Pass B runs after Pass A, I21).
      {
        id: 'file:main.ts:CALL:Shape.constructor:0',
        callee_name: 'super',
        args_count: 0,
        kind: 'call',
      },
    ]);
  });

  it('DECLARES from the class, a SYMBOL per member, the class range spanning the export', async () => {
    const file = await extract(SOURCE);
    const declared = edges(file)
      .filter((e) => e.startsWith('DECLARES file:main.ts:TYPE_DECL:Shape -> '))
      .map((e) => e.slice('DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:'.length));
    expect(declared).toEqual([
      'MEMBER:Shape.#secret',
      'MEMBER:Shape.label',
      'MEMBER:Shape.repo',
      'MEMBER:Shape.size',
      'MEMBER:Shape.unit',
      'METHOD:Shape.area',
      'METHOD:Shape.area:1',
      'METHOD:Shape.constructor',
      'METHOD:Shape.draw',
      'METHOD:Shape.load',
      'METHOD:Shape.render',
      'METHOD:Shape.render:1',
    ]);
    // A repeated name DEFINES the one SYMBOL again (the getter and setter, the overloads).
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/Shape#', 'class'],
      ['`main.ts`/Shape#unit.', 'variable'],
      ['`main.ts`/Shape#`#secret`.', 'variable'],
      ['`main.ts`/Shape#label.', 'variable'],
      ['`main.ts`/Shape#constructor().', 'method'],
      ['`main.ts`/Shape#repo.', 'variable'],
      ['`main.ts`/Shape#size.', 'variable'],
      ['`main.ts`/Shape#area().', 'method'],
      ['`main.ts`/Shape#load().', 'method'],
      ['`main.ts`/Shape#draw().', 'method'],
      ['`main.ts`/Shape#render().', 'method'],
    ]);
    expect(ranges(file).slice(1, 3)).toEqual([
      'file:main.ts:TYPE_DECL:Shape 1:0-18:1 1:22-1:27',
      // The grammar's public_field_definition ends before its `;`.
      'file:main.ts:MEMBER:Shape.unit 2:2-2:34 2:18-2:22',
    ]);
  });

  // Sprint 88a (decision 224(a)): each decorator is a CALL of kind decorator in `$root`, ranged over the
  // whole decorator (typescript-calls.test.ts holds the decorator forms).
  it('a decorated class spans its decorator; an unexported class is not exported', async () => {
    const file = await extract('@Component({})\nexport class Card {}\n@sealed class Plain {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:Card',
        name: 'Card',
        kind: 'class',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      {
        id: 'file:main.ts:TYPE_DECL:Plain',
        name: 'Plain',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      {
        id: 'file:main.ts:CALL:$root:0',
        callee_name: 'Component',
        args_count: 1,
        kind: 'decorator',
      },
      { id: 'file:main.ts:CALL:$root:1', callee_name: 'sealed', args_count: 0, kind: 'decorator' },
    ]);
    expect(ranges(file).slice(1)).toEqual([
      'file:main.ts:TYPE_DECL:Card 1:0-2:20 2:13-2:17',
      'file:main.ts:TYPE_DECL:Plain 3:0-3:22 3:14-3:19',
      'file:main.ts:CALL:$root:0 1:0-1:14',
      'file:main.ts:CALL:$root:1 3:0-3:7',
    ]);
  });

  // Loop 13 decision 617: `const Anon = class {..}` is `class Anon {..}`, so no MEMBER Anon.
  it('export default class Named is exported; a class bound to a const is the class', async () => {
    const file = await extract('export default class Named {}\nconst Anon = class { x = 1; };\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:Named',
        name: 'Named',
        kind: 'class',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      {
        id: 'file:main.ts:TYPE_DECL:Anon',
        name: 'Anon',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      member('Anon.x', { name: 'x' }),
    ]);
  });
});

// Review round 2: a member's kind is read from its own keyword whatever modifiers come before it, on
// a definition and on a signature alike, never from the text of its body; a member named by a string,
// a number or a computed expression is a gap (CoverageManifest); a private name is a name.
describe('class members: kinds by keyword, names (decision 201(a, b))', () => {
  it('getter and setter whatever the modifiers, constructor overloads, and a method named get', async () => {
    const file = await extract(
      [
        'abstract class K {',
        '  public get x() { return 1; }',
        '  static get y() { return 2; }',
        '  private set z(v: number) {}',
        '  abstract get w(): number;',
        '  get () { return 0; }',
        '  m() { return async () => 1; }',
        '  #helper() {}',
        '}',
        'class L {',
        '  constructor(a: number);',
        '  constructor(a: number, b?: string) {}',
        '}',
        '',
      ].join('\n'),
    );
    const k = (id: string, over: Record<string, PropertyValue>) =>
      fn(`K.${id}`, { kind: 'method', params_count: 0, ...over });
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:K',
        name: 'K',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      k('x', { name: 'x', kind: 'getter', signature: 'x()' }),
      k('y', { name: 'y', kind: 'getter', signature: 'y()' }),
      k('z', { name: 'z', kind: 'setter', signature: 'z(v: number)', params_count: 1 }),
      param('K.z.v', { name: 'v', ordinal: 0, type_text: 'number' }),
      k('w', { name: 'w', kind: 'getter', signature: 'w(): number', bodiless: true }),
      k('get', { name: 'get', signature: 'get()' }),
      // `async` in its body is not its own
      k('m', { name: 'm', signature: 'm()' }),
      // Loop 13 decision 625: no code of the file names it.
      k('#helper', { name: '#helper', signature: '#helper()', name_unread: true }),
      {
        id: 'file:main.ts:TYPE_DECL:L',
        name: 'L',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      fn('L.constructor', {
        name: 'constructor',
        kind: 'constructor',
        signature: 'constructor(a: number)',
        params_count: 1,
        bodiless: true,
      }),
      param('L.constructor.a', { name: 'a', ordinal: 0, type_text: 'number' }),
      fn('L.constructor:1', {
        name: 'constructor',
        kind: 'constructor',
        signature: 'constructor(a: number, b?: string)',
        params_count: 2,
      }),
      // the second `a` repeats an id minted in this file, so it takes ordinal 1
      param('L.constructor.a:1', { name: 'a', ordinal: 0, type_text: 'number' }),
      param('L.constructor.b', { name: 'b', ordinal: 1, type_text: 'string' }),
      // A2b (decision 417): m's returned arrow is METHOD K.m.$return (kind lambda, inline, no
      // SYMBOL), declared in the second phase after every other node; `async` is its own.
      fn('K.m.$return', {
        name: '$return',
        kind: 'lambda',
        signature: '$return()',
        params_count: 0,
        async: true,
        inline: true,
      }),
    ]);
  });

  it('a field or method named by a string, a number or a computed name gives nothing', async () => {
    const file = await extract(
      [
        'class N {',
        '  [k] = 1;',
        "  'a' = 1;",
        '  0 = 1;',
        "  'b'() {}",
        '  1() {}',
        '  [k]() {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:N',
        name: 'N',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
    ]);
  });

  // Sabotage #4 (sprint 84): a comment inside the member, between its modifiers and its name, is the
  // member's child, not its keyword; only the member's own unnamed words count.
  it('a comment before the name is never a keyword: no getter, setter or async from it', async () => {
    const file = await extract(
      [
        'class A {',
        '  static /* get */ m() {}',
        '  public /* async */ n() {}',
        '  private /* set */ o(v: number) {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:A',
        name: 'A',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      fn('A.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0 }),
      fn('A.n', { name: 'n', kind: 'method', signature: 'n()', params_count: 0 }),
      fn('A.o', { name: 'o', kind: 'method', signature: 'o(v: number)', params_count: 1 }),
      param('A.o.v', { name: 'v', ordinal: 0, type_text: 'number' }),
    ]);
  });

  // Decisions 114 and 118: an empty name (the parser's zero-width MISSING one) is no node.
  it('a method whose name is empty gives no METHOD; the next member stays', async () => {
    const file = await extract('class C {\n  () {}\n  m() {}\n}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:C',
        name: 'C',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      fn('C.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0 }),
    ]);
  });
});

describe('exports by a statement that declares nothing (exportedNames)', () => {
  it('export { a, B as Bee, d } and export default e make those module-level names exported', async () => {
    const file = await extract(
      [
        'function a() {}',
        'class B {}',
        'const c = () => 1;',
        'let d = 1;',
        'function e() {}',
        'function f() {}',
        'export { a, B as Bee, d };',
        'export default e;',
        "export { f } from './elsewhere';",
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 14 decision 665: an export list names a, `export default` e, and neither reads it.
      fn('a', { name: 'a', signature: 'a()', params_count: 0, exported: true, name_unread: true }),
      {
        id: 'file:main.ts:TYPE_DECL:B',
        name: 'B',
        kind: 'class',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      // Loop 13 decision 625: name_unread, on the functions not exported that no code of the file names.
      fn('c', {
        name: 'c',
        kind: 'lambda_named',
        signature: 'c()',
        params_count: 0,
        name_unread: true,
      }),
      member('d', { name: 'd', exported: true }),
      fn('e', { name: 'e', signature: 'e()', params_count: 0, exported: true, name_unread: true }),
      // A re-export `from` another module names that module's `f`, not this one; the name is written, so
      // it is not name_unread.
      fn('f', { name: 'f', signature: 'f()', params_count: 0 }),
      // Sprint 85 (decision 203(b)): the re-export is an IMPORT of `./elsewhere`'s `f`.
      {
        id: 'file:main.ts:IMPORT:$root:0',
        source_text: './elsewhere',
        imported_names: ['f'],
        bound_names: ['f'],
        bound_imports: ['f'],
        is_type_only: false,
        is_reexport: true,
      },
    ]);
  });

  it('export = name exports it; a nested declaration of the same name stays unexported', async () => {
    const file = await extract(
      'function outer() {\n  function g() {}\n}\nfunction g() {}\nexport = g;\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 13 decision 625: name_unread, on the functions not exported that no code of the file names.
      fn('outer', { name: 'outer', signature: 'outer()', params_count: 0, name_unread: true }),
      fn('outer.g', { name: 'g', signature: 'g()', params_count: 0 }),
      // Loop 14 decision 665: `export = g` does not read the exported g.
      fn('g', { name: 'g', signature: 'g()', params_count: 0, exported: true, name_unread: true }),
    ]);
  });

  it("reads the root's export statements in source order, and nothing else", async () => {
    const source = [
      'export { a, b as c };',
      'export default d;',
      'export = e;',
      "export { f } from './f';",
      "export * from './g';",
      'export const h = 1;',
      'export default function i() {}',
      'export default 42;',
      'export as namespace Lib;',
      '',
    ].join('\n');
    const key = 'main.ts';
    if (!isWorkspacePath(key)) throw new Error(`${key} is not a workspace path`);
    const parsed = await service.parse({ key, text: source });
    if (!parsed.ok) throw new Error(parsed.error.message);
    try {
      expect(typeScriptAdapter.exportedNames?.(parsed.handle.root)).toEqual(['a', 'b', 'd', 'e']);
    } finally {
      parsed.handle.release();
    }
  });

  // Review round 2: a namespace's or an ambient module's exports are not the file's; `export =` and
  // `export default` name a declaration only through an identifier.
  it('never reads an export statement nested in a namespace or a module, nor a non-identifier', async () => {
    const source = [
      'function x() {}',
      'function z() {}',
      'namespace N {',
      '  export { x };',
      '}',
      "declare module 'm' {",
      '  export = z;',
      '}',
      'export = 42;',
      'export default (z);',
      '',
    ].join('\n');
    expect(await withRoot(source, (root) => typeScriptAdapter.exportedNames?.(root))).toEqual([]);
    expect(nodes(await extract(source))).toEqual([
      moduleNode(),
      fn('x', { name: 'x', signature: 'x()', params_count: 0 }),
      fn('z', { name: 'z', signature: 'z()', params_count: 0 }),
      // TypeScript makes a variable of N (loop 13 decision 642); its `export { x }` exports nothing of the file.
      member('N', { name: 'N', exported: false }),
    ]);
  });
});

describe('what is not emitted gives no node (decision 201(b))', () => {
  // Interfaces, type aliases and enums are TYPE_DECLs since sprint 86c (decision 211(b)): below.
  // BMO-248: an anonymous default function is METHOD `default` now (default-export.test.ts).
  // A namespace's are declarations since loop 13, sprint 13Y-a: opened-scopes.test.ts.
  it('ambient declarations', async () => {
    const file = await extract(
      ['declare function ambient(): void;', 'declare const env: string;', ''].join('\n'),
    );
    expect(nodes(file)).toEqual([moduleNode()]);
    expect(edges(file)).toEqual(['DEFINES file:main.ts:MODULE:$root -> `main.ts`/']);
  });

  it('destructuring variable statements, and block-nested declarations', async () => {
    const file = await extract(
      [
        'const { r } = obj;',
        'const [s] = arr;',
        'if (flag) {',
        '  function blocky() {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([moduleNode()]);
  });
});

describe('nested declarations in a METHOD body (decision 193 (4))', () => {
  // Decision 399 (BMO-181): block-nested function deeper is now declared as METHOD:outer.deeper in phase 2 (was absent); local variable value stays absent.
  it("a function, a const-bound function and a class are the METHOD's; a local variable is not", async () => {
    const file = await extract(
      [
        'export function outer() {',
        '  function inner(x: number) {}',
        '  const helper = () => 1;',
        '  class Local {}',
        '  const value = 1;',
        '  if (value) {',
        '    function deeper() {}',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 13 decision 625, loop 14 decision 665: name_unread, on each, since no code of the file names one.
      fn('outer', {
        name: 'outer',
        signature: 'outer()',
        params_count: 0,
        exported: true,
        name_unread: true,
      }),
      fn('outer.inner', {
        name: 'inner',
        signature: 'inner(x: number)',
        params_count: 1,
        name_unread: true,
      }),
      param('outer.inner.x', { name: 'x', ordinal: 0, type_text: 'number' }),
      fn('outer.helper', {
        name: 'helper',
        kind: 'lambda_named',
        signature: 'helper()',
        params_count: 0,
        name_unread: true,
      }),
      {
        id: 'file:main.ts:TYPE_DECL:outer.Local',
        name: 'Local',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      fn('outer.deeper', {
        name: 'deeper',
        signature: 'deeper()',
        params_count: 0,
        name_unread: true,
      }),
    ]);
    expect(edges(file).filter((e) => e.startsWith('DECLARES'))).toEqual([
      'DECLARES file:main.ts:METHOD:outer -> file:main.ts:METHOD:outer.deeper',
      'DECLARES file:main.ts:METHOD:outer -> file:main.ts:METHOD:outer.helper',
      'DECLARES file:main.ts:METHOD:outer -> file:main.ts:METHOD:outer.inner',
      'DECLARES file:main.ts:METHOD:outer -> file:main.ts:TYPE_DECL:outer.Local',
      'DECLARES file:main.ts:MODULE:$root -> file:main.ts:METHOD:outer',
    ]);
    expect(file.symbols.map((s) => s.fqn)).toEqual([
      '`main.ts`/',
      '`main.ts`/outer().',
      '`main.ts`/outer().inner().',
      '`main.ts`/outer().helper().',
      '`main.ts`/outer().Local#',
      '`main.ts`/outer().deeper().',
    ]);
  });
});

describe('syntax errors (decision 95)', () => {
  it('an ERROR directly under the program is one UNKNOWN; the declarations around it stay', async () => {
    const file = await extract('export function ok() {}\n)\nclass Box {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('ok', { name: 'ok', signature: 'ok()', params_count: 0, exported: true }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
      {
        id: 'file:main.ts:TYPE_DECL:Box',
        name: 'Box',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
    ]);
    expect(ranges(file)[2]).toBe('file:main.ts:UNKNOWN:$root:0 2:0-2:1');
  });

  it('an ERROR inside a declarator gives a MEMBER whose value is not read, and one UNKNOWN', async () => {
    // The recovered tree reads `const broken = ;` with an ERROR inside its declarator and the next
    // line's function as its value. The const is a MEMBER, as a Python assignment with an ERROR
    // inside it is; its value is not read, so no METHOD `broken` borrows `after`'s parameters and
    // body (graph accuracy, sprint 84). `after` itself is lost to the recovery; sprint 86d (owner
    // decision 212, controller decision 215) marks the damage with one UNKNOWN over the ERROR (`;`).
    const file = await extract('const broken = ;\nfunction after() {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('broken', { name: 'broken', exported: false }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
    expect(ranges(file).at(-1)).toBe('file:main.ts:UNKNOWN:$root:0 1:15-1:16');
    // Valid code that reads the same way is a function binding: `const x =` then a function.
    const valid = await extract('const x =\nfunction g(a: number) {}\n');
    expect(nodes(valid)).toEqual([
      moduleNode(),
      fn('x', { name: 'x', kind: 'lambda_named', signature: 'x(a: number)', params_count: 1 }),
      param('x.a', { name: 'a', ordinal: 0, type_text: 'number' }),
    ]);
  });

  // Review round 2: the MEMBER's value is Pass B's region (contract.ts MemberInfo.value), so the
  // recovered function must not be handed on as `broken`'s value either.
  it("the recovered declarator's MEMBER carries no value", async () => {
    const info = await withRoot('const broken = ;\nfunction after() {}\n', (root) => {
      const [statement] = root.namedChildren;
      return statement === undefined ? undefined : typeScriptAdapter.classify(statement, 'MODULE');
    });
    expect(info).toMatchObject({ declares: 'MEMBER', name: 'broken' });
    expect(info?.declares === 'MEMBER' ? info.value : 'not a MEMBER').toBeUndefined();
  });

  // Review round 2 (decision 117): a class header's ERROR is an UNKNOWN in the class, before its body.
  it("an ERROR in a class header is an UNKNOWN in the class's scope, before its members", async () => {
    const file = await extract(
      'class F extends G ) {\n  m() {}\n}\nabstract class M extends N ] {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:F',
        name: 'F',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: false,
      },
      { id: 'file:main.ts:UNKNOWN:F:0', reason: 'syntax-error' },
      fn('F.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0 }),
      {
        id: 'file:main.ts:TYPE_DECL:M',
        name: 'M',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: false,
      },
      { id: 'file:main.ts:UNKNOWN:M:0', reason: 'syntax-error' },
    ]);
    expect(ranges(file).filter((r) => r.includes(':UNKNOWN:'))).toEqual([
      'file:main.ts:UNKNOWN:F:0 1:18-1:19',
      'file:main.ts:UNKNOWN:M:0 4:27-4:28',
    ]);
  });

  // Review round 2 (decision 95): directly under a class body, as under the program.
  it('an ERROR directly in a class body is an UNKNOWN in the class; the members around it stay', async () => {
    const file = await extract('class E {\n  a = 1;\n  )\n  m() {}\n}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:E',
        name: 'E',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      member('E.a', { name: 'a' }),
      { id: 'file:main.ts:UNKNOWN:E:0', reason: 'syntax-error' },
      fn('E.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0 }),
    ]);
    expect(ranges(file)[3]).toBe('file:main.ts:UNKNOWN:E:0 3:2-3:3');
  });
});

describe('TSX (C-PARSE I5: .tsx is the tsx grammar, one adapter table)', () => {
  it('a component function, a class component, its field and method, JSX bodies', async () => {
    const file = await extract(
      [
        'export function View({ title }: Props) {',
        '  return <div>{title}</div>;',
        '}',
        'export default class Page extends Component {',
        '  state = {};',
        '  render() {',
        '    return <View title="x" />;',
        '  }',
        '}',
        '',
      ].join('\n'),
      'src/view.tsx',
    );
    expect(nodes(file)).toEqual([
      { id: 'file:src/view.tsx:MODULE:$root', name: 'src/view' },
      {
        id: tsxId('METHOD', 'View'),
        name: 'View',
        kind: 'function',
        signature: 'View({ title }: Props)',
        params_count: 1,
        exported: true,
        async: false,
      },
      {
        id: tsxId('TYPE_DECL', 'Page'),
        name: 'Page',
        kind: 'class',
        exported: true,
        structural: true,
        base_names: ['Component'],
        bases_complete: true,
      },
      { id: tsxId('MEMBER', 'Page.state'), name: 'state' },
      {
        id: tsxId('METHOD', 'Page.render'),
        name: 'render',
        kind: 'method',
        signature: 'render()',
        params_count: 0,
        exported: false,
        async: false,
      },
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.language])).toEqual([
      ['`src/view.tsx`/', 'typescript'],
      ['`src/view.tsx`/View().', 'typescript'],
      ['`src/view.tsx`/Page#', 'typescript'],
      ['`src/view.tsx`/Page#state.', 'typescript'],
      ['`src/view.tsx`/Page#render().', 'typescript'],
    ]);
  });
});

/**
 * Parses `source` at `path` and extracts the tree at main.ts as `grammarId` (default: the parsed
 * language), the request completed by `extra`; the statement tier off unless `extra` says (L6.2b).
 */
async function outcomeOf(
  source: string,
  path: string,
  grammarId?: string,
  extra: Partial<ExtractRequest> = {},
): Promise<ExtractOutcome> {
  const target = 'main.ts';
  if (!isWorkspacePath(target) || !isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path: target,
      grammarId: grammarId ?? parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      tiers: { cfg: false },
      ...extra,
    });
  } finally {
    parsed.handle.release();
  }
}

// C-EXTRACT's invariants on a TypeScript tree: one case each for those the adapter can break. I5-I10
// and I19 are the builder's asserts on every extract (the ladder runs all 11 TS files ok); I3 and I14
// are ladder.test.ts's, I13 typescript.test.ts's, I23 ladder.test.ts's emoji.ts, I25 extractor.test.ts's.
describe("C-EXTRACT's invariants on a TypeScript tree", () => {
  it('a tree whose root is not a program is a failed outcome, never a throw (I4)', async () => {
    const got = await outcomeOf('x = 1\n', 'main.py', 'typescript');
    expect(got.kind === 'failed' && got.error.code).toBe('root-type-mismatch');
  });

  it('asking for the expression tier fails tier-disabled (I16)', async () => {
    const got = await outcomeOf('function a() {}\n', 'main.ts', undefined, {
      tiers: { expression: true },
    });
    expect(got.kind === 'failed' && got.error).toMatchObject({
      code: 'tier-disabled',
      path: 'main.ts',
    });
  });

  it('a budget hit is truncated with its report, never a short ok (I17)', async () => {
    const got = await outcomeOf(
      'function a() {}\nfunction b() {}\nfunction c() {}\n',
      'main.ts',
      undefined,
      { budget: { maxNodes: 3 } },
    );
    if (got.kind !== 'truncated') throw new Error(`expected truncated, got ${got.kind}`);
    // the program is the first node visited, a and b the next two; c is the one dropped
    expect({ ...got.truncation, droppedRange: formatRange(got.truncation.droppedRange) }).toEqual({
      limit: 'maxNodes',
      limitValue: 3,
      droppedAtNodeType: 'function_declaration',
      droppedRange: '3:0-3:15',
    });
    expect(got.file.nodes.map((n) => n.id)).toEqual([
      MOD,
      'file:main.ts:METHOD:a',
      'file:main.ts:METHOD:b',
    ]);
  });

  // Sprint 85 (decision 203(a)): imports are IMPORTs with one import ref site per bound name, and no
  // IMPORTS edge (the resolver's, I11). typescript-imports.test.ts holds the import forms one by one.
  // Sprint 88a (decisions 224, 227): each call is a CALL IN_SCOPE its METHOD or the MODULE, with a
  // call site at its last name segment (I20) and, on a name chain, receiver sites declined
  // receiver-unknown (I12); no CALLS edge, not even to the same file's `f` (the resolver's, 88b).
  it('calls give CALLs, IN_SCOPE and call sites, no CALLS; imports give IMPORTs and import sites, no IMPORTS (I11, I12)', async () => {
    const file = await extract(
      "import { x } from './x';\nimport * as y from 'y';\nexport function f() {\n  return x(1) + y.z();\n}\nf();\n",
    );
    expect(file.nodes.map((n) => n.label)).toEqual([
      'MODULE',
      'METHOD',
      'IMPORT',
      'IMPORT',
      'CALL',
      'CALL',
      'CALL',
    ]);
    expect(edges(file)).toEqual([
      `DECLARES ${MOD} -> file:main.ts:IMPORT:$root:0`,
      `DECLARES ${MOD} -> file:main.ts:IMPORT:$root:1`,
      `DECLARES ${MOD} -> file:main.ts:METHOD:f`,
      'DEFINES file:main.ts:METHOD:f -> `main.ts`/f().',
      `DEFINES ${MOD} -> \`main.ts\`/`,
      `IN_SCOPE file:main.ts:CALL:$root:0 -> ${MOD}`,
      'IN_SCOPE file:main.ts:CALL:f:0 -> file:main.ts:METHOD:f',
      'IN_SCOPE file:main.ts:CALL:f:1 -> file:main.ts:METHOD:f',
    ]);
    // `x` is a named import, its site at the name (I20); `* as y` binds the whole module, its site at
    // the module string (2:19), its name part the module as written.
    expect(file.refSites).toEqual([
      {
        id: 'file:main.ts:IMPORT:$root:0#0',
        nodeId: 'file:main.ts:IMPORT:$root:0',
        filePath: 'main.ts',
        kind: 'import',
        scope: '$root',
        position: { row: 0, column: 9 },
        nameParts: ['x'],
        importBinding: { module: './x', relativeDepth: 0, imported: 'x', local: 'x' },
      },
      {
        id: 'file:main.ts:IMPORT:$root:1#0',
        nodeId: 'file:main.ts:IMPORT:$root:1',
        filePath: 'main.ts',
        kind: 'import',
        scope: '$root',
        position: { row: 1, column: 19 },
        nameParts: ['y'],
        importBinding: { module: 'y', relativeDepth: 0, local: 'y' },
      },
      // Line 4 is `  return x(1) + y.z();`: x at 9, y at 16, z at 18; line 6's `f` at 0.
      {
        id: 'file:main.ts:CALL:f:0',
        nodeId: 'file:main.ts:CALL:f:0',
        filePath: 'main.ts',
        kind: 'call',
        scope: 'file:main.ts:METHOD:f',
        position: { row: 3, column: 9 },
        nameParts: ['x'],
      },
      {
        id: 'file:main.ts:CALL:f:1',
        nodeId: 'file:main.ts:CALL:f:1',
        filePath: 'main.ts',
        kind: 'call',
        scope: 'file:main.ts:METHOD:f',
        position: { row: 3, column: 18 },
        nameParts: ['y', 'z'],
      },
      ...(['receiver', 'receiver-type'] as const).map((kind) => ({
        id: `file:main.ts:CALL:f:1#${kind === 'receiver' ? 'recv' : 'type'}`,
        nodeId: 'file:main.ts:CALL:f:1',
        filePath: 'main.ts',
        kind,
        scope: 'file:main.ts:METHOD:f',
        position: { row: 3, column: 16 },
        nameParts: ['y'],
        declined: 'receiver-unknown',
      })),
      {
        id: 'file:main.ts:CALL:$root:0',
        nodeId: 'file:main.ts:CALL:$root:0',
        filePath: 'main.ts',
        kind: 'call',
        scope: '$root',
        position: { row: 5, column: 0 },
        nameParts: ['f'],
      },
    ]);
  });

  it('an export statement before the declaration it names exports it all the same (I21)', async () => {
    const file = await extract('export { a, B };\nfunction a() {}\nclass B {}\n');
    expect(file.nodes.map((n) => [n.id, n.properties['exported']])).toEqual([
      [MOD, undefined],
      ['file:main.ts:METHOD:a', true],
      ['file:main.ts:TYPE_DECL:B', true],
    ]);
  });
});

// Sprint 86c (owner decision 208, controller decision 211(a)): a module-level variable's MEMBER is
// exported when its statement says `export`, or when the file exports its name by a statement that
// declares nothing (`export { b }`, `export { c as see }`, `export default d;`, `export = z;`); a
// re-export `from` another module names that module's binding, not this one's. A class field carries
// no `exported`.
describe('module-level variables carry exported (decision 211(a))', () => {
  it('export const, export { b, c as see } and export default d are exported; the rest are not', async () => {
    const file = await extract(
      [
        'export const a = 1;',
        'const b = 2;',
        'const c = 3;',
        'let d = 4;',
        'var e = 5;',
        'const f = 6;',
        'const g = 7;',
        'export { b, c as see };',
        'export default d;',
        "export { g } from './elsewhere';",
        'class H { field = 1; }',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('a', { name: 'a', exported: true }),
      member('b', { name: 'b', exported: true }),
      member('c', { name: 'c', exported: true }),
      member('d', { name: 'd', exported: true }),
      member('e', { name: 'e', exported: false }),
      member('f', { name: 'f', exported: false }),
      member('g', { name: 'g', exported: false }),
      {
        id: 'file:main.ts:TYPE_DECL:H',
        name: 'H',
        kind: 'class',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      member('H.field', { name: 'field' }),
      {
        id: 'file:main.ts:IMPORT:$root:0',
        source_text: './elsewhere',
        imported_names: ['g'],
        bound_names: ['g'],
        bound_imports: ['g'],
        is_type_only: false,
        is_reexport: true,
      },
    ]);
  });

  it('export = z exports the variable z', async () => {
    expect(nodes(await extract('const z = 1;\nexport = z;\n'))).toEqual([
      moduleNode(),
      member('z', { name: 'z', exported: true }),
    ]);
  });

  // Review round 2: `export var` (a variable_declaration, not a lexical one), and an exported const
  // whose declarator holds an ERROR (the recovery read in 'syntax errors (decision 95)').
  it('export var is exported; so is an exported const whose declarator holds an ERROR', async () => {
    const file = await extract('export var x = 1;\nvar y = 2;\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('x', { name: 'x', exported: true }),
      member('y', { name: 'y', exported: false }),
    ]);
    expect(ranges(file)[1]).toBe('file:main.ts:MEMBER:x 1:0-1:17 1:11-1:12');
    expect(nodes(await extract('export const broken = ;\nfunction after() {}\n'))).toEqual([
      moduleNode(),
      member('broken', { name: 'broken', exported: true }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
  });
});

// Sprint 86c (owner decision 209a, controller decision 211(b)): an interface, a type alias and an enum
// are TYPE_DECLs of kind `interface`, `type_alias` and `enum`, each with a SYMBOL of that kind and
// DEFINES, and `exported` as a class's. `structural` (R6: compared by shape, not by declaration) is
// true for an interface and a type alias, false for an enum. An interface's property signatures are
// MEMBERs and its method signatures METHODs (a getter, setter or `constructor` by its keyword or
// name: in an interface `constructor` names a method); an enum's members are MEMBERs. Call, construct
// and index signatures, string names, a type alias's type and heritage give no node (gaps). Never
// inside a namespace or an ambient block. One name declared twice is one SYMBOL, defined twice.
/** A METHOD of the interface `Shape`. */
const sig = (id: string, over: Record<string, PropertyValue>) =>
  fn(`Shape.${id}`, { kind: 'method', ...over });
/** A TYPE_DECL of main.ts by its id scope: `structural` false only for an enum (decision 211(b)). */
const typeNode = (
  id: string,
  name: string,
  kind: string,
  exported: boolean,
  [baseNames, basesComplete]: [string[], boolean] = [[], true],
) => ({
  id: `file:main.ts:TYPE_DECL:${id}`,
  name,
  kind,
  exported,
  structural: kind !== 'enum',
  // Sprint 89c (decisions 270 Q4, 272): every TYPE_DECL carries its base carrier.
  base_names: baseNames,
  bases_complete: basesComplete,
});

describe('interfaces, type aliases and enums (decision 211(b))', () => {
  it('an interface: its property and method signatures; the signatures with no name give nothing', async () => {
    const file = await extract(
      [
        'export interface Shape<T> extends Base {',
        '  readonly id: number;',
        '  label?: string;',
        '  area(scale: number): number;',
        '  get size(): number;',
        '  set size(v: number);',
        '  constructor(): Shape<T>;',
        '  (x: number): string;',
        '  new (x: number): Shape<T>;',
        '  [key: string]: unknown;',
        "  'quoted': boolean;",
        '}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:Shape',
        name: 'Shape',
        kind: 'interface',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: false,
      },
      member('Shape.id', { name: 'id', type_text: 'number' }),
      member('Shape.label', { name: 'label', type_text: 'string' }),
      sig('area', {
        name: 'area',
        signature: 'area(scale: number): number',
        params_count: 1,
        bodiless: true,
      }),
      param('Shape.area.scale', { name: 'scale', ordinal: 0, type_text: 'number' }),
      sig('size', {
        name: 'size',
        kind: 'getter',
        signature: 'size(): number',
        params_count: 0,
        bodiless: true,
      }),
      sig('size:1', {
        name: 'size',
        kind: 'setter',
        signature: 'size(v: number)',
        params_count: 1,
        bodiless: true,
      }),
      param('Shape.size.v', { name: 'v', ordinal: 0, type_text: 'number' }),
      sig('constructor', {
        name: 'constructor',
        signature: 'constructor(): Shape<T>',
        params_count: 0,
        bodiless: true,
      }),
    ]);
    expect(edges(file)).toEqual(
      [
        'DEFINES file:main.ts:MODULE:$root -> `main.ts`/',
        'DECLARES file:main.ts:MODULE:$root -> file:main.ts:TYPE_DECL:Shape',
        'DEFINES file:main.ts:TYPE_DECL:Shape -> `main.ts`/Shape#',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:MEMBER:Shape.id',
        'DEFINES file:main.ts:MEMBER:Shape.id -> `main.ts`/Shape#id.',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:MEMBER:Shape.label',
        'DEFINES file:main.ts:MEMBER:Shape.label -> `main.ts`/Shape#label.',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:METHOD:Shape.area',
        'DEFINES file:main.ts:METHOD:Shape.area -> `main.ts`/Shape#area().',
        'HAS_PARAM file:main.ts:METHOD:Shape.area -> file:main.ts:PARAM:Shape.area.scale',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:METHOD:Shape.size',
        'DEFINES file:main.ts:METHOD:Shape.size -> `main.ts`/Shape#size().',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:METHOD:Shape.size:1',
        'DEFINES file:main.ts:METHOD:Shape.size:1 -> `main.ts`/Shape#size().',
        'HAS_PARAM file:main.ts:METHOD:Shape.size:1 -> file:main.ts:PARAM:Shape.size.v',
        'DECLARES file:main.ts:TYPE_DECL:Shape -> file:main.ts:METHOD:Shape.constructor',
        'DEFINES file:main.ts:METHOD:Shape.constructor -> `main.ts`/Shape#constructor().',
      ].toSorted(),
    );
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/Shape#', 'interface'],
      ['`main.ts`/Shape#id.', 'variable'],
      ['`main.ts`/Shape#label.', 'variable'],
      ['`main.ts`/Shape#area().', 'method'],
      ['`main.ts`/Shape#size().', 'method'],
      ['`main.ts`/Shape#constructor().', 'method'],
    ]);
    // The export statement is the interface's range (decision 106), its name the name_range; a
    // property signature and a method signature end before their `;`.
    expect(ranges(file).slice(1, 3)).toEqual([
      'file:main.ts:TYPE_DECL:Shape 1:0-12:1 1:17-1:22',
      'file:main.ts:MEMBER:Shape.id 2:2-2:21 2:11-2:13',
    ]);
    expect(ranges(file)[4]).toBe('file:main.ts:METHOD:Shape.area 4:2-4:29 4:2-4:6');
  });

  it('an ERROR directly in an interface body is an UNKNOWN in the interface; the members around it stay', async () => {
    const file = await extract('interface I { a: number; @@ ; b: string }\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:I',
        name: 'I',
        kind: 'interface',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      member('I.a', { name: 'a', type_text: 'number' }),
      { id: 'file:main.ts:UNKNOWN:I:0', reason: 'syntax-error' },
      member('I.b', { name: 'b', type_text: 'string' }),
    ]);
    expect(ranges(file)[3]).toBe('file:main.ts:UNKNOWN:I:0 1:23-1:27');
  });

  it('a type alias: a TYPE_DECL with no members, whatever its type', async () => {
    const file = await extract(
      [
        'type Id = string;',
        'export type Pair<T> = { left: T; right: T };',
        'export type Fn = (x: number) => void;',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('Id', 'Id', 'type_alias', false),
      typeNode('Pair', 'Pair', 'type_alias', true),
      typeNode('Fn', 'Fn', 'type_alias', true),
    ]);
    expect(edges(file)).toEqual(
      [
        'DEFINES file:main.ts:MODULE:$root -> `main.ts`/',
        'DECLARES file:main.ts:MODULE:$root -> file:main.ts:TYPE_DECL:Id',
        'DECLARES file:main.ts:MODULE:$root -> file:main.ts:TYPE_DECL:Pair',
        'DECLARES file:main.ts:MODULE:$root -> file:main.ts:TYPE_DECL:Fn',
        'DEFINES file:main.ts:TYPE_DECL:Id -> `main.ts`/Id#',
        'DEFINES file:main.ts:TYPE_DECL:Pair -> `main.ts`/Pair#',
        'DEFINES file:main.ts:TYPE_DECL:Fn -> `main.ts`/Fn#',
      ].toSorted(),
    );
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/Id#', 'type_alias'],
      ['`main.ts`/Pair#', 'type_alias'],
      ['`main.ts`/Fn#', 'type_alias'],
    ]);
    expect(ranges(file).slice(1)).toEqual([
      'file:main.ts:TYPE_DECL:Id 1:0-1:17 1:5-1:7',
      'file:main.ts:TYPE_DECL:Pair 2:0-2:44 2:12-2:16',
      'file:main.ts:TYPE_DECL:Fn 3:0-3:37 3:12-3:14',
    ]);
  });

  it('an enum, const or not: structural false, its named members; a string name and declare give nothing', async () => {
    const file = await extract(
      [
        "export enum Color { Red, Green = 'g', 'Blue', Gray = Red }",
        'const enum Flag { A = 1 << 0, B }',
        'declare enum Ambient { X }',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('Color', 'Color', 'enum', true),
      member('Color.Red', { name: 'Red' }),
      member('Color.Green', { name: 'Green' }),
      member('Color.Gray', { name: 'Gray' }),
      typeNode('Flag', 'Flag', 'enum', false),
      member('Flag.A', { name: 'A' }),
      member('Flag.B', { name: 'B' }),
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/Color#', 'enum'],
      ['`main.ts`/Color#Red.', 'variable'],
      ['`main.ts`/Color#Green.', 'variable'],
      ['`main.ts`/Color#Gray.', 'variable'],
      ['`main.ts`/Flag#', 'enum'],
      ['`main.ts`/Flag#A.', 'variable'],
      ['`main.ts`/Flag#B.', 'variable'],
    ]);
    expect(ranges(file).slice(1, 5)).toEqual([
      'file:main.ts:TYPE_DECL:Color 1:0-1:58 1:12-1:17',
      'file:main.ts:MEMBER:Color.Red 1:20-1:23 1:20-1:23',
      'file:main.ts:MEMBER:Color.Green 1:25-1:36 1:25-1:30',
      'file:main.ts:MEMBER:Color.Gray 1:46-1:56 1:46-1:50',
    ]);
  });

  it('export { A, B as Bee }, export type { C }, export default D and export = Z export them', async () => {
    const file = await extract(
      [
        'interface A {}',
        'type B = number;',
        'enum C { X }',
        'interface D {}',
        'interface Hidden {}',
        'export { A, B as Bee };',
        'export type { C };',
        'export default D;',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('A', 'A', 'interface', true),
      typeNode('B', 'B', 'type_alias', true),
      typeNode('C', 'C', 'enum', true),
      member('C.X', { name: 'X' }),
      typeNode('D', 'D', 'interface', true),
      typeNode('Hidden', 'Hidden', 'interface', false),
    ]);
    expect(nodes(await extract('interface Z {}\nexport = Z;\n'))).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:Z',
        name: 'Z',
        kind: 'interface',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
    ]);
    const named = await extract('export default interface E { f(): void }\n');
    expect(nodes(named)).toEqual([
      moduleNode(),
      {
        id: 'file:main.ts:TYPE_DECL:E',
        name: 'E',
        kind: 'interface',
        exported: true,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      fn('E.f', {
        name: 'f',
        kind: 'method',
        signature: 'f(): void',
        params_count: 0,
        bodiless: true,
      }),
    ]);
    expect(ranges(named)[1]).toBe('file:main.ts:TYPE_DECL:E 1:0-1:40 1:25-1:26');
  });

  it("in a METHOD body they are the METHOD's, unexported, their bodies unread; never in an ambient block", async () => {
    const file = await extract(
      [
        'function f() {',
        '  interface L { a: number }',
        '  type M = 1;',
        '  enum N { X }',
        '}',
        'declare global { interface Window { x: number } }',
        "declare module 'm' { export type T = 1; }",
        'declare interface Amb { y: number }',
        'export declare enum AE { Y }',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 13 decision 625: name_unread, on the functions not exported that no code of the file names.
      fn('f', { name: 'f', signature: 'f()', params_count: 0, name_unread: true }),
      {
        id: 'file:main.ts:TYPE_DECL:f.L',
        name: 'L',
        kind: 'interface',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      {
        id: 'file:main.ts:TYPE_DECL:f.M',
        name: 'M',
        kind: 'type_alias',
        exported: false,
        structural: true,
        base_names: [],
        bases_complete: true,
      },
      {
        id: 'file:main.ts:TYPE_DECL:f.N',
        name: 'N',
        kind: 'enum',
        exported: false,
        structural: false,
        base_names: [],
        bases_complete: true,
      },
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/f().', 'function'],
      ['`main.ts`/f().L#', 'interface'],
      ['`main.ts`/f().M#', 'type_alias'],
      ['`main.ts`/f().N#', 'enum'],
    ]);
  });

  it('one name declared twice is one SYMBOL defined twice, its kind the first; a value and a type are two', async () => {
    const file = await extract(
      [
        'interface M { a: string }',
        'interface M { b: number }',
        'class K {}',
        'interface K { extra: number }',
        'enum E { A }',
        'enum E { B = 2 }',
        'const X = 1;',
        'type X = number;',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('M', 'M', 'interface', false),
      member('M.a', { name: 'a', type_text: 'string' }),
      typeNode('M:1', 'M', 'interface', false),
      member('M.b', { name: 'b', type_text: 'number' }),
      typeNode('K', 'K', 'class', false),
      typeNode('K:1', 'K', 'interface', false),
      member('K.extra', { name: 'extra', type_text: 'number' }),
      typeNode('E', 'E', 'enum', false),
      member('E.A', { name: 'A' }),
      typeNode('E:1', 'E', 'enum', false),
      member('E.B', { name: 'B' }),
      member('X', { name: 'X', exported: false }),
      typeNode('X', 'X', 'type_alias', false),
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/M#', 'interface'],
      ['`main.ts`/M#a.', 'variable'],
      ['`main.ts`/M#b.', 'variable'],
      ['`main.ts`/K#', 'class'],
      ['`main.ts`/K#extra.', 'variable'],
      ['`main.ts`/E#', 'enum'],
      ['`main.ts`/E#A.', 'variable'],
      ['`main.ts`/E#B.', 'variable'],
      ['`main.ts`/X.', 'variable'],
      ['`main.ts`/X#', 'type_alias'],
    ]);
    expect(edges(file).filter((e) => /-> `main\.ts`\/(M|K|E)#$/.test(e))).toEqual([
      'DEFINES file:main.ts:TYPE_DECL:E -> `main.ts`/E#',
      'DEFINES file:main.ts:TYPE_DECL:E:1 -> `main.ts`/E#',
      'DEFINES file:main.ts:TYPE_DECL:K -> `main.ts`/K#',
      'DEFINES file:main.ts:TYPE_DECL:K:1 -> `main.ts`/K#',
      'DEFINES file:main.ts:TYPE_DECL:M -> `main.ts`/M#',
      'DEFINES file:main.ts:TYPE_DECL:M:1 -> `main.ts`/M#',
    ]);
    // Reversed, an interface first: the merged SYMBOL keeps the interface's kind.
    const reversed = await extract('interface K {}\nclass K {}\n');
    expect(reversed.symbols.map((s) => [s.fqn, s.properties.kind])).toEqual([
      ['`main.ts`/', 'module'],
      ['`main.ts`/K#', 'interface'],
    ]);
  });

  // Review round 2: the first kind is kept per fqn, never per name. A type nested in a function has
  // its own fqn (`f().K#`), so it keeps its own kind beside a module-level type of its name, before
  // it or after it.
  it("the first kind is per fqn: a nested type of a module-level type's name keeps its own kind", async () => {
    const file = await extract(
      [
        'function f() { enum K { A } }',
        'interface K { a: string }',
        'function g() { type K = 1; }',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('f', { name: 'f', signature: 'f()', params_count: 0 }),
      typeNode('f.K', 'K', 'enum', false),
      typeNode('K', 'K', 'interface', false),
      member('K.a', { name: 'a', type_text: 'string' }),
      fn('g', { name: 'g', signature: 'g()', params_count: 0 }),
      typeNode('g.K', 'K', 'type_alias', false),
    ]);
    expect(
      file.symbols.filter((s) => s.fqn.endsWith('K#')).map((s) => [s.fqn, s.properties.kind]),
    ).toEqual([
      ['`main.ts`/f().K#', 'enum'],
      ['`main.ts`/K#', 'interface'],
      ['`main.ts`/g().K#', 'type_alias'],
    ]);
  });

  // Review round 2: a member named by anything but an identifier gives nothing (as a class's).
  it('an interface property or method named by a number, a string or a computed name gives nothing', async () => {
    const file = await extract(
      "interface N { [k]: number; 0: string; 'm'(): void; [s](): void; 1(): void; ok: boolean }\n",
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('N', 'N', 'interface', false),
      member('N.ok', { name: 'ok', type_text: 'boolean' }),
    ]);
  });

  // Sabotage (post-implementation, sprint 86c): a private name is a class's alone; TypeScript refuses
  // `#x` in an interface (TS18016), and the grammar still reads it as a signature.
  it('an interface property or method with a private name gives nothing', async () => {
    const file = await extract('interface I { #x: number; #m(): void; ok: string }\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('I', 'I', 'interface', false),
      member('I.ok', { name: 'ok', type_text: 'string' }),
    ]);
  });

  it('an enum member named by a string or a number gives nothing, with a value or without', async () => {
    const file = await extract("enum E { 'Blue' = 1, Ok = 2, 3 = 4, 'Bare' }\n");
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('E', 'E', 'enum', false),
      member('E.Ok', { name: 'Ok' }),
    ]);
  });

  // Review round 2: interface heritage is a gap (decision 211): no base ref site.
  it("an interface's extends gives no base ref site", async () => {
    const file = await extract('export interface Shape<T> extends Base, Other<T> {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('Shape', 'Shape', 'interface', true, [[], false]),
    ]);
    expect(file.refSites).toEqual([]);
  });

  // Review round 2 (decision 115, I19): an interface signature's annotation, as a class field's.
  // Sprint 86e (decision 218): m's return type holds the grammar's ERROR, so its signature leaves it out.
  it('U+0000 in an interface property type omits its type_text; a method signature drops it', async () => {
    const file = await extract(
      'interface I {\n  p: "\u0000";\n  q: "a\u0000b";\n  r: string;\n  m(): "\u0000";\n}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeNode('I', 'I', 'interface', false),
      member('I.p', { name: 'p' }),
      { id: 'file:main.ts:UNKNOWN:I:0', reason: 'syntax-error' },
      member('I.q', { name: 'q' }),
      { id: 'file:main.ts:UNKNOWN:I:1', reason: 'syntax-error' },
      member('I.r', { name: 'r', type_text: 'string' }),
      fn('I.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0 }),
      { id: 'file:main.ts:UNKNOWN:I:2', reason: 'syntax-error' },
    ]);
    expect(ranges(file).filter((r) => r.includes(':UNKNOWN:'))).toEqual([
      'file:main.ts:UNKNOWN:I:0 2:6-2:7',
      'file:main.ts:UNKNOWN:I:1 3:7-3:9',
      'file:main.ts:UNKNOWN:I:2 5:8-5:9',
    ]);
  });
});

// Sprint 86d (U6b.1d; owner decision 212, controller decision 215): a declaration read in a MODULE or
// TYPE_DECL reports each ERROR subtree and MISSING node in its statement as one UNKNOWN; a METHOD's or
// MEMBER's in its container's scope, a TYPE_DECL's header (all but its body) in its own scope, as
// decision 117's. A METHOD body is never searched; the declaration keeps every field it had. Ranges
// are the ERROR's or the zero-width MISSING node's, read from the pinned grammar's tree of each source.
/** Each node's id without `file:<path>:`; an UNKNOWN's with its range. */
const shape = (file: ExtractedFile): string[] =>
  file.nodes.map((n) => {
    const bare = n.id.slice(`file:${n.file}:`.length);
    return n.label === 'UNKNOWN' ? `${bare} ${formatRange(n.range)}` : bare;
  });
const shapeOf = async (source: string, path?: string) => shape(await extract(source, path));

describe('a damaged declaration leaves an UNKNOWN (controller decision 215)', () => {
  it('`const a = ;` then a function: MEMBER a as before, one UNKNOWN in $root, nothing for b', async () => {
    const file = await extract('const a = ;\nfunction b() {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      member('a', { name: 'a', exported: false }),
      { id: 'file:main.ts:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
    expect(shape(file)[2]).toBe('UNKNOWN:$root:0 1:10-1:11');
    expect(file.nodes[2]?.properties).toStrictEqual({ reason: 'syntax-error', status: 'ready' });
    expect(edges(file)).toEqual([
      'DECLARES file:main.ts:MODULE:$root -> file:main.ts:MEMBER:a',
      'DEFINES file:main.ts:MEMBER:a -> `main.ts`/a.',
      'DEFINES file:main.ts:MODULE:$root -> `main.ts`/',
    ]);
  });

  it('an exported declaration, `let x: = 1`, two damaged declarations in a row', async () => {
    const exported = await extract('export const a = ;\nfunction b() {}\n');
    expect(nodes(exported)[1]).toEqual(member('a', { name: 'a', exported: true }));
    expect(shape(exported)).toEqual(['MODULE:$root', 'MEMBER:a', 'UNKNOWN:$root:0 1:17-1:18']);
    // The annotation holds the ERROR (the `=`), so its text is a guess and not written (sprint 86e,
    // controller decision 218): MEMBER x has no type_text; its UNKNOWN is as before.
    const annotated = await extract('let x: = 1\n');
    expect(nodes(annotated)[1]).toStrictEqual(member('x', { name: 'x', exported: false }));
    expect(shape(annotated)).toEqual(['MODULE:$root', 'MEMBER:x', 'UNKNOWN:$root:0 1:7-1:8']);
    expect(await shapeOf('const a = ;\nconst b = ;\n')).toEqual([
      'MODULE:$root',
      'MEMBER:a',
      'UNKNOWN:$root:0 1:8-1:9',
      'MEMBER:b',
      'UNKNOWN:$root:1 2:8-2:9',
    ]);
  });

  it('a class field with a broken initializer: an UNKNOWN in the class, after the field', async () => {
    expect(await shapeOf('class C {\n  x = [1, @@];\n  m() {}\n}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'MEMBER:C.x',
      'UNKNOWN:C:0 2:10-2:12',
      'METHOD:C.m',
    ]);
  });

  it('a function whose parameter list holds an ERROR: its PARAMs as before, then the UNKNOWN', async () => {
    const file = await extract('function f(a, @@, b) {}\n');
    expect(nodes(file).slice(1, 4)).toEqual([
      fn('f', { name: 'f', signature: 'f(a, b)', params_count: 2 }),
      param('f.a', { name: 'a', ordinal: 0 }),
      param('f.b', { name: 'b', ordinal: 1 }),
    ]);
    expect(shape(file)).toEqual([
      'MODULE:$root',
      'METHOD:f',
      'PARAM:f.a',
      'PARAM:f.b',
      'UNKNOWN:$root:0 1:12-1:16',
    ]);
    // A `const` arrow function is a METHOD too; its parameter list is not its body.
    expect(await shapeOf('const f = (a, @@) => {};\n')).toEqual([
      'MODULE:$root',
      'METHOD:f',
      'PARAM:f.a',
      'UNKNOWN:$root:0 1:14-1:16',
    ]);
  });

  it('an intact file has no UNKNOWN, and its declarations report no syntax errors', async () => {
    const source = [
      'const ok = 1;',
      'export function g(a: number): Map<string, number> {}',
      'class K extends Base<T> {',
      '  x = [1, 2];',
      '  m(b = 2) {}',
      '}',
      'interface I { p: string; q(r: number): void }',
      'type T = { s: number };',
      'enum E { A = 1, B }',
      '',
    ].join('\n');
    const file = await extract(source);
    expect(file.nodes.filter((n) => n.label === 'UNKNOWN')).toEqual([]);
    expect(file.nodes).toHaveLength(16);
    const reported = await withRoot(source, (root) =>
      root.namedChildren.flatMap((child) => {
        const info = typeScriptAdapter.classify(child, 'MODULE');
        return info !== undefined && ('syntaxErrors' in info || 'headerErrors' in info)
          ? [child.type]
          : [];
      }),
    );
    expect(reported).toEqual([]);
  });

  it("decision 95's ERROR and a class header's direct ERROR stay one UNKNOWN; ordinals are shared", async () => {
    expect(await shapeOf('class C {\n  x = ;\n  m() {}\n}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'MEMBER:C.x',
      'UNKNOWN:C:0 2:4-2:5',
      'METHOD:C.m',
    ]);
    expect(await shapeOf('export class C extends G ) {}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'UNKNOWN:C:0 1:25-1:26',
    ]);
    expect(await shapeOf('const a = ;\nconst b = 1;\n)\n')).toEqual([
      'MODULE:$root',
      'MEMBER:a',
      'UNKNOWN:$root:0 1:8-1:9',
      'MEMBER:b',
      'UNKNOWN:$root:1 3:0-3:1',
    ]);
  });

  it('an ERROR inside an ERROR is one UNKNOWN; two separate ERRORs are two', async () => {
    expect(await shapeOf('const a = (@@ (@@));\n')).toEqual([
      'MODULE:$root',
      'MEMBER:a',
      'UNKNOWN:$root:0 1:8-1:19',
    ]);
    expect(await shapeOf('const a = [@@, [@@]];\n')).toEqual([
      'MODULE:$root',
      'MEMBER:a',
      'UNKNOWN:$root:0 1:11-1:13',
      'UNKNOWN:$root:1 1:16-1:18',
    ]);
  });

  it('an ERROR in a METHOD body, or in a declaration nested there, gives no UNKNOWN', async () => {
    // The same function's parameter list is not its body: one UNKNOWN, the body's ERROR none.
    expect(await shapeOf('function h(a, @@) { x = ; }\n')).toEqual([
      'MODULE:$root',
      'METHOD:h',
      'PARAM:h.a',
      'UNKNOWN:$root:0 1:14-1:16',
    ]);
    const bodies =
      'function f() { const x = ; }\nconst f2 = () => { x = ; };\nclass C {\n  m() { x = ; }\n}\n';
    expect(await shapeOf(bodies)).toEqual([
      'MODULE:$root',
      'METHOD:f',
      'METHOD:f2',
      'TYPE_DECL:C',
      'METHOD:C.m',
    ]);
    const nested = 'function outer() {\n  function inner(a, @@) {}\n  class K extends G<,> {}\n}\n';
    expect(await shapeOf(nested)).toEqual([
      'MODULE:$root',
      'METHOD:outer',
      'METHOD:outer.inner',
      'PARAM:outer.inner.a',
      'TYPE_DECL:outer.K',
    ]);
    // Review round 2: the adapter itself reports none for a declaration classified in a METHOD body.
    const reported = await withRoot(nested, (root) =>
      (root.namedChildren[0]?.childForFieldName('body')?.namedChildren ?? []).map((child) => {
        const info = typeScriptAdapter.classify(child, 'METHOD');
        if (info === undefined) return 'none';
        return `${info.declares} ${String('syntaxErrors' in info || 'headerErrors' in info)}`;
      }),
    );
    expect(reported).toEqual(['METHOD false', 'TYPE_DECL false']);
  });

  // Review round 2: a class's method, getter, constructor and abstract signature are METHODs of the
  // class; their damage outside a body is an UNKNOWN in the class.
  it("a class method's, getter's, constructor's or abstract signature's damage: UNKNOWNs in the class", async () => {
    expect(await shapeOf('class C {\n  m(a, @@) {}\n}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'METHOD:C.m',
      'PARAM:C.m.a',
      'UNKNOWN:C:0 2:7-2:9',
    ]);
    const kinds = 'class C {\n  get g(): Map<,> { return 1; }\n  constructor(a, @@) {}\n}\n';
    expect(await shapeOf(kinds)).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'METHOD:C.g',
      'UNKNOWN:C:0 2:15-2:15',
      'METHOD:C.constructor',
      'PARAM:C.constructor.a',
      'UNKNOWN:C:1 3:17-3:19',
    ]);
    expect(await shapeOf('abstract class C {\n  abstract m(a, @@): void;\n}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'METHOD:C.m',
      'PARAM:C.m.a',
      'UNKNOWN:C:0 2:16-2:18',
    ]);
  });

  it("a function in a MEMBER's value is no METHOD body: its ERROR is the MEMBER's UNKNOWN", async () => {
    expect(await shapeOf('let f = () => { x = ; };\n')).toEqual([
      'MODULE:$root',
      'MEMBER:f',
      'UNKNOWN:$root:0 1:18-1:19',
    ]);
  });

  // Sprint 88a (decision 224(a)): a's value `new Map()` is a CALL, after Pass A's nodes.
  it('a MISSING node is a zero-width UNKNOWN; a header (all of a type alias) is in its TYPE_DECL', async () => {
    expect(await shapeOf('const a: Map<, > = new Map();\n')).toEqual([
      'MODULE:$root',
      'MEMBER:a',
      'UNKNOWN:$root:0 1:13-1:13',
      'CALL:$root:0',
    ]);
    expect(await shapeOf('class F extends G<,> {\n  m() {}\n}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:F',
      'UNKNOWN:F:0 1:18-1:18',
      'METHOD:F.m',
    ]);
    expect(
      await shapeOf('export default class D extends G<,> {}\nexport function e(a, @@) {}\n'),
    ).toEqual([
      'MODULE:$root',
      'TYPE_DECL:D',
      'UNKNOWN:D:0 1:33-1:33',
      'METHOD:e',
      'PARAM:e.a',
      'UNKNOWN:$root:0 2:21-2:23',
    ]);
    expect(await shapeOf('type T = { a: ; };\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:T',
      'UNKNOWN:T:0 1:12-1:13',
    ]);
    // Review round 2: nested deeper in a type alias's value; an ERROR in the export_statement itself.
    expect(await shapeOf('type T = Map<,>;\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:T',
      'UNKNOWN:T:0 1:13-1:13',
    ]);
    expect(await shapeOf('export @@ class C {}\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:C',
      'UNKNOWN:C:0 1:7-1:9',
    ]);
  });

  it("an interface's and an enum's damaged members: UNKNOWNs in the TYPE_DECL", async () => {
    expect(await shapeOf('interface I { a: Map<,>; b(x, @@): void }\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:I',
      'MEMBER:I.a',
      'UNKNOWN:I:0 1:21-1:21',
      'METHOD:I.b',
      'PARAM:I.b.x',
      'UNKNOWN:I:1 1:30-1:32',
    ]);
    // Recovery reads `B` as A's value: B is absent, and the UNKNOWN marks where.
    expect(await shapeOf('enum E { A = , B }\n')).toEqual([
      'MODULE:$root',
      'TYPE_DECL:E',
      'MEMBER:E.A',
      'UNKNOWN:E:0 1:13-1:14',
    ]);
  });

  it('TSX: an attribute string the grammar cannot read, in a MEMBER value', async () => {
    const source = 'export const S = { render: () => <img src="x?w=8&dpr=2" /> };\n';
    expect(await shapeOf(source, 'main.tsx')).toEqual([
      'MODULE:$root',
      'MEMBER:S',
      'UNKNOWN:$root:0 1:48-1:54',
    ]);
  });
});

// Sprint 86e (U6b.1e; controller decision 218): a type annotation that holds an ERROR or a MISSING
// node, at any depth, is the grammar's guess, so its text is never written: no MEMBER or PARAM
// type_text, and a METHOD's signature leaves out that parameter's type or that return type (the
// signature is where a return type is written; the same guess must not stay there either). The node
// itself and its decision-215 UNKNOWN stay as before; a declaration nested in a METHOD body follows the
// same rule (and still has no UNKNOWN). Damage outside the annotation (its value, another parameter)
// leaves the annotation's text. Ranges are the pinned grammar's ERROR or zero-width MISSING node.
/** An UNKNOWN of main.ts by its id scope and ordinal (`$root:0`, `I:1`). */
const unk = (id: string) => ({ id: `file:main.ts:UNKNOWN:${id}`, reason: 'syntax-error' });
/** The first METHOD's signature in the file `source` gives (review round 2). */
const signatureOf = async (source: string) =>
  (await extract(source)).nodes.find((n) => n.label === 'METHOD')?.properties['signature'];

describe('a damaged type annotation is not written (controller decision 218)', () => {
  it('a MEMBER: no type_text when its annotation holds an ERROR or a MISSING node; its UNKNOWN as before', async () => {
    const file = await extract('let x: = 1\n');
    expect(nodes(file)).toStrictEqual([
      moduleNode(),
      member('x', { name: 'x', exported: false }),
      unk('$root:0'),
    ]);
    expect(shape(file)).toEqual(['MODULE:$root', 'MEMBER:x', 'UNKNOWN:$root:0 1:7-1:8']);
    // A MISSING type three levels down; an ERROR inside an object type, exported.
    const missing = await extract('const a: Map<, > = new Map();\n');
    expect(nodes(missing)[1]).toStrictEqual(member('a', { name: 'a', exported: false }));
    const nested = await extract('export let v: { a: @@ } = 1;\n');
    expect(nodes(nested)[1]).toStrictEqual(member('v', { name: 'v', exported: true }));
    expect(shape(nested)).toEqual(['MODULE:$root', 'MEMBER:v', 'UNKNOWN:$root:0 1:17-1:21']);
  });

  it('an intact annotation keeps its text, also beside damage outside it', async () => {
    const intact = await extract('let x: number = 1;\n');
    expect(nodes(intact)[1]).toStrictEqual(
      member('x', { name: 'x', exported: false, type_text: 'number' }),
    );
    const value = await extract('let x: number = ;\n');
    expect(nodes(value)[1]).toStrictEqual(
      member('x', { name: 'x', exported: false, type_text: 'number' }),
    );
    expect(shape(value)).toEqual(['MODULE:$root', 'MEMBER:x', 'UNKNOWN:$root:0 1:14-1:15']);
    const params = await extract('function f(a: number, @@) {}\n');
    expect(nodes(params).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(a: number)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0, type_text: 'number' }),
    ]);
  });

  it("a PARAM's damaged type and a damaged return type: no type_text, and the signature leaves each out", async () => {
    const file = await extract('function f(a: Map<,>, b: string): number {}\n');
    expect(nodes(file)).toStrictEqual([
      moduleNode(),
      fn('f', { name: 'f', signature: 'f(a, b: string): number', params_count: 2 }),
      param('f.a', { name: 'a', ordinal: 0 }),
      param('f.b', { name: 'b', ordinal: 1, type_text: 'string' }),
      unk('$root:0'),
    ]);
    expect(shape(file)[4]).toBe('UNKNOWN:$root:0 1:18-1:18');
    const returned = await extract('function g(a: string): Map<,> {}\n');
    expect(nodes(returned).slice(1, 3)).toStrictEqual([
      fn('g', { name: 'g', signature: 'g(a: string)', params_count: 1 }),
      param('g.a', { name: 'a', ordinal: 0, type_text: 'string' }),
    ]);
    expect(shape(returned)[3]).toBe('UNKNOWN:$root:0 1:27-1:27');
    // An ERROR in a return type and in a type predicate (the grammar reads the body `{}` as a type).
    const error = await extract('function h(): @@ {}\n');
    expect(nodes(error)[1]).toStrictEqual(
      fn('h', { name: 'h', signature: 'h()', params_count: 0 }),
    );
    const predicate = await extract('function p(x): x is @@ {}\n');
    expect(nodes(predicate)[1]).toStrictEqual(
      fn('p', { name: 'p', signature: 'p(x)', params_count: 1 }),
    );
  });

  it("each parameter form: `this`, a rest, a destructured and an optional one, an arrow function's", async () => {
    const special = await extract('function f(this: Map<,>, ...r: Map<,>) {}\n');
    expect(nodes(special).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(this, ...r)', params_count: 1 }),
      param('f.r', { name: 'r', ordinal: 0 }),
    ]);
    const patterns = await extract('function f({ a }: Map<,>, b?: Map<,>) {}\n');
    expect(nodes(patterns).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f({ a }, b?)', params_count: 2 }),
      param('f.b', { name: 'b', ordinal: 1 }),
    ]);
    const arrow = await extract('const f = (a: Map<,>): Map<,> => 1;\n');
    expect(nodes(arrow).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', kind: 'lambda_named', signature: 'f(a)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0 }),
    ]);
  });

  it("an interface property's and a method signature's damaged types; an intact one kept", async () => {
    const source =
      'interface I {\n  a: Map<,>;\n  b: { c: @@ };\n  d: string;\n  m(): Map<,>;\n  n(e: Map<,>): void;\n}\n';
    const file = await extract(source);
    expect(nodes(file)).toStrictEqual([
      moduleNode(),
      typeNode('I', 'I', 'interface', false),
      member('I.a', { name: 'a' }),
      unk('I:0'),
      member('I.b', { name: 'b' }),
      unk('I:1'),
      member('I.d', { name: 'd', type_text: 'string' }),
      fn('I.m', {
        name: 'm',
        kind: 'method',
        signature: 'm()',
        params_count: 0,
      }),
      unk('I:2'),
      fn('I.n', {
        name: 'n',
        kind: 'method',
        signature: 'n(e): void',
        params_count: 1,
      }),
      param('I.n.e', { name: 'e', ordinal: 0 }),
      unk('I:3'),
    ]);
    expect(shape(file).filter((s) => s.startsWith('UNKNOWN'))).toEqual([
      'UNKNOWN:I:0 2:9-2:9',
      'UNKNOWN:I:1 3:8-3:12',
      'UNKNOWN:I:2 5:11-5:11',
      'UNKNOWN:I:3 6:11-6:11',
    ]);
  });

  it("a class field's damaged type (an intact one beside a damaged value kept); a class method's", async () => {
    const fields = await extract('class C {\n  x: Map<,> = 1;\n  y: string = [1, @@];\n}\n');
    expect(nodes(fields).slice(2)).toStrictEqual([
      member('C.x', { name: 'x' }),
      unk('C:0'),
      member('C.y', { name: 'y', type_text: 'string' }),
      unk('C:1'),
    ]);
    const methods = await extract(
      'abstract class A {\n  abstract m(a: Map<,>): Map<,>;\n  get g(): Map<,> { return 1; }\n}\n',
    );
    expect(nodes(methods).slice(2)).toStrictEqual([
      fn('A.m', {
        name: 'm',
        kind: 'method',
        signature: 'm(a)',
        params_count: 1,
      }),
      param('A.m.a', { name: 'a', ordinal: 0 }),
      unk('A:0'),
      unk('A:1'),
      fn('A.g', { name: 'g', kind: 'getter', signature: 'g()', params_count: 0 }),
      unk('A:2'),
    ]);
  });

  it('a declaration nested in a METHOD body: the same rule, and still no UNKNOWN (decision 215)', async () => {
    const file = await extract('function outer() {\n  function inner(a: Map<,>): Map<,> {}\n}\n');
    expect(nodes(file)).toStrictEqual([
      moduleNode(),
      fn('outer', { name: 'outer', signature: 'outer()', params_count: 0 }),
      fn('outer.inner', { name: 'inner', signature: 'inner(a)', params_count: 1 }),
      param('outer.inner.a', { name: 'a', ordinal: 0 }),
    ]);
  });

  // Review round 2: every return-type annotation form, a type predicate and `asserts` (the grammar's
  // asserts_annotation), intact or damaged. Sprint 88a2 (decision 222(4)): a type parameter's
  // constraint holding a MISSING node is cut from the signature; the annotations beside it stay.
  it('round 2: type predicate and asserts return types, intact or damaged; a damaged constraint is cut', async () => {
    expect(await signatureOf('function p(x: number): x is string {}\n')).toBe(
      'p(x: number): x is string',
    );
    expect(await signatureOf('function q(x): asserts x is @@ {}\n')).toBe('q(x)');
    expect(await signatureOf('function r(x): asserts x is string {}\n')).toBe(
      'r(x): asserts x is string',
    );
    expect(await signatureOf('function s(x): asserts x {}\n')).toBe('s(x): asserts x');
    const constrained = await extract('function f<T extends Map<,>>(x: number): number {}\n');
    expect(nodes(constrained).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f<T>(x: number): number', params_count: 1 }),
      param('f.x', { name: 'x', ordinal: 0, type_text: 'number' }),
    ]);
    expect(shape(constrained)[3]).toBe('UNKNOWN:$root:0 1:25-1:25');
  });

  // Review round 2: with a `;`, the grammar puts the ERROR `|` in the declarator beside `: string`
  // (decision 95's guard: no value); without one, inside a union annotation. Sprint 88a2 (decision
  // 222(3)): beside it, the grammar ended the annotation early (a union cut short), so `string` is a
  // guess too and is not written either.
  it('round 2: an ERROR in the declarator right after an annotation, or inside a union, leaves no type_text', async () => {
    const beside = await extract('let x: string | = 1;\n');
    expect(nodes(beside)[1]).toStrictEqual(member('x', { name: 'x', exported: false }));
    expect(shape(beside)).toEqual(['MODULE:$root', 'MEMBER:x', 'UNKNOWN:$root:0 1:14-1:15']);
    const inside = await extract('let x: string | = 1\n');
    expect(nodes(inside)[1]).toStrictEqual(member('x', { name: 'x', exported: false }));
    expect(shape(inside)).toEqual(['MODULE:$root', 'MEMBER:x', 'UNKNOWN:$root:0 1:16-1:17']);
  });
});

// Sprint 88a2 (U6b.2a part 2; controller decision 222 (3), (4)): an annotation the grammar ended early,
// its ERROR right beside it (only whitespace between) in the statement part it is read from, is a guess
// like 218's: no type_text, and the signature leaves it out. A lone `=` there is a damaged default or
// initializer, which leaves the annotation (218's damage outside it); `=>` is no `=`. A type
// parameter's constraint or default that holds an ERROR or a MISSING node, or ends early, is cut from
// the signature, from the end of the part before it; an ERROR among the parameters stays as written.
// Trees per the pinned grammar (`function f(a: Map<@@>)` reads `a: Map`, then the ERROR `<@@>`).
// Review round two (corrected before implementation): the ERROR is the next named sibling of the
// annotation or of a node between it and the statement part, so a declarator with no value puts it one
// level up, in the statement; a `,` between keeps the annotation. A class or interface body member with
// no value puts it in the body, which the adapter is not given: the gap row (typescript.test.ts).
describe('an annotation ended early, a damaged type parameter (controller decision 222)', () => {
  it('a parameter: an ERROR right after its annotation drops it; a lone `=` keeps it; `=>` does not', async () => {
    const plain = await extract('function f(a: Map<@@>) {}\n');
    expect(nodes(plain).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(a)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0 }),
    ]);
    const optional = await extract('function f(a?: Map<@@>, b = 1) {}\n');
    expect(nodes(optional).slice(1, 4)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(a?, b = 1)', params_count: 2 }),
      param('f.a', { name: 'a', ordinal: 0 }),
      param('f.b', { name: 'b', ordinal: 1, default: '1' }),
    ]);
    const arrowType = await extract('function f(cb: A => B) {}\n');
    expect(nodes(arrowType).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(cb)', params_count: 1 }),
      param('f.cb', { name: 'cb', ordinal: 0 }),
    ]);
    const damagedDefault = await extract('function f(a: number = ) {}\n');
    expect(nodes(damagedDefault).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(a: number)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0, type_text: 'number' }),
    ]);
    const arrow = await extract('const f = (a: Map<@@>) => a;\n');
    expect(nodes(arrow).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', kind: 'lambda_named', signature: 'f(a)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0 }),
    ]);
  });

  it('a variable or a class field: an ERROR right after the annotation in its declarator or field', async () => {
    for (const source of ['let x: Map<@@> = 1;\n', 'let x: A[ = 1;\n', 'let x: number @@ = 1;\n']) {
      expect(nodes(await extract(source))[1]).toStrictEqual(
        member('x', { name: 'x', exported: false }),
      );
    }
    const field = await extract('class C {\n  y: A | = 1;\n}\n');
    expect(nodes(field).find((n) => n.id === 'file:main.ts:MEMBER:C.y')).toStrictEqual(
      member('C.y', { name: 'y' }),
    );
  });

  it('a return type: an ERROR right after it in its method leaves it out of the signature', async () => {
    const method = await extract('class C {\n  m(): A @@ {}\n  n(): A {}\n}\n');
    expect(
      method.nodes.filter((n) => n.label === 'METHOD').map((n) => n.properties['signature']),
    ).toEqual(['m()', 'n(): A']);
  });

  it('the ERROR one level up in the statement: a declarator with no value; a `,` between keeps it', async () => {
    for (const source of ['let x: Map<@@>;\n', 'let x: A |;\n']) {
      expect(nodes(await extract(source))[1]).toStrictEqual(
        member('x', { name: 'x', exported: false }),
      );
    }
    expect(nodes(await extract('export let x: Map<@@>;\n'))[1]).toStrictEqual(
      member('x', { name: 'x', exported: true }),
    );
    const comma = await extract('function f(a: A, @@) {}\n');
    expect(nodes(comma).slice(1, 3)).toStrictEqual([
      fn('f', { name: 'f', signature: 'f(a: A)', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0, type_text: 'A' }),
    ]);
  });

  it("a type parameter's damaged or cut-short constraint or default is cut; an ERROR among them stays", async () => {
    expect(await signatureOf('function g<T extends A = Map<,>, U = X>() {}\n')).toBe(
      'g<T extends A, U = X>()',
    );
    expect(await signatureOf('function f<T extends Map<,>, U = X>() {}\n')).toBe('f<T, U = X>()');
    expect(await signatureOf('function k<T extends Map<,> = Map<,>>() {}\n')).toBe('k<T>()');
    expect(await signatureOf('function e<T extends A @@>() {}\n')).toBe('e<T @@>()');
    expect(await signatureOf('function d<T = A @@, U>() {}\n')).toBe('d<T @@, U>()');
    expect(await signatureOf('function c<T, @@>() {}\n')).toBe('c<T, @@>()');
    expect(await signatureOf('function b<T extends A = B, U>() {}\n')).toBe(
      'b<T extends A = B, U>()',
    );
    const method = await extract('class C {\n  m<T extends Map<,>>() {}\n}\n');
    expect(method.nodes.find((n) => n.label === 'METHOD')?.properties['signature']).toBe('m<T>()');
  });
});

const methodBodiless = (
  file: ExtractedFile,
): ReadonlyArray<readonly [string, PropertyValue | undefined]> =>
  file.nodes
    .filter((n) => n.label === 'METHOD')
    .map((n) => [
      n.id,
      Object.hasOwn(n.properties, 'bodiless') ? n.properties['bodiless'] : 'absent',
    ]);

const BODILESS_T_TS = [
  'interface I { m(): void; }',
  'abstract class A { abstract n(): void; k(): void {} }',
  'function o(x: string): void;',
  'function o(x: unknown): void {}',
  'export function outer(): number { const inc = (x: number) => x + 1; return inc(1); }',
  'export const add = (a: number) => a + 1;',
  '',
].join('\n');

const BODILESS_U_TS = [
  'export class C {',
  '  constructor(x: string);',
  '  constructor(x: unknown) {}',
  '  m(x: string): void;',
  '  m(x: unknown): void {}',
  '}',
  'export default function dv(): void;',
  '',
].join('\n');

describe('METHOD.bodiless (BMO-224, decisions 372, 376)', () => {
  // catches: "no METHOD_RETURN" or "no CFG" used as no-body; a nested arrow marked bodiless; missing abstract members or the overload signature
  it('the TypeScript extractor marks exactly the signatures bodiless', async () => {
    const file = await extract(BODILESS_T_TS, 't.ts');
    expect(methodBodiless(file)).toStrictEqual([
      ['file:t.ts:METHOD:I.m', true],
      ['file:t.ts:METHOD:A.n', true],
      ['file:t.ts:METHOD:A.k', 'absent'],
      ['file:t.ts:METHOD:o', true],
      ['file:t.ts:METHOD:o:1', 'absent'],
      ['file:t.ts:METHOD:outer', 'absent'],
      ['file:t.ts:METHOD:outer.inc', 'absent'],
      ['file:t.ts:METHOD:add', 'absent'],
    ]);
  });

  // catches: bodiless keyed on the container being an interface; a default-export signature missed (probe, A4)
  it('class overload and default-export signatures are bodiless', async () => {
    const file = await extract(BODILESS_U_TS, 'u.ts');
    expect(methodBodiless(file)).toStrictEqual([
      ['file:u.ts:METHOD:C.constructor', true],
      ['file:u.ts:METHOD:C.constructor:1', 'absent'],
      ['file:u.ts:METHOD:C.m', true],
      ['file:u.ts:METHOD:C.m:1', 'absent'],
      ['file:u.ts:METHOD:dv', true],
    ]);
  });

  // catches: bodiless set on a Python stub ("..." is a body) or a JavaScript function
  it('Python and JavaScript never write bodiless', async () => {
    const py = await extract(
      'def f(): ...\nclass P(Protocol):\n    def g(self) -> int: ...\n',
      'p.py',
    );
    const js = await extract('function h() {}\n', 'j.js');
    expect(methodBodiless(py)).toStrictEqual([
      ['file:p.py:METHOD:f', 'absent'],
      ['file:p.py:METHOD:P.g', 'absent'],
    ]);
    expect(methodBodiless(js)).toStrictEqual([['file:j.js:METHOD:h', 'absent']]);
  });

  // catches: an ambient declaration giving a METHOD (decision 376)
  it('a top-level declare function gives no METHOD', async () => {
    const file = await extract(
      'declare function dd(x: number): void;\nexport declare function de(): string;\n',
      'd.ts',
    );
    expect(file.nodes.filter((n) => n.label === 'METHOD')).toStrictEqual([]);
  });
});

// BMO-224, after the implementation (sabotage of 997cf12: two survivors in typescript.ts). Decision 393 has
// two guards: a nested declaration is classified with container METHOD, where classify reports no syntax
// errors, so only the signature's own check keeps a nested damaged one no-tier; an ERROR in the
// export_statement around a signature is outside the function_signature node, so only the statement's
// syntaxErrors (classify) see it. A nested overload signature is bodiless like a top-level one (decision 372).
describe('METHOD.bodiless: nested and export-wrapped signatures (BMO-224, after the implementation)', () => {
  // catches: the signature's own syntax-error check dropped (nested h bodiless); classify's strip dropped
  // (the export-wrapped h bodiless); nested signatures left out
  it('a nested overload signature is bodiless; a nested damaged one and an export-wrapped damaged one are not', async () => {
    expect(
      methodBodiless(
        await extract('function outer() {\n  function h(): void;\n  function h() {}\n}\n'),
      ),
    ).toStrictEqual([
      ['file:main.ts:METHOD:outer', 'absent'],
      ['file:main.ts:METHOD:outer.h', true],
      ['file:main.ts:METHOD:outer.h:1', 'absent'],
    ]);
    expect(
      methodBodiless(await extract('function outer() {\n  function h(): @@ {}\n}\n')),
    ).toStrictEqual([
      ['file:main.ts:METHOD:outer', 'absent'],
      ['file:main.ts:METHOD:outer.h', 'absent'],
    ]);
    expect(methodBodiless(await extract('export @@ function h(): void;\n'))).toStrictEqual([
      ['file:main.ts:METHOD:h', 'absent'],
    ]);
  });
});
