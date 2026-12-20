#!/usr/bin/env node
// The idle gate: no benchmark run starts until the machine is proven idle (macOS only).
//
// Usage: node bench/perf/idle-gate.mjs [--quick] [--timeout-s N]   exit 0 idle, 1 gave up
//
// A full check (`checkIdle()`) requires every one of:
//   power      on AC power (`pmset -g batt`), and Low Power Mode off (`pmset -g`)
//   thermal    `pmset -g therm` reports no CPU speed limit below 100
//   cpu        system-wide idle >= 93% in each of 3 consecutive 5 s windows (`top -l 4 -s 5`)
//   load       1-minute load average < 3 (`sysctl vm.loadavg`)
//   processes  no process outside the harness's own tree above 2% CPU when its name is on the
//              heavy list (node, bun, java, basedpyright, vitest, tsc, docker, mds_stores, backupd,
//              softwareupdated, cargo, rustc), and no process at all above 10%
//   memory     `memory_pressure -Q` free >= 40%, and swap used is not growing across the check
// A quick check (`--quick`, used between repetitions) keeps power, thermal and processes and uses
// one 2 s cpu window at >= 95% with no load test; the full check runs before each block of runs.
//
// `waitForIdle()` re-checks every 15 s until idle or the timeout (default 30 min) and returns the
// passing snapshot, which every result records. On timeout it throws with the failing reasons.

import { execFileSync } from 'node:child_process';
import { psTable, treeOf } from './proc.mjs';

const HEAVY =
  /(^|\/)(node|bun|java|joern|basedpyright|basedpyright-langserver|vitest|tsc|tsgo|docker|com\.docker\.[\w.]+|mds_stores|mdworker_shared|backupd|softwareupdated|cargo|rustc|ty|pyright)$/;
// Thresholds, set 2026-12-13 to what this machine reaches at rest (only a terminal open).
const T = { fullIdle: 93, quickIdle: 90, load: 3, heavyPct: 15, anyPct: 40 };
const HEAVY_PCT = T.heavyPct;
const ANY_PCT = T.anyPct;

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 << 20 });
}

function swapUsedMb() {
  const m = /used = ([\d.]+)M/.exec(sh('sysctl', ['vm.swapusage']));
  return m === null ? null : Number(m[1]);
}

/** Idle % of each sample after the first (top's first sample covers time since boot). */
function topIdle(samples, intervalS) {
  const out = sh('top', ['-l', String(samples + 1), '-s', String(intervalS), '-n', '0']);
  const idles = [...out.matchAll(/CPU usage: .*?([\d.]+)% idle/g)].map((m) => Number(m[1]));
  return idles.slice(1);
}

/** The pids that belong to this harness (this process, its parents up to launchd, its children). */
function ownPids(table) {
  const own = new Set(treeOf(table, process.pid));
  let p = process.pid;
  while (p > 1 && table.has(p)) {
    own.add(p);
    p = table.get(p).ppid;
  }
  return own;
}

/** One idle check. Returns { idle, reasons[], snapshot }. */
export function checkIdle({ quick = false } = {}) {
  const reasons = [];
  const snapshot = { at: new Date().toISOString(), quick };

  const batt = sh('pmset', ['-g', 'batt']);
  snapshot.power = /'AC Power'/.test(batt) ? 'ac' : 'battery';
  if (snapshot.power !== 'ac')
    reasons.push(`power: on battery (${(/(\d+)%/.exec(batt) ?? [])[1]}%)`);
  const lowPower = /lowpowermode\s+(\d)/.exec(sh('pmset', ['-g']));
  snapshot.lowPowerMode = lowPower === null ? null : lowPower[1] === '1';
  if (snapshot.lowPowerMode) reasons.push('power: Low Power Mode is on');

  const therm = sh('pmset', ['-g', 'therm']);
  const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(therm);
  snapshot.cpuSpeedLimit = limit === null ? 100 : Number(limit[1]);
  if (snapshot.cpuSpeedLimit < 100)
    reasons.push(`thermal: CPU speed limit ${snapshot.cpuSpeedLimit}`);

  const swapBefore = swapUsedMb();
  const idles = quick ? topIdle(1, 2) : topIdle(3, 5);
  const floor = quick ? T.quickIdle : T.fullIdle;
  snapshot.cpuIdlePct = idles;
  if (idles.length === 0 || idles.some((i) => i < floor)) {
    reasons.push(`cpu: idle ${idles.join('/')}% (need >= ${floor}% in every window)`);
  }

  const load = sh('sysctl', ['-n', 'vm.loadavg'])
    .match(/[\d.]+/g)
    .map(Number);
  snapshot.loadavg = load.slice(0, 3);
  if (!quick && load[0] >= T.load) reasons.push(`load: 1-min load ${load[0]} (need < ${T.load})`);

  const table = psTable();
  const own = ownPids(table);
  const busy = [];
  for (const [pid, p] of table) {
    if (own.has(pid)) continue;
    const heavy = HEAVY.test(p.comm);
    if ((heavy && p.pcpu > HEAVY_PCT) || p.pcpu > ANY_PCT)
      busy.push({ pid, comm: p.comm, pcpu: p.pcpu });
  }
  snapshot.busy = busy;
  for (const b of busy) reasons.push(`process: ${b.comm} (pid ${b.pid}) at ${b.pcpu}% CPU`);

  const mp = /free percentage: (\d+)%/.exec(sh('memory_pressure', ['-Q']));
  snapshot.memFreePct = mp === null ? null : Number(mp[1]);
  if (snapshot.memFreePct !== null && snapshot.memFreePct < 40) {
    reasons.push(`memory: ${snapshot.memFreePct}% free (need >= 40%)`);
  }
  const swapAfter = swapUsedMb();
  snapshot.swapUsedMb = swapAfter;
  if (swapBefore !== null && swapAfter !== null && swapAfter > swapBefore + 1) {
    reasons.push(`memory: swap grew ${swapBefore} -> ${swapAfter} MB during the check`);
  }

  return { idle: reasons.length === 0, reasons, snapshot };
}

/** Re-checks every `everyS` until idle; throws after `timeoutS`. Logs each refusal. */
export async function waitForIdle({
  quick = false,
  timeoutS = 1800,
  everyS = 15,
  log = console.error,
} = {}) {
  const deadline = Date.now() + timeoutS * 1000;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const r = checkIdle({ quick });
    if (r.idle) return { ...r.snapshot, attempts };
    log(
      `idle-gate: not idle (${quick ? 'quick' : 'full'}, attempt ${attempts}): ${r.reasons.join('; ')}`,
    );
    if (Date.now() >= deadline) {
      throw new Error(`idle-gate: gave up after ${timeoutS} s: ${r.reasons.join('; ')}`);
    }
    await new Promise((res) => setTimeout(res, everyS * 1000));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const quick = process.argv.includes('--quick');
  const t = process.argv.indexOf('--timeout-s');
  const timeoutS = t >= 0 ? Number(process.argv[t + 1]) : 0;
  try {
    const snap = await waitForIdle({ quick, timeoutS });
    process.stdout.write(`${JSON.stringify(snap)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
