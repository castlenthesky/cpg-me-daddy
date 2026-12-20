# 01: Where CPU and RAM go today (measured)

Part of [the 2026-12-13 performance research](README.md).

**Scope:** build HEAD (`74cea92`) and measure real runs: RSS of the main process and every child, CPU-seconds, a CPU profile per stage, heap dominators, idle watch, and a single save.

**Machine:** Apple M5 Max (18 cores, 64 GB), node 26.10.

**Noise.** Another agent's basedpyright benchmark (about 96% CPU, 2.9 GB) was running at the same time, and other agents were writing to the dev FalkorDB. Trust the memory and CPU-seconds figures over wall time.

**Corrections to the starting assumptions:**
- PARSE no longer uses web-tree-sitter wasm. It runs on the native Rust addon (`packages/parse/native`).
- TypeScript resolution (ts-path) runs in-process; there is no tsserver child.
- basedpyright is off by default (`resolve.python.basedpyright: off`).

**Method:** `cpg index` into the memory store, under `/usr/bin/time -l` plus a 250 ms process-tree sampler (`ps -o rss,pcpu`); `node --cpu-prof`; heap snapshots with a dominator analysis.

## Runs

| repo | files indexed | LOC (approx) | nodes / edges | wall | CPU-s | peak RSS, main | peak RSS, children |
|---|---|---|---|---|---|---|---|
| cpg-me-daddy | 293 | 85k | 78.6k / 162k | 4.2 s | 4.9 | 551 MB | uv/Python probe, 17 MB, under 0.1 s |
| mastra/packages/core | 581 (tests excluded) | 171k | 108.7k / 220k | 5.9 s | 6.6 | 686 MB | same probe |
| agent-framework/python | 1069 | 300k | 270.6k / 729k | 19.8 s | 23.3 | **1443 MB** | same probe |
| agent-framework, `basedpyright: fill` | 1069 | 300k | same | **119 s** | 36 (node) + **97 (basedpyright)** | 1534 MB | **basedpyright 2715 MB**, whole tree **3.46 GB**, 11,157 sites timed out |
| agent-framework, index + full graph read + analyze (`bench/joern-diff/cpg-dump.mjs`) | 1069 | | 261.5k / 729k | 20.9 s | 25.8 | **2847 MB** | |
| mastra into FalkorDB (`--store falkor`) | | | | 179 s, **failed** | 5.9 | 502 MB | not sampled |

**A full graph read roughly doubles RSS.** Reading the whole graph back for analyze took agent-framework from 1.44 GB to 2.85 GB. The VS Code panel refresh and the MCP server's queries do the same kind of full read.

**The FalkorDB run is inconclusive.**
- It failed with "no reply from FalkorDB within 60000 ms" on `src/bundler/index.ts`, while node used only 5.9 CPU-s of the 179 s.
- The server stopped answering PING for a few minutes, then recovered.
- Other agents were using the same database, so this run does not show whether cpg caused the stall.

**Larger repos from the 2026-12-13 eval** (`docs/evals/corpus/2026-12-13/data/projects.csv`, GNU time):

| repo | peak RSS | other |
|---|---|---|
| pydantic-ai | 2930 MB | 481k nodes, 56 s |
| agent-framework | 2166 MB | |
| mastra | 1861 MB | |

## Stage breakdown (`--cpu-prof`, self time)

**agent-framework,** 20.8 s profiled:

| share | where |
|---|---|
| **19.4%** | `extract/digest`: `canonical` 6.4%, `fnv1a32` 7.1%, `elementDigest` 3.0% |
| **15.4%** | `extract/cfg/dataflow` (`reachingDefinitions`, `add`, `factName`, `apply`) |
| ~9% | parse (native addon plus the node adapter) |
| 4.6% | `resolve/apply` |
| 4.3% | `sink/file-writes` |
| 3.8% | `engine/resolve-pass` |
| 4.0% | GC |
| 6.3% | idle |

Inclusive: the extractor is 59%, the resolve pass 10.9%, the memory store 7.7%.

**mastra:** `digest` is **22.4%**, parse about 13%, the TypeScript extractor about 8%, `readFileUtf8` 4%.

## What fills the heap

Heap snapshot plus dominator tree, after index and a GC.

**agent-framework.** 430 MB live, but 1035 MB in use before the GC. About 640 MB is short-lived garbage, and V8 keeps the RSS: 1.32 GB even after the GC.

**331 MB (77%) is the MemoryStore's `IndexedGraph`** (`packages/sink/src/indexed-graph.ts:190-200`):

| part | size |
|---|---|
| `ins` map | 48 MB |
| `outs` map | 46 MB |
| `edges` Set | 20 MB |
| `first` | 7 MB |
| `byFile` | 6.7 MB |
| `order` | 5 MB |
| node and edge objects | 2.56M plain Objects (122 MB) and 1.69M strings (64 MB) |
| per-node in/out adjacency sets | **470k small `Set`s**: 14 MB, plus about 120 MB of hash-table arrays |

Another 32 MB is the parser's `Uint32Array` pool (`packages/parse/src/native.ts:210-253`). It grows to the largest file ever parsed and is never shrunk.

