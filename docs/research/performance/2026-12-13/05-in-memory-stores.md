# 05: Optimizing the in-memory stores

Part of [the 2026-12-13 performance research](README.md).

**Scope:** each in-memory store and index on its own terms: data structures, indexes, write and query paths, allocation churn. Whether the graph must be resident at all is [03](03-graph-residency.md).

**Method:**
- Inventory at `74cea92`.
- Benchmarks of the **real** MemoryStore and the **real** MCP tool code: bundled with bun, run on Node 26 for V8 heap numbers.
- Synthetic graphs at 10k, 100k and 1M nodes, built from C-STORE ops in the real shapes, with the label mix of the live graph (243k nodes, 402k edges, 62% CALL).
- Prototypes of each fix, compared with today's code for identical results.

**Bottom line:**
- **Replacing a file is already O(file).** It stays flat at 0.36-0.41 ms per 66-node file from 10k to 1M nodes, thanks to BMO-153.
- **The cost is in the readers.**
  - MCP clones the whole graph and rebuilds all its indexes every generation; the live server was at generation 1,228.
  - verify hashes the whole graph just to read one seq.
  - The IndexedGraph's own index structures take about half of the store's heap.

## Inventory

| store | file:line | shape / indexes | hot ops |
|---|---|---|---|
| IndexedGraph (the MemoryStore cell) | `packages/sink/src/indexed-graph.ts:185` | node slots in an `order` Set<HeldNode>; `first`/`later` Map by id; `byFile`, `entryIndex`, `under` (Map<string, Set>); `edges` Set<Slot>; `outs`/`ins` Map<id, Set<Slot>> | setNode, removeFileOwned, add/replaceEdge, outEdges/inEdges (each returns a fresh array) |
| Store half | `packages/sink/src/memory-graph-store.ts:130` | `codeTier` Map<file, {seq, rev}>, audit array | write; readAll (structuredClone, `:392`); readShared; fileStates; staleNodes (whole-graph scan, `:485`) |
| Sink half | `packages/sink/src/memory-store.ts:73` | the same cell | onDelta (clones the delta, `:123`); inspect (whole-graph digest, `:168`) |
| MCP per-payload indexes | `apps/mcp/src/graph-index.ts:144`, `calls.ts:92`, `path.ts:1713`, `imports.ts:65`, `packages.ts:31` | WeakMap<payload, index>: declarations array, files Map, call list, symbolByFqn; path out/in Map<string, Ed[]> | rebuilt from scratch each generation |
| MCP graph cache | `apps/mcp/src/graph-source.ts:197` | one `engine.inspect()` result (= `readAll()`, a deep clone) per generation | |
| Resolve lookup | `packages/resolve/src/lookup.ts:80`; `engine/src/resolve-pass.ts:375, 395` | rebuilt from every held file on each save; `lookupFile` turns each HeldFile back into a full extraction | |
| Inspector page | `apps/inspector/src/edge-store.ts:34`, `buffer-store.ts` | Map<edgeKey, edge> | O(all edges) scan on any delta that removes nodes |

**No unbounded caches.** The indexes are WeakMaps keyed by payload, and only one generation is cached, so an LRU is not warranted.

**No in-memory Cypher evaluator.** `query_cypher` refuses the memory store (`engine.ts:1483`), so the 2-hop query below was measured as an adjacency traversal.

## Top inefficiencies

1. **MCP deep-clones the whole graph each generation** (`engine.ts:1472` → `memory-graph-store.ts:392` → `graph-source.ts:203`). At 1M nodes that is 1.7 s and +853 MB.
2. **verify's `asOfSeq` calls `memory.inspect()`** (`engine.ts:521`), which digests the whole graph and builds an array of every node id: 4.7 s at 1M, 0.49 s at 100k. *Verified by hand.*
3. **MCP rebuilds `indexOf`, `callIndexOf` and `pathIndexOf` every generation:** 0.6 s, 0.33 s and about 1.5 s at 1M. `path.ts:1742` builds a concatenated `type\0src\0dst` string for every edge just to de-duplicate.
4. **Linear scans per query:**
   - `callerRows` walks every call and follows aliases per edge (`callers.ts:120`);
   - `find_symbol` lowercases every declaration name on every query (`symbols.ts:59`);
   - `moduleOfFile` scans every node (`path.ts:1784`).
