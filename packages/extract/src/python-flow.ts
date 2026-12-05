// Python's reading of reaching-definition events (CPG layers phase 2 part L4a, U11.4.1; L4 design Q1-Q4,
// controller decision 271): the FlowHook (cfg/types.ts) the dataflow pass (L4b) runs over the
// statement-level CFG. Nothing here writes to the graph.

import type { SyntaxNode } from './contract';
import type { FlowHook, NodeFlow } from './cfg/types';

/**
 * SEAT (L4a): the names a function's REACHING_DEF analysis tracks: CPython's locals of the function.
 * For a `function_definition`, or a `decorated_definition` whose `definition` is one; `undefined` for
 * any other node.
 *
 * A name is a local when the function binds it: a parameter (each identifier, `typed_parameter`,
 * `default_parameter`, `typed_default_parameter`, `list_splat_pattern` and `dictionary_splat_pattern`
 * of its `parameters`), or a binding of its `body` by functionScope's region rule (python.ts: an
 * assignment (an annotated one too, with or without a value), augmented assignment, `for` target,
 * `with ... as` target,
 * `except ... as` name, walrus (also one inside a comprehension or a lambda's defaults), `del` target,
 * case capture, type alias, nested def or class name, import local name; never a comprehension's own
 * target, a lambda's parameter or a walrus inside a lambda's body, nor anything inside a nested def,
 * class or lambda body). A walrus in a nested def's decorators or parameter defaults, or in a nested
 * class's decorators or superclass list, binds in this function (those run in its scope). So does a
 * walrus in a nested def's parameter or return annotation: CPython up to 3.13 evaluates them in this
 * scope (decision 271's residual: the reader never reads annotations, but tracking such a name keeps
 * the sparse rule from giving it a module MEMBER's flow).
 * An annotated name with no value (`x: int`) is a local (PEP 526: CPython treats it as one), though its
 * statement gives no `def`. Type parameters are not locals (PEP 695 evaluates them in an annotation
 * scope).
 *
 * Then these are dropped:
 * - a name a `global` or `nonlocal` statement of the function declares;
 * - a name some nested function or class body (any depth) declares `nonlocal` and binds by any binding
 *   form (an assignment, augmented assignment, `del`, ...), when the declaration resolves to this
 *   function: no function between them has the name as its own local (a parameter, or a binding not
 *   declared `nonlocal` there). A class in between never intercepts (CPython skips class scopes). A
 *   nested `global` declaration drops nothing.
 */
function locals(_definition: SyntaxNode): ReadonlySet<string> | undefined {
  throw new Error('SEAT: python-flow locals (L4a)');
}

