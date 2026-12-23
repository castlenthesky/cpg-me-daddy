// path_between's `at` (sprint 93c, controller decision 304 Q1 and Q7; C-MCP I-33; path.ts A0 to A6)
// over a hand-built payload and a real temp workspace. The payload mirrors the shapes the probe found
// in a real index (node_modules/.ctl/93c/probe.txt): a tier METHOD whose IF spans its block, a nested
// def with no tier inside a tier METHOD, a decorated METHOD whose range starts at the decorator, a
// class method, two statements on one line and a statement over two lines. Every expected value is
// read off the payload by A0 to A6 and R0 to R6, never from running code. Each FILE's revision_id is
// the sha256 of the bytes the test writes (04-schema), unless a case makes the disk differ.

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import {
  PATH_INVALID,
  PATH_NOTES,
  PATH_VERDICTS,
  noCodeAt,
  noStatementAt,
  pathBetween,
  pathBetweenDescription,
  reachUnreadable,
} from './path';
import type { PathArgs } from './path';

type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];

const TEXT = 'def f(a, b):\n    x = a + 1\n# the rest of the file the ranges below describe\n';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const REV = sha(TEXT);

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cpg-mcp-at-'));
  await writeFile(join(root, 'f.py'), TEXT);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const n = (id: string, type: string, range: string, extra: Record<string, unknown> = {}): Node => ({
  id,
  type,
  data: { file: 'f.py', range, revision_id: REV, status: 'ready', ...extra },
});
const e = (source: string, type: string, target: string, data?: Record<string, unknown>): Edge =>
  data === undefined ? { source, target, type } : { source, target, type, data };
const rd = (source: string, target: string, variable: string): Edge =>
  e(source, 'REACHING_DEF', target, { variable });
const contains = (method: string, ids: readonly string[]): Edge[] =>
  ids.map((id) => e(method, 'CONTAINS', id));

// f (1-8, tier): x = a + 1 (2); if b (3, spans 3-6); y = x * 2 (4); else: (5); y = 0 (6);
// print(y) (7, a STATEMENT and its CALL); return y (8).
// g (10-14, tier): its def inner statement (11-13) and return inner(n) (14); inner (11-13) has no tier.
// t (24-25, tier): a = 1; b = 2 on line 25, two statements.
// m (27-34, tier, decorated: its range starts at the decorator on 27, def on 28): total = (p + over
// 29-30; for (31, spans 31-33); a comment (32); total += i (33); return total (34).
// class C (36-39): meth (38-39, tier): return q (39).
// Each METHOD and TYPE_DECL has the name_range a real index writes (the probe's), so its header is the
// rows from its start to its name's row (A2).
const NODES: Node[] = [
  {
    id: 'file:f.py',
    type: 'FILE',
    data: { path: 'f.py', language: 'python', revision_id: REV, status: 'ready', version: 1 },
  },
  n('mod', 'MODULE', '1:0-50:0', { name: 'f' }),
  n('m:f', 'METHOD', '1:0-8:12', { name: 'f', name_range: '1:4-1:5' }),
  n('p:a', 'PARAM', '1:6-1:7', { name: 'a' }),
  n('p:b', 'PARAM', '1:9-1:10', { name: 'b' }),
  n('st:f0', 'STATEMENT', '2:4-2:13'),
  // A1: a range that does not parse whole is never located (a naive split would read row 2).
  n('st:bad', 'STATEMENT', '2:4-x'),
  n('cs:f0', 'CONTROL_STRUCTURE', '3:4-6:13'),
  n('st:f1', 'STATEMENT', '4:8-4:17'),
  n('st:f2', 'STATEMENT', '6:8-6:13'),
  n('st:f3', 'STATEMENT', '7:4-7:12'),
  n('c:print', 'CALL', '7:4-7:12', { callee_name: 'print', kind: 'call' }),
  n('ret:f0', 'RETURN', '8:4-8:12'),
  n('m:g', 'METHOD', '10:0-14:19', { name: 'g', name_range: '10:4-10:5' }),
  n('p:n', 'PARAM', '10:6-10:7', { name: 'n' }),
  n('st:g0', 'STATEMENT', '11:4-13:16'),
  n('ret:g0', 'RETURN', '14:4-14:19'),
  n('m:inner', 'METHOD', '11:4-13:16', { name: 'inner', name_range: '11:8-11:13' }),
  n('p:k', 'PARAM', '11:14-11:15', { name: 'k' }),
  n('m:t', 'METHOD', '24:0-25:20', { name: 't', name_range: '24:4-24:5' }),
  // The later column has the smaller id, and comes first in the payload (A4's order is by start).
  n('st:t1', 'STATEMENT', '25:11-25:16'),
  n('st:t9', 'STATEMENT', '25:4-25:9'),
  n('m:m', 'METHOD', '27:0-34:16', { name: 'm', name_range: '28:4-28:5' }),
  n('st:m0', 'STATEMENT', '29:4-30:15'),
  n('cs:m0', 'CONTROL_STRUCTURE', '31:4-33:18'),
  n('st:m1', 'STATEMENT', '33:8-33:18'),
  n('ret:m0', 'RETURN', '34:4-34:16'),
  n('td:C', 'TYPE_DECL', '36:0-39:16', { name: 'C', name_range: '36:6-36:7' }),
  n('m:meth', 'METHOD', '38:4-39:16', { name: 'meth', name_range: '38:8-38:12' }),
  n('ret:meth', 'RETURN', '39:8-39:16'),
  // u (41-44, tier): w = (1, over 42-43, then ; v = 2 starting on 43; return w (44), where u's
  // METHOD_RETURN also has a range.
  n('m:u', 'METHOD', '41:0-44:12', { name: 'u', name_range: '41:4-41:5' }),
  n('st:u0', 'STATEMENT', '42:4-43:9'),
  n('st:u1', 'STATEMENT', '43:11-43:16'),
  n('ret:u', 'RETURN', '44:4-44:12'),
  n('mr:u', 'METHOD_RETURN', '44:4-44:12'),
];
const EDGES: Edge[] = [
  ...contains('m:f', ['st:f0', 'st:bad', 'cs:f0', 'st:f1', 'st:f2', 'st:f3', 'ret:f0']),
  ...contains('m:g', ['st:g0', 'ret:g0']),
  ...contains('m:t', ['st:t1', 'st:t9']),
  ...contains('m:m', ['st:m0', 'cs:m0', 'st:m1', 'ret:m0']),
  ...contains('m:meth', ['ret:meth']),
  ...contains('m:u', ['st:u0', 'st:u1', 'ret:u', 'mr:u']),
  e('m:f', 'HAS_PARAM', 'p:a'),
  e('m:f', 'HAS_PARAM', 'p:b'),
  e('m:g', 'HAS_PARAM', 'p:n'),
  e('m:inner', 'HAS_PARAM', 'p:k'),
  e('m:g', 'DECLARES', 'm:inner'),
  e('c:print', 'IN_SCOPE', 'm:f'),
  e('st:f3', 'HAS_CALL', 'c:print'),
  rd('p:a', 'st:f0', 'a'),
  rd('p:b', 'cs:f0', 'b'),
  rd('st:f0', 'st:f1', 'x'),
  rd('st:f1', 'st:f3', 'y'),
  rd('st:f2', 'st:f3', 'y'),
  rd('st:f1', 'ret:f0', 'y'),
  rd('st:f2', 'ret:f0', 'y'),
  rd('st:f1', 'c:print', 'y'),
  rd('st:f2', 'c:print', 'y'),
  e('cs:f0', 'CDG', 'st:f1'),
  e('cs:f0', 'CDG', 'st:f2'),
  rd('st:g0', 'ret:g0', 'inner'),
  rd('p:n', 'ret:g0', 'n'),
];
const GRAPH: GraphPayload = { seq: 1, nodes: NODES, edges: EDGES };

