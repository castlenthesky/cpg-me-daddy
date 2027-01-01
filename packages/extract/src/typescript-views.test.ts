// Loop 13, sprint 13V (loop 13 decisions 601 and 628): a call whose callee stands in parentheses is a call of what is
// in them, and each declarator of a `const`, `let` or `var` is what it is in a statement of its own. In TypeScript, TSX
// and JavaScript. Before: `(f)()` and `new (A)()` gave no CALL, and `const a = () => f(), b = 1` neither a METHOD nor a
// MEMBER, with the calls of a's body in the MODULE and nothing to say so.
//
// Every expected value is by hand, from the language:
// - ECMA-262 13.2.9.2: a parenthesized expression gives what is in it, a Reference too, so `(o.m)()` is a call of m on
//   o; 13.16.1: a comma gives the last of its values; 19.2.1.1 and 13.3.6.1: `(eval)(x)` is a direct eval and
//   `(0, eval)(x)` is none. In TypeScript `!`, `as T`, `<T>f`, `satisfies T` and `f<T>` leave nothing at run time;
// - 14.3.1.2 and 14.3.2.1: the declarators of a list are evaluated one after the other, each binding its own name. So
//   `const a = 1, b = 2;` is `const a = 1; const b = 2;`.
// The twins state both whole: the same code in the plain form, no name of it moved, tells the same.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractOutcome, ExtractRequest } from './contract';
import { createExtractor } from './extractor';
import { unwrapValues } from './typescript-views';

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

async function outcomeOf(
  source: string,
  path: string,
  budget?: ExtractRequest['budget'],
): Promise<ExtractOutcome> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
      ...(budget === undefined ? {} : { budget }),
    });
  } finally {
    parsed.handle.release();
  }
}

async function extract(source: string, path: string): Promise<ExtractedFile> {
  const outcome = await outcomeOf(source, path);
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
  return outcome.file;
}

type Node = ExtractedFile['nodes'][number];
type Range = NonNullable<Node['nameRange']>;

/** What `range` covers in `source`. */
function textAt(source: string, range: Range | undefined): string | undefined {
  if (range === undefined) return undefined;
  const lines = source.split('\n').slice(range.startRow, range.endRow + 1);
  const last = lines.length - 1;
  lines[last] = (lines[last] ?? '').slice(0, range.endColumn);
  lines[0] = (lines[0] ?? '').slice(range.startColumn);
  return lines.join('\n');
}

const bare = (file: ExtractedFile, id: string): string =>
  id.replace(`file:${file.path}:`, '').replace(`\`${file.path}\`/`, '');

const names = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id).slice(label.length + 1))
    .toSorted();

