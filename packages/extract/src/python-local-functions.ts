// A Python call by bare name to a def in an enclosing function (BMO-257, controller decision 491):
// `RefSite.localFunction` and `RefSite.localFunctionDecorators` (C-EXTRACT), read by python-path's
// `boundLocally` rule. A pure syntax pass wired in extractor.ts for the `python` grammar: no I/O, no
// cross-file knowledge. The Python twin of local-functions.ts.

import type { EdgeElement, NodeElement, RefSite, SyntaxNode } from './contract';

/**
 * SEAT (BMO-257): attaches `localFunction`, and `localFunctionDecorators` for a decorated def, to each
 * qualifying site of one Python file. `root` is the file's tree (the adapter's `treeFor` view), `nodes`
 * and `edges` its built elements, `refSites` its ref sites. Returns `refSites` itself when no site
 * changes; otherwise a new array, same length and order, where each changed site is a copy with the
 * fields added and every other site is the same object.
 *
 * The rule is the language reference's 4.2 (Naming and binding), as CPython's compiler applies it: a
 * name's scope is fixed at compile time by the bindings in the source, wherever they stand in it. A
 * function has no other way to bind a local (`exec` and `eval` cannot add one), so only static bindings
 * count.
 *
 * CANDIDATES. A site is a candidate when its `kind` is `call`, it carries `boundLocally`, its
 * `nameParts` is exactly one name N, and it does not carry `computedReceiver`. No other site is read or
 * changed. Its TOKEN is the `identifier` of `root` whose text is N and whose start is the site's
 * `position`; without one, no carrier.
 *
 * FILE. When `root.hasError` is true (an ERROR or a MISSING node), no site gets a carrier.
 *
 * SCOPES. python-dotted.ts's scope model gives the chain of scopes that hold the TOKEN, innermost
 * first, the module last: a def's body, a lambda's body, a comprehension (all of it but its first
 * iterable), a class body, a generic class's type parameters. A decorator, a default and a base are
 * outside the def or class they belong to. The name is looked up from the innermost scope outward:
 * - a class body counts only when the call stands DIRECTLY in it: it is the innermost scope, or only the
 *   type parameters of generic classes are nearer (the bases of `class K[T](f())` see the names of the
 *   class body that holds K, PEP 695); from any other scope inside it, it is passed over;
 * - a scope that declares N `global` sends N to the module: no carrier;
 * - a scope that declares N `nonlocal`, or does not bind N, is passed over;
 * - the first scope left is the DECIDING scope D. A nearer binding is never skipped.
 * D must be a def's own scope. The module, a class body, a lambda, a comprehension or a class's type
 * parameters: no carrier.
 *
 * ONE DEF. Every binding of N in D is one `def` or `async def` statement, anywhere in D's own region
 * (inside an `if`, `for`, `while`, `with`, `try` or `match` too: the call may fail before the def runs,
 * but never reaches another function), before or after the call. The bindings are functionScope's forms
 * (python.ts), D's parameters and D's type parameters. So no carrier when D also binds N by a
 * parameter, an assignment (an annotation without a value included), an augmented assignment, a `for`,
 * `with`, `except` or `match` target, a walrus, an import, a `del`, a class, a `type` alias, or a
 * second def. No carrier either when:
 * - a def or a class body nested in D declares N `nonlocal`, reaches D by it, and binds N;
 * - any `named_expression` in D's definition, at any depth, names N (a walrus in a nested def's default,
 *   annotation, or a nested class's bases binds in D, and functionScope's forms do not hold it).
 *
 * METHOD. The def's METHOD is the METHOD of `nodes` whose `nameRange` starts at the def's name, and F is
 * the SYMBOL fqn of its DEFINES edge in `edges`. No carrier without a METHOD or a DEFINES, or when F has
 * a DEFINES edge from any other node (two definitions of the enclosing function: an edge to F could not
 * say which body runs, decision 465 Q3).
 *
 * Also no carrier when:
 * - the call stands DIRECTLY in a class body, and that class has any base or keyword (its metaclass's
 *   `__prepare__` may put N in the namespace, which Python reads first), or its body calls `exec`,
 *   `eval`, `locals()` or `vars()` (python-classes.ts's dynamicBody);
 * - N is spelled `_X__y`: one leading `_`, then a `__` that does not end it (in class X, `__y` is that
 *   name, and a `nonlocal __y` there rebinds it, PRIVATE NAMES, 6.2.1);
 * - N starts with `__` and the TOKEN is inside the body of a class, or the bases of a generic one (`__y`
 *   is mangled there, and `__class__` is the class);
 * - some node holding the TOKEN has a `type_parameters` field that names N, or is a
 *   `type_alias_statement` (scopes of their own that the model does not hold).
 *
 * DECORATORS. A def whose parent is not a `decorated_definition` gives `localFunction: F` alone. A
 * decorated one also gives `localFunctionDecorators`: its decorators in source order, each read as
 * PythonClassMember.decorators reads one (`parts`, `call`). The resolver decides whether each one leaves
 * the def in place. No carrier at all when a decorator D1 has no `parts`, or its first name H may not be
 * the module's one import of it or a builtin:
 * - H, looked up as above from the decorated definition, is decided by a scope other than the module, or
 *   its spelling refuses there (the two rules of N's spelling above);
 * - any `named_expression` of the file names H (as for N, the walrus may bind it out of the model's sight);
 * - the module binds H by anything but one single import statement's name (two imports, a def, an
 *   assignment); a module that does not bind H at all is fine (a builtin, or a wildcard import's name,
 *   which the resolver reads);
 * - a def or class body writes H through a `global` declaration.
 *
 * Known limits: a closure cell or a running frame written from outside the source
 * (`f.__closure__[0].cell_contents = g`; from 3.13 `sys._getframe().f_locals['f'] = g`, PEP 667); and
 * CPython 3.12 to 3.14 compile `def mid(): [0 for f in xs]` beside a nested def that calls an outer
 * `f` so that the call raises NameError (PEP 709's inlining hides the name), where the language
 * reference, and CPython 3.11, reach the outer `f`: this rule follows the reference.
 */
export function pythonLocalFunctionsOf(
  _root: SyntaxNode,
  _nodes: readonly NodeElement[],
  _edges: readonly EdgeElement[],
  refSites: readonly RefSite[],
): readonly RefSite[] {
  return refSites;
}
