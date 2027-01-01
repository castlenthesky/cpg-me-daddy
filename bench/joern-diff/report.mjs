#!/usr/bin/env node
// Render one dated corpus run as markdown: a page per project and the corpus tables.
//
// Usage: node report.mjs <runs-root>/<date> <docs-evals-dir> [learnings=<docs-evals-dir>/LEARNINGS.md]
// Reads <run>/_report/stats.json and graded.csv (aggregate.mjs) and each project's run.json.
// Writes <docs-evals-dir>/<project>/<date>/README.md and <docs-evals-dir>/corpus/<date>/tables.md,
// and copies the report CSVs to <docs-evals-dir>/corpus/<date>/data/. Every page is generated:
// rerun this after re-aggregating instead of editing them.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [runDir, docsDir, learningsArg] = process.argv.slice(2);
if (docsDir === undefined) {
  process.stderr.write('usage: report.mjs <run-dir> <docs-evals-dir> [learnings.md]\n');
  process.exit(2);
}
const date = basename(runDir);
const report = join(runDir, '_report');
const stats = JSON.parse(readFileSync(join(report, 'stats.json'), 'utf8'));
const learnings = readFileSync(learningsArg ?? join(docsDir, 'LEARNINGS.md'), 'utf8');

/** Minimal CSV reader for the files aggregate.mjs writes (quoted cells, doubled quotes). */
function readCsv(path) {
  const text = readFileSync(path, 'utf8');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const graded = readCsv(join(report, 'graded.csv'));
const confidence = existsSync(join(report, 'confidence.csv'))
  ? readCsv(join(report, 'confidence.csv'))
  : [];

const fmt = (n, d = 0) =>
  n === null || n === undefined || n === '' || Number.isNaN(Number(n))
    ? '–'
    : Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const pct = (p) => (p === null || p === undefined || p === '' ? '–' : `${Math.round(p * 100)}%`);
const ci = (p, lo, hi) => (p === null ? '–' : `${pct(p)} (${pct(lo)}–${pct(hi)})`);
/** The memory of a step: all its processes, which a run from before tree-mem.py did not measure. */
const treeMB = (step) => (step.mem ? `${fmt(step.mem.peakMB)} MB` : 'not measured');
/** Why the one figure of a row is the larger of the two; dashboard-data.py has the same rule. */
const MEMORY_RULE =
  'The sum over all processes counts a page that several of them share once. It is sampled every 0.2 s and can miss a short peak; the figure of the largest process comes from the kernel and misses none. Both are lower bounds, so the larger one counts.';
/** The one figure of a corpus row, by that rule; the largest process alone is said to be that. */
const memoryMB = (step) =>
  step.mem
    ? `${fmt(Math.max(step.mem.peakMB, step.time?.maxRssMB ?? 0))} MB`
    : `${fmt(step.time?.maxRssMB)} MB (largest process)`;
/** Where a step's figures come from when apply-measure.mjs put them in, with their range; else nothing. */
const measuredNote = (label, step) => {
  if (!step.measured) return [];
  const { apart, rounds, cpgCommit, joernVersion } = step.measured;
  const days = [...new Set(rounds.map(({ at }) => at.slice(0, 10)))].join(' and ');
  const range = (key, digits) => {
    const values = rounds.map((round) => round[key]);
    return `${fmt(Math.min(...values), digits)} to ${fmt(Math.max(...values), digits)}`;
  };
  const tool = cpgCommit ? `cpg \`${cpgCommit.slice(0, 8)}\`` : joernVersion;
  return [
    `${label}: the median of ${rounds.length} rounds of ${days}, ${apart} (${tool}). Wall ${range('wallS', 1)} s, all processes ${range('peakMB')} MB.`,
    '',
  ];
};
const table = (head, rows) =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

/**
 * LEARNINGS entries that mention a project. An entry runs from its `**L-012 ...**` / `**M-003 ...**`
 * line to the next entry or heading, tables and lists included.
 */
function entriesFor(project) {
  const re = new RegExp(`\\b${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur && re.test(cur.body)) out.push(`- **${cur.id}**: ${cur.title}`);
  };
  for (const line of learnings.split('\n')) {
    const m = /^\*\*([LM]-\d{3}[a-z]?)\b([^*]*)\*\*/.exec(line);
    if (m || line.startsWith('#')) {
      flush();
      cur = m ? { id: m[1], title: m[2].replace(/^[^:]*:\s*/, '').trim(), body: line } : null;
    } else if (cur) cur.body += `\n${line}`;
  }
  flush();
  return out;
}

/** Counts of graded `pattern`s where `tool` lost (its verdict missed or wrong). */
function lossPatterns(rows, tool) {
  const counts = new Map();
  for (const g of rows) {
    if (g[tool] !== 'missed' && g[tool] !== 'wrong') continue;
    const k = `${g.bucket} · ${g.pattern || '(no pattern)'}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].toSorted((a, b) => b[1] - a[1]).slice(0, 8);
}

const corpusRows = [];
for (const p of stats.projects) {
  const name = p.project;
  const run = JSON.parse(readFileSync(join(runDir, name, 'run.json'), 'utf8'));
  const rows = graded.filter((g) => g.project === name);
  const bks = stats.buckets.filter((b) => b.project === name && b.graded > 0);
  const est = Object.fromEntries(
    stats.estimates.filter((e) => e.project === name).map((e) => [e.tool, e]),
  );
  const conf = confidence.filter((c) => c.project === name && c.flag);
  const wins = { cpg: 0, joern: 0, both: 0, neither: 0 };
  for (const g of rows) wins[g.winner]++;
  const jp = run.joern.parse.time ?? {};
  const je = run.joern.export.time ?? {};
  corpusRows.push({ p, run, wins, est, n: rows.length });

  const md = [
    `# cpg vs Joern: ${name} (${date})`,
    '',
    `Generated by \`bench/joern-diff/report.mjs\` from \`${runDir}/_report\`; do not edit by hand.`,
    `Method and rubric: \`bench/joern-diff/GRADING.md\`. Cross-project findings: \`docs/evals/LEARNINGS.md\`. Corpus view: \`docs/evals/corpus/${date}/\`.`,
    '',
    '## Setup',
    '',
    table(
      ['', ''],
      [
        ['Workspace', `${run.remote ?? name} @ \`${p.commit}\` (${run.commitDate ?? '?'})`],
        ['Scope', `\`${run.workspace.replace(/^.*\/foss\//, '')}\`, frontend \`${run.language}\``],
        ['cpg', `\`${p.cpgCommit}\`${run.cpg.dirty ? ' (dirty tree)' : ''}, Node ${run.cpg.node}`],
        [
          'Joern',
          `${p.joernVersion}, Java ${run.joern.java ?? '(not recorded)'}, heap cap ${run.joern.xmx}`,
        ],
        [
          'Machine',
          `${run.machine.cpuModel}, ${run.machine.cpus} CPUs, ${run.machine.memGB} GB, Linux ${run.machine.kernel}`,
        ],
        ['Run data', `\`${join(runDir, name)}\``],
      ],
    ),
    '',
    '## Cost',
    '',
    table(
      ['', 'wall', 'CPU', 'peak memory, all processes', 'largest process'],
      [
        [
          'cpg analyze',
          `${fmt(p.cpgWallS, 1)} s`,
          `${fmt(p.cpgCpuS, 1)} s`,
          treeMB(run.cpg),
          `${fmt(p.cpgMaxRssMB)} MB`,
        ],
        [
          'Joern parse',
          `${fmt(jp.wallS, 1)} s`,
          `${fmt(jp.cpuS, 1)} s`,
          treeMB(run.joern.parse),
          `${fmt(jp.maxRssMB)} MB`,
        ],
        [
          'Joern export',
          `${fmt(je.wallS, 1)} s`,
          `${fmt(je.cpuS, 1)} s`,
          treeMB(run.joern.export),
          `${fmt(je.maxRssMB)} MB`,
        ],
      ],
    ),
    '',
    'Joern export is the query script that dumps its graph for comparison; a Joern user pays parse plus queries.',
    '',
    MEMORY_RULE,
    '',
    ...measuredNote('cpg analyze', run.cpg),
    ...measuredNote('Joern parse', run.joern.parse),
    ...measuredNote('Joern export', run.joern.export),
    '## What each tool found',
    '',
    table(
      ['', 'cpg', 'Joern', 'matched'],
      [
        ['files', fmt(p.filesCpg), fmt(p.filesJoern), fmt(p.filesBoth)],
        ['functions', fmt(p.methodsCpg), fmt(p.methodsJoern), fmt(p.methodsMatched)],
        ['types', fmt(p.typesCpg), fmt(p.typesJoern), fmt(p.typesMatched)],
        ['call sites', fmt(p.callsCpg), fmt(p.callsJoern), fmt(p.callsMatched)],
      ],
    ),
    '',
    `Call sites both tools have, by resolution: ${['agree', 'agree-not-first', 'disagree', 'cpg-only', 'joern-only', 'neither', 'both-external-or-none'].map((b) => `${b} ${fmt(p[`bucket:${b}`] ?? 0)}`).join(', ')}. Sites only one tool has: cpg ${fmt(p.sitesCpgOnly)}, Joern ${fmt(p.sitesJoernOnly)}.`,
    p.typesJoernOnlyV2 === null || p.typesJoernOnlyV2 === undefined
      ? ''
      : `\nWith the fixed comparator (LEARNINGS M-012/M-013) types only Joern lists fall from ${fmt(p.typesJoernOnly)} to ${fmt(p.typesJoernOnlyV2)}; samples were drawn before the fix.`,
    '',
    '## Graded samples',
    '',
    `${rows.length} samples, each traced in source by a grader. "Right" is correct or a justified abstention; ranges are Wilson 95% intervals. Winners: cpg ${wins.cpg}, Joern ${wins.joern}, both ${wins.both}, neither ${wins.neither}.`,
    '',
    table(
      [
        'bucket',
        'population',
        'graded',
        'cpg right',
        'Joern right',
        'cpg wins',
        'Joern wins',
        'both',
        'neither',
      ],
      bks.map((b) => [
        b.bucket,
        fmt(b.population),
        b.graded,
        ci(b['cpg:rightRate'], b['cpg:rightLo'], b['cpg:rightHi']),
        ci(b['joern:rightRate'], b['joern:rightLo'], b['joern:rightHi']),
        b['winner:cpg'],
        b['winner:joern'],
        b['winner:both'],
        b['winner:neither'],
      ]),
    ),
    '',
    '## Workspace call links: projected precision',
    '',
    table(
      ['tool', 'links', 'graded', 'projected correct', 'precision'],
      ['cpg', 'joern'].map((t) => [
        t,
        fmt(est[t]?.workspaceLinks),
        fmt(est[t]?.gradedLinks),
        `${fmt(est[t]?.estCorrect)} (${fmt(est[t]?.estCorrectLo)}–${fmt(est[t]?.estCorrectHi)})`,
        est[t]?.estPrecision === null
          ? `– (ungraded: ${est[t]?.ungradedBuckets})`
          : pct(est[t]?.estPrecision),
      ]),
    ),
    '',
    '## Where each tool lost',
    '',
    ...['cpg', 'joern'].flatMap((t) => {
      const l = lossPatterns(rows, t);
      return [
        `**${t === 'cpg' ? 'cpg' : 'Joern'}** (missed or wrong, by bucket and pattern):`,
        '',
        l.length ? l.map(([k, n]) => `- ${n} × ${k}`).join('\n') : '- none',
        '',
      ];
    }),
    '## Grading confidence',
    '',
    conf.length
      ? conf
          .map(
            (c) =>
              `- ${c.bucket}: ${c.flag} (distinct evidence ${pct(c.evidenceDistinct)}, audit winner agreement ${c.auditWinnerAgree}/${c.auditN})`,
          )
          .join('\n')
      : '- No bucket flagged (see `_report/confidence.csv`).',
    '',
    '## Findings (LEARNINGS.md entries that cite this project)',
    '',
    entriesFor(name).join('\n') || '- none',
    '',
  ];
  const dir = join(docsDir, name, date);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), `${md.filter((l) => l !== null).join('\n')}\n`);
}

