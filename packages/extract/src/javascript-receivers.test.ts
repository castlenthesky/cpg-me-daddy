// BMO-268 (controller decision 520): the classes a JavaScript variable or class field may hold, through
// createExtractor on real trees: RefSite.receiverType, receiverPath and receiverTypes on the calls made on
// one, and the FIELD VALUES typeMembers lists under the owners `C#=` and `*=`. Every expected value is worked out by hand from decision
// 520b and C-EXTRACT's docs (contract.ts), and from ECMA-262, never from running code:
// - 10.2.2, 13.3.5: `new X(..)` gives an object of the class X; 13.15.2: an assignment's value is its right
//   side's, and `||=`, `??=` and `&&=` store their right side or nothing.
// - 13.14, 13.13: `c ? a : b`, `a || b` and `a ?? b` give the value of one of two expressions.
// - a call on `null` or `undefined` throws (13.3.6.1, 7.3.2), so neither is a class the call may run in.
// - 9.1, 10.2.11, 14.2: a name means what its nearest scope binds, and `var` belongs to the function.
// - 15.7.14: a class's fields are its instance's own; `this` in an arrow function is the method's.
// A row says what the one call `m` of the source may run in: the class, the fields read on the way, or
// `-` when some value it may hold is not one the source names a class for (decision 502: no guess).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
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

async function extract(source: string, path = 'src/a.js'): Promise<ExtractedFile> {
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

const IMPORTS = "import X, { Y } from './x.js';\nimport * as NS from './x.js';\n";

/** An fqn less its file. */
const short = (file: ExtractedFile, text: string): string => text.replace(`\`${file.path}\`/`, '');

/** What each call of `m` carries, in order of place: `X`, `C / f g` with its path, `X | Y`, or `-`. */
function held(file: ExtractedFile): string {
  return file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'm')
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map(({ receiverType, receiverPath, receiverTypes }) => {
      if (receiverType !== undefined && receiverTypes !== undefined) throw new Error('both');
      const types = receiverTypes ?? (receiverType === undefined ? [] : [receiverType]);
      if (receiverTypes !== undefined && receiverTypes.length < 2)
        throw new Error('one of several');
      const path = receiverPath === undefined ? '' : ` / ${receiverPath.join(' ')}`;
      return types.length === 0 ? `-${path}` : types.map((t) => short(file, t)).join(' | ') + path;
    })
    .join(', ');
}

const clean = async (source: string, path?: string): Promise<ExtractedFile> => {
  const file = await extract(source, path);
  if (file.syntaxError !== undefined) throw new Error(`${source}: ${file.syntaxError}`);
  return file;
};

type Row = readonly [what: string, source: string, want: string];