**cpg-me-daddy:** 120 MB live, of which 85 MB is the graph.

**Bytes per node:**

| measure | value |
|---|---|
| graph alone | about 1.2 KB per node; 330 B per graph element (node or edge) |
| whole live heap | 1.6 KB per node |
| RSS | about **5.3 KB per node** (1443 MB / 270k) |

## Watch mode

`cpg watch` on scratch copies of agent-framework and mastra, 160 s each.

- **Idle CPU is 0.0%** across 60+ s on both, sampled every 250 ms.
- Idle RSS: 1.49 GB on agent-framework, 567 MB on mastra.
- The index inside watch cost 26.8 CPU-s on agent-framework.
- The 5-minute rescan (forced with SIGHUP) costs about 1.1 CPU-s on agent-framework when nothing changed.

**One save** (appending one line):

| repo | file | time | NDJSON written to stdout |
|---|---|---|---|
| agent-framework | `_agents.py` (105 KB) | **2.48 s** at about 100% CPU | 1.6 MB |
| agent-framework | `_types.py` (239 KB) | **2.31 s** | 4.5 MB |
| mastra | `agent-legacy.ts` | 0.53 s | 625 KB |
| mastra | `logger/index.ts` | 0.43 s | 7 KB |

Profile of the agent-framework saves: **89.5% is `runResolvePass`**. Extracting the saved file is only 5%.

**Live MCP servers.**
- Two `apps/mcp/dist/main.js --workspace .` processes on this repo had been up about 46 h.
- One was at **893 MB** RSS, against 551 MB for a fresh index of the same repo. That looks like growth.
- They had used 13.9 and 12.8 CPU-minutes, and were idle at 0% while sampled.
- Each runs its own engine, so the work is duplicated.

**VS Code extension** (read from the code, not launched).
- The engine runs in a `worker_threads` Worker inside the extension host, limited only by `maxYoungGenerationSizeMb: 12` (`apps/vscode/src/engine-client.ts:24,92`).
- A refresh calls `engine.inspect`, copies the whole payload to the host thread, which runs analyze on it (`apps/vscode/src/graph-session.ts:575`), and copies it again to the webview.
- Expect at least 2-3 copies of the graph in one process, in line with the 2.85 GB analyze measurement.

## Top 5 hotspots

**1. Every save re-runs whole-workspace resolve work.**
- `runResolvePass` re-seals every held file (`packages/engine/src/resolve-pass.ts:370-378`, `sealExtractedFiles` plus `lookupFile`).
- It rebuilds `createDefinitionLookup` over the whole set (`:393`).
- `applyResolutions(set, batches)` walks every file's batches (`:542`; `packages/resolve/src/apply.ts:117-160`).
- That is 2.1 CPU-s per save at 1069 files, and it grows with the repo.
- The CLI watch also prints 1.6-4.5 MB of NDJSON per save.

**2. The MemoryStore layout costs about 1.2 KB per node.** Two Maps of `Set<Slot>` per node id plus a `{node, rank}` wrapper per node (`packages/sink/src/indexed-graph.ts:190-200`; `addToSetMap` at `:164`). That is 470k tiny Sets and 2.5M objects, 77% of the live heap.

**3. The content digest is 19-22% of index CPU.** `elementDigest` (`packages/extract/src/digest.ts:58-74`) serialises every element to canonical JSON with sorted keys, sorts the lines, joins them into one string, and runs FNV in a JavaScript loop (`:26-33`). It runs for every file on index and on every save.

**4. Short-lived garbage keeps RSS at about 3× the live data.** Heap in use is 1035 MB at the end of index against 397 MB live, and RSS stays at 1.3-1.4 GB after GC. A full-graph read plus analyze then doubles it to 2.85 GB.

**5. basedpyright `fill` multiplies the cost by about 6:** a 2.7 GB child, 97 CPU-s, 119 s wall, 11k timed-out sites. It is off by default.

**Also CPU-heavy:** Python reaching-definitions dataflow (`packages/extract/src/cfg/dataflow.ts`, string-keyed fact Sets copied on every transfer at `:52-81`) is 15% of index CPU.

## Not measured

- **FalkorDB server memory and CPU.** The container stalled during the run, with other agents writing to it, and `docker stats` hung.
- **A real VS Code extension host.** Not launched; the section above is read from the code.
- **A heap snapshot of pydantic-ai.** The repo isn't checked out here, so its figures come from the eval CSV.
- **What creates the short-lived garbage.** Its size was measured, not where it is allocated.
- **The idle cost of the Linux inotify backend.** Only macOS FSEvents was used.

## Reproducing

The scratch scripts (a 250 ms process-tree sampler, a `--cpu-prof` wrapper, a dominator-tree reducer for heap snapshots) were not kept. To reproduce:
1. Run `cpg index <repo>` under `/usr/bin/time -l` and sample `ps -o pid,ppid,rss,pcpu` over the process tree.
2. Re-run with `node --cpu-prof` for the stage table.
3. For heap attribution, take `v8.writeHeapSnapshot()` after index and a GC.
