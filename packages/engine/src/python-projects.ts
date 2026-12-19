// The import names a workspace's Python projects ship, for python-path's search (BMO-258, controller
// decisions 488 and 489). Pure: the project files' texts and the indexed paths arrive as data.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { compareStrings } from './analyze/graph';
import { readToml, type TomlTable, type TomlValue } from './toml';

/** A source root ('' is the workspace root) and a dotted package name it provides. */
interface Pair {
  readonly root: string;
  readonly name: string;
}

/** The indexed Python files, and for each directory ('' is the root) its subdirectories holding one. */
interface Tree {
  readonly files: ReadonlySet<string>;
  readonly subdirs: ReadonlyMap<string, ReadonlySet<string>>;
}

/** What `[tool.setuptools]` or setup.cfg's `[options]` say; an absent key is undefined. */
interface SetuptoolsSettings {
  readonly packages?: readonly string[] | undefined;
  readonly find?: Find | undefined;
  readonly modules?: readonly string[] | undefined;
  readonly packageDir?: ReadonlyMap<string, string> | undefined;
}

/** `packages.find`: fnmatch patterns over the package directories of each `where`. */
interface Find {
  readonly where: readonly string[];
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly regularOnly: boolean;
}

type Ini = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** setuptools 68.1.2's `FlatLayoutPackageFinder.DEFAULT_EXCLUDE` (a name starting `_` is reserved too). */
const RESERVED: ReadonlySet<string> = new Set(
  (
    'ci bin debian doc docs documentation manpages news newsfragments changelog test tests unit_test ' +
    'unit_tests example examples scripts tools util utils python build dist venv env requirements ' +
    'tasks fabfile site_scons benchmark benchmarks exercise exercises htmlcov'
  ).split(' '),
);

const IDENTIFIER = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const EMPTY_TABLE: TomlTable = new Map();
const EMPTY_INI: Ini = new Map();
/** A project that ships nothing, for a setuptools setting of the wrong type. */
const NOTHING: SetuptoolsSettings = { packages: [] };

/** `dir/name`, where the workspace root is ''. */
function join(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

/** The directory of `path` ('' for the workspace root). */
function dirOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0));
}

/** The part of a dotted name before its first dot. */
function firstOf(name: string): string {
  return name.split('.', 1)[0] ?? '';
}

/** The files and directories of `paths` (walked once) that hold Python. */
function treeOf(paths: Iterable<WorkspacePath>): Tree {
  const files = new Set<string>();
  const subdirs = new Map<string, Set<string>>();
  for (const path of paths) {
    if (!/\.pyi?$/.test(path)) continue;
    files.add(path);
    for (let dir = dirOf(path); dir !== ''; dir = dirOf(dir)) {
      const parent = dirOf(dir);
      const names = subdirs.get(parent) ?? new Set();
      const name = dir.slice(parent === '' ? 0 : parent.length + 1);
      if (names.has(name)) break;
      subdirs.set(parent, names.add(name));
    }
  }
  return { files, subdirs };
}

