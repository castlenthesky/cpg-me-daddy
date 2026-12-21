// C-RESOLVE: the resolver seam, types only. What runs lives beside it: U6c.1a's chain, null,
// definition lookup and applyResolutions, and the LSP transport (src/lsp/); python-path is U6c.1b,
// the LSP driver U8, the VS Code host accelerator an optional link.
//
// Types only, enforced by check-deps rule `contract-types-only`: the only imports are statement-level
// `import type` from @cpg/model, and the emitted JS is empty. The precise resolver calls the host's
// definition provider, and no host SDK is importable under packages/**, so the real implementation is
// forced to live in an app and arrive through this seam. Everything on this side is plain node, so a
// fake resolver can drive the hard part (definition location -> stable symbol id) with no host running.
//
// Ported from archive 21754b4:packages/cpg-generator/src/resolve.ts with C-RESOLVE's five amendments
// (ResolveBatch, capabilities, status(), ResolveContext, +5 reasons), DQ-02 paths (WorkspacePath)
// and readonly on every field.
//
// The extract-shaped types this seam consumes (EdgeElement, ExtractedFileSet and its SEALED brand) live in
// @cpg/extract (controller decision 88); apply.ts and lookup.ts import them from there.

import type { RESOLUTION_STATUS, WorkspacePath } from '@cpg/model';

/** Zero-based rows, UTF-16 code-unit columns: identical to `vscode.Position`, no conversion at the host. */
export interface RefPosition {
  readonly row: number;
  readonly column: number;
}

/**
 * The reference kinds the extractor emits. `receiver` and `receiver-type` both come from a CALL
 * node's receiver token and share its `nodeId`: `receiver` asks where the receiver is bound (a
 * RECEIVER edge), `receiver-type` asks what its type is (a type-evaluation edge, DQ-09). `base` is
 * one positional superclass of a TYPE_DECL, its `nodeId` (an INHERITS_FROM edge; controller
 * decision 126). Widening is additive.
 */
export type RefKind = 'call' | 'import' | 'receiver' | 'receiver-type' | 'base';

/** One bound name of an import statement. */
export interface ImportBindingRef {
  /** Dotted module path as written, leading dots stripped (empty for a bare relative import). */
  readonly module: string;
  /** Leading-dot count of a Python relative import; 0 for absolute and for TS/JS. */
  readonly relativeDepth: number;
  /** The name as the target module spells it; `*` for a wildcard; absent for a whole-module import. */
  readonly imported?: string;
  /** The name bound in the importing file. */
  readonly local: string;
  /**
   * Only on a binding of a TypeScript `export ... from` statement (controller decision 205): the
   * file exports it under `local` and binds no name in its own scope.
   */
  readonly reexport?: true;
}

/**
 * An import binding as `DefinitionLookup.importBindings` hands it on: the site's `importBinding`,
 * plus `aliased: true` copied from the site's own `aliased` when it is set (a whole-module binding
 * written with `as`, `import a.b as c`; controller decisions 278, 305 B). At a re-export hop an
 * unaliased `import a.b` binds `a`, an aliased one the module a.b. A site's `importBinding` itself
 * never carries it (it is the extractor's shape).
 */
export interface LookupImportBinding extends ImportBindingRef {
  readonly aliased?: true;
}

/**
 * One name a module exports by a statement of its own, not by `export ... from` (controller decision
 * 205; C-EXTRACT's ModuleExport): `name` is what an importer writes (`default` for a default export),
 * `local` the module-level name it exports; absent for `export default <expression>`. `fqn`,
 * `module` and `imported` are a CommonJS file's (BMO-267), as C-EXTRACT gives them.
 */
export interface ModuleExport {
  readonly name: string;
  readonly local?: string;
  readonly fqn?: string;
  readonly module?: string;
  readonly imported?: string;
}

