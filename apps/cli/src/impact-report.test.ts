// `cpg impact`'s text, from the format in impactTextLines' doc comment.

import { describe, expect, it } from 'vitest';
import type { ImpactBody } from './impact-report';
import { impactTextLines } from './impact-report';

const TESTS = 'tests: test files are not indexed by default, so affected tests are not listed';
const SEEN =
  'seen: calls, imports and subclasses; not a function passed as a value, a JSX component, a property read or a type';
const EMPTY: ImpactBody = {
  within: null,
  changed: [],
  removed: [],
  notIndexed: [],
  damaged: [],
  importsOnly: [],
  declarations: 0,
  direct: 0,
  files: [],
  unlinked: [],
  unlinkedFurther: 0,
  unreadable: 0,
  complete: true,
};
const f = { id: 'f', kind: 'function', name: 'f', file: 'a.ts', line: 3, direct: 1 };
const row = {
  name: 'g',
  kind: 'function',
  line: 2,
  hops: 1,
  via: 'call',
  certain: true,
  uses: ['f'],
} as const;
const site = { file: 'c.ts', line: 9, name: 'f', kind: 'call', inside: 'C.m' } as const;

const hidden = (n: number): string => `  ... ${n} more (--format=json lists them all)`;

describe('impactTextLines', () => {
  it('a complete answer, nearest first', () => {
    const body: ImpactBody = {
      ...EMPTY,
      changed: [f],
      declarations: 5,
      direct: 4,
      files: [
        {
          file: 'b.ts',
          rows: [
            row,
            { ...row, line: 4, name: 'S', kind: 'class', via: 'inherits' },
            { ...row, line: 6, name: 'h', certain: false },
          ],
        },
        { file: 'c.ts', rows: [{ ...row, line: 1, name: 'c', kind: 'module', via: 'import' }] },
        { file: 'd.ts', rows: [{ ...row, hops: 3, uses: [] }] },
      ],
    };
    expect(impactTextLines(body, false)).toEqual([
      'changed: 1 declaration',
      '  a.ts:3 f (function), 1 direct use',
      'could break: 5 declarations in 3 files, 4 using the change directly',
      '  b.ts',
      '    2  g (function) calls f',
      '    4  S (class) extends f',
      '    6  h (function) may call f',
      '  c.ts',
      '    1  c (module) imports f',
      '  d.ts',
      '    2  g (function), 3 hops away',
      SEEN,
      TESTS,
    ]);
    expect(impactTextLines(body, true)[0]).toBe('asked about: 1 declaration');
  });

  it('says "at least" and why when something could be missing', () => {
    const lines = impactTextLines(
      {
        ...EMPTY,
        changed: [f, { ...f, id: 'L', kind: 'member', name: 'LIMIT', direct: 0 }],
        declarations: 1,
        direct: 1,
        files: [{ file: 'b.ts', rows: [row] }],
        unlinked: [site],
        unlinkedFurther: 2,
        unreadable: 1,
        damaged: ['x.ts'],
        importsOnly: ['i.ts'],
        within: 'pkg/',
        notIndexed: ['1', '2', '3', '4', '5', '6', '7'],
        complete: false,
      },
      false,
    );
    expect(lines.slice(3)).toEqual([
      'could break: at least 1 declaration in 1 file, 1 using the change directly',
      '  b.ts',
      '    2  g (function) calls f',
      'not linked: 1 call by the same name, target unknown; any could use the change',
      '  c.ts:9 calls f in C.m',
      'further out: 2 unlinked calls could use something listed above',
      'variables: the graph records who imports one, not who reads it, so readers of LIMIT are not listed',
      'unreadable: 1 file did not parse whole and may hide uses',
      'does not parse: x.ts; anything removed there is not reported',
      'imports only: i.ts; only calls of a name that now comes from elsewhere are traced',
      'not indexed: 1, 2, 3, 4, 5 and 2 more',
      'searched: only pkg/ of the git work tree; uses outside it are not listed',
      SEEN,
      TESTS,
    ]);
  });

  it('never claims nothing breaks unless the answer is complete', () => {
    expect(impactTextLines({ ...EMPTY, changed: [f] }, false)).toContain(
      'could break: nothing uses it that the graph can see',
    );
    expect(impactTextLines({ ...EMPTY, changed: [f], complete: false }, false)).toContain(
      'could break: no linked use found, but see below',
    );
  });

  it('removed declarations: those still named first, each with its sites', () => {
    const gone = { id: 'x', kind: 'function', name: 'x', file: 'a.ts', line: 1 };
    const lines = impactTextLines(
      {
        ...EMPTY,
        removed: [
          { ...gone, sites: [] },
          { ...gone, name: 'y', sites: [{ ...site, name: 'y', kind: 'import', inside: null }] },
        ],
        complete: false,
      },
      false,
    );
    expect(lines).toEqual([
      'removed: 2 declarations',
      '  a.ts y (function), 1 place may still use it:',
      '    c.ts:9 imports y',
      '  a.ts x (function), no use left that the graph can see',
      SEEN,
      TESTS,
    ]);
  });

  it('cuts each part and counts exactly what it hid', () => {
    const lines = impactTextLines(
      {
        ...EMPTY,
        changed: Array.from({ length: 23 }, (_, i) => ({ ...f, id: String(i) })),
        declarations: 45,
        direct: 45,
        files: [
          { file: 'b.ts', rows: Array.from({ length: 30 }, () => row) },
          { file: 'c.ts', rows: Array.from({ length: 10 }, () => row) },
          { file: 'd.ts', rows: Array.from({ length: 5 }, () => row) },
        ],
        unlinked: Array.from({ length: 14 }, () => site),
        complete: false,
      },
      false,
    );
    expect(lines.filter((l) => l.startsWith('  ... '))).toEqual([hidden(3), hidden(5), hidden(4)]);
    expect(lines.filter((l) => l.startsWith('    2  g'))).toHaveLength(40);
    expect(lines).not.toContain('  d.ts');
  });
});
