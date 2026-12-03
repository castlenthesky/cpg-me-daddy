// GrammarId -> LanguageAdapter (controller decision 96). Ported from archive
// 27361a3:packages/engine/src/extract/registry.ts. python has an adapter, and typescript and tsx share
// one table (U6b.1a, decision 201). javascript has none on purpose (C-PARSE Q2: the TS adapter would
// silently drop every JS class field, a quietly wrong graph), so extract FAILS `grammar-unsupported`
// for it (I25).

import type { GrammarId, LanguageAdapter } from './contract';
import { pythonAdapter } from './python';
import { tsxAdapter, typeScriptAdapter } from './typescript';

/** The grammars with an adapter, in this order: `Extractor.grammars`. */
export const ADAPTER_GRAMMARS: readonly GrammarId[] = Object.freeze([
  'python',
  'typescript',
  'tsx',
]);

const REGISTRY: Readonly<Record<string, LanguageAdapter>> = {
  python: pythonAdapter,
  typescript: typeScriptAdapter,
  tsx: tsxAdapter,
};

/**
 * The adapter for `grammarId`, or `undefined`. An own-key lookup: a name on Object.prototype
 * (`toString`, `__proto__`) has no adapter.
 */
export function adapterFor(grammarId: GrammarId): LanguageAdapter | undefined {
  return Object.hasOwn(REGISTRY, grammarId) ? REGISTRY[grammarId] : undefined;
}
