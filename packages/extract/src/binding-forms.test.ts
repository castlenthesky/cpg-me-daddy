// Python binding forms the extractor missed (U6c.2d, BMO-148), on real trees (the pinned wasm grammar).
// Controller decision 137: a tuple or list target at module or class level yields one MEMBER per name
// it binds (a starred target binds its name; an attribute or subscript target binds none), and a PEP
// 695 `type X = ...` yields a MEMBER named X, each with the SYMBOL and DEFINES a plain `X = ...` gets.
// Decision 154: classScope gives a class body's bindings and the class's type parameters. Expected
// values come from the decisions and python.ts's classifyAssignment, classifyTypeAlias and classScope
// docs, never from running the code; rows and columns are 0-based, counted by hand from the source.
// The grammar's shapes (pattern_list, tuple_pattern, list_pattern, type_alias_statement, generic_type,
// constrained_type, splat_type) were probed on the pinned grammar before RED.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ContainerKind, DeclarationInfo, ExtractedFile, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';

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

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}
const PATH = wsPath('m.py');

/** Parses `source` as m.py, hands its root to `use`, and releases the tree whatever happens. */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const at = (node: SyntaxNode | undefined) =>
  node === undefined
    ? undefined
    : `${node.type}@${node.startPosition.row}:${node.startPosition.column}`;

/** A name token as its text, then `type@row:col`. */
const token = (node: SyntaxNode) => `${node.text} ${at(node) ?? ''}`;

/**
 * A MEMBER info with its value as `type@row:col` and its name tokens (decision 193) as `text
 * type@row:col`; every other key as it is (absent stays absent).
 */
function summary(info: DeclarationInfo | undefined): unknown {
  if (info?.declares !== 'MEMBER') return info === undefined ? undefined : info.declares;
  const { value, nameNode, moreNameNodes, ...rest } = info;
  return {
    ...rest,
    ...(nameNode === undefined ? {} : { nameNode: token(nameNode) }),
    ...(moreNameNodes === undefined ? {} : { moreNameNodes: moreNameNodes.map(token) }),
    ...(value === undefined ? {} : { value: at(value) }),
  };
}

/** Classifies the first statement of the module, or with `inClass` the first of its first class's body. */
async function classifyFirst(source: string, inClass = false): Promise<unknown> {
  return withRoot(`${source}\n`, (root) => {
    const first = root.namedChildren[0];
    const node = inClass ? first?.childForFieldName('body')?.namedChildren[0] : first;
    if (node === undefined) throw new Error(`no statement in ${JSON.stringify(source)}`);
    const container: ContainerKind = inClass ? 'TYPE_DECL' : 'MODULE';
    return summary(pythonAdapter.classify(node, container));
  });
}

/**
 * `<source> => <name@row:col, space-separated> @ <value type@row:col>`, one row per line. Each name's
 * `row:col` is its identifier's start (decision 193), counted by hand from the source.
 */
function memberRows(table: string): (readonly [string, readonly string[], string])[] {
  return table
    .trim()
    .split('\n')
    .map((line) => {
      const [source = '', rest = ''] = line.split(' => ');
      const [names = '', value = ''] = rest.split(' @ ');
      return [source.trim(), names.trim().split(' '), value.trim()] as const;
    });
}

const TUPLE_TARGETS = memberRows(`
A, B, C = 1, 2, 3                => A@0:0 B@0:3 C@0:6                  @ expression_list@0:10
[A, B] = x                       => A@0:1 B@0:4                        @ identifier@0:9
(A, B), [C, *rest] = x           => A@0:1 B@0:4 C@0:9 rest@0:13        @ identifier@0:21
A, *rest = x                     => A@0:0 rest@0:4                     @ identifier@0:11
*R, A = x                        => R@0:1 A@0:4                        @ identifier@0:8
B, A, *Q, C = x                  => B@0:0 A@0:3 Q@0:7 C@0:10           @ identifier@0:14
(A) = 1                          => A@0:1                              @ integer@0:6
A, = x                           => A@0:0                              @ identifier@0:5
a.b, C = 1, 2                    => C@0:5                              @ expression_list@0:9
x[0], (y.z, D) = 1, (2, 3)       => D@0:12                             @ expression_list@0:17
A, B = c, d = 1, 2               => A@0:0 B@0:3                        @ assignment@0:7
__all__, x = ['a'], 1            => __all__@0:0 x@0:9                  @ expression_list@0:13
`);

