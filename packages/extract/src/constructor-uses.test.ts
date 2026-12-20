// BMO-272 (controller decision 530): what a file does with each class it declares or imports, through
// createExtractor on real trees. Every expected entry is worked out by hand from decision 530, the rules in
// constructor-uses.ts's header and ECMA-262, never from running code:
// - 13.3.5.1: `new C(a)` gives C's constructor a; 13.3.7.1 and 15.7.14: `super(a)` gives it to the base, and a
//   derived class that writes no constructor passes on all it is given;
// - 13.3.8.1: no place from a spread on is told by the source;
// - 13.10, 13.5.3, 13.5.7: instanceof, typeof and `!` read a class and give another value, while `&&`, `||`,
//   `??`, `=`, the comma and `?:` may give the class itself;
// - 20.1.3.1: `x.constructor` is the class x was made from; 13.3.12: so is new.target, in its constructor;
// - 20.2.3.2: `C.bind(..)` is a function that constructs C;
// - 19.2.1 and 14.11: eval and `with` run or read names the source does not show;
// - 16.2.1, 16.2.2: what an import binds and what an export gives on.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, TypeMember } from './contract';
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

async function extract(path: string, ...lines: readonly string[]): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const source = [...lines, ''].join('\n');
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

/** `f().` a function, `&x.a` what the names x.a name, `o.` an object, `X` an object of class X, `?` untold. */
const value = ({ fqn, type, path = [], named }: TypeMember): string => {
  const read = type === undefined ? '?' : [type.replace(/\.$/, ''), ...path].join('.');
  const told = path.length === 0 && type?.endsWith('.') === true ? `${read}.` : read;
  return fqn ?? `${named === true ? '&' : ''}${told}`;
};

/** `<owner> <name>`, then a place's value, a spread's place or an entry's type, then `by` and its words. */
const line = (m: TypeMember): string => {
  const { name, type, path, by } = m;
  const rest = /\(\d+\)$/.test(name) ? value(m) : name.endsWith('(+)') ? path?.join('.') : type;
  const parts = [m.typeFqn, name || '-', rest, by === undefined ? undefined : `by ${by}`];
  return parts.filter((part) => part !== undefined).join(' ');
};

/** The CONSTRUCTOR USES of `file`, sorted. */
const usesOf = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => /^\*new|#(?:new|super)$/.test(m.typeFqn))
    .map((m) => line(m).replaceAll(`\`${file.path}\`/`, '').replaceAll('`', ''))
    .toSorted();

const js = async (...lines: readonly string[]): Promise<string[]> =>
  usesOf(await extract('src/a.js', ...lines));
const ts = async (...lines: readonly string[]): Promise<string[]> =>
  usesOf(await extract('src/a.ts', ...lines));

/** A class, a function, an object, another class and an import, whose own lines use no class. */
const GIVEN = [
  "import { x } from './x.js';",
  'class C { constructor(a, b) {} }',
  'class X {}',
  'function f() {}',
  'const o = { m() {} };',
];
type Row = readonly [what: string, code: string, want: readonly string[]];