describe('a variable whose every write is `new X()` (520b)', () => {
  it.each<Row>([
    ['const', 'const x = new X(); x.m();', 'X'],
    ['let', 'let x = new X(1, 2); x.m();', 'X'],
    ['var', 'var x = new X; x.m();', 'X'],
    ['one of a list', 'let a = new Y(), x = new X(), b; x.m();', 'X'],
    ['in a function', 'export default function () { const x = new X(); x.m(); }', 'X'],
    ['read in a function inside', 'const x = new X(); const f = () => { g(() => x.m()); };', 'X'],
    ['read before the write, in the text', 'function f() { x.m(); } const x = new X(); f();', 'X'],
    ['assigned later', 'let x; x = new X(); x.m();', 'X'],
    ['assigned in a function', 'let x; function start() { x = new X(); } x.m();', 'X'],
    ['null before and after', 'let x = null; x = new X(); x = undefined; x = void 0; x.m();', 'X'],
    ['the same class twice', 'let x = new X(1); if (c) x = new X(2); x.m();', 'X'],
    ['a class and null by a condition', 'const x = c ? new X() : null; x.m();', 'X'],
    ['made when missing', 'let x; x = x || new X(); x.m();', 'X'],
    ['||=', 'let x; x ||= new X(); x.m();', 'X'],
    ['??=', 'let x = null; x ??= new X(); x.m();', 'X'],
    ['&&=', 'let x = new X(); x &&= new X(); x.m();', 'X'],
    ['a chain, both names', 'let a, x; a = x = new X(); a.m(); x.m();', 'X, X'],
    ['the value of an assignment', 'let x; const y = (x = new X()); y.m();', 'X'],
    ['parentheses', 'const x = (new X()); (x).m();', 'X'],
    ['an optional call', 'let x; x = new X(); x?.m(); x.m?.();', 'X, X'],
    ['another name for it', 'const a = new X(); const x = a; x.m();', 'X'],
    ['var in a block, read outside it', 'function f() { if (c) { var x = new X(); } x.m(); }', 'X'],
    ['var declared twice', 'var x = new X(); var x; x.m();', 'X'],
    // Any file may write its m, so the object has entries (decision 532c).
    ['exported', 'export const x = new X(); x.m();', 'x.='],
    // 13.16: a comma's value is its right side's.
    ['after a comma', 'const x = (f(), new X()); x.m();', 'X'],
    ['after a comma, a comment last', 'const x = (f(), new X() /* one */); x.m();', 'X'],
    ['a for loop makes it', 'for (let x = new X(); c; ) x.m();', 'X'],
    ['no variable: new X().m()', 'new X().m();', 'X'],
    ['no variable, in parentheses', '(new X()).m();', 'X'],
    ['of another scope than the call', 'const x = new X(); function f(X) { x.m(); }', 'X'],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['two writes', 'let x = new X(); if (c) x = new Y(); x.m();', 'X | Y'],
    ['in the order they are read', 'let x; x = new Y(); x = new X(); x.m();', 'Y | X'],
    ['a condition', 'const x = c ? new X() : new Y(); x.m();', 'X | Y'],
    ['??', 'let y = null; y = new X(); const x = y ?? new Y(); x.m();', 'X | Y'],
    ['through another name', 'let a = new X(); a = new Y(); const x = a; x.m();', 'X | Y'],
    ['no variable', '(c ? new X() : new Y()).m();', 'X | Y'],
    ['each once', 'let x = new X(); x = new Y(); x = new X(); x.m();', 'X | Y'],
  ])('several classes: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['a call', 'let x = new X(); x = f(); x.m();', '-'],
    ['a call first', 'let x = f(); x = new X(); x.m();', '-'],
    ['a call, in another function', 'let x = new X(); const g = () => { x = f(); }; x.m();', '-'],
    ['a call on one side', 'const x = c ? new X() : f(); x.m();', '-'],
    ['a call before ||', 'const x = f() || new X(); x.m();', '-'],
    ['a call after ??', 'let x = new X(); x = x ?? f(); x.m();', '-'],
    // 27.7.5.3: an object with a `then` gives what that is called with, any other itself.
    ['await', 'async function f() { const x = await new X(); x.m(); }', '-'],
    ['a && b may be a', 'const x = c && new X(); x.m();', '-'],
    ['||= a call', 'let x = new X(); x ||= f(); x.m();', '-'],
    ['+=', 'let x = new X(); x += 1; x.m();', '-'],
    ['++', 'let x = new X(); x++; x.m();', '-'],
    ['a number', 'let x = 0; x = new X(); x.m();', '-'],
    ['an object literal', 'let x = {}; x = new X(); x.m();', '-'],
    ['what a method gives', 'const x = new X().init(); x.m();', '-'],
    ['await', 'async function f() { const x = await new X(); x.m(); }', '-'],
    ['an array pattern', 'let x = new X(); [x] = f(); x.m();', '-'],
    ['a rest pattern', 'let x = new X(); [...x] = f(); x.m();', '-'],
    ['an object pattern', 'let x = new X(); ({ x } = f()); x.m();', '-'],
    ['a renamed key', 'let x = new X(); ({ a: x } = f()); x.m();', '-'],
    ['a default in a pattern', 'let x = new X(); ({ x = 1 } = f()); x.m();', '-'],
    ['declared by a pattern', 'const { x } = new X(); x.m();', '-'],
    ['a loop over values', 'let x = new X(); for (x of f()) g(); x.m();', '-'],
    ['a static block', 'let x = new X(); class K { static { x = f(); } } x.m();', '-'],
    ['a template string', 'let x = new X(); g(`${(x = f())}`); x.m();', '-'],
    ["a class's extends clause", 'let x = new X(); class K extends (x = f()) {} x.m();', '-'],
    ['a loop that declares it', 'for (const x of f()) x.m();', '-'],
    ['a loop var', 'var x = new X(); for (var x in f()) g(); x.m();', '-'],
    ['a parameter', 'function f(x) { x = new X(); x.m(); }', '-'],
    ['a default parameter', 'function f(x = new X()) { x.m(); }', '-'],
    ['another name for a parameter', 'function f(p) { const x = p; x.m(); }', '-'],
    ['a caught error', 'try { f(); } catch (x) { x.m(); }', '-'],
    ['a caught error, given an X', 'try { f(); } catch (x) { if (c) x = new X(); x.m(); }', '-'],
    ['a && b is not read', 'const a = new X(); const x = a && new X(); x.m();', '-'],
    ['never written', 'let x; x.m();', '-'],
    ['only null', 'let x = null; x.m();', '-'],
    ['no declaration in the file', 'x = new X(); x.m();', '-'],
    ['a function of the name', 'function x() {} x = new X(); x.m();', '-'],
    ['an import', 'Y.m();', '-'],
    ['a value from a cycle', 'let b = new X(), a = b; a.m(); a = f(); b = a; b.m();', '-, -'],
    [
      'a parameter given a name of the file',
      'const a = new X(); let x; function set(a) { x = a; } x.m();',
      '-',
    ],
    [
      'a name of another scope',
      'function f(a) { const x = a; return () => { const a = new X(); x.m(); }; }',
      '-',
    ],
    ['a pattern declares it again', 'var x = new X(); var { x } = f(); x.m();', '-'],
  ])('no guess: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  // Decision 532c: the object has an m of its own, which its entries tell (field-writes.test.ts).
  const OWN = 'f().x.=';
  it.each<Row>([
    ['a method stored on it, let', 'function f() { let x = new X(); x.m = g; x.m(); }', OWN],
    ['a method stored on it later', 'function f() { const x = new X(); x.m(); x.m = g; }', OWN],
    ['stored by its quoted name', "function f() { const x = new X(); x['m'] = g; x.m(); }", OWN],
    ['stored by a computed name', 'function f(k) { const x = new X(); x[k] = g; x.m(); }', OWN],
    [
      'stored through another name',
      'function f() { const x = new X(); const y = x; y.m = g; x.m(); }',
      OWN,
    ],
    [
      'stored, read through another',
      'function f() { const x = new X(); x.m = g; const y = x; y.m(); }',
      OWN,
    ],
    [
      'stored through what await gives',
      'async function f() { const x = new X(); const y = await /* it */ x; y.m = g; x.m(); }',
      OWN,
    ],
    ['copied onto it', 'function f(o) { const x = new X(); Object.assign(x, o); x.m(); }', OWN],
    [
      'defined on it',
      "function f(d) { const x = new X(); Object.defineProperty(x, 'm', d); x.m(); }",
      OWN,
    ],
    [
      'another prototype',
      'function f() { const x = new X(); Object.setPrototypeOf(x, Y.prototype); x.m(); }',
      OWN,
    ],
  ])('not the class alone: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it.each<Row>([
    ['a parameter of the name', 'const x = new X(); function f(x) { x.m(); } x.m();', '-, X'],
    ['a write to the inner one', 'let x = new X(); function f(x) { x = g(); } x.m();', 'X'],
    ['a write to an inner let', 'let x = new X(); { let x = f(); x = g(); } x.m();', 'X'],
    ['each its own', 'let x = new X(); { let x = new Y(); x.m(); } x.m();', 'Y, X'],
    [
      'two functions',
      'function f() { let x = new X(); x.m(); } function g() { let x = new Y(); x.m(); }',
      'X, Y',
    ],
    ['a caught error of the name', 'let x = new X(); try { f(); } catch (x) { x.m(); }', '-'],
    ['a named function expression', 'let x = new X(); f(function x() { x.m(); });', '-'],
    ['a class of the name', 'let x = new X(); { class x {} x.m(); }', '-'],
    ['another property stored on it', 'function f() { const x = new X(); x.n = g; x.m(); }', 'X'],
    ["an arrow function's one parameter", 'const x = new X(); g(x => x.m());', '-'],
    ['a pattern parameter', 'const x = new X(); g(({ x }) => x.m());', '-'],
    [
      'a pattern in a function',
      'const x = new X(); function f(o) { const { x } = o; x.m(); }',
      '-',
    ],
    ['a loop of its own', 'const x = new X(); for (const x of f()) x.m(); x.m();', '-, X'],
    ["a method's parameter", 'const x = new X(); class K { set(x) { x.m(); } }', '-'],
    ['a parameter and a var', 'function f(x) { if (c) { var x = new X(); } x.m(); }', '-'],
    ['the key of a pattern', 'const x = new X(); let y; ({ [x]: y } = f()); x.m();', 'X'],
    [
      'another property copied onto it',
      'function f() { const x = new X(); Object.assign(x, { n: 1 }); x.m(); }',
      'X',
    ],
  ])('the nearest binding: %s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });

  it('a file that calls eval or has a with may write any variable', async () => {
    const own = 'class X { m() {} }\nlet x = new X();\n';
    expect([
      held(await clean(`${own}x.m();`)),
      held(await clean(`${own}eval(code); x.m();`)),
      held(await clean(`${own}with (o) { x = f(); } x.m();`)),
      held(await clean(`${own}o.eval(code); x.m();`)),
      held(await clean(`${own}eval(code); new X().m();`)),
    ]).toEqual(['X', '-', '-', 'X', '-']);
  });

  it('a damaged tree says nothing about the rest', async () => {
    const file = await extract(`${IMPORTS}const x = new X(); x.m();\nconst = = ;\n`);
    expect(file.syntaxError).toBeDefined();
    expect(held(file)).toBe('-');
  });

  it('every JavaScript extension, and no TypeScript file', async () => {
    const source = `${IMPORTS}let x = new X(); if (c) x = new Y(); x.m();`;
    const paths = ['src/a.jsx', 'src/a.mjs', 'src/a.cjs', 'src/a.ts', 'src/a.tsx'];
    const got = await Promise.all(paths.map(async (path) => held(await clean(source, path))));
    // TypeScript reads the declared type: the first `new` (BMO-229 R1a).
    expect(got).toEqual(['X | Y', 'X | Y', 'X | Y', 'X', 'X']);
  });
});

