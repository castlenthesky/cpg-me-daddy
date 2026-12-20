# 04: Delivery, an event bus, and incremental computation

Part of [the 2026-12-13 performance research](README.md).

**Question:** "Should we be streaming changes to an event bus that the consumers pick up from, instead of holding the entire graph in memory?"

**Method:** static reading of `packages/sink`, `packages/watch`, `packages/engine` and each consumer at `74cea92`, against `03-architecture.md`, `05-contracts.yaml` (C-SINK, C-WATCH, C-STORE) and `02-decisions.yaml`.

## How delivery works today

**The planned delivery driver was never built.** `createSinkDelivery` (`confirmedSeq`, `renderedSeq`, retry, backoff) is still a SEAT (`packages/sink/src/contract.ts:3-4`, `packages/sink/src/index.ts:2`). No code outside the contract calls it.

**Writes go to each store in turn.** `writeAll` writes one `WriteOp` to memory, then FalkorDB, then the host sinks, awaiting each before the next (`packages/engine/src/engine.ts:618-660`; the comment says "Sequential by design… never Promise.all").

**Consumers get deltas through a callback, not a sink.** `runWatch` sends `WatchEvent`s to `onEvent`. Each `batch` event carries `deltas[]` and a per-watch `graphSeq` (`packages/engine/src/watch.ts:943-961, 2013-2089`).

**A save sends whole files, not diffs.** `toCodeDelta` removes every id the file held and re-adds every row it has, statement tier included (`watch.ts:659-735`). A one-character edit re-sends the whole file.

**Re-resolution on a save is already narrow in scope.**
- The cascade re-resolves only the files whose recorded lookups now answer differently (`packages/engine/src/cascade.ts:1-11`).
- It is budgeted by `cascadeBudgetMs`. Files it doesn't reach are marked stale and finished by a background drain (05-contracts C-WATCH, line 214).
- *The scope is narrow, but the setup is not:* each pass still re-seals all held files and rebuilds the whole definition lookup ([01](01-measurement.md), hotspot 1).

**The cold index is all-or-nothing.**
- `runIndex` walks the repo and parses and extracts every file, one at a time (`engine.ts:745-770`; the walker awaits `onFile` serially, `walker/walker.ts:268`).
- Only then does it resolve the whole set (`engine.ts:986`) and write (`engine.ts:1200-1213`).
- The watch emits `ready` with no deltas (`watch.ts:860, 2000`), and the first picture is a full `readAll`, which deep-copies the store (`packages/sink/src/memory-graph-store.ts:50-54`).

**Restarting redoes everything.** `resumeFrom` throws SEAT (`engine.ts:729-731`). Stored revisions are used only to keep unreadable files (`engine.ts:1157-1188`), so every file is parsed, extracted and resolved again.

**How each consumer takes it in:**
- **VS Code.**
  - The worker holds the MemoryStore. The extension host holds a second full copy (`apps/vscode/src/graph-host.ts:116`), and the webview a third.
  - Deltas go through `applyGraphDelta`, which rebuilds the node and edge arrays and an index map on every delta, so each costs time in proportion to the whole graph (`packages/model/src/delta.ts:63-103`).
  - A gap, a malformed delta, or a delta before the first graph falls back to a full `inspect` plus a structured clone (`apps/vscode/src/graph-session.ts:535-612`).
- **Inspector.**
  - The CLI sends every batch's deltas, but it also runs `engine.verify`, a whole-store check, after each one (`apps/cli/src/watch.ts:96-104, 230-243`).
  - Snapshots are JSON-encoded to the child's stdin (`apps/cli/src/inspector-process.ts:205`), decoded, and re-encoded as JSON onto the WebSocket (`apps/inspector/src/server.ts:178`).
  - The host applies deltas with the same `applyGraphDelta` (`apps/inspector/src/host.ts:124`).
- **MCP.**
  - In memory mode it runs its own full `engine.watch` producer. Every graph change triggers a fresh `readAll` and index rebuild on the next tool call.
  - On FalkorDB, every tool call reads the whole graph (`apps/mcp/src/graph-source.ts:198-210`; `apps/mcp/src/graph-index.ts:1-3`).

