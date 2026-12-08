// reply-cap.ts (BMO-203, C-STORE INV-31; controller decisions 353, 353a). Expected values come from
// the module's doc comments (the spec) and from FalkorDB v4.20.4's replies as measured for the S1
// checkpoint (GRAPH.CONFIG GET answers ['RESULTSET_SIZE', 50]; db.meta.stats() answers one row of
// labels, relTypes, nodeCount, relCount, labelCount, relTypeCount, propertyKeyCount), never from a
// run of the code under test.

import { describe, expect, it } from 'vitest';
import { storeErrorCode } from '../error';
import {
  assertUnderCap,
  checkReadAll,
  collectedRows,
  type GraphCounts,
  graphCountsOf,
  META_STATS,
  readReplyCap,
  RESULTSET_SIZE_COMMAND,
} from './reply-cap';

/** What `fn` threw, as [code, message]; fails the test when it returned. */
async function thrown(fn: () => unknown): Promise<[string | undefined, string]> {
  try {
    await fn();
  } catch (error) {
    return [storeErrorCode(error), error instanceof Error ? error.message : String(error)];
  }
  throw new Error('expected a throw');
}

/** A client whose raw() answers `reply` (or rejects with it, when `reject`), recording each call. */
function capClient(reply: unknown, reject = false) {
  const calls: (readonly string[])[] = [];
  return {
    calls,
    client: {
      async raw<T>(args: readonly string[]): Promise<T> {
        calls.push([...args]);
        if (reject) throw reply;
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake reply: whatever the test says
        return reply as T;
      },
    },
  };
}

const WHY =
  'cpg needs it because FalkorDB cuts every reply at RESULTSET_SIZE rows without saying so, and ' +
  'cpg must know an answer was not cut';

describe('the constants', () => {
  it('read the cap with GRAPH.CONFIG GET RESULTSET_SIZE and the counts with db.meta.stats()', () => {
    expect(RESULTSET_SIZE_COMMAND).toEqual(['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']);
    expect(META_STATS).toBe('CALL db.meta.stats()');
  });
});

