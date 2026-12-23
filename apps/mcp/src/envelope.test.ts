// The envelope (U10.1.1, C-MCP I-5, I-6): every tool result's top level. Expected values follow the
// partial rule and the stale_nodes rule (each id once, first-named order), and not_ready (sprint 90e).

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

// Sprint 90e (controller decision 266; C-MCP I-6, I-27): an answer read across a graph holding code
// FILEs that are not ready is partial and says why, by count and pointer, naming no path. L5f
// (decisions 328b, 328c): the pointer names damaged_files and says waiting does not clear them, exactly
// the spec's text.
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

describe('not_ready (sprint 90e)', () => {
  it('makes a ready, fresh answer partial and names the count and where they are listed', () => {
    const result = { a: 1 };
    expect(answerEnvelope('ready', result, [], 3)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result,
      not_ready: { code_files: 3, see: SEE },
    });
  });

  it('takes one not-ready code FILE as enough', () => {
    const env = answerEnvelope('ready', {}, [], 1);
    expect(env.partial).toBe(true);
    expect(env.not_ready).toStrictEqual({ code_files: 1, see: SEE });
  });

  it('adds no not_ready key, and leaves a ready answer whole, for a count of 0 or none', () => {
    const result = { a: 1 };
    const zero = answerEnvelope('ready', result, [], 0);
    expect(zero).toStrictEqual(answerEnvelope('ready', result, []));
    expect(zero.partial).toBe(false);
    expect('not_ready' in zero).toBe(false);
  });

  it('keeps the state, the stale rule and the result beside not_ready', () => {
    const result = { b: 2 };
    expect(answerEnvelope('indexing', result, ['b', 'a', 'b'], 2)).toStrictEqual({
      status: 'indexing',
      partial: true,
      stale_nodes: ['b', 'a'],
      truncated: false,
      cursor: null,
      result,
      not_ready: { code_files: 2, see: SEE },
    });
  });

  it('is passed through by pagedEnvelope with the page continuation', () => {
    const result = { rows: [] };
    expect(pagedEnvelope('ready', result, [], { truncated: true, cursor: 'c' }, 4)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: true,
      cursor: 'c',
      result,
      not_ready: { code_files: 4, see: SEE },
    });
    const none = pagedEnvelope('ready', result, [], { truncated: false, cursor: null }, 0);
    expect(none.partial).toBe(false);
    expect('not_ready' in none).toBe(false);
  });
});
