// C-RESOLVE, the question: one reference in the source. The two type-argument records are here, not in
// lookup.ts, because RefSite and they name each other. Types only; see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { ImportBindingRef } from './module-bindings';
import type { LookupPythonDecorator, LookupPythonReach, LookupPythonValueType } from './python';
import type { RefKind, RefPosition, ResolutionReason } from './ref-vocabulary';

/**
 * One place in the source that points at a definition: a call site or a single import binding.
 *
 * `position` is the crux. It must be the exact token a definition provider should be asked about,
 * which is neither the construct's extent nor necessarily its nameRange: for `greeter.greet()` it is
 * the LAST callee segment (asking on `greeter` resolves the local variable), and for an import it is
 * the imported name as the target module spells it, never the local alias (an alias resolves to itself).
 */
export interface RefSite {
  /** Unique per bound name, and the key a Resolution answers by. One IMPORT fans out to one site per name. */
  readonly id: string;
  /** The CALL or IMPORT node this came from, and the source of any edge minted for it. Several sites may share one. */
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
   * The enclosing METHOD's node id when a METHOD body holds the site (controller decision 129), else
   * the TYPE_DECL id when a class body holds it (class-level statements, imports, MEMBER
   * initializers, the decorators of class-level declarations, the bases of a class nested in a
   * class; decision 133), else `$root` (module level, module-level decorators and bases): the scope
   * an import binds its name in. A METHOD's scope never sees its class's (Python's class scope).
   */
  readonly scope: string;
  readonly position: RefPosition;
  /**
   * What a syntactic resolver needs when no language server answers. The first is `this` where the code
   * reads another name for `this` (`const self = this`; BMO-269, controller decision 522).
   */
  readonly nameParts: readonly string[];
  /** Present iff `kind === 'import'`. */
  readonly importBinding?: ImportBindingRef;
  /** The extractor already knows why this will not resolve (C-EXTRACT). */
  readonly declined?: ResolutionReason;
  /**
   * A `call` whose callee is an attribute of an expression that is not a name chain (`f().m()`,
   * `a[0].m()`, `(a or b).m()`, `"".join()`): `nameParts` is the attribute alone and no receiver site
   * exists, so it is never a bare-name call (controller decision 147a).
   */
  readonly computedReceiver?: true;
  /**
   * Python: a bare-name `call` (one name part) whose name is bound in an enclosing function scope by
   * Python's local-scope rule (a parameter, an assignment, a loop or `with` target, a nested def, ...)
   * by a form other than an import alone: an outer definition is not what it calls (decision 147b).
   * TypeScript (controller decisions 232, 234): a `call` or `base` site, of any number of name parts,
   * whose FIRST name part a local binding may shadow (set when unsure): no module-level binding
   * answers it, so `ns.f()` with a local `ns` is never the namespace import's `f`.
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
   * `this[k] = ..`, `C.prototype.N = ..`, a write through a name for the object that is no ALIAS, which
   * counts as `this`: BMO-269, decision 522); a base's static method that writes N on the subclass it is
   * called on.
   */
  readonly thisMethod?: string;
  /**
   * BMO-229 R1i (controller decision 420): set beside `thisMethod` when N is open (an overridable
   * method or a class field): the answer is a declaration, not a body certain to run. Rule 5a answers
   * it at confidence 0.8.
   */
  readonly thisMethodOpen?: true;
  /**
   * C-EXTRACT's (BMO-263, controller decision 514; TypeScript, TSX and JavaScript): on a `call` site
   * whose last name part is N, the SYMBOL fqn of the module-level object, function or class, or of the
   * module itself, that N is read from; its own members with `receiverStatic`, else its prototype's.
   * Also the SYMBOL of a class, on a `this.N()` that reads a name the class's code writes (decision
   * 516), and, with `receiverStatic`, on every `C.N()` whose C names a class declaration of the file
   * (BMO-269, decision 522). Never beside `receiverType`. ts-path rule 5e reads it.
   */
  readonly receiverObject?: string;
  /**
   * C-EXTRACT's (BMO-245, controller decisions 464 and 465; TypeScript, TSX and JavaScript): on a
   * `call` site carrying `boundLocally` with one name part, the SYMBOL fqn of the nested METHOD (a
   * function declaration or a `const` function) that the nearest enclosing binding of that name
   * declares, by ECMA-262's scope rules (the extractor's `local-functions.ts`). ts-path rule 4 answers
   * it. Python (BMO-257, controller decision 491): the SYMBOL fqn of the one def that binds the name in
   * the scope that decides it (last, where imports bind it first), by the language reference's 4.2 (the
   * extractor's `python-local-functions.ts`). python-path's `boundLocally` rule answers it.
   */
  readonly localFunction?: string;
  /**
   * C-EXTRACT's, Python only (BMO-257, controller decision 491 (c)): beside `localFunction` exactly when
   * that def is decorated, its decorators in source order.
   */
  readonly localFunctionDecorators?: readonly LookupPythonDecorator[];
  /**
   * C-EXTRACT's, Python only (BMO-265, controller decision 506): the values the receiver of `x.m()` may
   * hold, as the source names their classes. python-path answers it by PythonReceiverRule.
   */
  readonly pythonReceiver?: readonly LookupPythonValueType[];
  /**
   * TypeScript only (BMO-229 R1a, controller decisions 378, 379 and 406): on a `call` site with exactly
   * two name parts X and N and no computedReceiver, the name T of the type X's binding declares: a
   * parameter's or `const`/`let`/`var` declarator's annotation naming the plain type T (parentheses
   * and `undefined`/`null` union members removed, type arguments allowed), or a declarator's
   * `new T(..)` initializer. The `new` form gives none when the module declares T only as an interface
   * or a type alias (decision 406: that `new T` reads the global value). The extractor sets it only
   * when T is bound by no scope inside the module, X is bound once in its scope, and X is not narrowed
   * by guard forms (a) and (b) (C-EXTRACT states the rules). Guard form (c) still sets it, and sets
   * `receiverMemberTested`. The this-property form (BMO-229 R1b, decision 409) sets it on a
   * `this.P.N` site (name parts `this`, P and N, no computedReceiver) or a `this.#P.N` site
   * (computedReceiver, name parts N alone) in a `this` region of a class (a method, a class field's
   * value or a static block: loop 13 decision 604), with T the type the
   * class's own single declaration of P declares (a field's annotation or `new T(..)` initializer, or
   * a parameter property's annotation), under the same scope rules, when no test of `this.P` holds at
   * the site (BMO-270, decision 524).
   * The `new` receiver form (BMO-229 R1c, decision 411 Q1) sets it on a computedReceiver site with
   * one name part N whose callee's object is `new T(..)` (`new T().N()`), under the `new` rule's
   * type-only refusal and the same scope rule. The inherited `this` forms (BMO-229 R1i and R1h,
   * decision 420) set it to C, a top-level class with an `extends` clause, on `this.N()` and
   * `this.P.N()` (receiverPath `[P]`) when C's body declares nothing under N or P, so rule 5b walks
   * the bases (decision 419). The `super` form (BMO-174, decisions 496 to 503; `this.N()` and
   * `super.N()` in JavaScript too) sets it to C on `super.N()`, whatever C declares. It also stands
   * beside a `thisMethod` that names an open instance METHOD of such a class, for rule 5a's
   * hidden-method check, and stands on a `this.N()` whose N the code of C writes (BMO-263, decision
   * 516). JavaScript (BMO-268, decision 520): the class of every `new X(..)` written to the receiver's
   * variable, or whose field `receiverPath` then reads: X or `N.X` as spelled, or, for a class declared
   * in a function, its SYMBOL fqn. ts-path rules 5a and 5b read it.
   */
  readonly receiverType?: string;
  /**
   * C-EXTRACT's, JavaScript only (BMO-268, decision 520): in place of `receiverType`, the two classes or
   * more that the receiver may hold. ts-path rule 5b reads it.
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
   * C-EXTRACT's (loop 13, decision 560; TypeScript, TSX and JavaScript): the call runs before any call has
   * copied names onto the object it is read from. ts-path rule 5e then reads no entry with `by`.
   */
  readonly beforeCopies?: true;
  /**
   * TypeScript only (BMO-229 R1-lib, decisions 378, 379 and 406): which ECMAScript built-in the
   * receiver's type syntax fixes. The extractor's `receiverBuiltin` (C-EXTRACT states when). Rule 5c
   * reads it, ahead of the computedReceiver refusal and ahead of rule 4's boundLocally refusal: with
   * N the site's last name part, `external` builtin when N is in that built-in's prototype set, else
   * unresolved `receiver-unknown`. A site that carries it is never answered by a later rule.
   */
  readonly receiverBuiltin?:
    | 'String'
    | 'Number'
    | 'Boolean'
    | 'BigInt'
    | 'Symbol'
    | 'Array'
    | 'ReadonlyArray'
    | 'RegExp';
  /**
   * TypeScript only (BMO-229 R1-lib, decision 406): set on a site that carries `receiverType` when
   * the receiver (for the this-property form, the reference `this.P`) is the object of a member call
   * that is a test (guard form (c)). Rule 5b keeps a found workspace type unresolved when this is set
   * and the test may narrow it (`receiverTestedBy`). It does not refuse a built-in key. Also set
   * on a site that carries `receiverCall` by its form (A) (BMO-229 R1c), read by rule 5d alike.
   */
  readonly receiverMemberTested?: true;
  /**
   * TypeScript only (BMO-270, controller decision 524): beside `receiverMemberTested`, the members the
   * tests call, sorted, each once. The test narrows the receiver when one of them declares `this is S`
   * (LookupTypeMember.thisGuard). ts-path rules 5b and 5d read it.
   */
  readonly receiverTestedBy?: readonly string[];
  /**
   * TypeScript only (controller decision 531): the `K#M` built-in members whose calls the extractor's
   * guard form (b) passed over for this site. The site is unresolved `receiver-unknown` unless each M is
   * in ES_PROTOTYPE_MEMBERS for K, the file binds no K, and `augmented(M)` is neither named nor merged.
   */
  readonly receiverGuardCalls?: readonly string[];
  /**
   * TypeScript only (BMO-229 R1c, controller decision 411): the `id` of the `call` site, in the same
   * file, whose result the receiver is: (A) `const x = C; x.N()` (an unannotated declarator whose
   * initializer is the call C, bound once, never reassigned when `let` or `var`, not narrowed by
   * guard forms (a) and (b)) or (B) `C.N()` (a computedReceiver site whose callee's object is the
   * call C). C-EXTRACT states the rules. Never on a site that carries `receiverType` or
   * `receiverBuiltin`. ts-path rule 5d reads it.
   */
  readonly receiverCall?: string;
  /**
   * TypeScript only (BMO-229 R1g, controller decision 418): beside `receiverCall`, the call it names
   * has no type arguments and only closed arguments (literals, templates, regexes, literal arrays and
   * objects of them, closed calls on the same root). C-EXTRACT states the rules. ts-path rule 5d
   * reads it.
   */
  readonly receiverCallClosed?: true;
  /**
   * TypeScript only (BMO-229 R1d, controller decisions 394 and 414): beside `receiverType` or
   * `receiverCall`, the steps from the root to the receiver: a property name P (a member step, with a
   * trailing `?` when its value is null-safe at the site) or `[]` (the element type of the previous
   * member step's iterable annotation). C-EXTRACT states the rules. ts-path rules 5b and 5d read it.
   */
  readonly receiverPath?: readonly string[];
  /**
   * SEAT (BMO-273, controller decision 532b): C-EXTRACT RefSite.receiverOpen. `receiverType` is the class
   * of some `this`, so the object may be of one that extends it, and rule 5b reads the first field of
   * `receiverPath` in those classes too.
   */
  readonly receiverOpen?: true;
  /**
   * TypeScript only (controller decision 533): beside `receiverBuiltin`, or beside a built-in
   * `receiverType` with no `receiverPath`, the type arguments the source writes for it. C-EXTRACT
   * states the rules. ts-path rule 5d reads it.
   */
  readonly receiverTypeArgs?: readonly LookupTypeArgument[];
  /**
   * TypeScript only (controller decision 533): beside `receiverCall` with no `receiverPath`, the
   * call's result is null-safe at the site (`!`, `?.`, or a form (A) initializer wrapped in `!`).
   */
  readonly receiverCallNullSafe?: true;
  /**
   * JavaScript only (issue 125): what the JSDoc types of the file say the call is made on, beside what its values
   * tell (the fields above). jsdoc-view.ts states which code a comment types, and with what.
   */
  readonly jsdocReceiver?: JsdocReceiver;
  /**
   * Python only (controller decisions 347e and 347f, BMO-187): on a bare-name `call` or `base` site
   * whose name is in the extractor's builtin table, where CPython's lookup of it ends. `'certain'`:
   * the builtins (the extractor minted the builtin SYMBOL and, for a call, wrote I11's edge).
   * `'wildcard'`: nothing binds it but a module-level wildcard import may (the SYMBOL minted, no
   * edge). Absent: something binds it, or it is no such site. A resolver answers builtin only from
   * this carrier.
   */
  readonly builtin?: 'certain' | 'wildcard';
  /**
   * Python only (C-EXTRACT, loop 15, sprint 15H): what the first name can reach by the order in which the
   * code runs, set only when order decides. A resolver answers from these alone; `[]` is none.
   */
  readonly reaches?: readonly LookupPythonReach[];
  /**
   * Only on an `import` site whose bound name an `except ImportError` handler binds after its try
   * statement's body bound that name by import (controller decision 166): the binding the normal
   * path never makes. A fallback site does not shadow the try body's binding.
   */
  readonly importFallback?: true;
  /** Only on a Python whole-module import site written with `as` (C-EXTRACT, decision 278). */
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

/**
 * One type argument (C-EXTRACT TypeArgument): a built-in key, a type name read where it is written,
 * or neither when the source's argument is not readable.
 */
export interface LookupTypeArgument {
  readonly type?: string;
  readonly builtin?: LookupTypeBuiltin;
}

/** The built-ins a declared return can fix (C-EXTRACT BuiltinReceiver, RefSite.receiverBuiltin). */
export type LookupTypeBuiltin = NonNullable<RefSite['receiverBuiltin']>;
