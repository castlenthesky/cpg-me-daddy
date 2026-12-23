// callers_of and callees_of (U10.1 part 1c, C-MCP I-11, I-22, I-23), per callers.ts's doc, over a
// hand-built payload. Every expected row is read off the payload below by the doc's rules: a call is a
// caller only through a CALLS edge that reaches the target; an unanswered call is listed as such.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { CALLS_DEFAULT_LIMIT, calleesOf, callersOf } from './callers';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState, SourceStatus } from './graph-source';
import { tokensOf } from './page';

const REV = { revision_id: 'R', status: 'ready' };
const fileNode = (path: string) => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, revision_id: 'R', version: 1 },
});
const method = (id: string, name: string, file: string, range: string) => ({
  id,
  type: 'METHOD',
  data: { name, kind: 'function', file, range, ...REV },
});
const symbol = (id: string, fqn: string) => ({ id, type: 'SYMBOL', data: { fqn } });
const call = (
  id: string,
  file: string,
  range: string,
  callee: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  type: 'CALL',
  data: { callee_name: callee, kind: 'call', args_count: 0, file, range, ...REV, ...extra },
});
const edge = (source: string, type: string, target: string, data?: Record<string, unknown>) =>
  data === undefined ? { source, target, type } : { source, target, type, data };
const resolved = { status: 'resolved' };

const NODES = [
  fileNode('a.py'),
  fileNode('b.py'),
  fileNode('c.py'),
  // Before 'a.py' in code-unit order, after it in a locale's.
  fileNode('B.py'),
  { id: 'm:a', type: 'MODULE', data: { name: 'a', file: 'a.py', range: '1:0-40:0', ...REV } },
  { id: 'm:b', type: 'MODULE', data: { name: 'b', file: 'b.py', range: '1:0-60:0', ...REV } },
  method('f:target', 'target', 'a.py', '2:0-3:0'),
  // Another declaration with the same name, in another file.
  method('f:other', 'target', 'c.py', '1:0-2:0'),
  method('f:caller1', 'caller1', 'b.py', '5:0-9:0'),
  method('f:inner', 'inner', 'b.py', '6:4-6:30'),
  method('f:caller2', 'caller2', 'b.py', '10:0-30:0'),
  // A declaration without a SYMBOL.
  {
    id: 'k:Widget',
    type: 'TYPE_DECL',
    data: { name: 'Widget', kind: 'class', file: 'a.py', range: '30:0-35:0', ...REV },
  },
  symbol('S:a', '`a.py`/'),
  symbol('S:target', '`a.py`/target().'),
  symbol('S:other', '`c.py`/target().'),
  symbol('S:caller1', '`b.py`/caller1().'),
  // Re-exports of target, one and two hops away; an alias with two targets; an alias cycle.
  symbol('S:alias', '`pkg/__init__.py`/target().'),
  symbol('S:alias2', '`top.py`/target().'),
  symbol('S:fork', '`fork.py`/target().'),
  symbol('S:loop1', '`l1.py`/x().'),
  symbol('S:loop2', '`l2.py`/x().'),
  symbol('S:len', 'site:python-stdlib`len().'),
  // A re-export of f:other, whose SYMBOL is defined and also points at S:target.
  symbol('S:reOther', '`d.py`/target().'),
  // In a function nested inside caller1.
  call('c:d1', 'b.py', '6:8-6:16', 'target'),
  // One line, two columns: 7:4 before 7:10 as numbers, against id and text order.
  call('c:d2', 'b.py', '7:10-7:18', 'target'),
  call('c:d3', 'b.py', '7:4-7:9', 'target'),
  call('c:d4', 'a.py', '20:0-20:8', 'target'),
  call('c:amb', 'b.py', '12:4-12:12', 'target'),
  call('c:fork', 'b.py', '13:4-13:12', 'target'),
  call('c:else', 'b.py', '14:4-14:12', 'target'),
  call('c:u1', 'b.py', '15:4-15:20', 'target', {
    receiver_text: 'self.svc',
    resolution_status: 'unresolved',
    resolution_reason: 'receiver-unknown',
  }),
  call('c:u2', 'a.py', '25:0-25:9', 'target', {
    resolution_status: 'dynamic',
    resolution_reason: 'unsupported-kind',
  }),
  // Another case of the name: not the target's name.
  call('c:u3', 'b.py', '16:4-16:10', 'Target', {
    resolution_status: 'unresolved',
    resolution_reason: 'no-definition',
  }),
  call('c:len', 'b.py', '17:4-17:12', 'len', { args_count: 1 }),
  call('c:loop', 'b.py', '18:4-18:8', 'x'),
  // No IN_SCOPE edge.
  call('c:top', 'a.py', '38:0-38:9', 'caller1'),
  // Its IN_SCOPE names no declaration, and it carries no answer at all.
  call('c:odd', 'b.py', '19:4-19:12', 'target'),
  call('c:Widget', 'a.py', '36:0-36:8', 'Widget', {
    kind: 'new',
    resolution_status: 'unresolved',
    resolution_reason: 'no-definition',
  }),
  // Named as the module a is.
  call('c:modname', 'b.py', '21:0-21:3', 'a', {
    resolution_status: 'unresolved',
    resolution_reason: 'no-definition',
  }),
  call('c:stale', 'b.py', '22:4-22:12', 'target', { revision_id: 'OLD' }),
  // A chained call sharing c:d1's start position: the id breaks the tie, against payload order.
  call('c:chain1', 'b.py', '6:8-6:25', 'target', { receiver_text: 'target()' }),
  // An unparsable range and no range: after every parsable one, by id.
  call('c:norange', 'b.py', 'unused', 'target', { range: undefined }),
  call('c:badrange', 'b.py', 'line 6', 'target'),
  // Two CALLS edges that both reach the target: one row, the first edge's answer.
  call('c:twice', 'b.py', '40:0-40:8', 'target'),
  call('c:viaOther', 'b.py', '23:4-23:12', 'target'),
  call('c:upper', 'B.py', '3:0-3:8', 'target'),
  // Unanswered calls whose names hold the target's name without being it.
  call('c:near1', 'a.py', '37:0-37:10', 'retarget', {
    resolution_status: 'unresolved',
    resolution_reason: 'no-definition',
  }),
  call('c:near2', 'a.py', '37:12-37:21', 'targets', {
    resolution_status: 'unresolved',
    resolution_reason: 'no-definition',
  }),
];

