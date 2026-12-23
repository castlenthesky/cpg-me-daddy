// BMO-273 (controller decision 532): what a JavaScript file writes on the object a variable or a field holds,
// through createExtractor on real trees: the INSTANCES and the WRITES THROUGH A FIELD of ExtractedFile.typeMembers,
// the `open` mark of a `this`, and the SYMBOLs of the functions written there. Every expected entry is worked
// out by hand from javascript-receivers.ts's header, contract.ts and ECMA-262, never from running code:
// - 13.3.5.1: each `new X()` makes another object; 13.15.2: `y = x` gives y the same one;
// - 10.1.9.2: `x.m = f` makes m a property of the object itself, 10.1.8.1 which is read before the class's;
// - 20.1.2.1: `Object.assign(x, o)` writes o's properties on x, and gives x;
// - 13.5.1.2: `delete x.m` takes the property away;
// - 15.7.14: `this` in a method is an object of the class, or of one that extends it.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, TypeMember } from './contract';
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

const GIVEN = "import { X, Y, imported } from './x.js';\nfunction g() {}\n";

async function extract(code: string): Promise<ExtractedFile> {
  const path = 'a.js';
  if (!isWorkspacePath(path)) throw new Error(path);
  const source = `${GIVEN}${code}\n`;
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
    if (out.file.syntaxError !== undefined) throw new Error(`${code}: ${out.file.syntaxError}`);
    return out.file;
  } finally {
    parsed.handle.release();
  }
}

const short = (text: string): string => text.replace('`a.js`/', '');

/** `g().` a function, `X` an object of X, `this C / f` the field f of some `this` of C, `?` untold; its marks. */
const valueOf = (m: TypeMember): string => {
  const path = m.path === undefined ? '' : ` / ${m.path.join(' ')}`;
  const type = m.type === undefined ? undefined : short(m.type) + path;
  const value = m.fqn === undefined ? (type ?? (m.nullable ? 'null' : '?')) : short(m.fqn);
  const marks = [m.named && 'named', m.certain && 'certain', m.settled && 'settled'].filter(
    Boolean,
  );
  return [m.open ? `this ${value}` : value, ...marks].join(' ');
};
/** The entries of each owner that ends `=`, as `owner name: value`; `on` picks the owners and the names. */
const listed = (file: ExtractedFile, on: RegExp): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.typeFqn.endsWith('=') || /\w(?:\.|\(\))/.test(m.name))
    // The names alone under `*=` are decision 520's.
    .filter((m) => m.typeFqn !== '*=' || m.name.includes('.'))
    .map((m) => `${short(m.typeFqn)} ${m.name}: ${valueOf(m)}`)
    .filter((text) => on.test(text));
/** What the calls of `m` carry. */
const held = (file: ExtractedFile): string =>
  file.refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'm')
    .map(({ receiverType, receiverTypes, receiverPath, receiverOpen }) => {
      const types = (receiverTypes ?? [receiverType ?? '-']).map(short).join(' | ');
      const path = receiverPath === undefined ? '' : ` / ${receiverPath.join(' ')}`;
      return `${receiverOpen ? 'this ' : ''}${types}${path}`;
    })
    .join(', ');

type Row = readonly [what: string, code: string, want: readonly string[]];
/** The entries of the INSTANCE named x in the function f. */
const X = /^f\(\)\.x\.= /;
const MADE = 'f().x.= : X settled';

