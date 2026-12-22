// Controller decision 531 (builtin-chains D1): guard form (b) counts only a call that may narrow. An
// argument X of a call statement or test C is no form (b) when (a) C is `Y.M(..)` (`?.`, `!` alike), Y an
// identifier read as a built-in K (receiverBuiltin, or a receiverType naming a built-in), the site then
// listing `K#M` in receiverGuardCalls for ts-path to check; or (b) C is `F(..)`, F a function declared in
// this file (module level or an enclosing scope, the deciding binding, no other binding), every signature
// annotated with a return type that is neither `asserts ..` nor `.. is ..`. Anything else still refuses.
// Expected values: decision 531's text in 05-contracts.yaml (as amended before RED: function declarations
// and overload signatures only; a function-valued const is unknown). The carriers are those decision
// 406/411/414 give without the guard: an annotated `string[]` is receiverBuiltin Array, `new Map<..>()`
// receiverType Map, an annotation naming interface Box receiverType Box.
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
  const path = site.receiverPath?.join('.') ?? '-';
  const guards = site.receiverGuardCalls?.join(',') ?? '-';
  return `builtin=${site.receiverBuiltin ?? '-'} type=${site.receiverType ?? '-'} path=${path} guards=${guards}`;
}

const ARR = (guards: string): string => `builtin=Array type=- path=- guards=${guards}`;
const NONE = 'builtin=- type=- path=- guards=-';

/** `export function f() { <body> }` after `<top>`, so locals are in a function scope. */
const inF = (body: string, top = ''): string => `${top}\nexport function f() {\n${body}\n}\n`;
const XS = "const xs: string[] = ['a'];";

