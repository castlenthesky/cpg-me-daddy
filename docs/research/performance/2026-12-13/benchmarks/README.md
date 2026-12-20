# Benchmarks: the Tier 1 optimizations, one at a time

Part of [the 2026-12-13 performance research](../README.md). This is research, not plan: `docs/outline/` stays authoritative.

**Question.** Which of the research's Tier 1 bets make cpg measurably cheaper in CPU, memory or wall clock, and by how much, with the graph left unchanged?

**Method.**
- The harness is [`bench/perf/`](../../../../../bench/perf/README.md).
- Every round runs the same five scenarios on the same six pinned repos:
  - index;
  - index, full graph read and analyze;
  - verify;
  - 10 saves under watch;
  - an MCP session.
- Each cell is one warm-up plus 5 measured runs, in series.
- No run starts before the idle gate passes.
- Each optimization is one round and one commit, measured against the round before it. Where the target metric does not improve beyond noise, or anything regresses, the change is reverted and the write-up is kept.

**Machine.** Apple M5 Max (18 cores, 64 GB), macOS 26 (Darwin 25.5), node v26.10.0, on AC power.

## Corpus

| repo | pin | workspace | lang | save file (S4, S5) |
|---|---|---|---|---|
| requests | `76dfda3dbbe3` | . | py | `src/requests/models.py` |
| hono | `f6e5ce147378` | . | ts | `src/hono-base.ts` |
| fastapi | `a11076c7e22a` | . | py | `fastapi/routing.py` |
| django | `56b3b1bf0209` | django | py | `db/models/base.py` |
| mastra | `1c97f4e823ea` | packages/core | ts | `src/agent/agent-legacy.ts` |
| agent-framework | `b9385bb774ec` | python | py | `packages/core/agent_framework/_agents.py` |

## Rounds

| round | change | commit | target | verdict | kept |
|---|---|---|---|---|---|
| R0 | baseline | `060e35d` | n/a | stale: master moved about 20k lines after it | |
| R0-master | baseline at master, mastra only | `7929aa4` | n/a | | |
| R8-control-pre | control: master before R8, S5 only, in R8's session | `f7cdfdf` | n/a | peak RSS matches R1-R7, so R8 causes the rise | |
| R9-control-pre | control: master before R9, all scenarios, in R9's session | `d1ceb40` | n/a | S5 matches R8-loads-index; S1-S4 show the drift and the rebase R8's comparison could not separate | |
| R10-control-pre | control: master before R10, `vscode-verify.mjs` on mastra and agent-framework | `dd054ac` | n/a | one automatic run per save in the trace | |
| R1 | MCP and the VS Code worker read the shared graph instead of a deep clone (`inspectShared`) | `2e1dc26` | S5 RSS, CPU | measured together with R2-R7, see [R1-R7-tier1.md](R1-R7-tier1.md) | yes |
| R2 | verify's `asOfSeq` reads the store's seq directly | `20fdc46` | S3 | as above | yes |
| R3 | hosts apply a delta in place (`LiveGraph`) | `bc979c7` | microbench: 34.7 ms to 0.12 ms per delta at 250k nodes | no scenario runs a host | yes |
| R4 | `elementDigest` with the same values, about 30% faster | `f580e3d` | S1, S4 CPU | as above | yes |
| R5 | `callers_of` looks its target up instead of scanning | `7f4d507` | S5 query latency | as above | yes |
| R6 | `find_symbol` folds names once per payload | `f9613b8` | S5 find_symbol | as above | yes |
| R7 | no `structuredClone` for primitive property values in the memory store | `066be28` | S1, S4 CPU | as above | yes |
| R8 | `applyResolutions` gathers each file's import sites once (was O(files × sites)) | `63c73cc` | S4 latency and CPU, S1 CPU | 13 better, 2 worse: save latency −70%, MCP update −68%; MCP peak RSS +29% (uncollected garbage, see [R8-loads-index.md](R8-loads-index.md)) | yes, as an exception |
| R9 | the MCP update path drops its whole-graph temporaries per generation (`indexOf`'s node map, graph_status's label arrays, a second SYMBOL map, `readPayload`'s growing copies, `for…of` scans) | `66778d9` | S5 peak RSS | against the same-session control: 1 better, 0 worse; query time −35%; peak RSS −12.8% at the median, under the noise rule by one run; allocation after ready −53% in a profile (see [R9-mcp-alloc.md](R9-mcp-alloc.md)) | yes, as an exception (owner confirmed 2026-12-20) |
| R10 | the VS Code host's automatic verify waits 30 s after the last change and pauses while the graph view is hidden or the window unfocused; `cpg.verify` unchanged | `ca9420e` | `vscode-verify.mjs`: automatic verify work per save | runs per save 1 → 0.14 on both corpora: verify CPU per save 535 → 68 ms (mastra), 602 → 79 ms (agent-framework); main-thread busy (verify + analyze) −86%; checks, files and findings unchanged (see [R10-verify-idle.md](R10-verify-idle.md)) | yes (C-EXT OQ-5 amendment confirmed by the owner 2026-12-20) |

**Left out:**
- Bet 2 (VS Code: verify off the save path, pause when hidden) needs a real extension host, so no scenario here can see it. R10 measures its verify half with `bench/perf/vscode-verify.mjs` instead, which runs the extension's own verify code outside a host and replays a fixed save trace through its scheduler.
- Bet 5 (how the checker is driven) only matters with basedpyright on, and it is off by default.

## Data

`data/<round>/` holds:
- `meta.json`: the commit, the build and the machine;
- `<scenario>.<repo>.json`: every run, with its idle-gate snapshot, metrics and fingerprints.

Each round's write-up is `R<n>-<slug>.md` in this folder.
