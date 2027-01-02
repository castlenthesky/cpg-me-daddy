// C-EXTRACT, the result: one file's elements and ref sites, and what it declares for a resolver to read
// (members, bases, return types, augmentations, exports). The Python channel is in python.ts. Types only;
// see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { EdgeElement, NodeElement, SymbolElement } from './elements';
import type { PythonClasses, PythonFloor } from './python';
import type { RefSite } from './ref-site';
import type { BuiltinReceiver, TypeArgument } from './ref-vocabulary';
import type { GrammarId } from './syntax';

export interface ExtractedFile {
  readonly path: WorkspacePath;
  readonly grammarId: GrammarId;
  readonly revision_id: string;
  readonly nodes: readonly NodeElement[];
  readonly symbols: readonly SymbolElement[];
  readonly edges: readonly EdgeElement[];
  readonly refSites: readonly RefSite[];
  readonly stats: {
    readonly astNodesVisited: number;
    readonly structuralNodes: number;
    readonly expressionNodes: number;
    readonly lineCount: number;
  };
  /** sha256 of the normalized exported surface; U7 gates the cascade on it (ND-9). */
  readonly interfaceHash: string;
  /**
   * The names the file exports by statements of its own, not by `export ... from` (controller
   * decision 205, an amendment of this type): `LanguageAdapter.moduleExports` of its root (the
   * adapter's `treeFor` answer, decision 346c), the same object. Absent when the adapter has no such
   * hook (Python) or the root is an ERROR.
   */
  readonly exports?: ModuleExports;
  /**
   * The first damage in the file's parse tree, or its first misreading when that comes first,
   * `<line>:<column> <kind>` (syntax-error.ts): present exactly when `syntaxErrorOf(request.root,
   * adapter.misreadAt?.(request.root))` is defined, for every grammar, on the file of an `ok` and of a
   * `truncated` outcome. L5f, decisions 327 and 328b; the `misread` kind, D2 (decision 346d). Both read
   * the request's own root, never the adapter's `treeFor` view (decision 346c).
   */
  readonly syntaxError?: string;
  /** The adapter's `unextracted`, written as FILE.unextracted (loop 13 decision 630); no key when it has none. */
  readonly unextracted?: readonly string[];
  /**
   * The newest Python syntax form the file uses (python-floor.ts, BMO-160 1a R6): present exactly
   * when the extractor's grammar is `python` and `pythonFloorOf` of the extract's tree (the adapter's
   * `treeFor` answer, decision 346c) is defined, on the file of an `ok` and of a `truncated` outcome.
   * Report-only: it never reaches toWriteOp, the FILE row, a held file or a store.
   */
  readonly pythonFloor?: PythonFloor;
  /**
   * The members the file's classes and interfaces declare themselves (BMO-229 R1a, controller
   * decisions 378 and 379): for a TypeScript or TSX file, one entry per member declaration of each
   * class and interface TYPE_DECL (a class declaration, abstract or not; a class expression outside every
   * function too (loop 13 decision 617), and one in a function lists nothing), in source order: a method (an
   * overload signature or a method with or without a body, each its own entry), a method signature,
   * a field, a property signature, a constructor parameter property (a parameter with an
   * accessibility, `override` or `readonly` modifier; its fqn is its MEMBER's, decision 516), a get or set accessor. Constructors, index signatures,
   * call and construct signatures, static blocks and members with a computed name are not listed;
   * nor is anything a type inherits. A member whose name is a string (`'N'`, or computed, `['N']`) is
   * listed under N with no `fqn` or type field (BMO-174): it has no node, and a lookup that passed over
   * it would answer a base's N. Absent when the file lists no entry, and for Python. A non-graph
   * channel: it never reaches toWriteOp, elementDigest or a store.
   *
   * JavaScript (BMO-174, controller decisions 496 and 497): the same entries for each class
   * declaration's TYPE_DECL, with no type field (`type`, `typeBuiltin`, `elementType`,
   * `elementBuiltin`, `nullable`).
   *
   * JavaScript field values (BMO-268, decision 520), after every other entry, so a reader of a class's
   * members meets none: for a class declaration with SYMBOL `C#`, under the `typeFqn` `C#=`, what the
   * class's own code gives each instance field f it defines or writes on `this`, as entries of kind
   * `property` with `overwritten`: one per class X a `new X(..)` it is given names, with `type` X as
   * `RefSite.receiverType` spells it; one with neither `type` nor `nullable` when it may be given
   * anything else; one with `nullable` alone when it is only given `null` or `undefined`. `certain` and
   * `settled` as on an overwritten name, a field definition (its value absent too) being a CERTAIN write.
   * The name `*` stands for every name (`this[k] = v`, `Object.assign(this, v)`, and a file whose tree is
   * damaged, that calls `eval` or that has a `with`). Under the `typeFqn` `*=`, sorted: the names the file
   * gives a value other than null on an object that may be one of a class, but for a class's `this`.
   * javascript-receivers.ts states every rule.
   *
   * JavaScript types in comments (issue 125), after the field values, as entries of kind `property` with the type
   * fields of a TypeScript declaration and no `fqn`: under the `typeFqn` `C#:`, each instance field that a JSDoc
   * comment types, for a class declaration with SYMBOL `C#`; under `typedefOwner(path, T)` (@cpg/model), for each
   * `@typedef` T of the file's top level, the properties of an object type, and for any other type that names one, the
   * property `=` with that type. An object type in an object type is the `@typedef` `T/key`. A type is spelled as
   * in `JsdocReceiver`; `requiredName` with the module `''` is a `@typedef` of the file itself. jsdoc-view.ts states the
   * rules.
   *
   * Overwritten names (BMO-174, decisions 498 and 502; BMO-263, decision 516): after its declarations,
   * a class lists each name it OVERWRITES (`RefSite.thisMethod` defines it) in each placement where its
   * body declares no field or parameter property of that name, as entries of kind `property` with
   * `overwritten` and no type field. Each distinct function the writes may store gives one entry, with
   * its `fqn`, in order of first write. The last value V of a plain `this.N = V` stores: V's own METHOD,
   * for a function expression, a generator or an arrow that has one; the function a module-level function
   * declaration (or a variable given one) of the name V declares, for V a name no nearer scope binds;
   * the method Q of the class, for `this.Q` and `this.Q.bind(this, ..)`, when the class declares Q in
   * that placement as a method alone and never writes it. A V that no call can run (a literal, `null`,
   * `undefined`, an object or array literal, the value of an arithmetic, bitwise, relational or equality operator) stores none and is passed over. One entry with no `fqn`
   * stands alone when the writes store no function, when any other V or any other kind of write may
   * store something else, and when the class declares an accessor N, which takes the write. Instance
   * names come first, then static ones, each in order of first write. Whether the name is a base's field or hides a base's method only a reader of the
   * bases can tell (ts-path rules 5a and 5b).
   *
   * Assigned functions (BMO-263, decision 514), after every class's entries, in all three languages: what
   * each name written on a module-level object, a prototype or the module may hold, then, under typeFqn
   * `*`, the names written on an object the file does not tell, and the paths of modules whose objects
   * are copied beside another one (`./lib/app`). assigned-functions.ts states the rules.
   *
   * CONSTRUCTOR USES (BMO-272, decision 530), in all three languages: what the file does with each class it
   * declares or imports, under owners that are no SYMBOL: `C#new`, `S#super`, `*new` and `*new/<module>`.
   * constructor-uses.ts states the rules.
   */
  readonly typeMembers?: readonly TypeMember[];
  /**
   * The declared return types of the file's functions and methods (BMO-229 R1c, controller decision
   * 411): for a TypeScript or TSX file, one entry per METHOD node of the extraction that DEFINES a
   * SYMBOL, in node order, except a get or set accessor and a constructor. So a function, a generator
   * function, each overload signature, a class method (with or without a body, abstract or not), an
   * interface method signature, and an arrow function or function expression held by a declarator
   * each give an entry when its node DEFINES a SYMBOL, as does a function stored on a property
   * (BMO-263) unless it DEFINES the SYMBOL of a field its class declares, whose type the field gives; overloads give one entry each under the same
   * fqn. For a JavaScript file, one entry per such METHOD whose `@returns` names a type (issue 125,
   * jsdoc-facts.ts). Absent when the file lists no entry, and for every other grammar. A non-graph
   * channel: it never reaches toWriteOp, elementDigest or a store.
   */
  readonly returnTypes?: readonly DeclaredReturn[];
  /**
   * The `extends` bases of the file's top-level classes and interfaces (BMO-229 R1f, controller
   * decision 419; JavaScript since BMO-174, decision 497): for a TypeScript, TSX or JavaScript file, one entry per class (abstract or not) or interface
   * TYPE_DECL declared at the file's top level (R1d's rule: a direct statement of the program,
   * alone or under `export`; or a class expression outside every function, loop 13 decision 617) whose
   * header has an `extends` clause, in source order. One in a namespace is one of the file (loop 13, sprint
   * 13Y-a). A class or interface declared anywhere else (in a function, a block), a class expression in a function,
   * an ambient `declare class` (no TYPE_DECL) and a type with no `extends` (an `implements` clause alone included)
   * give no entry. Absent when the file lists no entry, and for Python. A non-graph channel: it never reaches
   * toWriteOp, elementDigest or a store.
   */
  readonly typeBases?: readonly TypeBases[];
  /**
   * What the file's AUGMENTATION BLOCKS add to declarations outside the workspace (BMO-237,
   * controller decisions 423 and 427): for a TypeScript or TSX file, present exactly when the file
   * holds at least one block (FileAugmentation states blocks, names, carries and merges); absent
   * otherwise, and for every other grammar. A non-graph channel: it never reaches toWriteOp,
   * elementDigest or a store. ts-path's external-root and built-in answers read it through
   * DefinitionLookup.augmented.
   */
  readonly augmentation?: FileAugmentation;
  /**
   * The class statements of a Python file (BMO-244 part 1, controller decisions 432 and 437):
   * `pythonClassesOf` of the extract's tree (the adapter's `treeFor` answer, decision 346c) and of
   * the extraction's own nodes, edges and refSites, present exactly when the grammar is `python`,
   * the tree is not an ERROR node, and the file has at least one class statement, rename or entry of
   * `variables` (BMO-265). Absent otherwise, and for every other grammar. A non-graph channel: it never reaches toWriteOp,
   * elementDigest or a store. A resolver reads it through DefinitionLookup.pythonClasses.
   */
  readonly pythonClasses?: PythonClasses;
}

