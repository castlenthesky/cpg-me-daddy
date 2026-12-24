// The pyproject.toml half of the manifest pass (schema version 15, ND-17, U5a). Expected values are
// the contract's (pyproject-manifest.ts doc), by hand.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import { pypiManifestOp, readPyprojectManifest } from './pyproject-manifest';

const wp = (s: string): WorkspacePath => {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
};
const REV = 'ab'.repeat(32);
const BUILD = 'e1'.repeat(32);

const ACME = [
  '[build-system]',
  'requires = ["hatchling"]  # not a dependency',
  '',
  '[project]',
  'name = "acme-core"',
  "version = '1.2.0'",
  'description = "the [core]"',
  'dependencies = [',
  '  "requests>=2",  # http',
  '  \'PyYAML ; python_version >= "3.8"\',',
  '  "acme_util",',
  '  "  Spaced.Name[x] == 1",',
  ']',
  '',
  '[project.optional-dependencies]',
  'test = ["pytest>=8", "coverage"]',
  'docs = [',
  '  "sphinx",',
  ']',
  '',
  '[tool.uv.sources]',
  'acme-util = { workspace = true }',
  'coverage = { path = "../cov" }',
  '',
  '[tool.other]',
  'dependencies = ["not-me"]',
].join('\n');

const edgeLine = (e: {
  type: string;
  toKey: string;
  properties: Readonly<Record<string, unknown>>;
}) =>
  `${e.type} ${e.toKey}${Object.keys(e.properties).length > 0 ? ` ${JSON.stringify(e.properties)}` : ''}`;

describe('readPyprojectManifest', () => {
  it('reads name, version, the requirements in order, and the uv sources', () => {
    expect(readPyprojectManifest(ACME)).toEqual({
      kind: 'project',
      name: 'acme-core',
      version: '1.2.0',
      requirements: [
        { group: 'dependencies', name: 'requests', spec: 'requests>=2' },
        { group: 'dependencies', name: 'PyYAML', spec: 'PyYAML ; python_version >= "3.8"' },
        { group: 'dependencies', name: 'acme_util', spec: 'acme_util' },
        { group: 'dependencies', name: 'Spaced.Name', spec: 'Spaced.Name[x] == 1' },
        { group: 'optional-dependencies.test', name: 'pytest', spec: 'pytest>=8' },
        { group: 'optional-dependencies.test', name: 'coverage', spec: 'coverage' },
        { group: 'optional-dependencies.docs', name: 'sphinx', spec: 'sphinx' },
      ],
      sources: new Map([
        ['acme-util', true],
        ['coverage', false],
      ]),
    });
  });

  it('basic-string escapes; a string with no name is skipped', () => {
    const text = '[project]\nname = "a\\"b"\ndependencies = ["x\\\\y", ">=1", ""]\n';
    expect(readPyprojectManifest(text)).toEqual({
      kind: 'project',
      name: 'a"b',
      requirements: [{ group: 'dependencies', name: 'x', spec: 'x\\y' }],
      sources: new Map(),
    });
  });

  it('a [project] with neither key, and no [project] at all, have no name and no requirements', () => {
    for (const text of [
      '[project]\ndynamic = ["dependencies"]\n',
      '[tool.black]\nline-length = 88\n',
      '',
    ]) {
      expect(readPyprojectManifest(text)).toEqual({
        kind: 'project',
        requirements: [],
        sources: new Map(),
      });
    }
  });

  it('a skipped key holding inline tables, on one line or many, spoils nothing', () => {
    const text = [
      '[project]',
      'authors = [{ name = "A", email = "a@x" }]',
      'maintainers = [',
      '  { name = "B" },',
      ']',
      'keywords = ["dependencies = [", "x"]',
      'dependencies = ["requests"]',
    ].join('\n');
    expect(readPyprojectManifest(text)).toEqual({
      kind: 'project',
      requirements: [{ group: 'dependencies', name: 'requests', spec: 'requests' }],
      sources: new Map(),
    });
  });

  it.each([
    ['an array that never closes', '[project]\ndependencies = [\n  "a",\n'],
    ['an array holding a non-string', '[project]\ndependencies = ["a", 3]\n'],
    ['an array holding a multi-line string', '[project]\ndependencies = ["""a"""]\n'],
  ])('%s is unknown', (_label, text) => {
    expect(readPyprojectManifest(text)).toEqual({ kind: 'unknown' });
  });
});

