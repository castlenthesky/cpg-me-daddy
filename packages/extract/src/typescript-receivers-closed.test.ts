// BMO-229 R1g (controller decision 418): RefSite.receiverCallClosed through createExtractor on real
// trees. Every expected value is worked out by hand from C-EXTRACT's receiverCallClosed rule (the
// call C that receiverCall names is closed relative to its root R: no type arguments, every argument
// a closed value, C's callee object, when a call, closed too; TS/TSX only) and receiverCall's own
// forms (A) and (B); none is read from running code. The site's own arguments are never read: in
// `z.string().min(n as number)`, `.min` names `z.string()`, which is closed.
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

const table = (raw: string, n: number): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((l) => {
      const cells = l.split(' :: ').map((c) => c.trim());
      if (cells.length !== n) throw new Error(`expected ${String(n)} cells: ${l}`);
      return cells;
    });

const HEADER = `import { z, y } from 'pkg';
import { useRef } from 'react';
class Svc { run(): void {} }
declare function f(x: unknown): Svc;
`;

// label :: the body of `export function t(v: string, n: number, x: unknown, item: unknown,
// base: object, k: string, xs: number[], s0: Svc) { <body> }` :: the call :: receiverCall's call
// text ('-' absent) :: receiverCallClosed (y present, n absent).
const ROWS = table(
  `
string then min :: z.string().min(1); :: z.string().min(1) :: z.string() :: y
the inner call carries no receiverCall :: z.string().min(1); :: z.string() :: - :: n
object with nested same-root call, array of literals and a template :: z.object({ a: z.string(), b: [1, 'x', null, \`t\${v}\`] }).strict(); :: z.object({ a: z.string(), b: [1, 'x', null, \`t\${v}\`] }).strict() :: z.object({ a: z.string(), b: [1, 'x', null, \`t\${v}\`] }) :: y
enum of a literal array :: z.enum(['a', 'b']).optional(); :: z.enum(['a', 'b']).optional() :: z.enum(['a', 'b']) :: y
prefix unary literal :: z.number().gt(-1).int(); :: z.number().gt(-1).int() :: z.number().gt(-1) :: y
regex literal :: z.string().regex(/re/).optional(); :: z.string().regex(/re/).optional() :: z.string().regex(/re/) :: y
true, false, same-root call argument :: z.literal(true).or(z.literal(false)).optional(); :: z.literal(true).or(z.literal(false)).optional() :: z.literal(true).or(z.literal(false)) :: y
undefined :: z.literal(undefined).optional(); :: z.literal(undefined).optional() :: z.literal(undefined) :: y
bigint :: z.bigint().gt(10n).optional(); :: z.bigint().gt(10n).optional() :: z.bigint().gt(10n) :: y
parenthesised and non-null arguments :: z.string().min((1)).max(2!).optional(); :: z.string().min((1)).max(2!).optional() :: z.string().min((1)).max(2!) :: y
nested object literal, string and number keys :: z.object({ a: { b: 'x' }, 'c-d': 1, 2: 'e' }).strict(); :: z.object({ a: { b: 'x' }, 'c-d': 1, 2: 'e' }).strict() :: z.object({ a: { b: 'x' }, 'c-d': 1, 2: 'e' }) :: y
form A: the site's own argument is not read :: const s = z.object({}); s.parse(x); :: s.parse(x) :: z.object({}) :: y
the site's own open argument is not read :: z.string().min(n as number).optional(); :: z.string().min(n as number) :: z.string() :: y
an as argument :: z.string().min(n as number).optional(); :: z.string().min(n as number).optional() :: z.string().min(n as number) :: n
a satisfies argument :: z.string().min(n satisfies number).optional(); :: z.string().min(n satisfies number).optional() :: z.string().min(n satisfies number) :: n
type arguments :: useRef<Svc>().current.run(); :: useRef<Svc>().current.run() :: useRef<Svc>() :: n
type arguments on the inner call's receiver :: z.custom<Svc>().optional().nullable(); :: z.custom<Svc>().optional().nullable() :: z.custom<Svc>().optional() :: n
identifier argument :: z.array(item).min(1); :: z.array(item).min(1) :: z.array(item) :: n
shorthand property :: z.object({ item }).strict(); :: z.object({ item }).strict() :: z.object({ item }) :: n
spread property :: z.object({ ...base }).strict(); :: z.object({ ...base }).strict() :: z.object({ ...base }) :: n
computed key :: z.object({ [k]: z.string() }).strict(); :: z.object({ [k]: z.string() }).strict() :: z.object({ [k]: z.string() }) :: n
method in the object literal :: z.object({ m() {} }).strict(); :: z.object({ m() {} }).strict() :: z.object({ m() {} }) :: n
accessor in the object literal :: z.object({ get g() { return 1; } }).strict(); :: z.object({ get g() { return 1; } }).strict() :: z.object({ get g() { return 1; } }) :: n
function literal argument :: z.string().refine((w) => w.length > 0).optional(); :: z.string().refine((w) => w.length > 0).optional() :: z.string().refine((w) => w.length > 0) :: n
nested call on another root :: z.object({ a: y.string() }).strict(); :: z.object({ a: y.string() }).strict() :: z.object({ a: y.string() }) :: n
nested same-root call that is open :: z.object({ a: z.array(item) }).strict(); :: z.object({ a: z.array(item) }).strict() :: z.object({ a: z.array(item) }) :: n
new argument :: f(new Svc()).run(); :: f(new Svc()).run() :: f(new Svc()) :: n
new inside a literal :: z.literal(new Date()).optional(); :: z.literal(new Date()).optional() :: z.literal(new Date()) :: n
prefix unary of an identifier :: z.number().gt(-n).int(); :: z.number().gt(-n).int() :: z.number().gt(-n) :: n
array holding an identifier :: z.enum([v, 'b']).optional(); :: z.enum([v, 'b']).optional() :: z.enum([v, 'b']) :: n
array spread :: z.tuple([...xs]).optional(); :: z.tuple([...xs]).optional() :: z.tuple([...xs]) :: n
the inner call's callee object is open :: z.array(x).min(1).max(2); :: z.array(x).min(1).max(2) :: z.array(x).min(1) :: n
the middle call names the open root call :: z.array(x).min(1).max(2); :: z.array(x).min(1) :: z.array(x) :: n
a receiverType site :: s0.run(); :: s0.run() :: - :: n
form A with an identifier argument :: const s = z.array(item); s.parse(x); :: s.parse(x) :: z.array(item) :: n
form A with type arguments, through a path :: const s = useRef<Svc>(); s.current.run(); :: s.current.run() :: useRef<Svc>() :: n
form A with a shorthand property :: const s = z.object({ item }); s.parse(x); :: s.parse(x) :: z.object({ item }) :: n
parenthesised callee object inside the chain :: (z.string()).min(1).optional(); :: (z.string()).min(1).optional() :: (z.string()).min(1) :: y
bare call root with a literal argument :: f(1).run(); :: f(1).run() :: f(1) :: y
tagged template in the chain is no closed call :: z.tag\`\`.min(1).max(2); :: z.tag\`\`.min(1).max(2) :: z.tag\`\`.min(1) :: n
`,
  5,
);

