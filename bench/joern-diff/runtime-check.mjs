#!/usr/bin/env node
// Check sampled call sites against call edges observed at runtime (pytrace.py output).
//
// Usage: node runtime-check.mjs <project-run-dir> <runtime-edges.jsonl>
// For each sample in samples/*.jsonl whose site executed (a runtime edge at file:line with the
// callee's name), records what actually ran and whether each tool's claim matches it. Writes
// <run-dir>/runtime-check.jsonl and prints a summary. A site that never ran is skipped: absence of
// an edge is "not exercised", not evidence.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [runDir, edgesFile] = process.argv.slice(2);
const readJsonl = (p) =>
  existsSync(p)
    ? readFileSync(p, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('{'))
        .map((l) => JSON.parse(l))
    : [];

const bySite = new Map();
for (const e of readJsonl(edgesFile)) {
  // Older traces recorded frozen stdlib modules ("<frozen x>:n") as files.
  if (e.target.startsWith('<')) e.target = `external:${e.name}`;
  if (!bySite.has(e.site)) bySite.set(e.site, []);
  bySite.get(e.site).push(e);
}

/** A claimed target "file:line" matches an observed "file:co_firstlineno" in the same file when
 * the observed line is at most 3 lines above (decorators) or equal. */
function claimMatches(claim, observed) {
  if (!observed.startsWith('external:')) {
    const [cf, cl] = [
      claim.slice(0, claim.lastIndexOf(':')),
      Number(claim.slice(claim.lastIndexOf(':') + 1)),
    ];
    const [of, ol] = [
      observed.slice(0, observed.lastIndexOf(':')),
      Number(observed.slice(observed.lastIndexOf(':') + 1)),
    ];
    return cf === of && cl - ol >= 0 && cl - ol <= 3;
  }
  return false;
}

const graded = new Map();
const gdir = join(runDir, 'graded');
if (existsSync(gdir))
  for (const f of readdirSync(gdir)) for (const g of readJsonl(join(gdir, f))) graded.set(g.id, g);

const out = [];
for (const f of readdirSync(join(runDir, 'samples')).filter((x) => x.endsWith('.jsonl'))) {
  for (const s of readJsonl(join(runDir, 'samples', f))) {
    if (!s.cpg && !s.joern) continue;
    // Multi-line calls: the profiler reports the caller's current line, which can be any line of
    // the call expression; look a few lines down too.
    let edges = [];
    for (let l = s.line; l <= s.line + 4 && edges.length === 0; l++)
      edges = (bySite.get(`${s.file}:${l}`) ?? []).filter(
        (e) =>
          e.name === s.name || e.target.endsWith(`.${s.name}`) || e.target === `external:${s.name}`,
      );
    if (edges.length === 0) continue;
    const observed = [...new Set(edges.map((e) => e.target))];
    const cpgClaims = s.cpg?.targets ?? [];
    const joernClaim = s.joern?.first ?? [];
    const inWorkspace = observed.some((o) => !o.startsWith('external:'));
    const judge = (claims) =>
      claims.length === 0
        ? inWorkspace
          ? 'missed'
          : 'abstained'
        : claims.some((c) => observed.some((o) => claimMatches(c, o)))
          ? 'correct'
          : 'wrong';
    const g = graded.get(s.id);
    out.push({
      id: s.id,
      bucket: s.bucket,
      site: `${s.file}:${s.line}`,
      name: s.name,
      observed,
      cpgRuntime: judge(cpgClaims),
      joernRuntime: judge(joernClaim),
      cpgGraded: g?.cpg ?? null,
      joernGraded: g?.joern ?? null,
      graderAgrees:
        g === undefined
          ? null
          : (g.cpg === judge(cpgClaims) || (g.cpg === 'partial' && judge(cpgClaims) === 'wrong')) &&
            (g.joern === judge(joernClaim) ||
              (g.joern === 'partial' && judge(joernClaim) === 'wrong')),
    });
  }
}
writeFileSync(
  join(runDir, 'runtime-check.jsonl'),
  out.map((r) => JSON.stringify(r)).join('\n') + '\n',
);
const agree = out.filter((r) => r.graderAgrees === true).length;
const disagree = out.filter((r) => r.graderAgrees === false);
process.stdout.write(
  `runtime-checked ${out.length} samples; grader agrees ${agree}, disagrees ${disagree.length}, ungraded ${out.filter((r) => r.graderAgrees === null).length}\n`,
);
for (const r of disagree)
  process.stdout.write(
    `  DISAGREE ${r.id} ${r.site} ${r.name}: observed ${r.observed.join(' | ')}; runtime cpg=${r.cpgRuntime} joern=${r.joernRuntime}; graded cpg=${r.cpgGraded} joern=${r.joernGraded}\n`,
  );
