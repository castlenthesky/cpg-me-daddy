// BMO-161 RED (controller decision 323): the samples. Expected values from sample.ts's contract; the
// rank order is computed here with node:crypto's sha256, an independent reference for `rank`.
import { createHash } from 'node:crypto';
import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  CALL_BUCKETS,
  fileRows,
  rank,
  sampleCascade,
  sampleRenames,
  sampleSaves,
  type FileRow,
} from './sample';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const byRank = (seed: string) => (a: FileRow, b: FileRow) =>
  sha(`${seed}:${a.file}`) < sha(`${seed}:${b.file}`) ? -1 : 1;
const row = (file: string, calls: number, importers = 0, loc = 10): FileRow => ({
  file,
  loc,
  calls,
  importers,
});

describe('rank', () => {
  it.each([
    ['161', 'a.py'],
    ['161', 'pkg/ü.py'],
    ['x', ''],
  ])('rank(%j, %j) is the hex sha256 of "<seed>:<key>"', (seed, key) => {
    expect(rank(seed, key)).toBe(sha(`${seed}:${key}`));
  });
});

describe('fileRows', () => {
  const payload: GraphPayload = {
    seq: 0,
    nodes: [
      { id: 'file:b.py:MODULE:$root', type: 'MODULE' },
      { id: 'file:a.py:MODULE:$root', type: 'MODULE' },
      { id: 'file:c.pyi:MODULE:$root', type: 'MODULE' },
      { id: 'file:t.ts:MODULE:$root', type: 'MODULE' },
      { id: 'file:a.py:CALL:f:0', type: 'CALL' },
      { id: 'file:a.py:CALL:$root:0', type: 'CALL' },
      { id: 'file:b.py:CALL:g:0', type: 'CALL' },
      // Not a.py's: the id only starts with `file:a.py` when followed by `:`.
      { id: 'file:a.pyx:CALL:h:0', type: 'CALL' },
      { id: 'file:a.py:METHOD:f', type: 'METHOD' },
    ],
    edges: [
      { source: 'file:b.py:IMPORT:$root:0', target: '`a.py`/f().', type: 'IMPORTS' },
      // The same importer again: counted once.
      { source: 'file:b.py:IMPORT:$root:1', target: '`a.py`/', type: 'IMPORTS' },
      // Its own import: never an importer.
      { source: 'file:a.py:IMPORT:$root:0', target: '`a.py`/x.', type: 'IMPORTS' },
      { source: 'file:t.ts:IMPORT:$root:0', target: '`a.py`/g().', type: 'IMPORTS' },
      // A CALLS edge into a.py is no import.
      { source: 'file:c.pyi:CALL:$root:0', target: '`a.py`/f().', type: 'CALLS' },
      // A target only prefixed by a.py's name: `a.pyx`, not a.py.
      { source: 'file:b.py:IMPORT:$root:2', target: '`a.pyx`/h().', type: 'IMPORTS' },
    ],
  };
  const texts: Record<string, string> = { 'a.py': 'x\ny\n', 'b.py': 'z' };

  it('one row per .py MODULE, in path order: calls, importers and countLoc', () => {
    expect(fileRows(payload, (f) => texts[f] ?? '')).toEqual([
      { file: 'a.py', loc: 2, calls: 2, importers: 2 },
      { file: 'b.py', loc: 1, calls: 1, importers: 0 },
    ]);
  });
});

