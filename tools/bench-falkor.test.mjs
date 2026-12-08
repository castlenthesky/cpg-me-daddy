// The local FalkorDB benchmark (U5 refinement S5, BMO-73; controller decision 183c). Sources:
// decision 183c (the 450-node replace, the sweep's ALIAS_OF walk over chains, diamonds and a cycle
// at 10/100/1000, the `entries` scan on a 10k DIRECTORY/FILE tree), M-FALKOR-atomic (450 nodes, 449
// edges, one MODULE declaring METHODs), the contract fixtures' row shapes
// (packages/store/test/support/graph-store-contract.ts), and the integration harness's provenance
// rules (127.0.0.1:6381, the recorded nonce). Expected values are worked out by hand. The live
// measurements are report only and run by hand; these cases need no FalkorDB except the last, which
// dials 6381 and passes whether cpg-test is up or down.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aliasGraph,
  checkRecord,
  DEFAULT_RUNS,
  fsTree,
  main,
  parseArgs,
  scanLines,
  SHAPES,
  SIZES,
  syntheticReplace,
  TREE_DIRS,
  TREE_FILES_PER_DIR,
  USAGE,
} from './bench-falkor.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'bench-falkor.mjs');
const runsError = (v) => ({ error: `--runs must be a positive integer, got '${v}'` });

describe('parseArgs', () => {
  it.each([
    [[], { runs: DEFAULT_RUNS }],
    [['--runs', '7'], { runs: 7 }],
    [['--runs', '120'], { runs: 120 }],
    [['--runs', '0'], runsError('0')],
    [['--runs', '07'], runsError('07')],
    [['--runs', '-3'], runsError('-3')],
    [['--runs', '+3'], runsError('+3')],
    [['--runs', '2.5'], runsError('2.5')],
    [['--runs', '1e3'], runsError('1e3')],
    [['--runs', ' 4'], runsError(' 4')],
    [['--runs'], runsError('')],
    [['--fast'], { error: "unknown argument '--fast'" }],
    [['--runs', '3', 'extra'], { error: "unknown argument 'extra'" }],
  ])('%j', (argv, expected) => {
    expect(parseArgs(argv)).toStrictEqual(expected);
  });

  it('defaults to 50 runs', () => {
    expect(DEFAULT_RUNS).toBe(50);
  });
});

const MOD_KEY = 'file:bench.py:MODULE:$root';
const method = (i, rev) => ({
  label: 'METHOD',
  key: `file:bench.py:METHOD:m${i}`,
  properties: {
    name: `m${i}`,
    kind: 'function',
    signature: `m${i}()`,
    params_count: 0,
    exported: true,
    async: false,
    file: 'bench.py',
    revision_id: rev,
    range: '1:0-3:0',
    status: 'ready',
  },
});
const declares = (i) => ({
  type: 'DECLARES',
  fromLabel: 'MODULE',
  fromKey: MOD_KEY,
  toLabel: 'METHOD',
  toKey: `file:bench.py:METHOD:m${i}`,
  properties: {},
});

describe('syntheticReplace', () => {
  it('is a replace-file of bench.py: one MODULE, 449 METHODs, 449 DECLARES (M-FALKOR-atomic)', () => {
    const rev = `${'0'.repeat(63)}3`;
    const op = syntheticReplace(3);
    expect([op.kind, op.file, op.seq, op.revision_id, op.build]).toEqual([
      'replace-file',
      'bench.py',
      3,
      rev,
      // BMO-186 (C-STORE INV-30): a replace-file carries a non-empty build.
      'bench',
    ]);
    expect([op.nodes.length, op.edges.length]).toEqual([450, 449]);
    expect(op.nodes[0]).toStrictEqual({
      label: 'MODULE',
      key: MOD_KEY,
      properties: {
        name: 'bench',
        file: 'bench.py',
        revision_id: rev,
        range: '1:0-3:0',
        status: 'ready',
      },
    });
    expect([op.nodes[1], op.nodes[2], op.nodes[449]]).toStrictEqual([
      method(0, rev),
      method(1, rev),
      method(448, rev),
    ]);
    expect([op.edges[0], op.edges[1], op.edges[448]]).toStrictEqual([
      declares(0),
      declares(1),
      declares(448),
    ]);
    expect(new Set(op.nodes.map((n) => n.key)).size).toBe(450);
    expect(op.edges.map((e) => e.toKey)).toEqual(op.nodes.slice(1).map((n) => n.key));
    expect(op.nodes.every((n) => n.properties.revision_id === rev)).toBe(true);
  });

  it('gives each seq its own 64-hex revision, so every write replaces', () => {
    const revs = [1, 2, 255, 4096].map((seq) => syntheticReplace(seq).revision_id);
    expect(revs).toEqual([
      `${'0'.repeat(63)}1`,
      `${'0'.repeat(63)}2`,
      `${'0'.repeat(62)}ff`,
      `${'0'.repeat(60)}1000`,
    ]);
    expect(syntheticReplace(4096).seq).toBe(4096);
  });
});

