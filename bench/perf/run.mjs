#!/usr/bin/env node
// The perf bench runner: every scenario x every corpus repo, in series, each block behind the idle
// gate. See bench/perf/README.md.
//
// Usage: node bench/perf/run.mjs --round <name> [--build] [--clone] [--reps 5] [--warmup 1]
//          [--repos a,b] [--scenarios s1-index,...] [--out <dir>]
//
//   --round      the round's name; results go to <out>/<round>/<scenario>.<repo>.json
//   --build      `bun run clean && bun run compile` first (each round's measured tree is built fresh)
//   --clone      fetch the corpus at its pinned commits (bench/joern-diff/pins.tsv) if missing
//   --no-gate    smoke test only: skip the idle gate (meta.gated false; never a reported result)
//   --out        default docs/research/performance/2026-12-13/benchmarks/data
// Env: CPG_BENCH_REPOS (default ~/projects/foss/_cpg-bench/repos), CPG_BENCH_SCRATCH (default
//      $TMPDIR/cpg-perf-bench), CPG_BENCH_GATE_TIMEOUT_S (default 1800).
//
// Before each (scenario, repo) block the full idle check must pass; before each run inside it, the
// quick check. Each run's gate snapshot is stored with its result. Runs never overlap.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, homedir, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitForIdle } from './idle-gate.mjs';
import { SCENARIOS } from './scenarios.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);
const log = (msg) => process.stdout.write(`[${new Date().toISOString()}] ${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readCorpus() {
  const pins = new Map();
  for (const line of readFileSync(join(REPO, 'bench/joern-diff/pins.tsv'), 'utf8').split('\n')) {
    const [kind, name, sha, url] = line.split('\t');
    if (kind === 'project') pins.set(name, { sha, url });
  }
  const rows = [];
  for (const line of readFileSync(join(HERE, 'corpus.tsv'), 'utf8').split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    const [name, subpath, lang, saveFile, symbols] = line.split('\t');
    rows.push({ name, subpath, lang, saveFile, symbols: symbols.split(','), ...pins.get(name) });
  }
  return rows;
}

function clone(dir, row) {
  if (existsSync(join(dir, '.git'))) return;
  mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'inherit' });
  git('init', '-q');
  git('remote', 'add', 'origin', row.url);
  git('fetch', '-q', '--depth', '1', 'origin', row.sha);
  git('checkout', '-q', 'FETCH_HEAD');
}

const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();

async function main() {
  const round = arg('round');
  if (round === undefined) throw new Error('--round <name> is required');
  const reps = Number(arg('reps', '5'));
  const warmup = Number(arg('warmup', '1'));
  const outRoot = resolve(
    arg('out', join(REPO, 'docs/research/performance/2026-12-13/benchmarks/data')),
  );
  const reposRoot =
    process.env.CPG_BENCH_REPOS ?? join(homedir(), 'projects/foss/_cpg-bench/repos');
  const scratch = process.env.CPG_BENCH_SCRATCH ?? join(tmpdir(), 'cpg-perf-bench');
  const gateTimeoutS = Number(process.env.CPG_BENCH_GATE_TIMEOUT_S ?? '1800');
  const onlyRepos = arg('repos')?.split(',');
  const onlyScenarios = arg('scenarios')?.split(',');

  const corpus = readCorpus().filter((r) => onlyRepos === undefined || onlyRepos.includes(r.name));
  for (const row of corpus) {
    const dir = join(reposRoot, row.name);
    if (flag('clone')) clone(dir, row);
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (head !== row.sha) throw new Error(`${row.name}: HEAD ${head} is not the pin ${row.sha}`);
    const dirty = execFileSync('git', ['-C', dir, 'status', '--porcelain'], {
      encoding: 'utf8',
    }).trim();
    if (dirty !== '') throw new Error(`${row.name}: the checkout is not clean:\n${dirty}`);
    row.ws = row.subpath === '.' ? dir : join(dir, row.subpath);
  }

  if (flag('build')) {
    log('build: bun run clean && bun run compile');
    execFileSync('bun', ['run', 'clean'], { cwd: REPO, stdio: 'inherit' });
    execFileSync('bun', ['run', 'compile'], { cwd: REPO, stdio: 'inherit' });
  }

  const meta = {
    round,
    sha: git('rev-parse', 'HEAD'),
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain').split('\n').filter(Boolean),
    built: flag('build'),
    gated: !flag('no-gate'),
    node: process.version,
    platform: `${process.platform} ${release()} ${process.arch}`,
    cpu: `${cpus()[0].model} x${cpus().length}`,
    memGb: Math.round(totalmem() / 2 ** 30),
    reps,
    warmup,
    startedAt: new Date().toISOString(),
  };
  const ctx = {
    node: process.execPath,
    repo: REPO,
    cli: join(REPO, 'apps/cli/dist/main.js'),
    mcp: join(REPO, 'apps/mcp/dist/main.js'),
  };
  const outDir = join(outRoot, round);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  log(
    `round ${round} at ${meta.sha.slice(0, 12)} (${meta.dirty.length} dirty paths); ${meta.cpu}; node ${meta.node}`,
  );

  const names = Object.keys(SCENARIOS).filter(
    (s) => onlyScenarios === undefined || onlyScenarios.includes(s),
  );
  let failures = 0;
  for (const scenario of names) {
    for (const row of corpus) {
      const file = join(outDir, `${scenario}.${row.name}.json`);
      const record = { ...meta, scenario, repo: row.name, pin: row.sha, runs: [] };
      const scratchDir = join(scratch, round, scenario, row.name);
      mkdirSync(scratchDir, { recursive: true });
      log(`${scenario} ${row.name}: full idle check`);
      const noGate = flag('no-gate');
      const fullGate = noGate
        ? { skipped: true }
        : await waitForIdle({ timeoutS: gateTimeoutS, log });
      for (let i = 0; i < warmup + reps; i++) {
        const gate =
          i === 0 || noGate
            ? fullGate
            : await waitForIdle({ quick: true, timeoutS: gateTimeoutS, log });
        const result = await SCENARIOS[scenario](ctx, row, scratchDir);
        const run = {
          rep: i - warmup,
          warmup: i < warmup,
          at: new Date().toISOString(),
          gate,
          ...result,
        };
        record.runs.push(run);
        if (!result.ok) failures += 1;
        const m = result.metrics ?? {};
        log(
          `${scenario} ${row.name} ${run.warmup ? 'warmup' : `rep ${run.rep}`}: ${
            result.ok
              ? `wall ${m.wallS} s, cpu ${m.cpuS} s, rss ${m.maxRssMb} MB`
              : `FAILED ${result.error}`
          }`,
        );
        writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
        await sleep(2000);
      }
    }
  }
  meta.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  log(`round ${round} done: ${failures} failed runs; results in ${outDir}`);
  if (failures > 0) process.exitCode = 1;
}

await main();
