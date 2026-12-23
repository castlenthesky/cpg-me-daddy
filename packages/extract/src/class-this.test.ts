// BMO-174 (controller decisions 496 to 503, amending 334, 419 and 420): what a class's own code
// says about the members its `this` and `super` reach, through createExtractor on real trees, in
// TypeScript and JavaScript: RefSite.thisMethod in every this region, the writes that hide a method,
// the inherited `this.N()` and the `super.N()` receiverType with receiverStatic, and the JavaScript
// typeMembers and typeBases. Every expected value is worked out by hand from C-EXTRACT's docs
// (contract.ts: RefSite.thisMethod's THIS REGION and OVERWRITES definitions, receiverType's inherited
// `this` and `super` forms, receiverStatic, typeMembers' overwritten names) and from ECMA-262, never
// from running code:
// - 15.7.14: a class field's initializer runs as a method whose `this` is the instance (the class for
//   a static field); a static block's `this` is the class; a computed key is evaluated with the `this`
//   around the class. 10.2.1.1: an arrow function has no `this` of its own; every other function, an
//   object literal's method and a nested class's code have one, and 10.2.11 evaluates a function's
//   parameter defaults with that function's `this`.
// - 15.7.14, 10.2.2: an instance's fields are initialized before its constructor's own code runs, and a
//   class's static fields and blocks run in source order.
// - 13.3.7.3: `super.N` looks N up on the prototype of the method's home object.
// - 10.1.9.2: `this.N = v` makes an own property of the object, which every later `this.N` reads before
//   the class's prototype; code that runs before the write still reads the prototype's method.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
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

async function extract(source: string, path: string): Promise<ExtractedFile> {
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
    if (out.file.syntaxError !== undefined) throw new Error(`${path}: ${out.file.syntaxError}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

/**
 * `<row> <name parts> <thisMethod less the file, or ->[ open] <receiverType or ->[ static]`, with
 * the receiver keys no `this` or `super` form of this unit may set appended when one is there.
 */
const describeSite = (file: ExtractedFile, s: RefSite): string =>
  [
    String(s.position.row),
    s.nameParts.join('.'),
    s.thisMethod?.replace(`\`${file.path}\`/`, '') ?? '-',
    ...(s.thisMethodOpen === true ? ['open'] : []),
    s.receiverType ?? '-',
    ...(s.receiverStatic === true ? ['static'] : []),
    ...(s.receiverPath !== undefined ? [`path=${s.receiverPath.join(',')}`] : []),
    ...(s.computedReceiver === true ? ['computed'] : []),
  ].join(' ');

/** Every `this.N()` and `super.N()` call site, in source order. */
const sites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter(
      (s) =>
        s.kind === 'call' &&
        s.nameParts.length === 2 &&
        (s.nameParts[0] === 'this' || s.nameParts[0] === 'super'),
    )
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) => describeSite(file, s));

const PATHS = ['src/k.ts', 'src/k.js'] as const;
const src = (...lines: readonly string[]): string => [...lines, ''].join('\n');

/** What five calls on row `n` answer: a # method, a field, an accessor, a field over a method, none. */
const fiveOn = (n: number): string[] => [
  `${String(n)} this.#p K#\`#p\`(). -`,
  `${String(n)} this.h K#h. open -`,
  `${String(n)} this.g - -`,
  `${String(n)} this.two K#two. open -`,
  `${String(n)} this.none - -`,
];

