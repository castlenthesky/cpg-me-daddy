// TypeScript and TSX call sites (U6b.2a part 1, sprint 88a; controller decisions 224 and 227), through
// the Extractor on real trees: the CALL nodes, their IN_SCOPE edges, the call, receiver and base ref
// sites, and what gives none. Expected values were written by hand from:
// - decision 224(a): a CALL per call (`f()`), `new` (`new F()`, `new F`), decorator (`@d`, `@d()`)
//   and await of a call (`await f()`: one CALL of kind await, ranged over the whole await expression;
//   `await new P()` is the `new`, `await (f())` and `await p` give no await). Its properties are
//   callee_name, receiver_text (a member call's object as written), args_count, kind and status
//   ready. IN_SCOPE to the enclosing METHOD, else the MODULE. Ref sites as Python makes them
//   (pass-b.ts): one `call` site at the last callee segment (I20) with the callee's name chain;
//   `receiver` and `receiver-type` sites at the chain's last receiver token, declined
//   receiver-unknown (I12); computedReceiver and no receiver sites for a receiver that is no name
//   chain. A class's `extends` names are `base` sites, `<TYPE_DECL id>#base<k>`, after its
//   decorators; `implements`, an interface's `extends`, an expression and every base of a damaged
//   header give none. No CALLS edge and no SYMBOL from a TypeScript call (LanguageAdapter
//   .writesCallEdges false: every call site is the resolver's, sprint 88b); Python's unchanged.
// - decision 224(b), typescript.ts classifyExpression and classifyCall: an optional call is the call
//   (`a?.b()` is b on a); a tagged template is a call of its tag, its args the template and each
//   substitution; `super(x)` a bare call of `super`; `this.m()`, `super.m()`, `this.#m()` member calls
//   whose chain starts with the keyword; `!` is read through; a callee that is no name (`a[0]()`,
//   `f()()`) gives no CALL and is descended; `import()` is no CALL, `require()` is one; a
//   JSX element is no CALL; a type never holds one. An arrow, function expression or object method is
//   inline (its calls are the enclosing region's; a class field's arrow body is read as Python's
//   class-level lambda, its sites `$root`'s); a nested named declaration (a function, a class, a const
//   bound to a function) is not walked from its enclosing region (decision 92); since N1 (decisions 339,
//   339b) one Pass A declares is a region of its own (nested-calls.test.ts). Parameters (defaults,
//   decorators) and class heritage are not walked.
// - Pass B's regions (pass-b.ts; decisions 92, 133): CALL ids `<METHOD scope or $root>:<n>` counted in
//   pre-order per region; Pass B's inputs in source order, a class's decorators before its base
//   sites, its body after; a declaration's decorators (a class field's included) before its value. A
//   class-level site's scope is the TYPE_DECL's id, a site in a METHOD body the METHOD's id, else
//   `$root`.
// - Sprint 88a2 (U6b.2a part 2): controller decisions 232 and 234 (a call site whose FIRST name part a
//   binding of an enclosing function, block, loop or catch scope may bind is `boundLocally`, set when
//   unsure; a base site never is; Python's bare-name rule unchanged) and 224(c) (sparse REACHING_DEF:
//   a bare identifier argument from its METHOD's PARAM or the last module `const` before the region,
//   unless any binding or write of the name anywhere in the region shadows it), as typescript.ts's
//   functionScope, localBindings and outsideBodyBindings and pass-b.ts's walkCalls specify them.
// Ranges are 1-based lines and 0-based UTF-16 columns (ladder README), counted from each source.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ExtractOutcome } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';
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

/** Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function outcomeOf(source: string, path: string): Promise<ExtractOutcome> {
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
    });
  } finally {
    parsed.handle.release();
  }
}

async function extract(source: string, path = 'main.ts'): Promise<ExtractedFile> {
  const outcome = await outcomeOf(source, path);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return withoutUses(outcome.file);
}

/** An id without its `file:<path>:` prefix. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

/**
 * Each CALL as `<scope>:<n> <kind> <callee_name>[ recv=<receiver_text>] args=<args_count> <range> ->
 * <its IN_SCOPE target>`, in the file's node order. Throws when a CALL's status is not `ready`, it has
 * a property beyond C-SCHEMA's five, or it has no IN_SCOPE edge or more than one.
 */
function calls(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const p = n.properties;
      const extra = Object.keys(p).filter(
        (k) =>
          ![
            'file',
            'revision_id',
            'callee_name',
            'receiver_text',
            'args_count',
            'kind',
            'status',
          ].includes(k),
      );
      if (p.status !== 'ready' || extra.length > 0) {
        throw new Error(`${n.id}: status ${String(p.status)}, extra ${extra.join(',')}`);
      }
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      const recv = p.receiver_text === undefined ? '' : ` recv=${String(p.receiver_text)}`;
      return `${bare(file, n.id).slice('CALL:'.length)} ${String(p.kind)} ${String(p.callee_name)}${recv} args=${String(p.args_count)} ${formatRange(n.range)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    });
}

/**
 * Each ref site but the import ones, in the file's order: `<id> <kind> <nameParts joined by .>
 * @<line>:<column> <scope>`, then ` computed`, ` declined=<reason>`, ` local` for the flags it carries.
 * Its nodeId is its id without `#...`; throws otherwise.
 */
function sites(file: ExtractedFile): string[] {
  return file.refSites
    .filter((s) => s.kind !== 'import')
    .map((s) => {
      if (s.nodeId !== s.id.replace(/#.*$/, '') || s.filePath !== file.path) {
        throw new Error(`${s.id}: nodeId ${s.nodeId}, filePath ${s.filePath}`);
      }
      const flags = [
        s.computedReceiver === true ? ' computed' : '',
        s.declined !== undefined ? ` declined=${s.declined}` : '',
        s.boundLocally === true ? ' local' : '',
      ].join('');
      return `${bare(file, s.id)} ${s.kind} ${s.nameParts.join('.')} @${String(s.position.row + 1)}:${String(s.position.column)} ${bare(file, s.scope)}${flags}`;
    });
}

/** The file's CALL ids without `file:<path>:`, in node order. */
const callIds = (file: ExtractedFile): string[] =>
  file.nodes.filter((n) => n.label === 'CALL').map((n) => bare(file, n.id));

/** A call site, then its receiver and receiver-type sites (declined receiver-unknown). */
const withReceiver = (call: string, recv: string): string[] => {
  const [id = '', , , , scope = ''] = call.split(' ');
  return [
    call,
    `${id}#recv receiver ${recv} ${scope} declined=receiver-unknown`,
    `${id}#type receiver-type ${recv} ${scope} declined=receiver-unknown`,
  ];
};

describe('call kinds (decision 224(a))', () => {
  it('call, new with and without arguments, await of a call; await of anything else is not the kind', async () => {
    const file = await extract(
      [
        'async function f() {',
        '  g(1, 2);',
        '  new Foo(a);',
        '  new Bar;',
        '  await h(x(), y);',
        '  await new P();',
        '  await (k());',
        '  await p;',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      'f:0 call g args=2 2:2-2:9 -> METHOD:f',
      'f:1 new Foo args=1 3:2-3:12 -> METHOD:f',
      'f:2 new Bar args=0 4:2-4:9 -> METHOD:f',
      // One CALL for the awaited call, over the whole await expression; its arguments are walked.
      'f:3 await h args=2 5:2-5:17 -> METHOD:f',
      'f:4 call x args=0 5:10-5:13 -> METHOD:f',
      'f:5 new P args=0 6:8-6:15 -> METHOD:f',
      'f:6 call k args=0 7:9-7:12 -> METHOD:f',
    ]);
    expect(sites(file)).toEqual([
      'CALL:f:0 call g @2:2 METHOD:f',
      'CALL:f:1 call Foo @3:6 METHOD:f',
      'CALL:f:2 call Bar @4:6 METHOD:f',
      'CALL:f:3 call h @5:8 METHOD:f',
      'CALL:f:4 call x @5:10 METHOD:f',
      'CALL:f:5 call P @6:12 METHOD:f',
      'CALL:f:6 call k @7:9 METHOD:f',
    ]);
  });

  it('await of a tagged template is no await of a call: the tag call is its own CALL of kind call (decision 346b)', async () => {
    const source = [
      'async function g(o: any, t: any, x: any) {',
      '  await t`a${x}`;',
      '  await o.sql`q`;',
      '  const s = await o.sql`q`.then(t);',
      '}',
      '',
    ].join('\n');
    const file = await extract(source);
    // tsc reads a TaggedTemplateExpression, which is no CallExpression, so these awaits wrap no call:
    // each tag call is a CALL of kind call over its own range (tools/ts-tier-oracle.mjs's rule, tsc
    // 5.9.3). A call on a tagged template is still an awaited call.
    expect(calls(file)).toEqual([
      'g:0 call t args=2 2:8-2:16 -> METHOD:g',
      'g:1 call sql recv=o args=1 3:8-3:16 -> METHOD:g',
      'g:2 await then recv=o.sql`q` args=1 4:12-4:34 -> METHOD:g',
      'g:3 call sql recv=o args=1 4:18-4:26 -> METHOD:g',
    ]);
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:g:0 call t @2:8 METHOD:g local',
      'CALL:g:1 call o.sql @3:10 METHOD:g local',
      'CALL:g:2 call then @4:27 METHOD:g computed',
      'CALL:g:3 call o.sql @4:20 METHOD:g local',
    ]);
    expect(calls(await extract(source, 'main.tsx'))).toEqual(calls(file));
  });

  it('decorators: a class (before or after `export`), a field, a method; not a parameter', async () => {
    const file = await extract(
      [
        '@Component({ v: make() })',
        'export class Card extends Base {',
        '  @Input() name = init();',
        '  @Output',
        '  changed = new Emitter();',
        '  @log() render() {',
        '    draw();',
        '  }',
        '  constructor(@Inject(T) private x: X = dflt()) {}',
        '}',
        '@sealed class Plain {}',
        'export @d.e class Inner {}',
        'boot();',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      // The whole decorator, `@` included; its arguments walked after it.
      '$root:0 decorator Component args=1 1:0-1:25 -> MODULE:$root',
      '$root:1 call make args=0 1:16-1:22 -> MODULE:$root',
      // A field's decorator before its initializer.
      '$root:2 decorator Input args=0 3:2-3:10 -> MODULE:$root',
      '$root:3 call init args=0 3:18-3:24 -> MODULE:$root',
      // A decorator with no call: args 0.
      '$root:4 decorator Output args=0 4:2-4:9 -> MODULE:$root',
      '$root:5 new Emitter args=0 5:12-5:25 -> MODULE:$root',
      '$root:6 decorator log args=0 6:2-6:8 -> MODULE:$root',
      'Card.render:0 call draw args=0 7:4-7:10 -> METHOD:Card.render',
      // The constructor's default is its call (loop 13 decision 622); its parameter's decorator is not walked (a gap row).
      'Card.constructor:0 call dflt args=0 9:40-9:46 -> METHOD:Card.constructor',
      '$root:7 decorator sealed args=0 11:0-11:7 -> MODULE:$root',
      '$root:8 decorator e recv=d args=0 12:7-12:11 -> MODULE:$root',
      '$root:9 call boot args=0 13:0-13:6 -> MODULE:$root',
    ]);
    expect(sites(file)).toEqual([
      'CALL:$root:0 call Component @1:1 $root',
      'CALL:$root:1 call make @1:16 $root',
      'TYPE_DECL:Card#base0 base Base @2:26 $root',
      'CALL:$root:2 call Input @3:3 TYPE_DECL:Card',
      'CALL:$root:3 call init @3:18 TYPE_DECL:Card',
      'CALL:$root:4 call Output @4:3 TYPE_DECL:Card',
      'CALL:$root:5 call Emitter @5:16 TYPE_DECL:Card',
      'CALL:$root:6 call log @6:3 TYPE_DECL:Card',
      'CALL:Card.render:0 call draw @7:4 METHOD:Card.render',
      'CALL:Card.constructor:0 call dflt @9:40 METHOD:Card.constructor',
      'CALL:$root:7 call sealed @11:1 $root',
      ...withReceiver('CALL:$root:8 call d.e @12:10 $root', 'd @12:8'),
      'CALL:$root:9 call boot @13:0 $root',
    ]);
  });
});

