// REAL (BMO-268, controller decision 520): the classes a JavaScript variable or field may hold, read from
// the values the file writes to it, for the calls made on it (`const x = new X(); x.m()`).
//
// VALUES. What an expression may hold, through parentheses, the last value of a chain (`a = b = v`), and
// each side of `c ? a : b`, `a || b` and `a ?? b`:
// - `new X(..)`: an X (ECMA-262 10.2.2). X is a name of the module, or the one class declaration a nearer
//   scope binds it to, one in a function only when it has no `extends` clause (its bases are not listed);
//   `new N.X(..)` with N a name of the module is the X of N. Not when the file gives that name another
//   value (`X = wrap(X)`);
// - a variable of the file: what it holds; `this` in a THIS REGION of a class (class-this.ts), or an ALIAS
//   of it (this-aliases.ts): one of that class; `this.f` and `v.f`: the field f of those;
// - an object literal that makes a variable: that OBJECT (assigned-functions.ts; BMO-272, decision 528), and
//   `Object.freeze(E)`, `Object.seal(E)`, `Object.assign(E, ..)` and `E.bind(..)` what E holds;
// - `null`, `undefined` and `void 0` add nothing: a call on one throws;
// - `a, b`: what b holds; `a ||= b` and `a ??= b`: what either holds;
// - `a && b` and `a &&= b`: what b holds, or UNKNOWN; `await v`: what v holds, or UNKNOWN;
// - a literal of a built-in K (decision 545: an array, a regex, a string or template, a number or bigint,
//   `true` or `false`): no object of the workspace, but one of K;
// - anything else is UNKNOWN.
// A variable holds the values of all its WRITES, wherever they stand: its declarators, its assignments
// and `||=`, `??=` and `&&=`. Any other write (a destructuring, a loop's variable, `x += 1`, `x++`) is
// UNKNOWN; a default (`(y = E) =>`, `{ y = E }`) is that and E. A parameter, a catch variable and an import are
// UNKNOWN beside what the file assigns to them; a class, a function and a name the file does not declare are no
// instance beside that. No order is read: a call before the first write throws.
//
// MAY-ALIASES (loop 13, sprint 13P). An UNKNOWN value does not take the others away: with `y = x; if (c) y =
// q()`, y is x or something the file does not tell. A receiver is told only when every value is. What the file
// writes on `y`, gives away through it, or keeps through it, it may do to each object y may be, so each has it.
//
// REACH (loop 13 decision 576, sprint 13Q; javascript-receivers/reach.ts). The same through what keeps an object:
// `y.f = x; y.f.m = v` writes m on x. The objects of a file are each `new`, object literal and array by where it
// stands, the `this` of each class, and each class, function and undeclared name. One keeps under a name all that
// is stored there: by a write, a literal's entry, a field definition, a copy (`...E`, `Object.assign`), or a `new`
// that gives it to the parameter a constructor stores. No order is read. What a name gives that nothing stores is
// an object the file does not tell (an accessor, a prototype, a base of another file), but for a class with no
// base that stays in the file, declares no such member and is patched by nobody: there it is undefined.
// - A name written on E is listed, never `certain`, under every object E may be. On an object the file does not
//   tell it is on each that some object other code has keeps under the name read (`p.f.m = v`).
// - Where the file tells every object E may be, no other object has the name: assigned-functions.ts then drops
//   what a write on any object would cost its OBJECTS (`told`). The entry under `*` goes too when each is an
//   OBJECT, an undeclared name or a literal that has no function but those: a function copied onto a function, a
//   class, an array or a `new` runs with it as `this`, which no name tells.
// - A field read beside another value (`x = x.f`, `if (c) x = y.f`) is each object it may be, told when all are
//   objects of classes the file spells.
// - An undeclared name given an object (`zz = o`, by a loop or a pattern too) is another name for it; one given an
//   object of its own is not.
// - A TOLD value written under a name on an object the file does not tell (a parameter, what a call hands back) is
//   on each class, function and prototype that other code has, and on the `this` of a class whose code gives it
//   away (loop 13 decision 580, sprint 13Q2). Where neither the object nor the value is told, nothing is read.
//   `module.exports` is an object of its own until the file gives it another.
// - `o[k] = v` writes any name: the entry `*`, with v when it is told. A number, a sum of numbers and a symbol are
//   no name that a call reads.
//
// THIS (loop 13 decision 580, sprint 13Q2). `this` in a call `this.N()` may be more than its class or OBJECT tells:
// the file writes N on that object through another name, or runs the function with another object, one that
// - keeps it (`{ run: o.run }`, `w.run = o.run`, a copy), or inherits it (`Object.create(o)`, `__proto__`,
//   `Object.setPrototypeOf`, a `new` of a class that keeps it, a class below); a property descriptor is not one;
// - is given to its `call`, `apply` or `bind`, to `Reflect.apply`, or beside it to an array method (`l.map(f, w)`).
// Where that gives N another answer, the site's `receiverType` is an owner of its own, `this.=` (`this~1.=` ..), one
// for each function or class and each N. typeMembers lists under it
// - the name '', once for each object `this` may be: `type` C# `open` and `settled` for a class C (`static` where
//   `this` is C itself); each OBJECT, instance or prototype that has the function and a name N; one with no `type`
//   (or an N with neither `type` nor `fqn`) when the file does not tell. An object with no N, inherited ones too,
//   is left out: the call throws on it. The last also stands where one of them, o itself too, may have an N that
//   the file does not tell: from a copy, a prototype, descriptors or a computed name, or as the prototype of an
//   object the file does not tell; and where the function is stored on an object the file does not tell. With o
//   alone nothing is listed, and o's N answers as before;
// - N and `*`: what is written there, as under an INSTANCE, and what any other object that `this` may be has as N.
//
// SITES. A `call` site `e.m()` carries what e holds, when nothing in it is UNKNOWN: one class as
// `receiverType`, with the fields in between as `receiverPath`; several classes, with no field in
// between, as `receiverTypes`; and, for e a variable, literals of one built-in K alone, with no field in
// between, as `receiverBuiltin` K (decision 545). `receiverOpen` beside a path read from `this`: the object may be of a class
// that extends it (decision 532). Not when the file writes m (or a name it does not tell) on the variable e
// names, or on another variable that holds the same object, and e may hold what is no INSTANCE; nor on
// a site that already has a `receiverObject` or a `thisMethod`, nor on `self.m()`, self an ALIAS: that is the
// call `this.m()`. What the file writes on the variable an OBJECT's own literal makes is in that OBJECT's
// entries instead.
//
// INSTANCES (decision 532c). Where the file writes a name on what one `new X()` made, through any variable,
// alias or literal that holds it or may hold it, or gives the object to code no rule here follows, the object is
// an INSTANCE: an owner named by the first variable it is given (`f().x.=`, `new.=` for none, `~1` after a name
// taken).
// `type` and `receiverType` name it in the place of X where the name read next is one written on it (or `*`),
// or where it is GIVEN. typeMembers lists under it
// - the name '': `type` X as spelled, `settled` unless the object is GIVEN: an argument of a call, returned (by an
//   arrow with no block too), yielded, exported, an element of an array that is written out, gone through or
//   called on, a property `Object.values` or `Object.entries` reads, or kept in two fields, properties or
//   constructor arguments. A return gives it to every reader but the calls in the body of the function that makes
//   it and returns it: those have run by then (loop 13 decision 576). The same `new` may so have two owners;
// - each name written on it, one entry per value, its `fqn`, `type` and `path` as an OBJECT's entry has them,
//   none of them for an UNKNOWN one; `*` for a name the file does not tell, which may be any
//   name. A function written there DEFINES a SYMBOL named by the words (`f().x.m().`). `certain` when the
//   object written on can be no other and no code can read the name on it first: in the statement list of the
//   `new`, with nothing that may run other
//   code after the object was first handed on (kept, given, or made in a statement that keeps something),
//   no `delete` of the name in the file, and no `this` (nor an ALIAS of it) given to the constructor, which
//   may keep the object in a field of it and call back. A null, a number and the like are left out.
//
// WRITES THROUGH A FIELD. `E.f.m = v`, E an object of the class C or an OBJECT, and the same through a variable
// that holds E.f: the name `f.m` under the owner of E's fields (`C#=`, `o.`), with one entry per value as above,
// `certain` when the constructor always stores f and then the name, and stores f nowhere else. `f()` there:
// what f holds is GIVEN. When E is UNKNOWN (a parameter included), `f.m` under `*=`, and `m` under `*`.
//
// FIELD VALUES (`ExtractedFile.typeMembers`, after every other entry). For a class C with SYMBOL `C#` (or with
// a base and no name, `class~1#`, counted in the file), the owner `C#=` lists each instance field f that C declares or writes on `this` or an ALIAS of it: an entry per class its
// writes store, with `type` as `receiverType` spells it and `path`, the fields read from it; one with neither `type` nor `nullable` when a
// write is UNKNOWN; one with `nullable` when all it is given is null or undefined. `certain` and `settled`
// are TypeMember's, a field's own definition being a CERTAIN write. The name `*` is every name: `this[k] =
// v`, and `Object.assign(this, v)`. The owner `*=` lists the names the file gives a value other than null
// on anything but a class's `this`, a class or function itself, a variable that only holds an object or
// array literal or a function, the CommonJS exports, and a name the file does not declare.
// `Object.assign`, `Object.defineProperty`, `Object.defineProperties`, `Object.setPrototypeOf` and
// `Reflect.set` write the names they spell out on their first argument, else every name.
//
// A file whose tree is damaged, that calls `eval` by that name or that has a `with` has no SITES, and lists
// `*` alone for each class.
//
// Known limits: a constructor that returns another object; `this` that a class's code gives away, stores or
// returns, for each `new` of the class (loop 13 decision 576); an element of an array, which is an object the file
// does not tell; a method of a class, or of a constructor function's prototype, taken off it; `F.prototype = o`;
// a class given to code that writes on its prototype; `this[k] = v` in a class; `exports[k] = v`; what is stored
// under a computed name on an object the file does not tell; `z.m = v` where it tells neither z nor v; what a
// function of another file writes on the `this` it is given; `o[k] = () => ..`, a function with no METHOD; and
// `globalThis.zz = o` for the name zz.

