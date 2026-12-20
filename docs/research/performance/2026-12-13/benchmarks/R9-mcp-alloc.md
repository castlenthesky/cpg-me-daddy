# R9: the MCP update path drops its whole-graph temporaries

Part of [the Tier 1 benchmarks](README.md). This is research, not plan.

**Change** (`66778d9` on master; measured as `f1564d2`, before it was cherry-picked onto sprint 12M, which changed no file of R9). R8 raised the MCP server's peak RSS by about 500 MB of uncollected garbage ([R8](R8-loads-index.md)). R9 removes the arrays and maps the size of the whole graph that the MCP server built once per generation and then dropped:

- `indexOf` (`apps/mcp/src/graph-index.ts`) built a `Map` of every node by id, from an array of `[id, node]` tuples, only to read the fqn of DEFINES targets. It now keeps a map of SYMBOL ids alone. Of two nodes with one id, the later still decides, as the `Map` did.
- `importRecordsOf` built its own map of every SYMBOL. It now reads the call index's (`CallIndex.symbolFqn`, the first SYMBOL node of each id, the rule both used).
- graph_status's counts (`countsOf`) mapped every node and edge to a label array, then sorted a copy of each. They now count into maps and sort only the distinct keys.
- `readPayload` (`packages/sink/src/indexed-graph.ts`) copied the node and edge sets with `Array.from(set, fn)`, which grows its result as it iterates. It now fills arrays sized once.
- The whole-graph scans in these builders, in `packageIndexOf`, `packageStatusOf` and `symbol_details`' parameters use index loops instead of `for…of`.

Answers are unchanged. Three new tests pin the repeated-id rules R9 keeps; they pass on the code before R9.

## How it was found

**Where the peak is.** One S5 session on mastra with an RSS timeline (100 ms samples) and phase marks: the peak (2,181 MB) fell inside the second update, not the cold index. Sampling `process.memoryUsage()` and the heap spaces inside the server showed old space flat at about 1.16 GB from ready on, while large-object space grew from 185 MB at ready to 445 MB after three updates. V8 puts any array or hash table over about 128 KB straight into large-object space, and only a full collection frees it. So each generation's whole-graph temporaries piled up until the next full GC.

**What allocates.** V8's sampling heap profiler, run through the inspector from a preloaded hook, from ready to the end of the session, once with every allocation and once without what a scavenge collects (what is left either survives a scavenge or is large, the part that can raise the peak). Each sample is charged to the nearest cpg frame.

| after ready, one S5 session, MB | all allocation, before | after | survives a scavenge or is large, before | after |
|---|---:|---:|---:|---:|
| MCP tools and indexes | 2,799 | 626 | 413 | 194 |
| `readPayload` (sink) | 300 | 49 | 53 | 33 |
| engine: resolve pass, re-extracting the saved file | 1,472 | 1,485 | 402 | 364 |
| total | 4,589 | 2,178 | 870 | 593 |

Before R9, the MCP's largest surviving allocators were `indexOf` (162 MB), the call index (107), `importRecordsOf` (57), graph_status's counts (59) and `readPayload` (49). The engine's part is the resolve pass: `applyResolutions` builds the edges and properties the pass writes, and `createDefinitionLookup` is built twice per pass. R9 leaves it alone; it is follow-up 3 and bet 6.

**`for…of` on node 26.** 2.1 GB of the 4.6 GB was the built-in iterator `next`, under `for…of` loops over the payload's arrays. A microbenchmark confirms it without the profiler: four passes over a 1M-element array allocate about 40 bytes per element with `for…of` and nothing with an index loop or `forEach`, even after 20 warm-up calls. Over 50 calls, `--trace-gc` counts about 60 extra scavenges and the loop takes 197 ms instead of 48 ms. That garbage dies young, so it costs CPU, not peak RSS.

**`Array.from(set, fn)`.** On a 1M-element `Set`, it allocated about 71 MB per call against about 8 MB for the result. `Array.from({ length: set.size })` filled through `forEach` allocates only the result. (`new Array(n)` is refused by `unicorn/no-new-array`.)

## Runs

All runs are on mastra (`packages/core`), on AC power. Each round is one warm-up plus 5 measured runs, and every run passed the idle gate. All three runs were in one session on 2026-12-20.

