// BMO-263 part B (controller decisions 516a to 516g): the functions a class stores on `this`, and
// constructor parameter properties, through createExtractor on real trees in TypeScript and JavaScript:
// the SYMBOLs, the typeMembers entries that say what a written name may hold, and the carriers of the
// calls that read one. Every expected value is worked out by hand from C-EXTRACT's docs (contract.ts:
// RefSite.thisMethod, receiverType and receiverObject, ExtractedFile.typeMembers' overwritten names,
// TypeMember.certain, MethodInfo.parameterProperties), assigned-functions.ts's CLASSES rule, ECMA-262 and
// TypeScript's handbook, never from running code:
// - 10.1.8.1, 10.1.9.2: `this.m = v` makes an own property, read before anything a prototype holds; an
//   accessor of the name on the prototype chain takes the write instead.
// - 15.7.14, 10.2.2: an instance's fields are initialized before its constructor's own statements run,
//   and a constructor's parameter defaults before both (10.2.11).
// - 10.2.1.1: an arrow function has no `this` of its own; every other function has one.
// - 13.15.2: `this.a = this.b = v` stores one value under both names.
// - 20.2.3.2: `f.bind(this)` makes a function that runs f's body, and runs nothing itself.
// - "Parameter Properties": a constructor parameter with public, private, protected, override or readonly
//   declares a field of the class with that name and type.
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
    if (out.file.syntaxError !== undefined) throw new Error(`${path}: ${out.file.syntaxError}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

/** An fqn less its file. */
const short = (file: ExtractedFile, fqn: string): string => fqn.replace(`\`${file.path}\`/`, '');

/** `<row> <METHOD name> -> <fqn> <SYMBOL kind>` per inline METHOD, by place; `-> -` with no SYMBOL. */
const stored = (file: ExtractedFile): string[] => {
  const kinds = new Map(file.symbols.map((s) => [s.fqn, String(s.properties['kind'])]));
  return file.nodes
    .filter((n) => n.label === 'METHOD' && n.properties['inline'] === true)
    .toSorted(
      (a, b) => a.range.startRow - b.range.startRow || a.range.startColumn - b.range.startColumn,
    )
    .map((n) => {
      const to = file.edges
        .filter((e) => e.type === 'DEFINES' && e.from.key === n.id)
        .map((e) => `${short(file, e.to.key)} ${kinds.get(e.to.key) ?? 'NO SYMBOL'}`);
      return `${String(n.range.startRow)} ${String(n.properties['name'])} -> ${to.join(' + ') || '-'}`;
    });
};

/** `[static ]<name> -> <fqn>[ certain]` per overwritten entry of the class, or `-> ?`, in order. */
const written = (file: ExtractedFile, owner = 'C'): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.overwritten === true && short(file, m.typeFqn) === `${owner}#`)
    .map((m) => {
      if (m.kind !== 'property') throw new Error(`an overwritten ${m.kind}`);
      const held = m.fqn === undefined ? '?' : short(file, m.fqn).replace(`${owner}#`, '#');
      return `${m.static ? 'static ' : ''}${m.name} -> ${held}${m.certain === true ? ' certain' : ''}`;
    });

/** `<row> <name parts> m=<thisMethod>[ open] t=<receiverType> o=<receiverObject>[ static]`, present keys only. */
const sites = (file: ExtractedFile, name: string): string[] =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === name)
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) =>
      [
        `${String(s.position.row)} ${s.nameParts.join('.')}`,
        ...(s.thisMethod === undefined ? [] : [`m=${short(file, s.thisMethod)}`]),
        ...(s.thisMethodOpen === true ? ['open'] : []),
        ...(s.receiverType === undefined ? [] : [`t=${s.receiverType}`]),
        ...(s.receiverObject === undefined ? [] : [`o=${short(file, s.receiverObject)}`]),
        ...(s.receiverStatic === true ? ['static'] : []),
      ].join(' '),
    );

/** The names of the MEMBER nodes. */
const membersOf = (file: ExtractedFile): unknown[] =>
  file.nodes.filter((n) => n.label === 'MEMBER').map((n) => n.properties['name']);

const PATHS = ['src/a.ts', 'src/a.js'] as const;

