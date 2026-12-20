#!/usr/bin/env node
// Summarise one perf-bench round, or compare two, as markdown.
//
// Usage: node bench/perf/compare.mjs <data-dir> <round>                 one round's medians
//        node bench/perf/compare.mjs <data-dir> <base-round> <new-round> deltas and verdicts
//        [--metrics wallS,cpuS,...] [--scenarios s1-index,...]
//
// Statistics (bench/perf/README.md): per cell the median, MAD, min and max of the measured runs
// (warm-ups dropped). A change is real only when |median delta| > max(3 x the larger MAD, 3% of the
// base median) AND the two sets of runs do not overlap (all new < all base, or all new > all base).
// Lower is better for every metric except the counts (nodes, edges, filesIndexed), which must not
// change at all; neither may the fingerprints and states in `extra`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const COUNTS = new Set(['nodes', 'edges', 'filesIndexed']);
const DEFAULT_METRICS = {
  's1-index': ['wallS', 'cpuS', 'instructionsG', 'maxRssMb', 'footprintMb', 'nodes', 'edges'],
  's2-analyze': [
    'wallS',
    'cpuS',
    'instructionsG',
    'maxRssMb',
    'footprintMb',
    'inspectMs',
    'analyzeMs',
  ],
  's3-verify': ['wallS', 'cpuS', 'instructionsG', 'maxRssMb', 'footprintMb'],
  's4-save': ['readyS', 'saveLatencyMs', 'saveCpuS', 'rssAfterSavesMb', 'maxRssMb'],
  's5-mcp': [
    'readyS',
    'cpuAfterReadyS',
    'queryP50Ms',
    'querySumMs',
    'updateMs',
    'rssEndMb',
    'maxRssMb',
  ],
};
const STABLE_EXTRA = ['fingerprintStrict', 'fingerprintStructural', 'verifyState'];

