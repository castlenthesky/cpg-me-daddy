// BMO-237 (controller decisions 423 and 427): ExtractedFile.augmentation through createExtractor on
// real trees. Every expected value is worked out by hand from C-EXTRACT's FileAugmentation and
// ExtractedFile.augmentation doc comments (contract.ts, as the sprint's rulings rewrote them: a
// carrying part of a LISTED statement or member carries and does not merge; only an UNLISTED
// statement or member, a heritage clause or a parse error merges; an unlisted statement is not
// descended and a block with a parse error adds no names; an ambient module declaration is a listed
// statement whose string is never a name). None is read from running code.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { augmentationOf } from './typescript-augment';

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

/** `absent`, or the whole channel: names (`-` none), carries and merges. */
type Want =
  | 'absent'
  | { readonly names: readonly string[]; readonly carries: boolean; readonly merges: boolean };

const flag = (cell: string): boolean => {
  if (cell === 'true' || cell === 'false') return cell === 'true';
  throw new Error(`bad flag ${cell}`);
};

function wantOf(cell: string): Want {
  if (cell === 'absent') return 'absent';
  const [names = '', carries = '', merges = '', extra] = cell.split(' | ').map((c) => c.trim());
  if (extra !== undefined) throw new Error(`bad expected cell ${cell}`);
  return {
    names: names === '-' ? [] : names.split(','),
    carries: flag(carries),
    merges: flag(merges),
  };
}

