#!/usr/bin/env node
// Write grader briefs for one project's samples.
//
//   node grade-tasks.mjs <run-dir> <project> [max-samples-per-task=45]
//
// Packs <project>/samples/<bucket>.jsonl files (largest first) into tasks of at most
// `max` samples, skipping buckets already graded (graded/<bucket>.jsonl with one line per
// sample). Writes <run-dir>/_grading/<project>-NN.md and prints their paths, one per line.
import fs from 'node:fs';
import path from 'node:path';

const RUBRIC = path.join(path.dirname(new URL(import.meta.url).pathname), 'GRADING.md');
const [runDir, project, maxArg] = process.argv.slice(2);
if (!runDir || !project) {
  console.error('usage: grade-tasks.mjs <run-dir> <project> [max-samples-per-task]');
  process.exit(2);
}
const max = Number(maxArg ?? 45);
const countLines = (f) =>
  fs.existsSync(f)
    ? fs
        .readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => l.trim().startsWith('{')).length
    : 0;

let ws;
for (const r of fs.readFileSync(path.join(runDir, 'corpus.tsv'), 'utf8').split('\n')) {
  const [n, dir, sub] = r.split('\t');
  if (n === project) ws = path.join(process.env.HOME, 'projects/foss', dir, sub);
}
if (!ws) throw new Error(`no corpus row for ${project}`);

const pdir = path.join(runDir, project);
fs.mkdirSync(path.join(pdir, 'graded'), { recursive: true });
const files = fs
  .readdirSync(path.join(pdir, 'samples'))
  .filter((f) => f.endsWith('.jsonl'))
  .map((f) => ({ f, n: countLines(path.join(pdir, 'samples', f)) }))
  .filter(({ f, n }) => n > 0 && countLines(path.join(pdir, 'graded', f)) !== n)
  .toSorted((a, b) => b.n - a.n);

// First-fit decreasing: fewest tasks, none over `max` (a single bigger bucket gets its own task).
const tasks = [];
for (const x of files) {
  const t = tasks.find((task) => task.n + x.n <= max);
  if (t) {
    t.items.push(x);
    t.n += x.n;
  } else tasks.push({ items: [x], n: x.n });
}

fs.mkdirSync(path.join(runDir, '_grading'), { recursive: true });
tasks.forEach((t, i) => {
  const id = `${project}-${String(i + 1).padStart(2, '0')}`;
  const lines = t.items
    .map(
      ({ f, n }) =>
        `   - samples: ${path.join(pdir, 'samples', f)} (${n} samples) -> output: ${path.join(pdir, 'graded', f)}`,
    )
    .join('\n');
  const brief = `# Grading task ${id}

You are grading a code-analysis benchmark: two static-analysis tools (cpg and Joern) disagree, or agree, about the code graph, and you decide from the source code which is right. Be equally skeptical of both.

1. Read the rubric in full first: ${RUBRIC}
2. Workspace root (every \`file\` path is relative to it): ${ws}
3. For every sample, open the real source files and trace it (imports, class bodies, base classes, annotations, assignments, re-exports). The excerpts are only a starting point; \`joern.targets\` lists up to 50 of Joern's candidates. For TypeScript, follow imports through index files and path aliases (tsconfig.json \`paths\`). Trace each sample on its own and write its own \`evidence\`: do not fill \`evidence\` from a template or generate verdicts with a script.
4. Do not modify anything under the workspace and do not run its code.
5. Write verdicts, exactly one JSON object per line in the rubric's output format, one line per sample \`id\`, nothing else in the file:

${lines}

6. When done, reply with only: per output file, the number of lines written and counts of cpg verdicts, joern verdicts and winners; then any verdict that rests on an assumption you could not check.
`;
  const out = path.join(runDir, '_grading', `${id}.md`);
  fs.writeFileSync(out, brief);
  console.log(`${out}\t${t.n}`);
});
