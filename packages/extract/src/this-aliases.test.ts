// BMO-269 (controller decision 522c): a variable that is another name for `this`, through createExtractor on
// real trees in TypeScript and JavaScript. A call on one carries what the same call on `this` carries, and a
// write through one is a write on `this`. Every expected value is worked out by hand from decision 522,
// C-EXTRACT's docs (contract.ts: nameParts, thisMethod, receiverObject, TypeMember) and ECMA-262, never from
// running code:
// - 9.1.2, 10.2.1.2: a function that is no arrow binds its own `this`; a name is read by its scope, from any
//   function inside, whatever that function's `this` is.
// - 15.7.14: a field's initializer and a static block run with a `this` of their own, the class's when static.
// - 13.15.2: an assignment's value is its right side's. 13.3.6.1: a call on null or undefined throws, so
//   neither is an object the call may run on.
// - 10.2.11: a parameter holds what the caller gives. 19.2.1, 14.11: a direct eval may write any variable, and
//   `with` may read any name elsewhere.
// A row says what each call of `m` carries: its names, the method of the class it names, and the class and
// fields of its receiver. `-` is none (decision 502: no guess).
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

async function damaged(source: string, path: string): Promise<ExtractedFile> {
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
async function extract(source: string, path: string): Promise<ExtractedFile> {
  const file = await damaged(source, path);
  if (file.syntaxError !== undefined) throw new Error(`${source}: ${file.syntaxError}`);
  return file;
}

const PATHS = ['src/a.ts', 'src/a.js'] as const;
const short = (file: ExtractedFile, fqn = '-'): string => fqn.replaceAll(`\`${file.path}\`/`, '');

const callsOf = (file: ExtractedFile): RefSite[] =>
  file.refSites
    .filter((s) => s.kind === 'call')
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column);

/** `<names> <thisMethod>[ <class>[ static][ / <fields>]][ local]` of every call of `m`, in order of place. */
const carried = (file: ExtractedFile): string[] =>
  callsOf(file)
    .filter((s) => s.nameParts.at(-1) === 'm')
    .map((s) =>
      [
        s.nameParts.join('.'),
        short(file, s.thisMethod),
        ...(s.receiverType === undefined ? [] : [short(file, s.receiverType)]),
        ...(s.receiverStatic === true ? ['static'] : []),
        ...(s.receiverPath === undefined ? [] : [`/ ${s.receiverPath.join(' ')}`]),
        ...(s.boundLocally === true ? ['local'] : []),
      ].join(' '),
    );

/** A class whose method `go` runs `body`. */
const inGo = (body: string): string => `class K { m() {} go(a, g) { ${body} } }\n`;
const IS = ['this.m K#m().'];
const NOT = ['self.m - local'];

type Row = readonly [what: string, source: string];

