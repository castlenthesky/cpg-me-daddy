// BMO-155 (sprint 71b, controller decisions 177b and 179): an error crosses the engine worker's
// channel as data. Expected values: the doc comments of toWireError, fromWireError, toWireWatchError
// and fromWireWatchError, EngineError (@cpg/engine) and C-WATCH's WatchError. `cross` is what the
// channel does: postMessage carries the wire form by structured clone.

import { EngineError, engineFailureOf, type EngineFailure } from '@cpg/engine';
import { describe, expect, it } from 'vitest';
import {
  fromWireError,
  fromWireWatchError,
  toWireError,
  toWireWatchError,
  type WatchError,
  type WireError,
} from './engine-protocol';

const cross = (thrown: unknown): Error => fromWireError(structuredClone(toWireError(thrown)));

const UNAVAILABLE: EngineFailure = {
  kind: 'engine-unavailable',
  endpoint: '127.0.0.1:1/cpg',
  message: 'cannot open FalkorDB at 127.0.0.1:1/cpg',
  remedy: 'cpg doctor',
};

describe('toWireError', () => {
  it('an Error: its name, message and stack, and no fields', () => {
    const thrown = new Error('disk on fire');
    expect(toWireError(thrown)).toStrictEqual({
      name: 'Error',
      message: 'disk on fire',
      stack: thrown.stack,
      fields: {},
    });
  });

  it('own enumerable properties are fields, except name, message and stack', () => {
    const thrown = Object.assign(new Error('bad port'), {
      name: 'ConfigError',
      key: 'store.port',
      layer: 'file',
    });
    expect(toWireError(thrown)).toStrictEqual({
      name: 'ConfigError',
      message: 'bad port',
      stack: thrown.stack,
      fields: { key: 'store.port', layer: 'file' },
    });
  });

  it('an EngineError: its failure is a field; its cause, not enumerable, is not', () => {
    const thrown = new EngineError(UNAVAILABLE, { cause: new Error('ECONNREFUSED') });
    expect(toWireError(thrown)).toStrictEqual({
      name: 'EngineError',
      message: UNAVAILABLE.message,
      stack: thrown.stack,
      fields: { failure: UNAVAILABLE },
    });
  });

  it('a thrown value that is not an Error: its string, no stack, no fields', () => {
    expect(toWireError('boom')).toStrictEqual({ name: 'Error', message: 'boom', fields: {} });
    expect(toWireError(7)).toStrictEqual({ name: 'Error', message: '7', fields: {} });
  });
});

describe('fromWireError', () => {
  it('an Error with the name, message, stack and every field', () => {
    const wire: WireError = {
      name: 'ConfigError',
      message: 'bad port',
      stack: 'ConfigError: bad port\n    at nowhere (x.js:1:1)',
      fields: { key: 'store.port', layer: 'file' },
    };
    const error = fromWireError(wire);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EngineError);
    expect([error.name, error.message, error.stack]).toEqual([wire.name, wire.message, wire.stack]);
    expect(Object.entries(error).filter(([key]) => key !== 'name')).toEqual([
      ['key', 'store.port'],
      ['layer', 'file'],
    ]);
  });

  it('named EngineError: an EngineError, so engineFailureOf reads its failure', () => {
    const error = fromWireError({
      name: 'EngineError',
      message: UNAVAILABLE.message,
      stack: 'EngineError: cannot open\n    at worker (w.js:2:2)',
      fields: { failure: UNAVAILABLE },
    });
    expect(error).toBeInstanceOf(EngineError);
    expect(engineFailureOf(error)).toStrictEqual(UNAVAILABLE);
    expect([error.name, error.message, error.stack]).toEqual([
      'EngineError',
      UNAVAILABLE.message,
      'EngineError: cannot open\n    at worker (w.js:2:2)',
    ]);
  });

  it('any other name is a plain Error that keeps it', () => {
    const error = fromWireError({ name: 'TypeError', message: 'not a function', fields: {} });
    expect([Object.getPrototypeOf(error), error.name, error.message]).toEqual([
      Error.prototype,
      'TypeError',
      'not a function',
    ]);
  });

  it('with no stack on the wire, the stack is the new Error’s own', () => {
    const error = fromWireError({ name: 'Error', message: 'boom', fields: {} });
    expect(typeof error.stack).toBe('string');
    expect(error.stack?.startsWith('Error: boom\n')).toBe(true);
  });
});

