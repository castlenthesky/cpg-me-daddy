// Pass A on hand-built trees (no wasm), through extractFile with a scripted adapter: the walker's own
// rules, whatever the language. Expected values come from walk.ts's contract (decisions 91, 92, 95,
// 107, 113; ids by makeNodeId's rule, fqns by makeSymbolFqn's) and C-EXTRACT I3, I7, I17. The Python
// adapter's table on real trees is python-decl.test.ts; the ladder is ladder.test.ts.
import { isWorkspacePath, type SourceRange, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type {
  ContainerKind,
  DeclarationInfo,
  ExtractOutcome,
  ExtractRequest,
  LanguageAdapter,
  MemberInfo,
  MethodInfo,
  ParamInfo,
  SyntaxNode,
  TypeDeclInfo,
} from './contract';
import { extractFile } from './extractor';
import { pythonAdapter } from './python';

type At = readonly [row: number, column: number];

/** A tree node with no fields; `kids` are its named children. */
function n(type: string, start: At, end: At, kids: readonly SyntaxNode[] = []): SyntaxNode {
  return {
    type,
    startPosition: { row: start[0], column: start[1] },
    endPosition: { row: end[0], column: end[1] },
    startIndex: 0,
    endIndex: 0,
    text: '',
    namedChildren: kids,
    childForFieldName: () => null,
  };
}

const range = (a: At, b: At): SourceRange => ({
  startRow: a[0],
  startColumn: a[1],
  endRow: b[0],
  endColumn: b[1],
});

const wsPath = (value: string): WorkspacePath => {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
};

/** What the scripted adapter says about each node, and every call it got. */
function scripted(table: ReadonlyMap<SyntaxNode, DeclarationInfo>) {
  const calls: [SyntaxNode, ContainerKind][] = [];
  const adapter: LanguageAdapter = {
    ...pythonAdapter,
    language: 'lang',
    classify: (node, container) => {
      calls.push([node, container]);
      return table.get(node);
    },
  };
  return { adapter, calls };
}

/** Runs `make` once, on its first use inside a test, so a failure stays that test's own. */
function lazy<T>(make: () => T): () => T {
  let made: { readonly value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

const REV = '7e'.repeat(32);
const req = (root: SyntaxNode, over: Partial<ExtractRequest> = {}): ExtractRequest => ({
  path: wsPath('m.py'),
  grammarId: 'python',
  root,
  revision_id: REV,
  lineCount: 9,
  ...over,
});

function ok(outcome: ExtractOutcome) {
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.file;
}

const param = (name: string, node: SyntaxNode, more: Partial<ParamInfo> = {}): ParamInfo => ({
  name,
  node,
  ordinal: 0,
  ...more,
});
const method = (name: string, more: Partial<MethodInfo> = {}): MethodInfo => ({
  declares: 'METHOD',
  name,
  kind: 'function',
  signature: `${name}()`,
  exported: true,
  async: false,
  params: [],
  ...more,
});
const typeDecl = (name: string, body?: SyntaxNode, more: Partial<TypeDeclInfo> = {}) =>
  ({
    declares: 'TYPE_DECL',
    name,
    kind: 'class',
    exported: true,
    structural: true,
    body,
    ...more,
  }) as const;
const member = (name: string, more: Partial<MemberInfo> = {}): MemberInfo => ({
  declares: 'MEMBER',
  name,
  ...more,
});

const MOD = 'file:m.py:MODULE:$root';
const id = (kind: string, scope: string) => `file:m.py:${kind}:${scope}`;
const sym = (descriptors: string) => `\`m.py\`/${descriptors}`;
const edgeLines = (file: ReturnType<typeof ok>) =>
  file.edges.map((e) => `${e.type} ${e.from.key} -> ${e.to.key}`).toSorted();

// One function `f(a, b=1)` at module level, written over rows 0-1, its name at 0:4-0:5.
const F_NAME = n('identifier', [0, 4], [0, 5]);
const A = n('identifier', [0, 6], [0, 7]);
const B = n('default_parameter', [0, 9], [0, 12]);
const F = n('function_definition', [0, 0], [1, 8], [F_NAME]);
const F_INFO = method('f', {
  nameNode: F_NAME,
  signature: 'f(a, b)',
  params: [param('a', A), param('b', B, { ordinal: 1, defaultText: '1', typeText: 'int' })],
});

describe('a METHOD and its PARAMs (decisions 91, 92, 113)', () => {
  const root = n('module', [0, 0], [2, 0], [F]);
  const file = lazy(() => ok(extractFile(req(root), scripted(new Map([[F, F_INFO]])).adapter)));

  it('emits the METHOD with its range, nameRange and properties, then one PARAM per param', () => {
    // r2 (review 13): a parameter is never a visited node, only the root and the def
    expect(file().stats.astNodesVisited).toBe(2);
    expect(file().nodes.map((x) => [x.label, x.id])).toEqual([
      ['MODULE', MOD],
      ['METHOD', id('METHOD', 'f')],
      ['PARAM', id('PARAM', 'f.a')],
      ['PARAM', id('PARAM', 'f.b')],
    ]);
    expect(file().nodes[1]).toStrictEqual({
      label: 'METHOD',
      id: id('METHOD', 'f'),
      file: 'm.py',
      revision_id: REV,
      tier: 'structural',
      range: range([0, 0], [1, 8]),
      nameRange: range([0, 4], [0, 5]),
      properties: {
        name: 'f',
        kind: 'function',
        signature: 'f(a, b)',
        params_count: 2,
        exported: true,
        async: false,
        status: 'ready',
        // Loop 14 decision 665: a public function whose name the file writes nowhere else.
        name_unread: true,
      },
    });
  });

  it('gives a PARAM its ordinal as a property, never in its id, and its own range', () => {
    expect(file().nodes.slice(2)).toStrictEqual([
      {
        label: 'PARAM',
        id: id('PARAM', 'f.a'),
        file: 'm.py',
        revision_id: REV,
        tier: 'structural',
        range: range([0, 6], [0, 7]),
        properties: { name: 'a', ordinal: 0 },
      },
      {
        label: 'PARAM',
        id: id('PARAM', 'f.b'),
        file: 'm.py',
        revision_id: REV,
        tier: 'structural',
        range: range([0, 9], [0, 12]),
        properties: { name: 'b', ordinal: 1, type_text: 'int', default: '1' },
      },
    ]);
  });

  // Sprint 40 (decision 114): the ordinal is the adapter's, never the param's index in the list, so a
  // position the adapter left empty (a MISSING name) stays empty; params_count counts the PARAMs.
  it("writes each param's own ordinal, gaps included (decision 114)", () => {
    const info = method('f', {
      params: [param('a', A, { ordinal: 1 }), param('b', B, { ordinal: 3 })],
    });
    const gaps = ok(extractFile(req(root), scripted(new Map([[F, info]])).adapter));
    expect(gaps.nodes.filter((x) => x.label === 'PARAM').map((x) => x.properties)).toStrictEqual([
      { name: 'a', ordinal: 1 },
      { name: 'b', ordinal: 3 },
    ]);
    expect(gaps.nodes[1]?.properties).toMatchObject({ params_count: 2 });
  });

  it('DECLARES it from the MODULE, DEFINES its SYMBOL, HAS_PARAM each PARAM; no PARAM SYMBOL', () => {
    expect(edgeLines(file())).toEqual(
      [
        `DEFINES ${MOD} -> ${sym('')}`,
        `DECLARES ${MOD} -> ${id('METHOD', 'f')}`,
        `DEFINES ${id('METHOD', 'f')} -> ${sym('f().')}`,
        `HAS_PARAM ${id('METHOD', 'f')} -> ${id('PARAM', 'f.a')}`,
        `HAS_PARAM ${id('METHOD', 'f')} -> ${id('PARAM', 'f.b')}`,
      ].toSorted(),
    );
    expect(file().symbols).toStrictEqual([
      { fqn: sym(''), origin: 'local', language: 'lang', properties: { kind: 'module' } },
      { fqn: sym('f().'), origin: 'local', language: 'lang', properties: { kind: 'function' } },
    ]);
    expect(file().edges.every((e) => Object.keys(e.properties).length === 0)).toBe(true);
    expect(file().edges.find((e) => e.type === 'DECLARES')).toStrictEqual({
      type: 'DECLARES',
      from: { by: 'id', label: 'MODULE', key: MOD },
      to: { by: 'id', label: 'METHOD', key: id('METHOD', 'f') },
      properties: {},
    });
    expect(file().edges.find((e) => e.to.key === sym('f().'))).toStrictEqual({
      type: 'DEFINES',
      from: { by: 'id', label: 'METHOD', key: id('METHOD', 'f') },
      to: { by: 'fqn', label: 'SYMBOL', key: sym('f().') },
      properties: {},
    });
  });

  // r2 (review 2): DECLARES, then DEFINES, then each HAS_PARAM, in that order
  it("orders a METHOD's edges: DECLARES, DEFINES, then HAS_PARAM per param", () => {
    expect(file().edges.map((e) => `${e.type} ${e.to.key}`)).toEqual([
      `DEFINES ${sym('')}`,
      `DECLARES ${id('METHOD', 'f')}`,
      `DEFINES ${sym('f().')}`,
      `HAS_PARAM ${id('PARAM', 'f.a')}`,
      `HAS_PARAM ${id('PARAM', 'f.b')}`,
    ]);
  });

  it('writes docstring_head and the METHOD kind, signature, exported and async the adapter gives', () => {
    const G = n('function_definition', [3, 0], [4, 8]);
    const info = method('g', {
      kind: 'lambda_named',
      signature: 'g() -> int',
      exported: false,
      async: true,
      docstringHead: 'Head.',
    });
    const got = ok(
      extractFile(req(n('module', [0, 0], [5, 0], [G])), scripted(new Map([[G, info]])).adapter),
    );
    expect(got.nodes[1]?.properties).toStrictEqual({
      name: 'g',
      kind: 'lambda_named',
      signature: 'g() -> int',
      params_count: 0,
      exported: false,
      async: true,
      status: 'ready',
      docstring_head: 'Head.',
    });
    expect(got.nodes[1]).not.toHaveProperty('nameRange');
    // r2 (review 1): the SYMBOL's kind comes from the container (MODULE: function), not info.kind
    expect(got.symbols.map((s) => s.properties)).toStrictEqual([
      { kind: 'module' },
      { kind: 'function' },
    ]);
  });
});

// class C: x = 1; def m(self); class D: y. Rows 0-6, with distinct ranges per node.
const X = n('expression_statement', [1, 4], [1, 9]);
const SELF = n('identifier', [2, 10], [2, 14]);
const M = n('decorated_definition', [2, 4], [3, 12]);
const Y = n('expression_statement', [5, 8], [5, 14]);
const D_BODY = n('block', [5, 8], [5, 14], [Y]);
const D = n('class_definition', [4, 4], [5, 14], [D_BODY]);
const C_BODY = n('block', [1, 4], [5, 14], [X, M, D]);
const C = n('class_definition', [0, 0], [5, 14], [C_BODY]);
const CLASS_TABLE = new Map<SyntaxNode, DeclarationInfo>([
  [C, typeDecl('C', C_BODY, { docstringHead: 'A C.' })],
  [X, member('x', { typeText: 'int', visibility: 'public' })],
  // r2 (reviews 1, 3): kinds the walker must pass through, not default
  [M, method('m', { kind: 'constructor', params: [param('self', SELF)] })],
  [D, typeDecl('D', D_BODY, { kind: 'protocol', exported: false, structural: false })],
  [Y, member('y')],
]);

describe('a TYPE_DECL and its body (decisions 92, 107)', () => {
  const root = n('module', [0, 0], [6, 0], [C]);
  const { adapter, calls } = scripted(CLASS_TABLE);
  const file = lazy(() => ok(extractFile(req(root), adapter)));

  it('scopes every member by the class names, never by the module', () => {
    expect(file().nodes.map((x) => x.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'C'),
      id('MEMBER', 'C.x'),
      id('METHOD', 'C.m'),
      id('PARAM', 'C.m.self'),
      id('TYPE_DECL', 'C.D'),
      id('MEMBER', 'C.D.y'),
    ]);
  });

  it('classifies the body children as TYPE_DECL children, after the class itself', () => {
    file();
    expect(
      calls.map(([node, container]) => [node.type, node.startPosition.row, container]),
    ).toEqual([
      ['class_definition', 0, 'MODULE'],
      ['expression_statement', 1, 'TYPE_DECL'],
      ['decorated_definition', 2, 'TYPE_DECL'],
      ['class_definition', 4, 'TYPE_DECL'],
      ['expression_statement', 5, 'TYPE_DECL'],
    ]);
  });

  it('takes each range from the node it classified (a whole decorated_definition)', () => {
    expect(file().nodes.map((x) => x.range)).toEqual([
      range([0, 0], [6, 0]),
      range([0, 0], [5, 14]),
      range([1, 4], [1, 9]),
      range([2, 4], [3, 12]),
      range([2, 10], [2, 14]),
      range([4, 4], [5, 14]),
      range([5, 8], [5, 14]),
    ]);
  });

  it('writes the TYPE_DECL and MEMBER properties the adapter gives, and no nameRange', () => {
    expect(file().nodes.map((x) => x.properties)).toStrictEqual([
      { name: 'm', status: 'ready' },
      {
        name: 'C',
        kind: 'class',
        exported: true,
        status: 'ready',
        structural: true,
        docstring_head: 'A C.',
        // Sprint 89c (decisions 270 Q4, 272): no bases from the adapter: none, and none unread.
        base_names: [],
        bases_complete: true,
      },
      { name: 'x', type_text: 'int', visibility: 'public' },
      {
        name: 'm',
        kind: 'constructor',
        signature: 'm()',
        params_count: 1,
        exported: true,
        async: false,
        status: 'ready',
      },
      { name: 'self', ordinal: 0 },
      {
        name: 'D',
        kind: 'protocol',
        exported: false,
        status: 'ready',
        structural: false,
        base_names: [],
        bases_complete: true,
      },
      { name: 'y' },
    ]);
    expect(file().nodes.filter((x) => 'nameRange' in x)).toEqual([]);
    // r2 (review 3): every node is this file's, at this revision, structural
    expect(
      file().nodes.filter(
        (x) => x.file !== 'm.py' || x.revision_id !== REV || x.tier !== 'structural',
      ),
    ).toEqual([]);
  });

  it('DECLARES each member from its own container and DEFINES one SYMBOL per declaration', () => {
    expect(edgeLines(file())).toEqual(
      [
        `DEFINES ${MOD} -> ${sym('')}`,
        `DECLARES ${MOD} -> ${id('TYPE_DECL', 'C')}`,
        `DEFINES ${id('TYPE_DECL', 'C')} -> ${sym('C#')}`,
        `DECLARES ${id('TYPE_DECL', 'C')} -> ${id('MEMBER', 'C.x')}`,
        `DEFINES ${id('MEMBER', 'C.x')} -> ${sym('C#x.')}`,
        `DECLARES ${id('TYPE_DECL', 'C')} -> ${id('METHOD', 'C.m')}`,
        `DEFINES ${id('METHOD', 'C.m')} -> ${sym('C#m().')}`,
        `HAS_PARAM ${id('METHOD', 'C.m')} -> ${id('PARAM', 'C.m.self')}`,
        `DECLARES ${id('TYPE_DECL', 'C')} -> ${id('TYPE_DECL', 'C.D')}`,
        `DEFINES ${id('TYPE_DECL', 'C.D')} -> ${sym('C#D#')}`,
        `DECLARES ${id('TYPE_DECL', 'C.D')} -> ${id('MEMBER', 'C.D.y')}`,
        `DEFINES ${id('MEMBER', 'C.D.y')} -> ${sym('C#D#y.')}`,
      ].toSorted(),
    );
    expect(file().symbols.map((s) => [s.fqn, s.properties['kind']])).toEqual([
      [sym(''), 'module'],
      [sym('C#'), 'class'],
      [sym('C#x.'), 'variable'],
      [sym('C#m().'), 'method'],
      [sym('C#D#'), 'class'],
      [sym('C#D#y.'), 'variable'],
    ]);
    // r2 (review 3): each SYMBOL is local, in the adapter's language
    expect(file().symbols.filter((x) => x.origin !== 'local' || x.language !== 'lang')).toEqual([]);
    const declares = file().edges.find((e) => e.to.key === id('MEMBER', 'C.D.y'));
    expect(declares?.from).toStrictEqual({
      by: 'id',
      label: 'TYPE_DECL',
      key: id('TYPE_DECL', 'C.D'),
    });
  });

  it("keeps each declaration's edges and SYMBOL with it: built in source pre-order", () => {
    // r2 (review 2): the whole list, a METHOD's HAS_PARAM included
    expect(file().edges.map((e) => `${e.type} ${e.to.key}`)).toEqual([
      `DEFINES ${sym('')}`,
      `DECLARES ${id('TYPE_DECL', 'C')}`,
      `DEFINES ${sym('C#')}`,
      `DECLARES ${id('MEMBER', 'C.x')}`,
      `DEFINES ${sym('C#x.')}`,
      `DECLARES ${id('METHOD', 'C.m')}`,
      `DEFINES ${sym('C#m().')}`,
      `HAS_PARAM ${id('PARAM', 'C.m.self')}`,
      `DECLARES ${id('TYPE_DECL', 'C.D')}`,
      `DEFINES ${sym('C#D#')}`,
      `DECLARES ${id('MEMBER', 'C.D.y')}`,
      `DEFINES ${sym('C#D#y.')}`,
    ]);
  });

  // r2 (review 8): ids and fqns are minted by makeNodeId and makeSymbolFqn, escapes included
  it('escapes a path and names the way makeNodeId and makeSymbolFqn do', () => {
    const p = n('identifier', [1, 8], [1, 11]);
    const fn = n('function_definition', [1, 0], [1, 20]);
    const mem = n('expression_statement', [3, 4], [3, 9]);
    const body = n('block', [3, 4], [3, 9], [mem]);
    const cls = n('class_definition', [2, 0], [3, 9], [body]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [fn, method('a.b', { params: [param('p.q', p)] })],
      [cls, typeDecl('T`1', body)],
      [mem, member('m')],
    ]);
    const odd = n('module', [0, 0], [4, 0], [fn, cls]);
    const got = ok(extractFile(req(odd, { path: wsPath('x:y.py') }), scripted(table).adapter));
    expect(got.nodes.map((x) => x.id)).toEqual([
      'file:x%3Ay.py:MODULE:$root',
      'file:x%3Ay.py:METHOD:a%2Eb',
      'file:x%3Ay.py:PARAM:a%2Eb.p%2Eq',
      'file:x%3Ay.py:TYPE_DECL:T`1',
      'file:x%3Ay.py:MEMBER:T`1.m',
    ]);
    expect(got.symbols.map((x) => x.fqn)).toEqual([
      '`x:y.py`/',
      '`x:y.py`/`a.b`().',
      '`x:y.py`/`T``1`#',
      '`x:y.py`/`T``1`#m.',
    ]);
  });
});

describe('what Pass A does not descend (decision 92, amended by controller decision 193 (4))', () => {
  it('scans a METHOD body only for nested declarations, never a MEMBER value; each nested one counts', () => {
    const inner = n('function_definition', [1, 4], [1, 20]);
    const body = n('block', [1, 4], [1, 20], [inner]);
    const value = n('call', [3, 4], [3, 9], [n('class_definition', [3, 4], [3, 9])]);
    const fn = n('function_definition', [0, 0], [1, 20], [body]);
    const assign = n('expression_statement', [3, 0], [3, 9], [value]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [fn, method('f', { body })],
      [inner, method('inner')],
      [assign, member('v', { value })],
      [value.namedChildren[0] ?? value, typeDecl('Nope')],
    ]);
    const { adapter, calls } = scripted(table);
    const file = ok(extractFile(req(n('module', [0, 0], [4, 0], [fn, assign])), adapter));
    expect(calls).toEqual([
      [fn, 'MODULE'],
      [inner, 'METHOD'],
      [assign, 'MODULE'],
    ]);
    expect(file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('METHOD', 'f'),
      id('METHOD', 'f.inner'),
      id('MEMBER', 'v'),
    ]);
    // The root, f, f.inner and v.
    expect(file.stats.astNodesVisited).toBe(4);
  });

  // N2 (BMO-196, controller decision 350 Q1; this adapter spreads Python's, walksNestedBodies
  // 'every-depth'): was `calls` [fn, inner, local, k] and nodes MODULE, f, f.inner, f.K (4 visited),
  // nothing inside f.inner or f.K. CPython makes deeper when f.inner runs and m when f.K's body runs, so
  // Pass A declares both: deeper asked in a METHOD body, m in a TYPE_DECL body.
  it('in a METHOD body: an ERROR is skipped unasked, a MEMBER is not emitted, nested bodies are scanned at every depth', () => {
    const deeper = n('function_definition', [2, 8], [2, 20]);
    const innerBody = n('block', [2, 8], [2, 20], [deeper]);
    const inner = n('function_definition', [1, 4], [2, 20], [innerBody]);
    const err = n('ERROR', [3, 4], [3, 6]);
    const local = n('expression_statement', [4, 4], [4, 9]);
    const kMethod = n('function_definition', [6, 8], [6, 20]);
    const kBody = n('block', [6, 8], [6, 20], [kMethod]);
    const kErr = n('ERROR', [5, 12], [5, 13]);
    const k = n('class_definition', [5, 4], [6, 20], [kErr, kBody]);
    const body = n('block', [1, 4], [6, 20], [inner, err, local, k]);
    const fn = n('function_definition', [0, 0], [6, 20], [body]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [fn, method('f', { body })],
      [inner, method('inner', { body: innerBody })],
      [deeper, method('deeper')],
      [local, member('v')],
      [k, typeDecl('K', kBody, { headerErrors: [kErr] })],
      [kMethod, method('m')],
    ]);
    const { adapter, calls } = scripted(table);
    const file = ok(extractFile(req(n('module', [0, 0], [7, 0], [fn])), adapter));
    expect(calls).toEqual([
      [fn, 'MODULE'],
      [inner, 'METHOD'],
      [deeper, 'METHOD'],
      [local, 'METHOD'],
      [k, 'METHOD'],
      [kMethod, 'TYPE_DECL'],
    ]);
    expect(file.nodes.map((x) => `${x.label} ${x.id}`)).toEqual([
      `MODULE ${MOD}`,
      `METHOD ${id('METHOD', 'f')}`,
      `METHOD ${id('METHOD', 'f.inner')}`,
      `METHOD ${id('METHOD', 'f.inner.deeper')}`,
      `TYPE_DECL ${id('TYPE_DECL', 'f.K')}`,
      `METHOD ${id('METHOD', 'f.K.m')}`,
    ]);
    // The root, f, f.inner, f.inner.deeper, f.K and f.K.m: no ERROR, no MEMBER.
    expect(file.stats.astNodesVisited).toBe(6);
  });

  it('a nested declaration: DECLARES from its METHOD, exported false, a SYMBOL under the METHOD', () => {
    const inner = n('function_definition', [1, 4], [1, 20]);
    const local = n('class_definition', [2, 4], [2, 20]);
    const body = n('block', [1, 4], [2, 20], [inner, local]);
    const fn = n('function_definition', [0, 0], [2, 20], [body]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [fn, method('f', { body })],
      [inner, method('inner')],
      [local, typeDecl('Local')],
    ]);
    const { adapter } = scripted(table);
    const file = ok(extractFile(req(n('module', [0, 0], [3, 0], [fn])), adapter));
    expect(
      file.edges.filter((e) => e.type === 'DECLARES').map((e) => `${e.from.key} -> ${e.to.key}`),
    ).toEqual([
      `${MOD} -> ${id('METHOD', 'f')}`,
      `${id('METHOD', 'f')} -> ${id('METHOD', 'f.inner')}`,
      `${id('METHOD', 'f')} -> ${id('TYPE_DECL', 'f.Local')}`,
    ]);
    expect(file.symbols.map((s) => `${s.fqn} ${String(s.properties['kind'])}`)).toEqual([
      '`m.py`/ module',
      '`m.py`/f(). function',
      '`m.py`/f().inner(). function',
      '`m.py`/f().Local# class',
    ]);
    // The adapter said exported: true for both; the walker's rule decides.
    expect(file.nodes.slice(2).map((x) => x.properties['exported'])).toEqual([false, false]);
  });

  it('a TYPE_DECL with no body declares nothing more', () => {
    const k = n('class_definition', [0, 0], [0, 9], [n('identifier', [0, 6], [0, 7])]);
    const { adapter, calls } = scripted(new Map([[k, typeDecl('K')]]));
    const file = ok(extractFile(req(n('module', [0, 0], [1, 0], [k])), adapter));
    expect([file.nodes.length, calls.length, file.stats.astNodesVisited]).toEqual([2, 1, 2]);
  });
});