describe('the class `new X()` names', () => {
  it.each<Row>([
    ['a class of the module', 'class K {} const x = new K(); x.m();', 'K'],
    ['a class declared after', 'const f = () => { const x = new K(); x.m(); }; class K {}', 'K'],
    ['a class that extends', 'class K extends X {} const x = new K(); x.m();', 'K'],
    ['in its own body', 'class K { static make() { const x = new K(); x.m(); } }', 'K'],
    ['a member of a namespace import', 'const x = new NS.Y(); x.m();', 'NS.Y'],
    ['a required name', "const R = require('./r'); const x = new R(); x.m();", 'R'],
    [
      'a member of a required module',
      "const r = require('./r'); const x = new r.K(); x.m();",
      'r.K',
    ],
    ['a constructor function', 'function K() {} const x = new K(); x.m();', 'K'],
    ['a built-in', 'const x = new Map(); x.m();', 'Map'],
    [
      'a class in a function: its SYMBOL',
      'function f() { class K {} const x = new K(); x.m(); }',
      'f().K#',
    ],
    ['a class in a block', 'function f() { { class K {} const x = new K(); x.m(); } }', 'f().K#'],
    [
      'the nearest of two',
      'class K {} function f() { class K {} const x = new K(); x.m(); }',
      'f().K#',
    ],
    [
      'a class in a function that extends',
      'function f() { class K extends X {} const x = new K(); x.m(); }',
      '-',
    ],
    ['a parameter', 'function f(X) { const x = new X(); x.m(); }', '-'],
    [
      'a class expression in a function',
      'function f() { const K = class {}; const x = new K(); x.m(); }',
      '-',
    ],
    ['a member of a parameter', 'function f(o) { const x = new o.K(); x.m(); }', '-'],
    ['a longer path', 'const x = new NS.a.K(); x.m();', '-'],
    ['a member of a class', 'function f() { class K {} const x = new K.Y(); x.m(); }', '-'],
    ['an index', "const x = new NS['Y'](); x.m();", '-'],
    ['what a call gives', 'const x = new (f())(); x.m();', '-'],
    [
      'an import given another value',
      "let R = require('./r'); if (c) R = g(); const x = new R(); x.m();",
      '-',
    ],
    ['a class given another value', 'class K { m() {} } K = g(K); const x = new K(); x.m();', '-'],
    ['one in a function', 'function f() { class K {} K = g(K); const x = new K(); x.m(); }', '-'],
    ['a default beside a new value', 'let y; ({ y = X } = f()); const x = new X(); x.m();', 'X'],
    [
      'a name another scope gives a value',
      'function f() { let X; X = g(); } const x = new X(); x.m();',
      'X',
    ],
    ['shadowed by a const', 'function f() { const X = g(); const x = new X(); x.m(); }', '-'],
    ['shadowed by a pattern', 'function f() { const { X } = g(); const x = new X(); x.m(); }', '-'],
    ['a namespace shadowed', 'function f(NS) { const x = new NS.Y(); x.m(); }', '-'],
    [
      'a class in a block of the module',
      'class K {} { class K {} const x = new K(); x.m(); }',
      '-',
    ],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });
});

