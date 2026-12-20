# R1-R7: the Tier 1 rounds together, on mastra

Part of [the Tier 1 benchmarks](README.md). Research, not plan.

**What was measured.** `R0-master` (`7929aa4`, master) against `R1-R7-tier1` (`52e02e9`, branch
`perf/tier1-rounds`; on master as `bc979c7` after a rebase that changed no file of these rounds), all five scenarios, mastra only (`packages/core`, 1,208 files, 276k nodes), one
warm-up and 5 measured runs per cell, every run behind the idle gate. Both rounds ran on
2026-12-20 between 03:38 and 04:25 UTC, back to back, each built fresh. The rounds were measured
together, not one at a time: the gains below are the sum, attributed by what each round changes.

**Verdict.** 19 metrics better, 0 worse, 10 with no detectable change (|Δ| > max(3 × MAD, 3%) and no
overlap). The structural graph fingerprint is unchanged; the strict one changes only through
`extract_build`, the hash of the code that built it, which every code change moves.

| scenario | metric | R0-master | R1-R7 | Δ | from |
|---|---|---:|---:|---:|---|
| S1 index | wall s | 14.7 | 13.7 | −6.8% | R4, R7 |
| | CPU s | 17.6 | 16.5 | −5.9% | |
| | instructions G | 362 | 331 | −8.6% | |
| S2 analyze | CPU s | 21.0 | 19.5 | −7.4% | R4, R7 |
| | instructions G | 412 | 382 | −7.2% | |
| | inspect ms | 628 | 608 | −3.2% | |
| S3 verify | wall s | 17.6 | 14.2 | −19.3% | R2 (and R4, R7 in its index) |
| | CPU s | 21.1 | 17.0 | −19.5% | |
| | peak RSS MB | 2,522 | 1,559 | −38.2% | |
| S4 save | ready s | 15.1 | 14.1 | −6.8% | R4, R7 |
| | per-save latency ms | 1,514 | 1,511 | no change | |
| S5 MCP | ready s | 15.2 | 14.1 | −7.3% | R4, R7 |
| | CPU after ready s | 12.8 | 7.30 | −42.8% | R1, R5, R6 |
| | query p50 ms | 6.26 | 3.36 | −46.4% | R5, R6 |
| | query sum ms | 2,796 | 1,229 | −56.1% | |
| | update ms | 2,369 | 1,570 | −33.7% | R1 |
| | peak RSS MB | 3,542 | 1,769 | −50.1% | R1 |

**Reading it.**
- The largest wins are memory: MCP's peak RSS halves (R1 stops a deep copy of the graph per
  generation) and verify's falls by about 1 GB (R2 stops building a whole-graph digest for one seq).
- Index CPU falls about 6-9%, which is R4's share of the digest (it was about 17% of index CPU) plus R7.
- A save under watch costs what it did: about 1.5 s on mastra, almost all of it the whole-workspace
  resolve pass. That is bet 6 (incremental resolution), not a Tier 1 round.
- R3 changes the hosts (VS Code, the inspector, `cpg index --inspect`), which no scenario runs; its
  number is a microbenchmark.

**Caveats.** One repo, one pair of rounds, on a laptop whose background load the gate waited out
more than once. The other five corpus repos were not run.

**Data.** `data/R0-master/`, `data/R1-R7-tier1/`.
