// RefSite.localFunction (BMO-245, controller decisions 464 and 465), through the Extractor on real
// wasm parse trees. Every expected value is worked by hand from local-functions.ts's rules (the
// readings of 464 a-f that 465 approved) and ECMA-262 (9.1 environment records, 10.2.11
// FunctionDeclarationInstantiation, 14.2 blocks, 14.3 let/const/var, B.3.2.1 Annex B), and from the
// SYMBOL fqns decision 399 gives nested declarations (`outer().f().`: transparent through blocks and
// inline functions). None is read from running code.
//
// Each case lists every `call` ref site with exactly one name part and no computedReceiver, as
// `L<line> <name> <localFunction without the file's path prefix, or ->>`, lines 1-based. Every case
// also checks that no other site carries localFunction, and that a carrier only sits on a site that
// carries boundLocally.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, RefSite } from './contract';
import { createExtractor } from './extractor';
import { localFunctionsOf } from './local-functions';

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

/**
 * Parses `lines` at `path` (its extension picks the grammar) and extracts it (throws if not `ok`);
 * `then` runs on the file and the same tree before the parse handle is released.
 */
async function extract<T>(
  lines: readonly string[],
  path: string,
  then: (file: ExtractedFile, root: Parameters<typeof localFunctionsOf>[1]) => T,
): Promise<T> {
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
    return then(withoutUses(outcome.file), parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const isListed = (s: RefSite): boolean =>
  s.kind === 'call' && s.nameParts.length === 1 && s.computedReceiver !== true;

/** The listed sites as rows, in source order; throws on a carrier anywhere else. */
function carriers(file: ExtractedFile): string[] {
  const prefix = `\`${file.path}\`/`;
  const misplaced = file.refSites.filter(
    (s) => s.localFunction !== undefined && (!isListed(s) || s.boundLocally !== true),
  );
  if (misplaced.length > 0) throw new Error(`misplaced: ${misplaced.map((s) => s.id).join()}`);
  return file.refSites
    .filter(isListed)
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) => {
      const fqn = s.localFunction;
      const shown =
        fqn === undefined ? '-' : fqn.startsWith(prefix) ? fqn.slice(prefix.length) : fqn;
      return `L${String(s.position.row + 1)} ${s.nameParts.join('.')} ${shown}`;
    });
}

const rows = async (path: string, lines: readonly string[]): Promise<string[]> =>
  extract(lines, path, (file) => carriers(file));

