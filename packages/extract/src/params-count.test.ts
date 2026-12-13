// BMO-247: a destructuring pattern (an object or array pattern, bare, with a default or a type,
// nested, or behind `...`) is one parameter, so it counts in METHOD.params_count. It keeps its
// position and gives no PARAM (decision 114's rule, unchanged), and the signature keeps it as written.
// A rest parameter counts one; a TypeScript `this` parameter stays in the signature and counts none; a
// constructor parameter property is one PARAM, as before. Expected values were written by hand from
// that rule and the signature rule (`name(params): return`, each parameter as `pattern?: type =
// default`, a parameter property's modifiers dropped: typescript-decl.test.ts), over the fixture
// test/fixtures/params-count/ws in TypeScript (.ts) and JavaScript (.js): functions, const arrows, a
// function expression, an interface method signature, methods, a static method and constructors.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const FIXTURE = join(__dirname, '../test/fixtures/params-count/ws');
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

/** Parses the fixture file `name` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function extractFixture(name: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(name)) throw new Error(`${name} is not a workspace path`);
  const source = await readFile(join(FIXTURE, name), 'utf8');
  const parsed = await service.parse({ key: name, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path: name,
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

/** The part of a node id after its `<label>:`, e.g. `Widget.render` for a METHOD. */
function bare(id: string, label: string): string {
  return id.slice(id.indexOf(`:${label}:`) + label.length + 2);
}

/**
 * One row per METHOD of the file, keyed by its bare id: `params_count | signature | PARAMs`, the
 * PARAMs its HAS_PARAM edges reach as `name@ordinal` in edge order, `-` for none.
 */
function methodRows(file: ExtractedFile): Record<string, string> {
  const params = new Map<string, string[]>();
  for (const edge of file.edges) {
    if (edge.type !== 'HAS_PARAM' || edge.from.by !== 'id' || edge.to.by !== 'id') continue;
    const param = file.nodes.find((n) => n.id === edge.to.key);
    const entry = `${String(param?.properties.name)}@${String(param?.properties.ordinal)}`;
    params.set(edge.from.key, [...(params.get(edge.from.key) ?? []), entry]);
  }
  const rows: Record<string, string> = {};
  for (const node of file.nodes) {
    if (node.label !== 'METHOD') continue;
    const { params_count: count, signature } = node.properties;
    const list = params.get(node.id)?.join(' ') ?? '-';
    rows[bare(node.id, 'METHOD')] = `${String(count)} | ${String(signature)} | ${list}`;
  }
  return rows;
}

/** A hand-written table, one `method | params_count | signature | PARAMs` row per line. */
function table(text: string): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const [method = '', ...rest] = line.split('|').map((cell) => cell.trim());
    rows[method] = rest.join(' | ');
  }
  return rows;
}

const TS_ROWS = `
objectAndPlain     | 2 | objectAndPlain({ a, b }: Opts, c: number)                        | c@1
arrayWithDefault   | 2 | arrayWithDefault([x, y]: number[] = [0, 0], z = 1)               | z@1
nested             | 3 | nested({ a: { b } }: Deep, [[c]]: number[][], ...rest: string[]) | rest@2
restPattern        | 2 | restPattern(first: string, ...[second, third]: string[])         | first@0
withThis           | 1 | withThis(this: Window, { a } = { a: 1 })                         | -
arrow              | 2 | arrow({ a }: Opts, [b] = [2])                                    | -
single             | 1 | single({ a }: Opts)                                              | -
Port.send          | 2 | send({ to, body }: Message, retries?: number): void              | retries@1
Widget.constructor | 2 | constructor(store: Store, { size }: Options = {})                | store@0
Widget.render      | 2 | render({ title }: Props, [first, ...others]: Row[])              | -
Widget.of          | 1 | of(...[options]: Options[])                                      | -
`;

const JS_ROWS = `
objectAndPlain     | 2 | objectAndPlain({ a, b }, c)             | c@1
arrayWithDefault   | 2 | arrayWithDefault([x, y] = [0, 0], z = 1) | z@1
nested             | 3 | nested({ a: { b } }, [[c]], ...rest)     | rest@2
restPattern        | 2 | restPattern(first, ...[second, third])   | first@0
arrow              | 2 | arrow({ a }, [b] = [2])                  | -
expression         | 1 | expression({ a } = {})                   | -
Widget.constructor | 2 | constructor(store, { size } = {})        | store@0
Widget.render      | 2 | render({ title }, [first, ...others])    | -
Widget.of          | 1 | of(...[options])                         | -
`;

describe('a destructuring pattern is one parameter in params_count (BMO-247)', () => {
  it('TypeScript: object and array patterns, defaults, types, nesting and rest; `this` counts none', async () => {
    const file = await extractFixture('params.ts');
    expect(methodRows(file)).toEqual(table(TS_ROWS));
    // No PARAM beyond the named parameters the table lists (6).
    expect(file.nodes.filter((n) => n.label === 'PARAM')).toHaveLength(6);
  });

  it('JavaScript (.js): the same forms in the javascript grammar', async () => {
    const file = await extractFixture('params.js');
    expect(methodRows(file)).toEqual(table(JS_ROWS));
    // No PARAM beyond the named parameters the table lists (5).
    expect(file.nodes.filter((n) => n.label === 'PARAM')).toHaveLength(5);
  });
});

