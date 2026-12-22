// BMO-273 (controller decision 532): what `this.F.m()` runs when a class below writes the field with another
// class, or when the instance in it has an `m` of its own; end to end through createEngine, the memory store
// and the resolvers. Each workspace is a program, and the answer beside its name is every `m` the program's
// call of `m` may run, worked out from decision 532 and ECMA-262, and checked by running the program:
// - 10.2.1.2, 13.3.7.1, 15.7.14: `this` in a base's method is the object `new S()` made, whose own field
//   definitions and constructor ran after the base's, so a field holds what the class below stored last;
// - 10.1.8.1: a property of the object itself is read before one of its prototype, the class's method;
// - 20.1.2.1: Object.assign writes each property of its sources on its first argument, and returns that;
// - 13.5.1.2: `delete` takes the object's own property away, and the class's method shows again;
// - 10.1.9.2: a write on an object whose class has an accessor of the name runs the accessor, unless the object
//   has the property; a field definition makes it one (7.3.7);
// - 13.3.2.1, 15.7.1: a private name is the class's own, whatever a class below calls its own.
// `?` is a call that stays unlinked, since some value it may run is not told; ` ; ` stands between two calls
// of `m`. `C#constructor().x.m` is the function stored as `x.m` in C's constructor.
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

/** The files each program has; main.js also imports every name of x.js, when it imports nothing itself. */
const ES: Files = {
  'package.json': '{ "type": "module" }',
  'x.js': `
export class One { m() { hit('One#m'); } n() { hit('One#n'); } }
export class Two { m() { hit('Two#m'); } n() { hit('Two#n'); } }
export class Three { m() { hit('Three#m'); } }
export function fn() { hit('fn'); }
export function gn() { hit('gn'); }`,
};
const IMPORTS = "import { One, Two, Three, fn, gn } from './x.js';\n";
/** `### <name> | <answer>` and, per file, `--- <path>` and its lines. */
function programsOf(text: string): (readonly [string, string, Files])[] {
  return text
    .split(/^### /m)
    .slice(1)
    .map((block) => {
      const [head = '', ...files] = block.split(/^--- /m);
      const [name = '', want = ''] = head.trim().split(' | ');
      const own = files.map((file) => {
        const end = file.indexOf('\n');
        const [path, body] = [file.slice(0, end), file.slice(end + 1)];
        const isWhole = path !== 'main.js' || /^import |require\(/m.test(body);
        return [path, isWhole ? body : IMPORTS + body] as const;
      });
      return [name, want, { ...ES, ...Object.fromEntries(own) }];
    });
}

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Files) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-field-writes-'));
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

/** What each call of a name `m` may run, less the file: `One#m+fn`, or `?`. */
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

describe('a class below writes the field (532b)', () => {
  it.each(
    programsOf(
      `
### in its constructor | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### a field definition | One#m+Two#m
--- main.js
class B { r = new One(); go() { this.r.m(); } }
class S extends B { r = new Two(); }
new B().go(); new S().go();
### in a method | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { swap() { this.r = new Two(); } }
const s = new S(); s.go(); s.swap(); s.go();
### two levels below | One#m+Three#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
class T extends S { constructor() { super(); this.r = new Three(); } }
new B().go(); new S().go(); new T().go();
### in another file | One#m+Two#m
--- main.js
import { B } from './b.js'; import { S } from './s.js';
new B().go(); new S().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
--- s.js
import { B } from './b.js'; import { Two } from './x.js';
export class S extends B { constructor() { super(); this.r = new Two(); } }
### through a file that gives the base on | One#m+Two#m
--- main.js
import { B } from './b.js'; import { S } from './s.js';
new B().go(); new S().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
--- barrel.js
export { B as Base } from './b.js';
--- s.js
import { Base } from './barrel.js'; import { Two } from './x.js';
export class S extends Base { constructor() { super(); this.r = new Two(); } }
### a base read from a namespace | One#m+Two#m
--- main.js
import { B } from './b.js'; import { S } from './s.js';
new B().go(); new S().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
--- s.js
import * as bs from './b.js'; import { Two } from './x.js';
export class S extends bs.B { constructor() { super(); this.r = new Two(); } }
### a base that is the default export | One#m+Two#m
--- main.js
import B from './b.js'; import { S } from './s.js';
new B().go(); new S().go();
--- b.js
import { One } from './x.js';
export default class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
--- s.js
import Base from './b.js'; import { Two } from './x.js';
export class S extends Base { constructor() { super(); this.r = new Two(); } }
### CommonJS files | One#m+Two#m
--- package.json
{ "name": "x" }
--- x.js
class One { m() { hit('One#m'); } }
class Two { m() { hit('Two#m'); } }
module.exports = { One, Two };
--- b.js
const { One } = require('./x.js');
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
module.exports = B;
--- s.js
const B = require('./b.js'); const { Two } = require('./x.js');
class S extends B { constructor() { super(); this.r = new Two(); } }
module.exports = S;
--- main.js
const B = require('./b.js'); const S = require('./s.js');
new B().go(); new S().go();
### a class inside a function | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
function make() { class S extends B { constructor() { super(); this.r = new Two(); } } return new S(); }
new B().go(); make().go();
### a class with no name | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
const S = class extends B { constructor() { super(); this.r = new Two(); } };
new B().go(); new S().go();
### what its constructor is given | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor(x) { super(); this.r = x; } }
new B().go(); new S(new Two()).go();
### a computed name, the class told | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor(k) { super(); this[k] = new Two(); } }
new B().go(); new S('r').go();
### only the class below | Two#m
--- main.js
class B { go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new S().go();
### null in the base | Two#m
--- main.js
class B { constructor() { this.r = null; } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new S().go();
### null below | One#m
--- main.js
class B { constructor() { this.r = new One(); } go() { if (this.r) this.r.m(); } }
class S extends B { constructor() { super(); this.r = null; } }
new B().go(); new S().go();
### the same class again | One#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new One(); } }
new B().go(); new S().go();
### two classes below, and the method above both | One#m+Two#m
--- main.js
class A { go() { this.r.m(); } }
class B extends A { constructor() { super(); this.r = new One(); } }
class S extends A { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### functions, not instances | f+g
--- main.js
function f() { hit('f'); }
function g() { hit('g'); }
class B { constructor() { this.m = f; } go() { this.m(); } }
class S extends B { constructor() { super(); this.m = g; } }
new B().go(); new S().go();
### two fields on the way | One#m+Two#m
--- main.js
class W { constructor() { this.r = new One(); } }
class Z extends W { constructor() { super(); this.r = new Two(); } }
class B { constructor() { this.w = new W(); } go() { this.w.r.m(); } }
class S extends B { constructor() { super(); this.w = new Z(); } }
new B().go(); new S().go();
### the base keeps a parameter | One#m+Two#m
--- main.js
class B { constructor(r) { this.r = r; } go() { this.r.m(); } }
class S extends B { constructor(r) { super(r); this.r = new Two(); } }
new B(new One()).go(); new S(new One()).go();
### the parameter only the class below passes is replaced | One#m+Two#m
--- main.js
class B { constructor(r) { this.r = r; } go() { this.r.m(); } }
class S extends B { constructor() { super(new Three()); this.r = new Two(); } }
new B(new One()).go(); new S().go();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a class below that does not count (532b)', () => {
  it.each(
    programsOf(
      `
### an object of the base itself | One#m
--- main.js
class B { constructor() { this.r = new One(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
const b = new B(); b.r.m(); new S();
### an object of the class below | Two#m
--- main.js
class B { constructor() { this.r = new One(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
const b = new S(); b.r.m(); new B();
### a class beside it | One#m
--- main.js
class B { constructor() { this.r = new One(); } }
class S extends B { go() { this.r.m(); } }
class T extends B { constructor() { super(); this.r = new Two(); } }
new S().go(); new T();
### an object of the base in another class | One#m
--- main.js
class B { constructor() { this.r = new One(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
class V { constructor() { this.b = new B(); } go() { this.b.r.m(); } }
new V().go(); new S();
### a private field | One#m
--- main.js
class B { #r = new One(); go() { this.#r.m(); } }
class S extends B { #r = new Two(); x() { return this.#r; } }
new B().go(); new S().go();
### a class given to a function | One#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
const id = (x) => x; id(B); new B().go();
### a private field written through below | One#m
--- main.js
class B { #x = new One(); go() { this.#x.m(); } }
class S extends B { #x = new Two(); set() { this.#x.m = fn; } }
const s = new S(); s.go(); s.set(); s.go();
### a field a TypeScript base declares, then a field of its class (F9) | One#m
--- base.ts
import { D } from './d.js';
export class Base { d: D = new D(); }
--- main.js
import { Base } from './base.js';
class C extends Base { go() { this.d.r.m(); } }
new C().go();
--- d.js
import { One, Two } from './x.js';
export class D { constructor() { this.r = new One(); } }
export class E extends D { constructor() { super(); this.r = new Two(); } }
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a class below whose value is not told (532b)', () => {
  it.each(
    programsOf(
      `
### an accessor of the name | ?
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { get r() { return new Two(); } set r(v) {} }
new B().go(); new S().go();
### names nobody tells | ?
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor(o) { super(); Object.assign(this, o); } }
new B().go(); new S({ r: new Two() }).go();
### a base that may be the class | ?
--- main.js
import { B } from './b.js'; import { Two } from './x.js'; import { B as Far } from './dist/b.js';
export class S extends Far { constructor() { super(); this.r = new Two(); } }
new B().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
### such a base, another field | One#m
--- main.js
import { B } from './b.js'; import { Two } from './x.js'; import { B as Far } from './dist/b.js';
export class S extends Far { constructor() { super(); this.q = new Two(); } }
new B().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
### such a base, a write through the field | ?
--- main.js
import { B } from './b.js'; import { fn } from './x.js'; import { B as Far } from './dist/b.js';
export class S extends Far { set() { this.r.m = fn; } }
new B().go();
--- b.js
import { One } from './x.js';
export class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
### an accessor hidden by a field definition above | One#m
--- main.js
class B { r = new One(); go() { this.r.m(); } }
class S extends B { get r() { return new Two(); } set r(v) {} }
new B().go(); new S().go();
### a number below, as a number in the class itself (520) | ?
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = 0; } }
new B().go(); new S();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('every way to this (532b, 532d)', () => {
  it.each(
    programsOf(
      `
### an alias in the method | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { const self = this; [1].forEach(function () { self.r.m(); }); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### an alias in the constructors | One#m+Two#m
--- main.js
class B { constructor() { const self = this; self.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); const self = this; self.r = new Two(); } }
new B().go(); new S().go();
### an alias in an arrow function | One#m+Two#m
--- main.js
class B { constructor() { const self = this; self.r = new One(); } go() { const self = this; return () => self.r.m(); } }
class S extends B { constructor() { super(); const self = this; self.r = new Two(); } }
new B().go()(); new S().go()();
### a variable that holds the field | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { const r = this.r; r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### this given to another class | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } }
class V { constructor(b) { this.b = b; } go() { this.b.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new V(new B()).go(); new V(new S()).go();
### this kept by what it makes | One#m+Two#m
--- main.js
class V { constructor(b) { this.b = b; } go() { this.b.r.m(); } }
class B { constructor() { this.r = new One(); this.v = new V(this); } go() { this.v.go(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### this in its own field | One#m+Two#m
--- main.js
class K { constructor() { this.up = null; } }
class B { constructor() { this.r = new One(); this.k = new K(); this.me = this; } go() { this.me.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### a literal in a method that keeps this | One#m+Two#m
--- main.js
class B { constructor() { this.r = new One(); } go() { const o = { me: this }; o.me.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
new B().go(); new S().go();
### a literal that keeps what new made | One#m+Two#m ; One#m
--- main.js
class B { constructor() { this.r = new One(); } go() { this.r.m(); } }
class S extends B { constructor() { super(); this.r = new Two(); } }
const o = { me: new B() }; o.me.go(); o.me.r.m();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a name written on the instance before it is kept (532c)', () => {
  it.each(
    programsOf(
      `
### a function | C#constructor().x.m
--- main.js
class C { constructor() { const x = new One(); x.m = function () { hit('own'); }; this.x = x; } go() { this.x.m(); } }
new C().go();
### an imported function | fn
--- main.js
class C { constructor() { const x = new One(); x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### a variable declared apart | fn
--- main.js
class C { constructor() { let x; x = new One(); x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### another name | One#m
--- main.js
class C { constructor() { const x = new One(); x.n = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### a value the file does not tell | ?
--- main.js
class C { constructor(f) { const x = new One(); x.m = globalThis.ff ?? fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### after it is kept, with no call between | fn
--- main.js
class C { constructor() { const x = new One(); this.x = x; x.m = fn; } go() { this.x.m(); } }
new C().go();
### on one branch | One#m+fn
--- main.js
class C { constructor(a) { const x = new One(); if (a) x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go(); new C(1).go();
### a name the class lacks | fn
--- main.js
class E { n() {} }
class C { constructor(a) { const x = new E(); if (a) x.m = fn; this.x = x; } go() { this.x.m(); } }
new C(1).go();
### through a second variable | fn
--- main.js
class C { constructor() { const x = new One(); const y = x; y.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### a variable of two classes | One#m+Two#m+fn
--- main.js
class C { constructor(a) { const x = a ? new One() : new Two(); if (a) x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go(); new C(1).go();
### an instance, read through | Two#m
--- main.js
class C { constructor() { const x = new One(); x.p = new Two(); this.x = x; } go() { this.x.p.m(); } }
new C().go();
### after a call that may use it | One#m+fn
--- main.js
class C { constructor() { const x = new One(); this.x = x; this.go(); x.m = fn; } go() { this.x.m(); } }
new C().go();
### after a return | One#m+fn
--- main.js
class C { constructor(a) { const x = new One(); this.x = x; if (a) return; x.m = fn; } go() { this.x.m(); } }
new C().go(); new C(1).go();
### and deleted | One#m+fn
--- main.js
class C { constructor() { const x = new One(); x.m = fn; this.x = x; delete x.m; } go() { this.x.m(); } }
new C().go();
### Object.assign | fn
--- main.js
class C { constructor() { const x = new One(); Object.assign(x, { m: fn }); this.x = x; } go() { this.x.m(); } }
new C().go();
### Object.assign around the new | fn
--- main.js
class C { constructor() { this.x = Object.assign(new One(), { m: fn }); } go() { this.x.m(); } }
new C().go();
### a number first | fn
--- main.js
class C { constructor() { const x = new One(); x.m = 0; x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### in a closure, later | One#m+fn
--- main.js
class C { constructor() { const x = new One(); this.x = x; this.on = () => { x.m = fn; }; } go() { this.x.m(); } }
const c = new C(); c.go(); c.on(); c.go();
### in a loop | fn
--- main.js
class C { constructor() { for (const k of [1]) { const x = new One(); x.m = fn; this.x = x; } } go() { this.x.m(); } }
new C().go();
### if it has none | One#m+fn
--- main.js
class C { constructor() { const x = new One(); x.m ||= fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### Object.assign of a name alone | m
--- main.js
class C { constructor() { const x = new One(); Object.assign(x, { m }); this.x = x; } go() { this.x.m(); } }
function m() { hit('m'); }
new C().go();
### Object.assign of a method | C#constructor().x.m
--- main.js
class C { constructor() { const x = new One(); Object.assign(x, { m() { hit('own'); } }); this.x = x; } go() { this.x.m(); } }
new C().go();
### Object.assign of an arrow function | C#constructor().x.m
--- main.js
class C { constructor() { const x = new One(); Object.assign(x, { m: () => hit('own') }); this.x = x; } go() { this.x.m(); } }
new C().go();
### Object.assign of an accessor | ?
--- main.js
class C { constructor() { const x = new One(); Object.assign(x, { get m() { return fn; } }); this.x = x; } go() { this.x.m(); } }
new C().go();
### Object.assign of a spread | ?
--- main.js
class C { constructor(o) { const x = new One(); Object.assign(x, { ...o }); this.x = x; } go() { this.x.m(); } }
new C({ m: fn }).go();
### null and a number | One#m
--- main.js
class C { constructor() { const x = new One(); x.n = null; x.k = 5; this.x = x; } go() { this.x.m(); } }
new C().go();
### the name on another object | One#m
--- main.js
function other(o) { o.m = fn; } other({});
class C { constructor() { const x = new One(); this.x = x; } go() { this.x.m(); } }
new C().go();
### on a copy of it | One#m
--- main.js
class C { constructor() { const x = new One(); const y = { ...x }; y.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### over a method its class inherits | fn
--- main.js
class W extends One {} class C { constructor() { const x = new W(); x.m = fn; this.x = x; } go() { this.x.m(); } }
new C().go();
### a wrapper of the first | C#constructor().x.m
--- main.js
class C { constructor() { const x = new One(); const old = x.m; x.m = function () { old.call(x); }; this.x = x; } go() { this.x.m(); } }
new C().go();
### a bound function | fn
--- main.js
class C { constructor() { const x = new One(); x.m = fn.bind(this); this.x = x; } go() { this.x.m(); } }
new C().go();
### a method of another instance | Two#m
--- main.js
class C { constructor() { const x = new One(); const t = new Two(); x.m = t.m; this.x = x; } go() { this.x.m(); } }
new C().go();
### a method of this | C#k
--- main.js
class C { constructor() { const x = new One(); x.m = this.k; this.x = x; } k() { hit('C#k'); } go() { this.x.m(); } }
new C().go();
### a variable of the file | fn
--- main.js
const x = new One(); x.m = fn;
class C { constructor() { this.x = x; } go() { this.x.m(); } }
new C().go();
### a class that inherits the name, written on one way | One#m+fn
--- main.js
class W extends One {}
class C { constructor(a) { const x = new W(); if (a) x.m = fn; this.x = x; } go() { this.x.m(); } }
new C(false).go(); new C(true).go();
### an await after the object is kept | One#m+fn
--- main.js
class C { async init() { const x = new One(); this.x = x; await 0; x.m = fn; } go() { this.x.m(); } }
const c = new C(); const p = c.init(); c.go(); await p; c.go();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('a name written through the field (532c)', () => {
  it.each(
    programsOf(
      `
### this.x.m | One#m+fn
--- main.js
class C { constructor() { this.x = new One(); } set() { this.x.m = fn; } go() { this.x.m(); } }
const c = new C(); c.go(); c.set(); c.go();
### a variable that holds the field | One#m+fn
--- main.js
class C { constructor() { this.x = new One(); } set() { const r = this.x; r.m = fn; } go() { this.x.m(); } }
const c = new C(); c.go(); c.set(); c.go();
### an object of the class | One#m+fn
--- main.js
class C { constructor() { this.x = new One(); } go() { this.x.m(); } }
const c = new C(); c.go(); c.x.m = fn; c.go();
### a class below | One#m+fn
--- main.js
class B { constructor() { this.x = new One(); } go() { this.x.m(); } }
class S extends B { constructor() { super(); this.x.m = fn; } }
new B().go(); new S().go();
### over one the instance had | fn+gn
--- main.js
class C { constructor() { const x = new One(); x.m = fn; this.x = x; } set() { this.x.m = gn; } go() { this.x.m(); } }
const c = new C(); c.go(); c.set(); c.go();
### always, after the field | C#x.m
--- main.js
class C { constructor() { this.x = new One(); this.x.m = () => { hit('arrow'); }; } go() { this.x.m(); } }
new C().go();
### always, and a class below | Two#m+fn
--- main.js
class B { constructor() { this.x = new One(); this.x.m = fn; } go() { this.x.m(); } }
class S extends B { constructor() { super(); this.x = new Two(); } }
new B().go(); new S().go();
### always, and the field again | One#m+fn
--- main.js
class C { constructor() { this.x = new One(); this.x.m = fn; } again() { this.x = new One(); } go() { this.x.m(); } }
const c = new C(); c.go(); c.again(); c.go();
### a field of an object nobody tells | ?
--- main.js
class D { constructor(o) { this.o = o; this.o.x.m = fn; } }
class C { constructor() { this.x = new One(); } go() { this.x.m(); } }
new C().go(); new D({ x: {} });
### another file, through an object it does not tell | ?
--- main.js
import { C } from './c.js'; import { fn } from './x.js';
const c = new C(); c.go(); c.x.m = fn; c.go();
--- c.js
import { One } from './x.js';
export class C { constructor() { this.x = new One(); } go() { this.x.m(); } }
### on one way, a name its class lacks | fn
--- main.js
class K {}
class C { constructor(a) { this.r = new K(); if (a) this.r.m = fn; } go() { this.r.m(); } }
new C(true).go();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('an instance other code has (532c)', () => {
  it.each(
    programsOf(
      `
### given to a function that writes the name | ?
--- main.js
function patch(o) { o.m = fn; }
class C { constructor() { const x = new One(); patch(x); this.x = x; } go() { this.x.m(); } }
new C().go();
### the field given to one | ?
--- main.js
function patch(o) { o.m = fn; }
class C { constructor() { this.x = new One(); patch(this.x); } go() { this.x.m(); } }
new C().go();
### the variable, given to one | ?
--- main.js
function patch(o) { o.m = fn; }
const x = new One(); patch(x); x.m();
### kept by two objects | One#m+fn
--- main.js
class D { constructor(x) { this.y = x; } set() { this.y.m = fn; } }
class C { constructor() { const x = new One(); this.x = x; this.d = new D(x); } go() { this.x.m(); } }
const c = new C(); c.go(); c.d.set(); c.go();
### exported | ?
--- main.js
import './set.js'; import { go } from './o.js'; go();
--- o.js
import { One } from './x.js';
export const x = new One(); export function go() { x.m(); }
--- set.js
import { x } from './o.js'; import { fn } from './x.js'; x.m = fn;
### given away, the name only on an object with no class | One#m
--- main.js
const h = Object.create(null); h.m = fn;
function use(o) { return o; }
const x = new One(); use(x); x.m();
### given away, the name only on a function's object with no class | One#m
--- main.js
function f() { const h = Object.create(null); h.m = fn; return h; }
f();
function use(o) { return o; }
const x = new One(); use(x); x.m();
### given away, another name on an object nobody tells | One#m
--- main.js
function use(o) { return o; }
function put(o) { o.n = gn; }
put({});
const x = new One(); use(x); x.m();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

describe('the neighbouring shapes (532d)', () => {
  it.each(
    programsOf(
      `
### an alias of this | fn
--- main.js
class C { constructor() { const self = this; const x = new One(); x.m = fn; self.x = x; } go() { const self = this; return () => self.x.m(); } }
new C().go()();
### a constructor parameter | fn
--- main.js
class C { constructor(x) { this.x = x; } go() { this.x.m(); } }
const x = new One(); x.m = fn; new C(x).go();
### a constructor parameter, a variable of the file | fn
--- main.js
class B { constructor(r) { this.r = r; } go() { this.r.m(); } }
const x = new One(); x.m = fn; new B(x).go();
### a constructor parameter the class below replaces | One#m+Two#m
--- main.js
class B { constructor(r) { this.r = r; } go() { this.r.m(); } }
class S extends B { constructor(r) { super(r); this.r = new Two(); } }
new B(new One()).go(); new S(new One()).go();
### a property of an object literal | fn
--- main.js
const x = new One(); x.m = fn; const o = { x }; o.x.m();
### a property of an object in a function | fn
--- main.js
function f() { const x = new One(); x.m = fn; const o = { x }; o.x.m(); }
f();
### an object of another file | fn
--- main.js
import { o } from './o.js'; o.x.m();
--- o.js
import { One, fn } from './x.js';
const x = new One(); x.m = fn; export const o = { x };
### written through the property | One#m+fn
--- main.js
const o = { x: new One() }; export function go() { o.x.m(); } go(); o.x.m = fn; go();
### the variable itself | fn
--- main.js
const x = new One(); x.m = fn; x.m();
### a second variable | fn
--- main.js
const x = new One(); x.m = fn; const y = x; y.m();
### the variable, written in a function | One#m+fn ; One#m+fn
--- main.js
const x = new One(); x.m(); function set() { x.m = fn; } set(); x.m();
### no variable | One#m
--- main.js
new One().m();
`,
    ),
  )('%s', async (_, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});

it('says how sure each link is, and why a call has none (510, 532)', async () => {
  const b = 'class B { constructor() { this.r = new One(); } go() { this.r.m(); } }';
  const below = (value: string): string =>
    `${IMPORTS}${b} class S extends B { constructor(x) { super(); ${value} } } new B(); new S();`;
  const [one, two] = ['`x.js`/One#m().', '`x.js`/Two#m().'];
  expect(await saidOf(below(''))).toEqual([[one, 0.8]]);
  expect(await saidOf(below('this.r = new Two();'))).toEqual([
    [one, 0.5],
    [two, 0.5],
  ]);
  expect(await saidOf(below('this.r = q();'))).toEqual(['unresolved', 'receiver-unknown']);
});

// A known limit, wrong on master as well: what a function of another file writes on the `this` it is given is not
// read. Node runs fn as well.
describe('this, given to another file that writes on it (13Q2)', () => {
  it.each(
    programsOf(`
### by a function that is imported | C#m
--- set.js
import { fn } from './x.js';
export function set(z) { z.m = fn; }
--- main.js
import { set } from './set.js';
class C {
  m() { hit('C#m'); }
  go() { set(this); }
  run() { this.m(); }
}
const x = new C(); x.run(); x.go(); x.run();
`),
  )('%s: its own alone', async (_name, want, files) => {
    expect(await runsOf(files)).toBe(want);
  });
});
