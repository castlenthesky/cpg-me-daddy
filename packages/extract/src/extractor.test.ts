// The Extractor front door on hand-built SyntaxNodes (no wasm): request checks, I4, I25, the MODULE
// tier (rung 01's shape, ladder README range rule, decisions 90 and 92), the container shell, the
// budget (I17) and determinism (I3, I6, I18). The real-parser run over the ladder is ladder.test.ts.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type {
  ContainerKind,
  ExtractOutcome,
  ExtractRequest,
  LanguageAdapter,
  SyntaxNode,
  TypeDeclInfo,
} from './contract';
import { elementDigest } from './digest';
import { createExtractor, extractFile } from './extractor';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter } from './python';
import { tsxAdapter, typeScriptAdapter } from './typescript';
import { EXTRACT_CONTRACT_VERSION } from './version';

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

type At = readonly [row: number, column: number];

/** A tree node with no fields and no text: enough for the MODULE tier. */
function fake(
  type: string,
  start: At,
  end: At,
  namedChildren: readonly SyntaxNode[] = [],
): SyntaxNode {
  return {
    type,
    startPosition: { row: start[0], column: start[1] },
    endPosition: { row: end[0], column: end[1] },
    startIndex: 0,
    endIndex: 0,
    text: '',
    namedChildren,
    childForFieldName: () => null,
  };
}

const REV = '3c'.repeat(32);
const EMPTY = fake('module', [0, 0], [0, 0]);
const request = (over: Partial<ExtractRequest> = {}): ExtractRequest => ({
  path: wsPath('main.py'),
  grammarId: 'python',
  root: EMPTY,
  revision_id: REV,
  lineCount: 0,
  ...over,
});
const extract = (over: Partial<ExtractRequest> = {}): ExtractOutcome =>
  createExtractor().extract(request(over));

function okFile(outcome: ExtractOutcome) {
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.file;
}
const errorOf = (outcome: ExtractOutcome) =>
  outcome.kind === 'failed' ? { code: outcome.error.code, path: outcome.error.path } : outcome.kind;

const SHA_OF_EMPTY_LIST = 'sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const MOD = 'file:main.py:MODULE:$root';

// Three top-level statements with distinct types and rows, so a wrong index cannot pass.
const FIRST = fake('import_statement', [0, 0], [0, 9]);
const THIRD = fake('expression_statement', [5, 0], [5, 7]);
const STATEMENTS = [
  FIRST,
  fake('function_definition', [2, 0], [3, 8], [fake('identifier', [2, 4], [2, 9])]),
  THIRD,
];
const THREE = fake('module', [0, 0], [6, 0], STATEMENTS);

describe('Extractor surface (decision 96)', () => {
  // Sprint 84 (U6b.1a, controller decision 201): python, typescript and tsx, each with its adapter's
  // manifest. J1 (BMO-170 part 1, controller decision 338): javascript too, the fourth (C-PARSE Q2
  // amended), so a grammar no registry holds (ruby) and a misspelt id are the I25 cases now.
  it('extracts python, typescript, tsx, javascript and csharp, under one contract version', () => {
    const extractor = createExtractor();
    expect(extractor.grammars).toEqual(['python', 'typescript', 'tsx', 'javascript', 'csharp']);
    expect(extractor.contractVersion).toBe(EXTRACT_CONTRACT_VERSION);
    expect(extractor.coverage('python')).toBe(pythonAdapter.coverage());
    expect(extractor.coverage('typescript')).toBe(typeScriptAdapter.coverage());
    expect(extractor.coverage('tsx')).toBe(tsxAdapter.coverage());
    expect(extractor.coverage('javascript')).toBe(javaScriptAdapter.coverage());
  });

  it('has no CoverageManifest for a grammar it cannot extract', () => {
    expect(() => createExtractor().coverage('ruby')).toThrow(/ruby/);
  });

  it.each(['JavaScript', 'ruby', '', 'toString', '__proto__', 'constructor'])(
    'fails grammar-unsupported for %j, never an empty ok (I25)',
    (grammarId) => {
      const root = fake('program', [0, 0], [1, 0]);
      expect(errorOf(extract({ grammarId, root }))).toEqual({
        code: 'grammar-unsupported',
        path: 'main.py',
      });
    },
  );

  it('checks the grammar before the path', () => {
    const forged = Object.assign(request({ grammarId: 'ruby' }), { path: '/abs/main.rb' });
    expect(errorOf(createExtractor().extract(forged))).toEqual({
      code: 'grammar-unsupported',
      path: '/abs/main.rb',
    });
  });
});

