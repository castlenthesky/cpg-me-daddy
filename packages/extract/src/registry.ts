// GrammarId -> LanguageAdapter (controller decision 96). Ported from archive
// 27361a3:packages/engine/src/extract/registry.ts. python has an adapter, typescript and tsx share
// one table (U6b.1a, decision 201), and javascript has its own since BMO-170 part 1 (decision 338):
// it reads the javascript grammar by the TypeScript adapter's rules where the grammars agree. A
// grammar with no adapter FAILS `grammar-unsupported` (I25).

import type { DefinitionNamesHook, FunctionNamesHook, StatementHook } from './cfg/types';
import type { GrammarId, LanguageAdapter } from './contract';
import { csharpAdapter } from './csharp';
import { javaScriptAdapter } from './javascript';
import { pythonAdapter, pythonStatements } from './python';
import { pythonDefinitionNames, pythonFlow, pythonFunctionNames } from './python-flow';
import { javascriptStatements, typescriptStatements } from './typescript-statements';
import { tsxAdapter, typeScriptAdapter } from './typescript';

/** The grammars with an adapter, in this order: `Extractor.grammars`. */
export const ADAPTER_GRAMMARS: readonly GrammarId[] = Object.freeze([
  'python',
  'typescript',
  'tsx',
  'javascript',
  'csharp',
]);

const REGISTRY: Readonly<Record<string, LanguageAdapter>> = {
  python: pythonAdapter,
  typescript: typeScriptAdapter,
  tsx: tsxAdapter,
  javascript: javaScriptAdapter,
  csharp: csharpAdapter,
};

/**
 * The adapter for `grammarId`, or `undefined`. An own-key lookup: a name on Object.prototype
 * (`toString`, `__proto__`) has no adapter.
 */
export function adapterFor(grammarId: GrammarId): LanguageAdapter | undefined {
  return Object.hasOwn(REGISTRY, grammarId) ? REGISTRY[grammarId] : undefined;
}

/**
 * The statement reader for `grammarId` (CPG layers, BMO-159): python's (phase 2), carrying the
 * reaching-definition `flow` hook (L4b.2); typescript's and tsx's (phase 5, L6.2b, decision 326d: the same
 * reader for both grammars, no flow hook until L6.3); javascript's (loop 13 decision 589), which reads through
 * `adapter`, the file's own (`forFile`); none for any other grammar. It is not on
 * LanguageAdapter: contract.ts may import only types from @cpg/model (tools/check-deps.mjs).
 */
export function statementsFor(
  grammarId: GrammarId,
  adapter: LanguageAdapter,
): StatementHook | undefined {
  if (grammarId === 'python') return { ...pythonStatements, flow: pythonFlow };
  if (grammarId === 'typescript' || grammarId === 'tsx') return typescriptStatements;
  if (grammarId === 'javascript') return javascriptStatements(adapter);
  return undefined;
}

/**
 * REAL (L4b.2): the FunctionNames reader for `grammarId`, for Pass B's sparse REACHING_DEF rule:
 * python-flow.ts `pythonFunctionNames` for python; none for any other grammar (TypeScript's sparse
 * edges keep their rule until its statement-level dfg (L6.3)).
 */
export function namesFor(grammarId: GrammarId): FunctionNamesHook | undefined {
  return grammarId === 'python' ? pythonFunctionNames : undefined;
}

/**
 * REAL (decision 350d): the DefinitionNames reader for `grammarId`, for Pass B's type-parameter and
 * class-`global` rules: python-flow.ts `pythonDefinitionNames` for python; none for any other grammar.
 */
export function definitionNamesFor(grammarId: GrammarId): DefinitionNamesHook | undefined {
  return grammarId === 'python' ? pythonDefinitionNames : undefined;
}
