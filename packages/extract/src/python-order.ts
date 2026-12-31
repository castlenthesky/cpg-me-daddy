// SEAT: the order in which Python binds a name. Nothing calls it yet.
import type { SyntaxNode } from './contract';
import type { BuiltElements } from './builder';

/**
 * SEAT: throws. `RefSite.reaches` (contract/ref-site.ts states the field) on each site of one
 * Python file whose first name has several bindings it may read, or only later ones, or that a class body
 * binds too (a base: that a class body binds).
 * `root` is the file's tree, `built` its elements. The I11 CALLS edge of such a call stays when it names the
 * one binding reached, and goes otherwise: the resolver writes the right one.
 *
 * WHICH BODY, by the language reference's 4.2.2. From the innermost scope that holds the name outward:
 * - a class body counts only for code that stands directly in it (a comprehension's first iterable does; the
 *   rest of it, a lambda and a def do not). When it binds the name, the read takes what the class holds at
 *   that moment; when that may be nothing, it takes the module's too, past every function between;
 * - a function, lambda or comprehension that binds the name: not this rule's, no field;
 * - else the module.
 *
 * WHEN. Code runs at once where it stands (a statement of the module or of a class body, a base, a
 * decorator, a default, a comprehension): it reads what the statements before it left. The
 * body of a def or a lambda runs later: it reads what the module ends with. An annotation is read late under
 * `from __future__ import annotations`, and the value of `type X = …` always is. Without the import it is read
 * at once up to Python 3.13 and late from 3.14 on (PEP 649), so it reaches what either of them reads. So does
 * what a generator expression does for each item: it runs when it is consumed, and its place does not say when.
 *
 * WHAT IS LEFT is read off the statement CFG (cfg/build.ts) of the module's or class's own statements: both
 * arms of an `if`, a loop's body or not, a `try` cut at any statement. A def, class, import or assignment
 * binds once its statement has run, so a base, a decorator and a default of `class T(T)` read the T before
 * it; a target of `with`, `case` and `:=` where it stands; `del` unbinds; an annotation with no value does
 * nothing; `from m import *` may bind any name. `TYPE_CHECKING` is false, and true for a `type` site and for
 * code that runs only then. What an `except ImportError` handler binds for the import that failed is marked
 * `fallback` (decision 166).
 *
 * What a class body of the module writes through `global` is there once the class statement has run. No
 * field for a name that a function writes so (it may run at any time), for a private name (`__x`), and for a
 * file with a syntax error.
 */
export function pythonOrderOf(_root: SyntaxNode, _built: BuiltElements): BuiltElements {
  throw new Error('SEAT: pythonOrderOf');
}