describe('ERROR regions (decision 95)', () => {
  // module: E0, class C { E, x }, E1. C's ERROR holds a child the adapter would declare.
  const E0 = n('ERROR', [0, 0], [0, 1]);
  const HIDDEN = n('function_definition', [2, 4], [2, 9]);
  const EC = n('ERROR', [2, 4], [2, 9], [HIDDEN]);
  const CX = n('expression_statement', [3, 4], [3, 9]);
  const CB = n('block', [2, 4], [3, 9], [EC, CX]);
  const CC = n('class_definition', [1, 0], [3, 9], [CB]);
  const E1 = n('ERROR', [4, 0], [4, 3]);
  const table = new Map<SyntaxNode, DeclarationInfo>([
    [CC, typeDecl('C', CB)],
    [CX, member('x')],
    [HIDDEN, method('hidden')],
    [E0, member('never')],
  ]);
  const { adapter, calls } = scripted(table);
  const file = lazy(() => ok(extractFile(req(n('module', [0, 0], [5, 0], [E0, CC, E1])), adapter)));
  const unknowns = () => file().nodes.filter((x) => x.label === 'UNKNOWN');

  it('gives each ERROR directly under a container one UNKNOWN, numbered per scope in source order', () => {
    expect(unknowns()).toStrictEqual([
      {
        label: 'UNKNOWN',
        id: id('UNKNOWN', '$root:0'),
        file: 'm.py',
        revision_id: REV,
        tier: 'structural',
        range: range([0, 0], [0, 1]),
        properties: { reason: 'syntax-error', status: 'ready' },
      },
      {
        label: 'UNKNOWN',
        id: id('UNKNOWN', 'C:0'),
        file: 'm.py',
        revision_id: REV,
        tier: 'structural',
        range: range([2, 4], [2, 9]),
        properties: { reason: 'syntax-error', status: 'ready' },
      },
      {
        label: 'UNKNOWN',
        id: id('UNKNOWN', '$root:1'),
        file: 'm.py',
        revision_id: REV,
        tier: 'structural',
        range: range([4, 0], [4, 3]),
        properties: { reason: 'syntax-error', status: 'ready' },
      },
    ]);
  });

  it('never classifies or descends an ERROR, and gives an UNKNOWN no edge and no SYMBOL', () => {
    file();
    expect(calls.map(([node]) => node)).toEqual([CC, CX]);
    expect(file().nodes.map((x) => x.id)).not.toContain(id('METHOD', 'C.hidden'));
    const keys = file().edges.flatMap((e) => [e.from.key, e.to.key]);
    expect(unknowns().filter((u) => keys.includes(u.id))).toEqual([]);
    expect(file().symbols.map((s) => s.fqn)).toEqual([sym(''), sym('C#'), sym('C#x.')]);
    // the root, three module children, two in C's body
    expect(file().stats.astNodesVisited).toBe(6);
  });

  // r2 (review 4): the scope is the whole class chain, not the innermost name
  it('scopes an ERROR in a nested class by the whole chain', () => {
    const err = n('ERROR', [2, 8], [2, 9]);
    const inner = n('block', [2, 8], [2, 9], [err]);
    const d = n('class_definition', [1, 4], [2, 9], [inner]);
    const outer = n('block', [1, 4], [2, 9], [d]);
    const c = n('class_definition', [0, 0], [2, 9], [outer]);
    const nested = new Map<SyntaxNode, DeclarationInfo>([
      [c, typeDecl('C', outer)],
      [d, typeDecl('D', inner)],
    ]);
    const got = ok(extractFile(req(n('module', [0, 0], [3, 0], [c])), scripted(nested).adapter));
    expect(got.nodes.filter((x) => x.label === 'UNKNOWN').map((x) => x.id)).toEqual([
      id('UNKNOWN', 'C.D:0'),
    ]);
  });
});

