// BMO-268 (controller decision 520): the classes a JavaScript variable or class field may hold, through
// createExtractor on real trees: RefSite.receiverType, receiverPath and receiverTypes on the calls made on
// one, and TypeMember.type on a class's fields. Every expected value is worked out by hand from decision
// 520b and C-EXTRACT's docs (contract.ts), and from ECMA-262, never from running code:
// - 10.2.2, 13.3.5: `new X(..)` gives an object of the class X; 13.15.2: an assignment's value is its right
//   side's, and `||=`, `??=` and `&&=` store their right side or nothing.
// - 13.14, 13.13: `c ? a : b`, `a || b` and `a ?? b` give the value of one of two expressions.
// - a call on `null` or `undefined` throws (13.3.6.1, 7.3.2), so neither is a class the call may run in.
// - 9.1, 10.2.11, 14.2: a name means what its nearest scope binds, and `var` belongs to the function.
// - 15.7.14: a class's fields are its instance's own; `this` in an arrow function is the method's.
// A row says what the one call `m` of the source may run in: the class, the fields read on the way, or
// `-` when some value it may hold is not one the source names a class for (decision 502: no guess).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const reg = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) reg.register(lang);
reg.freeze();
const load = async (r: { readonly wasmFile: string }) => ({
  ok: true as const,
  bytes: new Uint8Array(await readFile(join(WASM, r.wasmFile))),
  origin: r.wasmFile,
});
const service = createParseService({ registry: reg, source: { describe: () => WASM, load } });
afterAll(() => service.dispose());

async function extract(source: string, path = 'src/a.js'): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const out = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

const IMPORTS = "import X, { Y } from './x.js';\nimport * as NS from './x.js';\n";

/** An fqn less its file. */
const short = (file: ExtractedFile, text: string): string => text.replace(`\`${file.path}\`/`, '');

/** What each call of `m` carries, in order of place: `X`, `C / f g` with its path, `X | Y`, or `-`. */
function held(file: ExtractedFile): string {
  return file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'm')
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map(({ receiverType, receiverPath, receiverTypes }) => {
      if (receiverType !== undefined && receiverTypes !== undefined) throw new Error('both');
      const types = receiverTypes ?? (receiverType === undefined ? [] : [receiverType]);
      if (receiverTypes !== undefined && receiverTypes.length < 2)
        throw new Error('one of several');
      const path = receiverPath === undefined ? '' : ` / ${receiverPath.join(' ')}`;
      return types.length === 0 ? `-${path}` : types.map((t) => short(file, t)).join(' | ') + path;
    })
    .join(', ');
}

const clean = async (source: string, path?: string): Promise<ExtractedFile> => {
  const file = await extract(source, path);
  if (file.syntaxError !== undefined) throw new Error(`${source}: ${file.syntaxError}`);
  return file;
};

type Row = readonly [what: string, source: string, want: string];

