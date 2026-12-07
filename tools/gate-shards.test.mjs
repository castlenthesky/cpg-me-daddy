// BMO-166 (sprint CI1, controller decision 331): tools/gate-shards.mjs splits prove-gates' cases over
// shards and proves, from the shards' ledgers, that a split run ran every case exactly once. Every
// expected value is worked by hand from the doc comments in gate-shards.mjs.

import { describe, expect, it } from 'vitest';

import { DEFAULT_WEIGHT, parseShard, runPool, shardCases, verifyLedgers } from './gate-shards.mjs';

const names = (shards) => shards.map((shard) => shard.map((c) => c.name));
const ok = (name) => ({ name, status: 'ok', seconds: 1 });
const ledger = (shard, cases, selection = 'fast') => ({ shard, selection, cases });

// The texts parseShard must refuse, each quoted in its error.
function unquotedRefusals(texts) {
  return texts.filter((text) => {
    try {
      parseShard(text);
      return true;
    } catch (e) {
      return !String(e).includes(`"${text}"`);
    }
  });
}

describe('parseShard', () => {
  it('reads <index>/<total>', () => {
    const read = ['3/8', '1/1', '8/8', '10/12', '2/10'].map((text) => parseShard(text));
    expect(read).toEqual([
      { index: 3, total: 8 },
      { index: 1, total: 1 },
      { index: 8, total: 8 },
      { index: 10, total: 12 },
      { index: 2, total: 10 },
    ]);
  });

  it('refuses anything else, quoting it', () => {
    const bad = [
      '0/8',
      '9/8',
      '12/9',
      '3',
      '3/',
      '/8',
      'a/b',
      '3/8x',
      '3/8/1',
      ' 3/8',
      '-1/8',
      '1.5/8',
      '3/0',
      '',
    ];
    expect(unquotedRefusals(bad)).toEqual([]);
  });
});

describe('shardCases', () => {
  it('puts the heaviest case on the lightest shard, keeping each shard in input order', () => {
    // Heaviest first: a100 -> 1, b60 -> 2, c50 -> 3, d40 -> 3 (90), f10 -> 2 (70), e5 (the
    // default) -> 2 (75).
    const cases = [
      { name: 'f', weight: 10 },
      { name: 'd', weight: 40 },
      { name: 'a', weight: 100 },
      { name: 'e' },
      { name: 'c', weight: 50 },
      { name: 'b', weight: 60 },
    ];
    expect(names(shardCases(cases, 3))).toEqual([['a'], ['f', 'e', 'b'], ['d', 'c']]);
  });

  it('weighs a case without a weight at DEFAULT_WEIGHT, 5', () => {
    expect(DEFAULT_WEIGHT).toBe(5);
    // u5 -> 1, v4 -> 2, w1 -> 2 (4 < 5). A default under 4 would give [['v'], ['u', 'w']].
    const cases = [{ name: 'u' }, { name: 'v', weight: 4 }, { name: 'w', weight: 1 }];
    expect(names(shardCases(cases, 2))).toEqual([['u'], ['v', 'w']]);
  });

  it('weighs a case of weight 0 at 0, not at the default', () => {
    // y5 (the default) -> 1, x0 -> 2. Reading 0 as "no weight" would tie them and give [['x'], ['y']].
    const cases = [{ name: 'x', weight: 0 }, { name: 'y' }];
    expect(names(shardCases(cases, 2))).toEqual([['y'], ['x']]);
  });

  it('takes equal weights in input order, and breaks a tie between shards to the lowest', () => {
    // p20 -> 1, q20 -> 2, r5 -> 1 (20 = 20: the lower shard), s5 -> 2 (20 < 25).
    const cases = [
      { name: 'p', weight: 20 },
      { name: 'q', weight: 20 },
      { name: 'r', weight: 5 },
      { name: 's', weight: 5 },
    ];
    expect(names(shardCases(cases, 2))).toEqual([
      ['p', 'r'],
      ['q', 's'],
    ]);
  });

  it('gives a shard with nothing to run an empty list, and one shard everything', () => {
    // b6 -> 1, then a5 (the default) -> 2.
    const cases = [{ name: 'a' }, { name: 'b', weight: 6 }];
    expect(names(shardCases(cases, 4))).toEqual([['b'], ['a'], [], []]);
    expect(names(shardCases(cases, 1))).toEqual([['a', 'b']]);
  });

  it('puts every case in exactly one shard, for many sizes and weights', () => {
    // Fixed-seed LCG, drawn from its high bits (its low bits alternate).
    let seed = 166;
    const next = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed >>> 16) % n;
    };
    const problems = [];
    let unweighted = 0;
    let crowded = 0;
    for (let round = 0; round < 200; round += 1) {
      const count = next(60);
      const total = 1 + next(12);
      const cases = Array.from({ length: count }, (_, i) =>
        next(3) === 0 ? { name: `c${i}` } : { name: `c${i}`, weight: next(400) },
      );
      unweighted += cases.filter((c) => c.weight === undefined).length;
      if (count > total) crowded += 1;
      const shards = shardCases(cases, total);
      if (shards.length !== total) problems.push(`${count}/${total}: ${shards.length} shards`);
      const ran = shards.flat();
      if (ran.length !== count || cases.some((c) => !ran.includes(c)))
        problems.push(`${count}/${total}: ran ${ran.map((c) => c.name).join()}`);
      for (const shard of shards) {
        const at = shard.map((c) => cases.indexOf(c));
        if (at.some((i, n) => n > 0 && i <= at[n - 1]))
          problems.push(`${count}/${total}: a shard is out of input order: ${at.join()}`);
      }
    }
    expect(problems).toEqual([]);
    // Anti-vacuity: cases without a weight, and shards holding more than one case.
    expect(unweighted).toBeGreaterThan(100);
    expect(crowded).toBeGreaterThan(50);
  });

  it('gives the same split for the same input', () => {
    const cases = Array.from({ length: 20 }, (_, i) => ({ name: `c${i}`, weight: (i * 37) % 11 }));
    expect(names(shardCases(cases, 5))).toEqual(names(shardCases(cases, 5)));
  });
});