const TYPE_ALIASES = memberRows(`
type X = int                     => X@0:5                              @ type@0:9
type Y[T] = list[T]              => Y@0:5                              @ type@0:12
type Z[T: int, *Ts] = T          => Z@0:5                              @ type@0:22
`);

/** `NAME@row:col` as the name and its token `NAME identifier@row:col`. */
const nameAt = (entry: string): readonly [string, string] => {
  const cut = entry.lastIndexOf('@');
  return [entry.slice(0, cut), `${entry.slice(0, cut)} identifier@${entry.slice(cut + 1)}`];
};

const expectedMember = (names: readonly string[], value: string) => {
  const [[name, nameNode] = ['', ''], ...more] = names.map(nameAt);
  return {
    declares: 'MEMBER',
    name,
    nameNode,
    ...(more.length > 0
      ? { moreNames: more.map(([n]) => n), moreNameNodes: more.map(([, t]) => t) }
      : {}),
    value,
  };
};

describe('classify: a tuple or list target is a MEMBER per name (decision 137)', () => {
  it.each(TUPLE_TARGETS)('%j', async (source, names, value) => {
    // toStrictEqual: one name has no moreNames key at all, and none has typeText or allNames.
    expect(await classifyFirst(source)).toStrictEqual(expectedMember(names, value));
  });

  it('the table holds every row it was written with', () => {
    // Round two (review r2-1): two rows whose source order is neither plain-then-starred nor sorted.
    expect([TUPLE_TARGETS.length, TYPE_ALIASES.length]).toEqual([12, 3]);
  });

  it.each(['a.b, c[0] = 1, 2', 'a.b, = x', '[x.y] = z', '(a.b, c[0]), = w'])(
    '%j binds no name: no MEMBER',
    async (source) => {
      expect(await classifyFirst(source)).toBeUndefined();
    },
  );

  it('a class-level tuple target is a MEMBER per name of the class', async () => {
    expect(await classifyFirst('class C:\n    a, b = 1, 2', true)).toStrictEqual({
      declares: 'MEMBER',
      name: 'a',
      nameNode: 'a identifier@1:4',
      moreNames: ['b'],
      moreNameNodes: ['b identifier@1:7'],
      value: 'expression_list@1:11',
    });
  });

  it('an `__all__` in a tuple target carries no allNames', async () => {
    const got = await classifyFirst("__all__, x = ['a'], 1");
    expect(got).not.toHaveProperty('allNames');
  });
});

/** A hand-built node at 0:0 with no fields. */
const leaf = (type: string, text: string, kids: readonly SyntaxNode[] = []): SyntaxNode => ({
  type,
  startPosition: { row: 0, column: 0 },
  endPosition: { row: 0, column: 0 },
  startIndex: 0,
  endIndex: 0,
  namedChildren: kids,
  childForFieldName: () => null,
  text,
});
const alias = (left: SyntaxNode | null): SyntaxNode => ({
  ...leaf('type_alias_statement', 'type'),
  namedChildren: left === null ? [] : [left],
  childForFieldName: (name) => (name === 'left' ? left : null),
});

