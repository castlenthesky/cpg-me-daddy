// What a package.json names: PACKAGE, ENTRY and TARGET (its `exports` and `imports`, else its types and
// main), REDIRECT and SOURCE (from a build's output to the source it is written from), and the reverse
// question, whether a file is some package's entry.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from '../contract';
import type { JsonValue, TsConfigSettings, TsProjectConfig } from '../ts-project';
import {
  at,
  atCandidates,
  BARE,
  fileCandidates,
  fileOf,
  findRelative,
  type FindResult,
  joinRelative,
  NOT_FOUND,
  parentDir,
} from './specifier';

type JsonObject = { readonly [key: string]: JsonValue };

interface Nearest<T> {
  readonly dir: string;
  readonly value: T;
}

const LEAVES: ReadonlySet<string> = new Set(['.', '..', 'node_modules']);

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `exports` counts when truthy: TypeScript passes over `null`, `false`, `0` and `''`. */
export function truthy(value: JsonValue | undefined): boolean {
  return value !== undefined && value !== null && value !== false && value !== 0 && value !== '';
}

/** The map's entry for `dir`, else for its nearest ancestor (`''` the root). */
export function nearest<T>(map: ReadonlyMap<string, T>, dir: string): Nearest<T> | undefined {
  for (let current = dir; ; current = parentDir(current)) {
    const value = map.get(current);
    if (value !== undefined) return { dir: current, value };
    if (current === '') return undefined;
  }
}

/** What a build writes for a file ending `suffix` (class doc, SOURCE): which directory, and from what. */
interface OutputKind {
  readonly suffix: string;
  readonly declaration: boolean;
  readonly sources: readonly string[];
}

const OUTPUT_KINDS: readonly OutputKind[] = [
  { suffix: '.d.ts', declaration: true, sources: ['.ts', '.tsx'] },
  { suffix: '.d.mts', declaration: true, sources: ['.mts'] },
  { suffix: '.d.cts', declaration: true, sources: ['.cts'] },
  { suffix: '.js', declaration: false, sources: ['.ts', '.tsx'] },
  { suffix: '.mjs', declaration: false, sources: ['.mts'] },
  { suffix: '.cjs', declaration: false, sources: ['.cts'] },
];

/** The source stem of output stem `bare` under G's output directory (class doc, SOURCE); undefined: no answer. */
function sourceStem(
  bare: string,
  declaration: boolean,
  config: TsConfigSettings,
  dir: string,
): string | undefined {
  const outDir = declaration ? (config.declarationDir ?? config.outDir) : config.outDir;
  if (outDir === undefined) return bare;
  const common = config.rootDir ?? (config.composite === true ? dir : undefined);
  if (common === undefined) return undefined;
  if (outDir !== '' && !bare.startsWith(`${outDir}/`)) return undefined;
  const rest = outDir === '' ? bare : bare.slice(outDir.length + 1);
  return common === '' ? rest : `${common}/${rest}`;
}

/** SOURCE(P) (class doc): the one indexed source file TypeScript's build would write P from. */
function sourceOf(
  path: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): WorkspacePath | undefined {
  const kind = OUTPUT_KINDS.find((output) => path.endsWith(output.suffix));
  const governing = nearest(project.tsconfigs, parentDir(path));
  if (kind === undefined || governing?.value.kind !== 'tsconfig') return undefined;
  const config = governing.value;
  const stem = sourceStem(
    path.slice(0, path.length - kind.suffix.length),
    kind.declaration,
    config,
    governing.dir,
  );
  if (stem === undefined) return undefined;
  const extensions = !kind.declaration && config.jsxPreserve === true ? ['.ts'] : kind.sources;
  const sources = extensions
    .map((ext) => `${stem}${ext}`)
    .filter(isWorkspacePath)
    .filter(
      (source) =>
        definitions.isIndexed(source) &&
        nearest(project.tsconfigs, parentDir(source))?.dir === governing.dir,
    );
  return sources.length === 1 ? sources[0] : undefined;
}

/** REDIRECT(CANDIDATES) (class doc): the first candidate with a SOURCE is the module. */
function redirect(
  candidates: readonly string[],
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): FindResult | undefined {
  for (const candidate of candidates) {
    const source = sourceOf(candidate, project, definitions);
    if (source !== undefined) return { kind: 'found', file: source };
  }
  return undefined;
}

