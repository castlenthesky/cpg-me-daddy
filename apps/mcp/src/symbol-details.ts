// symbol_details (U10.1 part 2a, sprint 90g, C-MCP I-28): one declaration as the graph holds it, with
// its parameters, its members, and how the disk and the graph agree on its file.

import type { GraphPayload } from '@cpg/model';
import { callIndexOf, resolveTarget } from './calls';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { fileNotReady, indexOf } from './graph-index';
import type { Declaration, FileEntry } from './graph-index';
import { compareSiblings } from './outline';
import { pageOf } from './page';
import { freshnessOf, readDisk } from './paths';
import { graphUnavailable } from './symbols';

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
 * - `file`: `{ language, status, version, loc, error_reason, stale_reason }` from
 *   index.files.get(D.file) (stale_reason: sprint 90h), or null when the graph holds no FILE at D.file.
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
// REAL
export async function symbolDetails(
  source: GraphSource,
  args: SymbolDetailsArgs,
): Promise<Envelope> {
  const status = source.status();
  const { state } = status;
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
  const calls = callIndexOf(payload);
  const resolved = resolveTarget(calls, args.target);
  const index = indexOf(payload);
  const limit = args.limit ?? SYMBOL_DETAILS_DEFAULT_LIMIT;
  const d = resolved?.declaration ?? null;
  if (resolved === null || d === null) {
    const page = pageOf<Declaration>([], {
      tool: 'symbol_details',
      args: { target: args.target },
      limit,
      cursor: args.cursor,
    });
    if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
    return pagedEnvelope(
      state,
      {
        target: resolved?.target ?? null,
        declaration: null,
        file: null,
        freshness: null,
        parameters: [],
        total: page.total,
        offset: page.offset,
        rows: page.rows,
      },
      [],
      { truncated: page.truncated, cursor: page.cursor },
      index.notReadyFiles,
    );
  }
  const entry = index.files.get(d.file);
  const freshness = freshnessOf(await readDisk(status.root, d.file), entry);
  const parentId = index.parents.get(d.id);
  const parentDecl = parentId === undefined ? undefined : calls.declarations.get(parentId);
  const parent =
    parentDecl === undefined
      ? null
      : { id: parentDecl.id, name: parentDecl.name, kind: parentDecl.kind, fqn: parentDecl.fqn };
  const data = payload.nodes.find((n) => n.id === d.id)?.data;
  const properties = Object.fromEntries(
    Object.entries(data ?? {}).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const parameters = parametersOf(payload, d.id, index.files);
  const members = index.declarations
    .filter((m) => index.parents.get(m.id) === d.id)
    .toSorted(compareSiblings)
    .map((m) => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      fqn: m.fqn,
      range: m.range,
      name_range: m.name_range,
      signature: m.signature,
      exported: m.exported,
      status: m.status,
      stale: m.stale,
    }));
  const page = pageOf(members, {
    tool: 'symbol_details',
    args: { target: args.target },
    limit,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const all =
    freshness !== 'fresh' ||
    (entry !== undefined &&
      fileNotReady(entry.status, entry.language, entry.syntax_error !== null));
  const stale = [d, ...parameters, ...page.rows].filter((n) => all || n.stale).map((n) => n.id);
  return pagedEnvelope(
    state,
    {
      target: resolved.target,
      declaration: {
        id: d.id,
        name: d.name,
        kind: d.kind,
        fqn: d.fqn,
        file: d.file,
        range: d.range,
        name_range: d.name_range,
        signature: d.signature,
        exported: d.exported,
        status: d.status,
        stale: d.stale,
        parent,
        properties,
      },
      file:
        entry === undefined
          ? null
          : {
              language: entry.language,
              status: entry.status,
              version: entry.version,
              loc: entry.loc,
              error_reason: entry.error_reason,
              stale_reason: entry.stale_reason,
            },
      freshness,
      parameters,
      total: page.total,
      offset: page.offset,
      rows: page.rows,
    },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
  );
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function cmp<T extends string | number>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parametersOf(payload: GraphPayload, id: string, files: ReadonlyMap<string, FileEntry>) {
  // Index loops, not for-of, over the whole graph: see graph-index.ts build (R9).
  const nodes = payload.nodes;
  const edges = payload.edges;
  const targets = new Set<string>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e !== undefined && e.type === 'HAS_PARAM' && e.source === id) targets.add(e.target);
  }
  const rows = [];
  const seen = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'PARAM' || !targets.has(n.id) || seen.has(n.id)) continue;
    seen.add(n.id);
    const data = n.data ?? {};
    const file = str(data['file']);
    const fileEntry = file === null ? undefined : files.get(file);
    const revision = str(data['revision_id']);
    const ordinal = data['ordinal'];
    rows.push({
      id: n.id,
      name: str(data['name']),
      ordinal: typeof ordinal === 'number' ? ordinal : null,
      type_text: str(data['type_text']),
      default: str(data['default']),
      range: str(data['range']),
      stale:
        fileEntry === undefined ||
        revision === null ||
        fileEntry.revision_id === null ||
        revision !== fileEntry.revision_id,
    });
  }
  return rows.toSorted((a, b) => {
    if (a.ordinal !== null && b.ordinal !== null)
      return cmp(a.ordinal, b.ordinal) || cmp(a.id, b.id);
    if (a.ordinal !== null) return -1;
    if (b.ordinal !== null) return 1;
    return cmp(a.id, b.id);
  });
}
