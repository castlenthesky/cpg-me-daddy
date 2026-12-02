#!/usr/bin/env node
// SEAT (U5 refinement S5, BMO-73; controller decision 183c): the local FalkorDB benchmarks. Report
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

/**
 * Parses `[--runs N]`. Returns `{ runs }` (DEFAULT_RUNS without the flag), or `{ error }`:
 * `--runs must be a positive integer, got '<v>'` when N is not decimal digits without a leading
 * zero (so not 0, not signed, not a fraction or exponent; '' when the value is missing), and
 * `unknown argument '<a>'` for anything else.
 * @param {readonly string[]} argv
 * @returns {{ runs: number } | { error: string }}
 */
export function parseArgs(argv) {
  // SEAT
  throw new Error(`SEAT: parseArgs(${argv.length} args)`);
}

/**
 * The synthetic 450-node/449-edge file of M-FALKOR-atomic as a replace-file of `bench.py` at `seq`:
 * the MODULE `file:bench.py:MODULE:$root` (name 'bench') first, then 449 METHODs
 * `file:bench.py:METHOD:m<i>` (i = 0..448, name `m<i>`, kind 'function', signature `m<i>()`,
 * params_count 0, exported true, async false), and 449 DECLARES edges from the MODULE to each
 * METHOD in that order, with empty properties. Every node carries file 'bench.py', the op's
 * revision_id, range '1:0-3:0' and status 'ready'. The revision_id is `seq` in hex, zero-padded to
 * 64 characters, so consecutive seqs always replace (never the revision-unchanged seq bump).
 * @param {number} seq
 */
export function syntheticReplace(seq) {
  // SEAT
  throw new Error(`SEAT: syntheticReplace(${seq})`);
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
  // SEAT
  throw new Error(`SEAT: aliasGraph(${shape}, ${size})`);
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
  // SEAT
  throw new Error(`SEAT: fsTree(${dirs}, ${filesPerDir})`);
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
  // SEAT
  throw new Error(`SEAT: checkRecord(${typeof raw})`);
}

/**
 * The lines of a GRAPH.EXPLAIN plan that name a scan (they contain 'Scan'), trimmed, in order.
 * @param {readonly string[]} plan
 * @returns {string[]}
 */
export function scanLines(plan) {
  // SEAT
  throw new Error(`SEAT: scanLines(${plan.length} lines)`);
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
  // SEAT
  throw new Error(`SEAT: main(${argv.length} args, ${Object.keys(io).length} io)`);
}
