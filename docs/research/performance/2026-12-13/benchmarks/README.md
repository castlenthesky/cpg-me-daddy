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
| R0 | baseline | `060e35d` | n/a | | |
| R1 | MCP reads the shared graph instead of a deep clone per generation | | S5 RSS, CPU | | |
| R2 | verify's `asOfSeq` reads the store's seq directly | | S3 | | |
| R3 | in-place, indexed `applyGraphDelta` | | microbench | | |
| R4 | cheaper `elementDigest` | | S1, S4 CPU | | |
| R5 | MCP reverse call index and file→MODULE map | | S5 query latency | | |
| R6 | lowercased name index for `find_symbol` | | S5 find_symbol | | |
| R7 | no `structuredClone` for primitive property values in the memory store | | S1, S4 CPU | | |

**Left out:**
- Bet 2 (VS Code: verify off the save path, pause when hidden) needs a real extension host, so no scenario here can see it.
- Bet 5 (how the checker is driven) only matters with basedpyright on, and it is off by default.

## Data

`data/<round>/` holds:
- `meta.json`: the commit, the build and the machine;
- `<scenario>.<repo>.json`: every run, with its idle-gate snapshot, metrics and fingerprints.

Each round's write-up is `R<n>-<slug>.md` in this folder.
