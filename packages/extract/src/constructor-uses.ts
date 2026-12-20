// SEAT (BMO-272, controller decision 530; TypeScript, TSX and JavaScript): what a file does with each class
// it declares or imports, so that a reader of every file's entries knows all that a class's constructor is
// ever given (`constructor(p) { this.F = p; }`, `new C(x)`). Read from the syntax tree alone, in the walk of
// assigned-functions.ts.
//
// A NAMED CLASS is what an expression names, through parentheses and casts, where no nearer scope binds it:
// - a class declaration of the file, by its name: owner `C#new`, C# its SYMBOL, and name ``;
// - `this` in a static member of a class (class-this.ts) and `this.constructor` in any other: that class or
//   one that extends it: owner `C#new`, name `this`;
// - an import X of the name N, and `NS.N`, NS a whole module or a default import: name N (`default` for a
//   whole module itself, which a CommonJS class may be), with `by` the words of the code. The owner is the
//   MODULE's: `*new/` and the last part of a relative specifier, less a code file's extension and a `.d`
//   (`` for `.` and `..`), so that the file it names has that part in its path, less the same; `*new` for any
//   other specifier.
//
// USES (`ExtractedFile.typeMembers`, under that owner; each name below follows the class's name):
// - `new C(a, b)`: `(0)` and `(1)`, each with the value TypeMember's `type`, `path`, `named` or `fqn` tells,
//   or with none of them when the file does not tell; `null` and `undefined` add nothing, since a call on
//   one throws. A spread at place i is `(+)` with `path` [i]: no argument from there on is told;
// - `class S extends C`: `()` with `type` S#. What S gives its base is S's own: owner `S#super`, the
//   arguments of each `super(..)` as above, and the name `super` when S writes a constructor (one that does
//   not passes on all it is given). A class with no SYMBOL gives C its arguments as `new C(..)` does;
// - no more than a READ: a property of the class but `bind`, a call, `instanceof` and the other comparisons,
//   `typeof` and `!`, a statement of its own, an export the file's table lists, and every type;
// - ESCAPES, the class's name alone: any other use (an argument, another variable, an element of JSX, a
//   decorator's class), after which other code may construct it with anything. In a damaged part of the
//   file every name it spells ESCAPES, and every class when the file calls `eval` or has a `with`.
// `x.constructor`, x no such `this` and no function, may be any class. With a use that is more than a READ, of
// its own or of a local variable given it (`const { constructor: K } = x` too): owner `*new`, name ``.
// `new.target` in a constructor is `this.constructor`.
//
// MODULES, under the MODULE's owner too:
// - `*`, `by` the module's specifier: every class the module exports ESCAPES (`import('m')`, a `require('m')`
//   that is no import, `f(NS)`); with `type` N, when the file exports the whole module as N: unless N is
//   the class itself (`exports.N = require('m')`);
// - RE-EXPORTS, `by` the specifier too: `N=` with `type` M for what the file exports as M of the module's
//   name N, and `*=` for every name of it (`export * from 'm'`, `module.exports = require('m')`).

import type { BuiltElements } from './builder';
import type { ModuleExports, RefSite, SyntaxNode, TypeMember } from './contract';
import type { ScopePath } from './local-functions';
import type { Told } from './object-shapes';

/** Where the walk is. */
type Place = object;

/** An entry, and the node whose value only javascript-receivers.ts can read. */
export interface Use {
  readonly member: TypeMember;
  readonly node?: SyntaxNode | undefined;
}

/** What the walk knows where it stands. */
export interface UseNames {
  readonly scopes: ScopePath;
  /** Each class declaration's SYMBOL, by the start of its name. */
  readonly classAt: ReadonlyMap<string, string>;
  readonly valueOf: (node: SyntaxNode) => {
    readonly told?: Told;
    readonly declared?: string | undefined;
    readonly wanted?: SyntaxNode;
  };
}

export interface ConstructorUses {
  /** Reads `node`, whose scopes are entered; gives what `leave` takes after its children. */
  readonly enter: (node: SyntaxNode) => Place;
  readonly leave: (place: Place) => void;
  readonly uses: () => readonly Use[];
}

/** SEAT: tells no use. */
export function constructorUsesOf(
  _root: SyntaxNode,
  _built: BuiltElements,
  _names: UseNames,
): ConstructorUses {
  return { enter: () => ({}), leave: () => {}, uses: () => [] };
}

/** SEAT: the RE-EXPORTS of a file, and the whole modules it exports; none yet. */
export function reexportsOf(
  _table: ModuleExports | undefined,
  _refSites: readonly RefSite[],
): readonly TypeMember[] {
  return [];
}
