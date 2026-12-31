// Loop 7 (owner): a pull request runs only `check`, on ubuntu (macOS commented out, owner 2026-12-01). The `gates` and
// `vscode-host` jobs stay in ci.yml and run when CI is dispatched by hand with `full`, and the weekly
// Mutation workflow runs every prove-gates case, so each gate is still seen to fail somewhere.
// Since sprint 75 (controller decision 183a) a `falkordb` job runs beside `check` on every event: the
// FalkorDB integration suites, on a cpg-test instance it starts on the runner.
// Since BMO-166 (sprint CI1, controller decision 331) both `gates` jobs are a matrix of 8 shards, each
// in its own checkout, and a `gates-coverage` job proves from the shards' ledgers that every case ran
// exactly once and passed.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = (name) => parse(readFileSync(join(REPO, '.github/workflows', name), 'utf8'));
const ci = workflow('ci.yml');
const mutation = workflow('mutation.yml');
const BY_HAND = "${{ github.event_name == 'workflow_dispatch' && inputs.full }}";
const SHARDS = [1, 2, 3, 4, 5, 6, 7, 8];
const SHARD_RUN =
  'bun run check:gates --shard ${{ matrix.shard }}/8 --ledger gates-ledger/${{ matrix.shard }}.json';
const VERIFY_RUN = 'node tools/prove-gates.mjs --verify-ledgers gates-ledger';
const runs = (job) => job.steps.map((step) => step.run).filter(Boolean);
/** Loop 15 decision 704: what every job that runs check:coords does first, as a step with its own name. */
const FETCH_RUN = 'bun run fetch:archive';
const checksCoords = (run) => run === 'bun run check' || run?.startsWith('bun run check:gates');
/** Loop 15 decision 677: the steps that install ty for the vitest suites; their version is held below. */
const TY_RUNS = [
  expect.stringMatching(/^uv tool install ty==/),
  'echo "CPG_TY=$(uv tool dir --bin)/ty" >> "$GITHUB_ENV"',
];

// BMO-171 (controller decisions 333c and 333b): mutation.yml's `alert` job. Its one step runs here as
// the runner runs it (`shell: bash`), against a stand-in `gh` that records each call (its arguments,
// NUL-separated, one file per call) and answers `issue list` with GH_OPEN, the open issue's number.
const ALERT_TITLE = 'Weekly Mutation workflow is red';
const ALERT_RUN_URL = 'https://github.com/o/r/actions/runs/42';
const FAKE_GH = [
  '#!/bin/sh',
  'n=$(ls "$GH_CALLS" | wc -l | tr -d " ")',
  'for a in "$@"; do printf "%s\\0" "$a"; done > "$GH_CALLS/$n"',
  'if [ "$1 $2" = "issue list" ]; then',
  '  if [ -n "$GH_LIST_FAILS" ]; then echo "HTTP 403" >&2; exit 1; fi',
  '  printf "%s\\n" "$GH_OPEN"',
  'fi',
  '',
].join('\n');

