// imports (U10.1 part 2b, sprint 90h, C-MCP I-30): a file's IMPORT statements, each with its import
// ref sites and the answer the graph holds for each, paired by index and never by guesswork.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

export const IMPORTS_DEFAULT_LIMIT = 100;

export interface ImportsArgs {
  readonly path: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * imports, answered from the payload source.read() gives, through indexOf and callIndexOf, under the
 * state of source.status(), read once and before anything else.
 *
 * The file is workspacePathOf(status.root, path) (paths.ts). Null is `invalid-path`, "not a path
 * inside the workspace: <path as given>", before any read.
 *
 * Rows: the IMPORT nodes whose data.file is the file, each once, ordered by start line, then start
 * column (positionOf(data.range), numerically; a null or unparsable range after every parsable one),
 * then id (code-unit order). Each row is `{ id, range, source_text, is_type_only, is_main_only,
 * import_fallback, status, stale, damaged, sites, edges }`:
 * - range, source_text and status: data's values of those names when strings, else null.
 * - is_type_only: data.is_type_only when a boolean, else null. is_main_only and import_fallback: true
 *   exactly when data's value is true (04-schema writes them only when true).
 * - stale: the rule Declaration.stale states (graph-index.ts) for this node: a string status other
 *   than 'ready', no FILE at data.file, data.revision_id not a string, the FILE's revision_id null, or
 *   the two differ.
 * - edges: the IMPORT's IMPORTS edges whose target is a SYMBOL node, one per target SYMBOL (the first
 *   in payload order), in payload order. The resolve pass writes IMPORTS edges only to SYMBOLs and one
 *   per IMPORT and SYMBOL pair, so in a graph it wrote, `edges` holds one entry per IMPORTS edge, and
 *   "exactly one entry" below is decision 273's "exactly one IMPORTS edge".
 *   Each is `{ symbol, fqn, status, declaration }`: the SYMBOL's id; its data.fqn when a string, else
 *   null; the edge's data.status when a string, else null; and the declaration the SYMBOL stands for
 *   (followAliases, then declarationOf, calls.ts) as `{ id, name, kind, file }`, else null (an
 *   external symbol).
 * - sites: one entry per import ref site `<id>#k` (C-EXTRACT I26), k from 0, from data.bound_names
 *   and data.bound_imports (decision 270), entry k for site k. Each is `{ site, k, bound_name,
 *   bound_import, whole_module, answer, status, reason, target_module, target, target_paired }`:
 *   - site `<id>#<k>`; bound_name bound_names[k]; bound_import bound_imports[k]; whole_module true
 *     exactly when bound_imports[k] is '' (a whole-module binding).
 *   - The resolution carrier (data.resolution_status, resolution_reason, target_module: C-RESOLVE
 *     INV-28, entry k for site k) is present when any of the three is not undefined (null counts as
 *     present, and is then broken: see damaged).
 *   - A site whose carrier entry resolution_status[k] is not '' wrote no edge: answer 'carrier',
 *     status resolution_status[k], reason resolution_reason[k] and target_module target_module[k]
 *     (each null when ''), target null, target_paired null.
 *   - Any other site (no carrier, or resolution_status[k] is '') wrote an edge. With exactly one entry
 *     in `edges`: answer 'edge', status that edge's status, reason null, target_module null, target
 *     that entry, target_paired true: every site that wrote an edge wrote that one (its status is
 *     the edge's, which the first site to write it set: the graph records no other). With two or more:
 *     answer 'edge', status null, reason null, target_module null, target null, target_paired false:
 *     the graph does not record which of the IMPORT's edges this site wrote (one edge per IMPORT and
 *     SYMBOL pair, from the IMPORT, not the site; controller decision 273), so the site is NOT
 *     unresolved: its edge is one of `edges`, never guessed by name or order. With none: answer null
 *     and every other answer field null: the graph holds no answer for the site.
 * - damaged: true when bound_names and bound_imports are not two arrays of strings of one length n,
 *   or the carrier is present and its three are not arrays of strings each of length n (C-EXTRACT
 *   I26, C-RESOLVE INV-28 broken). Nothing is then read by position: with the bound names broken,
 *   sites is []; with only the carrier broken, each site keeps site, k, bound_name, bound_import and
 *   whole_module, and every answer field is null (target_paired null). Else damaged is false.
 *
 * Freshness: freshnessOf(readDisk(status.root, file), index.files.get(file)), the disk read after the
 * graph read.
 *
 * The rows are paged by pageOf: tool `imports`; args `{ path: <the workspace path> }`; limit `limit` or
 * IMPORTS_DEFAULT_LIMIT; and the cursor.
 *
 * The result is `{ path, freshness, file, total, offset, rows }`: file `{ language, status, version,
 * loc, error_reason, stale_reason }` from the FileEntry, or null when the graph holds no FILE there.
 *
 * Partial (C-MCP I-30):
 * - stale_nodes: every page row's id when freshness is not `fresh` or the FileEntry is present and
 *   fileNotReady(its status, its language) (I-26's rule, its own file); otherwise the page rows whose
 *   stale or damaged is true. A FILE that is not ready makes the answer partial even with no row.
 * - The envelope gets notReadyFiles = index.notReadyFiles (I-27): an answer the resolve pass gave may
 *   be unresolved because its target's code FILE is not ready.
 *
 * Failures, each under the state read first: a rejected read is `read-failed`, with the error's
 * message (String() of a non-Error); a null read is `graph-unavailable`, with find_symbol's messages;
 * a refused cursor is its code and message.
 */
// SEAT
export function imports(_source: GraphSource, _args: ImportsArgs): Promise<Envelope> {
  return Promise.reject(new Error('SEAT: imports is not implemented (sprint 90h)'));
}