function sourceOf(p: GraphPayload): GraphSource {
  return {
    status: () => ({
      state: 'ready',
      root,
      store: 'memory',
      engine: null,
      configFile: null,
      warnings: [],
      generation: 1,
      updatedAt: 1,
      error: null,
    }),
    read: () => Promise.resolve(p),
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
}
/** A source whose read fails the test: the A0 and R0 checks come before any read. */
const unread = (): GraphSource => ({
  ...sourceOf(GRAPH),
  read: () => Promise.reject(new Error('read before the argument checks')),
});
const at = (args: PathArgs, p: GraphPayload = GRAPH): Promise<Envelope> =>
  pathBetween(sourceOf(p), args);
const line = (l: number, column?: number): PathArgs['at'] =>
  column === undefined ? { file: 'f.py', line: l } : { file: 'f.py', line: l, column };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resultOf(envelope: Envelope): Record<string, unknown> {
  const r = envelope.result;
  if (!isRecord(r)) throw new Error(`no result: ${JSON.stringify(envelope)}`);
  return r;
}
function rowsOf(envelope: Envelope): Record<string, unknown>[] {
  const rows = resultOf(envelope)['rows'];
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('rows is not a list');
  return rows;
}
const idsOf = (envelope: Envelope): unknown[] => rowsOf(envelope).map((r) => r['id']);
const fromOf = (envelope: Envelope): unknown => {
  const from = resultOf(envelope)['from'];
  return isRecord(from) ? from['id'] : from;
};
/** Each row's [id, via's variables]. */
const variablesOf = (envelope: Envelope): unknown[][] =>
  rowsOf(envelope).map((r) => [r['id'], isRecord(r['via']) ? r['via']['variables'] : undefined]);
const invalid = (message: string): Envelope => ({
  status: 'ready',
  partial: true,
  stale_nodes: [],
  truncated: false,
  cursor: null,
  result: null,
  error: { code: 'invalid-arguments', message },
});
const NO_FRONTIER = { total: 0, kinds: [] };
const SEARCHED_NONE = { visited: 0, depth: 0, cut: 'none' };
const noTier = (scope: string): Record<string, unknown> => ({
  mode: 'reach',
  from: null,
  complete: false,
  verdict: PATH_VERDICTS.noTier,
  total: 0,
  offset: 0,
  rows: [],
  frontier: { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: [scope] }] },
  searched: SEARCHED_NONE,
});

