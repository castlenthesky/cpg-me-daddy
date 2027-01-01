// RefSite kind `reference` (loop 13 decision 596; C-EXTRACT): a name the source evaluates as a value
// and does not call. In each source `«` stands just before a name that is such a use and is taken out
// before the parse; the sites of kind `reference` are then exactly the marked names. The marks are
// written by hand from ECMA-262, the JSX specification, the TypeScript handbook (what a type erases)
// and the Python reference, never from a run.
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

const MARK = '«';

async function extract(path: string, lines: readonly string[]): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const source = lines.join('\n').replaceAll(MARK, '');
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

/** `<line>:<column> <name>` of each mark. */
const marked = (lines: readonly string[]): string[] =>
  lines.flatMap((line, row) =>
    line
      .split(MARK)
      .slice(1)
      .map((rest, i) => {
        const column = line
          .split(MARK)
          .slice(0, i + 1)
          .join('').length;
        return `${String(row + 1)}:${String(column)} ${/^[#\w$]+/.exec(rest)?.[0] ?? '?'}`;
      }),
  );

const usesOf = (file: ExtractedFile): RefSite[] =>
  file.refSites
    .filter((s) => s.kind === 'reference')
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column);
const rowOf = (s: RefSite): string =>
  `${String(s.position.row + 1)}:${String(s.position.column)} ${s.nameParts.at(-1) ?? '?'}`;

/** The file, the names its sites of kind `reference` are at, and the marked names. */
async function read(path: string, lines: readonly string[]) {
  const file = await extract(path, lines);
  return { file, got: usesOf(file).map(rowOf), want: marked(lines) };
}

/** All that the calls of `run` in the file and the uses of it are told, but where each stands. */
async function toldOf(path: string, lines: readonly string[]) {
  const file = await extract(path, lines);
  const of = (wanted: string) =>
    file.refSites
      .filter((s) => s.kind === wanted && s.nameParts.at(-1) === 'run')
      // Each has a CALL of its own for its object, `make()`, so that id`s ordinal is left out.
      .map(({ id: _id, nodeId: _nodeId, kind: _kind, position: _position, ...told }) =>
        told.receiverCall === undefined
          ? told
          : { ...told, receiverCall: told.receiverCall.replace(/\d+$/, '') },
      );
  return [of('call'), of('reference')];
}