const EDGES = [
  edge('m:a', 'DEFINES', 'S:a'),
  edge('f:target', 'DEFINES', 'S:target'),
  edge('f:other', 'DEFINES', 'S:other'),
  edge('f:caller1', 'DEFINES', 'S:caller1'),
  edge('S:alias', 'ALIAS_OF', 'S:target'),
  edge('S:alias2', 'ALIAS_OF', 'S:alias'),
  edge('S:fork', 'ALIAS_OF', 'S:target'),
  edge('S:fork', 'ALIAS_OF', 'S:other'),
  edge('S:loop1', 'ALIAS_OF', 'S:loop2'),
  edge('S:loop2', 'ALIAS_OF', 'S:loop1'),
  edge('S:other', 'ALIAS_OF', 'S:target'),
  edge('S:reOther', 'ALIAS_OF', 'S:other'),
  edge('c:d1', 'IN_SCOPE', 'f:inner'),
  edge('c:d2', 'IN_SCOPE', 'f:caller1'),
  edge('c:d3', 'IN_SCOPE', 'f:caller1'),
  edge('c:d4', 'IN_SCOPE', 'm:a'),
  edge('c:amb', 'IN_SCOPE', 'f:caller2'),
  edge('c:fork', 'IN_SCOPE', 'f:caller2'),
  edge('c:else', 'IN_SCOPE', 'f:caller2'),
  edge('c:u1', 'IN_SCOPE', 'f:caller2'),
  edge('c:u2', 'IN_SCOPE', 'm:a'),
  edge('c:u3', 'IN_SCOPE', 'f:caller2'),
  edge('c:len', 'IN_SCOPE', 'f:caller2'),
  edge('c:loop', 'IN_SCOPE', 'f:caller2'),
  edge('c:odd', 'IN_SCOPE', 'nowhere'),
  edge('c:Widget', 'IN_SCOPE', 'm:a'),
  edge('c:modname', 'IN_SCOPE', 'm:b'),
  edge('c:stale', 'IN_SCOPE', 'f:caller2'),
  edge('c:d1', 'CALLS', 'S:target', { status: 'resolved', confidence: 0.9 }),
  edge('c:d2', 'CALLS', 'S:target', resolved),
  edge('c:d3', 'CALLS', 'S:alias', resolved),
  edge('c:d4', 'CALLS', 'S:alias2', resolved),
  // Two candidates; the second reaches the target.
  edge('c:amb', 'CALLS', 'S:other', { status: 'ambiguous' }),
  edge('c:amb', 'CALLS', 'S:target', { status: 'ambiguous', reason: 'wildcard' }),
  edge('c:fork', 'CALLS', 'S:fork', resolved),
  edge('c:else', 'CALLS', 'S:other', resolved),
  edge('c:len', 'CALLS', 'S:len', { status: 'external', reason: 'builtin' }),
  edge('c:loop', 'CALLS', 'S:loop1', resolved),
  edge('c:top', 'CALLS', 'S:caller1', resolved),
  edge('c:stale', 'CALLS', 'S:target', resolved),
  edge('c:chain1', 'IN_SCOPE', 'f:inner'),
  edge('c:norange', 'IN_SCOPE', 'f:inner'),
  edge('c:badrange', 'IN_SCOPE', 'f:inner'),
  edge('c:twice', 'IN_SCOPE', 'm:b'),
  edge('c:viaOther', 'IN_SCOPE', 'f:caller2'),
  edge('c:chain1', 'CALLS', 'S:target', resolved),
  edge('c:norange', 'CALLS', 'S:target', resolved),
  edge('c:badrange', 'CALLS', 'S:target', resolved),
  edge('c:twice', 'CALLS', 'S:alias', resolved),
  edge('c:twice', 'CALLS', 'S:target', { status: 'ambiguous', reason: 'wildcard' }),
  edge('c:viaOther', 'CALLS', 'S:reOther', resolved),
  edge('c:upper', 'CALLS', 'S:target', resolved),
];

const PAYLOAD: GraphPayload = { seq: -1, nodes: NODES, edges: EDGES };

const READY: SourceStatus = {
  state: 'ready',
  root: '/ws',
  store: 'memory',
  engine: null,
  configFile: null,
  warnings: [],
  generation: 1,
  updatedAt: 0,
  error: null,
};

