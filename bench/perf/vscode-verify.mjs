#!/usr/bin/env node
// The VS Code host's verify, measured outside a real extension host (bet 2 of the 2026-12-13 research).
//
//   node bench/perf/vscode-verify.mjs --round <name> [--repos mastra,agent-framework] [--reps 5]
//                                     [--warmup 1] [--out <dir>] [--no-gate]
//
// Two parts, both on the build in this checkout (run `bun run compile` first):
//
// A. One verify run. The workspace is indexed as GraphSession does (loadWorkspaceConfig, createEngine with
//    the configuration's consumers and tiers, the memory store, then engine.inspect), and the extension's
//    own verifyPayload runs on that payload through its own workspaceProbe. Files are read through node:fs
//    with vscode.workspace.fs's type numbers (1 file, 2 directory, 64 added for a link), so the probe admits
//    what it admits in the editor. Then analyze runs on the payload, as it does after each shown verify.
//    Every run is on this process's main thread, as on the extension host's. Metrics per run: wall, process
//    CPU (main thread and libuv's pool), main-thread busy time (event-loop utilization), the longest stall
//    of the event loop, files listed and digested, bytes read; analyze's wall. The verify state and each
//    check's state are kept as facts that must not change between rounds.
//
// B. How many verify runs a fixed save trace starts. The build's VerifyScheduler runs on a fake clock;
//    each save is one host change, plus a render-report 300 ms later while the graph view is visible
//    (decision 36). A run lasts part A's median wall for the repo, and a run whose graph moved while it
//    ran is stale (decision 73), as in the session. When the build's scheduler has setActive, it is told
//    `focused && visible` at each phase, as GraphSession does; a build without it ignores the phases.
//
// Cost per save = runs started × part A's median, over the saves in the trace.
//
// Results: <out>/<round>/vscode-verify.<repo>.json and meta.json. The idle gate runs before each repo
// (full) and before each repetition (quick), as in run.mjs.

import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, homedir, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { waitForIdle } from './idle-gate.mjs';
import { round } from './proc.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
}
const log = (line) => process.stderr.write(`[vscode-verify] ${line}\n`);
const flush = () => new Promise((res) => setImmediate(res));
const med = (xs) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();

/**
 * The save trace of part B: phases in order, each `saves` saves `gapMs` apart, the window focused or not
 * and the graph view visible or not; then `tailMs` with both, so that what a pause owes can run.
 */
const TRACE = {
  phases: [
    { name: 'editing, saves 10 s apart', saves: 20, gapMs: 10_000, focused: true, visible: true },
    {
      name: 'window unfocused, saves 5 s apart',
      saves: 20,
      gapMs: 5000,
      focused: false,
      visible: true,
    },
    {
      name: 'graph view hidden, saves 10 s apart',
      saves: 20,
      gapMs: 10_000,
      focused: true,
      visible: false,
    },
    {
      name: 'editing with pauses, saves 45 s apart',
      saves: 10,
      gapMs: 45_000,
      focused: true,
      visible: true,
    },
  ],
  renderReportMs: 300,
  tailMs: 120_000,
};

function readCorpus() {
  return readFileSync(join(HERE, 'corpus.tsv'), 'utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const [name, subpath] = line.split('\t');
      return { name, subpath };
    });
}

/** vscode.workspace.fs over node:fs, counting what is read. */
function nodeWorkspaceFileSystem(root, counters) {
  return {
    async readDirectory(path) {
      const entries = await readdir(path === '.' ? root : join(root, path), {
        withFileTypes: true,
      });
      return entries.map((entry) => {
        if (entry.isSymbolicLink()) return [entry.name, 64];
        if (entry.isFile()) return [entry.name, 1];
        if (entry.isDirectory()) return [entry.name, 2];
        return [entry.name, 0];
      });
    },
    async size(path) {
      return (await stat(join(root, path))).size;
    },
    async readFile(path) {
      const bytes = await readFile(join(root, path));
      counters.reads += 1;
      counters.bytes += bytes.length;
      return bytes;
    },
  };
}

/** Times `work` on the main thread: wall, process CPU, main-thread busy, the longest event-loop stall. */
async function measured(work) {
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  const cpu0 = process.cpuUsage();
  const elu0 = performance.eventLoopUtilization();
  const t0 = performance.now();
  const value = await work();
  const wallMs = performance.now() - t0;
  const elu = performance.eventLoopUtilization(elu0);
  const cpu = process.cpuUsage(cpu0);
  delay.disable();
  return {
    value,
    wallMs: round(wallMs, 1),
    cpuMs: round((cpu.user + cpu.system) / 1000, 1),
    mainBusyMs: round(elu.active, 1),
    maxStallMs: round(Math.max(0, delay.max / 1e6 - 5), 1),
  };
}

