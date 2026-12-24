// .gitignore matching. Expected values come from gitignore(5); the last block asks git itself.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isWorkspacePath, WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGitignoreRules } from './gitignore';

function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  return path;
}

/** Whether a root .gitignore holding `text` ignores the entry. */
function root(text: string, path: string, isDirectory = false): boolean {
  const rules = createGitignoreRules([]);
  rules.add(WORKSPACE_ROOT, text);
  return rules.ignores(wp(path), isDirectory);
}

describe('createGitignoreRules', () => {
  it.each([
    ['a name without a slash matches at any depth', '.env', 'a/b/.env', false, true],
    ['a name matches the whole segment only', '.env', 'a/.envrc', false, false],
    ['a leading slash anchors to its directory', '/dist', 'dist', true, true],
    ['an anchored name does not match deeper', '/dist', 'a/dist', true, false],
    ['a middle slash anchors too', 'docs/gen', 'a/docs/gen', true, false],
    ['a trailing slash matches a directory', 'logs/', 'a/logs', true, true],
    ['a trailing slash does not match a file', 'logs/', 'a/logs', false, false],
    ['* stays within one segment', 'a/*.log', 'a/b/c.log', false, false],
    ['* matches within the segment', 'a/*.log', 'a/c.log', false, true],
    ['? is exactly one character', 'f?.py', 'f.py', false, false],
    ['a class matches one of its characters', '*.py[cod]', 'm.pyc', false, true],
    ['a class refuses other characters', '*.py[cod]', 'm.pyi', false, false],
    ['a negated class', 'v[!0-9]', 'va', false, true],
    ['a negated class refuses its range', 'v[!0-9]', 'v1', false, false],
    ['leading **/ matches at depth zero', '**/gen', 'gen', true, true],
    ['middle /**/ spans zero directories', 'a/**/z', 'a/z', false, true],
    ['middle /**/ spans many directories', 'a/**/z', 'a/b/c/z', false, true],
    ['trailing /** matches what is inside', 'a/**', 'a/b', false, true],
    ['trailing /** does not match the directory itself', 'a/**', 'a', true, false],
    ['a comment is not a pattern', '#notes', '#notes', false, false],
    ['an escaped # is literal', '\\#notes', '#notes', false, true],
    ['an escaped ! is literal', '\\!keep', '!keep', false, true],
    ['trailing spaces are dropped', 'tmp   ', 'tmp', false, true],
    ['an escaped trailing space stays', 'tmp\\ ', 'tmp ', false, true],
    ['a name does not match the end of a longer one', '.env', 'a/my.env', false, false],
    ['CRLF line ends', 'one\r\ntwo\r\n', 'one', false, true],
    ['a byte order mark', '﻿one', 'one', false, true],
    ['regex characters are literal', 'a+(b).txt', 'a+(b).txt', false, true],
    ['a dot is not a wildcard', 'a.c', 'abc', false, false],
    ['matching is case sensitive', 'Build', 'build', true, false],
  ])('%s', (_name, pattern, path, isDirectory, expected) => {
    expect(root(pattern, path, isDirectory)).toBe(expected);
  });

  it('lets a later negation win, and a still later pattern win again', () => {
    expect(root('*.log\n!keep.log', 'keep.log')).toBe(false);
    expect(root('!keep.log\n*.log', 'keep.log')).toBe(true);
  });

  it('scopes a nested file to its own directory, over the files above it', () => {
    const rules = createGitignoreRules([]);
    rules.add(WORKSPACE_ROOT, '*.log\nbuild/');
    rules.add(wp('pkg'), '!keep.log\n!build/\n/local');
    expect(rules.ignores(wp('pkg/keep.log'), false)).toBe(false);
    expect(rules.ignores(wp('keep.log'), false)).toBe(true);
    expect(rules.ignores(wp('pkg/build'), true)).toBe(false);
    // judged on its own once its directory is re-included
    expect(rules.ignores(wp('pkg/build/out.js'), false)).toBe(false);
    expect(rules.ignores(wp('pkg/local'), false)).toBe(true);
    expect(rules.ignores(wp('local'), false)).toBe(false);
    expect(rules.ignores(wp('pkgx/local'), false)).toBe(false);
  });
});

/** A root .gitignore holding `text`, in a repository that tracks `tracked`. */
const rulesWith = (
  text: string,
  ...tracked: readonly string[]
): ReturnType<typeof createGitignoreRules> => {
  const rules = createGitignoreRules(tracked);
  rules.add(WORKSPACE_ROOT, text);
  return rules;
};

