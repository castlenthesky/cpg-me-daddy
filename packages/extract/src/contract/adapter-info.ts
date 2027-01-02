// C-EXTRACT, the records a LanguageAdapter (adapter.ts) answers with: what one node means, never where it
// goes in the graph. Types only; see ../contract.ts.

import type { CALL_KIND, METHOD_KIND, SymbolDescriptor, TYPE_DECL_KIND } from '@cpg/model';
import type { RefSite } from './ref-site';
import type { SyntaxNode } from './syntax';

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
  /** Its SYMBOL's descriptors after its container's, when they are not its name alone (loop 13 decision 617). */
  readonly descriptors?: readonly SymbolDescriptor[];
  /** What its id and its SYMBOL call it, when not `name`: C#'s `List<>` (loop 13 decision 630). */
  readonly segment?: string;
  /**
   * The METHODs its header declares, each a child of this TYPE_DECL before those of its body: a C# type's
   * primary constructor, a delegate's `Invoke` (loop 13 decision 630).
   */
  readonly headerMethods?: readonly HeldMethod[];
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
  /** The name as the code has it, when `nameParts` is the one a class expression is read by (loop 13 decision 617). */
  readonly written?: string;
  /**
   * Set only for ONE name in the adapter's builtin TYPE table (`Exception`, `object`): the type
   * SYMBOL Pass B mints for this base site (controller decision 132).
   */
  readonly builtin?: BuiltinTarget;
}

/** A METHOD that `node` declares inside another declaration's node (loop 13 decision 630). */
export interface HeldMethod {
  readonly node: SyntaxNode;
  readonly info: MethodInfo;
}

export interface MethodInfo {
  readonly declares: 'METHOD';
  readonly name: string;
  /**
   * What its id and its SYMBOL call it, when not `name`: a C# method's parameter types tell its overloads
   * apart (`Add(int,int)`; loop 13 decision 630).
   */
  readonly segment?: string;
  /** Its accessibility, as METHOD.visibility: the C# adapter's (loop 13 decision 630). */
  readonly visibility?: string;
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
   * What the function runs between its parameters and its body: a C# constructor's `: base(..)`, and the base
   * list of a type with a primary constructor (loop 13 decision 630). Pass A declares the functions in it.
   */
  readonly initializer?: SyntaxNode;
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
   * (BMO-224); and for every C# METHOD without a body (loop 13 decision 630).
   */
  readonly bodiless?: boolean;
  /**
   * Loop 13 decision 587: present and true only on a TypeScript, TSX or JavaScript METHOD that is
   * a labelled stub: its body's one statement throws an error whose message starts `SEAT:`. Written as
   * METHOD.seat_stub.
   */
  readonly seatStub?: true;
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
  /** What its id and its SYMBOL call it, when not `name`: C#'s `this[int]` (loop 13 decision 630). */
  readonly segment?: string;
  /**
   * The METHODs it declares, each a child of its container right after it: the C# accessors that have a
   * body (loop 13 decision 630).
   */
  readonly accessors?: readonly HeldMethod[];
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
   * enum member, nor by Python. C# sets it on every MEMBER (loop 13 decision 630).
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

/**
 * A node that declares nothing itself and names what it holds: a C# namespace, an `extension` block (loop
 * 13 decision 630). Its `children` are its container's own children, whose ids and SYMBOLs start with
 * `descriptors`.
 */
export interface NameFrame {
  readonly descriptors: readonly SymbolDescriptor[];
  readonly children: readonly SyntaxNode[];
}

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
  /**
   * Loop 13 decision 587: the module a TypeScript or JavaScript `require.resolve(<literal>)` or
   * `import.meta.resolve(<literal>)` names, its first argument read as a dynamic import's specifier is
   * (decision 376); absent on every other call. Written as CALL.resolves_module.
   */
  readonly resolvesModule?: string;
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
  /**
   * Issue 125: the name the file gives it (`''` for none), what `IMPORT.bound_names` has, where `binding.local` is
   * not that: a JavaScript `require` in a function or block, whose name is no name of the module.
   */
  readonly written?: string;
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
  /**
   * Loop 13 decision 587: present and true only on a TypeScript or TSX `import { type A } from` or
   * `export { type A } from` that is not itself `import type`, has at least one specifier, writes
   * `type` on each, and binds nothing else. Written as IMPORT.type_specifiers_only.
   */
  readonly typeSpecifiersOnly?: true;
  /** In source order. */
  readonly bindings: readonly ImportBindingInfo[];
  /**
   * BMO-221 (decisions 366, 376, additive): a TypeScript or JavaScript `import(<literal>)` call, not
   * an import statement. Pass B writes `IMPORT.is_dynamic: true` for it, and `IMPORT.is_deferred:
   * true` when its region is deferred (decision 368). Absent for an import statement.
   */
  readonly dynamic?: true;
  /**
   * Issue 126: a JavaScript `require` that a function or an instance's field holds, so the module loads when that code
   * runs. Pass B writes `IMPORT.is_deferred: true` for it.
   */
  readonly late?: true;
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
   * on it: the operators, the chain and the call as tsc reads them. Loop 13, sprint 13P: a class, for the
   * computed names of its members (TypeScript, TSX and JavaScript).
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
   * REAL (loop 13, sprint 13R): present only when `node` is a class expression: its TYPE_DECL, read by the
   * adapter, since an anonymous class is named by what holds it and a SyntaxNode has no parent.
   */
  readonly type?: TypeDeclInfo;
  /** With `type`, when an assignment stores the class: its target's last token and the names before it (loop 13 decision 617). */
  readonly assigned?: { readonly name: SyntaxNode; readonly path: readonly string[] };
  /**
   * REAL (A1, controller decision 415): present only when `node` is an object-literal function member
   * (a `pair` or an object `method_definition`). `anchor` is the id scope segments between the
   * enclosing container's scope and the member's key: the anchor (the nearest variable declarator's
   * name; failing that the callee's last segment of the enclosing call or `new`, written `name()`;
   * `default` under `export default`; else none), then the keys of the objects that enclose it.
   * C# answers with it, and with `method`, for every function it finds (loop 13 decision 630): the METHOD is
   * inline only when `method.inline` says so, and a local function has an empty anchor.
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

/** The parameter list of a function, and the names in sight there: `LanguageAdapter.parametersOf`. */
export interface ParameterList {
  readonly list: SyntaxNode;
  /** The decorators in it, which run where the function stands: at its class's definition. */
  readonly decorators: readonly SyntaxNode[];
  /**
   * Its parameters' names and a function expression's own (ECMA-262 10.2.11): a default sees none that the
   * body declares. `imported` and `outside` are `[]`.
   */
  readonly scope: FunctionScope;
  /** What a METHOD declared in it may see: `scope`, and each name bound at any depth of the list. */
  readonly nested: FunctionScope;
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
export interface ThisAliases extends ReadonlyMap<number, number> {
  /**
   * Loop 13, sprint 13P: by the start of each identifier that names a variable which may hold a `this` beside
   * another value, the starts of the functions and class members whose `this` that is. Only a write through
   * one is read (class-this.ts). Absent when there is none.
   */
  readonly may?: ReadonlyMap<number, ReadonlySet<number>>;
}

/** The parts of a class member that run with the class's `this` (`RefSite.thisMethod`'s regions). */
export interface ThisParts {
  /** Whether that `this` is the class itself: a static member's, a static block's. */
  readonly isStatic: boolean;
  /** A block's or method's body, a method's parameters, a field's initializer; never a key or decorator. */
  readonly parts: readonly SyntaxNode[];
}
