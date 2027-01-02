// C-EXTRACT: parse tree in, graph elements out, per file, with zero cross-file knowledge. Types only
// (check-deps rule `contract-types-only`: statement-level `import type` / `export type` from @cpg/model and
// this contract's own topics alone, so the emitted JS is empty). What runs lives beside it: U6a.2-2's front
// door, builder, digests, seal and the walker's MODULE tier, and U6a.2-3's Pass A declarations; Pass B
// calls, imports and ref sites are U6a.2-4.
//
// Controller decision 88 (owner delegation, 2026-11-26): this file owns FileOwnedLabel, PropertyValue,
// EndpointRef, EdgeElement and the ExtractedFileSet brand, moved out of @cpg/resolve. `SyntaxNode` is
// C-PARSE's shape and `RefSite` is C-RESOLVE's, declared again here because a contract may import only
// @cpg/model; apps/cli/src/contracts-agree.test-d.ts pins each copy to its owner both ways.
//
// The types live by topic in contract/*.ts (loop 13 decision 551). This file re-exports every one of them
// and declares none: import a type from here, and add a new one to its topic and to the list below.

export type { SyntaxPoint, SyntaxNode, GrammarId } from './contract/syntax';
export type {
  FileOwnedLabel,
  Tier,
  ExtractRequest,
  PropertyValue,
  NodeElement,
  SymbolElement,
  EndpointRef,
  EdgeElement,
} from './contract/elements';
export type {
  RefKind,
  ResolutionReason,
  BuiltinReceiver,
  TypeArgument,
} from './contract/ref-vocabulary';
export type { JsdocReceiver, RefSite } from './contract/ref-site';
export type {
  ExtractedFile,
  FileAugmentation,
  TypeBases,
  DeclaredReturn,
  TypeMember,
  ModuleExport,
  ModuleExports,
} from './contract/extracted-file';
export type {
  PythonClasses,
  PythonGivesBack,
  PythonLocalImport,
  PythonReach,
  PythonValueType,
  PythonVariable,
  PythonRename,
  PythonClass,
  PythonClassBase,
  PythonDecorator,
  PythonClassMember,
  FloorForm,
  PythonFloor,
} from './contract/python';
export type {
  ExtractErrorCode,
  ExtractOutcome,
  Disposition,
  ConstructGap,
  CoverageManifest,
  Extractor,
} from './contract/outcome';
export type {
  TypeDeclKind,
  MethodKind,
  CallKind,
  ContainerKind,
  ParamInfo,
  TypeDeclInfo,
  BaseInfo,
  MethodInfo,
  HeldMethod,
  ParameterProperty,
  MemberInfo,
  DeclarationInfo,
  ArgInfo,
  CallInfo,
  BuiltinTarget,
  ImportBindingInfo,
  ImportInfo,
  ExpressionVerdict,
  NestedDeclaration,
  NameFrame,
  ParameterList,
  FunctionScope,
  ScopeBinding,
  ClassScope,
  ImportFallback,
  BuiltinReach,
  ThisAliases,
  ThisParts,
} from './contract/adapter-info';
export type { LanguageAdapter } from './contract/adapter';
export type {
  ExtractedFileSet,
  SealOutcome,
  SealExtractedFiles,
  ResolvePassEntry,
} from './contract/seal';
