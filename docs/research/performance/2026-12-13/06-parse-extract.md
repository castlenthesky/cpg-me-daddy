# 06: The parse/extract hot path and the cold index

Part of [the 2026-12-13 performance research](README.md).

**Scope:** `packages/parse`, `packages/extract`, and the engine's cold-index walker.

**Method:**
- Reading at `74cea92`.
- Scratch benchmarks under bun on an M-series machine (6P + 12E cores):
  - **TS corpus:** this repo's `packages/`, 9.2 MB in 472 files.
  - **Python corpus:** agent-lightning, 3.1 MB in 273 files.
- Running node `tree-sitter` for comparison required patching it to C++20 and building it locally, because Node 26 needs C++20.

## Parsing is already native

Production parsing runs on a Rust tree-sitter napi addon that returns a flat Uint32Array table (`packages/parse/src/service.ts:1-3`, `native.ts:236-270`, `native/src/lib.rs`), not on web-tree-sitter.

**Trees are freed.** `fill()` takes the Rust tree with `slot.take()` and drops it, and the code tier releases each handle in a `finally`. Only one tree is ever live (`engine/src/code-tier.ts:227-248`).

**No wasm memory growth.** The one leftover is the JS table pool, which grows and never shrinks (`native.ts:248-253`). It is capped at about 25 MB by the 2 MB file cap (0.28 nodes/byte × 44 B per row).

**Leftover dependencies.** `web-tree-sitter` and `@vscode/tree-sitter-wasm` are still listed in `parse/package.json:19-20`, but only tests use them.

## Measured

| ms per MB | TS | Py |
|---|---|---|
| cpg native parse + fill | 64 | 59 |
| node `tree-sitter`, parse only | 47 | 45 |
| web-tree-sitter, parse | 73 | 70 |
| walk overhead, cpg table `.children` / raw rows | +8 / +4 | +8 / +3 |
| walk overhead, wasm `.children` / TreeCursor | +34 / +24 | +29 / +19 |
| walk overhead, node-ts `.children` / TreeCursor | +226 / +50 | +188 / +39 |
| **extract (CFG tier on)** | **~810-930** | **~955-1140** |
| extract, CFG tier off | ~650 | ~550 |
| sha256 | 0.3 | 0.4 |

## Findings

**Extract is about 93% of per-file CPU; parse is about 7%.** Swapping the parser or moving to a TreeCursor walk can't buy much.

**The extractor walks each tree 12-15 times.**
- It builds 13.8 (TS) and 21 (Py) node objects per tree node, and calls `children()` 28.9M times for 2.4M TS nodes.
- Passes include `typescript-misread.ts:90`, `typescript-receivers.ts:1934/2210`, `pass-b.ts:997` and the statement tier.

**`elementDigest` costs about 2.8 s of 8.5 s of TS extraction.**
- `canonical()` (generic `Object.entries`, sort, JSON) takes about 2.0 s.
- The JS `fnv1a32` loop over the joined string takes 0.3-2.9 s depending on JIT state (`digest.ts:34-46, 59-73`).
- Native sha256 over the same string takes 0.1 s.
- [01](01-measurement.md) independently measured the digest at 19-22% of index CPU.

**bodyHash re-serialises nested bodies.** It builds a nested array, JSON and a sha256 per METHOD, and does it again at every nesting level (`body-hash.ts:167-210, 327-341`).

**The cold index is serial on one thread.** Inside the walk, `onFile` awaits `codeTier.run` one file at a time (`walker.ts:131`, `engine.ts:747-766`).

**Every full ExtractedFile is held until `runResolvePass`** (`engine.ts:986`), plus the bytes of every Python file (`engine.ts:737, 764`).
- Held heap is 347 MB for 9.2 MB of TS (about 38× the source) and 141 MB for 3.1 MB of Python (about 45×).
- Serialised as JSON it is 288 MB.
- Trees are not held.

**The walker reads and sha256s every admitted file, unsupported languages included,** before it checks the language (`walker.ts:233-259`).

| repo | unsupported | covered |
|---|---|---|
| this repo | 5.9 MB | 3.7 MB |
| agent-framework | 3,262 files (24.9 MB) | 1,096 files (14.4 MB) |

agent-framework walks in 9.0 s cold and 2.3 s warm, with 2.4 s of CPU. About 38% of that is gitignore matching (`gitignore.ts:165`). Most of the rest is one regex per default glob, about 40 per path.

**Skip rules** (`walker/defaults.ts`):
- excluded: node_modules, .venv/venv, site-packages, dist/build, `*.min.js` and `*.d.ts`;
- the default size cap is 2 MB (`defaults.ts:68`);
- there is no minified-file heuristic (line length) and no check for a generated-file header.

**Moving results between threads costs.** `structuredClone` of all 472 TS outputs takes 903 ms (about 100 ms/MB, about 11% of extraction). `JSON.stringify` takes 348 ms.

## Options, ranked

| # | option | gain | effort | risk |
|---|---|---|---|---|
| 1 | **Cheaper elementDigest.** Replace `canonical` with a serializer per shape, and hash natively instead of the JS FNV loop | about 25-30% of extraction CPU, and less garbage | S | low. Digest values change, so the build stamp bumps; determinism is unaffected |
| 2 | **worker_threads pool (N-1) for parse + extract.** Extraction is a pure function, and the addon already keeps its parser state per thread (`thread_local`) | about 5-8× cold-index wall time; workers add roughly 50-80 MB RAM each | M | low. Collect results by walk index and resolve in path order (L-20, L-44). Send back JSON strings or the compact held form to avoid the 100 ms/MB clone |
| 3 | **Compact each file to the HeldFile form right after extraction.** `compactFile`/`lookupFile` already exist, and the watch uses them | peak RAM from about 40× the source to the size of the held form | M | low-medium: resolve has to consume `lookupFile` |
| 4 | **Walker fixes.** Defer the read and hash of unsupported files that are not config or manifest files; read with bounded concurrency, in order; merge the globs into one regex | cold walk 9 s → about 2 s; about 40% less walk CPU | S | low-medium: the FILE tier's `revision_id` meaning must hold |
| 5 | **Persistent ExtractedFile cache** keyed by `revision_id`, `extractBuild` and tiers, kept in the engine (parse and extract stay I/O-free) | about 10-20× on unchanged files after a restart | M | stale entries if the key misses an input. Disk use is about 31× the source unless the per-element fields repeated on every element are dropped |
| 6 | **Merge the extractor's passes; memoise bodyHash bottom-up** | about 1.5-2× extraction | M-L | medium; the ladder and differential tests guard it |
| 7 | **Minified/generated heuristics** (long average line, `@generated` header), reported as a walk stat | | S | real code could be skipped if the heuristic is wrong |
| 8 | **A walk in TreeCursor style** | at most about 4 ms/MB per traversal, about 6% of extraction | | low value |
| 9 | **Native node `tree-sitter` via N-API** | parse 25% faster, but `.children` walks are 28× slower than the current flat table | | **net regression: do not do this** |
| 10 | **Rust extractor** (napi-rs, a binary ExtractedFile) | likely 10×+ on CPU and RAM | L (porting 20.5k lines of TS) | high: two implementations to keep in parity. Do it last, after options 1-3; see [08](08-language-port.md) |

`packages/watch` was not examined closely here; it re-extracts each saved file through the same code tier.

All options respect the contracts: parse and extract do no I/O, results stay deterministic and independent of walk order (L-20, L-44), and nothing under `packages/**` imports `vscode`.