// Round two (test review).
const project = (text: string) => readPyprojectManifest(text);
const reqs = (text: string): unknown => {
  const read = project(text);
  return read.kind === 'project' ? read.requirements.map((r) => [r.group, r.name, r.spec]) : read;
};
const linkOf = (text: string): unknown[] =>
  pypiManifestOp(wp('pyproject.toml'), REV, text, 1, BUILD)
    .edges.filter((e) => e.type === 'REQUIRES')
    .map((e) => [e.toKey, e.properties['link']]);

describe('readPyprojectManifest, round two', () => {
  // Loop 14 decision 665, the test review: git on Windows writes these line ends, and the header was lost.
  it('CRLF line ends change nothing', () => {
    expect(readPyprojectManifest(ACME.replaceAll('\n', '\r\n'))).toEqual(
      readPyprojectManifest(ACME),
    );
  });

  it('a bad extra array makes the text unknown, as a bad dependencies array does', () => {
    expect(project('[project.optional-dependencies]\ntest = ["a", 3]\n')).toEqual({
      kind: 'unknown',
    });
    expect(project('[project.optional-dependencies]\ntest = [\n "a",\n')).toEqual({
      kind: 'unknown',
    });
  });

  it('sources: keys normalized, quoted keys unquoted; workspace = true only as a key of the table', () => {
    const read = project(
      [
        '[tool.uv.sources]',
        'Acme_Util = { workspace = true }',
        'x = { workspace = false }',
        'y = { path = "workspace = true" }',
        '"acme.tools" = { workspace = true }',
      ].join('\n'),
    );
    expect(read.kind === 'project' ? [...read.sources] : read).toEqual([
      ['acme-util', true],
      ['x', false],
      ['y', false],
      ['acme-tools', true],
    ]);
  });

  it('dependencies come before the extras whatever the file order', () => {
    expect(
      reqs(
        '[project.optional-dependencies]\ntest = ["pytest"]\n[project]\ndependencies = ["requests"]\n',
      ),
    ).toEqual([
      ['dependencies', 'requests', 'requests'],
      ['optional-dependencies.test', 'pytest', 'pytest'],
    ]);
  });

  it('only [project] itself names the project: not an array table, not a [project.*] table', () => {
    expect(
      project('[project]\nname = "a"\n[[tool.x.items]]\nname = "evil"\ndependencies = ["evil"]\n'),
    ).toEqual({
      kind: 'project',
      name: 'a',
      requirements: [],
      sources: new Map(),
    });
    expect(
      project('[project]\nname = "a"\n[project.urls]\nname = "evil"\ndependencies = ["evil"]\n'),
    ).toEqual({
      kind: 'project',
      name: 'a',
      requirements: [],
      sources: new Map(),
    });
  });

  it('a name or version that is not one single-line string is absent, never unknown', () => {
    for (const line of ['name = "a\\tb"', 'name = """x"""', 'name = 3', 'version = "1']) {
      expect(project(`[project]\n${line}\n`)).toEqual({
        kind: 'project',
        requirements: [],
        sources: new Map(),
      });
    }
    expect(project('[project]\ndependencies = ["a\\tb"]\n')).toEqual({ kind: 'unknown' });
    expect(project('[project]\ndependencies = ["a" "b"]\n')).toEqual({ kind: 'unknown' });
  });

  it('a dependencies value that is no array is no requirement, and not unknown', () => {
    expect(reqs('[project]\ndependencies = "requests"\n')).toEqual([]);
  });

  it('trims both ends; the name ends alphanumeric', () => {
    expect(reqs('[project]\ndependencies = ["requests>=2  ", "foo-", "bar_ >=1"]\n')).toEqual([
      ['dependencies', 'requests', 'requests>=2'],
      ['dependencies', 'foo', 'foo-'],
      ['dependencies', 'bar', 'bar_ >=1'],
    ]);
  });

  it('comments anywhere: before a header, after one, after a value, inside an array, after its end', () => {
    const text = [
      '# top',
      '[project] # the project',
      'name = "a" # its name',
      'dependencies = [',
      '  # first',
      '  "x",',
      '  # between',
      '  "y"',
      '] # done',
    ].join('\n');
    expect(project(text)).toEqual({
      kind: 'project',
      name: 'a',
      requirements: [
        { group: 'dependencies', name: 'x', spec: 'x' },
        { group: 'dependencies', name: 'y', spec: 'y' },
      ],
      sources: new Map(),
    });
  });

  it('a string never runs past its line; a header may hold spaces', () => {
    expect(project('[ project ]\nname = "a\ndependencies = ["x"]\n')).toEqual({
      kind: 'project',
      requirements: [{ group: 'dependencies', name: 'x', spec: 'x' }],
      sources: new Map(),
    });
  });

  it('an array with a leading or doubled comma is no TOML array: unknown', () => {
    expect(project('[project]\ndependencies = [, "a"]\n')).toEqual({ kind: 'unknown' });
    expect(project('[project]\ndependencies = ["a",, "b"]\n')).toEqual({ kind: 'unknown' });
    expect(reqs('[project]\ndependencies = [\n  "a",\n]\n')).toEqual([['dependencies', 'a', 'a']]);
  });

  it('a quoted extra key keeps its dots', () => {
    expect(reqs('[project.optional-dependencies]\n"dev.tools" = ["x"]\n')).toEqual([
      ['optional-dependencies.dev.tools', 'x', 'x'],
    ]);
  });
});

