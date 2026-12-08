#!/usr/bin/env node
// REAL (U5 refinement S5, BMO-73; controller decision 183c): the local FalkorDB benchmarks. Report
// only: never a CI gate and not in `bun run check` (the U5 gate's CI half is
// packages/store/src/falkor/ceiling.integration.test.ts). The numbers go to
// docs/outline/06-measurements.yaml (M-FALKOR-*) by hand, with the machine and the date.
//
// Usage: node tools/bench-falkor.mjs [--runs N]   (bun run bench:falkor; N defaults to 50)
//
// It runs against cpg-test only (127.0.0.1:6381, started by `bun run db:test:up`), after checking
// it as the integration harness does: the instance record names 127.0.0.1:6381, GET
// cpg:harness:instance over the port returns the recorded nonce, and every graph already there is
// a `cpg_test_` one. Each measurement opens its own `cpg_test_bench_*` graph and drops it. The
// store comes from the built packages (packages/store/dist, `tsc -b packages/store`).
//
// 1. replace: on a graph holding '.' and bench.py, syntheticReplace(seq) for seq 1..N through
//    FalkorStore.write, then N more through its one planned statement alone (client.query). Series
//    `replace 450n/449e, FalkorStore.write` (wall, pre-reads included), `replace 450n/449e, one
//    statement` (wall) and `replace 450n/449e, one statement, server` (FalkorDB's own time); the
//    first sample of each is reported apart as cold.
// 2. sweep: for each shape in SHAPES and size in SIZES, a replace-file of bench.py writes a MODULE,
//    a SYMBOL row per aliasGraph(shape, size) fqn, DEFINES from the MODULE to fqns[0] and one
//    ALIAS_OF per edge; then a delete-file of bench.py, timed, runs the INV-25 sweep over that
//    graph. Five runs per pair, re-seeded each time, on a client whose statement TIMEOUT is
//    SWEEP_TIMEOUT_MS. Series `sweep <shape> <size>`; a run that fails ends the pair as `not
//    measured: <the error>`, so a walk that times out is reported, never waited out twice.
// 3. entries: fsTree(TREE_DIRS, TREE_FILES_PER_DIR) (10,000 DIRECTORY and FILE nodes) is written
//    once; then N times each, a merge-filesystem removal of one FILE (`d7/f42.py`) and of one
//    DIRECTORY (`d7`, its subtree of 101 entries), each written back untimed after the removal.
//    Series `entries removal, a FILE in a 10k tree` and `entries removal, a DIRECTORY subtree in a
//    10k tree`; then one line per scanLines() of GRAPH.EXPLAIN on the DIRECTORY removal's statement,
//    `entries plan: <line>`, to show whether the STARTS WITH filters use an index.
// The report is reportLines() of tools/spike-report.mjs, with the conditions: instance, image,
// platform, cpu, node, date, runs.
//
// Exit 0 after the report; 1 when cpg-test is not up or not proven, or the store is not built
// (the reason on stderr); 2 on a usage error. NEVER dials 6379.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendRespCommand } from './lib/compose-instance.mjs';
import { reportLines } from './spike-report.mjs';

/** The usage line. */
export const USAGE = 'usage: node tools/bench-falkor.mjs [--runs N]';
/** Samples per series when `--runs` is not given. */
export const DEFAULT_RUNS = 50;
/** The ALIAS_OF shapes of the sweep benchmark. */
export const SHAPES = ['chain', 'diamond', 'cycle'];
/** The SYMBOL counts of the sweep benchmark. */
export const SIZES = [10, 100, 1000];
/** The statement TIMEOUT of the sweep benchmark's client. */
export const SWEEP_TIMEOUT_MS = 10_000;
/** fsTree(TREE_DIRS, TREE_FILES_PER_DIR) has 10,000 entries. */
export const TREE_DIRS = 99;
export const TREE_FILES_PER_DIR = 100;

