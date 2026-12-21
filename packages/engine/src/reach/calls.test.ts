// The call index, followAliases and resolveTarget (U10.1 part 1c, C-MCP I-22, I-23). Expected values
// follow calls.ts's field rules and graph-index.ts's staleness rule, read off the hand-built payloads.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { callIndexOf, followAliases, resolveTarget } from './calls';
import type { CallIndex, CallSite } from './calls';
import { indexOf } from './graph-index';

const FILE = { id: 'file:a.py', type: 'FILE', data: { path: 'a.py', revision_id: 'R' } };
// A FILE with no revision.
const NOREV = { id: 'file:n.py', type: 'FILE', data: { path: 'n.py' } };
const at = (file: string, extra: Record<string, unknown> = {}) => ({
  file,
  revision_id: 'R',
  status: 'ready',
  ...extra,
});

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [
    FILE,
    NOREV,
    { id: 'm', type: 'MODULE', data: { name: 'a', ...at('a.py') } },
    { id: 'f', type: 'METHOD', data: { name: 'f', kind: 'function', ...at('a.py') } },
    { id: 'g', type: 'METHOD', data: { name: 'g', kind: 'function', ...at('a.py') } },
    { id: 'p', type: 'PARAM', data: { name: 'x', ...at('a.py') } },
    { id: 'S:nofqn', type: 'SYMBOL', data: {} },
    { id: 'S:f', type: 'SYMBOL', data: { fqn: '`a.py`/f().' } },
    { id: 'S:f2', type: 'SYMBOL', data: { fqn: '`a.py`/f().' } },
    { id: 'S:p', type: 'SYMBOL', data: { fqn: '`a.py`/f().(x)' } },
    { id: 'S:ext', type: 'SYMBOL', data: { fqn: 'site:python-stdlib`len().' } },
    { id: 'S:al', type: 'SYMBOL', data: { fqn: '`b.py`/f().' } },
    {
      id: 'c1',
      type: 'CALL',
      data: {
        callee_name: 'f',
        receiver_text: 'self',
        kind: 'call',
        args_count: 2,
        range: '5:4-5:9',
        ...at('a.py'),
      },
    },
    // Every field of the wrong type: null, never coerced.
    {
      id: 'c2',
      type: 'CALL',
      data: {
        callee_name: 7,
        receiver_text: null,
        kind: 3,
        args_count: '2',
        range: 9,
        file: 'a.py',
        revision_id: 'R',
        status: 1,
        resolution_status: 'unresolved',
        resolution_reason: 'receiver-unknown',
      },
    },
    { id: 'c3', type: 'CALL', data: { callee_name: 'old', ...at('a.py', { revision_id: 'OLD' }) } },
    {
      id: 'c4',
      type: 'CALL',
      data: { callee_name: 'busy', ...at('a.py', { status: 'indexing' }) },
    },
    { id: 'c5', type: 'CALL', data: { callee_name: 'nofile', ...at('b.py') } },
    { id: 'c6', type: 'CALL', data: { callee_name: 'norev', file: 'a.py', status: 'ready' } },
    // Neither the call nor its FILE has a revision: two missing revisions are not equal ones.
    { id: 'c8', type: 'CALL', data: { callee_name: 'bothnorev', file: 'n.py', status: 'ready' } },
    // Not call sites: no string file, and not a CALL.
    { id: 'c7', type: 'CALL', data: { callee_name: 'nowhere', revision_id: 'R' } },
    { id: 'n', type: 'CALLX', data: { callee_name: 'n', ...at('a.py') } },
  ],
  edges: [
    // symbolOf skips a SYMBOL without a string fqn; declarationOf does not.
    { source: 'f', target: 'S:nofqn', type: 'DEFINES' },
    { source: 'f', target: 'S:f', type: 'DEFINES' },
    { source: 'g', target: 'S:f', type: 'DEFINES' },
    // A PARAM is not a declaration; a missing target is no SYMBOL.
    { source: 'p', target: 'S:p', type: 'DEFINES' },
    { source: 'm', target: 'missing', type: 'DEFINES' },
    { source: 'S:al', target: 'S:f', type: 'ALIAS_OF' },
    { source: 'S:al', target: 'S:al', type: 'ALIAS_OF' },
    { source: 'S:al', target: 'file:a.py', type: 'ALIAS_OF' },
    { source: 'S:al', target: 'S:ext', type: 'ALIAS_OF' },
    { source: 'c1', target: 'g', type: 'IN_SCOPE' },
    { source: 'c1', target: 'f', type: 'IN_SCOPE' },
    { source: 'c1', target: 'S:f', type: 'CALLS', data: { status: 'resolved', confidence: 0.9 } },
    { source: 'c1', target: 'nowhere', type: 'CALLS', data: { status: 'resolved' } },
    { source: 'c1', target: 'f', type: 'CALLS', data: { status: 'resolved' } },
    {
      source: 'c1',
      target: 'S:ext',
      type: 'CALLS',
      data: { status: 'external', reason: 'builtin' },
    },
    { source: 'c2', target: 'S:nofqn', type: 'CALLS', data: { status: 5, reason: 6 } },
    // An edge of another type from a call is neither a scope nor an answer.
    { source: 'c3', target: 'S:f', type: 'HAS_CALL' },
  ],
};

