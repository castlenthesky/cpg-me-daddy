// A class expression in a function is a TYPE_DECL with its METHODs, as a class declared there is (loop 13
// decision 591, owner decision 346): before, `(S) => class extends S { m() { a.forEach(cb); } }` gave no
// METHOD for m, no CALL and no RefSite, and its FILE read ready.
//
// By hand from the rules a class declared in a function has (decision 399: its methods are METHODs scoped
// by the class, a block or an inline function between adds nothing to a scope; decision 417: a class
// field's function is a METHOD named by the field), and:
// - the name: the class's own (ECMA-262 15.7.16), else what it is the value of (8.4, NamedEvaluation: a
//   variable, a property, a field, an assignment), else `$class`; only its own name is a name_range;
// - it binds no name around it (15.7.16), so no SYMBOL of it is one of a class declared beside it;
// - inside it its own name is bound, and `this` is never the enclosing method's.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractOutcome, ExtractRequest } from './contract';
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

async function outcomeOf(
  source: string,
  path: string,
  budget?: ExtractRequest['budget'],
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
      ...(budget !== undefined ? { budget } : {}),
    });
  } finally {
    parsed.handle.release();
  }
}

async function extract(source: string, path: string): Promise<ExtractedFile> {
  const outcome = await outcomeOf(source, path);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
  return outcome.file;
}

const bare = (file: ExtractedFile, id: string): string => id.replace(`file:${file.path}:`, '');

const ids = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id).slice(label.length + 1))
    .toSorted();

/** `<METHOD> > <callee>` of each CALL, by the METHOD it is IN_SCOPE of, sorted. */
const callsOf = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scope = file.edges.find((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      const method = bare(file, scope?.to.key ?? '').slice('METHOD:'.length);
      return `${method} > ${String(n.properties['callee_name'])}`;
    })
    .toSorted();

/** The RefSite of the call at the first `text` of `source`. */
const siteAt = (file: ExtractedFile, source: string, text: string) => {
  const column = source.indexOf(text) + text.lastIndexOf('.') + 1;
  return file.refSites.find((s) => s.kind === 'call' && s.position.column === column);
};