/**
 * A module's own exports (controller decision 205; C-EXTRACT's ModuleExports): `entries` in source
 * order, `complete` false when a statement the extractor could not read may export a name it lacks;
 * `commonJs` when they are what a CommonJS file stores on `module.exports` (BMO-267).
 */
export interface ModuleExports {
  readonly entries: readonly ModuleExport[];
  readonly complete: boolean;
  readonly commonJs?: true;
}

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
   * the scope that decides it, by the language reference's 4.2 (the extractor's
   * `python-local-functions.ts`). python-path's `boundLocally` rule answers it.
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
   * (computedReceiver, name parts N alone) in a class method's `this` region, with T the type the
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
   * Python only (controller decisions 347e and 347f, BMO-187): on a bare-name `call` or `base` site
   * whose name is in the extractor's builtin table, where CPython's lookup of it ends. `'certain'`:
   * the builtins (the extractor minted the builtin SYMBOL and, for a call, wrote I11's edge).
   * `'wildcard'`: nothing binds it but a module-level wildcard import may (the SYMBOL minted, no
   * edge). Absent: something binds it, or it is no such site. A resolver answers builtin only from
   * this carrier.
   */
  readonly builtin?: 'certain' | 'wildcard';
  /**
   * Only on an `import` site whose bound name an `except ImportError` handler binds after its try
   * statement's body bound that name by import (controller decision 166): the binding the normal
   * path never makes. A fallback site does not shadow the try body's binding.
   */
  readonly importFallback?: true;
  /** Only on a Python whole-module import site written with `as` (C-EXTRACT, decision 278). */
  readonly aliased?: true;
}

/** Where a definition lives; mapped back to a symbol through `DefinitionLookup.symbolAt`. */
export interface DefinitionSite {
  readonly filePath: WorkspacePath;
  /**
   * The definition's name token when the resolver could narrow to it; otherwise the construct's extent.
   * Only a name token's start (or a module's 0:0) maps to a symbol (controller decision 193).
   */
  readonly position: RefPosition;
}

/** Model's shared five-value vocabulary (R6), so the two never fork. */
export type ResolutionStatus = (typeof RESOLUTION_STATUS)[number];

/** Enumerable codes rather than free text: this is the dimension an unresolved-rate metric groups by. */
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

/** The symbol an answer names, read from the DefinitionLookup, and its file when the resolver knows it. */
export interface ResolutionTarget {
  readonly fqn: string;
  readonly filePath?: WorkspacePath;
}

export interface Resolution {
  /** The `RefSite.id` this answers. */
  readonly refId: string;
  readonly status: ResolutionStatus;
  /**
   * Where the definition lives, when the resolver only knows a location (all a language server
   * reports). Set iff status is resolved or ambiguous; never for external, which is outside the graph.
   */
  readonly definition?: DefinitionSite;
  /** The resolved symbol, when the resolver already has it from the DefinitionLookup. Wins over `definition`. */
  readonly target?: ResolutionTarget;
  /**
   * Every symbol an `ambiguous` answer may reach, when the resolver knows two or more (BMO-266,
   * controller decision 510): distinct by `fqn`, in code-unit order of `fqn`, `target` among them.
   * Absent on every other status, and on an ambiguous answer that knows only its `target`: what else
   * the call may reach has no symbol (an import that was not found, an attribute written at run time,
   * a class the source does not let it read). applyResolutions writes one CALLS edge per candidate.
   */
  readonly candidates?: readonly ResolutionTarget[];
  /** `Resolver.id` of the link that produced this, mirrored onto the edge (provenance per edge). */
  readonly resolvedBy: string;
  /** In [0, 1]; 0 when the answer ranks no better than unresolved. */
  readonly confidence: number;
  readonly reason?: ResolutionReason;
  /**
   * An `unresolved` import answer's module file, when the resolver found one (controller decisions
   * 148, 155): for a whole-module import (`import a.b`), the module it names; for a name a package
   * binds as its submodule at the site's own binding (`from . import sub`, module-binding), that
   * submodule; otherwise (name-not-exported, reexport-depth, and any answer reached through a
   * re-export) the module the site's own binding names. Absent when that module was not found, and
   * on every other answer. The resolve pass writes it as the IMPORT's `target_module`.
   */
  readonly module?: WorkspacePath;
}

