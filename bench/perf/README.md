# bench/perf: CPU, memory and wall-clock benchmark for cpg

Measures what each optimization round changes. Results and write-ups live in
[`docs/research/performance/2026-12-13/benchmarks/`](../../docs/research/performance/2026-12-13/benchmarks/README.md).
macOS only (it reads `/usr/bin/time -l`, `pmset`, `top` and `memory_pressure`).

## Run a round

```sh
node bench/perf/run.mjs --round R0-baseline --build --clone
node bench/perf/compare.mjs docs/research/performance/2026-12-13/benchmarks/data R0-baseline            # one round
node bench/perf/compare.mjs docs/research/performance/2026-12-13/benchmarks/data R0-baseline R1-foo     # deltas
```

`--build` runs `bun run clean && bun run compile` first. `--clone` fetches any corpus repo that is
missing, at its pin. `--repos` and `--scenarios` narrow a run. `--no-gate` is for smoke tests only:
its results are not reported.

## Corpus

[`corpus.tsv`](corpus.tsv) lists 6 of the 17 projects in `bench/joern-diff/pins.tsv`, at the same
pinned commits: requests, hono, fastapi, django, mastra (`packages/core`) and agent-framework
(`python`). They cover small, medium and large, in Python and TypeScript. The runner refuses a
checkout that is not at its pin or is dirty.

## Scenarios

| id           | process measured                                                                                                                                                                                                                                                                                                              | key metrics                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `s1-index`   | `cpg index <ws> --store memory`                                                                                                                                                                                                                                                                                               | wall, CPU-s, instructions retired, peak RSS, peak footprint, node and edge counts                 |
| `s2-analyze` | `bench/joern-diff/cpg-dump.mjs`: index, a full graph read (`inspect`), analyze                                                                                                                                                                                                                                                | the same, plus `inspectMs`, `analyzeMs` and the graph fingerprint                                 |
| `s3-verify`  | `cpg verify <ws>`                                                                                                                                                                                                                                                                                                             | wall, CPU-s, peak RSS; the verify state                                                           |
| `s4-save`    | `cpg watch <ws>`; after `ready`, 10 appends of one comment line to the repo's save file, each waited until its batch lands and the watch is quiet for 1 s                                                                                                                                                                     | time to ready, per-save latency (batch `at` − write time), CPU-s per save, RSS after the saves    |
| `s5-mcp`     | `apps/mcp/dist/main.js --workspace <ws>` over stdio: `wait_for_ready`, then a fixed query set (graph_status; find_symbol, callers_of, callees_of and symbol_details per symbol; file_outline, imports and importers on the save file) over 4 generations, each later one made by one append and `wait_for_ready` on that file | time to ready, CPU-s after ready, per-tool p50, sum of query time, update latency, RSS at the end |

Every process runs under `/usr/bin/time -l`: its own peak RSS, peak memory footprint, user and
sys CPU, page reclaims, instructions retired and cycles. A 250 ms `ps` sampler also records the
peak RSS and CPU time of its whole process tree.

Instructions retired is the least noisy CPU figure, because it does not depend on clock speed or on
which cores ran the code. CPU-s and wall clock are still reported.

**Graph fingerprint (S2).** The sha256 of the sorted, key-sorted node and edge lines. It comes in two
forms:

- strict: every field;
- structural: leaves out `revision_id`, `content_hash`, `body_hash`, `interface_hash` and `extract_build`.

A round that is not meant to change the graph must leave both unchanged. A round that changes only
digests must leave the structural one unchanged.

## The VS Code host's verify (`vscode-verify.mjs`)

None of the five scenarios runs an extension host, so the host's automatic verify (bet 2) has its own
probe. It runs on the build in the checkout, so build first:

```sh
bun run clean && bun run compile
node bench/perf/vscode-verify.mjs --round R10-verify-idle            # mastra and agent-framework
node bench/perf/vscode-verify.mjs --round smoke --repos hono --reps 1 --warmup 0 --no-gate
```

It has two parts:

- **One verify run.** It indexes the workspace as `GraphSession` does, then runs the extension's own
  `verifyPayload` and `workspaceProbe` from `apps/vscode/dist` on that payload, then `analyze`, which
  follows each verify run that is shown. It reads files through `node:fs` with
  `vscode.workspace.fs`'s type numbers, on its own main thread. It records wall, process CPU, main-thread
  busy time (event-loop utilization), the longest event-loop stall, files listed and read, and MB read;
  the verify state and each check's state must not change between rounds.
- **Runs per save.** It replays a fixed save trace (70 saves in four phases: editing, window unfocused,
  graph view hidden, editing with pauses; then 2 minutes in view) through the build's own
  `VerifyScheduler` on a fake clock. A run lasts the measured median wall, and a run whose graph moved
  is stale, as in the session. A build whose scheduler has `setActive` is told `focused && visible` per
  phase, as `GraphSession` does.

Cost per save is runs × the median cost of one run, over the 70 saves. Results go to
`<out>/<round>/vscode-verify.<repo>.json`. The idle gate runs as it does in `run.mjs`. `compare.mjs`
does not read these files.

## The idle gate

[`idle-gate.mjs`](idle-gate.mjs) must pass before every run. It is the full check before each
(scenario, repo) block, and the quick one before each repetition inside it.

| check                                                                                                                                                                   | full                      | quick                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------ |
| on AC power, Low Power Mode off                                                                                                                                         | yes                       | yes                      |
| `pmset -g therm` reports no CPU speed limit                                                                                                                             | yes                       | yes                      |
| system CPU idle in every window                                                                                                                                         | ≥ 97% in 3 windows of 5 s | ≥ 95% in 1 window of 2 s |
| 1-minute load average                                                                                                                                                   | < 1.5                     | not checked              |
| no process outside the harness's tree above 10% CPU; none on the heavy list (node, bun, java, basedpyright, vitest, tsc, docker, mds_stores, backupd, cargo …) above 2% | yes                       | yes                      |
| `memory_pressure` free ≥ 40%, swap not growing                                                                                                                          | yes                       | yes                      |

When a check fails, the gate waits 15 s and tries again, up to `CPG_BENCH_GATE_TIMEOUT_S` (1800 s by
default). Each result stores the snapshot that let it run. `node bench/perf/idle-gate.mjs` runs the
gate on its own.

## Statistics

Each cell runs 1 warm-up, which is dropped, then 5 measured runs. All runs are in series.
[`compare.mjs`](compare.mjs) reports the median and MAD for each cell.

A change between two rounds counts as real only when both of these hold:

- |Δ median| > max(3 × the larger MAD, 3% of the base median);
- the two sets of runs do not overlap.

Anything less is reported as "no detectable change". Counts (nodes, edges, files) and fingerprints
must match exactly.
