// BMO-272 (controller decisions 528a to 528c): what the properties of an object literal's variable hold, through
// createExtractor on real trees. Every expected value is worked out by hand from decision 528, the rules
// in assigned-functions.ts's header (OBJECTS, MEMBERS, SITES) and ECMA-262, never from running code:
// - 13.2.5.5: the entries of a literal are written in order, so a later entry of one name replaces an
//   earlier one, and a spread (20.1.2.1 for Object.assign) writes every name its source has;
// - 13.2.5.5: `{ f }` is `{ f: f }`; 10.4.1.1: a call of `f.bind(..)` runs f;
// - 10.1.8.1: an accessor's value is what its getter returns, which the file does not tell;
// - 20.1.2.6, 20.1.2.22: Object.freeze and Object.seal return the object they are given;
// - 14.7.5.6: `for (k in b)` visits every enumerable name of b;
// - 27.7.5.1: an async function runs up to its first `await` before its call returns.
// The rows marked with a number (F1 to F26, S1 to S5) close the test review's findings.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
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

/** The file as it is read, damaged or not. */
async function readAny(path: string, ...lines: readonly string[]): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const source = [...lines, ''].join('\n');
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

async function extract(path: string, ...lines: readonly string[]): Promise<ExtractedFile> {
  const file = await readAny(path, ...lines);
  if (file.syntaxError !== undefined) throw new Error(`${path}: ${file.syntaxError}`);
  return file;
}

const less = (file: ExtractedFile, text: string): string =>
  text.replaceAll(`\`${file.path}\`/`, '').replaceAll('`', '');

/** `f().` a function, `&x.a` what the names x.a name, `o.` an object, `C` an object of C, `?` unknown. */
const value = ({ fqn, type, path = [], named, by }: TypeMember): string => {
  const read = type === undefined ? '?' : [type.replace(/\.$/, ''), ...path].join('.');
  const told = path.length === 0 && type?.endsWith('.') === true ? `${read}.` : read;
  const held = fqn ?? `${named === true ? '&' : ''}${told}`;
  return by === undefined ? held : `${held} by ${by}`;
};

/** `<owner><name> = <value>` per entry of an object, in channel order. */
const held = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => /(?:^|[^)])\.$/.test(m.typeFqn) && m.static)
    .map((m) => less(file, `${m.typeFqn}${m.name} = ${value(m)}`));

/** The entries of the object o alone, less the `o.`. */
const ofO = (file: ExtractedFile): string[] =>
  held(file).flatMap((row) => (/^o\.[\w$]+ = /.test(row) ? [row.slice(2)] : []));

/** The functions that are COPY HELPERS. */
const helpers = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? []).filter((m) => m.name === '=').map((m) => less(file, m.typeFqn));

/** `<row> <name> on <object, and the names read from it>` per call site that names an object. */
const sites = (file: ExtractedFile): string[] =>
  withoutUses(file)
    .refSites.filter(
      (s) => s.receiverObject !== undefined || s.receiverType?.endsWith('.') === true,
    )
    .toSorted((a, b) => a.position.row - b.position.row || a.position.column - b.position.column)
    .map((s) => {
      const on = [s.receiverObject ?? s.receiverType ?? '', ...(s.receiverPath ?? [])].join(' ');
      return less(file, `${String(s.position.row)} ${s.nameParts.at(-1) ?? ''} on ${on}`);
    });

const PATHS = ['src/a.ts', 'src/a.js'] as const;
/** What `read` finds in a file of these lines, in TypeScript and in JavaScript. */
const inBoth = (
  read: (file: ExtractedFile) => readonly string[],
  ...lines: readonly string[]
): Promise<readonly (readonly string[])[]> =>
  Promise.all(PATHS.map(async (path) => read(await extract(path, ...lines))));
/** Names every case below may use: functions f and g, a class C, an import api. */
const NAMES = [
  "import api, { mod } from './api';",
  'function f() {}',
  'const g = () => {};',
  'class C { m() {} }',
];

describe('an object literal names its functions (528b)', () => {
  it.each(PATHS)('each function in it, at any depth (%s)', async (path) => {
    const file = await extract(
      path,
      'export const o = {',
      '  a() {}, b: () => {}, c: function named() {}, async d() {}, *e() {}, "f": () => {},',
      '  in: { deep() {}, er: { z: () => {} } },',
      '};',
    );
    expect(held(file).toSorted()).toEqual([
      'o.a = o.a().',
      'o.b = o.b().',
      'o.c = o.c().',
      'o.d = o.d().',
      'o.e = o.e().',
      'o.f = o.f().',
      'o.in = o.in.',
      'o.in.deep = o.in.deep().',
      'o.in.er = o.in.er.',
      'o.in.er.z = o.in.er.z().',
    ]);
    const defined = file.edges.filter((e) => e.type === 'DEFINES').map((e) => less(file, e.to.key));
    expect(defined).toEqual(expect.arrayContaining(['o.a().', 'o.c().', 'o.in.er.z().']));
  });

  it.each(PATHS)(
    'an object local to a function is named under it, each by itself (%s)',
    async (path) => {
      const file = await extract(
        path,
        'function h() {',
        '  const o = { a() {} };',
        '  { const o = { b() {} }; o.b(); }',
        '  o.a();',
        '}',
      );
      expect(held(file).toSorted()).toEqual(
        ['h().o.a = h().o.a().', 'h().o~1.b = h().o~1.b().'].toSorted(),
      );
      expect(sites(file)).toEqual(['2 b on h().o~1.', '3 a on h().o.']);
    },
  );

  it.each<readonly [string, ...string[]]>([
    ['on one line', 'function h() { function k() { const o = { a() {} }; o.a(); } }'],
    ['on several', 'function h() {', '  function k() {', '    const o = { a() {} };', '  }', '}'],
  ])(
    'an object in a function in a function is named under the inner one, %s',
    async (_what, ...lines) => {
      const rows = await inBoth(held, ...lines);
      expect(rows).toEqual([['h().k().o.a = h().k().o.a().'], ['h().k().o.a = h().k().o.a().']]);
    },
  );

  it.each<readonly [string, string]>([
    ['let, never given another value', 'let o = { a() {} };'],
    ['parentheses', 'const o = ({ a() {} });'],
    ['Object.freeze', 'const o = Object.freeze({ a() {} });'],
    ['Object.seal', 'const o = Object.seal({ a() {} });'],
    ['Object.assign', 'const o = Object.assign({ a() {} });'],
    ['as const', 'const o = { a() {} } as const;'],
    ['satisfies', 'const o = { a() {} } satisfies object;'],
    ['one variable of two', 'const p = 1, o = { a() {} };'],
    ['the last value of a chain (F22)', 'const o = (x.o = { a() {} });'],
  ])('is an object of the file: %s', async (_what, line) => {
    const file = await extract('src/a.ts', line, 'o.a();');
    expect(held(file)).toEqual(['o.a = o.a().']);
    expect(sites(file)).toEqual(['1 a on o.']);
  });

  it.each<readonly [string, ...string[]]>([
    ['an annotation says what it has', 'const o: T = { a() {} };'],
    ['a cast does', 'const o = { a() {} } as T;'],
    ['given another value', 'let o = { a() {} };', 'o = { b() {} };'],
    ['given one by a pattern (F26)', 'let o = { a() {} };', '[o] = [x];'],
    ['given one in a function', 'let o = { a() {} };', 'function h() { o = null; }'],
    ['given one by a second declaration', 'var o = { a() {} };', 'var o = { b() {} };'],
    ['a function declares the name too', 'var o = { a() {} };', 'function o() {}'],
    ['a copy of another object', 'const o = Object.create({ a() {} });'],
    ['one of two objects', 'const o = x || { a() {} };'],
  ])('is none: %s', async (_what, ...lines) => {
    const file = await extract('src/a.ts', ...lines, 'o.a();');
    expect(held(file)).toEqual([]);
    expect(sites(file)).toEqual([]);
  });
});

