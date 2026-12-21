# packages/model: agent notes

Status: Built in U0, U1, and U6a.2-1 (`schema/symbols.ts`, `schema/range.ts`); U6a.3-3 part 2 (controller decision 108): `readNodeLocation` reads a code node's schema `file` + `range`; BMO-147: `GraphDelta.removedSymbolIds` (the SYMBOLs a code delta's store write swept) and `removedIdsOf`, which `applyGraphDelta` and every consumer remove; see `docs/outline/07-milestones.yaml`.
Layout and rules: `docs/outline/03-architecture.md` §2. Root `AGENTS.md` applies.

- Zero runtime dependencies, ever. No host SDK, no `node:fs`.
- Paths (DQ-02): the graph stores only `WorkspacePath` (workspace-relative, POSIX `/`, `'.'` is the root). Convert disk paths with `toWorkspacePath` (startsWith + slice, L-10), never by string replace.
- `toAbsolutePath` is for FilesystemProbe and SourceOpener implementations only; check-deps will verify its import sites in a later unit.
- A holder that keeps a payload current delta by delta uses `createLiveGraph` (`delta.ts`): `applyGraphDelta`'s merge in place, O(delta). Both share one add planner, so the two cannot drift; `live-graph.property.test.ts` holds LiveGraph to applyGraphDelta after every delta. `applyGraphDelta` stays the pure spec.
- Remove what a delta removes only through `removedIdsOf(delta)` (`removedNodeIds`, then `removedSymbolIds`, then `removedPackageIds`), never one list alone (BMO-147; schema version 15).
- Read `data.location` / `data.resolution` only through `readNodeLocation` / `readNodeResolution` / `readEdgeResolution`. `absent` (undefined or null) is routine; `malformed` is a producer bug to surface, never to show as absent. With no `data.location`, `readNodeLocation` reads the schema's `file` and `range` (+ `name_range`) strings (decision 108): parse a `range` string nowhere else.
- Mint node ids only with `makeNodeId`; never parse an id to decide a node's kind: dispatch on `node.type` (L-48).
- Mint PACKAGE purls only with `makePackagePurl` (`schema/purl.ts`, ND-17): a PACKAGE is merged on its purl, so npm names lowercase and PyPI names PEP 503 normalize there, never at a call site.
- Mint SYMBOL fqns only with `makeSymbolFqn`, and format the schema's `range` string only with `formatRange`. A `SYMBOL` is merged on its fqn, so the rendering must stay injective (hostile names are backtick-escaped).
- After editing `nodes.ts`/`edges.ts`/`enums.ts` run `bun run schema:doc` and commit the `04-schema.yaml` diff; `check:schema` fails on drift.
- `METHOD.inline` (schema 19, controller decision 415) is present, true, only on a TypeScript or TSX object-literal function member's METHOD and (schema 20, decision 416) on a call or `new` argument function's or an IIFE's METHOD, of kind `lambda`; neither mints a SYMBOL: the DEFINES doc's one-SYMBOL-per-declaration rule has that one exception.
- The receiver-type edge reserved by DQ-09 lives in `schema/reserved.ts` (`RESERVED_EDGES`), not `edges.ts`: never emit it before U8. Admission moves the entry from `reserved.ts` to `edges.ts`, adds `firstWrittenIn` and bumps `CPG_SCHEMA.version`. Only `reserved.ts` may name it by literal in non-test source (scan in `reserved.test.ts`).
- `index.ts` only re-exports (loop 13): the graph's types live in `types.ts`, the verification and webview protocol (C-EXT) in `protocol.ts`. A module in this package imports them from there, never from `./index`, even as a type: that is an import cycle.
- `isRecord` (`read.ts`, BMO-227) is the one guard for a parsed JSON object or a data bag (a non-null, non-array object); production code imports it from `@cpg/model` and never defines its own copy.
- `errorMessage` (a thrown value's text) and `compareCodeUnits` (UTF-16 code-unit order, never a locale's) (`util.ts`, loop 13) are the one copy of each: production code imports them from `@cpg/model` and never defines its own.