describe.each(['a.ts', 'a.js'])('a class expression in a function (%s)', (path) => {
  // Each source's one class has the one method m, which calls g.
  it.each([
    ["an arrow's body", 'const F = (S) => class extends S { m() { g(); } };', 'F.$class'],
    ['in parentheses', 'const F = (S) => (class extends S { m() { g(); } });', 'F.$class'],
    ['returned', 'function F(S) { return class extends S { m() { g(); } }; }', 'F.$class'],
    ['returned in parentheses', 'function F(S) { return (class { m() { g(); } }); }', 'F.$class'],
    ['an arm of `?:`', 'const F = (S) => S ? class { m() { g(); } } : S;', 'F.$class'],
    ['with a name', 'function F(S) { return class N extends S { m() { g(); } }; }', 'F.N'],
    ['in a block', 'function F(S) { if (S) { return class { m() { g(); } }; } }', 'F.$class'],
    ['of a curried arrow', 'const F = (a) => (S) => class extends S { m() { g(); } };', 'F.$class'],
    ['of a method', 'class K { f(S) { return class extends S { m() { g(); } }; } }', 'K.f.$class'],
    ['of an object method', 'const o = { f(S) { return class { m() { g(); } }; } };', 'o.f.$class'],
    ['of a callback', 'use((S) => class extends S { m() { g(); } });', 'use().$class'],
    ['of a default export', 'export default (S) => class { m() { g(); } };', 'default.$class'],
    ['a variable', 'function F() { const V = class { m() { g(); } }; }', 'F.V'],
    ['a variable, with a name', 'function F() { var V = class N { m() { g(); } }; }', 'F.N'],
    ['an assigned name', 'function F() { let V; V = class { m() { g(); } }; }', 'F.V'],
    ['an assigned property', 'function F(o) { o.a.V = class { m() { g(); } }; }', 'F.V'],
    [
      'an assigned private name',
      'class K { #V; f() { this.#V = class { m() { g(); } }; } }',
      'K.f.#V',
    ],
    ['a property', 'function F() { return { V: class { m() { g(); } } }; }', 'F.V'],
    ["a string key's", "function F() { return { 'a b': class { m() { g(); } } }; }", 'F.a b'],
    ["a number key's", 'function F() { return { 1: class { m() { g(); } } }; }', 'F.1'],
    ["a field's", 'function F() { class L { static V = class { m() { g(); } }; } }', 'F.L.V'],
    ['an argument', 'function F() { use(class { m() { g(); } }); }', 'F.$class'],
    ['made at once', 'function F() { return new (class { m() { g(); } })(); }', 'F.$class'],
    ['an operand', 'function F(V) { return V || class { m() { g(); } }; }', 'F.$class'],
    [
      "a method's in another",
      'const F = () => class { n() { return class { m() { g(); } }; } };',
      'F.$class.n.$class',
    ],
  ])('%s: %s', async (_title, source, scope) => {
    const file = await extract(source, path);
    expect(ids(file, 'TYPE_DECL')).toContain(scope);
    expect(ids(file, 'METHOD')).toContain(`${scope}.m`);
    expect(callsOf(file)).toContain(`${scope}.m > g`);
    expect(ids(file, 'STATEMENT')).toContain(`${scope}.m:0`);
  });

  it('declares each kind of member that has a body, and each function a field holds', async () => {
    const source = [
      'const F = (S) => class extends S {',
      '  constructor() { super(); a(); }',
      '  get p() { b(); }',
      '  set p(v) { c(); }',
      '  static s() { d(); }',
      '  #q() { e(); }',
      '  async *g() { f(); }',
      '  h = () => { use(() => { i(); }); };',
      '  static j = function () { k(); };',
      '  l = { m() { n(); } };',
      '};',
    ].join('\n');
    expect(callsOf(await extract(source, path))).toEqual([
      'F.$class.#q > e',
      'F.$class.constructor > a',
      'F.$class.constructor > super',
      'F.$class.g > f',
      'F.$class.h > use',
      'F.$class.j > k',
      'F.$class.l.m > n',
      'F.$class.p > b',
      'F.$class.p:1 > c',
      'F.$class.s > d',
      'F.$class.use() > i',
    ]);
  });

  // Node gives each of the first three its variable's name, and '' to the other two.
  it('takes its name through parentheses and `??=`, and from nothing it is only a part of', async () => {
    const source = [
      'function F(S) {',
      '  const V = (class { m() { a(); } });',
      '  let U, W;',
      '  U ??= class { m() { b(); } };',
      '  W ||= class { m() { c(); } };',
      '  const X = use(class { m() { e(); } });',
      '  const Y = S ? class { m() { f(); } } : S;',
      '}',
    ].join('\n');
    expect(callsOf(await extract(source, path))).toEqual([
      'F > use',
      'F.$class.m > e',
      'F.$class.m:1 > f',
      'F.U.m > b',
      'F.V.m > a',
      'F.W.m > c',
    ]);
  });

  it('two with no name in one function have an id each', async () => {
    const source = 'const F = (S) => S ? class { m() { a(); } } : class { m() { b(); } };';
    const file = await extract(source, path);
    expect(ids(file, 'TYPE_DECL')).toEqual(['F.$class', 'F.$class:1']);
    expect(ids(file, 'METHOD')).toEqual(['F', 'F.$class.m', 'F.$class.m:1']);
  });

  it('is DECLARED by the function, not exported, with a name_range only for its own name', async () => {
    const source =
      'export function F(S) { const V = class extends S.B { m() {} }; return class N { m() {} }; }';
    const file = await extract(source, path);
    const [given, named] = file.nodes.filter((n) => n.label === 'TYPE_DECL');
    const at = source.indexOf('N {');
    expect(given).toMatchObject({
      properties: { name: 'V', kind: 'class', exported: false, bases_complete: false },
    });
    expect(given?.nameRange).toBeUndefined();
    expect(named).toMatchObject({
      properties: { name: 'N', kind: 'class', exported: false, bases_complete: true },
      nameRange: { startColumn: at, endColumn: at + 1 },
    });
    const declared = file.edges
      .filter((e) => e.type === 'DECLARES')
      .map((e) => `${bare(file, e.from.key)} ${bare(file, e.to.key)}`);
    expect(declared).toEqual(
      expect.arrayContaining([
        'METHOD:F TYPE_DECL:F.V',
        'TYPE_DECL:F.V METHOD:F.V.m',
        'METHOD:F TYPE_DECL:F.N',
        'TYPE_DECL:F.N METHOD:F.N.m',
      ]),
    );
  });

  // `x.m()` below runs the declared class's m: its SYMBOL must have that one METHOD behind it.
  it.each([
    'function F(S) { { class C { m() {} } new C().m(); } return class C extends S { m() {} }; }',
    'function F(S) { const o = { C: class { m() {} } }; class C { m() {} } new C().m(); return o; }',
    'function F() { { class C { m() {} } new C().m(); } const C = class { m() {} }; return C; }',
  ])('has no SYMBOL of a class declared beside it: %s', async (source) => {
    const file = await extract(source, path);
    const symbolOf = (n: (typeof file.nodes)[number]) =>
      file.edges.find((e) => e.type === 'DEFINES' && e.from.key === n.id)?.to.key;
    for (const label of ['TYPE_DECL', 'METHOD']) {
      const symbols = file.nodes.filter((n) => n.label === label).map(symbolOf);
      expect(symbols).not.toContain(undefined);
      expect(new Set(symbols).size).toBe(label === 'METHOD' ? 3 : 2);
    }
  });

  it('has its SYMBOLs under a term `class`', async () => {
    const file = await extract('function F() { return class C { m() {} }; }', path);
    const symbols = file.edges.filter((e) => e.type === 'DEFINES').map((e) => e.to.key);
    // The MODULE's own SYMBOL holds no F.
    expect(symbols.flatMap((key) => key.split('/F()')[1] ?? []).toSorted()).toEqual([
      '.',
      '.class.C#',
      '.class.C#m().',
    ]);
  });

  it("binds its own name inside it, over the module's", async () => {
    const source = "import { N } from './n'; const F = () => class N { m() { N.a(); } }; N.b();";
    const file = await extract(source, path);
    expect(siteAt(file, source, 'N.a')).toMatchObject({
      nameParts: ['N', 'a'],
      boundLocally: true,
    });
    expect(siteAt(file, source, 'N.b')).not.toHaveProperty('boundLocally');
  });

  it("sees the names of what is around it: a parameter is no module's name", async () => {
    const source =
      'function a() {} const F = (a) => class { m() { a.x(); } h = () => { a.y(); }; };';
    const file = await extract(source, path);
    expect(siteAt(file, source, 'a.x')).toMatchObject({ boundLocally: true });
    expect(siteAt(file, source, 'a.y')).toMatchObject({ boundLocally: true });
  });

  it("has a `this` of its own in methods and fields, never the enclosing method's", async () => {
    const source =
      'class K { go() {} f() { this.go(1); return class { m() { this.go(2); } h = () => { this.go(3); }; }; } }';
    const file = await extract(source, path);
    const sites = file.refSites.filter((s) => s.kind === 'call');
    expect(sites.map((s) => [bare(file, s.scope), s.thisMethod !== undefined])).toEqual([
      ['METHOD:K.f', true],
      ['METHOD:K.f.$class.m', false],
      ['METHOD:K.f.$class.h', false],
    ]);
  });

  it('a class declared in a function has METHODs for the functions its fields hold', async () => {
    const source =
      'class K { go() {} f(a) { class L { h = () => { this.go(); a(); }; static s = () => g(); } } }';
    const file = await extract(source, path);
    expect(callsOf(file)).toEqual(['K.f.L.h > a', 'K.f.L.h > go', 'K.f.L.s > g']);
    expect(siteAt(file, source, 'this.go')).not.toHaveProperty('thisMethod');
    expect(siteAt(file, source, 'a();')).toMatchObject({ boundLocally: true });
  });

  it("a function in a member's computed name is the enclosing function's, with its `this`", async () => {
    const source =
      'class K { own() {} f() { return class { [(() => this.own())()]() {} h() { g(); } }; } }';
    const file = await extract(source, path);
    expect(ids(file, 'METHOD')).toEqual(['K.f', 'K.f.$class.h', 'K.own']);
    expect(callsOf(file)).toEqual(['K.f > own', 'K.f.$class.h > g']);
    expect(siteAt(file, source, 'this.own')).toHaveProperty('thisMethod');
  });

  it('a budget that stops at a function its field holds stops the walk', async () => {
    const source = 'function F() { return class { h = () => { g(); }; }; }';
    const answers = new Set<string>();
    for (let maxNodes = 1; maxNodes <= 12; maxNodes += 1) {
      const outcome = await outcomeOf(source, path, { maxNodes });
      answers.add(outcome.kind === 'ok' ? ids(outcome.file, 'METHOD').join(' ') : outcome.kind);
    }
    expect([...answers]).toEqual(['truncated', 'F F.$class.h']);
  });

  it('one in a statement with a syntax error is left out, and the FILE says so', async () => {
    const source =
      'function F() {\n  use(class { m() { let = ; g(); } });\n  return class { n() { g(); } };\n}\n';
    const file = await extract(source, path);
    expect(ids(file, 'METHOD')).toEqual(['F', 'F.$class.n']);
    expect(file.syntaxError).toBeDefined();
  });
});