describe('callees (decision 224(b))', () => {
  const SOURCE = [
    'function m() {',
    '  a?.b();',
    '  a?.();',
    '  a.b?.c();',
    '  a!.b();',
    '  f!();',
    '  f().g();',
    '  a[0].h();',
    '  (a as T).i();',
    '  a[0]();',
    '  f2()();',
    '  (a.b)();',
    "  a['m']();",
    '  tag`x${y()}z`;',
    "  import('m');",
    "  require('m');",
    '  f(a, ...xs, /* c */ b);',
    '}',
    '',
  ].join('\n');

  it('a name or a member call gives a CALL; a callee that is no name gives none and is descended', async () => {
    expect(calls(await extract(SOURCE))).toEqual([
      // An optional call is the call: b on a, a bare a, c on a.b.
      'm:0 call b recv=a args=0 2:2-2:8 -> METHOD:m',
      'm:1 call a args=0 3:2-3:7 -> METHOD:m',
      'm:2 call c recv=a.b args=0 4:2-4:10 -> METHOD:m',
      // `!` read through; the receiver text is the object as written.
      'm:3 call b recv=a! args=0 5:2-5:8 -> METHOD:m',
      'm:4 call f args=0 6:2-6:6 -> METHOD:m',
      // A receiver that is no name chain is still a member call; the call inside it is its own.
      'm:5 call g recv=f() args=0 7:2-7:9 -> METHOD:m',
      'm:6 call f args=0 7:2-7:5 -> METHOD:m',
      'm:7 call h recv=a[0] args=0 8:2-8:10 -> METHOD:m',
      'm:8 call i recv=(a as T) args=0 9:2-9:14 -> METHOD:m',
      // a[0]() gives nothing; f2()() only its inner call; a['m']() nothing.
      'm:9 call f2 args=0 11:2-11:6 -> METHOD:m',
      // (a.b)() calls b on a (loop 13 decision 628; ECMA-262 13.2.9.2).
      'm:10 call b recv=a args=0 12:2-12:9 -> METHOD:m',
      // A tagged template calls its tag: the template and its one substitution are its args.
      'm:11 call tag args=2 14:2-14:15 -> METHOD:m',
      'm:12 call y args=0 14:9-14:12 -> METHOD:m',
      // import('m') is no CALL (no callee name); require('m') is one.
      'm:13 call require args=1 16:2-16:14 -> METHOD:m',
      // A comment is no argument; a spread is one.
      'm:14 call f args=3 17:2-17:24 -> METHOD:m',
    ]);
  });

  it('the call site is at the last callee segment; a name chain receiver gets declined receiver sites (I12, I20)', async () => {
    expect(sites(await extract(SOURCE))).toEqual([
      ...withReceiver('CALL:m:0 call a.b @2:5 METHOD:m', 'a @2:2'),
      'CALL:m:1 call a @3:2 METHOD:m',
      ...withReceiver('CALL:m:2 call a.b.c @4:7 METHOD:m', 'a.b @4:4'),
      ...withReceiver('CALL:m:3 call a.b @5:5 METHOD:m', 'a @5:2'),
      'CALL:m:4 call f @6:2 METHOD:m',
      // A computed receiver: the method's name alone, no receiver site.
      'CALL:m:5 call g @7:6 METHOD:m computed',
      'CALL:m:6 call f @7:2 METHOD:m',
      'CALL:m:7 call h @8:7 METHOD:m computed',
      'CALL:m:8 call i @9:11 METHOD:m computed',
      'CALL:m:9 call f2 @11:2 METHOD:m',
      ...withReceiver('CALL:m:10 call a.b @12:5 METHOD:m', 'a @12:3'),
      'CALL:m:11 call tag @14:2 METHOD:m',
      'CALL:m:12 call y @14:9 METHOD:m',
      'CALL:m:13 call require @16:2 METHOD:m',
      'CALL:m:14 call f @17:2 METHOD:m',
    ]);
  });

  it("a dynamic import gives no CALL; a call on its promise is a computed receiver's", async () => {
    const file = await extract("import('./m').then(f);\n");
    expect(calls(file)).toEqual([
      "$root:0 call then recv=import('./m') args=1 1:0-1:21 -> MODULE:$root",
    ]);
    expect(sites(file)).toEqual(['CALL:$root:0 call then @1:14 $root computed']);
  });

  it('this, super and a private name: a chain starts with the keyword; super(x) is a bare call', async () => {
    const file = await extract(
      [
        'class K extends Base {',
        '  constructor() {',
        '    super(1);',
        '  }',
        '  m() {',
        '    this.n();',
        '    super.o();',
        '    this.#p();',
        '  }',
        '  #p() {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      'K.constructor:0 call super args=1 3:4-3:12 -> METHOD:K.constructor',
      'K.m:0 call n recv=this args=0 6:4-6:12 -> METHOD:K.m',
      'K.m:1 call o recv=super args=0 7:4-7:13 -> METHOD:K.m',
      'K.m:2 call #p recv=this args=0 8:4-8:13 -> METHOD:K.m',
    ]);
    expect(sites(file)).toEqual([
      'TYPE_DECL:K#base0 base Base @1:16 $root',
      'CALL:K.constructor:0 call super @3:4 METHOD:K.constructor',
      ...withReceiver('CALL:K.m:0 call this.n @6:9 METHOD:K.m', 'this @6:4'),
      ...withReceiver('CALL:K.m:1 call super.o @7:10 METHOD:K.m', 'super @7:4'),
      ...withReceiver('CALL:K.m:2 call this.#p @8:9 METHOD:K.m', 'this @8:4'),
    ]);
  });

  it('a JSX element is no CALL; the calls in its attributes and children are (TSX)', async () => {
    const file = await extract(
      [
        'export function V(p) {',
        '  return <Comp a={f()} b={<Inner />}>{g(p)}<div onClick={() => h()} /></Comp>;',
        '}',
        '',
      ].join('\n'),
      'src/view.tsx',
    );
    expect(calls(file)).toEqual([
      'V:0 call f args=0 2:18-2:21 -> METHOD:V',
      'V:1 call g args=1 2:38-2:42 -> METHOD:V',
      // A2b (decision 417): the onClick arrow is METHOD:V.onClick, its call its own.
      'V.onClick:0 call h args=0 2:63-2:66 -> METHOD:V.onClick',
    ]);
  });

  it('a type is never a call: typeof, generics, as, satisfies, a type-level import', async () => {
    const file = await extract(
      [
        'function t(v: typeof f): ReturnType<typeof g> {',
        '  const a = v as unknown as Map<string, typeof h>;',
        '  const b = v satisfies T;',
        "  let c: typeof import('z') = v;",
        '  let d: typeof q<number> = <T>v;',
        '  return a;',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([]);
    expect(sites(file)).toEqual([]);
  });

  it('a receiver holding U+0000 is written without it (I19): the grammar reads it as an ERROR', async () => {
    const file = await extract('function n() {\n  "a\u0000b".m();\n}\n');
    // Line 2 is `  "a` (4), U+0000 (one code unit), `b".` (3), `m` at 8, `()` to 11.
    expect(calls(file)).toEqual(['n:0 call m recv="ab" args=0 2:2-2:11 -> METHOD:n']);
    expect(sites(file)).toEqual(['CALL:n:0 call m @2:8 METHOD:n computed']);
  });

  it('counts columns in UTF-16 code units (I23)', async () => {
    // Line 2 is `  g("` (5), one emoji (2 code units), `", ` (3), `h()` at 10, the last `)` at 13.
    const file = await extract('function e() {\n  g("\u{1F600}", h());\n}\n');
    expect(calls(file)).toEqual([
      'e:0 call g args=2 2:2-2:14 -> METHOD:e',
      'e:1 call h args=0 2:10-2:13 -> METHOD:e',
    ]);
  });
});

describe('regions and scope (decisions 92, 133, 224(b))', () => {
  // Decision 399 (BMO-181): block-nested const q in f now gets METHOD:f.q and CALL:f.q:0 after existing regions (was not walked).
  // A1 (decision 415): an object-literal function member with a static key is a METHOD (o.m, o.k),
  // its own region walked with the nested ones; the `$root` CALLs after it renumber 0-3.
  // A2a (decision 416): the `items.map` callback is METHOD:f.map(), a second-phase region of f's
  // body queued before q (source order); `w()` renumbers to f:1.
  it('a class-field function, a nested METHOD, an object-literal member and a call-argument callback are regions of their own, after (N1 rework, A1, A2a, A2b)', async () => {
    const file = await extract(
      [
        'const o = { m() { h(); }, k: () => j() };',
        'class C {',
        '  x = make();',
        '  y = () => run();',
        '  static z = function () { go(); };',
        '  static {',
        '    init();',
        '  }',
        '}',
        'function f(items) {',
        '  items.map((i) => g(i));',
        '  function inner() { lost(); }',
        '  const arrow = () => lost2();',
        '  let v = w();',
        '  if (v) { const q = () => lost3(); class D extends E {} }',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      // Class-level: an initializer and a static block. A2b (decision 417): a field's arrow or
      // function body is METHOD C.y or C.z, no longer `$root`'s.
      '$root:0 call make args=0 3:6-3:12 -> MODULE:$root',
      '$root:1 call init args=0 7:4-7:10 -> MODULE:$root',
      // The callback and q (block-nested) are phase-2 nested regions below.
      'f:0 call map recv=items args=1 11:2-11:24 -> METHOD:f',
      'f:1 call w args=0 14:10-14:13 -> METHOD:f',
      // N1 rework (decisions 339, 339b): inner and arrow are nested METHODs, each its own region, after
      // every other region; decision 399 appends block-nested q after them.
      'f.inner:0 call lost args=0 12:21-12:27 -> METHOD:f.inner',
      'f.arrow:0 call lost2 args=0 13:22-13:29 -> METHOD:f.arrow',
      // A1: the module-level members are second-phase regions, queued at their statement (before
      // f's block-nested q).
      'o.m:0 call h args=0 1:18-1:21 -> METHOD:o.m',
      'o.k:0 call j args=0 1:35-1:38 -> METHOD:o.k',
      // A2b: the class fields' METHODs are queued at class C's statement, after o's members.
      'C.y:0 call run args=0 4:12-4:17 -> METHOD:C.y',
      'C.z:0 call go args=0 5:27-5:31 -> METHOD:C.z',
      'f.map():0 call g args=1 11:19-11:23 -> METHOD:f.map()',
      'f.q:0 call lost3 args=0 15:27-15:34 -> METHOD:f.q',
    ]);
    expect(sites(file)).toEqual([
      // An initializer and a static block are the class's; a field function's body is its METHOD's.
      'CALL:$root:0 call make @3:6 TYPE_DECL:C',
      'CALL:$root:1 call init @7:4 TYPE_DECL:C',
      // Sprint 88a2 (decision 234): `items` is f's parameter, so its call site is marked.
      ...withReceiver('CALL:f:0 call items.map @11:8 METHOD:f local', 'items @11:2'),
      'CALL:f:1 call w @14:10 METHOD:f',
      'CALL:f.inner:0 call lost @12:21 METHOD:f.inner',
      'CALL:f.arrow:0 call lost2 @13:22 METHOD:f.arrow',
      'CALL:o.m:0 call h @1:18 METHOD:o.m',
      'CALL:o.k:0 call j @1:35 METHOD:o.k',
      'CALL:C.y:0 call run @4:12 METHOD:C.y',
      'CALL:C.z:0 call go @5:27 METHOD:C.z',
      'CALL:f.map():0 call g @11:19 METHOD:f.map()',
      'CALL:f.q:0 call lost3 @15:27 METHOD:f.q',
    ]);
  });

  it("a CALL id is stable across an edit to another METHOD's calls (I6)", async () => {
    const before = await extract('function a() { x(); }\nfunction b() { y(); z(); }\n');
    const after = await extract('function a() { x(); w(); }\nfunction b() { y(); z(); }\n');
    expect(callIds(before)).toEqual(['CALL:a:0', 'CALL:b:0', 'CALL:b:1']);
    expect(callIds(after)).toEqual(['CALL:a:0', 'CALL:a:1', 'CALL:b:0', 'CALL:b:1']);
  });

  it("a repeated function's calls continue its scope's count, each IN_SCOPE its own METHOD (I7)", async () => {
    const file = await extract('function f() { a(); }\nfunction f() { b(); }\n');
    const methods = file.nodes.filter((n) => n.label === 'METHOD').map((n) => n.id);
    expect(methods).toHaveLength(2);
    expect(calls(file)).toEqual([
      `f:0 call a args=0 1:15-1:18 -> ${bare(file, methods[0] ?? '')}`,
      `f:1 call b args=0 2:15-2:18 -> ${bare(file, methods[1] ?? '')}`,
    ]);
  });
});

describe('class bases (decision 224(a))', () => {
  it("each extends name is a base site, a class expression's too; implements, an expression and an interface give none", async () => {
    const file = await extract(
      [
        'class A extends B {}',
        'class C2 extends ns.D<T> implements I, J {}',
        'class E2 extends mixin(F) {}',
        'class G extends H, K2 {}',
        'interface N extends O {}',
        'export abstract class P extends Q {}',
        'const R = class extends S {};',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      'TYPE_DECL:A#base0 base B @1:16 $root',
      // A dotted name, its type arguments not read: the site at its last segment.
      'TYPE_DECL:C2#base0 base ns.D @2:20 $root',
      // The grammar admits several extends values: one site each, in order.
      'TYPE_DECL:G#base0 base H @4:16 $root',
      'TYPE_DECL:G#base1 base K2 @4:19 $root',
      'TYPE_DECL:P#base0 base Q @6:32 $root',
      // Loop 13 decision 617.
      'TYPE_DECL:R#base0 base S @7:24 $root',
    ]);
    // Heritage is not walked: mixin(F) is no CALL.
    expect(calls(file)).toEqual([]);
  });

  it.each([
    ['an ERROR beside the clause (`extends A.`)', 'class U extends A. {}\n'],
    ['a MISSING type argument (`extends A<,>`)', 'class U extends A<,> {}\n'],
    ['a stray token in the header (`extends A @`)', 'class U extends A @ {}\n'],
  ])('a damaged class header gives no base site: %s', async (_name, source) => {
    const file = await extract(source);
    expect(file.nodes.map((n) => bare(file, n.id))).toContain('TYPE_DECL:U');
    expect(sites(file)).toEqual([]);
  });
});

describe('no CALLS edge and no SYMBOL from a TypeScript call (I11, decision 224)', () => {
  it('a same-file function, a same-file class, an unknown name: CALLs, no CALLS, no SYMBOL', async () => {
    const file = await extract(
      'function helper() {}\nclass Greeter {}\nfunction main() {\n  helper();\n  new Greeter();\n  print(1);\n}\n',
    );
    expect(calls(file)).toEqual([
      'main:0 call helper args=0 4:2-4:10 -> METHOD:main',
      'main:1 new Greeter args=0 5:2-5:15 -> METHOD:main',
      'main:2 call print args=1 6:2-6:10 -> METHOD:main',
    ]);
    expect(file.edges.filter((e) => e.type === 'CALLS')).toEqual([]);
    const defined = file.edges.filter((e) => e.type === 'DEFINES').map((e) => e.to.key);
    expect(file.symbols.map((s) => s.fqn).toSorted()).toEqual(defined.toSorted());
    expect(sites(file)).toEqual([
      'CALL:main:0 call helper @4:2 METHOD:main',
      'CALL:main:1 call Greeter @5:6 METHOD:main',
      'CALL:main:2 call print @6:2 METHOD:main',
    ]);
  });

  it('the TypeScript and TSX adapters write no CALLS; Python has no such field and still writes them', async () => {
    expect([typeScriptAdapter.writesCallEdges, tsxAdapter.writesCallEdges]).toEqual([false, false]);
    expect('writesCallEdges' in pythonAdapter).toBe(false);
    const file = await extract(
      'def helper():\n    pass\n\ndef main():\n    helper()\n    print(1)\n',
      'main.py',
    );
    expect(
      file.edges
        .filter((e) => e.type === 'CALLS')
        .map((e) => [
          e.from.key,
          e.to.key.startsWith('`main.py`/') ? e.to.key : 'external',
          e.properties.status,
        ]),
    ).toEqual([
      ['file:main.py:CALL:main:0', '`main.py`/helper().', 'resolved'],
      ['file:main.py:CALL:main:1', 'external', 'external'],
    ]);
  });
});

describe('extract never throws on a damaged call (I4)', () => {
  it.each([
    ['an unclosed call', 'f(\n'],
    ['new with no constructor', 'new ;\n'],
    ['a member with no property', 'a.();\n'],
    ['await with nothing', 'async function q() { await ; }\n'],
    ['a decorator with nothing', '@ class X {}\n'],
    ['a missing comma', 'f(a b);\n'],
    ['an unclosed tag', 'tag`x${\n'],
    ['extends nothing', 'class X extends {}\n'],
    ['an optional element call', 'a?.[0]();\n'],
    ['new.target and import.meta', 'function g() { new.target(); import.meta.url.x(); }\n'],
    ['a bare super', 'class Y extends Z { m() { super; super[0](); } }\n'],
    ['an empty decorator call', 'class W { @() m() {} }\n'],
  ])('%s', async (_name, source) => {
    expect((await outcomeOf(source, 'main.ts')).kind).toBe('ok');
  });
});

// Round two (the RED review's named gaps). Expected values from the same sources as above, plus the
// spec's damaged-callee rule (classifyCall: a callee read beside an ERROR or a zero-width named node is
// the grammar's guess, as a damaged class header's bases are) and Pass B's decorator rule (a
// declaration's decorators are visited only when their verdict is a decorator CALL).
describe('round two: named review gaps (sprint 88a)', () => {
  it('an awaited call walks its callee too; an awaited call with no callee name is descended', async () => {
    const file = await extract(
      [
        'async function t() {',
        '  await f2().m();',
        '  await g()();',
        '  await a[0]();',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      // The awaited call's callee holds f2(): walked after the await CALL (its walkInto).
      't:0 await m recv=f2() args=0 2:2-2:16 -> METHOD:t',
      't:1 call f2 args=0 2:8-2:12 -> METHOD:t',
      // g()() has no callee name: no await CALL, its inner g() is an ordinary call; a[0]() nothing.
      't:2 call g args=0 3:8-3:11 -> METHOD:t',
    ]);
    expect(sites(file)).toEqual([
      'CALL:t:0 call m @2:13 METHOD:t computed',
      'CALL:t:1 call f2 @2:8 METHOD:t',
      'CALL:t:2 call g @3:8 METHOD:t',
    ]);
  });

  it('a receiver keeps `?.` as written; type arguments leave a call or a new as it is', async () => {
    const file = await extract(
      [
        'function t() {',
        '  a?.b?.c();',
        '  f<number>(1);',
        '  obj.m<T>(1);',
        '  new Foo<T>();',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      't:0 call c recv=a?.b args=0 2:2-2:11 -> METHOD:t',
      't:1 call f args=1 3:2-3:14 -> METHOD:t',
      't:2 call m recv=obj args=1 4:2-4:13 -> METHOD:t',
      't:3 new Foo args=0 5:2-5:14 -> METHOD:t',
    ]);
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:t:0 call a.b.c @2:8 METHOD:t', 'a.b @2:5'),
      'CALL:t:1 call f @3:2 METHOD:t',
      ...withReceiver('CALL:t:2 call obj.m @4:6 METHOD:t', 'obj @4:2'),
      'CALL:t:3 call Foo @5:6 METHOD:t',
    ]);
  });

  it('new.target is no callee; import.meta starts no name chain', async () => {
    const file = await extract(
      ['function g() {', '  new.target();', '  import.meta.url.x();', '}', ''].join('\n'),
    );
    expect(calls(file)).toEqual(['g:0 call x recv=import.meta.url args=0 3:2-3:21 -> METHOD:g']);
    expect(sites(file)).toEqual(['CALL:g:0 call x @3:18 METHOD:g computed']);
  });

  it("a class field's object method is its own METHOD (A2b, decision 417); so is a class expression's (loop 13 decision 617)", async () => {
    const file = await extract(
      [
        'class C {',
        '  x = { m() { h(); } };',
        '}',
        'const R = class { m() { inside(); } };',
        'use(class { n() { lost(); } });',
        '',
      ].join('\n'),
    );
    expect(calls(file).toSorted()).toEqual([
      '$root:0 call use args=1 5:0-5:30 -> MODULE:$root',
      'C.x.m:0 call h args=0 2:14-2:17 -> METHOD:C.x.m',
      'R.m:0 call inside args=0 4:24-4:32 -> METHOD:R.m',
      'class.$class.n:0 call lost args=0 5:18-5:24 -> METHOD:class.$class.n',
    ]);
    expect(sites(file).toSorted()).toEqual([
      // A2b (decision 417): the field's object method is METHOD C.x.m, which owns its call (was
      // detached to $root, decision 133); use() is the only module-level call left.
      'CALL:$root:0 call use @5:0 $root',
      'CALL:C.x.m:0 call h @2:14 METHOD:C.x.m',
      'CALL:R.m:0 call inside @4:24 METHOD:R.m',
      'CALL:class.$class.n:0 call lost @5:18 METHOD:class.$class.n',
    ]);
  });

  it("decorators on an export: the statement's, then the declaration's; one that is no name and no call of one is no CALL", async () => {
    const file = await extract(
      [
        '@a export @b class C {',
        '  @(f()) x = 1;',
        '  @(g()) m() {}',
        '}',
        '@(h()) class D {}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      '$root:0 decorator a args=0 1:0-1:2 -> MODULE:$root',
      '$root:1 decorator b args=0 1:10-1:12 -> MODULE:$root',
      // A method's decorator is a class-body statement of its own, descended ordinarily; a field's
      // and a class's are the declaration's decorators, visited only as decorator CALLs: f() and h()
      // are not walked (the computed-callee gap row).
      '$root:2 call g args=0 3:4-3:7 -> MODULE:$root',
    ]);
    expect(sites(file)).toEqual([
      'CALL:$root:0 call a @1:1 $root',
      'CALL:$root:1 call b @1:11 $root',
      'CALL:$root:2 call g @3:4 TYPE_DECL:C',
    ]);
  });

  it('a base is an identifier chain only; damage inside the class body keeps the bases', async () => {
    const file = await extract(
      [
        'class U extends A! {}',
        'class V extends (A) {}',
        'class Q extends this.B {}',
        'class Body extends Base { x: ; }',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual(['TYPE_DECL:Body#base0 base Base @4:19 $root']);
    expect(calls(file)).toEqual([]);
  });

  // Post-implementation (sabotage survivors: the callee path checked one level deep; a name
  // decorator's callee path not checked).
  it("damage anywhere on the callee's name path gives no CALL, a decorator's included", async () => {
    const file = await extract(['x..y.z();', '@a..b class X {}', 'x.y.z();', ''].join('\n'));
    expect(calls(file)).toEqual(['$root:0 call z recv=x.y args=0 3:0-3:7 -> MODULE:$root']);
    expect(sites(file)).toEqual(withReceiver('CALL:$root:0 call x.y.z @3:4 $root', 'x.y @3:2'));
  });

  it('a callee read beside a syntax error gives no CALL; damage inside the arguments does not', async () => {
    const file = await extract(['a.();', 'a.b.();', 'a..b();', 'f(a b).then();', ''].join('\n'));
    expect(calls(file)).toEqual([
      // An ERROR among the arguments is one argument (Python's rule).
      '$root:0 call then recv=f(a b) args=0 4:0-4:13 -> MODULE:$root',
      '$root:1 call f args=2 4:0-4:6 -> MODULE:$root',
    ]);
    expect(sites(file)).toEqual([
      'CALL:$root:0 call then @4:7 $root computed',
      'CALL:$root:1 call f @4:0 $root',
    ]);
  });
});

// Sprint 88a2 (controller decisions 232 and 234): a call site is `boundLocally` when its first name
// part may be bound by an enclosing function, block, loop or catch scope; columns counted by hand.
describe('a call site whose first name part a local binding may bind (decisions 232, 234)', () => {
  it('a namespace name shadowed by a parameter, an arrow parameter or a block const; one not shadowed', async () => {
    const file = await extract(
      [
        "import * as ns from './ns';",
        'export function viaParam(ns) {',
        '  ns.f();',
        '}',
        'export function viaArrow() {',
        '  run((ns) => ns.f());',
        '}',
        'export function viaBlock() {',
        '  if (ok) {',
        '    const ns = load();',
        '    ns.f();',
        '  }',
        '}',
        'export function unshadowed() {',
        '  ns.f();',
        '}',
        'ns.f();',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:viaParam:0 call ns.f @3:5 METHOD:viaParam local', 'ns @3:2'),
      'CALL:viaArrow:0 call run @6:2 METHOD:viaArrow',
      'CALL:viaBlock:0 call load @10:15 METHOD:viaBlock',
      ...withReceiver('CALL:viaBlock:1 call ns.f @11:7 METHOD:viaBlock local', 'ns @11:4'),
      // The import binds at module level: no mark, in a function or in `$root`.
      ...withReceiver('CALL:unshadowed:0 call ns.f @15:5 METHOD:unshadowed', 'ns @15:2'),
      ...withReceiver('CALL:$root:0 call ns.f @17:3 $root', 'ns @17:0'),
      // A2a (decision 416): the arrow is METHOD:viaArrow.run(), a second-phase region walked after
      // the others; `ns` is its own parameter, so the site is marked.
      ...withReceiver(
        'CALL:viaArrow.run():0 call ns.f @6:17 METHOD:viaArrow.run() local',
        'ns @6:14',
      ),
    ]);
  });

  it('every binding form marks a bare name or a dotted chain by its first part', async () => {
    const file = await extract(
      [
        'function forms(p, { d }, [e], ...r) {',
        '  p.x.y();',
        '  d(); e(); r();',
        '  for (const k of ks) k();',
        '  for (let i = 0; i < 1; i++) i();',
        '  try { t(); } catch (err) { err(); }',
        '  function inner() {}',
        '  class Local {}',
        '  inner(); new Local();',
        '  var hoisted;',
        '  hoisted();',
        '  using res = open();',
        '  res.close();',
        '}',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:forms:0 call p.x.y @2:6 METHOD:forms local', 'p.x @2:4'),
      'CALL:forms:1 call d @3:2 METHOD:forms local',
      'CALL:forms:2 call e @3:7 METHOD:forms local',
      'CALL:forms:3 call r @3:12 METHOD:forms local',
      'CALL:forms:4 call k @4:22 METHOD:forms local',
      'CALL:forms:5 call i @5:30 METHOD:forms local',
      // t is bound nowhere in forms.
      'CALL:forms:6 call t @6:8 METHOD:forms',
      'CALL:forms:7 call err @6:29 METHOD:forms local',
      'CALL:forms:8 call inner @9:2 METHOD:forms local',
      'CALL:forms:9 call Local @9:15 METHOD:forms local',
      'CALL:forms:10 call hoisted @11:2 METHOD:forms local',
      'CALL:forms:11 call open @12:14 METHOD:forms',
      ...withReceiver('CALL:forms:12 call res.close @13:6 METHOD:forms local', 'res @13:2'),
    ]);
  });

  it('no mark: an own name, a module binding, a write, a type, this, a computed receiver', async () => {
    const file = await extract(
      [
        "import { helper } from './h';",
        'const top = make();',
        'let mod = 1;',
        'export function rec() {',
        '  rec();',
        '  top.go();',
        '  helper();',
        '  mod = other;',
        '  mod();',
        '  for (w of ws) w();',
        '  this.m();',
        '  f().g();',
        '}',
        'export function typesOnly<T>() {',
        '  interface Shape {}',
        '  type Alias = string;',
        '  Shape(); Alias(); T();',
        '}',
        'const g = 1;',
        'function computed() {',
        '  const g = 2;',
        '  h().g();',
        '}',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      'CALL:$root:0 call make @2:12 $root',
      // A function declaration's own name binds in the enclosing scope: its recursive call is not marked.
      'CALL:rec:0 call rec @5:2 METHOD:rec',
      ...withReceiver('CALL:rec:1 call top.go @6:6 METHOD:rec', 'top @6:2'),
      'CALL:rec:2 call helper @7:2 METHOD:rec',
      // A write (`mod = other`, `for (w of ws)`) binds nothing.
      'CALL:rec:3 call mod @9:2 METHOD:rec',
      'CALL:rec:4 call w @10:16 METHOD:rec',
      ...withReceiver('CALL:rec:5 call this.m @11:7 METHOD:rec', 'this @11:2'),
      'CALL:rec:6 call g @12:6 METHOD:rec computed',
      'CALL:rec:7 call f @12:2 METHOD:rec',
      // An interface, a type alias and a type parameter bind no value.
      'CALL:typesOnly:0 call Shape @17:2 METHOD:typesOnly',
      'CALL:typesOnly:1 call Alias @17:11 METHOD:typesOnly',
      'CALL:typesOnly:2 call T @17:20 METHOD:typesOnly',
      // A computed receiver's name part is its property, never a binding.
      'CALL:computed:0 call g @22:6 METHOD:computed computed',
      'CALL:computed:1 call h @22:2 METHOD:computed',
    ]);
  });

  it('at module level a block, a loop, a catch and an arrow are scopes; a module declaration is not', async () => {
    const file = await extract(
      [
        'const ns = load();',
        'ns.f();',
        'if (on) {',
        '  const ns = other();',
        '  ns.f();',
        '} else {',
        '  ns.f();',
        '}',
        'for (const ns of all) ns.f();',
        'try {} catch (ns) { ns.f(); }',
        'items.forEach((ns) => ns.f());',
        'class K {',
        '  static { const ns = x(); ns.f(); }',
        '  field = (ns) => ns.f();',
        '  other = ns.f();',
        '}',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      'CALL:$root:0 call load @1:11 $root',
      ...withReceiver('CALL:$root:1 call ns.f @2:3 $root', 'ns @2:0'),
      'CALL:$root:2 call other @4:13 $root',
      ...withReceiver('CALL:$root:3 call ns.f @5:5 $root local', 'ns @5:2'),
      // The else block binds no ns: the module's.
      ...withReceiver('CALL:$root:4 call ns.f @7:5 $root', 'ns @7:2'),
      ...withReceiver('CALL:$root:5 call ns.f @9:25 $root local', 'ns @9:22'),
      ...withReceiver('CALL:$root:6 call ns.f @10:23 $root local', 'ns @10:20'),
      ...withReceiver('CALL:$root:7 call items.forEach @11:6 $root', 'items @11:0'),
      'CALL:$root:8 call x @13:22 TYPE_DECL:K',
      ...withReceiver('CALL:$root:9 call ns.f @13:30 TYPE_DECL:K local', 'ns @13:27'),
      ...withReceiver('CALL:$root:10 call ns.f @15:13 TYPE_DECL:K', 'ns @15:10'),
      // A2a (decision 416): the callback is METHOD:forEach(), a second-phase region walked after the
      // module's; `ns` is its own parameter. The `$root` CALLs after it renumber 8-11.
      ...withReceiver('CALL:forEach():0 call ns.f @11:25 METHOD:forEach() local', 'ns @11:22'),
      // A2b (decision 417): the field arrow is METHOD:K.field, queued at class K's statement (after
      // the callback's); its call leaves `$root` (which renumbers 10) and `ns` is its own parameter.
      ...withReceiver('CALL:K.field:0 call ns.f @14:21 METHOD:K.field local', 'ns @14:18'),
    ]);
  });

  it('a method or constructor parameter, a function expression own name; anywhere in the scope; damage', async () => {
    const file = await extract(
      [
        'class Svc {',
        '  constructor(private db: Db) {',
        '    db.open();',
        '  }',
        '  run(ns: Ns) {',
        '    ns.go();',
        '  }',
        '}',
        'export const named = function self() {',
        '  self();',
        '};',
        'export function wide() {',
        '  ns.f();',
        '  if (x) { let ns = 1; }',
        '}',
        'export function damaged() {',
        '  const { ns: } = o;',
        '  ns.f();',
        '}',
        'export function swallowed() {',
        '  (const ns = o);',
        '  ns.f();',
        '}',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      ...withReceiver(
        'CALL:Svc.constructor:0 call db.open @3:7 METHOD:Svc.constructor local',
        'db @3:4',
      ),
      ...withReceiver('CALL:Svc.run:0 call ns.go @6:7 METHOD:Svc.run local', 'ns @6:4'),
      'CALL:named:0 call self @10:2 METHOD:named local',
      // Conservative: a let in an inner block, after the call, marks it (sprint 88b refuses it).
      ...withReceiver('CALL:wide:0 call ns.f @13:5 METHOD:wide local', 'ns @13:2'),
      // Round two: the pattern holds a zero-width name, so every identifier word in it binds (`ns`
      // is only its key, no identifier): when unsure, bound.
      ...withReceiver('CALL:damaged:0 call ns.f @18:5 METHOD:damaged local', 'ns @18:2'),
      // The grammar reads `const` as an assignment target and `ns` as an ERROR: its words bind.
      ...withReceiver('CALL:swallowed:0 call ns.f @22:5 METHOD:swallowed local', 'ns @22:2'),
    ]);
  });

  // Review round two (named gaps): the other declaration names, a pattern's default and computed key,
  // a destructured loop or catch binding.
  it('a nested enum, generator, abstract class or class expression; pattern defaults and keys; destructured loop and catch', async () => {
    const file = await extract(
      [
        'function more({ a = ns1 }, { [ns2]: b }) {',
        '  enum E { A }',
        '  function* gen() {}',
        '  abstract class Abs {}',
        '  const x = class Named {};',
        '  E.A(); gen(); Abs(); Named(); ns1(); ns2();',
        '}',
        'export const h = function* own() {',
        '  own();',
        '};',
        'for (const { d } of ds) d();',
        'try {} catch ({ c }) { c(); }',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:more:0 call E.A @6:4 METHOD:more local', 'E @6:2'),
      'CALL:more:1 call gen @6:9 METHOD:more local',
      'CALL:more:2 call Abs @6:16 METHOD:more local',
      'CALL:more:3 call Named @6:23 METHOD:more local',
      // Loop 13 decision 596: a default and a computed key are read, and bind nothing.
      'CALL:more:4 call ns1 @6:32 METHOD:more',
      'CALL:more:5 call ns2 @6:39 METHOD:more',
      // A generator function expression's own name binds in its body.
      'CALL:h:0 call own @9:2 METHOD:h local',
      'CALL:$root:0 call d @11:24 $root local',
      'CALL:$root:1 call c @12:23 $root local',
    ]);
  });

  // Loop 13 decision 596, ruling 4 (ECMA-262 BindingInitialization): a default (Initializer) and a
  // computed key are evaluated, not bound, in every kind of pattern and at any depth; what stands
  // left of the default, or right of the key, is bound. `f` is module-level throughout.
  it.each([
    ['an object default', 'function h({ a = f }) { a(); f(); }', ['a local', 'f']],
    ['an array default', 'function h([a = f]) { a(); f(); }', ['a local', 'f']],
    ['a renamed default', 'function h({ k: a = f }) { a(); f(); }', ['a local', 'f']],
    ['a computed key', 'function h({ [f]: a }) { a(); f(); }', ['a local', 'f']],
    ['a call as a default', 'function h({ a = f() }) { f(); }', ['f', 'f']],
    ['a nested pattern', 'function h({ k: { a = f } = {} }) { a(); f(); }', ['a local', 'f']],
    [
      'a default under a default',
      'function h({ k: [a = f] = [f] }) { a(); f(); }',
      ['a local', 'f'],
    ],
    ['a rest beside it', 'function h({ a = f, ...r }) { r(); f(); }', ['r local', 'f']],
    ['a local declaration', 'function h() { const { a = f } = o; a(); f(); }', ['a local', 'f']],
    ['a loop', 'function h() { for (const { a = f } of o) { a(); f(); } }', ['a local', 'f']],
    ['the name itself', 'function h({ g = g, a = f }) { g(); f(); }', ['g local', 'f']],
    ['one bound beside it', 'function h({ g, a = g, b = f }) { g(); f(); }', ['g local', 'f']],
  ])('%s of a pattern binds only its left side', async (_name, line, want) => {
    const file = await extract(`function f() {}\nconst o = {};\n${line}\n`);
    const read = file.refSites
      .filter((s) => s.kind === 'call' && s.position.row === 2 && s.scope.endsWith('METHOD:h'))
      .toSorted((a, b) => a.position.column - b.position.column)
      .map((s) => `${s.nameParts.join('.')}${s.boundLocally === true ? ' local' : ''}`);
    expect(read).toEqual(want);
  });

  // Review round two: at module level no function frame hides a missing scope.
  it('at module level a C-style for, a switch body and an unparenthesized arrow parameter are scopes', async () => {
    const file = await extract(
      [
        'for (let i = 0; i < 1; i++) i();',
        'switch (k) {',
        '  case 1:',
        '    const sw = load();',
        '    sw.f();',
        '}',
        'run(ns => ns.f());',
        'sw.g();',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      'CALL:$root:0 call i @1:28 $root local',
      'CALL:$root:1 call load @4:15 $root',
      ...withReceiver('CALL:$root:2 call sw.f @5:7 $root local', 'sw @5:4'),
      'CALL:$root:3 call run @7:0 $root',
      // After the switch: the module's `sw`, if any.
      ...withReceiver('CALL:$root:4 call sw.g @8:3 $root', 'sw @8:0'),
      // A2a (decision 416): the unparenthesized arrow is METHOD:run(); `ns` is its own parameter.
      ...withReceiver('CALL:run():0 call ns.f @7:13 METHOD:run() local', 'ns @7:10'),
    ]);
  });

  // Decision 278 (sprint 89d) reworked the Python half: a dotted Python site is marked by its own
  // rule (a parameter binds ns), not by this switch, which Python still lacks.
  it('a TypeScript base site never carries it; Python marks a dotted site by decision 278; the TypeScript adapters set the switch', async () => {
    const file = await extract('function f(ns) { ns.g(); }\nclass A extends ns.Base {}\n');
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:f:0 call ns.g @1:20 METHOD:f local', 'ns @1:17'),
      'TYPE_DECL:A#base0 base ns.Base @2:19 $root',
    ]);
    const py = await extract('def f(ns):\n    ns.g()\n    ns()\n', 'main.py');
    expect(sites(py)).toEqual([
      ...withReceiver('CALL:f:0 call ns.g @2:7 METHOD:f local', 'ns @2:4'),
      'CALL:f:1 call ns @3:4 METHOD:f local',
    ]);
    expect([typeScriptAdapter.boundLocallyByFirstPart, tsxAdapter.boundLocallyByFirstPart]).toEqual(
      [true, true],
    );
    expect('boundLocallyByFirstPart' in pythonAdapter).toBe(false);
  });

  // Post-implementation (sabotage survivor): a damaged pattern binds its identifier words, `this`
  // and `super` among them; the first part `this` or `super` is still never bound.
  it('this and super are never bound, even when a damaged pattern names them', async () => {
    const file = await extract(
      [
        'export function h() {',
        '  const { a = this @ } = o;',
        '  this.m();',
        '}',
        'class K extends B {',
        '  m() {',
        '    const { a = super.x @ } = o;',
        '    super.m();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(sites(file)).toEqual([
      ...withReceiver('CALL:h:0 call this.m @3:7 METHOD:h', 'this @3:2'),
      'TYPE_DECL:K#base0 base B @5:16 $root',
      ...withReceiver('CALL:K.m:0 call super.m @8:10 METHOD:K.m', 'super @8:4'),
    ]);
  });
});

