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

/** What a build writes for a file ending `suffix` (SOURCE): which directory, and from what. */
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

/** The source stem of output stem `bare` under G's output directory (SOURCE); undefined: no answer. */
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

/**
 * SOURCE(P): the one indexed source file TypeScript's build would write P from.
 *
 * - SOURCE(P), the output redirect (sprint 11G, decision 470 (a): TypeScript's output name read
 *   backwards; a monorepo's packages point `types`, `main` and `exports` at build output the walk
 *   does not index). G is the `tsconfigs` entry of P's directory, else of its nearest ancestor, at
 *   directory GD; absent or unknown: undefined. P's kind is set by the first extension it ends with:
 *   `.d.ts` (declaration; sources `.ts`, `.tsx`), `.d.mts` (declaration; `.mts`), `.d.cts`
 *   (declaration; `.cts`), `.js` (JavaScript; `.ts`, `.tsx`, or `.ts` alone when G has `jsx`
 *   `preserve`), `.mjs` (`.mts`), `.cjs` (`.cts`); any other P: undefined. BARE is P less that
 *   extension. The output directory O is `declarationDir` else `outDir` for a declaration, `outDir`
 *   for JavaScript. O absent: the stem is BARE (the output sits beside its source). Else C, the
 *   common source directory, is G's `rootDir`, else GD when G is `composite`, else undefined (the
 *   engine does not read the program's files: no answer); C undefined, or BARE not under O (O is
 *   `''`, or BARE starts O + `/`): undefined; else the stem is C + `/` + BARE's rest after O (the
 *   rest alone when C is `''`). SOURCE(P) is the one stem + source extension that is a WorkspacePath,
 *   is indexed, and whose own governing tsconfig is the one at GD; none, or more than one: undefined.
 */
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

/**
 * - REDIRECT(CANDIDATES): the first candidate whose SOURCE is defined; that source file is the module.
 */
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

/**
 * TARGET's `./` string case: FILE(P), else REDIRECT over its candidates, then P itself.
 *
 * TARGET reads FILE(P); when that finds no module, REDIRECT over FILE's candidates of P in FILE's order (P
 * itself when it ends a TypeScript extension), then P itself when it ends `.js`, `.mjs` or `.cjs`
 * (TypeScript's JavaScript pass); with no source, FILE(P)'s own answer (not found, or NON-CODE).
 */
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

/**
 * TARGET(V, STAR), in package directory `dir`, matching the keys in `conditions`.
 *
 * TARGET(V, STAR):
 * - a string starting `./`: not found when a segment after its first, or a segment of STAR, is
 *   `.`, `..` or `node_modules` (no target leaves D); else FILE(JOIN(D, V with every `*` replaced
 *   by STAR));
 * - another string: BARE for `imports` when it starts neither `../` nor `/` (a package), else not
 *   found;
 * - an array: the first element's TARGET that is not "not found"; none: not found;
 * - an object: its keys in order that are `types`, `import`, `default` or, for a TypeScript
 *   importer F, one of the `customConditions` of F's governing tsconfig (the nearest entry of F's
 *   directory, when it is known and has them; sprint 11G, decision 470 (c)), the first such
 *   value's TARGET that is not "not found". Every ENTRY and TARGET call FIND makes for F carries
 *   that set (the `#` imports map, a self name's PACKAGE, the isolated walk's and the hoisted
 *   workspace PACKAGE); none: not found;
 * - anything else (`null`): not found.
 */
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

/**
 * ENTRY(D, MAP, K, KIND); `imports` when MAP is an `imports` field.
 *
 * - ENTRY(D, MAP, K, KIND) (TypeScript handbook, Modules reference, "package.json "exports"" and
 *   ""imports""; Node.js's pattern rules): MAP's value for key K, when K holds no `*` and does not end
 *   `/`, is TARGET(it, ''). Else, of the keys holding one `*` whose text before it starts K and whose
 *   text after it ends K, the two not overlapping, and of the keys ending `/` that start K, the first
 *   by Node.js's order (the longer text up to and including the `*`, a `/` key counting whole; then
 *   a key with a `*` before one without; then the longer key): a `/` key (a folder mapping): BARE;
 *   else TARGET(its value, the text K has at its `*`). No key: not found.
 */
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

/** An `exports` value as an ENTRY map (PACKAGE); undefined: BARE. */
function exportMap(value: JsonValue | undefined): JsonObject | undefined {
  if (typeof value === 'string' || Array.isArray(value)) return { '.': value };
  if (!isJsonObject(value)) return undefined;
  const dotted = Object.keys(value).filter((key) => key.startsWith('.')).length;
  if (dotted === 0) return { '.': value };
  return dotted === Object.keys(value).length ? value : undefined;
}

/**
 * PACKAGE(D, SUB). A JavaScript importer declines every one (J5): the site carries no mode.
 *
 * - PACKAGE(D, SUB), P being D's `packageJsons` entry (absent or unknown: BARE):
 *   - P's `exports` truthy (TypeScript passes over `null`, `false`, `0` and `''`): a string, an array
 *     or an object with no key starting `.` stands for `{ ".": it }`; an object whose keys all start
 *     `.` is the map itself; any other value: BARE. ENTRY(D, that map, SUB, exports).
 *   - else SUB `.`: AT(D, T) when it finds a module, T being the first of P's `typings`, `types` and
 *     `main` that it has; else REDIRECT over AT's candidates of T from D (the list AT tries, in order),
 *     then JOIN(D, T) when T ends `.js`, `.mjs` or `.cjs`; else AT(D, `.`). SUB `./R`: AT(D, R).
 */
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
