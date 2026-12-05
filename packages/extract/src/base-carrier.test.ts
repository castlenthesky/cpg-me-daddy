// Sprint 89c (controller decisions 270 Q4 and 272; C-EXTRACT I27): the TYPE_DECL base carrier.
// Every TYPE_DECL carries two properties:
// - base_names: one entry per base ref site, entry k for `<TYPE_DECL id>#base<k>`, that site's
//   nameParts joined with '.': the base as written, without type arguments (`G[T]` and `G<T>` are
//   G). `[]` when the declaration has no base site (an interface, a type alias, an enum, a class
//   with no readable base).
// - bases_complete: false exactly when the declaration has a base the extractor did not read, so a
//   reader may trust base_names to be every base only when it is true. Python: a positional entry of
//   the class's argument list that is not a dotted name or a subscript of one (a splat, a call, a
//   parenthesised or boolean expression; a keyword argument, `**kw` and a comment are not bases).
//   TypeScript: an `implements` clause, an interface's `extends` clause, an `extends` value that is
//   no name chain, and any damaged class header (decision 215: the bases there are the grammar's
//   guess, so none is read). A type parameter's `extends` constraint is not a base.
// I27: the TYPE_DECL's base sites are #base0..#base<n-1>, their positions strictly increase with k,
// and base_names has n entries, entry k site #base<k>'s nameParts joined with '.'.
// Every expected value comes from the language rules and the decisions' text, written before any
// code ran.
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

/** Parses `source` at `path` (its extension picks the grammar) and extracts it. */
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
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** [name, base_names, bases_complete] of every TYPE_DECL, in node order. */
function carriers(file: ExtractedFile): [unknown, unknown, unknown][] {
  return file.nodes
    .filter((n) => n.label === 'TYPE_DECL')
    .map(({ properties: p }) => [p['name'], p['base_names'], p['bases_complete']]);
}

/**
 * I27 over every TYPE_DECL of `file`: its base sites (by nodeId) are exactly #base0..#base<n-1>,
 * their positions strictly increase with k, base_names is an array of n entries, entry k site
 * #base<k>'s nameParts joined with '.', and bases_complete is a boolean. Returns the problems.
 */
function alignmentProblems(file: ExtractedFile): string[] {
  const problems: string[] = [];
  for (const node of file.nodes.filter((n) => n.label === 'TYPE_DECL')) {
    const sites = file.refSites.filter((s) => s.kind === 'base' && s.nodeId === node.id);
    const byK = sites
      .map((s) => ({ k: Number(s.id.slice(`${node.id}#base`.length)), s }))
      .toSorted((a, b) => a.k - b.k);
    const names = node.properties['base_names'];
    if (!Array.isArray(names) || names.length !== sites.length) {
      problems.push(`${node.id}: base_names ${JSON.stringify(names)} for ${String(sites.length)}`);
    }
    if (typeof node.properties['bases_complete'] !== 'boolean') {
      problems.push(
        `${node.id}: bases_complete ${JSON.stringify(node.properties['bases_complete'])}`,
      );
    }
    for (const [k, { k: index, s }] of byK.entries()) {
      if (s.id !== `${node.id}#base${String(k)}` || index !== k) {
        problems.push(`${s.id}: not #base${String(k)}`);
      }
      const before = byK[k - 1]?.s.position;
      const at = s.position;
      if (
        before !== undefined &&
        !(before.row < at.row || (before.row === at.row && before.column < at.column))
      ) {
        problems.push(`${s.id}: position not after #base${String(k - 1)}'s`);
      }
      if (Array.isArray(names) && names[k] !== s.nameParts.join('.')) {
        problems.push(`${s.id}: base_names[${String(k)}] ${String(names[k])}`);
      }
    }
  }
  return problems;
}

/** [source, base_names, bases_complete] for a file whose only TYPE_DECL is `A`. */
type Row = [source: string, names: string[], complete: boolean];