/**
 * The augmentation blocks of one TypeScript or TSX file (ExtractedFile.augmentation, BMO-237,
 * controller decisions 423 and 427). A BLOCK is:
 * - a `declare global { ... }` statement of the program (a module file's global augmentation);
 * - a `declare module '<string>' { ... }` statement of the program with a body (in a module file, an
 *   augmentation of that module; in a script file, an ambient declaration of it; a wildcard pattern
 *   such as `'*.svg'` alike). A shorthand `declare module '<string>';` (no body) is no block: tsc
 *   types every import of it `any`, which names no declaration;
 * - a SCRIPT file taken whole: a file whose program has no top-level import statement, import alias
 *   (`import x = require(..)`) or export statement (its top-level declarations are globals). Its
 *   statements, the forms above among them, are the block's statements.
 * A `declare namespace`, `declare const` or other ambient declaration in a MODULE file is
 * module-scoped and no block. A tree whose root is an ERROR is read as one block that carries and
 * merges (its blocks cannot be read). In a module file, a top-level `ambient_declaration` with a
 * parse error, and a top-level ERROR node whose text holds the word `declare`, `global` or `module`,
 * is a damaged block: it carries and merges. Another top-level ERROR cannot hold a block (each block
 * form starts with `declare`) and is no block. A block with a parse error (an ERROR or MISSING node
 * in its subtree; a script file: anywhere in the tree) adds no names, carries and merges.
 */
