// C-EXTRACT's compile-time invariants (class C in 05-contracts.yaml), and the sealed set (controller
// decision 88). Expected types are the contract's text. Each `@ts-expect-error` is its own anti-vacuity
// proof: if the line stops being an error, tsc reports the directive as unused.
import { assertType, describe, expectTypeOf, it } from 'vitest';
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
import type {
  BaseInfo,
  BuiltinTarget,
  CallInfo,
  ClassScope,
  ConstructGap,
  ContainerKind,
  CoverageManifest,
  DeclarationInfo,
  Disposition,
  EdgeElement,
  EndpointRef,
  ExtractedFile,
  ExtractedFileSet,
  ExpressionVerdict,
  ExtractErrorCode,
  ExtractOutcome,
  ExtractRequest,
  Extractor,
  FileOwnedLabel,
  FunctionScope,
  ImportFallback,
  ImportBindingInfo,
  ImportInfo,
  LanguageAdapter,
  NestedDeclaration,
  NodeElement,
  PropertyValue,
  RefKind,
  PythonDecorator,
  RefSite,
  ResolutionReason,
  ResolvePassEntry,
  ScopeBinding,
  SealExtractedFiles,
  SealOutcome,
  SymbolElement,
  SyntaxNode,
  Tier,
} from './index';

declare const node: NodeElement;
declare const file: ExtractedFile;

describe('I8: no SYMBOL/FILE/DIRECTORY/COMMUNITY/TAG/META_DATA in nodes', () => {
  // L2c (decision 231): decision 225's guard is lifted on purpose for exactly the statement tier's labels.
  it('FileOwnedLabel is exactly the twelve file-owned labels, the statement tier included', () => {
    expectTypeOf<FileOwnedLabel>().toEqualTypeOf<
      | 'MODULE'
      | 'TYPE_DECL'
      | 'METHOD'
      | 'PARAM'
      | 'MEMBER'
      | 'CALL'
      | 'IMPORT'
      | 'UNKNOWN'
      | 'STATEMENT'
      | 'CONTROL_STRUCTURE'
      | 'RETURN'
      | 'METHOD_RETURN'
    >();
    expectTypeOf<NodeElement['label']>().toEqualTypeOf<FileOwnedLabel>();
  });

  it('an edge element is never a dominator edge (owner decision 229a: computed, not stored)', () => {
    // @ts-expect-error DOMINATE is no edge type
    assertType<EdgeElement['type']>('DOMINATE');
    // @ts-expect-error POST_DOMINATE is no edge type
    assertType<EdgeElement['type']>('POST_DOMINATE');
    assertType<EdgeElement['type']>('CFG');
  });

  it('a node element naming another label does not compile', () => {
    // @ts-expect-error SYMBOL lives in its own channel
    assertType<NodeElement['label']>('SYMBOL');
    // @ts-expect-error FILE is the filesystem tier's
    assertType<NodeElement['label']>('FILE');
  });

  it('an fqn endpoint is a SYMBOL, an id endpoint a file-owned node', () => {
    // @ts-expect-error by:'fqn' names only a SYMBOL
    assertType<EndpointRef>({ by: 'fqn', label: 'METHOD', key: 'x' });
    // @ts-expect-error by:'id' never names a SYMBOL
    assertType<EndpointRef>({ by: 'id', label: 'SYMBOL', key: 'x' });
    assertType<EndpointRef>({ by: 'fqn', label: 'SYMBOL', key: '`a.py`/f().' });
  });
});

