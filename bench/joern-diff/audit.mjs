#!/usr/bin/env node
// Blind re-grade audit: measures how often two independent graders agree.
//
//   node audit.mjs pick <run-dir> [fraction=0.1] [project...]   (default: every project; seeded per project)
//     For every project and every graded bucket, picks a seeded random `fraction` of the graded
//     samples (at least one), writes them to <project>/audit/<bucket>.jsonl and one grader brief per
//     project to <run-dir>/_grading/audit-<project>.md. The brief names no earlier verdict.
//
//   node audit.mjs compare <run-dir>
//     Joins <project>/audit-graded/*.jsonl to <project>/graded/*.jsonl by id and writes
//     <run-dir>/_report/audit.json and audit-disagreements.jsonl: agreement on the cpg verdict,
//     the Joern verdict, the truth's kind and the recomputed winner, with Cohen's kappa.
import fs from 'node:fs';
import path from 'node:path';

const SEED = 20261214;
const RUBRIC = path.join(path.dirname(new URL(import.meta.url).pathname), 'GRADING.md');

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readJsonl(f) {
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, 'utf8')
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l));
}

function projects(runDir) {
  return fs
    .readdirSync(runDir)
    .filter((p) => !p.startsWith('_') && fs.existsSync(path.join(runDir, p, 'graded')))
    .toSorted();
}

/** The corpus row for a project: its workspace root. */
function workspaceOf(runDir, name) {
  const rows = fs.readFileSync(path.join(runDir, 'corpus.tsv'), 'utf8').split('\n');
  for (const r of rows) {
    const [n, dir, sub] = r.split('\t');
    if (n === name) return path.join(process.env.HOME, 'projects/foss', dir, sub);
  }
  throw new Error(`no corpus row for ${name}`);
}

