// TypeScript and TSX returned functions, class-field functions, JSX attribute functions and assigned
// functions are METHODs (unit A2b, controller decision 417), plus two shapes the A1 and A2a rules
// cover once A2b lands: a callback in the call or `new` that forms a module-level arrow's whole
// expression body, and inline functions in a class field's value; through the Extractor on real
// wasm parse trees. Every expected value is derived by hand from decision 417's rules (`$return`, a
// curried `$return.$return`, ternary-arm ordinals, `Class.<field>` of kind lambda_named beside the
// unchanged MEMBER, amending decision 133's "detached to $root", the attribute name for a JSX
// arrow, the assigned path for an assignment value), the A1 and A2a
// rules it extends (decisions 415 and 416: the anchor, T' inside a function, no SYMBOL, the
// damaged-statement skip, a callback named `<callee>()` anchored at its call), the id grammar
// (packages/model ids.ts), the I7 ordinal rule (a repeat takes `:1`; repeats share one CALL and tier
// counter per label), the statement tier's shape model (build.ts, decision 396: an expression body is
// one RETURN over the expression) and decision 334 (`this`: a class field initializer sets none);
// never from running code. Ranges are 1-based lines and 0-based UTF-16 columns (formatRange).
//
// The A2b naming rules these tests pin (choices beyond the earlier rules marked *):
// - a returned function (a `return`'s value or an arrow's expression body, through parentheses and
//   the arms of a `?:`) is `$return`, kind `lambda`, anchored at its returner's own id path (so a
//   curried arrow nests, `add.$return.$return`; T' never flattens it); the arms of one `?:` take
//   ordinals in source order;
// - a class declaration's field whose value is a function is METHOD `C.<field>`, kind lambda_named,
//   ranged over the function*, DECLARED by the class's TYPE_DECL beside the unchanged MEMBER; the
//   field's name is the declarator anchor of the inline functions in its value (`C.all.db`,
//   `C.tasks.t.perform`, `C.memo.useMemo()`); what a class-level inline METHOD declares takes its
//   scope (a class body is no function, so T' does not apply*);
// - a TSX attribute's `{fn}` is named by the attribute, kind lambda_named*, anchored where it stands;
// - `path = fn` (path a name or a member chain of plain names, `this` included*) is named by the
//   path's last segment, kind lambda_named*, its other segments after the anchor where it stands.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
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

const methodDeclares = (file: ExtractedFile): string[] =>
  edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'));

