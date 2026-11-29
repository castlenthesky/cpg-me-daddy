// latency.ts (U6c.3b, BMO-58 acceptance 4; controller decision 151a and f). Expected values:
// latency.ts's docs, nearest-rank percentiles worked by hand, and /proc's documented formats.
import type { WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { HarnessSite } from './compare';
import {
  bucketOf,
  countLoc,
  distribution,
  LOC_BUCKETS,
  readMachineLoad,
  runSaveLoop,
  SITE_BUCKETS,
  summarizeLatency,
  type FileLatency,
  type LatencyReport,
  type SavedFile,
} from './latency';
import type { Oracle, OracleReply } from './oracle';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const site = (file: string, row: number): HarnessSite => ({
  file: wp(file),
  row,
  column: 0,
  kind: 'call',
  name: 'f',
});
const ANSWER: OracleReply = { kind: 'locations', locations: [] };

describe('countLoc', () => {
  it.each<[string, number]>([
    ['', 0],
    ['a', 1],
    ['a\n', 1],
    ['a\nb', 2],
    ['a\n\n', 2],
    ['\n', 1],
    ['a\nb\nc\n', 3],
  ])('%j', (text, want) => {
    expect(countLoc(text)).toBe(want);
  });
});

describe('bucketOf', () => {
  it.each<[number, string]>([
    [0, '<100'],
    [99, '<100'],
    [100, '100-299'],
    [299, '100-299'],
    [300, '300-999'],
    [999, '300-999'],
    [1000, '1000-2999'],
    [2999, '1000-2999'],
    [3000, '3000+'],
    [90_000, '3000+'],
  ])('LOC %d is %s', (loc, want) => {
    expect(bucketOf(LOC_BUCKETS, loc)).toBe(want);
  });
  it.each<[number, string]>([
    [1, '<10'],
    [9, '<10'],
    [10, '10-49'],
    [49, '10-49'],
    [50, '50-199'],
    [199, '50-199'],
    [200, '200-724'],
    [724, '200-724'],
    [725, '725+'],
  ])('%d sites is %s', (n, want) => {
    expect(bucketOf(SITE_BUCKETS, n)).toBe(want);
  });
});

describe('distribution (nearest rank)', () => {
  it('is null for no values and the value itself for one', () => {
    expect(distribution([])).toBeNull();
    expect(distribution([7.5])).toStrictEqual({ n: 1, p50: 7.5, p95: 7.5, p99: 7.5, max: 7.5 });
  });

  it('takes ranks, never interpolates, and leaves its input as it was', () => {
    // 1..20 shuffled: p50 at rank 10, p95 at rank 19, p99 at rank 20 (interpolation: 10.5, 19.05).
    const twenty = [20, 3, 17, 1, 9, 14, 6, 11, 19, 2, 8, 16, 5, 13, 10, 18, 4, 12, 7, 15];
    const copy = [...twenty];
    expect(distribution(twenty)).toStrictEqual({ n: 20, p50: 10, p95: 19, p99: 20, max: 20 });
    expect(twenty).toStrictEqual(copy);
    // Three rounds: p50 is the middle one, p95 and p99 the largest.
    expect(distribution([30, 10, 20])).toStrictEqual({ n: 3, p50: 20, p95: 30, p99: 30, max: 30 });
    const hundred = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(distribution(hundred)).toStrictEqual({ n: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  });
});

interface FakeOracle {
  readonly oracle: Oracle;
  readonly events: string[];
  readonly changes: [string, string][];
  /** The most asks in flight at once. */
  readonly load: { inFlight: number; max: number };
}

/**
 * A warm oracle under a fake clock. `change` costs `changeMs`; the k-th ask overall takes `askMs[k]`
 * (advanced from a microtask, after the request) and replies `replies[k]` (default: locations).
 */
function fakeOracle(
  clock: { t: number },
  changeMs: number,
  askMs: readonly number[],
  replies: readonly OracleReply[] = [],
): FakeOracle {
  const events: string[] = [];
  const changes: [string, string][] = [];
  const load = { inFlight: 0, max: 0 };
  let asked = 0;
  const oracle: Oracle = {
    server: 'fake',
    async ask(s) {
      const k = asked;
      asked += 1;
      load.inFlight += 1;
      load.max = Math.max(load.max, load.inFlight);
      events.push(`ask ${s.file}:${String(s.row)}`);
      await Promise.resolve();
      clock.t += askMs[k] ?? 1;
      load.inFlight -= 1;
      events.push(`reply ${s.file}:${String(s.row)}`);
      return replies[k] ?? ANSWER;
    },
    change(file, text) {
      events.push(`change ${file}`);
      changes.push([file, text]);
      clock.t += changeMs;
    },
    stats: () => ({ timeouts: 0, restarts: 0, errors: 0 }),
    close: () => Promise.resolve(),
  };
  return { oracle, events, changes, load };
}

const A: SavedFile = { file: wp('a.py'), text: 'A', sites: [site('a.py', 0), site('a.py', 1)] };
const B: SavedFile = { file: wp('b.py'), text: 'B', sites: [site('b.py', 0)] };
const C: SavedFile = { file: wp('c.py'), text: 'C', sites: [] };

const failed = (reason: 'error' | 'timeout' | 'unavailable'): OracleReply => ({
  kind: 'failed',
  reason,
});

/**
 * Asks in virtual time: the k-th ask is due `askMs[k]` after its request, and the clock jumps to the
 * earliest due ask a macrotask later, once every reaction to the reply before it has run.
 */
function virtualOracle(clock: { t: number }, changeMs: number, askMs: readonly number[]): Oracle {
  const pending: { due: number; done: () => void }[] = [];
  let asked = 0;
  const tick = (): void => {
    const next = pending.toSorted((x, y) => x.due - y.due)[0];
    if (next === undefined) return;
    pending.splice(pending.indexOf(next), 1);
    clock.t = next.due;
    next.done();
  };
  return {
    server: 'virtual',
    ask: () => {
      const due = clock.t + (askMs[asked] ?? 1);
      asked += 1;
      return new Promise<OracleReply>((resolve) => {
        pending.push({ due, done: () => resolve(ANSWER) });
        setTimeout(tick, 0);
      });
    },
    change: () => {
      clock.t += changeMs;
    },
    stats: () => ({ timeouts: 0, restarts: 0, errors: 0 }),
    close: () => Promise.resolve(),
  };
}

describe('runSaveLoop (decision 151a)', () => {
  it('under concurrency, ends a save at its last reply and times each ask from its own request', async () => {
    // Change 5 (t 0 -> 5). s0 (10) and s1 (20) start at 5; s0 replies at 15 and s2 (40) starts
    // then; s1 replies at 25, s2 at 55. Not 5 + 10 + 20 + 40.
    const clock = { t: 0 };
    const file: SavedFile = {
      file: wp('m.py'),
      text: 'm\n',
      sites: [0, 1, 2].map((row) => site('m.py', row)),
    };
    const result = await runSaveLoop({
      oracle: virtualOracle(clock, 5, [10, 20, 40]),
      files: [file],
      rounds: 1,
      concurrency: 2,
      now: () => clock.t,
    });
    expect(result.files).toStrictEqual([
      { file: 'm.py', loc: 1, sites: 3, saveMs: [55], siteMs: [10, 20, 40] },
    ]);
  });

  it('saves nothing and asks nothing for no files', async () => {
    const clock = { t: 0 };
    const fake = fakeOracle(clock, 5, []);
    const result = await runSaveLoop({
      oracle: fake.oracle,
      files: [],
      rounds: 3,
      concurrency: 12,
      now: () => clock.t,
    });
    expect(result).toStrictEqual({
      rounds: 3,
      concurrency: 12,
      files: [],
      failures: { timeout: 0, error: 0, unavailable: 0 },
    });
    expect(fake.events).toStrictEqual([]);
  });

  it('times each save from its didChange to its last reply, and each ask from its request', async () => {
    const clock = { t: 1000 };
    // Round 1: a0 10, a1 20, b0 40; round 2: a0 80, a1 160, b0 320. A change costs 5.
    const fake = fakeOracle(clock, 5, [10, 20, 40, 80, 160, 320]);
    const result = await runSaveLoop({
      oracle: fake.oracle,
      files: [A, C, B],
      rounds: 2,
      concurrency: 1,
      now: () => clock.t,
    });
    expect(result).toStrictEqual({
      rounds: 2,
      concurrency: 1,
      files: [
        { file: 'a.py', loc: 1, sites: 2, saveMs: [35, 245], siteMs: [10, 20, 80, 160] },
        { file: 'c.py', loc: 1, sites: 0, saveMs: [5, 5], siteMs: [] },
        { file: 'b.py', loc: 1, sites: 1, saveMs: [45, 325], siteMs: [40, 320] },
      ],
      failures: { timeout: 0, error: 0, unavailable: 0 },
    });
    expect(fake.changes).toStrictEqual([
      ['a.py', 'A'],
      ['c.py', 'C'],
      ['b.py', 'B'],
      ['a.py', 'A'],
      ['c.py', 'C'],
      ['b.py', 'B'],
    ]);
  });

  it('keeps concurrency asks in flight, in site order, one save at a time', async () => {
    const many: SavedFile = {
      file: wp('m.py'),
      text: 'x\ny\n',
      sites: [0, 1, 2, 3, 4, 5, 6].map((row) => site('m.py', row)),
    };
    const clock = { t: 0 };
    const fake = fakeOracle(clock, 0, []);
    await runSaveLoop({
      oracle: fake.oracle,
      files: [many, B],
      rounds: 1,
      concurrency: 3,
      now: () => clock.t,
    });
    expect(fake.load.max).toBe(3);
    const asks = fake.events.filter((e) => e.startsWith('ask m.py'));
    expect(asks).toStrictEqual([0, 1, 2, 3, 4, 5, 6].map((row) => `ask m.py:${String(row)}`));
    // b.py's change waits for m.py's last reply.
    const lastReply = fake.events.findLastIndex((e) => e.startsWith('reply m.py'));
    expect(fake.events.indexOf('change b.py')).toBe(lastReply + 1);
    expect(fake.events[0]).toBe('change m.py');
  });

  it('counts a failed reply by its reason and leaves it out of siteMs, not out of the save', async () => {
    const clock = { t: 0 };
    const file: SavedFile = {
      file: wp('f.py'),
      text: 'f\n',
      sites: [0, 1, 2, 3, 4, 5, 6].map((row) => site('f.py', row)),
    };
    const fake = fakeOracle(
      clock,
      1,
      [2, 4, 8, 16, 32, 64, 128],
      [
        ANSWER,
        failed('timeout'),
        failed('unavailable'),
        failed('timeout'),
        failed('error'),
        failed('unavailable'),
        failed('unavailable'),
      ],
    );
    const result = await runSaveLoop({
      oracle: fake.oracle,
      files: [file],
      rounds: 1,
      concurrency: 1,
      now: () => clock.t,
    });
    expect(result.failures).toStrictEqual({ timeout: 2, error: 1, unavailable: 3 });
    expect(result.files).toStrictEqual([
      { file: 'f.py', loc: 1, sites: 7, saveMs: [255], siteMs: [2] },
    ]);
  });
});

const fileLatency = (
  file: string,
  loc: number,
  sites: number,
  saveMs: number[],
  siteMs: number[],
): FileLatency => ({ file: wp(file), loc, sites, saveMs, siteMs });
const MACHINE: LatencyReport['machine'] = {
  before: { loadavg: [0.5, 1, 2], memAvailableMb: 9000 },
  after: { unavailable: 'no /proc' },
};

const d = (n: number, p50: number, p95: number, p99: number, max: number) => ({
  n,
  p50,
  p95,
  p99,
  max,
});

describe('summarizeLatency', () => {
  it('puts each file in one LOC row and one site row, buckets in order, empty buckets left out', () => {
    const big = fileLatency('big.py', 1200, 300, [700, 900, 800], []);
    const small = fileLatency('small.py', 50, 5, [10, 30, 20], [1, 2, 3]);
    const mid = fileLatency('mid.py', 150, 5, [40, 60, 50], [4, 5]);
    const report = summarizeLatency(
      {
        rounds: 3,
        concurrency: 12,
        files: [big, small, mid],
        failures: { timeout: 1, error: 2, unavailable: 3 },
      },
      MACHINE,
    );
    expect(report).toStrictEqual({
      rounds: 3,
      concurrency: 12,
      rows: [
        {
          by: 'all',
          bucket: 'all',
          files: 3,
          saves: 9,
          perFile: d(9, 50, 900, 900, 900),
          perSite: d(5, 3, 5, 5, 5),
        },
        {
          by: 'loc',
          bucket: '<100',
          files: 1,
          saves: 3,
          perFile: d(3, 20, 30, 30, 30),
          perSite: d(3, 2, 3, 3, 3),
        },
        {
          by: 'loc',
          bucket: '100-299',
          files: 1,
          saves: 3,
          perFile: d(3, 50, 60, 60, 60),
          perSite: d(2, 4, 5, 5, 5),
        },
        {
          by: 'loc',
          bucket: '1000-2999',
          files: 1,
          saves: 3,
          perFile: d(3, 800, 900, 900, 900),
          perSite: null,
        },
        {
          by: 'sites',
          bucket: '<10',
          files: 2,
          saves: 6,
          perFile: d(6, 30, 60, 60, 60),
          perSite: d(5, 3, 5, 5, 5),
        },
        {
          by: 'sites',
          bucket: '200-724',
          files: 1,
          saves: 3,
          perFile: d(3, 800, 900, 900, 900),
          perSite: null,
        },
      ],
      files: [
        { file: 'big.py', loc: 1200, sites: 300, saveMs: [700, 900, 800] },
        { file: 'small.py', loc: 50, sites: 5, saveMs: [10, 30, 20] },
        { file: 'mid.py', loc: 150, sites: 5, saveMs: [40, 60, 50] },
      ],
      failures: { timeout: 1, error: 2, unavailable: 3 },
      machine: MACHINE,
    });
  });

  it('has no rows when nothing was saved', () => {
    const none = { timeout: 0, error: 0, unavailable: 0 };
    const report = summarizeLatency(
      { rounds: 3, concurrency: 12, files: [], failures: none },
      MACHINE,
    );
    expect(report.rows).toStrictEqual([]);
    expect(report.files).toStrictEqual([]);
  });
});

const LOADAVG = '0.42 0.66 1.31 2/5546 2555878\n';
const MEMINFO = [
  'MemTotal:       32000000 kB',
  'MemFree:         7340032 kB',
  // 13,632,511 kB is 13,312.999 MB: floor, not round.
  'MemAvailable:   13632511 kB',
  'Buffers:          123456 kB',
  '',
].join('\n');
const proc =
  (files: Readonly<Record<string, string>>) =>
  (path: string): string => {
    const text = files[path];
    // The error names no file: readMachineLoad must.
    if (text === undefined) throw new Error('ENOENT: no such file or directory');
    return text;
  };

describe('readMachineLoad (decision 151f)', () => {
  it('reads the three load averages and MemAvailable in MB', () => {
    const load = readMachineLoad(proc({ '/proc/loadavg': LOADAVG, '/proc/meminfo': MEMINFO }));
    expect(load).toStrictEqual({ loadavg: [0.42, 0.66, 1.31], memAvailableMb: 13312 });
  });

  it.each<[string, Readonly<Record<string, string>>, string]>([
    ['no /proc (macOS)', {}, '/proc/loadavg'],
    ['no meminfo', { '/proc/loadavg': LOADAVG }, '/proc/meminfo'],
    [
      'a loadavg it cannot read',
      { '/proc/loadavg': 'busy\n', '/proc/meminfo': MEMINFO },
      '/proc/loadavg',
    ],
    [
      'a loadavg of two fields',
      { '/proc/loadavg': '0.42 0.66\n', '/proc/meminfo': MEMINFO },
      '/proc/loadavg',
    ],
    [
      'a loadavg that is not numbers',
      { '/proc/loadavg': 'a b c 1/2 3\n', '/proc/meminfo': MEMINFO },
      '/proc/loadavg',
    ],
    [
      'a meminfo without MemAvailable',
      { '/proc/loadavg': LOADAVG, '/proc/meminfo': 'MemTotal: 1 kB\nMemFree: 2 kB\n' },
      '/proc/meminfo',
    ],
  ])('%s is unavailable, naming the file', (_name, files, path) => {
    const load = readMachineLoad(proc(files));
    expect(load).toStrictEqual({ unavailable: expect.stringContaining(path) });
  });
});
