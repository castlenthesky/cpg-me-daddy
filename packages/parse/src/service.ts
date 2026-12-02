// ParseService on the native parser (BMO-154 unit 2; controller decision 180): the Rust tree-sitter
// addon (native.ts) parses, with every grammar compiled in. SEAT until the implementation lands.
// SEAT: retain/releaseDocument (the retained-tree cache, I25/I26). No caller exists yet, so both throw.
import type { GrammarSource, LanguageRegistry, ParseService } from './contract';
import type { NativeParser } from './native';

/** Reading `root` from a released handle is a caller bug (I24), one of the two throws C-PARSE allows. */
export class HandleReleasedError extends Error {
  constructor(key: string) {
    super(`ParseHandle for ${key} was released; its tree is gone`);
    this.name = 'HandleReleasedError';
  }
}

export interface ParseServiceOptions {
  /** Frozen by the composition root before it is handed here. */
  readonly registry: LanguageRegistry;
  /**
   * RETIRED (BMO-154 unit 2): grammars are compiled into the native addon, so this source is accepted
   * and never called. It stays optional so callers written before the switch compile unchanged.
   */
  readonly source?: GrammarSource;
  /**
   * The folder holding the native addon, NATIVE_ADDONS' file for this host (C-PARSE Q1, stop-list 192;
   * the VS Code extension names the folder of its install that `bun run compile` copies it into).
   * Handed to `loadParser` as it is: a relative or empty folder is refused there, never resolved
   * against the cwd (I10). Absent: `<the folder of @cpg/parse's package.json>/native/dist`, where
   * `bun run build:native` writes it, found by `require.resolve('@cpg/parse/package.json')` (the
   * package anchor, as I11's): never `__dirname`, the repo root or the cwd.
   */
  readonly runtimeDir?: string;
  /**
   * Loads the parser from the folder. Default: `(dir) => loadNativeParser({ dir })`. A test passes a
   * stand-in to fail the load, or to change the ABI range or a grammar's facts.
   */
  readonly loadParser?: (dir: string) => NativeParser;
}

const seat = (): never => {
  throw new Error('SEAT: ParseService on the native parser (BMO-154 unit 2)');
};

/**
 * The ParseService over the native parser. Every failure is an outcome, never a throw (C-PARSE may_not;
 * the two throws are HandleReleasedError and AbiNotReadyError).
 *
 * The runtime, started by the first `ensureReady` or `parse` and shared by promise (I16):
 * 1. `parser = loadParser(dir)`, `dir` being runtimeDir or the package anchor; then the addon file's
 *    bytes (`parser.file`) are read once, for provenance's sha256. Anything thrown on the way (a
 *    NativeParserLoadError for an unsupported host, a relative or empty folder or a failed load; the
 *    anchor not resolving; the file not readable) is `runtime-unavailable` whose message carries the
 *    thrown message (NativeParserLoadError's names the addon file). It is not memoised (I15): the next
 *    call starts again, and once the cause is fixed the same service parses.
 * 2. The ABI gate (abi.ts createAbiGate) opens when that resolves; its range is `parser.abiRange`. A
 *    range the gate calls unreadable is `abi-unreadable`, not memoised (I13, I15).
 *
 * Each registered language's grammar, loaded once by promise per language (I16), forgotten on failure
 * (I15). After the runtime and the range, `stats().grammarLoads` counts the attempt, then:
 * - `parser.grammar(id)` undefined: `grammar-unavailable`, naming the addon file and the language;
 * - its abiVersion outside the range (checkGrammarAbi): `abi-out-of-range`, the reason after the file;
 * - any of its four facts differing from the registration's `compiled`: `grammar-rejected`, naming the
 *   language, the crate and version, and each differing fact with the expected and reported values;
 * - the service disposed meanwhile: `disposed`.
 * Otherwise it is loaded, and `provenance()` gains its entry, in load order: packageName and
 * packageVersion the registration's crate and crateVersion, wasmFile the addon file's name, origin its
 * absolute path, bytesSha256 the sha256 of its bytes, abiVersion as the addon reports it, abiSupported
 * the range.
 *
 * `parse({ key, text, language })`: `disposed` after dispose; the language is `language`, else the
 * key's extension (registry.languageForPath); none, or one the registry lacks, is
 * `unsupported-language` (I6); a grammar that fails to load is its error with the key added. Then
 * `parser.parse(id, text)`: undefined, or a throw, is `no-tree` naming the language. A tree is a live
 * handle (I24): `root` the tree's root (HandleReleasedError after release), rootType and hasError the
 * root's, rootTypeMismatch when rootType differs from the registration's rootNodeType, `diagnostics()`
 * counting ERROR and MISSING nodes and the share of characters inside ERROR nodes (HandleReleasedError
 * after release), and an idempotent `release()` that releases the tree. No file is opened while parsing
 * (I19, I20).
 *
 * `dispose()` releases every live handle, reports how many there were, forgets every grammar and the
 * parser, and makes every later call `disposed`. `stats()`: live handles, 0 cached trees, grammarLoads,
 * 0 debug dumps.
 */
export function createParseService(_options: ParseServiceOptions): ParseService {
  return {
    ensureReady: seat,
    parse: seat,
    retain() {
      throw new Error(
        'SEAT: the retained-tree cache (C-PARSE I25/I26) lands with its first caller',
      );
    },
    releaseDocument() {
      throw new Error(
        'SEAT: the retained-tree cache (C-PARSE I25/I26) lands with its first caller',
      );
    },
    provenance: seat,
    stats: seat,
    dispose: seat,
  };
}