const fqn = (i) => `\`bench.py\`/s${i}.`;
const fqns = (n) => Array.from({ length: n }, (_, i) => fqn(i));
/** Every index reachable from 0 over the edges, in visit order. */
function reachable(edges) {
  const seen = new Set([0]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of edges) {
      if (seen.has(from) && !seen.has(to)) {
        seen.add(to);
        grew = true;
      }
    }
  }
  return seen.size;
}

describe('aliasGraph', () => {
  it.each([
    [
      'chain',
      4,
      [
        [0, 1],
        [1, 2],
        [2, 3],
      ],
    ],
    [
      'cycle',
      3,
      [
        [0, 1],
        [1, 2],
        [2, 0],
      ],
    ],
    [
      'cycle',
      2,
      [
        [0, 1],
        [1, 0],
      ],
    ],
    [
      'diamond',
      4,
      [
        [0, 1],
        [0, 2],
        [1, 3],
        [2, 3],
      ],
    ],
    [
      'diamond',
      7,
      [
        [0, 1],
        [0, 2],
        [1, 3],
        [2, 3],
        [3, 4],
        [3, 5],
        [4, 6],
        [5, 6],
      ],
    ],
  ])('%s of %i', (shape, size, edges) => {
    expect(aliasGraph(shape, size)).toStrictEqual({ fqns: fqns(size), edges });
  });

  it('builds every benchmarked pair, each SYMBOL reachable from the defined one', () => {
    expect([SHAPES, SIZES]).toEqual([
      ['chain', 'diamond', 'cycle'],
      [10, 100, 1000],
    ]);
    const counts = SHAPES.flatMap((shape) =>
      SIZES.map((size) => {
        const graph = aliasGraph(shape, size);
        return [shape, size, graph.fqns.length, graph.edges.length, reachable(graph.edges)];
      }),
    );
    expect(counts).toEqual([
      ['chain', 10, 10, 9, 10],
      ['chain', 100, 100, 99, 100],
      ['chain', 1000, 1000, 999, 1000],
      ['diamond', 10, 10, 12, 10],
      ['diamond', 100, 100, 132, 100],
      ['diamond', 1000, 1000, 1332, 1000],
      ['cycle', 10, 10, 10, 10],
      ['cycle', 100, 100, 100, 100],
      ['cycle', 1000, 1000, 1000, 1000],
    ]);
    expect(aliasGraph('cycle', 1000).edges.at(-1)).toEqual([999, 0]);
    expect(aliasGraph('diamond', 1000).edges.at(-1)).toEqual([998, 999]);
  });

  it.each([
    ['star', 4, "unknown alias shape 'star'"],
    ['chain', 1, 'alias graph size must be an integer >= 2, got 1'],
    ['cycle', 0, 'alias graph size must be an integer >= 2, got 0'],
    ['chain', 2.5, 'alias graph size must be an integer >= 2, got 2.5'],
    ['diamond', 1, 'alias graph size must be an integer >= 2, got 1'],
    ['diamond', 5, 'a diamond chain needs a size of 3k + 1, got 5'],
    ['diamond', 6, 'a diamond chain needs a size of 3k + 1, got 6'],
  ])('refuses %s of %s', (shape, size, message) => {
    expect(() => aliasGraph(shape, size)).toThrow(new RangeError(message));
  });
});

const H = '5d'.repeat(32);
const dir = (path, name) => ({
  label: 'DIRECTORY',
  key: path,
  properties: { path, name, status: 'ready' },
});
const file = (path, name) => ({
  label: 'FILE',
  key: path,
  properties: { path, name, language: 'python', content_hash: H, revision_id: H },
});
const link = (fromKey, toLabel, toKey) => ({
  type: 'HAS_ENTRY',
  fromLabel: 'DIRECTORY',
  fromKey,
  toLabel,
  toKey,
  properties: {},
});