/** A source with a fixed payload; counts its status calls. */
function fixed(payload: GraphPayload | null, status: SourceStatus = READY) {
  const calls = { status: 0, read: 0 };
  const source: GraphSource = {
    status: () => {
      calls.status += 1;
      return status;
    },
    read: () => {
      calls.read += 1;
      return Promise.resolve(payload);
    },
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
  return { source, calls };
}

function resultOf(env: Envelope): Record<string, unknown> {
  const { result } = env;
  if (typeof result !== 'object' || result === null) throw new Error('no result');
  return { ...result };
}

function idsOf(env: Envelope): string[] {
  const rows = resultOf(env)['rows'];
  if (!Array.isArray(rows)) throw new Error('no rows');
  return rows.map((r: unknown) =>
    typeof r === 'object' && r !== null && 'id' in r ? String(r.id) : '',
  );
}

const MODA = { id: 'm:a', name: 'a', kind: 'module', fqn: '`a.py`/' };
const MODB = { id: 'm:b', name: 'b', kind: 'module', fqn: null };
const CALLER1 = { id: 'f:caller1', name: 'caller1', kind: 'function', fqn: '`b.py`/caller1().' };
const CALLER2 = { id: 'f:caller2', name: 'caller2', kind: 'function', fqn: null };
const INNER = { id: 'f:inner', name: 'inner', kind: 'function', fqn: null };
const TARGET = {
  id: 'f:target',
  name: 'target',
  kind: 'function',
  fqn: '`a.py`/target().',
  file: 'a.py',
};

const callerRow = (
  id: string,
  file: string,
  range: string | null,
  over: Record<string, unknown> = {},
) => ({
  id,
  file,
  range,
  callee_name: 'target',
  receiver_text: null,
  kind: 'call',
  args_count: 0,
  status: 'ready',
  stale: false,
  resolution: 'resolved',
  reason: null,
  attributed: true,
  via: null,
  caller: null,
  ...over,
});

const TARGET_CALLERS = [
  callerRow('c:upper', 'B.py', '3:0-3:8'),
  callerRow('c:d4', 'a.py', '20:0-20:8', { via: '`top.py`/target().', caller: MODA }),
  callerRow('c:chain1', 'b.py', '6:8-6:25', { receiver_text: 'target()', caller: INNER }),
  callerRow('c:d1', 'b.py', '6:8-6:16', { caller: INNER }),
  callerRow('c:d3', 'b.py', '7:4-7:9', { via: '`pkg/__init__.py`/target().', caller: CALLER1 }),
  callerRow('c:d2', 'b.py', '7:10-7:18', { caller: CALLER1 }),
  callerRow('c:amb', 'b.py', '12:4-12:12', {
    resolution: 'ambiguous',
    reason: 'wildcard',
    caller: CALLER2,
  }),
  callerRow('c:stale', 'b.py', '22:4-22:12', { stale: true, caller: CALLER2 }),
  callerRow('c:twice', 'b.py', '40:0-40:8', { via: '`pkg/__init__.py`/target().', caller: MODB }),
  callerRow('c:badrange', 'b.py', 'line 6', { caller: INNER }),
  callerRow('c:norange', 'b.py', null, { caller: INNER }),
  callerRow('c:u2', 'a.py', '25:0-25:9', {
    resolution: 'dynamic',
    reason: 'unsupported-kind',
    attributed: false,
    caller: MODA,
  }),
  callerRow('c:u1', 'b.py', '15:4-15:20', {
    receiver_text: 'self.svc',
    resolution: 'unresolved',
    reason: 'receiver-unknown',
    attributed: false,
    caller: CALLER2,
  }),
  callerRow('c:odd', 'b.py', '19:4-19:12', { resolution: null, attributed: false }),
];

describe('callers_of', () => {
  it('lists the calls the graph attributes to the target, then the unanswered calls of its name', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'f:target' });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['c:stale'],
      truncated: false,
      cursor: null,
      result: { target: TARGET, total: 14, attributed: 11, offset: 0, rows: TARGET_CALLERS },
    });
  });

  it('answers the same for the target named by its fqn, or by a re-export fqn', async () => {
    const byId = resultOf(await callersOf(fixed(PAYLOAD).source, { target: 'f:target' }));
    for (const target of [
      '`a.py`/target().',
      '`top.py`/target().',
      '`pkg/__init__.py`/target().',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one call per spelling
      expect(resultOf(await callersOf(fixed(PAYLOAD).source, { target }))).toStrictEqual(byId);
    }
  });

  it('never counts a call through an alias with two targets, nor one resolved elsewhere', async () => {
    const ids = idsOf(await callersOf(fixed(PAYLOAD).source, { target: 'f:target' }));
    expect(ids).not.toContain('c:fork');
    expect(ids).not.toContain('c:else');
    // Through a re-export of f:other: S:other is defined, so its own ALIAS_OF is not followed.
    expect(ids).not.toContain('c:viaOther');
    // Unanswered calls of another name: another case, or a name that only holds 'target'.
    expect(ids).not.toContain('c:u3');
    expect(ids).not.toContain('c:near1');
    expect(ids).not.toContain('c:near2');
  });

  it('answers callers of a same-named declaration by its own SYMBOL, the unanswered calls alike', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'f:other' });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        target: {
          id: 'f:other',
          name: 'target',
          kind: 'function',
          fqn: '`c.py`/target().',
          file: 'c.py',
        },
        total: 6,
        attributed: 3,
        offset: 0,
        rows: [
          callerRow('c:amb', 'b.py', '12:4-12:12', { resolution: 'ambiguous', caller: CALLER2 }),
          callerRow('c:else', 'b.py', '14:4-14:12', { caller: CALLER2 }),
          callerRow('c:viaOther', 'b.py', '23:4-23:12', {
            via: '`d.py`/target().',
            caller: CALLER2,
          }),
          ...TARGET_CALLERS.filter((r) => !r.attributed),
        ],
      },
    });
  });

  it('names a re-export target by the fqn given, answering for the symbol it stands for', async () => {
    // S:loop1 stands for S:loop2; c:loop calls S:loop1.
    const env = await callersOf(fixed(PAYLOAD).source, { target: '`l1.py`/x().' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: '`l1.py`/x().', file: null },
      total: 1,
      attributed: 1,
      offset: 0,
      rows: [
        callerRow('c:loop', 'b.py', '18:4-18:8', {
          callee_name: 'x',
          via: '`l1.py`/x().',
          caller: CALLER2,
        }),
      ],
    });
  });

  it('answers callers of a SYMBOL no declaration defines: the alias with two targets', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: '`fork.py`/target().' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: '`fork.py`/target().', file: null },
      total: 1,
      attributed: 1,
      offset: 0,
      rows: [callerRow('c:fork', 'b.py', '13:4-13:12', { caller: CALLER2 })],
    });
  });

  it('answers callers of an external symbol as external, with no unanswered calls', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'site:python-stdlib`len().' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: 'site:python-stdlib`len().', file: null },
      total: 1,
      attributed: 1,
      offset: 0,
      rows: [
        callerRow('c:len', 'b.py', '17:4-17:12', {
          callee_name: 'len',
          args_count: 1,
          resolution: 'external',
          reason: 'builtin',
          caller: CALLER2,
        }),
      ],
    });
  });

  it('lists only unanswered calls of its name for a declaration without a SYMBOL', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'k:Widget' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: 'k:Widget', name: 'Widget', kind: 'class', fqn: null, file: 'a.py' },
      total: 1,
      attributed: 0,
      offset: 0,
      rows: [
        callerRow('c:Widget', 'a.py', '36:0-36:8', {
          callee_name: 'Widget',
          kind: 'new',
          resolution: 'unresolved',
          reason: 'no-definition',
          attributed: false,
          caller: MODA,
        }),
      ],
    });
  });

  it('lists no unanswered call for a module, whatever the calls are named', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'm:a' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: 'm:a', name: 'a', kind: 'module', fqn: '`a.py`/', file: 'a.py' },
      total: 0,
      attributed: 0,
      offset: 0,
      rows: [],
    });
  });

  it('gives a call with no IN_SCOPE edge a null caller', async () => {
    const env = await callersOf(fixed(PAYLOAD).source, { target: 'f:caller1' });
    expect(resultOf(env)['rows']).toStrictEqual([
      callerRow('c:top', 'a.py', '38:0-38:9', { callee_name: 'caller1' }),
    ]);
  });

  it.each([['nope'], ['target'], ['F:TARGET'], ['`a.py`/target()']])(
    'answers a target the graph holds nothing for (%j) with target null and no row, not an error',
    async (target) => {
      const env = await callersOf(fixed(PAYLOAD).source, { target });
      expect(env).toStrictEqual({
        status: 'ready',
        partial: false,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: { target: null, total: 0, attributed: 0, offset: 0, rows: [] },
      });
    },
  );
});

