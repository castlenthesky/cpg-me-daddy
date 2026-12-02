// The local FalkorDB benchmark (U5 refinement S5, BMO-73; controller decision 183c). Sources:
// decision 183c (the 450-node replace, the sweep's ALIAS_OF walk over chains, diamonds and a cycle
// at 10/100/1000, the `entries` scan on a 10k DIRECTORY/FILE tree), M-FALKOR-atomic (450 nodes, 449
// edges, one MODULE declaring METHODs), the contract fixtures' row shapes
// (packages/store/test/support/graph-store-contract.ts), and the integration harness's provenance
// rules (127.0.0.1:6381, the recorded nonce). Expected values are worked out by hand. The live
// measurements are report only and run by hand; these cases need no FalkorDB except the last, which
// dials 6381 and passes whether cpg-test is up or down.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    expect([op.kind, op.file, op.seq, op.revision_id]).toEqual([
      'replace-file',
      'bench.py',
      3,
      rev,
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

  it('takes the port as the number 6381 only', () => {
    expect(checkRecord(at('127.0.0.1', '6381', 'n1'))).toHaveProperty('error');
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

/** Runs main with `root`, collecting what it writes. */
async function run(argv, root) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    root,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
  });
  return { code, out: out.join(''), err: err.join('') };
}

describe('main (no measurement)', () => {
  const roots = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const rootWith = (record) => {
    const root = mkdtempSync(join(tmpdir(), 'cpg-bench-falkor-'));
    roots.push(root);
    if (record !== undefined) {
      mkdirSync(join(root, 'node_modules/.cache/cpg'), { recursive: true });
      writeFileSync(
        join(root, 'node_modules/.cache/cpg/falkordb-test.json'),
        JSON.stringify(record),
      );
    }
    return root;
  };
  const UNUSABLE = 'bench-falkor: cpg-test is not usable: ';
  const REMEDY = '; start it with `bun run db:test:up`';

  it('exits 2 on a usage error, before looking for cpg-test', async () => {
    const root = rootWith(undefined);
    expect(await run(['--runs', '0'], root)).toEqual({
      code: 2,
      out: '',
      err: `bench-falkor: --runs must be a positive integer, got '0'\n${USAGE}\n`,
    });
    expect(USAGE).toBe('usage: node tools/bench-falkor.mjs [--runs N]');
  });

  it('exits 1 when there is no instance record', async () => {
    expect(await run([], rootWith(undefined))).toEqual({
      code: 1,
      out: '',
      err: `${UNUSABLE}no instance record at node_modules/.cache/cpg/falkordb-test.json${REMEDY}\n`,
    });
  });

  it('exits 1 on a record that names the owner`s port, without dialling it', async () => {
    const root = rootWith({ host: '127.0.0.1', port: 6379, nonce: 'n1' });
    expect(await run(['--runs', '3'], root)).toEqual({
      code: 1,
      out: '',
      err: `${UNUSABLE}the instance record names 127.0.0.1:6379, not 127.0.0.1:6381${REMEDY}\n`,
    });
  });

  it('exits 1 on a record whose nonce cpg-test does not hold (up or down)', async () => {
    const root = rootWith({ host: '127.0.0.1', port: 6381, nonce: 'not-any-instance-nonce' });
    const r = await run([], root);
    expect([r.code, r.out]).toEqual([1, '']);
    expect(r.err).toMatch(
      /^bench-falkor: cpg-test is not usable: (nothing at 127\.0\.0\.1:6381 answered GET cpg:harness:instance|cpg:harness:instance at 127\.0\.0\.1:6381 is not the recorded nonce); start it with `bun run db:test:up`\n$/,
    );
  }, 10_000);
});