const site = (over: Partial<CallSite> & { id: string }): CallSite => ({
  file: 'a.py',
  range: null,
  callee_name: null,
  receiver_text: null,
  kind: null,
  args_count: null,
  status: 'ready',
  stale: false,
  resolution_status: null,
  resolution_reason: null,
  scope: null,
  edges: [],
  ...over,
});

describe('callIndexOf: call sites', () => {
  it('reads every CALL with a string file, in payload order, field by field', () => {
    expect(callIndexOf(PAYLOAD).calls).toStrictEqual([
      site({
        id: 'c1',
        range: '5:4-5:9',
        callee_name: 'f',
        receiver_text: 'self',
        kind: 'call',
        args_count: 2,
        scope: 'g',
        edges: [
          { symbol: 'S:f', fqn: '`a.py`/f().', resolution: 'resolved', reason: null },
          {
            symbol: 'S:ext',
            fqn: 'site:python-stdlib`len().',
            resolution: 'external',
            reason: 'builtin',
          },
        ],
      }),
      site({
        id: 'c2',
        status: null,
        resolution_status: 'unresolved',
        resolution_reason: 'receiver-unknown',
        edges: [{ symbol: 'S:nofqn', fqn: null, resolution: null, reason: null }],
      }),
      site({ id: 'c3', callee_name: 'old', stale: true }),
      site({ id: 'c4', callee_name: 'busy', status: 'indexing', stale: true }),
      site({ id: 'c5', callee_name: 'nofile', file: 'b.py', stale: true }),
      site({ id: 'c6', callee_name: 'norev', stale: true }),
      site({ id: 'c8', callee_name: 'bothnorev', file: 'n.py', stale: true }),
    ]);
  });

  it('is stale only by the reconciliation rule, as a declaration is', () => {
    const stale = new Map(callIndexOf(PAYLOAD).calls.map((c) => [c.id, c.stale]));
    expect(Object.fromEntries(stale)).toStrictEqual({
      c1: false,
      c2: false,
      c3: true,
      c4: true,
      c5: true,
      c6: true,
      c8: true,
    });
  });
});

// Built in each test, so that each fails on its own while the index is a stub.
const payloadIndex = (): CallIndex => callIndexOf(PAYLOAD);

describe('callIndexOf: the symbol links', () => {
  it('holds the declarations of indexOf, by id', () => {
    const decls = indexOf(PAYLOAD).declarations;
    expect([...payloadIndex().declarations.keys()]).toStrictEqual(['m', 'f', 'g']);
    for (const d of decls) expect(payloadIndex().declarations.get(d.id)).toBe(d);
  });

  it('gives a declaration its first DEFINES SYMBOL with a string fqn, and a SYMBOL its first declaration', () => {
    expect(Object.fromEntries(payloadIndex().symbolOf)).toStrictEqual({ f: 'S:f', g: 'S:f' });
    expect(Object.fromEntries(payloadIndex().declarationOf)).toStrictEqual({
      'S:nofqn': 'f',
      'S:f': 'f',
    });
  });

  it('keys each fqn to the first SYMBOL that carries it', () => {
    expect(Object.fromEntries(payloadIndex().symbolByFqn)).toStrictEqual({
      '`a.py`/f().': 'S:f',
      '`a.py`/f().(x)': 'S:p',
      'site:python-stdlib`len().': 'S:ext',
      '`b.py`/f().': 'S:al',
    });
  });

  it('lists an alias its ALIAS_OF targets that are other SYMBOL nodes, in payload order', () => {
    expect(Object.fromEntries(payloadIndex().aliasOf)).toStrictEqual({ 'S:al': ['S:f', 'S:ext'] });
  });
});

