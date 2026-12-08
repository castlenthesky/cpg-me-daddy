// BMO-186 (controller decisions 347a, 347b): the extraction build stamp. Every replace-file carries
// the stamp (C-STORE INV-30), so a stored FILE written by another build is never
// revision-unchanged and the next index or watch start rewrites it. Derived at run time from the code that is there, never a
// hand-bumped constant: a stamp a build step writes goes stale whenever something builds without it.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { ParseService } from '@cpg/parse';
import { EngineError } from './falkor-session';

/** Where `codeLines` found the engine's code. */
export interface CodeLines {
  /** `package`: the @cpg closure beside node_modules; `bundle`: the files beside a bundled engine. */
  readonly mode: 'package' | 'bundle';
  /** One `<label> <sha256 hex of the file's bytes>` per hashed file, sorted by code unit. */
  readonly lines: readonly string[];
}

const sha256 = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const fileLine = (label: string, path: string): string => `${label} ${sha256(readFileSync(path))}`;

const stampError = (what: string, cause?: unknown): EngineError =>
  new EngineError(
    { kind: 'engine-rejected', message: `extraction build: ${what}` },
    cause === undefined ? undefined : { cause },
  );
/** An EngineError as it is; anything else wrapped as the stamp's own. */
const asStampError = (error: unknown): EngineError =>
  error instanceof EngineError
    ? error
    : stampError(error instanceof Error ? error.message : String(error), error);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A package.json's name and its `dependencies` keys. */
function readManifest(path: string): {
  readonly name: unknown;
  readonly dependencies: readonly string[];
} {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(manifest)) throw stampError(`${path} is not a JSON object`);
  const dependencies = manifest['dependencies'];
  return {
    name: manifest['name'],
    dependencies: isRecord(dependencies) ? Object.keys(dependencies) : [],
  };
}

function nearestManifest(selfFile: string): string {
  let dir = dirname(selfFile);
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) return manifest;
    const parent = dirname(dir);
    if (parent === dir) throw stampError(`no package.json at or above ${selfFile}`);
    dir = parent;
  }
}

/** Every `.js` file at any depth under `dir`, as paths relative to it joined with `/`. */
function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return jsFiles(join(dir, entry.name)).map((path) => `${entry.name}/${path}`);
    }
    return entry.name.endsWith('.js') ? [entry.name] : [];
  });
}

/** One line per `.js` file under `dir`, labelled `<prefix>/<path>`; none is a refusal. */
function jsLines(dir: string, prefix: string): string[] {
  const files = jsFiles(dir);
  if (files.length === 0) throw stampError(`no .js file under ${dir}`);
  return files.map((path) => fileLine(`${prefix}/${path}`, join(dir, path)));
}

/** The package-mode lines: the engine's `@cpg/*` closure, depth first, each name once. */
function closureLines(engineManifest: string): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  const visit = (name: string, manifestPath: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    lines.push(
      fileLine(`${name}/package.json`, manifestPath),
      ...jsLines(join(dirname(manifestPath), 'dist'), `${name}/dist`),
    );
    const require = createRequire(manifestPath);
    for (const dependency of readManifest(manifestPath).dependencies) {
      if (!dependency.startsWith('@cpg/')) continue;
      visit(dependency, require.resolve(`${dependency}/package.json`));
    }
  };
  visit('@cpg/engine', engineManifest);
  return lines;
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
export function codeLines(selfFile: string): CodeLines {
  // REAL
  try {
    const manifest = nearestManifest(selfFile);
    const mode = readManifest(manifest).name === '@cpg/engine' ? 'package' : 'bundle';
    const lines =
      mode === 'package'
        ? closureLines(manifest)
        : [...jsLines(dirname(selfFile), 'bundle'), fileLine('bundle/package.json', manifest)];
    return { mode, lines: lines.toSorted(byCodeUnit) };
  } catch (error) {
    throw asStampError(error);
  }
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
export async function grammarLines(
  service: Pick<ParseService, 'ensureReady' | 'provenance'>,
  languages: readonly string[],
): Promise<string[]> {
  // REAL
  const errors = await service.ensureReady(languages);
  const loaded = service.provenance();
  return languages.map((language) => {
    const error = errors.find((candidate) => candidate.language === language);
    if (error !== undefined) return `grammar ${language} unavailable ${error.code}`;
    const entry = loaded.find((candidate) => candidate.language === language);
    if (entry === undefined) return `grammar ${language} unavailable not-loaded`;
    const version = entry.packageVersion ?? '-';
    return `grammar ${language} ${entry.packageName} ${version} ${entry.wasmFile} ${entry.bytesSha256}`;
  });
}

/** The stamp: the sha256 hex of the lines sorted by code unit, each followed by `\n`, as UTF-8. */
export function buildStamp(lines: readonly string[]): string {
  // REAL
  return sha256(
    lines
      .toSorted(byCodeUnit)
      .map((line) => `${line}\n`)
      .join(''),
  );
}

/**
 * The running engine's own module file (`__filename`): dist/build-stamp.js in an installed package,
 * src/build-stamp.ts under vitest, the bundle file when a bundler inlined the engine.
 */
export const STAMP_MODULE: string = __filename;

/**
 * The code lines per `selfFile`, kept for the process: a process runs the code it loaded, so every
 * engine it makes stamps that code, even one made after the files on disk changed (a second engine
 * reading again would stamp code it does not run, and a later index would skip those FILEs as
 * revision-unchanged: V1 gate finding).
 */
const processCode = new Map<string, readonly string[]>();

/** `codeLines(selfFile).lines`, read on the first call that succeeds and kept for the process. */
function codeOfProcess(selfFile: string): readonly string[] {
  let code = processCode.get(selfFile);
  if (code === undefined) {
    code = codeLines(selfFile).lines;
    processCode.set(selfFile, code);
  }
  return code;
}

// This engine's own code is read on the tick after this module loads (controller decision 347c): a
// CommonJS require is synchronous, so by then the host's whole static module graph is loaded, every
// covered @cpg module with it, and the read describes the code the process runs. No covered module
// loads lazily after it (tools/build-stamp-loaded.test.mjs). A failure here is not kept: the first
// extractBuild call reads again and rejects loudly with it.
process.nextTick(() => {
  try {
    codeOfProcess(STAMP_MODULE);
  } catch {
    // read again, loudly, on the first call
  }
});

/**
 * The engine's default `extractBuild`. Each call resolves `buildStamp([...code, ...grammar])`:
 * `code` is `codeLines(selfFile).lines`, read once per process for each `selfFile` and shared by
 * every extractBuild the process makes (for `STAMP_MODULE`, on the tick after this module loads,
 * once the process's static module graph is loaded; else on the first call that succeeds; a failed
 * read is tried again on the next call); `grammar` is
 * `await grammars()`, asked on every call, so a parser that loads after a failed start moves the
 * stamp. Rejects with an EngineError, kind `engine-rejected`, message starting
 * `extraction build: `, when either throws (codeLines' own EngineError as it is).
 */
export function createExtractBuild(
  grammars: () => Promise<readonly string[]>,
  selfFile: string = STAMP_MODULE,
): () => Promise<string> {
  // REAL
  return async () => {
    try {
      const code = codeOfProcess(selfFile);
      return buildStamp([...code, ...(await grammars())]);
    } catch (error) {
      throw asStampError(error);
    }
  };
}
