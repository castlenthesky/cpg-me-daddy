// C-EXTRACT: parse tree in, graph elements out, per file, with zero cross-file knowledge. Types only
// (check-deps rule `contract-types-only`: statement-level `import type` from @cpg/model alone, so the
// emitted JS is empty). What runs lives beside it: U6a.2-2's front door, builder, digests, seal and the
// walker's MODULE tier, and U6a.2-3's Pass A declarations; Pass B calls, imports and ref sites are U6a.2-4.
//
// Controller decision 88 (owner delegation, 2026-11-26): this file owns FileOwnedLabel, PropertyValue,
// EndpointRef, EdgeElement and the ExtractedFileSet brand, moved out of @cpg/resolve. `SyntaxNode` is
// C-PARSE's shape and `RefSite` is C-RESOLVE's, declared again here because a contract may import only
// @cpg/model; apps/cli/src/contracts-agree.test-d.ts pins each copy to its owner both ways.

import type {
  CALL_KIND,
  EdgeType,
  METHOD_KIND,
  NodeLabel,
  SourceRange,
  SymbolDescriptor,
  TYPE_DECL_KIND,
  WorkspacePath,
} from '@cpg/model';

// ── The tree (C-PARSE's shape) ──

/** 0-based row, UTF-16 code-unit column. */
export interface SyntaxPoint {
  readonly row: number;
  readonly column: number;
}

/** The read-only view of a tree node (web-tree-sitter's `Node` satisfies it). `text` is never truncated. */
export interface SyntaxNode {
  readonly type: string;
  readonly startPosition: SyntaxPoint;
  readonly endPosition: SyntaxPoint;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly namedChildren: readonly SyntaxNode[];
  childForFieldName(name: string): SyntaxNode | null;
  readonly text: string;
  /**
   * Decision 327 (U11.5 L6.2a): tree-sitter's own flag, true when this subtree holds an ERROR or a
   * MISSING node, anonymous ones included (which `namedChildren` cannot show). Both runtimes give it;
   * optional so that test fakes need not.
   */
  readonly hasError?: boolean;
}

/** C-PARSE's `LanguageId`: the grammar a tree came from (`python`, `typescript`, `tsx`, `javascript`). */
export type GrammarId = string;

// ── The request ──

/** The labels a file-owned node may carry. Naming any other label does not compile (I8). */
// L2c (BMO-159, decision 231): decision 225's guard is lifted on purpose for exactly the statement
// tier's four labels (STATEMENT, CONTROL_STRUCTURE, RETURN, METHOD_RETURN), which the extractor writes.
export type FileOwnedLabel = Exclude<
  NodeLabel,
  'DIRECTORY' | 'FILE' | 'SYMBOL' | 'COMMUNITY' | 'TAG' | 'META_DATA' | 'MANIFEST' | 'PACKAGE'
>;

/**
 * Lets a future expression pass be additive (ND-10). `cfg` is the statement tier (ND-14): each walked
 * METHOD's statements, METHOD_RETURN, CONTAINS, CFG and HAS_CALL (L2c).
 */
export type Tier = 'structural' | 'cfg' | 'expression';

export interface ExtractRequest {
  readonly path: WorkspacePath;
  readonly grammarId: GrammarId;
  readonly root: SyntaxNode;
  /** The owning file's content hash. It travels onto every element and NEVER enters an id (I6). */
  readonly revision_id: string;
  readonly lineCount: number;
  /**
   * The expression tier is off unless asked for (I16). The statement tier (`cfg`) is on unless
   * `cfg: false` (L2c, decision 231; the config key that sets it is L2d's): off, the file is the graph
   * without it, byte for byte.
   */
  readonly tiers?: { readonly expression?: boolean; readonly cfg?: boolean };
  /** No hidden default: an absent limit is no limit (I17). */
  readonly budget?: { readonly maxNodes?: number; readonly maxDepth?: number };
}

// ── The elements ──

/** Mirrors model's PropertyType. */
export type PropertyValue = string | number | boolean | readonly string[];

export interface NodeElement {
  readonly label: FileOwnedLabel;
  /** `makeNodeId` form, so it starts `file:<path>:` (I6). */
  readonly id: string;
  /** Always the request's path (I5). */
  readonly file: WorkspacePath;
  readonly revision_id: string;
  readonly tier: Tier;
  /** 0-based; the store's write op formats the schema's `range` string with `formatRange`. */
  readonly range: SourceRange;
  readonly nameRange?: SourceRange;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}

/** A SYMBOL, in its own channel: a per-file replace never sweeps a symbol another file points at. */
export interface SymbolElement {
  /** `makeSymbolFqn` form; unique within the file (I7). */
  readonly fqn: string;
  readonly origin: 'local' | 'external' | 'builtin';
  readonly language: string;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}

/** An edge endpoint: a node of this file by id, or a SYMBOL by fqn (cross-file travels only so, I10). */
export type EndpointRef =
  | { readonly by: 'id'; readonly label: FileOwnedLabel; readonly key: string }
  | { readonly by: 'fqn'; readonly label: 'SYMBOL'; readonly key: string };

export interface EdgeElement {
  readonly type: EdgeType;
  readonly from: EndpointRef;
  readonly to: EndpointRef;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}

// ── Ref sites (C-RESOLVE's shape) ──

/**
 * `receiver` and `receiver-type` come from a CALL's receiver token and share its `nodeId`; `base` is
 * one positional superclass of a TYPE_DECL, its `nodeId` (controller decision 126).
 */
export type RefKind = 'call' | 'import' | 'receiver' | 'receiver-type' | 'base';

/** The closed enum the unresolved-rate metric groups by (05-contracts shared_vocabulary). */
export type ResolutionReason =
  | 'no-definition'
  | 'receiver-unknown'
  | 'name-not-exported'
  | 'module-not-found'
  | 'reexport-depth'
  | 'module-binding'
  | 'wildcard'
  | 'truncated-subgraph'
  | 'provider-error'
  | 'builtin'
  | 'self'
  | 'not-warm'
  | 'no-resolver'
  | 'timeout'
  | 'cancelled'
  | 'backend-unavailable'
  | 'unsupported-language'
  | 'unsupported-kind'
  | 'external-root';

/**
 * An ECMAScript built-in a TypeScript receiver's type syntax can fix (BMO-229 R1-lib, decision 406):
 * the predefined types, array and tuple syntax, and the literals `receiverBuiltin` names.
 */
export type BuiltinReceiver =
  | 'String'
  | 'Number'
  | 'Boolean'
  | 'BigInt'
  | 'Symbol'
  | 'Array'
  | 'ReadonlyArray'
  | 'RegExp';

/**
 * One type argument a built-in carrier keeps (controller decision 533): `builtin` when the argument
 * fixes a built-in by the annotation rule (`string`, `T[]`, ...), `type` when it is a plain type name
 * (with or without type arguments of its own), checked as receiverType's third bullet checks a name,
 * from where it is written. Neither when it is anything else: a union, `any`, `unknown`, `object`, a
 * literal, function or object type, a qualified name, or a name a scope of the file binds.
 */
export interface TypeArgument {
  readonly type?: string;
  readonly builtin?: BuiltinReceiver;
}

