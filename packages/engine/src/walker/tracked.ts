// Which files git tracks although a .gitignore pattern matches them (loop 14 decisions 669 and 670). For git a
// pattern speaks of untracked files only: one that was added by hand, or before the pattern, stays in the
// repository. So the walk never leaves it out for a .gitignore, and it asks git, since only git knows: zod
// ignores every package.json because its build writes some, and tracks the one its package is published from.
//
// This is all the engine asks git: no history, no blame, no diff.

/** What git says of the workspace at one root. */
export interface TrackedIgnored {
  /** Relative to the root, `/` between names, sorted by code unit. A submodule is one path, its directory's. */
  readonly paths: readonly string[];
  /** Why git gave no answer, when it is a repository's: `paths` is then empty, and the patterns decide alone. */
  readonly failure?: string;
}

/** How long git may take: about 400 times what the largest benchmark repository needs. */
export const GIT_TIMEOUT_MS = 10_000;

/**
 * The files under `root` that git tracks and a .gitignore ignores, by one
 * `git ls-files -z -ci --exclude-per-directory=.gitignore`. Never rejects.
 * - The repository is the one `root` lies in, whatever GIT_DIR and the like say (a git hook sets them). One
 *   inside `root` (a submodule, a clone) is not asked about its own files.
 * - No repository: no paths, and no failure.
 * - `failure`: git is not installed and `root` or a directory above it has a `.git`; git fails (`root` is
 *   another user's, the repository is damaged); or it takes over `timeoutMs`, and is killed.
 * - A repository's own configuration can run nothing: core.fsmonitor, a program git would start, is off, and
 *   there is no pager. Git writes nothing (GIT_OPTIONAL_LOCKS=0).
 */
// SEAT
export function trackedIgnored(
  _root: string,
  _env: Readonly<Record<string, string | undefined>> = process.env,
  _timeoutMs: number = GIT_TIMEOUT_MS,
): Promise<TrackedIgnored> {
  return Promise.resolve({ paths: [] });
}