describe('request checks', () => {
  it.each(['/abs/main.py', '../main.py', '.', 'a//b.py', '', 'a/./b.py', 'pkg/'])(
    'fails path-not-relative for %j',
    (path) => {
      const forged = Object.assign(request(), { path });
      expect(errorOf(createExtractor().extract(forged))).toEqual({
        code: 'path-not-relative',
        path,
      });
    },
  );

  it("reports '' as the path when the path is not a string", () => {
    const forged = Object.assign(request(), { path: 42 });
    expect(errorOf(extractFile(forged, pythonAdapter))).toEqual({
      code: 'path-not-relative',
      path: '',
    });
  });

  it('fails tier-disabled when the expression tier is asked for (I16)', () => {
    expect(errorOf(extract({ tiers: { expression: true } }))).toEqual({
      code: 'tier-disabled',
      path: 'main.py',
    });
    expect(extract({ tiers: { expression: false } }).kind).toBe('ok');
    expect(extract({ tiers: {} }).kind).toBe('ok');
  });

  it.each([
    { maxNodes: 0 },
    { maxNodes: -1 },
    { maxNodes: 1.5 },
    { maxNodes: Number.NaN },
    { maxNodes: Number.POSITIVE_INFINITY },
    { maxNodes: 2 ** 53 },
    { maxDepth: -1 },
    { maxDepth: 0.5 },
    { maxDepth: Number.POSITIVE_INFINITY },
    { maxDepth: 2 ** 53 },
    { maxDepth: Number.NaN },
    { maxNodes: 10, maxDepth: -2 },
  ])('fails budget-invalid for %j', (budget) => {
    expect(errorOf(extract({ budget }))).toEqual({ code: 'budget-invalid', path: 'main.py' });
  });

  it.each([{}, { maxNodes: 1 }, { maxDepth: 0 }, { maxNodes: 2 ** 53 - 1, maxDepth: 0 }])(
    'accepts the budget %j on an empty file',
    (budget) => {
      expect(extract({ budget }).kind).toBe('ok');
    },
  );

  it('fails root-type-mismatch when the root is not a python module', () => {
    const root = fake('program', [0, 0], [0, 0]);
    expect(errorOf(extract({ root }))).toEqual({ code: 'root-type-mismatch', path: 'main.py' });
  });

  it("takes a root of type ERROR (tree-sitter's, any grammar) as a file, never root-type-mismatch (decision 116)", () => {
    const root = fake('ERROR', [0, 0], [1, 0]);
    const other: LanguageAdapter = {
      ...pythonAdapter,
      grammarId: 'other',
      moduleRootType: 'source_file',
    };
    expect([
      extract({ root }).kind,
      extractFile(request({ grammarId: 'other', root }), other).kind,
    ]).toEqual(['ok', 'ok']);
  });

  it.each([
    [
      'the path before the tier',
      { path: '/abs.py', tiers: { expression: true } },
      'path-not-relative',
    ],
    [
      'the tier before the budget',
      { tiers: { expression: true }, budget: { maxNodes: 0 } },
      'tier-disabled',
    ],
    [
      'the budget before the root',
      { budget: { maxNodes: 0 }, root: fake('program', [0, 0], [0, 0]) },
      'budget-invalid',
    ],
  ] as const)('checks %s (r2)', (_name, over, code) => {
    const forged = Object.assign(request(), over);
    expect(errorOf(createExtractor().extract(forged))).toMatchObject({ code });
  });

  it("reports '' as the path of an unsupported grammar when the path is not a string (r2)", () => {
    const forged = Object.assign(request({ grammarId: 'ruby' }), { path: null });
    expect(errorOf(createExtractor().extract(forged))).toEqual({
      code: 'grammar-unsupported',
      path: '',
    });
  });
});

const DECLARATION: TypeDeclInfo = {
  declares: 'TYPE_DECL',
  name: 'Greeter',
  kind: 'class',
  exported: true,
  structural: true,
  body: undefined,
};