/** Sorted `"<CALL id> <callee_name> -> <IN_SCOPE target>"` for every CALL node. */
function callScopes(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      return `${bare(file, n.id)} ${String(n.properties.callee_name)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    })
    .toSorted();
}

/** Sorted `"<CALL id> <range> kind=<kind>"` for every CALL node. */
const callRanges = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => `${bare(file, n.id)} ${formatRange(n.range)} kind=${String(n.properties.kind)}`)
    .toSorted();

/** Sorted `"<id> <range>"` for every node of the statement tier whose id names `scope`. */
const tierRows = (file: ExtractedFile, scope: string): string[] =>
  file.nodes
    .filter(
      (n) =>
        ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN'].includes(n.label) &&
        (bare(file, n.id) === `METHOD_RETURN:${scope}` ||
          bare(file, n.id).startsWith(`METHOD_RETURN:${scope}:`) ||
          bare(file, n.id).startsWith(`${n.label}:${scope}:`)),
    )
    .map((n) => `${bare(file, n.id)} ${formatRange(n.range)}`)
    .toSorted();

/** One METHOD as `"<id> <range> name=<name> kind=<kind> async=<bool> exported=<bool> inline=<v>"`. */
function methodRow(file: ExtractedFile, bareId: string): string | undefined {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  if (n === undefined) return undefined;
  const p = n.properties;
  return `${bareId} ${formatRange(n.range)} name=${String(p.name)} kind=${String(p.kind)} async=${String(p.async)} exported=${String(p.exported)} inline=${String(p.inline)}`;
}

/** `[signature, params_count, status]` of one METHOD. */
function methodShape(file: ExtractedFile, bareId: string): unknown[] {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  return [n?.properties.signature, n?.properties.params_count, n?.properties.status];
}

/** The `control_structure_type` of one CONTROL_STRUCTURE and the METHOD that CONTAINS it. */
function controlOf(file: ExtractedFile, bareId: string): [unknown, string | undefined] {
  const n = file.nodes.find((node) => bare(file, node.id) === bareId);
  const owner = file.edges.find((e) => e.type === 'CONTAINS' && e.to.key === n?.id);
  return [n?.properties.control_structure_type, owner && bare(file, owner.from.key)];
}

/** `"<line> <thisMethod or ->"` for each `this.x()` call site. */
const thisSites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts[0] === 'this')
    .map((s) => `${String(s.position.row + 1)} ${s.thisMethod ?? '-'}`)
    .toSorted();

/** The DEFINES edges whose source is an inline METHOD (`inline: true`): none, by decision 399. */
function inlineDefines(file: ExtractedFile): { inline: number; defines: string[] } {
  const inline = new Set(
    file.nodes.filter((n) => n.label === 'METHOD' && n.properties.inline === true).map((n) => n.id),
  );
  return {
    inline: inline.size,
    defines: file.edges
      .filter((e) => e.type === 'DEFINES' && inline.has(e.from.key))
      .map((e) => bare(file, e.from.key)),
  };
}

// ── Shape e: returned functions ──
const RET = [
  'export function route(api, on) {', // 1
  '  return on ? () => api.list() : (x) => { if (x) api.get(x); };', // 2: arms 2:14-2:30, 2:33-2:62
  '}', // 3
  'export const add = (a) => (b) => (c) => sum(a, b, c);', // 4: 4:26-4:52, 4:33-4:52
  'export function mk() {', // 5
  '  return async function () { n(); };', // 6: 6:9-6:35
  '}', // 7
  'class K {', // 8
  '  m() { return () => this.#p(); }', // 9: 9:15-9:30
  '  #p() {}', // 10
  '}', // 11
  'function q() { return (() => p()); }', // 12: the arrow 12:23-12:32, inside parentheses
  'function z() { return [() => 1]; }', // 13: an array element is not returned
  '',
].join('\n');

describe('a returned function is METHOD $return, kind lambda (decision 417, shape e)', () => {
  it('the ternary arms take ordinals; a curried arrow nests; a function expression and a parenthesised arrow count; an array element does not', async () => {
    const file = await extract(RET, 'r.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:K.#p',
        'METHOD:K.m',
        'METHOD:K.m.$return',
        'METHOD:add',
        'METHOD:add.$return',
        'METHOD:add.$return.$return',
        'METHOD:mk',
        'METHOD:mk.$return',
        'METHOD:q',
        'METHOD:q.$return',
        'METHOD:route',
        'METHOD:route.$return',
        'METHOD:route.$return:1',
        'METHOD:z',
      ].toSorted(),
    );
    expect(
      [
        'route.$return',
        'route.$return:1',
        'add.$return',
        'add.$return.$return',
        'mk.$return',
        'K.m.$return',
        'q.$return',
      ].map((id) => methodRow(file, `METHOD:${id}`)),
    ).toEqual([
      'METHOD:route.$return 2:14-2:30 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:route.$return:1 2:33-2:62 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:add.$return 4:26-4:52 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:add.$return.$return 4:33-4:52 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:mk.$return 6:9-6:35 name=$return kind=lambda async=true exported=false inline=true',
      'METHOD:K.m.$return 9:15-9:30 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:q.$return 12:23-12:32 name=$return kind=lambda async=false exported=false inline=true',
    ]);
    expect([
      methodShape(file, 'METHOD:route.$return'),
      methodShape(file, 'METHOD:route.$return:1'),
      methodShape(file, 'METHOD:add.$return'),
    ]).toEqual([
      ['$return()', 0, 'ready'],
      ['$return(x)', 1, 'ready'],
      ['$return(b)', 1, 'ready'],
    ]);
  });

  it('each is DECLARED by the function that returns it; its parameters are its PARAMs', async () => {
    const file = await extract(RET, 'r.ts');
    expect(methodDeclares(file)).toEqual(
      [
        'METHOD:K.m -> METHOD:K.m.$return',
        'METHOD:add -> METHOD:add.$return',
        'METHOD:add.$return -> METHOD:add.$return.$return',
        'METHOD:mk -> METHOD:mk.$return',
        'METHOD:q -> METHOD:q.$return',
        'METHOD:route -> METHOD:route.$return',
        'METHOD:route -> METHOD:route.$return:1',
        'MODULE:$root -> METHOD:add',
        'MODULE:$root -> METHOD:mk',
        'MODULE:$root -> METHOD:q',
        'MODULE:$root -> METHOD:route',
        'MODULE:$root -> METHOD:z',
        'TYPE_DECL:K -> METHOD:K.#p',
        'TYPE_DECL:K -> METHOD:K.m',
      ].toSorted(),
    );
    // The repeat's scope is `route.$return` (an ordinal is the id's, never the scope's).
    expect(ids(file, 'PARAM')).toEqual(
      [
        'PARAM:add.$return.$return.c',
        'PARAM:add.$return.b',
        'PARAM:add.a',
        'PARAM:route.$return.x',
        'PARAM:route.api',
        'PARAM:route.on',
      ].toSorted(),
    );
  });

  it("its body is its own region: the calls leave the returner; the arms' calls share one counter (I7)", async () => {
    const file = await extract(RET, 'r.ts');
    expect(callScopes(file)).toEqual(
      [
        'CALL:K.m.$return:0 #p -> METHOD:K.m.$return',
        'CALL:add.$return.$return:0 sum -> METHOD:add.$return.$return',
        'CALL:mk.$return:0 n -> METHOD:mk.$return',
        'CALL:q.$return:0 p -> METHOD:q.$return',
        'CALL:route.$return:0 list -> METHOD:route.$return',
        'CALL:route.$return:1 get -> METHOD:route.$return:1',
      ].toSorted(),
    );
    expect(callRanges(file).filter((row) => row.includes('route'))).toEqual([
      'CALL:route.$return:0 2:20-2:30 kind=call',
      'CALL:route.$return:1 2:49-2:59 kind=call',
    ]);
  });

  it('its body gets the statement tier: an expression body is one RETURN; a block body its IF', async () => {
    const file = await extract(RET, 'r.ts');
    expect(tierRows(file, 'route.$return')).toEqual([
      'CONTROL_STRUCTURE:route.$return:0 2:42-2:60',
      'METHOD_RETURN:route.$return 2:14-2:30',
      'METHOD_RETURN:route.$return:1 2:33-2:62',
      'RETURN:route.$return:0 2:20-2:30',
      'STATEMENT:route.$return:0 2:49-2:60',
    ]);
    expect(controlOf(file, 'CONTROL_STRUCTURE:route.$return:0')).toEqual([
      'IF',
      'METHOD:route.$return:1',
    ]);
    expect(edges(file, 'HAS_CALL')).toEqual(
      [
        'RETURN:K.m.$return:0 -> CALL:K.m.$return:0',
        'RETURN:add.$return.$return:0 -> CALL:add.$return.$return:0',
        'RETURN:q.$return:0 -> CALL:q.$return:0',
        'RETURN:route.$return:0 -> CALL:route.$return:0',
        'STATEMENT:mk.$return:0 -> CALL:mk.$return:0',
        'STATEMENT:route.$return:0 -> CALL:route.$return:1',
      ].toSorted(),
    );
  });

  it("an arrow returned from a class method keeps the method's `this` (decision 334)", async () => {
    const file = await extract(RET, 'r.ts');
    expect(thisSites(file)).toEqual(['9 `r.ts`/K#`#p`().']);
  });
});

// ── Shape f: class fields and the inline functions in their values ──
const FIELD = [
  'export class C {', // 1
  '  #p() {}', // 2
  '  handler = async (x) => { if (x) go(x); };', // 3: the arrow 3:12-3:42
  '  static make = function () { return mk(); };', // 4: the function 4:16-4:44
  '  all = { db: () => this.#p(), v1: () => conv(), f() { this.#p(); } };', // 5
  '  static readonly Errors = { X: (op) => fmt(op) } as const;', // 6
  '  readonly tasks = { t: createTask({ perform: async () => run() }) };', // 7
  '  memo = useMemo(() => calc());', // 8: the arrow 8:17-8:29
  '  plain = 1;', // 9
  '}', // 10
  '',
].join('\n');