const HOST = '127.0.0.1';
const PORT = 6381;
const NONCE_KEY = 'cpg:harness:instance';
const GRAPH_PREFIX = 'cpg_test_';
const RECORD_REL = 'node_modules/.cache/cpg/falkordb-test.json';
const QUERY_TIMEOUT_MS = 30_000;
const SWEEP_RUNS = 5;
const SYNTHETIC_METHODS = 449;
const BENCH_FILE = 'bench.py';
const BENCH_MOD = 'file:bench.py:MODULE:$root';
const FILE_HASH = '5d'.repeat(32);
const POSITIVE_INT = /^[1-9][0-9]*$/;
const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

const revHex = (seq) => seq.toString(16).padStart(64, '0');
const errMsg = (error) => (error instanceof Error ? error.message : String(error));
const dirRow = (path, name) => ({
  label: 'DIRECTORY',
  key: path,
  properties: { path, name, status: 'ready' },
});
const fileRow = (path, name, rev = FILE_HASH) => ({
  label: 'FILE',
  key: path,
  properties: { path, name, language: 'python', content_hash: rev, revision_id: rev },
});
/** The walker's half of a save: bench.py's FILE at `rev`, untimed, before its replace-file. */
const benchSaveOp = (rev) => mergeFs({ files: [fileRow(BENCH_FILE, BENCH_FILE, rev)] });
const linkRow = (fromKey, toLabel, toKey) => ({
  type: 'HAS_ENTRY',
  fromLabel: 'DIRECTORY',
  fromKey,
  toLabel,
  toKey,
  properties: {},
});
const mergeFs = (part) => ({
  kind: 'merge-filesystem',
  directories: [],
  files: [],
  links: [],
  moves: [],
  removals: [],
  ...part,
});
const benchModuleRow = (rev) => ({
  label: 'MODULE',
  key: BENCH_MOD,
  properties: {
    name: 'bench',
    file: BENCH_FILE,
    revision_id: rev,
    range: '1:0-3:0',
    status: 'ready',
  },
});
const benchSeedOp = () =>
  mergeFs({
    directories: [dirRow('.', '.')],
    files: [fileRow(BENCH_FILE, BENCH_FILE)],
    links: [linkRow('.', 'FILE', BENCH_FILE)],
  });

/**
 * Parses `[--runs N]`. Returns `{ runs }` (DEFAULT_RUNS without the flag), or `{ error }`:
 * `--runs must be a positive integer, got '<v>'` when N is not decimal digits without a leading
 * zero (so not 0, not signed, not a fraction or exponent; '' when the value is missing), and
 * `unknown argument '<a>'` for anything else.
 * @param {readonly string[]} argv
 * @returns {{ runs: number } | { error: string }}
 */
export function parseArgs(argv) {
  // REAL
  let runs = DEFAULT_RUNS;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== '--runs') return { error: `unknown argument '${argv[i]}'` };
    const value = argv[i + 1] ?? '';
    i += 1;
    if (!POSITIVE_INT.test(value)) {
      return { error: `--runs must be a positive integer, got '${value}'` };
    }
    runs = Number(value);
  }
  return { runs };
}

/**
 * The synthetic 450-node/449-edge file of M-FALKOR-atomic as a replace-file of `bench.py` at `seq`:
 * the MODULE `file:bench.py:MODULE:$root` (name 'bench') first, then 449 METHODs
 * `file:bench.py:METHOD:m<i>` (i = 0..448, name `m<i>`, kind 'function', signature `m<i>()`,
 * params_count 0, exported true, async false), and 449 DECLARES edges from the MODULE to each
 * METHOD in that order, with empty properties. Every node carries file 'bench.py', the op's
 * revision_id, range '1:0-3:0' and status 'ready'. The revision_id is `seq` in hex, zero-padded to
 * 64 characters, so consecutive seqs always replace (never the revision-unchanged seq bump). Its
 * build (C-STORE INV-30, BMO-186) is `'bench'`, as is that of the sweep's seeding replace-file.
 * @param {number} seq
 */
