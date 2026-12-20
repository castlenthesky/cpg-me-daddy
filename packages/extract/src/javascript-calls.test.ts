// JavaScript call sites on real trees (BMO-170 part 1, sprint J1; controller decision 338 and its S1
// answer C1), through the Extractor. Expected values were written by hand from:
// - the J1 checkpoint: a JavaScript call is read by the TypeScript adapter's rules (decisions 224,
//   227, 232, 234, 224(c); typescript-calls.test.ts holds their forms): a CALL per call, `new`,
//   decorator and await of a call, with callee_name, receiver_text (a member call's object as
//   written), args_count and kind; IN_SCOPE to the enclosing METHOD, else the MODULE; ids counted in
//   pre-order per region; an optional call is the call; a tagged template calls its tag with the
//   template and each substitution as its args; a JSX element is no CALL; no CALLS edge from extract
//   (writesCallEdges false); a call site whose first name part a binding of an enclosing scope may
//   bind is boundLocally; sparse REACHING_DEF from a METHOD's PARAM or an earlier module const;
// - the javascript grammar's own shapes: an optional call's `?.` is a named optional_chain child, a
//   method's and a field's decorators are its own children, `using` is a using_declaration;
// - RefSite.thisMethod reads a JavaScript file as a TypeScript one (BMO-174, decision 496a, which
//   builds the checkpoint's part 3); class-this.test.ts has its forms;
// - answer C1.1: a require() that binds below module level stays a CALL, so its local is bound there.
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
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** An id without its `file:<path>:` prefix. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

/**
 * Each CALL as `<scope>:<n> <kind> <callee_name>[ recv=<receiver_text>] args=<args_count> <range> ->
 * <its one IN_SCOPE target>`, in node order.
 */
const calls = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const p = n.properties;
      const scopes = file.edges
        .filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id)
        .map((e) => bare(file, e.to.key));
      const recv = p['receiver_text'] === undefined ? '' : ` recv=${String(p['receiver_text'])}`;
      return `${bare(file, n.id).slice('CALL:'.length)} ${String(p['kind'])} ${String(p['callee_name'])}${recv} args=${String(p['args_count'])} ${formatRange(n.range)} -> ${scopes.join(',')}`;
    });

/** Each REACHING_DEF as `<source> -> <CALL> variable=<name>`, sorted. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties['variable'])}`,
    )
    .toSorted();

/** The name chain of every call site marked boundLocally, in order. */
const local = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.boundLocally === true)
    .map((s) => s.nameParts.join('.'));

