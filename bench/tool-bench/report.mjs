#!/usr/bin/env node
// Roll a run up into report.json + REPORT.md: performance, graph completeness, accuracy (oracle +
// graded), analytics layers, features, findings quality.
//   node report.mjs --date <run> [--out <dir>]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const a = process.argv.slice(2);
const opt = (k, d) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : d);
const HERE = resolve(import.meta.dirname);
const ROOT = process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench');
const DATE = opt('date');
const RUN = join(ROOT, 'runs', DATE);
const OUT = opt('out', RUN);

const readJson = (f, d = null) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const readJsonl = (f) =>
  existsSync(f)
    ? readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : [];
const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
const repos = readdirSync(RUN).filter(
  (d) => !d.startsWith('_') && !d.includes('.') && existsSync(join(RUN, d)),
);
const toolDirs = readdirSync(join(HERE, 'adapters')).filter((t) =>
  existsSync(join(HERE, 'adapters', t, 'build.sh')),
);

// ------------------------------------------------------------------ grades
const callGrades = new Map();
for (const repo of repos) {
  const g = join(RUN, repo, '_grading');
  if (!existsSync(g)) continue;
  for (const f of readdirSync(g).filter((x) => x.startsWith('calls-')))
    for (const x of readJsonl(join(g, f))) callGrades.set(x.id, x);
}
const findingGrades = new Map();
const gdir = join(RUN, '_grading');
if (existsSync(gdir))
  for (const f of readdirSync(gdir).filter(
    (x) => x.startsWith('findings-') && x.endsWith('.jsonl') && !x.includes('samples'),
  ))
    for (const x of readJsonl(join(gdir, f))) findingGrades.set(x.id, x);
const findingSamples = readJsonl(join(gdir, 'findings-samples.jsonl'));

// ------------------------------------------------------------------ per repo x tool
// A not-real verdict whose pattern is about WHICH definition gets credited with a real call (a call
// inside a nested function or returned object credited to the outer one; a callback passed, not
// called) is a granularity error. Every other not-real is a wrong target: the tool linked a call to
// a definition it does not invoke. "Target" precision counts only the latter.
const SCOPE_RE = /nested|scope|callback|class-body|returned|stored|closure|init/i;
const isScope = (g) => g.verdict === 'not-real' && SCOPE_RE.test(g.pattern ?? '');
const isWrongTarget = (g) => g.verdict === 'not-real' && !isScope(g);
// Findings that are only true or false because the bench stripped tests / scoped to one package.
const ARTIFACT_RE =
  /strip|snapshot|tests? (were|are) (absent|removed|missing)|test helper|single package|tests absent/i;
