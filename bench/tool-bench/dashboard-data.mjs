#!/usr/bin/env node
// Flatten a run into the CSV files the benchmark dashboard attaches:
//   scoreboard.csv  one row per repo x tool (cost, incremental, graph, accuracy, findings quality)
//   features.csv    one row per feature, one column per tool (yes/partial/no)
//   fixes.csv       graded findings that lead to a fix or an insight, with the tool that found them
//   lies.csv        graded false call edges by repo, tool, kind and pattern, with one example
//   repos.csv       the corpus
//   node dashboard-data.mjs --date <run> [--out <dir>]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const a = process.argv.slice(2);
const opt = (k, d) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : d);
const RUN = join(
  process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench'),
  'runs',
  opt('date'),
);
const OUT = opt('out', join(RUN, '_dashboard'));
mkdirSync(OUT, { recursive: true });
const report = JSON.parse(readFileSync(join(RUN, 'report.json'), 'utf8'));
const jsonl = (f) =>
  existsSync(f)
    ? readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : [];
const SCOPE_RE = /nested|scope|callback|class-body|returned|stored|closure|init/i;
const LABEL = {
  cpg: 'cpg-me-daddy',
  joern: 'Joern',
  codyze: 'Codyze (Fraunhofer CPG)',
  codeql: 'CodeQL',
  graphify: 'graphify',
  gitnexus: 'GitNexus',
  'code-review-graph': 'code-review-graph',
  'codebase-memory-mcp': 'codebase-memory-mcp',
  scip: 'SCIP (oracle)',
};
// Not run today: Codyze on the two large repos is scheduled for an overnight run.
const SCHEDULED = [
  ['pydantic-ai', 'codyze'],
  ['mastra', 'codyze'],
];