describe('a class field function is METHOD Class.<field> beside its MEMBER (decision 417, shape f)', () => {
  it('METHODs for the field functions and for the inline functions in field values, anchored at the field', async () => {
    const file = await extract(FIELD, 'c.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:C.#p',
        'METHOD:C.Errors.X',
        'METHOD:C.all.db',
        'METHOD:C.all.f',
        'METHOD:C.all.v1',
        'METHOD:C.handler',
        'METHOD:C.make',
        'METHOD:C.memo.useMemo()',
        'METHOD:C.tasks.t.perform',
      ].toSorted(),
    );
    // The MEMBERs are unchanged: one per field.
    expect(ids(file, 'MEMBER')).toEqual(
      [
        'MEMBER:C.Errors',
        'MEMBER:C.all',
        'MEMBER:C.handler',
        'MEMBER:C.make',
        'MEMBER:C.memo',
        'MEMBER:C.plain',
        'MEMBER:C.tasks',
      ].toSorted(),
    );
    expect(
      [
        'C.handler',
        'C.make',
        'C.all.db',
        'C.all.f',
        'C.Errors.X',
        'C.tasks.t.perform',
        'C.memo.useMemo()',
      ].map((id) => methodRow(file, `METHOD:${id}`)),
    ).toEqual([
      'METHOD:C.handler 3:12-3:42 name=handler kind=lambda_named async=true exported=false inline=true',
      'METHOD:C.make 4:16-4:44 name=make kind=lambda_named async=false exported=false inline=true',
      'METHOD:C.all.db 5:10-5:29 name=db kind=lambda_named async=false exported=false inline=true',
      'METHOD:C.all.f 5:49-5:67 name=f kind=method async=false exported=false inline=true',
      'METHOD:C.Errors.X 6:29-6:47 name=X kind=lambda_named async=false exported=false inline=true',
      'METHOD:C.tasks.t.perform 7:37-7:63 name=perform kind=lambda_named async=true exported=false inline=true',
      'METHOD:C.memo.useMemo() 8:17-8:29 name=useMemo() kind=lambda async=false exported=false inline=true',
    ]);
    expect([methodShape(file, 'METHOD:C.handler'), methodShape(file, 'METHOD:C.make')]).toEqual([
      ['handler(x)', 1, 'ready'],
      ['make()', 0, 'ready'],
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:C.Errors.X.op', 'PARAM:C.handler.x']);
  });

  it('each is DECLARED by the class TYPE_DECL; the MEMBER keeps its SYMBOL and the METHOD binds none', async () => {
    const file = await extract(FIELD, 'c.ts');
    expect(methodDeclares(file)).toEqual(
      [
        'TYPE_DECL:C -> METHOD:C.#p',
        'TYPE_DECL:C -> METHOD:C.Errors.X',
        'TYPE_DECL:C -> METHOD:C.all.db',
        'TYPE_DECL:C -> METHOD:C.all.f',
        'TYPE_DECL:C -> METHOD:C.all.v1',
        'TYPE_DECL:C -> METHOD:C.handler',
        'TYPE_DECL:C -> METHOD:C.make',
        'TYPE_DECL:C -> METHOD:C.memo.useMemo()',
        'TYPE_DECL:C -> METHOD:C.tasks.t.perform',
      ].toSorted(),
    );
    expect(file.symbols.map((s) => s.fqn).filter((fqn) => fqn.includes('handler'))).toEqual([
      '`c.ts`/C#handler.',
    ]);
    expect(inlineDefines(file)).toEqual({ inline: 8, defines: [] });
  });

  it("their calls are their own (no longer `$root`'s, decision 133 amended); the class-level initializer calls stay `$root`'s", async () => {
    const file = await extract(FIELD, 'c.ts');
    expect(callScopes(file)).toEqual(
      [
        // Class-level, pre-order: `createTask(...)` on line 7, then `useMemo(...)` on line 8.
        'CALL:$root:0 createTask -> MODULE:$root',
        'CALL:$root:1 useMemo -> MODULE:$root',
        'CALL:C.Errors.X:0 fmt -> METHOD:C.Errors.X',
        'CALL:C.all.db:0 #p -> METHOD:C.all.db',
        'CALL:C.all.f:0 #p -> METHOD:C.all.f',
        'CALL:C.all.v1:0 conv -> METHOD:C.all.v1',
        'CALL:C.handler:0 go -> METHOD:C.handler',
        'CALL:C.make:0 mk -> METHOD:C.make',
        'CALL:C.memo.useMemo():0 calc -> METHOD:C.memo.useMemo()',
        'CALL:C.tasks.t.perform:0 run -> METHOD:C.tasks.t.perform',
      ].toSorted(),
    );
    // A class-level initializer's ref site is the class's (decision 133); a field METHOD's is its own.
    expect(
      file.refSites
        .filter((s) => s.kind === 'call')
        .map((s) => `${bare(file, s.id)} ${bare(file, s.scope)}`)
        .filter((row) => row.startsWith('CALL:$root') || row.startsWith('CALL:C.handler'))
        .toSorted(),
    ).toEqual([
      'CALL:$root:0 TYPE_DECL:C',
      'CALL:$root:1 TYPE_DECL:C',
      'CALL:C.handler:0 METHOD:C.handler',
    ]);
  });

  // BMO-174 (decision 496b) reworks decision 334's "a field sets none": the initializer's `this` is the
  // instance, which the arrow db keeps and the object's own method f does not.
  it("an arrow in a field's value keeps the instance as `this`; a method of its object has its own (decision 496b)", async () => {
    const file = await extract(FIELD, 'c.ts');
    expect(thisSites(file)).toEqual(['5 -', '5 `c.ts`/C#`#p`().']);
  });

  it('its body gets the statement tier', async () => {
    const file = await extract(FIELD, 'c.ts');
    expect(tierRows(file, 'C.handler')).toEqual([
      'CONTROL_STRUCTURE:C.handler:0 3:27-3:40',
      'METHOD_RETURN:C.handler 3:12-3:42',
      'STATEMENT:C.handler:0 3:34-3:40',
    ]);
    expect(controlOf(file, 'CONTROL_STRUCTURE:C.handler:0')).toEqual(['IF', 'METHOD:C.handler']);
    expect(tierRows(file, 'C.make')).toEqual([
      'METHOD_RETURN:C.make 4:16-4:44',
      'RETURN:C.make:0 4:30-4:42',
    ]);
    expect(
      edges(file, 'HAS_CALL').filter((e) => e.includes('C.handler') || e.includes('C.make')),
    ).toEqual(['RETURN:C.make:0 -> CALL:C.make:0', 'STATEMENT:C.handler:0 -> CALL:C.handler:0']);
  });

  it("what a class-level inline METHOD declares takes its scope: a callback in a field arrow's expression body is C.h.map()", async () => {
    // `class C { h = () => xs.map((x) => g(x)); }`: the arrow 1:14-1:39, the callback 1:27-1:38.
    const file = await extract('class C { h = () => xs.map((x) => g(x)); }\n', 'h.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.h', 'METHOD:C.h.map()']);
    expect(methodDeclares(file)).toEqual([
      'METHOD:C.h -> METHOD:C.h.map()',
      'TYPE_DECL:C -> METHOD:C.h',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:C.h.map():0 g -> METHOD:C.h.map()',
      'CALL:C.h:0 map -> METHOD:C.h',
    ]);
  });

  it('a field holding a function in an array element stays as it was: no METHOD, its call detached to $root', async () => {
    const file = await extract('class C {\n  x = [() => a()];\n  y = make();\n}\n', 'k.ts');
    expect(ids(file, 'METHOD')).toEqual([]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 a -> MODULE:$root',
      'CALL:$root:1 make -> MODULE:$root',
    ]);
  });

  it('a damaged field is not scanned: no METHOD; the same field intact gives one', async () => {
    const damaged = await extract('class D {\n  h: Map<, > = () => a();\n}\n', 'd.ts');
    expect(ids(damaged, 'METHOD')).toEqual([]);
    const intact = await extract('class D {\n  h: Map<string, number> = () => a();\n}\n', 'd.ts');
    expect(ids(intact, 'METHOD')).toEqual(['METHOD:D.h']);
    expect(callScopes(intact)).toEqual(['CALL:D.h:0 a -> METHOD:D.h']);
  });
});