describe('TypeScript: the names read as values', () => {
  it('a name read, a member read, and the object of each member access', async () => {
    const { got, want } = await read('m.ts', [
      "import { f, g, o } from './lib';",
      '«f; [«f, «g]; ({ a: «f, «g, [«o.«k]: 1, m() {} });',
      '«o.«a; «o.«a.«b; «o.call(); «o.«a.call(«f); «o?.«a;',
      '«f ? «g : «o; «f && «g; «f === «g; !«f; typeof «f; void «f;',
      '`${«f}`; («f as any)!; [...«g]; «o[«f];',
      'throw «f;',
    ]);
    expect(got).toEqual(want);
  });

  it('a callee is a call`s, a name written, declared, erased or exported is no read', async () => {
    const { got, want } = await read('m.ts', [
      "import d, { f, g, o as p } from './lib';",
      "import type { T } from './types';",
      'f(); new g(); p`x`; (f)(); f?.(); f<T>();',
      'let v: T = 1 as T; v = 2; «v;',
      'const w = «f satisfies T, x: typeof g = «g;',
      'interface I { f: T; g(f: T): T } type U = typeof f | keyof I;',
      'enum E { f, h = 1 } class C { f = 1; g?: T; static h() {} }',
      'export { f, g as h };',
      'export { a } from "./other";',
      'lab: for (;;) { continue lab; }',
      'for (const k in «p) {} for (const e of «g) {}',
      '«p.f = «g; «p[«f] = 1; «p.f += 1;',
      'const { f: q, k = «g } = «p;',
    ]);
    expect(got).toEqual(want);
  });

  it('a pattern writes its names, a loop its variable, and a type guard names a parameter', async () => {
    const { got, want } = await read('m.ts', [
      "import { f, g, o } from './lib';",
      'let a: any, b: any, c: any;',
      '[a, b = «f] = «g; ({ a, b: c, c = «f, ...b } = «o); ({ a: «o.k } = «g); [«o[«f], ...a] = «g;',
      'for (a of «f) {} for (b in «g) {} for (const [x, y = «f] of «g) {} for (let i = «f; ; ) {}',
      'function is(x: unknown): x is typeof f { return !!g(); }',
      'function sure(x: unknown): asserts x is typeof f {}',
      'try {} catch ({ message }) {}',
      'import q = require("./lib"); import r = «o.«f;',
      'declare const z: typeof f; declare function h(f: any): void;',
      'let t: o.a.T, u: typeof o.a.b; namespace o.n {} export namespace o.a.m {}',
      'class A extends g { @f() m = «f; [«f] = 1; get p() { return «g; } }',
      'export default class extends g {}',
    ]);
    expect(got).toEqual(want);
  });

  // Loop 13 decision 628: what stands in the parentheses is called, `(0, o.f)()` too, so only `o` of it is read.
  it('a callee that chooses is no CALL, so each name in it is read', async () => {
    const { got, want } = await read('m.ts', [
      "import { f, g, o } from './lib';",
      '(«f || «g)(); («o ? «f : «g)(); «o[«f](); (0, «o.f)(); («g, f)();',
    ]);
    expect(got).toEqual(want);
  });

  it('what is deleted, stepped or given by a loop is no read, its object is', async () => {
    const { got, want } = await read('m.ts', [
      "import { g, o } from './lib';",
      'delete «o.a; «o.a++; --«o.b; for («o.a of «g) {} for («o.b in «g) {}',
    ]);
    expect(got).toEqual(want);
  });

  it('a written name is no read, whatever stands around it and whoever has its name', async () => {
    // Each name written here is that of a function of the file too, so a read of it would be a site.
    const { got, want } = await read('m.ts', [
      "import { o } from './lib';",
      'function a() {} function b() {}',
      'let v: any; (v as any) = 1; v! = 1; (<any>v) = 1; (v satisfies any) = 1;',
      'new (o)(); (o)(); (o as any)();',
      '(«o.a as any) = 1; «o.a! = 1; (<any>«o.a) = 1; (/* c */ «o.a)++;',
      'on((a: any) => 1); on(b => 1); on(function a() {}); on(class b {});',
      'try {} catch (a) {} on(({ a, x: b = 1 }: any, ...c: any[]) => 1);',
    ]);
    expect(got).toEqual(want);
  });

  it('a function or a class written in a parameter default is read into, as in a body', async () => {
    const { got, want } = await read('m.ts', [
      "import { f } from './lib';",
      'function h() {}',
      'export function a(x = (h: any) => «h, y = { m(h: any) { return «h; }, n: «f }) {}',
      'export function b(x = class { m(h: any) { return «h; } }, y = function (h: any) { return «h; }) {}',
      'export function c(x: typeof h, y: typeof h = «f as typeof h, z = o<typeof h>()) {}',
    ]);
    expect(got).toEqual(want);
  });

  it('a private member, a body that is the name, and what a decorator is given', async () => {
    const { got, want } = await read('m.ts', [
      "import { d, f, o } from './lib';",
      'class A { #run() {} #cb = () => {}; go() { on(this.«#run, this.«#cb); this.#run(); } }',
      'export const get = () => «f; on(() => «o.«f);',
      '@d({ providers: [«f] }) class B {}',
      '@«o.tag class C { @«o.«a.tag(«f) m() {} }',
    ]);
    expect(got).toEqual(want);
  });

  it('`export =` and `export default` of a name evaluate it', async () => {
    const forms = [
      await read('m.cts', ['function f() {}', 'export = «f;']),
      await read('m.ts', ['function f() {}', 'export default «f;']),
    ];
    expect(forms.map(({ got }) => got)).toEqual(forms.map(({ want }) => want));
  });

  it('a name bound to a parameter or a local variable names no function: no site', async () => {
    const { got, want } = await read('m.ts', [
      "import { f } from './lib';",
      'export function outer(cb: any, { k }: any) {',
      '  const local = 1;',
      '  let held = «f;',
      '  use(cb, k, local, held, «f, cb.«name, local.«a);',
      '  for (const e of cb) use(e);',
      '  try {} catch (err) { use(err); }',
      '  return (x: any) => x;',
      '}',
    ]);
    expect(got).toEqual(want);
  });

  it('a local name that is a class`s or a variable`s here, and no function`s, is no site', async () => {
    const script = [
      'class Box { size = 1; }',
      'const width = 1;',
      'let depth;',
      'function f(Box, size, width) { const depth = 2; use(Box, size, width, depth); }',
    ];
    const typed = [
      'interface Shape {}',
      'enum Hue { Red }',
      'type Id = string;',
      'namespace Ns {}',
    ];
    const forms = [
      await read('m.js', script),
      await read('m.ts', script),
      await read('m.ts', [
        ...typed,
        'function f(Shape, Hue, Red, Id, Ns) { use(Shape, Hue, Red, Id, Ns); }',
      ]),
      await read('m.py', [
        'class Box:',
        '    size = 1',
        'width = 1',
        'def f(Box, size, width):',
        '    return [Box, size, width]',
      ]),
    ];
    expect(forms.map(({ got }) => got)).toEqual([[], [], [], []]);
  });

  it('a local name that is a function`s here is a site, linked or not', async () => {
    const { file, got, want } = await read('m.ts', [
      'export function outer(cb: any) {',
      '  function inner() {}',
      '  function twice() {} twice = cb;',
      '  use(«inner, «twice);',
      '}',
    ]);
    expect(got).toEqual(want);
    const [inner, twice] = usesOf(file);
    expect(inner?.localFunction).toBe('`m.ts`/outer().inner().');
    // Written after its declaration, it holds what the source does not tell.
    expect(twice?.localFunction).toBeUndefined();
  });

  it('JSX: an opening and a self-closing tag that names a component', async () => {
    const { got, want } = await read('v.tsx', [
      "import { Row, ns, f } from './rows';",
      'export const v = <div onClick={«f}><«Row a="f">f</Row><«ns.«Cell {...«f} /><></></div>;',
      // A member names a component whatever its case; only a lone lower-case name is an element.
      'export const w = <«ns.«Cell>f<«ns.«row /></ns.Cell>;',
    ]);
    expect(got).toEqual(want);
  });

  it('a parameter default of a nested function and of an argument is a use in it', async () => {
    const { file, got, want } = await read('m.ts', [
      "import { f, g } from './lib';",
      'export function outer() {',
      '  function inner(cb = «f) {}',
      '  const local = (cb = «g) => cb;',
      '}',
      'on((cb = «f) => cb);',
    ]);
    expect(got).toEqual(want);
    expect(usesOf(file).map((s) => s.nodeId.replace('file:m.ts:', ''))).toEqual([
      'METHOD:outer.inner',
      'METHOD:outer.local',
      'METHOD:on()',
    ]);
  });

  it('a parameter default of a declared function is a use in it, and what it calls is none', async () => {
    const { file, got, want } = await read('m.ts', [
      "import { f, g } from './lib';",
      'export function a(x = «f, { k = «g }: any = {}) {}',
      'export const b = (x = f(«g)) => x;',
      'export default function (x = «f) {}',
      'export class C { constructor(x = «f) {} static m(x = [«g]) {} }',
    ]);
    expect(got).toEqual(want);
    expect(file.refSites.filter((s) => s.kind === 'call').map((s) => s.id)).toEqual([
      'file:m.ts:CALL:b:0',
    ]);
    expect(usesOf(file).map((s) => s.nodeId.replace('file:m.ts:', ''))).toEqual([
      'METHOD:a',
      'METHOD:a',
      'METHOD:b',
      'METHOD:default',
      'METHOD:C.constructor',
      'METHOD:C.m',
    ]);
  });
});