describe('RefSite.thisMethod in every this region, TypeScript and JavaScript (496a to c)', () => {
  it.each(PATHS)(
    'a method, accessor, constructor, field and static block, through arrows; a name of the other placement: none (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  m() {}',
          '  static s() {}',
          '  constructor() { this.m(); this.s(); }', // 3
          '  a() { this.m(); this.s(); }',
          '  get b() { return this.m(); }', // 5
          '  set b(v) { this.m(); }',
          '  static c() { this.s(); this.m(); }', // 7
          '  static { this.s(); this.m(); }',
          '  f = this.m();', // 9
          '  g = () => { this.m(); this.s(); };',
          '  h = [1].map(() => () => this.m());', // 11
          '  static i = this.s();',
          '  static j = () => { this.s(); this.m(); };', // 13
          '  static { [1].forEach(() => this.s()); }',
          '  d() { return () => [1].map(() => this.m()); }', // 15
          '  async e() { await this.m(); }',
          '  *o() { yield this.m(); }', // 17
          '}',
        ),
        path,
      );
      const M = 'K#m(). open -';
      const S = 'K#s(). open -';
      expect(sites(file)).toEqual([
        `3 this.m ${M}`,
        '3 this.s - -',
        `4 this.m ${M}`,
        '4 this.s - -',
        `5 this.m ${M}`,
        `6 this.m ${M}`,
        `7 this.s ${S}`,
        '7 this.m - -',
        `8 this.s ${S}`,
        '8 this.m - -',
        `9 this.m ${M}`,
        `10 this.m ${M}`,
        '10 this.s - -',
        `11 this.m ${M}`,
        `12 this.s ${S}`,
        `13 this.s ${S}`,
        '13 this.m - -',
        `14 this.s ${S}`,
        `15 this.m ${M}`,
        `16 this.m ${M}`,
        `17 this.m ${M}`,
      ]);
    },
  );

  it.each(PATHS)(
    'a function and an object-literal method or accessor have a `this` of their own: none; an arrow there keeps it (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  m() {}',
          '  static s() {}',
          '  a() { return function () { this.m(); }; }', // 3
          '  b() { function g() { this.m(); } return g; }',
          '  c() { return { n() { this.m(); }, get p() { return this.m(); }, q: function () { this.m(); } }; }', // 5
          '  d() { return function* () { yield this.m(); }; }',
          '  f = function () { this.m(); };', // 7
          '  g = { n() { this.m(); }, h: () => this.m() };',
          '  j() { return { n: () => this.m() }; }', // 9
          '  static k = [function () { this.s(); }];',
          '}',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        '3 this.m - -',
        '4 this.m - -',
        '5 this.m - -',
        '5 this.m - -',
        '5 this.m - -',
        '6 this.m - -',
        '7 this.m - -',
        '8 this.m - -',
        '8 this.m K#m(). open -',
        '9 this.m K#m(). open -',
        '10 this.s - -',
      ]);
    },
  );

  // Whether Pass B reads a call there at all is not this unit's: none it reads may name K.
  it.each(PATHS)(
    'nothing in a nested class or in a function of a static block names the class around it (%s)',
    async (path) => {
      const inner =
        '{ x = this.m(); w = () => this.m(); static y = this.s(); static { this.s(); } z() { this.m(); super.m(); } }';
      const file = await extract(
        src(
          "import { B } from './b';",
          'export class K extends B {',
          '  m() {}',
          '  static s() {}',
          `  a() { return class ${inner}; }`,
          `  b() { class In ${inner} return In; }`,
          `  c() { return () => { class In extends B ${inner} return In; }; }`,
          `  f = class ${inner};`,
          `  static g = class extends B ${inner};`,
          `  static { class In ${inner} this.In = In; }`,
          '  static { function h() { this.s(); } h(); }',
          '  ok() { this.m(); }', // 11
          '}',
        ),
        path,
      );
      expect(sites(file).filter((s) => !s.endsWith(' - -'))).toEqual([
        // g's class extends B, so it may inherit each: it names itself, `class.g#`, by the name no code can
        // spell (loop 13 decision 617).
        '8 this.m - class/g',
        '8 this.m - class/g',
        '8 this.s - class/g static',
        '8 this.s - class/g static',
        '8 this.m - class/g',
        '8 super.m - class/g',
        '11 this.m K#m(). open K',
      ]);
    },
  );

  it.each(PATHS)(
    'a # method is final, a field is its own MEMBER, over a method of its name too; an accessor: none (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  #p() {}',
          '  h = () => 1;',
          '  static t = () => 2;',
          '  get g() { return () => 1; }',
          '  two() {}', // 5
          '  two = () => 2;',
          '  run = () => { this.#p(); this.h(); this.g(); this.two(); this.none(); };', // 7
          '  static { this.t(); this.h(); }',
          '  go() { this.#p(); this.h(); this.g(); this.two(); this.none(); }', // 9
          '}',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        ...fiveOn(7),
        '8 this.t K#t. open -',
        '8 this.h - -',
        ...fiveOn(9),
      ]);
    },
  );

  // `this.s` and `this.m` in the instance and the static member of one class: each reads its own
  // placement. Two members of one kind share a SYMBOL, which would name both.
  it.each(PATHS)(
    'a name of both placements: each region reads its own, unless both share one SYMBOL (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  h = () => 1;',
          '  static h() {}',
          '  static g = () => 1;',
          '  g() {}',
          '  x = () => 1;', // 5
          '  static x = () => 2;',
          '  m() {}',
          '  static m() {}',
          '  a() { this.h(); this.g(); this.x(); this.m(); }', // 9
          '  static b() { this.h(); this.g(); this.x(); this.m(); }',
          '}',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        '9 this.h K#h. open -',
        '9 this.g K#g(). open -',
        '9 this.x - -',
        '9 this.m - -',
        '10 this.h K#h(). open -',
        '10 this.g K#g. open -',
        '10 this.x - -',
        '10 this.m - -',
      ]);
    },
  );

  it.each(PATHS)(
    "a member with a computed or string name runs with the class's `this`; its key and a decorator do not (%s)",
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  m() {}',
          '  static s() {}',
          '  *[Symbol.iterator]() { yield this.m(); }', // 3
          '  async [Symbol.asyncDispose]() { [1].forEach(() => this.m()); }',
          "  'x-y'() { this.m(); }", // 5
          '  static [Symbol.hasInstance]() { return this.s(); }',
          '  [key] = this.m();', // 7
          '  [other] = () => this.m();',
          '  static [third] = this.s();', // 9
          '  get [Symbol.toStringTag]() { return this.m(); }',
          '  [Symbol.for("f")]() { return function () { this.m(); }; }', // 11
          '  static [this.s()] = 1;',
          '  [this.m()]() {}', // 13
          '  @dec(() => this.m()) f = 1;',
          '}',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        '3 this.m K#m(). open -',
        '4 this.m K#m(). open -',
        '5 this.m K#m(). open -',
        '6 this.s K#s(). open -',
        '7 this.m K#m(). open -',
        '8 this.m K#m(). open -',
        '9 this.s K#s(). open -',
        '10 this.m K#m(). open -',
        '11 this.m - -',
        '12 this.s - -',
        '13 this.m - -',
        '14 this.m - -',
      ]);
    },
  );

  it.each(PATHS)(
    "a parameter default of a function or an object-literal method has its `this`; an arrow's keeps the class's (%s)",
    async (path) => {
      const file = await extract(
        src(
          "import { B } from './b';", // 0
          'export class K extends B {',
          '  m() {}',
          '  a() { return { n(x = this.m()) {} }; }', // 3
          '  b() { return function (x = this.m()) {}; }',
          '  c() { function g(x = this.m()) {} return g; }', // 5
          '  q = function (x = this.m()) {};',
          '  r() { return { n(x = super.m()) {} }; }', // 7
          '  t() { return (x = this.m()) => x; }',
          '  u = (x = this.m()) => x;', // 9
          '}',
        ),
        path,
      );
      // Whether Pass B reads a default there at all is not this unit's: what it reads names no K.
      expect(sites(file).filter((site) => !site.endsWith(' - -'))).toEqual([
        '8 this.m K#m(). open K',
        '9 this.m K#m(). open K',
      ]);
    },
  );

  // Sabotage gaps: a `this: T` parameter under a computed name, and a parameter's decorator, which runs
  // with the `this` outside the class.
  it('TypeScript: a this parameter of a member with a computed name; a parameter decorator', async () => {
    const file = await extract(
      src(
        'export class K {', // 0
        '  m(): void {}',
        '  [Symbol.iterator](this: Other) { this.m(); }', // 2
        '  a(@dec(() => { this.m = 1; }) x: string) {}',
        '  b() { this.m(); }', // 4
        '}',
      ),
      'src/k.ts',
    );
    expect(sites(file)).toEqual(['2 this.m - -', '4 this.m K#m(). open -']);
  });

  // The object o is the second call's `this` (528b): receiverObject, not thisMethod, carries it.
  it('a module function, an object literal at the top level and a class declared in a function: none', async () => {
    const file = await extract(
      src(
        'function free() { this.m(); }', // 0
        'const o = { m() {}, n() { this.m(); } };',
        'export function f() { class L { m() {} a() { this.m(); } } return L; }', // 2
      ),
      'src/k.js',
    );
    expect(sites(file)).toEqual(['0 this.m - -', '1 this.m - - static', '2 this.m - -']);
  });

  it('JSX and TSX alike: an attribute arrow keeps the `this` of the method around it', async () => {
    const code = src(
      'export class V {',
      '  #go() {}',
      '  render() { return <div onClick={() => this.#go()}>{this.name()}</div>; }',
      '  name() {}',
      '}',
    );
    const want = ['2 this.#go V#`#go`(). -', '2 this.name V#name(). open -'];
    expect(sites(await extract(code, 'src/v.jsx'))).toEqual(want);
    expect(sites(await extract(code, 'src/v.tsx'))).toEqual(want);
  });
});

