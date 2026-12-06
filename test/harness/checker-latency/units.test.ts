// BMO-161 RED (controller decision 323): spread, /proc parsing, the copy filter and the command line.
// Expected values from each module's contract by hand.
import { describe, expect, it } from 'vitest';
import { parseArgs } from './args';
import { parseChildren, parseStatus } from './procmem';
import { spread } from './stats';
import { copyable } from './workspace';

describe('spread', () => {
  it.each([
    [[5], { median: 5, min: 5, max: 5, runs: 1 }],
    [[9, 1, 5], { median: 5, min: 1, max: 9, runs: 3 }],
    [[4, 1, 10, 2], { median: 3, min: 1, max: 10, runs: 4 }],
    [[7, 7], { median: 7, min: 7, max: 7, runs: 2 }],
  ])('%j', (values, expected) => {
    const copy = [...values];
    expect(spread(values)).toEqual(expected);
    expect(values).toEqual(copy);
  });

  it('none: null', () => {
    expect(spread([])).toBeNull();
  });
});

const STATUS = [
  'Name:\tbun',
  'VmPeak:\t 9000000 kB',
  'VmHWM:\t  812340 kB',
  'VmRSS:\t  701234 kB',
  'Threads:\t12',
  '',
].join('\n');

describe('parseStatus and parseChildren', () => {
  it('VmRSS and VmHWM in kB', () => {
    expect(parseStatus(STATUS)).toEqual({ rssKiB: 701234, hwmKiB: 812340 });
  });

  it.each([
    ['no VmRSS', STATUS.replace(/VmRSS:.*\n/, '')],
    ['no VmHWM', STATUS.replace(/VmHWM:.*\n/, '')],
    ['empty', ''],
  ])('%s: null', (_what, text) => {
    expect(parseStatus(text)).toBeNull();
  });

  it.each([
    ['', []],
    ['123 ', [123]],
    ['123 456 7\n', [123, 456, 7]],
  ])('children %j', (text, pids) => {
    expect(parseChildren(text)).toEqual(pids);
  });
});

describe('copyable', () => {
  it.each([
    ['packages/a/src/x.py', true],
    ['pyproject.toml', true],
    ['packages/a/README.md', true],
    ['apps/web/src/app.tsx', true],
    ['.gitignore', true],
    ['docs/env.md', true],
    ['packages/audio/voices/v/ref.1.wav', false],
    ['packages/audio/voices/v/REF.WAV', false],
    ['assets/logo.PNG', false],
    ['models/w.safetensors', false],
    ['data/x.tar.gz', false],
    ['.env', false],
    ['.env.example', false],
    ['apps/api/.env.local', false],
    ['.secrets/key.txt', false],
    ['a/.secrets', false],
    ['.git/config', false],
    ['vendor/.git/HEAD', false],
    ['packages/x/wavs.py', true],
    // BMO-161 post (sabotage W4): a file with no extension is copied.
    ['Makefile', true],
    ['scripts/run', true],
  ])('%s: %s', (path, expected) => {
    expect(copyable(path)).toBe(expected);
  });
});

describe('parseArgs', () => {
  it('prepare', () => {
    expect(parseArgs(['prepare', '--to', '/p', '--from', '/y'])).toEqual({
      mode: 'prepare',
      from: '/y',
      to: '/p',
    });
  });

  it('run with the defaults', () => {
    expect(parseArgs(['run', '--pristine', '/p', '--config', 'BG', '--out', '/o'])).toEqual({
      mode: 'run',
      pristine: '/p',
      config: 'BG',
      out: '/o',
      runs: 3,
      falkordbPort: null,
      savesOnly: false,
    });
  });

  it('run with every flag', () => {
    expect(
      parseArgs([
        'run',
        '--saves-only',
        '--falkordb-port',
        '6383',
        '--runs',
        '5',
        '--out',
        '/o',
        '--config',
        'auto-index',
        '--pristine',
        '/p',
      ]),
    ).toEqual({
      mode: 'run',
      pristine: '/p',
      config: 'auto-index',
      out: '/o',
      runs: 5,
      falkordbPort: 6383,
      savesOnly: true,
    });
  });

  it.each([
    [[], 'expected prepare or run'],
    [['index'], 'expected prepare or run'],
    // Round two (decision 323b): no --seed; the precision draw is made once, after the runs.
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--seed', 'x'],
      'unknown flag --seed',
    ],
    [['prepare', '--from', '/y'], 'missing --to'],
    // Round two (review A10): several missing, the first in usage order is named.
    [['prepare'], 'missing --from'],
    [['run', '--out', '/o'], 'missing --pristine'],
    [['run', '--out', '/o', '--config', 'A'], 'missing --pristine'],
    [['prepare', '--to', '/p'], 'missing --from'],
    [['run', '--config', 'A', '--out', '/o'], 'missing --pristine'],
    [['run', '--pristine', '/p', '--out', '/o'], 'missing --config'],
    [['run', '--pristine', '/p', '--config', 'A'], 'missing --out'],
    [['prepare', '--from', '/y', '--to', '/p', '--runs', '3'], 'unknown flag --runs'],
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--verbose'],
      'unknown flag --verbose',
    ],
    [['prepare', '--from', '/y', '--from', '/z', '--to', '/p'], '--from given twice'],
    // BMO-161 post (sabotage A6, A7): the run-only switch twice, and given to prepare.
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--saves-only', '--saves-only'],
      '--saves-only given twice',
    ],
    [['prepare', '--from', '/y', '--to', '/p', '--saves-only'], 'unknown flag --saves-only'],
    [['run', '--pristine', '/p', '--config', 'A', '--out'], '--out needs a value'],
    [
      ['run', '--pristine', '/p', '--config', 'C', '--out', '/o'],
      "--config must be one of A, B, G, BG, auto-index, got 'C'",
    ],
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--runs', '0'],
      "--runs must be a positive integer, got '0'",
    ],
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--runs', '2.5'],
      "--runs must be a positive integer, got '2.5'",
    ],
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--falkordb-port', '65536'],
      "--falkordb-port must be an integer 1 to 65535, got '65536'",
    ],
    [
      ['run', '--pristine', '/p', '--config', 'A', '--out', '/o', '--falkordb-port', '0'],
      "--falkordb-port must be an integer 1 to 65535, got '0'",
    ],
  ])('%j: %s', (argv, error) => {
    expect(parseArgs(argv)).toEqual({ error });
  });
});
