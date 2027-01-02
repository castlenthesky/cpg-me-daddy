// BMO-272 (controller decision 530): `this.F.m()` where the constructor keeps a parameter, `this.F = p`, end to
// end through createEngine, the memory store and the resolvers. Each workspace is a program, and the answer
// beside its name is every `m` the program's call of `m` may run, worked out from ECMA-262 (13.3.5.1 `new`,
// 13.3.7.1 and 15.7.14 `super`, 16.2 modules) and decision 530; each was also checked by running the program.
// `?` is a call that stays unlinked, since the workspace does not show every construction; ` ; ` stands
// between two calls of `m`.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

type Files = Readonly<Record<string, string>>;

/** The files a program has when it does not say otherwise; c.js when one of its files imports it. */
const ES: Files = {
  'package.json': '{ "type": "module" }',
  'objs.js': `
export const one = { m() { hit('one.m'); }, n() { hit('one.n'); } };
export const two = { m() { hit('two.m'); } };`,
  'c.js': `
export class C {
  constructor(r) { this.r = r; }
  go() { this.r.m(); }
}`,
};
const COMMONJS: Files = {
  'package.json': '{ "name": "x" }',
  'objs.js': `
const two = { m() { hit('two.m'); } };
const one = { m() { hit('one.m'); } };
module.exports = { one, two };`,
};

/** `### <name> | <answer>` and, per file, `--- <path>` and its lines. */
function programsOf(text: string, given: Files): (readonly [string, string, Files])[] {
  return text
    .split(/^### /m)
    .slice(1)
    .map((block) => {
      const [head = '', ...files] = block.split(/^--- /m);
      const [name = '', want = ''] = head.trim().split(' | ');
      const own = files.map((file) => {
        const end = file.indexOf('\n');
        return [file.slice(0, end), file.slice(end + 1)] as const;
      });
      const { 'c.js': c = '', ...rest } = given;
      const isUsed = c !== '' && /'\.\/c\.js'/.test(block);
      return [name, want, { ...rest, ...(isUsed && { 'c.js': c }), ...Object.fromEntries(own) }];
    });
}

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Files) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-constructors-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, text]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  return memory.readAll();
}

/** What each call of a name `m` may run, less the file: `one.m+two.m`, or `?`. */
async function runsOf(files: Files): Promise<string> {
  const { nodes, edges } = await graphOf(files);
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || n.data?.['callee_name'] !== 'm' || loc.state !== 'present')
        return [];
      const { filePath, range } = loc.value;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => e.target.replace(/^`.*`\/|\(\)\.$/g, ''))
        .toSorted();
      const place = [range.startRow, range.startColumn].map((at) => String(at).padStart(5, '0'));
      return [{ at: [filePath, ...place].join(':'), text: runs.join('+') || '?' }];
    })
    .toSorted((a, b) => (a.at < b.at ? -1 : 1))
    .map(({ text }) => text)
    .join(' ; ');
}

/** Why the call of `m` has no link, then each link's target and confidence. */
async function saidOf(main: string): Promise<unknown> {
  const { nodes, edges } = await graphOf({ ...ES, 'main.js': main });
  const call = nodes.find((n) => n.type === 'CALL' && n.data?.['callee_name'] === 'm');
  const links = edges
    .filter((e) => e.type === 'CALLS' && e.source === call?.id)
    .map((e) => [e.target, e.data?.['confidence']]);
  const why = [call?.data?.['resolution_status'], call?.data?.['resolution_reason']];
  return [...why.filter((part) => part !== undefined), ...links];
}

it('says how sure each link is, and why a call has none (510, 530b)', async () => {
  const imports = "import { C } from './c.js'; import { one, two } from './objs.js';";
  const [one, two] = ['`objs.js`/one.m().', '`objs.js`/two.m().'];
  expect(await saidOf(`${imports} new C(one);`)).toEqual([[one, 0.8]]);
  const both = await saidOf(`${imports} new C(one); new C(two);`);
  expect(both).toEqual([
    [one, 0.5],
    [two, 0.5],
  ]);
  expect(await saidOf(`${imports} new C(one); new C(q());`)).toEqual([
    'unresolved',
    'receiver-unknown',
  ]);
});

