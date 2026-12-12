// BMO-237 (controller decisions 423 and 427): ts-path's external-root and built-in answers under a
// workspace augmentation, end to end through createEngine and the memory store. One planted
// workspace per frozen criterion (S1-S11, S13, S17, S18); each gets a package.json naming its npm
// imports and no node_modules, so FIND answers EXTERNAL from configuration alone (as in R1g's rows).
// Expected carriers come from the criteria, by hand: ER = external external-root, RU = unresolved
// receiver-unknown, BI = external builtin, EXT = external with no reason, `edge T` = a resolved
// CALLS edge to T at 0.8 and no carrier; a `base X` row reads TYPE_DECL X's base carrier (status,
// reason, target); `all CALLS` lists every CALLS edge target of the workspace, sorted. None is read
// from running code. A DOM global's name is written `document@` / `navigator@` (the `@` is dropped
// before use): tools/check-deps.mjs flags the plain text under packages/, tests included.
// D1-D6 (decision 428): the engine reads each SOURCE .d.ts (one the walker excludes only by its
// default `**/*.d.ts` exclude) for the augmentation channel alone, a parse error being a damaged
// channel, and mints no node for it; a .d.ts under another excluded directory (dist, node_modules,
// a gitignored one) is not read. A `nodes in P` row counts the nodes whose file is P (by location,
// or a FILE node's path). An oversize source .d.ts is a damaged channel; a module .d.ts with no
// block adds nothing.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphEdge, type GraphNode, type SourceRange } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const NEVER = new AbortController().signal;
const NOOP = (): void => {};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

const PKG =
  '{ "name": "aug", "private": true, "dependencies": { "di-lib": "1.0.0", "pkg-a": "1.0.0", "pkg-b": "1.0.0", "pkg-c": "1.0.0", "pkg-f": "1.0.0", "zod": "^3.23.0" } }\n';

