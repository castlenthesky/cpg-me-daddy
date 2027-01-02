// C-RESOLVE: the resolver seam, types only. What runs lives beside it: U6c.1a's chain, null,
// definition lookup and applyResolutions, and the LSP transport (src/lsp/); python-path is U6c.1b,
// the LSP driver U8, the VS Code host accelerator an optional link.
//
// Types only, enforced by check-deps rule `contract-types-only`: the only imports are statement-level
// `import type` / `export type` from @cpg/model and this contract's own topics, and the emitted JS is
// empty. The precise resolver calls the host's definition provider, and no host SDK is importable under
// packages/**, so the real implementation is forced to live in an app and arrive through this seam.
// Everything on this side is plain node, so a fake resolver can drive the hard part (definition location
// -> stable symbol id) with no host running.
//
// Ported from archive 21754b4:packages/cpg-generator/src/resolve.ts with C-RESOLVE's five amendments
// (ResolveBatch, capabilities, status(), ResolveContext, +5 reasons), DQ-02 paths (WorkspacePath)
// and readonly on every field.
//
// The extract-shaped types this seam consumes (EdgeElement, ExtractedFileSet and its SEALED brand) live in
// @cpg/extract (controller decision 88); apply.ts and lookup.ts import them from there.
//
// The types live by topic in contract/*.ts (loop 13 decision 554). This file re-exports every one of them
// and declares none: import a type from here, and add a new one to its topic and to the list below.

export type { RefPosition, RefKind, ResolutionReason } from './contract/ref-vocabulary';
export type {
  ImportBindingRef,
  LookupImportBinding,
  ModuleExport,
  ModuleExports,
} from './contract/module-bindings';
export type {
  LookupPythonClassEntry,
  LookupPythonClasses,
  LookupPythonReach,
  LookupPythonValueType,
  LookupPythonVariable,
  LookupPythonClass,
  LookupPythonBase,
  LookupPythonDecorator,
  LookupPythonMember,
} from './contract/python';
export type {
  JsdocReceiver,
  LookupTypeArgument,
  LookupTypeBuiltin,
  RefSite,
} from './contract/ref-site';
export type {
  DefinitionSite,
  ResolutionStatus,
  ResolutionTarget,
  Resolution,
} from './contract/resolution';
export type {
  DefinitionLookup,
  LookupAugmentation,
  LookupTypeBases,
  LookupDeclaredReturn,
  LookupTypeMember,
} from './contract/lookup';
export type {
  CancellationLike,
  ResolveBudget,
  ResolveContext,
  ResolverWorkspace,
  ResolverCapabilities,
  BackendState,
  ResolverError,
  ResolverStatus,
  ResolveDiagnostics,
  ResolveBatch,
  ModuleQuestion,
  ResolveReport,
  Resolver,
} from './contract/resolver';
export type { ProcessHost, SubprocessHandle } from './contract/process';
