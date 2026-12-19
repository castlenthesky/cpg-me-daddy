// isPythonProjectFile and projectPackagesOf (BMO-258). Expected values are python-projects.ts's doc by
// hand: controller decisions 488 (a), (c), (d) and 489, and what each build backend documents that its
// config puts in the wheel (setuptools' package discovery, hatch's wheel packages, flit's module name,
// uv_build's module-root, poetry's packages, pdm's package-dir). Never captured from running cpg.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { isPythonProjectFile, projectPackagesOf } from './python-projects';

const wp = (s: string): WorkspacePath => {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
};

/** The build-backend string a project cell may start with. */
const BACKEND: Readonly<Record<string, string>> = {
  hatch: 'hatchling.build',
  setup: 'setuptools.build_meta',
  flit: 'flit_core.buildapi',
  oldflit: 'flit.buildapi',
  uv: 'uv_build',
  poetry: 'poetry.core.masonry.api',
  pdm: 'pdm.backend',
  maturin: 'maturin',
};

/**
 * The project files a cell writes, split at ` ;; `; a line break is ` / `. `hatch / x = 1` is project
 * p's pyproject.toml with that build-backend, then the lines; `toml / ...` the lines alone; `cfg / ...`
 * its setup.cfg; `unread toml` and `unread cfg` a file that could not be read. `at a/b: hatch` is the
 * project in a/b, `at .:` the workspace root's.
 */
function projectFiles(cell: string): Map<WorkspacePath, string | undefined> {
  const texts = new Map<WorkspacePath, string | undefined>();
  for (const written of cell.split(' ;; ').filter(Boolean)) {
    const [, at = 'p', body = ''] = /^(?:at (\S+): )?(.*)$/.exec(written) ?? [];
    const [kind = '', ...lines] = body.split(' / ');
    const name = kind.endsWith('cfg') ? 'setup.cfg' : 'pyproject.toml';
    const build = BACKEND[kind];
    const head = build === undefined ? [] : ['[build-system]', `build-backend = "${build}"`];
    const text = kind.startsWith('unread ') ? undefined : [...head, ...lines, ''].join('\n');
    texts.set(wp(at === '.' ? name : `${at}/${name}`), text);
  }
  return texts;
}

const words = (cell: string): WorkspacePath[] => cell.split(' ').filter(Boolean).map(wp);

/** `name: root root; ...` (the root of the workspace would be an empty word). */
function ships(projects: string, files: string, searched = ''): string {
  const texts = projectFiles(projects);
  const map = projectPackagesOf(texts, [...texts.keys(), ...words(files)], words(searched));
  return [...map].map(([name, roots]) => `${name}: ${roots.join(' ')}`).join('; ');
}

/**
 * `what | projects | python files | want | searched`. In the files, ONE is p's package acme, TWO adds
 * p's package zeta: then DEFAULT ships nothing, so an answer comes from the config.
 */
function table(text: string) {
  return text
    .trim()
    .split('\n')
    .map((line) => {
      const [what = '', projects = '', files = '', want = '', searched = ''] = line
        .split(/ \|(?= |$)/)
        .map((cell) => cell.trim());
      const written = files
        .replace('TWO', 'ONE p/zeta/__init__.py')
        .replace('ONE', 'p/acme/__init__.py p/acme/a.py');
      return [what, projects, written, want, searched] as const;
    });
}

