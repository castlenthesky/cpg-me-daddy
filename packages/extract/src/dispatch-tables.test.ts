// Loop 13, sprint 13K: what the readers of constructor-uses.ts, javascript-receivers.ts and python-flow.ts do at
// node kinds and in cases that no other test of the package reached (the survivors of the sprint's sabotage).
// Every expected value is worked out by hand from the rules in the three files' headers, contract.ts, ECMA-262 and
// the Python reference, never from running code, and every row holds before the sprint too:
// - ECMA-262 15.7.14: a computed member name is evaluated outside the class body's own `this`; B.3.2: a function in
//   a block is a variable of the function around it, too; 13.5.1.2, 13.5.7: only `delete` takes a property away;
// - ECMA-262 20.1.2.22: `Object.seal(o)` gives o; 16.2.3: the name after `export * as` is only exported;
// - Python 6.2.4, 6.14: a comprehension's first iterable and a lambda's defaults run in the scope around it.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { FlowEvent } from './cfg/types';
import type { ExtractedFile, SyntaxNode, TypeMember } from './contract';
import { createExtractor } from './extractor';
import { pythonFlow } from './python-flow';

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

const extract = (source: string, path = 'a.js'): Promise<ExtractedFile> =>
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

const short = (text: string): string => text.replace(/`a\.[jt]s`\//, '').replaceAll('`', '');
const typeOf = ({ type, path = [] }: TypeMember): string =>
  type === undefined ? '?' : [short(type), ...path].join(' ');

/** `<owner> <name> [<type>]`, sorted; `by` left out. */
const uses = async (source: string, path?: string): Promise<string[]> =>
  ((await extract(`class C { constructor(a) {} }\n${source}\n`, path)).typeMembers ?? [])
    .filter((m) => /^\*new|#(?:new|super)$/.test(m.typeFqn))
    .map((m) => {
      const value = /^\(\d*\)$/.test(m.name) ? ` ${typeOf(m)}` : '';
      return `${short(m.typeFqn)} ${m.name || '-'}${value}`;
    })
    .toSorted();

/** What each call of `m` carries: the class and the fields read, or `-`. */
const held = async (source: string): Promise<string[]> =>
  (await extract(source)).refSites
    .filter((s) => s.kind === 'call' && s.nameParts.at(-1) === 'm')
    .map(({ receiverType, receiverTypes, receiverPath = [] }) =>
      [...(receiverTypes ?? [receiverType ?? '-']), ...receiverPath].map(short).join(' '),
    );

const entries = async (owner: string, source: string): Promise<readonly TypeMember[]> =>
  ((await extract(source)).typeMembers ?? []).filter((m) => short(m.typeFqn) === owner);
const entryText = (m: TypeMember): string =>
  `${m.name || '-'}: ${m.fqn === undefined ? typeOf(m) : short(m.fqn)}${m.certain === true ? ' certain' : ''}`;

/** `!a`: a raise with `unbound` a. */
const eventText = (event: FlowEvent): string => {
  if (event.kind === 'raise') return `!${event.unbound ?? ''}`;
  if (event.kind === 'call') return `call:${event.call.text}`;
  if (event.kind === 'def') return `${event.definite ? 'def' : 'may'}:${event.name}`;
  return `${event.kind}:${event.name}`;
};

describe('constructor-uses.ts: what is no use of a class', () => {
  it.each([
    // The module is an ESCAPE (MODULES); C here is only the name it is exported under.
    ['the name of an exported namespace', "export * as C from './c.js';", ['*new/c *']],
    ['a module a `var` imports', "var M = require('./m.js');", []],
  ])('%s', async (_what, source, want) => {
    expect(await uses(source)).toEqual(want);
  });

  it('the type of a class, in a cast', async () => {
    expect(await uses('const v = q() as typeof C;', 'a.ts')).toEqual([]);
  });

  it('an abstract class with a base is a subclass, as any other', async () => {
    const source = 'abstract class S extends C { constructor() { super(q()); } }';
    expect(await uses(source, 'a.ts')).toEqual(['C#new () S#', 'S#super (0) ?', 'S#super super']);
  });
});

describe('javascript-receivers.ts: what a call of `m` may run in', () => {
  const IMPORT = "import { X, Y } from './x.js';\n";

  it.each([
    ['a sealed object is the object', 'const x = Object.seal(new X()); x.m();', 'X'],
    ['one of two classes of a name', 'function f() { class Z {} class Z {} new Z().m(); }', '-'],
    ['an object or a number', 'const x = c ? new X() : 5; x.m();', '-'],
    // Each literal keeps x under a property of its own, so x is GIVEN: its INSTANCE is named.
    ['kept in two literals by name', 'const x = new X(), o = { x }, p = { x }; x.m();', 'x.='],
    // x holds the field f of an object of an imported class: no owner lists what is written on that.
    ['the field read written', 'const a = new X(), x = a.f; x.k = g; x.k.m();', '-'],
    [
      'the name called written, not the field',
      'const a = new X(), x = a.f; x.m = g; x.k.m();',
      'X f k',
    ],
    // No owner lists the fields of a class the file imports.
    ['m written on a field', 'const x = new X(); x.f.m = g; x.f.m();', '-'],
    // f.g is no one field of C, so nothing lists what is written on it.
    [
      'm written through another name for this',
      'class C { go() { const self = this; self.f.g.m = q(); this.f.g.m(); } }',
      '-',
    ],
    ['a class by a name declared twice', 'var Z = X; var Z = q(X); const x = new Z(); x.m();', '-'],
    ['a class taken from an object', 'const { Z } = q(); const x = new Z(); x.m();', 'Z'],
  ])('%s', async (_what, source, want) => {
    expect(await held(IMPORT + source)).toEqual([want]);
  });

  it('a name that a function in a block has too', async () => {
    expect(await held('function f(c) { if (c) { function x() {} } x = new Y(); x.m(); }')).toEqual([
      '-',
    ]);
  });
});

describe('javascript-receivers.ts: the entries', () => {
  const X = "import { X, Y } from './x.js';\nfunction g() {}\n";

  // `*=` lists no name written on a function itself.
  it.each([
    ['its own name', '(function h() { h.k = q(); })();'],
    ['a variable that holds only it', 'const h = () => {}; h.k = q();'],
  ])('a name written on a function, by %s', async (_what, source) => {
    expect(await entries('*=', source)).toEqual([]);
  });

  it('`this` in a computed member name is the one outside the class', async () => {
    const source = `${X}class D { go() { class C { [(this.f = new X())]() {} } } }`;
    expect((await entries('D#=', source)).map(entryText)).toEqual(['f: X']);
    expect(await entries('D#go().C#=', source)).toEqual([]);
  });

  it('a comment is no parameter of a constructor', async () => {
    const source = 'class C { constructor(/* one */ p) { this.f = p; } }';
    expect((await entries('C#=', source)).map(entryText)).toEqual(['f: C# (0) certain']);
  });

  it.each([
    // Any name of x may be the object stored.
    ['a name the file does not tell', 'const x = new X(); x[c] = new Y(); x.m();', '*: Y'],
    [
      'an object made by the second of two declarators',
      'const n = 1, x = new X(); x.m = g; x.m();',
      'm: g(). certain',
    ],
    ['a name read, not deleted', 'const x = new X(); x.m = g; !x.m; x.m();', 'm: g(). certain'],
  ])('%s', async (_what, source, want) => {
    const all = await entries('f().x.=', `${X}function f(c) { ${source} }`);
    expect(all.map(entryText)).toEqual(['-: X', want]);
  });

  // The first in the text: the declaration's own name, not the one inside its value.
  it('an INSTANCE two variables are given at once is named by the first', async () => {
    const source = `${X}function f() { let a; const x = (a = new X()); x.m = g; x.m(); }`;
    expect((await entries('f().x.=', source)).map((m) => m.name)).toEqual(['', 'm']);
    expect(await entries('f().a.=', source)).toEqual([]);
  });

  // The constructor may keep the object in a field of what it is given, and call back before the write.
  it('given an object with `this` in it, its constructor may run code first: not certain', async () => {
    const source = `${X}class C { constructor() { const x = new X({ c: this }); x.m = g; this.x = x; } }`;
    const all = await entries('C#constructor().x.=', source);
    expect(all.map(entryText)).toEqual(['-: X', 'm: g().']);
  });

  it('a name written with a value the file does not tell is `overwritten`', async () => {
    const source = `${X}function f() { const x = new X(); x.m = q(); x.m(); }`;
    const [, written] = await entries('f().x.=', source);
    expect(written).toMatchObject({ name: 'm', kind: 'property', overwritten: true });
  });
});

/** The `receiverType` of each call `this.m()`, else `X` where its class or OBJECT answers it. */
const thisCalls = async (source: string): Promise<string[]> =>
  (await extract(source)).refSites
    .filter((s) => s.kind === 'call' && s.nameParts.join('.') === 'this.m')
    .map((s) => (s.receiverType === undefined ? 'its own' : short(s.receiverType)));

const ofThis = async (source: string): Promise<string[]> =>
  (await entries('this.=', source)).map(entryText);

describe('javascript-receivers.ts: what `this` of a call `this.m()` may be (13Q2)', () => {
  const SET = 'function g() {}\nfunction set(z) { z.m = g; }\n';
  const cls = (go: string): string =>
    `${SET}class X { m() {} go() { ${go} } run() { this.m(); } }\n`;

  // 10.2.1.2, 13.15.2: z of `set` is the object `go` is called on.
  it('the class gives its `this` to code that writes m: an instance of it, and m', async () => {
    const source = cls('set(this);');
    expect(await thisCalls(source)).toEqual(['this.=']);
    expect(await ofThis(source)).toEqual(['-: X#', 'm: g().']);
  });

  it.each([
    ['nothing is written', cls('g(this);').replace('z.m = g;', '')],
    ['another name is written', cls('this.k = 1; g(this);').replace('z.m', 'z.k')],
    ['m is written on another object', cls('set({});')],
  ])('%s: the class alone', async (_what, source) => {
    expect(await thisCalls(source)).toEqual(['its own']);
    expect(await ofThis(source)).toEqual([]);
  });

  it('two calls of two names have an owner each', async () => {
    const source = `${SET}function also(z) { z.k = g; }
class X { m() {} k() {} go() { set(this); also(this); } run() { this.m(); this.k(); } }`;
    const { refSites } = await extract(source);
    const owners = refSites.filter((s) => /^this\.[mk]$/.test(s.nameParts.join('.')));
    expect(new Set(owners.map((s) => s.receiverType)).size).toBe(2);
  });

  // 13.3.7.1: run runs with w as `this`, too.
  it('a function of an object that another object holds: each of the two', async () => {
    const source = `${SET}const o = { m() {}, run() { this.m(); } };\nconst w = { m: g, run: o.run };\n`;
    expect(await thisCalls(source)).toEqual(['this.=']);
    expect(await ofThis(source)).toEqual(['-: o.', '-: w.']);
  });

  // C-EXTRACT, `this.=`: '' for each OBJECT (a literal a variable names), prototype, class (as spelled for a `new`)
  // that `this` may be and that has m. For any other object m is what it may hold, what it inherits too.
  // Each `this` is what Node gives run in the same shape (engine-js-runs.test.ts).
  it.each([
    ['one made from it', 'const w = Object.create(o); w.m = g;', ['-: o.', 'm: o.m().', 'm: g().']],
    [
      'one with a prototype',
      'const p = { m: g }; const w = { __proto__: p, run: o.run };',
      ['-: o.', '-: p.', 'm: g().'],
    ],
    ['the prototype of a class', 'class C { m() {} } C.prototype.run = o.run;', ['-: o.', '-: C#']],
    ['a class itself', 'class C { static m() {} } C.run = o.run;', ['-: o.', '-: C#']],
    ['an instance', 'class C { m() {} } const x = new C(); x.run = o.run;', ['-: o.', '-: C']],
    [
      'a class that has no m',
      'class C {} C.run = o.run; o.run.call({ m: g });',
      ['-: o.', 'm: g().'],
    ],
    ['a literal that no variable holds', 'o.run.call({ m: g });', ['-: o.', 'm: g().']],
  ])('and %s', async (_what, more, want) => {
    const source = `${SET}const o = { m() {}, run() { this.m(); } };\n${more}\n`;
    expect(await thisCalls(source)).toEqual(['this.=']);
    expect(await ofThis(source)).toEqual(want);
  });

  // One entry tells nothing where an object may have an m that the file does not tell: the call refuses.
  it.each([
    ['a copy of what a call gives', 'const w = { m: g, run: o.run }; Object.assign(w, q());'],
    ['a copy of a copy of it', 'const v = { ...q() }; const w = { m: g, run: o.run, ...v };'],
    [
      'a prototype that a call gives',
      'const w = { run: o.run }; w.m = g; Object.setPrototypeOf(w, q()); delete w.m;',
    ],
    [
      'run stored on a parameter',
      'const w = { m: g, run: o.run }; function put(p) { p.run = o.run; }',
    ],
    ['run called on a parameter', 'function put(p) { o.run.call(p); }'],
    [
      'an instance of a class of another file',
      "import { X } from './x.js'; const w = { m: g, run: o.run }; const x = new X(); x.run = o.run;",
    ],
    [
      'one with no m, given away',
      'const w = { m: g, run: o.run }; const v = { run: o.run }; set(v); q(v);',
    ],
  ])('and one not told, by %s', async (_what, more) => {
    const source = `${SET}const o = { m() {}, run() { this.m(); } };\n${more}\n`;
    expect(await thisCalls(source)).toEqual(['this.=']);
    const untold = (await entries('this.=', source)).filter((m) => (m.type ?? m.fqn) === undefined);
    expect(untold).not.toEqual([]);
  });

  it('a function of an object that no other object holds: the object alone', async () => {
    const source = `${SET}const o = { m() {}, run() { this.m(); } };\nconst w = { m: g };\n`;
    expect(await thisCalls(source)).toEqual(['its own']);
    expect(await ofThis(source)).toEqual([]);
  });

  // 15.7.14: a private name is no property that other code can write by its name.
  it('a private name: the class alone', async () => {
    const source = `${SET}class X { #m() {} go() { set(this); } run() { this.#m(); } }`;
    const { refSites } = await extract(source);
    const [site] = refSites.filter((s) => s.nameParts.at(-1) === '#m');
    expect(site?.receiverType).toBeUndefined();
  });
});

describe('python-flow.ts: the events', () => {
  /** The first node of `kind`, in the text's order. */
  const first = (node: SyntaxNode, kind: string): SyntaxNode | undefined =>
    node.type === kind
      ? node
      : node.namedChildren.map((child) => first(child, kind)).find((found) => found !== undefined);
  /** The steps and the deferred calls of the first `kind` of the function f(a, b, c), whose body is `body`. */
  const flow = (kind: string, ...body: readonly string[]) =>
    withTree(
      'a.py',
      ['def f(a, b, c):', ...body.map((line) => `    ${line}`), ''].join('\n'),
      (root) => {
        const definition = first(root, 'function_definition');
        const names = definition && pythonFlow.locals(definition);
        const node = first(root, kind);
        if (names === undefined || node === undefined) throw new Error(`no ${kind}`);
        const { steps, deferred } = pythonFlow.flow(node, names);
        return {
          steps: steps.map(eventText),
          deferred: deferred.map(({ call, args }) => `${call.text}: ${args.join(' ')}`),
        };
      },
    );

  it.each([
    // iter(), next() and the masked load of a raise; then a is the function's again.
    [
      'a name after a comprehension that binds it',
      'x = [a for a in b], a',
      ['use:b', '!', 'use:a', '!a', 'def:x'],
    ],
    ['a set, which hashes', 'x = {1}', ['!', 'def:x']],
    // The slice has no step of its own, so the raise of loading b keeps its name.
    ['a slice', 'x = a[1:b, c]', ['use:a', '!a', 'use:b', '!b', 'use:c', '!', 'def:x']],
  ])('%s', async (_what, line, want) => {
    expect((await flow('expression_statement', line)).steps).toEqual(want);
  });

  it('a comment inside a tuple is no element', async () => {
    const { steps } = await flow('expression_statement', 'x = (1,  # one', '     2)');
    expect(steps).toEqual(['def:x']);
  });

  it('two raises for the same name are one, with the name', async () => {
    // CPython rejects this target; the reader reads it as an expression, whose last step loads a.
    const { steps } = await flow('delete_statement', 'del b or a, a');
    expect(steps).toEqual(['use:b', '!', 'use:a', '!a', 'kill:a']);
  });

  it('an elif reads its condition alone', async () => {
    const { steps } = await flow('elif_clause', 'if a:', '    pass', 'elif b:', '    a = c');
    expect(steps).toEqual(['use:b', '!']);
  });

  it('a tuple pattern is a sequence pattern', async () => {
    const { steps } = await flow('case_clause', 'match a:', '    case (x, y):', '        pass');
    expect(steps).toEqual(['!', 'def:x', 'def:y']);
  });

  it('an import from __future__ is an import from a module', async () => {
    const { steps } = await flow('future_import_statement', 'from __future__ import division');
    expect(steps).toEqual(['!', 'def:division']);
  });

  it.each([
    ["an inner lambda's default", 'x = lambda: (lambda y=g(a): y)', ['g(a): a']],
    [
      "a comprehension's first iterable, though it binds the name",
      'x = lambda: [a for a in g(a)]',
      ['g(a): a'],
    ],
    [
      'a lambda in two comprehensions: neither binds c',
      'x = [[(lambda: g(a, b, c)) for b in q] for a in q]',
      ['g(a, b, c): c'],
    ],
  ])('code that runs later: %s', async (_what, line, want) => {
    expect((await flow('expression_statement', line)).deferred).toEqual(want);
  });
});
