// The import names a workspace's Python projects ship, for python-path's search (BMO-258, controller
// decisions 488 and 489). Pure: the project files' texts and the indexed paths arrive as data.
import type { WorkspacePath } from '@cpg/model';

/**
 * Whether the text of `path` is read for the projects: a file named exactly `pyproject.toml` or
 * `setup.cfg`. (A setup.py marks a project by its path alone: its code is not read.)
 */
export function isPythonProjectFile(_path: WorkspacePath): boolean {
  // SEAT (BMO-258)
  throw new Error('SEAT: isPythonProjectFile (BMO-258)');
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
 * line that is none of these, means it could not be read. Only the backend's own table counts. D ships pairs of a root and a dotted package name:
 * - `setuptools`: by `tool.setuptools` when it has `packages`, `py-modules` or `package-dir`, else by
 *   setup.cfg's `[options]` when it has `packages`, `py_modules` or `package_dir` (a list is split at
 *   commas and lines, a mapping at the first `=`), else DEFAULT.
 *   - `packages` (a list) and `py-modules`: name N lies at the directory that `package-dir` gives to
 *     the longest prefix of N it has, plus the rest of N; with no such prefix, at the directory it gives
 *     to `''` (default D), plus N. When that path ends with N's own path, the pair is what stands
 *     before it and N; else N is not shipped (its directory has another name).
 *   - `packages.find` (setup.cfg: `find:` or `find_namespace:`, with `[options.packages.find]`): in each
 *     `where` (default D), each package directory S there that an `include` pattern matches (default
 *     `*`) and no `exclude` pattern does; `*` and `?` as in fnmatch. With `find:`, or with `namespaces`
 *     false, only a REGULAR S.
 *   - `package-dir` alone: each package directory of the directory it gives to `''`, when it does.
 * - `hatchling`: `packages` of `tool.hatch.build.targets.wheel`, else of `tool.hatch.build`: the entry
 *   `a/b/S` is S in `D/a/b`. With none, DEFAULT. Nothing when one of the two tables has `sources`, or,
 *   with no `packages`, `include`, `only-include`, `force-include` or a true `bypass-selection`.
 * - `flit_core`, `flit`: `tool.flit.module.name`, in D when D holds it, else in `D/src`; else DEFAULT.
 * - `uv_build`: `tool.uv.build-backend`: each `module-name` (a string or a list) in `module-root`
 *   (default `src`); with no name THE ONLY PACKAGE of that directory.
 * - `poetry`: each entry of `tool.poetry.packages`: `include`, up to its first segment with a glob
 *   character, in `D/<from>`; an entry with `to`, or with a `format` other than `wheel`, is not shipped;
 *   with no `packages`, DEFAULT. Nothing when `tool.poetry.package-mode` is false.
 * - `pdm`: THE ONLY PACKAGE of `tool.pdm.build.package-dir`, else DEFAULT. Nothing with `includes`.
 * - any other backend: DEFAULT.
 * DEFAULT is THE ONLY PACKAGE of `D/src` when `D/src` has a regular package directory, else of D. THE
 * ONLY PACKAGE of R is the one package directory S of R that has an `__init__.py` or `__init__.pyi`;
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
  _texts: ReadonlyMap<WorkspacePath, string | undefined>,
  _paths: Iterable<WorkspacePath>,
  _searched: readonly WorkspacePath[],
): ReadonlyMap<string, readonly WorkspacePath[]> {
  // SEAT (BMO-258)
  throw new Error('SEAT: projectPackagesOf (BMO-258)');
}