const throwing = (part: 'classify' | 'moduleName'): LanguageAdapter => ({
  ...pythonAdapter,
  [part]: () => {
    throw new Error(`boom in ${part}`);
  },
});

describe('extract never throws (I4)', () => {
  it.each(['classify', 'moduleName'] as const)('turns a throw in %s into internal', (part) => {
    const outcome = extractFile(request({ root: THREE }), throwing(part));
    expect(outcome).toEqual({
      kind: 'failed',
      error: { code: 'internal', message: `boom in ${part}`, path: 'main.py' },
    });
  });

  it('turns a tree that throws into internal', () => {
    const root = Object.defineProperty(fake('module', [0, 0], [1, 0]), 'namedChildren', {
      get: () => {
        throw new Error('tree released');
      },
    });
    expect(errorOf(extract({ root }))).toEqual({ code: 'internal', path: 'main.py' });
  });

  it('reports a broken runtime invariant as internal (I19 through the builder)', () => {
    const adapter: LanguageAdapter = { ...pythonAdapter, moduleName: () => 'ma\u0000in' };
    const outcome = extractFile(request(), adapter);
    if (outcome.kind !== 'failed') throw new Error(`expected failed, got ${outcome.kind}`);
    expect(outcome.error.code).toBe('internal');
    expect(outcome.error.message).toMatch(/^C-EXTRACT I19: /);
  });

  it('turns a throw in forFile into internal (decision 338)', () => {
    const adapter: LanguageAdapter = {
      ...pythonAdapter,
      forFile: () => {
        throw new Error('boom in forFile');
      },
    };
    expect(extractFile(request({ root: THREE }), adapter)).toEqual({
      kind: 'failed',
      error: { code: 'internal', message: 'boom in forFile', path: 'main.py' },
    });
  });

  // U6a.2-3 rework of r2's SEAT case: Pass A is real, and one name declared three times is three
  // nodes, not a duplicate id (I7) and not internal.
  it('extracts a declaration from every top-level child, one name three times (I4, I7)', () => {
    const declaring: LanguageAdapter = { ...pythonAdapter, classify: () => DECLARATION };
    const file = okFile(extractFile(request({ root: THREE }), declaring));
    expect(file.nodes.map((n) => [n.id, n.range.startRow])).toEqual([
      [MOD, 0],
      ['file:main.py:TYPE_DECL:Greeter', 0],
      ['file:main.py:TYPE_DECL:Greeter:1', 2],
      ['file:main.py:TYPE_DECL:Greeter:2', 5],
    ]);
    expect(file.symbols.map((s) => s.fqn)).toEqual(['`main.py`/', '`main.py`/Greeter#']);
  });
});