describe('what a property holds (528b)', () => {
  it.each<readonly [string, string, readonly string[]]>([
    ['a declared function', 'a: f, b: g', ['a = f().', 'b = g().']],
    ['a shorthand', 'f, mod', ['f = f().', 'mod = &mod']],
    ['an import, and a name read from it', 'a: api, b: api.x.y', ['a = &api', 'b = &api.x.y']],
    ['a class, and a static member', 'a: C, b: C.make', ['a = &C', 'b = &C.make']],
    ['an object of a class', 'a: new C()', ['a = C']],
    ['a property of another object', 'a: p.q', ['a = p.q']],
    ['another object', 'a: p', ['a = p.']],
    ['a bound function', 'a: f.bind(null), b: p.q.bind(p)', ['a = f().', 'b = p.q']],
    ['null, then nothing', 'a: null, b: 1, c: "s", d() {}', ['d = o.d().']],
    ['the last entry of one name', 'a: f, a: g', ['a = g().']],
    ['the last entry, a number', 'a: f, a: 1, b: g', ['b = g().']],
  ])('%s', async (_what, entries, want) => {
    const lines = [...NAMES, 'const p = { q() {} };', `const o = { ${entries} };`];
    expect(await inBoth(ofO, ...lines)).toEqual([want, want]);
  });

  it.each<readonly [string, string]>([
    ['an accessor', 'get a() { return f; }'],
    ['a parameter', 'a: param'],
    ['one of two values', 'a: param ? f : g'],
    ['the result of a call', 'a: f()'],
    ['a name nothing declares', 'a: elsewhere'],
    ['a Proxy', 'a: new Proxy(f, {})'],
  ])('is not told: %s, so a function beside it may not be the one (F4)', async (_what, entry) => {
    const alone = `function h(param) { const o = { ${entry} }; o.a(); }`;
    expect(await inBoth(held, ...NAMES, alone)).toEqual([[], []]);
    const beside = `function h(param) { const o = { ${entry} }; if (param) o.a = f; }`;
    expect(await inBoth(held, ...NAMES, beside)).toEqual([['h().o.a = ?'], ['h().o.a = ?']]);
  });

  it('an accessor takes the place of the function before it (F4)', async () => {
    const line = 'const o = { a: f, get a() { return g; }, b: g };';
    expect(await inBoth(ofO, ...NAMES, line)).toEqual([['b = g().'], ['b = g().']]);
  });

  // Each name is the nearest scope's: the module's function, object, import and class are others.
  it.each<readonly [string, string, string, readonly string[]]>([
    ['a copy helper', 'copy', 'const o = { a() {} }; copy(o, { a: f });', ['a = ?']],
    [
      'a spread object',
      'p',
      'const o = { a: f, b() {}, ...p, c: g };',
      ['a = ?', 'b = ?', 'c = g().'],
    ],
    ['an import', 'mod', 'const o = { a: mod.x, b: g };', ['b = g().']],
  ])('a parameter hides the module: %s (F6)', async (_what, name, body, want) => {
    const file = await extract(
      'src/a.js',
      ...NAMES,
      'const p = { b() {} };',
      'function copy(a, b) { Object.assign(a, b); }',
      `function h(${name}) { ${body} }`,
    );
    const own = held(file).flatMap((row) => (row.startsWith('h().o.') ? [row.slice(6)] : []));
    expect(own.toSorted()).toEqual(want);
  });

  it('a class of the function hides the one of the module (F6)', async () => {
    const line = 'function h() { class C { m() {} } const o = { in: new C() }; o.in.m(); }';
    const file = await extract('src/a.js', ...NAMES, line);
    expect(held(file)).toEqual(['h().o.in = h().C#']);
  });

  it('a function name given another value is not that function (F26)', async () => {
    const lines = ['let k = () => {};', 'k = f();', 'const o = { a: k, b: g };'];
    const rows = await inBoth(ofO, ...NAMES, ...lines);
    expect(rows.flat().filter((row) => row.includes('k()'))).toEqual([]);
  });

  it('a parameter hides the function of its name, and a function of the body is that one', async () => {
    const file = await extract(
      'src/a.ts',
      ...NAMES,
      'function h(f: any) { const o = { a: f, b() {} }; }',
      'function k() { function f() {} const o = { a: f }; }',
    );
    expect(held(file).toSorted()).toEqual(
      ['h().o.b = h().o.b().', 'k().o.a = k().f().'].toSorted(),
    );
  });
});

