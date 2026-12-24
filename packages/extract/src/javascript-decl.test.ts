// The JavaScript declaration table on real trees (BMO-170 part 1, sprint J1; controller decision 338
// and its S1 answer C1), through the Extractor, so each case is the graph a file gives. Expected values
// were written by hand from:
// - the J1 checkpoint (reports/J1-checkpoint.md): a JavaScript file is read by the TypeScript
//   adapter's declaration rules where the grammars agree (decisions 201, 211a, 193, 106, 114, 215:
//   typescript-decl.test.ts holds their forms), with the javascript grammar's own shapes read too:
//   formal_parameters' children are the patterns themselves (an identifier, `b = 1` an
//   assignment_pattern, `...r` a rest_pattern, an object or array pattern), a class field is a
//   field_definition named by its `property` (a property_identifier or a private one), a class's
//   heritage holds the extended expression directly, and a class's name is an identifier;
// - ECMA-262: a JavaScript file has no type syntax, so no PARAM or MEMBER carries `type_text` and no
//   signature a return type; the signature is `name(params)`, each parameter as written;
// - C-PARSE I5: .js, .mjs, .cjs and .jsx are the javascript grammar; the SYMBOL language is
//   `javascript`; a MODULE's name is its path less that one extension.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, PropertyValue } from './contract';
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

/** Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function extract(source: string, path = 'main.js'): Promise<ExtractedFile> {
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
      // Loop 13 decision 589: the statement tier off, as typescript-decl.test.ts: each case here pins a
      // file's declaration elements exactly; the tier is javascript-tier.test.ts's.
      tiers: { cfg: false },
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const DECLARATION_LABELS = new Set(['MODULE', 'TYPE_DECL', 'METHOD', 'PARAM', 'MEMBER', 'UNKNOWN']);

/** Each node as its id and properties; `file`, `revision_id`, `status`, `range`, `name_range` aside. */
function nodes(file: ExtractedFile, only = DECLARATION_LABELS): Record<string, PropertyValue>[] {
  return file.nodes
    .filter((n) => only.has(n.label))
    .map((n) => {
      const props = Object.fromEntries(
        Object.entries(n.properties).filter(
          // body_hash (BMO-226 U-a) left out: its own suite is body-hash.test.ts
          ([k]) =>
            !['file', 'revision_id', 'status', 'range', 'name_range', 'body_hash'].includes(k),
        ),
      );
      return { id: n.id, ...props };
    });
}

/** Each node's id with its `range` and, when it has one, its `name_range`. */
const ranges = (file: ExtractedFile): string[] =>
  file.nodes.map(
    (n) =>
      `${n.id} ${formatRange(n.range)}${n.nameRange === undefined ? '' : ` ${formatRange(n.nameRange)}`}`,
  );

/** Each edge as `TYPE from -> to`, sorted. */
const edges = (file: ExtractedFile): string[] =>
  file.edges.map((e) => `${e.type} ${e.from.key} -> ${e.to.key}`).toSorted();

const MOD = 'file:main.js:MODULE:$root';
const moduleNode = (name = 'main', id = MOD) => ({ id, name });
const fn = (id: string, over: Record<string, PropertyValue>) => ({
  id: `file:main.js:METHOD:${id}`,
  kind: 'function',
  exported: false,
  async: false,
  ...over,
});
const param = (id: string, over: Record<string, PropertyValue>) => ({
  id: `file:main.js:PARAM:${id}`,
  ...over,
});
const member = (id: string, over: Record<string, PropertyValue> = {}) => ({
  id: `file:main.js:MEMBER:${id}`,
  ...over,
});
/** A METHOD bound to one const declarator (decision 201(a)): named by the const. */
const lambda = (id: string, over: Record<string, PropertyValue>) =>
  fn(id, { name: id, kind: 'lambda_named', ...over });
/** A METHOD of the class `Shape`. */
const cls = (id: string, over: Record<string, PropertyValue>) =>
  fn(`Shape.${id}`, { kind: 'method', ...over });
const typeDecl = (name: string, over: Record<string, PropertyValue> = {}) => ({
  id: `file:main.js:TYPE_DECL:${name}`,
  name,
  kind: 'class',
  exported: false,
  structural: true,
  base_names: [],
  bases_complete: true,
  ...over,
});

