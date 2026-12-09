import { createHash } from 'node:crypto';

// Token-budget paging (U10.1 part 1b.1, C-MCP paging; the U10 gate: a token budget, about 8k by
// default, with truncated and a cursor; MC-P2). A tool builds its whole answer in its final order and
// pages it here; a cursor continues only the call that made it, on the answer it was made from.

/** The U10 gate's default budget for the rows of one result, in tokensOf units. */
export const DEFAULT_BUDGET_TOKENS = 8000;

/** A refused cursor: one this server did not issue or another call's, or one whose answer changed. */
export type CursorErrorCode = 'cursor-invalid' | 'cursor-stale';

/** An argument that picks or orders rows. `undefined` counts as absent. */
type PageArg = string | number | boolean | null | undefined;

export interface PageRequest<R = unknown> {
  /** The tool the cursor belongs to. */
  readonly tool: string;
  /** The arguments that pick and order the rows: never `limit` or `cursor`. */
  readonly args: Readonly<Record<string, PageArg>>;
  /** At most this many rows; at least 1. */
  readonly limit: number;
  /** The rows' budget in tokensOf units; DEFAULT_BUDGET_TOKENS when absent. */
  readonly budget?: number;
  /**
   * A row's cost against the budget, given the row and its index in the whole answer; tokensOf(row)
   * when absent (I2: the impact view costs a group's header on the group's first row).
   */
  readonly cost?: (row: R, index: number) => number;
  /** The cursor the caller passed, if any. */
  readonly cursor: string | undefined;
}

export type Page<R> =
  | {
      readonly kind: 'page';
      readonly rows: readonly R[];
      /** The whole answer's row count. */
      readonly total: number;
      /** The index in the whole answer of this page's first row. */
      readonly offset: number;
      readonly truncated: boolean;
      readonly cursor: string | null;
    }
  | { readonly kind: 'refused'; readonly code: CursorErrorCode; readonly message: string };

/**
 * An estimate, not a tokenizer: `Math.ceil(JSON.stringify(value).length / 4)`, about four characters
 * a token.
 */
// REAL
export function tokensOf(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

function canonicalEntries(args: Readonly<Record<string, unknown>>): [string, unknown][] {
  return Object.entries(args)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function canonicalArgs(args: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(canonicalEntries(args));
}

function digestOf(rows: readonly { readonly id: string }[]): string {
  return createHash('sha256')
    .update(rows.map((r) => r.id).join('\n'))
    .digest('hex')
    .slice(0, 16);
}

const NOT_ISSUED = 'the cursor is not one this server issued';

interface Decoded {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly offset: number;
  readonly digest: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decode(cursor: string): Decoded | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const { v, tool, args, offset, digest } = parsed;
  if (
    v !== 1 ||
    typeof tool !== 'string' ||
    !isPlainObject(args) ||
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    offset < 1 ||
    typeof digest !== 'string'
  ) {
    return null;
  }
  return { tool, args, offset, digest };
}

/**
 * One page of `rows`, the whole answer already in its final order.
 *
 * Without a cursor the page starts at offset 0. Rows are taken in order from the start offset while
 * fewer than `limit` are taken and the tokensOf sum of the rows taken stays at or under the budget.
 * The first row of a page is always taken, even alone over the budget, so paging always moves on.
 * `truncated` is true when rows remain after the page. `cursor` is then base64url, without padding,
 * of the JSON text of `{ "v": 1, "tool", "args", "offset", "digest" }`, in that key order:
 * - `args` is the request's args with undefined values dropped and the keys in code-unit order;
 * - `offset` is the index of the next page's first row;
 * - `digest` is the first 16 hex characters of the sha256 of the ids of every row of the whole
 *   answer, in order, joined by "\n".
 * When nothing remains, `cursor` is null.
 *
 * A cursor is checked in this order, and the first failure is the refusal:
 * 1. Its decoded text must be JSON of that shape: `v` 1, `tool` a string, `args` a plain object,
 *    `offset` an integer of at least 1, `digest` a string. Otherwise it is `cursor-invalid`, "the
 *    cursor is not one this server issued".
 * 2. `tool` must equal the request's tool, and `args` must equal its args, compared as above, so key
 *    order and undefined values do not matter. Otherwise it is `cursor-invalid`, "the cursor belongs
 *    to another call: repeat the arguments that produced it".
 * 3. `digest` must equal the digest of `rows`. Otherwise it is `cursor-stale`, "the graph changed
 *    since the cursor was issued: call again without it".
 * 4. `offset` must be below rows.length. Otherwise it is `cursor-invalid`, "the cursor is not one
 *    this server issued".
 */
// REAL
export function pageOf<R extends { readonly id: string }>(
  rows: readonly R[],
  request: PageRequest<R>,
): Page<R> {
  const digest = digestOf(rows);
  const args = canonicalArgs(request.args);
  let start = 0;
  if (request.cursor !== undefined) {
    const decoded = decode(request.cursor);
    if (decoded === null) {
      return { kind: 'refused', code: 'cursor-invalid', message: NOT_ISSUED };
    }
    if (decoded.tool !== request.tool || canonicalArgs(decoded.args) !== args) {
      return {
        kind: 'refused',
        code: 'cursor-invalid',
        message: 'the cursor belongs to another call: repeat the arguments that produced it',
      };
    }
    if (decoded.digest !== digest) {
      return {
        kind: 'refused',
        code: 'cursor-stale',
        message: 'the graph changed since the cursor was issued: call again without it',
      };
    }
    if (decoded.offset >= rows.length) {
      return { kind: 'refused', code: 'cursor-invalid', message: NOT_ISSUED };
    }
    start = decoded.offset;
  }
  const budget = request.budget ?? DEFAULT_BUDGET_TOKENS;
  const taken: R[] = [];
  let used = 0;
  for (let i = start; i < rows.length && taken.length < request.limit; i++) {
    const row = rows[i];
    if (row === undefined) break;
    const cost = request.cost === undefined ? tokensOf(row) : request.cost(row, i);
    if (taken.length > 0 && used + cost > budget) break;
    taken.push(row);
    used += cost;
  }
  const next = start + taken.length;
  const truncated = next < rows.length;
  const cursor = truncated
    ? Buffer.from(
        JSON.stringify({
          v: 1,
          tool: request.tool,
          args: Object.fromEntries(canonicalEntries(request.args)),
          offset: next,
          digest,
        }),
        'utf8',
      ).toString('base64url')
    : null;
  return { kind: 'page', rows: taken, total: rows.length, offset: start, truncated, cursor };
}