describe('a write after the literal (528b)', () => {
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['another function: either', ['o.a = f;'], ['a = o.a().', 'a = f().']],
    ['a new name', ['o.b = f;'], ['a = o.a().', 'b = f().']],
    ['a value the file does not tell', ['o.a = f();'], ['a = ?']],
    ['through another name for it', ['const other = o;', 'other.a = f();'], ['a = ?']],
    [
      'through a name for the name',
      ['const x = o, y = x;', 'y.a = f;'],
      ['a = o.a().', 'a = f().'],
    ],
    ['a destructuring target', ['[o.a] = [f];'], ['a = ?']],
    ['Object.assign with a literal', ['Object.assign(o, { b: f });'], ['a = o.a().', 'b = f().']],
    [
      'Object.assign with an object of the file',
      ['Object.assign(o, p);'],
      ['a = o.a().', 'q = p.q().'],
    ],
    ['Object.assign with what it does not tell', ['Object.assign(o, x);'], ['a = ?']],
    ['a value no call can run', ['o.a = null;'], ['a = o.a().']],
    ['in a function (F13)', ['function h() { o.a = f; }'], ['a = o.a().', 'a = f().']],
    [
      'Object.assign that makes another variable too (F13)',
      ['const q = Object.assign(o, x);'],
      ['a = ?'],
    ],
    [
      'Object.assign with a literal that is open (F3)',
      ['Object.assign(o, { ...x, b: g });'],
      ['a = ?', 'b = g().'],
    ],
    ['with a computed name (F3)', ['Object.assign(o, { [x]: g });'], ['a = ?']],
    [
      'with an object that is open (F3)',
      ['const r = { ...x };', 'Object.assign(o, r);'],
      ['a = ?'],
    ],
    // What is written may be o: the name is no longer told.
    ['through a pattern (S4)', ['const { o: r } = { o };', 'r.a = f;'], ['a = ?']],
    ['through a parameter', ['function h(r) { r.a = f; }', 'h(o);'], ['a = ?']],
  ])('%s', async (_what, lines, want) => {
    const before = [...NAMES, 'const p = { q() {} };', 'const o = { a() {} };'];
    const rows = await inBoth((file) => ofO(file).toSorted(), ...before, ...lines);
    expect(rows).toEqual([want.toSorted(), want.toSorted()]);
  });

  // JavaScript follows each object the name may be (loop 13, sprint 13Q), so o has what is written there beside
  // its own; engine-js-runs.test.ts runs these in Node. TypeScript follows none: the name is no longer told.
  it.each<readonly [string, readonly string[], js: readonly string[], ts: readonly string[]]>([
    [
      'one of two values (S4)',
      ['const r = x ? o : p;', 'r.a = f;'],
      ['a = f().', 'a = o.a().'],
      ['a = ?'],
    ],
    [
      'one value or null (F16)',
      ['const r = x ? o : null;', 'r.a = f;'],
      ['a = f().', 'a = o.a().'],
      ['a = ?'],
    ],
    [
      'a variable given another value (S4)',
      ['let r = o;', 'r.a = f;', 'r = null;'],
      ['a = f().', 'a = o.a().'],
      ['a = ?'],
    ],
    [
      'a property of another object (F7)',
      ['const r = { o };', 'r.o.a = f;'],
      ['a = f().', 'a = o.a().'],
      ['a = ?'],
    ],
    [
      'one value or null, of another name',
      ['const r = x ? o : null;', 'r.late = f;'],
      ['a = o.a().', 'late = f().'],
      ['a = o.a().'],
    ],
  ])('through %s: either in JavaScript, not told in TypeScript', async (_what, lines, js, ts) => {
    const before = [...NAMES, 'const p = { q() {} };', 'const o = { a() {} };'];
    const rows = await inBoth((file) => ofO(file).toSorted(), ...before, ...lines);
    expect(rows).toEqual([ts, js]);
  });

  it.each<readonly [string, string]>([
    ['a cast', '(o as any).a = f;'],
    ['a name of it with an annotation', 'const q: any = o; q.a = f;'],
    ['a name of it with a cast', 'const q = o as any; q.a = f;'],
  ])('through %s in TypeScript: either (F13)', async (_what, line) => {
    const file = await extract('src/a.ts', ...NAMES, 'const o = { a() {} };', line);
    expect(ofO(file).toSorted()).toEqual(['a = f().', 'a = o.a().']);
  });

  it('a write to an object two others share is one on each (F7; loop 13, sprint 13Q)', async () => {
    const lines = ['const p = { in: { b() {} } };', 'const o = { ...p };', 'o.in.b = f;'];
    const rows = await inBoth(held, ...NAMES, ...lines);
    const shared = rows.map((list) => list.filter((row) => row.startsWith('p.in.b')).toSorted());
    expect(shared).toEqual([['p.in.b = ?'], ['p.in.b = f().', 'p.in.b = p.in.b().']]);
  });

  // What the file does not tell may have given it the name, so only a write sure to come after counts.
  it.each<readonly [string, string, readonly string[]]>([
    ['the next statement', 'const o = { ...x }; o.b = f;', ['b = f().']],
    ['the same in a function', 'function h() { const o = { ...x }; o.b = f; }', ['b = f().']],
    ['a branch (S2)', 'const o = { ...x }; if (x.y) o.b = f;', ['b = ?']],
    ['a branch that is an expression (S2)', 'const o = { ...x }; x.y && (o.b = f);', ['b = ?']],
    ['a function (S2)', 'const o = { ...x }; function h() { o.b = f; }', ['b = ?']],
    [
      'a branch after Object.assign (S2)',
      'const o = {}; Object.assign(o, x); if (x.y) o.b = f;',
      ['b = ?'],
    ],
    [
      'a branch, and the next statement',
      'const o = { ...x }; if (x.y) o.b = g; o.b = f;',
      ['b = f().', 'b = g().'],
    ],
    ['a branch, of an object that is told', 'const o = {}; if (x.y) o.b = f;', ['b = f().']],
  ])('on an object with an untold source, in %s', async (_what, line, want) => {
    const rows = await inBoth(held, ...NAMES, line);
    const own = rows.map((list) => list.map((row) => row.replace(/^.*?o\./, '')).toSorted());
    expect(own).toEqual([want, want]);
  });

  // 13.2.5.5 and 20.1.2.1: all of it runs before the variable has the object.
  it.each<readonly [string, string, readonly string[]]>([
    ['the last of one name (F19)', 'const o = Object.assign({ a: f }, { a: g });', ['a = g().']],
    ['a number (S5)', 'const o = Object.assign({ a: f, b: g }, { a: 1 });', ['b = g().']],
    [
      'through an object of the file',
      'const p = { a: g }; const o = Object.assign({ a: f }, p, { b: f });',
      ['a = g().', 'b = f().'],
    ],
    [
      'the last of one name, one inside the other',
      'const o = Object.assign(Object.assign({}, { a: f }), { a: g });',
      ['a = g().'],
    ],
    [
      'frozen in between',
      'const o = Object.assign(Object.freeze({ a: f }), { a: g });',
      ['a = g().'],
    ],
  ])('Object.assign that makes the variable keeps %s', async (_what, line, want) => {
    const rows = await inBoth((file) => ofO(file).toSorted(), ...NAMES, line);
    expect(rows).toEqual([want, want]);
  });

  // 20.1.2.1: the sources are copied in order, so one the file does not tell may replace what came before it.
  it.each<readonly [string, string, readonly string[]]>([
    ['after it', 'const o = Object.assign({ a: f }, x);', ['a = ?']],
    ['between two', 'const o = Object.assign({ a: f }, x, { b: g });', ['a = ?', 'b = g().']],
    ['before it', 'const o = Object.assign({}, x, { a: f });', ['a = f().']],
    ['frozen', 'const o = Object.freeze(Object.assign({ a: f }, x));', ['a = ?']],
    [
      'in a function',
      'function h() { const o = Object.assign({ a: f }, x, { b: g }); }',
      ['a = ?', 'b = g().'],
    ],
    [
      'onto it later',
      'const o = {}; Object.assign(o, { a: f }, x, { b: g });',
      ['a = ?', 'b = g().'],
    ],
    [
      'onto it later, in a function: before or after any other write',
      'const o = { a: f }; function h() { Object.assign(o, x, { b: g }); }',
      ['a = ?', 'b = ?'],
    ],
  ])('Object.assign of one the file does not tell, %s', async (_what, line, want) => {
    const rows = await inBoth(held, ...NAMES, line);
    const own = rows.map((list) => list.map((row) => row.replace(/^.*?o\./, '')));
    expect(own).toEqual([want, want]);
  });

  it('inside a property: the object there has the name; one put in its place may be either', async () => {
    const file = await extract(
      'src/a.js',
      ...NAMES,
      'const o = { in: { a() {} }, on: { a() {} }, no: { a() {} } };',
      'o.in.b = f;',
      'o.on = { a: g };',
      'const no = o.no;',
      'no.a = f();',
    );
    expect(held(file).toSorted()).toEqual(
      [
        'o.in = o.in.',
        'o.in.a = o.in.a().',
        'o.in.b = f().',
        'o.no = o.no.',
        'o.no.a = ?',
        'o.on = o.on.',
        'o.on.a = g().',
        'o.on.a = o.on.a().',
      ].toSorted(),
    );
  });

  it('inside a property: a literal that is open may have any name (F3)', async () => {
    const lines = ['const o = { in: { b() {} } };', 'o.in = { ...x };'];
    const rows = await inBoth(held, ...NAMES, ...lines);
    expect(rows.flat().filter((row) => row.startsWith('o.in.b'))).toEqual([
      'o.in.b = ?',
      'o.in.b = ?',
    ]);
  });

  it('a property given a copy of itself with more in it (F15)', async () => {
    const lines = ['const o = { s: { a() {} } };', 'o.s = { ...o.s, b: g };'];
    const rows = await inBoth((file) => held(file).toSorted(), ...NAMES, ...lines);
    const want = ['o.s = o.s.', 'o.s.a = o.s.a().', 'o.s.b = g().'];
    expect(rows).toEqual([want, want]);
  });

  it('two objects each copied onto the other (F15)', async () => {
    const lines = [
      'const o = { a: f }, p = { b: g };',
      'Object.assign(o, p);',
      'Object.assign(p, o);',
    ];
    const rows = await inBoth(held, ...NAMES, ...lines);
    for (const row of rows) {
      expect(new Set(row)).toEqual(
        new Set(['o.a = f().', 'o.b = g().', 'p.a = f().', 'p.b = g().']),
      );
    }
  });
});

