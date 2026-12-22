// TypeScript and TSX nested functions, blocks, inline callbacks and local class methods at any
// depth inside a METHOD body (sprint 9N2, BMO-181; controller decision 399, amending decisions 92,
// 193 (4) and 339), through the Extractor on real wasm parse trees. Every expected value is derived
// by hand from the BMO-181 acceptance criteria (S1-S10), controller decision 399, walk.ts (Pass A
// ids, scopes, second-phase ordinals, budget I17), pass-b.ts (nested regions, boundLocally,
// REACHING_DEF, RefSite.thisMethod decision 334), emit.ts & build.ts (statement tier decision 396
// and CFG kinds), typescript-statements.ts (tier refusal on using / damage) and symbols.ts
// (makeSymbolFqn escaping of `#` names); never from running code.
// A2a (controller decision 416): a call or `new` argument function is a METHOD named `<callee>()`
// (kind lambda, inline, no SYMBOL), DECLARED where it is met; by T' (decision 415) the declarations
// below it inside a function keep their decision-399 names, and it counts as one child at depth + 1.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractOutcome, ExtractRequest, NodeElement } from './contract';
import { createExtractor } from './extractor';
import { javaScriptAdapter } from './javascript';
import { tsxAdapter, typeScriptAdapter } from './typescript';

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

interface ExtractOptions {
  readonly tiers?: ExtractRequest['tiers'];
  readonly budget?: ExtractRequest['budget'];
}

/** Parses `source` at `path` (its extension picks the grammar) and returns the full ExtractOutcome. */
async function extractOutcome(
  source: string,
  path = 'm.ts',
  opts: ExtractOptions = {},
): Promise<ExtractOutcome> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      ...(opts.tiers !== undefined ? { tiers: opts.tiers } : {}),
      ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
    });
  } finally {
    parsed.handle.release();
  }
}

/** Parses `source` at `path` and returns the extracted file (throws if not `ok`). */
async function extract(
  source: string,
  path = 'm.ts',
  tiers?: ExtractRequest['tiers'],
): Promise<ExtractedFile> {
  const outcome = await extractOutcome(source, path, tiers === undefined ? {} : { tiers });
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
  return outcome.file;
}

const TIER_LABELS = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN']);
const TIER_EDGES = new Set(['CFG', 'CDG', 'CONTAINS', 'HAS_CALL']);

/** Strips `file:<path>:` from a file-owned id; leaves SYMBOL fqns and `$root` unchanged. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

/** 0-based SourceRange as `startRow:startColumn-endRow:endColumn` (end column exclusive). */
const range0 = (r: SourceRange): string =>
  `${String(r.startRow)}:${String(r.startColumn)}-${String(r.endRow)}:${String(r.endColumn)}`;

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

const cfgEdges = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'CFG')
    .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} ${String(e.properties.kind)}`)
    .toSorted();

const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties.variable)}`,
    )
    .toSorted();

