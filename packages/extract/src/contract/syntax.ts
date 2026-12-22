// C-EXTRACT, the tree: C-PARSE's shape, declared again here because a contract may import only @cpg/model.
// apps/cli/src/contracts-agree.test-d.ts pins it to @cpg/parse both ways. Types only; see ../contract.ts.

/** 0-based row, UTF-16 code-unit column. */
export interface SyntaxPoint {
  readonly row: number;
  readonly column: number;
}

/** The read-only view of a tree node (web-tree-sitter's `Node` satisfies it). `text` is never truncated. */
export interface SyntaxNode {
  readonly type: string;
  readonly startPosition: SyntaxPoint;
  readonly endPosition: SyntaxPoint;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly namedChildren: readonly SyntaxNode[];
  childForFieldName(name: string): SyntaxNode | null;
  readonly text: string;
  /**
   * Decision 327 (U11.5 L6.2a): tree-sitter's own flag, true when this subtree holds an ERROR or a
   * MISSING node, anonymous ones included (which `namedChildren` cannot show). Both runtimes give it;
   * optional so that test fakes need not.
   */
  readonly hasError?: boolean;
}

/** C-PARSE's `LanguageId`: the grammar a tree came from (`python`, `typescript`, `tsx`, `javascript`). */
export type GrammarId = string;
