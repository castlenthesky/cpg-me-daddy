# Joern adapter

## Install

Joern 4.0.707, built locally from source (`~/projects/foss/joern/dist-cli/joern-cli`, 2026-12-12).
The adapter uses an APFS clone of that build so the query database can be installed without
touching the source tree:

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/joern && cd ~/projects/foss/_tool-bench/tools/joern
cp -cR ~/projects/foss/joern/dist-cli/joern-cli . && cp -c ~/projects/foss/joern/dist-cli/querydb.zip .
PATH=<repo>/bench/tool-bench/bin:$PATH JAVA_HOME=/opt/homebrew/opt/openjdk@21 \
  joern-cli/joern --add-plugin $PWD/querydb.zip     # 58 queries; joern-scan --list-query-names
```

Override the location with `JOERN_HOME`. JDK 21 (`/opt/homebrew/opt/openjdk@21`); the launchers need
`bench/tool-bench/bin` on `PATH` for `greadlink`. Every JVM gets `JAVA_TOOL_OPTIONS=-Xmx16g`
(`JOERN_XMX`): joern-parse starts the frontend in a second JVM that `-J-Xmx` does not reach, and that
JVM otherwise sizes its heap from physical RAM.

## Scripts

| script          | what it does                                                                                                                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.sh`      | `joern-parse --language jssrc                                                                                                                                                                                          | pythonsrc`(by`BENCH_LANG`) -> `raw/cpg.bin`. joern-parse applies the default overlays and then OssDataFlow (`DefaultOverlays.create`), so dataflow (REACHING_DEF) is in the build; `joern-meta.json`records`overlays: base, controlflow, typerel, callgraph, dataflowOss, <frontend>-postprocessing`. Then `export.sc`(copy of`bench/joern-diff/joern-export.sc`plus native node/edge counts per label, import-call flags, type-decl code/alias) writes`raw/joern-*.jsonl`. |
| `findings.sh`   | `analyze.sc` on the built cpg.bin: (1) the default joern-scan bundle, (2) the custom taint pass, (3) cyclomatic complexity.                                                                                            |
| `incr.sh`       | Prints `joern-parse --help`, fails loudly if an incremental/update/watch option ever appears, else exits 64 (no incremental mode). The jssrc2cpg/pysrc2cpg frontends have no such option either (only exclude/ignore). |
| `normalize.mjs` | `raw/joern-*` -> `norm/` per SCHEMA.md.                                                                                                                                                                                |

### Findings: the default scan bundle

`joern-scan <src>` re-parses the source and then runs the querydb queries tagged `default`
(call depth 2). `analyze.sc` runs exactly that selection
(`JoernScan.getQueriesFromQueryDb(new JoernDefaultArgumentProvider(2))` filtered by `Scan.defaultTag`)
on the cpg.bin `build.sh` already made, instead of parsing a second time. All 32 default-tag
queries are written for C, Java or PHP; the querydb has nothing for JS/TS or Python, so expect
(near) zero findings. One C query (`unchecked-read-recv-malloc`) can match
a JavaScript `reader.read()` by name. The `metrics` bundle (too-long, too-many-params, too-high-complexity...)
is not tagged default and is not run.

### Taint pass (CUSTOM, not shipped with Joern)

Joern ships the dataflow engine but no JS/TS or Python sources and sinks, so the adapter defines a
fixed set in `analyze.sc` and joins them with `sinks.reachableByFlows(sources)` (OSS dataflow engine,
`maxCallDepth = 2`). Report these flows as "custom".

- TS sources: `process.env…`, `process.argv…` (field/index access), `req|request|event|ctx.request|c.req`
  `.body|query|params|headers|queryStringParameters|pathParameters…`, `JSON.parse(...)` results.
- TS sinks (non-receiver arguments): `eval`, `Function`; `exec` (bare or `child_process.`/`cp.`),
  `execSync`, `execFile(Sync)`, `spawn(Sync)`, `fork`; `fetch`, `axios|got|superagent|needle|undici[.verb]`;
  `query`, `execute`, `$queryRawUnsafe`, `$executeRawUnsafe`; `writeFile(Sync)`, `appendFile(Sync)`,
  `createWriteStream`.
- Python sources: `os.environ…`, `os.getenv(...)`, `os.environ.get(...)`, `sys.argv…`, `input()`,
  `request.args|form|json|data|values|files|cookies|headers|body|query_params|path_params|GET|POST…`,
  `request.get_json()/json()/body()/form()`.
