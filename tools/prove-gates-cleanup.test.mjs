// BMO-172 (sprint CI3; controller decisions 335 and 335b): prove-gates cleans up after a run that was
// killed partway, before anything else, and says what it did. Each test runs a COPY of
// tools/prove-gates.mjs, gate-shards.mjs and gate-cleanup.mjs in a throwaway git repository, so the
// copy's ROOT is that repository and nothing can touch this checkout. Its build is a stand-in that
// fails unless a test says otherwise, so no case runs after the cleanup. A killed run's leftovers are
// written by hand from the contract in gate-cleanup.mjs (RunRecord, startRun), except in the one test
// that kills a real --jobs run.

import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const TOOLS = dirname(fileURLToPath(import.meta.url));
const RECORD = 'node_modules/.cache/cpg/prove-gates-run.json';
const ASIDE = 'node_modules/.cache/cpg/falkordb-test.json';
const BUILD_FAILED = 'prove-gates: the build before the cases failed; no case ran';
const removed = (path) => `prove-gates: removed ${path} (probe left by a killed run)`;
const killed = (pid) =>
  `prove-gates: run pid ${pid} was killed in this checkout; cleaning up after it`;
const restored = (file) => `prove-gates: restored ${file} (planted edit left by a killed run)`;
const worker = (dir) => `prove-gates: removed worker checkout ${dir} (left by a killed run)`;
const pooled = (dir) => `prove-gates: removed ${dir} (left by a killed run)`;
const changed = (file) =>
  `prove-gates: ${file} holds a planted edit from a killed run but has changed since; restore it by hand, then delete ${RECORD}\n`;

// The texts of one tracked file: committed, then edited by the owner (not committed), then planted.
const COMMITTED = '{ "entry": ["committed"] }\n';
const ORIGINAL = '{ "entry": ["committed", "uncommitted"] }\n';
const PLANTED = '{ "entry": [] }\n';
const CHANGED = '{ "entry": ["changed after the kill"] }\n';