describe('a variable whose every write is `new X()` (520b)', () => {
  it.each<Row>([
    ['const', 'const x = new X(); x.m();', 'X'],
    ['let', 'let x = new X(1, 2); x.m();', 'X'],
    ['var', 'var x = new X; x.m();', 'X'],
    ['one of a list', 'let a = new Y(), x = new X(), b; x.m();', 'X'],
    ['in a function', 'export default function () { const x = new X(); x.m(); }', 'X'],
    ['read in a function inside', 'const x = new X(); const f = () => { g(() => x.m()); };', 'X'],
    ['read before the write, in the text', 'function f() { x.m(); } const x = new X(); f();', 'X'],
    ['assigned later', 'let x; x = new X(); x.m();', 'X'],
    ['assigned in a function', 'let x; function start() { x = new X(); } x.m();', 'X'],
    ['null before and after', 'let x = null; x = new X(); x = undefined; x = void 0; x.m();', 'X'],
    ['the same class twice', 'let x = new X(1); if (c) x = new X(2); x.m();', 'X'],
    ['a class and null by a condition', 'const x = c ? new X() : null; x.m();', 'X'],
    ['made when missing', 'let x; x = x || new X(); x.m();', 'X'],
    ['||=', 'let x; x ||= new X(); x.m();', 'X'],
    ['??=', 'let x = null; x ??= new X(); x.m();', 'X'],
    ['&&=', 'let x = new X(); x &&= new X(); x.m();', 'X'],
    ['a chain, both names', 'let a, x; a = x = new X(); a.m(); x.m();', 'X, X'],
    ['the value of an assignment', 'let x; const y = (x = new X()); y.m();', 'X'],
    ['parentheses', 'const x = (new X()); (x).m();', 'X'],
    ['an optional call', 'let x; x = new X(); x?.m(); x.m?.();', 'X, X'],
    ['another name for it', 'const a = new X(); const x = a; x.m();', 'X'],
    ['var in a block, read outside it', 'function f() { if (c) { var x = new X(); } x.m(); }', 'X'],
    ['var declared twice', 'var x = new X(); var x; x.m();', 'X'],
    ['exported', 'export const x = new X(); x.m();', 'X'],
    ['a for loop makes it', 'for (let x = new X(); c; ) x.m();', 'X'],
    ['no variable: new X().m()', 'new X().m();', 'X'],
    ['no variable, in parentheses', '(new X()).m();', 'X'],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['two writes', 'let x = new X(); if (c) x = new Y(); x.m();', 'X | Y'],
    ['in the order they are read', 'let x; x = new Y(); x = new X(); x.m();', 'Y | X'],
    ['a condition', 'const x = c ? new X() : new Y(); x.m();', 'X | Y'],
    ['??', 'let y = null; y = new X(); const x = y ?? new Y(); x.m();', 'X | Y'],
    ['through another name', 'let a = new X(); a = new Y(); const x = a; x.m();', 'X | Y'],
    ['no variable', '(c ? new X() : new Y()).m();', 'X | Y'],
    ['each once', 'let x = new X(); x = new Y(); x = new X(); x.m();', 'X | Y'],
  ])('several classes: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['a call', 'let x = new X(); x = f(); x.m();', '-'],
    ['a call first', 'let x = f(); x = new X(); x.m();', '-'],
    ['a call, in another function', 'let x = new X(); const g = () => { x = f(); }; x.m();', '-'],
    ['a call on one side', 'const x = c ? new X() : f(); x.m();', '-'],
    ['a call before ||', 'const x = f() || new X(); x.m();', '-'],
    ['a call after ??', 'let x = new X(); x = x ?? f(); x.m();', '-'],
    ['a && b may be a', 'const x = c && new X(); x.m();', '-'],
    ['||= a call', 'let x = new X(); x ||= f(); x.m();', '-'],
    ['+=', 'let x = new X(); x += 1; x.m();', '-'],
    ['++', 'let x = new X(); x++; x.m();', '-'],
    ['a number', 'let x = 0; x = new X(); x.m();', '-'],
    ['an object literal', 'let x = {}; x = new X(); x.m();', '-'],
    ['what a method gives', 'const x = new X().init(); x.m();', '-'],
    ['await', 'async function f() { const x = await new X(); x.m(); }', '-'],
    ['an array pattern', 'let x = new X(); [x] = f(); x.m();', '-'],
    ['a rest pattern', 'let x = new X(); [...x] = f(); x.m();', '-'],
    ['an object pattern', 'let x = new X(); ({ x } = f()); x.m();', '-'],
    ['a renamed key', 'let x = new X(); ({ a: x } = f()); x.m();', '-'],
    ['a default in a pattern', 'let x = new X(); ({ x = 1 } = f()); x.m();', '-'],
    ['declared by a pattern', 'const { x } = new X(); x.m();', '-'],
    ['a loop over values', 'let x = new X(); for (x of f()) g(); x.m();', '-'],
    ['a loop that declares it', 'for (const x of f()) x.m();', '-'],
    ['a loop var', 'var x = new X(); for (var x in f()) g(); x.m();', '-'],
    ['a parameter', 'function f(x) { x = new X(); x.m(); }', '-'],
    ['a default parameter', 'function f(x = new X()) { x.m(); }', '-'],
    ['another name for a parameter', 'function f(p) { const x = p; x.m(); }', '-'],
    ['a caught error', 'try { f(); } catch (x) { x.m(); }', '-'],
    ['never written', 'let x; x.m();', '-'],
    ['only null', 'let x = null; x.m();', '-'],
    ['no declaration in the file', 'x = new X(); x.m();', '-'],
    ['a function of the name', 'function x() {} x = new X(); x.m();', '-'],
    ['an import', 'Y.m();', '-'],
    ['a method stored on it, let', 'function f() { let x = new X(); x.m = g; x.m(); }', '-'],
    ['a method stored on it later', 'function f() { const x = new X(); x.m(); x.m = g; }', '-'],
  ])('no guess: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['a parameter of the name', 'const x = new X(); function f(x) { x.m(); } x.m();', '-, X'],
    ['a write to the inner one', 'let x = new X(); function f(x) { x = g(); } x.m();', 'X'],
    ['a write to an inner let', 'let x = new X(); { let x = f(); x = g(); } x.m();', 'X'],
    ['each its own', 'let x = new X(); { let x = new Y(); x.m(); } x.m();', 'Y, X'],
    [
      'two functions',
      'function f() { let x = new X(); x.m(); } function g() { let x = new Y(); x.m(); }',
      'X, Y',
    ],
    ['a caught error of the name', 'let x = new X(); try { f(); } catch (x) { x.m(); }', '-'],
    ['a named function expression', 'let x = new X(); f(function x() { x.m(); });', '-'],
    ['a class of the name', 'let x = new X(); { class x {} x.m(); }', '-'],
    ['another property stored on it', 'function f() { const x = new X(); x.n = g; x.m(); }', 'X'],
  ])('the nearest binding: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it('a file that calls eval or has a with may write any variable', async () => {
    const own = 'class X { m() {} }\nlet x = new X();\n';
    expect([
      held(await clean(`${own}x.m();`)),
      held(await clean(`${own}eval(code); x.m();`)),
      held(await clean(`${own}with (o) { x = f(); } x.m();`)),
      held(await clean(`${own}o.eval(code); x.m();`)),
    ]).toEqual(['X', '-', '-', 'X']);
  });

  it('a damaged tree says nothing about the rest', async () => {
    const file = await extract(`${IMPORTS}const x = new X(); x.m();\nconst = = ;\n`);
    expect(file.syntaxError).toBeDefined();
    expect(held(file)).toBe('-');
  });

  it('every JavaScript extension, and no TypeScript file', async () => {
    const source = `${IMPORTS}let x = new X(); if (c) x = new Y(); x.m();`;
    const paths = ['src/a.jsx', 'src/a.mjs', 'src/a.cjs', 'src/a.ts', 'src/a.tsx'];
    const got = await Promise.all(paths.map(async (path) => held(await clean(source, path))));
    // TypeScript reads the declared type: the first `new` (BMO-229 R1a).
    expect(got).toEqual(['X | Y', 'X | Y', 'X | Y', 'X', 'X']);
  });
});

