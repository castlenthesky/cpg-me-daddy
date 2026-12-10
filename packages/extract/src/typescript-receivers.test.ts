// BMO-229 R1a (decisions 378, 379): RefSite.receiverType and ExtractedFile.typeMembers through
// createExtractor on real trees. Expected values from contract.ts and the R1a Gherkin, by hand.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
import { elementDigest } from './digest';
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

async function extract(source: string, path = 'src/use.ts'): Promise<ExtractedFile> {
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

const sliceLine = (src: string, r: SourceRange) =>
  r.startRow === r.endRow
    ? (src.split('\n')[r.startRow] ?? '').slice(r.startColumn, r.endColumn)
    : '';

function callSiteFor(file: ExtractedFile, source: string, callText: string): RefSite {
  const stray = file.refSites.filter((s) => s.kind !== 'call' && s.receiverType !== undefined);
  if (stray.length > 0) throw new Error(`non-call receiverType: ${stray.map((s) => s.id).join()}`);
  const nodes = file.nodes.filter(
    (n) => n.label === 'CALL' && sliceLine(source, n.range) === callText,
  );
  const [only, extra] = nodes;
  if (!only || extra)
    throw new Error(`expected 1 CALL for ${callText}, got ${String(nodes.length)}`);
  const [site, more] = file.refSites.filter((s) => s.kind === 'call' && s.nodeId === only.id);
  if (!site || more) throw new Error(`expected 1 site for ${only.id}`);
  return site;
}

/** Pins `fqn` for method entries only; property and accessor entries check name, kind and static. */
const memberRows = (file: ExtractedFile): string[] | undefined =>
  file.typeMembers?.map((m) =>
    m.kind === 'method'
      ? `${m.typeFqn} ${m.name} ${m.kind} ${String(m.static)} ${m.fqn ?? '-'}`
      : `${m.typeFqn} ${m.name} ${m.kind} ${String(m.static)}`,
  );

const table = (raw: string, n: number): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((l) => {
      const cells = l.split(' :: ').map((c) => c.trim());
      if (cells.length !== n) throw new Error(`expected ${String(n)} cells: ${l}`);
      return cells;
    });

const IMPORT_POS = "import { Store, Repo, Box } from './store';\n";
const IMPORT_REF = "import { Store, Repo, Keyed } from './store';\n";
const GUARD_HDR = `import { Store } from './store';
declare function isReady(s: Store): boolean;
declare function check(s: Store): asserts s is Store;\n`;

// Gherkin "the receiver's binding declares the type" + same-file + re-export + contract forms.
// Columns: label :: header :: code :: call :: nameParts :: local ('y'|'n') :: receiverType
const POSITIVE_ROWS = table(
  `
annotated parameter, interface :: pos :: export function f(s: Store) { s.put('k'); } :: s.put('k') :: s.put :: y :: Store
annotated parameter, class :: pos :: export function f(r: Repo) { return r.find('a'); } :: r.find('a') :: r.find :: y :: Repo
overloaded signature :: pos :: export function f(s: Store) { return s.get(1); } :: s.get(1) :: s.get :: y :: Store
optional parameter :: pos :: export function f(s?: Store) { s?.put('k'); } :: s?.put('k') :: s.put :: y :: Store
T or undefined :: pos :: export function f(s: Store | undefined) { s?.put('k'); } :: s?.put('k') :: s.put :: y :: Store
T or null, parenthesised :: pos :: export function f(s: (Store | null)) { s!.put('k'); } :: s!.put('k') :: s.put :: y :: Store
generic type reference :: pos :: export function f(b: Box<number>) { return b.take(); } :: b.take() :: b.take :: y :: Box
arrow parameter :: pos :: export const f = (s: Store): void => s.put('k'); :: s.put('k') :: s.put :: y :: Store
method parameter :: pos :: export class C { m(s: Store) { s.put('k'); } } :: s.put('k') :: s.put :: y :: Store
annotated const :: pos :: export function f(x: unknown) { const s: Store = x as Store; s.put('k'); } :: s.put('k') :: s.put :: y :: Store
annotated let, reassigned :: pos :: export function f(a: Store, b: Store) { let s: Store = a; s = b; s.put('k'); } :: s.put('k') :: s.put :: y :: Store
new initializer :: pos :: export function f() { const r = new Repo(); return r.find('a'); } :: r.find('a') :: r.find :: y :: Repo
new with type arguments :: pos :: export function f() { const b = new Box<string>(); return b.take(); } :: b.take() :: b.take :: y :: Box
module-level annotated const :: pos :: export const shared: Store = { put() {}, get: () => '', onChange() {}, size: 0 }; export function f() { shared.put('k'); } :: shared.put('k') :: shared.put :: n :: Store
module-level new :: pos :: const repo = new Repo(); export function f() { return repo.find('a'); } :: repo.find('a') :: repo.find :: n :: Repo
passed to a call that is no test :: pos :: export function f(s: Store) { const t = String(s); s.put(t); } :: s.put(t) :: s.put :: y :: Store
same-file type :: none :: interface Log { write(m: string): void } export function f(l: Log) { l.write('m'); } :: l.write('m') :: l.write :: y :: Log
type-only re-export import :: none :: import type { Store } from './barrel'; export function f(s: Store) { s.put('k'); } :: s.put('k') :: s.put :: y :: Store
var with parenthesised new :: pos :: export function f() { var r = (new Repo()); return r.find('a'); } :: r.find('a') :: r.find :: y :: Repo
null first (round two) :: pos :: export function f(s: null | Store) { s?.put('k'); } :: s?.put('k') :: s.put :: y :: Store
undefined first, null last (round two) :: pos :: export function f(s: undefined | Store | null) { s?.put('k'); } :: s?.put('k') :: s.put :: y :: Store
member call as a statement is no guard (round two) :: pos :: export function f(s: Store) { s.get('a'); s.put('k'); } :: s.put('k') :: s.put :: y :: Store
`,
  7,
);

// Gherkin "the extractor's part of a refusal".
const REFUSAL_ROWS = table(
  `
function-valued property (decision 379) :: export function f(s: Store) { s.onChange('k'); } :: s.onChange('k') :: Store
inherited member (one hop only) :: export function f(k: Keyed) { k.put('x'); } :: k.put('x') :: Keyed
getter returning a function :: export function f(r: Repo) { r.run(); } :: r.run() :: Repo
class field holding an arrow :: export function f(r: Repo) { r.handler(); } :: r.handler() :: Repo
static and instance members share the name :: export function f(r: Repo) { r.both(); } :: r.both() :: Repo
type alias :: type S = Store; export function f(s: S) { s.put('k'); } :: s.put('k') :: S
built-in type (unit R1-lib) :: export function f(m: Map<string, number>) { m.get('k'); } :: m.get('k') :: Map
type name has two meanings :: const Repo2 = 1; interface Repo2 { find(): void } export function g(r: Repo2) { r.find(); } :: r.find() :: Repo2
unannotated parameter, contextual type :: export const g: (s: Store) => void = (s) => s.put('k'); :: s.put('k') :: none
destructured parameter :: export function f({ s }: { s: Store }) { s.put('k'); } :: s.put('k') :: none
union of two workspace types :: export function f(s: Store | Repo) { if ('put' in s) s.put('k'); } :: s.put('k') :: none
qualified type name :: import * as st from './store'; export function f(s: st.Store) { s.put('k'); } :: s.put('k') :: none
type parameter shadows the name :: export function f<Store extends { put(k: string): void }>(s: Store) { s.put('k'); } :: s.put('k') :: none
type declared inside the function :: export function f(x: unknown) { interface Store { put(k: string): void } const s: Store = x as Store; s.put('k'); } :: s.put('k') :: none
inner block binding shadows the parameter :: export function f(s: Store, o: { put(k: string): void }) { { const s = o; s.put('k'); } } :: s.put('k') :: none
inner arrow parameter shadows :: export function f(s: Store, xs: { put(k: string): void }[]) { xs.forEach((s) => s.put('k')); } :: s.put('k') :: none
var redeclares the parameter :: export function f(s: Store, t: Store) { if (t) { var s = t; } s.put('k'); } :: s.put('k') :: none
three name parts (unit R1d) :: export function f(o: { s: Store }) { o.s.put('k'); } :: o.s.put('k') :: none
this property (unit R1b) :: export class C { constructor(private s: Store) {} m() { this.s.put('k'); } } :: this.s.put('k') :: none
rest parameter :: export function f(...s: Store) { s.put('k'); } :: s.put('k') :: none
`,
  4,
);

// Gherkin narrowing-guard rows + contract test forms.
const GUARD_ROWS = table(
  `
instanceof :: export function f(s: Store, C: any) { if (s instanceof C) {} s.put('k'); }
argument of a call in a condition :: export function f(s: Store) { if (isReady(s)) s.put('k'); }
argument of a call in a negation :: export function f(s: Store) { if (!isReady(s)) return; s.put('k'); }
argument of a call in && :: export function f(s: Store) { return isReady(s) && s.put('k'); }
argument of a call in || :: export function f(s: Store) { return isReady(s) || s.put('k'); }
argument of a call in a ternary test :: export function f(s: Store) { return isReady(s) ? s.put('k') : 0; }
assertion call as a statement :: export function f(s: Store) { check(s); s.put('k'); }
receiver of a call in a condition :: export function f(s: Store) { if (s.get('a')) {} s.put('k'); }
guard inside a nested arrow :: export function f(s: Store) { const g = () => { if (isReady(s)) {} }; s.put('k'); }
while condition (round two) :: export function f(s: Store) { while (isReady(s)) {} s.put('k'); }
do-while condition (round two) :: export function f(s: Store) { do {} while (isReady(s)); s.put('k'); }
for condition (round two) :: export function f(s: Store) { for (; isReady(s); ) {} s.put('k'); }
parenthesised if condition (round two) :: export function f(s: Store) { if ((isReady(s))) {} s.put('k'); }
`,
  2,
);

// The Gherkin Background's src/store.ts, verbatim.
const STORE_SRC = `export interface Store {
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

const EXTRA_SRC = `const sym = Symbol();
export interface Dict { [k: string]: unknown; (x: number): void; new (): Dict; [sym](): void; ok(): void; }
export abstract class Widget {
  static {} [k: string]: unknown; constructor(private readonly id: string, plain: number) {}
  abstract draw(): void; ping(x: string): void; ping(x: number): void; ping(_x: string | number): void {}
  set label(_v: string) {} static get count(): number { return 0; } #secret(): void {} [sym](): void {}
}
export class Pt { constructor(readonly x: number, public y: number) {} }
export const Anon = class { m(): void {} };
export type Alias = { a(): void }; export enum Mode { A, B }
`;

describe('RefSite.receiverType: binding declares the type (BMO-229 R1a)', () => {
  it.each(POSITIVE_ROWS)('%s', async (_l, hdr, code, callText, parts, loc, expectedType) => {
    const src = `${hdr === 'pos' ? IMPORT_POS : ''}${code}\n`;
    const site = callSiteFor(await extract(src), src, callText);
    expect([site.nameParts.join('.'), site.boundLocally, site.receiverType]).toEqual([
      parts,
      loc === 'y' ? true : undefined,
      expectedType,
    ]);
  });
});

describe("RefSite.receiverType: extractor's part of refusals and narrowing guards", () => {
  it.each(REFUSAL_ROWS)('%s', async (_l, code, callText, expectedType) => {
    const src = `${IMPORT_REF}${code}\n`;
    expect(callSiteFor(await extract(src), src, callText).receiverType).toBe(
      expectedType === 'none' ? undefined : expectedType,
    );
  });

  // Round two (review 1a): no site of the file carries receiverType, the narrowing call included.
  it.each(GUARD_ROWS)('guard: %s', async (_l, code) => {
    const src = `${GUARD_HDR}${code}\n`;
    const file = await extract(src);
    callSiteFor(file, src, "s.put('k')");
    expect(file.refSites.filter((s) => s.receiverType !== undefined)).toEqual([]);
  });
});

describe('ExtractedFile.typeMembers and grammar scope (BMO-229 R1a)', () => {
  it('src/store.ts lists Store#, Keyed#, Repo# and Box# own members in source order', async () => {
    expect(memberRows(await extract(STORE_SRC, 'src/store.ts'))).toEqual(
      `\`src/store.ts\`/Store# put method false \`src/store.ts\`/Store#put().
\`src/store.ts\`/Store# get method false \`src/store.ts\`/Store#get().
\`src/store.ts\`/Store# get method false \`src/store.ts\`/Store#get().
\`src/store.ts\`/Store# onChange property false
\`src/store.ts\`/Store# size property false
\`src/store.ts\`/Keyed# key method false \`src/store.ts\`/Keyed#key().
\`src/store.ts\`/Repo# find method false \`src/store.ts\`/Repo#find().
\`src/store.ts\`/Repo# open method true \`src/store.ts\`/Repo#open().
\`src/store.ts\`/Repo# run accessor false
\`src/store.ts\`/Repo# handler property false
\`src/store.ts\`/Repo# both method true \`src/store.ts\`/Repo#both().
\`src/store.ts\`/Repo# both method false \`src/store.ts\`/Repo#both().
\`src/store.ts\`/Box# take method false \`src/store.ts\`/Box#take().`.split('\n'),
    );
  });

  it('omits constructors, index/call/construct signatures, static blocks, computed names, aliases and enums', async () => {
    expect(memberRows(await extract(EXTRA_SRC, 'src/extra.ts'))).toEqual(
      `\`src/extra.ts\`/Dict# ok method false \`src/extra.ts\`/Dict#ok().
\`src/extra.ts\`/Widget# id property false
\`src/extra.ts\`/Widget# draw method false \`src/extra.ts\`/Widget#draw().
\`src/extra.ts\`/Widget# ping method false \`src/extra.ts\`/Widget#ping().
\`src/extra.ts\`/Widget# ping method false \`src/extra.ts\`/Widget#ping().
\`src/extra.ts\`/Widget# ping method false \`src/extra.ts\`/Widget#ping().
\`src/extra.ts\`/Widget# label accessor false
\`src/extra.ts\`/Widget# count accessor true
\`src/extra.ts\`/Widget# #secret method false \`src/extra.ts\`/Widget#\`#secret\`().
\`src/extra.ts\`/Pt# x property false
\`src/extra.ts\`/Pt# y property false`.split('\n'),
    );
  });

  it('TSX carries both receiverType and typeMembers; JS and Python carry neither', async () => {
    const tsxSrc =
      'export class Panel { render(): void {} }\nexport function V(p: Panel) { p.render(); return <div />; }\n';
    const tsx = await extract(tsxSrc, 'src/view.tsx');
    expect(callSiteFor(tsx, tsxSrc, 'p.render()').receiverType).toBe('Panel');
    expect(memberRows(tsx)).toEqual([
      '`src/view.tsx`/Panel# render method false `src/view.tsx`/Panel#render().',
    ]);
    const js = await extract(
      "class Repo { find(id) { return id; } }\nexport function f() { const r = new Repo(); return r.find('a'); }\n",
      'src/app.js',
    );
    const py = await extract(
      "class Repo:\n    def find(self, id: str) -> str:\n        return id\n\ndef f(r: Repo) -> str:\n    return r.find('a')\n",
      'src/app.py',
    );
    expect([js.typeMembers, py.typeMembers]).toEqual([undefined, undefined]);
    expect([...js.refSites, ...py.refSites].filter((s) => s.receiverType !== undefined)).toEqual(
      [],
    );
  });
});