// The name a function binds is read by nothing, where the file has a function of that name too: the one parameter
// of an arrow without parentheses, a parameter in a list, a function expression's own name.
describe.each(['m.ts', 'm.js'])(
  'the names an inline function declares are no uses (%s)',
  (path) => {
    it('of an object, an argument, a value returned', async () => {
      const { got, want } = await read(path, [
        'export function x() {}',
        'export const o = { a: x => «x, b: (x) => «x, c: function x() {}, d(x) {}, e: async x => «x };',
        'on(x => «x); on(function x(y = «x) {}); on((x, { y: z = «x }) => 1);',
        'export function g() { return x => «x; }',
        'export function h() { return function x() {}; }',
      ]);
      expect(got).toEqual(want);
    });
  },
);

describe('JavaScript: the names read as values', () => {
  it('module.exports takes values; a prototype method and this.m are read', async () => {
    const { got, want } = await read('m.js', [
      "const { f } = require('./lib');",
      'function g() {}',
      '«module.exports = { «f, g: «g };',
      'function K() { this.cb = this.«run; }',
      '«K.«prototype.run = «g;',
      '«K.«prototype.«run.call(«f);',
    ]);
    expect(got).toEqual(want);
  });
});

describe('JavaScript: its own grammar', () => {
  it('a parameter default, a field and a pattern are read as in TypeScript', async () => {
    const { file, got, want } = await read('m.js', [
      "import { f, g, o } from './lib.js';",
      'export function a(x = «f, { k = «g, j: [i = «f] } = {}, ...rest) { on(x, k, i, rest); }',
      'export class C { h = «f; static s = «g; #p = «f; m(cb = «g) { on(this.«#p); } }',
      'export const b = (cb) => cb; export const c = cb => «f;',
      'try { on(); } catch (e) { on(e); }',
      'let v; [v = «f] = «g; delete «o.a; for («o.a of «g) {}',
    ]);
    expect(got).toEqual(want);
    expect(usesOf(file).map((s) => s.nodeId.replace('file:m.js:', ''))).toEqual([
      ...Array<string>(3).fill('METHOD:a'),
      ...Array<string>(3).fill('MODULE:$root'),
      'METHOD:C.m',
      'METHOD:C.m',
      'METHOD:c',
      ...Array<string>(5).fill('MODULE:$root'),
    ]);
  });

  it('JSX in a .jsx file', async () => {
    const { got, want } = await read('v.jsx', [
      "import { Row, ns, f } from './rows.jsx';",
      'export const V = () => <«Row a={«Row}>x<div on={«f} /><«ns.«cell></ns.cell></Row>;',
    ]);
    expect(got).toEqual(want);
  });
});

