import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  PYTHON_RELEASES,
  buildPythonTargets,
  isPyprojectFile,
  readPyproject,
  releasesOf,
} from './python-versions';

// BMO-160 part 1a (decisions 308b, 322, 322b). Expected values come from PEP 440 (final releases)
// and the decisions' rules, never from running the code.

const ALL = ['3.11', '3.12', '3.13', '3.14', '3.15'];
function wp(p: string): WorkspacePath {
  if (!isWorkspacePath(p)) throw new Error(`not a workspace path: ${p}`);
  return p;
}

const read = (text: string): unknown => readPyproject(text);
const project = (requiresPython: unknown): unknown => ({ kind: 'project', requiresPython });
const str = (value: string): unknown => project({ kind: 'string', value });
const unread = (reason: string): unknown => project({ kind: 'unread', reason });

describe('PYTHON_RELEASES', () => {
  it('is 3.11 through 3.15, oldest first (decision 308b, python.org 2026-12-06)', () => {
    expect([...PYTHON_RELEASES]).toEqual(ALL);
  });
});

describe('isPyprojectFile', () => {
  it.each([
    ['pyproject.toml', true],
    ['pkg/a/pyproject.toml', true],
    ['pkg/xpyproject.toml', false],
    ['pyproject.toml.bak', false],
    ['setup.cfg', false],
  ])('%s -> %s', (path, expected) => {
    expect(isPyprojectFile(wp(path))).toBe(expected);
  });
});

describe('readPyproject: the [project] table', () => {
  it('reads a basic string', () => {
    expect(read('[project]\nname = "a"\nrequires-python = ">=3.11"\n')).toEqual(str('>=3.11'));
  });
  it('reads a literal string, blanks around =, a comment after it', () => {
    expect(read("[project]\nrequires-python='>=3.12,<3.13'   # pinned\n")).toEqual(
      str('>=3.12,<3.13'),
    );
  });
  it('reads CRLF line ends', () => {
    expect(read('[project]\r\nrequires-python = ">=3.13"\r\n')).toEqual(str('>=3.13'));
  });
  it('allows blanks inside the header brackets and a comment after it', () => {
    expect(read('[ project ]  # meta\nrequires-python = "~=3.12"\n')).toEqual(str('~=3.12'));
  });
  it('keeps the value as written, inner blanks too', () => {
    expect(read('[project]\nrequires-python = " >= 3.11 , < 4 "\n')).toEqual(
      str(' >= 3.11 , < 4 '),
    );
  });
  it('has no [project] table: none (tool configuration only)', () => {
    expect(read('[tool.ruff]\nline-length = 100\n')).toEqual({ kind: 'none' });
  });
  it('an empty file is none', () => {
    expect(read('')).toEqual({ kind: 'none' });
  });
  it('[project] with no requires-python is absent', () => {
    expect(read('[project]\nname = "a"\n')).toEqual(project({ kind: 'absent' }));
  });
  it('requires-python after another table is not in [project]: absent', () => {
    expect(read('[project]\nname = "a"\n[tool.x]\nrequires-python = ">=3.12"\n')).toEqual(
      project({ kind: 'absent' }),
    );
  });
  it('[project.urls] closes the project table', () => {
    expect(read('[project]\n[project.urls]\nrequires-python = ">=3.12"\n')).toEqual(
      project({ kind: 'absent' }),
    );
  });
  it('[[tool.x]] closes the project table', () => {
    expect(read('[project]\n[[tool.x]]\nrequires-python = ">=3.12"\n')).toEqual(
      project({ kind: 'absent' }),
    );
  });
  it('requires-python before [project] (at top level) is not read', () => {
    expect(read('requires-python = ">=3.12"\n[project]\nname = "a"\n')).toEqual(
      project({ kind: 'absent' }),
    );
  });
  it('a table may come back after another one closed it', () => {
    expect(read('[tool.a]\nx = 1\n[project]\nrequires-python = ">=3.12"\n')).toEqual(str('>=3.12'));
  });
  // Round two.
  it('a key that only starts with requires-python is another key: absent', () => {
    expect(read('[project]\nrequires-python-x = ">=3.9"\n')).toEqual(project({ kind: 'absent' }));
  });
  it('an indented key line is a key line', () => {
    expect(read('[project]\n  requires-python = ">=3.12"\n')).toEqual(str('>=3.12'));
  });
  it('an indented header is a header: it closes [project]', () => {
    expect(read('[project]\n  [tool.x]\nrequires-python = ">=3.12"\n')).toEqual(
      project({ kind: 'absent' }),
    );
  });
  it('the key twice is unread only within [project]: one in another table is not counted', () => {
    const text = '[project]\nrequires-python = ">=3.11"\n[tool.x]\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.11'));
  });
});