describe('CONSTRUCTOR USES: what a `new` gives (530b)', () => {
  it.each<Row>([
    ['an object and a function', 'new C(o, f);', ['C#new (0) o.', 'C#new (1) f().']],
    // x may be a class too, and C's constructor gets it.
    ['an import', 'new C(x);', ['*new/x x by x', 'C#new (0) &x']],
    ['a property of an import', 'new C(x.a);', ['C#new (0) &x.a']],
    ['an object of a class', 'new C(new X());', ['C#new (0) X']],
    ['what the file does not tell', 'new C(q(), 1);', ['C#new (0) ?', 'C#new (1) ?']],
    [
      'a variable of either class',
      'let v = new X(); if (q) v = new C(); new C(v);',
      ['C#new (0) C', 'C#new (0) X'],
    ],
    ['null and undefined give nothing', 'new C(null, undefined); new C(); new C;', []],
    ['one after null', 'new C(null, o);', ['C#new (1) o.']],
    ['a spread, and nothing after it', 'new C(o, ...q, f);', ['C#new (+) 1', 'C#new (0) o.']],
    ['a spread at once', 'new C(...q);', ['C#new (+) 0']],
    ['each value once', 'new C(o); new C(o); new C(f);', ['C#new (0) f().', 'C#new (0) o.']],
    ['in parentheses', 'new (C)(o);', ['C#new (0) o.']],
    ['beside comments', 'new C(/* a */ o /* b */, f);', ['C#new (0) o.', 'C#new (1) f().']],
    ['one `new` in another', 'new C(new C(o));', ['C#new (0) C', 'C#new (0) o.']],
    ['a class of a function', 'function g() { class D {} new D(o); }', ['g().D#new (0) o.']],
    ['a parameter hides the class', 'function g(C) { new C(o); }', []],
    ['an inner class hides it', 'function g() { class C {} new C(f); }', ['g().C#new (0) f().']],
    ['a class expression has no SYMBOL', 'const K = class D { m() { new D(o); } };', []],
    ['a property of the class is no class', 'new C.D(o);', []],
  ])('%s', async (_what, code, want) => {
    expect(await js(...GIVEN, code)).toEqual(want);
  });

  it('reads TypeScript, casts and type arguments too', async () => {
    const lines = ['class C<T> { constructor(a: T) {} }', 'const o = { m() {} };'];
    expect(await ts(...lines, 'new C<{ m(): void }>(o);')).toEqual(['C#new (0) o.']);
    expect(await ts(...lines, 'new (C as any)(o as any);')).toEqual(['C#new (0) o.']);
    // TypeScript 5's parseNewExpression: `C!` is what is constructed, and `(o!)` its arguments.
    expect(await ts(...lines, 'new C!(o!);')).toEqual(['C#new (0) o.']);
  });

  it('a parameter of a constructor is place (i) of its class', async () => {
    const pass = 'class D { constructor(a, b) { new C(b); } }';
    expect(await js(...GIVEN, pass)).toEqual(['C#new (0) D#.(1)']);
    const again = 'class D { constructor(a) { a = q; new C(a); } }';
    expect(await js(...GIVEN, again)).toEqual(['C#new (0) ?']);
    const other = 'class D { m(a) { new C(a); } }';
    expect(await js(...GIVEN, other)).toEqual(['C#new (0) ?']);
    const closure = 'class D { constructor(a) { this.make = () => new C(a); } }';
    expect(await js(...GIVEN, closure)).toEqual(['C#new (0) D#.(0)']);
    const hidden = 'class D { constructor(a) { this.make = (a) => new C(a); } }';
    expect(await js(...GIVEN, hidden)).toEqual(['C#new (0) ?']);
  });
});

describe('CONSTRUCTOR USES: `this` as a class (530b)', () => {
  it.each<Row>([
    ['new this in a static method', 'static s() { new this(o); }', ['K#new this(0) o.']],
    ['in a static field', 'static s = new this(o);', ['K#new this(0) o.']],
    ['in a static block', 'static { new this(o); }', ['K#new this(0) o.']],
    ['in an arrow there', 'static s() { () => new this(o); }', ['K#new this(0) o.']],
    ['not in a function there', 'static s() { (function () { new this(o); })(); }', []],
    ['this.constructor in a method', 'm() { new this.constructor(o); }', ['K#new this(0) o.']],
    ['in a field', 'a = () => new this.constructor(o);', ['K#new this(0) o.']],
    ['new.target in the constructor', 'constructor() { new new.target(o); }', ['K#new this(0) o.']],
    ['this given away in a static', 'static s() { q(this); }', ['K#new this']],
    ['this.constructor given away', 'm() { q(this.constructor); }', ['K#new this']],
    ['new.target given away', 'constructor() { const T = new.target; }', ['K#new this']],
    ['an object given away is no class', 'm() { q(this); }', []],
    ['a static read', 'static s() { this.n; this.s(); if (this === q) return; }', []],
    ['a read of new.target', 'constructor() { if (new.target === K) q(); }', []],
  ])('%s', async (_what, member, want) => {
    expect(await js('const o = { m() {} };', `class K { ${member} }`)).toEqual(want);
  });
});

