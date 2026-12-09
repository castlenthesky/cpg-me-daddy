// Token-budget paging (U10.1 part 1b.1, C-MCP paging, I-14, I-15). Expected values follow page.ts's
// doc: the tokensOf formula, the take rule, the cursor's JSON and digest, and the refusal order.
// Rows are built to exact JSON lengths: {"id":"<id>","p":"<n x>"} is 16 + id.length + n characters.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUDGET_TOKENS, pageOf, tokensOf } from './page';
import type { Page, PageRequest } from './page';

interface Row {
  readonly id: string;
  readonly p: string;
}

/** A row whose JSON is exactly `tokens * 4` characters, so tokensOf gives `tokens` (at least 5). */
function sized(id: string, tokens: number): Row {
  return { id, p: 'x'.repeat(tokens * 4 - 16 - id.length) };
}

function rowsOf(count: number, tokens = 10): Row[] {
  return Array.from({ length: count }, (_, i) => sized(`r${String(i).padStart(2, '0')}`, tokens));
}

function digestOf(rows: readonly Row[]): string {
  return createHash('sha256')
    .update(rows.map((r) => r.id).join('\n'))
    .digest('hex')
    .slice(0, 16);
}

function forge(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decode(cursor: string): string {
  return Buffer.from(cursor, 'base64url').toString('utf8');
}

// I2: PageRequest is generic in its row (for cost): this helper's requests carry a Row cost.
function request(over: Partial<PageRequest<Row>> = {}): PageRequest<Row> {
  return { tool: 't', args: { q: 'x' }, limit: 10, cursor: undefined, ...over };
}

function page<R>(p: Page<R>) {
  if (p.kind !== 'page') throw new Error(`expected a page, got ${p.code}: ${p.message}`);
  return p;
}

function ids(p: Page<Row>): string[] {
  return page(p).rows.map((r) => r.id);
}

const NOT_ISSUED = {
  kind: 'refused',
  code: 'cursor-invalid',
  message: 'the cursor is not one this server issued',
};
const OTHER_CALL = {
  kind: 'refused',
  code: 'cursor-invalid',
  message: 'the cursor belongs to another call: repeat the arguments that produced it',
};
const STALE = {
  kind: 'refused',
  code: 'cursor-stale',
  message: 'the graph changed since the cursor was issued: call again without it',
};

describe('tokensOf', () => {
  it('is the JSON length over four, rounded up', () => {
    expect(tokensOf({ a: 'x' })).toBe(3); // {"a":"x"}: 9
    expect(tokensOf('abcd')).toBe(2); // "abcd": 6
    expect(tokensOf(null)).toBe(1); // null: 4
    expect(tokensOf(12345678)).toBe(2); // 8
  });

  it('counts a built row exactly, and one character more as one token more', () => {
    const row = sized('r00', 100);
    expect(JSON.stringify(row)).toHaveLength(400);
    expect(tokensOf(row)).toBe(100);
    expect(tokensOf({ ...row, p: `${row.p}x` })).toBe(101);
  });
});

describe('pageOf: the first page', () => {
  it('takes up to limit rows from offset 0, with the total and a cursor when rows remain', () => {
    const rows = rowsOf(5);
    const p = page(pageOf(rows, request({ limit: 2 })));
    expect(p.rows).toStrictEqual(rows.slice(0, 2));
    expect(p.total).toBe(5);
    expect(p.offset).toBe(0);
    expect(p.truncated).toBe(true);
    expect(p.cursor).not.toBeNull();
  });

  it('encodes the cursor as base64url JSON: v, tool, args (sorted, undefined dropped), offset, digest', () => {
    const rows = rowsOf(5);
    const p = page(
      pageOf(rows, request({ args: { b: 2, a: 'x', c: undefined, d: null }, limit: 2 })),
    );
    const cursor = p.cursor ?? '';
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decode(cursor)).toBe(
      JSON.stringify({
        v: 1,
        tool: 't',
        args: { a: 'x', b: 2, d: null },
        offset: 2,
        digest: digestOf(rows),
      }),
    );
  });

  it('is whole when limit covers every row: not truncated, cursor null', () => {
    const rows = rowsOf(3);
    expect(pageOf(rows, request({ limit: 3 }))).toStrictEqual({
      kind: 'page',
      rows,
      total: 3,
      offset: 0,
      truncated: false,
      cursor: null,
    });
  });

  it('gives an empty, whole page for no rows', () => {
    expect(pageOf([], request())).toStrictEqual({
      kind: 'page',
      rows: [],
      total: 0,
      offset: 0,
      truncated: false,
      cursor: null,
    });
  });
});