// Each row is the code of class K beside its methods `m`, `static s`, and `run() { this.m(); }`;
// `kept` when no write of it OVERWRITES the instance method m.
const WRITES: readonly (readonly [string, string, 'kept' | 'hidden'])[] = [
  ['no write', '', 'kept'],
  // The bind form, anywhere (498, Q5).
  ['bind in the constructor', 'constructor() { this.m = this.m.bind(this); }', 'kept'],
  ['bind with arguments', 'constructor() { this.m = this.m.bind(this, 1, 2); }', 'kept'],
  ['bind in another method', 'init() { this.m = this.m.bind(this); }', 'kept'],
  ['bind in an arrow of a field', 'w = () => { this.m = this.m.bind(this); };', 'kept'],
  ["bind spelled this['m']", "constructor() { this['m'] = this['m'].bind(this); }", 'kept'],
  ['bind in parentheses', 'constructor() { this.m = (this.m.bind(this)); }', 'kept'],
  // Every other value hides it.
  ['an arrow in the constructor', 'constructor() { this.m = () => 1; }', 'hidden'],
  ['another method', 'constructor() { this.m = this.run; }', 'hidden'],
  ['bind to another object', 'constructor(o) { this.m = this.m.bind(o); }', 'hidden'],
  ['bind to nothing', 'constructor() { this.m = this.m.bind(); }', 'hidden'],
  ['bind with this second', 'constructor(o) { this.m = this.m.bind(o, this); }', 'hidden'],
  ['bind of another method', 'constructor() { this.m = this.run.bind(this); }', 'hidden'],
  ["bind of another object's m", 'constructor(o) { this.m = o.m.bind(this); }', 'hidden'],
  ["bind of the base's m", 'constructor() { this.m = super.m.bind(this); }', 'hidden'],
  ['a call, not a bind', 'constructor() { this.m = this.m.call(this); }', 'hidden'],
  ['a wrapper around the bind', 'constructor(w) { this.m = w(this.m.bind(this)); }', 'hidden'],
  [
    'a bind and a wrapper',
    'constructor(f) { this.m = this.m.bind(this); if (f) this.m = f; }',
    'hidden',
  ],
  // Anywhere in the class's own `this`.
  ['in another method', 'init(f) { this.m = f; }', 'hidden'],
  ['in an accessor', 'set v(f) { this.m = f; }', 'hidden'],
  ['in an arrow', 'init(f) { [1].forEach(() => { this.m = f; }); }', 'hidden'],
  ['in a field initializer', 'w = (this.m = null);', 'hidden'],
  ['in a field arrow', 'w = (f) => { this.m = f; };', 'hidden'],
  ['in the method itself', 'lazy(f) { return (this.m = f); }', 'hidden'],
  ['in a parameter default', 'init(f, g = (this.m = f)) {}', 'hidden'],
  ['in a method with a computed name', '[Symbol.dispose](f) { this.m = f; }', 'hidden'],
  ['in a method with a string name', "'x-y'(f) { this.m = f; }", 'hidden'],
  ['in a field with a computed name', '[k] = (this.m = null);', 'hidden'],
  // Every form that writes.
  ["this['m'] =", "init(f) { this['m'] = f; }", 'hidden'],
  ['(this.m) =', 'init(f) { (this.m) = f; }', 'hidden'],
  ['a logical assignment', 'init(f) { this.m ??= f; }', 'hidden'],
  ['a compound assignment', 'init(f) { this.m += f; }', 'hidden'],
  ['an update', 'init() { this.m++; }', 'hidden'],
  ['a chained assignment', 'init(f) { this.x = this.m = f; }', 'hidden'],
  ['an array pattern', 'init(f) { [this.m] = f; }', 'hidden'],
  ['an array pattern rest', 'init(f) { [, ...this.m] = f; }', 'hidden'],
  ['an array pattern default', 'init(f) { [this.m = 1] = f; }', 'hidden'],
  ['an object pattern', 'init(f) { ({ a: this.m } = f); }', 'hidden'],
  ['an object pattern default', 'init(f) { ({ a: this.m = 1 } = f); }', 'hidden'],
  ['a nested pattern', 'init(f) { ({ a: [{ b: this.m }] } = f); }', 'hidden'],
  ['an object pattern rest', 'init(f) { ({ ...this.m } = f); }', 'hidden'],
  ['a for-of head', 'init(f) { for (this.m of f) ; }', 'hidden'],
  ['a for-in head', 'init(f) { for (this.m in f) ; }', 'hidden'],
  // A value no call can run, in code that may never run: the method is the one function that a call can
  // run (decision 502).
  ['null in another method', 'stop() { this.m = null; }', 'kept'],
  ['in two methods', 'a() { this.m = undefined; } b() { this.m = {}; }', 'kept'],
  ['null in a field arrow', 'w = () => { this.m = null; };', 'kept'],
  ['null in a method, beside an unknown value', 'stop(f) { this.m = null; this.m = f; }', 'hidden'],
  ['null as a pattern default', 'stop(f) { [this.m = null] = f; }', 'hidden'],
  // Code that runs while the object is made may leave every call nothing to run.
  ['null by the constructor', 'constructor() { this.m = null; }', 'hidden'],
  [
    'null by the constructor and a method',
    'constructor() { this.m = null; } a() { this.m = null; }',
    'hidden',
  ],
  // What is no write of the instance's m.
  ['a read', 'init(f) { return this.m === f; }', 'kept'],
  ['a property of m', 'init(f) { this.m.x = f; }', 'kept'],
  ["another object's m", 'init(o, f) { o.m = f; }', 'kept'],
  ["another object's m through this", 'init(f) { this.o.m = f; }', 'kept'],
  ['a pattern key', 'init(f) { let a; ({ m: a } = f); return a; }', 'kept'],
  ['a pattern value read', 'init(f) { let a; [a = this.m] = f; return a; }', 'kept'],
  ['another name', 'init(f) { this.n = f; this.mm = f; }', 'kept'],
  ['in a function body', 'init(f) { return function () { this.m = f; }; }', 'kept'],
  ['in an object-literal method', 'init(f) { return { n() { this.m = f; } }; }', 'kept'],
  ['in a nested class', 'init(f) { return class { constructor() { this.m = f; } }; }', 'kept'],
  ['in a static method (the class)', 'static init(f) { this.m = f; }', 'kept'],
  ['in a static block (the class)', 'static { this.m = 1; }', 'kept'],
  ['in a static field (the class)', 'static w = (this.m = 1);', 'kept'],
  ['in a static method with a computed name', 'static [k](f) { this.m = f; }', 'kept'],
];

