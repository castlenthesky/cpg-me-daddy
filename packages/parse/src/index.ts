// @cpg/parse. REAL: the language registry, ParseService over web-tree-sitter, the ABI gate, the
// grammar-dir locator, and the native parser (BMO-154 unit 1: the Rust tree-sitter addon's loader and
// its SyntaxNode adapter; no runtime caller until unit 2 moves ParseService onto it). SEAT: the
// retained-tree cache (ParseService.retain / releaseDocument throw until a caller exists).
export type * from './contract';
export { AbiNotReadyError } from './abi';
export type { ParserRuntime } from './abi';
export { resolveGrammarDir } from './grammar-dir';
export { loadNativeParser, NATIVE_ADDONS, NativeParserLoadError } from './native';
export type { NativeLoadFailure, NativeParser, NativeParserOptions, NativeTree } from './native';
export type { NativeSyntaxNode } from './native-node';
export { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';
export { createParseService, HandleReleasedError } from './service';
export type { ParseServiceOptions } from './service';