const DEFAULTS = table(`
the one package of the project | hatch | ONE | acme: p
its __init__ may be a .pyi | hatch | p/acme/__init__.pyi | acme: p
src's package, not the project's | hatch | ONE p/src/beta/__init__.py | beta: p/src
a src with no package in it: the project | hatch | ONE p/src/run.py p/src/x/m.py | acme: p
two packages: none is picked | hatch | TWO |
two packages under src: none, nor the project's | hatch | ONE p/src/a/__init__.py p/src/b/__init__.py |
a directory with no __init__ is not guessed | hatch | p/acme/a.py |
it does not stand in the way | hatch | ONE p/samples/run.py | acme: p
a module file is not guessed | hatch | p/acme.py |
a package further down is not the project's | hatch | p/lib/acme/__init__.py |
a directory whose name is no identifier | hatch | ONE p/my-app/__init__.py | acme: p
the project's own name names nothing | hatch / [project] / name = "zeta" | TWO |
[project] with no build-system: setuptools | toml / [project] / name = "x" | ONE | acme: p
and setuptools' table is read then | toml / [project] / name = "x" / [tool.setuptools] / packages = ["zeta"] | TWO | zeta: p
build-system with no build-backend: setuptools | toml / [build-system] / requires = [] | ONE | acme: p
a backend nobody knows | maturin | ONE | acme: p
setup.py alone | | p/setup.py ONE | acme: p
setup.cfg with metadata | cfg / [metadata] / name = x | ONE | acme: p
setup.cfg with options | cfg / [options] / zip_safe = False | ONE | acme: p
no project file | | ONE |
tool settings alone | toml / [tool.pytest] / a = "b" | ONE |
tool settings beside a setup.py | toml / [tool.pytest] / a = "b" | p/setup.py ONE | acme: p
a setup.cfg of tool settings | cfg / [flake8] / max = 1 | ONE |
uv: package = false | toml / [project] / name = "x" / [tool.uv] / package = false | ONE |
a pyproject.toml that could not be read | unread toml | p/setup.py ONE |
a setup.cfg that could not be read | setup ;; unread cfg | ONE |
an unread setup.cfg, another backend | hatch ;; unread cfg | ONE |
a pyproject.toml readToml leaves unread | hatch / [tool.x] / day = 1979-05-27 | p/setup.py ONE |
the workspace root is searched already | at .: hatch | acme/__init__.py |
its src is a root like another | at .: hatch | src/acme/__init__.py | acme: src
`);

const RESERVED = [
  'ci bin debian doc docs documentation manpages news newsfragments changelog test tests unit_test',
  'unit_tests example examples scripts tools util utils python build dist venv env requirements tasks',
  'fabfile site_scons benchmark benchmarks exercise exercises htmlcov _acme _',
].flatMap((line) => line.split(' '));