describe('a class expression in a function (TypeScript only)', () => {
  // 15.7.16: inside the class its name is the class, whatever it names around it.
  it.each([
    ['parameter', 'function F(k: P) { return class k { static a() {} m() { k.a(); } }; }'],
    [
      'const',
      'function F() { const k = new P(); return class k { static a() {} m() { k.a(); } }; }',
    ],
    [
      'module const',
      'const k = new P(); const F = () => class k { static a() {} m() { k.a(); } };',
    ],
    [
      'parameter, in a computed name',
      'function F(k: P) { return class k { static [k.a()] = 1; }; }',
    ],
  ])('its own name has no type of a %s it hides', async (_title, source) => {
    const file = await extract(source, 'a.ts');
    expect(siteAt(file, source, 'k.a')).not.toHaveProperty('receiverType');
  });

  it('a name it does not hide keeps its type, in a method and after the class', async () => {
    const source =
      'function F(k: P, n: P) { use(class n { m() { k.a(); } }); n.a(); return class { m() { n.b(); } }; }';
    const file = await extract(source, 'a.ts');
    for (const text of ['k.a', 'n.a', 'n.b']) {
      expect(siteAt(file, source, text)).toMatchObject({ receiverType: 'P' });
    }
  });

  it("a method that returns its class returns no module's type of that name", async () => {
    const source =
      "import { P } from './p'; function F() { return class P { self(): P { return this; } }; }\n" +
      'function G() { return class { other(): P { return p(); } }; }';
    const file = await extract(source, 'a.ts');
    expect(file.returnTypes?.flatMap((r) => r.returnType ?? [])).toEqual(['P']);
  });

  it.each([
    ['as', 'const F = (S: B) => class extends S { m() { g(); } } as any;'],
    ['satisfies', 'const F = (S: B) => { return class { m() { g(); } } satisfies B; };'],
    [
      'a generic one',
      'function F<T>(S: B<T>) { return class<U> extends S { m(u: U): void { g(); } }; }',
    ],
    ['an abstract method', 'const F = () => class { m(): void { g(); } declare n: () => void; };'],
  ])('%s', async (_title, source) => {
    expect(callsOf(await extract(source, 'a.ts'))).toEqual(['F.$class.m > g']);
  });
});
