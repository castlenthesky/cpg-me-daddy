#!/usr/bin/env node
// Roll one dated corpus run up into analysis-ready files.
//
// Usage: node aggregate.mjs <runs-root>/<date> [out-dir=<runs-root>/<date>/_report]
// Reads, per project: run.json, cmp-summary.json (and cmp-summary.v2.json when present),
// samples/index.json, graded/*.jsonl, audit-graded/*.jsonl. Writes:
//   projects.csv      one row per project: sizes, timings, memory, definition and call buckets.
//                     *PeakTreeMB is the memory of all the tool's processes at once, empty in a run from
//                     before tree-mem.py; *MaxRssMB is that of the largest single process
//   graded.csv        one row per graded sample (project, bucket, verdicts, pattern, evidence)
//   buckets.csv       one row per project x bucket: population, graded n, verdict counts per tool,
//                     rates with Wilson 95% intervals
//   estimates.csv     per project and tool: projected correct / wrong workspace call links
//   confidence.csv    per project x bucket: evidence variety and blind-audit agreement
//   stats.json        all of the above as one document
// Every rate is the graded share of a seeded sample; projections multiply it by the bucket's
// population and carry the interval along.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dateDir, outArg] = process.argv.slice(2);
const OUT = outArg ?? join(dateDir, '_report');
mkdirSync(OUT, { recursive: true });

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const readJsonl = (p) =>
  existsSync(p)
    ? readFileSync(p, 'utf8')
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => JSON.parse(l))
    : [];

/** Wilson score interval for k successes in n trials, 95%. */
function wilson(k, n) {
  if (n === 0) return { p: null, lo: null, hi: null };
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p: round(p), lo: round(Math.max(0, c - h)), hi: round(Math.min(1, c + h)) };
}
const round = (x) => (x === null ? null : Math.round(x * 1000) / 1000);
const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const toCsv = (rows) => {
  if (rows.length === 0) return '';
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return `${[cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n')}\n`;
};

const VERDICTS = ['correct', 'partial', 'wrong', 'missed', 'abstained'];
const RANK = { correct: 4, partial: 3, abstained: 2, missed: 1, wrong: 0 };
const OK = new Set(['correct', 'abstained']);
const BAD = new Set(['wrong', 'missed']);
/**
 * The rubric's winner rule, recomputed from the two verdicts so every grader is scored alike:
 * both right (correct or abstained) -> both; both wrong (wrong or missed) -> neither; otherwise
 * the better verdict. Graders applied this inconsistently, so their own `winner` is kept only as
 * `graderWinner`.
 */
function winnerOf(c, j) {
  if (OK.has(c) && OK.has(j)) return 'both';
  if (BAD.has(c) && BAD.has(j)) return 'neither';
  const rc = RANK[c] ?? -1;
  const rj = RANK[j] ?? -1;
  return rc === rj ? 'both' : rc > rj ? 'cpg' : 'joern';
}
/**
 * Two rubric rules graders applied unevenly, fixed at read time so the files keep what graders
 * wrote. Neither changes a winner: both verdicts are in OK.
 * - `external:` truth: the best a tool can do is not link, which the rubric calls `abstained`
 *   (some graders wrote `correct`).
 * - `not-a-definition:` truth: the tool that does not list it is `correct` (GRADING.md), not
 *   `abstained`.
 */
function adjust(verdict, truth) {
  const t = truth ?? '';
  if (verdict === 'correct' && t.startsWith('external:')) return 'abstained';
  if (verdict === 'abstained' && t.startsWith('not-a-definition')) return 'correct';
  return verdict;
}
let adjusted = 0;
// Buckets in which each tool made a workspace call link, so its precision is measurable there.
const LINK_BUCKETS = {
  cpg: ['agree', 'agree-not-first', 'disagree', 'cpg-only'],
  joern: ['agree', 'agree-not-first', 'disagree', 'joern-only'],
};

const projects = [];
const graded = [];
const buckets = [];
const estimates = [];
const confidence = [];