describe.each(PATHS)('an ALIAS of `this`: `self.m()` is `this.m()` (522c, %s)', (path) => {
  it.each<Row>([
    ['const', inGo('const self = this; self.m();')],
    ['let, written once', inGo('let self; self = this; self.m();')],
    ['var', inGo('var self = this, b = a; self.m();')],
    ['var declared twice', inGo('var self = this; var self; self.m();')],
    ['given `this` twice', inGo('let self = this; if (a) self = this; self.m();')],
    ['null before', inGo('let self = null; self = this; self.m();')],
    ['undefined after', inGo('let self = this; g(() => { self = undefined; }); self.m();')],
    ['void 0', inGo('let self = void 0; self = this; self.m();')],
    ['parentheses', inGo('const self = (this); self.m();')],
    ['another name for it', inGo('const me = this; const self = me; self.m();')],
    [
      'another name for it, in a function inside',
      inGo('const self = this; g(function () { const me = self; me.m(); });'),
    ],
    ['two names given each other', inGo('let self = this, b = self; self = b; self.m();')],
    ['??=', inGo('let self; self ??= this; self.m();')],
    ['||=', inGo('let self = null; self ||= this; self.m();')],
    [
      'a parameter of that name inside is given another value',
      inGo('const self = this; g((self) => { self = a; }); self.m();'),
    ],
    [
      'a direct eval in a function that can not see it',
      `${inGo('const self = this; self.m();')}function h(a) { eval(a); }\n`,
    ],
    [
      'given in the computed name of a class inside, which runs in the method',
      inGo('let self; class D { [(self = this)]() {} } self.m();'),
    ],
    ['a chain, the last', inGo('let b, self; b = self = this; self.m();')],
    ['a chain, the first', inGo('let b, self; self = b = this; self.m();')],
    ['the value of a declaration', inGo('let self; const b = (self = this); self.m();')],
    ['an optional receiver', inGo('const self = this; self?.m();')],
    ['an optional call', inGo('const self = this; self.m?.();')],
    ['in an arrow function', inGo('const self = this; g(() => g(() => self.m()));')],
    ['in a function', inGo('const self = this; g(function () { self.m(); });')],
    [
      'in a function in a function',
      inGo('const self = this; g(function () { g(function () { self.m(); }); });'),
    ],
    ['in a declared function', inGo('const self = this; function h() { self.m(); } h();')],
    ["in an object's method", inGo('const self = this; return { h() { self.m(); } };')],
    [
      "in another class's method",
      inGo('const self = this; class D { m() {} h() { self.m(); } } return D;'),
    ],
    ['given in an arrow function', inGo('g(() => { const self = this; self.m(); });')],
    [
      'given in an arrow function, read in another',
      inGo('let self; g(() => { self = this; }); g(() => self.m());'),
    ],
    ['read before the write, in the text', inGo('g(() => self.m()); const self = this;')],
    ['in a block', inGo('if (a) { const self = this; self.m(); }')],
    ['var in a block, read outside it', inGo('if (a) { var self = this; } self.m();')],
    ['as a default', inGo('const self = this; g((b = self.m()) => b);')],
    [
      'declared outside, written and read in the method',
      `let self;\n${inGo('self = this; self.m();')}`,
    ],
    [
      'another variable of that name elsewhere',
      `${inGo('const self = this; self.m();')}function h(a) { const self = a; }\n`,
    ],
    ['a constructor', 'class K { m() {} constructor() { const self = this; self.m(); } }'],
    ['a getter', 'class K { m() {} get v() { const self = this; return self.m(); } }'],
    ['a setter', 'class K { m() {} set v(b) { const self = this; self.m(); } }'],
    ['an async method', 'class K { m() {} async go() { const self = this; await self.m(); } }'],
    ['a generator', 'class K { m() {} *go() { const self = this; yield self.m(); } }'],
    ['a field', 'class K { m() {} f = () => { const self = this; self.m(); }; }'],
  ])('%s', async (_what, source) => {
    expect(carried(await extract(source, path))).toEqual(IS);
  });

  it.each<Row>([
    ['written again', inGo('let self = this; self = a; self.m();')],
    ['written first', inGo('let self = a; self = this; self.m();')],
    [
      'written again in a function inside',
      inGo('let self = this; g(() => { self = a; }); self.m();'),
    ],
    [
      'written by a name that holds another',
      inGo('let b = this; b = a; const self = b; self.m();'),
    ],
    ['what a call on this gives', inGo('const self = this.go(); self.m();')],
    ['this or another', inGo('const self = a ? this : g; self.m();')],
    ['another or this', inGo('const self = a || this; self.m();')],
    ['never given a value', inGo('let self; self.m();')],
    ['only null', inGo('const self = null; self.m();')],
    ['declared by a pattern', inGo('const { self } = this; self.m();')],
    ['an array pattern', inGo('const [self] = [this]; self.m();')],
    ['written by a pattern', inGo('let self = this; ({ self } = a); self.m();')],
    ['written by an array pattern', inGo('let self = this; [self] = a; self.m();')],
    ['a loop over values', inGo('let self = this; for (self of a) g(); self.m();')],
    ['a loop over keys', inGo('let self = this; for (self in a) g(); self.m();')],
    ['declared by a loop', inGo('for (const self of a) self.m();')],
    [
      'given the value of a name that holds another',
      inGo('const b = a; let self = this; self = b; self.m();'),
    ],
    ['+= this', inGo('let self = this; self += this; self.m();')],
    ['+=', inGo('let self = this; self += 1; self.m();')],
    ['??= another', inGo('let self = this; self ??= a; self.m();')],
    ['++', inGo('let self = this; self++; self.m();')],
    ['hidden by a parameter', inGo('const self = this; g((self) => self.m());')],
    ['hidden by a block', inGo('const self = this; { const self = a; self.m(); }')],
    ['hidden by a catch', inGo('const self = this; try { g(); } catch (self) { self.m(); }')],
    ['hidden by a function', inGo('const self = this; { function self() {} self.m(); }')],
    ['a parameter given this', 'class K { m() {} go(self) { self = this; self.m(); } }'],
    ['a direct eval', inGo('const self = this; eval(a); self.m();')],
    ['a direct eval in a function inside', inGo('const self = this; g(() => eval(a)); self.m();')],
    ['a parameter with this as its default', 'class K { m() {} go(self = this) { self.m(); } }'],
    ['a parameter declared again', 'class K { m() {} go(self) { var self = this; self.m(); } }'],
    [
      'a name a function gives itself',
      inGo('const self = this; g(function self() { self.m(); });'),
    ],
    [
      'hidden by a var below',
      inGo('const self = this; g(function () { self.m(); var self = a; });'),
    ],
  ])('not one: %s', async (_what, source) => {
    expect(carried(await extract(source, path))).toEqual(NOT);
  });

  // Not the call on `this`, then: the class a JavaScript variable holds is decision 520's answer.
  const isJs = path.endsWith('.js');
  it.each<readonly [string, string, string]>([
    [
      'a property of this',
      inGo('const self = this.a; self.m();'),
      isJs ? ' K / a local' : ' local',
    ],
    [
      'this inside an object: the object is self (528b)',
      inGo('const self = { b: this }; self.m();'),
      isJs ? ' K#go().self. local' : ' local',
    ],
    [
      'the this of two methods',
      'let self;\nclass K { m() {} on() { self = this; } go() { self = this; self.m(); } }',
      isJs ? ' K' : '',
    ],
    [
      'the this of two methods, read in the first',
      'let self;\nclass K { m() {} go() { self = this; self.m(); } on() { self = this; } }',
      isJs ? ' K' : '',
    ],
    [
      'read in another method',
      'let self;\nclass K { m() {} on() { self = this; } go() { self.m(); } }',
      isJs ? ' K' : '',
    ],
    [
      'read outside every function',
      `let self;\n${inGo('self = this;')}self.m();`,
      isJs ? ' K' : '',
    ],
  ])('not one: %s', async (_what, source, want) => {
    expect(carried(await extract(source, path))).toEqual([`self.m -${want}`]);
  });

  it('a `this` of no class: the call is one on that `this`, and names no method of the class', async () => {
    const own = [
      inGo('g(function () { const self = this; self.m(); });'),
      inGo('return { h() { const self = this; self.m(); } };'),
    ];
    const got = await Promise.all(own.map(async (source) => carried(await extract(source, path))));
    expect(got).toEqual([['this.m -'], ['this.m -']]);
  });

  it('`super` in an object of the method is not the class`s, whatever the method names', async () => {
    const source =
      'class K extends B { go() { const self = this; return { h() { super.m(); } }; } }';
    expect(carried(await extract(source, path))).toEqual(['super.m -']);
  });

  it('a name nothing declares is no variable of the file', async () => {
    expect(carried(await extract(inGo('self = this; self.m();'), path))).toEqual(['self.m -']);
  });

  it("the module's own `this` is no class's", async () => {
    const source = 'const self = this;\nclass K { m() {} go() { self.m(); } }\n';
    expect(carried(await extract(source, path))).toEqual(['self.m -']);
  });

  it('each function has its own: the inner name is another object', async () => {
    const source = `class K {
      m() {}
      go(g) {
        const self = this;
        class D { m() {} h() { const me = this; me.m(); self.m(); this.m(); } }
        return D;
      }
    }\n`;
    const got = carried(await extract(source, path));
    expect(got).toHaveLength(3);
    const [me, self, own] = got;
    expect(self).toBe('this.m K#m().');
    expect(me).toBe(own);
    expect(me).not.toBe(self);
  });

  it('a static method and a static block: the class itself, its static member', async () => {
    const source = `class K {
      m() {}
      static m2() {}
      static go() { const self = this; self.m2(); self.m(); }
      static { const self = this; self.m2(); }
    }\n`;
    const file = await extract(source, path);
    expect(
      callsOf(file).map((s) => `${s.nameParts.join('.')} ${short(file, s.thisMethod)}`),
    ).toEqual(['this.m2 K#m2().', 'this.m -', 'this.m2 K#m2().']);
  });
});