describe('duplicate names in one file (I7)', () => {
  // def f(a); def f(a); def f(); class C { x }; class C { x, E }: a redefinition, a property's
  // getter and setter, a repeated class.
  const fa1 = n('identifier', [0, 6], [0, 7]);
  const fa2 = n('identifier', [1, 6], [1, 7]);
  const F1 = n('function_definition', [0, 0], [0, 12]);
  const F2 = n('decorated_definition', [1, 0], [1, 12]);
  const F3 = n('function_definition', [2, 0], [2, 11]);
  const X1 = n('expression_statement', [4, 4], [4, 9]);
  const B1 = n('block', [4, 4], [4, 9], [X1]);
  const C1 = n('class_definition', [3, 0], [4, 9], [B1]);
  const X2 = n('expression_statement', [6, 4], [6, 9]);
  const E2 = n('ERROR', [7, 4], [7, 5]);
  const B2 = n('block', [6, 4], [7, 5], [X2, E2]);
  const C2 = n('class_definition', [5, 0], [7, 5], [B2]);
  const E3 = n('ERROR', [8, 0], [8, 1]);
  const B3 = n('block', [10, 4], [10, 5], [E3]);
  const C3 = n('class_definition', [9, 0], [10, 5], [B3]);
  const table = new Map<SyntaxNode, DeclarationInfo>([
    [F1, method('f', { params: [param('a', fa1)] })],
    [F2, method('f', { params: [param('a', fa2)], signature: 'f(a) -> None' })],
    [F3, method('f')],
    [C1, typeDecl('C', B1)],
    [X1, member('x')],
    [C2, typeDecl('C', B2)],
    [X2, member('x')],
    [C3, typeDecl('C', B3)],
  ]);
  const root = n('module', [0, 0], [11, 0], [F1, F2, F3, C1, C2, C3]);
  const outcome = extractFile(req(root), scripted(table).adapter);
  const file = lazy(() => ok(outcome));

  it('numbers the k-th repeat of an id k, its descendants too, and the first not at all', () => {
    expect(file().nodes.map((x) => x.id)).toEqual([
      MOD,
      id('METHOD', 'f'),
      id('PARAM', 'f.a'),
      id('METHOD', 'f:1'),
      id('PARAM', 'f.a:1'),
      id('METHOD', 'f:2'),
      id('TYPE_DECL', 'C'),
      id('MEMBER', 'C.x'),
      id('TYPE_DECL', 'C:1'),
      id('MEMBER', 'C.x:1'),
      id('UNKNOWN', 'C:0'),
      id('TYPE_DECL', 'C:2'),
      id('UNKNOWN', 'C:1'),
    ]);
  });

  it('emits each SYMBOL once and DEFINES it from every declaration of the name', () => {
    expect(file().symbols.map((s) => s.fqn)).toEqual([
      sym(''),
      sym('f().'),
      sym('C#'),
      sym('C#x.'),
    ]);
    const into = (fqn: string) =>
      file()
        .edges.filter((e) => e.to.key === fqn)
        .map((e) => e.from.key);
    expect(into(sym('f().'))).toEqual([
      id('METHOD', 'f'),
      id('METHOD', 'f:1'),
      id('METHOD', 'f:2'),
    ]);
    expect(into(sym('C#x.'))).toEqual([id('MEMBER', 'C.x'), id('MEMBER', 'C.x:1')]);
  });

  it("keeps each repeat's own edges: DECLARES from its own class, HAS_PARAM to its own PARAM", () => {
    const lines = edgeLines(file());
    expect(lines).toContain(`DECLARES ${id('TYPE_DECL', 'C:1')} -> ${id('MEMBER', 'C.x:1')}`);
    expect(lines).toContain(`HAS_PARAM ${id('METHOD', 'f:1')} -> ${id('PARAM', 'f.a:1')}`);
    expect(lines).toContain(`DECLARES ${MOD} -> ${id('TYPE_DECL', 'C:2')}`);
    expect(file().nodes.find((x) => x.id === id('METHOD', 'f:1'))?.properties['signature']).toBe(
      'f(a) -> None',
    );
  });

  // r2 (review 5): a repeat is the same label and scope; one name under three labels repeats nothing
  it('gives one name under three labels in one container three ordinal-free ids', () => {
    const xm = n('expression_statement', [0, 0], [0, 5]);
    const xf = n('function_definition', [1, 0], [1, 12]);
    const xc = n('class_definition', [2, 0], [2, 12]);
    const same = new Map<SyntaxNode, DeclarationInfo>([
      [xm, member('x')],
      [xf, method('x')],
      [xc, typeDecl('x')],
    ]);
    const got = ok(
      extractFile(req(n('module', [0, 0], [3, 0], [xm, xf, xc])), scripted(same).adapter),
    );
    expect(got.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('MEMBER', 'x'),
      id('METHOD', 'x'),
      id('TYPE_DECL', 'x'),
    ]);
    expect(got.symbols.map((x) => x.fqn)).toEqual([sym(''), sym('x.'), sym('x().'), sym('x#')]);
  });

  it('is deterministic with repeats (I3)', () => {
    expect(outcome.kind).toBe('ok');
    expect(JSON.stringify(extractFile(req(root), scripted(table).adapter))).toBe(
      JSON.stringify(outcome),
    );
  });
});

