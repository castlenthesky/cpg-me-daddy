# Performance research, 2026-12-13: CPU and RAM

**Question.** The owner reported that cpg "eats the user's computer's resources". Where do CPU and RAM go, does the whole graph need to stay in memory, and what should we optimize first? Every option was on the table, a port to another language included.

**Method.** Eight agents investigated in parallel, each on one path. Seven read code and wrote benchmarks in scratch space; one built HEAD and measured real runs. No source file was changed. The four claims the ranking rests on were then checked by hand against the code (see "Verified by hand" below).

- **Tree:** `master` at `74cea92`.
- **Machine:** Apple M5 Max (18 cores, 64 GB), node 26.10.
- **Noise:** the agents ran at the same time on one laptop. Treat wall times as approximate; memory and CPU-seconds hold up better.

**Status.** This is research, not plan. Anything adopted from it goes into `docs/outline/` (decisions and milestones) through the usual process; `docs/outline/README.md` remains authoritative. Numbers quoted here are not entries in `06-measurements.yaml` until someone re-measures them there with their conditions.

## Done so far (2026-12-20)

The Tier 1 rounds R1 to R7 of [the benchmarks](benchmarks/README.md), R8, R9 and R10, are merged to `master`, one commit each. R1-R7 cover most of bets 1, 3 and 4. R8 is a fix found while profiling for bet 6: it removes most of the save-path CPU, which shrinks bet 6. R10 is the first half of bet 2. Bet 5 is not started.

**Open follow-ups, in order:**
1. A smaller bet 6: pass the resolve pass's definition lookup into `applyResolutions` (it is built twice per pass), then profile a save again before any incremental design. Since R9, the resolve pass is the larger part of what an MCP generation allocates.
2. The rest of bet 2: pause the watch and its 5-minute rescan while the view is hidden or the window unfocused, then catch up with a rescan. Pause the cosmos simulation on `visibilitychange`, or drop `retainContextWhenHidden`. Move the on-demand verify and analyze into the engine worker (see R10 below).
3. The digest format change behind the rest of bet 3 needs an owner decision (C-EXTRACT I18).
4. Owner confirmation: R10's amendment of C-EXT OQ-5 (30 s idle, paused when hidden or unfocused; see R10 below).

| round | change | commit |
|---|---|---|
| R1 | MCP and the VS Code engine worker read the graph without a deep copy: `CpgEngine.inspectShared` (MemoryStore `readShared`); `inspect` keeps its copy | `2e1dc26` |
| R2 | verify's `asOfSeq` reads the store's seq without `inspect()`'s whole-graph digest | `20fdc46` |
| R3 | the VS Code graph host, the inspector host and the CLI live picture apply a delta in place, O(delta), through `LiveGraph` in `@cpg/model`; `applyGraphDelta` stays the pure spec | `bc979c7` |
| R4 | `elementDigest` gives the same digests about 30% faster (native JSON over key-sorted copies, native sort, FNV over the lines) | `f580e3d` |
| R5 | `callers_of` looks its target up in a lazily built index instead of scanning every call | `7f4d507` |
| R6 | `find_symbol` folds each name once per payload | `f9613b8` |
| R7 | a store write copies primitive property values without `structuredClone` | `066be28` |
| R8 | `applyResolutions` gathers each file's import sites once, instead of scanning every ref site of the set once per file with loads: save latency −70% on mastra | `63c73cc` |
| R9 | the MCP update path drops the whole-graph arrays and maps it built and discarded each generation: query time −35%, peak RSS −12.8% at the median (not beyond noise) | `66778d9` |
| R10 | the VS Code host's automatic verify (and the analyze after it) waits 30 s after the last change, and pauses while the graph view is hidden or the window unfocused; `cpg.verify` still runs the full verify at once: automatic verify work per save −86% on mastra and agent-framework | `ca9420e` |

**Measured on mastra** (`packages/core`, 276k nodes) against a fresh baseline at `7929aa4`. The rounds were measured together, five runs per cell: 19 metrics better, 0 worse, and the graph is structurally unchanged ([write-up](benchmarks/R1-R7-tier1.md)):

