// The Cypher planner's edge identity (L2c, controller decision 250), with no FalkorDB: an edge type
// that declares identity properties MERGEs with them in the relationship pattern, read from the
// row's props, so a parallel row MERGEs its own edge instead of matching (and overwriting) another;
// a type that declares none MERGEs on (source, type, target) as before (C-STORE INV-24). A row of an
// identity type missing its identity value is refused at plan time (controller decision 251). The
// behaviour on a real FalkorDB is edge-identity.integration.test.ts. Expected strings are written by
// hand from the decisions, never from a run.

import { isWorkspacePath, makeNodeId, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { CypherStatement, EdgeRow, NodeRow, WriteOp } from '../contract';
import { storeErrorCode } from '../error';
import { createCypherPlanner } from './cypher';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const FILE = wp('src/a.py');
const id = (kind: string, scope: string, ordinal?: number): string =>
  ordinal === undefined
    ? makeNodeId({ form: 'scoped', path: FILE, kind, scope: [scope] })
    : makeNodeId({ form: 'scoped', path: FILE, kind, scope: [scope], ordinal });
const F = id('METHOD', 'f');
const S0 = id('STATEMENT', 'f', 0);
const S1 = id('STATEMENT', 'f', 1);
const EXIT = id('METHOD_RETURN', 'f');
const CALL = id('CALL', 'f', 0);

const row = (
  label: NodeRow['label'],
  key: string,
  extra: Record<string, unknown> = {},
): NodeRow => ({
  label,
  key,
  properties: { file: FILE, revision_id: 'r1', range: '1:0-3:9', ...extra },
});
const NODES: readonly NodeRow[] = [
  row('MODULE', id('MODULE', '$root')),
  row('METHOD', F),
  row('STATEMENT', S0, { statement_type: 'expression' }),
  row('STATEMENT', S1, { statement_type: 'assignment' }),
  row('METHOD_RETURN', EXIT),
  row('CALL', CALL, { name: 'g' }),
  // An identity row: no file, revision or range.
  { label: 'SYMBOL', key: 'p.g', properties: { fqn: 'p.g' } },
];
const edge = (
  type: EdgeRow['type'],
  [fromLabel, fromKey]: readonly [EdgeRow['fromLabel'], string],
  [toLabel, toKey]: readonly [EdgeRow['toLabel'], string],
  properties: Record<string, unknown> = {},
): EdgeRow => ({ type, fromLabel, fromKey, toLabel, toKey, properties });

const replaceWith = (edges: readonly EdgeRow[]): WriteOp => ({
  kind: 'replace-file',
  file: FILE,
  seq: 7,
  revision_id: 'r1',
  nodes: NODES,
  edges,
});
function only(edges: readonly EdgeRow[]): CypherStatement {
  const { statements } = createCypherPlanner().plan(replaceWith(edges));
  expect(statements).toHaveLength(1);
  const [stmt] = statements;
  if (stmt === undefined) throw new Error('no statement');
  return stmt;
}
/** The rows the UNWIND clause that MERGEs `merge` reads. */
function rowsOf(stmt: CypherStatement, merge: string): unknown {
  const at = stmt.cypher.indexOf(merge);
  expect(at).toBeGreaterThan(0);
  const before = stmt.cypher.slice(0, at);
  const name = /UNWIND \$(\w+) AS row [^$]*$/.exec(before)?.[1];
  expect(name).toBeDefined();
  return stmt.params[name ?? ''];
}

const CFG_MERGE = 'MERGE (s)-[r:CFG {kind: row.props.kind}]->(t) SET r += row.props';
const REACHING_MERGE =
  'MERGE (s)-[r:REACHING_DEF {variable: row.props.variable}]->(t) SET r += row.props';

describe('plan(replace-file): an edge MERGEs on its identity (controller decision 250)', () => {
  it("a CFG row MERGEs on its kind, so a parallel pair's two rows reach two edges", () => {
    const stmt = only([
      edge('CFG', ['STATEMENT', S0], ['METHOD_RETURN', EXIT], { kind: 'next' }),
      edge('CFG', ['STATEMENT', S0], ['METHOD_RETURN', EXIT], { kind: 'exception' }),
    ]);
    expect(stmt.cypher).toContain(CFG_MERGE);
    expect(stmt.cypher).not.toContain('MERGE (s)-[r:CFG]->(t)');
    expect(rowsOf(stmt, CFG_MERGE)).toEqual([
      { from: S0, to: EXIT, props: { kind: 'next' } },
      { from: S0, to: EXIT, props: { kind: 'exception' } },
    ]);
  });

  it('a REACHING_DEF row MERGEs on its variable', () => {
    const stmt = only([
      edge('REACHING_DEF', ['STATEMENT', S0], ['STATEMENT', S1], { variable: 'a' }),
      edge('REACHING_DEF', ['STATEMENT', S0], ['STATEMENT', S1], { variable: 'b' }),
    ]);
    expect(stmt.cypher).toContain(REACHING_MERGE);
    expect(stmt.cypher).not.toContain('MERGE (s)-[r:REACHING_DEF]->(t)');
    expect(rowsOf(stmt, REACHING_MERGE)).toEqual([
      { from: S0, to: S1, props: { variable: 'a' } },
      { from: S0, to: S1, props: { variable: 'b' } },
    ]);
  });

  it('an edge type that declares no identity property MERGEs on (source, type, target) as before', () => {
    // Round two (review): CALLS rows carry single-valued string properties (status), so a planner
    // that keys on them instead of the declared identity shows braces here.
    const stmt = only([
      edge('CONTAINS', ['METHOD', F], ['STATEMENT', S0]),
      edge('CONTAINS', ['METHOD', F], ['METHOD_RETURN', EXIT]),
      edge('CALLS', ['CALL', CALL], ['SYMBOL', 'p.g'], { status: 'ambiguous' }),
      edge('CALLS', ['CALL', CALL], ['SYMBOL', 'p.g'], { status: 'resolved', confidence: 0.5 }),
    ]);
    expect(stmt.cypher).toContain('MERGE (s)-[r:CONTAINS]->(t) SET r += row.props');
    expect(stmt.cypher).toContain('MERGE (s)-[r:CALLS]->(t) SET r += row.props');
    expect(stmt.cypher).not.toMatch(/\[r:(CONTAINS|CALLS) \{/);
  });

  it('rows repeating one edge reach the UNWIND as one row, merged in order: a later non-null value over an earlier, a null over nothing (controller decision 252)', () => {
    // FalkorDB applies MERGE ... SET over rows repeating one edge in no fixed order (cpg-test,
    // v4.20.4), so the planner merges them first, as MemoryStore merges an edge row (INV-24).
    const call = (props: Record<string, unknown>) =>
      edge('CALLS', ['CALL', CALL], ['SYMBOL', 'p.g'], props);
    const exit = (kind: string) =>
      edge('CFG', ['STATEMENT', S0], ['METHOD_RETURN', EXIT], { kind });
    const stmt = only([
      call({ status: 'ambiguous', reason: 'x' }),
      exit('next'),
      call({ status: 'resolved', confidence: 0.5 }),
      exit('exception'),
      call({ status: null, confidence: null }),
      exit('next'),
    ]);
    expect(rowsOf(stmt, 'MERGE (s)-[r:CALLS]->(t) SET r += row.props')).toEqual([
      { from: CALL, to: 'p.g', props: { status: 'resolved', reason: 'x', confidence: 0.5 } },
    ]);
    const cfgRows = rowsOf(stmt, CFG_MERGE);
    expect(cfgRows).toHaveLength(2);
    expect(cfgRows).toEqual(
      expect.arrayContaining([
        { from: S0, to: EXIT, props: { kind: 'next' } },
        { from: S0, to: EXIT, props: { kind: 'exception' } },
      ]),
    );
  });

  it.each<[string, EdgeRow]>([
    ['a CFG row with no kind', edge('CFG', ['STATEMENT', S0], ['METHOD_RETURN', EXIT])],
    [
      'a CFG row whose kind is null',
      edge('CFG', ['STATEMENT', S0], ['METHOD_RETURN', EXIT], { kind: null }),
    ],
    [
      'a REACHING_DEF row with no variable',
      edge('REACHING_DEF', ['STATEMENT', S0], ['STATEMENT', S1]),
    ],
  ])(
    '%s is refused at plan time with WRITE_SHAPE_VIOLATION (controller decision 251)',
    (_name, bad) => {
      const op = replaceWith([
        edge('CFG', ['STATEMENT', S0], ['STATEMENT', S1], { kind: 'next' }),
        bad,
      ]);
      let code: string = 'no throw';
      try {
        createCypherPlanner().plan(op);
      } catch (error) {
        code = storeErrorCode(error) ?? 'not a StoreError';
      }
      expect(code).toBe('WRITE_SHAPE_VIOLATION');
    },
  );
});