// Class K's method `m` and the code of each row: what each `this.m()` of it answers, in source order.
// `kept`: every write of the name runs after the call, so it reads the prototype's method.
const ORDER: readonly (readonly [string, string, readonly ('kept' | 'none')[]])[] = [
  [
    'a constructor, before and after the write',
    'constructor(f) { this.m(); this.m = f; this.m(); }',
    ['kept', 'none'],
  ],
  ['the value of the write', 'constructor(f) { this.m = f ?? this.m(); }', ['kept']],
  [
    'after a write under a condition',
    'constructor(f) { if (f) { this.m = f; } this.m(); }',
    ['none'],
  ],
  ['before a write under a condition', 'constructor(f) { this.m(); if (f) this.m = f; }', ['kept']],
  [
    'a field initializer, before the constructor',
    'r = this.m(); constructor(f) { this.m = f; }',
    ['kept'],
  ],
  [
    'a field written below the constructor',
    'constructor(f) { this.m = f; } r = this.m();',
    ['kept'],
  ],
  [
    'two field initializers, in order',
    'q = this.m(); r = (this.m = null); t = this.m();',
    ['kept', 'none'],
  ],
  [
    'a constructor after a field that writes',
    'constructor() { this.m(); } r = (this.m = null);',
    ['none'],
  ],
  // An arrow, a method and a loop's next turn may run after the write.
  ['an arrow before the write', 'constructor(f) { f(() => this.m()); this.m = f; }', ['none']],
  ['a field arrow', 'r = () => this.m(); constructor(f) { this.m = f; }', ['none']],
  ['another method', 'a() { this.m(); } constructor(f) { this.m = f; }', ['none']],
  [
    'a loop that also writes',
    'constructor(f) { for (const x of f) { this.m(); this.m = x; } }',
    ['none'],
  ],
  [
    'a loop around a loop',
    'constructor(f) { while (f()) { this.m(); for (;;) { this.m = f; } } }',
    ['none'],
  ],
  ['before a loop that writes', 'constructor(f) { this.m(); for (this.m of f) ; }', ['kept']],
  ['the list of a for head that writes', 'constructor() { for (this.m of this.m()) ; }', ['none']],
  // A write whose time no source settles.
  ['a write in a method', 'constructor(f) { this.m(); } init(f) { this.m = f; }', ['none']],
  ['a write in an arrow', 'constructor(f) { this.m(); f(() => { this.m = f; }); }', ['none']],
  [
    'a write in the constructor and one in a method',
    'constructor(f) { this.m(); this.m = f; } init(f) { this.m = f; }',
    ['none'],
  ],
];