/** Structural subset of `vscode.CancellationToken`, so a host can pass one through. */
export interface CancellationLike {
  readonly isCancellationRequested: boolean;
}

/** Defaults 250 / 900 / 4000 ms (perFileMs: owner decision 3B, 2026-11-29; was 500). */
export interface ResolveBudget {
  readonly perSiteMs: number;
  readonly perFileMs: number;
  readonly warmupMs: number;
}

export interface ResolveContext {
  readonly token?: CancellationLike;
  readonly budget?: ResolveBudget;
}

/**
 * "Is there a definition here, in a file we actually indexed?" Implemented on the graph side and
 * satisfied structurally. A resolver is handed a lookup, never the graph. It returns the symbol fqn,
 * not an AST node id: a node id is positional and changes on the defining file's next re-parse.
 */
export interface DefinitionLookup {
  /**
   * EXACT (controller decision 193): the fqn the definitions whose point is (row, column) name, when
   * they name exactly one; else undefined (none there, or two fqns: refused). A definition's point is
   * its name token's start; a MODULE's, having none, is 0:0. No enclosing range ever answers.
   */
  symbolAt(filePath: WorkspacePath, row: number, column: number): string | undefined;
  /**
   * A module-level symbol by simple name. The caller must ALREADY have picked the file. A definer
   * marked `import_fallback` is passed over when the file binds the name otherwise at module level
   * (controller decision 166: the try body's import answers). A MEMBER whose `annotation_only` is
   * `true` (`x: int`, no value) binds nothing at run time and is passed over always (controller
   * decision 347f Q2), and so by `definerExported`, `symbolsNamed` and `fallbackNamed` too. So is a
   * METHOD whose `inline` is `true`: a function stored on a property binds no name (BMO-263).
   */
  symbolNamed(filePath: WorkspacePath, name: string): string | undefined;
  /** Whether a symbol node exists for this fqn; an edge to an absent id would hide the bug. */
  hasSymbol(fqn: string): boolean;
  /** Whether this file was parsed into the graph at all: the difference between unresolved and external. */
  isIndexed(filePath: WorkspacePath): boolean;
  /**
   * The file's module-level import bindings, in source order: the `importBinding` of every import
   * site whose IMPORT the file's MODULE declares (compound blocks included); empty for a file not
   * indexed. A resolver follows re-exports through it (controller decision 130). A site marked
   * `importFallback` is left out when a module-level site without the mark binds the same local
   * (controller decision 166).
   */
  importBindings(filePath: WorkspacePath): readonly LookupImportBinding[];
  /**
   * The file's module-level `__all__` (controller decision 134): the names of the last module-level
   * `__all__` MEMBER's `all_names`; `null` when that MEMBER has none (its value is not a literal
   * list or tuple of names); `undefined` when the file has no module-level `__all__` or is not
   * indexed. A resolver reads it to follow a wildcard re-export.
   */
  dunderAll(filePath: WorkspacePath): readonly string[] | null | undefined;
  /**
   * The file's module-level `__all__` when it is exact (controller decision 347f Q3 B, BMO-187, an
   * additive member): `dunderAll(filePath)` when the last module-level `__all__` MEMBER, the one
   * `dunderAll` reads, carries `all_exact: true` and its `all_names` is an array of strings; else
   * `undefined` (no such MEMBER, one not exact, the set does not hold the file). An exact `__all__`
   * is the whole of what `from <file> import *` binds.
   */
  exactDunderAll?(filePath: WorkspacePath): readonly string[] | undefined;
  /**
   * The file's own export table (controller decision 205, an additive member): its extraction's
   * `exports`, the same object; `undefined` when the extraction has none (Python, an ERROR root) or
   * the set does not hold the file.
   */
  moduleExports?(filePath: WorkspacePath): ModuleExports | undefined;
  /**
   * Whether the definer `symbolNamed(filePath, name)` answers with is exported (controller decision
   * 205, an additive member): that node's `exported` property when it is a boolean; `undefined` when
   * it carries none (a MEMBER: stop-list d), when `symbolNamed` answers `undefined`, or when the set
   * does not hold the file. Never another definer of the name than the one `symbolNamed` picks.
   */
  definerExported?(filePath: WorkspacePath, name: string): boolean | undefined;
  /**
   * Every distinct fqn among the definers `symbolNamed(filePath, name)` chooses among (controller
   * decision 211, an additive member): the file's module-level definers of `name`, the
   * `import_fallback` rule applied (decision 166), in node order of first appearance; `[]` when there
   * are none or the set does not hold the file. Two fqns are two meanings of one name (a TypeScript
   * value and a type: `const X` beside `type X`), so a resolver that must pick one refuses
   * (decision 193's "two fqns: refused").
   */
  symbolsNamed?(filePath: WorkspacePath, name: string): readonly string[];
  /**
   * The import fallback `symbolNamed` passed over (controller decision 315, an additive member):
   * among the file's module-level definers of `name` whose `import_fallback` is `true`, the last
   * in node order, when `symbolNamed` passes it over because a module-level import site without
   * `importFallback` binds `name` (decision 166: the try body's import) and no module-level definer
   * without `import_fallback` does; its fqn when it is a METHOD or a TYPE_DECL (a def or a class),
   * else `undefined` (an assignment such as `a2b = None` is never answered). `undefined` too when
   * there is no such definer or the set does not hold the file.
   */
  fallbackNamed?(filePath: WorkspacePath, name: string): string | undefined;
  /**
   * The member declarations named `name` that the type whose SYMBOL is `typeFqn` declares itself
   * (BMO-229 R1a, controller decisions 378 and 379, an additive member): every entry of every
   * file's `typeMembers` channel (C-EXTRACT) whose `typeFqn` is `typeFqn` and whose `name` is
   * `name`, in (file path, channel) order, without its `typeFqn`. `[]` when there is none: a type
   * no file declares, a type alias or an enum (no channel entries), a member only a base declares.
   * `typeFqn` is also the SYMBOL of an object, a function or a MODULE whose members code writes, or
   * `*` for the names written on an object no file tells and the paths of copied modules (BMO-263), and
   * `C#=` and `*=` for what a JavaScript class's fields hold (BMO-268, decision 520): the name there is the
   * field's, or `*` for any. The owners of C-EXTRACT's CONSTRUCTOR USES (BMO-272, decision 530) are no
   * SYMBOL either.
   */
  typeMembers?(typeFqn: string, name: string): readonly LookupTypeMember[];
  /**
   * The declared return types of the declarations whose SYMBOL is `fqn` (BMO-229 R1c, controller
   * decision 411, an additive member): every entry of every file's `returnTypes` channel
   * (C-EXTRACT) whose `fqn` is `fqn`, in (file path, channel) order, each with that file's path and
   * without its `fqn`. `[]` when there is none: an fqn no file declares, an accessor, a property.
   */
  declaredReturns?(fqn: string): readonly LookupDeclaredReturn[];
  /**
   * The `extends` bases of the type whose SYMBOL is `typeFqn` (BMO-229 R1f, controller decision
   * 419, an additive member): every entry of every file's `typeBases` channel (C-EXTRACT) whose
   * `typeFqn` is `typeFqn`, in (file path, channel) order, each with that file's path (where its
   * base names are written, decision 394) and without its `typeFqn`. Several entries come from
   * declaration merging; a reader unions their bases. `[]` when there is none: a type no file
   * declares, a type with no `extends`, a type declared below the top level.
   */
  typeBases?(typeFqn: string): readonly LookupTypeBases[];
  /**
   * What the workspace's augmentation blocks claim about the member name `name` (BMO-237,
   * controller decisions 423 and 427, an additive member), read over every file of the set and
   * every AMBIENT declaration file createDefinitionLookup is given (decision 428: a source `.d.ts`
   * the walker excludes only by its default `.d.ts` exclude, read for its augmentation channel alone):
   * `named` when some file's `augmentation.names` (C-EXTRACT FileAugmentation) holds `name`;
   * `carried` when some file's augmentation `carries`, or some file is a JAVASCRIPT CLASSIC SCRIPT;
   * `merged` when some file's augmentation `merges`, or some file is a JavaScript classic script. A
   * JavaScript classic script here is a file tsc reads as one: its path ends `.js` or `.jsx` (never `.mjs`
   * or `.cjs`), `importBindings` holds no element for it, and its `moduleExports` is undefined or a
   * complete table with no entries (its top-level names are globals tsc reaches through
   * `document.defaultView`). All three false when no file holds an augmentation and none is such a
   * script. ts-path refuses an external-root answer when `named` or `carried`, and a built-in answer
   * when `named` or `merged`; a lookup without this member never refuses (decision 427 Q3), and
   * createDefinitionLookup and the watch's ReadRecorder always have it.
   */
  augmented?(name: string): LookupAugmentation;
  /**
   * The class statements of the Python file `filePath` (BMO-244 part 1, controller decisions 432 and
   * 437, an additive member): its extraction's `pythonClasses` channel (C-EXTRACT), the same object;
   * undefined when the set does not hold the file or its extraction has none (another grammar, an
   * ERROR root, no class statement and no rename). Path-keyed, so the watch's ReadRecorder records
   * it like `importBindings`.
   */
  pythonClasses?(filePath: WorkspacePath): LookupPythonClasses | undefined;
  /**
   * The class statements that may derive from a class named `name`, or take it as their metaclass
   * (BMO-244 part 2, controller decisions 437 and 457, an additive member): each class entry of the
   * `pythonClasses` channel of every file the set holds (at any depth: any `container`) that has a
   * base, or a metaclass, whose `parts` has `name` as its LAST element, and each entry that is
   * `damaged` (a reader trusts no field of a damaged entry, so it may name anything), whatever it
   * names; each entry once, as `{ filePath, pythonClass }` with the entry itself (the same object), in
   * (file path, channel) order. `[]` when there is none. A base or metaclass without `parts` names
   * nothing. Name-keyed: the watch's ReadRecorder records it under `[method, name]`, the file being
   * resolved's own answers included, and a link that reads it never reads a class's `position`.
   */
  pythonSubclassCandidates?(name: string): readonly LookupPythonClassEntry[];
  /**
   * The local names a renamed `from` import gives `name` (BMO-244 part 2, decision 437's name guard, an
   * additive member): the `local` of every `renames` entry, of the `pythonClasses` channel of every
   * file the set holds, whose `imported` is `name`; each distinct local once, in order of first
   * appearance in (file path, channel) order. `[]` when there is none. Name-keyed and recorded like
   * pythonSubclassCandidates.
   */
  pythonAliases?(name: string): readonly string[];
}