/** Sorted `"<CALL id> <callee_name> <range0> -> <IN_SCOPE target>"` for every CALL node. */
function callRows(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      return `${bare(file, n.id)} ${String(n.properties.callee_name)} ${range0(n.range)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    })
    .toSorted();
}

/** Sorted `"<site id> scope=<scope id> boundLocally=<bool> thisMethod=<fqn|->"` for `call` sites. */
const sites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call')
    .map(
      (s) =>
        `${bare(file, s.id)} scope=${bare(file, s.scope)} boundLocally=${String(s.boundLocally === true)} thisMethod=${s.thisMethod ?? '-'}`,
    )
    .toSorted();

const tierNodeRows = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => TIER_LABELS.has(n.label))
    .map((n) => `${bare(file, n.id)} ${range0(n.range)}`)
    .toSorted();

/** Renders one METHOD node as `"<id> <range0> kind=<kind> exported=<bool>"`, or undefined. */
function methodRow(file: ExtractedFile, bareId: string): string | undefined {
  const n = file.nodes.find((node) => bare(file, node.id) === bareId);
  if (n === undefined) return undefined;
  return `${bareId} ${range0(n.range)} kind=${String(n.properties.kind)} exported=${String(n.properties.exported)}`;
}

const typeRows = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'TYPE_DECL')
    .map(
      (n) =>
        `${bare(file, n.id)} kind=${String(n.properties.kind)} structural=${String(n.properties.structural)} exported=${String(n.properties.exported)}`,
    )
    .toSorted();

const symbolRows = (file: ExtractedFile): string[] =>
  file.symbols.map((s) => `${s.fqn} ${String(s.properties.kind)}`).toSorted();

const S1_SOURCE = [
  'export function g() {',
  '  const inner = (x: number) => {',
  '    function deeper() {',
  '      return 2;',
  '      k();',
  '    }',
  '    return deeper() + x;',
  '  };',
  '  return inner(1);',
  '}',
].join('\n');

const S2_SOURCE = [
  'export function outer(k: number, xs: number[]) {',
  '  if (k) {',
  '    function inIf() { callIf(); }',
  '  } else {',
  '    function inElse() { callElse(); }',
  '  }',
  '  for (const x of xs) {',
  '    function inFor() { callFor(); }',
  '  }',
  '  try {',
  '    function inTry() { callTry(); }',
  '  } catch {',
  '    function inCatch() { callCatch(); }',
  '  }',
  '  switch (k) {',
  '    case 1: {',
  '      function inCase() { callCase(); }',
  '    }',
  '  }',
  '}',
].join('\n');

const S2_MORE_SOURCE = [
  'export function outer(k: number) {',
  '  while (k > 0) { function inWhile() { callWhile(); } }',
  '  try {} finally { function inFinally() { callFinally(); } }',
  '  { function inBare() { callBare(); } }',
  '}',
].join('\n');

const S2_FORMS_SOURCE = [
  'export function outer(ok: boolean) {',
  '  if (ok) {',
  '    function* gen() { yield step(); }',
  '    const arrow = () => go();',
  '    const expr = function () { run(); };',
  '  }',
  '}',
].join('\n');

const S3_CB =
  '    const h = 1;\n    function cb(y: number) {\n      h();\n      x();\n      cbCall(y);\n    }\n    return cb(x);';
const s3Wrap = (body: string): string =>
  `import { x } from './x';\nfunction h() {}\nexport function outer() {\n${body}\n}`;

const S3_SOURCE = s3Wrap(`  [1].map((x) => {\n${S3_CB}\n  });`);
const S3_FN_EXPR = s3Wrap(`  [1].map(function (x) {\n${S3_CB}\n  });`);
const S3_OBJ_METHOD = s3Wrap(`  const o = { run(x: number) {\n${S3_CB}\n  } };\n  return o;`);
const S3_LET_ARROW = s3Wrap(`  let run = (x: number) => {\n${S3_CB}\n  };\n  return run;`);
const s3Row = (label: string, source: string) => [label, source] as const;

const S4_SOURCE = [
  'export function outer() {',
  '  class Local {',
  '    constructor(a: number) { c(a); }',
  '    get v() { return gv(); }',
  '    static s() { st(); }',
  '    m(p: number) { lm(p); this.q(); }',
  '    #q() {}',
  '  }',
  '  return Local;',
  '}',
].join('\n');

const S4_SETTER_SOURCE =
  'export function outer() {\n  class Local {\n    set v(x: number) { sv(x); }\n  }\n  return Local;\n}';

const S5A_SOURCE = [
  'class A {',
  '  m() {',
  '    [1].map(() => { function g() { one(); } return g(); });',
  '    function g() { two(); }',
  '  }',
  '}',
].join('\n');

const S5B_SOURCE =
  'function A() {\n  [1].forEach(() => { function b() { x(); } });\n}\nclass A {\n  b() { y(); }\n}';

const TWIN = [
  "import { dep } from './dep';",
  'export function outer(n: number) {',
  '  dep(n);',
  '  function direct(a: number) {',
  '    first(a);',
  '    function deep2() {',
  '      second();',
  '    }',
  '  }',
  '  if (n > 0) {',
  '    function inBlock() {',
  '      third();',
  '    }',
  '  }',
  '  [1].forEach((v) => {',
  '    function inCb(w: number) {',
  '      fourth(w);',
  '    }',
  '    use(v);',
  '  });',
  '  class Local {',
  '    run() {',
  '      fifth();',
  '    }',
  '  }',
  '  return direct(n);',
  '}',
].join('\n');

const TWIN_BLANKED_PARTS = [
  'function deep2() {\n      second();\n    }',
  'function inBlock() {\n      third();\n    }',
  'function inCb(w: number) {\n      fourth(w);\n    }',
  'run() {\n      fifth();\n    }',
] as const;

const TWIN_NEW_SCOPES = [
  'outer.direct.deep2',
  'outer.inBlock',
  'outer.inCb',
  'outer.Local.run',
] as const;

const TWIN_NEW_FQNS = new Set([
  '`m.ts`/outer().direct().deep2().',
  '`m.ts`/outer().inBlock().',
  '`m.ts`/outer().inCb().',
  '`m.ts`/outer().Local#run().',
]);

const blankKeepNewlines = (text: string): string => text.replace(/[^\n]/g, ' ');

/** Builds TWIN0 from TWIN by blanking each exact substring while preserving newlines. */
function buildTwin0(source: string, parts: readonly string[]): string {
  let out = source;
  for (const part of parts) {
    const at = out.indexOf(part);
    if (at === -1 || out.indexOf(part, at + 1) !== -1) {
      throw new Error(`expected one occurrence of ${JSON.stringify(part)}`);
    }
    out = `${out.slice(0, at)}${blankKeepNewlines(part)}${out.slice(at + part.length)}`;
  }
  return out;
}

const TWIN0 = buildTwin0(TWIN, TWIN_BLANKED_PARTS);

function isTwinNewNode(file: ExtractedFile, id: string): boolean {
  const withoutFile = bare(file, id);
  const sep = withoutFile.indexOf(':');
  const scope = sep === -1 ? withoutFile : withoutFile.slice(sep + 1);
  return TWIN_NEW_SCOPES.some(
    (s) => scope === s || scope.startsWith(`${s}.`) || scope.startsWith(`${s}:`),
  );
}

// Merge rework (9D1, decisions 373 and 398): METHOD.body_hash fingerprints the body text, which the
// blanking changes for outer and direct (the only METHODs left after the subtraction), so it is dropped
// like revision_id; every other property, node, edge, symbol and site must still be identical.
function dropRevision(node: NodeElement): Omit<NodeElement, 'revision_id'> {
  const { revision_id: _revisionId, ...rest } = node;
  if (rest.label !== 'METHOD') return rest;
  const { body_hash: _bodyHash, ...properties } = rest.properties;
  return { ...rest, properties };
}

function stripTwinNew(file: ExtractedFile) {
  const removedIds = new Set(file.nodes.filter((n) => isTwinNewNode(file, n.id)).map((n) => n.id));
  return {
    removedIds,
    nodes: file.nodes.filter((n) => !removedIds.has(n.id)).map(dropRevision),
    edges: file.edges.filter(
      (e) =>
        !(e.from.by === 'id' && removedIds.has(e.from.key)) &&
        !(e.to.by === 'id' && removedIds.has(e.to.key)) &&
        !(e.to.by === 'fqn' && TWIN_NEW_FQNS.has(e.to.key)),
    ),
    symbols: file.symbols.filter((s) => !TWIN_NEW_FQNS.has(s.fqn)),
    refSites: file.refSites.filter((s) => !removedIds.has(s.nodeId)),
  };
}

const S6_SOURCE = [
  'class A {',
  '  m() {',
  '    [1].forEach(function () { const f = () => this.#p(); f(); });',
  '    [1].forEach(() => { const h = () => this.#p(); h(); });',
  '    const o = { run() { const r = () => this.#p(); r(); } };',
  '    return o;',
  '  }',
  '  #p() {}',
  '}',
].join('\n');

const S6_MORE_SOURCE = [
  'class A {',
  '  m() {',
  '    const a = () => { const b = () => this.#p(); b(); };',
  '    [1].forEach(() => { function d() { this.#p(); } d(); });',
  '    [1].forEach(function* () { const g = () => this.#p(); g(); });',
  '    return a;',
  '  }',
  '  static sm() { [1].forEach(() => { const sh = () => this.#sp(); sh(); }); }',
  '  #p() {}',
  '  static #sp() {}',
  '}',
].join('\n');

const S7_SOURCE = [
  "describe('x', () => {",
  '  function helper() { k(); }',
  '  helper();',
  '});',
  'if (n) {',
  '  function quit() { q(); }',
  '}',
  'class T {',
  '  h = () => { function inField() { f1(); } };',
  '}',
  'export function outer() {',
  '  const C = class { m() { ce(); } };',
  '  class L { x = fx(); static { sb(); } }',
  '  return [C, L];',
  '}',
].join('\n');

const S7_INSIDE_UNDECLARED =
  "describe('y', () => {\n  function a() {\n    function b() { lost(); }\n    b();\n  }\n  a();\n});";

// A2b (decision 417): a class field's function is a METHOD, so a declaration in it has an enclosing
// METHOD and the row drops "or in a top-level class field".
const EXPECTED_GAP_REASON =
  "A function, generator, function-valued const or class declared in an inline function or block with no enclosing METHOD (at module level; an object-literal function member, a call or `new` argument function, an IIFE, a returned function, a class field's function, a JSX attribute's function and an assigned function are METHODs, decisions 415, 416 and 417), anything declared inside one, a module-level class expression's methods, and a nested class's static blocks and field values but for the functions they hold, are not walked: their calls are no CALL (decisions 92, 399, 415, 416 and 417; loop 13 decision 591)";

const S8_SOURCE = [
  'export function outer() {',
  '  [1].map(() => {',
  '    interface I { s(): void }',
  '    type T = number;',
  '    enum E { A }',
  '    class K { k() { kk(); } }',
  '  });',
  '}',
].join('\n');

const S9_USING_SOURCE = S1_SOURCE.replace('k();', 'using r = open();');
const S9_DAMAGED_SOURCE =
  'export function outer() {\n  if (k) {\n    function bad() { let x = ; }\n    function ok() { return 1; }\n  }\n}';

const TSX_SOURCE =
  'export function View(xs: number[]) {\n  return <div>{xs.map((x) => {\n    function fmt(n: number) { return render(n); }\n    return <span>{fmt(x)}</span>;\n  })}</div>;\n}';

const S10_JS_SOURCE =
  'function outer() {\n  [1].map(() => { function cb() { a(); } });\n  function inner() { function deeper() { b(); } }\n}';

const S10_PY_SOURCE =
  'def outer():\n    if x:\n        def blk():\n            a()\n    def inner():\n        def deeper():\n            b()\n';

// Round two (review): blocks between a METHOD and a new declaration add no depth and are no visited
// child (I17); a name the enclosing METHOD binds (its own PARAM k) makes a new METHOD's call site
// boundLocally, and no REACHING_DEF crosses into it (decisions 339b and 399).
const BLOCK_SOURCE = [
  'export function outer(k: () => void) {', // 0
  '  if (k) {', // 1
  '    {', // 2
  '      function blk() {', // 3
  '        k();', // 4
  '        use(k);', // 5
  '      }', // 6
  '    }', // 7
  '  }', // 8
  '}', // 9
  '',
].join('\n');

const CLASS_BOUND_SOURCE = [
  'export function outer(k: () => void) {', // 0
  '  class Local {', // 1
  '    m() {', // 2
  '      k();', // 3
  '      use(k);', // 4
  '    }', // 5
  '  }', // 6
  '  return Local;', // 7
  '}', // 8
  '',
].join('\n');

describe('nested TypeScript/TSX declarations at any depth (BMO-181, decision 399)', () => {
  it('S1: depth-two function gets METHOD, SYMBOL, CALL and unreachable-code CFG tier', async () => {
    const file = await extract(S1_SOURCE);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:g', 'METHOD:g.inner', 'METHOD:g.inner.deeper']);
    expect(methodRow(file, 'METHOD:g.inner.deeper')).toBe(
      'METHOD:g.inner.deeper 2:4-5:5 kind=function exported=false',
    );
    expect(edges(file, 'DECLARES')).toEqual([
      'METHOD:g -> METHOD:g.inner',
      'METHOD:g.inner -> METHOD:g.inner.deeper',
      'MODULE:$root -> METHOD:g',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:g.inner.deeper ->'))).toEqual([
      'METHOD:g.inner.deeper -> `m.ts`/g().inner().deeper().',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:g.inner.deeper:0 k 4:6-4:9 -> METHOD:g.inner.deeper',
      'CALL:g.inner:0 deeper 6:11-6:19 -> METHOD:g.inner',
      'CALL:g:0 inner 8:9-8:17 -> METHOD:g',
    ]);
    expect(tierNodeRows(file).filter((row) => row.includes('g.inner.deeper'))).toEqual([
      'METHOD_RETURN:g.inner.deeper 2:4-5:5',
      'RETURN:g.inner.deeper:0 3:6-3:15',
      'STATEMENT:g.inner.deeper:0 4:6-4:10',
    ]);
    expect(edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:g.inner.deeper ->'))).toEqual(
      [
        'METHOD:g.inner.deeper -> METHOD_RETURN:g.inner.deeper',
        'METHOD:g.inner.deeper -> RETURN:g.inner.deeper:0',
        'METHOD:g.inner.deeper -> STATEMENT:g.inner.deeper:0',
      ],
    );
    expect(cfgEdges(file).filter((e) => e.includes('g.inner.deeper'))).toEqual([
      'METHOD:g.inner.deeper -> RETURN:g.inner.deeper:0 next',
      'RETURN:g.inner.deeper:0 -> METHOD_RETURN:g.inner.deeper next',
      'STATEMENT:g.inner.deeper:0 -> METHOD_RETURN:g.inner.deeper next',
    ]);
    expect(cfgEdges(file).filter((e) => e.includes('-> STATEMENT:g.inner.deeper:0'))).toEqual([]);
    expect(edges(file, 'HAS_CALL').filter((e) => e.includes('g.inner.deeper'))).toEqual([
      'STATEMENT:g.inner.deeper:0 -> CALL:g.inner.deeper:0',
    ]);
  });

  it('S2: functions inside if/else, for, try/catch and switch case blocks are METHODs of outer', async () => {
    const file = await extract(S2_SOURCE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:outer',
      'METHOD:outer.inCase',
      'METHOD:outer.inCatch',
      'METHOD:outer.inElse',
      'METHOD:outer.inFor',
      'METHOD:outer.inIf',
      'METHOD:outer.inTry',
    ]);
    expect(edges(file, 'DECLARES')).toEqual([
      'METHOD:outer -> METHOD:outer.inCase',
      'METHOD:outer -> METHOD:outer.inCatch',
      'METHOD:outer -> METHOD:outer.inElse',
      'METHOD:outer -> METHOD:outer.inFor',
      'METHOD:outer -> METHOD:outer.inIf',
      'METHOD:outer -> METHOD:outer.inTry',
      'MODULE:$root -> METHOD:outer',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:outer.inCase:0 callCase 16:26-16:36 -> METHOD:outer.inCase',
      'CALL:outer.inCatch:0 callCatch 12:25-12:36 -> METHOD:outer.inCatch',
      'CALL:outer.inElse:0 callElse 4:24-4:34 -> METHOD:outer.inElse',
      'CALL:outer.inFor:0 callFor 7:23-7:32 -> METHOD:outer.inFor',
      'CALL:outer.inIf:0 callIf 2:22-2:30 -> METHOD:outer.inIf',
      'CALL:outer.inTry:0 callTry 10:23-10:32 -> METHOD:outer.inTry',
    ]);
  });

  it('S2: while, finally and bare blocks, plus generator and const-function forms inside a block', async () => {
    const more = await extract(S2_MORE_SOURCE);
    expect(ids(more, 'METHOD')).toEqual([
      'METHOD:outer',
      'METHOD:outer.inBare',
      'METHOD:outer.inFinally',
      'METHOD:outer.inWhile',
    ]);
    expect(callRows(more)).toEqual([
      'CALL:outer.inBare:0 callBare 3:24-3:34 -> METHOD:outer.inBare',
      'CALL:outer.inFinally:0 callFinally 2:42-2:55 -> METHOD:outer.inFinally',
      'CALL:outer.inWhile:0 callWhile 1:39-1:50 -> METHOD:outer.inWhile',
    ]);

    const forms = await extract(S2_FORMS_SOURCE);
    expect([
      methodRow(forms, 'METHOD:outer.gen'),
      methodRow(forms, 'METHOD:outer.arrow'),
      methodRow(forms, 'METHOD:outer.expr'),
    ]).toEqual([
      'METHOD:outer.gen 2:4-2:37 kind=function exported=false',
      'METHOD:outer.arrow 3:4-3:29 kind=lambda_named exported=false',
      'METHOD:outer.expr 4:4-4:40 kind=lambda_named exported=false',
    ]);
    expect(callRows(forms)).toEqual([
      'CALL:outer.arrow:0 go 3:24-3:28 -> METHOD:outer.arrow',
      'CALL:outer.expr:0 run 4:31-4:36 -> METHOD:outer.expr',
      'CALL:outer.gen:0 step 2:28-2:34 -> METHOD:outer.gen',
    ]);
  });

  // A2a (decision 416): the arrow is METHOD:outer.map(), which DECLARES cb (still METHOD:outer.cb by
  // T'); `return cb(x)` is the callback's CALL, and cb is bound in its body.
  it('S3: function in an arrow callback has transparent scope, boundLocally from outer and own REACHING_DEF', async () => {
    const file = await extract(S3_SOURCE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:h',
      'METHOD:outer',
      'METHOD:outer.cb',
      'METHOD:outer.map()',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.startsWith('METHOD:outer'))).toEqual([
      'METHOD:outer -> METHOD:outer.map()',
      'METHOD:outer.map() -> METHOD:outer.cb',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:outer.cb:0 h 6:6-6:9 -> METHOD:outer.cb',
      'CALL:outer.cb:1 x 7:6-7:9 -> METHOD:outer.cb',
      'CALL:outer.cb:2 cbCall 8:6-8:15 -> METHOD:outer.cb',
      'CALL:outer.map():0 cb 10:11-10:16 -> METHOD:outer.map()',
      'CALL:outer:0 map 3:2-11:4 -> METHOD:outer',
    ]);
    expect(sites(file)).toEqual([
      'CALL:outer.cb:0 scope=METHOD:outer.cb boundLocally=true thisMethod=-',
      'CALL:outer.cb:1 scope=METHOD:outer.cb boundLocally=true thisMethod=-',
      'CALL:outer.cb:2 scope=METHOD:outer.cb boundLocally=false thisMethod=-',
      'CALL:outer.map():0 scope=METHOD:outer.map() boundLocally=true thisMethod=-',
      'CALL:outer:0 scope=METHOD:outer boundLocally=false thisMethod=-',
    ]);
    expect(reaching(file).filter((e) => e.includes('-> CALL:outer.cb:'))).toEqual([
      'PARAM:outer.cb.y -> CALL:outer.cb:2 variable=y',
    ]);
  });

  // A1 (decision 415): the object-literal method `o.run` is a METHOD of its own (METHOD:outer.o.run,
  // DECLARED by outer) and DECLARES cb; by T' cb keeps its decision-399 id METHOD:outer.cb.
  // A2a (decision 416): so does the anonymous function-expression callback, METHOD:outer.map().
  it.each([
    [
      ...s3Row('a function-expression callback', S3_FN_EXPR),
      ['METHOD:h', 'METHOD:outer', 'METHOD:outer.cb', 'METHOD:outer.map()'],
      ['METHOD:outer -> METHOD:outer.map()', 'METHOD:outer.map() -> METHOD:outer.cb'],
    ],
    [
      ...s3Row('an object-literal method', S3_OBJ_METHOD),
      ['METHOD:h', 'METHOD:outer', 'METHOD:outer.cb', 'METHOD:outer.o.run'],
      ['METHOD:outer -> METHOD:outer.o.run', 'METHOD:outer.o.run -> METHOD:outer.cb'],
    ],
    [
      ...s3Row('a let arrow initializer', S3_LET_ARROW),
      ['METHOD:h', 'METHOD:outer', 'METHOD:outer.cb'],
      ['METHOD:outer -> METHOD:outer.cb'],
    ],
  ])(
    'S3: cb inside %s gives METHOD:outer.cb and CALL:outer.cb:0-2',
    async (_label, source, methods, declares) => {
      const file = await extract(source);
      expect(ids(file, 'METHOD')).toEqual(methods);
      expect(edges(file, 'DECLARES').filter((e) => e.startsWith('METHOD:outer'))).toEqual(declares);
      expect(
        file.nodes
          .filter((n) => n.label === 'CALL' && bare(file, n.id).startsWith('CALL:outer.cb:'))
          .map((n) => `${bare(file, n.id)} ${String(n.properties.callee_name)}`)
          .toSorted(),
      ).toEqual(['CALL:outer.cb:0 h', 'CALL:outer.cb:1 x', 'CALL:outer.cb:2 cbCall']);
      expect(sites(file).filter((s) => s.startsWith('CALL:outer.cb:'))).toEqual([
        'CALL:outer.cb:0 scope=METHOD:outer.cb boundLocally=true thisMethod=-',
        'CALL:outer.cb:1 scope=METHOD:outer.cb boundLocally=true thisMethod=-',
        'CALL:outer.cb:2 scope=METHOD:outer.cb boundLocally=false thisMethod=-',
      ]);
      expect(reaching(file).filter((e) => e.includes('-> CALL:outer.cb:'))).toEqual([
        'PARAM:outer.cb.y -> CALL:outer.cb:2 variable=y',
      ]);
    },
  );

  it('S4: class declared in a function gets METHODs, SYMBOLs, PARAMs, CALLs and REACHING_DEF; no thisMethod', async () => {
    const file = await extract(S4_SOURCE);
    expect(ids(file, 'TYPE_DECL')).toEqual(['TYPE_DECL:outer.Local']);
    expect(
      [
        'METHOD:outer.Local.constructor',
        'METHOD:outer.Local.v',
        'METHOD:outer.Local.s',
        'METHOD:outer.Local.m',
        'METHOD:outer.Local.#q',
      ].map((id) => methodRow(file, id)),
    ).toEqual([
      'METHOD:outer.Local.constructor 2:4-2:36 kind=constructor exported=false',
      'METHOD:outer.Local.v 3:4-3:28 kind=getter exported=false',
      'METHOD:outer.Local.s 4:4-4:24 kind=method exported=false',
      'METHOD:outer.Local.m 5:4-5:37 kind=method exported=false',
      'METHOD:outer.Local.#q 6:4-6:11 kind=method exported=false',
    ]);
    expect(edges(file, 'DECLARES')).toEqual([
      'METHOD:outer -> TYPE_DECL:outer.Local',
      'MODULE:$root -> METHOD:outer',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.#q',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.constructor',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.m',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.s',
      'TYPE_DECL:outer.Local -> METHOD:outer.Local.v',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:outer.Local.'))).toEqual([
      'METHOD:outer.Local.#q -> `m.ts`/outer().Local#`#q`().',
      'METHOD:outer.Local.constructor -> `m.ts`/outer().Local#constructor().',
      'METHOD:outer.Local.m -> `m.ts`/outer().Local#m().',
      'METHOD:outer.Local.s -> `m.ts`/outer().Local#s().',
      'METHOD:outer.Local.v -> `m.ts`/outer().Local#v().',
    ]);
    // The class's own SYMBOL (decision 193 (4)) and its methods' (decision 399).
    expect(symbolRows(file).filter((s) => s.includes('Local#'))).toEqual([
      '`m.ts`/outer().Local# class',
      '`m.ts`/outer().Local#`#q`(). method',
      '`m.ts`/outer().Local#constructor(). method',
      '`m.ts`/outer().Local#m(). method',
      '`m.ts`/outer().Local#s(). method',
      '`m.ts`/outer().Local#v(). method',
    ]);
    expect(ids(file, 'PARAM')).toEqual([
      'PARAM:outer.Local.constructor.a',
      'PARAM:outer.Local.m.p',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:outer.Local.constructor:0 c 2:29-2:33 -> METHOD:outer.Local.constructor',
      'CALL:outer.Local.m:0 lm 5:19-5:24 -> METHOD:outer.Local.m',
      'CALL:outer.Local.m:1 q 5:26-5:34 -> METHOD:outer.Local.m',
      'CALL:outer.Local.s:0 st 4:17-4:21 -> METHOD:outer.Local.s',
      'CALL:outer.Local.v:0 gv 3:21-3:25 -> METHOD:outer.Local.v',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:outer.Local.constructor.a -> CALL:outer.Local.constructor:0 variable=a',
      'PARAM:outer.Local.m.p -> CALL:outer.Local.m:0 variable=p',
    ]);
    expect(sites(file).filter((s) => s.startsWith('CALL:outer.Local.m:1'))).toEqual([
      'CALL:outer.Local.m:1 scope=METHOD:outer.Local.m boundLocally=false thisMethod=-',
    ]);

    const setter = await extract(S4_SETTER_SOURCE);
    expect(methodRow(setter, 'METHOD:outer.Local.v')).toBe(
      'METHOD:outer.Local.v 2:4-2:31 kind=setter exported=false',
    );
    expect(callRows(setter)).toEqual(['CALL:outer.Local.v:0 sv 2:23-2:28 -> METHOD:outer.Local.v']);
  });

  it('S5a: second-phase ordinals keep direct g as A.m.g even when callback g precedes it', async () => {
    const file = await extract(S5A_SOURCE);
    expect([methodRow(file, 'METHOD:A.m.g'), methodRow(file, 'METHOD:A.m.g:1')]).toEqual([
      'METHOD:A.m.g 3:4-3:27 kind=function exported=false',
      'METHOD:A.m.g:1 2:20-2:43 kind=function exported=false',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:A.m.g'))).toEqual([
      'METHOD:A.m.g -> `m.ts`/A#m().g().',
      'METHOD:A.m.g:1 -> `m.ts`/A#m().g().',
    ]);
    // A2a (decision 416): `return g()` is the callback METHOD:A.m.map()'s call.
    expect(callRows(file)).toEqual([
      'CALL:A.m.g:0 two 3:19-3:24 -> METHOD:A.m.g',
      'CALL:A.m.g:1 one 2:35-2:40 -> METHOD:A.m.g:1',
      'CALL:A.m.map():0 g 2:51-2:54 -> METHOD:A.m.map()',
      'CALL:A.m:0 map 2:4-2:58 -> METHOD:A.m',
    ]);
    expect(tierNodeRows(file).filter((row) => row.includes(':A.m.g'))).toEqual([
      'METHOD_RETURN:A.m.g 3:4-3:27',
      'METHOD_RETURN:A.m.g:1 2:20-2:43',
      'STATEMENT:A.m.g:0 3:19-3:25',
      'STATEMENT:A.m.g:1 2:35-2:41',
    ]);
    expect(edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:A.m.g'))).toEqual([
      'METHOD:A.m.g -> METHOD_RETURN:A.m.g',
      'METHOD:A.m.g -> STATEMENT:A.m.g:0',
      'METHOD:A.m.g:1 -> METHOD_RETURN:A.m.g:1',
      'METHOD:A.m.g:1 -> STATEMENT:A.m.g:1',
    ]);
    expect(edges(file, 'HAS_CALL').filter((e) => e.startsWith('STATEMENT:A.m.g:'))).toEqual([
      'STATEMENT:A.m.g:0 -> CALL:A.m.g:0',
      'STATEMENT:A.m.g:1 -> CALL:A.m.g:1',
    ]);
  });

  it('S5b: shared scope across function A and class A keeps class A.b as ordinal 0', async () => {
    const file = await extract(S5B_SOURCE);
    expect([methodRow(file, 'METHOD:A.b'), methodRow(file, 'METHOD:A.b:1')]).toEqual([
      'METHOD:A.b 4:2-4:14 kind=method exported=false',
      'METHOD:A.b:1 1:22-1:43 kind=function exported=false',
    ]);
    // A2a (decision 416): b is DECLARED by the callback METHOD:A.forEach(), its id unchanged (T').
    expect(edges(file, 'DECLARES').filter((e) => e.includes('METHOD:A.b'))).toEqual([
      'METHOD:A.forEach() -> METHOD:A.b:1',
      'TYPE_DECL:A -> METHOD:A.b',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:A.b'))).toEqual([
      'METHOD:A.b -> `m.ts`/A#b().',
      'METHOD:A.b:1 -> `m.ts`/A().b().',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:A.b:0 y 4:8-4:11 -> METHOD:A.b',
      'CALL:A.b:1 x 1:37-1:40 -> METHOD:A.b:1',
      'CALL:A:0 forEach 1:2-1:46 -> METHOD:A',
    ]);
  });

  it('S5c: subtracting the four new declarations from TWIN leaves TWIN0 byte-for-byte identical', async () => {
    const twin = await extract(TWIN);
    const twin0 = await extract(TWIN0);
    const stripped = stripTwinNew(twin);

    expect(
      twin.nodes
        .filter((n) => stripped.removedIds.has(n.id) && n.label === 'METHOD')
        .map((n) => bare(twin, n.id))
        .toSorted(),
    ).toEqual([
      'METHOD:outer.Local.run',
      'METHOD:outer.direct.deep2',
      'METHOD:outer.inBlock',
      'METHOD:outer.inCb',
    ]);
    expect(
      twin.nodes
        .filter((n) => stripped.removedIds.has(n.id) && n.label === 'PARAM')
        .map((n) => bare(twin, n.id))
        .toSorted(),
    ).toEqual(['PARAM:outer.inCb.w']);
    expect(
      callRows(twin).filter((row) => TWIN_NEW_SCOPES.some((s) => row.startsWith(`CALL:${s}:`))),
    ).toEqual([
      'CALL:outer.Local.run:0 fifth 22:6-22:13 -> METHOD:outer.Local.run',
      'CALL:outer.direct.deep2:0 second 6:6-6:14 -> METHOD:outer.direct.deep2',
      'CALL:outer.inBlock:0 third 11:6-11:13 -> METHOD:outer.inBlock',
      'CALL:outer.inCb:0 fourth 16:6-16:15 -> METHOD:outer.inCb',
    ]);

    expect(stripped.nodes).toEqual(twin0.nodes.map(dropRevision));
    expect(stripped.edges).toEqual(twin0.edges);
    expect(stripped.symbols).toEqual(twin0.symbols);
    expect(stripped.refSites).toEqual(twin0.refSites);
  });

  it('S6: thisMethod is kept through arrow callbacks and dropped through function expressions, generators or object methods', async () => {
    const file = await extract(S6_SOURCE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:A.#p',
      'METHOD:A.m',
      'METHOD:A.m.f',
      // A2a (decision 416): the two callbacks, by source order; f and h keep their ids (T').
      'METHOD:A.m.forEach()',
      'METHOD:A.m.forEach():1',
      'METHOD:A.m.h',
      // A1 (decision 415): the object method o.run is a METHOD; r keeps its id (T').
      'METHOD:A.m.o.run',
      'METHOD:A.m.r',
    ]);
    expect(sites(file).filter((s) => s.startsWith('CALL:A.m.'))).toEqual([
      'CALL:A.m.f:0 scope=METHOD:A.m.f boundLocally=false thisMethod=-',
      // `f();` and `h();` are their callbacks' calls (one CALL counter, I7); each is bound there.
      'CALL:A.m.forEach():0 scope=METHOD:A.m.forEach() boundLocally=true thisMethod=-',
      'CALL:A.m.forEach():1 scope=METHOD:A.m.forEach():1 boundLocally=true thisMethod=-',
      'CALL:A.m.h:0 scope=METHOD:A.m.h boundLocally=false thisMethod=`m.ts`/A#`#p`().',
      // r(); is o.run's call now; r is bound in o.run's body.
      'CALL:A.m.o.run:0 scope=METHOD:A.m.o.run boundLocally=true thisMethod=-',
      'CALL:A.m.r:0 scope=METHOD:A.m.r boundLocally=false thisMethod=-',
    ]);

    const more = await extract(S6_MORE_SOURCE);
    expect(
      sites(more).filter(
        (s) =>
          s.startsWith('CALL:A.m.a.b:') ||
          s.startsWith('CALL:A.m.d:') ||
          s.startsWith('CALL:A.m.g:') ||
          s.startsWith('CALL:A.sm.sh:'),
      ),
    ).toEqual([
      'CALL:A.m.a.b:0 scope=METHOD:A.m.a.b boundLocally=false thisMethod=`m.ts`/A#`#p`().',
      'CALL:A.m.d:0 scope=METHOD:A.m.d boundLocally=false thisMethod=-',
      'CALL:A.m.g:0 scope=METHOD:A.m.g boundLocally=false thisMethod=-',
      'CALL:A.sm.sh:0 scope=METHOD:A.sm.sh boundLocally=false thisMethod=`m.ts`/A#`#sp`().',
    ]);
  });

  // A2a (decision 416): a module-level callback is a METHOD (`describe()`); at module level the
  // declarations below it take its scope (T' is for functions only) and are walked. A2b (decision
  // 417): the class-field arrow is METHOD:T.h, and inField below it takes its scope (a class body is
  // no function, so no T'): METHOD:T.h.inField. Loop 13 decision 591: outer's class expression C is a
  // TYPE_DECL with its METHODs. Module-level blocks and nested class fields/static blocks stay undeclared.
  it('S7: module-level callbacks and field arrows are METHODs; so are the methods of a class expression in a function; module-level blocks and nested class fields/static blocks stay undeclared', async () => {
    const file = await extract(S7_SOURCE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:T.h',
      'METHOD:T.h.inField',
      'METHOD:describe()',
      'METHOD:describe().helper',
      'METHOD:outer',
      'METHOD:outer.C.m',
    ]);
    expect(ids(file, 'TYPE_DECL')).toEqual([
      'TYPE_DECL:T',
      'TYPE_DECL:outer.C',
      'TYPE_DECL:outer.L',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:$root:0 describe 0:0-3:2 -> MODULE:$root',
      'CALL:T.h.inField:0 f1 8:35-8:39 -> METHOD:T.h.inField',
      'CALL:describe().helper:0 k 1:22-1:25 -> METHOD:describe().helper',
      'CALL:describe():0 helper 2:2-2:10 -> METHOD:describe()',
      'CALL:outer.C.m:0 ce 11:26-11:30 -> METHOD:outer.C.m',
    ]);
    // The callback binds no name; helper does, its descriptor through the callback's (symbols.ts
    // escapes the name `describe()`, which is no simple identifier).
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:describe'))).toEqual([
      'METHOD:describe().helper -> `m.ts`/`describe()`().helper().',
    ]);

    const inner = await extract(S7_INSIDE_UNDECLARED);
    expect(ids(inner, 'METHOD')).toEqual([
      'METHOD:describe()',
      'METHOD:describe().a',
      'METHOD:describe().a.b',
    ]);
    expect(callRows(inner)).toEqual([
      'CALL:$root:0 describe 0:0-6:2 -> MODULE:$root',
      'CALL:describe().a.b:0 lost 2:19-2:25 -> METHOD:describe().a.b',
      'CALL:describe().a:0 b 3:4-3:7 -> METHOD:describe().a',
      'CALL:describe():0 a 5:2-5:5 -> METHOD:describe()',
    ]);

    for (const adapter of [typeScriptAdapter, tsxAdapter]) {
      const row = adapter.coverage().gaps?.find((g) => g.construct === 'nested declaration body');
      expect([row?.reason, row?.trackingId]).toEqual([EXPECTED_GAP_REASON, 'decision 417']);
    }
  });

  // A2a (decision 416): the callback is METHOD:outer.map(), which DECLARES the four (names by T').
  it('S8: interface, type alias, enum and class in a callback are TYPE_DECLs; only the class body gives METHODs', async () => {
    const file = await extract(S8_SOURCE);
    expect(typeRows(file)).toEqual([
      'TYPE_DECL:outer.E kind=enum structural=false exported=false',
      'TYPE_DECL:outer.I kind=interface structural=true exported=false',
      'TYPE_DECL:outer.K kind=class structural=true exported=false',
      'TYPE_DECL:outer.T kind=type_alias structural=true exported=false',
    ]);
    expect(edges(file, 'DECLARES')).toEqual([
      'METHOD:outer -> METHOD:outer.map()',
      'METHOD:outer.map() -> TYPE_DECL:outer.E',
      'METHOD:outer.map() -> TYPE_DECL:outer.I',
      'METHOD:outer.map() -> TYPE_DECL:outer.K',
      'METHOD:outer.map() -> TYPE_DECL:outer.T',
      'MODULE:$root -> METHOD:outer',
      'TYPE_DECL:outer.K -> METHOD:outer.K.k',
    ]);
    expect([ids(file, 'METHOD'), ids(file, 'MEMBER')]).toEqual([
      ['METHOD:outer', 'METHOD:outer.K.k', 'METHOD:outer.map()'],
      [],
    ]);
    expect(callRows(file)).toEqual([
      'CALL:outer.K.k:0 kk 5:20-5:24 -> METHOD:outer.K.k',
      'CALL:outer:0 map 1:2-6:4 -> METHOD:outer',
    ]);
    // outer's own SYMBOL (today's rule), then the four TYPE_DECLs' and K.k's (decision 399).
    expect(symbolRows(file).filter((s) => s.includes('outer().'))).toEqual([
      '`m.ts`/outer(). function',
      '`m.ts`/outer().E# enum',
      '`m.ts`/outer().I# interface',
      '`m.ts`/outer().K# class',
      '`m.ts`/outer().K#k(). method',
      '`m.ts`/outer().T# type_alias',
    ]);
  });

  it('S9: tiers.cfg false writes no tier; using or damage refuses every enclosing body tier', async () => {
    const off = await extract(S1_SOURCE, 'm.ts', { cfg: false });
    expect([tierNodeRows(off), off.edges.filter((e) => TIER_EDGES.has(e.type))]).toEqual([[], []]);
    expect(ids(off, 'METHOD')).toEqual(['METHOD:g', 'METHOD:g.inner', 'METHOD:g.inner.deeper']);
    expect(callRows(off)).toEqual([
      'CALL:g.inner.deeper:0 k 4:6-4:9 -> METHOD:g.inner.deeper',
      'CALL:g.inner:0 deeper 6:11-6:19 -> METHOD:g.inner',
      'CALL:g:0 inner 8:9-8:17 -> METHOD:g',
    ]);

    const withUsing = await extract(S9_USING_SOURCE);
    expect(tierNodeRows(withUsing)).toEqual([]);
    expect(callRows(withUsing).filter((c) => c.startsWith('CALL:g.inner.deeper:'))).toEqual([
      'CALL:g.inner.deeper:0 open 4:16-4:22 -> METHOD:g.inner.deeper',
    ]);

    const damaged = await extract(S9_DAMAGED_SOURCE);
    expect(ids(damaged, 'METHOD')).toEqual(['METHOD:outer', 'METHOD:outer.bad', 'METHOD:outer.ok']);
    expect(tierNodeRows(damaged)).toEqual([
      'METHOD_RETURN:outer.ok 3:4-3:31',
      'RETURN:outer.ok:0 3:20-3:29',
    ]);
  });

  it('TSX: function inside a JSX map callback gets METHOD, CALL, REACHING_DEF and statement tier', async () => {
    const file = await extract(TSX_SOURCE, 'm.tsx');
    // A2a (decision 416): the map callback is METHOD:View.map(); fmt keeps its id (T').
    expect(ids(file, 'METHOD')).toEqual(['METHOD:View', 'METHOD:View.fmt', 'METHOD:View.map()']);
    expect(callRows(file).filter((c) => c.startsWith('CALL:View.fmt:'))).toEqual([
      'CALL:View.fmt:0 render 2:37-2:46 -> METHOD:View.fmt',
    ]);
    expect(reaching(file).filter((e) => e.includes('-> CALL:View.fmt:'))).toEqual([
      'PARAM:View.fmt.n -> CALL:View.fmt:0 variable=n',
    ]);
    expect(tierNodeRows(file).filter((row) => row.includes('View.fmt'))).toEqual([
      'METHOD_RETURN:View.fmt 2:4-2:49',
      'RETURN:View.fmt:0 2:30-2:47',
    ]);
  });

  it('Budget (I17): each new declaration counts as one child at container depth + 1; a callback METHOD is one (A2a)', async () => {
    const nodes3 = await extractOutcome(S1_SOURCE, 'm.ts', { budget: { maxNodes: 3 } });
    expect(nodes3.kind).toBe('truncated');
    if (nodes3.kind !== 'truncated') return;
    expect(nodes3.truncation).toEqual({
      limit: 'maxNodes',
      limitValue: 3,
      droppedAtNodeType: 'function_declaration',
      droppedRange: { startRow: 2, startColumn: 4, endRow: 5, endColumn: 5 },
    });
    expect([
      ids(nodes3.file, 'METHOD'),
      ids(nodes3.file, 'CALL'),
      nodes3.file.stats.astNodesVisited,
    ]).toEqual([['METHOD:g', 'METHOD:g.inner'], [], 3]);

    const nodes4 = await extractOutcome(S1_SOURCE, 'm.ts', { budget: { maxNodes: 4 } });
    expect(nodes4.kind).toBe('ok');
    if (nodes4.kind !== 'ok') return;
    expect([ids(nodes4.file, 'METHOD'), nodes4.file.stats.astNodesVisited]).toEqual([
      ['METHOD:g', 'METHOD:g.inner', 'METHOD:g.inner.deeper'],
      4,
    ]);

    const depth2 = await extractOutcome(S1_SOURCE, 'm.ts', { budget: { maxDepth: 2 } });
    expect(depth2.kind).toBe('truncated');
    if (depth2.kind !== 'truncated') return;
    expect(depth2.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 2,
      droppedAtNodeType: 'function_declaration',
      droppedRange: { startRow: 2, startColumn: 4, endRow: 5, endColumn: 5 },
    });
    expect([ids(depth2.file, 'METHOD'), ids(depth2.file, 'CALL')]).toEqual([
      ['METHOD:g', 'METHOD:g.inner'],
      [],
    ]);

    // A2a (decision 416): the callback is METHOD:outer.map() at depth 2, so cb is at depth 3.
    const cbDepth3 = await extractOutcome(S3_SOURCE, 'm.ts', { budget: { maxDepth: 3 } });
    expect(cbDepth3.kind).toBe('ok');
    if (cbDepth3.kind !== 'ok') return;
    expect(ids(cbDepth3.file, 'METHOD')).toEqual([
      'METHOD:h',
      'METHOD:outer',
      'METHOD:outer.cb',
      'METHOD:outer.map()',
    ]);

    const cbDepth2 = await extractOutcome(S3_SOURCE, 'm.ts', { budget: { maxDepth: 2 } });
    expect(cbDepth2.kind).toBe('truncated');
    if (cbDepth2.kind !== 'truncated') return;
    expect(cbDepth2.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 2,
      droppedAtNodeType: 'function_declaration',
      droppedRange: { startRow: 5, startColumn: 4, endRow: 9, endColumn: 5 },
    });
    expect(ids(cbDepth2.file, 'METHOD')).toEqual([
      'METHOD:h',
      'METHOD:outer',
      'METHOD:outer.map()',
    ]);

    const cbDepth1 = await extractOutcome(S3_SOURCE, 'm.ts', { budget: { maxDepth: 1 } });
    expect(cbDepth1.kind).toBe('truncated');
    if (cbDepth1.kind !== 'truncated') return;
    expect(cbDepth1.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 1,
      droppedAtNodeType: 'arrow_function',
      droppedRange: { startRow: 3, startColumn: 10, endRow: 11, endColumn: 3 },
    });
  });

  // Round two (review): root 1 + the export statement 1 + blk 1 = 3 visited, blk at depth 2; the if
  // statement and the bare block between are neither counted nor deeper.
  it('Budget (I17): blocks between a METHOD and a new declaration add no depth and are not counted', async () => {
    const nodes3 = await extractOutcome(BLOCK_SOURCE, 'm.ts', { budget: { maxNodes: 3 } });
    expect(nodes3.kind).toBe('ok');
    if (nodes3.kind !== 'ok') return;
    expect([ids(nodes3.file, 'METHOD'), nodes3.file.stats.astNodesVisited]).toEqual([
      ['METHOD:outer', 'METHOD:outer.blk'],
      3,
    ]);

    const depth2 = await extractOutcome(BLOCK_SOURCE, 'm.ts', { budget: { maxDepth: 2 } });
    expect(depth2.kind).toBe('ok');

    const blkRange = { startRow: 3, startColumn: 6, endRow: 6, endColumn: 7 };
    const nodes2 = await extractOutcome(BLOCK_SOURCE, 'm.ts', { budget: { maxNodes: 2 } });
    const depth1 = await extractOutcome(BLOCK_SOURCE, 'm.ts', { budget: { maxDepth: 1 } });
    expect([
      nodes2.kind === 'truncated' ? nodes2.truncation : nodes2.kind,
      depth1.kind === 'truncated' ? depth1.truncation : depth1.kind,
    ]).toEqual([
      {
        limit: 'maxNodes',
        limitValue: 2,
        droppedAtNodeType: 'function_declaration',
        droppedRange: blkRange,
      },
      {
        limit: 'maxDepth',
        limitValue: 1,
        droppedAtNodeType: 'function_declaration',
        droppedRange: blkRange,
      },
    ]);
  });

  it("a name the enclosing METHOD binds makes the new METHOD's call boundLocally, with no REACHING_DEF across", async () => {
    const block = await extract(BLOCK_SOURCE);
    expect(callRows(block)).toEqual([
      'CALL:outer.blk:0 k 4:8-4:11 -> METHOD:outer.blk',
      'CALL:outer.blk:1 use 5:8-5:14 -> METHOD:outer.blk',
    ]);
    expect(sites(block).filter((s) => s.startsWith('CALL:'))).toEqual([
      'CALL:outer.blk:0 scope=METHOD:outer.blk boundLocally=true thisMethod=-',
      'CALL:outer.blk:1 scope=METHOD:outer.blk boundLocally=false thisMethod=-',
    ]);
    expect(reaching(block)).toEqual([]);

    // A class member's enclosing region is the function holding the class (decision 399).
    const local = await extract(CLASS_BOUND_SOURCE);
    expect(callRows(local)).toEqual([
      'CALL:outer.Local.m:0 k 3:6-3:9 -> METHOD:outer.Local.m',
      'CALL:outer.Local.m:1 use 4:6-4:12 -> METHOD:outer.Local.m',
    ]);
    expect(sites(local).filter((s) => s.startsWith('CALL:'))).toEqual([
      'CALL:outer.Local.m:0 scope=METHOD:outer.Local.m boundLocally=true thisMethod=-',
      'CALL:outer.Local.m:1 scope=METHOD:outer.Local.m boundLocally=false thisMethod=-',
    ]);
    expect(reaching(local)).toEqual([]);
  });

  // Decision 444 (sprint 11D) reverses this guard's JavaScript half: JavaScript walks nested bodies
  // and declares what decision 399 declares, TypeScript's answer for the same source (the callback
  // is METHOD outer.map(), decision 416; cb under it is outer.cb by T'). It sets
  // tiersNestedBodies too since loop 13 decision 589. Python's 'every-depth' is unchanged.
  it('S10: JavaScript reads nested bodies as TypeScript (decision 444); Python is unchanged (guard)', async () => {
    expect([
      javaScriptAdapter.walksNestedBodies,
      'nestedDeclarations' in javaScriptAdapter,
      javaScriptAdapter.tiersNestedBodies,
    ]).toEqual([true, true, true]);
    const js = await extract(S10_JS_SOURCE, 'm.js');
    expect([ids(js, 'METHOD'), callRows(js)]).toEqual([
      [
        'METHOD:outer',
        'METHOD:outer.cb',
        'METHOD:outer.inner',
        'METHOD:outer.inner.deeper',
        'METHOD:outer.map()',
      ],
      [
        'CALL:outer.cb:0 a 1:34-1:37 -> METHOD:outer.cb',
        'CALL:outer.inner.deeper:0 b 2:41-2:44 -> METHOD:outer.inner.deeper',
        'CALL:outer:0 map 1:2-1:43 -> METHOD:outer',
      ],
    ]);

    const py = await extract(S10_PY_SOURCE, 'main.py');
    expect([ids(py, 'METHOD'), callRows(py)]).toEqual([
      ['METHOD:outer', 'METHOD:outer.blk', 'METHOD:outer.inner', 'METHOD:outer.inner.deeper'],
      [
        'CALL:outer.blk:0 a 3:12-3:15 -> METHOD:outer.blk',
        'CALL:outer.inner.deeper:0 b 6:12-6:15 -> METHOD:outer.inner.deeper',
      ],
    ]);
  });

  // Sabotage gap (9N2): depth three and more under a callback, own-param REACHING_DEF only, budget.
  it('a declaration inside a second-phase declaration is depth three and more, with its own params only', async () => {
    const source = [
      'export function outer() {',
      '  [1].forEach(() => {',
      '    function cb(a: number) {',
      '      function inner(b: number) {',
      '        const deepest = () => {',
      '          d(b);',
      '        };',
      '        i(a);',
      '        return deepest;',
      '      }',
      '      c(a);',
      '      return inner;',
      '    }',
      '    return cb;',
      '  });',
      '}',
    ].join('\n');
    const file = await extract(source);
    // A2a (decision 416): the callback is METHOD:outer.forEach() at depth 2 and DECLARES cb (its id
    // unchanged by T'); cb is at depth 3, inner 4, deepest 5.
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:outer',
      'METHOD:outer.cb',
      'METHOD:outer.cb.inner',
      'METHOD:outer.cb.inner.deepest',
      'METHOD:outer.forEach()',
    ]);
    expect(edges(file, 'DECLARES')).toEqual([
      'METHOD:outer -> METHOD:outer.forEach()',
      'METHOD:outer.cb -> METHOD:outer.cb.inner',
      'METHOD:outer.cb.inner -> METHOD:outer.cb.inner.deepest',
      'METHOD:outer.forEach() -> METHOD:outer.cb',
      'MODULE:$root -> METHOD:outer',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:outer'))).toEqual([
      'METHOD:outer -> `m.ts`/outer().',
      'METHOD:outer.cb -> `m.ts`/outer().cb().',
      'METHOD:outer.cb.inner -> `m.ts`/outer().cb().inner().',
      'METHOD:outer.cb.inner.deepest -> `m.ts`/outer().cb().inner().deepest().',
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:outer.cb.a', 'PARAM:outer.cb.inner.b']);
    expect(callRows(file)).toEqual([
      'CALL:outer.cb.inner.deepest:0 d 5:10-5:14 -> METHOD:outer.cb.inner.deepest',
      'CALL:outer.cb.inner:0 i 7:8-7:12 -> METHOD:outer.cb.inner',
      'CALL:outer.cb:0 c 10:6-10:10 -> METHOD:outer.cb',
      'CALL:outer:0 forEach 1:2-14:4 -> METHOD:outer',
    ]);
    expect(reaching(file)).toEqual(['PARAM:outer.cb.a -> CALL:outer.cb:0 variable=a']);
    expect(
      sites(file).filter(
        (s) =>
          s.startsWith('CALL:outer.cb.inner:0') || s.startsWith('CALL:outer.cb.inner.deepest:0'),
      ),
    ).toEqual([
      'CALL:outer.cb.inner.deepest:0 scope=METHOD:outer.cb.inner.deepest boundLocally=false thisMethod=-',
      'CALL:outer.cb.inner:0 scope=METHOD:outer.cb.inner boundLocally=false thisMethod=-',
    ]);
    // The root, outer's statement, the callback, cb, inner and deepest.
    expect(file.stats.astNodesVisited).toBe(6);

    const depth3 = await extractOutcome(source, 'm.ts', { budget: { maxDepth: 3 } });
    expect(depth3.kind).toBe('truncated');
    if (depth3.kind !== 'truncated') return;
    expect(depth3.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 3,
      droppedAtNodeType: 'function_declaration',
      droppedRange: { startRow: 3, startColumn: 6, endRow: 9, endColumn: 7 },
    });
    expect([ids(depth3.file, 'METHOD'), ids(depth3.file, 'CALL')]).toEqual([
      ['METHOD:outer', 'METHOD:outer.cb', 'METHOD:outer.forEach()'],
      [],
    ]);

    const depth4 = await extractOutcome(source, 'm.ts', { budget: { maxDepth: 4 } });
    expect(depth4.kind).toBe('truncated');
    if (depth4.kind !== 'truncated') return;
    expect(depth4.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 4,
      droppedAtNodeType: 'lexical_declaration',
      droppedRange: { startRow: 4, startColumn: 8, endRow: 6, endColumn: 10 },
    });
    expect([ids(depth4.file, 'METHOD'), ids(depth4.file, 'CALL')]).toEqual([
      ['METHOD:outer', 'METHOD:outer.cb', 'METHOD:outer.cb.inner', 'METHOD:outer.forEach()'],
      [],
    ]);

    const depth5 = await extractOutcome(source, 'm.ts', { budget: { maxDepth: 5 } });
    expect(depth5.kind).toBe('ok');
    if (depth5.kind !== 'ok') return;
    expect(ids(depth5.file, 'METHOD')).toEqual([
      'METHOD:outer',
      'METHOD:outer.cb',
      'METHOD:outer.cb.inner',
      'METHOD:outer.cb.inner.deepest',
      'METHOD:outer.forEach()',
    ]);
  });

  // Sabotage gap (9N2): two second-phase same-id declarations keep source-order ordinals and node order.
  it('two second-phase declarations with the same id take ordinals and nodes in source order', async () => {
    const source = [
      'export function outer() {',
      '  [1].forEach(() => {',
      '    function cb() {',
      '      one();',
      '    }',
      '  });',
      '  [2].forEach(() => {',
      '    function cb() {',
      '      two();',
      '    }',
      '  });',
      '}',
    ].join('\n');
    const file = await extract(source);
    expect([methodRow(file, 'METHOD:outer.cb'), methodRow(file, 'METHOD:outer.cb:1')]).toEqual([
      'METHOD:outer.cb 2:4-4:5 kind=function exported=false',
      'METHOD:outer.cb:1 7:4-9:5 kind=function exported=false',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:outer.cb'))).toEqual([
      'METHOD:outer.cb -> `m.ts`/outer().cb().',
      'METHOD:outer.cb:1 -> `m.ts`/outer().cb().',
    ]);
    expect(callRows(file)).toEqual([
      'CALL:outer.cb:0 one 3:6-3:11 -> METHOD:outer.cb',
      'CALL:outer.cb:1 two 8:6-8:11 -> METHOD:outer.cb:1',
      'CALL:outer:0 forEach 1:2-5:4 -> METHOD:outer',
      'CALL:outer:1 forEach 6:2-10:4 -> METHOD:outer',
    ]);
    const bareIds = file.nodes.map((n) => bare(file, n.id));
    expect(bareIds.filter((id) => id === 'METHOD:outer.cb' || id === 'METHOD:outer.cb:1')).toEqual([
      'METHOD:outer.cb',
      'METHOD:outer.cb:1',
    ]);
    expect(bareIds.filter((id) => id === 'CALL:outer.cb:0' || id === 'CALL:outer.cb:1')).toEqual([
      'CALL:outer.cb:0',
      'CALL:outer.cb:1',
    ]);
  });

  // Sabotage gap (9N2): a namespace, module or declare block in a function is never entered.
  it('a namespace, module or declare block inside a function declares and walks nothing inside it', async () => {
    const source = [
      'export function outer() {',
      '  declare class D {',
      '    m(): void;',
      '  }',
      '  module M {',
      '    function g() {',
      '      y();',
      '    }',
      '  }',
      '  namespace N {',
      '    function f() {',
      '      x();',
      '    }',
      '  }',
      '}',
    ].join('\n');
    const file = await extract(source);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:outer']);
    expect(ids(file, 'TYPE_DECL')).toEqual([]);
    expect(callRows(file)).toEqual([]);
    expect(symbolRows(file)).toEqual(['`m.ts`/ module', '`m.ts`/outer(). function']);
  });
});
