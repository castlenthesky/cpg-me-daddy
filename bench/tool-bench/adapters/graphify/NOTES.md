# graphify adapter

## Install

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/graphify && cd $_
uv venv --python 3.13 .venv
VIRTUAL_ENV=$PWD/.venv uv pip install 'graphifyy[mcp,watch,leiden,terraform]==0.9.132'
.venv/bin/graphify --version   # graphify 0.9.132
```

- PyPI package is `graphifyy` (double y); 0.9.132 was the latest release on 2026-12-22. The local
  clone at `~/projects/foss/graphify` is older (0.5.6, Apr 2026) and was only read, not used.
- The repo moved to github.com/Graphify-Labs/graphify. License Apache-2.0.
- Extras: `leiden` (graspologic_native, so clustering is Leiden, not the Louvain fallback), `mcp`
  (MCP server), `watch` (watchdog), `terraform` (tree_sitter_hcl). Without `terraform`,
  .tf/.hcl files yield nothing, never get stamped in the manifest, and every `update` re-extracts
  them, so the extra is needed for a fair incremental.

## Which pipeline runs (no LLM)

`build.sh` runs `graphify update <ws>` with `GRAPHIFY_OUT=<raw>/graphify-out`, `GRAPHIFY_BACKEND=none`
and every LLM API key env var unset. `update` is graphify's documented "no LLM needed" code path
(`graphify.watch._rebuild_code`). Stages that ran:

1. detect: walk the workspace (honours .gitignore), classify files. Code files plus md/yaml/json
   are parsed; 26 files are unclassified and skipped (Dockerfile, .jsonl, .toml...).
2. AST extract: tree-sitter for every code file, in parallel (13 workers). Markdown gets
   structural page/heading nodes and `references` edges (no LLM: 0 tokens in the report).
3. cross-file resolution (imports, calls, receiver types), then the NetworkX graph is built
   (a simple undirected `nx.Graph`, with direction kept in `_src`/`_tgt`).
4. cluster: Leiden communities, cohesion per community, god nodes, surprising connections,
   suggested questions.
5. export: graph.json, graph.html (aggregated community view above 5000 nodes), GRAPH_REPORT.md,
   manifest.json and the AST cache.

Not run: semantic LLM extraction of docs/papers/images, LLM community naming (`graphify label`),
`--dedup-llm`. Communities carry hub-derived fallback names. `graphify extract --code-only` is the
other headless no-LLM entry point. It skips markdown entirely and leaves the report to
`cluster-only`, so `update` is the better fit. No network calls, and the query log is opt-in
(off). Nothing is written into the workspace.

`findings.sh` (timed separately) runs `analytics.py` with the venv python. That script calls
graphify's own `cluster.score_all`, `analyze.god_nodes`, `analyze.surprising_connections` and
`analyze.suggest_questions` on graph.json, using the communities stored by the build. It writes
`raw/analysis.json`. `findings.sh` also runs `graphify god-nodes --json` and `graphify cycles --json`.
God nodes match GRAPH_REPORT.md exactly. The surprises and questions from the reloaded graph can
differ a little from the report in order and choice, because sampled betweenness depends on node
order. The report is kept at `raw/graphify-out/GRAPH_REPORT.md`.

`incr.sh`: the runner leaves the build state (manifest.json, cache/) in `<raw>`. The script runs
`BENCH_EDIT_CMD`, then `graphify update <ws>` again. That call re-extracts only files whose
content differs from the manifest (#4740), merges the result, then re-clusters and rewrites the
report and html. `BENCH_INCR_MS` is the wall time of that one command, measured with two
python `time_ns` calls, which add about 30 ms. A manual check confirmed the new
`benchIncrementalProbe() calls <existing function>` edge appears after the update.

## Normalization (normalize.py, stdlib only)

- defs: nodes with file_type=code in .ts/.tsx/.js/.mjs/.cjs/.py files. File node -> `module`
  (line 1). `_callable_class` -> `class`. graphify puts classes, interfaces, type aliases and
  zod-inferred types all in this one bucket and has no kind field to tell them apart. Label
  `.x()` -> `method`, label `x()` -> `function`. Variables and constants, Python docstring or
  rationale nodes, and yaml/json keys are not emitted; they are counted in graph.json notes as
  `other-code`. `line` = `source_location`. Spot check: all 1021 non-module def lines contain
  the name. No endLine.
- calls: `calls` and `indirect_call` edges (the latter carries `relation`). Call sites DO have
  lines: the edge's `source_location`, plus every `also_seen` entry (same-pair, same-relation
  sites folded by the simple-graph collapse), plus `reverse_call` (the dropped direction of a
  mutual-call pair). Sites are deduplicated per (file, line). `confidence`
  (EXTRACTED/INFERRED/AMBIGUOUS) is kept per site. graphify only emits resolved edges to
  workspace nodes, so every call has a target, and calls it could not resolve (externals,
  builtins) are absent rather than emitted unresolved. `siteless` handling exists (line = caller
  def line, `"siteless": true`), but is rarely needed.
- imports: `imports_from` and `re_exports` edges from file nodes. graphify does not keep the
  specifier as written. A resolved import records the target file (`module` = `target` = path).
  An unresolved import or package keeps graphify's mangled id label (for example
  `ref_node_path`) with `unresolved: true`. Every record has `specifierAsWritten: false`.
  Symbol-level `imports` edges (file -> imported symbol, through barrels) are counted in
  edgeKinds only.
- metrics: community id per def, plus its community's cohesion. graphify has no per-def
  cohesion, fan-in/out or centrality output.
- findings (category architecture, severity info): god-node (10), surprising-connection (5),
  suggested-question/<type> (7, no file/line), import-cycle.
- flows: none (graphify has no taint or dataflow).

## Caveats

- One edge per node pair. A class-membership edge beats a usage edge in the other direction, so
  a member calling its own owner (for example constructing the class) loses that call edge.
  Parallel distinct relations between the same pair keep only the more specific one.
- The graph covers the whole workspace, docs included: 12371 nodes, of which 3046 are
  markdown/document and about 7.3k are yaml/json keys. Only about 1.3k are TS defs. The
  INFERRED `references` edges from docs to code are produced without an LLM.
- graph.html is regenerated on every build and update, which accounts for part of the 2.9 s
  incremental time.

## Measured (mastra `packages/core`, run 2026-12-22)

| step                                              | exit | wall   | CPU     | peak tree RSS |
| ------------------------------------------------- | ---- | ------ | ------- | ------------- |
| build                                             | 0    | 10.1 s | 36.77 s | 1851 MB       |
| findings                                          | 0    | 2.2 s  | 1.73 s  | 189 MB        |
| incr (update, reported 9689 ms, picksUpEdit=true) | 0    | 9.9 s  | 26.1 s  | 1856 MB       |

Native graph: 24,356 nodes, 73,861 edges. Normalized: defs 18,683, calls 20,215 (20,163 resolved), imports 9,830, metrics 18,683, findings 42, flows 0.
