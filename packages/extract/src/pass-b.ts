// Pass B, the calls (U6a.2-4a, BMO-133) and imports (U6a.2-4b, BMO-134). walk.ts's walkFile calls
// `walkCalls` once Pass A has completed the file (I21). Adapted from archive
// f18ee71:packages/engine/src/extract/walk.ts (walkRegion, resolveArg, the region queue) with
// resolveCallee REMOVED (U6a.2 acceptance): the walker resolves only a bare name bound at the top of
// this file or in the adapter's builtin table, emits a RefSite for every call and every bound import
// name, and returns module-level exported import bindings as re-exports for interfaceHash.

import { makeNodeId, makeSymbolFqn, MODULE_SCOPE, type SourceRange } from '@cpg/model';
import type { ElementBuilder } from './builder';
import { bodyKey } from './cfg/complexity';
import { emitMethodTier, nodeKey } from './cfg/emit';
import type {
  DefinitionNamesHook,
  FunctionNames,
  FunctionNamesHook,
  StatementHook,
} from './cfg/types';
import type {
  CallInfo,
  ClassScope,
  ContainerKind,
  DeclarationInfo,
  EndpointRef,
  ExtractRequest,
  FunctionScope,
  ImportFallback,
  ImportInfo,
  LanguageAdapter,
  MemberInfo,
  RefSite,
  SyntaxNode,
  ThisAliases,
} from './contract';
import type { ReExport } from './digest';
import { writtenText } from './view-names';

/** A name bound by a declaration Pass A emitted, and that declaration's node id. */
export interface Binding {
  readonly name: string;
  /** The name as the code has it, when a view reads it otherwise (view-names.ts). */
  readonly written?: string;
  readonly id: string;
  /** A TS let or var MEMBER: no REACHING_DEF source (decision 224(c)). */
  readonly reassignable?: true;
}

/** What code reads the MEMBER `info`, whose node is `id`, by. */
function memberBinding({ name, nameNode, reassignable }: MemberInfo, id: string): Binding {
  const isRenamed = nameNode !== undefined && writtenText(nameNode) !== nameNode.text;
  return {
    ...(isRenamed ? { name: nameNode.text, written: name } : { name }),
    id,
    ...(reassignable === true ? { reassignable } : {}),
  };
}

/** What Pass A declared for one container child: its reading, its id and id scope, a METHOD's PARAMs. */
export interface Declared {
  readonly info: DeclarationInfo;
  readonly id: string;
  readonly scope: readonly [string, ...string[]];
  readonly params: readonly Binding[];
  /** A METHOD's repeat ordinal, the one its id carries (`METHOD:K.m:1` has 1); absent for the first. */
  readonly repeat?: number;
  /** A METHOD's SYMBOL fqn, the one its DEFINES edge names. */
  readonly fqn?: string;
}

/**
 * One child of the MODULE or of a TYPE_DECL body (or of a compound statement there, stop-list 196)
 * that Pass A visited, never an ERROR nor a compound statement, in pre-order.
 */
export interface ContainerChild {
  readonly node: SyntaxNode;
  readonly container: ContainerKind;
  /** The id of the MODULE or TYPE_DECL whose container walk visited the child. */
  readonly containerId: string;
  /** Absent when Pass A declared nothing for it: a statement or a compound statement's part, in `$root`. */
  readonly declared?: Declared;
}

/**
 * A METHOD Pass A declared in a METHOD body (decision 193 (4)) that Pass B walks as a region of its own
 * (controller decisions 339 and 339b; only for an adapter with `walksNestedBodies`).
 */
export interface NestedMethod {
  /** Its container child: the function declaration or the variable statement Pass A classified. */
  readonly node: SyntaxNode;
  /** What Pass A declared for it (a METHOD with a body). */
  readonly declared: Declared;
  /** The id of the nearest METHOD whose body holds it (through any class between). */
  readonly outerId: string;
  /**
   * REAL (9N2, BMO-181, controller decision 399): true when an inline function between the METHOD
   * `outerId` and this declaration rebinds `this` (Pass A, from `NestedDeclaration.thisRebound`): its
   * region then never carries `outer`'s class. Absent otherwise.
   */
  readonly thisRebound?: true;
}

/** Everything Pass A learned that Pass B needs. */
export interface PassBInput {
  readonly request: ExtractRequest;
  readonly adapter: LanguageAdapter;
  /** The MODULE's id (`$root`). */
  readonly moduleId: string;
  readonly children: readonly ContainerChild[];
  /**
   * The file's import fallbacks (controller decision 166). `[]` when the adapter has none.
   * walkFile is the only caller and never asks an ERROR root.
   */
  readonly importFallbacks: readonly ImportFallback[];
  /** The name of each METHOD of the file, at any depth. */
  readonly functionNames: ReadonlySet<string>;
  /** The start of each name a compound statement split into `children` writes (loop 13 decision 596). */
  readonly unread?: ReadonlySet<number>;
  /**
   * The file's `adapter.exportedNames(root)` (controller decision 203): a MODULE-level import
   * binding whose `local` is one of them is exported, as Pass A's declarations are; absent means
   * none.
   */
  readonly exportedNames?: ReadonlySet<string>;
  /** The grammar's statement reader (CPG layers phase 2); absent: no statement tier is written. */
  readonly statements?: StatementHook;
  /**
   * The grammar's FunctionNames reader (L4b.2, controller decision 281): with it, a METHOD region's
   * sparse REACHING_DEF rule follows the function's scoping (below); absent: today's rule.
   */
  readonly names?: FunctionNamesHook;
  /** The grammar's DefinitionNames reader (decision 350d); absent: no type parameter or class global. */
  readonly definitionNames?: DefinitionNamesHook;
  /**
   * The METHODs Pass A declared in METHOD bodies, in emission order, when the adapter has
   * `walksNestedBodies` (walk.ts); absent otherwise or when there are none.
   */
  readonly nested?: readonly NestedMethod[];
  /** The TYPE_DECLs declared in function bodies, by `nodeKey` of their container child. */
  readonly nestedTypes?: ReadonlyMap<string, string>;
  /**
   * REAL (A1, controller decision 415): the `nodeKey`s of the inline METHODs (object-literal function
   * members) Pass A declared. A region stops at each one: its parameters (loop 13 decision 622) and its body
   * are a nested region of its own whose outer region is the one it was met in.
   */
  readonly inline?: ReadonlySet<string>;
  /** The file's other names for `this` (BMO-269, this-aliases.ts). */
  readonly thisAliases?: ThisAliases;
  /** The class fields constructor parameters declare (BMO-263), each with its class's TYPE_DECL id. */
  readonly parameterFields?: readonly {
    readonly containerId: string;
    readonly declared: Declared;
  }[];
}

/**
 * Whether `name` bound at `node` is an import fallback: an entry has `node` as its statement
 * (same type, startIndex and endIndex — tree-sitter nodes are new objects on each access) and
 * `name` among its names (controller decision 166).
 */
export function isImportFallback(
  fallbacks: readonly ImportFallback[],
  node: SyntaxNode,
  name: string,
): boolean {
  return fallbacks.some(
    (entry) =>
      entry.statement.type === node.type &&
      entry.statement.startIndex === node.startIndex &&
      entry.statement.endIndex === node.endIndex &&
      entry.names.includes(name),
  );
}

/**
 * Names that are asked for one at a time and never listed. What a class body has bound by each statement,
 * and what each function in a block sees around it, are answered from one index: a set for each statement or
 * function would grow with the square of them (loop 15, sprint 15I).
 */
interface Names {
  has(name: string): boolean;
}

const anyOf = (...all: readonly Names[]): Names => ({
  has: (name) => all.some((names) => names.has(name)),
});

interface ScopeFrame {
  readonly bound: Names;
  readonly imported: Names;
  /** A class body's bindings (decision 154). Dropped inside a function scope; type-parameter frames stay. */
  readonly classBody?: boolean;
  /** Pushed by `visit` for a lambda or comprehension inside the region, not the region's own (L4b.2). */
  readonly inner?: boolean;
  /** The METHOD or TYPE_DECL whose scope this is; absent on a type-parameter or inner frame. */
  readonly owner?: string;
  /** The names a `global` statement of the scope declares. */
  readonly declaredGlobal?: ReadonlySet<string>;
  /** A class body in a function: every name the body binds anywhere (CPython's LOAD_NAME). */
  readonly allNames?: ReadonlySet<string>;
}

/** A sparse REACHING_DEF edge a METHOD region holds until its tier is written (L4b.2). */
interface HeldEdge {
  readonly label: 'PARAM' | 'MEMBER';
  readonly id: string;
  readonly to: EndpointRef;
  readonly variable: string;
  /** From a class body in a function, which the flow reader does not read: written either way. */
  readonly kept?: boolean;
}

/** A definition a walk stopped at, and the region it was met in. */
interface Stopped {
  readonly node: SyntaxNode;
  readonly region: Region;
}

/** The node a type use comes from: a METHOD, the TYPE_DECL whose body writes it, or the MODULE. */
interface TypeHolder {
  readonly label: 'METHOD' | 'TYPE_DECL' | 'MODULE';
  readonly id: string;
}

/** A type use's holder in `region`: its METHOD, else the class whose body it is in, else its MODULE. */
function typeHolderOf(region: Region): TypeHolder {
  if (region.enclosing.label === 'METHOD') return region.enclosing;
  return region.lexicalContainer.label === 'TYPE_DECL' ? region.lexicalContainer : region.enclosing;
}