/** Each REACHING_DEF as `<source> -> <CALL> variable=<name>`, ids without `file:<path>:`, in edge order. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties.variable)}`,
    );

// Sprint 88a2 (controller decision 224(c)): sparse REACHING_DEF, as Python's rule (pass-b.ts) with
// TypeScript's shadow set (typescript.ts localBindings, outsideBodyBindings) and reassignable MEMBERs.
describe('REACHING_DEF (decision 224(c))', () => {
  it("from its METHOD's PARAM or a module const declared before the region; not a let, a var or a later const", async () => {
    const file = await extract(
      [
        'const A = 1;',
        'let B = 2;',
        'var C = 3;',
        'const d = 4;',
        'export function f(x, { d }) {',
        '  g(x, A, B, C, D, d, x);',
        '}',
        'const D = 5;',
        'h(A, D, x);',
        '',
      ].join('\n'),
    );
    expect(reaching(file)).toEqual([
      // x once (one edge per source, CALL and name); d is the destructured parameter's, no MEMBER's.
      'PARAM:f.x -> CALL:f:0 variable=x',
      'MEMBER:A -> CALL:f:0 variable=A',
      'MEMBER:A -> CALL:$root:0 variable=A',
      'MEMBER:D -> CALL:$root:0 variable=D',
    ]);
  });

  it('any binding or write of the name anywhere in the region shadows it', async () => {
    const file = await extract(
      [
        'const A = 1;',
        'export function blocks(x) {',
        '  if (c) { let x = 0; let A = 0; }',
        '  g(x, A);',
        '}',
        'export function arrows(x) {',
        '  xs.map((x) => g(x));',
        '  g(A);',
        '}',
        'export function writes(x, y, z) {',
        '  x = 1; y += 1; z++;',
        '  g(x, y, z);',
        '}',
        'export const self = function A() {',
        '  g(A);',
        '};',
        'xs.forEach((A) => g(A));',
        'export function loops() {',
        '  for (A of list) {}',
        '  g(A);',
        '}',
        '',
      ].join('\n'),
    );
    // A2a (decision 416): each callback is a METHOD whose parameter is a PARAM reaching its own call
    // (as `PARAM:k.x` in a const arrow); MEMBER:A still reaches only `g(A)` in arrows, now arrows:1.
    // Emitted in region order: arrows, then the second-phase regions in queue order.
    expect(reaching(file)).toEqual([
      'MEMBER:A -> CALL:arrows:1 variable=A',
      'PARAM:arrows.map().x -> CALL:arrows.map():0 variable=x',
      'PARAM:forEach().A -> CALL:forEach():0 variable=A',
    ]);
  });

  it('only a bare identifier argument; a tagged template substitution, a decorator, a field and a method', async () => {
    const file = await extract(
      [
        'const A = 1;',
        'export function only(x) {',
        '  g(x.y, x!, (x), ...x, x as T, -x, `${x}`);',
        '  tag`a${x}b${A}`;',
        '}',
        '@dec(A) export class K {',
        '  v = g(A);',
        '  m(p) { g(p); }',
        '}',
        'export const k = (x) => g(x);',
        '',
      ].join('\n'),
    );
    expect(reaching(file)).toEqual([
      'PARAM:only.x -> CALL:only:1 variable=x',
      'MEMBER:A -> CALL:only:1 variable=A',
      'MEMBER:A -> CALL:$root:0 variable=A',
      'MEMBER:A -> CALL:$root:1 variable=A',
      'PARAM:K.m.p -> CALL:K.m:0 variable=p',
      'PARAM:k.x -> CALL:k:0 variable=x',
    ]);
  });

  // Review round two (named gaps): the last MEMBER decides; a pattern write shadows, a property write
  // does not; an unparenthesized arrow parameter and a generator expression's own name shadow.
  it('the last MEMBER of the name decides: a let after a const gives nothing, a const after a let its own', async () => {
    const file = await extract(
      [
        'const A = 1;',
        'let A = 2;',
        'const B = 1;',
        'const B = 2;',
        'let C = 1;',
        'const C = 2;',
        'export function f() {',
        '  g(A, B, C);',
        '}',
        '',
      ].join('\n'),
    );
    // A repeated MEMBER id takes ordinal 1 (decision 92's walker rule).
    expect(reaching(file)).toEqual([
      'MEMBER:B:1 -> CALL:f:0 variable=B',
      'MEMBER:C:1 -> CALL:f:0 variable=C',
    ]);
  });

  it('a pattern write shadows and a property write does not; an unparenthesized arrow parameter and an own name shadow', async () => {
    const file = await extract(
      [
        'const A = 1;',
        'const x = 2;',
        'const own = 3;',
        'export function arr() {',
        '  [A] = c;',
        '  g(A);',
        '}',
        'export function obj() {',
        '  ({ A } = e);',
        '  g(A);',
        '}',
        'export function prop() {',
        '  A.b = 1;',
        '  g(A);',
        '}',
        'xs.map(x => g(x));',
        'export const h = function* own() {',
        '  g(own);',
        '};',
        'g(x, own);',
        '',
      ].join('\n'),
    );
    expect(reaching(file)).toEqual([
      'MEMBER:A -> CALL:prop:0 variable=A',
      // A2a (decision 416): `g(x)` is METHOD:map()'s call, reached by its PARAM; `g(x, own)` is $root:1.
      'MEMBER:x -> CALL:$root:1 variable=x',
      'MEMBER:own -> CALL:$root:1 variable=own',
      'PARAM:map().x -> CALL:map():0 variable=x',
    ]);
  });

  // Post-implementation (sabotage survivor): a rest parameter's array or object pattern gives no
  // PARAM, so only bindsOutsideBody shadows its names; a rest identifier is a PARAM.
  it("a rest parameter's pattern shadows its names; a rest identifier is a PARAM", async () => {
    const file = await extract(
      [
        'const a = 1;',
        'const b = 2;',
        'export function arr(...[a]) {',
        '  g(a, b);',
        '}',
        'export function obj(...{ length: b }) {',
        '  g(a, b);',
        '}',
        'export function rest(...a) {',
        '  g(a);',
        '}',
        '',
      ].join('\n'),
    );
    expect(reaching(file)).toEqual([
      'MEMBER:b -> CALL:arr:0 variable=b',
      'MEMBER:a -> CALL:obj:0 variable=a',
      'PARAM:rest.a -> CALL:rest:0 variable=a',
    ]);
  });
});

// ── T1 (BMO-167; controller decision 334, citing 233): RefSite.thisMethod, as contract.ts's doc
// states it. Expected values are written by hand from that rule and TypeScript's semantics (an
// arrow keeps its method's `this`; a function expression, a generator or an object-literal method
// rebinds it; a static method's `this` is the constructor; `#` names are lexical; a `private` member
// cannot be redeclared by a subclass). ──

/**
 * Each `call` site whose first name part is `this`, in the file's order: `<id> <nameParts joined by
 * .> <thisMethod or ->`, then ` open` when it carries `thisMethodOpen` (BMO-229 R1i, decision 420).
 * Throws when any other site carries thisMethod, or a site carries thisMethodOpen without it.
 */
