// Loop 13, sprint 13T (loop 13 decision 622): the calls in a function's parameters, through the Extractor on
// real wasm parse trees. Each call of a function evaluates its parameters' defaults and computed keys, in source
// order, before its body (ECMA-262 10.2.11 FunctionDeclarationInstantiation), so their CALLs are its METHOD's,
// numbered before the body's. A default sees the parameters and what is outside the function, never what the body
// declares (10.2.11 steps 28 to 30: the body then has an environment of its own). A parameter's decorator runs
// where the class is defined (TypeScript handbook, Decorators): its calls stay a gap.
//
// Every expected value is worked by hand from those rules and from the contract's naming rules (decisions 399,
// 415 to 417 and loop 13 decision 591), never from running code. A call reads
// `<id> <callee>[ local][ = <localFunction>][ this <thisMethod>]`, ids and SYMBOLs less the file's path.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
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

async function extract(path: string, lines: readonly string[]): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const source = lines.join('\n');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: lines.length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** `text` less the file's part of an id or a SYMBOL. */
const bare = (file: ExtractedFile, text: string): string =>
  text.replace(`file:${file.path}:`, '').replace(`\`${file.path}\`/`, '');

const inOrder = (a: RefSite, b: RefSite): number =>
  a.position.row - b.position.row || a.position.column - b.position.column;

const reads = (file: ExtractedFile, site: RefSite): string =>
  [
    site.nameParts.join('.'),
    ...(site.boundLocally === true ? ['local'] : []),
    ...(site.localFunction === undefined ? [] : [`= ${bare(file, site.localFunction)}`]),
    ...(site.thisMethod === undefined ? [] : [`this ${bare(file, site.thisMethod)}`]),
  ].join(' ');

/** Every call in source order; ` in <owner>` when the METHOD it is IN_SCOPE of is not the one its id names. */
function calls(file: ExtractedFile): string[] {
  const sites = file.refSites.filter((site) => site.kind === 'call').toSorted(inOrder);
  expect(sites.map((site) => site.id).toSorted()).toEqual(ids(file, 'CALL', ''));
  return sites.map((site) => {
    const id = bare(file, site.id).replace('CALL:', '');
    const owners = file.edges
      .filter((e) => e.type === 'IN_SCOPE' && e.from.key === site.id)
      .map((e) => bare(file, e.to.key).replace(/^(METHOD|MODULE):/, ''));
    expect(owners).toHaveLength(1);
    const owner = owners[0] === id.replace(/:\d+$/, '') ? '' : ` in ${owners.join()}`;
    return `${id} ${reads(file, site)}${owner}`;
  });
}

const ids = (file: ExtractedFile, label: string, strip = `file:${file.path}:`): string[] =>
  file.nodes
    .filter((node) => node.label === label)
    .map((node) => node.id.replace(strip, ''))
    .toSorted();

const BOTH = ['m.ts', 'm.js'] as const;