/** One place that points at a definition: a call site, a receiver, or one bound name of an import. */
export interface RefSite {
  /**
   * Unique per BOUND NAME: one IMPORT fans out to one site per name, `<IMPORT id>#k` in source order;
   * entry k of the IMPORT's bound_names and bound_imports is that site's (controller decision 270,
   * I26).
   */
  readonly id: string;
  /** The CALL or IMPORT node it came from; several sites may share one. */
  readonly nodeId: string;
  readonly filePath: WorkspacePath;
  readonly kind: RefKind;
  /**
   * The enclosing METHOD's node id when a METHOD body holds the site (decision 129), else the
   * TYPE_DECL id when a class body holds it (decision 133), else `$root`.
   */
  readonly scope: string;
  /** The token a definition provider is asked about: the LAST callee segment, the IMPORTED name (I20). */
  readonly position: { readonly row: number; readonly column: number };
  /**
   * The names as written, outermost first. TypeScript and JavaScript (BMO-269, controller decision 522):
   * the first is `this` where the code reads an ALIAS of `this` (this-aliases.ts: `const self = this`). A
   * call on one is the call on `this` it stands for, so every field below is what that call would carry.
   */
  readonly nameParts: readonly string[];
  /** Present iff `kind === 'import'`. */
  readonly importBinding?: {
    /** Dotted module path as written, leading dots stripped. */
    readonly module: string;
    /** Leading-dot count of a Python relative import; 0 otherwise. */
    readonly relativeDepth: number;
    /** As the target module spells it; `*` for a wildcard; absent for a whole-module import. */
    readonly imported?: string;
    readonly local: string;
    /**
     * Only on a binding of a TypeScript `export ... from` statement (controller decision 205, an
     * amendment of this type): the file exports it under `local` and binds no name in its own scope.
     */
    readonly reexport?: true;
  };
  /** Why this site will produce no edge, when the extractor already knows (I12). */
  readonly declined?: ResolutionReason;
  /**
   * Only on a `call` site whose callee is an attribute of an expression that is not a name chain (a
   * call result, subscript, parenthesised expression, literal: `f().m()`, `a[0].m()`, `"".join()`):
   * `nameParts` then holds the attribute alone and no receiver site exists (controller decision 147a).
   */
  readonly computedReceiver?: true;
  /**
   * Only on a `call` site whose name a binding of an enclosing function scope may bind (Pass B's
   * walkCalls says which): it does not call an outer definition of that name. Python's (controller
   * decision 147b): a bare-name site (one name part, no receiver) whose name Python's local-scope rule
   * binds by a form other than an import alone. TypeScript's (controller decisions 232, 234;
   * `LanguageAdapter.boundLocallyByFirstPart`): any site but a computed receiver's whose FIRST name
   * part a binding of an enclosing function, block, loop or catch scope may bind (`ns.f()` with `ns` a
   * parameter), set when unsure. A TypeScript base site never carries it.
   *
   * Python's dotted-site rule, a separate rule (controller decision 278; neither is read from the
   * other): a `call` site with two or more name parts and no computedReceiver, and a `base` site with
   * two or more, carries it unless its FIRST name part H is definitely the import binding python-path
   * will read. R, the scope python-path reads: the site's own `scope` when that scope holds an import
   * of H, else the module. T, the scope CPython resolves H in at the site. Marked when T is not R; or
   * T binds H by anything but an import (a parameter or type parameter, any assignment, a for, with,
   * except, match or walrus target, del, a def or class; for the module, a write by any function or
   * class body that declares H global; for a function, a write by a nested function that declares it
   * nonlocal); or R is a class body and the lookup that skips it finds a binding of H (or a wildcard
   * import). No import-fallback exemption (decision 166's applies to imports only). C-EXTRACT's
   * decision 278 entry states it in full.
   */
  readonly boundLocally?: true;
  /**
   * TypeScript and JavaScript (controller decision 334, citing 233; BMO-167; JavaScript, class fields
   * and static blocks since BMO-174, decisions 496 to 503): on a `call` site whose `nameParts` are
   * `this` and one name N (`this.N()`, `this.#N()`, no computed receiver), the fqn of the METHOD or
   * class field N of the class the call's `this` belongs to. Set iff the call is in a THIS REGION of a
   * class declaration C that is in no function, and C's body DECLARES N there:
   * - a this region is the parameters or body of a method, getter, setter or constructor of C's body
   *   (a computed or string name included), the initializer of a class field, or a static block,
   *   reached through arrow functions only: any other function, an object-literal method and a nested
   *   class have a `this` of their own, their parameter defaults included
   *   (`LanguageAdapter.rebindsThis`). It is static when its method or field is declared `static`, and
   *   a static block's is. A method whose first parameter is `this: T` is none (decision 420: its
   *   `this` is T);
   * - only declarations of the region's placement count (a static region's `this` is the constructor):
   *   one class field N (a constructor parameter property is one, decision 516), whatever methods
   *   stand beside it, since a field is an own property (decisions 420 and 503): its MEMBER's SYMBOL, with `thisMethodOpen`; or, with
   *   no field, METHODs of kind `method` alone, where either N is final (a `#` name, or every one of
   *   them is declared `private`) and at least one has a body, or N is open (decision 420: public or
   *   protected, abstract and overload-only included; `thisMethodOpen`), and C does not OVERWRITE N
   *   before the call. None when a declaration of the other placement DEFINES the same SYMBOL, which
   *   would name both, or C declares N under a string name, which has no node.
   * C OVERWRITES N (decisions 496f to 498) when code in one of its this regions writes `this.N` or
   * `this['N']`: an assignment with any operator, an update, a destructuring target or a `for` head's.
   * Two kinds do not count, in any region: `this.N = this.N.bind(this, ..)`, which runs the same body;
   * and, when they are all that writes N, plain writes of values that no call can run (`this.N = null`)
   * in code that does not run while the object is made (a method, an accessor, an arrow function): the
   * method is then the one function that a `this.N()` can run (decisions 502 and 516). The own property such a write makes hides the method, and the call reads what the code stores
   * there (`receiverType` or `receiverObject` C, BMO-263, decision 516). A static region's write is to the class
   * and every other to the instance; one in a method with a `this: T` parameter counts when T is C. A
   * call runs before every write (decision 502), and keeps the method, when the writes and the call
   * are all in code that runs once while the object is made (the field initializers, then the
   * constructor; for a class its static fields and blocks), in no arrow function, and the call comes
   * first in that order and is in no loop with a write.
   * Sound for code that type-checks: a `#` name is lexical, and TypeScript rejects a subclass that
   * redeclares a `private` member ("Types have separate declarations of a private property"). An open
   * answer is the declaration tsc's `getSymbolAtLocation` names for the static type of `this`; dispatch
   * to an override is not followed (decisions 378, 409, 420). Known limits: a JavaScript subclass
   * outside the workspace that redefines N; a write no `this.N` spells (`Object.assign(this, ..)`,
   * `this[k] = ..`, `C.prototype.N = ..`, a write through a name for the object that is no ALIAS); a
   * base's static method that writes N on the subclass it is called on.
   * An ALIAS of C's `this` counts as `this` throughout, in the functions inside the region too, which run
   * at any time (BMO-269, decision 522).
   */
  readonly thisMethod?: string;
  /**
   * BMO-229 R1i (controller decision 420): set beside `thisMethod` when N is open, so the answer is a
   * declaration, not a body certain to run: a method whose declarations are not all `private` and
   * whose name is not a `#` name (dispatch may reach an override), or a class field (the call runs
   * whatever value it holds). Rule 5a answers it at confidence 0.8.
   */
  readonly thisMethodOpen?: true;
  /**
   * TypeScript, TSX and JavaScript (BMO-263, controller decision 514): on a `call` site whose last name
   * part is N, the SYMBOL fqn of what N is read from: a module-level object, function or class, or the
   * module itself (`exports.N()`), whose members the file writes. The object's own members with
   * `receiverStatic`, else its prototype's. Set on `this.N()` in a function stored on such an object or
   * prototype and in a constructor function, and on `O.N()`, `new O().N()` and `v.N()`, v holding a
   * `new O()`, when the file stores a function under N there. It takes the place of a `receiverType` the
   * variable would give: an own property is read before a class's. `typeMembers` lists what N may hold;
   * assigned-functions.ts states every rule, and ts-path's rule 5e reads it.
   *
   * In a class C (decision 516): C's SYMBOL on a `this.N()` that reads a name C OVERWRITES (`thisMethod`
   * defines it; the call does not run before every write), with no field N in C's body, when C has no
   * `extends` clause; a C with one carries `receiverType` C, or C's SYMBOL here when C is in a function
   * and one write is CERTAIN (`TypeMember.certain`), since the bases of such a class are not known. Also
   * on `new C().N()` and `v.N()`, v holding a `new C()`, when C's code writes N on its instances.
   * Neither when C declares a method N and every write gives a value that no call can run.
   *
   * BMO-269 (decision 522): C's SYMBOL, with `receiverStatic`, on every `C.N()` whose C names a class
   * declaration of this file that has one, stored functions or none: a module-level class the file never
   * gives another value, under another name too (`const A = C`); a class in a function that the function
   * does not write; and, in C's own body, always C, whose name no code can write there (ECMA-262 15.7.14).
   */
  readonly receiverObject?: string;
  /**
   * TypeScript, TSX and JavaScript (BMO-245, controller decisions 464 and 465): on a `call` site that
   * carries `boundLocally`, has exactly one name part N and no `computedReceiver`, the SYMBOL fqn of
   * the METHOD that the binding of N deciding the call declares, when that binding is a nested
   * function: a `function` or `function*` declaration (a TypeScript overload set counts as one), or
   * the one `const` declarator whose value is an arrow, function or generator function expression.
   * The deciding binding is ECMA-262's: the nearest scope, from the call outward, that binds N
   * (function scopes with their hoisted `var`s and function declarations, blocks, loop heads, catch
   * parameters, a class's and a named function expression's own name); a nearer binding is never
   * skipped. Hoisting and the temporal dead zone do not matter: a call before the declaration counts.
   * `local-functions.ts` (`localFunctionsOf`) states every rule and every refusal: a parameter, a
   * catch parameter, a let or var, a destructuring binding, a class, a const that is no function,
   * more than one binding, a binding with no METHOD or whose fqn another declaration shares, a name
   * written anywhere in the deciding scope, a call in a `with`, in a parameter list or in a file with
   * a syntax error, a direct `eval` in a searched body of a non-strict file, Annex B's block functions
   * in a non-strict file, and a deciding scope that is the module. Absent otherwise. ts-path rule 4
   * reads it.
   *
   * Python (BMO-257, controller decision 491), on the same sites: the SYMBOL fqn of the METHOD of the
   * `def` or `async def` that is the only binding of N in the scope that decides it. That scope is the
   * language reference's 4.2: the innermost def, lambda or comprehension scope, from the call outward,
   * that binds N (a class body only for a call directly in it; `global` and `nonlocal` obeyed), and it
   * must be a def's. `python-local-functions.ts` (`pythonLocalFunctionsOf`) states every rule and every
   * refusal. python-path's `boundLocally` rule reads it.
   */
  readonly localFunction?: string;
  /**
   * Python only (BMO-257, controller decision 491 (c)): beside `localFunction` exactly when that def is
   * decorated: its decorators in source order, each with `parts` whose first name is, at the def, the
   * module's one import of it or bound by no statement of the file. A reader trusts `localFunction` only
   * when it knows that every one of them leaves a call reaching the def.
   */
  readonly localFunctionDecorators?: readonly PythonDecorator[];
  /**
   * Python only (BMO-265, controller decision 506): on a `call` site whose callee is an attribute of an
   * expression E (two name parts and no computedReceiver, or a computedReceiver), what the source says
   * E's value is, one element per value it may hold, in source order and without duplicates. Present
   * exactly when some element has `parts`, or, as the one element `{}`, when the file writes the called
   * attribute on the same name (`x.m = f`). python-receivers.ts states every rule.
   */
  readonly pythonReceiver?: readonly PythonValueType[];
  /**
   * TypeScript only (BMO-229 R1a, controller decisions 378, 379 and 406): on a `call` site with exactly
   * two name parts X and N and no computedReceiver, the name T of the type X's binding declares. Set
   * iff all of these hold:
   * - X's innermost binding at the site is a parameter (not destructured, not a rest parameter, not
   *   `this`) or a `const`, `let` or `var` declarator whose name is a plain identifier, at module
   *   level or in a function, block, loop or catch scope, and the scope that binds X binds it once;
   * - the parameter's or the declarator's type annotation, once parentheses and the `undefined` and
   *   `null` members of a union are removed, is a type reference whose name is the plain identifier
   *   T, with or without type arguments; or, with no annotation, the declarator's initializer, once
   *   parentheses are removed, is `new T(..)` or `new T<..>(..)` with T a plain identifier. The `new`
   *   form gives no receiverType when the module scope declares T only as a type (an interface or a
   *   type alias) and declares no class, enum, function, variable or namespace of that name: a `new T`
   *   then reads the global value (decision 406). A module-level class T keeps it. An annotation
   *   naming T is not this form;
   * - no scope from the one where T is written (the annotation's or the `new` initializer's) out to
   *   the module (exclusive) binds T: no type parameter of that name, and no class, interface, type
   *   alias, enum or other binding of it in a function, block, loop or catch scope (so a `var`
   *   hoisted out of a scope that binds T gets none);
   * - X is not narrowed by guard forms (a) and (b) in its binding scope: nowhere in that scope (nested
   *   functions included) is the identifier X (a) the left operand of `instanceof`, or (b) an argument
   *   of a call that is a test or an expression statement, unless (decision 531) that call is known to
   *   be no predicate and no assertion: `Y.M(..)` with Y read as built-in K (listed in
   *   `receiverGuardCalls`, which ts-path checks), or `F(..)` with F a function declaration or overload
   *   set of the deciding scope alone, every signature annotated with a non-predicate return type.
   *   Form (c), X as the object of a member call
   *   that is a test, does not refuse receiverType (decision 406): when only (c) fires, receiverType
   *   is set and `receiverMemberTested` is set. A test is, once parentheses are removed, the condition
   *   of an `if`, `while`, `do` or `for`, the test of a `? :`, or an operand of `!`, `&&` or `||`.
   *   Forms (a) and (b) are how TypeScript narrows one declared type to a subtype that may redeclare N
   *   (instanceof, a type predicate, an assertion function). An assertion method (`asserts this is S`)
   *   called as a statement is not a guard: a named limit, which the tsc oracle checks.
   *
   * The this-property form (BMO-229 R1b, decisions 394, 406 and 409). It is also set on a `call` site
   * whose callee is `this.P.N` (nameParts `this`, P and N, no computedReceiver; `this.P!.N` and
   * `this.P?.N` alike) or `this.#P.N` (computedReceiver with nameParts N alone: a `#` name is not a
   * name chain to the call reader), with T the type P's declaration declares, when all of these hold:
   * - the site is in the region `thisMethod`'s first bullet states: the body of a method, getter,
   *   setter or constructor that a class declaration's body declares, reached from that body through
   *   arrow functions only. C is that class; the region is static when that method is;
   * - every declaration C's body makes under the name P (`#P` for a `#` name) is a property: a field
   *   (whatever its modifiers: accessibility, `readonly`, `declare`, `?`, `!`) or a constructor
   *   parameter with an accessibility modifier, `override` or `readonly`. There is exactly one, and it is
   *   declared `static` exactly when the region is (a parameter property never is). A method or
   *   accessor named P, or a second declaration, gives none. A P that only a base class declares
   *   is the inherited form below (decision 420);
   * - that declaration's type annotation names T under the second bullet's annotation rule; or, for
   *   a field with no annotation, its initializer is `new T(..)` or `new T<..>(..)` under that
   *   bullet's `new` rule, the module-level type-only refusal included. A parameter property's
   *   default value is not read;
   * - no scope from C out to the module (exclusive) binds T: no type parameter of C, and no class,
   *   interface, type alias, enum or other binding of T in an enclosing function, block, loop or
   *   catch scope;
   * - no TEST of form (a) or (b) on the reference `this.P` (`this.#P`; `this.P!` alike) HOLDS at the
   *   site. One of form (c) that holds there sets `receiverMemberTested` and `receiverTestedBy`.
   *
   * Where a TEST of `this.P` HOLDS (BMO-270, controller decision 524; before it, a test anywhere in C's
   * body refused every site in C). It holds at a site when TypeScript narrows the site's `this.P` by it:
   * - the test is in the site's own function, and every path from that function's start to the site
   *   passes one on the side where it is true: the branch or operand it guards, what follows an
   *   `if (!test) return;`, what follows the call statement of form (b) (an operand of a comma is one
   *   too). Paths are those of `if`, `? :`, `&&`, `||`, `!`, `=== true` and the like, the loops,
   *   `switch` (the cases of `switch (true)` are tests), `try`, labels, and `return`, `throw`, `break`
   *   and `continue`. So a test in another method, or one after which the paths meet again, does not hold
   *   at the site. A nested function starts with none, but for an arrow function or a function
   *   expression, neither `async` nor a generator, that is called where it is written: its code is a part
   *   of the code around it;
   * - no assignment to `this.P` lies between them on the path (a destructuring, a `for` head, `??=`,
   *   `||=`, `&&=` and `delete` too; `+=`, `++` and the like leave the type as it is);
   * - a test that the value of a `const` with no annotation makes also holds where that name is the
   *   test, in a nested function too, when P is `readonly` or is not declared in C's body.
   * Where a path with a test of form (a) or (b) meets one with a test of form (c), the one of form (c)
   * holds: the receiver is narrowed only if that member is a guard.
   * What the file does not tell is read so that no narrowed site is answered: a function that is given
   * `this.P` in a test is a type predicate; one called as a statement is an assertion of each argument; a
   * call statement may never return, and a `switch` without `default` may list every case, so where
   * such a path meets others, what those hold is kept.
   * `this['P']` is `this.P`. `typeof`, `in`, a comparison and a truth test change only a union, and P's
   * declared type T is none: they are no TEST, and neither is the false side of one, nor
   * `this.P instanceof T` for that T itself. An ALIAS of `this` (this-aliases.ts) is read alike. A
   * reference on a plain variable (`o.P`) keeps the fourth bullet.
   * Named limits: an assertion method (`asserts this is S`) called as a statement, a test of `this`
   * itself (`this instanceof D`, whose P may have another type), and a comparison of
   * `this.P.constructor` are no TEST; a parameter, a loop variable or a caught error that has the name of
   * a `const` around it is read as that `const`.
   *
   * The inherited `this` and the `super` forms (BMO-229 R1i, decision 420; BMO-174, decisions 496 to
   * 503; TypeScript and JavaScript). In any this region (`thisMethod`'s first bullet) of a
   * named class C that has a `typeBases` entry (a top-level class with an `extends` clause, `complete`
   * false included): a `call` site with nameParts `this` and N, no
   * computedReceiver, and no declaration under N of the region's placement in C's body (a string name
   * is one) carries receiverType C and no receiverPath; a `call` site with nameParts `super` and N
   * (`super.N()`) carries receiverType C whatever C's body declares, in a method with a `this: T`
   * parameter too; both carry `receiverStatic` when the region is static. A site whose
   * `thisMethod` names an open instance METHOD of such a class (it carries `thisMethodOpen`, and names
   * no field) carries receiverType C beside it, so that a reader can look for an instance property N of
   * a base, declared or written, which hides the method (decisions 498, 499 and 503).
   * A `this.N()` that reads a name C OVERWRITES carries receiverType C whatever method C declares,
   * unless no write gives a value that a call can run; one that runs before every write of an N that
   * C's body does not declare carries the name of C's base instead, when that is a plain identifier
   * (BMO-263, decision 516).
   *
   * The inherited `this.P` form (BMO-229 R1h, decision 420; TypeScript only). In the body of a method,
   * getter, setter or constructor of such a class C, when it is not static: a
   * `call` site with nameParts `this`, P and N (`this.P!.N` alike), no computedReceiver, no
   * declaration of any kind under P in C's body, and no TEST of form (a) or (b) on `this.P` that HOLDS
   * there carries receiverType C and receiverPath `[P]` (`[P?]` for `this.P?.N`); one of form (c) sets
   * `receiverMemberTested` and `receiverTestedBy`. Rule 5b answers them through 419's nearest-base walk.
   *
   * The `new` receiver form (BMO-229 R1c, decision 411 Q1). It is also set on a `call` site that
   * carries computedReceiver, has the one name part N, and whose callee's object, once parentheses
   * and non-null assertions (`!`) are removed, is `new T(..)` or `new T<..>(..)` with T a plain
   * identifier (`new T().N()`), when the module scope does not declare T only as a type (the second
   * bullet's `new` rule, decision 406) and no scope from the site out to the module (exclusive) binds
   * T: no type parameter of that name, and no class, interface, type alias, enum or other binding of
   * it in an enclosing function, block, loop or catch scope. No guard form applies to it.
   *
   * JavaScript (BMO-268, controller decision 520): on a `call` site `e.N()`, with no `receiverObject` and
   * no `thisMethod`, when every value the file writes to what e names is a `new X(..)` (`null`,
   * `undefined` and `void 0` aside) and they name one class: T is X as the code spells it (`X`, or `N.X`
   * for a `new N.X(..)`), a name of this module; or, for a class declared in a function, its SYMBOL fqn
   * (the one form that ends `#`). Not when the file gives that name another value (`X = wrap(X)`), nor when
   * it writes N on that variable. Decision 532c: where the file writes the name read next on that object (or
   * a name it does not tell), or gives it to other code, T is its INSTANCE owner instead (ends `=`;
   * javascript-receivers.ts). `receiverPath` holds the class fields read after it (`this.f.m()`,
   * `o.f.m()`). javascript-receivers.ts states every rule. None in a file whose tree is damaged.
   * Absent otherwise. ts-path rule 5b reads it.
   */
  readonly receiverType?: string;
  /**
   * JavaScript only (BMO-268, decision 520): in place of `receiverType`, on a site whose receiver may
   * hold instances of several classes: two or more, each as `receiverType` spells it, in the order they
   * are read, with no `receiverPath`. ts-path rule 5b reads it.
   */
  readonly receiverTypes?: readonly string[];
  /**
   * TypeScript and JavaScript (BMO-174, controller decision 497): `true` beside a `receiverType` that
   * the `this` or `super` form set in a static this region: the member looked up is a static one. Also
   * beside a `receiverObject` whose own members, not its prototype's, the call reads (BMO-263).
   * Absent otherwise. ts-path rules 5b and 5e read it.
   */
  readonly receiverStatic?: true;
  /**
   * TypeScript and TSX (BMO-229 R1-lib, decisions 378, 379 and 406), and JavaScript (decision 532). Which built-in the
   * receiver's type syntax fixes. Set iff (A), (B) or (C), and never on a site that carries
   * `receiverType` (`xs: Array<string>` carries receiverType `Array` and no receiverBuiltin). Absent
   * otherwise. Python never sets it. No name is looked up for these forms: a local
   * `interface Array` or `interface String`, or a type parameter named `Array`, does not change them
   * (TypeScript reserves the predefined names; array, tuple and literal syntax always denote the
   * global types).
   *
   * (A) a `call` site with exactly two name parts X and N and no computedReceiver, where X's
   * innermost binding meets receiverType's first bullet, and EITHER its type annotation, once
   * parentheses and the `undefined` and `null` members of a union are removed, is one of the
   * annotation forms below, OR it has no annotation and its initializer, once parentheses are
   * removed, is a literal L. Guard forms (a) and (b) of receiverType's fourth bullet, anywhere in
   * X's binding scope (nested functions included), refuse it. Form (c) does not.
   * Annotation forms: the predefined type `string` (String), `number` (Number), `boolean` (Boolean),
   * `bigint` (BigInt) or `symbol` (Symbol); an array type `T[]` or a tuple type (Array); `readonly`
   * applied to an array or a tuple type (ReadonlyArray).
   * Every annotation is read as tsc parses it: `readonly` applies to the type right after it, so
   * `readonly T[] | undefined` is `(readonly T[]) | undefined` (ReadonlyArray), though the pinned
   * grammar binds `readonly` over the whole union; `readonly (T[] | undefined)` is no form.
   *
   * (B) a `call` site carrying computedReceiver whose callee's object, once parentheses are removed,
   * is a literal L.
   *
   * (C) (BMO-229 R1b, decision 409) a site of `receiverType`'s this-property form whose region, class
   * C and property declaration meet that form's first two bullets, and EITHER the declaration's
   * type annotation, with the same removals, is one of the annotation forms below, OR it is a field
   * with no annotation whose initializer, once parentheses are removed, is a literal L. A TEST of
   * form (a) or (b) on `this.P` that HOLDS at the site (`receiverType`) refuses it. Form (c) does not.
   *
   * L: a regular expression (RegExp); a string, or a template string with or without substitutions
   * (String; a tagged template is a call, not a literal); a number (Number), or BigInt when its text
   * ends with `n`; an array literal (Array); `true` or `false` (Boolean). An object literal is no L.
   * Decision 530: in (A) and (C), not (B), the initializer is also read once one outer `as const` is removed
   * (parentheses inside it too): an array literal under it is ReadonlyArray, any other L its own built-in, but a
   * regex, a nested `as const` and any other operand give nothing (tsc rejects them, or they are no L).
   * JavaScript (decision 532): on `e.N()`, e a variable of the file's own writes (no parameter), no
   * receiverObject and no thisMethod, when every value javascript-receivers.ts's write collection finds
   * for e is an L of the one built-in K (null, undefined and void 0 set aside; at least one L), no write
   * is unreadable, and the file writes neither N nor a computed member on e. Never with receiverPath.
   * ts-path rule 5c reads it.
   */
  readonly receiverBuiltin?: BuiltinReceiver;
  /**
   * TypeScript and TSX only (BMO-229 R1-lib, decision 406): `true` only on a site that carries
   * `receiverType`, when X is the object of a member call that is a test (guard form (c)) somewhere
   * in X's binding scope, nested functions included; for the this-property form (R1b), when a TEST of
   * form (c) on the reference `this.P` HOLDS at the site (`receiverType`); on a site that carries
   * `receiverCall` by its form (A) (BMO-229 R1c, decision 411 Q4), when X is that object somewhere in
   * X's binding scope, nested functions included. Never set on a site without `receiverType` or
   * `receiverCall`.
   * Forms (a) and (b) refuse `receiverType` and `receiverCall`, so they leave this unset. ts-path
   * rules 5b and 5d read it.
   */
  readonly receiverMemberTested?: true;
  /**
   * TypeScript and TSX only (BMO-270, controller decision 524): exactly beside `receiverMemberTested`,
   * the names of the members those tests call, sorted, each once (`if (x.has(k) && !x.full()) x.N()`:
   * `full`, `has`). Such a test narrows the receiver only when the member it calls declares
   * `this is S` (TypeMember.thisGuard), which may stand in another file: ts-path rules 5b and 5d ask.
   */
  readonly receiverTestedBy?: readonly string[];
  /**
   * TypeScript and TSX only (controller decision 531): the built-in members `K#M`, sorted, each once,
   * whose calls `Y.M(..)` the guard check passed over in reading this site's receiver: a call statement or
   * test of that shape, with an argument the receiver reading meets, is no guard form (b) when Y reads as
   * built-in K. ts-path checks each against its table and the augmentation; one that fails refuses.
   */
  readonly receiverGuardCalls?: readonly string[];
  /**
   * TypeScript and TSX only (BMO-229 R1c, controller decision 411): on a `call` site whose receiver
   * is the result of another call C of the same file, the `id` of C's own `call` site: the `call`
   * site whose position is the last name token of C's callee. Set iff (A) or (B), and never on a site
   * that carries `receiverType` or `receiverBuiltin`:
   * (A) the site has exactly two name parts X and N and no computedReceiver; X's innermost binding
   *   at the site is a `const`, `let` or `var` declarator whose name is a plain identifier, at module
   *   level or in a function, block, loop or catch scope, and the scope that binds X binds it once;
   *   the declarator has no type annotation, and its initializer, once parentheses and non-null
   *   assertions (`!`) are removed, is a call expression C; X is not narrowed by guard forms (a) and
   *   (b) of receiverType's fourth bullet in its binding scope (nested functions included), and form
   *   (c) there sets `receiverMemberTested`; and a `let` or `var` X is never reassigned (decision 411
   *   Q5): nowhere in its binding scope, nested functions included, is the identifier X the left
   *   operand of `=` or of an augmented assignment (`+=`, `??=`, ...), the operand of `++` or `--`,
   *   a target inside a destructuring assignment, or the variable of a `for ... in` or `for ... of`
   *   statement;
   * (B) the site carries computedReceiver and has the one name part N, and its callee's object, once
   *   parentheses and non-null assertions are removed, is a call expression C (`C?.N()` alike).
   * In both, a `new` expression, a tagged template, `super(..)` and `import(..)` are no C, and C
   * must have its own `call` site; else absent. ts-path rule 5d reads it.
   */
  readonly receiverCall?: string;
  /**
   * TypeScript and TSX only (BMO-229 R1g, controller decision 418): set beside `receiverCall` when the
   * call C it names is closed relative to its root R, the leftmost identifier of C's callee chain.
   * C is closed when it has no type arguments, every argument of C is a closed value, and, when C's
   * callee object is itself a call, that call is closed. A closed value (parentheses and `!`
   * removed) is a literal (string, number, bigint, `true`, `false`, `null`, `undefined`), a template
   * string (with or without substitutions), a regex literal, a prefix-unary expression of a closed
   * value, an array literal of closed values, an object literal of `key: value` pairs with closed
   * values (no computed key, shorthand, spread, method or accessor), or a closed call rooted at the
   * same R. Anything else is open: an identifier, `this`, `new`, a function literal, a call on
   * another root, `as`, `satisfies`, spread, and a tagged template (no C, as for `receiverCall`). A
   * chain whose leftmost operand is no identifier (`this`, `new`) has no R and is never closed. The
   * site's own arguments are not read. Absent whenever `receiverCall` is. ts-path rule 5d reads it.
   */
  readonly receiverCallClosed?: true;
  /**
   * TypeScript and TSX only (BMO-229 R1d, controller decisions 394 and 414): the steps from the
   * receiver's root to the receiver, when the receiver's type is reached through a member of a named
   * type, a destructured key or an iterable's element. Set only beside `receiverType` (the root's type
   * name, written in this file) or `receiverCall` (the root call's site id), never beside
   * `receiverBuiltin`; absent when it would be empty. Each entry is a property name P (a member step:
   * the type the root's type, or the previous step's type, declares for its own property P) or `[]`
   * (an element step: the element type of the previous member step's iterable annotation). A member
   * step carries a trailing `?` when its value is null-safe at the site: the access right after it is
   * an optional chain `?.`, or its value is wrapped in `!`, or, for a destructured key, the binding
   * has a default. An element step never carries `?`.
   *
   * The receiver R of a `call` site whose callee is R.N (`R?.N`, `R!.N` alike) is read by the
   * receiver rules below; a step the extractor can follow inside this file is folded into the root,
   * so a chain that ends inside this file carries `receiverType` or `receiverBuiltin` and no path:
   * - R, once parentheses and `!` are removed, is an identifier X, a member access E.P (P a plain
   *   identifier, `E?.P` alike), `this.P` (receiverType's this-property form), a call C (receiverCall's
   *   C), or `new T(..)` (the `new` rule). E.P applies a member step P to E's reading.
   * - X's innermost binding is read as receiverType's first two bullets read it (an annotation, a
   *   `new T(..)`, a literal) or receiverCall's form (A) reads it (a call initializer), or it is one of
   *   two derived bindings:
   *   - a destructured key: an identifier inside an object pattern of a parameter or of a `const`,
   *     `let` or `var` declarator, reached through property keys only (shorthand `{ P }`, renamed
   *     `{ P: x }`, nested `{ P: { Q } }`, a default `{ P = d }` included; a rest element, an array
   *     pattern or a computed or string key gives none). Its reading is the pattern owner's (the
   *     annotation when there is one, else the declarator's initializer, read as R is) with a member
   *     step per key;
   *   - a `for (const|let x of E)` variable (not `for await`, not `for ... in`, not a pattern): E's
   *     reading with an element step.
   * - A member step on an inline object type literal L reads L's own property signature P (exactly
   *   one, not a method signature) by the annotation rule, written where L is written. An element step
   *   on an annotation `T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`, `Set<T>` or
   *   `ReadonlySet<T>` reads T by the annotation rule (the four generic names only when no scope of
   *   this file, the module scope and its imports included, binds that name). The annotation rule's
   *   removals apply: parentheses, and the `undefined` and `null` members of a union.
   * - A member step on a named type T (or on a call root) is not followed here: it becomes the path.
   *   An element step right after a root (no member step before it) on anything but the array
   *   annotations above gives none.
   * - Any step on a built-in gives none: built-ins end a chain.
   * - Nullability (decision 414): a member step or element step this file follows whose property is
   *   optional (`?`) or whose annotation had a `null` or `undefined` member removed gives none unless
   *   its value is null-safe at the site (as for the `?` mark above).
   * - Scopes: every type name T read here is checked as receiverType's third bullet checks it, from the
   *   scope where T is written out to the module (exclusive).
   * - Guards: guard forms (a), (b) and (c) on any identifier or reference before the receiver, in
   *   that reference's binding scope (nested functions included) refuse
   *   every field. On the receiver itself (an identifier X or a dotted reference such as `o.s` or
   *   `this.P.Q`), forms (a) and (b) refuse and form (c) sets `receiverMemberTested`. For a reference
   *   headed by `this`, a form counts where its TEST HOLDS (`receiverType`). A `let` or `var`
   *   read through receiverCall's form (A) keeps decision 411's reassignment refusal. A binding met
   *   again while its own reading is in progress (`const { a } = a`, `for (const x of x)`) gives none.
   * ts-path rules 5b and 5d read it.
   */
  readonly receiverPath?: readonly string[];
  /**
   * SEAT (BMO-273, controller decision 532b): JavaScript only, beside `receiverPath`: `receiverType` C is the
   * class of some `this` (or an ALIAS of one), so the object may be of a class that extends C, in any file,
   * and the field holds what those write too. Absent when the code shows the object is a `new C(..)`.
   */
  readonly receiverOpen?: true;
  /**
   * TypeScript and TSX only (controller decision 533): the type arguments of the built-in the
   * receiver carries, in order, set beside `receiverBuiltin` (an annotation `T[]` or `readonly T[]`:
   * one argument) or beside `receiverType` K with no `receiverPath`, where K is Array,
   * ReadonlyArray, Set, ReadonlySet, Map, ReadonlyMap, WeakMap, WeakSet or Promise and no scope of
   * this file (the module scope and its imports included) binds K: an annotation `K<A, ..>`, or an
   * unannotated declarator or class field initialized `new Map<K, V>(..)`, `new Set<T>(..)` or
   * `new Array<T>(..)`. Each argument is a TypeArgument. Absent when no argument is readable, on a
   * tuple, and wherever the receiver's built-in is not read from such an annotation or initializer.
   * ts-path rule 5d reads it.
   */
  readonly receiverTypeArgs?: readonly TypeArgument[];
  /**
   * TypeScript and TSX only (controller decision 533): set beside `receiverCall` with no
   * `receiverPath` when the call's result is null-safe at the site: the receiver is wrapped in `!` or
   * followed by `?.`, or it is a form (A) variable whose initializer is wrapped in `!`. ts-path rule
   * 5d reads it for a member whose lib return adds `| undefined`.
   */
  readonly receiverCallNullSafe?: true;
  /**
   * Python only (controller decisions 347e and 347f, BMO-187): on a `call` or `base` site of one name
   * part N in the adapter's builtin table (the call table for a call, the type table for a base), with
   * no computedReceiver and no boundLocally, and, for a call, no same-file target (I11's resolved
   * case), what `LanguageAdapter.builtinReach` answers at the site's name token:
   * - `'certain'` for `'builtin'`: CPython's lookup of N at the site reaches the builtins. Pass B
   *   writes I11's builtin CALLS for a call and mints the builtin SYMBOL (the call form `N().`, the
   *   type form `N#` for a base).
   * - `'wildcard'` for `'wildcard'`: nothing binds N but a module-level wildcard import may. Pass B
   *   mints the same SYMBOL and writes no edge; the resolver decides from what the wildcard's modules
   *   export.
   * Absent otherwise (`'bound'`: something binds N): no builtin edge, no builtin SYMBOL. A resolver
   * answers a site builtin only from this carrier (C-RESOLVE, decision 347e).
   */
  readonly builtin?: 'certain' | 'wildcard';
  /**
   * Only on an `import` site whose bound name an `except ImportError` handler binds after its try
   * statement's body bound that name by import (controller decision 166): the binding the normal
   * path never makes. Pass B sets it from `LanguageAdapter.importFallbacks`.
   */
  readonly importFallback?: true;
  /**
   * Only on a Python whole-module import site written with `as` (`import a.b as s`, `import a as
   * s`): controller decision 278. It tells python-path that `s` names a.b, where an unaliased
   * `import a.b` binds `a` to the package a.
   */
  readonly aliased?: true;
}