describe('a function stored on `this` in a class gets a SYMBOL (516b)', () => {
  it.each(PATHS)(
    'a member of the class, in every this region; a taken name gets ~1 (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export class C {', // 0
        '  a() {}',
        '  constructor(x) {', // 2
        '    this.a = () => 1;',
        '    this.b = function () {};', // 4
        "    this['c'] = function* () {};",
        '    x.other = this.e = async () => {};', // 6
        '  }',
        '  arm() { this.b = () => 2; }', // 8
        '  each(xs) { xs.forEach((x) => { this.f = () => x; }); }',
        '  static arm() { this.g = () => 3; }', // 10
        '}',
      );
      expect(stored(file)).toEqual([
        '3 a -> C#`a~1`(). method',
        '4 b -> C#b(). method',
        '5 c -> C#c(). method',
        '6 e -> C#e(). method',
        '8 b -> C#`b~1`(). method',
        expect.stringMatching(/^9 .* -> -$/), // the callback itself
        '9 f -> C#f(). method',
        '10 g -> C#g(). method',
      ]);
    },
  );

  it('in an accessor, a field initializer and through a cast', async () => {
    const body = [
      'export class C {', // 0
      '  w = (this.i = () => 1);',
      '  set v(x) { this.j = () => x; }', // 2
      '  static u = (this.g = () => 2);',
    ];
    const js = await extract('src/a.js', ...body, '}');
    const ts = await extract(
      'src/a.ts',
      ...body,
      '  arm() { (this as any).k = () => 1; (<any>this).l = () => 2; }', // 4
      '}',
    );
    const want = ['1 i -> C#i(). method', '2 j -> C#j(). method', '3 g -> C#g(). method'];
    expect(stored(js)).toEqual(want);
    expect(stored(ts)).toEqual([...want, '4 k -> C#k(). method', '4 l -> C#l(). method']);
    expect(written(ts)).toEqual([
      'i -> #i().',
      'j -> #j().',
      'k -> #k().',
      'l -> #l().',
      'static g -> #g().',
    ]);
  });

  // A field of a class in a function has no MEMBER, and a string-named field has none either.
  it.each(PATHS)(
    'a field with no SYMBOL: the function has its own, and no edge dangles (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export function make() {', // 0
        '  class F { p; constructor() { this.p = () => 1; } }',
        '  return F;', // 2
        '}',
        "export class S { 'f' = 2; constructor() { this.f = () => 1; } }", // 4
      );
      expect(stored(file)).toEqual(['1 p -> make().F#p(). method', '4 f -> S#f(). method']);
      const known = new Set(file.symbols.map((x) => x.fqn));
      expect(
        file.edges.filter((e) => e.type === 'DEFINES' && !known.has(e.to.key)).map((e) => e.to.key),
      ).toEqual([]);
    },
  );

  it.each(PATHS)(
    'a chain that stores it on a place too has the SYMBOL of the place alone (%s)',
    async (path) => {
      const file = await extract(
        path,
        'const app = {};', // 0
        'export class C {',
        '  constructor() {', // 2
        '    this.a = app.b = () => 1;',
        '    app.c = this.c = () => 2;', // 4
        '  }',
        '}',
      );
      expect(stored(file)).toEqual(['3 b -> app.b(). function', '4 c -> app.c(). function']);
      expect(written(file)).toEqual(['a -> app.b(). certain', 'c -> app.c(). certain']);
    },
  );

  it.each(PATHS)(
    'a field the class declares in that placement keeps its one SYMBOL (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export class C {', // 0
        '  p;',
        '  #q;', // 2
        '  static s;',
        '  constructor() {', // 4
        '    this.p = () => 1;',
        '    this.#q = () => 2;', // 6
        '    this.s = () => 3;', // the instance declares no s
        '  }', // 8
        '  static arm() { this.s = () => 4; this.p = () => 5; }', // the class declares no static p
        '}',
      );
      expect(stored(file)).toEqual([
        '5 p -> C#p. variable',
        '6 #q -> C#`#q`. variable',
        '7 s -> C#s(). method',
        '9 s -> C#s. variable',
        '9 p -> C#p(). method',
      ]);
      const fqns = file.symbols.map((s) => s.fqn);
      expect(fqns).toEqual([...new Set(fqns)]);
    },
  );

  it.each(PATHS)('of a chain, the last target the class writes names it (%s)', async (path) => {
    const file = await extract(
      path,
      'export class C {', // 0
      '  d;',
      '  constructor(x) {', // 2
      '    this.a = this.b = () => 1;',
      '    this.c = x.z = () => 2;', // 4
      '    this.d = this.e = () => 3;',
      '  }',
      '}',
    );
    expect(stored(file).map((s) => s.replace(/ \S+ ->/, ' ->'))).toEqual([
      '3 -> C#b(). method',
      '4 -> C#c(). method',
      '5 -> C#e(). method',
    ]);
    expect(written(file)).toEqual([
      'a -> #b(). certain',
      'b -> #b(). certain',
      'c -> #c(). certain',
      'e -> #e(). certain',
    ]);
  });

  it.each(PATHS)(
    'a class in a function has one too; another `this` gives none (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export function make() {', // 0
        '  class L { constructor() { this.m = () => 1; } }',
        '  return L;', // 2
        '}',
        'export const E = class { constructor() { this.m = () => 1; } };', // 4: the class E (loop 13 decision 617)
        'export class O {',
        '  m() {', // 6
        '    const k = { f() { this.n = () => 1; } };', // k is this
        '    function g() { this.n = () => 2; }', // 8
        '    return [k, g];',
        '  }', // 10
        '}',
      );
      expect(stored(file).filter((s) => / [mn] -> /.test(s))).toEqual([
        '1 m -> make().L#m(). method',
        '4 m -> E#m(). method',
        '7 n -> O#m().k.n(). function', // k is an object of the file (528b)
        '8 n -> -',
      ]);
    },
  );
});