export interface FileAugmentation {
  /**
   * Every name declared inside the file's blocks, sorted (code-unit order) and without repeats: the
   * names of the LISTED statements below (interfaces, type aliases, enums, namespaces, classes,
   * functions, variables named by an identifier), the names of LISTED members wherever an inert or
   * carrying type holds them (interface and type-literal members at any depth, a parameter's type
   * included; class members), a string or number name as its value text, enum member names, and the
   * alias of an `export { X as Y }`. Never a name from a part that is not read: a value or initializer
   * (an object literal's keys), a body, a destructuring pattern, a computed name, an UNLISTED statement
   * or member (not descended), or a block with a parse error. Never a parameter's name, a type
   * parameter's, or a module's string.
   */
  readonly names: readonly string[];
  /**
   * True when some block holds a form outside the INERT ALLOWLIST (controller decision 427: any form
   * not listed as inert carries, an unrecognised one included).
   * LISTED statements: an interface; a type alias; an enum; a namespace (`namespace N { .. }`,
   * `module N { .. }`, its body's statements read as the block's); an ambient module declaration
   * `declare module '<string>'` inside a block or a script (with a body, its statements read as the
   * block's; a shorthand with no body is inert and adds no name); a function signature; a function
   * declaration; a variable declaration; a class; a nested `declare` of a listed statement; an
   * export statement; an import statement or import alias; a comment or empty statement. Each is
   * inert except for these parts, which CARRY (and do not merge): an enum member valued by anything
   * but a number or string literal; a function declaration's body; a variable declarator named by
   * anything but an identifier, or with a value; an import statement or import alias (whole); an
   * export statement that is not `export` of a listed declaration (read as that declaration), nor
   * `export default X`, `export = X` or `export { X, Y as Z }` (no `from`) where every X is a name
   * the same block declares; and any carrying type, member or parameter inside.
   * LISTED members (interface bodies, object types, class bodies): a property signature; a method
   * signature and a class method (a get or set accessor excepted, see `merges`); a class field; a
   * call, construct or index signature; a comment. Each is inert except for these parts, which CARRY (and do not merge): a
   * computed name; a class field's value; a class method's body; an index signature of a mapped
   * form; and any carrying type or parameter inside.
   * Inert TYPES: a predefined type (`string`, `void`, `any`, ..), a literal type, a template literal
   * type whose substitutions are inert, an array, tuple (optional and rest elements included),
   * union, intersection or parenthesized type, a function or constructor type, an object type (its
   * members as LISTED members), `this`, `keyof` or `readonly` of an inert type, a type predicate,
   * and a type reference written as a plain identifier (with inert type arguments) that names a type
   * parameter in scope or a type (interface, type alias, class, enum, namespace) the same block
   * declares. Every other type node CARRIES: a reference to any other name (a qualified name
   * included), `typeof`, an import type, an indexed access, a mapped, conditional or infer type, and
   * any node type not named here.
   * Inert PARAMETERS: a parameter whose type is inert or absent; a default value CARRIES.
   * `carries` is also true whenever `merges` is.
   */
  readonly carries: boolean;
  /**
   * True when some block holds a heritage clause (an interface's `extends`, a class's `extends` or
   * `implements`: a base merged into an interface can give a built-in type members no name lists),
   * a parse error, or an UNLISTED statement or member: a statement or member of a kind the LISTED
   * kinds above do not name (script code such as an expression statement; a bare block, such as
   * the `{ .. }` of a `global { .. }` nested in a `declare module` body, which the pinned grammar
   * reads as the expression statement `global` before a bare block; a get or set accessor, which
   * the grammar reads as a `method_signature`, `abstract_method_signature` or `method_definition`
   * whose text before its name holds the word `get` or `set`; a static block; any node type not
   * named). Implies `carries`.
   */
  readonly merges: boolean;
}

