# tool-bench: adapter contract and normalized schema

Every tool gets the same scoped workspace (`prepare.sh`, `repos.tsv`) and writes into
`$RUNS/<date>/<repo>/<tool>/`. The runner (`run.mjs`) owns timing; adapters own tool knowledge.

## Adapter directory: `adapters/<tool>/`

| file                          | timed            | contract                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.sh <ws> <raw>`         | yes              | Full build from a cold start. Clears any tool cache it uses first. Writes all tool output under `<raw>` (or its own cache, then copies). Must not run a daemon that outlives it, or `run.mjs` cannot see its CPU/RAM. Exit 0 on success.                                                                              |
| `incr.sh <ws> <raw>`          | yes              | Optional. Called after `run.mjs` edits one file in `<ws>` (see "incremental edit"). Brings the tool's graph up to date the cheapest way the tool supports (incremental update, watch, re-run). Exit 64 when the tool has no incremental mode (the runner then records `incremental: none` and the full rebuild time). |
| `normalize <ws> <raw> <norm>` | no               | Any executable (`normalize.py`, `normalize.mjs`, `normalize.sh`). Converts native output to the files below. Paths are POSIX, relative to `<ws>`.                                                                                                                                                                     |
| `findings.sh <ws> <raw>`      | yes (separately) | Optional. Runs the tool's analyses/queries that produce findings (security, quality, taint) if `build.sh` does not already.                                                                                                                                                                                           |
| `features.json`               | -                | Feature matrix with evidence (see below).                                                                                                                                                                                                                                                                             |
| `NOTES.md`                    | -                | Install steps, version, caveats, what was not possible and why.                                                                                                                                                                                                                                                       |

Env given to every script: `BENCH_REPO` (repo name), `BENCH_LANG` (`ts` or `py`), `BENCH_PRIVATE` (`0` for a repo in `repos.tsv`, `1` for one in `repos.local.tsv`; treat unset as private), `JAVA_HOME`, `PATH` with `bench/tool-bench/bin` first.

## Normalized files (`<norm>/`)

All JSONL, one object per line. `file` is relative to the workspace; `line` is 1-based. A field the
tool cannot produce is omitted, never guessed.

- `graph.json`: `{ "tool", "version", "nodes": <native node count>, "edges": <native edge count>, "nodeKinds": {kind: n}, "edgeKinds": {kind: n}, "storage": "in-memory|sqlite|kuzu|neo4j|flatfile|...", "notes": [...] }`
- `defs.jsonl`: callable and type definitions the tool models.
  `{ "kind": "function|method|class|interface|module|other", "name", "file", "line", "endLine"? }`
- `calls.jsonl`: call sites the tool models, resolved or not.
  `{ "file", "line", "name": <callee short name>, "caller"?: "file:line" of the enclosing def, "targets": ["file:line", ...] (workspace definitions it links), "external"?: true }`
- `imports.jsonl`: `{ "file", "module": <specifier as written>, "target"?: <workspace file it resolves to> }`
- `metrics.jsonl`: per-def or per-file analytics the tool computes.
  `{ "file", "line"?, "name"?, "cyclomatic"?, "betweenness"?, "pagerank"?, "community"?, "cohesion"?, "fanIn"?, "fanOut"? }`
- `findings.jsonl`: `{ "rule", "severity", "category": "security|bug|quality|architecture|deadcode|perf|other", "file", "line", "message" }`
- `flows.jsonl`: taint/data flows. `{ "rule"?, "source": {"file","line"}, "sink": {"file","line"}, "steps"?: n }`
- `analytics.json`: which analytics layers exist and a summary of each:
  `{ "community": {"available": bool, "count"?, "modularity"?}, "cyclomatic": {...}, "cohesion": {...}, "betweenness": {...}, "pagerank": {...}, "taint": {...}, "deadCode": {...}, "cycles": {...}, "other": [...] }`

## `features.json`

`{ "tool", "version", "license", "languages": [...], "features": { "<id>": { "value": "yes|partial|no", "evidence": "<doc URL, command, or file>" } } }`

Feature ids: `mcp`, `vscodePlugin`, `graphDatabase`, `cypher`, `otherQueryLanguage`, `liveUpdates`,
`incremental`, `codeIntelHints` (hover/codelens/diagnostics in an editor), `webUi`, `taint`,
`dataflow`, `cfg`, `callGraph`, `typeResolution`, `community`, `cyclomatic`, `cohesion`,
`betweenness`, `deadCode`, `securityRules`, `fixSuggestions`, `llmRequired`, `offline`.

## Incremental edit

`run.mjs` makes the same edit in every tool's run: it appends a new function that calls an
existing one to the repo's `editFile` (from `lib/edits.json`), and changes one line inside an
existing function in the same file. The workspace is reset with `git checkout -- . && git clean -fd`
afterwards.