/** The text `text` has at a one-`*` pattern's `*` (maybe empty); undefined when it does not match. */
export function starCapture(pattern: string, text: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1 || pattern.includes('*', star + 1)) return undefined;
  const before = pattern.slice(0, star);
  const after = pattern.slice(star + 1);
  if (text.length < before.length + after.length) return undefined;
  if (!text.startsWith(before) || !text.endsWith(after)) return undefined;
  return text.slice(before.length, text.length - after.length);
}

function patternBase(key: string): number {
  return key.includes('*') ? key.indexOf('*') + 1 : key.length;
}

/** Node.js's key order: the longer text through the `*` (a `/` key whole), a `*` key, the longer. */
function outranks(next: string, current: string): boolean {
  if (patternBase(next) !== patternBase(current)) return patternBase(next) > patternBase(current);
  if (next.includes('*') !== current.includes('*')) return next.includes('*');
  return next.length > current.length;
}

/** TARGET's `./` string case (class doc): FILE(P), else REDIRECT over its candidates, then P itself. */
function fileTarget(
  path: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): FindResult {
  const found = fileOf(path, definitions);
  if (found.kind === 'found') return found;
  const candidates = /\.(?:js|mjs|cjs)$/.test(path)
    ? [...fileCandidates(path), path]
    : fileCandidates(path);
  return redirect(candidates, project, definitions) ?? found;
}

/** TARGET(V, STAR) (class doc), in package directory `dir`, matching the keys in `conditions`. */
function targetOf(
  value: JsonValue | undefined,
  star: string,
  imports: boolean,
  dir: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
): FindResult {
  if (typeof value === 'string') {
    if (!value.startsWith('./')) {
      return imports && !value.startsWith('../') && !value.startsWith('/') ? BARE : NOT_FOUND;
    }
    const parts = [...value.split('/').slice(1), ...star.split('/')];
    if (parts.some((part) => LEAVES.has(part))) return NOT_FOUND;
    const joined = joinRelative(dir, value.replaceAll('*', star));
    if (joined === undefined) return NOT_FOUND;
    return fileTarget(joined.join('/'), project, definitions);
  }
  const options = Array.isArray(value)
    ? value
    : isJsonObject(value)
      ? Object.entries(value).flatMap(([key, option]) => (conditions.has(key) ? [option] : []))
      : [];
  for (const option of options) {
    const found = targetOf(option, star, imports, dir, project, definitions, conditions);
    if (found.kind !== 'not-found') return found;
  }
  return NOT_FOUND;
}

/** ENTRY(D, MAP, K, KIND) (class doc); `imports` when MAP is an `imports` field. */
export function resolveEntry(
  dir: string,
  map: JsonObject,
  key: string,
  imports: boolean,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
): FindResult {
  if (!key.includes('*') && !key.endsWith('/') && Object.hasOwn(map, key)) {
    return targetOf(map[key], '', imports, dir, project, definitions, conditions);
  }
  let best: string | undefined;
  let capture = '';
  for (const pattern of Object.keys(map)) {
    const folder = !pattern.includes('*') && pattern.endsWith('/') && key.startsWith(pattern);
    const text = folder ? '' : starCapture(pattern, key);
    if (text === undefined || (best !== undefined && !outranks(pattern, best))) continue;
    [best, capture] = [pattern, text];
  }
  if (best === undefined) return NOT_FOUND;
  return best.endsWith('/')
    ? BARE
    : targetOf(map[best], capture, imports, dir, project, definitions, conditions);
}

/** An `exports` value as an ENTRY map (PACKAGE, class doc); undefined: BARE. */
function exportMap(value: JsonValue | undefined): JsonObject | undefined {
  if (typeof value === 'string' || Array.isArray(value)) return { '.': value };
  if (!isJsonObject(value)) return undefined;
  const dotted = Object.keys(value).filter((key) => key.startsWith('.')).length;
  if (dotted === 0) return { '.': value };
  return dotted === Object.keys(value).length ? value : undefined;
}

