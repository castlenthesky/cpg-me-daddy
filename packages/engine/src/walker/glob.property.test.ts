// The path filter joins its patterns into a few expressions (sprint 15L, controller order C6). It answers what one
// expression per pattern answered: that code, kept in test/oracle/glob.ts, is the oracle here. The patterns are
// made of the dialect's own marks, of every character that means something to an expression, and of patterns that
// are none of the dialect (`a**b`, `(?i)` in the middle, an open bracket); the paths are made from the patterns,
// so that many match, and from the same characters.

import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileMatcher as before } from '../../test/oracle/glob';
import { DEFAULT_EXCLUDES } from './defaults';
import { compileMatcher } from './glob';

afterEach(() => {
  vi.restoreAllMocks();
});

const MARKS = ['*', '**', '?', '/', '**/', '/**', '(?i)'];
/** What an expression reads as more than itself, alone or as the start of something longer. */
const SPECIAL = [
  '.',
  '+',
  '^',
  '$',
  '{',
  '}',
  '(',
  ')',
  '|',
  '[',
  ']',
  '\\',
  '-',
  ':',
  '=',
  '!',
  ',',
];
const LONGER = [
  '\\d',
  '\\',
  '(?:',
  '(?=',
  '(?<n>',
  '[^/]',
  '[a-',
  '{2}',
  'a|b',
  '.*',
  ')',
  '$1',
  '(?-i:',
];
const PLAIN = ['a', 'B', 'src', 'Tests', 'é', '😀', '\ud83d', ' ', '\n', '\u2028', '\u0000'];
const piece = fc.constantFrom(...MARKS, ...MARKS, ...SPECIAL, ...LONGER, ...PLAIN, ...PLAIN);
const pattern = fc.oneof(
  { weight: 4, arbitrary: fc.array(piece, { maxLength: 7 }).map((parts) => parts.join('')) },
  { weight: 1, arbitrary: fc.string({ maxLength: 8 }) },
  { weight: 1, arbitrary: fc.constantFrom(...DEFAULT_EXCLUDES) },
);

/** What a mark of a pattern may stand for in a path. */
const STANDS: Readonly<Record<string, readonly string[]>> = {
  '**/': ['', 'x/', 'x/a.b/'],
  '**': ['', 'x', 'x/y', 'x\n'],
  '*': ['', 'x', 'x.y', '/', '\n'],
  '?': ['x', '', '/', '.'],
};

/** A path that `one` may match: its marks filled in, now and then a letter in the other case. */
const pathOf = (one: string): fc.Arbitrary<string> =>
  fc
    .tuple(fc.array(fc.nat(3), { minLength: 8, maxLength: 8 }), fc.boolean(), fc.nat(3))
    .map(([picks, turned, under]) => {
      let next = 0;
      const body = one.replace(/^\(\?i\)/, '').replace(/^\//, '');
      const filled = body.replaceAll(/\*\*\/|\*\*|\*|\?/g, (mark) => {
        const ways = STANDS[mark] ?? [''];
        next += 1;
        return ways[(picks[next % picks.length] ?? 0) % ways.length] ?? '';
      });
      const path = ['', 'pkg/', '', 'a/b/'][under] + filled.replace(/\/$/, '');
      return turned ? path.toUpperCase() : path;
    });
const asked = fc
  .array(pattern, { minLength: 1, maxLength: 12 })
  .chain((patterns) =>
    fc.tuple(
      fc.constant(patterns),
      fc.array(
        fc.oneof(
          { weight: 3, arbitrary: fc.constantFrom(...patterns).chain(pathOf) },
          { weight: 1, arbitrary: fc.array(piece, { maxLength: 5 }).map((p) => p.join('')) },
        ),
        { minLength: 1, maxLength: 12 },
      ),
    ),
  );

describe('compileMatcher joins its patterns', () => {
  it('answers what one expression per pattern does, for any patterns and paths', () => {
    let matched = 0;
    let refused = 0;
    fc.assert(
      fc.property(asked, ([patterns, paths]) => {
        const now = compileMatcher(patterns);
        const then = before(patterns);
        for (const path of paths) {
          for (const isDirectory of [false, true]) {
            const wanted = then.test(path, isDirectory);
            if (wanted) matched += 1;
            else refused += 1;
            expect([path, isDirectory, now.test(path, isDirectory)]).toEqual([
              path,
              isDirectory,
              wanted,
            ]);
          }
        }
      }),
      { numRuns: 3000, seed: 15 },
    );
    // Both answers were asked for often enough to tell them apart.
    expect(Math.min(matched, refused)).toBeGreaterThan(3000);
  });

  it('a pattern never reaches into the one beside it', () => {
    // Joined without care, each of these would open a group, a class or a choice that the next one closes.
    const open = ['/(', '/[', '/a|b', '/x\\', '/)', '/]', '/(?:', '/c{2', '/^d$'];
    const set = compileMatcher([...open, '(?i)/Q(', '/q)/']);
    for (const one of open) expect([one, set.test(one.slice(1), false)]).toEqual([one, true]);
    for (const path of ['a', 'b', 'x', 'd', 'cc', 'c{2}', '()', '[]', '', 'pkg/(']) {
      expect([path, set.test(path, false)]).toEqual([path, false]);
    }
    expect([set.test('q(', false), set.test('q)', false), set.test('q)', true)]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('asks a path a few expressions, however many patterns there are', () => {
    const matcher = compileMatcher(DEFAULT_EXCLUDES);
    // `test`, `match` and `search` all go through `exec` (ECMA-262, RegExpExec), so this counts each of them.
    const exec = vi.spyOn(RegExp.prototype, 'exec');
    expect(matcher.test('packages/engine/src/walker/glob.ts', false)).toBe(false);
    const asks = exec.mock.calls.length;
    exec.mockRestore();
    // The default list has more than 50 patterns, in either case or not.
    expect(DEFAULT_EXCLUDES.length).toBeGreaterThan(50);
    expect(asks).toBeGreaterThan(0);
    expect(asks).toBeLessThanOrEqual(2);
  });
});
