// list_files (U10.1 part 2a, sprint 90g, C-MCP I-29): the files the graph holds, by path, each with
// its own state.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

export const LIST_FILES_DEFAULT_LIMIT = 100;

/**
 * list_files' status filter: a node_status value (04-schema), `unparsed` (I-21: a language and no
 * status), or `not_ready` (fileNotReady: any code FILE that is not ready).
 */
export const FILE_STATUS_FILTERS = [
  'ready',
  'indexing',
  'stale',
  'error',
  'unparsed',
  'not_ready',
] as const;

export interface ListFilesArgs {
  readonly path?: string | undefined;
  readonly language?: string | undefined;
  readonly status?: (typeof FILE_STATUS_FILTERS)[number] | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * list_files, answered from indexOf(the payload source.read() gives), under source.status().state
 * read before the read.
 *
 * Rows: the entries of index.files (every FILE node with a string path, the first at each path), in
 * path code-unit order, each `{ id, path, language, status, error_reason, version, loc }`, its
 * FileEntry's fields of those names. A FILE node with no string path, or a second at one path, is no
 * row.
 *
 * Filters, all applied:
 * - `path`, with one trailing '/' removed: the row's path equals it or starts with it plus '/' (as
 *   find_symbol's path);
 * - `language`: the row's language equals it;
 * - `status`: `ready`, `indexing`, `stale` or `error`: the row's status equals it; `unparsed`: the
 *   row's status is null and its language is not (I-21); `not_ready`: fileNotReady(status, language).
 *
 * The rows are paged by pageOf: tool `list_files`; args `{ path, language, status }`, with path
 * trimmed as above and each absent one undefined; limit `limit` or LIST_FILES_DEFAULT_LIMIT; and the
 * cursor.
 *
 * The result is `{ total, offset, rows }`, with the page's truncated and cursor. stale_nodes is
 * empty and the envelope gets no notReadyFiles (I-29): a file keeps its FILE node whatever its code
 * tier holds, so, like graph_status (I-25), the answer misses no file, and each row carries the
 * file's own status and error_reason. It is partial only by I-6's other terms.
 *
 * Failures, each under the state read first:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`, with find_symbol's messages: "no graph is open yet (state
 *   <state>)", or "no graph is open: <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 */
// SEAT
export function listFiles(_source: GraphSource, _args: ListFilesArgs): Promise<Envelope> {
  return Promise.reject(new Error('SEAT: listFiles is not implemented (sprint 90g)'));
}