async function indexWorkspace(req, ws) {
  const { loadWorkspaceConfig } = req('./dist/workspace-config.js');
  const { createEngine } = req('@cpg/engine');
  const { config } = await loadWorkspaceConfig(ws);
  const engine = createEngine({
    version: 'bench',
    consumers: config.consumers,
    tiers: config.tiers,
  });
  const { host, port, graph } = config.store;
  const session = await engine.connect({ host, port, graph }, { readOnly: false });
  const signal = new AbortController().signal;
  await engine.index({ config, session, resumeFrom: null }, () => undefined, signal);
  const payload = await engine.inspect(session, config);
  await session.close();
  return { config, payload };
}

/** Part B: the build's scheduler on a fake clock, through TRACE; runs last `runMs`. */
async function replay(VerifyScheduler, runMs) {
  let time = 0;
  const timers = new Map();
  const after = (ms, callback) => {
    const key = Symbol('timer');
    timers.set(key, { at: time + ms, callback });
    return () => timers.delete(key);
  };
  async function advanceTo(end) {
    for (;;) {
      const due = [...timers]
        .filter(([, t]) => t.at <= end)
        .toSorted(([, a], [, b]) => a.at - b.at);
      if (due.length === 0) break;
      const [key, t] = due[0];
      timers.delete(key);
      time = t.at;
      t.callback();
      await flush(); // oxlint-disable-line no-await-in-loop -- one timer at a time, as a real clock
    }
    time = end;
  }

  let graphSeq = 0;
  const runs = [];
  const shown = [];
  const scheduler = new VerifyScheduler({
    verify: () =>
      new Promise((res) => {
        const seq = graphSeq;
        runs.push({ at: time, seq });
        after(runMs, () => res({ epoch: 1, seq, checks: [], state: 'pass' }));
      }),
    onReport: (report) => shown.push(report.seq),
    onError: (thrown) => {
      throw thrown;
    },
    after,
    current: (report) => report.seq === graphSeq,
  });
  const pausable = typeof scheduler.setActive === 'function';

  const perPhase = [];
  let saves = 0;
  for (const phase of TRACE.phases) {
    const before = runs.length;
    if (pausable) scheduler.setActive(phase.focused && phase.visible);
    for (let i = 0; i < phase.saves; i++) {
      graphSeq += 1;
      saves += 1;
      scheduler.changed();
      if (phase.visible) {
        after(TRACE.renderReportMs, () => scheduler.changed());
      }
      await advanceTo(time + phase.gapMs); // oxlint-disable-line no-await-in-loop -- the trace is in order
    }
    perPhase.push({ phase: phase.name, saves: phase.saves, runs: runs.length - before });
  }
  const beforeTail = runs.length;
  if (pausable) scheduler.setActive(true);
  await advanceTo(time + TRACE.tailMs);
  perPhase.push({ phase: 'tail: focused and visible', saves: 0, runs: runs.length - beforeTail });
  scheduler.dispose();
  return { pausable, saves, runs: runs.length, shown: shown.length, perPhase, runMs };
}