// Post-implementation (sprint 9R gate: the coverage threshold showed scope rules no RED row
// reached). Expected values from the receiverType contract bullets, by hand; amendment 4 (a `var`
// hoisted out of a scope that binds T) is a refusal the contract text gains with this commit.
// Header: IMPORT_REF.
// Columns: label :: code :: call :: receiverType ('none' when absent)
const SCOPE_ROWS = table(
  `
class declared in the function :: export function f(x: unknown) { class Store { put(k: string): void {} } const s: Store = x as Store; s.put('k'); } :: s.put('k') :: none
abstract class declared in a block :: export function f(x: unknown) { { abstract class Store { abstract put(k: string): void } const s: Store = x as Store; s.put('k'); } } :: s.put('k') :: none
enum declared in the function :: export function f(x: unknown) { enum Store { A } const s: Store = x as Store; s.put('k'); } :: s.put('k') :: none
type alias declared in a block :: export function f(x: unknown) { { type Store = { put(k: string): void }; const s: Store = x as Store; s.put('k'); } } :: s.put('k') :: none
function declared in the function :: export function f() { function Repo(): void {} const r = new Repo(); r.find('a'); } :: r.find('a') :: none
generator function declared in the function :: export function f() { function* Repo(): Generator<void> {} const r = new Repo(); r.find('a'); } :: r.find('a') :: none
for-of const named the type :: export function f(xs: unknown[]) { for (const Repo of xs) { const r = new Repo(); r.find('a'); } } :: r.find('a') :: none
for let named the type :: export function f() { for (let Repo = 0; Repo < 1; Repo++) { const r = new Repo(); r.find('a'); } } :: r.find('a') :: none
catch parameter named the type :: export function f() { try {} catch (Repo) { const r = new Repo(); r.find('a'); } } :: r.find('a') :: none
switch case declares the type :: export function f(k: number, x: unknown) { switch (k) { case 1: interface Store { put(k: string): void } const s: Store = x as Store; s.put('k'); } } :: s.put('k') :: none
class type parameter :: export class C<Store> { m(s: Store) { s.put('k'); } } :: s.put('k') :: none
named function expression's own name :: export const g = function Repo() { const r = new Repo(); r.find('a'); }; :: r.find('a') :: none
unparenthesised arrow parameter shadows :: export function f(s: Store, xs: { put(k: string): void }[]) { xs.forEach(s => s.put('k')); } :: s.put('k') :: none
using declaration shadows the parameter :: export function f(s: Store, o: { put(k: string): void } & Disposable) { { using s = o; s.put('k'); } } :: s.put('k') :: none
var hoisted out of a block (amendment 4) :: export function f(x: unknown) { { interface Store { put(k: string): void } var s: Store = x as Store; } s.put('k'); } :: s.put('k') :: none
var hoisted out of a catch that binds the type (amendment 4) :: export function f(t: Store) { try {} catch (Store) { var s: Store = t; } s.put('k'); } :: s.put('k') :: none
var hoisted out of a for that binds the type (amendment 4) :: export function f() { for (let Repo = 0; Repo < 1; Repo++) { var r = new Repo(); } r.find('a'); } :: r.find('a') :: none
var hoisted out of a for-of that binds the type (amendment 4) :: export function f(xs: unknown[]) { for (const Repo of xs) { var r = new Repo(); } r.find('a'); } :: r.find('a') :: none
var hoisted out of a switch case that declares the type (amendment 4) :: export function f(k: number) { switch (k) { case 1: class Repo {} var r = new Repo(); } r.find('a'); } :: r.find('a') :: none
for-in var redeclares the parameter :: export function f(s: Store, o: object) { for (var s in o) {} s.put('k'); } :: s.put('k') :: none
ambient module beside the site :: declare module 'm' { export function f(s: Store): void; } export function g(s: Store) { s.put('k'); } :: s.put('k') :: Store
annotation the grammar ended early (decision 222(3)) :: export function f(x: Store) { let s: Store | = x; s.put('k'); } :: s.put('k') :: none
var hoisted out of a block :: export function f(t: Store) { if (t) { var s: Store = t; } s.put('k'); } :: s.put('k') :: Store
var hoisted out of a for that binds another name :: export function f(t: Store) { for (let i = 0; i < 1; i++) { var s: Store = t; } s.put('k'); } :: s.put('k') :: Store
declare const at module level :: declare const s: Store; export function f() { s.put('k'); } :: s.put('k') :: Store
declare var at module level :: declare var s: Store; export function f() { s.put('k'); } :: s.put('k') :: Store
annotation wins over a new initializer (sabotage A#7) :: declare class Repo2 extends Repo {} export function f() { const r: Repo = new Repo2(); return r.find('a'); } :: r.find('a') :: Repo
this parameter gives this calls no type :: export function f(this: Store) { this.put('k'); } :: this.put('k') :: none
destructured arrow parameter shadows (sabotage A#18) :: export function f(s: Store, xs: { s: { put(k: string): void } }[]) { xs.forEach(({ s }) => s.put('k')); } :: s.put('k') :: none
this parameter before the receiver :: export function f(this: void, s: Store) { s.put('k'); } :: s.put('k') :: Store
static block :: export class C { static { const r = new Repo(); r.find('a'); } } :: r.find('a') :: Repo
generator function expression :: export const g = function* () { const r = new Repo(); r.find('a'); }; :: r.find('a') :: Repo
`,
  4,
);