describe('a class that overwrites a method: no thisMethod on its name (496f, 497, 498, 502)', () => {
  it.each(ORDER)(
    'a call that runs before every write keeps the method: %s',
    async (_l, code, want) => {
      for (const path of PATHS) {
        // oxlint-disable-next-line no-await-in-loop -- one parse after the other
        const got = sites(await extract(src('export class K {', '  m() {}', code, '}'), path));
        expect([path, got]).toEqual([
          path,
          want.map((w) => `2 this.m ${w === 'kept' ? 'K#m(). open -' : '- -'}`),
        ]);
      }
    },
  );

  it('static fields and blocks run in order, before any static method is called from outside', async () => {
    const rows = [
      ['static { this.s(); this.s = () => 1; this.s(); }', ['kept', 'static']],
      ['static { this.s(); this.s = 1; this.s(); }', ['kept', 'none']],
      ['static a = this.s(); static { this.s = 1; }', ['kept']],
      ['static { this.s = 1; } static a = this.s();', ['none']],
      ['static a() { this.s(); } static { this.s = 1; }', ['none']],
      // BMO-263 (decision 516): a call that reads a written name says whose it is, receiverObject K.
      ['static { this.s(); } static a(f) { this.s = f; }', ['static']],
      ['static { this.s = this.s.bind(this); this.s(); }', ['kept']],
      ['static a() { this.s(); } static { this.s = this.s.bind(this); }', ['kept']],
    ] as const;
    for (const path of PATHS) {
      for (const [code, want] of rows) {
        const source = src('export class K {', '  static s() {}', code, '}');
        // oxlint-disable-next-line no-await-in-loop -- one parse after the other
        expect([path, code, sites(await extract(source, path))]).toEqual([
          path,
          code,
          want.map(
            (w) =>
              `2 this.s ${w === 'kept' ? 'K#s(). open -' : w === 'static' ? '- - static' : '- -'}`,
          ),
        ]);
      }
    }
  });

  it.each(PATHS)(
    'a method K also declares under a string name has no node to name (%s)',
    async (path) => {
      const file = await extract(
        src(
          "import { B } from './b';", // 0
          "export class K { m() {} 'm' = () => 2; a() { this.m(); } }",
          "export class L { m() {} ['m'] = () => 2; a() { this.m(); } }",
          "export class C extends B { 'm'() {} a() { this.m(); super.m(); } }", // 3
        ),
        path,
      );
      expect(sites(file)).toEqual([
        '1 this.m - -',
        '2 this.m - -',
        '3 this.m - -',
        '3 super.m - C',
      ]);
    },
  );

  it.each(WRITES)('%s', async (_label, code, want) => {
    const source = src(
      'export class K {',
      '  m() {}',
      '  static s() {}',
      `  ${code}`,
      '  run() { this.m(); }',
      '  go = () => this.m();',
      '  static { this.s(); }',
      '}',
    );
    const own = want === 'kept' ? 'K#m(). open -' : '- -';
    for (const path of PATHS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      const got = sites(await extract(source, path)).filter((s) => /^[456] /.test(s));
      expect([path, got]).toEqual([
        path,
        [`4 this.m ${own}`, `5 this.m ${own}`, '6 this.s K#s(). open -'],
      ]);
    }
  });

  it.each(PATHS)(
    'a static write hides the static method only; a private method is hidden too; a field is not (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class K {', // 0
          '  s() {}',
          '  static s() {}',
          '  n() {}',
          '  static n() {}',
          '  h = () => 1;', // 5
          '  static { this.n = 1; this.h = 1; }',
          '  constructor(f) { this.h = f; this.s = f; }',
          '  static a() { this.n(); }', // 8
          '  b() { this.h(); }',
          '}',
          'export class L {',
          '  s() {}',
          '  static t() {}',
          '  constructor(f) { this.t = f; }', // 14
          '  b() { this.s(); }',
          '  static a() { this.t(); }',
          '}',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        // n is declared in both placements, so nothing answers it whoever writes it.
        '8 this.n - -',
        '9 this.h K#h. open -',
        '15 this.s L#s(). open -',
        '16 this.t L#t(). open -',
      ]);
    },
  );

  it('a static write in a static block, a static field or a static method hides a static method', async () => {
    const rows = [
      ['static { this.s = 1; }', '- -'],
      ['static w = (this.s = 1);', '- -'],
      // BMO-263 (decision 516): f may be a function, so the call says where the written name is.
      ['static i(f) { this.s = f; }', '- - static'],
    ] as const;
    for (const path of PATHS) {
      for (const [code, want] of rows) {
        const source = src(
          'export class K {',
          '  static s() {}',
          `  ${code}`,
          '  static a() { this.s(); }',
          '}',
        );
        // oxlint-disable-next-line no-await-in-loop -- one parse after the other
        expect([path, code, sites(await extract(source, path))]).toEqual([
          path,
          code,
          [`3 this.s ${want}`],
        ]);
      }
    }
  });

  it("TypeScript: casts of either spelling; a this parameter of the class's own type", async () => {
    const rows = [
      ['init(f: () => void) { (<any>this).m = f; }', 'hidden'],
      ['init(f: () => void) { (this as unknown as { m: unknown }).m = f; }', 'hidden'],
      ['init(f: () => void) { (<any>this.m) = f; }', 'hidden'],
      ['init(this: K, f: () => void) { this.m = f; }', 'hidden'],
      ['init(this: Other, f: () => void) { this.m = f; }', 'kept'],
    ] as const;
    for (const [code, want] of rows) {
      const source = src('export class K {', '  m(): void {}', code, '  a() { this.m(); }', '}');
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      expect([code, sites(await extract(source, 'src/k.ts'))]).toEqual([
        code,
        [`3 this.m ${want === 'kept' ? 'K#m(). open -' : '- -'}`],
      ]);
    }
    const generic = src(
      'export class G<T> { m(): void {} init(this: G<T>, f: () => void) { this.m = f; } a() { this.m(); } }',
    );
    expect(sites(await extract(generic, 'src/g.ts'))).toEqual(['0 this.m - -']);
  });

  it('TypeScript: a private method is hidden too; casts and `!` around the target; a this parameter is no this region', async () => {
    const file = await extract(
      src(
        'export class K {', // 0
        '  private m(): void {}',
        '  private n(): void {}',
        '  p(): void {}',
        '  private q(): void {}',
        '  constructor(f: () => void) { this.m = f; (this as any).n = f; (this.p as any) = f; }', // 5
        '  other(this: { q: unknown }): void { this.q = 1; }',
        '  a(): void { this.m(); this.n(); this.p(); this.q(); }', // 7
        '}',
        'export class B {',
        '  m(): void {}',
        '  n(): void {}',
        '  constructor() { this.m = this.m!.bind(this) as () => void; this.n! = () => undefined; }', // 12
        '  a(): void { this.m(); this.n(); }',
        '}',
      ),
      'src/k.ts',
    );
    expect(sites(file)).toEqual([
      '7 this.m - -',
      '7 this.n - -',
      '7 this.p - -',
      '7 this.q K#q(). -',
      '13 this.m B#m(). open -',
      '13 this.n - -',
    ]);
  });
});