describe('verifyLedgers', () => {
  const expected = ['a', 'b', 'c'];

  it('proves a run where every case ran once and passed, ledgers in any order', () => {
    const ledgers = [ledger('2/2', [ok('b')]), ledger('1/2', [ok('c'), ok('a')])];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([]);
  });

  it('names a case in no shard and a case in two', () => {
    const ledgers = [ledger('1/2', [ok('b'), ok('c')]), ledger('2/2', [ok('b')])];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'case "a" ran in no shard',
      'case "b" ran 2 times (shards 1/2, 2/2)',
    ]);
  });

  it('names a case three times in two shards, with the shard of each run', () => {
    const ledgers = [ledger('2/2', [ok('c'), ok('a')]), ledger('1/2', [ok('b'), ok('c'), ok('c')])];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'case "c" ran 3 times (shards 2/2, 1/2, 1/2)',
    ]);
  });

  it('names a case that did not pass, a case that is not one, and a shard with no ledger', () => {
    const ledgers = [
      ledger('1/3', [ok('a'), { name: 'b', status: 'ERROR', seconds: 2 }, ok('zz'), ok('zz')]),
      ledger('3/3', [ok('c'), ok('y')]),
    ];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'shard 2/3 wrote no ledger',
      'case "b" did not pass in shard 1/3: ERROR',
      'case "zz" is not a case of this run',
      'case "y" is not a case of this run',
    ]);
  });

  it('names a case that ran twice and failed once', () => {
    const fail = { name: 'a', status: 'FAIL', seconds: 3 };
    const ledgers = [ledger('1/2', [ok('a'), ok('b')]), ledger('2/2', [ok('c'), fail])];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'case "a" ran 2 times (shards 1/2, 2/2)',
      'case "a" did not pass in shard 2/2: FAIL',
    ]);
  });

  it('names every status other than ok, and a missing shard 1', () => {
    const odd = [
      { name: 'a', status: 'SKIP', seconds: 0 },
      { name: 'b', status: '', seconds: 0 },
    ];
    expect(verifyLedgers(expected, [ledger('2/2', [...odd, ok('c')])], 'fast')).toEqual([
      'shard 1/2 wrote no ledger',
      'case "a" did not pass in shard 2/2: SKIP',
      'case "b" did not pass in shard 2/2: ',
    ]);
  });

  it('judges each ledger against the selection asked for, not against the first ledger', () => {
    const ledgers = [ledger('1/2', [ok('a'), ok('b')], 'all'), ledger('2/2', [ok('c')], 'all')];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'ledger 1/2 ran selection all, not fast',
      'ledger 2/2 ran selection all, not fast',
    ]);
  });

  it('names a shard with two ledgers, and a ledger of another selection', () => {
    const ledgers = [
      ledger('1/2', [ok('a')]),
      ledger('2/2', [ok('b')], 'all'),
      ledger('1/2', [ok('c')]),
    ];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'ledger 2/2 ran selection all, not fast',
      'shard 1/2 wrote 2 ledgers',
    ]);
  });

  // Controller C2: a shard whose job was cancelled or timed out never passes as an empty shard. Its
  // ledger is missing, empty, or cut short; each way its cases ran in no shard.
  it('fails a run whose shard was cancelled: no ledger, an empty one, or one cut short', () => {
    const four = ['a', 'b', 'c', 'd'];
    const done = ledger('1/2', [ok('a'), ok('b')]);
    expect(verifyLedgers(four, [done], 'fast')).toEqual([
      'shard 2/2 wrote no ledger',
      'case "c" ran in no shard',
      'case "d" ran in no shard',
    ]);
    expect(verifyLedgers(four, [done, ledger('2/2', [])], 'fast')).toEqual([
      'case "c" ran in no shard',
      'case "d" ran in no shard',
    ]);
    expect(verifyLedgers(four, [done, ledger('2/2', [ok('c')])], 'fast')).toEqual([
      'case "d" ran in no shard',
    ]);
  });

  it('says only that there are no ledgers, or that they disagree on the shard count', () => {
    expect(verifyLedgers(expected, [], 'fast')).toEqual(['no ledgers']);
    // First seen: 3, then 2 (not sorted).
    const ledgers = [
      ledger('2/3', [ok('b')]),
      ledger('1/2', [ok('a')]),
      ledger('3/3', [ok('c')]),
      ledger('2/2', []),
    ];
    expect(verifyLedgers(expected, ledgers, 'fast')).toEqual([
      'ledgers disagree on the shard count: 3, 2',
    ]);
  });

  it('throws on a ledger whose shard is not <index>/<total>, quoting it', () => {
    for (const shard of ['two', '0/2', '3/2']) {
      const ledgers = [ledger('1/2', [ok('a'), ok('b')]), ledger(shard, [ok('c')])];
      expect(() => verifyLedgers(expected, ledgers, 'fast')).toThrow(`"${shard}"`);
    }
  });
});