function runAlert({
  dryRun,
  mutation: m = 'success',
  gates = 'success',
  coverage = 'success',
  open = '',
  listFails = '',
}) {
  // Read here, not at the top: until the job exists, only the alert cases fail.
  const step = mutation.jobs.alert?.steps?.find((s) => s.run);
  if (!step) throw new Error('mutation.yml has no alert step');
  const dir = mkdtempSync(join(tmpdir(), 'cpg-alert-'));
  try {
    const bin = join(dir, 'bin');
    const calls = join(dir, 'calls');
    mkdirSync(bin);
    mkdirSync(calls);
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GH_CALLS: calls,
        GH_OPEN: open,
        GH_LIST_FAILS: listFails,
        DRY_RUN: dryRun,
        RUN_URL: ALERT_RUN_URL,
        EVENT: 'schedule',
        REF: 'master',
        SHA: '5d'.repeat(20),
        MUTATION: m,
        GATES: gates,
        COVERAGE: coverage,
      },
    });
    const files = readdirSync(calls).toSorted((a, b) => Number(a) - Number(b));
    const made = files.map((f) => readFileSync(join(calls, f), 'utf8').split('\0').slice(0, -1));
    return {
      status: r.status,
      out: r.stdout,
      calls: made,
      verbs: made.map((c) => c.slice(0, 2).join(' ')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// BMO-154 (controller decision 172c): a job that builds @cpg/parse's Rust napi addon, through
// `bun run check` (turbo's //#build:native) or `bun run build:native`, first installs rustc 1.100.1
// with dtolnay/rust-toolchain pinned by commit (it has no 1.100.1 ref) and caches cargo with
// Swatinem/rust-cache pinned by version, for the crate in packages/parse/native.
function rustProblems(job, command) {
  const at = (pred) => job.steps.findIndex(pred);
  const toolchain = at((step) => /^dtolnay\/rust-toolchain@[0-9a-f]{40}$/.test(step.uses ?? ''));
  const cache = at((step) => /^Swatinem\/rust-cache@v\d+\.\d+\.\d+$/.test(step.uses ?? ''));
  const run = at((step) => step.run === command);
  const checkout = at((step) => step.uses?.startsWith('actions/checkout@'));
  const problems = [];
  if (toolchain < 0) problems.push('no dtolnay/rust-toolchain pinned by commit');
  else if (job.steps[toolchain].with?.toolchain !== '1.100.1')
    problems.push('rustc is not 1.100.1');
  if (cache < 0) problems.push('no Swatinem/rust-cache pinned by version');
  else if (job.steps[cache].with?.workspaces !== 'packages/parse/native')
    problems.push('the cargo cache is not for packages/parse/native');
  if (run < 0) problems.push(`no step runs ${command}`);
  if (!(toolchain < cache && cache < run)) problems.push(`not toolchain, cache, then ${command}`);
  // rust-cache keys on packages/parse/native/Cargo.lock, so the checkout comes first.
  if (!(checkout >= 0 && checkout < cache)) problems.push('the cargo cache before the checkout');
  return problems;
}

// BMO-166: a workflow's gates are 8 shards (fail-fast off: a red shard must not cancel the others,
// each proves its own cases), each on a full-history checkout (check:coords), each uploading its
// ledger whether or not its cases passed; then gates-coverage downloads every ledger and verifies them
// with the selection the shards ran (`env`). Nothing lets either job pass without running.
function shardProblems(wf, env) {
  const problems = [];
  const { gates, 'gates-coverage': coverage } = wf.jobs;
  if (!gates || !coverage) return ['no gates or no gates-coverage job'];
  if (
    JSON.stringify(gates.strategy) !==
    JSON.stringify({ 'fail-fast': false, matrix: { shard: SHARDS } })
  )
    problems.push(`gates strategy is ${JSON.stringify(gates.strategy)}`);
  // A hung shard fails within the hour instead of holding a runner for the default six hours.
  const minutes = gates['timeout-minutes'];
  if (!(minutes > 0 && minutes <= 45)) problems.push(`gates timeout-minutes is ${minutes}`);
  const checkout = gates.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  if (checkout?.with?.['fetch-depth'] !== 0) problems.push('gates checkout is not full history');
  const at = gates.steps.findIndex((step) => step.run === SHARD_RUN);
  if (at < 0) problems.push(`no gates step runs ${SHARD_RUN}`);
  else if (JSON.stringify(gates.steps[at].env) !== JSON.stringify(env))
    problems.push(`the shard step's env is ${JSON.stringify(gates.steps[at].env)}`);
  const upload = gates.steps[at + 1];
  if (!upload?.uses?.startsWith('actions/upload-artifact@'))
    problems.push('no upload after the shard');
  else {
    if (upload.if !== '${{ !cancelled() }}') problems.push(`the upload runs if ${upload.if}`);
    const want = {
      name: 'gates-ledger-${{ matrix.shard }}',
      path: 'gates-ledger/',
      'if-no-files-found': 'error',
    };
    if (JSON.stringify(upload.with) !== JSON.stringify(want))
      problems.push(`the upload is ${JSON.stringify(upload.with)}`);
  }
  if (JSON.stringify(coverage.needs) !== JSON.stringify('gates'))
    problems.push('coverage needs not gates');
  if (coverage['runs-on'] !== 'ubuntu-latest') problems.push('coverage runs-on');
  const kinds = coverage.steps.map((step) => step.uses?.replace(/@.*/, '') ?? step.run);
  const steps = ['actions/checkout', 'actions/setup-node', 'actions/download-artifact', VERIFY_RUN];
  if (JSON.stringify(kinds) !== JSON.stringify(steps))
    problems.push(`coverage steps are ${kinds.join(', ')}`);
  else {
    if (
      JSON.stringify(coverage.steps[1].with) !==
      JSON.stringify({ 'node-version-file': '.node-version' })
    )
      problems.push('coverage node is not .node-version');
    const want = { pattern: 'gates-ledger-*', path: 'gates-ledger', 'merge-multiple': true };
    if (JSON.stringify(coverage.steps[2].with) !== JSON.stringify(want))
      problems.push(`the download is ${JSON.stringify(coverage.steps[2].with)}`);
    if (JSON.stringify(coverage.steps[3].env) !== JSON.stringify(env))
      problems.push(`the verify step's env is ${JSON.stringify(coverage.steps[3].env)}`);
  }
  for (const [id, job] of [
    ['gates', gates],
    ['gates-coverage', coverage],
  ])
    if ([job, ...job.steps].some((x) => x['continue-on-error'] !== undefined))
      problems.push(`${id} has continue-on-error`);
  return problems;
}

describe('the archive commits on no branch (loop 15 decision 704)', () => {
  const jobs = [ci, mutation].flatMap((wf) => Object.values(wf.jobs));

  it('are fetched by name before the check, in every job that runs it, and a failure is not passed over', () => {
    const checking = jobs.filter((job) => runs(job).some(checksCoords));
    expect(checking).toHaveLength(3);
    for (const { steps } of checking) {
      const at = steps.findIndex((step) => step.run === FETCH_RUN);
      expect(steps[at]).toEqual({ name: 'Fetch the archive commits', run: FETCH_RUN });
      expect(at).toBeLessThan(steps.findIndex((step) => checksCoords(step.run)));
    }
  });

  it('are listed in 10-lessons.yaml alone', () => {
    const { archive_commits: rows } = parse(
      readFileSync(join(REPO, 'docs/outline/10-lessons.yaml'), 'utf8'),
    );
    const ids = rows.filter((row) => row.from !== undefined).map((row) => row.commit.slice(0, 7));
    expect(ids).toHaveLength(3);
    for (const file of [
      '.github/workflows/ci.yml',
      '.github/workflows/mutation.yml',
      'package.json',
      'tools/check-archive-coords.mjs',
    ]) {
      const text = readFileSync(join(REPO, file), 'utf8');
      expect(ids.filter((id) => text.includes(id))).toEqual([]);
    }
  });
});

describe('ci.yml', () => {
  it('runs check and falkordb on every event, and gates and vscode-host, as before, only by hand with full', () => {
    const conditions = Object.fromEntries(Object.entries(ci.jobs).map(([id, job]) => [id, job.if]));
    // Strict: toEqual would ignore a falkordb key that is absent rather than undefined.
    // gates-coverage (BMO-166) runs by hand with full as gates does, and also when a shard failed,
    // was cancelled or timed out: only a cancelled workflow skips it.
    expect(conditions).toStrictEqual({
      check: undefined,
      falkordb: undefined,
      gates: BY_HAND,
      'gates-coverage':
        "${{ !cancelled() && github.event_name == 'workflow_dispatch' && inputs.full }}",
      'vscode-host': BY_HAND,
    });
    expect(ci.on.workflow_dispatch.inputs.full).toMatchObject({ type: 'boolean', default: false });
    expect(Object.keys(ci.on)).toEqual(expect.arrayContaining(['push', 'pull_request']));
    // The jobs are unchanged from before loop 7, except check's macOS leg, commented out on the
    // owner's instruction (2026-12-01: hosted macOS runners were not acquired).
    expect(ci.jobs.check.strategy.matrix.os).toEqual(['ubuntu-latest']);
    expect(runs(ci.jobs.check)).toContain('bun run check');
    const gates = ci.jobs.gates.steps.find((step) => step.run === SHARD_RUN);
    expect(gates?.env).toEqual({ PROVE_GATES_SKIP_SLOW: '1' });
    expect(ci.jobs['vscode-host'].strategy.matrix.pin).toEqual(['current', 'oldest']);
    expect(runs(ci.jobs['vscode-host'])).toContain(
      'xvfb-run -a bun run test:vscode-host --label ${{ matrix.pin }}',
    );
  });

  it('installs a pinned Rust toolchain and the cargo cache before check and check:gates (BMO-154)', () => {
    expect(rustProblems(ci.jobs.check, 'bun run check')).toEqual([]);
    expect(rustProblems(ci.jobs.gates, SHARD_RUN)).toEqual([]);
  });

  it('runs the fast gates in 8 shards and proves every case ran exactly once (BMO-166)', () => {
    expect(shardProblems(ci, { PROVE_GATES_SKIP_SLOW: '1' })).toEqual([]);
  });

  // BMO-166: a dispatched full run and a push run on the same branch are in different groups, so a
  // full run never replaces a pending push run (it did on master: 47721426788, 47715313010). A pull
  // request still cancels its own older run.
  it('keeps a dispatched run and a push run in different concurrency groups (BMO-166)', () => {
    expect(ci.concurrency).toEqual({
      group: 'ci-${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}',
      'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
    });
  });

  // U5 S5 (BMO-73, controller decision 183a): the FalkorDB integration suites run against cpg-test,
  // which the job starts as a laptop does, with `bun run db:test:up` (the pinned compose file, then
  // the provenance handshake that writes the record the harness checks), not as a service container.
  // CPG_TEST_FALKORDB_REQUIRED=1 makes the harness throw where it would answer "down", so a missing
  // instance fails the job instead of skipping its suites.
  // Sprint 83 (controller decision 200c): then cpg-dev, as `bun run db:dev:up` starts it on a laptop,
  // and the CLI's suite on it, required as the store's are: CPG_DEV_FALKORDB_REQUIRED=1 makes a
  // missing or foreign cpg-dev fail apps/cli/src/falkor-dev.test.ts instead of skipping it.
  it('runs the FalkorDB integration suites on cpg-test, then the CLI suite on cpg-dev, each required (BMO-73, BMO-67)', () => {
    const job = ci.jobs.falkordb;
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.services).toBeUndefined();
    expect(runs(job)).toEqual([
      'bun install --frozen-lockfile',
      'bun run db:test:up',
      'bun run test:falkordb',
      'bun run db:dev:up',
      'bun run test:falkordb:cli',
    ]);
    const suites = job.steps.find((step) => step.run === 'bun run test:falkordb');
    const cli = job.steps.find((step) => step.run === 'bun run test:falkordb:cli');
    expect([job.env, suites.env, cli.env]).toEqual([
      undefined,
      { CPG_TEST_FALKORDB_REQUIRED: '1' },
      { CPG_DEV_FALKORDB_REQUIRED: '1' },
    ]);
    const at = (prefix) => job.steps.findIndex((step) => step.uses?.startsWith(prefix));
    const install = job.steps.findIndex((step) => step.run === 'bun install --frozen-lockfile');
    expect([at('actions/checkout@'), at('actions/setup-node@'), at('oven-sh/setup-bun@')]).toEqual([
      0, 1, 2,
    ]);
    expect(install).toBe(3);
    expect(job.steps[1].with).toEqual({ 'node-version-file': '.node-version' });
    expect(job.steps[2].with).toEqual({ 'bun-version-file': 'package.json' });
    // Round two (review): nothing lets the job pass without its suites. No `needs` (gates is
    // by hand only, so a job waiting on it would be skipped), no continue-on-error, no step `if:`.
    expect([job.needs, job['continue-on-error']]).toStrictEqual([undefined, undefined]);
    const guarded = job.steps.filter((s) => s.if !== undefined || 'continue-on-error' in s);
    expect(guarded).toEqual([]);
    // A hung instance cannot hold a runner for the default six hours.
    expect(job['timeout-minutes']).toBeGreaterThan(0);
    expect(job['timeout-minutes']).toBeLessThanOrEqual(15);
    // Nothing in the job names the owner's port.
    expect(JSON.stringify(job)).not.toContain('6379');
  });

  it('starts the pinned harness image through the tool only (6381 in CI), and builds the store before the suites', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    expect(pkg.scripts['db:test:up']).toBe('node tools/falkordb-instance.mjs up test');
    // vitest resolves @cpg/* through each package's dist, so the store and its references build
    // first; the filter selects every *.integration.test.ts, and no other test file. One file at a
    // time (round two, review): the ceiling suite's samples share cpg-test with no other suite.
    // Sprint 81 (decision 198c): verify's suite runs on cpg-test through the engine, which parses
    // python on the native addon, so the addon and the engine (and its references) build too.
    expect(pkg.scripts['test:falkordb']).toBe(
      'node tools/build-native.mjs --if-missing && tsc -b packages/store packages/engine && ' +
        'vitest run --no-file-parallelism .integration.test.ts',
    );
    const text = readFileSync(join(REPO, 'docker/falkordb.yml'), 'utf8');
    const compose = parse(text);
    const { falkordb } = compose.services;
    expect(falkordb.image).toBe('falkordb/falkordb:v4.20.4');
    // Sprint 89h (owner decision 268): the file names no port, project or container of its own.
    // Three variables that only tools/falkordb-instance.mjs sets, after checking
    // CPG_TEST_FALKORDB_PORT, are each REQUIRED, so compose itself refuses the file run by hand
    // with any CPG_TEST_FALKORDB_PORT. The tool's default, the variable unset as in this job,
    // publishes 127.0.0.1:6381 as cpg-test (tools/falkordb-instance.test.mjs). FalkorDB's own port
    // (6379 inside the container) and the Browser are published on loopback only.
    expect(compose.name).toMatch(/^\$\{CPG_TEST_COMPOSE_PROJECT:\?[^}]+\}$/);
    expect(falkordb.container_name).toMatch(/^\$\{CPG_TEST_COMPOSE_PROJECT:\?[^}]+\}-falkordb$/);
    expect(falkordb.ports).toHaveLength(2);
    expect(falkordb.ports[0]).toMatch(/^127\.0\.0\.1:\$\{CPG_TEST_COMPOSE_PORT:\?[^}]+\}:6379$/);
    expect(falkordb.ports[1]).toMatch(/^127\.0\.0\.1:\$\{CPG_TEST_COMPOSE_UI_PORT:\?[^}]+\}:3000$/);
    // Every variable the file reads outside its comments, in any form ($X, ${X}, ${X-d}, ${X:-d},
    // ${X?e}, ${X:?e}; `$$` is a literal dollar), and how: the three required (`:?`, no default),
    // FalkorDB's tuning with defaults. CPG_TEST_FALKORDB_PORT is not among them (round two, both
    // reviews: the first draft saw only the `:?` and `:-` forms).
    const code = text
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    const reads = new Set(
      [...code.replaceAll('$$', '').matchAll(/\$(?:\{(\w+)([^}]*)\}|(\w+))/g)].map((m) =>
        m[3] === undefined ? `${m[1]}${/^:?[?-]?/.exec(m[2])[0]}` : m[3],
      ),
    );
    expect([...reads].toSorted((a, b) => (a < b ? -1 : 1))).toEqual([
      'CPG_TEST_COMPOSE_PORT:?',
      'CPG_TEST_COMPOSE_PROJECT:?',
      'CPG_TEST_COMPOSE_UI_PORT:?',
      'FALKORDB_ARGS:-',
      'REDIS_ARGS:-',
    ]);
    // CI stays on the default port: nothing in the workflow sets the harness port.
    expect(JSON.stringify(ci)).not.toContain('CPG_TEST_FALKORDB_PORT');
  });

  it('starts the pinned cpg-dev image on 127.0.0.1:6382, and builds what the CLI suite runs (sprint 83)', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    expect(pkg.scripts['db:dev:up']).toBe('node tools/falkordb-instance.mjs up dev');
    // run() with the real createEngine: vitest resolves @cpg/engine (and its references) through
    // dist, and the engine parses python on the native addon. The one file, and no other.
    expect(pkg.scripts['test:falkordb:cli']).toBe(
      'node tools/build-native.mjs --if-missing && tsc -b packages/engine && ' +
        'vitest run apps/cli/src/falkor-dev.test.ts',
    );
    const dev = parse(readFileSync(join(REPO, 'docker/falkordb.dev.yml'), 'utf8')).services
      .falkordb;
    expect(dev.image).toBe('falkordb/falkordb:v4.20.4');
    expect(dev.ports.filter((port) => port.endsWith(':6379'))).toEqual(['127.0.0.1:6382:6379']);
    expect(dev.ports.every((port) => port.startsWith('127.0.0.1:'))).toBe(true);
  });

  // BMO-154 unit 2 (decision 180c): test:vscode-host runs `bun run compile`, which builds the addon
  // when native/dist has none and copies it into the extension's install.
  it('installs the pinned Rust toolchain and the cargo cache before test:falkordb (sprint 81)', () => {
    expect(rustProblems(ci.jobs.falkordb, 'bun run test:falkordb')).toEqual([]);
  });

  it('installs the pinned Rust toolchain and the cargo cache before test:vscode-host (BMO-154 unit 2)', () => {
    expect(
      rustProblems(
        ci.jobs['vscode-host'],
        'xvfb-run -a bun run test:vscode-host --label ${{ matrix.pin }}',
      ),
    ).toEqual([]);
  });
});

