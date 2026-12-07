// REAL (BMO-154 units 1–2; controller decisions 171, 172d-f, 175, 180): the loader for the Rust
// tree-sitter addon (packages/parse/native) and the parser over it. ParseService (service.ts) runs on
// it. Two platforms only (decision 170) and no fallback: any other host gets a NativeParserLoadError,
// thrown only here and mapped to runtime-unavailable at the ParseService boundary.
import { isAbsolute, join } from 'node:path';
import type { LanguageId } from './contract';
import { NativeTable, STRIDE, type NativeGrammar, type NativeSyntaxNode } from './native-node';

/** The addon file `bun run build:native` writes for each supported `${platform}-${arch}`. */
export const NATIVE_ADDONS: Readonly<Record<string, string>> = {
  'linux-x64': 'cpg_parse.linux-x64-gnu.node',
  'darwin-arm64': 'cpg_parse.darwin-arm64.node',
};

export type NativeLoadFailure = 'unsupported-platform' | 'not-absolute' | 'load-failed';

/** Why the addon could not be loaded. The message names the host and the supported platforms. */
export class NativeParserLoadError extends Error {
  constructor(
    readonly reason: NativeLoadFailure,
    /** `${platform}-${arch}` of the host. */
    readonly platform: string,
    detail: string,
    options?: ErrorOptions,
  ) {
    const supported = Object.keys(NATIVE_ADDONS).join(', ');
    super(`cpg native parser on ${platform} (supported: ${supported}): ${detail}`, options);
    this.name = 'NativeParserLoadError';
  }
}

/**
 * REAL (BMO-176; controller decision 340, C2 Q2): every parse's budget, in milliseconds on the
 * parsing thread. A constant, not a config key (C4, decision 340c, kept it at 1000). Measured on the
 * addon at d34e135 (best of 3): the slowest file of the cpg repo 11.1 ms, of yggdrasil 6.5 ms; a 2 MiB
 * TypeScript file (the walk's cap) 184 ms clean, 324 ms char-deleted, but 6.3 s with a `{` every 499
 * chars (1.7 s at 1 MiB): such a heavily damaged file of about 1 MiB or more becomes an error FILE
 * (timeout), not a damaged one. A livelocked parse (tree-sitter#5997: 90 s on one TSX line) costs a
 * save at most this, under watch's 2 s (C-WATCH budget_boundary T2_T3).
 */
export const PARSE_BUDGET_MS = 1000;

/**
 * REAL (BMO-176): a parse still running `budgetMs` after it began, cancelled. The tree-sitter parser
 * was reset, so the next parse starts fresh. The message is `the <language> parse passed its
 * <budgetMs> ms budget`: no elapsed time and no offset, the same on every machine.
 */
export class NativeParseTimeoutError extends Error {
  constructor(
    readonly language: LanguageId,
    readonly budgetMs: number,
  ) {
    super(`the ${language} parse passed its ${String(budgetMs)} ms budget`);
    this.name = 'NativeParseTimeoutError';
  }
}

/**
 * A compiled-in grammar's build-time facts, as the addon reports them from tree-sitter's `Language`
 * (lib.rs `grammar`). @cpg/parse's registry holds the facts it expects (LanguageRegistration.compiled).
 */
export interface NativeGrammarFacts {
  readonly abiVersion: number;
  readonly nodeKindCount: number;
  readonly fieldCount: number;
  readonly parseStateCount: number;
}

/**
 * The runtime's ABI range as the addon reports it (lib.rs `abiRange`): tree-sitter's compiled-in
 * MIN_COMPATIBLE_LANGUAGE_VERSION and LANGUAGE_VERSION, its first and second numbers, read once at load
 * and passed on unchecked (undefined where the addon answered fewer than two). ParseService validates
 * them through its ABI gate (abi.ts), which calls anything but two positive integers abi-unreadable.
 */
export interface NativeAbiRange {
  readonly minCompatible: number | undefined;
  readonly languageVersion: number | undefined;
}

/** One parsed file. Its nodes read a table the next parse may reuse once `release` is called. */
export interface NativeTree {
  readonly root: NativeSyntaxNode;
  /** Idempotent. Reading this tree's nodes afterwards is a caller bug, as after tree.delete(). */
  release(): void;
}

export interface NativeParser {
  /** The addon file loaded: `<dir>/<NATIVE_ADDONS[host]>`, absolute. */
  readonly file: string;
  /** The LanguageIds the addon has a grammar for. */
  readonly languages: readonly LanguageId[];
  /** The runtime's ABI range, read from the addon once at load. */
  readonly abiRange: NativeAbiRange;
  /**
   * `language`'s compiled-in grammar facts, asked of the addon on every call (a caller memoises), or
   * undefined, without asking the addon, when `language` is not one of `languages`.
   */
  grammar(language: LanguageId): NativeGrammarFacts | undefined;
  /**
   * undefined when the addon has no grammar for `language`. A syntax error is still a tree. Each of
   * its nodes answers `toString()` with the addon's `sexp(language, source, row)`.
   *
   * BMO-176: the addon is asked `parse(language, source, budgetMs)`, `budgetMs` defaulting to
   * PARSE_BUDGET_MS. When it answers 0 rows (a tree always has its root, so 0 means it cancelled the
   * parse at the budget and reset its parser), this throws NativeParseTimeoutError(language,
   * budgetMs), asks the addon nothing more (no fill) and lends no table: the shared table stays free
   * for the next parse.
   */
  parse(language: LanguageId, source: string, budgetMs?: number): NativeTree | undefined;
}