describe('TypeScript spellings of an ALIAS (522c)', () => {
  it.each<Row>([
    ['as', inGo('const self = this as K; self.m();')],
    ['as, twice', inGo('const self = this as unknown as K; self.m();')],
    ['satisfies', inGo('const self = this satisfies K; self.m();')],
    ['angle brackets', inGo('const self = <K>this; self.m();')],
    ['!', inGo('const self = this!; self.m();')],
    ['a declared type', inGo('const self: K = this; self.m();')],
    ['a `this` type', inGo('const self: this = this; self.m();')],
    ['self!', inGo('let self: K | undefined; self = this; self!.m();')],
  ])('%s', async (_what, source) => {
    expect(carried(await extract(source, 'src/a.ts'))).toEqual(IS);
  });

  // A variable whose annotation names another type than the class is a typed variable, as any other.
  it.each<readonly [string, string, string]>([
    [
      'in a function of no class',
      'class K { m() {} }\nfunction f() { const self: K = this; self.m(); }\n',
      'self.m - K local',
    ],
    ['another type', inGo('const self: O = this as any; self.m();'), 'self.m - O local'],
    [
      'another type, or null',
      inGo('let self: O | null; self = this as any; self.m();'),
      'self.m - O local',
    ],
    ['a built-in type', inGo('const self: string = this as any; self.m();'), 'self.m - local'],
    ['its own class, generic', inGo('const self: K<string> = this; self.m();'), 'this.m K#m().'],
    ['a type that names none', inGo('const self: any = this; self.m();'), 'this.m K#m().'],
    [
      'a `this: O` parameter',
      'class K { m() {} go(this: O) { const self = this; self.m(); } }',
      'this.m -',
    ],
  ])('a declared type: %s', async (_what, source, want) => {
    expect(carried(await extract(source, 'src/a.ts'))).toEqual([want]);
  });

  it('in a .tsx file, among its elements', async () => {
    const source = inGo('const self = this; return <a b={() => self.m()}>{self.m()}</a>;');
    expect(carried(await extract(source, 'src/a.tsx'))).toEqual([...IS, ...IS]);
  });
});

