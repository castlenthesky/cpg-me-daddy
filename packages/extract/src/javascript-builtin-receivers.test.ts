// Controller decision 545 (builtin-chains D7): a JavaScript variable that only ever holds literals of one
// built-in. A `call` site `e.N()` (`?.` alike), e a variable, no receiverObject and no thisMethod, carries
// receiverBuiltin K when every value decision 520's write collection finds for e is a literal of the one
// built-in K (array Array, regex RegExp, string or template String, number Number or BigInt, true/false
// Boolean), null, undefined and void 0 set aside, and at least one is such a literal. Not when a write the
// collection cannot read is among them, when the file writes N (or a computed member) on e itself, or when
// e is a parameter. No receiverPath; `new K(..)` is not read. Expected values: decision 545's text in
// 05-contracts.yaml and decision 520's write rules (javascript-receivers.ts header), never running code.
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

async function extract(source: string, path = 'src/use.js'): Promise<ExtractedFile> {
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
  const types = site.receiverTypes?.join(',') ?? '-';
  const path = site.receiverPath?.join('.') ?? '-';
  return `builtin=${site.receiverBuiltin ?? '-'} type=${site.receiverType ?? '-'} types=${types} path=${path}`;
}

const B = (k: string): string => `builtin=${k} type=- types=- path=-`;
const NONE = B('-');

// label :: source :: call (name parts) :: carriers
const SITE_ROWS: readonly (readonly [string, string, string, string])[] = [
  ['const array', 'const xs = []; xs.push(1);', 'xs.push', B('Array')],
  ['let array reassigned an array', 'let xs = []; xs = [1]; xs.push(2);', 'xs.push', B('Array')],
  [
    'declared without a value, then an array',
    'let xs; xs = []; xs.push(1);',
    'xs.push',
    B('Array'),
  ],
  ['null set aside', 'let xs = null; xs = []; xs.push(1);', 'xs.push', B('Array')],
  ['undefined set aside', 'let xs = undefined; xs = []; xs.push(1);', 'xs.push', B('Array')],
  ['void 0 set aside', 'let xs = void 0; xs = []; xs.push(1);', 'xs.push', B('Array')],
  ['only null: no literal', 'let xs = null; xs.push(1);', 'xs.push', NONE],
  ['regex', "const re = /a/g; re.test('a');", 're.test', B('RegExp')],
  ['string', "const s = ' a '; s.trim();", 's.trim', B('String')],
  [
    'template with a substitution',
    'const n = 1; const t = `a${n}`; t.trim();',
    't.trim',
    B('String'),
  ],
  ['string then template', "let s = 'a'; s = `b`; s.trim();", 's.trim', B('String')],
  ['number', 'const n = 1.5; n.toFixed(1);', 'n.toFixed', B('Number')],
  ['bigint', 'const b = 10n; b.toString();', 'b.toString', B('BigInt')],
  ['boolean', 'let f = true; f = false; f.valueOf();', 'f.valueOf', B('Boolean')],
  ['number then bigint: two built-ins', 'let n = 1; n = 2n; n.toString();', 'n.toString', NONE],
  ['array then string', "let xs = []; xs = 'a'; xs.slice(1);", 'xs.slice', NONE],
  [
    'both sides of ? : arrays',
    'const c = Math.random() > 0.5; const xs = c ? [1] : []; xs.push(1);',
    'xs.push',
    B('Array'),
  ],
  [
    '? : array and string',
    "const c = Math.random() > 0.5; const xs = c ? [] : 'a'; xs.slice(1);",
    'xs.slice',
    NONE,
  ],
  ['|| with an unknown side', 'const xs = globalThis.list || []; xs.push(1);', 'xs.push', NONE],
  ['?? with null and an array', 'const xs = null ?? []; xs.push(1);', 'xs.push', B('Array')],
  ['chained assignment', 'let a; let xs; xs = a = []; xs.push(1);', 'xs.push', B('Array')],
  [
    'an alias of an array variable',
    'const xs = []; const ys = xs; ys.push(1);',
    'ys.push',
    B('Array'),
  ],
  ['hoisted var used before its write', 'xs.push(1); var xs = [];', 'xs.push', B('Array')],
  [
    'the call written in a nested function',
    'const xs = []; function f() { xs.push(1); } f();',
    'xs.push',
    B('Array'),
  ],
  ['optional call', 'const xs = []; xs?.push(1);', 'xs.push', B('Array')],
  ['.mjs file', 'const xs = []; xs.push(1); export {};', 'xs.push', B('Array')],
  // Writes decision 520 cannot read.
  ['+= is unreadable', "let s = 'a'; s += 'b'; s.trim();", 's.trim', NONE],
  ['++ is unreadable', 'let n = 1; n++; n.toFixed(1);', 'n.toFixed', NONE],
  ['destructuring write is unreadable', 'let xs = []; [xs] = [[1]]; xs.push(1);', 'xs.push', NONE],
  [
    'for-of variable is unreadable',
    'let xs = []; for (xs of [[1]]) {} xs.push(1);',
    'xs.push',
    NONE,
  ],
  ['a call result is unknown', 'let xs = []; xs = globalThis.make(); xs.push(1);', 'xs.push', NONE],
  [
    'a function value beside an array',
    'let xs = []; xs = function () {}; xs.push(1);',
    'xs.push',
    NONE,
  ],
  [
    'new Array stays decision 520s receiverType (545 reads no new)',
    'const xs = new Array(); xs.push(1);',
    'xs.push',
    'builtin=- type=Array types=- path=-',
  ],
  // Members written on e.
  ['N written on e refuses', 'const xs = []; xs.push = () => 0; xs.push(1);', 'xs.push', NONE],
  [
    'a computed member written on e refuses',
    'let k; const xs = []; xs[k] = 1; xs.push(1);',
    'xs.push',
    NONE,
  ],
  // 13.3.3: the key of `xs[0]` is '0', which is no name that a call `xs.push` reads.
  [
    'an element written on e does not refuse',
    'const xs = []; xs[0] = 1; xs.push(1);',
    'xs.push',
    'builtin=Array type=- types=- path=-',
  ],
  [
    'another name written on e does not refuse',
    'const xs = []; xs.tag = 1; xs.push(1);',
    'xs.push',
    B('Array'),
  ],
  [
    'N written through an alias refuses',
    'const xs = []; const ys = xs; ys.push = () => 0; xs.push(1);',
    'xs.push',
    NONE,
  ],
  // Not a variable of the file's writes.
  ['parameter with an array default', 'function f(xs = []) { xs.push(1); } f();', 'xs.push', NONE],
  ['catch variable', 'try { f(); } catch (xs) { xs.push(1); }', 'xs.push', NONE],
  [
    'a member receiver stays decision 528s object field',
    'const o = { xs: [] }; o.xs.push(1);',
    'o.xs.push',
    'builtin=- type=`src/use.js`/o. types=- path=xs',
  ],
  [
    'no receiverPath through a built-in',
    'const xs = []; xs.length.toFixed(1);',
    'xs.length.toFixed',
    NONE,
  ],
  ['an undeclared name', 'xs.push(1);', 'xs.push', NONE],
  // A file decision 520 does not read.
  ['eval in the file', "eval('1'); const xs = []; xs.push(1);", 'xs.push', NONE],
  // A class instance is still decision 520's receiverType.
  [
    'a class instance keeps receiverType',
    'class C { m() {} } const c = new C(); c.m();',
    'c.m',
    'builtin=- type=C types=- path=-',
  ],
  [
    'an array and a class instance',
    'class C { m() {} } let v = []; v = new C(); v.m();',
    'v.m',
    NONE,
  ],
];