// label :: source :: call (name parts) :: carriers
const SITE_ROWS: readonly (readonly [string, string, string, string])[] = [
  // (a) a built-in member call.
  [
    '(a) Array#push statement',
    inF(`const out: string[][] = []; ${XS} out.push(xs); xs.join();`),
    'xs.join',
    ARR('Array#push'),
  ],
  [
    '(a) Map#set on new Map',
    inF(`const m = new Map<string, string[]>(); ${XS} m.set('k', xs); xs.join();`),
    'xs.join',
    ARR('Map#set'),
  ],
  [
    '(a) Set#has in a test',
    inF(`const seen = new Set<string[]>(); ${XS} if (seen.has(xs)) return; xs.join();`),
    'xs.join',
    ARR('Set#has'),
  ],
  [
    '(a) optional chain',
    inF(`const out: string[][] | undefined = []; ${XS} out?.push(xs); xs.join();`),
    'xs.join',
    ARR('Array#push'),
  ],
  [
    '(a) non-null',
    inF(`const out: string[][] | undefined = []; ${XS} out!.push(xs); xs.join();`),
    'xs.join',
    ARR('Array#push'),
  ],
  [
    '(a) two members, sorted',
    inF(
      `const seen = new Set<string[]>(); const out: string[][] = []; ${XS} seen.add(xs); out.push(xs); out.push(xs); xs.join();`,
    ),
    'xs.join',
    ARR('Array#push,Set#add'),
  ],
  [
    '(a) a member no table lists is still listed',
    inF(`const out: string[][] = []; ${XS} out.nope(xs); xs.join();`),
    'xs.join',
    ARR('Array#nope'),
  ],
  [
    '(a) Y annotated as a workspace interface',
    inF(
      `${XS} box.put(xs); xs.join();`,
      'interface Box { put(v: unknown): void }\ndeclare const box: Box;',
    ),
    'xs.join',
    NONE,
  ],
  [
    '(a) Y an untyped parameter',
    `export function f(o: any) { ${XS} o.push(xs); xs.join(); }`,
    'xs.join',
    NONE,
  ],
  [
    '(a) three-part callee',
    inF(`const h = { out: [] as string[][] }; ${XS} h.out.push(xs); xs.join();`),
    'xs.join',
    NONE,
  ],
  ['(a) Y is X itself', inF(`const xs: unknown[] = []; xs.push(xs); xs.join();`), 'xs.join', NONE],
  [
    '(a) Y refused by its own guard',
    inF(
      `const out: string[][] = []; ${XS} keep(out); out.push(xs); xs.join();`,
      "import { keep } from './k';",
    ),
    'xs.join',
    NONE,
  ],
  [
    '(a) the guard on a path head',
    inF(
      `const m = new Map<string, Box>(); const b: Box = { xs: [] }; m.set('k', b); b.xs.join();`,
      'interface Box { xs: string[] }',
    ),
    'b.xs.join',
    'builtin=- type=Box path=xs guards=Map#set',
  ],
  // (b) a function this file declares.
  [
    '(b) module function returning void',
    inF(`${XS} keep(xs); xs.join();`, 'function keep(v: string[]): void {}'),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) exported module function',
    inF(`${XS} keep(xs); xs.join();`, 'export function keep(v: string[]): number { return 1; }'),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) boolean function in a test',
    inF(
      `${XS} if (ok(xs)) return; xs.join();`,
      'function ok(v: string[]): boolean { return true; }',
    ),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) nested function in the enclosing scope',
    inF(`function keep(v: string[]): void {} ${XS} keep(xs); xs.join();`),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) overloads all annotated',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void;\nfunction keep(v: number): void;\nfunction keep(v: unknown): void {}',
    ),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) generator',
    inF(`${XS} gen(xs); xs.join();`, 'function* gen(v: string[]): Generator<number> { yield 1; }'),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) predicate in a test refuses',
    inF(
      `${XS} if (isS(xs)) return; xs.join();`,
      'function isS(v: unknown): v is string[] { return true; }',
    ),
    'xs.join',
    NONE,
  ],
  [
    '(b) asserts refuses',
    inF(`${XS} check(xs); xs.join();`, 'function check(v: unknown): asserts v is string[] {}'),
    'xs.join',
    NONE,
  ],
  [
    '(b) bare asserts refuses',
    inF(`${XS} check(xs); xs.join();`, 'function check(v: unknown): asserts v {}'),
    'xs.join',
    NONE,
  ],
  [
    '(b) one overload asserts refuses',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void;\nfunction keep(v: unknown): asserts v is string[];\nfunction keep(v: unknown): void {}',
    ),
    'xs.join',
    NONE,
  ],
  [
    '(b) unannotated implementation refuses',
    inF(`${XS} keep(xs); xs.join();`, 'function keep(v: string[]) {}'),
    'xs.join',
    NONE,
  ],
  [
    '(b) unannotated overload implementation refuses',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void;\nfunction keep(v: unknown) {}',
    ),
    'xs.join',
    NONE,
  ],
  [
    '(b) imported function refuses',
    inF(`${XS} keep(xs); xs.join();`, "import { keep } from './k';"),
    'xs.join',
    NONE,
  ],
  [
    '(b) parameter callee refuses',
    `export function f(keep: (v: unknown) => void) { ${XS} keep(xs); xs.join(); }`,
    'xs.join',
    NONE,
  ],
  [
    '(b) parameter shadowing a module function refuses',
    `function keep(v: string[]): void {}\nexport function f(keep: (v: unknown) => asserts v is string[]) { ${XS} keep(xs); xs.join(); }`,
    'xs.join',
    NONE,
  ],
  [
    '(b) const arrow refuses',
    inF(`${XS} keep(xs); xs.join();`, 'const keep = (v: string[]): void => {};'),
    'xs.join',
    NONE,
  ],
  [
    '(b) a value beside the function refuses',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void {}\nnamespace keep { export const n = 1; }',
    ),
    'xs.join',
    NONE,
  ],
  // Unchanged.
  [
    'form (a) instanceof still refuses',
    inF(`${XS} if (xs instanceof Array) return; xs.join();`),
    'xs.join',
    NONE,
  ],
  ['no guard, no field', inF(`${XS} xs.join();`), 'xs.join', ARR('-')],
  [
    'an argument of an expression that is no call statement',
    inF(`const out: string[][] = []; ${XS} const n = out.push(xs); xs.join();`),
    'xs.join',
    ARR('-'),
  ],
];

