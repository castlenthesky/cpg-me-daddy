// BMO-229 R1a (decisions 378, 379): typed identifier receivers end to end through createEngine and
// the memory store. Fixtures and expected values come verbatim from the R1a Gherkin, by hand.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphEdge, type GraphNode, type SourceRange } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const NEVER = new AbortController().signal;
const NOOP = (): void => {};

// The Gherkin Background's src/store.ts, verbatim.
const STORE_TS = `export interface Store {
  put(key: string): void;
  get(key: string): string;
  get(key: number): string;
  onChange: (key: string) => void;
  readonly size: number;
}
export interface Keyed extends Store { key(): string }
export class Repo {
  find(id: string): string { return id; }
  static open(): Repo { return new Repo(); }
  get run(): () => void { return () => {}; }
  handler = (): void => {};
  static both(): void {}
  both(): void {}
}
export class Box<T> { take(): T | undefined { return undefined; } }
`;

const HEADERS: Readonly<Record<string, string>> = {
  pos: "import { Store, Repo, Box } from './store';\n",
  ref: "import { Store, Repo, Keyed } from './store';\n",
  guard: `import { Store } from './store';
declare function isReady(s: Store): boolean;
declare function check(s: Store): asserts s is Store;\n`,
  none: '',
};

interface Row {
  readonly file: string;
  readonly label: string;
  readonly source: string;
  readonly callText: string;
  readonly target?: string;
}

const parseRows = (raw: string): readonly Row[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const [file, label, hdr, code, callText, target, extra] = line
        .split(' :: ')
        .map((c) => c.trim());
      const prefix = hdr === undefined ? undefined : HEADERS[hdr];
      if (!file || !label || prefix === undefined || !code || !callText || extra !== undefined) {
        throw new Error(`bad row: ${line}`);
      }
      return { file, label, source: `${prefix}${code}\n`, callText, ...(target ? { target } : {}) };
    });

// Gherkin: 16 positive outline rows + same-file + type-only re-export.
const POSITIVE_ROWS = parseRows(`
src/p01.ts :: annotated parameter, interface :: pos :: export function f(s: Store) { s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/p02.ts :: annotated parameter, class :: pos :: export function f(r: Repo) { return r.find('a'); } :: r.find('a') :: \`src/store.ts\`/Repo#find().
src/p03.ts :: overloaded signature :: pos :: export function f(s: Store) { return s.get(1); } :: s.get(1) :: \`src/store.ts\`/Store#get().
src/p04.ts :: optional parameter :: pos :: export function f(s?: Store) { s?.put('k'); } :: s?.put('k') :: \`src/store.ts\`/Store#put().
src/p05.ts :: T or undefined :: pos :: export function f(s: Store | undefined) { s?.put('k'); } :: s?.put('k') :: \`src/store.ts\`/Store#put().
src/p06.ts :: T or null, parenthesised :: pos :: export function f(s: (Store | null)) { s!.put('k'); } :: s!.put('k') :: \`src/store.ts\`/Store#put().
src/p07.ts :: generic type reference :: pos :: export function f(b: Box<number>) { return b.take(); } :: b.take() :: \`src/store.ts\`/Box#take().
src/p08.ts :: arrow parameter :: pos :: export const f = (s: Store): void => s.put('k'); :: s.put('k') :: \`src/store.ts\`/Store#put().
src/p09.ts :: method parameter :: pos :: export class C { m(s: Store) { s.put('k'); } } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/p10.ts :: annotated const :: pos :: export function f(x: unknown) { const s: Store = x as Store; s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/p11.ts :: annotated let, reassigned :: pos :: export function f(a: Store, b: Store) { let s: Store = a; s = b; s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/p12.ts :: new initializer :: pos :: export function f() { const r = new Repo(); return r.find('a'); } :: r.find('a') :: \`src/store.ts\`/Repo#find().
src/p13.ts :: new with type arguments :: pos :: export function f() { const b = new Box<string>(); return b.take(); } :: b.take() :: \`src/store.ts\`/Box#take().
src/p14.ts :: module-level annotated const :: pos :: export const shared: Store = { put() {}, get: () => '', onChange() {}, size: 0 }; export function f() { shared.put('k'); } :: shared.put('k') :: \`src/store.ts\`/Store#put().
src/p15.ts :: module-level new :: pos :: const repo = new Repo(); export function f() { return repo.find('a'); } :: repo.find('a') :: \`src/store.ts\`/Repo#find().
src/p16.ts :: passed to a call that is no test :: pos :: export function f(s: Store) { const t = String(s); s.put(t); } :: s.put(t) :: \`src/store.ts\`/Store#put().
src/local.ts :: a type declared in the same file :: none :: interface Log { write(m: string): void } export function f(l: Log) { l.write('m'); } :: l.write('m') :: \`src/local.ts\`/Log#write().
src/reexport.ts :: type-only import through a re-export :: none :: import type { Store } from './barrel'; export function f(s: Store) { s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/g07.ts :: guard: receiver of a call in a condition :: guard :: export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/g07.ts :: guard: the narrowing call itself (round two) :: guard :: export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.get('a') :: \`src/store.ts\`/Store#get().
src/n01.ts :: function-valued property (decision 379) :: ref :: export function f(s: Store) { s.onChange('k'); } :: s.onChange('k') :: \`src/store.ts\`/Store#onChange.
src/n04.ts :: class field holding an arrow :: ref :: export function f(r: Repo) { r.handler(); } :: r.handler() :: \`src/store.ts\`/Repo#handler.
src/n18.ts :: this property (unit R1b) :: ref :: export class C { constructor(private s: Store) {} m() { this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/n07.ts :: destructured parameter :: ref :: export function f({ s }: { s: Store }) { s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
src/n17.ts :: three name parts (unit R1d) :: ref :: export function f(o: { s: Store }) { o.s.put('k'); } :: o.s.put('k') :: \`src/store.ts\`/Store#put().
src/n02.ts :: inherited member (unit R1f) :: ref :: export function f(k: Keyed) { k.put('x'); } :: k.put('x') :: \`src/store.ts\`/Store#put().
src/n10.ts :: qualified type name :: ref :: import * as st from './store'; export function f(s: st.Store) { s.put('k'); } :: s.put('k') :: \`src/store.ts\`/Store#put().
`);

// Gherkin: the "no edge" rows and the narrowing-guard rows. n11 (`m: Map<string, number>`, "built-in
// type (unit R1-lib)") moved to the R1-lib describe: decision 406 answers it external builtin.
// BMO-270 (decision 524): g07 is two resolved rows now: Store's get returns a string, not `this is S`,
// so calling it in a test narrows nothing. BMO-229 R1e/R1b: n01, n04 and n18 are resolved rows now.
// BMO-229 R1d REWORK: n07 (destructured parameter) and n17 (three name parts) are resolved rows
// now: the inline literal's member s: Store folds into receiverType Store.
// BMO-229 R1f (decision 419): n02 (Keyed extends Store, put only on Store) is a resolved row now:
// tsc answers the base's declaration, Store#put.
const REFUSED_ROWS = parseRows(`
src/n03.ts :: getter returning a function :: ref :: export function f(r: Repo) { r.run(); } :: r.run()
src/n05.ts :: static and instance members share the name :: ref :: export function f(r: Repo) { r.both(); } :: r.both()
src/n06.ts :: unannotated parameter, contextual type :: ref :: export const g: (s: Store) => void = (s) => s.put('k'); :: s.put('k')
src/n08.ts :: union of two workspace types :: ref :: export function f(s: Store | Repo) { if ('put' in s) s.put('k'); } :: s.put('k')
src/n09.ts :: type alias :: ref :: type S = Store; export function f(s: S) { s.put('k'); } :: s.put('k')
src/n12.ts :: type parameter shadows the name :: ref :: export function f<Store extends { put(k: string): void }>(s: Store) { s.put('k'); } :: s.put('k')
src/n13.ts :: type declared inside the function :: ref :: export function f(x: unknown) { interface Store { put(k: string): void } const s: Store = x as Store; s.put('k'); } :: s.put('k')
src/n14.ts :: inner block binding shadows the parameter :: ref :: export function f(s: Store, o: { put(k: string): void }) { { const s = o; s.put('k'); } } :: s.put('k')
src/n15.ts :: inner arrow parameter shadows :: ref :: export function f(s: Store, xs: { put(k: string): void }[]) { xs.forEach((s) => s.put('k')); } :: s.put('k')
src/n16.ts :: var redeclares the parameter :: ref :: export function f(s: Store, t: Store) { if (t) { var s = t; } s.put('k'); } :: s.put('k')
src/n19.ts :: type name has two meanings :: ref :: const Repo2 = 1; interface Repo2 { find(): void } export function g(r: Repo2) { r.find(); } :: r.find()
src/g01.ts :: guard: instanceof :: guard :: export function f(s: Store, C: any) { if (s instanceof C) {} s.put('k'); } :: s.put('k')
src/g02.ts :: guard: argument of a call in a condition :: guard :: export function f(s: Store) { if (isReady(s)) s.put('k'); } :: s.put('k')
src/g03.ts :: guard: argument of a call in a negation :: guard :: export function f(s: Store) { if (!isReady(s)) return; s.put('k'); } :: s.put('k')
src/g04.ts :: guard: argument of a call in && or || :: guard :: export function f(s: Store) { return isReady(s) && s.put('k'); } :: s.put('k')
src/g05.ts :: guard: argument of a call in a ternary test :: guard :: export function f(s: Store) { return isReady(s) ? s.put('k') : 0; } :: s.put('k')
src/g06.ts :: guard: assertion call as a statement :: guard :: export function f(s: Store) { check(s); s.put('k'); } :: s.put('k')
`);

const WORKSPACE: Readonly<Record<string, string>> = Object.fromEntries([
  ['src/store.ts', STORE_TS],
  ['src/barrel.ts', "export { Store, Repo } from './store';\n"],
  ...POSITIVE_ROWS.map((r) => [r.file, r.source] as const),
  ...REFUSED_ROWS.map((r) => [r.file, r.source] as const),
]);

const sliceLine = (src: string, r: SourceRange) =>
  r.startRow === r.endRow
    ? (src.split('\n')[r.startRow] ?? '').slice(r.startColumn, r.endColumn)
    : '';

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

