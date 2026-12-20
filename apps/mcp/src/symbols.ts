// find_symbol (U10.1 part 1b.1, C-MCP I-16): the graph's declarations whose name, or exact fqn,
// matches a query. A name the graph does not declare gives no row: it is reported absent, never guessed,
// and each row says how it matched.

import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState } from './graph-source';
import { indexOf } from './graph-index';
import type { Declaration } from './graph-index';
import { pageOf } from './page';

/** find_symbol's `kind` values: 04-schema's type_decl_kind and method_kind, then module and member. */
export const DECLARATION_KINDS = [
  'class',
  'interface',
  'enum',
  'type_alias',
  'protocol',
  'dataclass',
  'function',
  'method',
  'constructor',
  'getter',
  'setter',
  'lambda_named',
  'module',
  'member',
] as const;

type DeclarationKind = (typeof DECLARATION_KINDS)[number];

export const FIND_SYMBOL_DEFAULT_LIMIT = 20;

/** The arguments as the input schema admits them. */
export interface FindSymbolArgs {
  readonly query: string;
  readonly kind?: DeclarationKind | undefined;
  readonly exported_only?: boolean | undefined;
  readonly path?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

const RANKS = ['exact', 'exact-ignoring-case', 'prefix', 'substring'] as const;
type Match = (typeof RANKS)[number];

interface Ranked {
  readonly row: Declaration & { readonly match: Match };
  readonly rank: number;
  readonly pos: readonly [number, number] | null;
}

function trimSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

function matchOf(d: Declaration, name: string, query: string, folded: string): Match | null {
  if (d.name === query || d.fqn === query) return 'exact';
  if (name === folded) return 'exact-ignoring-case';
  if (name.startsWith(folded)) return 'prefix';
  if (name.includes(folded)) return 'substring';
  return null;
}

export function positionOf(range: string | null): readonly [number, number] | null {
  if (range === null) return null;
  const m = /^(\d+):(\d+)/.exec(range);
  if (m?.[1] === undefined || m[2] === undefined) return null;
  return [Number(m[1]), Number(m[2])];
}

function cmp<T extends string | number>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRanked(a: Ranked, b: Ranked): number {
  return (
    cmp(a.rank, b.rank) ||
    cmp(a.row.file, b.row.file) ||
    (a.pos !== null && b.pos !== null
      ? cmp(a.pos[0], b.pos[0]) || cmp(a.pos[1], b.pos[1])
      : a.pos === null
        ? b.pos === null
          ? 0
          : 1
        : -1) ||
    cmp(a.row.id, b.row.id)
  );
}

/** The `graph-unavailable` envelope of a null read, under `state`; `error` is the status's error. */
export function graphUnavailable(state: GraphState, error: string | null): Envelope {
  return errorEnvelope(
    state,
    'graph-unavailable',
    error === null ? `no graph is open yet (state ${state})` : `no graph is open: ${error}`,
  );
}

/**
 * find_symbol, answered from indexOf(the payload source.read() gives), under source.status().state
 * read before the read.
 *
 * A declaration matches `query` by the first rule that applies, case-folded with toLowerCase():
 * - `exact`: its name equals the query, or its fqn equals the query;
 * - `exact-ignoring-case`: its case-folded name equals the case-folded query;
 * - `prefix`: its case-folded name starts with the case-folded query;
 * - `substring`: its case-folded name contains the case-folded query.
 * An fqn matches only exactly. A declaration that matches no rule is not a row.
 *
 * Filters, all applied:
 * - `kind`: the declaration's kind equals it;
 * - `exported_only` true: exported is true;
 * - `path`, with one trailing '/' removed: the file equals it or starts with it plus '/'.
 *
 * Rows are ordered by match rank, then file (code-unit order), then the range's start line, then its
 * start column (the two leading integers of `L:C-L:C`, a null or unparsable range after every
 * parsable one), then id (code-unit order). Each row is the Declaration (graph-index.ts) plus
 * `match`: 'exact' | 'exact-ignoring-case' | 'prefix' | 'substring'.
 *
 * The rows are paged by pageOf: tool `find_symbol`; args `{ query, kind, exported_only, path }`
 * with exported_only false when absent and path with one trailing '/' removed; limit `limit` or
 * FIND_SYMBOL_DEFAULT_LIMIT; and the cursor.
 *
 * The result is `{ query, total, offset, rows }`, with `stale_nodes` the ids of the page's rows whose
 * stale is true, in row order, and the page's truncated and cursor. The envelope is pagedEnvelope's
 * with notReadyFiles the index's notReadyFiles (controller decision 266): a declaration in a code FILE
 * that is not ready may be missing, so over such a graph the answer is partial and carries not_ready,
 * whatever the `path` filter.
 *
 * Failures:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`: "no graph is open yet (state <state>)", or "no graph is open:
 *   <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 * Each failure is under the state read first.
 */
// REAL
export async function findSymbol(source: GraphSource, args: FindSymbolArgs): Promise<Envelope> {
  const { state, error: stateError } = source.status();
  let payload;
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
  const exportedOnly = args.exported_only ?? false;
  const folded = args.query.toLowerCase();
  const found: Ranked[] = [];
  const index = indexOf(payload);
  for (const [i, d] of index.declarations.entries()) {
    if (args.kind !== undefined && d.kind !== args.kind) continue;
    if (exportedOnly && d.exported !== true) continue;
    if (path !== undefined && d.file !== path && !d.file.startsWith(`${path}/`)) continue;
    const match = matchOf(d, index.foldedNames[i] ?? d.name.toLowerCase(), args.query, folded);
    if (match === null) continue;
    found.push({ row: { ...d, match }, rank: RANKS.indexOf(match), pos: positionOf(d.range) });
  }
  const rows = found.toSorted(compareRanked).map((r) => r.row);
  const page = pageOf(rows, {
    tool: 'find_symbol',
    args: { query: args.query, kind: args.kind, exported_only: exportedOnly, path },
    limit: args.limit ?? FIND_SYMBOL_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const stale = page.rows.filter((r) => r.stale).map((r) => r.id);
  return pagedEnvelope(
    state,
    { query: args.query, total: page.total, offset: page.offset, rows: page.rows },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    index.notReadyFiles,
  );
}