function cpuOf(b) {
  return b ? Math.max(b.cpuS ?? 0, b.treeCpuS ?? 0) : null;
}
const rows = [];
for (const repo of repos) {
  const summary = readJson(join(RUN, repo, '_compare', 'summary.json'), { perTool: {} });
  const samples = readJsonl(join(RUN, repo, '_compare', 'samples.jsonl'));
  const ws = readJson(join(ROOT, 'ws', `${repo}.json`), {});
  // Oracle precision from graded oracle-claim samples.
  const og = samples
    .filter((s) => s.bucket === 'oracle-claim')
    .map((s) => callGrades.get(s.id))
    .filter(Boolean);
  const ogd = og.filter((g) => g.verdict !== 'undeterminable');
  const oraclePTarget = ogd.length ? 1 - ogd.filter(isWrongTarget).length / ogd.length : null;
  const oracleP = og.length
    ? og.filter((g) => g.verdict === 'real').length /
      og.filter((g) => g.verdict !== 'undeterminable').length
    : null;
  for (const tool of toolDirs) {
    const dir = join(RUN, repo, tool);
    if (!existsSync(dir)) continue;
    const m = readJson(join(dir, 'measure.json'), {});
    const an = readJson(join(dir, 'norm', 'analytics.json'), {});
    const s = summary.perTool[tool] ?? null;
    // CPU: /usr/bin/time only sees children it reaps; a tool whose daemon or worker is reparented
    // shows near-zero there, so take the larger of rusage and the process-tree sampler.
    const build = (m.build ?? [])
      .filter((b) => b.code === 0)
      .map((b) => ({ ...b, cpuMax: cpuOf(b) }));
    const med = (k) => {
      const xs = build
        .map((b) => b[k])
        .filter((x) => x != null)
        .toSorted((p, q) => p - q);
      return xs.length ? xs[Math.floor(xs.length / 2)] : null;
    };
    const status = m.build?.length
      ? build.length
        ? 'ok'
        : m.build.some((b) => b.code === 65)
          ? 'skipped-license'
          : m.build.some((b) => b.timedOut)
            ? 'timeout'
            : 'failed'
      : 'not-run';
    // Graded accuracy.
    const mine = samples.filter((x) => x.tool === tool);
    const gU = mine
      .filter((x) => x.bucket === 'unconfirmed-claim')
      .map((x) => callGrades.get(x.id))
      .filter((g) => g && g.verdict !== 'undeterminable');
    const gM = mine
      .filter((x) => x.bucket === 'missed-oracle-edge')
      .map((x) => callGrades.get(x.id))
      .filter((g) => g && g.verdict !== 'undeterminable');
    const falseRate = gU.length
      ? gU.filter((g) => g.verdict === 'not-real').length / gU.length
      : null;
    const trueMissRate = gM.length
      ? gM.filter((g) => g.verdict === 'real').length / gM.length
      : null;
    const targetFalseRate = gU.length ? gU.filter(isWrongTarget).length / gU.length : null;
    const scopeRate = gU.length ? gU.filter(isScope).length / gU.length : null;
    let estTargetPrecision = null;
    let estWrongTargets = null;
    if (s?.oracle && targetFalseRate != null && s.oracle.edgesCheckable) {
      const conf = s.oracle.edgesConfirmed * (oraclePTarget ?? 1);
      estTargetPrecision =
        (conf + s.oracle.unconfirmed * (1 - targetFalseRate)) / s.oracle.edgesCheckable;
      estWrongTargets = Math.round(
        s.oracle.unconfirmed * targetFalseRate +
          s.oracle.edgesConfirmed * (1 - (oraclePTarget ?? 1)),
      );
    } else if (s?.oracle && s.oracle.edgesCheckable && s.oracle.unconfirmed === 0) {
      estTargetPrecision = oraclePTarget ?? 1;
      estWrongTargets = Math.round(s.oracle.edgesConfirmed * (1 - (oraclePTarget ?? 1)));
    }
    let estPrecision = null;
    let estFalseEdges = null;
    if (s?.oracle && s.oracle.edgesCheckable && s.oracle.unconfirmed === 0) {
      estPrecision = oracleP ?? 1;
      estFalseEdges = Math.round(s.oracle.edgesConfirmed * (1 - (oracleP ?? 1)));
    }
    if (s?.oracle && falseRate != null && s.oracle.edgesCheckable) {
      const conf = s.oracle.edgesConfirmed * (oracleP ?? 1);
      const unconfReal = s.oracle.unconfirmed * (1 - falseRate);
      estPrecision = (conf + unconfReal) / s.oracle.edgesCheckable;
      estFalseEdges = Math.round(
        s.oracle.unconfirmed * falseRate + s.oracle.edgesConfirmed * (1 - (oracleP ?? 1)),
      );
    }
    // Findings quality.
    const fs = findingSamples.filter((x) => x.repo === repo && x.tool === tool);
    const fgAll = fs.map((x) => findingGrades.get(x.id)).filter(Boolean);
    // An artifact only excuses a wrong/noise verdict; a true fix or insight always counts.
    const isArtifact = (g) =>
      (g.actionable === 'wrong' || g.actionable === 'noise') && ARTIFACT_RE.test(g.reason ?? '');
    const artifacts = fgAll.filter(isArtifact).length;
    const fg = fgAll.filter((g) => !isArtifact(g));
    const count = (k) => fg.filter((g) => g.actionable === k).length;
    rows.push({
      repo,
      tool,
      status,
      repoFiles: ws.files,
      repoLines: ws.lines,
      buildWallS: r3(med('wallS')),
      buildCpuS: r3(med('cpuMax')),
      incrCpuS: r3(cpuOf(m.incr)),
      findingsCpuS: r3(cpuOf(m.findings)),
      peakRssMb: build.length
        ? Math.round(
            Math.max(...build.map((b) => Math.max(b.maxProcRssMb ?? 0, b.treePeakRssMb ?? 0))),
          )
        : null,
      findingsWallS: r3(m.findings?.wallS),
      findingsPeakRssMb: m.findings
        ? Math.round(Math.max(m.findings.maxProcRssMb ?? 0, m.findings.treePeakRssMb ?? 0))
        : null,
      incrMode: m.incr?.mode ?? null,
      incrWallS: r3(m.incr?.wallS),
      incrReportedMs: m.incr?.reportedMs ?? null,
      incrPicksUpEdit: m.incr?.picksUpEdit ?? null,
      ...(s
        ? {
            nativeNodes: s.nativeNodes,
            nativeEdges: s.nativeEdges,
            defsCallable: s.defsCallable,
            defsType: s.defsType,
            uniqueDefs: s.uniqueDefs,
            callSites: s.sites,
            resolvedSites: s.resolvedSites,
            siteless: s.sites > 0 && s.siteless / s.sites > 0.5,
            callEdges: s.edges,
            consensusEdgesHeld: s.consensusEdgesHeld,
            uniqueEdges: s.uniqueEdges,
            imports: s.imports,
            resolvedImports: s.resolvedImports,
            findings: s.findings,
            flows: s.flows,
            metrics: s.metrics,
          }
        : {}),
      oracle: s?.oracle ?? null,
      oraclePrecisionGraded: r3(oracleP),
      oracleTargetPrecisionGraded: r3(oraclePTarget),
      graded: {
        unconfirmedGraded: gU.length,
        falseRate: r3(falseRate),
        missedGraded: gM.length,
        trueMissRate: r3(trueMissRate),
        estPrecision: r3(estPrecision),
        estFalseEdges,
        targetFalseRate: r3(targetFalseRate),
        scopeRate: r3(scopeRate),
        estTargetPrecision: r3(estTargetPrecision),
        estWrongTargets,
        patterns: Object.fromEntries(
          Object.entries(
            gU
              .filter((g) => g.verdict === 'not-real')
              .reduce((o, g) => ((o[g.pattern] = (o[g.pattern] ?? 0) + 1), o), {}),
          ).toSorted((p, q) => q[1] - p[1]),
        ),
      },
      findingsQuality: {
        sampled: fs.length,
        graded: fg.length,
        valid: fg.filter((g) => g.valid === true).length,
        invalid: fg.filter((g) => g.valid === false).length,
        fix: count('fix'),
        insight: count('insight'),
        noise: count('noise'),
        wrong: count('wrong'),
        artifacts,
        usefulRate: fg.length ? r3((count('fix') + count('insight')) / fg.length) : null,
      },
      analytics: an,
    });
  }
}