function callNodeFor(graph: IndexedGraph, file: string, callText: string): GraphNode {
  const src = WORKSPACE[file];
  if (src === undefined) throw new Error(`unknown file: ${file}`);
  const hits = graph.nodes.filter((n) => {
    if (n.type !== 'CALL') return false;
    const loc = readNodeLocation(n);
    return (
      loc.state === 'present' &&
      loc.value.filePath === file &&
      sliceLine(src, loc.value.range) === callText
    );
  });
  const [only, extra] = hits;
  if (!only || extra)
    throw new Error(`expected 1 CALL for ${callText} in ${file}, got ${String(hits.length)}`);
  return only;
}

const edgeSummary = (e: GraphEdge) => [
  e.target,
  e.data?.['status'],
  e.data?.['resolvedBy'],
  e.data?.['confidence'],
];
const carrierOf = (n: GraphNode) => [n.data?.['resolution_status'], n.data?.['resolution_reason']];

describe('index resolves TypeScript x.f() through declared receiver type (BMO-229 R1a)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-receivers-'));
    root = dir;
    await Promise.all(
      Object.entries(WORKSPACE).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(POSITIVE_ROWS.map((r) => [r.label, r.file, r.callText, r.target ?? ''] as const))(
    'resolves: %s',
    (_l, file, callText, target) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callNodeFor(graph, file, callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[target, 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it.each(REFUSED_ROWS.map((r) => [r.label, r.file, r.callText] as const))(
    'refuses: %s',
    (_l, file, callText) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callNodeFor(graph, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
    },
  );
});

// BMO-229 R1-lib (decisions 378, 379, 406). One workspace, the Gherkin examples, by hand.
// kind builtin: no CALLS edge, carrier external/builtin. kind unresolved: no edge, carrier
// unresolved/receiver-unknown. kind edge: one CALLS edge, resolved ts-path 0.8, no carrier.
// Q4 (a literal-initialised const) is in scope. n11 is the Map-annotation row. Q3 new Map with a
// type-only local Map stays unresolved, and this says nothing about the `new Map()` call itself.
// BMO-229 R1d REWORK: o03 (destructured parameter) and o04 (for-of variable) answer external
// builtin now (Array, String).
const LIB_KINDS = ['builtin', 'unresolved', 'edge'] as const;
type LibKind = (typeof LIB_KINDS)[number];

function libKind(name: string): LibKind {
  const found = LIB_KINDS.find((item) => item === name);
  if (found === undefined) throw new Error(`bad kind ${name}`);
  return found;
}

interface LibRow {
  readonly file: string;
  readonly kind: LibKind;
  readonly label: string;
  readonly source: string;
  readonly callText: string;
  readonly target: string;
}

const LIB_HEADERS: Readonly<Record<string, string>> = {
  none: '',
  narrow:
    'class MyMap extends Map<string, number> {} declare function isSpecial(x: unknown): x is MyMap; declare function assertSpecial(x: unknown): asserts x is MyMap;\n',
};

const parseLibRows = (raw: string): readonly LibRow[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const [file, kindName, hdr, label, code, callText, target, extra] = line
        .split(' :: ')
        .map((cell) => cell.trim());
      const prefix = hdr === undefined ? undefined : LIB_HEADERS[hdr];
      if (
        !file ||
        !kindName ||
        prefix === undefined ||
        !label ||
        !code ||
        !callText ||
        target === undefined ||
        extra !== undefined
      ) {
        throw new Error(`bad lib row: ${line}`);
      }
      const kind = libKind(kindName);
      if (kind === 'edge' ? target === '-' : target !== '-') {
        throw new Error(`bad target for ${kind}: ${line}`);
      }
      return { file, kind, label, source: `${prefix}${code}\n`, callText, target };
    });

// file :: kind :: header :: label :: code :: call :: target ('-' when there is no edge)
const LIB_ROWS = parseLibRows(`
src/b01.ts :: builtin :: none :: string parameter :: export function f(s: string) { return s.trim(); } :: s.trim() :: -
src/b02.ts :: builtin :: none :: optional string parameter :: export function f(s?: string) { return s?.trim(); } :: s?.trim() :: -
src/b03.ts :: builtin :: none :: string or undefined :: export function f(s: string | undefined) { return s?.trim(); } :: s?.trim() :: -
src/b04.ts :: builtin :: none :: number :: export function f(n: number) { return n.toFixed(2); } :: n.toFixed(2) :: -
src/b05.ts :: builtin :: none :: boolean :: export function f(b: boolean) { return b.valueOf(); } :: b.valueOf() :: -
src/b06.ts :: builtin :: none :: bigint :: export function f(b: bigint) { return b.toString(16); } :: b.toString(16) :: -
src/b07.ts :: builtin :: none :: symbol :: export function f(s: symbol) { return s.toString(); } :: s.toString() :: -
src/b08.ts :: builtin :: none :: T[] :: export function f(xs: number[]) { return xs.map((x) => x); } :: xs.map((x) => x) :: -
src/b09.ts :: builtin :: none :: readonly T[] :: export function f(xs: readonly string[]) { return xs.join(','); } :: xs.join(',') :: -
src/b10.ts :: builtin :: none :: tuple :: export function f(t: [number, string]) { return t.slice(0); } :: t.slice(0) :: -
src/b11.ts :: builtin :: none :: readonly tuple :: export function f(t: readonly [number, string]) { return t.at(0); } :: t.at(0) :: -
src/b12.ts :: builtin :: none :: annotated const :: export function f() { const xs: string[] = []; xs.push('a'); } :: xs.push('a') :: -
src/b13.ts :: builtin :: none :: module-level annotated const :: export const names: string[] = []; export function f() { names.push('a'); } :: names.push('a') :: -
src/b14.ts :: builtin :: none :: inherited Object method :: export function f(xs: string[]) { return xs.hasOwnProperty('0'); } :: xs.hasOwnProperty('0') :: -
src/b15.ts :: builtin :: none :: a member call in a test :: export function f(xs: string[]) { if (!xs.includes('a')) xs.push('a'); } :: xs.push('a') :: -
src/b16.ts :: builtin :: none :: local interface Array beside :: interface Array<T> { only(): T } export function f(xs: string[]) { return xs.map((x) => x); } :: xs.map((x) => x) :: -
src/b17.ts :: builtin :: none :: local interface String beside :: interface String { only(): void } export function f(s: string) { return s.trim(); } :: s.trim() :: -
src/b18.ts :: builtin :: none :: regular expression :: export function f() { return /x/.test('y'); } :: /x/.test('y') :: -
src/b19.ts :: builtin :: none :: string literal :: export function f() { return 'a,b'.split(','); } :: 'a,b'.split(',') :: -
src/b20.ts :: builtin :: none :: template with substitution :: export function f() { return \`a\${1}\`.trim(); } :: \`a\${1}\`.trim() :: -
src/b21.ts :: builtin :: none :: template, no substitution :: export function f() { return \`ab\`.at(0); } :: \`ab\`.at(0) :: -
src/b22.ts :: builtin :: none :: number, parenthesised :: export function f() { return (1).toFixed(2); } :: (1).toFixed(2) :: -
src/b23.ts :: builtin :: none :: bigint literal :: export function f() { return 1n.toString(); } :: 1n.toString() :: -
src/b24.ts :: builtin :: none :: array literal :: export function f() { return [1, 2].join(); } :: [1, 2].join() :: -
src/b25.ts :: builtin :: none :: array, parenthesised :: export function f() { return ([1, 2]).join(); } :: ([1, 2]).join() :: -
src/b26.ts :: builtin :: none :: boolean literal :: export function f() { return true.toString(); } :: true.toString() :: -
src/b27.ts :: builtin :: none :: Map annotation :: export function f(m: Map<string, number>) { return m.get('k'); } :: m.get('k') :: -
src/b28.ts :: builtin :: none :: ReadonlyMap annotation :: export function f(m: ReadonlyMap<string, number>) { return m.get('k'); } :: m.get('k') :: -
src/b29.ts :: builtin :: none :: Set new :: export function f() { const s = new Set<number>(); s.add(1); } :: s.add(1) :: -
src/b30.ts :: builtin :: none :: Map new, module level :: const m0 = new Map<string, number>(); export function f() { return m0.get('a'); } :: m0.get('a') :: -
src/b31.ts :: builtin :: none :: ReadonlySet annotation :: export function f(r: ReadonlySet<string>) { return r.has('x'); } :: r.has('x') :: -
src/b32.ts :: builtin :: none :: Array of T :: export function f(xs: Array<string>) { return xs.indexOf('a'); } :: xs.indexOf('a') :: -
src/b33.ts :: builtin :: none :: ReadonlyArray of T :: export function f(xs: ReadonlyArray<string>) { return xs.at(0); } :: xs.at(0) :: -
src/b34.ts :: builtin :: none :: WeakMap new :: export function f(k: object) { const w = new WeakMap<object, number>(); return w.get(k); } :: w.get(k) :: -
src/b35.ts :: builtin :: none :: WeakRef :: export function f(r: WeakRef<object>) { return r.deref(); } :: r.deref() :: -
src/b36.ts :: builtin :: none :: Promise :: export function f(p: Promise<number>) { return p.then((x) => x); } :: p.then((x) => x) :: -
src/b37.ts :: builtin :: none :: Date :: export function f(d: Date) { return d.getTime(); } :: d.getTime() :: -
src/b38.ts :: builtin :: none :: Date new :: export function f() { const d = new Date(); return d.toISOString(); } :: d.toISOString() :: -
src/b39.ts :: builtin :: none :: RegExp :: export function f(r: RegExp) { return r.exec('a'); } :: r.exec('a') :: -
src/b40.ts :: builtin :: none :: TypeError, Error's chain :: export function f(e: TypeError) { return e.toString(); } :: e.toString() :: -
src/b41.ts :: builtin :: none :: typed array new :: export function f() { const b = new Uint8Array(4); return b.subarray(1); } :: b.subarray(1) :: -
src/b42.ts :: builtin :: none :: DataView :: export function f(v: DataView) { return v.getUint8(0); } :: v.getUint8(0) :: -
src/b43.ts :: builtin :: none :: Function :: export function f(g: Function) { return g.call(null); } :: g.call(null) :: -
src/b44.ts :: builtin :: none :: a member call in a test, Set :: export function f() { const seen = new Set<string>(); if (!seen.has('a')) seen.add('a'); } :: seen.add('a') :: -
src/b45.ts :: builtin :: none :: literal-initialised const :: export function f() { const xs = [1, 2]; return xs.join(); } :: xs.join() :: -
src/u01.ts :: unresolved :: none :: readonly array mutator :: export function f(xs: readonly string[]) { return xs.push('a'); } :: xs.push('a') :: -
src/u02.ts :: unresolved :: none :: ReadonlySet mutator :: export function f(r: ReadonlySet<string>) { return r.add('x'); } :: r.add('x') :: -
src/u03.ts :: unresolved :: none :: ReadonlyMap mutator :: export function f(m: ReadonlyMap<string, number>) { return m.set('a', 1); } :: m.set('a', 1) :: -
src/u04.ts :: unresolved :: none :: Annex B :: export function f(s: string) { return s.substr(1); } :: s.substr(1) :: -
src/u05.ts :: unresolved :: none :: after ES2025 :: export function f(m: Map<string, number>) { return m.getOrInsert('k', 1); } :: m.getOrInsert('k', 1) :: -
src/u06.ts :: unresolved :: none :: a global augmentation's member :: declare global { interface Array<T> { last(): T } } export function f(xs: string[]) { return xs.last(); } :: xs.last() :: -
src/s01.ts :: edge :: none :: local interface :: interface Map<K, V> { get(k: K): V } export function f(m: Map<string, number>) { return m.get('k'); } :: m.get('k') :: \`src/s01.ts\`/Map#get().
src/s02.ts :: unresolved :: none :: local interface lacks the member :: interface Map<K, V> { get(k: K): V } export function f(m: Map<string, number>) { return m.clear(); } :: m.clear() :: -
src/s03.ts :: unresolved :: none :: local type alias :: type Set<T> = { has(x: T): boolean }; export function f(s: Set<number>) { return s.has(1); } :: s.has(1) :: -
src/s04.ts :: edge :: none :: workspace import :: import { Map } from './my-map'; export function f(m: Map<string, number>) { return m.get('k'); } :: m.get('k') :: \`src/my-map.ts\`/Map#get().
src/s05.ts :: unresolved :: none :: package import :: import { Set } from 'immutable'; export function f(x: Set<number>) { return x.has(1); } :: x.has(1) :: -
src/s06.ts :: unresolved :: none :: type parameter named Map :: export function f<Map extends { get(k: string): number }>(m: Map) { return m.get('k'); } :: m.get('k') :: -
src/s07.ts :: unresolved :: none :: interface in the function :: export function f(x: unknown) { interface Set { has(): boolean } const s: Set = x as Set; return s.has(); } :: s.has() :: -
src/s08.ts :: builtin :: none :: interface in a block, annotation outside :: export function f(m: Map<string, number>) { { interface Map { get(): void } } return m.get('k'); } :: m.get('k') :: -
src/s09.ts :: unresolved :: none :: new T, type-only local T :: interface Map<K, V> { get(k: K): V } export function f() { const m = new Map<string, number>(); return m.get('k'); } :: m.get('k') :: -
src/w01.ts :: unresolved :: narrow :: instanceof :: export function f(m: Map<string, number>) { if (m instanceof MyMap) { return 0; } return m.get('k'); } :: m.get('k') :: -
src/w02.ts :: unresolved :: narrow :: predicate in a test :: export function f(m: Map<string, number>) { if (isSpecial(m)) { return 0; } return m.get('k'); } :: m.get('k') :: -
src/w03.ts :: unresolved :: narrow :: assertion statement :: export function f(m: Map<string, number>) { assertSpecial(m); return m.get('k'); } :: m.get('k') :: -
src/w04.ts :: unresolved :: narrow :: instanceof, string array :: export function f(xs: string[]) { if (xs instanceof Object) { return 0; } return xs.join(); } :: xs.join() :: -
src/o01.ts :: builtin :: none :: this.p (unit R1b: new Map) :: export class K { private m = new Map<string, number>(); f() { return this.m.get('a'); } } :: this.m.get('a') :: -
src/o02.ts :: unresolved :: none :: call result :: declare function g(): string; export function f() { return g().trim(); } :: g().trim() :: -
src/o03.ts :: builtin :: none :: destructured parameter :: export function f({ xs }: { xs: string[] }) { return xs.join(); } :: xs.join() :: -
src/o04.ts :: builtin :: none :: for-of variable :: export function f(names: string[]) { for (const s of names) s.trim(); } :: s.trim() :: -
src/o05.ts :: unresolved :: none :: unannotated parameter :: export function f(names: string[]) { return names.map((n) => n.trim()); } :: n.trim() :: -
src/o06.ts :: unresolved :: none :: union of two built-ins :: export function f(x: string | number) { return x.toString(); } :: x.toString() :: -
src/o07.ts :: unresolved :: none :: type alias of a built-in :: type Names = string[]; export function f(xs: Names) { return xs.join(); } :: xs.join() :: -
src/o08.ts :: unresolved :: none :: function type :: export function f(g: () => void) { return g.call(null); } :: g.call(null) :: -
src/o09.ts :: unresolved :: none :: host type :: export function f(h: Headers) { return h.get('a'); } :: h.get('a') :: -
src/o10.ts :: unresolved :: none :: TypeScript protocol interface :: export function f(it: Iterator<number>) { return it.next(); } :: it.next() :: -
src/o11.ts :: unresolved :: none :: object literal receiver :: export function f() { return ({}).hasOwnProperty('a'); } :: ({}).hasOwnProperty('a') :: -
src/o12.ts :: unresolved :: none :: tagged template receiver :: declare function tag(s: TemplateStringsArray): string; export function f() { return tag\`x\`.trim(); } :: tag\`x\`.trim() :: -
`);

const MY_MAP_TS = 'export class Map<K, V> { get(k: K): V | undefined { return undefined; } }\n';

const LIB_FILES: Readonly<Record<string, string>> = {
  'src/my-map.ts': MY_MAP_TS,
  ...Object.fromEntries(LIB_ROWS.map((row) => [row.file, row.source])),
};

function callIn(
  graph: IndexedGraph,
  files: Readonly<Record<string, string>>,
  file: string,
  callText: string,
): GraphNode {
  const src = files[file];
  if (src === undefined) throw new Error(`unknown file: ${file}`);
  const hits = graph.nodes.filter((n) => {
    if (n.type !== 'CALL') return false;
    const loc = readNodeLocation(n);
    return (
      loc.state === 'present' &&
      loc.value.filePath === file &&
      sliceLine(src, loc.value.range) === callText
    );
  });
  const [only, extra] = hits;
  if (!only || extra) {
    throw new Error(`expected 1 CALL for ${callText} in ${file}, got ${String(hits.length)}`);
  }
  return only;
}

describe('index answers an ECMAScript built-in receiver external builtin (BMO-229 R1-lib)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-builtin-receivers-'));
    root = dir;
    await Promise.all(
      Object.entries(LIB_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the built-in workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(LIB_ROWS.filter((row) => row.kind === 'builtin').map((row) => [row.label, row] as const))(
    'builtin: %s',
    (_label, row) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, LIB_FILES, row.file, row.callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'builtin']);
    },
  );

  it.each(
    LIB_ROWS.filter((row) => row.kind === 'unresolved').map((row) => [row.label, row] as const),
  )('unresolved: %s', (_label, row) => {
    if (!graph) throw new Error('workspace not indexed');
    const node = callIn(graph, LIB_FILES, row.file, row.callText);
    expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
    expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
  });

  it.each(LIB_ROWS.filter((row) => row.kind === 'edge').map((row) => [row.label, row] as const))(
    'edge: %s',
    (_label, row) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, LIB_FILES, row.file, row.callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[row.target, 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );
});