const PYTHON: Row[] = [
  ['class A: pass', [], true],
  ['class A(): pass', [], true],
  ['class A(B): pass', ['B'], true],
  ['class A(m.B, C): pass', ['m.B', 'C'], true],
  ['class A(a.b.c.D): pass', ['a.b.c.D'], true],
  // A subscript is its value's (decision 126): the type arguments are not part of the base.
  ['class A(G[T], H[int, str]): pass', ['G', 'H'], true],
  ['class A(m.G[T]): pass', ['m.G'], true],
  ['class A(Generic[T], Protocol): pass', ['Generic', 'Protocol'], true],
  // A builtin type base is a base like any other (decision 132 mints its SYMBOL; the name is as written).
  ['class A(object): pass', ['object'], true],
  // Keywords are not bases: metaclass= and a **kw splat pass keyword arguments to the metaclass.
  ['class A(B, metaclass=M): pass', ['B'], true],
  ['class A(metaclass=M): pass', [], true],
  ['class A(B, **kw): pass', ['B'], true],
  // A comment in the argument list is not an argument.
  ['class A(B,  # first\n        C): pass', ['B', 'C'], true],
  // Bases the extractor does not read: the list is right but not complete.
  ['class A(*bases): pass', [], false],
  ['class A(B, *rest, C): pass', ['B', 'C'], false],
  ['class A(make_base()): pass', [], false],
  ['class A(make()(), B): pass', ['B'], false],
  ['class A(B or C): pass', [], false],
  ['class A((B)): pass', [], false],
  // An attribute of a call is no dotted name (decision 118's segments are names).
  ['class A(f().B): pass', [], false],
  ['class A(B, mixin(C), D.E): pass', ['B', 'D.E'], false],
];

const TYPESCRIPT: Row[] = [
  ['class A {}', [], true],
  ['class A extends B {}', ['B'], true],
  ['class A extends ns.B {}', ['ns.B'], true],
  // Type arguments are not read (`G<T>` is G's), nor is a qualified name inside them.
  ['class A extends a.b.C<T> {}', ['a.b.C'], true],
  ['class A extends B<C.D> {}', ['B'], true],
  ['export class A extends B {}', ['B'], true],
  ['abstract class A extends B {}', ['B'], true],
  ['export abstract class A extends ns.B {}', ['ns.B'], true],
  // A type parameter's constraint is not a base.
  ['class A<T extends B> {}', [], true],
  ['class A<T extends B> extends C<T> {}', ['C'], true],
  ['interface A<T extends B> {}', [], true],
  ['interface A {}', [], true],
  ['type A = { a: number };', [], true],
  ['enum A { X, Y }', [], true],
  // Bases the extractor does not read (the coverage gap rows): right but not complete.
  ['class A extends B implements I {}', ['B'], false],
  ['class A implements I, J {}', [], false],
  ['class A extends mixin(B) {}', [], false],
  ['class A extends (B) {}', [], false],
  ['interface A extends J {}', [], false],
  ['interface A extends J, K.L<T> {}', [], false],
  // Decision 215's damaged header: `extends A` beside an ERROR is the grammar's guess, so no base.
  ['class A extends B. {}', [], false],
  // Round two (review B G3): a damaged header with no heritage at all is damaged too (decision 272:
  // no base is read under a damaged header, so none can be said to be all of them).
  ['class A @ {}', [], false],
  ['class A<T,,> {}', [], false],
];