describe('calls, by the TypeScript rules (decisions 224, 227)', () => {
  it('a call, new, an optional member call and await; IN_SCOPE; REACHING_DEF from a PARAM; no CALLS', async () => {
    const file = await extract(
      [
        'function main(argv) {',
        '  const db = new Database(argv);',
        '  db.connect?.(argv[0]);',
        '  return await api.load(db);',
        '}',
        'main(process.argv);',
        '',
      ].join('\n'),
    );
    expect(calls(file)).toEqual([
      'main:0 new Database args=1 2:13-2:31 -> METHOD:main',
      'main:1 call connect recv=db args=1 3:2-3:23 -> METHOD:main',
      'main:2 await load recv=api args=1 4:9-4:27 -> METHOD:main',
      '$root:0 call main args=1 6:0-6:18 -> MODULE:$root',
    ]);
    // db is main's own const: it shadows, so only argv reaches.
    expect(reaching(file)).toEqual(['PARAM:main.argv -> CALL:main:0 variable=argv']);
    // writesCallEdges false: main() is a same-file call, and still no CALLS edge from extract.
    expect(file.edges.filter((e) => e.type === 'CALLS')).toEqual([]);
    expect(file.symbols.map((s) => s.fqn)).toEqual(['`main.js`/', '`main.js`/main().']);
  });

  // Decision 444 (sprint 11D) reverses A3: the JSX attribute's arrow is METHOD A.render.onClick
  // (decision 417), walked after every other region, as TypeScript reads the same source in .tsx.
  it('super, this and a private method, a tagged template; JSX is no CALL; an attribute arrow is a METHOD; thisMethod on the # calls (part 3)', async () => {
    const file = await extract(
      [
        'class A extends B {',
        '  constructor() {',
        '    super(1);',
        '    this.#init();',
        '  }',
        '  #init() {',
        '    return html`<p>${this.name()}</p>`;',
        '  }',
        '  render() {',
        '    return <div onClick={() => this.#init()}>{fmt(this.v)}</div>;',
        '  }',
        '}',
        '',
      ].join('\n'),
      'a.jsx',
    );
    expect(calls(file)).toEqual([
      'A.constructor:0 call super args=1 3:4-3:12 -> METHOD:A.constructor',
      'A.constructor:1 call #init recv=this args=0 4:4-4:16 -> METHOD:A.constructor',
      'A.#init:0 call html args=2 7:11-7:38 -> METHOD:A.#init',
      'A.#init:1 call name recv=this args=0 7:21-7:32 -> METHOD:A.#init',
      'A.render:0 call fmt args=1 10:46-10:57 -> METHOD:A.render',
      'A.render.onClick:0 call #init recv=this args=0 10:31-10:43 -> METHOD:A.render.onClick',
    ]);
    // `this.name()`: A declares no name, so it is an inherited call and has no thisMethod.
    expect(
      file.refSites
        .filter((s) => s.thisMethod !== undefined)
        .map((s) => `${s.nameParts.join('.')} ${String(s.thisMethod)}`),
    ).toEqual(['this.#init `a.jsx`/A#`#init`().', 'this.#init `a.jsx`/A#`#init`().']);
  });

  it('an await of a tagged template is no await of a call: the tag call is its own CALL (decision 346b)', async () => {
    const file = await extract(
      [
        'async function g(o, t, x) {',
        '  await t`a${x}`;',
        '  await o.sql`q`;',
        '  const s = await o.sql`q`.then(t);',
        '}',
        '',
      ].join('\n'),
    );
    // tsc 5.9.3 reads a TaggedTemplateExpression, which is no CallExpression (as for TypeScript).
    expect(calls(file)).toEqual([
      'g:0 call t args=2 2:8-2:16 -> METHOD:g',
      'g:1 call sql recv=o args=1 3:8-3:16 -> METHOD:g',
      'g:2 await then recv=o.sql`q` args=1 4:12-4:34 -> METHOD:g',
      'g:3 call sql recv=o args=1 4:18-4:26 -> METHOD:g',
    ]);
  });

  it("decorators of a class, a method and a field are CALLs of kind decorator, in the class's region", async () => {
    const file = await extract('@sealed\nclass A {\n  @log() m() {}\n  @inject svc;\n}\n');
    expect(calls(file)).toEqual([
      '$root:0 decorator sealed args=0 1:0-1:7 -> MODULE:$root',
      '$root:1 decorator log args=0 3:2-3:8 -> MODULE:$root',
      '$root:2 decorator inject args=0 4:2-4:9 -> MODULE:$root',
    ]);
  });

  it("a `using` declaration's initializer is walked: its call is a CALL", async () => {
    const file = await extract('using r = open();\n');
    expect(calls(file)).toEqual(['$root:0 call open args=0 1:10-1:16 -> MODULE:$root']);
  });

  it('REACHING_DEF from a module const declared before the region', async () => {
    const file = await extract('const limit = 10;\nfunction f(x) {\n  return g(x, limit);\n}\n');
    expect(calls(file)).toEqual(['f:0 call g args=2 3:9-3:20 -> METHOD:f']);
    expect(reaching(file)).toEqual([
      'MEMBER:limit -> CALL:f:0 variable=limit',
      'PARAM:f.x -> CALL:f:0 variable=x',
    ]);
  });
});

describe('require() and local bindings (answer C1.1)', () => {
  it('a module-level F1 binds the module (no CALL); a function-level one is a CALL whose local is bound there', async () => {
    const file = await extract(
      [
        "const fs = require('fs');",
        'function read(p) {',
        "  const path = require('path');",
        '  return fs.readFileSync(path.join(p));',
        '}',
        "fs.existsSync('x');",
        '',
      ].join('\n'),
      'main.cjs',
    );
    expect(calls(file)).toEqual([
      'read:0 call require args=1 3:15-3:30 -> METHOD:read',
      'read:1 call readFileSync recv=fs args=1 4:9-4:38 -> METHOD:read',
      'read:2 call join recv=path args=1 4:25-4:37 -> METHOD:read',
      '$root:0 call existsSync recv=fs args=1 6:0-6:18 -> MODULE:$root',
    ]);
    // path is read's own const; fs is the module's import binding, bound in no function.
    expect(local(file)).toEqual(['path.join']);
    expect(reaching(file)).toEqual(['PARAM:read.p -> CALL:read:2 variable=p']);
    expect(file.nodes.filter((n) => n.label === 'IMPORT').map((n) => bare(file, n.id))).toEqual([
      'IMPORT:$root:0',
    ]);
  });
});

