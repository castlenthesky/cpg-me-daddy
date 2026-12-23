#!/usr/bin/env node
// tool-bench runner: for each repo, for each tool, serially (never two tools at once, so each
// one's CPU and RAM are its own):
//   1. build    adapters/<tool>/build.sh <ws> <raw>          timed (cold, full build)
//   2. findings adapters/<tool>/findings.sh <ws> <raw>       timed separately, if present
//   3. incr     apply lib/edits.json to <ws>, then adapters/<tool>/incr.sh <ws> <raw>
//               timed; exit 64 = no incremental mode -> time a full rebuild instead
//               (the workspace is always reset afterwards)
//   4. normalize adapters/<tool>/normalize* <ws> <raw> <norm>   untimed
// Writes $RUNS/<date>/<repo>/<tool>/{raw/,norm/,measure.json,*.log}.
//
// Usage: node run.mjs --date 2026-12-22 [--tools a,b] [--repos x,y] [--steps build,findings,incr,normalize]
//                     [--reps N] [--timeout-s 5400]
// Env: BENCH_ROOT (default ~/projects/foss/_tool-bench)

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { runMeasured } from '../perf/proc.mjs';
import { loadEdits, loadRepos } from './lib/corpus.mjs';

const HERE = resolve(import.meta.dirname);
const ROOT = process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench');
const args = parseArgs(process.argv.slice(2));
const date = args.date ?? new Date().toISOString().slice(0, 10);
const RUNS = join(ROOT, 'runs', date);
const allTools = readdirSync(join(HERE, 'adapters')).filter((t) =>
  existsSync(join(HERE, 'adapters', t, 'build.sh')),
);
const tools = args.tools ? args.tools.split(',') : allTools;
const corpus = loadRepos();
const repos = args.repos ? args.repos.split(',') : [...corpus.keys()];
for (const r of repos) if (!corpus.has(r)) throw new Error(`unknown repo ${r}: not in repos.tsv`);
const steps = new Set((args.steps ?? 'build,findings,incr,normalize').split(','));
const reps = Number(args.reps ?? 1);
const timeoutS = Number(args['timeout-s'] ?? 5400);
const edits = loadEdits();

mkdirSync(RUNS, { recursive: true });
writeFileSync(
  join(RUNS, 'host.json'),
  JSON.stringify(
    {
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model,
      memGb: Math.round(totalmem() / 2 ** 30),
      os: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
      node: process.versions.node,
    },
    null,
    2,
  ),
);