const TARGET_DECL = { id: 'f:target', name: 'target', kind: 'function', file: 'a.py' };
const OTHER_DECL = { id: 'f:other', name: 'target', kind: 'function', file: 'c.py' };

const calleeRow = (
  id: string,
  file: string,
  range: string | null,
  over: Record<string, unknown> = {},
) => ({
  id,
  file,
  range,
  callee_name: 'target',
  receiver_text: null,
  kind: 'call',
  args_count: 0,
  status: 'ready',
  stale: false,
  resolution: 'resolved',
  reason: null,
  callees: [],
  ...over,
});
const to = (
  fqn: string,
  declaration: Record<string, unknown> | null,
  resolution = 'resolved',
  reason: string | null = null,
) => ({ fqn, resolution, reason, declaration });

describe('callees_of', () => {
  it('lists a body’s own calls in source order, not a nested function’s', async () => {
    const env = await calleesOf(fixed(PAYLOAD).source, { target: 'f:caller1' });
    expect(env).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        target: {
          id: 'f:caller1',
          name: 'caller1',
          kind: 'function',
          fqn: '`b.py`/caller1().',
          file: 'b.py',
        },
        total: 2,
        offset: 0,
        rows: [
          calleeRow('c:d3', 'b.py', '7:4-7:9', {
            callees: [to('`pkg/__init__.py`/target().', TARGET_DECL)],
          }),
          calleeRow('c:d2', 'b.py', '7:10-7:18', {
            callees: [to('`a.py`/target().', TARGET_DECL)],
          }),
        ],
      },
    });
  });

  it('gives each call its answer: candidates, external, unresolved with why, aliases followed or not', async () => {
    const env = await calleesOf(fixed(PAYLOAD).source, { target: 'f:caller2' });
    expect(env.stale_nodes).toStrictEqual(['c:stale']);
    expect(resultOf(env)).toStrictEqual({
      target: { id: 'f:caller2', name: 'caller2', kind: 'function', fqn: null, file: 'b.py' },
      total: 9,
      offset: 0,
      rows: [
        calleeRow('c:amb', 'b.py', '12:4-12:12', {
          resolution: 'ambiguous',
          callees: [
            to('`c.py`/target().', OTHER_DECL, 'ambiguous'),
            to('`a.py`/target().', TARGET_DECL, 'ambiguous', 'wildcard'),
          ],
        }),
        calleeRow('c:fork', 'b.py', '13:4-13:12', { callees: [to('`fork.py`/target().', null)] }),
        calleeRow('c:else', 'b.py', '14:4-14:12', {
          callees: [to('`c.py`/target().', OTHER_DECL)],
        }),
        calleeRow('c:u1', 'b.py', '15:4-15:20', {
          receiver_text: 'self.svc',
          resolution: 'unresolved',
          reason: 'receiver-unknown',
        }),
        calleeRow('c:u3', 'b.py', '16:4-16:10', {
          callee_name: 'Target',
          resolution: 'unresolved',
          reason: 'no-definition',
        }),
        calleeRow('c:len', 'b.py', '17:4-17:12', {
          callee_name: 'len',
          args_count: 1,
          resolution: 'external',
          reason: 'builtin',
          callees: [to('site:python-stdlib`len().', null, 'external', 'builtin')],
        }),
        calleeRow('c:loop', 'b.py', '18:4-18:8', {
          callee_name: 'x',
          callees: [to('`l1.py`/x().', null)],
        }),
        calleeRow('c:stale', 'b.py', '22:4-22:12', {
          stale: true,
          callees: [to('`a.py`/target().', TARGET_DECL)],
        }),
        // S:reOther stands for S:other, defined: never followed on to S:target.
        calleeRow('c:viaOther', 'b.py', '23:4-23:12', {
          callees: [to('`d.py`/target().', OTHER_DECL)],
        }),
      ],
    });
  });

  it('lists a module body’s calls, a two-hop re-export reaching its declaration', async () => {
    const env = await calleesOf(fixed(PAYLOAD).source, { target: '`a.py`/' });
    expect(resultOf(env)['rows']).toStrictEqual([
      calleeRow('c:d4', 'a.py', '20:0-20:8', { callees: [to('`top.py`/target().', TARGET_DECL)] }),
      calleeRow('c:u2', 'a.py', '25:0-25:9', { resolution: 'dynamic', reason: 'unsupported-kind' }),
      calleeRow('c:Widget', 'a.py', '36:0-36:8', {
        callee_name: 'Widget',
        kind: 'new',
        resolution: 'unresolved',
        reason: 'no-definition',
      }),
    ]);
  });

  it('orders a body’s calls by start position, then id, a null or unparsable range last', async () => {
    const env = await calleesOf(fixed(PAYLOAD).source, { target: 'f:inner' });
    const toTarget = [to('`a.py`/target().', TARGET_DECL)];
    expect(resultOf(env)['rows']).toStrictEqual([
      calleeRow('c:chain1', 'b.py', '6:8-6:25', { receiver_text: 'target()', callees: toTarget }),
      calleeRow('c:d1', 'b.py', '6:8-6:16', { callees: toTarget }),
      calleeRow('c:badrange', 'b.py', 'line 6', { callees: toTarget }),
      calleeRow('c:norange', 'b.py', null, { callees: toTarget }),
    ]);
  });

  it('gives a call with two CALLS edges both callees, its answer the first edge’s', async () => {
    const env = await calleesOf(fixed(PAYLOAD).source, { target: 'm:b' });
    expect(resultOf(env)['rows']).toStrictEqual([
      calleeRow('c:modname', 'b.py', '21:0-21:3', {
        callee_name: 'a',
        resolution: 'unresolved',
        reason: 'no-definition',
      }),
      calleeRow('c:twice', 'b.py', '40:0-40:8', {
        callees: [
          to('`pkg/__init__.py`/target().', TARGET_DECL),
          to('`a.py`/target().', TARGET_DECL, 'ambiguous', 'wildcard'),
        ],
      }),
    ]);
  });

  it('lists no call for a declaration no call is scoped to, nor for a SYMBOL without one', async () => {
    const widget = await calleesOf(fixed(PAYLOAD).source, { target: 'k:Widget' });
    expect(resultOf(widget)).toStrictEqual({
      target: { id: 'k:Widget', name: 'Widget', kind: 'class', fqn: null, file: 'a.py' },
      total: 0,
      offset: 0,
      rows: [],
    });
    const len = await calleesOf(fixed(PAYLOAD).source, { target: 'site:python-stdlib`len().' });
    expect(resultOf(len)).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: 'site:python-stdlib`len().', file: null },
      total: 0,
      offset: 0,
      rows: [],
    });
    const none = await calleesOf(fixed(PAYLOAD).source, { target: 'nope' });
    expect(none.error).toBeUndefined();
    expect(resultOf(none)).toStrictEqual({ target: null, total: 0, offset: 0, rows: [] });
  });
});