describe('decision 545: JavaScript receivers that only hold literals of one built-in', () => {
  it.each(SITE_ROWS)('%s', async (label, source, call, want) => {
    const path = label === '.mjs file' ? 'src/use.mjs' : 'src/use.js';
    expect(carriers(await extract(source, path), call)).toBe(want);
  });

  it('a TypeScript file is not read by this rule (its declarations decide)', async () => {
    const file = await extract('let xs: any = []; xs.push(1);', 'src/use.ts');
    expect(carriers(file, 'xs.push')).toBe(NONE);
  });
});

// Round two (test review): each row names the wrong reading it rules out.
const ROUND_TWO: readonly (readonly [string, string, string, string])[] = [
  ['||= writes an array', 'let xs; xs ||= []; xs.push(1);', 'xs.push', B('Array')],
  ['??= writes a string', "let xs = []; xs ??= 'a'; xs.slice(1);", 'xs.slice', NONE],
  ['&&= writes an unknown', 'let xs = []; xs &&= globalThis.f(); xs.push(1);', 'xs.push', NONE],
  [
    'a parameter reassigned an array',
    'function f(xs) { xs = []; xs.push(1); } f();',
    'xs.push',
    NONE,
  ],
  [
    'an arrow parameter reassigned an array',
    'const f = (xs) => { xs = []; xs.push(1); }; f();',
    'xs.push',
    NONE,
  ],
  [
    'a parameter shadowing an outer array',
    'const xs = []; function f(xs) { xs.push(1); } f(1);',
    'xs.push',
    NONE,
  ],
  [
    'a write in a nested function',
    "let xs = []; function f() { xs = 'a'; } f(); xs.push(1);",
    'xs.push',
    NONE,
  ],
  [
    'a same-named let in another function',
    "const xs = []; function g() { let xs = 'a'; return xs; } g(); xs.push(1);",
    'xs.push',
    B('Array'),
  ],
  [
    'an inner block let holding an array',
    'const xs = 1; { let xs = []; xs.push(1); }',
    'xs.push',
    B('Array'),
  ],
  [
    'an inner block let shadowing an outer array',
    'const xs = []; { let xs = 1; xs.toFixed(1); }',
    'xs.toFixed',
    B('Number'),
  ],
  [
    'an inner let leaves the outer array',
    "let xs = []; { let xs = 'a'; xs.trim(); } xs.push(1);",
    'xs.push',
    B('Array'),
  ],
  ['-1 is no literal', 'const n = -1; n.toFixed(1);', 'n.toFixed', NONE],
  ["+'1' is no literal", "const n = +'1'; n.toFixed(1);", 'n.toFixed', NONE],
  ['!0 is no literal', 'const b = !0; b.valueOf();', 'b.valueOf', NONE],
  [
    'a computed write with a variable key',
    "const xs = []; const k = 'push'; xs[k] = 1; xs.push(1);",
    'xs.push',
    NONE,
  ],
  [
    'a string subscript naming N',
    "const xs = []; xs['push'] = () => 0; xs.push(1);",
    'xs.push',
    NONE,
  ],
  [
    'a computed write through an alias',
    'const xs = []; const ys = xs; const k = 0; ys[k] = 1; xs.push(1);',
    'xs.push',
    NONE,
  ],
  ['&& is no value form', 'const xs = globalThis.ok && []; xs.push(1);', 'xs.push', NONE],
  [
    '|| with both sides readable',
    'const ys = []; const xs = ys || []; xs.push(1);',
    'xs.push',
    B('Array'),
  ],
  [
    'Object.defineProperty writes N',
    "const xs = []; Object.defineProperty(xs, 'push', { value: 1 }); xs.push(1);",
    'xs.push',
    NONE,
  ],
  [
    'Object.assign of an unknown writes every name',
    'const xs = []; Object.assign(xs, globalThis.v); xs.push(1);',
    'xs.push',
    NONE,
  ],
  [
    'Object.assign of another name',
    'const xs = []; Object.assign(xs, { tag: 1 }); xs.push(1);',
    'xs.push',
    B('Array'),
  ],
  ['declared, never written', 'let xs; xs.push(1);', 'xs.push', NONE],
  ['null then undefined', 'let xs = null; xs = undefined; xs.push(1);', 'xs.push', NONE],
  ['an object literal beside an array', 'let xs = []; xs = {}; xs.push(1);', 'xs.push', NONE],
  [
    'new Array beside an array literal',
    'let xs = []; xs = new Array(); xs.push(1);',
    'xs.push',
    NONE,
  ],
  [
    'this.f stays decision 409s path reading (545 reads variables only)',
    'class C { constructor() { this.xs = []; } m() { this.xs.push(1); } }',
    'this.xs.push',
    'builtin=- type=C types=- path=xs',
  ],
  [
    'a tagged template is no literal',
    'const tag = (s) => s; const t = tag`a`; t.trim();',
    't.trim',
    NONE,
  ],
  ['a template without substitutions', 'const t = `a`; t.trim();', 't.trim', B('String')],
  ['a parenthesised literal', 'const xs = ([]); xs.push(1);', 'xs.push', B('Array')],
  [
    'parenthesised literals of two built-ins',
    "let xs = ([]); xs = ('a'); xs.slice(1);",
    'xs.slice',
    NONE,
  ],
  [
    'a with statement in the file',
    'with (globalThis) {} const xs = []; xs.push(1);',
    'xs.push',
    NONE,
  ],
];

describe('decision 545: round two', () => {
  it.each(ROUND_TWO)('%s', async (_label, source, call, want) => {
    expect(carriers(await extract(source), call)).toBe(want);
  });

  it.each(['src/use.jsx', 'src/use.cjs'])('%s reads the same', async (path) => {
    expect(carriers(await extract('const xs = []; xs.push(1);', path), 'xs.push')).toBe(B('Array'));
  });
});

// Sabotage row: a variable holding a member of a literal-held variable is no literal of that built-in
// (a mutant answered String for `n`, which holds `s.length`, a number).
describe('decision 545: sabotage rows', () => {
  it('a member read off a literal-held variable', async () => {
    const file = await extract("const s = 'ab'; const n = s.length; n.toFixed(1);");
    expect(carriers(file, 'n.toFixed')).toBe(NONE);
  });
});
