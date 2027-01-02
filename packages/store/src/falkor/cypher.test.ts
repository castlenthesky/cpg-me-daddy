// The Cypher planner (U5.1.1): the C-STORE planner contract suite plus the archive's hand-written
// cases (27361a3 packages/engine/test/unit/store/cypher.test.ts), adapted to today's WriteOp. Where
// the archive's shape is gone (GraphDelta, FsDirectoryRow, chunked replace), the expectation is
// restated from C-STORE. Expected strings are written by hand from the spec, never from a run.

import type { EdgeTypeSpec, WorkspacePath } from '@cpg/model';
import { EDGE_TYPES, edgeSpec, isWorkspacePath, makeNodeId } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { verifyWritePlannerContract } from '../../test/support/write-planner-contract';
import type { CypherStatement, EdgeRow, NodeRow, StoreErrorCode, WriteOp } from '../contract';
import { storeErrorCode } from '../error';
import { createCypherPlanner, DEFAULT_MAX_ROWS_PER_STATEMENT, planFileOutcome } from './cypher';

verifyWritePlannerContract('createCypherPlanner', () => createCypherPlanner());

// Round two (L2d, controller decision 256; Opus review D1): FalkorStore builds its planner with this
// constant, not with the planner's own fallback, and its tests mock it, so the default is pinned here.
// Issue 113: 400,000, where the slowest write took 7.0 s of the 30 s TIMEOUT (06-measurements).
describe('INV-4: the store default cap', () => {
  it('DEFAULT_MAX_ROWS_PER_STATEMENT is 400,000 rows (C-STORE INV-4)', () => {
    expect(DEFAULT_MAX_ROWS_PER_STATEMENT).toBe(400_000);
  });
});

/** Deliberately ill-typed input: a value the types would refuse, as a JS caller could pass it. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the type the input lies about.
function illTyped<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one sanctioned cast in this file.
  return value as T;
}

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

function codeOf(fn: () => unknown): StoreErrorCode | 'no throw' | 'not a StoreError' {
  try {
    fn();
  } catch (error) {
    return storeErrorCode(error) ?? 'not a StoreError';
  }
  return 'no throw';
}

const FILE = wp('src/a.ts');
const OTHER = wp('src/b.ts');
const id = (kind: string, name: string, path: WorkspacePath = FILE): string =>
  makeNodeId({ form: 'scoped', path, kind, scope: [name] });

function row(label: NodeRow['label'], key: string, extra: Record<string, unknown> = {}): NodeRow {
  return { label, key, properties: { file: FILE, revision_id: 'r1', ...extra } };
}

function edge(
  type: EdgeRow['type'],
  fromLabel: EdgeRow['fromLabel'],
  fromKey: string,
  toLabel: EdgeRow['toLabel'],
  toKey: string,
  properties: Record<string, unknown> = {},
): EdgeRow {
  return { type, fromLabel, fromKey, toLabel, toKey, properties };
}

// C-STORE INV-30 (BMO-186): the extraction build every replace-file op carries, a non-empty string.
const BUILD = 'build-1';
type ReplaceFileOp = Extract<WriteOp, { kind: 'replace-file' }>;
type DeleteFileOp = Extract<WriteOp, { kind: 'delete-file' }>;

function replace(nodes: readonly NodeRow[], edges: readonly EdgeRow[] = []): ReplaceFileOp {
  return {
    kind: 'replace-file',
    file: FILE,
    seq: 7,
    revision_id: 'r1',
    build: BUILD,
    nodes,
    edges,
  };
}

/** A FILE row naming only `properties` (decision 258's error rows among them). */
const fileOnly = (properties: Record<string, unknown>): NodeRow => ({
  label: 'FILE',
  key: FILE,
  properties,
});

function only(op: WriteOp, planner = createCypherPlanner()): CypherStatement {
  const { statements } = planner.plan(op);
  expect(statements).toHaveLength(1);
  const [stmt] = statements;
  if (stmt === undefined) throw new Error('no statement');
  return stmt;
}