// ── The result ──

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
  /** A pure function of the four arrays; unchanged when only revision_id changes (I18, Q7). */
  readonly elementDigest: string;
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
   * class and interface TYPE_DECL (a class declaration, abstract or not; a class expression, as
   * `const C = class {}`, is a MEMBER and lists nothing), in source order: a method (an
   * overload signature or a method with or without a body, each its own entry), a method signature,
   * a field, a property signature, a constructor parameter property (a parameter with an
   * accessibility, `override` or `readonly` modifier; its fqn is its MEMBER's, decision 516), a get or set accessor. Constructors, index signatures,
   * call and construct signatures, static blocks and members with a computed name are not listed;
   * nor is anything a type inherits. A member whose name is a string (`'N'`, or computed, `['N']`) is
   * listed under N with no `fqn` or type field (BMO-174): it has no node, and a lookup that passed over
   * it would answer a base's N. Absent when the file lists no entry, and for Python. A non-graph
   * channel: it never reaches toWriteOp, the digest or a store.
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
   * fqn. Absent when the file lists no entry, and for every other grammar. A non-graph channel: it
   * never reaches toWriteOp, the digest or a store.
   */
  readonly returnTypes?: readonly DeclaredReturn[];
  /**
   * The `extends` bases of the file's top-level classes and interfaces (BMO-229 R1f, controller
   * decision 419; JavaScript since BMO-174, decision 497): for a TypeScript, TSX or JavaScript file, one entry per class (abstract or not) or interface
   * TYPE_DECL declared at the file's top level (R1d's rule: a direct statement of the program,
   * alone or under `export`) whose header has an `extends` clause, in source order. A class or
   * interface declared anywhere else (in a function, a block, a namespace), a class expression, an
   * ambient `declare class` (no TYPE_DECL) and a type with no `extends` (an `implements` clause alone
   * included) give no entry. Absent when the file lists no entry, and for Python. A
   * non-graph channel: it never reaches toWriteOp, the digest or a store.
   */
  readonly typeBases?: readonly TypeBases[];
  /**
   * What the file's AUGMENTATION BLOCKS add to declarations outside the workspace (BMO-237,
   * controller decisions 423 and 427): for a TypeScript or TSX file, present exactly when the file
   * holds at least one block (FileAugmentation states blocks, names, carries and merges); absent
   * otherwise, and for every other grammar. A non-graph channel: it never reaches toWriteOp, the
   * digest or a store. ts-path's external-root and built-in answers read it through
   * DefinitionLookup.augmented.
   */
  readonly augmentation?: FileAugmentation;
  /**
   * The class statements of a Python file (BMO-244 part 1, controller decisions 432 and 437):
   * `pythonClassesOf` of the extract's tree (the adapter's `treeFor` answer, decision 346c) and of
   * the extraction's own nodes, edges and refSites, present exactly when the grammar is `python`,
   * the tree is not an ERROR node, and the file has at least one class statement, rename or entry of
   * `variables` (BMO-265). Absent otherwise, and for every other grammar. A non-graph channel: it never reaches toWriteOp, the
   * digest or a store. A resolver reads it through DefinitionLookup.pythonClasses.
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
   * that is written as a plain identifier T, with or without type arguments (`B`, `B<X, Y>`), and
   * is not a type parameter of the declaring type. T is written in this file: a DefinitionLookup
   * reader finds it here (decision 394). `implements` is never read (it adds no members).
   */
  readonly bases: readonly string[];
  /**
   * `false` when some base is not such a name: a qualified name (`ns.B`), a call or mixin
   * (`mixin(B)`), any other expression, or a type parameter of the declaring type. A reader refuses
   * a walk through an entry that is not complete.
   */
  readonly complete: boolean;
}