describe('the budget across containers (I17)', () => {
  // module: class C { x, m }, then g. C's members are depth 2.
  const CX = n('expression_statement', [1, 4], [1, 9]);
  const CM = n('function_definition', [2, 4], [2, 20]);
  const CB = n('block', [1, 4], [2, 20], [CX, CM]);
  const CC = n('class_definition', [0, 0], [2, 20], [CB]);
  const G = n('function_definition', [3, 0], [3, 9]);
  const table = new Map<SyntaxNode, DeclarationInfo>([
    [CC, typeDecl('C', CB)],
    [CX, member('x')],
    [CM, method('m')],
    [G, method('g')],
  ]);
  const root = n('module', [0, 0], [4, 0], [CC, G]);
  const run = (budget: ExtractRequest['budget']) => {
    const { adapter, calls } = scripted(table);
    return {
      outcome: extractFile(req(root, budget === undefined ? {} : { budget }), adapter),
      calls,
    };
  };

  it('visits the root, every container child and every body child', () => {
    expect(ok(run(undefined).outcome).stats.astNodesVisited).toBe(5);
    expect(ok(run({ maxDepth: 2, maxNodes: 5 }).outcome).nodes.map((x) => x.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'C'),
      id('MEMBER', 'C.x'),
      id('METHOD', 'C.m'),
      id('METHOD', 'g'),
    ]);
  });

  it('stops at a class member deeper than maxDepth, and the whole walk with it', () => {
    const { outcome, calls } = run({ maxDepth: 1 });
    expect(outcome.kind).toBe('truncated');
    if (outcome.kind !== 'truncated') return;
    expect(outcome.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 1,
      droppedAtNodeType: 'expression_statement',
      droppedRange: range([1, 4], [1, 9]),
    });
    expect(outcome.file.nodes.map((x) => x.id)).toEqual([MOD, id('TYPE_DECL', 'C')]);
    expect(outcome.file.stats.astNodesVisited).toBe(2);
    expect(calls.map(([node]) => node)).toEqual([CC]);
  });

  it('stops inside a body when maxNodes is reached, never visiting what follows the class', () => {
    const { outcome, calls } = run({ maxNodes: 3 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxNodes',
      limitValue: 3,
      droppedAtNodeType: 'function_definition',
      droppedRange: range([2, 4], [2, 20]),
    });
    expect(outcome.file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'C'),
      id('MEMBER', 'C.x'),
    ]);
    expect(calls.map(([node]) => node)).toEqual([CC, CX]);
    expect(outcome.file.stats.astNodesVisited).toBe(3);
  });

  it('checks maxDepth before maxNodes on the same child', () => {
    const { outcome } = run({ maxDepth: 1, maxNodes: 2 });
    expect(outcome.kind === 'truncated' && outcome.truncation.limit).toBe('maxDepth');
  });

  // r2 (review 6): a nested class's member is depth 3
  it('puts a nested class member one deeper than its class: depth 3 under maxDepth 2', () => {
    const { adapter } = scripted(CLASS_TABLE);
    const outcome = extractFile(
      req(n('module', [0, 0], [6, 0], [C]), { budget: { maxDepth: 2 } }),
      adapter,
    );
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 2,
      droppedAtNodeType: 'expression_statement',
      droppedRange: range([5, 8], [5, 14]),
    });
    expect(outcome.file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'C'),
      id('MEMBER', 'C.x'),
      id('METHOD', 'C.m'),
      id('PARAM', 'C.m.self'),
      id('TYPE_DECL', 'C.D'),
    ]);
  });

  // r2 (review 7): the budget is checked before an ERROR is handled
  it('stops at an ERROR over maxNodes without its UNKNOWN', () => {
    const e = n('ERROR', [0, 0], [0, 1]);
    const outcome = extractFile(
      req(n('module', [0, 0], [1, 0], [e]), { budget: { maxNodes: 1 } }),
      scripted(table).adapter,
    );
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect([outcome.truncation.droppedAtNodeType, outcome.file.nodes.map((x) => x.label)]).toEqual([
      'ERROR',
      ['MODULE'],
    ]);
  });

  it('counts an ERROR as visited, against maxNodes too', () => {
    const e = n('ERROR', [0, 0], [0, 1]);
    const { adapter } = scripted(table);
    const outcome = extractFile(
      req(n('module', [0, 0], [4, 0], [e, G]), { budget: { maxNodes: 2 } }),
      adapter,
    );
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect([outcome.truncation.droppedAtNodeType, outcome.file.nodes.map((x) => x.label)]).toEqual([
      'function_definition',
      ['MODULE', 'UNKNOWN'],
    ]);
  });
});