describe('I13: the CoverageManifest is total over 18 labels and 20 edge types', () => {
  it('its records are keyed by every label and every edge type', () => {
    expectTypeOf<keyof CoverageManifest['nodes']>().toEqualTypeOf<NodeLabel>();
    expectTypeOf<keyof CoverageManifest['edges']>().toEqualTypeOf<EdgeType>();
  });

  // Controller decision 201(b) (sprint 84): the constructs read and not emitted, optional and
  // read-only; python declares none.
  it('may list construct gaps, each with its node types, reason and tracking id', () => {
    expectTypeOf<CoverageManifest['gaps']>().toEqualTypeOf<readonly ConstructGap[] | undefined>();
    expectTypeOf<ConstructGap>().toEqualTypeOf<{
      readonly construct: string;
      readonly nodeTypes: readonly string[];
      readonly reason: string;
      readonly trackingId: string;
    }>();
  });

  it('a manifest that leaves one out does not compile', () => {
    expectTypeOf<Partial<Record<NodeLabel, Disposition>>>().not.toExtend<
      CoverageManifest['nodes']
    >();
    expectTypeOf<Partial<Record<EdgeType, Disposition>>>().not.toExtend<
      CoverageManifest['edges']
    >();
  });

  it('a disposition is one of three states, with the contract owners', () => {
    expectTypeOf<Disposition['state']>().toEqualTypeOf<
      'emits' | 'not-mine' | 'declared-not-emitted'
    >();
    expectTypeOf<Extract<Disposition, { state: 'not-mine' }>['owner']>().toEqualTypeOf<
      'filesystem-tier' | 'resolve-pass' | 'analysis-pass' | 'manifest-pass' | 'meta'
    >();
    // @ts-expect-error a declared-not-emitted row needs its tracking id
    assertType<Disposition>({ state: 'declared-not-emitted', reason: 'gap' });
  });
});