/**
 * SEAT (L4a): the events of one statement-tier node (cfg/types.ts NodeFlow), read from its Header.node
 * in CPython's evaluation order. Only names in `locals` give `use`, `def` and `kill`; a `raise` step is
 * left out when the step before it is a `raise` (each of `entry` and `steps` on its own).
 *
 * The steps that cannot raise (controller decisions 274 and 275), a closed list:
 * - a store to a plain local name (an assignment, walrus, `for`, `with` or `except` target, a case
 *   capture);
 * - a constant (a number, a string without interpolation, `None`, `True`, `False`, `...`);
 * - building a tuple, list or parenthesized display with no starred element;
 * - unpacking a display of the same length (the assignment-target rule below);
 * - the headers that evaluate nothing (`pass`, `global`, `nonlocal`, `break`, `continue`, a bare
 *   `return`, `try`, `finally`, a bare `except`).
 * Every other step raises, among them every name load (an unbound local or a missing global raises),
 * `del` of a name, creating a function, lambda, class or type alias, any call, attribute or subscript
 * access, operator, comparison, truth test, iteration, dict or set display, and formatting. The list
 * errs toward raising: a step wrongly listed as unable to raise would let the exception edge drop the
 * node's incoming defs of a name the node redefines before it (decision 274), losing a true flow.
 *
 * By the header node's type:
 * - `expression_statement`: each named child, as an expression or an assignment, in order.
 * - `assignment` (`left`, `right`, `type`): the value first (`right`; a chained `a = b = v` nests an
 *   assignment there, whose own value is evaluated first), then each target outermost first (`a`, then
 *   `b`). An annotated assignment with no `right` stores nothing: only an attribute or subscript
 *   target's parts are read. The annotation (`type`) is never read.
 * - `augmented_assignment`: a name target is loaded (`use`, `raise`); an attribute or subscript
 *   target's parts are read,
 *   then `raise` (the load); the value; `raise` (the operator); then a name target's `def`, or `raise`
 *   (the store) for another target.
 * - `delete_statement`: each target in order: a name is `raise` then its `kill`; a tuple or list, each
 *   element; an attribute or subscript, its parts then `raise`.
 * - `assert_statement`: the test, `raise`, then the message (if any) and `raise`. A walrus inside the
 *   message gives no `def` (the message runs only when the assert fails).
 * - `return_statement`: its value. `raise_statement`: the exception, the cause, `raise`.
 * - `import_statement`: per name, `raise` then the `def` of its local name (`import a.b` binds `a`,
 *   `import a.b as c` binds `c`). `import_from_statement`: `raise` (the import), then per name
 *   `raise` and the `def` of its local name; a wildcard binds none.
 * - `function_definition`, `decorated_definition`: each decorator expression in order, then each
 *   parameter default in source order, then `raise` (creating the function, then calling the
 *   decorators innermost first), then the `def` of the function's name. No `call` event inside them
 *   (Pass B makes no CALL there); annotations and type parameters are not read; the body is the
 *   nested function's.
 * - `class_definition` (also decorated): each decorator, then `raise` (loading `__build_class__` and
 *   creating the body's function, which CPython does before the superclass list), then each argument
 *   of its superclass list (positional and `*` ones, then keyword and `**` ones, as a call's), with no
 *   `call` event; then `raise` (the build call: the class body and the metaclass run and the class
 *   is created there, after every base and keyword), then the store of its name (a `def`; cannot
 *   raise).
 * - `type_alias_statement`: `raise` (creating the alias; its value is lazy), then the `def` of its name.
 * - `pass`, `break`, `continue`, `global`, `nonlocal` statements, `try_statement`, `finally_clause`:
 *   nothing.
 * - `if_statement`, `elif_clause`, `while_statement`: the condition, then `raise` (its truth test).
 * - `for_statement`: `entry` is the iterable then `raise` (`iter()`); `steps` is `raise` (`next()`)
 *   then the target as an assignment target.
 * - `with_statement`: per item in order, its value, `raise` (`__enter__`), then its `as` target as an
 *   assignment target, if any.
 * - `except_clause`: its exception expression(s), then `raise` (matching) when it has one, then the
 *   `def` of its `as` name, if any. (CPython's implicit `del` of that name when the handler ends is
 *   L4b's edge rule, not an event here.)
 * - `match_statement`: its subject(s).
 * - `case_clause`: its pattern(s); then the `def` of each capture name (definite), each once, in order
 *   of first appearance; then the guard, if any, and `raise`. A pattern, by CPython's matching order:
 *   a value pattern (a literal, a dotted name of two or more parts) is its expression then `raise`
 *   (the comparison); `None`, `True`, `False` are `raise` (an identity comparison); a capture and `_`
 *   are nothing; a sequence pattern is
 *   `raise`, then its subpatterns; a mapping pattern is `raise` (its type and length checks), its
 *   keys, `raise`, then its value patterns; a
 *   class pattern is its class expression, `raise`, then its positional, then its keyword subpatterns;
 *   an `as` pattern, its inner pattern; a union, each alternative in order. Capture names are those
 *   python.ts's capture rule gives.
 *
 * A store to a name, here and in every other binding form (a walrus, a `for`, `with` or `except`
 * target, a case capture, an import, a def, class or type alias name): a `def` (definite unless the
 * rules above say otherwise) when the name is a local; otherwise `raise` (a store to a global or a
 * closure cell is not on the closed list).
 *
 * An assignment target: a name is a store (above); a tuple, list or pattern list is `raise`
 * (unpacking), then each element in order (a starred element, its inner target). The unpacking `raise`
 * is left out when the value the target receives is a tuple, list or bare comma-separated display
 * with no starred element and the target has as many elements and no starred one (unpacking a display
 * of the same length cannot fail); each element then receives the matching display element, so the
 * rule applies again to a nested target. The value the outermost targets receive is the assignment's
 * value (innermost `right`). A parenthesized
 * target, its inner target; an attribute is its object then `raise`; a subscript is its object, its
 * subscript expressions, then `raise`.
 *
 * An expression (a name read is a `use` when the name is a local, then `raise` whether it is or not;
 * a literal, `...`, `None`, `True`, `False` and a string with no interpolation, nothing):
 * - a call: its callee; its positional and `*` arguments in order (`*x`: x then `raise`); its keyword
 *   and `**` arguments in order (`**x`: x then `raise`); then the `call` event when classifyExpression
 *   emits a CALL for it; then `raise`. A generator expression as the only argument is that argument.
 * - an attribute: the object, `raise`. A subscript: the object, the subscript (and slice parts), `raise`.
 * - a binary operator: left, right, `raise`. `not` and a unary operator: the operand, `raise`.
 * - a comparison `a < b < c`: `a`, `b`, `raise`, then each later comparand and `raise`, the later
 *   comparands conditional (a `def` there is not definite).
 * - `and`/`or`: the first operand, `raise` (its truth test), then the rest conditional, a `raise`
 *   after each but the last (nested operators flatten to this order).
 * - a ternary `a if c else b`: `c`, `raise`, then `a` and `b`, both conditional.
 * - a walrus: its value, then the `def` of its name (not definite when conditional or inside a
 *   comprehension).
 * - a tuple, list or parenthesized expression: its elements in order (a starred element, its value
 *   then `raise`); a display with a starred element then `raise` (building it). A set: its elements, then `raise` (hashing). A dictionary, item by item: a pair is
 *   its key then its value; a `**x` is x then `raise`; a `raise` (building the pairs) comes right
 *   after each run of pairs, that is after a pair followed by a `**x` or by nothing; an empty
 *   dictionary is `raise`.
 * - `await`, `yield`, `yield from`: the operand (if any), then `raise`.
 * - a string with interpolations: per interpolation in order, its expression, its format spec's
 *   interpolations, then `raise`.
 * - a lambda: its parameters' defaults in order, then `raise` (creating it); its body runs later
 *   (`deferred`).
 * - a list, set or dictionary comprehension: the first `for` clause's iterable, `raise` (`iter()`),
 *   then conditionally, per `for` clause in order: (after the first) its iterable and `raise`,
 *   `raise` (`next()`), the attribute or subscript parts of its target (no store event), each `if`
 *   condition then `raise`; then the element (a dictionary's key then value, then `raise`; a set's
 *   element then `raise`); then `raise`. The names the comprehension's targets bind are not the
 *   function's anywhere in it but its first iterable (which runs in the enclosing scope): no `use`,
 *   and no `call` argument.
 * - a generator expression: its first iterable, `raise`; the rest runs later (`deferred`).
 *
 * `deferred`: every call in code that runs later (a lambda body, a generator expression's parts after
 * its first iterable), at any depth, that classifyExpression emits a CALL for and that has a bare-name
 * argument that is the function's: in `locals` and bound by no scope in between (a lambda's
 * parameters and the walrus targets of its body, a comprehension's targets outside its first
 * iterable). Its `args` are those arguments only, in order. Calls are listed in source pre-order (an
 * outer call before the calls in its arguments). None from a
 * nested def's or class's decorators, defaults or superclass list.
 */
function flow(_header: SyntaxNode, _locals: ReadonlySet<string>): NodeFlow {
  throw new Error('SEAT: python-flow flow (L4a)');
}

/** Python's FlowHook (cfg/types.ts). */
export const pythonFlow: FlowHook = { locals, flow };
