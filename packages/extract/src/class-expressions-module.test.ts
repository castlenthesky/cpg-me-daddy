// A class expression at module level is walked (loop 13 decisions 595 and 617, owner decision 346): before,
// `const K = class { m() { g(); } }` gave a MEMBER K alone, no METHOD, no CALL and no RefSite, and its FILE
// read ready. In TypeScript, TSX and JavaScript.
//
// Every expected value is by hand, from the design the controller accepted (decision 617):
// - the bar: it is walked and named as the same class declared there. ECMA-262 15.7.14 and 15.7.15:
//   `class K {}` is `let K = class K {}`;
// - K IS the class when nothing else can be K: TYPE_DECL `K`, SYMBOL `K#`, no MEMBER K. An unnamed
//   `export default class` is `default`, as a function there is METHOD `default` (decision 444);
// - else the class has a SYMBOL of its own: under the path an assignment stores it at, as a function's
//   (BMO-263: `exports.K().`), or under the term `class`, as in a function (loop 13 decision 591).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

async function extract(source: string, path: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const bare = (file: ExtractedFile, id: string): string =>
  id.replace(`file:${file.path}:`, '').replace(`\`${file.path}\`/`, '');

const ids = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id).slice(label.length + 1))
    .toSorted();

/** `<TYPE_DECL, METHOD or MEMBER> -> <its SYMBOL>`, sorted. */
const symbols = (file: ExtractedFile, label: string): string[] =>
  file.edges
    .filter((e) => e.type === 'DEFINES' && e.from.key.startsWith(`file:${file.path}:${label}:`))
    .map((e) => `${bare(file, e.from.key).slice(label.length + 1)} -> ${bare(file, e.to.key)}`)
    .toSorted();

/** `<METHOD or MODULE> > <receiver>.<callee>` of each CALL, by what it is IN_SCOPE of, sorted. */
const callsOf = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scope = file.edges.find((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      const receiver = n.properties['receiver_text'];
      const callee = String(n.properties['callee_name']);
      const text = receiver === undefined ? callee : `${String(receiver)}.${callee}`;
      return `${bare(file, scope?.to.key ?? '').replace(/^(?:METHOD|MODULE):/, '')} > ${text}`;
    })
    .toSorted();

const typeDecl = (file: ExtractedFile, name: string) => {
  const node = file.nodes.find((n) => n.id === `file:${file.path}:TYPE_DECL:${name}`);
  if (node === undefined) throw new Error(`no TYPE_DECL ${name}: ${ids(file, 'TYPE_DECL').join()}`);
  return node;
};

/** What the name range of `node` covers in the one line `source`. */
const nameText = (node: ExtractedFile['nodes'][number], source: string): string | undefined =>
  node.nameRange && source.slice(node.nameRange.startColumn, node.nameRange.endColumn);

// Every class below has the methods m, which calls n on `this`, and n.
const C = '{ m() { this.n(); } n() {} }';

/**
 * What it is, the source, the TYPE_DECL's scope, its SYMBOL, and the text its name range covers: its own name, K's or
 * the last of the path (BMO-263); none for a class with no name, as in a function (loop 13 decision 591), nor for
 * the default one, as for METHOD `default`.
 */
type Shape = readonly [
  title: string,
  source: string,
  scope: string,
  symbol: string,
  name: string | undefined,
];

const IS_K: readonly Shape[] = [
  ['const', `const K = class ${C};`, 'K', 'K#', 'K'],
  ['let', `let K = class ${C};`, 'K', 'K#', 'K'],
  ['var', `var K = class ${C};`, 'K', 'K#', 'K'],
  ['exported', `export const K = class ${C};`, 'K', 'K#', 'K'],
  ['in parentheses', `const K = (class ${C});`, 'K', 'K#', 'K'],
  ['in two, beside a comment', `const K = ((/* why */ class ${C}));`, 'K', 'K#', 'K'],
  ['with a name of its own', `const K = class N ${C};`, 'K', 'K#', 'K'],
  ['one of several', `const a = 1, K = class ${C}, b = 2;`, 'K', 'K#', 'K'],
  ['the default export', `export default class ${C}`, 'default', 'default#', undefined],
  ['in parentheses there', `export default (class ${C});`, 'default', 'default#', undefined],
];

