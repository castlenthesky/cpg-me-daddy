// TypeScript and TSX calls inside a nested METHOD's body (BMO-177, sprint N1; controller decisions 339 and
// 339b), through the Extractor on real trees. Expected values were written by hand, before any code ran,
// from:
// - C-EXTRACT's amended_by entry "controller decisions 339 and 339b": for a grammar whose adapter sets
//   walksNestedBodies (TypeScript and TSX), each METHOD Pass A declared in a METHOD body (decision 193
//   (4): a function, generator or function-valued const directly in the body; never one in a block, in
//   an inline function or in another nested METHOD) is a Pass B region of its own, walked after every
//   other region of the file, in Pass A's emission order. Its calls are `CALL:<its scope>:<n>`, IN_SCOPE
//   to it, with their ref sites (scope its id). Its scope frames are the enclosing METHOD's plus its own,
//   so a name the enclosing function binds is `boundLocally` (`execute` calling its sibling `run`). Its
//   sparse REACHING_DEF follows any METHOD's rule (its own PARAMs; the last module MEMBER before the
//   enclosing METHOD), and NEVER crosses the closure boundary: no edge from a binding of the enclosing
//   function (which outer assignment reaches the use depends on when the closure runs). A const arrow
//   keeps the enclosing method's `this` (thisMethod, decision 334); a function declaration, generator
//   or function expression rebinds it. No statement tier for it (decision 326). The outer region still
//   stops at it, and walking it last means every existing CALL, IMPORT and ref-site id is unchanged, a
//   scope shared with a class method (`function A() { function b() }` and `class A { b() }`, ids.ts's
//   known limit) included: the nested region continues that scope's count.
// - Decision 339b Q3: a call in a nested function, const or class that has no METHOD (two deep, inside
//   an inline function, in a block, a nested class's methods) stays no CALL, never given to the nearest
//   METHOD.
// - Python's nested bodies are N2's (decision 350, python-nested-calls.test.ts); one row here shows them.
// Ranges are 1-based lines and 0-based UTF-16 columns (ladder README), counted by hand from each source.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile } from './contract';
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
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return withoutUses(outcome.file);
  } finally {
    parsed.handle.release();
  }
}

const src = (...rows: string[]): string => `${rows.join('\n')}\n`;

/** An id without its `file:<path>:` prefix. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

/**
 * Each CALL as `<scope>:<n> <kind> <callee_name>[ recv=<receiver_text>] args=<args_count> <range> ->
 * <its IN_SCOPE target>`, in the file's node order. Throws on a CALL with no IN_SCOPE edge or more than one.
 */
function calls(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const p = n.properties;
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      const recv = p.receiver_text === undefined ? '' : ` recv=${String(p.receiver_text)}`;
      return `${bare(file, n.id).slice('CALL:'.length)} ${String(p.kind)} ${String(p.callee_name)}${recv} args=${String(p.args_count)} ${formatRange(n.range)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    });
}

/** Each ref site but the import ones: `<id> <kind> <nameParts> @<line>:<column> <scope>[ local]`. */
function sites(file: ExtractedFile): string[] {
  return file.refSites
    .filter((s) => s.kind !== 'import')
    .map((s) => {
      const flags = [
        s.declined !== undefined ? ` declined=${s.declined}` : '',
        s.boundLocally === true ? ' local' : '',
      ].join('');
      return `${bare(file, s.id)} ${s.kind} ${s.nameParts.join('.')} @${String(s.position.row + 1)}:${String(s.position.column)} ${bare(file, s.scope)}${flags}`;
    });
}

/** A call site, then its receiver and receiver-type sites (declined receiver-unknown). */
const withReceiver = (call: string, recv: string): string[] => {
  const [id = '', , , , scope = ''] = call.split(' ');
  return [
    call,
    `${id}#recv receiver ${recv} ${scope} declined=receiver-unknown`,
    `${id}#type receiver-type ${recv} ${scope} declined=receiver-unknown`,
  ];
};

