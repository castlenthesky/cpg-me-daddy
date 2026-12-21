// The working tree's uncommitted changes, for `cpg impact`: every file that differs from HEAD, staged or
// not, and every untracked file git does not ignore. Git is only read: no index refresh, no external
// diff, no text conversion, and no user setting that would change the output's shape.

import { spawn } from 'node:child_process';
import type { ChangedLine, FileChange } from '@cpg/engine';

/** Runs git in `cwd` and gives its stdout. Rejects with a GitError when git is missing or fails. */
export type Git = (cwd: string, args: readonly string[], input?: string) => Promise<Buffer>;

export class GitError extends Error {}

/** `Git` over the installed git, with the host's environment. */
// REAL
export function gitRunner(env: Readonly<Record<string, string | undefined>>): Git {
  return (cwd, args, input = '') =>
    new Promise((resolve, reject) => {
      const child = spawn('git', args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0' } });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.on('error', (error) => reject(new GitError(`cannot run git: ${error.message}`)));
      child.on('close', (code) => {
        if (code === 0) resolve(Buffer.concat(out));
        else {
          const detail = Buffer.concat(err).toString('utf8').trim().split('\n')[0] ?? '';
          reject(new GitError(`git ${args[0] ?? ''} failed: ${detail}`));
        }
      });
      // A git that exits without reading its input closes the pipe: its exit code is the answer.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
}

export interface WorkingTreeChanges {
  readonly changes: readonly FileChange[];
  /** The text each changed or deleted file had in HEAD, by workspace path. */
  readonly before: ReadonlyMap<string, Buffer>;
  /** Where in the work tree the root is (`pkg/`), empty at its top: nothing outside it was read. */
  readonly within: string;
}

const DIFF = ['--no-renames', '--relative', '--ignore-submodules=all', '--no-ext-diff'] as const;

/**
 * What differs from HEAD under `root` (a directory of a git work tree; a subdirectory sees only its own
 * files). Paths are relative to `root`. A repository with no commit yet differs from the empty tree. A
 * renamed file is one deleted and one added. An added or untracked file is changed whole ('all').
 */
// REAL
export async function workingTreeChanges(root: string, git: Git): Promise<WorkingTreeChanges> {
  const prefix = await git(root, ['rev-parse', '--show-prefix']).catch((error: unknown) => {
    if (error instanceof GitError && !error.message.startsWith('cannot run git')) {
      throw new GitError(`${root} is not in a git work tree`);
    }
    throw error;
  });
  const base = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() =>
    git(root, ['hash-object', '-t', 'tree', '--stdin']),
  );
  const commit = base.toString('utf8').trim();
  const [raw, patch, others] = await Promise.all([
    git(root, ['diff', '--raw', '-z', '--no-abbrev', ...DIFF, commit, '--']),
    git(root, [
      'diff',
      '--patch',
      '--unified=0',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-textconv',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      ...DIFF,
      commit,
      '--',
    ]),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard']),
  ]);
  const lines = patchLines(patch.toString('utf8'));
  const changes = new Map<string, FileChange>();
  const blobs = new Map<string, string>();
  const fields = raw.toString('utf8').split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, , sha, , status] = (fields[i] ?? '').split(' ');
    const path = fields[i + 1] ?? '';
    const found = lines.get(path);
    changes.set(path, {
      path,
      before: found?.before ?? [],
      after: status === 'A' ? 'all' : (found?.after ?? []),
      ...(status === 'D' ? { deleted: true } : {}),
    });
    // 100xxx: a regular file, never a symlink (120000), a submodule (160000) or nothing (000000).
    if (oldMode?.startsWith(':100') === true && sha !== undefined) blobs.set(path, sha);
  }
  for (const path of others.toString('utf8').split('\0')) {
    // An untracked repository inside this one is listed as a directory.
    if (path !== '' && !path.endsWith('/')) changes.set(path, { path, before: [], after: 'all' });
  }
  return {
    changes: [...changes.values()],
    before: await readBlobs(root, git, blobs),
    within: prefix.toString('utf8').replace(/\n$/, ''),
  };
}

/** The contents of `blobs` (path to object id), in one git process. */
async function readBlobs(
  root: string,
  git: Git,
  blobs: ReadonlyMap<string, string>,
): Promise<Map<string, Buffer>> {
  const texts = new Map<string, Buffer>();
  if (blobs.size === 0) return texts;
  const out = await git(root, ['cat-file', '--batch'], `${[...blobs.values()].join('\n')}\n`);
  let at = 0;
  for (const path of blobs.keys()) {
    // `<id> <type> <size>\n<contents>\n`, in the order asked.
    const eol = out.indexOf(0x0a, at);
    const header = out.toString('utf8', at, eol);
    const size = Number(header.split(' ')[2]);
    if (eol < 0 || !Number.isInteger(size)) {
      throw new GitError(`git cat-file failed: ${header}`);
    }
    texts.set(path, out.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return texts;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * The deleted and added lines of each file of a patch, by path. A hunk's own counts say how many lines
 * follow it, so a changed line that itself looks like a header is never read as one.
 */
// REAL
export function patchLines(
  patch: string,
): Map<string, { readonly before: ChangedLine[]; readonly after: ChangedLine[] }> {
  const files = new Map<string, { before: ChangedLine[]; after: ChangedLine[] }>();
  let current: { before: ChangedLine[]; after: ChangedLine[] } = { before: [], after: [] };
  let [oldLine, oldLeft, newLine, newLeft] = [0, 0, 0, 0];
  for (const row of patch.split('\n')) {
    if (oldLeft > 0 && row.startsWith('-')) {
      current.before.push({ line: oldLine, text: row.slice(1) });
      oldLine += 1;
      oldLeft -= 1;
    } else if (newLeft > 0 && row.startsWith('+')) {
      current.after.push({ line: newLine, text: row.slice(1) });
      newLine += 1;
      newLeft -= 1;
    } else if (row.startsWith('diff --git ')) {
      current = { before: [], after: [] };
    } else if (row.startsWith('--- ') || row.startsWith('+++ ')) {
      const path = headerPath(row.slice(4));
      if (path !== null) files.set(path, current);
    } else {
      const hunk = HUNK.exec(row);
      if (hunk === null) continue;
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
    }
  }
  return files;
}

const ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/** The path a `---` or `+++` line names, or null for /dev/null. Git quotes a path with odd bytes as C does. */
function headerPath(text: string): string | null {
  // An unquoted path with a space in it is followed by a tab.
  if (!text.startsWith('"')) {
    const path = text.replace(/\t$/, '');
    return path === '/dev/null' ? null : path.slice(2);
  }
  const bytes: Buffer[] = [];
  for (const [part, octal, escape] of text
    .slice(1, text.lastIndexOf('"'))
    .matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/g)) {
    if (octal !== undefined) bytes.push(Buffer.from([Number.parseInt(octal, 8)]));
    else if (escape !== undefined) bytes.push(Buffer.from([ESCAPES[escape] ?? 63]));
    else bytes.push(Buffer.from(part));
  }
  return Buffer.concat(bytes).toString('utf8').slice(2);
}