describe('decision 531: guard form (b) counts only a call that may narrow', () => {
  it.each(SITE_ROWS)('%s', async (_label, source, call, want) => {
    expect(carriers(await extract(source), call)).toBe(want);
  });
});

// Round two (test review): mixed guards, shadowing, hoisting, other bindings, closures, a local K.
const ROUND_TWO: readonly (readonly [string, string, string, string])[] = [
  [
    'mixed: passed-over then unknown',
    inF(
      `const out: string[][] = []; ${XS} out.push(xs); keep(xs); xs.join();`,
      "import { keep } from './k';",
    ),
    'xs.join',
    NONE,
  ],
  [
    'mixed: unknown then passed-over',
    inF(
      `const out: string[][] = []; ${XS} keep(xs); out.push(xs); xs.join();`,
      "import { keep } from './k';",
    ),
    'xs.join',
    NONE,
  ],
  [
    'mixed: passed-over then instanceof',
    inF(
      `const out: string[][] = []; ${XS} out.push(xs); if (xs instanceof Array) return; xs.join();`,
    ),
    'xs.join',
    NONE,
  ],
  [
    'mixed: plain function and built-in member',
    inF(
      `const out: string[][] = []; ${XS} keep(xs); out.push(xs); xs.join();`,
      'function keep(v: string[]): void {}',
    ),
    'xs.join',
    ARR('Array#push'),
  ],
  [
    '(b) a nearer const shadows the module function',
    `function keep(v: string[]): void {}\nexport function f() { const keep: (v: unknown) => asserts v is string[] = () => {}; ${XS} keep(xs); xs.join(); }`,
    'xs.join',
    NONE,
  ],
  [
    '(b) a block-scoped const shadows at the call',
    `function keep(v: string[]): void {}\nexport function f() { ${XS} { const keep = (v: unknown): void => {}; keep(xs); } xs.join(); }`,
    'xs.join',
    NONE,
  ],
  [
    '(b) the nearer function decides over an asserting module one',
    `function keep(v: unknown): asserts v is string[] {}\nexport function f() { function keep(v: string[]): void {} ${XS} keep(xs); xs.join(); }`,
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) module function declared after the call',
    `export function f() { ${XS} keep(xs); xs.join(); }\nfunction keep(v: string[]): void {}`,
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) nested function declared after the call',
    inF(`${XS} keep(xs); xs.join(); function keep(v: string[]): void {}`),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) declare function is unknown (no binding in the scope model)',
    inF(`${XS} keep(xs); xs.join();`, 'declare function keep(v: string[]): void;'),
    'xs.join',
    NONE,
  ],
  [
    '(b) declare function asserts refuses',
    inF(`${XS} keep(xs); xs.join();`, 'declare function keep(v: unknown): asserts v is string[];'),
    'xs.join',
    NONE,
  ],
  [
    '(b) an interface beside the function is no value',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void {}\ninterface keep { n: number }',
    ),
    'xs.join',
    ARR('-'),
  ],
  [
    '(b) a class beside the function refuses',
    inF(`${XS} keep(xs); xs.join();`, 'function keep(v: string[]): void {}\nclass keep {}'),
    'xs.join',
    NONE,
  ],
  [
    '(b) an enum beside the function refuses',
    inF(`${XS} keep(xs); xs.join();`, 'function keep(v: string[]): void {}\nenum keep { A }'),
    'xs.join',
    NONE,
  ],
  [
    '(b) a var beside the function refuses',
    inF(`${XS} keep(xs); xs.join();`, 'function keep(v: string[]): void {}\nvar keep: unknown;'),
    'xs.join',
    NONE,
  ],
  [
    '(b) a write of the name refuses',
    inF(
      `${XS} keep(xs); xs.join();`,
      'function keep(v: string[]): void {}\nObject.assign({}, { keep });\n(keep as unknown) = 1;',
    ),
    'xs.join',
    NONE,
  ],
  [
    'closure: passed-over member in a nested arrow',
    inF(`const out: string[][] = []; ${XS} const g = () => { out.push(xs); }; g(); xs.join();`),
    'xs.join',
    ARR('Array#push'),
  ],
  [
    'closure: unknown call in a nested arrow',
    inF(`${XS} const g = () => { keep(xs); }; g(); xs.join();`, "import { keep } from './k';"),
    'xs.join',
    NONE,
  ],
  [
    '(a) Y a local class named Map: listed, ts-path checks the binding',
    inF(
      `const m = new Map<string, string[]>(); ${XS} m.set('k', xs); xs.join();`,
      'class Map<K, V> { set(k: K, v: V): void {} }',
    ),
    'xs.join',
    ARR('Map#set'),
  ],
];

