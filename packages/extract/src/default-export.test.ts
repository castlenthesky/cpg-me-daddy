// An anonymous default-exported function is METHOD `default` (BMO-248, controller decision 444), in
// TypeScript, TSX and JavaScript, through the Extractor on real wasm parse trees. Every expected
// value is derived by hand from the rules, never from running code:
// - the name is `default`, decision 415's anchor name for the default export (`METHOD:default.fetch`)
//   and ECMA-262's (NamedEvaluation names such a function "default"); no name token, so no name
//   range; `exported` true; kind `function` for a function or generator expression (ECMA-262: a
//   HoistableDeclaration; tsc: a FunctionDeclaration with no name), `lambda_named` for an arrow (a
//   slot name, as `const f = () => {}`);
// - only `export default <arrow | function | generator function>`, in parentheses or under a cast too (sprint 15N;
//   ECMA-262's IsFunctionDefinition looks through parentheses, so 16.2.3.7 names it `default`): a call, an
//   object, a function that an operator gives and `export = function () {}` stay as they were;
// - its range is the classified child's, the whole `export_statement` (walk.ts), its PARAMs, async,
//   signature (`name<T>(params): return`) and params_count as for any function (decisions 114, 247);
// - its body is an ordinary METHOD body (decisions 193 (4), 399 for TypeScript and TSX);
// - its function scope binds its parameters, so a call of a parameter is boundLocally (decision 232);
// - the exports table gives it `local: 'default'` (decision 205's entry, amended), unless the file
//   holds another default export entry (ECMA-262 early error, duplicate ExportedNames; TS2528): then
//   no local;
// - ids by packages/model ids.ts, repeats by I7 (walk.ts mintId: `:1`; repeats share one SYMBOL).
// Ranges are 1-based lines and 0-based UTF-16 columns (formatRange).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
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

/** Parses `source` at `path` (its extension picks the grammar) and extracts it (throws if not `ok`). */
async function extract(source: string, path = 'm.ts'): Promise<ExtractedFile> {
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

/** Strips `file:<path>:` from a file-owned id; leaves SYMBOL fqns and `$root` unchanged. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

const ids = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id))
    .toSorted();

const edges = (file: ExtractedFile, type: string): string[] =>
  file.edges
    .filter((e) => e.type === type)
    .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)}`)
    .toSorted();

/** Sorted `"<CALL id> <callee_name> -> <IN_SCOPE target>"` for every CALL node. */
const callScopes = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scope = file.edges.find((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      return `${bare(file, n.id)} ${String(n.properties.callee_name)} -> ${bare(file, scope?.to.key ?? '')}`;
    })
    .toSorted();

/** One METHOD as `"<range> <kind> async=<v> exported=<v> inline=<v> <signature> <params_count> <name range>"`. */
function methodRow(file: ExtractedFile, bareId: string): string | undefined {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  if (n === undefined) return undefined;
  const p = n.properties;
  const nameRange = n.nameRange === undefined ? '-' : formatRange(n.nameRange);
  return `${formatRange(n.range)} ${String(p.kind)} async=${String(p.async)} exported=${String(p.exported)} inline=${String(p.inline)} ${String(p.signature)} ${String(p.params_count)} ${nameRange}`;
}

/** The name chain of every call site marked boundLocally, in order. */
const local = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.boundLocally === true)
    .map((s) => s.nameParts.join('.'));