describe('the MODULE tier', () => {
  it('is rung 01 for an empty main.py: MODULE, its SYMBOL, DEFINES (decisions 90, 92)', () => {
    const file = okFile(extract());
    expect(file).toEqual({
      path: 'main.py',
      grammarId: 'python',
      revision_id: REV,
      nodes: [
        {
          label: 'MODULE',
          id: MOD,
          file: 'main.py',
          revision_id: REV,
          tier: 'structural',
          range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 },
          properties: { name: 'main', status: 'ready' },
        },
      ],
      symbols: [
        { fqn: '`main.py`/', origin: 'local', language: 'python', properties: { kind: 'module' } },
      ],
      edges: [
        {
          type: 'DEFINES',
          from: { by: 'id', label: 'MODULE', key: MOD },
          to: { by: 'fqn', label: 'SYMBOL', key: '`main.py`/' },
          properties: {},
        },
      ],
      refSites: [],
      stats: { astNodesVisited: 1, structuralNodes: 1, expressionNodes: 0, lineCount: 0 },
      interfaceHash: SHA_OF_EMPTY_LIST,
    });
    // I18: digest.test.ts's known answer for the same elements.
    expect(elementDigest(file)).toBe('fnv1a32:ac9b85e9');
  });

  it('spans the whole file from 1:0, wherever tree-sitter starts the root', () => {
    // Probed: "\n\nx = 1\n" gives a root at (2,0)-(3,0); "   \n  " gives (1,2)-(1,2).
    const blankAbove = fake(
      'module',
      [2, 0],
      [3, 0],
      [fake('expression_statement', [2, 0], [2, 5])],
    );
    const onlySpace = fake('module', [1, 2], [1, 2]);
    expect(okFile(extract({ root: blankAbove })).nodes[0]?.range).toEqual({
      startRow: 0,
      startColumn: 0,
      endRow: 3,
      endColumn: 0,
    });
    expect(okFile(extract({ root: onlySpace })).nodes[0]?.range).toEqual({
      startRow: 0,
      startColumn: 0,
      endRow: 1,
      endColumn: 2,
    });
  });

  it('names the MODULE by its dotted module name and keys it by its own path', () => {
    const file = okFile(extract({ path: wsPath('shapes/square.py') }));
    expect(file.nodes.map((n) => [n.id, n.file, n.properties['name']])).toEqual([
      ['file:shapes/square.py:MODULE:$root', 'shapes/square.py', 'shapes.square'],
    ]);
    expect(file.symbols.map((s) => s.fqn)).toEqual(['`shapes/square.py`/']);
    expect(file.edges.map((e) => [e.from.key, e.to.key])).toEqual([
      ['file:shapes/square.py:MODULE:$root', '`shapes/square.py`/'],
    ]);
  });

  it('mints ids and fqns through makeNodeId and makeSymbolFqn (a colon in the path)', () => {
    const file = okFile(extract({ path: wsPath('a:b.py') }));
    expect(file.nodes[0]?.id).toBe('file:a%3Ab.py:MODULE:$root');
    expect(file.symbols[0]?.fqn).toBe('`a:b.py`/');
    // r2: makeSymbolFqn doubles a backtick; makeNodeId leaves it.
    const quoted = okFile(extract({ path: wsPath('a`b.py') }));
    expect([quoted.nodes[0]?.id, quoted.symbols[0]?.fqn]).toEqual([
      'file:a`b.py:MODULE:$root',
      '`a``b.py`/',
    ]);
  });

  it('reads the root type, the language and the module name from the adapter (r2)', () => {
    const other: LanguageAdapter = {
      ...pythonAdapter,
      grammarId: 'other',
      language: 'otherlang',
      moduleRootType: 'source_file',
      moduleName: () => 'M',
    };
    const root = fake('source_file', [0, 0], [1, 0]);
    const file = okFile(extractFile(request({ grammarId: 'other', root }), other));
    expect([file.grammarId, file.nodes[0]?.properties['name'], file.symbols[0]?.language]).toEqual([
      'other',
      'M',
      'otherlang',
    ]);
    expect(errorOf(extractFile(request({ grammarId: 'other' }), other))).toEqual({
      code: 'root-type-mismatch',
      path: 'main.py',
    });
  });

  it('classifies each top-level named child once, in order, as a MODULE child', () => {
    const calls: [string, ContainerKind][] = [];
    const recording: LanguageAdapter = {
      ...pythonAdapter,
      classify: (node, container) => {
        calls.push([node.type, container]);
        return undefined;
      },
    };
    const outcome = extractFile(request({ root: THREE }), recording);
    expect(calls).toEqual(STATEMENTS.map((s) => [s.type, 'MODULE']));
    // The root and its three children; the identifier inside the def is not visited at this tier.
    expect(okFile(outcome).stats.astNodesVisited).toBe(4);
    expect(okFile(outcome).nodes.map((n) => n.label)).toEqual(['MODULE']);
  });

  it('passes lineCount through and counts nodes by tier', () => {
    const file = okFile(extract({ root: THREE, lineCount: 7 }));
    expect(file.stats).toEqual({
      astNodesVisited: 4,
      structuralNodes: 1,
      expressionNodes: 0,
      lineCount: 7,
    });
  });
});

const droppedAt = (node: SyntaxNode) => ({
  droppedAtNodeType: node.type,
  droppedRange: {
    startRow: node.startPosition.row,
    startColumn: node.startPosition.column,
    endRow: node.endPosition.row,
    endColumn: node.endPosition.column,
  },
});