/** `<METHOD or MODULE> > <receiver>.<callee>/<arguments>` of each CALL, in order of place. */
const calls = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL')
    .toSorted(
      ({ range: a }, { range: b }) =>
        (a?.startRow ?? 0) - (b?.startRow ?? 0) ||
        (a?.startColumn ?? 0) - (b?.startColumn ?? 0) ||
        (b?.endColumn ?? 0) - (a?.endColumn ?? 0),
    )
    .map((n) => {
      const scope = file.edges.find((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      const { receiver_text: receiver, callee_name: callee, args_count: args } = n.properties;
      const text =
        receiver === undefined ? String(callee) : `${String(receiver)}.${String(callee)}`;
      const where = bare(file, scope?.to.key ?? '').replace(/^(?:METHOD|MODULE):/, '');
      return `${where} > ${text}/${String(args)}`;
    });

/** The same calls with no scope. */
const callees = (file: ExtractedFile): string[] => calls(file).map((c) => c.replace(/^.* > /, ''));

// What a rewrite of the source itself changes: where a thing ends, and the digests of its text.
const PLACE = new Set(['body_hash', 'revision_id', 'range', 'name_range']);
// A list of declarators is one statement and its twin several, so in a function the tier is not compared.
const TIER_NODE = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN']);
const TIER_EDGE = new Set(['CFG', 'CDG', 'CONTAINS', 'HAS_CALL']);

const kept = (properties: Readonly<Record<string, unknown>> | undefined) =>
  Object.entries(properties ?? {})
    .filter(([key]) => !PLACE.has(key))
    .toSorted(([a], [b]) => (a < b ? -1 : 1));

/** All that an extract tells, but where a node ends: nodes, edges, sites with their place, exports. */
function told(file: ExtractedFile, { isTiered = true } = {}): string[] {
  return [
    ...file.nodes
      .filter((n) => isTiered || !TIER_NODE.has(n.label))
      .map((n) => JSON.stringify([n.label, n.id, kept(n.properties), n.nameRange ?? null])),
    ...file.edges
      .filter((e) => isTiered || !TIER_EDGE.has(e.type))
      .map((e) => JSON.stringify([e.type, e.from.key, e.to.key, kept(e.properties)])),
    ...file.refSites.map((s) => JSON.stringify(s)),
    JSON.stringify([file.exports, file.typeMembers, file.typeBases]),
  ].toSorted();
}

const PATHS = ['a.ts', 'a.tsx', 'a.js'];
const TYPED = ['a.ts', 'a.tsx'];

// ── Functions ──

/** A function that is bound with something around it, and what is left without that: the same length. */
type Bound = readonly [written: string, plain: string, isTyped?: boolean];
const BOUND: readonly Bound[] = [
  ['const f = ((a) => g(a));', 'const f =  (a) => g(a) ;'],
  ['const f = (((a) => g(a)));', 'const f =   (a) => g(a)  ;'],
  ['const f = (function (a) { return g(a); });', 'const f =  function (a) { return g(a); } ;'],
  ['const f = (async (a) => { await g(a); });', 'const f =  async (a) => { await g(a); } ;'],
  ['const f = (/* why */ (a) => g(a));', 'const f =            (a) => g(a) ;'],
  ['const f = (function* (a) { g(a); });', 'const f =  function* (a) { g(a); } ;'],
  ['const f = ((a) => g(a)) as T;', 'const f =  (a) => g(a)      ;', true],
  ['const f = ((a) => g(a)) as unknown as T;', 'const f =  (a) => g(a)                 ;', true],
  ['const f = ((a) => g(a)) satisfies T;', 'const f =  (a) => g(a)             ;', true],
  ['const f = ((a) => g(a))!;', 'const f =  (a) => g(a)  ;', true],
  ['const f = function (a) { g(a); } as T;', 'const f = function (a) { g(a); }     ;', true],
  [
    'const f = async function (a) { g(a); } as T;',
    'const f = async function (a) { g(a); }     ;',
    true,
  ],
];

describe.each(PATHS)('a function with something around it, bound to a name (%s)', (path) => {
  const rows = BOUND.filter(([, , isTyped]) => isTyped !== true || path !== 'a.js').map(
    ([written, plain]) => [written, plain] as const,
  );

  it.each(rows)('is a METHOD with its calls: %s', async (written) => {
    const file = await extract(written, path);
    expect(names(file, 'METHOD')).toEqual(['f']);
    expect(names(file, 'MEMBER')).toEqual([]);
    expect(calls(file)).toEqual(['f > g/1']);
  });

  it.each(rows)('and tells what the function alone does: %s', async (written, plain) => {
    expect(plain).toHaveLength(written.length);
    for (const wrap of [
      (code: string) => code,
      (code: string) => `export ${code}`,
      (code: string) => `function outer() { ${code} f(1); }`,
    ]) {
      const [got, want] = [await extract(wrap(written), path), await extract(wrap(plain), path)];
      expect(told(got)).toEqual(told(want));
    }
  });

  it('so is one that `export default` gives', async () => {
    const file = await extract('export default ((a) => g(a));', path);
    expect(names(file, 'METHOD')).toEqual(['default']);
    expect(calls(file)).toEqual(['default > g/1']);
    expect(file.exports?.entries).toEqual([{ name: 'default', local: 'default' }]);
  });

  it.each([
    // A function has a `this` of its own, an arrow that of the method (ECMA-262, FunctionEnvironmentRecord).
    [
      'class C { m() { const f = (function () { this.n(); }); f(); } n() {} }',
      'class C { m() { const f =  function () { this.n(); } ; f(); } n() {} }',
    ],
    [
      'class C { m() { const f = (() => { this.n(); }); f(); } n() {} }',
      'class C { m() { const f =  () => { this.n(); } ; f(); } n() {} }',
    ],
    // A `let` can get another value: a MEMBER, in parentheses or not.
    ['let f = ((a) => g(a)); f = h;', 'let f =  (a) => g(a) ; f = h;'],
    ['var f = ((a) => g(a)); f = h;', 'var f =  (a) => g(a) ; f = h;'],
  ])('and is what it is without: %s', async (written, plain) => {
    expect(told(await extract(written, path))).toEqual(told(await extract(plain, path)));
  });

  it('a `let` is no METHOD', async () => {
    const file = await extract('let f = ((a) => g(a)); f = h;', path);
    expect([names(file, 'METHOD'), names(file, 'MEMBER')]).toEqual([[], ['f']]);
  });

  it('a function in its code is one too (hono`s defineHandler)', async () => {
    const file = await extract(
      'const f = ((a) => { const run = () => g(a); return run(); });',
      path,
    );
    expect(names(file, 'METHOD')).toEqual(['f', 'f.run']);
    expect(calls(file)).toEqual(['f.run > g/1', 'f > run/0']);
  });

  it('and so is one in it that has something around it too', async () => {
    const file = await extract('const f = ((a) => { const h = ((b) => g(b)); h(a); });', path);
    expect(names(file, 'METHOD')).toEqual(['f', 'f.h']);
    expect(calls(file)).toEqual(['f.h > g/1', 'f > h/1']);
  });

  it.each(['const f = (a) => g(a);', 'const f = function (a) { g(a); };', 'let x = (a);'])(
    'the tree itself when there is nothing to take away: %s',
    async (source) => {
      if (!isWorkspacePath(path)) throw new Error(path);
      const parsed = await service.parse({ key: path, text: source });
      if (!parsed.ok) throw new Error(parsed.error.message);
      try {
        expect(unwrapValues(parsed.handle.root)).toBe(parsed.handle.root);
      } finally {
        parsed.handle.release();
      }
    },
  );

  it.each([
    'const f = (0, () => g(1));',
    'const f = (c ? () => g(1) : h);',
    'const f = (() => g(1))();',
  ])(
    'a value that is no function, or one that is chosen or called, is none: %s',
    async (source) => {
      expect(names(await extract(source, path), 'METHOD')).not.toContain('f');
    },
  );

  it('nothing is read from damaged code', async () => {
    const file = await extract('const f = ((a) => g(a) b);', path);
    expect(names(file, 'METHOD')).toEqual([]);
    expect(file.syntaxError).toBeDefined();
  });
});

describe.each(TYPED)('a function under a cast that `export default` gives (%s)', (path) => {
  it('is its METHOD', async () => {
    const file = await extract('export default ((a) => g(a)) as T;', path);
    expect(names(file, 'METHOD')).toEqual(['default']);
    expect(calls(file)).toEqual(['default > g/1']);
  });
});

// What f() answers is what the type of f says: under `as T` what T says, and under `!` and `satisfies` its own (tsc's
// checker, 5.9.3). `any` says nothing, as for a callee (typescript-views.ts, CALLEES).
describe.each(TYPED)(
  'the declared return type of a function with something around it (%s)',
  (path) => {
    it.each([
      ['((): B => g())', 'B'],
      ['((): B => g())!', 'B'],
      ['((): B => g()) satisfies T', 'B'],
      ['((): B => g()) as any', 'B'],
      ['((): B => g()) as T', undefined],
      ['((): B => g()) as unknown as () => C', undefined],
      ['((): B => g()) as any as T', undefined],
      ['((): B => g()) as T as any', undefined],
      ['(((): B => g()) as T)!', undefined],
      ['((): string => g()) as T', undefined],
    ])('%s', async (value, type) => {
      const file = await extract(`const f = ${value};`, path);
      expect(names(file, 'METHOD')).toEqual(['f']);
      expect(file.returnTypes).toEqual([
        { fqn: `\`${path}\`/f().`, ...(type === undefined ? {} : { returnType: type }) },
      ]);
    });
  },
);

it('the declared return type is not read under the old assertion', async () => {
  const file = await extract('const f = <T>((): B => g());', 'a.ts');
  expect(file.returnTypes).toEqual([{ fqn: '`a.ts`/f().' }]);
});

it('a function under the old assertion is one in a .ts file', async () => {
  const file = await extract('const f = <T>((a) => g(a));', 'a.ts');
  expect(names(file, 'METHOD')).toEqual(['f']);
});

// ── Callees ──

/** The call, and each CALL it gives: `<receiver>.<callee>/<arguments>`. */
type Call = readonly [source: string, ...calls: string[]];

const CALLS: readonly Call[] = [
  ['(f)(1)', 'f/1'],
  ['((f))(1, 2)', 'f/2'],
  ['(/* a */ f /* b */)()', 'f/0'],
  ['(f) /* a */ (1)', 'f/1'],
  ['(f) // a\n (1)', 'f/1'],
  ['(f)?.(1)', 'f/1'],
  ['(o.run)(1)', 'o.run/1'],
  ['(o.p.run)()', 'o.p.run/0'],
  ['(o?.run)()', 'o.run/0'],
  ['(o)["run"]()'],
  ['(f)`x${1}y`', 'f/2'],
  ['new (A)(1)', 'A/1'],
  ['new (A)', 'A/0'],
  ['new /* a */ (ns.A)()', 'ns.A/0'],
  ['(0, f)(1)', 'f/1'],
  ['(0, ns.f)(1)', 'ns.f/1'],
  ['(0, ns.f)`x`', 'ns.f/1'],
  ['new (0, ns.A)()', 'ns.A/0'],
  ['(g(1), h(), f)()', 'f/0', 'g/1', 'h/0'],
  ['((0, f))()', 'f/0'],
  ['(0, (f))()', 'f/0'],
  ['(eval)("1")', 'eval/1'],
  ['(f)((g)(1))', 'f/1', 'g/1'],
  ['(f)(1)(2)', 'f/1'],
  ['((f)(1))(2)', 'f/1'],
  ['(o.run)().b()', '(o.run)().b/0', 'o.run/0'],
  // Minified, and with the other line end.
  ['new(A)(1)', 'A/1'],
  ['new(A)', 'A/0'],
  ['(f) // a\r\n(1)', 'f/1'],
  // An argument function is a METHOD of the call (decision 416), whose calls are its own.
  ['(0, o.each)((x) => g(x))', 'o.each/1', 'g/1'],
];

/** With the types of TypeScript. */
const TYPED_CALLS: readonly Call[] = [
  ['(f as any)(1)', 'f/1'],
  ['(f as unknown as T)(1)', 'f/1'],
  ['(f satisfies T)(1)', 'f/1'],
  ['(f!)(1)', 'f/1'],
  ['(f)!(1)', 'f/1'],
  ['(f as T)?.(1)', 'f/1'],
  ['(f as T)<string>(1)', 'f/1'],
  ['(f<string>)(1)', 'f/1'],
  ['(o.run as T)(1)', 'o.run/1'],
  ['((o as P).run)()', '(o as P).run/0'],
  ['(0, f as T)(1)', 'f/1'],
  ['new (A as any)(1)', 'A/1'],
  ['new (ns.A as unknown as T)(1)', 'ns.A/1'],
  // The grammar reads the next two as an operation on `(f)`, less than string, greater than `(1)`.
  ['!(f)<string>(1)', 'f/1'],
  ['typeof (0, f)<string>(1)', 'f/1'],
];

/** Which of several values it calls, or a value that no name has, is not told: no CALL of the call itself. */
const NO_CALLS: readonly Call[] = [
  ['(0, eval)("1")'],
  ['(c ? f : g)()'],
  ['(f || g)()'],
  ['(f ?? g)()'],
  ['(c, d ? f : g)()'],
  ['(v = f)()'],
  ['(a[0])()'],
  ['(function () {})()'],
  ['(() => 1)()'],
  ['new (class {})()'],
  ['new (c ? A : B)()'],
  ['(g(1))()', 'g/1'],
  ['new (g(1))()', 'g/1'],
];

describe.each(PATHS)('a callee in parentheses (%s)', (path) => {
  const rows = path === 'a.js' ? CALLS : [...CALLS, ...TYPED_CALLS];
  it.each(rows)('%s', async (source, ...want) => {
    const file = await extract(`${source};`, path);
    expect(callees(file)).toEqual(want);
    expect(file.syntaxError).toBeUndefined();
  });

  it.each(rows.filter(([, call]) => call !== undefined))(
    'its CALL is the whole of the call as written: %s',
    async (source, first) => {
      const file = await extract(`  ${source};`, path);
      const name = first
        ?.replace(/\/\d+$/, '')
        .split('.')
        .at(-1);
      const texts = file.nodes
        .filter((n) => n.label === 'CALL' && n.properties['callee_name'] === name)
        .map((n) => textAt(`  ${source};`, n.range));
      // `(f)(1)(2)`, `((f)(1))(2)` and `(o.run)().b()` call what the first call gives.
      const whole =
        /^\(?(\(f\)\(1\))\)?\(2\)$/.exec(source)?.[1] ?? source.replace(/^(?:!|typeof )/, '');
      expect(texts).toContain(name === 'b' ? '(o.run)().b()' : whole);
    },
  );

  it.each(NO_CALLS)('as before, no CALL of its own: %s', async (source, ...want) => {
    expect(callees(await extract(`${source};`, path))).toEqual(want);
  });

  it.each(['(f g)();', '(f +)();', 'new (f g)();'])(
    'nothing is read from damaged code: %s',
    async (source) => {
      const file = await extract(source, path);
      expect(callees(file)).toEqual([]);
      expect(file.syntaxError).toBeDefined();
    },
  );
});

describe.each(PATHS)('a callee in parentheses, where more reads it than its call (%s)', (path) => {
  // What tsc writes for a call of an import, awaited: one CALL, the await's.
  it.each<readonly [code: string, callee: string, receiver: string | undefined]>([
    ['await (f)(1)', 'f', undefined],
    ['await (0, lib.f)(1)', 'f', 'lib'],
    ['await ((f))(1)', 'f', undefined],
    ...(path === 'a.js'
      ? []
      : ([
          ['await (f as any)(1)', 'f', undefined],
          ['await (f)<string>(1)', 'f', undefined],
        ] as const)),
  ])('an awaited call: %s', async (code, callee, receiver) => {
    const source = `async function h() { return ${code}; }`;
    const file = await extract(source, path);
    const [call, ...others] = file.nodes.filter((n) => n.label === 'CALL');
    expect(others).toEqual([]);
    expect(call?.properties).toMatchObject({ callee_name: callee, kind: 'await', args_count: 1 });
    expect(call?.properties['receiver_text']).toBe(receiver);
    expect(textAt(source, call?.range)).toBe(code);
  });

  it.each([
    ['(0, o.each)((x) => f(x));', 'each()'],
    ['new (0, ns.A)(() => f(1));', 'A()'],
    ['(o.each)(function (x) { f(x); });', 'each()'],
    ...(path === 'a.js' ? [] : [['(o.each as any)((x) => f(x));', 'each()']]),
  ])('its argument is a METHOD named by the call: %s', async (source, method) => {
    const file = await extract(source, path);
    expect(names(file, 'METHOD')).toEqual([method]);
    expect(calls(file)).toContain(`${method} > f/1`);
  });

  it.each([
    ['((f)(1).run)(2, 3)', ['f/1', 'run/2']],
    ['((g)(1), f)(2, 3)', ['f/2', 'g/1']],
    ['(0, (o.make)(1).run)(2, 3)', ['make/1', 'run/2']],
  ])('one in what stands in the parentheses is read so too: %s', async (code, called) => {
    const file = await extract(`${code};`, path);
    const found = file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => `${String(n.properties['callee_name'])}/${String(n.properties['args_count'])}`);
    expect(found.toSorted()).toEqual(called);
  });

  // `a..b` leaves an ERROR in the tree, and `if (p {` a `)` that is missing, which no named node shows.
  it.each(['a..b();', 'if (p { h(); }'])(
    'a function with a syntax error has no statement tier, as with the plain call: %s',
    async (damage) => {
      const [tiered, damaged, plain] = await Promise.all(
        ['(f)(1);', `(f)(1); ${damage}`, `f(1); ${damage}`].map(async (code) => {
          const file = await extract(`function g() { ${code} }`, path);
          return names(file, 'STATEMENT').length;
        }),
      );
      expect([tiered, damaged, plain]).toEqual([1, 0, 0]);
    },
  );

  it('a function that a comma stores before the call is one too', async () => {
    const file = await extract('const o = {}; (o.cb = () => f(1), g)();', path);
    expect(names(file, 'METHOD')).toEqual(['o.cb']);
    expect(calls(file)).toEqual(['$root > g/0', 'o.cb > f/1']);
  });
});

describe.each(['a.ts'])('a callee in parentheses, in TypeScript alone (%s)', (path) => {
  it.each<Call>([
    ['(<any>f)(1)', 'f/1'],
    ['(<T>o.run)(1)', 'o.run/1'],
    ['new (<any>A)()', 'A/0'],
  ])('%s', async (source, ...want) => {
    expect(callees(await extract(`${source};`, path))).toEqual(want);
  });

  it('a type that is not there', async () => {
    const file = await extract('(f as )();', path);
    expect(callees(file)).toEqual([]);
    expect(file.syntaxError).toBeDefined();
  });
});

// Each name stands where it does in the plain form; a space stands for what is around it.
const WRAPPED = [
  'class A { m() { return (this.n)(1); } n(v) { return (g)(v); } }',
  'const o = { run() { return (g)(1); } };',
  'function g(v) { return v; }',
  'function make() { return new (A)(); }',
  'function all(cb, v) {',
  '  (cb)(v); (o.run)(); (g)((v) => (g)(v));',
  '  const a = new (A)(), b = 1; (a.m)(); a.m();',
  '  if ((g)(v)) { (g)`x`; } else { return (g)(b); }',
  '  for (const x of (g)(v)) (g)(x);',
  '  return ((g))(v) + (g)?.(v);',
  '}',
  '(all)(g, 1); (make)().m(); new (A)().m();',
  '',
].join('\n');

// The receiver of `(make)().m()` is written as the source has it, spaces and parentheses included.
const clean = (rows: string[]): string[] =>
  rows.map((row) => row.replaceAll(/"receiver_text","[^"]*"/g, (t) => t.replaceAll(/[ ()]/g, '')));

describe.each(PATHS)('the call without its parentheses is its twin (%s)', (path) => {
  it('and tells the same, but for where its CALL starts', async () => {
    const plain = WRAPPED.replaceAll(/\(\(([\w.]+)\)\)(?=\()/g, '  $1  ').replaceAll(
      /\(([\w.]+)\)(?=[(`]|\?\.)/g,
      ' $1 ',
    );
    expect(plain).toHaveLength(WRAPPED.length);
    expect(plain).not.toMatch(/\([\w.]+\)[(`]/);
    const [file, twin] = [await extract(WRAPPED, path), await extract(plain, path)];
    expect(clean(told(file))).toEqual(clean(told(twin)));
    // By line: 2, 1, 0, 1, 0, 4, 3, 3, 2, 2, 0, 5.
    expect(calls(file)).toHaveLength(23);
  });
});

// ── Declarators ──

/** The declarators under `head` in one statement, and each in its own; no name of them moves. */
function twins(head: string, parts: readonly string[]): readonly [several: string, single: string] {
  const indent = ' '.repeat(head.length + 1);
  return [
    `${head} ${parts.join(`,\n${indent}`)};`,
    parts.map((part) => `${head} ${part};`).join('\n'),
  ];
}

/** What it is, what the statement starts with, its declarators, and their METHODs, TYPE_DECLs and MEMBERs. */
type List = readonly [
  what: string,
  head: string,
  parts: readonly string[],
  declared: { METHOD?: string[]; TYPE_DECL?: string[]; MEMBER?: string[] },
];

const LISTS: readonly List[] = [
  [
    'functions',
    'const',
    [
      'a = () => f(1)',
      'b = function () { return a(); }',
      'c = async (x) => b(x)',
      'd = function* () {}',
    ],
    { METHOD: ['a', 'b', 'c', 'd'] },
  ],
  ['a function first', 'const', ['a = () => f(1)', 'n = f(2)'], { METHOD: ['a'], MEMBER: ['n'] }],
  ['a function last', 'const', ['n = f(2)', 'a = () => f(1)'], { METHOD: ['a'], MEMBER: ['n'] }],
  ['exported', 'export const', ['a = () => f(1)', 'n = 2'], { METHOD: ['a'], MEMBER: ['n'] }],
  ['let', 'let', ['n', 'm = f(1)', 'k = m'], { MEMBER: ['k', 'm', 'n'] }],
  ['var', 'var', ['n = 1', 'm = f(n)'], { MEMBER: ['m', 'n'] }],
  ['exported var', 'export var', ['n = 1', 'm'], { MEMBER: ['m', 'n'] }],
  [
    'a function in a var',
    'var',
    ['g = function () { return f(1); }', 'h = 1'],
    { MEMBER: ['g', 'h'] },
  ],
  ['beside a pattern', 'const', ['{ u, v: [w] } = f(1)', 'a = () => u'], { METHOD: ['a'] }],
  ['beside an exported pattern', 'export const', ['[u] = f(1)', 'n = 1'], { MEMBER: ['n'] }],
  [
    'a class',
    'const',
    ['K = class { m() { return f(1); } }', 'n = new K()', 'L = class extends K {}'],
    { TYPE_DECL: ['K', 'L'], METHOD: ['K.m'], MEMBER: ['n'] },
  ],
  [
    'an exported class',
    'export const',
    ['K = class { m() {} }', 'n = 1'],
    { TYPE_DECL: ['K'], METHOD: ['K.m'], MEMBER: ['n'] },
  ],
  [
    'the names in the next one',
    'const',
    ['a = (x) => x', 'n = a(1)', 'b = () => a(n)'],
    { METHOD: ['a', 'b'], MEMBER: ['n'] },
  ],
];

/** `<name> <whether it is exported>` of each METHOD and MEMBER of `source`. */
const exportedIn = async (source: string, path: string): Promise<string[]> =>
  (await extract(source, path)).nodes
    .filter((n) => n.label === 'METHOD' || n.label === 'MEMBER')
    .map((n) => `${String(n.properties['name'])} ${String(n.properties['exported'])}`);

describe.each(PATHS)('several declarators in one statement (%s)', (path) => {
  it.each(LISTS)('declare what each does: %s', async (_what, head, parts, declared) => {
    const [several] = twins(head, parts);
    const file = await extract(several, path);
    for (const label of ['METHOD', 'TYPE_DECL', 'MEMBER'] as const) {
      expect([label, names(file, label)]).toEqual([label, declared[label] ?? []]);
    }
  });

  it.each(LISTS)('tell what a statement for each does: %s', async (_what, head, parts) => {
    const [several, single] = twins(head, parts);
    expect(told(await extract(several, path))).toEqual(told(await extract(single, path)));
  });

  // An object`s functions, a function run where it stands, an argument of a call: each a METHOD (decisions 415 and 416).
  it('and so for what is in their values', async () => {
    const [several, single] = twins('const', [
      'o = { run() { return f(1); }, go: () => o.run() }',
      'n = (() => f(2))()',
      'k = f(() => f(3))',
      'j = [() => class { m() { f(4); } }]',
    ]);
    const file = await extract(several, path);
    expect(names(file, 'METHOD')).toEqual(expect.arrayContaining(['o.go', 'o.run']));
    expect(told(file)).toEqual(told(await extract(single, path)));
  });

  it('a call is in the function whose code it is in, not in the MODULE', async () => {
    const file = await extract('const a = () => f(1), n = g(), b = () => { h(); };', path);
    expect(calls(file)).toEqual(['a > f/1', '$root > g/0', 'b > h/0']);
  });

  it('each stands where its declarator does', async () => {
    const source = 'export const a = () => 1, K = class {},\n  /* c */ n = 2;';
    const file = await extract(source, path);
    const places = file.nodes
      .filter((n) => ['METHOD', 'TYPE_DECL', 'MEMBER'].includes(n.label))
      .map((n) => [n.label, textAt(source, n.range), textAt(source, n.nameRange)]);
    expect(places).toEqual([
      ['METHOD', 'a = () => 1', 'a'],
      ['TYPE_DECL', 'K = class {}', 'K'],
      ['MEMBER', 'n = 2', 'n'],
    ]);
  });

  it('one declarator keeps the range of its statement', async () => {
    const source = 'export const a = () => 1;\nconst n = 2;';
    const { nodes } = await extract(source, path);
    const texts = nodes
      .filter((n) => n.label === 'METHOD' || n.label === 'MEMBER')
      .map((n) => textAt(source, n.range));
    expect(texts).toEqual(['export const a = () => 1;', 'const n = 2;']);
  });

  it('each is exported as the statement is, or by its name', async () => {
    expect(await exportedIn('export const a = () => 1, n = 1;', path)).toEqual([
      'a true',
      'n true',
    ]);
    expect(await exportedIn('const a = () => 1, n = 1;', path)).toEqual(['a false', 'n false']);
    expect(await exportedIn('const a = () => 1, n = 1;\nexport { n };', path)).toEqual([
      'a false',
      'n true',
    ]);
  });

  it('damage inside one of them is damage of that one', async () => {
    const [several, single] = twins('const', ['a = () => { f(; }', 'b = () => 2', 'n = g(3)']);
    const file = await extract(several, path);
    expect(file.syntaxError).toBeDefined();
    expect(names(file, 'METHOD')).toEqual(['a', 'b']);
    expect(names(file, 'MEMBER')).toEqual(['n']);
    expect(calls(file)).toContain('$root > g/1');
    expect(told(file)).toEqual(told(await extract(single, path)));
  });

  it('nothing is read from a damaged list', async () => {
    const file = await extract('const a = () => 1 @, b = () => 2;', path);
    expect([...names(file, 'METHOD'), ...names(file, 'MEMBER')]).toEqual([]);
    expect(file.syntaxError).toBeDefined();
  });

  it('but a class in one, whose methods and calls are its own', async () => {
    const file = await extract('const A = class { m() { f(1); } } @, n = g(2, 2);', path);
    expect(names(file, 'TYPE_DECL')).toEqual(['A']);
    expect(calls(file)).toEqual(['A.m > f/1', '$root > g/2']);
    expect(file.syntaxError).toBeDefined();
  });

  it('and no call in one is lost, though it starts with the name of a function', async () => {
    const file = await extract('var f, n = g(1) @, m = 2;\nfunction f() {}', path);
    expect(names(file, 'METHOD')).toEqual(['f']);
    expect(callees(file)).toEqual(['g/1']);
    expect(file.syntaxError).toBeDefined();
  });
});

const LISTS_IN_CODE: readonly (readonly [what: string, before: string, after: string])[] = [
  ['a function', 'function outer(p) {\n', '\n}'],
  ['a block in it', 'function outer(p) { if (p) {\n', '\n} }'],
  ['a callback in it', 'function outer(p) { p.map((q) => {\n', '\nreturn q; }); }'],
  ['a case in it', 'function outer(p) { switch (p) { case 1:\n', '\n} }'],
  ['a function in a function', 'function outer(p) { function inner() {\n', '\n} }'],
  ['a method', 'class C { m(p) {\n', '\n} }'],
  ['a method of a class in a function', 'function outer(p) { class C { m() {\n', '\n} } }'],
  ['a function of an object', 'const o = { m(p) {\n', '\n} };'],
  ['a function in a class field', 'class C { x = () => {\n', '\n}; }'],
  ['an argument at the top level', 'p.map((q) => {\n', '\nreturn q; });'],
  ['an array of functions in it', 'function outer(p) { return [() => {\n', '\n}]; }'],
];

describe.each(PATHS)('several declarators in the code of a function (%s)', (path) => {
  const PARTS = [
    'i = () => f(1)',
    'n = f(2)',
    'j = function (x) { const k = () => i(x), l = 1; return k(); }',
  ];

  it.each(LISTS_IN_CODE)(
    'tell what a statement for each does: %s',
    async (_what, before, after) => {
      const [several, single] = twins('const', PARTS);
      const file = await extract(`${before}${several}${after}`, path);
      const twin = await extract(`${before}${single}${after}`, path);
      expect(told(file, { isTiered: false })).toEqual(told(twin, { isTiered: false }));
      const methods = names(file, 'METHOD').map((name) => name.split('.').at(-1));
      expect(methods).toEqual(expect.arrayContaining(['i', 'j', 'k']));
    },
  );

  it('each function is a METHOD, with the calls of its code', async () => {
    const file = await extract(
      'function g() { const i = () => f(1), n = f(), j = () => i(); return j(n); }',
      path,
    );
    expect(names(file, 'METHOD')).toEqual(['g', 'g.i', 'g.j']);
    expect(names(file, 'MEMBER')).toEqual([]);
    expect(calls(file)).toEqual(['g.i > f/1', 'g > f/0', 'g.j > i/0', 'g > j/1']);
  });

  it('a budget that stops at one of them stops the walk', async () => {
    const source = 'function g() { const i = () => { f(1); }, j = () => 2; }';
    const answers = new Set<string>();
    for (let maxNodes = 1; maxNodes <= 12; maxNodes += 1) {
      const outcome = await outcomeOf(source, path, { maxNodes });
      answers.add(outcome.kind === 'ok' ? names(outcome.file, 'METHOD').join(' ') : outcome.kind);
    }
    expect([...answers]).toEqual(['truncated', 'g g.i g.j']);
  });

  it('each function stands where its declarator does', async () => {
    const source = 'function g() { const i = () => f(1), n = 2, j = () => f(2); }';
    const { nodes } = await extract(source, path);
    const texts = nodes.filter((n) => n.label === 'METHOD').map((n) => textAt(source, n.range));
    expect(texts).toEqual([source, 'i = () => f(1)', 'j = () => f(2)']);
  });

  it('a list in the head of a `for` is one part of it', async () => {
    const file = await extract(
      'function g() { for (let i = 0, n = f(1); i < n; i++) { f(i); } }',
      path,
    );
    expect(calls(file)).toEqual(['g > f/1', 'g > f/1']);
    // The head's start and its step, and the statement in it.
    expect(names(file, 'STATEMENT')).toHaveLength(3);
  });

  // A function in a callback of outer is `outer.i` (decision 399).
  it('in a default too, whose code is the function`s (loop 13 decision 622)', async () => {
    const list = 'const i = () => f(1), n = f(2, 2); i();';
    const file = await extract(`function outer(p = q.map(() => { ${list} })) {}`, path);
    expect(names(file, 'METHOD')).toEqual(['outer', 'outer.i', 'outer.map()']);
    expect(calls(file)).toEqual([
      'outer > q.map/1',
      'outer.i > f/1',
      'outer.map() > f/2',
      'outer.map() > i/0',
    ]);
  });

  it('its statement has the calls of the values, and not those of the functions', async () => {
    const source = 'function g() { const i = () => f(1), n = h(), j = () => i(); }';
    const file = await extract(source, path);
    const held = file.edges
      .filter((e) => e.type === 'HAS_CALL' && e.from.key.includes(':STATEMENT:'))
      .map((e) => file.nodes.find((n) => n.id === e.to.key)?.properties['callee_name']);
    expect(names(file, 'STATEMENT')).toEqual(['g:0']);
    expect(held).toEqual(['h']);
  });

  it('a list with no function is a statement as before', async () => {
    const file = await extract('function g() { const n = f(1), m = f(n); return m; }', path);
    expect(names(file, 'METHOD')).toEqual(['g']);
    expect(calls(file)).toEqual(['g > f/1', 'g > f/1']);
    expect(names(file, 'STATEMENT')).toHaveLength(1);
  });
});

// No METHOD is declared there (a function in a block at the top level is a gap), so a call in one is the MODULE's.
describe.each(PATHS)('several declarators where no function is a METHOD (%s)', (path) => {
  it.each([
    ['a block', '{ ', ' }'],
    ['an if', 'if (p) { ', ' }'],
    ['a try', 'try { ', ' } catch {}'],
    ['a case', 'switch (p) { case 1: ', ' }'],
    ['a loop', 'for (const x of p) { ', ' }'],
    ['a static block', 'class C { static { ', ' } }'],
    ['a function in an array', 'const o = [() => { ', ' }];'],
    ['a function in an array of a field', 'class C { x = [() => { ', ' }]; }'],
  ])('no call is lost: %s', async (_what, before, after) => {
    const list = 'const i = () => f(1), n = f(2, 2); i();';
    const file = await extract(`${before}${list}${after}`, path);
    expect(names(file, 'METHOD')).toEqual([]);
    expect(callees(file)).toEqual(['f/1', 'f/2', 'i/0']);
  });

  it('no call is lost: the head of a `for`', async () => {
    const file = await extract('for (const a = () => f(1), n = f(2, 2); a(); ) {}', path);
    expect(calls(file)).toEqual(['$root > f/1', '$root > f/2', '$root > a/0']);
  });
});

// 14.3.2.1: `var f;` evaluates to nothing, and 16.1.7 gives f the function before any statement runs.
describe.each(PATHS)('a `var` of a name that a function has (%s)', (path) => {
  it.each(['var f;', 'var f, n = 1;', 'var n = 1, f;'])('is that function: %s', async (list) => {
    for (const declared of ['function f() {}', 'async function f() {}', 'function* f() {}']) {
      const file = await extract(`${list} ${declared}`, path);
      expect(names(file, 'METHOD')).toEqual(['f']);
      expect(names(file, 'MEMBER')).toEqual(list.includes('n') ? ['n'] : []);
    }
  });

  it('is a variable too when it has a value, or stands beside no such function', async () => {
    const file = await extract('var f = 1, g, h; function f() {} { function g() {} }', path);
    expect(names(file, 'MEMBER')).toEqual(['f', 'g', 'h']);
  });
});

describe.each(TYPED)('several declarators with types (%s)', (path) => {
  it.each([
    ['const', ['a: () => number = () => f(1)', 'n: number = 2', 'b = (x: string): void => {}']],
    ['export const', ['a = <T,>(x: T): T => x', 'n = 2 as const']],
  ] as const)('tell what a statement for each does: %s %j', async (head, parts) => {
    const [several, single] = twins(head, parts);
    const file = await extract(several, path);
    expect(told(file)).toEqual(told(await extract(single, path)));
    expect(names(file, 'MEMBER')).toContain('n');
  });

  // Nothing of a `declare const` is a node; what the file exports is told.
  it.each(['declare const', 'export declare let'])('%s: as a statement for each', async (head) => {
    const [several, single] = twins(head, ['n: number', 'a: () => void']);
    expect(told(await extract(several, path))).toEqual(told(await extract(single, path)));
  });
});

describe('several `require` declarators in a CommonJS file (decision 338 F1, F2 and F4)', () => {
  it.each([
    ['names', 'var', ["a = require('./a')", "b = require('./b')"], ['./a', './b']],
    [
      'beside other values',
      'const',
      ["a = require('./a')", 'n = f(1)', 'g = () => a.run()'],
      ['./a'],
    ],
    [
      'patterns and members',
      'const',
      ["{ a, b: c } = require('./a')", "d = require('./b').d"],
      ['./a', './b'],
    ],
  ] as const)(
    'are IMPORTs, as in a statement for each: %s',
    async (_what, head, parts, modules) => {
      const [several, single] = twins(head, parts);
      const file = await extract(several, 'main.js');
      const imports = file.nodes.filter((n) => n.label === 'IMPORT');
      expect(imports.map((n) => n.properties['source_text'])).toEqual(modules);
      expect(callees(file).filter((callee) => callee.startsWith('require'))).toEqual([]);
      expect(told(file)).toEqual(told(await extract(single, 'main.js')));
    },
  );

  it.each([
    ['no spaces', "var{run}=require('./a'),b=require('./b');", ['./a', './b']],
    ['`require` in parentheses', "const a = (require)('./a'); (require)('./b');", ['./a', './b']],
    ['behind a comma', "const a = (0, require)('./a');", ['./a']],
  ])('are IMPORTs: %s', async (_what, source, modules) => {
    const file = await extract(source, 'main.js');
    const imports = file.nodes.filter((n) => n.label === 'IMPORT');
    expect(imports.map((n) => n.properties['source_text'])).toEqual(modules);
    expect(callees(file)).toEqual([]);
  });

  it('a `require` that the same list makes is one', async () => {
    const [several, single] = twins('const', [
      'require = createRequire(import.meta.url)',
      "a = require('./a')",
    ]);
    const head = "import { createRequire } from 'node:module';\n";
    const file = await extract(head + several, 'main.mjs');
    const imports = file.nodes.filter((n) => n.label === 'IMPORT');
    expect(imports.map((n) => n.properties['source_text'])).toEqual(['node:module', './a']);
    expect(callees(file)).toEqual(['createRequire/1']);
    expect(told(file)).toEqual(told(await extract(head + single, 'main.mjs')));
  });

  it('a `require` in a function, or in a module, is a CALL as before', async () => {
    const list = "const a = require('./a'), b = require('./b');";
    for (const source of [`function g() { ${list} }`, `import './c';\n${list}`]) {
      expect(callees(await extract(source, 'main.js'))).toEqual(['require/1', 'require/1']);
    }
  });
});

// ── Time ──

describe('comments after a parenthesis', () => {
  // A pattern that can match a row of them in several ways tries each: 16 s and more for these.
  it.each([
    ['a row of slashes', `f() ${'/'.repeat(46)}\nx;`],
    ['comments side by side', `f()\n${'/** a */\n'.repeat(31)}x;`],
    ['a row of slashes after new', `new ${'/'.repeat(46)}\nF;`],
  ])('take no time: %s', async (_what, source) => {
    await extract('(f)();', 'a.js');
    const start = performance.now();
    await extract(source, 'a.js');
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