/** Each REACHING_DEF as `<source> -> <CALL> variable=<name>`, in edge order. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties.variable)}`,
    );

const labelled = (file: ExtractedFile, label: string): string[] =>
  file.nodes.filter((n) => n.label === label).map((n) => bare(file, n.id));

/** `<edge type> <from> -> <to>` of every edge of `type`, in edge order. */
const edgesOf = (file: ExtractedFile, type: string): string[] =>
  file.edges
    .filter((e) => e.type === type)
    .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)}`);

/** Each `this.x()` call site: `<id> <nameParts> <thisMethod or ->`. */
const thisCalls = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts[0] === 'this')
    .map((s) => `${bare(file, s.id)} ${s.nameParts.join('.')} ${s.thisMethod ?? '-'}`);

// BMO-177's shape (packages/store/src/falkor/falkor-store.ts: nested `ro`, `run`, `execute` in a
// factory), cut down. Columns: line 6 `    return ` is 11; line 8 `  const run = ` is 14, then
// `(q: string, ms: number) => ` 27 more; line 11 `    return ` 11.
const FACTORY = src(
  "import { client } from './c';",
  'const TOP = 1;',
  'export function make(opts: number) {',
  '  start();',
  '  function ro(q: string) {',
  '    return client.roQuery(q, TOP);',
  '  }',
  '  const run = (q: string, ms: number) => client.query(q, ms);',
  '  function execute(op: string) {',
  '    refuse(op);',
  '    return run(op, opts);',
  '  }',
  '  finish(ro, execute);',
  '}',
);

describe('a nested METHOD is a region of its own (decision 339)', () => {
  it("each nested function's and const's calls are its own, after the enclosing METHOD's, whose ids keep", async () => {
    const file = await extract(FACTORY);
    expect(labelled(file, 'METHOD')).toEqual([
      'METHOD:make',
      'METHOD:make.ro',
      'METHOD:make.run',
      'METHOD:make.execute',
    ]);
    expect(calls(file)).toEqual([
      // The enclosing METHOD's, exactly as before: the nested bodies are still not its.
      'make:0 call start args=0 4:2-4:9 -> METHOD:make',
      'make:1 call finish args=2 13:2-13:21 -> METHOD:make',
      // Then each nested METHOD, in Pass A's order (source order), its own ordinals from 0.
      'make.ro:0 call roQuery recv=client args=2 6:11-6:33 -> METHOD:make.ro',
      'make.run:0 call query recv=client args=2 8:41-8:60 -> METHOD:make.run',
      'make.execute:0 call refuse args=1 10:4-10:14 -> METHOD:make.execute',
      'make.execute:1 call run args=2 11:11-11:24 -> METHOD:make.execute',
    ]);
    // TypeScript writes no CALLS: every call site is the resolver's (decision 224).
    expect(edgesOf(file, 'CALLS')).toEqual([]);
  });

  it("ref sites: scope the nested METHOD; a name the enclosing function binds is local, a module's is not", async () => {
    const file = await extract(FACTORY);
    expect(sites(file)).toEqual([
      'CALL:make:0 call start @4:2 METHOD:make',
      'CALL:make:1 call finish @13:2 METHOD:make',
      ...withReceiver('CALL:make.ro:0 call client.roQuery @6:18 METHOD:make.ro', 'client @6:11'),
      ...withReceiver('CALL:make.run:0 call client.query @8:48 METHOD:make.run', 'client @8:41'),
      'CALL:make.execute:0 call refuse @10:4 METHOD:make.execute',
      // `run` is the factory's sibling const: bound in the enclosing function, so the resolver never
      // binds it to a module-level or imported `run`.
      'CALL:make.execute:1 call run @11:11 METHOD:make.execute local',
    ]);
  });

  it('a name bound only in the enclosing function is local in the nested body, whatever kind of binding', async () => {
    const file = await extract(
      src(
        "import { svc } from './s';",
        'function helper() {}',
        'export function outer(cb: () => void) {',
        '  const local = make();',
        '  function inner() {',
        '    local.go();',
        '    cb();',
        '    helper();',
        '    svc.run();',
        '    inner();',
        '  }',
        '}',
      ),
    );
    expect(
      sites(file).filter((s) => s.startsWith('CALL:outer.inner:') && !s.includes('#')),
    ).toEqual([
      'CALL:outer.inner:0 call local.go @6:10 METHOD:outer.inner local',
      'CALL:outer.inner:1 call cb @7:4 METHOD:outer.inner local',
      'CALL:outer.inner:2 call helper @8:4 METHOD:outer.inner',
      'CALL:outer.inner:3 call svc.run @9:8 METHOD:outer.inner',
      // Its own name: the enclosing function binds it.
      'CALL:outer.inner:4 call inner @10:4 METHOD:outer.inner local',
    ]);
  });

  it("a scope shared with a class method continues that scope's count; the class method's ids keep", async () => {
    // Pass A: the nested `b` is METHOD:A.b (first in source), the class's `b` METHOD:A.b:1 (I7). The
    // class method's region is walked first (it is an existing region), so x() keeps CALL:A.b:0.
    const file = await extract(
      src(
        'function A() {',
        '  function b() {',
        '    y();',
        '  }',
        '  z();',
        '}',
        'class A {',
        '  b() {',
        '    x();',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual([
      'A:0 call z args=0 5:2-5:5 -> METHOD:A',
      'A.b:0 call x args=0 9:4-9:7 -> METHOD:A.b:1',
      'A.b:1 call y args=0 3:4-3:7 -> METHOD:A.b',
    ]);
  });

  it('a function expression, a generator, an async arrow; `this` kept only through a const arrow', async () => {
    const file = await extract(
      src(
        'export class C {',
        '  #p(): void {}',
        '  private q(): void {}',
        '  m(): void {',
        '    const viaArrow = () => this.#p();',
        '    const viaFn = function () {',
        '      this.q();',
        '    };',
        '    function viaDecl() {',
        '      this.q();',
        '    }',
        '    function* gen() {',
        '      yield step();',
        '    }',
        '    const later = async () => {',
        '      await load();',
        '    };',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual([
      'C.m.viaArrow:0 call #p recv=this args=0 5:27-5:36 -> METHOD:C.m.viaArrow',
      'C.m.viaFn:0 call q recv=this args=0 7:6-7:14 -> METHOD:C.m.viaFn',
      'C.m.viaDecl:0 call q recv=this args=0 10:6-10:14 -> METHOD:C.m.viaDecl',
      'C.m.gen:0 call step args=0 13:12-13:18 -> METHOD:C.m.gen',
      'C.m.later:0 await load args=0 16:6-16:18 -> METHOD:C.m.later',
    ]);
    expect(thisCalls(file)).toEqual([
      'CALL:C.m.viaArrow:0 this.#p `main.ts`/C#`#p`().',
      'CALL:C.m.viaFn:0 this.q -',
      'CALL:C.m.viaDecl:0 this.q -',
    ]);
  });

  // Sabotage (sprint 11D, post-implementation): a function expression that is no METHOD (an array
  // element) still rebinds `this` for a const arrow declared in it (decision 399's thisRebound);
  // the same arrow straight in the method keeps it (decision 334).
  it('a const arrow inside a function expression that is no METHOD does not keep `this` (399)', async () => {
    const file = await extract(
      src(
        'export class C {',
        '  private q(): void {}',
        '  m(): unknown {',
        '    const direct = () => this.q();',
        '    const handlers = [',
        '      function () {',
        '        const inFn = () => this.q();',
        '        inFn();',
        '      },',
        '    ];',
        '    return handlers;',
        '  }',
        '}',
      ),
    );
    expect(thisCalls(file)).toEqual([
      'CALL:C.m.direct:0 this.q `main.ts`/C#q().',
      'CALL:C.m.inFn:0 this.q -',
    ]);
  });

  // Round two (review): each nested region takes the region of ITS enclosing METHOD, by id, not by scope:
  // the second `f` (METHOD:f:1) binds no `svc`, so its g's `svc.x()` is not local.
  it('a repeated enclosing METHOD: each nested region uses its own enclosing region', async () => {
    const file = await extract(
      src(
        'function f() {',
        '  const svc = make();',
        '  function g() {',
        '    svc.x();',
        '  }',
        '}',
        'function f() {',
        '  function g() {',
        '    svc.x();',
        '  }',
        '}',
      ),
    );
    expect(labelled(file, 'METHOD')).toEqual([
      'METHOD:f',
      'METHOD:f.g',
      'METHOD:f:1',
      'METHOD:f.g:1',
    ]);
    expect(sites(file)).toEqual([
      'CALL:f:0 call make @2:14 METHOD:f',
      ...withReceiver('CALL:f.g:0 call svc.x @4:8 METHOD:f.g local', 'svc @4:4'),
      ...withReceiver('CALL:f.g:1 call svc.x @9:8 METHOD:f.g:1', 'svc @9:4'),
    ]);
  });

  // Round two (review): an enclosing METHOD that is a module-level const arrow, a constructor or a
  // getter; a const arrow keeps a constructor's or getter's `this` too (decision 334).
  it('enclosing METHODs of every kind: a module const arrow, a constructor, a getter', async () => {
    const file = await extract(
      src(
        'export const top = () => {',
        '  function g() {',
        '    h();',
        '  }',
        '};',
        'export class K {',
        '  #p(): void {}',
        '  constructor() {',
        '    const a = () => this.#p();',
        '  }',
        '  get v(): number {',
        '    const b = () => this.#p();',
        '    return 1;',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual([
      'top.g:0 call h args=0 3:4-3:7 -> METHOD:top.g',
      'K.constructor.a:0 call #p recv=this args=0 9:20-9:29 -> METHOD:K.constructor.a',
      'K.v.b:0 call #p recv=this args=0 12:20-12:29 -> METHOD:K.v.b',
    ]);
    expect(thisCalls(file)).toEqual([
      'CALL:K.constructor.a:0 this.#p `main.ts`/K#`#p`().',
      'CALL:K.v.b:0 this.#p `main.ts`/K#`#p`().',
    ]);
  });

  it('a TSX file: the same rule', async () => {
    const file = await extract(
      src(
        'export function Table() {',
        '  function Row() {',
        '    return <div>{fmt()}</div>;',
        '  }',
        '  return <Row />;',
        '}',
      ),
      'main.tsx',
    );
    expect(calls(file)).toEqual(['Table.Row:0 call fmt args=0 3:17-3:22 -> METHOD:Table.Row']);
  });
});