// `# name` opens a workspace; `> path :: source` is one of its files (one line); `= key :: n` sets
// a numeric key of the index config; any other line is a row `call text in src/use.ts :: answer`. S13's console.log is its anti-vacuity row: the block does
// carry, yet nothing else moves (no heritage, no name map or parse).
const SPECS = `
# S1 carrying block, 5d chain
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: import type { Mailer } from './mailer'; declare module 'di-lib' { interface Registry { mailer: Mailer } }
> src/use.ts :: import { container } from 'di-lib'; export function f() { container.get('mailer').send(); }
container.get('mailer').send() :: RU
container.get('mailer') :: RU
# S1 inert block naming only the outer site's N
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: export {}; declare module 'di-lib' { interface Registry { send(): void } }
> src/use.ts :: import { container } from 'di-lib'; export function f() { container.get('mailer').send(); }
container.get('mailer').send() :: RU
container.get('mailer') :: ER
# D1 carrying module .d.ts
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.d.ts :: import type { Mailer } from './mailer'; declare module 'di-lib' { interface Registry { mailer: Mailer } }
> src/use.ts :: import { container } from 'di-lib'; export function f() { container.get('mailer').send(); }
container.get('mailer').send() :: RU
container.get('mailer') :: RU
# D2 inert .d.ts global, and D6 no node for it
> src/global.d.ts :: export {}; declare global { interface Document { myPlugin(): void } }
> src/use.ts :: export function f(s: string) { document@.myPlugin(); document@.createElement('div'); s.trim(); }
document@.myPlugin() :: RU
document@.createElement('div') :: ER
s.trim() :: BI
nodes in src/global.d.ts :: 0
# D3 carrying script .d.ts
> src/env.d.ts :: interface Window { app: AppState }
> src/use.ts :: export function f(s: string) { console.log('x'); s.trim(); }
console.log('x') :: RU
s.trim() :: BI
# D4 damaged .d.ts
> src/bad.d.ts :: interface Window { a: }
> src/use.ts :: export function f(s: string) { console.log('x'); JSON.parse('1'); s.trim(); }
console.log('x') :: RU
JSON.parse('1') :: RU
s.trim() :: RU
# D5 a .d.ts under a default excluded directory is not read
> dist/types/env.d.ts :: declare global { interface Console { x: Foo } }
> src/use.ts :: export function f() { console.log('x'); }
console.log('x') :: ER
# D5 a .d.ts under node_modules is not read
> node_modules/ambient/index.d.ts :: declare global { interface Console { x: Foo } }
> src/use.ts :: export function f() { console.log('x'); }
console.log('x') :: ER
# D5 a gitignored .d.ts is not read
> .gitignore :: gen/
> gen/env.d.ts :: declare global { interface Console { x: Foo } }
> src/use.ts :: export function f() { console.log('x'); }
console.log('x') :: ER
# D7 an oversize source .d.ts is a damaged channel
= maxFileSizeBytes :: 64
> src/global.d.ts :: export {}; declare global { interface Document { myPlugin(): void } }
> src/use.ts :: export function f() { console.log('x'); }
console.log('x') :: RU
# D8 a module .d.ts with no block adds nothing
> src/types.d.ts :: export interface Local { a: string }
> src/use.ts :: export function f() { console.log('x'); }
console.log('x') :: ER
# S2 inert block, host root
> src/aug.ts :: export {}; declare global { interface Document { myPlugin(): void } }
> src/use.ts :: export function f() { document@.myPlugin(); document@.createElement('div'); document@.title.trim(); }
document@.myPlugin() :: RU
document@.createElement('div') :: ER
document@.title.trim() :: ER
# S3 carrying block of another package
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: import type { Mailer } from './mailer'; declare module 'pkg-b' { interface Thing { mail: Mailer } }
> src/use.ts :: import { thing } from 'pkg-a'; import { z } from 'zod'; export function f() { thing.mail.send(); thing.base(); z.string(); }
thing.mail.send() :: RU
thing.base() :: RU
z.string() :: RU
# S4 inert block, names at any depth
> src/aug.ts :: export {}; declare global { namespace NodeJS { interface ProcessEnv { API_URL: string } interface Process { zap3(): void } } }
> src/use.ts :: export function f() { process.env.API_URL.split(','); process.zap3(); process.exit(0); }
process.env.API_URL.split(',') :: ER
process.zap3() :: RU
process.exit(0) :: ER
# S5 ambient module in a script .d.ts
> src/types.d.ts :: declare module 'pkg-c' { export const tool: { run(): void }; export type Opt = { l: number } }
> src/use.ts :: import { tool } from 'pkg-c'; export function f() { tool.run(); tool.run.bind(null); }
tool.run() :: RU
tool.run.bind(null) :: ER
# S6 shorthand ambient module
> src/shorthand.d.ts :: declare module 'pkg-f';
> src/use.ts :: import { f } from 'pkg-f'; export function h() { f.g(); }
f.g() :: ER
# S7 TypeScript script merge
> src/globals.ts :: interface Console { bar(): void }
> src/use.ts :: export function f() { console.bar(); console.log('x'); }
console.bar() :: RU
console.log('x') :: ER
# S8 TypeScript script with code
> src/legacy.ts :: var appState = { start(): void {} };
> src/use.ts :: export function f() { document@.defaultView!.appState.start(); console.log('x'); }
document@.defaultView!.appState.start() :: RU
console.log('x') :: RU
# S9 heritage clause
> src/mixin.ts :: export interface Mixin { zing(): void }
> src/aug.ts :: import type { Mixin } from './mixin'; declare global { interface Navigator extends Mixin {} }
> src/use.ts :: export function f() { navigator@.zing(); console.log('x'); }
navigator@.zing() :: RU
console.log('x') :: RU
# S10 index signature of a keyword type
> src/aug.ts :: export {}; declare module 'pkg-a' { interface Bag { [key: string]: string } }
> src/use.ts :: import { bag } from 'pkg-a'; export function f() { bag.anything.trim(); }
bag.anything.trim() :: ER
# S10 index signature of an imported type
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: import type { Mailer } from './mailer'; declare module 'pkg-a' { interface Bag { [key: string]: Mailer } }
> src/use.ts :: import { bag } from 'pkg-a'; export function f() { bag.anything.trim(); }
bag.anything.trim() :: RU
# S11 JavaScript classic script
> src/legacy.js :: function helper() {}
> src/use.ts :: export function f() { document@.defaultView!.helper(); console.log('x'); }
document@.defaultView!.helper() :: RU
console.log('x') :: RU
# S13 nothing else moves
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: import type { Mailer } from './mailer'; declare module 'di-lib' { interface Registry { mailer: Mailer } }
> src/store.ts :: export interface Store { put(key: string): void } export function make(): Store { return { put() {} }; } export class Base {}
> src/use.ts :: import { f as g } from 'pkg-a'; import * as ns from 'pkg-a'; import { Store, make, Base } from './store'; export class E extends Error {} export class C extends Base {} export function f(s: Store, xs: number[]) { s.put('k'); make().put('k'); xs.map((x) => x); JSON.parse('1'); g(); ns.h(); console.log('x'); }
s.put('k') :: edge \`src/store.ts\`/Store#put().
make().put('k') :: edge \`src/store.ts\`/Store#put().
make() :: edge \`src/store.ts\`/make().
xs.map((x) => x) :: BI
JSON.parse('1') :: BI
g() :: EXT
ns.h() :: EXT
console.log('x') :: RU
base E :: external builtin -
base C :: resolved - \`src/store.ts\`/Base#
all CALLS :: \`src/store.ts\`/Store#put(). \`src/store.ts\`/Store#put(). \`src/store.ts\`/make().
# S17 a: an unlisted type form carries, merges not
> src/aug.ts :: export {}; declare global { interface Window { pick: string extends number ? 1 : 2 } }
> src/use.ts :: import { z } from 'zod'; export function f(s: string, xs: number[]) { console.log('x'); z.string(); JSON.parse('1'); Math.max(1, 2); s.trim(); xs.map((x) => x); }
console.log('x') :: RU
z.string() :: RU
JSON.parse('1') :: BI
Math.max(1, 2) :: BI
s.trim() :: BI
xs.map((x) => x) :: BI
# S17 b: a parse error inside a block carries and merges
> src/aug.ts :: export {}; declare global { interface Window { a: } }
> src/use.ts :: export function f(s: string) { console.log('x'); JSON.parse('1'); Math.max(1, 2); s.trim(); }
console.log('x') :: RU
JSON.parse('1') :: RU
Math.max(1, 2) :: RU
s.trim() :: RU
# S17 c: an accessor carries and merges
> src/aug.ts :: export {}; declare global { interface Window { get v(): string } }
> src/use.ts :: export function f(s: string) { console.log('x'); JSON.parse('1'); Math.max(1, 2); s.trim(); }
console.log('x') :: RU
JSON.parse('1') :: RU
Math.max(1, 2) :: RU
s.trim() :: RU
# S18 B1: named built-in members refuse, carries alone does not
> src/mailer.ts :: export interface Mailer { send(): void }
> src/aug.ts :: import type { Mailer } from './mailer'; declare global { interface String { split(separator: Mailer): Mailer } interface JSON { parse(text: Mailer): Mailer } function parseInt(value: Mailer): Mailer; }
> src/use.ts :: export class E extends Error {} export function f(s: string) { s.split(','); JSON.parse('1'); parseInt('1'); s.trim(); JSON.stringify(1); Math.max(1, 2); }
s.split(',') :: RU
JSON.parse('1') :: RU
parseInt('1') :: RU
s.trim() :: BI
JSON.stringify(1) :: BI
Math.max(1, 2) :: BI
base E :: external builtin -
# S18 B2: a heritage clause on a built-in merges
> src/mailer.ts :: export interface Mailer { send(): void }
> src/mixin.ts :: import type { Mailer } from './mailer'; export interface Mixin { hasOwnProperty(key: Mailer): Mailer }
> src/aug.ts :: import type { Mixin } from './mixin'; declare global { interface Array<T> extends Mixin {} }
> src/use.ts :: export class E extends Error {} export function f(xs: string[], s: string) { xs.hasOwnProperty('a'); s.trim(); Math.max(1, 2); xs.map((x) => x); }
xs.hasOwnProperty('a') :: RU
s.trim() :: RU
Math.max(1, 2) :: RU
xs.map((x) => x) :: RU
base E :: external builtin -
`;

