// C-EXTRACT, what only a Python file gives: its class statements (ExtractedFile.pythonClasses) and the
// newest syntax form it uses (ExtractedFile.pythonFloor). Types only; see ../contract.ts.

/**
 * The class statements of one Python file (ExtractedFile.pythonClasses, BMO-244 part 1, controller
 * decisions 432 and 437): what a resolver needs to walk a class's MRO and to find the classes that
 * may derive from it, read from the source alone. python-classes.ts states each rule in full.
 */
export interface PythonClasses {
  /**
   * One entry per `class_definition` node of the tree with a `name` field, at ANY depth (in a
   * function, in a class, in a class in a function, inside an ERROR node), in pre-order: a class
   * comes before the classes inside it.
   */
  readonly classes: readonly PythonClass[];
  /**
   * The renamed imports of the file at any depth, in source order: one entry per `aliased_import`
   * of an `import_from_statement` (`from m import C as K`, `from . import C as K`) whose `name` is a
   * dotted name of ONE identifier N and whose `alias` A is an identifier other than N:
   * `{ imported: N, local: A }`. A whole-module `import a.b as c` gives none (it binds a module).
   */
  readonly renames: readonly PythonRename[];
  /**
   * The module-level names whose value the source names a class for (BMO-265, controller decision 506):
   * one entry per name with some `parts`, in the order they are first bound. Absent, never empty, when
   * there is none. python-receivers.ts states the rules.
   */
  readonly variables?: readonly PythonVariable[];
  /**
   * The module-level functions whose annotations say that they give back what they are given (BMO-271,
   * controller decision 526), in source order, so that a class under such a decorator keeps its name.
   * Absent, never empty, when there is none. python-decorators.ts states the rule.
   */
  readonly givesBack?: readonly PythonGivesBack[];
  /**
   * `true` when the file says that it is run as a script: it has a script-only block, the one
   * `is_main_only` names (`if __name__ == '__main__':`, controller decision 164b). Absent otherwise.
   */
  readonly script?: true;
}

/** A function f that gives back the class it decorates (PythonClasses.givesBack); never without a form. */
export interface PythonGivesBack {
  readonly name: string;
  /** `true` when `@f` does. */
  readonly bare?: true;
  /** `true` when `@f(..)` does. */
  readonly called?: true;
}

/** An import statement's binding inside a function, as RefSite.importBinding and `aliased` spell it. */
export interface PythonLocalImport {
  readonly module: string;
  readonly relativeDepth: number;
  readonly imported?: string;
  readonly local: string;
  readonly reexport?: true;
  readonly aliased?: true;
}

/**
 * One thing a name read can reach (RefSite.reaches, PythonClassBase.reaches). `fqn`: the SYMBOL of the def,
 * class or variable bound there. `binding`: what the import statement there binds; `imported` is `*` for a
 * wildcard, which may bind the name or not. `builtin`: Python's builtin of that name, which has no position.
 * None of the three: a binding with no SYMBOL (a loop variable).
 * `import a.x` binds `a`, the package's one module object, and adds `x` to it. Such imports of one package add
 * up: they are one target, and none hides another.
 */
export interface PythonReach {
  /** The start of the token that binds the name; of an import, its `import` site's `position`. */
  readonly position?: { readonly row: number; readonly column: number };
  readonly fqn?: string;
  readonly binding?: PythonLocalImport;
  readonly builtin?: true;
  /** Bound where an import of the name failed (decision 166): reached only when that import is not found. */
  readonly fallback?: true;
  /** The `position` of each wildcard that ran after it: with one that gives the name, it is not reached. */
  readonly unless?: readonly { readonly row: number; readonly column: number }[];
}

/**
 * One value an expression may hold, as the source names its class (RefSite.pythonReceiver and
 * PythonVariable, BMO-265, controller decision 506). `{}`: a value whose class the source does not name.
 */
export interface PythonValueType {
  /** The dotted name that is called or annotated, outermost first (`['m', 'C']` for `m.C`). */
  readonly parts?: readonly string[];
  /** `true` exactly when the value is the call `parts(...)` itself; absent for an annotation. */
  readonly exact?: true;
  /**
   * `true` exactly when the value is what the name `parts` itself holds (`S = Style`, or the `Style` of
   * `Style.parse()`; BMO-271, controller decision 526): neither called nor annotated. `parts[0]` is then
   * bound by an import or a class statement of the file.
   */
  readonly named?: true;
  /**
   * Beside `named`, when a class statement binds `parts[0]` in a function, or in the module beside another
   * binding of the name: the `position` of its PythonClass entry.
   */
  readonly classAt?: PythonClass['position'];
  /**
   * On an annotation `W[...]` whose name W ends in Optional, Union, Annotated, Final, ClassVar, `type` or
   * Type: the values its arguments name (the first argument's alone, except for Union). `parts` names W,
   * which the reader must find to be `typing`'s or the builtin `type`.
   */
  readonly args?: readonly PythonValueType[];
  /**
   * The import that binds `parts[0]` in a function; absent when the name is the module's, unless the
   * value is `named` and something other than an import binds the name there too.
   */
  readonly binding?: PythonLocalImport;
  /** Beside `exact` or `named`: what the name's annotation says, for when `parts` is no class. */
  readonly declared?: readonly PythonValueType[];
}

