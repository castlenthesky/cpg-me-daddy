// The Python declaration table on real trees (the pinned wasm grammar): what `classify` says about each
// statement, from python.ts's contract (the archive's rules, decisions 107 and 113). Signatures follow the
// archive's format, plus defaults, splat stars and the `*` and `/` separators (stop-list 197, sprint 42);
// docstring heads, kinds, params and exported come from the source as written. Controller decision 132:
// the builtin TYPE table is Python 3.12's `builtins` classes (the decision's 26 names plus the
// BaseException hierarchy, CPython's own list). Decision 134: a module-level `__all__` written as a
// literal list or tuple of identifier strings is read as its names (CPython 3.12's ast reading of
// such a literal, narrowed to plain names).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ContainerKind, DeclarationInfo, SyntaxNode } from './contract';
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
const MAIN = wsPath('main.py');

/** A node as its type and `row:col` start. */
const at = (node: SyntaxNode | undefined) =>
  node === undefined
    ? undefined
    : `${node.type}@${String(node.startPosition.row)}:${String(node.startPosition.column)}`;

/** A node as its text, then type and `row:col` start (a name token). */
const token = (node: SyntaxNode | undefined) =>
  node === undefined ? undefined : `${node.text} ${at(node) ?? ''}`;

/** A readable projection of an info: nodes by type and `row:col` start, absent fields left out. */
function summary(info: DeclarationInfo | undefined): unknown {
  if (info === undefined) return undefined;
  if (info.declares === 'METHOD') {
    return {
      ...info,
      nameNode:
        info.nameNode === undefined
          ? undefined
          : `${info.nameNode.text} ${at(info.nameNode) ?? ''}`,
      body: at(info.body),
      params: info.params.map((p) => [p.name, p.typeText, p.defaultText, at(p.node)]),
    };
  }
  if (info.declares === 'TYPE_DECL') {
    const { bases, ...rest } = info;
    const read = bases?.map((b) =>
      b.builtin === undefined
        ? [b.nameParts.join('.'), at(b.nameNode)]
        : [b.nameParts.join('.'), at(b.nameNode), b.builtin],
    );
    return {
      ...rest,
      nameNode: token(info.nameNode),
      body: at(info.body),
      ...(read === undefined ? {} : { bases: read }),
    };
  }
  return {
    ...info,
    nameNode: token(info.nameNode),
    moreNameNodes: info.moreNameNodes?.map(token),
    value: at(info.value),
  };
}

/**
 * Parses `source` and classifies the statement at `path` (indices into named children: the module's,
 * then a class's body), as a MODULE child at depth 1 and a TYPE_DECL child below.
 */
async function classifyAt(source: string, ...path: number[]): Promise<unknown> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    let node: SyntaxNode | undefined = parsed.handle.root;
    let container: ContainerKind = 'MODULE';
    for (const [depth, index] of path.entries()) {
      if (depth > 0) {
        const body: SyntaxNode | null | undefined =
          node?.type === 'decorated_definition'
            ? node.childForFieldName('definition')?.childForFieldName('body')
            : node?.childForFieldName('body');
        node = body ?? undefined;
        container = 'TYPE_DECL';
      }
      node = node?.namedChildren[index];
    }
    if (node === undefined) throw new Error(`no node at ${path.join('.')}`);
    return summary(pythonAdapter.classify(node, container));
  } finally {
    parsed.handle.release();
  }
}

/** An info's docstringHead; undefined when it has none. */
const headOf = (got: unknown): unknown =>
  typeof got === 'object' && got !== null && 'docstringHead' in got ? got.docstringHead : undefined;

/** A hand-built node at 0:0 (sprint 40): `kids` are its named children, `fields` its named fields. */
function fake(
  type: string,
  text: string,
  kids: readonly SyntaxNode[] = [],
  fields: Readonly<Record<string, SyntaxNode>> = {},
): SyntaxNode {
  return {
    type,
    text,
    startPosition: { row: 0, column: 0 },
    endPosition: { row: 0, column: text.length },
    startIndex: 0,
    endIndex: text.length,
    namedChildren: kids,
    childForFieldName: (name) => fields[name] ?? null,
  };
}