/** Every key of every call but those that say where it is written. */
const everyKey = (file: ExtractedFile): unknown[] =>
  callsOf(file).map(
    ({ id: _id, nodeId: _nodeId, position: _position, scope: _scope, ...rest }) => rest,
  );

/** Calls on one receiver, of each kind of member. */
const callsOn = (self: string): string =>
  [
    `${self}.own(1);`,
    `(${self}).own();`,
    `${self}.inherited();`,
    `${self}.#hidden();`,
    `${self}.arrow();`,
    `${self}.missing();`,
    `${self}.f.m();`,
    `${self}.f?.m();`,
    `${self}.f.g.m();`,
    `${self}.#p.m();`,
    `if (${self}.f.ok()) ${self}.f.m();`,
    `${self}.list.map(a);`,
    `${self}.own().m();`,
    `${self}['own']();`,
    `${self}[a]();`,
  ].join('\n');

/** A class with a member of every kind, whose `go` runs `code`. */
const inClass = (types: boolean, code: string, isStatic: boolean): string => `
  import { B, X } from './x.js';
  export class K extends B {
    own() { return this; }
    static own() {}
    #hidden() {}
    arrow = () => {};
    f${types ? ': X' : ''} = new X();
    #p${types ? ': X' : ''} = new X();
    list = [];
    ${isStatic ? 'static ' : ''}go(a) { ${code} }
  }\n`;

