// BMO-186 (controller decisions 347a, 347b): the extraction build stamp. Every replace-file carries
// the stamp (C-STORE INV-30), so a stored FILE written by another build is never
// revision-unchanged and the next index or watch start rewrites it. Derived at run time from the code that is there, never a
// hand-bumped constant: a stamp a build step writes goes stale whenever something builds without it.

import type { ParseService } from '@cpg/parse';

/** Where `codeLines` found the engine's code. */
export interface CodeLines {
  /** `package`: the @cpg closure beside node_modules; `bundle`: the files beside a bundled engine. */
  readonly mode: 'package' | 'bundle';
  /** One `<label> <sha256 hex of the file's bytes>` per hashed file, sorted by code unit. */
  readonly lines: readonly string[];
}

/**
 * The stamp's code lines for an engine whose own module file is `selfFile`. The nearest
 * `package.json` at or above `selfFile`'s directory decides the mode:
 *
 * - package mode, when its `name` is `@cpg/engine`: for each package in the engine's `@cpg/*`
 *   closure (the engine, then every `dependencies` key starting `@cpg/` of each package reached,
 *   each resolved from the manifest that names it, as node resolves `<name>/package.json`; a package
 *   once), the line `<name>/package.json <sha>` and one line `<name>/<path> <sha>` per `.js` file
 *   under its `dist` directory at any depth (`<path>` relative to the package directory, joined
 *   with `/`). No other file counts: not `.d.ts`, `.map` or `.tsbuildinfo`.
 * - bundle mode, otherwise (a bundler inlined the engine): one line `bundle/<path> <sha>` per `.js`
 *   file at any depth under `selfFile`'s directory (`<path>` relative to it, joined with `/`), and
 *   `bundle/package.json <sha>` for that nearest package.json.
 *
 * No absolute path appears in a line, so the same code at two paths gives the same lines. Throws an
 * EngineError, kind `engine-rejected`, its message starting `extraction build: `, when no
 * package.json is at or above `selfFile`, a package in the closure has no `dist` directory or no
 * `.js` file under it, bundle mode finds no `.js` file, or any file cannot be read or resolved.
 */
export function codeLines(_selfFile: string): CodeLines {
  // SEAT (BMO-186)
  throw new Error('SEAT: codeLines (BMO-186)');
}

/**
 * The stamp's grammar lines: what the parse service actually loaded. Awaits
 * `service.ensureReady(languages)` once, then reads `service.provenance()`, and gives one line per
 * entry of `languages`, in that order:
 *
 * - `grammar <language> unavailable <code>` when ensureReady answered an error naming the language
 *   (its code), or `grammar <language> unavailable not-loaded` when it did not but provenance() has
 *   no entry for it;
 * - else `grammar <language> <packageName> <packageVersion, or - when absent> <wasmFile>
 *   <bytesSha256>` from that entry. `origin` (an absolute path) is never used.
 */
export function grammarLines(
  _service: Pick<ParseService, 'ensureReady' | 'provenance'>,
  _languages: readonly string[],
): Promise<string[]> {
  // SEAT (BMO-186)
  return Promise.reject(new Error('SEAT: grammarLines (BMO-186)'));
}

/** The stamp: the sha256 hex of the lines sorted by code unit, each followed by `\n`, as UTF-8. */
export function buildStamp(_lines: readonly string[]): string {
  // SEAT (BMO-186)
  throw new Error('SEAT: buildStamp (BMO-186)');
}

/**
 * The running engine's own module file (`__filename`): dist/build-stamp.js in an installed package,
 * src/build-stamp.ts under vitest, the bundle file when a bundler inlined the engine.
 */
export const STAMP_MODULE: string = __filename;

/**
 * The engine's default `extractBuild`. Each call resolves `buildStamp([...code, ...grammar])`:
 * `code` is `codeLines(selfFile).lines`, read on the first call that succeeds and kept for the
 * process (a failed read is tried again on the next call); `grammar` is `await grammars()`, asked on
 * every call, so a parser that loads after a failed start moves the stamp. Rejects with an
 * EngineError, kind `engine-rejected`, message starting `extraction build: `, when either throws
 * (codeLines' own EngineError as it is).
 */
export function createExtractBuild(
  _grammars: () => Promise<readonly string[]>,
  _selfFile: string = STAMP_MODULE,
): () => Promise<string> {
  // SEAT (BMO-186)
  return () => Promise.reject(new Error('SEAT: createExtractBuild (BMO-186)'));
}
