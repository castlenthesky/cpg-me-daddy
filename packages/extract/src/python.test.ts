// The Python adapter's module names, coverage table and registry (decision 96). Module names come
// from the ladder (rungs 01, 06, 07). The coverage rows come from C-EXTRACT I13 and Q8, decisions 91,
// 93 and 95, and the schema's ownership: what extract emits after Pass A (U6a.2-3), Pass B's calls
// (U6a.2-4a) and its imports (BMO-134) and from which grammar node types, who owns what it never emits,
// and a tracking id for each label or edge a later unit adds. The declaration table is
// python-decl.test.ts, the expression table python-calls.test.ts, the import table
// python-imports.test.ts.
import { isDeepStrictEqual } from 'node:util';
import { EDGE_TYPES, isWorkspacePath, NODE_LABELS } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Disposition } from './contract';
import { pythonAdapter } from './python';
import { ADAPTER_GRAMMARS, adapterFor } from './registry';
import { EXTRACT_CONTRACT_VERSION } from './version';

describe('pythonAdapter', () => {
  it('is the python grammar, rooted at module', () => {
    const { grammarId, language, moduleRootType } = pythonAdapter;
    expect({ grammarId, language, moduleRootType }).toEqual({
      grammarId: 'python',
      language: 'python',
      moduleRootType: 'module',
    });
  });

  it.each([
    ['main.py', 'main'],
    ['util.py', 'util'],
    ['shapes/square.py', 'shapes.square'],
    ['shapes/__init__.py', 'shapes'],
    ['a/b/__init__.py', 'a.b'],
    ['a/b/c.py', 'a.b.c'],
    ['__init__.py', '__init__'],
    ['SCRIPT.PY', 'SCRIPT'],
    ['pkg/__INIT__.Py', 'pkg.__INIT__'],
    ['pkg/x__init__.py', 'pkg.x__init__'],
    ['pkg/__init___.py', 'pkg.__init___'],
    ['tool.py.py', 'tool.py'],
    ['pkg.py/mod.py', 'pkg.py.mod'],
    ['a.pyx', 'a.pyx'],
    ['py.py', 'py'],
  ])('names %s %s', (path, name) => {
    if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
    expect(pythonAdapter.moduleName(path)).toBe(name);
  });
});

const emits = (...fromNodeTypes: string[]) => ({ state: 'emits', fromNodeTypes });
const notMine = (owner: string) => ({ state: 'not-mine', owner });
const LATER = 'declared-not-emitted';

// What a declaration is classified from, and what mints a SYMBOL (python.ts's table, decision 107).
// Decision 137 (sprint 61): a PEP 695 `type X = ...` is a MEMBER too, after the assignment form.
const DECLARED_FROM = [
  'class_definition',
  'function_definition',
  'expression_statement',
  'type_alias_statement',
];
const DEFINES_FROM = ['module', ...DECLARED_FROM, 'decorated_definition'];
// U6a.2-4a: what a CALL is classified from (python.ts's expression table); a builtin callee also mints
// its external SYMBOL from one (I11), so SYMBOL comes from these too.
const CALL_FROM = ['call', 'decorator'];
const SYMBOL_FROM = [...DEFINES_FROM, ...CALL_FROM];
// BMO-134: an IMPORT, and the DECLARES to it, come from the three import statements (python.ts).
const IMPORT_FROM = ['import_statement', 'import_from_statement', 'future_import_statement'];

// The statement tier (decision 220) is Python's from CPG layers phase 2 (controller decision 221);
// L2c (decision 231) emits it. Each label comes from the node types python.ts's statement reader reads
// as that label (in its switch's order, elif and except and finally and case clauses after their
// statement); METHOD_RETURN, CFG and CONTAINS from each walked METHOD's definition; HAS_CALL from the
// `call` or `decorator` it ends at. N2 (decision 350 Q3): a nested def or class statement's decorators
// have CALLs and it runs them, so HAS_CALL comes from `decorator` too (was `call` only: decision 235.2).
const STATEMENT_FROM = [
  'expression_statement',
  'pass_statement',
  'delete_statement',
  'assert_statement',
  'global_statement',
  'nonlocal_statement',
  'function_definition',
  'class_definition',
  'decorated_definition',
  'type_alias_statement',
  'print_statement',
  'exec_statement',
];
const CONTROL_FROM = [
  'raise_statement',
  'break_statement',
  'continue_statement',
  'if_statement',
  'elif_clause',
  'while_statement',
  'for_statement',
  'with_statement',
  'try_statement',
  'except_clause',
  'finally_clause',
  'match_statement',
  'case_clause',
];
const METHOD_FROM = ['function_definition', 'decorated_definition'];
// CDG is emitted from L3 (U11.3.1, CPG layers phase 3), from a walked METHOD as CFG is; DOMINATE and
// POST_DOMINATE are computed, never stored (owner decision 229a), so they have no row.