/** A seed per project, so a project's picks do not depend on which other projects are in the run. */
function seedFor(project) {
  let h = SEED;
  for (const ch of project) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function pick(runDir, fraction, only) {
  let total = 0;
  for (const p of projects(runDir)) {
    if (only.length && !only.includes(p)) continue;
    const rand = mulberry32(seedFor(p));
    const auditDir = path.join(runDir, p, 'audit');
    fs.mkdirSync(auditDir, { recursive: true });
    const lines = [];
    for (const f of fs.readdirSync(path.join(runDir, p, 'graded')).toSorted()) {
      if (!f.endsWith('.jsonl')) continue;
      const gradedIds = new Set(readJsonl(path.join(runDir, p, 'graded', f)).map((g) => g.id));
      const samples = readJsonl(path.join(runDir, p, 'samples', f)).filter((s) =>
        gradedIds.has(s.id),
      );
      if (samples.length === 0) continue;
      const k = Math.max(1, Math.round(samples.length * fraction));
      const order = samples.map((s) => [rand(), s]).toSorted((a, b) => a[0] - b[0]);
      const chosen = order.slice(0, k).map((x) => x[1]);
      fs.writeFileSync(
        path.join(auditDir, f),
        chosen.map((s) => JSON.stringify(s)).join('\n') + '\n',
      );
      lines.push(
        `   - samples: ${path.join(auditDir, f)} (${chosen.length} samples) -> output: ${path.join(runDir, p, 'audit-graded', f)}`,
      );
      total += chosen.length;
    }
    fs.mkdirSync(path.join(runDir, p, 'audit-graded'), { recursive: true });
    const brief = `# Audit grading task: ${p}

You are grading a code-analysis benchmark: two static-analysis tools (cpg and Joern) disagree, or agree, about the code graph, and you decide from the source code which is right. Be equally skeptical of both.

1. Read the rubric in full first: ${RUBRIC}
2. Workspace root (every \`file\` path is relative to it): ${workspaceOf(runDir, p)}
3. For every sample, open the real source files and trace it (imports, class bodies, base classes, annotations, assignments, re-exports). The excerpts are only a starting point. For TypeScript, follow imports through index files and path aliases (tsconfig.json \`paths\`). Trace each sample on its own: do not fill \`evidence\` from a template.
4. Do not modify anything under the workspace and do not run its code. Do not open ${path.join(runDir, p, 'graded')} or ${path.join(runDir, p, 'audit-graded')} beyond your own output files: those hold earlier verdicts. You may read the tools' own outputs in ${path.join(runDir, p)} (\`cpg-nodes.jsonl\`, \`joern-*.jsonl\`, \`samples/\`) where the rubric says to check them.
5. Write verdicts, exactly one JSON object per line in the rubric's output format, one line per sample \`id\`, nothing else in the file:

${lines.join('\n')}

6. When done, reply with only: per output file, the number of lines written and counts of cpg verdicts, joern verdicts and winners.
`;
    fs.writeFileSync(path.join(runDir, '_grading', `audit-${p}.md`), brief);
  }
  console.log(`audit picked ${total} samples`);
}

const RANK = { correct: 4, partial: 3, abstained: 2, missed: 1, wrong: 0 };
const OK = new Set(['correct', 'abstained']);
const BAD = new Set(['wrong', 'missed']);
function winnerOf(c, j) {
  if (OK.has(c) && OK.has(j)) return 'both';
  if (BAD.has(c) && BAD.has(j)) return 'neither';
  const rc = RANK[c] ?? -1;
  const rj = RANK[j] ?? -1;
  return rc === rj ? 'both' : rc > rj ? 'cpg' : 'joern';
}
const truthKind = (t) => String(t ?? '').split(':')[0];

/** Raw agreement and Cohen's kappa over paired labels. */
function kappa(pairs) {
  const n = pairs.length;
  if (n === 0) return { n, agree: 0, kappa: null };
  const agree = pairs.filter(([a, b]) => a === b).length;
  const po = agree / n;
  const labels = new Set(pairs.flat());
  let pe = 0;
  for (const l of labels) {
    pe +=
      (pairs.filter(([a]) => a === l).length / n) * (pairs.filter(([, b]) => b === l).length / n);
  }
  return {
    n,
    agree,
    rate: +po.toFixed(3),
    kappa: pe === 1 ? null : +((po - pe) / (1 - pe)).toFixed(3),
  };
}

function compare(runDir) {
  const pairs = { cpg: [], joern: [], truthKind: [], winner: [] };
  const byProject = {};
  const diffs = [];
  let missing = 0;
  for (const p of projects(runDir)) {
    const dir = path.join(runDir, p, 'audit-graded');
    if (!fs.existsSync(dir)) continue;
    const pp = { cpg: [], joern: [], winner: [] };
    for (const f of fs.readdirSync(dir).toSorted()) {
      const first = new Map(readJsonl(path.join(runDir, p, 'graded', f)).map((g) => [g.id, g]));
      const picked = readJsonl(path.join(runDir, p, 'audit', f)).map((s) => s.id);
      const second = new Map(readJsonl(path.join(dir, f)).map((g) => [g.id, g]));
      for (const id of picked) {
        const a = first.get(id);
        const b = second.get(id);
        if (!a || !b) {
          missing++;
          continue;
        }
        const wa = winnerOf(a.cpg, a.joern);
        const wb = winnerOf(b.cpg, b.joern);
        for (const [k, x, y] of [
          ['cpg', a.cpg, b.cpg],
          ['joern', a.joern, b.joern],
          ['winner', wa, wb],
        ]) {
          pairs[k].push([x, y]);
          pp[k].push([x, y]);
        }
        pairs.truthKind.push([truthKind(a.truth), truthKind(b.truth)]);
        if (a.cpg !== b.cpg || a.joern !== b.joern) {
          diffs.push({
            project: p,
            bucket: f.replace(/\.jsonl$/, ''),
            id,
            first: { truth: a.truth, cpg: a.cpg, joern: a.joern, winner: wa, evidence: a.evidence },
            audit: { truth: b.truth, cpg: b.cpg, joern: b.joern, winner: wb, evidence: b.evidence },
          });
        }
      }
    }
    byProject[p] = { cpg: kappa(pp.cpg), joern: kappa(pp.joern), winner: kappa(pp.winner) };
  }
  const out = {
    missing,
    overall: {
      cpg: kappa(pairs.cpg),
      joern: kappa(pairs.joern),
      truthKind: kappa(pairs.truthKind),
      winner: kappa(pairs.winner),
    },
    byProject,
  };
  const rep = path.join(runDir, '_report');
  fs.mkdirSync(rep, { recursive: true });
  fs.writeFileSync(path.join(rep, 'audit.json'), JSON.stringify(out, null, 2) + '\n');
  fs.writeFileSync(
    path.join(rep, 'audit-disagreements.jsonl'),
    diffs.map((d) => JSON.stringify(d)).join('\n') + '\n',
  );
  console.log(JSON.stringify(out.overall), `disagreements=${diffs.length} missing=${missing}`);
}

const [cmd, runDir, frac, ...only] = process.argv.slice(2);
if (cmd === 'pick') pick(runDir, Number(frac ?? 0.1), only);
else if (cmd === 'compare') compare(runDir);
else {
  console.error('usage: audit.mjs pick|compare <run-dir> [fraction]');
  process.exit(2);
}
