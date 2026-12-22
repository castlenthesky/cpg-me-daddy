// C-PARSE (docs/outline/05-contracts.yaml): text in, a live syntax tree out. Types only, enforced by
// check-deps rule `contract-types-only`. REAL: the registry (registry.ts), the ParseService over the
// native addon (service.ts; BMO-154 unit 2), the ABI gate (abi.ts), the grammar-dir locator
// (grammar-dir.ts, with no runtime caller since sprint 82). SEAT: the retained-tree cache
// (ParseService.retain / releaseDocument). RETIRED at runtime: GrammarSource (grammars are compiled in).
//
// Shapes the contract names but does not spell out (RegisterOutcome, GrammarBytesOutcome,
// GrammarDirOutcome, ParserStats, the per-code ParseError fields) are decided here.

import type { WorkspacePath } from '@cpg/model';

/** 0-based row, UTF-16 code-unit column. */
export interface SyntaxPoint {
  readonly row: number;
  readonly column: number;
}

/** The read-only view of a tree node that EXTRACT walks. `text` is never truncated (I21). */
export interface SyntaxNode {
  readonly type: string;
  readonly startPosition: SyntaxPoint;
  readonly endPosition: SyntaxPoint;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly namedChildren: readonly SyntaxNode[];
  childForFieldName(name: string): SyntaxNode | null;
  readonly text: string;
  /**
   * Decision 327: tree-sitter's own flag, true when this subtree holds an ERROR or a MISSING node,
   * anonymous ones included. Both runtimes give it; optional so that a test fake need not. Extract's
   * copy carries the same line (decision 88 pins the two identical).
   */
  readonly hasError?: boolean;
}

export type LanguageId = string;
export type DocumentKey = WorkspacePath;

/**
 * The wasm grammar a compiled-in grammar is held equal to (BMO-154 unit 2): the equivalence suite's
 * oracle. ParseService never reads it, and nothing at run time looks for it: cpg doctor's `parser`
 * check, which replaced its grammar-dir check in sprint 82, loads the addon. Never a filesystem path.
 */
export interface GrammarRef {
  readonly packageName: string;
  /**
   * The folder within the package that holds `wasmFile`, relative to its package.json's directory:
   * `wasm` when absent (@vscode/tree-sitter-wasm's layout), `''` for the package's own directory
   * (tree-sitter-c-sharp, decision NET-1).
   */
  readonly dir?: string;
  readonly wasmFile: string;
}

/**
 * The grammar compiled into the native addon for a language (BMO-154 unit 2): build-time facts. Before
 * it parses with a grammar, ParseService asks the addon for its facts and refuses the grammar when any
 * differs (grammar-rejected), so a crate bumped in packages/parse/native/Cargo.toml without this
 * record fails loudly instead of parsing with a grammar nobody checked.
 */
export interface CompiledGrammar {
  /** The Rust crate compiled in, as Cargo.toml names it (`tree-sitter-python`). */
  readonly crate: string;
  /** Its exact version, as Cargo.toml pins it (`0.25.0`). */
  readonly crateVersion: string;
  readonly abiVersion: number;
  readonly nodeKindCount: number;
  readonly fieldCount: number;
  readonly parseStateCount: number;
}

export interface LanguageRegistration {
  readonly id: LanguageId;
  readonly grammar: GrammarRef;
  readonly compiled: CompiledGrammar;
  /** The root node type a correctly routed file parses to (`module`, `program`). */
  readonly rootNodeType: string;
  /** Lower case, leading dot. */
  readonly extensions: readonly string[];
}

export type RegisterOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'frozen' }
  | { readonly ok: false; readonly reason: 'duplicate-id'; readonly id: LanguageId }
  | {
      readonly ok: false;
      readonly reason: 'extension-claimed';
      readonly extension: string;
      readonly by: LanguageId;
    };

export interface LanguageRegistry {
  register(registration: LanguageRegistration): RegisterOutcome;
  /** Called once by the composition root. Afterwards register() returns `frozen`. */
  freeze(): void;
  readonly frozen: boolean;
  get(id: LanguageId): LanguageRegistration | undefined;
  /** Case-insensitive; accepts `.py` or `py`. No aliasing, no default (I6). */
  languageForExtension(extension: string): LanguageId | undefined;
  /** By the basename's last extension only: no shebang sniffing, no content inspection. */
  languageForPath(path: string): LanguageId | undefined;
  ids(): readonly LanguageId[];
}

export type GrammarBytesOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly origin: string }
  | { readonly ok: false; readonly message: string };

/**
 * RETIRED at runtime (BMO-154 unit 2): grammars are compiled into the native addon, so no grammar bytes
 * reach the parser and ParseService never calls a GrammarSource. The type remains for
 * ParseServiceOptions.source, which is accepted and ignored so callers written before the switch
 * compile. Was: the ONLY byte channel into the parser. Implemented by the host; never throws.
 */
