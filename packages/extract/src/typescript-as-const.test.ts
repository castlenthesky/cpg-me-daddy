// Controller decision 530 (builtin-chains D2): `as const` on a literal. receiverBuiltin form (A) and form (C), and
// TypeMember's typeBuiltin for an unannotated field, read an initializer once parentheses and one outer `as const`
// are removed. Expected values: decision 530's text in 05-contracts.yaml, each built-in checked with tsc's
// getSymbolAtLocation (`[..] as const` names ReadonlyArray#.., a literal `as const` its literal's built-in). The
// shapes tsc rejects (a regex under `as const`, an `as const` of an `as const`, a non-literal) give nothing. The
// refusal rows for `satisfies`, `as T`, `-1 as const` and an object literal come from the decision's text, not
// from tsc (which would name a member there): only a literal L under one outer `as const` is read.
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
    'const array as const',
    "export function f() { const xs = ['a', 'b'] as const; return xs.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'let array as const',
    "export function f() { let xs = ['a'] as const; return xs.includes('a'); }",
    'xs.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'module-level const array as const',
    "const RANKS = ['a', 'b'] as const; export function f(k: string) { return RANKS.indexOf(k as never); }",
    'RANKS.indexOf',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'parenthesised as const',
    "export function f() { const xs = (['a'] as const); return xs.join(); }",
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'parentheses inside as const',
    "export function f() { const xs = (['a']) as const; return xs.join(); }",
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'string as const',
    "export function f() { const s = 'x' as const; return s.trim(); }",
    's.trim',
    'builtin=String type=-',
  ],
  [
    'template as const',
    'export function f() { const s = `x` as const; return s.trim(); }',
    's.trim',
    'builtin=String type=-',
  ],
  [
    'number as const',
    'export function f() { const n = 1 as const; return n.toFixed(); }',
    'n.toFixed',
    'builtin=Number type=-',
  ],
  [
    'bigint as const',
    'export function f() { const n = 1n as const; return n.toString(); }',
    'n.toString',
    'builtin=BigInt type=-',
  ],
  [
    'boolean as const',
    'export function f() { const b = true as const; return b.valueOf(); }',
    'b.valueOf',
    'builtin=Boolean type=-',
  ],
  [
    'this-property field as const (form C)',
    "export class K { private readonly o = ['a'] as const; m() { return this.o.includes('a'); } }",
    'this.o.includes',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'refused: regex as const (tsc error)',
    "export function f() { const r = /x/ as const; return r.test(''); }",
    'r.test',
    'builtin=- type=-',
  ],
  [
    'refused: as const of as const (tsc error)',
    'export function f() { const xs = ([1] as const) as const; return xs.join(); }',
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'refused: as const on an identifier',
    'export function f(y: string[]) { const xs = y as const; return xs.join(); }',
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'refused: as T',
    "export function f() { const xs = ['a'] as string[]; return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'refused: satisfies',
    "export function f() { const xs = ['a'] satisfies string[]; return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'refused: as const then satisfies',
    "export function f() { const xs = ['a'] as const satisfies readonly string[]; return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'refused: guard form (b) still applies',
    "import { use } from './u'; export function f() { const xs = ['a'] as const; use(xs); return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'unchanged: computed receiver (form B is not amended)',
    "export function f() { return (['a'] as const).join(); }",
    'join',
    'builtin=- type=-',
  ],
  [
    'round 2: form (C) string field as const',
    "export class K { private readonly s = 'x' as const; m() { return this.s.trim(); } }",
    'this.s.trim',
    'builtin=String type=-',
  ],
  [
    'round 2: form (B) string is not amended',
    "export function f() { return ('x' as const).trim(); }",
    'trim',
    'builtin=- type=-',
  ],
  [
    'round 2: empty array as const',
    'export function f() { const xs = [] as const; return xs.join(); }',
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'round 2: array of non-literals as const',
    'export function f(y: string, z: string[]) { const xs = [y, ...z] as const; return xs.join(); }',
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'round 2: template with substitution as const',
    'export function f(y: string) { const s = `a${y}` as const; return s.trim(); }',
    's.trim',
    'builtin=String type=-',
  ],
  [
    'round 2: var array as const',
    "export function f() { var xs = ['a'] as const; return xs.join(); }",
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'round 2: refused: prefix unary is no literal',
    'export function f() { const n = -1 as const; return n.toFixed(); }',
    'n.toFixed',
    'builtin=- type=-',
  ],
  [
    'round 2: refused: object literal as const',
    "export function f() { const o = { a: 'x' } as const; return o.toString(); }",
    'o.toString',
    'builtin=- type=-',
  ],
  [
    'round 2: refused: guard form (a)',
    "import { K } from './k'; export function f() { const xs = ['a'] as const; if (xs instanceof K) return 1; return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
  [
    'round 2: an annotation wins over the initializer',
    "export function f() { const xs: Iterable<string> = ['a'] as const; return xs.forEach(); }",
    'xs.forEach',
    'builtin=- type=Iterable',
  ],
  [
    'sabotage: a comment before as const',
    "export function f() { const xs = ['a'] /* c */ as const; return xs.join(); }",
    'xs.join',
    'builtin=ReadonlyArray type=-',
  ],
  [
    'sabotage: a type name that starts with const',
    "type constList = string[]; export function f() { const xs = ['a'] as constList; return xs.join(); }",
    'xs.join',
    'builtin=- type=-',
  ],
];

describe('decision 530: `as const` on a literal', () => {
  it.each(SITE_ROWS.map((row) => [row[0], row]))('%s', async (_label, row) => {
    const [, source, dotted, want] = row;
    expect(carriers(await extract(source), dotted)).toBe(want);
  });
});

const memberLine = (m: TypeMember): string => `${m.name} typeBuiltin=${m.typeBuiltin ?? '-'}`;

describe('decision 530: TypeMember typeBuiltin of an unannotated field', () => {
  it('reads one outer as const on a literal tsc accepts', async () => {
    const file = await extract(
      [
        'export class C {',
        "  o = ['a'] as const;",
        "  s = 'x' as const;",
        '  n = (1 as const);',
        '  r = /x/ as const;',
        '  d = ([1] as const) as const;',
        "  t = ['a'] as string[];",
        "  p = (['a']) as const;",
        "  pq = ('x') as const;",
        '  t1 = `x` as const;',
        '  b1 = 1n as const;',
        '  b2 = true as const;',
        "  ann: Iterable<string> = ['a'] as const;",
        '}',
        '',
      ].join('\n'),
    );
    const lines = (file.typeMembers ?? []).filter((m) => m.kind === 'property').map(memberLine);
    expect(lines).toEqual([
      'o typeBuiltin=ReadonlyArray',
      's typeBuiltin=String',
      'n typeBuiltin=Number',
      'r typeBuiltin=-',
      'd typeBuiltin=-',
      't typeBuiltin=-',
      'p typeBuiltin=ReadonlyArray',
      'pq typeBuiltin=String',
      't1 typeBuiltin=String',
      'b1 typeBuiltin=BigInt',
      'b2 typeBuiltin=Boolean',
      'ann typeBuiltin=-',
    ]);
  });
});
