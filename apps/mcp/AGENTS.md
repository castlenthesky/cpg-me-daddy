# apps/mcp: agent notes

Status: U10.1 part 1a (sprint 90): the `cpg-mcp` stdio bin with `graph_status`; part 1b.1 (sprint
90b): token-budget paging (`page.ts`), the per-payload declaration index (`indexOf`, now @cpg/engine's `src/reach/`) and
`find_symbol`; part 1b.2 (sprint 90c): disk freshness (`paths.ts`), `file_outline`, `wait_for_ready`
and graph_status's `unparsed_files`; part 1c (sprint 90d): the call index (`callIndexOf`, now @cpg/engine's `src/reach/`), `callers_of`
and `callees_of` (`callers.ts`) and the `cpg://schema` resource (`schema.ts`); sprint 90e: error
FILEs and code FILEs that are not ready (graph_status's `error_files` and `not_ready_files`,
file_outline's `error_reason`, the envelope's `not_ready`); part 2a (sprint 90g): `symbol_details`
(`symbol-details.ts`), `list_files` (`list-files.ts`) and readDisk's workspace-path refusal; part 2b
(sprint 90h): `imports` (`imports.ts`), `importers` (`importers.ts`), graph_status's `stale_files`,
every FILE's `stale_reason`, and the watch's `cascadeBudgetMs`; part 2c (sprint 90j): `query_cypher`
(`cypher.ts`), read-only Cypher through `GraphSource.query` and `CpgEngine.read`; part 2d (sprint
90k): `path_between` (`path.ts`), the twelfth tool, a breadth-first search over the payload by layer.
Contract C-MCP in `docs/outline/05-contracts.yaml`. Part 2 adds impact_of_change as its reach mode.
Sprint 93c (U11.6.1's MCP part, controller decision 304): path_between's `at` (a file line stands for
`from`), each dfg step's `variables`, no-statement-tier under dfg, and graph_status's `findings`
(`findings.ts`: `cpg analyze`'s findings on `GraphSource.analyzeConfig()`); still twelve tools.
I2 (BMO-218, folding BMO-207): path_between's impact view (declarations by file and hops), file targets, and `at` with declaration-level layers.
Layout and rules: `docs/outline/03-architecture.md` §2. Root `AGENTS.md` applies.

- May import the MCP SDK (`@modelcontextprotocol/server`) and zod (input validation). Read-only: never
  writes to the graph.
- Reaches the engine only through `CpgEngine` (`@cpg/engine`) and the graph types in `@cpg/model`.
- `src/main.ts` is the one file that touches process, argv and stdio, and holds the one
  `process.exit` (the EOF deadline). Only the MCP transport writes stdout.
- A tool that answers in rows builds its whole answer in order and pages it with `pageOf`; a tool
  that reads declarations uses `indexOf(payload)`, never its own scan of the payload.
- An import site is entry k of its IMPORT's `bound_names`, `bound_imports` and resolution carrier,
  never a position in `imported_names` or a name match. An IMPORTS edge belongs to the IMPORT, not a
  site: pair a site with an edge only when the IMPORT has exactly one (decision 273), and never read
  lists that break C-EXTRACT I26 or C-RESOLVE INV-28 by position.
- A tool that reads calls uses `callIndexOf(payload)`. A call is a caller or a callee only through a
  CALLS edge, never by its name; a call with no CALLS edge is shown with its resolution status and
  reason, and re-exports are read through `followAliases` alone.
- Whether a FILE is a code FILE that is not ready is `fileNotReady` alone. A tool that reads across
  the whole graph passes `indexOf(payload).notReadyFiles` to its envelope, so its answer is partial
  and says why; it never lists those files' paths.
- A tool that names a file takes it through `workspacePathOf` (null is `invalid-path`) and reads the
  disk only through `readDisk`, which follows no link and reads nothing outside the root: a path
  that is not already a workspace path, such as one the graph holds, is `unreadable` there.
- A tool whose whole answer lives in one file (file_outline, symbol_details with a declaration) is
  judged by that file alone: not fresh, or its FILE not ready, makes every node of the answer stale.
  A tool that lists FILE nodes (graph_status, list_files) misses none, so it adds no `not_ready`.
- `graph-source.ts` belongs to two lanes at once (decision 256): lane C does not change it unless a
  brief names the change (sprint 90h's brief: the watch's `cascadeBudgetMs`, one line; sprint 90j's:
  `GraphSource.query`, engine.read on the held session, for query_cypher; sprint 93c's, decision 304:
  `GraphSource.analyzeConfig`, the loaded config's analyze).
- Findings come only from `analyze` of `@cpg/engine` on the payload and `analyzeConfig()`, so they
  are `cpg analyze`'s for the same config; the MCP never filters or rewrites a finding but by rule and
  path.
- A flow answer at a line never answers for an enclosing statement: a line in code with no statement
  tier is no-statement-tier, and a line no statement starts is invalid-arguments (path.ts A2 to A4); with calls, imports or inherits only, at stands for its enclosing declaration and names it (located.used).
- query_cypher never reaches FalkorDB but through `GraphSource.query` (no driver, no store import in
  `src/**` outside tests). `cypher.integration.test.ts` runs it on the cpg-test harness
  (`CPG_TEST_FALKORDB_PORT`, lane C's 6385); `@cpg/store` is a devDependency for that test alone.
- The calls with no CALLS edge (issue 127, I-37) are counted in `unlinked.ts` alone, for query_cypher (a read on
  FalkorDB) and graph_status (the payload). Its `readsCallEdges` may say too much, never too little: an edge form
  FalkorDB learns to take (a type from a param, say) needs a sign there. They never make an answer partial.
- Packages (schema version 15, ND-17, U8a) are read only through `packageIndexOf(payload)` (`packages.ts`): each
  PACKAGE's view `{ purl, name, ecosystem, first_party }` and each IMPORT's IMPORTS_PACKAGE targets. `imports` rows
  carry `packages`; `importers` takes a purl (`path` starting `pkg:`, never refused as a path) and answers
  `via: 'package'` rows with the package's view.
- U8b: path_between's imports layer walks IMPORTS_PACKAGE (IMPORT to PACKAGE, an import for the impact view's via), so
  `from` a purl reaches a package's importers and their dependents. graph_status's `packages` is `packageStatusOf`:
  first-party packages with root and importer counts, the external count, and package-to-package coupling (an
  import's own package is the nearest MANIFEST of the target's ecosystem's first declared package).