// Decision 114 in every param shape: the real grammar gave a MISSING name only as a bare identifier
// (robustness.test.ts), so the other shapes are hand-built, each with an empty-named identifier.
const EMPTY = fake('identifier', '');
const INT = fake('type', 'int');
const ONE = fake('integer', '1');
const HOLES: readonly (readonly [string, SyntaxNode])[] = [
  ['identifier', EMPTY],
  ['typed_parameter', fake('typed_parameter', ': int', [EMPTY, INT], { type: INT })],
  ['default_parameter', fake('default_parameter', '=1', [EMPTY, ONE], { name: EMPTY, value: ONE })],
  [
    'typed_default_parameter',
    fake('typed_default_parameter', ': int=1', [EMPTY, INT, ONE], {
      name: EMPTY,
      type: INT,
      value: ONE,
    }),
  ],
  ['list_splat_pattern', fake('list_splat_pattern', '*', [EMPTY])],
  ['dictionary_splat_pattern', fake('dictionary_splat_pattern', '**', [EMPTY])],
  [
    'typed splat',
    fake('typed_parameter', '*: int', [fake('list_splat_pattern', '*', [EMPTY]), INT], {
      type: INT,
    }),
  ],
];

const fn = (over: Record<string, unknown>) => ({
  declares: 'METHOD',
  kind: 'function',
  exported: true,
  async: false,
  ...over,
});

