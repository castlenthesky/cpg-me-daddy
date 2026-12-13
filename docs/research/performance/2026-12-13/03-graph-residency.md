# 03: Graph residency: how many copies, how big, and alternatives

Part of [the 2026-12-13 performance research](README.md).

**Question:** "Do we need the ENTIRE graph in memory?"

**Short answer:** no. Only the renderer needs the whole graph, and it needs only ids, types and edges. Today we keep 3 to 6 full object copies per process group, at about 1.3 KB per node each.

**Method:**
- Read `packages/model`, `sink`, `store`, `engine`, `apps/mcp` and `apps/inspector` at `74cea92`.
- Benchmarked graph representations with `node --expose-gc` on a synthetic graph built from the real shapes and this repo's real size and label/edge mix: 242,929 nodes, 401,707 edges, 62% CALL.
- The benchmarks used the existing `packages/sink/dist` and `packages/model/dist` builds, read-only.

## Residency map

**Engine process** (the CLI, MCP, or the VS Code engine worker).
- **MemoryStore is always on, even with FalkorDB** (`packages/engine/src/engine.ts:493`). It holds an `IndexedGraph` (`packages/sink/src/indexed-graph.ts:185-200`):
  - plain `GraphNode` and `GraphEdge` objects wrapped in slot objects;
  - `first`/`later` Maps;
  - `byFile`/`entryIndex`/`under` Map-of-Sets;
  - an edge `Set`;
  - `outs`/`ins` as `Map<string id, Set<Slot>>`.
- **`readAll()` deep-copies the whole graph with `structuredClone`** (`memory-graph-store.ts:389-392`). `index()` takes one such copy (`engine.ts:1142`), and so does every `inspect` (`engine.ts:1464-1472`).
- **Watch state** (`watch.ts:1140-1152`):
  - `HeldFile` compact forms: symbols, refSites, CALLS, lookup nodes (`held-files.ts:166-200`);
  - a `ResolveBatch` per file, the `ReadIndex`, and the config, pyproject and ambient texts;
  - `heldCode`, id lists per file that duplicate the store's own `fileOwnedIds`.
- The watch reads per-file slices back from the memory store (`watch.ts:1181`). That makes the MemoryStore load-bearing for the engine, not just a convenience.

**MCP (`apps/mcp`).**
- It runs its own engine and MemoryStore, plus a full `inspect()` clone cached per generation (`graph-source.ts:143, 203`). The live server observed was at generation 1,228, so the clone is rebuilt after every save.
- It builds whole-graph WeakMap indexes on that clone: `graph-index.ts:126`, `calls.ts:78`, `path.ts:1704`, `imports.ts:65`, `packages.ts:31`, `findings.ts:131`.
- **In FalkorDB mode it does a full `readAll` per tool call** (`graph-source.ts:200`).

**VS Code.**
- The engine worker holds the MemoryStore.
- The extension host holds `currentPayload`, a separate copy after IPC (`apps/vscode/src/graph-host.ts:95`).
- The webview holds its own payload plus render buffers.

**Inspector.**
- `host.ts:101` holds one payload, and the page holds another (`graph-app.ts:73`).
- Each applies `applyGraphDelta`, which rebuilds the full node array and an id Map on every delta (`packages/model/src/delta.ts`). That measured **46 ms per delta, per holder**.

**FalkorDB** is a further copy, out of process.

With the MCP server and VS Code both open on one workspace, that is at least 5 copies in JS: two engines' stores, the MCP clone, the extension host, and the webview. FalkorDB comes on top.

## Measurements

"B/node" includes each node's share of the edges (1.65 per node).