describe('a spread (528b)', () => {
  const P = 'const p = { a() {}, b() {} };';
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['adds what the object has', [P, 'const o = { ...p };'], ['a = p.a().', 'b = p.b().']],
    [
      'replaces what stands before it',
      [P, 'const o = { a: f, ...p };'],
      ['a = p.a().', 'b = p.b().'],
    ],
    [
      'is replaced by what stands after it',
      [P, 'const o = { ...p, a: f };'],
      ['a = f().', 'b = p.b().'],
    ],
    [
      'of one the file does not tell hides what stands before it',
      ['const o = { a: f, ...x, b: g };'],
      ['a = ?', 'b = g().'],
    ],
    [
      'of null adds nothing (7.3.25)',
      ['const o = { a: f, ...null, b: g };'],
      ['a = f().', 'b = g().'],
    ],
    ['as a computed name does', ['const o = { a: f, [x]: g, b: g };'], ['a = ?', 'b = g().']],
    [
      'of an object that has such a spread does too',
      ['const p = { ...x, b: g };', 'const o = { a: f, ...p };'],
      ['a = ?', 'b = g().'],
    ],
    [
      'of an object written later: either',
      [P, 'const o = { ...p };', 'p.a = f;'],
      ['a = p.a().', 'a = f().', 'b = p.b().'],
    ],
    [
      'of an object written later: what stands before it, or that (F2, S1)',
      ['const p = {};', 'const o = { a: f, ...p };', 'p.a = g;'],
      ['a = f().', 'a = g().'],
    ],
    [
      'of one written in a branch: either (F2)',
      ['const p = {};', 'if (x) p.a = g;', 'const o = { a: f, ...p };'],
      ['a = f().', 'a = g().'],
    ],
    [
      'of one that is a copy of such a one: either',
      ['const r = {};', 'if (x) r.a = g;', 'const p = { ...r };', 'const o = { a: f, ...p };'],
      ['a = f().', 'a = g().'],
    ],
    [
      'of one an untold source was copied onto (F3)',
      [P, 'Object.assign(p, x);', 'const o = { a: f, ...p, c: g };'],
      ['a = ?', 'b = ?', 'c = g().'],
    ],
    [
      'of one whose name is told by a branch alone: not here either',
      ['const p = { ...x };', 'if (x.y) p.b = f;', 'const o = { ...p, c: g };'],
      ['b = ?', 'c = g().'],
    ],
    [
      'of one a function may have copied an untold source onto before',
      [
        'const p = { a: f };',
        'h();',
        'const o = { ...p };',
        'function h() { Object.assign(p, x); }',
      ],
      ['a = ?'],
    ],
    [
      'of one that has a number there (S5)',
      ['const p = { a: 1, b: g };', 'const o = { a: f, ...p };'],
      ['b = g().'],
    ],
    [
      'keeps the function that may have copied a property (F12)',
      ['const p = {};', 'most(p, { a: f });', 'const o = { ...p };'],
      ['a = f(). by most'],
    ],
    [
      'copied again by another function: both must copy',
      ['const p = {};', 'most(p, { a: f });', 'const o = { a: g };', 'copy(o, { ...p });'],
      ['a = ?'],
    ],
  ])('%s', async (_what, lines, want) => {
    const rows = await inBoth((file) => ofO(file).toSorted(), ...NAMES, ...lines);
    expect(rows).toEqual([want.toSorted(), want.toSorted()]);
  });

  it('of one a COPY HELPER may have copied an untold object onto is open with it (F12)', async () => {
    const lines = ['const p = { a() {} };', 'copy(p, x);', 'const o = { ...p };'];
    const file = await extract('src/a.js', ...NAMES, ...lines);
    const open = (file.typeMembers ?? []).filter((m) => m.name === '*' && m.typeFqn.endsWith('.'));
    expect(open.map((m) => `${less(file, m.typeFqn)} ${m.by ?? '-'}`).toSorted()).toEqual([
      'o. copy',
      'p. copy',
    ]);
  });
});