describe('readReplyCap', () => {
  it.each([
    ['the flat pair (v4.20.4)', ['RESULTSET_SIZE', 50], 50],
    ['the nested pair', [['RESULTSET_SIZE', 50]], 50],
    ['the value as decimal digits', ['RESULTSET_SIZE', '10000'], 10_000],
    ['a cap of 2, the smallest cpg reads under', ['RESULTSET_SIZE', 2], 2],
    ['-1: no cap', ['RESULTSET_SIZE', -1], Number.POSITIVE_INFINITY],
    ['-1 as digits: no cap', ['RESULTSET_SIZE', '-1'], Number.POSITIVE_INFINITY],
    ['any negative: no cap', [['RESULTSET_SIZE', -7]], Number.POSITIVE_INFINITY],
  ])('%s', async (_what, reply, cap) => {
    const { client, calls } = capClient(reply);
    expect(await readReplyCap(client)).toBe(cap);
    expect(calls).toEqual([['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']]);
  });

  it.each([
    ['0', ['RESULTSET_SIZE', 0]],
    ["'0'", ['RESULTSET_SIZE', '0']],
    ['0 nested', [['RESULTSET_SIZE', 0]]],
  ])('a cap of %s refuses: no query could answer a row', async (_what, reply) => {
    expect(await thrown(() => readReplyCap(capClient(reply).client))).toEqual([
      'BACKEND',
      "FalkorDB's RESULTSET_SIZE is 0: it answers every query with no rows, so cpg cannot read " +
        "this graph (cpg never changes a server's RESULTSET_SIZE; the server's owner can raise it)",
    ]);
  });

  // Round two (review A6): a whole-set read answers up to 2 rows, one per UNION ALL branch.
  it.each([
    ['1', ['RESULTSET_SIZE', 1]],
    ["'1'", ['RESULTSET_SIZE', '1']],
    ['1 nested', [['RESULTSET_SIZE', 1]]],
  ])('a cap of %s refuses: a whole-set read answers up to 2 rows', async (_what, reply) => {
    expect(await thrown(() => readReplyCap(capClient(reply).client))).toEqual([
      'BACKEND',
      "FalkorDB's RESULTSET_SIZE is 1: cpg's reads answer up to 2 rows, one per UNION ALL branch, " +
        "so cpg cannot read this graph (cpg never changes a server's RESULTSET_SIZE; the server's " +
        'owner can raise it)',
    ]);
  });

  // Round two (review A5): a lost or timed-out connection keeps toStoreError's code, as any read's.
  it.each([
    ['a timed-out command: TIMEOUT', new Error('Query timed out'), 'TIMEOUT', 'Query timed out'],
    [
      'a reset socket: CONNECTION_LOST',
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      'CONNECTION_LOST',
      'read ECONNRESET',
    ],
    [
      'a closed socket: CONNECTION_LOST',
      new Error('Socket closed unexpectedly'),
      'CONNECTION_LOST',
      'Socket closed unexpectedly',
    ],
    [
      'a refusal toStoreError calls a dangling edge: still BACKEND',
      new Error('endpoint was not found'),
      'BACKEND',
      'endpoint was not found',
    ],
  ])('%s, naming the cap read', async (_what, failure, code, why) => {
    expect(await thrown(() => readReplyCap(capClient(failure, true).client))).toEqual([
      code,
      `cannot read FalkorDB's reply cap (GRAPH.CONFIG GET RESULTSET_SIZE): ${why}. ${WHY}`,
    ]);
  });

  it('a refused command refuses, naming the command, the reason and why cpg needs the cap', async () => {
    const refusal = new Error('ERR unknown subcommand');
    expect(await thrown(() => readReplyCap(capClient(refusal, true).client))).toEqual([
      'BACKEND',
      `cannot read FalkorDB's reply cap (GRAPH.CONFIG GET RESULTSET_SIZE): ERR unknown subcommand. ${WHY}`,
    ]);
    expect(await thrown(() => readReplyCap(capClient('NOPERM', true).client))).toEqual([
      'BACKEND',
      `cannot read FalkorDB's reply cap (GRAPH.CONFIG GET RESULTSET_SIZE): NOPERM. ${WHY}`,
    ]);
  });

  it.each([
    ['a status string', 'OK'],
    ['an empty list', []],
    ['the name alone', ['RESULTSET_SIZE']],
    ['another setting', ['TIMEOUT', 50]],
    ['the name in lower case', ['resultset_size', 50]],
    ['a third element', ['RESULTSET_SIZE', 50, 'x']],
    [
      'two nested pairs',
      [
        ['RESULTSET_SIZE', 50],
        ['TIMEOUT', 0],
      ],
    ],
    ['a fraction', ['RESULTSET_SIZE', 1.5]],
    ['a value past the safe integers', ['RESULTSET_SIZE', 2 ** 53]],
    ['digits past the safe integers', ['RESULTSET_SIZE', '9007199254740993']],
    // Round two (review B4): a negative value is no cap only when it is a safe integer.
    ['a negative fraction', ['RESULTSET_SIZE', -1.5]],
    ['a negative past the safe integers', ['RESULTSET_SIZE', -(2 ** 53)]],
    ['negative digits past the safe integers', ['RESULTSET_SIZE', '-9007199254740993']],
    ['no digits', ['RESULTSET_SIZE', 'abc']],
    ['an empty string', ['RESULTSET_SIZE', '']],
    ['a padded number', ['RESULTSET_SIZE', ' 50']],
    ['an exponent', ['RESULTSET_SIZE', '5e1']],
    ['a decimal point', ['RESULTSET_SIZE', '50.0']],
    ['null', ['RESULTSET_SIZE', null]],
    ['a boolean', ['RESULTSET_SIZE', true]],
  ])('any other reply refuses, quoting it: %s', async (_what, reply) => {
    expect(await thrown(() => readReplyCap(capClient(reply).client))).toEqual([
      'BACKEND',
      "cannot read FalkorDB's reply cap (GRAPH.CONFIG GET RESULTSET_SIZE): unexpected reply " +
        `${JSON.stringify(reply)}. ${WHY}`,
    ]);
  });
});