describe('REACHING_DEF stops at the closure boundary (decision 339b Q2)', () => {
  it('own PARAMs and module MEMBERs reach; an outer PARAM (reaching the outer call), const or reassigned let never does', async () => {
    const file = await extract(
      src(
        'const K = 1;',
        'export function outer(a: number, o: number) {',
        '  let late = 0;',
        '  const fixed = 2;',
        '  function inner(a: number, b: number) {',
        '    use(a, b, late, fixed, K, o);',
        '  }',
        '  late = 5;',
        '  use(o, late, inner);',
        '}',
      ),
    );
    expect(reaching(file)).toEqual([
      // The enclosing METHOD's, as before: its PARAM o (late and inner are its locals; its own `a` is
      // shadowed by inner's parameter, a binding anywhere in the region, decision 224(c)).
      'PARAM:outer.o -> CALL:outer:0 variable=o',
      // The nested one's: its own a (shadowing outer's) and b, and the module const K. Not late (the
      // outer let assigned after the declaration), not fixed (an outer const), not o (an outer PARAM).
      'PARAM:outer.inner.a -> CALL:outer.inner:0 variable=a',
      'PARAM:outer.inner.b -> CALL:outer.inner:0 variable=b',
      'MEMBER:K -> CALL:outer.inner:0 variable=K',
    ]);
  });

  it('a module MEMBER declared after the enclosing METHOD never reaches; a rebound own PARAM never does', async () => {
    const file = await extract(
      src(
        'export function second(p: number) {',
        '  use(LATER);',
        '  const g = (r: number) => {',
        '    r = 2;',
        '    use(LATER, r, p);',
        '  };',
        '}',
        'const LATER = 3;',
      ),
    );
    expect(calls(file)).toEqual([
      'second:0 call use args=1 2:2-2:12 -> METHOD:second',
      'second.g:0 call use args=3 5:4-5:20 -> METHOD:second.g',
    ]);
    expect(reaching(file)).toEqual([]);
  });
});

