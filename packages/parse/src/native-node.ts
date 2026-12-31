// REAL (BMO-154 unit 1): the SyntaxNode adapter over the native addon's flat node table
// (packages/parse/native/src/lib.rs documents the layout). Every access makes a fresh object, as
// web-tree-sitter does: cached node objects outlive a file's extraction, get promoted out of V8's
// young generation and raised the index peak by ~80 MB (spike 66 finding 4). The one exception is a
// wide node (`WIDE`), whose lists and field answers its table keeps: a reader that asks for them once per
// child is square in the children (loop 15, sprint 15I).
import type { SyntaxNode, SyntaxPoint } from './contract';

/** u32 per row of the table. */
export const STRIDE = 11;

/**
 * A node with more children than this is walked once for each list and field, and the table keeps the answer.
 * Few nodes are so wide: keeping theirs showed no peak on django, rich and vite, and keeping every node's
 * cost rich and vite about 40 MB in most runs (sprint 15I).
 */
const WIDE = 64;

const NONE = 0xff_ff_ff_ff;
const ERROR_KIND = 0xff_ff;
const FIELD_KEY_SCALE = 0x1_00_00;

const FLAG_NAMED = 1 << 16;
const FLAG_MISSING = 1 << 17;
const FLAG_ERROR = 1 << 18;
const FLAG_EXTRA = 1 << 19;
const FLAG_HAS_ERROR = 1 << 20;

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
  /**
   * The node's S-expression, as web-tree-sitter's `Node.toString()` gives it (tree-sitter's
   * `ts_node_string`): its NativeTable's `sexp(row)`. For debugging and tests, never the hot path.
   */
  toString(): string;
}

/** A compiled-in grammar's names, read from the addon once per language. */
export interface NativeGrammar {
  /** Node type names by kind id. ERROR's kind id, 0xFFFF, is past the end: its type is 'ERROR'. */
  readonly kinds: readonly string[];
  /** Field ids by field name. */
  readonly fieldIds: ReadonlyMap<string, number>;
}

/** One row of a NativeTable, read on demand. */
class FlatSyntaxNode implements NativeSyntaxNode {
  readonly #table: NativeTable;
  readonly #row: number;

  constructor(table: NativeTable, row: number) {
    this.#table = table;
    this.#row = row;
  }

  /** Column `offset` of this node's row. */
  #at(offset: number): number {
    return this.#table.at(this.#row, offset);
  }
  #flag(bit: number): boolean {
    return (this.#at(0) & bit) !== 0;
  }

  get type(): string {
    const kind = this.#at(0) & ERROR_KIND;
    return kind === ERROR_KIND ? 'ERROR' : (this.#table.grammar.kinds[kind] ?? '');
  }
  get startIndex(): number {
    return this.#at(5);
  }
  get endIndex(): number {
    return this.#at(6);
  }
  get startPosition(): SyntaxPoint {
    return { row: this.#at(7), column: this.#at(8) };
  }
  get endPosition(): SyntaxPoint {
    return { row: this.#at(9), column: this.#at(10) };
  }
  get text(): string {
    return this.#table.source.slice(this.startIndex, this.endIndex);
  }
  get isNamed(): boolean {
    return this.#flag(FLAG_NAMED);
  }
  get isMissing(): boolean {
    return this.#flag(FLAG_MISSING);
  }
  get isError(): boolean {
    return this.#flag(FLAG_ERROR);
  }
  get isExtra(): boolean {
    return this.#flag(FLAG_EXTRA);
  }
  get hasError(): boolean {
    return this.#flag(FLAG_HAS_ERROR);
  }
  get children(): readonly NativeSyntaxNode[] {
    return this.#table.children(this.#row, false);
  }
  get namedChildren(): readonly NativeSyntaxNode[] {
    return this.#table.children(this.#row, true);
  }
  childForFieldName(name: string): NativeSyntaxNode | null {
    const field = this.#table.grammar.fieldIds.get(name);
    return field === undefined ? null : this.#table.childForField(this.#row, field);
  }
  toString(): string {
    return this.#table.sexp(this.#row);
  }
}

/**
 * One parsed file: its source, its table and the field overrides the addon returned with it.
 * `childForFieldName` answers with the override for (row, field) when there is one (an override row
 * of 0xFFFFFFFF means null), else the first child whose field id (column 1) matches, else null.
 * `text` is sliced from the source on every read, never truncated (I21).
 */
export class NativeTable {
  /** (row * FIELD_KEY_SCALE + field id) to the answer's row, or NONE for null: the overrides, then the wide nodes'. */
  readonly #answers = new Map<number, number>();
  /** The lists of the wide nodes read so far, by row * 2, plus 1 for the named list. */
  readonly #wide = new Map<number, readonly NativeSyntaxNode[]>();

  constructor(
    readonly source: string,
    readonly rows: Uint32Array,
    readonly grammar: NativeGrammar,
    /** (parent row, field id, answer row or 0xFFFFFFFF) triples; the first triple for a key wins. */
    readonly overrides: readonly number[],
    /** The S-expression of the node at a row (the addon's `sexp`), which `toString()` answers. */
    readonly sexp: (row: number) => string,
  ) {
    for (let i = 0; i + 2 < overrides.length; i += 3) {
      const key = (overrides[i] ?? 0) * FIELD_KEY_SCALE + (overrides[i + 1] ?? 0);
      if (!this.#answers.has(key)) this.#answers.set(key, overrides[i + 2] ?? NONE);
    }
  }

  /** A fresh NativeSyntaxNode for `row` (row 0 is the root). */
  node(row: number): NativeSyntaxNode {
    return new FlatSyntaxNode(this, row);
  }

  /** Column `offset` of `row` (NONE past the table's end, which ends a walk). */
  at(row: number, offset: number): number {
    return this.rows[row * STRIDE + offset] ?? NONE;
  }

  /** `row`'s children in order (first child, column 3, then next siblings, column 4): all, or the named. */
  children(row: number, namedOnly: boolean): readonly NativeSyntaxNode[] {
    const key = row * 2 + (namedOnly ? 1 : 0);
    const kept = this.#wide.get(key);
    if (kept !== undefined) return kept;
    const out: NativeSyntaxNode[] = [];
    let count = 0;
    for (let c = this.at(row, 3); c !== NONE; c = this.at(c, 4)) {
      count += 1;
      if (!namedOnly || (this.at(c, 0) & FLAG_NAMED) !== 0) out.push(this.node(c));
    }
    if (count > WIDE) this.#wide.set(key, out);
    return out;
  }

  /** The override for (row, field) when there is one, else the first child carrying the field. */
  childForField(row: number, field: number): NativeSyntaxNode | null {
    const key = row * FIELD_KEY_SCALE + field;
    let answer = this.#answers.get(key);
    if (answer === undefined) {
      let count = 0;
      answer = this.at(row, 3);
      for (; answer !== NONE && this.at(answer, 1) !== field; answer = this.at(answer, 4))
        count += 1;
      if (count > WIDE) this.#answers.set(key, answer);
    }
    return answer === NONE ? null : this.node(answer);
  }
}