export function syntheticReplace(seq) {
  // REAL
  const rev = revHex(seq);
  const nodes = [benchModuleRow(rev)];
  const edges = [];
  for (let i = 0; i < SYNTHETIC_METHODS; i += 1) {
    const name = `m${String(i)}`;
    const key = `file:bench.py:METHOD:${name}`;
    nodes.push({
      label: 'METHOD',
      key,
      properties: {
        name,
        kind: 'function',
        signature: `${name}()`,
        params_count: 0,
        exported: true,
        async: false,
        file: BENCH_FILE,
        revision_id: rev,
        range: '1:0-3:0',
        status: 'ready',
      },
    });
    edges.push({
      type: 'DECLARES',
      fromLabel: 'MODULE',
      fromKey: BENCH_MOD,
      toLabel: 'METHOD',
      toKey: key,
      properties: {},
    });
  }
  return {
    kind: 'replace-file',
    file: BENCH_FILE,
    seq,
    revision_id: rev,
    build: 'bench',
    nodes,
    edges,
  };
}

/**
 * An ALIAS_OF graph over `size` SYMBOLs for the sweep benchmark: `fqns[i]` is `` `bench.py`/s<i>. ``,
 * and each edge `[from, to]` (indexes into fqns) is `fqns[from] -[:ALIAS_OF]-> fqns[to]`. Every
 * SYMBOL is reachable from fqns[0], the one the file defines.
 * - chain: [0,1], [1,2], ..., [size-2, size-1].
 * - cycle: the chain, then [size-1, 0].
 * - diamond: a chain of diamonds; stage k (from 0) has top t = 3k and edges [t, t+1], [t, t+2],
 *   [t+1, t+3], [t+2, t+3] in that order, t+3 being the next top. `size` must be 3k + 1.
 * Throws RangeError `unknown alias shape '<shape>'`, `alias graph size must be an integer >= 2,
 * got <size>`, or `a diamond chain needs a size of 3k + 1, got <size>`.
 * @param {'chain' | 'diamond' | 'cycle'} shape
 * @param {number} size
 * @returns {{ fqns: string[], edges: [number, number][] }}
 */
export function aliasGraph(shape, size) {
  // REAL
  if (!SHAPES.includes(shape)) throw new RangeError(`unknown alias shape '${shape}'`);
  if (!Number.isInteger(size) || size < 2) {
    throw new RangeError(`alias graph size must be an integer >= 2, got ${String(size)}`);
  }
  if (shape === 'diamond' && (size - 1) % 3 !== 0) {
    throw new RangeError(`a diamond chain needs a size of 3k + 1, got ${String(size)}`);
  }
  const fqns = Array.from({ length: size }, (_, i) => `\`${BENCH_FILE}\`/s${String(i)}.`);
  /** @type {[number, number][]} */
  const edges = [];
  if (shape === 'diamond') {
    for (let t = 0; t + 3 < size; t += 3) {
      edges.push([t, t + 1], [t, t + 2], [t + 1, t + 3], [t + 2, t + 3]);
    }
  } else {
    for (let i = 0; i < size - 1; i += 1) edges.push([i, i + 1]);
    if (shape === 'cycle') edges.push([size - 1, 0]);
  }
  return { fqns, edges };
}

/**
 * A merge-filesystem op (moves and removals empty) for a tree of 1 + dirs + dirs * filesPerDir
 * entries. directories: '.' then `d<i>` (i = 0..dirs-1), each `{ label: 'DIRECTORY', key: path,
 * properties: { path, name, status: 'ready' } }` with name the last segment ('.' for the root).
 * files: for each directory in order, `d<i>/f<j>.py` (j = 0..filesPerDir-1), each `{ label: 'FILE',
 * key: path, properties: { path, name, language: 'python', content_hash: h, revision_id: h } }`
 * with h = '5d' repeated 32 times. links (HAS_ENTRY, properties {}): '.' to every `d<i>` in order,
 * then each `d<i>` to its files in order, as `{ type, fromLabel: 'DIRECTORY', fromKey, toLabel,
 * toKey, properties }`.
 * @param {number} dirs
 * @param {number} filesPerDir
 */
