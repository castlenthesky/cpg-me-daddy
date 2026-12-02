// ServerError and isServerError (27361a3 services/server/types.ts; the toString block format is the
// one the archive's CLI printed).

import { describe, expect, test } from 'vitest';
import { ServerError, isServerError } from './types';

describe('ServerError', () => {
  test('carries code, message, remedy and detail', () => {
    const e = new ServerError('server_not_ready', 'no PONG', {
      remedy: 'retry',
      detail: 'log tail',
    });
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ServerError');
    expect(e.code).toBe('server_not_ready');
    expect(e.message).toBe('no PONG');
    expect(e.remedy).toBe('retry');
    expect(e.detail).toBe('log tail');
    expect(e.cause).toBeUndefined();
  });

  test('toString is one block: headline, remedy, and detail when there is one', () => {
    const e = new ServerError('remote_unreachable', 'nobody home', { remedy: 'check host' });
    expect(e.toString()).toBe('ServerError [remote_unreachable]: nobody home\n  -> check host');
    const d = new ServerError('server_start_failed', 'run failed', {
      remedy: 'fix',
      detail: 'boom',
    });
    expect(d.toString()).toBe(
      'ServerError [server_start_failed]: run failed\n  -> fix\n  detail: boom',
    );
    const empty = new ServerError('server_start_failed', 'x', { remedy: 'y', detail: '' });
    expect(empty.toString()).toBe('ServerError [server_start_failed]: x\n  -> y');
  });

  test('keeps the cause it was given', () => {
    const cause = new Error('ENOENT');
    expect(new ServerError('docker_not_found', 'm', { remedy: 'r', cause }).cause).toBe(cause);
  });
});

describe('isServerError', () => {
  test('narrows only ServerError', () => {
    expect(isServerError(new ServerError('unsupported_mode', 'm', { remedy: 'r' }))).toBe(true);
    expect(isServerError(new Error('m'))).toBe(false);
    expect(isServerError({ code: 'unsupported_mode', remedy: 'r' })).toBe(false);
    expect(isServerError(undefined)).toBe(false);
  });
});
