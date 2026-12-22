// The statement tier's rows in every adapter's CoverageManifest (controller decisions 220 and 221,
// BMO-159). Written after the implementation of sprint L1 (its sabotage: a TypeScript row with
// Python's reason, or another phase's, survived typescript.test.ts, whose table pins state and
// tracking id only). L2c (decision 231): Python emits its 4 labels and CFG, CONTAINS and HAS_CALL
// (python.test.ts pins the node types); L3 (phase 3) adds CDG. L6.2b (phase 5, decision 326d): TypeScript
// and TSX emit all 8, each from the node types typescript-statements.ts reads as it (pinned here).
// Loop 13 decision 589 (sprint 13N): so does JavaScript, from the types the javascript grammar has.
// DOMINATE and POST_DOMINATE are computed, never stored (owner decision 229a): no adapter has a row.
import { describe, expect, it } from 'vitest';
import type { CoverageManifest, Disposition } from './contract';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter } from './python';
import { tsxAdapter, typeScriptAdapter } from './typescript';

const TIER = [
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
  'CFG',
  'CONTAINS',
  'HAS_CALL',
  'CDG',
];

const all = (manifest: CoverageManifest): Record<string, Disposition | undefined> => ({
  ...manifest.nodes,
  ...manifest.edges,
});

const rowsOf = (manifest: CoverageManifest): Record<string, Disposition | undefined> =>
  Object.fromEntries(TIER.map((key) => [key, all(manifest)[key]]));

describe("the statement tier's coverage rows (decisions 220, 221, 231)", () => {
  it('Python: emits the whole tier (L2c; CDG from L3, CPG layers phase 3)', () => {
    const rows = rowsOf(pythonAdapter.coverage());
    expect(Object.fromEntries(Object.entries(rows).map(([key, d]) => [key, d?.state]))).toEqual({
      STATEMENT: 'emits',
      CONTROL_STRUCTURE: 'emits',
      RETURN: 'emits',
      METHOD_RETURN: 'emits',
      CFG: 'emits',
      CONTAINS: 'emits',
      HAS_CALL: 'emits',
      CDG: 'emits',
    });
    expect(rows.CDG).toEqual(rows.CFG);
  });

  // L6.2b: each row names the node types the TypeScript reader reads as it (typescript-statements.ts's
  // statement list): a classic for's init and update are STATEMENTs read from the for_statement (their
  // header node can be any expression); an arrow's expression body is a RETURN read from the
  // arrow_function. METHOD_RETURN, CFG, CONTAINS and CDG come from each walked METHOD's definition (a
  // function-like with a body: no signature); HAS_CALL ends at a CALL of a call, a `new` or an await of a
  // call (a decorator in a body is a class statement's, which has no CALL, as in Python).
  const WALKED = [
    'export_statement',
    'function_declaration',
    'generator_function_declaration',
    'lexical_declaration',
    'method_definition',
  ];
  // STATEMENT per adapter: the javascript grammar has no abstract class and no enum.
  const STATEMENTS = [
    'class_declaration',
    'debugger_statement',
    'expression_statement',
    'for_statement',
    'lexical_declaration',
    'variable_declaration',
  ];
  const TS_STATEMENTS = ['abstract_class_declaration', 'enum_declaration', ...STATEMENTS];
  it.each([
    ['typescript', typeScriptAdapter, TS_STATEMENTS],
    ['tsx', tsxAdapter, TS_STATEMENTS],
    ['javascript', javaScriptAdapter, STATEMENTS],
  ] as const)(
    '%s: emits the whole tier (CPG layers phase 5, L6.2b)',
    (_id, adapter, statements) => {
      const rows = rowsOf(adapter.coverage());
      const from = (key: string): readonly string[] | undefined => {
        const d = rows[key];
        return d?.state === 'emits' ? d.fromNodeTypes.toSorted() : undefined;
      };
      expect(Object.fromEntries(TIER.map((key) => [key, from(key)]))).toEqual({
        STATEMENT: statements.toSorted(),
        CONTROL_STRUCTURE: [
          'break_statement',
          'catch_clause',
          'continue_statement',
          'do_statement',
          'finally_clause',
          'for_in_statement',
          'for_statement',
          'if_statement',
          'switch_case',
          'switch_statement',
          'throw_statement',
          'try_statement',
          'while_statement',
        ],
        RETURN: ['arrow_function', 'return_statement'],
        METHOD_RETURN: WALKED,
        CFG: WALKED,
        CONTAINS: WALKED,
        HAS_CALL: ['await_expression', 'call_expression', 'new_expression'],
        CDG: WALKED,
      });
    },
  );

  it('typescript and tsx share one set of tier rows (one node vocabulary)', () => {
    expect(rowsOf(tsxAdapter.coverage())).toEqual(rowsOf(typeScriptAdapter.coverage()));
  });

  it.each([
    ['python', pythonAdapter],
    ['typescript', typeScriptAdapter],
    ['tsx', tsxAdapter],
    ['javascript', javaScriptAdapter],
  ] as const)('%s: no DOMINATE or POST_DOMINATE row (owner decision 229a)', (_id, adapter) => {
    const keys = Object.keys(all(adapter.coverage()));
    expect(keys.filter((key) => key === 'DOMINATE' || key === 'POST_DOMINATE')).toEqual([]);
  });
});