describe('functions and methods', () => {
  it('a module-level function: name, kind, signature, params, body', async () => {
    expect(await classifyAt('def greet(name, times=1):\n    pass\n', 0)).toEqual(
      fn({
        name: 'greet',
        nameNode: 'greet identifier@0:4',
        signature: 'greet(name, times=1)',
        params: [
          ['name', undefined, undefined, 'identifier@0:10'],
          ['times', undefined, '1', 'default_parameter@0:16'],
        ],
        body: 'block@1:4',
      }),
    );
  });

  it.each([
    ['def __init__(self, name):\n        pass', 'constructor', false, '__init__(self, name)'],
    ['def m(self, x: int) -> str:\n        ...', 'method', true, 'm(self, x: int) -> str'],
    ['def _m(self):\n        pass', 'method', false, '_m(self)'],
  ])('in a class body: %j', async (def, kind, exported, signature) => {
    const got = await classifyAt(`class C:\n    ${def}\n`, 0, 0);
    expect(got).toMatchObject({ declares: 'METHOD', kind, exported, signature });
  });

  it('the same def at module level is a function, whatever its name', async () => {
    expect(await classifyAt('def __init__(self):\n    pass\n', 0)).toMatchObject({
      kind: 'function',
      exported: false,
    });
  });

  it.each([
    ['async def fetch(url):\n    pass\n', true],
    ['async  def fetch(url):\n    pass\n', true],
    ['def asyncfetch(url):\n    pass\n', false],
    ['def fetch(asyncio):\n    pass\n', false],
    ['async\tdef fetch(url):\n    pass\n', true], // r2 (review 11): any whitespace
  ])('async from the keyword: %j', async (source, async) => {
    expect(await classifyAt(source, 0)).toMatchObject({ async });
  });

  it('every parameter shape: typed, defaulted, both, splats, typed splats; separators are no param', async () => {
    const source =
      "def f(a, b: int, c=2, d: str = 'x', /, *args: int, e, **kw):\n    pass\n" +
      'def g(*, k, **opts: dict) -> None:\n    pass\n';
    expect(await classifyAt(source, 0)).toMatchObject({
      signature: "f(a, b: int, c=2, d: str = 'x', /, *args: int, e, **kw)",
      params: [
        ['a', undefined, undefined, 'identifier@0:6'],
        ['b', 'int', undefined, 'typed_parameter@0:9'],
        ['c', undefined, '2', 'default_parameter@0:17'],
        ['d', 'str', "'x'", 'typed_default_parameter@0:22'],
        ['args', 'int', undefined, 'typed_parameter@0:39'],
        ['e', undefined, undefined, 'identifier@0:51'],
        ['kw', undefined, undefined, 'dictionary_splat_pattern@0:54'],
      ],
    });
    expect(await classifyAt(source, 1)).toMatchObject({
      signature: 'g(*, k, **opts: dict) -> None',
      params: [
        ['k', undefined, undefined, 'identifier@2:9'],
        ['opts', 'dict', undefined, 'typed_parameter@2:12'],
      ],
    });
  });

  // Stop-list 197: the signature tells `b`, `*b`, `**b` and `b=1` apart, so interfaceHash does. Each
  // param is normalized (PEP 8 spacing: `b=1` untyped, `b: int = 1` typed); defaults and annotations
  // are their source text, a separator stands where it was written.
  it.each([
    ['def f(b):', 'f(b)'],
    ['def f(*b):', 'f(*b)'],
    ['def f(**b):', 'f(**b)'],
    ['def f(b=1):', 'f(b=1)'],
    ['def f(b = 1):', 'f(b=1)'],
    ['def f(b:int=1):', 'f(b: int = 1)'],
    ['def f(*b: int, **c: str):', 'f(*b: int, **c: str)'],
    ['def f(b:int, * args:int, ** kw):', 'f(b: int, *args: int, **kw)'], // r2 (review 10)
    ['def f(a, /):', 'f(a, /)'],
    ['def f(*, a):', 'f(*, a)'],
    ['def f(a=g(1, 2), b=[]):', 'f(a=g(1, 2), b=[])'],
    ['def f(a={\n    "k": 1,\n}):', 'f(a={\n    "k": 1,\n})'],
  ])('%j has the signature %j', async (def, signature) => {
    expect(await classifyAt(`${def}\n    pass\n`, 0)).toMatchObject({ signature });
  });

  // r2 (review 9): only the six parameter shapes are params; a tuple pattern is none
  it('a tuple-pattern parameter is no param', async () => {
    expect(await classifyAt('def h(a, (b, c)):\n    pass\n', 0)).toMatchObject({
      signature: 'h(a)',
      params: [['a', undefined, undefined, 'identifier@0:6']],
    });
  });

  it('a recovered def with no parameter written (rung 09) has none', async () => {
    expect(await classifyAt('def broken(:\n    pass\n', 0)).toMatchObject({
      name: 'broken',
      signature: 'broken()',
      params: [],
    });
  });

  it.each(HOLES)(
    'an empty name in a %s is no param; the next keeps its position (decision 114)',
    (_shape, hole) => {
      const z = fake('identifier', 'z');
      const parameters = fake('parameters', '', [hole, z]);
      const def = fake('function_definition', 'def f(z):', [], {
        name: fake('identifier', 'f'),
        parameters,
      });
      expect(pythonAdapter.classify(def, 'MODULE')).toMatchObject({
        signature: 'f(z)',
        params: [{ name: 'z', ordinal: 1, node: z }],
      });
    },
  );

  it.each([
    ['"""Say hello.\n\n    More."""', 'Say hello.'],
    ["'''  Padded.  '''", 'Padded.'],
    ['r"""\n    Raw first line.\n    """', 'Raw first line.'],
    ["'single'", 'single'],
    ['""""""', undefined],
    ['"   "', undefined],
    // r2 (review 10): the first line is trimmed again; a plain str only (u, r or none), decision 324b/324c; only the first statement
    ['"""Head.   \n\n    more"""', 'Head.'],
    ['R"""Raw."""', 'Raw.'],
    ['rf"""Both."""', undefined],
    ['pass\n    """late"""', undefined],
    ['x = "not a docstring"', undefined],
    ['pass', undefined],
  ])('the docstring head of a body opening with %j', async (first, head) => {
    const got = await classifyAt(`def f():\n    ${first}\n`, 0);
    expect(got).toMatchObject({ name: 'f' });
    expect(headOf(got)).toBe(head);
  });
});