interface Region {
  readonly scope: readonly [string, ...string[]];
  readonly enclosing: { readonly label: 'METHOD' | 'MODULE'; readonly id: string };
  readonly lexicalContainer: {
    readonly label: 'MODULE' | 'TYPE_DECL' | 'METHOD';
    readonly id: string;
  };
  /** True inside a transparent callback (`lambda`) body evaluated outside its enclosing class body (decision 133). */
  readonly detachedFromClass?: boolean;
  readonly params: readonly Binding[];
  /** The module MEMBERs declared before this region, in source order. */
  readonly members: readonly Binding[];
  readonly shadow: Names;
  /** Enclosing function-scope frames, innermost last (decision 147b). */
  readonly frames: readonly ScopeFrame[];
  /**
   * L4b.2: the grammar has a names hook, so a name an `inner` frame binds gets no sparse edge (rule 1).
   */
  readonly scoped?: boolean;
  /** L4b.2: the METHOD's FunctionNames and the sparse edges held until its tier is written. */
  readonly function?: { readonly names: FunctionNames; readonly held: HeldEdge[] };
  /** The class this region's `this` belongs to, and whether its method is static (decision 334). */
  readonly thisClass?: { readonly typeDecl: string; readonly static: boolean };
  /** The parts of a class member no node stands for that run with the class's `this` (BMO-174). */
  readonly thisParts?: {
    readonly keys: ReadonlySet<string>;
    readonly thisClass: NonNullable<Region['thisClass']>;
  };
  /** The class member around this region, by its start, and the class its `this` belongs to (BMO-269). */
  readonly thisHome?: {
    readonly start: number;
    readonly thisClass: NonNullable<Region['thisClass']>;
  };
  /** Where `visit` puts the definitions it stops at (a METHOD's or nested region's walk). */
  readonly stopped?: Stopped[];
  /** The region of a class body in a function, or of anything inside one. */
  readonly inClassBody?: boolean;
  /** The names that read a type parameter here: no REACHING_DEF from an outer binding (350d). */
  readonly typeBound?: ReadonlySet<string>;
  /**
   * True inside a METHOD body (nested included) or a `descend: 'transparent'` inline function
   * (arrow, function expression, generator, object method): a dynamic `import()` here carries
   * `IMPORT.is_deferred: true` (BMO-221, decision 368). Absent at MODULE and class-body level.
   */
  readonly deferred?: true;
}

const isStaticInfo = (info: Declared['info']): boolean =>
  info.declares !== 'TYPE_DECL' && info.static === true;

/** The first name of the chain that `call` calls (`a` of `a.b!.c()`). */
function headOf(call: SyntaxNode): SyntaxNode {
  const [first] = call.namedChildren.filter(({ type }) => type !== 'comment');
  return first === undefined ? call : headOf(first);
}

/** A function's parameter list, and the region of what stands in it. */
interface InList {
  readonly list: SyntaxNode;
  readonly region: Region;
}

function withoutThisClass(region: Region): Region {
  const { thisClass: _thisClass, ...rest } = region;
  return rest;
}

/** What a class body has bound before a place `at` in it: the names of the `bindings` that end by it. */
function boundBefore(
  bindings: ClassScope['bindings'],
): (at: number) => Pick<ScopeFrame, 'bound' | 'imported'> {
  const bound = new Map<string, number>();
  const imported = new Map<string, number>();
  for (const { name, node, imported: isImported } of bindings) {
    const ends = isImported ? imported : bound;
    ends.set(name, Math.min(ends.get(name) ?? Infinity, node.endIndex));
  }
  return (at) => ({
    bound: { has: (name) => (bound.get(name) ?? Infinity) <= at },
    imported: { has: (name) => (imported.get(name) ?? Infinity) <= at },
  });
}

function toFrame(scope: FunctionScope): ScopeFrame {
  return {
    bound: new Set(scope.bound),
    imported: new Set(scope.imported),
    ...(scope.declaredGlobal !== undefined
      ? { declaredGlobal: new Set(scope.declaredGlobal) }
      : {}),
  };
}

const toInnerFrame = (scope: FunctionScope): ScopeFrame => ({ ...toFrame(scope), inner: true });

const bindsName = (frame: ScopeFrame, name: string): boolean =>
  frame.bound.has(name) || frame.imported.has(name);

/** `region` inside the annotation scope that binds `names` (PEP 695). */
function inTypeScope(region: Region, names: readonly string[]): Region {
  if (names.length === 0) return region;
  return {
    ...region,
    frames: [...region.frames, { bound: new Set(names), imported: new Set<string>() }],
    typeBound: new Set([...(region.typeBound ?? []), ...names]),
  };
}

function dropClassBody(frames: readonly ScopeFrame[]): readonly ScopeFrame[] {
  return frames.filter((frame) => frame.classBody !== true);
}

/**
 * The frame that binds `name` as a local one, if any. `site` is the site's ref scope: an import another scope
 * made is a closure local there.
 */
function localFrame(
  frames: readonly ScopeFrame[],
  name: string,
  site: string,
): ScopeFrame | undefined {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const frame = frames[i];
    if (frame === undefined) continue;
    if (frame.declaredGlobal?.has(name) === true) return undefined;
    if (frame.bound.has(name)) return frame;
    if (frame.imported.has(name)) {
      return frame.owner !== undefined && frame.owner !== site ? frame : undefined;
    }
    if (frame.allNames?.has(name) === true) return undefined;
  }
  return undefined;
}

/** Whether an import binds `name` where the site stands: it calls that import, never a def of the module. */
function isImportedAt(frames: readonly ScopeFrame[], name: string): boolean {
  const frame = frames.findLast((f) => bindsName(f, name) || f.declaredGlobal?.has(name) === true);
  return frame?.imported.has(name) === true;
}

/**
 * A ref site's `scope` (controller decisions 129, 133): the TYPE_DECL id when the region's lexical
 * container is a TYPE_DECL (unless detached inside the `body` field of a class-level `descend:
 * 'transparent'` node such as a `lambda`, whose body runs in a function scope); else the enclosing
 * METHOD's id when a METHOD runs it; else `$root`.
 */
function siteScope(region: Region): string {
  if (region.lexicalContainer.label === 'TYPE_DECL' && !region.detachedFromClass) {
    return region.lexicalContainer.id;
  }
  return region.enclosing.label === 'METHOD' ? region.enclosing.id : MODULE_SCOPE;
}

function sameNode(a: SyntaxNode, b: SyntaxNode): boolean {
  return (
    a === b || (a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex)
  );
}

function isOutside(node: SyntaxNode, outside: readonly SyntaxNode[]): boolean {
  return outside.some((target) => sameNode(node, target));
}

function containsOutside(node: SyntaxNode, outside: readonly SyntaxNode[]): boolean {
  if (isOutside(node, outside)) return true;
  const candidates = outside.filter(
    (target) => node.startIndex <= target.startIndex && target.endIndex <= node.endIndex,
  );
  if (candidates.length === 0) return false;
  return node.namedChildren.some((child) => containsOutside(child, candidates));
}

function nodeRange(node: SyntaxNode): SourceRange {
  return {
    startRow: node.startPosition.row,
    startColumn: node.startPosition.column,
    endRow: node.endPosition.row,
    endColumn: node.endPosition.column,
  };
}

const position = (node: SyntaxNode) => ({
  row: node.startPosition.row,
  column: node.startPosition.column,
});

