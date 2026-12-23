// Loop 13 decision 604 (sprint 13W): the receiver of `this.P.N()` in a class field's value and in a static
// block (C-EXTRACT RefSite.receiverType), through createExtractor on real trees. Every expected reading is
// worked out by hand from ECMA-262, never read from running code:
// - 15.7.10, 15.7.14: a field's value runs with the instance as `this`, a static field's and a static block with the
//   class; so P is an instance field in the first, a static one in the others, as in a method of each kind;
// - 10.2.1.1, 9.1.2: an arrow function has the `this` of the code around it, however deep; every other
//   function, an object literal's method and accessor included, has one of its own, as a class inside does;
// - 13.2.5.4, 15.7.14: a member's computed name, and a decorator, run where the class stands, with the `this` there.
// READINGS holds what each piece of code reads with each `this`. The FORMS put it in a member; the first form of
// each table is a method, which carried these readings before this unit: the bar is that the others say the same.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite } from './contract';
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
    if (out.file.syntaxError !== undefined) throw new Error(`${out.file.syntaxError}: ${source}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

/** `<receiverType or receiverBuiltin>.<receiverPath> <the members receiverTestedBy names>`, or `-`. */
const reading = (site: RefSite): string => {
  const root = site.receiverType ?? site.receiverBuiltin ?? (site.receiverCall && 'call');
  if (root === undefined) return '-';
  const tested = site.receiverMemberTested === true ? ['tested by'] : [];
  return [
    [root, ...(site.receiverPath ?? [])].join('.'),
    ...tested,
    ...(site.receiverTestedBy ?? []),
  ].join(' ');
};

/** The readings of the calls of a member named `m`, in source order. */
async function readingsOf(source: string, path = 'src/use.ts'): Promise<string[]> {
  const sites = (await extract(source, path)).refSites.filter(
    (site) => site.kind === 'call' && site.nameParts.at(-1) === 'm',
  );
  return sites
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map(reading);
}

const HEAD = [
  "import { Store, Sub, Repo } from './store';",
  'declare function check(f: unknown): unknown;',
  'declare function dec(f: unknown): (target: unknown, key?: unknown) => void;',
].join('\n');

const classWith = (member: string): string =>
  [
    HEAD,
    'class Base { base!: Store; }',
    'export class C extends Base {',
    "  s!: Store; r = new Repo(); o?: Store; #h!: Store; text = '';",
    '  static t: Store; static u = new Repo(); static d: Store; d!: Repo;',
    '  constructor(private p: Store) { super(); }',
    `  ${member}`,
    '}',
    '',
  ].join('\n');

const rows = (raw: string, cells: number): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const row = line.split(' :: ').map((cell) => cell.trim());
      if (row.length !== cells) throw new Error(`expected ${String(cells)} cells: ${line}`);
      return row;
    });

// code :: read with an instance of C as `this` :: read with C itself
const READINGS = rows(
  `
this.s.m(); :: Store :: -
this.r.m(); :: Repo :: -
this.p.m(); :: Store :: -
this.#h.m(); :: Store :: -
this.o?.m(); :: Store :: -
this.s!.m(); :: Store :: -
this.s.inner.m(); :: Store.inner :: -
this.text.m(); :: String :: -
this.base.m(); :: C.base :: -
this.base?.m(); :: C.base? :: -
this.t.m(); :: - :: Store
this.u.m(); :: - :: Repo
this.nowhere.m(); :: C.nowhere :: -
const { inner } = this.s; inner.m(); :: Store.inner :: -
const { inner } = this.t; inner.m(); :: - :: Store.inner
const self = this; self.s.m(); :: Store :: -
const self = this; self.t.m(); :: - :: Store
const self = this; check(function () { self.s.m(); }); :: Store :: -
if (this.s instanceof Sub) this.s.m(); :: - :: -
if (this.s instanceof Sub) {} this.s.m(); :: Store :: -
if (this.s.is()) this.s.m(); :: Store tested by is :: -
if (this.t instanceof Sub) this.t.m(); :: - :: -
if (this.t.is()) this.t.m(); :: - :: Store tested by is
this.d.m(); :: - :: -
check(function () {}); this.s.m(); :: Store :: -
`,
  3,
);

/** What the code of each row of READINGS reads where `form` has HERE. */
async function readAll(form: string, path?: string): Promise<string[]> {
  return Promise.all(
    READINGS.map(async ([code = '']) => {
      const [only, ...more] = await readingsOf(classWith(form.replace('HERE', code)), path);
      if (only === undefined || more.length > 0) throw new Error(`expected 1 call: ${code}`);
      return `${code} ${only}`;
    }),
  );
}
const want = (column: 1 | 2): string[] =>
  READINGS.map((row) => `${row[0] ?? ''} ${row[column] ?? ''}`);
const NONE = READINGS.map(([code = '']) => `${code} -`);

const lines = (raw: string): string[] =>
  raw
    .trim()
    .split('\n')
    .map((line) => line.trim());

const INSTANCE = lines(`
  go() { HERE }
  go = () => { HERE };
  go = async () => { HERE };
  go = () => () => { HERE };
  go = () => { [1].forEach(() => { HERE }); };
  go = { run: () => { HERE } };
  go = check(() => { HERE });
  go = (() => { HERE })();
  go = (x = (() => { HERE })()) => x;
  go = <T,>(x: T): T => { HERE return x; };
  go = (() => { HERE }) as () => void;
  private readonly go: () => void = () => { HERE };
  #go = () => { HERE };
  'go' = () => { HERE };
  ['go'] = () => { HERE };
  @dec(1) go = () => { HERE };
  go = () => { class In { s!: Repo; t!: Repo; } HERE };
  go = () => { class In { static t: Repo; } HERE };
  accessor go = () => { HERE };
`);
const STATIC = lines(`
  static go() { HERE }
  static go = () => { HERE };
  static go = async () => () => { HERE };
  static go = { run: () => { HERE } };
  static #go = () => { HERE };
  static readonly ['go'] = () => { HERE };
  private static readonly go = () => { HERE };
  @dec(1) static go = () => { HERE };
  static { HERE }
  static { check(() => { HERE }); }
`);
const OWN = lines(`
  go() { check(function () { HERE }); }
  go = function () { HERE };
  go = async function () { HERE };
  go = function* () { HERE };
  go = () => function () { HERE };
  go = () => { function f() { HERE } return f; };
  go = { run() { HERE } };
  go = { get run() { HERE return 1; } };
  go = function (x = (() => { HERE })()) { return x; };
  go = { run(x = (() => { HERE })()) { return x; } };
  go = class { run() { HERE } };
  go = class { run = () => { HERE }; };
  static go = function () { HERE };
  static { check(function () { HERE }); }
`);

describe('a call on a property of `this`, by whose `this` it is (loop 13 decision 604)', () => {
  it.each(INSTANCE)('an instance: %s', async (form) => {
    expect(await readAll(form)).toEqual(want(1));
  });
  it.each(STATIC)('the class: %s', async (form) => {
    expect(await readAll(form)).toEqual(want(2));
  });
  it.each(OWN)('a `this` of its own: %s', async (form) => {
    expect(await readAll(form)).toEqual(NONE);
  });
  it('in a .tsx file too', async () => {
    expect(await readAll('go = () => { HERE };', 'src/use.tsx')).toEqual(want(1));
  });
});

// code after HEAD :: the readings of its calls of m, in source order
const PLACES = rows(
  `
a computed name at the top level has no class around it :: class C { s!: Store; [String(this.s.m())] = 1; } :: -
its value has :: class C { s!: Store; ['k'] = this.s.m(); } :: Store
a static field's name has not the class's either :: class C { static s: Store; static [String(this.s.m())] = this.s.m(); } :: -, Store
a decorator of a field at the top level :: class C { s!: Store; @dec(() => this.s.m()) f = 1; } :: -
a decorator beside a value :: class C { s!: Store; @dec(() => this.s.m()) f = () => this.s.m(); } :: -, Store
a decorator still reads a name of the module :: const v = new Store(); class C { s!: Repo; @dec(() => v.m()) f = () => this.s.m(); } :: Store, Repo
a class in a field: its names have the field's, its values its own :: class D { s!: Repo; go = () => { class E { s!: Store; [String(this.s.m())] = 1; f = () => this.s.m(); } this.s.m(); return E; }; } :: Repo, Store, Repo
a class in a method: the same :: class D { s!: Repo; go() { class E { s!: Store; [String(this.s.m())] = 1; f = () => this.s.m(); } this.s.m(); return E; } } :: Repo, Store, Repo
a class in a static field: its names have the class :: class D { static s: Repo; static go = () => { class E { s!: Store; [String(this.s.m())] = 1; f = () => this.s.m(); } return E; }; } :: Repo, Store
a field after a class in a field :: class D { s!: Repo; a = () => { class E { s!: Store; } return E; }; b = this.s.m(); } :: Repo
a static class in a field, and the code after it :: class D { s!: Repo; go = () => { class E { static s: Store; static f = () => this.s.m(); static {} } this.s.m(); return E; }; } :: Store, Repo
an abstract class :: abstract class C { s!: Store; static t: Repo; a = () => this.s.m(); static { this.t.m(); } } :: Store, Repo
a test in the value itself :: class C { s!: Store; a = this.s instanceof Sub && this.s.m(); b = this.s.m(); } :: -, Store
a field between two methods :: class C { s!: Store; a() { this.s.m(); } b = () => this.s.m(); c() { this.s.m(); } } :: Store, Store, Store
a class in a function :: function f() { class L { s!: Store; go = () => this.s.m(); } return L; } :: Store
a class held by a const (loop 13 decision 617) :: export const K = class { s!: Store; go = () => this.s.m(); }; :: Store
a type parameter of the class has the type's name :: class C<Store extends { m(): void }> { s!: Store; go = () => this.s.m(); } :: -
one of the arrow has it: the field was typed outside :: class C { s!: Store; go = <Store,>(x: Store) => { this.s.m(); return x; }; } :: Store
a type that may be null :: class C { s: Store | null = null; go = () => { this.s.m(); this.s?.m(); }; } :: Store, Store
a method of the property's name :: class C { s(): Store { return null!; } go = () => this.s.m(); } :: -
no extends clause, and no such property :: class C { go = () => this.s.m(); } :: -
an object that a field holds has its own properties :: class C { s!: Store; o = { s: 1, go: () => this.s.m() }; } :: Store
`,
  3,
);

describe('where the code of a member stands', () => {
  it.each(PLACES)('%s', async (_what, code = '', readings = '') => {
    expect((await readingsOf(`${HEAD}\n${code}\n`)).join(', ')).toBe(readings);
  });
});