export function fsTree(dirs, filesPerDir) {
  // REAL
  const directories = [dirRow('.', '.')];
  const files = [];
  const dirLinks = [];
  const fileLinks = [];
  for (let i = 0; i < dirs; i += 1) {
    const d = `d${String(i)}`;
    directories.push(dirRow(d, d));
    dirLinks.push(linkRow('.', 'DIRECTORY', d));
    for (let j = 0; j < filesPerDir; j += 1) {
      const name = `f${String(j)}.py`;
      const path = `${d}/${name}`;
      files.push(fileRow(path, name));
      fileLinks.push(linkRow(d, 'FILE', path));
    }
  }
  return mergeFs({ directories, files, links: [...dirLinks, ...fileLinks] });
}

/**
 * Checks the parsed instance record (node_modules/.cache/cpg/falkordb-test.json). Returns
 * `{ nonce }`, or `{ error }`: `the instance record is not a JSON object` (null and arrays
 * included), `the instance record names <host>:<port>, not 127.0.0.1:6381` (host as String()
 * gives it, port as JSON.stringify does, so the string '6381' shows quoted; the port must be the
 * number 6381), or `the instance record has no nonce` (absent, not a string, or empty), checked in
 * that order.
 * @param {unknown} raw
 * @returns {{ nonce: string } | { error: string }}
 */
export function checkRecord(raw) {
  // REAL
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: 'the instance record is not a JSON object' };
  }
  const host = 'host' in raw ? raw.host : undefined;
  const port = 'port' in raw ? raw.port : undefined;
  const nonce = 'nonce' in raw ? raw.nonce : undefined;
  if (host !== HOST || port !== PORT) {
    const portText = port === undefined ? 'undefined' : JSON.stringify(port);
    return {
      error: `the instance record names ${String(host)}:${portText}, not ${HOST}:${String(PORT)}`,
    };
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    return { error: 'the instance record has no nonce' };
  }
  return { nonce };
}

/**
 * The lines of a GRAPH.EXPLAIN plan that name a scan (they contain 'Scan'), trimmed, in order.
 * @param {readonly string[]} plan
 * @returns {string[]}
 */
export function scanLines(plan) {
  // REAL
  return plan.filter((line) => line.includes('Scan')).map((line) => line.trim());
}

/** Opens a fresh `cpg_test_bench_*` graph, bootstraps it, runs `body`, then drops and closes. */
async function withStore(deps, what, queryTimeoutMs, planner, body) {
  const graph = `${GRAPH_PREFIX}bench_${what}_${String(process.pid)}_${String(Date.now())}`;
  const client = await deps.FalkorClient.connect({
    host: HOST,
    port: PORT,
    graph,
    queryTimeoutMs,
    writeSocketTimeoutMs: 2 * queryTimeoutMs,
  });
  let store;
  try {
    await client.query('RETURN 1');
    await deps.bootstrapSchema(client);
    store = deps.createFalkorStore({ client, planner });
    await store.open();
    return await body(client, store);
  } finally {
    try {
      await client.dropGraph();
    } finally {
      try {
        if (store !== undefined) await store.close();
      } finally {
        await client.close();
      }
    }
  }
}

function seriesEntry(name, samples, failed, first) {
  return {
    name,
    samples,
    ...(first === undefined ? {} : { first }),
    ...(failed === undefined ? {} : { failed }),
  };
}

function coldSeries(name, times, failed) {
  const [first, ...samples] = times;
  return seriesEntry(name, samples, failed, first);
}

