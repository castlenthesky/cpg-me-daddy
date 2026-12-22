# GitNexus adapter

GitNexus 1.6.12 (npm `gitnexus`, github.com/abhigyanpatwari/GitNexus). License: PolyForm
Noncommercial 1.0.0.

## License guard

Every script (`build.sh`, `incr.sh`, `findings.sh` through `env.sh`, and `normalize.mjs`) exits 65
with `skipped: PolyForm-Noncommercial license; private repo` unless `BENCH_PRIVATE=0`
(the runner sets it for every repo in `repos.tsv`) or `BENCH_ALLOW_LICENSE=1`.

## Install

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/gitnexus && cd $_
echo '{"name":"gitnexus-bench","private":true}' > package.json
SCARF_ANALYTICS=false bun add gitnexus@1.6.12
# bun blocks lifecycle scripts; trust only the native/grammar ones (prebuilt darwin-arm64 binaries):
bun pm trust gitnexus @ladybugdb/core tree-sitter-c-sharp tree-sitter-cpp tree-sitter-go \
  tree-sitter-java tree-sitter-javascript tree-sitter-php tree-sitter-python tree-sitter-ruby tree-sitter-rust
```

Left untrusted: `onnxruntime-node` (local embeddings, off), `protobufjs`. Node v26.10.0 runs it.

## What the scripts do

- `env.sh` (sourced): license guard; telemetry/network off (`SCARF_ANALYTICS=false`,
  `DO_NOT_TRACK=1`, `GITNEXUS_NO_UPDATE_NOTIFIER=1`, `GITNEXUS_LBUG_EXTENSION_INSTALL=never`);
  unsets LLM/embedding keys; `GITNEXUS_STORAGE_PATH=<raw>/index` and `GITNEXUS_HOME=<raw>/home`,
  so the index, parse cache and registry all live in `<raw>` and nothing goes to the workspace or
  `~/.gitnexus`. Checked: `git status --short --ignored` in both workspaces is empty after the run.
- `build.sh`: wipes `<raw>/index` and `<raw>/home` (cold), runs
  `gitnexus analyze --index-only --skip-git --name $BENCH_REPO --pdg <ws>` (`--index-only` stops it
  writing AGENTS.md/CLAUDE.md/skills into the repo), then `export.mjs` reads the LadybugDB file
  read-only with the same `@ladybugdb/core` library and writes `gnx-nodes.jsonl` (symbols, no source
  text), `gnx-edges.jsonl` (all CodeRelation rows except the statement-level CFG/CDG/REACHING_DEF
  layers, which are only counted), `gnx-communities.jsonl`, `gnx-processes.jsonl`,
  `gnx-taint.jsonl` (TAINTED/TAINT_PATH decoded with the tool's own `path-codec.js`) and
  `gnx-totals.json` (native counts by label and edge type). pino warnings go to
  `<raw>/analyze.stderr.log`.
- `findings.sh`: starts `gitnexus mcp` over stdio as a child (closed before exit), lists its tools,
  calls `check` (circular imports) and `explain` (taint) and stores `gnx-mcp-findings.json`.
- `incr.sh`: runs `BENCH_EDIT_CMD`, re-runs the same `analyze` on the existing index (it replays the
  parse cache for unchanged files and writes back the changed subgraph), prints `BENCH_INCR_MS`,
  `BENCH_INCR_MODE=rerun-incremental`, then queries the new def and its CALLS edge with
  `gitnexus cypher` for `BENCH_PICKED_UP`.
- `normalize.mjs`: native -> SCHEMA.md.

## `--pdg` (a deliberate non-default)

CFG/PDG and taint exist only with the opt-in `analyze --pdg`. The bench builds with it so the
cfg/dataflow/taint layers are measured (cpg and Joern build theirs by default). `GNX_PDG=0` gives
the plain default. On pydantic-ai `--pdg` adds 89,570 BasicBlock nodes and ~240k CFG/CDG/
REACHING_DEF edges; the symbol graph (CALLS etc.) is identical with and without it. On a pydantic-ai copy it
raised peak RSS by about 200 MB (2.89 GB to 3.11 GB, one run each).

## Normalization caveats

- Lines: symbol `startLine`/`endLine` are 0-based in the DB; normalize adds 1. Python defs land on
  the `def`/`class` line (decorators excluded); 3000/3000 sampled Python defs contain their name on
  that line. TS on mastra: 18,619/18,692 do; the 73 misses are arrow functions passed as arguments
  (`.then(() => ...)`) that GitNexus names after the enclosing variable or call.
- Calls are siteless. GitNexus keeps CALLS edges caller->callee with no call-site location, so each
  row has `line` = the caller's def line (1 for module-level code, caller = `file:1`) and
  `"siteless": true`. Native CALLS rows can repeat a pair with different `reason`s (pydantic-ai:
  16,642 rows, 15,911 pairs); calls.jsonl keeps each pair once. Only resolved calls are stored;
  there are no unresolved or external call rows. `targets` is empty when the callee is a
  Property/Variable node (not a def). Extra fields: `resolvedBy` (edge reason), `confidence`.
- Imports are File->File and resolved only. The import specifier is not stored, so imports have
  `target` but no `module`. Markdown-link IMPORTS rows are dropped.
- defs: Function, Method, Constructor, Class/Struct/Record, Interface/Trait/Protocol, Enum/TypeAlias
  (as `other`), and one `module` per source File. Property, Variable, Const, Section, Route and Tool
  nodes are counted in graph.json, not emitted as defs.
- metrics: one row per MEMBER_OF (Leiden community) with that community's `cohesion`. No complexity
  or centrality exists. The community count in graph.json (Community nodes, 1,378 on pydantic-ai)
  is lower than the CLI's "1482 clusters" because the CLI counts singletons it does not persist.
- findings: `import-cycle` rows from `check` (one representative cycle per component when the
  enumeration is truncated, line 1) and `taint:<sinkKind>` rows. flows.jsonl holds only taint flows.
  GitNexus "processes" (execution flows from scored entry points) are not data flows; they are
  summarized in analytics.json `other` and kept raw in `gnx-processes.jsonl`.
- Default 512 KB file-size cap: analyze skips larger files. That drops core files:
  pydantic-ai `pydantic_ai_slim/pydantic_ai/_agent_graph.py` and `messages.py`; mastra
  `src/agent/agent.ts` and `src/agent/thread-stream-runtime.ts`. Kept at the default per the brief;
  `GITNEXUS_MAX_FILE_SIZE=<KB>` raises it.

## Network, LLM, embeddings

- No LLM is used. `gitnexus wiki` needs one and is not run. `--embeddings` is off (local ONNX or
  remote; neither used).
- The LadybugDB FTS extension (BM25 keyword search) is not bundled; by default analyze downloads it
  from extension.ladybugdb.com (the first trial run tried and got a 404). The adapter sets
  `GITNEXUS_LBUG_EXTENSION_INSTALL=never`, so BM25 search is off. Graph, Cypher and MCP are
  unaffected.
- `@scarf/scarf` install analytics: `SCARF_ANALYTICS=false` at install and run time.

## Smoke results (runs/smoke-gitnexus, other bench agents were running at the same time)

| repo        | step         | exit | wall                                     | CPU    | tree peak RSS              |
| ----------- | ------------ | ---- | ---------------------------------------- | ------ | -------------------------- |
| pydantic-ai | build        | 0    | 27.8 s (17.9 s in an earlier run)        | 56.1 s | 2,759 MB                   |
| pydantic-ai | findings     | 0    | 6.3 s                                    | 1.0 s  | 405 MB                     |
| pydantic-ai | incr (rerun) | 0    | 19.3 s (reported 17.7 s; 11.2 s earlier) | 20.3 s | 2,482 MB; picksUpEdit=true |
| mastra      | build        | 0    | 28.9 s                                   | 89.9 s | 4,593 MB                   |

Normalized counts:

- pydantic-ai: defs 15,092, calls 15,911 (resolved 15,830), imports 4,618, metrics 7,149,
  findings 15 (import-cycle components; 0 taint), flows 0, processes 1,160, communities 1,378.
  Native graph: 118,952 nodes / 306,663 edges with --pdg (29,382 / 67,816 without).
- mastra (build + normalize only, no findings step): defs 19,992, calls 27,713 (resolved 27,469),
  imports 6,329, metrics 8,508, findings 0, flows 0 (no taint found), processes 868. Native graph:
  177,212 nodes / 464,607 edges.

`analyze --watch` also works (tested on a scratch copy: 15 s refresh after the edit), but it refuses
`--index-only`, so it would write agent files into the workspace. Re-run is also cheaper.
