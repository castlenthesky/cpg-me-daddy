// Python's typed receivers (BMO-265, controller decision 506): `RefSite.pythonReceiver` and
// `PythonClasses.variables` (C-EXTRACT), the classes the source names for the value of `x` in `x.m()`. A
// pure syntax pass wired in extractor.ts for the `python` grammar: no I/O, no cross-file knowledge.
import type { PythonVariable, RefSite, SyntaxNode } from './contract';

export interface PythonReceivers {
  readonly refSites: readonly RefSite[];
  readonly variables: readonly PythonVariable[];
}

/**
 * The rules. A file whose tree holds an error gets no carrier and no variable.
 *
 * VALUES(E), a list, in source order, duplicates removed:
 * - `(E)`: VALUES(E). `None`: nothing (a call on it raises). `(x := E)`: VALUES(E). `a or b`, `a and b`:
 *   both sides'. `a if c else b`: a's, then b's.
 * - A call whose callee is a dotted name N, or `N[...]`: `{ parts: N, exact: true }`, PLACED.
 * - A name x: the READ below. Anything else: `{}`.
 *
 * READ(x) at a place. The deciding scope is the language reference's 4.2 (as python-local-functions.ts);
 * it must be a function's or the module's, and no function or class body inside it may write x through
 * `nonlocal`, else `{}`. The bindings of x there are its parameters and every binding of the body; for
 * the module also those of every body that declares x `global`. `x: T` without a value is no binding: it
 * declares x, as `x: T = E` does. Each binding gives:
 * - a parameter with an annotation, and `except C as x` (a tuple of classes too): the ANNOTATION. It is
 *   that binding's alone: another binding of x does not take it. `*args`, `**kwargs` and `except*` give
 *   `{}`;
 * - `x = E` (chained too), `x: T = E` and `x := E`: VALUES(E); `del x`: nothing; any other binding (a
 *   loop, `with` or unpacking target, `+=`, an import, a def, a class, a match capture, a bare
 *   parameter): `{}`. Where x is declared (by this binding's own annotation, else by every one of
 *   the scope), a `{}` of these is the declared ANNOTATION, and an exact value carries it as `declared`.
 * When the bindings that count give no value, or there is none: the declared ANNOTATION, else `{}`; when
 * they are all `del`: `{}`.
 *
 * REACHING. When x is read in the body that binds it (not in a nested function, lambda, class body or
 * generator expression, which run later), the bindings that count are the last one that comes before the
 * read in a block that holds the read, those that come between the two, and those a loop around the
 * read brings back unless the loop's body binds x first. Never fewer than may reach the read: a branch
 * that returns, a `try` body in its `else`, and a value before a match capture count too. This is a reaching-definition analysis of one
 * function by its blocks alone. The REACHING_DEF edges are not read: they are absent when `tiers.cfg`
 * is off, and an answer must not depend on that. Any other read counts every binding.
 *
 * ANNOTATION: a dotted name gives `{ parts }`; a string is read as the annotation it holds; `A | B` gives
 * both; `None` nothing; `N[...]` gives `{ parts: N }`, with `args` for the wrappers (PythonValueType);
 * anything else, and a string that is no annotation (a bracket that never closes), `{}`.
 *
 * PLACED: a name whose first part is decided by the module stays as written; by a function where an import
 * is its only binding, it carries that `binding`; by anything else, a type parameter included, it is
 * `{}`.
 *
 * CARRIER: VALUES of the receiver, on a `call` site that calls an attribute of a name some binding other
 * than an import gives a value in its deciding scope, or of a computed receiver; only when some element
 * has `parts`. When `x.m = ...` is written anywhere with x decided by the same scope, the carrier is
 * `[{}]`, whatever x holds: an instance attribute hides a method (the language reference's 3.3.2).
 *
 * VARIABLES: READ(x) with every binding, for each name the module binds, when some element has `parts`;
 * `writes` holds the attributes m of every `x.m = ...` whose x the module decides.
 *
 * A value that takes more than MAX_STEPS bindings to read is `{}`. Known limits: an attribute written
 * through another name of the object or by `setattr`, and a module name another file assigns.
 */
// SEAT (BMO-265): no carrier and no variable.
export function pythonReceiversOf(
  _root: SyntaxNode,
  refSites: readonly RefSite[],
): PythonReceivers {
  return { refSites, variables: [] };
}