/** One class statement and the file whose channel holds it (DefinitionLookup.pythonSubclassCandidates). */
export interface LookupPythonClassEntry {
  readonly filePath: WorkspacePath;
  readonly pythonClass: LookupPythonClass;
}

/** The workspace's augmentation claims about one member name (DefinitionLookup.augmented, BMO-237). */
export interface LookupAugmentation {
  /** Some file's augmentation declares the name. */
  readonly named: boolean;
  /** Some file's augmentation carries, or some file is a JavaScript classic script. */
  readonly carried: boolean;
  /** Some file's augmentation merges, or some file is a JavaScript classic script. */
  readonly merged: boolean;
}

/**
 * A Python file's class statements, as DefinitionLookup.pythonClasses gives them: C-EXTRACT's
 * PythonClasses, field for field (this contract imports types from @cpg/model alone, so the shape is
 * spelled again here; lookup.ts returning the extraction's object is what keeps the two in step).
 */
export interface LookupPythonClasses {
  readonly classes: readonly LookupPythonClass[];
  readonly renames: readonly { readonly imported: string; readonly local: string }[];
  readonly variables?: readonly LookupPythonVariable[];
  readonly givesBack?: readonly {
    readonly name: string;
    readonly bare?: true;
    readonly called?: true;
  }[];
}