// ── Sprint 41: compound statements (stop-list 196), a class header (decision 117), an ERROR root (116) ──

/** `scripted`, plus what the adapter says stands in for each compound node (walk.ts, contract.ts). */
function compounding(
  table: ReadonlyMap<SyntaxNode, DeclarationInfo>,
  compounds: ReadonlyMap<SyntaxNode, readonly SyntaxNode[]>,
) {
  const { adapter, calls } = scripted(table);
  const withCompounds: LanguageAdapter = {
    ...adapter,
    compoundChildren: (node) => compounds.get(node),
  };
  return { adapter: withCompounds, calls };
}

describe("a compound statement's children are its container's, one level deeper (stop-list 196)", () => {
  // module: E0, S, CMP { COND, f(p), E, INNER { XS } }, g. Depths: E0 S CMP g 1; COND f E INNER 2; XS 3.
  const E0 = n('ERROR', [0, 0], [0, 1]);
  const S = n('expression_statement', [0, 2], [0, 5]);
  const COND = n('identifier', [1, 3], [1, 4]);
  const P = n('identifier', [2, 10], [2, 11]);
  const F2 = n('function_definition', [2, 4], [2, 13]);
  const E = n('ERROR', [3, 4], [3, 5]);
  const XS = n('expression_statement', [5, 8], [5, 13]);
  const INNER = n('cmp', [4, 4], [5, 13]);
  const CMP = n('cmp', [1, 0], [5, 13]);
  const G = n('function_definition', [6, 0], [6, 9]);
  const table = new Map<SyntaxNode, DeclarationInfo>([
    [F2, method('f', { params: [param('p', P)] })],
    [XS, member('X')],
    [G, method('g')],
  ]);
  const compounds = new Map<SyntaxNode, readonly SyntaxNode[]>([
    [CMP, [COND, F2, E, INNER]],
    [INNER, [XS]],
  ]);
  const root = n('module', [0, 0], [7, 0], [E0, S, CMP, G]);
  const run = (budget?: ExtractRequest['budget']) => {
    const { adapter, calls } = compounding(table, compounds);
    return { outcome: extractFile(req(root, budget ? { budget } : {}), adapter), calls };
  };

  it('declares what it holds with no scope frame, an ERROR in it an UNKNOWN of the container', () => {
    const { outcome, calls } = run();
    const file = ok(outcome);
    expect(file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('UNKNOWN', '$root:0'),
      id('METHOD', 'f'),
      id('PARAM', 'f.p'),
      id('UNKNOWN', '$root:1'),
      id('MEMBER', 'X'),
      id('METHOD', 'g'),
    ]);
    expect(calls).toEqual([S, CMP, COND, F2, INNER, XS, G].map((x) => [x, 'MODULE']));
    expect(edgeLines(file).filter((l) => l.startsWith('DECLARES'))).toEqual(
      [id('METHOD', 'f'), id('MEMBER', 'X'), id('METHOD', 'g')]
        .map((to) => `DECLARES ${MOD} -> ${to}`)
        .toSorted(),
    );
    // the root, four module children, four in CMP, one in INNER
    expect(file.stats.astNodesVisited).toBe(10);
  });

  it('stops at a child one level deeper than its compound statement, under maxDepth', () => {
    const { outcome } = run({ maxDepth: 2 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxDepth',
      limitValue: 2,
      droppedAtNodeType: 'expression_statement',
      droppedRange: range([5, 8], [5, 13]),
    });
    expect([outcome.file.nodes.map((x) => x.id), outcome.file.stats.astNodesVisited]).toEqual([
      [
        MOD,
        id('UNKNOWN', '$root:0'),
        id('METHOD', 'f'),
        id('PARAM', 'f.p'),
        id('UNKNOWN', '$root:1'),
      ],
      8,
    ]);
  });

  it('counts each of its children against maxNodes, the compound statement too', () => {
    const { outcome } = run({ maxNodes: 5 });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({
      limit: 'maxNodes',
      limitValue: 5,
      droppedAtNodeType: 'function_definition',
      droppedRange: range([2, 4], [2, 13]),
    });
    expect([outcome.file.nodes.map((x) => x.id), outcome.file.stats.astNodesVisited]).toEqual([
      [MOD, id('UNKNOWN', '$root:0')],
      5,
    ]);
  });
});

// r2 (review a5): Pass B's input, seen through a recording classifyExpression: a compound statement is
// never handed over, even one that stands for nothing (an empty list is still an answer)
it("hands Pass B each visited child but a compound statement's own node, an empty one included", () => {
  const s2 = n('expression_statement', [0, 0], [0, 3]);
  const empty = n('cmp', [1, 0], [1, 5]);
  const t1 = n('expression_statement', [2, 4], [2, 7]);
  const t2 = n('expression_statement', [3, 4], [3, 7]);
  const full = n('cmp', [2, 0], [3, 7]);
  const seen: SyntaxNode[] = [];
  const { adapter } = compounding(
    new Map(),
    new Map([
      [empty, []],
      [full, [t1, t2]],
    ]),
  );
  const recording: LanguageAdapter = {
    ...adapter,
    classifyExpression: (node) => {
      seen.push(node);
      return undefined;
    },
  };
  const file = ok(extractFile(req(n('module', [0, 0], [4, 0], [s2, empty, full])), recording));
  expect([seen, file.nodes.map((x) => x.id), file.stats.astNodesVisited]).toEqual([
    [s2, t1, t2],
    [MOD],
    6,
  ]);
});

describe('a class header ERROR is an UNKNOWN in the class (decision 117)', () => {
  // class C ( H1 H2 ): { x, CE }. H1, H2 and the body children are depth 2.
  const H1 = n('ERROR', [0, 7], [0, 8]);
  const H2 = n('ERROR', [0, 9], [0, 10]);
  const CX = n('expression_statement', [1, 4], [1, 9]);
  const CE = n('ERROR', [2, 4], [2, 5]);
  const CB = n('block', [1, 4], [2, 5], [CX, CE]);
  const CC = n('class_definition', [0, 0], [2, 5], [H1, H2, CB]);
  const run = (budget?: ExtractRequest['budget']) => {
    const { adapter, calls } = scripted(
      new Map<SyntaxNode, DeclarationInfo>([
        [CC, typeDecl('C', CB, { headerErrors: [H1, H2] })],
        [CX, member('x')],
      ]),
    );
    const root = n('module', [0, 0], [3, 0], [CC]);
    return { outcome: extractFile(req(root, budget ? { budget } : {}), adapter), calls };
  };

  it("numbers the header's UNKNOWNs before the body's, in the class scope, each with its range", () => {
    const { outcome, calls } = run();
    const file = ok(outcome);
    expect(file.nodes.map((x) => [x.id, x.range])).toEqual([
      [MOD, range([0, 0], [3, 0])],
      [id('TYPE_DECL', 'C'), range([0, 0], [2, 5])],
      [id('UNKNOWN', 'C:0'), range([0, 7], [0, 8])],
      [id('UNKNOWN', 'C:1'), range([0, 9], [0, 10])],
      [id('MEMBER', 'C.x'), range([1, 4], [1, 9])],
      [id('UNKNOWN', 'C:2'), range([2, 4], [2, 5])],
    ]);
    expect(calls.map(([node]) => node)).toEqual([CC, CX]);
    expect(file.stats.astNodesVisited).toBe(6);
  });

  it('visits a header ERROR as a body child: under maxDepth and against maxNodes', () => {
    const deep = run({ maxDepth: 1 }).outcome;
    const many = run({ maxNodes: 3 }).outcome;
    if (deep.kind !== 'truncated' || many.kind !== 'truncated')
      throw new Error('expected truncated');
    expect([deep.truncation.droppedAtNodeType, deep.truncation.droppedRange]).toEqual([
      'ERROR',
      range([0, 7], [0, 8]),
    ]);
    expect([many.truncation.droppedRange, many.file.nodes.map((x) => x.id)]).toEqual([
      range([0, 9], [0, 10]),
      [MOD, id('TYPE_DECL', 'C'), id('UNKNOWN', 'C:0')],
    ]);
  });

  it('a class with header ERRORs and no body still has their UNKNOWNs', () => {
    const h = n('ERROR', [0, 7], [0, 8]);
    const d = n('class_definition', [0, 0], [0, 8], [h]);
    const { adapter } = scripted(new Map([[d, typeDecl('D', undefined, { headerErrors: [h] })]]));
    const file = ok(extractFile(req(n('module', [0, 0], [1, 0], [d])), adapter));
    expect(file.nodes.map((x) => x.id)).toEqual([MOD, id('TYPE_DECL', 'D'), id('UNKNOWN', 'D:0')]);
  });
});