| round | commit | scenarios | purpose |
|---|---|---|---|
| `R9-control-pre` | `d1ceb40` (master before R9) | S5 from 14:38 UTC, S1-S4 from 15:04 UTC | control, same session |
| `R9-mcp-alloc` | `f1564d2` (`66778d9` on master) | all, from 14:47 UTC | R9 |

## Results

**Against the same-session control** (`R9-control-pre` → `R9-mcp-alloc`): 1 better, 0 worse, 28 with no detectable change. Counts, the structural graph fingerprint and the verify states are unchanged. The strict fingerprint moves only through `extract_build`, which hashes the running code.

| scenario | metric | control | R9 | Δ | verdict |
|---|---|---:|---:|---:|---|
| S5 MCP | peak RSS MB | 2,154 | 1,878 | −12.8% | no detectable change |
| | RSS at end MB | 1,979 | 1,878 | −5.1% | no detectable change |
| | CPU after ready s | 3.17 | 2.49 | −21.5% | no detectable change |
| | query time, sum ms | 1,176 | 766 | −34.9% | **better** |
| | update ms | 489 | 477 | −2.5% | no detectable change |
| | ready s | 14.3 | 14.3 | −0.5% | no detectable change |
| S3 verify | peak RSS MB | 1,645 | 1,463 | −11.1% | no detectable change |
| S4 save | CPU per save s | 0.82 | 0.78 | −4.9% | no detectable change |

S5's peak RSS per measured run, in MB:

| round | runs | median |
|---|---|---:|
| control | 2,039 · 2,244 · 2,154 · 2,109 · 2,393 | 2,154 |
| R9 | 1,750 · 1,889 · 2,217 · 1,802 · 1,878 | 1,878 |

Four of R9's five runs are below the control's lowest; the fourth (2,217 MB) overlaps it, so the rule does not count the drop. CPU after ready does not overlap (R9 2.32-2.82 s, control 2.89-3.46 s), but the difference is under 3 × the control's MAD.

Per tool, S5 p50 (not judged by `compare.mjs`): graph_status 143 → 46 ms, symbol_details 12.0 → 9.2 ms, imports 32.9 → 28.9 ms. callers_of rose 0.42 → 1.45 ms; it is not explained.

**Against `R8-loads-index`** (an earlier session, before R8's rebase onto sprints 12G-12L): S5 peak RSS 2,276 → 1,878 MB (−17.5%, no detectable change), CPU after ready 3.23 → 2.49 s (−22.9%, better), query sum 1,201 → 766 ms (−36.2%, better). S1-S4 and S5's ready read 5-12% worse, and the graph has 139 more nodes and 1,636 more edges. Neither comes from R9: the same-session control, which runs the rebased code without R9, matches R9 on all of them. The control's S5 also matches `R8-loads-index` (peak RSS 2,154 against 2,276 MB, no detectable change), so the session reproduces R8's figure.

**Verdict: kept, as an exception; the owner confirmed it on 2026-12-20.** The method reverts a round whose target metric does not improve beyond noise. S5 peak RSS falls 276 MB at the median, but one overlapping run keeps it under the rule. R9 is kept because nothing regressed, query time fell 35% beyond noise, and the profile shows the allocation the round targeted cut at its source: 2.4 GB less allocated after ready, about 280 MB less of it large or surviving a scavenge. Peak RSS depends on when V8 runs a full collection, which is why it scatters more than the allocation does.

## What is left

- The engine's resolve pass allocates about 120 MB per pass that is large or survives a scavenge, now the larger part. Passing the pass's definition lookup into `applyResolutions` (follow-up 3) removes one of its two builds.
- `for…of` over the whole payload remains in tools R9 did not touch (`path_between`, `list_files`, `findings`, `query_cypher`'s count read). They cost CPU, not peak RSS.
- The MCP still rebuilds every index each generation for a one-file change. Patching the indexes by delta (as `LiveGraph` does for the hosts, R3) would remove most of what is left on the MCP side.

## Caveats

- The allocation profiles are one session each, sampled every 32 KB. Treat their figures as proportions, not exact bytes.
- Peak RSS is a single maximum per run, set by GC timing; 5 runs do not settle a 13% change in it.