| scenario | metric | before | after | Δ |
|---|---|---:|---:|---:|
| MCP | peak RSS | 3,542 MB | 1,769 MB | −50% |
| | query time, sum | 2,796 ms | 1,229 ms | −56% |
| | CPU after ready | 12.8 s | 7.3 s | −43% |
| verify | peak RSS | 2,522 MB | 1,559 MB | −38% |
| | wall | 17.6 s | 14.2 s | −19% |
| index | CPU | 17.6 s | 16.5 s | −6% |
| save under watch | latency | 1,514 ms | 1,511 ms | no change |

**R8 (2026-12-20).** A CPU profile of three one-line saves of `_agents.py` on agent-framework (`cpg watch`, `--cpu-prof`, sampled every 0.5 ms) showed the whole-workspace work that bet 6 targets was not the main cost. Sealing the set and building the definition lookup were about 4% of save CPU. About 80% was one quadratic loop: the LOADS step of `applyResolutions` (`packages/resolve/src/apply.ts`) scanned every ref site of the set for each file with loads. R8 groups the sites by file in one walk, in the same order, so the edges are unchanged.

| agent-framework, 3 saves (one profile each) | before | after | Δ |
|---|---:|---:|---:|
| CPU busy in the save window | 5.34 s | 0.92 s | −83% |
| save latency (append to batch event) | about 1.85 s | about 0.6 s | about −67% |

**Measured on mastra** against `R1-R7-tier1`, five runs per cell ([write-up](benchmarks/R8-loads-index.md)): save latency 1,511 → 447 ms (−70%), CPU per save 1.83 → 0.76 s (−59%), MCP update 1,570 → 499 ms (−68%), MCP CPU after ready 7.30 → 3.23 s (−56%). One metric got worse: MCP peak RSS, 1,769 → 2,276 MB (+29%). A same-session control confirms that the rise comes from R8. A run with old space capped at 1.5 GB shows it is uncollected garbage, not retained memory: R8 does the same allocation in less time. R8 is kept; cutting the MCP update path's allocation is the follow-up.

**R9 (2026-12-20)** answers R8's memory rise. A profile of one S5 session on mastra put the peak in large-object space: it grew from 185 MB at ready to 445 MB over three updates while old space stayed flat, because the MCP server built arrays and maps the size of the graph each generation and dropped them, and only a full collection frees those. R9 removes them; allocation after ready fell from 4.6 GB to 2.2 GB. Against a same-session control at the commit before it, five runs per cell ([write-up](benchmarks/R9-mcp-alloc.md)): S5 query time 1,176 → 766 ms (−35%), peak RSS 2,154 → 1,878 MB (−12.8%, but one overlapping run keeps it under the noise rule), CPU after ready 3.17 → 2.49 s (−21.5%, under the rule), nothing worse. The control's S5 reproduces `R8-loads-index`, and its S1-S4 show that the 5-12% R8 → R9 drift in those scenarios comes from the session and the rebase, not R9. R9 is kept as an exception; the owner confirmed it on 2026-12-20.

**R10 (2026-12-20)** is the first half of bet 2. The VS Code host ran verify 500 ms after every graph change: every workspace file listed and SHA-256-hashed on the extension host's main thread, then analyze over the whole graph on the same thread. R10 waits 30 s after the last change, and pauses while the graph view is hidden or the window is unfocused. A change made meanwhile is owed and runs once both hold again. `cpg.verify` is unchanged: the full verify, at once. No check changed, and C-EXT OQ-5 is amended to match (owner to confirm). No bench/perf scenario runs an extension host, so R10 adds `bench/perf/vscode-verify.mjs`. It measures one run with the extension's own code, then replays a fixed 70-save trace through each build's scheduler ([write-up](benchmarks/R10-verify-idle.md)). One run costs the same in both builds (mastra: 1,585 files, 20.4 MB, about 240-270 ms wall and 480-535 ms CPU, plus 660 ms of analyze on the main thread). Runs per save fell from 1 to 0.14, so per save on mastra verify CPU went 535 → 68 ms, main-thread busy 873 → 121 ms and MB hashed 20.4 → 2.9; agent-framework is the same within 1%. The gain depends on the trace: saves that are all more than 30 s apart and in view gain nothing.

R3 has no scenario; a microbenchmark puts it at 34.7 ms down to 0.12 ms per save-sized delta on a 250k-node, 700k-edge graph. The save latency is unchanged because it is almost all the whole-workspace resolve pass, which is bet 6.