/** One class's or interface's `extends` bases (ExtractedFile.typeBases, BMO-229 R1f). */
export interface TypeBases {
  /** The fqn of the TYPE_DECL's SYMBOL (ends `#`). */
  readonly typeFqn: string;
  /**
   * In source order, each base of the class `extends` clause or the interface `extends` clause
   * that is written as a TYPE NAME T (`RefSite.receiverType`: `B`, or `ns.B`, loop 13 decision 643), with or
   * without type arguments (`B<X, Y>`), and is not a type parameter of the declaring type. T is written in this
   * file: a DefinitionLookup reader finds it here (decision 394). `implements` is never read (it adds no members).
   */
  readonly bases: readonly string[];
  /**
   * `false` when some base is not such a name: a call or mixin (`mixin(B)`), any other expression, or a type
   * parameter of the declaring type. A reader refuses a walk through an entry that is not complete.
   */
  readonly complete: boolean;
}

/** One function or method declaration's declared return type (ExtractedFile.returnTypes). */
export interface DeclaredReturn {
  /** The fqn of the SYMBOL the declaration's METHOD node DEFINES. */
  readonly fqn: string;
  /**
   * T, when the declaration's return type annotation, once parentheses and the `undefined` and `null`
   * members of a union are removed, is a type reference with the TYPE NAME T (`RefSite.receiverType`), with or
   * without type arguments, and no scope from the annotation out to the module (exclusive) binds T:
   * no type parameter of the declaration itself or of an enclosing class, interface or function, and
   * no class, interface, type alias, enum or other binding of T in an enclosing function, block, loop
   * or catch scope (decision 394: the scopes are read from where T is written). Absent otherwise.
   */
  readonly returnType?: string;
  /**
   * The built-in that annotation fixes, once parentheses and the `undefined` and `null` members of a
   * union are removed (the same removals), under `RefSite.receiverBuiltin`'s annotation forms:
   * `string`, `number`, `boolean`, `bigint`, `symbol`, an array type `T[]` or a tuple type, `readonly`
   * applied to an array or tuple type. Never set beside `returnType`. Neither is set when the declaration has
   * no return annotation or one of another shape (a union of two types, `this`, `void`, `any`, a
   * function or object type, a type predicate), so an overload that disagrees
   * stays visible.
   */
  readonly returnBuiltin?: BuiltinReceiver;
  /**
   * Controller decision 533: the type arguments of the built-in `returnType` or `returnBuiltin`
   * names, read from the return annotation as `RefSite.receiverTypeArgs` reads an annotation, the
   * declaration's own type parameters included among the binding scopes. Absent when none is readable.
   */
  readonly returnTypeArgs?: readonly TypeArgument[];
}

