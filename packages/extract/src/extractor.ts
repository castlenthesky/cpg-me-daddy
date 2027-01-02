// The front door's Extractor (C-EXTRACT; controller decision 96). Ported from archive
// f18ee71:packages/engine/src/extract/index.ts, minus the parse: the caller owns the tree, so extract
// is synchronous and does no I/O (I2).

import { errorMessage, isWorkspacePath } from '@cpg/model';
import { type BuiltElements, ElementBuilder } from './builder';
import type {
  ExtractErrorCode,
  ExtractedFile,
  ExtractOutcome,
  ExtractRequest,
  Extractor,
  GrammarId,
  LanguageAdapter,
  NodeElement,
} from './contract';
import { interfaceHash } from './digest';
import {
  ADAPTER_GRAMMARS,
  adapterFor,
  definitionNamesFor,
  namesFor,
  statementsFor,
} from './registry';
import { assignedFunctionsOf } from './assigned-functions';
import { classThisOf } from './class-this';
import { reexportsOf } from './constructor-uses';
import { javascriptReceiversOf, readFrom } from './javascript-receivers';
import { jsdocFactsOf } from './jsdoc-facts';
import { pythonClassesOf } from './python-classes';
import { pythonFloorOf } from './python-floor';
import { pythonLocalFunctionsOf } from './python-local-functions';
import { pythonOrderOf } from './python-order';
import { pythonReceiversOf } from './python-receivers';
import { syntaxErrorOf } from './syntax-error';
import { thisAliasesOf } from './this-aliases';
import { localFunctionsOf } from './local-functions';
import { namespacesOf } from './opened-scopes';
import { augmentationOf } from './typescript-augment';
import { receiverTypesOf, returnTypesOf, typeBasesOf, typeMembersOf } from './typescript-receivers';
import { unreadNamesIn, type UnreadNames } from './unread-names';
import { EXTRACT_CONTRACT_VERSION } from './version';
import { walkFile } from './walk';

/**
 * `built` of a Python file less each use that is the bare name of a class body, when no function of the file has
 * that name: it names no function. One that may is kept, and counted when it is untold; so is one whose bindings
 * are known (`reaches`). Pass B makes no site for the name of a function's own variable.
 */
function usesOf(built: BuiltElements): BuiltElements {
  const functions = new Set(
    built.nodes.flatMap((node) => (node.label === 'METHOD' ? [node.properties['name']] : [])),
  );
  const refSites = built.refSites.filter(
    (site) =>
      site.kind !== 'reference' ||
      site.nameParts.length !== 1 ||
      site.boundLocally !== true ||
      site.reaches !== undefined ||
      functions.has(site.nameParts[0] ?? ''),
  );
  return { ...built, refSites };
}

/** `node` with what `unread` says of it: METHOD.name_unread, MODULE.private_names. */
function markUnread(node: NodeElement, { methods, privateNames }: UnreadNames): NodeElement {
  if (node.label === 'MODULE' && privateNames.length > 0) {
    return { ...node, properties: { ...node.properties, private_names: privateNames } };
  }
  return methods.has(node.id)
    ? { ...node, properties: { ...node.properties, name_unread: true } }
    : node;
}

function safePath(request: ExtractRequest): string {
  try {
    const path: unknown = request.path;
    return typeof path === 'string' ? path : '';
  } catch {
    return '';
  }
}

function fail(code: ExtractErrorCode, message: string, path: string): ExtractOutcome {
  return { kind: 'failed', error: { code, message, path } };
}