/**
 * The FIELD VALUES of the class: `<name>: <type>[ certain][ settled]`, with `?` for a value the source
 * does not tell and `null` for a field only given null or undefined.
 */
const fields = (file: ExtractedFile, owner = 'C'): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => short(file, m.typeFqn) === `${owner}#=`)
    .map((m) => {
      if (m.kind !== 'property' || m.static || m.fqn !== undefined) throw new Error(m.name);
      const type =
        m.type === undefined
          ? m.nullable === true
            ? 'null'
            : '?'
          : [short(file, m.type), ...(m.path ?? [])].join('.');
      return `${m.name}: ${type}${m.certain === true ? ' certain' : ''}${m.settled === true ? ' settled' : ''}`;
    });
/** The names under `*=`. */
const elsewhere = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? []).filter((m) => m.typeFqn === '*=').map((m) => m.name);

// CERTAIN and SETTLED are decision 516's (TypeMember): a field definition and a constructor's own
// statements run before any method can; a value only such a write stores is settled.
const MADE = 'f: X certain settled';
describe('FIELD VALUES: what a class writes to its fields', () => {
  it.each<readonly [string, string, readonly string[]]>([
    ['written in the constructor', 'constructor() { this.f = new X(); }', [MADE]],
    ['in a branch of the constructor', 'constructor(a) { if (a) this.f = new X(); }', ['f: X']],
    ['written in a method', 'go() { this.f = new X(); }', ['f: X']],
    ['declared with a value', 'f = new X();', [MADE]],
    ['a private one', '#f = new X();', ['#f: X certain settled']],
    ['declared, then written', 'f; constructor() { this.f = new X(); }', [MADE]],
    ['declared, written in a method', 'f; go() { this.f = new X(); }', ['f: X certain']],
    ['a name in quotes', "'f' = new X();", [MADE]],
    [
      'set to null too',
      'f = null; go() { this.f = new X(); } stop() { this.f = null; }',
      ['f: X certain'],
    ],
    ['made when missing', 'go() { this.f ||= new X(); }', ['f: X']],
    [
      'in a method, then in the constructor',
      'go() { this.f = new X(); } constructor() { this.f = new X(); }',
      ['f: X certain'],
    ],
    [
      'two classes: an entry each',
      'f = new X(); go() { this.f = new Y(); }',
      [MADE, 'f: Y certain'],
    ],
    ['two, not declared', 'a() { this.f = new X(); } b() { this.f = new Y(); }', ['f: X', 'f: Y']],
    ['in an arrow function', 'go() { g(() => { this.f = new X(); }); }', ['f: X']],
    ['a namespace member', 'f = new NS.Y();', ['f: NS.Y certain settled']],
    ['through a variable', 'go() { const x = new X(); this.f = x; }', ['f: X']],
    ['a parameter too', 'f = new X(); set(v) { this.f = v; }', [MADE, 'f: ? certain']],
    // The first place of C's own constructor (decision 530b).
    ['a parameter', 'constructor(v) { this.f = v; }', ['f: C#.(0) certain settled']],
    ['a parameter of a method', 'go(v) { this.f = v; }', ['f: ?']],
    [
      'a parameter written again',
      'constructor(v) { v = g(); this.f = v; }',
      ['f: ? certain settled'],
    ],
    ['an object literal', 'f = new X(); go() { this.f = { m() {} }; }', [MADE, 'f: ? certain']],
    ['a pattern', 'f = new X(); go() { ({ f: this.f } = g()); }', [MADE, 'f: ? certain']],
    ['++', 'f = new X(); go() { this.f++; }', [MADE, 'f: ? certain']],
    ['a quoted key', "f = new X(); go() { this['f'] = g(); }", [MADE, 'f: ? certain']],
    // What `this.g` holds (TypeMember `path`, decision 528b).
    ['another field', 'f = new X(); go() { this.f = this.g; }', [MADE, 'f: C.g certain']],
    ['a class the file gives a value', 'f = new Z(); go() { Z = g(); }', ['f: ? certain settled']],
    ['never written', 'f;', ['f: null certain settled']],
    ['only null', 'stop() { this.f = null; }', ['f: null']],
    ['any name', 'f = new X(); go(k) { this[k] = g(); }', [MADE, '*: ?']],
    [
      'an object copied onto this',
      'f = new X(); go(o) { Object.assign(this, o); }',
      [MADE, '*: ?'],
    ],
    [
      'a literal copied onto this',
      'go() { Object.assign(this, { f: new X(), g }); }',
      ['f: X', 'g: ?'],
    ],
    ['a spread copied onto this', 'go(o) { Object.assign(this, { ...o }); }', ['*: ?']],
    ['a property defined on this', "go(d) { Object.defineProperty(this, 'f', d); }", ['f: ?']],
    ['static', 'static f = new X();', []],
    [
      "a static method writes the class's own",
      'f = new X(); static go() { this.f = g(); }',
      [MADE],
    ],
    [
      'a class expression writes its own',
      'f = new X(); go() { return class { h() { this.f = g(); } }; }',
      [MADE],
    ],
    [
      'a private name on another object of the class',
      '#f = new X(); static of(v) { const c = new C(); c.#f = v; return c; }',
      ['#f: X certain settled', '#f: ? certain'],
    ],
  ])('%s', async (_what, body, want) => {
    const file = await clean(`${IMPORTS}let Z = class {};\nexport class C { ${body} }`);
    expect(fields(file)).toEqual(want);
    expect(elsewhere(file)).toEqual([]);
  });

  it('three classes keep their own, two of them in a function, where one extends the other', async () => {
    const file = await clean(
      `${IMPORTS}class C { f = new X(); }\nfunction k() { class D { f = new Y(); } class E { f = new D(); } class F extends D { f = new X(); } }`,
    );
    expect([fields(file), ...['k().D', 'k().E', 'k().F'].map((o) => fields(file, o))]).toEqual([
      [MADE],
      ['f: Y certain settled'],
      ['f: k().D# certain settled'],
      [MADE],
    ]);
  });

  it('a file that calls eval, has a with, or is damaged may write any field of its classes', async () => {
    const own = `${IMPORTS}export class C { f = new X(); }\n`;
    expect([
      fields(await clean(`${own}eval(code);`)),
      fields(await clean(`${own}with (o) { g(); }`)),
      fields(await extract(`${own}const = = ;\n`)),
    ]).toEqual([['*: ?'], ['*: ?'], ['*: ?']]);
  });

  it('a TypeScript file lists none', async () => {
    const file = await clean(`${IMPORTS}export class C { f = new X(); }\n`, 'src/a.ts');
    expect((file.typeMembers ?? []).filter((m) => m.typeFqn.endsWith('='))).toEqual([]);
  });
});