describe('the inherited this.N() and super.N() (496d, 496e, 497)', () => {
  const SOURCE = src(
    "import { B } from './b';", // 0
    'export class C extends B {',
    '  own() {}',
    '  static sown() {}',
    '  #p() {}',
    '  h = () => 1;', // 5
    '  constructor() { super(); super.m(); this.m(); }',
    '  a() { super.own(); this.own(); this.#p(); this.h(); }',
    '  b() { return () => { super.m(); this.m(); }; }', // 8
    '  get g() { return super.m(); }',
    '  f = super.m();', // 10
    '  k = () => { super.m(); this.m(); this.own(); };',
    '  static s() { super.m(); this.m(); this.sown(); }', // 12
    '  static t = () => super.m();',
    '  static { super.m(); this.m(); this.own(); }', // 14
    '}',
  );

  // own: C's own open method, which an instance property of B would hide, so the site names C too.
  it.each(['src/c.ts', 'src/c.tsx', 'src/c.js', 'src/c.jsx'])('%s', async (path) => {
    expect(sites(await extract(SOURCE, path))).toEqual([
      '6 super.m - C',
      '6 this.m - C',
      '7 super.own - C',
      '7 this.own C#own(). open C',
      '7 this.#p C#`#p`(). -',
      '7 this.h C#h. open -',
      '8 super.m - C',
      '8 this.m - C',
      '9 super.m - C',
      '10 super.m - C',
      '11 super.m - C',
      '11 this.m - C',
      '11 this.own C#own(). open C',
      '12 super.m - C static',
      '12 this.m - C static',
      '12 this.sown C#sown(). open -',
      '13 super.m - C static',
      '14 super.m - C static',
      '14 this.m - C static',
      // C declares `own` in the other placement only, so a static region reads the base's.
      '14 this.own - C static',
    ]);
  });

  it('the static keyword beside other modifiers, accessors and async or generator marks', async () => {
    const ts = await extract(
      src(
        "import { B } from './b';", // 0
        'export class C extends B {',
        '  public static t() { this.m(); super.m(); }', // 2
        '  static get g() { return super.m(); }',
        '  static async u() { await this.m(); }', // 4
        '  protected static override readonly f = () => this.m();',
        '  public v() { this.m(); }', // 6
        '  static() { this.m(); }',
        '}',
      ),
      'src/c.ts',
    );
    expect(sites(ts)).toEqual([
      '2 this.m - C static',
      '2 super.m - C static',
      '3 super.m - C static',
      '4 this.m - C static',
      '5 this.m - C static',
      '6 this.m - C',
      '7 this.m - C',
    ]);
    const js = await extract(
      src(
        'export class K {', // 0
        '  static s() {}',
        '  static set v(f) { this.s = f; }',
        '  static *a() { yield this.s(); }', // 3
        '}',
        'export class L {',
        '  s() {}',
        '  static set v(f) { this.s = f; }',
        '  static async *w(f) { this.s = f; }',
        '  a() { this.s(); }', // 9
        '}',
      ),
      'src/k.js',
    );
    // BMO-263 (decision 516): K's `this.s` reads the written static name, receiverObject K.
    expect(sites(js)).toEqual(['3 this.s - - static', '9 this.s L#s(). open -']);
  });

  it.each(['src/n.ts', 'src/n.js'])(
    'none: no extends, a rebound `this`, a class in a function, an accessor; a written own method has one (%s)',
    async (path) => {
      const file = await extract(
        src(
          "import { B, mix } from './b';", // 0
          'export class N { a() { super.m(); this.m(); } static { this.m(); } f = () => this.m(); }',
          'export class P extends B { a() { return { n() { super.m(); this.m(); } }; } b() { return function () { this.m(); }; } }',
          'export function f() { class L extends B { a() { super.m(); this.m(); } } return L; }', // 3
          'export class W extends B { m() {} constructor(f) { super(); this.m = f; } a() { this.m(); } }',
          'export class G extends B { get m() { return () => 1; } a() { this.m(); } b = () => this.m(); }', // 5
          'export class M extends mix(B) { a() { super.m(); this.m(); } }',
        ),
        path,
      );
      expect(sites(file)).toEqual([
        '1 super.m - -',
        '1 this.m - -',
        '1 this.m - -',
        '1 this.m - -',
        '2 super.m - -',
        '2 this.m - -',
        '2 this.m - -',
        '3 super.m - -',
        '3 this.m - -',
        // BMO-263 (decision 516): W writes m, so the call reads what W's chain stores there.
        '4 this.m - W',
        '5 this.m - -',
        '5 this.m - -',
        // The base is no plain identifier: the site names M, and the incomplete typeBases refuses.
        '6 super.m - M',
        '6 this.m - M',
      ]);
    },
  );

  it('TypeScript: implements alone is no base; a this parameter takes `this` away, not `super`', async () => {
    const file = await extract(
      src(
        "import { B, J } from './b';", // 0
        'export class C implements J { a(): void { this.m(); } }',
        'export class D extends B implements J { a(): void { super.m(); } b(this: J): void { this.m(); super.m(); } }', // 2
        'export abstract class A extends B { abstract m(): void; a = (): void => { this.m(); super.m(); }; }',
      ),
      'src/c.ts',
    );
    expect(sites(file)).toEqual([
      '1 this.m - -',
      '2 super.m - D',
      '2 this.m - -',
      // 13.3.7.3: `super` is the home object's, whatever `this` is.
      '2 super.m - D',
      '3 this.m A#m(). open A',
      '3 super.m - A',
    ]);
  });
});

