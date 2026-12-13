// BMO-166 round two (both test reviews): prove-gates' command line, end to end. Each test runs a COPY
// of tools/prove-gates.mjs, tools/gate-shards.mjs and tools/gate-cleanup.mjs in a throwaway root, so
// the copy's ROOT is that root: a case that ran there would find no package script and no source,
// and fail at once, and nothing can touch this checkout. The root's build (tools/build-native.mjs and the `typecheck`
// script) is a stand-in that passes or fails as a test asks.

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const TOOLS = dirname(fileURLToPath(import.meta.url));
const MUTATION = 'test:mutation rejects an untested source file (break threshold)';
const HOST = 'test:vscode-host fails on a failing host test';
// F1 (BMO-203): the third slow case; it errors in a throwaway root (no falkor-store.ts to plant in).
const FALKOR = 'test:falkordb fails a readAll whose edge reads FalkorDB cuts at RESULTSET_SIZE 50';
const HEAVIEST =
  'turbo //#lint, as bun run check runs it, fails on a planted lint error even with a warm cache';
const SECOND = 'test:falkordb with CPG_TEST_FALKORDB_REQUIRED=1 fails, not skips';
const FAST = { PROVE_GATES_SKIP_SLOW: '1' };

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// A throwaway root with the two scripts and a stand-in build that exits `native` and `typecheck`.
function fakeRoot({ native = 0, typecheck = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cpg-prove-gates-cli-'));
  roots.push(root);
  mkdirSync(join(root, 'tools'));
  for (const file of ['prove-gates.mjs', 'gate-shards.mjs', 'gate-cleanup.mjs'])
    copyFileSync(join(TOOLS, file), join(root, 'tools', file));
  writeFileSync(join(root, 'tools/build-native.mjs'), `process.exit(${native});\n`);
  const scripts = { typecheck: `node -e "process.exit(${typecheck})"` };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: 'probe', scripts })}\n`);
  return root;
}

// Runs the copy with no ambient selection or job count, plus `env`.
function run(root, args, env = {}) {
  const { PROVE_GATES_SKIP_SLOW: _slow, PROVE_GATES_JOBS: _jobs, ...base } = process.env;
  const r = spawnSync(process.execPath, [join(root, 'tools/prove-gates.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...base, ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}` };
}
const names = (stdout) => stdout.split('\n').filter(Boolean);
const sorted = (list) => list.toSorted((a, b) => a.localeCompare(b));
// A case that ran in a throwaway root plants under packages/ or apps/; the build prints this line.
const ranAnything = (root, r) =>
  existsSync(join(root, 'packages')) ||
  existsSync(join(root, 'apps')) ||
  r.out.includes('build first');

function writeLedgers(dir, ledgers) {
  mkdirSync(dir, { recursive: true });
  for (const [i, ledger] of ledgers.entries())
    writeFileSync(join(dir, `${i + 1}.json`), JSON.stringify(ledger));
}
const okCases = (list) => list.map((name) => ({ name, status: 'ok', seconds: 1 }));

describe('prove-gates arguments', () => {
  it('exits 2 on an unknown argument, a bad or missing value, or a bad combination, running nothing', () => {
    const root = fakeRoot();
    const refused = [
      [['--bogus'], {}, '--bogus'],
      [['stray'], {}, 'stray'],
      [['--only-slow', '--list', 'extra'], {}, 'extra'],
      [['--shard', '9/8'], {}, '9/8'],
      [['--shard'], {}, '--shard'],
      [['--ledger'], {}, '--ledger'],
      [['--jobs', '0'], {}, '0'],
      [['--jobs', 'two'], {}, 'two'],
      [[], { PROVE_GATES_JOBS: 'x' }, 'x'],
      [['--jobs', '2', '--shard', '1/2'], {}, '--jobs'],
      [['--jobs', '2', '--ledger', 'l.json'], {}, '--jobs'],
      [['--jobs', '2', '--verify-ledgers', 'd'], {}, '--jobs'],
      [['--jobs', '2', '--list'], {}, '--jobs'],
      [['--list'], { PROVE_GATES_JOBS: '2' }, '--jobs'],
      [['--list', '--ledger', 'l.json'], {}, '--list'],
    ];
    const wrong = refused.flatMap(([args, env, named]) => {
      const r = run(root, args, env);
      const problems = [];
      if (r.status !== 2) problems.push(`${args.join(' ')}: exit ${r.status}`);
      if (!r.stderr.startsWith('prove-gates: ') || !r.stderr.includes(named))
        problems.push(`${args.join(' ')}: stderr ${JSON.stringify(r.stderr)}`);
      if (ranAnything(root, r)) problems.push(`${args.join(' ')}: ran something`);
      return problems;
    });
    expect(wrong).toEqual([]);
  });
});