describe('decision 531: round two', () => {
  it.each(ROUND_TWO)('%s', async (_label, source, call, want) => {
    expect(carriers(await extract(source), call)).toBe(want);
  });
});

// Sabotage rows: each kills a mutant the rows above let live.
const SABOTAGE: readonly (readonly [string, string, string, string])[] = [
  // Y read as an imported type with a path step is no built-in (a mutant took the type name as K).
  [
    'Y a path off an imported type is no built-in',
    inF(
      `const { list } = h; ${XS} list.push(xs); xs.join();`,
      "import type { H } from './h';\ndeclare const h: H;",
    ),
    'xs.join',
    NONE,
  ],
  // At C, a nearer `out` is the one called on (a mutant read the outer one from the site).
  [
    'Y shadowed at the guard call',
    inF(
      `const out: string[][] = []; ${XS} function g(thing: any) { const out = thing; out.push(xs); } g(1); xs.join();`,
    ),
    'xs.join',
    NONE,
  ],
  // A site after a guarded one carries only its own members (a mutant kept the set across sites).
  [
    'the next site does not inherit the list',
    inF(
      `const out: string[][] = []; ${XS} const ys: string[] = []; out.push(xs); xs.join(); ys.join();`,
    ),
    'ys.join',
    ARR('-'),
  ],
];

describe('decision 531: sabotage rows', () => {
  it.each(SABOTAGE)('%s', async (_label, source, call, want) => {
    expect(carriers(await extract(source), call)).toBe(want);
  });

  // Sprint 13O remembers each call's answer: another call of the name is another question.
  it('F is asked for at each call, whichever comes first', async () => {
    const module = 'function check(v: unknown): void {}';
    const plain = 'function plain(xs: string[]) { check(xs); xs.join(); }';
    const hidden = 'function hidden(xs: string[], check: any) { check(xs); xs.pop(); }';
    const files = await Promise.all(
      [
        [module, plain, hidden],
        [module, hidden, plain],
      ].map(async (lines) => await extract(`${lines.join('\n')}\n`)),
    );
    expect(files.map((file) => [carriers(file, 'xs.join'), carriers(file, 'xs.pop')])).toEqual([
      [ARR('-'), NONE],
      [ARR('-'), NONE],
    ]);
  });

  // Reading Y for the guard check must not leave Y's member tests on the site (`seen.has` tests seen).
  it('Y read for the check leaves the site without its member tests', async () => {
    const file = await extract(
      inF(
        'const seen = new Set<Box>(); if (seen.has(b)) return; b.run();',
        'interface Box { run(): void }\ndeclare const b: Box;',
      ),
    );
    const site = file.refSites.find((s) => s.kind === 'call' && s.nameParts.join('.') === 'b.run');
    expect([site?.receiverType, site?.receiverTestedBy, site?.receiverGuardCalls]).toEqual([
      'Box',
      undefined,
      ['Set#has'],
    ]);
  });
});
