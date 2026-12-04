// find_symbol (U10.1 part 1b.1, C-MCP I-16): the graph's declarations whose name, or exact fqn,
// matches a query. A name the graph does not declare gives no row: it is reported absent, never guessed,
// and each row says how it matched.

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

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
 * stale is true, in row order, and the page's truncated and cursor.
 *
 * Failures:
 * - A rejected read is `read-failed`, with the error's message (String() of a non-Error).
 * - A null read is `graph-unavailable`: "no graph is open yet (state <state>)", or "no graph is open:
 *   <error>" when the status carries an error.
 * - A refused cursor is its code and message.
 * Each failure is under the state read first.
 */
// SEAT
export function findSymbol(_source: GraphSource, _args: FindSymbolArgs): Promise<Envelope> {
  throw new Error('SEAT: findSymbol');
}