const STORED: readonly Shape[] = [
  [
    'module.exports',
    `module.exports = class ${C};`,
    'module.exports',
    'module.exports#',
    'exports',
  ],
  [
    'module.exports, with a name',
    `module.exports = class N ${C};`,
    'module.exports',
    'module.exports#',
    'exports',
  ],
  ['a name of exports', `exports.K = class ${C};`, 'exports.K', 'exports.K#', 'K'],
  [
    'a name of module.exports',
    `module.exports.K = class ${C};`,
    'module.exports.K',
    'module.exports.K#',
    'K',
  ],
  ['a prototype', `X.prototype.Y = class ${C};`, 'X.prototype.Y', 'X.prototype.Y#', 'Y'],
  ['a property', `X.Z = class ${C};`, 'X.Z', 'X.Z#', 'Z'],
];

const UNDER_CLASS: readonly Shape[] = [
  ['an argument', `use(class ${C});`, 'class.$class', 'class.$class#', undefined],
  ['an argument with a name', `use(class N ${C});`, 'class.N', 'class.N#', 'N'],
  ["a property's value", `const o = { V: class ${C} };`, 'class.V', 'class.V#', undefined],
  ['an element', `const a = [class ${C}];`, 'class.$class', 'class.$class#', undefined],
  ['an operand', `const a = q || class ${C};`, 'class.$class', 'class.$class#', undefined],
  ['an arm of `?:`', `const a = q ? class ${C} : q;`, 'class.$class', 'class.$class#', undefined],
  ['made at once', `const k = new (class ${C})();`, 'class.$class', 'class.$class#', undefined],
  ['a base', `class D extends (class ${C}) {}`, 'class.$class', 'class.$class#', undefined],
  ["a field's value", `class D { static V = class ${C}; }`, 'class.V', 'class.V#', undefined],
  [
    'in a static block',
    `class D { static { use(class ${C}); } }`,
    'class.$class',
    'class.$class#',
    undefined,
  ],
  ['in a block', `if (q) { use(class ${C}); }`, 'class.$class', 'class.$class#', undefined],
  [
    'in an inline function',
    `const a = [() => class ${C}];`,
    'class.$class',
    'class.$class#',
    undefined,
  ],
  [
    "in a base's call",
    `class D extends mix(class ${C}) {}`,
    'class.$class',
    'class.$class#',
    undefined,
  ],
  [
    'in a computed name',
    `class D { [k(class ${C})] = 1; }`,
    'class.$class',
    'class.$class#',
    undefined,
  ],
  [
    'in one of a class expression',
    `X.K = class { [k(class ${C})] = 1; };`,
    'class.$class',
    'class.$class#',
    undefined,
  ],
  ["a block's variable", `{ const V = class ${C}; }`, 'class.V', 'class.V#', undefined],
  ['on `this`', `this.V = class ${C};`, 'class.V', 'class.V#', undefined],
];

