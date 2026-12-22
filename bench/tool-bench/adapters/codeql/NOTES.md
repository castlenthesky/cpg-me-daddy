# GitHub CodeQL adapter

## Version and install

CodeQL bundle `codeql-bundle-v2.27.7` (2026-12-14): CLI 2.27.7 plus `javascript-all` 3.0.2,
`javascript-queries` 2.5.2, `python-all` 7.2.11 and `python-queries` 1.9.2. It is the osx64 bundle,
which runs on arm64 macOS (no separate arm64 asset is published), and its sha256 matched the
published checksum.

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/codeql/dl && cd ~/projects/foss/_tool-bench/tools/codeql
gh release download codeql-bundle-v2.27.7 -R github/codeql-action -D dl \
  -p codeql-bundle-osx64.tar.gz -p codeql-bundle-osx64.tar.gz.checksum.txt
(cd dl && shasum -a 256 -c codeql-bundle-osx64.tar.gz.checksum.txt)
tar xzf dl/codeql-bundle-osx64.tar.gz      # -> tools/codeql/codeql/codeql (3.0 GB unpacked)
codeql/codeql version
```

`CODEQL_HOME` overrides the location (default `~/projects/foss/_tool-bench/tools/codeql/codeql`).

Telemetry: the CLI has none. `codeql --help -vv` has no telemetry option and `codeql.jar` has no
telemetry classes. Every query pack is bundled, so no step downloads anything; the smoke logs show
no download lines. Compile caches go to `--common-caches=$RAW/codeql-caches`, so nothing is
written to `~/.codeql` and every build compiles cold.

## License: private repos are refused

The CodeQL CLI terms allow use on open-source code and for academic research only. `common.sh`
therefore makes `build.sh`, `findings.sh` and `incr.sh` exit **65** with
`skipped: CodeQL license does not cover private repo without GHAS` unless `BENCH_PRIVATE=0` (the
runner sets it for every repo in `repos.tsv`) or `BENCH_ALLOW_LICENSE=1`. `normalize.mjs` also exits
65 when there is no export.

## What each script does

- `build.sh`: `codeql database create --language=python|javascript-typescript --build-mode=none
  --threads=0`, then `codeql database run-queries` on the adapter's own export pack
  (`ql/<lang>/`, a qlpack that depends on `codeql/<lang>-all` from the bundle). The results are
  decoded to `raw/export/{defs,calls,imports,stats}.csv` with `codeql bqrs decode --format=csv`.
  - defs. Python: `Function` (method if `isMethod()`; lambdas dropped) and `Class`. JS/TS: named
    `Function`s (declared name, or the name inferred from a variable, property, class member or
    assignment; anonymous ones are dropped) and `ClassOrInterface`. `line` is the name's line.
  - calls. Python: every `Call`, with targets from
    `DataFlowDispatch::resolveCall` (the call graph the dataflow library uses; the module is
    internal but is not private). JS: every `DataFlow::InvokeNode` over an `InvokeExpr`, with
    `getACallee()`. Targets are kept only when they are named workspace defs. graph.json
    `rawCalleesAllFunctions` counts every callee CodeQL linked, anonymous ones included.
  - imports. Python: each `ImportExpr`; the specifier is written with its leading dots, and the
    target is the `Module` whose name equals `getImportedModuleName()`. JS: each `Import` (ES
    import, require, dynamic import) plus each `ReExportDeclaration`, resolved with
    `getImportedModule()` / `getReExportedModule()`.
  - stats: counts of AstNode, ControlFlowNode, DataFlow::Node, functions, classes, files and calls,
    plus CFG successor pairs, resolved call edges, local data-flow steps and (JS) resolved imports.
- `findings.sh`: `codeql database analyze` with the default
  `codeql/<lang>-queries:codeql-suites/<lang>-security-and-quality.qls` to SARIF. It then runs the
  shipped per-function metric `Metrics/CyclomaticComplexity.ql` (py) or
  `Metrics/FunCyclomaticComplexity.ql` (js) and decodes it with entity URLs.
- `incr.sh`: see below.
- `normalize.mjs`: CSV and SARIF to the schema.
  - Findings get category `security` when the rule has the `security` tag, `bug` for
    `correctness` or `reliability`, and `quality` otherwise. Severity is `problem.severity`, plus
    the CVSS `security-severity` when there is one.
  - Each path-problem `codeFlows` thread flow becomes a flows.jsonl row: source is its first
    location, sink its last, steps its length.
  - Metric rows are attached to the exported def with the same start line, or else to the only
    function def that ends on the same line. JS metric labels are source snippets, so rows that
    match no def keep the function's start line and no name. Python lambdas get the name `lambda`.

## Incremental: overlay databases (experimental)

CodeQL has no watch mode and no supported incremental update. CLI 2.27.7 does ship **overlay
databases**, which codeql-action uses for incremental PR analysis. Every flag involved is marked
`[Wizards only!] ... experimental feature still under development; do not use` in
`codeql database create --help -vv`. The python and javascript extractors both declare
`overlay_support_version: 20250626`.

I verified that they work locally, so `incr.sh` uses them and prints
`BENCH_INCR_MODE=overlay-experimental`:

1. Untimed setup:
   - `database create --overlay-base`.
   - The export queries with `--cache-at-frontier`.
   - `cp -R` of the base to the overlay dir. This stands in for the action's cache restore.
2. Run `BENCH_EDIT_CMD`.
3. Timed (`BENCH_INCR_MS`):
   - `database create <overlay> --overlay-changes=changes.json`, with only the edited file listed.
   - The export queries again.
   - Decode the results.
4. `BENCH_PICKED_UP` is set when the new def appears in the overlay's defs.csv. The new call
   resolves too; on pydantic-ai, `bench_incremental_probe -> get_union_args` was resolved to
   `_utils.py:162`.

The step's own wall time also covers building the base, so `reportedMs` is the number to compare.
To treat CodeQL as having no incremental mode, replace `incr.sh` with `exit 64`.

## Smoke results (2026-12-22, `node run.mjs --date smoke-codeql --tools codeql --repos pydantic-ai,mastra`)

Host: Apple M5 Max, 18 cores, 64 GB. Load average was about 20 the whole time because other
adapter agents were running, so treat these times as noisy upper bounds.

| repo        | step     | exit | wall s                    | cpu s | peak RSS MB |
| ----------- | -------- | ---- | ------------------------- | ----- | ----------- |
| pydantic-ai | build    | 0    | 54.0                      | 315   | 6,907       |
| pydantic-ai | findings | 0    | 34.1                      | 177   | 8,425       |
| pydantic-ai | incr     | 0    | 62.7 (reportedMs 12,831)  | 326   | 8,316       |
| mastra      | build    | 0    | 87.1                      | 321   | 12,520      |
| mastra      | findings | 0    | 27.8                      | 228   | 11,167      |
| mastra      | incr     | 0    | 128.6 (reportedMs 26,509) | 355   | 10,165      |

Both incr runs have picksUpEdit=true.

Where the build time goes:

- Database creation is about 20 s (pydantic-ai) and 40 s (mastra).
- Compiling the four export queries cold takes about 20-30 s. The shipped suite queries are
  precompiled (`.qlx`), but the adapter's export queries are not.
- Evaluating them takes about 8-16 s.

Findings reuse the database's disk cache from the build, which already holds the cached call-graph
and dataflow stages. That is why `findings` looks cheap. The JVM evaluator sizes its heap from
system RAM, which explains the 7-12 GB RSS; `--ram` would cap it. Database size: pydantic-ai
412 MB, mastra 686 MB.

| repo        | defs   | calls  | resolved calls | imports | resolved imports | findings | flows | metrics |
| ----------- | ------ | ------ | -------------- | ------- | ---------------- | -------- | ----- | ------- |
| pydantic-ai | 18,937 | 63,715 | 19,789         | 9,570   | 3,984            | 4,426    | 4     | 17,019  |
| mastra      | 17,442 | 81,275 | 32,405         | 7,590   | 6,620            | 95       | 23    | 25,310  |

Native counts (graph.json):

- pydantic-ai: 990k AstNode, 922k CFG nodes, 1.54M DataFlow::Node; 947k CFG edges, 21.9k resolved
  call edges, 555k local flow steps.
- mastra: 1.69M AstNode, 1.67M CFG nodes, 2.74M DataFlow::Node; 1.63M CFG edges, 47.9k call
  edges, 534k local flow steps, 6.6k resolved imports.

The pydantic-ai findings are dominated by `py/unsafe-cyclic-import` (3,270) and
`py/ineffectual-statement` (597). mastra: 13 security findings, 23 taint paths.

## Caveats

- CodeQL is a relational database plus QL, not a property graph. `nodes`/`edges` in graph.json are
  the adapter's chosen counts (see `notes`), not one native graph size.
- Python import targets resolve only when CodeQL's module-name inference matches the dotted name.
  Third-party and stdlib imports have no target, by design.
- JS `calls.targets` drops anonymous callees (functions passed as callbacks). graph.json
  `rawCalleesAllFunctions` (47,307 on mastra) is the unfiltered count.
- Cohesion: python-queries ships LCOM metrics (`Metrics/LackofCohesionInMethods{CK,HM}.ql`). They
  are not in the default suite, so they were not run, and there is no JS equivalent.
- No LLM is used anywhere. Copilot Autofix is hosted only and out of scope.
