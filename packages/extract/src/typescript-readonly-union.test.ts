// `readonly T[] | undefined` read as tsc reads it (builtin-chains step 2, under decisions 406, 409
// and 414). tsc's `readonly` type operator binds tighter than `|`: `readonly string[] | undefined` is
// `(readonly string[]) | undefined`, and tsc's getSymbolAtLocation names ReadonlyArray#includes for
// `xs!.includes(..)` on it (a local, a parameter, a field, `| null`, a readonly tuple alike). The
// pinned tree-sitter-typescript 0.23.2 reads `readonly (string[] | undefined)` instead, so the
// annotation rule ("once parentheses and the `undefined` and `null` members of a union are removed")
// met a `readonly` of a union and gave nothing. Expected values: receiverBuiltin's form (A) and (C),
// TypeMember's typeBuiltin, elementBuiltin, elementType and nullable, and DeclaredReturn's
// returnBuiltin, each worked out by hand from contract.ts on tsc's reading. A union of two members
// left after the removals stays refused (tsc names Array#includes and ReadonlyArray#includes there).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite, TypeMember } from './contract';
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

/** The one call site whose name parts join to `dotted`, and its receiver carriers. */
function carriers(file: ExtractedFile, dotted: string): string {
  const sites = file.refSites.filter((s) => s.kind === 'call' && s.nameParts.join('.') === dotted);
  const [site, extra]: (RefSite | undefined)[] = sites;
  if (site === undefined || extra !== undefined) {
    throw new Error(`${String(sites.length)} sites ${dotted}`);
  }
  return `builtin=${site.receiverBuiltin ?? '-'} type=${site.receiverType ?? '-'}`;
}

// label :: source :: call (name parts) :: carriers
const SITE_ROWS: readonly (readonly [string, string, string, string])[] = [
  [
    'local, readonly array or undefined',
    "export function f() { const xs: readonly string[] | undefined = []; return xs!.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'local, readonly array or null',
    "export function f() { const xs: readonly string[] | null = []; return xs!.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'local, readonly array or undefined or null',
    "export function f() { const xs: readonly string[] | undefined | null = []; return xs!.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'local, readonly tuple or undefined',
    "export function f() { const t: readonly [string, number] | undefined = ['a', 1]; return t!.includes('a'); }",
    't.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'parameter, readonly array or undefined',
    "export function f(p: readonly string[] | undefined) { return p?.includes('a'); }",
    'p.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'this-property field, readonly array or undefined',
    "export class C { private f: readonly string[] | undefined = []; m() { return this.f!.includes('a'); } }",
    'this.f.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'control: undefined first (the grammar reads it right already)',
    "export function f() { const xs: undefined | readonly string[] = []; return xs!.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'two members left: readonly array or array',
    "export function f(p: readonly string[] | number[]) { return p.includes('a' as never); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'two members left: two readonly arrays',
    "export function f(p: readonly string[] | readonly number[]) { return p.includes('a' as never); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'two members left: readonly array or a type name',
    "export function f(p: readonly string[] | Store) { return p.includes('a'); } interface Store { includes(k: string): boolean }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: a parenthesised union under readonly is no array type (tsc TS1354)',
    "export function f(p: readonly (string[] | undefined)) { return p!.includes('a'); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: readonly in the middle of three members',
    "export function f() { const xs: undefined | readonly string[] | null = []; return xs!.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'round 2: readonly first, then undefined and number: two members left',
    'export function f(p: readonly string[] | undefined | number) { return p.toString(); }',
    'p.toString',
    'builtin=- type=-',
  ],
  [
    'round 2: two arrays and undefined',
    "export function f(p: readonly string[] | number[] | undefined) { return p!.includes('a' as never); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: array, readonly array and undefined',
    "export function f(p: number[] | readonly string[] | undefined) { return p!.includes('a' as never); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: array or readonly array',
    "export function f(p: number[] | readonly string[]) { return p.includes('a' as never); }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: readonly over an intersection is another shape',
    "export function f(p: readonly string[] & Tag | undefined) { return p!.includes('a'); } interface Tag { t: 1 }",
    'p.includes',
    'builtin=- type=-',
  ],
  [
    'round 2: for-of element of readonly Store[] | undefined, non-null',
    "export interface Store { put(k: string): void } export function f(xs: readonly Store[] | undefined) { for (const s of xs!) s.put('k'); }",
    's.put',
    'builtin=- type=Store',
  ],
  [
    'round 2: for-of element of readonly string[] | undefined, non-null',
    'export function f(xs: readonly string[] | undefined) { for (const s of xs!) s.trim(); }',
    's.trim',
    'builtin=String type=-',
  ],
  [
    'round 2: destructured key, then element',
    "export interface Store { put(k: string): void } export function f({ items }: { items: readonly Store[] | undefined }) { for (const s of items!) s.put('k'); }",
    's.put',
    'builtin=- type=Store',
  ],
  [
    'round 2: member step on an inline type literal, then element',
    "export interface Store { put(k: string): void } export function f(o: { items: readonly Store[] | undefined }) { for (const s of o.items!) s.put('k'); }",
    's.put',
    'builtin=- type=Store',
  ],
  [
    'round 2: readonly Store[] or Store: two members left',
    "export interface Store { put(k: string): void } export function f(xs: readonly Store[] | Store) { for (const s of xs as Store[]) s.put('k'); return xs.put('k'); }",
    'xs.put',
    'builtin=- type=-',
  ],
  [
    'sabotage: a comment after readonly',
    "export function f(p: readonly /* ro */ string[] | undefined) { return p?.includes('a'); }",
    'p.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'sabotage: the whole annotation parenthesised',
    "export function f(p: (readonly string[] | undefined)) { return p?.includes('a'); }",
    'p.includes',
    'builtin=ReadonlyArray type=-',
  ],
];