5. **IndexedGraph overhead.** A Set per node for out-edges and in-edges, plus a Slot object per edge, comes to 497 MB at 1M, about 505 B per node. The `[...out, ...in]` spreads at `indexed-graph.ts:277` add allocation churn.
6. **`pruneAndClone` calls `structuredClone` on every property value, primitives included** (`file-writes.ts:105`). That is about 250 ns each, roughly 600 per file write.
7. **The resolve pass rebuilds the whole-workspace lookup on each save** (`resolve-pass.ts:395`). Not benchmarked here; [01](01-measurement.md) measured the whole pass at 89.5% of save CPU.

## Benchmarks

Real MemoryStore and MCP code, median ms. A bold figure is the prototyped fix.

| metric | 10k | 100k | 1M |
|---|---|---|---|
| Store heap (B/node, edges included) | 1106 | 1075 | 1061 (1045 MB) |
| replace-file / delete + re-add | 0.36 / 0.50 | 0.42 / 0.53 | 0.39 / 0.51 |
| readAll (clone) vs readShared | 13.6 vs 0.4 | 151 vs 4.7 | 1692 vs 56 |
| MCP first query after a write: clone → **shared** | 29 → **12** | 346 → **141** | 4799 → **2635** |
| verify asOfSeq (through inspect) | n/a | 489 | 4672 |
| Warm callers_of: scan → **reverse index** | 0.19 → **~0** | 1.3 → **~0** | 23 → **~0** (built once: 51 ms) |
| Warm find_symbol: today → **names lowercased once** | 0.055 → **0.022** | 0.64 → **0.23** | 10.6 → **6.2** |
| moduleOfFile: scan → **Map** | 0.045 → 0 | 0.10 → 0 | 1.9 → 0 |
| Graph index: IndexedGraph + edge objects → **compact** (integer ids, columnar Int32 edges, adjacency in edge order, tombstones + compaction) | 7 MB | 61 → **15 MB** | 600 → **129 MB** |
| Raw replace (graph operations only): IndexedGraph → compact | 0.050 → 0.015 | 0.091 → 0.023 | 0.159 → 0.066 |
| 2-hop callers-of-callers: IndexedGraph → compact | 0.004 → 0.006 | 0.010 → 0.017 | 0.065 → 0.096 |
| structuredClone per property value → skip it for primitives | | | ~250 → ~70 ns |

Every prototype returned exactly the same results as today's code: callers, find_symbol, moduleOfFile and 2-hop. The compact graph does not yet model repeated-id copies.

## Ranked changes

| # | change | gain | effort | correctness risk |
|---|---|---|---|---|
| 1 | **MCP reads through `readShared`, not `readAll`** (a shared variant of `engine.inspect` for memory sessions) | about −850 MB and −1.7 s per generation at 1M; about −200 MB and −0.4 s at repo scale | S | low: the store only replaces node and edge objects, never mutates them, so a snapshot stays fixed. Add a test that deep-freezes the payload |
| 2 | **`asOfSeq` reads `cell.get().seq` directly** | −4.7 s per verify at 1M | S | near zero |
| 3 | **Index-side query fixes:** the reverse call index inside `callIndexOf`; a file→MODULE Map in `pathIndexOf`; lowercased names stored in GraphIndex | callers_of from 23-38 ms to under 0.1 ms; find_symbol about 2× faster; a file endpoint from 12 ms to under 1 ms | S | low |
| 4 | **Skip `structuredClone` for string, number, boolean and bigint in `pruneAndClone`** | about 30% less replace-file CPU (estimated) | S | low, as long as symbols and objects still go through `structuredClone`, so INV-20's DataCloneError still fires |
| 5 | **Patch the MCP indexes per file from deltas** instead of rebuilding them each generation | removes the remaining 2.6 s cold cost at 1M | M/L | medium: cross-file fqn, alias and stale data must be joined again |
| 6 | **Compact IndexedGraph** (interned ids, columnar edges, adjacency in edge order, compaction) | about −470 MB at 1M (about 45% of the store); raw writes 2.4× faster | L | medium: `payload()` order, repeated-id copies, and `readShared` building GraphEdge objects on read. A cheaper middle step, arrays with lazy delete instead of the per-node Sets, is not measured |
| 7 | **An incremental resolve lookup across saves** | not measured here; see [01](01-measurement.md) for the size of the prize | M/L | medium-high |
| 8 | **Inspector edge-store indexed by endpoint** | removes the O(all edges) scan per removing delta | S | low |

All changes keep the C-STORE invariants: replace-file stays atomic, `@cpg/model` gains no dependency, and query results stay identical.
