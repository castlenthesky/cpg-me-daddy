# 03 — Architecture

This document describes the target architecture as decided; it is a plan, not a description of the tree today. `07-milestones.yaml` says which parts exist at which milestone. As of 2026-10-28 (U0 complete) the tree contains one core package (`packages/model`) and one front door (`apps/vscode`, the extension host).

## 1. Producer and consumers

```
                          ┌──────────────────────────────────────────────────────┐
   filesystem ──events──▶ │  THE PRODUCER (packages/**, host-free, plain node)  │
                          │  WATCH → PARSE → EXTRACT → RESOLVE → SINK → STORE   │
                          └───────────────┬──────────────────────────────────────┘
                                          │ numbered deltas (seq), one per save/batch
              ┌───────────────┬───────────┴───────────┬───────────────┬────────────────┐
              ▼               ▼                       ▼               ▼                ▼
        MemoryStore     apps/inspector          FalkorStore     apps/vscode        apps/mcp
        (always on)     browser picture         (Cypher store)  webview panel      ≤12 tools (U10)
                        --inspect               --store falkor  (extension)        reads the store
```

One producer, always on. Every consumer is switched on by configuration or by the front door that launched the producer (principle P-A). The host that launched it may supply **consumers and configuration**; it may never supply **producer input**. Concretely, the VS Code extension does not feed editor save events, unsaved buffers, or workspace-folder authority into the pipeline. The producer watches the disk, exactly as the CLI does.

## 2. Repository layout (decision DQ-08, option d)

```
packages/                core. host-free, portable, runs under plain node. NO composition roots.
  model/                 the vocabulary: node/edge types, GraphDelta envelope, schema registry, ids, validation   (U0 ✔, U1)
  watch/                 WatchBackend seam, coalesce merge table, debounce, session, seq allocation                (U4)
  parse/                 ParserBackend seam, language registry, grammar loading, tree lifetime                     (U6a)
  extract/               LanguageAdapter seam, two-pass walker, DeltaBuilder, node-id/symbol-id                    (U6a/b)
  resolve/               Resolver seam, ChainResolver, NullResolver, python-path, LSP subprocess driver            (U6c, U8, U9)
  sink/                  GraphSink seam, SinkDelivery driver, MemoryStore                                           (U2a)
  store/                 GraphStore seam, Cypher planner, FalkorStore, bootstrap, falkordb-service                  (U5)
  engine/                the ONLY package that knows more than one sibling: createEngine(), the pipeline wiring    (U2a)

apps/                    front doors. each owns ONE composition root and may import ITS OWN host SDK, nothing else's.
  cli/                   `cpg` binary: argv, config loading, stdout/stderr, exit codes. Imports no host SDK.        (U2a)
  inspector/             the browser picture: static server + webview bundle. May import DOM/WebGL.                 (U2b)
  vscode/                the extension: activation, webview panel, click-to-source. May import `vscode`.            (U0.2 move, U3)
  mcp/                   the MCP stdio server. May import the MCP SDK.                                              (U10)
```

**The two-tier rule** (enforced by `tools/check-deps.mjs`, proven to fail on violation, and by a runtime purity proof from U2):

1. Nothing under `packages/**` may import a host SDK (`vscode`, DOM globals, the MCP SDK) or `node:fs` where the contract forbids it (parse, extract, resolve, sink take no I/O).
2. Each `apps/*` may import only node builtins, `@cpg/*` package front doors (no deep imports), and its own host SDK.
3. Composition roots exist only in `apps/*`. A `createEngine()` call site in `packages/**` is a build failure.
4. No literal NUL byte in any source file (four archived files were invisible to `grep` because of one).

Why this and not a lint exemption: an invariant with an exemption list is how the invariant dies. `packages/` versus `apps/` puts the rank-1 constraint in a form the filesystem enforces and a reviewer cannot accidentally approve away. It also makes the CLI honest: it has a composition root, so it is a front door, not core.

## 3. The pipeline