interface Workspace {
  readonly name: string;
  readonly files: Record<string, string>;
  readonly config: Record<string, number>;
  readonly rows: (readonly [string, string])[];
}

function parseSpecs(raw: string): readonly Workspace[] {
  const out: Workspace[] = [];
  for (const line of raw.replaceAll('@', '').trim().split('\n')) {
    if (line.startsWith('# ')) {
      out.push({ name: line.slice(2), files: { 'package.json': PKG }, config: {}, rows: [] });
      continue;
    }
    const ws = out.at(-1);
    const [left = '', right = '', extra] = line.split(' :: ');
    if (ws === undefined || !left || !right || extra !== undefined) {
      throw new Error(`bad line: ${line}`);
    }
    if (left.startsWith('> ')) ws.files[left.slice(2)] = `${right}\n`;
    else if (left.startsWith('= ')) ws.config[left.slice(2)] = Number(right);
    else ws.rows.push([left, right]);
  }
  return out;
}

const ANSWERS: Readonly<Record<string, string>> = {
  ER: 'external external-root edges=[]',
  RU: 'unresolved receiver-unknown edges=[]',
  BI: 'external builtin edges=[]',
  EXT: 'external - edges=[]',
};

const sliceLine = (src: string, r: SourceRange) =>
  r.startRow === r.endRow
    ? (src.split('\n')[r.startRow] ?? '').slice(r.startColumn, r.endColumn)
    : '';