describe('collectedRows', () => {
  it('concatenates the lists of the branches, in branch order', () => {
    expect(collectedRows([{ rows: ['b', 'c'] }, { rows: ['a'] }], 2, 'fileStates')).toEqual([
      'b',
      'c',
      'a',
    ]);
    expect(collectedRows([{ rows: [] }], 1, 'staleNodes')).toEqual([]);
    expect(collectedRows([{ rows: [] }, { rows: [{ x: 1 }] }], 2, 'readFile a.py')).toEqual([
      { x: 1 },
    ]);
  });

  it('a list of any length comes back whole: no cap cuts one row', () => {
    const many = Array.from({ length: 10_001 }, (_, i) => ({ i }));
    expect(collectedRows([{ rows: many }], 1, 'readAll')).toEqual(many);
  });

  // F1 (post-implementation, diff review): nodeKeys of a large graph's CALLs runs to hundreds of
  // thousands of keys; a spread of them as call arguments throws past the engine's argument limit.
  it('a list of 600,000 comes back whole, past any argument limit', () => {
    const keys = Array.from({ length: 600_000 }, (_, i) => i);
    const rows = collectedRows([{ rows: keys }, { rows: [-1] }], 2, 'nodeKeys CALL');
    expect(rows).toHaveLength(600_001);
    expect(rows[599_999]).toBe(599_999);
    expect(rows.at(-1)).toBe(-1);
  });

  it.each([
    ['no row (a cap of 0)', [], 1, 0],
    ['one row of two branches', [{ rows: [] }], 2, 1],
    ['three rows of two branches', [{ rows: [] }, { rows: [] }, { rows: [] }], 2, 3],
    ['two rows of one branch', [{ rows: [1] }, { rows: [2] }], 1, 2],
  ])('another row count refuses, naming the read: %s', async (_what, data, branches, got) => {
    expect(await thrown(() => collectedRows(data, branches, 'nodeKeys SYMBOL'))).toEqual([
      'BACKEND',
      `nodeKeys SYMBOL: expected ${String(branches)} row(s), each holding its rows as one list; ` +
        `got ${String(got)}`,
    ]);
  });

  it.each([
    ['a string', { rows: 'x' }],
    ['null', { rows: null }],
    ['an object', { rows: { length: 1 } }],
    ['another column', { keys: [] }],
  ])('a row whose `rows` is not a list refuses: %s', async (_what, row) => {
    expect(await thrown(() => collectedRows([{ rows: [] }, row], 2, 'fileStates'))).toEqual([
      'BACKEND',
      'fileStates: expected 2 row(s), each holding its rows as one list; got 2',
    ]);
  });
});

describe('assertUnderCap', () => {
  it.each([
    [0, 50],
    [49, 50],
    [10_000_000, Number.POSITIVE_INFINITY],
  ])('%i rows under a cap of %d come back', (rows, cap) => {
    expect(() => assertUnderCap(rows, cap)).not.toThrow();
  });

  it.each([
    [50, 50],
    [51, 50],
    [1, 1],
    [10_000, 10_000],
  ])(
    '%i rows at a cap of %i is CAPACITY, never rows: cap, row count and how to page',
    async (rows, cap) => {
      expect(await thrown(() => assertUnderCap(rows, cap))).toEqual([
        'CAPACITY',
        `the answer reached FalkorDB's reply cap: ${String(rows)} rows came back and RESULTSET_SIZE ` +
          `is ${String(cap)}, so it may be cut (FalkorDB cuts every reply at RESULTSET_SIZE rows ` +
          `without saying so). Page it below ${String(cap)} rows with ORDER BY and SKIP/LIMIT, or ` +
          'return an aggregate (count(), collect())',
      ]);
    },
  );
});

describe('graphCountsOf', () => {
  it("reads db.meta.stats()'s one row (v4.20.4's shape)", () => {
    expect(
      graphCountsOf([
        {
          labels: { T: 120, H: 1 },
          relTypes: { R: 120 },
          relCount: 120,
          nodeCount: 121,
          labelCount: 2,
          relTypeCount: 1,
          propertyKeyCount: 2,
        },
      ]),
    ).toEqual({ nodes: 121, edges: 120, labels: { T: 120, H: 1 }, types: { R: 120 } });
  });

  it('an empty graph: empty maps, zero counts', () => {
    expect(
      graphCountsOf([{ labels: {}, relTypes: {}, relCount: 0, nodeCount: 0, labelCount: 0 }]),
    ).toEqual({ nodes: 0, edges: 0, labels: {}, types: {} });
  });

  const good = { labels: { T: 1 }, relTypes: { R: 1 }, relCount: 1, nodeCount: 1 };
  it.each([
    ['no row (a cap of 0)', []],
    ['two rows', [good, good]],
    ['a negative nodeCount', [{ ...good, nodeCount: -1 }]],
    ['a fractional relCount', [{ ...good, relCount: 1.5 }]],
    ['a nodeCount as text', [{ ...good, nodeCount: '1' }]],
    ['no relCount', [{ labels: {}, relTypes: {}, nodeCount: 0 }]],
    ['labels null', [{ ...good, labels: null }]],
    ['labels a list', [{ ...good, labels: [] }]],
    ['relTypes missing', [{ labels: {}, relCount: 0, nodeCount: 0 }]],
    ['a negative type count', [{ ...good, relTypes: { R: -1 } }]],
    ['a label count as text', [{ ...good, labels: { T: '1' } }]],
    // Round two (review B4): safe integers only.
    ['a nodeCount past the safe integers', [{ ...good, nodeCount: 2 ** 53 }]],
    ['a type count past the safe integers', [{ ...good, relTypes: { R: 2 ** 53 } }]],
  ])('anything else refuses, quoting the reply: %s', async (_what, data) => {
    expect(await thrown(() => graphCountsOf(data))).toEqual([
      'BACKEND',
      `readAll: db.meta.stats() gave no counts to check the read against (${JSON.stringify(data)})`,
    ]);
  });
});

