// Real git repositories on tmp trees, for the tests of what git tracks (loop 14 decision 670).

import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const made: string[] = [];

/** Removes every directory these helpers made. */
export async function removeTrees(): Promise<void> {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cpg-tracked-'));
  made.push(dir);
  return dir;
}

export async function writeTree(
  root: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const at = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await mkdir(dirname(at), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- a few small files
    await writeFile(at, text);
  }
}

/** The environment with no GIT_* of a hook and no user configuration. */
export const cleanEnv = (): Record<string, string | undefined> => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
});

export const git = (root: string, ...args: readonly string[]): string =>
  execFileSync('git', ['-C', root, '-c', 'protocol.file.allow=always', ...args], {
    env: cleanEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

/** A directory with `files` that is no repository. */
export async function plainTree(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await tmp();
  await writeTree(root, files);
  return root;
}

/** A repository with `files`, of which it tracks `tracked`, each added by force. */
export async function gitTree(
  files: Readonly<Record<string, string>>,
  tracked: readonly string[],
): Promise<string> {
  const root = await plainTree(files);
  git(root, 'init', '-q');
  if (tracked.length > 0) git(root, 'add', '-f', '--', ...tracked);
  return root;
}

/** A PATH that finds this script as `git`, before the real one. */
export async function pathWithGit(script: string): Promise<string> {
  const bin = await tmp();
  await writeFile(join(bin, 'git'), `#!/bin/sh\n${script}\n`);
  await chmod(join(bin, 'git'), 0o755);
  return `${bin}:${process.env['PATH'] ?? ''}`;
}

/** A PATH with no git in it. */
export const pathWithoutGit = tmp;