// A recording io: shard i's checkout is /w<i>; each runShard waits until the test calls its release
// (in `waiting`, tagged with its shard).
function recorder({ exits = {}, refuse = [], stuck = [], hold = false } = {}) {
  const log = [];
  const waiting = [];
  const removing = [];
  const making = { now: 0, most: 0 };
  const io = {
    makeCheckout: async (i) => {
      log.push(`make ${i}`);
      making.now += 1;
      making.most = Math.max(making.most, making.now);
      await Promise.resolve();
      await Promise.resolve();
      making.now -= 1;
      if (refuse.includes(i)) throw new Error(`no checkout ${i}`);
      return `/w${i}`;
    },
    runShard: (path, i, jobs) => {
      log.push(`run ${i}/${jobs} in ${path}`);
      return new Promise((resolve, reject) => {
        const release = () => {
          log.push(`end ${i}`);
          if (exits[i] === 'throw') reject(new Error(`shard ${i} crashed`));
          else resolve(i in exits ? exits[i] : 0);
        };
        waiting.push(Object.assign(release, { shard: i }));
      });
    },
    removeCheckout: async (path) => {
      log.push(`remove ${path}`);
      // With `hold`, a removal takes until the test calls its release (in `removing`).
      if (hold) await new Promise((resolve) => removing.push(resolve));
      if (stuck.includes(path)) throw new Error(`cannot remove ${path}`);
    },
  };
  return { io, log, waiting, making, removing };
}
// Lets every step the pool can take without the test take place.
const settle = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};
const lines = (log, prefix) => log.filter((line) => line.startsWith(prefix)).toSorted();

