export { DEFAULT_EXCLUDES, DEFAULT_INCLUDES, DEFAULT_MAX_FILE_SIZE_BYTES } from './walker/defaults';
export { createGitignoreRules, GITIGNORE_FILE_NAME } from './walker/gitignore';
export type { GitignoreRules } from './walker/gitignore';
export { trackedIgnored } from './walker/tracked';
export type { AskGit, TrackedIgnored } from './walker/tracked';
export { compileMatcher } from './walker/glob';
export type { PathMatcher } from './walker/glob';
export { walkWorkspace } from './walker/walker';
export type {
  UnreadablePath,
  WalkedDirectory,
  WalkedFile,
  WalkOptions,
  WalkResult,
  WalkStats,
} from './walker/walker';
export { filesystemTier } from './walker/filesystem-tier';
export type { FilesystemTier } from './walker/filesystem-tier';
export { createEngine, defaultResolvers } from './engine';
export type { EngineConfig, EngineDeps, EngineSink } from './engine';
export { createParcelWatchBackend } from '@cpg/watch';
export { EngineError, engineFailureOf, isNotWhole } from './falkor-session';
export type { EngineStoreSettings, OpenFalkor } from './falkor-session';
export type { DoctorProbes } from './doctor';
export {
  bundledBasedpyright,
  createBasedpyright,
  createTy,
  isFileSync,
  locateBasedpyright,
  locateTy,
  locateTypescript,
  nodeProcessHost,
} from './checker';
export type { CheckerLinkOptions, CheckerLocation, TyAsk, TyLinkOptions } from './checker';
export { tyFinder } from './ty/find';
export {
  CHECK_BUDGET_MS,
  createPythonValidator,
  fileSyntaxError,
  judgePython,
  locateCpython,
  MAX_FAILURES,
  START_BUDGET_MS,
  summarizeValidity,
  UV_BUDGET_MS,
  validateFiles,
  WORKER_SOURCE,
} from './python-validity';
export type {
  CheckOutcome,
  FileJudgement,
  Judgement,
  LocatePython,
  PythonLocation,
  PythonValidator,
  ValidatedFiles,
} from './python-validity';
export {
  filesystemReconciliation,
  identityInvariants,
  idUniqueness,
  renderReconciliation,
  revisionReconciliation,
  unavailableCheck,
  worstState,
} from './verify';
export type {
  AdmittedPath,
  AdmittedRevision,
  GraphFile,
  GraphRevision,
  IdentityGraph,
  RenderObservation,
  RenderReconciliationInput,
} from './verify';
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './port';
export {
  CONFIG_DEFAULTS,
  CONFIG_PRECEDENCE,
  ConfigError,
  resolveConfig,
  toCpgConfigInput,
} from './config/resolve';
export {
  CONFIG_FILE_NAME,
  configFileLayer,
  parseConfigFile,
  stringifyConfigFile,
} from './config/file';
export type { CpgConfigFile } from './config/file';
export { discoverConfigFile } from './config/discover';
export { analyze } from './analyze/analyze';
export { analyzeWorkspace } from './outside-names';
export type { AnalyzeWorkspaceOptions } from './outside-names';
export { compareFindings } from './analyze/graph';
export { alwaysRaises } from './analyze/always-raises';
export { centrality } from './analyze/centrality';
export { community } from './analyze/community';
export { communityMap } from './analyze/community-map';
export { undeclaredDependencies, unusedDependencies } from './analyze/dependencies';
export { duplicateDefinitions } from './analyze/duplicate-definition';
export { unusedFunctions } from './analyze/unused-function';
export { hiddenConditions } from './analyze/cd-depth';
export { complexFunctions } from './analyze/complexity';
export { louvain, modularity } from './analyze/louvain';
export { constantConditions } from './analyze/constant-condition';
export { hubs } from './analyze/hub';
export { importCycles } from './analyze/import-cycle';
export { sizeSmells } from './analyze/size';
export { unreachableCode } from './analyze/unreachable-code';
export { ANALYZE_DEFAULTS } from './analyze/types';
export { unresolvedImports } from './analyze/unresolved-import';
export type {
  AnalyzeConfig,
  AnalyzeResult,
  AnalyzeRuleId,
  CentralitySettings,
  CommunitySettings,
  Finding,
  CallerConfidence,
  CalleeConfidence,
  CallsConfidence,
  FindingConfidence,
  FindingCoverage,
  FindingSeverity,
  HubSettings,
  RuleOutcome,
  RuleSettings,
  SizeSettings,
  SkippedTally,
} from './analyze/types';
// The graph read as an impact question: path_between's search (C-MCP I-33), shared with `cpg impact`.
export { callIndexOf, followAliases, resolveTarget } from './reach/calls';
export type { CallEdge, CallIndex, CallSite, ResolvedTarget, Target } from './reach/calls';
export { frontierOf } from './reach/frontier';
export { entryNotReady, fileNotReady, indexOf } from './reach/graph-index';
export type { Declaration, FileEntry, GraphIndex } from './reach/graph-index';
export {
  familiesOf,
  groupImpact,
  impactRowsOf,
  moduleDeclarations,
  reachOf,
  sampleText,
  unreadableIn,
} from './reach/impact';
export type { ImpactRow, ImpactTuple, Reach } from './reach/impact';
export {
  cmp,
  cmpPos,
  endpointOf,
  isStale,
  methodOf,
  nodeView,
  parseRange,
  pathIndexOf,
  qualifiedName,
} from './reach/path-index';
export type { PathIndex, PathNode, PayloadNode, Rng } from './reach/path-index';
export { str } from './util';
export {
  admittedRows,
  depthLimited,
  PATH_LAYERS,
  PATH_MAX_VISITED,
  search,
  STATEMENT,
  stepsOf,
} from './reach/steps';
export type { PathLayer, Step } from './reach/steps';
export { changeSeeds, declarationAt, declarationsNamed, impactOf } from './reach/change-impact';
export type {
  ChangedLine,
  ChangeSeeds,
  FileChange,
  ImpactReport,
  ImpactRowView,
  NamedDeclaration,
  UseSite,
} from './reach/change-impact';