export interface GrammarSource {
  load(ref: GrammarRef): Promise<GrammarBytesOutcome>;
  describe(): string;
}

/** Which rule chose the grammar directory (C-PARSE I11), on success and on failure alike. */
export type GrammarDirVia = 'explicit' | 'CPG_GRAMMAR_DIR' | 'package-anchor';

/** `dir` is always absolute. A failure names the rule that failed; it never falls through to the next. */
export type GrammarDirOutcome =
  | { readonly ok: true; readonly dir: string; readonly via: GrammarDirVia }
  | { readonly ok: false; readonly via: GrammarDirVia; readonly message: string };

export interface GrammarDirRequest {
  readonly packageName: string;
  /** The package anchor's folder within the package (GrammarRef.dir): `wasm` when absent. */
  readonly dir?: string;
  readonly explicit?: string;
  /** The host's environment, injected: the locator never reads `process.env` (I10). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The host's `require.resolve(`${pkg}/package.json`)`. May throw when the package is absent. */
  resolvePackageJson(pkg: string): string;
}

/**
 * explicit > CPG_GRAMMAR_DIR > package anchor (I11). Consults no __dirname, repo root or cwd (I10). Since
 * BMO-154 unit 2 it never feeds ParseService, and since sprint 82 (cpg doctor's `parser` check replaced
 * its grammar-dir check) nothing at run time calls it.
 */
export type GrammarDirResolver = (request: GrammarDirRequest) => GrammarDirOutcome;

/** One loaded grammar (BMO-154 unit 2: compiled into the native addon). */
export interface GrammarProvenance {
  readonly language: LanguageId;
  /** The crate compiled in (CompiledGrammar.crate). */
  readonly packageName: string;
  /** Its version (CompiledGrammar.crateVersion). */
  readonly packageVersion?: string;
  /** The file name of the addon the grammar is compiled into (NATIVE_ADDONS). The name is historical. */
  readonly wasmFile: string;
  /** The addon file's absolute path. */
  readonly origin: string;
  /** sha256 of the addon file's bytes, which hold the runtime and every grammar (I33, I34). */
  readonly bytesSha256: string;
  /** As the addon reports it. */
  readonly abiVersion: number;
  /** The addon's runtime range. */
  readonly abiSupported: { readonly minCompatible: number; readonly languageVersion: number };
}

export interface ParseRequest {
  readonly key: DocumentKey;
  readonly text: string;
  /** Omitted: route by the key's extension. */
  readonly language?: LanguageId;
}

export type ParseErrorCode =
  | 'unsupported-language'
  | 'grammar-unavailable'
  | 'grammar-rejected'
  | 'abi-unreadable'
  | 'abi-out-of-range'
  | 'runtime-unavailable'
  | 'no-tree'
  /**
   * BMO-176: the parse was still running at its budget (ParseServiceOptions.parseBudgetMs, default
   * PARSE_BUDGET_MS) and was cancelled. A per-file code, never a load failure, never memoised.
   */
  | 'timeout'
  | 'disposed';

export interface ParseError {
  readonly code: ParseErrorCode;
  /** Names the cause. grammar-unavailable names the addon file and the language. */
  readonly message: string;
  readonly language?: LanguageId;
  readonly key?: DocumentKey;
}

/** A syntax error is `ok: true` with `hasError: true` (I22). */
export type ParseOutcome =
  | { readonly ok: true; readonly handle: ParseHandle }
  | { readonly ok: false; readonly error: ParseError };

export interface ParseDiagnostics {
  readonly errorNodeCount: number;
  readonly missingNodeCount: number;
  /** Characters inside ERROR nodes over total characters, 0..1. */
  readonly errorSpanRatio: number;
}

export interface ParseHandle {
  readonly key: DocumentKey;
  readonly language: LanguageId;
  /** Throws HandleReleasedError after release() (I24). */
  readonly root: SyntaxNode;
  readonly rootType: string;
  readonly hasError: boolean;
  /** rootType differs from the registration's rootNodeType. */
  readonly rootTypeMismatch: boolean;
  readonly released: boolean;
  diagnostics(): ParseDiagnostics;
  /** Idempotent. */
  release(): void;
}

/** Finite by construction: an unbounded cache is unrepresentable (I25). */
export interface TreeCachePolicy {
  readonly maxRetainedTrees: number;
}

export interface ParserStats {
  readonly liveHandles: number;
  readonly cachedTrees: number;
  readonly grammarLoads: number;
  readonly debugDumpsWritten: number;
}

export interface ParseService {
  ensureReady(ids: readonly LanguageId[]): Promise<readonly ParseError[]>;
  parse(request: ParseRequest): Promise<ParseOutcome>;
  retain(key: DocumentKey): void;
  releaseDocument(key: DocumentKey): void;
  provenance(): readonly GrammarProvenance[];
  stats(): ParserStats;
  dispose(): { readonly leakedHandles: number; readonly cachedTreesReleased: number };
}
