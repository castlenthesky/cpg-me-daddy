#!/usr/bin/env node
// Sample every tool's findings for grading: stratified by rule (round-robin over rules, highest
// severity first), up to --per-tool per tool per repo, with the source excerpt at the finding.
//   node sample-findings.mjs --date <run> [--per-tool 12] [--seed 20261222]
// Writes $RUNS/<date>/_grading/findings-samples.jsonl.
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const a = process.argv.slice(2);
const opt = (k, d) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : d);
const ROOT = process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench');
const RUN = join(ROOT, 'runs', opt('date'));
const PER = Number(opt('per-tool', 12));
const SEV = { error: 0, critical: 0, high: 0, warning: 1, medium: 1, note: 2, low: 2, info: 3 };

const out = [];
for (const repo of readdirSync(RUN).filter((d) => !d.startsWith('_') && !d.includes('.'))) {
  for (const tool of readdirSync(join(RUN, repo)).filter((t) => !t.startsWith('_'))) {
    const f = join(RUN, repo, tool, 'norm', 'findings.jsonl');
    if (!existsSync(f)) continue;
    const fs = [];
    for await (const l of createInterface({ input: createReadStream(f) }))
      if (l.trim()) fs.push(JSON.parse(l));
    if (!fs.length) continue;
    const byRule = new Map();
    for (const x of fs.toSorted(
      (p, q) =>
        (SEV[p.severity] ?? 4) - (SEV[q.severity] ?? 4) ||
        String(p.file).localeCompare(q.file) ||
        (p.line ?? 0) - (q.line ?? 0),
    ))
      (byRule.get(x.rule) ?? byRule.set(x.rule, []).get(x.rule)).push(x);
    // Even spread within a rule: take items at evenly spaced positions, not the first N.
    const queues = [...byRule.values()].map((xs) => spread(xs));
    const picked = [];
    while (picked.length < PER && queues.some((q) => q.length))
      for (const q of queues) if (q.length && picked.length < PER) picked.push(q.shift());
    for (const x of picked)
      out.push({
        id: `${repo}:${tool}:f${out.length}`,
        repo,
        tool,
        totalFindings: fs.length,
        rulesFired: byRule.size,
        finding: x,
        excerpt: excerpt(join(ROOT, 'ws', repo), x.file, x.line),
      });
  }
}
mkdirSync(join(RUN, '_grading'), { recursive: true });
writeFileSync(
  join(RUN, '_grading', 'findings-samples.jsonl'),
  out.map((x) => JSON.stringify(x)).join('\n') + '\n',
);
console.log(`${out.length} finding samples -> ${join(RUN, '_grading', 'findings-samples.jsonl')}`);

function spread(xs) {
  if (xs.length <= PER) return [...xs];
  const step = xs.length / PER;
  return Array.from({ length: PER }, (_, i) => xs[Math.floor(i * step)]);
}
function excerpt(ws, file, line) {
  if (!file) return null;
  try {
    const ls = readFileSync(join(ws, file), 'utf8').split('\n');
    const at = line ?? 1;
    const r = [];
    for (let i = Math.max(1, at - 3); i <= Math.min(ls.length, at + 6); i++)
      r.push(`${i === at ? '>' : ' '}${String(i).padStart(5)} ${ls[i - 1].slice(0, 160)}`);
    return r.join('\n');
  } catch {
    return null;
  }
}