describe.each(BOTH)('a call in a parameter default is a CALL of that function (%s)', (path) => {
  it.each([
    ['a declaration', 'function g(a = f()) {}', 'g'],
    ['a generator', 'function* g(a = f()) {}', 'g'],
    ['an async function', 'async function g(a = f()) {}', 'g'],
    ['an exported function', 'export function g(a = f()) {}', 'g'],
    ['a default export', 'export default function (a = f()) {}', 'default'],
    ['a const arrow', 'const g = (a = f()) => a;', 'g'],
    ['a const function expression', 'export const g = function (a = f()) {};', 'g'],
    ['a constructor', 'class C { constructor(a = f()) {} }', 'C.constructor'],
    ['a method', 'class C { m(a = f()) {} }', 'C.m'],
    ['a static method', 'class C { static m(a = f()) {} }', 'C.m'],
    ['a private method', 'class C { #m(a = f()) {} }', 'C.#m'],
    ['a setter', 'class C { set v(a = f()) {} }', 'C.v'],
    ['a function a field holds', 'class C { h = (a = f()) => a; }', 'C.h'],
    ['a method of an object', 'const o = { m(a = f()) {} };', 'o.m'],
    ['an arrow an object holds', 'const o = { m: (a = f()) => a };', 'o.m'],
    ['a wrapped function an object holds', 'const o = { m: (function (a = f()) {}) };', 'o.m'],
    ['an immediately called function', '((a = f()) => a)();', '$iife'],
    ['a returned function', 'function g() { return (a = f()) => a; }', 'g.$return'],
    ['a nested function', 'function g() { function n(a = f()) {} }', 'g.n'],
    ['a nested const', 'function g() { const n = (a = f()) => a; }', 'g.n'],
    ['a method of a nested class', 'function g() { class N { m(a = f()) {} } }', 'g.N.m'],
    [
      'a function a nested class`s field holds',
      'function g() { class N { h = (a = f()) => a; } }',
      'g.N.h',
    ],
    ['a function a property is assigned', 'w.onload = (a = f()) => a;', 'w.onload'],
    [
      'a function a parameter`s property is assigned',
      'function s(el) { el.x = function (a = f()) {}; }',
      's.el.x',
    ],
  ])('%s', async (_title, line, owner) => {
    const file = await extract(path, ['function f() {}', line]);
    expect(calls(file)).toEqual([`${owner}:0 f`]);
  });

  it('a function given to a call, to `new` or by name: the default is its own, not its surroundings`', async () => {
    const file = await extract(path, [
      'function f() {}',
      'on((a = f()) => a);',
      'new P(function (a = f()) {});',
      'on(function g(a = f()) {});',
      'function o() { on((a = f()) => a); }',
    ]);
    expect(calls(file)).toEqual([
      '$root:0 on',
      'on():0 f',
      '$root:1 P',
      'P():0 f',
      '$root:2 on',
      'on().g:0 f',
      'o:0 on',
      'o.on():0 f',
    ]);
  });

  it('every default and computed key of a pattern, in source order, then the body', async () => {
    const file = await extract(path, [
      'function g({ a = a1(), [b1()]: b, c: [d = d1(e1())] = c1() } = p1(), h = h1(), ...[i = i1()]) {',
      '  last();',
      '}',
    ]);
    expect(calls(file)).toEqual([
      'g:0 a1',
      'g:1 b1',
      'g:2 d1',
      'g:3 e1',
      'g:4 c1',
      'g:5 p1',
      'g:6 h1',
      'g:7 i1',
      'g:8 last',
    ]);
  });

  it('a function that is the default has no METHOD, as in a body: its calls are the function`s', async () => {
    const file = await extract(path, [
      'function g(a = () => f(), b = function () { f(); }, c = [() => f()]) {}',
    ]);
    expect([ids(file, 'METHOD'), calls(file)]).toEqual([['METHOD:g'], ['g:0 f', 'g:1 f', 'g:2 f']]);
  });

  it('nor has one in parentheses or a conditional: a default is no `return`', async () => {
    const file = await extract(path, [
      'function g(a = (() => f()), b = x ? () => f() : () => f()) {}',
    ]);
    expect([ids(file, 'METHOD'), calls(file)]).toEqual([['METHOD:g'], ['g:0 f', 'g:1 f', 'g:2 f']]);
  });

  it.each([
    ['a callback', 'function g(a = on(() => f())) {}', 'g.on()', ['g:0 on', 'g.on():0 f']],
    ['a method of an object', 'function g(a = { k() { f(); } }) {}', 'g.k', ['g.k:0 f']],
    ['a method of a class', 'function g(a = class { m() { f(); } }) {}', 'g.$class.m', undefined],
    ['of a const arrow', 'const g = (a = on(() => f())) => a;', 'g.on()', ['g:0 on', 'g.on():0 f']],
    [
      'of a method',
      'class C { m(a = on(() => f())) {} }',
      'C.m.on()',
      ['C.m:0 on', 'C.m.on():0 f'],
    ],
    [
      'of a nested function',
      'function o() { function n(a = on(() => f())) {} }',
      'o.n.on()',
      ['o.n:0 on', 'o.n.on():0 f'],
    ],
    [
      'of a callback',
      'on((a = at(() => f())) => a);',
      'on().at()',
      ['$root:0 on', 'on():0 at', 'on().at():0 f'],
    ],
    [
      'of a method of an object',
      'const o = { m(a = at(() => f())) {} };',
      'o.m.at()',
      ['o.m:0 at', 'o.m.at():0 f'],
    ],
  ])('a function in a default has the METHOD it has in a body: %s', async (_t, line, id, want) => {
    const file = await extract(path, [line]);
    expect(ids(file, 'METHOD')).toContain(`METHOD:${id}`);
    expect(calls(file)).toEqual(want ?? [`${id}:0 f`]);
  });

  it.each([
    ['a declaration', 'function g(a = on(() => first())) { on(() => second()); }', 'g'],
    ['an expression body', 'const g = (a = on(() => first())) => on(() => second());', 'g'],
    ['a method', 'class C { m(a = on(() => first())) { on(() => second()); } }', 'C.m'],
    [
      'a nested function',
      'function o() { function n(a = on(() => first())) { on(() => second()); } }',
      'o.n',
    ],
  ])(
    'a callback in a default comes before the body`s of the same name: %s',
    async (_t, line, id) => {
      const file = await extract(path, [line]);
      // The second METHOD of a name takes an ordinal, and the two share a counter of CALLs (I7).
      expect(calls(file)).toEqual([
        `${id}:0 on`,
        `${id}.on():0 first`,
        `${id}:1 on`,
        `${id}.on():1 second in ${id}.on():1`,
      ]);
    },
  );

  it.each([
    ['a declaration', "export function g(a = import('./lib')) {}", 'g', []],
    ['a callback', "on((a = import('./lib')) => a);", 'on()', ['$root:0 on']],
  ])(
    '`import()` in a default is a deferred IMPORT of the function: %s',
    async (_t, line, id, on) => {
      const file = await extract(path, [line]);
      const imports = file.nodes.filter((node) => node.label === 'IMPORT');
      expect(imports.map((n) => [bare(file, n.id), n.properties['is_deferred']])).toEqual([
        [`IMPORT:${id}:0`, true],
      ]);
      expect(calls(file)).toEqual(on);
    },
  );

  it('no statement holds a default: its CALL has no HAS_CALL, and the body`s keep theirs', async () => {
    const file = await extract(path, ['function g(a = f()) {', '  b();', '}']);
    expect(calls(file)).toEqual(['g:0 f', 'g:1 b']);
    expect(
      file.edges.filter((e) => e.type === 'HAS_CALL').map((e) => bare(file, e.to.key)),
    ).toEqual(['CALL:g:1']);
  });
});