/** One member declaration of a class or interface TYPE_DECL (ExtractedFile.typeMembers). */
export interface TypeMember {
  /**
   * The fqn of the declaring TYPE_DECL's SYMBOL (ends `#`). On an entry an assignment makes (BMO-263):
   * the SYMBOL of the object, function, class or MODULE the name is written on, or `*`, which is no
   * SYMBOL, for an object the file does not tell; or the owner of CONSTRUCTOR USES (decision 530). In a
   * JavaScript file (decision 532c), an owner ending `.=` is an INSTANCE: the object one `new` made, named
   * by the words of its first variable; javascript-receivers.ts lists its entries.
   */
  readonly typeFqn: string;
  /**
   * The member's name as declared; a `#` name keeps its `#`. `*` (BMO-269, decision 522), with `static` and
   * `overwritten`, on a module-level class whose name the file gives another value (`C = wrap(C)`): what an
   * importer of that name reads is not the class. On an OBJECT's SYMBOL (BMO-272, decision 528) `*`, with
   * `by`, is every name of it, and `=` on a function's SYMBOL marks a COPY HELPER: a function whose body only
   * copies every property of its second parameter onto its first. The entry `*` `by` says what is copied when
   * the file tells: `type`, an OBJECT's SYMBOL, or `module` (loop 13, decision 560). The entry `*` with
   * `settled` says that the OBJECT, the function or the CommonJS module whose SYMBOL it is holds no function
   * under a name it has no other entry for (a module: that its export table does not name either; what its
   * entry `export=` names has an entry `*` of its own).
   */
  readonly name: string;
  /**
   * `method`: a method declaration, an overload signature or a method signature. `property`: a
   * field (whatever its initializer, an arrow function included), a property signature (whatever
   * its type, a function type included) or a constructor parameter property. `accessor`: a get or
   * set accessor.
   */
  readonly kind: 'method' | 'property' | 'accessor';
  /** True exactly for a class member declared `static` and a name written on the object itself (BMO-263). */
  readonly static: boolean;
  /** The fqn of the SYMBOL the member's node DEFINES; absent when it defines none. */
  readonly fqn?: string;
  /**
   * BMO-229 R1d (controller decisions 394 and 414): on a `property` entry of a class or interface
   * declared at the file's top level (a direct statement of the program, alone or under `export`; an
   * ambient `declare` has no TYPE_DECL, decision 201(b)), T when the member's type annotation, under
   * `RefSite.receiverType`'s annotation rule (parentheses and the `undefined` and `null` members of a
   * union removed), is a type reference
   * with the TYPE NAME T of that rule, with or without type arguments, and T is not a type
   * parameter of that class or interface; for a field with no annotation, T of a `new T(..)` or
   * `new T<..>(..)` initializer, unless the module scope declares T only as a type (decision 406).
   * T is written in this file: DefinitionLookup readers find it here, never in a reader's file.
   */
  readonly type?: string;
  /**
   * On the same entries, the built-in the member's annotation fixes under `RefSite.receiverBuiltin`'s
   * annotation forms, or, for a field with no annotation, its literal initializer's L. Never beside
   * `type`.
   */
  readonly typeBuiltin?: BuiltinReceiver;
  /**
   * On the same entries, T when the member's annotation is `T[]`, `readonly T[]`, `Array<T>`,
   * `ReadonlyArray<T>`, `Set<T>` or `ReadonlySet<T>` and the element annotation T, by `type`'s rule,
   * is a plain type name that is not a type parameter of the declaring type and has no `null` or
   * `undefined` member (the four generic names only when no scope of the file, the module scope and
   * its imports included, binds that name).
   */
  readonly elementType?: string;
  /** The built-in such an element annotation fixes, by `typeBuiltin`'s rule. Never beside `elementType`. */
  readonly elementBuiltin?: BuiltinReceiver;
  /**
   * `true` on such an entry when the member is declared optional (`?`) or its annotation had a `null`
   * or `undefined` union member removed (decision 414); a reader answers through it only when the
   * site marks the step null-safe.
   */
  readonly nullable?: true;
  /**
   * `true` exactly on an overwritten-name entry (`ExtractedFile.typeMembers`), which no declaration
   * makes: the name may hold a value the source does not tell.
   */
  readonly overwritten?: true;
  /**
   * TypeScript and TSX only (BMO-270, controller decision 524): `true` when the member declares that a
   * call of it narrows its own object: its return type, its type, or the return type of the function a
   * field holds says `this is` (`isOpen(): this is Open`, `isOpen: () => this is Open`).
   */
  readonly thisGuard?: true;
  /**
   * BMO-263 (decision 516): `true` beside `overwritten` and an `fqn` when one of the name's writes is
   * CERTAIN: every object of the class has the written property before a method of it can run, so
   * nothing a prototype holds under the name is read (on a JavaScript field value, with no `fqn`, too). Such a write is a plain `this.N = V` that is a
   * statement of the constructor's own body, an instance name's, with no statement before it, no
   * parameter default and no field initializer that may return, that calls a method of `this` or `super`
   * (`super(..)` is none), that gives a call `this` itself, alone or in a literal (`f.bind(this, ..)`
   * aside), or that gives a call an arrow function which does; a variable that the constructor gives
   * `this` (`const self = this`) counts as `this`. A class's static names never have it. Known limit: a
   * base's constructor that calls a method this class overrides runs it before the write.
   *
   * Under the owner `*` (BMO-272, decision 530): every write that put the name there is on an object the
   * file tells, which lists the name itself. So the entry only says that a `this` may be either of two such
   * objects. Without it some object the file does not tell was given the name, and that may be any object.
   * Beside it, `type` is the SYMBOL of the one OBJECT that has the name, when it alone does and the file hands
   * on none of its functions (loop 13, sprint 13P; handed-functions.ts): a `this` that is that object reads the
   * name from its own entries.
   */
  readonly certain?: true;
  /**
   * BMO-263 (decision 516): `true` beside `overwritten` when every write of the name in this class that
   * stores the `fqn`'s function (on an entry with no `fqn`, every write of the name; on a JavaScript field
   * value, every write that stores what the entry says) is a CERTAIN one.
   * None runs once the class's constructor is done, so a CERTAIN write of a subclass, which runs after
   * it (ECMA-262 10.2.2), replaces what they store.
   */
  readonly settled?: true;
  /**
   * BMO-272 (controller decision 528): on an entry for a name of an OBJECT (assigned-functions.ts) and on a
   * field value (`C#=`), the names read one after the other from what `type` is: the value is `type.a.b`.
   * There `type` is an OBJECT's SYMBOL (ends `.`), or as `RefSite.receiverType` spells a class. A first name
   * `(i)` (decision 530) is the parameter at place i of the constructor of `type`, a class's SYMBOL.
   */
  readonly path?: readonly string[];
  /**
   * SEAT (BMO-273, controller decision 532b): beside `type`, a class: the value is some `this` of it (a field
   * that keeps `this`), so it may be of a class that extends it, as `RefSite.receiverOpen` says.
   */
  readonly open?: true;
  /**
   * On an entry for a name of an OBJECT: the value is what `type`, a name this file declares or imports,
   * itself names, with `path` read from it: a function, a class or an object, not an instance of it.
   */
  readonly named?: true;
  /**
   * On such an entry: the write is a call's of `by`, a name or `NS.name` of this file, with the object as its
   * first argument. It happens only when `by` is a COPY HELPER. On a CONSTRUCTOR USE (decision 530): the
   * words of this file that name the imported class, or a module's specifier.
   */
  readonly by?: string;
  /**
   * Loop 13 (decision 560): on an OBJECT's entry `*` with `by`, the module whose exports the call copies:
   * the specifier of `require(m)` or of the import that names the whole module.
   */
  readonly module?: string;
}