describe('a class header: its positional dotted-name bases (decision 126)', () => {
  it('reads names, dotted names and subscript values, in order; nothing else; absent when none', async () => {
    const got = await classifyAt(
      'class A(B, c.D, E[F], x[], f(), *g, key=H, (I), p.q.R):\n    pass\n',
      0,
    );
    // `class A(` 8: B 8; c 11, D 13; E 16; x 22 (its index is a MISSING identifier); r2 (review 5):
    // p 48, q 50, R 52.
    expect(got).toMatchObject({
      bases: [
        ['B', 'identifier@0:8'],
        ['c.D', 'identifier@0:13'],
        ['E', 'identifier@0:16'],
        ['x', 'identifier@0:22'],
        ['p.q.R', 'identifier@0:52'],
      ],
    });
    for (const source of [
      'class A:\n    pass\n',
      'class A():\n    pass\n',
      'class A(f()):\n    pass\n',
    ]) {
      expect(await classifyAt(source, 0)).not.toHaveProperty('bases');
    }
  });

  it('a name with an empty segment (a MISSING identifier) is no base, as decision 118 reads a name', () => {
    // Hand-built (sprint 40): the real grammar gave no MISSING identifier as a base name.
    const ok = fake('identifier', 'B');
    const dottedHole = fake('attribute', 'a.', [fake('identifier', 'a'), EMPTY], {
      object: fake('identifier', 'a'),
      attribute: EMPTY,
    });
    const headHole = fake('attribute', '.b', [EMPTY, fake('identifier', 'b')], {
      object: EMPTY,
      attribute: fake('identifier', 'b'),
    });
    const subscriptHole = fake('subscript', '[i]', [EMPTY, fake('identifier', 'i')], {
      value: EMPTY,
    });
    const args = fake('argument_list', '(...)', [EMPTY, dottedHole, headHole, subscriptHole, ok]);
    const name = fake('identifier', 'C');
    const body = fake('block', 'pass');
    const cls = fake('class_definition', 'class C', [name, args, body], {
      name,
      superclasses: args,
      body,
    });
    expect(summary(pythonAdapter.classify(cls, 'MODULE'))).toMatchObject({
      bases: [['B', 'identifier@0:0']],
    });
  });
});

/** A builtin type's SYMBOL parts (decision 132): `site:python-stdlib`<name>#`. */
const typeSymbol = (name: string) => ({
  scheme: 'site',
  package: 'python-stdlib',
  descriptors: [{ kind: 'type', name }],
});

// CPython 3.12 (Linux): `[n for n in dir(builtins) if isinstance(getattr(builtins, n), type)]`
// without `__loader__`: the decision's 26 names, then the exception and warning hierarchy.
const BUILTIN_TYPES = `
bool bytearray bytes classmethod complex dict enumerate filter float frozenset int list map memoryview
object property range reversed set slice staticmethod str super tuple type zip
ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup BlockingIOError
BrokenPipeError BufferError BytesWarning ChildProcessError ConnectionAbortedError ConnectionError
ConnectionRefusedError ConnectionResetError DeprecationWarning EOFError EncodingWarning
EnvironmentError Exception ExceptionGroup FileExistsError FileNotFoundError FloatingPointError
FutureWarning GeneratorExit IOError ImportError ImportWarning IndentationError IndexError
InterruptedError IsADirectoryError KeyError KeyboardInterrupt LookupError MemoryError
ModuleNotFoundError NameError NotADirectoryError NotImplementedError OSError OverflowError
PendingDeprecationWarning PermissionError ProcessLookupError RecursionError ReferenceError
ResourceWarning RuntimeError RuntimeWarning StopAsyncIteration StopIteration SyntaxError
SyntaxWarning SystemError SystemExit TabError TimeoutError TypeError UnboundLocalError
UnicodeDecodeError UnicodeEncodeError UnicodeError UnicodeTranslateError UnicodeWarning UserWarning
ValueError Warning ZeroDivisionError
`
  .trim()
  .split(/\s+/);