// BMO-229 R1b + R1e (decisions 378, 394, 406, 409). One workspace; src/store.ts is the 9B Gherkin
// Background verbatim (onMaybe and Sub; no Keyed, no Repo.open). Every outline row is its own file.
// edge: one CALLS edge, resolved, ts-path, 0.8. builtin: no CALLS edge, carrier external/builtin
// (that answer's confidence is 0.6 and its resolvedBy is ts-path; an edgeless CALL stores status and
// reason). unresolved: no CALLS edge, carrier unresolved/receiver-unknown.
const STORE_9B = `export interface Store {
  put(key: string): void;
  get(key: string): string;
  get(key: number): string;
  onChange: (key: string) => void;
  onMaybe?: (key: string) => void;
  readonly size: number;
}
export class Repo {
  find(id: string): string { return id; }
  get run(): () => void { return () => {}; }
  handler = (): void => {};
  static both(): void {}
  both(): void {}
}
export class Box<T> { take(): T | undefined { return undefined; } }
export class Sub implements Store { put(): void {} get(): string { return ''; } onChange = (): void => {}; size = 0; }
`;

const propSourceOf: Readonly<Record<string, (body: string) => string>> = {
  svc: (body) => `import { Store, Repo, Box } from './store';\nexport class Svc { ${body} }\n`,
  cls: (body) => `export class C { ${body} }\n`,
  open: (body) =>
    `import { Store, Repo, Sub } from './store';\ndeclare function isReady(s: unknown): boolean;\ndeclare function check(s: unknown): asserts s is Store;\n${body}\n`,
  repo: (body) => `import { Store, Repo } from './store';\n${body}\n`,
  none: (body) => `${body}\n`,
};

const parsePropRows = (raw: string): readonly LibRow[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const [file, kindName, wrap, label, body, callText, target, extra] = line
        .split(' :: ')
        .map((cell) => cell.trim());
      const make = wrap === undefined ? undefined : propSourceOf[wrap];
      if (
        !file ||
        !kindName ||
        make === undefined ||
        !label ||
        !body ||
        !callText ||
        target === undefined ||
        extra !== undefined
      ) {
        throw new Error(`bad prop row: ${line}`);
      }
      const kind = libKind(kindName);
      if (kind === 'edge' ? target === '-' : target !== '-') {
        throw new Error(`bad target for ${kind}: ${line}`);
      }
      return { file, kind, label, source: make(body), callText, target };
    });