/**
 * Extracts one file through `adapter`. Never throws (I4): every failure is an outcome whose
 * `error.path` is `request.path` when that is a string, else `''`. The checks, in order:
 * 1. `path-not-relative`: the path is not a WorkspacePath, or is `'.'`;
 * 2. `tier-disabled`: `tiers.expression` is `true` (no expression tier yet; I16 forbids accepting it
 *    and doing nothing);
 * 3. `budget-invalid`: a present `maxNodes` that is not a positive safe integer, or a present
 *    `maxDepth` that is not a non-negative safe integer;
 * 4. `root-type-mismatch`: `root.type` is neither `adapter.moduleRootType` nor `'ERROR'` (tree-sitter's
 *    ERROR, any grammar; decision 116);
 * 5. `adapter.treeFor?.(root, path)` (controller decision 346c) answers the tree every later step reads
 *    (forFile, the walk, `exports` and the Python floor), else the root itself; `syntaxError` reads
 *    the request's own root;
 * 6. `adapter.forFile?.(tree)` (controller decision 338) answers the adapter every later step uses for
 *    this file, else `adapter` itself;
 * 7. `walkFile` into an `ElementBuilder`, with the grammar's statement reader (`statementsFor`) unless
 *    `tiers.cfg` is `false` (absent means on, decision 231), then `build()`. Anything thrown, an
 *    `ExtractInvariantError` included, is `internal` with the thrown message.
 * The file: the request's path, grammarId and revision_id; the four built arrays; stats
 * `{ astNodesVisited, structuralNodes, expressionNodes, lineCount }`, the middle two counted by node
 * tier (a `cfg` node counts in neither) and `lineCount` the request's; `interfaceHash` over what
 * was built and, controller decision 206.1, the `exports` below (none for Python); `exports`
 * (controller decision 205) the adapter's `moduleExports(tree)` when it has that hook, the
 * root is not an ERROR and the hook gives an object, else no `exports` key. A walk that stopped on the
 * budget gives `truncated` with its report, never a short `ok` (I17).
 */
