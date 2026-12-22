# code-review-graph adapter

Tool: <https://github.com/tirth8205/code-review-graph>, **2.4.0.1** from PyPI (uploaded 2026-12-15;
the local clone at ~/projects/foss/code-review-graph is older, 2.3.2, and was not used).

## Install

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/code-review-graph && cd $_
uv venv .venv
uv pip install -p .venv/bin/python 'code-review-graph[communities]'   # igraph -> Leiden
.venv/bin/code-review-graph --version   # code-review-graph 2.4.0.1
```

The `communities` extra (igraph) is the documented route to Leiden; without it the tool falls back to
networkx. Not installed: `embeddings` (sentence-transformers downloads a HuggingFace model; cloud
providers send source text out), `enrichment` (Jedi, Python only, off by default), `wiki` (ollama;
2.4.0.1 no longer imports it: `wiki` is template-only and ran offline).

## Privacy / offline

- No telemetry code in 2.4.0.1 (grep for analytics/HTTP clients: only `embeddings.py`, unused).
- `env.sh` sets `CRG_DATA_DIR=<raw>/crg` (graph.db lives outside the workspace; nothing is written
  into `ws/`, checked with `git status`) and `CRG_HOME=<raw>/crg-home` (no `~/.code-review-graph`
  registry). Embeddings stay at their default (off); `HF_HUB_OFFLINE=1` as a belt-and-braces.
- No LLM anywhere in build/update/analyses.

## Scripts

- `build.sh`: deletes `<raw>/crg` (cold start), `code-review-graph build --repo <ws>` (tree-sitter
  parse + postprocess: flows, Leiden communities, FTS5), then `status --json`, `--version`.
- `findings.sh`: every shipped analysis, defaults: CLI `dead-code --json`, `large-functions`
  (Function, Class; default >= 50 lines), `flows`, `communities`, `architecture`,
  `refactor suggest`, `wiki`; plus `analyses.py`, which calls the library functions behind the MCP
  tools `get_hub_nodes`, `get_bridge_nodes`, `get_knowledge_gaps` (isolated nodes, thin /
  single-file communities, untested hotspots, import cycles), `get_surprising_connections`,
  `get_suggested_questions` with no row cap (the MCP wrappers cap at 100, 50 per gap category).
  Hub/bridge/gap analyses have no CLI command; they are MCP-only.
- `incr.sh`: runs `BENCH_EDIT_CMD`, then `code-review-graph update` (git diff against the commit the
  graph was built at, so the uncommitted edit is seen; re-parses changed files + dependents, then
  its default postprocess). `BENCH_INCR_MS` = edit written -> update exited. Checks the new def is
  in `nodes` -> `BENCH_PICKED_UP`. Then `detect-changes --base HEAD` (risk-scored review of the
  edit) into `<raw>/incr-detect-changes.json` for information (the runner rebuilds raw afterwards).
  `watch` exists too but `update` is the cheapest one-shot.
- `normalize.py`: reads graph.db (SQLite) directly + `<raw>/findings/*.json`.
- `mcp_call.py`: stdio JSON-RPC client used to verify the MCP server (tools/list: 30 tools).

## Normalization choices

- Paths in the DB are absolute; made relative to `metadata.repo_root`.
- Non-code nodes (YAML/JSON paths, Terraform blocks, Markdown sections, ...) are in `graph.json`
  counts but excluded from defs/calls/imports/findings/metrics. In a repo with much YAML or JSON they can be
  most of the nodes and dominate the tool's own hub / surprising
  connection / single-file-community rankings; the dropped counts are in analytics.json.
- defs: Function (method when `parent_name` is set), Class (TS `interface_declaration` ->
  interface, type alias / enum -> other), code File -> module. `line_start` is the node's first
  line; moved to the first line containing the name (TS `export function` on its own line; Python
  decorators are already excluded by the tool).
- calls: every CALLS edge; the edges DO carry the call-site line, so nothing is siteless. `caller`
  when the source is a def (module-level calls have the File as source). `targets` only for edges to
  a workspace node (`target_resolution='direct'`); unresolved edges keep the bare name.
- imports: IMPORTS_FROM; the DB stores the resolved file, not the specifier as written, so resolved
  imports use the file path as `module`; unresolved ones (packages) keep the specifier.
- flows.jsonl is empty: the tool's "flows" are call paths from entry points (no taint); they are
  summarised in `analytics.other.executionFlows`.
- metrics: community id + community cohesion, betweenness, in/out degree (over all edge kinds).
- Betweenness is networkx's sampled approximation (k=500) on graphs > 5000 nodes, unseeded, so
  bridge counts differ run to run (611 vs 479 nodes with nonzero betweenness on two builds).

## Measured (mastra `packages/core`, run 2026-12-22)

| step                                               | exit | wall   | CPU     | peak tree RSS |
| -------------------------------------------------- | ---- | ------ | ------- | ------------- |
| build                                              | 0    | 17.1 s | 38.71 s | 805 MB        |
| findings                                           | 0    | 37.3 s | 35.93 s | 623 MB        |
| incr (update, reported 10061 ms, picksUpEdit=true) | 0    | 10.8 s | 22.34 s | 750 MB        |

Native graph: 48,439 nodes, 159,847 edges. Normalized: defs 17,353, calls 75,933 (27,604 resolved), imports 7,519, metrics 16,044, findings 5,028, flows 0.

Python sanity (pydantic_graph subset copied to scratch, not the bench ws): method defs on the
`def` line (decorators skipped), resolved CALLS, an import cycle finding.
