// The envelope (U10.1.1, C-MCP I-5, I-6): every tool result's top level. Expected values follow the
// partial rule and the stale_nodes rule (each id once, first-named order).

import { describe, expect, it } from 'vitest';
import { answerEnvelope, errorEnvelope, pagedEnvelope } from './envelope';

describe('answerEnvelope', () => {
  it('is whole and not partial for a ready graph naming no stale node', () => {
    const result = { a: 1 };
    expect(answerEnvelope('ready', result, [])).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result,
    });
  });

  it.each(['starting', 'indexing', 'error'] as const)('is partial while the graph is %s', (s) => {
    const result = { kept: s };
    expect(answerEnvelope(s, result, [])).toStrictEqual({
      status: s,
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result,
    });
  });

  it('is partial on a ready graph when the answer names a stale node, each id once in order', () => {
    const env = answerEnvelope('ready', { n: 2 }, ['file:b.py', 'file:a.py', 'file:b.py', 'x']);
    expect(env).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['file:b.py', 'file:a.py', 'x'],
      truncated: false,
      cursor: null,
      result: { n: 2 },
    });
  });

  it('is partial on a ready graph naming exactly one stale node (sabotage #33)', () => {
    expect(answerEnvelope('ready', {}, ['only']).partial).toBe(true);
  });

  it('does not keep the caller array (a later push leaves the envelope as it was)', () => {
    const stale = ['n1'];
    const env = answerEnvelope('ready', {}, stale);
    stale.push('n2');
    expect(env.stale_nodes).toEqual(['n1']);
  });
});

describe('errorEnvelope', () => {
  it('is partial with a null result and the code and message, under the given state', () => {
    expect(errorEnvelope('ready', 'read-failed', 'boom')).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'boom' },
    });
  });

  it('keeps the state it is given', () => {
    expect(errorEnvelope('indexing', 'read-failed', 'm').status).toBe('indexing');
  });
});

describe('pagedEnvelope (part 1b.1, C-MCP paging)', () => {
  it('carries the page continuation without making a ready, fresh answer partial', () => {
    const result = { rows: [] };
    expect(pagedEnvelope('ready', result, [], { truncated: true, cursor: 'abc' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: true,
      cursor: 'abc',
      result,
    });
  });

  it('is a whole answer for a last page', () => {
    expect(pagedEnvelope('ready', 1, [], { truncated: false, cursor: null })).toStrictEqual(
      answerEnvelope('ready', 1, []),
    );
  });

  it('keeps the stale and partial rules: each id once, first-named order', () => {
    expect(
      pagedEnvelope('ready', null, ['b', 'a', 'b'], { truncated: true, cursor: 'c' }),
    ).toMatchObject({ partial: true, stale_nodes: ['b', 'a'], truncated: true, cursor: 'c' });
  });

  it.each(['starting', 'indexing', 'error'] as const)(
    'is partial while %s, truncated or not',
    (s) => {
      expect(pagedEnvelope(s, null, [], { truncated: true, cursor: 'c' }).partial).toBe(true);
      expect(pagedEnvelope(s, null, [], { truncated: false, cursor: null }).partial).toBe(true);
    },
  );

  it('does not keep the caller stale array', () => {
    const stale = ['x'];
    const env = pagedEnvelope('ready', null, stale, { truncated: false, cursor: null });
    stale.push('y');
    expect(env.stale_nodes).toStrictEqual(['x']);
  });
});