describe('path_between at: arguments (A0)', () => {
  it('from and at together, neither, or at with to, are invalid-arguments, and nothing is read', async () => {
    const s = unread();
    expect(await pathBetween(s, { from: 'st:f0', at: line(2) })).toStrictEqual(
      invalid(PATH_INVALID.fromOrAt),
    );
    expect(await pathBetween(s, { layers: ['dfg'] })).toStrictEqual(invalid(PATH_INVALID.fromOrAt));
    expect(await pathBetween(s, { at: line(2), to: 'st:f1' })).toStrictEqual(
      invalid(PATH_INVALID.atWithTo),
    );
  });

  it("then step 0's and R0's checks apply to at as to from, and nothing is read", async () => {
    const s = unread();
    expect(await pathBetween(s, { at: line(2), layers: ['cfg'] })).toStrictEqual(
      invalid(PATH_INVALID.cfgInReach),
    );
    expect(await pathBetween(s, { at: line(2), layers: ['dfg'], paths: 2 })).toStrictEqual(
      invalid(PATH_INVALID.pathsInReach),
    );
  });

  it('a file outside the workspace is invalid-path before any read', async () => {
    const s = sourceOf(GRAPH);
    const refused = await pathBetween(
      { ...s, read: () => Promise.reject(new Error('read')) },
      { at: { file: '../x.py', line: 1 } },
    );
    expect(refused).toStrictEqual({
      ...invalid(''),
      error: { code: 'invalid-path', message: 'not a path inside the workspace: ../x.py' },
    });
  });

  it('the file is the workspace path, however it is written', async () => {
    for (const file of ['./f.py', `${root}/f.py`, 'x/../f.py']) {
      const env = await at({ at: { file, line: 3 }, layers: ['cdg'], max_depth: 1 });
      expect(fromOf(env)).toBe('cs:f0');
      expect(resultOf(env)['located']).toMatchObject({ file: 'f.py', freshness: 'fresh' });
    }
    expect(await at({ at: { file: './f.py', line: 32 }, layers: ['dfg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 32, undefined)),
    );
    expect(await at({ at: { file: './z.py', line: 1 }, layers: ['dfg'] })).toStrictEqual(
      invalid(noCodeAt('z.py', 1)),
    );
  });

  it('a line no declaration spans, or a file the graph does not hold, names the line', async () => {
    // mod's range 1:0-50:0 spans row 50 by A1 (startRow <= L <= endRow); 60 is past it.
    expect(await at({ at: line(60), layers: ['dfg'] })).toStrictEqual(
      invalid(noCodeAt('f.py', 60)),
    );
    expect(await at({ at: { file: 'z.py', line: 1 }, layers: ['dfg'] })).toStrictEqual(
      invalid(noCodeAt('z.py', 1)),
    );
  });
});

describe('path_between at: the four flow questions (A4, A6, R0)', () => {
  it('what reaches this use: print(y) on 7, dfg forward, is both definitions of y', async () => {
    const env = await at({ at: line(7), layers: ['dfg'], direction: 'forward', max_depth: 1 });
    expect(fromOf(env)).toBe('st:f3');
    expect(variablesOf(env)).toStrictEqual([
      ['st:f1', ['y']],
      ['st:f2', ['y']],
    ]);
    expect(resultOf(env)).toMatchObject({
      located: {
        file: 'f.py',
        line: 7,
        column: null,
        scope: 'm:f',
        freshness: 'fresh',
        candidates: [],
      },
      // st:f1 at max_depth has a step to st:f0, which the search did not visit (R1).
      frontier: { total: 1, kinds: [{ kind: 'depth-limit', count: 1, sample: ['st:f1'] }] },
      complete: false,
    });
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(false);
  });

  it('what this definition reaches: x = a + 1 on 2, dfg backward', async () => {
    const env = await at({ at: line(2), layers: ['dfg'], max_depth: 1 });
    expect(fromOf(env)).toBe('st:f0');
    expect(variablesOf(env)).toStrictEqual([['st:f1', ['x']]]);
  });

  it('what this statement controls: if b on 3, cdg backward, is complete', async () => {
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 });
    expect(fromOf(env)).toBe('cs:f0');
    expect(idsOf(env)).toStrictEqual(['st:f1', 'st:f2']);
    expect(resultOf(env)).toMatchObject({
      complete: true,
      verdict: PATH_VERDICTS.reachComplete,
      frontier: NO_FRONTIER,
    });
    expect(variablesOf(env)).toStrictEqual([
      ['st:f1', null],
      ['st:f2', null],
    ]);
  });

  it('what controls this statement: y = x * 2 on 4, cdg forward, is the if', async () => {
    const env = await at({ at: line(4), layers: ['cdg'], direction: 'forward' });
    expect(idsOf(env)).toStrictEqual(['cs:f0']);
    expect(resultOf(env)['complete']).toBe(true);
  });

  it('a statement written over two lines is located from its second line', async () => {
    const env = await at({ at: line(30), layers: ['dfg'] });
    expect(fromOf(env)).toBe('st:m0');
    expect(resultOf(env)['located']).toMatchObject({ scope: 'm:m', candidates: [] });
  });
});

describe('path_between at: scopes with no statement tier (A2, A3)', () => {
  it('a line inside a nested def with no tier is no-statement-tier, never the enclosing def statement', async () => {
    for (const direction of ['forward', 'backward'] as const) {
      const env = await at({ at: line(12), layers: ['dfg'], direction });
      expect(resultOf(env)).toMatchObject(noTier('m:inner'));
      expect(resultOf(env)['located']).toMatchObject({ scope: 'm:inner', candidates: [] });
    }
  });

  it("a def line belongs to the code around it: the nested def on 11 is g's def statement", async () => {
    const env = await at({ at: line(11), layers: ['dfg'] });
    expect(fromOf(env)).toBe('st:g0');
    expect(resultOf(env)['located']).toMatchObject({ scope: 'm:g' });
    expect(variablesOf(env)).toStrictEqual([['ret:g0', ['inner']]]);
  });

  it('a top-level def line, a decorator line and a method line in a class are module or class body', async () => {
    expect(resultOf(await at({ at: line(1), layers: ['dfg'] }))).toMatchObject(noTier('mod'));
    expect(resultOf(await at({ at: line(27), layers: ['cdg'] }))).toMatchObject(noTier('mod'));
    expect(resultOf(await at({ at: line(38), layers: ['dfg'] }))).toMatchObject(noTier('td:C'));
  });

  it("a decorated def's own line, after its decorator, and a class line are the code around them too", async () => {
    // m's range starts at its decorator (27) and its name is on 28: rows 27 and 28 are its header.
    expect(resultOf(await at({ at: line(28), layers: ['dfg'] }))).toMatchObject(noTier('mod'));
    expect(resultOf(await at({ at: line(36), layers: ['dfg'] }))).toMatchObject(noTier('mod'));
    // The row after the header is m's own.
    const body = await at({ at: line(29), layers: ['dfg'] });
    expect(fromOf(body)).toBe('st:m0');
    expect(resultOf(body)['located']).toMatchObject({ scope: 'm:m' });
  });

  it('a MODULE or TYPE_DECL holding CONTAINS edges is still no tier: only a METHOD has one (A3)', async () => {
    // Post-implementation (sabotage survivor #21): a module-level statement on 20, and one in C's
    // body on 37, each CONTAINed by its MODULE or TYPE_DECL.
    const held: GraphPayload = {
      seq: 1,
      nodes: [
        ...NODES,
        n('st:top', 'STATEMENT', '20:0-20:5'),
        n('st:cls', 'STATEMENT', '37:4-37:9'),
      ],
      edges: [...EDGES, e('mod', 'CONTAINS', 'st:top'), e('td:C', 'CONTAINS', 'st:cls')],
    };
    expect(resultOf(await at({ at: line(20), layers: ['dfg'] }, held))).toMatchObject(
      noTier('mod'),
    );
    expect(resultOf(await at({ at: line(37), layers: ['dfg'] }, held))).toMatchObject(
      noTier('td:C'),
    );
  });

  it('the method under that line has its own tier: its return on 39 is located', async () => {
    const env = await at({ at: line(39), layers: ['dfg'] });
    expect(fromOf(env)).toBe('ret:meth');
    expect(resultOf(env)['located']).toMatchObject({ scope: 'm:meth' });
  });
});

describe('path_between at: candidates (A4, A5)', () => {
  it('a blank, comment or block line in a tier function is invalid-arguments naming the line', async () => {
    // 5 is the else: line inside the if, whose CONTROL_STRUCTURE spans 3 to 6; 32 a comment in the
    // for, which spans 31 to 33.
    expect(await at({ at: line(5), layers: ['cdg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 5, undefined)),
    );
    expect(await at({ at: line(32), layers: ['dfg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 32, undefined)),
    );
  });

  it('a statement starting on a line wins over one spanning it, and only tier kinds are candidates', async () => {
    // 43: st:u1 starts there while st:u0 (42-43) spans it; 44: ret:u, and mr:u is no candidate.
    const second = await at({ at: line(43), layers: ['dfg'] });
    expect(fromOf(second)).toBe('st:u1');
    expect(resultOf(second)['located']).toMatchObject({ scope: 'm:u', candidates: [] });
    expect(fromOf(await at({ at: line(42), layers: ['dfg'] }))).toBe('st:u0');
    expect(fromOf(await at({ at: line(44), layers: ['dfg'] }))).toBe('ret:u');
    // 2: st:bad's range does not parse, so st:f0 is the only statement there (A1).
    expect(fromOf(await at({ at: line(2), layers: ['dfg'] }))).toBe('st:f0');
  });

  it('two statements on one line answer with both and no search', async () => {
    const env = await at({ at: line(25), layers: ['dfg'] });
    expect(resultOf(env)).toMatchObject({
      from: null,
      complete: false,
      verdict: PATH_VERDICTS.severalAtLine,
      rows: [],
      total: 0,
      frontier: NO_FRONTIER,
      searched: SEARCHED_NONE,
      located: {
        scope: 'm:t',
        candidates: [
          { id: 'st:t9', label: 'STATEMENT', range: '25:4-25:9', method: 'm:t' },
          { id: 'st:t1', label: 'STATEMENT', range: '25:11-25:16', method: 'm:t' },
        ],
      },
    });
  });

  it('a column picks one of them; a column between them names the line and column', async () => {
    const env = await at({ at: line(25, 12), layers: ['dfg'] });
    expect(fromOf(env)).toBe('st:t1');
    expect(resultOf(env)['located']).toMatchObject({ column: 12, candidates: [] });
    // Column 5 is position 4, st:t9's first; column 10 is position 9, st:t9's exclusive end.
    expect(fromOf(await at({ at: line(25, 5), layers: ['dfg'] }))).toBe('st:t9');
    expect(await at({ at: line(25, 10), layers: ['dfg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 25, 10)),
    );
  });
});

describe('path_between at: the file on disk and the FILE (A6, Q7)', () => {
  // The graph is consistent with itself (every node's revision_id is its FILE's), but not with the
  // disk: the FILE's revision is not the sha256 of what the test wrote.
  const OTHER = sha('another text');
  const moved: GraphPayload = {
    seq: 1,
    nodes: NODES.map((node) => ({ ...node, data: { ...node.data, revision_id: OTHER } })),
    edges: EDGES,
  };

  it('a located statement in a changed file is a stale node, and the answer never complete', async () => {
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 }, moved);
    expect(env.partial).toBe(true);
    expect(env.stale_nodes).toStrictEqual(['cs:f0']);
    expect(idsOf(env)).toStrictEqual(['st:f1', 'st:f2']);
    expect(resultOf(env)).toMatchObject({
      complete: false,
      // I2 (Q4): a file changed on disk is stale, the first cause here.
      verdict: PATH_VERDICTS.reachStale,
      located: { freshness: 'changed' },
    });
  });

  it("the located node comes before R6's stale rows; a frontier keeps its verdict", async () => {
    // st:f1 is not ready, so it is a stale row of its own (step 8's rule).
    const worse: GraphPayload = {
      ...moved,
      nodes: moved.nodes.map((node) =>
        node.id === 'st:f1' ? { ...node, data: { ...node.data, status: 'error' } } : node,
      ),
    };
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 }, worse);
    expect(env.stale_nodes).toStrictEqual(['cs:f0', 'st:f1']);
    const use = await at(
      { at: line(7), layers: ['dfg'], direction: 'forward', max_depth: 1 },
      moved,
    );
    expect(use.stale_nodes).toStrictEqual(['st:f3']);
    expect(resultOf(use)).toMatchObject({
      complete: false,
      verdict: PATH_VERDICTS.reachLowerBound,
      frontier: { total: 1 },
    });
  });

  it('each candidate, or the scope with no tier, is a stale node there', async () => {
    const several = await at({ at: line(25), layers: ['dfg'] }, moved);
    expect(several.stale_nodes).toStrictEqual(['st:t9', 'st:t1']);
    const none = await at({ at: line(12), layers: ['dfg'] }, moved);
    expect(none.stale_nodes).toStrictEqual(['m:inner']);
    expect(none.partial).toBe(true);
  });

  it('a fresh file whose FILE is not ready makes the located node stale and carries not_ready', async () => {
    const broken: GraphPayload = {
      seq: 1,
      nodes: NODES.map((node) =>
        node.type === 'FILE' ? { ...node, data: { ...node.data, status: 'error' } } : node,
      ),
      edges: EDGES,
    };
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 }, broken);
    expect(env.stale_nodes).toStrictEqual(['cs:f0']);
    expect(env.partial).toBe(true);
    expect(env.not_ready?.code_files).toBe(1);
    expect(resultOf(env)).toMatchObject({
      complete: false,
      // I2 (Q4): the not-ready Python FILE is unreadable, which comes before stale.
      verdict: reachUnreadable(1),
      located: { freshness: 'fresh' },
    });
    const several = await at({ at: line(25), layers: ['dfg'] }, broken);
    expect(several.stale_nodes).toStrictEqual(['st:t9', 'st:t1']);
    expect(several.not_ready?.code_files).toBe(1);
    const none = await at({ at: line(12), layers: ['dfg'] }, broken);
    expect(none.stale_nodes).toStrictEqual(['m:inner']);
    expect(none.not_ready?.code_files).toBe(1);
  });
});

// L5f (owner decision 328: damage is never silent; controller decision 328b; R9): a FILE holding a
// syntax_error is not ready whatever its status, so Q7 marks the at answer as it does for an error FILE.
describe('path_between at: a ready FILE with a syntax_error (L5f, Q7)', () => {
  it('makes the located node stale, the search incomplete, and carries not_ready', async () => {
    const damaged: GraphPayload = {
      seq: 1,
      nodes: NODES.map((node) =>
        node.type === 'FILE'
          ? { ...node, data: { ...node.data, status: 'ready', syntax_error: '9:4 missing-token' } }
          : node,
      ),
      edges: EDGES,
    };
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 }, damaged);
    expect(env.stale_nodes).toStrictEqual(['cs:f0']);
    expect(env.partial).toBe(true);
    expect(env.not_ready?.code_files).toBe(1);
    expect(resultOf(env)).toMatchObject({
      complete: false,
      // I2 (Q4): the not-ready Python FILE is unreadable, which comes before stale.
      verdict: reachUnreadable(1),
      located: { freshness: 'fresh' },
    });
    const several = await at({ at: line(25), layers: ['dfg'] }, damaged);
    expect(several.stale_nodes).toStrictEqual(['st:t9', 'st:t1']);
    const none = await at({ at: line(12), layers: ['dfg'] }, damaged);
    expect(none.stale_nodes).toStrictEqual(['m:inner']);
  });
});

describe('path_between at: a ready FILE with unextracted (loop 13 decision 630)', () => {
  it('makes the located node stale and the search incomplete', async () => {
    const partial: GraphPayload = {
      seq: 1,
      nodes: NODES.map((node) =>
        node.type === 'FILE'
          ? { ...node, data: { ...node.data, status: 'ready', unextracted: ['calls'] } }
          : node,
      ),
      edges: EDGES,
    };
    const env = await at({ at: line(3), layers: ['cdg'], max_depth: 1 }, partial);
    expect(env.stale_nodes).toStrictEqual(['cs:f0']);
    expect(env.not_ready?.code_files).toBe(1);
    expect(resultOf(env)).toMatchObject({ complete: false, verdict: reachUnreadable(1) });
  });
});

describe('path_between at: paging (A6, R5)', () => {
  it('a cursor continues the same at, and refuses another line', async () => {
    const first = await at({ at: line(3), layers: ['cdg'], limit: 1 });
    expect(idsOf(first)).toStrictEqual(['st:f1']);
    expect(first.truncated).toBe(true);
    const cursor = first.cursor ?? '';
    const second = await at({ at: line(3), layers: ['cdg'], limit: 1, cursor });
    expect(idsOf(second)).toStrictEqual(['st:f2']);
    expect(resultOf(second)['offset']).toBe(1);
    const other = await at({ at: line(4), layers: ['cdg'], limit: 1, cursor });
    expect(other.error?.code).toBe('cursor-invalid');
    const viaFrom = await at({ from: 'cs:f0', layers: ['cdg'], limit: 1, cursor });
    expect(viaFrom.error?.code).toBe('cursor-invalid');
    const withColumn = await at({ at: line(3, 5), layers: ['cdg'], limit: 1, cursor });
    expect(withColumn.error?.code).toBe('cursor-invalid');
    // The cursor is bound to the workspace path, not to how the file was written.
    const written = await at({
      at: { file: './f.py', line: 3 },
      layers: ['cdg'],
      limit: 1,
      cursor,
    });
    expect(idsOf(written)).toStrictEqual(['st:f2']);
  });
});

/** A line (and column) of w.ts, the TypeScript file of the closures cases below. */
const wline = (l: number, column?: number): PathArgs['at'] =>
  column === undefined ? { file: 'w.ts', line: l } : { file: 'w.ts', line: l, column };

// L6.2b (controller decisions 312 Q0b, 326e; decision 304): TypeScript has the statement tier, and a
// tier node records the ranges of the functions written inline in it (`closures`: an arrow, a function
// expression, an object's method or accessor, a class body from its `{`; C-EXTRACT, decision 326 Q4).
// A4's closures rule: a spanning candidate is skipped when the line lies inside one of its closures (A1:
// startRow <= line <= endRow) and is not its own start line; with a column, any candidate is skipped when
// the position lies inside one of its closures. When that leaves none, the answer is A3's (no tier, the
// scope sampled) with located.closure, the closure's range: never the enclosing statement. The payload is
// what the TypeScript reader writes for w.ts below (ranges read off the text by hand).
describe('path_between at: a line inside a function written inline in a statement (A4 closures, L6.2b)', () => {
  const W_TEXT = [
    'export function w(items: string[]) {', // 1
    '  items.forEach((x) => {', // 2: st:w0 2:2-4:5, its arrow 2:16-4:3
    '    use(x);', // 3
    '  });', // 4
    '  const f = function (y: string) {', // 5: st:w1 5:2-7:4, its function expression 5:12-7:3
    '    return y;', // 6
    '  };', // 7
    '  const o = {', // 8: st:w2 8:2-15:4, its method 9:4-11:5 and getter 12:4-14:5
    '    m() {', // 9
    '      return 1;', // 10
    '    },', // 11
    '    get g() {', // 12
    '      return 2;', // 13
    '    },', // 14
    '  };', // 15
    '  const C = class {', // 16: st:w3 16:2-18:4, its class body 16:18-18:3
    '    z = 1;', // 17
    '  };', // 18
    '  items.map((x) => use(x));', // 19: st:w4 19:2-19:27, its arrow 19:12-19:25
    '  if (items.some((x) => x)) {', // 20: cs:w0 20:2-22:3, its arrow 20:17-20:25 (in the header)
    '    use(items);', // 21: st:w5
    '  }', // 22
    '  if (items.some((x) => {', // 23: cs:w1 23:2-27:3, its arrow 23:17-25:3 (in the header)
    '    return x;', // 24
    '  })) {', // 25
    '    use(items);', // 26: st:w6
    '  }', // 27
    '  const g = function* () {', // 28: st:w7 28:2-30:4, its generator 28:12-30:3
    '    yield 1;', // 29
    '  };', // 30
    '  class D {', // 31: st:w8 (class) 31:2-33:3, its body 31:10-33:3
    '    q = 1;', // 32
    '  }', // 33
    '  return items.map((x) => {', // 34: ret:w 34:2-36:5, its arrow 34:19-36:3
    '    return x;', // 35
    '  });', // 36
    '}', // 37
    '',
  ].join('\n');
  const W_REV = sha(W_TEXT);
  beforeAll(async () => {
    await writeFile(join(root, 'w.ts'), W_TEXT);
  });
  const wn = (
    id: string,
    type: string,
    range: string,
    extra: Record<string, unknown> = {},
  ): Node => ({
    id,
    type,
    data: { file: 'w.ts', range, revision_id: W_REV, status: 'ready', ...extra },
  });
  const W_NODES: Node[] = [
    {
      id: 'file:w.ts',
      type: 'FILE',
      data: {
        path: 'w.ts',
        language: 'typescript',
        revision_id: W_REV,
        status: 'ready',
        version: 1,
      },
    },
    wn('wmod', 'MODULE', '1:0-38:0', { name: 'w' }),
    wn('m:w', 'METHOD', '1:0-37:1', { name: 'w', name_range: '1:16-1:17' }),
    wn('st:w0', 'STATEMENT', '2:2-4:5', { statement_type: 'expression', closures: ['2:16-4:3'] }),
    wn('st:w1', 'STATEMENT', '5:2-7:4', { statement_type: 'variable', closures: ['5:12-7:3'] }),
    wn('st:w2', 'STATEMENT', '8:2-15:4', {
      statement_type: 'variable',
      closures: ['9:4-11:5', '12:4-14:5'],
    }),
    wn('st:w3', 'STATEMENT', '16:2-18:4', { statement_type: 'variable', closures: ['16:18-18:3'] }),
    wn('st:w4', 'STATEMENT', '19:2-19:27', {
      statement_type: 'expression',
      closures: ['19:12-19:25'],
    }),
    wn('cs:w0', 'CONTROL_STRUCTURE', '20:2-22:3', {
      control_structure_type: 'IF',
      closures: ['20:17-20:25'],
    }),
    wn('st:w5', 'STATEMENT', '21:4-21:15', { statement_type: 'expression' }),
    wn('cs:w1', 'CONTROL_STRUCTURE', '23:2-27:3', {
      control_structure_type: 'IF',
      closures: ['23:17-25:3'],
    }),
    wn('st:w6', 'STATEMENT', '26:4-26:15', { statement_type: 'expression' }),
    wn('st:w7', 'STATEMENT', '28:2-30:4', { statement_type: 'variable', closures: ['28:12-30:3'] }),
    wn('st:w8', 'STATEMENT', '31:2-33:3', { statement_type: 'class', closures: ['31:10-33:3'] }),
    wn('ret:w', 'RETURN', '34:2-36:5', { closures: ['34:19-36:3'] }),
    wn('mr:w', 'METHOD_RETURN', '1:0-37:1'),
  ];
  const W_IDS = [
    'st:w0',
    'st:w1',
    'st:w2',
    'st:w3',
    'st:w4',
    'cs:w0',
    'st:w5',
    'cs:w1',
    'st:w6',
    'st:w7',
    'st:w8',
    'ret:w',
    'mr:w',
  ];
  const W_GRAPH: GraphPayload = {
    seq: 1,
    nodes: [...NODES, ...W_NODES],
    edges: [
      ...EDGES,
      ...contains('m:w', W_IDS),
      ...W_IDS.slice(0, -1).map((id, i) => e(id, 'CFG', W_IDS[i + 1] ?? '', { kind: 'next' })),
      e('m:w', 'CFG', 'st:w0', { kind: 'next' }),
    ],
  };
  const inClosure = async (args: PathArgs, closure: string) => {
    const env = await at(args, W_GRAPH);
    expect(resultOf(env)).toMatchObject(noTier('m:w'));
    expect(resultOf(env)['located']).toMatchObject({ scope: 'm:w', closure, candidates: [] });
    expect(fromOf(env)).toBeNull();
    return env;
  };

  it.each([
    ['an arrow block body', 3, '2:16-4:3'],
    ["an arrow's closing line", 4, '2:16-4:3'],
    ['a function expression', 6, '5:12-7:3'],
    ["an object's method", 10, '9:4-11:5'],
    ["an object's getter", 13, '12:4-14:5'],
    ['a class body', 17, '16:18-18:3'],
    // A closure's first line after the statement's own (`m() {`, `get g() {`) is inside it too.
    ["an object's method, its first line", 9, '9:4-11:5'],
    ["an object's getter, its first line", 12, '12:4-14:5'],
    ['a generator function expression', 29, '28:12-30:3'],
    ["a class declaration's body", 32, '31:10-33:3'],
    ["an arrow in a return's value", 35, '34:19-36:3'],
    // A CONTROL_STRUCTURE is never a spanning candidate (A4), but a line inside a closure of its
    // header is still inside an inline function: the closure answer, never noStatementAt.
    ["an arrow in an if's header", 24, '23:17-25:3'],
  ])(
    'a line inside %s is no-statement-tier with that range, never the enclosing statement',
    async (_t, l, closure) => {
      for (const layers of [['dfg'], ['cdg']] as const) {
        const env = await inClosure({ at: wline(l), layers: [...layers] }, closure);
        expect([env.partial, env.stale_nodes]).toStrictEqual([false, []]);
      }
    },
  );

  it("the call statement's own line still locates it, though its closure starts there too", async () => {
    for (const [l, id] of [
      [2, 'st:w0'],
      [5, 'st:w1'],
      [8, 'st:w2'],
      [16, 'st:w3'],
      [19, 'st:w4'],
      [20, 'cs:w0'],
      [23, 'cs:w1'],
      [28, 'st:w7'],
      [31, 'st:w8'],
      [34, 'ret:w'],
    ] as const) {
      const env = await at({ at: wline(l), layers: ['cdg'] }, W_GRAPH);
      expect(fromOf(env)).toBe(id);
      expect(resultOf(env)['located']).toMatchObject({ scope: 'm:w', candidates: [] });
    }
  });

  it('a spanning line outside every closure of the statement still locates it', async () => {
    // 15 is `};`: inside st:w2 (8 to 15), after its getter (12 to 14).
    expect(fromOf(await at({ at: wline(15), layers: ['dfg'] }, W_GRAPH))).toBe('st:w2');
    // 21 starts a statement in an if whose header holds a closure on 20 only.
    expect(fromOf(await at({ at: wline(21), layers: ['dfg'] }, W_GRAPH))).toBe('st:w5');
  });

  it('with a column: inside a one-line closure is no-statement-tier; before or after it, the statement', async () => {
    // Column 20 is position 19, inside the arrow (12 to 25); column 3 is position 2, `items`; column 26
    // is position 25, the `)` after the arrow, before the statement's end (27).
    await inClosure({ at: wline(19, 20), layers: ['dfg'] }, '19:12-19:25');
    expect(fromOf(await at({ at: wline(19, 3), layers: ['dfg'] }, W_GRAPH))).toBe('st:w4');
    expect(fromOf(await at({ at: wline(19, 26), layers: ['dfg'] }, W_GRAPH))).toBe('st:w4');
    // On a statement's own start line, a column inside its closure skips it too.
    await inClosure({ at: wline(2, 25), layers: ['cdg'] }, '2:16-4:3');
    // The position's bounds: column 13 is position 12, the arrow's `(` (its start: inside); column 12
    // is position 11, the call's `(` (before it: the statement).
    await inClosure({ at: wline(19, 13), layers: ['dfg'] }, '19:12-19:25');
    expect(fromOf(await at({ at: wline(19, 12), layers: ['dfg'] }, W_GRAPH))).toBe('st:w4');
    // On a spanning line, a column decides by position, not by line: 4:2 is the arrow's `}` (inside,
    // its end row), 4:3 the `)` after it (outside: the statement); 3:4 is inside.
    await inClosure({ at: wline(4, 3), layers: ['dfg'] }, '2:16-4:3');
    expect(fromOf(await at({ at: wline(4, 4), layers: ['dfg'] }, W_GRAPH))).toBe('st:w0');
    await inClosure({ at: wline(3, 5), layers: ['dfg'] }, '2:16-4:3');
    // A CONTROL_STRUCTURE's header closure, by column: 20:18 inside the arrow, 20:2 on `if`.
    await inClosure({ at: wline(20, 19), layers: ['cdg'] }, '20:17-20:25');
    expect(fromOf(await at({ at: wline(20, 3), layers: ['cdg'] }, W_GRAPH))).toBe('cs:w0');
  });

  it('a located answer has no closure key; a Python line inside no closure is unchanged', async () => {
    const env = await at({ at: wline(2), layers: ['cdg'] }, W_GRAPH);
    expect(resultOf(env)['located']).not.toHaveProperty('closure');
    expect(fromOf(await at({ at: line(7), layers: ['dfg'] }, W_GRAPH))).toBe('st:f3');
    // A no-tier scope (A3) has no closure key either.
    expect(
      resultOf(await at({ at: line(12), layers: ['dfg'] }, W_GRAPH))['located'],
    ).not.toHaveProperty('closure');
  });

  it('in a file changed on disk, the closure answer is partial: the scope is the stale node (Q7)', async () => {
    const moved: GraphPayload = {
      ...W_GRAPH,
      nodes: W_GRAPH.nodes.map((node) =>
        node.data?.['file'] === 'w.ts' || node.id === 'file:w.ts'
          ? { ...node, data: { ...node.data, revision_id: sha('another text') } }
          : node,
      ),
    };
    const env = await at({ at: wline(3), layers: ['dfg'] }, moved);
    expect([env.partial, env.stale_nodes]).toStrictEqual([true, ['m:w']]);
    expect(resultOf(env)['located']).toMatchObject({ closure: '2:16-4:3', freshness: 'changed' });
  });
});

describe('path_between at: closures that do not parse are ignored (A4, L6.2b)', () => {
  it('a closures value that is not a list, or an entry that does not parse, is ignored, never a throw', async () => {
    // Built on the closures describe's w.ts shape: one statement 2:2-4:5 in w (1 to 5); line 3 spans it.
    const text =
      'export function w(items: string[]) {\n  items.forEach((x) => {\n    use(x);\n  });\n}\n';
    await writeFile(join(root, 'v.ts'), text);
    const rev = sha(text);
    const of = (closures: unknown): GraphPayload => ({
      seq: 1,
      nodes: [
        {
          id: 'file:v.ts',
          type: 'FILE',
          data: {
            path: 'v.ts',
            language: 'typescript',
            revision_id: rev,
            status: 'ready',
            version: 1,
          },
        },
        {
          id: 'vmod',
          type: 'MODULE',
          data: { file: 'v.ts', range: '1:0-6:0', revision_id: rev, status: 'ready' },
        },
        {
          id: 'm:v',
          type: 'METHOD',
          data: {
            file: 'v.ts',
            range: '1:0-5:1',
            name_range: '1:16-1:17',
            revision_id: rev,
            status: 'ready',
          },
        },
        {
          id: 'st:v0',
          type: 'STATEMENT',
          data: { file: 'v.ts', range: '2:2-4:5', revision_id: rev, status: 'ready', closures },
        },
      ],
      edges: [e('m:v', 'CONTAINS', 'st:v0')],
    });
    const v3 = { at: { file: 'v.ts', line: 3 }, layers: ['dfg'] } satisfies PathArgs;
    expect(fromOf(await at(v3, of('2:16-4:3')))).toBe('st:v0');
    expect(fromOf(await at(v3, of(['x', '2:16-x'])))).toBe('st:v0');
    const valid = await at(v3, of(['x', '2:16-4:3']));
    expect(resultOf(valid)).toMatchObject(noTier('m:v'));
    expect(resultOf(valid)['located']).toMatchObject({ closure: '2:16-4:3' });
  });
});

// L6.2b (decision 326e), amended by decision 396 (BMO-228) and decision 402 (BMO-202): both
// TypeScript and Python nested functions now have a statement tier, so the notes, verdict and tool
// description no longer say nested functions have no tier, cfg, cdg or statement-level dfg.
describe('path_between: what the notes say of TypeScript (L6.2b)', () => {
  it('the statements note and the no-tier verdict no longer say TypeScript has no statement layers', () => {
    // Loop 13 decision 589 (sprint 13N): JavaScript functions have the tier, so each text that named one as
    // code with none now names JavaScript beside TypeScript.
    // Decision 402 (BMO-202): was "in Python and TypeScript; a nested Python function, ...".
    expect(PATH_NOTES.statements).toBe(
      'cfg and cdg exist in a METHOD with a statement tier, in Python, TypeScript and JavaScript, nested functions included; a function written inline in a statement, module and class bodies, and a method the tier skips (damaged code, a using declaration) have none, so they have no control flow to follow (frontier kind no-statement-tier).',
    );
    // Decision 402 (BMO-202): was "(TypeScript, nested functions, ...)" and "(not in nested Python functions or inline functions).".
    expect(pathBetweenDescription()).toContain(
      'dfg is statement-level in Python functions with a statement tier, nested ones included, and sparse elsewhere (TypeScript, JavaScript, module and class bodies), and cfg and cdg exist in Python, TypeScript and JavaScript functions with a statement tier, nested ones included (not in inline functions).',
    );
    // Decision 402 (BMO-202): was "A line in code with no statement tier (a nested function, a line inside a function written inline in a statement, a module or class body):".
    expect(pathBetweenDescription()).toContain(
      'A line in code with no statement tier (a line inside a function written inline in a statement, a module or class body):',
    );
    // Decision 402 (BMO-202): was "(a nested function, a function written inline in a statement, a module or class body, or a method the tier skips)".
    expect(PATH_VERDICTS.noTier).toBe(
      'this line is in code with no statement tier (a function written inline in a statement, a module or class body, or a method the tier skips): the graph holds no statement-level flow for it',
    );
    // Decision 402 (BMO-202): was "Where there is no tier (a nested function, module and class bodies) and in all of TypeScript".
    expect(PATH_NOTES.dfg).toContain(
      'Where there is no tier (module and class bodies, a method the tier skips) and in all of TypeScript and JavaScript',
    );
    expect(PATH_NOTES.dfg).toContain(
      'TypeScript has statement layers (cfg and cdg) but no statement-level dfg yet.',
    );
    for (const text of [PATH_NOTES.statements, PATH_NOTES.dfg, PATH_VERDICTS.noTier]) {
      expect(text).not.toContain('no statement layers');
    }
    // Round two (review, decision 402): the old nested wording is gone, not only the new text added.
    expect(PATH_NOTES.dfg).not.toContain('(a nested function,');
    expect(pathBetweenDescription()).not.toContain('nested Python functions');
    expect(pathBetweenDescription()).not.toContain('(a nested function,');
    expect(pathBetweenDescription()).not.toContain('(TypeScript, nested functions,');
  });
});