const features = Object.fromEntries(
  toolDirs
    .map((t) => [t, readJson(join(HERE, 'adapters', t, 'features.json'))])
    .filter(([, f]) => f),
);
const host = readJson(join(RUN, 'host.json'));
const report = {
  date: DATE,
  host,
  repos: repos.map((r) => ({ name: r, ...readJson(join(ROOT, 'ws', `${r}.json`), {}) })),
  rows,
  features,
  consensus: Object.fromEntries(
    repos.map((r) => [r, readJson(join(RUN, r, '_compare', 'summary.json'))]),
  ),
};
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));

// ------------------------------------------------------------------ markdown
const md = [];
const fmt = (x, d = 1) =>
  x == null
    ? '–'
    : typeof x === 'number'
      ? Number.isInteger(x)
        ? x.toLocaleString('en-US')
        : x.toFixed(d)
      : String(x);
const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
md.push(`# Code-graph tool benchmark: ${DATE}`, '');
md.push(
  `Host: ${host?.cpuModel ?? '?'} (${host?.cpus} cores), ${host?.memGb} GB, macOS ${host?.os}. Each tool ran alone.`,
  '',
);
md.push('| repo | commit | files | lines |', '| --- | --- | ---: | ---: |');
for (const r of report.repos)
  md.push(
    `| ${r.name} | \`${String(r.commit).slice(0, 10)}\` | ${fmt(r.files)} | ${fmt(r.lines)} |`,
  );