describe('localFunction links the deciding nested function (decision 464 b, d)', () => {
  it('a hoisted declaration, a const arrow before and after its declarator, generators, a const function expression, an async arrow and a new', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  early();',
        '  arrow();',
        '  function early() {}',
        '  const arrow = () => 1;',
        '  arrow();',
        '  function* gen() {}',
        '  gen();',
        '  const fe = function () {};',
        '  fe();',
        '  const ag = async () => {};',
        '  ag();',
        '  const gf = function* () {};',
        '  gf();',
        '  new Ctor();',
        '  function Ctor() {}',
        '}',
      ]),
    ).toEqual([
      'L2 early outer().early().',
      'L3 arrow outer().arrow().',
      'L6 arrow outer().arrow().',
      'L8 gen outer().gen().',
      'L10 fe outer().fe().',
      'L12 ag outer().ag().',
      'L14 gf outer().gf().',
      'L15 Ctor outer().Ctor().',
    ]);
  });

  // ECMA-262 8.6.2: `helper` in a default is a use, and `key` in a pattern's default another.
  it('a default value binds nothing, in a parameter or a pattern', async () => {
    expect(
      await rows('m.js', [
        'export function outer() {',
        '  function helper() {}',
        '  function f(a = helper) { helper(); }',
        '  function g({ b = helper }) { helper(); }',
        '  function h(helper = f) { helper(); f(); }',
        '}',
      ]),
    ).toEqual([
      'L3 helper outer().helper().',
      'L4 helper outer().helper().',
      'L5 helper -',
      'L5 f outer().f().',
    ]);
  });

  it('a TypeScript overload set is one function; two bodies, or signatures alone, are refused (f)', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function ov(a: string): string;',
        '  function ov(a: number): number;',
        '  function ov(a: unknown) {',
        '    return a;',
        '  }',
        '  ov(1);',
        '  function two() {}',
        '  function two() {}',
        '  two();',
        '  function sig(a: string): void;',
        "  sig('x');",
        '}',
      ]),
    ).toEqual(['L7 ov outer().ov().', 'L10 two -', 'L12 sig -']);
  });

  it('calls from a class method, an inline callback and an object-literal method reach the enclosing function', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  class K {',
        '    m() {',
        '      f();',
        '    }',
        '  }',
        '  [1].map(() => f());',
        '  const o = {',
        '    h() {',
        '      f();',
        '    },',
        '  };',
        '  return [K, o];',
        '}',
      ]),
    ).toEqual(['L5 f outer().f().', 'L8 f outer().f().', 'L11 f outer().f().']);
  });

  it('a nested function in a method, in a module-level const arrow and in a TSX component', async () => {
    expect(
      await rows('m.ts', [
        'export class C {',
        '  m() {',
        '    f();',
        '    function f() {}',
        '  }',
        '}',
        'export const top = () => {',
        '  g();',
        '  function g() {}',
        '};',
      ]),
    ).toEqual(['L3 f C#m().f().', 'L8 g top().g().']);
    expect(
      await rows('c.tsx', [
        'export function App() {',
        '  const render = () => <b />;',
        '  return (',
        '    <div onClick={() => render()}>',
        '      {render()}',
        '    </div>',
        '  );',
        '}',
      ]),
    ).toEqual(['L4 render App().render().', 'L5 render App().render().']);
  });

  it('only a one-name call carries it: `f.call()` and `o.f()` (o local, f a nested function) do not', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  const o = { f };',
        '  f.call(null);',
        '  o.f();',
        '  f();',
        '}',
      ]),
    ).toEqual(['L6 f outer().f().']);
  });
});