/** A module-level name of a Python file and the values it may hold (PythonClasses.variables). */
export interface PythonVariable {
  readonly name: string;
  readonly types: readonly PythonValueType[];
  /** The attributes the file writes on the name (`x.m = f`): each hides a method. Absent when none. */
  readonly writes?: readonly string[];
}

/** One renamed `from` import (PythonClasses.renames). */
export interface PythonRename {
  readonly imported: string;
  readonly local: string;
}

/** One class statement (PythonClasses.classes). */
export interface PythonClass {
  /** The class's name: its `name` field's text. */
  readonly name: string;
  /** The start of the class's `name` token, 0-based, as a RefSite's `position`. */
  readonly position: { readonly row: number; readonly column: number };
  /**
   * The fqn of the SYMBOL that the extraction's TYPE_DECL node DEFINES when that node's `nameRange`
   * starts at `position`; absent when the extraction declares no TYPE_DECL there.
   */
  readonly typeFqn?: string;
  /**
   * The innermost enclosing scope of the statement: `function` when the nearest enclosing
   * `function_definition` or `lambda` is nearer than the nearest enclosing `class_definition`;
   * `class` when the nearest enclosing `class_definition` is nearer (its body holds the statement,
   * compound blocks included); `module` when neither encloses it (compound blocks at module level
   * included).
   */
  readonly container: 'module' | 'class' | 'function';
  /**
   * `true` when the class statement's node (the `decorated_definition` when it is decorated) has an
   * error (an ERROR or MISSING node within it), or an ERROR node encloses it. A reader trusts no
   * other field of a damaged entry.
   */
  readonly damaged?: true;
  /** The class's decorators, in source order; `[]` when it has none. */
  readonly decorators: readonly PythonDecorator[];
  /**
   * One entry per named child of the `superclasses` field (`argument_list`), in source order, that
   * is not a `keyword_argument`, a `dictionary_splat` or a `comment`: so `*bases` gives an entry
   * with no `parts`. `[]` when the class has no `superclasses` field or no such child.
   */
  readonly bases: readonly PythonClassBase[];
  /**
   * The class's metaclass as written: the `value` of the first `keyword_argument` of `superclasses`
   * whose `name` is `metaclass`, read as a base is (no `site`; `boundLocally` by decision 278's
   * dotted-site rule, as a base's RefSite has it); else, when `superclasses` holds a
   * `dictionary_splat` (`**kw` may carry one), `{ subscript: false }` (no `parts`: unreadable);
   * else absent.
   */
  readonly metaclass?: PythonClassBase;
  /** Every binding of the class body's own scope, in source order (python-classes.ts states which). */
  readonly members: readonly PythonClassMember[];
  /**
   * Each attribute name some def of the class body writes through its first positional parameter
   * (python-classes.ts states the forms), once, in order of first write in the source.
   */
  readonly writes: readonly string[];
  /**
   * `true` when some def of the class body writes an attribute of its first positional parameter
   * whose name the source does not spell (python-classes.ts states the forms).
   */
  readonly dynamicWrites?: true;
  /**
   * Those of `writes` that may be written on the class itself (BMO-271, controller decision 526): by a
   * def whose first parameter may be the class (python-classes.ts states which). Absent when none.
   */
  readonly classWrites?: readonly string[];
  /** `true` when such a def makes a write that `dynamicWrites` counts. */
  readonly dynamicClassWrites?: true;
  /**
   * `true` when the class body's own scope calls `locals()` or `vars()` with no argument, or calls
   * `exec` or `eval`: a form that may bind class members no binding statement shows.
   */
  readonly dynamicBody?: true;
}

/**
 * One base or metaclass expression (PythonClass.bases, PythonClass.metaclass). `parts` is the
 * dotted name the expression is, outermost first (`m.Base` gives `['m', 'Base']`), or the dotted
 * name a `subscript` expression's `value` field is (`Generic[T]` gives `['Generic']`), every
 * segment a non-empty identifier (decision 118's dotted-name rule, as readBase reads a base); absent
 * for any other expression (a call, a splat, a parenthesised expression, a subscript of a subscript).
 */