/** C-EXTRACT's PythonValueType (BMO-265): `{}` is a value whose class the source does not name. */
export interface LookupPythonValueType {
  readonly parts?: readonly string[];
  readonly exact?: true;
  readonly named?: true;
  readonly classAt?: LookupPythonClass['position'];
  readonly args?: readonly LookupPythonValueType[];
  readonly binding?: LookupImportBinding;
  readonly declared?: readonly LookupPythonValueType[];
}
/** C-EXTRACT's PythonVariable (BMO-265): a module-level name and the values it may hold. */
export interface LookupPythonVariable {
  readonly name: string;
  readonly types: readonly LookupPythonValueType[];
  /** The attributes the file writes on the name (`x.m = f`): each hides a method. Absent when none. */
  readonly writes?: readonly string[];
}

/** One class statement (C-EXTRACT PythonClass). */
export interface LookupPythonClass {
  readonly name: string;
  readonly position: { readonly row: number; readonly column: number };
  readonly typeFqn?: string;
  readonly container: 'module' | 'class' | 'function';
  readonly damaged?: true;
  readonly decorators: readonly LookupPythonDecorator[];
  readonly bases: readonly LookupPythonBase[];
  readonly metaclass?: LookupPythonBase;
  readonly members: readonly LookupPythonMember[];
  readonly writes: readonly string[];
  readonly dynamicWrites?: true;
  readonly classWrites?: readonly string[];
  readonly dynamicClassWrites?: true;
  readonly dynamicBody?: true;
}