describe('the nearest binding decides; a nearer one is never skipped (decision 464 a, c)', () => {
  it('an inner declaration shadows an outer one, and recursion binds in the enclosing scope', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  function inner() {',
        '    function f() {}',
        '    f();',
        '  }',
        '  f();',
        '  inner();',
        '  function g(f: any) {',
        '    f();',
        '  }',
        '  g(f);',
        '  function rec() {',
        '    rec();',
        '  }',
        '  const later = () => {',
        '    const f = 1;',
        '    f();',
        '  };',
        '  later();',
        '  rec();',
        '}',
        'function f() {}',
      ]),
    ).toEqual([
      'L5 f outer().inner().f().',
      'L7 f outer().f().',
      'L8 inner outer().inner().',
      'L10 f -',
      'L12 g outer().g().',
      'L14 rec outer().rec().',
      'L18 f -',
      'L20 later outer().later().',
      'L21 rec outer().rec().',
    ]);
  });

  it('a parameter, catch parameter, let, var, destructuring, class, non-function const or function-expression name decides, and refuses', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  function p1(f: any) {',
        '    f();',
        '  }',
        '  function p2({ f }: any) {',
        '    f();',
        '  }',
        '  function p3(...f: any) {',
        '    f();',
        '  }',
        '  try {',
        '    f();',
        '  } catch (f: any) {',
        '    f();',
        '  }',
        '  function l1() {',
        '    let f = () => 1;',
        '    f();',
        '  }',
        '  function v1() {',
        '    var f = () => 1;',
        '    f();',
        '  }',
        '  function d1() {',
        '    const { f } = { f: () => 1 };',
        '    f();',
        '  }',
        '  function c1() {',
        '    class f {}',
        '    return new f();',
        '  }',
        '  function k1() {',
        '    const f = make();',
        '    f();',
        '  }',
        '  const n1 = function f() {',
        '    f();',
        '  };',
        '  return [p1, p2, p3, l1, v1, d1, c1, k1, n1];',
        '}',
        'function make() {',
        '  return () => 1;',
        '}',
      ]),
    ).toEqual([
      'L4 f -',
      'L7 f -',
      'L10 f -',
      'L13 f outer().f().',
      'L15 f -',
      'L19 f -',
      'L23 f -',
      'L27 f -',
      'L31 f -',
      'L34 make -',
      'L35 f -',
      'L38 f -',
    ]);
  });

  it('every function form binds its parameters: an arrow (bare and parenthesised), a method, a function expression, generators', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  [1].map(f => f());',
        '  [1].map((f) => f());',
        '  class K {',
        '    m(f: any) {',
        '      f();',
        '    }',
        '  }',
        '  const fe = function (f: any) {',
        '    f();',
        '  };',
        '  function* gn(f: any) {',
        '    f();',
        '  }',
        '  const gx = function* (f: any) {',
        '    f();',
        '  };',
        '  f();',
        '  return [K, fe, gn, gx];',
        '}',
      ]),
    ).toEqual([
      'L3 f -',
      'L4 f -',
      'L7 f -',
      'L11 f -',
      'L14 f -',
      'L17 f -',
      'L19 f outer().f().',
    ]);
  });

  it('a switch body, a loop head, an enum, an abstract class and a labelled declaration bind in their own scope', async () => {
    expect(
      await rows('m.ts', [
        'export function outer(x: number, fs: any[]) {',
        '  function f() {}',
        '  switch (x) {',
        '    case 1:',
        '      const f = 1;',
        '      f();',
        '  }',
        '  for (const f of fs) f();',
        '  for (let f = fs[0]; ; ) {',
        '    f();',
        '    break;',
        '  }',
        '  {',
        '    enum f {',
        '      A,',
        '    }',
        '    f();',
        '  }',
        '  {',
        '    abstract class f {}',
        '    f();',
        '  }',
        '  function g() {}',
        '  function inner() {',
        '    lab: function g() {}',
        '    g();',
        '  }',
        '  f();',
        '  g();',
        '  return inner;',
        '}',
      ]),
    ).toEqual([
      'L6 f -',
      'L8 f -',
      'L10 f -',
      'L17 f -',
      'L21 f -',
      'L26 g outer().inner().g().',
      'L28 f outer().f().',
      'L29 g outer().g().',
    ]);
  });

  it('a JavaScript `using` or `await using` binds its block (a LET)', async () => {
    expect(
      await rows('e.mjs', [
        'export async function outer(c) {',
        '  function f() {}',
        '  {',
        '    using f = c();',
        '    f();',
        '  }',
        '  {',
        '    await using f = c();',
        '    f();',
        '  }',
        '  f();',
        '}',
      ]),
    ).toEqual(['L4 c -', 'L5 f -', 'L8 c -', 'L9 f -', 'L11 f outer().f().']);
  });

  it("a name only a nested function binds is the module's: no carrier", async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function inner() {',
        '    function f() {}',
        '    return f;',
        '  }',
        '  f();',
        '  return inner;',
        '}',
        'function f() {}',
      ]),
    ).toEqual(['L6 f -']);
  });

  // Loop 13 decision 628: one of two declarators is a METHOD, as in a statement of its own.
  // Sprint 15N: a function in parentheses or under a cast is the const's, so a METHOD too.
  it('a const with a wrapped function is its METHOD, and a module-level block is a gap row', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  const w1 = (() => 1);',
        '  w1();',
        '  const w2 = (() => 1) as () => number;',
        '  w2();',
        '  const w3 = (() => 1) satisfies () => number;',
        '  w3();',
        '  const a = 1,',
        '    b = () => a;',
        '  b();',
        '}',
        '{',
        '  function blockF() {}',
        '  blockF();',
        '}',
      ]),
    ).toEqual([
      'L3 w1 outer().w1().',
      'L5 w2 outer().w2().',
      'L7 w3 outer().w3().',
      'L10 b outer().b().',
      'L14 blockF -',
    ]);
  });

  it('two declarations sharing one SYMBOL (a callback and the function, or two blocks) are refused (465 Q3)', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  [1].map(() => {',
        '    function sh() {}',
        '    sh();',
        '  });',
        '  function sh() {}',
        '  sh();',
        '}',
        'export function two(x: boolean) {',
        '  if (x) {',
        '    function b() {}',
        '    b();',
        '  } else {',
        '    function b() {}',
        '    b();',
        '  }',
        '}',
      ]),
    ).toEqual(['L4 sh -', 'L7 sh -', 'L12 b -', 'L15 b -']);
  });
});

