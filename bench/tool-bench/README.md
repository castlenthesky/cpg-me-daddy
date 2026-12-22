# tool-bench: cpg-me-daddy vs other code-graph tools, like for like

Compares code-property-graph and code-knowledge-graph tools on the same pinned, scoped
workspaces: graph completeness, call-resolution accuracy, cost (wall, CPU, RAM), incremental
updates, analytics layers, features, and the quality of what each tool finds.

## Tools

| adapter               | tool                                      | notes                                                                               |
| --------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------- |
| `cpg`                 | cpg-me-daddy (this repo)                  | CLI code path via `bench/joern-diff/cpg-dump.mjs`; incremental = `cpg watch`        |
| `joern`               | Joern 4.0.707                             | jssrc / pythonsrc frontends; dataflow taint pass in `findings.sh`                   |
| `codyze`              | Fraunhofer AISEC CPG + Codyze             | experimental TS frontend, JEP Python frontend                                       |
| `codeql`              | GitHub CodeQL                             | security-and-quality suites; open-source repos only (license); refuses private ones |
| `graphify`            | graphify                                  | AST-only path, no LLM stages                                                        |
| `gitnexus`            | GitNexus                                  | PolyForm Noncommercial; refuses private repos                                       |
| `code-review-graph`   | code-review-graph                         | SQLite graph; `update` for incremental                                              |
| `codebase-memory-mcp` | codebase-memory-mcp                       | single binary MCP server                                                            |
| `scip`                | Sourcegraph scip-typescript / scip-python | the compiler-grade **reference oracle** for call resolution                         |

Every adapter has `NOTES.md` (install, version, caveats) and `features.json` (feature matrix with
evidence). The adapter contract and normalized schema are in [SCHEMA.md](SCHEMA.md).

## Corpus

[`repos.tsv`](repos.tsv): pydantic-ai (library packages),
mastra (`packages/core`). `prepare.sh` exports each at its pin into `~/projects/foss/_tool-bench/ws/<repo>`
with tests, `.d.ts`, `dist`, fixtures and `node_modules` stripped, as a one-commit git repo. No
dependencies are installed, for any tool.

### Private repositories

This repository is public, so only open-source projects belong in `repos.tsv`, and nothing measured
on or quoted from a private one belongs in any tracked file. To benchmark a private repo locally, add
it to `repos.local.tsv` (same columns) and its edit to `lib/edits.local.json` (same shape as
`lib/edits.json`). Both are git-ignored. CodeQL and GitNexus refuse those repos unless
`BENCH_ALLOW_LICENSE=1`.

## Run

```sh
cd bench/tool-bench
./prepare.sh                                        # workspaces at their pins
node run.mjs --date 2026-12-22                      # every tool x repo, serially: build, findings, incremental, normalize
node compare.mjs --date 2026-12-22                  # canonical defs, call-edge agreement, grading samples
node sample-findings.mjs --date 2026-12-22          # findings samples for grading
#   grade: agents follow GRADING.md and write <repo>/_grading/calls-*.jsonl and _grading/findings-*.jsonl
node report.mjs --date 2026-12-22                   # report.json + REPORT.md
```

`--tools`, `--repos`, `--steps build,findings,incr,normalize`, `--reps` narrow a run. A run date
starting with `smoke` uses private workspace copies so concurrent smoke runs cannot interfere.

## Method

**Cost.** Each step runs under `/usr/bin/time -l` with a 250 ms process-tree sampler
(`../perf/proc.mjs`): wall, user+sys CPU, the largest process's peak RSS and the tree's summed
peak RSS. Tools never run concurrently.

**Incremental.** The same edit for every tool (`lib/edits.json`): a new function that calls an
existing one is appended to one file, and a line is added inside that existing function. Tools
with a watcher are started first and the edit is applied once they are ready; `BENCH_INCR_MS` is
edit→graph-updated. Tools without an incremental mode get a timed full rebuild. `picksUpEdit`
checks the new definition actually reached the tool's output.

**Completeness.** Native node and edge counts are reported as each tool defines them: they are
not comparable across tools by themselves (Joern counts AST literals; graphify counts concepts). The
comparable figures are definitions, call sites, call edges and imports in the normalized schema.

**Accuracy.** Definitions from all tools are clustered into canonical definitions (same file, same
short name, name lines within 2). Calls are compared as definition→definition edges, so tools with
call sites and tools with only def-level CALLS edges are measured the same way. SCIP is the
oracle; precision and recall vs the oracle are computed on edges whose two ends the oracle models.
Because the oracle also misses things (no deps installed), a seeded sample of every tool's
unconfirmed claims, of oracle edges the tool missed, and of the oracle's own edges is graded by
agents against the source (`GRADING.md`). A graded `not-real` unconfirmed claim is a false edge: the
tool **lied**. Estimated precision = (confirmed × oracle precision + unconfirmed × (1 − false rate)) / checkable.

**Findings.** Up to 12 findings per tool per repo, round-robin across rules, are graded for validity
and actionability (`fix` / `insight` / `noise` / `wrong`), with the concrete fix written down.