describe.each(['a.ts', 'a.tsx', 'a.js'])('a class expression at module level (%s)', (path) => {
  it.each([...IS_K, ...STORED, ...UNDER_CLASS])(
    '%s: %s',
    async (_title, source, scope, symbol, name) => {
      const file = await extract(source, path);
      expect(symbols(file, 'TYPE_DECL')).toContain(`${scope} -> ${symbol}`);
      expect(symbols(file, 'METHOD')).toEqual([
        `${scope}.m -> ${symbol}m().`,
        `${scope}.n -> ${symbol}n().`,
      ]);
      expect(callsOf(file)).toContain(`${scope}.m > this.n`);
      // `this` in m is an instance of this very class, which declares n (decision 496).
      const site = file.refSites.find((s) => s.nameParts.join('.') === 'this.n');
      expect(bare(file, site?.thisMethod ?? '-')).toBe(`${symbol}n().`);
      expect(ids(file, 'STATEMENT')).toContain(`${scope}.m:0`);
      expect(nameText(typeDecl(file, scope), source)).toBe(name);
      expect(file.syntaxError).toBeUndefined();
    },
  );

  it.each(IS_K.slice(0, 8))('K is the class, and no MEMBER beside it: %s', async (_t, source) => {
    const file = await extract(source, path);
    expect(ids(file, 'TYPE_DECL')).toEqual(['K']);
    // Each of several declarators is what it is in a statement of its own (loop 13 decision 628).
    expect(ids(file, 'MEMBER')).toEqual(source.includes('a = 1') ? ['a', 'b'] : []);
  });

  it.each([
    ['export const K = class {};', 'K', true],
    ['export default class {}', 'default', true],
    ['const K = class {};\nexport { K };', 'K', true],
    ['const K = class {};', 'K', false],
    // As the function of `exports.K = function () {}` is (BMO-263).
    ['exports.K = class {};', 'exports.K', false],
  ])('is exported as a class declared there is: %s', async (source, name, exported) => {
    expect(typeDecl(await extract(source, path), name).properties['exported']).toBe(exported);
  });

  // As METHOD f of `const f = () => {}` and METHOD exports.K of `exports.K = function () {}`.
  it.each([
    ['const K = class {};', 'K', 'const K = class {};'],
    ['export const K = class {};', 'K', 'export const K = class {};'],
    ['const a = f(), K = class {}, b = 1;', 'K', 'K = class {}'],
    ['export default class {}', 'default', 'export default class {}'],
    ['exports.K = class {};', 'exports.K', 'class {}'],
    ['use(q, class N {});', 'class.N', 'class N {}'],
  ])('stands where its declaration does: %s', async (source, name, text) => {
    const { range } = typeDecl(await extract(source, path), name);
    expect(source.slice(range?.startColumn, range?.endColumn)).toBe(text);
  });

  // As two functions there are: `module.exports().` and `` module.`exports~1`(). ``.
  it('two stored at one path have a SYMBOL each', async () => {
    const source = `if (a) module.exports = class ${C}; else module.exports = class ${C};`;
    const file = await extract(source, path);
    const [one, other] = ['module.exports#', 'module.`exports~1`#'];
    expect(symbols(file, 'TYPE_DECL').map((line) => line.split(' -> ')[1])).toEqual([one, other]);
    const sites = file.refSites.filter((s) => s.nameParts.join('.') === 'this.n');
    expect(sites.map((s) => bare(file, s.thisMethod ?? '-'))).toEqual([
      `${one}n().`,
      `${other}n().`,
    ]);
  });

  it('its base has the name the code has', async () => {
    const source = [
      'class A extends class {} {}',
      'class B extends class N {} {}',
      'X.K = class N { static S = class extends N {}; static T = class extends N.S {}; };',
    ].join('\n');
    const file = await extract(source, path);
    const names = file.nodes
      .filter((n) => n.label === 'TYPE_DECL')
      .map((n) => [n.properties['name'], n.properties['base_names']]);
    expect(names).toEqual(
      expect.arrayContaining([
        ['A', ['$class']],
        ['B', ['N']],
        ['S', ['N']],
        ['T', ['N.S']],
      ]),
    );
  });

  it('two that no path names have a SYMBOL each', async () => {
    const file = await extract(`use(class ${C}, class ${C}, class N ${C}, class N ${C});`, path);
    expect(symbols(file, 'TYPE_DECL').map((line) => line.split(' -> ')[1])).toEqual([
      'class.$class#',
      'class.`$class~1`#',
      'class.N#',
      'class.`N~1`#',
    ]);
    expect(ids(file, 'METHOD')).toHaveLength(8);
  });

  it('declares every member a declared class does, and one inside another', async () => {
    const body = [
      '{',
      '  constructor() { a(); }',
      '  get p() { return b(); }',
      '  static s() { c(); }',
      '  h = () => { d(); };',
      '  v = e();',
      '  static { f(); }',
      '  #q() { g(); }',
      '  [i()]() {}',
      '  In = class { m() { j(); } };',
      '}',
    ].join('\n');
    const file = await extract(`const K = class ${body};\n`, path);
    const twin = await extract(`class K ${body}\n`, path);
    const calls = [
      '$root > e',
      '$root > f',
      '$root > i',
      'K.#q > g',
      'K.constructor > a',
      'K.h > d',
      'K.p > b',
      'K.s > c',
      'class.In.m > j',
    ];
    expect(callsOf(file)).toEqual(calls);
    expect(callsOf(twin)).toEqual(calls);
    expect(symbols(file, 'METHOD')).toEqual(symbols(twin, 'METHOD'));
    expect(symbols(file, 'MEMBER')).toEqual(symbols(twin, 'MEMBER'));
  });

  it('lists its members, bases and `extends` site as a declared class', async () => {
    const file = await extract('const K = class extends B { m() {} static s() {} f = 1; };', path);
    expect(
      file.typeMembers?.filter((m) => m.typeFqn.endsWith('/K#')).map((m) => [m.name, m.static]),
    ).toEqual([
      ['m', false],
      ['s', true],
      ['f', false],
    ]);
    expect(file.typeBases).toEqual([{ typeFqn: `\`${path}\`/K#`, bases: ['B'], complete: true }]);
    expect(file.refSites.filter((s) => s.kind === 'base').map((s) => s.nameParts)).toEqual([['B']]);
  });

  it('keeps what stands beside it in its statement', async () => {
    const file = await extract(`const a = f(), K = class ${C}, b = g();`, path);
    expect(callsOf(file)).toEqual(['$root > f', '$root > g', 'K.m > this.n']);
  });

  it("a CALL's text is the code's, whatever the class is called", async () => {
    const source = `X.K = class N { static s() {} m() { N.s(); new N(); N.p.q(); } };`;
    expect(callsOf(await extract(source, path))).toEqual([
      'X.K.m > N',
      'X.K.m > N.p.q',
      'X.K.m > N.s',
    ]);
  });

  it('a syntax error in it is told by the FILE, and the rest of it read, as in a declared class', async () => {
    const body = '{ m() { g(; } n() {} }';
    const file = await extract(`const K = class ${body};\nconst J = class ${C};`, path);
    const twin = await extract(`class K ${body};\nclass J ${C};`, path);
    expect(file.syntaxError).toMatch(/^1:/);
    expect(ids(file, 'METHOD')).toEqual(['J.m', 'J.n', 'K.m', 'K.n']);
    expect(ids(file, 'METHOD')).toEqual(ids(twin, 'METHOD'));
    expect(ids(file, 'MEMBER')).toEqual([]);
  });

  // `exports.K = function () { g(; }` and `use(function () { g(; })` are METHODs: the grammar recovered.
  it.each([
    ['exports.K = class { m() { g(; } n() {} };', 'exports.K'],
    ['use(class { m() { g(; } n() {} });', 'class.$class'],
  ])('one the grammar recovered in is read, and the FILE says so: %s', async (source, scope) => {
    const file = await extract(source, path);
    expect(file.syntaxError).toMatch(/^1:/);
    expect(ids(file, 'METHOD')).toEqual([`${scope}.m`, `${scope}.n`]);
  });

  // As a function there is (decision 416).
  it('one that is an argument of a statement the grammar gave up on is left out, and the FILE says so', async () => {
    const file = await extract(`use(class { m() {} } @@ );\nconst J = class ${C};`, path);
    expect(file.syntaxError).toMatch(/^1:/);
    expect(ids(file, 'METHOD')).toEqual(['J.m', 'J.n']);
  });
});