| stage | package | in | out | contract |
|---|---|---|---|---|
| WATCH | `watch` (+ the walker in `engine` for a cold index) | filesystem events (or a directory walk) | `ChangeBatch { seq, cause, changes[], clock }` with workspace-relative POSIX paths and the file's `revision_id` | C-WATCH |
| PARSE | `parse` | `ParseRequest { key, text, language? }` | `ParseHandle` over a live `SyntaxNode` tree; diagnostics; explicit release | C-PARSE |
| EXTRACT | `extract` | `ExtractRequest { path, grammarId, root, contentDigest, lineCount }` | `ExtractedFile { nodes, symbols, edges, refSites, stats, interface_hash }` per file, zero cross-file knowledge | C-EXTRACT |
| RESOLVE | `resolve` | a sealed `ExtractedFileSet` and per-file `RefSite[]` | `ResolveBatch` per file: one `Resolution` per site, in order, plus diagnostics; `ResolveReport` for the run | C-RESOLVE |
| SINK | `sink` | `Envelope { kind: snapshot|delta, seq, cause, payload|delta, files }` | fan-out to every enabled `GraphSink`; `confirmedSeq` (min over durable sinks), `renderedSeq` (ephemeral sinks) | C-SINK |
| STORE | `store` | `WriteOp { replace-file | filesystem }` built by `toWriteOp(file)` | one atomic statement per file; `WriteReceipt { statementCount, ... }` | C-STORE |
| surfaces | `apps/*` | the store or the delta stream | picture, panel, tools | C-CLI, C-EXT |

Two passes, mandatory and in the types: extraction is per file and knows nothing of other files; resolution runs only over a *sealed* set of extracted files, so a call in the first file walked can target a definition in the last, and results never depend on walk order (lesson L-20, L-44). "Resolve while still walking" does not typecheck. The engine's pass takes its whole file list into a workspace the passes of a watch share, before a link opens: the same order and the same refusal of duplicates (loop 13 decision 611).

## 4. Stage ownership of data (decision DQ-03)

This table is the deliverable of DQ-03. It exists because nine contracts once described thirteen responsibilities as "somebody else's job", which is how a 677-line unowned component grew in both prior attempts. Every row is a required signature in `05-contracts.yaml`, not a sentence.

| stage | owns / mints | reads | must not touch |
|---|---|---|---|
| **WATCH** | `path` (WorkspacePath), `size`, `mtime`, change kind, **`revision_id` = sha256 of the raw bytes**, batch `clock` (T1 first event, T2 settled) | the filesystem, the admission predicate shared with the walker | anything graph-shaped; file contents beyond hashing; parsing |
| **PARSE** | the syntax tree, `language`, parse diagnostics, tree lifetime | the text it is handed plus `revision_id` (never the disk) | node identity, graph structure, any graph label |
| **EXTRACT** | declarations, `kind`, `name`, `range`, **node ids**, per-file `SYMBOL` mints, `refSites` (unanswered), **`interface_hash`** | the tree | anything cross-file; any resolution; any I/O |
| **RESOLVE** | edge targets, `status`, `reason`, `resolvedBy`, `confidence`; `applyResolutions(set, batches) → edges`; the `ResolveReport` | declarations across files through `DefinitionLookup` | node identity; node properties; minting or renaming a symbol |
| **SINK** | **`seq`** (the one allocator), delivery, retry, `confirmedSeq`, `renderedSeq`, degradation reports | the delta envelope | the delta's contents |
| **STORE** | persistence, ownership-class dispatch, the atomic per-file replace, `toWriteOp(file: ExtractedFile): WriteOp`, `WriteReceipt` | the delta and the schema registry | deriving anything new |
| **engine (composition root in apps/\*)** | wiring; the walker for a cold index; the file bytes read once and handed to PARSE; the enabled consumer set | config | allocating `seq` or `revision_id`; resolving; deciding what is salient |

Two clarifications the table forces:

- **Who reads the file bytes?** WATCH hashes them to mint `revision_id`; the engine reads them once for a cold index or on a live change and hands the text to PARSE. PARSE never opens a path. This closes the "reading the file bytes is nobody's job" hole (CS-2).
- **`AbsolutePath` exists in exactly two adapters:** `FilesystemProbe` (the walker/watcher touching the disk) and `SourceOpener` (the VS Code adapter opening a file). Everywhere else a path is a `WorkspacePath`: relative, POSIX, no leading `./`. The store's scope delete and every node's `file` property therefore agree (CS-1).

## 5. The seams

Every seam is declared by its consumer, has zero dependencies of its own, and is implemented by whichever host holds the real capability, so a fake is free (lesson L-35). Signatures are in `05-contracts.yaml`; this is the map.