describe('an ERROR root is a MODULE and one UNKNOWN (decision 116)', () => {
  // The root itself is the ERROR (tree-sitter's, any grammar), starting after a blank prefix; it holds a
  // def and a compound node the scripted adapter would declare or expand, which must stay unread.
  const HIDDEN = n('function_definition', [1, 0], [1, 9]);
  const HIDDEN_CMP = n('cmp', [2, 0], [3, 1]);
  const ROOT = n('ERROR', [0, 2], [3, 1], [HIDDEN, HIDDEN_CMP]);
  const run = (budget?: ExtractRequest['budget']) => {
    const { adapter, calls } = compounding(
      new Map([[HIDDEN, method('hidden')]]),
      new Map([[HIDDEN_CMP, [HIDDEN]]]),
    );
    return { outcome: extractFile(req(ROOT, budget ? { budget } : {}), adapter), calls };
  };

  it('spans the file with the MODULE, and gives the root its one UNKNOWN, undescended', () => {
    const { outcome, calls } = run();
    const file = ok(outcome);
    expect(file.nodes.map((x) => [x.label, x.id, x.range, x.properties])).toStrictEqual([
      ['MODULE', MOD, range([0, 0], [3, 1]), { name: 'm', status: 'ready' }],
      [
        'UNKNOWN',
        id('UNKNOWN', '$root:0'),
        range([0, 2], [3, 1]),
        { reason: 'syntax-error', status: 'ready' },
      ],
    ]);
    expect(file.nodes.map((x) => [x.file, x.revision_id, x.tier, x.nameRange])).toEqual(
      Array.from({ length: 2 }, () => ['m.py', REV, 'structural', undefined]),
    );
    expect(calls).toEqual([]);
    expect([edgeLines(file), file.symbols.map((s) => s.fqn), file.refSites]).toEqual([
      [`DEFINES ${MOD} -> ${sym('')}`],
      [sym('')],
      [],
    ]);
    expect(file.stats.astNodesVisited).toBe(1);
  });

  it('is never truncated: the root is always visited and nothing else is', () => {
    const file = ok(run({ maxNodes: 1, maxDepth: 0 }).outcome);
    expect([file.nodes.map((x) => x.id), file.stats.astNodesVisited]).toEqual([
      [MOD, id('UNKNOWN', '$root:0')],
      1,
    ]);
  });
});

// Controller decision 201 (sprint 84): the optional `LanguageAdapter.exportedNames` (TypeScript's
// `export { a }`, `export default a;`). Contract (contract.ts): Pass A asks it once per file, never for
// an ERROR root, and a MODULE-level TYPE_DECL or METHOD whose name it lists is `exported: true`; what
// the adapter said otherwise stands, a class body's declarations keep the adapter's answer, a METHOD
// body's stay false (decision 193 (4)), and a MEMBER has no `exported` at all.
const namesAandB = (): readonly string[] => ['a', 'B'];

describe('names a file exports by a statement that declares nothing (exportedNames)', () => {
  const fnA = n('function_definition', [0, 0], [0, 10]);
  const methA = n('function_definition', [2, 4], [2, 14]);
  const classBody = n('block', [2, 4], [2, 14], [methA]);
  const clsB = n('class_definition', [1, 0], [2, 14], [classBody]);
  const memA = n('expression_statement', [3, 0], [3, 5]);
  const fnC = n('function_definition', [4, 0], [4, 10]);
  const inner = n('function_definition', [6, 4], [6, 14]);
  const outerBody = n('block', [6, 4], [6, 14], [inner]);
  const outer = n('function_definition', [5, 0], [6, 14], [outerBody]);
  const root = n('module', [0, 0], [7, 0], [fnA, clsB, memA, fnC, outer]);
  const table = new Map<SyntaxNode, DeclarationInfo>([
    [fnA, method('a', { exported: false })],
    [clsB, typeDecl('B', classBody, { exported: false })],
    [methA, method('a', { exported: false })],
    [memA, member('a')],
    [fnC, method('c', { exported: true })],
    [outer, method('outer', { exported: false, body: outerBody })],
    [inner, method('a', { exported: false })],
  ]);
  const exporting = () => {
    const asked: SyntaxNode[] = [];
    const adapter: LanguageAdapter = {
      ...scripted(table).adapter,
      exportedNames: (node) => {
        asked.push(node);
        return ['a', 'B', 'not-declared'];
      },
    };
    return { adapter, asked };
  };

  it('marks the MODULE-level TYPE_DECL and METHOD it names exported, and nothing else', () => {
    const { adapter, asked } = exporting();
    const file = ok(extractFile(req(root), adapter));
    expect(file.nodes.map((x) => [x.id, x.properties['exported']])).toEqual([
      [MOD, undefined],
      [id('METHOD', 'a'), true],
      [id('TYPE_DECL', 'B'), true],
      [id('METHOD', 'B.a'), false],
      [id('MEMBER', 'a'), undefined],
      [id('METHOD', 'c'), true],
      [id('METHOD', 'outer'), false],
      [id('METHOD', 'outer.a'), false],
    ]);
    expect(asked).toEqual([root]);
  });

  it('changes no id, edge or SYMBOL: only the property', () => {
    const plain = ok(extractFile(req(root), scripted(table).adapter));
    const marked = ok(extractFile(req(root), exporting().adapter));
    expect(marked.nodes.map((x) => x.id)).toEqual(plain.nodes.map((x) => x.id));
    expect(edgeLines(marked)).toEqual(edgeLines(plain));
    expect(marked.symbols).toEqual(plain.symbols);
  });

  it('is never asked for an ERROR root', () => {
    const { adapter, asked } = exporting();
    const file = ok(extractFile(req(n('ERROR', [0, 0], [1, 0], [fnA])), adapter));
    expect(file.nodes.map((x) => x.label)).toEqual(['MODULE', 'UNKNOWN']);
    expect(asked).toEqual([]);
  });

  // Review round 2: only the MODULE's own TYPE_DECLs and METHODs; a class in a class keeps the
  // adapter's answer, as a method in a class does.
  it("a class nested in a class keeps the adapter's answer, though its name is exported", () => {
    const innerA = n('class_definition', [2, 4], [2, 14]);
    const bodyB = n('block', [2, 4], [2, 14], [innerA]);
    const outerB = n('class_definition', [1, 0], [2, 14], [bodyB]);
    const nested = new Map<SyntaxNode, DeclarationInfo>([
      [outerB, typeDecl('B', bodyB, { exported: false })],
      [innerA, typeDecl('a', undefined, { exported: false })],
    ]);
    const adapter: LanguageAdapter = { ...scripted(nested).adapter, exportedNames: namesAandB };
    const file = ok(extractFile(req(n('module', [0, 0], [3, 0], [outerB])), adapter));
    expect(file.nodes.map((x) => [x.id, x.properties['exported']])).toEqual([
      [MOD, undefined],
      [id('TYPE_DECL', 'B'), true],
      [id('TYPE_DECL', 'B.a'), false],
    ]);
  });

  it('an adapter without it (python) keeps its own answer', () => {
    const file = ok(extractFile(req(root), scripted(table).adapter));
    expect(file.nodes.map((x) => x.properties['exported'])).toEqual([
      undefined,
      false,
      false,
      false,
      undefined,
      true,
      false,
      false,
    ]);
  });
});