// Builtin names that are no type (functions, constants), names CPython 3.12 on Linux lacks, and
// near misses: none is in the table.
const NOT_TYPES = `
__loader__ WindowsError PythonFinalizationError len print abs isinstance open iter callable
NotImplemented Ellipsis Any Enum Protocol exception EXCEPTION Object
`
  .trim()
  .split(/\s+/);

describe('decision 132: a base naming a builtin type', () => {
  it('one name in the table carries its type SYMBOL parts; a subscript its value; nothing else', async () => {
    // `class A(` 8: Exception 8; list 19; Foo 30; builtins 35, ValueError 44; len 56; object 61.
    const got = await classifyAt(
      'class A(Exception, list[int], Foo, builtins.ValueError, len, object):\n    pass\n',
      0,
    );
    expect(got).toMatchObject({
      bases: [
        ['Exception', 'identifier@0:8', typeSymbol('Exception')],
        ['list', 'identifier@0:19', typeSymbol('list')],
        ['Foo', 'identifier@0:30'],
        ['builtins.ValueError', 'identifier@0:44'],
        ['len', 'identifier@0:56'],
        ['object', 'identifier@0:61', typeSymbol('object')],
      ],
    });
  });

  it('the table is every class in Python 3.12 builtins, and holds nothing else', async () => {
    expect(BUILTIN_TYPES).toHaveLength(95);
    const all = await classifyAt(`class A(${BUILTIN_TYPES.join(', ')}):\n    pass\n`, 0);
    const bases = typeof all === 'object' && all !== null && 'bases' in all ? all.bases : [];
    expect(Array.isArray(bases) ? bases.map((b: unknown[]) => b[2]) : bases).toEqual(
      BUILTIN_TYPES.map(typeSymbol),
    );
    const none = await classifyAt(`class B(${NOT_TYPES.join(', ')}):\n    pass\n`, 0);
    expect(
      typeof none === 'object' && none !== null && 'bases' in none ? none.bases : undefined,
    ).toEqual(NOT_TYPES.map((name) => [name, expect.any(String)]));
  });
});

