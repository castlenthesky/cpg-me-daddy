// file_outline (U10.1 part 1b.2, C-MCP I-18): one file's declarations as the graph holds them, in their
// DECLARES tree, with how the disk and the graph agree on the file.

import type { GraphPayload } from '@cpg/model';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { entryNotReady, indexOf } from '@cpg/engine';
import type { Declaration } from '@cpg/engine';
import { pageOf } from './page';
import { freshnessOf, readDisk, workspacePathOf } from './paths';
import { graphUnavailable, positionOf } from './symbols';
import { cmp } from './util';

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
 * `{ language, status, syntax_error, unextracted, version, loc, error_reason, stale_reason }` from the FileEntry
 * (stale_reason: sprint 90h; syntax_error, L5f, owner decision 328: damage is never silent, controller
 * decision 328d, R11: the FILE's data.syntax_error when a string, else null), or null when the graph holds no FILE there (its declarations, if the graph holds any, are still rows, each stale).
 *
 * Not ready (controller decision 265): the FileEntry is present and entryNotReady(entry). That is a FILE
 * whose language is not read whole (file.unextracted lists what is missing: loop 13 decision 630), an error FILE, whose code the store removed (C-STORE INV-26; file.status
 * 'error' and file.error_reason say why), a stale FILE (file.status 'stale' and file.stale_reason
 * name the saves that left it out of date: decision 264, sprint 90h), a FILE of another status that is not 'ready', or an
 * unparsed FILE (I-21). Its answer is partial, even with no row, so an empty outline never reads as a
 * file that declares nothing. The envelope's status stays the graph's state (source.status().state),
 * and no `not_ready` key is added: `file` names the cause. A FILE that is not ready says nothing
 * about other files: the rest of the graph never makes this answer partial.
 *
 * stale_nodes: every page row when freshness is not `fresh` (the graph does not hold the disk's
 * bytes, or the disk could not be read) or the FILE is not ready; otherwise the page rows whose stale
 * is true. In row order. The page's truncated and cursor.
 *
 * Failures, each under the state read first:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`, with find_symbol's messages: "no graph is open yet (state
 *   <state>)", or "no graph is open: <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 */
// REAL
export async function fileOutline(source: GraphSource, args: FileOutlineArgs): Promise<Envelope> {
  const status = source.status();
  const { state } = status;
  const file = workspacePathOf(status.root, args.path);
  if (file === null) {
    return errorEnvelope(state, 'invalid-path', `not a path inside the workspace: ${args.path}`);
  }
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
  if (payload === null) return graphUnavailable(state, status.error);
  const index = indexOf(payload);
  const rows = outlineRows(
    index.declarations.filter((d) => d.file === file),
    index.parents,
  );
  const entry = index.files.get(file);
  const notReady = entry !== undefined && entryNotReady(entry);
  const freshness = freshnessOf(await readDisk(status.root, file), entry);
  const page = pageOf(rows, {
    tool: 'file_outline',
    args: { path: file },
    limit: args.limit ?? FILE_OUTLINE_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const stale = page.rows
    .filter((r) => notReady || freshness !== 'fresh' || r.stale)
    .map((r) => r.id);
  const envelope = pagedEnvelope(
    state,
    {
      path: file,
      freshness,
      file:
        entry === undefined
          ? null
          : {
              language: entry.language,
              status: entry.status,
              syntax_error: entry.syntax_error,
              unextracted: entry.unextracted,
              version: entry.version,
              loc: entry.loc,
              error_reason: entry.error_reason,
              stale_reason: entry.stale_reason,
            },
      total: page.total,
      offset: page.offset,
      rows: page.rows,
    },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
  );
  return notReady ? { ...envelope, partial: true } : envelope;
}

/**
 * The order of sibling declarations (file_outline's roots and children, symbol_details' members): by
 * start line, then start column (positionOf: the two leading integers of the range, numerically; a
 * null or unparsable range after every parsable one), then id in code-unit order.
 */
// REAL
export function compareSiblings(a: Declaration, b: Declaration): number {
  const pa = positionOf(a.range);
  const pb = positionOf(b.range);
  let byPos = 0;
  if (pa !== null && pb !== null) byPos = cmp(pa[0], pb[0]) || cmp(pa[1], pb[1]);
  else if (pa === null && pb !== null) byPos = 1;
  else if (pa !== null && pb === null) byPos = -1;
  return byPos || cmp(a.id, b.id);
}

interface OutlineRow extends Omit<Declaration, 'file' | 'file_version'> {
  readonly parent: string | null;
  readonly depth: number;
}

function outlineRows(
  decls: readonly Declaration[],
  parents: ReadonlyMap<string, string>,
): OutlineRow[] {
  const ids = new Set(decls.map((d) => d.id));
  const parentOf = (d: Declaration): string | null => {
    const p = parents.get(d.id);
    return p !== undefined && ids.has(p) ? p : null;
  };
  const children = new Map<string, Declaration[]>();
  const roots: Declaration[] = [];
  for (const d of decls) {
    const p = parentOf(d);
    if (p === null) {
      roots.push(d);
      continue;
    }
    const list = children.get(p) ?? [];
    list.push(d);
    children.set(p, list);
  }
  const placed = new Set<string>();
  const rows: OutlineRow[] = [];
  const visit = (start: Declaration): void => {
    const stack: [Declaration, number][] = [[start, 0]];
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
      const [d, depth] = top;
      if (placed.has(d.id)) continue;
      placed.add(d.id);
      const { id, name, kind, fqn, range, name_range, signature, exported, status, stale } = d;
      rows.push({
        id,
        name,
        kind,
        fqn,
        range,
        name_range,
        signature,
        exported,
        status,
        stale,
        parent: parentOf(d),
        depth,
      });
      const kids = (children.get(d.id) ?? []).toSorted(compareSiblings);
      for (const kid of kids.toReversed()) stack.push([kid, depth + 1]);
    }
  };
  for (const root of roots.toSorted(compareSiblings)) visit(root);
  for (const d of decls.toSorted(compareSiblings)) if (!placed.has(d.id)) visit(d);
  return rows;
}