describe('readPyproject: a line inside a value is not a header or a key', () => {
  it('a nested array line in a multi-line array does not close [project]', () => {
    const text = '[project]\nclassifiers = [\n  ["a", "b"],\n]\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('a [header]-like line inside a multi-line basic string is content', () => {
    const text = '[project]\ndescription = """\n[tool.x]\n"""\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('a [header]-like line inside a multi-line literal string is content', () => {
    const text = "[project]\nreadme = '''\n[tool.x]\n'''\nrequires-python = '>=3.12'\n";
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('a requires-python line inside a multi-line string is content', () => {
    const text = '[project]\ndescription = """\nrequires-python = ">=3.9"\n"""\n';
    expect(read(text)).toEqual(project({ kind: 'absent' }));
  });
  it('a [project] line inside a string elsewhere opens nothing', () => {
    expect(read('[tool.x]\ndoc = """\n[project]\nrequires-python = ">=3.9"\n"""\n')).toEqual({
      kind: 'none',
    });
  });
  it('a bracket inside a string does not change the depth', () => {
    const text = '[project]\nname = "a[b"\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('a bracket in a comment does not change the depth', () => {
    const text = '[project]\nname = "a" # [ open\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('an escaped quote does not end a basic string elsewhere', () => {
    const text = '[project]\nname = "a\\"[b"\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('an inline table line spanning nothing keeps depth 0 after it', () => {
    const text = '[project]\nlicense = { text = "MIT" }\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  // Round two.
  it('a backslash in a literal string is not an escape: the quote after it ends the string', () => {
    // 'a\' is the whole string; read as an escape, the array would stay open past the key line
    const text = `[project]\nx = ['a\\', 'b']\nrequires-python = ">=3.12"\n`;
    expect(read(text)).toEqual(str('>=3.12'));
  });
  // Sabotage gap (BMO-160 1a, mutant #4): only a basic string has escapes, so a literal value keeps
  // its backslash as written. tomllib on CPython 3.11, 3.12 and 3.14 reads '>=3.12\\x' the same.
  it('a backslash in a literal requires-python value is kept as written, not unread', () => {
    expect(read("[project]\nrequires-python = '>=3.12\\x'\n")).toEqual(str('>=3.12\\x'));
  });
  it('a { left open spans lines: a [header]-like line inside it is content', () => {
    const text = '[project]\nlicense = {\n[tool.x]\n}\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('a # inside a string starts no comment, so the [ after it opens nothing', () => {
    const text = '[project]\nx = ["#", "["]\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
});

describe('readPyproject: unread, never guessed', () => {
  it.each([
    [
      'a multi-line basic string',
      '[project]\nrequires-python = """>=3.12"""\n',
      'a multi-line string',
    ],
    [
      'a multi-line literal string',
      "[project]\nrequires-python = '''>=3.12'''\n",
      'a multi-line string',
    ],
    ['an escape', '[project]\nrequires-python = ">=3.\\u0031\\u0032"\n', 'an escape in the string'],
    [
      'an unterminated basic string',
      '[project]\nrequires-python = ">=3.12\n',
      'an unterminated string',
    ],
    [
      'an unterminated literal string',
      "[project]\nrequires-python = '>=3.12\n",
      'an unterminated string',
    ],
    ['not a string', '[project]\nrequires-python = 3.12\n', 'not a string'],
    ['an array', '[project]\nrequires-python = [">=3.12"]\n', 'not a string'],
    [
      'text after the string',
      '[project]\nrequires-python = ">=3.12" ">=3.13"\n',
      'text after the string',
    ],
    ['a quoted key', '[project]\n"requires-python" = ">=3.12"\n', 'a quoted key'],
    ['a literal-quoted key', "[project]\n'requires-python' = '>=3.12'\n", 'a quoted key'],
    [
      'the key twice',
      '[project]\nrequires-python = ">=3.11"\nrequires-python = ">=3.12"\n',
      'requires-python twice',
    ],
    [
      '[project] twice',
      '[project]\nname = "a"\n[project]\nrequires-python = ">=3.12"\n',
      '[project] twice',
    ],
  ])('%s', (_name, text, reason) => {
    expect(read(text)).toEqual(unread(reason));
  });
});

const range = (releases: readonly string[], below = false): unknown => ({
  kind: 'range',
  releases,
  below,
});
const notRead = (clause: string): unknown => ({
  kind: 'unread',
  reason: `specifier not read: ${clause}`,
});

// Decision 336e (C30): TOML 1.0 declares the project table in more ways than a [project] header:
// dotted keys (`project.requires-python = ...`), an inline table (`project = { ... }`), a quoted
// header (`["project"]`, the same table as [project]), and a sub-table header (`[project.urls]`)
// that creates it implicitly. The reader never reads these: each is unread, so the file governs
// with the default range and a note, never a silently wrong range. Every text below was checked with
// tomllib on CPython 3.14.2 (node_modules/.ctl/pv/c30/rows.py): each declares a project table.
const ELSEWHERE = 'project declared outside a [project] header';
describe('readPyproject: the project table declared outside a [project] header (336e)', () => {
  it.each([
    ['dotted keys in the root table', 'project.requires-python = ">=3.12"\n'],
    ['a quoted dotted key', '"project".requires-python = ">=3.12"\n'],
    ['a literal-quoted dotted key', "'project'.requires-python = '>=3.12'\n"],
    ['dotted keys with blanks around the dot', 'project . requires-python = ">=3.12"\n'],
    ['an inline table', 'project = { name = "a", requires-python = ">=3.12" }\n'],
    ['a quoted header', '["project"]\nrequires-python = ">=3.12"\n'],
    ['a literal-quoted header', "['project']\nrequires-python = '>=3.12'\n"],
    ['a quoted header with blanks', '[ "project" ]\nrequires-python = ">=3.12"\n'],
    ['a quoted sub-table header', '["project".urls]\nhome = "x"\n'],
    ['a sub-table header with no [project] header', '[project.urls]\nhome = "x"\n'],
    [
      'a dotted key after comments and blank lines, still in the root table',
      '# c\n\n  project.name = "a"\n[tool.x]\ny = 1\n',
    ],
  ])('%s: unread', (_name, text) => {
    expect(read(text)).toEqual(project({ kind: 'unread', reason: ELSEWHERE }));
  });
  // tomllib rejects this text (the project table declared twice); unread either way, never read.
  it('wins over a [project] header that would read', () => {
    const text = '["project"]\nname = "a"\n[project]\nrequires-python = ">=3.12"\n';
    expect(read(text)).toEqual(project({ kind: 'unread', reason: ELSEWHERE }));
  });
  it("a project key inside another table is that table's, not the project table", () => {
    // tomllib: tool.x.project, and no project table
    expect(read('[tool.x]\nproject = "y"\n')).toEqual({ kind: 'none' });
    expect(read('[project]\nrequires-python = ">=3.11"\n[tool.x]\nproject.y = 1\n')).toEqual(
      str('>=3.11'),
    );
  });
  it('keys that only start with project are not it', () => {
    expect(read('projects = 1\nproject-name = "a"\n')).toEqual({ kind: 'none' });
  });
  it('[project.urls] after a [project] header reads as before', () => {
    const text = '[project]\nrequires-python = ">=3.12"\n[project.urls]\nhome = "x"\n';
    expect(read(text)).toEqual(str('>=3.12'));
  });
  it('[["project"]] (an array of tables) is not the project table: none, as [[project]]', () => {
    expect(read('[["project"]]\nrequires-python = ">=3.12"\n')).toEqual({ kind: 'none' });
  });
});

describe('releasesOf: PEP 440 for final releases', () => {
  it.each([
    ['>=3.11', ALL, false],
    ['>=3.12', ['3.12', '3.13', '3.14', '3.15'], false],
    ['>=3.13', ['3.13', '3.14', '3.15'], false],
    ['>=3.10', ALL, true],
    ['>=3.8', ALL, true],
    ['>=3', ALL, true],
    ['>=2.7', ALL, true],
    ['>=3.12,<3.13', ['3.12'], false],
    ['>=3.12, <3.13', ['3.12'], false],
    [' >= 3.11 , < 4 ', ALL, false],
    ['<4', ALL, true],
    ['<3.14', ['3.11', '3.12', '3.13'], true],
    ['<=3.12', ['3.11', '3.12'], true],
    ['<=3.12.0', ['3.11', '3.12'], true],
    ['<3.12.1', ['3.11', '3.12'], true],
    ['<3.12.0', ['3.11'], true],
    ['>3.12', ['3.12', '3.13', '3.14', '3.15'], false],
    ['>3.12.9', ['3.12', '3.13', '3.14', '3.15'], false],
    ['>=3.11.4', ALL, false],
    ['>=3.12.3,<3.12.5', ['3.12'], false],
    ['>=3.12.3,<3.12.4', ['3.12'], false],
    ['>=3.12.3,<3.12.3', [], false],
    ['==3.12', ['3.12'], false],
    ['==3.12.*', ['3.12'], false],
    ['!=3.12.*', ['3.11', '3.13', '3.14', '3.15'], true],
    ['!=3.12', ALL, true],
    ['!=3.12.0', ALL, true],
    ['>=3.12,!=3.13.*', ['3.12', '3.14', '3.15'], false],
    ['~=3.11', ALL, false],
    ['~=3.12', ['3.12', '3.13', '3.14', '3.15'], false],
    ['~=3.12.2', ['3.12'], false],
    ['~=3.10', ALL, true],
    ['~=3.10.4', [], true],
    ['>=3.16', [], false],
    ['<3.11', [], true],
    ['==3.10.*', [], true],
    ['>=4', [], false],
    // Round two (checked with packaging 26.4 on CPython 3.11, red/rel2.py): points that meet nowhere.
    // ==3.12 is 3.12.0 only; <=3.12 is up to 3.12.0; >3.12 is after it.
    ['==3.12,>=3.12.1', [], false],
    ['>=3.12.1,<=3.12', [], false],
    ['<=3.12,>3.12', [], false],
    // below from 2.x only
    ['<3', [], true],
    [
      '>=2.7,!=3.0.*,!=3.1.*,!=3.2.*,!=3.3.*,!=3.4.*,!=3.5.*,!=3.6.*,!=3.7.*,!=3.8.*,!=3.9.*,!=3.10.*',
      ALL,
      true,
    ],
  ])('%s', (spec, releases, below) => {
    expect(releasesOf(spec)).toEqual(range(releases, below));
  });

  it.each([
    ['', ''],
    ['>=3.11,', ''],
    [',>=3.11', ''],
    ['3.12', '3.12'],
    ['===3.12', '===3.12'],
    ['>=3.12a1', '>=3.12a1'],
    ['>=3.12.0.1', '>=3.12.0.1'],
    ['==3.*', '==3.*'],
    ['==3.12.1', '==3.12.1'],
    ['==3', '==3'],
    ['>=3.*', '>=3.*'],
    ['~=3', '~=3'],
    ['>=v3.12', '>=v3.12'],
    ['>=3.12; python_version', '>=3.12; python_version'],
    ['>=3.11 <4', '>=3.11 <4'],
    ['=>3.11', '=>3.11'],
  ])('unread: %j', (spec, clause) => {
    expect(releasesOf(spec)).toEqual(notRead(clause));
  });

  it('names the first clause it cannot read', () => {
    expect(releasesOf('>=3.11, ===3.12, junk')).toEqual(notRead('===3.12'));
  });
});

const texts = (
  entries: Record<string, string | undefined>,
): Map<WorkspacePath, string | undefined> =>
  new Map(Object.entries(entries).map(([k, v]) => [wp(k), v]));
const PROJ = (spec: string): string => `[project]\nname = "x"\nrequires-python = "${spec}"\n`;

describe('buildPythonTargets (decision 322b)', () => {
  it('no pyproject: every file takes the default range', () => {
    const t = buildPythonTargets(texts({}), undefined);
    expect(t.targetOf(wp('a.py'))).toEqual({
      source: 'default',
      releases: ALL,
      note: null,
      declared: false,
    });
    expect(t.targetOf(wp('pkg/b.py'))).toEqual({
      source: 'default',
      releases: ALL,
      note: null,
      declared: false,
    });
  });

  it('the root pyproject governs every file under it', () => {
    const t = buildPythonTargets(texts({ 'pyproject.toml': PROJ('>=3.12') }), undefined);
    const expected = {
      source: 'pyproject.toml',
      releases: ALL.slice(1),
      note: null,
      declared: true,
    };
    expect(t.targetOf(wp('a.py'))).toEqual(expected);
    expect(t.targetOf(wp('pkg/sub/b.py'))).toEqual(expected);
  });

  it('the nearest enclosing project governs; an inner project never inherits', () => {
    const t = buildPythonTargets(
      texts({
        'pyproject.toml': PROJ('>=3.13'),
        'pkg/a/pyproject.toml': '[project]\nname = "a"\n',
        'pkg/b/pyproject.toml': PROJ('>=3.12,<3.13'),
      }),
      undefined,
    );
    expect(t.targetOf(wp('top.py'))).toEqual({
      source: 'pyproject.toml',
      releases: ['3.13', '3.14', '3.15'],
      note: null,
      declared: true,
    });
    expect(t.targetOf(wp('pkg/a/src/m.py'))).toEqual({
      source: 'pkg/a/pyproject.toml',
      releases: ALL,
      note: 'no requires-python in pkg/a/pyproject.toml',
      declared: false,
    });
    expect(t.targetOf(wp('pkg/b/m.py'))).toEqual({
      source: 'pkg/b/pyproject.toml',
      releases: ['3.12'],
      note: null,
      declared: true,
    });
    expect(t.targetOf(wp('pkg/c/m.py'))).toEqual({
      source: 'pyproject.toml',
      releases: ['3.13', '3.14', '3.15'],
      note: null,
      declared: true,
    });
  });

  it('a pyproject with no [project] table is passed over and the walk goes on', () => {
    const t = buildPythonTargets(
      texts({ 'pyproject.toml': PROJ('>=3.13'), 'pkg/pyproject.toml': '[tool.ruff]\nx = 1\n' }),
      undefined,
    );
    expect(t.targetOf(wp('pkg/m.py'))).toEqual({
      source: 'pyproject.toml',
      releases: ['3.13', '3.14', '3.15'],
      note: null,
      declared: true,
    });
  });

  it('a tool-only pyproject with nothing above it leaves the default', () => {
    const t = buildPythonTargets(texts({ 'pkg/pyproject.toml': '[tool.ruff]\n' }), undefined);
    expect(t.targetOf(wp('pkg/m.py'))).toEqual({
      source: 'default',
      releases: ALL,
      note: null,
      declared: false,
    });
  });

  it('a file beside a sibling package is not governed by it', () => {
    const t = buildPythonTargets(texts({ 'pkg/a/pyproject.toml': PROJ('>=3.13') }), undefined);
    expect(t.targetOf(wp('pkg/ab/m.py'))).toEqual({
      source: 'default',
      releases: ALL,
      note: null,
      declared: false,
    });
    expect(t.targetOf(wp('pkg/m.py'))).toEqual({
      source: 'default',
      releases: ALL,
      note: null,
      declared: false,
    });
  });

  it('an unread requires-python: the default range, reported, no walking past it', () => {
    const t = buildPythonTargets(
      texts({
        'pyproject.toml': PROJ('>=3.13'),
        'pkg/pyproject.toml': '[project]\nrequires-python = """>=3.12"""\n',
      }),
      undefined,
    );
    expect(t.targetOf(wp('pkg/m.py'))).toEqual({
      source: 'pkg/pyproject.toml',
      releases: ALL,
      note: 'pkg/pyproject.toml: requires-python not read: a multi-line string',
      declared: false,
    });
  });

  it('a specifier it cannot read: the default range, reported', () => {
    const t = buildPythonTargets(texts({ 'pyproject.toml': PROJ('>=3.12a1') }), undefined);
    expect(t.targetOf(wp('m.py'))).toEqual({
      source: 'pyproject.toml',
      releases: ALL,
      note: 'pyproject.toml: requires-python not read: specifier not read: >=3.12a1',
      declared: false,
    });
  });

  it('text that is not UTF-8 governs, with the default range, reported', () => {
    const t = buildPythonTargets(
      texts({ 'pyproject.toml': PROJ('>=3.13'), 'pkg/pyproject.toml': undefined }),
      undefined,
    );
    expect(t.targetOf(wp('pkg/m.py'))).toEqual({
      source: 'pkg/pyproject.toml',
      releases: ALL,
      note: 'pkg/pyproject.toml: could not be read as UTF-8 text',
      declared: false,
    });
  });

  it('a range below the floor is clamped to 3.11 and reported (decision 308b)', () => {
    const t = buildPythonTargets(texts({ 'svc/pyproject.toml': PROJ('>=3.10') }), undefined);
    expect(t.targetOf(wp('svc/m.py'))).toEqual({
      source: 'svc/pyproject.toml',
      releases: ALL,
      note: 'svc/pyproject.toml: requires >=3.10; checked from 3.11, decision 308b',
      declared: true,
    });
  });

  it('the note keeps the specifier as written, its blanks too', () => {
    const t = buildPythonTargets(texts({ 'svc/pyproject.toml': PROJ(' >=3.10 ') }), undefined);
    expect(t.targetOf(wp('svc/m.py'))).toEqual({
      source: 'svc/pyproject.toml',
      releases: ALL,
      note: 'svc/pyproject.toml: requires  >=3.10 ; checked from 3.11, decision 308b',
      declared: true,
    });
  });

  it('a range with no supported release: the default range, reported', () => {
    const t = buildPythonTargets(texts({ 'old/pyproject.toml': PROJ('<3.11') }), undefined);
    expect(t.targetOf(wp('old/m.py'))).toEqual({
      source: 'old/pyproject.toml',
      releases: ALL,
      note: 'old/pyproject.toml: requires <3.11; no release 3.11 to 3.15 satisfies it',
      declared: false,
    });
  });

  it('the config key overrides every pyproject', () => {
    const t = buildPythonTargets(
      texts({ 'pyproject.toml': PROJ('>=3.13'), 'pkg/pyproject.toml': PROJ('>=3.11') }),
      '>=3.12',
    );
    const expected = { source: 'config', releases: ALL.slice(1), note: null, declared: true };
    expect(t.targetOf(wp('m.py'))).toEqual(expected);
    expect(t.targetOf(wp('pkg/m.py'))).toEqual(expected);
  });

  it('a clamped config key is reported as config', () => {
    const t = buildPythonTargets(texts({}), '>=3.9');
    expect(t.targetOf(wp('m.py'))).toEqual({
      source: 'config',
      releases: ALL,
      note: 'config: requires >=3.9; checked from 3.11, decision 308b',
      declared: true,
    });
  });

  it('files of one governing pyproject share one target object', () => {
    const t = buildPythonTargets(texts({ 'pkg/pyproject.toml': PROJ('>=3.12') }), undefined);
    expect(t.targetOf(wp('pkg/a.py'))).toBe(t.targetOf(wp('pkg/sub/b.py')));
    expect(t.targetOf(wp('x.py'))).toBe(t.targetOf(wp('y/z.py')));
  });
});