/**
 * I2's cost: (i + 1) * 5 for the row at whole-answer index i, read only when the row given is that
 * row (r0<i>); 0 for a row given with any other index, as a page-relative index would give.
 */
const priced = (row: Row, index: number): number =>
  row.id === `r0${String(index)}` ? (index + 1) * 5 : 0;
const costed = (cursor: string | undefined): PageRequest<Row> =>
  request({ budget: 30, cursor, cost: priced });

describe('pageOf: the budget (I-15)', () => {
  it('stops before the row that would pass the budget', () => {
    const rows = rowsOf(5, 100);
    const p = page(pageOf(rows, request({ budget: 250 })));
    expect(p.rows).toHaveLength(2);
    expect(p.truncated).toBe(true);
  });

  it('takes a row that brings the sum exactly to the budget', () => {
    expect(page(pageOf(rowsOf(5, 100), request({ budget: 300 }))).rows).toHaveLength(3);
  });

  it('always takes the first row, even alone over the budget, and the next page goes on', () => {
    const rows = [sized('small', 10), sized('big', 300), sized('after', 10)];
    const first = page(pageOf(rows, request({ budget: 250 })));
    expect(first.rows.map((r) => r.id)).toStrictEqual(['small']);
    const second = page(pageOf(rows, request({ budget: 250, cursor: first.cursor ?? '' })));
    expect(second.rows.map((r) => r.id)).toStrictEqual(['big']);
    expect(second.offset).toBe(1);
    const third = page(pageOf(rows, request({ budget: 250, cursor: second.cursor ?? '' })));
    expect(third.rows.map((r) => r.id)).toStrictEqual(['after']);
    expect(third.truncated).toBe(false);
    expect(third.cursor).toBeNull();
  });

  it('a cost prices each row by the row and its whole-answer index, in place of tokensOf', () => {
    const rows = rowsOf(5, 100);
    // By tokensOf every row is 100, over the budget of 30: the first alone.
    expect(ids(pageOf(rows, request({ budget: 30 })))).toStrictEqual(['r00']);
    // 5 + 10 + 15 = 30, at the budget; r03 (20) would make 50.
    const first = page(pageOf(rows, costed(undefined)));
    expect(first.rows.map((r) => r.id)).toStrictEqual(['r00', 'r01', 'r02']);
    // r03 at index 3 is 20 and r04 at 4 is 25: 45 passes 30. Indexes 0 and 1 of the page cost 0.
    const second = page(pageOf(rows, costed(first.cursor ?? '')));
    expect([second.rows.map((r) => r.id), second.offset]).toStrictEqual([['r03'], 3]);
    const third = page(pageOf(rows, costed(second.cursor ?? '')));
    expect([third.rows.map((r) => r.id), third.truncated]).toStrictEqual([['r04'], false]);
  });

  it('defaults to DEFAULT_BUDGET_TOKENS, 8000: eighty 100-token rows, not eighty-one', () => {
    expect(DEFAULT_BUDGET_TOKENS).toBe(8000);
    const p = page(pageOf(rowsOf(90, 100), request({ limit: 100 })));
    expect(p.rows).toHaveLength(80);
    expect(p.total).toBe(90);
    expect(p.truncated).toBe(true);
  });

  it('lets limit cut before the budget does', () => {
    expect(page(pageOf(rowsOf(90, 100), request({ limit: 7 }))).rows).toHaveLength(7);
  });
});