/**
 * Runs only when Pass A finished the whole file (I21): walkFile does not call it after a budget hit, so a
 * truncated file has no CALL, no Pass B edge, no ref site and no statement tier. Pass B does not
 * count toward `astNodesVisited` or the budget (they stay Pass A's container children, as walk.ts states).
 *
 * Regions and ordinals (controller decision 92, the schema's ordinal_rule): a CALL's region is its
 * enclosing METHOD, or `$root` when no METHOD encloses it. Every CALL in the region counts, in pre-order
 * (a call before the calls inside it, its callee's included, then source order). The CALL id is
 * `makeNodeId({ form: 'scoped', path, kind: 'CALL', scope, ordinal })` with scope the METHOD's id scope
 * (`main`, `Box.grow`) or `['$root']`, and one counter per scope: a repeated METHOD (`K.m` and `K.m:1`,
 * a property's getter and setter) continues its scope's count in source order, so I7 holds. So:
 * - a METHOD's body is its region; its walk stops at a nested `def`/`class` (decision 92); a `lambda`
 *   is transparent (its calls are its METHOD's);
 * - what a stopped `def`/`class` statement evaluates (controller decision 350, only with
 *   `adapter.definitionParts`): right after the body's walk and before the statement tier, each
 *   definition the walk stopped at, in order, in the region it was met in: its `decorator` children
 *   that are a decorator CALL or `descend: 'into'`, then its `definitionParts`, then, for a class, its
 *   body statement by statement in a class region (below). A definition met there joins the end of the
 *   same list. So no id an earlier walk writes moves;
 * - `$root` holds, in source order: the module and class-level statements Pass A did not declare,
 *   each walked whole once, a compound statement's own parts among them (a condition, a with clause, a
 *   for target and iterable, an except value, a match subject, a case pattern or guard; stop-list 196);
 *   MEMBER initializers (module- or class-level); and the decorators of every declaration at module or
 *   class level. An ERROR node is not descended anywhere (decision 95).
 * - then, after every container child and before the nested regions (decision 350), the
 *   `definitionParts` of each declared child (TYPE_DECL, METHOD or MEMBER: a def's type parameters,
 *   parameters and return annotation, a class's type parameters and bases, an annotated MEMBER's
 *   annotation), in the children's order, in a `$root` region of its container with the frames it had
 *   at that child and the module MEMBERs declared before it.
 * - a declaration's decorators (controller decision 224): for each declared child (TYPE_DECL, METHOD
 *   or MEMBER), before anything else of it (a MEMBER's initializer, a TYPE_DECL's base sites, a
 *   METHOD's body), each node of `info.decorators` when a TYPE_DECL's info sets it, else each direct
 *   named child of the child's node, whose verdict is a CALL of kind `decorator` is visited in a
 *   `$root` region of its container, in order; so is a `decorator` child that is `descend: 'into'`
 *   (decision 350c) (Python's MEMBER statements hold none; a TypeScript
 *   class field's do). A statement whose MemberInfo sets `moreNames` is one Pass B input per name, so
 *   an adapter gives such a statement no decorator child (Python's assignment and TypeScript's
 *   variable statement hold none).
 * - a CALL's walk continues into its `walkInto` when set (controller decision 224: TypeScript's `await`
 *   CALL; decision 350c: a decorator whose callee part holds a call, that part then its arguments);
 *   else a decorator CALL's into its arguments only (python.ts), any other CALL's into all its named
 *   children.
 * - a `descend: 'into'` verdict (decision 345) emits nothing: its `walkInto` is visited in the same
 *   region, in order, in place of the node's named children, under the node's own `functionScope` frame
 *   when it has one (a named class expression's).
 *
 * Each CALL (adapter.classifyExpression's CallInfo): a NodeElement, tier `structural`, range the
 * classified node's (the `call`, the whole `decorator` including `@`, the whole `await_expression`
 * including `await`), no nameRange, properties `{ callee_name: calleeName, receiver_text?:
 * receiverText, args_count: args.length, kind, status: 'ready', resolution_status?: 'dynamic' }`
 * (`resolution_status: 'dynamic'` only when `info.dynamic === true`, BMO-221 decision 367); then an
 * IN_SCOPE edge CALL -> its region's METHOD or the MODULE.
 *
 * CALLS (I11), only when `adapter.writesCallEdges` is not false (controller decision 224: TypeScript
 * writes none, every call site is the resolver's) and only for a CallInfo with no receiverText whose
 * call site is not `boundLocally` (below; controller decision 150: a locally bound name gets no CALLS
 * and no builtin SYMBOL from here):
 * - the name of a top-level METHOD or TYPE_DECL of this file (anywhere in the file: forward references
 *   included): CALLS `{ status: 'resolved' }` to that declaration's SYMBOL (`` `path`/name(). ``, or
 *   `` `path`/Name# `` for a class, ladder rung 08);
 * - else when `builtin` is set, by `adapter.builtinReach` at the callee's name token (controller
 *   decisions 347e and 347f; an adapter without it reads `'builtin'` everywhere): on `'builtin'` and
 *   `'wildcard'` the SYMBOL `makeSymbolFqn({ form: 'external', scheme, package, descriptors })`
 *   (origin `builtin`, language `adapter.language`, properties `{ kind: 'function', scheme, package }`,
 *   kept once by the builder); CALLS `{ status: 'external' }` to it on `'builtin'` only; the call's
 *   RefSite carries `builtin: 'certain'` or `'wildcard'`. On `'bound'`: no SYMBOL, edge or carrier;
 * - else nothing: no edge and no SYMBOL (no bare-name SYMBOL for what was not attributed). A receiver
 *   call (`self.f()`, `g.greet()`) never gets CALLS here, whatever its name.
 *
 * Ref sites (C-EXTRACT RefSite; I12, I20, decisions 126, 129, 132, 133), all with `filePath` the
 * path and `scope` the enclosing METHOD's id when a METHOD body holds the site, else the TYPE_DECL
 * id when the site's region's lexical container is a TYPE_DECL (class-level statements, imports,
 * MEMBER initializers, and the decorators of class-level declarations) except inside the `body`
 * field of a `descend: 'transparent'` node (a `lambda`) visited from a class-body region (whose
 * body gets `$root`, while its other children such as parameter defaults and sites after it keep
 * the class's TYPE_DECL id), else `$root`; ids unique within the file (archive refSites.ts: the
 * CALL id, `<id>#recv`, `<id>#type`; `<TYPE_DECL id>#base<k>`):
 * - one `call` site per CALL with a `nameNode`: nodeId the CALL's id, position its start (the LAST
 *   callee segment, I20), nameParts the CallInfo's; no `declined` (the extractor does not know it
 *   will not resolve); `computedReceiver: true` when the CallInfo has `receiverText` and no
 *   `receiverNode` (an attribute of an expression that is not a name chain, decision 147a);
 *   `boundLocally: true` when it has no `receiverText`, exactly one name part N, and N is bound
 *   locally in the region's frames (below, decision 147b); when `adapter.boundLocallyByFirstPart`
 *   is set (controller decision 234: TypeScript's), instead when it is not `computedReceiver` and its
 *   FIRST name part is bound locally there (`ns.f()`, `a.b.c()`; `this` and `super` never are);
 *   `thisMethod` (controller decision 334) only when `adapter.rebindsThis` is defined, as C-EXTRACT
 *   RefSite states it: a region carries the class its `this` belongs to, set for the body of a
 *   METHOD of kind `method`, `getter`, `setter` or `constructor` whose container is a TYPE_DECL of
 *   kind `class`, with that METHOD's `static`, for a class field's initializer and, through
 *   `adapter.thisPartsOf`, for a member no node stands for (a static block, a computed or string
 *   name; BMO-174), and dropped when `visit` descends a `transparent` node `rebindsThis` answers true
 *   for; that class's declarations by name (Pass A's declared children
 *   whose `containerId` is the TYPE_DECL's id, every one gathered before any body is visited) answer
 *   the site's second name part, the fqn being the METHOD's SYMBOL (`walk.ts`'s descriptors);
 *   each property absent otherwise;
 * - when `receiverNode` is set, a `receiver` and a `receiver-type` site: nodeId the CALL's id,
 *   position the start of receiverNode, nameParts the call's minus its last segment, `declined:
 *   'receiver-unknown'` (v1 answers none, so the gap is counted);
 * - for each declared TYPE_DECL, after its decorators' CALL visits, one `base` site per entry of
 *   `info.bases`: id `<TYPE_DECL id>#base<k>` (k its 0-based index), nodeId the TYPE_DECL's id,
 *   scope `containerId` when the class's own container is `TYPE_DECL` (a class declared in a class
 *   body) else `$root`, position the start of `base.nameNode`, nameParts `base.nameParts`; no
 *   `declined`, no `importBinding`, no `boundLocally` (a declared class sits in a MODULE or a class
 *   body, never in a function or block scope; decision 234). For each base with `builtin` that
 *   `adapter.builtinReach` does not answer `'bound'` at `base.nameNode`, the site carries `builtin`
 *   (`'certain'` or `'wildcard'`, as a call's) and Pass B also mints the SYMBOL
 *   `makeSymbolFqn({ form: 'external', ...base.builtin })` (origin `builtin`, language
 *   `adapter.language`, properties `{ kind: 'class', scheme: base.builtin.scheme, package:
 *   base.builtin.package }`, kept once by the builder) with no edge (the resolve pass writes
 *   INHERITS_FROM). Its bases' calls are walked with its `definitionParts` (above).
 *
 * Function-scope frames (controller decision 147b; Python's local-scope rule). Each region carries a
 * stack of frames, innermost last; a frame is the `bound` and `imported` name sets of one
 * `adapter.functionScope` answer (and its `declaredGlobal`), a METHOD's own frame with that METHOD's id
 * as `owner`, a class-body frame with its TYPE_DECL's:
 * - a METHOD body's region starts with its container's type-parameter frames (none in the MODULE),
 *   then one frame, the answer for the METHOD's declaration node (its container child: a
 *   `function_definition` or a `decorated_definition`), when that answer is defined;
 * - a class's type-parameter frames (decision 154): its own container's when that is a TYPE_DECL,
 *   then, when `adapter.classScope(its declaration node)` has a non-empty `typeParams`, one frame
 *   with those as `bound` and `imported` empty;
 * - a `$root` region of the MODULE starts with none; one of a TYPE_DECL's container child (a
 *   statement, a compound statement's part, a MEMBER initializer, a declaration's decorators) starts
 *   with that TYPE_DECL's type-parameter frames, then one class-body frame (decision 154(3)): the
 *   names of the class's `classScope` bindings whose `node.endIndex <= child.startIndex` (the
 *   container child's node), `imported` ones in `imported` and the rest in `bound`. So a class-body
 *   binding counts from the next container child on (`g = g()` sees no class `g`), and never in a
 *   method;
 * - in `visit`, after the IMPORT, CALL and `stop` verdicts, a node with a `functionScope` answer S
 *   pushes S's frame, after dropping every class-body frame from the stack (a class scope is not
 *   visible inside a lambda or a comprehension; type-parameter frames stay): the nodes in
 *   `S.outside`, and everything under them, are visited with the region as it was (without S's
 *   frame); every other descendant with the new stack. The visit
 *   order is the one an ordinary descent gives (each named child in order; a child that holds an
 *   `outside` node is descended in place, child by child), so no CALL or IMPORT ordinal moves; a
 *   class-level `transparent` node's body still takes `detachedFromClass` (decision 133), with S's
 *   frame, and its other children neither;
 * - a name N is bound locally in a frame stack by the first frame, innermost first, that decides it
 *   (decision 350): one whose `declaredGlobal` holds N: no. One whose `bound` holds N: yes. One whose
 *   `imported` holds N: yes when its `owner` is set and is not the site's `scope` (another scope's
 *   import is a closure local), no otherwise (decisions 129/133's per-scope import binding). A class
 *   region's own frame whose `allNames` holds N (bound later): no (CPython falls to the module). A
 *   `nonlocal` name is in none of its frame's sets, so the search goes on outward.
 *
 * Class regions (decision 350): each statement of a class body in a function is walked in the
 * enclosing region with lexical container and site scope the nested TYPE_DECL (`input.nestedTypes`),
 * its CALLs and IMPORTs still counted in the function's scope, an IMPORT DECLARED from the class. Its
 * frames are the outer ones without any class-body frame (CPython skips class scopes), then one of the
 * class's `classScope` bindings that end before the statement, `allNames` every name it binds. A
 * `lambda` there detaches its body as at module level (decision 133). The class body's own `global`
 * names (`input.definitionNames`, decision 350d) are the frame's `declaredGlobal`: not bound locally,
 * never read from a function, and no edge once the body has bound them.
 *
 * Type parameters (PEP 695, decision 350d): a generic definition's `definitionParts`, but for its
 * defaults, and its body's regions (a class region, a nested def's region, the methods of a generic
 * class) see its type parameter names bound: `boundLocally`, and no REACHING_DEF from an outer binding.
 *
 * REACHING_DEF (archive resolveArg; "last match wins"): for each arg with an `identifier`, unless the
 * region's shadow set names it (`adapter.localBindings` of the METHOD body plus that METHOD info's
 * `bindsOutsideBody`, controller decision 224(c); in `$root`, of the statement or the initializer):
 * from the region METHOD's PARAM of that name; else from the LAST module-level MEMBER of that name
 * declared before the region (the METHOD, or the `$root` statement), unless that MEMBER's info is
 * `reassignable` (decision 224(c): then nothing, never an earlier MEMBER); else nothing. Properties
 * `{ variable }`; one edge per (source, CALL, variable). In any class-level region, a name the class
 * body has bound before the statement gives no edge (CPython reads the class's binding). In a class
 * body in a function, a name the class binds anywhere is never read from a function: only the module's
 * MEMBER can reach it, by the rules above. A PARAM edge from a class body in a function, or from
 * anything inside one, is written even when the METHOD's tier is (the flow does not read class bodies).
 *
 * Nested METHOD regions (controller decisions 339, 339b, 350, 396 and 402): after every other region,
 * each entry of `input.nested` is walked by `walkNestedRegions` (below); with `adapter.tiersNestedBodies`
 * and `statements`, its statement tier is written right after its walk by the top-level rules
 * (controller decisions 396 and 402, amending 326), so its tier ids follow every earlier id and a
 * shared scope continues its count. With the names hook (Python, decisions 402 and 404), its sparse
 * REACHING_DEF follows the top-level METHOD rule and its held PARAM edges are dropped once its tier
 * is written, as for a top-level METHOD.
 *
 * Statement tier (CPG layers phase 2, cfg/emit.ts): with `statements`, right after a declared
 * METHOD's body is visited, `emitMethodTier` writes that METHOD's tier, given its id, id scope, range
 * (its container child's, decorators included) and `repeat` as its ordinal, the file's CALL and IMPORT
 * ids so far (by `nodeKey` of the node each classified) and Pass B's own per-scope ordinal counts.
 */