for (const repo of repos) {
  const canonical = join(ROOT, 'ws', repo);
  if (!existsSync(canonical)) throw new Error(`no workspace ${canonical}: run prepare.sh`);
  // Smoke runs (often concurrent, during adapter development) get a private copy of the
  // workspace, so one run's incremental edit never leaks into another. Measured runs use the
  // canonical path.
  let ws = canonical;
  if (date.startsWith('smoke')) {
    ws = join(RUNS, '_ws', repo);
    if (!existsSync(join(ws, '.git'))) {
      mkdirSync(join(RUNS, '_ws'), { recursive: true });
      execFileSync('cp', ['-R', canonical, ws]);
    }
  }
  for (const tool of tools) {
    const dir = join(HERE, 'adapters', tool);
    const out = join(RUNS, repo, tool);
    const raw = join(out, 'raw');
    const norm = join(out, 'norm');
    mkdirSync(out, { recursive: true });
    const mPath = join(out, 'measure.json');
    const m = existsSync(mPath) ? JSON.parse(readFileSync(mPath, 'utf8')) : { tool, repo };
    const env = {
      BENCH_REPO: repo,
      BENCH_LANG: corpus.get(repo).lang,
      BENCH_PRIVATE: corpus.get(repo).private ? '1' : '0',
      BENCH_ROOT: ROOT,
      JAVA_HOME: process.env.JAVA_HOME ?? '/opt/homebrew/opt/openjdk@21',
      PATH: `${join(HERE, 'bin')}:${process.env.PATH}`,
      // Opt-in: a cpg.config.yaml for cpg-me-daddy's adapter (adapters/cpg), outside the workspace,
      // which resetWs would clean.
      ...(process.env.CPG_BENCH_CONFIG ? { CPG_BENCH_CONFIG: process.env.CPG_BENCH_CONFIG } : {}),
      // Opt-in: the typescript cpg's TypeScript checker loads when the workspace has none.
      ...(process.env.CPG_TYPESCRIPT ? { CPG_TYPESCRIPT: process.env.CPG_TYPESCRIPT } : {}),
    };
    resetWs(ws);

    if (steps.has('build')) {
      m.build = [];
      for (let r = 0; r < reps; r++) {
        rmSync(raw, { recursive: true, force: true });
        mkdirSync(raw, { recursive: true });
        log(`${repo}/${tool}: build rep ${r + 1}/${reps}`);
        m.build.push(await step(join(dir, 'build.sh'), [ws, raw], env, out, `build-${r}`));
        log(`${repo}/${tool}: build ${fmt(m.build.at(-1))}`);
      }
    }
    if (steps.has('findings') && existsSync(join(dir, 'findings.sh'))) {
      log(`${repo}/${tool}: findings`);
      m.findings = await step(join(dir, 'findings.sh'), [ws, raw], env, out, 'findings');
      log(`${repo}/${tool}: findings ${fmt(m.findings)}`);
    }
    if (steps.has('incr')) {
      // The adapter runs BENCH_EDIT_CMD itself when its graph is ready (watchers start first), then
      // brings the graph up to date and may print BENCH_INCR_MS=<edit-to-updated ms>.
      const e = edits[repo];
      const editCmd = `node ${join(HERE, 'lib/apply-edit.mjs')} ${repo} ${ws}`;
      const ienv = {
        ...env,
        BENCH_EDIT_CMD: editCmd,
        BENCH_EDIT_FILE: e.file,
        BENCH_NEW_DEF: e.expect.newDef,
      };
      log(`${repo}/${tool}: incremental (edit ${e.file})`);
      let incr = existsSync(join(dir, 'incr.sh'))
        ? await step(join(dir, 'incr.sh'), [ws, raw], ienv, out, 'incr')
        : { code: 64 };
      if (incr.code === 64) {
        log(`${repo}/${tool}: no incremental mode, timing a full rebuild after the edit`);
        resetWs(ws);
        execFileSync('sh', ['-c', editCmd]);
        const scratch = join(out, 'raw-incr');
        rmSync(scratch, { recursive: true, force: true });
        mkdirSync(scratch, { recursive: true });
        incr = {
          mode: 'full-rebuild',
          ...(await step(join(dir, 'build.sh'), [ws, scratch], env, out, 'incr-rebuild')),
        };
        incr.picksUpEdit = grepTree(scratch, e.expect.newDef);
        rmSync(scratch, { recursive: true, force: true });
      } else {
        const logText = readFileSync(join(out, 'incr.log'), 'utf8');
        const ms = /BENCH_INCR_MS=(\d+(?:\.\d+)?)/.exec(logText);
        const picked = /BENCH_PICKED_UP=(true|false)/.exec(logText);
        incr = {
          mode: /BENCH_INCR_MODE=(\S+)/.exec(logText)?.[1] ?? 'incremental',
          ...incr,
          reportedMs: ms ? Number(ms[1]) : null,
          picksUpEdit: picked ? picked[1] === 'true' : grepTree(raw, e.expect.newDef),
        };
      }
      m.incr = incr;
      log(
        `${repo}/${tool}: incr ${fmt(m.incr)} reportedMs=${m.incr.reportedMs ?? '-'} picksUpEdit=${m.incr.picksUpEdit}`,
      );
      resetWs(ws);
      if (incr.mode !== 'full-rebuild' && steps.has('normalize')) {
        log(`${repo}/${tool}: rebuilding cold so normalize sees the pinned snapshot`);
        rmSync(raw, { recursive: true, force: true });
        mkdirSync(raw, { recursive: true });
        await step(join(dir, 'build.sh'), [ws, raw], env, out, 'build-restore');
        if (existsSync(join(dir, 'findings.sh')) && steps.has('findings'))
          await step(join(dir, 'findings.sh'), [ws, raw], env, out, 'findings-restore');
      }
    }
    if (steps.has('normalize')) {
      const n = readdirSync(dir).find((f) => f.startsWith('normalize'));
      if (n) {
        rmSync(norm, { recursive: true, force: true });
        mkdirSync(norm, { recursive: true });
        log(`${repo}/${tool}: normalize`);
        const r = spawnSync(join(dir, n), [ws, raw, norm], {
          env: { ...process.env, ...env },
          encoding: 'utf8',
          maxBuffer: 1 << 30,
        });
        writeFileSync(join(out, 'normalize.log'), `${r.stdout}\n${r.stderr}`);
        m.normalize = { code: r.status };
        log(`${repo}/${tool}: normalize exit ${r.status}`);
      }
    }
    writeFileSync(mPath, JSON.stringify(m, null, 2));
  }
}

async function step(script, argv, env, out, label) {
  const res = await runMeasured(join(HERE, 'bin/timeout'), [String(timeoutS), script, ...argv], {
    cwd: out,
    env,
    timeFile: join(out, `${label}.time`),
  });
  writeFileSync(
    join(out, `${label}.log`),
    Buffer.concat([res.stdout, Buffer.from('\n--- stderr ---\n'), res.stderr]),
  );
  return {
    code: res.code,
    timedOut: res.code === 124,
    wallS: res.wallMs / 1000,
    cpuS: res.time.cpuS,
    // RUSAGE_CHILDREN max RSS = largest single process; the sampler sums the live tree.
    maxProcRssMb: res.time.maxRssMb,
    treePeakRssMb: res.tree.treePeakRssMb,
    treeCpuS: res.tree.treeCpuS,
    instructions: res.time.instructions,
  };
}

function resetWs(ws) {
  execFileSync('git', ['checkout', '--', '.'], { cwd: ws });
  execFileSync('git', ['clean', '-fdq'], { cwd: ws });
}

function grepTree(dir, needle) {
  const r = spawnSync('grep', ['-rlaF', needle, dir], { encoding: 'utf8' });
  return r.status === 0;
}

function fmt(s) {
  if (!s) return '-';
  return `exit=${s.code} wall=${s.wallS?.toFixed(1)}s cpu=${s.cpuS ?? s.treeCpuS}s rss=${Math.max(s.maxProcRssMb ?? 0, s.treePeakRssMb ?? 0)}MB`;
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  mkdirSync(RUNS, { recursive: true });
  writeFileSync(join(RUNS, 'run.log'), `${line}\n`, { flag: 'a' });
}

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) o[a[i].slice(2)] = a[i + 1]?.startsWith('--') ? 'true' : a[++i];
  }
  return o;
}