// BMO-247 follow-up (decision 439): both grammars read a parameter named `undefined` as an
// `undefined` node, not an identifier. It is an identifier parameter all the same: a PARAM named
// `undefined` at its ordinal, with its type and default, its signature part as written, and one in
// params_count, bare, typed, optional, with a default or behind `...`, in functions, a const arrow,
// a function expression, an interface method signature, methods, a static method and a constructor
// parameter property. Other keyword-like names (`async`, `of`, `get`, `set`) are identifiers
// already and stay PARAMs. Fixture: test/fixtures/params-count/ws/undefined.{ts,js}.
const TS_UNDEFINED_ROWS = `
bare            | 2 | bare(undefined, x)                           | undefined@0 x@1
typed           | 2 | typed(undefined: number, x?: string)         | undefined@0 x@1
optional        | 2 | optional(x: number, undefined?: number)      | x@0 undefined@1
withDefault     | 2 | withDefault(undefined = 1, x = 2)            | undefined@0 x@1
rest            | 2 | rest(x: number, ...undefined: number[])      | x@0 undefined@1
keywords        | 4 | keywords(async, of, get, set)                | async@0 of@1 get@2 set@3
arrow           | 2 | arrow(undefined, y: number)                  | undefined@0 y@1
expression      | 2 | expression(window, undefined)                | window@0 undefined@1
Port.send       | 2 | send(undefined: number, to: string): void    | undefined@0 to@1
Box.constructor | 2 | constructor(undefined: number, size: number) | undefined@0 size@1
Box.pick        | 2 | pick(undefined: string, key: string)         | undefined@0 key@1
Box.of          | 1 | of(undefined)                                | undefined@0
`;

/** The TypeScript fixture's `undefined` PARAMs: `PARAM | type_text | default`, `-` for none. */
const TS_UNDEFINED_PARAMS = `
bare.undefined            | - | -
typed.undefined           | number | -
optional.undefined        | number | -
withDefault.undefined     | - | 1
rest.undefined            | number[] | -
arrow.undefined           | - | -
expression.undefined      | - | -
Port.send.undefined       | number | -
Box.constructor.undefined | number | -
Box.pick.undefined        | string | -
Box.of.undefined          | - | -
`;

const JS_UNDEFINED_ROWS = `
bare            | 2 | bare(undefined, x)                | undefined@0 x@1
withDefault     | 2 | withDefault(undefined = 1, x = 2) | undefined@0 x@1
rest            | 2 | rest(x, ...undefined)             | x@0 undefined@1
keywords        | 4 | keywords(async, of, get, set)     | async@0 of@1 get@2 set@3
arrow           | 2 | arrow(undefined, y)               | undefined@0 y@1
expression      | 2 | expression(window, undefined)     | window@0 undefined@1
Box.constructor | 2 | constructor(undefined, size)      | undefined@0 size@1
Box.pick        | 2 | pick(undefined, key)              | undefined@0 key@1
Box.of          | 1 | of(undefined)                     | undefined@0
`;

/** Each PARAM named `undefined`, keyed by its bare id: `type_text | default`, `-` for none. */
function undefinedParams(file: ExtractedFile): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const node of file.nodes) {
    if (node.label !== 'PARAM' || node.properties.name !== 'undefined') continue;
    const { type_text: type = '-', default: fallback = '-' } = node.properties;
    rows[bare(node.id, 'PARAM')] = `${String(type)} | ${String(fallback)}`;
  }
  return rows;
}

describe('a parameter named `undefined` is an identifier parameter (BMO-247 follow-up)', () => {
  it('TypeScript: a PARAM at its ordinal, its signature part and one in params_count', async () => {
    const file = await extractFixture('undefined.ts');
    expect(file.syntaxError).toBeUndefined();
    expect(methodRows(file)).toEqual(table(TS_UNDEFINED_ROWS));
    expect(undefinedParams(file)).toEqual(table(TS_UNDEFINED_PARAMS));
    // Every parameter is a PARAM: the table's 25.
    expect(file.nodes.filter((n) => n.label === 'PARAM')).toHaveLength(25);
  });

  it('JavaScript (.js): bare, with a default and behind `...`', async () => {
    const file = await extractFixture('undefined.js');
    expect(file.syntaxError).toBeUndefined();
    expect(methodRows(file)).toEqual(table(JS_UNDEFINED_ROWS));
    expect(undefinedParams(file)).toEqual({
      'bare.undefined': '- | -',
      'withDefault.undefined': '- | 1',
      'rest.undefined': '- | -',
      'arrow.undefined': '- | -',
      'expression.undefined': '- | -',
      'Box.constructor.undefined': '- | -',
      'Box.pick.undefined': '- | -',
      'Box.of.undefined': '- | -',
    });
    // Every parameter is a PARAM: the table's 19.
    expect(file.nodes.filter((n) => n.label === 'PARAM')).toHaveLength(19);
  });
});
