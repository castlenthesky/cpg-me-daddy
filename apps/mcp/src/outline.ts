// file_outline (U10.1 part 1b.2, C-MCP I-18): one file's declarations as the graph holds them, in their
// DECLARES tree, with how the disk and the graph agree on the file.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

export const FILE_OUTLINE_DEFAULT_LIMIT = 100;

export interface FileOutlineArgs {
  readonly path: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * file_outline, answered from indexOf(the payload source.read() gives), under the state of
 * source.status(), read once and before anything else.
 *
 * The file is workspacePathOf(status.root, path) (paths.ts). Null is `invalid-path`, "not a path
 * inside the workspace: <path as given>", before any read.
 *
 * Rows: the declarations whose file is that path, each once, in pre-order of their DECLARES tree
 * (index.parents). A declaration is a root when it has no parent there, or its parent is not a
 * declaration of the file. Roots, and the children of each declaration, are ordered by start line,
 * then start column (the two leading integers of the range `L:C-L:C`, numerically; a null or
 * unparsable range after every parsable one), then id (code-unit order). A declaration comes before
 * its children, and its children's trees before its next sibling. Any declaration of the file that no
 * root reaches (a DECLARES cycle) then starts a tree of its own, by the same order, until every one
 * is placed. Each row is `{ id, name, kind, fqn, range, name_range, signature, exported, status,
 * stale, parent, depth }`: the Declaration's fields of those names, `parent` its index.parents entry
 * when that is a declaration of the file (else null), and `depth` 0 for a tree's first row and its
 * parent row's depth plus one otherwise.
 *
 * Freshness: freshnessOf(readDisk(status.root, file), index.files.get(file)), the disk read after the
 * graph read.
 *
 * The rows are paged by pageOf: tool `file_outline`; args `{ path: <the workspace path> }`; limit
 * `limit` or FILE_OUTLINE_DEFAULT_LIMIT; and the cursor.
 *
 * The result is `{ path, freshness, file, total, offset, rows }`: path the workspace path; file
 * `{ language, status, version, loc }` from the FileEntry, or null when the graph holds no FILE there
 * (its declarations, if the graph holds any, are still rows, each stale). stale_nodes: every page row when freshness is not `fresh` (the graph does not hold
 * the disk's bytes, or the disk could not be read); otherwise the page rows whose stale is true. In
 * row order. The page's truncated and cursor.
 *
 * Failures, each under the state read first:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`, with find_symbol's messages: "no graph is open yet (state
 *   <state>)", or "no graph is open: <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 */
// SEAT
export function fileOutline(_source: GraphSource, _args: FileOutlineArgs): Promise<Envelope> {
  throw new Error('SEAT: fileOutline');
}
