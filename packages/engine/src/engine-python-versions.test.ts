// BMO-160 1a R2, R3, R7 (decisions 322, 322b, 336): IndexReport.python over a real index of a temp
// workspace. Expected ranges come from python-versions.ts's doc comments (readPyproject, releasesOf,
// buildPythonTargets) and PEP 440; expected floors from the R5 form rules (each form's CPython check
// is python-floor.test.ts's). Nothing is captured from running the code under test.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { ConsumerSwitches, IndexConfig, IndexReport } from './port';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string | Uint8Array>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-py-versions-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
  return root;
}

const HEADLESS: ConsumerSwitches = { inspect: false, store: 'memory', vscode: false };

/** A dry-run index of `root` (no store), with `config` beside the root. */
async function index(
  root: string,
  config: Partial<IndexConfig> = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<IndexReport> {
  const engine = createEngine({ version: '0', consumers: HEADLESS });
  return engine.index(
    { config: { root, ...config }, session: null, resumeFrom: null },
    () => {},
    signal,
  );
}

const ALL = ['3.11', '3.12', '3.13', '3.14', '3.15'];
const PROJ = (spec: string): string => `[project]\nname = "p"\nrequires-python = "${spec}"\n`;
// PV1a (BMO-191): an engine built with no EngineDeps.locatePython judges nothing.
const OFF = { state: 'off', releases: [] };
const EMPTY = { targets: [], newerSyntax: [], floorUnknown: [], validity: OFF };

describe('IndexReport.python targets (R2, R3)', () => {
  it('an inner and an outer pyproject govern their own files; a tool-only one is passed over', async () => {
    const root = await tree({
      'pyproject.toml': PROJ('>=3.12'),
      'inner/pyproject.toml': PROJ('>=3.13'),
      // no [project] table: inner/tool/d.py is governed by inner/pyproject.toml
      'inner/tool/pyproject.toml': '[tool.ruff]\nline-length = 100\n',
      // a project that governs no indexed Python file has no entry
      'empty/pyproject.toml': PROJ('>=3.14'),
      'empty/notes.txt': 'n\n',
      // outer: a.py's 3.12 floor is its range's first release, so it is not newer
      'a.py': 'type X = int\n',
      'b.py': 'x = 1\n',
      // inner (3.13 to 3.15): a 3.14 t-string is after 3.13
      'inner/c.py': 'x = t"a"\n',
      // inner: a 3.12 floor is below 3.13, not after it
      'inner/tool/d.py': 'type Y = int\n',
      // not Python: counted by no target
      'web/app.ts': 'export const a = 1;\n',
    });
    const report = await index(root);
    expect(report.interrupted).toBe(false);
    expect(report.python).toEqual({
      // pyproject paths in code-unit order: 'inner/...' before 'pyproject.toml'
      targets: [
        {
          source: 'inner/pyproject.toml',
          releases: ['3.13', '3.14', '3.15'],
          note: null,
          files: 2,
        },
        {
          source: 'pyproject.toml',
          releases: ['3.12', '3.13', '3.14', '3.15'],
          note: null,
          files: 2,
        },
      ],
      newerSyntax: [
        { path: 'inner/c.py', floor: '3.14', form: 't-string', at: '1:4', lowest: '3.13' },
      ],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it("orders pyproject paths by code unit, then 'default' last; a project with no key is noted", async () => {
    const root = await tree({
      // ~=3.12 is >=3.12, ==3.*: 3.12 to 3.15
      'Z/pyproject.toml': PROJ('~=3.12'),
      'Z/m.py': 'x = 1\n',
      // a [project] table with no requires-python: the default range, noted
      'sub/pyproject.toml': '[project]\nname = "sub"\n',
      'sub/n.py': 'x = [*a for a in b]\n',
      // no governing pyproject: the default target
      'top.py': 'type X = int\n',
      'B.py': 'x = t"a"\n',
      'c.py': 'x = 1\n',
    });
    const report = await index(root);
    expect(report.python.targets).toEqual([
      {
        source: 'Z/pyproject.toml',
        releases: ['3.12', '3.13', '3.14', '3.15'],
        note: null,
        files: 1,
      },
      {
        source: 'sub/pyproject.toml',
        releases: ALL,
        note: 'no requires-python in sub/pyproject.toml',
        files: 1,
      },
      { source: 'default', releases: ALL, note: null, files: 3 },
    ]);
    // R7, in path order (code units: 'B.py' < 'sub/n.py' < 'top.py'). A 3.12 floor under the default
    // range counts: it is inside the range but above its first release, 3.11.
    expect(report.python.newerSyntax).toEqual([
      { path: 'B.py', floor: '3.14', form: 't-string', at: '1:4', lowest: '3.11' },
      {
        path: 'sub/n.py',
        floor: '3.15',
        form: 'comprehension-unpacking',
        at: '1:4',
        lowest: '3.11',
      },
      { path: 'top.py', floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
    ]);
  });

  it('a pyproject that is not UTF-8 governs with the default range, noted, and the index does not fail', async () => {
    const root = await tree({
      'pyproject.toml': PROJ('>=3.13'),
      // `[p` then two bytes that are not UTF-8
      'pkg/pyproject.toml': new Uint8Array([0x5b, 0x70, 0xff, 0xfe, 0x0a]),
      'pkg/m.py': 'type X = int\n',
      'n.py': 'x = 1\n',
    });
    const report = await index(root);
    expect(report.interrupted).toBe(false);
    expect(report.files.map((f) => f.path)).toEqual(['n.py', 'pkg/m.py']);
    expect(report.python).toEqual({
      targets: [
        {
          source: 'pkg/pyproject.toml',
          releases: ALL,
          note: 'pkg/pyproject.toml: could not be read as UTF-8 text',
          files: 1,
        },
        { source: 'pyproject.toml', releases: ['3.13', '3.14', '3.15'], note: null, files: 1 },
      ],
      newerSyntax: [
        { path: 'pkg/m.py', floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
      ],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('an unread requires-python and a range with no supported release each govern with a note', async () => {
    const root = await tree({
      'a/pyproject.toml': '[project]\nrequires-python = ">=3.12a1"\n',
      'a/m.py': 'x = 1\n',
      'b/pyproject.toml': PROJ('<3.11'),
      'b/m.py': 'x = 1\n',
      // below 3.11: clamped, decision 308b
      'c/pyproject.toml': PROJ('>=3.9'),
      'c/m.py': 'x = 1\n',
    });
    const report = await index(root);
    expect(report.python).toEqual({
      targets: [
        {
          source: 'a/pyproject.toml',
          releases: ALL,
          note: 'a/pyproject.toml: requires-python not read: specifier not read: >=3.12a1',
          files: 1,
        },
        {
          source: 'b/pyproject.toml',
          releases: ALL,
          note: 'b/pyproject.toml: requires <3.11; no release 3.11 to 3.15 satisfies it',
          files: 1,
        },
        {
          source: 'c/pyproject.toml',
          releases: ALL,
          note: 'c/pyproject.toml: requires >=3.9; checked from 3.11, decision 308b',
          files: 1,
        },
      ],
      newerSyntax: [],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('no Python file indexed: empty lists, pyprojects or not', async () => {
    const root = await tree({
      'pyproject.toml': PROJ('>=3.12'),
      'a.ts': 'export const a = 1;\n',
    });
    expect((await index(root)).python).toEqual(EMPTY);
  });

  it('an interrupted run reports the empty value', async () => {
    const root = await tree({ 'pyproject.toml': PROJ('>=3.12'), 'a.py': 'x = t"a"\n' });
    const report = await index(root, {}, AbortSignal.abort());
    expect(report.interrupted).toBe(true);
    expect(report.python).toEqual(EMPTY);
  });
});

describe('IndexReport.python with the config override (R1, R3, R7)', () => {
  it('pythonRequiresPython overrides every pyproject: one config target', async () => {
    const root = await tree({
      'pyproject.toml': PROJ('>=3.11'),
      'a.py': 'x = t"a"\n',
      'pkg/pyproject.toml': PROJ('>=3.14'),
      'pkg/b.py': 'type X = int\n',
      'c.py': 'x = [*a for a in b]\n',
    });
    const report = await index(root, { pythonRequiresPython: '>=3.13' });
    expect(report.python).toEqual({
      targets: [{ source: 'config', releases: ['3.13', '3.14', '3.15'], note: null, files: 3 }],
      // pkg/b.py's 3.12 floor is not after 3.13
      newerSyntax: [
        { path: 'a.py', floor: '3.14', form: 't-string', at: '1:4', lowest: '3.13' },
        { path: 'c.py', floor: '3.15', form: 'comprehension-unpacking', at: '1:4', lowest: '3.13' },
      ],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('a clamped override is noted as config', async () => {
    const root = await tree({ 'm.py': 'x = 1\n' });
    const report = await index(root, { pythonRequiresPython: '>=3.9' });
    expect(report.python).toEqual({
      targets: [
        {
          source: 'config',
          releases: ALL,
          note: 'config: requires >=3.9; checked from 3.11, decision 308b',
          files: 1,
        },
      ],
      newerSyntax: [],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('no override is auto: the pyprojects govern', async () => {
    const root = await tree({ 'pyproject.toml': PROJ('>=3.14'), 'm.py': 'x = 1\n' });
    const report = await index(root);
    expect(report.python.targets).toEqual([
      { source: 'pyproject.toml', releases: ['3.14', '3.15'], note: null, files: 1 },
    ]);
  });
});

describe('IndexReport.python newerSyntax: a floor above the whole range (R7)', () => {
  it('a 3.14 form under ==3.12.* is listed from 3.12; under >=3.11,<3.13 from 3.11', async () => {
    const root = await tree({
      // ==3.12.* allows 3.12 only; the t-string's 3.14 is after it (and outside the range)
      'pkg/pyproject.toml': PROJ('==3.12.*'),
      'pkg/a.py': 'x = t"a"\n',
      // >=3.11,<3.13 allows 3.11 and 3.12
      'two/pyproject.toml': PROJ('>=3.11,<3.13'),
      'two/b.py': 'x = t"a"\n',
    });
    const report = await index(root);
    expect(report.python).toEqual({
      targets: [
        { source: 'pkg/pyproject.toml', releases: ['3.12'], note: null, files: 1 },
        { source: 'two/pyproject.toml', releases: ['3.11', '3.12'], note: null, files: 1 },
      ],
      newerSyntax: [
        { path: 'pkg/a.py', floor: '3.14', form: 't-string', at: '1:4', lowest: '3.12' },
        { path: 'two/b.py', floor: '3.14', form: 't-string', at: '1:4', lowest: '3.11' },
      ],
      floorUnknown: [],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });
});

// R8 (decision 336c): a Python file that carries a syntaxError (L5f) has no floor the index can know.
// The two damaged texts are 3.13 and 3.15 syntax the pinned grammar does not parse (spec "Not in 1a":
// PEP 696 default 1:6 error, lazy import 1:0 error); CPython 3.13 parses the first and 3.15 the second,
// 3.11 neither (red/cpython-check.txt, round two).
describe('IndexReport.python floorUnknown (R8)', () => {
  const PEP_696 = 'def f[T = int](x):\n    return x\n';
  const LAZY = 'lazy import json\n';

  it('lists each damaged Python file by path with its damage position, never in newerSyntax', async () => {
    const root = await tree({
      'pyproject.toml': PROJ('>=3.11'),
      // pythonFloorOf finds the type_parameters outside the ERROR (3.12); the engine withholds it
      'gen.py': PEP_696,
      // no form at all: listed too
      'b/lazy.py': LAZY,
      // a clean 3.12 file beside them keeps its row
      'clean.py': 'type X = int\n',
    });
    const report = await index(root);
    expect(report.files.map((f) => [f.path, f.syntaxError])).toEqual([
      ['b/lazy.py', '1:0 error'],
      ['clean.py', undefined],
      ['gen.py', '1:6 error'],
    ]);
    expect(report.python).toEqual({
      targets: [{ source: 'pyproject.toml', releases: ALL, note: null, files: 3 }],
      newerSyntax: [
        { path: 'clean.py', floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
      ],
      // path order: 'b/lazy.py' < 'gen.py'
      floorUnknown: [
        { path: 'b/lazy.py', damagedAt: '1:0' },
        { path: 'gen.py', damagedAt: '1:6' },
      ],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('a damaged file under a range that would list its floor is still only floor-unknown', async () => {
    const root = await tree({ 'm.py': PEP_696 });
    const report = await index(root, { pythonRequiresPython: '>=3.11' });
    expect(report.python).toEqual({
      targets: [{ source: 'config', releases: ALL, note: null, files: 1 }],
      newerSyntax: [],
      floorUnknown: [{ path: 'm.py', damagedAt: '1:6' }],
      // PV1a: this engine has no locatePython
      validity: OFF,
    });
  });

  it('a damaged TypeScript file is not listed: Python files only', async () => {
    const root = await tree({ 'a.ts': 'const = ;\n', 'm.py': 'x = 1\n' });
    const report = await index(root);
    expect(report.files.find((f) => f.path === 'a.ts')?.syntaxError).toBeDefined();
    expect(report.python.floorUnknown).toEqual([]);
  });

  it('an interrupted run lists none', async () => {
    const root = await tree({ 'm.py': LAZY });
    const report = await index(root, {}, AbortSignal.abort());
    expect(report.interrupted).toBe(true);
    expect(report.python.floorUnknown).toEqual([]);
  });
});