describe('fsTree', () => {
  it('lays out the root, its directories, then each directory`s files, with HAS_ENTRY links', () => {
    expect(fsTree(2, 3)).toStrictEqual({
      kind: 'merge-filesystem',
      directories: [dir('.', '.'), dir('d0', 'd0'), dir('d1', 'd1')],
      files: [
        file('d0/f0.py', 'f0.py'),
        file('d0/f1.py', 'f1.py'),
        file('d0/f2.py', 'f2.py'),
        file('d1/f0.py', 'f0.py'),
        file('d1/f1.py', 'f1.py'),
        file('d1/f2.py', 'f2.py'),
      ],
      links: [
        link('.', 'DIRECTORY', 'd0'),
        link('.', 'DIRECTORY', 'd1'),
        link('d0', 'FILE', 'd0/f0.py'),
        link('d0', 'FILE', 'd0/f1.py'),
        link('d0', 'FILE', 'd0/f2.py'),
        link('d1', 'FILE', 'd1/f0.py'),
        link('d1', 'FILE', 'd1/f1.py'),
        link('d1', 'FILE', 'd1/f2.py'),
      ],
      moves: [],
      removals: [],
    });
  });

  it('has 10,000 entries at the benchmark size, d7 a subtree of 101', () => {
    const tree = fsTree(TREE_DIRS, TREE_FILES_PER_DIR);
    expect([tree.directories.length, tree.files.length, tree.links.length]).toEqual([
      100, 9900, 9999,
    ]);
    const paths = [...tree.directories, ...tree.files].map((n) => n.key);
    expect(new Set(paths).size).toBe(10_000);
    const d7 = paths.filter((p) => p === 'd7' || p.startsWith('d7/'));
    expect([d7.length, d7.includes('d7/f42.py'), paths.includes('d98/f99.py')]).toEqual([
      101,
      true,
      true,
    ]);
  });
});

const at = (host, port, nonce) => ({ host, port, nonce, containerId: 'c', image: 'i' });

describe('checkRecord', () => {
  it.each([
    [at('127.0.0.1', 6381, 'n1'), { nonce: 'n1' }],
    [null, { error: 'the instance record is not a JSON object' }],
    [[], { error: 'the instance record is not a JSON object' }],
    ['127.0.0.1:6381', { error: 'the instance record is not a JSON object' }],
    [
      at('127.0.0.1', 6379, 'n1'),
      { error: 'the instance record names 127.0.0.1:6379, not 127.0.0.1:6381' },
    ],
    [
      at('localhost', 6381, 'n1'),
      { error: 'the instance record names localhost:6381, not 127.0.0.1:6381' },
    ],
    [
      at('127.0.0.1', 6379, ''),
      { error: 'the instance record names 127.0.0.1:6379, not 127.0.0.1:6381' },
    ],
    [at('127.0.0.1', 6381, ''), { error: 'the instance record has no nonce' }],
    [at('127.0.0.1', 6381, 7), { error: 'the instance record has no nonce' }],
    [{ host: '127.0.0.1', port: 6381 }, { error: 'the instance record has no nonce' }],
  ])('%j', (raw, expected) => {
    expect(checkRecord(raw)).toStrictEqual(expected);
  });

  it('takes the port as the number 6381 only, and shows a string port quoted', () => {
    expect(checkRecord(at('127.0.0.1', '6381', 'n1'))).toStrictEqual({
      error: 'the instance record names 127.0.0.1:"6381", not 127.0.0.1:6381',
    });
  });
});

describe('scanLines', () => {
  it('keeps the lines that name a scan, trimmed, in order', () => {
    const plan = [
      'Results',
      '    Project',
      '        Filter',
      '            Node By Index Scan | (_d:DIRECTORY)',
      '        Conditional Traverse | (_d)-[:HAS_ENTRY*0..]->(_e)',
      '            All Node Scan | (n)',
      '  Node By Label Scan | (_f:FILE)  ',
      'Delete',
    ];
    expect(scanLines(plan)).toEqual([
      'Node By Index Scan | (_d:DIRECTORY)',
      'All Node Scan | (n)',
      'Node By Label Scan | (_f:FILE)',
    ]);
    expect(scanLines(['Results', 'Project'])).toEqual([]);
  });
});