describe('functions and their parameters', () => {
  it('an exported function: bare, default and rest parameters, the signature as written, no type', async () => {
    const file = await extract(
      'export function greet(name, times = 1, ...rest) {\n  return name;\n}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('greet', {
        name: 'greet',
        signature: 'greet(name, times = 1, ...rest)',
        params_count: 3,
        exported: true,
        name_unread: true,
      }),
      param('greet.name', { name: 'name', ordinal: 0 }),
      param('greet.times', { name: 'times', ordinal: 1, default: '1' }),
      param('greet.rest', { name: 'rest', ordinal: 2 }),
    ]);
    // Decision 106: the export_statement's range; each parameter node whole (`...rest` included).
    expect(ranges(file)).toEqual([
      `${MOD} 1:0-4:0`,
      'file:main.js:METHOD:greet 1:0-3:1 1:16-1:21',
      'file:main.js:PARAM:greet.name 1:22-1:26',
      'file:main.js:PARAM:greet.times 1:28-1:37',
      'file:main.js:PARAM:greet.rest 1:39-1:46',
    ]);
    expect(edges(file)).toEqual([
      'DECLARES file:main.js:MODULE:$root -> file:main.js:METHOD:greet',
      'DEFINES file:main.js:METHOD:greet -> `main.js`/greet().',
      'DEFINES file:main.js:MODULE:$root -> `main.js`/',
      'HAS_PARAM file:main.js:METHOD:greet -> file:main.js:PARAM:greet.name',
      'HAS_PARAM file:main.js:METHOD:greet -> file:main.js:PARAM:greet.rest',
      'HAS_PARAM file:main.js:METHOD:greet -> file:main.js:PARAM:greet.times',
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind, s.language])).toEqual([
      ['`main.js`/', 'module', 'javascript'],
      ['`main.js`/greet().', 'function', 'javascript'],
    ]);
  });

  // BMO-247: each destructuring pattern is one parameter, so it counts in params_count.
  it('a destructured parameter, with or without a default, and a destructured rest keep their positions, count one each and give no PARAM', async () => {
    const file = await extract('function f({ a }, [b], c = {}, { d } = {}, ...[e]) {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('f', {
        name: 'f',
        signature: 'f({ a }, [b], c = {}, { d } = {}, ...[e])',
        params_count: 5,
      }),
      param('f.c', { name: 'c', ordinal: 2, default: '{}' }),
    ]);
  });

  it('async and generator functions, and `export default function`', async () => {
    const file = await extract(
      'async function a(x) {}\nfunction* b() {}\nexport async function* c(y = 2) {}\nexport default function d() {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 13 decision 625, loop 14 decision 665: name_unread, on each, since no code of the file names one.
      fn('a', { name: 'a', signature: 'a(x)', params_count: 1, async: true, name_unread: true }),
      param('a.x', { name: 'x', ordinal: 0 }),
      fn('b', { name: 'b', signature: 'b()', params_count: 0, name_unread: true }),
      fn('c', {
        name: 'c',
        signature: 'c(y = 2)',
        params_count: 1,
        async: true,
        exported: true,
        name_unread: true,
      }),
      param('c.y', { name: 'y', ordinal: 0, default: '2' }),
      fn('d', { name: 'd', signature: 'd()', params_count: 0, exported: true, name_unread: true }),
    ]);
  });

  it('a function bound to one const declarator is a lambda_named METHOD; let, var and other values are MEMBERs', async () => {
    const file = await extract(
      [
        'export const add = (a, b) => a + b;',
        'const shout = async (s) => s;',
        'const lone = x => x;',
        'const named = function inner(n) { return n; };',
        'const gen = function* () {};',
        'let mutable = () => 1;',
        'var old = function () {};',
        'const notFn = 1;',
        'export let counter = 0;',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 13 decision 625, loop 14 decision 665: name_unread, on each, since no code of the file names one.
      lambda('add', { signature: 'add(a, b)', params_count: 2, exported: true, name_unread: true }),
      param('add.a', { name: 'a', ordinal: 0 }),
      param('add.b', { name: 'b', ordinal: 1 }),
      lambda('shout', {
        signature: 'shout(s)',
        params_count: 1,
        async: true,
        name_unread: true,
      }),
      param('shout.s', { name: 's', ordinal: 0 }),
      lambda('lone', { signature: 'lone(x)', params_count: 1, name_unread: true }),
      param('lone.x', { name: 'x', ordinal: 0 }),
      lambda('named', { signature: 'named(n)', params_count: 1, name_unread: true }),
      param('named.n', { name: 'n', ordinal: 0 }),
      lambda('gen', { signature: 'gen()', params_count: 0, name_unread: true }),
      member('mutable', { name: 'mutable', exported: false }),
      member('old', { name: 'old', exported: false }),
      member('notFn', { name: 'notFn', exported: false }),
      member('counter', { name: 'counter', exported: true }),
    ]);
  });

  // r2 (review A 7): decision 115 (C-EXTRACT I19) as typescript-decl.test.ts pins it: the probe gives
  // the javascript assignment_pattern the same ERROR 1:17-1:19 inside its string.
  it('a default holding U+0000 is omitted; the signature drops U+0000 (decision 115) (r2)', async () => {
    const file = await extract('function f(a = "x\u0000y") {}\n');
    expect(nodes(file)).toEqual([
      moduleNode(),
      fn('f', { name: 'f', signature: 'f(a = "xy")', params_count: 1 }),
      param('f.a', { name: 'a', ordinal: 0 }),
      { id: 'file:main.js:UNKNOWN:$root:0', reason: 'syntax-error' },
    ]);
    expect(ranges(file).slice(-1)).toEqual(['file:main.js:UNKNOWN:$root:0 1:17-1:19']);
  });
});

