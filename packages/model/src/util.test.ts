// The helpers every package shares (loop 13, sprint 13A). Expected values come from their doc comments
// and ECMA-262's order of strings (7.2.13: by code unit), never from running them.

import { describe, expect, it } from 'vitest';
import { compareCodeUnits, errorMessage } from '.';

describe('errorMessage', () => {
  it("is an Error's message, a subclass's and an empty one included", () => {
    expect(errorMessage(new Error('disk full'))).toBe('disk full');
    expect(errorMessage(new RangeError('too far'))).toBe('too far');
    expect(errorMessage(new Error(''))).toBe('');
  });

  it('is any other thrown value as a string, even one that has a message', () => {
    expect(errorMessage('plain text')).toBe('plain text');
    expect(errorMessage(404)).toBe('404');
    expect(errorMessage(undefined)).toBe('undefined');
    expect(errorMessage(null)).toBe('null');
    expect(errorMessage({ message: 'not an Error' })).toBe('[object Object]');
  });
});

describe('compareCodeUnits', () => {
  it('is -1, 0 or 1', () => {
    expect(compareCodeUnits('a', 'b')).toBe(-1);
    expect(compareCodeUnits('b', 'a')).toBe(1);
    expect(compareCodeUnits('a', 'a')).toBe(0);
    expect(compareCodeUnits('a', 'ab')).toBe(-1);
  });

  it("orders by UTF-16 code unit: not a locale's order, and not by code point", () => {
    // Z U+005A, a U+0061, é U+00E9; U+1F600 starts with the unit D83D, below U+FF5E.
    expect(['é', 'a', '\uFF5E', 'Z', '\u{1F600}'].toSorted(compareCodeUnits)).toEqual([
      'Z',
      'a',
      'é',
      '\u{1F600}',
      '\uFF5E',
    ]);
  });
});