describe('classes and members', () => {
  it('a class: kind class, exported by name, structural, its docstring and body', async () => {
    expect(await classifyAt('class Greeter(Base):\n    """A greeter."""\n    x = 1\n', 0)).toEqual({
      declares: 'TYPE_DECL',
      name: 'Greeter',
      // decision 193: the class's name token, after `class ` (6 columns)
      nameNode: 'Greeter identifier@0:6',
      kind: 'class',
      exported: true,
      structural: true,
      docstringHead: 'A greeter.',
      body: 'block@1:4',
      // decision 126: `class Greeter(` is 14 columns
      bases: [['Base', 'identifier@0:14']],
    });
    expect(await classifyAt('class _Hidden:\n    pass\n', 0)).toMatchObject({
      name: '_Hidden',
      exported: false,
    });
  });

  // Decision 193: nameNode is the target's own identifier; for a tuple or list target, moreNameNodes
  // holds each further name's identifier in moreNames order (`a = b = 1` binds `a` alone, decision 137).
  it.each([
    ['X = 1', { name: 'X', nameNode: 'X identifier@0:0', value: 'integer@0:4' }],
    [
      'X: int = 1',
      { name: 'X', nameNode: 'X identifier@0:0', typeText: 'int', value: 'integer@0:9' },
    ],
    ['X: int', { name: 'X', nameNode: 'X identifier@0:0', typeText: 'int' }],
    ['a = b = 1', { name: 'a', nameNode: 'a identifier@0:0', value: 'assignment@0:4' }],
    // Decision 137 (sprint 61): a tuple or list target names a MEMBER per name.
    [
      'a, b = 1, 2',
      {
        name: 'a',
        nameNode: 'a identifier@0:0',
        moreNames: ['b'],
        moreNameNodes: ['b identifier@0:3'],
        value: 'expression_list@0:7',
      },
    ],
    [
      '[a, b] = 1, 2',
      {
        name: 'a',
        nameNode: 'a identifier@0:1',
        moreNames: ['b'],
        moreNameNodes: ['b identifier@0:4'],
        value: 'expression_list@0:9',
      },
    ],
  ])('%j is a MEMBER', async (source, want) => {
    expect(await classifyAt(`${source}\n`, 0)).toEqual({ declares: 'MEMBER', ...want });
  });

  it('a class-level assignment is a MEMBER of the class', async () => {
    expect(await classifyAt('class C:\n    greeting = "hello"\n', 0, 0)).toEqual({
      declares: 'MEMBER',
      name: 'greeting',
      nameNode: 'greeting identifier@1:4',
      value: 'string@1:15',
    });
  });

  it.each([
    'a.b, c[0] = 1, 2',
    'self.x = 1',
    'x[0] = 1',
    'x += 1',
    'x',
    'print(x)',
    '"""a docstring"""',
  ])('%j is no MEMBER', async (source) => {
    expect(await classifyAt(`${source}\n`, 0)).toBeUndefined();
  });
});

// Decision 134: a module-level `__all__` whose value is a list or tuple of identifier strings
// (comments aside; an optional u or r prefix; any quotes) is read as those names. One row per line:
// `<source> => <names, space-separated>` (`[]` for none), the value's `type@row:col` after `@`.
const LITERAL_ALL = `
__all__ = ['a', "b"]                          => a b      @ list@0:10
__all__ = ('a',)                              => a        @ tuple@0:10
__all__ = []                                  => []       @ list@0:10
__all__: list[str] = ['a']                    => a        @ list@0:21
__all__ = [u'a', r"b", '''c''', """d"""]        => a b c d  @ list@0:10
__all__ = ['café', '_x', 'a1']                => café _x a1 @ list@0:10
__all__ = (U'a', R"b")                        => a b      @ tuple@0:10
__all__ = ()                                  => []       @ tuple@0:10
`
  .trim()
  .split('\n')
  .map((row) => {
    const [source = '', rest = ''] = row.split('=>').map((s) => s.trim());
    const [names = '', value = ''] = rest.split(' @ ').map((s) => s.trim());
    return [source, names === '[]' ? [] : names.split(' '), value] as const;
  });

// Not a literal list or tuple of names: no allNames, whatever else the MEMBER says.
const NOT_LITERAL_ALL = [
  "__all__ = [f'a']",
  "__all__ = [b'a']",
  // r2 (review 5): every other prefix CPython 3.12 knows, and `ur`, which it rejects.
  "__all__ = [rf'a']",
  "__all__ = [fr'a']",
  "__all__ = [rb'a']",
  "__all__ = [br'a']",
  "__all__ = [F'a']",
  "__all__ = [B'a']",
  "__all__ = [ur'a']",
  "__all__ = ['a' 'b']",
  "__all__ = ['a', *x]",
  "__all__ = ['a b']",
  "__all__ = ['']",
  "__all__ = ['1a']",
  "__all__ = ['a\\x62']",
  "__all__ = ('a')",
  '__all__ = x',
  "__all__ = ['a'] + x",
  '__all__ = [n for n in x]',
  "__all__ = ['a', 1]",
  "__all__ = [['a']]",
  "__all__ = {'a'}",
  "__all__ = ['a', x]",
  "__all__ = b = ['a']",
  '__all__: list[str]',
];