describe('REACHING_DEF: an enclosing binding hides a module MEMBER of its name (round two)', () => {
  // Each name below is a module const AND bound by the enclosing function (a PARAM, a const, a let, a
  // named function expression's own name, a destructured parameter of the nested METHOD): the use in
  // the nested body is the enclosing (or its own) binding, never the module MEMBER, so no edge.
  it('a module MEMBER of a name the enclosing function or the nested parameters bind never reaches', async () => {
    const file = await extract(
      src(
        'const o = 1;',
        'const late = 2;',
        'const fixed = 3;',
        'const g = 4;',
        'const K = 5;',
        'export function outer(o: number) {',
        '  let late = 0;',
        '  const fixed = 1;',
        '  const f = function g() {',
        '    use(g);',
        '  };',
        '  function inner({ K }: { K: number }) {',
        '    use(o, late, fixed, K);',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual([
      'outer.f:0 call use args=1 10:4-10:10 -> METHOD:outer.f',
      'outer.inner:0 call use args=4 13:4-13:26 -> METHOD:outer.inner',
    ]);
    expect(reaching(file)).toEqual([]);
  });

  // Sabotage #7 (post-implementation): a name only the enclosing region's frames bind (functionScope
  // binds a function type's parameter names: when unsure, bound, decision 224(c)) is shadowed too.
  it("a name only the enclosing function's scope frame binds never reaches", async () => {
    const file = await extract(
      src(
        'const config = 1;',
        'export function serve(create: (config: number) => void) {',
        '  function g() {',
        '    use(config);',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual(['serve.g:0 call use args=1 4:4-4:15 -> METHOD:serve.g']);
    expect(reaching(file)).toEqual([]);
  });
});

describe('REACHING_DEF: a write in the enclosing function shadows across the boundary (C6, sabotage #5)', () => {
  // 224(c): a name the region writes anywhere is in its shadow set; 339b: a nested region's shadow set
  // holds the enclosing region's. So the enclosing function's write hides the module MEMBER in g.
  it('a module let written by the enclosing function: no REACHING_DEF in the nested body', async () => {
    const file = await extract(
      src(
        'let K = 1;',
        'export function outer() {',
        '  K = 2;',
        '  function g() {',
        '    use(K);',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual(['outer.g:0 call use args=1 5:4-5:10 -> METHOD:outer.g']);
    expect(reaching(file)).toEqual([]);
  });

  // A let MEMBER is never a source anyway (224(c) reassignable), so only a const shows the write rule
  // at work: assigning it is TS2588, but the grammar parses it and the extractor reads it.
  it('a module const written by the enclosing function: no REACHING_DEF in the nested body', async () => {
    const file = await extract(
      src(
        'const K = 1;',
        'export function outer() {',
        '  K = 2;',
        '  function g() {',
        '    use(K);',
        '  }',
        '}',
      ),
    );
    expect(calls(file)).toEqual(['outer.g:0 call use args=1 5:4-5:10 -> METHOD:outer.g']);
    expect(reaching(file)).toEqual([]);
  });
});

describe("REACHING_DEF: a function expression's own name shadows a PARAM of that name (C6, sabotage #4)", () => {
  // 224(c): a region's shadow set holds its METHOD's bindsOutsideBody, a function expression's own name
  // included, and the shadow set is checked before the PARAM. So `function g(g)` gives its use of g no
  // REACHING_DEF: in the main region today, and in a nested region by the same rule (339b).
  it('in the main region: no REACHING_DEF from PARAM g', async () => {
    const file = await extract(src('export const f = function g(g: number) {', '  use(g);', '};'));
    expect(calls(file)).toEqual(['f:0 call use args=1 2:2-2:8 -> METHOD:f']);
    expect(reaching(file)).toEqual([]);
  });

  it('in a nested region: the same, no REACHING_DEF from PARAM g', async () => {
    const file = await extract(
      src(
        'export function outer() {',
        '  const f = function g(g: number) {',
        '    use(g);',
        '  };',
        '}',
      ),
    );
    expect(calls(file)).toEqual(['outer.f:0 call use args=1 3:4-3:10 -> METHOD:outer.f']);
    expect(reaching(file)).toEqual([]);
  });
});

// BMO-175 (decision 345): the awaited call with type arguments, and a chain on it, read the same in a
// nested region (falkor-store.ts 386, 401 and 402 are such sites in nested `ro` and `run`). Values are
// tsc 5.9.3's (typescript-calls.test.ts's BMO-175 header), scopes and REACHING_DEF decision 339's.
describe('BMO-175 in a nested METHOD (decisions 339 and 345)', () => {
  it("an awaited generic call and a chain on it are the nested METHOD's CALLs, with REACHING_DEF from its PARAM", async () => {
    const file = await extract(
      src(
        'export function make(o: any) {',
        '  async function ro(c: any) {',
        '    return (await o.roQuery<Row>(c)).data;',
        '  }',
        '  async function run(c: any) {',
        '    return await o.read<Row>(c).then(c);',
        '  }',
        '  return [ro, run];',
        '}',
      ),
    );
    expect(calls(file)).toEqual([
      'make.ro:0 await roQuery recv=o args=1 3:12-3:35 -> METHOD:make.ro',
      'make.run:0 await then recv=o.read<Row>(c) args=1 6:11-6:39 -> METHOD:make.run',
      'make.run:1 call read recv=o args=1 6:17-6:31 -> METHOD:make.run',
    ]);
    // `o` is the enclosing function's PARAM: local.
    expect(sites(file).filter((s) => s.includes(' call '))).toEqual([
      'CALL:make.ro:0 call o.roQuery @3:20 METHOD:make.ro local',
      'CALL:make.run:0 call then @6:32 METHOD:make.run',
      'CALL:make.run:1 call o.read @6:19 METHOD:make.run local',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:make.ro.c -> CALL:make.ro:0 variable=c',
      'PARAM:make.run.c -> CALL:make.run:0 variable=c',
      'PARAM:make.run.c -> CALL:make.run:1 variable=c',
    ]);
  });
});

// Decision 399 (BMO-181): was no METHOD and no CALL for deep, deeper, Local.m, cb and blocked; they are now declared in phase 2 and walked after existing regions.
describe('what has no METHOD under decision 399', () => {
  it('two deep, in an inline function, in a block, a nested class: each now gets a METHOD and its CALLs', async () => {
    const file = await extract(
      src(
        'export function outer(xs: number[]) {',
        '  function a() {',
        '    xs.map((x) => q(x));',
        '    function deep() {',
        '      lost1();',
        '    }',
        '    const deeper = () => lost2();',
        '  }',
        '  class Local {',
        '    m() {',
        '      lost3();',
        '    }',
        '  }',
        '  xs.forEach(() => {',
        '    function cb() {',
        '      lost4();',
        '    }',
        '  });',
        '  if (xs) {',
        '    function blocked() {',
        '      lost5();',
        '    }',
        '  }',
        '}',
      ),
    );
    const methods = labelled(file, 'METHOD');
    expect(methods.slice(0, 2)).toEqual(['METHOD:outer', 'METHOD:outer.a']);
    // A2a (decision 416): the two callbacks are METHODs too, outer.a.map() and outer.forEach(); cb
    // keeps its id (T'), and q(x) is outer.a.map()'s call.
    expect(methods.slice(2).toSorted()).toEqual([
      'METHOD:outer.Local.m',
      'METHOD:outer.a.deep',
      'METHOD:outer.a.deeper',
      'METHOD:outer.a.map()',
      'METHOD:outer.blocked',
      'METHOD:outer.cb',
      'METHOD:outer.forEach()',
    ]);
    const gotCalls = calls(file);
    expect(gotCalls.slice(0, 2)).toEqual([
      'outer:0 call forEach recv=xs args=1 14:2-18:4 -> METHOD:outer',
      'outer.a:0 call map recv=xs args=1 3:4-3:23 -> METHOD:outer.a',
    ]);
    expect(gotCalls.slice(2).toSorted()).toEqual([
      'outer.Local.m:0 call lost3 args=0 11:6-11:13 -> METHOD:outer.Local.m',
      'outer.a.deep:0 call lost1 args=0 5:6-5:13 -> METHOD:outer.a.deep',
      'outer.a.deeper:0 call lost2 args=0 7:25-7:32 -> METHOD:outer.a.deeper',
      'outer.a.map():0 call q args=1 3:18-3:22 -> METHOD:outer.a.map()',
      'outer.blocked:0 call lost5 args=0 21:6-21:13 -> METHOD:outer.blocked',
      'outer.cb:0 call lost4 args=0 16:6-16:13 -> METHOD:outer.cb',
    ]);
  });
});

// Decision 399 (BMO-181): gap row narrowed from decision 224 to module-level/class-field blocks & callbacks, class expressions, and nested class fields/static blocks.
describe("the coverage manifest's gap row (decision 339b Q3, round two)", () => {
  it("'nested declaration body' names what is still not walked", () => {
    const row = typeScriptAdapter
      .coverage()
      .gaps?.find((g) => g.construct === 'nested declaration body');
    // A2b (decision 417): a returned function, a class field's function, a JSX attribute's function and an
    // assigned function are METHODs too; the row's text is nested-depth.test.ts's EXPECTED_GAP_REASON.
    expect([row?.reason, row?.trackingId]).toEqual([
      "A function, generator, function-valued const or class declared in an inline function or block with no enclosing METHOD (at module level; an object-literal function member, a call or `new` argument function, an IIFE, a returned function, a class field's function, a JSX attribute's function and an assigned function are METHODs, decisions 415, 416 and 417), anything declared inside one, a module-level class expression's methods, and a nested class's static blocks and field values but for the functions they hold, are not walked: their calls are no CALL (decisions 92, 399, 415, 416 and 417; loop 13 decision 591)",
      'decision 417',
    ]);
  });
});

// Decision 396 (BMO-228, amending decision 326): was METHOD_RETURN ['METHOD_RETURN:f'], HAS_CALL ['STATEMENT:f:0 -> CALL:f:0'] and no CONTAINS from METHOD:f.h; nested TS METHODs now get their own statement tier.
describe('a nested METHOD has its own statement tier (decision 396)', () => {
  it("the enclosing METHOD's tier is unchanged and holds no HAS_CALL to a nested CALL; the nested METHOD has its own", async () => {
    const file = await extract(
      src('export function f() {', '  g();', '  function h() {', '    k();', '  }', '}'),
    );
    expect(calls(file)).toEqual([
      'f:0 call g args=0 2:2-2:5 -> METHOD:f',
      'f.h:0 call k args=0 4:4-4:7 -> METHOD:f.h',
    ]);
    expect(labelled(file, 'METHOD_RETURN')).toEqual(['METHOD_RETURN:f', 'METHOD_RETURN:f.h']);
    expect(edgesOf(file, 'HAS_CALL')).toEqual([
      'STATEMENT:f:0 -> CALL:f:0',
      'STATEMENT:f.h:0 -> CALL:f.h:0',
    ]);
    expect(edgesOf(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:f.h -> '))).toEqual([
      'METHOD:f.h -> METHOD_RETURN:f.h',
      'METHOD:f.h -> STATEMENT:f.h:0',
    ]);
    expect(edgesOf(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:f -> '))).toEqual([
      'METHOD:f -> METHOD_RETURN:f',
      'METHOD:f -> STATEMENT:f:0',
    ]);
  });
});

// N2 (BMO-196, decision 350 Q1): Python's adapter walks nested bodies at every depth. Was: g() had no
// CALL (`['outer:0 call h ...']` alone); now g() is a CALL of METHOD:outer.inner, which evaluates it
// (CPython runs inner's body in inner's frame), walked after outer's region so outer:0 keeps its id.
describe("Python's nested def bodies are regions too (decision 350)", () => {
  it("a nested def's call is its own METHOD's, after the enclosing METHOD's", async () => {
    const file = await extract(
      src('def outer():', '    def inner():', '        g()', '    h()'),
      'main.py',
    );
    expect(labelled(file, 'METHOD')).toEqual(['METHOD:outer', 'METHOD:outer.inner']);
    expect(calls(file)).toEqual([
      'outer:0 call h args=0 4:4-4:7 -> METHOD:outer',
      'outer.inner:0 call g args=0 3:8-3:11 -> METHOD:outer.inner',
    ]);
  });
});