const SETUPTOOLS = table(`
a packages list | setup / [tool.setuptools] / packages = ["acme", "acme.sub"] | TWO | acme: p
package-dir: for '', the longest prefix, the name | setup / [tool.setuptools] / packages = ["a", "b.c", "d"] / package-dir = { "" = "lib", "b" = "x/b", "b.c" = "y/b/c", d = "z/d" } | p/lib/a/__init__.py p/x/b/c/m.py p/y/b/c/m.py p/z/d/__init__.py p/lib/d/__init__.py | a: p/lib; b: p/y; d: p/z
a directory of another name ships nothing | setup / [tool.setuptools] / packages = ["acme"] / package-dir = { acme = "zeta" } | TWO |
a listed package that is not there | setup / [tool.setuptools] / packages = ["nope"] | ONE |
an empty list ships nothing | setup / [tool.setuptools] / packages = [] | ONE |
py-modules | setup / [tool.setuptools] / py-modules = ["one"] | ONE p/one.py p/two.py | one: p
py-modules beside a package-dir: no other package of its '' | setup / [tool.setuptools] / py-modules = ["one"] / package-dir = { "" = "lib" } | p/lib/one.py p/lib/a/__init__.py | one: p/lib
packages and py-modules, both through package-dir | setup / [tool.setuptools] / packages = ["acme"] / py-modules = ["one"] / package-dir = { "" = "lib" } | p/lib/acme/__init__.py p/lib/one.py p/one.py | acme: p/lib; one: p/lib
a prefix is whole dotted parts | setup / [tool.setuptools] / packages = ["b", "bc"] / package-dir = { "" = "lib", b = "x/b" } | p/x/b/__init__.py p/lib/bc/__init__.py | b: p/x; bc: p/lib
other settings leave DEFAULT | setup / [tool.setuptools] / zip-safe = false | ONE | acme: p
find: each package in each where | setup / [tool.setuptools.packages.find] / where = ["lib", "more"] | p/lib/a/__init__.py p/lib/tests/__init__.py p/lib/ns/m.py p/more/b/__init__.py p/c/__init__.py p/lib/x.py | a: p/lib; b: p/more; ns: p/lib; tests: p/lib
find, namespaces = false: those with an __init__ | setup / [tool.setuptools.packages.find] / namespaces = false | p/a/__init__.py p/ns/m.py | a: p
find, include and exclude | setup / [tool.setuptools.packages.find] / include = ["a*", "b?"] / exclude = ["*_tests", "a.x"] | p/a/__init__.py p/acme/__init__.py p/a_tests/__init__.py p/b/__init__.py p/b1/__init__.py p/ba2/__init__.py p/abx/__init__.py | a: p; abx: p; acme: p; b1: p
find, an include below the package alone | setup / [tool.setuptools.packages.find] / include = ["acme.*"] | ONE |
find, a pattern's other characters | setup / [tool.setuptools.packages.find] / include = ["zet.", "a-b*", "acme"] | TWO | acme: p
find, a pattern with a [ | setup / [tool.setuptools.packages.find] / exclude = ["[ab]*"] | TWO |
package-dir alone: each package of its '' | setup / [tool.setuptools] / package-dir = { "" = "lib" } | ONE p/lib/a/__init__.py p/lib/b/m.py | a: p/lib; b: p/lib
package-dir alone, no '' | setup / [tool.setuptools] / package-dir = { beta = "lib/beta" } | ONE p/lib/beta/__init__.py |
where leaves the workspace | setup / [tool.setuptools.packages.find] / where = ["../../q"] | q/a/__init__.py |
where in a sibling directory | setup / [tool.setuptools.packages.find] / where = ["../q/./r/"] | q/r/a/__init__.py | a: q/r
setup.cfg: find: | cfg / [metadata] / name = x / [options] / packages = find: / package_dir = /     = lib /  / [options.packages.find] / where = lib / exclude = /     b* /     c | p/lib/a/__init__.py p/lib/b1/__init__.py p/lib/c/__init__.py p/lib/ns/m.py | a: p/lib
setup.cfg: find_namespace: | cfg / [options] / packages = find_namespace: | p/ns/m.py | ns: p
setup.cfg: the first where alone | cfg / [options] / packages = find: / [options.packages.find] / where = /   lib /   more | p/lib/a/__init__.py p/more/b/__init__.py | a: p/lib
setup.cfg: an empty option is an absent one | cfg / [options] / packages = find: / [options.packages.find] / where = / include = | ONE | acme: p
setup.cfg: a dash for an underscore | cfg / [options] / packages = acme / py-modules = one / package-dir = /   = lib | ONE p/lib/acme/__init__.py p/lib/one.py | acme: p/lib; one: p/lib
setup.cfg: a list over lines, comments, package_dir | cfg / [options] / # one / packages = /   a /   ; two /   b.c / package_dir = /   =lib /   b = x/b | p/lib/a/__init__.py p/x/b/c/__init__.py | a: p/lib; b: p/x
setup.cfg: a list with commas, a key in capitals, a colon | cfg / [options] / Packages: acme, zeta | TWO | acme: p; zeta: p
setup.cfg: py_modules | cfg / [options] / py_modules = one | ONE p/one.py | one: p
setup.cfg: a blank line in a list, any key, any section | cfg / [options] / packages = /   acme /  /   zeta / [options.package_data] / * = py.typed / [tool:pytest] / addopts = -q | TWO | acme: p; zeta: p
setup.cfg: a key twice | cfg / [options] / packages = acme / packages = acme | ONE |
setup.cfg: a section twice | cfg / [options] / packages = acme / [options] / zip_safe = 1 | ONE |
setup.cfg: a line that is none | cfg / [options] / packages = acme / oops | ONE |
tool.setuptools' packages before setup.cfg's | setup / [tool.setuptools] / packages = ["acme"] ;; cfg / [options] / packages = zeta | TWO | acme: p
setup.cfg's when tool.setuptools names none | setup / [tool.setuptools] / zip-safe = false ;; cfg / [options] / packages = zeta | TWO | zeta: p
another backend reads neither | hatch / [tool.setuptools] / packages = ["acme"] ;; cfg / [options] / packages = acme | TWO |
`);