// ── Shape z: JSX attributes ──
const JSX = [
  'export function App({ items }) {', // 1
  '  return (', // 2
  '    <ul onClick={() => track()}>', // 3: the arrow 3:17-3:30
  '      {items.map((i) => <li key={i} onMouseOver={function () { hover(i); }} />)}', // 4
  '      <b onClick={async () => { if (items) await save(); }} />', // 5: the arrow 5:18-5:58
  '    </ul>', // 6
  '  );', // 7
  '}', // 8
  'export const el = <a href="x" onClick={() => nav()} />;', // 9: the arrow 9:39-9:50
  '',
].join('\n');

describe('a JSX attribute function is a METHOD named by the attribute (decision 417, shape z)', () => {
  it("App.onClick and its repeat App.onClick:1; one in a callback is App.onMouseOver (T'); at module level el.onClick", async () => {
    const file = await extract(JSX, 'v.tsx');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:App',
        'METHOD:App.map()',
        'METHOD:App.onClick',
        'METHOD:App.onClick:1',
        'METHOD:App.onMouseOver',
        'METHOD:el.onClick',
      ].toSorted(),
    );
    expect(
      ['App.onClick', 'App.onMouseOver', 'App.onClick:1', 'el.onClick'].map((id) =>
        methodRow(file, `METHOD:${id}`),
      ),
    ).toEqual([
      'METHOD:App.onClick 3:17-3:30 name=onClick kind=lambda_named async=false exported=false inline=true',
      'METHOD:App.onMouseOver 4:49-4:74 name=onMouseOver kind=lambda_named async=false exported=false inline=true',
      'METHOD:App.onClick:1 5:18-5:58 name=onClick kind=lambda_named async=true exported=false inline=true',
      'METHOD:el.onClick 9:39-9:50 name=onClick kind=lambda_named async=false exported=false inline=true',
    ]);
    expect(methodDeclares(file)).toEqual(
      [
        'METHOD:App -> METHOD:App.map()',
        'METHOD:App -> METHOD:App.onClick',
        'METHOD:App -> METHOD:App.onClick:1',
        'METHOD:App.map() -> METHOD:App.onMouseOver',
        'MODULE:$root -> METHOD:App',
        'MODULE:$root -> METHOD:el.onClick',
      ].toSorted(),
    );
  });

  it("their calls are their own; the repeat's call shares the counter (I7)", async () => {
    const file = await extract(JSX, 'v.tsx');
    expect(callScopes(file)).toEqual(
      [
        'CALL:App:0 map -> METHOD:App',
        'CALL:App.onClick:0 track -> METHOD:App.onClick',
        'CALL:App.onClick:1 save -> METHOD:App.onClick:1',
        'CALL:App.onMouseOver:0 hover -> METHOD:App.onMouseOver',
        'CALL:el.onClick:0 nav -> METHOD:el.onClick',
      ].toSorted(),
    );
    expect(callRanges(file).filter((row) => row.startsWith('CALL:App.onClick'))).toEqual([
      'CALL:App.onClick:0 3:23-3:30 kind=call',
      'CALL:App.onClick:1 5:43-5:55 kind=await',
    ]);
  });

  it('their bodies get the statement tier', async () => {
    const file = await extract(JSX, 'v.tsx');
    expect(tierRows(file, 'App.onClick')).toEqual([
      'CONTROL_STRUCTURE:App.onClick:0 5:32-5:56',
      'METHOD_RETURN:App.onClick 3:17-3:30',
      'METHOD_RETURN:App.onClick:1 5:18-5:58',
      'RETURN:App.onClick:0 3:23-3:30',
      'STATEMENT:App.onClick:0 5:43-5:56',
    ]);
    expect(controlOf(file, 'CONTROL_STRUCTURE:App.onClick:0')).toEqual([
      'IF',
      'METHOD:App.onClick:1',
    ]);
  });
});

// ── Shape z: assignment values ──
const ASSIGN = [
  'const w: any = {};', // 1
  'w.onload = () => { if (w) start(); };', // 2: the arrow 2:11-2:36
  'exports.handler = async function (e) { return e; };', // 3: the function 3:18-3:50
  'function setup(el) {', // 4
  '  el.on.click = (ev) => react(ev);', // 5: the arrow 5:16-5:33
  '  this.cb = () => back();', // 6: the arrow 6:12-6:24
  '  el[k] = () => skip();', // 7: a computed target names nothing
  '  let t;', // 8
  '  t = () => tick();', // 9: the arrow 9:6-9:18
  '}', // 10
  'handler = () => h();', // 11: the arrow 11:10-11:19
  '',
].join('\n');

