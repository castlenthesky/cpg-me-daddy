# apps/mcp: agent notes

Status: U10.1 part 1a (sprint 90): the `cpg-mcp` stdio bin with `graph_status`; part 1b.1 (sprint
90b): token-budget paging (`page.ts`), the per-payload declaration index (`graph-index.ts`) and
`find_symbol`. Contract C-MCP in `docs/outline/05-contracts.yaml`. Parts 1b.2, 1c and 2 add the rest.
Layout and rules: `docs/outline/03-architecture.md` §2. Root `AGENTS.md` applies.

- May import the MCP SDK (`@modelcontextprotocol/server`) and zod (input validation). Read-only: never
  writes to the graph.
- Reaches the engine only through `CpgEngine` (`@cpg/engine`) and the graph types in `@cpg/model`.
- `src/main.ts` is the one file that touches process, argv and stdio, and holds the one
  `process.exit` (the EOF deadline). Only the MCP transport writes stdout.
- A tool that answers in rows builds its whole answer in order and pages it with `pageOf`; a tool
  that reads declarations uses `indexOf(payload)`, never its own scan of the payload.