/**
 * One source under several headers: `g`'s block declares `f`, and `f()` after the block is outside
 * it. Strict: the block's `f` binds the block alone (14.2), so `h`'s `f` decides. Non-strict: Annex
 * B.3.2.1 may assign `g`'s own `var f`, so it is refused. Lines are counted after `header`.
 */
const blockSource = (header: readonly string[]): string[] => [
  ...header,
  'function h() {',
  '  function f() {}',
  '  function g() {',
  '    {',
  '      function f() {}',
  '      f();',
  '    }',
  '    f();',
  '  }',
  '  g();',
  '}',
  'function outer() {',
  '  {',
  '    function m() {}',
  '  }',
  '  m();',
  '}',
  'function m() {}',
  'void [h, outer, m];',
];

const blockRows = (offset: number, strict: boolean): string[] => [
  `L${String(offset + 6)} f h().g().f().`,
  `L${String(offset + 8)} f ${strict ? 'h().f().' : '-'}`,
  `L${String(offset + 10)} g h().g().`,
  `L${String(offset + 16)} m -`,
];

describe('a block-level function binds its block; non-strict files refuse Annex B (decision 464 e)', () => {
  it('strict: an import or export, a "use strict" prologue, .mjs or .mts', async () => {
    expect(await rows('m.ts', blockSource(['export {};']))).toEqual(blockRows(1, true));
    expect(await rows('i.ts', blockSource(["import './x';"]))).toEqual(blockRows(1, true));
    expect(await rows('p.js', blockSource(["'use strict';"]))).toEqual(blockRows(1, true));
    expect(await rows('q.js', blockSource(['// a comment', '"use strict";']))).toEqual(
      blockRows(2, true),
    );
    expect(await rows('e.mjs', blockSource([]))).toEqual(blockRows(0, true));
    expect(await rows('t.mts', blockSource([]))).toEqual(blockRows(0, true));
    expect(await rows('x.js', blockSource(['export {};']))).toEqual(blockRows(1, true));
    expect(await rows('b.js', blockSource(['#!/usr/bin/env node', "'use strict';"]))).toEqual(
      blockRows(2, true),
    );
    expect(await rows('w.js', blockSource(["'use client';", "'use strict';"]))).toEqual(
      blockRows(2, true),
    );
  });

  it('non-strict: a classic script, CommonJS, a TypeScript script, a directive after a statement', async () => {
    expect(await rows('s.js', blockSource([]))).toEqual(blockRows(0, false));
    expect(await rows('c.cjs', blockSource([]))).toEqual(blockRows(0, false));
    expect(await rows('u.ts', blockSource([]))).toEqual(blockRows(0, false));
    expect(
      await rows('n.ts', blockSource(['namespace N {', '  export const x = 1;', '}'])),
    ).toEqual(blockRows(3, false));
    expect(await rows('d.js', blockSource(['var z = 1;', "'use strict';"]))).toEqual(
      blockRows(2, false),
    );
  });
});