describe('the names written on another object: `*=`', () => {
  it.each<readonly [string, string, readonly string[]]>([
    ['a parameter', 'const set = (c, v) => { c.f = v; };', ['f']],
    ['a literal', 'const set = (c) => { c.f = { m() {} }; c.e = []; };', ['e', 'f']],
    ['an object of a class', 'const c = new X(); c.f = new Y();', ['f']],
    ['a quoted key', "const set = (c, v) => { c['f'] = v; };", ['f']],
    ['a pattern', 'const set = (c, v) => { [c.f] = v; };', ['f']],
    ['??=', 'const set = (c, v) => { c.f ??= v; };', ['f']],
    // `d.f`: f of what a field d of some object holds (decision 532).
    ['a property of a property', 'const set = (c, v) => { c.d.f = v; };', ['d.f', 'f']],
    ['the this of a function', 'function set(v) { this.f = v; }', ['f']],
    // BMO-269 (decision 522): a write through `self` is a write on `this`, which the class's own list has.
    ['this under another name', 'class K { go(v) { const self = this; self.f = v; } }', []],
    ['copied', 'const set = (c, v) => { Object.assign(c, { f: v, e: 1 }); };', ['e', 'f']],
    ['a variable that may hold another', 'let o = {}; o = g(); o.f = 1;', ['f']],
    ['null', 'const drop = (c) => { c.f = null; };', []],
    ['an object literal of the file', 'const o = {}; o.f = 1; o[k] = 2; o.e = g();', []],
    ["a class's own", 'class K {} K.f = 1;', []],
    ['a global', 'process.f = 1;', []],
    ['a name it does not tell', 'const set = (c, k, v) => { c[k] = v; };', []],
  ])('%s', async (_what, source, want) => {
    expect(elsewhere(await clean(IMPORTS + source))).toEqual(want);
  });

  it('not what a CommonJS file exports', async () => {
    const file = await clean('exports.f = g(); module.exports.e = g(); module.exports = { d: 1 };');
    expect(elsewhere(file)).toEqual([]);
  });
});