describe('an assigned function is a METHOD named by the assigned path (decision 417, shape z)', () => {
  it('w.onload, exports.handler, setup.el.on.click, setup.this.cb, setup.t and handler; el[k] gives none', async () => {
    const file = await extract(ASSIGN, 'a.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:exports.handler',
        'METHOD:handler',
        'METHOD:setup',
        'METHOD:setup.el.on.click',
        'METHOD:setup.t',
        'METHOD:setup.this.cb',
        'METHOD:w.onload',
      ].toSorted(),
    );
    expect(
      [
        'w.onload',
        'exports.handler',
        'setup.el.on.click',
        'setup.this.cb',
        'setup.t',
        'handler',
      ].map((id) => methodRow(file, `METHOD:${id}`)),
    ).toEqual([
      'METHOD:w.onload 2:11-2:36 name=onload kind=lambda_named async=false exported=false inline=true',
      'METHOD:exports.handler 3:18-3:50 name=handler kind=lambda_named async=true exported=false inline=true',
      'METHOD:setup.el.on.click 5:16-5:33 name=click kind=lambda_named async=false exported=false inline=true',
      'METHOD:setup.this.cb 6:12-6:24 name=cb kind=lambda_named async=false exported=false inline=true',
      'METHOD:setup.t 9:6-9:18 name=t kind=lambda_named async=false exported=false inline=true',
      'METHOD:handler 11:10-11:19 name=handler kind=lambda_named async=false exported=false inline=true',
    ]);
    expect(methodDeclares(file)).toEqual(
      [
        'METHOD:setup -> METHOD:setup.el.on.click',
        'METHOD:setup -> METHOD:setup.t',
        'METHOD:setup -> METHOD:setup.this.cb',
        'MODULE:$root -> METHOD:exports.handler',
        'MODULE:$root -> METHOD:handler',
        'MODULE:$root -> METHOD:setup',
        'MODULE:$root -> METHOD:w.onload',
      ].toSorted(),
    );
    expect(ids(file, 'PARAM')).toEqual(
      ['PARAM:exports.handler.e', 'PARAM:setup.el', 'PARAM:setup.el.on.click.ev'].toSorted(),
    );
  });

  it("their calls are their own; the computed target's call stays setup's", async () => {
    const file = await extract(ASSIGN, 'a.ts');
    expect(callScopes(file)).toEqual(
      [
        'CALL:handler:0 h -> METHOD:handler',
        'CALL:setup.el.on.click:0 react -> METHOD:setup.el.on.click',
        'CALL:setup.t:0 tick -> METHOD:setup.t',
        'CALL:setup.this.cb:0 back -> METHOD:setup.this.cb',
        'CALL:setup:0 skip -> METHOD:setup',
        'CALL:w.onload:0 start -> METHOD:w.onload',
      ].toSorted(),
    );
  });

  it('a module-level one gets the statement tier; one stored on an object or the module has a SYMBOL (514b)', async () => {
    const file = await extract(ASSIGN, 'a.ts');
    expect(tierRows(file, 'w.onload')).toEqual([
      'CONTROL_STRUCTURE:w.onload:0 2:19-2:34',
      'METHOD_RETURN:w.onload 2:11-2:36',
      'STATEMENT:w.onload:0 2:26-2:34',
    ]);
    expect(controlOf(file, 'CONTROL_STRUCTURE:w.onload:0')).toEqual(['IF', 'METHOD:w.onload']);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:exports.handler -> `a.ts`/exports.handler().',
      'METHOD:setup -> `a.ts`/setup().',
      'METHOD:w.onload -> `a.ts`/w.onload().',
    ]);
    expect(inlineDefines(file)).toEqual({
      inline: 6,
      defines: ['METHOD:w.onload', 'METHOD:exports.handler'],
    });
  });
});

// ── The call or `new` forming a module-level arrow's whole body ──
const ARROW_BODY = [
  'export const kids = (n) => n.xs.filter((x) => keep(x));', // 1: the callback 1:39-1:53
  'export const failed = (r) => r.checks.filter((c) => !ok(c)).map((c) => id(c));', // 2
  'export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));', // 3: 3:41-3:77
  'export const boot = () => (() => start())();', // 4: the IIFE's arrow 4:27-4:40
  '',
].join('\n');

describe("a callback or IIFE in a module-level arrow's call or `new` expression body is a METHOD (decision 416 by 417)", () => {
  it('kids.filter(), failed.filter() and failed.map(), delay.Promise() and boot.$iife', async () => {
    const file = await extract(ARROW_BODY, 'f.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:boot',
        'METHOD:boot.$iife',
        'METHOD:delay',
        'METHOD:delay.Promise()',
        'METHOD:failed',
        'METHOD:failed.filter()',
        'METHOD:failed.map()',
        'METHOD:kids',
        'METHOD:kids.filter()',
      ].toSorted(),
    );
    expect(
      ['kids.filter()', 'delay.Promise()', 'boot.$iife'].map((id) =>
        methodRow(file, `METHOD:${id}`),
      ),
    ).toEqual([
      'METHOD:kids.filter() 1:39-1:53 name=filter() kind=lambda async=false exported=false inline=true',
      'METHOD:delay.Promise() 3:41-3:77 name=Promise() kind=lambda async=false exported=false inline=true',
      'METHOD:boot.$iife 4:27-4:40 name=$iife kind=lambda async=false exported=false inline=true',
    ]);
    expect(methodDeclares(file)).toEqual(
      [
        'METHOD:boot -> METHOD:boot.$iife',
        'METHOD:delay -> METHOD:delay.Promise()',
        'METHOD:failed -> METHOD:failed.filter()',
        'METHOD:failed -> METHOD:failed.map()',
        'METHOD:kids -> METHOD:kids.filter()',
        'MODULE:$root -> METHOD:boot',
        'MODULE:$root -> METHOD:delay',
        'MODULE:$root -> METHOD:failed',
        'MODULE:$root -> METHOD:kids',
      ].toSorted(),
    );
  });

  it("the callbacks' calls leave the outer arrow; pre-order puts `.map` before `.filter`", async () => {
    const file = await extract(ARROW_BODY, 'f.ts');
    expect(callScopes(file)).toEqual(
      [
        'CALL:boot.$iife:0 start -> METHOD:boot.$iife',
        'CALL:delay.Promise():0 setTimeout -> METHOD:delay.Promise()',
        'CALL:delay:0 Promise -> METHOD:delay',
        'CALL:failed.filter():0 ok -> METHOD:failed.filter()',
        'CALL:failed.map():0 id -> METHOD:failed.map()',
        'CALL:failed:0 map -> METHOD:failed',
        'CALL:failed:1 filter -> METHOD:failed',
        'CALL:kids.filter():0 keep -> METHOD:kids.filter()',
        'CALL:kids:0 filter -> METHOD:kids',
      ].toSorted(),
    );
    expect(tierRows(file, 'kids.filter()')).toEqual([
      'METHOD_RETURN:kids.filter() 1:39-1:53',
      'RETURN:kids.filter():0 1:46-1:53',
    ]);
  });
});

