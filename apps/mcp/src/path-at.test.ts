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
import { PATH_INVALID, PATH_VERDICTS, noCodeAt, noStatementAt, pathBetween } from './path';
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
const NODES: Node[] = [
  {
    id: 'file:f.py',
    type: 'FILE',
    data: { path: 'f.py', language: 'python', revision_id: REV, status: 'ready', version: 1 },
  },
  n('mod', 'MODULE', '1:0-40:0', { name: 'f' }),
  n('m:f', 'METHOD', '1:0-8:12', { name: 'f' }),
  n('p:a', 'PARAM', '1:6-1:7', { name: 'a' }),
  n('p:b', 'PARAM', '1:9-1:10', { name: 'b' }),
  n('st:f0', 'STATEMENT', '2:4-2:13'),
  n('cs:f0', 'CONTROL_STRUCTURE', '3:4-6:13'),
  n('st:f1', 'STATEMENT', '4:8-4:17'),
  n('st:f2', 'STATEMENT', '6:8-6:13'),
  n('st:f3', 'STATEMENT', '7:4-7:12'),
  n('c:print', 'CALL', '7:4-7:12', { callee_name: 'print', kind: 'call' }),
  n('ret:f0', 'RETURN', '8:4-8:12'),
  n('m:g', 'METHOD', '10:0-14:19', { name: 'g' }),
  n('p:n', 'PARAM', '10:6-10:7', { name: 'n' }),
  n('st:g0', 'STATEMENT', '11:4-13:16'),
  n('ret:g0', 'RETURN', '14:4-14:19'),
  n('m:inner', 'METHOD', '11:4-13:16', { name: 'inner' }),
  n('p:k', 'PARAM', '11:14-11:15', { name: 'k' }),
  n('m:t', 'METHOD', '24:0-25:20', { name: 't' }),
  n('st:ta', 'STATEMENT', '25:4-25:9'),
  n('st:tb', 'STATEMENT', '25:11-25:16'),
  n('m:m', 'METHOD', '27:0-34:16', { name: 'm' }),
  n('st:m0', 'STATEMENT', '29:4-30:15'),
  n('cs:m0', 'CONTROL_STRUCTURE', '31:4-33:18'),
  n('st:m1', 'STATEMENT', '33:8-33:18'),
  n('ret:m0', 'RETURN', '34:4-34:16'),
  n('td:C', 'TYPE_DECL', '36:0-39:16', { name: 'C' }),
  n('m:meth', 'METHOD', '38:4-39:16', { name: 'meth' }),
  n('ret:meth', 'RETURN', '39:8-39:16'),
];
const EDGES: Edge[] = [
  ...contains('m:f', ['st:f0', 'cs:f0', 'st:f1', 'st:f2', 'st:f3', 'ret:f0']),
  ...contains('m:g', ['st:g0', 'ret:g0']),
  ...contains('m:t', ['st:ta', 'st:tb']),
  ...contains('m:m', ['st:m0', 'cs:m0', 'st:m1', 'ret:m0']),
  ...contains('m:meth', ['ret:meth']),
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
  it('from and at together, neither, or at with to, are invalid-arguments', async () => {
    expect(await at({ from: 'st:f0', at: line(2) })).toStrictEqual(invalid(PATH_INVALID.fromOrAt));
    expect(await at({ layers: ['dfg'] })).toStrictEqual(invalid(PATH_INVALID.fromOrAt));
    expect(await at({ at: line(2), to: 'st:f1' })).toStrictEqual(invalid(PATH_INVALID.atWithTo));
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

  it('a line no declaration spans, or a file the graph does not hold, names the line', async () => {
    expect(await at({ at: line(50), layers: ['dfg'] })).toStrictEqual(
      invalid(noCodeAt('f.py', 50)),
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

  it('the method under that line has its own tier: its return on 39 is located', async () => {
    const env = await at({ at: line(39), layers: ['dfg'] });
    expect(fromOf(env)).toBe('ret:meth');
    expect(resultOf(env)['located']).toMatchObject({ scope: 'm:meth' });
  });
});

describe('path_between at: candidates (A4, A5)', () => {
  it('a blank, comment or block line in a tier function is invalid-arguments naming the line', async () => {
    // 5 is the else: line inside the if, whose CONTROL_STRUCTURE spans 3 to 6; 32 a comment in the
    // for, which spans 31 to 33; 28 the def line of the decorated m (its range starts on 27).
    expect(await at({ at: line(5), layers: ['cdg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 5, undefined)),
    );
    expect(await at({ at: line(32), layers: ['dfg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 32, undefined)),
    );
    expect(await at({ at: line(28), layers: ['dfg'] })).toStrictEqual(
      invalid(noStatementAt('f.py', 28, undefined)),
    );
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
          { id: 'st:ta', label: 'STATEMENT', range: '25:4-25:9', method: 'm:t' },
          { id: 'st:tb', label: 'STATEMENT', range: '25:11-25:16', method: 'm:t' },
        ],
      },
    });
  });

  it('a column picks one of them; a column between them names the line and column', async () => {
    const env = await at({ at: line(25, 12), layers: ['dfg'] });
    expect(fromOf(env)).toBe('st:tb');
    expect(resultOf(env)['located']).toMatchObject({ column: 12, candidates: [] });
    // Column 5 is position 4, st:ta's first; column 10 is position 9, st:ta's exclusive end.
    expect(fromOf(await at({ at: line(25, 5), layers: ['dfg'] }))).toBe('st:ta');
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
      verdict: PATH_VERDICTS.reachNotReady,
      located: { freshness: 'changed' },
    });
  });

  it('each candidate, or the scope with no tier, is a stale node there', async () => {
    const several = await at({ at: line(25), layers: ['dfg'] }, moved);
    expect(several.stale_nodes).toStrictEqual(['st:ta', 'st:tb']);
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
    expect(env.stale_nodes[0]).toBe('cs:f0');
    expect(env.partial).toBe(true);
    expect(env.not_ready?.code_files).toBe(1);
    expect(resultOf(env)).toMatchObject({ complete: false, located: { freshness: 'fresh' } });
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
  });
});
