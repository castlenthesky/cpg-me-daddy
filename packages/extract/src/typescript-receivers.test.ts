// BMO-229 R1a (decisions 378, 379): RefSite.receiverType and ExtractedFile.typeMembers through
// createExtractor on real trees. Expected values from contract.ts and the R1a Gherkin, by hand.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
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
  const stray = withoutUses(file).refSites.filter(
    (s) =>
      s.kind !== 'call' &&
      (s.receiverType !== undefined ||
        s.receiverBuiltin !== undefined ||
        s.receiverMemberTested !== undefined),
  );
  if (stray.length > 0)
    throw new Error(`non-call receiver field: ${stray.map((s) => s.id).join()}`);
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
// BMO-229 R1d REWORK: "destructured parameter" and "three name parts" fold the inline literal's
// member into the root, so they carry receiverType Store.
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
destructured parameter :: export function f({ s }: { s: Store }) { s.put('k'); } :: s.put('k') :: Store
union of two workspace types :: export function f(s: Store | Repo) { if ('put' in s) s.put('k'); } :: s.put('k') :: none
qualified type name :: import * as st from './store'; export function f(s: st.Store) { s.put('k'); } :: s.put('k') :: st.Store
a parameter shadows the head of a qualified name :: import * as st from './store'; export function f(st: any) { const s = new st.Store(); s.put('k'); } :: s.put('k') :: none
a typeof type is no name :: import * as st from './store'; export function f(s: typeof st.Store) { s.put('k'); } :: s.put('k') :: none
type parameter shadows the name :: export function f<Store extends { put(k: string): void }>(s: Store) { s.put('k'); } :: s.put('k') :: none
type declared inside the function :: export function f(x: unknown) { interface Store { put(k: string): void } const s: Store = x as Store; s.put('k'); } :: s.put('k') :: none
inner block binding shadows the parameter :: export function f(s: Store, o: { put(k: string): void }) { { const s = o; s.put('k'); } } :: s.put('k') :: none
inner arrow parameter shadows :: export function f(s: Store, xs: { put(k: string): void }[]) { xs.forEach((s) => s.put('k')); } :: s.put('k') :: none
var redeclares the parameter :: export function f(s: Store, t: Store) { if (t) { var s = t; } s.put('k'); } :: s.put('k') :: none
three name parts (unit R1d) :: export function f(o: { s: Store }) { o.s.put('k'); } :: o.s.put('k') :: Store
this property (unit R1b) :: export class C { constructor(private s: Store) {} m() { this.s.put('k'); } } :: this.s.put('k') :: Store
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

  // Anon is a class expression: its members are listed as a declared class's (loop 13 decision 617).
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
\`src/extra.ts\`/Pt# y property false
\`src/extra.ts\`/Anon# m method false \`src/extra.ts\`/Anon#m().`.split('\n'),
    );
  });

  // JavaScript lists typeMembers since BMO-174 (decision 497), and since BMO-268 (decision 520) a receiver
  // that holds a `new X()` has receiverType.
  it('TSX carries receiverType, receiverBuiltin and typeMembers; JS only for a literal-held variable, Python none', async () => {
    const tsxSrc =
      'export class Panel { render(): void {} }\nexport function V(p: Panel) { p.render(); return <div />; }\nexport function W(s: string) { return [s.trim(), /x/.test(s)]; }\n';
    const tsx = await extract(tsxSrc, 'src/view.tsx');
    const panel = callSiteFor(tsx, tsxSrc, 'p.render()');
    expect([panel.receiverType, panel.receiverBuiltin, panel.receiverMemberTested]).toEqual([
      'Panel',
      undefined,
      undefined,
    ]);
    expect(memberRows(tsx)).toEqual([
      '`src/view.tsx`/Panel# render method false `src/view.tsx`/Panel#render().',
    ]);
    const jsSrc =
      "class Repo { find(id) { return id; } }\nexport function f() { const r = new Repo(); const xs = [1]; return [r.find('a'), [1, 2].join(), 'a'.trim(), xs.join()]; }\n";
    const js = await extract(jsSrc, 'src/app.js');
    const pySrc =
      "class Repo:\n    def find(self, id: str) -> str:\n        return id\n\ndef f(r: Repo) -> str:\n    return r.find('a')\n\ndef g() -> str:\n    return 'a'.strip()\n";
    const py = await extract(pySrc, 'src/app.py');
    expect([
      ...['[1, 2].join()', "'a'.trim()", 'xs.join()'].map(
        (call) => callSiteFor(js, jsSrc, call).receiverBuiltin,
      ),
      callSiteFor(py, pySrc, "'a'.strip()").receiverBuiltin,
    ]).toEqual([undefined, undefined, 'Array', undefined]);
    expect([memberRows(js), py.typeMembers]).toEqual([
      ['`src/app.js`/Repo# find method false `src/app.js`/Repo#find().'],
      undefined,
    ]);
    const stray = [...js.refSites, ...py.refSites].filter(
      (s) =>
        s.receiverType !== undefined ||
        s.receiverBuiltin !== undefined ||
        s.receiverMemberTested !== undefined,
    );
    expect(stray.map((s) => [s.nameParts.join('.'), s.receiverType, s.receiverBuiltin])).toEqual([
      ['r.find', 'Repo', undefined],
      ['xs.join', undefined, 'Array'],
    ]);
    // BMO-229 R1-lib: TSX carries receiverBuiltin as TypeScript does; Python never does. JavaScript
    // reads no literal receiver, but a variable every write gives a literal of one built-in carries it
    // (controller decision 545, whose "was" names this case: `const xs = [1]; xs.join()`).
    expect([
      callSiteFor(tsx, tsxSrc, 's.trim()').receiverBuiltin,
      callSiteFor(tsx, tsxSrc, '/x/.test(s)').receiverBuiltin,
    ]).toEqual(['String', 'RegExp']);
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

// BMO-229 R1-lib (decisions 378, 379, 406). Expected fields from C-EXTRACT, by hand.
// Columns: label :: code :: call :: receiverBuiltin :: receiverType :: receiverMemberTested :: computedReceiver.
// 'none' is absent. Flags are 'y' or 'n'. Decision 406 REWORK: "receiver of a call in a condition"
// left GUARD_ROWS, and "generic member call in a negation" left MISBOUND_GUARD_ROWS. Form (c) now
// sets receiverType and receiverMemberTested. A `new T` whose module declares T only as a type sets
// no receiverType. Round two (review, agy claude-opus-5-5-high) added the guard placement, binding,
// literal-object, `this`, merged-declaration and later-member-test rows.
// BMO-229 R1d REWORK: "destructured parameter" (Array), "three name parts" and "for-of variable"
// (String) carry the built-in their inline literal member or element type fixes.
const BUILTIN_NAME_CELLS = [
  'none',
  'String',
  'Number',
  'Boolean',
  'BigInt',
  'Symbol',
  'Array',
  'ReadonlyArray',
  'RegExp',
] as const;
const YN_CELLS = ['y', 'n'] as const;

function builtinNameCell(name: string): (typeof BUILTIN_NAME_CELLS)[number] {
  const found = BUILTIN_NAME_CELLS.find((item) => item === name);
  if (found === undefined) throw new Error(`bad receiverBuiltin cell ${name}`);
  return found;
}

function ynCell(name: string): (typeof YN_CELLS)[number] {
  const found = YN_CELLS.find((item) => item === name);
  if (found === undefined) throw new Error(`bad flag cell ${name}`);
  return found;
}

interface BuiltinSiteRow {
  readonly label: string;
  readonly code: string;
  readonly callText: string;
  readonly builtin: (typeof BUILTIN_NAME_CELLS)[number];
  readonly typeName: string;
  readonly tested: (typeof YN_CELLS)[number];
  readonly computed: (typeof YN_CELLS)[number];
}

const parseBuiltinSites = (raw: string): readonly BuiltinSiteRow[] =>
  table(raw, 7).map((cells) => {
    const [label, code, callText, builtin, typeName, tested, computed] = cells;
    if (!label || !code || !callText || !builtin || !typeName || !tested || !computed) {
      throw new Error(`blank builtin-site cell: ${cells.join(' :: ')}`);
    }
    if (typeName !== 'none' && !/^[A-Za-z_$][\w$]*$/.test(typeName)) {
      throw new Error(`bad receiverType cell ${typeName}`);
    }
    return {
      label,
      code,
      callText,
      builtin: builtinNameCell(builtin),
      typeName,
      tested: ynCell(tested),
      computed: ynCell(computed),
    };
  });

const BUILTIN_SITE_ROWS = parseBuiltinSites(`
string parameter :: export function f(s: string) { return s.trim(); } :: s.trim() :: String :: none :: n :: n
optional string parameter :: export function f(s?: string) { return s?.trim(); } :: s?.trim() :: String :: none :: n :: n
string or undefined :: export function f(s: string | undefined) { return s?.trim(); } :: s?.trim() :: String :: none :: n :: n
string or null, parenthesised :: export function f(s: (string | null)) { return s!.trim(); } :: s!.trim() :: String :: none :: n :: n
null, string, undefined :: export function f(s: null | string | undefined) { return s?.trim(); } :: s?.trim() :: String :: none :: n :: n
parenthesised string :: export function f(s: (string)) { return s.trim(); } :: s.trim() :: String :: none :: n :: n
number :: export function f(n: number) { return n.toFixed(2); } :: n.toFixed(2) :: Number :: none :: n :: n
boolean :: export function f(b: boolean) { return b.valueOf(); } :: b.valueOf() :: Boolean :: none :: n :: n
bigint :: export function f(b: bigint) { return b.toString(16); } :: b.toString(16) :: BigInt :: none :: n :: n
symbol :: export function f(s: symbol) { return s.toString(); } :: s.toString() :: Symbol :: none :: n :: n
array type :: export function f(xs: number[]) { return xs.map((x) => x); } :: xs.map((x) => x) :: Array :: none :: n :: n
readonly array type :: export function f(xs: readonly string[]) { return xs.join(','); } :: xs.join(',') :: ReadonlyArray :: none :: n :: n
tuple :: export function f(t: [number, string]) { return t.slice(0); } :: t.slice(0) :: Array :: none :: n :: n
readonly tuple :: export function f(t: readonly [number, string]) { return t.at(0); } :: t.at(0) :: ReadonlyArray :: none :: n :: n
readonly of a parenthesised array :: export function f(xs: readonly (string[])) { return xs.join(','); } :: xs.join(',') :: ReadonlyArray :: none :: n :: n
annotated const :: export function f() { const xs: string[] = []; xs.push('a'); } :: xs.push('a') :: Array :: none :: n :: n
module-level annotated const :: export const names: string[] = []; export function f() { names.push('a'); } :: names.push('a') :: Array :: none :: n :: n
Object method on an array :: export function f(xs: string[]) { return xs.hasOwnProperty('0'); } :: xs.hasOwnProperty('0') :: Array :: none :: n :: n
member call in a test, the push :: export function f(xs: string[]) { if (!xs.includes('a')) xs.push('a'); } :: xs.push('a') :: Array :: none :: n :: n
member call in a test, the includes :: export function f(xs: string[]) { if (!xs.includes('a')) xs.push('a'); } :: xs.includes('a') :: Array :: none :: n :: n
local interface Array beside a string array :: interface Array<T> { only(): T } export function f(xs: string[]) { return xs.map((x) => x); } :: xs.map((x) => x) :: Array :: none :: n :: n
local interface String beside a string :: interface String { only(): void } export function f(s: string) { return s.trim(); } :: s.trim() :: String :: none :: n :: n
type parameter named Array :: export function f<Array>(xs: string[]) { return xs.map((x) => x); } :: xs.map((x) => x) :: Array :: none :: n :: n
regular expression literal :: export function f() { return /x/.test('y'); } :: /x/.test('y') :: RegExp :: none :: n :: y
string literal :: export function f() { return 'a,b'.split(','); } :: 'a,b'.split(',') :: String :: none :: n :: y
template with substitution :: export function f() { return \`a\${1}\`.trim(); } :: \`a\${1}\`.trim() :: String :: none :: n :: y
template, no substitution :: export function f() { return \`ab\`.at(0); } :: \`ab\`.at(0) :: String :: none :: n :: y
number, parenthesised :: export function f() { return (1).toFixed(2); } :: (1).toFixed(2) :: Number :: none :: n :: y
bigint literal :: export function f() { return 1n.toString(); } :: 1n.toString() :: BigInt :: none :: n :: y
array literal :: export function f() { return [1, 2].join(); } :: [1, 2].join() :: Array :: none :: n :: y
array literal, parenthesised :: export function f() { return ([1, 2]).join(); } :: ([1, 2]).join() :: Array :: none :: n :: y
true literal :: export function f() { return true.toString(); } :: true.toString() :: Boolean :: none :: n :: y
false literal :: export function f() { return false.valueOf(); } :: false.valueOf() :: Boolean :: none :: n :: y
const array literal :: export function f() { const xs = [1, 2]; return xs.join(); } :: xs.join() :: Array :: none :: n :: n
let string literal :: export function f() { let s = 'ab'; return s.trim(); } :: s.trim() :: String :: none :: n :: n
const template literal :: export function f() { const s = \`ab\`; return s.at(0); } :: s.at(0) :: String :: none :: n :: n
let template with substitution :: export function f() { let s = \`a\${1}\`; return s.trim(); } :: s.trim() :: String :: none :: n :: n
var number literal :: export function f() { var n = 1; return n.toFixed(2); } :: n.toFixed(2) :: Number :: none :: n :: n
const parenthesised number :: export function f() { const n = (1); return n.toFixed(2); } :: n.toFixed(2) :: Number :: none :: n :: n
const bigint literal :: export function f() { const b = 1n; return b.toString(); } :: b.toString() :: BigInt :: none :: n :: n
const regular expression :: export function f() { const r = /x/; return r.test('y'); } :: r.test('y') :: RegExp :: none :: n :: n
let true :: export function f() { let b = true; return b.toString(); } :: b.toString() :: Boolean :: none :: n :: n
const parenthesised array :: export function f() { const xs = ([1, 2]); return xs.join(); } :: xs.join() :: Array :: none :: n :: n
destructured parameter :: export function f({ xs }: { xs: string[] }) { return xs.join(); } :: xs.join() :: Array :: none :: n :: n
rest parameter of an array :: export function f(...xs: string[]) { return xs.join(); } :: xs.join() :: none :: none :: n :: n
inner binding shadows the parameter :: export function f(s: string, o: { trim(): string }) { { const s = o; return s.trim(); } } :: s.trim() :: none :: none :: n :: n
var redeclares the parameter :: export function f(s: string, t: string) { if (t) { var s = t; } return s.trim(); } :: s.trim() :: none :: none :: n :: n
unannotated parameter :: export function f(names: string[]) { return names.map((n) => n.trim()); } :: n.trim() :: none :: none :: n :: n
union of two built-ins :: export function f(x: string | number) { return x.toString(); } :: x.toString() :: none :: none :: n :: n
type alias of a built-in :: type Names = string[]; export function f(xs: Names) { return xs.join(); } :: xs.join() :: none :: Names :: n :: n
object literal receiver :: export function f() { return ({}).hasOwnProperty('a'); } :: ({}).hasOwnProperty('a') :: none :: none :: n :: y
object literal initializer :: export function f() { const o = {}; return o.hasOwnProperty('a'); } :: o.hasOwnProperty('a') :: none :: none :: n :: n
parenthesised object literal initializer :: export function f() { const o = ({}); return o.hasOwnProperty('a'); } :: o.hasOwnProperty('a') :: none :: none :: n :: n
tagged template receiver :: declare function tag(s: TemplateStringsArray): string; export function f() { return tag\`x\`.trim(); } :: tag\`x\`.trim() :: none :: none :: n :: y
three name parts :: export function f(o: { s: string }) { return o.s.trim(); } :: o.s.trim() :: String :: none :: n :: n
this property (unit R1b: new Map) :: export class K { private m = new Map<string, number>(); f() { return this.m.get('a'); } } :: this.m.get('a') :: none :: Map :: n :: n
for-of variable :: export function f(names: string[]) { for (const s of names) s.trim(); } :: s.trim() :: String :: none :: n :: n
call result :: declare function g(): string; export function f() { return g().trim(); } :: g().trim() :: none :: none :: n :: y
function type :: export function f(g: () => void) { return g.call(null); } :: g.call(null) :: none :: none :: n :: n
Function annotation is a type name :: export function f(g: Function) { return g.call(null); } :: g.call(null) :: none :: Function :: n :: n
Headers annotation :: export function f(h: Headers) { return h.get('a'); } :: h.get('a') :: none :: Headers :: n :: n
Iterator annotation :: export function f(it: Iterator<number>) { return it.next(); } :: it.next() :: none :: Iterator :: n :: n
Array of string is a type name :: export function f(xs: Array<string>) { return xs.indexOf('a'); } :: xs.indexOf('a') :: none :: Array :: n :: n
instanceof refuses the built-in :: export function f(xs: string[]) { if (xs instanceof Object) { return 0; } return xs.join(); } :: xs.join() :: none :: none :: n :: n
predicate in a test refuses the built-in :: declare function isStr(x: unknown): x is string; export function f(s: string) { if (isStr(s)) { return 0; } return s.trim(); } :: s.trim() :: none :: none :: n :: n
assertion statement refuses the built-in :: declare function assertStr(x: unknown): asserts x is string; export function f(s: string) { assertStr(s); return s.trim(); } :: s.trim() :: none :: none :: n :: n
guard in a nested arrow refuses the built-in :: declare function isStr(x: unknown): x is string; export function f(s: string) { const g = () => { if (isStr(s)) {} }; return s.trim(); } :: s.trim() :: none :: none :: n :: n
guard after the call refuses the built-in :: declare function assertStr(x: unknown): asserts x is string; export function f(s: string) { const t = s.trim(); assertStr(s); return t; } :: s.trim() :: none :: none :: n :: n
destructured const of an array literal :: export function f() { const [s] = ['a']; return s.trim(); } :: s.trim() :: none :: none :: n :: n
annotated any with a literal :: export function f() { const a: any = 'x'; return a.trim(); } :: a.trim() :: none :: none :: n :: n
call on a call of a literal :: export function f() { return 'a,b'.trim().split(','); } :: 'a,b'.trim().split(',') :: none :: none :: n :: y
this parameter typed string :: export function f(this: string) { return this.trim(); } :: this.trim() :: none :: none :: n :: n
Q3 interface merged with a class :: interface Log { extra(): void } class Log { write(): void {} } export function f() { const l = new Log(); l.write(); } :: l.write() :: none :: Log :: n :: n
member test after the site, nested :: import { Store } from './store'; export function f(s: Store) { s.put('k'); const g = () => (s.get('a') ? 1 : 0); } :: s.put('k') :: none :: Store :: y :: n
no member test carries no flag :: import { Store } from './store'; export function f(s: Store) { s.put('k'); } :: s.put('k') :: none :: Store :: n :: n
form c with form b, the put :: import { Store } from './store'; declare function isReady(s: Store): boolean; export function f(s: Store) { if (isReady(s) && s.get('a')) s.put('k'); } :: s.put('k') :: none :: none :: n :: n
form c with form b, the get :: import { Store } from './store'; declare function isReady(s: Store): boolean; export function f(s: Store) { if (isReady(s) && s.get('a')) s.put('k'); } :: s.get('a') :: none :: none :: n :: n
REWORK decision 406: receiver of a call in a condition, put :: import { Store } from './store'; export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.put('k') :: none :: Store :: y :: n
REWORK decision 406: receiver of a call in a condition, get :: import { Store } from './store'; export function f(s: Store) { if (s.get('a')) {} s.put('k'); } :: s.get('a') :: none :: Store :: y :: n
REWORK decision 406: generic member call in a negation, put :: import { Store } from './store'; export function f(s: Store) { if (!s.get<string>('a')) return; s.put('k'); } :: s.put('k') :: none :: Store :: y :: n
REWORK decision 406: generic member call in a negation, get :: import { Store } from './store'; export function f(s: Store) { if (!s.get<string>('a')) return; s.put('k'); } :: s.get<string>('a') :: none :: Store :: y :: n
member call in a test on new Set, add :: export function f() { const seen = new Set<string>(); if (!seen.has('a')) seen.add('a'); } :: seen.add('a') :: none :: Set :: y :: n
member call in a test on new Set, has :: export function f() { const seen = new Set<string>(); if (!seen.has('a')) seen.add('a'); } :: seen.has('a') :: none :: Set :: y :: n
Q3 new Map beside a type-only interface :: interface Map<K, V> { get(k: K): V } export function f() { const m = new Map<string, number>(); return m.get('k'); } :: m.get('k') :: none :: none :: n :: n
Q3 new Repo3 beside a type alias :: type Repo3 = { find(): void }; export function f() { const r = new Repo3(); return r.find(); } :: r.find() :: none :: none :: n :: n
Q3 new of a module-level class :: class Log { write(): void {} } export function f() { const l = new Log(); l.write(); } :: l.write() :: none :: Log :: n :: n
Q3 annotation beside a module-level interface :: interface Map<K, V> { get(k: K): V } export function f(m: Map<string, number>) { return m.get('k'); } :: m.get('k') :: none :: Map :: n :: n
`);

describe('RefSite.receiverBuiltin and receiverMemberTested (BMO-229 R1-lib)', () => {
  it.each(
    BUILTIN_SITE_ROWS.map(
      (row) =>
        [
          row.label,
          row.code,
          row.callText,
          row.builtin,
          row.typeName,
          row.tested,
          row.computed,
        ] as const,
    ),
  )('%s', async (_label, code, callText, builtin, typeName, tested, computed) => {
    const src = `${code}\n`;
    const site = callSiteFor(await extract(src), src, callText);
    expect([
      site.receiverBuiltin ?? 'none',
      site.receiverType ?? 'none',
      site.receiverMemberTested === true ? 'y' : 'n',
      site.computedReceiver === true ? 'y' : 'n',
    ]).toEqual([builtin, typeName, tested, computed]);
  });
});

// BMO-229 R1b + R1e (decisions 378, 394, 406, 409). Fields from the 9B Gherkin and contract.ts
// (this-property form, receiverBuiltin (C), receiverMemberTested), by hand. wrap: svc = class Svc
// over the R1b import; cls = `export class C`; open = the no-edge header; repo = the R1e import.
// Carrier columns: label :: wrap :: body :: call :: nameParts :: computed :: type :: builtin :: tested.
// '-' is absent. computed and tested are 'y' or 'n'.
// BMO-229 R1d (decisions 394, 414): "four name parts, no guard" and "property on another object of
// the class" left THIS_BARE_ROWS: a member step on this.s's type Store, and on o's type C, becomes
// receiverPath beside that receiverType (typescript-receivers-paths.test.ts pins the path).
const sourceWraps: Readonly<Record<string, (body: string) => string>> = {
  svc: (body) => `import { Store, Repo, Box } from './store';\nexport class Svc { ${body} }\n`,
  cls: (body) => `export class C { ${body} }\n`,
  open: (body) =>
    `import { Store, Repo, Sub } from './store';\ndeclare function isReady(s: unknown): boolean;\ndeclare function check(s: unknown): asserts s is Store;\n${body}\n`,
  repo: (body) => `import { Store, Repo } from './store';\n${body}\n`,
};

function sourceFor(wrap: string, body: string): string {
  const make = sourceWraps[wrap];
  if (make === undefined) throw new Error(`bad wrap ${wrap}`);
  return make(body);
}

// BMO-270 (decision 524): a test of this.s refuses only the calls it holds at (this-narrowing.test.ts),
// so seven rows with a test that holds nowhere near the call moved here from THIS_BARE_ROWS (an empty
// `if`, another method, a nested class, the call's own argument), and three lost their tested mark.
// Loop 13 decision 604: a field's value and a static block run with the class's `this`, so two rows more
// (typescript-receivers-fields.test.ts has the rest).
const THIS_CARRY_ROWS = table(
  `
annotated field, interface :: svc :: private s: Store; constructor(s: Store) { this.s = s; } m() { this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
annotated field, class :: svc :: r: Repo = new Repo(); m() { return this.r.find('a'); } :: this.r.find('a') :: this.r.find :: n :: Repo :: - :: n
new initializer :: svc :: private r = new Repo(); m() { return this.r.find('a'); } :: this.r.find('a') :: this.r.find :: n :: Repo :: - :: n
new with type arguments :: svc :: private b = new Box<string>(); m() { return this.b.take(); } :: this.b.take() :: this.b.take :: n :: Box :: - :: n
generic annotation :: svc :: b: Box<number> = new Box(); m() { return this.b.take(); } :: this.b.take() :: this.b.take :: n :: Box :: - :: n
overloaded signature :: svc :: s!: Store; m() { return this.s.get(1); } :: this.s.get(1) :: this.s.get :: n :: Store :: - :: n
optional field :: svc :: s?: Store; m() { this.s?.put('k'); } :: this.s?.put('k') :: this.s.put :: n :: Store :: - :: n
T or undefined, non-null :: svc :: s: Store | undefined; m() { this.s!.put('k'); } :: this.s!.put('k') :: this.s.put :: n :: Store :: - :: n
readonly declare field :: svc :: declare readonly s: Store; m() { this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
parameter property, private :: svc :: constructor(private s: Store) {} m() { this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
parameter property, readonly :: svc :: constructor(readonly s: Store) {} m() { this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
inside the constructor :: svc :: constructor(private s: Store) { this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
in an arrow inside a method :: svc :: s!: Store; m() { const g = () => this.s.put('k'); g(); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
in a getter :: svc :: s!: Store; get v() { return this.s.get('a'); } :: this.s.get('a') :: this.s.get :: n :: Store :: - :: n
static field, static method :: svc :: static r = new Repo(); static h() { return this.r.find('a'); } :: this.r.find('a') :: this.r.find :: n :: Repo :: - :: n
private name :: svc :: #s: Store; constructor(s: Store) { this.#s = s; } m() { this.#s.put('k'); } :: this.#s.put('k') :: put :: y :: Store :: - :: n
array type :: cls :: private xs: string[] = []; g() { this.xs.push('a'); } :: this.xs.push('a') :: this.xs.push :: n :: - :: Array :: n
readonly array type :: cls :: readonly xs: readonly string[] = []; g() { return this.xs.map((x) => x); } :: this.xs.map((x) => x) :: this.xs.map :: n :: - :: ReadonlyArray :: n
string literal :: cls :: private sep = ','; g() { return this.sep.split('x'); } :: this.sep.split('x') :: this.sep.split :: n :: - :: String :: n
Map annotation :: cls :: private m: Map<string, number> = new Map(); g() { this.m.get('k'); } :: this.m.get('k') :: this.m.get :: n :: Map :: - :: n
new Map() :: cls :: private m = new Map<string, number>(); g() { this.m.get('k'); } :: this.m.get('k') :: this.m.get :: n :: Map :: - :: n
member-tested built-in :: cls :: private m = new Map<string, number>(); g() { if (this.m.has('k')) {} this.m.get('k'); } :: this.m.get('k') :: this.m.get :: n :: Map :: - :: n
member-tested built-in, in the branch (BMO-270) :: cls :: private m = new Map<string, number>(); g() { if (this.m.has('k')) this.m.get('k'); } :: this.m.get('k') :: this.m.get :: n :: Map :: - :: y
member call in a test, workspace type :: open :: export class C { s!: Store; m() { if (this.s.get('a')) {} this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
type alias :: open :: type S = Store; export class C { s!: S; m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: S :: - :: n
through this.p :: repo :: export class C { constructor(private s: Store) {} m() { this.s.onChange('k'); } } :: this.s.onChange('k') :: this.s.onChange :: n :: Store :: - :: n
guards on this.t and o.s leave this.s alone :: open :: export class C { s!: Store; t!: Store; m(o: C) { check(this.t); check(o.s); if (this.t.get('a')) {} this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
a guard on this.s leaves the parameter s alone (R1a) :: open :: export class C { s!: Store; m(s: Store) { check(this.s); s.put('k'); } } :: s.put('k') :: s.put :: n :: Store :: - :: n
a method type parameter does not bind T (scope runs from C out) :: open :: export class C { s!: Store; m<Store>() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
a class declared in a function :: open :: export function f() { class L { s!: Store; m() { this.s.put('k'); } } return L; } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
a guard in a sibling class :: open :: class D { s!: Store; n() { check(this.s); } } export class C { s!: Store; m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
member call in a test in another method :: open :: export class C { s!: Store; n() { if (this.s.get('a')) {} } m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
member call in a test on a literal field :: cls :: private sep = ','; g() { if (this.sep.includes('x')) {} return this.sep.split('x'); } :: this.sep.split('x') :: this.sep.split :: n :: - :: String :: n
in a setter :: svc :: s!: Store; set v(x: string) { this.s.put(x); } :: this.s.put(x) :: this.s.put :: n :: Store :: - :: n
abstract class :: open :: export abstract class C { s!: Store; m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
quoted field name (sabotage gap: a string name declares P) :: open :: export class C { 'r' = new Repo(); m() { return this.r.find('a'); } } :: this.r.find('a') :: this.r.find :: n :: Repo :: - :: n
four name parts, no guard :: open :: export class C { s!: Store; m() { this.s.put.call(null, 'k'); } } :: this.s.put.call(null, 'k') :: this.s.put.call :: n :: Store :: - :: n
property on another object of the class :: open :: export class C { s!: Store; m(o: C) { o.s.put('k'); } } :: o.s.put('k') :: o.s.put :: n :: C :: - :: n
parenthesised this.s (R1d: parentheses removed) :: open :: export class C { s!: Store; m() { (this.s).put('k'); } } :: (this.s).put('k') :: put :: y :: Store :: - :: n
parenthesised private name (R1d: parentheses removed) :: open :: export class C { #s!: Store; m() { (this.#s).put('k'); } } :: (this.#s).put('k') :: put :: y :: Store :: - :: n
narrowed by instanceof :: open :: export class C { s!: Store; m() { if (this.s instanceof Sub) {} this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
guard in another method of the class :: open :: export class C { s!: Store; n() { check(this.s); } m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
this in a class field initializer :: open :: export class C { s!: Store; g = () => this.s.put('k'); } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
this in a static block :: open :: export class C { static s: Store; static { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
guard in a field arrow :: open :: export class C { s!: Store; g = () => { check(this.s); }; m() { this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
guard in a nested class :: open :: export class C { s!: Store; m() { class D { s!: Store; n() { check(this.s); } } void D; this.s.put('k'); } } :: this.s.put('k') :: this.s.put :: n :: Store :: - :: n
narrowed by instanceof, non-null :: open :: export class C { s?: Store; m() { if (this.s! instanceof Sub) {} this.s!.put('k'); } } :: this.s!.put('k') :: this.s.put :: n :: Store :: - :: n
four name parts :: open :: export class C { s!: Store; m() { this.s.put.call(this.s, 'k'); } } :: this.s.put.call(this.s, 'k') :: this.s.put.call :: n :: Store :: - :: n
literal field narrowed by a predicate in a test :: open :: export class C { private sep = ','; g() { if (isReady(this.sep)) {} return this.sep.split('x'); } } :: this.sep.split('x') :: this.sep.split :: n :: - :: String :: n
`,
  9,
);

const CLASS_EXPRESSION_BODY = "export const C = class { s!: Store; m() { this.s.put('k'); } };";

// BMO-229 R1h (decision 420): "inherited property" left this table; it carries receiverType C and
// receiverPath [s] now (typescript-receivers-this.test.ts).
// No-edge rows from "inherited property" through "narrowed by an assertion statement", except
// "type alias" (it carries receiverType S) and "class expression" (its own case below),
// plus the round-two rows (test review, sprint 9B). BMO-270 moved seven rows to THIS_CARRY_ROWS.
const THIS_BARE_ROWS = table(
  `
field with another initializer :: open :: declare function make(): Store; export class C { s = make(); m() { this.s.put('k'); } } :: this.s.put('k')
union of two types :: open :: export class C { s!: Store | Repo; m() { if ('put' in this.s) this.s.put('k'); } } :: this.s.put('k')
class type parameter shadows the name :: open :: export class C<Store extends { put(k: string): void }> { s!: Store; m() { this.s.put('k'); } } :: this.s.put('k')
type declared inside the enclosing function :: open :: export function f() { interface Store { put(k: string): void } class L { s!: Store; m() { this.s.put('k'); } } return L; } :: this.s.put('k')
getter property :: open :: export class C { get s(): Store { return null!; } m() { this.s.put('k'); } } :: this.s.put('k')
static and instance fields share the name :: open :: export class C { static s: Store; s!: Store; m() { this.s.put('k'); } } :: this.s.put('k')
instance field read in a static method :: open :: export class C { static s2 = 1; s!: Store; static h(this: any) { this.s.put('k'); } } :: this.s.put('k')
this rebound by a function expression :: open :: export class C { s!: Store; m() { return function (this: any) { this.s.put('k'); }; } } :: this.s.put('k')
object literal method :: open :: export const o = { s: null! as Store, m() { this.s.put('k'); } }; :: this.s.put('k')
narrowed by a predicate in a test :: open :: export class C { s!: Store; m() { if (isReady(this.s)) this.s.put('k'); } } :: this.s.put('k')
narrowed by an assertion statement :: open :: export class C { s!: Store; m() { check(this.s); this.s.put('k'); } } :: this.s.put('k')
static field read in an instance method :: open :: export class C { static s: Store; m() { this.s.put('k'); } } :: this.s.put('k')
this rebound by a function expression, no this parameter :: open :: export class C { s!: Store; m() { [1].forEach(function () { this.s.put('k'); }); } } :: this.s.put('k')
private name on another object :: open :: export class C { #s!: Store; m(o: C) { o.#s.put('k'); } } :: o.#s.put('k')
a static method named like the field :: open :: export class C { s!: Store; static s(): void {} m() { this.s.put('k'); } } :: this.s.put('k')
instance field, then a static field of the same name :: open :: export class C { s!: Store; static s: Repo; m() { this.s.put('k'); } } :: this.s.put('k')
an annotation that names no type, beside a new initializer :: open :: export class C { s: Store | Repo = new Repo(); m() { this.s.put('k'); } } :: this.s.put('k')
private name narrowed by an assertion statement :: open :: export class C { #s!: Store; m() { check(this.#s); this.#s.put('k'); } } :: this.#s.put('k')
parameter property default is not read :: open :: export class C { constructor(private r = new Repo()) {} m() { return this.r.find('a'); } } :: this.r.find('a')
a module-level interface makes new Map type-only :: open :: interface Map<K, V> { get(k: K): V } export class C { private m = new Map<string, number>(); g() { this.m.get('k'); } } :: this.m.get('k')
object literal method inside a method :: open :: export class C { s!: Store; m() { return { n() { this.s.put('k'); } }; } } :: this.s.put('k')
a class nested in a method that declares no s :: open :: export class C { s!: Store; m() { class D { n() { this.s.put('k'); } } return D; } } :: this.s.put('k')
`,
  4,
);

describe('RefSite receiver fields on this.p.f() (BMO-229 R1b, R1e)', () => {
  it.each(THIS_CARRY_ROWS)(
    '%s',
    async (_label, wrap, body, callText, parts, computed, typeName, builtin, tested) => {
      const src = sourceFor(wrap ?? '', body ?? '');
      const site = callSiteFor(await extract(src), src, callText ?? '');
      expect([
        site.nameParts.join('.'),
        site.computedReceiver === true ? 'y' : 'n',
        site.receiverType ?? '-',
        site.receiverBuiltin ?? '-',
        site.receiverMemberTested === true ? 'y' : 'n',
      ]).toEqual([parts, computed, typeName, builtin, tested]);
    },
  );

  // Loop 13 decision 617, ending the gap of decisions 92 and 399: `const C = class {..}` is the class C.
  it('class expression: the receiver fields of a declared class', async () => {
    const src = sourceFor('open', CLASS_EXPRESSION_BODY);
    const site = callSiteFor(await extract(src), src, "this.s.put('k')");
    expect([site.nameParts, site.receiverType]).toEqual([['this', 's', 'put'], 'Store']);
  });

  // contract.ts receiverType, the JavaScript form (BMO-268, decision 520b): the class and the field.
  it('JavaScript: a this.p.f() site carries its class and the path to the field', async () => {
    const src =
      "import { Repo } from './store';\nexport class C { r = new Repo(); m() { this.r.find('a'); } }\n";
    const site = callSiteFor(await extract(src, 'src/app.js'), src, "this.r.find('a')");
    expect([
      site.receiverType,
      site.receiverPath,
      site.receiverBuiltin,
      site.receiverMemberTested,
    ]).toEqual(['C', ['r'], undefined, undefined]);
  });

  it.each(THIS_BARE_ROWS)('carries none: %s', async (_label, wrap, body, callText) => {
    const src = sourceFor(wrap ?? '', body ?? '');
    const site = callSiteFor(await extract(src), src, callText ?? '');
    expect([site.receiverType, site.receiverBuiltin, site.receiverMemberTested]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

// BMO-229 R1c (decision 411): ExtractedFile.returnTypes, RefSite.receiverCall and the `new` receiver
// form of receiverType. Expected fields from contract.ts (DeclaredReturn, receiverCall, the `new`
// receiver form, receiverMemberTested) and the 9F Gherkin's "what the extractor carries", by hand.
// BG_A is the Gherkin Background's src/a.ts, verbatim; A_EXTRA holds the refusal table's own
// declarations once each; STORE_R1C and USE_R1C are the Background's src/store.ts and use.ts header.
const BG_A = `class Store { put(k: string): void { void k; } isOpen(): boolean { return true; } }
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
const A_EXTRA = `function inferred() { return new Store(); }
function id<T>(x: T): T { return x; }
class Box2<E> { constructor(private e: E) {} get(): E { return this.e; } }
class Other { put(k: string): void { void k; } }
class Gen<Store> { constructor(private v: Store) {} get(): Store { return this.v; } }
function either(): Store | Other { return new Store(); }
type Alias = Store; function aliased(): Alias { return new Store(); }
function ov(x: string): Store; function ov(x: number): Other; function ov(x: unknown): Store | Other { return new Store(); }
class B { add(): this { return this; } done(): void {} }
async function later(): Promise<Store> { return new Store(); }
`;
const STORE_R1C =
  "import type { Box } from './types'; export function makeBox(): Box { return { put() {} }; } export const arrowBox = (): Box => makeBox();\n";
const USE_R1C =
  "import { makeBox, arrowBox } from './store'; interface Box { put(k: string): void; }\n";

/** Each returnTypes entry under `fqn`, in channel order: `T=<returnType>`, `B=<returnBuiltin>`, `-`. */
const returnCells = (file: ExtractedFile, fqn: string): string[] =>
  (file.returnTypes ?? [])
    .filter((entry) => entry.fqn === fqn)
    .map(
      // Decision 533's returnTypeArgs are pinned in typescript-type-arguments.test.ts.
      ({ fqn: _fqn, returnTypeArgs: _args, ...rest }) =>
        Object.entries(rest)
          .map(([k, v]) => `${k === 'returnType' ? 'T' : k === 'returnBuiltin' ? 'B' : k}=${v}`)
          .join(' ') || '-',
    );

/** Every returnTypes entry, in channel order, as `<fqn> <cells>`; `none` without the key. */
const returnRows = (file: ExtractedFile): string[] | 'none' =>
  file.returnTypes === undefined
    ? 'none'
    : file.returnTypes.map(
        (e) => `${e.fqn} ${returnCells({ ...file, returnTypes: [e] }, e.fqn).join()}`,
      );

// src/a.ts (BG_A + A_EXTRA). Columns: fqn after `src/a.ts`/ :: the entries under it, comma-separated.
// Store#put (void), Store#isOpen (boolean), id (its own type parameter) and aliased (a type
// reference) are the contract's DeclaredReturn rules on the same file.
const A_RETURN_ROWS = table(
  `
makeStore(). :: T=Store
g(). :: B=String
names(). :: B=Array
index(). :: T=Map
maybe(). :: T=Store
Repo#find(). :: T=Entity
Finder#find(). :: T=Entity
Q#next(). :: T=Q
ev(). :: T=Ev
inferred(). :: -
Box2#get(). :: -
Gen#get(). :: -
B#add(). :: -
either(). :: -
ov(). :: T=Store, T=Other, -
later(). :: T=Promise
Store#put(). :: -
Store#isOpen(). :: B=Boolean
id(). :: -
aliased(). :: T=Alias
`,
  2,
);

// One function `export function h<sig> { return null!; }` in src/h.ts under RET_HDR. Columns:
// signature after the name :: h's one entry. DeclaredReturn's returnType and returnBuiltin rules.
const RET_HDR = "import { Store, Repo } from './store';\nimport * as st from './store';\n";
const SIGNATURE_ROWS = table(
  `
(): string :: B=String
(): number :: B=Number
(): bigint :: B=BigInt
(): symbol :: B=Symbol
(): string[] :: B=Array
(): [number, string] :: B=Array
(): readonly string[] :: B=ReadonlyArray
(): readonly [number, string] :: B=ReadonlyArray
(): string | undefined :: B=String
(): (string) :: B=String
(): string[] | null :: B=Array
(): Repo :: T=Repo
(): (Repo) :: T=Repo
(): Repo | null :: T=Repo
(): undefined | Repo | null :: T=Repo
(): Map<string, number> :: T=Map
(): Promise<Repo> :: T=Promise
(): Repo | Store :: -
(): string | number :: -
(): void :: -
(): any :: -
(): () => void :: -
(): { find(): void } :: -
(): st.Repo :: T=st.Repo
(x: unknown): x is Repo :: -
<Repo>(): Repo :: -
`,
  2,
);

const R1C_WRAPS: Readonly<Record<string, string>> = { a: BG_A, use: USE_R1C };

// Columns: label :: wrap (a = BG_A, use = USE_R1C) :: code :: call :: the inner call whose site id
// receiverCall names ('-' absent) :: receiverType ('-') :: receiverMemberTested (y/n).
const RECEIVER_CALL_ROWS = table(
  `
const = call :: a :: export function f() { const s = makeStore(); s.put('k'); } :: s.put('k') :: makeStore() :: - :: n
f().m(), same-file function :: a :: export function f() { makeStore().put('k'); } :: makeStore().put('k') :: makeStore() :: - :: n
let, never reassigned (Q5) :: a :: export function f() { let s = makeStore(); s.put('k'); } :: s.put('k') :: makeStore() :: - :: n
var, never reassigned :: a :: export function f() { var s = makeStore(); s.put('k'); } :: s.put('k') :: makeStore() :: - :: n
module-level const = call :: a :: const top = makeStore(); export function f() { top.put('k'); } :: top.put('k') :: makeStore() :: - :: n
method result :: a :: export function f(repo: Repo) { repo.find().save(); } :: repo.find().save() :: repo.find() :: - :: n
const = method result :: a :: export function f(repo: Repo) { const e = repo.find(); e.save(); } :: e.save() :: repo.find() :: - :: n
interface method signature's return :: a :: export function f(x: Finder) { x.find().save(); } :: x.find().save() :: x.find() :: - :: n
depth 2, the run :: a :: export function f(q: Q) { q.next().next().run(); } :: q.next().next().run() :: q.next().next() :: - :: n
depth 2, the middle next :: a :: export function f(q: Q) { q.next().next().run(); } :: q.next().next() :: q.next() :: - :: n
T or undefined return, non-null :: a :: export function f() { maybe()!.put('k'); } :: maybe()!.put('k') :: maybe() :: - :: n
T or undefined return, optional call :: a :: export function f() { maybe()?.put('k'); } :: maybe()?.put('k') :: maybe() :: - :: n
property member (R1e) :: a :: export function f() { ev().onChange(); } :: ev().onChange() :: ev() :: - :: n
parenthesised receiver call :: a :: export function f() { (makeStore()).put('k'); } :: (makeStore()).put('k') :: makeStore() :: - :: n
parenthesised initializer :: a :: export function f() { const s = (makeStore()); s.put('k'); } :: s.put('k') :: makeStore() :: - :: n
non-null initializer :: a :: export function f() { const s = maybe()!; s.put('k'); } :: s.put('k') :: maybe() :: - :: n
used in a nested arrow :: a :: export function f() { const s = makeStore(); const r = () => s.put('k'); r(); } :: s.put('k') :: makeStore() :: - :: n
imported function :: use :: export function f() { makeBox().put('k'); } :: makeBox().put('k') :: makeBox() :: - :: n
const = imported call :: use :: export function f() { const b = makeBox(); b.put('k'); } :: b.put('k') :: makeBox() :: - :: n
arrow-function const :: use :: export function f() { arrowBox().put('k'); } :: arrowBox().put('k') :: arrowBox() :: - :: n
guard (c), workspace type (Q4) :: a :: export function f() { const s = makeStore(); if (s.isOpen()) { return; } s.put('k'); } :: s.put('k') :: makeStore() :: - :: y
guard (c), the test call itself (Q4) :: a :: export function f() { const s = makeStore(); if (s.isOpen()) { return; } s.put('k'); } :: s.isOpen() :: makeStore() :: - :: y
guard (c), built-in return (Q4) :: a :: export function f() { const s = g(); if (s.includes('a')) { return; } s.trim(); } :: s.trim() :: g() :: - :: y
new T().m() (Q1) :: a :: export function f() { new Repo().find(); } :: new Repo().find() :: - :: Repo :: n
new Date() (Q1) :: a :: export function f() { new Date().toISOString(); } :: new Date().toISOString() :: - :: Date :: n
new T<..>() (Q1) :: a :: export function f() { new Set<string>().add('a'); } :: new Set<string>().add('a') :: - :: Set :: n
parenthesised new, non-null :: a :: export function f() { (new Repo())!.find(); } :: (new Repo())!.find() :: - :: Repo :: n
new of a module type-only name :: a :: interface Lone { find(): void } export function f() { new Lone().find(); } :: new Lone().find() :: - :: - :: n
new of a class the function declares :: a :: export function f() { class L { find(): void {} } new L().find(); } :: new L().find() :: - :: - :: n
const = new (R1a) :: a :: export function f() { const r = new Repo(); r.find(); } :: r.find() :: - :: Repo :: n
annotated const, call initializer (R1a) :: a :: export function f() { const s: Store = makeStore(); s.put('k'); } :: s.put('k') :: - :: Store :: n
annotated const, new initializer (R1a) :: a :: export function f() { const s: Sub = new Sub(); s.put('k'); } :: s.put('k') :: - :: Sub :: n
parameter receiver :: a :: export function f(s: Store) { s.put('k'); } :: s.put('k') :: - :: Store :: n
let reassigned after the call (Q5) :: a :: export function f() { let s = makeStore(); s.put('k'); s = makeStore(); } :: s.put('k') :: - :: - :: n
let reassigned before the call (Q5) :: a :: export function f() { let s = makeStore(); s = makeStore(); s.put('k'); } :: s.put('k') :: - :: - :: n
let reassigned in a nested arrow :: a :: export function f() { let s = makeStore(); const r = () => { s = makeStore(); }; r(); s.put('k'); } :: s.put('k') :: - :: - :: n
let, augmented assignment :: a :: export function f() { let s = maybe(); s ??= makeStore(); s.put('k'); } :: s.put('k') :: - :: - :: n
let, destructuring assignment :: a :: export function f() { let s = makeStore(); [s] = [makeStore()]; s.put('k'); } :: s.put('k') :: - :: - :: n
var, for-of variable :: a :: export function f() { var s = makeStore(); for (s of [makeStore()]) {} s.put('k'); } :: s.put('k') :: - :: - :: n
let, postfix increment :: a :: function count(): number { return 0; } export function f() { let n = count(); n++; n.toFixed(); } :: n.toFixed() :: - :: - :: n
var, prefix decrement :: a :: function count(): number { return 0; } export function f() { var n = count(); --n; n.toFixed(); } :: n.toFixed() :: - :: - :: n
let, object-pattern assignment :: a :: export function f(o: { s: Store }) { let s = makeStore(); ({ s } = o); s.put('k'); } :: s.put('k') :: - :: - :: n
annotated any, call initializer :: a :: export function f() { const s: any = makeStore(); s.put('k'); } :: s.put('k') :: - :: - :: n
annotated union, call initializer :: a :: export function f() { const s: Store | Sub = makeStore(); s.put('k'); } :: s.put('k') :: - :: - :: n
bound twice :: a :: export function f() { var s = makeStore(); var s = makeStore(); s.put('k'); } :: s.put('k') :: - :: - :: n
await, parenthesised (Q2) :: a :: async function later(): Promise<Store> { return new Store(); } export async function f() { (await later()).put('k'); } :: (await later()).put('k') :: - :: - :: n
const = await (Q2) :: a :: async function later(): Promise<Store> { return new Store(); } export async function f() { const s = await later(); s.put('k'); } :: s.put('k') :: - :: - :: n
as-expression initializer :: a :: export function f() { const s = makeStore() as Store; s.put('k'); } :: s.put('k') :: - :: - :: n
guard (a) instanceof :: a :: export function f() { const s = makeStore(); if (s instanceof Sub) { return; } s.put('k'); } :: s.put('k') :: - :: - :: n
guard (b) argument of a test :: a :: declare function isOk(x: unknown): boolean; export function f() { const s = makeStore(); if (isOk(s)) { return; } s.put('k'); } :: s.put('k') :: - :: - :: n
tagged template is no C :: a :: declare function tag(s: TemplateStringsArray): string; export function f() { tag\`x\`.trim(); } :: tag\`x\`.trim() :: - :: - :: n
a C with no call site of its own :: a :: export function f() { (() => makeStore())().put('k'); } :: (() => makeStore())().put('k') :: - :: - :: n
super(..) is no C :: a :: class K extends Store { constructor() { super().put('k'); } } :: super().put('k') :: - :: - :: n
import(..) is no C :: a :: export function f() { void import('./a').then((m) => m); } :: import('./a').then((m) => m) :: - :: - :: n
`,
  7,
);

const RET_SCOPE_SRC = `class Entity { save(): void {} }
export function top(): Entity { return new Entity(); }
interface F2<Entity> { find(): Entity; }
export function outer() { interface Entity { save(): void } function inner(): Entity { return { save() {} }; } return inner; }
export function gen<Entity>() { function inner2(): Entity { return null!; } return inner2; }
export const mk = function (): Entity { return new Entity(); };
export class C { m(x: string): Entity; m(x: unknown): Entity { void x; return new Entity(); } }
`;
const RET_SCOPE_ROWS = table(
  `
top(). :: T=Entity
F2#find(). :: -
outer().inner(). :: -
gen().inner2(). :: -
mk(). :: T=Entity
C#m(). :: T=Entity, T=Entity
`,
  2,
);

function r1cSource(wrap: string, code: string): string {
  const prefix = R1C_WRAPS[wrap];
  if (prefix === undefined) throw new Error(`bad wrap ${wrap}`);
  return `${prefix}${code}\n`;
}

describe('ExtractedFile.returnTypes (BMO-229 R1c)', () => {
  it('src/a.ts: the declared return of each function and method, overloads one entry each', async () => {
    const file = await extract(`${BG_A}${A_EXTRA}`, 'src/a.ts');
    expect(
      A_RETURN_ROWS.map(([fqn = '']) => [fqn, returnCells(file, `\`src/a.ts\`/${fqn}`)]),
    ).toEqual(A_RETURN_ROWS.map(([fqn = '', want = '']) => [fqn, want.split(', ')]));
  });

  it('src/store.ts: makeBox and the arrow-function const arrowBox return Box', async () => {
    const file = await extract(STORE_R1C, 'src/store.ts');
    expect([
      returnCells(file, '`src/store.ts`/makeBox().'),
      returnCells(file, '`src/store.ts`/arrowBox().'),
    ]).toEqual([['T=Box'], ['T=Box']]);
  });

  it.each(SIGNATURE_ROWS)('h%s', async (sig, want) => {
    const file = await extract(`${RET_HDR}export function h${sig} { return null!; }\n`, 'src/h.ts');
    expect(returnCells(file, '`src/h.ts`/h().')).toEqual([want]);
  });

  it('a getter, a setter and a constructor give none; a file with no function or method has no key', async () => {
    const src = `export class K {
  constructor(private n: number) {}
  get v(): string { return ''; }
  set v(x: string) { void x; }
  m(): number { return this.n; }
  static s(): readonly string[] { return []; }
}
export abstract class Abs { abstract a(): K; }
export function* gen(): Generator<number> { yield 1; }
`;
    const plain = await extract('export interface I { readonly n: number }\nexport const y = 1;\n');
    expect([returnRows(await extract(src, 'src/k.ts')), 'returnTypes' in plain]).toEqual([
      [
        '`src/k.ts`/K#m(). B=Number',
        '`src/k.ts`/K#s(). B=ReadonlyArray',
        '`src/k.ts`/Abs#a(). T=K',
        '`src/k.ts`/gen(). T=Generator',
      ],
      false,
    ]);
  });
  // DeclaredReturn.returnType's scope rule (an enclosing interface's or function's type parameter,
  // a binding in an enclosing function scope) and ExtractedFile.returnTypes' declaration forms (a
  // function expression held by a declarator, a class method's overload signatures). Columns: fqn
  // after `src/sc.ts`/ :: its entries.
  it.each(RET_SCOPE_ROWS)('src/sc.ts: %s', async (fqn, want = '') => {
    const file = await extract(RET_SCOPE_SRC, 'src/sc.ts');
    expect(returnCells(file, `\`src/sc.ts\`/${fqn}`)).toEqual(want.split(', '));
  });
  // Post-implementation (sprint 9F): ExtractedFile.returnTypes excepts every get or set accessor and
  // a class's constructor, an abstract accessor and constructor overload signatures included; an
  // interface method named `constructor` is a method, so it gives its entry.
  it('an abstract accessor and constructor overloads give none; an interface method named constructor gives one', async () => {
    const src = `class Store { put(): void {} }
export abstract class A { abstract get s(): Store; abstract set t(v: Store); abstract m(): Store; }
export class C { constructor(x: string); constructor(x: unknown) { void x; } }
export interface I { constructor(): Store; get g(): Store; }
`;
    expect(returnRows(await extract(src, 'src/acc.ts'))).toEqual([
      '`src/acc.ts`/Store#put(). -',
      '`src/acc.ts`/A#m(). T=Store',
      '`src/acc.ts`/I#constructor(). T=Store',
    ]);
  });
  // Post-implementation (sprint 9F sabotage gap): every METHOD here is a constructor or an accessor,
  // so the file lists no entry, and ExtractedFile.returnTypes is then absent, not empty.
  it('a file whose methods are only a constructor and accessors has no returnTypes key', async () => {
    const src = `export class K {
  constructor(private n: number) {}
  get v(): number { return this.n; }
  set v(x: number) { void x; }
}
`;
    expect('returnTypes' in (await extract(src, 'src/only.ts'))).toBe(false);
  });
});

describe('RefSite.receiverCall and the new receiver form (BMO-229 R1c)', () => {
  it.each(RECEIVER_CALL_ROWS)(
    '%s',
    async (_label, wrap = '', code = '', callText = '', inner = '', typeName, tested) => {
      const src = r1cSource(wrap, code);
      const file = await extract(src);
      const site = callSiteFor(file, src, callText);
      expect([
        site.receiverCall ?? '-',
        site.receiverType ?? '-',
        site.receiverBuiltin ?? '-',
        site.receiverMemberTested === true ? 'y' : 'n',
        file.refSites.filter((s) => s.kind !== 'call' && s.receiverCall !== undefined),
      ]).toEqual([
        inner === '-' ? '-' : callSiteFor(file, src, inner).id,
        typeName,
        '-',
        tested,
        [],
      ]);
    },
  );

  it('TSX carries receiverCall and returnTypes; JavaScript and Python carry neither', async () => {
    const tsxSrc = `${BG_A}export function V() { makeStore().put('k'); return <div />; }\n`;
    const tsx = await extract(tsxSrc, 'src/view.tsx');
    const jsSrc =
      "function makeStore() { return { put(k) { return k; } }; }\nexport function f() { makeStore().put('k'); const s = makeStore(); s.put('k'); }\n";
    const js = await extract(jsSrc, 'src/app.js');
    const pySrc = "def make() -> str:\n    return ''\n\n\ndef f():\n    return make().strip()\n";
    const py = await extract(pySrc, 'src/app.py');
    expect([
      callSiteFor(tsx, tsxSrc, "makeStore().put('k')").receiverCall,
      returnCells(tsx, '`src/view.tsx`/makeStore().'),
      'returnTypes' in js,
      'returnTypes' in py,
      [...js.refSites, ...py.refSites].filter((s) => s.receiverCall !== undefined),
    ]).toEqual([callSiteFor(tsx, tsxSrc, 'makeStore()').id, ['T=Store'], false, false, []]);
  });

  // C-EXTRACT's elementDigest hashes every ref site, receiverCall included.
  it('elementDigest covers receiverCall', async () => {
    const src = r1cSource('a', "export function f() { makeStore().put('k'); }");
    const file = await extract(src);
    expect(callSiteFor(file, src, "makeStore().put('k')").receiverCall).toBe(
      callSiteFor(file, src, 'makeStore()').id,
    );
    const carried = { nodes: file.nodes, symbols: file.symbols, edges: file.edges };
    const bare = file.refSites.map(({ receiverCall: _c, ...site }) => site);
    expect([
      file.elementDigest === elementDigest({ ...carried, refSites: file.refSites }),
      file.elementDigest === elementDigest({ ...carried, refSites: bare }),
    ]).toEqual([true, false]);
  });
});