| seam | consumer | implementations at v1 | fake |
|---|---|---|---|
| `WatchBackend` | `watch` session | `ParcelWatchBackend` (headless, lazy native import) | `FakeWatchBackend` (~45 lines) |
| `WatchSink` | `watch` session | the engine's projector | any `onBatch` recorder |
| `ParserBackend` | `parse` | `WebTreeSitterBackend` (wasm) | hand-built `SyntaxNode` fakes |
| `LanguageAdapter` | `extract` walker | `python`, `typescript`/`tsx` (javascript deliberately has none) | table-driven fake |
| `Resolver` / `DefinitionLookup` | `resolve` chain | `NullResolver`, `PythonPathResolver`, `TyResolver` (U8), `TsCheckerResolver` (U9); optional host link `VsCodeDefinitionResolver` registered by `apps/vscode`, never primary | `FixtureResolver` (table of positions → definitions, fails on unmatched rows) |
| `GraphSink` | `sink` delivery | `MemoryStore` (durable), `FalkorStore` (durable, U5), `WebviewSink` (ephemeral, U3), `JsonlSink` (durable, test recorder) | `MemoryStore` is the fake |
| `GraphStore` | `store` | `MemoryStore`, `FalkorStore` | `NullGraphStore` (counts, persists nothing; backs `--dry-run`) |
| `ProcessHost` | `resolve` LSP driver | node `child_process` | scripted subprocess |

The `Resolver` seam returns a **location, never a symbol**. That single property is what makes swapping a resolver safe: it can never change a symbol id and therefore can never invalidate an edge another file already points at.

## 6. Identity and freshness, side by side

| | node id | `revision_id` | `seq` |
|---|---|---|---|
| what | `path:kind:qualifiedScopePath[:ordinal|:bodyHash]` | sha256 of the owning file's bytes | monotonic per workspace |
| lives on | every node | every `:CPG` node and FILE | the delta envelope only, never a node |
| must | stay stable across saves so inbound edges survive | change whenever the file changes | increase by one per delivery, no gaps |
| answers | "which thing is this?" | "is this node derived from the current bytes?" | "did I receive deltas in order and miss none?" |
| minted by | EXTRACT | WATCH | SINK |
| never contains | a content hash, a position, a property value | | |

Cross-file edges carry no revision (F-4). An edge A→B is re-evaluated when either endpoint's node is re-derived; blast radius is a resolver/cascade computation (ND-9), not an edge attribute.

## 7. The freshness clock (decision DQ-05)

```
T0  filesystem changed            ─┐ ~74 ms macOS FSEvents (measured, two replicas within 5%; outside our code)
T1  backend delivers the event    ─┤ 100 ms trailing debounce, 500 ms ceiling, declared maxWaitMs (policy, dialable)
T2  batch settles                 ─┤ parse ~5 ms · extract ~8 ms · RESOLVE (the term that matters) · write ~8 ms · read-back ~1 ms
T3  visible in every enabled consumer (renderedSeq for the picture, confirmedSeq for durable stores)
```

The promise (DQ-05, restated 2026-11-29 by owner decision 2A) is **T0→T3 < 2 s at p95 for one saved file under about 1,000 lines, per enabled consumer set**, with the U8 checker's leg as RESOLVE, measured with basedpyright (no checker has run on a save since; ty, which replaced it, runs in index passes only). Larger files are stated as degraded, not promised: at p95, 2,766 ms for 1,000–2,999 lines and 7,296 ms for 3,000+ (`06-measurements.yaml → M-BUDGET-assembled`). Every reported number carries the consumer set that produced it. A headless run does not pay the render leg. The budget was first derived (about 1,674 ms at p50 for a 1,068-line save, the resolver at 88%: it fit at the median and failed at the tail), which is why the resolver harness (epic E-VERIFY) exists; measured, the 1,065-line reference save fits at 900.4 ms p95. Bulk-mode bursts (git checkout, install) are explicitly outside the budget in v1.

## 8. Consumers and their switches

| consumer | package | durability | switch | freshness leg |
|---|---|---|---|---|
| memory store | `sink`/`store` | durable | always on | confirmedSeq |
| browser inspector | `apps/inspector` | ephemeral | `cpg … --inspect` or `cpg inspect <input>` | renderedSeq |
| FalkorDB | `store` | durable | `--store falkor` / `cpg.config.yaml: store: falkor` | confirmedSeq (read-back after commit) |
| VS Code panel | `apps/vscode` | ephemeral | launching the extension | renderedSeq |
| MCP | `apps/mcp` | reader of the store | `cpg mcp` | n/a (reads confirmed state) |