const BACKENDS = table(`
hatch: packages | hatch / [tool.hatch.build.targets.wheel] / packages = ["lib/acme/", "zeta"] | TWO p/lib/acme/__init__.py | acme: p/lib; zeta: p
hatch: the wheel's before the build table's | hatch / [tool.hatch.build] / packages = ["zeta"] / [tool.hatch.build.targets.wheel] / packages = ["acme"] | TWO | acme: p
hatch: the build table's | hatch / [tool.hatch.build] / packages = ["zeta"] | TWO | zeta: p
hatch: a wheel table with no packages | hatch / [tool.hatch.build] / packages = ["zeta"] / [tool.hatch.build.targets.wheel] / exclude = ["x"] | TWO | zeta: p
hatch: the sdist's say nothing | hatch / [tool.hatch.build.targets.sdist] / packages = ["zeta"] | TWO |
hatch: packages beside an include | hatch / [tool.hatch.build.targets.wheel] / packages = ["acme"] / include = ["x"] | TWO | acme: p
hatch: an include alone | hatch / [tool.hatch.build.targets.wheel] / include = ["acme"] | ONE |
hatch: only-include | hatch / [tool.hatch.build.targets.wheel] / only-include = ["acme"] | ONE |
hatch: force-include | hatch / [tool.hatch.build.force-include] / a = "b" | ONE |
hatch: bypass-selection | hatch / [tool.hatch.build.targets.wheel] / bypass-selection = true | ONE |
hatch: bypass-selection = false | hatch / [tool.hatch.build.targets.wheel] / bypass-selection = false | ONE | acme: p
hatch: sources renames | hatch / [tool.hatch.build] / sources = ["x"] / [tool.hatch.build.targets.wheel] / packages = ["acme"] | ONE |
hatch: an exclude leaves DEFAULT | hatch / [tool.hatch.build.targets.wheel] / exclude = ["x"] | ONE | acme: p
flit: module.name | flit / [tool.flit.module] / name = "acme" | TWO | acme: p
flit: in src | oldflit / [tool.flit.module] / name = "acme" | p/zeta/__init__.py p/src/acme/__init__.py | acme: p/src
flit: a module file | flit / [tool.flit.module] / name = "one" | ONE p/one.py | one: p
flit: a namespace package | flit / [tool.flit.module] / name = "ns.acme" | p/ns/acme/__init__.py | ns: p
flit: no name | flit | ONE | acme: p
uv: a name in module-root | uv / [tool.uv.build-backend] / module-name = "acme" / module-root = "" | TWO | acme: p
uv: names in src | uv / [tool.uv.build-backend] / module-name = ["acme", "zeta"] | TWO p/src/acme/__init__.py p/src/zeta/__init__.py p/src/x/__init__.py | acme: p/src; zeta: p/src
uv: no name, the only package of module-root | uv / [tool.uv.build-backend] / module-root = "lib" | ONE p/lib/beta/__init__.py | beta: p/lib
uv: no table: src, never the project | uv | ONE |
poetry: include in from, up to a glob | poetry / [tool.poetry] / packages = [{ include = "acme" }, { include = "beta/**/*.py", from = "lib" }, { include = "ns/a" }] | TWO p/lib/beta/__init__.py p/ns/a/__init__.py | acme: p; beta: p/lib; ns: p
poetry: a module file | poetry / [tool.poetry] / packages = [{ include = "one.py" }] | ONE p/one.py | one: p
poetry: a module file that is a stub | poetry / [tool.poetry] / packages = [{ include = "one.pyi" }] | p/one.pyi | one: p
poetry: a ./ before the name | poetry / [tool.poetry] / packages = [{ include = "./acme" }] | ONE | acme: p
poetry: a directory named py is no suffix | poetry / [tool.poetry] / packages = [{ include = "acme/py" }] | ONE p/acme/py/__init__.py |
poetry: sdist alone, another name, all | poetry / [tool.poetry] / packages = [{ include = "acme", format = "sdist" }, { include = "zeta", to = "x" }, { include = "*" }] | TWO |
poetry: formats with the wheel among them | poetry / [tool.poetry] / packages = [{ include = "acme", format = ["sdist", "wheel"] }, { include = "zeta", format = "wheel" }] | TWO | acme: p; zeta: p
poetry: no packages | poetry / [tool.poetry] / name = "x" | ONE | acme: p
poetry: package-mode = false | poetry / [tool.poetry] / package-mode = false | ONE |
pdm: package-dir | pdm / [tool.pdm.build] / package-dir = "lib" | ONE p/lib/beta/__init__.py | beta: p/lib
pdm: no package-dir | pdm / [tool.pdm.build] / source-includes = ["x"] | ONE | acme: p
pdm: includes | pdm / [tool.pdm.build] / includes = ["acme"] | ONE |
another type: a setuptools string | setup / [tool.setuptools] / packages = "acme" | ONE |
another type: a boolean in the list | setup / [tool.setuptools] / packages = [true] | ONE |
another type: a boolean after a name | setup / [tool.setuptools] / packages = ["acme", true] | ONE |
another type: where | setup / [tool.setuptools.packages.find] / where = "lib" | ONE |
another type: a hatch string | hatch / [tool.hatch.build.targets.wheel] / packages = "acme" | ONE |
another type: flit | flit / [tool.flit] / module = { name = true } | ONE |
another type: poetry | poetry / [tool.poetry] / packages = ["acme"] | ONE |
another type: uv | uv / [tool.uv.build-backend] / module-root = 1 | ONE p/src/acme/__init__.py |
`);