describe('pageOf: walking the cursor', () => {
  it('visits every row once, in order, at the offsets the pages report', () => {
    const rows = rowsOf(7);
    const seen: string[] = [];
    const offsets: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 4; i += 1) {
      const p = page(pageOf(rows, request({ limit: 3, cursor })));
      offsets.push(p.offset);
      seen.push(...p.rows.map((r) => r.id));
      if (p.cursor === null) break;
      cursor = p.cursor;
    }
    expect(seen).toStrictEqual(rows.map((r) => r.id));
    expect(offsets).toStrictEqual([0, 3, 6]);
  });

  it('serves the current row objects when only their content changed, not their ids', () => {
    const rows = rowsOf(4);
    const first = page(pageOf(rows, request({ limit: 2 })));
    const changed = rows.map((r) => ({ ...r, p: 'changed' }));
    const next = page(pageOf(changed, request({ limit: 2, cursor: first.cursor ?? '' })));
    expect(next.rows).toStrictEqual(changed.slice(2));
  });

  it('accepts a different limit with the cursor (limit is not one of the arguments)', () => {
    const rows = rowsOf(6);
    const first = page(pageOf(rows, request({ limit: 2 })));
    expect(ids(pageOf(rows, request({ limit: 4, cursor: first.cursor ?? '' })))).toStrictEqual([
      'r02',
      'r03',
      'r04',
      'r05',
    ]);
  });

  it('accepts the same arguments in another key order, or with an undefined value added', () => {
    const rows = rowsOf(4);
    const args = { a: 'x', b: false };
    const first = page(pageOf(rows, request({ args, limit: 2 })));
    const cursor = first.cursor ?? '';
    expect(
      ids(pageOf(rows, request({ args: { b: false, a: 'x' }, limit: 2, cursor }))),
    ).toStrictEqual(['r02', 'r03']);
    expect(
      ids(pageOf(rows, request({ args: { a: 'x', b: false, z: undefined }, limit: 2, cursor }))),
    ).toStrictEqual(['r02', 'r03']);
  });
});

describe('pageOf: refused cursors (I-14), in the documented order', () => {
  const rows = rowsOf(6);
  const good = { v: 1, tool: 't', args: { q: 'x' }, offset: 2, digest: digestOf(rows) };

  it('accepts the forged form of a cursor it issued (the format is the doc)', () => {
    expect(ids(pageOf(rows, request({ limit: 2, cursor: forge(good) })))).toStrictEqual([
      'r02',
      'r03',
    ]);
  });

  it.each([
    ['text that is not base64url JSON', '!!not a cursor!!'],
    ['base64url of text that is not JSON', Buffer.from('hello').toString('base64url')],
    ['an array', forge([1, 't'])],
    ['v 2', forge({ ...good, v: 2 })],
    ['no tool', forge({ v: 1, args: good.args, offset: 2, digest: good.digest })],
    ['args an array', forge({ ...good, args: ['q', 'x'] })],
    ['args null', forge({ ...good, args: null })],
    ['offset 0', forge({ ...good, offset: 0 })],
    ['offset 1.5', forge({ ...good, offset: 1.5 })],
    ['offset a string', forge({ ...good, offset: '2' })],
    ['digest a number', forge({ ...good, digest: 7 })],
  ])('refuses %s as not issued', (_what, cursor) => {
    expect(pageOf(rows, request({ cursor }))).toStrictEqual(NOT_ISSUED);
  });

  it('refuses another tool', () => {
    expect(pageOf(rows, request({ tool: 'u', cursor: forge(good) }))).toStrictEqual(OTHER_CALL);
  });

  it.each([
    ['a different value', { q: 'y' }],
    ['an extra argument', { q: 'x', k: 'class' }],
    ['a missing argument', {}],
    ['a value of another type', { q: 1 }],
  ])('refuses %s', (_what, args) => {
    expect(pageOf(rows, request({ args, cursor: forge(good) }))).toStrictEqual(OTHER_CALL);
  });

  it('refuses as stale when a row was added since', () => {
    const grown = [...rows.slice(0, 3), sized('new', 10), ...rows.slice(3)];
    expect(pageOf(grown, request({ cursor: forge(good) }))).toStrictEqual(STALE);
  });

  it('refuses as stale when the same rows come in another order', () => {
    expect(pageOf(rows.toReversed(), request({ cursor: forge(good) }))).toStrictEqual(STALE);
  });

  it('refuses as stale when every row is gone', () => {
    expect(pageOf([], request({ cursor: forge(good) }))).toStrictEqual(STALE);
  });

  it('checks the arguments before the digest', () => {
    expect(pageOf([], request({ args: { q: 'y' }, cursor: forge(good) }))).toStrictEqual(
      OTHER_CALL,
    );
  });

  it.each([6, 7])('refuses offset %i past the last row as not issued', (offset) => {
    expect(pageOf(rows, request({ cursor: forge({ ...good, offset }) }))).toStrictEqual(NOT_ISSUED);
  });

  it('accepts the last row as an offset', () => {
    expect(ids(pageOf(rows, request({ cursor: forge({ ...good, offset: 5 }) })))).toStrictEqual([
      'r05',
    ]);
  });
});