**What changed against the bets as written:**
- **Bet 3:** the digest values are unchanged, so the build stamp did not bump. The bigger gain the bet describes (a native hash and a serializer per shape) changes the digest format, which is C-EXTRACT I18 and its golden values. That is an owner decision.
- **Bet 1:** `applyGraphDelta` itself stayed pure. The in-place apply is a separate holder, `LiveGraph`, and a property test holds it to `applyGraphDelta` after every delta. The inspector page still uses `applyGraphDelta`, because its per-delta render-report reads the whole payload anyway.
- **R1:** the CLI's `analyze` verb still copies the graph, because its tests pin `inspect`.

## Files

| file | path investigated |
|---|---|
| [01-measurement.md](01-measurement.md) | Real runs: RSS per process, CPU-seconds, CPU profiles, heap dominators, idle watch, one save |
| [02-vscode-host.md](02-vscode-host.md) | The extension's process model, webview, per-save work, pausing, multiple windows |
| [03-graph-residency.md](03-graph-residency.md) | How many copies of the graph exist, bytes per node, alternatives (interning, columnar, SQLite) |
| [04-event-bus.md](04-event-bus.md) | Delivery to consumers, the delta log, a shared daemon, the warm-start cache, demand-driven resolution |
| [05-in-memory-stores.md](05-in-memory-stores.md) | MemoryStore, the MCP indexes and the resolver lookup: data structures, query paths, prototyped fixes |
| [06-parse-extract.md](06-parse-extract.md) | The parse/extract hot path, the digest, the cold-index walker, worker threads |
| [07-resolver.md](07-resolver.md) | basedpyright cost and settings; ty, pyrefly, tsgo and an in-process TS Program benchmarked |
| [08-language-port.md](08-language-port.md) | No port, a hybrid, or a full Rust/Go port |

## What is actually expensive

**Not idle spin.** Watch mode measured 0.0% CPU at rest. A rescan that finds nothing to do costs about 1 CPU-s.

**1. Every save does whole-repo work.**
- The engine rebuilds the whole-workspace resolution set and definition lookup on every save (`packages/engine/src/resolve-pass.ts:370-394`). On agent-framework (1,069 Python files) that is about 2.4 CPU-s per one-line save, 89.5% of it resolve.
- The VS Code host re-lists every workspace file and SHA-256-hashes each one to verify the graph (`apps/vscode/src/verify-payload.ts:58-70, 132-133`), on the extension host's main thread.

**2. The graph is copied 3 to 6 times, at about 1.2 KB per node.**
- `readAll()` deep-copies the store with `structuredClone`.
- MCP takes such a copy after every change (`apps/mcp/src/graph-source.ts:203`).
- verify gets one sequence number through a whole-graph `inspect()` (`packages/engine/src/engine.ts:521`).
- The VS Code host keeps its own copy, and so does the webview.
- `applyGraphDelta` rebuilds the arrays in O(graph) for every delta.
- On agent-framework, one full read for analyze takes RSS from 1.44 GB to 2.85 GB.

**3. One engine per front door.** VS Code (one per window), `cpg watch` and `cpg mcp` each index the repo and hold their own graph. During this research two MCP servers on this repo had been up about 46 hours; one sat at 893 MB against 551 MB for a fresh index.

**4. Index CPU goes to extraction, not parsing.**
- Parsing is already a Rust napi addon and is about 7% of per-file CPU.
- `elementDigest` (generic canonical JSON plus a JavaScript FNV loop) is 19-22% of index CPU.
- Python reaching-definitions dataflow is another 15%.
- The extractor walks each tree 12-15 times.

**5. The checker, when it is switched on, multiplies everything.**
- basedpyright `fill` on agent-framework took 119 s instead of 20 s, with a 2.7 GB child process and 11k sites timed out.
- It is off by default, and the watch's per-save pass never uses it.

## What to optimize first: the ranked bets

The ranking is gain per effort, with one constraint the owner set and that is never traded: **no accuracy loss** (graded precision; refuse rather than guess).

### Tier 1: small, no accuracy risk, likely the largest felt difference

**1. Stop copying the graph.**
- MCP reads with `readShared()` instead of `readAll()`: −850 MB and −1.7 s per generation at 1M nodes, about −200 MB and −0.4 s at this repo's size.
- verify's `asOfSeq` reads the store's seq directly instead of through `inspect()`: −4.7 s per verify at 1M.
- The VS Code host keeps no full payload.
- `applyGraphDelta` becomes an in-place, indexed apply: O(delta) instead of O(graph).
- Expected: −40 to 60% RAM for MCP and VS Code.
- Evidence: [03](03-graph-residency.md), [05](05-in-memory-stores.md), [02](02-vscode-host.md).
- **Status:** done, except "the VS Code host keeps no full payload": the host now applies deltas in place (R3) but still holds the graph. MCP's shared read is R1, `asOfSeq` is R2, and the in-place apply is R3.

