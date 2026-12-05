// GrammarId -> LanguageAdapter (controller decision 96). Ported from archive
// 27361a3:packages/engine/src/extract/registry.ts. python has an adapter, and typescript and tsx share
// one table (U6b.1a, decision 201). javascript has none on purpose (C-PARSE Q2: the TS adapter would
// silently drop every JS class field, a quietly wrong graph), so extract FAILS `grammar-unsupported`
// for it (I25).

import type { FunctionNamesHook, StatementHook } from './cfg/types';
import type { GrammarId, LanguageAdapter } from './contract';
import { pythonAdapter, pythonStatements } from './python';
import { pythonFlow, pythonFunctionNames } from './python-flow';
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

/**
 * The statement reader for `grammarId` (CPG layers phase 2, BMO-159): python's, carrying the
 * reaching-definition `flow` hook (L4b.2); none for any other
 * grammar (TypeScript's statement tier is phase 5). It is not on LanguageAdapter: contract.ts may
 * import only types from @cpg/model (tools/check-deps.mjs).
 */
export function statementsFor(grammarId: GrammarId): StatementHook | undefined {
  return grammarId === 'python' ? { ...pythonStatements, flow: pythonFlow } : undefined;
}

/**
 * REAL (L4b.2): the FunctionNames reader for `grammarId`, for Pass B's sparse REACHING_DEF rule:
 * python-flow.ts `pythonFunctionNames` for python; none for any other grammar (TypeScript's sparse
 * edges keep their rule until its statement tier, phase 5).
 */
export function namesFor(grammarId: GrammarId): FunctionNamesHook | undefined {
  return grammarId === 'python' ? pythonFunctionNames : undefined;
}