describe('a COPY HELPER is one by its body alone (528c)', () => {
  it.each([
    'function copy(a, b) { for (const k in b) { a[k] = b[k]; } return a; }',
    'function copy(a, b) { for (let k in b) a[k] = b[k]; }',
    'const copy = (a, b) => { for (var k in b) { a[k] = b[k]; } return a; };',
    'function copy(a, b) { Object.assign(a, b); return a; }',
    'function copy(a, b) { return Object.assign(a, b); }',
    'const copy = (a, b) => Object.assign(a, b);',
    'export default function copy(a, b) { /* all */ for (const k in b) { a[k] = b[k]; } }',
    // F23: the decision's own spelling; F17: what does not change the body's one effect.
    'function copy(a, b) { for (k in b) a[k] = b[k]; }',
    'function copy(a, b, c) { for (const k in b) { a[k] = b[k]; } return a; }',
    'function copy(a, b = {}) { for (const k in b) { a[k] = b[k]; } return a; }',
    'async function copy(a, b) { Object.assign(a, b); }',
  ])('is one: %s', async (line) => {
    expect(await inBoth(helpers, line)).toEqual([['copy().'], ['copy().']]);
  });

  it.each([
    'function copy(a, b) { for (const k in a) { b[k] = a[k]; } return b; }',
    'function copy(a, b) { for (const k in b) { a[k] = wrap(b[k]); } return a; }',
    'function copy(a, b) { for (const k in b) { if (b[k]) a[k] = b[k]; } return a; }',
    'function copy(a, b) { for (const k in b) { a[k] = b[0]; } return a; }',
    'function copy(a, b) { for (const k in b) { a[k] += b[k]; } return a; }',
    'function copy(a, b) { for (const k of b) { a[k] = b[k]; } return a; }',
    'function copy(a, b) { for (const k in c) { a[k] = b[k]; } return a; }',
    'function copy(a, b) { for (const k in b) { a[k] = b[k]; } return b; }',
    'function copy(a, b) { for (const k in b) { a[k] = b[k]; } log(a); return a; }',
    'function copy(a, b) { log(a); for (const k in b) { a[k] = b[k]; } }',
    'function copy(a, b) { Object.assign(b, a); return a; }',
    'function copy(a, b) { Object.assign(a, b, c); return a; }',
    'function copy(a, ...b) { for (const k in b) { a[k] = b[k]; } return a; }',
    // F9: not onto the first parameter itself, not under the same name, and not that alone.
    'function copy(a, b) { for (const k in b) { a.prototype[k] = b[k]; } }',
    "function copy(a, b) { for (const k in b) { a['$' + k] = b[k]; } }",
    'function copy(a, b) { for (const k in b) { c[k] = b[k]; } }',
    'function copy(a, b) { for (const k in b) { a[k] = b[k]; a[k] = wrap(a[k]); } return a; }',
    'function copy(a, b) { for (const k in b) { a[k] = c[k]; } }',
    'async function* copy(a, b) { Object.assign(a, b); }',
    'function copy(a, b) { log(a, b); return a; }',
    // 10.2.11: the function declared there is what `b` names from the start.
    'function copy(a, b) { for (const k in b) { a[k] = b[k]; } return a; function b() {} }',
    'function* copy(a, b) { Object.assign(a, b); }',
  ])('is none: %s', async (line) => {
    expect(await inBoth(helpers, line)).toEqual([[], []]);
  });
});

describe('a COPY HELPER that is a property (528c)', () => {
  it('has the entry on its own SYMBOL (F23)', async () => {
    const line = 'const Util = { copy(a, b) { for (const k in b) a[k] = b[k]; }, no(a, b) {} };';
    expect(await inBoth(helpers, line)).toEqual([['Util.copy().'], ['Util.copy().']]);
  });
});

describe('a call that may copy a literal onto an object (528b and c)', () => {
  it.each<readonly [string, string, readonly string[]]>([
    ['by a name', 'copy(o, { a: f, b() {} });', ['a = f(). by copy', 'b = o.b(). by copy']],
    ['by a name of a module', 'Util.copy(o, { a: f });', ['a = f(). by Util.copy']],
    ['an import', 'copy(o, { a: mod });', ['a = &mod by copy']],
    ['with a spread', 'copy(o, { ...p, c: g });', ['c = g(). by copy', 'q = p.q(). by copy']],
    ['of three', 'copy(o, { a: f }, x);', []],
    ['to another', 'copy(x, { a: f });', []],
  ])('%s', async (_what, line, want) => {
    const file = await extract(
      'src/a.js',
      "import * as Util from './util';",
      ...NAMES,
      'const p = { q() {} };',
      'const o = {};',
      line,
    );
    expect(ofO(file).toSorted()).toEqual(want);
  });

  it.each<readonly [string, string]>([
    ['three arguments', 'copy(o, { a: f }, x);'],
    ['a function that has no name', 'x.get()(o, { a: f });'],
    ['a name read from more than a module', 'x.y.copy(o, { a: f });'],
  ])('%s: the name is not told (F5)', async (_what, line) => {
    const file = await extract('src/a.js', ...NAMES, 'const o = { a() {}, b() {} };', line);
    expect(ofO(file).toSorted()).toEqual(['a = ?', 'b = o.b().']);
  });

  it('a literal that is open: the names before its spread are not told (F3)', async () => {
    const line = 'copy(o, { ...x, b: g });';
    const file = await extract('src/a.js', ...NAMES, 'const o = { a() {} };', line);
    expect(ofO(file).toSorted()).toEqual(['a = ?', 'b = g(). by copy']);
  });

  it('keeps what the object holds beside it: the call may be no copy', async () => {
    const file = await extract('src/a.js', ...NAMES, 'const o = { a() {} };', 'copy(o, { a: f });');
    expect(ofO(file).toSorted()).toEqual(['a = f(). by copy', 'a = o.a().']);
  });
});

