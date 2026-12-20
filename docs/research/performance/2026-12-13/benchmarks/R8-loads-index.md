# R8: applyResolutions gathers each file's import sites once

Part of [the Tier 1 benchmarks](README.md). This is research, not plan.

**Change** (`63c73cc` on master; `fb45344` before the rebase onto sprints 12G-12L, which changed no file of R8). The LOADS step of `applyResolutions` (`packages/resolve/src/apply.ts`) scanned every ref site of the set once for each file that has loads. That is O(files × sites), and it runs on every resolve pass: once per index and once per save under watch. R8 groups the import sites by file in one walk, in `set.refSites` order. The LOADS edges and their order are unchanged.

**How it was found.** A CPU profile of three one-line saves on agent-framework (`cpg watch`, `--cpu-prof`, line ticks) put about 80% of save CPU on that loop. Sealing the set and building the definition lookup, the work bet 6 was written against, took about 4%. Profile figures, one run each: save CPU 5.34 s → 0.92 s for the three saves; latency about 1.85 s → about 0.6 s.

## Runs

All runs are on mastra (`packages/core`), on AC power. Each round is one warm-up plus 5 measured runs, and every run passed the idle gate.

| round | commit | scenarios | purpose |
|---|---|---|---|
| `R1-R7-tier1` | `52e02e9` | all | the previous round (earlier session, 2026-12-20 03:55 UTC) |
| `R8-loads-index` | `ef97d47` (R8 plus docs; `b648848` on master) | all | R8 |
| `R8-control-pre` | `f7cdfdf` (master before R8) | S5 | control, same session as R8 |
| `R8-probe-oldspace1536` | `ef97d47`, `NODE_OPTIONS=--max-old-space-size=1536` | S5 | diagnostic only, not a round |

## Results

R8 against `R1-R7-tier1`: 13 better, 2 worse, 14 with no detectable change. The structural graph fingerprint is unchanged; the strict one moves only through `extract_build`.

| scenario | metric | R1-R7 | R8 | Δ | verdict |
|---|---|---:|---:|---:|---|
| S4 save | per-save latency ms | 1,511 | 447 | −70.4% | better |
| | CPU per save s | 1.83 | 0.76 | −58.5% | better |
| | ready s | 14.1 | 12.9 | −8.6% | better |
| S5 MCP | update ms | 1,570 | 499 | −68.2% | better |
| | CPU after ready s | 7.30 | 3.23 | −55.8% | better |
| | ready s | 14.1 | 13.0 | −8.3% | better |
| | peak RSS MB | 1,769 | 2,276 | +28.7% | **worse** |
| | RSS at end MB | 1,724 | 2,037 | +18.2% | **worse** |
| S1 index | CPU s | 16.5 | 15.0 | −9.1% | better |
| | instructions G | 331 | 309 | −6.6% | better |
| S2 analyze | wall s | 15.7 | 14.8 | −6.2% | better |
| S3 verify | wall s | 14.2 | 13.2 | −7.2% | better |
| | CPU s | 17.0 | 15.6 | −7.8% | better |

**Same-session control (S5, `R8-control-pre` → `R8-loads-index`).** Update 1,897 → 499 ms (−74%), CPU after ready 9.42 → 3.23 s (−66%), query sum 1,401 → 1,201 ms (−14%), peak RSS 1,758 → 2,276 MB (+29.5%). The control's peak RSS matches `R1-R7-tier1` (1,769 MB), so the rise comes from R8, not from the session.

## The MCP memory rise

R8 allocates one short-lived map per pass and keeps nothing after it returns, so the extra RSS cannot be live data. The capped probe tests that. With old space capped at 1.5 GB, R8's MCP session completed every run with a peak RSS of 1,453 MB, below the control's 1,758 MB, and nothing ran out of memory. So the extra ~500 MB is garbage V8 had not yet collected. With the quadratic loop gone, the server does the same allocation in less time (the S5 session's wall time fell from 21.5 s to 16.0 s), and V8 lets the heap grow further before a full collection. That explanation of V8's heap sizing is an inference; the probe establishes only that the live set fits in 1.5 GB.

The cap is not a fix. It forces far more collection: CPU after ready rose to 10.9 s and update to 2,086 ms.

**Verdict: kept.** The method says a round with a regression is reverted. R8 is kept as an exception: the regression is uncollected garbage, not retained memory, and reverting would restore a quadratic loop. The follow-up is to cut what the MCP update path allocates per generation, which lowers the peak at its source.

## Caveats

- **Cross-session drift.** The control ran the same code as `R1-R7-tier1` in a later session, and 3 S5 metrics moved beyond the noise rule: CPU after ready +29%, query p50 +19%, update +21%. So a cross-session gain under about 30% is not proven to be R8's. The S4 and S5 update and CPU gains are well beyond that; the 6-9% gains in S1, S2 and S3 are not.
- The control covers S5 only. S1 to S4 compare against the earlier session.
- `R8-probe-oldspace1536` changes a runtime flag. It is a diagnostic, and its figures are not a round's.