function thisCalls(file: ExtractedFile): string[] {
  const stray = file.refSites.filter(
    (s) =>
      s.thisMethod !== undefined &&
      !(s.kind === 'call' && s.nameParts.length === 2 && s.nameParts[0] === 'this'),
  );
  if (stray.length > 0) throw new Error(`thisMethod on ${stray.map((s) => s.id).join(', ')}`);
  const loose = file.refSites.filter(
    (s) => s.thisMethodOpen === true && s.thisMethod === undefined,
  );
  if (loose.length > 0) throw new Error(`thisMethodOpen alone on ${loose.map((s) => s.id).join()}`);
  return file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts[0] === 'this')
    .map(
      (s) =>
        `${bare(file, s.id)} ${s.nameParts.join('.')} ${s.thisMethod ?? '-'}${s.thisMethodOpen === true ? ' open' : ''}`,
    );
}

const M = (cls: string, name: string, path = 'main.ts'): string =>
  `\`${path}\`/${cls}#${name.startsWith('#') ? `\`${name}\`` : name}().`;
/** A class field's MEMBER SYMBOL fqn (`C#h.`; R1i (a2), decision 420). */
const F = (cls: string, name: string, path = 'main.ts'): string =>
  `\`${path}\`/${cls}#${name.startsWith('#') ? `\`${name}\`` : name}.`;

// BMO-229 R1i (controller decision 420, amending 334): an own public or protected method (abstract
// and overload-only included) and the one own class field under N answer too, with thisMethodOpen;
// a method declaring a `this` parameter answers nothing. Expected values from the 420 rule text and
// tsc's getSymbolAtLocation (the static type of `this` is the enclosing class), by hand.
describe("this.m() and the enclosing class's own member (decisions 334 and 420)", () => {
  it('a private or # method (final), a public or protected one (open), from a method, getter, setter or constructor, through arrows only', async () => {
    const file = await extract(
      [
        'export class A {',
        '  private m(): number { return 1; }',
        '  #p(): void {}',
        '  pub(): void {}',
        '  protected prot(): void {}',
        '  constructor() {',
        '    this.m();',
        '  }',
        '  get g(): number {',
        '    return this.m();',
        '  }',
        '  set s(v: number) {',
        '    this.#p();',
        '  }',
        '  n(): void {',
        '    this.m();',
        '    this.#p();',
        '    this.pub();',
        '    this.prot();',
        '    this.missing();',
        '    [1].forEach(() => this.m());',
        '    [1].forEach(() => () => this.#p());',
        '    [1].forEach(function () { this.m(); });',
        '    [1].forEach(function* () { this.m(); });',
        '    const o = { k() { this.m(); } };',
        '    this.m.call(this);',
        '    [1].forEach(() => function () { this.m(); });',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:A.constructor:0 this.m ${M('A', 'm')}`,
      `CALL:A.g:0 this.m ${M('A', 'm')}`,
      `CALL:A.s:0 this.#p ${M('A', '#p')}`,
      `CALL:A.n:0 this.m ${M('A', 'm')}`,
      `CALL:A.n:1 this.#p ${M('A', '#p')}`,
      `CALL:A.n:2 this.pub ${M('A', 'pub')} open`,
      `CALL:A.n:3 this.prot ${M('A', 'prot')} open`,
      'CALL:A.n:4 this.missing -',
      // A2a (decision 416): A.n keeps its five `this` calls, its five forEach calls (5-8, 10) and
      // `this.m.call` (9). Each callback is a METHOD named `forEach()` with ordinals 0-4 by source
      // order; their CALLs share one counter (I7). `o.k` (A1, decision 415) sits between the fourth
      // and the fifth callback, so the second-phase regions run forEach(), :1, :2, :3, o.k, :4.
      // A2b (decision 417): the second and the fifth callbacks return a function, each a METHOD
      // `$return` under the callbacks' scope `A.n.forEach()` (an ordinal is the id's, never the
      // scope's): `A.n.forEach().$return` and `.$return:1`, each declared with its callback, so its
      // region follows its callback's. The second callback itself holds no call, so the CALLs in
      // `A.n.forEach()` renumber 0-2.
      'CALL:A.n:9 this.m.call -',
      // An arrow callback keeps A.n's `this`, also through the arrow it returns.
      `CALL:A.n.forEach():0 this.m ${M('A', 'm')}`,
      `CALL:A.n.forEach().$return:0 this.#p ${M('A', '#p')}`,
      // A function expression and a generator callback rebind `this`.
      'CALL:A.n.forEach():1 this.m -',
      'CALL:A.n.forEach():2 this.m -',
      'CALL:A.n.o.k:0 this.m -',
      // The arrow callback returns a function expression, which rebinds `this`.
      'CALL:A.n.forEach().$return:1 this.m -',
    ]);
  });

  it("static: a static method's `this` reads static members only, an instance body instance ones", async () => {
    const file = await extract(
      [
        'export class S {',
        '  private static s(): void {}',
        '  private i(): void {}',
        '  static #q(): void {}',
        '  static t(): void {',
        '    this.s();',
        '    this.i();',
        '    this.#q();',
        '  }',
        '  u(): void {',
        '    this.s();',
        '    this.i();',
        '  }',
        '  static pubStatic(): void {}',
        '  static w(): void {',
        '    this.pubStatic();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:S.t:0 this.s ${M('S', 's')}`,
      'CALL:S.t:1 this.i -',
      `CALL:S.t:2 this.#q ${M('S', '#q')}`,
      'CALL:S.u:0 this.s -',
      `CALL:S.u:1 this.i ${M('S', 'i')}`,
      `CALL:S.w:0 this.pubStatic ${M('S', 'pubStatic')} open`,
    ]);
  });

  it('every declaration under the name is one method kind of one static-ness, or the one own field', async () => {
    const file = await extract(
      [
        'export abstract class C {',
        '  private h = (): number => 1;',
        '  private get gm(): number { return 1; }',
        '  private both(): void {}',
        '  private static both(): void {}',
        '  private over(a: string): void;',
        '  private over(a: number): void;',
        '  private over(a: unknown): void {}',
        '  private async am(): Promise<void> {}',
        '  private *gen(): Generator<number> {}',
        '  protected abstract ab(): void;',
        '  run(): void {',
        '    this.h();',
        '    this.gm();',
        '    this.both();',
        '    this.over(1);',
        '    this.am();',
        '    this.gen();',
        '    this.ab();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:C.run:0 this.h ${F('C', 'h')} open`,
      'CALL:C.run:1 this.gm -',
      'CALL:C.run:2 this.both -',
      `CALL:C.run:3 this.over ${M('C', 'over')}`,
      `CALL:C.run:4 this.am ${M('C', 'am')}`,
      `CALL:C.run:5 this.gen ${M('C', 'gen')}`,
      `CALL:C.run:6 this.ab ${M('C', 'ab')} open`,
    ]);
  });

  it('each class answers for its own body, a method declared after the call included', async () => {
    const file = await extract(
      [
        'class X {',
        '  private m(): void {}',
        '  a(): void { this.m(); }',
        '}',
        'class Y {',
        '  b(): void { this.m(); }',
        '  private m(): void {}',
        '}',
        'class Z extends X {',
        '  c(): void { this.m(); }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:X.a:0 this.m ${M('X', 'm')}`,
      `CALL:Y.b:0 this.m ${M('Y', 'm')}`,
      'CALL:Z.c:0 this.m -',
    ]);
  });

  // BMO-174 (decision 496b) reworks decision 334's line: a field's initializer runs with the instance
  // as `this`, so `f = this.own()` and the arrow g answer D's private own.
  it('a field initializer and a field arrow answer; a module function and an object literal set none', async () => {
    const file = await extract(
      [
        'export class D {',
        '  private own(): number { return 1; }',
        '  f = this.own();',
        '  g = () => this.own();',
        '}',
        'export function free(this: D): void {',
        '  this.own();',
        '}',
        'const o = { m() {}, n() { this.m(); } };',
        '',
      ].join('\n'),
    );
    // The initializer's call is the module's; g and n are METHODs of their own (decisions 415, 417).
    expect(thisCalls(file).toSorted()).toEqual([
      `CALL:$root:0 this.own ${M('D', 'own')}`,
      `CALL:D.g:0 this.own ${M('D', 'own')}`,
      'CALL:free:0 this.own -',
      'CALL:o.n:0 this.m -',
    ]);
  });

  // Round two (reviews A5-A7, A9, B1, B2, B6): what N must be, and the static-ness through an arrow.
  // BMO-174 (decisions 496b and 496c): a static block and a static field run with the class as `this`.
  it('a public method and a # field answer (open), and a static one from a static block or field; a # getter, a bodiless private, a static member from an instance body: none', async () => {
    const file = await extract(
      [
        'export class N {',
        '  #m(): void {}',
        '  m(): void {}',
        '  #f = (): number => 1;',
        '  get #g(): number { return 1; }',
        '  private x(): void;',
        '  private i(): void {}',
        '  private static s(): void {}',
        '  static #q(): void {}',
        '  static { this.s(); }',
        '  static y = this.s();',
        '  run(): void {',
        '    this.m();',
        '    this.#m();',
        '    this.#f();',
        '    this.#g();',
        '    this.x();',
        '    this.#q();',
        '  }',
        '  static t(): void {',
        '    [1].forEach(() => this.s());',
        '    [1].forEach(() => this.i());',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:$root:0 this.s ${M('N', 's')}`,
      `CALL:$root:1 this.s ${M('N', 's')}`,
      `CALL:N.run:0 this.m ${M('N', 'm')} open`,
      `CALL:N.run:1 this.#m ${M('N', '#m')}`,
      `CALL:N.run:2 this.#f ${F('N', '#f')} open`,
      'CALL:N.run:3 this.#g -',
      'CALL:N.run:4 this.x -',
      'CALL:N.run:5 this.#q -',
      // A2a (decision 416): each arrow callback is a METHOD (N.t.forEach(), N.t.forEach():1, one CALL
      // counter); the arrow keeps the static method's `this`, so `this.s()` still answers N#s().
      `CALL:N.t.forEach():0 this.s ${M('N', 's')}`,
      'CALL:N.t.forEach():1 this.i -',
    ]);
  });

  // Decision 399 (BMO-181): nested class declaration L's method w gets CALL:R.n.L.w:0 (still no thisMethod), and so does class expression K's y (loop 13 decision 591).
  it('a function expression outside an arrow, a nested function, generator or class: none', async () => {
    const file = await extract(
      [
        'export class R {',
        '  private m(): void {}',
        '  n(): void {',
        '    this.m();',
        '    [1].forEach(function () { [2].forEach(() => this.m()); });',
        '    function inner(this: R): void { this.m(); }',
        '    function* gen(this: R): Generator<number> { this.m(); }',
        '    const K = class { y(): void { this.m(); } };',
        '    class L { w(): void { this.m(); } }',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    // The nested function, the generator, class expression K's y and class L's w each rebind `this`, so no thisMethod.
    // A2a (decision 416): the function-expression callback is METHOD:R.n.forEach(); the arrow
    // callback inside it is named through it by T' (R.n + `forEach()`), so it is R.n.forEach():1, and
    // the two share one CALL counter: `[2].forEach` is R.n.forEach():0 and `this.m()` R.n.forEach():1.
    // The second-phase queue holds the forEach statement before inner's and gen's bodies and L's
    // class scan, so the callbacks' regions come after inner's and gen's and before L.w's.
    expect(thisCalls(file)).toEqual([
      `CALL:R.n:0 this.m ${M('R', 'm')}`,
      'CALL:R.n.inner:0 this.m -',
      'CALL:R.n.gen:0 this.m -',
      'CALL:R.n.forEach():1 this.m -',
      'CALL:R.n.K.y:0 this.m -',
      'CALL:R.n.L.w:0 this.m -',
    ]);
  });

  // BMO-229 R1i (decision 420). A class field answers its MEMBER's
  // SYMBOL when it is the only declaration under N and of the region's static-ness; a constructor
  // parameter property is such a field (BMO-263, decision 516).
  it('R1i: a static field from a static body, an instance field from a static body, a static field from an instance body', async () => {
    const file = await extract(
      [
        'export class S {',
        '  static make = (): number => 1;',
        '  inst = (): number => 1;',
        '  static s(): void {',
        '    this.make();',
        '    this.inst();',
        '  }',
        '  i(): void {',
        '    this.make();',
        '    this.inst();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:S.s:0 this.make ${F('S', 'make')} open`,
      'CALL:S.s:1 this.inst -',
      'CALL:S.i:0 this.make -',
      `CALL:S.i:1 this.inst ${F('S', 'inst')} open`,
    ]);
  });

  it('R1i: public overloads answer their one fqn; a public getter: none; a static field beside an instance method is another member (BMO-174, 502)', async () => {
    const file = await extract(
      [
        'export class P {',
        '  ov(a: string): void;',
        '  ov(a: number): void;',
        '  ov(a: unknown): void { void a; }',
        '  get g(): () => void { return () => {}; }',
        '  static m = 1;',
        '  m(): void {}',
        '  run(): void {',
        '    this.ov(1);',
        '    this.g();',
        '    this.m();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:P.run:0 this.ov ${M('P', 'ov')} open`,
      'CALL:P.run:1 this.g -',
      `CALL:P.run:2 this.m ${M('P', 'm')} open`,
    ]);
  });

  // Decision 420 (a2), amended by BMO-174 (decision 502): an instance region reads the instance's h, a
  // field, whatever the class itself holds under that name. Two fields `x` share one SYMBOL, so an edge
  // to it would name the static one too: neither answers.
  it('R1i: an instance field beside a static method answers; beside a static field of its name: none', async () => {
    const file = await extract(
      [
        'export class P {',
        '  h = (): void => {};',
        '  static h(): void {}',
        '  x = (): void => {};',
        '  static x = 1;',
        '  run(): void {',
        '    this.h();',
        '    this.x();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:P.run:0 this.h ${F('P', 'h')} open`,
      'CALL:P.run:1 this.x -',
    ]);
  });

  // Decision 420 (a2): a field's static-ness is its own `static` keyword, before its name, whatever
  // its initializer, annotation, decorators or `#` name say. A static field answers from a static
  // body only, an instance field from an instance body only.
  it('R1i: field static-ness: declared without a value, annotated, `#`, decorated, `static` in the value', async () => {
    const file = await extract(
      [
        'declare function Dec(s: string): PropertyDecorator;',
        'export class S {',
        '  static a: () => void;',
        '  static b: () => number = () => 1;',
        '  static #c = (): number => 1;',
        "  @Dec('static') d = (): number => 1;",
        '  e = (): number => S.static();',
        '  static static(): number { return 1; }',
        '  static s(): void { this.a(); this.b(); this.#c(); this.d(); this.e(); }',
        '  i(): void { this.a(); this.b(); this.#c(); this.d(); this.e(); }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:S.s:0 this.a ${F('S', 'a')} open`,
      `CALL:S.s:1 this.b ${F('S', 'b')} open`,
      `CALL:S.s:2 this.#c ${F('S', '#c')} open`,
      'CALL:S.s:3 this.d -',
      'CALL:S.s:4 this.e -',
      'CALL:S.i:0 this.a -',
      'CALL:S.i:1 this.b -',
      'CALL:S.i:2 this.#c -',
      `CALL:S.i:3 this.d ${F('S', 'd')} open`,
      `CALL:S.i:4 this.e ${F('S', 'e')} open`,
    ]);
  });

  // Decision 420 (2): the `this` parameter is the first parameter, comments aside.
  it('R1i: a `this` parameter after a comment still answers nothing', async () => {
    const file = await extract(
      [
        'interface Bar { step(): void; pub(): void }',
        'export class K {',
        '  private step(): void {}',
        '  pub(): void {}',
        '  m(/* why */ this: Bar): void {',
        '    this.step();',
        '    this.pub();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual(['CALL:K.m:0 this.step -', 'CALL:K.m:1 this.pub -']);
  });

  it('R1i: a method whose first parameter is `this` answers nothing (its `this` is that type, not the class)', async () => {
    const file = await extract(
      [
        'interface Bar { step(): void; pub(): void }',
        'export class K {',
        '  private step(): void {}',
        '  pub(): void {}',
        '  m(this: Bar): void {',
        '    this.step();',
        '    this.pub();',
        '  }',
        '  n(this: Bar, x: number): void {',
        '    this.step();',
        '    [x].forEach(() => this.pub());',
        '  }',
        '  o(x: number): void {',
        '    this.step();',
        '    [x].forEach(() => this.pub());',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      'CALL:K.m:0 this.step -',
      'CALL:K.m:1 this.pub -',
      'CALL:K.n:0 this.step -',
      `CALL:K.o:0 this.step ${M('K', 'step')}`,
      // A2a (decision 416): each forEach arrow is its own lambda METHOD, walked after every other
      // region; the answer through the arrow is unchanged (none under a `this` parameter).
      'CALL:K.n.forEach():0 this.pub -',
      `CALL:K.o.forEach():0 this.pub ${M('K', 'pub')} open`,
    ]);
  });

  it('a constructor parameter property under N is a class field (BMO-263, decision 516)', async () => {
    const file = await extract(
      [
        'export class T {',
        '  constructor(private readonly now: () => number) {}',
        '  t(): number {',
        '    return this.now();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual(['CALL:T.t:0 this.now `main.ts`/T#now. open']);
  });

  it("R1i: a method a subclass overrides answers the enclosing class's declaration (tsc: A.step)", async () => {
    const file = await extract(
      [
        'export class A {',
        '  run(): void {',
        '    this.step();',
        '  }',
        '  step(): void {}',
        '}',
        'export class B extends A {',
        '  step(): void {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([`CALL:A.run:0 this.step ${M('A', 'step')} open`]);
  });

  // Decisions 399 and 420: a class declared in a function or in a method has no `this` region of
  // the enclosing class, so its call never answers the outer class's member. JavaScript answers as
  // TypeScript does (BMO-174, decision 496a).
  it('R1i: a class declared in a function or a method never answers the outer class; JavaScript alike', async () => {
    const file = await extract(
      [
        'export class Outer {',
        '  x(): void {}',
        '  m(): void {',
        '    class Inner {',
        '      y(): void { this.x(); }',
        '    }',
        '    void Inner;',
        '    this.x();',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    expect(thisCalls(file)).toEqual([
      `CALL:Outer.m:0 this.x ${M('Outer', 'x')} open`,
      'CALL:Outer.m.Inner.y:0 this.x -',
    ]);
    const js = await extract(
      ['export class J {', '  pub() {}', '  run() { this.pub(); }', '}', ''].join('\n'),
      'main.js',
    );
    expect(thisCalls(js)).toEqual([`CALL:J.run:0 this.pub ${M('J', 'pub', 'main.js')} open`]);
  });

  it('TSX alike; Python never gets one (no rebindsThis), even for a name `this`', async () => {
    const tsx = await extract(
      ['export class V {', '  private r(): void {}', '  q(): void { this.r(); }', '}', ''].join(
        '\n',
      ),
      'src/v.tsx',
    );
    expect(thisCalls(tsx)).toEqual([`CALL:V.q:0 this.r ${M('V', 'r', 'src/v.tsx')}`]);
    const py = await extract(
      ['class A:', '    def m(self): pass', '    def n(self, this):', '        this.m()', ''].join(
        '\n',
      ),
      'main.py',
    );
    expect(thisCalls(py)).toEqual(['CALL:A.n:0 this.m -']);
    expect([typeof typeScriptAdapter.rebindsThis, typeof tsxAdapter.rebindsThis]).toEqual([
      'function',
      'function',
    ]);
    expect('rebindsThis' in pythonAdapter).toBe(false);
  });
});

// BMO-175 (owner decision 345; controller decisions 345a and 345b; C-EXTRACT, decision 345):
// tree-sitter-typescript 0.23.2 parses `await o.read<T>(c)` as a call whose `function` is the await
// expression `await o.read`, the type arguments and the arguments the call's. tsc 5.9.3 reads an
// AwaitExpression whose operand is a CallExpression with type arguments, so the walker reads that shape
// as decision 224(a)'s one CALL of kind await, ranged over the whole await expression (345 (a)). One row
// per shape the corpus sites hold: cpg bootstrap.ts 112/135/166 (a member call in a declarator),
// bootstrap.ts 210 and falkordb-service admin.ts/graph.ts (a statement, a longer chain), yggdrasil
// upstream.ts 81/109/143 (a bare callee), falkor-store.ts 716 (`return await`) and 386/401/402 (in N1's
// nested regions: nested-calls.test.ts), and beside them a parenthesized await read through `.data` and
// a conditional's two branches. A postfix chain on the shape (`.data`, `[0]`, `!`, `?.`, a call, a tagged
// template) is inside tsc's await: each call of the chain is a CALL over the range tsc gives it, of kind
// call, and the chain's outermost node, when it is a named call, is the await's CALL (345 (b)). Every
// expected value is tsc 5.9.3's reading under tools/ts-tier-oracle.mjs's CALL rule (an await of a named
// call is one CALL at the await; any other named call, `new` or tagged template is its own CALL).
/** Each outermost call of a chain on the awaited call: tsc's AwaitExpression is its CALL (kind await). */
const CHAIN_HEADS = [
  'async function g(o: any, a: any, c: any) {',
  '  await f<Row>(a).then(c);',
  '  await o.read<Row>(c).then(a, c);',
  '  await f<Row>(a).b.c(o);',
  '  await f<Row>(a)?.then(c);',
  '  await f<Row>(a)!.then(c);',
  '  await f<Row>(a)().h(c);',
  '  await f<Row>(a).g<U>(c);',
  '  await this.f<Row>(a).then(c);',
  '  await f<Row>(a).then(c).catch(c);',
  '  const x = await f<Row>(a).then(c).x;',
  '}',
  '',
].join('\n');

const CHAIN_HEAD_CALLS = [
  'g:0 await then recv=f<Row>(a) args=1 2:2-2:25 -> METHOD:g',
  'g:1 call f args=1 2:8-2:17 -> METHOD:g',
  'g:2 await then recv=o.read<Row>(c) args=2 3:2-3:33 -> METHOD:g',
  'g:3 call read recv=o args=1 3:8-3:22 -> METHOD:g',
  'g:4 await c recv=f<Row>(a).b args=1 4:2-4:24 -> METHOD:g',
  'g:5 call f args=1 4:8-4:17 -> METHOD:g',
  'g:6 await then recv=f<Row>(a) args=1 5:2-5:26 -> METHOD:g',
  'g:7 call f args=1 5:8-5:17 -> METHOD:g',
  'g:8 await then recv=f<Row>(a)! args=1 6:2-6:26 -> METHOD:g',
  'g:9 call f args=1 6:8-6:17 -> METHOD:g',
  'g:10 await h recv=f<Row>(a)() args=1 7:2-7:24 -> METHOD:g',
  'g:11 call f args=1 7:8-7:17 -> METHOD:g',
  'g:12 await g recv=f<Row>(a) args=1 8:2-8:25 -> METHOD:g',
  'g:13 call f args=1 8:8-8:17 -> METHOD:g',
  'g:14 await then recv=this.f<Row>(a) args=1 9:2-9:30 -> METHOD:g',
  'g:15 call f recv=this args=1 9:8-9:22 -> METHOD:g',
  'g:16 await catch recv=f<Row>(a).then(c) args=1 10:2-10:34 -> METHOD:g',
  'g:17 call then recv=f<Row>(a) args=1 10:8-10:25 -> METHOD:g',
  'g:18 call f args=1 10:8-10:17 -> METHOD:g',
  'g:19 call then recv=f<Row>(a) args=1 11:18-11:35 -> METHOD:g',
  'g:20 call f args=1 11:18-11:27 -> METHOD:g',
];

describe('BMO-175: an awaited call with type arguments is a CALL of kind await', () => {
  it('a member call, a longer chain, a bare callee, parenthesized, both conditional branches, returned', async () => {
    const file = await extract(
      [
        'async function f(o: any, ctx: any, c: any) {',
        '  const rows = await o.read<Row>(c);',
        '  await ctx.client.raw<string>([c]);',
        "  const r = await getJson<Card>(c, 'card');",
        '  const d = (await o.read<Row>(c, 1)).data;',
        '  const t = c ? await o.a<Row>() : await o.b<Row>(2);',
        '  return await o.q<Row>(c);',
        '}',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      'f:0 await read recv=o args=1 2:15-2:35 -> METHOD:f',
      'f:1 await raw recv=ctx.client args=1 3:2-3:35 -> METHOD:f',
      'f:2 await getJson args=2 4:12-4:42 -> METHOD:f',
      'f:3 await read recv=o args=2 5:13-5:36 -> METHOD:f',
      'f:4 await a recv=o args=0 6:16-6:32 -> METHOD:f',
      'f:5 await b recv=o args=1 6:35-6:52 -> METHOD:f',
      'f:6 await q recv=o args=1 7:9-7:26 -> METHOD:f',
    ]);
    // Each call site at its last callee segment (I20); the type arguments are not the callee. `o` and
    // `ctx` are parameters, so a call through them is `local` (decision 232); getJson is not bound here.
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:f:0 call o.read @2:23 METHOD:f local',
      'CALL:f:1 call ctx.client.raw @3:19 METHOD:f local',
      'CALL:f:2 call getJson @4:18 METHOD:f',
      'CALL:f:3 call o.read @5:21 METHOD:f local',
      'CALL:f:4 call o.a @6:24 METHOD:f local',
      'CALL:f:5 call o.b @6:43 METHOD:f local',
      'CALL:f:6 call o.q @7:17 METHOD:f local',
    ]);
    // A member callee keeps its receiver and receiver-type sites, at the receiver's token (I12).
    expect(sites(file).filter((s) => s.startsWith('CALL:f:0'))).toEqual(
      withReceiver('CALL:f:0 call o.read @2:23 METHOD:f local', 'o @2:21'),
    );
  });

  it('a call in the awaited callee or its arguments is its own CALL; `!` on the callee; a chain on a callee that is no name', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  await o.get(a).read<Row>(h(c));',
        '  await o.get(a).read<Row>(c).then(c);',
        '  await f!<Row>(a);',
        '  await f<Row>(h(a));',
        '  await o.m().read<Row>(c);',
        '  await f<Row>(await k<Row>(a));',
        '  await f()<Row>(a).then(c);',
        '}',
        '',
      ].join('\n'),
    );
    // tsc 5.9.3: the await's call is the CALL, and a call in its callee or its arguments is its own; `!`
    // reads through (decision 224(b)); on `f()<Row>(a)`, whose callee is no name, the chain's `then` is
    // the await's CALL and f() is its own.
    expect(calls(file)).toEqual([
      'g:0 await read recv=o.get(a) args=1 2:2-2:32 -> METHOD:g',
      'g:1 call get recv=o args=1 2:8-2:16 -> METHOD:g',
      'g:2 call h args=1 2:27-2:31 -> METHOD:g',
      'g:3 await then recv=o.get(a).read<Row>(c) args=1 3:2-3:37 -> METHOD:g',
      'g:4 call read recv=o.get(a) args=1 3:8-3:29 -> METHOD:g',
      'g:5 call get recv=o args=1 3:8-3:16 -> METHOD:g',
      'g:6 await f args=1 4:2-4:18 -> METHOD:g',
      'g:7 await f args=1 5:2-5:20 -> METHOD:g',
      'g:8 call h args=1 5:15-5:19 -> METHOD:g',
      'g:9 await read recv=o.m() args=1 6:2-6:26 -> METHOD:g',
      'g:10 call m recv=o args=0 6:8-6:13 -> METHOD:g',
      'g:11 await f args=1 7:2-7:31 -> METHOD:g',
      'g:12 await k args=1 7:15-7:30 -> METHOD:g',
      'g:13 await then recv=f()<Row>(a) args=1 8:2-8:27 -> METHOD:g',
      'g:14 call f args=0 8:8-8:11 -> METHOD:g',
    ]);
    expect(sites(file)).toEqual([
      'CALL:g:0 call read @2:17 METHOD:g computed',
      ...withReceiver('CALL:g:1 call o.get @2:10 METHOD:g local', 'o @2:8'),
      'CALL:g:2 call h @2:27 METHOD:g',
      'CALL:g:3 call then @3:30 METHOD:g computed',
      'CALL:g:4 call read @3:17 METHOD:g computed',
      ...withReceiver('CALL:g:5 call o.get @3:10 METHOD:g local', 'o @3:8'),
      'CALL:g:6 call f @4:8 METHOD:g',
      'CALL:g:7 call f @5:8 METHOD:g',
      'CALL:g:8 call h @5:15 METHOD:g',
      'CALL:g:9 call read @6:14 METHOD:g computed',
      ...withReceiver('CALL:g:10 call o.m @6:10 METHOD:g local', 'o @6:8'),
      'CALL:g:11 call f @7:8 METHOD:g',
      'CALL:g:12 call k @7:21 METHOD:g',
      'CALL:g:13 call then @8:20 METHOD:g computed',
      'CALL:g:14 call f @8:8 METHOD:g',
    ]);
  });

  it('a postfix chain on it is inside the await: each call of the chain over the range tsc gives it', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  const d = await o.read<Row>(c).data;',
        '  const e = await f<Row>(a)[0];',
        '  const n = await f<Row>(a)!;',
        '  const p = await f<Row>(a)?.x;',
        '  await m<Row>(a)();',
        '  await f<Row>(a)()();',
        '  await f<Row>(a)<U>(c);',
        '  const t = c ? await f<Row>(a).x : 1;',
        '}',
        '',
      ].join('\n'),
    );
    // No await of a named call: the chain's outer calls have a call as callee (no name, decision 224(b)).
    expect(calls(file)).toEqual([
      'g:0 call read recv=o args=1 2:18-2:32 -> METHOD:g',
      'g:1 call f args=1 3:18-3:27 -> METHOD:g',
      'g:2 call f args=1 4:18-4:27 -> METHOD:g',
      'g:3 call f args=1 5:18-5:27 -> METHOD:g',
      'g:4 call m args=1 6:8-6:17 -> METHOD:g',
      'g:5 call f args=1 7:8-7:17 -> METHOD:g',
      'g:6 call f args=1 8:8-8:17 -> METHOD:g',
      'g:7 call f args=1 9:22-9:31 -> METHOD:g',
    ]);
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:g:0 call o.read @2:20 METHOD:g local',
      'CALL:g:1 call f @3:18 METHOD:g',
      'CALL:g:2 call f @4:18 METHOD:g',
      'CALL:g:3 call f @5:18 METHOD:g',
      'CALL:g:4 call m @6:8 METHOD:g',
      'CALL:g:5 call f @7:8 METHOD:g',
      'CALL:g:6 call f @8:8 METHOD:g',
      'CALL:g:7 call f @9:22 METHOD:g',
    ]);
  });

  it("the chain's outermost named call is the await's CALL; its receiver is the chain as tsc reads it", async () => {
    const file = await extract(CHAIN_HEADS);
    expect(calls(file)).toEqual(CHAIN_HEAD_CALLS);
    // The outer call's receiver is a call (computed, decision 224(b)); `o` is a parameter (local).
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:g:0 call then @2:18 METHOD:g computed',
      'CALL:g:1 call f @2:8 METHOD:g',
      'CALL:g:2 call then @3:23 METHOD:g computed',
      'CALL:g:3 call o.read @3:10 METHOD:g local',
      'CALL:g:4 call c @4:20 METHOD:g computed',
      'CALL:g:5 call f @4:8 METHOD:g',
      'CALL:g:6 call then @5:19 METHOD:g computed',
      'CALL:g:7 call f @5:8 METHOD:g',
      'CALL:g:8 call then @6:19 METHOD:g computed',
      'CALL:g:9 call f @6:8 METHOD:g',
      'CALL:g:10 call h @7:20 METHOD:g computed',
      'CALL:g:11 call f @7:8 METHOD:g',
      'CALL:g:12 call g @8:18 METHOD:g computed',
      'CALL:g:13 call f @8:8 METHOD:g',
      'CALL:g:14 call then @9:23 METHOD:g computed',
      'CALL:g:15 call this.f @9:13 METHOD:g',
      'CALL:g:16 call catch @10:26 METHOD:g computed',
      'CALL:g:17 call then @10:18 METHOD:g computed',
      'CALL:g:18 call f @10:8 METHOD:g',
      'CALL:g:19 call then @11:28 METHOD:g computed',
      'CALL:g:20 call f @11:18 METHOD:g',
    ]);
    // Receiver sites: only a name-chain receiver has them (I12), o.read's and this.f's; a computed head has none.
    expect(sites(file).filter((s) => !s.includes(' call '))).toEqual([
      ...withReceiver('CALL:g:3 call o.read @3:10 METHOD:g local', 'o @3:8').slice(1),
      ...withReceiver('CALL:g:15 call this.f @9:13 METHOD:g', 'this @9:8').slice(1),
    ]);
  });

  it('tsx reads each chain as typescript does', async () => {
    expect(calls(await extract(CHAIN_HEADS, 'main.tsx'))).toEqual(CHAIN_HEAD_CALLS);
  });

  it('a tagged template on it, calls in an inline function in it, a comment after `await`', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  await f<Row>(a)`t`;',
        '  await f<Row>(a).g`x${c}`;',
        '  await f<Row>(() => h(a)).then(c);',
        '  await f<Row>(a).then(() => k<U>(c));',
        '  await /* c */ f<Row>(a).then(c);',
        '}',
        '',
      ].join('\n'),
    );
    // A tagged template is no CallExpression, so an await of one is no await CALL (the tag is the CALL).
    expect(calls(file)).toEqual([
      'g:0 call f args=1 2:8-2:17 -> METHOD:g',
      'g:1 call g recv=f<Row>(a) args=2 3:8-3:26 -> METHOD:g',
      'g:2 call f args=1 3:8-3:17 -> METHOD:g',
      'g:3 await then recv=f<Row>(() => h(a)) args=1 4:2-4:34 -> METHOD:g',
      'g:4 call f args=1 4:8-4:26 -> METHOD:g',
      'g:5 await then recv=f<Row>(a) args=1 5:2-5:37 -> METHOD:g',
      'g:6 call f args=1 5:8-5:17 -> METHOD:g',
      'g:7 await then recv=f<Row>(a) args=1 6:2-6:33 -> METHOD:g',
      'g:8 call f args=1 6:16-6:25 -> METHOD:g',
      // A2a (decision 416): each arrow is a call argument as tsc reads it (`f<Row>(..)`'s, through
      // the misbound view, and `.then(..)`'s), so a METHOD named by its callee, walked after g.
      'g.f():0 call h args=1 4:21-4:25 -> METHOD:g.f()',
      'g.then():0 call k args=1 5:29-5:36 -> METHOD:g.then()',
    ]);
  });

  it('nothing broader: no type arguments, a callee that is no name, new, ?.<T>, a comment', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  await f(a);',
        '  await f(a).then(c);',
        '  (await f<Row>(a)).then(c);',
        '  await (f)<Row>(a);',
        '  await o[0]<Row>(a);',
        '  (await f)<Row>(a);',
        '  await new X<Row>(a);',
        '  await o.f?.<Row>(a);',
        '  await f()<Row>(a);',
        '  await /* c */ f<Row>(a);',
        '}',
        '',
      ].join('\n'),
    );
    // Parentheses end a chain: line 4's await is the inner CALL. Line 5 awaits a call of f (loop 13 decision
    // 628). `o[0]` and `(await f)` are no name: no CALL. `await f()<Row>(a)`: the call `f()` is the callee, no name, so the only CALL is f().
    expect(calls(file)).toEqual([
      'g:0 await f args=1 2:2-2:12 -> METHOD:g',
      'g:1 await then recv=f(a) args=1 3:2-3:20 -> METHOD:g',
      'g:2 call f args=1 3:8-3:12 -> METHOD:g',
      'g:3 call then recv=(await f<Row>(a)) args=1 4:2-4:27 -> METHOD:g',
      'g:4 await f args=1 4:3-4:18 -> METHOD:g',
      'g:5 await f args=1 5:2-5:19 -> METHOD:g',
      'g:6 new X args=1 8:8-8:21 -> METHOD:g',
      'g:7 await f recv=o args=1 9:2-9:21 -> METHOD:g',
      'g:8 call f args=0 10:8-10:11 -> METHOD:g',
      'g:9 await f args=1 11:2-11:25 -> METHOD:g',
    ]);
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:g:0 call f @2:8 METHOD:g',
      'CALL:g:1 call then @3:13 METHOD:g computed',
      'CALL:g:2 call f @3:8 METHOD:g',
      'CALL:g:3 call then @4:20 METHOD:g computed',
      'CALL:g:4 call f @4:9 METHOD:g',
      'CALL:g:5 call f @5:9 METHOD:g',
      'CALL:g:6 call X @8:12 METHOD:g',
      'CALL:g:7 call o.f @9:10 METHOD:g local',
      'CALL:g:8 call f @10:8 METHOD:g',
      'CALL:g:9 call f @11:16 METHOD:g',
    ]);
  });

  it('REACHING_DEF from a PARAM to each call of the chain whose argument it is', async () => {
    const file = await extract(
      ['export async function g(c: any) {', '  return await f<Row>(c).then(c);', '}', ''].join(
        '\n',
      ),
    );
    expect(calls(file)).toEqual([
      'g:0 await then recv=f<Row>(c) args=1 2:9-2:32 -> METHOD:g',
      'g:1 call f args=1 2:15-2:24 -> METHOD:g',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:g.c -> CALL:g:0 variable=c',
      'PARAM:g.c -> CALL:g:1 variable=c',
    ]);
  });

  // Decision 224's damage rule: an ERROR in the await (between `await` and the callee) gives no CALL,
  // for the awaited call and for a chain on it; an ERROR beside the callee (`o.<Row>`) gives none too.
  it('beside a syntax error in the await or the callee, no CALL; a call inside it is read as itself', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  await ) f<Row>(h(a));',
        '  await ) f<Row>(a).then(h(c));',
        '  await o.<Row>(a);',
        '}',
        '',
      ].join('\n'),
    );
    // A damaged shape, and a chain on one, is descended ordinarily, not stopped (decision 224's damage
    // rule): f and then give no CALL, and h, whose callee is clean, is its own CALL (tsc's spans).
    expect([file.syntaxError, calls(file)]).toEqual([
      '2:8 error',
      ['g:0 call h args=1 2:17-2:21 -> METHOD:g', 'g:1 call h args=1 3:25-3:29 -> METHOD:g'],
    ]);
  });
});