describe('CONSTRUCTOR USES: subclasses (530b)', () => {
  it.each<Row>([
    [
      'a constructor passes its own values on',
      'class S extends C { constructor(a) { super(o, a); } }',
      ['C#new () S#', 'S#super (0) o.', 'S#super (1) S#.(0)', 'S#super super'],
    ],
    ['no constructor', 'class S extends C {}', ['C#new () S#']],
    [
      'a spread, and each super()',
      'class S extends C { constructor() { if (q) super(o); else super(...q); } }',
      ['C#new () S#', 'S#super (+) 0', 'S#super (0) o.', 'S#super super'],
    ],
    [
      'a constructor that calls no super()',
      'class S extends C { constructor() { return o; } }',
      ['C#new () S#', 'S#super super'],
    ],
    [
      'a static member named constructor is none',
      'class S extends C { static constructor() {} }',
      ['C#new () S#'],
    ],
    [
      'a class expression gives as a `new` does',
      'const S = class extends C { constructor() { super(o); } };',
      ['C#new (0) o.'],
    ],
    ['one with no constructor', 'const S = class extends C {};', ['C#new -']],
    ['a class that extends a call of it', 'class S extends q(C) {}', ['C#new -']],
    ['super.m() gives nothing', 'class S extends X { m() { super.m(o); } }', ['X#new () S#']],
  ])('%s', async (_what, code, want) => {
    expect(await js(...GIVEN, code)).toEqual(want);
  });

  it('a TypeScript parameter property is a parameter', async () => {
    const lines = ['class B { constructor(a: any) {} }'];
    const sub = 'class S extends B { constructor(private readonly p: any) { super(p); } }';
    const uses = await ts(...lines, sub);
    expect(uses).toContain('B#new () S#');
    expect(uses).toContain('S#super super');
    expect(uses.filter((use) => use.includes('('))).toHaveLength(2);
  });
});

describe('CONSTRUCTOR USES: a READ and an ESCAPE (530b)', () => {
  it.each<readonly [string]>([
    ['C.n; C.s(); C["n"]; C.n = 1;'],
    ['C();'],
    ['q instanceof C; q === C; C !== q; q == C; C != q; q in C;'],
    ['typeof C; !C; void C;'],
    ['export { C };'],
    ['export { C as D };'],
    ['export default C;'],
    ['q.C; ({ C: 1 }); q["C"];'],
    ['(C).n; typeof (C);'],
    ['C; (C);'],
  ])('a READ: %s', async (code) => {
    expect(await js(...GIVEN, code)).toEqual([]);
  });

  it.each<readonly [string]>([
    ['q(C);'],
    ['new X(C);'],
    ['const D = C;'],
    ['let D; D = C;'],
    ['q.C = C;'],
    ['({ C });'],
    ['({ D: C });'],
    ['[C];'],
    ['q ? C : q;'],
    ['if (q || C) q();'],
    ['let D; if (D = C) q();'],
    ['let D; typeof (D = C);'],
    ['q ?? C; q && C;'],
    ['(q, C);'],
    ['() => C;'],
    ['function g() { return C; }'],
    ['function* g() { yield C; }'],
    ['async () => { await C; };'],
    ['throw C;'],
    ['C.bind(null, o);'],
    ['Reflect.construct(C, [o]);'],
    ['q`${C}`;'],
    ['const { prototype } = C;'],
    ['for (const k in C) q();'],
    ['q[C];'],
    ['C[q];'],
    ['export const D = C;'],
    ['class Y { static D = C; }'],
    ['C = q;'],
    ['export default q(C);'],
  ])('an ESCAPE: %s', async (code) => {
    // The argument of `new X(C)` is X's, and says nothing the file tells.
    const uses = await js(...GIVEN, code);
    expect(uses.filter((use) => use.startsWith('C#new'))).toEqual(['C#new -']);
  });

  it('nothing else the file does with a class counts after an ESCAPE; another class keeps its uses', async () => {
    expect(await js(...GIVEN, 'new C(o); class S extends C {} new X(o); q(C);')).toEqual([
      'C#new -',
      'X#new (0) o.',
    ]);
  });

  it('an element of JSX and a decorated class ESCAPE', async () => {
    const jsx = usesOf(await extract('src/a.jsx', 'class C {}', 'const e = <C r={1} />;'));
    expect(jsx).toEqual(['C#new -']);
    expect(await ts('@dec class C {}', 'class D {}')).toEqual(['C#new -']);
    expect(await ts('@dec', 'export class C {}')).toEqual(['C#new -']);
    expect(await ts('class C { @dec m() {} }')).toEqual([]);
  });

  it('a type is no use', async () => {
    const lines = [
      'class C { constructor(a: any) {} }',
      'const a: C | typeof C = q as C;',
      'type T = C; interface I extends C { c: C }',
      'class D implements C {}',
      'function f<T extends C>(c: C): C { return g<C>(c); }',
      'declare const d: C;',
    ];
    expect(await ts(...lines)).toEqual([]);
  });

  it('eval ESCAPES every class and import; a `with` and a namespace each name they spell', async () => {
    const all = ['*new/x x by x', 'C#new -', 'X#new -'];
    expect(await js(...GIVEN, 'eval(q);')).toEqual(all);
    expect(await js(...GIVEN, 'function g(eval) { eval(q); }')).toEqual([]);
    expect(await js('class C {}', 'class X {}', 'with (q) { new C(1); }')).toEqual(['C#new -']);
    const lines = ['class C {}', 'class X {}', 'namespace N { export const k = new C(); }'];
    expect(await ts(...lines)).toEqual(['C#new -']);
  });

  it('every name a damaged part of the file spells ESCAPES', async () => {
    const lines = ['class C {}', 'class X {}', 'function g() { const a = ; } } new C('];
    const uses = await js(...lines);
    expect(uses).toContain('C#new -');
    expect(uses).not.toContain('X#new -');
  });
});

