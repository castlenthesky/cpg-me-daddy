// Loop 13, sprint 13Y-a (loop 13 decisions 618, 630 and 642): the declarations a TypeScript namespace gives, through
// the Extractor on real trees. Expected values were written by hand from:
// - decision 630, as C#: a namespace is no node, it is in the id (`A.f`) and, as a namespace descriptor, in the
//   SYMBOL (`A/f().`, 04-schema.yaml's grammar: `name/` namespace);
// - decision 642, Q1: one that holds a value is the variable it compiles to, a MEMBER, unless a function, a class or
//   an enum of its name is that variable, or an interface or a type alias answers for the name (decision 193: one
//   name with two meanings is refused). TypeScript's own compiler says which hold a value, in the test itself;
// - decision 642, Q2: one with no value is no node, and its export entry says so;
// - decision 106: an exported declaration starts where its `export` does;
// - TypeScript: a namespace's member is seen outside when it is exported and each namespace around it is; in
//   `namespace A.B {}` B is exported; what an ambient namespace declares is.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import ts from 'typescript';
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

async function extract(source: string, path = 'a.ts'): Promise<ExtractedFile> {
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
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** `<label> <id> <SYMBOL> <name>[ exported]` of each node with a SYMBOL but the MODULE, sorted. */
function declared(file: ExtractedFile): string[] {
  const symbols = new Map(
    file.edges.filter((e) => e.type === 'DEFINES').map((e) => [e.from.key, e.to.key]),
  );
  return file.nodes
    .filter((n) => n.label !== 'MODULE' && symbols.has(n.id))
    .map((n) => {
      const id = n.id.replace(`file:a.ts:${n.label}:`, '');
      const symbol = (symbols.get(n.id) ?? '').replace('`a.ts`/', '');
      const exported = n.properties['exported'] === true ? ' exported' : '';
      return `${n.label} ${id} ${symbol} ${String(n.properties['name'])}${exported}`;
    })
    .toSorted();
}

const idsOf = (file: ExtractedFile, isListed: (n: ExtractedFile['nodes'][number]) => boolean) =>
  file.nodes.filter(isListed).map((n) => n.id.replace(/^file:a\.ts:[A-Z_]+:/, ''));

describe('what a namespace declares', () => {
  const SOURCE = [
    'export namespace A {',
    '  export function f(x: number) {}',
    '  const g = () => f(1);',
    '  export const v = 1, w = 2;',
    '  export class Q { m() {} p = 1 }',
    '  export interface I { a: string; go(): void }',
    '  export type T = I;',
    '  export enum E { X }',
    '}',
    'namespace B.C {',
    '  export const h = () => {};',
    '}',
  ].join('\n');

  it('is named after it, in the id and in the SYMBOL', async () => {
    expect(declared(await extract(SOURCE))).toEqual([
      'MEMBER A A. A exported',
      'MEMBER A.E.X A/E#X. X',
      'MEMBER A.I.a A/I#a. a',
      'MEMBER A.Q.p A/Q#p. p',
      'MEMBER A.v A/v. v exported',
      'MEMBER A.w A/w. w exported',
      'MEMBER B B. B',
      'MEMBER B.C B/C. C',
      'METHOD A.I.go A/I#go(). go',
      'METHOD A.Q.m A/Q#m(). m',
      'METHOD A.f A/f(). f exported',
      'METHOD A.g A/g(). g',
      'METHOD B.C.h B/C/h(). h',
      'TYPE_DECL A.E A/E# E exported',
      'TYPE_DECL A.I A/I# I exported',
      'TYPE_DECL A.Q A/Q# Q exported',
      'TYPE_DECL A.T A/T# T exported',
    ]);
  });

  it('is where the code has it, and the namespace is its whole statement', async () => {
    const file = await extract(SOURCE);
    const ranges = new Map(
      file.nodes.map((n) => [
        `${n.label} ${n.id.replace(/^file:a\.ts:[A-Z_]+:/, '')}`,
        `${formatRange(n.range)} ${n.nameRange === undefined ? '-' : formatRange(n.nameRange)}`,
      ]),
    );
    expect(ranges.get('MEMBER A')).toBe('1:0-9:1 1:17-1:18');
    expect(ranges.get('METHOD A.f')).toBe('2:2-2:33 2:18-2:19');
    expect(ranges.get('METHOD A.g')).toBe('3:2-3:23 3:8-3:9');
    expect(ranges.get('TYPE_DECL A.Q')).toBe('5:2-5:33 5:15-5:16');
    expect(ranges.get('MEMBER B')).toBe('10:0-12:1 10:10-10:11');
    expect(ranges.get('MEMBER B.C')).toBe('10:0-12:1 10:12-10:13');
  });

  it('is written as the code has it: a signature, a type and a base', async () => {
    const file = await extract(
      'namespace A { export class Q {} export class R extends Q {} export function f(q: Q, ...r: R[]): Q { return q; } const o: Q = f(new Q()); }',
    );
    const of = (id: string) => file.nodes.find((n) => n.id === `file:a.ts:${id}`)?.properties;
    expect(of('METHOD:A.f')).toMatchObject({ signature: 'f(q: Q, ...r: R[]): Q' });
    expect(of('PARAM:A.f.q')).toMatchObject({ name: 'q', type_text: 'Q' });
    expect(of('MEMBER:A.o')).toMatchObject({ name: 'o', type_text: 'Q' });
    expect(of('TYPE_DECL:A.R')).toMatchObject({ base_names: ['Q'], bases_complete: true });
    const callees = file.nodes.filter((n) => n.label === 'CALL').map((n) => n.properties);
    expect(callees.map((c) => [c['callee_name'], c['receiver_text']])).toEqual([
      ['f', undefined],
      ['Q', undefined],
    ]);
  });

  it('two declarations of a namespace are one variable; a name declared twice is one SYMBOL', async () => {
    const file = await extract(
      'namespace A { export function f(a: 1): void; export function f() {} }\nnamespace A { export const v = 1; }',
    );
    expect(declared(file)).toEqual([
      'MEMBER A A. A',
      'MEMBER A.v A/v. v',
      'METHOD A.f A/f(). f',
      'METHOD A.f:1 A/f(). f',
    ]);
  });

  it('beside a function or a class of the module with its name, each has its own SYMBOL', async () => {
    const file = await extract(
      'class K { f() {} } namespace K { export function f() {} }\nfunction f() {}',
    );
    expect(declared(file)).toEqual([
      'METHOD K.f K#f(). f',
      'METHOD K.f:1 K/f(). f',
      'METHOD f f(). f',
      'TYPE_DECL K K# K',
    ]);
  });

  it('what runs in it is in the MODULE, and what its functions run in them', async () => {
    const file = await extract(
      'namespace A { g(); if (x) { g(); } export namespace B { g(); } function g() { h(); [1].map(() => g()); } }',
    );
    const ids = idsOf(file, (n) => n.label === 'CALL');
    expect(ids.toSorted()).toEqual([
      '$root:0',
      '$root:1',
      '$root:2',
      'A.g.map():0',
      'A.g:0',
      'A.g:1',
    ]);
  });
});

describe('exported: by the namespace, and by each around it', () => {
  it.each([
    ['its own', 'export namespace A { export function f() {} function g() {} }', ['A', 'A.f']],
    ['the namespace is not', 'namespace A { export function f() {} }', []],
    ['nor one between', 'export namespace A { namespace B { export function f() {} } }', ['A']],
    ['a dotted name', 'export namespace A.B { export class Q {} }', ['A', 'A.B', 'A.B.Q']],
    ['by a clause', 'namespace A { export function f() {} }\nexport { A };', ['A', 'A.f']],
    ['by another name', 'namespace A { export function f() {} }\nexport { A as B };', ['A', 'A.f']],
    ['by default', 'namespace A { export function f() {} }\nexport default A;', ['A', 'A.f']],
    [
      "a clause names the module's own f",
      'namespace A { export function f() {} }\nfunction f() {}\nexport { f };',
      ['f'],
    ],
    [
      'two declarations of a namespace, and one name in both: each by itself',
      'export namespace A { export const v = 1; }\nexport namespace A { export function f() {} function v() {} }',
      ['A', 'A.f', 'A.v'],
    ],
    [
      'an ambient one: all it declares',
      'export declare namespace A { interface I {} namespace B { type T = 1 } }',
      ['A.B.T', 'A.I'],
    ],
    ['an ambient one that is not', 'declare namespace A { export interface I {} }', []],
    [
      'a clause names a B of the module, not the one in A',
      'export namespace A { namespace B { export class Q {} } }\nconst B = 1;\nexport { B };',
      ['A', 'B'],
    ],
  ])('%s', async (_what, source, want) => {
    const file = await extract(source);
    expect(idsOf(file, (n) => n.properties['exported'] === true).toSorted()).toEqual(want);
  });
});

describe('a namespace is a variable when TypeScript makes one of it', () => {
  // What stands in `namespace N { … }`, and whether N is then a value at run time.
  it.each([
    ['nothing', '', false],
    ['a comment', '/* c */', false],
    ['types', 'export type T = 1; interface I { a: 1 }', false],
    ['a namespace of types', 'export namespace M { export type T = 1 }', false],
    ['an empty namespace', 'namespace M {}', false],
    ['a declared namespace of types', 'export declare namespace M { type T = 1 }', false],
    ['an alias it keeps', 'import x = Q.y;', false],
    ['an alias it exports', 'export import x = Q.y;', true],
    ['a namespace with a value', 'export namespace M { const x = 1; }', true],
    ['a const', 'const x = 1;', true],
    ['a function', 'export function f() {}', true],
    ['a class', 'export abstract class C {}', true],
    ['an enum', 'enum E { A }', true],
    // As TypeScript compiles each file by itself (`isolatedModules`), which `N.E.A` in another file reads.
    ['a const enum', 'export const enum E { A }', true],
    ['a statement', 'Q.y;', true],
    ['a declared const', 'export declare const x: number;', true],
    ['a declared function', 'declare function g(): void;', true],
    ['a type and a value', 'type T = 1; let x: T;', true],
  ])('%s', async (_what, body, isValue) => {
    const source = `namespace Q { export const y = 1; }\nexport namespace N { ${body} }`;
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    expect(/\bvar N\b/.test(outputText)).toBe(isValue);
    const file = await extract(source);
    expect(idsOf(file, (n) => n.label === 'MEMBER' && n.properties['name'] === 'N')).toEqual(
      isValue ? ['N'] : [],
    );
    const entry = isValue
      ? { name: 'N', local: 'N' }
      : { name: 'N', local: 'N', typeOnlyNamespace: true };
    expect(file.exports).toStrictEqual({ entries: [entry], complete: true });
  });

  // The function, the class or the enum is that variable; the type answers for the name.
  it.each([
    ['a function', 'function A() {}', 'METHOD A A(). A'],
    ['a class', 'class A {}', 'TYPE_DECL A A# A'],
    ['an enum', 'enum A { X }', 'TYPE_DECL A A# A'],
    ['an interface', 'interface A {}', 'TYPE_DECL A A# A'],
    ['a type', 'type A = 1;', 'TYPE_DECL A A# A'],
  ])('beside %s it is no other one', async (_what, other, line) => {
    const space = 'namespace A { export const v = 1; }';
    const files = await Promise.all(
      [`${other}\n${space}`, `${space}\n${other}`].map((s) => extract(s)),
    );
    for (const file of files) {
      const listed = declared(file).filter((each) => !each.startsWith('MEMBER A.X'));
      expect(listed).toEqual(['MEMBER A.v A/v. v', line]);
    }
  });

  it('beside one in the namespace around it, too', async () => {
    const file = await extract(
      'namespace A { export class B {} export namespace B { export const v = 1; } }',
    );
    expect(declared(file)).toEqual([
      'MEMBER A A. A',
      'MEMBER A.B.v A/B/v. v',
      'TYPE_DECL A.B A/B# B',
    ]);
  });
});

describe('the export entry of a namespace with no value', () => {
  const ALONE = { typeOnlyNamespace: true } as const;
  it('of a dotted name: no variable for any part of it', async () => {
    const file = await extract('export namespace A.B { export type T = 1 }');
    expect(declared(file)).toEqual(['TYPE_DECL A.B.T A/B/T# T exported']);
    expect(file.exports).toStrictEqual({
      entries: [{ name: 'A', local: 'A', ...ALONE }],
      complete: true,
    });
  });

  it.each([
    [
      'by a clause',
      'namespace A { type T = 1 }\nexport { A as B };',
      [{ name: 'B', local: 'A', ...ALONE }],
    ],
    [
      'by default',
      'namespace A { type T = 1 }\nexport default A;',
      [{ name: 'default', local: 'A', ...ALONE }],
    ],
    [
      'one of its two declarations has a value',
      'export namespace A { type T = 1 }\nexport namespace A { export const v = 1; }',
      [
        { name: 'A', local: 'A' },
        { name: 'A', local: 'A' },
      ],
    ],
    [
      'one of its two declarations has a declared value',
      'export declare namespace A { type T = 1 }\nexport declare namespace A { const v: 1; }',
      [
        { name: 'A', local: 'A' },
        { name: 'A', local: 'A' },
      ],
    ],
    [
      'a namespace in one with that name is not it',
      'export const B = 1;\nexport namespace A { export namespace B { type T = 1 } }',
      [
        { name: 'B', local: 'B' },
        { name: 'A', local: 'A', ...ALONE },
      ],
    ],
  ])('%s', async (_what, source, entries) => {
    expect((await extract(source)).exports).toStrictEqual({ entries, complete: true });
  });
});

describe('an ambient declaration', () => {
  it('a declared namespace gives its interfaces and type aliases, and no value', async () => {
    const file = await extract(
      [
        'declare namespace A {',
        '  interface I { m(): void }',
        '  type T = 1;',
        '  function f(): void;',
        '  class C {}',
        '  enum E { X }',
        '  const v: 1;',
        '  namespace B { interface J {} const w: 1; }',
        '}',
      ].join('\n'),
    );
    expect(declared(file)).toEqual([
      'METHOD A.I.m A/I#m(). m',
      'TYPE_DECL A.B.J A/B/J# J',
      'TYPE_DECL A.I A/I# I',
      'TYPE_DECL A.T A/T# T',
    ]);
  });

  it('a module augmentation and a global block give nothing, as before', async () => {
    const file = await extract(
      "declare module 'm' { interface I {} namespace N { interface J {} } }\ndeclare global { interface W {} namespace G { interface K {} } }\nexport {};",
    );
    expect(declared(file)).toEqual([]);
  });
});

const unread = (n: ExtractedFile['nodes'][number]): boolean => n.properties['name_unread'] === true;

describe('METHOD.name_unread (loop 13 decision 625)', () => {
  it('is on a function the namespace keeps and no code names; one it exports is reached by the object', async () => {
    const file = await extract(
      'export {};\nnamespace A { export function out() {} function idle() {} function used() {} used(); }\nuse(A);',
    );
    expect(idsOf(file, unread)).toEqual(['A.idle']);
  });

  it('of an exported namespace, the same', async () => {
    const file = await extract(
      'export namespace A { export const out = () => {}; const idle = () => {}; }',
    );
    expect(idsOf(file, unread)).toEqual(['A.idle']);
  });

  it('no function that a namespace exports, though no code names the namespace', async () => {
    const file = await extract(
      'export {};\nnamespace A { export function f() {} namespace B { export function g() {} } }',
    );
    expect(idsOf(file, unread)).toEqual([]);
  });
});

it('METHOD.name_unread is not on a `const` that a namespace exports, though no code names the namespace', async () => {
  const file = await extract(
    'export {};\nnamespace A { export const f = () => {}; const idle = () => {}; }',
  );
  expect(idsOf(file, unread)).toEqual(['A.idle']);
});

it('a function stored on an object that a namespace holds is named after both', async () => {
  const file = await extract('namespace A { export const o = { f() {} }; o.h = () => {}; }');
  const functions = declared(file).filter((line) => line.startsWith('METHOD'));
  expect(functions).toEqual(['METHOD A.o.f A/o.f(). f', 'METHOD A.o.h A/o.h(). h']);
  const nested = await extract('namespace A.B { const o = {}; o.h = () => {}; }');
  expect(declared(nested).filter((line) => line.startsWith('METHOD'))).toEqual([
    'METHOD A.B.o.h A/B/o.h(). h',
  ]);
});

it('the variable that reaches a call is named as the code names it', async () => {
  const file = await extract(
    'namespace A { const g = load(); use(g); export function f() { use(g); } export class Q { m() { use(g); } } }',
  );
  const names = file.edges.flatMap(({ type, properties }) =>
    type === 'REACHING_DEF' ? [properties['variable']] : [],
  );
  expect(new Set(names)).toEqual(new Set(['g']));
});

it('the names that a script gives the program are the ones in its code', async () => {
  const file = await extract('namespace App { export interface V { a: string } }');
  expect(file.augmentation?.names).toEqual(['App', 'V', 'a']);
});

describe('damage', () => {
  it('in a namespace is an UNKNOWN there, and the rest of it is read', async () => {
    const file = await extract(
      'namespace A {\n  export function f() {}\n  @@;\n  export function g() { f(); }\n}\n',
    );
    const labels = file.nodes.map((n) => n.label);
    expect(labels).toContain('UNKNOWN');
    expect(declared(file)).toEqual(
      expect.arrayContaining(['METHOD A.f A/f(). f', 'METHOD A.g A/g(). g']),
    );
    expect(idsOf(file, (n) => n.label === 'CALL')).toContain('A.g:0');
  });

  it('a namespace with no name or a string for one declares nothing', async () => {
    const file = await extract("namespace { function f() {} }\nmodule 'm' { function g() {} }\n");
    expect(declared(file).filter((line) => line.startsWith('MEMBER'))).toEqual([]);
  });
});

it('a file that only says the word gives what it gave: no view of it is made', async () => {
  const file = await extract(
    'const module = { namespace: 1 };\nfunction f() { return module.namespace; }',
  );
  expect(declared(file)).toEqual(['MEMBER module module. module', 'METHOD f f(). f']);
});