export function extractFile(request: ExtractRequest, adapter: LanguageAdapter): ExtractOutcome {
  try {
    const rawPath: unknown = request.path;
    if (typeof rawPath !== 'string' || !isWorkspacePath(rawPath) || rawPath === '.') {
      return fail(
        'path-not-relative',
        `path is not a workspace-relative file path: ${JSON.stringify(rawPath)}`,
        typeof rawPath === 'string' ? rawPath : '',
      );
    }

    if (request.tiers?.expression === true) {
      return fail('tier-disabled', 'expression tier is not supported yet', rawPath);
    }

    const maxNodes = request.budget?.maxNodes;
    if (maxNodes !== undefined && (!Number.isSafeInteger(maxNodes) || maxNodes < 1)) {
      return fail(
        'budget-invalid',
        `budget.maxNodes must be a positive safe integer, got ${String(maxNodes)}`,
        rawPath,
      );
    }

    const maxDepth = request.budget?.maxDepth;
    if (maxDepth !== undefined && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) {
      return fail(
        'budget-invalid',
        `budget.maxDepth must be a non-negative safe integer, got ${String(maxDepth)}`,
        rawPath,
      );
    }

    if (request.root.type !== adapter.moduleRootType && request.root.type !== 'ERROR') {
      return fail(
        'root-type-mismatch',
        `expected root node type "${adapter.moduleRootType}" or "ERROR", got "${request.root.type}"`,
        rawPath,
      );
    }

    const tree = adapter.treeFor?.(request.root, rawPath) ?? request.root;
    const builder = new ElementBuilder(rawPath, request.revision_id);
    const fileAdapter = adapter.forFile?.(tree) ?? adapter;
    const statements =
      request.tiers?.cfg === false ? undefined : statementsFor(request.grammarId, fileAdapter);
    const isTs = request.grammarId === 'typescript' || request.grammarId === 'tsx';
    const isJs = request.grammarId === 'javascript';
    // The variables that are another name for `this` (BMO-269, decision 522).
    const aliases = isTs || isJs ? thisAliasesOf(tree) : undefined;
    const walk = walkFile(
      { ...request, root: tree },
      fileAdapter,
      builder,
      statements,
      namesFor(request.grammarId),
      definitionNamesFor(request.grammarId),
      aliases,
    );
    const unordered = builder.build();
    const walked =
      request.grammarId === 'python'
        ? usesOf(tree.type === 'ERROR' ? unordered : pythonOrderOf(tree, unordered))
        : unordered;
    const typedSites =
      isTs && tree.type !== 'ERROR'
        ? receiverTypesOf(tree, walked.refSites, aliases)
        : walked.refSites;
    // The functions its code assigns to properties (BMO-263, decision 514).
    const assigned =
      (isTs || isJs) && tree.type !== 'ERROR'
        ? assignedFunctionsOf(
            rawPath,
            fileAdapter.language,
            tree,
            { ...walked, refSites: typedSites },
            aliases,
          )
        : undefined;
    const bare = assigned?.built ?? walked;
    const unread = unreadNamesIn(rawPath, request.grammarId, request.root, bare.nodes, bare.edges);
    const built = { ...bare, nodes: bare.nodes.map((node) => markUnread(node, unread)) };

    let structuralNodes = 0;
    let expressionNodes = 0;
    for (const node of built.nodes) {
      if (node.tier === 'structural') {
        structuralNodes += 1;
      } else if (node.tier === 'expression') {
        expressionNodes += 1;
      }
    }

    const table = tree.type === 'ERROR' ? undefined : fileAdapter.moduleExports?.(tree);
    const exports =
      table === undefined || assigned === undefined || assigned.exports.length === 0
        ? table
        : { entries: assigned.exports, complete: false, commonJs: true as const };

    const syntaxError = syntaxErrorOf(request.root, fileAdapter.misreadAt?.(request.root));
    const pythonFloor = request.grammarId === 'python' ? pythonFloorOf(tree) : undefined;
    const receivers =
      request.grammarId === 'python' ? pythonReceiversOf(tree, built.refSites) : undefined;
    const classesOnly =
      request.grammarId === 'python' && tree.type !== 'ERROR'
        ? pythonClassesOf(tree, built.nodes, built.edges, built.refSites)
        : undefined;
    const isScript =
      request.grammarId === 'python' &&
      tree.type !== 'ERROR' &&
      (fileAdapter.mainBlocks?.(tree) ?? []).length > 0;
    const beside = {
      ...(receivers !== undefined && receivers.variables.length > 0
        ? { variables: receivers.variables }
        : {}),
      ...(isScript ? { script: true as const } : {}),
    };
    const pythonClasses =
      Object.keys(beside).length > 0
        ? { classes: [], renames: [], ...classesOnly, ...beside }
        : classesOnly;
    // The `this` and `super` calls of its classes (BMO-174, decisions 496 to 503).
    // What its variables and fields hold (BMO-268, decision 520): JavaScript has no types to read.
    const made =
      isJs && assigned !== undefined
        ? javascriptReceiversOf(tree, built.refSites, assigned.typeFqnAt, aliases, assigned)
        : undefined;
    const ofClasses =
      assigned === undefined
        ? typedSites
        : classThisOf(
            tree,
            made?.refSites ?? built.refSites,
            assigned.typeFqnAt,
            aliases,
            namespacesOf(tree),
          );
    const thisSites =
      made === undefined
        ? ofClasses
        : ofClasses.map((site, i) => readFrom(site, made.thisAt.get(i)));
    // A one-name call to a nested function: BMO-245 (decisions 464, 465), BMO-257 for Python (491).
    const jsdoc =
      isJs && tree.type !== 'ERROR'
        ? jsdocFactsOf(rawPath, tree, built.nodes, built.edges, built.refSites, aliases)
        : undefined;
    const refSites =
      (isTs || isJs) && tree.type !== 'ERROR'
        ? localFunctionsOf(
            rawPath,
            tree,
            built.nodes,
            built.edges,
            jsdoc === undefined ? thisSites : thisSites.map(jsdoc.withReceiver),
          )
        : request.grammarId === 'python'
          ? pythonLocalFunctionsOf(
              tree,
              built.nodes,
              built.edges,
              receivers?.refSites ?? typedSites,
            )
          : typedSites;
    const declaredMembers =
      (isTs || isJs) && tree.type !== 'ERROR'
        ? typeMembersOf(tree, built.nodes, built.edges, isJs, assigned?.functionAt, aliases)
        : undefined;
    const addedMembers = [
      ...(assigned?.membersOf(made?.heldAt ?? new Map(), made?.told ?? new Map()) ?? []),
      ...(made?.values ?? []),
      ...(jsdoc?.members ?? []),
      ...(assigned === undefined ? [] : reexportsOf(exports, built.refSites)),
    ];
    const typeMembers =
      addedMembers.length === 0 ? declaredMembers : [...(declaredMembers ?? []), ...addedMembers];
    const jsdocReturns =
      jsdoc === undefined || jsdoc.returns.length === 0 ? undefined : jsdoc.returns;
    const returnTypes =
      isTs && tree.type !== 'ERROR' ? returnTypesOf(tree, built.nodes, built.edges) : jsdocReturns;
    const typeBases =
      (isTs || isJs) && tree.type !== 'ERROR'
        ? typeBasesOf(tree, built.nodes, built.edges)
        : undefined;
    const augmentation = isTs ? augmentationOf(request.root) : undefined;
    const file: ExtractedFile = {
      path: rawPath,
      grammarId: request.grammarId,
      revision_id: request.revision_id,
      nodes: built.nodes,
      symbols: built.symbols,
      edges: built.edges,
      refSites,
      stats: {
        astNodesVisited: walk.astNodesVisited,
        structuralNodes,
        expressionNodes,
        lineCount: request.lineCount,
      },
      interfaceHash: interfaceHash(built.nodes, walk.reexports, exports),
      ...(exports !== undefined ? { exports } : {}),
      ...(syntaxError !== undefined ? { syntaxError } : {}),
      ...(fileAdapter.unextracted !== undefined ? { unextracted: fileAdapter.unextracted } : {}),
      ...(pythonFloor !== undefined ? { pythonFloor } : {}),
      ...(typeMembers !== undefined ? { typeMembers } : {}),
      ...(returnTypes !== undefined ? { returnTypes } : {}),
      ...(typeBases !== undefined ? { typeBases } : {}),
      ...(augmentation !== undefined ? { augmentation } : {}),
      ...(pythonClasses !== undefined ? { pythonClasses } : {}),
    };

    if (walk.truncation !== undefined) {
      return { kind: 'truncated', file, truncation: walk.truncation };
    }
    return { kind: 'ok', file };
  } catch (error: unknown) {
    return fail('internal', errorMessage(error), safePath(request));
  }
}