const PARAMS =
  'v: string, n: number, x: unknown, item: unknown, base: object, k: string, xs: number[], s0: Svc';
const sourceOf = (body: string): string => `${HEADER}export function t(${PARAMS}) { ${body} }\n`;

/** Sites carrying receiverCallClosed without receiverCall: always none (C-EXTRACT). */
const strays = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.receiverCallClosed !== undefined && s.receiverCall === undefined)
    .map((s) => s.id);

describe('RefSite.receiverCallClosed (BMO-229 R1g)', () => {
  it.each(ROWS)('%s', async (_label, body = '', callText = '', inner = '', closed = '') => {
    const src = sourceOf(body);
    const file = await extract(src);
    const site = callSiteFor(file, src, callText);
    expect([
      site.receiverCall ?? '-',
      site.receiverCallClosed === true ? 'y' : 'n',
      'receiverCallClosed' in site && site.receiverCallClosed !== true,
      strays(file),
    ]).toEqual([inner === '-' ? '-' : callSiteFor(file, src, inner).id, closed, false, []]);
  });

  // `this` is open and is no root R (C-EXTRACT: R is the leftmost identifier of C's callee chain).
  it('a this-rooted chain is not closed', async () => {
    const src = `${HEADER}export class K { make(): Svc { return new Svc(); } t() { this.make().run(); } }\n`;
    const file = await extract(src);
    const site = callSiteFor(file, src, 'this.make().run()');
    expect([site.receiverCall, site.receiverCallClosed]).toEqual([
      callSiteFor(file, src, 'this.make()').id,
      undefined,
    ]);
  });

  it('TSX carries it; a JavaScript file carries neither receiverCall nor receiverCallClosed', async () => {
    const tsxSrc = `${HEADER}export function V() { z.string().min(1); return <div />; }\n`;
    const tsx = await extract(tsxSrc, 'src/view.tsx');
    const jsSrc =
      "import { z } from 'pkg';\nexport function t() { z.string().min(1); const s = z.object({}); s.parse(1); }\n";
    const js = await extract(jsSrc, 'src/app.js');
    const tsxSite = callSiteFor(tsx, tsxSrc, 'z.string().min(1)');
    expect([
      tsxSite.receiverCall,
      tsxSite.receiverCallClosed,
      js.refSites.filter((s) => s.receiverCall !== undefined || s.receiverCallClosed !== undefined),
    ]).toEqual([callSiteFor(tsx, tsxSrc, 'z.string()').id, true, []]);
  });

  it('two extractions of one file are byte-identical', async () => {
    const src = sourceOf(
      'z.string().min(1); z.array(item).min(1); const s = z.object({ a: z.string() }); s.parse(x);',
    );
    const [a, b] = await Promise.all([extract(src), extract(src)]);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  // C-EXTRACT's elementDigest hashes every ref site, receiverCallClosed included.
  it('elementDigest covers receiverCallClosed', async () => {
    const src = sourceOf('z.string().min(1);');
    const file = await extract(src);
    expect(callSiteFor(file, src, 'z.string().min(1)').receiverCallClosed).toBe(true);
    const carried = { nodes: file.nodes, symbols: file.symbols, edges: file.edges };
    const bare = file.refSites.map(({ receiverCallClosed: _c, ...site }) => site);
    expect([
      elementDigest(file) === elementDigest({ ...carried, refSites: file.refSites }),
      elementDigest(file) === elementDigest({ ...carried, refSites: bare }),
    ]).toEqual([true, false]);
  });
});