async function verifyReplaceReadback(client, lastSeq) {
  const rev = revHex(lastSeq);
  const { data } = await client.roQuery(
    'MATCH (n:CPG {file: $file}) RETURN n.revision_id AS rev, count(n) AS n',
    { file: BENCH_FILE },
  );
  if (data.length !== 1 || data[0]?.rev !== rev || data[0]?.n !== SYNTHETIC_METHODS + 1) {
    return `read back ${JSON.stringify(data)}, expected 450 nodes at ${rev}`;
  }
  return undefined;
}

async function measureReplace(deps, runs) {
  const writeTimes = [];
  const stmtTimes = [];
  const serverTimes = [];
  let writeFailed;
  let stmtFailed;
  const planner = deps.createCypherPlanner();
  try {
    await withStore(deps, 'replace', QUERY_TIMEOUT_MS, planner, async (client, store) => {
      await store.write(benchSeedOp());
      try {
        for (let seq = 1; seq <= runs; seq += 1) {
          const op = syntheticReplace(seq);
          // oxlint-disable-next-line no-await-in-loop -- the FILE first, as a save does; untimed
          await store.write(benchSaveOp(op.revision_id));
          const t0 = performance.now();
          // oxlint-disable-next-line no-await-in-loop -- timed sequentially in seq order
          const receipt = await store.write(op);
          const elapsed = performance.now() - t0;
          if (receipt.applied !== true || receipt.statementCount !== 1) {
            throw new Error(`seq ${String(seq)}: ${JSON.stringify(receipt)}`);
          }
          writeTimes.push(elapsed);
        }
        writeFailed = await verifyReplaceReadback(client, runs);
      } catch (error) {
        writeFailed = errMsg(error);
      }
      try {
        for (let seq = runs + 1; seq <= 2 * runs; seq += 1) {
          const op = syntheticReplace(seq);
          // oxlint-disable-next-line no-await-in-loop -- the FILE first, as a save does; untimed
          await store.write(benchSaveOp(op.revision_id));
          const plan = planner.plan(op);
          if (plan.statements.length !== 1) {
            throw new Error(
              `seq ${String(seq)}: expected 1 statement, got ${String(plan.statements.length)}`,
            );
          }
          const [s] = plan.statements;
          const t0 = performance.now();
          // oxlint-disable-next-line no-await-in-loop -- timed sequentially in seq order
          const timed = await client.query(s.cypher, s.params, { timeoutMs: s.timeoutMs });
          stmtTimes.push(performance.now() - t0);
          serverTimes.push(timed.serverMs);
        }
        stmtFailed = await verifyReplaceReadback(client, 2 * runs);
      } catch (error) {
        stmtFailed = errMsg(error);
      }
    });
  } catch (error) {
    const message = errMsg(error);
    writeFailed ??= message;
    stmtFailed ??= message;
  }
  return [
    coldSeries('replace 450n/449e, FalkorStore.write', writeTimes, writeFailed),
    coldSeries('replace 450n/449e, one statement', stmtTimes, stmtFailed),
    coldSeries('replace 450n/449e, one statement, server', serverTimes, stmtFailed),
  ];
}

