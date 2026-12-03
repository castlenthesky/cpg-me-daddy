// The TypeScript and TSX adapter, declarations only (U6b.1a, sprint 84; controller decision 201).
// SEAT: every member that reads a tree or answers coverage throws until the implementation lands.
// The surface facts (grammar ids, SYMBOL language, root type) are REAL: C-PARSE I5 and C-EXTRACT.

import type { WorkspacePath } from '@cpg/model';
import type {
  ContainerKind,
  CoverageManifest,
  DeclarationInfo,
  LanguageAdapter,
  SyntaxNode,
} from './contract';

const seat = (member: string): never => {
  throw new Error(`SEAT: typescript adapter ${member} (U6b.1a, sprint 84)`);
};

/**
 * The adapter for the `typescript` or the `tsx` grammar: one table, two grammar ids, one SYMBOL
 * language (`typescript`). C-PARSE I5 routes `.tsx` to `tsx` and `.ts`, `.mts`, `.cts` to
 * `typescript`; `.js`, `.jsx`, `.mjs`, `.cjs` stay with no adapter (C-PARSE Q2).
 */
export function makeTypeScriptAdapter(grammarId: 'typescript' | 'tsx'): LanguageAdapter {
  return Object.freeze({
    grammarId,
    language: 'typescript',
    moduleRootType: 'program',
    moduleName: (_path: WorkspacePath): string => seat('moduleName'),
    classify: (_node: SyntaxNode, _container: ContainerKind): DeclarationInfo | undefined =>
      seat('classify'),
    exportedNames: (_root: SyntaxNode): readonly string[] => seat('exportedNames'),
    coverage: (): CoverageManifest => seat('coverage'),
  });
}

export const typeScriptAdapter: LanguageAdapter = makeTypeScriptAdapter('typescript');
export const tsxAdapter: LanguageAdapter = makeTypeScriptAdapter('tsx');