/** Rows `path | source | METHOD:default's row | its PARAMs (space-separated, `-` for none)`. */
const FORMS = `
m.ts  | export default function (a, b) {}                                | 1:0-1:33 function async=false exported=true inline=undefined default(a, b) 2 -         | a b
m.ts  | export default function* (a) {}                                  | 1:0-1:31 function async=false exported=true inline=undefined default(a) 1 -            | a
m.ts  | export default async function (a) {}                             | 1:0-1:36 function async=true exported=true inline=undefined default(a) 1 -             | a
m.ts  | export default (a) => {};                                        | 1:0-1:25 lambda_named async=false exported=true inline=undefined default(a) 1 -        | a
m.ts  | export default async () => 1;                                    | 1:0-1:29 lambda_named async=true exported=true inline=undefined default() 0 -          | -
m.ts  | export default function <T>(a: T): T { return a; }               | 1:0-1:50 function async=false exported=true inline=undefined default<T>(a: T): T 1 -   | a
m.ts  | export default async => async;                                   | 1:0-1:30 lambda_named async=false exported=true inline=undefined default(async) 1 -    | async
m.ts  | export /* c */ default function (a) {}                           | 1:0-1:38 function async=false exported=true inline=undefined default(a) 1 -            | a
v.tsx | export default function ({ title }) { return <h1>{title}</h1>; } | 1:0-1:64 function async=false exported=true inline=undefined default({ title }) 1 -    | -
j.js  | export default function (a, b) {}                                | 1:0-1:33 function async=false exported=true inline=undefined default(a, b) 2 -         | a b
j.js  | export default async x => x;                                     | 1:0-1:28 lambda_named async=true exported=true inline=undefined default(x) 1 -         | x
j.js  | export default function* () {}                                   | 1:0-1:30 function async=false exported=true inline=undefined default() 0 -             | -
`;

const formRows = FORMS.split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('an anonymous default-exported function is METHOD `default` (BMO-248)', () => {
  it.each(formRows)('%s: %s', async (path = '', source = '', row = '', params = '') => {
    const file = await extract(`${source}\n`, path);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:default']);
    expect(methodRow(file, 'METHOD:default')).toBe(row);
    expect(ids(file, 'PARAM')).toEqual(
      params === '-' ? [] : params.split(' ').map((p) => `PARAM:default.${p}`),
    );
    expect(edges(file, 'DECLARES')).toContain('MODULE:$root -> METHOD:default');
    expect(edges(file, 'DEFINES')).toContain(`METHOD:default -> \`${path}\`/default().`);
  });
});

// The factory shape of the ticket: functions declared inside, calls in the body.
const FACTORY = [
  'export default function (a, b) {', // 1
  '  function inner(x) { return helper(x); }', // 2: 2:2-2:41
  '  const arrow = (y) => inner(y);', // 3: 3:2-3:32
  '  inner(a);', // 4
  '  return arrow(b);', // 5
  '}', // 6
  'function helper(z) { return z; }', // 7
  '',
].join('\n');

