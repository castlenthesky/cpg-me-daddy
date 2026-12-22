// From a path or a relative specifier to an indexed file: the extensions, the candidates in the order they
// are tried, and the operations RELATIVE, AT and FILE, each specified above its function.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from '../contract';
import type { TsProjectConfig } from '../ts-project';

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;

/** A JavaScript file (sprint 9J, controller decision 407): these four, after the TypeScript four. */
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const;

const KNOWN_EXTENSIONS = [
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.mjs',
  '.mts',
  '.cjs',
  '.cts',
  '.ts',
  '.js',
  '.tsx',
  '.jsx',
  '.json',
] as const;

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

export type FindResult =
  | { readonly kind: 'found'; readonly file: WorkspacePath }
  | { readonly kind: 'external'; readonly builtin: boolean }
  | { readonly kind: 'bare' }
  | { readonly kind: 'non-code' }
  | { readonly kind: 'not-found' };

function isTypeScriptFile(filePath: WorkspacePath): boolean {
  return TS_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

export function isJavaScriptFile(filePath: WorkspacePath): boolean {
  return JS_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

/** ts-path looks at a TypeScript or JavaScript file; every other extension is no-resolver (J1). */
export function isLookedAtFile(filePath: WorkspacePath): boolean {
  return isTypeScriptFile(filePath) || isJavaScriptFile(filePath);
}

/**
 * JS(E) (RELATIVE; J2): tsc's JavaScript extensions after the TypeScript candidates, in order.
 * E is the extension `candidatesFor` reads.
 */
function jsExtensions(ext: string): readonly string[] {
  switch (ext) {
    case '.js':
    case '.ts':
    case '.d.ts':
      return ['.js', '.jsx'];
    case '.jsx':
    case '.tsx':
      return ['.jsx', '.js'];
    case '.mjs':
    case '.mts':
    case '.d.mts':
      return ['.mjs'];
    case '.cjs':
    case '.cts':
    case '.d.cts':
      return ['.cjs'];
    default:
      return [];
  }
}

export function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function subExtensions(ext: string): readonly string[] {
  switch (ext) {
    case '.mjs':
    case '.mts':
    case '.d.mts':
      return ['.mts', '.d.mts'];
    case '.cjs':
    case '.cts':
    case '.d.cts':
      return ['.cts', '.d.cts'];
    case '.json':
      return ['.d.json.ts'];
    case '.tsx':
    case '.jsx':
      return ['.tsx', '.ts', '.d.ts'];
    case '.ts':
    case '.d.ts':
    case '.js':
      return ['.ts', '.tsx', '.d.ts'];
    default:
      return [`.d${ext}.ts`];
  }
}

export function joinRelative(dir: string, specifier: string): readonly string[] | undefined {
  const segments = dir === '' ? [] : dir.split('/');
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments;
}

function candidatesFor(
  dir: string,
  specifier: string,
  lastPart: string,
  namesDir: boolean,
): readonly string[] {
  const segments = joinRelative(dir, specifier);
  if (segments === undefined) return [];
  const base = segments.join('/');
  const candidates: string[] = [];
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1) {
      const ext = KNOWN_EXTENSIONS.find((known) => base.endsWith(known)) ?? lastPart.slice(dot);
      const stem = base.slice(0, base.length - ext.length);
      for (const sub of subExtensions(ext)) {
        candidates.push(`${stem}${sub}`);
      }
    }
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.d.ts`);
  }
  const indexPrefix = base === '' ? 'index' : `${base}/index`;
  candidates.push(`${indexPrefix}.ts`, `${indexPrefix}.tsx`, `${indexPrefix}.d.ts`);
  return candidates;
}

/** The first of `candidates` that is indexed. */
function firstIndexed(
  candidates: readonly string[],
  definitions: DefinitionLookup,
): FindResult | undefined {
  const file = candidates.filter(isWorkspacePath).find((path) => definitions.isIndexed(path));
  return file === undefined ? undefined : { kind: 'found', file };
}

/**
 * RELATIVE(D, R) (BMO-267 and BMO-249): the file R names from directory D, a file before a
 * folder, TypeScript's extensions before JavaScript's. `inFolder`: R is what a folder's package.json
 * names, whose own folder's package.json is not read.
 *
 * - RELATIVE(D, R): the first indexed file of, P, E and stem as in AT (Node.js's CommonJS algorithm,
 *   https://nodejs.org/api/modules.html#all-together, after TypeScript's own candidates):
 *   - unless R names a directory: AT's candidates of R as a file; then stem + each of JS(E); then
 *     P + `.js`, P + `.jsx`. JS(E): `.js .ts .d.ts` -> `.js .jsx`; `.jsx .tsx` -> `.jsx .js`; `.mjs
 *     .mts .d.mts` -> `.mjs`; `.cjs .cts .d.cts` -> `.cjs`. Node adds neither `.mjs` nor `.cjs`;
 *   - what RELATIVE(P, T) finds for each T of the `typings`, `types` and `main` that P's
 *     `packageJsons` entry has, in that order, less a trailing `/`, this step left out
 *     (LOAD_AS_DIRECTORY; `exports` is read for a package name alone);
 *   - P + `/index.ts`, `/index.tsx`, `/index.d.ts`, `/index.js`, `/index.jsx`.
 *   None indexed: NON-CODE or not found, as in AT.
 */
export function findRelative(
  dir: string,
  rel: string,
  definitions: DefinitionLookup,
  project: TsProjectConfig | undefined,
  inFolder = false,
): FindResult {
  const { lastPart, namesDir } = lastPartOf(rel);
  const dot = namesDir ? -1 : lastPart.lastIndexOf('.');
  const isCode = dot === -1 || CODE_EXTENSIONS.has(lastPart.slice(dot));
  const none: FindResult = isCode ? NOT_FOUND : { kind: 'non-code' };
  const path = joinRelative(dir, rel)?.join('/');
  if (path === undefined) return none;
  const typed = candidatesFor(dir, rel, lastPart, namesDir);
  const files = namesDir ? [] : typed.slice(0, -3);
  const file = firstIndexed(files, definitions);
  if (file !== undefined) return file;
  if (!namesDir) {
    const script =
      indexedJs(dir, rel, lastPart, definitions) ??
      firstIndexed([`${path}.js`, `${path}.jsx`], definitions);
    if (script !== undefined) return script;
  }
  const folder = inFolder ? undefined : project?.packageJsons.get(path);
  if (folder?.kind === 'package') {
    for (const main of [folder.typings, folder.types, folder.main]) {
      if (main === undefined) continue;
      const found = findRelative(path, main.replace(/\/+$/, ''), definitions, project, true);
      if (found.kind === 'found') return found;
    }
  }
  const prefix = path === '' ? 'index' : `${path}/index`;
  const index = firstIndexed([...typed.slice(-3), `${prefix}.js`, `${prefix}.jsx`], definitions);
  return index ?? none;
}

/**
 * The first indexed stem + JS(E), E and stem as `candidatesFor` computes them (J2). Undefined when
 * none is indexed, so AT's non-code tail still answers.
 */
function indexedJs(
  dir: string,
  rel: string,
  lastPart: string,
  definitions: DefinitionLookup,
): FindResult | undefined {
  const segments = joinRelative(dir, rel);
  if (segments === undefined) return undefined;
  const base = segments.join('/');
  const dot = lastPart.lastIndexOf('.');
  if (dot === -1) return undefined;
  const ext = KNOWN_EXTENSIONS.find((known) => base.endsWith(known)) ?? lastPart.slice(dot);
  const stem = base.slice(0, base.length - ext.length);
  for (const sub of jsExtensions(ext)) {
    const candidate = `${stem}${sub}`;
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) {
      return { kind: 'found', file: candidate };
    }
  }
  return undefined;
}

/** R's last `/`-separated part, and whether R names a directory (that part is empty, `.` or `..`). */
function lastPartOf(rel: string): { readonly lastPart: string; readonly namesDir: boolean } {
  const slash = rel.lastIndexOf('/');
  const lastPart = slash === -1 ? rel : rel.slice(slash + 1);
  return { lastPart, namesDir: lastPart === '' || lastPart === '.' || lastPart === '..' };
}

/** AT(D, R)'s candidates, in the order AT tries them. */
export function atCandidates(dir: string, rel: string): readonly string[] {
  const { lastPart, namesDir } = lastPartOf(rel);
  return candidatesFor(dir, rel, lastPart, namesDir);
}

/**
 * AT(D, R): sprint 86's candidates, from directory D.
 *
 * - AT(D, R), the module relative path R names from directory D, TypeScript 5.9's `moduleResolution:
 *   bundler` restricted to TypeScript and declaration files: P is D joined with R, empty and `.`
 *   segments dropped and `..` popping one (popping above the workspace root: no candidate). Unless R
 *   names a directory (its last `/`-separated part is empty, `.` or `..`):
 *   - when P's last segment holds a `.`: its extension E is the first of `.d.ts .d.mts .d.cts .mjs
 *     .mts .cjs .cts .ts .js .tsx .jsx .json` that P ends with, else the text from its last `.`;
 *     stem + each of SUB(E), stem being P without E;
 *   - then P + `.ts`, P + `.tsx`, P + `.d.ts`.
 *   Then P + `/index.ts`, `/index.tsx`, `/index.d.ts` (`index.*` when P is the root). The first
 *   candidate that is a WorkspacePath and `isIndexed` holds is the module M.
 *   SUB: `.mjs .mts .d.mts` -> `.mts .d.mts`; `.cjs .cts .d.cts` -> `.cts .d.cts`; `.json` ->
 *   `.d.json.ts`; `.tsx .jsx` -> `.tsx .ts .d.ts`; `.ts .d.ts .js` -> `.ts .tsx .d.ts`; any other E
 *   -> `.d<E>.ts`.
 *   No candidate indexed: NON-CODE (controller decision 206.2) when R's last `/`-separated part is
 *   not empty, `.` or `..`, holds a `.`, and the text from its last `.` is not a code extension
 *   (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`; so `.json`, `.css`, `.svg`); else not found.
 */
export function at(dir: string, rel: string, definitions: DefinitionLookup): FindResult {
  const { lastPart, namesDir } = lastPartOf(rel);
  for (const candidate of candidatesFor(dir, rel, lastPart, namesDir)) {
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) {
      return { kind: 'found', file: candidate };
    }
  }
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1 && !CODE_EXTENSIONS.has(lastPart.slice(dot))) {
      return { kind: 'non-code' };
    }
  }
  return { kind: 'not-found' };
}