// Loop 14 decision 670: gitignore(5), "Files already tracked by Git are not affected".
describe('createGitignoreRules and what git tracks', () => {
  it('a tracked file is not ignored; its neighbours and its namesakes are', () => {
    const rules = rulesWith('**/package.json\n', 'z/package.json');
    expect(rules.ignores(wp('z/package.json'), false)).toBe(false);
    expect(rules.ignores(wp('z/v4/package.json'), false)).toBe(true);
    expect(rules.ignores(wp('package.json'), false)).toBe(true);
  });

  it('an ignored directory is entered for one, at any depth, and all else in it stays ignored', () => {
    const rules = rulesWith('gen/\n', 'gen/deep/kept.ts');
    expect(rules.ignores(wp('gen'), true)).toBe(false);
    expect(rules.ignores(wp('gen/deep'), true)).toBe(false);
    expect(rules.ignores(wp('gen/deep/kept.ts'), false)).toBe(false);
    expect(rules.ignores(wp('gen/other.ts'), false)).toBe(true);
    expect(rules.ignores(wp('gen/deep/other.ts'), false)).toBe(true);
    expect(rules.ignores(wp('gen/more'), true)).toBe(true);
    // Another `gen` holds none.
    expect(rules.ignores(wp('src/gen'), true)).toBe(true);
  });

  it('what a .gitignore re-includes under an ignored directory stays ignored, as in git', () => {
    const rules = rulesWith('gen/\n', 'gen/kept.ts');
    rules.add(wp('gen'), '!again.ts\n');
    expect(rules.ignores(wp('gen/again.ts'), false)).toBe(true);
  });

  it('a directory that no pattern matches is judged as before', () => {
    const rules = rulesWith('*.log\n', 'src/a.log');
    expect(rules.ignores(wp('src'), true)).toBe(false);
    expect(rules.ignores(wp('src/b.ts'), false)).toBe(false);
    expect(rules.ignores(wp('src/b.log'), false)).toBe(true);
  });

  it("a file in place of a tracked file's directory is ignored: only a directory holds one", () => {
    const rules = rulesWith('gen\n', 'gen/kept.ts');
    expect(rules.ignores(wp('gen'), false)).toBe(true);
  });

  it('a tracked submodule is entered whole, under an ignored directory too', () => {
    const rules = rulesWith('vendor/\n*.log\n', 'vendor/lib');
    expect(rules.ignores(wp('vendor'), true)).toBe(false);
    expect(rules.ignores(wp('vendor/lib'), true)).toBe(false);
    expect(rules.ignores(wp('vendor/lib/src'), true)).toBe(false);
    expect(rules.ignores(wp('vendor/lib/src/a.ts'), false)).toBe(false);
    expect(rules.ignores(wp('vendor/lib/a.log'), false)).toBe(true);
    expect(rules.ignores(wp('vendor/other.ts'), false)).toBe(true);
  });
});

describe('createGitignoreRules against git check-ignore', () => {
  const ignoreFiles: Readonly<Record<string, string>> = {
    '.': '*.log\n!important.log\nbuild/\n/root-only\ndocs/**/draft\ncache/**\n*.py[cod]\nvendor/*\n!vendor/keep/\n',
    pkg: '!build/\nlocal/\n!trace.log\n',
  };
  const files = [
    'a.log',
    'important.log',
    'src/b.log',
    'src/m.pyc',
    'src/m.py',
    'build/o.js',
    'src/build/o.js',
    'pkg/build/o.js',
    'pkg/build/x.log',
    'pkg/trace.log',
    'pkg/local/f',
    'local/f',
    'root-only',
    'src/root-only',
    'docs/draft',
    'docs/a/b/draft',
    'docs/a/final',
    'cache/x/y',
    'vendor/drop/f',
    'vendor/keep/f',
    'vendor/top',
  ];
  let dir = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cpg-gitignore-'));
    execFileSync('git', ['init', '-q', dir]);
    const all = [
      ...files.map((path) => [path, ''] as const),
      ...Object.entries(ignoreFiles).map(([d, text]) => [join(d, '.gitignore'), text] as const),
    ];
    await Promise.all(
      all.map(async ([path, text]) => {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
      }),
    );
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('agrees on every file, judging each directory on the way down', () => {
    const rules = createGitignoreRules([]);
    for (const [d, text] of Object.entries(ignoreFiles)) rules.add(wp(d), text);
    const ours = files.filter((file) => {
      const parts = file.split('/');
      return parts.some((_part, i) =>
        rules.ignores(wp(parts.slice(0, i + 1).join('/')), i < parts.length - 1),
      );
    });
    // core.excludesFile= keeps the developer's own global ignores out of the answer.
    const git = spawnSync(
      'git',
      ['-C', dir, '-c', 'core.excludesFile=', 'check-ignore', '--no-index', '--stdin'],
      { input: files.join('\n'), encoding: 'utf8' },
    );
    const theirs = git.stdout.split('\n').filter(Boolean);
    expect(theirs.length).toBeGreaterThan(8);
    expect(ours.toSorted()).toEqual(theirs.toSorted());
  });
});