describe('typeMembers names what a written name may hold (516b, 516c)', () => {
  const HEAD = [
    "import { q } from './q';",
    'function h() {}',
    'const k = () => 1;',
    'let j = () => 1;',
    'export function swap(f) { j = f; }',
  ] as const;

  it.each([
    [
      'a function expression',
      ['constructor() { this.m = function () {}; }'],
      ['m -> #m(). certain'],
    ],
    ['in a method', ['arm() { this.m = () => 1; }'], ['m -> #m().']],
    [
      'over a method',
      ['m() {}', 'constructor() { this.m = () => 1; }'],
      ['m -> #`m~1`(). certain'],
    ],
    [
      'two functions: one entry each',
      ['constructor() { this.m = () => 1; }', 'arm() { this.m = () => 2; }'],
      ['m -> #m(). certain', 'm -> #`m~1`(). certain'],
    ],
    [
      'one function twice: one entry',
      ['a() { this.m = h; }', 'b() { this.m = h; }'],
      ['m -> h().'],
    ],
    ['a function declaration by name', ['constructor() { this.m = h; }'], ['m -> h(). certain']],
    ['a variable given a function', ['constructor() { this.m = k; }'], ['m -> k(). certain']],
    ['a nearer binding of the name', ['constructor(h) { this.m = h; }'], ['m -> ?']],
    ['a nearer variable', ['constructor(x) { const h = x.h; this.m = h; }'], ['m -> ?']],
    ['a variable assigned again', ['constructor() { this.m = j; }'], ['m -> ?']],
    ['an imported name', ['constructor() { this.m = q; }'], ['m -> ?']],
    ['a call', ['constructor() { this.m = h(); }'], ['m -> ?']],
    ['a choice of two', ['constructor(x) { this.m = x ? h : k; }'], ['m -> ?']],
    [
      "the class's own method",
      ['own() {}', 'constructor() { this.m = this.own; this.n = this.own.bind(this, 1); }'],
      ['m -> #own(). certain', 'n -> #own(). certain'],
    ],
    [
      'a method bound to another object',
      ['own() {}', 'arm(x) { this.m = this.own.bind(x); }'],
      ['m -> ?'],
    ],
    ['a method that is not its own', ['arm() { this.m = this.own; }'], ['m -> ?']],
    [
      'a static method of the name',
      ['static own() {}', 'arm() { this.m = this.own; }'],
      ['m -> ?'],
    ],
    ['a getter', ['get own() { return h; }', 'arm() { this.m = this.own; }'], ['m -> ?']],
    ['a field', ['own = h;', 'arm() { this.m = this.own; }'], ['m -> ?']],
    [
      'a method the class also writes',
      ['own() {}', 'arm(f) { this.own = f; this.m = this.own; }'],
      ['own -> ?', 'm -> ?'],
    ],
    ['the method itself, bound', ['m() {}', 'constructor() { this.m = this.m.bind(this); }'], []],
    // The bound method is not a write: only arm() stores another function, at no certain time.
    [
      'the method itself, bound, beside another write',
      ['m() {}', 'constructor() { this.m = this.m.bind(this); }', 'arm() { this.m = h; }'],
      ['m -> h().'],
    ],
    [
      'what no call can run is passed over, and its write still counts as certain',
      ['constructor() { this.m = null; }', 'arm() { this.m = () => 1; }'],
      ['m -> #m(). certain'],
    ],
    [
      'literals are passed over',
      [
        'arm() { this.m = 1; this.m = `t`; this.m = void 0; this.m = {}; this.m = []; this.m = false; this.m = undefined; this.m = h; }',
      ],
      ['m -> h().'],
    ],
    [
      'only what no call can run, while the object is made',
      ['constructor() { this.m = null; }'],
      ['m -> ?'],
    ],
    ['only what no call can run, in a method', ['m() {}', 'stop() { this.m = null; }'], []],
    ['the same on the class', ['static m() {}', 'static stop() { this.m = null; }'], []],
    [
      'the same on the class as it is made',
      ['static m() {}', 'static { this.m = null; }'],
      ['static m -> ?'],
    ],
    ['the same of a name the class does not declare', ['stop() { this.m = null; }'], []],
    [
      'one unknown value beside a function',
      ['constructor() { this.m = () => 1; }', 'set(f) { this.m = f; }'],
      ['m -> ?'],
    ],
    ['an operator assignment', ['arm() { this.m = h; this.m ||= k; }'], ['m -> ?']],
    ['a destructuring target', ['arm(x) { this.m = h; ({ m: this.m } = x); }'], ['m -> ?']],
    ['a loop head', ['arm(xs) { this.m = h; for (this.m of xs) h(); }'], ['m -> ?']],
    [
      'an accessor takes the write',
      ['get m() { return h; }', 'set m(v) {}', 'constructor() { this.m = () => 1; }'],
      ['m -> ?'],
    ],
    [
      'a static accessor does not',
      ['static get m() { return h; }', 'arm() { this.m = h; }'],
      ['m -> h().'],
    ],
    [
      'instance names first; a static one is never certain',
      [
        'static arm() { this.s = () => 1; }',
        'static { this.s = h; }',
        'constructor() { this.m = h; }',
      ],
      ['m -> h(). certain', 'static s -> #s().', 'static s -> h().'],
    ],
    ['a declared field gives no entry', ['p;', 'constructor() { this.p = () => 1; }'], []],
    [
      'a static field declares no instance name',
      ['static p;', 'arm() { this.p = h; }'],
      ['p -> h().'],
    ],
  ] as const)('%s', async (_label, body, want) => {
    for (const path of PATHS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      const file = await extract(path, ...HEAD, 'export class C {', ...body, '}');
      expect([path, written(file)]).toEqual([path, want]);
    }
  });

  // TypeMember.certain: no code of the object's own can run before the constructor's statement.
  it.each([
    ['nothing before it', '', '', true],
    ['super(..)', '', 'super(x);', true],
    ['a branch that returns nothing', '', 'if (x) x.y = 1;', true],
    ["another object's method", '', 'x.run(1);', true],
    ['a method bound, not called', '', 'const f = this.m.bind(this);', true],
    [
      'a function with its own `this`',
      '',
      '[x].forEach(function () { this.run(); return 1; });',
      true,
    ],
    ['an arrow that returns', '', 'x.map((y) => { return y; });', true],
    ['an arrow kept, not given to a call', '', 'x.cb = () => this.run();', true],
    ["a method of the object's own property", '', 'this.log.run(1);', true],
    [
      'a variable given `this` that only a function reads',
      '',
      'const self = this; x.cb = () => self.run();',
      true,
    ],
    ['a branch that may return', '', 'if (x) return;', false],
    ['a method of `this`', '', 'this.run();', false],
    ['a private method of `this`', '#run() {}', 'this.#run();', false],
    ['a method of `this` by a quoted name', '', "this['run']();", false],
    ['a method of a variable given `this`', '', 'const self = this; self.run();', false],
    ['that variable given to a call', '', 'const self = this; x.add(self);', false],
    ['`this` in an object given to a call', '', 'x.add({ owner: this });', false],
    ['`this` in an array given to a call', '', 'x.add([this]);', false],
    ['one in a nested statement', '', 'if (x) { const y = this.run(); }', false],
    ['a method of `super`', '', 'super.run();', false],
    ['an arrow given to a call', '', '[x].forEach(() => this.run());', false],
    ['`this` given to a call', '', 'x.add(this);', false],
    ['`this` given to a constructor', '', 'x.y = new Map(this);', false],
    ['a field initializer that runs one', 'n = this.run();', '', false],
    ['a field that holds an arrow', 'n = () => this.run();', '', true],
    ['a static field that runs one', 'static n = this.run();', '', true],
  ] as const)('certain: %s', async (_label, field, before, isCertain) => {
    for (const path of PATHS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      const file = await extract(
        path,
        "import { B } from './b';",
        'export class C extends B {',
        field,
        `constructor(x) { ${before} this.m = () => 1; }`,
        'run() {}',
        '}',
      );
      expect([path, written(file)]).toEqual([path, [`m -> #m().${isCertain ? ' certain' : ''}`]]);
    }
  });

  it.each([
    ['a branch', 'constructor(x) { if (x) { this.m = () => 1; } }'],
    ['an initializer', 'constructor() { const f = (this.m = () => 1); f(); }'],
    ['a callback', 'constructor(x) { x.run(() => { this.m = () => 1; }); }'],
    ['a method', 'arm() { this.m = () => 1; }'],
    [
      'after a parameter default that runs a method',
      'constructor(x = this.arm()) { this.m = () => 1; }',
    ],
  ])('not certain: the write in %s', async (_label, member) => {
    for (const path of PATHS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      const file = await extract(path, 'export class C {', member, '}');
      expect([path, written(file)]).toEqual([path, ['m -> #m().']]);
    }
  });

  // TypeMember.settled: no write that stores it can run once the constructor is done.
  it.each([
    ['one certain write', ['constructor() { this.m = h; }'], ['m h().']],
    ['two certain writes', ['constructor(x) { this.m = h; this.m = k; }'], ['m h().', 'm k().']],
    ['a certain write of an unknown value', ['constructor(f) { this.m = f; }'], ['m ?']],
    [
      'a method that stores another function: the first stays settled',
      ['constructor() { this.m = h; }', 'a() { this.m = k; }'],
      ['m h().'],
    ],
    [
      'a method that stores the same function',
      ['constructor() { this.m = h; }', 'a() { this.m = h; }'],
      [],
    ],
    [
      'a certain write and an unknown value later',
      ['constructor() { this.m = h; }', 'a(f) { this.m = f; }'],
      [],
    ],
    ['a method alone', ['a() { this.m = h; }'], []],
    ['a write in a branch of the constructor', ['constructor(x) { if (x) { this.m = h; } }'], []],
    ['each name apart', ['constructor(f) { this.n = f; }', 'a() { this.m = h; }'], ['n ?']],
    ['a static name', ['static u = (this.m = h);'], []],
  ] as const)('settled: %s', async (_label, body, want) => {
    for (const path of PATHS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse after the other
      const file = await extract(path, ...HEAD, 'export class C {', ...body, '}');
      // The FIELD VALUES of BMO-268 (owners that end `=`) are javascript-receivers.test.ts's.
      const settled = (file.typeMembers ?? []).filter(
        (m) => m.settled === true && !m.typeFqn.endsWith('='),
      );
      expect([
        path,
        settled.map((m) => `${m.name} ${m.fqn === undefined ? '?' : short(file, m.fqn)}`),
      ]).toEqual([path, want]);
    }
  });

  it('a class of a function lists its names under its own SYMBOL', async () => {
    const file = await extract(
      'src/a.js',
      'export function make() {',
      '  class L { constructor() { this.m = () => 1; } }',
      '  return L;',
      '}',
    );
    expect(written(file, 'make().L')).toEqual(['m -> #m(). certain']);
  });
});

