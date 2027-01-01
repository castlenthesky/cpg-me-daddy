// The walker (U6a.2-2, U6a.2-3): the MODULE tier and Pass A, the declarations. Adapted from archive
// f18ee71:packages/engine/src/extract/walk.ts (extractDeclarations, walkContainer, emitTypeDecl,
// emitMethod, emitMember, defineSymbol): ids come from `makeNodeId` with the `$root` frame and no
// module frame in children's scopes (decision 92), fqns from `makeSymbolFqn` (decisions 90, 91), and
// resolveCallee is gone (U6a.2 acceptance). Pass B's calls and imports are pass-b.ts (U6a.2-4a, BMO-134).

import {
  makeNodeId,
  makeSymbolFqn,
  MODULE_SCOPE,
  type SourceRange,
  type SymbolDescriptor,
} from '@cpg/model';
import type { ElementBuilder } from './builder';
import { nodeKey } from './cfg/emit';
import type { DefinitionNamesHook, FunctionNamesHook, StatementHook } from './cfg/types';
import type {
  ContainerKind,
  ExtractOutcome,
  ExtractRequest,
  HeldMethod,
  ImportFallback,
  LanguageAdapter,
  MemberInfo,
  MethodInfo,
  SyntaxNode,
  ThisAliases,
  TypeDeclInfo,
  TypeDeclKind,
} from './contract';
import type { ReExport } from './digest';
import {
  type Binding,
  type ContainerChild,
  type Declared,
  isImportFallback,
  walkCalls,
  type NestedMethod,
} from './pass-b';

/** The truncation report of an `ExtractOutcome` of kind `truncated`. */
type Truncation = Extract<ExtractOutcome, { kind: 'truncated' }>['truncation'];

export interface WalkResult {
  /** AST nodes the walker visited, the root included. */
  readonly astNodesVisited: number;
  /** Module-level exported import bindings for `interfaceHash`; empty when Pass B did not run. */
  readonly reexports: readonly ReExport[];
  /** Present iff a budget limit stopped the walk (I17). */
  readonly truncation?: Truncation;
}

type TypeSymbolKind = 'class' | 'interface' | 'type_alias' | 'enum';
type SymbolKind = TypeSymbolKind | 'method' | 'function' | 'variable';

/** Maps a TYPE_DECL kind to its SYMBOL kind: interface, type_alias and enum keep theirs, others are class. */
function typeSymbolKind(kind: TypeDeclKind): TypeSymbolKind {
  if (kind === 'interface' || kind === 'type_alias' || kind === 'enum') return kind;
  return 'class';
}

interface ContainerContext {
  readonly containerKind: ContainerKind;
  readonly containerType?: TypeDeclKind;
  readonly parentId: string;
  readonly scope: readonly string[];
  readonly descriptors: readonly SymbolDescriptor[];
  readonly depth: number;
  /** A class body in a function: the id of the METHOD whose body holds the class. */
  readonly inFunction?: string;
  /**
   * A2b (controller decision 417): the scope of the METHOD whose body this is, when `scope` is not it
   * (T' keeps an inline METHOD's body on its container's scope); a returned function (`$return`) is
   * anchored here, so T' never flattens it.
   */
  readonly ownScope?: readonly string[];
}

/** A METHOD body, or a class body inside one: what it declares is function-local. */
const inFunctionBody = (ctx: ContainerContext): boolean =>
  ctx.containerKind === 'METHOD' || ctx.inFunction !== undefined;

function nodeRange(node: SyntaxNode): SourceRange {
  return {
    startRow: node.startPosition.row,
    startColumn: node.startPosition.column,
    endRow: node.endPosition.row,
    endColumn: node.endPosition.column,
  };
}

function appendScope(parent: readonly string[], name: string): readonly [string, ...string[]] {
  const [first, ...rest] = parent;
  return first === undefined ? [name] : [first, ...rest, name];
}

function unknownScope(containerScope: readonly string[]): readonly [string, ...string[]] {
  const [first, ...rest] = containerScope;
  return first === undefined ? [MODULE_SCOPE] : [first, ...rest];
}

/** The container that the METHOD `info` of `ctx`, emitted as `declared`, is of what stands in it. */
function insideOf(
  declared: Declared,
  info: MethodInfo,
  ctx: ContainerContext,
  depth: number,
  anchor: readonly string[] = [],
): ContainerContext {
  return {
    containerKind: 'METHOD',
    parentId: declared.id,
    scope: declared.scope,
    descriptors: [
      ...ctx.descriptors,
      ...anchor.map((name): SymbolDescriptor => ({ kind: 'term', name })),
      { kind: 'method', name: info.segment ?? info.name },
    ],
    depth,
  };
}