describe('mutation.yml', () => {
  it('builds the native addon, with the pinned toolchain, before Stryker and before check:gates', () => {
    const stryker = mutation.jobs.mutation;
    expect(rustProblems(stryker, 'bun run build:native')).toEqual([]);
    // BMO-171: `typecheck` (tsc -b) before Stryker. Its typescript checker emits each referenced
    // project's .d.ts only into memory but resolves @cpg/* on disk, so without dist every package
    // import is TS2307 and Stryker stops before the first mutant (every run until 2026-12-07).
    expect(runs(stryker)).toEqual([
      'bun install --frozen-lockfile',
      ...TY_RUNS,
      'bun run build:native',
      'bun run typecheck',
      'bun run test:mutation',
    ]);
    expect(rustProblems(mutation.jobs.gates, SHARD_RUN)).toEqual([]);
  });

  it('runs every prove-gates case weekly, over the full history, whatever Stryker does', () => {
    expect(mutation.on.schedule).toHaveLength(1);
    const [id, ...others] = Object.keys(mutation.jobs).filter((key) =>
      runs(mutation.jobs[key]).some((run) => run.startsWith('bun run check:gates')),
    );
    expect(others).toEqual([]);
    const job = mutation.jobs[id];
    // Nothing before it but the installs, so a red Stryker run (stop-list 78) cannot skip it.
    expect(job.needs).toBeUndefined();
    expect(runs(job)).toEqual(['bun install --frozen-lockfile', FETCH_RUN, ...TY_RUNS, SHARD_RUN]);
    const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({ 'fetch-depth': 0 });
    // BMO-166: 8 shards and the ledger proof, with no selection env (every case, slow ones too); the
    // proof runs whatever the shards did, unless the workflow itself was cancelled.
    expect(id).toBe('gates');
    expect(shardProblems(mutation, undefined)).toEqual([]);
    expect(mutation.jobs['gates-coverage'].if).toBe('${{ !cancelled() }}');
    // No PROVE_GATES_SKIP_SLOW at any level: the slow cases run too.
    const coverage = mutation.jobs['gates-coverage'];
    const envs = [
      mutation.env,
      job.env,
      coverage.env,
      ...[...job.steps, ...coverage.steps].map((step) => step.env),
    ];
    expect(envs).not.toContainEqual(
      expect.objectContaining({ PROVE_GATES_SKIP_SLOW: expect.anything() }),
    );
  });
});