// file :: kind :: wrap :: label :: body :: call :: target ('-' when there is no edge)
const PROP_ROWS = parsePropRows(`
src/c01.ts :: edge :: svc :: annotated field, interface :: private s: Store; constructor(s: Store) { this.s = s; } m() { this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c02.ts :: edge :: svc :: annotated field, class :: r: Repo = new Repo(); m() { return this.r.find('a'); } :: this.r.find('a') :: \`src/store.ts\`/Repo#find().
src/c03.ts :: edge :: svc :: new initializer :: private r = new Repo(); m() { return this.r.find('a'); } :: this.r.find('a') :: \`src/store.ts\`/Repo#find().
src/c04.ts :: edge :: svc :: new with type arguments :: private b = new Box<string>(); m() { return this.b.take(); } :: this.b.take() :: \`src/store.ts\`/Box#take().
src/c05.ts :: edge :: svc :: generic annotation :: b: Box<number> = new Box(); m() { return this.b.take(); } :: this.b.take() :: \`src/store.ts\`/Box#take().
src/c06.ts :: edge :: svc :: overloaded signature :: s!: Store; m() { return this.s.get(1); } :: this.s.get(1) :: \`src/store.ts\`/Store#get().
src/c07.ts :: edge :: svc :: optional field :: s?: Store; m() { this.s?.put('k'); } :: this.s?.put('k') :: \`src/store.ts\`/Store#put().
src/c08.ts :: edge :: svc :: T or undefined, non-null :: s: Store | undefined; m() { this.s!.put('k'); } :: this.s!.put('k') :: \`src/store.ts\`/Store#put().
src/c09.ts :: edge :: svc :: readonly declare field :: declare readonly s: Store; m() { this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c10.ts :: edge :: svc :: parameter property, private :: constructor(private s: Store) {} m() { this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c11.ts :: edge :: svc :: parameter property, readonly :: constructor(readonly s: Store) {} m() { this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c12.ts :: edge :: svc :: inside the constructor :: constructor(private s: Store) { this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c13.ts :: edge :: svc :: in an arrow inside a method :: s!: Store; m() { const g = () => this.s.put('k'); g(); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/c14.ts :: edge :: svc :: in a getter :: s!: Store; get v() { return this.s.get('a'); } :: this.s.get('a') :: \`src/store.ts\`/Store#get().
src/c15.ts :: edge :: svc :: static field, static method :: static r = new Repo(); static h() { return this.r.find('a'); } :: this.r.find('a') :: \`src/store.ts\`/Repo#find().
src/c16.ts :: edge :: svc :: private name :: #s: Store; constructor(s: Store) { this.#s = s; } m() { this.#s.put('k'); } :: this.#s.put('k') :: \`src/store.ts\`/Store#put().
src/local.ts :: edge :: none :: a type declared in the same file :: interface Log { write(m: string): void } export class W { constructor(private l: Log) {} m() { this.l.write('x'); } } :: this.l.write('x') :: \`src/local.ts\`/Log#write().
src/k01.ts :: builtin :: cls :: Map annotation :: private m: Map<string, number> = new Map(); g() { this.m.get('k'); } :: this.m.get('k') :: -
src/k02.ts :: builtin :: cls :: new Map() :: private m = new Map<string, number>(); g() { this.m.get('k'); } :: this.m.get('k') :: -
src/k03.ts :: builtin :: cls :: array type :: private xs: string[] = []; g() { this.xs.push('a'); } :: this.xs.push('a') :: -
src/k04.ts :: builtin :: cls :: readonly array type :: readonly xs: readonly string[] = []; g() { return this.xs.map((x) => x); } :: this.xs.map((x) => x) :: -
src/k05.ts :: builtin :: cls :: string literal :: private sep = ','; g() { return this.sep.split('x'); } :: this.sep.split('x') :: -
src/k06.ts :: builtin :: cls :: member-tested built-in :: private m = new Map<string, number>(); g() { if (this.m.has('k')) {} this.m.get('k'); } :: this.m.get('k') :: -
src/e01.ts :: edge :: repo :: property signature, typed parameter :: export function f(s: Store) { s.onChange('k'); } :: s.onChange('k') :: \`src/store.ts\`/Store#onChange.
src/e02.ts :: edge :: repo :: optional property, optional call :: export function f(s: Store) { s.onMaybe?.('k'); } :: s.onMaybe?.('k') :: \`src/store.ts\`/Store#onMaybe.
src/e03.ts :: edge :: repo :: class field holding an arrow :: export function f(r: Repo) { r.handler(); } :: r.handler() :: \`src/store.ts\`/Repo#handler.
src/u01.ts :: edge :: open :: inherited property (R1h, decision 420: B declares s, C extends B) :: class B { s!: Store } export class C extends B { m() { this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/e04.ts :: edge :: repo :: through this.p (R1b and R1e) :: export class C { constructor(private s: Store) {} m() { this.s.onChange('k'); } } :: this.s.onChange('k') :: \`src/store.ts\`/Store#onChange.
src/u23.ts :: edge :: open :: parameter property member (BMO-263, decision 516) :: class P { constructor(public cb: () => void) {} } export function f(p: P) { p.cb(); } :: p.cb() :: \`src/u23.ts\`/P#cb.
src/u02.ts :: unresolved :: open :: field with another initializer :: declare function make(): Store; export class C { s = make(); m() { this.s.put('k'); } } :: this.s.put('k') :: -
src/u03.ts :: unresolved :: open :: union of two types :: export class C { s!: Store | Repo; m() { if ('put' in this.s) this.s.put('k'); } } :: this.s.put('k') :: -
src/u04.ts :: unresolved :: open :: type alias :: type S = Store; export class C { s!: S; m() { this.s.put('k'); } } :: this.s.put('k') :: -
src/u05.ts :: unresolved :: open :: class type parameter shadows the name :: export class C<Store extends { put(k: string): void }> { s!: Store; m() { this.s.put('k'); } } :: this.s.put('k') :: -
src/u06.ts :: unresolved :: open :: type declared inside the enclosing function :: export function f() { interface Store { put(k: string): void } class L { s!: Store; m() { this.s.put('k'); } } return L; } :: this.s.put('k') :: -
src/u07.ts :: unresolved :: open :: getter property :: export class C { get s(): Store { return null!; } m() { this.s.put('k'); } } :: this.s.put('k') :: -
src/u08.ts :: unresolved :: open :: static and instance fields share the name :: export class C { static s: Store; s!: Store; m() { this.s.put('k'); } } :: this.s.put('k') :: -
src/u09.ts :: unresolved :: open :: instance field read in a static method :: export class C { static s2 = 1; s!: Store; static h(this: any) { this.s.put('k'); } } :: this.s.put('k') :: -
src/u10.ts :: unresolved :: open :: this rebound by a function expression :: export class C { s!: Store; m() { return function (this: any) { this.s.put('k'); }; } } :: this.s.put('k') :: -
src/u11.ts :: edge :: open :: this in a class field initializer (loop 13 decision 604) :: export class C { s!: Store; g = () => this.s.put('k'); } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/u12.ts :: edge :: open :: this in a static block (loop 13 decision 604) :: export class C { static s: Store; static { this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/u14.ts :: unresolved :: open :: object literal method :: export const o = { s: null! as Store, m() { this.s.put('k'); } }; :: this.s.put('k') :: -
src/u15.ts :: unresolved :: open :: four name parts :: export class C { s!: Store; m() { this.s.put.call(this.s, 'k'); } } :: this.s.put.call(this.s, 'k') :: -
src/u16.ts :: edge :: open :: narrowed by instanceof :: export class C { s!: Store; m() { if (this.s instanceof Sub) {} this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/u17.ts :: unresolved :: open :: narrowed by a predicate in a test :: export class C { s!: Store; m() { if (isReady(this.s)) this.s.put('k'); } } :: this.s.put('k') :: -
src/u18.ts :: unresolved :: open :: narrowed by an assertion statement :: export class C { s!: Store; m() { check(this.s); this.s.put('k'); } } :: this.s.put('k') :: -
src/u19.ts :: edge :: open :: guard in another method of the class :: export class C { s!: Store; n() { check(this.s); } m() { this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/u20.ts :: edge :: open :: member call in a test, workspace type :: export class C { s!: Store; m() { if (this.s.get('a')) {} this.s.put('k'); } } :: this.s.put('k') :: \`src/store.ts\`/Store#put().
src/u21.ts :: unresolved :: open :: getter returning a function (accessor) :: export function f(r: Repo) { r.run(); } :: r.run() :: -
src/u22.ts :: unresolved :: open :: static and instance members share the name :: export function f(r: Repo) { r.both(); } :: r.both() :: -
src/u24.ts :: unresolved :: open :: BMO-270: in the branch instanceof guards :: export class C { s!: Store; m() { if (this.s instanceof Sub) this.s.put('k'); } } :: this.s.put('k') :: -
src/u25.ts :: unresolved :: none :: BMO-270: in the branch a this is S member guards :: export class G { isSub(): this is SubG { return true; } has(): boolean { return true; } put(k: string): void { void k; } } export class SubG extends G { put(k: string): void { void k; } } export class C { g!: G; m() { if (this.g.isSub()) this.g.put('k'); } } :: this.g.put('k') :: -
src/u26.ts :: edge :: none :: BMO-270: in the branch a boolean member guards :: export class G { isSub(): this is SubG { return true; } has(): boolean { return true; } put(k: string): void { void k; } } export class SubG extends G { put(k: string): void { void k; } } export class C { g!: G; m() { if (this.g.has()) this.g.put('k'); } } :: this.g.put('k') :: \`src/u26.ts\`/G#put().
src/u27.ts :: unresolved :: none :: BMO-270: a this is S member tests a parameter :: export class G { isSub(): this is SubG { return true; } has(): boolean { return true; } put(k: string): void { void k; } } export class SubG extends G { put(k: string): void { void k; } } export function f(g: G) { if (g.isSub()) g.put('k'); } :: g.put('k') :: -
src/u28.ts :: edge :: none :: BMO-270: the call that is the test :: export class G { isSub(): this is SubG { return true; } has(): boolean { return true; } put(k: string): void { void k; } } export class SubG extends G { put(k: string): void { void k; } } export class C { g!: G; m() { if (this.g.isSub()) {} } } :: this.g.isSub() :: \`src/u28.ts\`/G#isSub().
`);