describe('its body is an ordinary METHOD body', () => {
  it('TypeScript: inner declarations are METHODs `default.<name>`, and every call is in its own region', async () => {
    const file = await extract(FACTORY);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:default',
      'METHOD:default.arrow',
      'METHOD:default.inner',
      'METHOD:helper',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:default -> METHOD:default.arrow',
      'METHOD:default -> METHOD:default.inner',
      'MODULE:$root -> METHOD:default',
      'MODULE:$root -> METHOD:helper',
    ]);
    expect(methodRow(file, 'METHOD:default')).toBe(
      '1:0-6:1 function async=false exported=true inline=undefined default(a, b) 2 -',
    );
    expect([
      methodRow(file, 'METHOD:default.inner'),
      methodRow(file, 'METHOD:default.arrow'),
    ]).toEqual([
      '2:2-2:41 function async=false exported=false inline=undefined inner(x) 1 2:11-2:16',
      '3:2-3:32 lambda_named async=false exported=false inline=undefined arrow(y) 1 3:8-3:13',
    ]);
    expect(ids(file, 'PARAM')).toEqual([
      'PARAM:default.a',
      'PARAM:default.arrow.y',
      'PARAM:default.b',
      'PARAM:default.inner.x',
      'PARAM:helper.z',
    ]);
    // Nothing is left at module level: the factory's own calls are its METHOD's.
    expect(callScopes(file)).toEqual([
      'CALL:default.arrow:0 inner -> METHOD:default.arrow',
      'CALL:default.inner:0 helper -> METHOD:default.inner',
      'CALL:default:0 inner -> METHOD:default',
      'CALL:default:1 arrow -> METHOD:default',
    ]);
    expect(edges(file, 'DEFINES')).toEqual([
      'METHOD:default -> `m.ts`/default().',
      'METHOD:default.arrow -> `m.ts`/default().arrow().',
      'METHOD:default.inner -> `m.ts`/default().inner().',
      'METHOD:helper -> `m.ts`/helper().',
      'MODULE:$root -> `m.ts`/',
    ]);
  });

  it("JavaScript: the inner declarations are METHODs too, and the factory's own calls are its METHOD's", async () => {
    const file = await extract(FACTORY, 'j.js');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:default',
      'METHOD:default.arrow',
      'METHOD:default.inner',
      'METHOD:helper',
    ]);
    expect(callScopes(file).filter((row) => row.endsWith('-> METHOD:default'))).toEqual([
      'CALL:default:0 inner -> METHOD:default',
      'CALL:default:1 arrow -> METHOD:default',
    ]);
    expect(callScopes(file).filter((row) => row.includes('$root'))).toEqual([]);
  });

  it('TypeScript: a callback and an IIFE in its body are named under `default` (decision 416)', async () => {
    const file = await extract(
      ['export default function () {', '  on(() => go());', '  (() => go())();', '}', ''].join(
        '\n',
      ),
    );
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:default',
      'METHOD:default.$iife',
      'METHOD:default.on()',
    ]);
  });

  it('TypeScript: a nested declaration at any depth (decision 399)', async () => {
    const file = await extract(
      'export default function () { function inner() { function deep() {} } }\n',
    );
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:default',
      'METHOD:default.inner',
      'METHOD:default.inner.deep',
    ]);
  });
});

describe('a default function in parentheses is METHOD `default`', () => {
  it.each(['m.ts', 'j.js'])('%s', async (path) => {
    const file = await extract('export default (function () { a(); });\n', path);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:default']);
  });
});

describe('what stays as it was: no METHOD `default`', () => {
  it.each([
    // Loop 13 decision 617: it is the class `default`, with its METHODs.
    [
      'an anonymous default class',
      'export default class { m() { a(); } }\n',
      'm.ts',
      ['METHOD:default.m'],
    ],
    [
      'a default function that an operator gives',
      'export default b || function () { a(); };\n',
      'm.ts',
      [],
    ],
    ['a default function after a comma', 'export default (0, function () { a(); });\n', 'm.ts', []],
    ['a default call', 'export default make();\n', 'm.ts', []],
    ['export = function', 'export = function () { a(); };\n', 'm.ts', []],
    ['a named default function', 'export default function named() {}\n', 'm.ts', ['METHOD:named']],
    ['an identifier', 'export default a;\nfunction a() {}\n', 'm.ts', ['METHOD:a']],
    // decision 415: an object default's members are inline METHODs anchored `default`; no METHOD
    // `default` itself.
    [
      'an object default',
      'export default { setup() { a(); } };\n',
      'm.ts',
      ['METHOD:default.setup'],
    ],
    ['a JavaScript class', 'export default class { m() {} }\n', 'j.js', ['METHOD:default.m']],
  ])('%s', async (_what, source, path, methods) => {
    expect(ids(await extract(source, path), 'METHOD')).toEqual(methods);
  });

  it('two anonymous default exports: METHOD default and its repeat default:1, one SYMBOL (I7)', async () => {
    const file = await extract(
      'export default function () { a(); }\nexport default function () { b(); }\n',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:default', 'METHOD:default:1']);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:default -> `m.ts`/default().',
      'METHOD:default:1 -> `m.ts`/default().',
    ]);
  });
});

const MODULE_NAMES = 'function helper() {}\nfunction other() {}\n';