`cpg verify`'s `render-reconciliation` check reports `unavailable` when no ephemeral consumer is enabled (ND-8). That is a correct answer under P-A, and `--strict` turns it into a failure for anyone who needs the picture verified.

## 9. Configuration

One file at the workspace root, `cpg.config.yaml`, is the source of truth for what the engine indexes and which consumers run. Manifests (`package.json` workspaces, `pyproject`, `tsconfig` paths) are read for **discovery** only. Precedence: **CLI flags > `CPG_*` environment > `cpg.config.yaml` > manifest discovery > built-in defaults**. Generated state lives in `.cpg/` (gitignored by the engine writing `.cpg/.gitignore`). It is a built-in exclude, so no walk reads it. Only host-level UI preferences live in VS Code settings; anything that changes what is indexed lives in the file so headless and IDE behaviour are identical.

```yaml
version: 1
include: [apps/**, packages/**, services/**]    # default: everything (**/*); a * never crosses /
exclude: ["**/generated/**", "services/legacy/**"]   # added to the built-in excludes; .gitignore is read too (a file git tracks is never ignored)
languages: { python: true, typescript: true }
watch: { debounce_ms: 100, ceiling_ms: 500, bulk_threshold_files: 50 }
consumers: { inspect: false, store: memory | falkor, vscode: auto }
store: { falkor: { mode: remote | docker, host: 127.0.0.1, port: 6382, graph: cpg, max_rows_per_file: 400000 } }
resolve: { per_file_ms: 900, per_site_ms: 250 }   # per_file_ms: 900 since owner decision 3B (2026-11-29; was 500)
```

The loader ships with `cpg index` at U2c and produces one `CpgConfigInput` object; the engine never reads the environment itself.

`include` and `exclude` (BMO-91, decision 383) are globs in the walker's dialect (`glob.ts`: `**` is any number of path segments, `*` never crosses `/`, a leading `/` anchors to the root, an unanchored pattern matches at any depth, a trailing `/` is directory-only, a leading `(?i)` ignores case). They match paths relative to the workspace root, even when the file sits in an ancestor directory: an ancestor's `apps/**` with root `apps/web` admits nothing. A file's `include` replaces the default `**/*`. Its `exclude` is added to the built-in excludes (`DEFAULT_EXCLUDES`: dependency and version-control trees, virtualenvs and caches, build output, `.cpg/`, minified and declaration files, and tests, `*-tests/` directories, C# test projects such as `Acme.Tests/` and `*.spike.*` files among them), each pattern once; v1 has no way to remove a built-in exclude. Every `.gitignore` at and below the root is read too.

`store.falkor.max_rows_per_file` (issue 113; default `400000`) is the most rows, nodes and edges together, one file may have in FalkorDB. A file is written in one statement, so that no reader sees half of it, and the larger the file the longer the statement runs (it stops at 30 s) and the more memory the server needs (M-STORE-row-cap). A file above the limit is left out and named, with its rows, the limit and this key, in the index report and `graph_status`; every other file is indexed. A file that only its links to other files put above it keeps its own code without them and is stale, with the same reason. The memory store has no limit.

`resolve.python.source_roots` (sprint 47, controller decision 131; default `auto`) lists the root-relative directories python-path searches for absolute imports after the root; `auto` is every directory named `src` above an indexed `.py`/`.pyi` file (a module or a package, PEP 420 namespace packages included). With `auto`, the packages that the workspace's Python projects ship are searched too, last (BMO-258, decisions 488 and 489): each directory with a `pyproject.toml`, `setup.cfg` or `setup.py` is a project, its packaging configuration says which import names it ships and from which directory, and an import that nothing else answers is looked up there for that name. A name two projects ship is not answered. An explicit list is exact: it turns the projects off.

