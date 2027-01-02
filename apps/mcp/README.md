# mcp server

The MCP stdio server: up to 12 read-only tools that let agents query the graph in the store
(contract C-MCP in `docs/outline/05-contracts.yaml`).

```sh
bun install --frozen-lockfile
bun run build:native --if-missing      # the Rust parser addon the code tier needs
bunx tsc -b                            # builds apps/mcp/dist with everything else
node apps/mcp/dist/main.js --workspace <dir> [--config <file>]
```

Build the parser addon first. Without it no code file is parsed: the engine marks each one an error
FILE (status `error`, with an `error_reason` that names the remedy), and the graph holds no code for
it. `graph_status` lists those files (`error_files`) and counts every code file that is not ready
(`not_ready_files`), `unparsed_files` among them: code files no parse ever reached. It also lists the
stale files (`stale_files`): files whose code the graph holds but has not recomputed since a save
they depend on, or whose resolve pass failed, each with `stale_reason`: the files whose saves left it
so, or the failure.

`--workspace` is required: a host's working directory is rarely the workspace. The store is the one
the workspace's `cpg.config.yaml` names (`consumers.store`): memory indexes the workspace and keeps
watching it; falkor opens a read-only session on an index `cpg index` wrote. The server reads only
that workspace, its config and the files a tool names inside it (never through a link), and sends
nothing off the machine.

Tools so far (U10.1 parts 1a, 1b.1, 1b.2, 1c, 2a and 2b):

- `graph_status`: the graph's state, store, engine and counts, and the files whose code failed to
  index, with why (`error_files`: the first 20 by path and the total), and the stale files, with
  which saves (`stale_files`, the same way). `counts.unlinked_calls` says how many calls have no CALLS
  edge, by reason. Call it first.
- `find_symbol`: declarations by name (exact, ignoring case, prefix, substring) or exact fqn, with
  kind, exported_only and path filters. A name the graph does not declare gives no rows.
- `symbol_details`: one declaration (named by its id or exact fqn, through re-exports) with every
  property the graph holds for it, the declaration it sits in, its parameters in order and its
  members (paged), and its file's freshness and status. When that file is out of date or not ready,
  every node of the answer is stale and the answer is partial.
- `file_outline`: one file's declarations in nesting order, each with its parent and depth, and
  whether the graph holds the bytes now on disk (`freshness`). For a file whose status is not ready
  (an error FILE says why in `error_reason`) the answer is partial, rows or none.
- `list_files`: the files the graph holds, by path, each with its language, status, `error_reason`,
  `stale_reason`, version and line count, filtered by path, language or status (`unparsed` and `not_ready` among
  them). It reads every failed file, past `graph_status`'s first 20.
- `imports`: one file's import statements in source order, each site (one per bound name) with the
  name it binds, the name it imports (`whole_module` for `import os`) and the graph's answer: the
  status, reason and module file the resolver found for a name with no target, or the target
  declaration. A statement with several resolved targets (`from m import a, b`) lists them in `edges`
  and gives its sites `target_paired: false`: the graph does not record which target is which
  site's, and that never means the site is unresolved.
- `importers`: every import statement in the graph whose resolved target is a declaration in a file,
  and every import site whose module the resolver found to be that file (`import pkg.mod`, or
  `from mod import missing`). Ambiguous answers are listed apart (`ambiguous`), never counted;
  `damaged` names statements whose stored sites cannot be read.
- `wait_for_ready`: after editing files, waits until the graph holds what they contain now, or until
  `timeout_ms`; it says how each file stands.
- `callers_of`: the call sites the graph resolves to a declaration (named by its id or exact fqn,
  through re-exports), each with the declaration it sits in. After them come the calls of the same
  name the resolver could not answer, marked `attributed: false` with the reason: they are not
  callers the graph knows, and are listed so that what the answer may miss is visible.
- `callees_of`: every call a function, method or module body makes, in source order, with the graph's
  answer: the declarations a resolved or ambiguous call reaches, the external fqn of an external call
  (a builtin, say), or why an unresolved call has no callee.