const edgeSummary = (e: GraphEdge) => [
  e.target,
  e.data?.['status'],
  e.data?.['resolvedBy'],
  e.data?.['confidence'],
];

function callIn(nodes: readonly GraphNode[], src: string, callText: string): GraphNode | string {
  const hits = nodes.filter((n) => {
    if (n.type !== 'CALL') return false;
    const loc = readNodeLocation(n);
    return (
      loc.state === 'present' &&
      loc.value.filePath === 'src/use.ts' &&
      sliceLine(src, loc.value.range) === callText
    );
  });
  const [only, extra] = hits;
  return !only || extra ? `${String(hits.length)} CALLs` : only;
}

/** The file a node belongs to: its location's file, else a FILE node's path. */
function fileOf(n: GraphNode): unknown {
  const loc = readNodeLocation(n);
  if (loc.state === 'present') return loc.value.filePath;
  return n.type === 'FILE' ? n.data?.['path'] : undefined;
}

/** A carrier property as text: a string itself, `-` when absent, else its JSON. */
const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : value === undefined ? '-' : JSON.stringify(value);

const firstOf = (value: unknown): string =>
  Array.isArray(value) && typeof value[0] === 'string' && value[0] !== '' ? value[0] : '-';

function wantOf(text: string, answer: string): string {
  if (text.startsWith('base ') || text.startsWith('nodes in ') || text === 'all CALLS') {
    return `${text} -> ${answer}`;
  }
  if (!answer.startsWith('edge ')) return `${text} -> ${ANSWERS[answer] ?? `bad answer ${answer}`}`;
  return `${text} -> - - edges=${JSON.stringify([[answer.slice(5), 'resolved', 'ts-path', 0.8]])}`;
}

/** `[got, want]`: one `text -> answer` line per row of `ws`. */
async function answersOf(ws: Workspace): Promise<[string[], string[]]> {
  const dir = await mkdtemp(join(tmpdir(), 'cpg-augment-'));
  roots.push(dir);
  await Promise.all(
    Object.entries(ws.files).map(async ([rel, text]) => {
      const abs = join(dir, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index(
    { config: { ...ws.config, root: dir }, session, resumeFrom: null },
    NOOP,
    NEVER,
  );
  const graph = await memory.readAll();
  const src = ws.files['src/use.ts'] ?? '';
  const got = ws.rows.map(([text]) => {
    if (text === 'all CALLS') {
      const targets = graph.edges.filter((e) => e.type === 'CALLS').map((e) => e.target);
      return `${text} -> ${targets.toSorted().join(' ')}`;
    }
    if (text.startsWith('nodes in ')) {
      const path = text.slice('nodes in '.length);
      const count = graph.nodes.filter((n) => fileOf(n) === path).length;
      return `${text} -> ${String(count)}`;
    }
    if (text.startsWith('base ')) {
      const id = `file:src/use.ts:TYPE_DECL:${text.slice(5)}`;
      const d = graph.nodes.find((n) => n.id === id)?.data ?? {};
      return `${text} -> ${firstOf(d['base_resolution_status'])} ${firstOf(d['base_resolution_reason'])} ${firstOf(d['base_target_symbol'])}`;
    }
    const node = callIn(graph.nodes, src, text);
    if (typeof node === 'string') return `${text} -> ${node}`;
    const edges = graph.edges.filter((e) => e.type === 'CALLS' && e.source === node.id);
    return `${text} -> ${textOf(node.data?.['resolution_status'])} ${textOf(node.data?.['resolution_reason'])} edges=${JSON.stringify(edges.map(edgeSummary))}`;
  });
  return [got, ws.rows.map(([text, answer]) => wantOf(text, answer))];
}

describe('index under a workspace augmentation (BMO-237)', () => {
  it.each(parseSpecs(SPECS).map((ws) => [ws.name, ws] as const))(
    '%s',
    async (_name, ws) => {
      const [got, want] = await answersOf(ws);
      expect(got).toEqual(want);
    },
    60_000,
  );
});