// Decision 617, Q1: each condition, alone, makes K more than the class: MEMBER `K.` and `class.K#`.
describe('K is not only the class', () => {
  const TWO = `var K = class ${C}; var K = class { o() {} };`;
  it.each([
    ['written again', 'a.ts', `let K = class ${C}; K = q;`],
    ['written again', 'a.js', `let K = class ${C}; K = q;`],
    ['written in a function', 'a.js', `let K = class ${C}; function f() { K = q; }`],
    ['written by a loop', 'a.js', `let K = class ${C}; for (K of q);`],
    ['written by a loop over keys', 'a.js', `let K = class ${C}; for (K in q);`],
    ['written by an array pattern', 'a.js', `let K = class ${C}; [K] = q;`],
    ['written by an object pattern', 'a.js', `let K = class ${C}; ({ K } = q);`],
    ['written by a renaming pattern', 'a.js', `let K = class ${C}; ({ a: K } = q);`],
    ['written by a rest', 'a.js', `let K = class ${C}; [{ b: [...K] }] = q;`],
    ['declared, then given it', 'a.js', `let K; K = class ${C};`],
    ['given it by `??=`', 'a.js', `let K; K ??= class ${C};`],
    ['annotated', 'a.ts', `const K: Ctor = class ${C};`],
    ['declared twice', 'a.js', TWO],
    ['declared twice, in a block', 'a.js', `var K = class ${C}; if (q) { var K = q; }`],
    ['a variable of a function of its name', 'a.js', `var K = class ${C}; function K() {}`],
  ])('%s (%s)', async (_title, path, source) => {
    const file = await extract(source, path);
    expect(symbols(file, 'TYPE_DECL')).toContain('class.K -> class.K#');
    expect(ids(file, 'TYPE_DECL')).not.toContain('K');
    expect(ids(file, 'METHOD')).toEqual(expect.arrayContaining(['class.K.m', 'class.K.n']));
    expect(callsOf(file)).toContain('class.K.m > this.n');
  });

  it.each([
    ['written again', 'a.js', `let K = class ${C}; K = q;`],
    ['annotated', 'a.ts', `const K: Ctor = class ${C};`],
    ['a type of its name', 'a.ts', `const K = class ${C}; type K = string;`],
    ['an interface of its name', 'a.ts', `const K = class ${C}; interface K { p: string }`],
  ])('the variable stays the MEMBER `K.`: %s (%s)', async (_title, path, source) => {
    const file = await extract(source, path);
    expect(symbols(file, 'MEMBER')).toContain('K -> K.');
    expect(symbols(file, 'TYPE_DECL')).toContain('class.K -> class.K#');
  });

  // A name of its own comes first, as in a function (loop 13 decision 591).
  it('a class with another name of its own has that one', async () => {
    const file = await extract(`let K = class N ${C}; K = q;`, 'a.js');
    expect(symbols(file, 'TYPE_DECL')).toEqual(['class.N -> class.N#']);
    expect(symbols(file, 'MEMBER')).toEqual(['K -> K.']);
  });

  it('declared twice: a class each', async () => {
    const file = await extract(TWO, 'a.js');
    expect(symbols(file, 'METHOD')).toEqual(
      expect.arrayContaining([expect.stringMatching(/ -> class\.K#m\(\)\.$/)]),
    );
    expect(symbols(file, 'METHOD').filter((s) => s.includes('class.`K~1`#'))).toHaveLength(1);
  });

  // 15.7.15: the class's own name is a binding no write of the variable reaches; the variable is the same
  // class or another value, and `class K { static { K = q } }` is the declared twin.
  it('a class whose own name is K is K#, written again or not', async () => {
    const file = await extract(`let K = class K ${C}; K = q;`, 'a.js');
    expect(symbols(file, 'TYPE_DECL')).toEqual(['K -> K#']);
  });
});

describe('the names a class expression reads', () => {
  it("its own name is the class's, over a declaration of the module", async () => {
    const source = 'X.K = class N { m() { N.s(); } static s() {} };\nclass N { static s() {} }';
    const file = await extract(source, 'a.js');
    const site = file.refSites.find((s) => s.nameParts.at(-1) === 's');
    // No code can spell the name of the class at X.K, so it is never read as the module's N.
    expect(site?.nameParts).toEqual(['X/K', 's']);
  });

  it('its own name is a type there too', async () => {
    const source = 'const K = class N { o!: N; m() { this.o.n(); } n() {} r(k: N) { k.n(); } };';
    const file = await extract(source, 'a.ts');
    const sites = file.refSites.filter((s) => s.kind === 'call');
    expect(sites.map((s) => [s.nameParts.join('.'), s.receiverType])).toEqual([
      ['this.o.n', 'K'],
      ['k.n', 'K'],
    ]);
  });

  it.each([
    ["a block's variable", '{ const y = q; use(class { m() { y(); } }); }'],
    ["a catch's", 'try {} catch (y) { use(class { m() { y(); } }); }'],
    ["a function's, in a field", 'class D { f = ((y) => [class { m() { y(); } }])(q); }'],
  ])("%s name is never read as the module's", async (_title, source) => {
    const file = await extract(`${source}\nfunction y() {}`, 'a.js');
    const [site] = file.refSites.filter(
      (s) => s.kind === 'call' && (s.nameParts[0] ?? '').startsWith('y'),
    );
    expect(site).toBeDefined();
    expect(site?.nameParts[0] === 'y' && site.boundLocally !== true).toBe(false);
  });

  // ECMA-262 15.7.14: a member's computed name runs where the class stands. So on master, which walked nothing
  // else of the class: these are its sites, by their ids, and they stay.
  it.each([
    ["a field's", 'class D { V = class { [this.a()]() {} a() {} }; a() {} }', 'D#a().'],
    [
      "a static block's",
      'class D { static { use(class { [this.a()]() {} a() {} }); } static a() {} }',
      'D#a().',
    ],
    [
      "one of the class's that holds it",
      'X.K = class { f = class { [this.a()]() {} a() {} }; a() {} };',
      'X.K#a().',
    ],
  ])('`this` in its computed names is the one around it: %s', async (_title, source, want) => {
    const file = await extract(source, 'a.js');
    const sites = file.refSites.filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'a');
    expect(sites.map((s) => [s.nameParts[0], bare(file, s.thisMethod ?? '-')])).toEqual([
      ['this', want],
    ]);
  });

  it('a name in its computed names is the one of the place around it', async () => {
    const source =
      'function y() {} { const y = q; use(class { [y()]() {} [`${y()}`] = 1; m() {} }); }';
    const file = await extract(source, 'a.js');
    const calls = file.refSites.filter((s) => s.kind === 'call');
    expect(calls.map((s) => [bare(file, s.id), s.nameParts, s.boundLocally])).toEqual([
      ['CALL:$root:0', ['use'], undefined],
      ['CALL:$root:1', ['y'], true],
      ['CALL:$root:2', ['y'], true],
    ]);
  });

  it("the class's own name in its computed names, and in those of a class in it, is the class", async () => {
    const source = [
      'X.K = class N { [N.s()]() {} f = class { [N.s()]() {} }; static s() {} };',
      'class N { static s() {} }',
    ].join('\n');
    const file = await extract(source, 'a.js');
    const calls = file.refSites.filter((s) => s.kind === 'call');
    expect(calls.map((s) => bare(file, s.receiverObject ?? '-'))).toEqual(['X.K#', 'X.K#']);
  });

  it('a member access keeps its text where its head is read otherwise', async () => {
    const source = 'X.K = class N { m() { use(N.a.b); N.a.b.c(); } };';
    const calls = callsOf(await extract(source, 'a.js'));
    expect(calls).toEqual(['X.K.m > N.a.b.c', 'X.K.m > use']);
  });
});

// Found in the unit's own review, after the implementation: each was wrong there and is pinned here.
describe('its own name keeps what the code says of it', () => {
  it.each(['a.js', 'a.jsx', 'a.tsx'])('`<N/>` and `{ N }` use the class: %s', async (path) => {
    const source = 'exports.K = class N { r() { return <N/>; } q() { return { N }; } };';
    const file = await extract(source, path);
    const uses = file.refSites
      .filter((s) => s.kind === 'reference' && s.nameParts.join() === 'exports/K')
      .map((s) => [bare(file, s.nodeId), s.position.column]);
    expect(uses).toEqual([
      ['METHOD:exports.K.r', source.indexOf('<N/>') + 1],
      ['METHOD:exports.K.q', source.indexOf('{ N }') + 2],
    ]);
  });

  it('the property of `{ N }` is N, which an importer writes', async () => {
    const source = 'exports.K = class N { static init() { module.exports = { N }; } };';
    const { exports: table } = await extract(source, 'a.js');
    expect(table?.entries.map(({ name }) => name).toSorted()).toEqual(['K', 'N']);
  });

  it.each([
    ['its own name', 'X.K = class N { m(a = N) {} };', 'N'],
    ['its own name, K the class', 'const K = class N { m(a = N) {} };', 'N'],
    ['a name of the block', '{ let z = 1; X.K = class { m(a = z) {} }; }', 'z'],
    ['a class', 'X.K = class { static p = class { m(a = N.z) {} }; }; const N = class {};', 'N.z'],
  ])("a parameter's default is the code's text: %s", async (_title, source, text) => {
    const file = await extract(source, 'a.js');
    const params = file.nodes.filter((n) => n.label === 'PARAM');
    expect(params.map((n) => n.properties['default'])).toEqual([text]);
    const methods = file.nodes.filter((n) => n.label === 'METHOD');
    expect(methods.map((n) => n.properties['signature'])).toEqual([
      expect.stringContaining(`a = ${text}`),
    ]);
  });
});

// Found by the unit's own mutants, after the implementation.
describe('what stands beside it and in it', () => {
  it.each([
    ['an interface', 'interface N { n(): void }'],
    ['a type', 'type N = string;'],
    ['a class', 'class N { z() {} }'],
  ])('%s of its own name in a method keeps its SYMBOL', async (_title, decl) => {
    for (const block of [decl, `{ ${decl} }`]) {
      const file = await extract(`use(class N { m() { ${block} } });`, 'a.ts');
      expect(symbols(file, 'TYPE_DECL').map((line) => line.split(' -> ')[1])).toEqual([
        'class.N#',
        'class.N#m().N#',
      ]);
    }
  });

  it('a declarator with a syntax error is a MEMBER whose value is not read (decision 95)', async () => {
    const file = await extract('const K = ) class { m() {} };', 'a.js');
    expect([ids(file, 'TYPE_DECL'), ids(file, 'MEMBER')]).toEqual([[], ['K']]);
    expect(file.syntaxError).toBeDefined();
  });

  it('an `export` of several gives each of its names', async () => {
    const { exports: table } = await extract('export const A = class {}, B = class {};', 'a.js');
    expect(table?.entries.map(({ name }) => name)).toEqual(['A', 'B']);
  });

  it('one the file exports by no name is not exported', async () => {
    const file = await extract('function N() {} export { N }; use(class N {});', 'a.js');
    expect(typeDecl(file, 'class.N').properties['exported']).toBe(false);
  });

  it('those of one statement are in the order of the code', async () => {
    const source = 'const a = f(class A { m() {} }), K = class { m() {} };';
    const file = await extract(source, 'a.js');
    const nodes = file.nodes.filter((n) => n.label === 'TYPE_DECL');
    expect(nodes.map((n) => n.properties['name'])).toEqual(['A', 'K']);
    const members = (file.typeMembers ?? []).filter(({ kind }) => kind === 'method');
    expect(members.map((m) => bare(file, m.fqn ?? '-'))).toEqual(['class.A#m().', 'K#m().']);
  });

  it('the name of the class around it is that class', async () => {
    const file = await extract('class D { static x = class { m() { q(D); } }; }', 'a.js');
    const uses = file.refSites.filter(({ kind }) => kind === 'reference');
    expect(uses.map(({ nameParts }) => nameParts.join('.'))).toContain('D');
  });

  // A method that may run before `n.go()` may give n another value (ECMA-262 15.7.14: its scope is the block).
  it.each([
    ['nothing written', 'use(class { set() { q(n, z); } });', true],
    [
      'written in a class in it, before another name',
      'use(class { static f = class { set() { n = q; } }; k() { z = 1; } });',
      false,
    ],
  ])('the block around it reads what its methods write: %s', async (_title, inside, isTold) => {
    const source = `class P { go() {} } { let n = new P(), z; ${inside} n.go(); }`;
    const file = await extract(source, 'a.js');
    const [site] = file.refSites.filter(
      ({ kind, nameParts }) => kind === 'call' && nameParts.at(-1) === 'go',
    );
    expect(site).toBeDefined();
    expect(site?.receiverType !== undefined).toBe(isTold);
  });

  it.each([
    ['with (o) { q; }', []],
    ['with (o) { new N(1); }', ['']],
  ])(
    'constructed with anything by a `with` that spells its own name: %s',
    async (inside, names) => {
      const file = await extract(`const K = class N { m() { ${inside} } };`, 'a.js');
      const uses = (file.typeMembers ?? []).filter((m) => m.typeFqn.endsWith('K#new'));
      expect(uses.map((m) => m.name)).toEqual(names);
    },
  );
});

describe('a class expression at module level (TypeScript only)', () => {
  it.each([
    ['`satisfies`', `const K = class ${C} satisfies Ctor;`, 'K'],
    ['a decorator', `const K = @d class ${C};`, 'K'],
    ['`export =`', `export = class ${C};`, 'class.$class'],
    ['`as`, which gives it a type', `const K = class ${C} as Ctor;`, 'class.K'],
    ["an enum's value", `enum E { A = 1, B = k(class ${C}) }`, 'class.$class'],
    ["an exported enum's", `export enum E { A = k(class ${C}) }`, 'class.$class'],
    ["a class's decorator", `@d(class ${C}) class X {}`, 'class.$class'],
    ["an exported class's", `@d(class ${C}) export class X {}`, 'class.$class'],
    ['after `export`', `export @d(class ${C}) class X {}`, 'class.$class'],
    ["a member's decorator", `class X { @d(class ${C}) p = 1; }`, 'class.$class'],
  ])('%s: %s', async (_title, source, scope) => {
    const file = await extract(source, 'a.ts');
    expect(ids(file, 'METHOD')).toEqual([`${scope}.m`, `${scope}.n`]);
  });

  it('a parameter property is a MEMBER, and gives a receiver its type', async () => {
    const source = 'const K = class { constructor(private r: Repo) {} m() { this.r.find(); } };';
    const file = await extract(source, 'a.ts');
    expect(symbols(file, 'MEMBER')).toEqual(['K.r -> K#r.']);
    expect(file.refSites.find((s) => s.nameParts.at(-1) === 'find')?.receiverType).toBe('Repo');
  });
});