/** One function or method declaration's declared return type (ExtractedFile.returnTypes). */
export interface DeclaredReturn {
  /** The fqn of the SYMBOL the declaration's METHOD node DEFINES. */
  readonly fqn: string;
  /**
   * T, when the declaration's return type annotation, once parentheses and the `undefined` and `null`
   * members of a union are removed, is a type reference whose name is the plain identifier T, with or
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
   * function or object type, a qualified name, a type predicate), so an overload that disagrees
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
   * copies every property of its second parameter onto its first.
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
   * whose name is the plain identifier T, with or without type arguments, and T is not a type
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
}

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

/**
 * One name a module exports by a statement of its own (controller decision 205): `name` is the name
 * an importer writes (`default` for a default export), `local` the module-level name it exports;
 * absent when the export has no name in the module (`export default <expression>`).
 *
 * In a CommonJS file's table (`ModuleExports.commonJs`, BMO-267) the name `export=` stands for
 * `module.exports` itself, and an entry says what the export holds: `local`, a module-level name;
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

export type ExtractErrorCode =
  | 'root-type-mismatch'
  | 'grammar-unsupported'
  | 'tier-disabled'
  | 'budget-invalid'
  | 'path-not-relative'
  | 'adapter-missing'
  | 'internal';

/** Every failure is an outcome; extract never throws (I4) and never answers an unknown grammar empty (I25). */
export type ExtractOutcome =
  | { readonly kind: 'ok'; readonly file: ExtractedFile }
  | {
      readonly kind: 'truncated';
      readonly file: ExtractedFile;
      readonly truncation: {
        readonly limit: 'maxNodes' | 'maxDepth';
        readonly limitValue: number;
        readonly droppedAtNodeType: string;
        readonly droppedRange: SourceRange;
      };
    }
  | {
      readonly kind: 'failed';
      readonly error: {
        readonly code: ExtractErrorCode;
        readonly message: string;
        readonly path: string;
      };
    };

// ── Coverage (I13, I14) ──

export type Disposition =
  | { readonly state: 'emits'; readonly fromNodeTypes: readonly string[] }
  | {
      readonly state: 'not-mine';
      readonly owner:
        | 'filesystem-tier'
        | 'resolve-pass'
        | 'analysis-pass'
        | 'manifest-pass'
        | 'meta';
    }
  | {
      readonly state: 'declared-not-emitted';
      readonly reason: string;
      readonly trackingId: string;
    };

/**
 * One construct of the grammar that the adapter reads and does not emit, though a label it emits
 * might hold it (controller decision 201(b), an amendment of this type): declared-not-emitted at
 * the construct level, so a per-label `emits` does not hide it.
 */
export interface ConstructGap {
  /** Its name, unique within the manifest (`interface`, `multi-declarator variable statement`). */
  readonly construct: string;
  /** The grammar node types it is written as (`reason` says when only some of them are). */
  readonly nodeTypes: readonly string[];
  readonly reason: string;
  readonly trackingId: string;
}

/** Total over the 18 labels and 20 edge types: silence is unrepresentable (I13). */
export interface CoverageManifest {
  readonly contractVersion: string;
  readonly grammarId: GrammarId;
  readonly nodes: Readonly<Record<NodeLabel, Disposition>>;
  readonly edges: Readonly<Record<EdgeType, Disposition>>;
  /** The constructs read and not emitted, in a fixed order (decision 201(b)); absent: none declared. */
  readonly gaps?: readonly ConstructGap[];
}

export interface Extractor {
  readonly contractVersion: string;
  readonly grammars: readonly GrammarId[];
  coverage(grammarId: GrammarId): CoverageManifest;
  /** Synchronous and pure: no I/O (I2), deterministic (I3), never throws (I4). */
  extract(request: ExtractRequest): ExtractOutcome;
}

// ── The language adapter: salience is decided here and nowhere else ──
// The walker owns descent, scopes, ordinals, ids, SYMBOL minting and edges. An adapter only says what one
// node means, from a frozen table compiled in per grammar; `undefined` means "no node for this" (sparse
// by design). Ported from archive f18ee71:packages/engine/src/extract/adapter.ts.

export type TypeDeclKind = (typeof TYPE_DECL_KIND)[number];
export type MethodKind = (typeof METHOD_KIND)[number];
export type CallKind = (typeof CALL_KIND)[number];

/**
 * Whose direct children are classified: a Python `def` in a class body is a method, at MODULE a function.
 * `'METHOD'`: a METHOD body, scanned for nested declarations only (controller decision 193 (4)).
 */
export type ContainerKind = 'MODULE' | 'TYPE_DECL' | 'METHOD';

export interface ParamInfo {
  readonly name: string;
  readonly node: SyntaxNode;
  /**
   * Its 0-based position among its def's params, written as the PARAM's `ordinal`. A param the adapter
   * dropped for a MISSING or empty name still holds its position (decision 114), so the ordinals of
   * a def's params can skip a number.
   */
  readonly ordinal: number;
  readonly typeText?: string;
  readonly defaultText?: string;
}

export interface TypeDeclInfo {
  readonly declares: 'TYPE_DECL';
  readonly name: string;
  /**
   * The name token (the class's `name` field): the TYPE_DECL's nameRange, written as `name_range`
   * (controller decision 193).
   */
  readonly nameNode?: SyntaxNode;
  readonly kind: TypeDeclKind;
  readonly exported: boolean;
  readonly structural: boolean;
  readonly docstringHead?: string;
  /** Its own body, whose direct children are classified with container `TYPE_DECL`. */
  readonly body: SyntaxNode | undefined;
  /**
   * The syntax errors of its header, in source order; absent when there are none. Python's are the
   * ERROR nodes directly under the class node outside its body (decision 117); TypeScript's are every
   * ERROR subtree and MISSING node in its statement outside its body (controller decision 215). Each
   * is one UNKNOWN in this TYPE_DECL's scope, whatever its type, before its body's children.
   */
  readonly headerErrors?: readonly SyntaxNode[];
  /** Its positional bases that are dotted names, in source order; absent when there are none (decision 126). */
  readonly bases?: readonly BaseInfo[];
  /**
   * False when the declaration has a base the adapter did not read into `bases` (an implements or
   * interface extends clause, a base that is no name chain, a damaged header, a Python splat or
   * call); absent means true (controller decision 272, C-EXTRACT I27).
   */
  readonly basesComplete?: boolean;
  /**
   * Its decorator nodes in source order, when some are not direct children of the classified node
   * (controller decision 224, additive: TypeScript's `export @d class C {}` holds `@d` in the class
   * inside the export statement). Pass B visits these in place of the classified node's direct
   * children; absent: those.
   */
  readonly decorators?: readonly SyntaxNode[];
}

/** One base of a class: a `base` ref site at its last segment (decision 126, I20). */
export interface BaseInfo {
  /** The dotted name's segments, outermost first (`['abc', 'ABC']`); for `G[T]`, G's. */
  readonly nameParts: readonly string[];
  /** The last segment's token, where the ref site points. */
  readonly nameNode: SyntaxNode;
  /**
   * Set only for ONE name in the adapter's builtin TYPE table (`Exception`, `object`): the type
   * SYMBOL Pass B mints for this base site (controller decision 132).
   */
  readonly builtin?: BuiltinTarget;
}

export interface MethodInfo {
  readonly declares: 'METHOD';
  readonly name: string;
  /** The name token: the METHOD's nameRange, written as `name_range` (decision 113). */
  readonly nameNode?: SyntaxNode;
  readonly kind: MethodKind;
  readonly signature: string;
  readonly exported: boolean;
  readonly async: boolean;
  /**
   * Set by the TypeScript and JavaScript adapters (controller decision 334), on a class member declared
   * `static`. Pass B reads it for `RefSite.thisMethod`; it is written as no property.
   */
  readonly static?: true;
  /**
   * Set only by the TypeScript adapter (controller decision 334), on a class member whose
   * accessibility modifier is `private`. Pass B reads it for `RefSite.thisMethod`; it is written as
   * no property.
   */
  readonly privateAccess?: true;
  readonly docstringHead?: string;
  readonly params: readonly ParamInfo[];
  /**
   * The METHOD's `params_count` when the adapter reads parameters that no PARAM stands for (BMO-247,
   * set by the TypeScript, TSX and JavaScript adapter): `params.length` plus one for each destructuring
   * pattern (`{ a }`, `[a]`, with a default or a type, or behind `...`), which keeps its position and
   * gives no PARAM. A MISSING or empty name and a TypeScript `this` parameter count none (decision
   * 114). Absent: `params_count` is `params.length`.
   */
  readonly paramsCount?: number;
  /** The region Pass B descends for CALLs. Nested named declarations in it are not descended (decision 92). */
  readonly body?: SyntaxNode;
  /**
   * REAL (A2b, controller decision 417): true when `body` is an expression (an arrow's `=> E`), not a
   * block of statements. Pass A then asks `nestedDeclarations` about the body whole: its own children
   * are no statements, and a function or callback forming it fills a slot only the body itself shows
   * (an argument list in the body; a curried arrow's `$return`).
   */
  readonly expressionBody?: true;
  /**
   * The names its declaration binds outside its body that are no PARAM, in source order; absent when
   * none (controller decision 224(c), additive: TypeScript's destructured parameters' names and a
   * function expression's own name). Pass B adds them to its body region's REACHING_DEF shadow set.
   */
  readonly bindsOutsideBody?: readonly string[];
  /**
   * Set only by an adapter that reports damaged declarations (controller decision 215: TypeScript's):
   * the syntax errors in its statement outside its body, in source order; absent when none. Each is
   * one UNKNOWN in its container's scope, right after its PARAMs, when it is declared in a MODULE or
   * TYPE_DECL; none in a METHOD body.
   */
  readonly syntaxErrors?: readonly SyntaxNode[];
  /**
   * Present and true only for a METHOD read from a `function_signature`, `method_signature` or
   * `abstract_method_signature`: an overload, interface or abstract member, which has no body
   * (BMO-224).
   */
  readonly bodiless?: boolean;
  /**
   * The normalised body fingerprint (BMO-226 U-a, decisions 373, 398): `bodyHash` of body-hash.ts. Absent with
   * no body or an empty one. Written as METHOD.body_hash.
   */
  readonly bodyHash?: string;
  /**
   * REAL (A1, controller decision 415): present and true only on the METHOD of a TypeScript or TSX
   * object-literal function member (a `pair` with a static key whose value is an arrow, a function
   * expression or a generator, or an object-literal `method_definition`). It binds no name of a scope:
   * the walker writes no SYMBOL and no DEFINES edge for it. One that is stored on a property of something
   * the file names, or on `this` in a class, gets both after the walk (assigned-functions.ts, BMO-263).
   * Written as METHOD.inline.
   */
  readonly inline?: true;
  /**
   * REAL (BMO-263, controller decision 516): the class fields that a constructor's parameters declare, in
   * source order; only on the METHOD of a constructor with a body, only for TypeScript and TSX, absent
   * when there is none. The walker writes each as a MEMBER of the class, with its SYMBOL, after the
   * constructor's PARAMs, as it does a field the body declares; the parameter is still a PARAM of the METHOD.
   */
  readonly parameterProperties?: readonly ParameterProperty[];
}

/** A constructor parameter that declares a field of its class (`constructor(private x: T)`, BMO-263). */
export interface ParameterProperty {
  readonly node: SyntaxNode;
  readonly info: MemberInfo;
}

export interface MemberInfo {
  readonly declares: 'MEMBER';
  readonly name: string;
  /**
   * The name token of `name` (the target identifier, or a `type` alias's name): the MEMBER's
   * nameRange, written as `name_range` (controller decision 193).
   */
  readonly nameNode?: SyntaxNode;
  readonly typeText?: string;
  readonly visibility?: string;
  /**
   * Set only by an adapter whose module-level variables can be exported (owner decision 208,
   * controller decision 211(a): TypeScript's, on a variable statement's MEMBER): whether the statement
   * itself exports it (`export const`). The walker writes the MEMBER's `exported` only when this is
   * set, by a TYPE_DECL's rule (walk.ts); never set on a class field, an interface property or an
   * enum member, nor by Python.
   */
  readonly exported?: boolean;
  /**
   * Set only by an adapter whose variables can be written again after their declaration (controller
   * decision 224(c), additive: TypeScript's `let` and `var`): a module-level MEMBER with it is no
   * REACHING_DEF source, since a write elsewhere in the file may come between it and a call.
   */
  readonly reassignable?: true;
  /** BMO-229 R1i (decision 420): TypeScript only, a class field declared `static`; written as no property. */
  readonly static?: true;
  /** Its initializer, an expression region of its own. */
  readonly value?: SyntaxNode;
  /**
   * A module-level `__all__` whose value is a literal list or tuple of names: those names in order,
   * written as the MEMBER's `all_names` (controller decision 134). Absent otherwise.
   */
  readonly allNames?: readonly string[];
  /**
   * Python (controller decision 347f Q2, BMO-187): `true` when the statement is an annotated
   * assignment with no value (`x: int`), which binds nothing at run time (CPython compiles no store;
   * symtable reports it assigned). Written as the MEMBER's `annotation_only`. Absent otherwise.
   */
  readonly annotationOnly?: true;
  /**
   * Python (controller decision 347f Q3 B, BMO-187): `true` on a MEMBER that carries `allNames` when
   * its `__all__` is exact: the assignment is a statement directly in the module (not under an if,
   * try, with, for, while or match), and no identifier in the file but the assignment's own target
   * has the text `__all__` (no augmentation, `.append`, `.extend`, `del`, `global`, second assignment
   * or any other read or write; a string or a comment is no identifier). Written as the MEMBER's
   * `all_exact`. Absent otherwise.
   */
  readonly allExact?: true;
  /**
   * The statement's other target names after `name`, in source order (controller decision 137: a
   * tuple or list target, `A, B = ...`): each one more MEMBER after this one, with this one's range
   * and typeText and no value or allNames. Absent when the statement binds one name.
   */
  readonly moreNames?: readonly string[];
  /**
   * The name token of each `moreNames` entry, entry k for the k-th (decision 193): each such MEMBER's
   * nameRange. Present exactly when `moreNames` is.
   */
  readonly moreNameNodes?: readonly SyntaxNode[];
  /**
   * Set only by an adapter that reports damaged declarations (controller decision 215: TypeScript's):
   * the syntax errors in its statement, its value included, in source order; absent when none. Each
   * is one UNKNOWN in its container's scope, right after the statement's MEMBERs.
   */
  readonly syntaxErrors?: readonly SyntaxNode[];
}

export type DeclarationInfo = TypeDeclInfo | MethodInfo | MemberInfo;

/** One call argument; `identifier` is set only for a bare name (REACHING_DEF's one match shape). */
export interface ArgInfo {
  readonly node: SyntaxNode;
  readonly identifier?: string;
}

/**
 * One call site as syntax. The adapter does not attribute it (the archive's resolveCallee is REMOVED,
 * U6a.2): the walker resolves a bare name bound in this file and emits a RefSite for every other bound
 * name (controller decision 93, sprint U6a.2-4, which may extend this shape additively).
 */
export interface CallInfo {
  readonly emits: 'CALL';
  readonly kind: CallKind;
  /** `CALL.callee_name`: the last callee segment (`greet` in `g.greet()`). */
  readonly calleeName: string;
  /** `CALL.receiver_text`: the receiver as written; absent for a bare-name call. */
  readonly receiverText?: string;
  /** The callee chain, outermost first (`['g', 'greet']`); empty for a computed callee. */
  readonly nameParts: readonly string[];
  /** The last segment's token, where a ref site points (I20); absent for a computed callee. */
  readonly nameNode?: SyntaxNode;
  /** The receiver's token, for its receiver site (declined `receiver-unknown` in v1, I12). */
  readonly receiverNode?: SyntaxNode;
  readonly args: readonly ArgInfo[];
  /**
   * The adapter's builtin table's answer for a bare callee (U6a.2-4a, additive per decision 93): the
   * walker mints this external SYMBOL and a CALLS `external` edge only when no top-level declaration
   * of this file binds the name (I11: external only from the adapter's builtin table).
   */
  readonly builtin?: BuiltinTarget;
  /**
   * The nodes Pass B walks after this CALL in place of the classified node's named children
   * (controller decision 224, additive): TypeScript's `await` CALL gives its call's own named
   * children, so the awaited call is this one CALL. A decorator CALL without it walks its args only;
   * with it (decision 350c, Python's: the callee part holds a call) it walks `walkInto` the same way.
   */
  readonly walkInto?: readonly SyntaxNode[];
  /**
   * BMO-221 (decision 367, additive): a TypeScript or JavaScript `import(e)` whose first argument is
   * not a literal. Pass B writes `CALL.resolution_status: 'dynamic'` on it (it has no callee name, so
   * no call ref site).
   */
  readonly dynamic?: true;
}

/** A builtin's SYMBOL, as `makeSymbolFqn`'s external parts (archive builtins/python-stdlib.ts). */
export interface BuiltinTarget {
  readonly scheme: string;
  readonly package: string;
  readonly descriptors: readonly SymbolDescriptor[];
}

/** One name an import statement binds: one `import` ref site (I20). */
export interface ImportBindingInfo {
  /** The imported name's token, never the alias: where the ref site points (I20). */
  readonly nameNode: SyntaxNode;
  /** The imported name's segments (`['os', 'path']`, `['helper']`, `['*']`). */
  readonly nameParts: readonly string[];
  /** The ref site's `importBinding`, as RefSite defines it. */
  readonly binding: NonNullable<RefSite['importBinding']>;
  /** Whether the name is part of the file's exported surface when the import is module-level (decision 94). */
  readonly exported: boolean;
  /** A whole-module import written with `as`: Pass B copies it to the site's `aliased` (decision 278). */
  readonly aliased?: true;
}

/** One import statement as syntax (BMO-134): one IMPORT node, one ref site per binding. */
export interface ImportInfo {
  readonly emits: 'IMPORT';
  /** `IMPORT.source_text`: the module the statement names. */
  readonly sourceText: string;
  /** `IMPORT.imported_names`: the names it takes from that module, as the module spells them. */
  readonly importedNames: readonly string[];
  /** `IMPORT.alias`: absent unless the adapter's rule gives one. */
  readonly alias?: string;
  /** `IMPORT.is_type_only`. */
  readonly typeOnly: boolean;
  /** In source order. */
  readonly bindings: readonly ImportBindingInfo[];
  /**
   * BMO-221 (decisions 366, 376, additive): a TypeScript or JavaScript `import(<literal>)` call, not
   * an import statement. Pass B writes `IMPORT.is_dynamic: true` for it, and `IMPORT.is_deferred:
   * true` when its region is deferred (decision 368). Absent for an import statement.
   */
  readonly dynamic?: true;
  /**
   * BMO-221 (additive): the nodes Pass B visits after this IMPORT, in its region, as CallInfo's
   * `walkInto`: a dynamic import's arguments after its specifier (`{ with: ... }`), so a call there
   * stays a CALL. Absent: the IMPORT is not descended.
   */
  readonly walkInto?: readonly SyntaxNode[];
}

/** Pass B's verdict on one node of an expression region; `undefined` means descend ordinarily. */
export type ExpressionVerdict =
  | CallInfo
  | ImportInfo
  | { readonly emits: 'none'; readonly descend: 'transparent' }
  | { readonly emits: 'none'; readonly descend: 'stop' }
  /**
   * Decision 345 (additive, language-neutral): no element; Pass B and the statement tier's call walk
   * visit `walkInto` in place of the node's named children. Its nodes may be views: plain objects of
   * SyntaxNode's shape, with no parent, that an adapter builds to present part of the tree as the
   * language's own AST reads it (`nodeKey`, type and span, is a view's id key in both walks). First use:
   * TypeScript, for a generic call the grammar binds under a prefix or binary operator (BMO-175's awaited
   * call among them, decision 345; D2, decision 346d, the rest) and the outermost node of a postfix chain
   * on it: the operators, the chain and the call as tsc reads them.
   */
  | { readonly emits: 'none'; readonly descend: 'into'; readonly walkInto: readonly SyntaxNode[] };

/**
 * REAL (9N2, BMO-181, controller decision 399): one answer of `LanguageAdapter.nestedDeclarations`:
 * the declaration's node, and `thisRebound: true` when an inline function between the asked node and
 * it rebinds `this` (absent otherwise).
 */
export interface NestedDeclaration {
  readonly node: SyntaxNode;
  readonly thisRebound?: true;
  /**
   * REAL (A1, controller decision 415): present only when `node` is an object-literal function member
   * (a `pair` or an object `method_definition`). `anchor` is the id scope segments between the
   * enclosing container's scope and the member's key: the anchor (the nearest variable declarator's
   * name; failing that the callee's last segment of the enclosing call or `new`, written `name()`;
   * `default` under `export default`; else none), then the keys of the objects that enclose it.
   */
  readonly inline?: {
    readonly anchor: readonly string[];
    /**
     * A2a (controller decision 416): present only when `node` is a call or `new` argument function or
     * an IIFE's: its METHOD, read by the adapter, since its name comes from the call that holds it and
     * a SyntaxNode has no parent, so `classify(node)` cannot read it.
     */
    readonly method?: MethodInfo;
    /**
     * A2b (controller decision 417): present only for a returned function (`$return`): its scope is
     * its returner's own id path, not the container's, so T' never flattens it (a curried arrow
     * nests, `add.$return.$return`) and `anchor` is empty.
     */
    readonly returned?: true;
  };
}

/**
 * What one function scope binds (controller decision 147b): LanguageAdapter.functionScope's answer
 * for a node that opens one.
 */
export interface FunctionScope {
  /**
   * Every name the scope binds by a form other than an import, in any order, repeats allowed, minus
   * the names a `global` or `nonlocal` statement of the scope declares.
   */
  readonly bound: readonly string[];
  /** Every name an import statement of the scope binds (its local name; a wildcard binds none). */
  readonly imported: readonly string[];
  /**
   * N2 (BMO-196, controller decision 350, optional and additive): every name a `global` statement of
   * the scope declares, in any order. Pass B's frame search stops at such a name (not bound locally):
   * the name is the module's in this scope and in every scope it encloses that does not bind it,
   * never an enclosing function's (CPython's LOAD_GLOBAL). Absent: none.
   */
  readonly declaredGlobal?: readonly string[];
  /**
   * The descendants that the enclosing scope evaluates, each with everything under it (a lambda's
   * parameter list, a comprehension's first iterable). The walker visits them in the enclosing
   * scope and visits everything else under the node in this one.
   */
  readonly outside: readonly SyntaxNode[];
}

/** One binding of a class body (controller decision 154). */
export interface ScopeBinding {
  readonly name: string;
  /** True for an import statement's local name (decision 147b's `imported`), false for any other form. */
  readonly imported: boolean;
  /** The identifier that binds the name, or the import statement for an import. */
  readonly node: SyntaxNode;
}

/** What a class binds (controller decision 154): LanguageAdapter.classScope's answer. */
export interface ClassScope {
  /** Every binding of its body in source order, minus the names a `global` or `nonlocal` declares there. */
  readonly bindings: readonly ScopeBinding[];
  /** Its PEP 695 type parameter names in order, bound for its whole body and its methods. */
  readonly typeParams: readonly string[];
}

/**
 * One statement of an `except ImportError` handler that binds again names its try statement's body
 * binds by import (controller decision 166): an entry of `LanguageAdapter.importFallbacks`.
 */
export interface ImportFallback {
  /**
   * The handler statement, as Pass A or Pass B classifies it: an import statement, a def or class
   * (a decorated one's `decorated_definition`), an assignment's `expression_statement`, or a `type`
   * alias statement.
   */
  readonly statement: SyntaxNode;
  /** The names it binds that the try body binds by import, in source order. */
  readonly names: readonly string[];
}

/** Where CPython's lookup of a builtin-table name ends at a site (`LanguageAdapter.builtinReach`). */
export type BuiltinReach = 'builtin' | 'wildcard' | 'bound';

/**
 * The variables that are another name for `this` (this-aliases.ts): by the start of each identifier that
 * names one, the start of the function or class member whose `this` it holds.
 */
export type ThisAliases = ReadonlyMap<number, number>;

/** The parts of a class member that run with the class's `this` (`RefSite.thisMethod`'s regions). */
export interface ThisParts {
  /** Whether that `this` is the class itself: a static member's, a static block's. */
  readonly isStatic: boolean;
  /** A block's or method's body, a method's parameters, a field's initializer; never a key or decorator. */
  readonly parts: readonly SyntaxNode[];
}

export interface LanguageAdapter {
  readonly grammarId: GrammarId;
  /** `SYMBOL.language`: a `.tsx` file's adapter still reports `typescript`. */
  readonly language: string;
  /** The grammar's root node type for a whole file (`module`, `program`). */
  readonly moduleRootType: string;
  /** The MODULE's `name` (`main.py` -> `main`). Its id scope is always `$root` (decision 92). */
  moduleName(path: WorkspacePath): string;
  /**
   * What one container child declares. `containerType` (controller decision 211, an amendment of
   * this type) is the kind of the TYPE_DECL whose body holds `node` when `container` is
   * `'TYPE_DECL'`, else undefined: an interface's member and a class's can share a node type (a
   * method signature named `constructor` is a constructor in a class and a method in an interface).
   */
  classify(
    node: SyntaxNode,
    container: ContainerKind,
    containerType?: TypeDeclKind,
  ): DeclarationInfo | undefined;
  classifyExpression?(node: SyntaxNode): ExpressionVerdict | undefined;
  /** Every name a region binds locally, so REACHING_DEF can shadow an outer binding. */
  localBindings?(regionRoot: SyntaxNode): readonly string[] | undefined;
  /**
   * A compound statement (Python's if/for/while/try/with/match, stop-list 196): the nodes the walker
   * visits in its place, in source order, as children of the same container one level deeper: each
   * clause body's statements and every other part of it. Not a scope, so it changes no id frame.
   * `undefined` for any other node.
   */
  compoundChildren?(node: SyntaxNode): readonly SyntaxNode[] | undefined;
  /**
   * The function scope a node opens (controller decision 147b, an amendment of this type): what it
   * binds, for Pass B's `boundLocally`. `undefined` for a node that opens none. TypeScript's
   * (controller decision 232) also answers a block, loop, catch or switch scope.
   */
  functionScope?(node: SyntaxNode): FunctionScope | undefined;
  /**
   * The blocks of a whole file whose imports are type-only (controller decision 152, an amendment of
   * this type): Pass B sets `IMPORT.is_type_only` for an import statement inside one of them, at any
   * depth. In source order. `undefined` when the language has none.
   */
  typeCheckingBlocks?(root: SyntaxNode): readonly SyntaxNode[] | undefined;
  /**
   * The class scope a node opens (controller decision 154, an amendment of this type): its body's
   * bindings and its type parameters, for Pass B's `boundLocally` in a class body and its methods.
   * `undefined` for a node that opens none.
   */
  classScope?(node: SyntaxNode): ClassScope | undefined;
  /**
   * The blocks of a whole file that run only as a script (controller decision 164b, an amendment of
   * this type): Pass B sets `IMPORT.is_main_only` for an import statement inside one of them, at any
   * depth. In source order. `undefined` when the language has none.
   */
  mainBlocks?(root: SyntaxNode): readonly SyntaxNode[] | undefined;
  /**
   * The import fallbacks of a whole file (controller decision 166, an amendment of this type), in
   * source order: Pass A sets `import_fallback: true` on a TYPE_DECL, METHOD or MEMBER whose
   * container child is an entry's `statement` and whose name is in its `names`, and Pass B marks the
   * import sites (and their IMPORT) of an import statement's names that are. `undefined` when the
   * language has none.
   */
  importFallbacks?(root: SyntaxNode): readonly ImportFallback[] | undefined;
  /**
   * The local names a whole file exports by a statement that declares nothing (controller decision
   * 201, an amendment of this type: TypeScript's `export { a }`, `export default a;`): Pass A sets
   * `exported: true` on a MODULE-level TYPE_DECL or METHOD of such a name, and on a MODULE-level
   * MEMBER of one whose `MemberInfo.exported` is set (controller decision 211(a)), and Pass B also treats a
   * module-level import binding whose `local` is one of them as exported (an interfaceHash re-export
   * entry, controller decision 203). `undefined` when the language has none (Python's export is its
   * name, read by `classify`).
   */
  exportedNames?(root: SyntaxNode): readonly string[] | undefined;
  /**
   * The names a whole file exports by statements of its own (controller decision 205, an amendment
   * of this type): `ExtractedFile.exports`. Never asked for an ERROR root. `undefined` when the
   * language has none.
   */
  moduleExports?(root: SyntaxNode): ModuleExports | undefined;
  /**
   * Whether Pass B writes CALLS edges (I11) for this adapter's calls (controller decision 224, an
   * amendment of this type). Absent or true: I11's same-file and builtin rule (Python's). false: no
   * CALLS edge for any call, so every call site is left to the resolver (TypeScript's, decisions 224
   * and 227: its call sites are sprint 88b's, which reads their `boundLocally`).
   */
  readonly writesCallEdges?: boolean;
  /**
   * Whether Pass B walks the body of each METHOD Pass A declares in a METHOD body (controller decisions
   * 339 and 339b, an amendment of this type: TypeScript's, TSX's and, since decision 444,
   * JavaScript's; absent for Python, whose graph is unchanged). With it, each such METHOD with a
   * body is a region of its own, walked after every other region of the file in Pass A's emission
   * order (pass-b.ts `walkNestedRegions` states the rules); the enclosing region still stops at it,
   * so no id an earlier region writes moves.
   *
   * N2 (BMO-196, controller decision 350 Q1 and Q5, an amendment of this type): `'every-depth'` is
   * Python's. Pass A then declares a def or class at any depth of a METHOD body (in a nested METHOD's
   * body, and in the body of a class declared there, a compound statement's included), never a MEMBER
   * there, and every METHOD so declared is a nested region by the same rules, its enclosing METHOD the
   * nearest one whose body holds it (through any class between). `true` keeps decision 339's depth of
   * one for that first scan (TypeScript's, TSX's and JavaScript's). Controller decision 399 (BMO-181)
   * declares what the scan stops at, at any depth, in a second phase when `nestedDeclarations` is
   * also set.
   */
  readonly walksNestedBodies?: true | 'every-depth';
  /**
   * 9N1 (BMO-228, controller decision 396 amending 326; an amendment of this type, optional and
   * additive): whether each METHOD Pass B walks as a nested region (`walksNestedBodies`; pass-b.ts
   * `walkNestedRegions`) gets the statement tier: with it and a statement reader (`PassBInput.statements`),
   * right after Pass B walks that region, `emitMethodTier` writes the METHOD's tier by the rules a
   * top-level METHOD's follows (its id, id scope, its container child's range, its repeat ordinal, the
   * file's CALL and IMPORT ids so far and Pass B's per-scope ordinal counts). The nested regions run
   * after every other region, so every earlier tier id stays as it was, and a scope the METHOD shares
   * with another (a repeat ordinal, I7) continues its count. TypeScript's, TSX's and Python's
   * (decision 402, BMO-202); for Python, whose hook writes REACHING_DEF, the region's sparse PARAM
   * edges are held and dropped once its tier is written, as for a top-level METHOD; absent for
   * JavaScript (no statement tier).
   */
  readonly tiersNestedBodies?: true;
  /**
   * REAL (9N2, BMO-181, controller decision 399, amending decisions 92, 193 (4) and 339 for
   * TypeScript and TSX; an amendment of this type, optional and additive): the nested declarations
   * below `node` that Pass B's region walk stops at, in source order: each node `classifyExpression`
   * answers `descend: 'stop'` for as a nested named declaration (a function or generator declaration,
   * a class, abstract class, interface, type alias or enum declaration, a `const` whose one
   * declarator's value is a function), reached through everything else Pass B descends (blocks,
   * control flow, expressions, inline functions, object-literal methods), never through one of them,
   * a type position, a namespace or an ERROR. When `node` itself is an ERROR, a type position, a
   * namespace, a module or a `declare` block, the answer is `[]`. `thisRebound` is set when an inline
   * function on the way rebinds `this` (`rebindsThis`). With it and `walksNestedBodies: true`, Pass A
   * declares each such node in a METHOD body that it does not declare directly, at any depth, and the
   * methods of each class declared there, in a second phase after every other declaration of the file
   * (walk.ts states the rules), so no existing id moves. TypeScript's, TSX's and, since decision
   * 444 (BMO-248 part 2), JavaScript's (the same function); absent for Python (whose
   * `'every-depth'` reads its compound statements).
   */
  nestedDeclarations?(node: SyntaxNode): readonly NestedDeclaration[];
  /**
   * N2 (BMO-196, controller decision 350, an amendment of this type, optional and additive): the
   * parts of a container child's node that its statement evaluates when it runs, other than its
   * decorators, a MEMBER's value and a body, in source order; `[]` when it has none. Pass B walks them
   * for CALLs and IMPORTs in the region that holds the statement (pass-b.ts states where and when), so
   * the scope a call gets is the one that evaluates it. Python's: for a `function_definition` (also
   * one a `decorated_definition` wraps) its `type_parameters`, `parameters` and `return_type` fields;
   * for a `class_definition` (also wrapped) its `type_parameters` and `superclasses`; for an
   * `expression_statement` whose only named child is an `assignment` with a `type` field (an annotated
   * MEMBER), that `type`; each only when present. Absent: none are walked (TypeScript's, today).
   */
  definitionParts?(node: SyntaxNode): readonly SyntaxNode[];
  /**
   * D2 (owner decision 346, controller decisions 346d, 346e and 346f; an amendment of this type, optional and
   * additive): the first point in source order where the grammar reads the file, with no damage in the
   * tree there, otherwise than the language's own parser does, in a shape the walker cannot repair;
   * `undefined` when there is none. Asked once per extract, on the request's root; the extractor passes
   * it to syntaxErrorOf, so ExtractedFile.syntaxError reports it with kind `misread` when it comes before
   * the tree's first damage. TypeScript's and TSX's (typescript-misread.ts `firstMisread`, C-EXTRACT's
   * family 2); absent for Python and JavaScript.
   */
  misreadAt?(root: SyntaxNode): SyntaxPoint | undefined;
  /**
   * Whether Pass B marks `boundLocally` by a call site's first name part (controller decision 234, an
   * amendment of this type: TypeScript's, whose `functionScope` also answers blocks, loops and catch
   * clauses). Absent: only a bare-name site, by decision 147b's rule (Python's).
   */
  readonly boundLocallyByFirstPart?: true;
  /**
   * Python's dotted-site rule (controller decision 278; C-EXTRACT states it apart from decision
   * 147b): asked once per file, it gives the checker Pass B asks, for a call site with two or more
   * name parts (no computedReceiver) and for a base site with two or more, whether the first name
   * part, read at the site's node, may be bound by anything but an import statement of the site's
   * own ref scope or of the module. A true answer sets the site's `boundLocally`.
   */
  dottedFirstPartBound?(root: SyntaxNode): (node: SyntaxNode, name: string) => boolean;
  /**
   * Python's builtin reach (controller decisions 347e and 347f, BMO-187; C-EXTRACT states it in
   * full): asked once per file, it gives the checker Pass B asks, at the name token of a bare-name
   * call or base site whose name is in the builtin table, where CPython's lookup of `name` there ends,
   * position-blind (decision 347f Q1 A):
   * - `'bound'` when a scope on the site's lookup chain binds `name` before the module: a function,
   *   lambda, comprehension or type-parameter scope, or a class body for code directly in it (a class
   *   body is no enclosing scope for the functions, lambdas and comprehensions in it), by any binding
   *   form, an import at any depth included; a `nonlocal` declaration counts as such a binding. Also
   *   when the module binds `name` by any statement, an import included, or when a function or class
   *   body that declares `name` global binds it. An annotation with no value (`x: int`) binds nothing
   *   in a module or a class body (decision 347f Q2), and makes `name` local in a function.
   * - `'wildcard'` when nothing binds `name` and the module holds a wildcard import (`from m import
   *   *`, at module level, under any compound statement).
   * - `'builtin'` otherwise.
   * Absent: every such site is `'builtin'` (I11's reading before decision 347e).
   */
  builtinReach?(root: SyntaxNode): (node: SyntaxNode, name: string) => BuiltinReach;
  /**
   * TypeScript and JavaScript (controller decision 334; BMO-174): whether `node`, an inline function
   * value Pass B walks as `transparent`, gives its body a `this` of its own: true for a function expression, a
   * generator function expression and a `method_definition` (an object literal's method), false for
   * an arrow function. Pass B sets `RefSite.thisMethod` only when the adapter has this member, so a
   * language without it (Python's) never gets one.
   */
  rebindsThis?(node: SyntaxNode): boolean;
  /**
   * BMO-229 R1i (decision 420): TypeScript only, true when a class method's first parameter's pattern
   * is `this` (`m(this: T)`): its `this` is T, not the class, so the region has no `thisClass`.
   */
  declaresThisParam?(node: SyntaxNode): boolean;
  /**
   * TypeScript and JavaScript (BMO-174): the THIS REGIONS of one class member. Undefined for a node
   * that has none. Pass B asks it of the members Pass A declares nothing for: a static block, a member
   * with a computed or string name.
   */
  thisPartsOf?(member: SyntaxNode): ThisParts | undefined;
  /**
   * The adapter for one file (controller decision 338, BMO-170 part 1, an amendment of this type):
   * `extractFile` asks it once per extract, with the request's root, before Pass A (after the
   * request checks), and uses its answer in place of this adapter for everything else it asks about
   * that file: Pass A, Pass B, the per-file hooks and `moduleExports`. The answer has this adapter's
   * `grammarId`, `language` and `moduleRootType`. Absent: this adapter itself (Python's and
   * TypeScript's). JavaScript's binds the file's require names, which its `classify` and
   * `classifyExpression` read (javascript.ts).
   */
  forFile?(root: SyntaxNode): LanguageAdapter;
  /**
   * The tree one extract reads (controller decision 346c, BMO-184, an amendment of this type):
   * `extractFile` asks it once per extract, with the request's root, after the request checks and
   * before `forFile`, and every later step reads its answer in place of the request's root: `forFile`,
   * Pass A, Pass B, the per-file hooks, `moduleExports` and the Python floor (`pythonFloorOf`).
   * `syntaxErrorOf` reads the request's own root: it reports the parse's damage. The answer is the
   * root itself or a view of it: views as `ExpressionVerdict`'s `descend: 'into'` defines them
   * (decision 345), plain objects of SyntaxNode's shape that present the tree as the language's own AST
   * reads it, here of the whole tree. Absent: the request's root (TypeScript's and JavaScript's).
   * Python's is `repairSplats` (python-splat.ts).
   */
  treeFor?(root: SyntaxNode): SyntaxNode;
  /**
   * What only the whole file or the statement says about a MEMBER (controller decision 347f,
   * BMO-187, an amendment of this type): asked once per file, never for an ERROR root, it gives the
   * function Pass A asks with each MEMBER's classified child and `classify`'s answer, and writes the
   * answer in its place. Python's adds `annotationOnly` and `allExact`. Absent: `classify`'s answer.
   */
  memberFacts?(root: SyntaxNode): (node: SyntaxNode, info: MemberInfo) => MemberInfo;
  coverage(): CoverageManifest;
}

// ── The sealed set: resolution is a pass over every file, after every file is extracted (L-20, L-44) ──

/** Not exported: only `sealExtractedFiles` (U6a.2-2) can mint an ExtractedFileSet. */
declare const SEALED: unique symbol;

export interface ExtractedFileSet {
  readonly [SEALED]: true;
  readonly files: ReadonlyMap<WorkspacePath, ExtractedFile>;
  /** Every file's ref sites, in (path, site id) order. */
  readonly refSites: readonly RefSite[];
}

export type SealOutcome =
  | { readonly kind: 'ok'; readonly set: ExtractedFileSet }
  | { readonly kind: 'failed'; readonly duplicatePaths: readonly string[] };

/** `sealExtractedFiles`' signature, for its implementation to satisfy. */
export type SealExtractedFiles = (files: Iterable<ExtractedFile>) => SealOutcome;

/** A resolve pass takes only a sealed set: "resolve while still walking" does not typecheck. */
export type ResolvePassEntry = (set: ExtractedFileSet) => unknown;