async function measureSweepPair(deps, shape, size) {
  const name = `sweep ${shape} ${String(size)}`;
  const { fqns, edges } = aliasGraph(shape, size);
  const symbols = fqns.map((fqn) => ({
    label: 'SYMBOL',
    key: fqn,
    properties: { fqn, language: 'python', kind: 'variable' },
  }));
  const pairEdges = [
    {
      type: 'DEFINES',
      fromLabel: 'MODULE',
      fromKey: BENCH_MOD,
      toLabel: 'SYMBOL',
      toKey: fqns[0],
      properties: {},
    },
    ...edges.map(([from, to]) => ({
      type: 'ALIAS_OF',
      fromLabel: 'SYMBOL',
      fromKey: fqns[from],
      toLabel: 'SYMBOL',
      toKey: fqns[to],
      properties: {},
    })),
  ];
  const planner = deps.createCypherPlanner({ timeoutMs: SWEEP_TIMEOUT_MS });
  const samples = [];
  let failed;
  let lastRemoved;
  try {
    await withStore(
      deps,
      `sweep_${shape}_${String(size)}`,
      SWEEP_TIMEOUT_MS,
      planner,
      async (_client, store) => {
        for (let k = 0; k < SWEEP_RUNS; k += 1) {
          const seedSeq = 2 * k + 1;
          const delSeq = 2 * k + 2;
          const rev = revHex(seedSeq);
          try {
            // oxlint-disable-next-line no-await-in-loop -- sequential benchmark run seeding
            await store.write(benchSeedOp());
            // oxlint-disable-next-line no-await-in-loop -- sequential benchmark run seeding
            const seeded = await store.write({
              kind: 'replace-file',
              file: BENCH_FILE,
              seq: seedSeq,
              revision_id: rev,
              build: 'bench',
              nodes: [benchModuleRow(rev), ...symbols],
              edges: pairEdges,
            });
            if (seeded.applied !== true) {
              throw new Error(`seed seq ${String(seedSeq)}: ${JSON.stringify(seeded)}`);
            }
            const t0 = performance.now();
            // oxlint-disable-next-line no-await-in-loop -- timed delete runs sequentially
            const receipt = await store.write({
              kind: 'delete-file',
              file: BENCH_FILE,
              seq: delSeq,
            });
            const elapsed = performance.now() - t0;
            if (receipt.applied !== true) {
              throw new Error(`delete seq ${String(delSeq)}: ${JSON.stringify(receipt)}`);
            }
            samples.push(elapsed);
            lastRemoved = receipt.removedSymbolIds?.length ?? 0;
          } catch (error) {
            failed = errMsg(error);
            break;
          }
        }
      },
    );
  } catch (error) {
    failed ??= errMsg(error);
  }
  return {
    series: seriesEntry(name, samples, failed),
    extra:
      lastRemoved === undefined
        ? undefined
        : `${name}: the last delete removed ${String(lastRemoved)} of ${String(size)} SYMBOLs`,
  };
}

async function measureSweep(deps) {
  const series = [];
  const extra = [];
  for (const shape of SHAPES) {
    for (const size of SIZES) {
      // oxlint-disable-next-line no-await-in-loop -- each benchmark pair runs alone against cpg-test
      const result = await measureSweepPair(deps, shape, size);
      series.push(result.series);
      if (result.extra !== undefined) extra.push(result.extra);
    }
  }
  return { series, extra };
}

