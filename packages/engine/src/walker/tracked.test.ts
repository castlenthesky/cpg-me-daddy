// trackedIgnored on real repositories (loop 14 decisions 669 and 670). Expected values from gitignore(5) ("Files
// already tracked by Git are not affected") and from the contract in tracked.ts, by hand.

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanEnv,
  git,
  gitTree,
  pathWithGit,
  pathWithoutGit,
  plainTree,
  removeTrees,
} from '../../test/support/git-tree';
import { trackedIgnored } from './tracked';

afterEach(removeTrees);

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

describe('trackedIgnored: what git tracks though a .gitignore matches it', () => {
  it('a tracked file that a pattern matches, and no other: sorted, relative to the root', async () => {
    const root = await gitTree(
      {
        '.gitignore': '**/package.json\ngen/\n',
        'pkg/package.json': '{}',
        'pkg/built/package.json': '{}',
        'gen/deep/kept.ts': '',
        'gen/dropped.ts': '',
        'a.ts': '',
        'b.ts': '',
      },
      ['.gitignore', 'pkg/package.json', 'gen/deep/kept.ts', 'a.ts'],
    );
    expect(await trackedIgnored(root, cleanEnv())).toEqual({
      paths: ['gen/deep/kept.ts', 'pkg/package.json'],
    });
  });

  it('is what the index of git holds now: added with no commit, and gone once it is removed from it', async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'a.log': '' }, []);
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: [] });
    git(root, 'add', '-f', 'a.log');
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: ['a.log'] });
    git(root, 'rm', '-q', '--cached', 'a.log');
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: [] });
  });

  it('takes any name as it is: spaces, quotes, letters beyond ASCII, a line end', async () => {
    const names = ['a b.log', 'é.log', 'q"uote.log', 'two\nlines.log'];
    const files = Object.fromEntries(names.map((name) => [name, '']));
    const root = await gitTree({ '.gitignore': '*.log\n', ...files }, names);
    expect((await trackedIgnored(root, cleanEnv())).paths).toEqual(names.toSorted());
  });

  it('a root below the top of the repository: its own files, relative to it', async () => {
    const root = await gitTree(
      { '.gitignore': '*.log\n', 'top.log': '', 'app/src/in.log': '', 'app/a.ts': '' },
      ['top.log', 'app/src/in.log', 'app/a.ts'],
    );
    expect(await trackedIgnored(join(root, 'app'), cleanEnv())).toEqual({ paths: ['src/in.log'] });
  });

  it('a submodule is one path, and is not asked about its own files', async () => {
    const lib = await gitTree({ '.gitignore': '*.log\n', 'lib.log': '' }, [
      '.gitignore',
      'lib.log',
    ]);
    git(lib, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x');
    const root = await gitTree({ 'a.ts': '' }, ['a.ts']);
    git(root, 'submodule', '--quiet', 'add', lib, 'vendor/lib');
    await writeFile(join(root, '.gitignore'), 'vendor/\n');
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: ['vendor/lib'] });
  });

  it('no repository: nothing is tracked, and nothing failed', async () => {
    const root = await plainTree({ '.gitignore': '*.log\n', 'a.log': '' });
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: [] });
  });

  it('knows "no repository" under a user\'s own language: git is asked in English', async () => {
    const root = await plainTree({ 'a.ts': '' });
    const english = 'fatal: not a git repository (or any of the parent directories): .git';
    const german = 'fatal: Kein Git-Repository (oder irgendein Elternverzeichnis): .git';
    const speaking = await pathWithGit(
      `if [ "$LC_ALL" = C ]; then echo '${english}' >&2; else echo '${german}' >&2; fi; exit 128`,
    );
    const env = { ...cleanEnv(), PATH: speaking, LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8' };
    expect(await trackedIgnored(root, env)).toEqual({ paths: [] });
  });

  it("asks the root's own repository, whatever a git hook's environment names", async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'mine.log': '' }, ['mine.log']);
    const other = await gitTree({ '.gitignore': '*.log\n', 'other.log': '' }, ['other.log']);
    const env = {
      ...cleanEnv(),
      GIT_DIR: join(other, '.git'),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(other, '.git', 'index'),
      GIT_PREFIX: 'x/',
    };
    expect(await trackedIgnored(root, env)).toEqual({ paths: ['mine.log'] });
  });
});