describe('multiple bindings and writes refuse (decision 464 f, 465 Q2)', () => {
  it('a const function beside a declaration of its name (an early error that still parses) is two bindings: refused', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  const f = () => 1;',
        '  function f() {}',
        '  f();',
        '  const h = () => 1;',
        '  const h = () => 2;',
        '  h();',
        '}',
      ]),
    ).toEqual(['L4 f -', 'L7 h -']);
  });

  it('duplicate JavaScript declarations, a declaration beside a var or a parameter', async () => {
    expect(
      await rows('s.js', [
        'function outer(x) {',
        '  function d() {',
        '    return 1;',
        '  }',
        '  function d() {',
        '    return 2;',
        '  }',
        '  d();',
        '  function fv() {}',
        '  var fv;',
        '  fv();',
        '  function fp(y) {',
        '    function y() {}',
        '    y();',
        '  }',
        '  function ok() {}',
        '  ok();',
        '  return [x, fp];',
        '}',
      ]),
    ).toEqual(['L8 d -', 'L11 fv -', 'L14 y -', 'L17 ok outer().ok().']);
  });

  it('a write anywhere in the deciding scope refuses that name only', async () => {
    expect(
      await rows('s.js', [
        'function outer(g) {',
        '  function r() {}',
        '  r = g;',
        '  r();',
        '  function u() {}',
        '  u();',
        '  u++;',
        '  function ds() {}',
        '  [ds] = [g];',
        '  ds();',
        '  function w() {}',
        '  function inner() {',
        '    w = g;',
        '  }',
        '  w();',
        '  function fo() {}',
        '  for (fo of [g]) {',
        '  }',
        '  fo();',
        '  function ok() {}',
        '  let other = 1;',
        '  other += 2;',
        '  ok();',
        '  return [inner, other];',
        '}',
      ]),
    ).toEqual(['L4 r -', 'L6 u -', 'L10 ds -', 'L15 w -', 'L19 fo -', 'L23 ok outer().ok().']);
  });
});

describe('hoisting, writes, eval and Annex B reach exactly as far as their rules (465 Q2)', () => {
  it('a var below a statement, a for-var head and an augmented write refuse; eval below a statement refuses', async () => {
    expect(
      await rows('s.js', [
        'function v(c, xs) {',
        '  function f() {}',
        '  if (c) {',
        '    var f = 1;',
        '  }',
        '  f();',
        '  function h() {}',
        '  for (var h of xs) {',
        '  }',
        '  h();',
        '  function a() {}',
        '  a += 1;',
        '  a();',
        '  function o() {}',
        '  o ||= c;',
        '  o();',
        '}',
        'function ev4(s) {',
        '  function f() {}',
        '  if (s) {',
        '    eval(s);',
        '  }',
        '  f();',
        '}',
      ]),
    ).toEqual(['L6 f -', 'L10 h -', 'L13 a -', 'L16 o -', 'L21 eval -', 'L23 f -']);
  });

  it('a write outside the deciding scope, and a block function inside a nested function, do not refuse', async () => {
    expect(
      await rows('s.js', [
        'function wa() {',
        '  function f() {}',
        '  f();',
        '}',
        'function wb(g) {',
        '  var f;',
        '  f = g;',
        '  return f;',
        '}',
        'function ab() {',
        '  function f() {}',
        '  function inner() {',
        '    {',
        '      function f() {}',
        '    }',
        '  }',
        '  f();',
        '  return inner;',
        '}',
      ]),
    ).toEqual(['L3 f wa().f().', 'L17 f ab().f().']);
  });
});