export interface PythonClassBase {
  readonly parts?: readonly string[];
  /** `true` exactly when the expression is a `subscript` whose `value` gives `parts`. */
  readonly subscript: boolean;
  /**
   * The id of the extraction's `base` RefSite for this base, when it has one: the site whose
   * `nodeId` is the class's TYPE_DECL id and whose `position` is the start of `parts`' last
   * segment. Never on a metaclass.
   */
  readonly site?: string;
  /**
   * Copied from that RefSite's `boundLocally` (decision 278's dotted-site rule); absent without one. On
   * a metaclass, which has no RefSite, the same rule's own answer (BMO-256, controller decision 482).
   */
  readonly boundLocally?: true;
  /** Copied from that RefSite's `reaches` (loop 15, sprint 15H); absent without one. */
  readonly reaches?: readonly PythonReach[];
}

/** One decorator (PythonClass.decorators, PythonClassMember.decorators). */
export interface PythonDecorator {
  /**
   * The dotted name the decorator's expression is, outermost first, or, when the expression is a
   * `call`, the dotted name its `function` field is (`@lru_cache(maxsize=1)` gives `['lru_cache']`);
   * by the same dotted-name rule as PythonClassBase.parts. Absent for any other expression.
   */
  readonly parts?: readonly string[];
  /** `true` exactly when the decorator's expression is a `call`. */
  readonly call: boolean;
}

/** One binding of a class body's own scope (PythonClass.members). */
export interface PythonClassMember {
  /** The name bound, as written (never mangled). */
  readonly name: string;
  /**
   * `def`: a `function_definition`'s name (`async def` too, decorated or not). `class`: a
   * `class_definition`'s name. `import`: a name an import statement binds. `annotation`: an
   * annotated name with no value (`x: int`). `del`: a target of a `delete_statement`. `assign`: any
   * other binding (an assignment or augmented assignment target, an annotated assignment with a
   * value, a `for`, `with`, `except` or walrus target, a match capture, a `type` alias name).
   */
  readonly kind: 'def' | 'class' | 'import' | 'annotation' | 'del' | 'assign';
  /**
   * `true` when a compound statement of the class body's own scope (`if`, `for`, `while`, `try`,
   * `with`, `match`, any of their clauses) encloses the binding; `false` when the binding's
   * statement is a direct statement of the class body.
   */
  readonly conditional: boolean;
  /** `def` only: the definition's decorators, in source order (`[]` when none). */
  readonly decorators?: readonly PythonDecorator[];
  /**
   * `def` and `class` only: the fqn of the SYMBOL that the extraction's METHOD (`def`) or TYPE_DECL
   * (`class`) node whose `nameRange` starts at the name token DEFINES; absent when there is none.
   */
  readonly fqn?: string;
  /** `def` only: that METHOD node's id; absent when there is none. */
  readonly node?: string;
  /**
   * `def` only: the name of the definition's first parameter when it is positional and the body
   * never rebinds it (python-classes.ts states both); absent otherwise.
   */
  readonly receiver?: string;
  /**
   * `def` only, with a `receiver` only (BMO-256, controller decision 482): the METHOD ids of the defs
   * nested in this one, at any depth but not inside a nested class's body, in whose scope the
   * receiver's name is still this definition's parameter (python-classes.ts states the rule), in
   * pre-order. Never empty: absent when there is none.
   */
  readonly captures?: readonly string[];
  /**
   * `def` only (BMO-271, controller decision 526): the name is `__get__` and every value the definition
   * returns is a call of `super().__get__`, so a descriptor class gives what its base gives.
   */
  readonly superGet?: true;
}

/**
 * A Python syntax form that CPython 3.11's parser rejects (BMO-160 1a R5; decisions 322, 336):
 * - `type-parameters`, `type-alias`: PEP 695, What's New in Python 3.12;
 * - `fstring-nested-quote`, `fstring-backslash`, `fstring-comment`, `fstring-newline`,
 *   `fstring-nested-depth`: PEP 701, What's New in Python 3.12;
 * - `t-string`: PEP 750, What's New in Python 3.14;
 * - `except-without-parens`: PEP 758, What's New in Python 3.14;
 * - `comprehension-unpacking`: PEP 798, What's New in Python 3.15.
 */
export type FloorForm =
  | 'type-parameters'
  | 'type-alias'
  | 'fstring-nested-quote'
  | 'fstring-backslash'
  | 'fstring-comment'
  | 'fstring-newline'
  | 'fstring-nested-depth'
  | 't-string'
  | 'except-without-parens'
  | 'comprehension-unpacking';

/**
 * A file's Python floor (BMO-160 1a R5): `release` the highest release among its forms; `form` and
 * `at` those of the first form found in pre-order whose release is `release`. `at` is
 * `<line>:<column>` of the form's node, the line 1-based and the column 0-based in UTF-16 code units.
 */
export interface PythonFloor {
  readonly release: '3.12' | '3.14' | '3.15';
  readonly form: FloorForm;
  readonly at: string;
}