describe('the calls that read a written name say where it is (516c, 516d)', () => {
  it.each(PATHS)('a class with no base: receiverObject (%s)', async (path) => {
    const file = await extract(
      path,
      'export class C {', // 0
      '  m() {}',
      '  constructor() {', // 2
      '    this.m();', // runs before every write: the method
      '    this.m = () => 1;', // 4
      '    this.m();',
      '  }', // 6
      '  go() { this.m(); [1].forEach(() => this.m()); }',
      '  f = () => this.m();', // 8
      '  static go() { this.m(); }', // the class declares no static m
      '}', // 10
      'export class D { arm() { this.m = () => 1; } go() { this.m(); } static { this.m = null; this.m(); } }',
    );
    expect(sites(file, 'm')).toEqual([
      '3 this.m m=C#m(). open',
      '5 this.m o=C#',
      '7 this.m o=C#',
      '7 this.m o=C#',
      '8 this.m o=C#',
      '9 this.m',
      '11 this.m o=D#',
      '11 this.m o=D# static',
    ]);
  });

  it.each(PATHS)(
    'a class with a base: receiverType, the base before every write (%s)',
    async (path) => {
      const file = await extract(
        path,
        "import { B, mix } from './b';", // 0
        'export class C extends B {',
        '  constructor() { super(); this.m(); this.m = () => 1; }', // 2: B's m, if any
        '  go() { this.m(); super.m(); }',
        '  static { this.m(); this.m = () => 1; this.m(); }', // 4
        '}',
        'export class D extends B {', // 6
        '  m() {}',
        '  constructor() { super(); this.m(); this.m = () => 1; }', // 8: its own m
        '  go() { this.m(); }',
        '}', // 10
        'export class E extends mix(B) { constructor() { super(); this.m(); this.m = () => 1; } }',
      );
      expect(sites(file, 'm')).toEqual([
        '2 this.m t=B',
        '3 this.m t=C',
        '3 super.m t=C',
        '4 this.m t=B static',
        '4 this.m t=C static',
        '8 this.m m=D#m(). open t=D',
        '9 this.m t=D',
        '11 this.m',
      ]);
    },
  );

  it.each(PATHS)(
    'a method whose writes no call can run answers, unless it never can run; a field keeps its own (%s)',
    async (path) => {
      const file = await extract(
        path,
        'export class C { m() {} stop() { this.m = null; } go() { this.m(); } }', // 0
        'export class D { p; constructor() { this.p = () => 1; } go() { this.p(); } }',
        'export class E { #p; constructor() { this.#p = () => 1; } go() { this.#p(); } }', // 2
        'export class F { m() {} constructor() { this.m = null; } go() { this.m(); } }',
      );
      expect([...sites(file, 'm'), ...sites(file, 'p'), ...sites(file, '#p')]).toEqual([
        '0 this.m m=C#m(). open',
        '3 this.m',
        '1 this.p m=D#p. open',
        '2 this.#p m=E#`#p`. open',
      ]);
    },
  );

  it.each(PATHS)(
    'a class in a function: its own SYMBOL, with a base only when a write is certain (%s)',
    async (path) => {
      const file = await extract(
        path,
        "import { B } from './b';", // 0
        'export function make() {',
        '  class K { arm() { this.m = () => 1; } go() { this.m(); } }', // 2
        '  class L extends B { constructor() { super(); this.m = () => 1; } go() { this.m(); } }',
        '  class M extends B { arm() { this.m = () => 1; } go() { this.m(); } }', // 4
        '  return [K, L, M];',
        '}',
      );
      expect(sites(file, 'm')).toEqual([
        '2 this.m o=make().K#',
        '3 this.m o=make().L#',
        '4 this.m',
      ]);
    },
  );

  it.each(PATHS)('a new object, and a variable that holds one (%s)', async (path) => {
    const file = await extract(
      path,
      'export class C { constructor() { this.m = () => 1; } go() {} static arm() { this.s = () => 1; } }', // 0
      'new C().m();',
      'const c = new C();', // 2
      'c.m();',
      'c.s();', // 4: the class's own, not an object's
      'let d = new C();',
      'd = null;', // 6
      'd.m();', // d may hold another object
      'export function f(C) { new C().m(); }',
    );
    expect(sites(file, 'm').map((s) => s.replace(/ t=C$/, ''))).toEqual([
      '1 m o=C#',
      '3 c.m o=C#',
      '7 d.m',
      '8 m',
    ]);
    expect(sites(file, 's').filter((s) => s.includes('o='))).toEqual([]);
  });
});

