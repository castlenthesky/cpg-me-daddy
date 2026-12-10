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
`);

// Gherkin: 19 "no edge" rows + 7 narrowing-guard rows.
const REFUSED_ROWS = parseRows(`
src/n01.ts :: function-valued property (decision 379) :: ref :: export function f(s: Store) { s.onChange('k'); } :: s.onChange('k')
src/n02.ts :: inherited member (one hop only) :: ref :: export function f(k: Keyed) { k.put('x'); } :: k.put('x')
src/n03.ts :: getter returning a function :: ref :: export function f(r: Repo) { r.run(); } :: r.run()
src/n04.ts :: class field holding an arrow :: ref :: export function f(r: Repo) { r.handler(); } :: r.handler()
src/n05.ts :: static and instance members share the name :: ref :: export function f(r: Repo) { r.both(); } :: r.both()
src/n06.ts :: unannotated parameter, contextual type :: ref :: export const g: (s: Store) => void = (s) => s.put('k'); :: s.put('k')
src/n07.ts :: destructured parameter :: ref :: export function f({ s }: { s: Store }) { s.put('k'); } :: s.put('k')
src/n08.ts :: union of two workspace types :: ref :: export function f(s: Store | Repo) { if ('put' in s) s.put('k'); } :: s.put('k')
src/n09.ts :: type alias :: ref :: type S = Store; export function f(s: S) { s.put('k'); } :: s.put('k')
src/n10.ts :: qualified type name :: ref :: import * as st from './store'; export function f(s: st.Store) { s.put('k'); } :: s.put('k')
src/n11.ts :: built-in type (unit R1-lib) :: ref :: export function f(m: Map<string, number>) { m.get('k'); } :: m.get('k')
src/n12.ts :: type parameter shadows the name :: ref :: export function f<Store extends { put(k: string): void }>(s: Store) { s.put('k'); } :: s.put('k')
src/n13.ts :: type declared inside the function :: ref :: export function f(x: unknown) { interface Store { put(k: string): void } const s: Store = x as Store; s.put('k'); } :: s.put('k')
src/n14.ts :: inner block binding shadows the parameter :: ref :: export function f(s: Store, o: { put(k: string): void }) { { const s = o; s.put('k'); } } :: s.put('k')
src/n15.ts :: inner arrow parameter shadows :: ref :: export function f(s: Store, xs: { put(k: string): void }[]) { xs.forEach((s) => s.put('k')); } :: s.put('k')
src/n16.ts :: var redeclares the parameter :: ref :: export function f(s: Store, t: Store) { if (t) { var s = t; } s.put('k'); } :: s.put('k')
src/n17.ts :: three name parts (unit R1d) :: ref :: export function f(o: { s: Store }) { o.s.put('k'); } :: o.s.put('k')
src/n18.ts :: this property (unit R1b) :: ref :: export class C { constructor(private s: Store) {} m() { this.s.put('k'); } } :: this.s.put('k')
src/n19.ts :: type name has two meanings :: ref :: const Repo2 = 1; interface Repo2 { find(): void } export function g(r: Repo2) { r.find(); } :: r.find()
src/g01.ts :: guard: instanceof :: guard :: export function f(s: Store, C: any) { if (s instanceof C) {} s.put('k'); } :: s.put('k')
src/g02.ts :: guard: argument of a call in a condition :: guard :: export function f(s: Store) { if (isReady(s)) s.put('k'); } :: s.put('k')
src/g03.ts :: guard: argument of a call in a negation :: guard :: export function f(s: Store) { if (!isReady(s)) return; s.put('k'); } :: s.put('k')
src/g04.ts :: guard: argument of a call in && or || :: guard :: export function f(s: Store) { return isReady(s) && s.put('k'); } :: s.put('k')
src/g05.ts :: guard: argument of a call in a ternary test :: guard :: export function f(s: Store) { return isReady(s) ? s.put('k') : 0; } :: s.put('k')
src/g06.ts :: guard: assertion call as a statement :: guard :: export function f(s: Store) { check(s); s.put('k'); } :: s.put('k')
src/g07.ts :: guard: receiver of a call in a condition :: guard :: export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.put('k')
src/g07.ts :: guard: the narrowing call itself (round two) :: guard :: export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.get('a')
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