describe('its function scope: a parameter or an inner binding shadows a module-level name (decision 232)', () => {
  it.each([
    ['m.ts', 'export default function (helper) { helper(); other(); }'],
    ['j.js', 'export default function (helper) { helper(); other(); }'],
    ['m.ts', 'export default (helper) => { helper(); other(); };'],
    ['j.js', 'export default async helper => { helper(); other(); };'],
    ['m.ts', 'export default function () { const helper = make(); helper(); other(); }'],
    ['j.js', 'export default function () { const helper = make(); helper(); other(); }'],
  ])('%s: %s', async (path, source) => {
    expect(local(await extract(`${MODULE_NAMES}${source}\n`, path))).toEqual(['helper']);
  });
});

/** Rows `path | source (\n for a newline) | the exports entries as name=local, `name` alone for none`. */
const EXPORTS = `
m.ts | export default function () {}                                       | default=default
m.ts | export default function* () {}                                      | default=default
m.ts | export default async () => 1;                                       | default=default
j.js | export default function () {}                                       | default=default
m.ts | export function g() {}\\nexport default function () {}               | g=g default=default
m.ts | export default class {}                                             | default=default
m.ts | export default (class {});                                          | default=default
m.ts | export default (function () {});                                    | default=default
j.js | export default (() => 1);                                           | default=default
m.ts | export default (0, function () {});                                 | default
m.ts | export default make();                                              | default
m.ts | export default { f() {} };                                          | default
m.ts | export default function () {}\\nexport default () => 1;              | default default
m.ts | export default function () {}\\nconst x = 1;\\nexport { x as default }; | default default=x
`;

const exportRows = EXPORTS.split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => line.split('|').map((cell) => cell.trim()));

describe('the exports table: the anonymous function is the local `default` (decision 205, amended)', () => {
  it.each(exportRows)('%s: %s', async (path = '', source = '', expected = '') => {
    const file = await extract(`${source.replaceAll('\\n', '\n')}\n`, path);
    const entries = (file.exports?.entries ?? []).map((e) =>
      e.local === undefined ? e.name : `${e.name}=${e.local}`,
    );
    expect(entries.join(' ')).toBe(expected);
    expect(file.exports?.complete).toBe(true);
  });
});

describe('a module-level IIFE: recorded (brief item; decision 416, A3)', () => {
  const IIFE = [
    '(function (window, undefined) {',
    '  function inner() { return window; }',
    '  return inner();',
    '})(this);',
    '(() => { boot(); })();',
    '',
  ].join('\n');

  it('TypeScript: each is METHOD `$iife` (the repeat `$iife:1`), its body walked', async () => {
    const file = await extract(IIFE);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:$iife', 'METHOD:$iife.inner', 'METHOD:$iife:1']);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:$iife.undefined', 'PARAM:$iife.window']);
    expect(callScopes(file)).toEqual([
      'CALL:$iife:0 inner -> METHOD:$iife',
      'CALL:$iife:1 boot -> METHOD:$iife:1',
    ]);
  });

  // Decision 444 (sprint 11D) reverses A3 for JavaScript: TypeScript's answer for the same source.
  it('JavaScript: each is METHOD `$iife` as in TypeScript (decision 444)', async () => {
    const file = await extract(IIFE, 'j.js');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:$iife', 'METHOD:$iife.inner', 'METHOD:$iife:1']);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:$iife.undefined', 'PARAM:$iife.window']);
    expect(callScopes(file)).toEqual([
      'CALL:$iife:0 inner -> METHOD:$iife',
      'CALL:$iife:1 boot -> METHOD:$iife:1',
    ]);
  });
});

describe('the gap row says what stays: a function that an operator gives', () => {
  it.each([
    ['typescript', typeScriptAdapter],
    ['javascript', javaScriptAdapter],
  ])('%s', (_grammar, adapter) => {
    const row = adapter.coverage().gaps?.find((g) => g.construct === 'anonymous default export');
    expect(row?.nodeTypes).toEqual(['export_statement']);
    expect(row?.reason).toBe(
      'A default function that an operator gives (`a || function () {}`) emits no declaration (no name to emit); an anonymous default function, generator or arrow, in parentheses or under a cast too, is METHOD `default` (BMO-248, sprint 15N), and an anonymous default class TYPE_DECL `default` (loop 13 decision 617)',
    );
  });
});