describe('a constructor parameter property is a field of the class (516b)', () => {
  const SOURCE = [
    "import { Base, Store } from './s';", // 0
    'export class P extends Base {',
    '  constructor(', // 2
    '    private a: Store,',
    '    public b?: () => void,', // 4
    '    readonly c = 1,',
    '    protected readonly d: string = "d",', // 6
    '    override e: () => void,',
    '    f: () => void,', // 8
    '  ) { super(); this.b(); f(); }',
    '  go() { this.b(); this.e(); this.f(); this.a.put(); }', // 10
    '  static go() { this.b(); }',
    '}', // 12
  ] as const;

  it('a MEMBER with its SYMBOL, type and visibility, beside the PARAM', async () => {
    const file = await extract('src/a.ts', ...SOURCE);
    const cls = file.nodes.find((n) => n.label === 'TYPE_DECL');
    const declared = new Set(
      file.edges
        .filter((e) => e.type === 'DECLARES' && e.from.key === cls?.id)
        .map((e) => e.to.key),
    );
    expect(
      file.nodes
        .filter((n) => n.label === 'MEMBER' && declared.has(n.id))
        .map((n) => {
          const fqn = file.edges.find((e) => e.type === 'DEFINES' && e.from.key === n.id)?.to.key;
          const symbol = file.symbols.find((s) => s.fqn === fqn);
          return [
            n.range.startRow,
            n.properties['name'],
            n.properties['type_text'],
            n.properties['visibility'],
            short(file, fqn ?? '-'),
            symbol?.properties['kind'],
          ];
        }),
    ).toEqual([
      [3, 'a', 'Store', 'private', 'P#a.', 'variable'],
      [4, 'b', '() => void', 'public', 'P#b.', 'variable'],
      [5, 'c', undefined, undefined, 'P#c.', 'variable'],
      [6, 'd', 'string', 'protected', 'P#d.', 'variable'],
      [7, 'e', '() => void', undefined, 'P#e.', 'variable'],
    ]);
    expect(file.nodes.filter((n) => n.label === 'PARAM').map((n) => n.properties['name'])).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
    ]);
    const at = file.nodes.find(
      (n) => n.label === 'MEMBER' && n.properties['name'] === 'a',
    )?.nameRange;
    expect([at?.startRow, at?.startColumn]).toEqual([3, '    private '.length]);
  });

  it('typeMembers gives its fqn; this.N() reads it as a field, from an instance region alone', async () => {
    const file = await extract('src/a.ts', ...SOURCE);
    expect(
      (file.typeMembers ?? [])
        .filter((m) => m.kind === 'property' && m.typeFqn.endsWith('#'))
        .map((m) => `${m.name} ${short(file, m.fqn ?? '-')} ${m.type ?? '-'}`),
    ).toEqual(['a P#a. Store', 'b P#b. -', 'c P#c. -', 'd P#d. -', 'e P#e. -']);
    expect([...sites(file, 'b'), ...sites(file, 'e'), ...sites(file, 'f')]).toEqual([
      '9 this.b m=P#b. open',
      '10 this.b m=P#b. open',
      '11 this.b t=P static',
      '10 this.e m=P#e. open',
      '9 f',
      '10 this.f t=P',
    ]);
  });

  it('only the constructor with a body declares them, once; JavaScript has none', async () => {
    const overloads = await extract(
      'src/a.ts',
      'export class P {',
      '  constructor(a: string);',
      '  constructor(readonly a: string) {}',
      '  set(readonly: string) {}',
      '}',
    );
    const named = await extract(
      'src/a.ts',
      'export class P { constructor(items: readonly string[], readonly: boolean, override?: readonly P[]) {} }',
    );
    const plain = await extract('src/a.js', 'export class P { constructor(a, readonly) {} }');
    expect([membersOf(overloads), membersOf(named), membersOf(plain)]).toEqual([['a'], [], []]);
  });

  it('a function written over one shares its SYMBOL, and the field keeps its declared type', async () => {
    const file = await extract(
      'src/a.ts',
      'export class S {}',
      'export class P {',
      '  f: () => S;',
      '  constructor(private g: () => S) { this.g = (): P => this; this.f = (): P => this; this.m = (): S => new S(); }',
      '}',
    );
    expect(stored(file).map((s) => s.replace(/^\d+ /, ''))).toEqual([
      'g -> P#g. variable',
      'f -> P#f. variable',
      'm -> P#m(). method',
    ]);
    expect(written(file, 'P')).toEqual(['m -> #m(). certain']);
    expect(file.returnTypes?.map((r) => `${short(file, r.fqn)} ${r.returnType ?? '-'}`)).toEqual([
      'P#m(). S',
    ]);
  });
});