describe('callIndexOf: two SYMBOL nodes with one id (R9)', () => {
  it('reads the id through the first SYMBOL node with it, for symbolFqn and a CALLS edge', () => {
    const index = callIndexOf({
      seq: -1,
      nodes: [
        { id: 'c', type: 'CALL', data: { file: 'x.py' } },
        { id: 'S', type: 'SYMBOL', data: { fqn: 'first' } },
        { id: 'S', type: 'SYMBOL', data: { fqn: 'second' } },
        { id: 'N', type: 'SYMBOL', data: {} },
        { id: 'N', type: 'SYMBOL', data: { fqn: 'later' } },
      ],
      edges: [{ source: 'c', target: 'S', type: 'CALLS' }],
    });
    expect(Object.fromEntries(index.symbolFqn)).toStrictEqual({ S: 'first', N: null });
    expect(index.calls[0]?.edges.map((e) => e.fqn)).toStrictEqual(['first']);
  });
});

describe('callIndexOf: once per payload object', () => {
  it('returns the same index for the same payload, and builds it once', () => {
    let reads = 0;
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return PAYLOAD.nodes;
      },
      get edges() {
        reads += 1;
        return PAYLOAD.edges;
      },
    };
    const first = callIndexOf(counted);
    const after = reads;
    expect(after).toBeGreaterThan(0);
    expect(callIndexOf(counted)).toBe(first);
    expect(reads).toBe(after);
    expect(callIndexOf({ ...PAYLOAD })).not.toBe(callIndexOf(PAYLOAD));
  });
});

// D is defined; A1 and A2 re-export it; F has two targets; E is bare; L1 and L2 loop; X re-exports
// E; Z names itself; D2 is defined and also points at D; V re-exports D2, and W re-exports V.
const sym = (id: string) => ({ id, type: 'SYMBOL', data: { fqn: `fqn:${id}` } });
const ALIASES: GraphPayload = {
  seq: -1,
  nodes: [
    FILE,
    { id: 'd', type: 'METHOD', data: { name: 'd', kind: 'function', ...at('a.py') } },
    { id: 'd2', type: 'METHOD', data: { name: 'd2', kind: 'function', ...at('a.py') } },
    { id: 'n', type: 'TYPE_DECL', data: { name: 'N', kind: 'class', ...at('a.py') } },
    ...['D', 'D2', 'A1', 'A2', 'F', 'E', 'L1', 'L2', 'X', 'Z', 'V', 'W'].map(sym),
    // A SYMBOL whose fqn is a declaration's id.
    { id: 'Y', type: 'SYMBOL', data: { fqn: 'd2' } },
  ],
  edges: [
    { source: 'd', target: 'D', type: 'DEFINES' },
    { source: 'd2', target: 'D2', type: 'DEFINES' },
    { source: 'D2', target: 'D', type: 'ALIAS_OF' },
    { source: 'A1', target: 'D', type: 'ALIAS_OF' },
    { source: 'A2', target: 'A1', type: 'ALIAS_OF' },
    { source: 'F', target: 'D', type: 'ALIAS_OF' },
    { source: 'F', target: 'E', type: 'ALIAS_OF' },
    { source: 'L1', target: 'L2', type: 'ALIAS_OF' },
    { source: 'L2', target: 'L1', type: 'ALIAS_OF' },
    { source: 'X', target: 'E', type: 'ALIAS_OF' },
    { source: 'Z', target: 'Z', type: 'ALIAS_OF' },
    { source: 'V', target: 'D2', type: 'ALIAS_OF' },
    { source: 'W', target: 'V', type: 'ALIAS_OF' },
  ],
};

