#!/usr/bin/env node
// Put time and memory that were measured again, apart from the graded run, into that run's run.json files.
//
// Usage: apply-measure.mjs <measure-dir> <run-dir>      then: pipeline.sh finalize <date>
//
// <measure-dir> holds rounds made by run-corpus.sh: cpg-r1, cpg-r2, ... (STEPS=cpg) and joern-r1, ...
// (STEPS=joern). Each step of a run.json (cpg, joern.parse, joern.export) gets:
//   time, mem    the median over the rounds, figure by figure; `mem.atPeak` is that of the round nearest it
//   gradedRun    the time and mem that the graded run itself measured, kept from the first call on
//   measured     where the new figures come from: the folder, each round with its date and figures, the
//                version of the tool, and that it was apart from the graded run
// Graphs, buckets and grades are not touched.
//
// It refuses, and writes nothing at all, when a round is not the same measurement: another cpg commit or a
// cpg tree with changes, another commit of the project, another Joern version, heap cap or scope, a step
// that failed or that has no memory of the whole tree. A project without a new Joern figure keeps its own.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [measureArg, runArg] = process.argv.slice(2);
if (!measureArg || !runArg) {
  console.error('usage: apply-measure.mjs <measure-dir> <run-dir>');
  process.exit(2);
}
const measureDir = resolve(measureArg);
const runDir = resolve(runArg);
const refusals = [];
const refuse = (why) => refusals.push(why);

const readRun = (dir, name) => {
  const path = join(dir, name, 'run.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
/** The project's row of the corpus.tsv that a run was made with: its folder, language and scope. */
const scopeOf = (dir, name) => {
  const path = join(dir, 'corpus.tsv');
  const rows = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  return rows.find((row) => row.split('\t')[0] === name) ?? null;
};
const roundsOf = (tool) =>
  readdirSync(measureDir)
    .filter((name) => new RegExp(`^${tool}-r\\d+$`).test(name))
    .toSorted((a, b) => Number(a.split('-r')[1]) - Number(b.split('-r')[1]));
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const half = sorted.length >> 1;
  const middle = sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
  return Math.round(middle * 100) / 100;
};

const TOOLS = [
  { tool: 'cpg', steps: [{ step: 'cpg', of: (run) => run.cpg }] },
  {
    tool: 'joern',
    steps: [
      { step: 'joern parse', of: (run) => run.joern.parse },
      { step: 'joern export', of: (run) => run.joern.export },
    ],
  },
];

/** Every way in which a round is not the same measurement as the run. */
function check(tool, round, now, run) {
  const at = `${run.name}, ${round}`;
  const same = (what, a, b) => {
    if (a !== b) refuse(`${at}: ${what} is ${a}, the run has ${b}`);
  };
  same('the project commit', now.commit, run.commit);
  same(
    'the row of corpus.tsv',
    scopeOf(join(measureDir, round), run.name),
    scopeOf(runDir, run.name),
  );
  if (tool === 'cpg') {
    same('the cpg commit', now.cpg.commit, run.cpg.commit);
    if (now.cpg.dirty) refuse(`${at}: cpg was measured with uncommitted changes`);
  } else {
    same('the Joern version', now.joern.version, run.joern.version);
    same('the heap cap', now.joern.xmx, run.joern.xmx);
  }
}

/** The new figures of one step, from the rounds that measured it. */
function apply(step, rounds, version) {
  step.gradedRun ??= { time: step.time, mem: step.mem ?? null };
  const of = (pick) => median(rounds.map(({ now }) => pick(now)));
  const peakMB = of((now) => now.mem.peakMB);
  const far = ({ now }) => Math.abs(now.mem.peakMB - peakMB);
  const nearest = rounds.toSorted((a, b) => far(a) - far(b))[0].now;
  step.time = {
    ...nearest.time,
    wallS: of((now) => now.time.wallS),
    cpuS: of((now) => now.time.cpuS),
    maxRssMB: of((now) => now.time.maxRssMB),
  };
  step.mem = { ...nearest.mem, peakMB };
  step.measured = {
    apart: 'measured apart from the graded run',
    from: measureDir,
    ...version,
    rounds: rounds.map(({ round, at, now }) => ({
      round,
      at,
      wallS: now.time.wallS,
      cpuS: now.time.cpuS,
      maxRssMB: now.time.maxRssMB,
      peakMB: now.mem.peakMB,
    })),
  };
}

const names = readdirSync(runDir).filter((name) => readRun(runDir, name));
const said = [];
const runs = names.map((name) => {
  const run = readRun(runDir, name);
  for (const { tool, steps } of TOOLS) {
    // `exit` is -1 for a step that the round did not run.
    const made = roundsOf(tool)
      .map((round) => ({ round, now: readRun(join(measureDir, round), name) }))
      .filter(({ now }) => now && steps[0].of(now).exit !== -1);
    if (made.length === 0) {
      if (tool === 'cpg') refuse(`${name}: no round measured cpg`);
      else {
        const kept = run.joern.parse.mem ? 'as it is' : 'the largest process';
        said.push(`${name}: Joern was not measured again; its figure stays ${kept}`);
      }
      continue;
    }
    for (const { round, now } of made) {
      check(tool, round, now, run);
      for (const { step, of } of steps) {
        if (of(now).exit !== 0)
          refuse(`${name}, ${round}: ${step} ended with exit ${of(now).exit}`);
        else if (!of(now).time) refuse(`${name}, ${round}: ${step} has no time`);
        else if (!of(now).mem) refuse(`${name}, ${round}: ${step} has no memory of the whole tree`);
      }
    }
    if (refusals.length > 0) continue;
    const version =
      tool === 'cpg' ? { cpgCommit: run.cpg.commit } : { joernVersion: run.joern.version };
    for (const { of } of steps)
      apply(
        of(run),
        made.map(({ round, now }) => ({ round, at: now.finishedAt, now: of(now) })),
        version,
      );
    said.push(`${name}: ${tool}, the median of ${made.length} rounds`);
  }
  return run;
});
if (names.length === 0) refuse(`${runDir} holds no run.json`);
if (refusals.length > 0) {
  console.error(`apply-measure: refused, nothing is written:\n${refusals.join('\n')}`);
  process.exit(1);
}
for (const run of runs)
  writeFileSync(join(runDir, run.name, 'run.json'), `${JSON.stringify(run, null, 2)}\n`);
console.log(said.join('\n'));