describe('a call that may copy an object no file tells onto one (528c)', () => {
  it.each<readonly [string, string, readonly string[]]>([
    ['by a name', 'copy(o, x);', ['o. copy']],
    ['by a name of a module', 'Util.copy(o, x);', ['o. Util.copy']],
    // Reworked in sprint 13J0's RED: the `*` entries with `settled` (loop 13, decision 560) are new.
    ['another object of the file', 'copy(o, p);', ['o. copy', 'o. -', 'p. -']],
    ['a property of it', 'copy(o.in, x);', ['o.in. copy']],
    ['what a call gives', 'copy(o, f());', ['o. copy']],
    ['from it', 'copy(x, o);', []],
    ['nothing', 'copy(o);', []],
    ['null', 'copy(o, null);', []],
    ['Object.assign, which needs no helper', 'Object.assign(o, x);', []],
  ])('%s: every name of it is open if the function is a COPY HELPER', async (_what, line, want) => {
    const before = ['const p = { q() {} };', 'const o = { a() {}, in: { b() {} } };'];
    const file = await extract('src/a.js', ...NAMES, ...before, line);
    const open = (file.typeMembers ?? []).filter((m) => m.name === '*' && m.typeFqn.endsWith('.'));
    expect(open.map((m) => `${less(file, m.typeFqn)} ${m.by ?? '-'}`)).toEqual(want);
    expect(open.every((m) => m.static && m.overwritten === true && m.fqn === undefined)).toBe(true);
  });
});

describe('the call sites (528b)', () => {
  it('names the object and what is read from it, where no nearer name hides it', async () => {
    const file = await extract(
      'src/a.ts',
      'class C { m() {} }',
      'const o = { a() {}, in: { b() {} }, C };', // 1
      'o.a();',
      'o.in.b();', // 3
      'o?.in!.b();',
      "o['in'].b();", // 5
      'function h(o: any) { o.a(); o.in.b(); }',
      'new o.C();', // 7
      'o.none();',
      'o[x].b();', // 9
    );
    expect(sites(file)).toEqual([
      '2 a on o.',
      '3 b on o. in',
      '4 b on o. in',
      '5 b on o. in',
      '7 C on o.',
    ]);
  });

  it('a JavaScript field that holds the object, and one that holds a property of it', async () => {
    const file = await extract(
      'src/a.js',
      'const o = { a() {}, in: { b() {} } };',
      'class K { constructor(p) { this.all = o; this.part = o.in; this.two = p ? o : 1; this.p = p; } }',
    );
    const fields = (file.typeMembers ?? []).filter((m) => m.typeFqn.endsWith('K#='));
    expect(fields.map((m) => `${m.name} ${less(file, value(m))}`).toSorted()).toEqual([
      'all o.',
      'p K#.(0)',
      'part o.in',
      'two ?',
    ]);
  });

  it('a name written on a variable that may be the object is not told through that variable', async () => {
    const file = await extract(
      'src/a.js',
      'const o = { a() {} };',
      'const x = cond ? o : null;',
      'x.late = other;',
      'x.late();',
    );
    expect(sites(file)).toEqual([]);
    expect(file.refSites.filter((s) => s.receiverType !== undefined)).toEqual([]);
  });

  // `o.b` may be read before the statement that writes it, when x.b is what runs.
  it('a call that stands before the write of a name an untold source may have given', async () => {
    const lines = ['const o = { ...x };', 'o.b();', 'o.b = f;', 'o.b();'];
    expect(await inBoth(sites, ...NAMES, ...lines)).toEqual([['7 b on o.'], ['7 b on o.']]);
  });
});

describe('a call on an object with an untold source, and through JavaScript variables (528b)', () => {
  it('a call in another function may run after the write that stands below it', async () => {
    const lines = ['const o = { ...x };', 'function h() { o.b(); }', 'o.b = f;'];
    expect(await inBoth(sites, ...NAMES, ...lines)).toEqual([['5 b on o.'], ['5 b on o.']]);
  });

  it('a variable that holds the object or null: what the file writes on the object counts', async () => {
    const lines = ['const o = { a() {} };', 'o.b = f;', 'const r = x ? o : null;', 'r.b();'];
    expect(sites(await extract('src/a.js', ...NAMES, ...lines))).toEqual(['7 b on o.']);
  });

  it('a variable that holds a bound function: the function (20.2.3.2)', async () => {
    const lines = ['const p = { q() {} };', 'const r = p.q.bind(p);', 'const o = { a: r };'];
    expect(ofO(await extract('src/a.js', ...NAMES, ...lines))).toEqual(['a = p.q']);
  });
});

describe('`this` in an object (514b)', () => {
  it('an arrow function has the `this` around it', async () => {
    const line = 'class K { b() {} go() { const o = { a: () => { this.b(); }, b() {} }; } }';
    const file = await extract('src/a.js', line);
    const site = file.refSites.find((s) => s.nameParts.join('.') === 'this.b');
    expect(site?.receiverObject).toBeUndefined();
  });
});

// ── loop 13, decision 560: what a call copies, and which names an object is known not to hold ──

/** `<object> <- <source> by <callee>` per entry of every name; `?` is a source the file does not tell. */
const copies = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.name === '*' && m.by !== undefined && m.typeFqn.endsWith('.'))
    .map((m) => less(file, `${m.typeFqn} <- ${m.type ?? m.module ?? '?'} by ${m.by ?? ''}`));

/** The objects that hold no function under a name they have no entry for. */
const closed = (file: ExtractedFile): string[] =>
  (file.typeMembers ?? [])
    .filter((m) => m.name === '*' && m.settled === true && m.by === undefined)
    .map((m) => less(file, m.typeFqn))
    .toSorted();

/** `<row> <name>` of each call that runs before any call has copied onto its object. */
const before = (file: ExtractedFile): string[] =>
  file.refSites
    .filter((s) => s.beforeCopies === true)
    .toSorted((a, b) => a.position.row - b.position.row)
    .map((s) => `${String(s.position.row)} ${s.nameParts.at(-1) ?? ''}`);

