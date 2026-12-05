// symbol_details (U10.1 part 2a, sprint 90g, C-MCP I-28): one declaration as the graph holds it, with
// its parameters, its members, and how the disk and the graph agree on its file.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { compareSiblings } from './outline';

export const SYMBOL_DETAILS_DEFAULT_LIMIT = 100;

export interface SymbolDetailsArgs {
  readonly target: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * symbol_details, answered from the payload source.read() gives, through callIndexOf and indexOf,
 * under the state of source.status(), read once and before anything else.
 *
 * The target is resolveTarget(callIndexOf(payload), args.target) (calls.ts): a declaration id, else an
 * exact SYMBOL fqn followed through re-exports (followAliases), else nothing. Never matched by case,
 * prefix or name. The result's `target` is its Target `{ id, name, kind, fqn, file }`, or null when
 * resolveTarget gives null.
 *
 * With a declaration D (resolveTarget's declaration):
 * - `declaration`: D's `{ id, name, kind, fqn, file, range, name_range, signature, exported, status,
 *   stale }` (graph-index Declaration; file_version is not among them), then:
 *   - `parent`: the declaration index.parents names for D.id, as `{ id, name, kind, fqn }`; null when
 *     index.parents has no entry for D.id.
 *   - `properties`: the data of the first payload node whose id is D.id: every key with its value as
 *     the graph holds it, keys in code-unit order; `{}` when that node has no data.
 * - `file`: `{ language, status, version, loc, error_reason }` from index.files.get(D.file), or null
 *   when the graph holds no FILE at D.file.
 * - `freshness`: freshnessOf(readDisk(status.root, D.file), that FileEntry) (paths.ts), the disk read
 *   after the graph read. readDisk refuses a D.file that is not a workspace path as `unreadable`, so
 *   a path the graph holds never reads outside the workspace.
 * - `parameters`: each node of type 'PARAM' that is the target of a HAS_PARAM edge whose source is
 *   D.id, once, ordered by ordinal (numerically; a null ordinal after every number), then id
 *   (code-unit order). Each is `{ id, name, ordinal, type_text, default, range, stale }`: name,
 *   type_text, default and range are the data's values of those names when strings, else null;
 *   ordinal is data.ordinal when a number, else null. stale is 04-schema's reconciliation rule (a
 *   PARAM has no status): true when index.files has no FILE at data.file (data.file not a string
 *   included), or data.revision_id is not a string, or that FILE's revision_id is null, or the two
 *   differ. `[]` when there is none, as for any declaration that is not a METHOD.
 * - The rows are D's members: the declarations whose index.parents entry is D.id, ordered by
 *   compareSiblings (outline.ts), each `{ id, name, kind, fqn, range, name_range, signature,
 *   exported, status, stale }` (the Declaration's fields of those names).
 * - stale_nodes: when freshness is not `fresh`, or the FileEntry is present and fileNotReady(its
 *   status, its language) (I-26: an error FILE, a FILE of any other status but ready, an unparsed
 *   FILE), every node of the answer: D.id, then each parameter's id in order, then each page row's id
 *   in order. Otherwise those of them whose stale is true, in the same order. Everything the answer
 *   holds lives in D's file, so D's file alone decides: the envelope gets no notReadyFiles, and other
 *   files never make it partial.
 *
 * Without a declaration (resolveTarget gives null, or a SYMBOL no declaration defines, such as an
 * external one): `declaration`, `file` and `freshness` are null, `parameters` is `[]`, there are no
 * rows, and no disk is read. stale_nodes is empty, and the envelope gets notReadyFiles =
 * index.notReadyFiles (I-27, controller decision 266): the declaration may be missing because its
 * code FILE is not ready, so over such a graph the answer is partial and carries not_ready.
 *
 * The rows are paged by pageOf, in both cases (no rows without a declaration): tool
 * `symbol_details`; args `{ target: args.target }`; limit `limit` or SYMBOL_DETAILS_DEFAULT_LIMIT;
 * and the cursor.
 *
 * The result is `{ target, declaration, file, freshness, parameters, total, offset, rows }`, with
 * total, offset and rows the page's, and the page's truncated and cursor.
 *
 * Failures, each under the state read first:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`, with find_symbol's messages: "no graph is open yet (state
 *   <state>)", or "no graph is open: <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 */
// SEAT
export function symbolDetails(_source: GraphSource, _args: SymbolDetailsArgs): Promise<Envelope> {
  return Promise.reject(
    new Error(
      `SEAT: symbolDetails is not implemented (sprint 90g; members by ${compareSiblings.name})`,
    ),
  );
}
