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
// - None at the top level of a script, whose functions are globals of the page. A module has an import or
//   export statement, `import.meta`, a top-level `require(..)` or write to `exports` or `module.exports`,
//   or a `.mjs`, `.cjs`, `.mts` or `.cts` name. A function in a function is no global, in a script too.
// - A `#m` with a decorator is not marked: the decorator is given the method.
//
// Python, for a function in a function, and for one whose name starts with `_` and is neither `_` nor a dunder:
// - A comment names nothing. A string does name a `_f` (`getattr(o, "_f")`), and no other.
// - None in a file that lists names or runs text (`dir(`, `vars(`, `globals(`, `locals(`, `getmembers(`,
//   `eval(`, `exec(`, `__dict__`), or gives a class a `metaclass=` but `type` or `ABCMeta`, which is handed
//   every method: it may reach any.
//
// MODULE.private_names, on a Python file's MODULE, when there is one: the names that start with `_`, but `_`
// and dunders, that the file writes in code or in a string where no function of it is declared, sorted by
// code unit. `_on_*` is the start of a name the file may build or look for when it runs: a word of a string
// that ends in `_`, that a value, another string or `*` follows (`"_on%s"`, `f"_on{x}"`, `"_on" + x`), or that
// `startswith(` asks for, and that no value comes before (`f"{key}_{n}"`). `_*`, any such name, is there only
// for a `_` that something follows, in a file that also reads an attribute by a name it works out (`getattr(`,
// `attrgetter(`, `methodcaller(`, or one that lists names).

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
