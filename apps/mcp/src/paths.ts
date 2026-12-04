// Workspace paths and the disk's side of freshness (U10.1 part 1b.2, C-MCP I-18, I-19). A tool names a
// file by its workspace path, as FILE.path holds it. The disk is read only inside the workspace root
// and never through a link, and a file is fresh only when the graph holds the sha256 of its bytes.

import type { FileEntry } from './graph-index';

/**
 * The workspace path `input` names under `root` (absolute), or null when it names none inside it.
 * An absolute `input` is taken relative to `root` (node:path relative); a relative one is normalized
 * as a POSIX path (posix.normalize, which folds 'a/..'). The result is the segments of that, split on
 * '/', other than '' and '.', joined by '/'. Null when no segment is left, when the first segment is
 * '..', or when `input` holds a NUL character.
 */
// SEAT
export function workspacePathOf(_root: string, _input: string): string | null {
  throw new Error('SEAT: workspacePathOf');
}

/** What the disk holds at one workspace path. */
export type DiskRead =
  | { readonly kind: 'file'; readonly sha256: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' };

/**
 * Reads the file at workspace path `path` under `root` (absolute), in order:
 * 1. realpath of `root` joined with `path`: ENOENT or ENOTDIR is `missing`; any other error is
 *    `unreadable`.
 * 2. When that realpath is not the realpath of `root` joined with `path`, a link is on the way: it is
 *    `unreadable`, and nothing is read through it.
 * 3. stat: anything but a regular file (a directory, a pipe) is `unreadable`, and is not read.
 * 4. The raw bytes: `file` with their lowercase hex sha256 (04-schema FILE.revision_id); ENOENT is
 *    `missing`; any other error is `unreadable`.
 * Never rejects. Reads nothing outside `root`.
 */
// SEAT
export function readDisk(_root: string, _path: string): Promise<DiskRead> {
  throw new Error('SEAT: readDisk');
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

// SEAT
export function freshnessOf(_disk: DiskRead, _file: FileEntry | undefined): Freshness {
  throw new Error('SEAT: freshnessOf');
}