- `query_cypher` (listed last): one read-only Cypher query on the FalkorDB graph, for the questions
  the other tools do not ask. It needs the falkor store (`consumers.store: falkor`); with the memory
  store it refuses and says how to configure falkor. FalkorDB itself refuses writes. Pass values as
  `params`, never pasted into the query. Nodes come back with the ids the other tools use; an edge
  names its endpoints only when they are in the result too. Every answer says how far the graph can
  be trusted (`trust`: the not-ready, stale and error code files, counted before and after the
  query, and the graph's write counter, `write_seq` with `created_at`, read around those), and is
  partial when any of those is above zero, any write landed meanwhile, or the graph has no counter
  to show that none did. No `CALLS` or `REFERENCES` edge does not mean no call or use: when the query
  may read those edges, `trust.unlinked_calls` counts the calls that have none, by reason, and gives a
  query that lists them by name; it does not make the answer partial. `columns` are the query's own, in its order, also when no row comes back.
  Rows past the token budget are cut with no cursor: page with `ORDER BY` and `SKIP` / `LIMIT`.
- `path_between` (the twelfth): the shortest paths from one node to another (a declaration id, an
  exact fqn, or a statement node id), over the layers you choose: `calls` (the default), `imports`,
  `inherits`, `cfg`, `cdg` and `dfg` (REACHING_DEF). Each step is an edge the graph holds, with its
  type, its endpoints and their files and ranges; a step that enters another function says so
  (`crossing`). An ambiguous call steps to each target it may reach, and its path is marked uncertain. What the
  search could not follow (a call with no edge, a function with no statement layers, the depth limit)
  is counted in `frontier`, and then "no path" reads "no path among the edges the graph holds". The
  statement layers are Python only, and `dfg` is statement-level in a Python function with a
  statement tier and sparse elsewhere (TypeScript, nested functions, module and class bodies): the
  answer's `notes` say so. A node at the depth limit counts only when it could still step to a node
  the search has not seen. Works on both stores.

  Without `to`, `path_between` answers impact: by default backward over `calls` and `imports`,
  everything that depends on `from` (its callers, importers, the module or function that declares
  it, subclasses, the statements its definitions reach); `direction: forward` asks what `from`
  depends on. It follows dependencies only, so it never names a sibling that merely shares a module,
  and refuses `cfg` (execution order is not dependence). Each row has its `distance`, the first step
  it came by (`via`) and `certain` (false when only an ambiguous call reaches it). `complete` is true
  only when the frontier is empty and the graph is ready with no stale code reached; otherwise the
  verdict says the rows are a lower bound. Backward, the frontier also counts calls and import sites
  the resolver has not linked that could depend on the answer. Rows are paged with `limit` (default
  50, at most 200) and `cursor`.

One resource, `cpg://schema`: the graph schema (node labels, edge types, their properties, indexes
and constraints) as JSON, readable before the store attaches.

A file is `fresh` only when the graph's FILE revision is the sha256 of the bytes on disk now. The
other answers are `changed` (the graph is behind), `not-indexed`, `deleted` (gone from disk, still in
the graph), `absent` (in neither) and `unreadable` (a link, a directory, or a read error: nothing is
claimed).

Every result is one JSON envelope with `status`, `partial`, `stale_nodes`, `truncated` and `cursor`.
When the graph holds code files that are not ready, `find_symbol`, `imports`, `importers`,
`callers_of` and `callees_of` may miss what those files hold: their answer is partial and carries `not_ready`, the count of such
files and a pointer to `graph_status`, which lists them. So does `symbol_details` when it finds no
declaration for its target.
An answer in rows is paged: at most `limit` rows and about 8,000 tokens a page. To continue, pass
the `cursor` back with the same arguments; if the graph changed in between, the cursor is refused
(`cursor-stale`) rather than continued on a different answer.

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

Then ask: "what is the state of the cpg graph?", "where is `<name>` declared?", or "outline
`<file>`"