/**
 * The Extractor: `contractVersion` is EXTRACT_CONTRACT_VERSION, `grammars` is ADAPTER_GRAMMARS.
 * - `extract` routes by `request.grammarId` through `adapterFor`. No adapter (anything unknown) is
 *   `failed: grammar-unsupported`, never an empty result (I25), checked before everything
 *   `extractFile` checks; otherwise it is `extractFile`. Never throws.
 * - `coverage(grammarId)` is that adapter's manifest; for a grammar with no adapter it throws an
 *   Error naming the grammar (only python has a CoverageManifest at U6a).
 * - `adapter-missing` is not produced: `grammars` is derived from the registry, so a listed grammar
 *   always has an adapter.
 */
export function createExtractor(): Extractor {
  const covered = ADAPTER_GRAMMARS.join(', ');
  return {
    contractVersion: EXTRACT_CONTRACT_VERSION,
    grammars: ADAPTER_GRAMMARS,
    coverage(grammarId: GrammarId) {
      const adapter = adapterFor(grammarId);
      if (adapter === undefined) {
        throw new Error(
          `C-EXTRACT: no CoverageManifest for grammar "${grammarId}"; extract covers ${covered}`,
        );
      }
      return adapter.coverage();
    },
    extract(request: ExtractRequest) {
      try {
        const adapter = adapterFor(request.grammarId);
        if (adapter === undefined) {
          return fail(
            'grammar-unsupported',
            `no extractor for grammar "${request.grammarId}" (extract covers ${covered})`,
            safePath(request),
          );
        }
        return extractFile(request, adapter);
      } catch (error: unknown) {
        return fail('internal', errorMessage(error), safePath(request));
      }
    },
  };
}
