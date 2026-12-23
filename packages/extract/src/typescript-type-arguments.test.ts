// Controller decision 533 (builtin-chains D8), the extractor's part: a built-in carried by a receiver
// keeps the type arguments the source writes (`RefSite.receiverTypeArgs`, `DeclaredReturn.returnTypeArgs`),
// and a call-result receiver says whether it is null-safe at the site (`RefSite.receiverCallNullSafe`).
// Expected values: decision 533's text in 05-contracts.yaml and C-EXTRACT's field docs, each type
// argument read as tsc reads the annotation (`Map<string, Foo>`: K is string, V is Foo). An argument
// that is a union, `any`, `unknown` or a name a scope of the file binds (a type parameter, a local
// type) is not readable; a generic name the file binds (`class Map`, an import of Map) keeps none.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite, TypeArgument } from './contract';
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

/** `#K` for a built-in key, the name for a type, `?` for an unreadable argument; `-` when absent. */
function argsText(args: readonly TypeArgument[] | undefined): string {
  if (args === undefined) return '-';
  return args.map((a) => (a.builtin !== undefined ? `#${a.builtin}` : (a.type ?? '?'))).join(',');
}

/** The one call site whose name parts join to `dotted`, and its receiver carriers. */
function carriers(file: ExtractedFile, dotted: string): string {
  const sites = file.refSites.filter((s) => s.kind === 'call' && s.nameParts.join('.') === dotted);
  const [site, extra]: (RefSite | undefined)[] = sites;
  if (site === undefined || extra !== undefined) {
    throw new Error(`${String(sites.length)} sites ${dotted}`);
  }
  return [
    `builtin=${site.receiverBuiltin ?? '-'}`,
    `type=${site.receiverType ?? '-'}`,
    `path=${site.receiverPath?.join('.') ?? '-'}`,
    `args=${argsText(site.receiverTypeArgs)}`,
    `call=${site.receiverCall === undefined ? '-' : 'yes'}`,
    `safe=${site.receiverCallNullSafe === true ? 'yes' : '-'}`,
  ].join(' ');
}

const FOO = 'interface Foo { run(): void }\n';
const carried = (builtin: string, type: string, args: string, path = '-'): string =>
  `builtin=${builtin} type=${type} path=${path} args=${args} call=- safe=-`;
const result = (safe: boolean, path = '-'): string =>
  `builtin=- type=- path=${path} args=- call=yes safe=${safe ? 'yes' : '-'}`;