/**
 * Runs main with `root`, collecting what it writes. `replies` (round two, review) answers io.send by
 * command name, an Error rejecting; each call is recorded. Without `replies`, io.send is main's
 * default, which dials 127.0.0.1:6381.
 */
async function run(argv, root, replies) {
  const out = [];
  const err = [];
  const sent = [];
  const send = async (target, args) => {
    sent.push([target, args]);
    const reply = replies[args[0]];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const code = await main(argv, {
    root,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    ...(replies === undefined ? {} : { send }),
  });
  return { code, out: out.join(''), err: err.join(''), sent };
}

const CPG_TEST = { host: '127.0.0.1', port: 6381 };
const GET_NONCE = [CPG_TEST, ['GET', 'cpg:harness:instance']];
const LIST = [CPG_TEST, ['GRAPH.LIST']];
const UNUSABLE = 'bench-falkor: cpg-test is not usable: ';
const REMEDY = '; start it with `bun run db:test:up`\n';
const failed = (why, sent) => ({ code: 1, out: '', err: `${UNUSABLE}${why}${REMEDY}`, sent });

describe('main (no measurement)', () => {
  const roots = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  /** A root whose record is `record` (a string is written as it is), or none when undefined. */
  const rootWith = (record) => {
    const root = mkdtempSync(join(tmpdir(), 'cpg-bench-falkor-'));
    roots.push(root);
    if (record !== undefined) {
      mkdirSync(join(root, 'node_modules/.cache/cpg'), { recursive: true });
      const body = typeof record === 'string' ? record : JSON.stringify(record);
      writeFileSync(join(root, 'node_modules/.cache/cpg/falkordb-test.json'), body);
    }
    return root;
  };
  const N1 = { host: '127.0.0.1', port: 6381, nonce: 'n1' };

  it('exits 2 on a usage error, before looking for cpg-test', async () => {
    expect(await run(['--runs', '0'], rootWith(N1), {})).toEqual({
      code: 2,
      out: '',
      err: `bench-falkor: --runs must be a positive integer, got '0'\n${USAGE}\n`,
      sent: [],
    });
    expect(USAGE).toBe('usage: node tools/bench-falkor.mjs [--runs N]');
  });

  it.each([
    [
      'there is no instance record',
      undefined,
      'no instance record at node_modules/.cache/cpg/falkordb-test.json',
    ],
    [
      'the record is not JSON',
      '{"nonce": "n1", ',
      'the instance record at node_modules/.cache/cpg/falkordb-test.json is not JSON',
    ],
    [
      'the record names the owner`s port',
      { ...N1, port: 6379 },
      'the instance record names 127.0.0.1:6379, not 127.0.0.1:6381',
    ],
    ['the record has no nonce', { ...N1, nonce: '' }, 'the instance record has no nonce'],
  ])('exits 1 when %s, dialling nothing', async (_what, record, why) => {
    const replies = { GET: 'n1', 'GRAPH.LIST': [] };
    expect(await run(['--runs', '3'], rootWith(record), replies)).toEqual(failed(why, []));
  });

  it('exits 1 when nothing answers the nonce GET on 6381', async () => {
    const replies = { GET: new Error('connect ECONNREFUSED'), 'GRAPH.LIST': [] };
    expect(await run([], rootWith(N1), replies)).toEqual(
      failed('nothing at 127.0.0.1:6381 answered GET cpg:harness:instance', [GET_NONCE]),
    );
  });

  it('exits 1 when 6381 holds another nonce', async () => {
    for (const nonce of ['n2', null, 'n1 ']) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await run([], rootWith(N1), { GET: nonce, 'GRAPH.LIST': [] })).toEqual(
        failed('cpg:harness:instance at 127.0.0.1:6381 is not the recorded nonce', [GET_NONCE]),
      );
    }
  });

  it('exits 1 on the first graph on cpg-test that is not a cpg_test_ one', async () => {
    const graphs = ['cpg_test_a', 'cpg_dev', 'cpg_test_b', 'other'];
    expect(await run([], rootWith(N1), { GET: 'n1', 'GRAPH.LIST': graphs })).toEqual(
      failed('graph cpg_dev on 127.0.0.1:6381 is not a cpg_test_ graph', [GET_NONCE, LIST]),
    );
    const broken = { GET: 'n1', 'GRAPH.LIST': new Error('ERR unknown command') };
    expect(await run([], rootWith(N1), broken)).toEqual(
      failed('nothing at 127.0.0.1:6381 answered GRAPH.LIST', [GET_NONCE, LIST]),
    );
  });

  // The default io.send against the real port: cpg-test down (nothing answers) or up (another
  // nonce). Either way the record's nonce is refused.
  it('dials 6381 by default and refuses a nonce cpg-test does not hold (up or down)', async () => {
    const root = rootWith({ ...N1, nonce: 'not-any-instance-nonce' });
    const r = await run([], root);
    expect([r.code, r.out]).toEqual([1, '']);
    expect(r.err).toMatch(
      /^bench-falkor: cpg-test is not usable: (nothing at 127\.0\.0\.1:6381 answered GET cpg:harness:instance|cpg:harness:instance at 127\.0\.0\.1:6381 is not the recorded nonce); start it with `bun run db:test:up`\n$/,
    );
  }, 15_000);
});

