// `cpg impact`, from runImpact's doc comment: run() with the real engine over real git repositories.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { EngineConfig } from '@cpg/engine';
import { createEngine } from '@cpg/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gitRunner } from './git-changes';
import { captureIo } from './io';
import { EXIT, run } from './run';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function write(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function workspace(files: Readonly<Record<string, string>>, withGit = true): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-verb-'));
  roots.push(root);
  write(root, files);
  if (withGit) {
    const sh = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: root,
        env,
        stdio: 'pipe',
      });
    sh('init', '-q');
    sh('add', '-A');
    sh('commit', '-q', '-m', 'first');
  }
  return root;
}

async function cli(cwd: string, argv: string[], o: { git?: false; configs?: EngineConfig[] } = {}) {
  const io = captureIo();
  const code = await run(['impact', ...argv], io, {
    manifest: { bin: 'cpg', version: '9.8.7' },
    createEngine: (config) => {
      o.configs?.push(config);
      return createEngine(config);
    },
    ...(o.git === false ? {} : { git: gitRunner(env) }),
    cwd,
  });
  return { code, out: io.stdout, err: io.stderr };
}

const FILES = {
  'a.ts': 'export function f() {\n  return 1;\n}\nexport function gone() {}\n',
  'b.ts': "import { f, gone } from './a';\nexport function g() {\n  gone();\n  return f();\n}\n",
  'src/c.ts': "import { g } from '../b';\nexport class C {\n  m() {\n    return g();\n  }\n}\n",
};
const TESTS = 'tests: test files are not indexed by default, so affected tests are not listed';

describe('the uncommitted changes', () => {
  it('reports what a changed and a deleted function could break', async () => {
    const root = workspace(FILES);
    write(root, { 'a.ts': 'export function f() {\n  return 2;\n}\n', 'a.test.ts': 'x\n' });
    // A temporary directory of its own: other test files write to the shared one at the same time.
    const temp = workspace({}, false);
    vi.stubEnv('TMPDIR', temp);
    const r = await cli(root, []);
    expect(r.code).toBe(EXIT.OK);
    expect(r.out).toEqual([
      'changed: 1 declaration',
      '  a.ts:1 f (function), 1 direct use',
      'removed: 1 declaration',
      '  a.ts gone (function), 2 places may still use it:',
      '    b.ts:1 imports gone',
      '    b.ts:3 calls gone in g',
      'could break: at least 2 declarations in 2 files, 1 using the change directly',
      '  b.ts',
      '    2  g (function) calls f',
      '  src/c.ts',
      '    3  C.m (method), 2 hops away',
      'not indexed: a.test.ts',
      'seen: calls, imports and subclasses; not a function passed as a value, a JSX component, a property read or a type',
      TESTS,
    ]);
    // The old files' directory is gone again.
    expect(readdirSync(temp)).toEqual([]);
  });

  it('--format=json prints one cpg.impact.report with every part', async () => {
    const root = workspace(FILES);
    write(root, { 'a.ts': FILES['a.ts'].replace('1', '2') });
    const r = await cli(root, ['--format=json']);
    expect(r.out).toHaveLength(1);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({
      v: 1,
      kind: 'cpg.impact.report',
      tool: 'cpg@9.8.7',
      body: {
        root,
        target: null,
        changed: [{ name: 'f', kind: 'function', file: 'a.ts', line: 1, direct: 1 }],
        removed: [],
        declarations: 2,
        direct: 1,
        complete: true,
        notIndexed: [],
      },
    });
  });

  it('no change prints one line and indexes nothing; json is still a report', async () => {
    const root = workspace(FILES);
    const configs: EngineConfig[] = [];
    const r = await cli(root, [], { configs });
    expect(r).toEqual({ code: EXIT.OK, out: ['no changes since HEAD'], err: [] });
    expect(configs).toEqual([]);
    const json = await cli(root, ['--format=json']);
    expect(JSON.parse(json.out[0] ?? '')).toMatchObject({
      body: { changed: [], removed: [], declarations: 0, complete: true },
    });
  });

  it('a deleted file is removed with everything in it', async () => {
    const root = workspace({ ...FILES, 'z.ts': 'export function z() {}\n' });
    rmSync(join(root, 'z.ts'));
    expect((await cli(root, [])).out).toEqual([
      'removed: 2 declarations',
      '  z.ts z (module), no use left that the graph can see',
      '  z.ts z (function), no use left that the graph can see',
      'seen: calls, imports and subclasses; not a function passed as a value, a JSX component, a property read or a type',
      TESTS,
    ]);
  });

  it('from a directory inside the work tree, says the rest was not searched', async () => {
    const root = workspace({
      'pkg/k.py': 'def k():\n    return 1\ndef j():\n    k()\n',
      'top.py': 'from pkg.k import k\nk()\n',
    });
    write(root, { 'pkg/k.py': 'def k():\n    return 2\ndef j():\n    k()\n' });
    const r = await cli(join(root, 'pkg'), []);
    expect(r.out).toContain(
      'searched: only pkg/ of the git work tree; uses outside it are not listed',
    );
    const json = await cli(join(root, 'pkg'), ['--format=json']);
    expect(JSON.parse(json.out[0] ?? '').body).toMatchObject({ within: 'pkg/', complete: false });
  });

  it('never writes to the configured store: both graphs are in memory', async () => {
    const root = workspace({
      ...FILES,
      'cpg.config.yaml': 'version: 1\nconsumers:\n  store: falkor\n  inspect: true\n',
    });
    write(root, { 'a.ts': '' });
    const configs: EngineConfig[] = [];
    const r = await cli(root, [], { configs });
    expect(r.code).toBe(EXIT.OK);
    expect(configs.map((c) => [c.consumers.store, c.consumers.inspect])).toEqual([
      ['memory', false],
      ['memory', false],
    ]);
  });

  it('prints the warnings of the code as it is, not of the code as it was', async () => {
    const empty = '{ "files": [], "include": [] }\n';
    const root = workspace({ ...FILES, 'tsconfig.json': empty });
    write(root, { 'a.ts': '' });
    const warning = 'cpg: warning: ts config: tsconfig.json: governs no file';
    expect((await cli(root, [])).err.filter((l) => l.startsWith(warning))).toHaveLength(1);
    write(root, { 'tsconfig.json': '{ "include": ["**/*.ts"] }\n' });
    expect((await cli(root, [])).err).toEqual([]);
  });

  it('outside a work tree, or with no git, exits 1 and says a target needs none', async () => {
    const root = workspace(FILES, false);
    const r = await cli(root, []);
    expect(r).toMatchObject({ code: EXIT.FAILED, out: [] });
    expect(r.err).toEqual([
      `cpg: ${root} is not in a git work tree; name a declaration or a file to ask about it without git`,
    ]);
    expect((await cli(root, [], { git: false })).code).toBe(EXIT.FAILED);
    expect((await cli(root, ['f'], { git: false })).code).toBe(EXIT.OK);
  });

  it('an index that throws exits 1 with what it said', async () => {
    const io = captureIo();
    const code = await run(['impact', 'f'], io, {
      manifest: { bin: 'cpg', version: '9.8.7' },
      createEngine: (config) => ({
        ...createEngine(config),
        index: () => Promise.reject(new Error('disk on fire')),
      }),
      cwd: workspace(FILES, false),
    });
    expect({ code, out: io.stdout }).toEqual({ code: EXIT.FAILED, out: [] });
    expect(io.stderr[0]).toContain('impact failed: disk on fire');
  });

  it('a missing root exits 1 naming it', async () => {
    const root = workspace(FILES);
    const r = await cli(root, ['--workspace', 'nope']);
    expect(r).toMatchObject({ code: EXIT.FAILED, out: [] });
    expect(r.err[0]).toContain(join(root, 'nope'));
  });
});