// r2 (reviews A 1 and B D1): a JavaScript parameter sits directly under formal_parameters (an
// identifier, assignment_pattern, object_pattern, array_pattern or rest_pattern), never in TS's
// required_parameter. It still binds in its function's scope (boundLocally) and shadows in REACHING_DEF
// (decision 224(c); typescript-calls.test.ts pins both for TypeScript).
describe('JavaScript parameters bind in their scope (r2)', () => {
  it('every binding form marks a bare name or a dotted chain by its first part (ported from TypeScript)', async () => {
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
    // t and open are bound nowhere in forms; `using` binds through its variable_declarator.
    expect(local(file)).toEqual([
      'p.x.y',
      'd',
      'e',
      'r',
      'k',
      'i',
      'err',
      'inner',
      'Local',
      'hoisted',
      'res.close',
    ]);
  });

  it('a plain, default, destructured and rest parameter, and an arrow pattern with a default, mark their sites', async () => {
    const file = await extract(
      [
        'const limit = 10;',
        'function f(a, b = 1, { c }, [d], ...e) {',
        '  a.x(); b.x(); c.x(); d.x(); e.x();',
        '  return g(limit);',
        '}',
        'function h({ limit }) {',
        '  return g(limit);',
        '}',
        'const k = (p, { q } = {}) => p.x(q);',
        '',
      ].join('\n'),
    );
    expect(local(file)).toEqual(['a.x', 'b.x', 'c.x', 'd.x', 'e.x', 'p.x']);
    // f's is the control; h's `limit` is its destructured parameter's; a receiver reaches nothing.
    expect(reaching(file)).toEqual(['MEMBER:limit -> CALL:f:5 variable=limit']);
  });

  // Decision 444 (sprint 11D) reverses A3: the callback is METHOD f.map() (decision 416) with its own
  // PARAM A, which reaches its own call (decision 339b); the module const A still reaches nothing.
  it("REACHING_DEF: a plain or rest parameter reaches; a pattern shadows; a callback's parameter reaches its own call", async () => {
    const file = await extract(
      [
        'const A = 1;',
        'const d = 4;',
        'export function f(x, { d }, [e], ...r) {',
        '  xs.map((A) => g(A));',
        '  g(x, d, e, r);',
        '}',
        '',
      ].join('\n'),
    );
    expect(reaching(file)).toEqual([
      'PARAM:f.map().A -> CALL:f.map():0 variable=A',
      'PARAM:f.r -> CALL:f:1 variable=r',
      'PARAM:f.x -> CALL:f:1 variable=x',
    ]);
  });
});

// r2 (review A 8): "MEMBER initializers (module- or class-level)" are walked in `$root`, a field's
// decorator before its value (typescript-calls.test.ts). Decision 444 (sprint 11D) reverses the
// detached field arrow for JavaScript: a field_definition's function is METHOD C.y (decision 417),
// walked after every other region, as TypeScript reads the same source.
describe('class fields (r2)', () => {
  it("a field's decorator and initializer are `$root`'s calls; a field arrow is METHOD C.y", async () => {
    const file = await extract('class C {\n  @dec() x = make();\n  y = () => run();\n}\n');
    expect(calls(file)).toEqual([
      '$root:0 decorator dec args=0 2:2-2:8 -> MODULE:$root',
      '$root:1 call make args=0 2:13-2:19 -> MODULE:$root',
      'C.y:0 call run args=0 3:12-3:17 -> METHOD:C.y',
    ]);
  });
});

/** Each base ref site as `<id> base <name chain> @<line>:<column> <scope>`, in order. */
const bases = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'base')
    .map(
      (s) =>
        `${bare(file, s.id)} base ${s.nameParts.join('.')} @${String(s.position.row + 1)}:${String(s.position.column)} ${bare(file, s.scope)}`,
    );

// r2 (review A 10): decision 224(a) as typescript-calls.test.ts's 'class bases' reads it, through the
// javascript class_heritage (the expression directly, no extends_clause).
describe('class bases (r2)', () => {
  it('a name or a dotted chain is a base site at its last segment; an expression gives none; heritage is not walked', async () => {
    const file = await extract(
      'class A extends B {}\nclass Y extends ns.Base {}\nclass X extends mixin(F) {}\n',
    );
    expect(bases(file)).toEqual([
      'TYPE_DECL:A#base0 base B @1:16 $root',
      'TYPE_DECL:Y#base0 base ns.Base @2:19 $root',
    ]);
    expect(calls(file)).toEqual([]);
  });
});