const aliasIndex = (): CallIndex => callIndexOf(ALIASES);
const decl = (id: string) => indexOf(ALIASES).declarations.find((d) => d.id === id) ?? null;
const D = { id: 'd', name: 'd', kind: 'function', fqn: 'fqn:D', file: 'a.py' };

describe('followAliases', () => {
  it.each([
    ['D', 'D', 'a defined symbol is itself'],
    ['D2', 'D2', 'a defined symbol is itself, even with an ALIAS_OF'],
    ['A1', 'D', 'one hop'],
    ['A2', 'D', 'two hops'],
    ['F', 'F', 'two targets: ambiguous, itself'],
    ['E', 'E', 'no target: itself'],
    ['X', 'E', 'a hop to a bare symbol'],
    ['L1', 'L2', 'a cycle stops before the visited symbol'],
    ['L2', 'L1', 'the same cycle from its other end'],
    ['Z', 'Z', 'a self alias is no target'],
    ['V', 'D2', 'a hop stops at a defined symbol, though it has an ALIAS_OF'],
    ['W', 'D2', 'two hops, stopping at the defined symbol'],
    ['nope', 'nope', 'a symbol not in the index'],
  ])('%s stands for %s (%s)', (from, to) => {
    expect(followAliases(aliasIndex(), from)).toBe(to);
  });
});

describe('resolveTarget', () => {
  it('names a declaration by its id, with its SYMBOL', () => {
    expect(resolveTarget(aliasIndex(), 'd')).toStrictEqual({
      target: D,
      declaration: decl('d'),
      symbol: 'D',
    });
  });

  it('names a declaration by its SYMBOL fqn, and through a re-export by the re-export fqn', () => {
    const byFqn = { target: D, declaration: decl('d'), symbol: 'D' };
    expect(resolveTarget(aliasIndex(), 'fqn:D')).toStrictEqual(byFqn);
    expect(resolveTarget(aliasIndex(), 'fqn:A2')).toStrictEqual(byFqn);
  });

  it('names a SYMBOL no declaration defines by its fqn alone', () => {
    expect(resolveTarget(aliasIndex(), 'fqn:F')).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: 'fqn:F', file: null },
      declaration: null,
      symbol: 'F',
    });
    // The fqn printed is the one given, not the fqn of the symbol it stands for.
    expect(resolveTarget(aliasIndex(), 'fqn:X')).toStrictEqual({
      target: { id: null, name: null, kind: null, fqn: 'fqn:X', file: null },
      declaration: null,
      symbol: 'E',
    });
  });

  it('names through re-exports the declaration of the first defined symbol reached', () => {
    const d2 = {
      target: { id: 'd2', name: 'd2', kind: 'function', fqn: 'fqn:D2', file: 'a.py' },
      declaration: decl('d2'),
      symbol: 'D2',
    };
    expect(resolveTarget(aliasIndex(), 'fqn:V')).toStrictEqual(d2);
    expect(resolveTarget(aliasIndex(), 'fqn:W')).toStrictEqual(d2);
  });

  it('names a declaration without a SYMBOL, with no symbol', () => {
    expect(resolveTarget(aliasIndex(), 'n')).toStrictEqual({
      target: { id: 'n', name: 'N', kind: 'class', fqn: null, file: 'a.py' },
      declaration: decl('n'),
      symbol: null,
    });
  });

  it('takes a declaration id before an fqn that spells the same', () => {
    expect(resolveTarget(aliasIndex(), 'd2')?.declaration).toBe(decl('d2'));
    expect(resolveTarget(aliasIndex(), 'd2')?.symbol).toBe('D2');
  });

  it.each([['D'], ['fqn:d'], ['FQN:D'], ['fqn:'], ['d '], ['N'], ['']])(
    'names nothing for %j: exact ids and fqns only, never a node id of a SYMBOL',
    (input) => {
      expect(resolveTarget(aliasIndex(), input)).toBeNull();
    },
  );
});