describe('what a call that may copy takes onto an object (loop 13, decision 560)', () => {
  const O = 'const o = { copy(a, b) { for (const k in b) a[k] = b[k]; }, a() {} };';
  const P = 'const p = { q() {} };';

  it.each<readonly [string, readonly string[], string]>([
    ['a required module', ["o.copy(o, require('./w'));"], './w'],
    ['a name of one', ["const w = require('./w');", 'o.copy(o, w);'], './w'],
    ['a namespace import', ["import * as w from './w';", 'o.copy(o, w);'], './w'],
    ['a local name of one', ["function h() { const w = require('./w'); o.copy(o, w); }"], './w'],
    ['a package', ["o.copy(o, require('w'));"], 'w'],
    ['itself', ['o.copy(o, o);'], 'o.'],
    ['another object', ['o.copy(o, p);'], 'p.'],
    ['another name of one', ['const same = p;', 'o.copy(o, same);'], 'p.'],
    ['a name a module exports', ["const { w } = require('./w');", 'o.copy(o, w);'], '?'],
    ['a property of a module', ["o.copy(o, require('./w').in);"], '?'],
    [
      'a module’s name given another value',
      ["let w = require('./w');", 'w = x;', 'o.copy(o, w);'],
      '?',
    ],
    ['a require of the file’s own', ['const require = x;', "o.copy(o, require('./w'));"], '?'],
    ['a parameter', ['function h(w) { o.copy(o, w); }'], '?'],
    [
      'a parameter named as a module is',
      ["const w = require('./w');", 'function h(w) { o.copy(o, w); }'],
      '?',
    ],
    ['what a call gives', ['o.copy(o, x());'], '?'],
    ['a default import', ["import w from './w';", 'o.copy(o, w);'], '?'],
  ])('%s', async (_what, lines, source) => {
    const told = await extract('src/a.js', O, P, 'o.copy(o, p);');
    expect(copies(told)).toEqual(['o. <- p. by o.copy']);
    const file = await extract('src/a.js', O, P, ...lines);
    expect(copies(file)).toEqual([`o. <- ${source} by o.copy`]);
  });

  it('two sources are two entries', async () => {
    const file = await extract('src/a.js', O, P, "o.copy(o, require('./w'));", 'o.copy(o, p);');
    expect(copies(file)).toEqual(['o. <- ./w by o.copy', 'o. <- p. by o.copy']);
  });

  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['both objects of a copy', [P, 'o.copy(o, p);'], ['o.', 'p.']],
    ['the one a module is copied onto', [P, "o.copy(o, require('./w'));"], ['o.']],
    ['none that no call copies', [P, 'p.q();'], []],
    [
      'not one an untold object was assigned to',
      [P, 'Object.assign(o, x);', 'o.copy(o, p);'],
      ['p.'],
    ],
    ['not one with a computed write', [P, 'p[k] = x;', 'o.copy(o, p);'], ['o.']],
    [
      'not one that spreads an untold object',
      ['const p = { ...x, q() {} };', 'o.copy(o, p);'],
      ['o.'],
    ],
    ['not one with a computed key', ['const p = { [k]: x, q() {} };', 'o.copy(o, p);'], ['o.']],
    [
      'not one that spreads such a one',
      ['const r = { ...x };', 'const p = { ...r, q() {} };', 'o.copy(o, p);'],
      ['o.'],
    ],
    [
      'not one with a computed write through another name of it',
      [P, 'const same = p;', 'same[k] = x;', 'o.copy(o, p);'],
      ['o.'],
    ],
    [
      'not one whose own method writes a computed name',
      ['const p = { q(i, v) { this[i] = v; } };', 'o.copy(o, p);'],
      ['o.'],
    ],
    [
      'not one that spreads one with a computed write',
      ['const r = {};', 'r[k] = x;', 'const p = { ...r, q() {} };', 'o.copy(o, p);'],
      ['o.'],
    ],
    [
      'not one that a parameter may copy onto',
      [P, 'function h(c) { c(p, x); }', 'o.copy(o, p);'],
      ['o.'],
    ],
    [
      'not one whose own method may copy onto it',
      ['const p = { q(x) { this.r(this, x); }, r() {} };', 'o.copy(o, p);'],
      ['o.'],
    ],
  ])('is closed: %s', async (_what, lines, want) => {
    expect(closed(await extract('src/a.js', O, 'o.copy(o, o);'))).toEqual(['o.']);
    expect(closed(await extract('src/a.js', O, ...lines))).toEqual(want);
  });

  it('an object a CommonJS file exports says whether it is closed, for a copy in another file', async () => {
    expect(closed(await extract('src/a.js', P, 'module.exports = p;'))).toEqual(['', 'p.']);
    expect(closed(await extract('src/a.js', P, 'p[k] = x;', 'module.exports = p;'))).toEqual(['']);
  });

  it('a function a CommonJS file exports says it too: it holds names of its own', async () => {
    const F = 'function f() {}';
    const exported = async (...lines: string[]): Promise<string[]> =>
      closed(await extract('src/a.js', F, 'module.exports = f;', ...lines));
    expect(await exported('f.q = f;')).toEqual(['', 'f().']);
    expect(await exported('f[k] = x;')).toEqual(['']);
    expect(await exported('mix(f, x);')).toEqual(['']);
    expect(await exported('Object.assign(f, x);')).toEqual(['']);
    expect(closed(await extract('src/a.js', 'class K {}', 'module.exports = K;'))).toEqual(['']);
  });

  it('a name the exports get outside the table is listed', async () => {
    const F = 'function f() {}';
    const table = ['exports.p = function () { this.q = f; this.n = x; };', 'exports.r = x;'];
    const onThis = await extract('src/a.js', F, ...table);
    expect(closed(onThis)).toEqual(['']);
    const names = (onThis.typeMembers ?? []).filter((m) => less(onThis, m.typeFqn) === '');
    expect(names.map((m) => m.name).toSorted()).toEqual(['*', 'n', 'p', 'q']);
    const itself = ['module.exports = f;', 'module.exports.default = module.exports;'];
    const asDefault = await extract('src/a.js', F, ...itself);
    const own = (asDefault.typeMembers ?? []).filter((m) => less(asDefault, m.typeFqn) === 'f().');
    expect(own.map((m) => `${m.name} = ${value(m)}`).toSorted()).toEqual(['* = ?', 'default = ?']);
  });

  it('TypeScript says the same', async () => {
    const O_TS = 'const o = { copy(a: any, b: any) { for (const k in b) a[k] = b[k]; }, a() {} };';
    const lines = ["import * as w from './w';", 'o.a();', 'o.copy(o, p);', 'o.copy(o, w);'];
    const file = await extract('src/a.ts', O_TS, P, ...lines);
    expect(copies(file)).toEqual(['o. <- p. by o.copy', 'o. <- ./w by o.copy']);
    expect(closed(file)).toEqual(['o.', 'p.']);
    expect(before(file)).toEqual(['3 a', '4 copy']);
  });

  it('a name whose value the file does not tell is listed; one that no call can run is not', async () => {
    const lines = [P, 'p.late = x;', 'p.n = 5;', 'o.copy(o, p);'];
    const rows = held(await extract('src/a.js', O, ...lines)).filter((row) => row.startsWith('p.'));
    expect(rows.toSorted()).toEqual(['p.* = ?', 'p.late = ?', 'p.q = p.q().']);
  });

  it('a name written on what may be any object is unknown on both', async () => {
    const lines = [P, 'function h(z) { z.late = x; }', 'o.copy(o, p);'];
    const rows = held(await extract('src/a.js', O, ...lines));
    expect(rows.filter((row) => row.includes('late')).toSorted()).toEqual([
      'o.late = ?',
      'p.late = ?',
    ]);
  });

  it.each<readonly [string, readonly string[], readonly string[]]>([
    [
      'up to the first copy, itself included',
      ['o.a();', 'o.copy(o, x);', 'o.a();'],
      ['1 a', '2 copy'],
    ],
    ['not the second copy', ['o.copy(o, x);', 'o.copy(o, x);'], ['1 copy']],
    ['a literal is copied too', ['o.copy(o, { a() {} });', 'o.a();'], ['1 copy']],
    ['no copy, nothing to say', ['o.a();', 'Object.assign(o, x);'], []],
    // Reworked in round two (review c3): row 1 runs before the branch and the loop do.
    [
      'a copy in a branch may have run after it',
      ['o.a();', 'if (x) o.copy(o, x);', 'o.a();'],
      ['1 a'],
    ],
    [
      'a copy in a loop runs again',
      ['o.a();', 'for (const y of x) { o.a(); o.copy(o, y); }'],
      ['1 a'],
    ],
    [
      'a call in a function may run at any time',
      ['function h() { o.a(); }', 'o.copy(o, x);', 'h();'],
      ['2 copy'],
    ],
    [
      'one statement copies, then calls: its calls are not told apart',
      ['o.copy(o, x), o.a();'],
      [],
    ],
    [
      'a function may have copied before the statement above it',
      ['h();', 'o.a();', 'o.copy(o, x);', 'function h() { o.copy(o, x); }'],
      [],
    ],
    [
      'what a spread brings was copied before',
      ['o.copy(o, x);', 'const p = { ...o };', 'p.a();', 'p.copy(p, x);'],
      ['1 copy'],
    ],
  ])('the calls before any copy: %s', async (_what, lines, want) => {
    expect(before(await extract('src/a.js', O, 'o.copy(o, x);'))).toEqual(['1 copy']);
    expect(before(await extract('src/a.js', O, ...lines))).toEqual(want);
  });

  it('the calls before any copy: on an object made in the function', async () => {
    const copy = 'function copy(a, b) { for (const k in b) a[k] = b[k]; }';
    const lines = [copy, 'function h() {', P, 'p.q();', 'copy(p, x);', 'p.q();', '}'];
    expect(before(await extract('src/a.js', ...lines))).toEqual(['3 q']);
  });
});