describe('CONSTRUCTOR USES: the `constructor` of some object (530b)', () => {
  it.each<Row>([
    ['constructed', 'new q.constructor(o);', ['*new -']],
    ['given away', 'q(p.constructor);', ['*new -']],
    ['by its string', 'q(p["constructor"]);', ['*new -']],
    ['a READ', 'q.constructor.name; q.constructor === X; typeof q.constructor;', []],
    ['of a function', 'const F = (function () {}).constructor; new F();', []],
    ['a variable constructed', 'const { constructor: K } = p; new K(o);', ['*new -']],
    ['its shorthand', 'function g({ constructor }) { new constructor(o); }', ['*new -']],
    [
      'a local variable given away',
      'const g = () => { const K = p.constructor; q(K); };',
      ['*new -'],
    ],
    [
      'assigned later, used above',
      'const g = () => { let K; () => new K(o); K = p.constructor; };',
      ['*new -'],
    ],
    [
      'a local variable that is only READ',
      'const g = () => { const K = p.constructor; return K === X && !K.name; };',
      [],
    ],
    [
      'another variable used',
      'const g = () => { const K = p.constructor; const L = q; return L; };',
      [],
    ],
  ])('%s', async (_what, code, want) => {
    expect(await js('class X {}', 'const o = {};', code)).toEqual(want);
  });
});