describe('pypiManifestOp, round two', () => {
  it('one PACKAGE per purl, named as first written; every REQUIRES kept', () => {
    const op = pypiManifestOp(
      wp('pyproject.toml'),
      REV,
      '[project]\nname = "Acme_Core"\ndependencies = ["foo_bar"]\n[project.optional-dependencies]\nall = ["acme-core[test]", "Foo.Bar>=1"]\n',
      1,
      BUILD,
    );
    expect(op.nodes.slice(1).map((n) => [n.key, n.properties['name']])).toEqual([
      ['pkg:pypi/acme-core', 'Acme_Core'],
      ['pkg:pypi/foo-bar', 'foo_bar'],
    ]);
    expect(op.edges.filter((e) => e.type === 'REQUIRES').map((e) => e.toKey)).toEqual([
      'pkg:pypi/foo-bar',
      'pkg:pypi/acme-core',
      'pkg:pypi/foo-bar',
    ]);
  });

  it('links: a workspace source wins over a direct reference; a workspace = false source is unread', () => {
    expect(
      linkOf(
        '[project]\ndependencies = ["pkg @ file:///x", "x"]\n[tool.uv.sources]\npkg = { workspace = true }\nx = { workspace = false }\n',
      ),
    ).toEqual([
      ['pkg:pypi/pkg', 'workspace'],
      ['pkg:pypi/x', 'unread'],
    ]);
  });

  it('a name that makes no purl: the MANIFEST keeps it, no DECLARES_PACKAGE, no PACKAGE for it', () => {
    const op = pypiManifestOp(
      wp('pyproject.toml'),
      REV,
      '[project]\nname = "!!"\ndependencies = ["requests"]\n',
      1,
      BUILD,
    );
    expect(op.nodes[0]?.properties).toMatchObject({ status: 'ready', name: '!!' });
    expect(op.edges.map((e) => `${e.type} ${e.toKey}`)).toEqual([
      'SOURCE_FILE pyproject.toml',
      'REQUIRES pkg:pypi/requests',
    ]);
    expect(op.nodes.map((n) => n.key)).toEqual([
      'file:pyproject.toml:MANIFEST:$root',
      'pkg:pypi/requests',
    ]);
  });
});