describe.each(BOTH)('what a name in a default means (%s)', (path) => {
  it.each([
    ['a `var` of the body', 'function g(a = f()) { var f = 1; f(); }', ['g:0 f', 'g:1 f local']],
    [
      'a function of the body',
      'function g(a = f()) { function f() {} f(); }',
      ['g:0 f', 'g:1 f local = g().f().'],
    ],
    [
      'a const of the body',
      'const g = (a = f()) => { const f = () => {}; f(); };',
      ['g:0 f', 'g:1 f local = g().f().'],
    ],
    [
      'a const of a callback`s body',
      'on((a = f()) => { const f = 1; return a; });',
      ['$root:0 on', 'on():0 f'],
    ],
    ['a parameter', 'function g(f, a = f()) {}', ['g:0 f local']],
    ['a later parameter', 'function g(a = f(), f) {}', ['g:0 f local']],
    ['a rest parameter', 'function g(a = f(), ...f) {}', ['g:0 f local']],
    ['a name of a pattern', 'function g({ k: f }, a = f()) {}', ['g:0 f local']],
    ['its own name', 'function g({ f = f() }) {}', ['g:0 f local']],
    ['a key, which binds nothing', 'function g({ f: k }, a = f()) {}', ['g:0 f']],
    ['a callback`s parameter', 'on((f, a = f()) => a);', ['$root:0 on', 'on():0 f local']],
    ['a method`s parameter', 'const o = { m(f, a = f()) {} };', ['o.m:0 f local']],
    ['a parameter, in an arrow', 'function g(f, a = () => f()) {}', ['g:0 f local']],
    [
      'an arrow`s own parameter',
      'function g(a = (f) => f(), b = f()) {}',
      ['g:0 f local', 'g:1 f'],
    ],
    [
      'a function expression`s own name',
      'on(function f(a = f()) {});',
      ['$root:0 on', 'on().f:0 f local'],
    ],
    ['the own name of one a const holds', 'const g = function f(a = f()) {};', ['g:0 f local']],
    [
      'the own name of one an object holds',
      'const o = { m: function f(a = f()) {} };',
      ['o.m:0 f local'],
    ],
    [
      'a const of the body, from a callback',
      'function g(a = on(() => f())) { const f = 1; }',
      ['g:0 on', 'g.on():0 f'],
    ],
    [
      'a const of the body, from a class',
      'function g(a = class { m() { f(); } }) { const f = 1; }',
      ['g.$class.m:0 f'],
    ],
    [
      'a const of the body, from an object',
      'function g(a = { k() { f(); } }) { const f = 1; }',
      ['g.k:0 f'],
    ],
    [
      'a parameter, from a callback',
      'function g(f, a = on(() => f())) {}',
      ['g:0 on', 'g.on():0 f local'],
    ],
    [
      'a parameter, from a class',
      'function g(f, a = class { m() { f(); } }) {}',
      ['g.$class.m:0 f local'],
    ],
    ['a parameter, from an object', 'function g(f, a = { k() { f(); } }) {}', ['g.k:0 f local']],
    [
      'a const of the body of a function with no METHOD',
      'const q = [(a = f()) => { const f = 1; return a; }];',
      ['$root:0 f'],
    ],
    [
      'a parameter of a function with no METHOD that a class`s field holds',
      'class K { x = [(f, a = f()) => a]; }',
      ['$root:0 f local'],
    ],
    [
      'an arrow`s parameter, from a class in the arrow',
      'function g(a = (f) => { class Q { m() { f(); } } }) {}',
      ['g.Q.m:0 f local'],
    ],
  ])('%s', async (_title, line, want) => {
    expect(calls(await extract(path, ['export function f() {}', line]))).toEqual(want);
  });

  it.each([
    ['a function around it', 'function n(a = f()) {}', ['o.n:0 f local = o().f().']],
    [
      'a function around it, not the body`s',
      'function n(a = f()) { function f() {} f(); }',
      ['o.n:0 f local = o().f().', 'o.n:1 f local = o().n().f().'],
    ],
    [
      'a function around a callback',
      'on((a = f()) => a);',
      ['o:0 on', 'o.on():0 f local = o().f().'],
    ],
    ['from an arrow in the default', 'function n(a = () => f()) {}', ['o.n:0 f local = o().f().']],
    ['the parameter in front of it', 'function n(f, a = f()) {}', ['o.n:0 f local']],
    ['itself', 'function n(a = n()) {}', ['o.n:0 n local = o().n().']],
    ['itself, a const', 'const n = (a = n()) => a;', ['o.n:0 n local = o().n().']],
    ['a name the list writes', 'function n(a = (f = 1), b = f()) {}', ['o.n:0 f local']],
  ])('of a function in a function: %s', async (_title, line, want) => {
    const lines = ['export function o() {', '  function f() {}', `  ${line}`, '}'];
    expect(calls(await extract(path, lines))).toEqual(want);
  });

  // A classic script: a direct `eval` in the list binds in the function's variable environment, around the
  // parameters' (10.2.11 step 20), so a later default may read what it declares. One in the body, and a
  // function in a block (B.3.2.1), bind in the body's, which no default sees (step 28).
  it.each([
    [
      '`eval` in the list',
      'function n(a = eval(s), b = f()) {}',
      ['o.n:0 eval', 'o.n:1 f local'],
      ['o.n:0 eval', 'o.n:1 f local = o().f().'],
    ],
    [
      '`eval` in the list, for the body, which is inside it',
      'function n(a = eval(s)) { f(); }',
      ['o.n:0 eval', 'o.n:1 f local'],
      ['o.n:0 eval', 'o.n:1 f local = o().f().'],
    ],
    [
      '`eval` in the body',
      'function n(a = f()) { eval(s); }',
      ['o.n:0 f local = o().f().', 'o.n:1 eval'],
      undefined,
    ],
    [
      'a function in a block of the body',
      'function n(a = f()) { { function f() {} } }',
      ['o.n:0 f local = o().f().'],
      undefined,
    ],
  ])('in a script and in a module: %s', async (_title, line, script, module) => {
    const lines = ['function o() {', '  function f() {}', `  ${line}`, '}'];
    expect(calls(await extract(path, lines))).toEqual(script);
    expect(calls(await extract(path, [...lines, 'export {};']))).toEqual(module ?? script);
  });

  // Any word of a damaged list may be a parameter's name: none is linked past it.
  it.each([
    ['a word before a parameter', 'function g(const f, a = f()) {}'],
    ['no comma in a pattern', 'function g({ x f }, a = f()) {}'],
    ['a stray token in a pattern', 'function g([f,: ...r], a = f()) {}'],
    ['a default that does not end', 'function g(x = [(y) => y, f, a = f()) {}'],
  ])('a parameter list with a syntax error: %s', async (_title, line) => {
    const file = await extract(path, ['export function f() {}', line]);
    const sites = file.refSites.filter((site) => site.kind === 'call');
    expect(sites.map((site) => reads(file, site))).toEqual(['f local']);
  });

  it('a default of a function in a class`s field is looked up from where its body is', async () => {
    const file = await extract(path, ['class K { x = [(a = f()) => f()]; }']);
    const sites = file.refSites.filter((site) => site.kind === 'call');
    expect(sites.map((site) => site.scope)).toEqual(['$root', '$root']);
  });

  it('`this` in a default is the function`s own', async () => {
    const file = await extract(path, [
      'class C {',
      '  k() {}',
      '  static t() {}',
      '  constructor(a = this.k()) {}',
      '  m(a = this.k(), b = () => this.k()) {}',
      '  static s(a = this.t()) {}',
      '  h = (a = this.k()) => a;',
      '  n() {',
      '    on((a = this.k()) => a);',
      '    on(function (a = this.k()) {});',
      '    return { r(a = this.k()) {} };',
      '  }',
      '}',
    ]);
    expect(calls(file)).toEqual([
      'C.constructor:0 this.k this C#k().',
      'C.m:0 this.k this C#k().',
      'C.m:1 this.k this C#k().',
      'C.s:0 this.t this C#t().',
      'C.h:0 this.k this C#k().',
      'C.n:0 on',
      'C.n.on():0 this.k this C#k().',
      'C.n:1 on',
      'C.n.on():1 this.k in C.n.on():1',
      'C.n.r:0 this.k',
    ]);
  });

  it('`this` in a function in a default is what it is in one of the body', async () => {
    const file = await extract(path, [
      'class C {',
      '  k() {}',
      '  m(a = on(() => this.k()), b = at(function () { this.k(); })) {}',
      '}',
    ]);
    expect(calls(file)).toEqual([
      'C.m:0 on',
      'C.m.on():0 this.k this C#k().',
      'C.m:1 at',
      'C.m.at():0 this.k',
    ]);
  });

  // The sparse rule (I13): a PARAM or a module MEMBER reaches each call it is a bare argument of.
  it.each([
    [
      'both',
      'function g(a, b = f(a, M)) {}',
      ['MEMBER:M -> CALL:g:0 (M)', 'PARAM:g.a -> CALL:g:0 (a)'],
    ],
    ['a callback`s own', 'on((a, b = f(a)) => b);', ['PARAM:on().a -> CALL:on():0 (a)']],
    [
      'a const the body hides',
      'function g(a = f(M)) { const M = 2; }',
      ['MEMBER:M -> CALL:g:0 (M)'],
    ],
    ['a parameter the list writes', 'function g(a, b = (a = 1), c = f(a)) {}', []],
    ['another function`s parameter', 'function g(a, b = (a) => f(a)) {}', []],
    ['a name of a pattern', 'function g({ M }, b = f(M)) {}', []],
    ['a function expression`s own name', 'on(function M(a = f(M)) {});', []],
    ['the own name of one a const holds', 'const g = function M(a = f(M)) {};', []],
    ['a parameter around it', 'function o(M) { function n(a = f(M)) {} }', []],
  ])('what reaches a call in a default: %s', async (_title, line, want) => {
    const file = await extract(path, ['export function f() {}', 'const M = 1;', line]);
    const edges = file.edges
      .filter((e) => e.type === 'REACHING_DEF' && e.to.key.includes(':CALL:'))
      .map(
        (e) =>
          `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} (${String(e.properties['variable'])})`,
      );
    expect(edges.toSorted()).toEqual(want);
  });
});

