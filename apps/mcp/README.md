# mcp server

The MCP stdio server: up to 12 read-only tools that let agents query the graph in the store
(contract C-MCP in `docs/outline/05-contracts.yaml`).

```sh
bun run build                          # builds apps/mcp/dist with everything else
node apps/mcp/dist/main.js --workspace <dir> [--config <file>]
```

`--workspace` is required: a host's working directory is rarely the workspace. The store is the one
the workspace's `cpg.config.yaml` names (`consumers.store`): memory indexes the workspace and keeps
watching it; falkor opens a read-only session on an index `cpg index` wrote. The server reads only
that workspace and its config, and sends nothing off the machine.

Tools so far (U10.1 part 1a): `graph_status`. Every result is one JSON envelope with `status`,
`partial`, `stale_nodes`, `truncated` and `cursor`.

## Connect Claude Code

```sh
claude mcp add cpg -- node <checkout>/apps/mcp/dist/main.js --workspace <workspace>
```

or, in a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "cpg": {
      "command": "node",
      "args": ["<checkout>/apps/mcp/dist/main.js", "--workspace", "<workspace>"]
    }
  }
}
```

Then ask: "what is the state of the cpg graph?"
