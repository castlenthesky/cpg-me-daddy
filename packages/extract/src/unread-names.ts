// Which functions of a file no code of it names (loop 13 decision 625), read from the file's own tokens:
// what `cpg analyze`'s unused-function asks beside CALLS and REFERENCES. Worked out from the one file, so
// a watch says what a fresh index says.
//
// METHOD.name_unread, true, on a METHOD that DEFINES a SYMBOL and is not `inline`, when no code of the file
// writes its name but where the file declares a function of that name (itself, its overloads, another one).
// Absent on every other METHOD: absent says nothing.
//
// TypeScript, TSX and JavaScript, for a function declaration or a `const` function that is not exported, and
// for a `#m()` method:
// - A comment, a string, a regular expression, JSX text, a label and a property's own name (`o.f`, `{ f: 1 }`)
//   read no variable. All other code does: `{ f }`, `<F />`, `typeof f` as a type, a template's `${f}`. Only
//   `#m` itself reads a `#m`, `#m in o` too.
// - Two texts do wherever they stand, since a comment may hold them: `@jsx f` and `@jsxFrag f`, and
//   `typeof f` (a JSDoc type). In a file with JSX, a function named as a JSX transform calls one (`h`, `jsx`,
//   `jsxs`, `jsxDEV`, `createElement`, `Fragment`) is read.
// - None in a file with damage in its tree, or whose code names `eval`.
// - None at the top level of a script, whose functions are globals of the page. A module has `import.meta`, a
//   `#!` line, a `.mjs`, `.cjs`, `.mts` or `.cts` name, or, as a statement at the top of the file, an import,
//   an export or a write to `exports` or `module.exports`. One under an `if` says that the file runs as a
//   script too, and `require(..)` says nothing: pages have it (Electron, RequireJS). A function in a function
//   is no global, in a script too.
// - A `#m` with a decorator is not marked: the decorator is given the method.
//
// Python, for a function in a function, and for one whose name starts with `_` and is neither `_` nor a dunder:
// - A comment names nothing. A string names every word in it (`getattr(o, "_f")`, `df.query("@f(x)")`).
// - None in a file that may reach any: one that lists names (`dir(`, `vars(`, `globals(`, `locals(`,
//   `__dir__(`, `getmembers(`, `getmembers_static(`, `classify_class_attrs(`, `__dict__`, `__globals__`,
//   `f_globals`, `f_locals`), runs text (`eval(`, `exec(`), or gives a class a `metaclass=` but `type` or
//   `ABCMeta`, which is handed every method.
//
// MODULE.private_names, on a Python file's MODULE, when there is one, sorted by code unit:
// - `_f`: a name that starts with `_`, but `_` and dunders, that code of the file writes where it declares no
//   function.
// - `_f*`: such a name in a string: the function `_f`, or any whose name starts so, since the file may build
//   the name or look for it when it runs (`"_on" + x`, `"_on" in x`, `x[:3] == "_on"`).
// - `_*`, any name that starts with `_`: a string has a `_` that something follows (`"_%s"`, `f"_{x}"`,
//   `"_" + x`) and no value comes before (`f"{key}_{x}"`), at the end of a path (`"mod._" + x`), or in a file
//   that may reach any or reads by a name it works out (`getattr(`, `getattr_static(`, `attrgetter(`,
//   `methodcaller(`, `__getattribute__(`, `resolve_name(`, `import_string(`).
// - `*`: the file may reach any, so any method of a class related to one of its own.

import type { EdgeElement, GrammarId, NodeElement, SyntaxNode } from './contract';

/** What a file says of the names of its functions. */
export interface UnreadNames {
  /** The ids of the METHODs with METHOD.name_unread. */
  readonly methods: ReadonlySet<string>;
  /** MODULE.private_names, empty for a file that is no Python. */
  readonly privateNames: readonly string[];
}

// SEAT (sprint 13U): says nothing yet.
export function unreadNamesIn(
  _path: string,
  _grammarId: GrammarId,
  _root: SyntaxNode,
  _nodes: readonly NodeElement[],
  _edges: readonly EdgeElement[],
): UnreadNames {
  return { methods: new Set(), privateNames: [] };
}