// After the implementation (sabotage: the read-back and entry-count checks had no test). main runs
// against stand-ins for the two built packages, written under a temp root as CommonJS dist files:
// a store that applies each op to a tiny in-memory model and answers the bench's two reads from it.
// `globalThis.benchFalkorStandIn` makes it lose nodes from each replace (`lost`) or keep a removed
// DIRECTORY's files (`subtree: false`), so a write that did not land as asked is seen.
const STAND_IN_STORE = [
  "'use strict';",
  'exports.bootstrapSchema = async () => ({});',
  'exports.createCypherPlanner = () => ({',
  '  plan: (op) => ({',
  "    statements: [{ cypher: op.kind === 'merge-filesystem' ? 'STARTS WITH' : 'WRITE', params: { op }, timeoutMs: 1, readOnly: false }],",
  '  }),',
  '});',
  'exports.createFalkorStore = ({ client }) => ({',
  '  open: async () => {},',
  '  close: async () => {},',
  '  write: async (op) => client.standInApply(op),',
  '});',
].join('\n');
const STAND_IN_CLIENT = [
  "'use strict';",
  'const receipt = (extra) => ({ applied: true, statementCount: 1, nodesWritten: 0, edgesWritten: 0, nodesDeleted: 0, durationMs: 0, ...extra });',
  'const timed = (data) => ({ data, wallMs: 1, serverMs: 0.5, meta: [] });',
  'exports.FalkorClient = {',
  '  connect: async ({ host, port }) => {',
  "    if (host !== '127.0.0.1' || port !== 6381) throw new Error('dialled ' + host + ':' + port);",
  '    const fake = globalThis.benchFalkorStandIn;',
  '    const entries = new Set();',
  '    let code = { rev: null, n: 0 };',
  '    let symbols = [];',
  '    const apply = (op) => {',
  "      if (op.kind === 'merge-filesystem') {",
  '        for (const row of [...op.directories, ...op.files]) entries.add(row.key);',
  '        for (const path of op.removals)',
  '          for (const key of [...entries])',
  "            if (key === path || (fake.subtree && key.startsWith(path + '/'))) entries.delete(key);",
  '        return receipt({});',
  '      }',
  "      if (op.kind === 'replace-file') {",
  "        code = { rev: op.revision_id, n: op.nodes.filter((n) => n.label !== 'SYMBOL').length - fake.lost };",
  "        symbols = op.nodes.filter((n) => n.label === 'SYMBOL').map((n) => n.key);",
  '        return receipt({});',
  '      }',
  '      const removed = symbols;',
  '      code = { rev: null, n: 0 };',
  '      symbols = [];',
  '      return receipt(removed.length > 0 ? { removedSymbolIds: removed } : {});',
  '    };',
  '    return {',
  '      standInApply: apply,',
  '      query: async (_cypher, params) => {',
  '        if (params && params.op) apply(params.op);',
  '        return timed([]);',
  '      },',
  "      roQuery: async (cypher) => timed(cypher.includes('DIRECTORY OR') ? [{ n: entries.size }] : [{ rev: code.rev, n: code.n }]),",
  "      explain: async () => ['Results', '    Delete', '        Node By Label Scan | (_ud:DIRECTORY)'],",
  '      dropGraph: async () => {},',
  '      close: async () => {},',
  '    };',
  '  },',
  '};',
].join('\n');