/** The parameter an UNWIND clause matching `clause` (a literal text after `UNWIND $<p> AS row `) reads. */
function unwindParam(stmt: CypherStatement, clause: string): unknown {
  const at = stmt.cypher.indexOf(` AS row ${clause}`);
  expect(at).toBeGreaterThan(0);
  const name = /\$(\w+)$/.exec(stmt.cypher.slice(0, at))?.[1];
  expect(name).toBeDefined();
  return stmt.params[name ?? ''];
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

// INV-25 (controller decision 176): the guards and the touched collector around the sweep.
const REPLACE_GUARD = 'MATCH (f:FILE {path: $file}) WHERE coalesce(f.code_seq, -1) < $seq WITH f';
// Schema version 15 (ND-17): `_touched` is the pair [SYMBOL fqns, PACKAGE purls].
const TOUCHED =
  'OPTIONAL MATCH (:CPG {file: $file})--(_t:SYMBOL) WITH f, collect(DISTINCT _t.fqn) AS _ts ' +
  'OPTIONAL MATCH (:CPG {file: $file})--(_tp:PACKAGE) ' +
  'WITH f, _ts, collect(DISTINCT _tp.purl) AS _tps WITH f, [_ts, _tps] AS _touched';
// Issue 113: `_touched` is as long as the old file's symbol list, so no clause that yields a row per
// node or edge may carry it: the delete and every row clause run in a CALL that imports only `f`.
const SCOPE_DELETE =
  'CALL { WITH f MATCH (n:CPG {file: $file}) DELETE n RETURN count(*) AS _deleted } ' +
  'WITH f, _touched';
/** One row clause of a replace-file, in its CALL. */
const inCall = (clause: string, name: string): string =>
  `CALL { WITH f ${clause} RETURN count(*) AS _${name} } WITH f, _touched`;
const deleteGuard = (carry: string): string =>
  `OPTIONAL MATCH (f:FILE {path: $file}) WITH f${carry} ` +
  'UNWIND CASE WHEN f IS NULL OR coalesce(f.code_seq, -1) < $seq THEN [1] ELSE [] END AS _ok';
/** What the sweep binds for the clauses after it: its result and its scaffold counts. */
const SWEPT = ', removedSymbolIds, removedPackageIds, sweepScaffoldNodes, sweepScaffoldEdges';
// Controller decision 200 (sprint 83): replace-file's and delete-file's statement first reads the
// FILE by its key (a parameter, INV-9, INV-22), and answers one row, these columns in this order.
const OUTCOME_READ = 'OPTIONAL MATCH (f:FILE {path: $file})';
const STATEMENT_RETURN =
  /RETURN outcome, (?:\w+ AS )?storedSeq, written, removedSymbolIds, removedPackageIds, sweepScaffoldNodes, sweepScaffoldEdges$/;
const OUTCOME_RETURN = /RETURN outcome, (?:\w+ AS )?storedSeq, (?:\w+ AS )?written$/;

// BMO-158 (controller decisions 194 and 196, option A): the linear sweep, written from C-STORE
// INV-25 as amended (the greatest fixpoint: D is what the candidates reach over ALIAS_OF, a root is
// a D SYMBOL with an edge in from outside D, and the D SYMBOLs no root reaches go), and checked live
// on cpg-test (falkordb 4.20.4) against a naive model of that rule: 300 random alias graphs (cycles,
// self-loops, live references, unknown candidates, graphs that never held an ALIAS_OF) and the
// bench's chain 1000, diamond 100, diamond 1000 and cycle 1000, all equal; a zero-row (stale) input
// creates nothing. Its steps:
// - one transient anchor, CREATEd before any aggregate so a stale input (no row) creates none: no
//   label, no property, so no reader can match it and no index holds it (decision 196.4);
// - the suspects: the candidates with no edge in from a node that is no SYMBOL (only those can start
//   a dead region; ALIAS_OF is the one SYMBOL -> SYMBOL type, pinned below);
// - D: algo.BFS from the anchor over ALIAS_OF edges to the suspects (one source; maxLevel 0 returns
//   nothing on 4.20.4, and a source that reaches nothing yields no row, hence the aggregating CALLs);
// - the roots: per target of an edge out of D or the anchor, edges in beyond those;
// - the anchor's edges re-pointed at the roots, a second BFS gives Live, R = D minus Live through
//   list.dedup (hash-linear; `x IN list` and `acc + [x]` are quadratic);
// - R's outgoing edges, then R, then the anchor, deleted; never DETACH (INV-5).
// Every edge the sweep counts or deletes is bound and untyped, filtered by type() where it matters:
// on 4.20.4 a pattern with an anonymous edge yields one row per node pair (parallel edges collapse),
// and a typed edge variable binds null over a relationship type the statement itself created.
// Schema version 15 (ND-17): first the PACKAGE sweep (a candidate PACKAGE with no edge in goes; no
// edge leaves one, so no fixpoint), its result `_P` carried through every barrier of the SYMBOL sweep.
const SWEEP =
  'WITH _touched[0] + $symbols AS _cands, _touched[1] + $packages AS _pcands ' +
  'CALL { WITH _pcands UNWIND _pcands AS _purl MATCH (_p:PACKAGE {purl: _purl}) ' +
  'WHERE indegree(_p) = 0 WITH DISTINCT _p, _p.purl AS _pp DELETE _p RETURN collect(_pp) AS _P } ' +
  'CREATE (_a) WITH _a, _cands, _P ' +
  'CALL { WITH _cands UNWIND _cands AS _fqn MATCH (_c:SYMBOL {fqn: _fqn}) ' +
  'RETURN collect(DISTINCT _c) AS _C } ' +
  "WITH _a, _P, [_x IN _C WHERE indegree(_x) = indegree(_x, 'ALIAS_OF')] AS _S " +
  'FOREACH (_x IN _S | CREATE (_a)-[:ALIAS_OF]->(_x)) WITH _a, _P, _S ' +
  'CALL { WITH _a, _S UNWIND CASE WHEN size(_S) = 0 THEN [] ELSE [_a] END AS _from ' +
  "CALL algo.BFS(_from, 2147483647, 'ALIAS_OF') YIELD nodes UNWIND nodes AS _n " +
  'RETURN collect(_n) AS _D } ' +
  'CALL { WITH _a, _D UNWIND [_a] + _D AS _y MATCH (_y)-[_e]->(_s) ' +
  "WHERE type(_e) = 'ALIAS_OF' WITH _s, count(_e) AS _inside WHERE indegree(_s) > _inside " +
  'RETURN collect(_s) AS _roots } ' +
  'CALL { WITH _a MATCH (_a)-[_seed]->() DELETE _seed RETURN count(*) AS _unseeded } ' +
  'FOREACH (_x IN _roots | CREATE (_a)-[:ALIAS_OF]->(_x)) ' +
  'WITH _a, _P, _D, _roots, size(_S) + size(_roots) AS _scaffoldEdges ' +
  'CALL { WITH _a, _roots UNWIND CASE WHEN size(_roots) = 0 THEN [] ELSE [_a] END AS _from ' +
  "CALL algo.BFS(_from, 2147483647, 'ALIAS_OF') YIELD nodes UNWIND nodes AS _n " +
  'RETURN collect(_n) AS _L } ' +
  'WITH _a, _P, _scaffoldEdges, list.dedup(_L + _D)[size(_L)..] AS _R ' +
  'UNWIND [_a] + _R AS _z ' +
  'WITH _z, _P, _scaffoldEdges, _z.fqn AS _gone, CASE WHEN _z = _a THEN 1 END AS _anchor ' +
  'OPTIONAL MATCH (_z)-[_r]->() DELETE _r ' +
  'WITH DISTINCT _z, _P, _gone, _anchor, _scaffoldEdges DELETE _z ' +
  'WITH collect(_gone) AS removedSymbolIds, head(collect(_P)) AS removedPackageIds, ' +
  'count(_anchor) AS sweepScaffoldNodes, max(_scaffoldEdges) AS sweepScaffoldEdges';

// Sprint 72 (controller decision 178): the entries scope, written from planScopeDelete's doc comment
// and MemoryStore's merge-filesystem; checked live on cpg-test against MemoryStore's answer on a
// hand-built tree (a FILE and a DIRECTORY at one path, a repeated path, a FILE before its parent
// DIRECTORY, app beside application, a self-loop, a :CPG node with an edge in, 5,000 paths).
const ENTRIES =
  'UNWIND range(0, size($paths) - 1) AS _i WITH _i, $paths[_i] AS _p ' +
  'OPTIONAL MATCH (_d:DIRECTORY {path: _p}) WITH _i, _p, _d ' +
  "OPTIONAL MATCH (_f:FILE {path: _p}) WITH _i, _d, _f, _p + '/' AS _lo " +
  'OPTIONAL MATCH (_ud:DIRECTORY) WHERE _d IS NOT NULL AND _ud.path STARTS WITH _lo ' +
  'WITH _i, _d, _f, _lo, collect(_ud) AS _uds ' +
  'OPTIONAL MATCH (_uf:FILE) WHERE _d IS NOT NULL AND _uf.path STARTS WITH _lo ' +
  'WITH _i, _d, _f, _uds, collect(_uf) AS _ufs ' +
  'WITH _i, _ufs + _uds + [_x IN [_d, _f] WHERE _x IS NOT NULL] AS _cover ' +
  'UNWIND CASE WHEN size(_cover) = 0 THEN [null] ELSE _cover END AS _n ' +
  'WITH _n, min(_i) AS _first, collect(_i) AS _is ' +
  'WITH _n, _first, _is, CASE WHEN _n IS NULL THEN 0 ELSE 1 END AS _took, ' +
  "CASE WHEN _n IS NOT NULL AND 'DIRECTORY' IN labels(_n) AND _n.path = $paths[_first] " +
  'THEN 1 ELSE 0 END AS _own ' +
  'OPTIONAL MATCH (_n)-[_e]-() DELETE _e WITH DISTINCT _n, _first, _is, _took, _own DELETE _n ' +
  'WITH _first, _is, _took, _own UNWIND _is AS _i ' +
  'WITH _i, sum(CASE WHEN _first = _i THEN _took ELSE 0 END) AS _deleted, ' +
  'max(CASE WHEN _first = _i THEN _own ELSE 0 END) AS _subtree ' +
  'WITH collect({i: _i, path: $paths[_i], subtree: _subtree = 1, deleted: _deleted}) AS removed';
const REMOVED_ROWS =
  'UNWIND removed AS _r RETURN _r.i AS removal, _r.path AS path, _r.subtree AS subtree, ' +
  '_r.deleted AS deleted ORDER BY removal';

// Sprint 89e (C-STORE INV-28, controller decision 285): every write statement advances
// META_DATA.write_seq by 1 inside itself when `cond` holds; the singleton is matched by its label
// (it has no key) and the advance is skipped when there is none.
const advance = (cond: string): string =>
  'OPTIONAL MATCH (_meta:META_DATA) ' +
  `FOREACH (_m IN CASE WHEN _meta IS NOT NULL AND (${cond}) THEN [_meta] ELSE [] END | ` +
  'SET _m.write_seq = coalesce(_m.write_seq, 0) + 1)';
/** The SET every advance carries; a statement carries it exactly once. */
const ADVANCE_SET = 'SET _m.write_seq = coalesce(_m.write_seq, 0) + 1';
/** A merge-filesystem add chunk's tail: it advances when its UNWIND had a row. */
const CHUNK_ADVANCE = `WITH count(*) AS _n ${advance('_n > 0')}`;
/** A removal statement's tail: it advances when it removed an entry, or always when it also adds. */
const removedRows = (adds: boolean): string =>
  'WITH removed, reduce(_s = 0, _r IN removed | _s + _r.deleted) AS _rm ' +
  `${advance(adds ? 'true' : '_rm > 0')} WITH removed ${REMOVED_ROWS}`;
/** The outcome head's advance (revision-unchanged writes code_seq) and the planned statement's. */
const OUTCOME_ADVANCE = advance("outcome = 'revision-unchanged'");
const STATEMENT_ADVANCE = advance("written = 1 OR outcome = 'revision-unchanged'");

const M1 = id('METHOD', 'foo');
const M2 = id('METHOD', 'bar');

describe('planScopeDelete', () => {
  it('file: the exact scope delete, never DETACH DELETE (archive)', () => {
    const stmt = createCypherPlanner().planScopeDelete({ kind: 'file', file: FILE });
    expect(stmt).toEqual({
      cypher: 'MATCH (n:CPG {file: $file}) DELETE n',
      params: { file: 'src/a.ts' },
      timeoutMs: 30000,
      readOnly: false,
    });
  });

  it("subtree: :CPG nodes under the directory's '/'-terminated prefix", () => {
    const stmt = createCypherPlanner().planScopeDelete({ kind: 'subtree', directory: wp('app') });
    expect(stmt.cypher).toBe('MATCH (n:CPG) WHERE n.file STARTS WITH $prefix DELETE n');
    expect(stmt.params).toEqual({ prefix: 'app/' });
  });

  it('whole-graph with the confirm token', () => {
    const stmt = createCypherPlanner().planScopeDelete({
      kind: 'whole-graph',
      confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
      reason: 'rebuild',
    });
    expect(stmt.cypher).toBe('MATCH (n) DELETE n');
    expect(stmt.params).toEqual({});
  });

  it('orphan-symbols: the sweep over _touched and $symbols, edges first, never DETACH (INV-25)', () => {
    const stmt = createCypherPlanner().planScopeDelete({
      kind: 'orphan-symbols',
      symbols: ['a#x', 'a#y'],
    });
    expect(stmt).toEqual({
      cypher: SWEEP,
      params: { symbols: ['a#x', 'a#y'], packages: [] },
      timeoutMs: 30000,
      readOnly: false,
    });
    // The sweep follows ALIAS_OF only, the one SYMBOL -> SYMBOL type, and only from SYMBOL: so
    // `indegree(_y) > indegree(_y, 'ALIAS_OF')` reads "an edge in from a node that is no SYMBOL".
    const specs: readonly EdgeTypeSpec[] = EDGE_TYPES;
    const intoSymbol = specs.filter((spec) => spec.to.includes('SYMBOL'));
    expect(intoSymbol.filter((spec) => spec.from.includes('SYMBOL')).map((s) => s.type)).toEqual([
      'ALIAS_OF',
    ]);
    expect(edgeSpec('ALIAS_OF')?.from).toEqual(['SYMBOL']);
  });

  it('orphan-symbols: one transient anchor with no label and no property, and nothing else created (decision 196.4)', () => {
    const { cypher } = createCypherPlanner().planScopeDelete({
      kind: 'orphan-symbols',
      symbols: [],
    });
    // The anchor: one bare CREATE (_a); the only other CREATEs are ALIAS_OF edges out of it. No
    // MERGE, no SET, no label or property on it anywhere.
    expect(cypher.split('CREATE ').length - 1).toBe(3);
    expect(cypher).toContain('CREATE (_a) WITH _a');
    expect(cypher.match(/CREATE \(_a\)-\[[^\]]*\]->\(\w+\)/g)).toEqual([
      'CREATE (_a)-[:ALIAS_OF]->(_x)',
      'CREATE (_a)-[:ALIAS_OF]->(_x)',
    ]);
    expect(cypher).not.toMatch(/\bMERGE\b|\bSET\b|\bREMOVE\b|\(_a[:{ ]/);
    // It goes at the end, with R: the last UNWIND puts it first among the nodes deleted.
    expect(cypher).toContain('UNWIND [_a] + _R AS _z');
  });

  it('entries: entry nodes per path, edges first, never DETACH, one row of results (decision 178)', () => {
    const paths = [wp('src/a.ts'), wp('src'), wp('src/a.ts')];
    const stmt = createCypherPlanner({ timeoutMs: 4321 }).planScopeDelete({
      kind: 'entries',
      paths,
    });
    expect(stmt).toEqual({
      cypher: ENTRIES,
      params: { paths: ['src/a.ts', 'src', 'src/a.ts'] },
      timeoutMs: 4321,
      readOnly: false,
    });
    // A copy: a caller that changes its list afterwards changes nothing planned.
    expect(stmt.params['paths']).not.toBe(paths);
  });

  it('whole-graph with an empty reason is refused', () => {
    expect(
      codeOf(() =>
        createCypherPlanner().planScopeDelete({
          kind: 'whole-graph',
          confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
          reason: '',
        }),
      ),
    ).toBe('UNSAFE_DELETE_REFUSED');
  });
});

/** Each compare of `$resolveEdges` in a statement: the edges it takes, its pattern, its type check. */
const compares = (cypher: string): string[] =>
  [
    ...cypher.matchAll(
      /UNWIND \$resolveEdges AS _e (.*?)OPTIONAL MATCH \(_n:CPG \{id: _e\.from\}\)(\S+) WHERE _n\.file = \$file AND (type\(_r\) = _e\.type)?/g,
    ),
  ].map(([, only_, pattern, type]) => [only_, pattern, type].join('; '));

describe('plan(replace-file): one statement', () => {
  it('opens with the outcome head, then the seq guard, the touched SYMBOLs and the scope delete in its own CALL (decision 200)', () => {
    // Review fix (INV-13, INV-20): the FILE and the seq are checked inside the one statement, before
    // the delete, and every later clause runs on the row the guard let through, so a missing FILE or
    // a stale seq writes nothing.
    // INV-25: the SYMBOLs the file's nodes reach are collected before the scope delete removes
    // those edges, and stay on that one row beside the delete's CALL (issue 113).
    // Decision 200: the outcome head reads the FILE first, by its key as a parameter; the chain
    // follows it whole, once, and the statement answers its one row last.
    const stmt = only(replace([]));
    const chain = `${REPLACE_GUARD} ${TOUCHED} ${SCOPE_DELETE} `;
    expect(stmt.cypher.startsWith(`${OUTCOME_READ} `)).toBe(true);
    expect(count(stmt.cypher, chain)).toBe(1);
    expect(stmt.cypher).toMatch(STATEMENT_RETURN);
    expect(stmt.params['file']).toBe('src/a.ts');
    expect(stmt.params['seq']).toBe(7);
  });

  it('delete-create: one CREATE per kind with the :CPG co-label, id from the row key (archive)', () => {
    const rows = [row('METHOD', M1, { name: 'foo' }), row('METHOD', M2, { name: 'bar' })];
    const stmt = only(replace(rows));
    expect(count(stmt.cypher, 'CREATE (n:CPG:METHOD {id: row.key}) SET n += row.props')).toBe(1);
    expect(unwindParam(stmt, 'CREATE (n:CPG:METHOD {id: row.key})')).toEqual([
      { key: M1, props: { file: 'src/a.ts', revision_id: 'r1', name: 'foo' } },
      { key: M2, props: { file: 'src/a.ts', revision_id: 'r1', name: 'bar' } },
    ]);
  });

  it('merge-on-key: MERGE on the own key, null/undefined and the key pruned (archive)', () => {
    const symbol: NodeRow = {
      label: 'SYMBOL',
      key: 'src/a.ts#alpha',
      properties: { fqn: 'src/a.ts#alpha', kind: 'function', scheme: null, manager: undefined },
    };
    const stmt = only(replace([symbol]));
    expect(stmt.cypher).toContain(
      'UNWIND $nodes0 AS row MERGE (n:SYMBOL {fqn: row.key}) SET n += row.props',
    );
    expect(stmt.params['nodes0']).toEqual([{ key: 'src/a.ts#alpha', props: { kind: 'function' } }]);
  });

  it('one node clause per label however many rows: every writable label once (archive)', () => {
    const labels = [
      'MODULE',
      'TYPE_DECL',
      'METHOD',
      'PARAM',
      'MEMBER',
      'CALL',
      'IMPORT',
      'UNKNOWN',
    ] as const;
    const rows: NodeRow[] = labels.flatMap((label) => [
      row(label, id(label, 'x')),
      row(label, id(label, 'y')),
    ]);
    rows.push(
      { label: 'SYMBOL', key: 's', properties: { fqn: 's' } },
      { label: 'TAG', key: 't', properties: { name: 't' } },
      { label: 'FILE', key: FILE, properties: { loc: 1 } },
    );
    const stmt = only(replace(rows));
    // 8 file-owned + SYMBOL + TAG; the FILE row folds into the FILE clause.
    expect(count(stmt.cypher, 'UNWIND $nodes')).toBe(10);
  });

  it('chunking the rows array is gone: above maxRowsPerStatement is CAPACITY (INV-4)', () => {
    const planner = createCypherPlanner({ maxRowsPerStatement: 2 });
    const rows = [row('METHOD', M1), row('METHOD', M2)];
    expect(planner.plan(replace(rows)).statements).toHaveLength(1);
    expect(
      codeOf(() => planner.plan(replace(rows, [edge('DECLARES', 'METHOD', M1, 'METHOD', M2)]))),
    ).toBe('CAPACITY');
  });

  it('FILE: code-owned row half, status, a version bump and the code tier record', () => {
    const fileRow: NodeRow = {
      label: 'FILE',
      key: FILE,
      properties: {
        interface_hash: 'h1',
        loc: 12,
        indexed_at: null,
        version: 1,
        status: 'indexing',
      },
    };
    const stmt = only(replace([fileRow]));
    expect(stmt.cypher).toContain(
      `${SWEEP} ${REPLACE_GUARD}${SWEPT} SET f += $fileProps, f.status = $status, `,
    );
    // C-STORE INV-30 (BMO-186): the FILE takes the op's build, set just before the version bump.
    expect(stmt.cypher).toContain(
      'f.extract_build = $build, ' +
        'f.version = coalesce(f.version, 0) + 1, f.code_seq = $seq, f.code_revision_id = $revision_id ',
    );
    expect(stmt.cypher).toMatch(STATEMENT_RETURN);
    expect(stmt.params['fileProps']).toEqual({ interface_hash: 'h1', loc: 12 });
    expect(stmt.params['status']).toBe('ready');
    expect(stmt.params['seq']).toBe(7);
    expect(stmt.params['revision_id']).toBe('r1');
    expect(stmt.params['build']).toBe(BUILD);
  });

  // Controller decisions 258, 259 (C-STORE INV-26). The store behaviour is the GraphStore contract
  // suite's (FalkorStore on the 6381 harness); these pin only what the planner decides at plan time.
  it('FILE: any other replace-file names no error_reason, even when its row does (INV-26)', () => {
    const fileRow = fileOnly({ loc: 2, status: 'stale', error_reason: 'stray' });
    const stmt = only(replace([fileRow]));
    expect([stmt.params['fileProps'], stmt.params['status'], stmt.params['error_reason']]).toEqual([
      { loc: 2 },
      'ready',
      null,
    ]);
  });

  it('FILE: an error replace-file names status error and its reason, and no row property besides (INV-26)', () => {
    const stmt = only(replace([fileOnly({ status: 'error', error_reason: 'no-tree: x' })]));
    expect([stmt.params['fileProps'], stmt.params['status'], stmt.params['error_reason']]).toEqual([
      {},
      'error',
      'no-tree: x',
    ]);
    const bare = only(replace([fileOnly({ status: 'error' })]));
    expect([bare.params['status'], bare.params['error_reason']]).toEqual(['error', null]);
  });

  // L5f (decision 328b; R6): the FILE's syntax_error follows the write, and revision-unchanged reads
  // it. Expected strings from the L5f spec.
  const SYNTAX_ERROR_SAME =
    '(f.syntax_error = $syntax_error OR (f.syntax_error IS NULL AND $syntax_error IS NULL))';

  it('FILE: the SET writes f.syntax_error = $syntax_error, the row string or null (L5f)', () => {
    const damaged = only(replace([fileOnly({ loc: 2, syntax_error: '3:4 error' })]));
    const clean = only(replace([fileOnly({ loc: 2 })]));
    for (const stmt of [damaged, clean]) {
      expect(stmt.cypher).toMatch(/SET f \+= \$fileProps, [^]*f\.syntax_error = \$syntax_error/);
    }
    expect([damaged.params['syntax_error'], clean.params['syntax_error']]).toEqual([
      '3:4 error',
      null,
    ]);
  });

  it('FILE: an error replace-file binds syntax_error null and its SET nulls f.syntax_error (L5f)', () => {
    const stmt = only(replace([fileOnly({ status: 'error', error_reason: 'no-tree: x' })]));
    expect(stmt.params['syntax_error']).toBeNull();
    // A guard: the error path nulls every FILE code-owned property, which now covers syntax_error.
    expect(stmt.cypher).toContain('f.syntax_error = null, ');
    // C-STORE INV-30 (BMO-186): but an error replace-file sets extract_build to its build too.
    expect(stmt.cypher).toContain(
      'f.extract_build = $build, f.version = coalesce(f.version, 0) + 1, ',
    );
    expect(stmt.params['build']).toBe(BUILD);
  });

  // Loop 13 decision 630: `+=` leaves a property its map does not hold, so a FILE that no longer has a list
  // keeps the old one unless the statement removes it.
  it('FILE: a row with unextracted sets it, one without removes it, and so does an error', () => {
    const partial = only(replace([fileOnly({ loc: 2, unextracted: ['bases', 'calls'] })]));
    expect(partial.params['fileProps']).toEqual({ loc: 2, unextracted: ['bases', 'calls'] });
    expect(partial.cypher).not.toContain('f.unextracted = null');
    const whole = only(replace([fileOnly({ loc: 2 })]));
    const failed = only(replace([fileOnly({ status: 'error', error_reason: 'no-tree: x' })]));
    for (const stmt of [whole, failed]) {
      expect(stmt.cypher).toMatch(/SET f \+= \$fileProps, [^]*f\.unextracted = null, /);
    }
  });

  it('revision-unchanged also compares syntax_error, in the plan and in planFileOutcome (L5f)', () => {
    const op = replace([fileOnly({ loc: 2, syntax_error: '1:0 missing-token' })]);
    const stmt = only(op);
    const outcome = planFileOutcome(op, 5);
    for (const cypher of [stmt.cypher, outcome.cypher]) {
      const cand = cypher.slice(0, cypher.indexOf('AS _cand'));
      expect(cand).toContain(`AND ${SYNTAX_ERROR_SAME} `);
    }
    expect([stmt.params['syntax_error'], outcome.params['syntax_error']]).toEqual([
      '1:0 missing-token',
      '1:0 missing-token',
    ]);
    const errorOp = replace([fileOnly({ status: 'error' })]);
    expect(planFileOutcome(errorOp, 5).params['syntax_error']).toBeNull();
    expect(planFileOutcome(replace([fileOnly({ loc: 2 })]), 5).params['syntax_error']).toBeNull();
  });

  // BMO-186 (C-STORE INV-30): the outcome head compares the stored build with $build. A FILE with
  // none never matches: no IS NULL or coalesce form may let an absent build equal an absent one.
  it('revision-unchanged also needs f.extract_build = $build, in the plan and in planFileOutcome (INV-30)', () => {
    const op = replace([fileOnly({ loc: 2 })]);
    const stmt = only(op);
    const outcome = planFileOutcome(op, 5);
    for (const cypher of [stmt.cypher, outcome.cypher]) {
      const cand = cypher.slice(0, cypher.indexOf('AS _cand'));
      expect(cand).toContain('AND f.extract_build = $build ');
      expect(cand).not.toMatch(/extract_build IS NULL|coalesce\(f\.extract_build/);
    }
    expect([stmt.params['build'], outcome.params['build']]).toEqual([BUILD, BUILD]);
    const errorOp = replace([fileOnly({ status: 'error' })]);
    expect([only(errorOp).params['build'], planFileOutcome(errorOp, 5).params['build']]).toEqual([
      BUILD,
      BUILD,
    ]);
  });

  it('a replace-file whose build is not a non-empty string is WRITE_SHAPE_VIOLATION at plan time; planFileOutcome binds null for it (INV-30)', () => {
    const planner = createCypherPlanner();
    // Round two (review A4): a ready op and an INV-26 error op alike.
    const forged: unknown[] = [
      replace([fileOnly({ loc: 2 })]),
      replace([fileOnly({ status: 'error', error_reason: 'x' })]),
    ].flatMap((op) => {
      const { build: _build, ...noBuild } = op;
      return [
        noBuild,
        { ...op, build: '' },
        { ...op, build: null },
        { ...op, build: 7 },
        { ...op, build: [BUILD] },
      ];
    });
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input
    expect(forged.map((bad) => codeOf(() => planner.plan(bad as WriteOp)))).toEqual(
      Array.from({ length: 10 }, () => 'WRITE_SHAPE_VIOLATION'),
    );
    for (const bad of forged) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input
      expect(planFileOutcome(bad as ReplaceFileOp, 5).params['build']).toBeNull();
    }
  });

  // Issue 113: once per resolve edge the compare reads the edges of its source, and a big file's MODULE has one
  // per declaration. Above 1,000 edges it runs once per resolve type the op has, its pattern naming that type
  // alone. A small file has one compare for all: each more costs every unchanged file of a project.
  it('revision-unchanged compares the resolve edges of a big op type by type, and of any other at once, in the plan and in planFileOutcome', () => {
    const call = id('CALL', 'c');
    const method = id('METHOD', 'm');
    const withEdges = (total: number) =>
      replace(
        [row('CALL', call), row('METHOD', method, { name: 'm' }), symbol('p.f')],
        [
          ...Array.from({ length: total - 2 }, (_, line) =>
            edge('REFERENCES', 'METHOD', method, 'SYMBOL', 'p.f', { line, column: 0 }),
          ),
          edge('CALLS', 'CALL', call, 'SYMBOL', 'p.f'),
          edge('DEFINES', 'METHOD', method, 'SYMBOL', 'p.f'),
        ],
      );
    for (const { cypher } of [only(withEdges(1000)), planFileOutcome(withEdges(1000), 5)]) {
      expect(compares(cypher)).toEqual(['; -[_r]->(_m); type(_r) = _e.type']);
    }
    for (const { cypher } of [only(withEdges(1001)), planFileOutcome(withEdges(1001), 5)]) {
      expect(compares(cypher)).toEqual([
        "WITH _e WHERE _e.type = 'CALLS' ; -[_r:CALLS]->(_m); ",
        "WITH _e WHERE _e.type = 'REFERENCES' ; -[_r:REFERENCES]->(_m); ",
      ]);
    }
  });

  it('an error replace-file with another row, an edge or another FILE property is WRITE_SHAPE_VIOLATION at plan time (INV-26)', () => {
    const planner = createCypherPlanner();
    const err = fileOnly({ status: 'error', error_reason: 'x' });
    expect([
      codeOf(() => planner.plan(replace([err, row('METHOD', M1)]))),
      codeOf(() => planner.plan(replace([row('METHOD', M1), err]))),
      codeOf(() =>
        planner.plan(replace([err], [edge('ALIAS_OF', 'SYMBOL', 's1', 'SYMBOL', 's2')])),
      ),
      codeOf(() => planner.plan(replace([fileOnly({ status: 'error', loc: 1 })]))),
      codeOf(() => planner.plan(replace([fileOnly({ status: 'error', error_reason: 7 })]))),
      // Round two (review B): an identity row is a row too.
      codeOf(() =>
        planner.plan(replace([err, { label: 'SYMBOL', key: 's', properties: { fqn: 's' } }])),
      ),
    ]).toEqual([
      'WRITE_SHAPE_VIOLATION',
      'WRITE_SHAPE_VIOLATION',
      'WRITE_SHAPE_VIOLATION',
      'WRITE_SHAPE_VIOLATION',
      'WRITE_SHAPE_VIOLATION',
      'WRITE_SHAPE_VIOLATION',
    ]);
  });

  it('INV-25: the sweep follows every write clause; its symbols are the SYMBOL rows in row order', () => {
    const stmt = only(
      replace(
        [
          { label: 'SYMBOL', key: 'a#z', properties: { fqn: 'a#z' } },
          row('METHOD', M1),
          { label: 'SYMBOL', key: 'a#b', properties: { fqn: 'a#b' } },
        ],
        [edge('DEFINES', 'METHOD', M1, 'SYMBOL', 'a#b')],
      ),
    );
    const sweepAt = stmt.cypher.indexOf(SWEEP);
    expect(count(stmt.cypher, SWEEP)).toBe(1);
    // The delete, two node clauses and one edge clause, each in its CALL.
    expect(count(stmt.cypher, '} WITH f, _touched ')).toBe(4);
    expect(stmt.cypher.lastIndexOf('SET n += row.props')).toBeLessThan(sweepAt);
    expect(stmt.cypher.lastIndexOf('SET r += row.props')).toBeLessThan(sweepAt);
    expect(stmt.params['symbols']).toEqual(['a#z', 'a#b']);
  });

  // Issue 113: carried on every row, the list made a replace cost rows x touched symbols (a 160,789
  // row file 30.4 s and 5.7 GB, against 1.8 s and 0.8 GB with the clauses in their CALLs).
  it('no clause that yields a row per node or edge carries the touched symbols (issue 113)', () => {
    const { cypher } = only(
      replace(
        [
          { label: 'SYMBOL', key: 'a#b', properties: { fqn: 'a#b' } },
          row('MODULE', id('MODULE', 'm')),
        ],
        [
          edge('DEFINES', 'MODULE', id('MODULE', 'm'), 'SYMBOL', 'a#b'),
          edge('SOURCE_FILE', 'MODULE', id('MODULE', 'm'), 'FILE', FILE),
        ],
      ),
    );
    const chain = [
      `${TOUCHED} ${SCOPE_DELETE}`,
      inCall('UNWIND $nodes0 AS row MERGE (n:SYMBOL {fqn: row.key}) SET n += row.props', 'nodes0'),
      inCall(
        'UNWIND $nodes1 AS row CREATE (n:CPG:MODULE {id: row.key}) SET n += row.props',
        'nodes1',
      ),
      inCall(
        'UNWIND $edges0 AS row OPTIONAL MATCH (s:CPG {id: row.from}) WITH s, row ' +
          'OPTIONAL MATCH (t:SYMBOL {fqn: row.to}) MERGE (s)-[r:DEFINES]->(t) SET r += row.props',
        'edges0',
      ),
      inCall(
        'UNWIND $edges1 AS row OPTIONAL MATCH (s:CPG {id: row.from}) WITH s, row ' +
          'OPTIONAL MATCH (t:FILE {path: row.to}) MERGE (s)-[r:SOURCE_FILE]->(t) SET r += row.props',
        'edges1',
      ),
      SWEEP,
    ].join(' ');
    expect(cypher).toContain(chain);
  });
});

describe('plan(replace-file): edges', () => {
  const base = [
    row('MODULE', id('MODULE', '$root')),
    row('METHOD', id('METHOD', 'f')),
    row('PARAM', id('PARAM', 'p')),
    row('MEMBER', id('MEMBER', 'x')),
  ];

  it('collapses DEFINES from several :CPG labels into one clause (archive)', () => {
    const stmt = only(
      replace(base, [
        edge('DEFINES', 'MODULE', id('MODULE', '$root'), 'SYMBOL', 'a#x'),
        edge('DEFINES', 'METHOD', id('METHOD', 'f'), 'SYMBOL', 'a#f'),
        edge('DEFINES', 'PARAM', id('PARAM', 'p'), 'SYMBOL', 'a#f.p'),
      ]),
    );
    expect(count(stmt.cypher, '[r:DEFINES]')).toBe(1);
    expect(unwindParam(stmt, 'OPTIONAL MATCH (s:CPG {id: row.from})')).toEqual([
      { from: id('MODULE', '$root'), to: 'a#x', props: {} },
      { from: id('METHOD', 'f'), to: 'a#f', props: {} },
      { from: id('PARAM', 'p'), to: 'a#f.p', props: {} },
    ]);
  });

  it('matches endpoints on the indexed key behind a WITH barrier, never a bare kind label (archive)', () => {
    const stmt = only(
      replace(base, [edge('DEFINES', 'METHOD', id('METHOD', 'f'), 'SYMBOL', 'a#f')]),
    );
    // OPTIONAL MATCH: a missing endpoint fails the MERGE (and the statement) instead of dropping
    // the row (review fix, INV-24: MemoryStore rejects a dangling edge).
    expect(stmt.cypher).toContain(
      'OPTIONAL MATCH (s:CPG {id: row.from}) WITH s, row OPTIONAL MATCH (t:SYMBOL {fqn: row.to}) ' +
        'MERGE (s)-[r:DEFINES]->(t) SET r += row.props',
    );
    expect(stmt.cypher).not.toMatch(/MATCH \(\w+:METHOD/);
  });

  it('splits an edge type whose rows resolve to different endpoint shapes (TAGGED_BY, archive)', () => {
    const stmt = only(
      replace(
        [...base, { label: 'TAG', key: 'needs_triage', properties: { name: 'needs_triage' } }],
        [
          edge('TAGGED_BY', 'SYMBOL', 'a#alpha', 'TAG', 'needs_triage'),
          edge('TAGGED_BY', 'MEMBER', id('MEMBER', 'x'), 'TAG', 'needs_triage'),
        ],
      ),
    );
    expect(count(stmt.cypher, '[r:TAGGED_BY]')).toBe(2);
    expect(stmt.cypher).toContain(
      'MATCH (s:SYMBOL {fqn: row.from}) WITH s, row OPTIONAL MATCH (t:TAG {name: row.to})',
    );
    expect(stmt.cypher).toContain(
      'MATCH (s:CPG {id: row.from}) WITH s, row OPTIONAL MATCH (t:TAG {name: row.to})',
    );
  });

  it('every edge MERGEs and merges properties (as MemoryStore merges an edge row), pruned', () => {
    const stmt = only(
      replace(base, [
        edge('ALIAS_OF', 'SYMBOL', 'a#alpha', 'SYMBOL', 'a#canonical'),
        edge('SOURCE_FILE', 'MODULE', id('MODULE', '$root'), 'FILE', FILE, { gone: null }),
      ]),
    );
    expect(stmt.cypher).toContain('MERGE (s)-[r:ALIAS_OF]->(t) SET r += row.props');
    expect(stmt.cypher).toContain(
      'MATCH (s:CPG {id: row.from}) WITH s, row OPTIONAL MATCH (t:FILE {path: row.to}) MERGE (s)-[r:SOURCE_FILE]->(t)',
    );
    expect(
      unwindParam(stmt, 'OPTIONAL MATCH (s:CPG {id: row.from}) WITH s, row OPTIONAL MATCH (t:FILE'),
    ).toEqual([{ from: id('MODULE', '$root'), to: 'src/a.ts', props: {} }]);
    expect(stmt.cypher).not.toContain('CREATE (s)');
  });
});

describe('plan(replace-file): rejections', () => {
  const method = row('METHOD', M1);
  const cases: readonly (readonly [string, WriteOp, StoreErrorCode])[] = [
    [
      'an overlay label (COMMUNITY, archive: overlay-job)',
      replace([{ label: 'COMMUNITY', key: 'c', properties: {} }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'an undeclared label (archive)',
      replace([{ label: illTyped<NodeRow['label']>('BOGUS'), key: 'k', properties: {} }]),
      'STRUCTURAL_TOKEN_REJECTED',
    ],
    [
      'HAS_ENTRY in a replace (archive: move-rename-only)',
      replace([method], [edge('HAS_ENTRY', 'DIRECTORY', 'src', 'FILE', FILE)]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'an undeclared edge type (archive)',
      replace(
        [method],
        [edge(illTyped<EdgeRow['type']>('BOGUS_EDGE'), 'METHOD', M1, 'SYMBOL', 's')],
      ),
      'STRUCTURAL_TOKEN_REJECTED',
    ],
    [
      'an edge row missing its endpoint key (archive)',
      replace([method], [edge('DEFINES', 'METHOD', illTyped<string>(undefined), 'SYMBOL', 's')]),
      'WRITE_SHAPE_VIOLATION',
    ],
    [
      'an undeclared endpoint label for the type',
      replace([method], [edge('DECLARES', 'METHOD', M1, 'SYMBOL', 's')]),
      'WRITE_SHAPE_VIOLATION',
    ],
    [
      'a file-owned row of another file (key)',
      replace([row('METHOD', id('METHOD', 'f', OTHER))]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'a file-owned row of another file (file property)',
      replace([{ ...method, properties: { file: OTHER } }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'a FILE row naming another file',
      replace([{ label: 'FILE', key: OTHER, properties: {} }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'a FILE row naming a filesystem-owned property',
      replace([{ label: 'FILE', key: FILE, properties: { content_hash: 'x' } }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'a DIRECTORY row',
      replace([{ label: 'DIRECTORY', key: 'src', properties: { path: 'src' } }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      'a META_DATA row',
      replace([{ label: 'META_DATA', key: 'm', properties: {} }]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      "an edge to another file's node (L-03)",
      replace([method], [edge('DECLARES', 'METHOD', M1, 'METHOD', id('METHOD', 'g', OTHER))]),
      'OWNERSHIP_VIOLATION',
    ],
    [
      "an edge to another file's FILE",
      replace(
        [row('MODULE', id('MODULE', '$root'))],
        [edge('SOURCE_FILE', 'MODULE', id('MODULE', '$root'), 'FILE', OTHER)],
      ),
      'OWNERSHIP_VIOLATION',
    ],
    ['a duplicate row', replace([method, method]), 'WRITE_SHAPE_VIOLATION'],
    [
      'an identity row whose key property differs',
      replace([{ label: 'SYMBOL', key: 'a', properties: { fqn: 'b' } }]),
      'WRITE_SHAPE_VIOLATION',
    ],
    [
      'the root as file',
      {
        kind: 'replace-file',
        file: wp('.'),
        seq: 1,
        revision_id: 'r',
        build: BUILD,
        nodes: [],
        edges: [],
      },
      'WRITE_SHAPE_VIOLATION',
    ],
    [
      'a negative seq',
      {
        kind: 'replace-file',
        file: FILE,
        seq: -1,
        revision_id: 'r',
        build: BUILD,
        nodes: [],
        edges: [],
      },
      'WRITE_SHAPE_VIOLATION',
    ],
    [
      'no revision_id',
      {
        kind: 'replace-file',
        file: FILE,
        seq: 1,
        revision_id: illTyped<string>(undefined),
        build: BUILD,
        nodes: [],
        edges: [],
      },
      'WRITE_SHAPE_VIOLATION',
    ],
  ];
  for (const [name, op, code] of cases) {
    it(`${name} -> ${code}`, () => {
      expect(codeOf(() => createCypherPlanner().plan(op))).toBe(code);
    });
  }
});

describe('plan(delete-file)', () => {
  it('one statement: seq guard, scope delete in its own CALL, sweep, guard again, then the code tier record on the FILE when there is one', () => {
    // The guard UNWINDs a [1]-or-[] list (a `WITH f WHERE f IS NULL OR ...` after the OPTIONAL
    // MATCH did not stop the delete on falkordb v4.20.4), and the FILE's SET runs through FOREACH
    // (SET on a null f is an error there, not a no-op). Both checked live on cpg-test.
    // INV-25: the touched SYMBOLs before the scope delete, the sweep (no SYMBOL rows) after it.
    // Decision 200: the outcome head first, the chain whole after it, the one row last.
    const guard = deleteGuard;
    const stmt = only({ kind: 'delete-file', file: FILE, seq: 9 });
    const chain =
      `${guard('')} ${TOUCHED} ${SCOPE_DELETE} ${SWEEP} ` +
      `${guard(SWEPT)} FOREACH (x IN CASE WHEN f IS NULL THEN [] ELSE [f] END | ` +
      'SET x.code_seq = $seq, x.code_revision_id = null) ';
    expect(stmt.cypher.startsWith(`${OUTCOME_READ} `)).toBe(true);
    expect(count(stmt.cypher, chain)).toBe(1);
    expect(stmt.cypher.indexOf(chain)).toBeGreaterThan(0);
    expect(stmt.cypher).toMatch(STATEMENT_RETURN);
    expect(stmt.params).toEqual({ file: 'src/a.ts', symbols: [], packages: [], seq: 9 });
  });

  it('rejects the root and a non-integer seq', () => {
    const planner = createCypherPlanner();
    expect(codeOf(() => planner.plan({ kind: 'delete-file', file: wp('.'), seq: 1 }))).toBe(
      'WRITE_SHAPE_VIOLATION',
    );
    expect(codeOf(() => planner.plan({ kind: 'delete-file', file: FILE, seq: 1.5 }))).toBe(
      'WRITE_SHAPE_VIOLATION',
    );
  });
});

// Controller decision 200 (sprint 83): what the outcome head compares, bound as parameters. The
// resolve output is decisions 138 and 148's (05-contracts.yaml C-STORE amended_by): CALLS, IMPORTS
// and INHERITS_FROM rows merged per (source, type, target) with null-pruned properties, a later
// row's value winning; the carrier of each file-owned row by key, null-pruned, a row holding none
// left out. Whether the head compares them right is the cpg-test suites' (both stores, live).
const symbol = (fqn: string, extra: Record<string, unknown> = {}): NodeRow => ({
  label: 'SYMBOL',
  key: fqn,
  properties: { fqn, ...extra },
});
/** One entry of the resolveEdges parameter, its target a SYMBOL (keyed by fqn). */
const resolveEdge = (
  i: number,
  from: string,
  type: string,
  key: string,
  props: Record<string, unknown>,
): Record<string, unknown> => ({ i, from, type, label: 'SYMBOL', key, keyProp: 'fqn', props });

describe('the outcome inputs: plan(replace-file) and planFileOutcome (decision 200)', () => {
  const C1 = id('CALL', 'c1');
  const C2 = id('CALL', 'c2');
  const I1 = id('IMPORT', 'i1');
  const T1 = id('TYPE_DECL', 'T');
  const M = id('METHOD', 'm');
  const nodes: readonly NodeRow[] = [
    row('CALL', C1, { resolution_status: 'unresolved', resolution_reason: null }),
    row('IMPORT', I1, { resolution_status: ['', 'unresolved'], target_module: null }),
    row('METHOD', M, { name: 'm' }),
    // An identity row is never file-owned: its carrier-named property is no carrier.
    symbol('p.f', { resolution_status: 'resolved' }),
    row('TYPE_DECL', T1),
    row('CALL', C2, { resolution_reason: 'no-definition' }),
    symbol('p.g'),
    symbol('p.B'),
  ];
  const edges: readonly EdgeRow[] = [
    edge('CALLS', 'CALL', C1, 'SYMBOL', 'p.f', { status: 'resolved', confidence: 0.2 }),
    edge('DECLARES', 'METHOD', M, 'IMPORT', I1),
    edge('IMPORTS', 'IMPORT', I1, 'SYMBOL', 'p.g', { status: 'resolved' }),
    // Merged onto the first: a later value over an earlier one, a null over nothing.
    edge('CALLS', 'CALL', C1, 'SYMBOL', 'p.f', { reason: 'x', status: null, confidence: 0.9 }),
    edge('INHERITS_FROM', 'TYPE_DECL', T1, 'SYMBOL', 'p.B', { relation: 'extends' }),
    edge('CALLS', 'CALL', C2, 'SYMBOL', 'p.f'),
  ];
  const RESOLVE_EDGES = [
    resolveEdge(0, C1, 'CALLS', 'p.f', { status: 'resolved', confidence: 0.9, reason: 'x' }),
    resolveEdge(1, I1, 'IMPORTS', 'p.g', { status: 'resolved' }),
    resolveEdge(2, T1, 'INHERITS_FROM', 'p.B', { relation: 'extends' }),
    resolveEdge(3, C2, 'CALLS', 'p.f', {}),
  ];
  const CARRIERS = [
    { id: C1, resolution_status: 'unresolved' },
    { id: I1, resolution_status: ['', 'unresolved'] },
    { id: C2, resolution_reason: 'no-definition' },
  ];
  const op = replace(nodes, edges);

  it('plan(replace-file) binds revision_id, resolveEdges and carriers beside file and seq', () => {
    const { params } = only(op);
    // C-STORE INV-30 (BMO-186): and the op's build.
    expect([params['file'], params['seq'], params['revision_id'], params['build']]).toEqual([
      'src/a.ts',
      7,
      'r1',
      BUILD,
    ]);
    expect(params['resolveEdges']).toStrictEqual(RESOLVE_EDGES);
    expect(params['carriers']).toStrictEqual(CARRIERS);
  });

  // Loop 13 decision 596: REFERENCES is too, and two uses of one function are told apart by place.
  it('REFERENCES is resolve output: each use bound in resolveEdges, and counted by the head', () => {
    const used = (line: number, column: number) =>
      edge('REFERENCES', 'METHOD', M, 'SYMBOL', 'p.f', { line, column, status: 'resolved' });
    const using = replace(
      [row('METHOD', M, { name: 'm' }), symbol('p.f')],
      [used(3, 4), used(3, 12), used(9, 4)],
    );
    const { cypher, params } = planFileOutcome(using, 1);
    expect(params['resolveEdges']).toStrictEqual(
      [
        { line: 3, column: 4 },
        { line: 3, column: 12 },
        { line: 9, column: 4 },
      ].map((at, i) => resolveEdge(i, M, 'REFERENCES', 'p.f', { ...at, status: 'resolved' })),
    );
    expect(cypher).toMatch(/WHERE type\(_r\) IN \[[^\]]*'REFERENCES'[^\]]*\]/);
  });

  // Round two (review): LOADS is a resolve edge on both sides of decision 138's comparison (C-STORE,
  // as BMO-204 amends it): the op's LOADS row is bound in resolveEdges with no properties, and the
  // head's stored-side count reads LOADS among the resolve edge types.
  it('LOADS is resolve output: bound in resolveEdges, and among the stored types the head counts (BMO-204)', () => {
    const LOADER = id('IMPORT', 'loader');
    const loading = replace(
      [row('IMPORT', LOADER), symbol('`b.py`/')],
      [edge('LOADS', 'IMPORT', LOADER, 'SYMBOL', '`b.py`/')],
    );
    const { cypher, params } = planFileOutcome(loading, 1);
    expect(params['resolveEdges']).toStrictEqual([resolveEdge(0, LOADER, 'LOADS', '`b.py`/', {})]);
    expect(cypher).toMatch(/WHERE type\(_r\) IN \[[^\]]*'LOADS'[^\]]*\]/);
  });

  // Sprint 89c (controller decisions 272, 273): IMPORT.target_symbol and a TYPE_DECL's four base
  // lists are carrier properties too, bound beside the three of decision 148, null-pruned alike.
  it('plan(replace-file) binds target_symbol and the base lists as carriers (decisions 272, 273)', () => {
    const bases = {
      base_resolution_status: ['resolved', 'unresolved'],
      base_resolution_reason: ['', 'no-definition'],
      base_target_symbol: ['p.B', ''],
      base_target_module: ['', 'src/b.ts'],
    };
    const carrying = replace(
      [
        row('IMPORT', I1, { target_symbol: ['p.g', ''], target_module: null }),
        row('TYPE_DECL', T1, bases),
        row('METHOD', M, { name: 'm' }),
        symbol('p.B', { base_target_symbol: ['x'] }),
      ],
      [],
    );
    expect(only(carrying).params['carriers']).toStrictEqual([
      { id: I1, target_symbol: ['p.g', ''] },
      { id: T1, ...bases },
    ]);
  });

  // Round two (decision 259): revision-unchanged also reads the status and error_reason the write
  // would leave (C-STORE INV-26), so the outcome binds them: 'ready' and null for a non-error op.
  it('planFileOutcome binds those same values, the status and error_reason, and no others, with its timeout, readOnly false', () => {
    expect(planFileOutcome(op, 1234)).toStrictEqual({
      cypher: expect.any(String),
      params: {
        file: 'src/a.ts',
        seq: 7,
        revision_id: 'r1',
        resolveEdges: RESOLVE_EDGES,
        carriers: CARRIERS,
        status: 'ready',
        error_reason: null,
        // L5f (R6): the op's FILE row has no syntax_error.
        syntax_error: null,
        // C-STORE INV-30 (BMO-186): the op's build.
        build: BUILD,
      },
      timeoutMs: 1234,
      readOnly: false,
    });
    const errorOp = replace([fileOnly({ status: 'error', error_reason: 'no-tree: x' })]);
    expect(planFileOutcome(errorOp, 5).params).toMatchObject({
      status: 'error',
      error_reason: 'no-tree: x',
    });
    expect(planFileOutcome({ kind: 'delete-file', file: FILE, seq: 9 }, 55)).toStrictEqual({
      cypher: expect.any(String),
      params: { file: 'src/a.ts', seq: 9 },
      timeoutMs: 55,
      readOnly: false,
    });
  });

  it("planFileOutcome reads an op the planner refuses: repeated rows, the later one winning; each target keyed by its label's key property, a label outside the schema keying nothing", () => {
    const refused = replace(
      [
        row('CALL', C1, { resolution_status: 'unresolved' }),
        row('CALL', C2),
        row('CALL', C1, { resolution_reason: 'no-definition' }),
      ],
      [
        edge('CALLS', 'CALL', C1, 'SYMBOL', 'p.f', { status: 'resolved', confidence: undefined }),
        edge('CALLS', 'CALL', C1, illTyped('NOPE'), 'p.f'),
        // Targets the schema forbids here, each keyed by its label's own key property.
        edge('IMPORTS', 'IMPORT', I1, 'FILE', 'src/b.ts'),
        edge('IMPORTS', 'IMPORT', I1, 'TAG', 't'),
        edge('INHERITS_FROM', 'TYPE_DECL', T1, 'TYPE_DECL', T1),
        edge('CALLS', 'CALL', C2, 'META_DATA', 'm'),
      ],
    );
    expect(codeOf(() => createCypherPlanner().plan(refused))).not.toBe('no throw');
    const { params } = planFileOutcome(refused, 1);
    expect(params['carriers']).toStrictEqual([{ id: C1, resolution_reason: 'no-definition' }]);
    expect(params['resolveEdges']).toStrictEqual([
      resolveEdge(0, C1, 'CALLS', 'p.f', { status: 'resolved' }),
      { i: 1, from: C1, type: 'CALLS', label: 'NOPE', key: 'p.f', keyProp: null, props: {} },
      {
        i: 2,
        from: I1,
        type: 'IMPORTS',
        label: 'FILE',
        key: 'src/b.ts',
        keyProp: 'path',
        props: {},
      },
      { i: 3, from: I1, type: 'IMPORTS', label: 'TAG', key: 't', keyProp: 'name', props: {} },
      {
        i: 4,
        from: T1,
        type: 'INHERITS_FROM',
        label: 'TYPE_DECL',
        key: T1,
        keyProp: 'id',
        props: {},
      },
      // META_DATA has no key property (a singleton): it keys nothing.
      { i: 5, from: C2, type: 'CALLS', label: 'META_DATA', key: 'm', keyProp: null, props: {} },
    ]);
  });

  it("planFileOutcome is plan()'s outcome head, answering outcome, storedSeq and written; no DELETE, no value of the op (INV-6, INV-9)", () => {
    const hostile = "x') DETACH DELETE n RETURN 1 //";
    // C-STORE INV-30 (BMO-186): the op's build is a value of the op too.
    const hostileOp: ReplaceFileOp = {
      ...replace(
        [row('CALL', C1, { resolution_reason: hostile }), symbol(hostile)],
        [edge('CALLS', 'CALL', C1, 'SYMBOL', hostile, { reason: hostile })],
      ),
      build: hostile,
    };
    const del: DeleteFileOp = { kind: 'delete-file', file: FILE, seq: 9 };
    for (const fileOp of [op, hostileOp, del]) {
      const { cypher } = planFileOutcome(fileOp, 1);
      expect(cypher.startsWith(`${OUTCOME_READ} `)).toBe(true);
      expect(cypher).toMatch(OUTCOME_RETURN);
      expect(cypher).not.toMatch(/DELETE/);
      expect(cypher).not.toContain(hostile);
      // Sprint 89e (INV-28): the head, then the advance (revision-unchanged wrote code_seq).
      const tail = ` ${OUTCOME_ADVANCE} RETURN outcome, _cur AS storedSeq, 0 AS written`;
      expect(cypher.endsWith(tail)).toBe(true);
      const head = cypher.slice(0, cypher.length - tail.length);
      // The planned statement opens with the same head, so the two answer alike, and ends in its
      // own advance (an applied write, or revision-unchanged) before its one RETURN.
      const planned = only(fileOp).cypher;
      expect(planned.startsWith(`${head} `)).toBe(true);
      expect(
        planned.endsWith(
          ` ${STATEMENT_ADVANCE} RETURN outcome, _cur AS storedSeq, written, removedSymbolIds, ` +
            'removedPackageIds, sweepScaffoldNodes, sweepScaffoldEdges',
        ),
      ).toBe(true);
    }
  });
});

function dir(path: string, extra: Record<string, unknown> = {}): NodeRow {
  return {
    label: 'DIRECTORY',
    key: path,
    properties: { path, name: path.split('/').at(-1), ...extra },
  };
}
function fsFile(path: string): NodeRow {
  return {
    label: 'FILE',
    key: path,
    properties: { path, name: path.split('/').at(-1), content_hash: 'abc' },
  };
}
function fsOp(parts: Partial<Extract<WriteOp, { kind: 'merge-filesystem' }>>): WriteOp {
  return {
    kind: 'merge-filesystem',
    directories: [],
    files: [],
    links: [],
    moves: [],
    removals: [],
    ...parts,
  };
}

/** A chunked removal statement's text and params (decision 178). */
const removing = (paths: readonly string[]): unknown[] => [
  `${ENTRIES} ${removedRows(false)}`,
  { paths },
];
/** An add-only FILE statement for these basenames (fsFile rows). */
const fileStatement = (names: readonly string[]): unknown[] => [
  `UNWIND $rows AS row MERGE (n:FILE {path: row.key}) SET n += row.props ${CHUNK_ADVANCE}`,
  { rows: names.map((name) => ({ key: name, props: { name, content_hash: 'abc' } })) },
];

/** A HAS_ENTRY group's edgeClause inside a composed removals statement: it carries `removed`. */
function composedLink(to: string): string {
  return (
    'OPTIONAL MATCH (s:DIRECTORY {path: row.from}) WITH removed, s, row ' +
    `OPTIONAL MATCH (t:${to} {path: row.to}) MERGE (s)-[r:HAS_ENTRY]->(t) SET r += row.props`
  );
}

describe('plan(merge-filesystem)', () => {
  it('MERGEs directories then files on path, then HAS_ENTRY links; never CREATE (archive)', () => {
    const plan = createCypherPlanner().plan(
      fsOp({
        directories: [dir('.'), dir('src', { status: null })],
        files: [fsFile('src/a.ts')],
        links: [
          edge('HAS_ENTRY', 'DIRECTORY', '.', 'DIRECTORY', 'src'),
          edge('HAS_ENTRY', 'DIRECTORY', 'src', 'FILE', 'src/a.ts'),
        ],
      }),
    );
    expect(plan.destructive).toBeUndefined();
    expect(plan.statements.map((s) => s.cypher)).toEqual([
      `UNWIND $rows AS row MERGE (n:DIRECTORY {path: row.key}) SET n += row.props ${CHUNK_ADVANCE}`,
      `UNWIND $rows AS row MERGE (n:FILE {path: row.key}) SET n += row.props ${CHUNK_ADVANCE}`,
      'UNWIND $rows AS row OPTIONAL MATCH (s:DIRECTORY {path: row.from}) WITH s, row ' +
        'OPTIONAL MATCH (t:DIRECTORY {path: row.to}) MERGE (s)-[r:HAS_ENTRY]->(t) SET r += row.props ' +
        CHUNK_ADVANCE,
      'UNWIND $rows AS row OPTIONAL MATCH (s:DIRECTORY {path: row.from}) WITH s, row ' +
        'OPTIONAL MATCH (t:FILE {path: row.to}) MERGE (s)-[r:HAS_ENTRY]->(t) SET r += row.props ' +
        CHUNK_ADVANCE,
    ]);
    expect(plan.statements[0]?.params).toEqual({
      rows: [
        { key: '.', props: { name: '.' } },
        { key: 'src', props: { name: 'src' } },
      ],
    });
    expect(plan.statements[2]?.params).toEqual({ rows: [{ from: '.', to: 'src', props: {} }] });
    expect(plan.statements.some((s) => s.cypher.includes('CREATE'))).toBe(false);
  });

  it('chunks at filesystemChunkRows (archive: batchSize)', () => {
    const files = ['f0', 'f1', 'f2', 'f3', 'f4'].map((f) => fsFile(`${f}.ts`));
    const plan = createCypherPlanner({ filesystemChunkRows: 2 }).plan(fsOp({ files }));
    expect(
      plan.statements.map((s) => {
        const rows = s.params['rows'];
        return Array.isArray(rows) ? rows.length : -1;
      }),
    ).toEqual([2, 2, 1]);
  });

  it('an empty op plans no statement', () => {
    expect(createCypherPlanner().plan(fsOp({})).statements).toEqual([]);
  });

  it("removing the root '.' is UNSAFE_DELETE_REFUSED", () => {
    expect(codeOf(() => createCypherPlanner().plan(fsOp({ removals: [wp('.')] })))).toBe(
      'UNSAFE_DELETE_REFUSED',
    );
  });

  it('a removal path that is no WorkspacePath, or the root among others, is UNSAFE_DELETE_REFUSED', () => {
    const planner = createCypherPlanner();
    for (const removals of [['src', '.'], ['src/'], ['/etc'], ['a/../b.ts']]) {
      const op = fsOp({ removals: illTyped<WorkspacePath[]>(removals), files: [fsFile('a.ts')] });
      expect(codeOf(() => planner.plan(op))).toBe('UNSAFE_DELETE_REFUSED');
    }
  });

  it('moves stay a SEAT that throws not yet implemented (U5.1.1), removals or not', () => {
    const planner = createCypherPlanner();
    const moves = [{ from: wp('a.ts'), to: wp('lib/a.ts'), kind: 'file' as const }];
    expect(() => planner.plan(fsOp({ moves }))).toThrow(/not yet implemented \(U5\.1\.1\)/);
    expect(() => planner.plan(fsOp({ moves, removals: [wp('src')] }))).toThrow(
      /not yet implemented \(U5\.1\.1\)/,
    );
  });

  // Post (sabotage): links are adds too. A composed statement whose only adds are links advances
  // whatever its removal removed (INV-28), or a new HAS_ENTRY beside a removal of nothing is missed.
  it('with removals and only links to add: the composed statement advances unconditionally', () => {
    const plan = createCypherPlanner({ timeoutMs: 999 }).plan(
      fsOp({
        removals: [wp('gone.ts')],
        links: [edge('HAS_ENTRY', 'DIRECTORY', 'lib', 'FILE', 'lib/a.ts')],
      }),
    );
    expect(plan.statements).toHaveLength(1);
    expect(plan.statements[0]?.cypher).toBe(
      `${ENTRIES} UNWIND $links0 AS row ${composedLink('FILE')} WITH removed, count(*) AS _links0 ` +
        removedRows(true),
    );
  });

  it('with removals that fit one chunk: ONE statement, the entries scope, every add, a row per path (decision 178)', () => {
    const removals = [wp('src/old.ts'), wp('lib')];
    const plan = createCypherPlanner({ timeoutMs: 999 }).plan(
      fsOp({
        removals,
        directories: [dir('lib'), dir('lib/x', { status: null })],
        files: [fsFile('lib/x/a.ts')],
        links: [
          edge('HAS_ENTRY', 'DIRECTORY', '.', 'DIRECTORY', 'lib'),
          edge('HAS_ENTRY', 'DIRECTORY', 'lib/x', 'FILE', 'lib/x/a.ts'),
          edge('HAS_ENTRY', 'DIRECTORY', 'lib', 'DIRECTORY', 'lib/x', { note: null }),
        ],
      }),
    );
    expect(plan.destructive).toEqual({ kind: 'entries', paths: ['src/old.ts', 'lib'] });
    const link = composedLink;
    expect(plan.statements).toEqual([
      {
        cypher:
          `${ENTRIES} ` +
          'UNWIND $directories AS row MERGE (n:DIRECTORY {path: row.key}) SET n += row.props ' +
          'WITH removed, count(*) AS _directories ' +
          'UNWIND $files AS row MERGE (n:FILE {path: row.key}) SET n += row.props ' +
          'WITH removed, count(*) AS _files ' +
          `UNWIND $links0 AS row ${link('DIRECTORY')} WITH removed, count(*) AS _links0 ` +
          `UNWIND $links1 AS row ${link('FILE')} WITH removed, count(*) AS _links1 ` +
          removedRows(true),
        params: {
          paths: ['src/old.ts', 'lib'],
          directories: [
            { key: 'lib', props: { name: 'lib' } },
            { key: 'lib/x', props: { name: 'x' } },
          ],
          files: [{ key: 'lib/x/a.ts', props: { name: 'a.ts', content_hash: 'abc' } }],
          links0: [
            { from: '.', to: 'lib', props: {} },
            { from: 'lib', to: 'lib/x', props: {} },
          ],
          links1: [{ from: 'lib/x', to: 'lib/x/a.ts', props: {} }],
        },
        timeoutMs: 999,
        readOnly: false,
      },
    ]);
  });

  it('with removals: an empty add list plans no clause for it', () => {
    const planner = createCypherPlanner();
    const removalsOnly = planner.plan(fsOp({ removals: [wp('a.ts')] }));
    expect(removalsOnly.statements.map((s) => [s.cypher, s.params])).toEqual([
      [`${ENTRIES} ${removedRows(false)}`, { paths: ['a.ts'] }],
    ]);
    const withFile = planner.plan(fsOp({ removals: [wp('a.ts')], files: [fsFile('b.ts')] }));
    expect(withFile.statements.map((s) => [s.cypher, s.params])).toEqual([
      [
        `${ENTRIES} UNWIND $files AS row MERGE (n:FILE {path: row.key}) SET n += row.props ` +
          `WITH removed, count(*) AS _files ${removedRows(true)}`,
        { paths: ['a.ts'], files: [{ key: 'b.ts', props: { name: 'b.ts', content_hash: 'abc' } }] },
      ],
    ]);
  });

  it('above filesystemChunkRows: the removal paths in chunks first, each whole, then the adds as without removals', () => {
    // Round two (review): every row kind counts toward the limit, and the adds chunk as well.
    const removals = ['r0.ts', 'r1', 'r2.ts'].map(wp);
    const files = ['f0.ts', 'f1.ts', 'f2.ts'].map((f) => fsFile(f));
    const op = fsOp({
      removals,
      directories: [dir('d')],
      files,
      links: [edge('HAS_ENTRY', 'DIRECTORY', 'd', 'FILE', 'f0.ts')],
    });
    const dirStatement = [
      `UNWIND $rows AS row MERGE (n:DIRECTORY {path: row.key}) SET n += row.props ${CHUNK_ADVANCE}`,
      { rows: [{ key: 'd', props: { name: 'd' } }] },
    ];
    const linkStatement = [
      'UNWIND $rows AS row OPTIONAL MATCH (s:DIRECTORY {path: row.from}) WITH s, row ' +
        'OPTIONAL MATCH (t:FILE {path: row.to}) MERGE (s)-[r:HAS_ENTRY]->(t) SET r += row.props ' +
        CHUNK_ADVANCE,
      { rows: [{ from: 'd', to: 'f0.ts', props: {} }] },
    ];
    const shape = (chunk: number): unknown[] =>
      createCypherPlanner({ filesystemChunkRows: chunk })
        .plan(op)
        .statements.map((s) => [s.cypher, s.params]);
    // Eight rows (three removals, a DIRECTORY, three FILEs, a link): eight fit in one statement,
    // seven do not.
    expect(shape(8)).toHaveLength(1);
    expect(shape(7)).toEqual([
      removing(['r0.ts', 'r1', 'r2.ts']),
      dirStatement,
      fileStatement(['f0.ts', 'f1.ts', 'f2.ts']),
      linkStatement,
    ]);
    expect(shape(2)).toEqual([
      removing(['r0.ts', 'r1']),
      removing(['r2.ts']),
      dirStatement,
      fileStatement(['f0.ts', 'f1.ts']),
      fileStatement(['f2.ts']),
      linkStatement,
    ]);
    const chunked = createCypherPlanner({ filesystemChunkRows: 2 }).plan(op);
    expect(chunked.destructive).toEqual({ kind: 'entries', paths: ['r0.ts', 'r1', 'r2.ts'] });
  });

  it('rejects a mislabelled or mis-keyed row and a non-HAS_ENTRY link, with removals or not', () => {
    const planner = createCypherPlanner();
    // Round two (review): the removals path validates the adds too.
    for (const removals of [[], [wp('x.ts')]]) {
      expect(codeOf(() => planner.plan(fsOp({ removals, directories: [fsFile('a.ts')] })))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      const misKeyed: NodeRow = { label: 'FILE', key: 'a.ts', properties: { path: 'b.ts' } };
      expect(codeOf(() => planner.plan(fsOp({ removals, files: [misKeyed] })))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      const sourceFile = edge('SOURCE_FILE', 'MODULE', 'm', 'FILE', 'a.ts');
      expect(codeOf(() => planner.plan(fsOp({ removals, links: [sourceFile] })))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
    }
  });
});

describe('plan(merge-singleton)', () => {
  it('one MERGE on META_DATA with the metadata pruned', () => {
    const stmt = only({
      kind: 'merge-singleton',
      metadata: { schema_version: 3, engine_version: null, overlays: ['x'] },
    });
    // Sprint 89e (INV-28): the same statement advances write_seq.
    expect(stmt.cypher).toBe(
      'MERGE (m:META_DATA) SET m += $metadata, m.write_seq = coalesce(m.write_seq, 0) + 1',
    );
    expect(stmt.params).toEqual({ metadata: { schema_version: 3, overlays: ['x'] } });
  });

  // Sprint 15D: it never creates the singleton, and says whether it found it.
  it('with createdAt: one MATCH on it in the place of the MERGE, which returns a row', () => {
    const stmt = only({
      kind: 'merge-singleton',
      metadata: { unfinished: false },
      createdAt: "t' OR 1",
    });
    expect(stmt.cypher).toMatch(
      /^MATCH \(m:META_DATA \{created_at: \$createdAt\}\) SET .* RETURN /,
    );
    expect(stmt.cypher).not.toContain('MERGE');
    expect(occurrences(stmt.cypher, 'm.write_seq = coalesce(m.write_seq, 0) + 1')).toBe(1);
    expect(stmt.params).toEqual({ metadata: { unfinished: false }, createdAt: "t' OR 1" });
  });

  it('a write_seq key is WRITE_SHAPE_VIOLATION, whatever its value: no caller sets or rewinds the counter (INV-28)', () => {
    for (const value of [0, -1, 7, null, 'x']) {
      const op: WriteOp = { kind: 'merge-singleton', metadata: { overlays: [], write_seq: value } };
      expect(codeOf(() => createCypherPlanner().plan(op))).toBe('WRITE_SHAPE_VIOLATION');
    }
  });

  it('a non-object metadata is WRITE_SHAPE_VIOLATION', () => {
    const op = illTyped<WriteOp>({ kind: 'merge-singleton', metadata: null });
    expect(codeOf(() => createCypherPlanner().plan(op))).toBe('WRITE_SHAPE_VIOLATION');
  });
});

describe('createCypherPlanner', () => {
  it('planOverlay is a SEAT until U10', () => {
    expect(() => createCypherPlanner().planOverlay({ job: 'j', nodes: [], edges: [] })).toThrow(
      /not yet implemented \(U10\)/,
    );
  });

  it('timeoutMs reaches every statement; default 30000', () => {
    const planner = createCypherPlanner({ timeoutMs: 1234 });
    expect(only(replace([]), planner).timeoutMs).toBe(1234);
    expect(planner.planScopeDelete({ kind: 'file', file: FILE }).timeoutMs).toBe(1234);
    expect(only(replace([])).timeoutMs).toBe(30000);
  });

  it('a non-positive or non-integer option is a RangeError', () => {
    expect(() => createCypherPlanner({ timeoutMs: 0 })).toThrow(RangeError);
    expect(() => createCypherPlanner({ maxRowsPerStatement: -1 })).toThrow(RangeError);
    expect(() => createCypherPlanner({ filesystemChunkRows: 1.5 })).toThrow(RangeError);
  });

  it('an unknown op kind is WRITE_SHAPE_VIOLATION', () => {
    const op = illTyped<WriteOp>({ kind: 'drop-everything' });
    expect(codeOf(() => createCypherPlanner().plan(op))).toBe('WRITE_SHAPE_VIOLATION');
  });
});

// Sprint 89e (C-STORE INV-28, controller decision 285): a statement shape that forgot the advance
// would write without moving write_seq. Every statement plan() and planFileOutcome emit, for every
// write op kind, advances it exactly once, inside itself (never a statement of its own).
/** How often `part` occurs in `text`. */
const occurrences = (text: string, part: string): number => text.split(part).length - 1;

describe('META_DATA.write_seq: every planned statement advances it, once (INV-28)', () => {
  const C1 = id('CALL', 'c1');
  const ops: readonly [string, WriteOp][] = [
    ['replace-file', replace([row('CALL', C1)])],
    ['delete-file', { kind: 'delete-file', file: FILE, seq: 3 }],
    ['merge-filesystem adds', fsOp({ directories: [dir('src')], files: [fsFile('src/a.ts')] })],
    ['merge-filesystem removals', fsOp({ removals: [wp('src/old.ts')] })],
    [
      'merge-filesystem removals and adds',
      fsOp({ removals: [wp('src/old.ts')], files: [fsFile('src/b.ts')] }),
    ],
    [
      'mark-stale',
      { kind: 'mark-stale', seq: 4, files: [{ file: FILE, stale_reason: 'cascade-budget' }] },
    ],
  ];
  for (const [name, op] of ops) {
    it(`${name}: each statement carries one advance`, () => {
      const plan = createCypherPlanner({ filesystemChunkRows: 1 }).plan(op);
      expect(plan.statements.length).toBeGreaterThan(0);
      for (const stmt of plan.statements) expect(occurrences(stmt.cypher, ADVANCE_SET)).toBe(1);
    });
  }

  it('merge-filesystem in chunks: every chunk statement, removals, nodes and links, advances', () => {
    const plan = createCypherPlanner({ filesystemChunkRows: 1 }).plan(
      fsOp({
        removals: [wp('x.ts'), wp('y.ts')],
        directories: [dir('src'), dir('lib')],
        files: [fsFile('src/a.ts'), fsFile('lib/b.ts')],
        links: [
          edge('HAS_ENTRY', 'DIRECTORY', 'src', 'FILE', 'src/a.ts'),
          edge('HAS_ENTRY', 'DIRECTORY', 'lib', 'FILE', 'lib/b.ts'),
        ],
      }),
    );
    expect(plan.statements).toHaveLength(8);
    for (const stmt of plan.statements) expect(occurrences(stmt.cypher, ADVANCE_SET)).toBe(1);
  });

  it('mark-stale advances only when it marked a FILE, after counting them', () => {
    const stmt = only({
      kind: 'mark-stale',
      seq: 4,
      files: [{ file: FILE, stale_reason: 'cascade-budget' }],
    });
    expect(
      stmt.cypher.endsWith(`WITH count(f) AS marked ${advance('marked > 0')} RETURN marked`),
    ).toBe(true);
  });

  it('planFileOutcome, for a replace-file and a delete-file, carries one advance', () => {
    for (const op of [
      replace([row('CALL', C1)]),
      { kind: 'delete-file', file: FILE, seq: 3 } satisfies WriteOp,
    ] as const) {
      expect(occurrences(planFileOutcome(op, 1).cypher, ADVANCE_SET)).toBe(1);
    }
  });

  it('merge-singleton advances in its own SET', () => {
    const stmt = only({ kind: 'merge-singleton', metadata: { overlays: [] } });
    expect(occurrences(stmt.cypher, 'm.write_seq = coalesce(m.write_seq, 0) + 1')).toBe(1);
  });
});
