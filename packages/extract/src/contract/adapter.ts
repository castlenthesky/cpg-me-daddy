// ── The language adapter: salience is decided here and nowhere else ──
// The walker owns descent, scopes, ordinals, ids, SYMBOL minting and edges. An adapter only says what one
// node means, from a frozen table compiled in per grammar; `undefined` means "no node for this" (sparse
// by design). Ported from archive f18ee71:packages/engine/src/extract/adapter.ts.
//
// C-EXTRACT; the records it answers with are in adapter-info.ts. Types only; see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type {
  BuiltinReach,
  CallInfo,
  ClassScope,
  ContainerKind,
  DeclarationInfo,
  ExpressionVerdict,
  FunctionScope,
  ImportFallback,
  MemberInfo,
  NameFrame,
  NestedDeclaration,
  ParameterList,
  ThisParts,
  TypeDeclKind,
} from './adapter-info';
import type { ModuleExports } from './extracted-file';
import type { CoverageManifest } from './outcome';
import type { GrammarId, SyntaxNode, SyntaxPoint } from './syntax';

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
   * `undefined` for any other node. TypeScript's, TSX's and JavaScript's (loop 13 decision 628): a variable
   * statement of several declarators, one of them a METHOD, gives a statement for each; only a METHOD's body
   * holds one, since `treeFor` has each at the top level.
   */
  compoundChildren?(node: SyntaxNode): readonly SyntaxNode[] | undefined;
  /**
   * The names a container child gives what it holds, asked when `classify` answers nothing (loop 13 decision
   * 630): C#'s namespaces and `extension` blocks, and what TypeScript's namespaces hold (`treeFor` puts it at
   * the top level, loop 13 decision 642). The walker visits its `children` as children of the same
   * container, one level deeper. `undefined` for any other node.
   */
  nameFrame?(node: SyntaxNode, container: ContainerKind): NameFrame | undefined;
  /**
   * What the adapter does not read of a file yet, sorted: `ExtractedFile.unextracted` of every file it
   * extracts, so FILE.unextracted (loop 13 decision 630). Absent when it reads everything its coverage
   * promises.
   */
  readonly unextracted?: readonly string[];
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
   * language has none. A name that the arms of an `if`/`else` bind differently is not marked: no mark
   * does not say that the binding is certain.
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
   * with another (a repeat ordinal, I7) continues its count. TypeScript's, TSX's, Python's
   * (decision 402, BMO-202) and JavaScript's (loop 13 decision 589); for Python, whose hook writes
   * REACHING_DEF, the region's sparse PARAM edges are held and dropped once its tier is written, as for
   * a top-level METHOD.
   */
  readonly tiersNestedBodies?: true;
  /**
   * REAL (9N2, BMO-181, controller decision 399, amending decisions 92, 193 (4) and 339 for
   * TypeScript and TSX; an amendment of this type, optional and additive): the nested declarations
   * below `node` that Pass B's region walk stops at, in source order: each node `classifyExpression`
   * answers `descend: 'stop'` for as a nested named declaration (a function or generator declaration,
   * an interface, type alias or enum declaration, a `const` whose one declarator's value is a
   * function), and each class and abstract class declaration and class expression (loop 13 decision 591, with
   * its `type`), reached through everything else Pass B descends (blocks,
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
   * reads it, here of the whole tree. Absent: the request's root. Python's is
   * `repairSplats` (python-splat.ts). TypeScript's, TSX's and JavaScript's reads a parenthesized callee as the
   * name in it, a function in parentheses or under a cast that a declarator or `export default` binds as that function,
   * and each declarator of a statement as a statement (typescript-views.ts; loop 13 decision 628, sprint 15N), and
   * is then `liftClasses` (class-expressions.ts; loop 13 decision 617): a class expression outside every function
   * stands as a class declaration of the module, named by the file's `path`. TypeScript's and TSX's begins with
   * `rebindOperators` (typescript-bang.ts; sprint 15N): `!`, `as` and `satisfies` on what they bind to. JavaScript's with
   * `repairAwaits` (javascript-await.ts; BMO-255, loop 13 decision 591), to which `path` says by `.mjs` that the
   * file is a module.
   */
  treeFor?(root: SyntaxNode, path: WorkspacePath): SyntaxNode;
  /**
   * What only the whole file or the statement says about a MEMBER (controller decision 347f,
   * BMO-187, an amendment of this type): asked once per file, never for an ERROR root, it gives the
   * function Pass A asks with each MEMBER's classified child and `classify`'s answer, and writes the
   * answer in its place. Python's adds `annotationOnly` and `allExact`. Absent: `classify`'s answer.
   */
  memberFacts?(root: SyntaxNode): (node: SyntaxNode, info: MemberInfo) => MemberInfo;
  /**
   * Loop 13 decision 596 (with `unreadNames`): `node`, a name or a member access,
   * read as the callee of a call `node()`: what Pass B makes a ref site of kind `reference` from.
   * Undefined for any other node. Absent: the file has no such site.
   */
  readValue?(node: SyntaxNode): CallInfo | undefined;
  /**
   * 2026-12-22 (owner request: a class named as a type is used): the name and dotted-name nodes that
   * `node` itself writes as types (an assignment's annotation, a type alias's value), each a `type` ref
   * site from the METHOD, class or MODULE whose text holds it. Absent or empty: none.
   */
  typeNames?(node: SyntaxNode): readonly SyntaxNode[];
  /**
   * 2026-12-22: the name and dotted-name nodes that the signature of the declared function `node` writes
   * as types (its parameters' and its return annotations), each a `type` ref site from its METHOD,
   * bound where the function stands. Absent or empty: none.
   */
  signatureTypes?(node: SyntaxNode): readonly SyntaxNode[];
  /** The name tokens in `node` that it reads no value of: a target's, a callee's, a declared name's. */
  unreadNames?(node: SyntaxNode): readonly SyntaxNode[];
  /**
   * Loop 13 decision 622: the parameters of the function that `node` declares (a declaration, a method, an
   * inline function or the `pair` that holds one). Each call of it evaluates them, their defaults and
   * computed keys, before its body: Pass B walks them in the METHOD's region, and Pass A declares the
   * inline functions and classes in them. Undefined when it has no list. Absent: they are walked nowhere, or
   * where the function stands (`definitionParts`, Python's: CPython evaluates a default there).
   */
  parametersOf?(node: SyntaxNode): ParameterList | undefined;
  coverage(): CoverageManifest;
}