describe("the deciding scope and every function scope the walk meets count, not only the call's own (465 Q2)", () => {
  it("a write, a direct eval and an Annex B name of a scope past the call's own function refuse; a block decides before an eval it is inside", async () => {
    expect(
      await rows('s.js', [
        'function w2(g) {',
        '  function r() {}',
        '  r = g;',
        '  [1].map(() => r());',
        '}',
        'function e5(s) {',
        '  function f() {}',
        '  eval(s);',
        '  [1].map(() => f());',
        '}',
        'function h2() {',
        '  function f() {}',
        '  function g() {',
        '    {',
        '      function f() {}',
        '    }',
        '    [1].map(() => f());',
        '  }',
        '  return g;',
        '}',
        'function e7(s) {',
        '  eval(s);',
        '  {',
        '    function f() {}',
        '    f();',
        '  }',
        '}',
      ]),
    ).toEqual(['L4 r -', 'L8 eval -', 'L9 f -', 'L17 f -', 'L22 eval -', 'L25 f e7().f().']);
  });

  it("a block, loop head, catch, switch or with between the call's function and the declaration decides", async () => {
    expect(
      await rows('m.ts', [
        'export function outer(fs: any[]) {',
        '  function f() {}',
        '  for (const f of fs) {',
        '    [1].map(() => f());',
        '  }',
        '  try {',
        '    fs.pop();',
        '  } catch (f) {',
        '    [1].map(() => f());',
        '  }',
        '  switch (fs.length) {',
        '    case 0:',
        '      const f = 1;',
        '      [1].map(() => f());',
        '  }',
        '  {',
        '    let f = 1;',
        '    [1].map(() => f());',
        '  }',
        '  f();',
        '}',
      ]),
    ).toEqual(['L4 f -', 'L9 f -', 'L14 f -', 'L18 f -', 'L20 f outer().f().']);
    expect(
      await rows('s.js', [
        'function wo(o) {',
        '  function f() {}',
        '  with (o) {',
        '    [1].map(() => f());',
        '  }',
        '  f();',
        '}',
      ]),
    ).toEqual(['L4 f -', 'L6 f wo().f().']);
  });

  it('parenthesised, as, satisfies, non-null and object-pattern write targets write the name', async () => {
    expect(
      await rows('s.js', [
        'function pw(g) {',
        '  function p() {}',
        '  (p) = g;',
        '  p();',
        '  function q() {}',
        '  (q)++;',
        '  q();',
        '  function t() {}',
        '  (t) += 1;',
        '  t();',
        '  function o() {}',
        '  ({ o } = g);',
        '  o();',
        '}',
      ]),
    ).toEqual(['L4 p -', 'L7 q -', 'L10 t -', 'L13 o -']);
    expect(
      await rows('m.ts', [
        'export function tw(g: any) {',
        '  function a() {}',
        '  (a as any) = g;',
        '  a();',
        '  function b() {}',
        '  (b satisfies any) = g;',
        '  b();',
        '  function c() {}',
        '  c! = g;',
        '  c();',
        '  function k() {}',
        '  k();',
        '}',
      ]),
    ).toEqual(['L4 a -', 'L7 b -', 'L10 c -', 'L12 k tw().k().']);
  });
});

describe('with, eval and a syntax error refuse (465 Q2)', () => {
  it('a call inside `with`; a direct eval in a searched non-strict body', async () => {
    expect(
      await rows('s.js', [
        'function outer(o, s) {',
        '  function f() {}',
        '  with (o) {',
        '    f();',
        '  }',
        '  f();',
        '  return s;',
        '}',
        'function ev(s) {',
        '  function f() {}',
        '  eval(s);',
        '  f();',
        '}',
        'function ev2(s) {',
        '  function f() {}',
        '  function inner() {',
        '    eval(s);',
        '  }',
        '  f();',
        '  return inner;',
        '}',
        'function ev3(s) {',
        '  function f() {}',
        '  function inner() {',
        '    eval(s);',
        '    f();',
        '  }',
        '  return inner;',
        '}',
      ]),
    ).toEqual([
      'L4 f -',
      'L6 f outer().f().',
      'L11 eval -',
      'L12 f -',
      'L17 eval -',
      'L19 f ev2().f().',
      'L25 eval -',
      'L26 f -',
    ]);
  });

  it('a strict file ignores eval: it cannot add a binding to its caller', async () => {
    expect(
      await rows('e.mjs', ['function ev(s) {', '  function f() {}', '  eval(s);', '  f();', '}']),
    ).toEqual(['L3 eval -', 'L4 f ev().f().']);
  });

  it('a file damaged only by an anonymous MISSING token (root.hasError, no ERROR node) gets no carrier', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  f();',
        '}',
        'function d() { if (a { g(); } }',
      ]),
    ).toEqual(['L3 f -', 'L5 g -']);
  });

  it('a file whose tree holds an error gets no carrier', async () => {
    expect(
      await rows('m.ts', [
        'export function outer() {',
        '  function f() {}',
        '  f();',
        '}',
        'let = ;',
      ]),
    ).toEqual(['L3 f -']);
  });
});