// 60 resolved calls of hot (lines 10 to 69), and one unanswered call of its name on line 1.
const MANY: GraphPayload = {
  seq: -1,
  nodes: [
    fileNode('m.py'),
    method('t', 'hot', 'm.py', '1:0-2:0'),
    symbol('S:hot', '`m.py`/hot().'),
    call('u', 'm.py', '1:0-1:5', 'hot', { resolution_status: 'unresolved' }),
    ...Array.from({ length: 60 }, (_, i) =>
      call(
        `k${String(i).padStart(2, '0')}`,
        'm.py',
        `${String(i + 10)}:0-${String(i + 10)}:5`,
        'hot',
      ),
    ),
  ],
  edges: [
    edge('t', 'DEFINES', 'S:hot'),
    ...Array.from({ length: 60 }, (_, i) =>
      edge(`k${String(i).padStart(2, '0')}`, 'CALLS', 'S:hot', resolved),
    ),
  ],
};
const MANY_IDS = [...Array.from({ length: 60 }, (_, i) => `k${String(i).padStart(2, '0')}`), 'u'];

describe('paging', () => {
  it(`pages ${String(CALLS_DEFAULT_LIMIT)} rows by default, attributed counting the whole answer`, async () => {
    expect(CALLS_DEFAULT_LIMIT).toBe(50);
    const env = await callersOf(fixed(MANY).source, { target: 't' });
    expect(idsOf(env)).toStrictEqual(MANY_IDS.slice(0, 50));
    expect(resultOf(env)).toMatchObject({ total: 61, attributed: 60, offset: 0 });
    expect(env.truncated).toBe(true);
    expect(typeof env.cursor).toBe('string');
  });

  it('continues with the cursor at another limit, the unanswered row last', async () => {
    const first = await callersOf(fixed(MANY).source, { target: 't' });
    const next = await callersOf(fixed(MANY).source, {
      target: 't',
      limit: 20,
      cursor: String(first.cursor),
    });
    expect(next.error).toBeUndefined();
    expect(idsOf(next)).toStrictEqual(MANY_IDS.slice(50));
    expect(resultOf(next)).toMatchObject({ total: 61, attributed: 60, offset: 50 });
    expect(next.truncated).toBe(false);
  });

  it('refuses a cursor made for another target, or by the other tool, as cursor-invalid', async () => {
    const first = await callersOf(fixed(MANY).source, { target: 't', limit: 5 });
    const cursor = String(first.cursor);
    const other = await callersOf(fixed(MANY).source, { target: '`m.py`/hot().', cursor });
    const refusal = {
      code: 'cursor-invalid',
      message: 'the cursor belongs to another call: repeat the arguments that produced it',
    };
    expect(other.error).toStrictEqual(refusal);
    const tool = await calleesOf(fixed(MANY).source, { target: 't', cursor });
    expect(tool.error).toStrictEqual(refusal);
    expect(tool.result).toBeNull();
  });

  it('refuses a cursor whose answer changed as cursor-stale', async () => {
    const first = await callersOf(fixed(MANY).source, { target: 't', limit: 5 });
    const grown: GraphPayload = {
      seq: -1,
      nodes: [...MANY.nodes, call('k99', 'm.py', '2:0-2:5', 'hot')],
      edges: [...MANY.edges, edge('k99', 'CALLS', 'S:hot', resolved)],
    };
    const env = await callersOf(fixed(grown).source, {
      target: 't',
      limit: 5,
      cursor: String(first.cursor),
    });
    expect(env.error).toStrictEqual({
      code: 'cursor-stale',
      message: 'the graph changed since the cursor was issued: call again without it',
    });
  });

  it('cuts a page at the default token budget', async () => {
    const wide = 'r'.repeat(3000);
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode('m.py'),
        method('t', 'hot', 'm.py', '1:0-2:0'),
        symbol('S:hot', '`m.py`/hot().'),
        ...Array.from({ length: 30 }, (_, i) =>
          call(
            `w${String(i).padStart(2, '0')}`,
            'm.py',
            `${String(i + 10)}:0-${String(i + 10)}:5`,
            'hot',
            {
              receiver_text: wide,
            },
          ),
        ),
      ],
      edges: [
        edge('t', 'DEFINES', 'S:hot'),
        ...Array.from({ length: 30 }, (_, i) =>
          edge(`w${String(i).padStart(2, '0')}`, 'CALLS', 'S:hot', resolved),
        ),
      ],
    };
    // The rows by the doc's shape; the page takes them while their tokensOf sum stays within 8000.
    const rows = Array.from({ length: 30 }, (_, i) =>
      callerRow(
        `w${String(i).padStart(2, '0')}`,
        'm.py',
        `${String(i + 10)}:0-${String(i + 10)}:5`,
        {
          callee_name: 'hot',
          receiver_text: wide,
        },
      ),
    );
    let fit = 0;
    let used = 0;
    for (const r of rows) {
      if (fit > 0 && used + tokensOf(r) > 8000) break;
      used += tokensOf(r);
      fit += 1;
    }
    expect(fit).toBeLessThan(30);
    const env = await callersOf(fixed(payload).source, { target: 't' });
    expect(resultOf(env)['rows']).toStrictEqual(rows.slice(0, fit));
    expect(env.truncated).toBe(true);
  });

  it('pages callees_of, continuing with its cursor', async () => {
    const first = await calleesOf(fixed(PAYLOAD).source, { target: 'f:caller2', limit: 3 });
    expect(idsOf(first)).toStrictEqual(['c:amb', 'c:fork', 'c:else']);
    expect(first.truncated).toBe(true);
    // The stale row is on the next page: this one names none and is not partial.
    expect(first.stale_nodes).toStrictEqual([]);
    expect(first.partial).toBe(false);
    const next = await calleesOf(fixed(PAYLOAD).source, {
      target: 'f:caller2',
      cursor: String(first.cursor),
    });
    expect(idsOf(next)).toStrictEqual(['c:u1', 'c:u3', 'c:len', 'c:loop', 'c:stale', 'c:viaOther']);
    expect(resultOf(next)).toMatchObject({ offset: 3, total: 9 });
    expect(next.stale_nodes).toStrictEqual(['c:stale']);
    expect(next.partial).toBe(true);
  });

  it(`pages callees_of ${String(CALLS_DEFAULT_LIMIT)} rows by default`, async () => {
    const body: GraphPayload = {
      seq: -1,
      nodes: [...MANY.nodes, method('b', 'body', 'm.py', '1:0-80:0')],
      edges: [...MANY.edges, ...MANY_IDS.map((id) => edge(id, 'IN_SCOPE', 'b'))],
    };
    const env = await calleesOf(fixed(body).source, { target: 'b' });
    // u starts on line 1, before every k.
    expect(idsOf(env)).toStrictEqual(['u', ...MANY_IDS.slice(0, 49)]);
    expect(resultOf(env)).toMatchObject({ total: 61, offset: 0 });
    expect(env.truncated).toBe(true);
  });
});

