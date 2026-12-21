// The working tree's changes, read from real repositories by the installed git. Every expected value is
// what the test itself wrote: which lines it deleted and added, and the text it committed.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitError, gitRunner, patchLines, workingTreeChanges } from './git-changes';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = gitRunner(env);
const sh = (root: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd: root, env, stdio: 'pipe' });
};
const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
function dir(): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-git-'));
  roots.push(root);
  return root;
}
function repo(files: Readonly<Record<string, string>>): string {
  const root = dir();
  sh(root, 'init', '-q');
  sh(root, 'config', 'user.email', 'test@example.invalid');
  sh(root, 'config', 'user.name', 'test');
  write(root, files);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '--allow-empty', '-m', 'first');
  return root;
}
async function changesOf(root: string) {
  const { changes, before } = await workingTreeChanges(root, git);
  return {
    changes: Object.fromEntries(changes.map((c) => [c.path, { before: c.before, after: c.after }])),
    before: Object.fromEntries([...before].map(([path, text]) => [path, text.toString('utf8')])),
  };
}

describe('workingTreeChanges', () => {
  it('gives deleted lines at their old place, added ones at their new, and the old text', async () => {
    const root = repo({ 'a.ts': 'one\ntwo\nthree\nfour\n', 'same.ts': 'x\n' });
    write(root, { 'a.ts': 'zero\none\nthree\nFOUR\n' });
    expect(await changesOf(root)).toEqual({
      changes: {
        'a.ts': {
          before: [
            { line: 2, text: 'two' },
            { line: 4, text: 'four' },
          ],
          after: [
            { line: 1, text: 'zero' },
            { line: 4, text: 'FOUR' },
          ],
        },
      },
      before: { 'a.ts': 'one\ntwo\nthree\nfour\n' },
    });
  });

  it('sees staged and unstaged changes alike, against HEAD', async () => {
    const root = repo({ 'a.ts': '1\n', 'b.ts': '1\n' });
    write(root, { 'a.ts': '2\n' });
    sh(root, 'add', 'a.ts');
    write(root, { 'b.ts': '3\n' });
    expect(Object.keys((await changesOf(root)).changes)).toEqual(['a.ts', 'b.ts']);
  });

  it('a deleted file keeps its old text; new files are whole; an ignored one is not there', async () => {
    const root = repo({ 'gone.ts': 'a\n', '.gitignore': 'out/\n' });
    rmSync(join(root, 'gone.ts'));
    write(root, { 'staged.ts': 's\n', 'src/new.ts': 'n\n', 'out/x.ts': 'x\n' });
    sh(root, 'add', 'staged.ts');
    expect(await changesOf(root)).toEqual({
      changes: {
        'gone.ts': { before: [{ line: 1, text: 'a' }], after: [] },
        'staged.ts': { before: [], after: 'all' },
        'src/new.ts': { before: [], after: 'all' },
      },
      before: { 'gone.ts': 'a\n' },
    });
  });

  it('a renamed file is one deleted and one new, whatever diff.renames says', async () => {
    const root = repo({ 'old.ts': 'a\nb\nc\n' });
    sh(root, 'config', 'diff.renames', 'copies');
    renameSync(join(root, 'old.ts'), join(root, 'new.ts'));
    sh(root, 'add', '-A');
    const { changes } = await changesOf(root);
    expect(changes['new.ts']).toEqual({ before: [], after: 'all' });
    expect(changes['old.ts']?.before).toHaveLength(3);
  });

  it('reads names git quotes: spaces, quotes, tabs, newlines and non-ASCII', async () => {
    const odd = ['with space.ts', 'q"uote.ts', 'tab\there.ts', 'new\nline.ts', 'é/ü.ts', 'b\\s.ts'];
    const root = repo(Object.fromEntries(odd.map((name) => [name, `${name.length}\n`])));
    write(root, Object.fromEntries(odd.map((name) => [name, 'new\n'])));
    const { changes, before } = await changesOf(root);
    for (const name of odd) {
      expect(changes[name]?.after).toEqual([{ line: 1, text: 'new' }]);
      expect(before[name]).toBe(`${name.length}\n`);
    }
    expect(Object.keys(changes)).toHaveLength(odd.length);
  });

  it('a changed line that looks like a diff header is a changed line', async () => {
    const root = repo({ 'a.sql': '-- a/x.ts\n@@ -1 +1 @@\nkeep\n', 'z.ts': 'z\n' });
    write(root, { 'a.sql': '++ b/y.ts\nkeep\n', 'z.ts': 'Z\n' });
    const { changes } = await changesOf(root);
    expect(changes['a.sql']).toEqual({
      before: [
        { line: 1, text: '-- a/x.ts' },
        { line: 2, text: '@@ -1 +1 @@' },
      ],
      after: [{ line: 1, text: '++ b/y.ts' }],
    });
    expect(Object.keys(changes)).toEqual(['a.sql', 'z.ts']);
  });

  it('is not bent by the user’s diff settings', async () => {
    const root = repo({ 'a.ts': '1\n2\n3\n4\n5\n' });
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true'],
      ['diff.external', 'false'],
      ['diff.interHunkContext', '10'],
      ['diff.context', '9'],
      ['color.ui', 'always'],
      ['core.quotePath', 'false'],
    ] as const) {
      sh(root, 'config', key, value);
    }
    write(root, { 'a.ts': 'I\n2\n3\n4\nV\n' });
    expect((await changesOf(root)).changes['a.ts']).toEqual({
      before: [
        { line: 1, text: '1' },
        { line: 5, text: '5' },
      ],
      after: [
        { line: 1, text: 'I' },
        { line: 5, text: 'V' },
      ],
    });
  });

  it('from a subdirectory, sees only its files, by paths relative to it', async () => {
    const root = repo({ 'pkg/a.ts': '1\n', 'top.ts': '1\n' });
    write(root, { 'pkg/a.ts': '2\n', 'top.ts': '2\n', 'pkg/n.ts': 'n\n', 'n.ts': 'n\n' });
    const { changes, before } = await changesOf(join(root, 'pkg'));
    expect(Object.keys(changes)).toEqual(['a.ts', 'n.ts']);
    expect(before).toEqual({ 'a.ts': '1\n' });
  });

  it('a repository with no commit is all new', async () => {
    const root = dir();
    sh(root, 'init', '-q');
    write(root, { 'a.ts': '1\n', 'b.ts': '1\n' });
    sh(root, 'add', 'a.ts');
    expect((await changesOf(root)).changes).toEqual({
      'a.ts': { before: [], after: 'all' },
      'b.ts': { before: [], after: 'all' },
    });
  });

  it('never gives a symlink’s target as a file’s old text', async () => {
    const root = repo({ 'a.ts': '1\n' });
    symlinkSync('a.ts', join(root, 'link.ts'));
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'link');
    rmSync(join(root, 'link.ts'));
    write(root, { 'link.ts': 'real\n' });
    expect((await changesOf(root)).before).toEqual({});
  });

  it('an untracked repository inside is not a file', async () => {
    const root = repo({ 'a.ts': '1\n' });
    mkdirSync(join(root, 'inner'));
    sh(join(root, 'inner'), 'init', '-q');
    write(root, { 'inner/x.ts': 'x\n' });
    expect((await changesOf(root)).changes).toEqual({});
  });

  it('says when there is no work tree, and when there is no git', async () => {
    const root = dir();
    await expect(workingTreeChanges(root, git)).rejects.toThrow(
      new GitError(`${root} is not in a git work tree`),
    );
    const none = gitRunner({ PATH: '/nonexistent' });
    await expect(workingTreeChanges(root, none)).rejects.toThrow(/^cannot run git/);
  });

  it('a git that exits without reading its input answers by its exit code, not the broken pipe', async () => {
    // More input than a pipe holds, so the write meets EPIPE once the stand-in git has exited.
    const bin = dir();
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const early = gitRunner({ PATH: bin });
    await expect(early(dir(), ['hash-object', '--stdin'], 'x'.repeat(1 << 20))).resolves.toEqual(
      Buffer.alloc(0),
    );
  });
});

describe('patchLines', () => {
  it('a hunk with no count is one line; "no newline" is no line', () => {
    const patch = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -7 +7 @@ f() {',
      '-x',
      '\\ No newline at end of file',
      '+y',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    expect([...patchLines(patch)]).toEqual([
      ['a.ts', { before: [{ line: 7, text: 'x' }], after: [{ line: 7, text: 'y' }] }],
    ]);
  });
});