// BMO-171 (controller decision 333c): a red weekly run must reach someone. Only a scheduled run
// posts (the repository is public); a dispatch with `alert: dry-run` runs the same step, reads the
// open issues with the same token, and prints the gh command it would run.
describe('mutation.yml alert (BMO-171)', () => {
  it('runs after every other job on a schedule or a dry-run dispatch, may write issues only, uses no secret', () => {
    const job = mutation.jobs.alert;
    const others = Object.keys(mutation.jobs).filter((id) => id !== 'alert');
    // Every other job, so a job added later is watched too; always(), so a failed, timed-out or
    // cancelled job still reaches the step.
    expect(job.needs.toSorted()).toEqual(others.toSorted());
    expect(job.if).toBe(
      "${{ always() && (github.event_name == 'schedule' || inputs.alert == 'dry-run') }}",
    );
    expect(mutation.on.workflow_dispatch.inputs).toEqual({
      alert: {
        description: expect.any(String),
        type: 'choice',
        options: ['off', 'dry-run'],
        default: 'off',
      },
    });
    expect(mutation.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toEqual({ issues: 'write' });
    expect(others.filter((id) => mutation.jobs[id].permissions)).toEqual([]);
    expect(job['timeout-minutes']).toBe(5);
    expect(readFileSync(join(REPO, '.github/workflows/mutation.yml'), 'utf8')).not.toMatch(
      /secrets\./,
    );
    expect(job.steps).toHaveLength(1);
    const [step] = job.steps;
    expect(step.shell).toBe('bash');
    // Live only when the event is a schedule; any other value of DRY_RUN is a dry run.
    expect(step.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      GH_REPO: '${{ github.repository }}',
      DRY_RUN: "${{ github.event_name != 'schedule' }}",
      RUN_URL:
        '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}',
      EVENT: '${{ github.event_name }}',
      REF: '${{ github.ref_name }}',
      SHA: '${{ github.sha }}',
      MUTATION: '${{ needs.mutation.result }}',
      GATES: '${{ needs.gates.result }}',
      COVERAGE: '${{ needs.gates-coverage.result }}',
    });
    // Expressions reach the script only through env: nothing is spliced into the shell text.
    expect(step.run).not.toContain('${{');
  });

  it('a scheduled red run opens the one issue, or comments on it when it is already open', () => {
    const opened = runAlert({ dryRun: 'false', mutation: 'failure' });
    expect(opened.status).toBe(0);
    expect(opened.verbs).toEqual(['issue list', 'issue create']);
    const [, , ...create] = opened.calls[1];
    expect(create.slice(0, 3)).toEqual(['--title', ALERT_TITLE, '--body']);
    expect(create[3]).toContain(ALERT_RUN_URL);
    expect(create[3]).toContain('mutation failure, gates success, gates-coverage success');
    expect(create).toHaveLength(4);
    // A timed-out job is red whichever result GitHub gives it (cancelled here).
    const commented = runAlert({ dryRun: 'false', gates: 'cancelled', open: '7' });
    expect(commented.status).toBe(0);
    expect(commented.verbs).toEqual(['issue list', 'issue comment']);
    expect(commented.calls[1].slice(2, 4)).toEqual(['7', '--body']);
    expect(commented.calls[1][4]).toContain(
      'mutation success, gates cancelled, gates-coverage success',
    );
    expect(commented.calls[1]).toHaveLength(5);
    const coverage = runAlert({ dryRun: 'false', coverage: 'failure' });
    expect(coverage.verbs).toEqual(['issue list', 'issue create']);
  });

  it('a green run posts nothing', () => {
    const green = runAlert({ dryRun: 'false', open: '7' });
    expect(green.status).toBe(0);
    expect(green.verbs).toEqual(['issue list']);
    expect(green.out).toContain('nothing to post');
  });

  it('a dry run reads the issues, prints the exact command it would run, and posts nothing', () => {
    const red = runAlert({ dryRun: 'true', mutation: 'failure' });
    expect(red.status).toBe(0);
    expect(red.verbs).toEqual(['issue list']);
    // bash's printf %q: the command as a shell would take it, title and body included.
    expect(red.out).toContain(
      'gh issue create --title Weekly\\ Mutation\\ workflow\\ is\\ red --body ',
    );
    // Then the body as it would be posted, for a reader (%q's escaping varies with bash's version).
    expect(red.out).toMatch(
      /\nBody:\n.*mutation failure, gates success, gates-coverage success.*actions\/runs\/42/,
    );
    const green = runAlert({ dryRun: 'true', open: '7' });
    expect(green.status).toBe(0);
    expect(green.verbs).toEqual(['issue list']);
    expect(green.out).toContain('nothing to post');
    expect(green.out).toContain('gh issue comment 7 --body ');
    // Anything but the literal false is a dry run.
    expect(runAlert({ dryRun: '', mutation: 'failure' }).verbs).toEqual(['issue list']);
  });

  it('fails, live or dry, when the token cannot read the issues', () => {
    for (const dryRun of ['false', 'true']) {
      const denied = runAlert({ dryRun, mutation: 'failure', listFails: '1' });
      expect(denied.status).not.toBe(0);
      expect(denied.verbs).toEqual(['issue list']);
    }
  });
});