/** A source in `state` whose read rejects with `reason`. */
const failing = (reason: unknown, state: GraphState = 'ready'): GraphSource => ({
  status: () => ({ ...READY, state }),
  read: () => Promise.reject(reason),
  query: () => Promise.resolve(null),
  analyzeConfig: () => null,
  close: () => Promise.resolve(),
});

describe.each([
  ['callers_of', callersOf],
  ['callees_of', calleesOf],
])('%s: failures and reads', (_name, tool) => {
  it('is read-failed with the message when the read rejects', async () => {
    expect((await tool(failing(new Error('socket closed')), { target: 't' })).error).toStrictEqual({
      code: 'read-failed',
      message: 'socket closed',
    });
    expect((await tool(failing(42), { target: 't' })).error).toStrictEqual({
      code: 'read-failed',
      message: '42',
    });
    // Under the state read first, whole.
    expect(await tool(failing(new Error('gone'), 'indexing'), { target: 't' })).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'gone' },
    });
  });

  it('is graph-unavailable with find_symbol’s messages when no graph is open', async () => {
    const indexing = fixed(null, { ...READY, state: 'indexing' });
    expect((await tool(indexing.source, { target: 't' })).error).toStrictEqual({
      code: 'graph-unavailable',
      message: 'no graph is open yet (state indexing)',
    });
    const failed = fixed(null, { ...READY, state: 'error', error: 'connect refused' });
    expect(await tool(failed.source, { target: 't' })).toStrictEqual({
      status: 'error',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open: connect refused' },
    });
  });

  it('answers under the state read before the read, reading the status once', async () => {
    let state: GraphState = 'indexing';
    let statuses = 0;
    const moving: GraphSource = {
      status: () => {
        statuses += 1;
        return { ...READY, state };
      },
      read: () => {
        state = 'ready';
        return Promise.resolve(PAYLOAD);
      },
      query: () => Promise.resolve(null),
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    };
    // f:caller1's answer has no stale row: partial comes from the state alone.
    const env = await tool(moving, { target: 'f:caller1' });
    expect(env.status).toBe('indexing');
    expect(env.partial).toBe(true);
    expect(env.stale_nodes).toStrictEqual([]);
    expect(statuses).toBe(1);
  });

  it('builds no index again for the same payload object', async () => {
    let reads = 0;
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return NODES;
      },
      get edges() {
        reads += 1;
        return EDGES;
      },
    };
    await tool(fixed(counted).source, { target: 'f:target' });
    const after = reads;
    expect(after).toBeGreaterThan(0);
    await callersOf(fixed(counted).source, { target: 'f:caller2' });
    await calleesOf(fixed(counted).source, { target: 'm:a' });
    expect(reads).toBe(after);
  });
});