async function main() {
  const roundName = arg('round');
  if (roundName === undefined) throw new Error('--round <name> is required');
  const reps = Number(arg('reps', '5'));
  const warmup = Number(arg('warmup', '1'));
  const onlyRepos = (arg('repos') ?? 'mastra,agent-framework').split(',');
  const outRoot = resolve(
    arg('out', join(REPO, 'docs/research/performance/2026-12-13/benchmarks/data')),
  );
  const reposRoot =
    process.env.CPG_BENCH_REPOS ?? join(homedir(), 'projects/foss/_cpg-bench/repos');
  const gateTimeoutS = Number(process.env.CPG_BENCH_GATE_TIMEOUT_S ?? '1800');
  const noGate = flag('no-gate');

  const req = createRequire(join(REPO, 'apps/vscode/package.json'));
  const { verifyPayload } = req('./dist/verify-payload.js');
  const { workspaceProbe } = req('./dist/workspace-probe.js');
  const { VerifyScheduler } = req('./dist/verify-scheduler.js');
  const { analyze } = req('@cpg/engine');

  const meta = {
    round: roundName,
    sha: git('rev-parse', 'HEAD'),
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain').split('\n').filter(Boolean),
    gated: !noGate,
    node: process.version,
    platform: `${process.platform} ${release()} ${process.arch}`,
    cpu: `${cpus()[0].model} x${cpus().length}`,
    memGb: Math.round(totalmem() / 2 ** 30),
    reps,
    warmup,
    trace: TRACE,
    startedAt: new Date().toISOString(),
  };
  const outDir = join(outRoot, roundName);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);

  for (const row of readCorpus().filter((r) => onlyRepos.includes(r.name))) {
    const dir = join(reposRoot, row.name);
    const ws = row.subpath === '.' ? dir : join(dir, row.subpath);
    log(`${row.name}: indexing ${ws}`);
    const indexed = await measured(() => indexWorkspace(req, ws)); // oxlint-disable-line no-await-in-loop -- repos in series
    const { config, payload } = indexed.value;
    log(
      `${row.name}: ${payload.nodes.length} nodes, ${payload.edges.length} edges in ${indexed.wallMs} ms`,
    );
    const fullGate = noGate
      ? { skipped: true }
      : await waitForIdle({ timeoutS: gateTimeoutS, log }); // oxlint-disable-line no-await-in-loop -- repos in series

    const record = {
      ...meta,
      scenario: 'vscode-verify',
      repo: row.name,
      nodes: payload.nodes.length,
      edges: payload.edges.length,
      runs: [],
    };
    for (let i = 0; i < warmup + reps; i++) {
      const gate = // oxlint-disable-next-line no-await-in-loop -- runs in series
        i === 0 || noGate
          ? fullGate
          : await waitForIdle({ quick: true, timeoutS: gateTimeoutS, log });
      const counters = { reads: 0, bytes: 0 };
      const probe = workspaceProbe(nodeWorkspaceFileSystem(ws, counters), config);
      let listed = 0;
      const counted = {
        listFiles: async () => {
          const files = await probe.listFiles();
          listed = files.length;
          return files;
        },
        digest: (path) => probe.digest(path),
      };
      // oxlint-disable-next-line no-await-in-loop -- runs in series
      const verify = await measured(() =>
        verifyPayload({ payload, epoch: 1, latest: null }, counted),
      );
      // oxlint-disable-next-line no-await-in-loop -- runs in series
      const analysed = await measured(() => analyze(payload, config.analyze));
      const report = verify.value;
      const run = {
        rep: i - warmup,
        warmup: i < warmup,
        at: new Date().toISOString(),
        gate,
        metrics: {
          verifyWallMs: verify.wallMs,
          verifyCpuMs: verify.cpuMs,
          verifyMainBusyMs: verify.mainBusyMs,
          verifyMaxStallMs: verify.maxStallMs,
          filesListed: listed,
          filesRead: counters.reads,
          mbRead: round(counters.bytes / 2 ** 20, 1),
          analyzeWallMs: analysed.wallMs,
          analyzeCpuMs: analysed.cpuMs,
        },
        extra: {
          state: report.state,
          checks: Object.fromEntries(report.checks.map((c) => [c.id, c.state])),
          findings: analysed.value.findings.length,
        },
      };
      record.runs.push(run);
      log(
        `${row.name} ${run.warmup ? 'warmup' : `rep ${run.rep}`}: verify ${verify.wallMs} ms wall, ${verify.cpuMs} ms cpu, ${verify.mainBusyMs} ms main busy, stall ${verify.maxStallMs} ms, ${listed} files, ${run.metrics.mbRead} MB; analyze ${analysed.wallMs} ms; ${report.state}`,
      );
    }
    const measuredRuns = record.runs.filter((r) => !r.warmup);
    const median = (key) => med(measuredRuns.map((r) => r.metrics[key]));
    record.median = Object.fromEntries(
      Object.keys(measuredRuns[0].metrics).map((key) => [key, median(key)]),
    );
    record.replay = await replay(VerifyScheduler, record.median.verifyWallMs); // oxlint-disable-line no-await-in-loop -- repos in series
    const { saves, runs } = record.replay;
    record.perSave = {
      runs: round(runs / saves, 3),
      verifyCpuMs: round((runs * record.median.verifyCpuMs) / saves, 1),
      mainBusyMs: round(
        (runs * (record.median.verifyMainBusyMs + record.median.analyzeWallMs)) / saves,
        1,
      ),
      mbRead: round((runs * record.median.mbRead) / saves, 1),
    };
    log(
      `${row.name} replay: ${runs} runs for ${saves} saves (${JSON.stringify(record.replay.perPhase.map((p) => p.runs))}); per save ${JSON.stringify(record.perSave)}`,
    );
    writeFileSync(
      join(outDir, `vscode-verify.${row.name}.json`),
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }
  meta.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
}

await main();