// One row per label and edge type: 20 + 23 (I13; LOADS since BMO-204; the package rows since schema version 15).
const NODE_ROWS: Record<string, object | typeof LATER> = {
  DIRECTORY: notMine('filesystem-tier'),
  FILE: notMine('filesystem-tier'),
  MODULE: emits('module'),
  TYPE_DECL: emits('class_definition', 'decorated_definition'),
  METHOD: emits('function_definition', 'decorated_definition'),
  PARAM: emits(
    'identifier',
    'typed_parameter',
    'default_parameter',
    'typed_default_parameter',
    'list_splat_pattern',
    'dictionary_splat_pattern',
  ),
  MEMBER: emits('expression_statement', 'type_alias_statement'),
  CALL: emits(...CALL_FROM),
  IMPORT: emits(...IMPORT_FROM),
  SYMBOL: emits(...SYMBOL_FROM),
  COMMUNITY: notMine('analysis-pass'),
  TAG: notMine('meta'),
  UNKNOWN: emits('ERROR'),
  META_DATA: notMine('meta'),
  MANIFEST: notMine('manifest-pass'),
  PACKAGE: notMine('manifest-pass'),
  STATEMENT: emits(...STATEMENT_FROM),
  CONTROL_STRUCTURE: emits(...CONTROL_FROM),
  RETURN: emits('return_statement'),
  METHOD_RETURN: emits(...METHOD_FROM),
};
const EDGE_ROWS: Record<string, object | typeof LATER> = {
  HAS_ENTRY: notMine('filesystem-tier'),
  DECLARES: emits(...DECLARED_FROM, 'decorated_definition', ...IMPORT_FROM),
  HAS_PARAM: emits('function_definition', 'decorated_definition'),
  DEFINES: emits(...DEFINES_FROM),
  CALLS: emits(...CALL_FROM),
  IN_SCOPE: emits(...CALL_FROM),
  IMPORTS: notMine('resolve-pass'),
  LOADS: notMine('resolve-pass'),
  DECLARES_PACKAGE: notMine('manifest-pass'),
  REQUIRES: notMine('manifest-pass'),
  IMPORTS_PACKAGE: notMine('resolve-pass'),
  // Decision 126: the extractor emits base ref sites; the resolve pass writes the edge (as IMPORTS).
  INHERITS_FROM: notMine('resolve-pass'),
  MEMBER_OF: notMine('analysis-pass'),
  ALIAS_OF: notMine('resolve-pass'),
  TAGGED_BY: notMine('meta'),
  TARGETS: notMine('analysis-pass'),
  // Loop 13 decision 596: the extractor emits the reference sites; the resolve pass writes the edge.
  REFERENCES: notMine('resolve-pass'),
  USES_TYPE: notMine('resolve-pass'),
  DEPENDS_ON: notMine('analysis-pass'),
  REACHING_DEF: emits(...CALL_FROM),
  SOURCE_FILE: notMine('filesystem-tier'),
  CFG: emits(...METHOD_FROM),
  CONTAINS: emits(...METHOD_FROM),
  HAS_CALL: emits(...CALL_FROM),
  CDG: emits(...METHOD_FROM),
};

/** Rows that differ from the table, as `<key>: <actual>`. */
function mismatches(
  actual: Readonly<Record<string, Disposition>>,
  want: Record<string, object | typeof LATER>,
): string[] {
  const problems: string[] = [];
  for (const [key, row] of Object.entries(want)) {
    const got = actual[key];
    const ok =
      row === LATER
        ? got?.state === LATER && got.reason.trim() !== '' && got.trackingId.trim() !== ''
        : isDeepStrictEqual({ ...got }, row);
    if (!ok) problems.push(`${key}: ${JSON.stringify(got)}`);
  }
  return problems;
}

describe('the python CoverageManifest (I13)', () => {
  const manifest = pythonAdapter.coverage();

  it('is total over the 20 labels and the 25 edge types, and names nothing else', () => {
    expect(Object.keys(manifest.nodes).toSorted()).toEqual(
      NODE_LABELS.map((n) => n.label).toSorted(),
    );
    expect(Object.keys(manifest.edges).toSorted()).toEqual(
      EDGE_TYPES.map((e) => e.type).toSorted(),
    );
    expect([Object.keys(manifest.nodes).length, Object.keys(manifest.edges).length]).toEqual([
      20, 25,
    ]);
  });

  it('carries the contract version and its grammar', () => {
    expect([manifest.contractVersion, manifest.grammarId]).toEqual([
      EXTRACT_CONTRACT_VERSION,
      'python',
    ]);
  });

  it('says what the MODULE tier, Pass A and Pass B emit, who owns the rest, and tracks every later row', () => {
    expect(mismatches(manifest.nodes, NODE_ROWS)).toEqual([]);
    expect(mismatches(manifest.edges, EDGE_ROWS)).toEqual([]);
  });

  it('is one frozen table, not configuration', () => {
    expect(pythonAdapter.coverage()).toBe(manifest);
    expect([manifest, manifest.nodes, manifest.edges].map((o) => Object.isFrozen(o))).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe('the adapter registry (decision 96)', () => {
  // Sprint 84 (U6b.1a, controller decision 201): typescript and tsx have an adapter now, listed after
  // python (typescript.test.ts pins theirs). J1 (BMO-170 part 1, decision 338): javascript's is the
  // fourth (javascript.test.ts pins it); a misspelt id has none.
  it('has the python adapter, listed first', () => {
    expect(adapterFor('python')).toBe(pythonAdapter);
    expect(ADAPTER_GRAMMARS).toEqual(['python', 'typescript', 'tsx', 'javascript', 'csharp']);
  });

  it.each(['JavaScript', 'ruby', '', 'toString', '__proto__', 'hasOwnProperty'])(
    'has no adapter for %j',
    (grammarId) => {
      expect(adapterFor(grammarId)).toBeUndefined();
    },
  );
});