describe('runPool', () => {
  it('makes the checkouts one at a time, then runs every shard at once, each in its own', async () => {
    const { io, log, waiting, making } = recorder();
    const done = runPool(3, io);
    await settle();
    expect(making.most).toBe(1);
    expect(log.slice(0, 3)).toEqual(['make 1', 'make 2', 'make 3']);
    // All three started before any ended.
    expect(waiting).toHaveLength(3);
    expect(lines(log, 'run ')).toEqual(['run 1/3 in /w1', 'run 2/3 in /w2', 'run 3/3 in /w3']);
    expect(lines(log, 'remove ')).toEqual([]);
    for (const release of waiting.toReversed()) release();
    expect(await done).toEqual([]);
    expect(lines(log, 'remove ')).toEqual(['remove /w1', 'remove /w2', 'remove /w3']);
  });

  it('removes each checkout once its own shard has ended, not before', async () => {
    const { io, log, waiting } = recorder();
    const done = runPool(2, io);
    await settle();
    const shard = (i) => waiting.find((release) => release.shard === i);
    shard(2)();
    await settle();
    expect(lines(log, 'remove ')).toEqual(['remove /w2']);
    shard(1)();
    expect(await done).toEqual([]);
    expect(log.indexOf('remove /w1')).toBeGreaterThan(log.indexOf('end 1'));
    expect(log.indexOf('remove /w2')).toBeGreaterThan(log.indexOf('end 2'));
  });

  it('fails the run when any shard fails, and still removes every checkout', async () => {
    // Shard 3's child was killed by a signal: its status is null, which is not 0.
    const { io, log, waiting } = recorder({ exits: { 2: 1, 3: null, 4: 'throw' } });
    const done = runPool(4, io);
    await settle();
    for (const release of waiting) release();
    expect(await done).toEqual([2, 3, 4]);
    expect(lines(log, 'remove ')).toEqual(['remove /w1', 'remove /w2', 'remove /w3', 'remove /w4']);
  });

  it('counts a shard whose checkout could not be made as failed, and runs the others', async () => {
    const { io, log, waiting } = recorder({ refuse: [2] });
    const done = runPool(3, io);
    await settle();
    expect(log.slice(0, 3)).toEqual(['make 1', 'make 2', 'make 3']);
    for (const release of waiting) release();
    expect(await done).toEqual([2]);
    expect(lines(log, 'run ')).toEqual(['run 1/3 in /w1', 'run 3/3 in /w3']);
    expect(lines(log, 'remove ')).toEqual(['remove /w1', 'remove /w3']);
  });

  it('counts a shard whose checkout could not be removed as failed', async () => {
    const { io, waiting } = recorder({ stuck: ['/w1'] });
    const done = runPool(2, io);
    await settle();
    for (const release of waiting) release();
    expect(await done).toEqual([1]);
  });

  it('resolves only once every removal has finished', async () => {
    const { io, waiting, removing } = recorder({ hold: true });
    let resolved = false;
    const done = runPool(2, io).then((failed) => {
      resolved = true;
      return failed;
    });
    await settle();
    for (const release of waiting) release();
    await settle();
    expect([removing.length, resolved]).toEqual([2, false]);
    removing[0]();
    await settle();
    expect(resolved).toBe(false);
    removing[1]();
    expect(await done).toEqual([]);
  });

  it('lists the failed shards in ascending order, whatever order they ended in', async () => {
    const { io, waiting } = recorder({ exits: { 1: 1, 3: 1 }, refuse: [2] });
    const done = runPool(3, io);
    await settle();
    const shard = (i) => waiting.find((release) => release.shard === i);
    shard(3)();
    await settle();
    shard(1)();
    expect(await done).toEqual([1, 2, 3]);
  });
});