describe('classify: a PEP 695 `type` alias is a MEMBER (decision 137)', () => {
  it.each(TYPE_ALIASES)('%j', async (source, names, value) => {
    expect(await classifyFirst(source)).toStrictEqual(expectedMember(names, value));
  });

  it('a class-level alias is a MEMBER of the class', async () => {
    expect(await classifyFirst('class C:\n    type Q = int', true)).toStrictEqual({
      declares: 'MEMBER',
      name: 'Q',
      nameNode: 'Q identifier@1:9',
      value: 'type@1:13',
    });
  });

  it('`type = 1` assigns a name `type`; `type(x)` is a call, no MEMBER', async () => {
    expect(await classifyFirst('type = 1')).toStrictEqual({
      declares: 'MEMBER',
      name: 'type',
      nameNode: 'type identifier@0:0',
      value: 'integer@0:7',
    });
    expect(await classifyFirst('type(x)')).toBeUndefined();
  });

  it('an alias whose `left` names nothing is no MEMBER (hand-built trees)', () => {
    const named = leaf('type', 'X', [leaf('identifier', 'X')]);
    // Anti-vacuity: the same hand-built shape with a name is a MEMBER.
    expect(summary(pythonAdapter.classify(alias(named), 'MODULE'))).toStrictEqual({
      declares: 'MEMBER',
      name: 'X',
      nameNode: 'X identifier@0:0',
    });
    for (const left of [
      null,
      leaf('identifier', 'X'),
      leaf('type', '', [leaf('identifier', '')]),
      leaf('type', 'X.Y', [leaf('attribute', 'X.Y')]),
      leaf('type', 'G[T]', [leaf('generic_type', 'G[T]', [leaf('ERROR', 'G')])]),
    ]) {
      expect(pythonAdapter.classify(alias(left), 'MODULE')).toBeUndefined();
    }
  });
});

async function extractOk(source: string): Promise<ExtractedFile> {
  return withRoot(source, (root) => {
    const outcome = createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root,
      revision_id: 'ef'.repeat(32),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  });
}

const r = (n: {
  range: { startRow: number; startColumn: number; endRow: number; endColumn: number };
}) => `${n.range.startRow}:${n.range.startColumn}-${n.range.endRow}:${n.range.endColumn}`;
const short = (id: string) => id.replace('file:m.py:', '');

const SOURCE = [
  /* 0 */ 'A, (B, *C) = f(1), g(2)',
  /* 1 */ 'type Alias = h(3)',
  /* 2 */ 'class K:',
  /* 3 */ '    p, q = 1, 2',
  /* 4 */ '    type T = int',
  /* 5 */ 'A, x.y = 3, 4',
  /* 6 */ 'print(A, B)',
  '',
].join('\n');

