// Loop 13, sprint 13K2: what the walks of this-narrowing.ts and of python.ts's collectScopeBindings do in cases
// that no other test of the package reached (the survivors of the sprint's sabotage, and a condition that is
// `false`): above all, what a walk puts back after a function, a `switch` or a `try` inside the one it reads.
// No expected value comes from running the package, and every row holds before the sprint too:
// - NARROWED: what the checker (TypeScript 5.9, strict) answers for the row's last `.m()`, as in
//   this-narrowing.test.ts: the m of the declared class T is T's reading, the m of S is none;
// - LOCAL: what CPython 3.12's `symtable` says of the name g in f (reference 6.12: an assignment expression
//   binds its name in the scope around it);
// - NOT_BOUND: python.ts's own text on a region's bindings: an alias is not searched, a wildcard binds none.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, RefSite, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { collectScopeBindings } from './python';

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

async function withTree<T>(
  path: string,
  source: string,
  use: (root: SyntaxNode, language: string) => T,
): Promise<T> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    if (parsed.handle.root.hasError === true) throw new Error(`damaged: ${source}`);
    return use(parsed.handle.root, parsed.handle.language);
  } finally {
    parsed.handle.release();
  }
}

const extract = (path: string, source: string): Promise<ExtractedFile> =>
  withTree(path, source, (root, grammarId) => {
    if (!isWorkspacePath(path)) throw new Error(path);
    const out = createExtractor().extract({
      path,
      grammarId,
      root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
    return out.file;
  });

/** The last call of a member or name `name`, in source order. */
const lastCall = ({ refSites }: ExtractedFile, name: string): RefSite | undefined =>
  refSites
    .filter((site) => site.kind === 'call' && site.nameParts.at(-1) === name)
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .at(-1);

const rows = (raw: string): string[][] =>
  raw
    .trim()
    .split('\n')
    .map((line) => {
      const row = line.split(' :: ').map((cell) => cell.trim());
      if (row.length !== 3) throw new Error(`expected 3 cells: ${line}`);
      return row;
    });

const inClass = (code: string): string =>
  `class T { m(): number { return 0; } } class S extends T { s = 1; m(): number { return 1; } }
declare const t: T, b: boolean, k: number; declare function x(...a: unknown[]): boolean; declare function fail(): never;
class C { p!: T; q!: T; f() { ${code} } }
`;

// label :: the receiverType of the last `.m()`, or `-` :: the code of the method f
const NARROWED = rows(`
a test or the literal false :: - :: if (this.p instanceof S || false) this.p.m();
a return of a function called in one :: - :: (() => { (() => { return; })(); if (!(this.p instanceof S)) throw 1; })(); this.p.m();
a break after a called function :: - :: while (true) { (() => { x(); })(); if (this.p instanceof S) break; } this.p.m();
a break after a switch :: - :: while (true) { switch (k) { case 1: x(); } if (this.p instanceof S) break; } this.p.m();
assigned in a called function, finally :: T :: if (this.p instanceof S) { try { (() => { this.p = t; })(); if (!(this.p instanceof S)) return; } finally { this.p.m(); } }
a const's value assigns another property :: - :: if (this.q instanceof S) { try { const c = (this.p = t); x(c); } catch { this.q.m(); } }
assigned after a never call and a try in the try :: - :: if (this.p instanceof S) { try { fail(); try { b; } catch {} this.p = t; } catch { this.p.m(); } }
`);

// label :: the names the module binds :: its source
const NOT_BOUND = rows(`
a walrus in a type alias :: X h :: type X = (g := int); h = 1
a wildcard import :: h :: from m import *; h = 1
`);

describe('this-narrowing.ts: what the walk puts back', () => {
  it.each(NARROWED)('%s', async (_label, expected, code) => {
    const site = lastCall(await extract('src/use.ts', inClass(code ?? '')), 'm');
    expect(site?.receiverType ?? '-').toBe(expected);
  });
});

describe('python.ts: the bindings of a region', () => {
  it.each([
    ['a walrus in a with item', 'def f(p):\n    with open(g := p) as h:\n        g()\n'],
    ['a walrus in a walrus', 'def f(p):\n    (h := (g := p))\n    g()\n'],
  ])('LOCAL: %s', async (_label, source) => {
    expect(lastCall(await extract('main.py', source), 'g')?.boundLocally).toBe(true);
  });

  it.each(NOT_BOUND)('NOT_BOUND: %s', async (_label, expected, source) => {
    const names = await withTree('main.py', source ?? '', (root) =>
      collectScopeBindings(root).bindings.map(({ name }) => name),
    );
    expect(names.join(' ')).toBe(expected);
  });
});