describe('resolver-harness.yml (U6c.3c, controller decision 151e)', () => {
  it('runs the harness on the golden fixtures nightly and by hand, never on push or PR', () => {
    // Read here, not at the top: until the file exists, only this case fails.
    const nightly = workflow('resolver-harness.yml');
    expect(Object.keys(nightly.on).toSorted()).toEqual(['schedule', 'workflow_dispatch']);
    expect(nightly.on.schedule).toHaveLength(1);
    // Every day: minute and hour set, any day of the month, month and weekday.
    expect(nightly.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \*$/);
    const ids = Object.keys(nightly.jobs);
    expect(ids).toHaveLength(1);
    const job = nightly.jobs[ids[0]];
    // basedpyright==1.40.2 from uv (decision 141): no dependency of cpg, an outside judge (loop 15 decision
    // 729), so the one case that asks it for loners runs here too; the harness with no argument, so every golden corpus under fixtures/resolver.
    expect(runs(job)).toEqual([
      'bun install --frozen-lockfile',
      'uv tool install basedpyright==1.40.2',
      'echo "CPG_BASEDPYRIGHT=$(uv tool dir --bin)/basedpyright-langserver" >> "$GITHUB_ENV"',
      'bun run vitest run tools/loner-oracle-python.test.mjs',
      'bun run harness:resolve',
    ]);
    const at = (pred) => job.steps.findIndex(pred);
    // Sprint 14X: the engine parses with the Rust addon, which no checkout holds. The toolchain is ci.yml's.
    const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    expect(scripts['harness:resolve']).toContain('node tools/build-native.mjs --if-missing && ');
    const RUST = 'dtolnay/rust-toolchain@';
    const rust = job.steps[at((step) => step.uses?.startsWith(RUST))];
    expect(rust).toBeDefined();
    expect(rust).toEqual(
      workflow('ci.yml').jobs.check.steps.find((step) => step.uses?.startsWith(RUST)),
    );
    expect(at((step) => step === rust)).toBeLessThan(
      at((step) => step.run === 'bun run harness:resolve'),
    );
    expect(at((step) => step.uses?.startsWith('astral-sh/setup-uv@'))).toBeGreaterThan(-1);
    expect(at((step) => step.uses?.startsWith('astral-sh/setup-uv@'))).toBeLessThan(
      at((step) => step.run === 'uv tool install basedpyright==1.40.2'),
    );
    // Exit 1 (a disagreement or a golden problem) or 2 (it could not measure) is a red job.
    expect([job, ...job.steps].map((x) => x['continue-on-error'])).toEqual(
      [job, ...job.steps].map(() => undefined),
    );
    // The reports are uploaded after the harness, red or green.
    const upload = at((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload).toBeGreaterThan(at((step) => step.run === 'bun run harness:resolve'));
    expect(job.steps[upload].if).toBe('${{ !cancelled() }}');
    expect(job.steps[upload].with).toMatchObject({ path: 'test/harness/resolver/out/' });
  });
});

describe('ty in CI (loop 15 decision 677, sprint 15A)', () => {
  const version = /TY_VERSION = '([^']+)'/.exec(
    readFileSync(join(REPO, 'packages/resolve/src/ty.ts'), 'utf8'),
  )?.[1];
  const INSTALL = `uv tool install ty==${version}`;
  const EXPORT = 'echo "CPG_TY=$(uv tool dir --bin)/ty" >> "$GITHUB_ENV"';
  /** The commands that run the vitest suites. */
  const TESTS = ['bun run check', 'bun run test:mutation', SHARD_RUN];
  const jobs = Object.entries({ ci, mutation }).flatMap(([file, { jobs: all }]) =>
    Object.entries(all).map(([id, job]) => [`${file}.yml ${id}`, job]),
  );
  const testing = jobs.filter(([, job]) => runs(job).some((run) => TESTS.includes(run)));

  it('every job that runs the suites installs the tested version first and says where it is', () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(testing.map(([name]) => name)).toEqual([
      'ci.yml check',
      'ci.yml gates',
      'mutation.yml mutation',
      'mutation.yml gates',
    ]);
    for (const [name, job] of testing) {
      const at = (pred) => job.steps.findIndex(pred);
      const order = [
        at((step) => step.uses?.startsWith('astral-sh/setup-uv@')),
        at((step) => step.run === INSTALL),
        at((step) => step.run === EXPORT),
        at((step) => TESTS.includes(step.run)),
      ];
      expect([name, order.includes(-1)]).toEqual([name, false]);
      expect([name, order]).toEqual([name, order.toSorted((a, b) => a - b)]);
    }
  });

  // Sprint 15D: no other step, and no script a developer runs, lets a test reach the internet.
  it('one step of one job makes the real download: on Linux, after the packages are built', () => {
    const real = jobs.flatMap(([name, job]) =>
      job.steps.filter((step) => step.env?.CPG_TY_DOWNLOAD_TEST).map((step) => [name, step]),
    );
    expect(real).toEqual([
      [
        'ci.yml check',
        {
          run: 'bunx vitest run packages/engine/src/ty/download-real.test.ts',
          if: "${{ runner.os == 'Linux' }}",
          env: { CPG_TY_DOWNLOAD_TEST: '1' },
        },
      ],
    ]);
    const { steps } = ci.jobs.check;
    expect(steps.indexOf(real[0][1])).toBeGreaterThan(
      steps.findIndex(({ run }) => run === 'bun run check'),
    );
    for (const file of ['package.json', 'turbo.json'])
      expect(readFileSync(join(REPO, file), 'utf8')).not.toContain('CPG_TY_DOWNLOAD_TEST');
  });

  it('the tests see CPG_TY and CI through turbo', () => {
    const text = readFileSync(join(REPO, 'turbo.json'), 'utf8');
    const task = text.slice(text.indexOf('"//#test:coverage"'));
    expect(/"env": (\[[^\]]*\])/.exec(task)?.[1]).toBe('["CPG_TY", "CI"]');
  });
});
