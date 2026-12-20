// SEAT (BMO-268, controller decision 520): the classes a JavaScript variable or field may hold, read from
// the values the file writes to it, for the calls made on it (`const x = new X(); x.m()`).
//
// VALUES. What an expression may hold, through parentheses, the last value of a chain (`a = b = v`), and
// each side of `c ? a : b`, `a || b` and `a ?? b`:
// - `new X(..)`: an X (ECMA-262 10.2.2). X is a name of the module, or the one class declaration a nearer
//   scope binds it to, one in a function only when it has no `extends` clause (its bases are not listed);
//   `new N.X(..)` with N a name of the module is the X of N;
// - a variable of the file: what it holds; `this.f` in a THIS REGION of a class (class-this.ts): what the
//   field f of that class holds; `v.f`: the field f of what v holds;
// - `null`, `undefined` and `void 0` add nothing: a call on one throws;
// - anything else is UNKNOWN.
// A variable holds the values of all its WRITES, wherever they stand: its declarators, its assignments
// and `||=`, `??=` and `&&=`. Any other write (a destructuring, a loop's variable, `x += 1`, `x++`) is
// UNKNOWN, as is a parameter, a catch variable, and any variable of a file that calls `eval` or has a
// `with`. No order is read: a call before the first write throws.
// A field f of a class holds what the class's field definitions and every `this.f = V` give it; UNKNOWN
// when the file also writes `o.f` on anything but a class's `this`.
//
// SITES. A `call` site `e.m()` carries what e holds, when nothing in it is UNKNOWN: one class as
// `receiverType`, with the fields in between as `receiverPath`; several classes, with no field in
// between, as `receiverTypes`. Not when the file writes m on the variable e names, nor on a site that
// already has a `receiverObject` or a `thisMethod`.
//
// Known limits: a constructor that returns another object; a property written through another name of the
// object, by `o[k] = ..` or by `Object.assign`; a field that another file writes on an object it made
// itself; and a subclass that writes a base's field, which the base's own code then reads.

import type { RefSite, SyntaxNode, TypeMember } from './contract';

export interface JavaScriptReceivers {
  readonly refSites: readonly RefSite[];
  /** The classes each class field may hold; absent when the file does not tell. */
  readonly fields: ReadonlyMap<string, readonly string[]>;
}

/**
 * The receivers of the JavaScript file `root`. `typeFqnAt` holds each class declaration's SYMBOL by the
 * start of its name. SEAT: the sites unchanged and no field.
 */
export function javascriptReceiversOf(
  _root: SyntaxNode,
  refSites: readonly RefSite[],
  _typeFqnAt: ReadonlyMap<string, string>,
): JavaScriptReceivers {
  return { refSites, fields: new Map() };
}

/** `members` with the classes each field may hold: one entry per class, each with its `type`. SEAT. */
export function withFieldTypes(
  members: readonly TypeMember[],
  _fields: JavaScriptReceivers['fields'],
): readonly TypeMember[] {
  return members;
}