for (const repo of repos) {
  const rs = rows.filter((r) => r.repo === repo);
  md.push(
    '',
    `## ${repo}`,
    '',
    '### Cost',
    '',
    '| tool | status | build wall s | CPU s | peak RSS MB | incremental | edit→updated | picks up edit |',
    '| --- | --- | ---: | ---: | ---: | --- | ---: | --- |',
  );
  for (const r of rs)
    md.push(
      `| ${r.tool} | ${r.status} | ${fmt(r.buildWallS)} | ${fmt(r.buildCpuS)} | ${fmt(r.peakRssMb)} | ${r.status !== 'ok' ? '–' : (r.incrMode ?? '–')} | ${r.status !== 'ok' ? '–' : r.incrReportedMs != null ? `${fmt(r.incrReportedMs, 0)} ms` : r.incrWallS != null ? `${fmt(r.incrWallS)} s` : '–'} | ${r.status !== 'ok' ? '–' : (r.incrPicksUpEdit ?? '–')} |`,
    );
  md.push(
    '',
    '### Graph completeness and accuracy',
    '',
    `Oracle = SCIP; its own graded precision: ${pct(rs[0]?.oracleTargetPrecisionGraded)} target / ${pct(rs[0]?.oraclePrecisionGraded)} strict. Wrong target = the tool linked a call to a definition it does not invoke (a lie). Strict also counts scope-attribution errors (a real call credited to the enclosing definition instead of a nested one).`,
    '',
    '| tool | nodes | edges | callable defs | type defs | call sites | resolved | call edges | consensus edges held | P vs oracle | R vs oracle | graded wrong-target rate | est. target precision | est. wrong-target edges | est. strict precision |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const r of rs.filter((x) => x.status === 'ok'))
    md.push(
      `| ${r.tool} | ${fmt(r.nativeNodes)} | ${fmt(r.nativeEdges)} | ${fmt(r.defsCallable)} | ${fmt(r.defsType)} | ${r.siteless ? 'siteless' : fmt(r.callSites)} | ${r.siteless ? '–' : fmt(r.resolvedSites)} | ${fmt(r.callEdges)} | ${fmt(r.consensusEdgesHeld)} | ${pct(r.oracle?.edgePrecisionVsOracle)} | ${pct(r.oracle?.edgeRecallVsOracle)} | ${pct(r.graded.targetFalseRate)} (n=${r.graded.unconfirmedGraded}) | ${pct(r.graded.estTargetPrecision)} | ${fmt(r.graded.estWrongTargets)} | ${pct(r.graded.estPrecision)} |`,
    );
  md.push(
    '',
    '### Findings',
    '',
    '| tool | findings | flows | sampled | bench artifacts | fix | insight | noise | wrong | useful |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const r of rs.filter((x) => x.status === 'ok')) {
    const q = r.findingsQuality;
    md.push(
      `| ${r.tool} | ${fmt(r.findings)} | ${fmt(r.flows)} | ${q.sampled} | ${q.artifacts} | ${q.fix} | ${q.insight} | ${q.noise} | ${q.wrong} | ${pct(q.usefulRate)} |`,
    );
  }
}
const ids = [
  'mcp',
  'vscodePlugin',
  'graphDatabase',
  'cypher',
  'otherQueryLanguage',
  'liveUpdates',
  'incremental',
  'codeIntelHints',
  'webUi',
  'callGraph',
  'typeResolution',
  'cfg',
  'dataflow',
  'taint',
  'community',
  'cyclomatic',
  'cohesion',
  'betweenness',
  'deadCode',
  'securityRules',
  'fixSuggestions',
  'llmRequired',
  'offline',
];
const mark = { yes: '●', partial: '◐', no: '○' };
md.push(
  '',
  '## Features and analytics layers',
  '',
  `| feature | ${Object.keys(features).join(' | ')} |`,
  `| --- | ${Object.keys(features)
    .map(() => ':---:')
    .join(' | ')} |`,
);
for (const id of ids)
  md.push(
    `| ${id} | ${Object.values(features)
      .map((f) => mark[f.features?.[id]?.value] ?? '?')
      .join(' | ')} |`,
  );
md.push('', '● yes  ◐ partial  ○ no. Evidence per cell is in `adapters/<tool>/features.json`.');
writeFileSync(join(OUT, 'REPORT.md'), md.join('\n') + '\n');
console.log(`report -> ${join(OUT, 'report.json')}, ${join(OUT, 'REPORT.md')}`);