describe('the extractor and its outcomes', () => {
  it('extract is synchronous and returns an outcome (I4: never throws, failures are outcomes)', () => {
    expectTypeOf<ReturnType<Extractor['extract']>>().toEqualTypeOf<ExtractOutcome>();
    expectTypeOf<Parameters<Extractor['extract']>[0]>().toEqualTypeOf<ExtractRequest>();
    expectTypeOf<ExtractOutcome['kind']>().toEqualTypeOf<'ok' | 'truncated' | 'failed'>();
  });

  it('carries the seven failure codes', () => {
    expectTypeOf<ExtractErrorCode>().toEqualTypeOf<
      | 'root-type-mismatch'
      | 'grammar-unsupported'
      | 'tier-disabled'
      | 'budget-invalid'
      | 'path-not-relative'
      | 'adapter-missing'
      | 'internal'
    >();
    expectTypeOf<
      Extract<ExtractOutcome, { kind: 'failed' }>['error']['code']
    >().toEqualTypeOf<ExtractErrorCode>();
  });

  it('paths are WorkspacePath, ranges SourceRange, properties the model property types', () => {
    expectTypeOf<ExtractRequest['path']>().toEqualTypeOf<WorkspacePath>();
    expectTypeOf<NodeElement['file']>().toEqualTypeOf<WorkspacePath>();
    expectTypeOf<ExtractedFile['path']>().toEqualTypeOf<WorkspacePath>();
    expectTypeOf<NodeElement['range']>().toEqualTypeOf<SourceRange>();
    expectTypeOf<PropertyValue>().toEqualTypeOf<string | number | boolean | readonly string[]>();
    expectTypeOf<SymbolElement['origin']>().toEqualTypeOf<'local' | 'external' | 'builtin'>();
  });

  it('the expression tier is opt-in and the budget has no required limit (I16, I17)', () => {
    expectTypeOf<NonNullable<ExtractRequest['tiers']>['expression']>().toEqualTypeOf<
      boolean | undefined
    >();
    // L2c (decision 231): the statement tier's switch; absent means on, inside the extractor.
    expectTypeOf<NonNullable<ExtractRequest['tiers']>['cfg']>().toEqualTypeOf<
      boolean | undefined
    >();
    expectTypeOf<keyof NonNullable<ExtractRequest['tiers']>>().toEqualTypeOf<
      'expression' | 'cfg'
    >();
    assertType<ExtractRequest['budget']>({});
    assertType<ExtractRequest['budget']>(undefined);
    assertType<ExtractRequest['tiers']>({});
    assertType<ExtractRequest['tiers']>(undefined);
  });

  it('elements carry their tier and endpoints, the file its revision and its interface hash', () => {
    expectTypeOf<NodeElement['tier']>().toEqualTypeOf<Tier>();
    expectTypeOf<Tier>().toEqualTypeOf<'structural' | 'cfg' | 'expression'>();
    expectTypeOf<ExtractedFile['edges']>().toEqualTypeOf<readonly EdgeElement[]>();
    expectTypeOf<EdgeElement['type']>().toEqualTypeOf<EdgeType>();
    expectTypeOf<EdgeElement['from']>().toEqualTypeOf<EndpointRef>();
    expectTypeOf<Pick<ExtractedFile, 'revision_id' | 'interfaceHash'>>().toEqualTypeOf<{
      readonly revision_id: string;
      readonly interfaceHash: string;
    }>();
    // Loop 15 decision 817: the digest of the elements is a function the tests call, not a field.
    expectTypeOf<ExtractedFile>().not.toHaveProperty('elementDigest');
    expectTypeOf<keyof ExtractedFile['stats']>().toEqualTypeOf<
      'astNodesVisited' | 'structuralNodes' | 'expressionNodes' | 'lineCount'
    >();
  });

  it('a budget hit is truncated with a report (I17), and coverage is per grammar', () => {
    expectTypeOf<Extract<ExtractOutcome, { kind: 'truncated' }>['truncation']>().toEqualTypeOf<{
      readonly limit: 'maxNodes' | 'maxDepth';
      readonly limitValue: number;
      readonly droppedAtNodeType: string;
      readonly droppedRange: SourceRange;
    }>();
    expectTypeOf<
      Extract<ExtractOutcome, { kind: 'truncated' }>['file']
    >().toEqualTypeOf<ExtractedFile>();
    expectTypeOf<Extractor['coverage']>().toEqualTypeOf<(grammarId: string) => CoverageManifest>();
  });

  it('every element is readonly', () => {
    // @ts-expect-error NodeElement is readonly
    node.id = 'x';
    // @ts-expect-error ExtractedFile.nodes is a readonly array
    file.nodes.push(node);
    expectTypeOf<ExtractedFile['refSites']>().toEqualTypeOf<readonly RefSite[]>();
    // Decision 129: every site names its scope (a METHOD id or `$root`).
    expectTypeOf<RefSite['scope']>().toEqualTypeOf<string>();
    // Decision 147: the two precision marks are present only as `true`.
    expectTypeOf<RefSite['computedReceiver']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<RefSite['boundLocally']>().toEqualTypeOf<true | undefined>();
    // Decision 166 (U6c.2d part F): an import site an `except ImportError` handler makes.
    expectTypeOf<RefSite['importFallback']>().toEqualTypeOf<true | undefined>();
    // Decision 278 (sprint 89d).
    expectTypeOf<RefSite['aliased']>().toEqualTypeOf<true | undefined>();
    // Decisions 464 and 465 (BMO-245): the nested function's SYMBOL fqn, optional.
    expectTypeOf<RefSite['localFunction']>().toEqualTypeOf<string | undefined>();
    // Decision 491 (BMO-257): a decorated Python def's decorators, beside it.
    expectTypeOf<RefSite['localFunctionDecorators']>().toEqualTypeOf<
      readonly PythonDecorator[] | undefined
    >();
    // Decision 497 (BMO-174): a static this region's inherited or super call, optional.
    expectTypeOf<RefSite['receiverStatic']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<RefSite['beforeCopies']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<ExtractedFile['symbols']>().toEqualTypeOf<readonly SymbolElement[]>();
  });
});