/** Several projects (decision 488 (c), (d)): `HATCH x y` is hatch with the wheel packages x and y. */
const TOGETHER = table(
  `
names in code-unit order, whatever the files' order | at z: HATCH a ;; at b: HATCH z B | z/a/__init__.py b/z/__init__.py b/B/__init__.py | B: b; a: z; z: b
two ship a regular package of one name: no entry | at a: HATCH acme one ;; at b: HATCH acme | a/acme/__init__.py a/one/__init__.py b/acme/__init__.py | one: a
nor the portion a third one ships | at a: HATCH ns ;; at b: HATCH ns ;; at c: HATCH ns | a/ns/__init__.py b/ns/__init__.py c/ns/m.py |
a directory that only ends with the name is not it | at .: setup / [tool.setuptools] / packages = ["acme"] / package-dir = { acme = "xacme" } ;; at b: HATCH acme | xacme/__init__.py acme/__init__.py b/acme/__init__.py | acme: b
a package and a module file are two as well | at a: HATCH acme ;; at b: flit / [tool.flit.module] / name = "acme" | a/acme/__init__.py b/acme.py |
two that ship the same directory are one root | at a: HATCH acme ;; at a/b: setup / [tool.setuptools.packages.find] / where = [".."] | a/acme/__init__.py | acme: a
portions of one namespace package: every root, in order | at b: HATCH ns ;; at a: HATCH ns ;; at c: HATCH x | b/ns/b1.py a/ns/a1/__init__.py c/ns/c1.py c/x/__init__.py | ns: a b; x: c
a regular package hides the portions | at a: HATCH ns ;; at b: HATCH ns | a/ns/a1.py b/ns/__init__.py | ns: b
a part below a regular package of another project provides nothing | at core: HATCH acme ;; at lab: setup / [tool.setuptools] / packages = ["acme.lab.x"] | core/acme/__init__.py lab/acme/__init__.py lab/acme/lab/x/__init__.py | acme: core
nor alone: the __init__ above it is not shipped | at lab: setup / [tool.setuptools] / packages = ["acme.lab.x"] | lab/acme/__init__.py lab/acme/lab/x/__init__.py |
a directory no project ships does not count | at a: HATCH acme | a/acme/__init__.py b/acme/__init__.py | acme: a
a root searched already is left out | at a: HATCH src/one two | a/src/one/__init__.py a/two/__init__.py | two: a | a/src
but counts: a name it ships too has no entry | at a: HATCH src/acme ;; at b: HATCH acme | a/src/acme/__init__.py b/acme/__init__.py | | a/src
the workspace root counts too | at .: HATCH acme ;; at b: HATCH acme | acme/__init__.py b/acme/__init__.py |
hatch's . names nothing | at a/b: HATCH . | a/b/__init__.py a/b/c/__init__.py |
and a portion it ships leaves the other | at a: HATCH src/ns ;; at b: HATCH ns | a/src/ns/m.py b/ns/n.py | ns: b | a/src
`.replaceAll(/HATCH ([^;|]+?) (?=;;|\|)/g, (_all, names: string) => {
    const list = JSON.stringify(names.split(' '));
    return `hatch / [tool.hatch.build.targets.wheel] / packages = ${list} `;
  }),
);

describe('isPythonProjectFile', () => {
  it('a file named exactly pyproject.toml or setup.cfg, at any depth', () => {
    const yes = 'pyproject.toml a/b/pyproject.toml setup.cfg a/setup.cfg'.split(' ');
    const no = 'setup.py a/my-pyproject.toml pyproject.toml/x a/setup.cfg.bak Setup.cfg'.split(' ');
    expect([...yes, ...no].filter((path) => isPythonProjectFile(wp(path)))).toEqual(yes);
  });
});

describe.each([
  ['a project whose config names no package', DEFAULTS, 30],
  ['setuptools', SETUPTOOLS, 35],
  ['the other backends', BACKENDS, 42],
  ['several projects', TOGETHER, 16],
])('projectPackagesOf: %s', (_name, rows, count) => {
  it('the table holds every row it was written with', () => {
    expect(rows).toHaveLength(count);
  });

  it.each(rows)('%s', (_what, projects, files, want, searched) => {
    expect(ships(projects, files, searched)).toBe(want);
  });
});

describe('projectPackagesOf: the names setuptools reserves', () => {
  it.each(RESERVED)('%s', (name) => {
    expect(ships('hatch', `p/${name}/__init__.py`)).toBe('');
    expect(ships('hatch', `p/acme/__init__.py p/${name}/__init__.py`)).toBe('acme: p');
  });
});