- Python sinks: `eval`, `exec`; `subprocess.run|call|check_call|check_output|Popen|getoutput|getstatusoutput`,
  `os.system|popen|exec*|spawn*`; `requests|httpx|aiohttp|urllib.request` `.get|post|put|patch|delete|head|request|stream|urlopen`;
  `execute`, `executemany`, `executescript`; `open(..., 'w'|'a'|'x'…)`.
- Not covered: parameters of route/tool handlers as sources (no framework model).

Each path is reduced to (source file:line, sink file:line, source kind) and deduplicated; `steps` is
the path length. Rule names are `custom:<sourceKind>-><sinkKind>`. Per-rule source/sink counts and
times are in `raw/joern-analyze-meta.json` and `norm/analytics.json`.

### Cyclomatic complexity (CUSTOM)

Joern exposes no per-method complexity value (only the `too-high-complexity` threshold query, which
counts `controlStructure.size`). `analyze.sc` computes McCabe on the CPG: 1 + IF/WHILE/DO/FOR/CATCH
control structures + `case` jump targets + `?:`/`&&`/`||` operator calls, counting only nodes whose
enclosing method is the method itself.

## Normalization choices

- defs: internal METHODs and TYPE_DECLs. Dropped: anonymous `<lambda>N` and other `<…>` synthetic
  methods (counted in graph.json notes), the TYPE_DECL that mirrors every function, alias mirrors of
  `type X = …`, `<anon-class>` object types, Python `<meta>` classes. `:program` / `<module>` become
  `module` defs at line 1. TS kind comes from the type decl's code (`interface`/`class`, else `other`).
  `line` is Joern's METHOD/TYPE_DECL line number (start of the declaration), not a separate name line.
- calls: non-operator CALLs minus frontend-synthesized ones: `require(...)` calls that jssrc emits for
  each import (IS_CALL_FOR_IMPORT), `__ecma.Array.factory` and `_tmp_N.push` array-literal lowering;
  pysrc's `for` (`__iter__`/`__next__`), `with` (`enter_tmpN`/`__exit__`), literal/comprehension
  (`tmpN.append|update|add`), class-body and constructor plumbing (`def <body>`, `class X<meta>`,
  `__newInstance.__init__`, calls inside `<metaClassCallHandler>`/`<fakeNew>`). The `SYNTHETIC` list in
  normalize.mjs is the full set. When pysrc leaves a call's name empty (callee is an expression), the
  short name is taken from the call's code.
  `targets` = internal callees that are defs; `caller` = nearest named enclosing def; `external` when
  every callee is an external stub.
- imports: one record per (file, line, module); jssrc's `module:binding` entity is cut to the module.
  Joern does not resolve specifiers to workspace files, so there is no `target`.
- graph.json: native totals of every node and edge in cpg.bin, per label.

## Measured (mastra `packages/core`, run 2026-12-22)

| step                                  | exit | wall   | CPU      | peak tree RSS |
| ------------------------------------- | ---- | ------ | -------- | ------------- |
| build                                 | 0    | 50.4 s | 222.89 s | 7806 MB       |
| findings                              | 0    | 35.6 s | 440.28 s | 9997 MB       |
| incr (full-rebuild, picksUpEdit=true) | 0    | 47.9 s | 219.59 s | 6951 MB       |

Native graph: 2,535,035 nodes, 20,765,913 edges. Normalized: defs 20,743, calls 78,618 (32,115 resolved), imports 7,411, metrics 17,967, findings 415, flows 54.

pydantic-ai (pythonsrc, build + normalize only): build 28.8 s wall, 190 s cpu, 6.45 GB peak RSS
(tree), exit 0. Native graph 2,047,168 nodes, 16,111,513 edges; normalized defs 16159, calls 61551
(16367 resolved), imports 14812. findings/incr not run on it.

## Caveats

- Heap: `-Xmx16g` for every JVM. pydantic-ai peaked at 6.45 GB.
- `defs.line` for Python is the `def`/`class` line (decorators excluded, checked on
  `agent/__init__.py`); for TS it is the declaration start, which for `export function f` is the name's
  line.
- Python constructor calls `X(...)` link straight to `X.__init__`; the synthetic
  `<metaClassCallHandler>`/`<fakeNew>` plumbing calls are dropped (they would double-count links).
- The workspace path is whatever the runner passes; Joern filenames are relative to it already.
