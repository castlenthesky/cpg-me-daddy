// The store adapter's error mapping (U5.1.1, bootstrap module): the ONE place 'Query timed out' is
// string-matched (C-CLI I-18; C-STORE). REAL: toStoreError.

import type { StoreError, StoreErrorCode } from '../contract';
import { storeError, storeErrorCode } from '../error';

/** FalkorDB's reply when a statement's trailing TIMEOUT <ms> elapses (M-FALKOR-timeout). */
const TIMEOUT_TEXT = 'Query timed out';
/**
 * FalkorDB's reply when a MERGE/CREATE meets a null endpoint. The planner's edge clauses use
 * OPTIONAL MATCH so a dangling edge fails (and rolls back) its statement, as MemoryStore rejects a
 * dangling edge with WRITE_SHAPE_VIOLATION (INV-24). Checked on falkordb v4.20.4.
 */
const DANGLING_TEXT = 'endpoint was not found';

/** Node socket error codes that mean the connection is gone, not that the statement failed. */
const CONNECTION_CODES: ReadonlySet<string> = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE']);

/** Message fragments the redis client (under the falkordb driver) uses for a dead connection. */
const CONNECTION_TEXTS: readonly string[] = [
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'Socket closed unexpectedly',
  'The client is closed',
];

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message);
  }
  return String(error);
}

function socketCodeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

function isStoreError(error: unknown): error is StoreError {
  return storeErrorCode(error) !== undefined;
}

function classify(error: unknown, message: string): StoreErrorCode {
  if (message.includes(TIMEOUT_TEXT)) {
    return 'TIMEOUT';
  }
  if (message.includes(DANGLING_TEXT)) {
    return 'WRITE_SHAPE_VIOLATION';
  }
  const code = socketCodeOf(error);
  if (typeof code === 'string' && CONNECTION_CODES.has(code)) {
    return 'CONNECTION_LOST';
  }
  if (CONNECTION_TEXTS.some((text) => message.includes(text))) {
    return 'CONNECTION_LOST';
  }
  return 'BACKEND';
}

/**
 * Maps anything a FalkorGraphClient call threw to a StoreError: a StoreError passes through
 * unchanged; a message containing 'Query timed out' -> TIMEOUT; 'endpoint was not found' (a
 * dangling edge's MERGE) -> WRITE_SHAPE_VIOLATION; a closed/reset/refused socket ->
 * CONNECTION_LOST; anything else -> BACKEND. `context` (e.g. 'replace-file src/a.py') prefixes the
 * message; the original error is kept as `cause`.
 */
export function toStoreError(error: unknown, context: string): StoreError {
  // REAL
  if (isStoreError(error)) {
    return error;
  }
  const message = messageOf(error);
  const code = classify(error, message);
  const text = context === '' ? message : `${context}: ${message}`;
  return Object.assign(storeError(code, text), { cause: error });
}