// D2 (BMO-185; owner decision 346, controller decisions 346d and 346e), family 1: 0.23.2 binds a
// generic call under a prefix or binary operator (`!o.get<Row>()` read as `(!o.get)<Row>()`, with no
// ERROR). tsc binds a call tighter than every prefix and binary operator, so the walker reads the call
// as the innermost operator's operand's (C-EXTRACT). Every expected row is tsc 5.9.3's: its
// CallExpression (or decision 224's AwaitExpression of one), its span, by Pass B's rules; the FILE is
// clean, as tsc reads each with no diagnostic. The first 15 rows were R1's it.fails rows (decision 345b
// Q1); their plain twins, which pinned no CALL, are replaced by these (decision 346d (f)). The rest are
// D2's sweep: a prefix update, `**`, `>>>`, a binary spine, `!` before and after, a chain with a second
// generic call, a new with no arguments, an await of `!`, a call in the arguments, a subscript and a
// member chain, an inline arrow's body.
const FAMILY_1: readonly (readonly [string, readonly string[]])[] = [
  ['const y = !o.get<Row>().y;', ['g:0 call get recv=o args=0 2:13-2:25 -> METHOD:g']],
  ['const y = typeof f<Row>();', ['g:0 call f args=0 2:19-2:27 -> METHOD:g']],
  ['void h<Row>(a);', ['g:0 call h args=1 2:7-2:16 -> METHOD:g']],
  ['const y = -k<Row>();', ['g:0 call k args=0 2:13-2:21 -> METHOD:g']],
  ['const y = +f<Row>();', ['g:0 call f args=0 2:13-2:21 -> METHOD:g']],
  ['const y = ~f<Row>();', ['g:0 call f args=0 2:13-2:21 -> METHOD:g']],
  ['const y = a + make<Row>(1).v;', ['g:0 call make args=1 2:16-2:28 -> METHOD:g']],
  ['const y = a * f<Row>();', ['g:0 call f args=0 2:16-2:24 -> METHOD:g']],
  ['delete o.f<Row>().x;', ['g:0 call f recv=o args=0 2:9-2:19 -> METHOD:g']],
  ['const y = !await f<Row>(a);', ['g:0 await f args=1 2:13-2:28 -> METHOD:g']],
  ['void await f<Row>(a);', ['g:0 await f args=1 2:7-2:22 -> METHOD:g']],
  ['const y = typeof await f<Row>(a);', ['g:0 await f args=1 2:19-2:34 -> METHOD:g']],
  ['await await f<Row>(a);', ['g:0 await f args=1 2:8-2:23 -> METHOD:g']],
  ['const y = a + await g<Row>(c);', ['g:0 await g args=1 2:16-2:31 -> METHOD:g']],
  [
    'const y = await f<Row>(a) + await g<Row>(c);',
    ['g:0 await f args=1 2:12-2:27 -> METHOD:g', 'g:1 await g args=1 2:30-2:45 -> METHOD:g'],
  ],
  ['++f<Row>(a).x;', ['g:0 call f args=1 2:4-2:13 -> METHOD:g']],
  ['--o.m<Row>(a).x;', ['g:0 call m recv=o args=1 2:4-2:15 -> METHOD:g']],
  ['const y = a ** f<Row>(a);', ['g:0 call f args=1 2:17-2:26 -> METHOD:g']],
  ['const y = a >>> f<Row>(a);', ['g:0 call f args=1 2:18-2:27 -> METHOD:g']],
  ['const y = a * c + f<Row>(a);', ['g:0 call f args=1 2:20-2:29 -> METHOD:g']],
  ['const y = !a + f<Row>(c);', ['g:0 call f args=1 2:17-2:26 -> METHOD:g']],
  ['const y = !f<Row>(a)!;', ['g:0 call f args=1 2:13-2:22 -> METHOD:g']],
  ['const y = !f!<Row>(a);', ['g:0 call f args=1 2:13-2:23 -> METHOD:g']],
  ['const y = !f<Row>(a)(c);', ['g:0 call f args=1 2:13-2:22 -> METHOD:g']],
  [
    'const y = !o.m<Row>(a).n<U>(c);',
    [
      'g:0 call n recv=o.m<Row>(a) args=1 2:13-2:32 -> METHOD:g',
      'g:1 call m recv=o args=1 2:13-2:24 -> METHOD:g',
    ],
  ],
  ['const y = new f!<Row>(a);', ['g:0 new f args=1 2:12-2:26 -> METHOD:g']],
  ['await !f<Row>(a);', ['g:0 call f args=1 2:9-2:18 -> METHOD:g']],
  [
    'const y = !f<Row>(h(a));',
    ['g:0 call f args=1 2:13-2:25 -> METHOD:g', 'g:1 call h args=1 2:20-2:24 -> METHOD:g'],
  ],
  ['const y = typeof o.p.m<Row>(a)[0];', ['g:0 call m recv=o.p args=1 2:19-2:32 -> METHOD:g']],
  ['const y = !await o.m<Row>(a).n;', ['g:0 call m recv=o args=1 2:19-2:30 -> METHOD:g']],
  // A2a (decision 416): the arrow is METHOD:g.h(), so f is its call.
  [
    'h(() => !f<Row>(a));',
    ['g:0 call h args=1 2:2-2:21 -> METHOD:g', 'g.h():0 call f args=1 2:11-2:20 -> METHOD:g.h()'],
  ],
  // Round two (the reviews): a type assertion on the spine, through `!` (call(non_null(type_assertion))).
  ['const y = <X>f!<Row>(a);', ['g:0 call f args=1 2:15-2:25 -> METHOD:g']],
];