// label :: path :: source (one line) :: expected (`absent`, or `names | carries | merges`).
const ROWS = `
inert: interface, property, predefined type :: src/a.ts :: export {}; declare global { interface Window { appName: string } } :: Window,appName | false | false
inert: type alias of literal types :: src/a.ts :: export {}; declare global { type Mode = 'a' | 1 } :: Mode | false | false
inert: enum, unvalued and literal-valued members :: src/a.ts :: export {}; declare global { enum Color { Red, Green = 2, Blue = 'b' } } :: Blue,Color,Green,Red | false | false
inert: namespace and module N, bodies read as blocks :: src/a.ts :: export {}; declare global { namespace NS { interface I { x: number } } module M { type T = string } } :: I,M,NS,T,x | false | false
inert: function signature, its parameter and type predicate :: src/a.ts :: export {}; declare global { function isText(value: unknown): value is string; } :: isText | false | false
inert: variables with no value, a type-literal member :: src/a.ts :: export {}; declare global { var appState: { ready: boolean }; let count: number; } :: appState,count,ready | false | false
inert: class with no heritage, field and bodiless methods :: src/a.ts :: export {}; declare global { class Widget { size: number; static make(): Widget; draw(x?: number): void; } } :: Widget,draw,make,size | false | false
inert: call, construct and index signatures :: src/a.ts :: export {}; declare global { interface Fn { (x: string): void; new (x: string): Fn; [key: string]: unknown } } :: Fn | false | false
inert: a string and a number member name :: src/a.ts :: export {}; declare global { interface Window { 'data-x': string; 42: number } } :: 42,Window,data-x | false | false
inert: template, tuple, array, union, intersection, function, constructor, object, this, keyof, readonly :: src/a.ts :: export {}; declare global { interface Shape { a: \`x-\${string}\`; b: [string, number?, ...boolean[]]; c: (string | number)[] & unknown; d: (x: string) => void; e: new () => Shape; f: { g: string }; h(): this; i: keyof Shape; j: readonly string[] } } :: Shape,a,b,c,d,e,f,g,h,i,j | false | false
inert: a type parameter and same-block types, type parameter not named :: src/a.ts :: export {}; declare global { interface Box<T> { get(): T; inner: Box<string>; kind: Kind } type Kind = 'a' } :: Box,Kind,get,inner,kind | false | false
inert: exports of block declarations, an alias, export default :: src/a.ts :: export {}; declare module 'pkg-d' { export function make(): void; export interface Api { run(): void } function build(): void; export { build as assemble }; export default make; } :: Api,assemble,build,make,run | false | false
inert: export = of a block declaration :: src/a.ts :: export {}; declare module 'pkg-e' { function make(): void; export = make; } :: make | false | false
inert: wildcard module pattern :: src/a.ts :: export {}; declare module '*.svg' { const src: string; export default src; } :: src | false | false
inert: two blocks, names sorted and unique :: src/a.ts :: export {}; declare global { interface Window { b: string; a: string } } declare module 'x' { interface Window { a: string } } :: Window,a,b | false | false
inert: names at any depth (S4) :: src/a.ts :: export {}; declare global { namespace NodeJS { interface ProcessEnv { API_URL: string } interface Process { zap3(): void } } } :: API_URL,NodeJS,Process,ProcessEnv,zap3 | false | false
inert: ambient module in a module file (S5) :: src/a.ts :: export {}; declare module 'pkg-c' { export const tool: { run(): void }; export type Opt = { l: number } } :: Opt,l,run,tool | false | false
inert: index signature of a keyword type (S10) :: src/a.ts :: export {}; declare module 'pkg-a' { interface Bag { [key: string]: string } } :: Bag | false | false
inert: a TSX file :: src/a.tsx :: export {}; declare global { namespace JSX { interface IntrinsicElements { 'my-el': { size: number } } } } :: IntrinsicElements,JSX,my-el,size | false | false
inert: a parameter's type literal names its members :: src/a.ts :: export {}; declare global { function boot(opts: { port: number }): void; } :: boot,port | false | false
inert: a method parameter's type literal names its members :: src/a.ts :: export {}; declare global { interface W { m(x: { deep: string }): void } } :: W,deep,m | false | false
inert: an import type outside the block :: src/a.ts :: import type { X } from './x'; declare global { interface Window { a: string } } :: Window,a | false | false
inert: module code outside the block :: src/a.ts :: export function f(): void { console.log('x'); } export interface Outside { o: string } declare global { interface Window { a: string } } :: Window,a | false | false
inert: a comment before a statement :: src/a.ts :: export {}; declare global { /** doc */ interface Window { a: string } } :: Window,a | false | false
inert: a comment before a member :: src/a.ts :: export {}; declare global { interface Window { /** doc */ a: string } } :: Window,a | false | false
script: interfaces with keyword types (S7) :: src/globals.ts :: interface Console { bar(): void } :: Console,bar | false | false
script: ambient declarations :: src/env.d.ts :: declare var appName: string; declare function boot(): void; declare namespace App { const version: string } :: App,appName,boot,version | false | false
script: an ambient module (S5) :: src/types.d.ts :: declare module 'pkg-c' { export const tool: { run(): void }; export type Opt = { l: number } } :: Opt,l,run,tool | false | false
script: code (S8's kind) :: src/legacy.ts :: console.log('x'); :: - | true | true
script: a variable with a value, its object keys no names (S8) :: src/legacy.ts :: var appState = { start(): void {} }; :: appState | true | false
script: code beside a listed interface :: src/legacy.ts :: console.log('x'); interface Q { a: string } :: Q,a | true | true
script: a shorthand ambient module (S6) :: src/shorthand.d.ts :: declare module 'pkg-f'; :: - | false | false
script: a comment and an empty statement :: src/globals.ts :: /* c */ interface Console { bar(): void } ; :: Console,bar | false | false
script: a parse error anywhere adds no names :: src/bad.ts :: interface Foo { x: string } const y = ; :: - | true | true
script: a top-level ERROR adds no names :: src/legacy.ts :: interface Q { a: string } ))) :: - | true | true
carries: type reference to an imported name (S1) :: src/a.ts :: import type { Mailer } from './mailer'; declare module 'di-lib' { interface Registry { mailer: Mailer } } :: Registry,mailer | true | false
carries: qualified type name :: src/a.ts :: export {}; declare global { namespace NS { interface T {} } interface Window { t: NS.T } } :: NS,T,Window,t | true | false
carries: typeof :: src/a.ts :: export {}; declare global { interface Window { t: typeof globalThis } } :: Window,t | true | false
carries: import type :: src/a.ts :: export {}; declare global { interface Window { t: import('./mailer').Mailer } } :: Window,t | true | false
carries: indexed access on a block type :: src/a.ts :: export {}; declare global { interface Reg { a: string } interface Window { t: Reg['a'] } } :: Reg,Window,a,t | true | false
carries: mapped type, its key not named :: src/a.ts :: export {}; declare global { type Flags = { [K in 'a' | 'b']: boolean } } :: Flags | true | false
carries: conditional type (S17 a) :: src/a.ts :: export {}; declare global { interface Window { pick: string extends number ? 1 : 2 } } :: Window,pick | true | false
carries: index signature of an imported type (S10) :: src/a.ts :: import type { Mailer } from './mailer'; declare module 'pkg-a' { interface Bag { [key: string]: Mailer } } :: Bag | true | false
carries: a variable's value :: src/a.ts :: export {}; declare global { var appState: string = 'x'; } :: appState | true | false
carries: a function body, not descended :: src/a.ts :: export {}; declare global { function helper(): void { interface Inner { q: string } } } :: helper | true | false
carries: a computed member name :: src/a.ts :: export {}; declare global { interface Window { [Symbol.iterator](): void } } :: Window | true | false
carries: a destructuring pattern adds no name, its type-literal member does :: src/a.ts :: export {}; declare global { var { p }: { a: string }; } :: a | true | false
carries: an import inside a block :: src/a.ts :: export {}; declare module 'pkg-d' { import { X } from 'pkg-e'; export function f(): void; } :: f | true | false
carries: an import alias inside a block :: src/a.ts :: export {}; declare module 'pkg-d' { import X = require('pkg-e'); export function f(): void; } :: f | true | false
carries: export * from another module :: src/a.ts :: export {}; declare module 'pkg-d' { export * from 'pkg-e'; } :: - | true | false
carries: a class field's value :: src/a.ts :: export {}; declare global { class W { size = 1; } } :: W,size | true | false
carries: a class method body, not descended :: src/a.ts :: export {}; declare global { class W { draw(): void { interface Inner { q: string } } } } :: W,draw | true | false
carries: export of a name the block does not declare :: src/a.ts :: import type { M } from './m'; declare module 'pkg-d' { export { M }; } :: - | true | false
carries: export default of an undeclared name :: src/a.ts :: export {}; declare module 'pkg-d' { export default other; } :: - | true | false
carries: export = of an undeclared name :: src/a.ts :: export {}; declare module 'pkg-e' { export = other; } :: - | true | false
carries: export from another module :: src/a.ts :: export {}; declare module 'pkg-d' { interface A {} export { A } from 'pkg-e'; } :: A | true | false
carries: a carrying type in an intersection beside a type literal :: src/a.ts :: import type { M } from './m'; declare global { interface W { x: M & { extra: string } } } :: W,extra,x | true | false
carries: a type literal as a carrying reference's argument :: src/a.ts :: import type { Box } from './box'; declare global { interface W { a: Box<{ deep: string }> } } :: W,a,deep | true | false
carries: an enum member valued by an expression :: src/a.ts :: export {}; declare global { enum E { A = 1 << 2, B = A } } :: A,B,E | true | false
carries: a parameter's default value :: src/a.ts :: export {}; declare global { function f(x: number = 1): void; } :: f | true | false
carries: a type parameter's type argument names another type :: src/a.ts :: import type { M } from './m'; declare global { interface Box<T> { v: T; inner: Box<M> } } :: Box,inner,v | true | false
carries: a type parameter out of scope :: src/a.ts :: export {}; declare global { interface A<T> { a: T } interface B { b: T } } :: A,B,a,b | true | false
carries: a type another block declares :: src/a.ts :: export {}; declare global { interface A { x: string } } declare module 'x' { interface B { a: A } } :: A,B,a,x | true | false
carries: an exported interface in an ambient module :: src/a.ts :: import type { M } from './m'; declare module 'pkg-d' { export interface P { m: M } } :: P,m | true | false
carries: a namespace in declare global :: src/a.ts :: import type { M } from './m'; declare global { namespace Express { interface Request { user: M } } } :: Express,Request,user | true | false
carries: a script ambient module with an undeclared type :: src/types.d.ts :: declare module 'pkg-c' { export const tool: Tool } :: tool | true | false
carries: an array of a carrying type :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: M[] } } :: W,a | true | false
carries: a union with a carrying type :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: string | M } } :: W,a | true | false
carries: a function type with a carrying parameter :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: (x: M) => void } } :: W,a | true | false
carries: keyof a carrying type :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: keyof M } } :: W,a | true | false
carries: a qualified generic type reference :: src/a.ts :: export {}; declare global { interface W { a: NS.Box<string> } } :: W,a | true | false
carries: a tuple of a carrying type :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: [M] } } :: W,a | true | false
carries: a template literal type with a carrying substitution :: src/a.ts :: import type { M } from './m'; declare global { interface W { a: \`x-\${M}\` } } :: W,a | true | false
merges: interface extends an imported type (S9) :: src/a.ts :: import type { Mixin } from './mixin'; declare global { interface Navigator extends Mixin {} } :: Navigator | true | true
merges: interface extends a same-block type :: src/a.ts :: export {}; declare global { interface Base { a: string } interface Window extends Base {} } :: Base,Window,a | true | true
merges: class implements :: src/a.ts :: export {}; declare global { interface Base { a: string } class Widget implements Base { a: string } } :: Base,Widget,a | true | true
merges: get and set accessors (S17 c) :: src/a.ts :: export {}; declare global { interface Window { get v(): string; set w(x: string) } } :: Window | true | true
merges: a static block :: src/a.ts :: export {}; declare global { class Widget { static { } } } :: Widget | true | true
merges: global nested in a declare module :: src/a.ts :: export {}; declare module 'x' { global { interface Z {} } } :: - | true | true
merges: a parse error inside a block (S17 b) :: src/a.ts :: export {}; declare global { interface Window { a: } } :: - | true | true
merges: an unclosed block :: src/a.ts :: export {}; declare global { :: - | true | true
merges: a top-level ERROR holding declare :: src/a.ts :: export {}; declare global interface Window { a: string } :: - | true | true
merges: class extends :: src/a.ts :: export {}; declare global { class Widget extends Error {} } :: Widget | true | true
merges: a get accessor signature in a class :: src/a.ts :: export {}; declare global { class W { get v(): string; } } :: W | true | true
merges: a get accessor with a body in a class :: src/a.ts :: export {}; declare global { class W { get v(): string { return ''; } } } :: W | true | true
merges: heritage inside a namespace :: src/a.ts :: export {}; declare global { namespace NS { interface Base {} interface I extends Base {} } } :: Base,I,NS | true | true
merges: a top-level ERROR holding global :: src/a.ts :: export {}; global interface W {} :: - | true | true
merges: a top-level ERROR holding module :: src/a.ts :: export {}; % module % :: - | true | true
merges: a damaged block beside a clean one, which still names :: src/a.ts :: export {}; declare global { interface Ok { ok: string } } declare module 'bad' { interface Bad { a: } } :: Ok,ok | true | true
merges: a damaged declare const :: src/a.ts :: export {}; declare const x: ; :: - | true | true
merges: a damaged declare namespace :: src/a.ts :: export {}; declare namespace NS { interface I { a: } } :: - | true | true
no block: a module with none :: src/a.ts :: export function f(): void {} :: absent
no block: declare namespace and declare const in a module file :: src/a.ts :: export {}; declare namespace NS { interface I {} } declare const x: string; :: absent
no block: a shorthand ambient module :: src/a.ts :: export {}; declare module 'pkg-f'; :: absent
no block: an import alias makes a module :: src/a.ts :: import fs = require('fs'); declare var x: string; :: absent
no block: an unrelated top-level syntax error :: src/a.ts :: export const a = 1; ))) :: absent
no block: a syntax error inside an export :: src/a.ts :: export const x = ; :: absent
no block: declare module with an identifier name :: src/a.ts :: export {}; declare module NS { interface I { x: number } } :: absent
no block: a side-effect import makes a module :: src/a.ts :: import './polyfill'; interface Console { bar(): void } :: absent
a top-level ERROR outside the block is no block :: src/a.ts :: export {}; declare global { interface Window { a: string } } } :: Window,a | false | false
never on JavaScript :: src/legacy.js :: function helper() {} :: absent
never on Python :: src/a.py :: x = 1 :: absent
`
  .trim()
  .split('\n')
  .map((line) => {
    const [label = '', path = '', source = '', expected = '', extra] = line.split(' :: ');
    if (!label || !path || !source || !expected || extra !== undefined) {
      throw new Error(`bad row: ${line}`);
    }
    return [label, path, source, wantOf(expected)] as const;
  });

