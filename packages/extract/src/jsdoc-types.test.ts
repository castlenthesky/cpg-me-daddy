// Issue 125: the text of a JSDoc comment, read on its own (jsdoc-tags.ts and jsdoc-types.ts), and what a comment may
// change of a file. Which class a type links to, and whose a comment is, engine-jsdoc-types.test.ts asks end to end.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, requiredName } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import * as fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { JsdocComment } from './jsdoc-tags';
import { readType } from './jsdoc-types';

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

async function extract(source: string): Promise<ExtractedFile> {
  const path = 'src/a.js';
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const out = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update('same').digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

/** `text` read as a type: a name as it is, any other node by its kind and its children. */
function read(text: string): string {
  const show = (node: SyntaxNode): string => {
    if (/identifier$|^predefined_type$/.test(node.type)) return node.text;
    const parts = node.namedChildren.map(show).join(', ');
    return parts === '' ? node.type : `${node.type}(${parts})`;
  };
  return show(readType({ text, start: 0 }, { from: 0, to: text.length }, (name) => name));
}
const NONE = 'opaque_type';

describe('the text of a type', () => {
  it.each([
    ['Tool', 'Tool'],
    ['(Tool)', 'Tool'],
    ['!Tool', 'Tool'],
    ['?Tool', 'union_type(Tool, null)'],
    ['Tool?', 'union_type(Tool, null)'],
    ['Tool=', 'union_type(Tool, undefined)'],
    ['Tool | null', 'union_type(Tool, null)'],
    ['| Tool | Other', 'union_type(Tool, Other)'],
    ['Tool[]', 'array_type(Tool)'],
    ['string', 'string'],
  ])('%s is %s', (text, shape) => {
    expect(read(text)).toBe(shape);
  });

  it.each([
    '',
    ' ',
    '*',
    '?',
    'Tool Other',
    'Tool |',
    'Tool[',
    'Tool<',
    'Tool<Other',
    '(Tool',
    'Tool)',
    '{ a: Tool',
    '() =>',
    'Tool & Other',
    'keyof Tool',
    'typeof Tool',
    'Tool extends Other ? A : B',
    "import('./tool'",
    '"Tool"',
    "'Tool",
    '`Tool`',
    '12',
    '@Tool',
  ])('%j is no type a reader knows', (text) => {
    expect(read(text)).toBe(NONE);
  });

  it('a part that is unknown is not passed over', () => {
    expect(read('Tool | (A & B)')).toBe(`union_type(Tool, ${NONE})`);
    expect(read('Tool | *')).toBe(`union_type(Tool, ${NONE})`);
  });

  it('nothing a person could write, however deep, stops the reader', () => {
    const many = 20_000;
    for (const [open, close] of [
      ['(', ')'],
      ['{ a: ', ' }'],
      ['Array<', '>'],
      ['?', ''],
      ['!', ''],
      ['() => ', ''],
      ['keyof ', ''],
    ] as const) {
      expect(read(`${open.repeat(many)}Tool${close.repeat(many)}`)).toBe(NONE);
    }
    expect(read(`${'['.repeat(many)}Tool${']'.repeat(many)}`)).toBe('tuple_type');
    expect(read(`Tool${'[]'.repeat(3)}`)).toBe('array_type(array_type(array_type(Tool)))');
  });
});

const textOf = (doc: JsdocComment, span?: { from: number; to: number }): string | undefined =>
  span === undefined ? undefined : doc.text.slice(span.from, span.to);
const docOf = (...lines: readonly string[]): JsdocComment =>
  new JsdocComment(`/**\n${lines.map((line) => ` * ${line}\n`).join('')} */`, 0, false);

describe('the tags of a comment', () => {
  it('@param: a path, an optional name, and the type after the name', () => {
    const doc = docOf(
      '@param {Tool} a the tool',
      '@param {{ b: "}" }} b',
      '@param {Tool} [c=make()] with a default',
      '@param {Tool} o.d',
      '@param {Tool} list[].e',
      '@param f {Tool}',
      '@param g no type',
      '@param {Tool} $h-i',
      '@param {Tool',
    );
    expect(
      doc.params.map(({ path, type, isOptional }) => [
        path.join('.'),
        textOf(doc, type),
        isOptional,
      ]),
    ).toEqual([
      ['a', 'Tool', false],
      ['b', '{ b: "}" }', false],
      ['c', 'Tool', true],
      ['o.d', 'Tool', false],
      ['list.e', 'Tool', false],
      ['f', 'Tool', false],
      ['g', undefined, false],
      ['$h', 'Tool', false],
    ]);
  });

  it('a type may go on over lines, and an address or code is no tag', () => {
    const doc = docOf('a@param {No} x, `@type {No}` and', '@type {Tool |', 'Other} the rest');
    expect(textOf(doc, doc.type)?.replaceAll(/\s+/g, ' ')).toBe('Tool | Other');
    expect(doc.params).toEqual([]);
  });

  it('@typedef has the properties up to the next one', () => {
    const doc = docOf(
      '@typedef {object} A',
      '@property {Tool} a',
      '@prop {Tool} [b]',
      '@typedef {Tool} B',
      '@callback C',
      '@param {Tool} c',
    );
    expect(
      doc.typedefs.map((one) => [
        one.name,
        textOf(doc, one.type),
        one.properties.map(({ path, isOptional }) => `${path.join('.')}${isOptional ? '?' : ''}`),
        one.isCallback,
      ]),
    ).toEqual([
      ['A', 'object', ['a', 'b?'], false],
      ['B', 'Tool', [], false],
      ['C', undefined, [], true],
    ]);
  });

  it('@import binds as an import statement does', () => {
    const doc = docOf(
      "@import Main, { A, B as C, 'd-e' as D } from './m'",
      '@import * as NS from "./n"',
      '@import { E,',
      "  F } from './o'",
      "@import { G } './p'",
    );
    expect(doc.imports).toEqual([
      { local: 'Main', module: './m', imported: 'default' },
      { local: 'A', module: './m', imported: 'A' },
      { local: 'C', module: './m', imported: 'B' },
      { local: 'D', module: './m', imported: 'd-e' },
      { local: 'NS', module: './n' },
      { local: 'E', module: './o', imported: 'E' },
      { local: 'F', module: './o', imported: 'F' },
    ]);
  });
});

/** What the comments of `code` say: of each call's receiver, by the call's names; of the members; of the returns. */
async function saidIn(code: string): Promise<Record<'calls' | 'members' | 'returns', unknown>> {
  const file = await extract(`const Tool = require('./tool');\n${code}`);
  return {
    calls: file.refSites.flatMap(({ kind, nameParts, jsdocReceiver }) =>
      kind === 'call' ? [[nameParts.join('.'), jsdocReceiver]] : [],
    ),
    members: (file.typeMembers ?? [])
      .filter(({ typeFqn }) => typeFqn.endsWith(':'))
      .map(({ typeFqn, name, type, typeBuiltin, nullable }) => [
        `${typeFqn.replace('`src/a.js`/', '')} ${name}`,
        type ?? typeBuiltin,
        ...(nullable === true ? ['nullable'] : []),
      ]),
    returns: file.returnTypes?.map(({ fqn, returnType, returnBuiltin }) => [
      fqn.replace('`src/a.js`/', ''),
      returnType ?? returnBuiltin,
    ]),
  };
}
/** The type of the elements of each property of the `@typedef` Lists. */
const elements = async (code: string): Promise<unknown> =>
  (await extract(code)).typeMembers
    ?.filter(({ typeFqn }) => typeFqn.endsWith('Lists:'))
    .map(({ name, elementType }) => [name, elementType]);
/** What `x` is called that `import('./o').x` gives. */
const fromO = (imported: string): string => requiredName({ module: './o', imported });

// RefSite.jsdocReceiver, TypeMember under `C#:` and a `typedefOwner`, and ExtractedFile.returnTypes, as contract.ts has them.
describe('what the extractor hands on of a comment', () => {
  it.each<readonly [string, string, unknown]>([
    ['a class', '/** @param {Tool} t */ function f(t) { t.run(); }', { receiverType: 'Tool' }],
    [
      'a class of another file',
      "/** @param {import('./o').Other} t */ function f(t) { t.run(); }",
      { receiverType: fromO('Other') },
    ],
    [
      'a built-in',
      '/** @param {string} t */ function f(t) { t.run(); }',
      { receiverBuiltin: 'String' },
    ],
    ['an object type', '/** @param {{ a: 1 }} t */ function f(t) { t.run(); }', undefined],
    [
      'a class or null, as `Tool | null` in TypeScript',
      '/** @param {?Tool} t */ function f(t) { t.run(); }',
      { receiverType: 'Tool' },
    ],
    [
      'a class or null, asked',
      '/** @param {?Tool} t */ function f(t) { t?.run(); }',
      { receiverType: 'Tool' },
    ],
    ['no comment', 'function f(t) { t.run(); }', undefined],
    ['a plain comment', '/* @param {Tool} t */ function f(t) { t.run(); }', undefined],
    ['the name of another', '/** @param {Tool} u */ function f(t) { t.run(); }', undefined],
  ])('a parameter: %s', async (_what, code, want) => {
    const { calls } = await saidIn(code);
    expect(calls).toEqual([['t.run', want]]);
  });

  it('a parameter whose properties have tags of their own', async () => {
    const { calls } = await saidIn(`/**
 * @param {object} o
 * @param {Tool} o.tool
 * @param {Tool} [o.maybe]
 * @param {object} o.deep
 * @param {Tool} o.deep.tool
 * @param {object[]} o.list
 * @param {Tool} o.list[].tool
 */
function f(o) { o.tool.run(); o.maybe.run(); o.maybe?.run(); o.deep.tool.run(); o.list.tool.run(); }`);
    const tool = { receiverType: 'Tool' };
    expect(calls).toEqual([
      ['o.tool.run', tool],
      ['o.maybe.run', undefined],
      ['o.maybe.run', tool],
      ['o.deep.tool.run', tool],
      ['o.list.tool.run', undefined],
    ]);
  });

  it('a method whose `this` has a tag is not called on its class', async () => {
    const { calls } = await saidIn(`class K {
  /** @param {Tool} t */ constructor(t) { /** @type {Tool} */ this.tool = t; }
  /** @this {Tool} */ m() { this.tool.run(); }
  n() { this.tool.run(); }
}`);
    expect(calls).toEqual([
      // So no reader takes the type the class K gives the field.
      ['this.tool.run', { narrowed: true }],
      ['this.tool.run', { receiverType: 'Tool' }],
    ]);
  });

  it('a field of a class, declared or only written', async () => {
    const { members } = await saidIn(`class K {
  /** @type {Tool} */ one;
  constructor(a) { /** @type {Tool} */ this.two = a; /** @type {string} */ this.three = a; this.four = a; }
}`);
    expect(members).toEqual([
      ['K#: one', 'Tool'],
      ['K#: two', 'Tool'],
      ['K#: three', 'String'],
    ]);
  });

  it('a @typedef: an object, by its type or its properties, and another name of a type', async () => {
    const { members } = await saidIn(`/** @typedef {Tool} Same */
/** @typedef {{ tool: Tool, deep: { tool: Tool }, any: any }} Box */
/**
 * @typedef {object} Opts
 * @property {Tool} tool
 * @property {import('./o').Other} [other]
 * @property {any} no
 */`);
    expect(members).toEqual([
      ['Same: =', 'Tool'],
      ['Box: tool', 'Tool'],
      ['Box: deep', requiredName({ module: '', imported: 'Box/deep' })],
      ['Box/deep: tool', 'Tool'],
      ['Opts: tool', 'Tool'],
      ['Opts: other', fromO('Other'), 'nullable'],
    ]);
  });

  it('the elements of a list, unless the file has an Array of its own', async () => {
    const list = '/** @typedef {{ all: Array<Tool>, more: Tool[] }} Lists */';
    expect(await elements(list)).toEqual([
      ['all', 'Tool'],
      ['more', 'Tool'],
    ]);
    expect(await elements(`class Array {}\n${list}`)).toEqual([
      ['all', undefined],
      ['more', 'Tool'],
    ]);
  });

  it('what a function returns, when that is the type of a value', async () => {
    const { returns } = await saidIn(`/** @returns {Tool} */ function one() {}
/** @return {string} */ const two = () => any;
/** @returns {x is Tool} */ function three(x) {}
/** @returns {asserts x is Tool} */ function four(x) {}
/** @returns {any} */ function five() {}
class K { /** @returns {import('./o').Other} */ six() {} }
function seven() {}`);
    expect(returns).toEqual([
      ['one().', 'Tool'],
      ['two().', 'String'],
      ['K#six().', fromO('Other')],
    ]);
  });
});

/** Code with a place for a comment before each thing a comment can type. */
const fileWith = (comments: readonly string[], mark: string): string => {
  let i = 0;
  const source = `const Tool = require('./tool');
#
class Box {
  # field = 1;
  # constructor(# a, b) { # this.a = a; # this.b; this.c = # (b); }
  # go({ c }) { # const x = this.a, # y = # (c); x.run(); y.run(); this.a.run(); }
}
# function f(a, ...rest) { # return (# b) => { a.run(); b.run(); rest[0].run(); }; }
# const o = { # m(a) { a.run(); }, # n: (a) => a.run() };
# module.exports = { Box, f, o };
#`;
  return source.replaceAll('#', () => {
    const text = (comments[i++ % comments.length] ?? '').replaceAll('*/', '* ');
    return `/*${mark}${text} */`;
  });
};
/** The file less what a comment may change. */
const plain = ({
  refSites,
  typeMembers = [],
  returnTypes: _returned,
  ...rest
}: ExtractedFile): unknown => ({
  ...rest,
  refSites: refSites.map(({ jsdocReceiver: _, ...site }) => site),
  typeMembers: typeMembers.filter(({ typeFqn }) => !typeFqn.endsWith(':')),
});

describe('what a comment changes of a file', () => {
  const words =
    `@param @type @typedef @property @import @template @returns @callback { } { } ( ) < > [ ] | & ? !
= => : , . * " ' \` Tool Box a b object string import("./tool") this`.split(/\s+/);
  const word = fc.constantFrom(...words, 'from "./tool"', '\n', '\n * ', ' ');
  const comment = fc.array(word, { maxLength: 24 }).map((said) => said.join(' '));

  it(
    'only the receivers of calls and the types of members, whatever it says',
    { timeout: 20_000 },
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(comment, { minLength: 1, maxLength: 20 }), async (comments) => {
          // `/*+` has the length of `/**` and is no JSDoc comment.
          const said = await extract(fileWith(comments, '*'));
          const unsaid = await extract(fileWith(comments, '+'));
          expect(plain(said)).toEqual(plain(unsaid));
          expect(unsaid.refSites.some((site) => site.jsdocReceiver !== undefined)).toBe(false);
        }),
        { numRuns: 300 },
      );
    },
  );

  it('the generator above does reach types that are read', async () => {
    const said = await extract(
      fileWith(['@type {Tool} @param {Tool} a @typedef {{ a: Tool }} T'], '*'),
    );
    expect(said.refSites.filter((site) => site.jsdocReceiver !== undefined).length).toBeGreaterThan(
      3,
    );
    expect((said.typeMembers ?? []).map(({ typeFqn }) => typeFqn)).toEqual(
      expect.arrayContaining(['`src/a.js`/Box#:', '`src/a.js`/T:']),
    );
  });
});