describe('prove-gates --list and --shard', () => {
  it('lists the cases a run would run, one per line, for each selection, running nothing', () => {
    const root = fakeRoot();
    const all = run(root, ['--list']);
    const fast = run(root, ['--list'], FAST);
    const slow = run(root, ['--only-slow', '--list']);
    expect([all.status, fast.status, slow.status]).toEqual([0, 0, 0]);
    expect(names(slow.stdout)).toEqual([FALKOR, MUTATION, HOST]);
    // Every case: the fast ones and the slow ones, each once.
    expect(sorted(names(all.stdout))).toEqual(
      sorted([...names(fast.stdout), FALKOR, MUTATION, HOST]),
    );
    expect(names(fast.stdout)).toContain(HEAVIEST);
    expect(names(fast.stdout)).not.toContain(MUTATION);
    expect([all, fast, slow].some((r) => ranAnything(root, r))).toBe(false);
  });

  it('splits the fast cases into 8 disjoint shards that cover them all, heaviest first', () => {
    const root = fakeRoot();
    const fast = names(run(root, ['--list'], FAST).stdout);
    const shards = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => {
      const r = run(root, ['--shard', `${i}/8`, '--list'], FAST);
      expect(r.status).toBe(0);
      return names(r.stdout);
    });
    expect(sorted(shards.flat())).toEqual(sorted(fast));
    expect(shards.every((shard) => shard.length > 0)).toBe(true);
    // shardCases puts the heaviest case on shard 1 and the second heaviest on shard 2.
    expect(shards[0]).toContain(HEAVIEST);
    expect(shards[1].some((name) => name.startsWith(SECOND))).toBe(true);
    // Within a shard, the cases keep their order in the full list.
    for (const shard of shards) expect(shard).toEqual(fast.filter((name) => shard.includes(name)));
  });
});

describe('prove-gates --ledger and the build first', () => {
  it('builds once first, then writes the shard, the selection and each case run, also when one fails', () => {
    const root = fakeRoot();
    const file = join(root, 'out/ledgers/2.json');
    const r = run(root, ['--only-slow', '--shard', '2/2', '--ledger', file]);
    // Shard 2 of 2 holds the falkordb and host cases (F1): neither can plant in a throwaway root, so
    // both error and the run exits 1.
    expect(r.status).toBe(1);
    const lines = r.stdout.split('\n');
    const build = lines.findIndex((line) => line.startsWith('build first: '));
    const result = lines.findIndex((line) => line.startsWith('ERROR ') && line.includes(HOST));
    expect(lines.filter((line) => line.startsWith('build first: '))).toHaveLength(1);
    expect([build > -1, result > build]).toEqual([true, true]);
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    expect(ledger).toEqual({
      shard: '2/2',
      selection: 'slow',
      cases: [
        { name: FALKOR, status: 'ERROR', seconds: expect.any(Number) },
        { name: HOST, status: 'ERROR', seconds: expect.any(Number) },
      ],
    });
  });

  it('runs no case and writes no ledger when the build fails, whichever step fails', () => {
    const problems = [];
    for (const build of [{ native: 3 }, { typecheck: 1 }]) {
      const root = fakeRoot(build);
      const file = join(root, 'ledger.json');
      const r = run(root, ['--only-slow', '--shard', '1/2', '--ledger', file]);
      const label = JSON.stringify(build);
      if (r.status !== 1) problems.push(`${label}: exit ${r.status}`);
      if (!r.out.includes('the build before the cases failed; no case ran'))
        problems.push(`${label}: no build failure line`);
      if (existsSync(file)) problems.push(`${label}: wrote a ledger`);
      if (existsSync(join(root, 'packages'))) problems.push(`${label}: a case ran`);
    }
    expect(problems).toEqual([]);
  });
});