describe('ExtractedFile.augmentation (BMO-237)', () => {
  it.each(ROWS)('%s', async (_label, path, source, want) => {
    const file = await extract(`${source}\n`, path);
    expect('augmentation' in file ? file.augmentation : 'absent').toStrictEqual(want);
  });

  // The real parser gives a `program` root with ERROR children; a root of type ERROR is synthetic,
  // as extractor.test.ts drives it (decision 116: any grammar takes it as a file).
  it('an ERROR root carries and merges with no names on typescript and tsx; never on javascript', () => {
    const root: SyntaxNode = {
      type: 'ERROR',
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 1, column: 0 },
      startIndex: 0,
      endIndex: 0,
      text: '',
      namedChildren: [],
      childForFieldName: () => null,
      hasError: true,
    };
    const channel = (path: string, grammarId: string): unknown => {
      if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
      const out = createExtractor().extract({
        path,
        grammarId,
        root,
        revision_id: '3c'.repeat(32),
        lineCount: 1,
      });
      if (out.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(out)}`);
      return 'augmentation' in out.file ? out.file.augmentation : 'absent';
    };
    const damaged = { names: [], carries: true, merges: true };
    expect([
      channel('src/a.ts', 'typescript'),
      channel('src/a.tsx', 'tsx'),
      channel('src/a.js', 'javascript'),
      augmentationOf(root),
    ]).toStrictEqual([damaged, damaged, 'absent', damaged]);
  });
});