describe('localFunctionsOf on planted sites', () => {
  // 0-based rows: f's tokens at (2,17) in g's default, which reads outer's f and not the one g's body declares
  // (ECMA-262 10.2.11; loop 13 decision 622), (6,23) in k's default (inside an inner arrow),
  // (9,6) in a method of the class expression named f, (14,6) in a method of an anonymous class
  // expression, (21,6) in a static block whose own `var f` decides, and (2,11), the token `g` (no
  // identifier named f there: no carrier); the extractor's own site is the call on row 17.
  const SOURCE = [
    'export function outer() {',
    '  function f() {}',
    '  function g(a = f()) {',
    '    function f() {}',
    '    return a;',
    '  }',
    '  const k = (b = () => f()) => b;',
    '  const n2 = class f {',
    '    m() {',
    '      f();',
    '    }',
    '  };',
    '  const n3 = class {',
    '    m() {',
    '      f();',
    '    }',
    '  };',
    '  f();',
    '  class S {',
    '    static {',
    '      var f = 1;',
    '      f();',
    '    }',
    '  }',
    '  return [g, k, n2, n3, S];',
    '}',
  ];

  it("a call in a parameter list reads around the body, a class expression's own name decides, an anonymous one binds nothing, a static block hoists its own var; non-candidates and other sites keep their identity", async () => {
    const out = await extract(SOURCE, 'm.ts', (file, root) => {
      const real = file.refSites.find((s) => isListed(s) && s.position.row === 17);
      if (real === undefined) throw new Error('no f() site on line 18');
      const { localFunction: _carrier, ...bare } = real;
      const at = (tag: string, row: number, column: number): RefSite => ({
        ...bare,
        id: `${real.id}#${tag}`,
        position: { row, column },
      });
      const other: RefSite = { ...bare, id: `${real.id}#two`, nameParts: ['f', 'call'] };
      // The real linking site, each with one candidate gate failing.
      const { boundLocally: _bound, ...unbound } = bare;
      const free: RefSite = { ...unbound, id: `${real.id}#free` };
      const computed: RefSite = { ...bare, id: `${real.id}#cr`, computedReceiver: true };
      const base: RefSite = { ...bare, id: `${real.id}#base`, kind: 'base' };
      const input = [
        at('d1', 2, 17),
        at('d2', 6, 23),
        at('c1', 9, 6),
        at('c2', 14, 6),
        at('s1', 21, 6),
        at('t1', 2, 11),
        bare,
        other,
        free,
        computed,
        base,
      ];
      const result = localFunctionsOf(file.path, root, file.nodes, file.edges, input);
      return {
        carriers: result.map((s) => s.localFunction ?? '-'),
        same: result.map((s, i) => s === input[i]),
      };
    });
    const F = '`m.ts`/outer().f().';
    expect(out).toEqual({
      carriers: [F, F, '-', F, '-', '-', F, '-', '-', '-', '-'],
      same: [false, false, true, false, true, true, false, true, true, true, true],
    });
  });

  it('a TypeScript namespace is a barrier: a call inside one is refused (parsed inside a function here)', async () => {
    const out = await extract(
      [
        'export function outer() {',
        '  function f() {}',
        '  namespace N {',
        '    f();',
        '  }',
        '  f();',
        '}',
      ],
      'm.ts',
      (file, root) => {
        const real = file.refSites.find((s) => isListed(s) && s.position.row === 5);
        if (real === undefined) throw new Error('no f() site on line 6');
        const { localFunction: _carrier, ...bare } = real;
        const inside: RefSite = { ...bare, id: `${real.id}#ns`, position: { row: 3, column: 4 } };
        return localFunctionsOf(file.path, root, file.nodes, file.edges, [inside, bare]).map(
          (s) => s.localFunction ?? '-',
        );
      },
    );
    expect(out).toEqual(['-', '`m.ts`/outer().f().']);
  });

  it('returns the very array when no site changes', async () => {
    const same = await extract(
      ['export function outer() {', '  let f = () => 1;', '  f();', '}'],
      'm.ts',
      (file, root) =>
        localFunctionsOf(file.path, root, file.nodes, file.edges, file.refSites) === file.refSites,
    );
    expect(same).toBe(true);
  });
});