describe('a call on a class field', () => {
  const C = 'class C { constructor() { this.f = new X(); } ';
  it.each<Row>([
    ['this.f.m()', `${C} go() { this.f.m(); } }`, 'C / f'],
    ['in an arrow function', `${C} go() { g(() => this.f.m()); } }`, 'C / f'],
    ['in the constructor', 'class C { constructor() { this.f = new X(); this.f.m(); } }', 'C / f'],
    ['in an accessor', `${C} get v() { return this.f.m(); } }`, 'C / f'],
    ['in a field', `${C} v = () => this.f.m(); }`, 'C / f'],
    ['a private field', 'class C { #f = new X(); go() { this.#f.m(); } }', 'C / #f'],
    ['an optional step', `${C} go() { this.f?.m(); } }`, 'C / f'],
    ['two steps', `${C} go() { this.a.b.m(); } }`, 'C / a b'],
    ['of a variable', `${C} } const c = new C(); c.f.m();`, 'C / f'],
    ['of an import', 'const c = new X(); c.f.m();', 'X / f'],
    ['of a new object', 'new X().f.m();', 'X / f'],
    ['held by a variable', `${C} go() { const x = this.f; x.m(); } }`, 'C / f'],
    ['in a class in a function', 'function k() { class C { go() { this.f.m(); } } }', 'k().C# / f'],
    ['in a function of its own', `${C} go() { g(function () { this.f.m(); }); } }`, '-'],
    ['in a static method', `${C} static go() { this.f.m(); } }`, '-'],
    ['in an object of the method', `${C} go() { return { h() { this.f.m(); } }; } }`, '-'],
    [
      'in the class of a method',
      `${C} go() { class D { h() { this.f.m(); } } } }`,
      'C#go().D# / f',
    ],
    ['a field or an object', `${C} go() { const x = c ? this.f : new Y(); x.m(); } }`, '-'],
    ['one of two fields', `${C} go() { const x = c ? this.f : this.g; x.m(); } }`, '-'],
    ['a field or its own object', `${C} go() { const x = c ? this.f : new C(); x.m(); } }`, '-'],
    [
      // BMO-269 (decision 522): the call is `this.m()`, which rule 5a answers, not a variable's.
      'this under another name',
      `${C} go() { const self = this; g(function () { self.m(); }); } }`,
      '-',
    ],
    ['a field of it', `${C} go() { const self = this; self.f.m(); } }`, 'C / f'],
    ['the same field twice', `${C} go() { let x = this.f; x = this.f; x.m(); } }`, 'C / f'],
    [
      'in a class in a function that extends',
      'function k() { class C extends X { f = new Y(); go() { this.f.m(); } } }',
      '-',
    ],
    ['of one of two classes', 'const c = d ? new X() : new Y(); c.f.m();', '-'],
    ['an index', "const c = new X(); c['f'].m();", '-'],
    ['of a parameter', 'function g(c) { c.f.m(); }', '-'],
    // What is written on the field's object its entries tell (decision 532c; field-writes.test.ts).
    [
      'of an object it was stored on',
      'function g() { const c = new X(); c.f = h; c.f.m(); }',
      'g().c.= / f',
    ],
    ['with m stored on it', `${C} go() { this.f.m = g; this.f.m(); } }`, 'C / f'],
    [
      'with m stored on it through another name for this',
      `${C} go() { const self = this; self.f.m = g; this.f.m(); } }`,
      'C / f',
    ],
    [
      'with m stored on it, called through another name for this',
      `${C} go() { const self = this; this.f.m = g; self.f.m(); } }`,
      'C / f',
    ],
    ['with a computed name stored on it', `${C} go(k) { this.f[k] = g; this.f.m(); } }`, 'C / f'],
  ])('%s', async (_what, source, want) => {
    expect(held(await clean(IMPORTS + source))).toBe(want);
  });
});