describe('Python: the names read as values', () => {
  it('each expression that evaluates a name', async () => {
    const { got, want } = await read('m.py', [
      'import lib',
      'from lib import f, g, o',
      'print(«f, key=«g, *«o, **«o)',
      '[«f, («g, 1)]; {«f: «g}; {«f}',
      '«o.«a; «o.«a.«b; «o.call(); «o[«f]',
      '«f if «g else «o; «f and not «g; «f is «g; «f < «g',
      'x = «f; x += «g; «o.x = «f; «o[0] = «g',
      'f"{«f}"; [«f for _ in «g if «o]',
      'assert «f, «g',
      'with «o as h: pass',
      'del «o.x',
    ]);
    expect(got).toEqual(want);
  });

  it('a callee, a decorator, a declared or annotated name is no read', async () => {
    const { got, want } = await read('m.py', [
      'from lib import f, g, T',
      'f(); g()()',
      '@f',
      'def d(a: T, b: T = 1) -> T: ...',
      '@g()',
      'class C(T, metaclass=«f): ...',
      'v: T = 1',
      'global_name: T',
      'import g as h',
      'for i in «f: pass',
      'for i, (j, *k) in «f: pass',
      'print(sep="")',
    ]);
    expect(got).toEqual(want);
  });

  it('a decorator`s arguments and object, a lambda`s body, and no variable of a comprehension', async () => {
    const { file, got, want } = await read('m.py', [
      'from lib import f, g, o',
      '@g(«f, key=«o.«a)',
      '@«o.tag',
      'def d():',
      '    return lambda: «f',
      '[x for x in «f]; {x: y for x, y in «g}; (x.«a for x in «f)',
      '(«f or «g)(); «o[«f]()',
    ]);
    expect(got).toEqual(want);
    expect(usesOf(file)[4]?.nodeId).toMatch(/^file:m\.py:METHOD:d\b/);
  });

  it('a written name is no read, whatever stands around it and whoever has its name', async () => {
    // Each name written here is that of a function of the file too, so a read of it would be a site.
    const { got, want } = await read('m.py', [
      'from lib import f, o',
      'def a(): ...',
      'def b(): ...',
      'with «o as [a, *b]: pass',
      'with «o as (a), «o as (a, b): pass',
      'del [a]',
      'del (a), «o.x',
      '(a) = «f',
      '[a, *b] = «f',
      'for (a), [b] in «f: pass',
      '[1 for a in «f]; {1 for a, b in «f}; {1: 2 for [a] in «f}; use(1 for (a) in «f for b in «f)',
      'lambda a, *b: 1; lambda *, a=«f, **b: 1',
    ]);
    expect(got).toEqual(want);
  });

  it('what a call in an annotation is given is read, the types are not', async () => {
    const { got, want } = await read('m.py', [
      'from lib import f, o, Annotated, Depends, T',
      'def d(a: Annotated[T, Depends(«f)], b: o.T = 1) -> T: ...',
      'v: Annotated[T, Depends(«o.«a)] = 1',
    ]);
    expect(got).toEqual(want);
  });

  it('a target, a deleted or global name and a capture are written, not read', async () => {
    const { got, want } = await read('m.py', [
      'from lib import f, g, o',
      'a, (b, *c) = «f',
      '[a, b] = «g; «o.x, «o[«f] = «g',
      'for «o.x in «f: pass',
      'if (n := «f): pass',
      'del a, b',
      'try: pass',
      'except «g as e: pass',
      'with «o as (h, i), «o as «o.x: pass',
      'match «o:',
      '    case [a, b]: pass',
      // 2026-12-22 (owner request): a class pattern's class is evaluated, a read; v and w are captures.
      '    case «g(k=v) as w if «f: pass',
      // A dotted class stays unread (known limit): its parts would read as bare names.
      '    case o.T(): pass',
      'def reset():',
      '    global a',
      '    a = «f',
      'type A = f',
      '[1 for x in «f]',
    ]);
    expect(got).toEqual(want);
  });

  it('a parameter default is a use where the def is; a local name is none', async () => {
    const { file, got, want } = await read('m.py', [
      'from lib import f',
      'def outer(cb=«f):',
      '    local = 1',
      '    def inner(x=«f): return x',
      '    use(cb, local, «inner, lambda y: y)',
      '    return «inner',
      'class P:',
      '    def m(self, cb=«f): ...',
    ]);
    expect(got).toEqual(want);
    expect(usesOf(file).map((s) => s.nodeId.replace('file:m.py:', ''))).toEqual([
      'MODULE:$root',
      'METHOD:outer',
      'METHOD:outer',
      'METHOD:outer',
      // A def in a class body is run by it, and the class body by the module.
      'MODULE:$root',
    ]);
  });
});

