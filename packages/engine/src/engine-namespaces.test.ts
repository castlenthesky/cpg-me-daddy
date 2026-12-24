// Loop 13, sprint 13Y-a (loop 13 decisions 618, 630 and 642): what a call, a base, a use and an import reach when
// the code is in a TypeScript namespace, end to end through createEngine, the memory store and the default resolvers.
//
// The bar: `namespace A { function f() {} }` compiles to a function whose f is A's, so f is walked and linked as a
// function of the file, named after A: METHOD `A.f`, SYMBOL `A/f().` (a namespace is no node, decision 630). A
// itself is the variable the compiler makes of it, a MEMBER, when it holds a value (decision 642, Q1), and one with
// types alone is none: an import of it says so (Q2).
// The first test states the bar whole. The tables after it give the answers by hand; TypeScript compiles each
// program and Node runs it, and says which functions run. What is not determined is refused, never guessed
// (decision 502).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { type GraphPayload, readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

type Files = Readonly<Record<string, string>>;

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Files): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-namespaces-'));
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

const plain = (fqn: string): string => fqn.replaceAll('`', '');

/** `<row> <callee> -> <targets>` of every call of `file` but those of `hit`, in order; `?` for none. */
function callsIn({ nodes, edges }: GraphPayload, file: string): string[] {
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) return [];
      const { startRow, startColumn, endColumn } = loc.value.range;
      const targets = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => plain(e.target))
        .toSorted();
      const callee = String(n.data?.['callee_name']);
      if (callee === 'hit') return [];
      const text = `${String(startRow + 1)} ${callee} -> ${targets.join(' | ') || '?'}`;
      return [{ row: startRow, column: startColumn, end: endColumn, text }];
    })
    .toSorted((a, b) => a.row - b.row || a.column - b.column || a.end - b.end)
    .map(({ text }) => text);
}

/** `<source> -> <target>` of each edge of `type` whose source is of `file`, sorted. */
const edgesOf = ({ edges }: GraphPayload, type: string, file: string): string[] =>
  edges
    .filter((e) => e.type === type && plain(e.source).includes(file))
    .map((e) => `${plain(e.source)} -> ${plain(e.target)}`)
    .toSorted();

const listed = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.map((item) => String(item)) : [];

/** `<name> -> <target>`, or `<name> ? <reason>`, of each name the imports of `file` bind, in order. */
function importsIn({ nodes }: GraphPayload, file: string): string[] {
  return nodes
    .filter((n) => n.type === 'IMPORT' && n.data?.['file'] === file)
    .flatMap(({ data = {} }) =>
      listed(data['bound_names']).map((name, k) => {
        const target = listed(data['target_symbol'])[k] ?? '';
        const reason = listed(data['resolution_reason'])[k] ?? '';
        return `${name} ${target === '' ? `? ${reason}` : `-> ${plain(target)}`}`;
      }),
    );
}