describe('classes: field_definition, the heritage expression, an identifier name', () => {
  const SOURCE = [
    'export class Shape extends Base {',
    '  static unit = 1;',
    "  #secret = 'x';",
    '  label;',
    "  ['computed'] = 2;",
    "  'quoted' = 3;",
    '  7 = 4;',
    '  constructor(size = 2) {',
    '    super();',
    '  }',
    '  get area() {',
    '    return 0;',
    '  }',
    '  set area(value) {}',
    '  static async load(id, ...rest) {}',
    '  *gen() {}',
    '  #hidden() {}',
    '}',
    '',
  ].join('\n');

  it('a TYPE_DECL with its fields (public, private, static), constructor, accessors and methods', async () => {
    const file = await extract(SOURCE);
    expect(nodes(file, new Set([...DECLARATION_LABELS, 'CALL']))).toEqual([
      moduleNode(),
      typeDecl('Shape', { exported: true, base_names: ['Base'] }),
      member('Shape.unit', { name: 'unit' }),
      member('Shape.#secret', { name: '#secret' }),
      member('Shape.label', { name: 'label' }),
      // A computed, string or number field name gives nothing (a gap row).
      cls('constructor', {
        name: 'constructor',
        kind: 'constructor',
        signature: 'constructor(size = 2)',
        params_count: 1,
      }),
      param('Shape.constructor.size', { name: 'size', ordinal: 0, default: '2' }),
      cls('area', { name: 'area', kind: 'getter', signature: 'area()', params_count: 0 }),
      cls('area:1', { name: 'area', kind: 'setter', signature: 'area(value)', params_count: 1 }),
      param('Shape.area.value', { name: 'value', ordinal: 0 }),
      cls('load', { name: 'load', signature: 'load(id, ...rest)', params_count: 2, async: true }),
      param('Shape.load.id', { name: 'id', ordinal: 0 }),
      param('Shape.load.rest', { name: 'rest', ordinal: 1 }),
      cls('gen', { name: 'gen', signature: 'gen()', params_count: 0 }),
      // Loop 13 decision 625: no code of the file names it.
      cls('#hidden', {
        name: '#hidden',
        signature: '#hidden()',
        params_count: 0,
        name_unread: true,
      }),
      {
        id: 'file:main.js:CALL:Shape.constructor:0',
        callee_name: 'super',
        args_count: 0,
        kind: 'call',
      },
    ]);
  });

  it('a field ranges over the field_definition (its `;` aside) and is named by its property token', async () => {
    const file = await extract(SOURCE);
    expect(ranges(file).filter((r) => r.includes(':MEMBER:') || r.includes(':TYPE_DECL:'))).toEqual(
      [
        'file:main.js:TYPE_DECL:Shape 1:0-18:1 1:13-1:18',
        'file:main.js:MEMBER:Shape.unit 2:2-2:17 2:9-2:13',
        'file:main.js:MEMBER:Shape.#secret 3:2-3:15 3:2-3:9',
        'file:main.js:MEMBER:Shape.label 4:2-4:7 4:2-4:7',
      ],
    );
    expect(file.symbols.map((s) => s.fqn)).toEqual([
      '`main.js`/',
      '`main.js`/Shape#',
      '`main.js`/Shape#unit.',
      '`main.js`/Shape#`#secret`.',
      '`main.js`/Shape#label.',
      '`main.js`/Shape#constructor().',
      '`main.js`/Shape#area().',
      '`main.js`/Shape#load().',
      '`main.js`/Shape#gen().',
      '`main.js`/Shape#`#hidden`().',
    ]);
  });

  it('heritage: a name chain is a base; a call or a parenthesis is none, and leaves the bases incomplete', async () => {
    const file = await extract(
      'class X extends mixin(B) {}\nclass Y extends ns.Base {}\nclass Z extends (B) {}\nclass W {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeDecl('X', { bases_complete: false }),
      typeDecl('Y', { base_names: ['ns.Base'] }),
      typeDecl('Z', { bases_complete: false }),
      typeDecl('W'),
    ]);
  });

  it('a decorated method, getter and field: the kind and `async` read past the decorator', async () => {
    const file = await extract(
      'class A {\n  @log static async m() {}\n  @memo get v() { return 1; }\n  @inject svc;\n}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeDecl('A'),
      fn('A.m', { name: 'm', kind: 'method', signature: 'm()', params_count: 0, async: true }),
      fn('A.v', { name: 'v', kind: 'getter', signature: 'v()', params_count: 0 }),
      member('A.svc', { name: 'svc' }),
    ]);
  });
});

