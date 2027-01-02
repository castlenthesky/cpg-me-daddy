# packages/store: agent notes

Status: the C-STORE types, StoreError and `toWriteOp` (U6a.3-1, controller decision 97). The FalkorDB tier
(`src/falkor/`: the Cypher planner, bootstrap, the error mapping, FalkorStore, `openCpgStore`, cpg's FalkorDB config)
is the U5 skeleton: each stub is labelled REAL / PASSTHROUGH / SEAT; see `docs/outline/07-milestones.yaml` U5.
Layout and rules: `docs/outline/03-architecture.md` §2 and §12. Root `AGENTS.md` applies.

- No host SDK. No env reads: cpg's store settings arrive as a `CpgStoreConfig`.
- `src/falkor/` talks to FalkorDB only through `FalkorGraphClient` (`src/falkor/types.ts`); only `open.ts` (and the
  config) import `@cpg/falkordb-service`.
- No statement contains DETACH DELETE; `planScopeDelete` is the only DELETE emitter; values reach Cypher only as
  parameters. The INV-25 orphan sweep is its `orphan-symbols` scope, which replace-file and delete-file compose into
  their one statement (controller decision 176). Since BMO-158 (controller decision 196) it runs in linear time with
  one transient unlabeled anchor node and `algo.BFS` inside the statement; the statement returns the scaffold counts
  (`sweepScaffoldNodes`, `sweepScaffoldEdges`) and FalkorStore nets them out of the receipt and the audit.
  merge-filesystem's removals are its `entries` scope (controller decision 178): FILE and DIRECTORY entries only,
  audited one entry per removal path from the rows the statement returns. A new statement shape gets a
  `GRAPH.EXPLAIN` on cpg-test first.
- Issue 113: `_touched` is as long as the old file's symbol list, and FalkorDB copies it into every row that carries
  it, so a statement keeps it on the guard's one row: the delete and each row clause run in a CALL that imports only
  `f` (`perRow` in `cypher.ts`). A list that grows with the file never rides a clause that yields a row per node or edge.
  A pattern names one edge type or none, never several: FalkorDB looks for each named type at every edge. So the
  unchanged compare takes all resolve edges at once, and type by type above 1,000 edges (`resolveEdgesHeld`).
- Schema version 15 (ND-17): `_touched` is the pair [SYMBOL fqns, PACKAGE purls]; the `orphan-symbols` scope first
  deletes each candidate PACKAGE with `indegree = 0` (its result `_P` carried through the SYMBOL sweep's barriers, returned
  as `removedPackageIds`), and the revision-unchanged op side keys each edge with its type's identity properties.
- `FalkorStore.readAll` (controller decision 198a) is the whole graph in MemoryStore's shape, read by windows of
  `readPageSize` internal node ids, in the order rule nodes (id, type), edges (source, type, target); a row it
  cannot place is SCHEMA_INVALID, never dropped. Its doc in `src/falkor/types.ts` is the contract.
- Issue 114: no statement names a label's key by hand. CPG_SCHEMA declares it; a read that reaches a node of any
  label returns every property of `KEY_PROPS` (`key-props.ts`), as `EDGE_RETURN` does for readAll and readFile.
  `test/support/schema-round-trip.ts` writes and reads back every edge type between every pair of labels the
  schema allows, on both stores.
- BMO-203 (C-STORE INV-31, controller decisions 353, 353a): FalkorDB cuts every reply at its RESULTSET_SIZE and
  says nothing (the image default is 10000; cpg's compose files run with none, so the harness never sees it).
  `src/falkor/reply-cap.ts` holds the rules: open() reads the cap (0, 1 or unreadable: refused, the store stays
  closed); every whole-set read answers ONE collected row per UNION ALL branch (`RETURN collect(...) AS rows`),
  checked by `collectedRows`; read(cypher) re-reads the cap and refuses an answer at it (CAPACITY); readAll
  compares what it read with `CALL db.meta.stats()` read before and after (BACKEND naming the label or type). A
  new whole-set read is collected too, never a row per result. cpg never changes a server's RESULTSET_SIZE.
- FalkorStore is the GraphStore half only: its GraphSink half is `packages/engine/src/falkor-sink.ts`, because
  `@cpg/sink` depends on this package (a sink import here would be a cycle).
- `test/support/` holds the FalkorDB integration harness (refuses any instance but the harness on the port
  `CPG_TEST_FALKORDB_PORT` picks: 6381 unset, or 6383, 6384, 6385, one per lane; any other value fails every suite
  at import) and the shared contract suites. Never connect to 6379.
  `test/support/small-cap-falkordb.ts` starts a private FalkorDB with RESULTSET_SIZE 50 (OS-chosen 127.0.0.1 port,
  `--memory 1g`, removed on every exit path) for `reply-cap.integration.test.ts`, which runs the store's contract
  suite there; it runs when the harness is up or `CPG_TEST_FALKORDB_REQUIRED=1`, and needs docker.
- BMO-186 (C-STORE INV-30): a replace-file's `build` is a non-empty string, refused at plan time otherwise
  (WRITE_SHAPE_VIOLATION); the FILE SET writes `f.extract_build = $build`, and REPLACE_OUTCOME needs
  `f.extract_build = $build` for revision-unchanged (a FILE with none never matches: null is never equal).
  `extract_build` is code-owned: pruned from the FILE row like `status`, never nulled by an error op.