describe('what stays as it was, and determinism (decision 417)', () => {
  // Decision 417 names a class field's function; an enum member's value is none (sabotage of sprint NET-2b,
  // which has the walker read the members of C#'s other types as a class's).
  it("an enum member's value declares no METHOD", async () => {
    const file = await extract('enum E { A = f(() => a()) }\nclass C { b = f(() => c()); }\n');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.b.f()']);
  });

  // Decision 444 (sprint 11D) reverses A3 for JavaScript: TypeScript's answer for the same source.
  // A JavaScript class field is a field_definition named by `property` (TypeScript:
  // public_field_definition, `name`); its function is METHOD C.h all the same.
  it('JavaScript as TypeScript (decision 444): a returned arrow and a class field arrow in a .js file are METHODs', async () => {
    const file = await extract(
      'class C { h = () => a(); }\nfunction f() { return () => b(); }\n',
      'j.js',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.h', 'METHOD:f', 'METHOD:f.$return']);
    expect(callScopes(file)).toEqual([
      'CALL:C.h:0 a -> METHOD:C.h',
      'CALL:f.$return:0 b -> METHOD:f.$return',
    ]);
    expect(methodDeclares(file)).toEqual([
      'METHOD:f -> METHOD:f.$return',
      'MODULE:$root -> METHOD:f',
      'TYPE_DECL:C -> METHOD:C.h',
    ]);
  });

  it('extracting twice gives byte-identical nodes, edges and ref sites', async () => {
    for (const [source, path] of [
      [RET, 'r.ts'],
      [FIELD, 'c.ts'],
      [JSX, 'v.tsx'],
      [ASSIGN, 'a.ts'],
    ] as const) {
      const one = await extract(source, path);
      const two = await extract(source, path);
      expect(JSON.stringify(two.nodes)).toBe(JSON.stringify(one.nodes));
      expect(JSON.stringify(two.edges)).toBe(JSON.stringify(one.edges));
      expect(JSON.stringify(two.refSites)).toBe(JSON.stringify(one.refSites));
    }
  });

  it('no inline METHOD of the returned, JSX and arrow-body samples defines a SYMBOL (decision 399)', async () => {
    const counts: { inline: number; defines: string[] }[] = [];
    for (const [source, path] of [
      [RET, 'r.ts'],
      [JSX, 'v.tsx'],
      [ARROW_BODY, 'f.ts'],
    ] as const) {
      counts.push(inlineDefines(await extract(source, path)));
    }
    expect(counts).toEqual([
      { inline: 7, defines: [] },
      { inline: 5, defines: [] },
      { inline: 5, defines: [] },
    ]);
  });
});

// ── Review round one (decision 417): the rules above, on shapes the samples above do not hold. ──

// Every `return` counts, wherever it stands in the returner's body (decision 417: "a returned
// function"), and the returner may be an inline METHOD itself (`$return` is anchored at its
// returner's own id path). Line 2's arrow 2:18-2:27 (a() 2:24-2:27); line 3's 3:15-3:24 (b()
// 3:21-3:24); line 5's 5:25-5:34 (c() 5:31-5:34), returned by the A1 member o.m.
const RET2 = [
  'function g(x) {', // 1
  '  if (x) { return () => a(); }', // 2
  '  try { return () => b(); } finally {}', // 3
  '}', // 4
  'const o = { m() { return () => c(); } };', // 5
  '',
].join('\n');

describe('a returned function in a nested statement, or returned by an inline METHOD (decision 417, shape e)', () => {
  it('a return in an `if` block and in a `try` block are g.$return and g.$return:1; o.m returns o.m.$return', async () => {
    const file = await extract(RET2, 'r2.ts');
    expect(ids(file, 'METHOD').filter((id) => id.includes('$return'))).toEqual(
      ['METHOD:g.$return', 'METHOD:g.$return:1', 'METHOD:o.m.$return'].toSorted(),
    );
    expect(
      ['g.$return', 'g.$return:1', 'o.m.$return'].map((id) => methodRow(file, `METHOD:${id}`)),
    ).toEqual([
      'METHOD:g.$return 2:18-2:27 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:g.$return:1 3:15-3:24 name=$return kind=lambda async=false exported=false inline=true',
      'METHOD:o.m.$return 5:25-5:34 name=$return kind=lambda async=false exported=false inline=true',
    ]);
    expect(methodDeclares(file).filter((e) => e.includes('$return'))).toEqual(
      [
        'METHOD:g -> METHOD:g.$return',
        'METHOD:g -> METHOD:g.$return:1',
        'METHOD:o.m -> METHOD:o.m.$return',
      ].toSorted(),
    );
    expect(callScopes(file)).toEqual(
      [
        'CALL:g.$return:0 a -> METHOD:g.$return',
        'CALL:g.$return:1 b -> METHOD:g.$return:1',
        'CALL:o.m.$return:0 c -> METHOD:o.m.$return',
      ].toSorted(),
    );
  });
});

// A1 reads a value through parentheses, `as` and `satisfies` (decision 415); a class field's and an
// assignment's value are read the same way. Line 2's arrow 2:7-2:31 (inside the parentheses), line
// 3's 3:7-3:16; a.ts line 2's 2:7-2:16. A field METHOD's signature is its name and the function's
// parameter list, annotations kept (as a const arrow's, typescript-decl.test.ts `named(n: number)`).
describe('a class field or assignment value read through parentheses, `as` and `satisfies` (decision 417, shapes f and z)', () => {
  it('C.k (as) and C.s (satisfies), ranged over the function inside the parentheses', async () => {
    const file = await extract(
      [
        'class C {',
        '  k = (async (n: number) => a()) as F;',
        '  s = (() => b()) satisfies G;',
        '}',
        '',
      ].join('\n'),
      'p.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.k', 'METHOD:C.s']);
    expect(['C.k', 'C.s'].map((id) => methodRow(file, `METHOD:${id}`))).toEqual([
      'METHOD:C.k 2:7-2:31 name=k kind=lambda_named async=true exported=false inline=true',
      'METHOD:C.s 3:7-3:16 name=s kind=lambda_named async=false exported=false inline=true',
    ]);
    expect([methodShape(file, 'METHOD:C.k'), methodShape(file, 'METHOD:C.s')]).toEqual([
      ['k(n: number)', 1, 'ready'],
      ['s()', 0, 'ready'],
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:C.k.n']);
    expect(callScopes(file)).toEqual(['CALL:C.k:0 a -> METHOD:C.k', 'CALL:C.s:0 b -> METHOD:C.s']);
  });

  it('w.p from a parenthesised assigned arrow', async () => {
    const file = await extract('const w: any = {};\nw.p = (() => d());\n', 'a.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:w.p']);
    expect(methodRow(file, 'METHOD:w.p')).toBe(
      'METHOD:w.p 2:7-2:16 name=p kind=lambda_named async=false exported=false inline=true',
    );
    expect(callScopes(file)).toEqual(['CALL:w.p:0 d -> METHOD:w.p']);
  });
});

// The damaged-statement skip (decisions 95, 215, 415) holds for every A2b shape: the
// statement holding the function (a statement of a block, else the module-level statement) reports a
// syntax error (here a MISSING type argument in `Map<, >`), so nothing in it is declared. The skip is
// per statement (inline-members.test.ts), so the damage sits in the same statement each time; the
// intact twin, `Map<string, number>`, gives the METHOD.
describe('a damaged statement declares no returned, JSX attribute or assigned METHOD (decision 417)', () => {
  it('a returned arrow with a damaged parameter annotation', async () => {
    const damaged = await extract('function f() { return (z: Map<, >) => a(); }\n', 'd.ts');
    expect(ids(damaged, 'METHOD')).toEqual(['METHOD:f']);
    const intact = await extract(
      'function f() { return (z: Map<string, number>) => a(); }\n',
      'd.ts',
    );
    expect(ids(intact, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.$return']);
  });

  it('a JSX attribute arrow in a function and at module level', async () => {
    const inFn = await extract(
      'function A() { return <b onClick={(z: Map<, >) => a()} />; }\n',
      'd.tsx',
    );
    expect(ids(inFn, 'METHOD')).toEqual(['METHOD:A']);
    const inFnIntact = await extract(
      'function A() { return <b onClick={(z: Map<string, number>) => a()} />; }\n',
      'd.tsx',
    );
    expect(ids(inFnIntact, 'METHOD')).toEqual(['METHOD:A', 'METHOD:A.onClick']);
    const top = await extract('const el: Map<, > = <a onClick={() => n()} />;\n', 'e.tsx');
    expect(ids(top, 'METHOD')).toEqual([]);
    const topIntact = await extract(
      'const el: Map<string, number> = <a onClick={() => n()} />;\n',
      'e.tsx',
    );
    expect(ids(topIntact, 'METHOD')).toEqual(['METHOD:el.onClick']);
  });

  it('a module-level assigned arrow with a damaged parameter annotation', async () => {
    const damaged = await extract('const w: any = {};\nw.x = (z: Map<, >) => y();\n', 'd.ts');
    expect(ids(damaged, 'METHOD')).toEqual([]);
    const intact = await extract(
      'const w: any = {};\nw.x = (z: Map<string, number>) => y();\n',
      'd.ts',
    );
    expect(ids(intact, 'METHOD')).toEqual(['METHOD:w.x']);
  });
});

// The assigned path's other segments come after the anchor where it stands (decision 415: container
// scope, anchor, enclosing keys, then the member): line 1 is anchored at the declarator `h`
// (through the parentheses), line 2 at the enclosing call `init()` (the arrow is no argument: the
// argument is the assignment), and line 3 stands in the A1 member o.m with no anchor (the anchor
// resets at a function boundary). Arrows 1:25-1:34, 2:12-2:21, 3:32-3:41.
const ASSIGN2 = [
  'const h = (el.on.click = () => r());', // 1
  'init(w.cb = () => s());', // 2
  'const o = { m() { el.on.click = () => t(); } };', // 3
  '',
].join('\n');

describe('an assigned function in an anchored context (decision 417, shape z)', () => {
  it('h.el.on.click, init().w.cb and o.m.el.on.click: the anchor, then the path', async () => {
    const file = await extract(ASSIGN2, 'a2.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:h.el.on.click',
        'METHOD:init().w.cb',
        'METHOD:o.m',
        'METHOD:o.m.el.on.click',
      ].toSorted(),
    );
    expect(
      ['h.el.on.click', 'init().w.cb', 'o.m.el.on.click'].map((id) =>
        methodRow(file, `METHOD:${id}`),
      ),
    ).toEqual([
      'METHOD:h.el.on.click 1:25-1:34 name=click kind=lambda_named async=false exported=false inline=true',
      'METHOD:init().w.cb 2:12-2:21 name=cb kind=lambda_named async=false exported=false inline=true',
      'METHOD:o.m.el.on.click 3:32-3:41 name=click kind=lambda_named async=false exported=false inline=true',
    ]);
    expect(methodDeclares(file).filter((e) => !e.endsWith('-> METHOD:o.m'))).toEqual(
      [
        'METHOD:o.m -> METHOD:o.m.el.on.click',
        'MODULE:$root -> METHOD:h.el.on.click',
        'MODULE:$root -> METHOD:init().w.cb',
      ].toSorted(),
    );
    expect(callScopes(file).filter((row) => !row.startsWith('CALL:$root'))).toEqual(
      [
        'CALL:h.el.on.click:0 r -> METHOD:h.el.on.click',
        'CALL:init().w.cb:0 s -> METHOD:init().w.cb',
        'CALL:o.m.el.on.click:0 t -> METHOD:o.m.el.on.click',
      ].toSorted(),
    );
  });
});

// ── Sabotage survivors (BMO-238, sprint 10C): post-implementation tests, written after PR 110's A2b
// code, for mutants of typescript.ts's slot rules that no test killed. Each pins a rule decision
// 417's contract text states (05-contracts.yaml, C-EXTRACT, decision 417): a returned function goes
// through parentheses and both ANSWER arms of `?:` (so not the condition, and not `as` or
// `satisfies`); an arrow's expression body is returned, so its `?:` arms are too; a `return` inside
// an inline function the walk entered belongs to that function; an assigned function needs a path
// of plain names (`this` included; decision 416's "plain" excludes `#` names, and a computed or call
// segment is no name); an object literal a class field holds names its members under the field.
// Expected values derived by hand from that text; ranges are 1-based lines, 0-based columns. ──

/** A CALL row from `callScopes` without its id: `"<callee_name> -> <IN_SCOPE target>"`. */
const calleeOwner = (row: string): string => row.slice(row.indexOf(' ') + 1);

// A field's object member is its pair (decision 415), so C.#all.db ranges from its key, 2:11-2:29.
const SAB_PRIVATE_FIELD = ['export class C {', '  #all = { db: () => { s(); } };', '}', ''].join(
  '\n',
);
// The condition's arrow 2:10-2:24, the answer arm's 2:28-2:42.
const SAB_CONDITION = [
  'export function g(c) {',
  '  return (() => { r(); }) ? () => { s(); } : null;',
  '}',
  '',
].join('\n');
const SAB_RETURN_AS = [
  'export function mk() {',
  '  return (() => { r(); }) as Handler;',
  '}',
  'export function mk2() {',
  '  return (() => { s(); }) satisfies Handler;',
  '}',
  '',
].join('\n');
const SAB_PATH = [
  'export class K {',
  '  #p: unknown;',
  '  m(el, k) {',
  '    this.#p = () => { r(); };',
  '    el[k].on = () => { s(); };',
  '    get().cb = () => { t(); };',
  '  }',
  '}',
  '',
].join('\n');
const SAB_ENTERED = [
  'export function g() {',
  '  const xs = [() => { return () => { r(); }; }];',
  '  return xs;',
  '}',
  '',
].join('\n');
// The arms 1:31-1:45 and 1:48-1:62 of an unparenthesised `?:` expression body.
const SAB_BODY_TERNARY = 'export const pick = (c) => c ? () => { a(); } : () => { b(); };\n';

describe("sabotage survivors: typescript.ts's decision 417 slot rules (BMO-238)", () => {
  it("a `#` field's object members are named under the field: C.#all.db", async () => {
    const file = await extract(SAB_PRIVATE_FIELD, 's1.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.#all.db']);
    expect(methodRow(file, 'METHOD:C.#all.db')).toBe(
      'METHOD:C.#all.db 2:11-2:29 name=db kind=lambda_named async=false exported=false inline=true',
    );
    expect(callScopes(file)).toEqual(['CALL:C.#all.db:0 s -> METHOD:C.#all.db']);
  });

  it("a function in a returned `?:`'s condition is no answer arm: it stays g's, the arm is g.$return", async () => {
    const file = await extract(SAB_CONDITION, 's2.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:g', 'METHOD:g.$return']);
    expect(methodRow(file, 'METHOD:g.$return')).toBe(
      'METHOD:g.$return 2:28-2:42 name=$return kind=lambda async=false exported=false inline=true',
    );
    expect(callScopes(file)).toEqual(
      ['CALL:g.$return:0 s -> METHOD:g.$return', 'CALL:g:0 r -> METHOD:g'].toSorted(),
    );
  });

  it("a function returned through `as` or `satisfies` is no returned function: its calls stay the returner's", async () => {
    const file = await extract(SAB_RETURN_AS, 's3.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:mk', 'METHOD:mk2']);
    expect(callScopes(file)).toEqual(
      ['CALL:mk2:0 s -> METHOD:mk2', 'CALL:mk:0 r -> METHOD:mk'].toSorted(),
    );
  });

  // BMO-263 (decision 516): `this.#p` names a member of the class, as `this.p` does.
  it('an assignment target that is no path of names (el[k].on, get().cb) gives no METHOD; this.#p does', async () => {
    const file = await extract(SAB_PATH, 's4.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:K.m', 'METHOD:K.m.this.#p']);
    expect(callScopes(file).map(calleeOwner).toSorted()).toEqual([
      'get -> METHOD:K.m',
      'r -> METHOD:K.m.this.#p',
      's -> METHOD:K.m',
      't -> METHOD:K.m',
    ]);
  });

  it("a return inside an array element's arrow is that arrow's, not g's: no g.$return", async () => {
    const file = await extract(SAB_ENTERED, 's5.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:g']);
    expect(callScopes(file)).toEqual(['CALL:g:0 r -> METHOD:g']);
  });

  it("an unparenthesised `?:` expression body's arms are pick.$return and pick.$return:1", async () => {
    const file = await extract(SAB_BODY_TERNARY, 's6.ts');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:pick',
      'METHOD:pick.$return',
      'METHOD:pick.$return:1',
    ]);
    expect(['pick.$return', 'pick.$return:1'].map((id) => methodRow(file, `METHOD:${id}`))).toEqual(
      [
        'METHOD:pick.$return 1:31-1:45 name=$return kind=lambda async=false exported=false inline=true',
        'METHOD:pick.$return:1 1:48-1:62 name=$return kind=lambda async=false exported=false inline=true',
      ],
    );
    expect(callScopes(file)).toEqual([
      'CALL:pick.$return:0 a -> METHOD:pick.$return',
      'CALL:pick.$return:1 b -> METHOD:pick.$return:1',
    ]);
  });
});

