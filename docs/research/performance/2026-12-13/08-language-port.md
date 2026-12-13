# 08: Porting to Rust or Go

Part of [the 2026-12-13 performance research](README.md).

**Scope:** should any or all of cpg be ported to a memory-safe, performant language? Method: reading at `74cea92`, line counts, the measurements in `06-measurements.yaml`, and two web searches to confirm current facts about reference projects.

## Recommendation

**A narrow hybrid in Rust. No full port, and no Go.**

The repo is already on the hybrid path:
- `packages/parse/native` is a 344-line napi-rs crate: tree-sitter 0.27.0 with the grammars compiled in, a flat u32 node table, `napi4`.
- It was adopted under decision ND-13 / BMO-154.
- It ships with an equivalence oracle (`native-equivalence.test.ts`) and a pinned rustc in CI.

Extend that pattern; don't start over.

## Where the time and memory actually go

**Production lines, excluding tests:**

| package | lines |
|---|---|
| extract | 21.0k |
| engine | 17.2k |
| resolve | 5.9k |
| model | 4.3k |
| store | 3.6k |
| sink | 2.4k |
| watch | 1.4k |
| parse | 1.4k |
| falkordb-service | 1.3k |

The apps add about 17.7k. Tests come to about 200k lines, roughly 3× the code.

**Save path** (`06-measurements.yaml`, M-BUDGET-assembled): p50 1,674 ms in total.

| stage | time |
|---|---|
| RESOLVE (basedpyright as a subprocess, 2.48 ms/site) | 1,478 ms (88%) |
| debounce + FSEvents | 174 ms |
| extract + seal + link | 8 ms |
| FalkorDB write | 8 ms |
| parse | 5 ms |

**A port speeds up about 13 ms of a 1,674 ms save.** What dominates is language-agnostic. [01](01-measurement.md) also shows that the per-save cost without the checker is dominated by whole-repo resolve setup, an algorithmic problem a port would not fix.

**Cold index:** 1,802 files / 887k LOC give 497k nodes in 43.1 s (23.9 ms/file). The engine runs this on a single thread; `worker_threads` is used only in `apps/vscode`. This is where a port pays off, mostly through **parallelism**, not raw language speed.

**Memory:**
- The JS heap holds:
  - the engine's per-file state (held files);
  - the MemoryStore in sink;
  - the SyntaxNode wrappers that extract builds per node over the native table.
- Typical figures, not measured here:
  - a V8 object with about 10 fields costs 80-200 B (header, hidden class, 8-byte tagged slots, string headers);
  - a Rust struct with u32 interned ids costs 40-60 B;
  - GC headroom adds another 1.5-2×.
- Expect 2-4× less RAM on the in-process state from a port. [03](03-graph-residency.md) shows the same 2.8-9× is available in TypeScript through interning and columnar layout.

**Resolve:** `ts-path.ts` (2k lines) is a pure syntactic resolver, not the TS compiler API, so it is portable. Python resolution stays basedpyright (or ty, see [07](07-resolver.md)) whatever the host language.

## Migration order behind the existing seams

1. **Measure** (~1 unit). Split the cold index into parse / extract / seal / resolve / write per file. [01](01-measurement.md) has now done part of this.
2. **Parallelise in TS first** (~2 units). A worker pool for parse + extract; C-EXTRACT's output is plain data. This probably captures most of the cold-index win (18 cores) without a port. See [06](06-parse-extract.md), option 2.
3. **Extract core in Rust, behind C-EXTRACT** (40-55 units).
   - The `walk.ts` / Pass A / Pass B walk runs over the native tree, with no per-node JS wrapper crossing, and emits ExtractedFile as a flat buffer.
   - `LanguageAdapter` becomes Rust traits, one language at a time: Python first (`python.ts`, 2.9k lines), then TS/TSX (`typescript.ts` 3.3k + receivers 2.4k), then JS.
   - Keep the TS extractor as the dev-only oracle, as web-tree-sitter was kept for parse.
   - Rayon can then replace the worker pool.
4. **Seal/digest and ts-path/python-path** (~10 units), only if step 1 shows they matter.
5. **Leave in TS:**
   - engine orchestration and watch (the `@parcel/watcher` it uses is already native);
   - store (a FalkorDB client) and sink;
   - the MCP, CLI and VS Code hosts;
   - the basedpyright driver.

The one-daemon design (a single binary serving VS Code, CLI and MCP over a socket) is a separate decision ([04](04-event-bus.md)). It doesn't need Rust.

## Why not a full port

**Effort.** About 59k package lines is roughly 150 units of 400 lines.
- None of the roughly 200k vitest lines carry over.
- Neither does the gate machinery: prove-gates, Stryker mutation, the RED-first SEAT workflow.
- Only the fixtures, the ladder and the Joern-diff goldens can be reused, as differential oracles.

**Velocity.** extract is both the hottest code and the busiest: at the time of writing, the last 4 commits on master are all `fix(extract)`. Porting it freezes features for months, or forces dual maintenance until the oracle-equivalence gate makes the Rust side authoritative.

**Reference points** (current facts confirmed by search):
- **rust-analyzer (salsa) and ty/ruff** were greenfield Rust, not ports.
- **tsgo** picked Go for a line-by-line port of a structurally similar codebase. TypeScript 7.0 shipped stable on 2026-07-08 at about 7.7-11.9× faster, but it dropped the old JS API.
- **GitHub archived stack-graphs** (Rust) on 2025-09-09. A Rust core doesn't guarantee a project survives.
- **SCIP and Kythe** keep an indexer per language behind a protocol: the same seam-first idea.

**Go.** tsgo's argument (a mechanical port with GC semantics close to JS) would fit if everything were ported. But:
- go-tree-sitter needs cgo;
- it would throw away the working Rust crate and its pinned grammar-ABI checks;
- GC keeps part of the memory overhead.

## Expected gains

| | gain |
|---|---|
| Cold index | about 3-8× from parallelism plus native extract (estimate) |
| Per-save latency | about 1%; it stays bound by resolve |
| RAM | 2-4× on engine-held state |

## Risks

- A native crash kills the host process (ND-13 already lists this).
- The `.node` addon has to be built for every platform in the VSIX.
- Contributors who know TypeScript but not Rust.
- A second source of truth, unless the equivalence oracle is a gate with a prove-gates case.
- Extract keeps changing during the port.
- Doing step 3 without step 1 may optimise the wrong 13 ms.

## Sources

- [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7.0/)
- [github/stack-graphs](https://github.com/github/stack-graphs)
