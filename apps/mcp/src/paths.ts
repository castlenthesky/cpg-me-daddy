// Workspace paths and the disk's side of freshness (U10.1 part 1b.2, C-MCP I-18, I-19). A tool names a
// file by its workspace path, as FILE.path holds it. The disk is read only inside the workspace root
// and never through a link, and a file is fresh only when the graph holds the sha256 of its bytes.

import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix, relative } from 'node:path';
import type { FileEntry } from './graph-index';

/**
 * The workspace path `input` names under `root` (absolute), or null when it names none inside it.
 * An absolute `input` is taken relative to `root` (node:path relative); a relative one is normalized
 * as a POSIX path (posix.normalize, which folds 'a/..'). The result is the segments of that, split on
 * '/', other than '' and '.', joined by '/'. Null when no segment is left, when the first segment is
 * '..', or when `input` holds a NUL character.
 */
// REAL
export function workspacePathOf(root: string, input: string): string | null {
  if (input.includes('\0')) return null;
  const folded = isAbsolute(input) ? relative(root, input) : posix.normalize(input);
  const segments = folded.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments[0] === '..') return null;
  return segments.join('/');
}

/** What the disk holds at one workspace path. */
export type DiskRead =
  | { readonly kind: 'file'; readonly sha256: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' };

/**
 * Reads the file at workspace path `path` under `root` (absolute), in order:
 * 0. `path` must already be a workspace path: workspacePathOf(root, path) equals it. Otherwise (a
 *    leading '..', an absolute path, a '.' or '..' or empty segment, a NUL) it is `unreadable`, and
 *    nothing is touched on disk. node:path join folds '..' on both sides of step 2's comparison, so
 *    without this a path such as '../x' would pass it; a path the graph holds (sprint 90g:
 *    symbol_details reads a declaration's `file`) must never read outside the workspace.
 * 1. realpath of `root` joined with `path`: ENOENT or ENOTDIR is `missing`; any other error is
 *    `unreadable`.
 * 2. When that realpath is not the realpath of `root` joined with `path`, a link is on the way: it is
 *    `unreadable`, and nothing is read through it.
 * 3. stat: anything but a regular file (a directory, a pipe) is `unreadable`, and is not read.
 * 4. The raw bytes: `file` with their lowercase hex sha256 (04-schema FILE.revision_id); ENOENT is
 *    `missing`; any other error is `unreadable`.
 * Never rejects. Reads nothing outside `root`.
 */
// REAL
export async function readDisk(root: string, path: string): Promise<DiskRead> {
  if (workspacePathOf(root, path) !== path) return { kind: 'unreadable' };
  const target = join(root, path);
  let real: string;
  try {
    real = await realpath(target);
  } catch (error: unknown) {
    return isGone(error) ? { kind: 'missing' } : { kind: 'unreadable' };
  }
  try {
    const realRoot = await realpath(root);
    if (real !== join(realRoot, path)) return { kind: 'unreadable' };
    if (!(await stat(real)).isFile()) return { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
  try {
    const bytes = await readFile(real);
    return { kind: 'file', sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error: unknown) {
    return error !== null && isCode(error, 'ENOENT') ? { kind: 'missing' } : { kind: 'unreadable' };
  }
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function isGone(error: unknown): boolean {
  return isCode(error, 'ENOENT') || isCode(error, 'ENOTDIR');
}

/**
 * How the disk and the graph agree on one workspace path, from readDisk's answer and the graph's
 * FILE at that path (undefined when the graph holds none):
 * - `fresh`: the FILE's revision_id is the disk's sha256;
 * - `changed`: the disk holds a file and the FILE's revision_id is not its sha256 (or not a string);
 * - `not-indexed`: the disk holds a file and the graph holds no FILE there;
 * - `deleted`: the graph holds a FILE there and the disk holds nothing;
 * - `absent`: neither holds anything there;
 * - `unreadable`: the disk could not be read, so nothing is claimed.
 */
export type Freshness = 'fresh' | 'changed' | 'not-indexed' | 'deleted' | 'absent' | 'unreadable';

// REAL
export function freshnessOf(disk: DiskRead, file: FileEntry | undefined): Freshness {
  if (disk.kind === 'unreadable') return 'unreadable';
  if (disk.kind === 'missing') return file === undefined ? 'absent' : 'deleted';
  if (file === undefined) return 'not-indexed';
  return file.revision_id === disk.sha256 ? 'fresh' : 'changed';
}
