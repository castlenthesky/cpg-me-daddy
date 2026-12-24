// Which files git tracks although a .gitignore pattern matches them (loop 14 decisions 669 and 670). For git a
// pattern speaks of untracked files only: one that was added by hand, or before the pattern, stays in the
// repository. So the walk never leaves it out for a .gitignore, and it asks git, since only git knows: zod
// ignores every package.json because its build writes some, and tracks the one its package is published from.
//
// This is all the engine asks git: no history, no blame, no diff.

import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** What git says of the workspace at one root. */
export interface TrackedIgnored {
  /** Relative to the root, `/` between names, sorted by code unit. A submodule is one path, its directory's. */
  readonly paths: readonly string[];
  /** Why git gave no answer, when it is a repository's: `paths` is then empty, and the patterns decide alone. */
  readonly failure?: string;
}

/** How long git may take: about 400 times what the largest benchmark repository needs. */
const GIT_TIMEOUT_MS = 10_000;

/** What names another repository than the one the root lies in. A git hook runs with them set. */
const NAMES_A_REPOSITORY = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
];

/** Asks git about the workspace at `root`. Never rejects. */
export type AskGit = (root: string) => Promise<TrackedIgnored>;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether `root` or a directory above it has a `.git`: a directory, or a worktree's file. */
async function isInRepository(root: string): Promise<boolean> {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    // oxlint-disable-next-line no-await-in-loop -- from the root up, until one has it
    const found = await lstat(join(dir, '.git')).then(
      () => true,
      () => false,
    );
    if (found || dir === dirname(dir)) return found;
  }
}

/**
 * The files under `root` that git tracks and a .gitignore ignores, by one
 * `git ls-files -z -ci --exclude-per-directory=.gitignore`. Never rejects.
 * - `env` is the environment git runs in. The engine reads none itself: each host passes its own
 *   (EngineDeps.trackedIgnored). Without one git inherits this process's as it is, so the rules below for
 *   GIT_DIR, locks and git's language do not hold.
 * - The repository is the one `root` lies in, whatever GIT_DIR and the like say (a git hook sets them). One
 *   inside `root` (a submodule, a clone) is not asked about its own files.
 * - No repository: no paths, and no failure.
 * - `failure`: git is not installed and `root` or a directory above it has a `.git`; git fails (`root` is
 *   another user's, the repository is damaged); or it takes over `timeoutMs`, and is killed.
 * - A repository's own configuration can run nothing: core.fsmonitor, a program git would start, is off, and
 *   there is no pager. Git writes nothing (GIT_OPTIONAL_LOCKS=0).
 */
// REAL
export function trackedIgnored(
  root: string,
  env?: Readonly<Record<string, string | undefined>>,
  timeoutMs: number = GIT_TIMEOUT_MS,
): Promise<TrackedIgnored> {
  const args = ['--no-pager', '-c', 'core.fsmonitor=false', '-C', root];
  args.push('ls-files', '-z', '-ci', '--exclude-per-directory=.gitignore');
  const gitEnv = env && {
    ...Object.fromEntries(
      Object.entries(env).filter(([name]) => !NAMES_A_REPOSITORY.includes(name)),
    ),
    GIT_OPTIONAL_LOCKS: '0',
    // Git's messages are read below, in English.
    LC_ALL: 'C',
  };
  return new Promise((answer) => {
    execFile(
      'git',
      args,
      { env: gitEnv, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: Infinity },
      (error, stdout, stderr) => {
        if (error === null) {
          const paths = new Set(stdout.split('\0').filter((path) => path !== ''));
          answer({ paths: [...paths].toSorted(byCodeUnit) });
        } else if (error.killed === true) {
          answer({ paths: [], failure: `git ls-files took over ${String(timeoutMs)} ms` });
        } else if (typeof error.code !== 'number') {
          const failure = `cannot run git: ${error.message}`;
          void isInRepository(root).then((is) =>
            answer(is ? { paths: [], failure } : { paths: [] }),
          );
        } else if (/^fatal: not a git repository \(or any /m.test(stderr)) {
          answer({ paths: [] });
        } else {
          const said = /^fatal: .*/m.exec(stderr)?.[0] ?? `exit code ${String(error.code)}`;
          answer({ paths: [], failure: `git ls-files failed: ${said}` });
        }
      },
    );
  });
}