/** `rel` taken from `dir`, normalised; undefined when it leaves the workspace. */
function under(dir: string, rel: string): string | undefined {
  const parts = dir === '' ? [] : dir.split('/');
  for (const part of rel.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return undefined;
    } else if (part !== '' && part !== '.') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

/** Whether S is REGULAR in `root`. */
function isRegular(tree: Tree, root: string, name: string): boolean {
  const base = join(root, name);
  return [`${base}/__init__.py`, `${base}/__init__.pyi`, `${base}.py`, `${base}.pyi`].some((file) =>
    tree.files.has(file),
  );
}

/** Whether `root` HOLDS `name`. */
function holds(tree: Tree, root: string, name: string): boolean {
  return isRegular(tree, root, name) || (tree.subdirs.get(root)?.has(name) ?? false);
}

/** The PACKAGE DIRECTORIES of `dir`. */
function packageDirs(tree: Tree, dir: string): string[] {
  return [...(tree.subdirs.get(dir) ?? [])].filter((name) => IDENTIFIER.test(name));
}

/** THE ONLY PACKAGE of `dir`: one pair, or none when there are none or two. */
function onlyPackage(tree: Tree, dir: string): readonly Pair[] {
  const found = initPackages(tree, dir).filter(
    (name) => !name.startsWith('_') && !RESERVED.has(name),
  );
  const [name] = found;
  return found.length === 1 && name !== undefined ? [{ root: dir, name }] : [];
}

/** The package directories of `dir` that have an `__init__.py` or `__init__.pyi`. */
function initPackages(tree: Tree, dir: string): string[] {
  return packageDirs(tree, dir).filter(
    (name) =>
      tree.files.has(`${join(dir, name)}/__init__.py`) ||
      tree.files.has(`${join(dir, name)}/__init__.pyi`),
  );
}

/** DEFAULT: the only package of `dir/src` when that has a package with an `__init__`, else of `dir`. */
function defaultPairs(tree: Tree, dir: string): readonly Pair[] {
  const src = join(dir, 'src');
  return onlyPackage(tree, initPackages(tree, src).length > 0 ? src : dir);
}

/** The value of `key` in `table`, `absent` when the key is not there (a TOML number reads as null). */
function valueOr(table: TomlTable, key: string, absent: string): TomlValue {
  return table.has(key) ? (table.get(key) ?? null) : absent;
}

/** `table` below the nested tables `keys`; undefined when a step is missing or not a table. */
function at(table: TomlTable, ...keys: string[]): TomlValue | undefined {
  let value: TomlValue | undefined = table;
  for (const key of keys) {
    if (!isTable(value)) return undefined;
    value = value.get(key);
  }
  return value;
}

/** Whether a TOML value is a table. */
function isTable(value: TomlValue | undefined): value is TomlTable {
  return value instanceof Map;
}

/** The strings of an array; undefined for another type, or for an array with another type in it. */
function listOf(value: TomlValue | undefined): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === 'string');
  return strings.length === value.length ? strings : undefined;
}

/** `parse` of `value`: undefined when `value` is absent, null when it has the wrong type. */
function parsed<T>(
  value: TomlValue | undefined,
  parse: (value: TomlValue | undefined) => T | undefined,
): T | undefined | null {
  return value === undefined ? undefined : (parse(value) ?? null);
}

/** `*` and `?` as in fnmatch, over the whole of `name`. */
function fnmatch(pattern: string, name: string): boolean {
  const body = pattern.replaceAll(/[\\^$.+()[\]{}|]/g, String.raw`\$&`);
  return new RegExp(`^${body.replaceAll('*', '.*').replaceAll('?', '.')}$`, 'u').test(name);
}

/** The pairs of `hatchling`: the wheel's `packages`, else the build table's, else DEFAULT. */
function hatchPairs(tree: Tree, dir: string, pyproject: TomlTable): readonly Pair[] {
  const tables = [
    at(pyproject, 'tool', 'hatch', 'build', 'targets', 'wheel'),
    at(pyproject, 'tool', 'hatch', 'build'),
  ].filter(isTable);
  const option = (name: string): TomlValue | undefined =>
    tables.map((table) => table.get(name)).find((value) => value !== undefined);
  if (tables.some((table) => table.has('sources'))) return [];
  const packages = option('packages');
  if (packages === undefined) {
    const selects =
      ['include', 'only-include', 'force-include'].some((name) => option(name) !== undefined) ||
      option('bypass-selection') === true;
    return selects ? [] : defaultPairs(tree, dir);
  }
  return (listOf(packages) ?? []).flatMap((entry) => {
    const parts = entry.split('/').filter((part) => part !== '' && part !== '.');
    const name = parts.pop();
    const root = under(dir, parts.join('/'));
    return name === undefined || root === undefined ? [] : [{ root, name }];
  });
}