export const NOT_FOUND: FindResult = { kind: 'not-found' };
export const BARE: FindResult = { kind: 'bare' };

export function parentDir(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

function indexed(path: string, definitions: DefinitionLookup): FindResult {
  return isWorkspacePath(path) && definitions.isIndexed(path)
    ? { kind: 'found', file: path }
    : NOT_FOUND;
}

/** FILE(P)'s candidates in order: P alone for a TypeScript extension, else stem + SUB(E). */
export function fileCandidates(path: string): readonly string[] {
  if (TS_EXTENSIONS.some((ext) => path.endsWith(ext))) return [path];
  const last = path.slice(path.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  if (dot === -1) return [];
  const ext = KNOWN_EXTENSIONS.find((known) => path.endsWith(known)) ?? last.slice(dot);
  return subExtensions(ext).map((sub) => `${path.slice(0, path.length - ext.length)}${sub}`);
}

/**
 * FILE(P): the first indexed of its candidates; none: NON-CODE or not found.
 *
 * FILE(P): P ending `.ts`, `.tsx`, `.mts` or `.cts`: P when indexed, else not found. Else when P's
 * last segment holds a `.`: the first indexed stem + SUB(E) (E and stem as AT reads them); none:
 * NON-CODE when E is not a code extension (AT's list), else not found. Else not found.
 */
export function fileOf(path: string, definitions: DefinitionLookup): FindResult {
  for (const candidate of fileCandidates(path)) {
    const found = indexed(candidate, definitions);
    if (found.kind === 'found') return found;
  }
  if (TS_EXTENSIONS.some((ext) => path.endsWith(ext))) return NOT_FOUND;
  const last = path.slice(path.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  if (dot === -1) return NOT_FOUND;
  const ext = KNOWN_EXTENSIONS.find((known) => path.endsWith(known)) ?? last.slice(dot);
  return CODE_EXTENSIONS.has(ext) ? NOT_FOUND : { kind: 'non-code' };
}