describe('pypiManifestOp', () => {
  it('the MANIFEST, DECLARES_PACKAGE, then each REQUIRES with its link', () => {
    const op = pypiManifestOp(wp('libs/core/pyproject.toml'), REV, ACME, 4, BUILD);
    expect([op.kind, op.file, op.seq, op.revision_id, op.build]).toEqual([
      'replace-file',
      'libs/core/pyproject.toml',
      4,
      REV,
      BUILD,
    ]);
    expect(op.nodes[0]).toEqual({
      label: 'MANIFEST',
      key: 'file:libs/core/pyproject.toml:MANIFEST:$root',
      properties: {
        file: 'libs/core/pyproject.toml',
        revision_id: REV,
        ecosystem: 'pypi',
        root: 'libs/core',
        status: 'ready',
        name: 'acme-core',
        version: '1.2.0',
      },
    });
    expect(op.edges.map(edgeLine)).toEqual([
      'SOURCE_FILE libs/core/pyproject.toml',
      'DECLARES_PACKAGE pkg:pypi/acme-core',
      'REQUIRES pkg:pypi/requests {"group":"dependencies","spec":"requests>=2","link":"remote"}',
      'REQUIRES pkg:pypi/pyyaml {"group":"dependencies","spec":"PyYAML ; python_version >= \\"3.8\\"","link":"remote"}',
      'REQUIRES pkg:pypi/acme-util {"group":"dependencies","spec":"acme_util","link":"workspace"}',
      'REQUIRES pkg:pypi/spaced-name {"group":"dependencies","spec":"Spaced.Name[x] == 1","link":"remote"}',
      'REQUIRES pkg:pypi/pytest {"group":"optional-dependencies.test","spec":"pytest>=8","link":"remote"}',
      'REQUIRES pkg:pypi/coverage {"group":"optional-dependencies.test","spec":"coverage","link":"unread"}',
      'REQUIRES pkg:pypi/sphinx {"group":"optional-dependencies.docs","spec":"sphinx","link":"remote"}',
    ]);
    expect(
      op.nodes.slice(1).map((n) => [n.key, n.properties['name'], n.properties['ecosystem']]),
    ).toEqual([
      ['pkg:pypi/acme-core', 'acme-core', 'pypi'],
      ['pkg:pypi/requests', 'requests', 'pypi'],
      ['pkg:pypi/pyyaml', 'PyYAML', 'pypi'],
      ['pkg:pypi/acme-util', 'acme_util', 'pypi'],
      ['pkg:pypi/spaced-name', 'Spaced.Name', 'pypi'],
      ['pkg:pypi/pytest', 'pytest', 'pypi'],
      ['pkg:pypi/coverage', 'coverage', 'pypi'],
      ['pkg:pypi/sphinx', 'sphinx', 'pypi'],
    ]);
  });

  it('a direct reference is unread; a root pyproject has root `.`', () => {
    const text = '[project]\ndependencies = ["pkg @ https://x/pkg.whl"]\n';
    const op = pypiManifestOp(wp('pyproject.toml'), REV, text, 1, BUILD);
    expect(op.nodes[0]?.properties['root']).toBe('.');
    expect(op.edges.map(edgeLine)).toEqual([
      'SOURCE_FILE pyproject.toml',
      'REQUIRES pkg:pypi/pkg {"group":"dependencies","spec":"pkg @ https://x/pkg.whl","link":"unread"}',
    ]);
  });

  it.each([
    ['unreadable', undefined],
    ['unknown', '[project]\ndependencies = [\n'],
  ])('%s text: an error MANIFEST with its SOURCE_FILE alone', (_label, text) => {
    const op = pypiManifestOp(wp('a/pyproject.toml'), REV, text, 1, BUILD);
    expect(op.nodes).toEqual([
      {
        label: 'MANIFEST',
        key: 'file:a/pyproject.toml:MANIFEST:$root',
        properties: {
          file: 'a/pyproject.toml',
          revision_id: REV,
          ecosystem: 'pypi',
          root: 'a',
          status: 'error',
        },
      },
    ]);
    expect(op.edges.map(edgeLine)).toEqual(['SOURCE_FILE a/pyproject.toml']);
  });
});