function esc(v) {
  if (v == null) return '';
  const s = typeof v === 'number' ? String(Math.round(v * 10000) / 10000) : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function csv(rows, cols) {
  return (
    [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n'
  );
}

const score = report.rows.map((r) => ({
  key: `${r.repo}|${r.tool}`,
  repo: r.repo,
  tool: LABEL[r.tool] ?? r.tool,
  status: r.status,
  build_wall_s: r.buildWallS,
  build_cpu_s: r.buildCpuS,
  peak_rss_mb: r.peakRssMb,
  incr_mode: r.status === 'ok' ? r.incrMode : null,
  incr_ms:
    r.status !== 'ok'
      ? null
      : (r.incrReportedMs ?? (r.incrWallS != null ? r.incrWallS * 1000 : null)),
  incr_picks_up_edit: r.status === 'ok' ? r.incrPicksUpEdit : null,
  native_nodes: r.nativeNodes,
  native_edges: r.nativeEdges,
  defs: r.defsCallable != null ? r.defsCallable + r.defsType : null,
  call_edges: r.callEdges,
  precision_vs_oracle: r.oracle?.edgePrecisionVsOracle,
  recall_vs_oracle: r.oracle?.edgeRecallVsOracle,
  graded_claims: r.graded?.unconfirmedGraded,
  wrong_target_rate: r.graded?.targetFalseRate,
  est_target_precision: r.graded?.estTargetPrecision,
  est_wrong_target_edges: r.graded?.estWrongTargets,
  est_strict_precision: r.graded?.estPrecision,
  findings: r.findings,
  taint_flows: r.flows,
  findings_sampled: r.findingsQuality?.sampled,
  f_fix: r.findingsQuality?.fix,
  f_insight: r.findingsQuality?.insight,
  f_noise: r.findingsQuality?.noise,
  f_wrong: r.findingsQuality?.wrong,
  f_artifacts: r.findingsQuality?.artifacts,
  useful_rate: r.findingsQuality?.usefulRate,
}));
for (const [repo, tool] of SCHEDULED)
  if (!score.some((s) => s.key === `${repo}|${tool}`))
    score.push({ key: `${repo}|${tool}`, repo, tool: LABEL[tool], status: 'scheduled' });
for (const s of score) if (s.status === 'skipped-license') s.status = 'skipped (license)';
const cols = Object.keys(score.find((s) => s.status === 'ok'));
writeFileSync(join(OUT, 'scoreboard.csv'), csv(score, cols));

const tools = Object.keys(report.features);
const ids = Object.keys(report.features.cpg.features);
writeFileSync(
  join(OUT, 'features.csv'),
  csv(
    ids.map((id) =>
      Object.fromEntries([
        ['feature', id],
        ...tools.map((t) => [LABEL[t] ?? t, report.features[t].features?.[id]?.value ?? '']),
      ]),
    ),
    ['feature', ...tools.map((t) => LABEL[t] ?? t)],
  ),
);

const fs = new Map(jsonl(join(RUN, '_grading', 'findings-samples.jsonl')).map((x) => [x.id, x]));
const fixes = jsonl(join(RUN, '_grading', 'findings-graded.jsonl'))
  .filter((g) => g.actionable === 'fix' || g.actionable === 'insight')
  .map((g, i) => {
    const s = fs.get(g.id);
    return {
      id: `f${i + 1}`,
      kind: g.actionable,
      repo: s.repo,
      tool: LABEL[s.tool] ?? s.tool,
      rule: s.finding.rule,
      location: `${s.finding.file}:${s.finding.line ?? ''}`,
      severity: g.severity,
      change: g.actionable === 'fix' ? (g.fix ?? g.reason) : g.reason,
    };
  })
  .toSorted((p, q) =>
    p.kind === q.kind
      ? p.repo.localeCompare(q.repo) || p.tool.localeCompare(q.tool)
      : p.kind === 'fix'
        ? -1
        : 1,
  );
writeFileSync(
  join(OUT, 'fixes.csv'),
  csv(fixes, ['id', 'kind', 'repo', 'tool', 'rule', 'location', 'severity', 'change']),
);

const lies = [];
for (const repo of readdirSync(RUN).filter((d) =>
  existsSync(join(RUN, d, '_compare', 'samples.jsonl')),
)) {
  const sm = new Map(jsonl(join(RUN, repo, '_compare', 'samples.jsonl')).map((x) => [x.id, x]));
  const agg = new Map();
  for (const g of jsonl(join(RUN, repo, '_grading', 'calls-graded.jsonl'))) {
    const s = sm.get(g.id);
    if (!s || s.bucket !== 'unconfirmed-claim' || g.verdict !== 'not-real') continue;
    const kind = SCOPE_RE.test(g.pattern ?? '') ? 'wrong scope' : 'wrong target';
    const k = `${repo}|${s.tool}|${kind}|${g.pattern}`;
    if (!agg.has(k))
      agg.set(k, {
        key: k,
        repo,
        tool: LABEL[s.tool] ?? s.tool,
        kind,
        pattern: g.pattern,
        count: 0,
        example: g.reason,
      });
    agg.get(k).count++;
  }
  lies.push(...agg.values());
}
lies.sort((p, q) => q.count - p.count);
writeFileSync(
  join(OUT, 'lies.csv'),
  csv(lies, ['key', 'repo', 'tool', 'kind', 'pattern', 'count', 'example']),
);

// Why each tool misses SCIP's call edges: graded oracle edges the tool lacks, by call shape.
function missShape(pattern) {
  const p = pattern ?? '';
  if (/interface|protocol|abstract|dispatch|virtual|override|inherit/i.test(p))
    return 'interface / protocol / inherited method';
  if (/callback|closure|nested|lambda|arrow/i.test(p)) return 'inside a callback or closure';
  if (/import|re-?export|module|alias/i.test(p)) return 'through an import or alias';
  if (/constructor|new|class/i.test(p)) return 'constructor or class';
  return 'direct call';
}
const missAgg = new Map();
for (const repo of readdirSync(RUN).filter((d) =>
  existsSync(join(RUN, d, '_compare', 'samples.jsonl')),
)) {
  const sm = new Map(jsonl(join(RUN, repo, '_compare', 'samples.jsonl')).map((x) => [x.id, x]));
  for (const g of jsonl(join(RUN, repo, '_grading', 'calls-graded.jsonl'))) {
    const s = sm.get(g.id);
    if (!s || s.bucket !== 'missed-oracle-edge' || g.verdict !== 'real') continue;
    const shape = missShape(g.pattern);
    const k = `${s.tool}|${shape}`;
    if (!missAgg.has(k))
      missAgg.set(k, {
        key: k,
        tool: LABEL[s.tool] ?? s.tool,
        shape,
        count: 0,
        example: `${repo}: ${g.reason}`,
      });
    missAgg.get(k).count++;
  }
}
const misses = [...missAgg.values()].toSorted(
  (p, q) => p.tool.localeCompare(q.tool) || q.count - p.count,
);
writeFileSync(join(OUT, 'misses.csv'), csv(misses, ['key', 'tool', 'shape', 'count', 'example']));

writeFileSync(
  join(OUT, 'repos.csv'),
  csv(
    report.repos.map((r) => ({
      repo: r.name,
      commit: String(r.commit).slice(0, 10),
      scope: r.scope,
      files: r.files,
      lines: r.lines,
    })),
    ['repo', 'commit', 'scope', 'files', 'lines'],
  ),
);
console.log(
  `dashboard CSVs -> ${OUT}: scoreboard ${score.length}, features ${ids.length}, fixes ${fixes.length}, lies ${lies.length}`,
);
