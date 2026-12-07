// list_files (U10.1 part 2a, sprint 90g, C-MCP I-29): the files the graph holds, by path, each with
// its own state.

import type { GraphPayload } from '@cpg/model';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { fileNotReady, indexOf } from './graph-index';
import type { FileEntry } from './graph-index';
import { pageOf } from './page';
import { graphUnavailable } from './symbols';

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
 * path code-unit order, each `{ id, path, language, status, error_reason, stale_reason, version, loc }`,
 * its FileEntry's fields of those names (stale_reason: sprint 90h). A FILE node with no string path, or a second at one path, is no
 * row. L5f (owner decision 328: damage is never silent; controller decision 328d, R11): each row also
 * carries `syntax_error`, right after `status`: the FILE's data.syntax_error when a string, else null
 * (04-schema FILE.syntax_error, `<line>:<column> <kind>`).
 *
 * Filters, all applied:
 * - `path`, with one trailing '/' removed: the row's path equals it or starts with it plus '/' (as
 *   find_symbol's path);
 * - `language`: the row's language equals it;
 * - `status`: `ready`, `indexing`, `stale` or `error`: the row's status equals it; `unparsed`: the
 *   row's status is null and its language is not (I-21); `not_ready`: fileNotReady(status, language)
 *   (L5f, decision 328b: fileNotReady(status, language, syntax_error !== null), so a FILE holding a
 *   syntax_error is kept whatever its status).
 *
 * The rows are paged by pageOf: tool `list_files`; args `{ path, language, status }`, with path
 * trimmed as above and each absent one undefined; limit `limit` or LIST_FILES_DEFAULT_LIMIT; and the
 * cursor.
 *
 * The result is `{ total, offset, rows }`, with the page's truncated and cursor. stale_nodes is
 * empty and the envelope gets no notReadyFiles (I-29): a file keeps its FILE node whatever its code
 * tier holds, so, like graph_status (I-25), the answer misses no file, and each row carries the
 * file's own status, error_reason and stale_reason. It is partial only by I-6's other terms.
 *
 * Failures, each under the state read first:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`, with find_symbol's messages: "no graph is open yet (state
 *   <state>)", or "no graph is open: <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 */
// REAL
export async function listFiles(source: GraphSource, args: ListFilesArgs): Promise<Envelope> {
  const { state, error: stateError } = source.status();
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (error: unknown) {
    return errorEnvelope(
      state,
      'read-failed',
      error instanceof Error ? error.message : String(error),
    );
  }
  if (payload === null) return graphUnavailable(state, stateError);
  const path = args.path === undefined ? undefined : trimSlash(args.path);
  const rows = [...indexOf(payload).files.values()]
    .filter(
      (f) =>
        (path === undefined || f.path === path || f.path.startsWith(`${path}/`)) &&
        (args.language === undefined || f.language === args.language) &&
        matchesStatus(f, args.status),
    )
    .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => ({
      id: f.id,
      path: f.path,
      language: f.language,
      status: f.status,
      syntax_error: f.syntax_error,
      error_reason: f.error_reason,
      stale_reason: f.stale_reason,
      version: f.version,
      loc: f.loc,
    }));
  const page = pageOf(rows, {
    tool: 'list_files',
    args: { path, language: args.language, status: args.status },
    limit: args.limit ?? LIST_FILES_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  return pagedEnvelope(state, { total: page.total, offset: page.offset, rows: page.rows }, [], {
    truncated: page.truncated,
    cursor: page.cursor,
  });
}

function trimSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

function matchesStatus(file: FileEntry, filter: ListFilesArgs['status']): boolean {
  switch (filter) {
    case undefined:
      return true;
    case 'unparsed':
      return file.status === null && file.language !== null;
    case 'not_ready':
      return fileNotReady(file.status, file.language, file.syntax_error !== null);
    default:
      return file.status === filter;
  }
}