const dirs = [];
const children = [];
const pids = [];
const kill = (pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
};
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const pid of pids.splice(0)) kill(pid);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// No GIT_* from a hook, no user config, no ambient selection or job count.
const { PROVE_GATES_SKIP_SLOW: _slow, PROVE_GATES_JOBS: _jobs, ...AMBIENT } = process.env;
const ENV = {
  ...Object.fromEntries(Object.entries(AMBIENT).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'probe',
  GIT_AUTHOR_EMAIL: 'probe@example.invalid',
  GIT_COMMITTER_NAME: 'probe',
  GIT_COMMITTER_EMAIL: 'probe@example.invalid',
};

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');
const has = (root, rel) => existsSync(join(root, rel));
const temp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// A throwaway checkout: the three scripts, a build that exits `typecheck`, node_modules ignored as in
// the real tree, plus `committed`; all of it committed.
function checkout({ typecheck = 1, native = 'process.exit(0);\n', committed = {} } = {}) {
  const root = temp('cpg-prove-gates-cleanup-');
  for (const tool of ['prove-gates.mjs', 'gate-shards.mjs', 'gate-cleanup.mjs'])
    put(root, `tools/${tool}`, readFileSync(join(TOOLS, tool), 'utf8'));
  put(root, 'tools/build-native.mjs', native);
  const scripts = { typecheck: `node -e "process.exit(${typecheck})"` };
  put(root, 'package.json', `${JSON.stringify({ name: 'probe', scripts })}\n`);
  put(root, '.gitignore', 'node_modules\n');
  for (const [rel, text] of Object.entries(committed)) put(root, rel, text);
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

function run(root, args = [], env = {}) {
  const r = spawnSync(process.execPath, [join(root, 'tools/prove-gates.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...ENV, ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// A pid that was alive a moment ago and is not now.
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
// A live process that exits by itself after 30 s.
function sleeper() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], {
    stdio: 'ignore',
  });
  children.push(child);
  return child.pid;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
};

// A killed run's record (dead pid unless given); returns its pid.
function record(root, fields = {}) {
  const rec = { pid: deadPid(), edits: [], pool: null, workers: [], shards: [], ...fields };
  put(root, RECORD, JSON.stringify(rec));
  return rec.pid;
}
// The cleanup's lines: every `prove-gates: ` line but the build failure.
const swept = (stdout) =>
  stdout.split('\n').filter((line) => line.startsWith('prove-gates: ') && line !== BUILD_FAILED);
const sorted = (list) => list.toSorted((a, b) => a.localeCompare(b));
const worktrees = (root) =>
  sorted(
    git(root, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => realpathSync(line.slice('worktree '.length))),
  );

// Every kind of path a case plants today (tools/prove-gates.mjs at 2c2d48b, and BMO-172's list).
const RESOLVE_DIR = 'packages/resolve/src/__gate_probe';
const STALE = [
  'packages/model/src/__gate_probe.ts',
  'packages/model/src/__gate_probe.test.ts',
  'packages/model/src/__gate_probe.test-d.ts',
  'packages/model/src/__gate_probe.json',
  'packages/model/dist/__gate_probe.js',
  'packages/model/dist/__gate_probe.d.ts',
  'packages/model/dist/__gate_probe.test-d.js',
  RESOLVE_DIR,
  'apps/vscode/src/__gate_probe.ts',
  'packages/sink/src/__gate_probe.ts',
  'apps/cli/src/__gate_probe.ts',
  'packages/extract/src/__gate_probe.ts',
  'tools/__gate_probe.test.mjs',
  'docs/outline/__gate_probe.md',
  'apps/vscode/host-tests/__gate_probe.test.ts',
  'apps/vscode/dist/host-tests/__gate_probe.test.js',
];
// Files no case declares: beside a probe, named like one, or a probe's name in an undeclared directory.
const DECOYS = [
  'packages/model/src/keep.ts',
  'packages/model/src/__gate_probe_keep.ts',
  'packages/model/dist/index.js',
  'packages/watch/src/__gate_probe.ts',
  'apps/vscode/dist/host-tests/real.test.js',
  'packages/resolve/src/contract.ts',
];
const plantStale = (root, path) =>
  put(root, path === RESOLVE_DIR ? `${path}/contract.ts` : path, 'stale\n');

describe('prove-gates cleans up a killed run’s probes before anything else', () => {
  it('removes a stale probe at every declared kind of path, each logged once before the build, and keeps every other file', () => {
    const root = checkout();
    for (const path of STALE) plantStale(root, path);
    for (const path of DECOYS) put(root, path, 'keep\n');
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(BUILD_FAILED);
    expect(sorted(swept(r.stdout))).toEqual(sorted(STALE.map(removed)));
    const lines = r.stdout.split('\n');
    const build = lines.findIndex((line) => line.startsWith('build first: '));
    const lastRemoved = lines.reduce(
      (at, line, i) => (line.startsWith('prove-gates: removed ') ? i : at),
      -1,
    );
    expect([build > -1, lastRemoved > -1, lastRemoved < build]).toEqual([true, true, true]);
    expect(STALE.filter((path) => has(root, path))).toEqual([]);
    expect(DECOYS.filter((path) => !has(root, path))).toEqual([]);
    expect(has(root, RECORD)).toBe(false);
  });

  it('unstages a probe the killed run had staged, then removes it, leaving the index as HEAD', () => {
    const root = checkout();
    put(root, 'packages/model/src/__gate_probe.ts', 'staged\n');
    git(root, 'add', 'packages/model/src/__gate_probe.ts');
    const r = run(root);
    expect(r.status).toBe(1);
    expect(swept(r.stdout)).toEqual([
      'prove-gates: unstaged and removed packages/model/src/__gate_probe.ts (probe left by a killed run)',
    ]);
    expect(has(root, 'packages/model/src/__gate_probe.ts')).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('refuses a probe that is committed, naming it, and changes nothing else either', () => {
    const root = checkout({
      committed: { 'packages/model/src/__gate_probe.ts': 'committed\n', 'knip.json': COMMITTED },
    });
    put(root, 'docs/outline/__gate_probe.md', 'stale\n');
    put(root, 'knip.json', PLANTED);
    record(root, { edits: [{ file: 'knip.json', original: ORIGINAL, planted: PLANTED }] });
    const before = read(root, RECORD);
    const r = run(root);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe(
      'prove-gates: packages/model/src/__gate_probe.ts is a probe path but is committed; a probe must never be in HEAD\n',
    );
    expect(r.stdout).toBe('');
    expect([
      read(root, 'packages/model/src/__gate_probe.ts'),
      has(root, 'docs/outline/__gate_probe.md'),
      read(root, 'knip.json'),
      read(root, RECORD),
    ]).toEqual(['committed\n', true, PLANTED, before]);
  });
});

describe('a tracked-file edit journaled by a killed run', () => {
  it('is restored to its text from before the run, not HEAD’s, when the file holds exactly what was planted', () => {
    const root = checkout({ committed: { 'knip.json': COMMITTED } });
    put(root, 'knip.json', PLANTED);
    const pid = record(root, {
      edits: [{ file: 'knip.json', original: ORIGINAL, planted: PLANTED }],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(swept(r.stdout)).toEqual([killed(pid), restored('knip.json')]);
    expect(read(root, 'knip.json')).toBe(ORIGINAL);
    expect(has(root, RECORD)).toBe(false);
  });

  it('is dropped without a word when the file already holds its text from before the run', () => {
    const root = checkout({ committed: { 'knip.json': COMMITTED } });
    put(root, 'knip.json', ORIGINAL);
    const pid = record(root, {
      edits: [{ file: 'knip.json', original: ORIGINAL, planted: PLANTED }],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(swept(r.stdout)).toEqual([killed(pid)]);
    expect(read(root, 'knip.json')).toBe(ORIGINAL);
    expect(has(root, RECORD)).toBe(false);
  });

  it('refuses, changing nothing, when the file holds anything else, or is gone', () => {
    const problems = [];
    for (const [label, text] of [
      ['changed', CHANGED],
      ['gone', null],
    ]) {
      const root = checkout({ committed: { 'knip.json': COMMITTED } });
      if (text === null) rmSync(join(root, 'knip.json'));
      else put(root, 'knip.json', text);
      put(root, 'docs/outline/__gate_probe.md', 'stale\n');
      record(root, { edits: [{ file: 'knip.json', original: ORIGINAL, planted: PLANTED }] });
      const before = read(root, RECORD);
      const r = run(root);
      if (r.status !== 2) problems.push(`${label}: exit ${r.status}`);
      if (r.stderr !== changed('knip.json'))
        problems.push(`${label}: stderr ${JSON.stringify(r.stderr)}`);
      if (r.stdout !== '') problems.push(`${label}: stdout ${JSON.stringify(r.stdout)}`);
      if (text === null ? has(root, 'knip.json') : read(root, 'knip.json') !== text)
        problems.push(`${label}: knip.json was touched`);
      if (!has(root, 'docs/outline/__gate_probe.md'))
        problems.push(`${label}: the probe was removed`);
      if (read(root, RECORD) !== before) problems.push(`${label}: the record changed`);
    }
    expect(problems).toEqual([]);
  });

  it('refuses on one mismatched file of two and touches neither, the restorable one included', () => {
    const root = checkout({ committed: { 'knip.json': COMMITTED, '.oxlintrc.json': COMMITTED } });
    put(root, 'knip.json', PLANTED);
    put(root, '.oxlintrc.json', CHANGED);
    record(root, {
      edits: [
        { file: 'knip.json', original: ORIGINAL, planted: PLANTED },
        { file: '.oxlintrc.json', original: ORIGINAL, planted: PLANTED },
      ],
    });
    const before = read(root, RECORD);
    const r = run(root);
    expect([r.status, r.stderr, r.stdout]).toEqual([2, changed('.oxlintrc.json'), '']);
    expect([read(root, 'knip.json'), read(root, '.oxlintrc.json'), read(root, RECORD)]).toEqual([
      PLANTED,
      CHANGED,
      before,
    ]);
  });
});

describe('the run record as a lock', () => {
  it('refuses while the run its record names is alive, naming the pid, and changes nothing', () => {
    const root = checkout();
    put(root, 'docs/outline/__gate_probe.md', 'stale\n');
    const pid = record(root, { pid: sleeper() });
    const before = read(root, RECORD);
    const r = run(root);
    expect([r.status, r.stderr, r.stdout]).toEqual([
      2,
      `prove-gates: pid ${pid} is running prove-gates in this checkout; wait for it\n`,
      '',
    ]);
    expect([has(root, 'docs/outline/__gate_probe.md'), read(root, RECORD)]).toEqual([true, before]);
  });

  it('refuses a record it cannot read, and changes nothing', () => {
    const root = checkout();
    put(root, 'docs/outline/__gate_probe.md', 'stale\n');
    put(root, RECORD, '{"pid": 1');
    const r = run(root);
    expect(r.status).toBe(2);
    expect(r.stderr.startsWith(`prove-gates: cannot read ${RECORD} (`)).toBe(true);
    expect(r.stderr.endsWith('); check it, then delete it\n')).toBe(true);
    expect(r.stdout).toBe('');
    expect([has(root, 'docs/outline/__gate_probe.md'), read(root, RECORD)]).toEqual([
      true,
      '{"pid": 1',
    ]);
  });

  it('keeps no record after a run ends, whether its build failed or its cases ran', () => {
    const failed = checkout();
    const ran = checkout({ typecheck: 0 });
    // The host case cannot plant in a throwaway checkout: it errors, so that run exits 1 too.
    const runs = [run(failed), run(ran, ['--only-slow', '--shard', '2/2'])];
    expect(runs.map((r) => r.status)).toEqual([1, 1]);
    expect(runs[1].stdout).toContain('build first: ');
    expect([has(failed, RECORD), has(ran, RECORD)]).toEqual([false, false]);
  });

  it('neither cleans up nor takes the record for --list or --verify-ledgers', () => {
    const root = checkout();
    put(root, 'docs/outline/__gate_probe.md', 'stale\n');
    record(root);
    const before = read(root, RECORD);
    const list = run(root, ['--list']);
    const verify = run(root, ['--verify-ledgers', join(root, 'no-ledgers')]);
    expect([list.status, verify.status]).toEqual([0, 1]);
    expect([...swept(list.stdout), ...swept(verify.stdout)]).toEqual([]);
    expect([has(root, 'docs/outline/__gate_probe.md'), read(root, RECORD)]).toEqual([true, before]);
  });
});

describe('a put-aside file', () => {
  it('is put back when only the aside exists, and left alone when both exist', () => {
    const lone = checkout();
    put(lone, `${ASIDE}.prove-gates`, 'aside\n');
    const both = checkout();
    put(both, `${ASIDE}.prove-gates`, 'aside\n');
    put(both, ASIDE, 'current\n');
    const [r1, r2] = [run(lone), run(both)];
    expect(swept(r1.stdout)).toEqual([
      `prove-gates: put back ${ASIDE} (moved aside by a killed run)`,
    ]);
    expect([read(lone, ASIDE), has(lone, `${ASIDE}.prove-gates`)]).toEqual(['aside\n', false]);
    expect(swept(r2.stdout)).toEqual([]);
    expect([read(both, ASIDE), read(both, `${ASIDE}.prove-gates`)]).toEqual([
      'current\n',
      'aside\n',
    ]);
  });
});

describe('a killed --jobs run’s worker checkouts', () => {
  it('removes exactly the worker checkouts and the pool its record names, and keeps every other worktree', () => {
    const root = checkout();
    const pool = temp('cpg-gates-');
    const other = temp('cpg-other-');
    const [w1, w2, w3] = ['w1', 'w2', 'w3'].map((w) => join(pool, w));
    const keep = join(other, 'w1');
    mkdirSync(join(pool, 'ledgers'));
    git(root, 'worktree', 'add', '--detach', '--quiet', w1, 'HEAD');
    writeFileSync(join(w1, 'package.json'), 'dirty\n');
    git(root, 'worktree', 'add', '--detach', '--quiet', w2, 'HEAD');
    // w2's directory is gone and its registration is not; w3 was recorded and never made.
    rmSync(w2, { recursive: true, force: true });
    git(root, 'worktree', 'add', '--detach', '--quiet', keep, 'HEAD');
    const pid = record(root, { pool, workers: [w1, w2, w3] });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(swept(r.stdout)).toEqual([killed(pid), worker(w1), worker(w2), pooled(pool)]);
    expect(existsSync(pool)).toBe(false);
    expect(worktrees(root)).toEqual(sorted([realpathSync(root), realpathSync(keep)]));
  });

  it('refuses while a shard of the killed run is alive, naming its pid, and changes nothing', () => {
    const root = checkout();
    const pool = temp('cpg-gates-');
    const w1 = join(pool, 'w1');
    git(root, 'worktree', 'add', '--detach', '--quiet', w1, 'HEAD');
    const shard = sleeper();
    record(root, { pool, workers: [w1], shards: [deadPid(), shard] });
    const before = read(root, RECORD);
    const r = run(root);
    expect([r.status, r.stderr, r.stdout]).toEqual([
      2,
      `prove-gates: shard pid ${shard} of a killed run is still running in ${pool}; let it finish or stop it, then run again\n`,
      '',
    ]);
    expect([existsSync(w1), worktrees(root).length, read(root, RECORD)]).toEqual([true, 2, before]);
  });

  it('refuses a record whose pool or worker is not a prove-gates worker checkout, and changes nothing', () => {
    const notPool = temp('cpg-elsewhere-');
    const pool = temp('cpg-gates-');
    const outside = join(temp('cpg-other-'), 'w1');
    const cases = [
      { pool: notPool, workers: [join(notPool, 'w1')], named: notPool },
      { pool, workers: [join(pool, 'w1'), outside], named: outside },
    ];
    const problems = [];
    for (const c of cases) {
      const root = checkout();
      for (const dir of c.workers) mkdirSync(dir, { recursive: true });
      record(root, { pool: c.pool, workers: c.workers });
      const r = run(root);
      const want = `prove-gates: the run record names ${c.named}, which is not a worker checkout of prove-gates; check it, then delete ${RECORD}\n`;
      if (r.status !== 2 || r.stderr !== want) problems.push(`${c.named}: ${r.status} ${r.stderr}`);
      for (const dir of [c.pool, ...c.workers])
        if (!existsSync(dir)) problems.push(`removed ${dir}`);
    }
    expect(problems).toEqual([]);
  });

  it('cleans the checkout before it makes any worker checkout, so no worker gets a stale probe', () => {
    const root = checkout();
    // Untracked and not ignored: a worker checkout copies it.
    put(root, 'docs/outline/__gate_probe.md', 'stale\n');
    const r = run(root, ['--only-slow'], { PROVE_GATES_JOBS: '2' });
    expect(r.status).toBe(1);
    const lines = r.stdout.split('\n');
    const at = lines.indexOf(removed('docs/outline/__gate_probe.md'));
    const firstShard = lines.findIndex((line) => line.startsWith('['));
    expect([at > -1, firstShard > at]).toEqual([true, true]);
    expect(lines.filter((line) => /^\[\d\/2\] prove-gates: removed /.test(line))).toEqual([]);
    expect([has(root, 'docs/outline/__gate_probe.md'), has(root, RECORD)]).toEqual([false, false]);
    expect(worktrees(root)).toHaveLength(1);
  });

  it('after a --jobs run is killed, refuses while its shards live, then removes its checkouts', async () => {
    // The shards hold in their build until killed (30 s at most); the runs after it do not hold.
    const native = "if (process.env.CPG_PROBE_HOLD === '1') setTimeout(() => {}, 30_000);\n";
    const root = checkout({ native });
    const parent = spawn(process.execPath, [join(root, 'tools/prove-gates.mjs'), '--only-slow'], {
      cwd: root,
      env: { ...ENV, PROVE_GATES_JOBS: '2', CPG_PROBE_HOLD: '1' },
      stdio: 'ignore',
    });
    children.push(parent);
    const parentExit = new Promise((resolve) => {
      parent.once('exit', resolve);
    });
    const deadline = Date.now() + 40_000;
    let held = null;
    while (!held && Date.now() < deadline) {
      try {
        const rec = JSON.parse(read(root, RECORD));
        if (rec.shards?.length === 2) held = rec;
      } catch {
        // not written yet, or between writes
      }
      if (!held) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(held).not.toBeNull();
    pids.push(...held.shards);
    expect([held.pid, held.workers.length, held.shards.every(alive)]).toEqual([
      parent.pid,
      2,
      true,
    ]);
    parent.kill('SIGKILL');
    await parentExit;

    const refused = run(root);
    expect(refused.status).toBe(2);
    expect(
      held.shards.some((pid) =>
        refused.stderr.startsWith(
          `prove-gates: shard pid ${pid} of a killed run is still running in ${held.pool};`,
        ),
      ),
    ).toBe(true);

    for (const pid of held.shards) kill(pid);
    while (held.shards.some(alive) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    const r = run(root);
    expect(r.status).toBe(1);
    expect(swept(r.stdout)).toEqual([
      killed(parent.pid),
      ...held.workers.map(worker),
      pooled(held.pool),
    ]);
    expect(existsSync(held.pool)).toBe(false);
    expect(worktrees(root)).toEqual([realpathSync(root)]);
  }, 60_000);
});

// Adds `entry` as the first case of the copy.
function inject(root, entry) {
  const file = join(root, 'tools/prove-gates.mjs');
  const text = readFileSync(file, 'utf8');
  if (text.split('const CASES = [').length !== 2) throw new Error('no single `const CASES = [`');
  writeFileSync(
    file,
    text.replace('const CASES = [', () => `const CASES = [\n${entry}`),
  );
}

describe('probe declarations and the case teardown', () => {
  it('refuses a probe declaration not named __gate_probe*, naming the case, before anything else', () => {
    const root = checkout();
    inject(
      root,
      "  { name: 'a probe that is a real file', probes: ['packages/model/src/*'], command: ['true'], plant() {} },",
    );
    put(root, 'packages/model/src/keep.ts', 'keep\n');
    const runs = [run(root), run(root, ['--list'])];
    const want =
      'prove-gates: case "a probe that is a real file" declares probe packages/model/src/*, which is not named __gate_probe*\n';
    expect(runs.map((r) => [r.status, r.stderr, r.stdout])).toEqual([
      [2, want, ''],
      [2, want, ''],
    ]);
    expect(has(root, 'packages/model/src/keep.ts')).toBe(true);
  });

  it('after each case, restores its planted edits, then removes its probes, then runs its cleanup', () => {
    const root = checkout({ typecheck: 0, committed: { 'knip.json': COMMITTED } });
    put(root, 'knip.json', ORIGINAL);
    mkdirSync(join(root, 'packages/model/src'), { recursive: true });
    inject(
      root,
      [
        "  { slow: true, name: 'teardown probe', probes: ['packages/model/src/__gate_probe.ts'],",
        "    expectOutput: /never printed/, command: ['node', '-e', 'process.exit(1)'],",
        "    plant() { writeFileSync(at('packages/model/src/__gate_probe.ts'), 'x\\n'); plantEdit(ROOT, 'knip.json', '{}\\n'); },",
        "    cleanup() { writeFileSync(at('seen.json'), JSON.stringify({ knip: readFileSync(at('knip.json'), 'utf8'), probe: existsSync(at('packages/model/src/__gate_probe.ts')) })); } },",
      ].join('\n'),
    );
    // The two real slow cases outweigh it, so shard 3 of 3 runs it alone.
    const listed = run(root, ['--only-slow', '--shard', '3/3', '--list']);
    expect(listed.stdout).toBe('teardown probe\n');
    const r = run(root, ['--only-slow', '--shard', '3/3']);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^FAIL .*teardown probe/m);
    expect(JSON.parse(read(root, 'seen.json'))).toEqual({ knip: ORIGINAL, probe: false });
    expect([read(root, 'knip.json'), has(root, 'packages/model/src/__gate_probe.ts')]).toEqual([
      ORIGINAL,
      false,
    ]);
    expect(has(root, RECORD)).toBe(false);
  });
});
