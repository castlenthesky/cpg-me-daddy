// SEAT (BMO-154 unit 1, sprint 67 RED): the SyntaxNode adapter over the native addon's flat node
// table (packages/parse/native/src/lib.rs documents the layout). Every access makes a fresh object, as
// web-tree-sitter does: cached node objects outlive a file's extraction, get promoted out of V8's
// young generation and raised the index peak by ~80 MB (spike 66 finding 4).
import type { SyntaxNode } from './contract';

/** u32 per row of the table. */
export const STRIDE = 11;

/**
 * C-PARSE's SyntaxNode, plus what @cpg/parse itself reads today (`children`, `isMissing`, `isError`,
 * `hasError`: diagnostics and ParseHandle) and the two flags the equivalence suite compares.
 */
export interface NativeSyntaxNode extends SyntaxNode {
  readonly namedChildren: readonly NativeSyntaxNode[];
  childForFieldName(name: string): NativeSyntaxNode | null;
  readonly children: readonly NativeSyntaxNode[];
  readonly isNamed: boolean;
  readonly isMissing: boolean;
  readonly isError: boolean;
  readonly isExtra: boolean;
  readonly hasError: boolean;
}

/** A compiled-in grammar's names, read from the addon once per language. */
export interface NativeGrammar {
  /** Node type names by kind id. ERROR's kind id, 0xFFFF, is past the end: its type is 'ERROR'. */
  readonly kinds: readonly string[];
  /** Field ids by field name. */
  readonly fieldIds: ReadonlyMap<string, number>;
}

function seat(): never {
  throw new Error('SEAT: the native SyntaxNode adapter lands with BMO-154 unit 1');
}

/**
 * One parsed file: its source, its table and the field overrides the addon returned with it.
 * `childForFieldName` answers with the override for (row, field) when there is one (an override row
 * of 0xFFFFFFFF means null), else the first child whose field id (column 1) matches, else null.
 * `text` is sliced from the source on every read, never truncated (I21).
 */
export class NativeTable {
  constructor(
    readonly source: string,
    readonly rows: Uint32Array,
    readonly grammar: NativeGrammar,
    /** (parent row, field id, answer row or 0xFFFFFFFF) triples; the first triple for a key wins. */
    readonly overrides: readonly number[],
  ) {}

  /** A fresh NativeSyntaxNode for `row` (row 0 is the root). */
  node(_row: number): NativeSyntaxNode {
    return seat();
  }
}