/** One base or metaclass expression (C-EXTRACT PythonClassBase). */
export interface LookupPythonBase {
  readonly parts?: readonly string[];
  readonly subscript: boolean;
  readonly site?: string;
  readonly boundLocally?: true;
}

/** One decorator (C-EXTRACT PythonDecorator). */
export interface LookupPythonDecorator {
  readonly parts?: readonly string[];
  readonly call: boolean;
}

/** One binding of a class body's own scope (C-EXTRACT PythonClassMember). */
export interface LookupPythonMember {
  readonly name: string;
  readonly kind: 'def' | 'class' | 'import' | 'annotation' | 'del' | 'assign';
  readonly conditional: boolean;
  readonly decorators?: readonly LookupPythonDecorator[];
  readonly fqn?: string;
  readonly node?: string;
  readonly receiver?: string;
  readonly captures?: readonly string[];
  readonly superGet?: true;
}

/** One type's `extends` bases, as DefinitionLookup.typeBases gives it (C-EXTRACT TypeBases). */
export interface LookupTypeBases {
  /** The file whose `typeBases` holds the entry: where its base names are written. */
  readonly filePath: WorkspacePath;
  readonly bases: readonly string[];
  readonly complete: boolean;
}

/** One declaration's declared return, as DefinitionLookup.declaredReturns gives it (C-EXTRACT DeclaredReturn). */
export interface LookupDeclaredReturn {
  /** The file whose `returnTypes` holds the entry: where its `returnType` is written. */
  readonly filePath: WorkspacePath;
  readonly returnType?: string;
  readonly returnBuiltin?: LookupTypeBuiltin;
  /** Controller decision 533: the type arguments of the built-in the return names (C-EXTRACT DeclaredReturn). */
  readonly returnTypeArgs?: readonly LookupTypeArgument[];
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

/** One member declaration, as DefinitionLookup.typeMembers gives it (C-EXTRACT TypeMember). */
export interface LookupTypeMember {
  readonly name: string;
  readonly kind: 'method' | 'property' | 'accessor';
  readonly static: boolean;
  readonly fqn?: string;
  /**
   * BMO-229 R1d: the file whose `typeMembers` holds the entry, where its `type` and `elementType` are
   * written (decision 394).
   */
  readonly filePath: WorkspacePath;
  /** C-EXTRACT TypeMember.type, when the entry has one. */
  readonly type?: string;
  /** C-EXTRACT TypeMember.typeBuiltin, when the entry has one. */
  readonly typeBuiltin?: LookupTypeBuiltin;
  /** C-EXTRACT TypeMember.elementType, when the entry has one. */
  readonly elementType?: string;
  /** C-EXTRACT TypeMember.elementBuiltin, when the entry has one. */
  readonly elementBuiltin?: LookupTypeBuiltin;
  /** C-EXTRACT TypeMember.nullable, when the entry has it. */
  readonly nullable?: true;
  /** C-EXTRACT TypeMember.overwritten, when the entry has it. */
  readonly overwritten?: true;
  /** C-EXTRACT TypeMember.thisGuard, when the entry has it. */
  readonly thisGuard?: true;
  /** C-EXTRACT TypeMember.certain, when the entry has it. */
  readonly certain?: true;
  /** C-EXTRACT TypeMember.settled, when the entry has it. */
  readonly settled?: true;
  /** C-EXTRACT TypeMember.path, when the entry has one. */
  readonly path?: readonly string[];
  /** C-EXTRACT TypeMember.named, when the entry has it. */
  readonly named?: true;
  /** C-EXTRACT TypeMember.by, when the entry has one. */
  readonly by?: string;
  /** C-EXTRACT TypeMember.open, when the entry has it. */
  readonly open?: true;
}

export interface ResolverWorkspace {
  /** Absolute; plain string (DQ-02 confines AbsolutePath to FilesystemProbe and SourceOpener). */
  readonly rootPath: string;
  readonly definitions: DefinitionLookup;
}

export interface ResolverCapabilities {
  readonly extensions: readonly string[];
  readonly kinds: readonly RefKind[];
  readonly host: 'headless' | 'host-accelerator';
  readonly maxConcurrentFiles: number;
}

export type BackendState = 'stopped' | 'starting' | 'warming' | 'ready' | 'degraded';

/** Codes arrive additively with the LSP driver (U8). */
export interface ResolverError {
  readonly message: string;
  readonly cause?: unknown;
}

export interface ResolverStatus {
  readonly resolverId: string;
  readonly state: BackendState;
  readonly restarts: number;
  readonly lastError?: ResolverError;
}

export interface ResolveDiagnostics {
  readonly resolverId: string;
  readonly filePath: WorkspacePath;
  readonly siteCount: number;
  readonly backend: BackendState;
  readonly degraded: boolean;
  readonly elapsedMs: number;
  readonly timedOutSites: number;
}

/** Exactly one Resolution per input ref, in input order. */
export interface ResolveBatch {
  readonly resolutions: readonly Resolution[];
  readonly diagnostics: ResolveDiagnostics;
  /**
   * BMO-204 (controller decisions 354, 354a): the module files each IMPORT of the file loads, keyed by
   * the IMPORT's node id: the union, in question order without repeats, of `Resolver.loads`' answers
   * for that IMPORT's questions. The resolve pass sets it on the batch it applies (absent: none
   * asked); `applyResolutions` writes the LOADS edges from it. An IMPORT that loads nothing has no key.
   */
  readonly loads?: Readonly<Record<string, readonly WorkspacePath[]>>;
}

/**
 * One import question for `Resolver.loads` (BMO-204): an import site, or an IMPORT with no site (a
 * TypeScript side-effect import, `import './x'`).
 */
export interface ModuleQuestion {
  /** The site's `RefSite.id`, or the IMPORT's node id when it has no site. */
  readonly id: string;
  /** The IMPORT's node id. */
  readonly nodeId: string;
  /** The site's `importBinding.module`; for an IMPORT with no site, its `source_text`. */
  readonly module: string;
  /** The site's `importBinding.relativeDepth`; 0 for an IMPORT with no site. */
  readonly relativeDepth: number;
  /**
   * The site's `importBinding.imported` (`*` for a wildcard); absent for a whole-module binding or
   * no site.
   */
  readonly imported?: string;
}

/**
 * The resolve stage's staleness assertion for one `applyResolutions` call, over the ref sites of
 * every file a batch answers for. Feeds verify's `resolution-health` (CS-5).
 */
export interface ResolveReport {
  readonly siteCount: Readonly<Record<RefKind, number>>;
  readonly statusCount: Readonly<Record<RefKind, Partial<Record<ResolutionStatus, number>>>>;
  readonly reasonCount: Partial<Record<ResolutionReason, number>>;
  /** Sites per `Resolution.resolvedBy`. */
  readonly byResolver: Readonly<Record<string, number>>;
  /** Unresolved sites over that kind's own sites (INV-21: no two kinds share a denominator). */
  readonly unresolvedRate: Partial<Record<RefKind, number>>;
  /** Batches whose diagnostics say degraded (INV-25). */
  readonly degradedBatches: number;
  readonly backendRestarts: number;
  readonly edgeCount: number;
  /** Answered (rank >= 2) sites that yield no edge (INV-26): never counted as unresolved. */
  readonly droppedNoSymbol: number;
}

/**
 * Answers WHERE a reference points, never what it is called: symbol identity stays on the graph side,
 * so swapping a resolver can never change a symbol id.
 *
 * Batch-shaped (one call per file) because the precise implementation is a language-server round trip
 * per site; a per-site interface would push concurrency control into every caller. It never throws for
 * an unanswerable site: that site comes back `status: 'unresolved'` with a reason, because an
 * unanswerable reference is the normal case and a short array is one every caller would misreconcile.
 */
export interface Resolver {
  /** Stable identifier, recorded on every edge this resolver produces. */
  readonly id: string;
  readonly precision: 'syntactic' | 'checker' | 'index';
  readonly capabilities: ResolverCapabilities;
  open(workspace: ResolverWorkspace): Promise<void>;
  /** `null` text means the file was deleted. */
  fileChanged(filePath: WorkspacePath, text: string | null): Promise<void>;
  resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch>;
  /**
   * Optional (BMO-204, controller decisions 354, 354a): which indexed module files each question's
   * import loads, read through the workspace's DefinitionLookup only, whatever link answers the sites.
   * A LOADED module is one whose code the statement needs to have run: for Python, each package
   * `__init__` on the dotted path, the module, and the submodules a from-import loads; for TypeScript
   * and JavaScript, the one file the specifier names. The importing file itself and the packages that
   * contain it are never named: they are necessarily already initialised. A question whose module is
   * not found, or that loads nothing indexed, maps to `[]` or has no entry. Rejects
   * `workspace-not-open` before `open` and after `close`, as `resolve` does.
   */
  loads?(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>>;
  status(): ResolverStatus;
  close(): Promise<void>;
}

// ── The process seam (C-RESOLVE INV-18): a resolver spawns nothing except through it ──

/** The composition root implements this with node:child_process; tests script it in memory. */
export interface ProcessHost {
  spawn(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string },
  ): SubprocessHandle;
}

/** One running child: bytes in on stdin, bytes out on stdout, one exit. */
export interface SubprocessHandle {
  write(chunk: Uint8Array): void;
  onStdout(listener: (chunk: Uint8Array) => void): void;
  /** Called once. `code` is null when a signal ended the process. */
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}