`resolve.python.checker` (loop 15 decisions 676 and 696; `fill` or `off`, default `fill`) makes ty the Python checker. ty replaced basedpyright, by decisions 676 and 696: it links more of what python-path leaves open, in about a quarter of the time and a seventh of the memory on agent-framework (M-RESOLVE-ty), and it is one program that cpg gets by itself instead of an npm dependency. The key basedpyright had, `resolve.python.basedpyright`, is refused by name whatever its value, and the text says what to write instead (decision 753): read as nothing, a file that said `off` would now bring a checker its author had turned off. A workspace with no Python file neither looks for ty nor downloads it. With `off` nothing is looked for or downloaded, and python-path answers alone. ty is last in every index pass's chain and is asked only the sites python-path leaves open. A watch's per-save passes keep `chain(python-path > ts-path > null)`, and resolution-health names the Python files such a pass left with python-path's answers. A host finds it through `CPG_TY` (a file, any version), else the first `ty` on PATH that is the tested release (`uv tool install ty==1.5.0`), else the copy cpg keeps in the user's cache folder. When there is none, cpg downloads that release once from ty's own GitHub releases, about 18 MB, checks it against the sha256 pinned in its source and says so first (loop 15 decisions 696 and 731); `CPG_TY_DOWNLOAD=off` forbids it, and `cpg verify` never does it. When it cannot be had, another version of ty on PATH is used, with a warning; else python-path answers alone, with a warning. It searches where python-path searches, and an import the two would read as different files is hidden from it. The project's own ty configuration is honoured, and two of its settings leave sites unresolved with nothing said: an `[[overrides]]` that turns `return-type-inference` off, and `replace-imports-with-any`.

`resolve.typescript.checker` (U9.1.3, controller decisions 546 and 542; `off` or `fill`, default `off`) puts the TypeScript checker last in every index pass's chain, through the fill adapter, when it is `fill` and a `typescript` is found: it answers only the call sites ts-path leaves open (decision 544) in `.ts`, `.tsx`, `.mts` and `.cts` files, from one TypeScript LanguageService per tsconfig.json run in a Node.js child (`node -e TS_CHECKER_SOURCE <typescript>`, the server in `packages/engine/src/ts-checker-server.ts`). The CLI finds `typescript` through `CPG_TYPESCRIPT` (a file or a package directory), else the workspace's `node_modules/typescript`; the engine reads no environment. Per-save passes keep the shipped chain, and resolution-health names the TypeScript files they left with ts-path's answers. Its server starts before the walk, so TypeScript loads while cpg extracts. Measured (M-RESOLVE-ts-checker): 32 and 439 more call edges on private-ts and cpg, every sampled one right; it adds about 1.2 to 1.7 s and 550 to 820 MB to an index.

`watch.rescan_interval_ms` (sprint 25, controller decision 78; default 300000, 0 turns it off) is the drift crawl's interval: a watch reconciles the whole tree against what it holds that long after it started and after each crawl ended, and on command (SIGHUP for `cpg watch`, **CPG: Rescan Workspace** in VS Code; decision 79). Whatever the interval, a watch also rescans once after a save the store refused, when the store takes writes again, and says how many files that re-delivered (loop 14 decision 660).

`watch.cascade_budget_ms` (sprint 89b, controller decision 264; default 1000, a non-negative integer) is the per-save cascade budget: a save resolves the files whose answers it changed until that long after its batch settled, writes the saved files at once whatever the budget, and marks every file it left `status: stale`, with `stale_reason` naming the files that caused it. A background drain then re-resolves the stale files in small steps, each one ready again once rewritten; a save never waits for more than the step running. 0 marks every such file stale and leaves them all to the drain.