describe('what every `new` gives (530b)', () => {
  it.each(
    programsOf(
      `
### one value | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### two values | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new C(two).go();
### an untold value beside | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new C(globalThis.x ?? two).go();
### null beside | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go(); new C(null); new C();
### the second parameter | two.m
--- c.js
export class C { constructor(a, b) { this.a = a; this.b = b; } go() { this.b.m(); } }
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one, two).go();
### a spread at the place | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new C(...[two]).go();
### a spread after it | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new C(two, ...[1, 2]).go();
### an instance given | X#m
--- main.js
import { C } from './c.js';
class X { m() { hit('X#m'); } }
new C(new X()).go();
### an object literal given | ?
--- main.js
import { C } from './c.js';
new C({ m() { hit('lit'); } }).go();
### a variable of either object | A#m+B#m
--- main.js
import { C } from './c.js';
class A { m() { hit("A#m"); } } class B { m() { hit("B#m"); } }
for (const i of [0, 1]) { let v = new A(); if (i) v = new B(); new C(v).go(); }
### an object that holds another's function | focus.m
--- main.js
import { C } from './c.js';
const focus = { m() { hit('focus.m'); } };
const all = { ready() {}, m: focus.m };
Object.assign(all, { n() {} });
new C(all).go();
### a call result given | ?
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const f = () => one; new C(f()).go();
### a property of an object given | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const all = { one }; new C(all.one).go();
### this given | K#m
--- main.js
import { C } from './c.js';
class K { constructor() { this.c = new C(this); } m() { hit('K#m'); } }
new K().c.go();
### a field of a field | one.m
--- main.js
import { one } from './objs.js'; import { C } from './c.js';
const wrap = { inner: one };
class W { constructor(w) { this.w = w; } go() { this.w.inner.m(); } }
new W(wrap).go();
--- c.js
export const C = 1;
### a chain of three classes | one.m
--- main.js
import { one } from './objs.js';
class A { constructor(r) { this.r = r; this.b = new B(this); } }
class B { constructor(a) { this.a = a; } go() { this.a.r.m(); } }
new A(one).b.go();
### a clone | one.m
--- main.js
import { one } from './objs.js';
class C { constructor(r) { this.r = r; } clone() { return new C(this.r); } go() { this.r.m(); } }
new C(one).clone().go();
### two classes that make each other | one.m ; one.m
--- main.js
import { one } from './objs.js';
class A { constructor(r) { this.r = r; } b() { return new B(this.r); } go() { this.r.m(); } }
class B { constructor(r) { this.r = r; } a() { return new A(this.r); } go() { this.r.m(); } }
new A(one).go(); new A(one).b().go();
### only itself | ?
--- main.js
class C { constructor(r) { this.r = r; } clone() { return new C(this.r); } go() { this.r.m(); } }
### never constructed | ?
--- main.js
import { C } from './c.js';
console.log(typeof C);
### a class of a function | one.m
--- main.js
import { one } from './objs.js';
function f() { class C { constructor(r) { this.r = r; } go() { this.r.m(); } } return new C(one); }
f().go();
### a name shadowed where it is constructed | one.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); function f(C) { return new C(two); } f(class { constructor() {} });
### the same name of another class | one.m
--- d.js
export class C { constructor(r) { this.q = r; } }
--- two.js
import { C } from './d.js'; import { two } from './objs.js';
new C(two); console.log(C);
--- main.js
import './two.js'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a package's class of the same name | one.m
--- two.js
import { C } from 'left-pad'; import { two } from './objs.js';
export const f = () => new C(two);
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### the places swapped | one.m+two.m
--- main.js
import { one, two } from './objs.js';
class C {
  constructor(a, b) { this.a = a; this.b = b; }
  swap() { return new C(this.b, this.a); }
  go() { this.a.m(); }
}
new C(one, two).go(); new C(one, two).swap().go();
### a parameter under the name of an import | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const g = (one) => new C(one);
new C(one).go(); g(two).go();
### another block has the name | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const g = () => { { let C = 1; } return new C(two); };
new C(one).go(); g().go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('which field and which parameter (530b, 530d)', () => {
  it.each(
    programsOf(
      `
### the parameter written again | ?
--- c.js
export class C { constructor(r) { r = globalThis.q ?? r; this.r = r; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### the parameter called in the constructor | one.m
--- c.js
export class C { constructor(r) { r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one);
### a local of the constructor | one.m
--- c.js
export class C { constructor(r) { const a = r; this.r = a; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### an alias of this | one.m
--- c.js
export class C { constructor(r) { const self = this; self.r = r; } go() { const self = this; const f = () => self.r.m(); f(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a field set in a closure of the constructor | one.m
--- c.js
export class C { constructor(r) { const set = () => { this.r = r; }; set(); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a private field | one.m
--- c.js
export class C { #r; constructor(r) { this.#r = r; } go() { this.#r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a default parameter of the constructor | ?
--- c.js
import { two } from './objs.js';
export class C { constructor(r = two) { this.r = r; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go(); new C().go();
### a destructured parameter | ?
--- c.js
export class C { constructor({ r }) { this.r = r; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C({ r: one }).go();
### the field written in a method | ?
--- c.js
export class C { constructor(r) { this.r = r; } set(x) { this.r = x; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); c.set(two); c.go();
### the field written by another file | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); c.r = two; c.go();
### an accessor of the field's name | ?
--- c.js
export class C { constructor(r) { this.r = r; } set r(v) { this.q = v; } get r() { return { m() { hit('other'); } }; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a field of a subclass hides it | two.m
--- main.js
const one = { m() { hit('one.m'); } }; const two = { m() { hit('two.m'); } };
class B { constructor(r) { this.r = r; } }
class S extends B { r = two; go() { this.r.m(); } }
new S(one).go();
### the parameter or another | one.m+two.m
--- c.js
const two = { m() { hit('two.m'); } };
export class C { constructor(r) { this.r = r || two; } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go(); new C().go();
### the conditional construction | one.m+two.m
--- main.js
import { C } from './c.js';
const one = { m() { hit('one.m'); } }; const two = { m() { hit('two.m'); } };
for (const i of [0, 1]) new C(i ? one : two).go();
### called outside the class through a variable | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const c = new C(one); c.r.m();
--- c.js
export class C { constructor(r) { this.r = r; } }
### the object's name overwritten through the field | ?
--- c.js
export class C { constructor(r) { this.r = r; } over() { this.r.m = () => hit('new'); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const c = new C(one); c.go(); c.over(); c.go();
### the object's name overwritten through the parameter | ?
--- c.js
export class C { constructor(r) { this.r = r; r.m = () => hit('new'); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### an instance's name overwritten through the parameter | ?
--- c.js
export class C { constructor(r) { this.r = r; r.m = () => hit('new'); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js';
class X { m() { hit('X#m'); } }
new C(new X()).go();
### an object two instances share | one.m+two.m
--- main.js
import { one, two } from './objs.js';
const shared = { f: null };
class C { constructor(p) { shared.f = p; this.o = shared; } }
class A extends C { go() { this.o.f.m(); } }
const a = new A(one); a.go(); new C(two); a.go();
### another object is given a number under the name | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
export function size(e) { e.m = e.w + 1; } size({ w: 1 });
new C(one).go();
### another object is given a function under the name | ?
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
export function size(e) { e.m = () => hit('new'); } size(one);
new C(one).go();
### the parameter written in a closure | ?
--- main.js
import { one, two } from './objs.js';
class C {
  constructor(r) { this.set = () => { r = two; }; this.set(); this.r = r; }
  go() { this.r.m(); }
}
new C(one).go();
### the parameter written by a pattern | ?
--- main.js
import { one, two } from './objs.js';
class C { constructor(r) { [r] = [two]; this.r = r; } go() { this.r.m(); } }
new C(one).go();
### the parameter written in a later default | ?
--- main.js
import { one, two } from './objs.js';
class C { constructor(r, q = (r = two)) { this.r = r; } go() { this.r.m(); } }
new C(one).go();
### a function of the parameter's name | ?
--- main.js
import { one, two } from './objs.js';
class C { constructor(r) { function r() {} r.m = two.m; this.r = r; } go() { this.r.m(); } }
new C(one).go();
### a block's own variable of the name | ?
--- main.js
import { one, two } from './objs.js';
class C { constructor(r) { { const r = two; this.r = r; } } go() { this.r.m(); } }
new C(one).go();
### a field of a subclass, read in the base | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { r = two; }
new S(one).go();
### written by a subclass | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor() { super(one); this.r = two; } }
new S().go();
### an accessor of a subclass | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { get r() { return two; } set r(v) {} }
new S(one).go();
### set to null by a subclass | one.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { end() { this.r = null; } }
const s = new S(one); s.go(); s.end();
### an accessor of the base | ?
--- main.js
import { one, two } from './objs.js';
class B { get r() { return two; } set r(v) {} }
class C extends B { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
new C(one).go();
### an instance's own function (532c) | x.m
--- main.js
import { C } from './c.js';
class X { m() { hit('X#m'); } }
const x = new X(); x.m = () => hit('new');
new C(x).go();
### an import's function overwritten | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
one.m = () => hit('new');
new C(one).go();
### a comment among the parameters | one.m
--- c.js
export class C {
  constructor(/* the deck */ r, /* not used */ q) { this.r = r; }
  go() { this.r.m(); }
}
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(/* first */ one, two).go();
### a variable of the parameter's name | ?
--- c.js
import { two } from './objs.js';
export class C {
  constructor(r) { var r = two; this.r = r; }
  go() { this.r.m(); }
}
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('subclasses (530b)', () => {
  it.each(
    programsOf(
      `
### a subclass passes its parameter | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor(a, b) { super(b); this.a = a; } }
new C(one).go(); new S(1, two).go();
### a subclass with no constructor | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C {}
new C(one).go(); new S(two).go();
### a subclass passes its arguments | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor() { super(...arguments); } }
new C(one).go(); new S(two).go();
### a subclass that escapes, with no constructor | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C {}
new C(one).go(); const make = (K) => new K(two); make(S).go();
### a subclass that escapes, with its own value | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor() { super(two); } }
new C(one).go(); const make = (K) => new K(1); make(S).go();
### a subclass in another file through a barrel | one.m+two.m
--- b.js
export { C as Base } from './c.js';
--- s.js
import { Base } from './b.js';
export default class S extends Base { constructor(x) { super(x); } }
--- main.js
import S from './s.js'; import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new S(two).go();
### a class expression that extends | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const S = class extends C {};
new C(one).go(); new S(two).go();
### a class expression with a constructor | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const S = class extends C { constructor() { super(two); } };
new C(one).go(); new S().go();
### a mixin | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const mix = (B) => class extends B {};
new C(one).go(); const S = mix(C); new S(two).go();
### this of a subclass | one.m ; two.m
--- c.js
export class B { constructor(r) { this.r = r; } }
--- main.js
import { B } from './c.js'; import { one, two } from './objs.js';
class S extends B { a() { this.r.m(); } }
class T extends B { b() { this.r.m(); } }
new S(one).a(); new T(two).b();
### this of a subclass whose constructors pass it | one.m ; two.m
--- main.js
import { B } from './c.js'; import { one, two } from './objs.js';
class S extends B { constructor(x) { super(x); } a() { this.r.m(); } }
class T extends B { constructor(x) { super(x); } b() { this.r.m(); } }
new S(one).a(); new T(two).b();
--- c.js
export class B { constructor(r) { this.r = r; } }
### a subclass of a subclass | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C {}
class U extends S {}
new C(one).go(); new U(two).go();
### one that passes its parameter and escapes | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor(x) { super(x); } }
new S(one).go(); const make = (K) => new K(two); make(S).go();
### one that only passes null | one.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor(x) { super(x); } }
new C(one).go(); new S(null);
### this of a class that another extends | one.m+two.m
--- main.js
import { one, two } from './objs.js';
class B { constructor(r) { this.r = r; } }
class S extends B { a() { this.r.m(); } }
class U extends S {}
new S(one).a(); new U(two).a();
### this of a subclass while the base escapes | one.m
--- main.js
import { one, two } from './objs.js';
class B { constructor(r) { this.r = r; } }
class T extends B { constructor() { super(one); } b() { this.r.m(); } }
new T().b(); const make = (K) => new K(two); make(B);
### its super() in an arrow | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { constructor() { const init = () => super(two); init(); } }
new C(one).go(); new S().go();
### a method of a computed name | one.m+two.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C { ['constructor']() {} }
new C(one).go(); new S(two).go();
### Reflect.construct with another class's prototype | ?
--- main.js
import { one, two } from './objs.js';
class B { constructor(r) { this.r = r; } }
class T extends B { constructor() { super(one); } b() { this.r.m(); } }
new T().b(); Reflect.construct(B, [two], T).b();
### a subclass of a subclass keeps another value | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class S extends C {}
class U extends S { r = two; }
new U(one).go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a class that other code may construct (530b)', () => {
  it.each(
    programsOf(
      `
### the class passed as a value | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); const make = (K) => new K(two); make(C).go();
### the class in a variable | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); const K = C; new K(two).go();
### the class in an object | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); const o = { C }; new o.C(two).go();
### the class under another name of its file | ?
--- c.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
export const D = C;
--- main.js
import { C, D } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new D(two).go();
### Reflect.construct | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); Reflect.construct(C, [two]).go();
### a bound class | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new (C.bind(null, two))().go();
### the class returned | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); const f = () => C; new (f())(two).go();
### a conditional class | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class D {} new C(one).go(); new (one ? C : D)(two).go();
### given away in a condition | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
let K; new C(one).go(); if (K = C) new K(two).go();
### a static property of another class | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class D { static K = C; } new C(one).go(); new D.K(two).go();
### a class a function returns | ?
--- main.js
import { one, two } from './objs.js';
function f() { class C { constructor(r) { this.r = r; } go() { this.r.m(); } } new C(one).go(); return C; }
new (f())(two).go();
### eval | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); globalThis.two = two; eval('new C(two)').go();
### a decorated class | ?
--- main.js
import { one } from './objs.js';
@dec class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
new C(one).go();
### instance.constructor | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); new c.constructor(two).go();
### instance.constructor kept | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); const K = c.constructor; new K(two).go();
### instance.constructor read for its name | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const c = new C(one); c.go(); if (c.constructor === C) c.constructor.name.length;
### destructuring constructor | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); const { constructor: K } = c; new K(two).go();
### a constructor variable that is only read | one.m
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const c = new C(one); c.go(); const plain = (o) => { const ctor = o.constructor; if (ctor === undefined) return true; const p = ctor.prototype; return typeof ctor === 'function' && !!p; }; plain(c);
### a constructor variable assigned and used in a closure above it | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const c = new C(one); c.go(); function f(o) { const make = () => new k(two); let k; k = o.constructor; return make(); } f(c).go();
### this.constructor | one.m+two.m
--- c.js
import { two } from './objs.js';
export class C { constructor(r) { this.r = r; } other() { return new this.constructor(two); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
const c = new C(one); c.go(); c.other().go();
### new this in a static | one.m+two.m
--- c.js
import { two } from './objs.js';
export class C { constructor(r) { this.r = r; } static other() { return new this(two); } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go(); C.other().go();
### new this in a base's static | one.m+two.m
--- main.js
import { one, two } from './objs.js';
class B { static other() { return new this(two); } }
class C extends B { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
new C(one).go(); C.other().go();
### new.target | ?
--- c.js
import { two } from './objs.js';
let first = true;
export class C { constructor(r) { this.r = r; if (first) { first = false; const K = new.target; new K(two).go(); } } go() { this.r.m(); } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a member of a class that constructs | one.m+two.m
--- main.js
import { one, two } from './objs.js';
class C { constructor(r) { this.r = r; } go() { this.r.m(); } static x = new C(two); static { new this(one).go(); } y = () => new this.constructor(two); }
C.x.go(); C.x.y().go();
### a function kept on it constructs its this | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
C.make = function (x) { return new this(x); };
new C(one).go(); C.make(two).go();
### another class's static kept on it | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class A { static make() { return new this(two); } }
C.make = A.make;
new C(one).go(); C.make().go();
### a static field's function constructs its this | ?
--- main.js
import { one, two } from './objs.js';
class C {
  constructor(r) { this.r = r; }
  go() { this.r.m(); }
  static make = function (x) { return new this(x); };
}
new C(one).go(); C.make(two).go();
### an instance kept on the class | one.m
--- main.js
import { one, two } from './objs.js';
class C {
  constructor(r) { this.r = r; }
  go() { this.r.m(); }
  static get() { this.it ??= new C(one); return this.it; }
}
C.label = 'x'; C.kinds = { a: 1 };
C.get().go();
### a class expression's static constructs its this | one.m+two.m
--- main.js
import { one, two } from './objs.js';
const Base = class { static make() { return new this(two); } };
class C extends Base { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
new C(one).go(); C.make().go();
### a class expression's method constructs its class | one.m+two.m
--- main.js
import { one, two } from './objs.js';
const Base = class { other() { return new this.constructor(two); } };
class C extends Base { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
const c = new C(one); c.go(); c.other().go();
### a mixin's static constructs its this | ?
--- main.js
import { one, two } from './objs.js';
const mix = (B) => class extends B { static make(x) { return new this(x); } };
class P {}
class C extends mix(P) { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
new C(one).go(); C.make(two).go();
### a base from outside | one.m
--- main.js
import { EventEmitter } from 'node:events'; import { one } from './objs.js';
class C extends EventEmitter { constructor(r) { super(); this.r = r; } go() { this.r.m(); } }
new C(one).go();
### the default of a parameter | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const make = (K = C) => new K(two);
new C(one).go(); make().go();
### bound by its string | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new (C['bind'](null, two))().go();
### valueOf | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new (C.valueOf())(two).go();
### a switch on a constructor | one.m
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
const f = (x) => { switch (x.constructor) { case Object: return 1; case C: return 2; } };
f({}); new C(one).go();
### instance.constructor of an import | ?
--- inst.js
import { C } from './c.js'; import { one } from './objs.js';
export default new C(one);
--- main.js
import c from './inst.js'; import { two } from './objs.js';
c.go(); new c.constructor(two).go();
### instance.constructor from this | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
class K { constructor(c) { const { constructor: D } = c; new D(two).go(); } }
const c = new C(one); c.go(); new K(c);
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('through modules (530b)', () => {
  it.each(
    programsOf(
      `
### default export and import | one.m
--- c.js
export default class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
--- main.js
import X from './c.js'; import { one } from './objs.js';
new X(one).go();
### exported as default beside its name | one.m+two.m
--- c.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
export default C;
--- main.js
import X, { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new X(two).go();
### through a barrel under another name | one.m
--- b.js
export { C as D } from './c.js';
--- main.js
import { D } from './b.js'; import { one } from './objs.js';
new D(one).go();
### a barrel constructs another value | one.m+two.m
--- b.js
export * from './c.js';
--- two.js
import { C } from './b.js'; import { two } from './objs.js';
new C(two).go();
--- main.js
import './two.js'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### import then export | one.m+two.m
--- b.js
import { C } from './c.js'; export { C as K };
--- two.js
import { K } from './b.js'; import { two } from './objs.js';
new K(two).go();
--- main.js
import './two.js'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a namespace import | one.m+two.m
--- main.js
import * as NS from './c.js'; import { one, two } from './objs.js';
new NS.C(one).go(); new NS.C(two).go();
### a namespace used as a value | ?
--- main.js
import * as NS from './c.js'; import { one, two } from './objs.js';
new NS.C(one).go();
const make = (ns) => new ns.C(two); make(NS).go();
### a computed name of a namespace | ?
--- main.js
import * as NS from './c.js'; import { one, two } from './objs.js';
new NS.C(one).go();
const k = 'C'; new NS[k](two).go();
### a namespace re-exported | ?
--- b.js
export * as ns from './c.js';
--- main.js
import { ns } from './b.js'; import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new ns.C(two).go();
### a dynamic import | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); const c = await import('./c.js'); new c.C(two).go();
### an untold alias module | ?
--- two.js
import { C } from '@/c.js'; import { two } from './objs.js';
export const f = () => new C(two);
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a folder named as a file, constructs another value | one.m+two.m
--- chart.js/index.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
--- chart.js/own.js
import { C } from './index.js'; import { one } from '../objs.js';
new C(one).go();
--- main.js
import './chart.js/own.js'; import { C } from './chart.js/index.js'; import { two } from './objs.js';
new C(two).go();
### a namespace taken apart | ?
--- main.js
import * as N from './c.js'; import { C } from './c.js'; import { one, two } from './objs.js';
const { C: K } = N;
new C(one).go(); new K(two).go();
### a namespace imported, then exported | ?
--- ns.js
import * as ns from './c.js';
export { ns };
--- main.js
import { ns } from './ns.js'; import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); new ns.C(two).go();
### a function of the module constructs from its this | ?
--- c.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
export function make(x) { return new this.C(x); }
--- main.js
import * as N from './c.js'; import { one, two } from './objs.js';
new N.C(one).go(); N.make(two).go();
### a module with a query | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
import { C as K } from './c.js?v=2';
new C(one).go(); new K(two).go();
### a name that another class hides | one.m
--- d.js
export * from './c.js';
export class C { constructor(r) { this.q = r; } }
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
import { C as D } from './d.js';
new C(one).go(); new D(two);
### a package from outside as a value | one.m
--- main.js
import * as fs from 'node:fs'; import { C } from './c.js'; import { one } from './objs.js';
const f = (x) => x; f(fs); new C(one).go();
### the default of a commonjs module given on | ?
--- c.cjs
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- d.js
export { default as all } from './c.cjs';
--- main.js
import { C } from './c.cjs'; import { all } from './d.js'; import { one, two } from './objs.js';
new C(one).go(); new all.C(two).go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('CommonJS (530b)', () => {
  it.each(
    programsOf(
      `
### one value | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = C;
--- main.js
const C = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new C(two).go();
### a member of the module | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- main.js
const c = require('./c'); const { one, two } = require('./objs');
new c.C(one).go(); new c.C(two).go();
### the module passed | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); const make = (c) => new c.C(two); make(require('./c')).go();
### a barrel of requires | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = C;
--- b.js
module.exports = { D: require('./c') };
--- main.js
const { D } = require('./b'); const C = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new D(two).go();
### the whole module passed on | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- b.js
module.exports = require('./c');
--- main.js
const { C: D } = require('./b'); const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new D(two).go();
### the file says exports.default | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.default = C;
--- main.js
const C = require('./c').default; const c = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new c.default(two).go();
### required in a function | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = C;
--- main.js
const C = require('./c'); const { one, two } = require('./objs');
new C(one).go(); function f() { const K = require('./c'); return new K(two); } f().go();
### the module object kept under a name | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- b.js
module.exports = { c: require('./c') };
--- main.js
const b = require('./b'); const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new b.c.C(two).go();
### a required member passed | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); const make = (K) => new K(two); make(require('./c').C).go();
### a required member constructed | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new (require('./c').C)(two).go();
### exports is a parameter | ?
--- main.js
const { one, two } = require('./objs');
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
const ns = {}; (function (exports) { exports.K = C; })(ns);
new C(one).go(); new ns.K(two).go();
### a class of a function exported | ?
--- c.js
const { one } = require('./objs');
function f() { class C { constructor(r) { this.r = r; } go() { this.r.m(); } } new C(one).go(); exports.C = C; }
f();
--- main.js
const { C } = require('./c'); const { two } = require('./objs');
new C(two).go();
### a folder named as a file | one.m+two.m
--- chart.js/index.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- chart.js/own.js
const { C } = require('./index.js'); const { one } = require('../objs.js');
new C(one).go();
--- main.js
require('./chart.js/own.js'); const { C } = require('./chart.js'); const { two } = require('./objs.js');
new C(two).go();
### constructed from its own exports | one.m+two.m
--- c.js
const { two } = require('./objs');
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C; exports.make = () => new exports.C(two);
--- main.js
const { C, make } = require('./c'); const { one } = require('./objs');
new C(one).go(); make().go();
### constructed from the this of its exports | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C, make(r) { return new this.C(r); } };
--- main.js
const c = require('./c'); const { one, two } = require('./objs');
new c.C(one).go(); c.make(two).go();
### its own exports given away | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
globalThis.api = module.exports;
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); new api.C(two).go();
### the module given a function | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
const c = require('./c'); const { one, two } = require('./objs');
c.make = function (x) { return new this.C(x); };
new c.C(one).go(); c.make(two).go();
### module.require | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
new C(one).go(); const { C: K } = module.require('./c'); new K(two).go();
### require under another name | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
const load = require;
new C(one).go(); new (load('./c').C)(two).go();
### the rest of a module | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C; exports.x = 1;
--- main.js
const { C } = require('./c'); const { one, two } = require('./objs');
const { x, ...rest } = require('./c');
new C(one).go(); new rest.C(two).go();
### the default of a name it takes | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- main.js
const { C } = require('./c'); const { one } = require('./objs');
const { two, gone = C } = require('./objs');
new C(one).go(); new gone(two).go();
### a barrel of names a pattern took | one.m+two.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- main.js
const { C } = require('./c'); const { D } = require('./b'); const { one, two } = require('./objs');
new C(one).go(); new D(two).go();
--- b.js
const { C } = require('./c');
module.exports = { D: C };
### an object of its exports holds it | ?
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C, all: { C } };
--- main.js
const c = require('./c'); const { one, two } = require('./objs');
new c.C(one).go(); new c.all.C(two).go();
### a compiler's mark on its exports | one.m
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
Object.defineProperty(exports, '__esModule', { value: true });
exports.C = C;
--- main.js
const { C } = require('./c'); const { one } = require('./objs');
new C(one).go();
### the default of a namespace of commonjs | one.m+two.m
--- c.cjs
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
import * as N from './c.cjs'; import { C } from './c.cjs'; import { one, two } from './objs.js';
new C(one).go(); new N.default.C(two).go();
### a namespace of commonjs exported whole | ?
--- c.cjs
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = C;
--- d.js
export * as ns from './c.cjs';
--- main.js
import C from './c.cjs'; import { ns } from './d.js'; import { one, two } from './objs.js';
new C(one).go(); new ns.default(two).go();
### a package from outside exported too | one.m
--- objs.js
const one = { m() { hit('one.m'); } };
module.exports = { one };
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C; exports.fs = require('fs');
--- main.js
const { C, fs } = require('./c'); const { one } = require('./objs');
const f = (x) => x; f(fs); new C(one).go();
### a with statement that reads constructor | ?
--- objs.js
const one = { m() { hit('one.m'); } }; const two = { m() { hit('two.m'); } };
module.exports = { one, two };
--- c.js
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
exports.C = C;
--- b.js
const { two } = require('./objs');
exports.f = (c) => { with (c) { new constructor(two).go(); } };
--- main.js
const { C } = require('./c'); const { one } = require('./objs'); const { f } = require('./b');
const c = new C(one); c.go(); f(c);
`,
      COMMONJS,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('CommonJS from an ES module (530b)', () => {
  it.each(
    programsOf(
      `
### an ES default import of commonjs | one.m+two.m
--- package.json
{ "type": "module" }
--- c.cjs
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = C;
--- main.js
import C from './c.cjs'; import { one, two } from './objs.js';
new C(one).go(); new C(two).go();
### an ES default import of a commonjs object, passed | ?
--- c.cjs
class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
module.exports = { C };
--- main.js
import c from './c.cjs'; import { one, two } from './objs.js';
new c.C(one).go(); const f = (x) => new x.C(two); f(c).go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a class that code outside the workspace may construct (530c)', () => {
  it.each(
    programsOf(
      `
### the package's entry | ?
--- package.json
{ "type": "module", "name": "p", "main": "c.js" }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a package whose entry is another file | one.m
--- package.json
{ "type": "module", "name": "p", "exports": "./index.js" }
--- index.js
export const x = 1;
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### the package's entry re-exports it | ?
--- package.json
{ "type": "module", "name": "p", "exports": { ".": { "import": "./index.js" } } }
--- index.js
export * from './c.js';
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a pattern of entries | ?
--- package.json
{ "type": "module", "name": "p", "exports": { "./*": "./*.js" } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### an entry of styles | one.m
--- package.json
{ "type": "module", "name": "p", "exports": { "./c.css": "./c.css" } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a built entry whose source is in no file | ?
--- package.json
{ "type": "module", "name": "p", "main": "./dist/index.js" }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a built entry, an index re-exports it | ?
--- package.json
{ "type": "module", "name": "p", "main": "./dist/lib.js" }
--- src/index.js
export { C } from '../c.js';
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a built entry of its base name | ?
--- package.json
{ "type": "module", "name": "p", "exports": { "./c": "./dist/c.mjs" } }
--- main.js
import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a built entry, no other file imports it | ?
--- package.json
{ "type": "module", "name": "p", "main": "./dist/lib.js" }
--- main.js
import { one } from './objs.js';
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
new C(one).go();
### an alias that names a package of the workspace | one.m
--- package.json
{ "type": "module", "name": "p", "exports": { "./x": "./x.js" } }
--- x.js
export const x = 1;
--- two.js
import D from 'p/plugin'; import { two } from './objs.js';
export const f = () => new D(two);
--- c.js
export default class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
--- main.js
import C from './c.js'; import { one } from './objs.js';
new C(one).go();
### a package whose default entry gives it | ?
--- package.json
{ "type": "module", "name": "p" }
--- index.js
export { C } from './c.js';
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go();
### a built entry whose source is another file | one.m
--- package.json
{ "type": "module", "name": "p", "main": "./dist/lib.js" }
--- src/lib.js
export const x = 1;
--- src/c.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
--- main.js
import { C } from './src/c.js'; import { one } from './objs.js';
new C(one).go();
### entries of two builds | ?
--- package.json
{ "type": "module", "name": "p", "exports": { "./*": "./dist/esm/*.js" } }
--- src/c.js
export class C { constructor(r) { this.r = r; } go() { this.r.m(); } }
--- main.js
import { C } from './src/c.js'; import { one } from './objs.js';
new C(one).go();
### an entry gives a subclass | ?
--- package.json
{ "type": "module", "name": "p", "main": "./index.js" }
--- index.js
import { C } from './c.js';
export class S extends C {}
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go();
### an entry gives a subclass that passes its own | one.m+two.m
--- package.json
{ "type": "module", "name": "p", "main": "./index.js" }
--- index.js
import { C } from './c.js'; import { two } from './objs.js';
export class S extends C { constructor() { super(two); } }
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
import { S } from './index.js';
new C(one).go(); new S().go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a TypeScript file beside (530b)', () => {
  it.each(
    programsOf(
      `
### a TypeScript caller | one.m+two.m
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
const t = two as any; new C(two).go();
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a TypeScript caller in a namespace | one.m+two.m
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
namespace N { const t = two as any; new C(two).go(); }
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a TypeScript caller with an untold value | ?
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
function f(x: any) { new C(x).go(); } f(two);
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a TypeScript subclass | one.m+two.m
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
class S extends C { constructor() { super(two); } } new S().go();
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a TypeScript caller uses it as a value | ?
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
const K: typeof C = C; new K(two).go();
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### a TypeScript caller names it in types alone | one.m
--- two.ts
import { C } from './c.js';
export function f(x: C): C { return x as C; }
--- main.js
import './two.ts'; import { C } from './c.js'; import { one } from './objs.js';
new C(one).go();
### an alias of a name of a module | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
new C(one).go(); import('./two.ts').then((m) => m.run());
--- two.ts
import * as NS from './c.js'; import { two } from './objs.js';
import D = NS.C;
export const run = () => new D(two).go();
### a TypeScript subclass that passes its own | ?
--- main.js
import { C } from './c.js'; import { one, two } from './objs.js';
import { run } from './two.ts';
new C(one).go(); run();
--- two.ts
import { C } from './c.js'; import { two } from './objs.js';
class S extends C { constructor(private readonly p: any) { super(p); } }
export const run = () => new S(two).go();
`,
      ES,
    ),
  )('%s', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});