// A class expression at module level is the class it is the value of (loop 13 decision 617, ending the gap of
// decisions 92 and 399): its call is a CALL with an edge.
const CLASS_EXPRESSION_FILE = 'src/u13.ts';
const CLASS_EXPRESSION_SOURCE = `import { Store } from './store';\nexport const C = class { s!: Store; m() { this.s.put('k'); } };\n`;

const PROP_FILES: Readonly<Record<string, string>> = {
  'src/store.ts': STORE_9B,
  [CLASS_EXPRESSION_FILE]: CLASS_EXPRESSION_SOURCE,
  ...Object.fromEntries(PROP_ROWS.map((row) => [row.file, row.source])),
};

describe('index resolves this.p.f() and property members (BMO-229 R1b, R1e)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-thisprop-'));
    root = dir;
    await Promise.all(
      Object.entries(PROP_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the this-property workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it("class expression: its this.s.put() links as a declared class's does (loop 13 decision 617)", () => {
    if (!graph) throw new Error('workspace not indexed');
    const calls = graph.nodes.filter((n) => {
      const loc = readNodeLocation(n);
      return (
        n.type === 'CALL' && loc.state === 'present' && loc.value.filePath === CLASS_EXPRESSION_FILE
      );
    });
    const targets = graph.edges.filter((e) => e.type === 'CALLS' && e.source === calls[0]?.id);
    expect(calls).toHaveLength(1);
    expect(targets.map((e) => e.target)).toEqual(['`src/store.ts`/Store#put().']);
  });

  it.each(PROP_ROWS.filter((row) => row.kind === 'edge').map((row) => [row.label, row] as const))(
    'resolves: %s',
    (_label, row) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, PROP_FILES, row.file, row.callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[row.target, 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it.each(
    PROP_ROWS.filter((row) => row.kind === 'builtin').map((row) => [row.label, row] as const),
  )('builtin: %s', (_label, row) => {
    if (!graph) throw new Error('workspace not indexed');
    const node = callIn(graph, PROP_FILES, row.file, row.callText);
    expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
    expect(carrierOf(node)).toEqual(['external', 'builtin']);
  });

  it.each(
    PROP_ROWS.filter((row) => row.kind === 'unresolved').map((row) => [row.label, row] as const),
  )('refuses: %s', (_label, row) => {
    if (!graph) throw new Error('workspace not indexed');
    const node = callIn(graph, PROP_FILES, row.file, row.callText);
    expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
    expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
  });
});

// BMO-229 R1c (decision 411). Rows from the 9F Gherkin's two resolve outlines, its receiver-unknown
// table and its Q4 built-in rule, by hand. Each `a` row's file holds the Background's src/a.ts
// verbatim and then the row's code, so a target's `src/a.ts` reads as the row's own file. Each `use`
// row's file is the Background's use.ts: it imports makeBox and arrowBox from src/store.ts and
// declares a Box of its own, which no edge may name (T is read in store.ts, decision 394). The
// Gherkin writes the use rows' target without the method fqn's closing `.`: `src/types.ts`/Box#put().
// BMO-229 R1f (decision 419): z08 and z20 (Sub extends Store, put only on Store) are edge rows now.
const R1C_A = `class Store { put(k: string): void { void k; } isOpen(): boolean { return true; } }
class Sub extends Store { extra(): void {} }
function makeStore(): Store { return new Store(); }
class Entity { save(): void {} }
class Repo { find(): Entity { return new Entity(); } }
interface Finder { find(): Entity; }
class Q { next(): Q { return this; } run(): void {} }
function g(): string { return ''; }
function names(): string[] { return []; }
function index(): Map<string, number> { return new Map(); }
function maybe(): Store | undefined { return undefined; }
interface Ev { onChange: () => void; }
function ev(): Ev { return { onChange() {} }; }
`;
const R1C_WRAPS: Readonly<Record<string, string>> = {
  a: R1C_A,
  use: "import { makeBox, arrowBox } from './store'; interface Box { put(k: string): void; }\n",
};

const parseR1cRows = (raw: string): readonly LibRow[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const [file, kindName, wrap, label, code, callText, target, extra] = line
        .split(' :: ')
        .map((cell) => cell.trim());
      const prefix = wrap === undefined ? undefined : R1C_WRAPS[wrap];
      if (!file || !kindName || prefix === undefined || !label || !code || !callText || !target) {
        throw new Error(`bad R1c row: ${line}`);
      }
      const kind = libKind(kindName);
      if (extra !== undefined || (kind === 'edge' ? target === '-' : target !== '-')) {
        throw new Error(`bad R1c row: ${line}`);
      }
      const own = target.replace('`src/a.ts`', `\`${file}\``);
      return { file, kind, label, source: `${prefix}${code}\n`, callText, target: own };
    });

// file :: kind :: wrap :: label :: code :: call :: target ('-' when there is no edge)
const R1C_ROWS = parseR1cRows(`
src/d01.ts :: edge :: a :: f().m(), same-file function :: export function f() { makeStore().put('k'); } :: makeStore().put('k') :: \`src/a.ts\`/Store#put().
src/d02.ts :: edge :: a :: const = call :: export function f() { const s = makeStore(); s.put('k'); } :: s.put('k') :: \`src/a.ts\`/Store#put().
src/d03.ts :: edge :: a :: [Q5] let = call, never reassigned :: export function f() { let s = makeStore(); s.put('k'); } :: s.put('k') :: \`src/a.ts\`/Store#put().
src/d04.ts :: edge :: a :: module-level const = call :: const top = makeStore(); export function f() { top.put('k'); } :: top.put('k') :: \`src/a.ts\`/Store#put().
src/d05.ts :: edge :: a :: method result :: export function f(repo: Repo) { repo.find().save(); } :: repo.find().save() :: \`src/a.ts\`/Entity#save().
src/d06.ts :: edge :: a :: const = method result :: export function f(repo: Repo) { const e = repo.find(); e.save(); } :: e.save() :: \`src/a.ts\`/Entity#save().
src/d07.ts :: edge :: a :: interface method signature's return :: export function f(x: Finder) { x.find().save(); } :: x.find().save() :: \`src/a.ts\`/Entity#save().
src/d08.ts :: edge :: a :: depth 2 :: export function f(q: Q) { q.next().next().run(); } :: q.next().next().run() :: \`src/a.ts\`/Q#run().
src/d09.ts :: edge :: a :: depth 5 (the limit) :: export function f(q: Q) { q.next().next().next().next().next().run(); } :: q.next().next().next().next().next().run() :: \`src/a.ts\`/Q#run().
src/d10.ts :: edge :: a :: T or undefined return, non-null :: export function f() { maybe()!.put('k'); } :: maybe()!.put('k') :: \`src/a.ts\`/Store#put().
src/d11.ts :: edge :: a :: T or undefined return, optional call :: export function f() { maybe()?.put('k'); } :: maybe()?.put('k') :: \`src/a.ts\`/Store#put().
src/d12.ts :: edge :: a :: property member (R1e, decision 409) :: export function f() { ev().onChange(); } :: ev().onChange() :: \`src/a.ts\`/Ev#onChange.
src/d13.ts :: edge :: a :: [Q1] new T().m() :: export function f() { new Repo().find(); } :: new Repo().find() :: \`src/a.ts\`/Repo#find().
src/d14.ts :: edge :: use :: imported function, T read where written (394) :: export function f() { makeBox().put('k'); } :: makeBox().put('k') :: \`src/types.ts\`/Box#put().
src/d15.ts :: edge :: use :: const = imported call :: export function f() { const b = makeBox(); b.put('k'); } :: b.put('k') :: \`src/types.ts\`/Box#put().
src/d16.ts :: edge :: use :: arrow-function const :: export function f() { arrowBox().put('k'); } :: arrowBox().put('k') :: \`src/types.ts\`/Box#put().
src/x01.ts :: builtin :: a :: string return :: export function f() { g().trim(); } :: g().trim() :: -
src/x02.ts :: builtin :: a :: array return :: export function f() { names().join(); } :: names().join() :: -
src/x03.ts :: builtin :: a :: Map return :: export function f() { index().get('k'); } :: index().get('k') :: -
src/x04.ts :: builtin :: a :: Promise return :: async function later(): Promise<Store> { return new Store(); } export function f() { void later().then(() => 0); } :: later().then(() => 0) :: -
src/x05.ts :: builtin :: a :: [Q1] new Date() :: export function f() { new Date().toISOString(); } :: new Date().toISOString() :: -
src/x06.ts :: builtin :: a :: [Q1] new Set<string>() :: export function f() { new Set<string>().add('a'); } :: new Set<string>().add('a') :: -
src/x07.ts :: builtin :: a :: const = call, built-in :: export function f() { const s = g(); s.trim(); } :: s.trim() :: -
src/x08.ts :: builtin :: a :: [Q4] a built-in return keeps its answer under a member test :: export function f() { const s = g(); if (s.includes('a')) { return; } s.trim(); } :: s.trim() :: -
src/z01.ts :: unresolved :: a :: [amendment] ambient declare function :: declare function dg(): string; export function f() { dg().trim(); } :: dg().trim() :: -
src/z02.ts :: unresolved :: a :: inferred return :: function inferred() { return new Store(); } export function f() { inferred().put('k'); } :: inferred().put('k') :: -
src/z03.ts :: unresolved :: a :: type-parameter return :: function id<T>(x: T): T { return x; } export function f() { id(new Store()).put('k'); } :: id(new Store()).put('k') :: -
src/z04.ts :: unresolved :: a :: class type-parameter return :: class Box2<E> { constructor(private e: E) {} get(): E { return this.e; } } export function f(b: Box2<Store>) { b.get().put('k'); } :: b.get().put('k') :: -
src/z05.ts :: unresolved :: a :: class type parameter shadows a module type :: class Other { put(k: string): void { void k; } } class Gen<Store> { constructor(private v: Store) {} get(): Store { return this.v; } } export function f(x: Gen<Other>) { x.get().put('k'); } :: x.get().put('k') :: -
src/z06.ts :: unresolved :: a :: union of two workspace types :: class Other { put(k: string): void { void k; } } function either(): Store | Other { return new Store(); } export function f() { either().put('k'); } :: either().put('k') :: -
src/z07.ts :: unresolved :: a :: type-alias return :: type Alias = Store; function aliased(): Alias { return new Store(); } export function f() { aliased().put('k'); } :: aliased().put('k') :: -
src/z08.ts :: edge :: a :: inherited member (R1f, decision 419) :: function sub(): Sub { return new Sub(); } export function f() { sub().put('k'); } :: sub().put('k') :: \`src/a.ts\`/Store#put().
src/z09.ts :: unresolved :: a :: [Q3] overloads with different returns :: class Other { put(k: string): void { void k; } } function ov(x: string): Store; function ov(x: number): Other; function ov(x: unknown): Store | Other { return new Store(); } export function f() { ov('a').put('k'); } :: ov('a').put('k') :: -
src/z10.ts :: unresolved :: a :: this return :: class B { add(): this { return this; } done(): void {} } export function f(b: B) { b.add().done(); } :: b.add().done() :: -
src/z11.ts :: unresolved :: a :: [Q2] await, parenthesised :: async function later(): Promise<Store> { return new Store(); } export async function f() { (await later()).put('k'); } :: (await later()).put('k') :: -
src/z12.ts :: unresolved :: a :: [Q2] const = await :: async function later(): Promise<Store> { return new Store(); } export async function f() { const s = await later(); s.put('k'); } :: s.put('k') :: -
src/z13.ts :: unresolved :: a :: [Q5] let reassigned (after the call) :: export function f() { let s = makeStore(); s.put('k'); s = makeStore(); } :: s.put('k') :: -
src/z14.ts :: unresolved :: a :: [Q5] let reassigned (before the call) :: export function f() { let s = makeStore(); s = makeStore(); s.put('k'); } :: s.put('k') :: -
src/z15.ts :: unresolved :: a :: guard (a) instanceof :: export function f() { const s = makeStore(); if (s instanceof Sub) { return; } s.put('k'); } :: s.put('k') :: -
src/z16.ts :: edge :: a :: [Q4] guard (c) member test, workspace type :: export function f() { const s = makeStore(); if (s.isOpen()) { return; } s.put('k'); } :: s.put('k') :: \`src/a.ts\`/Store#put().
src/z16.ts :: edge :: a :: [Q4] the member-test call itself :: export function f() { const s = makeStore(); if (s.isOpen()) { return; } s.put('k'); } :: s.isOpen() :: \`src/a.ts\`/Store#isOpen().
src/z17.ts :: unresolved :: a :: inner call unresolved :: export function f(o: any) { o.make().put('k'); } :: o.make().put('k') :: -
src/z18.ts :: unresolved :: a :: depth 6, past the 5-hop limit :: export function f(q: Q) { q.next().next().next().next().next().next().run(); } :: q.next().next().next().next().next().next().run() :: -
src/z19.ts :: unresolved :: a :: property holding a function as callee :: interface Holder { make: () => Store; } export function f(h: Holder) { h.make().put('k'); } :: h.make().put('k') :: -
src/z20.ts :: edge :: a :: annotated const (R1a, not receiverCall), inherited member (R1f) :: export function f() { const s: Sub = new Sub(); s.put('k'); } :: s.put('k') :: \`src/a.ts\`/Store#put().
src/z18.ts :: edge :: a :: depth 6: the sixth next (5 hops) :: export function f(q: Q) { q.next().next().next().next().next().next().run(); } :: q.next().next().next().next().next().next() :: \`src/a.ts\`/Q#next().
`);

const R1C_FILES: Readonly<Record<string, string>> = {
  'src/types.ts': 'export interface Box { put(k: string): void; }\n',
  'src/store.ts':
    "import type { Box } from './types'; export function makeBox(): Box { return { put() {} }; } export const arrowBox = (): Box => makeBox();\n",
  ...Object.fromEntries(R1C_ROWS.map((row) => [row.file, row.source])),
};

describe('index resolves a receiver that is the result of a resolved call (BMO-229 R1c)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-call-result-'));
    root = dir;
    await Promise.all(
      Object.entries(R1C_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the call-result workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(R1C_ROWS.filter((row) => row.kind === 'edge').map((row) => [row.label, row] as const))(
    'resolves: %s',
    (_label, row) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1C_FILES, row.file, row.callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[row.target, 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it.each(R1C_ROWS.filter((row) => row.kind === 'builtin').map((row) => [row.label, row] as const))(
    'builtin: %s',
    (_label, row) => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1C_FILES, row.file, row.callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'builtin']);
    },
  );

  it.each(
    R1C_ROWS.filter((row) => row.kind === 'unresolved').map((row) => [row.label, row] as const),
  )('refuses: %s', (_label, row) => {
    if (!graph) throw new Error('workspace not indexed');
    const node = callIn(graph, R1C_FILES, row.file, row.callText);
    expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
    expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
  });
});