describe('the language adapter', () => {
  it('has the contract members, the expression half optional', () => {
    expectTypeOf<LanguageAdapter['moduleName']>().toEqualTypeOf<(path: WorkspacePath) => string>();
    expectTypeOf<LanguageAdapter['coverage']>().toEqualTypeOf<() => CoverageManifest>();
    // Controller decision 201 (sprint 84): the names a file exports by a statement that declares
    // nothing (TypeScript's `export { a }`), asked once per file.
    expectTypeOf<LanguageAdapter['exportedNames']>().toEqualTypeOf<
      ((root: SyntaxNode) => readonly string[] | undefined) | undefined
    >();
    expectTypeOf<LanguageAdapter['classifyExpression']>().toEqualTypeOf<
      ((node: SyntaxNode) => ExpressionVerdict | undefined) | undefined
    >();
    expectTypeOf<LanguageAdapter['localBindings']>().toEqualTypeOf<
      ((regionRoot: SyntaxNode) => readonly string[] | undefined) | undefined
    >();
    // stop-list 196: what stands in for a compound statement; decision 117: a class header's ERRORs
    expectTypeOf<LanguageAdapter['compoundChildren']>().toEqualTypeOf<
      ((node: SyntaxNode) => readonly SyntaxNode[] | undefined) | undefined
    >();
    // Decision 147b: what a function scope binds, for Pass B's boundLocally.
    expectTypeOf<LanguageAdapter['functionScope']>().toEqualTypeOf<
      ((node: SyntaxNode) => FunctionScope | undefined) | undefined
    >();
    // Decision 152 (U6d.1b): the blocks whose imports are type-only, for IMPORT.is_type_only.
    expectTypeOf<LanguageAdapter['typeCheckingBlocks']>().toEqualTypeOf<
      ((root: SyntaxNode) => readonly SyntaxNode[] | undefined) | undefined
    >();
    // Decision 154 (U6c.2d): what a class body binds and its type parameters, for boundLocally.
    expectTypeOf<LanguageAdapter['classScope']>().toEqualTypeOf<
      ((node: SyntaxNode) => ClassScope | undefined) | undefined
    >();
    expectTypeOf<ClassScope>().toEqualTypeOf<{
      readonly bindings: readonly ScopeBinding[];
      readonly typeParams: readonly string[];
    }>();
    expectTypeOf<ScopeBinding>().toEqualTypeOf<{
      readonly name: string;
      readonly imported: boolean;
      readonly node: SyntaxNode;
    }>();
    // Decision 164b (U6c.2d): the blocks that run only as a script, for IMPORT.is_main_only.
    expectTypeOf<LanguageAdapter['mainBlocks']>().toEqualTypeOf<
      ((root: SyntaxNode) => readonly SyntaxNode[] | undefined) | undefined
    >();
    // Decision 166 (U6c.2d part F): the handler statements that rebind a try body's import names.
    expectTypeOf<LanguageAdapter['importFallbacks']>().toEqualTypeOf<
      ((root: SyntaxNode) => readonly ImportFallback[] | undefined) | undefined
    >();
    expectTypeOf<ImportFallback>().toEqualTypeOf<{
      readonly statement: SyntaxNode;
      readonly names: readonly string[];
    }>();
    // Decision 137 (U6c.2d): a tuple target's other names, each one more MEMBER.
    expectTypeOf<Extract<DeclarationInfo, { declares: 'MEMBER' }>['moreNames']>().toEqualTypeOf<
      readonly string[] | undefined
    >();
    // Decision 224(c) (sprint 88a2): names a METHOD binds outside its body, for the REACHING_DEF
    // shadow set; a reassignable (let or var) MEMBER, no REACHING_DEF source. Decision 234: Pass B
    // reads boundLocally by a site's first name part.
    expectTypeOf<
      Extract<DeclarationInfo, { declares: 'METHOD' }>['bindsOutsideBody']
    >().toEqualTypeOf<readonly string[] | undefined>();
    expectTypeOf<Extract<DeclarationInfo, { declares: 'MEMBER' }>['reassignable']>().toEqualTypeOf<
      true | undefined
    >();
    expectTypeOf<LanguageAdapter['boundLocallyByFirstPart']>().toEqualTypeOf<true | undefined>();
    // Decision 338 (sprint J1, BMO-170 part 1): the adapter for one file, asked once per extract with
    // its root (JavaScript's binds the file's require names); absent, the adapter itself.
    expectTypeOf<LanguageAdapter['forFile']>().toEqualTypeOf<
      ((root: SyntaxNode) => LanguageAdapter) | undefined
    >();
    // Decision 278 (sprint 89d): Python's dotted-site checker, built once per file.
    expectTypeOf<LanguageAdapter['dottedFirstPartBound']>().toEqualTypeOf<
      ((root: SyntaxNode) => (node: SyntaxNode, name: string) => boolean) | undefined
    >();
    // N2 (BMO-196, decision 350): declaredGlobal, optional and additive; the walk-every-depth flag and
    // the definition parts hook. Was: FunctionScope without declaredGlobal; walksNestedBodies `true`.
    expectTypeOf<FunctionScope>().toEqualTypeOf<{
      readonly bound: readonly string[];
      readonly imported: readonly string[];
      readonly declaredGlobal?: readonly string[];
      readonly outside: readonly SyntaxNode[];
    }>();
    expectTypeOf<LanguageAdapter['walksNestedBodies']>().toEqualTypeOf<
      true | 'every-depth' | undefined
    >();
    expectTypeOf<LanguageAdapter['definitionParts']>().toEqualTypeOf<
      ((node: SyntaxNode) => readonly SyntaxNode[]) | undefined
    >();
    expectTypeOf<
      Extract<DeclarationInfo, { declares: 'TYPE_DECL' }>['headerErrors']
    >().toEqualTypeOf<readonly SyntaxNode[] | undefined>();
    // Controller decision 215: a damaged METHOD's or MEMBER's syntax errors, each one UNKNOWN.
    expectTypeOf<
      Extract<DeclarationInfo, { declares: 'METHOD' | 'MEMBER' }>['syntaxErrors']
    >().toEqualTypeOf<readonly SyntaxNode[] | undefined>();
    // Decision 126: a class's positional dotted-name bases, each a base ref site at its last segment.
    expectTypeOf<Extract<DeclarationInfo, { declares: 'TYPE_DECL' }>['bases']>().toEqualTypeOf<
      readonly BaseInfo[] | undefined
    >();
    // Decision 132: a base naming a builtin type carries its type SYMBOL's parts.
    // Loop 13 decision 617: a base read by another name than the code's carries the code's.
    expectTypeOf<BaseInfo>().toEqualTypeOf<{
      readonly nameParts: readonly string[];
      readonly nameNode: SyntaxNode;
      readonly written?: string;
      readonly builtin?: BuiltinTarget;
    }>();
    // Loop 13 decision 617: the SYMBOL of a class expression that a path names, and that path.
    expectTypeOf<
      Extract<DeclarationInfo, { declares: 'TYPE_DECL' }>['descriptors']
    >().toEqualTypeOf<readonly SymbolDescriptor[] | undefined>();
    expectTypeOf<NestedDeclaration['assigned']>().toEqualTypeOf<
      { readonly name: SyntaxNode; readonly path: readonly string[] } | undefined
    >();
    // Decision 134: a literal module-level `__all__`'s names, written as the MEMBER's all_names.
    expectTypeOf<Extract<DeclarationInfo, { declares: 'MEMBER' }>['allNames']>().toEqualTypeOf<
      readonly string[] | undefined
    >();
    // Loop 13 decision 587: a body that is one throw of an Error labelled SEAT:.
    expectTypeOf<Extract<DeclarationInfo, { declares: 'METHOD' }>['seatStub']>().toEqualTypeOf<
      true | undefined
    >();
    // BMO-134: an import statement's verdict is an ImportInfo, additive like CallInfo (decision 93).
    expectTypeOf<Exclude<ExpressionVerdict, CallInfo | ImportInfo>>().toEqualTypeOf<
      | { readonly emits: 'none'; readonly descend: 'transparent' }
      | { readonly emits: 'none'; readonly descend: 'stop' }
      // Decision 345 (BMO-175): walk these nodes in place of the node's named children.
      | {
          readonly emits: 'none';
          readonly descend: 'into';
          readonly walkInto: readonly SyntaxNode[];
        }
    >();
    expectTypeOf<ImportInfo>().toEqualTypeOf<{
      readonly emits: 'IMPORT';
      readonly sourceText: string;
      readonly importedNames: readonly string[];
      readonly alias?: string;
      readonly typeOnly: boolean;
      // Loop 13 decision 587: every specifier is written `type X`.
      readonly typeSpecifiersOnly?: true;
      readonly bindings: readonly ImportBindingInfo[];
      // BMO-221 (decisions 366, 376): a literal import() call, and the arguments after its specifier.
      readonly dynamic?: true;
      readonly walkInto?: readonly SyntaxNode[];
      // Issue 126: a JavaScript `require` that a function holds.
      readonly late?: true;
    }>();
    expectTypeOf<ImportBindingInfo>().toEqualTypeOf<{
      readonly nameNode: SyntaxNode;
      readonly nameParts: readonly string[];
      readonly binding: NonNullable<RefSite['importBinding']>;
      readonly exported: boolean;
      // Decision 278 (sprint 89d): a whole-module import written with `as`.
      readonly aliased?: true;
      // Issue 125: the name as the code has it, where the site's local is a `requiredName`.
      readonly written?: string;
    }>();
  });

  // Controller decision 193 (4): a METHOD body is a container too, for nested declarations only.
  it('classifies the direct children of a MODULE, a TYPE_DECL or a METHOD into the three declarations', () => {
    expectTypeOf<Parameters<LanguageAdapter['classify']>[1]>().toEqualTypeOf<ContainerKind>();
    expectTypeOf<ContainerKind>().toEqualTypeOf<'MODULE' | 'TYPE_DECL' | 'METHOD'>();
    expectTypeOf<DeclarationInfo['declares']>().toEqualTypeOf<'TYPE_DECL' | 'METHOD' | 'MEMBER'>();
  });

  it("uses the schema's own kind enums", () => {
    expectTypeOf<Extract<DeclarationInfo, { declares: 'TYPE_DECL' }>['kind']>().toEqualTypeOf<
      (typeof TYPE_DECL_KIND)[number]
    >();
    expectTypeOf<Extract<DeclarationInfo, { declares: 'METHOD' }>['kind']>().toEqualTypeOf<
      (typeof METHOD_KIND)[number]
    >();
    expectTypeOf<CallInfo['kind']>().toEqualTypeOf<(typeof CALL_KIND)[number]>();
  });

  it("a call's builtin is the external fqn's parts (U6a.2-4a, I11)", () => {
    expectTypeOf<CallInfo['builtin']>().toEqualTypeOf<BuiltinTarget | undefined>();
    // Loop 13 decision 587: the module a require.resolve or import.meta.resolve call names.
    expectTypeOf<CallInfo['resolvesModule']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<BuiltinTarget>().toEqualTypeOf<{
      readonly scheme: string;
      readonly package: string;
      readonly descriptors: readonly SymbolDescriptor[];
    }>();
  });
});