export function median(xs) {
  const s = xs.toSorted((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mad(xs) {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

export function stats(xs) {
  return {
    n: xs.length,
    median: median(xs),
    mad: mad(xs),
    min: Math.min(...xs),
    max: Math.max(...xs),
  };
}

/** The verdict for base -> new samples of a lower-is-better metric. */
export function verdict(base, next) {
  const a = stats(base);
  const b = stats(next);
  const delta = b.median - a.median;
  const pct = a.median === 0 ? 0 : (delta / a.median) * 100;
  const threshold = Math.max(3 * Math.max(a.mad, b.mad), 0.03 * Math.abs(a.median));
  const separated = b.max < a.min || b.min > a.max;
  let call = 'no detectable change';
  if (Math.abs(delta) > threshold && separated) call = delta < 0 ? 'better' : 'worse';
  return { a, b, delta, pct, threshold, separated, call };
}

export function loadRound(dir, round) {
  const root = join(dir, round);
  if (!existsSync(root)) throw new Error(`no round ${round} under ${dir}`);
  const cells = new Map();
  for (const f of readdirSync(root)) {
    if (!f.endsWith('.json') || f === 'meta.json') continue;
    const rec = JSON.parse(readFileSync(join(root, f), 'utf8'));
    cells.set(`${rec.scenario}\t${rec.repo}`, rec);
  }
  const meta = JSON.parse(readFileSync(join(root, 'meta.json'), 'utf8'));
  return { meta, cells };
}

function samples(rec, metric) {
  return rec.runs
    .filter((r) => !r.warmup && r.ok && typeof r.metrics?.[metric] === 'number')
    .map((r) => r.metrics[metric]);
}

function extras(rec) {
  const out = {};
  for (const k of STABLE_EXTRA) {
    const vals = new Set(
      rec.runs.filter((r) => r.ok && r.extra?.[k] !== undefined).map((r) => r.extra[k]),
    );
    if (vals.size > 0) out[k] = [...vals];
  }
  return out;
}

function opt(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1].split(',') : undefined;
}

const fmt = (x) =>
  Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2);

function summarise(dir, round, only) {
  const { meta, cells } = loadRound(dir, round);
  const lines = [
    `### ${round} at \`${meta.sha.slice(0, 12)}\` (${meta.reps} runs + ${meta.warmup} warm-up per cell)`,
    '',
  ];
  for (const scenario of Object.keys(DEFAULT_METRICS)) {
    if (only.scenarios && !only.scenarios.includes(scenario)) continue;
    const metrics = only.metrics ?? DEFAULT_METRICS[scenario];
    const recs = [...cells.values()].filter((r) => r.scenario === scenario);
    if (recs.length === 0) continue;
    lines.push(
      `**${scenario}** (median ± MAD)`,
      '',
      `| repo | ${metrics.join(' | ')} |`,
      `|---|${metrics.map(() => '---:').join('|')}|`,
    );
    for (const rec of recs) {
      const row = metrics.map((m) => {
        const xs = samples(rec, m);
        if (xs.length === 0) return 'n/a';
        const s = stats(xs);
        return COUNTS.has(m) ? String(s.median) : `${fmt(s.median)} ± ${fmt(s.mad)}`;
      });
      const failed = rec.runs.filter((r) => !r.ok).length;
      lines.push(`| ${rec.repo}${failed > 0 ? ` (${failed} failed)` : ''} | ${row.join(' | ')} |`);
    }
    lines.push('');
    for (const rec of recs) {
      const ex = extras(rec);
      for (const [k, v] of Object.entries(ex)) {
        if (v.length > 1) lines.push(`- **unstable ${k}** on ${rec.repo}: ${v.join(', ')}`);
      }
    }
  }
  return lines.join('\n');
}

function compare(dir, baseRound, newRound, only) {
  const A = loadRound(dir, baseRound);
  const B = loadRound(dir, newRound);
  const lines = [
    `### ${newRound} (\`${B.meta.sha.slice(0, 12)}\`) vs ${baseRound} (\`${A.meta.sha.slice(0, 12)}\`)`,
    '',
    'Δ is the change of the median; a verdict needs |Δ| > max(3 × MAD, 3%) and no overlap between the two sets of runs.',
    '',
  ];
  const tally = { better: 0, worse: 0, same: 0 };
  const problems = [];
  for (const scenario of Object.keys(DEFAULT_METRICS)) {
    if (only.scenarios && !only.scenarios.includes(scenario)) continue;
    const metrics = only.metrics ?? DEFAULT_METRICS[scenario];
    const keys = [...B.cells.keys()].filter((k) => k.startsWith(`${scenario}\t`));
    if (keys.length === 0) continue;
    lines.push(
      `**${scenario}**`,
      '',
      '| repo | metric | base | new | Δ | verdict |',
      '|---|---|---:|---:|---:|---|',
    );
    for (const key of keys) {
      const a = A.cells.get(key);
      const b = B.cells.get(key);
      if (a === undefined) continue;
      for (const m of metrics) {
        const xa = samples(a, m);
        const xb = samples(b, m);
        if (xa.length === 0 || xb.length === 0) continue;
        if (COUNTS.has(m)) {
          const same = median(xa) === median(xb);
          if (!same) problems.push(`${scenario} ${b.repo}: ${m} ${median(xa)} -> ${median(xb)}`);
          continue;
        }
        const v = verdict(xa, xb);
        if (v.call === 'better') tally.better += 1;
        else if (v.call === 'worse') tally.worse += 1;
        else tally.same += 1;
        const mark = v.call === 'better' ? '**better**' : v.call === 'worse' ? '**WORSE**' : '·';
        lines.push(
          `| ${b.repo} | ${m} | ${fmt(v.a.median)} | ${fmt(v.b.median)} | ${v.pct >= 0 ? '+' : ''}${v.pct.toFixed(1)}% | ${mark} |`,
        );
      }
      const ea = extras(a);
      const eb = extras(b);
      for (const k of STABLE_EXTRA) {
        if (ea[k] === undefined && eb[k] === undefined) continue;
        if (JSON.stringify(ea[k]) !== JSON.stringify(eb[k])) {
          problems.push(
            `${scenario} ${b.repo}: ${k} ${JSON.stringify(ea[k])} -> ${JSON.stringify(eb[k])}`,
          );
        }
      }
    }
    lines.push('');
  }
  lines.push(
    `Tally: ${tally.better} better, ${tally.worse} worse, ${tally.same} no detectable change.`,
    '',
  );
  if (problems.length > 0) {
    lines.push('**Graph or state changes:**', '', ...problems.map((p) => `- ${p}`), '');
  } else {
    lines.push('Graph fingerprints, counts and verify states: unchanged.', '');
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pos = process.argv
    .slice(2)
    .filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
  const only = { metrics: opt('metrics'), scenarios: opt('scenarios') };
  const [dir, a, b] = pos;
  process.stdout.write(`${b === undefined ? summarise(dir, a, only) : compare(dir, a, b, only)}\n`);
}