describe('a use`s site', () => {
  it('has an id of its own, its enclosing METHOD or MODULE, and its scope', async () => {
    const file = await extract('m.ts', [
      "import { f } from './lib';",
      '[f, f];',
      'export function a() { return f; }',
      'export class C { m() { return this.n; } n() {} }',
    ]);
    expect(
      usesOf(file).map((s) => [s.id, s.nodeId, s.filePath, s.scope, s.position, s.nameParts]),
    ).toEqual([
      [
        'file:m.ts:MODULE:$root#use1:1',
        'file:m.ts:MODULE:$root',
        'm.ts',
        '$root',
        { row: 1, column: 1 },
        ['f'],
      ],
      [
        'file:m.ts:MODULE:$root#use1:4',
        'file:m.ts:MODULE:$root',
        'm.ts',
        '$root',
        { row: 1, column: 4 },
        ['f'],
      ],
      [
        'file:m.ts:METHOD:a#use2:29',
        'file:m.ts:METHOD:a',
        'm.ts',
        'file:m.ts:METHOD:a',
        { row: 2, column: 29 },
        ['f'],
      ],
      [
        'file:m.ts:METHOD:C.m#use3:35',
        'file:m.ts:METHOD:C.m',
        'm.ts',
        'file:m.ts:METHOD:C.m',
        { row: 3, column: 35 },
        ['this', 'n'],
      ],
    ]);
  });

  it('is told all that a call at its place is told', async () => {
    const box = 'class Box { run() {} }';
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ['a.ts', ['class A { run() {} go(o: A) { this.run(); use(this.run); } }']],
      ['b.ts', ['class A { run() {} }', 'function go(o: A) { o.run(); use(o.run); }']],
      ['c.ts', ['class A { static run() {} }', 'A.run(); use(A.run);']],
      ['d.js', ['class A { run() {} }', 'const o = new A();', 'o.run(); use(o.run);']],
      ['e.js', ['const o = { run() {} };', 'o.run(); use(o.run);']],
      ['f.py', ['class A:', '    def run(self): ...', 'def go(o: A):', '    o.run(); use(o.run)']],
      // What a field, a call, a built-in type, a base class, another name for `this` and a function tell.
      ['g.ts', [box, 'class P { box: Box; go() { this.box.run(); use(this.box.run); } }']],
      [
        'h.ts',
        [box, 'function make(): Box { return new Box(); }', 'make().run(); use(make().run);'],
      ],
      ['i.ts', ['function go(xs: string[]) { xs.run(); use(xs.run); }']],
      ['j.ts', [box, 'class P extends Box { go() { this.run(); use(this.run); } }']],
      ['k.ts', [box, 'class P extends Box { go() { super.run(); use(super.run); } }']],
      ['l.ts', ['class A { run() {} go() { const me = this; me.run(); use(me.run); } }']],
      ['m.ts', ['function go() { function run() {} run(); use(run); }']],
      [
        'n.js',
        [
          'function K() {}',
          'K.prototype.run = function () {};',
          'const k = new K();',
          'k.run(); use(k.run);',
        ],
      ],
      [
        'o.py',
        [
          'class A:',
          '    def run(self): ...',
          '    def go(self):',
          '        self.run(); use(self.run)',
        ],
      ],
      ['p.py', ['def go():', '    def run(): ...', '    run(); use(run)']],
    ];
    const got = await Promise.all(cases.map(([path, lines]) => toldOf(path, lines)));
    for (const [calls, uses] of got) expect(uses).toEqual(calls);
    // Every case tells the one call something of `run`, so none passes on two empty answers.
    const plain = new Set(['filePath', 'scope', 'nameParts']);
    expect(
      got.map(([calls]) => [
        calls?.length,
        Object.keys(calls?.[0] ?? {}).some((key) => !plain.has(key)),
      ]),
    ).toEqual(cases.map(() => [1, true]));
  });
});