describe('CONSTRUCTOR USES: the classes of another file (530b)', () => {
  it.each<Row>([
    ['a name', "import { C } from './c.js'; new C(o);", ['*new/c C(0) o. by C']],
    ['a renamed one', "import { C as D } from './c.js'; new D(o);", ['*new/c C(0) o. by D']],
    ['a default', "import D from './c.js'; new D(o);", ['*new/c default(0) o. by D']],
    ['a namespace', "import * as N from './c.js'; new N.C(o);", ['*new/c C(0) o. by N.C']],
    ['a subclass', "import { C } from './c.js'; class S extends C {}", ['*new/c C() S# by C']],
    ['an ESCAPE', "import { C } from './c.js'; q(C);", ['*new/c C by C']],
    ['a READ', "import { C } from './c.js'; q instanceof C; C.n;", []],
    ['a statement of its own', "import * as N from './c.js'; N.C;", []],
    ['a require', "const C = require('./c'); new C(o);", ['*new/c default(0) o. by C']],
    ['a name of one', "const { C } = require('./c'); new C(o);", ['*new/c C(0) o. by C']],
    ['a property of one', "const c = require('./c'); new c.C(o);", ['*new/c C(0) o. by c.C']],
    ['a package', "import { C } from 'p'; new C(o);", ['*new C(0) o. by C']],
    ['a parameter hides it', "import { C } from './c.js'; function g(C) { new C(o); }", []],
  ])('%s', async (_what, code, want) => {
    expect(await js('const o = {};', code)).toEqual(want);
  });

  it('the owner is the last part of a relative specifier, less an extension', async () => {
    const owners = [
      ['./c', '*new/c'],
      ['../lib/c.js', '*new/c'],
      ['./c.mjs', '*new/c'],
      ['./c.jsx', '*new/c'],
      ['./c.d.ts', '*new/c'],
      ['./c.test.js', '*new/c.test'],
      ['./chart.js/index.js', '*new/index'],
      ['./lib/', '*new/'],
      ['.', '*new/'],
      ['..', '*new/'],
      ['../..', '*new/'],
      ['@/c.js', '*new'],
      ['#c', '*new'],
      ['p/c.js', '*new'],
    ] as const;
    const got = await Promise.all(
      owners.map(async ([from]) => [from, (await js(`import { C } from '${from}'; q(C);`))[0]]),
    );
    expect(got).toEqual(owners.map(([from, owner]) => [from, `${owner} C by C`]));
  });

  it.each<Row>([
    ['a namespace given away', "import * as N from './c.js'; q(N);", ['*new/c * by ./c.js']],
    ['a computed name of one', "import * as N from './c.js'; new N[k]();", ['*new/c * by ./c.js']],
    ['a READ of one', "import * as N from './c.js'; N.x.y; N.f(); typeof N.x;", []],
    ['import()', "import('./c.js').then(q);", ['*new/c * by ./c.js']],
    ['a require given away', "q(require('./c'));", ['*new/c * by ./c']],
    ['a required module given away', "const c = require('./c'); q(c);", ['*new/c * by ./c']],
    ['a require that a parameter hides', "function g(require) { q(require('./c')); }", []],
    ['a require of no known module', 'q(require(k));', []],
    ['an import for its effects', "import './c.js'; require('./d');", []],
  ])('a whole module: %s', async (_what, code, want) => {
    expect(await js(code)).toEqual(want);
  });
});

describe('RE-EXPORTS (530b)', () => {
  it.each<Row>([
    ['a name', "export { C } from './c.js';", ['*new/c C= C by ./c.js']],
    ['under another', "export { C as D } from './c.js';", ['*new/c C= D by ./c.js']],
    ['the default', "export { default as D } from './c.js';", ['*new/c default= D by ./c.js']],
    ['all', "export * from './c.js';", ['*new/c *= by ./c.js']],
    ['the module under a name', "export * as ns from './c.js';", ['*new/c * ns by ./c.js']],
    ['an import', "import { C } from './c.js'; export { C as D };", ['*new/c C= D by ./c.js']],
    [
      'an import as default',
      "import D from './c.js'; export default D;",
      ['*new/c default= default by ./c.js'],
    ],
    ['an export of its own', 'class C {} export { C };', []],
  ])('%s', async (_what, code, want) => {
    const uses = await js(code);
    expect(uses.filter((use) => !use.startsWith('*new/c default= ns'))).toEqual(want);
  });

  it.each<Row>([
    [
      'the whole module',
      "module.exports = require('./c');",
      ['*new/c *= by ./c', '*new/c default= export= by ./c'],
    ],
    [
      'a module under a name',
      "exports.D = require('./c');",
      ['*new/c * D by ./c', '*new/c default= D by ./c'],
    ],
    ['a name of one', "exports.D = require('./c').C;", ['*new/c C= D by ./c']],
    ['its own class', 'class C {} module.exports = { C }; exports.D = C;', []],
    ['its own class as the module', 'class C {} module.exports = exports.C = C;', []],
    ['another object is an ESCAPE', 'class C {} q.exports.C = C;', ['C#new -']],
    ['exports as a parameter', 'class C {} function g(exports) { exports.C = C; }', ['C#new -']],
    ['an ES module has no exports', 'class C {} exports.C = C; export {};', ['C#new -']],
    ['a class of a function', 'function g() { class C {} exports.C = C; }', ['g().C#new -']],
  ])('CommonJS: %s', async (_what, code, want) => {
    expect(await js(code)).toEqual(want);
  });
});