export function walkCalls(input: PassBInput, builder: ElementBuilder): readonly ReExport[] {
  const { request, adapter, moduleId, children, importFallbacks, exportedNames, statements } =
    input;
  const { path, revision_id } = request;

  const targets = new Map<string, string>();
  for (const { container, declared } of children) {
    const info = declared?.info;
    if (container !== 'MODULE' || info === undefined || info.declares === 'MEMBER') continue;
    const kind = info.declares === 'METHOD' ? 'method' : 'type';
    const descriptors = [{ kind, name: info.name }] as const;
    targets.set(info.name, makeSymbolFqn({ form: 'local', path, descriptors }));
  }

  const ordinals = new Map<string, number>();
  /** The start of each name token met where no value is read: a callee's, a target's (loop 13 decision 596). */
  const unread = new Set(input.unread);
  /** Each CALL's and IMPORT's id, by `nodeKey` of the node it classified: the statement tier's. */
  const ids = new Map<string, string>();
  const reexports: ReExport[] = [];
  const typeCheckingBlocks = adapter.typeCheckingBlocks?.(request.root) ?? [];
  const inTypeChecking = (node: SyntaxNode): boolean =>
    typeCheckingBlocks.some(
      (block) => block.startIndex <= node.startIndex && node.endIndex <= block.endIndex,
    );
  const mainBlocks = adapter.mainBlocks?.(request.root) ?? [];
  const dottedBound = adapter.dottedFirstPartBound?.(request.root);
  const reach = adapter.builtinReach?.(request.root);
  /** The carrier of a builtin-table name at its token: none when something binds the name. */
  const carrierOf = (node: SyntaxNode | undefined, name: string): RefSite['builtin'] => {
    const answer = node === undefined || reach === undefined ? 'builtin' : reach(node, name);
    return answer === 'builtin' ? 'certain' : answer === 'wildcard' ? 'wildcard' : undefined;
  };
  const inMain = (node: SyntaxNode): boolean =>
    mainBlocks.some(
      (block) => block.startIndex <= node.startIndex && node.endIndex <= block.endIndex,
    );

  interface OpenedClass {
    /** The names the class body has bound before a place in it. */
    readonly before: (at: number) => Pick<ScopeFrame, 'bound' | 'imported'>;
    readonly typeParamFrames: readonly ScopeFrame[];
    /** The type parameters those frames bind. */
    readonly typeParams: readonly string[];
  }
  const classes = new Map<string, OpenedClass>();

  /** Each `class` TYPE_DECL's declared children by name, every one before any body is visited. */
  const classMembers = new Map<string, Map<string, Declared[]>>();
  for (const { declared } of children) {
    if (declared?.info.declares === 'TYPE_DECL' && declared.info.kind === 'class') {
      classMembers.set(declared.id, new Map());
    }
  }
  const ofClasses = children.filter(({ container }) => container === 'TYPE_DECL');
  for (const { containerId, declared } of [...ofClasses, ...(input.parameterFields ?? [])]) {
    if (declared === undefined) continue;
    const byName = classMembers.get(containerId);
    if (byName === undefined) continue;
    const named = byName.get(declared.info.name);
    if (named === undefined) byName.set(declared.info.name, [declared]);
    else named.push(declared);
  }

  /**
   * `RefSite.thisMethod` and `thisMethodOpen` (C-EXTRACT, decisions 334 and 420) for a call whose
   * `this` belongs to the region's class. `open` means the answer is a declaration, not a body certain
   * to run: a public or protected method (dispatch may reach an override, so abstract and
   * overload-only declarations answer too) or a class field (the call runs whatever value it holds).
   * A closed (`private` or `#`) method still needs a body, as 334 had it.
   */
  function thisMethodOf(
    nameParts: readonly string[],
    thisClass: Region['thisClass'],
  ): { readonly fqn: string; readonly open: boolean } | undefined {
    const [head, name] = nameParts;
    if (thisClass === undefined || nameParts.length !== 2 || head !== 'this') return undefined;
    if (name === undefined) return undefined;
    const declarations = classMembers.get(thisClass.typeDecl)?.get(name) ?? [];
    const here = declarations.filter(({ info }) => isStaticInfo(info) === thisClass.static);
    const fqn = (here.find(({ info }) => info.declares === 'MEMBER') ?? here[0])?.fqn;
    // A declaration of the other placement with the same SYMBOL: an edge to it would name both.
    const sharesSymbol = declarations.some((d) => d.fqn === fqn && !here.includes(d));
    if (fqn === undefined || sharesSymbol) return undefined;
    // (a2): one own class field (a parameter property is one, BMO-263), an own property that a method
    // of the name never is (BMO-174).
    const fields = here.filter(({ info }) => info.declares === 'MEMBER').length;
    if (fields > 0) return fields === 1 ? { fqn, open: true } : undefined;
    let hasBody = false;
    let open = false;
    for (const { info } of here) {
      if (info.declares !== 'METHOD' || info.kind !== 'method') return undefined;
      if (!name.startsWith('#') && info.privateAccess !== true) open = true;
      if (info.body !== undefined) hasBody = true;
    }
    if (!(open || hasBody)) return undefined;
    return { fqn, open };
  }

  function typeParamFramesOf(container: ContainerKind, containerId: string): readonly ScopeFrame[] {
    if (container !== 'TYPE_DECL') return [];
    return classes.get(containerId)?.typeParamFrames ?? [];
  }

  /** Type-parameter frames, then one class-body frame of bindings that end at or before `child`. */
  function classChildFrames(
    container: ContainerKind,
    containerId: string,
    child: SyntaxNode,
  ): readonly ScopeFrame[] {
    if (container !== 'TYPE_DECL') return [];
    const opened = classes.get(containerId);
    if (opened === undefined) return [];
    return [
      ...opened.typeParamFrames,
      { ...opened.before(child.startIndex), classBody: true, owner: containerId },
    ];
  }

  /**
   * Each ImportInfo, at the node it classified (an import statement or a dynamic `import()` call),
   * is one IMPORT; after it and its sites, `visit` walks `info.walkInto` (if any) in the same
   * region, else it is not descended:
   * - id `makeNodeId({ form: 'scoped', path, kind: 'IMPORT', scope: region.scope, ordinal })`, the
   *   ordinal counted per scope in pre-order exactly as a CALL's (decision 92), a count of its own
   *   (an IMPORT and a CALL of one region each start at 0);
   * - a NodeElement, tier `structural`, range the statement's (or call's), no nameRange, properties
   *   `{ source_text: sourceText, imported_names: importedNames, bound_names, bound_imports, alias?,
   *   is_type_only, is_main_only?, is_dynamic?, is_deferred?, import_fallback?, status: 'ready' }`
   *   (alias only when the ImportInfo has one), `is_type_only` true when `typeOnly` is or
   *   when one of `adapter.typeCheckingBlocks(request.root)` (asked once per file) holds the
   *   statement: `block.startIndex <= node.startIndex` and `node.endIndex <= block.endIndex`
   *   (controller decision 152); `is_main_only: true` when one of `adapter.mainBlocks(request.root)`
   *   (asked once per file) holds the statement by the same test (controller decision 164b), absent
   *   otherwise; `is_dynamic: true` when `info.dynamic === true`, and `is_deferred: true` when both
   *   `info.dynamic === true` and `region.deferred === true` (BMO-221, decisions 366, 368, 376), or
   *   when `info.late === true` (issue 126);
   *   and `import_fallback: true` after it when one of its bindings is a fallback (below),
   *   absent otherwise (controller decision 166);
   * - bound_names and bound_imports (controller decision 270, C-EXTRACT I26): entry k is binding k's
   *   `written` if it has one, else its `binding.local`, and its `binding.imported` or `''` for a whole-module binding, in
   *   `info.bindings` order, which is the ref sites' order below (`<IMPORT id>#k`); both are written
   *   on every IMPORT, `[]` with no binding;
   * - then a DECLARES edge to it from its lexical container: the region's METHOD for a METHOD body,
   *   else the MODULE or TYPE_DECL that Pass A visited the statement in (a compound statement is not
   *   a scope, so an import in a class-level `if` is the class's);
   * - then one ref site per binding, in order: id `<IMPORT id>#<k>` (k its 0-based index), nodeId the
   *   IMPORT's id, filePath the path, kind `import`, position the start of its nameNode (the imported
   *   name, never the alias: I20), its nameParts, importBinding its binding, then `importFallback:
   *   true` when the binding is a fallback (absent otherwise); no `declined` (the resolver answers
   *   it, U6c). A binding is a FALLBACK when an entry of the file's `importFallbacks` (walkFile's,
   *   decision 166) has this statement as its `statement` (same type, startIndex and endIndex) and
   *   the binding's `local` among its `names`;
   * - a binding of an IMPORT that the MODULE DECLARES (module level, compound blocks included) whose
   *   `exported` is true or whose `local` is in `exportedNames` (controller decision 203) is a
   *   re-export: its binding joins the file's interfaceHash (decision 94).
   */
  function emitImport(node: SyntaxNode, info: ImportInfo, region: Region): void {
    const base = makeNodeId({ form: 'scoped', path, kind: 'IMPORT', scope: region.scope });
    const ordinal = ordinals.get(base) ?? 0;
    ordinals.set(base, ordinal + 1);
    const id = makeNodeId({ form: 'scoped', path, kind: 'IMPORT', scope: region.scope, ordinal });
    ids.set(nodeKey(node), id);
    const fallbackBinding = (local: string): boolean =>
      isImportFallback(importFallbacks, node, local);

    builder.addNode({
      label: 'IMPORT',
      id,
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      properties: {
        source_text: info.sourceText,
        imported_names: info.importedNames,
        bound_names: info.bindings.map(({ written, binding }) => written ?? binding.local),
        bound_imports: info.bindings.map((entry) => entry.binding.imported ?? ''),
        ...(info.alias !== undefined ? { alias: info.alias } : {}),
        is_type_only: info.typeOnly || inTypeChecking(node),
        ...(info.typeSpecifiersOnly === true ? { type_specifiers_only: true } : {}),
        ...(info.bindings.some((entry) => entry.binding.reexport === true)
          ? { is_reexport: true }
          : {}),
        ...(inMain(node) ? { is_main_only: true } : {}),
        ...(info.dynamic === true ? { is_dynamic: true } : {}),
        ...(info.late === true || (info.dynamic === true && region.deferred === true)
          ? { is_deferred: true }
          : {}),
        ...(info.bindings.some((entry) => fallbackBinding(entry.binding.local))
          ? { import_fallback: true }
          : {}),
        status: 'ready',
      },
    });
    builder.addEdge({
      type: 'DECLARES',
      from: { by: 'id', label: region.lexicalContainer.label, key: region.lexicalContainer.id },
      to: { by: 'id', label: 'IMPORT', key: id },
      properties: {},
    });

    for (const [index, entry] of info.bindings.entries()) {
      builder.addRefSite({
        id: `${id}#${String(index)}`,
        nodeId: id,
        filePath: path,
        kind: 'import',
        scope: siteScope(region),
        position: position(entry.nameNode),
        nameParts: entry.nameParts,
        importBinding: entry.binding,
        ...(fallbackBinding(entry.binding.local) ? { importFallback: true } : {}),
        ...(entry.aliased === true ? { aliased: true } : {}),
      });
      if (
        region.lexicalContainer.label === 'MODULE' &&
        (entry.exported || exportedNames?.has(entry.binding.local) === true)
      ) {
        reexports.push(entry.binding);
      }
    }
  }

  function callsTarget(
    info: CallInfo,
    region: Region,
  ): {
    readonly edge?: { readonly fqn: string; readonly status: 'resolved' | 'external' };
    readonly carrier?: RefSite['builtin'];
  } {
    if (info.receiverText !== undefined) return {};
    if (isImportedAt(region.frames, info.calleeName)) return {};
    const local = targets.get(info.calleeName);
    if (local !== undefined) return { edge: { fqn: local, status: 'resolved' } };
    const { builtin } = info;
    if (builtin === undefined) return {};
    const carrier = carrierOf(info.nameNode, info.calleeName);
    if (carrier === undefined) return {};
    const fqn = makeSymbolFqn({ form: 'external', ...builtin });
    builder.addSymbol({
      fqn,
      origin: 'builtin',
      language: adapter.language,
      properties: { kind: 'function', scheme: builtin.scheme, package: builtin.package },
    });
    return carrier === 'certain' ? { carrier, edge: { fqn, status: 'external' } } : { carrier };
  }

  /** What the site of `info`, read at `node` in `region`, says of its names. */
  function readSite(node: SyntaxNode, info: CallInfo, region: Region) {
    const computedReceiver = info.receiverText !== undefined && info.receiverNode === undefined;
    // `self.N()`, `self` another name for a `this`, is that `this.N()` (BMO-269).
    const home =
      info.receiverNode === undefined ? undefined : input.thisAliases?.get(headOf(node).startIndex);
    const nameParts = home === undefined ? info.nameParts : ['this', ...info.nameParts.slice(1)];
    const thisClass =
      home === undefined
        ? region.thisClass
        : region.thisHome?.start === home
          ? region.thisHome.thisClass
          : undefined;
    const onlyName = info.nameParts.length === 1 ? info.nameParts[0] : undefined;
    const candidate =
      adapter.boundLocallyByFirstPart === true
        ? computedReceiver
          ? undefined
          : info.nameParts[0]
        : info.receiverText === undefined
          ? onlyName
          : undefined;
    const firstPart = info.nameParts[0];
    const dottedLocally =
      dottedBound !== undefined &&
      !computedReceiver &&
      info.nameParts.length >= 2 &&
      firstPart !== undefined &&
      info.nameNode !== undefined &&
      dottedBound(info.nameNode, firstPart);
    const mayBind =
      home === undefined &&
      candidate !== undefined &&
      (adapter.boundLocallyByFirstPart !== true || (candidate !== 'this' && candidate !== 'super'));
    const frame = mayBind ? localFrame(region.frames, candidate, siteScope(region)) : undefined;
    const boundLocally = dottedLocally || frame !== undefined;
    return {
      boundLocally,
      isOfClassBody: frame?.classBody === true,
      computedReceiver,
      nameParts,
      thisClass,
    };
  }

  /**
   * The ref site of a name or a member access read as a value (loop 13 decision 596). None for the bare name of
   * a local variable or a parameter when no function of the file has that name: it names no function. One that
   * may is kept, and counted when it is untold. So is one that a class body binds: it may be the module's too,
   * which only python-order.ts tells (`usesOf` in extractor.ts drops the rest).
   */
  function emitUse(node: SyntaxNode, info: CallInfo, region: Region): void {
    const { nameNode } = info;
    if (nameNode === undefined) return;
    const { boundLocally, isOfClassBody, computedReceiver, nameParts, thisClass } = readSite(
      node,
      info,
      region,
    );
    const [name = ''] = nameParts;
    const isLocal = boundLocally && !isOfClassBody && nameParts.length === 1;
    if (isLocal && !input.functionNames.has(name)) return;
    const { builtin } = info;
    const carrier =
      boundLocally || builtin === undefined || targets.has(info.calleeName)
        ? undefined
        : carrierOf(nameNode, info.calleeName);
    const at = position(nameNode);
    const thisAnswer = computedReceiver ? undefined : thisMethodOf(nameParts, thisClass);
    builder.addRefSite({
      id: `${region.enclosing.id}#use${String(at.row)}:${String(at.column)}`,
      nodeId: region.enclosing.id,
      filePath: path,
      kind: 'reference',
      scope: siteScope(region),
      position: at,
      nameParts,
      ...(computedReceiver ? { computedReceiver: true } : {}),
      ...(boundLocally ? { boundLocally: true } : {}),
      ...(carrier !== undefined ? { builtin: carrier } : {}),
      ...(thisAnswer !== undefined ? { thisMethod: thisAnswer.fqn } : {}),
      ...(thisAnswer?.open === true ? { thisMethodOpen: true as const } : {}),
    });
  }

  /**
   * REAL (2026-12-22, owner request: a class named as a type is used): one `type` ref site per name of
   * `names` (identifier or dotted name), bound in `region`, from `from`: a USES_TYPE edge, never a call.
   * A name whose carrier is `certain` (it reaches the builtins) is none: it can name no workspace class.
   */
  function emitTypes(names: readonly SyntaxNode[], region: Region, from: TypeHolder): void {
    for (const node of names) {
      const info = adapter.readValue?.(node);
      const nameNode = info?.nameNode;
      if (info === undefined || nameNode === undefined) continue;
      const { boundLocally, computedReceiver, nameParts } = readSite(node, info, region);
      const carrier =
        boundLocally || info.builtin === undefined || targets.has(info.calleeName)
          ? undefined
          : carrierOf(nameNode, info.calleeName);
      // A name whose lookup certainly reaches the builtins (`str`, `int`) names no class of the
      // workspace: it can have no edge, so it is no site.
      if (carrier === 'certain') continue;
      const at = position(nameNode);
      builder.addRefSite({
        id: `${from.id}#type${String(at.row)}:${String(at.column)}`,
        nodeId: from.id,
        filePath: path,
        kind: 'type',
        ...(from.label === 'METHOD' ? {} : { fromLabel: from.label }),
        scope: siteScope(region),
        position: at,
        nameParts,
        ...(computedReceiver ? { computedReceiver: true } : {}),
        ...(boundLocally ? { boundLocally: true } : {}),
        ...(carrier !== undefined ? { builtin: carrier } : {}),
      });
    }
  }

  function emitCall(node: SyntaxNode, info: CallInfo, region: Region): void {
    const base = makeNodeId({ form: 'scoped', path, kind: 'CALL', scope: region.scope });
    const ordinal = ordinals.get(base) ?? 0;
    ordinals.set(base, ordinal + 1);
    const id = makeNodeId({ form: 'scoped', path, kind: 'CALL', scope: region.scope, ordinal });
    ids.set(nodeKey(node), id);
    const callRef = { by: 'id', label: 'CALL', key: id } as const;

    builder.addNode({
      label: 'CALL',
      id,
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      properties: {
        callee_name: info.calleeName,
        ...(info.receiverText !== undefined ? { receiver_text: info.receiverText } : {}),
        args_count: info.args.length,
        kind: info.kind,
        status: 'ready',
        ...(info.dynamic === true ? { resolution_status: 'dynamic' } : {}),
        ...(info.resolvesModule !== undefined ? { resolves_module: info.resolvesModule } : {}),
      },
    });
    builder.addEdge({
      type: 'IN_SCOPE',
      from: callRef,
      to: { by: 'id', label: region.enclosing.label, key: region.enclosing.id },
      properties: {},
    });

    const { boundLocally, computedReceiver, nameParts, thisClass } = readSite(node, info, region);
    const { edge: target, carrier } =
      boundLocally || adapter.writesCallEdges === false ? {} : callsTarget(info, region);
    if (target !== undefined) {
      builder.addEdge({
        type: 'CALLS',
        from: callRef,
        to: { by: 'fqn', label: 'SYMBOL', key: target.fqn },
        properties: { status: target.status },
      });
    }

    if (info.nameNode !== undefined) {
      const thisAnswer = computedReceiver ? undefined : thisMethodOf(nameParts, thisClass);
      const thisMethod = thisAnswer?.fqn;
      builder.addRefSite({
        id,
        nodeId: id,
        filePath: path,
        kind: 'call',
        scope: siteScope(region),
        position: position(info.nameNode),
        nameParts,
        ...(computedReceiver ? { computedReceiver: true } : {}),
        ...(boundLocally ? { boundLocally: true } : {}),
        ...(carrier !== undefined ? { builtin: carrier } : {}),
        ...(thisMethod !== undefined ? { thisMethod } : {}),
        ...(thisAnswer?.open === true ? { thisMethodOpen: true as const } : {}),
      });
    }
    if (info.receiverNode !== undefined) {
      const receiver = {
        nodeId: id,
        filePath: path,
        scope: siteScope(region),
        position: position(info.receiverNode),
        nameParts: info.nameParts.slice(0, -1),
        declined: 'receiver-unknown',
      } as const;
      builder.addRefSite({ ...receiver, id: `${id}#recv`, kind: 'receiver' });
      builder.addRefSite({ ...receiver, id: `${id}#type`, kind: 'receiver-type' });
    }

    const reached = new Set<string>();
    for (const { identifier } of info.args) {
      if (identifier === undefined || region.typeBound?.has(identifier) === true) continue;
      // A class body in a function: a name the class binds anywhere, or declares global, is read from
      // the class or the module, never a function. Once the class has bound it, no edge at all (C5).
      const loadName = region.frames.some((frame) => frame.allNames?.has(identifier) === true);
      if (region.frames.some((frame) => frame.classBody === true && bindsName(frame, identifier))) {
        continue;
      }
      if (region.function !== undefined) {
        const { names, held } = region.function;
        if (region.frames.some((frame) => frame.inner === true && bindsName(frame, identifier))) {
          continue;
        }
        let label: 'PARAM' | 'MEMBER';
        let source: Binding | undefined;
        if (!loadName && names.locals.has(identifier)) {
          if (names.rebound.has(identifier)) continue;
          label = 'PARAM';
          source = region.params.find((b) => b.name === identifier);
        } else {
          if (
            (!loadName && region.frames.some((frame) => bindsName(frame, identifier))) ||
            names.writtenGlobals.has(identifier)
          ) {
            continue;
          }
          label = 'MEMBER';
          source = region.members.findLast((b) => b.name === identifier);
        }
        if (
          source === undefined ||
          source.reassignable === true ||
          reached.has(`${source.id} ${identifier}`)
        ) {
          continue;
        }
        reached.add(`${source.id} ${identifier}`);
        held.push({
          label,
          id: source.id,
          to: callRef,
          variable: identifier,
          ...(region.inClassBody === true ? { kept: true } : {}),
        });
        continue;
      }
      if (!loadName && region.shadow.has(identifier)) continue;
      if (
        region.scoped === true &&
        region.frames.some((frame) => frame.inner === true && bindsName(frame, identifier))
      ) {
        continue;
      }
      const param = loadName ? undefined : region.params.find((b) => b.name === identifier);
      const member = region.members.findLast((b) => b.name === identifier);
      const source = param ?? member;
      if (
        source === undefined ||
        source.reassignable === true ||
        reached.has(`${source.id} ${identifier}`)
      ) {
        continue;
      }
      reached.add(`${source.id} ${identifier}`);
      builder.addEdge({
        type: 'REACHING_DEF',
        from: { by: 'id', label: param !== undefined ? 'PARAM' : 'MEMBER', key: source.id },
        to: callRef,
        properties: { variable: source.written ?? identifier },
      });
    }
  }

  function visitWithOutside(
    node: SyntaxNode,
    outerRegion: Region,
    innerRegion: Region,
    outside: readonly SyntaxNode[],
  ): void {
    for (const child of node.namedChildren) {
      if (isOutside(child, outside)) {
        visit(child, outerRegion);
      } else if (containsOutside(child, outside)) {
        if (child.type === 'ERROR') continue;
        visitWithOutside(child, outerRegion, innerRegion, outside);
      } else {
        visit(child, innerRegion);
      }
    }
  }

  /**
   * Visits in `region` what of `node` is not in `apart`: an inline function's key, less its parameters and
   * its body, or a parameter list less its decorators.
   */
  function visitAround(node: SyntaxNode, apart: readonly SyntaxNode[], region: Region): void {
    for (const token of adapter.unreadNames?.(node) ?? []) unread.add(token.startIndex);
    for (const child of node.namedChildren) {
      if (isOutside(child, apart)) continue;
      if (containsOutside(child, apart)) visitAround(child, apart, region);
      else visit(child, region);
    }
  }

  /** `around`, with the class's `this` when `node` is a part that runs with it. */
  function regionAt(node: SyntaxNode, around: Region): Region {
    if (around.thisParts?.keys.has(nodeKey(node)) !== true) return around;
    const { thisParts, ...rest } = around;
    return { ...rest, thisClass: thisParts.thisClass };
  }

  /** Emits the use `node` is, and notes the names in it that are read by nothing. */
  function readUse(node: SyntaxNode, region: Region): void {
    const use = adapter.readValue?.(node, unread);
    if (use !== undefined) emitUse(node, use, region);
    const typed = adapter.typeNames?.(node);
    if (typed !== undefined && typed.length > 0) emitTypes(typed, region, typeHolderOf(region));
    for (const token of adapter.unreadNames?.(node) ?? []) unread.add(token.startIndex);
  }

  /**
   * The uses at and below `part` of a decorator, but for those in a class written there or at and below a node
   * of `skipped`; its calls are not read.
   */
  function visitUses(part: SyntaxNode, region: Region, skipped?: ReadonlySet<string>): void {
    if (skipped?.has(nodeKey(part)) === true) return;
    const verdict = adapter.classifyExpression?.(part);
    const descend = verdict !== undefined && 'descend' in verdict ? verdict.descend : undefined;
    if (part.type === 'ERROR' || descend === 'stop') return;
    readUse(part, region);
    const scope = descend === 'transparent' ? adapter.functionScope?.(part) : undefined;
    const inside =
      scope === undefined ? region : { ...region, frames: [...region.frames, toInnerFrame(scope)] };
    for (const child of part.namedChildren) visitUses(child, inside, skipped);
  }

  /**
   * Loop 13 decision 622: walks the parameters of the function `node`, whose body's region is `region`,
   * before its body: each call of it evaluates their defaults and computed keys, so their calls are its
   * METHOD's. A name is read in the parameters' scope, never in the body's, and a PARAM reaches a call
   * here unless the list binds or writes its name again. `around` is the code the function stands in, which
   * runs the decorators, with a `this` that is no instance's: their uses alone are read, their calls a named
   * gap.
   */
  function visitParameters(
    node: SyntaxNode,
    region: Region,
    around: Pick<Region, 'frames' | 'shadow'>,
  ): void {
    const own = adapter.parametersOf?.(node);
    if (own === undefined) return;
    const { list, decorators, scope, nested } = own;
    const { shadow } = around;
    for (const decorator of decorators) {
      visitUses(decorator, { ...withoutThisClass(region), shadow, frames: around.frames });
    }
    // Every name bound here but by a PARAM alone: the list binds each PARAM's name once.
    const params = new Set(region.params.map((param) => param.name));
    const once = new Set(params);
    const bound = (adapter.localBindings?.(list) ?? []).filter((name) => !once.delete(name));
    const others = scope.bound.filter((name) => !params.has(name));
    const inList: Region = { ...region, shadow: anyOf(shadow, new Set([...bound, ...others])) };
    const framesWith = (names: FunctionScope): readonly ScopeFrame[] => [
      ...around.frames,
      { ...toFrame(names), owner: region.enclosing.id },
    ];
    const members = [...region.members];
    listRegions.set(region.enclosing.id, {
      list,
      region: { ...inList, members, frames: framesWith(nested) },
    });
    visitAround(list, decorators, { ...inList, frames: framesWith(scope) });
  }

  /** The region of the METHOD `id` around `node`: its parameters' for what stands in them, else its body's. */
  function regionAround(id: string, node: SyntaxNode): Region | undefined {
    const own = listRegions.get(id);
    const isIn =
      own !== undefined &&
      own.list.startIndex <= node.startIndex &&
      node.endIndex <= own.list.endIndex;
    return isIn ? own.region : methodRegions.get(id);
  }

  /**
   * Loop 13 decision 622: the parameter list of `node`, a function with no METHOD that stands in `around`, and
   * its region: it sees nothing the body binds either.
   */
  function parametersIn(
    node: SyntaxNode,
    around: Region,
    detachedFromClass: boolean,
  ): InList | undefined {
    const own = adapter.parametersOf?.(node);
    if (own === undefined) return undefined;
    const frames = [...dropClassBody(around.frames), toInnerFrame(own.scope)];
    const region = { ...around, ...(detachedFromClass ? { detachedFromClass } : {}), frames };
    return { list: own.list, region };
  }

  function visit(node: SyntaxNode, around: Region): void {
    if (node.type === 'ERROR') return;
    const region = regionAt(node, around);
    readUse(node, region);
    if (input.inline !== undefined) {
      const key = nodeKey(node);
      const body = inlineBodies.get(key);
      // A1 (decision 415): an inline METHOD's body is a region of its own, walked with the nested
      // ones from the region met here (a copy of its members: never a later MEMBER), and so are its
      // parameters (loop 13 decision 622).
      if (body !== undefined) {
        inlineOuter.set(key, { ...region, members: [...region.members] });
        const list = adapter.parametersOf?.(node)?.list;
        visitAround(node, list === undefined ? [body] : [list, body], region);
        return;
      }
    }
    const verdict = adapter.classifyExpression?.(node);
    if (verdict?.emits === 'IMPORT') {
      emitImport(node, verdict, region);
      if (verdict.walkInto !== undefined) {
        for (const child of verdict.walkInto) visit(child, region);
      }
      return;
    }
    if (verdict?.emits === 'CALL') {
      if (verdict.nameNode !== undefined) unread.add(verdict.nameNode.startIndex);
      emitCall(node, verdict, region);
      const given = verdict.args.map((arg) => arg.node);
      const next = verdict.walkInto ?? (verdict.kind === 'decorator' ? given : node.namedChildren);
      // `@o.tag` reads o, and the walk goes on in a decorator's arguments alone.
      if (next === given) visitUses(node, region, new Set(given.map(nodeKey)));
      for (const child of next) visit(child, region);
      return;
    }
    if (verdict?.descend === 'stop') {
      region.stopped?.push({ node, region });
      return;
    }
    if (verdict?.descend === 'into') {
      const own = adapter.functionScope?.(node);
      const inner =
        own === undefined ? region : { ...region, frames: [...region.frames, toInnerFrame(own)] };
      for (const child of verdict.walkInto) visit(child, inner);
      return;
    }
    // One of several declarators that is a METHOD (loop 13 decision 628): its calls are its own.
    if (verdict === undefined && nestedEnds.get(node.startIndex) === node.endIndex) return;
    const transparent = verdict?.descend === 'transparent';
    const rebind =
      transparent && adapter.rebindsThis?.(node) === true ? withoutThisClass(region) : region;
    const inside: Region =
      transparent && rebind.deferred !== true ? { ...rebind, deferred: true } : rebind;
    const scope = adapter.functionScope?.(node);
    const detachClass =
      transparent && region.lexicalContainer.label === 'TYPE_DECL' && !region.detachedFromClass;
    const own = transparent ? parametersIn(node, inside, detachClass) : undefined;
    if (detachClass) {
      const body = node.childForFieldName('body');
      const bodyRegion: Region = {
        ...inside,
        detachedFromClass: true,
        ...(scope !== undefined
          ? { frames: [...dropClassBody(inside.frames), toInnerFrame(scope)] }
          : {}),
      };
      for (const child of node.namedChildren) {
        const isBody = body !== null && sameNode(child, body);
        const isList = own !== undefined && sameNode(child, own.list);
        visit(child, isBody ? bodyRegion : isList ? own.region : inside);
      }
      return;
    }
    if (scope !== undefined) {
      const innerRegion: Region = {
        ...inside,
        frames: [...dropClassBody(inside.frames), toInnerFrame(scope)],
      };
      if (scope.outside.length === 0) {
        for (const child of node.namedChildren) {
          visit(child, own !== undefined && sameNode(child, own.list) ? own.region : innerRegion);
        }
      } else {
        visitWithOutside(node, inside, innerRegion, scope.outside);
      }
      return;
    }
    for (const child of node.namedChildren) visit(child, inside);
  }

  /** Whether a declaration's `part` is a decorator Pass B walks: a CALL, or one with calls in it. */
  function isWalkedDecorator(part: SyntaxNode): boolean {
    const verdict = adapter.classifyExpression?.(part);
    if (verdict?.emits === 'CALL') return verdict.kind === 'decorator';
    return part.type === 'decorator' && verdict?.emits === 'none' && verdict.descend === 'into';
  }

  /** The region of each statement of a class body that is in a function (decisions 350, 350d). */
  function classBodyRegions(
    outer: Region,
    typeDecl: string,
    node: SyntaxNode,
  ): (statement: SyntaxNode) => Region {
    const bindings = adapter.classScope?.(node)?.bindings ?? [];
    const own = input.definitionNames?.(node);
    const typeParams = own?.typeParams ?? [];
    const globals = own?.classGlobals ?? new Map<string, readonly SyntaxNode[]>();
    const before = boundBefore([
      ...bindings,
      ...[...globals].flatMap(([name, binders]) =>
        binders.map((binder) => ({ name, imported: false, node: binder })),
      ),
    ]);
    // A type parameter the class also binds still reads the parameter until the class has bound it.
    const allNames = new Set([...bindings.map((binding) => binding.name), ...globals.keys()]);
    for (const name of typeParams) allNames.delete(name);
    const scoped = inTypeScope({ ...outer, frames: dropClassBody(outer.frames) }, typeParams);
    const declaredGlobal = new Set(globals.keys());
    return (statement) => ({
      ...scoped,
      lexicalContainer: { label: 'TYPE_DECL', id: typeDecl },
      detachedFromClass: false,
      inClassBody: true,
      frames: [
        ...scoped.frames,
        {
          ...before(statement.startIndex),
          allNames,
          declaredGlobal,
          classBody: true,
          owner: typeDecl,
        },
      ],
    });
  }

  /**
   * A definition's `definitionParts`. A generic one's are evaluated in its type parameters' scope,
   * but for its defaults (decision 350d).
   */
  function walkParts(node: SyntaxNode, region: Region): void {
    const parts = adapter.definitionParts?.(node) ?? [];
    const own = input.definitionNames?.(node);
    const inner = inTypeScope(region, own?.typeParams ?? []);
    const outside = own?.outside ?? [];
    for (const part of parts) {
      if (inner !== region && containsOutside(part, outside)) {
        visitWithOutside(part, region, inner, outside);
      } else {
        visit(part, inner);
      }
    }
  }

  /** The type parameter names of the classes around a def met in a class body, by its `nodeKey`. */
  const enclosingTypes = new Map<string, ReadonlySet<string>>();

  /**
   * What running a def or class statement in a function evaluates, in `region`: its decorators, its
   * `definitionParts`, then, for a class, its body statement by statement (decision 350).
   */
  function walkDefinition(node: SyntaxNode, region: Region): void {
    if (region.typeBound !== undefined) enclosingTypes.set(nodeKey(node), region.typeBound);
    const decorated = node.type === 'decorated_definition';
    if (decorated) {
      for (const child of node.namedChildren) {
        if (child.type === 'decorator' && isWalkedDecorator(child)) visit(child, region);
      }
    }
    walkParts(node, region);
    const definition = decorated ? node.childForFieldName('definition') : node;
    if (definition?.type !== 'class_definition') return;
    const typeDecl = input.nestedTypes?.get(nodeKey(node));
    if (typeDecl === undefined) return;
    const regionOf = classBodyRegions(region, typeDecl, node);
    for (const statement of definition.childForFieldName('body')?.namedChildren ?? []) {
      visit(statement, regionOf(statement));
    }
  }

  /** A function body's walk, then the definitions it stopped at (only with `definitionParts`). */
  function walkBody(body: SyntaxNode, region: Region): void {
    if (adapter.definitionParts === undefined) {
      visit(body, region);
      return;
    }
    const stopped: Stopped[] = [];
    visit(body, { ...region, stopped });
    // By index: a class body's walk appends the definitions it stops at.
    for (let i = 0; i < stopped.length; i += 1) {
      const next = stopped[i];
      if (next !== undefined) walkDefinition(next.node, next.region);
    }
  }

  /** Writes one walked METHOD's statement tier with `hook` (top-level or nested, decision 396). */
  function writeTier(
    node: SyntaxNode,
    declared: Declared,
    body: SyntaxNode,
    hook: StatementHook,
  ): boolean {
    const { id, repeat } = declared;
    const parameters = adapter.parametersOf?.(node)?.list;
    const method = {
      id,
      scope: declared.scope,
      range: nodeRange(node),
      ...(repeat !== undefined ? { ordinal: repeat } : {}),
    };
    return emitMethodTier(
      {
        path,
        revision_id,
        method,
        definition: node,
        body,
        ...(parameters === undefined ? {} : { parameters }),
        methodBodies,
        params: declared.params,
        ids,
        ordinals,
      },
      hook,
      builder,
    );
  }

  /**
   * Writes a METHOD region's held sparse edges after its tier (L4b.2; nested regions too, decision
   * 404): a PARAM edge is dropped when the tier was written (its statement-level REACHING_DEF replaces
   * it) unless it is `kept`; every other edge is written.
   */
  function writeHeld(held: readonly HeldEdge[], tierWritten: boolean): void {
    for (const edge of held) {
      if (edge.label === 'PARAM' && tierWritten && edge.kept !== true) continue;
      builder.addEdge({
        type: 'REACHING_DEF',
        from: { by: 'id', label: edge.label, key: edge.id },
        to: edge.to,
        properties: { variable: edge.variable },
      });
    }
  }

  const members: Binding[] = [];
  /** Each declared container child with `definitionParts`, walked after the main loop. */
  const headers: Stopped[] = [];
  const methodRegions = new Map<string, Region>();
  /** The region of each METHOD's parameter list, for the METHODs declared in it. */
  const listRegions = new Map<string, InList>();
  /** A1 (decision 415): each inline METHOD's body, and the region it was met in, by `nodeKey`. */
  const inlineBodies = new Map<string, SyntaxNode>();
  /** Where each other METHOD that `nestedDeclarations` found ends, by its start. */
  const nestedEnds = new Map<number, number>();
  /** The `bodyKey` of each nested METHOD's body: its code is in its own complexity (sprint 14A). */
  const methodBodies = new Set<string>();
  for (const { node, declared } of input.nested ?? []) {
    if (declared.info.declares === 'METHOD' && declared.info.body !== undefined) {
      methodBodies.add(bodyKey(declared.info.body));
    }
    const key = nodeKey(node);
    const isInline = input.inline?.has(key) === true;
    if (isInline && declared.info.declares === 'METHOD') {
      const { body } = declared.info;
      if (body !== undefined) inlineBodies.set(key, body);
    }
    const isFound = adapter.nestedDeclarations !== undefined && !isInline;
    if (isFound) nestedEnds.set(node.startIndex, node.endIndex);
  }
  const inlineOuter = new Map<string, Region>();
  const shadowOf = (root: SyntaxNode | undefined): ReadonlySet<string> =>
    new Set(root === undefined ? [] : (adapter.localBindings?.(root) ?? []));
  const inRoot = (
    root: SyntaxNode | undefined,
    container: ContainerKind,
    containerId: string,
    cutoff: SyntaxNode,
  ): Region => ({
    ...(container === 'TYPE_DECL'
      ? {
          typeBound: new Set(classes.get(containerId)?.typeParams),
        }
      : {}),
    scope: [MODULE_SCOPE],
    enclosing: { label: 'MODULE', id: moduleId },
    lexicalContainer: { label: container, id: containerId },
    params: [],
    members,
    shadow: shadowOf(root),
    frames: classChildFrames(container, containerId, cutoff),
    ...(input.names !== undefined ? { scoped: true } : {}),
  });

  /** The class whose `this` a field initializer or a static block of `containerId` runs with (496b). */
  const thisClassOf = (
    { node, container, containerId }: Pick<ContainerChild, 'node' | 'container' | 'containerId'>,
    isStatic: boolean,
  ): Pick<Region, 'thisClass' | 'thisHome'> => {
    if (adapter.rebindsThis === undefined || container !== 'TYPE_DECL') return {};
    if (!classMembers.has(containerId) || adapter.declaresThisParam?.(node) === true) return {};
    const thisClass = { typeDecl: containerId, static: isStatic };
    return { thisClass, thisHome: { start: node.startIndex, thisClass } };
  };
  for (const child of children) {
    const { node, container, containerId, declared } = child;
    if (declared === undefined) {
      const own = container === 'TYPE_DECL' ? adapter.thisPartsOf?.(node) : undefined;
      const { thisClass, thisHome } = thisClassOf(child, own?.isStatic === true);
      visit(node, {
        ...inRoot(node, container, containerId, node),
        ...(own !== undefined && thisClass !== undefined
          ? {
              thisParts: { keys: new Set(own.parts.map(nodeKey)), thisClass },
              ...(thisHome && { thisHome }),
            }
          : {}),
      });
      continue;
    }
    const { info } = declared;
    const decoratorNodes =
      info.declares === 'TYPE_DECL' && info.decorators !== undefined
        ? info.decorators
        : node.namedChildren;
    for (const part of decoratorNodes) {
      if (isWalkedDecorator(part)) visit(part, inRoot(undefined, container, containerId, node));
    }
    if ((adapter.definitionParts?.(node).length ?? 0) > 0) {
      const region = inRoot(undefined, container, containerId, node);
      headers.push({ node, region: { ...region, members: [...members] } });
    }
    if (info.declares === 'METHOD') {
      // A signature's annotations are bound where the def stands, and are its METHOD's (2026-12-22).
      const typed = adapter.signatureTypes?.(node) ?? [];
      if (typed.length > 0) {
        emitTypes(typed, inRoot(undefined, container, containerId, node), {
          label: 'METHOD',
          id: declared.id,
        });
      }
    }
    if (info.declares === 'MEMBER') {
      // Its annotation (`x: T`), the field's class's or the module's (2026-12-22); only its value is walked.
      const typed = [node, ...node.namedChildren].flatMap((n) => adapter.typeNames?.(n) ?? []);
      if (typed.length > 0) {
        emitTypes(
          typed,
          inRoot(undefined, container, containerId, node),
          container === 'TYPE_DECL'
            ? { label: 'TYPE_DECL', id: containerId }
            : { label: 'MODULE', id: input.moduleId },
        );
      }
      if (info.value !== undefined) {
        visit(info.value, {
          ...inRoot(info.value, container, containerId, node),
          ...thisClassOf(child, info.static === true),
        });
      }
      if (container === 'MODULE') {
        members.push(memberBinding(info, declared.id));
      }
      continue;
    }
    if (info.declares === 'TYPE_DECL') {
      const opened = adapter.classScope?.(node);
      if (opened !== undefined) {
        const outer = container === 'TYPE_DECL' ? classes.get(containerId) : undefined;
        const typeParams = [...(outer?.typeParams ?? []), ...opened.typeParams];
        const typeParamFrames = [...(outer?.typeParamFrames ?? [])];
        if (opened.typeParams.length > 0) {
          typeParamFrames.push({
            bound: new Set(opened.typeParams),
            imported: new Set<string>(),
          });
        }
        classes.set(declared.id, {
          before: boundBefore(opened.bindings),
          typeParamFrames,
          typeParams,
        });
      }
      const baseScope = container === 'TYPE_DECL' ? containerId : MODULE_SCOPE;
      for (const [k, base] of (info.bases ?? []).entries()) {
        // Its `base` site is the whole of what the class statement asks of it.
        unread.add(base.nameNode.startIndex);
        const carrier =
          base.builtin === undefined
            ? undefined
            : carrierOf(base.nameNode, base.nameParts[0] ?? '');
        builder.addRefSite({
          id: `${declared.id}#base${String(k)}`,
          nodeId: declared.id,
          filePath: path,
          kind: 'base',
          scope: baseScope,
          position: position(base.nameNode),
          nameParts: base.nameParts,
          ...(dottedBound !== undefined &&
          base.nameParts.length >= 2 &&
          dottedBound(base.nameNode, base.nameParts[0] ?? '')
            ? { boundLocally: true }
            : {}),
          ...(carrier !== undefined ? { builtin: carrier } : {}),
        });
        if (base.builtin !== undefined && carrier !== undefined) {
          builder.addSymbol({
            fqn: makeSymbolFqn({ form: 'external', ...base.builtin }),
            origin: 'builtin',
            language: adapter.language,
            properties: {
              kind: 'class',
              scheme: base.builtin.scheme,
              package: base.builtin.package,
            },
          });
        }
      }
    }
    if (info.declares === 'METHOD' && info.body !== undefined) {
      const scope = adapter.functionScope?.(node);
      const around = typeParamFramesOf(container, containerId);
      const frames = [...around];
      if (scope !== undefined) frames.push({ ...toFrame(scope), owner: declared.id });
      const names = input.names?.(node);
      const held: HeldEdge[] = [];
      const isMember = /^(?:method|getter|setter|constructor)$/.test(info.kind);
      const methodRegion: Region = {
        scope: declared.scope,
        enclosing: { label: 'METHOD', id: declared.id },
        lexicalContainer: { label: 'METHOD', id: declared.id },
        deferred: true,
        params: declared.params,
        members,
        shadow: new Set([...shadowOf(info.body), ...(info.bindsOutsideBody ?? [])]),
        frames,
        ...(names !== undefined ? { function: { names, held } } : {}),
        ...(isMember ? thisClassOf(child, info.static === true) : {}),
      };
      if (input.nested !== undefined) {
        methodRegions.set(declared.id, { ...methodRegion, members: [...members] });
      }
      visitParameters(node, methodRegion, { frames: around, shadow: new Set() });
      walkBody(info.body, methodRegion);
      const tierWritten =
        statements !== undefined && writeTier(node, declared, info.body, statements);
      writeHeld(held, tierWritten);
    }
  }

  for (const { node, region } of headers) walkParts(node, region);

  /**
   * REAL (BMO-177, sprint N1; controller decisions 339 and 339b; its tier: BMO-228, sprint 9N1,
   * decision 396; Python nested tiers: BMO-202, sprint 9N3, decision 402): walks each `input.nested`
   * METHOD's body, in order, as a region of its own, by the rules any METHOD body follows (`visit`),
   * after every other region of the file, each followed by the definitions it stopped at (decision
   * 350). The region of entry `{ node, declared, outerId }`, with `outer` the region the METHOD
   * `outerId`'s body was walked in, or its parameters when the entry stands in them (loop 13 decision
   * 622; an earlier entry's included; an entry whose `outer` is unknown,
   * or whose info is not a METHOD with a body, is skipped; an inline METHOD's is the region it was met in,
   * or `outerId`'s for one that a field of a class in a function holds, which no region meets):
   * - scope `declared.scope`; enclosing and lexicalContainer the METHOD `declared.id`; params
   *   `declared.params`; so its CALLs are `CALL:<scope>:<n>` IN_SCOPE to it, its ref sites' scope its
   *   id, and the shared `ordinals` continue a scope another METHOD shares (a repeat ordinal, I7);
   * - members: the module MEMBERs declared before `outer`'s METHOD (a copy taken when that region was
   *   built; never a later MEMBER);
   * - shadow: `adapter.localBindings` of its body, plus `info.bindsOutsideBody`, plus every name
   *   `outer.shadow`, `outer.params` and `outer.frames` (bound or imported) hold other than its own
   *   PARAM names: so, without a names hook (TypeScript), REACHING_DEF reaches from its own PARAMs
   *   (unless its body rebinds them) and the module MEMBERs, never from a binding of an enclosing
   *   function (decision 339b Q2);
   * - frames: `outer.frames`, then its own `adapter.functionScope(node)` frame when defined, so a name
   *   the enclosing function binds is `boundLocally` (a method of a class in a function has that
   *   function as `outer`, so no class frame);
   * - thisClass: `outer.thisClass` when `adapter.rebindsThis?.(node)` is not true (a const arrow does
   *   not rebind `this`; a function, generator or method does) and `thisRebound` is not true (no inline
   *   function between the enclosing METHOD and this declaration rebinds `this`: a function expression,
   *   generator function expression or object-literal method does, an arrow does not; controller
   *   decision 399, BMO-181), else none;
   * - function: with `input.names` (Python; controller decision 404), its FunctionNames and a held
   *   list, so its sparse REACHING_DEF follows a top-level METHOD's rule (L4b.2: a name the function
   *   binds in any form, an import or a for target included, is a local and never reads a module
   *   MEMBER; a name a frame binds, the enclosing functions' included, never does either) and its held
   *   edges are written after its tier by `writeHeld`; never `scoped`;
   * - with `adapter.tiersNestedBodies` and a statement reader, its statement tier is written right
   *   after its walk by the top-level rules (controller decisions 396 and 402, amending 326), so its
   *   tier ids follow every earlier id and a shared scope continues its count, and its held PARAM
   *   edges are dropped (the tier's statement-level REACHING_DEF replaces them); without a tier they
   *   are written.
   */
  function walkNestedRegions(): void {
    if (input.nested === undefined) return;
    for (const { node, declared, outerId, thisRebound } of input.nested) {
      const { info } = declared;
      // A1 (decision 415): an inline METHOD's outer region is the one it was met in (a MODULE's
      // included), which holds the frames of the inline functions between.
      const met =
        info.declares === 'METHOD' && info.inline === true
          ? inlineOuter.get(nodeKey(node))
          : undefined;
      const outer = met ?? regionAround(outerId, node);
      if (outer === undefined || info.declares !== 'METHOD' || info.body === undefined) continue;
      emitTypes(adapter.signatureTypes?.(node) ?? [], outer, { label: 'METHOD', id: declared.id });
      const ownParams = new Set(declared.params.map((param) => param.name));
      // Type parameters of the classes between `outer` and this def, and its own.
      const classTypes = [...(enclosingTypes.get(nodeKey(node)) ?? [])];
      const typeParams = [...classTypes, ...(input.definitionNames?.(node)?.typeParams ?? [])];
      const inOuter = anyOf(
        new Set(typeParams),
        outer.shadow,
        { has: (name) => outer.params.some((param) => param.name === name) },
        { has: (name) => outer.frames.some((frame) => bindsName(frame, name)) },
      );
      const outside: Names = { has: (name) => !ownParams.has(name) && inOuter.has(name) };
      const shadow = anyOf(shadowOf(info.body), new Set(info.bindsOutsideBody), outside);
      const scope = adapter.functionScope?.(node);
      const around = inTypeScope(outer, classTypes).frames;
      const names = input.names?.(node);
      const held: HeldEdge[] = [];
      const region: Region = {
        scope: declared.scope,
        enclosing: { label: 'METHOD', id: declared.id },
        lexicalContainer: { label: 'METHOD', id: declared.id },
        deferred: true,
        params: declared.params,
        members: outer.members,
        shadow,
        frames:
          scope !== undefined ? [...around, { ...toFrame(scope), owner: declared.id }] : around,
        ...(names !== undefined ? { function: { names, held } } : {}),
        ...(outer.thisClass !== undefined &&
        thisRebound !== true &&
        adapter.rebindsThis?.(node) !== true
          ? { thisClass: outer.thisClass }
          : {}),
        ...(outer.thisHome !== undefined ? { thisHome: outer.thisHome } : {}),
      };
      methodRegions.set(declared.id, region);
      visitParameters(node, region, { frames: around, shadow: outside });
      walkBody(info.body, region);
      const tierWritten =
        statements !== undefined &&
        adapter.tiersNestedBodies === true &&
        writeTier(node, declared, info.body, statements);
      writeHeld(held, tierWritten);
    }
  }
  walkNestedRegions();

  return reexports;
}
