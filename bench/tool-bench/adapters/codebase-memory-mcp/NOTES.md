# codebase-memory-mcp adapter

Tool: https://github.com/DeusData/codebase-memory-mcp (canonical repo, not a fork, MIT, ~50k stars).
Version **0.13.0** (latest release, 2026-12-09), build id `df8711411e27…`.

## Install

```sh
T=~/projects/foss/_tool-bench/tools/codebase-memory-mcp
mkdir -p $T/dl $T/bin && cd $T/dl
gh release download v0.13.0 -R DeusData/codebase-memory-mcp \
  -p codebase-memory-mcp-darwin-arm64.tar.gz -p checksums.txt
shasum -a 256 codebase-memory-mcp-darwin-arm64.tar.gz   # c4ec889c…93ba, matches checksums.txt
tar -xzf codebase-memory-mcp-darwin-arm64.tar.gz && mv codebase-memory-mcp $T/bin/
git clone --depth 1 --branch v0.13.0 https://github.com/DeusData/codebase-memory-mcp $T/src  # docs/source reference only
```

The binary is 352 MB because it carries the tree-sitter grammars and the nomic-embed-code embeddings.
`install` was **not** run, so no agent configs or hooks were written.

## Isolation, privacy, daemons

- `CBM_CACHE_DIR=<raw>/cache` (env.sh) holds every index, `_config.db`, `activity.db` and the logs.
  After the smoke runs `~/.cache/codebase-memory-mcp` still does not exist. Nothing is written into
  the workspace; the `.codebase-memory/...` paths in `file_hashes` are virtual.
- Telemetry: none exists. There is no production update-check provider
  (`src/daemon/application.c:72`). `CBM_DOWNLOAD_URL` points at a dead local port anyway. Semantic
  embeddings are compiled into the binary, so no LLM or network is used.
- Every `cli` command starts a temporary session daemon (`--cbm-daemon-internal`) as a **child** of
  the CLI process; `index_repository` then has the daemon spawn a supervised index worker. Both exit
  before the command returns. I checked this with `ps` sampling, and after each run there are 0 CBM
  processes, so the runner's tree sampler sees all three. The daemon's rendezvous socket dir is
  `/private/tmp/cbm-daemon-<uid>`. Only one cache root may be active per account at a time, so
  never run two CBM adapters concurrently.

## Scripts

- `build.sh`: `cli index_repository --repo-path <ws>` (default `full` mode) plus `get_graph_schema`.
- `findings.sh`: runs `get_architecture aspects=[all,cycles]` (Louvain clusters, hotspots,
  layers, boundaries, cycles). It also runs the README's two dead-code recipes for Function and
  Method: `query_graph MATCH (f) WHERE NOT EXISTS { (f)<-[:CALLS]-() }` and
  `search_graph max_degree=0 exclude_entry_points=true`. It makes 6 CLI calls, and each one pays
  about 1.3 s of daemon start-up, which explains most of the 8.5 s wall time.
- `incr.sh`: applies the edit, then re-runs `index_repository`. With `CBM_PROFILE=1` the worker log
  is kept (`raw/incr-worker.log`), which shows the route actually taken.
- `normalize.mjs`: reads the SQLite tables `nodes` and `edges` directly through `node:sqlite`,
  plus the findings.sh JSON.
- `mcp-tools.mjs`: stdio JSON-RPC initialize + tools/list, used as evidence for features.json.

## Measured (mastra `packages/core`, run 2026-12-22)

| step                                                                            | exit | wall  | CPU     | peak tree RSS |
| ------------------------------------------------------------------------------- | ---- | ----- | ------- | ------------- |
| build                                                                           | 0    | 6.8 s | 17.27 s | 543 MB        |
| findings                                                                        | 0    | 7.5 s | 0.81 s  | 56 MB         |
| incr (full-fallback:added_definition_names, reported 5384 ms, picksUpEdit=true) | 0    | 6.4 s | 16.06 s | 578 MB        |

Native graph: 41,248 nodes, 132,686 edges. Normalized: defs 17,809, calls 18,867 (18,864 resolved), imports 6,674, metrics 11,875, findings 1,080, flows 0.

## Caveats

- **Incremental**: the bench edit adds a function. The incremental manifest pipeline sees the
  change and then declines (`incremental.closure_decline reason=added_definition_names` ->
  `incremental.force_full` -> `pipeline.route path=full`), so the incr step is a full rebuild
  inside one call. incr.sh reports `BENCH_INCR_MODE=full-fallback:added_definition_names`. A
  body-only edit does run incrementally (`closure_repair files=7`, `done_delta 681 ms`, about
  1.7 s wall including start-up). The git-polling watcher exists only in MCP or daemon sessions
  and was not measured.
- **CALLS** has a UNIQUE(source, target, type) constraint, so repeated calls from one caller to
  one callee collapse into a single edge carrying the first call-site line. Because of this,
  call-site recall is lower than the tool's actual resolution. Module-level calls have no
  `caller`.
- **Unresolved calls** are stored only as (candidate name, file) rows in
  `index_unresolved_candidates`, without a line, so they are not emitted.
- **Imports**: IMPORTS edges go File -> Module/Function/Folder, one per imported local name. No
  specifier string and no external or unresolved import is stored. `module` is therefore the
  resolved target path, and Folder targets (directory index imports) carry `targetDir` instead of
  `target`.
- **Defs**: builtin stub nodes (`builtins.len`, which have an empty file) are skipped. The tool
  creates a Module for every indexed file, including .md and .yaml; defs keep only code-extension
  modules, while nodeKinds still shows the full count. Python decorated defs use the `def` line,
  not the decorator line (checked).
- **Metrics**: `cyclomatic` is the stored `complexity` property (`pass_complexity.c`, "cyclomatic").
  It counts from 0 (a straight-line function is 0), so add 1 to compare with McCabe.
  `cognitive` is also emitted. `fanIn` is only available for the top-10 hotspots.
- **Community**: Louvain clusters with cohesion; only the top 5 node names per cluster are exposed,
  so no per-def `community` metric. No betweenness, pagerank, taint or security rules.
- The README's dead-code recipes are not a dedicated rule; "no CALLS callers" flags exported or
  callback functions too.
