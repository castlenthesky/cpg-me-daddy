// @cpg/parse. REAL: the language registry, ParseService over the native parser (BMO-154: the Rust
// tree-sitter addon's loader and its SyntaxNode adapter, unit 1; ParseService on it, unit 2), the ABI
// gate, and the grammar-dir locator (no runtime caller since sprint 82). SEAT: the retained-tree cache
// (ParseService.retain / releaseDocument throw until a caller exists).
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './contract';
export { AbiNotReadyError } from './abi';
export type { ParserRuntime } from './abi';
export { resolveGrammarDir } from './grammar-dir';
export { loadNativeParser, NATIVE_ADDONS, NativeParserLoadError } from './native';
export type {
  NativeAbiRange,
  NativeGrammarFacts,
  NativeLoadFailure,
  NativeParser,
  NativeParserOptions,
  NativeTree,
} from './native';
export type { NativeSyntaxNode } from './native-node';
export { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';
export { createParseService, HandleReleasedError } from './service';
export type { ParseServiceOptions } from './service';
