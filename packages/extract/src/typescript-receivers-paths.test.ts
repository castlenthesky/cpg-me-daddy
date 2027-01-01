// BMO-229 R1d (decisions 394, 411, 414): RefSite.receiverPath and the TypeMember type fields through
// createExtractor on real trees. The sources are the 9G probe project's src/*.ts (gk2), verbatim; use.ts
// gains one line, n12b, the Gherkin's own text for its "module-level local type in a literal member"
// row (the probe's n12 passes o to inner(o) first, guard form (b)). Every expected carrier is worked out
// by hand from contract.ts's receiverPath, receiverType, receiverBuiltin, receiverCall and TypeMember
// docs and the 9G Gherkin; none is read from running code.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, RefSite, TypeMember } from './contract';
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

async function extract(source: string, path: string): Promise<ExtractedFile> {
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

const rows = (raw: string) =>
  raw
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));

const TYPES_TS = `export interface Store { put(k: string): void; isOpen(): boolean; }
export interface Io { err(line: string): void; }
export interface Opts { s: Store; o?: Store; items: readonly Store[]; names: string[]; set: Set<Store>; arr: Array<Store>; tags: ReadonlySet<string>; meta: { tag: string }; n: number; idx: Map<string, Store>; pair: Store | Io; cb: () => void; get?(): Store }
export interface Deps { io: Io; opts: Opts }
export interface Box<T> { v: T; s: Store }
export interface SubOpts extends Opts { extra: Store }
export class Holder { s: Store; static shared: Store; m = new Map<string, number>(); count = 0; constructor(public readonly io: Io, s: Store) { this.s = s; } get g(): Store { return this.s; } }
export function makeDeps(): Deps { throw new Error('x'); }
export function isSub(x: Opts): x is SubOpts { return 'extra' in x; }
`;

const OTHER_TS = `import type { Store as TheStore } from './types';
interface Store { put(k: string): void; }
export interface Wrap { s: Store; t: TheStore }
export function unused(x: Store): Store { return x; }
`;