/** What `this.m()` in another method of the class names when `set` runs `body`. */
const afterSet = async (body: string, path: string): Promise<string[]> =>
  carried(await extract(`class K { m() {} set(a, g) { ${body} } go() { this.m(); } }\n`, path));

/** The same, when `set` declares its `this` another type. */
const afterTypedSet = async (body: string): Promise<string[]> => {
  const set = `set(this: O, a) { ${body} }`;
  return carried(
    await extract(`class O {}\nclass K { m() {} ${set} go() { this.m(); } }\n`, 'src/a.ts'),
  );
};

/** `<owner> <name> <SYMBOL>` of every entry of the name `h` on a class. */
const stored = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.typeFqn.endsWith('#') && m.name === 'h')
    .map((m) => `${short(file, m.typeFqn)} ${m.name} ${short(file, m.fqn)}`);

describe('a call on an ALIAS carries every field the same call on `this` does (522c)', () => {
  it.each([
    ['src/a.ts', false],
    ['src/a.ts', true],
    ['src/a.js', false],
    ['src/a.js', true],
  ])('%s, static: %s', async (path, isStatic) => {
    const isTyped = path.endsWith('.ts');
    const wrap = (code: string): string => inClass(isTyped, code, isStatic);
    const onThis = everyKey(await extract(wrap(`const self = 0;\n${callsOn('this')}`), path));
    const onSelf = everyKey(await extract(wrap(`const self = this;\n${callsOn('self')}`), path));
    expect(onThis.length).toBeGreaterThan(12);
    expect(onSelf).toEqual(onThis);
  });

  it.each(PATHS)('in a function inside, whose own `this` is another (%s)', async (path) => {
    const isTyped = path.endsWith('.ts');
    const onThis = everyKey(
      await extract(inClass(isTyped, `g(() => {${callsOn('this')}});`, false), path),
    );
    const code = `const self = this; g(function () {${callsOn('self')}});`;
    const onSelf = everyKey(await extract(inClass(isTyped, code, false), path));

    expect(onSelf).toEqual(onThis);
  });

  it('an inherited method, in a method of a class inside that extends another', async () => {
    const go = 'const self = this; class D extends E { h() { self.m(); self.f.m(); } }';
    const source = `class B { m() {} } class E { m() {} }\nclass K extends B { go() { ${go} } }\n`;
    expect(carried(await extract(source, 'src/a.ts'))).toEqual(['this.m - K', 'this.f.m - K / f']);
  });
});

/** `<owner> <name> <class>` of every value a JavaScript constructor that runs `body` gives a field. */
async function given(body: string): Promise<string[]> {
  const source = `import { X } from './x.js';\nclass K { constructor(a, g) { ${body} } }\n`;
  const file = await extract(source, 'src/a.js');
  return (file.typeMembers ?? [])
    .filter((m) => m.typeFqn.endsWith('='))
    .map((m) => {
      const held = m.type === undefined ? '?' : [short(file, m.type), ...(m.path ?? [])].join('.');
      return `${short(file, m.typeFqn)} ${m.name} ${held}`;
    });
}