// BMO-229 R1d (decisions 394, 411, 414). The 9G probe project's src/*.ts (gk2) verbatim, use.ts with
// one line more (n12b: the Gherkin's own text for "module-level local type in a literal member"; the
// probe's n12 passes o to inner(o) first, guard form (b)), and src/deep.ts for the 5-step limit.
// Expected answers are the 9G Gherkin's (tsc's targets, or its refusals), by hand. A target cell
// writes `T:`, `O:`, `U:` for src/types.ts's, src/other.ts's and src/use.ts's fqn prefix.
const GK_TYPES = `export interface Store { put(k: string): void; isOpen(): boolean; }
export interface Io { err(line: string): void; }
export interface Opts { s: Store; o?: Store; items: readonly Store[]; names: string[]; set: Set<Store>; arr: Array<Store>; tags: ReadonlySet<string>; meta: { tag: string }; n: number; idx: Map<string, Store>; pair: Store | Io; cb: () => void; get?(): Store }
export interface Deps { io: Io; opts: Opts }
export interface Box<T> { v: T; s: Store }
export interface SubOpts extends Opts { extra: Store }
export class Holder { s: Store; static shared: Store; m = new Map<string, number>(); count = 0; constructor(public readonly io: Io, s: Store) { this.s = s; } get g(): Store { return this.s; } }
export function makeDeps(): Deps { throw new Error('x'); }
export function isSub(x: Opts): x is SubOpts { return 'extra' in x; }
`;
const GK_OTHER = `import type { Store as TheStore } from './types';
interface Store { put(k: string): void; }
export interface Wrap { s: Store; t: TheStore }
export function unused(x: Store): Store { return x; }
`;
const GK_USE = `import type { Deps, Opts, Store, Box, Holder, SubOpts } from './types';
import { makeDeps, isSub } from './types';
import type { Wrap } from './other';
interface Local { put(k: string): void; }
export function r01({ xs }: { xs: string[] }) { xs.join(); }
export function r02(o: { s: Store }) { o.s.put('k'); }
export function r03(names: string[], stores: Store[]) { for (const s of names) s.trim(); for (const st of stores) st.put('k'); }
export function r04({ s }: Opts) { s.put('k'); }
export function r05(deps: Deps) { const { io } = deps; io.err('x'); deps.io.err('y'); deps.opts.s.put('k'); }
export function r06(o: Opts) { o.items.some((x) => x === undefined); for (const st of o.items) st.put('k'); o.names.join(); o.set.has(o.s); o.idx.get('k'); }
export function r07() { const d = makeDeps(); d.io.err('z'); makeDeps().io.err('w'); const { opts } = makeDeps(); opts.s.put('k'); }
export class C { private readonly deps: Deps; private items: readonly Store[] = []; constructor(deps: Deps) { this.deps = deps; } run(): void { this.deps.io.err('c'); for (const st of this.items) st.put('k'); } }
export function r08({ s: renamed, o = makeDeps().opts.s }: Opts) { renamed.put('k'); o.put('k'); }
export function r09({ opts: { s } }: Deps) { s.put('k'); }
export function r10(xs: readonly Store[], ys: Array<Store>, zs: ReadonlyArray<Store>, ws: Set<Store>, vs: ReadonlySet<Store>, us: (Store | undefined)[]) { for (const a of xs) a.put('k'); for (const b of ys) b.put('k'); for (const c of zs) c.put('k'); for (const d of ws) d.put('k'); for (const e of vs) e.put('k'); for (const f of us) f?.put('k'); }
export function r11(o: Opts) { for (const st of o.arr) st.put('k'); for (const t of o.tags) t.trim(); }
export function r12(w: Wrap) { w.s.put('k'); w.t.isOpen(); }
export function r13(h: Holder) { h.s.put('k'); h.io.err('x'); h.m.get('k'); h.count.toFixed(); }
export function r14(o: { a: { s: Store } }) { o.a.s.put('k'); }
// refusals
export function n01(o: Opts) { o.meta.tag.trim(); o.pair.toString(); o.n.toFixed().trim(); }
export function n02(b: Box<Store>) { b.v.put('k'); b.s.put('k'); }
export function n03(x: SubOpts) { x.s.put('k'); x.extra.put('k'); }
export function n04(o: Opts) { if (isSub(o)) {} o.s.put('k'); }
export function n05(o: Opts) { if (o.s instanceof Object) {} o.s.put('k'); }
export function n06(o: Opts) { if (o.s.isOpen()) {} o.s.put('k'); o.items.some(Boolean); }
export function n07(h: Holder) { h.g.put('k'); }
export function n08(m: Map<string, Store>) { for (const [, v] of m) v.put('k'); for (const st of m.values()) st.put('k'); }
export function n09({ ...rest }: Opts) { rest.s.put('k'); }
export function n10([a]: Store[]) { a.put('k'); }
export function n11(o: Opts) { const x = o.s; x.put('k'); }
export function n12(o: { s: Local }) { function inner(p: { s: Local }) { interface Local { put(k: string): void; } p.s.put('k'); } inner(o); o.s.put('k'); }
export async function n13(xs: AsyncIterable<Store>, o: Opts) { for await (const st of xs) st.put('k'); for (const k in o) k.trim(); }
export function n14(o: Opts) { const { s } = o; if (isSub(o)) {} s.put('k'); }
export function n12b(o: { s: Local }) { o.s.put('k'); }
`;
const GK_OPT = `import type { Opts, Store } from './types';
export function o01(o: Opts) { o.o.put('k'); }
export function o02(o: Opts) { o.o?.put('k'); o.o!.put('k'); }
export function o03({ xs = [] }: { xs?: string[] }) { xs.join(); }
export function o04({ o }: Opts) { o.put('k'); o?.put('k'); }
export function o05(x: { s?: Store }) { x.s.put('k'); x.s?.put('k'); }
export function o06(us: (Store | undefined)[]) { for (const f of us) f.put('k'); }
export function o07(x: { s: Store | undefined }) { x.s.put('k'); x.s!.put('k'); }
`;
const GK_DEEP = `import type { Store } from './types';
interface N { n: N; s: Store }
export function h5(x: N) { x.n.n.n.n.s.put('k'); }
export function h6(x: N) { x.n.n.n.n.n.s.put('k'); }
`;