// ECMA-262 13.2.5.1: a key may be any string, the empty one and one with U+0000 included. A SYMBOL's name may be
// neither (C-MODEL's fqn grammar), so an object under such a key is named as the source can spell the key: `''`
// for the empty one, `\0` for U+0000 (12.9.4.1: the escape of it).
describe('an object under a key no SYMBOL can be named by', () => {
  it.each([...PATHS, 'src/a.tsx'])('is read as any other, its functions too (%s)', async (path) => {
    const lines = ["const o = { '': { f() {} }, a() {} };", "o[''].f();", 'o.a();'];
    const file = await extract(path, ...lines);
    expect(held(file).toSorted()).toEqual(["o. = o.''.", "o.''.f = o.''.f().", 'o.a = o.a().']);
    expect(sites(file)).toEqual(['1 f on o. ', '2 a on o.']);
    const defined = file.edges.filter((e) => e.type === 'DEFINES').map((e) => less(file, e.to.key));
    expect(defined).toEqual(expect.arrayContaining(['o.a().', "o.''.f()."]));
  });

  // The grammar takes a raw U+0000 for damage, and the file says so; what it holds is still read.
  it.each(PATHS)('a raw U+0000 is named by its escape (%s)', async (path) => {
    const lines = ["const o = { '\0x\0': { y: seen } };", 'function seen() {}', 'seen();'];
    const file = await readAny(path, ...lines);
    expect(file.syntaxError).toBe('1:13 error');
    expect(held(file)).toContain('o.\0x\0 = o.\\0x\\0.');
    expect(file.symbols.map((s) => less(file, s.fqn))).toContain('seen().');
  });

  it.each<readonly [string, ...string[]]>([
    ['an empty object', "const e = { '': {} };"],
    ['a computed key', "const e = { ['']: {} };"],
    ['double quotes', 'const e = { "": { x: 1 } };'],
    ['under another key', "const e = { a: { '': { '': { f: () => 1 } } } };"],
    ['in a function', "function h() { const e = { '': {} }; return e; }"],
    ['written after the literal', 'const e = {};', "e[''] = {};", "e[''].x = () => 1;"],
    ['a function on a function', 'function h() {}', "h[''] = {};", "h[''].x = () => 1;"],
    ['copied onto an object', 'const e = {};', "Object.assign(e, { '': {}, b() {} });"],
    ['on `this`', "class K { constructor() { this[''] = {}; this[''].x = () => 1; } }"],
    ['on a prototype', 'class K {}', "K.prototype[''] = function () {};", "K[''] = () => 1;"],
    ['what a module exports', "module.exports = { '': {} };", "exports[''] = { f() {} };"],
  ])('leaves the rest of its file read: %s', async (_what, ...lines) => {
    for (const path of PATHS) {
      const file = await extract(path, ...lines, 'function seen() {}', 'seen();');
      expect(file.symbols.map((s) => less(file, s.fqn))).toContain('seen().');
      expect(file.refSites.map((s) => s.nameParts.join('.'))).toContain('seen');
    }
  });
});