/** What the calls of a TypeScript class with a field `f: X` and two methods carry. */
const typed = async (go: string, other: string): Promise<string[]> =>
  carried(
    await extract(
      `import { X, Y } from './x';\nclass K { f: X; go(a) { ${go} } other() { ${other} } }\n`,
      'src/a.ts',
    ),
  );

describe('a write through an ALIAS is a write on `this` (522c)', () => {
  it.each(PATHS)('overwrites the method, as `this.m = a` does (%s)', async (path) => {
    const refused = ['this.m -'];
    expect([
      await afterSet('this.m = a;', path),
      await afterSet('const self = this; self.m = a;', path),
      await afterSet('const self = this; g(function () { self.m = a; });', path),
      await afterSet('const self = this; [self.m] = a;', path),
      await afterSet('const self = this; self.other = a;', path),
      await afterSet('const self = a; self.m = a;', path),
      await afterSet('const self = this; g(function () { this.m = a; });', path),
      await afterSet('const self = this; self.m = self.m.bind(self);', path),
      await afterSet('const self = this; self.m = this.m.bind(self);', path),
      await afterSet('const self = this; g(function () { self.m = null; });', path),
    ]).toEqual([refused, refused, refused, refused, IS, IS, IS, IS, IS, IS]);
  });

  it.each(PATHS)(
    'what is stored through one, when it is a function, is a member of the class (%s)',
    async (path) => {
      const of = async (body: string): Promise<string[]> =>
        stored(await extract(`class K { constructor(a, g) { ${body} } }\n`, path));
      const want = ['K# h K#h().'];
      expect([
        await of('this.h = function () {};'),
        await of('const self = this; self.h = function () {};'),
        await of('const self = this; g(function () { self.h = function () {}; });'),
      ]).toEqual([want, want, want]);
    },
  );

  it.each(PATHS)('a function inside the constructor runs at any time (%s)', async (path) => {
    const of = async (body: string): Promise<string[]> =>
      carried(await extract(`class K { m() {} constructor(a, g) { ${body} } }\n`, path));
    expect([
      await of('const self = this; g(function () { self.m(); }); self.m = a;'),
      await of('const self = this; this.m(); g(function () { self.m = a; });'),
      await of('const self = this; self.m(); self.m = a;'),
    ]).toEqual([['this.m -'], ['this.m -'], IS]);
  });

  it('in a method whose `this` is declared another type it writes no member of the class', async () => {
    expect([
      await afterTypedSet('this.m = a;'),
      await afterTypedSet('const self = this; self.m = a;'),
      await afterTypedSet('const self = this; this.m = a;'),
    ]).toEqual([IS, IS, IS]);
  });

  it.each(PATHS)('in a static method it writes the class, not an instance (%s)', async (path) => {
    const write = 'const self = this; g(function () { self.m = a; });';
    expect([
      carried(
        await extract(
          `class K { static m() {} static set(a, g) { ${write} } static go() { this.m(); } }\n`,
          path,
        ),
      ),
      carried(
        await extract(
          `class K { m() {} static set(a, g) { ${write} } go() { this.m(); } }\n`,
          path,
        ),
      ),
    ]).toEqual([['this.m - static'], IS]);
  });

  it.each([
    ['src/a.ts', 'X.h = function () {};'],
    ['src/a.ts', 'X.h = a;'],
    ['src/a.ts', "X['h'] = a;"],
    ['src/a.ts', '[X.h] = a;'],
    ['src/a.ts', '({ b: X.h } = a);'],
    ['src/a.ts', 'for (X.h of a) g();'],
    ['src/a.ts', 'X.h += a;'],
    ['src/a.ts', 'X.h++;'],
    ['src/a.ts', 'X.h = null;'],
    ['src/a.ts', 'X.k = function () {}; X.j = a;'],
    ['src/a.js', 'X.h = function () {};'],
    ['src/a.js', 'X.h = a;'],
    ['src/a.js', "X['h'] = a;"],
    ['src/a.js', '[X.h] = a;'],
    ['src/a.js', '({ b: X.h } = a);'],
    ['src/a.js', 'for (X.h of a) g();'],
    ['src/a.js', 'X.h += a;'],
    ['src/a.js', 'X.h++;'],
    ['src/a.js', 'X.h = null;'],
    ['src/a.js', 'X.k = function () {}; X.j = a;'],
    ['src/a.js', 'Object.assign(X, { h: a });'],
    ['src/a.js', 'X[a] = g;'],
  ])('every entry the write leaves is what one on `this` leaves (%s: %s)', async (path, write) => {
    const of = async (held: string, name: string): Promise<unknown> => {
      const body = `super(); const self = ${held}; ${write.replaceAll('X', name)}`;
      const source = `import { B } from './b.js';\nclass K extends B { constructor(a, g) { ${body} } h() {} }\n`;
      return (await extract(source, path)).typeMembers;
    };
    expect(await of('this', 'self')).toEqual(await of('0', 'this'));
  });

  it.each(PATHS)(
    'a call given a function that names `this` may run before a write (%s)',
    async (path) => {
      const of = async (body: string): Promise<ExtractedFile['typeMembers']> =>
        (
          await extract(
            `class K extends B { constructor(g) { super(); ${body} } go() { this.h(); } h() {} }\n`,
            path,
          )
        ).typeMembers?.filter((m) => m.typeFqn.endsWith('#') && m.overwritten === true);
      const onThis = await of('g(() => { this.go(); }); this.h = function () {};');
      const onSelf = await of(
        'const self = this; g(function () { self.go(); }); self.h = function () {};',
      );
      expect(onThis).toHaveLength(1);
      expect(onThis?.[0]?.certain).toBeUndefined();
      expect(onSelf).toEqual(onThis);
    },
  );

  it('JavaScript: the class a field holds, and no write on an object the file does not tell', async () => {
    expect([
      await given('this.f = new X();'),
      await given('const self = this; self.f = new X();'),
      await given('const self = this; g(function () { self.f = new X(); });'),
      await given('const self = this; self.f = a;'),
    ]).toEqual([['K#= f X'], ['K#= f X'], ['K#= f X'], ['K#= f K#.(0)']]);
    expect(await given('const self = a; self.f = new X();')).toEqual(['*= f ?']);
  });

  it('a field of an ALIAS a test narrows is refused, and one another method tests is not', async () => {
    expect([
      await typed('const self = this; self.f.m();', ''),
      await typed('const self = this; if (self.f instanceof Y) self.f.m();', ''),
      await typed('const self = this; self.f.m();', 'if (this.f instanceof Y) return;'),
      await typed(
        'const self = this; if (!(self.f instanceof Y)) return; a(function () { self.f.m(); });',
        '',
      ),
      await typed('const self = this; if (a(self.f)) self.f.m();', ''),
    ]).toEqual([
      ['this.f.m - X'],
      ['this.f.m -'],
      ['this.f.m - X'],
      // BMO-270: a function starts with no test of a property (TypeScript), so the callback's call holds none.
      ['this.f.m - X'],
      ['this.f.m -'],
    ]);
  });
});