// ---------------------------------------------------------------- corpus tables
const sum = (f) => corpusRows.reduce((a, r) => a + (Number(f(r)) || 0), 0);
const corpus = [
  `# cpg vs Joern: corpus tables (${date})`,
  '',
  'Generated by `bench/joern-diff/report.mjs`; do not edit by hand. The narrative is `README.md` beside this file.',
  '',
  '## Cost',
  '',
  table(
    [
      'project',
      'lang',
      'files',
      'cpg wall',
      'cpg memory',
      'Joern parse wall',
      'Joern parse CPU',
      'Joern memory',
    ],
    corpusRows.map(({ p, run }) => [
      p.project,
      run.language,
      fmt(p.filesBoth),
      `${fmt(p.cpgWallS, 1)} s`,
      memoryMB(run.cpg),
      `${fmt(run.joern.parse.time?.wallS, 1)} s`,
      `${fmt(run.joern.parse.time?.cpuS, 1)} s`,
      memoryMB(run.joern.parse),
    ]),
  ),
  '',
  `Totals: cpg ${fmt(
    sum((r) => r.p.cpgWallS),
    0,
  )} s wall; Joern parse ${fmt(
    sum((r) => r.run.joern.parse.time?.wallS),
    0,
  )} s wall, ${fmt(
    sum((r) => r.run.joern.parse.time?.cpuS),
    0,
  )} s CPU.`,
  '',
  `Memory: ${MEMORY_RULE}`,
  '',
  '## Accuracy',
  '',
  table(
    [
      'project',
      'graded',
      'cpg wins',
      'Joern wins',
      'both',
      'neither',
      'cpg link precision',
      'Joern link precision',
      'cpg links',
      'Joern links',
    ],
    corpusRows.map(({ p, wins, est, n }) => [
      p.project,
      n,
      wins.cpg,
      wins.joern,
      wins.both,
      wins.neither,
      est.cpg?.estPrecision === null ? '–' : pct(est.cpg?.estPrecision),
      est.joern?.estPrecision === null ? '–' : pct(est.joern?.estPrecision),
      fmt(est.cpg?.workspaceLinks),
      fmt(est.joern?.workspaceLinks),
    ]),
  ),
  '',
  `Totals: ${fmt(sum((r) => r.n))} graded samples; winners cpg ${fmt(sum((r) => r.wins.cpg))}, Joern ${fmt(sum((r) => r.wins.joern))}, both ${fmt(sum((r) => r.wins.both))}, neither ${fmt(sum((r) => r.wins.neither))}. Link precision is projected from graded samples over each tool's workspace call links (aggregate.mjs, estimates.csv).`,
  '',
  '## Graded buckets across the corpus',
  '',
];
const byBucket = new Map();
for (const g of graded) {
  if (!byBucket.has(g.bucket))
    byBucket.set(g.bucket, {
      n: 0,
      cpg: 0,
      joern: 0,
      both: 0,
      neither: 0,
      cpgRight: 0,
      joernRight: 0,
    });
  const b = byBucket.get(g.bucket);
  b.n++;
  b[g.winner]++;
  if (g.cpg === 'correct' || g.cpg === 'abstained') b.cpgRight++;
  if (g.joern === 'correct' || g.joern === 'abstained') b.joernRight++;
}
corpus.push(
  table(
    ['bucket', 'graded', 'cpg right', 'Joern right', 'cpg wins', 'Joern wins', 'both', 'neither'],
    [...byBucket]
      .toSorted((a, b) => b[1].n - a[1].n)
      .map(([k, b]) => [
        k,
        b.n,
        pct(b.cpgRight / b.n),
        pct(b.joernRight / b.n),
        b.cpg,
        b.joern,
        b.both,
        b.neither,
      ]),
  ),
  '',
  'Buckets are not equally weighted across projects (each project samples up to 30 per bucket), so the per-bucket shares describe the samples, not the corpus population.',
  '',
);
const cdir = join(docsDir, 'corpus', date);
mkdirSync(join(cdir, 'data'), { recursive: true });
writeFileSync(join(cdir, 'tables.md'), `${corpus.join('\n')}\n`);
for (const f of [
  'projects.csv',
  'buckets.csv',
  'estimates.csv',
  'confidence.csv',
  'graded.csv',
  'audit.json',
])
  if (existsSync(join(report, f))) copyFileSync(join(report, f), join(cdir, 'data', f));
process.stdout.write(`${corpusRows.length} project pages + corpus tables -> ${docsDir}\n`);