/** One form as the only statement of `async function g(o: any, a: any, c: any)`. */
const inG = (form: string): string =>
  ['async function g(o: any, a: any, c: any) {', `  ${form}`, '}', ''].join('\n');

describe('D2 family 1: a generic call 0.23.2 binds under an operator is read as tsc reads it', () => {
  for (const [form, rows] of FAMILY_1) {
    it(`${form} is a clean FILE with tsc's CALLs`, async () => {
      const file = await extract(inG(form));
      expect([file.syntaxError, calls(file)]).toEqual([undefined, rows]);
    });
  }

  it('a call read through the view carries its ref sites and REACHING_DEF as any CALL', async () => {
    const file = await extract(inG('const y = !o.m<Row>(a).n<U>(c);'));
    // tsc: n's receiver is a call (computed, no receiver sites); m's is the PARAM o (local).
    expect(sites(file)).toEqual([
      'CALL:g:0 call n @2:25 METHOD:g computed',
      ...withReceiver('CALL:g:1 call o.m @2:15 METHOD:g local', 'o @2:13'),
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:g.c -> CALL:g:0 variable=c',
      'PARAM:g.a -> CALL:g:1 variable=a',
    ]);
  });

  // Decision 224's damage rule, as R1's for `await ) f<Row>(..)`: a direct ERROR in an operator on the
  // way from the call to its callee gives no view, so the call is descended ordinarily: f, whose callee
  // is then the operator, gives no CALL, and h, whose callee is clean, is its own CALL (tsc's span).
  it('a direct syntax error in an operator on the way gives no view; a clean call inside is read as itself', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  const y = !) f<Row>(h(a));',
        '  const z = a + ) f<Row>(h(c));',
        '}',
        '',
      ].join('\n'),
    );
    expect([file.syntaxError, calls(file)]).toEqual([
      '2:13 error',
      ['g:0 call h args=1 2:22-2:26 -> METHOD:g', 'g:1 call h args=1 3:25-3:29 -> METHOD:g'],
    ]);
  });

  // Round two (the reviews): the ERROR in an inner operator, under a clean one, gives no view either.
  it('a direct syntax error in an inner operator on the way gives no view', async () => {
    const file = await extract(
      [
        'async function g(o: any, a: any, c: any) {',
        '  const y = !!) f<Row>(h(a));',
        '  const z = a + !) f<Row>(h(c));',
        '}',
        '',
      ].join('\n'),
    );
    expect([file.syntaxError, calls(file)]).toEqual([
      '2:14 error',
      ['g:0 call h args=1 2:23-2:27 -> METHOD:g', 'g:1 call h args=1 3:26-3:30 -> METHOD:g'],
    ]);
  });

  // Round two (the reviews): tsx gives the same spines, so the tsx adapter reads them alike (a type
  // assertion's `<X>` is JSX there, so those rows are typescript's only).
  for (const [form, rows] of FAMILY_1.filter(([f]) => !f.includes('<X>'))) {
    it(`tsx: ${form} is a clean FILE with tsc's CALLs`, async () => {
      const file = await extract(inG(form), 'main.tsx');
      expect([file.syntaxError, calls(file)]).toEqual([undefined, rows]);
    });
  }
});

// D2 family 2 (decision 346e Q4, a change to 346d (f)): R1's 16th row is no family-1 shape. 0.23.2
// reads `<X>await f<Row>(a)` as `(<X>await f) < Row > (a)`, comparisons whose type arguments are gone
// from the tree, so no view repairs it: the FILE is marked damaged, kind `misread`, at that `<`
// (typescript-misread.test.ts holds the family).
describe("D2 family 2: R1's `<X>await f<Row>(a)`", () => {
  it('marks its FILE misread at the `<` after f', async () => {
    const file = await extract(inG('const y = <X>await f<Row>(a);'));
    expect(file.syntaxError).toBe('2:22 misread');
  });
});
