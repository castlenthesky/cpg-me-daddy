// D2 (BMO-185; owner decision 346, controller decisions 346d, 346e and 346f): the places where
// tree-sitter-typescript 0.23.2 reads a TypeScript generic call or generic tagged template otherwise
// than tsc 5.9.3 does, with no ERROR, in a shape the walker cannot repair exactly (family 2, C-EXTRACT).
// The typescript and tsx adapters answer LanguageAdapter.misreadAt with it; syntaxErrorOf reports the
// point as kind `misread`, and the statement tier gives no tier to a METHOD whose body holds one.

import type { SyntaxNode, SyntaxPoint } from './contract';

/**
 * SEAT (D2 RED): answers no misread until the implementation lands.
 *
 * The first point in source order (row, then column) under `root` where the grammar misreads a generic
 * call or tagged template, else `undefined`. tsc binds a call and a tagged template tighter than every
 * operator, and reads `<...>` after an expression as type arguments when the list parses as types and
 * `(`, a template, a line break, a binary operator or a token that cannot start an expression follows
 * (parseTypeArgumentsInExpression, canFollowTypeArgumentsInExpression). The points, each one `<`'s
 * `startPosition`:
 * - M1, comparisons: an opener (a `binary_expression` whose `operator` is `<` or `<<`) and a closer (a
 *   later `binary_expression` whose `operator` is `>`, `>>` or `>>>` and whose `right` operand's text
 *   starts with `(` or a backquote) in the same region, with nothing between the opener's operator and
 *   the closer's that no type holds. The point is the opener's operator; with several openers for one
 *   closer, the earliest.
 *   - A region is the nearest enclosing node (`root` itself aside) that is a `parenthesized_expression`,
 *     `arguments`, `array`, `object`, `template_string`, `template_substitution`,
 *     `subscript_expression`, `statement_block`, `class_body`, `formal_parameters`, `type_arguments`,
 *     `type_parameters`, `array_pattern`, `object_pattern`, `jsx_expression`, `jsx_element`,
 *     `jsx_self_closing_element`, `pair`, `switch_case`, `switch_default` or `program`, or whose type
 *     ends in `_statement`, `_declaration`, `_declarator`, `_definition` or `_signature`; else `root`.
 *   - Between the two operators, a type holds none of: a `binary_expression` whose operator lies there
 *     and is one of `&& || ?? == != === !== <= >= + - * / % ** ^ in instanceof`; a
 *     `ternary_expression` whose `?` or `:` lies there (the gap between its `condition` and
 *     `consequence`, or between its `consequence` and `alternative`); a node wholly there that is a
 *     `ternary_expression`, `assignment_expression`, `augmented_assignment_expression`,
 *     `update_expression`, `await_expression` or `yield_expression`, a `call_expression` whose
 *     `function` is not `import`, or a `unary_expression` whose operator is `~`, `+`, `delete` or `void`,
 *     or `-` before anything but a `number` (`-1` is a literal type; `!T` is tsc's JSDoc type, so `!` is
 *     no blocker). A region node wholly between the two is not looked into.
 * - M2, a tagged template on type arguments: a `call_expression` whose `arguments` is a
 *   `template_string` and whose `function`'s right edge (its last named child that is not a `comment`,
 *   repeatedly, stopping at a region node) is an `instantiation_expression` or a `new_expression` whose
 *   `type_arguments` ends where it does (`() => f<T>\`t\``, `new f<T>\`t\``). The point is that
 *   `type_arguments`' start.
 * - M3, `new new C!<T>(a)`: a `new_expression` with `type_arguments` whose `constructor`, through
 *   `non_null_expression`s, is a `new_expression` with no `arguments` (tsc gives the inner `new` the type
 *   arguments and arguments). The point is that `type_arguments`' start.
 * - M4, a logical operator in type arguments: the `type_arguments` of a `call_expression`,
 *   `new_expression` or `instantiation_expression` whose text, with the text of every `string`,
 *   `template_string`, `template_literal_type` and `comment` under it blanked, holds `&&`, `||` or `??`
 *   (tsc scans each as one token no type holds, so it reads comparisons; the grammar reads type
 *   operators). The point is that `type_arguments`' start.
 * - M5, type arguments tsc refuses (decision 346f): an `instantiation_expression` that is not a
 *   `type_query`'s operand, or a `new_expression` whose `type_arguments` ends where it does, when the
 *   text after it (spaces, line breaks and comments skipped) starts with `>`; with `<` but not `<<` or
 *   `<=`; with `+` or `-` but not `+=`, `-=`, `++` or `--`; or, with no line break skipped, with `++`,
 *   `--`, `[`, or `!` but not `!=`. tsc 5.9.3's canFollowTypeArgumentsInExpression (lib/typescript.js,
 *   line 37015) refuses type arguments followed by the token `<`, `>` (it scans `>` alone), `+` or `-`,
 *   line break or not, and, with no line break before it, by any other token that starts an expression
 *   and is no binary operator: it reads comparisons there (`h(a < c, o.b >> (o.d))`: two arguments,
 *   where the grammar reads one). A `type_query` (`typeof f<T>` in a type) takes type arguments with no
 *   such check (parseTypeQuery). The point is that `type_arguments`' start.
 * Reads the tree only (no parent, no I/O); a javascript tree holds no type arguments and is never asked.
 */
export function firstMisread(_root: SyntaxNode): SyntaxPoint | undefined {
  return undefined;
}