describe('the budget (I17)', () => {
  it.each([
    ['maxNodes 3 drops the third statement', { maxNodes: 3 }, 'maxNodes', 3, THIRD, 3],
    ['maxNodes 1 drops the first statement', { maxNodes: 1 }, 'maxNodes', 1, FIRST, 1],
    ['maxDepth 0 drops the first statement', { maxDepth: 0 }, 'maxDepth', 0, FIRST, 1],
    ['maxDepth before maxNodes', { maxDepth: 0, maxNodes: 1 }, 'maxDepth', 0, FIRST, 1],
  ] as const)('%s', (_name, budget, limit, limitValue, dropped, visited) => {
    const outcome = extract({ root: THREE, budget });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.truncation).toEqual({ limit, limitValue, ...droppedAt(dropped) });
    expect(outcome.file.stats.astNodesVisited).toBe(visited);
    expect(outcome.file.nodes.map((n) => n.id)).toEqual([MOD]);
    expect(outcome.file.edges).toHaveLength(1);
  });

  it('has no hidden cap: 5000 statements and no budget are all visited (r2)', () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      fake('expression_statement', [i, 0], [i, 5]),
    );
    const file = okFile(extract({ root: fake('module', [0, 0], [5000, 0], many) }));
    expect(file.stats.astNodesVisited).toBe(5001);
  });

  it('does not classify the child it drops (r2)', () => {
    const seen: string[] = [];
    const recording: LanguageAdapter = {
      ...pythonAdapter,
      classify: (node) => {
        seen.push(node.type);
        return undefined;
      },
    };
    const outcome = extractFile(request({ root: THREE, budget: { maxNodes: 2 } }), recording);
    expect([outcome.kind, seen]).toEqual(['truncated', [FIRST.type]]);
  });

  it.each([{ maxNodes: 4 }, { maxDepth: 1 }, { maxNodes: 4, maxDepth: 1 }])(
    'is ok exactly at %j',
    (budget) => {
      expect(okFile(extract({ root: THREE, budget })).stats.astNodesVisited).toBe(4);
    },
  );
});

describe('determinism and identity (I3, I6, I18)', () => {
  it('gives byte-identical output for the same request, on any extractor', () => {
    const first = JSON.stringify(createExtractor().extract(request({ root: THREE })));
    const again = JSON.stringify(createExtractor().extract(request({ root: THREE })));
    expect(again).toBe(first);
  });

  it('keeps ids, elements and elementDigest when only revision_id changes', () => {
    const before = okFile(extract({ root: THREE }));
    const after = okFile(extract({ root: THREE, revision_id: 'e5'.repeat(32) }));
    expect(after.revision_id).toBe('e5'.repeat(32));
    expect(after.nodes.map((n) => n.revision_id)).toEqual(['e5'.repeat(32)]);
    expect(after.nodes.map((n) => ({ ...n, revision_id: REV }))).toEqual(before.nodes);
    expect([after.symbols, after.edges]).toEqual([before.symbols, before.edges]);
    expect(elementDigest(after)).toBe(elementDigest(before));
  });

  it('keeps the MODULE id when the file grows', () => {
    const grown = okFile(extract({ root: THREE }));
    expect(grown.nodes[0]?.id).toBe(okFile(extract()).nodes[0]?.id);
  });
});

function flaggedNode(
  type: string,
  start: At,
  end: At,
  namedChildren: readonly SyntaxNode[] = [],
  hasError?: boolean,
): SyntaxNode {
  return {
    ...fake(type, start, end, namedChildren),
    startIndex: start[0] * 10 + start[1],
    endIndex: end[0] * 10 + end[1],
    ...(hasError === undefined ? {} : { hasError }),
  };
}

const children = () => [
  flaggedNode('expression_statement', [0, 0], [0, 5], [], false),
  flaggedNode('expression_statement', [1, 0], [1, 5], [], false),
  flaggedNode('ERROR', [2, 4], [2, 7], [], true),
];
const damagedRoot = (type: string) => flaggedNode(type, [0, 0], [3, 0], children(), true);
const cleanRoot = (type: string, hasError?: boolean) =>
  flaggedNode(type, [0, 0], [3, 0], children().slice(0, 2), hasError);
const TS = { path: wsPath('main.ts'), grammarId: 'typescript' } as const;
const TSX = { path: wsPath('main.tsx'), grammarId: 'tsx' } as const;