describe('a target', () => {
  it.each([
    ['f', 'a.ts:1 f (function)'],
    ['C.m', 'src/c.ts:3 C.m (method)'],
    ['a.ts:2', 'a.ts:1 f (function)'],
    ['a.ts:2:5', 'a.ts:1 f (function)'],
    ['src/c.ts:4', 'src/c.ts:3 C.m (method)'],
  ])('%s is %s', async (target, line) => {
    const r = await cli(workspace(FILES), [target]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.out[0]).toBe('asked about: 1 declaration');
    expect(r.out[1]).toContain(line);
  });

  it('a file is everything it declares', async () => {
    const r = await cli(workspace(FILES), ['b.ts', '--format=json']);
    const { body } = JSON.parse(r.out[0] ?? '');
    expect(body.target).toBe('b.ts');
    expect(body.changed.map((d: { name: string }) => d.name)).toEqual(['b', 'g']);
    expect(body.files.map((g: { file: string }) => g.file)).toEqual(['src/c.ts']);
  });

  it('a path is read from the working directory first, then from the root', async () => {
    const root = workspace({ ...FILES, 'src/a.ts': 'export const inner = 1;\n' });
    const inner = await cli(join(root, 'src'), ['--workspace', '..', 'a.ts:1']);
    expect(inner.out[1]).toContain('src/a.ts:1 inner');
    const outer = await cli(join(root, 'src'), ['--workspace', '..', 'b.ts:2']);
    expect(outer.out[1]).toContain('b.ts:2 g');
  });

  it('several declarations of one name exit 2 and are listed', async () => {
    const root = workspace({ ...FILES, 'd.ts': 'export function f() {}\n' });
    const r = await cli(root, ['f']);
    expect(r).toMatchObject({ code: EXIT.USAGE, out: [] });
    expect(r.err[0]).toBe(
      "cpg: 'f' names 2 declarations; pass one as file:line\n  a.ts:1 f (function)\n  d.ts:1 f (function)",
    );
  });

  it('lists ten of many declarations of one name and counts the rest', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`m${i}.ts`, 'export function dup() {}\n']),
    );
    const listed = (await cli(workspace(files), ['dup'])).err[0]?.split('\n') ?? [];
    expect(listed).toHaveLength(12);
    expect(listed.at(-1)).toBe('  ... 2 more');
  });

  it.each([
    ['nope', "nothing in the graph is named 'nope'"],
    ['a.ts:900', 'no code at a.ts:900'],
    ['README.md', 'no code for README.md'],
  ])('%s, which names nothing, exits 2 saying so', async (target, message) => {
    const r = await cli(workspace({ ...FILES, 'README.md': 'x\n' }), [target]);
    expect(r).toMatchObject({ code: EXIT.USAGE, out: [] });
    expect(r.err[0]).toContain(message);
  });
});