describe('ref sites speak the shared vocabulary', () => {
  it('RefKind and ResolutionReason are the 05-contracts shared_vocabulary lists', () => {
    expectTypeOf<RefKind>().toEqualTypeOf<
      'call' | 'import' | 'receiver' | 'receiver-type' | 'base' | 'reference' | 'type'
    >();
    expectTypeOf<ResolutionReason>().toEqualTypeOf<
      | 'no-definition'
      | 'receiver-unknown'
      | 'name-not-exported'
      | 'type-only-namespace'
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
      | 'external-root'
      | 'too-many-rows'
    >();
  });
});

describe('the sealed set (L-44; moved from @cpg/resolve, decision 88)', () => {
  it('cannot be built from an object literal: only sealExtractedFiles mints one', () => {
    const literal = { files: new Map<WorkspacePath, ExtractedFile>(), refSites: [] };
    expectTypeOf(literal).not.toExtend<ExtractedFileSet>();
    // @ts-expect-error the SEALED key is not exported, so no literal satisfies it
    assertType<ExtractedFileSet>(literal);
  });

  it('holds whole ExtractedFiles keyed by WorkspacePath', () => {
    expectTypeOf<
      ExtractedFileSet['files'] extends ReadonlyMap<infer K, infer V> ? [K, V] : never
    >().toEqualTypeOf<[WorkspacePath, ExtractedFile]>();
    expectTypeOf<ExtractedFileSet['refSites']>().toEqualTypeOf<ExtractedFile['refSites']>();
  });

  it('a resolve pass takes only a sealed set: "resolve while still walking" does not typecheck', () => {
    expectTypeOf<Parameters<ResolvePassEntry>[0]>().toEqualTypeOf<ExtractedFileSet>();
    expectTypeOf<readonly ExtractedFile[]>().not.toExtend<Parameters<ResolvePassEntry>[0]>();
  });

  it('sealing answers a set or the duplicate paths', () => {
    expectTypeOf<ReturnType<SealExtractedFiles>>().toEqualTypeOf<SealOutcome>();
    expectTypeOf<Parameters<SealExtractedFiles>[0]>().toEqualTypeOf<Iterable<ExtractedFile>>();
    expectTypeOf<Extract<SealOutcome, { kind: 'failed' }>['duplicatePaths']>().toEqualTypeOf<
      readonly string[]
    >();
  });
});