/**
 * Walks `request.root` (already checked: its type is `adapter.moduleRootType` or `'ERROR'`, the
 * budget is valid) into `builder`. Every node is `file` the path, the request's revision_id, tier
 * `structural`.
 *
 * 1. The MODULE: id `makeNodeId({ form: 'scoped', path, kind: 'MODULE', scope: ['$root'] })`, no
 *    nameRange, properties `{ name: adapter.moduleName(path), status: 'ready' }`. Its range is the whole
 *    file: from row 0, column 0 (tree-sitter starts the root after leading blank lines) to the root's
 *    endPosition (ladder README: a two-line file ends at `3:0`, an empty file is `1:0-1:0`). Then its
 *    SYMBOL `` `path`/ `` (origin `local`, language `adapter.language`, properties `{ kind: 'module' }`)
 *    and the DEFINES edge from the MODULE (by id) to it (by fqn). Every edge has properties `{}`.
 *    When `root.type === 'ERROR'` (decision 116): emit one UNKNOWN for the root (id `UNKNOWN:$root:0`,
 *    range the root's own, properties `{ reason: 'syntax-error', status: 'ready' }`, no edge, no
 *    SYMBOL), do not walk any container or call Pass B, and return `{ astNodesVisited: 1 }` (never
 *    truncated).
 * 2. Pass A over containers: the MODULE's children are `root.namedChildren`, a TYPE_DECL's are
 *    `info.body.namedChildren`. In order, each child is visited, then:
 *    - type `ERROR` (tree-sitter's, any grammar): one UNKNOWN, never classified or descended (decision
 *      95). Id `UNKNOWN:<s>:<n>` with s = `$root` in the MODULE or the TYPE_DECL's scope, and n = the
 *      count of earlier UNKNOWNs with that same scope in this file (every UNKNOWN below counts too).
 *      Range: the ERROR's. Properties `{ reason: 'syntax-error', status: 'ready' }`. No edge, no SYMBOL.
 *    - else `adapter.classify(child, 'MODULE' | 'TYPE_DECL', containerType)`, `containerType` the
 *      container TYPE_DECL's `kind` in a TYPE_DECL and undefined in the MODULE (controller decision
 *      211); when `undefined`,
 *      `adapter.compoundChildren?.(child)` is checked: if it returns an array (stop-list 196), emit
 *      nothing, do not pass the compound statement to Pass B, and walk those children as children of
 *      the same container (same kind, parent, scope, descriptors), one level deeper; else
 *      `adapter.nameFrame?.(child, kind)` is (loop 13 decision 630): if it answers, emit nothing, do not
 *      pass the child to Pass B, and walk its `children` as children of the same container, one level
 *      deeper, their scope and descriptors the container's plus the frame's; otherwise emit nothing and
 *      pass the child to Pass B.
 *    A syntax error an adapter reports for a declaration (a TYPE_DECL's `headerErrors`, decisions 117
 *    and 215; a METHOD's or MEMBER's `syntaxErrors`, controller decision 215) is one UNKNOWN of that
 *    same form over its own range, whatever its type (an ERROR or a MISSING node): never classified,
 *    descended or passed to Pass B.
 *    A declaration's scope is its container's scope (`[]` in the MODULE) plus its name, or its `segment`
 *    when it has one, which its own descriptor takes too (loop 13 decision 630), and its range
 *    is the classified child's (a whole `decorated_definition`, decision 107). It gets a DECLARES edge
 *    from its container, a SYMBOL whose descriptors are its container's plus its own (TYPE_DECL `type`,
 *    METHOD `method`, MEMBER `term`), and a DEFINES edge to it:
 *    - TYPE_DECL: properties `{ name, kind, exported, status: 'ready', structural, base_names,
 *      bases_complete, docstring_head? }`, where `base_names` has one entry per base ref site Pass B
 *      emits (`info.bases`' nameParts joined with '.'; `[]` for a TYPE_DECL in a METHOD body, where
 *      Pass B reads no base) and `bases_complete` is `info.basesComplete ?? true`, and false too
 *      when a METHOD-body class has an `info.bases` entry (decisions 270 Q4 and 272),
 *      and nameRange = `info.nameNode`'s range when given (decision 193); SYMBOL kind `interface`,
 *      `type_alias` or `enum` for a TYPE_DECL of that kind and `class` for any other (controller
 *      decision 211); when a TYPE_DECL of this file already minted that SYMBOL (one name declared
 *      twice: interface merging, a class and an interface), it keeps the first one's kind (I7: one
 *      fqn, one SYMBOL). Then each `info.headerErrors` entry, in order, is one UNKNOWN in the
 *      TYPE_DECL's own scope (also when it has no body), then each `info.headerMethods` entry is a METHOD
 *      in it with its `parameterProperties` as MEMBERs after it, and then its body is walked as a container.
 *    - METHOD: properties `{ name, kind, signature, params_count: paramsCount ?? params.length,
 *      exported, async, status: 'ready', docstring_head? }` (BMO-247: a destructuring pattern counts
 *      with no PARAM), and nameRange = `info.nameNode`'s range when given (decision 113); SYMBOL kind
 *      `method` in a TYPE_DECL, `function` in the MODULE or a METHOD. Then one PARAM per param in
 *      order: id `PARAM:<method scope>.<name>`, range the param node's, properties
 *      `{ name, ordinal: param.ordinal, type_text?, default? }` (the ordinal is the param's own and can
 *      skip a number, decision 114), a HAS_PARAM edge from the METHOD, no SYMBOL (decision 91). When
 *      declared in a MODULE or TYPE_DECL, each `info.syntaxErrors` entry, in order, is then one UNKNOWN
 *      in its container's scope (`$root` in the MODULE, the TYPE_DECL's scope; controller decision
 *      215), and its body (`info.body.namedChildren`) is then scanned in source order for nested
 *      declarations (controller decision 193 (4), amending decision 92): an `ERROR` child is skipped
 *      unasked (no UNKNOWN); any other child is classified with container `'METHOD'`.
 *      A TYPE_DECL or METHOD answer is emitted with container `'METHOD'` (`exported` always false; no
 *      nested TYPE_DECL header ERRORs); a MEMBER is skipped; an `undefined` answer is descended through
 *      `adapter.compoundChildren?.(child)` at the same depth when it returns an array, and otherwise
 *      skipped. Nothing inside a nested declaration is walked, unless `adapter.walksNestedBodies` is
 *      `'every-depth'` (controller decision 350): then a nested METHOD's body is scanned the same way,
 *      and so is a nested TYPE_DECL's (container `'TYPE_DECL'`, its `kind`), at any depth; everything
 *      declared there is function-local by the same rules (`exported` false, no base names, never a
 *      container child of Pass B). With `adapter.nestedDeclarations` and `walksNestedBodies === true`
 *      (controller decision 399, BMO-181, TypeScript and TSX), that scan also queues a second phase,
 *      run after `walkContainer` returns: each child it does not declare directly (an `undefined`
 *      classification with no `compoundChildren`, or a MEMBER) declares what `nestedDeclarations` finds
 *      under it; each directly declared nested METHOD with a body declares what its body holds; each
 *      directly declared local class declares its methods. A job's finds are declared depth-first in
 *      source order (a found METHOD's body right after it, a found class's methods right after it).
 *      Blocks and inline functions are transparent: the scope and descriptors stay the enclosing METHOD's, so a function
 *      in a callback or block of `outer` is `METHOD:outer.cb`. A class member's context is the class's
 *      TYPE_DECL (scope `outer.Local`, descriptor `type`); it is DECLARED by that TYPE_DECL, and its
 *      enclosing METHOD is the function holding the class. Only a class body is read for METHODs
 *      (`classify(member, 'TYPE_DECL', 'class')`, ERROR members skipped); an interface, type alias or
 *      enum is a TYPE_DECL and nothing inside it is declared. `exported` is always false. A found
 *      METHOD with a body is appended to `nested` after every METHOD today's rules push, with
 *      `thisRebound` when the find or an enclosing find says an inline function on the way rebinds
 *      `this`. A repeated id takes the next ordinal and DEFINES the same SYMBOL (I7), so no id today's
 *      rules minted moves, even when the new declaration comes first in the source.
 *      The second phase also declares what a METHOD that stands in another declaration's node holds (an
 *      accessor, a primary constructor), in its `info.initializer`, then in its `info.body`, and what the
 *      `info.initializer` of any other METHOD of a container holds (loop 13 decision 630, C#).
 *    - MEMBER: properties `{ name, type_text?, exported?, visibility?, all_names?, all_exact?,
 *      annotation_only? }` (exported: only
 *      when `info.exported` is set, controller decision 211(a); all_names: a literal
 *      module-level `__all__`'s names, decision 134; all_exact and annotation_only: true when
 *      `info.allExact` and `info.annotationOnly` are, after `adapter.memberFacts`, asked once per file,
 *      has answered for the MEMBER, decision 347f), and nameRange = `info.nameNode`'s range when
 *      given (decision 193); SYMBOL kind `variable`. Its value is not walked (Pass B); the functions in
 *      it are METHODs of the TYPE_DECL, unless that is an enum (decision 417; loop 13 decision 630). When
 *      `info.moreNames` is present (decision 137), one more MEMBER per entry right after it, in order,
 *      each the MEMBER of `{ declares: 'MEMBER', name: entry, nameNode?, typeText?, exported?,
 *      visibility? }` (entry k of
 *      `info.moreNameNodes` when given, decision 193; the first's typeText and access; no value, no allNames)
 *      with the same range, each its own Pass B input after the first's, so Pass B walks the
 *      initializer once. Each `info.accessors` entry is then a METHOD of the same container (loop 13
 *      decision 630). Then, in a MODULE or TYPE_DECL, each `info.syntaxErrors` entry, in order, is
 *      one UNKNOWN in its container's scope (controller decision 215).
 *    A property marked `?` is present only when its info field is. A TYPE_DECL's or METHOD's
 *    `exported`, and a MEMBER's when `info.exported` is set, is `info.exported`, or true when its
 *    container is the MODULE and its name is one of
 *    `adapter.exportedNames(root)` (asked once per file before the walk, never for an ERROR root;
 *    controller decision 201), and always false in a METHOD body. Each TYPE_DECL, METHOD and MEMBER
 *    (each MEMBER of `moreNames` too) also gets `import_fallback: true`, last, when an entry of
 *    `adapter.importFallbacks(root)` (asked once per file, never for an ERROR root; controller
 *    decision 166) has the classified child as its `statement` (same type, startIndex and endIndex)
 *    and the declaration's name among its `names`; absent otherwise.
 *    Duplicates (a redefinition, a property's getter and setter): a TYPE_DECL, METHOD, MEMBER or PARAM
 *    whose ordinal-free id was already minted in this file takes ordinal k for its k-th repeat
 *    (`METHOD:C.label:1`), so I7 holds; it DEFINES the same SYMBOL, emitted once. Its descendants
 *    follow the same rule.
 * 3. Order (I3): nodes in source pre-order (the MODULE; each declaration, then its PARAMs, then its
 *    body's — for a METHOD, its nested declarations, each followed by its PARAMs, right after the
 *    METHOD's own PARAMs and before the next container child). Controller decision 399 (BMO-181) amends
 *    that only for the second phase's nodes: they follow every node today's rules emit, and within the
 *    phase a find's body or methods follow it immediately (depth-first, source order). A new
 *    declaration whose id repeats one already minted takes the higher ordinal. After a declaration's
 *    node: its DECLARES
 *    edge, its SYMBOL and DEFINES edge, then each PARAM node and its HAS_PARAM edge, then the
 *    UNKNOWNs of its reported syntax errors (a METHOD's before its nested declarations, a MEMBER's
 *    after the statement's last MEMBER, a TYPE_DECL's before its body's children), all before
 *    anything of the next one. A declaration in a METHOD body gives no UNKNOWN.
 *
 * Budget (no hidden default, I17): the root is depth 0 and always visited; a container's child is one
 * deeper than the container (a top-level child 1, a top-level class's member 2), a compound
 * statement's children in a MODULE or TYPE_DECL are one deeper than the compound statement itself and
 * each counted as visited (stop-list 196), and each nested declaration in a METHOD body (or, at every
 * depth, in a nested body) is one visited child at its METHOD's (or class's) depth plus one (compound statements between add no depth and are not counted;
 * the body's other statements are never counted; decision 193 (4)). A declaration the second phase
 * emits (controller decision 399, BMO-181) is one visited child at its container's depth plus one; a
 * block or inline function between adds no depth and is not counted. Before visiting a child, the walk
 * stops if its depth exceeds `maxDepth` (limit `maxDepth`) or if visiting it would make
 * `astNodesVisited` exceed `maxNodes` (limit `maxNodes`), checked in that order. Only container
 * children (including a MODULE or TYPE_DECL compound statement's children, and a METHOD's nested
 * declarations) and reported syntax errors count as visited (never a parameter or a body itself): each
 * syntax error a declaration reports (a TYPE_DECL's header errors, a METHOD's or MEMBER's
 * `syntaxErrors`) is one visited child one deeper than its declaration, checked before its UNKNOWN. The
 * truncation names the limit, its value, and the child's type and 0-based range; the whole walk stops
 * there and what was built stays.
 *
 * 4. Pass B (pass-b.ts walkCalls) runs only when Pass A completed the file (I21), over every MODULE or
 *    TYPE_DECL container child Pass A visited except an ERROR and a compound statement (never a
 *    reported syntax error; nested declarations in a METHOD body are not container children, decision
 *    193 (4); with `adapter.walksNestedBodies`, controller decisions 339 and 339b, each nested METHOD
 *    with a body `scanMethodBody` emits is handed over apart as `PassBInput.nested`, one
 *    `{ node, declared, outerId, thisRebound? }` (its container child, what Pass A declared, the id of
 *    the nearest METHOD whose body holds it, and `thisRebound` when an inline function between rebinds
 *    `this`; controller decision 399, BMO-181) per METHOD in emission order, the second phase's entries
 *    after every other, absent when none; the nested TYPE_DECLs'
 *    ids as `PassBInput.nestedTypes`, absent when none), in pre-order, each with
 *    what Pass A declared for it (a METHOD's `repeat`: the ordinal its id carries, absent for the
 *    first) and the file's `importFallbacks` answer (`[]` when the adapter has none); it emits CALLs
 *    and IMPORTs (with their edges and ref sites), and with `statements` each walked METHOD's
 *    statement tier, `names` (the grammar's FunctionNames reader) for Pass B's sparse REACHING_DEF rule,
 *    `definitionNames` (its DefinitionNames reader) for type parameters and a class body's `global`,
 *    and returns the module-level exported import bindings for `interfaceHash`.
 */