const REPLACE_SERIES = [
  'replace 450n/449e, FalkorStore.write',
  'replace 450n/449e, one statement',
  'replace 450n/449e, one statement, server',
];
const SWEEP_SERIES = SHAPES.flatMap((shape) => SIZES.map((size) => `sweep ${shape} ${size}`));
const ENTRIES_SERIES = [
  'entries removal, a FILE in a 10k tree',
  'entries removal, a DIRECTORY subtree in a 10k tree',
];
const rev = (seq) => `${'0'.repeat(63)}${seq}`;
/** The read-back failure for a replace whose last seq is `seq` and that lost one node. */
const readBack = (seq) =>
  `not measured: read back [{"rev":"${rev(seq)}","n":449}], expected 450 nodes at ${rev(seq)}`;

describe('main (measured against stand-in packages)', () => {
  const roots = [];
  afterEach(() => {
    delete globalThis.benchFalkorStandIn;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const measure = async (standIn) => {
    const root = mkdtempSync(join(tmpdir(), 'cpg-bench-falkor-measure-'));
    roots.push(root);
    const files = {
      'node_modules/.cache/cpg/falkordb-test.json': JSON.stringify({
        host: '127.0.0.1',
        port: 6381,
        nonce: 'n1',
        image: 'falkordb/falkordb:v4.20.4',
      }),
      'packages/store/dist/index.js': STAND_IN_STORE,
      'packages/falkordb-service/dist/index.js': STAND_IN_CLIENT,
    };
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    globalThis.benchFalkorStandIn = standIn;
    const r = await run(['--runs', '2'], root, { GET: 'n1', 'GRAPH.LIST': ['cpg_test_x'] });
    return { ...r, lines: r.out.trimEnd().split('\n') };
  };

  it('reports every series from writes that landed as asked', async () => {
    const r = await measure({ lost: 0, subtree: true });
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.lines[0]).toMatch(
      /^instance: 127\.0\.0\.1:6381 \(cpg-test\); image: falkordb\/falkordb:v4\.20\.4; platform: .+; cpu: .+ x\d+; node: v\d+\.\d+\.\d+; date: \d{4}-\d{2}-\d{2}; runs: 2$/,
    );
    const series = r.lines.slice(1, 15);
    expect(series.map((line) => line.slice(0, line.indexOf(': ')))).toEqual([
      ...REPLACE_SERIES,
      ...SWEEP_SERIES,
      ...ENTRIES_SERIES,
    ]);
    expect(series.filter((line) => !/: p50 \d+\.\d\d ms, p95 \d+\.\d\d ms, /.test(line))).toEqual(
      [],
    );
    expect(series[2]).toMatch(/: p50 0\.50 ms, p95 0\.50 ms, max 0\.50 ms, n=1, first 0\.50 ms$/);
    expect(r.lines.slice(15)).toEqual([
      ...SHAPES.flatMap((shape) =>
        SIZES.map(
          (size) => `sweep ${shape} ${size}: the last delete removed ${size} of ${size} SYMBOLs`,
        ),
      ),
      'entries plan: Node By Label Scan | (_ud:DIRECTORY)',
    ]);
  });

  it('reports not measured, with the reason, when a replace or a removal did not land as asked', async () => {
    const r = await measure({ lost: 1, subtree: false });
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.lines).toEqual(
      expect.arrayContaining([
        `${REPLACE_SERIES[0]}: ${readBack(2)}`,
        `${REPLACE_SERIES[1]}: ${readBack(4)}`,
        `${REPLACE_SERIES[2]}: ${readBack(4)}`,
        `${ENTRIES_SERIES[1]}: not measured: removing d7 left 9999 entries, expected 9899`,
      ]),
    );
    // The FILE removal is unaffected by `subtree`, so it is measured.
    expect(r.lines.filter((line) => line.startsWith(`${ENTRIES_SERIES[0]}: `))).toHaveLength(1);
    expect(r.lines.find((line) => line.startsWith(`${ENTRIES_SERIES[0]}: `))).toMatch(/: p50 /);
  });
});

describe('node tools/bench-falkor.mjs', () => {
  it('exits with main`s code: 2 and the usage on an unknown argument', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--bogus'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([
      2,
      '',
      `bench-falkor: unknown argument '--bogus'\n${USAGE}\n`,
    ]);
  });
});