describe('exports and the MODULE', () => {
  it('`export { a, b as bee, C }`, `export default function`, `export class`: exported, and the exports table', async () => {
    const file = await extract(
      [
        'function a() {}',
        'const b = 1;',
        'class C {}',
        'export { a, b as bee, C };',
        'export default function d(x) {}',
        'export class E {}',
        '',
      ].join('\n'),
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      // Loop 14 decision 665: an export list names a and does not read it.
      fn('a', { name: 'a', signature: 'a()', params_count: 0, exported: true, name_unread: true }),
      member('b', { name: 'b', exported: true }),
      typeDecl('C', { exported: true }),
      fn('d', { name: 'd', signature: 'd(x)', params_count: 1, exported: true, name_unread: true }),
      param('d.x', { name: 'x', ordinal: 0 }),
      typeDecl('E', { exported: true }),
    ]);
    // Decision 205's table, read by the TypeScript rule; a JavaScript class's name is an identifier.
    expect(file.exports).toEqual({
      entries: [
        { name: 'a', local: 'a' },
        { name: 'bee', local: 'b' },
        { name: 'C', local: 'C' },
        { name: 'default', local: 'd' },
        { name: 'E', local: 'E' },
      ],
      complete: true,
    });
  });

  it.each([
    ['src/lib.mjs', 'src/lib'],
    ['old.cjs', 'old'],
    ['ui/view.jsx', 'ui/view'],
  ])('%s: the javascript grammar, its MODULE %s, its SYMBOLs javascript', async (path, name) => {
    const file = await extract('export const v = 1;\n', path);
    expect(file.grammarId).toBe('javascript');
    expect(nodes(file)).toEqual([
      moduleNode(name, `file:${path}:MODULE:$root`),
      { id: `file:${path}:MEMBER:v`, name: 'v', exported: true },
    ]);
    expect(file.symbols.map((s) => [s.fqn, s.properties.kind, s.language])).toEqual([
      [`\`${path}\`/`, 'module', 'javascript'],
      [`\`${path}\`/v.`, 'variable', 'javascript'],
    ]);
  });

  it('a .jsx component: a function and a const arrow returning JSX are METHODs; JSX declares nothing', async () => {
    const file = await extract(
      'export function Card({ title }) {\n  return <div>{title}</div>;\n}\nexport const Row = (props) => <Card title={props.t} />;\n',
      'view.jsx',
    );
    expect(nodes(file)).toEqual([
      moduleNode('view', 'file:view.jsx:MODULE:$root'),
      {
        id: 'file:view.jsx:METHOD:Card',
        name: 'Card',
        kind: 'function',
        signature: 'Card({ title })',
        params_count: 1,
        exported: true,
        async: false,
      },
      {
        id: 'file:view.jsx:METHOD:Row',
        name: 'Row',
        kind: 'lambda_named',
        signature: 'Row(props)',
        params_count: 1,
        exported: true,
        async: false,
        // Loop 14 decision 665: `<Card />` reads Card, and nothing reads Row.
        name_unread: true,
      },
      { id: 'file:view.jsx:PARAM:Row.props', name: 'props', ordinal: 0 },
    ]);
  });

  it('a `using` declaration gives no MEMBER (a gap row); the statements around it keep theirs', async () => {
    const file = await extract('using r = open();\nexport const ok = 1;\n');
    expect(nodes(file)).toEqual([moduleNode(), member('ok', { name: 'ok', exported: true })]);
  });
});

describe('a syntax error (decision 215; L5f)', () => {
  it('a stray `)` is one UNKNOWN under the program; the declarations around it stand; syntaxError', async () => {
    const file = await extract(
      'export class Store {\n  items = [];\n  add(item) {}\n}\n)\nexport function after(count = 0) {}\n',
    );
    expect(nodes(file)).toEqual([
      moduleNode(),
      typeDecl('Store', { exported: true }),
      member('Store.items', { name: 'items' }),
      fn('Store.add', { name: 'add', kind: 'method', signature: 'add(item)', params_count: 1 }),
      param('Store.add.item', { name: 'item', ordinal: 0 }),
      { id: 'file:main.js:UNKNOWN:$root:0', reason: 'syntax-error' },
      fn('after', {
        name: 'after',
        signature: 'after(count = 0)',
        params_count: 1,
        exported: true,
      }),
      param('after.count', { name: 'count', ordinal: 0, default: '0' }),
    ]);
    expect(ranges(file).find((r) => r.includes(':UNKNOWN:'))).toBe(
      'file:main.js:UNKNOWN:$root:0 5:0-5:1',
    );
    expect(file.syntaxError).toBe('5:0 error');
  });
});
