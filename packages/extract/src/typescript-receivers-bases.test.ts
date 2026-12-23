// BMO-229 R1f (controller decision 419): ExtractedFile.typeBases through createExtractor on real
// trees. Every expected entry is worked out by hand from C-EXTRACT's typeBases and TypeBases docs
// (contract.ts): one entry per top-level class or interface TYPE_DECL whose header has `extends`, in
// source order; `bases` the plain-identifier bases (type arguments dropped) that are not the
// declaring type's own type parameters; `complete` false when any base is something else. None is
// read from running code.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, TypeBases } from './contract';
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

/** `<type name> [<bases, comma-separated, or ->] <complete|incomplete>`, in channel order. */
const line = (file: ExtractedFile, entry: TypeBases): string =>
  `${entry.typeFqn.replace(`\`${file.path}\`/`, '').replace(/#$/, '')} [${entry.bases.join(',') || '-'}] ${
    entry.complete ? 'complete' : 'incomplete'
  }`;
const lines = (file: ExtractedFile): string[] => (file.typeBases ?? []).map((e) => line(file, e));

// Every top-level shape the contract names, one per line (the comment says what it pins).
const TYPES_TS = `import * as ns from './ns';
import { mixin } from './mix';
export interface J { j(): void }
export interface K<T> { k(): T }
export class Base<A, B> { m(a: A, b: B): void { void a; void b; } }
export interface I extends J, K<string> { i(): void }
export class S extends Base<number, string> implements J { j(): void {} }
export abstract class Abs extends S {}
class Plain {}
export class OnlyImpl implements J { j(): void {} }
export class Gen<X> extends Base<X, X> {}
export class Q extends ns.B {}
export class Mx extends mixin(Base) {}
export class Paren extends (Base) {}
export interface IQ extends ns.T {}
export interface IQ2 extends ns.T, J {}
export interface TP<T> extends T, J {}
export class CT<B extends new () => object> extends B {}
export interface IJ extends J<ns.T> {}
export default class D extends Base<1, 2> {}
export function outer() { class Local extends Base<1, 2> {} return Local; }
export const CE = class extends Base<1, 2> {};
declare class Amb extends Base<1, 2> {}
namespace N { export class InNs extends Base<1, 2> {} }
if (Plain) { class InBlock extends Base<1, 2> {} }
`;

// Hand-derived, in source order. Not listed: J, K, Base, Plain (no extends), OnlyImpl (implements
// only), Local (declared in a function), Amb (ambient: no
// TYPE_DECL), InBlock (not a direct statement of the program).
const TYPES_WANT = [
  'I [J,K] complete',
  'S [Base] complete',
  'Abs [S] complete',
  'Gen [Base] complete',
  'Q [ns.B] complete', // a dotted name is one the resolver finds (loop 13 decision 643), as ns.T below
  'Mx [-] incomplete',
  'Paren [-] incomplete',
  'IQ [ns.T] complete',
  'IQ2 [ns.T,J] complete',
  'TP [J] incomplete',
  'CT [-] incomplete',
  'IJ [J] complete',
  'D [Base] complete',
  'CE [Base] complete', // a class expression is the class CE (loop 13 decision 617)
  'N/InNs [Base] complete', // a namespace's class is one of the file (loop 13, sprint 13Y-a)
];

// Declaration merging: two declarations of one type share its fqn (decision 211), so each gives
// its own entry under that fqn, in source order.
const MERGED_TS = `export interface J { j(): void }
export interface K<T> { k(): T }
export class Base { m(): void {} }
export interface M extends J { a(): void }
export interface M extends K<number> { b(): void }
export class C extends Base { c(): void {} }
export interface C extends J {}
`;

describe('ExtractedFile.typeBases (BMO-229 R1f)', () => {
  it('lists each top-level class and interface with an extends clause, in source order', async () => {
    const file = await extract(TYPES_TS, 'src/types.ts');
    expect(lines(file)).toEqual(TYPES_WANT);
  });

  it('typeFqn is the TYPE_DECL SYMBOL fqn', async () => {
    const file = await extract(TYPES_TS, 'src/types.ts');
    expect((file.typeBases ?? []).slice(0, 2)).toStrictEqual([
      { typeFqn: '`src/types.ts`/I#', bases: ['J', 'K'], complete: true },
      { typeFqn: '`src/types.ts`/S#', bases: ['Base'], complete: true },
    ]);
  });

  it('gives a merged declaration one entry per declaration under the shared fqn', async () => {
    const file = await extract(MERGED_TS, 'src/merged.ts');
    expect(lines(file)).toEqual([
      'M [J] complete',
      'M [K] complete',
      'C [Base] complete',
      'C [J] complete',
    ]);
  });

  // Sabotage survivor (B2 M16): a comment inside an extends clause is not a base, so it neither
  // lists a name nor makes the entry incomplete.
  it('a comment inside an extends clause is not a base', async () => {
    const file = await extract(
      'export interface J { j(): void }\nexport interface K<T> { k(): T }\nexport class Base<A, B> { m(a: A, b: B): void { void a; void b; } }\nexport class Cm extends /* note */ Base<1, 2> {}\nexport interface Ic extends /* c */ J, // tail\n  K<string> {}\n',
      'src/comments.ts',
    );
    expect(lines(file)).toEqual(['Cm [Base] complete', 'Ic [J,K] complete']);
  });

  it('has no typeBases key when the file lists no entry', async () => {
    const none = await extract(
      'export interface J { j(): void }\nexport class A implements J { j(): void {} }\nexport function f() { class L extends A {} return L; }\n',
      'src/none.ts',
    );
    expect('typeBases' in none).toBe(false);
  });

  // JavaScript lists its classes' bases since BMO-174 (decision 497; class-this.test.ts has its forms).
  it('TSX and JavaScript list entries; Python carries no channel', async () => {
    const tsx = await extract(
      'export class Base { m(): void {} }\nexport class V extends Base { render() { return <div />; } }\n',
      'src/view.tsx',
    );
    const js = await extract(
      'export class Base { m() {} }\nexport class V extends Base {}\n',
      'src/app.js',
    );
    const py = await extract('class Base:\n    pass\n\n\nclass V(Base):\n    pass\n', 'src/app.py');
    expect([lines(tsx), lines(js), 'typeBases' in py]).toEqual([
      ['V [Base] complete'],
      ['V [Base] complete'],
      false,
    ]);
  });

  it('is deterministic: two extractions give byte-identical entries', async () => {
    const a = await extract(TYPES_TS, 'src/types.ts');
    const b = await extract(TYPES_TS, 'src/types.ts');
    expect(JSON.stringify(b.typeBases)).toBe(JSON.stringify(a.typeBases));
    expect(a.typeBases?.length).toBe(TYPES_WANT.length);
  });
});