describe('the extractor: one MEMBER per bound name, each with its SYMBOL and DEFINES (decision 137)', () => {
  it('MEMBERs in source order, each with the whole statement as its range; a repeat takes an ordinal', async () => {
    const file = await extractOk(SOURCE);
    const members = file.nodes.filter((n) => n.label === 'MEMBER' || n.label === 'TYPE_DECL');
    expect(members.map((n) => `${short(n.id)} ${r(n)}`)).toEqual([
      'MEMBER:A 0:0-0:23',
      'MEMBER:B 0:0-0:23',
      'MEMBER:C 0:0-0:23',
      'MEMBER:Alias 1:0-1:17',
      'TYPE_DECL:K 2:0-4:16',
      'MEMBER:K.p 3:4-3:15',
      'MEMBER:K.q 3:4-3:15',
      'MEMBER:K.T 4:4-4:16',
      'MEMBER:A:1 5:0-5:13',
    ]);
    // A plain MEMBER's properties: the name alone (no type_text, no all_names).
    for (const n of members.filter((m) => m.label === 'MEMBER')) {
      expect(n.properties).toStrictEqual({
        name: n.id.replace(/^.*[.:]MEMBER:(?:K\.)?/, '').replace(/:1$/, ''),
      });
    }
  });

  // Round two (review of cd88522, decision 193): entry k of moreNameNodes is the k-th extra MEMBER's
  // name token, so a statement with two or more extra names pins the index (counted by hand: `*C`'s
  // star is column 7, C column 8; `type Alias` puts Alias at 5; `class K` K at 6).
  it("each MEMBER's and the TYPE_DECL's nameRange is its own name's identifier (decision 193)", async () => {
    const file = await extractOk(SOURCE);
    const named = file.nodes.filter((n) => n.label === 'MEMBER' || n.label === 'TYPE_DECL');
    expect(
      named.map(
        (n) => `${short(n.id)} ${n.nameRange === undefined ? '-' : r({ range: n.nameRange })}`,
      ),
    ).toEqual([
      'MEMBER:A 0:0-0:1',
      'MEMBER:B 0:4-0:5',
      'MEMBER:C 0:8-0:9',
      'MEMBER:Alias 1:5-1:10',
      'TYPE_DECL:K 2:6-2:7',
      'MEMBER:K.p 3:4-3:5',
      'MEMBER:K.q 3:7-3:8',
      'MEMBER:K.T 4:9-4:10',
      'MEMBER:A:1 5:0-5:1',
    ]);
  });

  it('DECLARES from the container, and a SYMBOL and DEFINES per name (the repeat DEFINES the same one)', async () => {
    const file = await extractOk(SOURCE);
    const edges = file.edges
      .filter((e) => e.type === 'DECLARES' || e.type === 'DEFINES')
      .filter((e) => e.to.key.includes('MEMBER') || e.from.key.includes('MEMBER'))
      .map((e) => `${e.type} ${short(e.from.key)} -> ${short(e.to.key)}`);
    expect(edges).toEqual([
      'DECLARES MODULE:$root -> MEMBER:A',
      'DEFINES MEMBER:A -> `m.py`/A.',
      'DECLARES MODULE:$root -> MEMBER:B',
      'DEFINES MEMBER:B -> `m.py`/B.',
      'DECLARES MODULE:$root -> MEMBER:C',
      'DEFINES MEMBER:C -> `m.py`/C.',
      'DECLARES MODULE:$root -> MEMBER:Alias',
      'DEFINES MEMBER:Alias -> `m.py`/Alias.',
      'DECLARES TYPE_DECL:K -> MEMBER:K.p',
      'DEFINES MEMBER:K.p -> `m.py`/K#p.',
      'DECLARES TYPE_DECL:K -> MEMBER:K.q',
      'DEFINES MEMBER:K.q -> `m.py`/K#q.',
      'DECLARES TYPE_DECL:K -> MEMBER:K.T',
      'DEFINES MEMBER:K.T -> `m.py`/K#T.',
      'DECLARES MODULE:$root -> MEMBER:A:1',
      'DEFINES MEMBER:A:1 -> `m.py`/A.',
    ]);
    const variables = file.symbols
      .filter((s) => s.properties['kind'] === 'variable')
      .map((s) => s.fqn);
    expect(variables).toEqual([
      '`m.py`/A.',
      '`m.py`/B.',
      '`m.py`/C.',
      '`m.py`/Alias.',
      '`m.py`/K#p.',
      '`m.py`/K#q.',
      '`m.py`/K#T.',
    ]);
  });

  it("walks each initializer once: one CALL per call, and REACHING_DEF from each name's last MEMBER", async () => {
    const file = await extractOk(SOURCE);
    const calls = file.nodes.filter((n) => n.label === 'CALL');
    expect(
      calls.map((n) => `${short(n.id)} ${String(n.properties['callee_name'])} ${r(n)}`),
    ).toEqual([
      'CALL:$root:0 f 0:13-0:17',
      'CALL:$root:1 g 0:19-0:23',
      'CALL:$root:2 h 1:13-1:17',
      'CALL:$root:3 print 6:0-6:11',
    ]);
    const reaching = file.edges
      .filter((e) => e.type === 'REACHING_DEF')
      .map((e) => `${short(e.from.key)} -> ${short(e.to.key)} ${String(e.properties['variable'])}`);
    expect(reaching).toEqual(['MEMBER:A:1 -> CALL:$root:3 A', 'MEMBER:B -> CALL:$root:3 B']);
  });

  it('a statement that binds no name is still walked whole for its calls, and no MEMBER', async () => {
    const file = await extractOk('a.b, c[k()] = f(), 2\n');
    expect(file.nodes.filter((n) => n.label === 'MEMBER')).toEqual([]);
    const callees = file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => String(n.properties['callee_name']));
    expect(callees.toSorted()).toEqual(['f', 'k']);
  });
});