/** The pairs of `flit_core` and `flit`: `tool.flit.module.name` in `dir` when it holds it, else in `dir/src`. */
function flitPairs(tree: Tree, dir: string, pyproject: TomlTable): readonly Pair[] {
  const name = at(pyproject, 'tool', 'flit', 'module', 'name');
  if (name === undefined) return defaultPairs(tree, dir);
  if (typeof name !== 'string') return [];
  return [{ root: holds(tree, dir, firstOf(name)) ? dir : join(dir, 'src'), name }];
}

/** The pairs of `uv_build`: its `module-name`s in `module-root`; with no name the only package there. */
function uvPairs(tree: Tree, dir: string, pyproject: TomlTable): readonly Pair[] {
  const uv = at(pyproject, 'tool', 'uv', 'build-backend');
  const table = isTable(uv) ? uv : EMPTY_TABLE;
  const moduleRoot = valueOr(table, 'module-root', 'src');
  const root = typeof moduleRoot === 'string' ? under(dir, moduleRoot) : undefined;
  if (root === undefined) return [];
  const names = table.get('module-name');
  if (names === undefined) return onlyPackage(tree, root);
  return (typeof names === 'string' ? [names] : (listOf(names) ?? [])).map((name) => ({
    root,
    name,
  }));
}

/** The pair of one `tool.poetry.packages` entry: its `include` up to a glob, in `dir/<from>`, when a wheel has it. */
function poetryEntry(dir: string, entry: TomlValue): readonly Pair[] {
  if (!isTable(entry)) return [];
  const include = entry.get('include');
  const from = valueOr(entry, 'from', '');
  const format = valueOr(entry, 'format', 'wheel');
  const formats = typeof format === 'string' ? [format] : listOf(format);
  if (typeof include !== 'string' || typeof from !== 'string') return [];
  if (entry.has('to') || !formats?.includes('wheel')) return [];
  const parts = include.split('/').filter((part) => part !== '' && part !== '.');
  const glob = parts.findIndex((part) => /[*?[]/.test(part));
  const path = parts.slice(0, glob < 0 ? parts.length : glob).join('/');
  const name = path.replace(/\.pyi?$/, '').replaceAll('/', '.');
  const root = under(dir, from);
  return name === '' || root === undefined ? [] : [{ root, name }];
}

/** The pairs of `poetry`: each `tool.poetry.packages` entry, else DEFAULT; none with `package-mode` false. */
function poetryPairs(tree: Tree, dir: string, pyproject: TomlTable): readonly Pair[] {
  if (at(pyproject, 'tool', 'poetry', 'package-mode') === false) return [];
  const packages = at(pyproject, 'tool', 'poetry', 'packages');
  if (packages === undefined) return defaultPairs(tree, dir);
  return Array.isArray(packages) ? packages.flatMap((entry) => poetryEntry(dir, entry)) : [];
}

/** The pairs of `pdm`: the only package of `package-dir`, else DEFAULT; none with `includes`. */
function pdmPairs(tree: Tree, dir: string, pyproject: TomlTable): readonly Pair[] {
  const option = (name: string): TomlValue | undefined =>
    at(pyproject, 'tool', 'pdm', 'build', name);
  if (option('includes') !== undefined) return [];
  const packageDir = option('package-dir');
  if (packageDir === undefined) return defaultPairs(tree, dir);
  const root = typeof packageDir === 'string' ? under(dir, packageDir) : undefined;
  return root === undefined ? [] : onlyPackage(tree, root);
}

/** What configparser reads of `text`; undefined when it could not be read. */
function readSetupCfg(text: string): Ini | undefined {
  const ini = new Map<string, Map<string, string>>();
  let section: Map<string, string> | undefined;
  let key: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const body = line.trim();
    if (body === '' || /^[#;]/.test(body)) continue;
    if (/^[ \t]/.test(line)) {
      if (section === undefined || key === undefined) return undefined;
      section.set(key, `${section.get(key) ?? ''}\n${body}`.trim());
      continue;
    }
    const name = /^\[(.+)\]/.exec(line)?.[1];
    if (name !== undefined) {
      if (ini.has(name)) return undefined;
      section = new Map();
      key = undefined;
      ini.set(name, section);
      continue;
    }
    const [, rawKey = '', value = ''] = /^([^=:]*?)\s*[=:]\s*(.*)$/.exec(line) ?? [];
    key = rawKey.toLowerCase();
    if (section === undefined || key === '' || section.has(key)) return undefined;
    section.set(key, value.trim());
  }
  return ini;
}

/** `value` split at newlines and commas, trimmed, with the empty ones dropped. */
function cfgList(value: string): readonly string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

/** setup.cfg's `[options.packages.find]`: the first `where` alone; an empty option is an absent one. */
function cfgFind(ini: Ini, regularOnly: boolean): Find {
  const list = (key: string): readonly string[] =>
    cfgList(ini.get('options.packages.find')?.get(key) ?? '');
  const [where = '.'] = list('where');
  const include = list('include');
  return {
    where: [where],
    include: include.length === 0 ? ['*'] : include,
    exclude: list('exclude'),
    regularOnly,
  };
}

/** The `package_dir` entries of setup.cfg, each split at its first `=`. */
function cfgPackageDir(value: string): ReadonlyMap<string, string> {
  const dirs = new Map<string, string>();
  for (const entry of cfgList(value)) {
    const eq = entry.indexOf('=');
    if (eq >= 0) dirs.set(entry.slice(0, eq).trim(), entry.slice(eq + 1).trim());
  }
  return dirs;
}

/** What setup.cfg's `[options]` say; undefined when it has no `packages`, `py_modules` or `package_dir`. */
function settingsOfCfg(ini: Ini): SetuptoolsSettings | undefined {
  const options = ini.get('options');
  const packages = options?.get('packages');
  const modules = options?.get('py_modules') ?? options?.get('py-modules');
  const packageDir = options?.get('package_dir') ?? options?.get('package-dir');
  if (packages === undefined && modules === undefined && packageDir === undefined) return undefined;
  const finds = packages === 'find:' || packages === 'find_namespace:';
  return {
    packages: finds || packages === undefined ? undefined : cfgList(packages),
    find: finds ? cfgFind(ini, packages === 'find:') : undefined,
    modules: modules === undefined ? undefined : cfgList(modules),
    packageDir: packageDir === undefined ? undefined : cfgPackageDir(packageDir),
  };
}

/** `[tool.setuptools.packages.find]` as a `Find`; undefined for a value of another type. */
function findOfToml(value: TomlValue | undefined): Find | undefined {
  if (!isTable(value)) return undefined;
  const list = (key: string, absent: readonly string[]): readonly string[] | undefined =>
    value.has(key) ? listOf(value.get(key)) : absent;
  const where = list('where', ['.']);
  const include = list('include', ['*']);
  const exclude = list('exclude', []);
  if (where === undefined || include === undefined || exclude === undefined) return undefined;
  return { where, include, exclude, regularOnly: value.get('namespaces') === false };
}

/** The `package-dir` table of `[tool.setuptools]`; undefined unless every value is a string. */
function dirsOfToml(value: TomlValue | undefined): ReadonlyMap<string, string> | undefined {
  if (!isTable(value)) return undefined;
  const entries = [...value].flatMap(([key, dir]) =>
    typeof dir === 'string' ? [[key, dir] as const] : [],
  );
  return entries.length === value.size ? new Map(entries) : undefined;
}

/** What `[tool.setuptools]` says; undefined when it has no `packages`, `py-modules` or `package-dir`. */
function settingsOfToml(pyproject: TomlTable): SetuptoolsSettings | undefined {
  const table = at(pyproject, 'tool', 'setuptools');
  if (!isTable(table)) return undefined;
  if (!['packages', 'py-modules', 'package-dir'].some((key) => table.has(key))) return undefined;
  const packages = table.get('packages');
  const found = isTable(packages) ? (parsed(packages.get('find'), findOfToml) ?? null) : undefined;
  const names = isTable(packages) ? undefined : parsed(packages, listOf);
  const modules = parsed(table.get('py-modules'), listOf);
  const packageDir = parsed(table.get('package-dir'), dirsOfToml);
  if (names === null || found === null || modules === null || packageDir === null) return NOTHING;
  return { packages: names, find: found, modules, packageDir };
}

/** The pairs for a listed package or module `name`: at its `package-dir` directory, when that is its own. */
function listedPair(
  dir: string,
  packageDir: ReadonlyMap<string, string> | undefined,
  name: string,
): readonly Pair[] {
  const parts = name.split('.');
  let kept = parts.length;
  while (kept > 0 && packageDir?.has(parts.slice(0, kept).join('.')) !== true) kept -= 1;
  const base = packageDir?.get(parts.slice(0, kept).join('.')) ?? '';
  const full = under(dir, [base, ...parts.slice(kept)].join('/'));
  const own = parts.join('/');
  if (full === own) return [{ root: '', name }];
  return full?.endsWith(`/${own}`) ? [{ root: full.slice(0, -own.length - 1), name }] : [];
}

/** The pairs of the package directories that `find` matches in each of its `where`. */
function findPairs(tree: Tree, dir: string, find: Find): readonly Pair[] {
  if ([...find.include, ...find.exclude].some((pattern) => pattern.includes('['))) return [];
  return find.where.flatMap((where) => {
    const root = under(dir, where);
    if (root === undefined) return [];
    return packageDirs(tree, root)
      .filter(
        (name) =>
          find.include.some((pattern) => fnmatch(pattern, name)) &&
          !find.exclude.some((pattern) => fnmatch(pattern, name)) &&
          (!find.regularOnly || isRegular(tree, root, name)),
      )
      .map((name) => ({ root, name }));
  });
}

/** The pairs of `setuptools` for `settings`: the listed names, `find`, or `package-dir` alone. */
function setuptoolsPairs(tree: Tree, dir: string, settings: SetuptoolsSettings): readonly Pair[] {
  const { packages, find, modules, packageDir } = settings;
  const named = [...(packages ?? []), ...(modules ?? [])].flatMap((name) =>
    listedPair(dir, packageDir, name),
  );
  const home = packageDir?.get('');
  const alone =
    packages === undefined && modules === undefined && home !== undefined
      ? { where: [home], include: ['*'], exclude: [], regularOnly: false }
      : undefined;
  const found = find ?? alone;
  return found === undefined ? named : [...named, ...findPairs(tree, dir, found)];
}

/** The pairs the project in `dir` ships: none when it is no project or one of its files could not be read. */
function shippedBy(
  tree: Tree,
  dir: string,
  texts: ReadonlyMap<string, string | undefined>,
): readonly Pair[] {
  const read = <T>(name: string, parse: (text: string) => T | undefined, absent: T) => {
    if (!texts.has(join(dir, name))) return absent;
    const text = texts.get(join(dir, name));
    return text === undefined ? undefined : parse(text);
  };
  const pyproject = read('pyproject.toml', readToml, EMPTY_TABLE);
  const ini = read('setup.cfg', readSetupCfg, EMPTY_INI);
  if (pyproject === undefined || ini === undefined) return [];
  const isProject =
    tree.files.has(join(dir, 'setup.py')) ||
    isTable(pyproject.get('project')) ||
    isTable(pyproject.get('build-system')) ||
    ini.has('metadata') ||
    ini.has('options');
  if (!isProject || at(pyproject, 'tool', 'uv', 'package') === false) return [];
  const backend = at(pyproject, 'build-system', 'build-backend');
  switch (typeof backend === 'string' ? firstOf(backend) : 'setuptools') {
    case 'setuptools': {
      const settings = settingsOfToml(pyproject) ?? settingsOfCfg(ini);
      return settings === undefined
        ? defaultPairs(tree, dir)
        : setuptoolsPairs(tree, dir, settings);
    }
    case 'hatchling':
      return hatchPairs(tree, dir, pyproject);
    case 'flit_core':
    case 'flit':
      return flitPairs(tree, dir, pyproject);
    case 'uv_build':
      return uvPairs(tree, dir, pyproject);
    case 'poetry':
      return poetryPairs(tree, dir, pyproject);
    case 'pdm':
      return pdmPairs(tree, dir, pyproject);
    default:
      return defaultPairs(tree, dir);
  }
}

/**
 * Whether the text of `path` is read for the projects: a file named exactly `pyproject.toml` or
 * `setup.cfg`. (A setup.py marks a project by its path alone: its code is not read.)
 */
export function isPythonProjectFile(path: WorkspacePath): boolean {
  // REAL
  return /(?:^|\/)(?:pyproject\.toml|setup\.cfg)$/.test(path);
}

/**
 * The top-level import names that the workspace's projects SHIP, each with the directories (SOURCE
 * ROOTS) that python-path searches for it last. A root provides a name when its project's packaging
 * config ships it (decision 489 Q2: what an install of the workspace puts on `sys.path`), never
 * because a directory of that name is on the disk, or because the project has that name.
 *
 * `texts`: the text of each project file (`isPythonProjectFile`), undefined when it could not be read.
 * `paths`: the indexed files. `searched`: the roots python-path searches already. Directory R HOLDS
 * name S when a `.py` or `.pyi` path lies under `R/S/`, or is `R/S.py` or `R/S.pyi`. S is REGULAR in R
 * when one of `R/S/__init__.py`, `R/S/__init__.pyi`, `R/S.py`, `R/S.pyi` is a path.
 *
 * A PROJECT is a directory D with a setup.py among `paths`, or a pyproject.toml that has a `project` or
 * a `build-system` table, or a setup.cfg that has a `metadata` or an `options` section (a file of tool
 * settings alone makes none). It ships nothing when its pyproject.toml or setup.cfg could not be read,
 * when `readToml` leaves its pyproject.toml UNREAD, or when `tool.uv.package` is false.
 * Its BACKEND is `build-system.build-backend` up to the first `.`; with no such string `setuptools`
 * (PEP 517). A setup.cfg is read as configparser reads it (a key in any case, `=` or `:`, an indented
 * line continues the value, `#` and `;` start a comment line); a section or a key written twice, or a
 * line that is none of these, means it could not be read. Only the backend's own table counts. D ships
 * pairs of a root and a dotted package name:
 * - `setuptools`: by `tool.setuptools` when it has `packages`, `py-modules` or `package-dir`, else by
 *   setup.cfg's `[options]` when it has `packages`, `py_modules` or `package_dir` (also written with
 *   `-`; a list is split at commas and lines, a mapping at the first `=`), else DEFAULT.
 *   - `packages` (a list) and `py-modules`: name N lies at the directory that `package-dir` gives to
 *     the longest prefix of N it has, plus the rest of N; with no such prefix, at the directory it gives
 *     to `''` (default D), plus N. When that path ends with N's own path, the pair is what stands
 *     before it and N; else N is not shipped (its directory has another name).
 *   - `packages.find` (setup.cfg: `find:` or `find_namespace:`, with `[options.packages.find]`): in each
 *     `where` (default D), each package directory S there that an `include` pattern matches (default
 *     `*`) and no `exclude` pattern does; `*` and `?` as in fnmatch, and nothing when a pattern has a
 *     `[`. With `find:`, or with pyproject.toml's `namespaces` false, only a REGULAR S. setup.cfg uses
 *     its first `where` alone, and an empty option there is an absent one.
 *   - `package-dir` alone: each package directory of the directory it gives to `''`, when it does.
 * - `hatchling`: `packages` of `tool.hatch.build.targets.wheel`, else of `tool.hatch.build`: the entry
 *   `a/b/S` is S in `D/a/b` (`.` names nothing). With none, DEFAULT. Nothing when one of the two
 *   tables has `sources`, or, with no `packages`, `include`, `only-include`, `force-include` or a true
 *   `bypass-selection`.
 * - `flit_core`, `flit`: `tool.flit.module.name`, in D when D holds it, else in `D/src`; else DEFAULT.
 * - `uv_build`: `tool.uv.build-backend`: each `module-name` (a string or a list) in `module-root`
 *   (default `src`); with no name THE ONLY PACKAGE of that directory.
 * - `poetry`: each entry of `tool.poetry.packages`: `include`, up to its first segment with a glob
 *   character, in `D/<from>`; an entry with `to`, or with a `format` other than `wheel`, is not shipped;
 *   with no `packages`, DEFAULT. Nothing when `tool.poetry.package-mode` is false.
 * - `pdm`: THE ONLY PACKAGE of `tool.pdm.build.package-dir`, else DEFAULT. Nothing with `includes`.
 * - any other backend: DEFAULT.
 * DEFAULT is THE ONLY PACKAGE of `D/src` when a package directory of `D/src` has an `__init__.py` or
 * `__init__.pyi`, else of D. THE ONLY PACKAGE of R is the one package directory S of R that has one;
 * with none or two, nothing is shipped (never one picked over another). A PACKAGE DIRECTORY of R is a
 * directory that holds a `.py` or `.pyi` path, whose name is an identifier and, for THE ONLY PACKAGE,
 * not one setuptools reserves (68.1.2's `FlatLayoutPackageFinder.DEFAULT_EXCLUDE`: ci, bin, debian, doc,
 * docs, documentation, manpages, news, newsfragments, changelog, test, tests, unit_test, unit_tests,
 * example, examples, scripts, tools, util, utils, python, build, dist, venv, env, requirements, tasks,
 * fabfile, site_scons, benchmark, benchmarks, exercise, exercises, htmlcov, and a name starting `_`).
 * A path that leaves the workspace ships nothing, nor does a value of another type than stated.
 *
 * Then, for each first segment S of the pairs: the WHOLE roots are those of a pair (R, S) with S
 * REGULAR in R; the PORTIONS are those of a pair (R, S) or (R, `S.<more>`) where R holds S but not
 * REGULAR (PEP 420). Two WHOLE roots: no entry (decision 488 (c)). One: that root alone, as CPython's
 * PathFinder takes a regular package before every namespace portion. None: the portions, in UTF-16
 * code-unit order. Then the workspace root and the roots of `searched` are left out, and a name left
 * with no root has no entry. Names in code-unit order.
 */
export function projectPackagesOf(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  paths: Iterable<WorkspacePath>,
  searched: readonly WorkspacePath[],
): ReadonlyMap<string, readonly WorkspacePath[]> {
  // REAL
  const tree = treeOf(paths);
  const dirs = new Set([...texts.keys()].map(dirOf));
  for (const file of tree.files) if (/(?:^|\/)setup\.py$/.test(file)) dirs.add(dirOf(file));
  const byName = new Map<string, { whole: Set<string>; portions: Set<string> }>();
  for (const pair of [...dirs].flatMap((dir) => shippedBy(tree, dir, texts))) {
    const top = firstOf(pair.name);
    const regular = isRegular(tree, pair.root, top);
    if (regular ? pair.name !== top : !holds(tree, pair.root, top)) continue;
    const roots = byName.get(top) ?? { whole: new Set(), portions: new Set() };
    roots[regular ? 'whole' : 'portions'].add(pair.root);
    byName.set(top, roots);
  }
  const skipped = new Set<string>(['', ...searched]);
  const shipped = new Map<string, readonly WorkspacePath[]>();
  const sorted = [...byName].toSorted(([a], [b]) => compareStrings(a, b));
  for (const [name, { whole, portions }] of sorted) {
    if (whole.size > 1) continue;
    const roots = [...(whole.size === 1 ? whole : portions)].toSorted(compareStrings);
    const kept = roots.filter(isWorkspacePath).filter((root) => !skipped.has(root));
    if (kept.length > 0) shipped.set(name, kept);
  }
  return shipped;
}