const USE_TS = `import type { Deps, Opts, Store, Box, Holder, SubOpts } from './types';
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

const OPT_TS = `import type { Opts, Store } from './types';
export function o01(o: Opts) { o.o.put('k'); }
export function o02(o: Opts) { o.o?.put('k'); o.o!.put('k'); }
export function o03({ xs = [] }: { xs?: string[] }) { xs.join(); }
export function o04({ o }: Opts) { o.put('k'); o?.put('k'); }
export function o05(x: { s?: Store }) { x.s.put('k'); x.s?.put('k'); }
export function o06(us: (Store | undefined)[]) { for (const f of us) f.put('k'); }
export function o07(x: { s: Store | undefined }) { x.s.put('k'); x.s!.put('k'); }
`;

// Columns: function (or class) :: call text, `@n` the n-th such call on that line :: carrier.
// Carrier: `none`, or T=receiverType B=receiverBuiltin C=<receiverCall's call text@n on the same
// line> P=receiverPath (comma-separated) M (receiverMemberTested), in that order.
const USE_ROWS = `
r01 :: xs.join() :: B=Array
r02 :: o.s.put('k') :: T=Store
r03 :: s.trim() :: B=String
r03 :: st.put('k') :: T=Store
r04 :: s.put('k') :: T=Opts P=s
r05 :: io.err('x') :: T=Deps P=io
r05 :: deps.io.err('y') :: T=Deps P=io
r05 :: deps.opts.s.put('k') :: T=Deps P=opts,s
r06 :: o.items.some((x) => x === undefined) :: T=Opts P=items
r06 :: st.put('k') :: T=Opts P=items,[]
r06 :: o.names.join() :: T=Opts P=names
r06 :: o.set.has(o.s) :: T=Opts P=set
r06 :: o.idx.get('k') :: T=Opts P=idx
r07 :: d.io.err('z') :: C=makeDeps()@1 P=io
r07 :: makeDeps().io.err('w') :: C=makeDeps()@2 P=io
r07 :: opts.s.put('k') :: C=makeDeps()@3 P=opts,s
C :: this.deps.io.err('c') :: T=Deps P=io
C :: st.put('k') :: T=Store
r08 :: renamed.put('k') :: T=Opts P=s
r08 :: o.put('k') :: T=Opts P=o?
r09 :: s.put('k') :: T=Deps P=opts,s
r10 :: a.put('k') :: T=Store
r10 :: b.put('k') :: T=Store
r10 :: c.put('k') :: T=Store
r10 :: d.put('k') :: T=Store
r10 :: e.put('k') :: T=Store
r10 :: f?.put('k') :: T=Store
r11 :: st.put('k') :: T=Opts P=arr,[]
r11 :: t.trim() :: T=Opts P=tags,[]
r12 :: w.s.put('k') :: T=Wrap P=s
r12 :: w.t.isOpen() :: T=Wrap P=t
r13 :: h.s.put('k') :: T=Holder P=s
r13 :: h.io.err('x') :: T=Holder P=io
r13 :: h.m.get('k') :: T=Holder P=m
r13 :: h.count.toFixed() :: T=Holder P=count
r14 :: o.a.s.put('k') :: T=Store
n01 :: o.meta.tag.trim() :: T=Opts P=meta,tag
n01 :: o.pair.toString() :: T=Opts P=pair
n01 :: o.n.toFixed() :: T=Opts P=n
n01 :: o.n.toFixed().trim() :: C=o.n.toFixed()@1
n02 :: b.v.put('k') :: T=Box P=v
n02 :: b.s.put('k') :: T=Box P=s
n03 :: x.s.put('k') :: T=SubOpts P=s
n03 :: x.extra.put('k') :: T=SubOpts P=extra
n04 :: o.s.put('k') :: none
n05 :: o.s.put('k') :: none
n06 :: o.s.isOpen() :: T=Opts P=s M
n06 :: o.s.put('k') :: T=Opts P=s M
n06 :: o.items.some(Boolean) :: T=Opts P=items
n07 :: h.g.put('k') :: T=Holder P=g
n08 :: v.put('k') :: none
n08 :: st.put('k') :: none
n09 :: rest.s.put('k') :: none
n10 :: a.put('k') :: none
n11 :: x.put('k') :: none
n12 :: p.s.put('k') :: none
n12 :: o.s.put('k') :: none
n12b :: o.s.put('k') :: T=Local
n13 :: st.put('k') :: none
n13 :: k.trim() :: none
n14 :: s.put('k') :: none
`;

const OPT_ROWS = `
o01 :: o.o.put('k') :: T=Opts P=o
o02 :: o.o?.put('k') :: T=Opts P=o?
o02 :: o.o!.put('k') :: T=Opts P=o?
o03 :: xs.join() :: B=Array
o04 :: o.put('k') :: T=Opts P=o
o04 :: o?.put('k') :: T=Opts P=o?
o05 :: x.s.put('k') :: none
o05 :: x.s?.put('k') :: T=Store
o06 :: f.put('k') :: none
o07 :: x.s.put('k') :: none
o07 :: x.s!.put('k') :: T=Store
`;

// Contract forms the probe does not hold: a member step on the this-property form's type and on a
// parameter's class type becomes the path; a for-of over Array<T> is no element step in a file that
// declares its own Array; on a two-step path the `?` goes on the step right before the `?.`.
const FORM_TS = `import type { Deps, Store } from './types';
interface Array<T> { only(): T }
export class K { s!: Store; ys!: Array<Store>; m(o: K) { this.s.put.call(null, 'k'); o.s.put('k'); } }
export function g(ys: Array<Store>) { for (const y of ys) y.put('k'); }
export function q(d: Deps) { d.opts.o?.put('k'); d.opts?.s.put('k'); }
`;

const FORM_ROWS = `
K :: this.s.put.call(null, 'k') :: T=Store P=put
K :: o.s.put('k') :: T=K P=s
g :: y.put('k') :: none
q :: d.opts.o?.put('k') :: T=Deps P=opts,o?
q :: d.opts?.s.put('k') :: T=Deps P=opts?,s
`;

const sliceLine = (src: string, r: SourceRange) =>
  r.startRow === r.endRow
    ? (src.split('\n')[r.startRow] ?? '').slice(r.startColumn, r.endColumn)
    : '';

/** The `call` site of the `nth` CALL whose text is `text` on the line declaring `owner`. */
function siteIn(file: ExtractedFile, src: string, owner: string, call: string): RefSite {
  const [text = '', nth = '1'] = call.split('@');
  const marker = /^[A-Z]/.test(owner) ? `class ${owner} {` : `function ${owner}(`;
  const row = src.split('\n').findIndex((line) => line.includes(marker));
  if (row < 0) throw new Error(`no line declares ${owner}`);
  const [node] = file.nodes
    .filter(
      (n) => n.label === 'CALL' && n.range.startRow === row && sliceLine(src, n.range) === text,
    )
    .toSorted((a, b) => a.range.startColumn - b.range.startColumn)
    .slice(Number(nth) - 1);
  if (node === undefined) throw new Error(`no CALL ${call} on the line of ${owner}`);
  const [site, more] = file.refSites.filter((s) => s.kind === 'call' && s.nodeId === node.id);
  if (!site || more) throw new Error(`expected 1 site for ${node.id}`);
  return site;
}

function carrierOf(site: RefSite): string {
  const cells = [
    ...(site.receiverType === undefined ? [] : [`T=${site.receiverType}`]),
    ...(site.receiverBuiltin === undefined ? [] : [`B=${site.receiverBuiltin}`]),
    ...(site.receiverCall === undefined ? [] : [`C=${site.receiverCall}`]),
    ...(site.receiverPath === undefined ? [] : [`P=${site.receiverPath.join(',')}`]),
    ...(site.receiverMemberTested === true ? ['M'] : []),
  ];
  return cells.length === 0 ? 'none' : cells.join(' ');
}

/**
 * Each row whose carrier differs, and each site of the file that breaks receiverPath's own shape:
 * only on a `call` site, never empty, beside exactly one of receiverType and receiverCall, never
 * beside receiverBuiltin.
 */
function carrierProblems(file: ExtractedFile, src: string, raw: string): string[] {
  const wrong = rows(raw).flatMap(([owner = '', call = '', want = '']) => {
    const got = carrierOf(siteIn(file, src, owner, call));
    const expected = want
      .split(' ')
      .map((cell) =>
        cell.startsWith('C=') ? `C=${siteIn(file, src, owner, cell.slice(2)).id}` : cell,
      )
      .join(' ');
    return got === expected ? [] : [`${owner} ${call}: got ${got}, want ${expected}`];
  });
  const misshapen = withoutUses(file).refSites.flatMap((s) =>
    s.receiverPath !== undefined &&
    (s.kind !== 'call' ||
      s.receiverPath.length === 0 ||
      s.receiverBuiltin !== undefined ||
      (s.receiverType === undefined) === (s.receiverCall === undefined))
      ? [`${s.id}: receiverPath ${carrierOf(s)}`]
      : [],
  );
  return [...wrong, ...misshapen];
}

const NEW_FIELDS = ['type', 'typeBuiltin', 'elementType', 'elementBuiltin', 'nullable'] as const;

/** `<Type>.<name> <kind> [static]` then each new field present (a key with no value shows too). */
function memberLine(m: TypeMember): string {
  const owner = m.typeFqn.replace(/^`[^`]*`\//, '').replace(/#$/, '');
  const fields = NEW_FIELDS.flatMap((k) =>
    Object.hasOwn(m, k)
      ? [k === 'nullable' ? `nullable=${String(m[k])}` : `${k}=${String(m[k])}`]
      : [],
  );
  return [`${owner}.${m.name}`, m.kind, ...(m.static ? ['static'] : []), ...fields].join(' ');
}

const lines = (raw: string) => raw.trim().split('\n');

// src/types.ts's typeMembers in source order: the R1a entries, with the new fields worked out from
// TypeMember's docs (receiverType's annotation rule, receiverBuiltin's forms, the iterable forms).
const TYPES_MEMBERS = `
Store.put method
Store.isOpen method
Io.err method
Opts.s property type=Store
Opts.o property type=Store nullable=true
Opts.items property typeBuiltin=ReadonlyArray elementType=Store
Opts.names property typeBuiltin=Array elementBuiltin=String
Opts.set property type=Set elementType=Store
Opts.arr property type=Array elementType=Store
Opts.tags property type=ReadonlySet elementBuiltin=String
Opts.meta property
Opts.n property typeBuiltin=Number
Opts.idx property type=Map
Opts.pair property
Opts.cb property
Opts.get method
Deps.io property type=Io
Deps.opts property type=Opts
Box.v property
Box.s property type=Store
SubOpts.extra property type=Store
Holder.s property type=Store
Holder.shared property static type=Store
Holder.m property type=Map
Holder.count property typeBuiltin=Number
Holder.io property type=Io
Holder.g accessor
`;

const OTHER_MEMBERS = `
Store.put method
Wrap.s property type=Store
Wrap.t property type=TheStore
`;

const USE_C_MEMBERS = `
C.deps property type=Deps
C.items property typeBuiltin=ReadonlyArray elementType=Store
C.run method
`;

// Not at the file's top level: a function's interface lists its entries (R1a) with no new field; a
// namespace's is a declaration of the file (loop 13, sprint 13Y-a), and lists them as Top does.
const NESTED_TS = `import type { Store } from './types';
export interface Top { s: Store }
export function f(): number { interface Inner { s: Store; xs: Store[] } return 0; }
export namespace NS { export interface Deep { s: Store; n: number } }
`;

const IMPORTED_ARRAY_TS = `import type { Array } from './mine';
import type { Store } from './types';
export interface J { a: Array<Store>; b: ReadonlySet<Store> }
export function h(xs: Array<Store>) { for (const x of xs) x.put('k'); }
`;

// An element step right after a root on an Array<T> the file imports is no array annotation: none.
const IMPORTED_ARRAY_ROWS = `
h :: x.put('k') :: none
`;

// Guard forms (a) and (c) on a reference before the receiver (the root identifier `o` of `o.s`, the
// dotted prefix `d.opts` of `d.opts.s`) refuse every field (receiverPath's Guards bullet).
const GUARD_TS = `import type { Deps, Opts } from './types';
export function ga1(o: Opts) { if (o instanceof Object) {} o.s.put('k'); }
export function gc1(o: Opts) { if (o.toString()) {} o.s.put('k'); }
export function ga2(d: Deps) { if (d.opts instanceof Object) {} d.opts.s.put('k'); }
export function gc2(d: Deps) { if (d.opts.toString()) {} d.opts.s.put('k'); }
`;

const GUARD_ROWS = `
ga1 :: o.s.put('k') :: none
gc1 :: o.s.put('k') :: none
ga2 :: d.opts.s.put('k') :: none
gc2 :: d.opts.s.put('k') :: none
`;

// The roots `this.#P` and `new T(..)` (a module-level class, or an interface-only name: decision 406)
// followed by a member step; an element step read under `?.` and `!`, which never carries `?`.
const ROOT_TS = `import type { Deps, Io, Opts, Store } from './types';
import { Holder } from './types';
interface Lone { s: Store }
export class PrivD { #d!: Deps; run(): void { this.#d.io.err('x'); } }
export function nw1(io: Io, st: Store) { new Holder(io, st).s.put('k'); const { s } = new Holder(io, st); s.put('k'); }
export function nw2() { new Lone().s.put('k'); }
export function el1(o: Opts) { for (const st of o.items) { st?.put('k'); st!.put('k'); } }
`;

const ROOT_ROWS = `
PrivD :: this.#d.io.err('x') :: T=Deps P=io
nw1 :: new Holder(io, st).s.put('k') :: T=Holder P=s
nw1 :: s.put('k') :: T=Holder P=s
nw2 :: new Lone().s.put('k') :: none
el1 :: st?.put('k') :: T=Opts P=items,[]
el1 :: st!.put('k') :: T=Opts P=items,[]
`;

// A binding met again in its own reading (an outer binding of the name changes nothing), a string or
// computed key, a method signature, two signatures of one name, a step on a built-in, and a reassigned
// `let` read through a call: none. An annotated pattern's owner is its annotation, not its initializer.
const KEY_TS = `import type { Opts, Store, SubOpts } from './types';
import { makeDeps } from './types';
export function cy1(s: Opts) { { const { s } = s; s.put('k'); } }
export function cy2(x: Store[]) { for (const x of x) x.put('k'); }
export function k01({ 's': a }: Opts) { a.put('k'); }
export function k02({ ['s']: b }: Opts) { b.put('k'); }
export function k03(o: { s(): Store }) { o.s.put('k'); }
export function k04(o: { s: Store; s: Store }) { o.s.put('k'); }
export function k05(o: { s: string }) { o.s.trim.call(null); }
export function d01(x: SubOpts) { const { s }: Opts = x; s.put('k'); }
export function d02() { let d = makeDeps(); d = makeDeps(); d.io.err('x'); }
export function d03(o: Opts) { let { opts } = makeDeps(); opts = o; opts.s.put('k'); }
`;

const KEY_ROWS = `
cy1 :: s.put('k') :: none
cy2 :: x.put('k') :: none
k01 :: a.put('k') :: none
k02 :: b.put('k') :: none
k03 :: o.s.put('k') :: none
k04 :: o.s.put('k') :: none
k05 :: o.s.trim.call(null) :: none
d01 :: s.put('k') :: T=Opts P=s
d02 :: d.io.err('x') :: none
d03 :: opts.s.put('k') :: none
`;

// A step this file folds (an inline literal's member, an array annotation's element), then a member
// step on the named type it reaches: the path starts there. A fold to its end carries no path.
const FOLD_TS = `import type { Deps, Store } from './types';
export function f01(o: { d: Deps }) { o.d.io.err('x'); }
export function f02(ds: Deps[]) { for (const e of ds) e.io.err('y'); }
export function f03(p: { xs: Store[] }) { for (const x of p.xs) x.put('k'); }
`;

const FOLD_ROWS = `
f01 :: o.d.io.err('x') :: T=Deps P=io
f02 :: e.io.err('y') :: T=Deps P=io
f03 :: x.put('k') :: T=Store
`;

// TypeMember's nullable and element refusals, and a `new` of a module-level interface-only name.
const MEMBER_FORMS_TS = `import type { Store } from './types';
export interface Nul { a: Store | undefined; b: Store | null; c: (Store | undefined)[]; d: Array<Store | null> }
export interface Bx<T> { xs: T[] }
interface Pool { x(): void }
export class P2 { p = new Pool(); }
`;

// memberLine prints every type field present, so a field absent here is pinned absent.
const MEMBER_FORMS = `
Nul.a property type=Store nullable=true
Nul.b property type=Store nullable=true
Nul.c property typeBuiltin=Array
Nul.d property type=Array
Bx.xs property typeBuiltin=Array
Pool.x method
P2.p property
`;

// Post-implementation (sprint 9G, after the oracle and sabotage): a `new o.P(..)` CALL keeps its
// receiver (decision 409 answers it as a property edge), on a root and through a chain; a scope that
// binds T as an interface refuses the `new` form (receiverType's scope bullet); a member step after a
// nullable inline-literal member refuses unless that member is null-safe (receiverPath nullability).
const POST_TS = `import type { Deps, Io, Opts, Store } from './types';
import { Holder } from './types';
export function pn1(o: Opts, d: Deps) { new o.Ctor('k'); new d.opts.Ctor('k'); }
export function pn2(io: Io, st: Store) { interface Holder { x: number } new Holder(io, st).s.put('k'); }
export function pn3(o: { s?: { t: Store } }) { o.s.t.put('k'); o.s?.t.put('k'); }
`;
const POST_ROWS = `
pn1 :: new o.Ctor('k') :: T=Opts
pn1 :: new d.opts.Ctor('k') :: T=Deps P=opts
pn2 :: new Holder(io, st).s.put('k') :: none
pn3 :: o.s.t.put('k') :: none
pn3 :: o.s?.t.put('k') :: T=Store
`;
const DIGEST_TS = `import type { Deps } from './types';
export function r05(deps: Deps) { deps.io.err('y'); }
`;

describe('RefSite.receiverPath: the 9G probe sources (BMO-229 R1d)', () => {
  it('src/use.ts: destructured keys, member chains and for-of elements', async () => {
    const file = await extract(USE_TS, 'src/use.ts');
    expect(carrierProblems(file, USE_TS, USE_ROWS)).toEqual([]);
  });

  it('src/opt.ts: an optional or `| undefined` step is null-safe only by ?., ! or a default', async () => {
    const file = await extract(OPT_TS, 'src/opt.ts');
    expect(carrierProblems(file, OPT_TS, OPT_ROWS)).toEqual([]);
  });

  it('this.P and a class-typed parameter start a path; a bound Array gives no element step', async () => {
    const file = await extract(FORM_TS, 'src/form.ts');
    expect(carrierProblems(file, FORM_TS, FORM_ROWS)).toEqual([]);
  });

  it('an imported Array gives no element step', async () => {
    const file = await extract(IMPORTED_ARRAY_TS, 'src/imported.ts');
    expect(carrierProblems(file, IMPORTED_ARRAY_TS, IMPORTED_ARRAY_ROWS)).toEqual([]);
  });

  it('guard forms (a) and (c) on a root or a dotted prefix before the receiver refuse it', async () => {
    const file = await extract(GUARD_TS, 'src/guard.ts');
    expect(carrierProblems(file, GUARD_TS, GUARD_ROWS)).toEqual([]);
  });

  it('this.#P and new T(..) roots take a member step; an element step never carries ?', async () => {
    const file = await extract(ROOT_TS, 'src/root.ts');
    expect(carrierProblems(file, ROOT_TS, ROOT_ROWS)).toEqual([]);
  });

  it('cycles, key and member forms, reassignment refuse; an annotated pattern reads its annotation', async () => {
    const file = await extract(KEY_TS, 'src/key.ts');
    expect(carrierProblems(file, KEY_TS, KEY_ROWS)).toEqual([]);
  });

  it('a folded step then a member step on a named type starts the path there', async () => {
    const file = await extract(FOLD_TS, 'src/fold.ts');
    expect(carrierProblems(file, FOLD_TS, FOLD_ROWS)).toEqual([]);
  });

  it('a new o.P(..) callee keeps its receiver; a local interface T and a nullable literal member refuse', async () => {
    const file = await extract(POST_TS, 'src/post.ts');
    expect(carrierProblems(file, POST_TS, POST_ROWS)).toEqual([]);
  });
  // C-EXTRACT's elementDigest hashes every ref site, receiverPath included.
  it('elementDigest covers receiverPath', async () => {
    const file = await extract(DIGEST_TS, 'src/digest.ts');
    expect(siteIn(file, DIGEST_TS, 'r05', "deps.io.err('y')").receiverPath).toEqual(['io']);
    const carried = { nodes: file.nodes, symbols: file.symbols, edges: file.edges };
    const bare = file.refSites.map(({ receiverPath: _p, ...site }) => site);
    expect([
      elementDigest(file) === elementDigest({ ...carried, refSites: file.refSites }),
      elementDigest(file) === elementDigest({ ...carried, refSites: bare }),
    ]).toEqual([true, false]);
  });
});

describe('TypeMember type, typeBuiltin, elementType, elementBuiltin, nullable (BMO-229 R1d)', () => {
  it('src/types.ts, src/other.ts and use.ts class C: each property entry carries its type fields', async () => {
    const types = await extract(TYPES_TS, 'src/types.ts');
    const other = await extract(OTHER_TS, 'src/other.ts');
    const use = await extract(USE_TS, 'src/use.ts');
    const ownC = (use.typeMembers ?? []).filter((m) => m.typeFqn === '`src/use.ts`/C#');
    expect([
      (types.typeMembers ?? []).map(memberLine),
      (other.typeMembers ?? []).map(memberLine),
      ownC.map(memberLine),
    ]).toEqual([lines(TYPES_MEMBERS), lines(OTHER_MEMBERS), lines(USE_C_MEMBERS)]);
  });

  it('a type not at top level carries none; Array<T> has no elementType where the file binds Array', async () => {
    const nested = await extract(NESTED_TS, 'src/nested.ts');
    const form = await extract(FORM_TS, 'src/form.ts');
    const imported = await extract(IMPORTED_ARRAY_TS, 'src/imported.ts');
    expect([
      (nested.typeMembers ?? []).filter((m) => m.typeFqn.endsWith('#')).map(memberLine),
      (form.typeMembers ?? []).map(memberLine),
      (imported.typeMembers ?? []).map(memberLine),
    ]).toEqual([
      [
        'Top.s property type=Store',
        'f().Inner.s property',
        'f().Inner.xs property',
        'NS/Deep.s property type=Store',
        'NS/Deep.n property typeBuiltin=Number',
      ],
      ['Array.only method', 'K.s property type=Store', 'K.ys property type=Array', 'K.m method'],
      ['J.a property type=Array', 'J.b property type=ReadonlySet elementType=Store'],
    ]);
  });

  it('a nullable member; no elementType for a nullable or type-parameter element; no type for new of an interface', async () => {
    const file = await extract(MEMBER_FORMS_TS, 'src/members.ts');
    expect((file.typeMembers ?? []).map(memberLine)).toEqual(lines(MEMBER_FORMS));
  });
});
