// SEAT (BMO-154 unit 1, sprint 67 RED; controller decisions 171, 172d-f, 175): the loader for the
// Rust tree-sitter addon (packages/parse/native) and the parser over it. No runtime caller yet: unit 2
// puts ParseService on it. Two platforms only (decision 170) and no fallback: any other host gets a
// NativeParserLoadError. It is thrown only here, outside ParseService; unit 2 maps it to
// runtime-unavailable at the ParseService boundary.
import type { LanguageId } from './contract';
import type { NativeSyntaxNode } from './native-node';

/** The addon file `bun run build:native` writes for each supported `${platform}-${arch}`. */
export const NATIVE_ADDONS: Readonly<Record<string, string>> = {}; // SEAT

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

/** One parsed file. Its nodes read a table the next parse may reuse once `release` is called. */
export interface NativeTree {
  readonly root: NativeSyntaxNode;
  /** Idempotent. Reading this tree's nodes afterwards is a caller bug, as after tree.delete(). */
  release(): void;
}

export interface NativeParser {
  /** The LanguageIds the addon has a grammar for. */
  readonly languages: readonly LanguageId[];
  /** undefined when the addon has no grammar for `language`. A syntax error is still a tree. */
  parse(language: LanguageId, source: string): NativeTree | undefined;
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

/**
 * Loads the addon for this host from `dir` and returns the parser over it. Never falls back:
 * - a host not in NATIVE_ADDONS: `unsupported-platform`, before anything is loaded;
 * - a relative or empty `dir`: `not-absolute`, before anything is loaded;
 * - `load(<dir>/<file>)` throws (the cause kept), or answers anything but an object whose
 *   languages, kinds, fields, parse and fill are functions: `load-failed`, naming the file.
 *
 * The parser keeps one table buffer and lends it to a parse while no unreleased tree holds it; a
 * parse while it is held gets a buffer of its own. A larger file grows it.
 */
export function loadNativeParser(_options: NativeParserOptions): NativeParser {
  throw new Error('SEAT: the native parser lands with BMO-154 unit 1');
}
