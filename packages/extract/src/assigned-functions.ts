// SEAT (BMO-263 and BMO-250, controller decisions 514a to 514h; TypeScript, TSX and JavaScript): the
// functions code stores on a property of something the file names (`app.use = function () {}`,
// `X.prototype.m = ..`, `exports.p = ..`), read from the syntax tree alone.
//
// PLACES. An OWNER is a name that one declaration of the module's top level binds, which is no import and
// is never assigned again: a function, a class, or a variable given an object of its own there (an object
// or array literal, a function, a class, `new`, a call). A PLACE is an owner's SYMBOL and one of two
// member sets: the object's own (`static: true`) or its prototype's (`static: false`). In an expression,
// through parentheses and casts, where no nearer scope binds the name:
// - `O` is the owner O itself and `O.prototype` its prototype;
// - `exports` and `module.exports` are the module itself (the MODULE's SYMBOL) in a file that has no
//   import or export statement and declares neither name. When one top-level statement or variable holds
//   the file's only `module.exports = V`, `module.exports` is the owner V names (or the variable that
//   `= V` initializes), else the module, and `exports` is that too only when the same chain assigns it;
//   with any other write of either, both are nothing;
// - `this` in a function stored on a place (`P[k] = V` too; not an arrow) is that place, and nothing
//   when the function is stored on two owners; in a top-level function F whose `F.prototype` the file
//   names, it is F's prototype. An arrow function keeps the `this` around it; every other function, an
//   object's method and a class have their own.
//
// WRITES. `P.m = V` and `P['m'] = V` on a place P, V the last value of a chain (`P.m = Q.n = V`):
// - V a function expression, a generator or an arrow: m may hold V's METHOD;
// - V the name of an owner that is a declared function (`const f = () => ..` is one): m may hold it;
// - V no call can run (an object or array literal, a number, a string, `null`, `void 0`): not a write;
// - UNKNOWN: any other V, and m written another way: an operator assignment, an update, a destructuring
//   or `for` target, `Object.defineProperty(P, 'm', ..)`, and a key of an object literal that P's
//   variable or `O.prototype` is given, or that a call takes beside P as its first argument.
// After `O.prototype = V` (V no literal and no `Object.create(..)`), and after `Object.assign(P, V)` with
// V no literal, every name of that place is UNKNOWN as well. `P[k] = V`, a spread and a computed key
// are not read (decision 514g), nor is what any other call does with an object it is given.
//
// SYMBOLS. A stored function's METHOD DEFINES a SYMBOL named by the path the code spells, the last target
// of a chain deciding it: `app.use().`, `View.prototype.render().`, `exports.parse().`; for a class C the
// class member `C#m().`. `this` is spelled as its place. A name already taken gets `m~1`: a call may run
// either function, so each has its own SYMBOL, where a repeated declaration shares one (I7). The kind is
// `function` on an object or the module, `method` on a prototype or a class.
//
// MEMBERS (`ExtractedFile.typeMembers`). Per place and name, in order of first write: one `method` entry
// per function m may hold, each with its `fqn`; with an UNKNOWN write, one `property` entry with
// `overwritten` and no `fqn` (left out when no function is stored under m and the owner is no class).
//
// ELSEWHERE (the same channel, typeFqn `*`, sorted). A function stored on P runs with another `this`
// when it is copied to another object, and that object's m is what its `this.m()` reads (decision
// 514d). Listed are the names such an object may hold:
// - m of a write `X.m = V` that a call could run, X no place: not a global, not `this` in a class, and
//   not a local variable that holds an object made there, unless something is copied onto it;
// - the keys of an object literal that spreads a SHARED object: a place, or what a `require` or an import
//   gives, Node's own modules aside;
// - for a GROUP of two shared objects or more that one copy brings together, the names the file writes on
//   each of them that is a place; and, for each that stands beside one of another file or a package,
//   whose names are not known here, the path of its own module (`./lib/app`: relative to the workspace,
//   no extension), which stands for every name. No path is known for a module named by a bare specifier
//   (a package, an alias), so none is listed. A copy is a literal's spreads, or a call with a shared object after its
//   first argument: its group is those and the first argument's, when that is shared; a local variable
//   that holds an object made there gathers the groups of all its calls. `Object.setPrototypeOf` copies
//   nothing, nor does a call whose first argument is a string or a number.
//
// SITES. `RefSite.receiverObject` (and `receiverStatic` on an object's own members) on a `call`:
// `this.m()` where `this` is a place, and `P.m()` and `new O().m()` where the file writes m there; never
// beside a `receiverType`, which names a declared type.

import type { WorkspacePath } from '@cpg/model';
import type { BuiltElements } from './builder';
import type { SyntaxNode, TypeMember } from './contract';

/** What the pass adds to a file. */
export interface AssignedFunctions {
  /** The file's elements with the SYMBOLs, the DEFINES edges and the sites' `receiverObject` added. */
  readonly built: BuiltElements;
  readonly members: readonly TypeMember[];
}

/** SEAT: the pass the header specifies. Not wired in extractor.ts yet. */
export function assignedFunctionsOf(
  _path: WorkspacePath,
  _language: string,
  _root: SyntaxNode,
  _walked: BuiltElements,
): AssignedFunctions {
  throw new Error('SEAT: assignedFunctionsOf is not implemented (BMO-263)');
}