export interface NativeParserOptions {
  /** The folder holding the addon: absolute, never resolved against the cwd (as runtimeDir, I10). */
  readonly dir: string;
  /** Defaults to the host's `process.platform` and `process.arch`. */
  readonly platform?: string;
  readonly arch?: string;
  /** Loads the file. Defaults to Node's `require`. */
  readonly load?: (file: string) => unknown;
}

interface NativeAddon {
  languages(): string[];
  kinds(languageId: string): string[];
  fields(languageId: string): string[];
  grammar(languageId: string): number[];
  abiRange(): number[];
  /**
   * lib.rs `parse`: the row count of the tree it now holds, or 0 when the parse was still running
   * `budgetMs` after it began: then tree-sitter's progress callback cancelled it, the parser was
   * reset, and no tree is held.
   */
  parse(languageId: string, source: string, budgetMs: number): number;
  fill(table: Uint32Array): number[];
  sexp(languageId: string, source: string, row: number): string;
}

const ADDON_EXPORTS = [
  'languages',
  'kinds',
  'fields',
  'grammar',
  'abiRange',
  'parse',
  'fill',
  'sexp',
];
const INITIAL_POOL_LEN = 1 << 16;

function isNativeAddon(value: unknown): value is NativeAddon {
  if (typeof value !== 'object' || value === null) return false;
  return ADDON_EXPORTS.every((name) => typeof Reflect.get(value, name) === 'function');
}

/**
 * Loads the addon for this host from `dir` and returns the parser over it. Never falls back:
 * - a host not in NATIVE_ADDONS: `unsupported-platform`, before anything is loaded;
 * - a relative or empty `dir`: `not-absolute`, before anything is loaded;
 * - `load(<dir>/<file>)` throws (the cause kept), or answers anything but an object whose
 *   languages, kinds, fields, grammar, abiRange, parse, fill and sexp are functions: `load-failed`,
 *   naming the file.
 *
 * The parser keeps one table buffer and lends it to a parse while no unreleased tree holds it; a
 * parse while it is held gets a buffer of its own. A larger file grows it.
 */
export function loadNativeParser({
  dir,
  platform = process.platform,
  arch = process.arch,
  load = require,
}: NativeParserOptions): NativeParser {
  const host = `${platform}-${arch}`;
  const addonFile = Object.hasOwn(NATIVE_ADDONS, host) ? NATIVE_ADDONS[host] : undefined;
  if (addonFile === undefined) {
    throw new NativeParserLoadError(
      'unsupported-platform',
      host,
      `no native addon is built for ${host}`,
    );
  }
  if (!isAbsolute(dir)) {
    throw new NativeParserLoadError(
      'not-absolute',
      host,
      `addon directory must be an absolute path, got '${dir}'`,
    );
  }

  const file = join(dir, addonFile);
  let loaded: unknown;
  try {
    loaded = load(file);
  } catch (cause) {
    throw new NativeParserLoadError('load-failed', host, `${file}: ${String(cause)}`, { cause });
  }
  if (!isNativeAddon(loaded)) {
    throw new NativeParserLoadError(
      'load-failed',
      host,
      `${file}: addon must export functions ${ADDON_EXPORTS.join(', ')}`,
    );
  }

  const addon = loaded;
  const languages: readonly LanguageId[] = addon.languages();
  const [minCompatible, languageVersion] = addon.abiRange();
  const abiRange: NativeAbiRange = { minCompatible, languageVersion };
  const supported = new Set<LanguageId>(languages);
  const grammars = new Map<LanguageId, NativeGrammar>();
  let pool = new Uint32Array(INITIAL_POOL_LEN);
  let poolFree = true;

  function grammarFor(language: LanguageId): NativeGrammar {
    let grammar = grammars.get(language);
    if (grammar === undefined) {
      const kinds = addon.kinds(language);
      const fieldIds = new Map<string, number>();
      for (const [id, name] of addon.fields(language).entries()) {
        if (name !== '') fieldIds.set(name, id);
      }
      grammar = { kinds, fieldIds };
      grammars.set(language, grammar);
    }
    return grammar;
  }

  return {
    file,
    languages,
    abiRange,
    grammar(language: LanguageId): NativeGrammarFacts | undefined {
      if (!supported.has(language)) return undefined;
      const [abiVersion = 0, nodeKindCount = 0, fieldCount = 0, parseStateCount = 0] =
        addon.grammar(language);
      return { abiVersion, nodeKindCount, fieldCount, parseStateCount };
    },
    parse(
      language: LanguageId,
      source: string,
      budgetMs: number = PARSE_BUDGET_MS,
    ): NativeTree | undefined {
      if (!supported.has(language)) return undefined;
      const grammar = grammarFor(language);
      const rows = addon.parse(language, source, budgetMs);
      if (rows === 0) throw new NativeParseTimeoutError(language, budgetMs);
      const need = rows * STRIDE;
      const usesPool = poolFree;
      let table: Uint32Array;
      if (usesPool) {
        if (pool.length < need) {
          let size = pool.length;
          while (size < need) size *= 2;
          pool = new Uint32Array(size);
        }
        table = pool;
      } else {
        table = new Uint32Array(need);
      }
      const overrides = addon.fill(table);
      if (usesPool) poolFree = false;
      const nativeTable = new NativeTable(source, table, grammar, overrides, (row) =>
        addon.sexp(language, source, row),
      );
      let released = false;
      return {
        root: nativeTable.node(0),
        release() {
          if (released) return;
          released = true;
          if (table === pool) poolFree = true;
        },
      };
    },
  };
}
