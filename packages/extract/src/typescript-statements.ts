// The TypeScript and TSX statement reader (CPG layers phase 5, U11.5 L6.2a, BMO-159; controller
// decisions 312, 314 and 326). It reads a METHOD body's statements into the shared builder's shapes
// (cfg/types.ts). Not wired yet: registry.ts's statementsFor serves Python only until L6.2b, which turns
// the tier on once the independent TypeScript-AST oracle agrees. No REACHING_DEF reader (`flow`): L6.3.

import type { StatementHook } from './cfg/types';

/**
 * SEAT (L6.2a): the statement reader for the `typescript` and `tsx` grammars (one tree-sitter node
 * vocabulary; TSX adds JSX expressions only).
 *
 * ## methodBody(body)
 *
 * `body` is a METHOD's `body` field: a `statement_block`, or an expression (an arrow with an
 * expression body). `undefined` (no tier, decision 326) when, anywhere under `body`:
 * - an `ERROR` or MISSING node, named or anonymous: `body.hasError === true` (tree-sitter's flag,
 *   decision 327); and, whatever the flag, an `ERROR` or zero-width named node at any depth (automatic
 *   semicolon insertion leaves no zero-width node);
 * - an `assignment_expression`'s `left` operand starts after the assignment does: the grammar's
 *   reading of a `using` or `await using` declaration, which it does not know (it drops the keyword).
 *
 * Otherwise: for a `statement_block`, its statement list (below); for an expression, `[body]`.
 *
 * ## Statement lists
 *
 * Every list the hook gives (`methodBody`, and every body in a shape) holds the block's named children
 * in source order, less those with no node (decision 326 Q3): `comment`, `empty_statement`,
 * `function_declaration` and `generator_function_declaration` (hoisted: their binding is L6.3's),
 * `function_signature` (an overload: erased),
 * `interface_declaration`, `type_alias_declaration`, `ambient_declaration` (any `declare`), and an
 * `enum_declaration` whose text starts with `const` (a const enum: erased). A body that is one statement
 * rather than a block (`if (a) b();`) is the same list of that one statement.
 *
 * ## statement(node)
 *
 * Every Header below: `node` the statement (or clause) node itself; `raises`, `calls` and `closures`
 * from the parts named, by the rules after this list. `undefined` (the METHOD gets no tier): a
 * `with_statement`, and any node type this list does not name.
 * - `expression_statement`: `statement` `expression`; parts: its expression.
 * - `lexical_declaration`, `variable_declaration`: `statement` `variable`; raises when any declarator
 *   has a `value` that raises or a `name` that is not an `identifier` (a destructuring pattern always
 *   raises); a declarator with no value does not raise. Calls and closures: the declarators' values
 *   and names (a pattern's default values).
 * - `class_declaration`, `abstract_class_declaration`: `statement` `class`; raises; no calls (Pass B
 *   never walks a nested declaration); closures: the declaration itself is the part (so its
 *   `class_body`, and any closure in its `extends` clause or decorators). Named gap (as Python's
 *   decision 235.2 row): a nested class's decorator, `extends` and field calls do run, but Pass B
 *   stops at a class (decision 92), so they have no CALL id and no HAS_CALL.
 * - `enum_declaration` (not const): `statement` `enum`; raises; no calls; no closures.
 * - `debugger_statement`: `statement` `debugger`; does not raise.
 * - `return_statement`: `return`; parts: its expression (none: does not raise).
 * - `throw_statement`: `throw`; raises; parts: its expression for calls and closures.
 * - `break_statement`, `continue_statement`: `break` / `continue`, with `label` the text of its
 *   `label` field when present; does not raise; no calls.
 * - `if_statement`: `if`. Branches: this one (header the `if_statement`; parts: its `condition`; body
 *   the statement list of its `consequence`), then, while the `alternative` (an `else_clause`) has
 *   exactly one named child other than comments and it is an `if_statement`, that one as the next
 *   branch. `orelse`: the statement list of the last `else_clause`'s statement, or `[]`. Each branch's
 *   `truth`: its condition's literal truth.
 * - `while_statement`: `while`, `backJumpRaises: false`; parts: `condition`; `truth` its literal
 *   truth; `orelse` `[]`.
 * - `do_statement`: `do`; header the `do_statement`; parts: `condition`; `truth` its literal truth.
 * - `for_statement`: `for`, `forKind` `classic`, `orelse` `[]`. Header parts: `condition`, unless it is
 *   an `empty_statement`. `truth`: `true` when the condition is an `empty_statement`, else its literal
 *   truth (absent when undefined). `init`: the `initializer` unless it is an `empty_statement`: type
 *   `variable` for a `lexical_declaration` or `variable_declaration` (raises by the declaration rule),
 *   else `expression`; its header node is the initializer. `update`: the `increment` when present,
 *   type `expression`, header node the increment.
 * - `for_in_statement`: `for`, `orelse` `[]`, `forKind` `in` when its `operator` field's text is `in`;
 *   else `await` when it has an anonymous `await` child; else `of`. Raises (the iteration protocol). Parts: `left` and `right`.
 * - `switch_statement`: `switch`; parts: `value` (the discriminant). One clause per `switch_case`
 *   or `switch_default` child of its `switch_body`, in order (comments skipped): a `switch_case` (parts: its `value`; `isDefault` false) or a
 *   `switch_default` (`isDefault` true, no parts); header the clause; body the clause's statement list:
 *   its named children other than its `value` (the grammar's `body` field names only the first).
 * - `try_statement`: `try`; header the `try_statement`, does not raise, no calls; `star` false;
 *   `orelse` `[]`. Its `catch_clause`, when present, is the one handler: `catchAll` true; raises only
 *   when its `parameter` is present and not an `identifier`; parts: the parameter. Its
 *   `finally_clause`, when present, is `final` (does not raise, no calls).
 * - `labeled_statement`: `labeled`, `label` its `label` field's text, `body` its `body` node; header
 *   the statement, does not raise, no calls. When its body is an `empty_statement` (`L: ;`, decision
 *   326b): `block` with body `[]` instead, header the labeled statement (a no-op, as if absent).
 * - `statement_block`: `block`; header the block, does not raise, no calls.
 * - the `body` of an `arrow_function` when it is not a `statement_block` (an expression body, the only
 *   item `methodBody` gives for one): `return`, header that expression; parts: itself.
 *
 * ## raises (decision 326 Q2)
 *
 * A part raises unless it is, after removing `parenthesized_expression`s, on this closed list:
 * - a `number` (bigints included), `string`, `template_string` with no `template_substitution`,
 *   `true`, `false`, `null` or `regex`;
 * - an `arrow_function`, `function_expression` or `generator_function` (creating one runs nothing);
 * - an `object` whose every child (comments skipped) is a `pair` with a key that is a `property_identifier`, `string` or
 *   `number` and a value that does not raise, or a `method_definition` whose name is not a
 *   `computed_property_name`; no spread, no shorthand property, no computed key;
 * - an `array` with no `spread_element` whose every element (comments skipped) does not raise.
 * Everything else raises: an identifier (`undefined`, `NaN` and `Infinity` included), `this`, an
 * operator, a member access, a call, a type assertion (`as`, `satisfies`, `!`). A node with several
 * parts raises when any part does.
 *
 * ## calls
 *
 * The parts' nodes for which `typeScriptAdapter.classifyExpression` emits a `CALL`, in pre-order,
 * walked as Pass B walks them (so exactly the nodes it gives CALL ids): after a CALL, into its verdict's
 * `walkInto` when set (`await f()` is one CALL, the await), else into its named children (a
 * `decorator`'s: its args). Not descended: a node it answers `stop` for, an
 * `arrow_function`, a `function_expression` and a `generator_function` (their bodies and default
 * parameters run later: deferred, as Python's lambda), and a `method_definition` except its `name`
 * when that is a `computed_property_name` (evaluated when the object is created).
 *
 * ## closures (decision 326 Q4)
 *
 * The parts' outermost nodes of type `arrow_function`, `function_expression`, `generator_function`,
 * `method_definition` (an object literal's, accessors included) or `class_body` (a class declaration's
 * or a class expression's), in source pre-order; never one inside another. Absent when there is none.
 *
 * ## literal truth
 *
 * After removing `parenthesized_expression`s: `true` and `false`; `null` is false; a `string` or a
 * `template_string` with no `template_substitution`: false when it has no named child (`''`, `""`, or
 * an empty template: two backquotes and nothing between them), true when it has a `string_fragment`, else undefined (escapes only: `'\n'`); a `number` is false
 * when its value is zero (underscores and a trailing `n` removed: `0`, `0.0`, `0x0`, `0n`, `0e5`), else
 * true; a `regex` is true. Anything else: undefined (`undefined`, `NaN`, `!0` and `void 0` included).
 */
export const typescriptStatements: StatementHook = {
  methodBody: () => {
    throw new Error('SEAT: typescriptStatements.methodBody (L6.2a)');
  },
  statement: () => {
    throw new Error('SEAT: typescriptStatements.statement (L6.2a)');
  },
};
