# Evaluation: cpg against Joern on microsoft/agent-framework (2026-12-12)

**So what?** On real Python, cpg draws a more accurate map than Joern: its call links are almost never wrong, where Joern's are wrong about 12% of the time. Its findings hold up where Joern's do not, and it uses a fraction of the CPU and memory. Joern still wins on breadth: 14 languages, dataflow and taint, and seven years of maturity. Every accuracy gap cpg showed has a known, scoped fix. With basedpyright ordered after python-path and configured properly, cpg already links 22,077 workspace calls in 94 s. Joern makes 13,712 links, about 12,000 of them correct, in 40 s of wall time and 389 s of CPU.

The shareable version, with charts, is the Claude doc "cpg vs Joern: full readout and competitive analysis" (Overview and Full readout tabs).

## Setup

| | |
|---|---|
| Workspace | microsoft/agent-framework `main` @ `b9385bb774ec` (2026-12-12), `python/` tree: 984 files compared, 1,381 `.py` files in total |
| cpg | `master` @ `d2c2b6a` (v0.0.1), memory store |
| Joern | v4.0.707 (macOS arm64 release, SHA-512 verified), OpenJDK 21.0.13, `pysrc2cpg` |
| Machine | Apple-silicon Mac, one run at a time |
| Harness | `~/projects/foss/cpg-vs-joern/` (scripts, configs, raw outputs, about 2.5 GB); not in this repository |

## Headline numbers

| Metric | cpg (python-path) | cpg (basedpyright, configured, `fill`) | Joern |
|---|---|---|---|
| Workspace call links | 9,951 | 22,077 | 13,712 |
| Precision (graded) | 57 of 57 | added links 25 of 25 right; wrong edges left: 127 nested-call cases | about 88% |
| Cross-file call links | 3,093 | 10,924 | 3,268 |
| Wall time | 23 s | 94 s | 40 s |
| CPU time | 28 s | about 112 s | 389 s |
| Peak memory | 2.8 GB | 4.4 GB | 10.7 GB |
| Graph size | 262 k nodes | 262 k nodes | 5.13 M nodes |
| Unreachable-code findings that are real | 1 of 1 | 1 of 1 | 1 of 697 |
| Taint flows that are real | (no taint) | (no taint) | 1 of 122 |

## Files

| File | What it holds |
|---|---|
| [`readout.md`](readout.md) | The full readout: scorecard, every error pattern with `file:line` evidence for both tools, findings head-to-head, competitive analysis, threats to validity |
| [`recommendations.md`](recommendations.md) | Observations turned into a plan: targets per metric, basedpyright speed, accuracy fixes, Python receiver typing, dataflow, dependency CVE reachability, languages, maturity, and the order of work |
| [`basedpyright-experiments.md`](basedpyright-experiments.md) | Five measured basedpyright configurations and the graded precision of the links they add |
| [`evidence/joern-errors.md`](evidence/joern-errors.md) | Joern's errors, graded against source |
| [`evidence/cpg-gaps.md`](evidence/cpg-gaps.md) | cpg's gaps, graded against source |
| [`evidence/basedpyright-run.md`](evidence/basedpyright-run.md) | The first basedpyright run, graded, including the nested-call bug |
| [`evidence/basedpyright-configured-graded.md`](evidence/basedpyright-configured-graded.md) | Graded samples of the links the configured `fill` run adds, changes and loses |
| [`data/`](data/) | Comparison summaries (`cmp-*-summary.json`) and experiment metrics |

## Observations

1. **cpg's design choice, refuse rather than guess, is what wins.** Every Joern error class seen here (links into tests, fake recursion, multi-candidate guesses) comes from matching names when a type is unknown. cpg answers `receiver-unknown` instead and is never wrong in those places.
2. **cpg's losses are coverage, and they cluster.** `self.m()` calls, constructor calls through lazily re-exported names, uv-workspace imports and `super()` calls account for most of the links cpg misses without basedpyright.
3. **basedpyright was run in its slowest, least accurate setup.** Before this evaluation it ran first in the chain, saw none of the workspace's packages, and did the repository's strict type checking for nothing. Fixing the order and configuration made it faster and found 53% more links.
4. **One known wrong-edge bug, with a known fix.** basedpyright gives an inner call its outer call's target when the inner name does not resolve for it; cpg accepts the answer. A name guard removes it.
5. **Findings ride on the graph.** Joern's 697 false unreachable statements and 121 noise taint flows show what a flow analysis costs on an imprecise graph. That makes cpg's call precision the foundation for A11 (interprocedural dataflow) and for dependency CVE reachability.

## Threats to validity

One repository and one language (Python is cpg's strongest and Joern's weakest); samples of 20-25 per bucket (about ±15-20 points each); single timing runs; graders are the same model family as the author but worked from rubrics without the author's conclusions. Details in `readout.md` section 9.