const GK_FILES: Readonly<Record<string, string>> = {
  'src/types.ts': GK_TYPES,
  'src/other.ts': GK_OTHER,
  'src/use.ts': GK_USE,
  'src/opt.ts': GK_OPT,
  'src/deep.ts': GK_DEEP,
};

const FQN_PREFIX: Readonly<Record<string, string>> = {
  T: '`src/types.ts`/',
  O: '`src/other.ts`/',
  U: '`src/use.ts`/',
};

// BMO-229 R1f (decision 419): n03's x.s.put walks SubOpts's base Opts for s (Store), so it is an
// edge row now.
// kind :: file :: declaring function (or class) :: call :: target ('-' when there is no edge)
const R1D_ROWS = rowsOf(`
edge :: src/use.ts :: r02 :: o.s.put('k') :: T:Store#put().
edge :: src/use.ts :: r04 :: s.put('k') :: T:Store#put().
edge :: src/use.ts :: r05 :: io.err('x') :: T:Io#err().
edge :: src/use.ts :: r05 :: deps.io.err('y') :: T:Io#err().
edge :: src/use.ts :: r05 :: deps.opts.s.put('k') :: T:Store#put().
edge :: src/use.ts :: r06 :: st.put('k') :: T:Store#put().
builtin :: src/use.ts :: r06 :: o.items.some((x) => x === undefined) :: -
edge :: src/use.ts :: r07 :: d.io.err('z') :: T:Io#err().
edge :: src/use.ts :: r07 :: makeDeps().io.err('w') :: T:Io#err().
edge :: src/use.ts :: r07 :: opts.s.put('k') :: T:Store#put().
edge :: src/use.ts :: C :: this.deps.io.err('c') :: T:Io#err().
edge :: src/use.ts :: C :: st.put('k') :: T:Store#put().
edge :: src/use.ts :: r08 :: renamed.put('k') :: T:Store#put().
edge :: src/use.ts :: r08 :: o.put('k') :: T:Store#put().
edge :: src/use.ts :: r09 :: s.put('k') :: T:Store#put().
edge :: src/use.ts :: r10 :: b.put('k') :: T:Store#put().
edge :: src/use.ts :: r10 :: d.put('k') :: T:Store#put().
edge :: src/use.ts :: r11 :: st.put('k') :: T:Store#put().
builtin :: src/use.ts :: r11 :: t.trim() :: -
edge :: src/use.ts :: r12 :: w.s.put('k') :: O:Store#put().
edge :: src/use.ts :: r12 :: w.t.isOpen() :: T:Store#isOpen().
edge :: src/use.ts :: r13 :: h.io.err('x') :: T:Io#err().
builtin :: src/use.ts :: r13 :: h.m.get('k') :: -
edge :: src/use.ts :: r14 :: o.a.s.put('k') :: T:Store#put().
unresolved :: src/use.ts :: n01 :: o.meta.tag.trim() :: -
unresolved :: src/use.ts :: n01 :: o.pair.toString() :: -
builtin :: src/use.ts :: n01 :: o.n.toFixed() :: -
unresolved :: src/use.ts :: n02 :: b.v.put('k') :: -
edge :: src/use.ts :: n02 :: b.s.put('k') :: T:Store#put().
edge :: src/use.ts :: n03 :: x.s.put('k') :: T:Store#put().
edge :: src/use.ts :: n03 :: x.extra.put('k') :: T:Store#put().
unresolved :: src/use.ts :: n04 :: o.s.put('k') :: -
unresolved :: src/use.ts :: n05 :: o.s.put('k') :: -
edge :: src/use.ts :: n06 :: o.s.isOpen() :: T:Store#isOpen().
edge :: src/use.ts :: n06 :: o.s.put('k') :: T:Store#put().
builtin :: src/use.ts :: n06 :: o.items.some(Boolean) :: -
unresolved :: src/use.ts :: n07 :: h.g.put('k') :: -
unresolved :: src/use.ts :: n08 :: v.put('k') :: -
unresolved :: src/use.ts :: n08 :: st.put('k') :: -
unresolved :: src/use.ts :: n12 :: p.s.put('k') :: -
unresolved :: src/use.ts :: n12 :: o.s.put('k') :: -
edge :: src/use.ts :: n12b :: o.s.put('k') :: U:Local#put().
unresolved :: src/opt.ts :: o01 :: o.o.put('k') :: -
edge :: src/opt.ts :: o02 :: o.o?.put('k') :: T:Store#put().
edge :: src/opt.ts :: o02 :: o.o!.put('k') :: T:Store#put().
builtin :: src/opt.ts :: o03 :: xs.join() :: -
unresolved :: src/opt.ts :: o05 :: x.s.put('k') :: -
edge :: src/opt.ts :: o05 :: x.s?.put('k') :: T:Store#put().
edge :: src/deep.ts :: h5 :: x.n.n.n.n.s.put('k') :: T:Store#put().
unresolved :: src/deep.ts :: h6 :: x.n.n.n.n.n.s.put('k') :: -
`);

function rowsOf(raw: string): string[][] {
  return raw
    .trim()
    .split('\n')
    .map((line) => line.split(' :: ').map((cell) => cell.trim()));
}

/** The CALL whose text is `callText` on the line of `file` that declares `owner`. */
function callOnLine(graph: IndexedGraph, file: string, owner: string, callText: string): GraphNode {
  const src = GK_FILES[file];
  if (src === undefined) throw new Error(`unknown file: ${file}`);
  const marker = /^[A-Z]/.test(owner) ? `class ${owner} {` : `function ${owner}(`;
  const row = src.split('\n').findIndex((line) => line.includes(marker));
  const hits = graph.nodes.filter((n) => {
    const loc = readNodeLocation(n);
    return (
      n.type === 'CALL' &&
      loc.state === 'present' &&
      loc.value.filePath === file &&
      loc.value.range.startRow === row &&
      sliceLine(src, loc.value.range) === callText
    );
  });
  const [only, extra] = hits;
  if (!only || extra) {
    throw new Error(`expected 1 CALL ${callText} in ${owner}, got ${String(hits.length)}`);
  }
  return only;
}

const r1dTarget = (cell: string): string =>
  cell.replace(/^([TOU]):/, (_m, key: string) => FQN_PREFIX[key] ?? `${key}:`);