/** A one-line node of the tsx tree below: startIndex and endIndex are its columns. */
const line0 = (
  type: string,
  from: number,
  to: number,
  kids: readonly SyntaxNode[] = [],
  hasError = false,
): SyntaxNode => ({
  ...flaggedNode(type, [0, from], [0, to], kids, hasError),
  startIndex: from,
  endIndex: to,
});

/**
 * The tsx grammar's tree for `const v = <div a=></div>;\n` (probed with @cpg/parse, L5f round two):
 * the flag runs program, lexical_declaration, variable_declarator, jsx_element, jsx_opening_element,
 * whose first flagged named child is the ERROR at 0:16 (the `>` after `a=`). So R2 gives `1:16 error`.
 */
const tsxDamagedRoot = (): SyntaxNode => ({
  ...flaggedNode(
    'program',
    [0, 0],
    [1, 0],
    [
      line0(
        'lexical_declaration',
        0,
        25,
        [
          line0(
            'variable_declarator',
            6,
            24,
            [
              line0('identifier', 6, 7),
              line0(
                'jsx_element',
                10,
                24,
                [
                  line0(
                    'jsx_opening_element',
                    10,
                    18,
                    [
                      line0('identifier', 11, 14),
                      line0('jsx_attribute', 15, 16, [line0('property_identifier', 15, 16)]),
                      line0('ERROR', 16, 17, [], true),
                    ],
                    true,
                  ),
                  line0('jsx_closing_element', 18, 24, [line0('identifier', 20, 23)]),
                ],
                true,
              ),
            ],
            true,
          ),
        ],
        true,
      ),
    ],
    true,
  ),
  startIndex: 0,
  endIndex: 26,
});