describe('readonly T[] | undefined is ReadonlyArray (tsc precedence)', () => {
  it.each(SITE_ROWS.map((row) => [row[0], row]))('%s', async (_label, row) => {
    const [, source, dotted, want] = row;
    expect(carriers(await extract(source), dotted)).toBe(want);
  });
});

const memberLine = (m: TypeMember): string =>
  [
    m.name,
    `typeBuiltin=${m.typeBuiltin ?? '-'}`,
    `elementBuiltin=${m.elementBuiltin ?? '-'}`,
    `elementType=${m.elementType ?? '-'}`,
    `nullable=${String(m.nullable ?? false)}`,
  ].join(' ');

describe('TypeMember fields of a readonly union annotation', () => {
  it('a class field and an interface property read as tsc reads them', async () => {
    const file = await extract(
      [
        'export interface Store { put(k: string): void }',
        'export class C {',
        '  names: readonly string[] | undefined = [];',
        '  stores: readonly Store[] | null = null;',
        '  pair: readonly [string, number] | undefined;',
        '  mixed: readonly string[] | number[] = [];',
        '}',
        'export interface O {',
        '  items: readonly Store[] | undefined;',
        '  three: readonly string[] | undefined | null;',
        '  opt?: readonly string[];',
        '  gen: ReadonlyArray<Store> | undefined;',
        '  both: readonly Store[] | Store;',
        '  ro: readonly (string[] | undefined);',
        '}',
        '',
      ].join('\n'),
    );
    const lines = (file.typeMembers ?? []).filter((m) => m.kind === 'property').map(memberLine);
    expect(lines).toEqual([
      'names typeBuiltin=ReadonlyArray elementBuiltin=String elementType=- nullable=true',
      'stores typeBuiltin=ReadonlyArray elementBuiltin=- elementType=Store nullable=true',
      'pair typeBuiltin=ReadonlyArray elementBuiltin=- elementType=- nullable=true',
      'mixed typeBuiltin=- elementBuiltin=- elementType=- nullable=false',
      'items typeBuiltin=ReadonlyArray elementBuiltin=- elementType=Store nullable=true',
      'three typeBuiltin=ReadonlyArray elementBuiltin=String elementType=- nullable=true',
      'opt typeBuiltin=ReadonlyArray elementBuiltin=String elementType=- nullable=true',
      'gen typeBuiltin=- elementBuiltin=- elementType=Store nullable=true',
      'both typeBuiltin=- elementBuiltin=- elementType=- nullable=false',
      'ro typeBuiltin=- elementBuiltin=- elementType=- nullable=false',
    ]);
  });
});

describe('DeclaredReturn of a readonly union return type', () => {
  it('returnBuiltin is ReadonlyArray; two members left give an entry with no type', async () => {
    const file = await extract(
      [
        'export function h(): readonly string[] | undefined { return []; }',
        'export function k(): readonly string[] | null { return null; }',
        'export function m(): readonly string[] | number[] { return []; }',
        'export function r(): readonly string[] | undefined | null { return null; }',
        'export class K { k(): readonly string[] | undefined { return []; } }',
        'export const g = (): readonly string[] | null => null;',
        '',
      ].join('\n'),
    );
    const got = (file.returnTypes ?? []).map(
      (r) => `${r.fqn.replace(/^`[^`]*`\//, '')} ${r.returnBuiltin ?? '-'} ${r.returnType ?? '-'}`,
    );
    // Every function gives an entry (returnTypes' doc); m's has neither field.
    expect(got).toEqual([
      'h(). ReadonlyArray -',
      'k(). ReadonlyArray -',
      'm(). - -',
      'r(). ReadonlyArray -',
      'K#k(). ReadonlyArray -',
      'g(). ReadonlyArray -',
    ]);
  });
});