describe('decision 134: a literal module-level __all__', () => {
  it.each(LITERAL_ALL)('%j gives allNames', async (source, allNames, value) => {
    expect(await classifyAt(`${source}\n`, 0)).toMatchObject({
      declares: 'MEMBER',
      name: '__all__',
      allNames,
      value,
    });
  });

  it('comments between the elements are not elements', async () => {
    const got = await classifyAt("__all__ = [  # x\n    'a',  # y\n    'b',\n]\n", 0);
    expect(got).toMatchObject({ name: '__all__', allNames: ['a', 'b'] });
  });

  it.each(NOT_LITERAL_ALL)('%j gives none', async (source) => {
    const got = await classifyAt(`${source}\n`, 0);
    expect(got).toMatchObject({ declares: 'MEMBER', name: '__all__' });
    expect(got).not.toHaveProperty('allNames');
  });

  it('only `__all__`, and only at module level', async () => {
    expect(await classifyAt("names = ['a']\n", 0)).toEqual({
      declares: 'MEMBER',
      name: 'names',
      nameNode: 'names identifier@0:0',
      value: 'list@0:8',
    });
    expect(await classifyAt("class C:\n    __all__ = ['a']\n", 0, 0)).toEqual({
      declares: 'MEMBER',
      name: '__all__',
      nameNode: '__all__ identifier@1:4',
      value: 'list@1:14',
    });
  });
});

describe('decorated definitions (decision 107)', () => {
  it('a decorated function is its inner function, name token included', async () => {
    const decorated = await classifyAt('@register\n@other(1)\ndef greet(name):\n    pass\n', 0);
    expect(decorated).toMatchObject({
      declares: 'METHOD',
      name: 'greet',
      nameNode: 'greet identifier@2:4',
      kind: 'function',
      signature: 'greet(name)',
      body: 'block@3:4',
    });
  });

  it('a decorated class is its inner class', async () => {
    expect(await classifyAt('@dataclass\nclass P:\n    x: int\n', 0)).toEqual({
      declares: 'TYPE_DECL',
      name: 'P',
      // decision 193: the inner class's name token, never the decorator's line
      nameNode: 'P identifier@1:6',
      kind: 'class',
      exported: true,
      structural: true,
      body: 'block@2:4',
    });
  });

  it("keeps the container: a class body's @property and its setter are methods", async () => {
    const source =
      'class C:\n    @property\n    def label(self):\n        return 1\n' +
      '    @label.setter\n    async def label(self, value):\n        pass\n';
    expect(await classifyAt(source, 0, 0)).toMatchObject({
      name: 'label',
      kind: 'method',
      signature: 'label(self)',
      nameNode: 'label identifier@2:8',
    });
    expect(await classifyAt(source, 0, 1)).toMatchObject({
      name: 'label',
      kind: 'method',
      async: true,
      signature: 'label(self, value)',
    });
  });

  it('a decorated method inside a decorated class keeps its own container', async () => {
    const source = '@dataclass\nclass C:\n    @staticmethod\n    def __init__():\n        pass\n';
    expect(await classifyAt(source, 0, 0)).toMatchObject({ kind: 'constructor', name: '__init__' });
  });
});

// r2 (review 14): a header without a name, or a def without parameters, is no declaration. Real parses
// turn such headers into ERROR, so these are hand-built nodes with only the named fields.
function headerOnly(type: string, fields: Readonly<Record<string, SyntaxNode>>): SyntaxNode {
  return {
    type,
    startPosition: { row: 0, column: 0 },
    endPosition: { row: 0, column: 9 },
    startIndex: 0,
    endIndex: 9,
    text: 'def f():',
    namedChildren: Object.values(fields),
    childForFieldName: (name) => fields[name] ?? null,
  };
}
const NAME = headerOnly('identifier', {});
const PARAMS = headerOnly('parameters', {});