// ── Sabotage survivor (BMO-238, sprint 10C): a post-implementation test for walk.ts. Inside a
// function, T' keeps a callback's body on the function's scope, so a callback in a callback is
// outer.forEach() (decision 416); a function it returns is `<returner>.$return` (decision 417),
// anchored at that returner's own id and DECLARED by it, never at the outer callback's. ──
const SAB_NESTED_RETURN = [
  'export function outer(xs) {',
  '  xs.map((x) => {',
  '    x.ys.forEach((y) => {',
  '      return () => { r(); };',
  '    });',
  '  });',
  '}',
  '',
].join('\n');

// A module-level arrow's expression body is scanned in the second phase (decisions 415 and 416,
// "after every phase-1 id, so no existing Pass A id ... moves; a repeat takes the next ordinal";
// decision 417 sends the body's IIFEs through 416). A value and an interface may share a name, so
// the interface's method signature (phase 1) keeps METHOD:boot.$iife and the IIFE takes :1; repeats
// share one CALL counter (I7).
const SAB_PHASE_TWO = [
  'export const boot = () => (() => { r(); })();',
  'export interface boot {',
  '  $iife(): void;',
  '}',
  '',
].join('\n');

/** `"<id> line <start line> kind=<kind>"` of one METHOD. */
function methodLineKind(file: ExtractedFile, bareId: string): string | undefined {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  return n && `${bareId} line ${String(n.range.startRow + 1)} kind=${String(n.properties.kind)}`;
}