// Sprint 86c (U6b.1c, owner decision 208, controller decision 211): a MEMBER's `exported` when the
// adapter sets `MemberInfo.exported` (contract.ts), the kind of the TYPE_DECL whose body holds a node
// (`classify`'s `containerType`), and a TYPE_DECL SYMBOL's kind. Expected values from contract.ts
// `MemberInfo.exported`, `LanguageAdapter.classify` and `exportedNames`, and walk.ts's rules.
describe('MEMBER.exported, the container TYPE_DECL kind, the TYPE_DECL SYMBOL kind (decision 211)', () => {
  it("writes a MEMBER's exported only when the adapter sets it, by a TYPE_DECL's rule", () => {
    // a (unset, but named); b (set true); c (set false, named); d (set false, not named); class E
    // { f (set false, named); g (set true) }. A METHOD body gives no MEMBER (decision 193 (4)).
    const memA = n('expression_statement', [0, 0], [0, 5]);
    const memB = n('expression_statement', [1, 0], [1, 5]);
    const memC = n('expression_statement', [2, 0], [2, 5]);
    const memD = n('expression_statement', [3, 0], [3, 5]);
    const memF = n('expression_statement', [5, 4], [5, 9]);
    const memG = n('expression_statement', [6, 4], [6, 9]);
    const bodyE = n('block', [5, 4], [6, 9], [memF, memG]);
    const clsE = n('class_definition', [4, 0], [6, 9], [bodyE]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [memA, member('a')],
      [memB, member('b', { exported: true })],
      [memC, member('c', { exported: false })],
      [memD, member('d', { exported: false })],
      [clsE, typeDecl('E', bodyE, { exported: false })],
      [memF, member('f', { exported: false })],
      [memG, member('g', { exported: true })],
    ]);
    const adapter: LanguageAdapter = {
      ...scripted(table).adapter,
      exportedNames: () => ['a', 'c', 'f'],
    };
    const root = n('module', [0, 0], [7, 0], [memA, memB, memC, memD, clsE]);
    const file = ok(extractFile(req(root), adapter));
    expect(file.nodes.map((x) => [x.id, x.properties['exported']])).toEqual([
      [MOD, undefined],
      [id('MEMBER', 'a'), undefined],
      [id('MEMBER', 'b'), true],
      [id('MEMBER', 'c'), true],
      [id('MEMBER', 'd'), false],
      [id('TYPE_DECL', 'E'), false],
      [id('MEMBER', 'E.f'), false],
      [id('MEMBER', 'E.g'), true],
    ]);
    expect(
      file.nodes.filter((x) => x.label === 'MEMBER').map((x) => 'exported' in x.properties),
    ).toEqual([false, true, true, true, true, true]);
    // Only the property: the ids, edges and SYMBOLs are the ones an unset `exported` gives.
    const unset = new Map(
      [...table].map(([node, info]): [SyntaxNode, DeclarationInfo] => [
        node,
        info.declares === 'MEMBER' ? member(info.name) : info,
      ]),
    );
    const plain = ok(extractFile(req(root), scripted(unset).adapter));
    expect(file.nodes.map((x) => x.id)).toEqual(plain.nodes.map((x) => x.id));
    expect(edgeLines(file)).toEqual(edgeLines(plain));
    expect(file.symbols).toEqual(plain.symbols);
  });

  it('hands classify the kind of the TYPE_DECL whose body holds the node, else undefined', () => {
    // interface I { p }; class C { q; protocol D { r } }; enum E { s }; t (a MODULE member).
    const p = n('property_signature', [1, 2], [1, 3]);
    const bodyI = n('interface_body', [0, 12], [2, 1], [p]);
    const declI = n('interface_declaration', [0, 0], [2, 1], [bodyI]);
    const q = n('expression_statement', [4, 4], [4, 5]);
    const r = n('expression_statement', [6, 8], [6, 9]);
    const bodyD = n('block', [6, 8], [6, 9], [r]);
    const declD = n('class_definition', [5, 4], [6, 9], [bodyD]);
    const bodyC = n('block', [4, 4], [6, 9], [q, declD]);
    const declC = n('class_definition', [3, 0], [6, 9], [bodyC]);
    const s = n('property_identifier', [7, 9], [7, 10]);
    const bodyE = n('enum_body', [7, 7], [7, 12], [s]);
    const declE = n('enum_declaration', [7, 0], [7, 12], [bodyE]);
    const t = n('expression_statement', [8, 0], [8, 5]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [declI, typeDecl('I', bodyI, { kind: 'interface' })],
      [p, member('p')],
      [declC, typeDecl('C', bodyC)],
      [q, member('q')],
      [declD, typeDecl('D', bodyD, { kind: 'protocol' })],
      [r, member('r')],
      [declE, typeDecl('E', bodyE, { kind: 'enum', structural: false })],
      [s, member('s')],
      [t, member('t')],
    ]);
    const calls: [string, ContainerKind, string | undefined][] = [];
    const adapter: LanguageAdapter = {
      ...scripted(table).adapter,
      classify: (node, container, containerType) => {
        calls.push([node.type, container, containerType]);
        return table.get(node);
      },
    };
    ok(extractFile(req(n('module', [0, 0], [9, 0], [declI, declC, declE, t])), adapter));
    expect(calls).toStrictEqual([
      ['interface_declaration', 'MODULE', undefined],
      ['property_signature', 'TYPE_DECL', 'interface'],
      ['class_definition', 'MODULE', undefined],
      ['expression_statement', 'TYPE_DECL', 'class'],
      ['class_definition', 'TYPE_DECL', 'class'],
      ['expression_statement', 'TYPE_DECL', 'protocol'],
      ['enum_declaration', 'MODULE', undefined],
      ['property_identifier', 'TYPE_DECL', 'enum'],
      ['expression_statement', 'MODULE', undefined],
    ]);
  });

  // Review round 2: the METHOD-body scan asks `classify(child, 'METHOD')` (walk.ts), with no container
  // type, also for a METHOD a TYPE_DECL holds.
  it("the METHOD-body scan hands classify no container type, in a TYPE_DECL's METHOD too", () => {
    // interface I { m() { class X } }; def f(): class Y
    const x = n('class_definition', [1, 8], [1, 15]);
    const bodyM = n('block', [1, 8], [1, 15], [x]);
    const m = n('function_definition', [1, 2], [1, 15], [bodyM]);
    const bodyI = n('interface_body', [0, 12], [2, 1], [m]);
    const declI = n('interface_declaration', [0, 0], [2, 1], [bodyI]);
    const y = n('class_definition', [4, 2], [4, 9]);
    const bodyF = n('block', [4, 2], [4, 9], [y]);
    const f = n('function_definition', [3, 0], [4, 9], [bodyF]);
    const table = new Map<SyntaxNode, DeclarationInfo>([
      [declI, typeDecl('I', bodyI, { kind: 'interface' })],
      [m, method('m', { kind: 'method', exported: false, body: bodyM })],
      [x, typeDecl('X', undefined, { exported: false })],
      [f, method('f', { body: bodyF })],
      [y, typeDecl('Y', undefined, { exported: false })],
    ]);
    const calls: [string, ContainerKind, string | undefined][] = [];
    const adapter: LanguageAdapter = {
      ...scripted(table).adapter,
      classify: (node, container, containerType) => {
        calls.push([node.type, container, containerType]);
        return table.get(node);
      },
    };
    const file = ok(extractFile(req(n('module', [0, 0], [5, 0], [declI, f])), adapter));
    expect(calls).toStrictEqual([
      ['interface_declaration', 'MODULE', undefined],
      ['function_definition', 'TYPE_DECL', 'interface'],
      ['class_definition', 'METHOD', undefined],
      ['function_definition', 'MODULE', undefined],
      ['class_definition', 'METHOD', undefined],
    ]);
    expect(file.nodes.map((node) => node.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'I'),
      id('METHOD', 'I.m'),
      id('TYPE_DECL', 'I.m.X'),
      id('METHOD', 'f'),
      id('TYPE_DECL', 'f.Y'),
    ]);
  });

  it("a SYMBOL's kind is an interface's, type alias's or enum's own, else class; a merged fqn keeps its first", () => {
    const decls = (
      [
        ['I', 'interface'],
        ['T', 'type_alias'],
        ['E', 'enum'],
        ['C', 'class'],
        ['P', 'protocol'],
        ['DC', 'dataclass'],
        ['K', 'class'],
        ['K', 'interface'],
        ['J', 'interface'],
        ['J', 'class'],
        ['J', 'enum'],
      ] as const
    ).map(([name, kind], row) => ({
      node: n('class_definition', [row, 0], [row, 9]),
      info: typeDecl(name, undefined, { kind }),
    }));
    const table = new Map<SyntaxNode, DeclarationInfo>(decls.map((d) => [d.node, d.info]));
    const file = ok(
      extractFile(
        req(
          n(
            'module',
            [0, 0],
            [12, 0],
            decls.map((d) => d.node),
          ),
        ),
        scripted(table).adapter,
      ),
    );
    expect(file.symbols.map((s) => [s.fqn, s.properties['kind']])).toEqual([
      [sym(''), 'module'],
      [sym('I#'), 'interface'],
      [sym('T#'), 'type_alias'],
      [sym('E#'), 'enum'],
      [sym('C#'), 'class'],
      [sym('P#'), 'class'],
      [sym('DC#'), 'class'],
      [sym('K#'), 'class'],
      [sym('J#'), 'interface'],
    ]);
    // Each TYPE_DECL keeps its own kind, and every declaration DEFINES the one SYMBOL.
    expect(file.nodes.map((x) => [x.id, x.properties['kind']])).toEqual([
      [MOD, undefined],
      [id('TYPE_DECL', 'I'), 'interface'],
      [id('TYPE_DECL', 'T'), 'type_alias'],
      [id('TYPE_DECL', 'E'), 'enum'],
      [id('TYPE_DECL', 'C'), 'class'],
      [id('TYPE_DECL', 'P'), 'protocol'],
      [id('TYPE_DECL', 'DC'), 'dataclass'],
      [id('TYPE_DECL', 'K'), 'class'],
      [id('TYPE_DECL', 'K:1'), 'interface'],
      [id('TYPE_DECL', 'J'), 'interface'],
      [id('TYPE_DECL', 'J:1'), 'class'],
      [id('TYPE_DECL', 'J:2'), 'enum'],
    ]);
    expect(
      file.edges.filter((e) => e.to.key === sym('J#')).map((e) => `${e.type} ${e.from.key}`),
    ).toEqual([
      `DEFINES ${id('TYPE_DECL', 'J')}`,
      `DEFINES ${id('TYPE_DECL', 'J:1')}`,
      `DEFINES ${id('TYPE_DECL', 'J:2')}`,
    ]);
  });
});