describe('a header missing a field', () => {
  it.each([
    [
      'a function without a name',
      headerOnly('function_definition', { parameters: PARAMS }),
      'MODULE',
    ],
    ['a function without parameters', headerOnly('function_definition', { name: NAME }), 'MODULE'],
    [
      'a method without a name',
      headerOnly('function_definition', { parameters: PARAMS }),
      'TYPE_DECL',
    ],
    ['a class without a name', headerOnly('class_definition', {}), 'MODULE'],
  ] as const)('%s is undefined', (_name, node, container) => {
    expect(pythonAdapter.classify(node, container)).toBeUndefined();
  });

  it('the same function with both fields is a METHOD (anti-vacuity)', () => {
    const both = headerOnly('function_definition', { name: NAME, parameters: PARAMS });
    expect(pythonAdapter.classify(both, 'MODULE')).toMatchObject({
      declares: 'METHOD',
      params: [],
    });
  });
});

describe('everything else is no node (sparse by design)', () => {
  it.each([
    'import os',
    'from a import b',
    'if x:\n    def f():\n        pass',
    'for i in x:\n    y = i',
    'while x:\n    pass',
    'try:\n    pass\nexcept E:\n    pass',
    'with x as y:\n    z = y',
    'global g',
    'pass',
    'lambda: 1',
    '# a comment',
    ')',
  ])('%j', async (source) => {
    expect(await classifyAt(`${source}\n`, 0)).toBeUndefined();
  });
});

// Post-implementation (sabotage #12): decision 132 names ONE name. A dotted base whose first
// segment is in the builtin type table (`Exception.Sub`, `object.Mixin`) carries no builtin.
describe('post-implementation (sabotage #12): a dotted base never carries a builtin type', () => {
  it('a dotted base whose first segment names a builtin type carries none', async () => {
    // `class A(` 8: Exception 8, `.` 17, Sub 18; `, ` then object 23, `.` 29, Mixin 30.
    const got = await classifyAt('class A(Exception.Sub, object.Mixin):\n    pass\n', 0);
    expect(got).toMatchObject({
      bases: [
        ['Exception.Sub', 'identifier@0:18'],
        ['object.Mixin', 'identifier@0:30'],
      ],
    });
  });
});

// Post-implementation (the controller probe, sprint 46): an unparenthesized tuple, the form
// asyncio's submodules write (`__all__ = 'iscoroutinefunction', 'iscoroutine'`), is a literal tuple
// to CPython's ast; the grammar calls it an `expression_list`.
describe('post-implementation (probe): an unparenthesized tuple is a literal __all__', () => {
  it.each([
    ["__all__ = 'a', 'b'", ['a', 'b']],
    ["__all__ = 'a',", ['a']],
  ])('%j gives allNames', async (source, allNames) => {
    expect(await classifyAt(`${source}\n`, 0)).toMatchObject({
      name: '__all__',
      allNames,
      value: 'expression_list@0:10',
    });
  });

  it('one that holds a name is none', async () => {
    const got = await classifyAt("__all__ = 'a', x\n", 0);
    expect(got).toMatchObject({ name: '__all__', value: 'expression_list@0:10' });
    expect(got).not.toHaveProperty('allNames');
  });
});

// Sprint 86c (controller decision 211(a, f)): `MemberInfo.exported` is set only by an adapter whose
// module-level variables can be exported (contract.ts); Python's export is its name, read by
// classify for a TYPE_DECL or METHOD, so no Python MEMBER info holds the key, at module level or in
// a class, and the walker writes no `exported` on a Python MEMBER.
describe("decision 211: a Python MEMBER's info holds no exported", () => {
  it.each([
    ['X = 1', [0]],
    ['_y: int = 2', [0]],
    ["__all__ = ['X']", [0]],
    ['a, b = 1, 2', [0]],
    ['class C:\n    x = 1\n', [0, 0]],
  ] as const)('%s', async (source, path) => {
    const got = await classifyAt(source, ...path);
    expect(got).toMatchObject({ declares: 'MEMBER' });
    expect(typeof got === 'object' && got !== null && 'exported' in got).toBe(false);
  });
});