const counts = (
  nodes: number,
  edges: number,
  labels: Record<string, number>,
  types: Record<string, number>,
): GraphCounts => ({ nodes, edges, labels, types });

describe('checkReadAll: what readAll read against FalkorDB’s own counts', () => {
  it('returns when the counts did not move and the read equals them; CPG and labels outside the schema are not compared', () => {
    // Three nodes: two METHOD (with the CPG co-label), one TAG that also carries a label outside the
    // schema; the totals cover both.
    const held = counts(3, 2, { CPG: 2, METHOD: 2, TAG: 1, Extra: 1 }, { DECLARES: 2 });
    expect(() =>
      checkReadAll(held, held, { labels: { METHOD: 2, TAG: 1 }, types: { DECLARES: 2 } }),
    ).not.toThrow();
  });

  it('META_DATA is a schema label: it counts on both sides', () => {
    const held = counts(2, 0, { META_DATA: 1, TAG: 1 }, {});
    expect(() =>
      checkReadAll(held, held, { labels: { META_DATA: 1, TAG: 1 }, types: {} }),
    ).not.toThrow();
    expect(() => checkReadAll(held, held, { labels: { TAG: 1 }, types: {} })).toThrow(
      "FalkorStore.readAll read 1 of FalkorDB's 2 nodes and 0 of its 0 edges " +
        '(db.meta.stats(), unchanged during the read): META_DATA 0 of 1',
    );
  });

  it('an absent label or type is 0: present at 0 on one side only is no difference', () => {
    const before = counts(1, 0, { TAG: 1, SYMBOL: 0 }, { CALLS: 0 });
    const after = counts(1, 0, { TAG: 1 }, {});
    expect(() => checkReadAll(before, after, { labels: { TAG: 1 }, types: {} })).not.toThrow();
  });

  it('edges lost: BACKEND naming the store read, each type read and held, the totals (the E1 finding)', async () => {
    const held = counts(
      4,
      27_225,
      { CPG: 3, METHOD: 3, TAG: 1 },
      { CALLS: 12_931, DEFINES: 14_289, IN_SCOPE: 5 },
    );
    expect(
      await thrown(() =>
        checkReadAll(held, held, {
          labels: { METHOD: 3, TAG: 1 },
          types: { CALLS: 9920, DEFINES: 12_263, IN_SCOPE: 5 },
        }),
      ),
    ).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 4 of FalkorDB's 4 nodes and 22188 of its 27225 edges " +
        '(db.meta.stats(), unchanged during the read): CALLS 9920 of 12931; DEFINES 12263 of 14289',
    ]);
  });

  it('labels before types, each in code-unit order; a label or type read but not held is named too', async () => {
    const held = counts(3, 2, { SYMBOL: 2, CALL: 1 }, { DEFINES: 2 });
    expect(
      await thrown(() =>
        checkReadAll(held, held, {
          labels: { SYMBOL: 1, TAG: 1, CALL: 0 },
          types: { DEFINES: 1, ALIAS_OF: 1 },
        }),
      ),
    ).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 2 of FalkorDB's 3 nodes and 2 of its 2 edges " +
        '(db.meta.stats(), unchanged during the read): CALL 0 of 1; SYMBOL 1 of 2; TAG 1 of 0; ' +
        'ALIAS_OF 1 of 0; DEFINES 1 of 2',
    ]);
  });

  // Round two (review A1): labels and types the schema orders otherwise (DIRECTORY, METHOD, CALL,
  // RETURN; DECLARES, CALLS, CFG), given in neither order.
  it('labels and types in code-unit order, not schema order nor the order they come in', async () => {
    const held = counts(
      14,
      21,
      { RETURN: 5, METHOD: 4, DIRECTORY: 3, CALL: 2 },
      { CFG: 7, DECLARES: 8, CALLS: 6 },
    );
    expect(
      await thrown(() =>
        checkReadAll(held, held, {
          labels: { RETURN: 4, METHOD: 3, DIRECTORY: 2, CALL: 1 },
          types: { CFG: 6, DECLARES: 7, CALLS: 5 },
        }),
      ),
    ).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 10 of FalkorDB's 14 nodes and 18 of its 21 edges " +
        '(db.meta.stats(), unchanged during the read): CALL 1 of 2; DIRECTORY 2 of 3; ' +
        'METHOD 3 of 4; RETURN 4 of 5; CALLS 5 of 6; CFG 6 of 7; DECLARES 7 of 8',
    ]);
  });

  // F1 sabotage gap #14 (post-implementation): '_' sorts after the letters by code unit and before
  // them by locale, so INHERITS_FROM comes before IN_SCOPE here, never after.
  it('code-unit order, not locale order: INHERITS_FROM before IN_SCOPE', async () => {
    const held = counts(1, 7, { TAG: 1 }, { IN_SCOPE: 4, INHERITS_FROM: 3 });
    expect(
      await thrown(() =>
        checkReadAll(held, held, { labels: { TAG: 1 }, types: { IN_SCOPE: 3, INHERITS_FROM: 2 } }),
      ),
    ).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 1 of FalkorDB's 1 nodes and 5 of its 7 edges " +
        '(db.meta.stats(), unchanged during the read): INHERITS_FROM 2 of 3; IN_SCOPE 3 of 4',
    ]);
  });

  it('only a total differs: no label or type differs', async () => {
    // A node FalkorDB holds whose only label is outside the schema.
    const held = counts(2, 1, { TAG: 1, Extra: 1 }, { TAGGED_BY: 1 });
    expect(
      await thrown(() => checkReadAll(held, held, { labels: { TAG: 1 }, types: { TAGGED_BY: 1 } })),
    ).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 1 of FalkorDB's 2 nodes and 1 of its 1 edges " +
        '(db.meta.stats(), unchanged during the read): no label or type differs',
    ]);
  });

  it.each([
    [
      'a node more',
      counts(5, 4, { TAG: 5 }, { R: 4 }),
      counts(6, 4, { TAG: 6 }, { R: 4 }),
      '5 -> 6 nodes, 4 -> 4 edges',
    ],
    [
      'an edge fewer',
      counts(5, 4, { TAG: 5 }, { R: 4 }),
      counts(5, 3, { TAG: 5 }, { R: 3 }),
      '5 -> 5 nodes, 4 -> 3 edges',
    ],
    [
      'a node relabelled (totals equal)',
      counts(3, 0, { TAG: 2, SYMBOL: 1 }, {}),
      counts(3, 0, { TAG: 1, SYMBOL: 2 }, {}),
      '3 -> 3 nodes, 0 -> 0 edges',
    ],
    [
      'an edge retyped (totals equal)',
      counts(1, 1, { TAG: 1 }, { R: 1 }),
      counts(1, 1, { TAG: 1 }, { S: 1 }),
      '1 -> 1 nodes, 1 -> 1 edges',
    ],
    [
      'a label outside the schema added (totals equal)',
      counts(1, 0, { TAG: 1 }, {}),
      counts(1, 0, { TAG: 1, Extra: 1 }, {}),
      '1 -> 1 nodes, 0 -> 0 edges',
    ],
    // F1 sabotage gap #11 (post-implementation): a node with no label at all (the INV-25 sweep's
    // transient anchor) moves nodeCount and no label's count.
    [
      'a node with no label added (labels equal)',
      counts(1, 0, { TAG: 1 }, {}),
      counts(2, 0, { TAG: 1 }, {}),
      '1 -> 2 nodes, 0 -> 0 edges',
    ],
    // Round two (review B5): a label only `before` holds (REMOVE n:Extra; totals equal).
    [
      'a label removed (totals equal)',
      counts(1, 0, { TAG: 1, Extra: 1 }, {}),
      counts(1, 0, { TAG: 1 }, {}),
      '1 -> 1 nodes, 0 -> 0 edges',
    ],
  ])(
    'counts that moved during the read: BACKEND saying so, whatever was read (%s)',
    async (_what, before, after, moved) => {
      // What was read equals `after` here, so only the move can be the reason.
      const read = {
        labels: Object.fromEntries(Object.entries(after.labels).filter(([l]) => l !== 'Extra')),
        types: { ...after.types },
      };
      expect(await thrown(() => checkReadAll(before, after, read))).toEqual([
        'BACKEND',
        `FalkorStore.readAll: FalkorDB's counts moved during the read (db.meta.stats() before and ` +
          `after: ${moved}), so a write ran while it read; nothing is returned (read again)`,
      ]);
    },
  );
});