describe('INSTANCES: the names written on what one `new X()` made (532c)', () => {
  it.each<Row>([
    ['a function of the file', 'x.m = g; x.m();', [MADE, 'f().x.= m: g(). certain']],
    ['a function written there', 'x.m = () => {}; x.m();', [MADE, 'f().x.= m: f().x.m(). certain']],
    ['an import', 'x.m = imported; x.m();', [MADE, 'f().x.= m: imported named certain']],
    ['another instance', 'x.m = new Y(); x.m();', [MADE, 'f().x.= m: Y certain']],
    ['a value the file does not tell', 'x.m = q(); x.m();', [MADE, 'f().x.= m: ? certain']],
    [
      'two values',
      'x.m = g; if (c) x.m = imported; x.m();',
      [MADE, 'f().x.= m: g(). certain', 'f().x.= m: imported named'],
    ],
    // Any name of x may be the function stored.
    ['a name the file does not tell', 'x[c] = g; x.m();', [MADE, 'f().x.= *: g().']],
    ['a name and a value the file does not tell', 'x[c] = q(); x.m();', [MADE, 'f().x.= *: ?']],
    [
      'null, a number, a string and a name',
      "x.m = null; x.n = 1; x.o = 'a'; x.p = g; x.p();",
      [MADE, 'f().x.= p: g(). certain'],
    ],
    ['null alone: no name written', 'x.m = null; x.m();', []],
    ['no name written', 'x.m();', []],
    [
      'through a second variable',
      'const y = x; y.m = g; x.m();',
      [MADE, 'f().x.= m: g(). certain'],
    ],
    [
      'through a variable never read again',
      'const y = x; x.m = g; y.m();',
      [MADE, 'f().x.= m: g(). certain'],
    ],
  ])('%s', async (_what, code, want) => {
    const file = await extract(`function f(c) { const x = new X(); ${code} }`);
    expect(listed(file, X)).toEqual(want);
  });

  it('a variable declared apart', async () => {
    const file = await extract('function f() { let x; x = new X(); x.m = g; x.m(); }');
    expect(listed(file, X)).toEqual([MADE, 'f().x.= m: g(). certain']);
  });

  it.each<readonly [string, string, string, readonly string[]]>([
    [
      'in a function',
      'function f() { const x = new X(); x.m = () => {}; x.m(); }',
      'f().x.=',
      ['f().x.= : X settled', 'f().x.= m: f().x.m(). certain'],
    ],
    [
      'in a method',
      'class C { go() { const x = new X(); x.m = g; x.m(); } }',
      'C#go().x.=',
      ['C#go().x.= : X settled', 'C#go().x.= m: g(). certain'],
    ],
    [
      'of no variable',
      'class C { constructor() { this.x = Object.assign(new X(), { m: g }); } }',
      '',
      ['C#= x: new.= certain settled', 'new.= : X settled', 'new.= m: g(). certain'],
    ],
    [
      'two of one name',
      'function f() { { const x = new X(); x.m = g; x.m(); } { const x = new Y(); x.m = g; x.m(); } }',
      'f().x.=, f().`x~1`.=',
      [
        'f().x.= : X settled',
        'f().x.= m: g(). certain',
        'f().`x~1`.= : Y settled',
        'f().`x~1`.= m: g(). certain',
      ],
    ],
  ])('names it %s', async (_what, code, want, entries) => {
    const file = await extract(code);
    expect(held(file)).toBe(want);
    expect(listed(file, /./)).toEqual(entries);
  });

  // `certain`: no code can call the class's m on the object once it is there for other code to call.
  it.each<readonly [string, string, string]>([
    ['after it is kept, nothing between', 'this.x = x; x.m = g;', 'g(). certain'],
    ['after a call, the object not yet handed on', 'q(); x.m = g; this.x = x;', 'g(). certain'],
    ['after a read of its own', 'const n = x.n; q(n); x.m = g; this.x = x;', 'g(). certain'],
    ['after a call that may use it', 'this.x = x; this.go(); x.m = g;', 'g().'],
    ['after a call it is given to', 'q(x); x.m = g; this.x = x;', 'g().'],
    ['after a return on one way', 'this.x = x; if (a) return; x.m = g;', 'g().'],
    ['on one way', 'if (a) x.m = g; this.x = x;', 'g().'],
    ['in an expression', 'a && (x.m = g); this.x = x;', 'g().'],
    ['in a function, later', 'this.x = x; this.on = () => { x.m = g; };', 'g().'],
    ['if it has none', 'x.m ||= g; this.x = x;', 'g().'],
    ['deleted after', 'x.m = g; this.x = x; delete x.m;', 'g().'],
    ['a name nobody tells deleted after', 'x.m = g; this.x = x; delete x[a];', 'g().'],
    ['another name deleted', 'x.m = g; this.x = x; delete x.n;', 'g(). certain'],
    ['Object.assign', 'Object.assign(x, { m: g }); this.x = x;', 'g(). certain'],
    [
      'Object.assign of a method',
      'Object.assign(x, { m() {} }); this.x = x;',
      'C#constructor().x.m(). certain',
    ],
    ['Object.assign of the name alone', 'Object.assign(x, { g }); this.x = x;', 'g(). certain'],
    [
      'Object.assign of an accessor',
      'Object.assign(x, { get m() { return g; } }); this.x = x;',
      '? certain',
    ],
    [
      'Object.defineProperty',
      "Object.defineProperty(x, 'm', { value: g }); this.x = x;",
      '? certain',
    ],
  ])('%s', async (_what, code, want) => {
    const file = await extract(`class C { constructor(a) { const x = new X(); ${code} } go() {} }`);
    const entries = listed(file, /x\.= [mg]:/);
    expect(entries.map((text) => text.replace(/^.*?: | certain$/g, ''))).toEqual([
      want.replace(' certain', ''),
    ]);
    expect(entries[0]?.endsWith(' certain')).toBe(want.endsWith(' certain'));
  });

  it('a `new X(this)` may keep the object where a call after it reads it', async () => {
    const code =
      'class C { constructor() { const x = new X(this); this.go(); x.m = g; this.x = x; } go() {} }';
    expect(listed(await extract(code), / m:/)).toEqual(['C#constructor().x.= m: g().']);
  });

  // Its constructor, given `this`, may keep the object in a field of it and call back before the write.
  it.each([
    ['`this`', 'const x = new X(this); x.m = g; this.x = x;'],
    ['an alias of `this`', 'const self = this; const x = new X(self); x.m = g; this.x = x;'],
  ])('its constructor given %s: never certain', async (_what, code) => {
    const file = await extract(`class C { constructor() { ${code} } go() {} }`);
    expect(listed(file, / m:/)).toEqual(['C#constructor().x.= m: g().']);
  });

  it('kept by the statement that makes it, then a call: not certain', async () => {
    const code =
      'class C { constructor() { const x = (this.x = new X()); this.go(); x.m = g; } go() {} }';
    expect(listed(await extract(code), / m:/)).toEqual(['C#constructor().x.= m: g().']);
  });

  it('an await after the object is kept: not certain', async () => {
    const code = 'class C { async init() { const x = new X(); this.x = x; await 0; x.m = g; } }';
    expect(listed(await extract(code), / m:/)).toEqual(['C#init().x.= m: g().']);
  });

  it('a variable of two objects: each has the name, and neither is sure to', async () => {
    const file = await extract(
      'function f(c) { const x = c ? new X() : new Y(); x.m = g; x.m(); }',
    );
    expect(held(file)).toBe('f().x.= | f().`x~1`.=');
    expect(listed(file, /./)).toEqual([
      'f().x.= : X settled',
      'f().x.= m: g().',
      'f().`x~1`.= : Y settled',
      'f().`x~1`.= m: g().',
    ]);
  });

  it('a name read that the file writes on no such object: the class, as before', async () => {
    expect(held(await extract('const x = new X(); x.n = g; x.m();'))).toBe('X');
  });

  it('a function written there DEFINES a SYMBOL its words name', async () => {
    const file = await extract('function f() { const x = new X(); x.m = () => {}; x.m(); }');
    expect(file.symbols.map(({ fqn }) => short(fqn))).toContain('f().x.m().');
    const defines = file.edges.filter((e) => e.type === 'DEFINES' && e.to.key.endsWith('x.m().'));
    expect(defines).toHaveLength(1);
  });
});

