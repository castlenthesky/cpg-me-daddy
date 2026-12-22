#!/usr/bin/env node
// Map blinded grader output (_grading/batches/out-*.jsonl, opaque ids) back to sample ids:
//   calls    -> <repo>/_grading/calls-graded.jsonl     findings -> _grading/findings-graded.jsonl
//   node unblind.mjs --date <run>
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const a = process.argv.slice(2);
const RUN = join(
  process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench'),
  'runs',
  a[a.indexOf('--date') + 1],
);
const B = join(RUN, '_grading', 'batches');
const jsonl = (f) =>
  readFileSync(f, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
const fmap = JSON.parse(readFileSync(join(RUN, '_grading', 'findings-blindmap.json'), 'utf8'));
const calls = {};
const findings = [];
let missing = 0;
for (const f of readdirSync(B).filter((x) => x.startsWith('out-'))) {
  const isCalls = f.startsWith('out-calls-');
  const repo = isCalls ? f.replace(/^out-calls-/, '').replace(/-\d+\.jsonl$/, '') : null;
  const cmap = isCalls
    ? JSON.parse(readFileSync(join(RUN, repo, '_compare', 'blindmap.json'), 'utf8'))
    : null;
  for (const g of jsonl(join(B, f))) {
    const id = isCalls ? cmap[g.id] : fmap[g.id];
    if (!id) {
      missing++;
      continue;
    }
    if (isCalls) (calls[repo] ??= []).push({ ...g, id, blindId: g.id });
    else findings.push({ ...g, id, blindId: g.id });
  }
}
for (const [repo, xs] of Object.entries(calls)) {
  mkdirSync(join(RUN, repo, '_grading'), { recursive: true });
  writeFileSync(
    join(RUN, repo, '_grading', 'calls-graded.jsonl'),
    xs.map((x) => JSON.stringify(x)).join('\n') + '\n',
  );
  const want = jsonl(join(RUN, repo, '_compare', 'samples.jsonl')).length;
  console.log(`${repo}: ${xs.length}/${want} call samples graded`);
}
writeFileSync(
  join(RUN, '_grading', 'findings-graded.jsonl'),
  findings.map((x) => JSON.stringify(x)).join('\n') + '\n',
);
const want = existsSync(join(RUN, '_grading', 'findings-samples.jsonl'))
  ? jsonl(join(RUN, '_grading', 'findings-samples.jsonl')).length
  : 0;
console.log(`findings: ${findings.length}/${want} graded; unmapped ids: ${missing}`);