/** Each `type` site: its place, its holder, then its `fromLabel` and carrier when it has them. */
const typeSites = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.kind === 'type')
    .map(
      (s) =>
        `${rowOf(s)} ${s.nodeId}${s.fromLabel === undefined ? '' : ` ${s.fromLabel}`}${s.builtin === undefined ? '' : ` ${s.builtin}`}`,
    )
    .toSorted();

// 2026-12-22 (owner request: a class named as a type is used): RefSite kind `type`, one per name an
// annotation or a type alias writes, through subscripts, unions and dotted names, never in a string.
// Its holder (`nodeId`) is the def whose signature writes it, else the METHOD whose body does, else the
// class whose body does (`fromLabel` TYPE_DECL), else the MODULE. A name whose lookup certainly reaches
// the builtins is no site; one a star import may bind is.
describe('Python: a name written as a type is a `type` site', () => {
  const F = 'file:m.py:METHOD:f';
  const MOD = 'file:m.py:MODULE:$root MODULE';

  it('signatures, bodies, class fields, module variables and a type alias', async () => {
    const lines = [
      'from typing import Optional',
      'import lib',
      'class Box: ...',
      'def f(a: «Box, b: list[«Lid] = [], *args: int) -> «Optional[lib.«Lid]: ...',
      'x: «Box | None = Box()',
      'class H:',
      '    lid: «Lid',
      '    def m(self, o: «H) -> "Box":',
      '        y: «Lid = o.lid',
      'type P = tuple[«Box, int]',
      'def g(c=Box, d: "Lid" = None): ...',
    ];
    const file = await extract('m.py', lines);
    const holders = [F, F, F, F, MOD, 'file:m.py:TYPE_DECL:H TYPE_DECL'];
    const M = 'file:m.py:METHOD:H.m';
    expect(typeSites(file)).toEqual(
      [
        ...marked(lines)
          .slice(0, 6)
          .map((at, i) => `${at} ${holders[i] ?? '?'}`),
        `${marked(lines)[6] ?? '?'} ${M}`,
        `${marked(lines)[7] ?? '?'} ${M}`,
        `${marked(lines)[8] ?? '?'} ${MOD}`,
      ].toSorted(),
    );
    // A type site is no value read: none of these names is a `reference` site (`o.lid` and a
    // default are).
    expect(usesOf(file).map(rowOf)).toEqual(['9:19 lid', '11:8 Box']);
  });

  it('a decorated def and a def nested in a function: once each, from the def, bound where it stands', async () => {
    const lines = [
      'class Box: ...',
      '@dec',
      'def k(a: «Box): ...',
      'def outer():',
      '    class Box: ...',
      '    def inner(a: «Box) -> «Lid: ...',
      '    return inner',
    ];
    const file = await extract('m.py', lines);
    const [k, inner, lid] = marked(lines);
    expect(typeSites(file)).toEqual(
      [
        `${k ?? '?'} file:m.py:METHOD:k`,
        `${inner ?? '?'} file:m.py:METHOD:outer.inner`,
        `${lid ?? '?'} file:m.py:METHOD:outer.inner`,
      ].toSorted(),
    );
    // inner's annotation is read in outer, where outer's own Box binds it.
    const scopes = file.refSites
      .filter((s) => s.kind === 'type')
      .map((s) => [s.nameParts[0], s.scope, s.boundLocally]);
    expect(scopes).toContainEqual(['Box', 'file:m.py:METHOD:outer', true]);
  });

  it('an annotated write in a class body that declares no field is from its class', async () => {
    const lines = ['class H:', '    o.attr: «Lid = 1'];
    const file = await extract('m.py', lines);
    expect(typeSites(file)).toEqual([`${marked(lines)[0] ?? '?'} file:m.py:TYPE_DECL:H TYPE_DECL`]);
  });

  it('a builtin is no site, unless the file binds its name; nothing in a call is', async () => {
    const lines = [
      'from typing import Annotated',
      'class list: ...',
      'def h(a: «list, b: int, c: «Annotated[int, f(Box)], d: foo(Box)): ...',
    ];
    const file = await extract('m.py', lines);
    expect(typeSites(file)).toEqual(
      marked(lines)
        .map((at) => `${at} file:m.py:METHOD:h`)
        .toSorted(),
    );
  });

  it('a type alias in a class body is the class one', async () => {
    const lines = ['class H:', '    type T = list[«Box]'];
    const file = await extract('m.py', lines);
    expect(typeSites(file)).toEqual([`${marked(lines)[0] ?? '?'} file:m.py:TYPE_DECL:H TYPE_DECL`]);
  });

  // PEP 695: the parameters of a def or an alias are bound in a scope of their own around it, before the
  // file's names. Checked under CPython 3.12: `__annotations__`, and the alias's `__value__`.
  it('a name that a def`s or an alias`s own type parameters bind is no type of the file', async () => {
    const lines = [
      'class T: ...',
      'def own[T](x: T, *more: list[T]) -> dict[T, «Box]: ...',
      'def held[T: int, *U](x: T, *y: *U) -> «Box: ...',
      'def spec[**P](*a: P.args, **k: P.kwargs) -> «T: ...',
      'def dotted[T](x: lib.«T, y: T) -> T: ...',
      '@dec',
      'def told[T](x: T) -> «Box: ...',
      'type L[T] = list[T | «Box]',
      'type M = dict[str, «T]',
      'async def later[T](x: T) -> «Box: ...',
      // The def's own parameters alone: the class's U is a site as before, `boundLocally` (decision 350d).
      'class Two[U]:',
      '    def m[T](self, x: T, y: «U) -> «Box: ...',
      'class Tree: ...',
      'def near[T](x: «Tree) -> T: ...',
      'def plain(x: «T) -> «Box: ...',
    ];
    const file = await extract('m.py', lines);
    expect(file.refSites.filter((s) => s.kind === 'type').map(rowOf)).toEqual(marked(lines));
  });

  // CPython evaluates both before the scope of the parameters: `f.__defaults__[0]` is the file's T.
  it('a default and a decorator of a def with type parameters read the file`s names', async () => {
    const { got, want } = await read('m.py', [
      'class T: ...',
      'def dec(x): return lambda f: f',
      '@dec(«T)',
      'def f[T](x=«T, *, y: T = «T) -> T: ...',
    ]);
    expect(got.filter((name) => name.endsWith(' T'))).toEqual(want);
  });

  it('a builtin a star import may hide is a site, carrying its carrier', async () => {
    const file = await extract('m.py', ['from lib import *', 'def h(a: list, b: int): ...']);
    expect(typeSites(file)).toEqual(
      ['2:9 list file:m.py:METHOD:h wildcard', '2:18 int file:m.py:METHOD:h wildcard'].toSorted(),
    );
  });
});