describe('across the channel (structured clone)', () => {
  it('what the extension shows and logs is the same on both sides', () => {
    for (const thrown of [
      new Error('disk on fire'),
      new EngineError(UNAVAILABLE),
      new RangeError('too far'),
    ]) {
      const crossed = cross(thrown);
      expect([crossed.name, crossed.message, crossed.stack]).toEqual([
        thrown.name,
        thrown.message,
        thrown.stack,
      ]);
    }
    const engine = cross(new EngineError(UNAVAILABLE));
    expect(engineFailureOf(engine)).toStrictEqual(UNAVAILABLE);
    expect([cross('boom').name, cross('boom').message]).toEqual(['Error', 'boom']);
  });
});

describe('a watch backend error (decision 179)', () => {
  const OVERFLOW = {
    code: 'overflow',
    message: 'overflow: the kernel queue overflowed',
    fatal: false,
    rescanRequired: true,
  } as const satisfies WatchError;

  it('toWireWatchError: its fields; no path or cause when it has none', () => {
    expect(toWireWatchError(OVERFLOW)).toStrictEqual({
      code: 'overflow',
      message: 'overflow: the kernel queue overflowed',
      fatal: false,
      rescanRequired: true,
    });
  });

  it('toWireWatchError: its path, and its cause as a WireError (an Error or any other value)', () => {
    const cause = new Error('Bad file descriptor');
    const missing: WatchError = {
      code: 'root-missing',
      message: 'root-missing: /w is gone',
      fatal: true,
      rescanRequired: false,
      path: '/w',
      cause,
    };
    expect(toWireWatchError(missing)).toStrictEqual({
      code: 'root-missing',
      message: 'root-missing: /w is gone',
      fatal: true,
      rescanRequired: false,
      path: '/w',
      cause: { name: 'Error', message: 'Bad file descriptor', stack: cause.stack, fields: {} },
    });
    expect(toWireWatchError({ ...OVERFLOW, cause: 'EBADF' })).toStrictEqual({
      ...OVERFLOW,
      cause: { name: 'Error', message: 'EBADF', fields: {} },
    });
  });

  it('fromWireWatchError: the same fields; a cause is an Error again, and none stays none', () => {
    expect(fromWireWatchError(OVERFLOW)).toStrictEqual(OVERFLOW);
    const error = fromWireWatchError({
      code: 'backend-crashed',
      message: 'backend-crashed: inotify died',
      fatal: true,
      rescanRequired: false,
      path: '/w/src',
      cause: {
        name: 'Error',
        message: 'inotify died',
        stack: 'Error: inotify died\n    at x',
        fields: {},
      },
    });
    const { cause, ...rest } = error;
    expect(rest).toStrictEqual({
      code: 'backend-crashed',
      message: 'backend-crashed: inotify died',
      fatal: true,
      rescanRequired: false,
      path: '/w/src',
    });
    expect(cause).toBeInstanceOf(Error);
    expect(cause instanceof Error ? [cause.message, cause.stack] : []).toEqual([
      'inotify died',
      'Error: inotify died\n    at x',
    ]);
  });

  it('across the channel: what the watch session reads is the same on both sides', () => {
    const cause = new Error('ENOSPC');
    const limit: WatchError = {
      code: 'watch-limit',
      message: 'watch-limit: inotify watches exhausted',
      fatal: true,
      rescanRequired: false,
      cause,
    };
    const crossed = fromWireWatchError(structuredClone(toWireWatchError(limit)));
    const { cause: crossedCause, ...rest } = crossed;
    const { cause: _sent, ...sent } = limit;
    expect(rest).toStrictEqual(sent);
    expect(crossedCause instanceof Error ? [crossedCause.message, crossedCause.stack] : []).toEqual(
      ['ENOSPC', cause.stack],
    );
  });
});