import type { RefSite, SyntaxNode, ThisAliases, TypeMember } from './contract';
import { settlingOf } from './javascript-receivers/instances';
import {
  fieldValuesOf,
  heldAtOf,
  sitesOf,
  valueOf,
  writtenOn,
} from './javascript-receivers/members';
import { ANY, readingOf } from './javascript-receivers/reading';
import { walk } from './javascript-receivers/walk';
import type { FileObjects, HeldAt } from './object-shapes';

export interface JavaScriptReceivers {
  readonly refSites: readonly RefSite[];
  /** The FIELD VALUES. */
  readonly values: readonly TypeMember[];
  /** What the expressions it was asked for hold. */
  readonly heldAt: HeldAt;
  /** Where the file writes on objects listed here, each under its own name; true when each is an OBJECT or a global. */
  readonly told: ReadonlyMap<number, boolean>;
  /** The owner of what some calls `this.N()` read, by their site. */
  readonly thisAt: ReadonlyMap<number, string>;
}

/**
 * The receivers of the JavaScript file `root`. `typeFqnAt` holds each class declaration's SYMBOL by the
 * start of its name.
 */
export function javascriptReceiversOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  typeFqnAt: ReadonlyMap<string, string>,
  aliases: ThisAliases = new Map(),
  file: FileObjects,
): JavaScriptReceivers {
  // Code in a damaged part of the tree, or that `eval` runs, may write what the rest reads.
  const opaque = {
    refSites,
    values: [...typeFqnAt.values(), ...file.unnamed.values()].map((fqn) => valueOf(fqn, ANY)),
    heldAt: new Map(),
    told: new Map(),
    thisAt: new Map(),
  };
  if (root.hasError === true) return opaque;
  const reading = readingOf(root, refSites, typeFqnAt, aliases, file);
  walk(reading, root);
  if (reading.isOpaque) return opaque;
  const ctx = settlingOf(reading, refSites);
  // In this order: each may name an INSTANCE, and `writtenOn` lists those named.
  const sites = sitesOf(ctx, refSites);
  const values = fieldValuesOf(ctx);
  const heldAt = heldAtOf(ctx);
  const all = [...values, ...writtenOn(ctx)];
  return { refSites: sites, values: all, heldAt, told: ctx.told, thisAt: ctx.thisAt };
}

/** `site`, a call `this.N()`, read from `owner` where its class or OBJECT answered it. */
export function readFrom(site: RefSite, owner: string | undefined): RefSite {
  const { thisMethod, thisMethodOpen: _open, receiverObject, receiverType, ...bare } = site;
  const isAnswered = thisMethod ?? receiverObject ?? receiverType;
  if (owner === undefined || isAnswered === undefined) return site;
  return { ...bare, receiverType: owner };
}
