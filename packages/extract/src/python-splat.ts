// BMO-184 (sprint D1; owner decision 346, controller decision 346c): Python's tree as CPython reads it.
// tree-sitter-python 0.25.0 binds `*` to the first atom of a chain in some contexts, with no ERROR:
// `[*a.b]` reads as `(*a).b`, `[*f(a)]` as `(*f)(a)`, `[*a + b]` as `(*a) + b`. CPython never allows a
// Starred as an object, value, function or left operand, so the shape alone marks the misread. The
// Python adapter's `treeFor` is `repairSplats`: every later step of an extract reads its answer.

import type { SyntaxNode } from './contract';

/**
 * PASSTHROUGH (RED): returns `root` itself; the repair below is the implementation's.
 *
 * REAL (BMO-184): the tree under `root` as CPython reads it.
 *
 * A site is a node T for which all of these hold:
 * - T's type is a chain kind: `attribute` (left slot: field `object`), `subscript` (field `value`),
 *   `call` (field `function`), `binary_operator` (field `left`), `boolean_operator` (field `left`),
 *   `comparison_operator` or `conditional_expression` (left slot: the first named child whose type is
 *   not `comment`);
 * - following left slots from T through nodes of chain kinds ends at a node S of type `list_splat` (the
 *   chain is T, the chain-kind nodes below it on that path, and S);
 * - T's parent does not hold T in its left slot (T is the outermost such node);
 * - `T.hasError` is not `true`. A chain that holds a parse error stays as parsed: the FILE is already
 *   damaged (syntaxErrorOf), and there its facts are the grammar's guess.
 *
 * The answer:
 * - No site anywhere under `root`: `root` itself, the same object, so the extract reads the parse tree.
 * - Otherwise a view: plain objects of SyntaxNode's shape that present the tree as CPython's ast reads
 *   it. Only the nodes on a path from `root` to a site are new: each keeps its original's type,
 *   positions, indices, `text` and `hasError`, and its `namedChildren` are the original's in order with
 *   the child on that path replaced by its new node. Every other node is the parse tree's own object.
 * - At a site, with X the last named child of S (S's operand), the view puts in T's place:
 *   - a star node S′: type `list_splat_pattern` when T's parent's type is `pattern_list`,
 *     `list_pattern` or `tuple_pattern` (an assignment target, as the grammar reads `c, *a.b = y`), else
 *     `list_splat`; S's start (positions and index) and T's end; `namedChildren` S's own named
 *     children before X (its comments), then N′ for T; `childForFieldName` null for every name (the
 *     grammar's star nodes have no fields); `text` T's; `hasError` false;
 *   - for each chain-kind node N of the chain, a node N′: N's type; X's start and N's end; `text` N's
 *     with its first (S.text.length − X.text.length) code units removed (the `*` and what follows it
 *     before X); `hasError` false; `namedChildren` N's in order with N's left-slot child replaced by the
 *     N′ of the chain node below N, or by X when S is that child.
 * - A view node's `childForFieldName(name)` answers what its original answers, except that a child the
 *   view replaced (the same type, startIndex and endIndex) is answered by its replacement.
 * - Sites nested inside a chain (in its arguments, subscripts or right operands, or inside X) are
 *   repaired by the same rule.
 *
 * Invalid Python the grammar reads clean (`[*a < b]`, `*f(a), c = y`) is read by the same rule; CPython
 * rejects such a file, so there is no truth to match (decision 346c Q3). A star annotation
 * (`def g(*args: *a.b)`) is misread inside the grammar's type nodes (`splat_type`, `member_type`), not
 * by this shape, and is left as parsed: no fact reads inside an annotation (346c Q4).
 */
export function repairSplats(root: SyntaxNode): SyntaxNode {
  return root;
}