describe('TypeScript alone', () => {
  it('a parameter`s decorator is no call of the constructor, and no function in it is a METHOD', async () => {
    const file = await extract('m.ts', [
      'function f() {}',
      'class C {',
      '  constructor(@In(f()) a = on(), @In(at(() => f())) private b: any) {}',
      '  m(@In(() => f()) c = on()) {}',
      '}',
    ]);
    expect(calls(file)).toEqual(['C.constructor:0 on', 'C.m:0 on']);
    expect(ids(file, 'METHOD')).toEqual(['METHOD:C.constructor', 'METHOD:C.m', 'METHOD:f']);
  });

  it('a name a decorator reads is the class`s surroundings`, one a default reads the parameter', async () => {
    const file = await extract('m.ts', [
      'function f() {}',
      'class C { constructor(@In(f) f: any, a = f) {} }',
    ]);
    const uses = file.refSites.filter((site) => site.kind === 'reference').toSorted(inOrder);
    expect(uses.map((s) => `${bare(file, s.nodeId)} ${reads(file, s)}`)).toEqual([
      'METHOD:C.constructor f',
      'METHOD:C.constructor f local',
    ]);
  });

  it.each([
    [
      'the function around the class, not the parameter',
      'function o() { function f() {} class C { m(@In(f) f: any) {} } }',
      ['METHOD:o.C.m f local = o().f().'],
    ],
    [
      'from a function in the decorator',
      'function f() {} class C { constructor(@In(() => f) a: any) {} }',
      ['METHOD:C.constructor f'],
    ],
    [
      'a parameter of a function in the decorator',
      'function f() {} class C { constructor(@In((f) => f) a: any) {} }',
      ['METHOD:C.constructor f local'],
    ],
    [
      '`this`, which is no instance`s where the class is defined',
      'class C { k() {} m(@In(this.k) a: any, @In(() => this.k) b: any, c = this.k) {} }',
      ['METHOD:C.m this.k', 'METHOD:C.m this.k', 'METHOD:C.m this.k this C#k().'],
    ],
  ])('a name a decorator reads: %s', async (_title, line, want) => {
    const file = await extract('m.ts', [line]);
    const uses = file.refSites.filter((site) => site.kind === 'reference').toSorted(inOrder);
    expect(uses.map((s) => `${bare(file, s.nodeId)} ${reads(file, s)}`)).toEqual(want);
  });

  it('the type a parameter or a module variable gives a receiver there', async () => {
    const file = await extract('m.ts', [
      'class S { get() {} }',
      'const v = new S();',
      'function a(s: S, x = s.get()) { const t = s; }',
      'function b(x = v.get()) { const v = 1; }',
      'function c(v: any, x = v.get()) {}',
      'on((s: S, x = s.get()) => x);',
      'function d({ s }: { s: S }, x = () => s.get()) {}',
      'class C { private s: S; m(x = this.s.get()) {} }',
    ]);
    const typed = file.refSites
      .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'get')
      .toSorted(inOrder)
      .map((s) => `${bare(file, s.scope)} ${bare(file, s.receiverType ?? '-')}`);
    expect(typed).toEqual([
      'METHOD:a S',
      'METHOD:b S',
      'METHOD:c -',
      'METHOD:on() S',
      'METHOD:d S',
      'METHOD:C.m S',
    ]);
  });

  it('a type is read outside the function in a decorator, and never from the body in a parameter', async () => {
    const file = await extract('m.ts', [
      'class S { get() {} }',
      'class C { m(@In(w.get) w: S) {} }',
      'const K = class T { k() {} m(a: T, b = a.k()) { class T { k() {} } return T; } };',
    ]);
    const typed = file.refSites
      .filter((s) => /^(?:get|k)$/.test(s.nameParts.at(-1) ?? ''))
      .toSorted(inOrder)
      .map((s) => `${s.kind} ${s.nameParts.join('.')} ${bare(file, s.receiverType ?? '-')}`);
    expect(typed).toEqual(['reference w.get -', 'call a.k K']);
  });

  it('a JSX attribute`s function', async () => {
    const file = await extract('v.tsx', [
      'function V() { return <A on={(a = f()) => a} />; }',
      'const W = <B on={function (a = f()) {}} />;',
    ]);
    expect(calls(file)).toEqual(['V.on:0 f', 'W.on:0 f']);
  });
});