/** PACKAGE(D, SUB) (class doc). A JavaScript importer declines every one (J5): the site carries no mode. */
export function resolvePackage(
  dir: string,
  sub: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
  js = false,
): FindResult {
  if (js) return BARE;
  const entry = project.packageJsons.get(dir);
  if (entry === undefined || entry.kind !== 'package') return BARE;
  if (truthy(entry.exports)) {
    const map = exportMap(entry.exports);
    return map === undefined
      ? BARE
      : resolveEntry(dir, map, sub, false, project, definitions, conditions);
  }
  if (sub !== '.') return at(dir, sub.slice(2), definitions);
  const declared = entry.typings ?? entry.types ?? entry.main;
  if (declared !== undefined) {
    const found = at(dir, declared, definitions);
    if (found.kind === 'found') return found;
    const joined = joinRelative(dir, declared)?.join('/');
    const candidates = [
      ...atCandidates(dir, declared),
      ...(joined !== undefined && /\.(?:js|mjs|cjs)$/.test(joined) ? [joined] : []),
    ];
    const redirected = redirect(candidates, project, definitions);
    if (redirected !== undefined) return redirected;
  }
  return at(dir, '.', definitions);
}

/** A path with no extension; and the same below its first folder, where a build keeps what it has of it. */
const stemOf = (path: string): string => path.replace(/^\.\//, '').replace(/(?:\.[^./]+)+$/, '');

const belowOf = (stem: string): string => stem.replace(/^[^/]+\//, '');

/**
 * Whether a package.json names `file` as its package's entry, so that code outside the workspace may import
 * it; a pattern of `exports` names what it gives for the file's own path. An entry that is no indexed file is
 * built from one: the first that ends as the entry's path does, below its first folder or a later one
 * (`dist/esm/a/b.js`, `src/a/b.ts`), or an `index`. When no file does, it may be built from any.
 */
export function isPackageEntry(
  file: WorkspacePath,
  project: TsProjectConfig | undefined,
  definitions: DefinitionLookup,
): boolean {
  if (project === undefined) return false;
  const own = nearest(project.packageJsons, parentDir(file))?.dir;
  return [...project.packageJsons].some(([dir, entry]) => {
    if (entry.kind !== 'package') return dir === own;
    const { exports: map, typings, types, main } = entry;
    const mapped = truthy(map) ? JSON.stringify(map).match(/(?<=")\.\/[^"]*(?="(?!:))/g) : ['.'];
    // A relative import of the package's folder goes by `main` whatever `exports` says.
    const named = [typings, types, main].flatMap((target) => target ?? []);
    const listed = main === undefined || truthy(map) ? [...(mapped ?? []), ...named] : named;
    const base = dir === '' ? '' : `${dir}/`;
    const stem = file.startsWith(base) ? stemOf(file.slice(base.length)) : '';
    const folder = /^[^/]+\//.exec(stem)?.[0] ?? '';
    const below = stem.slice(folder.length);
    const find = (target: string): FindResult => {
      const near = findRelative(dir, target, definitions, project, true);
      const path = joinRelative(dir, target)?.join('/') ?? '';
      return near.kind === 'not-found' ? fileTarget(path, project, definitions) : near;
    };
    return listed.some((pattern) => {
      const whole = stemOf(pattern);
      const end = whole.replace(/^.*\*/, '');
      // One with no extension may give styles, so it names code only where the paths agree.
      const isCode = /\.[cm]?[jt]sx?$/.test(pattern) && below.endsWith(end);
      const isBuilt = dir === own && (folder === '' || !whole.startsWith(folder));
      const alike = isCode
        ? below.slice(0, below.length - end.length)
        : starCapture(belowOf(whole), below);
      const star = starCapture(whole, stem) ?? (isBuilt ? alike : undefined);
      if (pattern.includes('*') && star === undefined) return false;
      const target = pattern.replaceAll('*', star ?? '');
      const found = find(target);
      if (found.kind === 'found') return found.file === file;
      if (found.kind !== 'not-found' || target === '.' || dir !== own) return false;
      const parts = stemOf(target).split('/');
      const source = parts
        .flatMap((_part, i) => {
          const tail = parts.slice(Math.min(i + 1, parts.length - 1)).join('/');
          return [find(`./${folder}${tail}`), find(`./${tail}`)];
        })
        .find((one) => one.kind === 'found');
      return source === undefined || source.file === file || /(?:^|\/)index$/.test(stem);
    });
  });
}