**Bulk mode is config only.** `watch.bulkThresholdFiles` is parsed (`packages/engine/src/config/resolve.ts:51`), and nothing reads it.

## What is wasteful

1. **Up to three producers per repo.** VS Code, `cpg watch` and `cpg mcp` each index the whole repo and each hold a full graph.
2. **Each graph exists 3-4 times inside one VS Code window,** and every delta costs O(graph) to apply.
3. **MCP on FalkorDB moves the entire graph over the wire for every tool call.**
4. **Every restart re-parses every file.** The stdlib benchmark takes 43.1 s for 1,802 files (`06-measurements.yaml`, M-LATENCY-cold-index).
5. **Moving full snapshots is expensive.** It costs about 20 ms per MB; a 100k-node snapshot holds the extension host's thread for about 330 ms (M-TRANSFER-postmessage).

## Options, ranked

| # | option | expected gain | effort | risk |
|---|---|---|---|---|
| 1 | **(d) Warm-start cache keyed by `revision_id`** plus `extract_build`, grammar and schema version. Store each file's held form and its recorded reads in `.cpg/`. On restart, skip parse and extract for unchanged files, and resolve only the changed files plus their dependents through the existing `ReadIndex` | restart about 5-20× faster; stdlib from 43 s to about 3-8 s, mostly hashing plus resolve | M | low if the key includes `extract_build` (C-STORE INV-30 already gates this) and the recorded reads come back with it. The INV-29 check ("watched store equals a fresh index") is the oracle |
| 2 | **Fix how consumers take in data.** An indexed, mutable host graph instead of `applyGraphDelta`'s array copy. An incremental MCP index: apply deltas, no `readAll` per change, no full FalkorDB read per call. Verify only the files that changed, not the whole store | delta apply from O(graph) to O(delta); MCP calls constant time; fewer full copies per VS Code window | S-M | low: the seq and gap rules are unchanged, and the snapshot fallback stays |
| 3 | **(b) One shared daemon per repo with pub/sub** | three producers become one: about 3× CPU and RAM saved when several front doors run on one repo | L | medium. ND-1 rules out a daemon in v1 (`02-decisions.yaml:287-291`) and VD-36 is deferred, so this needs an owner decision. Lifecycle and attach are the hard part, not seq |
| 4 | **(a) Append-only on-disk delta log** (a segment per seq, plus checkpoints) | a consumer can catch up from `confirmedSeq+1` without a snapshot; the producer holds no per-consumer state; enables (b) | M | the seq and no-gaps rules fit naturally (INV-5/6 already require idempotence and reject gaps). Compaction must drop superseded per-file replaces. A restart still needs (d) unless it replays from a checkpoint plus the log |
| 5 | **(f) Backpressure and coalescing for ephemeral sinks.** Because each delta replaces a whole file, a slow consumer's queue keeps only the latest delta per file, and falls back to a snapshot past `maxQueueDepth` | bounds memory during branch switches | S | safe for ephemeral sinks only. A coalesced span must be relabelled as one delta covering seq n..m, or the gap rule fires. Never coalesce for durable sinks (INV-19) |
| 6 | **(c) Demand-driven or neighbourhood-only resolution** | cold resolve is the dominant term (about 2.5 ms per ref site); lazy resolution could cut cold CPU by 50-90% | L | **high.** It breaks "results never depend on walk order" and the whole-graph analyses (callers_of, cycles, centrality), which conflicts with "never trade accuracy". Better: make (d) cheap and run resolve in the background with stale marking, which already exists |
| 7 | **(e) Binary encoding (MessagePack/CBOR)** | about 1.5-2× on bytes and encode time for snapshots; little for deltas, which are already small | S-M | low, but it barely helps webview postMessage. Options 2 and 5 remove the large messages instead |

## Verdict on the question

An event bus by itself doesn't remove the in-memory graph. Resolve needs its held lookup set, and MCP and the panel need a graph they can query. Most of the gain is in (d) plus option 2. Treat (a) and (b) as one later step: the log is what the daemon's subscribers would read, and that step needs ND-1 reopened through the `reopen_when` test.