describe('the class `new X()` names', () => {
  it.each<Row>([
    ['a class of the module', 'class K {} const x = new K(); x.m();', 'K'],
    ['a class declared after', 'const f = () => { const x = new K(); x.m(); }; class K {}', 'K'],
    ['a class that extends', 'class K extends X {} const x = new K(); x.m();', 'K'],
    ['in its own body', 'class K { static make() { const x = new K(); x.m(); } }', 'K'],
    ['a member of a namespace import', 'const x = new NS.Y(); x.m();', 'NS.Y'],
    ['a required name', "const R = require('./r'); const x = new R(); x.m();", 'R'],
    [
      'a member of a required module',
      "const r = require('./r'); const x = new r.K(); x.m();",
      'r.K',
    ],
    ['a constructor function', 'function K() {} const x = new K(); x.m();', 'K'],
    ['a built-in', 'const x = new Map(); x.m();', 'Map'],
    [
      'a class in a function: its SYMBOL',
      'function f() { class K {} const x = new K(); x.m(); }',
      'f().K#',
    ],
    ['a class in a block', 'function f() { { class K {} const x = new K(); x.m(); } }', 'f().K#'],
    [
      'the nearest of two',
      'class K {} function f() { class K {} const x = new K(); x.m(); }',
      'f().K#',
    ],
    [
      'a class in a function that extends',
      'function f() { class K extends X {} const x = new K(); x.m(); }',
      '-',
    ],
    ['a parameter', 'function f(X) { const x = new X(); x.m(); }', '-'],
    [
      'a class expression in a function',
      'function f() { const K = class {}; const x = new K(); x.m(); }',
      '-',
    ],
    ['a member of a parameter', 'function f(o) { const x = new o.K(); x.m(); }', '-'],
    ['a longer path', 'const x = new NS.a.K(); x.m();', '-'],
    ['an index', "const x = new NS['Y'](); x.m();", '-'],
    ['what a call gives', 'const x = new (f())(); x.m();', '-'],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });
});