// The index and the watch write pyproject manifests (U5a). Expected values by hand.
describe('index: one manifest replace-file per pyproject.toml', () => {
  it('a MANIFEST with its PACKAGEs, beside the npm ones', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-pyproject-'));
    try {
      await mkdir(join(root, 'libs/core'), { recursive: true });
      await writeFile(
        join(root, 'libs/core/pyproject.toml'),
        '[project]\nname = "acme_core"\ndependencies = ["requests>=2"]\n',
      );
      await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'web' }));
      await mkdir(join(root, 'bad'), { recursive: true });
      await writeFile(join(root, 'bad/pyproject.toml'), '[project]\ndependencies = [\n');
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
      try {
        const config = { root };
        await engine.index(
          { config, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const { nodes, edges } = await engine.inspect(session, config);
        expect(
          nodes
            .filter((n) => n.type === 'MANIFEST')
            .map((n) => [n.id, n.data?.['ecosystem'], n.data?.['name'], n.data?.['status']])
            .toSorted((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
        ).toEqual([
          ['file:bad/pyproject.toml:MANIFEST:$root', 'pypi', undefined, 'error'],
          ['file:libs/core/pyproject.toml:MANIFEST:$root', 'pypi', 'acme_core', 'ready'],
          ['file:package.json:MANIFEST:$root', 'npm', 'web', 'ready'],
        ]);
        expect(
          edges
            .filter((e) => e.type === 'DECLARES_PACKAGE' || e.type === 'REQUIRES')
            .map((e) => `${e.type} ${e.target}`)
            .toSorted(),
        ).toEqual([
          'DECLARES_PACKAGE pkg:npm/web',
          'DECLARES_PACKAGE pkg:pypi/acme-core',
          'REQUIRES pkg:pypi/requests',
        ]);
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);

// Loop 13 decision 625: a script, an entry point or a tool's setting may name a private function, in words
// this reader does not parse. So every word of the text counts, a comment's too.
const manifestOf = (text: string | undefined) =>
  pypiManifestOp(wp('pyproject.toml'), REV, text, 1, BUILD).nodes[0]?.properties ?? {};
const entries = (text: string | undefined): unknown => manifestOf(text)['entries'];

// packaging.python.org, "Entry points specification" and "Writing your pyproject.toml"; python-poetry.org for
// its own two tables.
describe('pypiManifestOp: entries (schema version 28, loop 14 decision 665)', () => {
  it('the object references of every table that holds entry points, each once, by code unit', () => {
    const text = [
      '[project]',
      'name = "p"',
      '[project.scripts]',
      'p = "pkg.cli:main"  # the command',
      '"p-admin" = \'pkg.admin:App.run\'',
      '[project.gui-scripts]',
      'pw = " pkg.gui:main "',
      '[project.entry-points.pytest11]',
      'p = "pkg.plugin"',
      '[project.entry-points."p.hooks"]',
      'a = "pkg.hooks:Hook [extra]"',
      'b = "pkg.cli:main"',
      '[tool.poetry.scripts]',
      'q = "Other:main"',
      '[tool.poetry.plugins."q.hooks"]',
      'r = "other.hooks:run"',
    ].join('\n');
    expect(entries(text)).toEqual([
      'Other:main',
      'other.hooks:run',
      'pkg.admin:App.run',
      'pkg.cli:main',
      'pkg.gui:main',
      'pkg.hooks:Hook [extra]',
      'pkg.plugin',
    ]);
  });

  it('is what a project with no [project] table has too', () => {
    expect(entries('[tool.poetry.scripts]\nq = "q:main"\n')).toEqual(['q:main']);
  });

  // 5 and 6: TOML 1.0 has more than one way to write a table, and a newline may be CRLF.
  it.each([
    [
      'dotted keys',
      '[project]\nscripts.p = "a:main"\nentry-points.x.y = "b:c"\n',
      ['a:main', 'b:c'],
    ],
    ['a quoted header', '["project"."scripts"]\np = "a:main"\n', ['a:main']],
    ['a header with blanks', '[ project . scripts ]\np = "a:main"\n', ['a:main']],
    [
      'an inline table',
      '[project]\nscripts = { p = "a:main", q = "a:other" }\n',
      ['a:main', 'a:other'],
    ],
    ['CRLF line ends', '[project.scripts]\r\np = "a:main"\r\n', ['a:main']],
    [
      "Poetry's table for one script, new and old",
      '[tool.poetry.scripts]\nq = { reference = "q:main", type = "console" }\nr = { callable = "r:main", extras = ["x"] }\n',
      ['q:main', 'r:main'],
    ],
  ])('reads them written with %s', (_what, text, want) => {
    expect(entries(text)).toEqual(want);
  });

  it.each([
    ['no such table', '[project]\nname = "p"\n'],
    ['an empty one', '[project.scripts]\n[tool.x]\ny = "a:b"\n'],
    ['a script in a comment', '[project.scripts]\n# p = "a:main"\n'],
    ['a value that is no string', '[project.scripts]\np = 3\nq = ["a:main"]\nr = ""\n'],
    ["another tool's scripts", '[tool.pdm.scripts]\np = "a:main"\n[tool.x.scripts]\nq = "b:c"\n'],
    [
      'a table whose name goes on',
      '[project.scripts-x]\np = "a:b"\n[x.project.scripts]\nq = "c:d"\n',
    ],
    ['a table where a group of entry points stands', '[project.entry-points]\nx = "a:main"\n'],
    ['a text toml.ts does not read', '[project.scripts]\np = "a:main"\n[x]\nday = 2026-12-24\n'],
    ['a text that is unknown', '[project]\ndependencies = [\n[project.scripts]\np = "a:main"\n'],
    ['no text', undefined],
  ])('absent with %s', (_what, text) => {
    expect(Object.hasOwn(manifestOf(text), 'entries')).toBe(false);
  });
});

describe('pypiManifestOp: private_names (schema version 24)', () => {
  it('the words that start with one `_`, each once, by code unit', () => {
    const text = [
      '[project]',
      'name = "p"',
      '[project.scripts]',
      'p = "pkg.mod:_main"',
      "q = 'pkg._cli:_Run'",
      '[tool.x]',
      'hook = "_main"  # and _why',
      '_key = 1',
    ].join('\n');
    expect(manifestOf(text)['private_names']).toEqual(['_Run', '_cli', '_key', '_main', '_why']);
  });

  it.each([
    ['no such word', '[project]\nname = "p"\n'],
    ['only _ and dunders', '[tool.x]\nignore = ["_", "__init__.py", "__main__"]\n'],
    ['only a _ inside a word', '[tool.x]\npython_version = "a_b"\nc_ = 1\n'],
    ['a text that is unknown', '[project]\ndependencies = ["a", 3]\nx = "_main"\n'],
    ['no text', undefined],
  ])('absent with %s', (_what, text) => {
    expect(Object.hasOwn(manifestOf(text), 'private_names')).toBe(false);
  });
});