describe('prove-gates --verify-ledgers', () => {
  it('proves complete ledgers of the selection of the run, and names every problem otherwise', () => {
    const root = fakeRoot();
    const fast = names(run(root, ['--list'], FAST).stdout);
    const dir = join(root, 'ledgers');
    writeLedgers(dir, [
      { shard: '1/2', selection: 'fast', cases: okCases(fast.slice(0, 10)) },
      { shard: '2/2', selection: 'fast', cases: okCases(fast.slice(10)) },
    ]);
    const proven = run(root, ['--verify-ledgers', dir], FAST);
    expect([proven.status, proven.stdout.trim()]).toEqual([
      0,
      `shard coverage: ${fast.length} case(s) ran exactly once in 2 shard(s), and passed`,
    ]);
    // The same ledgers judged as a run of every case: the selection is the run's, not the ledgers'.
    const all = run(root, ['--verify-ledgers', dir]);
    expect(all.status).toBe(1);
    expect(names(all.stdout)).toEqual(
      expect.arrayContaining([
        'ledger 1/2 ran selection fast, not all',
        'ledger 2/2 ran selection fast, not all',
        `case "${MUTATION}" ran in no shard`,
        `case "${HOST}" ran in no shard`,
      ]),
    );
    expect(ranAnything(root, proven) || ranAnything(root, all)).toBe(false);
  });

  it('exits 1, never passing, when every shard was cancelled or a ledger was cut short', () => {
    // Each is what a cancelled or timed-out shard can leave: nothing, a 0-byte file, a cut-off file.
    const root = fakeRoot();
    const empty = join(root, 'empty');
    mkdirSync(empty);
    const cut = join(root, 'cut');
    mkdirSync(cut);
    writeFileSync(join(cut, 'blank.json'), '');
    writeFileSync(join(cut, 'bad.json'), '{"shard":"1/1","selection":"fast","cases":[');
    const runs = {
      empty: run(root, ['--verify-ledgers', empty], FAST),
      cut: run(root, ['--verify-ledgers', cut], FAST),
      missing: run(root, ['--verify-ledgers', join(root, 'nowhere')], FAST),
    };
    expect(Object.values(runs).map((r) => r.status)).toEqual([1, 1, 1]);
    expect(names(runs.empty.stdout)).toContain('no ledgers');
    const cutLines = names(runs.cut.stdout);
    expect(
      ['bad.json', 'blank.json'].map((f) =>
        cutLines.some((line) => line.startsWith(`ledger ${f} is not JSON: `)),
      ),
    ).toEqual([true, true]);
    expect(runs.missing.out).toContain('nowhere');
    expect(Object.values(runs).some((r) => r.out.includes('shard coverage:'))).toBe(false);
  });
});

// A git repository whose committed build fails; the working tree fixes it with a tracked edit and an
// untracked file, so a shard builds only if its checkout carries the working tree, not just HEAD.
function repoRoot() {
  const root = fakeRoot({ typecheck: 1 });
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'probe',
    GIT_AUTHOR_EMAIL: 'probe@example.invalid',
    GIT_COMMITTER_NAME: 'probe',
    GIT_COMMITTER_EMAIL: 'probe@example.invalid',
  };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  writeFileSync(
    join(root, 'tools/build-native.mjs'),
    "import { readFileSync } from 'node:fs';\nreadFileSync(new URL('./marker.txt', import.meta.url));\n",
  );
  // As in the real tree: a worker checkout copies untracked files, never node_modules (BMO-172).
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const scripts = { typecheck: 'node -e "process.exit(0)"' };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: 'probe', scripts })}\n`);
  writeFileSync(join(root, 'tools/marker.txt'), 'untracked\n');
  return { root, git };
}

describe('prove-gates --jobs', () => {
  it('runs each shard in its own checkout of the working tree, verifies the ledgers, and removes the checkouts', () => {
    const { root, git } = repoRoot();
    // The job count comes from the environment, as gate.sh sets it: the shards must not inherit it.
    const r = run(root, ['--only-slow'], { PROVE_GATES_JOBS: '2' });
    // Every slow case errors in a throwaway root, so the ledgers prove coverage and the run fails.
    expect(r.status).toBe(1);
    expect(r.out).not.toContain('the build before the cases failed');
    expect(r.stdout).toContain('[1/2] shard 1/2: 1 of 3 case(s)');
    expect(r.stdout).toContain('[2/2] shard 2/2: 2 of 3 case(s)');
    expect(names(r.stdout)).toEqual(
      expect.arrayContaining([
        `case "${MUTATION}" did not pass in shard 1/2: ERROR`,
        `case "${FALKOR}" did not pass in shard 2/2: ERROR`,
        `case "${HOST}" did not pass in shard 2/2: ERROR`,
      ]),
    );
    expect(r.stdout).not.toContain('ran in no shard');
    expect(names(r.stdout)).toContain('shard(s) 1, 2 failed');
    // Every checkout is gone, and so is its registration.
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });
});