/** `[static ]<name>[: <type>][ own]` per property entry of the class; `own` for an overwritten name. */
const fields = (file: ExtractedFile, owner = 'C'): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.kind === 'property' && short(file, m.typeFqn) === `${owner}#`)
    .map((m) => {
      const type = m.type === undefined ? '' : `: ${short(file, m.type)}`;
      return `${m.static ? 'static ' : ''}${m.name}${type}${m.overwritten === true ? ' own' : ''}`;
    });
it.each<readonly [string, string, readonly string[]]>([
  ['written in the constructor', 'constructor() { this.f = new X(); }', ['f: X own']],
  ['written in a method', 'go() { this.f = new X(); }', ['f: X own']],
  ['declared with a value', 'f = new X();', ['f: X']],
  ['a private one', '#f = new X();', ['#f: X']],
  ['declared, then written', 'f; constructor() { this.f = new X(); }', ['f: X']],
  ['a name in quotes', "'f' = new X();", ['f: X']],
  ['set to null too', 'f = null; go() { this.f = new X(); } stop() { this.f = null; }', ['f: X']],
  ['made when missing', 'go() { this.f ||= new X(); }', ['f: X own']],
  ['two classes: an entry each', 'f = new X(); go() { this.f = new Y(); }', ['f: X', 'f: Y']],
  [
    'two, not declared',
    'a() { this.f = new X(); } b() { this.f = new Y(); }',
    ['f: X own', 'f: Y own'],
  ],
  ['in an arrow function', 'go() { g(() => { this.f = new X(); }); }', ['f: X own']],
  ['a namespace member', 'f = new NS.Y();', ['f: NS.Y']],
  ['through a variable', 'go() { const x = new X(); this.f = x; }', ['f: X own']],
  ['a parameter too', 'f = new X(); set(v) { this.f = v; }', ['f']],
  ['a parameter', 'constructor(v) { this.f = v; }', ['f own']],
  ['a pattern', 'f = new X(); go() { ({ f: this.f } = g()); }', ['f']],
  ['++', 'f = new X(); go() { this.f++; }', ['f']],
  ['another field', 'f = new X(); go() { this.f = this.g; }', ['f']],
  ['never written', 'f;', ['f']],
  ['static', 'static f = new X();', ['static f']],
  [
    "a static method writes the class's own",
    'f = new X(); static go() { this.f = g(); }',
    ['f: X', 'static f own'],
  ],
  [
    'a class expression writes its own',
    'f = new X(); go() { return class { h() { this.f = g(); } }; }',
    ['f: X'],
  ],
  ['a function of its own', 'f = new X(); go() { g(function () { this.f = h(); }); }', ['f']],
  ['another name for this', 'f = new X(); go() { const self = this; self.f = h(); }', ['f']],
])('what it holds: %s', async (_what, body, want) => {
  expect(fields(await clean(`${IMPORTS}export class C { ${body} }`))).toEqual(want);
});

/** A class whose field f holds an X, and then `after`. */
const holder = (after: string): string => `${IMPORTS}export class C { f = new X(); }\n${after}`;