export function walkFile(
  request: ExtractRequest,
  adapter: LanguageAdapter,
  builder: ElementBuilder,
  statements?: StatementHook,
  names?: FunctionNamesHook,
  definitionNames?: DefinitionNamesHook,
  thisAliases?: ThisAliases,
): WalkResult {
  const { path, root, revision_id, budget } = request;
  const moduleId = makeNodeId({ form: 'scoped', path, kind: 'MODULE', scope: [MODULE_SCOPE] });
  const moduleFqn = makeSymbolFqn({ form: 'local', path, descriptors: [] });

  builder.addNode({
    label: 'MODULE',
    id: moduleId,
    file: path,
    revision_id,
    tier: 'structural',
    range: {
      startRow: 0,
      startColumn: 0,
      endRow: root.endPosition.row,
      endColumn: root.endPosition.column,
    },
    properties: {
      name: adapter.moduleName(path),
      status: 'ready',
    },
  });

  builder.addSymbol({
    fqn: moduleFqn,
    origin: 'local',
    language: adapter.language,
    properties: { kind: 'module' },
  });

  builder.addEdge({
    type: 'DEFINES',
    from: { by: 'id', label: 'MODULE', key: moduleId },
    to: { by: 'fqn', label: 'SYMBOL', key: moduleFqn },
    properties: {},
  });

  let astNodesVisited = 1;
  const maxDepth = budget?.maxDepth;
  const maxNodes = budget?.maxNodes;
  const idCounts = new Map<string, number>();
  const unknownCounts = new Map<string, number>();
  const typeSymbolKinds = new Map<string, TypeSymbolKind>();
  /** The start of each name a compound statement writes: Pass B gets its parts alone (loop 13 decision 596). */
  const unread = new Set<number>();
  /** Pass B's input: every MODULE or TYPE_DECL container child Pass A visited but an ERROR or a compound statement. */
  const visited: ContainerChild[] = [];
  /** Decision 166. Stays empty for an ERROR root, which never asks the adapter. */
  let importFallbacks: readonly ImportFallback[] = [];
  /** Decision 201. Stays empty for an ERROR root or an adapter without `exportedNames`. */
  let exportedNames: ReadonlySet<string> = new Set();
  /** Decision 347f. Stays undefined for an ERROR root or an adapter without `memberFacts`. */
  let memberFacts: ((node: SyntaxNode, info: MemberInfo) => MemberInfo) | undefined;

  function isDeclarationExported(ctx: ContainerContext, name: string, exported: boolean): boolean {
    if (inFunctionBody(ctx)) return false;
    // An `export { f }` names the file's f, not one of a namespace.
    const isOfFile = ctx.containerKind === 'MODULE' && ctx.descriptors.length === 0;
    return exported || (isOfFile && exportedNames.has(name));
  }

  function mintId(
    kind: 'TYPE_DECL' | 'METHOD' | 'MEMBER' | 'PARAM',
    scope: readonly [string, ...string[]],
  ): string {
    const base = makeNodeId({ form: 'scoped', path, kind, scope });
    const count = idCounts.get(base) ?? 0;
    idCounts.set(base, count + 1);
    return count === 0 ? base : makeNodeId({ form: 'scoped', path, kind, scope, ordinal: count });
  }

  function mintUnknownId(containerScope: readonly string[]): string {
    const scope = unknownScope(containerScope);
    const scopeKey = makeNodeId({ form: 'scoped', path, kind: 'UNKNOWN', scope });
    const count = unknownCounts.get(scopeKey) ?? 0;
    unknownCounts.set(scopeKey, count + 1);
    return makeNodeId({ form: 'scoped', path, kind: 'UNKNOWN', scope, ordinal: count });
  }

  function emitUnknown(node: SyntaxNode, containerScope: readonly string[]): void {
    builder.addNode({
      label: 'UNKNOWN',
      id: mintUnknownId(containerScope),
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      properties: {
        reason: 'syntax-error',
        status: 'ready',
      },
    });
  }

  /** Visits each reported syntax error in order and emits it as an UNKNOWN. */
  function emitSyntaxErrors(
    entries: readonly SyntaxNode[],
    scope: readonly string[],
    depth: number,
  ): Truncation | undefined {
    for (const entry of entries) {
      const truncated = visitChild(entry, depth);
      if (truncated !== undefined) return truncated;
      emitUnknown(entry, scope);
    }
    return undefined;
  }

  function defineSymbol(
    fromLabel: 'TYPE_DECL' | 'METHOD' | 'MEMBER',
    fromKey: string,
    descriptors: readonly SymbolDescriptor[],
    symbolKind: SymbolKind,
  ): string {
    const fqn = makeSymbolFqn({ form: 'local', path, descriptors });
    builder.addSymbol({
      fqn,
      origin: 'local',
      language: adapter.language,
      properties: { kind: symbolKind },
    });
    builder.addEdge({
      type: 'DEFINES',
      from: { by: 'id', label: fromLabel, key: fromKey },
      to: { by: 'fqn', label: 'SYMBOL', key: fqn },
      properties: {},
    });
    return fqn;
  }

  function visitChild(node: SyntaxNode, depth: number): Truncation | undefined {
    if (maxDepth !== undefined && depth > maxDepth) {
      return {
        limit: 'maxDepth',
        limitValue: maxDepth,
        droppedAtNodeType: node.type,
        droppedRange: nodeRange(node),
      };
    }
    if (maxNodes !== undefined && astNodesVisited + 1 > maxNodes) {
      return {
        limit: 'maxNodes',
        limitValue: maxNodes,
        droppedAtNodeType: node.type,
        droppedRange: nodeRange(node),
      };
    }
    astNodesVisited += 1;
    return undefined;
  }

  function emitTypeDecl(
    node: SyntaxNode,
    info: TypeDeclInfo,
    ctx: ContainerContext,
    childDepth: number,
  ): Truncation | undefined {
    const segment = info.segment ?? info.name;
    const own = info.descriptors ?? [{ kind: 'type', name: segment } as const];
    const place = own.slice(0, -1).map(({ name }) => name);
    const scope = appendScope([...ctx.scope, ...place], segment);
    const descriptors: readonly SymbolDescriptor[] = [...ctx.descriptors, ...own];
    const id = mintId('TYPE_DECL', scope);
    const local = inFunctionBody(ctx);
    if (ctx.containerKind !== 'METHOD' && !local) {
      visited.push({
        node,
        container: ctx.containerKind,
        containerId: ctx.parentId,
        declared: { info, id, scope, params: [] },
      });
    }

    builder.addNode({
      label: 'TYPE_DECL',
      id,
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      ...(info.nameNode !== undefined ? { nameRange: nodeRange(info.nameNode) } : {}),
      properties: {
        name: info.name,
        kind: info.kind,
        exported:
          info.descriptors === undefined && isDeclarationExported(ctx, info.name, info.exported),
        status: 'ready',
        structural: info.structural,
        base_names: local ? [] : (info.bases ?? []).map((b) => b.written ?? b.nameParts.join('.')),
        bases_complete: (info.basesComplete ?? true) && (!local || (info.bases ?? []).length === 0),
        ...(info.docstringHead !== undefined ? { docstring_head: info.docstringHead } : {}),
        ...(isImportFallback(importFallbacks, node, info.name) ? { import_fallback: true } : {}),
      },
    });
    builder.addEdge({
      type: 'DECLARES',
      from: { by: 'id', label: ctx.containerKind, key: ctx.parentId },
      to: { by: 'id', label: 'TYPE_DECL', key: id },
      properties: {},
    });
    const fqn = makeSymbolFqn({ form: 'local', path, descriptors });
    const existingKind = typeSymbolKinds.get(fqn);
    const symbolKind = existingKind ?? typeSymbolKind(info.kind);
    if (existingKind === undefined) typeSymbolKinds.set(fqn, symbolKind);
    defineSymbol('TYPE_DECL', id, descriptors, symbolKind);

    if (local) {
      nestedTypes.set(nodeKey(node), id);
      if (adapter.walksNestedBodies !== 'every-depth') return undefined;
      return scanMethodBody(info.body?.namedChildren ?? [], {
        containerKind: 'TYPE_DECL',
        containerType: info.kind,
        parentId: id,
        scope,
        descriptors,
        depth: childDepth,
        inFunction: ctx.inFunction ?? ctx.parentId,
      });
    }

    const headerTruncated = emitSyntaxErrors(info.headerErrors ?? [], scope, childDepth + 1);
    if (headerTruncated !== undefined) return headerTruncated;

    const inside: ContainerContext = {
      containerKind: 'TYPE_DECL',
      containerType: info.kind,
      parentId: id,
      scope,
      descriptors,
      depth: childDepth,
    };
    for (const method of info.headerMethods ?? []) {
      emitHeld(method, inside, childDepth + 1);
      for (const { node: field, info: member } of method.info.parameterProperties ?? []) {
        emitMember(field, member, inside);
      }
    }
    return walkContainer(info.body?.namedChildren ?? [], inside);
  }

  const functionNames = new Set<string>();

  /**
   * `anchor` (A1, decision 415): an inline member's segments between `ctx.scope` and its name.
   */
  function emitMethod(
    node: SyntaxNode,
    info: MethodInfo,
    ctx: ContainerContext,
    anchor: readonly string[] = [],
  ): Declared {
    const inline = info.inline === true;
    const segment = info.segment ?? info.name;
    const scope = appendScope([...ctx.scope, ...anchor], segment);
    const descriptors: readonly SymbolDescriptor[] = [
      ...ctx.descriptors,
      { kind: 'method', name: segment },
    ];
    functionNames.add(info.name);
    const repeat = idCounts.get(makeNodeId({ form: 'scoped', path, kind: 'METHOD', scope })) ?? 0;
    const id = mintId('METHOD', scope);

    builder.addNode({
      label: 'METHOD',
      id,
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      ...(info.nameNode !== undefined ? { nameRange: nodeRange(info.nameNode) } : {}),
      properties: {
        name: info.name,
        kind: info.kind,
        signature: info.signature,
        params_count: info.paramsCount ?? info.params.length,
        // An inline member binds no name, so no `export { name }` makes it exported.
        exported: !inline && isDeclarationExported(ctx, info.name, info.exported),
        async: info.async,
        status: 'ready',
        ...(info.docstringHead !== undefined ? { docstring_head: info.docstringHead } : {}),
        ...(isImportFallback(importFallbacks, node, info.name) ? { import_fallback: true } : {}),
        ...(info.visibility !== undefined ? { visibility: info.visibility } : {}),
        ...(info.bodiless === true ? { bodiless: true } : {}),
        ...(info.bodyHash !== undefined ? { body_hash: info.bodyHash } : {}),
        ...(inline ? { inline: true } : {}),
        ...(info.seatStub === true ? { seat_stub: true } : {}),
      },
    });
    builder.addEdge({
      type: 'DECLARES',
      from: { by: 'id', label: ctx.containerKind, key: ctx.parentId },
      to: { by: 'id', label: 'METHOD', key: id },
      properties: {},
    });
    // A1 (decision 415): an inline member binds no name, so it defines no SYMBOL and is never a
    // bare-name definer (decision 399's module-level capture cannot happen).
    if (!inline) {
      defineSymbol(
        'METHOD',
        id,
        descriptors,
        ctx.containerKind === 'TYPE_DECL' ? 'method' : 'function',
      );
    }

    const params: Binding[] = [];
    for (const param of info.params) {
      const paramScope = appendScope(scope, param.name);
      const paramId = mintId('PARAM', paramScope);
      params.push({ name: param.name, id: paramId });
      builder.addNode({
        label: 'PARAM',
        id: paramId,
        file: path,
        revision_id,
        tier: 'structural',
        range: nodeRange(param.node),
        properties: {
          name: param.name,
          ordinal: param.ordinal,
          ...(param.typeText !== undefined ? { type_text: param.typeText } : {}),
          ...(param.defaultText !== undefined ? { default: param.defaultText } : {}),
        },
      });
      builder.addEdge({
        type: 'HAS_PARAM',
        from: { by: 'id', label: 'METHOD', key: id },
        to: { by: 'id', label: 'PARAM', key: paramId },
        properties: {},
      });
    }
    const fqn = makeSymbolFqn({ form: 'local', path, descriptors });
    return { info, id, scope, params, fqn, ...(repeat > 0 ? { repeat } : {}) };
  }

  function emitMember(node: SyntaxNode, classified: MemberInfo, ctx: ContainerContext): Declared {
    const info = memberFacts?.(node, classified) ?? classified;
    const segment = info.segment ?? info.name;
    const scope = appendScope(ctx.scope, segment);
    const descriptors: readonly SymbolDescriptor[] = [
      ...ctx.descriptors,
      { kind: 'term', name: segment },
    ];
    const id = mintId('MEMBER', scope);

    builder.addNode({
      label: 'MEMBER',
      id,
      file: path,
      revision_id,
      tier: 'structural',
      range: nodeRange(node),
      ...(info.nameNode !== undefined ? { nameRange: nodeRange(info.nameNode) } : {}),
      properties: {
        name: info.name,
        ...(info.typeText !== undefined ? { type_text: info.typeText } : {}),
        ...(info.exported !== undefined
          ? { exported: isDeclarationExported(ctx, info.name, info.exported) }
          : {}),
        ...(info.visibility !== undefined ? { visibility: info.visibility } : {}),
        ...(info.allNames !== undefined ? { all_names: info.allNames } : {}),
        ...(info.allExact === true ? { all_exact: true } : {}),
        ...(info.annotationOnly === true ? { annotation_only: true } : {}),
        ...(isImportFallback(importFallbacks, node, info.name) ? { import_fallback: true } : {}),
      },
    });
    builder.addEdge({
      type: 'DECLARES',
      from: { by: 'id', label: ctx.containerKind, key: ctx.parentId },
      to: { by: 'id', label: 'MEMBER', key: id },
      properties: {},
    });
    // The fqn lets pass B answer `this.f()` with the field's SYMBOL (decision 420, R1i (a2)).
    const fqn = defineSymbol('MEMBER', id, descriptors, 'variable');
    return { info, id, scope, params: [], fqn };
  }

  /** Emits a METHOD that stands in another declaration's node, and queues what it holds. */
  function emitHeld({ node, info }: HeldMethod, ctx: ContainerContext, depth: number): void {
    const inside = insideOf(emitMethod(node, info, ctx), info, ctx, depth);
    if (deepen) {
      deferred.push(() => declareInFunction(node, [info.initializer, info.body], inside));
    }
  }

  /** The fields constructor parameters declare: no child of the class, so Pass B walks none of them. */
  const parameterFields: { readonly containerId: string; readonly declared: Declared }[] = [];
  const nested: NestedMethod[] = [];
  /** The TYPE_DECLs declared in function bodies, by `nodeKey` of their container child. */
  const nestedTypes = new Map<string, string>();
  /** Phase-2 jobs (controller decision 399, BMO-181): run after `walkContainer`, so no id it minted moves. */
  const deferred: (() => Truncation | undefined)[] = [];
  const deepen = adapter.nestedDeclarations !== undefined && adapter.walksNestedBodies === true;
  /** A1 (decision 415): the `nodeKey`s of the inline METHODs declared, for Pass B to stop at. */
  const inlineKeys = new Set<string>();

  /**
   * REAL (controller decision 399, BMO-181): declares what `nestedDeclarations` finds under `node`,
   * in source order, each one visited child at `ctx`'s depth plus one. A block or inline function
   * between adds no depth and is not counted. `rebound` is true when an enclosing find says an inline
   * function on the way rebinds `this`. A truncation stops the walk and is returned. `inlineOnly`
   * (A1, decision 415: a MODULE child) declares only the inline members found, so a module-level
   * callback's or block's declarations stay undeclared (decision 399's gap row). A class expression comes
   * with its `type` (loop 13 decision 591).
   */
  function declareBelow(
    node: SyntaxNode,
    ctx: ContainerContext,
    rebound: boolean,
    inlineOnly = false,
  ): Truncation | undefined {
    for (const found of adapter.nestedDeclarations?.(node) ?? []) {
      if (inlineOnly && found.inline === undefined) continue;
      const info = found.type ?? found.inline?.method ?? adapter.classify(found.node, 'METHOD');
      if (info === undefined || info.declares === 'MEMBER') continue;
      // A2b (decision 417): a returned function's anchor is its returner's own id path past `ctx`'s.
      const anchor =
        found.inline?.returned === true
          ? (ctx.ownScope ?? ctx.scope).slice(ctx.scope.length)
          : found.inline?.anchor;
      // A class expression binds no name here, so no SYMBOL of it is one of a class declared beside it.
      const at: ContainerContext =
        found.type === undefined
          ? ctx
          : { ...ctx, descriptors: [...ctx.descriptors, { kind: 'term', name: 'class' }] };
      const truncated = declareNested(
        found.node,
        info,
        at,
        rebound || found.thisRebound === true,
        anchor,
      );
      if (truncated !== undefined) return truncated;
    }
    return undefined;
  }

  /**
   * REAL (controller decision 399, BMO-181): visits `node` first (a truncation stops the walk and is
   * returned), then emits it, DECLARED by `ctx`'s parent, `exported` always false. A TYPE_DECL goes
   * through `emitTypeDecl`, and a class's methods follow it. A METHOD goes through `emitMethod`; one
   * with a body is appended to `nested` (`outerId` the nearest enclosing METHOD — for a class member,
   * the function holding the class — and `thisRebound` when this find or an enclosing find says an
   * inline function rebinds `this`) and its body is scanned next. Blocks and inline functions stay on
   * the enclosing METHOD's scope, so a function in a callback or block of `outer` is `METHOD:outer.cb`.
   */
  function declareNested(
    node: SyntaxNode,
    info: TypeDeclInfo | MethodInfo,
    ctx: ContainerContext,
    thisRebound: boolean,
    anchor: readonly string[] = [],
  ): Truncation | undefined {
    const childDepth = ctx.depth + 1;
    const truncated = visitChild(node, childDepth);
    if (truncated !== undefined) return truncated;
    if (info.declares === 'TYPE_DECL') {
      const emitted = emitTypeDecl(node, info, ctx, childDepth);
      if (emitted !== undefined) return emitted;
      return scanLocalClass(node, info, ctx, childDepth, thisRebound);
    }
    const declared = emitMethod(node, info, ctx, anchor);
    if (info.inline === true) inlineKeys.add(nodeKey(node));
    if (info.body === undefined) return undefined;
    nested.push({
      node,
      declared,
      outerId: ctx.inFunction ?? ctx.parentId,
      ...(thisRebound ? { thisRebound: true as const } : {}),
    });
    // A1 (decision 415), T': in a function an inline member is transparent for the names of what it
    // declares (decision 399's `outer.cb` keeps its id); at module level they take its scope, and
    // their SYMBOL descriptors carry its anchor terms, so `task.run().helper().` never equals a
    // top-level `run().helper().`.
    // A2b (decision 417): a class body outside any function is no function, so a class field's METHOD
    // at module level gives what it declares its own scope (`C.h.map()`).
    const transparent = info.inline === true && inFunctionBody(ctx);
    const inside = insideOf(declared, info, ctx, childDepth, anchor);
    return declareInFunction(
      node,
      [info.body],
      transparent
        ? { ...inside, scope: ctx.scope, descriptors: ctx.descriptors, ownScope: declared.scope }
        : inside,
    );
  }

  /** What the parameters of the function `node` hold (loop 13 decision 622), then what `parts` of it hold. */
  function declareInFunction(
    node: SyntaxNode,
    parts: readonly (SyntaxNode | undefined)[],
    ctx: ContainerContext,
  ): Truncation | undefined {
    const list = adapter.parametersOf?.(node)?.list;
    for (const part of [list, ...parts]) {
      const truncated = part === undefined ? undefined : declareBelow(part, ctx, false);
      if (truncated !== undefined) return truncated;
    }
    return undefined;
  }

  /**
   * REAL (controller decision 399, BMO-181): the methods of a class declared in a function. Only
   * `kind === 'class'` with a body whose TYPE_DECL this walk emitted; an interface, type alias or enum
   * stops here. ERROR members are skipped, and only `classify(member, 'TYPE_DECL', 'class')` METHODs
   * are declared, and what `declareBelow` finds in a field's value: the functions and classes it holds (loop 13
   * decision 591; fields themselves and static blocks are not). Each method's context is the class's TYPE_DECL
   * (scope `outer.Local`, descriptor `type`); its enclosing METHOD is the function holding the class.
   * `thisRebound` passes through from the class's find.
   */
  function scanLocalClass(
    node: SyntaxNode,
    info: TypeDeclInfo,
    ctx: ContainerContext,
    childDepth: number,
    thisRebound: boolean,
  ): Truncation | undefined {
    const id = nestedTypes.get(nodeKey(node));
    if (info.kind !== 'class' || info.body === undefined || id === undefined) return undefined;
    const classCtx: ContainerContext = {
      containerKind: 'TYPE_DECL',
      containerType: info.kind,
      parentId: id,
      scope: appendScope(ctx.scope, info.name),
      descriptors: [...ctx.descriptors, { kind: 'type', name: info.name }],
      depth: childDepth,
      inFunction: ctx.inFunction ?? ctx.parentId,
    };
    for (const member of info.body.namedChildren) {
      if (member.type === 'ERROR') continue;
      const memberInfo = adapter.classify(member, 'TYPE_DECL', info.kind);
      if (memberInfo === undefined || memberInfo.declares === 'TYPE_DECL') continue;
      // A field's `this` is the new object, never what the enclosing function's is.
      const truncated =
        memberInfo.declares === 'METHOD'
          ? declareNested(member, memberInfo, classCtx, thisRebound)
          : declareBelow(member, classCtx, true);
      if (truncated !== undefined) return truncated;
    }
    return undefined;
  }

  /**
   * REAL (controller decision 193 (4); the second phase: controller decision 399, BMO-181): scans
   * `children` for what a METHOD or class body declares directly. With `nestedDeclarations` and
   * `walksNestedBodies === true`, each child it does not declare (an undefined classification or a
   * MEMBER), each directly declared METHOD's body, and each directly declared local class is queued
   * and declared after `walkContainer` returns.
   */
  function scanMethodBody(
    children: readonly SyntaxNode[],
    ctx: ContainerContext,
  ): Truncation | undefined {
    const childDepth = ctx.depth + 1;
    for (const child of children) {
      if (child.type === 'ERROR') continue;

      const info = adapter.classify(child, ctx.containerKind, ctx.containerType);
      const compound = info === undefined ? adapter.compoundChildren?.(child) : undefined;
      if (compound !== undefined) {
        const truncated = scanMethodBody(compound, ctx);
        if (truncated !== undefined) return truncated;
        continue;
      }
      if (info === undefined || info.declares === 'MEMBER') {
        if (deepen) deferred.push(() => declareBelow(child, ctx, false));
        continue;
      }

      const truncated = visitChild(child, childDepth);
      if (truncated !== undefined) return truncated;

      if (info.declares === 'TYPE_DECL') {
        const bodyTruncated = emitTypeDecl(child, info, ctx, childDepth);
        if (bodyTruncated !== undefined) return bodyTruncated;
        if (deepen) deferred.push(() => scanLocalClass(child, info, ctx, childDepth, false));
        continue;
      }
      const declared = emitMethod(child, info, ctx);
      if (adapter.walksNestedBodies === undefined || info.body === undefined) continue;
      nested.push({ node: child, declared, outerId: ctx.inFunction ?? ctx.parentId });
      const inside = insideOf(declared, info, ctx, childDepth);
      if (deepen) {
        const body = info.body;
        deferred.push(() => declareInFunction(child, [body], inside));
      }
      if (adapter.walksNestedBodies !== 'every-depth') continue;
      const bodyTruncated = scanMethodBody(info.body.namedChildren, inside);
      if (bodyTruncated !== undefined) return bodyTruncated;
    }
    return undefined;
  }

  /**
   * REAL (A1, controller decision 415): queues the inline members of a MODULE child the walk declares
   * nothing for (or a MEMBER), declared in the second phase so no phase-1 id moves.
   */
  function queueInline(child: SyntaxNode, ctx: ContainerContext): void {
    deferred.push(() => declareBelow(child, ctx, false, true));
  }

  function walkContainer(
    children: readonly SyntaxNode[],
    ctx: ContainerContext,
  ): Truncation | undefined {
    const childDepth = ctx.depth + 1;
    for (const child of children) {
      const truncated = visitChild(child, childDepth);
      if (truncated !== undefined) return truncated;

      if (child.type === 'ERROR') {
        emitUnknown(child, ctx.scope);
        continue;
      }

      const info = adapter.classify(child, ctx.containerKind, ctx.containerType);
      if (info === undefined) {
        const compound = adapter.compoundChildren?.(child);
        if (compound !== undefined) {
          for (const token of adapter.unreadNames?.(child) ?? []) unread.add(token.startIndex);
          const compoundTruncated = walkContainer(compound, { ...ctx, depth: childDepth });
          if (compoundTruncated !== undefined) return compoundTruncated;
          continue;
        }
        const frame = adapter.nameFrame?.(child, ctx.containerKind);
        if (frame !== undefined) {
          const frameTruncated = walkContainer(frame.children, {
            ...ctx,
            scope: [...ctx.scope, ...frame.descriptors.map(({ name }) => name)],
            descriptors: [...ctx.descriptors, ...frame.descriptors],
            depth: childDepth,
          });
          if (frameTruncated !== undefined) return frameTruncated;
          continue;
        }
        visited.push({ node: child, container: ctx.containerKind, containerId: ctx.parentId });
        if (deepen && ctx.containerKind === 'MODULE') queueInline(child, ctx);
        continue;
      }

      switch (info.declares) {
        case 'TYPE_DECL': {
          const bodyTruncated = emitTypeDecl(child, info, ctx, childDepth);
          if (bodyTruncated !== undefined) return bodyTruncated;
          break;
        }
        case 'METHOD': {
          const declared = emitMethod(child, info, ctx);
          visited.push({
            node: child,
            container: ctx.containerKind,
            containerId: ctx.parentId,
            declared,
          });
          const syntaxTruncated = emitSyntaxErrors(
            info.syntaxErrors ?? [],
            ctx.scope,
            childDepth + 1,
          );
          if (syntaxTruncated !== undefined) return syntaxTruncated;
          for (const { node, info: field } of info.parameterProperties ?? []) {
            parameterFields.push({
              containerId: ctx.parentId,
              declared: emitMember(node, field, ctx),
            });
          }
          if (info.body !== undefined) {
            const bodyCtx = insideOf(declared, info, ctx, childDepth);
            // A2b (decision 417): an expression body holds no statement,
            // and what forms it fills a slot only the body itself shows (`(n) => n.xs.filter(cb)`'s
            // argument list, a curried arrow), so it is scanned whole in the second phase.
            if (deepen && info.expressionBody === true) {
              deferred.push(() => declareInFunction(child, [info.initializer, info.body], bodyCtx));
              break;
            }
            if (deepen) deferred.push(() => declareInFunction(child, [info.initializer], bodyCtx));
            const bodyTruncated = scanMethodBody(info.body.namedChildren, bodyCtx);
            if (bodyTruncated !== undefined) return bodyTruncated;
          }
          break;
        }
        case 'MEMBER': {
          // A damaged declarator's value is not read (decision 95), so nothing in it is declared.
          if (deepen && ctx.containerKind === 'MODULE' && info.value !== undefined) {
            queueInline(child, ctx);
          }
          // A2b (decision 417): a class field's function, and the inline
          // functions in its value, are METHODs the class DECLARES, queued at the field.
          if (deepen && ctx.containerKind === 'TYPE_DECL' && ctx.containerType !== 'enum') {
            queueInline(child, ctx);
          }
          visited.push({
            node: child,
            container: ctx.containerKind,
            containerId: ctx.parentId,
            declared: emitMember(child, info, ctx),
          });
          for (const [index, name] of (info.moreNames ?? []).entries()) {
            const nameNode = info.moreNameNodes?.[index];
            const extra: MemberInfo = {
              declares: 'MEMBER',
              name,
              ...(nameNode !== undefined ? { nameNode } : {}),
              ...(info.typeText !== undefined ? { typeText: info.typeText } : {}),
              ...(info.exported !== undefined ? { exported: info.exported } : {}),
              ...(info.visibility !== undefined ? { visibility: info.visibility } : {}),
            };
            visited.push({
              node: child,
              container: ctx.containerKind,
              containerId: ctx.parentId,
              declared: emitMember(child, extra, ctx),
            });
          }
          for (const accessor of info.accessors ?? []) emitHeld(accessor, ctx, childDepth);
          const syntaxTruncated = emitSyntaxErrors(
            info.syntaxErrors ?? [],
            ctx.scope,
            childDepth + 1,
          );
          if (syntaxTruncated !== undefined) return syntaxTruncated;
          break;
        }
      }
    }
    return undefined;
  }

  if (root.type === 'ERROR') {
    emitUnknown(root, []);
    return { astNodesVisited, reexports: [] };
  }

  importFallbacks = adapter.importFallbacks?.(root) ?? [];
  exportedNames = new Set(adapter.exportedNames?.(root) ?? []);
  memberFacts = adapter.memberFacts?.(root);

  const truncation = walkContainer(root.namedChildren, {
    containerKind: 'MODULE',
    parentId: moduleId,
    scope: [],
    descriptors: [],
    depth: 0,
  });

  if (truncation !== undefined) return { astNodesVisited, reexports: [], truncation };
  for (const job of deferred) {
    const late = job();
    if (late !== undefined) return { astNodesVisited, reexports: [], truncation: late };
  }
  const reexports = walkCalls(
    {
      request,
      adapter,
      moduleId,
      children: visited,
      functionNames,
      unread,
      importFallbacks,
      exportedNames,
      ...(statements !== undefined ? { statements } : {}),
      ...(names !== undefined ? { names } : {}),
      ...(definitionNames !== undefined ? { definitionNames } : {}),
      ...(nested.length > 0 ? { nested } : {}),
      ...(nestedTypes.size > 0 ? { nestedTypes } : {}),
      ...(inlineKeys.size > 0 ? { inline: inlineKeys } : {}),
      ...(thisAliases !== undefined ? { thisAliases } : {}),
      parameterFields,
    },
    builder,
  );
  return { astNodesVisited, reexports };
}
