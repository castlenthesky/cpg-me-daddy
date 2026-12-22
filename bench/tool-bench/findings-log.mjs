#!/usr/bin/env node
// Write FINDINGS.md for a run: every graded finding that leads to a fix or an insight, with the
// tool that reported it and the grader's concrete change; and, per tool, the graded false call
// edges ("lies") grouped by pattern with one example each.
//   node findings-log.mjs --date <run>
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const a = process.argv.slice(2);
const RUN = join(
  process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench'),
  'runs',
  a[a.indexOf('--date') + 1],
);
const jsonl = (f) =>
  existsSync(f)
    ? readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : [];
const SCOPE_RE = /nested|scope|callback|class-body|returned|stored|closure|init/i;

const md = ['# Findings log', ''];
const samples = new Map(
  jsonl(join(RUN, '_grading', 'findings-samples.jsonl')).map((x) => [x.id, x]),
);
const graded = jsonl(join(RUN, '_grading', 'findings-graded.jsonl'));
const rank = { high: 0, medium: 1, low: 2, none: 3 };
for (const kind of ['fix', 'insight']) {
  const xs = graded
    .filter((g) => g.actionable === kind)
    .map((g) => ({ g, s: samples.get(g.id) }))
    .toSorted(
      (p, q) =>
        (rank[p.g.severity] ?? 4) - (rank[q.g.severity] ?? 4) || p.s.repo.localeCompare(q.s.repo),
    );
  md.push(
    `## ${kind === 'fix' ? 'Findings that lead to a concrete fix' : 'Findings that are true and useful (insight)'} (${xs.length})`,
    '',
  );
  md.push(
    '| repo | tool | rule | location | severity | ' +
      (kind === 'fix' ? 'fix' : 'why it matters') +
      ' |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const { g, s } of xs)
    md.push(
      `| ${s.repo} | ${s.tool} | ${s.finding.rule} | \`${s.finding.file}:${s.finding.line ?? ''}\` | ${g.severity} | ${(kind === 'fix' ? (g.fix ?? g.reason) : g.reason).replaceAll('|', '\\|').replaceAll('\n', ' ')} |`,
    );
  md.push('');
}

md.push(
  '## Graded false call edges ("lies"), by tool and pattern',
  '',
  'From the blinded call-edge grading: claims the SCIP oracle did not confirm, which graders judged not real. Scope = a real call credited to the wrong (enclosing) definition; target = a call linked to a definition it does not invoke.',
  '',
);
for (const repo of readdirSync(RUN).filter((d) =>
  existsSync(join(RUN, d, '_compare', 'samples.jsonl')),
)) {
  const s = new Map(jsonl(join(RUN, repo, '_compare', 'samples.jsonl')).map((x) => [x.id, x]));
  const byTool = {};
  for (const g of jsonl(join(RUN, repo, '_grading', 'calls-graded.jsonl'))) {
    const x = s.get(g.id);
    if (!x || x.bucket !== 'unconfirmed-claim') continue;
    const t = (byTool[x.tool] ??= { n: 0, target: 0, scope: 0, patterns: {} });
    t.n++;
    if (g.verdict !== 'not-real') continue;
    const kind = SCOPE_RE.test(g.pattern ?? '') ? 'scope' : 'target';
    t[kind]++;
    (t.patterns[`${kind}: ${g.pattern}`] ??= []).push(g.reason);
  }
  md.push(
    `### ${repo}`,
    '',
    '| tool | graded | wrong target | wrong scope | top patterns (example) |',
    '| --- | ---: | ---: | ---: | --- |',
  );
  for (const [tool, t] of Object.entries(byTool).toSorted((p, q) => p[0].localeCompare(q[0]))) {
    const top = Object.entries(t.patterns)
      .toSorted((p, q) => q[1].length - p[1].length)
      .slice(0, 3)
      .map(([p, rs]) => `**${p}** ×${rs.length}: ${rs[0].replaceAll('|', '\\|')}`)
      .join('<br>');
    md.push(`| ${tool} | ${t.n} | ${t.target} | ${t.scope} | ${top || '–'} |`);
  }
  md.push('');
}
writeFileSync(join(RUN, 'FINDINGS.md'), md.join('\n') + '\n');
console.log(`-> ${join(RUN, 'FINDINGS.md')}`);