describe("sabotage survivor: walk.ts's returned-function anchor under T' and second-phase ids (BMO-238)", () => {
  it("a callback's returned function in a callback is outer.forEach().$return, not outer.map().$return", async () => {
    const file = await extract(SAB_NESTED_RETURN, 's7.ts');
    expect(ids(file, 'METHOD')).toEqual(
      [
        'METHOD:outer',
        'METHOD:outer.forEach()',
        'METHOD:outer.forEach().$return',
        'METHOD:outer.map()',
      ].toSorted(),
    );
    expect(methodDeclares(file).filter((e) => e.endsWith('$return'))).toEqual([
      'METHOD:outer.forEach() -> METHOD:outer.forEach().$return',
    ]);
    expect(callScopes(file)).toEqual(
      [
        'CALL:outer.forEach().$return:0 r -> METHOD:outer.forEach().$return',
        'CALL:outer.map():0 forEach -> METHOD:outer.map()',
        'CALL:outer:0 map -> METHOD:outer',
      ].toSorted(),
    );
  });
  it("an expression body's IIFE is declared in the second phase: the interface keeps boot.$iife, the IIFE is boot.$iife:1", async () => {
    const file = await extract(SAB_PHASE_TWO, 's8.ts');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:boot',
      'METHOD:boot.$iife',
      'METHOD:boot.$iife:1',
    ]);
    expect(
      ['boot.$iife', 'boot.$iife:1'].map((id) => methodLineKind(file, `METHOD:${id}`)),
    ).toEqual(['METHOD:boot.$iife line 3 kind=method', 'METHOD:boot.$iife:1 line 1 kind=lambda']);
    expect(callScopes(file)).toEqual(['CALL:boot.$iife:0 r -> METHOD:boot.$iife:1']);
  });
});
