# 07: RESOLVE: the checker's cost and faster alternatives

Part of [the 2026-12-13 performance research](README.md).

**Scope:** `packages/resolve` (ChainResolver, PythonPathResolver, BasedpyrightResolver, the LSP driver) and how the engine drives it. It also covers alternatives benchmarked on real corpora: ty, pyrefly, tuned basedpyright, tsgo, tsserver, and an in-process TypeScript Program.

**Method:**
- Reading at `74cea92`.
- A scratch LSP benchmark harness: one `textDocument/definition` per call site, 12 in flight, no timeout. It measured wall time, CPU, peak RSS, time to first answer and per-site latency.
- Answers were compared across servers.

## Where the time goes today

**One request per site, no batching.**
- Each ref site gets one `textDocument/definition`, or `typeDefinition` for a receiver-type site (`packages/resolve/src/basedpyright.ts:262-267`).
- 12 requests are in flight per file (`:27`, `:230`), one file at a time (`maxConcurrentFiles: 1`, `:134`), on one server process.

**Budgets.** 250 ms per site and 900 ms per file (`basedpyright.ts:31`, `engine.ts:968-969`); a 4 s warmup gate (`lsp/server.ts:119`).

**Every file stays open.** A file is opened lazily on its first resolve (`basedpyright.ts:198-201`) and never closed; `didClose` happens only on deletion (`server.ts:179`). The engine never calls `fileChanged`.

**No server settings are sent.** `workspace/configuration` is answered with `{}` (`server.ts:61`), so the repository's own `[tool.pyright]` applies. On agent-framework that means strict mode.

**Restarts.** The budget is 3; after that the server is permanently degraded (`basedpyright.ts:29`, `server.ts:286-300`).

**A fresh server for every index pass.** `createChecker` runs inside `indexLinks`, so each pass spawns a new basedpyright and `chain.close()` kills it (`engine.ts:972-982`, `resolve-pass.ts:387`). Nothing stays warm between passes.

**Per-save resolve never uses the checker.**
- The watch's pass uses `createLinks` without it (`engine.ts:1405-1409`; `withoutChecker` at `:1416-1424`).
- The 2 s save budget in `06-measurements.yaml` (M-RESOLVE-per-save, 1.752 ms/site) was measured on a path the watch does not run.

**No caching across passes.** `interfaceHash` gates the cascade (`cascade.ts`, `held-files.ts:77`), but checker answers are never cached.

**TypeScript has no checker.** `ts-path` is syntactic, and `TsServerResolver` (U9) is not built.

**Measured on agent-framework** (`docs/evals/agent-framework/2026-12-12/basedpyright-experiments.md`):
- `fill` mode with the checker takes 94 s, against 23 s for python-path alone.
- Peak RSS is 4.4 GB against 2.8 GB, so about 1.6 GB is the checker.
- 7,104 sites time out.

## Benchmarks: Python

**Corpus:** an agent-framework `b9385bb` copy: 1,292 files, 198,983 call sites, one definition request per site.

**Server setup (as in run D):** checking off, and the 45 source roots as extra paths. Every server ran through the same harness.

| server | wall | CPU | peak RSS | first answer | site p50 / p99 | sites >250 ms | files >900 ms | full check (CLI) |
|---|---|---|---|---|---|---|---|---|
| basedpyright 1.40.2, files kept open (as cpg does) | 314 s | 314 s | 3.5 GB | 1.32 s | 11.5 / 80.8 ms | 98 | 76 | 25.5 s, 4.0 GB |
| basedpyright, `didClose` after each file | 227 s | 235 s | 3.7 GB | 1.40 s | 8.1 / 60.8 ms | 12 | 43 | |
| **ty 1.4.0** (`ty server`) | **21 s** | 25 s | **1.0 GB** | **0.14 s** | **0.5 / 16.8 ms** | **0** | **0** | 1.1 s, 0.93 GB |
| pyrefly 1.5.3 (`pyrefly lsp`) | 878 s | 866 s | 2.5 GB | 0.26 s | 42.9 / 328 ms | 5,361 | 193 | 0.7 s, 0.53 GB |

**`didClose` gave answers identical to the open-files run on all 198,983 sites, and was 28% faster.**

## Benchmarks: TypeScript

**Corpus:** this repo, 138 source files, 12,109 call sites.