describe('INSTANCES: an object other code has (532c)', () => {
  it.each<readonly [string, string, boolean]>([
    ['an argument', 'const x = new X(); q(x); x.m();', true],
    ['an argument of a method', 'const x = new X(); q.on(x); x.m();', true],
    // The function's own calls are over before the caller has x (decision 532c, amended in loop 13, sprint 13Q).
    ['returned', 'function f() { const x = new X(); x.m(); return x; }', false],
    ['given back by an arrow', 'const f = () => { const x = new X(); x.m(); return x; };', false],
    [
      'returned, and called in a function inside, which may run later',
      'function f() { const x = new X(); q(() => { x.m(); }); return x; }',
      true,
    ],
    [
      'made outside the function that returns it',
      'const x = new X(); function f() { x.m(); return x; }',
      true,
    ],
    ['yielded', 'function* f() { const x = new X(); x.m(); yield x; }', true],
    ['in an array', 'const x = new X(); const a = [x]; x.m();', true],
    ['exported', 'export const x = new X(); x.m();', true],
    ['exported by name', 'const x = new X(); x.m(); export { x };', true],
    ['the default export', 'const x = new X(); x.m(); export default x;', true],
    [
      'kept twice',
      'class C { constructor() { const x = new X(); this.x = x; q.x = x; x.m(); } }',
      true,
    ],
    [
      'kept, and given to a constructor',
      'class C { constructor() { const x = new X(); this.x = x; new Y(x); x.m(); } }',
      true,
    ],
    ['kept once', 'class C { constructor() { const x = new X(); this.x = x; x.m(); } }', false],
    ['given to a constructor', 'const x = new X(); new Y(x); x.m();', false],
    ['in a literal', 'const x = new X(); const o = { x }; x.m();', false],
    ['kept by an object that is given', 'const x = new X(); const o = { x }; q(o); x.m();', false],
    // 23.1.5.1, 20.1.2.23, 20.1.2.5: what goes through an object hands on what it keeps (loop 13, sprint 13Q).
    ['gone through in an array', 'const x = new X(); for (const y of [x]) q(y); x.m();', true],
    [
      'gone through by Object.values',
      'const x = new X(); const o = { x }; for (const y of Object.values(o)) q(y); x.m();',
      true,
    ],
    [
      'gone through by Object.entries',
      'const x = new X(); const o = { x }; q(Object.entries(o)); x.m();',
      true,
    ],
    [
      'beside another object that is gone through',
      'const x = new X(); const o = { x }; const p = {}; q(Object.values(p)); x.m();',
      false,
    ],
    ['what it has given', 'const x = new X(); q(x.n); x.m();', false],
    [
      'to one that keeps nothing',
      'const x = new X(); Object.keys(x); console.log(x); x.m();',
      false,
    ],
    [
      'to Reflect and JSON, which keep nothing',
      'const x = new X(); Reflect.ownKeys(x); JSON.stringify(x); x.m();',
      false,
    ],
    ['its own method called', 'const x = new X(); x.n(); x.m();', false],
  ])('%s', async (_what, code, isGiven) => {
    const file = await extract(code);
    // An object that is not given has no entry of its own here: the file writes no name on it.
    const entries = listed(file, /x\.= :/).map((text) => text.replace(/^.*x\.= : /, ''));
    expect(entries).toEqual(isGiven ? ['X'] : []);
    expect(held(file)).toMatch(isGiven ? /x\.=$/ : /^X$/);
  });
});

