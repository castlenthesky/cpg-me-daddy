// ND-14 part 3: the Engine Log's buffer and tee. Expected values: the doc comments of log-buffer.ts.

import { describe, expect, it } from 'vitest';
import type { Logger } from './log';
import { LOG_CAPACITY, LogBuffer, logText, teeLogger, type LogEntry } from './log-buffer';

const clock = () => {
  let t = 1000;
  return () => (t += 10);
};

describe('LogBuffer', () => {
  it('numbers lines from 1, stamps them by its clock, and keeps them oldest first', () => {
    const buffer = new LogBuffer(10, clock());
    buffer.append('info', 'one');
    buffer.append('warn', 'two');
    expect(buffer.entries()).toEqual([
      { seq: 1, atMs: 1010, level: 'info', text: 'one' },
      { seq: 2, atMs: 1020, level: 'warn', text: 'two' },
    ]);
  });

  it('returns the entry it appended', () => {
    const buffer = new LogBuffer(10, clock());
    expect(buffer.append('error', 'x')).toEqual({ seq: 1, atMs: 1010, level: 'error', text: 'x' });
  });

  it('keeps only the last `capacity` lines, and seq keeps counting', () => {
    const buffer = new LogBuffer(2, clock());
    for (const text of ['a', 'b', 'c', 'd']) buffer.append('info', text);
    expect(buffer.entries().map(({ seq, text }) => `${String(seq)} ${text}`)).toEqual([
      '3 c',
      '4 d',
    ]);
  });

  it('keeps 2000 lines by default', () => {
    expect(LOG_CAPACITY).toBe(2000);
    const buffer = new LogBuffer();
    for (let i = 0; i < 2001; i += 1) buffer.append('trace', String(i));
    const entries = buffer.entries();
    expect([entries.length, entries[0]?.text, entries.at(-1)?.text]).toEqual([2000, '1', '2000']);
  });

  it('hands out a copy: appending later does not change an earlier entries()', () => {
    const buffer = new LogBuffer(10, clock());
    buffer.append('info', 'a');
    const before = buffer.entries();
    buffer.append('info', 'b');
    expect(before).toHaveLength(1);
  });

  it('calls each listener with each line, until it is disposed', () => {
    const buffer = new LogBuffer(10, clock());
    const seen: string[] = [];
    const subscription = buffer.subscribe((entry) => seen.push(entry.text));
    buffer.append('info', 'a');
    subscription.dispose();
    buffer.append('info', 'b');
    expect(seen).toEqual(['a']);
  });

  it('a listener that throws stops neither the append nor the other listeners', () => {
    const buffer = new LogBuffer(10, clock());
    const seen: LogEntry[] = [];
    buffer.subscribe(() => {
      throw new Error('broken view');
    });
    buffer.subscribe((entry) => seen.push(entry));
    expect(() => buffer.append('info', 'a')).not.toThrow();
    expect([seen.length, buffer.entries().length]).toEqual([1, 1]);
  });
});

describe('logText', () => {
  it('is the message alone when there are no arguments', () => {
    expect(logText('watch 1: starting', [])).toBe('watch 1: starting');
  });

  it('an Error message is its stack', () => {
    const error = new Error('boom');
    expect(logText(error, [])).toBe(error.stack);
  });

  it('an Error without a stack is `name: message`', () => {
    const error = new TypeError('bad');
    error.stack = undefined;
    expect(logText(error, [])).toBe('TypeError: bad');
  });

  it('strings as is, Errors as a message is, the rest as JSON, space separated', () => {
    const error = new RangeError('far');
    error.stack = undefined;
    expect(logText('batch', ['raw', { changes: 2 }, [1, 'a'], 3, null, error])).toBe(
      'batch raw {"changes":2} [1,"a"] 3 null RangeError: far',
    );
  });

  it('what JSON cannot say is String(value)', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(logText('m', [cyclic, 10n, undefined])).toBe('m [object Object] 10 undefined');
  });
});

function recorder() {
  const calls: unknown[][] = [];
  const target: Logger = {
    trace: (...args) => calls.push(['trace', ...args]),
    debug: (...args) => calls.push(['debug', ...args]),
    info: (...args) => calls.push(['info', ...args]),
    warn: (...args) => calls.push(['warn', ...args]),
    error: (...args) => calls.push(['error', ...args]),
  };
  return { calls, target };
}

describe('teeLogger', () => {
  it('passes every call to the target unchanged, and appends it at its level', () => {
    const { calls, target } = recorder();
    const buffer = new LogBuffer(10, clock());
    const log = teeLogger(target, buffer);
    const detail = { changes: 1 };
    log.trace('t');
    log.debug('d', detail);
    log.info('i');
    log.warn('w');
    const error = new Error('e');
    log.error('failed', error);
    expect(calls).toEqual([
      ['trace', 't'],
      ['debug', 'd', detail],
      ['info', 'i'],
      ['warn', 'w'],
      ['error', 'failed', error],
    ]);
    // Identity, not just equality: the channel prints the very Error it was given.
    expect(calls[4]?.[2]).toBe(error);
    expect(buffer.entries().map(({ level, text }) => [level, text])).toEqual([
      ['trace', 't'],
      ['debug', 'd {"changes":1}'],
      ['info', 'i'],
      ['warn', 'w'],
      ['error', `failed ${String(error.stack)}`],
    ]);
  });
});