/** Runs `main` of `files` as TypeScript compiles it, and gives what the functions that ran say of themselves. */
function ran(files: Files, main: string): ReadonlySet<string> {
  const hits = new Set<string>();
  const held = new Map<string, { exports: unknown }>();
  const load = (name: string): unknown => {
    const before = held.get(name);
    if (before !== undefined) return before.exports;
    const module = { exports: {} };
    held.set(name, module);
    const { outputText } = ts.transpileModule(files[`${name}.ts`] ?? '', {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    runInNewContext(outputText, {
      module,
      exports: module.exports,
      require: (path: string) => load(path.replace('./', '')),
      hit: (what: string) => hits.add(what),
    });
    return module.exports;
  };
  load(main);
  return hits;
}

/** What `links` reach that is a function, and did not run. */
const idle = (links: readonly string[], hits: ReadonlySet<string>): string[] =>
  links
    .map((link) => link.split(' -> ')[1] ?? '')
    .filter((target) => target.endsWith('().') && !hits.has(target));

// ── The bar ──

const BODY = [
  'export function over(a: string): string;',
  'export function over(a: unknown) { return pick(a); }',
  'function pick<T>(a: T, { b, c } = make(), ...rest: T[]) { return b ? a : rest[0]; }',
  'const make = () => ({ b: 1, c: [1, 2].map((n) => step(n)) });',
  'export async function* steps(n: number) { for (const k of [n]) { yield step(k); } try { await go(); } catch { step(1); } }',
  'function step(n: number): number { if (n > 1) { return step(n - 1); } return n; }',
  'const go = async function () { const inner = () => step(2); return inner(); };',
  'export interface Shape { area(): number; readonly unit: Unit }',
  'export type Unit = { name: string };',
  'export enum Kind { One, Two = 2 }',
  'export abstract class Base implements Shape { unit = { name: "u" }; abstract area(): number; twice() { return this.area() * 2; } }',
  'export class Square extends Base {',
  '  static of(n: number) { return new Square(n); }',
  '  #n = 0; log = new Log(); grow = () => this.set(this.#n + 1);',
  '  constructor(n: number) { super(); this.set(n); }',
  '  set(n: number) { this.#n = n; this.log.write(); }',
  '  area() { return this.#n ** 2; }',
  '  twice() { return super.twice(); }',
  '}',
  'class Log { static { Log.start(); } static start() {} write() { on(Log.start); } }',
  'export const Named = class { run() { return new Named(); } };',
  'export const table = { step, over, square: Square.of, deep: { run() { step(3); } } };',
  'let later: Square; later = Square.of(2); later.twice();',
  'const first = 1, second = () => step(first);',
  'function on(f: () => void) { f(); }',
  'function user(s: Square, k: Kind) { s.grow(); s.log.write(); return second(); }',
  'user(new Square(1), Kind.One); table.step(1); table.deep.run(); new Named().run();',
  'on(second); [1].forEach(step); if (first) { step(first); }',
  '(function boot() { pick(1); })();',
  'const all: Square[] = []; for (const s of all) { s.set(1); }',
  'function narrow(b: Base) { if (b instanceof Square) { b.set(1); } }',
];

/** `text` with `A` in no name of it. */
const outside = (text: string): string =>
  text.replaceAll('lib.ts`/A/', 'lib.ts`/').replaceAll(/(file:lib\.ts:[A-Z_]+:)A\./g, '$1');

const isMemberA = (id: string): boolean => id === 'file:lib.ts:MEMBER:A' || id === '`lib.ts`/A.';

/**
 * What a node or an edge says, but for what tells one text of the file from another, and for name_unread on
 * an exported function: at the top level `f` alone can read it, and what a namespace exports `A.f` reaches
 * too, so there it is never said (loop 14 decision 665; unread-names.test.ts and opened-scopes.test.ts).
 */
const factsOf = (data: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify(
    Object.entries(data)
      .filter(([key]) => !/^(?:version|indexed_at|revision_id|content_hash|digest)$/.test(key))
      .filter(([key]) => key !== 'name_unread' || data['exported'] !== true)
      .toSorted(([one], [other]) => Number(one > other) - Number(one < other)),
  );

/** Each node and edge of `graph`, `A` in no name; the FILE, the MODULE's own node and the MEMBER A left out. */
const shapeOf = ({ nodes, edges }: GraphPayload): string[] =>
  [
    ...nodes
      .filter((n) => n.type !== 'FILE' && n.type !== 'MODULE' && !isMemberA(n.id))
      .map((n) => outside(`${n.type ?? ''} ${n.id} ${factsOf(n.data)}`)),
    ...edges
      .filter((e) => !isMemberA(e.source) && !isMemberA(e.target))
      .map((e) => outside(`${e.source} -${String(e.type)}-> ${e.target} ${factsOf(e.data)}`)),
  ].toSorted();

it.each([
  ['a namespace', 'export namespace A {', '}'],
  ['the last of a dotted name, as one', 'namespace A {', '} export { A };'],
])(
  '%s: what it declares gives the graph of the same code at the top level',
  async (_what, head, tail) => {
    const top = [' '.repeat(head.length), ...BODY, ''].join('\n');
    const within = [head, ...BODY, tail].join('\n');
    const [want, got] = await Promise.all([
      graphOf({ 'lib.ts': top }),
      graphOf({ 'lib.ts': within }),
    ]);
    // The program is one with calls to link, and the names are the namespace's.
    expect(callsIn(want, 'lib.ts').filter((line) => !line.endsWith('?')).length).toBeGreaterThan(
      30,
    );
    expect(got.nodes.map((n) => n.id)).toContain('file:lib.ts:METHOD:A.Square.set');
    expect(shapeOf(got)).toEqual(shapeOf(want));
  },
);

// ── One file ──

const PROGRAMS: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  [
    'a function by its name inside, and through the namespace outside',
    [
      'namespace A { export function f() { hit("A/f()."); g(); } function g() { hit("A/g()."); } f(); }',
      'A.f();',
    ],
    ['1 g -> A/g().', '1 f -> A/f().', '2 f -> A/f().'],
  ],
  [
    'a const function, a class and its members, a base',
    [
      'namespace A {',
      '  export const f = () => { hit("A/f()."); };',
      '  export class Q { static s() { hit("A/Q#s()."); } m() { hit("A/Q#m()."); this.n(); f(); } n() { hit("A/Q#n()."); } }',
      '  export class R extends Q { o() { hit("A/R#o()."); super.n(); this.m(); } }',
      '  Q.s(); new Q().m();',
      '}',
      'const q = new A.Q(); q.m(); A.Q.s(); A.f(); new A.R().o();',
    ],
    [
      '3 n -> A/Q#n().',
      '3 f -> A/f().',
      '4 n -> A/Q#n().',
      '4 m -> A/Q#m().',
      '5 s -> A/Q#s().',
      '5 Q -> A/Q#',
      '5 m -> A/Q#m().',
      '7 Q -> A/Q#',
      '7 m -> A/Q#m().',
      '7 s -> A/Q#s().',
      '7 f -> A/f().',
      '7 R -> A/R#',
      '7 o -> A/R#o().',
    ],
  ],
  [
    'dotted and nested names',
    [
      'namespace A.B { export function f() { hit("A/B/f()."); } }',
      'namespace C { export namespace D { export function g() { hit("C/D/g()."); A.B.f(); } g(); } D.g(); }',
      'namespace C.D { export class Q { m() { hit("C/D/Q#m()."); g(); } } }',
      'namespace C { namespace E { export function h() { hit("C/E/h()."); } } E.h(); new D.Q().m(); }',
      'A.B.f(); C.D.g(); new C.D.Q().m();',
    ],
    [
      '2 f -> A/B/f().',
      '2 g -> C/D/g().',
      '2 g -> C/D/g().',
      '3 g -> C/D/g().',
      '4 h -> C/E/h().',
      '4 Q -> C/D/Q#',
      '4 m -> C/D/Q#m().',
      '5 f -> A/B/f().',
      '5 g -> C/D/g().',
      '5 Q -> C/D/Q#',
      '5 m -> C/D/Q#m().',
    ],
  ],
  [
    'two declarations of one namespace share the names they export, and no other',
    [
      'function g() { hit("g()."); }',
      'namespace A { export function f() { hit("A/f()."); g(); } function g() { hit("A/g()."); } }',
      'namespace A { f(); g(); export function h() { hit("A/h()."); } }',
      'A.f(); A.h();',
    ],
    ['2 g -> A/g().', '3 f -> A/f().', '3 g -> g().', '4 f -> A/f().', '4 h -> A/h().'],
  ],
  [
    'beside a function, a class and an enum of its name',
    [
      'function f() { hit("f()."); } namespace f { export function g() { hit("f/g()."); f(); } }',
      'class K { static s() { hit("K#s()."); K.t(); } m() { hit("K#m()."); } }',
      'namespace K { export function t() { hit("K/t()."); new K().m(); } }',
      'enum E { X } namespace E { export const u = () => { hit("E/u()."); }; }',
      'f(); f.g(); K.s(); K.t(); E.u();',
    ],
    [
      '1 f -> f().',
      '2 t -> K/t().',
      '3 K -> K#',
      '3 m -> K#m().',
      '5 f -> f().',
      '5 g -> f/g().',
      '5 s -> K#s().',
      '5 t -> K/t().',
      '5 u -> E/u().',
    ],
  ],
  [
    'the name nearest to the call',
    [
      'function f() { hit("f()."); } function k() { hit("k()."); }',
      'namespace A {',
      '  export function f() { hit("A/f()."); k(); }',
      '  export function p(f: () => void) { hit("A/p()."); f(); { const g = () => { hit("A/p().g()."); }; g(); } g(); }',
      '  function g() { hit("A/g()."); }',
      '  export namespace B { f(); export function g() { hit("A/B/g()."); } g(); }',
      '}',
      'function q(A: { f(): void }) { hit("q()."); A.f(); }',
      'f(); A.p(f); A.f(); q({ f }); A.B.g();',
    ],
    [
      '3 k -> k().',
      '4 f -> ?',
      '4 g -> A/p().g().',
      '4 g -> A/g().',
      '6 f -> A/f().',
      '6 g -> A/B/g().',
      '8 f -> ?',
      '9 f -> f().',
      '9 p -> A/p().',
      '9 f -> A/f().',
      '9 q -> q().',
      '9 g -> A/B/g().',
    ],
  ],
  [
    'named as a built-in is',
    [
      'namespace JSON { export function parse() { hit("JSON/parse()."); } parse(); }',
      'namespace A { export function setTimeout() { hit("A/setTimeout()."); } setTimeout(); }',
      'JSON.parse();',
    ],
    ['1 parse -> JSON/parse().', '2 setTimeout -> A/setTimeout().', '3 parse -> JSON/parse().'],
  ],
  [
    'an `import` of what it holds',
    [
      'namespace A { export function f() { hit("A/f()."); } export namespace B { export class Q { m() { hit("A/B/Q#m()."); } } export function g() { hit("A/B/g()."); } } }',
      'import f = A.f; import B = A.B; import Q = A.B.Q;',
      'f(); B.g(); new Q().m(); new B.Q().m();',
      'namespace C { import g = A.B.g; g(); }',
    ],
    [
      '3 f -> A/f().',
      '3 g -> A/B/g().',
      '3 Q -> A/B/Q#',
      '3 m -> A/B/Q#m().',
      '3 Q -> A/B/Q#',
      '3 m -> A/B/Q#m().',
      '4 g -> A/B/g().',
    ],
  ],
  [
    'types, a base and a use of the name nearest to them',
    [
      'class Q { m() { hit("Q#m()."); } } function f() { hit("f()."); }',
      'namespace A { export class Q { m() { hit("A/Q#m()."); } } export function f() { hit("A/f()."); }',
      '  class R extends Q {} function p(q: Q) { hit("A/p()."); q.m(); } p(new Q()); new R().m(); [1].map(f); }',
      'function o(q: Q) { hit("o()."); q.m(); }',
      'namespace B { class Q { m() { hit("B/Q#m()."); } } }',
      'namespace B { export function h(q: Q) { q.m(); } }',
      'o(new Q());',
    ],
    [
      '3 m -> A/Q#m().',
      '3 p -> A/p().',
      '3 Q -> A/Q#',
      '3 R -> A/R#',
      '3 m -> A/Q#m().',
      '3 map -> ?',
      '4 m -> Q#m().',
      '6 m -> Q#m().',
      '7 o -> o().',
      '7 Q -> Q#',
    ],
  ],
  [
    'what its function returns, read where the function is',
    [
      'namespace A { export class Q { m() { hit("A/Q#m()."); } } export function make(): Q { hit("A/make()."); return new Q(); } }',
      'class Q { m() { hit("Q#m()."); } }',
      'A.make().m();',
    ],
    ['1 Q -> A/Q#', '3 make -> A/make().', '3 m -> A/Q#m().'],
  ],
  [
    'a base and a use through the namespace',
    [
      'namespace A { export class Q { m() { hit("A/Q#m()."); } } export function f() { hit("A/f()."); } }',
      'class P extends A.Q {}',
      'new P().m(); [1].map(A.f);',
    ],
    ['3 P -> P#', '3 m -> A/Q#m().', '3 map -> ?'],
  ],
  [
    'beside an interface of its name',
    [
      'interface Foo { a: 1 }',
      'namespace Foo { export function make() { hit("Foo/make()."); } }',
      'Foo.make();',
    ],
    ['3 make -> Foo/make().'],
  ],
  [
    'a class and its namespace with one name in both',
    [
      'class K { f() { hit("K#f()."); } static s() { hit("K#s()."); this.t(); } }',
      'namespace K { export function f() { hit("K/f()."); } export function t() { hit("K/t()."); } }',
      'class P extends K {}',
      'K.f(); new K().f(); P.t(); P.s();',
    ],
    [
      '1 t -> K/t().',
      '4 f -> K/f().',
      '4 K -> K#',
      '4 f -> K#f().',
      '4 t -> K/t().',
      '4 s -> K#s().',
    ],
  ],
  [
    'a type of its name hides no value',
    [
      'function g() { hit("g()."); }',
      'namespace A { export interface g {} g(); }',
      'namespace B { export function f() { hit("B/f()."); } }',
      'namespace C { namespace B { export type T = 1 } B.f(); }',
    ],
    ['2 g -> g().', '4 f -> B/f().'],
  ],
  [
    'an object, an enum and a class that it holds',
    [
      'namespace A {',
      '  export const o = { f() { hit("A/o.f()."); }, deep: { g() { hit("A/o.deep.g()."); } } };',
      '  export enum E { X } export namespace E { export function parse() { hit("A/E/parse()."); } }',
      '}',
      'A.o.f(); A.o.deep.g(); A.E.parse();',
    ],
    ['5 f -> A/o.f().', '5 g -> A/o.deep.g().', '5 parse -> A/E/parse().'],
  ],
  [
    'a class and its namespace, both in a namespace',
    [
      'namespace A { export class K { static s() { hit("A/K#s()."); this.t(); } } export namespace K { export function t() { hit("A/K/t()."); } } }',
      'A.K.s();',
    ],
    ['1 t -> A/K/t().', '2 s -> A/K#s().'],
  ],
  [
    'an `import` of the nearest namespace of its name',
    [
      'namespace B { export function f() { hit("B/f()."); } }',
      'namespace A { export namespace B { export function f() { hit("A/B/f()."); } } import g = B.f; g(); }',
    ],
    ['2 g -> A/B/f().'],
  ],
  [
    'a name that one declaration keeps and another exports',
    [
      'namespace A { function f() {} }',
      'namespace A { export function f() { hit("A/f()."); } }',
      'A.f();',
    ],
    ['3 f -> A/f().'],
  ],
  [
    'a static method of the name that its namespace keeps',
    ['class K { static g() { hit("K#g()."); } }', 'namespace K { function g() {} }', 'K.g();'],
    ['3 g -> K#g().'],
  ],
  [
    'a function with overloads, on the class it is merged with',
    [
      'class K { static s() { hit("K#s()."); this.t(1); } }',
      'namespace K { export function t(a: string): void; export function t(a: number): void; export function t(a: any) { hit("K/t()."); } }',
      'K.s();',
    ],
    ['1 t -> K/t().', '3 s -> K#s().'],
  ],
];

describe('one file', () => {
  it.each(PROGRAMS)('Node runs the function of each link: %s', (_what, lines, links) => {
    expect(idle(links, ran({ 'a.ts': lines.join('\n') }, 'a'))).toEqual([]);
  });

  it.each(PROGRAMS)('%s', async (_what, lines, links) => {
    const calls = callsIn(await graphOf({ 'a.ts': lines.join('\n') }), 'a.ts');
    expect(calls.map((line) => line.replaceAll('a.ts/', ''))).toEqual(links);
  });

  it('in a .tsx file', async () => {
    const source = 'namespace A { export const f = () => <b>{g()}</b>; function g() {} }\nA.f();';
    const calls = callsIn(await graphOf({ 'a.tsx': source }), 'a.tsx');
    expect(calls).toEqual(['1 g -> a.tsx/A/g().', '2 f -> a.tsx/A/f().']);
  });

  // Each `f` would be another function, or none, at run time.
  it.each([
    ['what the namespace does not export', 'namespace A { function f() {} }\nA.f();'],
    ['nor does an exported one', 'export namespace A { function f() {} }\nA.f();'],
    ['a parameter of its name', 'namespace A { export function f() {} }\n((A) => A.f())(o);'],
    [
      'a `const` of its name in the function',
      'namespace A { export function f() {} }\nfunction g() { const A = load(); return A.f(); }',
    ],
    [
      'what another declaration of it keeps to itself',
      'namespace A { function f() {} }\nnamespace A { export const x = f(); }',
    ],
    ['a declared one', 'declare namespace A { function f(): void; }\nA.f();'],
    [
      'a function of a namespace that A keeps',
      'namespace A { namespace B { export function f() {} } }\nA.B.f();',
    ],
    [
      'the same from another declaration of A',
      'namespace A { namespace B { export function f() {} } }\nnamespace A { B.f(); }',
    ],
    ['an `import` of what A keeps', 'namespace A { function f() {} } import f = A.f;\nf();'],
    [
      'the A of an object',
      'namespace A { export function f() {} } declare const o: any;\no.A.f();',
    ],
    [
      'a name that a destructuring binds nearer',
      'function f() {}\nnamespace A { const { f } = load(); f(); }',
    ],
    [
      'a name that a `declare` gives nearer',
      'function f() {}\nnamespace A { declare function f(): void; f(); }',
    ],
  ])('%s is not guessed', async (_what, source) => {
    const calls = callsIn(await graphOf({ 'a.ts': source }), 'a.ts');
    expect(calls.filter((line) => line.startsWith('2 f '))).toEqual(['2 f -> ?']);
  });

  it.each([
    [
      'a type of the function',
      'namespace A { export class Q { m() {} } export function f(x: any) { interface Q { m(): void } const q: Q = x;\nq.m(); } }',
    ],
    [
      'a class of the function',
      'namespace A { export class Q { m() {} } export function f() { class Q { m() {} } const q: Q = new Q();\nq.m(); } }',
    ],
    [
      'a type of the block',
      'namespace A { export class Q { m() {} } export function f(x: any) { { interface Q { m(): void } const q: Q = x;\nq.m(); } } }',
    ],
    [
      'a type parameter',
      'namespace A { export class T { m() {} } export function f<T extends { m(): void }>(x: T) {\nx.m(); } }',
    ],
    [
      'what the namespace of a class keeps, through this',
      'class K { static s() {\nthis.m(); } } namespace K { function m() {} }',
    ],
  ])('%s is not taken for a name of the namespace', async (_what, source) => {
    const calls = callsIn(await graphOf({ 'a.ts': source }), 'a.ts');
    expect(calls.filter((line) => line.startsWith('2 '))).toEqual(['2 m -> ?']);
  });

  it.each([
    [
      'in a namespace of types alone, in a namespace',
      'namespace N { export namespace A { export interface I { m(): void } } export function f(x: A.I) {\nx.m(); } }',
      'N/A/I#m().',
    ],
    [
      'in a declared namespace, which exports all it has',
      'declare namespace A { interface I { m(): void } }\nfunction f(x: A.I) { x.m(); }',
      'A/I#m().',
    ],
    [
      'the class whose body it is in',
      'namespace A { export interface Q { m(): void } export const C = class Q { m() {} k(x: Q) {\nx.m(); } }; }',
      'A/C#m().',
    ],
    [
      'a field of the name of a variable',
      'namespace A { const q = 1; class Q { m() {} } export class K { q = new Q(); k() {\nthis.q.m(); } } }',
      'A/Q#m().',
    ],
    [
      'beside a function and an interface of its name',
      'interface Q {} function Q() {} namespace Q { export interface O { m(): void } } function f(x: Q.O) {\nx.m(); }',
      'Q/O#m().',
    ],
  ])('a type: %s', async (_what, source, target) => {
    const calls = callsIn(await graphOf({ 'a.ts': source }), 'a.ts');
    expect(calls.filter((line) => line.startsWith('2 '))).toEqual([`2 m -> a.ts/${target}`]);
  });

  it('the decorator of a class that a namespace exports is called', async () => {
    const source =
      'function dec() { return (c: any) => c; }\nnamespace A { @dec() export class Q {} }';
    expect(callsIn(await graphOf({ 'a.ts': source }), 'a.ts')).toEqual(['2 dec -> a.ts/dec().']);
  });

  it('a class that the namespace keeps, and its members', async () => {
    const graph = await graphOf({ 'a.ts': 'namespace A { class Q { m() {} } }\nnew A.Q().m();' });
    expect(callsIn(graph, 'a.ts')).toEqual(['2 Q -> ?', '2 m -> ?']);
  });

  it('a base and a use, inside the namespace and through it', async () => {
    const source = [
      'class Q {} function f() {}',
      'namespace A { export class Q {} export function f() {} class R extends Q {} [1].map(f); }',
      'class P extends A.Q {}',
      '[1].map(A.f);',
    ];
    const graph = await graphOf({ 'a.ts': source.join('\n') });
    expect(edgesOf(graph, 'INHERITS_FROM', 'a.ts')).toEqual([
      'file:a.ts:TYPE_DECL:A.R -> a.ts/A/Q#',
      'file:a.ts:TYPE_DECL:P -> a.ts/A/Q#',
    ]);
    // One in the namespace, and one through it.
    expect(edgesOf(graph, 'REFERENCES', 'a.ts')).toEqual([
      'file:a.ts:MODULE:$root -> a.ts/A/f().',
      'file:a.ts:MODULE:$root -> a.ts/A/f().',
    ]);
  });

  // As `let f = () => {}; f = load(); f()` at the top level: the call reads the variable, whatever it holds.
  it('a function that is written again is the variable it is in', async () => {
    const source = 'namespace A { export let f = () => {}; f = load(); }\nA.f();';
    expect(callsIn(await graphOf({ 'a.ts': source }), 'a.ts')).toEqual([
      '1 load -> ?',
      '2 f -> a.ts/A/f.',
    ]);
  });

  it('a namespace of types alone is no variable, so the built-in of its name stays', async () => {
    const source = 'export namespace Math { export type T = 1 }\nMath.max(1, 2);';
    const twin = 'export type T = 1;\nMath.max(1, 2);';
    const graphs = await Promise.all([source, twin].map((text) => graphOf({ 'a.ts': text })));
    // A built-in is no node of the graph: the call says that it leaves the workspace.
    const told = graphs.map(({ nodes }) =>
      nodes.flatMap(({ type, data = {} }) =>
        type === 'CALL'
          ? [`${String(data['callee_name'])} ${String(data['resolution_reason'])}`]
          : [],
      ),
    );
    expect(told).toEqual([['max builtin'], ['max builtin']]);
  });
});

/** Functions and classes stored on what a namespace holds, where they stand and in a function. */
const STORED = [
  'export const o: any = { f() {} }; class K { static s: any; go() {} } function g() {}',
  'o.h = () => { g(); }; o.d = {}; o.d.e = function () { o.h(); }; o["q"] = () => g();',
  'K.s = () => {}; g.x = async () => {}; K.prototype.p = function () { return this.go(); };',
  'o.n = class { m() { g(); } }; o.list = [() => g()]; o.run(() => { g(); }); (class { z() { g(); } });',
  'export function later() { o.late = () => { g(); }; K.prototype.deep = () => {}; return () => o.late(); }',
  'const both = (o.both = () => g());',
  'if (o) { o.maybe = () => { g(); }; } for (const k of [1]) { o.each = () => k; }',
  'o.h(); o.d.e(); K.s(); g.x(); new K().p(); new o.n().m(); o.late(); both();',
];

it('what is stored on an object, a class or a function it holds is as at the top level', async () => {
  const [inside, alone] = await Promise.all([
    graphOf({ 'lib.ts': ['export namespace A {', ...STORED, '}'].join('\n') }),
    graphOf({ 'lib.ts': ['', ...STORED, ''].join('\n') }),
  ]);
  const ids = inside.nodes.map(({ id }) => id);
  expect(ids.filter((id) => id.startsWith('file:') && id.includes('A/'))).toEqual([]);
  expect(shapeOf(inside)).toEqual(shapeOf(alone));
});

// ── From another file ──

const LIB = [
  'export namespace A {',
  '  export function f() { hit("lib.ts/A/f()."); }',
  '  export namespace B {',
  '    export function g() { hit("lib.ts/A/B/g()."); }',
  '    export class Q { m() { hit("lib.ts/A/B/Q#m()."); } static s() { hit("lib.ts/A/B/Q#s()."); } }',
  '  }',
  '}',
  'export class K { static s() { hit("lib.ts/K#s()."); } }',
  'export namespace K { export function t() { hit("lib.ts/K/t()."); } }',
  'namespace D { export function h() { hit("lib.ts/D/h()."); } }',
  'export { D, D as Again };',
  'export default D;',
].join('\n');

const USER = [
  "import { A, K, D, Again } from './lib';",
  "import * as NS from './lib';",
  "import Def from './lib';",
  "import { A as Through } from './index';",
  'A.f(); A.B.g(); new A.B.Q().m(); A.B.Q.s(); K.t(); K.s();',
  'NS.A.f(); NS.A.B.g(); NS.K.t(); new NS.A.B.Q().m();',
  'D.h(); Again.h(); Def.h(); Through.f(); Through.B.g();',
  'class P extends A.B.Q { n() { hit("main.ts/P#n()."); this.m(); super.m(); } }',
  'new P().n(); new P().m(); P.s();',
  '[1].map(A.f); [2].map(A.B.Q.s);',
].join('\n');

const USER_LINKS = [
  '5 f -> lib.ts/A/f().',
  '5 g -> lib.ts/A/B/g().',
  '5 Q -> lib.ts/A/B/Q#',
  '5 m -> lib.ts/A/B/Q#m().',
  '5 s -> lib.ts/A/B/Q#s().',
  '5 t -> lib.ts/K/t().',
  '5 s -> lib.ts/K#s().',
  '6 f -> lib.ts/A/f().',
  '6 g -> lib.ts/A/B/g().',
  '6 t -> lib.ts/K/t().',
  '6 Q -> lib.ts/A/B/Q#',
  '6 m -> lib.ts/A/B/Q#m().',
  '7 h -> lib.ts/D/h().',
  '7 h -> lib.ts/D/h().',
  '7 h -> lib.ts/D/h().',
  '7 f -> lib.ts/A/f().',
  '7 g -> lib.ts/A/B/g().',
  '8 m -> lib.ts/A/B/Q#m().',
  '8 m -> lib.ts/A/B/Q#m().',
  '9 P -> main.ts/P#',
  '9 n -> main.ts/P#n().',
  '9 P -> main.ts/P#',
  '9 m -> lib.ts/A/B/Q#m().',
  '9 s -> lib.ts/A/B/Q#s().',
  '10 map -> ?',
  '10 map -> ?',
];

describe('from another file', () => {
  const files = { 'lib.ts': LIB, 'index.ts': "export { A } from './lib';", 'main.ts': USER };

  it('Node runs the function of each link', () => {
    expect(idle(USER_LINKS, ran(files, 'main'))).toEqual([]);
  });

  it('calls, the base, the uses and the imports', async () => {
    const graph = await graphOf(files);
    expect(callsIn(graph, 'main.ts')).toEqual(USER_LINKS);
    expect(edgesOf(graph, 'INHERITS_FROM', 'main.ts')).toEqual([
      'file:main.ts:TYPE_DECL:P -> lib.ts/A/B/Q#',
    ]);
    // `K.s()` uses the class K too, as one at the top level: K twice on line 5 and once on 6, Q on 5 and 10, P on 9.
    expect(edgesOf(graph, 'REFERENCES', 'main.ts')).toEqual([
      'file:main.ts:MODULE:$root -> lib.ts/A/B/Q#',
      'file:main.ts:MODULE:$root -> lib.ts/A/B/Q#',
      'file:main.ts:MODULE:$root -> lib.ts/A/B/Q#s().',
      'file:main.ts:MODULE:$root -> lib.ts/A/f().',
      'file:main.ts:MODULE:$root -> lib.ts/K#',
      'file:main.ts:MODULE:$root -> lib.ts/K#',
      'file:main.ts:MODULE:$root -> lib.ts/K#',
      'file:main.ts:MODULE:$root -> main.ts/P#',
    ]);
    expect(importsIn(graph, 'main.ts')).toEqual([
      'A -> lib.ts/A.',
      'K -> lib.ts/K#',
      'D -> lib.ts/D.',
      'Again -> lib.ts/D.',
      'NS ? module-binding',
      'Def -> lib.ts/D.',
      'Through -> lib.ts/A.',
    ]);
    expect(importsIn(graph, 'index.ts')).toEqual(['A -> lib.ts/A.']);
  });

  it.each([
    [
      'what the namespace does not export',
      'export namespace A { function f() {} export const x = 1; }',
    ],
    ['a declared namespace', 'export declare namespace A { function f(): void; }'],
  ])('%s is not guessed', async (_what, lib) => {
    const main = "import { A } from './lib';\nimport * as NS from './lib';\nA.f(); NS.A.f();";
    const calls = callsIn(await graphOf({ 'lib.ts': lib, 'main.ts': main }), 'main.ts');
    expect(calls).toEqual(['3 f -> ?', '3 f -> ?']);
  });
});

it('an `import` in a namespace of what another file holds is not a name around it', async () => {
  const graph = await graphOf({
    'lib.ts': 'export namespace N { export function f() {} }',
    'main.ts':
      "import { N } from './lib'; function g() {}\nnamespace A { import g = N.f; g(); }\ng();",
  });
  // The first is N.f, which the coverage row 'import alias' says is not linked.
  expect(callsIn(graph, 'main.ts')).toEqual(['2 g -> ?', '3 g -> main.ts/g().']);
});

// As at the top level: an import of a name with two definers is linked to neither (decision 193).
it('a function beside a type of its name is not linked from another file', async () => {
  const graph = await graphOf({
    'lib.ts': 'export namespace A { export interface f { a: 1 } export function f() {} }',
    'main.ts': "import { A } from './lib';\nA.f();",
  });
  expect(callsIn(graph, 'main.ts')).toEqual(['2 f -> ?']);
});

describe('a name that the file imports, in a namespace', () => {
  const files = {
    'lib.ts':
      'export function h() { hit("lib.ts/h()."); } export class B { m() { hit("lib.ts/B#m()."); } }',
    'main.ts': [
      "import { h, B } from './lib';",
      'namespace A { export class Q extends B {} export function f() { hit("main.ts/A/f()."); h(); } h(); [1].map(h); new Q().m(); f(); }',
      'namespace C { function h() { hit("main.ts/C/h()."); } h(); }',
    ].join('\n'),
  };
  const links = [
    '2 h -> lib.ts/h().',
    '2 h -> lib.ts/h().',
    '2 map -> ?',
    '2 Q -> main.ts/A/Q#',
    '2 m -> lib.ts/B#m().',
    '2 f -> main.ts/A/f().',
    '3 h -> main.ts/C/h().',
  ];

  it('Node runs the function of each link', () => {
    expect(idle(links, ran(files, 'main'))).toEqual([]);
  });

  it('is what the import gives, but where the namespace has its own', async () => {
    const graph = await graphOf(files);
    expect(callsIn(graph, 'main.ts')).toEqual(links);
    expect(edgesOf(graph, 'INHERITS_FROM', 'main.ts')).toEqual([
      'file:main.ts:TYPE_DECL:A.Q -> lib.ts/B#',
    ]);
    expect(edgesOf(graph, 'REFERENCES', 'main.ts')).toEqual([
      'file:main.ts:MODULE:$root -> lib.ts/h().',
    ]);
  });
});

it('from another file: what a function returns, a kept namespace, an object and an enum', async () => {
  const graph = await graphOf({
    'lib.ts': [
      'export namespace A { export class Q { m() {} } export function make(): Q { return new Q(); } }',
      'export namespace A { namespace B { export function f() {} } export const o = { g() {} }; }',
      'export namespace A { export enum E { X } export namespace E { export function parse() {} } }',
    ].join('\n'),
    'main.ts': [
      "import { A } from './lib'; import * as NS from './lib'; class Q { m() {} }",
      'A.make().m(); A.B.f(); A.o.g(); A.E.parse(); NS.A.o.g();',
    ].join('\n'),
  });
  expect(callsIn(graph, 'main.ts')).toEqual([
    '2 make -> lib.ts/A/make().',
    '2 m -> lib.ts/A/Q#m().',
    '2 f -> ?',
    '2 g -> lib.ts/A/o.g().',
    '2 parse -> lib.ts/A/E/parse().',
    '2 g -> lib.ts/A/o.g().',
  ]);
});

// ── A dotted type name (decision 643) ──

const TYPES = [
  'export class Q { m() {} }',
  'export interface I { m(): void }',
  'export const o = { Q };',
  'export const lit = { Q: class { m() {} } };',
  'export namespace A { export class Q { m() {} } export interface I { m(): void } export const o = { Q }; }',
].join('\n');

it.each([
  ['with type arguments', 'function f(s: ns.G<number>) { s.m(); }', 'G#m().'],
  [
    'a type parameter named as the head is no namespace',
    'function f<ns>(s: ns.Q) { s.m(); }',
    'Q#m().',
  ],
  [
    'on `this` is no name of the file',
    'class Q { m() {} } function f(this: any) { new this.Q().m(); }',
    undefined,
  ],
  [
    'a `var` out of a block with its own head',
    'function f() { { const ns = load(); var s = new ns.Q(); } s.m(); }',
    undefined,
  ],
])('a dotted name %s', async (_what, code, target) => {
  const graph = await graphOf({
    'lib.ts': 'export class Q { m() {} }\nexport class G<T> { m() {} }',
    'main.ts': `import * as ns from './lib';\n${code}`,
  });
  const calls = callsIn(graph, 'main.ts').filter((line) => line.startsWith('2 m '));
  expect(calls).toEqual([`2 m -> ${target === undefined ? '?' : `lib.ts/${target}`}`]);
});

// Decision 520's rule, which decision 643 leaves as it is: a JavaScript file has no type names, only values.
it('in a JavaScript file a class on an imported object types a receiver, as before', async () => {
  const graph = await graphOf({
    'lib.cjs': 'class Q { m() {} }\nmodule.exports = { Q };',
    'esm.js': 'export class Q { m() {} }\nexport const o = { Q };',
    'main.js': [
      "import lib from './lib.cjs'; import { o } from './esm.js';",
      'new lib.Q().m();',
      'new o.Q().m();',
    ].join('\n'),
  });
  expect(callsIn(graph, 'main.js')).toEqual([
    '2 Q -> lib.cjs/Q#',
    '2 m -> lib.cjs/Q#m().',
    '3 Q -> esm.js/Q#',
    '3 m -> esm.js/Q#m().',
  ]);
});

describe('a type of a namespace of types alone, which has no node', () => {
  const files = {
    'lib.ts': [
      'export namespace A { export interface I { m(): void } interface Kept { m(): void } export namespace B { export interface J { m(): void } } }',
      'export declare namespace D { interface I { m(): void } }',
      'namespace L { export interface I { m(): void } }',
      'export { L, L as Again };',
      'export default L;',
      'export namespace V { export const v = 1; export namespace T { export interface I { m(): void } } }',
    ].join('\n'),
    'index.ts': "export { A } from './lib';",
    'star.ts': "export * from './lib';",
    'held.ts': "import { A } from './lib';\nexport { A };",
  };
  const answers = async (head: string, type: string): Promise<string[]> => {
    const main = `${head}\nexport function f(s: ${type}) { s.m(); }`;
    return callsIn(await graphOf({ ...files, 'main.ts': main }), 'main.ts');
  };

  it.each([
    ["import { A } from './lib';", 'A.I', 'A/I#m().'],
    ["import type { A } from './lib';", 'A.I | undefined', 'A/I#m().'],
    ["import { A as X } from './lib';", 'X.I', 'A/I#m().'],
    ["import { A } from './lib';", 'A.B.J', 'A/B/J#m().'],
    ["import { D } from './lib';", 'D.I', 'D/I#m().'],
    ["import { L } from './lib';", 'L.I', 'L/I#m().'],
    ["import { Again } from './lib';", 'Again.I', 'L/I#m().'],
    ["import Def from './lib';", 'Def.I', 'L/I#m().'],
    ["import * as ns from './lib';", 'ns.A.I', 'A/I#m().'],
    ["import * as ns from './lib';", 'ns.A.B.J', 'A/B/J#m().'],
    ["import * as ns from './lib';", 'ns.V.T.I', 'V/T/I#m().'],
    ["import { A } from './index';", 'A.I', 'A/I#m().'],
    ["import { A } from './star';", 'A.I', 'A/I#m().'],
    ["import { A } from './held';", 'A.I', 'A/I#m().'],
    ["import * as ns from './index';", 'ns.A.I', 'A/I#m().'],
  ])('%s %s', async (head, type, target) => {
    expect(await answers(head, type)).toEqual([`2 m -> lib.ts/${target}`]);
  });

  it.each([
    ["import { A } from './lib';", 'A.Kept'],
    ["import { A } from './lib';", 'A.Missing'],
    ["import { A } from './lib';", 'A.B.Missing'],
    ["import * as ns from './lib';", 'ns.A.Missing'],
    ["import { V } from './lib';", 'V.A.I'],
    ["import { L } from './lib'; import { L } from './other';", 'L.I'],
    ["import { A } from './missing';", 'A.I'],
    ['', 'A.I'],
  ])('not read: %s %s', async (head, type) => {
    expect(await answers(head, type)).toEqual(['2 m -> ?']);
  });

  it('is a base whose members the type inherits', async () => {
    const main = [
      "import { A } from './lib'; import * as ns from './lib';",
      'interface P extends A.I {} export function f(p: P) { p.m(); }',
      'interface R extends ns.A.B.J {} export function g(r: R) { r.m(); }',
      'namespace L { export interface I { m(): void } } interface T extends L.I {} export function h(t: T) { t.m(); }',
    ].join('\n');
    expect(callsIn(await graphOf({ ...files, 'main.ts': main }), 'main.ts')).toEqual([
      '2 m -> lib.ts/A/I#m().',
      '3 m -> lib.ts/A/B/J#m().',
      '4 m -> main.ts/L/I#m().',
    ]);
  });

  it('nor is the namespace called, extended or read as a value', async () => {
    const main = "import { A } from './lib';\nA(); A.I(); class P extends A {} [1].map(A);";
    const graph = await graphOf({ ...files, 'main.ts': main });
    expect(callsIn(graph, 'main.ts')).toEqual(['2 A -> ?', '2 I -> ?', '2 map -> ?']);
    expect(edgesOf(graph, 'INHERITS_FROM', 'main.ts')).toEqual([]);
    expect(edgesOf(graph, 'REFERENCES', 'main.ts')).toEqual([]);
    expect(importsIn(graph, 'main.ts')).toEqual(['A ? type-only-namespace']);
  });
});

describe('a class or an interface by a dotted name', () => {
  const HEAD = "import { A, Q, o, lit } from './lib'; import * as ns from './lib';";
  const answers = async (code: string): Promise<string[]> => {
    const graph = await graphOf({ 'lib.ts': TYPES, 'main.ts': `${HEAD}\n${code}` });
    return callsIn(graph, 'main.ts').filter((line) => line.startsWith('2 m '));
  };

  it.each([
    ['new ns.Q().m();', 'Q#m().'],
    ['const q = new ns.Q(); q.m();', 'Q#m().'],
    ['function f(s: ns.Q) { s.m(); }', 'Q#m().'],
    ['function f(s: ns.I | undefined) { s?.m(); }', 'I#m().'],
    ['class P { s: ns.Q; k() { this.s.m(); } }', 'Q#m().'],
    ['class P extends ns.Q { k() { this.m(); } }', 'Q#m().'],
    ['class P extends ns.Q { k() { super.m(); } }', 'Q#m().'],
    ['function make(): ns.Q { return load(); } make().m();', 'Q#m().'],
    ['new A.Q().m();', 'A/Q#m().'],
    ['function f(s: A.I) { s.m(); }', 'A/I#m().'],
    ['class P extends A.Q { k() { this.m(); } }', 'A/Q#m().'],
    ['new ns.A.Q().m();', 'A/Q#m().'],
    ['function f(s: ns.A.I) { s.m(); }', 'A/I#m().'],
  ])('%s', async (code, target) => {
    expect(await answers(code)).toEqual([`2 m -> lib.ts/${target}`]);
  });

  // The head is another value than a namespace, or the name is another declaration's, or there is none.
  it.each([
    'new o.Q().m();',
    'new lit.Q().m();',
    'new ns.o.Q().m();',
    'new A.o.Q().m();',
    'const p = { Q }; new p.Q().m();',
    'function f(s: typeof o.Q) { s.m(); }',
    'class P extends o.Q { k() { this.m(); } }',
    'class P extends lit.Q { k() { super.m(); } }',
    'function f(ns: any) { new ns.Q().m(); }',
    'function f() { const A = load(); new A.Q().m(); }',
    'new ns.Missing().m();',
    'function f(s: ns.Missing) { s.m(); }',
    'function f(s: A.Missing) { s.m(); }',
    'class P extends ns.Missing { k() { this.m(); } }',
  ])('not read: %s', async (code) => {
    expect(await answers(code)).toEqual(['2 m -> ?']);
  });

  it('that names nothing keeps its reason', async () => {
    const code = 'new ns.Missing().m(); class P extends ns.Missing {}';
    const { nodes } = await graphOf({ 'lib.ts': TYPES, 'main.ts': `${HEAD}\n${code}` });
    const told = nodes.flatMap(({ type, data = {} }) => {
      if (data['file'] !== 'main.ts') return [];
      if (type === 'CALL')
        return [`${String(data['callee_name'])} ${String(data['resolution_reason'])}`];
      return type === 'TYPE_DECL'
        ? listed(data['base_resolution_reason']).map((r) => `P ${r}`)
        : [];
    });
    expect(told.toSorted()).toEqual([
      'Missing no-definition',
      'P no-definition',
      'm receiver-unknown',
    ]);
  });
});

// ── `namespace util { … }` and its twin `const util = { … }` (decision 642, Q1) ──

const TWINS = [
  [
    'a namespace',
    'export namespace util { export function f() {} export const g = () => {}; }',
    '/',
  ],
  ['the object it could be', 'export const util = { f() {}, g: () => {} };', '.'],
] as const;

/** A use of util, and the calls and uses it makes: `f` and `g` are util's. */
const USES: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ["import { util } from './lib'; util.f();", ['f -> f'], []],
  ["import { util as u } from './lib'; u.g();", ['g -> g'], []],
  ["import * as NS from './lib'; NS.util.f();", ['f -> f'], []],
  ["import util from './lib'; util.f();", ['f -> f'], []],
  ["import { util } from './index'; util.f();", ['f -> f'], []],
  ["import { again } from './index'; again.g();", ['g -> g'], []],
  ["import { util } from './star'; util.f();", ['f -> f'], []],
  ["import { util } from './held'; util.f();", ['f -> f'], []],
  ["import { util } from './lib'; function k() { util.f(); }", ['f -> f'], []],
  ["import { util } from './lib'; export const run = () => util.g();", ['g -> g'], []],
  ["import { util } from './lib'; const v = { util }; v.util.f();", ['f -> f'], []],
  ["import { util } from './lib'; util?.f();", ['f -> f'], []],
  ["import { util } from './lib'; const h = util.f; h();", ['h -> main.ts/h.'], ['f']],
  ["import { util } from './lib'; [1].map(util.g);", ['map -> ?'], ['g']],
];

describe.each(TWINS)('%s', (_what, lib, joint) => {
  const files = {
    'lib.ts': `${lib}\nexport default util;`,
    'index.ts': "export { util, util as again } from './lib';",
    'star.ts': "export * from './lib';",
    'held.ts': "import { util } from './lib';\nexport { util };",
  };
  const full = (name: string): string =>
    /^[fg]$/.test(name) ? `lib.ts/util${joint}${name}().` : name;

  it.each(USES)('%s', async (main, calls, uses) => {
    const graph = await graphOf({ ...files, 'main.ts': main });
    const links = calls.map((line) => line.split(' -> '));
    expect(callsIn(graph, 'main.ts')).toEqual(
      links.map(([callee = '', target = '']) => `1 ${callee} -> ${full(target)}`),
    );
    expect(edgesOf(graph, 'REFERENCES', 'main.ts')).toEqual(
      uses.map((name) => `file:main.ts:MODULE:$root -> ${full(name)}`),
    );
  });

  it('is what an import, a re-export and a default export of it name', async () => {
    const graph = await graphOf({ ...files, 'main.ts': "import all, { util } from './lib';" });
    expect(importsIn(graph, 'main.ts')).toEqual(['all -> lib.ts/util.', 'util -> lib.ts/util.']);
    expect(importsIn(graph, 'index.ts')).toEqual(['util -> lib.ts/util.', 'again -> lib.ts/util.']);
    expect(importsIn(graph, 'held.ts')).toEqual(['util -> lib.ts/util.']);
  });
});

// ── An import of a namespace with no value (decision 642, Q2) ──

describe('an import of a namespace that has no value says why it has no target', () => {
  const ALONE = 'type-only-namespace';
  it.each([
    ['types', 'export namespace T { export type X = 1; export interface I { m(): void } }', ALONE],
    ['nothing', 'export namespace T {}', ALONE],
    [
      'namespaces of types',
      'export namespace T { export namespace M { export type X = 1 } }',
      ALONE,
    ],
    ['types, by `export { T }`', 'namespace T { export type X = 1 }\nexport { T };', ALONE],
    ['types, by another name', 'namespace L { export type X = 1 }\nexport { L as T };', ALONE],
    ['declared types', 'export declare namespace T { type X = 1 }', ALONE],
    [
      'types, in two declarations',
      'export namespace T { export type X = 1 }\nexport namespace T { export type Y = 1 }',
      ALONE,
    ],
    // A value that is only declared is no miss of a type: the row 'ambient declaration' names it.
    ['a declared value', 'export declare namespace T { const v: 1 }', 'no-definition'],
    [
      'a declared value in one of two',
      'export declare namespace T { type X = 1 }\nexport declare namespace T { const v: 1 }',
      'no-definition',
    ],
    ['types, not exported', 'namespace T { export type X = 1 }\nexport {};', 'name-not-exported'],
  ])('%s', async (_what, lib, reason) => {
    const graph = await graphOf({
      'lib.ts': lib,
      'index.ts': "export { T } from './lib';",
      'star.ts': "export * from './lib';",
      'main.ts':
        "import { T } from './lib';\nimport type { T as U } from './lib';\nimport { type T as V } from './index';\nimport { T as W } from './star';",
    });
    expect(importsIn(graph, 'index.ts')).toEqual([`T ? ${reason}`]);
    expect(importsIn(graph, 'main.ts')).toEqual(
      ['T', 'U', 'V', 'W'].map((name) => `${name} ? ${reason}`),
    );
  });

  it('as the default export, and through an import that the module exports again', async () => {
    const graph = await graphOf({
      'lib.ts': 'namespace T { export type X = 1 }\nexport default T;',
      'held.ts': "import T from './lib';\nexport { T };",
      'main.ts': "import D from './lib';\nimport { T } from './held';",
    });
    expect(importsIn(graph, 'main.ts')).toEqual([`D ? ${ALONE}`, `T ? ${ALONE}`]);
  });

  // The name is then another declaration's too, and that is what an import links to.
  it.each([
    ['an interface', 'export interface T { a: 1 }', 'T#'],
    ['a type', 'export type T = 1;', 'T#'],
    ['a class', 'export class T {}', 'T#'],
    ['an enum', 'export enum T { A }', 'T#'],
    ['a function', 'export function T() {}', 'T().'],
    ['a namespace with a value', 'export namespace T { export const x = 1; }', 'T.'],
  ])('beside %s of its name it is that', async (_what, other, target) => {
    const lib = `${other}\nexport namespace T { export type X = 1 }`;
    const main = "import { T } from './lib';";
    const graph = await graphOf({ 'lib.ts': lib, 'main.ts': main });
    expect(importsIn(graph, 'main.ts')).toEqual([`T -> lib.ts/${target}`]);
  });

  it.each([
    [
      'a variable, by a clause',
      'const T = 1; namespace T { export type X = 1 }\nexport { T };',
      'T.',
    ],
    [
      'an interface after it',
      'export namespace T { export type X = 1 }\nexport interface T { a: 1 }',
      'T#',
    ],
  ])('beside %s, it is that', async (_what, lib, target) => {
    const main = "import { T } from './lib';";
    const graph = await graphOf({ 'lib.ts': lib, 'main.ts': main });
    expect(importsIn(graph, 'main.ts')).toEqual([`T -> lib.ts/${target}`]);
  });
});

// One name, one answer: a second declaration of it would leave an import of the type with two (decision 193).
it('a namespace with a value beside a type of its name: the import names the type, the call its function', async () => {
  const graph = await graphOf({
    'lib.ts': [
      'export interface Foo { a: string; make(): void }',
      'export namespace Foo { export function make(): Foo { return { a: "", make }; } }',
      'export type Bar = string;',
      'export namespace Bar { export const of = () => ""; }',
    ].join('\n'),
    'main.ts':
      "import { Foo, Bar } from './lib';\nimport * as NS from './lib';\nFoo.make(); Bar.of(); NS.Foo.make();",
  });
  expect(importsIn(graph, 'main.ts').slice(0, 2)).toEqual([
    'Foo -> lib.ts/Foo#',
    'Bar -> lib.ts/Bar#',
  ]);
  expect(callsIn(graph, 'main.ts')).toEqual([
    '3 make -> lib.ts/Foo/make().',
    '3 of -> lib.ts/Bar/of().',
    '3 make -> lib.ts/Foo/make().',
  ]);
});