describe('the samples', () => {
  // 7 files in 1-10, 6 in 11-30, 3 in 401+, files with no call, by hand.
  const rows: FileRow[] = [
    ...Array.from({ length: 7 }, (_, i) => row(`s/small${String(i)}.py`, 1 + i)),
    ...Array.from({ length: 6 }, (_, i) => row(`m/mid${String(i)}.py`, 11 + i)),
    row('l/huge0.py', 401),
    row('l/huge1.py', 974),
    // Round two (reviews A4, B4): three 401+ rows, more than perBucket 2 below: all are taken.
    row('l/huge2.py', 500),
    row('z/empty0.py', 0),
    row('z/empty1.py', 0),
  ];

  it('the buckets are the checkpoint table', () => {
    expect(CALL_BUCKETS.map(([label, low]) => `${label}:${String(low)}`)).toEqual([
      '1-10:1',
      '11-30:11',
      '31-70:31',
      '71-150:71',
      '151-400:151',
      '401+:401',
    ]);
  });

  it('saves: the first 5 of each bucket by rank, bucket by bucket, every 401+ file, none without calls', () => {
    const small = rows.filter((r) => r.file.startsWith('s/')).toSorted(byRank('161'));
    const mid = rows.filter((r) => r.file.startsWith('m/')).toSorted(byRank('161'));
    const huge = rows.filter((r) => r.file.startsWith('l/')).toSorted(byRank('161'));
    expect(sampleSaves(rows, '161')).toEqual([...small.slice(0, 5), ...mid.slice(0, 5), ...huge]);
  });

  it('saves: perBucket and the seed are honoured', () => {
    const small = rows.filter((r) => r.file.startsWith('s/')).toSorted(byRank('other'));
    const mid = rows.filter((r) => r.file.startsWith('m/')).toSorted(byRank('other'));
    const huge = rows.filter((r) => r.file.startsWith('l/')).toSorted(byRank('other'));
    expect(sampleSaves(rows, 'other', 2)).toEqual([
      ...small.slice(0, 2),
      ...mid.slice(0, 2),
      ...huge,
    ]);
  });

  it('saves: a bucket edge belongs to the higher bucket (10 is 1-10, 11 is 11-30, 400 is 151-400)', () => {
    const edges = [row('e10.py', 10), row('e11.py', 11), row('e400.py', 400), row('e401.py', 401)];
    expect(sampleSaves(edges, '161', 1).map((r) => r.file)).toEqual([
      'e10.py',
      'e11.py',
      'e400.py',
      'e401.py',
    ]);
  });

  const imp = [
    row('hub/a.py', 5, 25),
    row('hub/b.py', 5, 23),
    row('hub/c.py', 5, 21),
    // 20 is not over 20.
    row('mid/d.py', 5, 20),
    row('mid/e.py', 5, 6),
    row('mid/f.py', 5, 12),
    // 5 is not 6 to 20.
    row('few/g.py', 5, 5),
    row('few/h.py', 5, 1),
    row('few/i.py', 5, 3),
    // Round two (review B8): their rank order (n, k, l) is not their input order.
    row('none/l.py', 5, 0),
    row('none/k.py', 5, 0),
    row('none/n.py', 0, 0),
  ];

  it('cascade: every module over 20 importers by rank, then the first 2 of those with 6 to 20', () => {
    const hubs = imp.filter((r) => r.importers > 20).toSorted(byRank('161'));
    const mids = imp.filter((r) => r.importers >= 6 && r.importers <= 20).toSorted(byRank('161'));
    expect(sampleCascade(imp, '161')).toEqual([...hubs, ...mids.slice(0, 2)]);
  });

  it('renames: 2 with no importer, 2 with 1 to 5, then the 2 most imported', () => {
    const none = imp.filter((r) => r.importers === 0).toSorted(byRank('161'));
    const few = imp.filter((r) => r.importers >= 1 && r.importers <= 5).toSorted(byRank('161'));
    expect(sampleRenames(imp, '161')).toEqual([
      ...none.slice(0, 2),
      ...few.slice(0, 2),
      row('hub/a.py', 5, 25),
      row('hub/b.py', 5, 23),
    ]);
  });

  it('renames: ties among the most imported go by rank; a row is never taken twice', () => {
    const tied = [
      row('t/x.py', 1, 9),
      row('t/y.py', 1, 9),
      row('t/z.py', 1, 9),
      row('t/w.py', 1, 4),
    ];
    const nines = tied.filter((r) => r.importers === 9).toSorted(byRank('161'));
    // No row with 0 importers; t/w.py is the 1-to-5 group's, so the most imported are two nines.
    expect(sampleRenames(tied, '161')).toEqual([row('t/w.py', 1, 4), ...nines.slice(0, 2)]);
  });

  // BMO-161 post (sabotage S10, S13): exactly 6 importers is the cascade's 6-to-20 group, never
  // the renames' 1-to-5 group.
  it('a module with exactly 6 importers: in the cascade sample; not in the renames 1-to-5 group', () => {
    const edge = [row('v/six.py', 1, 6), row('v/five.py', 1, 5), row('v/seven.py', 1, 7)];
    expect(sampleCascade(edge, '161')).toEqual(
      [row('v/six.py', 1, 6), row('v/seven.py', 1, 7)].toSorted(byRank('161')),
    );
    expect(sampleRenames(edge, '161')).toEqual([
      row('v/five.py', 1, 5),
      row('v/seven.py', 1, 7),
      row('v/six.py', 1, 6),
    ]);
  });

  it('renames: the most imported skip rows the 1-to-5 group took, so fewer than 2 may remain', () => {
    const three = [row('u/p.py', 1, 2), row('u/q.py', 1, 3), row('u/r.py', 1, 1)];
    const few = three.toSorted(byRank('161')).slice(0, 2);
    const left = three.filter((r) => !few.includes(r));
    expect(sampleRenames(three, '161')).toEqual([...few, ...left]);
  });
});