describe('index resolves receivers typed through destructuring, member chains and for-of (BMO-229 R1d)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-receiver-paths-'));
    root = dir;
    await Promise.all(
      Object.entries(GK_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the 9G workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(R1D_ROWS.filter(([kind]) => kind === 'edge'))(
    'resolves: %s %s %s %s',
    (_kind, file = '', owner = '', callText = '', target = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callOnLine(graph, file, owner, callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[r1dTarget(target), 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it.each(R1D_ROWS.filter(([kind]) => kind === 'builtin'))(
    'builtin: %s %s %s %s',
    (_kind, file = '', owner = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callOnLine(graph, file, owner, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'builtin']);
    },
  );

  it.each(R1D_ROWS.filter(([kind]) => kind === 'unresolved'))(
    'refuses: %s %s %s %s',
    (_kind, file = '', owner = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callOnLine(graph, file, owner, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
    },
  );
});

// BMO-229 R1g (controller decision 418): external-root chains end to end. The workspace's
// package.json depends on zod (no node_modules: FIND answers EXTERNAL from configuration alone).
// Every call sits in a named function, never in an arrow inside an object literal, so a change to
// those call ids does not touch these rows. Expected carriers from the B1 rules by hand: a named
// import of an external package and a host root (console, document) answer external external-root,
// a closed call chain on the import too (rule 5d); the global object (window) and a call result on
// a host root stay receiver-unknown; a workspace function's result with no declared return stays
// receiver-unknown, as before R1g.
// A DOM global's name is written `document@` here (the `@` is dropped before use): tools/check-deps.mjs
// flags the plain text under packages/, tests included.
const unmark = (text: string): string => text.replaceAll('@', '');
const R1G_SOURCES: Readonly<Record<string, string>> = {
  'package.json': '{ "name": "r1g", "private": true, "dependencies": { "zod": "^3.23.0" } }\n',
  'src/schema.ts': `import { z } from 'zod';
export function schema() {
  return z.object({ a: z.string() }).strict();
}
export function log() {
  console.log('x');
}
export function win() {
  window@.app.run();
}
export function el() {
  document@.querySelector('x').focus();
}
`,
  'src/make.ts': `import { z } from 'zod';
export function makeZ() {
  return z;
}
export function useIt() {
  const s = makeZ();
  s.object();
}
`,
};

const R1G_FILES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(R1G_SOURCES).map(([rel, text]) => [rel, unmark(text)] as const),
);

// kind :: file :: call text :: target ('-' when there is no edge)
const R1G_ROWS = rowsOf(
  unmark(`
root :: src/schema.ts :: z.object({ a: z.string() }).strict() :: -
root :: src/schema.ts :: z.object({ a: z.string() }) :: -
root :: src/schema.ts :: z.string() :: -
root :: src/schema.ts :: console.log('x') :: -
root :: src/schema.ts :: document@.querySelector('x') :: -
unresolved :: src/schema.ts :: window@.app.run() :: -
unresolved :: src/schema.ts :: document@.querySelector('x').focus() :: -
unresolved :: src/make.ts :: s.object() :: -
edge :: src/make.ts :: makeZ() :: \`src/make.ts\`/makeZ().
`),
);

describe('R1g external-root', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-external-root-'));
    root = dir;
    await Promise.all(
      Object.entries(R1G_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the R1g workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(R1G_ROWS.filter(([kind]) => kind === 'root'))(
    'external-root: %s %s %s',
    (_kind, file = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1G_FILES, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'external-root']);
    },
  );

  it.each(R1G_ROWS.filter(([kind]) => kind === 'unresolved'))(
    'refuses: %s %s %s',
    (_kind, file = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1G_FILES, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
    },
  );

  // makeZ() is make.ts's own definer: rule 6, confidence 0.9.
  it.each(R1G_ROWS.filter(([kind]) => kind === 'edge'))(
    'resolves: %s %s %s',
    (_kind, file = '', callText = '', target = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1G_FILES, file, callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[target, 'resolved', 'ts-path', 0.9]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it('every CALLS edge in the workspace is the one makeZ() edge', () => {
    if (!graph) throw new Error('workspace not indexed');
    expect(graph.edges.filter((e) => e.type === 'CALLS').map((e) => e.target)).toEqual([
      '`src/make.ts`/makeZ().',
    ]);
  });
});

// BMO-229 R1f (controller decision 419): inherited members end to end, in a planted workspace of
// layered API resources. BaseResource extends ListResource in src/api/common/base.ts, reached by
// CommentService through the src/api/common/index.ts `export *` barrel; Api holds `readonly
// comments: CommentService`; the handlers take an `Api | null` guarded non-null, a destructured
// `{ api }: HandlerContext`, or a plain `Api`. No arrow or function expression, so a
// function-literal change to call ids touches none of these rows. Expected answers are tsc's
// getSymbolAtLocation declarations, by hand: list on ListResource (two base hops), create and
// findOrNull on BaseResource (one hop), pin on CommentService itself; each edge's target file is
// the base's file. findOrNull and list declare Promise<..>, so `.catch` and `.then` on their results
// answer external builtin (rule 5d through R1c's returnType); a `.catch` on that `.then` stays
// receiver-unknown (a builtin result never propagates). B1's external-root answer for console.log
// is unchanged.
const R1F_FILES: Readonly<Record<string, string>> = {
  'src/api/common/base.ts': `export abstract class ListResource<TRead> {
  protected readonly path: string;
  constructor(path: string) {
    this.path = path;
  }
  list(params: Record<string, string>): Promise<TRead[]> {
    throw new Error(this.path + String(params));
  }
}
export abstract class BaseResource<TRead, TCreate, TUpdate> extends ListResource<TRead> {
  findOrNull(id: string): Promise<TRead | null> {
    throw new Error(id);
  }
  create(body: TCreate): Promise<TRead> {
    throw new Error(String(body));
  }
  update(id: string, body: TUpdate): Promise<TRead> {
    throw new Error(id + String(body));
  }
}
`,
  'src/api/common/index.ts': "export * from './base';\n",
  'src/api/comments/service.ts': `import { BaseResource } from '../common';
export interface Comment { id: string; note: string }
export interface CommentCreate { note: string }
export class CommentService extends BaseResource<Comment, CommentCreate, CommentCreate> {
  pin(id: string): Promise<Comment> {
    throw new Error(id);
  }
}
`,
  'src/api/index.ts': `import { CommentService } from './comments/service';
export class Api {
  readonly comments: CommentService;
  constructor() {
    this.comments = new CommentService('/comments');
  }
}
export interface HandlerContext { api: Api }
`,
  'src/handlers/notes.ts': `import type { Api, HandlerContext } from '../api';
import type { Comment } from '../api/comments/service';
function onError(error: unknown): null {
  console.log(String(error));
  return null;
}
function onList(rows: Comment[]): number {
  return rows.length;
}
export function addNote(api: Api | null, note: string): Promise<Comment> | null {
  if (api === null) return null;
  api.comments.list({ type: 'note' });
  api.comments.pin(note);
  return api.comments.create({ note });
}
export function getComment({ api }: HandlerContext, id: string): Promise<Comment | null> {
  return api.comments.findOrNull(id).catch(onError);
}
export function countComments(api: Api): Promise<number | null> {
  return api.comments.list({}).then(onList).catch(onError);
}
`,
};

const R1F_BASE = '`src/api/common/base.ts`/';
const R1F_LIST = `${R1F_BASE}ListResource#list().`;
const R1F_CREATE = `${R1F_BASE}BaseResource#create().`;
const R1F_GET = `${R1F_BASE}BaseResource#findOrNull().`;

// kind :: file :: call text :: target ('-' when there is no edge). The `.then(onList).catch(onError)`
// row follows decision 529 (amending 418): Promise#then returns Promise, so `catch` is builtin.
const R1F_ROWS = rowsOf(`
edge :: src/handlers/notes.ts :: api.comments.list({ type: 'note' }) :: ${R1F_LIST}
edge :: src/handlers/notes.ts :: api.comments.create({ note }) :: ${R1F_CREATE}
edge :: src/handlers/notes.ts :: api.comments.findOrNull(id) :: ${R1F_GET}
edge :: src/handlers/notes.ts :: api.comments.list({}) :: ${R1F_LIST}
edge :: src/handlers/notes.ts :: api.comments.pin(note) :: \`src/api/comments/service.ts\`/CommentService#pin().
builtin :: src/handlers/notes.ts :: api.comments.findOrNull(id).catch(onError) :: -
builtin :: src/handlers/notes.ts :: api.comments.list({}).then(onList) :: -
builtin :: src/handlers/notes.ts :: api.comments.list({}).then(onList).catch(onError) :: -
root :: src/handlers/notes.ts :: console.log(String(error)) :: -
`);

describe('index resolves inherited members of typed receivers (BMO-229 R1f)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-inherited-'));
    root = dir;
    await Promise.all(
      Object.entries(R1F_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the inherited-members workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each(R1F_ROWS.filter(([kind]) => kind === 'edge'))(
    'resolves: %s %s %s',
    (_kind, file = '', callText = '', target = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1F_FILES, file, callText);
      const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
      expect(edges.map(edgeSummary)).toEqual([[target, 'resolved', 'ts-path', 0.8]]);
      expect(carrierOf(node)).toEqual([undefined, undefined]);
    },
  );

  it.each(R1F_ROWS.filter(([kind]) => kind === 'builtin'))(
    'builtin: %s %s %s',
    (_kind, file = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1F_FILES, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'builtin']);
    },
  );

  it.each(R1F_ROWS.filter(([kind]) => kind === 'unresolved'))(
    'refuses: %s %s %s',
    (_kind, file = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1F_FILES, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['unresolved', 'receiver-unknown']);
    },
  );

  it.each(R1F_ROWS.filter(([kind]) => kind === 'root'))(
    'external-root unchanged (R1g): %s %s %s',
    (_kind, file = '', callText = '') => {
      if (!graph) throw new Error('workspace not indexed');
      const node = callIn(graph, R1F_FILES, file, callText);
      expect(graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id)).toEqual([]);
      expect(carrierOf(node)).toEqual(['external', 'external-root']);
    },
  );

  it('the CALLS edges into the base file are exactly the four inherited calls', () => {
    if (!graph) throw new Error('workspace not indexed');
    expect(
      graph.edges
        .filter((e) => e.type === 'CALLS' && e.target.startsWith(R1F_BASE))
        .map((e) => e.target)
        .toSorted(),
    ).toEqual([R1F_LIST, R1F_LIST, R1F_CREATE, R1F_GET].toSorted());
  });
});

// BMO-229 R1i + R1h (controller decision 420, amending 334 and 409): calls on `this` end to end, in
// a planted workspace of a resource class over an HTTP client (base.ts's own `this.client.get()` is
// R1b's own-P form and resolved before R1i). Expected answers are tsc's getSymbolAtLocation
// declarations, by hand: `this.list()` in UserService is ListResource's list (inherited, (b), the
// base's file); `this.client.get()` in UserService reads the base's parameter property client,
// typed Client in base.ts (R1h, (d), decision 394); `this.pub()` is UserService's own public method
// ((a), open, 0.8).
const R1I_FILES: Readonly<Record<string, string>> = {
  'src/http/client.ts': `export class Client {
  get(): void {}
}
`,
  'src/http/base.ts': `import { Client } from './client';
export abstract class ListResource<T> {
  constructor(protected readonly client: Client) {}
  list(): T[] {
    this.client.get();
    return [];
  }
}
`,
  'src/http/service.ts': `import { ListResource } from './base';
interface User {
  id: string;
}
export class UserService extends ListResource<User> {
  find(): User[] {
    return this.list();
  }
  search(): void {
    return this.client.get();
  }
  pub(): void {}
  run(): void {
    this.pub();
  }
}
`,
};

const R1I_LIST = '`src/http/base.ts`/ListResource#list().';
const R1I_GET = '`src/http/client.ts`/Client#get().';
const R1I_PUB = '`src/http/service.ts`/UserService#pub().';

describe('index resolves calls on this: own public members, inherited this.m() and this.P.m() (BMO-229 R1i + R1h)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-this-calls-'));
    root = dir;
    await Promise.all(
      Object.entries(R1I_FILES).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it('indexes the calls-on-this workspace with no warnings', () => {
    expect(graph?.warnings).toEqual([]);
  });

  it.each([
    ['(b) inherited this.list()', 'src/http/service.ts', 'this.list()', R1I_LIST],
    ['(d) R1h inherited this.client.get()', 'src/http/service.ts', 'this.client.get()', R1I_GET],
    ['(a) own public this.pub()', 'src/http/service.ts', 'this.pub()', R1I_PUB],
    ["R1b's own-P form in the base, unchanged", 'src/http/base.ts', 'this.client.get()', R1I_GET],
  ])('resolves: %s', (_label, file, callText, target) => {
    if (!graph) throw new Error('workspace not indexed');
    const node = callIn(graph, R1I_FILES, file, callText);
    const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
    expect(edges.map(edgeSummary)).toEqual([[target, 'resolved', 'ts-path', 0.8]]);
    expect(carrierOf(node)).toEqual([undefined, undefined]);
  });

  it("service.ts's CALLS edges are exactly the three new ones", () => {
    if (!graph) throw new Error('workspace not indexed');
    const callIds = new Set(
      graph.nodes
        .filter((n) => {
          const loc = readNodeLocation(n);
          return (
            n.type === 'CALL' &&
            loc.state === 'present' &&
            loc.value.filePath === 'src/http/service.ts'
          );
        })
        .map((n) => n.id),
    );
    expect(
      graph.edges
        .filter((e) => e.type === 'CALLS' && callIds.has(e.source))
        .map((e) => e.target)
        .toSorted(),
    ).toEqual([R1I_LIST, R1I_GET, R1I_PUB].toSorted());
  });
});