// Controller decision 338 (sprint J1, BMO-170 part 1): LanguageAdapter.forFile, as contract.ts's doc
// states it: asked once per extract with the request's root, after the request checks and before
// Pass A; its answer stands in for the adapter for Pass A and moduleExports (Pass B: the JavaScript
// tests, whose require() IMPORTs exist only through it).
describe('LanguageAdapter.forFile (decision 338)', () => {
  const TABLE = { entries: [{ name: 'Greeter', local: 'Greeter' }], complete: false };
  /** An adapter whose forFile records each root it is given and answers a declaring adapter. */
  const recording = () => {
    const roots: SyntaxNode[] = [];
    const answer: LanguageAdapter = {
      ...pythonAdapter,
      classify: () => DECLARATION,
      moduleExports: () => TABLE,
    };
    const adapter: LanguageAdapter = {
      ...pythonAdapter,
      forFile: (root) => {
        roots.push(root);
        return answer;
      },
    };
    return { roots, adapter };
  };

  it("is asked once, with the request's root; its answer's classify and moduleExports are the file's", () => {
    const { roots, adapter } = recording();
    const file = okFile(extractFile(request({ root: THREE }), adapter));
    expect(roots).toHaveLength(1);
    expect(roots[0]).toBe(THREE);
    expect(file.nodes.map((n) => n.id)).toEqual([
      MOD,
      'file:main.py:TYPE_DECL:Greeter',
      'file:main.py:TYPE_DECL:Greeter:1',
      'file:main.py:TYPE_DECL:Greeter:2',
    ]);
    expect(file.exports).toEqual(TABLE);
  });

  it.each([
    ['path-not-relative', { path: '/abs.py' }],
    ['tier-disabled', { tiers: { expression: true } }],
    ['budget-invalid', { budget: { maxNodes: 0 } }],
    ['root-type-mismatch', { root: fake('program', [0, 0], [0, 0]) }],
  ] as const)('is not asked when the request fails %s', (code, over) => {
    const { roots, adapter } = recording();
    const forged = Object.assign(request({ root: THREE }), over);
    expect(errorOf(extractFile(forged, adapter))).toMatchObject({ code });
    expect(roots).toEqual([]);
  });

  it("is Python's, TypeScript's and TSX's to leave out: each reads its files itself", () => {
    expect([pythonAdapter, typeScriptAdapter, tsxAdapter].map((a) => 'forFile' in a)).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('ExtractedFile.syntaxError (L5f, decisions 327 and 328b)', () => {
  // Expected values from the L5f spec's R2 rule, by hand: the root is not an ERROR and not zero-width;
  // its first named child with hasError true is the ERROR at 2:4, so `3:4 error`.

  it('is set on the file of an ok outcome, for python, typescript and tsx', () => {
    const py = extract({ root: damagedRoot('module'), lineCount: 3 });
    const ts = extract({ ...TS, root: damagedRoot('program'), lineCount: 3 });
    const tsx = extract({ ...TSX, root: tsxDamagedRoot(), lineCount: 1 });
    expect([py.kind, ts.kind, tsx.kind]).toEqual(['ok', 'ok', 'ok']);
    expect([okFile(py).syntaxError, okFile(ts).syntaxError, okFile(tsx).syntaxError]).toEqual([
      '3:4 error',
      '3:4 error',
      '1:16 error',
    ]);
  });

  it('is set on the file of a truncated outcome, for python, typescript and tsx', () => {
    const budget = { maxNodes: 1 };
    const outcomes = [
      extract({ root: damagedRoot('module'), lineCount: 3, budget }),
      extract({ ...TS, root: damagedRoot('program'), lineCount: 3, budget }),
      extract({ ...TSX, root: tsxDamagedRoot(), lineCount: 1, budget }),
    ];
    expect(outcomes.map((o) => o.kind)).toEqual(['truncated', 'truncated', 'truncated']);
    expect(outcomes.map((o) => (o.kind === 'failed' ? o.kind : o.file.syntaxError))).toEqual([
      '3:4 error',
      '3:4 error',
      '1:16 error',
    ]);
  });

  it('is absent, not undefined, when the root has no hasError true (ok and truncated)', () => {
    // A guard against an implementation that sets the key to undefined.
    const files = [
      extract({ root: cleanRoot('module', false), lineCount: 3 }),
      extract({ root: cleanRoot('module'), lineCount: 3, budget: { maxNodes: 1 } }),
      extract({ ...TS, root: cleanRoot('program', false), lineCount: 3 }),
      extract({ ...TS, root: cleanRoot('program'), lineCount: 3, budget: { maxNodes: 1 } }),
    ];
    expect(files.map((o) => o.kind)).toEqual(['ok', 'truncated', 'ok', 'truncated']);
    expect(files.map((o) => o.kind !== 'failed' && 'syntaxError' in o.file)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

// BMO-160 1a R6: the Python extractor sets ExtractedFile.pythonFloor from pythonFloorOf(request.root);
// the other grammars never set it. A hand-built tree holding a `type_alias_statement` at 1:4 (a PEP 695
// form, 3.12, R5: at = the statement) under a root that is no ERROR: the Python file's floor is
// { 3.12, type-alias, 2:4 }. The same tree under typescript and tsx carries no floor at all.
const aliasRoot = (type: string) =>
  fake(
    type,
    [0, 0],
    [2, 0],
    [fake('expression_statement', [0, 0], [0, 5]), fake('type_alias_statement', [1, 4], [1, 16])],
  );

describe('ExtractedFile.pythonFloor (BMO-160 1a R6)', () => {
  it('python: the floor of the request root, on an ok and a truncated outcome', () => {
    const ok = extract({ root: aliasRoot('module'), lineCount: 2 });
    const truncated = extract({ root: aliasRoot('module'), lineCount: 2, budget: { maxNodes: 1 } });
    expect([ok.kind, truncated.kind]).toEqual(['ok', 'truncated']);
    const expected = { release: '3.12', form: 'type-alias', at: '2:4' };
    expect(okFile(ok).pythonFloor).toEqual(expected);
    expect(truncated.kind !== 'failed' && truncated.file.pythonFloor).toEqual(expected);
  });

  it('typescript and tsx: never set, though the tree holds the same node', () => {
    const outcomes = [
      extract({ ...TS, root: aliasRoot('program'), lineCount: 2 }),
      extract({ ...TSX, root: aliasRoot('program'), lineCount: 2 }),
    ];
    expect(outcomes.map((o) => o.kind)).toEqual(['ok', 'ok']);
    expect(outcomes.map((o) => o.kind !== 'failed' && 'pythonFloor' in o.file)).toEqual([
      false,
      false,
    ]);
  });

  it('python: absent, not undefined, when the tree holds no form', () => {
    expect('pythonFloor' in okFile(extract({ root: THREE, lineCount: 6 }))).toBe(false);
  });
});
