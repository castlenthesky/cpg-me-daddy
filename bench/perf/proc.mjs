// Process measurement for the perf bench: run a command under macOS `/usr/bin/time -l` and sample
// the RSS and CPU time of its whole process tree every 250 ms with `ps`.
//
// /usr/bin/time -l gives the measured process's own peak RSS, user+sys CPU, page faults,
// instructions retired and cycles. The `ps` sampler adds what time cannot see: the peak of the
// summed RSS of every descendant (a uv probe, a basedpyright child) and the tree's CPU time.

import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Snapshot of every process: pid -> { ppid, rssKb, cpuS, comm }. */
export function psTable() {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,pcpu=,comm='], {
    encoding: 'utf8',
    maxBuffer: 16 << 20,
  });
  const table = new Map();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(.*)$/.exec(line);
    if (m === null) continue;
    table.set(Number(m[1]), {
      ppid: Number(m[2]),
      rssKb: Number(m[3]),
      cpuS: parseCpuTime(m[4]),
      pcpu: Number(m[5]),
      comm: m[6],
    });
  }
  return table;
}

/** `ps` TIME: [[dd-]hh:]mm:ss.cc -> seconds. */
export function parseCpuTime(text) {
  let days = 0;
  let rest = text;
  const dash = rest.indexOf('-');
  if (dash >= 0) {
    days = Number(rest.slice(0, dash));
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(':').map(Number);
  let s = 0;
  for (const p of parts) s = s * 60 + p;
  return days * 86400 + s;
}

/** The pids of `root` and all its descendants in `table`. */
export function treeOf(table, root) {
  const kids = new Map();
  for (const [pid, p] of table) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(pid);
  }
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const pid = stack.pop();
    if (!table.has(pid)) continue;
    out.push(pid);
    for (const k of kids.get(pid) ?? []) stack.push(k);
  }
  return out;
}

/** Sums RSS (MB) and CPU time (s) over the tree rooted at `root`. */
export function treeUsage(root, table = psTable()) {
  let rssKb = 0;
  let cpuS = 0;
  const pids = treeOf(table, root);
  for (const pid of pids) {
    rssKb += table.get(pid).rssKb;
    cpuS += table.get(pid).cpuS;
  }
  return { rssMb: rssKb / 1024, cpuS, pids: pids.length };
}

/** Starts a 250 ms sampler on the tree under `root`; stop() returns the peaks. */
export function startSampler(root, everyMs = 250) {
  let peakRssMb = 0;
  let peakPids = 0;
  let lastCpuS = 0;
  let samples = 0;
  const tick = () => {
    try {
      const u = treeUsage(root);
      if (u.pids === 0) return;
      samples += 1;
      peakRssMb = Math.max(peakRssMb, u.rssMb);
      peakPids = Math.max(peakPids, u.pids);
      lastCpuS = Math.max(lastCpuS, u.cpuS);
    } catch {
      // ps can fail transiently while processes exit; a missed sample is fine.
    }
  };
  tick();
  const timer = setInterval(tick, everyMs);
  return {
    sample: tick,
    stop() {
      clearInterval(timer);
      return {
        treePeakRssMb: round(peakRssMb),
        treePeakPids: peakPids,
        treeCpuS: round(lastCpuS),
        samples,
      };
    },
  };
}

/** Parses the output of macOS `/usr/bin/time -l`. */
export function parseTimeL(text) {
  const num = (re) => {
    const m = re.exec(text);
    return m === null ? null : Number(m[1]);
  };
  const real = /([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/.exec(text);
  const maxRss = num(/(\d+)\s+maximum resident set size/);
  const footprint = num(/(\d+)\s+peak memory footprint/);
  return {
    realS: real === null ? null : Number(real[1]),
    userS: real === null ? null : Number(real[2]),
    sysS: real === null ? null : Number(real[3]),
    cpuS: real === null ? null : round(Number(real[2]) + Number(real[3])),
    maxRssMb: maxRss === null ? null : round(maxRss / 1048576),
    peakFootprintMb: footprint === null ? null : round(footprint / 1048576),
    pageReclaims: num(/(\d+)\s+page reclaims/),
    pageFaults: num(/(\d+)\s+page faults/),
    involuntaryCsw: num(/(\d+)\s+involuntary context switches/),
    instructions: num(/(\d+)\s+instructions retired/),
    cycles: num(/(\d+)\s+cycles elapsed/),
  };
}

/**
 * Runs `cmd args` under `/usr/bin/time -l`, sampling its tree. Resolves with the time -l figures,
 * the sampler peaks, the wall clock seen from here, the exit code and the captured stdout/stderr
 * paths. `onStart(child)` lets a scenario talk to the process while it runs.
 */
export function runMeasured(cmd, args, { cwd, env, timeFile, onStart, keepStdout = true } = {}) {
  return new Promise((resolvePromise, reject) => {
    const t0 = performance.now();
    const child = spawn('/usr/bin/time', ['-l', '-o', timeFile, cmd, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const sampler = startSampler(child.pid);
    const outChunks = [];
    const errChunks = [];
    if (keepStdout) child.stdout.on('data', (b) => outChunks.push(b));
    child.stderr.on('data', (b) => errChunks.push(b));
    child.on('error', reject);
    const ctl = onStart?.(child);
    child.on('close', (code, signal) => {
      const wallMs = performance.now() - t0;
      const tree = sampler.stop();
      const stdout = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks);
      let time = {};
      try {
        time = parseTimeL(readFileSync(timeFile, 'utf8'));
      } catch {
        // time -l writes nothing when the child is killed before exec.
      }
      resolvePromise({
        code,
        signal,
        wallMs: round(wallMs),
        time,
        tree,
        stdout,
        stderr,
        ctl,
      });
    });
  });
}

export function round(x, digits = 3) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