| backend | wall | peak RSS | site p50 / p99 |
|---|---|---|---|
| tsserver (typescript-language-server, TS 5.9.3) | 4.1 s | 1.29 GB | 1.1 / 31.8 ms |
| tsgo 7.0.0-dev (`--lsp`) | 1.9 s | 0.61 GB | 0.5 / 8.5 ms |
| One in-process TS 5.9 Program | 1.2 s to build, then 0.32 s for all sites | 0.45 GB | 0.004 / 0.28 ms |

## Accuracy against basedpyright (workspace targets)

These come from a name-on-target-line check, **not** a graded sample.

**ty**

| bucket | finding |
|---|---|
| Agreement | same answer as basedpyright on 95,684 sites, 96.3% of basedpyright's workspace answers |
| Where ty is better | basedpyright makes about 1,011 wrong edges that ty does not. 634 are the nested-call bug: basedpyright answers with the enclosing call's `__init__`, ty points at the third-party import line. 377 are basedpyright-only answers that fail the name check |
| Where ty is weaker | 360 correct answers that only basedpyright gives, mostly methods on receivers ty cannot type. In 650 cases ty also returns `__call__` beside a callable variable's declaration, which cpg would score as `ambiguous` |
| Convention differences | 1,482 sites where both answers pass the name check but differ, e.g. ty returns overload signatures where basedpyright returns the implementation, and returns both the `.py` and the `.pyi`. These need a `placeAnswer` policy |
| Extra answers | 4,455 answers only ty gives are import lines of third-party modules; `symbolAt` would turn them into refusals |
| Name check pass rate | ty 99.3%, basedpyright 98.9% |

**pyrefly:** only 70% pass the name check, partly because a constructor goes to `__init__` rather than the class. It is also the slowest. **Rejected.**

**tsgo:** agreed with tsserver on 5,308 of 5,711 workspace answers, differed on 356, and gave 771 answers tsserver did not. None of the differences point into `dist/`. Not graded.

## Recommendations, ranked

**1. Zero-risk fixes to the current checker** (about 1 unit). Accuracy risk: none, and the name guard removes about 1,000 wrong edges. RSS stays at about 3.5 GB.
- Send settings through the `workspace/configuration` answer: checking off, and `extraPaths` set to cpg's source roots.
- `didClose` each file after its batch: 28% less wall time, identical answers.
- Keep one server per engine rather than one per pass.
- Default to `fill` (`recommendations.md` §2.1).
- Ship the name guard (§3.1).

**2. Cache checker answers,** keyed on the file's `revision_id` plus the `interfaceHash` of the files it imports (§2.4). Re-runs and the watch then re-ask only what changed. Any cached input must also be added to the recorded reads of the cascade (C-RESOLVE INV-27).

**3. ty as a second checker link behind an A/B flag.**
- 15× faster in wall time, about a third of the RSS, 10× faster start, and no site over 250 ms. That could put the checker on the per-save path within the 2 s budget.
- Cost is about one unit: a `TyResolver` reusing `lsp/server.ts`, plus `placeAnswer` policies for overloads, stubs and multiple locations.
- Accuracy risk: medium until graded. ty is beta, though it looks more precise than basedpyright here.

**4. TypeScript (U9): an in-process Program instead of tsserver.** Microseconds per site, 0.45 GB, and no subprocess or restart policy. tsgo is the out-of-process fallback. Effort 1-2 units, accuracy risk low.

**5. Scope-graph resolution of imports and module-level names in the extractor.** python-path already does this (0.03 ms per file), so it gains little latency now. Worth extending only as recommendations §3.5 (receiver typing from annotations), with the checker kept as the CI oracle.

## Running the ty A/B against the graded set

1. Index the same commit under the shipped chain and under candidate B, both in `fill` mode, using the existing `compare.mjs` / `cmp-calls.jsonl` flow.
2. Bucket the edges: same, different target, B-only, shipped-only.
3. Grade a seeded sample from each bucket, about 25 per bucket, with a blind grader using `GRADING.md`.
4. Re-run the existing `graded/*.jsonl` sites under B.
5. Ship B only if no bucket adds a wrong edge and precision is at least as good.

Until then, B runs in `fill` mode only, so it can only add answers, never replace python-path's.

## Caveats

- Each figure is from a single run on a laptop that was not idle.
- The harness measures raw definition calls. It leaves out cpg's `placeAnswer` mapping and its cancellation logic.
- TS 7.0.2 exists on npm, but the `native-preview` tsgo build was the one benchmarked.
- The harness (a Python LSP client with `NFILES`, `CLOSE`, `SITES` and `LANGID` environment knobs) lived in scratch space and was not kept.
