// BMO-227 (owner decision 375): one shared, array-rejecting `isRecord` guard exported from
// `@cpg/model`. Expected values come from the ticket's scenarios, never from running the guard.

import { describe, expect, it } from 'vitest';
import { isRecord } from '.';

const noop = (): void => {};

describe('isRecord (BMO-227)', () => {
  it('is a public export of @cpg/model and rejects arrays, null, undefined and primitives', () => {
    expect(isRecord([])).toBe(false);
    expect(isRecord([1, 2])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord('x')).toBe(false);
    expect(isRecord(0)).toBe(false);
    expect(isRecord(false)).toBe(false);
    expect(isRecord(noop)).toBe(false);
  });

  it('accepts every non-null, non-array object', () => {
    const nullProto: unknown = Object.create(null);
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(nullProto)).toBe(true);
    expect(isRecord(new Date(0))).toBe(true);
  });
});