describe('trackedIgnored: when git cannot say', () => {
  it('git is not installed: a failure in a repository and below its top, none where there is no repository', async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'a.log': '', 'app/a.ts': '' }, ['a.log']);
    const env = { ...cleanEnv(), PATH: await pathWithoutGit() };
    const inside = await trackedIgnored(root, env);
    expect(inside.paths).toEqual([]);
    expect(inside.failure).toMatch(/cannot run git/);
    expect((await trackedIgnored(join(root, 'app'), env)).failure).toMatch(/cannot run git/);
    expect(await trackedIgnored(await plainTree({ 'a.ts': '' }), env)).toEqual({ paths: [] });
  });

  it('a damaged repository is a failure with what git says, not "no repository"', async () => {
    const root = await plainTree({ '.git': 'gitdir: /nowhere/at/all\n', 'a.ts': '' });
    const said = await trackedIgnored(root, cleanEnv());
    expect(said.paths).toEqual([]);
    expect(said.failure).toMatch(/^git ls-files failed: fatal: \S/);
  });

  it.each([
    ['2.43', 'fatal: not a git repository: /nowhere/at/all'],
    ['2.56', 'fatal: gitfile does not point to a valid repository: /w/.git'],
  ])('a damaged repository in the words of git %s', async (_version, words) => {
    const root = await gitTree({ 'a.ts': '' }, []);
    const env = { ...cleanEnv(), PATH: await pathWithGit(`echo '${words}' >&2; exit 128`) };
    expect(await trackedIgnored(root, env)).toEqual({
      paths: [],
      failure: `git ls-files failed: ${words}`,
    });
  });

  it('git fails: the line it says is fatal, past its warnings; else its exit code', async () => {
    const root = await gitTree({ 'a.ts': '' }, []);
    const saying = await pathWithGit('echo "warning: w" >&2; echo "fatal: boom" >&2; exit 3');
    const said = await trackedIgnored(root, { ...cleanEnv(), PATH: saying });
    expect(said).toEqual({ paths: [], failure: expect.stringContaining('fatal: boom') });
    expect(said.failure).not.toContain('warning: w');
    const silent = await pathWithGit('echo a.ts; exit 3');
    expect(await trackedIgnored(root, { ...cleanEnv(), PATH: silent })).toEqual({
      paths: [],
      failure: expect.stringMatching(/exit code 3/),
    });
  });

  it('git takes too long: it is stopped, though a program it started goes on, and the time is named', async () => {
    const root = await gitTree({ 'a.ts': '' }, []);
    const started = join(root, 'started');
    const slow = await pathWithGit(`touch '${started}'; sleep 60; echo late`);
    const start = performance.now();
    const said = await trackedIgnored(root, { ...cleanEnv(), PATH: slow }, 700);
    expect(said).toEqual({ paths: [], failure: expect.stringMatching(/\b700 ms\b/) });
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(await exists(started)).toBe(true);
  }, 30_000);
});

describe('trackedIgnored: a repository runs nothing and git writes nothing', () => {
  it("does not run the repository's core.fsmonitor", async () => {
    const root = await gitTree({ '.gitignore': '*.log\n', 'a.log': '' }, ['a.log']);
    const ran = join(root, 'RAN');
    const hook = join(root, 'monitor.sh');
    await writeFile(hook, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
    git(root, 'config', 'core.fsmonitor', hook);
    // The trap is live: git runs it when nobody switches it off.
    git(root, 'ls-files', '-ci', '--exclude-per-directory=.gitignore');
    expect(await exists(ran)).toBe(true);
    git(root, 'config', 'core.fsmonitor', hook.replace('monitor.sh', 'again.sh'));
    await writeFile(join(root, 'again.sh'), `#!/bin/sh\ntouch '${ran}2'\n`, { mode: 0o755 });
    expect(await trackedIgnored(root, cleanEnv())).toEqual({ paths: ['a.log'] });
    expect(await exists(`${ran}2`)).toBe(false);
  });

  it('asks one question, with no pager and no optional lock', async () => {
    const root = await gitTree({ 'a.ts': '' }, []);
    await mkdir(join(root, 'log'));
    const log = join(root, 'log', 'calls');
    const spy = await pathWithGit(`echo "locks=$GIT_OPTIONAL_LOCKS $*" >> '${log}'`);
    expect(await trackedIgnored(root, { ...cleanEnv(), PATH: spy })).toEqual({ paths: [] });
    const calls = (await readFile(log, 'utf8')).trimEnd().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^locks=0 /);
    expect(calls[0]).toContain('--no-pager');
    // Without a value the setting is on, which starts git's own monitor on macOS and Windows.
    expect(calls[0]).toContain(' -c core.fsmonitor=false ');
    expect(calls[0]).toMatch(/ ls-files -z -ci --exclude-per-directory=\.gitignore$/);
  });
});