const names = readdirSync(dateDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
  .map((d) => d.name)
  .toSorted();

for (const name of names) {
  const dir = join(dateDir, name);
  const run = readJson(join(dir, 'run.json'));
  const cmp = readJson(join(dir, 'cmp-summary.json'));
  const cmp2 = readJson(join(dir, 'cmp-summary.v2.json'));
  const index = readJson(join(dir, 'samples', 'index.json'));
  if (!run) continue;

  const jp = run.joern.parse.time;
  const je = run.joern.export.time;
  projects.push({
    project: name,
    language: run.language,
    commit: run.commit?.slice(0, 12),
    cpgCommit: run.cpg.commit?.slice(0, 12),
    joernVersion: run.joern.version,
    cpgExit: run.cpg.exit,
    joernParseExit: run.joern.parse.exit,
    filesCpg: cmp?.files.cpg,
    filesJoern: cmp?.files.joern,
    filesBoth: cmp?.files.both,
    cpgWallS: run.cpg.time?.wallS,
    cpgCpuS: run.cpg.time?.cpuS,
    cpgPeakTreeMB: run.cpg.mem?.peakMB,
    cpgMaxRssMB: run.cpg.time?.maxRssMB,
    cpgIndexMs: run.cpg.phases?.indexMs,
    cpgNodes: run.cpg.phases?.nodes,
    cpgEdges: run.cpg.phases?.edges,
    joernParseWallS: jp?.wallS,
    joernParseCpuS: jp?.cpuS,
    joernParsePeakTreeMB: run.joern.parse.mem?.peakMB,
    joernParseMaxRssMB: jp?.maxRssMB,
    joernExportWallS: je?.wallS,
    joernNodes: run.joern.meta?.totalNodes,
    methodsCpg: cmp?.methods.cpg,
    methodsJoern: cmp?.methods.joernReal,
    methodsMatched: cmp?.methods.matched,
    methodsCpgOnly: cmp?.methods.cpgOnly,
    methodsJoernOnly: cmp?.methods.joernOnly,
    paramsEqualOrReceiver: cmp
      ? cmp.methods.params.equal + cmp.methods.params.joernPlusReceiver
      : null,
    paramsOther: cmp?.methods.params.other,
    typesCpg: cmp?.types.cpg,
    typesJoern: cmp?.types.joern,
    typesMatched: cmp?.types.matched,
    typesJoernOnly: cmp?.types.joernOnly,
    // The fixed comparator (LEARNINGS M-012/M-013); samples were drawn from the v1 populations.
    typesJoernOnlyV2: cmp2?.types.joernOnly,
    joernTypeDeclsOnMethodLineV2: cmp2
      ? Object.values(cmp2.types.joernTypeDeclsOnMethodLine ?? {}).reduce((a, b) => a + b, 0)
      : null,
    callsCpg: cmp?.calls.cpg,
    callsJoern: cmp?.calls.joern,
    callsMatched: cmp?.calls.matched,
    sitesCpgOnly: cmp?.calls.cpgUnmatched,
    sitesJoernOnly: cmp?.calls.joernUnmatched,
    joernMultiTargetSites: cmp?.calls.joernMultiTargetSites,
    ...Object.fromEntries(
      Object.entries(cmp?.calls.buckets ?? {}).map(([k, v]) => [`bucket:${k}`, v]),
    ),
    inheritAgree: cmp?.inheritance.agree,
    inheritCpgOnly: cmp?.inheritance.cpgOnly,
    inheritJoernOnly: cmp?.inheritance.joernOnly,
  });

  // Graded samples
  const gradedDir = join(dir, 'graded');
  const perBucket = new Map();
  if (existsSync(gradedDir)) {
    for (const f of readdirSync(gradedDir).filter((x) => x.endsWith('.jsonl'))) {
      const sampleFile = join(dir, 'samples', f);
      const samples = new Map(readJsonl(sampleFile).map((s) => [s.id, s]));
      for (const raw of readJsonl(join(gradedDir, f))) {
        const g = { ...raw, cpg: adjust(raw.cpg, raw.truth), joern: adjust(raw.joern, raw.truth) };
        if (g.cpg !== raw.cpg || g.joern !== raw.joern) adjusted++;
        const s = samples.get(g.id);
        const bucket = s?.bucket ?? f.replace(/\.jsonl$/, '').replace('_', ':');
        graded.push({
          project: name,
          bucket,
          id: g.id,
          file: s?.file,
          line: s?.line,
          name: s?.name,
          truth: g.truth,
          dispatch: g.dispatch,
          cpg: g.cpg,
          joern: g.joern,
          winner: winnerOf(g.cpg, g.joern),
          graderWinner: g.winner,
          pattern: g.pattern,
          evidence: g.evidence,
          runtime: g.runtime ?? null,
          normalized: g.normalized ?? null,
          graderCpg: raw.cpg,
          graderJoern: raw.joern,
        });
        if (!perBucket.has(bucket)) perBucket.set(bucket, []);
        perBucket.get(bucket).push(g);
      }
    }
  }

  for (const [bucket, info] of Object.entries(index?.buckets ?? {})) {
    const gs = perBucket.get(bucket) ?? [];
    const row = {
      project: name,
      bucket,
      population: info.population,
      sampled: info.sampled,
      graded: gs.length,
    };
    for (const tool of ['cpg', 'joern']) {
      for (const v of VERDICTS) row[`${tool}:${v}`] = gs.filter((g) => g[tool] === v).length;
      // "right" = correct or a justified abstention; "wrongLink" = a workspace edge that is false.
      const right = gs.filter((g) => g[tool] === 'correct' || g[tool] === 'abstained').length;
      const w = wilson(right, gs.length);
      row[`${tool}:rightRate`] = w.p;
      row[`${tool}:rightLo`] = w.lo;
      row[`${tool}:rightHi`] = w.hi;
    }
    for (const win of ['cpg', 'joern', 'both', 'neither'])
      row[`winner:${win}`] = gs.filter((g) => winnerOf(g.cpg, g.joern) === win).length;
    buckets.push(row);

    // Confidence: a grader that templated its evidence (M-008, M-015) shows few distinct evidence
    // strings; the blind audit's agreement on the same bucket is the direct check.
    if (gs.length > 0) {
      const audit = new Map(
        readJsonl(join(dir, 'audit-graded', `${bucket.replace(':', '_')}.jsonl`)).map((a) => [
          a.id,
          a,
        ]),
      );
      const byId = new Map(gs.map((g) => [g.id, g]));
      let auditN = 0;
      let auditWinnerAgree = 0;
      for (const [id, a] of audit) {
        const g = byId.get(id);
        if (!g) continue;
        auditN++;
        const wa = winnerOf(adjust(a.cpg, a.truth), adjust(a.joern, a.truth));
        if (wa === winnerOf(adjust(g.cpg, g.truth), adjust(g.joern, g.truth))) auditWinnerAgree++;
      }
      const distinct = new Set(gs.map((g) => (g.evidence ?? '').replace(/\d+/g, '#'))).size;
      const evidenceDistinct = round(distinct / gs.length);
      confidence.push({
        project: name,
        bucket,
        graded: gs.length,
        evidenceDistinct,
        normalizedRows: gs.filter((g) => g.normalized).length,
        auditN,
        auditWinnerAgree,
        flag:
          evidenceDistinct < 0.5
            ? 'templated-evidence'
            : auditN > 0 && auditWinnerAgree < auditN
              ? 'audit-disagreement'
              : '',
      });
    }
  }

  // Projected link precision per tool: in each bucket where the tool made links, the graded share
  // of `correct` (Joern `partial` counts as not correct: its first edge is wrong) times population.
  for (const tool of ['cpg', 'joern']) {
    let links = 0;
    let correct = 0;
    let lo = 0;
    let hi = 0;
    let gradedN = 0;
    const missing = [];
    for (const b of LINK_BUCKETS[tool]) {
      const pop = cmp?.calls.buckets[b] ?? 0;
      if (pop === 0) continue;
      links += pop;
      const gs = perBucket.get(b) ?? [];
      // Graded only where the tool's verdict applies to a link it made.
      const relevant = gs.filter((g) => ['correct', 'partial', 'wrong'].includes(g[tool]));
      if (relevant.length === 0) {
        missing.push(b);
        continue;
      }
      gradedN += relevant.length;
      const k = relevant.filter((g) => g[tool] === 'correct').length;
      const w = wilson(k, relevant.length);
      correct += pop * w.p;
      lo += pop * w.lo;
      hi += pop * w.hi;
    }
    estimates.push({
      project: name,
      tool,
      workspaceLinks: links,
      gradedLinks: gradedN,
      estCorrect: Math.round(correct),
      estCorrectLo: Math.round(lo),
      estCorrectHi: Math.round(hi),
      estPrecision: links > 0 && missing.length === 0 ? round(correct / links) : null,
      ungradedBuckets: missing.join(' '),
    });
  }
}

writeFileSync(join(OUT, 'projects.csv'), toCsv(projects));
writeFileSync(join(OUT, 'graded.csv'), toCsv(graded));
writeFileSync(join(OUT, 'buckets.csv'), toCsv(buckets));
writeFileSync(join(OUT, 'estimates.csv'), toCsv(estimates));
writeFileSync(join(OUT, 'confidence.csv'), toCsv(confidence));
writeFileSync(
  join(OUT, 'stats.json'),
  `${JSON.stringify({ dateDir, generatedAt: new Date().toISOString(), projects, buckets, estimates, confidence, gradedCount: graded.length, verdictsAdjustedAtRead: adjusted }, null, 2)}\n`,
);
process.stdout.write(
  `projects=${projects.length} graded=${graded.length} adjusted=${adjusted} -> ${OUT}\n`,
);