| representation | MB | B/node |
|---|---|---|
| Plain `GraphPayload` objects (today's shape) | 284 | 1,169 |
| + `IndexedGraph` overhead (= MemoryStore) | +33 → 317 | ~1,305 |
| `structuredClone` copy (`readAll`); takes 500 ms | +255 | 1,051 |
| JSON wire form | 168 | 693 |
| Same objects, strings interned | 101 | 417 (2.8× smaller) |
| Columnar typed arrays + CSR + string table + id→int map | 69 | 284 (4.6×) |
| Columnar, integer ids only, no id strings kept | 31 | 126 (9×) |
| SQLite via `node:sqlite` (built in, no npm dependency) | 98 on disk; ~4 heap + 16 page cache | 402 on disk |

**SQLite speeds:** load 1.6 s; an in-edge lookup 2.7 µs; a file slice 29 µs.

**Why the object form is fat.** Each node carries:
- a string id of about 70 characters, copied again into each of its edges' `source`/`target` after any clone or IPC;
- a 64-hex `revision_id` and the `file` path, repeated on every node of a file;
- `range` as a string;
- an open `data` object.

**State kept only for convenience:**
- about 150k IN_SCOPE edges, one per CALL, which could be a column on CALL;
- the `heldCode` id lists;
- MCP's deep clone. `readShared()` already exists for read-only callers.

## Who needs what

**Needs the whole graph:**
- The renderer, but only ids, type and edges, not the data bags.
- The analyze rules (centrality, community, flow), but only projections: MODULE/METHOD/CALL nodes and CALLS/IMPORTS/CFG edges.
- verify's whole-store checks.

**Point or slice queries are enough:**
- The MCP tools other than `path_between`: `callers_of`, `imports`, `file_outline`, `symbol_details`, `find_symbol`. `path_between` needs a traversal over adjacency queries.
- The engine's watch path: `readFile` slices, `fileOwnedIds`, `inDegree` for the SYMBOL sweep, and file states.

**Must stay hot:** only the resolution index (`HeldFile`, batches, recorded reads).

## Ranked recommendation

| # | change | RAM gain | effort | accuracy risk |
|---|---|---|---|---|
| 1 | **Stop the copies.** MCP uses `readShared()` instead of the clone; the extension host keeps no full payload, and `reveal` asks the engine for the location; the webview gets a skinny payload (id, type, edges); replace the O(N) `applyGraphDelta` with an incremental apply | about −40-60% for MCP and VS Code | S | none |
| 2 | **Intern strings inside MemoryStore** (ids, file, `revision_id`; edge endpoints share the node's id string) | 2.8× per copy | S-M | low: `payload()` and the digest are unchanged, and `memory-store.differential.test.ts` guards it |
| 3 | **Columnar storage, integer ids and CSR inside `@cpg/sink`**, with `@cpg/model` untouched and `payload()` building objects on demand | 4.6-9× | M-L | medium: analyze and verify need an integer-based projection API, or they pay the cost of building objects |
| 4 | **Embedded SQLite as the single store** (`node:sqlite` / `bun:sqlite` in `@cpg/store`, no npm dependency), with only the resolution index hot | graph about 20 MB resident plus the held state | L | medium: needs a third C-STORE implementation (merge-on-key, the sweep fixpoint, seq); the FalkorStore contract tests carry over. Also removes the Docker requirement |
| 5 | **FalkorDB as the single source, MemoryStore optional** | | | Only after step 4's query interface exists. Today MCP in FalkorDB mode pulls the whole graph per call and the watch depends on memory-store slices, so dropping MemoryStore now would make things worse |

**Other embedded stores considered:**
- **Kùzu** would keep Cypher. The agent's recollection is that its upstream was archived in late 2025; this was not checked, so confirm before relying on it.
- **DuckDB** suits analyze but brings a native npm dependency.

All of this respects the rule that `@cpg/model` has zero runtime dependencies: every change lives in `sink`, `store` or `apps`.

## Caveats

- These are synthetic per-node numbers. Real METHOD and TYPE_DECL nodes carry more properties, so they are a floor.
- The engine's held state (`HeldFile`, `ResolveBatch`, recorded reads) was not measured and has no figure here.