describe('WRITES THROUGH A FIELD (532c)', () => {
  const C = 'class C { constructor() { this.x = new X(); } ';
  it.each<Row>([
    ['this.x.m', `${C} set() { this.x.m = g; } }`, ['C#= x.m: g().']],
    ['an ALIAS of this', `${C} set() { const self = this; self.x.m = g; } }`, ['C#= x.m: g().']],
    [
      'a variable that holds the field',
      `${C} set() { const r = this.x; r.m = g; } }`,
      ['C#= x.m: g().'],
    ],
    ['an object of the class', `${C} } const c = new C(); c.x.m = g;`, ['C#= x.m: g().']],
    ['a function written there', `${C} set() { this.x.m = () => {}; } }`, ['C#= x.m: C#x.m().']],
    ['one the file does not tell', `${C} set() { this.x.m = q(); } }`, ['C#= x.m: ?']],
    ['any name', `${C} set(k) { this.x[k] = g; } }`, ['C#= x.*: g().']],
    ['any name and value', `${C} set(k) { this.x[k] = q(); } }`, ['C#= x.*: ?']],
    ['null and a number', `${C} set() { this.x.m = null; this.x.n = 1; } }`, []],
    ['the field given away', `${C} set() { q(this.x); } }`, ['C#= x(): ?']],
    [
      'a property of an OBJECT',
      'const o = { x: new X() }; function f() { o.x.m = g; }',
      ['o. x.m: g().'],
    ],
    ['a field of an object nobody tells', 'function f(c) { c.x.m = g; }', ['*= x.m: ?']],
    ['a field of an imported class', 'const c = new Y(); c.x.m = g;', ['*= x.m: ?']],
    ['a private field', 'class C { #x = new X(); set() { this.#x.m = g; } }', ['C#= #x.m: g().']],
    [
      'one that always follows the field',
      'class C { constructor() { this.x = new X(); this.x.m = g; } }',
      ['C#= x.m: g(). certain'],
    ],
    [
      'a field definition first',
      'class C { x = new X(); constructor() { this.x.m = g; } }',
      ['C#= x.m: g(). certain'],
    ],
    [
      'on one way',
      'class C { constructor(a) { this.x = new X(); if (a) this.x.m = g; } }',
      ['C#= x.m: g().'],
    ],
    [
      'the field written again',
      `class C { constructor() { this.x = new X(); this.x.m = g; } set() { this.x = new Y(); } }`,
      ['C#= x.m: g().'],
    ],
    [
      'the field written after',
      `class C { constructor() { this.x = new X(); this.x.m = g; this.x = new Y(); } }`,
      ['C#= x.m: g().'],
    ],
    [
      'the name deleted',
      `class C { constructor() { this.x = new X(); this.x.m = g; } set() { delete this.x.m; } }`,
      ['C#= x.m: g().'],
    ],
  ])('%s', async (_what, code, want) => {
    expect(listed(await extract(code), / #?\w+(?:\.[\w*]+|\(\)): /)).toEqual(want);
  });
});

describe('an object that may be of a class below (532b)', () => {
  const C = 'class C { constructor() { this.f = new X(); } ';
  it.each<readonly [string, string, string]>([
    ['this.f', `${C} go() { this.f.m(); } }`, 'this C / f'],
    [
      'an ALIAS of this',
      `${C} go() { const self = this; return () => self.f.m(); } }`,
      'this C / f',
    ],
    ['a variable that holds the field', `${C} go() { const f = this.f; f.m(); } }`, 'this C / f'],
    ['a new one', `${C} } const c = new C(); c.f.m();`, 'C / f'],
    ['no field on the way', 'const x = new X(); x.m();', 'X'],
  ])('a call on %s', async (_what, code, want) => {
    expect(held(await extract(code))).toBe(want);
  });

  it('a field that holds `this`, and one that holds a new object of the class', async () => {
    const code = 'class C { constructor() { this.me = this; } make() { this.other = new C(); } }';
    expect(listed(await extract(code), /./)).toEqual([
      'C#= me: this C certain settled',
      'C#= other: C',
    ]);
  });

  it('a class expression lists what it writes, and is told to the class it extends', async () => {
    const file = await extract(
      'const S = class extends X { constructor() { super(); this.f = new Y(); } };',
    );
    // As `class S` (loop 13 decision 617).
    expect(listed(file, / f: /)).toEqual(['S#= f: Y certain settled']);
    const uses = (file.typeMembers ?? []).filter((m) => m.name === 'X()');
    expect(uses.map((m) => [m.typeFqn, m.type])).toEqual([['*new/x', '`a.js`/S#']]);
  });

  it('so does a class with no SYMBOL: one declared in a block, which no step walks', async () => {
    const file = await extract(
      '{ class S extends X { constructor() { super(); this.f = new Y(); } } }',
    );
    // Which writes are CERTAIN is read of the classes that have a SYMBOL alone.
    expect(listed(file, / f: /)).toEqual(['class~1#= f: Y']);
    const uses = (file.typeMembers ?? []).filter((m) => m.name === 'X()');
    expect(uses.map((m) => [m.typeFqn, m.type])).toEqual([['*new/x', '`a.js`/class~1#']]);
  });
});