// Post-implementation, as above: the grammar misbinds a generic call under `!`, `&&` and `||`
// (`!isOk<T>(s)` parses as a call of `!isOk`); the contract's guard still holds.
const MISBOUND_HDR = 'declare function isOk<T>(s: T): boolean;\n';
const MISBOUND_GUARD_ROWS = table(
  `
generic call in a negation :: export function f(s: Store) { if (!isOk<Store>(s)) return; s.put('k'); }
generic call in && :: export function f(s: Store, ok: boolean) { return ok && isOk<Store>(s) && s.put('k'); }
generic call in || :: export function f(s: Store, ok: boolean) { return ok || isOk<Store>(s) || s.put('k'); }
generic member call in a negation :: export function f(s: Store) { if (!s.get<string>('a')) return; s.put('k'); }
argument with a non-null assertion :: export function f(s: Store) { if (isReady(s!)) {} s.put('k'); }
`,
  2,
);

describe('RefSite.receiverType: scope rules (post-implementation, BMO-229 R1a)', () => {
  it.each(SCOPE_ROWS)('%s', async (_l, code, callText, expectedType) => {
    const src = `${IMPORT_REF}${code}\n`;
    expect(callSiteFor(await extract(src), src, callText).receiverType).toBe(
      expectedType === 'none' ? undefined : expectedType,
    );
  });

  it.each(MISBOUND_GUARD_ROWS)('guard: %s', async (_l, code) => {
    const src = `${GUARD_HDR}${MISBOUND_HDR}${code}\n`;
    const file = await extract(src);
    callSiteFor(file, src, "s.put('k')");
    expect(file.refSites.filter((s) => s.receiverType !== undefined)).toEqual([]);
  });
});

// Post-implementation (sabotage A#25): C-EXTRACT's elementDigest is over the elements the file
// carries, receiverType included (it hashes every ref site), so it is computed after receiverTypesOf.
describe('ExtractedFile.elementDigest covers receiverType (BMO-229 R1a)', () => {
  it('equals the digest of the carried elements, and differs from it without receiverType', async () => {
    const src = `${IMPORT_REF}export function f(s: Store) { s.put('k'); }\n`;
    const file = await extract(src);
    expect(callSiteFor(file, src, "s.put('k')").receiverType).toBe('Store');
    const carried = { nodes: file.nodes, symbols: file.symbols, edges: file.edges };
    const bare = file.refSites.map(({ receiverType: _t, ...site }) => site);
    expect([
      file.elementDigest === elementDigest({ ...carried, refSites: file.refSites }),
      file.elementDigest === elementDigest({ ...carried, refSites: bare }),
    ]).toEqual([true, false]);
  });
});