// Post-implementation (sprint 90d sabotage gaps): each test fails on a mutant the frozen tests let
// through, and its expected values come from callers.ts's doc.
describe('callers_of: gaps sabotage found', () => {
  it('counts a call straight to the target SYMBOL when that SYMBOL sits in an alias cycle', async () => {
    // P1 and P2 alias each other, so P1 stands for P2 (followAliases) and P2 stands for P1. The
    // target `p1.py`/y(). names P1, standing for P2: q1 reaches P2 through P1, q2 calls P2 itself.
    const loop: GraphPayload = {
      seq: -1,
      nodes: [
        fileNode('q.py'),
        symbol('P1', '`p1.py`/y().'),
        symbol('P2', '`p2.py`/y().'),
        call('q1', 'q.py', '1:0-1:3', 'y'),
        call('q2', 'q.py', '2:0-2:3', 'y'),
      ],
      edges: [
        edge('P1', 'ALIAS_OF', 'P2'),
        edge('P2', 'ALIAS_OF', 'P1'),
        edge('q1', 'CALLS', 'P1', resolved),
        edge('q2', 'CALLS', 'P2', resolved),
      ],
    };
    const env = await callersOf(fixed(loop).source, { target: '`p1.py`/y().' });
    expect(resultOf(env)).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: '`p1.py`/y().', file: null },
      total: 2,
      attributed: 2,
      offset: 0,
      rows: [
        callerRow('q1', 'q.py', '1:0-1:3', { callee_name: 'y', via: '`p1.py`/y().' }),
        callerRow('q2', 'q.py', '2:0-2:3', { callee_name: 'y' }),
      ],
    });
  });

  it('names only the page’s stale rows: none on a first page that holds no stale row', async () => {
    const first = await callersOf(fixed(PAYLOAD).source, { target: 'f:target', limit: 2 });
    expect(idsOf(first)).toStrictEqual(['c:upper', 'c:d4']);
    expect(first.stale_nodes).toStrictEqual([]);
    expect(first.partial).toBe(false);
    expect(first.truncated).toBe(true);
  });
});

// Sprint 90e (controller decision 266; C-MCP I-6, I-27): over a graph holding a code FILE that is not
// ready, what that FILE would hold is missing, so the answer is partial and says why: the count and a
// pointer, never a path. An error FILE holds no code (C-STORE INV-26).
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

const codeFile = (path: string, data: Record<string, unknown>) => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', revision_id: 'R', version: 1, ...data },
});

/**
 * lib.py (ready) declares run; app.py (ready) calls it from main. svc.py, which on disk declares
 * serve and calls run from it, is the FILE `svc`; the graph holds neither serve nor its call.
 * README.md is no code FILE (no language).
 */
function withSvc(svc: Record<string, unknown>, ...more: Array<ReturnType<typeof codeFile>>) {
  const payload: GraphPayload = {
    seq: -1,
    nodes: [
      codeFile('lib.py', { status: 'ready' }),
      codeFile('app.py', { status: 'ready' }),
      codeFile('svc.py', svc),
      ...more,
      { id: 'file:README.md', type: 'FILE', data: { path: 'README.md', revision_id: 'R' } },
      method('f:run', 'run', 'lib.py', '1:0-2:0'),
      method('f:main', 'main', 'app.py', '1:0-5:0'),
      symbol('S:run', '`lib.py`/run().'),
      call('c:main', 'app.py', '2:4-2:9', 'run'),
    ],
    edges: [
      edge('f:run', 'DEFINES', 'S:run'),
      edge('c:main', 'IN_SCOPE', 'f:main'),
      edge('c:main', 'CALLS', 'S:run', resolved),
    ],
  };
  return fixed(payload).source;
}

const SVC_ERROR = { status: 'error', error_reason: 'internal: boom' };
const SERVE = '`svc.py`/serve().';