// ── classScope (decision 154): what a class body binds, and its type parameters ──

/** Each binding as `<name> <i|b> <row>:<col>` (i: imported, b: any other form; the node's start). */
const bindingsOf = (scope: ReturnType<NonNullable<typeof pythonAdapter.classScope>>) =>
  scope?.bindings.map(
    (b) =>
      `${b.name} ${b.imported ? 'i' : 'b'} ${b.node.startPosition.row}:${b.node.startPosition.column}`,
  );

const CLASS_SOURCE = [
  /*  0 */ 'class K[T, *Ts, **P](Base):',
  /*  1 */ '    a = 1',
  /*  2 */ '    from m import b, c as d',
  /*  3 */ '    def f(self):',
  /*  4 */ '        inner = 1',
  /*  5 */ '    class J:',
  /*  6 */ '        z = 1',
  /*  7 */ '    for e in x:',
  /*  8 */ '        pass',
  /*  9 */ '    global g',
  /* 10 */ '    g = 2',
  /* 11 */ '    match v:',
  /* 12 */ '        case [h, *i]:',
  /* 13 */ '            pass',
  /* 14 */ '    type U = int',
  /* 15 */ '    (w := 1)',
  /* 16 */ '    del a',
  /* 17 */ '    lam = lambda q: q',
  '',
].join('\n');

describe('python.ts classScope (decision 154)', () => {
  it("a class's body bindings in source order, imports marked, global names dropped, and its type parameters", async () => {
    const got = await withRoot(CLASS_SOURCE, (root) => {
      const scope = pythonAdapter.classScope?.(root.namedChildren[0] ?? root);
      return { bindings: bindingsOf(scope), typeParams: scope?.typeParams };
    });
    expect(got).toStrictEqual({
      bindings: [
        'a b 1:4',
        'b i 2:4', // the import statement
        'd i 2:4', // its local name
        'f b 3:8', // a def's name; its body is its own scope
        'J b 5:10', // a nested class's name; its body is its own
        'e b 7:8',
        'h b 12:14',
        'i b 12:18',
        'U b 14:9',
        'w b 15:5',
        'a b 16:8',
        'lam b 17:4', // a lambda's parameter q binds the lambda, not the class
      ],
      typeParams: ['T', 'Ts', 'P'],
    });
  });

  // Round two (review r2-5): a name a global or nonlocal statement declares is dropped wherever that
  // statement is, after the binding too (Python rejects that order; the grammar parses it).
  it('a global or nonlocal after the binding still drops it', async () => {
    const got = await withRoot(
      'class K:\n    g = 1\n    h = 2\n    k = 3\n    global g\n    nonlocal h\n',
      (root) => bindingsOf(pythonAdapter.classScope?.(root.namedChildren[0] ?? root)),
    );
    expect(got).toEqual(['k b 3:4']);
  });

  it('a decorated class is its definition; a class without type parameters has none', async () => {
    const got = await withRoot('@dec\nclass D:\n    a = 1\n', (root) => {
      const scope = pythonAdapter.classScope?.(root.namedChildren[0] ?? root);
      return { bindings: bindingsOf(scope), typeParams: scope?.typeParams };
    });
    expect(got).toStrictEqual({ bindings: ['a b 2:4'], typeParams: [] });
  });

  it('a bounded and a constrained type parameter give their names', async () => {
    const got = await withRoot(
      'class K[A: int, B: (int, str)]:\n    pass\n',
      (root) => pythonAdapter.classScope?.(root.namedChildren[0] ?? root)?.typeParams,
    );
    expect(got).toEqual(['A', 'B']);
  });

  it('a function, a decorated function and a statement open no class scope', async () => {
    const got = await withRoot('def f():\n    a = 1\n@d\ndef g():\n    pass\nx = 1\n', (root) =>
      root.namedChildren.map((node) => pythonAdapter.classScope?.(node)),
    );
    expect(got).toEqual([undefined, undefined, undefined]);
  });
});