async function measureEntries(deps, runs) {
  const extra = [];
  let fileRes = { samples: [] };
  let dirRes = { samples: [] };
  const planner = deps.createCypherPlanner();
  const tree = fsTree(TREE_DIRS, TREE_FILES_PER_DIR);
  const restoreFile = mergeFs({
    files: tree.files.filter((r) => r.key === 'd7/f42.py'),
    links: tree.links.filter(
      (r) => r.fromKey === 'd7' && r.toLabel === 'FILE' && r.toKey === 'd7/f42.py',
    ),
  });
  const restoreDir = mergeFs({
    directories: tree.directories.filter((r) => r.key === 'd7'),
    files: tree.files.filter((r) => r.key.startsWith('d7/')),
    links: [
      ...tree.links.filter(
        (r) => r.fromKey === '.' && r.toLabel === 'DIRECTORY' && r.toKey === 'd7',
      ),
      ...tree.links.filter((r) => r.fromKey === 'd7' && r.toLabel === 'FILE'),
    ],
  });

  try {
    await withStore(deps, 'entries', QUERY_TIMEOUT_MS, planner, async (client, store) => {
      const countEntries = async () =>
        (await client.roQuery('MATCH (e) WHERE e:DIRECTORY OR e:FILE RETURN count(e) AS n')).data[0]
          ?.n;
      const timeRemovals = async (path, expected, restore) => {
        const samples = [];
        try {
          for (let i = 0; i < runs; i += 1) {
            const t0 = performance.now();
            // oxlint-disable-next-line no-await-in-loop -- timed sequentially with restore between runs
            const receipt = await store.write(mergeFs({ removals: [path] }));
            const elapsed = performance.now() - t0;
            if (receipt.applied !== true) {
              throw new Error(`removing ${path} was not applied: ${JSON.stringify(receipt)}`);
            }
            // oxlint-disable-next-line no-await-in-loop -- verify count after each removal
            const n = await countEntries();
            if (n !== expected) {
              throw new Error(
                `removing ${path} left ${String(n)} entries, expected ${String(expected)}`,
              );
            }
            samples.push(elapsed);
            // oxlint-disable-next-line no-await-in-loop -- untimed restore before the next removal
            await store.write(restore);
          }
          return { samples };
        } catch (error) {
          return { samples, failed: errMsg(error) };
        }
      };

      await store.write(tree);
      const seeded = await countEntries();
      if (seeded !== 10_000) {
        const failed = `seeded tree had ${String(seeded)} entries, expected 10000`;
        fileRes = { samples: [], failed };
        dirRes = { samples: [], failed };
      } else {
        fileRes = await timeRemovals('d7/f42.py', 9999, restoreFile);
        dirRes = await timeRemovals('d7', 9899, restoreDir);
      }

      try {
        const stmts = planner
          .plan(mergeFs({ removals: ['d7'] }))
          .statements.filter((s) => s.cypher.includes('STARTS WITH'));
        if (stmts.length === 0) {
          extra.push('entries plan: no statement uses STARTS WITH');
        } else {
          for (const s of stmts) {
            // oxlint-disable-next-line no-await-in-loop -- explain each matching statement in order
            const plan = await client.explain(s.cypher, s.params);
            for (const line of scanLines(plan)) extra.push(`entries plan: ${line}`);
          }
        }
      } catch (error) {
        extra.push(`entries plan: not explained: ${errMsg(error)}`);
      }
    });
  } catch (error) {
    const failed = errMsg(error);
    fileRes = { ...fileRes, failed: fileRes.failed ?? failed };
    dirRes = { ...dirRes, failed: dirRes.failed ?? failed };
  }

  return {
    series: [
      seriesEntry('entries removal, a FILE in a 10k tree', fileRes.samples, fileRes.failed),
      seriesEntry(
        'entries removal, a DIRECTORY subtree in a 10k tree',
        dirRes.samples,
        dirRes.failed,
      ),
    ],
    extra,
  };
}

async function verifyInstance(root, send) {
  let rawText;
  try {
    rawText = readFileSync(join(root, RECORD_REL), 'utf8');
  } catch {
    return { error: `no instance record at ${RECORD_REL}` };
  }
  let record;
  try {
    record = JSON.parse(rawText);
  } catch {
    return { error: `the instance record at ${RECORD_REL} is not JSON` };
  }
  const checked = checkRecord(record);
  if ('error' in checked) return checked;

  const target = { host: HOST, port: PORT };
  let seen;
  try {
    seen = await send(target, ['GET', NONCE_KEY]);
  } catch {
    return { error: `nothing at ${HOST}:${String(PORT)} answered GET ${NONCE_KEY}` };
  }
  if (seen !== checked.nonce) {
    return { error: `${NONCE_KEY} at ${HOST}:${String(PORT)} is not the recorded nonce` };
  }
  let graphs;
  try {
    graphs = await send(target, ['GRAPH.LIST']);
  } catch {
    return { error: `nothing at ${HOST}:${String(PORT)} answered GRAPH.LIST` };
  }
  if (!Array.isArray(graphs)) {
    return { error: `nothing at ${HOST}:${String(PORT)} answered GRAPH.LIST` };
  }
  for (const name of graphs) {
    if (typeof name !== 'string' || !name.startsWith(GRAPH_PREFIX)) {
      return {
        error: `graph ${String(name)} on ${HOST}:${String(PORT)} is not a ${GRAPH_PREFIX} graph`,
      };
    }
  }
  return { record };
}