describe('callers_of: code FILEs that are not ready (sprint 90e)', () => {
  it('misses the caller an error FILE would hold, and is partial with not_ready', async () => {
    const env = await callersOf(withSvc(SVC_ERROR), { target: 'f:run' });
    // serve's call in svc.py is absent: main's alone.
    expect(idsOf(env)).toStrictEqual(['c:main']);
    expect(resultOf(env)).toMatchObject({ total: 1, attributed: 1 });
    expect(env.status).toBe('ready');
    expect(env.stale_nodes).toStrictEqual([]);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    expect(JSON.stringify(env)).not.toContain('svc.py');
  });

  it('stays whole on a graph whose code FILEs are all ready', async () => {
    const env = await callersOf(withSvc({ status: 'ready' }), { target: 'f:run' });
    expect(idsOf(env)).toStrictEqual(['c:main']);
    expect(env.partial).toBe(false);
    expect('not_ready' in env).toBe(false);
  });

  it('is partial with not_ready for a target the graph holds nothing for', async () => {
    const env = await callersOf(withSvc(SVC_ERROR), { target: SERVE });
    expect(resultOf(env)).toStrictEqual({
      target: null,
      total: 0,
      attributed: 0,
      offset: 0,
      rows: [],
    });
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it('counts every not-ready code FILE', async () => {
    const env = await callersOf(withSvc(SVC_ERROR, codeFile('busy.py', { status: 'stale' })), {
      target: 'f:run',
    });
    expect(env.not_ready).toStrictEqual({ code_files: 2, see: SEE });
  });

  it('adds no not_ready to a refusal (round two)', async () => {
    const env = await callersOf(withSvc(SVC_ERROR), { target: 'f:run', cursor: 'not-a-cursor' });
    expect(env.error?.code).toBe('cursor-invalid');
    expect('not_ready' in env).toBe(false);
  });
});

describe('callees_of: code FILEs that are not ready (sprint 90e)', () => {
  it('misses a target an error FILE would declare, and is partial with not_ready', async () => {
    const env = await calleesOf(withSvc(SVC_ERROR), { target: SERVE });
    expect(resultOf(env)).toStrictEqual({ target: null, total: 0, offset: 0, rows: [] });
    expect(env.status).toBe('ready');
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
    expect(JSON.stringify(env)).not.toContain('"svc.py"');
  });

  it('stays whole when the same FILE is ready: the target is simply not declared', async () => {
    const env = await calleesOf(withSvc({ status: 'ready' }), { target: SERVE });
    expect(resultOf(env)).toStrictEqual({ target: null, total: 0, offset: 0, rows: [] });
    expect(env.partial).toBe(false);
    expect('not_ready' in env).toBe(false);
  });

  it('adds no not_ready to a refusal (round two)', async () => {
    const env = await calleesOf(withSvc(SVC_ERROR), { target: 'f:main', cursor: 'not-a-cursor' });
    expect(env.error?.code).toBe('cursor-invalid');
    expect('not_ready' in env).toBe(false);
  });

  it('is partial when a callee was declared in an error FILE: its declaration reads null (round two)', async () => {
    // main also calls serve, resolved to serve's SYMBOL; svc.py is an error FILE, so the graph holds
    // no declaration for it, and the callee looks like an external one. partial and not_ready say why.
    const payload: GraphPayload = {
      seq: -1,
      nodes: [
        codeFile('app.py', { status: 'ready' }),
        codeFile('svc.py', SVC_ERROR),
        method('f:main', 'main', 'app.py', '1:0-5:0'),
        symbol('S:serve', SERVE),
        call('c:serve', 'app.py', '3:4-3:11', 'serve'),
      ],
      edges: [edge('c:serve', 'IN_SCOPE', 'f:main'), edge('c:serve', 'CALLS', 'S:serve', resolved)],
    };
    const env = await calleesOf(fixed(payload).source, { target: 'f:main' });
    expect(idsOf(env)).toStrictEqual(['c:serve']);
    expect(resultOf(env)['rows']).toMatchObject([
      {
        resolution: 'resolved',
        callees: [{ fqn: SERVE, resolution: 'resolved', reason: null, declaration: null }],
      },
    ]);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it('is partial for a target in a ready file too: the graph is read whole', async () => {
    const env = await calleesOf(withSvc({}), { target: 'f:main' });
    expect(idsOf(env)).toStrictEqual(['c:main']);
    // svc.py has a language and no status: unparsed, not ready.
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });
});

// Loop 13 decision 596, ruling 5: until the readers' unit (13O-b), a use of a function as a value
// changes no answer: a REFERENCES edge is no call, and hides none.
describe('REFERENCES edges change neither answer', () => {
  const place = { line: 11, column: 4, status: 'resolved' };
  const USED: GraphPayload = {
    ...PAYLOAD,
    edges: [
      ...PAYLOAD.edges,
      edge('f:caller2', 'REFERENCES', 'S:target', place),
      edge('m:b', 'REFERENCES', 'S:target', { ...place, line: 1 }),
      edge('f:caller1', 'REFERENCES', 'S:other', place),
    ],
  };

  it('callers_of and callees_of answer as without them', async () => {
    const asked = ['f:target', 'f:other', 'f:caller1', 'f:caller2'];
    const answers = async (payload: GraphPayload) =>
      Promise.all(
        asked.flatMap((target) => [
          callersOf(fixed(payload).source, { target }),
          calleesOf(fixed(payload).source, { target }),
        ]),
      );
    const before = await answers(PAYLOAD);
    expect(before.map((env) => Number(resultOf(env)['total'])).some((n) => n > 0)).toBe(true);
    expect(await answers(USED)).toStrictEqual(before);
  });
});