`analyze.rules.<id>` (sprint 55, controller decision 157b) configures each `cpg analyze` rule (`import-cycle`, `hub`, `unresolved-import`, `size`, since L5a the flow rules `unreachable-code`, `constant-condition` and `always-raises`, which read the statement tier and count a METHOD without one as skipped `CFG no-tier` (and since loop 13 decision 587 `always-raises` counts a stub whose one statement throws an error labelled `SEAT:` as skipped `CFG seat-stub`; `import-cycle` reports a cycle of type-only imports at `info` whatever its severity), since G1a `centrality`, since G1b `community`, and since ND-17 U7 `undeclared-dependency` (on, `warning`) and `unused-dependency` (on, `info`), which read MANIFEST, REQUIRES and IMPORTS_PACKAGE and take `enabled` and `severity` only, and since BMO-226 U-b `duplicate-definition` (on, `info`), which reads METHOD.body_hash, leaves Python dunder methods out (counted as skipped `METHOD python-dunder`) and, since decision 422 (BMO-236), METHODs of kind `lambda` (callbacks named `<callee>()`, IIFEs, returned functions; counted as skipped `METHOD lambda`) and takes `enabled` and `severity` only, and since loop 13 decision 625 `unused-function` (on, `info`), a function that nothing outside the tests calls or uses, which reads CALLS, REFERENCES, METHOD.name_unread and the private_names of MODULE and MANIFEST, counts each function it cannot judge under METHOD by the reason, and takes `enabled`, `severity` and, since loop 14 decision 655, `exported` (whether an exported function that nothing in the workspace uses is a finding too; it reads the tests and the other files the graph holds no code of from disk, on each run), and since loop 14 decision 647 `complexity` (on, `info`), the functions with the highest `METHOD.cognitive_complexity`, which adds the 1 for recursion from the CALLS edges, counts a METHOD with no number as skipped `CFG no-tier` or `CFG no-body`, and counts what is above the floor but in a bundle, in a directory of other people's code or past `top` as skipped `METHOD bundled`, `METHOD vendored` and `METHOD below-top`, and since loop 14 decision 651 `cd-depth` (off, `info`), a line that an exit above can skip with nothing around it to say so, which reads the statement tier and its CFG edges, counts a METHOD with an endless loop as skipped `CFG endless-loop`, one whose conditions it cannot tell as `CFG finally-label` or `CFG unlocated`, and one with such a line that is no finding as `METHOD bundled`, `METHOD vendored`, `METHOD complex` (above `complexity.max_cognitive`) or `METHOD below-top`): `enabled`, `severity` (`error`, `warning` or `info`), and the rule's thresholds, `hub.top` and `hub.min_count` (integers >= 0), since loop 14 decision 657 `hub.min_resolved` and `centrality.min_resolved` (a number from 0 to 1: when the callers or callees known are under this share of those known and those possible by name, a row's number reads `at least n`; default 0.8; 0 never says it) and `size.max_params`, `size.max_class_members` and `size.max_module_declarations` (positive integers), since loop 14 decision 647 `complexity.max_cognitive` (an integer >= 0: a function is reported when its cognitive complexity is above it; default 15) and `complexity.top` (an integer >= 0: how many, the highest first; default 25; 0 reports all), since loop 14 decision 651 `cd-depth.min_hidden` (an integer >= 0: how many of the conditions that decide whether the line runs do not stand around it; default 4), `cd-depth.min_buried` (an integer >= 0: how many of the exits that skip it are a `return`, `break` or `continue` under two or more of those; default 1) and `cd-depth.top` (as `complexity.top`; default 25), and since G1a (BMO-215, controller decision 355d) `centrality.top` (an integer >= 0: how many entries each of the rule's eight PageRank, betweenness and degree lists keeps; default 5; `centrality` is on, at `info`), and since G1b (BMO-216, controller decision 355f) `community.top` (an integer >= 0: how many communities of each graph are listed; default 5), `community.members` (an integer >= 1: how many top members each row names; default 5), `community.functions` (a boolean; default true; false lists module communities only; `community` is on, at `info`) and, since BMO-225 (decisions 374, 397), `community.foundation` (an integer >= 0: a module imported by more than this many modules is a shared foundation, listed apart and left out of the module communities; default 30; 0 turns it off). A partial override merges key by key onto the built-in defaults (`ANALYZE_DEFAULTS`); an unknown rule id or key is a config error.

`tiers.cfg` (sprint L2d, controller decision 256; default `true`, no flag or environment variable) chooses whether the extractor writes the statement tier (ND-14: STATEMENT, CONTROL_STRUCTURE, RETURN, METHOD_RETURN, CONTAINS, CFG, HAS_CALL). With `tiers: { cfg: false }` every file is the tiers-on file minus the tier, byte for byte. Every front door hands the value to its engine (`EngineConfig.tiers`), one tier set per engine. A FalkorDB write session records the set in `META_DATA.tiers`, and a writer with another set drops and rebuilds the graph, as a schema-version change does, so a stored graph never mixes files with and without the tier. No front door re-reads the file during a watch, so a change takes effect at the next `cpg index` or watch.

## 10. CLI surface (`apps/cli`)

| verb | milestone | does |
|---|---|---|
| `cpg index [dir]` | U2a | cold walk → graph → enabled consumers; `--dry-run` uses `NullGraphStore`; `--json` report |
| `cpg verify [dir]` | U2a | the six checks, four states, `--strict`, `--format=json` (08-verification.md) |
| `cpg inspect <input|->` | U2b | serve the picture from a payload, a JSONL delta stream, or `--live <root>` |
| `cpg schema --print` | U1/U2 | print the registry as data; `schema --check` fails on drift |
| `cpg watch [dir]` | U4 | live; text lines or `--json` NDJSON per event; crawls for drift on an interval and on SIGHUP (decisions 78, 79) |
| `cpg analyze [dir]` | U6d | findings over the graph: import cycles, hubs, unresolved imports, size smells; text, `--format=json` or `sarif`; exit 3 above a threshold, that is when a finding is a warning or an error (ND-12, decision 157a) |
| `cpg impact [target]` | A7 (thin) | what the uncommitted changes since HEAD could break, or what uses one name, `file:line` or file: direct and further uses, what a removed declaration left broken, and every unlinked call that could be a use; text or `--format=json`; exit 0 whatever it finds |
| `cpg query "<cypher>"` | U5 | RO_QUERY against the store; rows on stdout, timing on stderr |
| `cpg status` | U10 | engine/consumer/coverage status |
| `cpg mcp` | U10 | stdio MCP server |

Exit codes: `0` ok · `1` operation failed · `2` usage error · `3` the graph does not pass (`verify`) or a finding passes its threshold (`analyze`). `run(argv, io) → Promise<number>`; `main.ts` is a shebang wrapper that sets `process.exitCode` and never calls `process.exit`, so the entire surface is testable in-process. Machine output on stdout, diagnostics on stderr, so `cpg query … --json | jq` works. Usage text is derived from the same flag table that parses, never hand-maintained (a lesson from the archived CLI).

## 11. The VS Code extension (`apps/vscode`)

The extension is `createEngine(config with consumers { vscode: true })` plus adapters: a `WebviewSink` that posts deltas into the panel, a `SourceOpener` that resolves a node id against the host's own merged snapshot and opens the range (`nameRange ?? range`), and optionally a `VsCodeDefinitionResolver` registered as an extra link in the resolver chain behind the same seam (never primary; capability parity with a headless link is enforced by the chain). Zero new engine code; the two-tier rule makes that a build failure rather than a promise. Webview views relocate between primary sidebar, panel and secondary sidebar; an editor-area surface is a separate `WebviewPanel` with a serializer (platform limit, AM-2). The webview announces `ready` last, the host merges every delta locally and posts only the delta, so a hidden-then-shown webview gets a correct snapshot.

## 12. FalkorDB (`store`)

- Modes in v1: **remote** (default dev endpoint 127.0.0.1:6382, a persistent compose instance named `cpg-dev`) and **docker** (run the pinned image on an OS-chosen port). Spawned mode is deferred (ND-2). The integration test harness is a separate compose project on 6381 named `cpg-test`, refused by the store opener as a safety interlock, with a provenance nonce so tests never write into a stranger's database.
- Write shape: **one Cypher statement per file**, `UNWIND $rows`, scope delete `MATCH (n:CPG {file:$file}) DELETE n` (never `DETACH DELETE`, which severs other files' inbound edges), a `WITH s, row` barrier between the two `MATCH`es of every edge query (a measured 700 ms → 1 ms planner trap), MERGE-on-key properties pruned of nulls before `SET`. CI asserts `statementCount === 1`.
- Reads use `GRAPH.RO_QUERY` (write clauses refused server-side; `GRAPH.QUERY` on a missing key silently creates it). `TIMEOUT <ms>` is a trailing command argument; `CYPHER timeout=` is accepted and silently inert. Defaults are 30000/60000 ms, not 1000. A timed-out write rolls back fully but overshoots ~1.7× wall, so client socket timeouts for writes are ≥ 2× `TIMEOUT`. Bootstrap creates only missing indexes (CREATE INDEX is not idempotent), creates `UNIQUE SYMBOL.fqn` with a supporting index, and read-compares `META_DATA.schema_version` (mismatch → rebuild).
- The label registry is sticky: deleting every node of a label leaves it in `db.labels()`; live conformance counts nodes, never trusts the label list. `db.indexes()` returns one merged row per label.

## 13. What is deliberately not in this architecture (v1)

A detached daemon or shim-to-engine IPC (MCP reads the store, ND-1). Spawned FalkorDB (ND-2). A DI container (three composition roots, hand-wired). Parsing unsaved buffers. Any MCP write tool. HTTP transport. Windows native store. Multi-root workspaces (compose N sessions later). Expression-tier nodes, CFG/PDG beyond sparse `REACHING_DEF`, taint. Layout algorithms beyond the seeded radial force layout.
