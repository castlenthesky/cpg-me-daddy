// The engine's reading of TypeScript project configuration (U6c.1-ts-config part 1, sprint 87,
// controller decision 214 (a), (b), (c), (f)): the tsconfig*.json and package.json files the walk
// admitted, parsed here, in the composition root, and handed to the chain's links as data
// (`TsProjectConfig`, @cpg/resolve). No I/O: the walk and the watch hand over the bytes.
import type { WorkspacePath } from '@cpg/model';
import type {
  JsonValue,
  PackageJsonFields,
  TsConfigSettings,
  TsConfigUnknown,
  TsProjectConfig,
} from '@cpg/resolve';
import { compileMatcher } from './walker/glob';

type JsonObject = { readonly [key: string]: JsonValue };
type JsonRead = { readonly kind: 'object'; readonly value: JsonObject } | TsConfigUnknown;
type MutablePackage = { -readonly [K in keyof PackageJsonFields]: PackageJsonFields[K] };
type PathEntry = { pattern: string; substitutions: readonly string[] };
type WorkspacePattern = { readonly negation: boolean; readonly body: string };
interface Settings {
  baseUrl?: string;
  paths?: { declaring: string; entries: readonly PathEntry[] };
  files?: readonly JsonValue[];
  include?: readonly JsonValue[];
}
type ChainResult = { kind: 'settings'; settings: Settings } | TsConfigUnknown;
interface ChainContext {
  readonly rootPath: string;
  readonly files: ReadonlyMap<string, string | undefined>;
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
  readonly rawPackages: ReadonlyMap<string, JsonObject>;
  readonly workspace: ReadonlyMap<string, string> | TsConfigUnknown;
  readonly stack: Set<string>;
}
const CONFIG_DIR = '${configDir}';
const WORKSPACES_BAD = 'package.json: workspaces is neither a list of strings nor { packages }';
const unk = (reason: string): TsConfigUnknown => ({ kind: 'unknown', reason });
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const dirOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function joinInside(dir: string, rel: string): string | undefined {
  const parts: string[] = [];
  for (const seg of `${dir}/${rel}`.split('/')) {
    if (seg === '..' && parts.pop() === undefined) return undefined;
    if (seg !== '..' && seg !== '' && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
function insideRoot(rootPath: string, absolute: string): string | undefined {
  const prefix = `${rootPath}/`;
  return absolute.startsWith(prefix) ? joinInside('', absolute.slice(prefix.length)) : undefined;
}
function strings(
  value: JsonValue | undefined,
  opts: { bare?: boolean; filled?: boolean; items?: boolean } = {},
): readonly string[] | undefined {
  if (opts.bare && typeof value === 'string') return value.length > 0 ? [value] : undefined;
  if (!Array.isArray(value) || (opts.filled && value.length === 0)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || (opts.items && item.length === 0)) return undefined;
    out.push(item);
  }
  return out;
}
function readObject(path: string, files: ReadonlyMap<string, string | undefined>): JsonRead {
  const text = files.get(path);
  if (text === undefined) return unk(`${path}: could not be read as UTF-8 text`);
  const parsed = parseJsonc(text);
  if (parsed === undefined) return unk(`${path}: not valid JSON`);
  if (!isObject(parsed)) return unk(`${path}: not a JSON object`);
  return { kind: 'object', value: parsed };
}
const DEPENDENCY_LISTS = 'dependencies devDependencies peerDependencies optionalDependencies'.split(
  ' ',
);
const LOCAL_SPEC = /^(?:file|link|portal):/;

function packageEntry(obj: JsonObject): PackageJsonFields {
  const entry: MutablePackage = { kind: 'package' };
  for (const key of ['name', 'types', 'typings', 'main'] as const) {
    const value = obj[key];
    if (typeof value === 'string') entry[key] = value;
  }
  if (obj.exports !== undefined) entry.exports = obj.exports;
  if (obj.imports !== undefined) entry.imports = obj.imports;
  const local: string[] = [];
  for (const field of DEPENDENCY_LISTS) {
    const list = obj[field];
    if (!isObject(list)) continue;
    for (const [name, spec] of Object.entries(list)) {
      if (typeof spec === 'string' && LOCAL_SPEC.test(spec)) local.push(name);
    }
  }
  if (local.length > 0) entry.localDependencies = local;
  return entry;
}
function workspaceBody(pattern: string): WorkspacePattern | undefined {
  const negation = pattern.startsWith('!');
  let body = negation ? pattern.slice(1) : pattern;
  if (body.startsWith('./')) body = body.slice(2);
  if (body.endsWith('/')) body = body.slice(0, -1);
  if (body === '' || body.startsWith('/') || body.split('/').includes('..')) return undefined;
  for (const ch of body) if ('{}[]()!\\'.includes(ch)) return undefined;
  return { negation, body };
}
function workspacePatterns(declared: JsonValue | undefined): readonly string[] | undefined {
  if (Array.isArray(declared)) return strings(declared);
  if (isObject(declared)) return declared.packages === undefined ? [] : strings(declared.packages);
  return declared === undefined ? [] : undefined;
}

function workspaceOf(
  files: ReadonlyMap<string, string | undefined>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawRoot: JsonObject | undefined,
  rootUnknown: TsConfigUnknown | undefined,
): ReadonlyMap<string, string> | TsConfigUnknown {
  if (!files.has('package.json')) return unk(NO_ROOT_PACKAGE_JSON);
  if (rootUnknown !== undefined) return rootUnknown;
  const patterns = workspacePatterns(rawRoot?.workspaces);
  if (patterns === undefined) return unk(WORKSPACES_BAD);
  const positive: string[] = [];
  const negative: string[] = [];
  for (const pattern of patterns) {
    const parsed = workspaceBody(pattern);
    if (parsed === undefined) return unk(`package.json: workspaces pattern ${pattern} is not read`);
    (parsed.negation ? negative : positive).push(`/${parsed.body}`);
  }
  const includes = compileMatcher(positive);
  const excludes = compileMatcher(negative);
  const named = new Map<string, string>();
  for (const path of files.keys()) {
    if (path === 'package.json' || baseName(path) !== 'package.json') continue;
    const dir = dirOf(path);
    if (!includes.test(dir, true) || excludes.test(dir, true)) continue;
    const entry = packageJsons.get(dir);
    if (entry === undefined) continue;
    if (entry.kind === 'unknown') return entry;
    if (entry.name === undefined) continue;
    const first = named.get(entry.name);
    if (first !== undefined)
      return unk(`two workspace packages are named ${entry.name}: ${first}, ${dir}`);
    named.set(entry.name, dir);
  }
  return named;
}

function extendsTarget(file: string, spec: string, ctx: ChainContext): string | TsConfigUnknown {
  const bad = (tail: string): TsConfigUnknown => unk(`${file}: extends ${spec}, ${tail}`);
  const direct = spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/');
  let path: string;
  if (direct) {
    const joined = spec.startsWith('/')
      ? insideRoot(ctx.rootPath, spec)
      : joinInside(dirOf(file), spec);
    if (joined === undefined) return bad('outside the workspace');
    path = joined;
  } else {
    const cut = spec.startsWith('@') ? 2 : 1;
    const name = spec.split('/').slice(0, cut).join('/');
    const sub = spec.split('/').slice(cut).join('/');
    const dir = ctx.workspace instanceof Map ? ctx.workspace.get(name) : undefined;
    if (dir === undefined) return bad('a package the workspace does not hold');
    const pkg = ctx.packageJsons.get(dir);
    if (pkg?.kind === 'package' && pkg.exports !== undefined)
      return bad('through exports, which the engine does not read');
    const field = ctx.rawPackages.get(dir)?.tsconfig;
    const rel = sub !== '' ? sub : typeof field === 'string' ? field : 'tsconfig.json';
    const joined = joinInside(dir, rel);
    if (joined === undefined) return bad('which the engine does not read');
    path = joined;
  }
  if (ctx.files.has(path)) return path;
  if (!path.endsWith('.json') && ctx.files.has(`${path}.json`)) return `${path}.json`;
  return bad('which the engine does not read');
}

function substitutionProblem(sub: string): string | undefined {
  if (sub.includes(CONFIG_DIR)) return `uses ${CONFIG_DIR}, which the engine does not read`;
  if (sub.startsWith('/')) return 'is absolute, which the engine does not read';
  return sub.split('*').length > 2 ? 'holds more than one *' : undefined;
}
function ownSettings(
  file: string,
  obj: JsonObject,
  options: JsonObject,
  rootPath: string,
): ChainResult {
  const bad = (detail: string): TsConfigUnknown => unk(`${file}: ${detail}`);
  const dir = dirOf(file);
  const settings: Settings = {};
  const baseRaw = options.baseUrl;
  if (typeof baseRaw === 'string') {
    if (baseRaw.includes(CONFIG_DIR))
      return bad(`baseUrl uses ${CONFIG_DIR}, which the engine does not read`);
    const baseUrl = baseRaw.startsWith('/')
      ? insideRoot(rootPath, baseRaw)
      : joinInside(dir, baseRaw);
    if (baseUrl === undefined) return bad('baseUrl lies outside the workspace');
    settings.baseUrl = baseUrl;
  } else if (baseRaw !== undefined) return bad('baseUrl is not a string');
  const pathsRaw = options.paths;
  if (pathsRaw !== undefined) {
    if (!isObject(pathsRaw)) return bad('paths is not an object');
    const entries: PathEntry[] = [];
    for (const pattern of Object.keys(pathsRaw)) {
      if (pattern.split('*').length > 2)
        return bad(`paths pattern ${pattern} holds more than one *`);
      const subs = strings(pathsRaw[pattern], { filled: true });
      if (subs === undefined) return bad(`paths ${pattern} is not a non-empty list of strings`);
      for (const sub of subs) {
        const problem = substitutionProblem(sub);
        if (problem !== undefined) return bad(`paths ${pattern} substitution ${sub} ${problem}`);
      }
      entries.push({ pattern, substitutions: subs });
    }
    settings.paths = { declaring: dir, entries };
  }
  if (Array.isArray(obj.files)) settings.files = obj.files;
  if (Array.isArray(obj.include)) settings.include = obj.include;
  return { kind: 'settings', settings };
}

function chain(file: string, ctx: ChainContext): ChainResult {
  if (ctx.stack.has(file)) return unk(`${file}: extends cycle`);
  ctx.stack.add(file);
  try {
    const read = readObject(file, ctx.files);
    if (read.kind === 'unknown') return read;
    const obj = read.value;
    const compilerOptions = obj.compilerOptions === undefined ? {} : obj.compilerOptions;
    if (!isObject(compilerOptions)) return unk(`${file}: compilerOptions is not an object`);
    const layers: Settings[] = [];
    const extend = obj.extends;
    if (extend !== undefined) {
      const list = strings(extend, { bare: true, items: true });
      if (list === undefined) return unk(`${file}: extends is not a string or a list of strings`);
      for (const spec of list) {
        const target = extendsTarget(file, spec, ctx);
        if (typeof target !== 'string') return target;
        const base = chain(target, ctx);
        if (base.kind === 'unknown') return base;
        layers.push(base.settings);
      }
    }
    const own = ownSettings(file, obj, compilerOptions, ctx.rootPath);
    if (own.kind === 'unknown') return own;
    layers.push(own.settings);
    const settings: Settings = {};
    for (const layer of layers) Object.assign(settings, layer);
    return { kind: 'settings', settings };
  } finally {
    ctx.stack.delete(file);
  }
}

/**
 * Whether the walk's file at `path` is configuration the engine reads: its last segment is
 * `package.json`, or starts with `tsconfig` and ends with `.json` (`tsconfig.json`,
 * `tsconfig.base.json`, `tsconfig-build.json`).
 */
export function isTsProjectFile(path: WorkspacePath): boolean {
  const name = baseName(path);
  return name === 'package.json' || (name.startsWith('tsconfig') && name.endsWith('.json'));
}

/**
 * The file's bytes as UTF-8 text, a leading byte order mark dropped; `undefined` when they are not
 * valid UTF-8.
 */
export function decodeConfigText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * JSON as tsconfig files allow it (and TypeScript reads package.json the same way): `//` comments to
 * the end of the line and `/* *\/` comments, outside strings, count as whitespace, and a `,` that
 * only whitespace and comments separate from the next `}` or `]` is dropped; the rest is
 * `JSON.parse`d. `undefined` when that fails or a block comment is not closed. No other leniency.
 */
export function parseJsonc(text: string): JsonValue | undefined {
  let out = '';
  let commaAt: number | undefined;
  for (let i = 0; i < text.length;) {
    const c = text.charAt(i);
    const d = text.charAt(i + 1);
    if (c === '"') {
      commaAt = undefined;
      const start = i;
      i += 1;
      while (i < text.length && text.charAt(i) !== '"') i += text.charAt(i) === '\\' ? 2 : 1;
      if (i < text.length) i += 1;
      out += text.slice(start, i);
      continue;
    }
    if (c === '/' && (d === '/' || d === '*')) {
      if (d === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end === -1) return undefined;
        i = end + 2;
      } else {
        const nl = text.indexOf('\n', i + 2);
        i = nl === -1 ? text.length : nl;
      }
      out += ' ';
      continue;
    }
    if (c === ',') commaAt = out.length;
    else if (c === '}' || c === ']') {
      if (commaAt !== undefined) out = `${out.slice(0, commaAt)} ${out.slice(commaAt + 1)}`;
      commaAt = undefined;
    } else if (!' \t\n\r'.includes(c)) commaAt = undefined;
    out += c;
    i += 1;
  }
  try {
    const value: JsonValue = JSON.parse(out);
    return value;
  } catch {
    return undefined;
  }
}

/**
 * The reason a workspace with no root package.json gives for `workspacePackages`: not a warning, a
 * workspace need not have one.
 */
export const NO_ROOT_PACKAGE_JSON = 'no package.json at the workspace root was read';

/**
 * Builds the TsProjectConfig of `texts` (every walked path `isTsProjectFile` accepts, mapped to
 * `decodeConfigText` of its bytes, `undefined` when unreadable), `rootPath` being the workspace root,
 * absolute. Pure. Directories as TsProjectConfig says (`''` the root); `dir(P)` is P without its last
 * segment. JOIN(D, R): D's segments then R's, split on `/`, `''` and `.` dropped, `..` popping one;
 * popping above the root is OUTSIDE. READ(P): `undefined` text, unknown `<P>: could not be read as
 * UTF-8 text`; `parseJsonc` undefined, unknown `<P>: not valid JSON`; not a JSON object (an array,
 * null, a primitive), unknown `<P>: not a JSON object`; else that object. Each map holds its entries
 * in `texts` order.
 *
 * packageJsons: per path P whose last segment is `package.json`, at `dir(P)`: READ(P)'s unknown, else
 * `{ kind: 'package' }` plus `name`, `types`, `typings`, `main` when strings, and `exports`,
 * `imports` as written when present (null included), and, when there is one, `localDependencies`:
 * the keys of its `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`
 * objects, in that order and each list's key order, whose value is a string starting `file:`,
 * `link:` or `portal:` (sprint 87 part 2).
 *
 * workspacePackages (decision 214 (c); npm and bun `workspaces`), the first unknown found wins:
 * - no root `package.json` in `texts`: unknown NO_ROOT_PACKAGE_JSON; its entry unknown: that unknown;
 * - its `workspaces`: absent, no patterns; an array of strings, those; an object whose `packages` is
 *   absent, none; an array of strings, those; anything else, unknown `package.json: workspaces is
 *   neither a list of strings nor { packages }`;
 * - each pattern W: a leading `!` makes it a negation; then a leading `./` and a trailing `/` go.
 *   It is unknown `package.json: workspaces pattern <W> is not read` when it is then empty, starts
 *   with `/`, holds a `..` segment, or holds `{ } [ ] ( ) !` or a backslash;
 * - members: each other package.json path whose directory matches a pattern and no negation, by the
 *   walker's glob (`compileMatcher` of `/` + the pattern, the directory tested as a directory), in
 *   `texts` order. A member's unknown entry makes the map that unknown; a member with no `name` is
 *   passed over; a second member with a name already taken, unknown `two workspace packages are
 *   named <name>: <first directory>, <second directory>`;
 * - else each member's name -> its directory.
 *
 * tsconfigs (decision 214 (b)): per path P whose last segment is exactly `tsconfig.json`, at
 * `dir(P)`. CHAIN(F), given the files already on the way (F among them: unknown `<F>: extends
 * cycle`), the first unknown found wins, in this order:
 * 1. READ(F).
 * 2. `compilerOptions`: absent counts as `{}`; not a JSON object: unknown `<F>: compilerOptions is
 *    not an object`.
 * 3. `extends`: absent, none; a non-empty string, one; an array of non-empty strings, those in order;
 *    else unknown `<F>: extends is not a string or a list of strings`. Each E names file X:
 *    - relative (starts `./` or `../`): X = JOIN(dir(F), E); absolute (starts `/`): JOIN('', the rest)
 *      when E starts with `rootPath/`, else OUTSIDE; OUTSIDE: unknown `<F>: extends <E>, outside the
 *      workspace`;
 *    - any other E is a package N or N/S (N is E's first segment, or its first two when E starts
 *      with `@`): D is `workspacePackages`' directory for N, else (the map unknown, or no entry)
 *      unknown `<F>: extends <E>, a package the workspace does not hold`; D's package.json with
 *      `exports`: unknown `<F>: extends <E>, through exports, which the engine does not read`;
 *      with S, X = JOIN(D, S); without, X = JOIN(D, the package.json's `tsconfig` when a string, else
 *      `tsconfig.json`);
 *    - X is X itself when `texts` holds it, else X + `.json` when X does not end `.json` and `texts`
 *      holds that, else unknown `<F>: extends <E>, which the engine does not read`. Then CHAIN(X).
 * 4. Its own settings: `baseUrl` not a string, unknown `<F>: baseUrl is not a string`; holding
 *    `${configDir}`, unknown `<F>: baseUrl uses ${configDir}, which the engine does not read`; the
 *    directory JOIN(dir(F), it) (absolute: as for extends), OUTSIDE unknown `<F>: baseUrl lies outside
 *    the workspace`. `paths` not a JSON object, unknown `<F>: paths is not an object`; each pattern K
 *    in key order: holding two `*`, unknown `<F>: paths pattern <K> holds more than one *`; its value
 *    not a non-empty array of strings, unknown `<F>: paths <K> is not a non-empty list of strings`;
 *    each substitution V in order: holding `${configDir}`, unknown `<F>: paths <K> substitution <V>
 *    uses ${configDir}, which the engine does not read`; starting `/`, unknown `<F>: paths <K>
 *    substitution <V> is absolute, which the engine does not read`; holding two `*`, unknown `<F>:
 *    paths <K> substitution <V> holds more than one *`. Its paths' declaring directory is dir(F).
 *    `files` and `include`: kept when arrays.
 * 5. EFFECTIVE: the bases' effective settings in order, then F's own, each later `baseUrl`, `paths`
 *    (with its declaring directory), `files` and `include` replacing an earlier one whole.
 * The entry for P: CHAIN(P)'s unknown; else, when its EFFECTIVE settings govern no file (`include`
 * an empty array and `files` absent or empty, or `include` absent and `files` an empty array: a
 * solution-style config, whose references govern its files), unknown `<P>: governs no file (files
 * and include empty)`; else `{ kind: 'tsconfig' }` plus `baseUrl` when set and, when `paths` is set,
 * `paths: { base: baseUrl ?? the declaring directory, entries: its patterns in key order, each with
 * its substitutions as written }`.
 */
export function buildTsProject(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  rootPath: string,
): TsProjectConfig {
  const files = new Map<string, string | undefined>();
  for (const [path, text] of texts) files.set(path, text);
  const packageJsons = new Map<string, PackageJsonFields | TsConfigUnknown>();
  const rawPackages = new Map<string, JsonObject>();
  for (const path of files.keys()) {
    if (baseName(path) !== 'package.json') continue;
    const dir = dirOf(path);
    const read = readObject(path, files);
    if (read.kind === 'unknown') packageJsons.set(dir, read);
    else {
      rawPackages.set(dir, read.value);
      packageJsons.set(dir, packageEntry(read.value));
    }
  }
  const root = packageJsons.get('');
  const workspace = workspaceOf(
    files,
    packageJsons,
    rawPackages.get(''),
    root?.kind === 'unknown' ? root : undefined,
  );
  const ctx: ChainContext = {
    rootPath,
    files,
    packageJsons,
    rawPackages,
    workspace,
    stack: new Set(),
  };
  const tsconfigs = new Map<string, TsConfigSettings | TsConfigUnknown>();
  for (const path of files.keys()) {
    if (baseName(path) !== 'tsconfig.json') continue;
    ctx.stack.clear();
    const result = chain(path, ctx);
    const dir = dirOf(path);
    if (result.kind === 'unknown') {
      tsconfigs.set(dir, result);
      continue;
    }
    const { baseUrl, paths, include, files: kept } = result.settings;
    const governsNone =
      (include?.length === 0 && (kept === undefined || kept.length === 0)) ||
      (include === undefined && kept?.length === 0);
    tsconfigs.set(
      dir,
      governsNone
        ? unk(`${path}: governs no file (files and include empty)`)
        : {
            kind: 'tsconfig',
            ...(baseUrl !== undefined ? { baseUrl } : {}),
            ...(paths !== undefined
              ? { paths: { base: baseUrl ?? paths.declaring, entries: paths.entries } }
              : {}),
          },
    );
  }
  return { tsconfigs, packageJsons, workspacePackages: workspace };
}

/**
 * One warning per distinct reason, in this order: each unknown `packageJsons` entry, the
 * `workspacePackages` unknown unless it is NO_ROOT_PACKAGE_JSON, each unknown `tsconfigs` entry; a
 * reason already said is not said again. Each is `ts config: <reason>`.
 */
export function tsProjectWarnings(project: TsProjectConfig): readonly string[] {
  const reasons: string[] = [];
  for (const entry of project.packageJsons.values()) {
    if (entry.kind === 'unknown') reasons.push(entry.reason);
  }
  const workspace = project.workspacePackages;
  if ('reason' in workspace && workspace.reason !== NO_ROOT_PACKAGE_JSON) {
    reasons.push(workspace.reason);
  }
  for (const entry of project.tsconfigs.values()) {
    if (entry.kind === 'unknown') reasons.push(entry.reason);
  }
  return [...new Set(reasons)].map((reason) => `ts config: ${reason}`);
}
