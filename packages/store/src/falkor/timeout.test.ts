import { describe, expect, it } from 'vitest';
import { storeError, storeErrorCode } from '../error';
import { toStoreError } from './timeout';

describe('toStoreError', () => {
  it("maps FalkorDB's 'Query timed out' reply to TIMEOUT, prefixed by context, original as cause", () => {
    const original = new Error('Query timed out');
    const e = toStoreError(original, 'replace-file src/a.py');
    expect(e.name).toBe('StoreError');
    expect(e.code).toBe('TIMEOUT');
    expect(e.message).toBe('replace-file src/a.py: Query timed out');
    expect(e.cause).toBe(original);
    expect(storeErrorCode(e)).toBe('TIMEOUT');
  });

  it("matches 'Query timed out' anywhere in the message, not only as the whole message", () => {
    expect(toStoreError(new Error('ERR Query timed out after 5ms'), 'x').code).toBe('TIMEOUT');
  });

  it("maps a dangling edge's MERGE failure to WRITE_SHAPE_VIOLATION, as MemoryStore rejects it (INV-24)", () => {
    // FalkorDB v4.20.4's reply text, seen on cpg-test when a MERGE meets a null endpoint.
    const e = toStoreError(
      new Error('Failed to create relationship; endpoint was not found.'),
      'replace-file a.py',
    );
    expect(e.code).toBe('WRITE_SHAPE_VIOLATION');
  });

  it.each(['ECONNRESET', 'ECONNREFUSED', 'EPIPE'])(
    'maps a socket error with code %s to CONNECTION_LOST',
    (code) => {
      const original = Object.assign(new Error('socket trouble'), { code });
      const e = toStoreError(original, 'ctx');
      expect(e.code).toBe('CONNECTION_LOST');
      expect(e.cause).toBe(original);
    },
  );

  it.each([
    'read ECONNRESET',
    'connect ECONNREFUSED 127.0.0.1:6381',
    'write EPIPE',
    'Socket closed unexpectedly',
    'The client is closed',
  ])('maps the message %j to CONNECTION_LOST', (message) => {
    expect(toStoreError(new Error(message), 'ctx').code).toBe('CONNECTION_LOST');
  });

  it('does not treat a non-string code property as a socket code', () => {
    expect(toStoreError(Object.assign(new Error('boom'), { code: 104 }), 'ctx').code).toBe(
      'BACKEND',
    );
  });

  it('maps an unrecognised socket code with an unrecognised message to BACKEND', () => {
    expect(toStoreError(Object.assign(new Error('boom'), { code: 'ENOENT' }), 'ctx').code).toBe(
      'BACKEND',
    );
  });

  it('maps anything else to BACKEND', () => {
    const original = new Error("errMsg: Invalid input 'X'");
    const e = toStoreError(original, 'query');
    expect(e.code).toBe('BACKEND');
    expect(e.message).toBe("query: errMsg: Invalid input 'X'");
    expect(e.cause).toBe(original);
  });

  it('passes a StoreError through unchanged (same object, no re-prefix)', () => {
    const original = storeError('SCHEMA_INVALID', 'constraint FAILED');
    const e = toStoreError(original, 'bootstrap g');
    expect(e).toBe(original);
    expect(e.message).toBe('constraint FAILED');
  });

  it('a timeout wins over connection text in the same message', () => {
    expect(toStoreError(new Error('Query timed out; ECONNRESET'), 'c').code).toBe('TIMEOUT');
  });

  it('reads the message of a non-Error object and stringifies a primitive', () => {
    expect(toStoreError({ message: 'Query timed out' }, 'c').code).toBe('TIMEOUT');
    const s = toStoreError('Socket closed unexpectedly', 'c');
    expect([s.code, s.message]).toEqual(['CONNECTION_LOST', 'c: Socket closed unexpectedly']);
    expect(toStoreError(undefined, 'c').message).toBe('c: undefined');
  });

  it('omits the prefix when the context is empty', () => {
    expect(toStoreError(new Error('boom'), '').message).toBe('boom');
  });
});