/** `<names> <receiverObject>[ own][ local]` of every call of `m`. */
const placed = (file: ExtractedFile): string[] =>
  callsOf(file)
    .filter((s) => s.nameParts.at(-1) === 'm')
    .map((s) =>
      [
        s.nameParts.join('.'),
        short(file, s.receiverObject),
        ...(s.receiverStatic === true ? ['own'] : []),
        ...(s.boundLocally === true ? ['local'] : []),
      ].join(' '),
    );

/** `<owner>[ own] <name> <SYMBOL or ?>` of every name code writes, the FIELD VALUES apart. */
const places = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => !m.typeFqn.endsWith('='))
    .map((m) => {
      const own = m.static ? ' own' : '';
      return `${short(file, m.typeFqn)}${own} ${m.name} ${short(file, m.fqn ?? '?')}`;
    });

describe('an ALIAS in a function that is stored on an object or a prototype (522c)', () => {
  const inside = 'const self = this; g(function () { self.m(); });';
  const APP = 'const app = {};\napp.m = function () {};\n';
  const F = 'function F() {}\nF.prototype.m = function () {};\n';

  it.each(PATHS)('its calls are read on that object (%s)', async (path) => {
    expect([
      placed(await extract(`${APP}app.go = function (g) { ${inside} };\n`, path)),
      placed(await extract(`${F}F.prototype.go = function (g) { ${inside} };\n`, path)),
    ]).toEqual([['this.m app. own'], ['this.m F().']]);
  });

  it.each(PATHS)('its writes are writes on that object (%s)', async (path) => {
    const store = 'const self = this; g(function () { self.h = function () {}; });';
    expect([
      places(await extract(`${F}F.prototype.go = function (g) { ${store} };\n`, path)).filter(
        (entry) => / h /.test(entry),
      ),
      places(
        await extract(`${APP}app.go = function (g) { const self = this; self.m = g; };\n`, path),
      ).filter((entry) => / m /.test(entry)),
    ]).toEqual([['F(). h F.prototype.h().'], ['app. own m ?']]);
  });
});

