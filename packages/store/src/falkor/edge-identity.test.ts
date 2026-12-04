// The Cypher planner's edge identity (L2c, controller decision 250), with no FalkorDB: an edge type
// that declares identity properties MERGEs with them in the relationship pattern, read from the
// row's props, so a parallel row MERGEs its own edge instead of matching (and overwriting) another;
// a type that declares none MERGEs on (source, type, target) as before (C-STORE INV-24). The
// behaviour on a real FalkorDB is edge-identity.integration.test.ts. Expected strings are written by
// hand from the decision, never from a run.

import { isWorkspacePath, makeNodeId, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { CypherStatement, EdgeRow, NodeRow, WriteOp } from '../contract';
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
];
const edge = (
  type: EdgeRow['type'],
  [fromLabel, fromKey]: readonly [EdgeRow['fromLabel'], string],
  [toLabel, toKey]: readonly [EdgeRow['toLabel'], string],
  properties: Record<string, unknown> = {},
): EdgeRow => ({ type, fromLabel, fromKey, toLabel, toKey, properties });

function only(edges: readonly EdgeRow[]): CypherStatement {
  const op: WriteOp = {
    kind: 'replace-file',
    file: FILE,
    seq: 7,
    revision_id: 'r1',
    nodes: NODES,
    edges,
  };
  const { statements } = createCypherPlanner().plan(op);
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
    const stmt = only([
      edge('CONTAINS', ['METHOD', F], ['STATEMENT', S0]),
      edge('CONTAINS', ['METHOD', F], ['METHOD_RETURN', EXIT]),
    ]);
    expect(stmt.cypher).toContain('MERGE (s)-[r:CONTAINS]->(t) SET r += row.props');
    expect(stmt.cypher).not.toMatch(/\[r:CONTAINS \{/);
  });
});
