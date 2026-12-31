import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  archiveRows,
  expandBraces,
  extractCoords,
  fetchArchive,
  globToRegExp,
} from './check-archive-coords.mjs';

const LESSONS = readFileSync(new URL('../docs/outline/10-lessons.yaml', import.meta.url), 'utf8');

describe('archiveRows', () => {
  it('reads every row of 10-lessons.yaml as YAML does', () => {
    const rows = parse(LESSONS).archive_commits;
    expect(archiveRows(LESSONS)).toEqual(
      rows.map(({ commit, branch, from }) => ({ commit, branch, from })),
    );
  });

  it('a commit that is fetched has a ref of its own, which no prune removes; another is on master', () => {
    const refs = archiveRows(LESSONS).map(({ branch, from }) => [from !== undefined, branch]);
    expect(refs).toEqual([
      [false, 'origin/master'],
      [true, 'refs/archive/discovery'],
      [true, 'refs/archive/m0-calls-symbols'],
      [true, 'refs/archive/research-sweep'],
      [false, 'origin/master'],
    ]);
  });
});

describe('fetchArchive (loop 15 decision 704)', () => {
  // No GIT_* from a hook and no user config: only the two throwaway repositories.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'probe',
    GIT_AUTHOR_EMAIL: 'probe@example.com',
    GIT_COMMITTER_NAME: 'probe',
    GIT_COMMITTER_EMAIL: 'probe@example.com',
  };
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  let dir;
  let clone;
  let commit;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cpg-archive-'));
    const origin = join(dir, 'origin');
    clone = join(dir, 'clone');
    git(dir, 'init', '-q', '-b', 'master', origin);
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'master');
    git(origin, 'switch', '-q', '--orphan', 'old');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'old');
    commit = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'update-ref', 'refs/pull/20/head', commit);
    git(origin, 'switch', '-q', 'master');
    git(origin, 'branch', '-q', '-D', 'old');
    git(dir, 'clone', '-q', `file://${origin}`, clone);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const row = (from) => ({ commit, branch: 'refs/archive/old', from });

  it("puts a pull request's head on the row's ref", () => {
    expect(fetchArchive([row('refs/pull/20/head')], clone)).toEqual([]);
    expect(git(clone, 'rev-parse', 'refs/archive/old')).toBe(commit);
  });

  // Loop 15 item 7: a prune removes what origin does not have, from refs/remotes/origin alone.
  it('a `git fetch --prune` leaves it, and the commit is still reached by its ref', () => {
    expect(fetchArchive([row('refs/pull/20/head')], clone)).toEqual([]);
    git(clone, 'fetch', '-q', '--prune', 'origin');
    expect(git(clone, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/archive')).toBe(
      `refs/archive/old ${commit}`,
    );
    expect(git(clone, 'merge-base', commit, 'refs/archive/old')).toBe(commit);
  });

  it('puts a commit asked for by its full id on the ref', () => {
    expect(fetchArchive([row(commit)], clone)).toEqual([]);
    expect(git(clone, 'rev-parse', 'refs/archive/old')).toBe(commit);
  });

  it('names each commit origin does not serve, and still fetches the others', () => {
    const gone = { commit: 'a'.repeat(40), branch: 'refs/archive/gone', from: 'a'.repeat(40) };
    const failed = fetchArchive([gone, row('refs/pull/20/head')], clone);
    expect(failed).toEqual([expect.stringContaining(gone.commit)]);
    expect(git(clone, 'rev-parse', 'refs/archive/old')).toBe(commit);
  });

  it('asks for nothing when a branch has the commit', () => {
    expect(fetchArchive([row(undefined)], clone)).toEqual([]);
    expect(git(clone, 'for-each-ref', '--format=%(refname)', 'refs/archive')).toBe('');
  });
});

describe('expandBraces', () => {
  it('expands every brace set into each combination', () => {
    expect(expandBraces('a/{b,c}/x{1,2}.ts')).toEqual([
      'a/b/x1.ts',
      'a/b/x2.ts',
      'a/c/x1.ts',
      'a/c/x2.ts',
    ]);
  });

  it('keeps an empty alternative (docker/falkordb{,.dev}.yml)', () => {
    expect(expandBraces('docker/falkordb{,.dev}.yml')).toEqual([
      'docker/falkordb.yml',
      'docker/falkordb.dev.yml',
    ]);
  });
});

describe('globToRegExp', () => {
  it('lets ** cross directories but not *', () => {
    expect(globToRegExp('pkg/**').test('pkg/a/b.ts')).toBe(true);
    expect(globToRegExp('pkg/*.ts').test('pkg/a.ts')).toBe(true);
    expect(globToRegExp('pkg/*.ts').test('pkg/a/b.ts')).toBe(false);
    expect(globToRegExp('pkg/*.ts').test('pkgXa.ts')).toBe(false);
  });
});

describe('extractCoords', () => {
  it('reads sha coordinates and drops a :line suffix and trailing punctuation', () => {
    const text = 'see `27361a3:src/a.ts:224`, and 21754b4:b/c.ts.\nnot a coord: 12:30';
    expect(extractCoords(text)).toEqual([
      { ref: '27361a3', path: 'src/a.ts', line: 1 },
      { ref: '21754b4', path: 'b/c.ts', line: 1 },
    ]);
  });

  it('maps declared shorthand letters and ignores undeclared ones', () => {
    const text = '- { c: "M:packages/x.ts, M:src/y.ts", why: "Q:not/a.ts" }';
    expect(extractCoords(text, { M: '27361a3' })).toEqual([
      { ref: '27361a3', path: 'packages/x.ts', line: 1 },
      { ref: '27361a3', path: 'src/y.ts', line: 1 },
    ]);
  });
});