/**
 * One name a module exports by a statement of its own (controller decision 205): `name` is the name
 * an importer writes (`default` for a default export), `local` the module-level name it exports;
 * absent when the export has no name in the module (`export default <expression>`).
 *
 * In a CommonJS file's table (`ModuleExports.commonJs`, BMO-267) the name `export=` stands for
 * `module.exports` itself, and an entry says what the export holds: `local`, a module-level name, or
 * the name of the class expression stored there as `typeNameIn` gives it (`module/exports`);
 * `fqn`, the SYMBOL of a function written in the statement; `module`, what `require(module)` gives,
 * or its export `imported`; none of them, a value the file does not tell. `local` stands beside
 * another for the variable one statement also declares (`const f = module.exports = function () {}`).
 * Two entries of one name: the export holds one or the other.
 */
export interface ModuleExport {
  readonly name: string;
  readonly local?: string;
  readonly fqn?: string;
  readonly module?: string;
  readonly imported?: string;
  /**
   * `local` is a namespace whose every declaration in the file holds types alone (loop 13 decision 642): it is no
   * value at run time, so it has no node, and an import of it is unresolved `type-only-namespace`.
   */
  readonly typeOnlyNamespace?: true;
}

/**
 * A module's own exports (controller decision 205): `entries` in source order, repeats kept;
 * `complete` is false when a statement the adapter could not read may export a name `entries` lacks.
 * `commonJs` (BMO-267): the entries are what a CommonJS file stores on `module.exports`.
 */
export interface ModuleExports {
  readonly entries: readonly ModuleExport[];
  readonly complete: boolean;
  readonly commonJs?: true;
}