// label :: source (after FOO) :: call (name parts) :: carriers
const SITE_ROWS: readonly (readonly [string, string, string, string])[] = [
  // ── the annotations the decision lists ──
  [
    'Map<string, Foo>',
    "export function f(m: Map<string, Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  ['Foo[]', 'export function f(xs: Foo[]) { xs.at(0); }', 'xs.at', carried('Array', '-', 'Foo')],
  [
    'readonly Foo[]',
    'export function f(xs: readonly Foo[]) { xs.at(0); }',
    'xs.at',
    carried('ReadonlyArray', '-', 'Foo'),
  ],
  [
    'Array<Foo>',
    'export function f(xs: Array<Foo>) { xs.at(0); }',
    'xs.at',
    carried('-', 'Array', 'Foo'),
  ],
  [
    'ReadonlyArray<Foo>',
    'export function f(xs: ReadonlyArray<Foo>) { xs.at(0); }',
    'xs.at',
    carried('-', 'ReadonlyArray', 'Foo'),
  ],
  [
    'Set<Foo>',
    'export function f(s: Set<Foo>, x: Foo) { s.has(x); }',
    's.has',
    carried('-', 'Set', 'Foo'),
  ],
  [
    'ReadonlySet<Foo>',
    'export function f(s: ReadonlySet<Foo>, x: Foo) { s.has(x); }',
    's.has',
    carried('-', 'ReadonlySet', 'Foo'),
  ],
  [
    'ReadonlyMap<string, Foo>',
    "export function f(m: ReadonlyMap<string, Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'ReadonlyMap', '#String,Foo'),
  ],
  [
    'WeakMap<Foo, number>',
    'export function f(m: WeakMap<Foo, number>, k: Foo) { m.get(k); }',
    'm.get',
    carried('-', 'WeakMap', 'Foo,#Number'),
  ],
  [
    'WeakSet<Foo>',
    'export function f(s: WeakSet<Foo>, x: Foo) { s.has(x); }',
    's.has',
    carried('-', 'WeakSet', 'Foo'),
  ],
  [
    'Promise<Foo>',
    'export function f(p: Promise<Foo>) { p.then(() => 1); }',
    'p.then',
    carried('-', 'Promise', 'Foo'),
  ],
  [
    'string[]: a predefined argument is its built-in',
    'export function f(xs: string[]) { xs.at(0); }',
    'xs.at',
    carried('Array', '-', '#String'),
  ],
  [
    'number[][]: an array argument is Array',
    'export function f(xs: number[][]) { xs.at(0); }',
    'xs.at',
    carried('Array', '-', '#Array'),
  ],
  [
    'Map<string, Set<Foo>>: a generic argument is its name',
    "export function f(m: Map<string, Set<Foo>>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Set'),
  ],
  [
    'parenthesised argument',
    "export function f(m: Map<string, (Foo)>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'a nullable annotation keeps its arguments (`?.` at the use)',
    "export function f(m: Map<string, Foo> | undefined) { m?.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'a tuple has no type argument',
    'export function f(xs: [Foo, Foo]) { xs.at(0); }',
    'xs.at',
    carried('Array', '-', '-'),
  ],
  // ── initializers ──
  [
    'const m = new Map<string, Foo>()',
    "export function f() { const m = new Map<string, Foo>(); m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'new Set<Foo>()',
    'export function f(x: Foo) { const s = new Set<Foo>(); s.has(x); }',
    's.has',
    carried('-', 'Set', 'Foo'),
  ],
  [
    'new Array<Foo>()',
    'export function f() { const xs = new Array<Foo>(); xs.at(0); }',
    'xs.at',
    carried('-', 'Array', 'Foo'),
  ],
  [
    'new Map() writes no argument',
    "export function f() { const m = new Map(); m.get('a'); }",
    'm.get',
    carried('-', 'Map', '-'),
  ],
  [
    'module-level new Map<string, Foo>()',
    "const m = new Map<string, Foo>();\nexport function f() { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  // ── arguments that are not readable ──
  [
    'a union argument',
    "export function f(m: Map<string, Foo | undefined>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'an any argument',
    "export function f(m: Map<string, any>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'an object type argument',
    "export function f(m: Map<string, { run(): void }>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'no readable argument: absent',
    "export function f(m: Map<unknown, any>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '-'),
  ],
  [
    "a function's type parameter",
    "export function f<T>(m: Map<string, T>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'a type declared in the function',
    "export function f() { interface Bar { run(): void } const m = new Map<string, Bar>(); m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'a type parameter of an enclosing function, read in a nested one',
    "export function f<T>() { return (m: Map<string, T>) => m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  // ── the generic name bound in the file ──
  [
    'a module-level class Map',
    "class Map<K, V> { get(_k: K): V | undefined { return undefined; } }\nexport function f(m: Map<string, Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '-'),
  ],
  [
    'an imported Map',
    "import { Map } from './map';\nexport function f(m: Map<string, Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '-'),
  ],
  [
    'an imported Map with new',
    "import { Map } from './map';\nexport function f() { const m = new Map<string, Foo>(); m.get('a'); }",
    'm.get',
    carried('-', 'Map', '-'),
  ],
  // ── this-property, paths, destructuring, for-of ──
  [
    'an annotated field',
    "export class C { m: Map<string, Foo> = new Map(); f() { this.m.get('a'); } }",
    'this.m.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'a field initialized new Map<string, Foo>()',
    "export class C { private m = new Map<string, Foo>(); f() { this.m.get('a'); } }",
    'this.m.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    "a field's new Map<string, T>() in a generic class",
    "export class C<T> { private m = new Map<string, T>(); f() { this.m.get('a'); } }",
    'this.m.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'an inline object type member',
    "export function f(o: { m: Map<string, Foo> }) { o.m.get('a'); }",
    'o.m.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'a member of a named type becomes the path: no arguments',
    "interface Opts { m: Map<string, Foo> }\nexport function f(o: Opts) { o.m.get('a'); }",
    'o.m.get',
    carried('-', 'Opts', '-', 'm'),
  ],
  [
    'a destructured key of an annotated parameter',
    "export function f({ m }: { m: Map<string, Foo> }) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  [
    'a for-of element',
    "export function f(ms: Map<string, Foo>[]) { for (const m of ms) m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,Foo'),
  ],
  // ── round two (test review) ──
  [
    'a type parameter in T[]',
    'export function f<T>(xs: T[]) { xs.at(0); }',
    'xs.at',
    carried('Array', '-', '-'),
  ],
  [
    'a type parameter in Array<T>',
    'export function f<T>(xs: Array<T>) { xs.at(0); }',
    'xs.at',
    carried('-', 'Array', '-'),
  ],
  [
    'a type parameter in Set<T>',
    'export function f<T>(s: Set<T>, x: T) { s.has(x); }',
    's.has',
    carried('-', 'Set', '-'),
  ],
  [
    'a function-local type Set: no carrier at all',
    'export function f(s: Set<Foo>, x: Foo) { type Set<T> = T[]; s.has(x); }',
    's.has',
    carried('-', '-', '-'),
  ],
  [
    'a literal type argument',
    "export function f(m: Map<string, 'a'>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'a qualified name argument',
    "import * as ns from './ns';\nexport function f(m: Map<string, ns.Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,ns.Foo'),
  ],
  [
    'a function type argument',
    "export function f(m: Map<string, () => Foo>) { m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  [
    'a union element of an array',
    'export function f(xs: (Foo | undefined)[]) { xs.at(0); }',
    'xs.at',
    carried('Array', '-', '-'),
  ],
  [
    '`?.` on the receiver of the call, not on its result',
    "export function f(m: Map<string, Foo> | undefined) { m?.get('a').run(); }",
    'run',
    result(false),
  ],
  [
    '`!` on the receiver of the call, not on its result',
    "export function f(m: Map<string, Foo> | undefined) { m!.get('a').run(); }",
    'run',
    result(false),
  ],
  [
    'a path after a null-safe call: no flag',
    "export function f(m: Map<string, Foo>) { m.get('a')!.p.run(); }",
    'run',
    result(false, 'p'),
  ],
  [
    'form (A): a reassigned let gives no receiverCall',
    "export function f(m: Map<string, Foo>, y: Foo) { let x = m.get('a')!; x = y; x.run(); }",
    'x.run',
    'builtin=- type=- path=- args=- call=- safe=-',
  ],
  // ── sabotage rows ──
  [
    'new of a workspace generic writes no argument',
    'class Box<T> { run(): void {} }\nexport function f() { const b = new Box<Foo>(); b.run(); }',
    'b.run',
    carried('-', 'Box', '-'),
  ],
  [
    'new WeakMap<..>() is not among the initializers the decision reads',
    'export function f(k: Foo) { const m = new WeakMap<Foo, number>(); m.get(k); }',
    'm.get',
    carried('-', 'WeakMap', '-'),
  ],
  [
    "a field's new Map<..>() under a module-level class Map",
    "class Map<K, V> { get(_k: K): V | undefined { return undefined; } }\nexport class C { private m = new Map<string, Foo>(); f() { this.m.get('a'); } }",
    'this.m.get',
    carried('-', 'Map', '-'),
  ],
  [
    'a member step on a carrier keeps no argument',
    'export function f(m: Map<string, Foo>) { m.size.toFixed(); }',
    'm.size.toFixed',
    carried('-', 'Map', '-', 'size'),
  ],
  [
    "a hoisted var's argument names a type local to its block",
    "export function f() { { type Foo = string; var m: Map<string, Foo> = new Map(); } m.get('a'); }",
    'm.get',
    carried('-', 'Map', '#String,?'),
  ],
  // ── null-safety of a call-result receiver ──
  [
    '`!` on the call',
    "export function f(m: Map<string, Foo>) { m.get('a')!.run(); }",
    'run',
    result(true),
  ],
  [
    '`?.` after the call',
    "export function f(m: Map<string, Foo>) { m.get('a')?.run(); }",
    'run',
    result(true),
  ],
  [
    'parenthesised `!`',
    "export function f(m: Map<string, Foo>) { (m.get('a'))!.run(); }",
    'run',
    result(true),
  ],
  [
    'no null-safe use',
    "export function f(m: Map<string, Foo>) { m.get('a').run(); }",
    'run',
    result(false),
  ],
  [
    'form (A): `!` on the initializer',
    "export function f(m: Map<string, Foo>) { const x = m.get('a')!; x.run(); }",
    'x.run',
    result(true),
  ],
  [
    'form (A): parenthesised `!` initializer',
    "export function f(m: Map<string, Foo>) { const x = (m.get('a')!); x.run(); }",
    'x.run',
    result(true),
  ],
  [
    'form (A): a let never reassigned with `!`',
    "export function f(m: Map<string, Foo>) { let x = m.get('a')!; x.run(); }",
    'x.run',
    result(true),
  ],
  [
    'form (A): `!` at the use',
    "export function f(m: Map<string, Foo>) { const x = m.get('a'); x!.run(); }",
    'x.run',
    result(true),
  ],
  [
    'form (A): `?.` at the use',
    "export function f(m: Map<string, Foo>) { const x = m.get('a'); x?.run(); }",
    'x.run',
    result(true),
  ],
  [
    'form (A): no null-safe use',
    "export function f(m: Map<string, Foo>) { const x = m.get('a'); x.run(); }",
    'x.run',
    result(false),
  ],
  [
    'a path after the call: no flag',
    "export function f(m: Map<string, Foo>) { const x = m.get('a')!; x.p.run(); }",
    'x.p.run',
    result(false, 'p'),
  ],
];

describe('decision 533: receiver carriers keep their type arguments', () => {
  it.each(SITE_ROWS.map((row) => [row[0], row]))('%s', async (_label, row) => {
    const [, source, dotted, want] = row;
    const file = await extract(FOO + source);
    expect(carriers(file, dotted)).toBe(want);
  });
});

describe('decision 533: DeclaredReturn keeps its type arguments', () => {
  it('reads each return annotation as receiverTypeArgs reads an annotation', async () => {
    const file = await extract(
      [
        FOO,
        'export function g1(): Map<string, Foo> { return new Map(); }',
        'export function g2(): Foo[] { return []; }',
        'export function g3<T>(): Map<string, T> { return new Map(); }',
        'export function g4(): Map<string, Foo> | undefined { return undefined; }',
        'export function g5(): Promise<Foo> { return Promise.reject(); }',
        'export function g6(): Map<string, Foo | null> { return new Map(); }',
        'export function g7(): [Foo] { return [{ run() {} }]; }',
        'export class C<T> { g8(): T[] { return []; } g9(): Foo[] { return []; } }',
        'export function h1(): Array<Foo> { return []; }',
        'export function h2(): readonly Foo[] { return []; }',
        'export function h3(): Set<Foo> { return new Set(); }',
        'export class D { h4<T>(): Map<string, T> { return new Map(); } }',
        '',
      ].join('\n'),
    );
    // Foo's `run(): void` gives an entry with neither field: not read here.
    const got = (file.returnTypes ?? [])
      .filter((r) => !r.fqn.endsWith('Foo#run().'))
      .map(
        (r) =>
          `${r.fqn.replace(/^`[^`]*`\//, '')} ${r.returnBuiltin ?? '-'} ${r.returnType ?? '-'} ${argsText(r.returnTypeArgs)}`,
      );
    expect(got).toEqual([
      'g1(). - Map #String,Foo',
      'g2(). Array - Foo',
      'g3(). - Map #String,?',
      'g4(). - Map #String,Foo',
      'g5(). - Promise Foo',
      'g6(). - Map #String,?',
      'g7(). Array - -',
      'C#g8(). Array - -',
      'C#g9(). Array - Foo',
      'h1(). - Array Foo',
      'h2(). ReadonlyArray - Foo',
      'h3(). - Set Foo',
      'D#h4(). - Map #String,?',
    ]);
  });

  it('a generic name the file binds keeps none', async () => {
    const file = await extract(
      [
        FOO,
        'class Map<K, V> { get(_k: K): V | undefined { return undefined; } }',
        'export function g(): Map<string, Foo> { return new Map(); }',
        '',
      ].join('\n'),
    );
    const got = (file.returnTypes ?? [])
      .filter((r) => r.fqn.endsWith('/g().'))
      .map((r) => `${r.returnType ?? '-'} ${argsText(r.returnTypeArgs)}`);
    expect(got).toEqual(['Map -']);
  });
});