describe('what a variable is given, where the file hides it (522c)', () => {
  it('a `with` may read any name elsewhere', async () => {
    const source = inGo('const self = this; with (a) { g(); } self.m();');
    expect(carried(await extract(source, 'src/a.js'))).toEqual(NOT);
    const elsewhere = `${inGo('const self = this; self.m();')}function h(a) { with (a) { g(); } }\n`;
    expect(carried(await extract(elsewhere, 'src/a.js'))).toEqual(IS);
  });

  const K = inGo('const self = this; self.m();');
  it.each([
    // The grammar misreads each of these; tsc reads the first two.
    [
      'a type the grammar misreads, in the method',
      'src/a.ts',
      "class K { m() {} async go(a) { const self = this; await a<typeof import('./x')>(); self.m(); } }\n",
      IS,
    ],
    [
      'a type the grammar misreads, elsewhere in the file',
      'src/a.ts',
      `interface G {\n  a: string\n  <T extends string>(key: T): string\n}\n${K}`,
      IS,
    ],
    ['a broken function elsewhere', 'src/a.js', `${K}function h( { return 1; }\n`, IS],
    ['a broken part with no name of it', 'src/a.js', inGo('let self = this; a b; self.m();'), IS],
    [
      'a broken part that holds its name',
      'src/a.js',
      inGo('const self = this; g(a, b self c); self.m();'),
      NOT,
    ],
    [
      'a broken part that names it',
      'src/a.js',
      inGo('let self = this; a ? self = a; self.m();'),
      NOT,
    ],
    [
      'a brace in a broken part of the method',
      'src/a.ts',
      inGo('const self = this; a({ ; self.m();'),
      NOT,
    ],
    ['a bracket the method lacks', 'src/a.ts', inGo('const self = this; a(; self.m();'), IS],
    [
      'a brace the method lacks',
      'src/a.ts',
      'class K { m() {} go(a, g) { const self = this; if (a) { g(); self.m(); } }\n',
      NOT,
    ],
    ['a broken function', 'src/a.js', inGo('const self = this; function () ; self.m();'), NOT],
    ['a broken class', 'src/a.js', inGo('const self = this; class ; self.m();'), NOT],
  ] as const)('%s', async (_what, path, source, want) => {
    const file = await damaged(source, path);
    expect(file.syntaxError).toBeDefined();
    expect(carried(file)).toEqual(want);
  });
});