/**
 * Runs the command (see the header). Writes the report through `io.stdout` and every failure
 * through `io.stderr` as `bench-falkor: <reason>\n`; a usage error adds USAGE on its own line and
 * is found before anything is read or dialled. cpg-test is then checked in order, each failure
 * reading `bench-falkor: cpg-test is not usable: <why>; start it with \`bun run db:test:up\``:
 * `no instance record at node_modules/.cache/cpg/falkordb-test.json`, `the instance record at
 * node_modules/.cache/cpg/falkordb-test.json is not JSON`, checkRecord's error (all three before
 * any connection), then through `io.send` to `{ host: '127.0.0.1', port: 6381 }`: `GET
 * cpg:harness:instance` (a rejection: `nothing at 127.0.0.1:6381 answered GET
 * cpg:harness:instance`; a reply other than the recorded nonce: `cpg:harness:instance at
 * 127.0.0.1:6381 is not the recorded nonce`), then `GRAPH.LIST` (a rejection: `nothing at
 * 127.0.0.1:6381 answered GRAPH.LIST`; the first name in reply order that does not start with
 * `cpg_test_`: `graph <name> on 127.0.0.1:6381 is not a cpg_test_ graph`). Only then is the store
 * loaded from its dist (`the store is not built: run \`tsc -b packages/store\``, not with the
 * cpg-test prefix) and are the measurements run. `io.root` is the repository root (default: the
 * directory above tools/); `io.send` defaults to sendRespCommand (tools/lib/compose-instance.mjs).
 * Run as a script, the process exits with main's code.
 * @param {readonly string[]} argv
 * @param {{ root?: string, stdout?: (s: string) => void, stderr?: (s: string) => void,
 *   send?: (target: { host: string, port: number }, args: readonly string[]) => Promise<unknown> }} [io]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, io = {}) {
  // REAL
  const root = io.root ?? DEFAULT_ROOT;
  const stdout = io.stdout ?? ((s) => void process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => void process.stderr.write(s));
  const send = io.send ?? sendRespCommand;

  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    stderr(`bench-falkor: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  const { runs } = parsed;

  const checked = await verifyInstance(root, send);
  if ('error' in checked) {
    stderr(
      `bench-falkor: cpg-test is not usable: ${checked.error}; start it with \`bun run db:test:up\`\n`,
    );
    return 1;
  }

  let deps;
  try {
    const req = createRequire(import.meta.url);
    const { createFalkorStore, createCypherPlanner, bootstrapSchema } = req(
      join(root, 'packages/store/dist/index.js'),
    );
    const { FalkorClient } = req(join(root, 'packages/falkordb-service/dist/index.js'));
    if (
      typeof createFalkorStore !== 'function' ||
      typeof createCypherPlanner !== 'function' ||
      typeof bootstrapSchema !== 'function' ||
      typeof FalkorClient?.connect !== 'function'
    ) {
      throw new Error('store dist missing expected exports');
    }
    deps = { createFalkorStore, createCypherPlanner, bootstrapSchema, FalkorClient };
  } catch {
    stderr('bench-falkor: the store is not built: run `tsc -b packages/store`\n');
    return 1;
  }

  const cpuList = cpus();
  const conditions = {
    instance: `${HOST}:${String(PORT)} (cpg-test)`,
    image: typeof checked.record.image === 'string' ? checked.record.image : 'unknown',
    platform: `${platform()} ${release()} ${arch()}`,
    cpu: `${cpuList[0]?.model.trim() || 'unknown'} x${String(cpuList.length)}`,
    node: process.version,
    date: new Date().toISOString().slice(0, 10),
    runs: String(runs),
  };

  const replaceSeries = await measureReplace(deps, runs);
  const sweep = await measureSweep(deps);
  const entries = await measureEntries(deps, runs);

  stdout(
    `${reportLines({ conditions, series: [...replaceSeries, ...sweep.series, ...entries.series] }).join('\n')}\n`,
  );
  for (const line of [...sweep.extra, ...entries.extra]) stdout(`${line}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