describe('the base carrier on every TYPE_DECL (decisions 270 Q4, 272; C-EXTRACT I27)', () => {
  it.each(PYTHON)(
    'Python %j: base_names %j, bases_complete %j',
    async (source, names, complete) => {
      const file = await extract(`${source}\n`, 'c.py');
      expect(carriers(file)).toStrictEqual([['A', names, complete]]);
      expect(alignmentProblems(file)).toStrictEqual([]);
    },
  );

  it.each(TYPESCRIPT)(
    'TypeScript %j: base_names %j, bases_complete %j',
    async (source, names, complete) => {
      const file = await extract(`${source}\n`, 'c.ts');
      expect(carriers(file)).toStrictEqual([['A', names, complete]]);
      expect(alignmentProblems(file)).toStrictEqual([]);
    },
  );

  it('TSX reads a class the same way: a dotted base with type arguments', async () => {
    const file = await extract(
      'class A extends React.Component<P> {\n  render() { return <div />; }\n}\n',
      'c.tsx',
    );
    expect(carriers(file)).toStrictEqual([['A', ['React.Component'], true]]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  it('Python: a nested class carries its own list, and a skipped base does not shift k', async () => {
    const file = await extract(
      [
        'class O(m.P):',
        '    class I(*xs, Q, R[T]):',
        '        pass',
        'class Z(f(), Y, X.W):',
        '    pass',
        '',
      ].join('\n'),
      'c.py',
    );
    expect(carriers(file)).toStrictEqual([
      ['O', ['m.P'], true],
      ['I', ['Q', 'R'], false],
      ['Z', ['Y', 'X.W'], false],
    ]);
    // Y is site #base0, not #base1: k counts sites, not the argument list.
    const z = file.nodes.find((n) => n.label === 'TYPE_DECL' && n.properties['name'] === 'Z');
    const zSites = file.refSites.filter((s) => s.kind === 'base' && s.nodeId === z?.id);
    expect(zSites.map((s) => [s.id.slice(z?.id.length), s.nameParts])).toStrictEqual([
      ['#base0', ['Y']],
      ['#base1', ['X', 'W']],
    ]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  it('Python: twelve bases over two lines, entry k for #base<k> (#base10 sorts before #base2 as text)', async () => {
    const names = ['Q0', 'B1', 'Z2', 'K3', 'J4', 'H5', 'G6', 'E7', 'D8', 'P9', 'A10', 'C11'];
    const file = await extract(
      `class A(${names.slice(0, 8).join(', ')},\n        ${names.slice(8).join(', ')}):\n    pass\n`,
      'c.py',
    );
    expect(carriers(file)).toStrictEqual([['A', names, true]]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  // A class declared in a METHOD body is a TYPE_DECL (decision 193 (4)), but Pass B walks no nested
  // def or class there, so it has no base site: base_names is [] to stay aligned with the sites, and
  // a base it has is a base not read (bases_complete false). With no base, nothing is unread.
  it('Python: a class in a METHOD body has no base site, so a base it has is unread', async () => {
    const file = await extract(
      [
        'def f():',
        '    class L(B): pass',
        '    class M: pass',
        '    class N(metaclass=K): pass',
        'class O:',
        '    def m(self):',
        '        class I(m.P): pass',
        '',
      ].join('\n'),
      'c.py',
    );
    expect(
      carriers(file).toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toStrictEqual([
      ['I', [], false],
      ['L', [], false],
      ['M', [], true],
      ['N', [], true],
      ['O', [], true],
    ]);
    expect(file.refSites.filter((s) => s.kind === 'base')).toStrictEqual([]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  it('TypeScript: a class in a function or method body has no base site, so a base it has is unread', async () => {
    const file = await extract(
      [
        'function f() {',
        '  class L extends B {}',
        '  class M {}',
        '}',
        'class O {',
        '  m() {',
        '    class I extends P {}',
        '  }',
        '}',
        '',
      ].join('\n'),
      'c.ts',
    );
    expect(
      carriers(file).toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toStrictEqual([
      ['I', [], false],
      ['L', [], false],
      ['M', [], true],
      ['O', [], true],
    ]);
    expect(file.refSites.filter((s) => s.kind === 'base')).toStrictEqual([]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  it('Python: a class under a module-level if or try is read like any module-level class', async () => {
    const file = await extract(
      [
        'if X:',
        '    class A(B): pass',
        'try:',
        '    class C(D.E): pass',
        'except Exception:',
        '    class C(F, *g): pass',
        '',
      ].join('\n'),
      'c.py',
    );
    expect(carriers(file)).toStrictEqual([
      ['A', ['B'], true],
      ['C', ['D.E'], true],
      ['C', ['F'], false],
    ]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });

  it('a file with every TypeScript kind: each TYPE_DECL carries both properties', async () => {
    const file = await extract(
      [
        'export interface I extends J {}',
        'export type T = string;',
        'export enum E { X }',
        'export class C extends ns.Base implements I {}',
        'export class D extends C {}',
        '',
      ].join('\n'),
      'c.ts',
    );
    expect(carriers(file)).toStrictEqual([
      ['I', [], false],
      ['T', [], true],
      ['E', [], true],
      ['C', ['ns.Base'], false],
      ['D', ['C'], true],
    ]);
    expect(alignmentProblems(file)).toStrictEqual([]);
  });
});

// Sprint 89c, post-implementation (sabotage gaps): the TypeScript grammar admits several extends
// values, and a comment inside the extends clause. A base list is complete only when EVERY value is a
// name chain (a chain beside a call is not), and a comment there is no value (decision 272).
const TYPESCRIPT_POST: Row[] = [
  ['class A extends B, mixin(C) {}', ['B'], false],
  ['class A extends B, C {}', ['B', 'C'], true],
  ['class A extends /* c */ B {}', ['B'], true],
];

describe('the base carrier: several extends values and a comment in the clause (post, sabotage)', () => {
  it.each(TYPESCRIPT_POST)(
    'TypeScript %j: base_names %j, bases_complete %j',
    async (source, names, complete) => {
      const file = await extract(`${source}\n`, 'c.ts');
      expect(carriers(file)).toStrictEqual([['A', names, complete]]);
      expect(alignmentProblems(file)).toStrictEqual([]);
    },
  );
});