describe('beside the other receiver rules', () => {
  it('a method of the class, an inherited one, and a function stored on the object keep their own', async () => {
    const file = await clean(
      [
        IMPORTS,
        'class K extends X { n() {} go() { this.n(); this.m(); } }',
        'const x = new X();',
        'x.m = () => {};',
        'x.m();',
        'class P { constructor() { this.m = () => {}; } }',
        'const p = new P();',
        'p.m();',
      ].join('\n'),
    );
    const of = (name: string): string[] =>
      file.refSites
        .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === name)
        .map((s) =>
          [s.thisMethod, s.receiverObject, s.receiverType, s.receiverTypes?.join()]
            .map((part) => (part === undefined ? '-' : short(file, part)))
            .join(' '),
        );
    expect([of('n'), of('m')]).toEqual([['K#n(). - K -'], ['- - K -', '- x. - -', '- P# - -']]);
  });
});

// Post-implementation: one owner for one name of one class, however many calls ask.
it('two calls of one name in a class that gives its `this` away share one owner (13Q2)', async () => {
  const file = await clean(
    [
      'function other() {}',
      'function set(z) { z.m = other; z.n = other; }',
      'class X { m() {} n() {} go() { set(this); } run() { this.m(); this.m(); this.n(); } }',
    ].join('\n'),
  );
  const owners = file.refSites
    .filter(({ kind, nameParts }) => kind === 'call' && nameParts[0] === 'this')
    .map(({ receiverType = '-' }) => short(file, receiverType));
  expect(owners).toEqual(['this.=', 'this.=', '`this~1`.=']);
});