**2. Take verify off the VS Code save path, and pause when hidden.**
- Run the full verify only on `cpg.verify` or after a long idle, reusing the engine's revision ids instead of re-hashing the workspace, and move any remaining work into the worker.
- Pause the watch, verify and analyze when the panel is hidden or the window loses focus, then catch up with a rescan.
- Pause the cosmos simulation when the page is hidden, or drop `retainContextWhenHidden`.
- Evidence: [02](02-vscode-host.md).
- **Status:** half done (R10). Automatic verify and analyze wait 30 s after the last change and pause while the view is hidden or the window unfocused; on demand is unchanged. It still re-hashes rather than reusing the engine's revision ids, which would make revision-reconciliation compare the graph with itself. Pausing the watch and the cosmos simulation, and moving the on-demand run into the worker, are left.

**3. A cheaper `elementDigest`.** A serializer per shape plus a native hash instead of `canonical()` and the JS FNV loop. −20 to 30% index CPU. The digest values change, so the build stamp bumps. Evidence: [06](06-parse-extract.md), [01](01-measurement.md).
- **Status:** partly done (R4). The same digest values, about 30% faster, which is −6% index CPU on mastra. The format change behind the rest needs an owner decision (C-EXTRACT I18).

**4. MCP query indexes.**
- A reverse call index takes `callers_of` from 23 ms to about 0 at 1M nodes.
- Storing names lowercased makes `find_symbol` about 2× faster.
- A file→MODULE map removes a whole-graph scan.
- Skipping `structuredClone` for primitive property values cuts about 30% of replace-file CPU.
- Evidence: [05](05-in-memory-stores.md).
- **Status:** done except the file→MODULE map. The reverse call index is R5, the lowercased names R6 and the primitive copy R7.

**5. Fix how the checker is driven.**
- Answer `workspace/configuration` with checking off and cpg's source roots as extra paths.
- `didClose` each file after its batch: 28% faster, identical answers on all 198,983 sites.
- Keep one server per engine, not one per pass.
- Ship the name guard: about 1,000 wrong edges removed.
- Evidence: [07](07-resolver.md).

### Tier 2: medium effort, structural

**6. Incremental resolution per save.** *Update 2026-12-20:* R8's profile changes the size of this bet. After R8, a save on agent-framework costs about 0.3 CPU-s. `applyResolutions` (about 21% of that), the rest of `runResolvePass` (14%), `createDefinitionLookup` (7%, built twice per pass: once by the pass and again inside `applyResolutions`) and `sealExtractedFiles` (7%) are what remain whole-workspace. Measure again before taking on the incremental design; passing the pass's lookup into `applyResolutions` is a smaller first step. Keep the sealed set and the definition lookup across saves and patch them for the saved files, so a save costs what changed rather than the whole repo. This is the largest single CPU win on the save path. It must keep the recorded-reads cascade invariants (C-WATCH INV-27 to INV-30) and pass the existing "watched store equals a fresh index" check. Evidence: [01](01-measurement.md), [05](05-in-memory-stores.md).

**7. A faster cold index and restart.**
- A `worker_threads` pool for parse plus extract: an estimated 5-8× wall time on the cold index. Results are collected by walk index, so the outcome stays independent of order.
- Compact each file to the `HeldFile` form right after extraction, so peak RAM is no longer about 40× the source size.
- Walker fixes: don't read or hash unsupported files, and merge the globs into one regex. Cold walk on agent-framework estimated at 9 s → about 2 s.
- A warm-start cache keyed by `revision_id` plus the extraction build, so a restart skips parse and extract for unchanged files. Stdlib estimated at 43 s → 3-8 s.
- Evidence: [06](06-parse-extract.md), [04](04-event-bus.md).

**8. A leaner store.**
- Intern strings inside MemoryStore: 2.8× smaller per copy.
- Then integer ids with columnar edges: 4.6-9× smaller, and raw writes 2.4× faster.
- `node:sqlite` as the single store: about 20 MB resident, microsecond lookups, no npm dependency, and no Docker. It needs a third C-STORE implementation.
- Evidence: [03](03-graph-residency.md), [05](05-in-memory-stores.md).

