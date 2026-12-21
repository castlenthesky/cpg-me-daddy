// @cpg/model — the graph vocabulary.
//
// PROVENANCE: ported essentially verbatim from
//   archive/discovery-20260916:packages/graph-visualizer/src/contract.ts
// where it lived *inside the renderer package*. Four consumers deep-imported
// `@cpg/graph-visualizer/dist/contract` to reach it, each carrying its own
// paragraph explaining why, and a later `dist/layout` deep import violated the
// rule silently. Four copies of the same rationale meant the fix belonged in
// the dependency graph, not in a comment — so the vocabulary now owns a package
// and everyone depends on it, rather than on whoever happened to declare it.
//
// No imports from outside this package, enforced by `tools/check-deps.mjs`. This file
// is required (or type-imported) from both a CommonJS/Node context (the CLI,
// the extension host) and a browser/ESM context (the webview) — pulling in
// anything here would pull that dependency's runtime into whichever side merely
// wants the types.
//
// This file only re-exports. The declarations live in the modules below, and none of them imports
// `./index`, so the package has no import cycle.

export * from './types';
export * from './protocol';
export { compareCodeUnits, errorMessage } from './util';
export * from './delta';
export * from './read';
export * from './payload';
export * from './schema';
export * from './paths';
export * from './digest';
export * from './dominance';
