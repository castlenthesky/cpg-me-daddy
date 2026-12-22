# What to build next, from the 2026-12-22 tool benchmark

This is a proposal drawn from the multi-tool benchmark. `docs/outline/README.md` stays the authoritative plan; each item below names the roadmap entry in `docs/outline/13-analysis-roadmap.md` that it advances.

Run: `bench/tool-bench/`, results in `~/projects/foss/_tool-bench/runs/2026-12-22/` (`REPORT.md`, `FINDINGS.md`).

Repositories: pydantic-ai at `1a586f75` (six packages), mastra at `1d59fd50` (`packages/core`). Recall is measured against SCIP. Precision is estimated from blinded grading of edges SCIP does not confirm.

## Order

The order puts the largest measured gaps first, with cheap wins pulled forward. Taint comes after the recall work, because a missing call edge is a missing flow (A11 needs A6).

1. **Calls through interface, protocol and abstract-method receivers.**
   - **Why:** this is the main recall gap. Half of cpg-me-daddy's graded misses (6 of 12) are calls like `processor.processInput()` on a `Processor` interface, a method on a Python `Protocol`, or an abstract method. No other tool missed more than 2 of these.
   - **Roadmap:** "Calls through callback and interface-typed parameters" and "Override candidates in TypeScript and JavaScript" (Known gaps §2), under A6.
   - **Benchmark:** mastra against CodeQL (recall 65% vs 76%), then pydantic-ai against codebase-memory-mcp (86% vs 90%).
   - **Done when:** mastra recall is at least 95% and pydantic-ai at least 95%, with no graded wrong-target edges.
2. **Calls made inside callbacks and closures.**
   - **Why:** these are the next-largest share of misses (2 of 12). Graders also split on how a call inside a named nested closure should be credited, which is what separates the strict precision figure from the target one.
   - **Roadmap:** "Known gap: calls and flow inside nested functions".
   - **Benchmark:** mastra against graphify (recall 73%), and strict precision on pydantic-ai against GitNexus (cpg-me-daddy 94%, GitNexus 93%).
   - **Done when:** pydantic-ai strict precision is at least 97%, and target precision stays at 100%.
3. **Cyclomatic complexity per function.**
   - **Why:** it is cheap, because the control-flow graph (A10) already exists. It is a listed analytics layer that cpg-me-daddy lacks, while CodeQL and codebase-memory-mcp have it and Joern and Codyze partly do.
   - **Roadmap:** A10 (computed from the stored CFG) and A8 metrics.
   - **Benchmark:** pydantic-ai against CodeQL and codebase-memory-mcp. Compare the values function by function on definitions all three share.
   - **Done when:** the values agree with CodeQL on at least 95% of shared functions, and any disagreements are explained.
4. **Dead-code findings (full A7).**
   - **Why:** cpg-me-daddy only partly covers dead code. code-review-graph and CodeQL cover it fully. CodeQL's best fixes on mastra were of this kind: an unused helper, a dead `parts == null` branch, a no-op self-assignment.
   - **Roadmap:** A7, which can start now that A6 recall is high.
   - **Benchmark:** mastra against CodeQL and code-review-graph.
   - **Done when:** the graded useful rate on mastra stays at 50% or more, the rule finds the unused `sessionRegistryKey` that CodeQL found, and it doesn't add new wrong findings.
5. **Cold-build time and peak RAM.**
   - **Why:** this is the widest cost gap. On mastra cpg-me-daddy takes 21.9 s and 2.55 GB, against 6.8 s and 543 MB for codebase-memory-mcp, so it is about 3× slower and 5× heavier. On pydantic-ai it takes 15.9 s and 2.5 GB, against 4.8 s and 360 MB. Updates after an edit are already the fastest, so this matters for first indexing and CI.
   - **Roadmap:** the resource-usage bets (see the memory note on R1–R10) and `06-measurements.yaml` budgets.
   - **Benchmark:** mastra against codebase-memory-mcp.
   - **Done when:** the mastra cold build is under 12 s and under 1.2 GB, while edit-to-graph time stays under 1.2 s.
6. **Taint tracking with configurable sources, sinks and sanitizers, plus a starter security rule set.**
   - **Why:** this is the largest feature gap. CodeQL has it fully, and Joern, Codyze and GitNexus partly. It is also the base for the owner's goal of finding vulnerable dependencies that are actually reachable.
   - **Roadmap:** A11 (needs A10 and items 1–2 above).
   - **Benchmark:** pydantic-ai against CodeQL (CodeQL reported 4 flows there). Grade each flow blind, as the findings were graded.
   - **Done when:** every flow CodeQL reports on pydantic-ai is either found or explained, and graded flow precision is at least CodeQL's.
7. **Cohesion per community and per module.**
   - **Why:** cpg-me-daddy has this only partly; graphify has it fully. The community findings were already graded useful on mastra, and a cohesion score makes them actionable.
   - **Roadmap:** A8.
   - **Benchmark:** mastra against graphify.
   - **Done when:** every community carries a cohesion score in the inspector and over MCP, and graded community findings stay useful.

## Protect what already wins

Every item above has to keep these, measured by the same harness:

- **No wrong-target call edges** in the graded sample on both repositories. Graphify is next best, with about 58 estimated wrong edges on pydantic-ai and 154 on mastra; Joern has about 17,000 on mastra.
- **Edit to updated graph** in 1.1 s (pydantic-ai) and 0.75 s (mastra). It is the fastest of all tools; the next best is 0.9–5.4 s.
- **Useful-finding rate:** 55% on mastra, against 33% for CodeQL on mastra.

## Re-running

```
cd bench/tool-bench
node run.mjs --date <date> --tools cpg,codeql,codebase-memory-mcp,graphify,gitnexus,code-review-graph,joern,scip --repos pydantic-ai,mastra
node compare.mjs --date <date>      # then grade the samples, unblind.mjs
node report.mjs --date <date> && node findings-log.mjs --date <date> && node dashboard-data.mjs --date <date>
```

Codyze runs overnight only.
