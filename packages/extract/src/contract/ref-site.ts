// C-EXTRACT, ref sites: C-RESOLVE's shape, declared again here because a contract may import only
// @cpg/model. apps/cli/src/contracts-agree.test-d.ts pins it to @cpg/resolve both ways. Types only; see
// ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { PythonDecorator, PythonReach, PythonValueType } from './python';
import type { BuiltinReceiver, RefKind, ResolutionReason, TypeArgument } from './ref-vocabulary';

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
   * A `type` site's source label when it is no METHOD (2026-12-22): `TYPE_DECL` for a field's
   * annotation in a class body, `MODULE` for one at module level; `nodeId` is that node. Absent: a METHOD.
   * Read it, never the id, to tell the source's kind (L-48).
   */
  readonly fromLabel?: 'TYPE_DECL' | 'MODULE';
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
   * parameters, a class's and a named function expression's own name; from a parameter default the
   * function's parameters, never what its body declares); a nearer binding is never skipped. Hoisting
   * and the temporal dead zone do not matter: a call before the declaration counts.
   * `local-functions.ts` (`localFunctionsOf`) states every rule and every refusal: a parameter, a
   * catch parameter, a let or var, a destructuring binding, a class, a const that is no function,
   * more than one binding, a binding with no METHOD or whose fqn another declaration shares, a name
   * written anywhere in the deciding scope, a call in a `with` or in a file with
   * a syntax error, a direct `eval` in a searched body of a non-strict file, Annex B's block functions
   * in a non-strict file, and a deciding scope that is the module. Absent otherwise. ts-path rule 4
   * reads it.
   *
   * Python (BMO-257, controller decision 491), on the same sites: the SYMBOL fqn of the METHOD of the
   * `def` or `async def` that is the only binding of N in the scope that decides it, or that binds N there
   * after every import of N, for a site after it (loop 15 item 4). That scope is the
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
   *   `null` members of a union are removed, is a type reference with the TYPE NAME
   *   T, with or without type arguments; or, with no annotation, the declarator's initializer, once
   *   parentheses are removed, is `new T(..)` or `new T<..>(..)` with the TYPE NAME T: a plain identifier, or a
   *   dotted name of them (`A.B.Q`; loop 13 decision 643), which a reader takes for a type only when a
   *   namespace or an `import * as A` holds Q. The `new`
   *   form gives no receiverType when the module scope declares T only as a type (an interface or a
   *   type alias) and declares no class, enum, function, variable or namespace of that name: a `new T`
   *   then reads the global value (decision 406). A module-level class T keeps it. An annotation
   *   naming T is not this form;
   * - no scope from the one where T is written (the annotation's or the `new` initializer's) out to
   *   the module (exclusive) binds T: no type parameter of that name, and no class, interface, type
   *   alias, enum or other binding of it in a function, block, loop or catch scope (so a `var`
   *   hoisted out of a scope that binds T gets none). Of a dotted T, none binds its first name as a value: a
   *   type of that name is another meaning;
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
   * The this-property form (BMO-229 R1b, decisions 394, 406 and 409; a class field's value and a static
   * block since loop 13 decision 604). It is also set on a `call` site
   * whose callee is `this.P.N` (nameParts `this`, P and N, no computedReceiver; `this.P!.N` and
   * `this.P?.N` alike) or `this.#P.N` (computedReceiver with nameParts N alone: a `#` name is not a
   * name chain to the call reader), with T the type P's declaration declares, when all of these hold:
   * - the site is in a this region of a class declaration C (`thisMethod`'s first bullet): a method's
   *   parameters or body, the value of a class field or a static block, reached through arrow functions
   *   only. The region is static when the method or field is, and a static block's is. A field's name and
   *   decorators are in none of C's: they run with the `this` around C;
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
   * The inherited `this.P` form (BMO-229 R1h, decision 420; TypeScript only). In a this region of such a
   * class C, when it is not static (a class field's value too: loop 13 decision 604): a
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
   * TypeScript, TSX and JavaScript (loop 13, decision 560): on a `call` read from an OBJECT that calls copy
   * names onto (an entry with `by`): the call runs before each of them has copied, the first of those
   * calls itself included. ts-path's rule 5e then reads no entry with `by`.
   */
  readonly beforeCopies?: true;
  /**
   * TypeScript and TSX (BMO-229 R1-lib, decisions 378, 379 and 406), and JavaScript (decision 545). Which built-in the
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
   * Decision 543: in (A) and (C), not (B), the initializer is also read once one outer `as const` is removed
   * (parentheses inside it too): an array literal under it is ReadonlyArray, any other L its own built-in, but a
   * regex, a nested `as const` and any other operand give nothing (tsc rejects them, or they are no L).
   * JavaScript (decision 545): on `e.N()`, e a variable of the file's own writes (no parameter), no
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
   * JavaScript only (issue 125): what the JSDoc types of the file say the call is made on, beside what its values
   * tell (the fields above). jsdoc-view.ts states which code a comment types, and with what.
   */
  readonly jsdocReceiver?: JsdocReceiver;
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
   * Python only (loop 15, sprint 15H): what the FIRST name of a `call`, `base`, `reference` or `type` site
   * can reach where the code runs, in source order. Set only when the name alone does not say it: its
   * bindings have different targets, or it is a builtin's name too, or a class body binds it too. An
   * annotation reaches what it reads up to Python 3.13 and what it reads from 3.14 on (PEP 649); what a
   * generator expression does for each item, what it reads where it stands and when the module is done. `[]`:
   * none can have run, and the name is no builtin. It decides alone, before `boundLocally`, `builtin` and
   * the file's imports. Absent, though order decides it, on a use in a class body that can reach that body's
   * own member alone: python-path leaves such a use open and ty answers it (a `base` there has the field).
   * Absent where a function that may have run writes the name through `global`: order does not tell it.
   * python-order.ts states the rule.
   */
  readonly reaches?: readonly PythonReach[];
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

/**
 * What the JSDoc types of a JavaScript file say a call is made on (issue 125): the receiver fields that the same code
 * has in TypeScript with each type as an annotation (`RefSite.receiverType` and those after it), when a comment
 * types the receiver, or what it is read from, or when it is the result of a call, whose `@returns` may be in any file.
 * What a `new` or a literal gives is not here. A type name that an `@import` or an `import('m')` gives is spelled by
 * `requiredName` (@cpg/model).
 *
 * A reader takes the values first: it asks these fields only where the site's own give no target.
 */
export interface JsdocReceiver extends Pick<
  RefSite,
  | 'receiverType'
  | 'receiverBuiltin'
  | 'receiverPath'
  | 'receiverTypeArgs'
  | 'receiverMemberTested'
  | 'receiverTestedBy'
  | 'receiverGuardCalls'
  | 'receiverCall'
  | 'receiverCallClosed'
  | 'receiverCallNullSafe'
> {
  /**
   * With no other field, on a site with a `receiverPath`: guard form (a) or (b) (`RefSite.receiverType`) tests the
   * receiver, or what it is read from, so a type that a comment gives a field on that path may not be its type here.
   */
  readonly narrowed?: true;
}
