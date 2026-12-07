// A Python file's syntax floor (BMO-160 1a part B, R5; decisions 322, 322b, 336, 336b): the newest
// CPython release whose grammar a form in the file needs. Report-only: ExtractedFile.pythonFloor
// carries it, and the graph never does. The types live in contract.ts (a contract imports nothing
// else), so ExtractedFile can name them.

import type { PythonFloor, SyntaxNode } from './contract';

/**
 * SEAT (BMO-160 1a): the floor of the Python tree under `root`, or `undefined` when it holds no form.
 *
 * The walk: every node of the tree, named children in pre-order from `root`; it never descends into
 * a node whose type is `ERROR` (a root that is an `ERROR` gives `undefined`). It finds every form
 * below. The floor's `release` is the highest release among them; its `form` and `at` are those of
 * the FIRST form found in pre-order whose release equals that release. No form: `undefined`.
 * `at` is `${row + 1}:${column}` of the form's node named below (SyntaxPoint: the column in UTF-16
 * code units, as syntax-error.ts gives it).
 *
 * The forms. CPython 3.11's ast.parse rejects each; the near-misses after each are valid 3.11 and
 * are never a form.
 * - `type-parameters`, 3.12 (PEP 695; What's New in Python 3.12): a `function_definition` or
 *   `class_definition` whose `type_parameters` field is set. Node: that field's node.
 *   Near-misses: `list[int]` in an annotation; `x: dict[str, int]`; a subscript `a[T]`.
 * - `type-alias`, 3.12 (PEP 695; What's New 3.12): a `type_alias_statement`. Node: the statement.
 *   Near-misses: `type = 1`; `type(x)`; `x.type`; `def type(): ...`.
 * - The f-string forms, 3.12 (PEP 701; What's New 3.12). Each looks inside a replacement field: an
 *   `interpolation` node of an f-string (a `string` whose prefix, the `string_start` letters before
 *   the quote, holds `f` or `F`), its expression and its `format_specifier`'s nested
 *   `format_expression`s included. Node: the `interpolation`.
 *   - `fstring-nested-quote`: a `string` node at any depth inside the field (through nested
 *     f-strings) whose opening delimiter (its `string_start` text after the prefix letters) starts
 *     with the opening delimiter of an enclosing f-string. Node: the `interpolation` of the NEAREST
 *     enclosing f-string whose delimiter the string's starts with, the field of that f-string that
 *     holds the string (`f"{f'{'a'}'}"`: the inner f'...''s field). Near-misses: `f"{'a'}"`,
 *     `f'{"a"}'`, `f"""{'a'}"""`.
 *   - `fstring-backslash`: a backslash in the field's text outside the `format_specifier`'s own
 *     literal text; a `format_expression` inside the specifier counts. Near-misses: a backslash in
 *     the f-string's text outside any field; a backslash in the `format_specifier`'s literal text
 *     (`f"{y:\x3e10}"`, which 3.11 accepts).
 *   - `fstring-comment`: a `comment` node inside the field. Near-miss: `f"{'#'}"`.
 *   - `fstring-newline`: a newline in a field of an f-string that is not triple-quoted. Near-miss: a
 *     newline in a field of a triple-quoted f-string.
 *   - `fstring-nested-depth`: within ONE f-string, a `format_expression` inside a
 *     `format_specifier` that is itself inside a `format_expression` of the same f-string (3.11:
 *     "f-string: expressions nested too deeply"). A nested f-string's `string` node starts the count
 *     again. Near-misses: `f"{x:{w}}"`; `f"{x:{f'{y:{z}}'}}"` (two levels in each f-string).
 * - `t-string`, 3.14 (PEP 750; What's New in Python 3.14): a `string` whose prefix holds `t` or `T`.
 *   Node: the string. Near-misses: `f"x"`, `rb"x"`, the identifier `t`, `t"` inside another string's
 *   content.
 * - `except-without-parens`, 3.14 (PEP 758; What's New 3.14): an `except_clause` (an `except*`
 *   clause too) with two or more exception expressions before its block, not wrapped in a
 *   parenthesized tuple and without `as`. Node: the clause. Near-misses: `except (A, B):`,
 *   `except (A, B) as e:`, `except A:`, `except A as e:`.
 * - `comprehension-unpacking`, 3.15 (PEP 798; What's New in Python 3.15): a `list_comprehension`,
 *   `set_comprehension` or `generator_expression` whose body is a `list_splat`. Node: the
 *   comprehension. Near-misses: `a, *b = c`, `[*a, *b]`, `f(*a)`, `{**a, **b}`,
 *   `[x for x in (*a, *b)]`. (The dict `**` comprehension is a grammar ERROR: syntaxErrorOf reports
 *   the file damaged and this walk never sees it.)
 */
export function pythonFloorOf(_root: SyntaxNode): PythonFloor | undefined {
  throw new Error('SEAT: pythonFloorOf (BMO-160 1a)');
}