### Tier 3: big swings, behind an A/B

**9. `ty` as a Python checker link,** behind a flag and in `fill` mode only.
- On the same corpus it took 21 s against 314 s, used 1.0 GB against 3.5 GB, and had no site over 250 ms.
- It agrees with basedpyright on 96.3% of answers and avoids about 1,000 wrong basedpyright edges.
- It is still beta and has not been graded against the eval set. Ship it only if no bucket adds a wrong edge.
- For TypeScript (U9): one in-process TS Program instead of tsserver costs microseconds per site and 0.45 GB; tsgo is the fallback.
- Evidence: [07](07-resolver.md).

**10. One shared engine per repo.** VS Code windows, the CLI and MCP attach to one producer that writes an on-disk delta log the consumers read. This removes the duplicate producers, about 3× when several are open. It reverses ND-1, so it needs an owner decision recorded in `02-decisions.yaml`. Do it after bets 1-2, which cut the cost of each window first. Evidence: [04](04-event-bus.md), [02](02-vscode-host.md).

### Not now, or rejected

| option | why not |
|---|---|
| Full Rust or Go port | Parsing is already Rust. A port speeds up about 13 ms of a 1.7 s save and costs about 150 units, with none of the ~200k test lines carried over. A Rust extractor behind C-EXTRACT is worth reconsidering after bets 3 and 7 are measured. ([08](08-language-port.md)) |
| Native node `tree-sitter` | Parse is 25% faster, but `.children` walks are 28× slower than the current flat table. A net regression. ([06](06-parse-extract.md)) |
| pyrefly | Slowest checker tested (878 s), and only 70% of its answers pass the name check. ([07](07-resolver.md)) |
| Demand-driven / neighbourhood-only resolution | Results would depend on what was queried, which breaks order independence (L-20, L-44) and the whole-graph analyses. That trades accuracy. ([04](04-event-bus.md)) |
| Binary delta encoding | Only 1.5-2× on snapshots. Bets 1 and 2 remove the large messages instead. ([04](04-event-bus.md)) |

**Answer to "does the whole graph need to be in memory?":** no. Only the renderer needs the whole graph, and only ids, types and edges. The engine needs the resolution index (held files, batches, recorded reads) hot. MCP and the rest need point and slice queries.

**Answer to "should we stream to an event bus?":** not on its own. It does not remove the in-memory graph, because resolve and the queryable consumers still need state. It pays off as the transport of bet 10.

**Suggested first unit (2026-12-13):** bets 1 and 2 together. They are the cheapest, carry no accuracy risk, and fix what the owner sees: the VS Code and MCP footprint, and the work that runs on every save. After that, bet 6, then bet 9 behind its A/B. **As of 2026-12-20,** bets 1, 3 and 4 are largely done (see "Done so far"), R8 removed most of the save-path CPU that bet 6 was meant to address, and R9 cut the MCP update path's allocation behind R8's peak RSS. R10 took the automatic verify off the VS Code save path (bet 2, first half). Next: a smaller bet 6 (see its update), then the rest of bet 2.

## Verified by hand

These claims were read in the code after the agents reported, at `74cea92`:

- verify lists every workspace file and digests all of them: `apps/vscode/src/verify-payload.ts:58-70, 132-133`.
- MCP's memory-mode read is `engine.inspect()`, which is `memory.readAll()`, a deep clone, cached for one generation: `apps/mcp/src/graph-source.ts:197-206`, `packages/engine/src/engine.ts:1464-1473`.
- verify's `asOfSeq` is `(await memory.inspect()).highWaterSeq`: `packages/engine/src/engine.ts:521`.
- Each resolve pass re-seals every held file through `lookupFile` and builds a new workspace-wide `createDefinitionLookup`: `packages/engine/src/resolve-pass.ts:370-394`.

## Caveats

- All benchmark figures are single runs on a laptop that was not idle.
- The synthetic graph benchmarks use the real shapes and the live label mix. Real METHOD and TYPE_DECL nodes carry more properties, so their bytes per node are a floor.
- The ty and tsgo accuracy figures come from a name-on-target-line check, not the graded set.
- The scratch harnesses lived in a temporary job directory and are not kept. Each file names what would need rebuilding to reproduce its numbers.
