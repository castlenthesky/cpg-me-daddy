# apps/mcp: agent notes

Status: U10.1 part 1a (sprint 90): the `cpg-mcp` stdio bin with `graph_status`; part 1b.1 (sprint
90b): token-budget paging (`page.ts`), the per-payload declaration index (`graph-index.ts`) and
`find_symbol`; part 1b.2 (sprint 90c): disk freshness (`paths.ts`), `file_outline`, `wait_for_ready`
and graph_status's `unparsed_files`; part 1c (sprint 90d): the call index (`calls.ts`), `callers_of`
and `callees_of` (`callers.ts`) and the `cpg://schema` resource (`schema.ts`); sprint 90e: error
FILEs and code FILEs that are not ready (graph_status's `error_files` and `not_ready_files`,
file_outline's `error_reason`, the envelope's `not_ready`). Contract C-MCP in
`docs/outline/05-contracts.yaml`. Part 2 adds the rest.
Layout and rules: `docs/outline/03-architecture.md` §2. Root `AGENTS.md` applies.

- May import the MCP SDK (`@modelcontextprotocol/server`) and zod (input validation). Read-only: never
  writes to the graph.
- Reaches the engine only through `CpgEngine` (`@cpg/engine`) and the graph types in `@cpg/model`.
- `src/main.ts` is the one file that touches process, argv and stdio, and holds the one
  `process.exit` (the EOF deadline). Only the MCP transport writes stdout.
- A tool that answers in rows builds its whole answer in order and pages it with `pageOf`; a tool
  that reads declarations uses `indexOf(payload)`, never its own scan of the payload.
- A tool that reads calls uses `callIndexOf(payload)`. A call is a caller or a callee only through a
  CALLS edge, never by its name; a call with no CALLS edge is shown with its resolution status and
  reason, and re-exports are read through `followAliases` alone.
- Whether a FILE is a code FILE that is not ready is `fileNotReady` alone. A tool that reads across
  the whole graph passes `indexOf(payload).notReadyFiles` to its envelope, so its answer is partial
  and says why; it never lists those files' paths.
- A tool that names a file takes it through `workspacePathOf` (null is `invalid-path`) and reads the
  disk only through `readDisk`, which follows no link and reads nothing outside the root.
- `graph-source.ts` belongs to two lanes at once (decision 256): lane C does not change it.