/** An UNKNOWN element of m.py in `scope` over a..b (decision 95's form). */
const unknown = (scope: string, a: At, b: At) => ({
  label: 'UNKNOWN',
  id: id('UNKNOWN', scope),
  file: 'm.py',
  revision_id: REV,
  tier: 'structural',
  range: range(a, b),
  properties: { reason: 'syntax-error', status: 'ready' },
});

describe("a declaration's reported syntax errors (controller decision 215)", () => {
  // class K ( HM HE ): { x (KFE), m (KME) }; def g(p) (GE1 GE2): { def inner (GNE) }; v, w (VE); R.
  // HM and GE2 are zero-width MISSING stand-ins (not ERROR-typed). Depths: K, g, v and R 1; K's header
  // errors and body children 2, their errors 3; g's errors and inner 2; v's error 2.
  const HM = n('identifier', [0, 8], [0, 8]);
  const HE = n('ERROR', [0, 10], [0, 11]);
  const KFE = n('ERROR', [1, 8], [1, 9]);
  const KF = n('expression_statement', [1, 4], [1, 10], [KFE]);
  const KME = n('ERROR', [2, 6], [2, 7]);
  const KM = n('function_definition', [2, 4], [2, 12], [KME]);
  const KB = n('block', [1, 4], [2, 12], [KF, KM]);
  const K = n('class_definition', [0, 0], [2, 12], [HM, HE, KB]);
  const P = n('identifier', [3, 6], [3, 7]);
  const GE1 = n('ERROR', [3, 8], [3, 10]);
  const GE2 = n('identifier', [3, 11], [3, 11]);
  const GNE = n('ERROR', [4, 14], [4, 16]);
  const GN = n('function_definition', [4, 4], [4, 20], [GNE]);
  const GB = n('block', [4, 4], [4, 20], [GN]);
  const G = n('function_definition', [3, 0], [4, 20], [P, GE1, GE2, GB]);
  const VE = n('ERROR', [5, 5], [5, 6]);
  const V = n('expression_statement', [5, 0], [5, 9], [VE]);
  const R = n('ERROR', [6, 0], [6, 1]);
  const ROOT = n('module', [0, 0], [7, 0], [K, G, V, R]);
  const run = (budget?: ExtractRequest['budget']) => {
    const { adapter, calls } = scripted(
      new Map<SyntaxNode, DeclarationInfo>([
        [K, typeDecl('K', KB, { headerErrors: [HM, HE] })],
        [KF, member('x', { syntaxErrors: [KFE] })],
        [KM, method('m', { syntaxErrors: [KME] })],
        [G, method('g', { params: [param('p', P)], syntaxErrors: [GE1, GE2], body: GB })],
        [GN, method('inner', { syntaxErrors: [GNE] })],
        [V, member('v', { moreNames: ['w'], syntaxErrors: [VE] })],
      ]),
    );
    return { outcome: extractFile(req(ROOT, budget ? { budget } : {}), adapter), calls };
  };

  it('each is one UNKNOWN in place: header in the class, a METHOD or MEMBER in its container', () => {
    const file = ok(run().outcome);
    expect(file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('TYPE_DECL', 'K'),
      id('UNKNOWN', 'K:0'),
      id('UNKNOWN', 'K:1'),
      id('MEMBER', 'K.x'),
      id('UNKNOWN', 'K:2'),
      id('METHOD', 'K.m'),
      id('UNKNOWN', 'K:3'),
      id('METHOD', 'g'),
      id('PARAM', 'g.p'),
      id('UNKNOWN', '$root:0'),
      id('UNKNOWN', '$root:1'),
      id('METHOD', 'g.inner'),
      id('MEMBER', 'v'),
      id('MEMBER', 'w'),
      id('UNKNOWN', '$root:2'),
      id('UNKNOWN', '$root:3'),
    ]);
    expect(file.nodes.filter((x) => x.label === 'UNKNOWN')).toStrictEqual([
      unknown('K:0', [0, 8], [0, 8]),
      unknown('K:1', [0, 10], [0, 11]),
      unknown('K:2', [1, 8], [1, 9]),
      unknown('K:3', [2, 6], [2, 7]),
      unknown('$root:0', [3, 8], [3, 10]),
      unknown('$root:1', [3, 11], [3, 11]),
      unknown('$root:2', [5, 5], [5, 6]),
      unknown('$root:3', [6, 0], [6, 1]),
    ]);
  });

  it('never classifies one, never gives one an edge, and visits each one deeper', () => {
    const { outcome, calls } = run();
    const file = ok(outcome);
    expect(calls.map(([node]) => node)).toEqual([K, KF, KM, G, GN, V]);
    const keys = new Set(file.edges.flatMap((e) => [e.from.key, e.to.key]));
    expect(file.nodes.filter((x) => x.label === 'UNKNOWN' && keys.has(x.id))).toEqual([]);
    // the root, K, its 2 header errors, x and its error, m and its error, g and its 2 errors,
    // inner, v and its error, R
    expect(file.stats.astNodesVisited).toBe(15);
  });

  // Review round 2: a syntax error the declaration's node does not hold, so only a wrong walk could
  // hand it to Pass B (which would ask classifyExpression about it).
  it('never hands one to Pass B', () => {
    const M2 = n('identifier', [0, 6], [0, 6]);
    const V2 = n('expression_statement', [0, 0], [0, 9]);
    const M3 = n('identifier', [1, 8], [1, 8]);
    const K2B = n('block', [2, 4], [2, 9]);
    const K2 = n('class_definition', [1, 0], [2, 9], [K2B]);
    const { adapter } = scripted(
      new Map<SyntaxNode, DeclarationInfo>([
        [V2, member('v', { syntaxErrors: [M2] })],
        [K2, typeDecl('K', K2B, { headerErrors: [M3] })],
      ]),
    );
    const asked: SyntaxNode[] = [];
    const recording: LanguageAdapter = {
      ...adapter,
      classifyExpression: (node) => {
        asked.push(node);
        return undefined;
      },
    };
    const file = ok(extractFile(req(n('module', [0, 0], [3, 0], [V2, K2])), recording));
    expect(file.nodes.map((x) => x.id)).toEqual([
      MOD,
      id('MEMBER', 'v'),
      id('UNKNOWN', '$root:0'),
      id('TYPE_DECL', 'K'),
      id('UNKNOWN', 'K:0'),
    ]);
    expect(asked.filter((x) => x === M2 || x === M3)).toEqual([]);
  });

  // Post-implementation (sabotage #17): a METHOD's syntax error is one deeper than the METHOD too.
  it("a METHOD's syntax error is visited one deeper than the METHOD, under maxDepth", () => {
    const DE = n('ERROR', [0, 6], [0, 8]);
    const DM = n('function_definition', [0, 0], [0, 12], [DE]);
    const { adapter } = scripted(new Map([[DM, method('d', { syntaxErrors: [DE] })]]));
    const root = n('module', [0, 0], [1, 0], [DM]);
    const outcome = extractFile(req(root, { budget: { maxDepth: 1 } }), adapter);
    if (outcome.kind !== 'truncated') throw new Error('expected truncated');
    expect([
      outcome.truncation.droppedAtNodeType,
      outcome.truncation.droppedRange,
      outcome.file.nodes.map((x) => x.id),
    ]).toEqual(['ERROR', range([0, 6], [0, 8]), [MOD, id('METHOD', 'd')]]);
  });

  it('a syntax error is visited under maxDepth and against maxNodes, before its UNKNOWN', () => {
    const deep = run({ maxDepth: 2 }).outcome;
    const many = run({ maxNodes: 10 }).outcome;
    if (deep.kind !== 'truncated' || many.kind !== 'truncated')
      throw new Error('expected truncated');
    expect([deep.truncation.droppedAtNodeType, deep.truncation.droppedRange]).toEqual([
      'ERROR',
      range([1, 8], [1, 9]),
    ]);
    expect(deep.file.nodes.map((x) => x.id).at(-1)).toBe(id('MEMBER', 'K.x'));
    expect([many.truncation.droppedAtNodeType, many.truncation.droppedRange]).toEqual([
      'identifier',
      range([3, 11], [3, 11]),
    ]);
    expect(many.file.nodes.map((x) => x.id).slice(-3)).toEqual([
      id('METHOD', 'g'),
      id('PARAM', 'g.p'),
      id('UNKNOWN', '$root:0'),
    ]);
  });
});