describe('a class field', () => {
  const C = 'class C { constructor() { this.f = new X(); } ';
  it.each<Row>([
    ['this.f.m()', `${C} go() { this.f.m(); } }`, 'C / f'],
    ['in an arrow function', `${C} go() { g(() => this.f.m()); } }`, 'C / f'],
    ['in the constructor', 'class C { constructor() { this.f = new X(); this.f.m(); } }', 'C / f'],
    ['in an accessor', `${C} get v() { return this.f.m(); } }`, 'C / f'],
    ['in a field', `${C} v = () => this.f.m(); }`, 'C / f'],
    ['a private field', 'class C { #f = new X(); go() { this.#f.m(); } }', 'C / #f'],
    ['an optional step', `${C} go() { this.f?.m(); } }`, 'C / f'],
    ['two steps', `${C} go() { this.a.b.m(); } }`, 'C / a b'],
    ['of a variable', `${C} } const c = new C(); c.f.m();`, 'C / f'],
    ['of an import', 'const c = new X(); c.f.m();', 'X / f'],
    ['of a new object', 'new X().f.m();', 'X / f'],
    ['held by a variable', `${C} go() { const x = this.f; x.m(); } }`, 'C / f'],
    ['in a class in a function', 'function k() { class C { go() { this.f.m(); } } }', 'k().C# / f'],
    ['in a function of its own', `${C} go() { g(function () { this.f.m(); }); } }`, '-'],
    ['in a static method', `${C} static go() { this.f.m(); } }`, '-'],
    ['in an object of the method', `${C} go() { return { h() { this.f.m(); } }; } }`, '-'],
    [
      'in the class of a method',
      `${C} go() { class D { h() { this.f.m(); } } } }`,
      'C#go().D# / f',
    ],
    ['a field or an object', `${C} go() { const x = c ? this.f : new Y(); x.m(); } }`, '-'],
    ['of one of two classes', 'const c = d ? new X() : new Y(); c.f.m();', '-'],
    ['an index', "const c = new X(); c['f'].m();", '-'],
    ['of a parameter', 'function g(c) { c.f.m(); }', '-'],
    ['of an object it was stored on', 'function g() { const c = new X(); c.f = h; c.f.m(); }', '-'],
    ['with m stored on it', `${C} go() { this.f.m = g; this.f.m(); } }`, '-'],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it('a write of the name on another object of the file refuses, but for null', async () => {
    expect([
      fields(await clean(holder('export const set = (c, v) => { c.f = v; };'))),
      fields(await clean(holder('const c = new C(); c.f = new Y();'))),
      fields(await clean(holder('export const set = (c, v) => { c.g = v; };'))),
      fields(await clean(holder('export const drop = (c) => { c.f = null; };'))),
    ]).toEqual([['f'], ['f'], ['f: X'], ['f: X']]);
  });

  it('two classes keep their own, one of them in a function', async () => {
    const file = await clean(
      `${IMPORTS}class C { f = new X(); }\nfunction k() { class D { f = new Y(); } class E { f = new D(); } }`,
    );
    expect([fields(file), fields(file, 'k().D'), fields(file, 'k().E')]).toEqual([
      ['f: X'],
      ['f: Y'],
      ['f: k().D#'],
    ]);
  });
});

describe('beside the other receiver rules', () => {
  it('a method of the class, an inherited one, and a function stored on the object keep their own', async () => {
    const file = await clean(
      [
        IMPORTS,
        'class K extends X { n() {} go() { this.n(); this.m(); } }',
        'const x = new X();',
        'x.m = () => {};',
        'x.m();',
        'class P { constructor() { this.m = () => {}; } }',
        'const p = new P();',
        'p.m();',
      ].join('\n'),
    );
    const of = (name: string): string[] =>
      file.refSites
        .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === name)
        .map((s) =>
          [s.thisMethod, s.receiverObject, s.receiverType, s.receiverTypes?.join()]
            .map((part) => (part === undefined ? '-' : short(file, part)))
            .join(' '),
        );
    expect([of('n'), of('m')]).toEqual([['K#n(). - K -'], ['- - K -', '- x. - -', '- P# - -']]);
  });
});