const bare = (file: ExtractedFile, fqn: string): string => fqn.replace(`\`${file.path}\`/`, '');

/** The CONSTRUCTOR USES' owners (BMO-272, decision 530), which constructor-uses.test.ts reads. */
const ofUses = /^\*new|#(?:new|super)$/;

/** `<type> <name> <kind>[ static] <fqn less the file, or ->[ overwritten][ +<type fields>]`, in order. */
const members = (file: ExtractedFile): string[] | undefined =>
  file.typeMembers
    ?.filter((m) => !m.typeFqn.endsWith('=') && !ofUses.test(m.typeFqn))
    .map((m) => {
      const types = ['type', 'typeBuiltin', 'elementType', 'elementBuiltin', 'nullable'].filter(
        (k) => k in m,
      );
      return [
        bare(file, m.typeFqn),
        m.name,
        m.kind,
        ...(m.static ? ['static'] : []),
        m.fqn === undefined ? '-' : bare(file, m.fqn),
        ...(m.overwritten === true ? ['overwritten'] : []),
        ...(types.length > 0 ? [`+${types.join(',')}`] : []),
      ].join(' ');
    });

describe('ExtractedFile.typeMembers and typeBases in JavaScript; overwritten names (497, 498, 502)', () => {
  it('JavaScript lists each declaration with no type field, then the names the class writes and declares as no field', async () => {
    const file = await extract(
      src(
        "import { Client } from './client';",
        'export class A {',
        '  constructor(x) { this.f = x; this.u = x; this.w = 1; this.u = 2; }',
        '  m() {}',
        '  static s() {}',
        '  f = new Client();',
        '  static k = 2;',
        '  #p = "x";',
        '  e;',
        '  static { this.k = 1; this.z = 2; this.f = 3; }',
        '  r(x) { this.m = x; this.b = this.b.bind(this); }',
        '  get g() { return 1; }',
        '  static set h(v) {}',
        '}',
        'class Plain { a() {} }',
        'export function f() { class L { n() {} } return L; }',
        'export const E = class { n() {} };',
      ),
      'src/a.js',
    );
    // E is the class E# (loop 13 decision 617): last, as it is in the file.
    expect(members(file)).toEqual([
      'A# m method A#m().',
      'A# s method static A#s().',
      'A# f property A#f.',
      'A# k property static A#k.',
      'A# #p property A#`#p`.',
      'A# e property A#e.',
      'A# r method A#r().',
      'A# g accessor A#g().',
      'A# h accessor static A#h().',
      // u, w and m are written on the instance and are no field; b is only bound; f is a field.
      'A# u property - overwritten',
      'A# w property - overwritten',
      'A# m property - overwritten',
      // z and f are written on the class, where only k is a field.
      'A# z property static - overwritten',
      'A# f property static - overwritten',
      'Plain# a method Plain#a().',
      'f().L# n method f().L#n().',
      'E# n method E#n().',
    ]);
  });

  it('TypeScript lists each name the class writes and declares as no field, the same way', async () => {
    const file = await extract(
      src(
        'export class T {',
        '  m(): void {}',
        '  n(): void {}',
        '  static s(): void {}',
        '  f = 1;',
        '  constructor(g: () => void) {',
        '    this.n = g;',
        '    this.f = 2;',
        '    this.q = 3;',
        '    this.m = this.m.bind(this);',
        '    this.n = g;',
        '  }',
        '  static { this.s = 1; this.m = 1; }',
        '}',
        'export interface I { m(): void }',
      ),
      'src/t.ts',
    );
    expect(members(file)).toEqual([
      'T# m method T#m().',
      'T# n method T#n().',
      'T# s method static T#s().',
      'T# f property T#f. +typeBuiltin',
      // q may be a method or a field of a base, which no single file says; m is written on the class.
      'T# n property - overwritten',
      'T# q property - overwritten',
      'T# s property static - overwritten',
      'T# m property static - overwritten',
      'I# m method I#m().',
    ]);
  });

  // ECMA-262 13.2.5.5: the property key of `'m'() {}` and of `['m']() {}` is m. Such a member has no
  // node, so its entry has no fqn. `'constructor'() {}` is the constructor (15.7.1); `static
  // 'constructor'() {}` is a static method. A key no string spells names nothing.
  it.each(['src/s.ts', 'src/s.js'])(
    'lists a member whose name is a string, with no fqn (%s)',
    async (path) => {
      const file = await extract(
        src(
          'export class S {',
          "  'm'() {}",
          "  static 'n' = 1;",
          "  ['k']() {}",
          "  get 'g'() { return 1; }",
          '  "f" = 2;',
          "  'constructor'() { this.f = 3; this.m = 4; }",
          "  static 'constructor'() {}",
          '  [key]() {}',
          "  ['a' + 'b']() {}",
          '  o() {}',
          '}',
        ),
        path,
      );
      expect(members(file)).toEqual([
        'S# m method -',
        'S# n property static -',
        'S# k method -',
        'S# g accessor -',
        'S# f property -',
        'S# constructor method static -',
        'S# o method S#o().',
        // f is a field of S, so only m is listed as written.
        'S# m property - overwritten',
      ]);
    },
  );

  it('lists no member whose name is a number: no `this.N` spells it', async () => {
    const file = await extract(
      src('export class S {', '  1() {}', '  2 = 3;', '  o() {}', '}'),
      'src/n.ts',
    );
    expect(members(file)).toEqual(['S# o method S#o().']);
  });

  it('lists an interface member whose name is a string, with no fqn', async () => {
    const file = await extract(
      src('export interface I {', "  'm'(): void;", '  "p": () => void;', '  q(): void;', '}'),
      'src/i.ts',
    );
    expect(members(file)).toEqual(['I# m method -', 'I# p property -', 'I# q method I#q().']);
  });

  it('JavaScript lists the bases of its top-level classes: a plain or dotted name, else incomplete', async () => {
    const file = await extract(
      src(
        "import { B, mix } from './b';",
        "import * as ns from './ns';",
        'export class C extends B {}',
        'class D extends C { m() {} }',
        'export class Q extends ns.B {}',
        'export class M extends mix(B) {}',
        'export class P extends (B) {}',
        'export class Z extends /* why */ B {}',
        'export class X extends class {} {}',
        'export class Plain {}',
        'export default class V extends B {}',
        'export function f() { class L extends B {} return L; }',
      ),
      'src/c.js',
    );
    expect(file.typeBases).toEqual(
      (
        [
          ['C', ['B'], true],
          ['D', ['C'], true],
          ['Q', ['ns.B'], true], // a dotted name is one the resolver finds (loop 13 decision 643)
          ['M', [], false],
          ['P', [], false],
          ['Z', ['B'], true],
          // The class expression it extends, by the name no code can spell (loop 13 decision 617).
          ['X', ['class/$class'], true],
          ['V', ['B'], true],
        ] as const
      ).map(([name, bases, complete]) => ({ typeFqn: `\`src/c.js\`/${name}#`, bases, complete })),
    );
  });

  it('JavaScript with no class, or no extends, has no channel key; Python has none', async () => {
    const none = await extract('export function f() {}\n', 'src/n.js');
    const plain = await extract('export class A { m() {} }\n', 'src/p.js');
    const py = await extract('class A(B):\n    def m(self):\n        self.x = 1\n', 'src/a.py');
    expect([
      ['typeMembers' in none, 'typeBases' in none],
      ['typeMembers' in plain, 'typeBases' in plain],
      ['typeMembers' in py, 'typeBases' in py],
    ]).toEqual([
      [false, false],
      [true, false],
      [false, false],
    ]);
  });
});
