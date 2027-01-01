#!/usr/bin/env node
// Write run.json for one project run: pinned versions, machine, and for each step the GNU `time -v`
// figures (`time`; its maxRssMB is the largest single process) and the memory of the whole process tree
// (`mem`, from tree-mem.py; null when it was not measured). Called by run-project.sh; every field is read
// from disk or a command, never assumed.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';

const [out, name, ws, lang, cpgRepo, joernHome, cpgExit, jpExit, jeExit, cmpExit, xmx] =
  process.argv.slice(2);

const sh = (cmd, args, cwd) => {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};
const readJson = (f) =>
  existsSync(join(out, f)) ? JSON.parse(readFileSync(join(out, f), 'utf8')) : null;

/** The GNU time -v fields that matter, as numbers: seconds and MB. */
function gnuTime(file) {
  const path = join(out, file);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  const field = (label) => {
    const line = text.split('\n').find((l) => l.trim().startsWith(label));
    return line ? line.slice(line.lastIndexOf(': ') + 2).trim() : null;
  };
  const wall = field('Elapsed (wall clock) time');
  let wallS = null;
  if (wall) {
    const parts = wall.split(':').map(Number);
    wallS = parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  const user = Number(field('User time (seconds)'));
  const sys = Number(field('System time (seconds)'));
  return {
    wallS,
    cpuS: Math.round((user + sys) * 100) / 100,
    maxRssMB: Math.round(Number(field('Maximum resident set size (kbytes)')) / 1024),
    exit: Number(field('Exit status')),
    cpuPercent: field('Percent of CPU this job got'),
  };
}

const joernVersion = existsSync(join(joernHome, 'joern'))
  ? (sh(join(joernHome, 'joern'), ['--version']) ?? '').split('\n').pop()
  : null;

const manifest = {
  name,
  workspace: ws,
  language: lang,
  commit: sh('git', ['rev-parse', 'HEAD'], ws),
  commitDate: sh('git', ['log', '-1', '--format=%cI'], ws),
  remote: sh('git', ['remote', 'get-url', 'origin'], ws),
  cpg: {
    commit: sh('git', ['rev-parse', 'HEAD'], cpgRepo),
    dirty: (sh('git', ['status', '--porcelain', '--', 'packages', 'apps'], cpgRepo) ?? '') !== '',
    version: JSON.parse(readFileSync(join(cpgRepo, 'apps/cli/package.json'), 'utf8')).version,
    node: process.version,
    exit: Number(cpgExit),
    time: gnuTime('cpg.time'),
    mem: readJson('cpg.mem.json'),
    phases: readJson('cpg-phases.json'),
  },
  joern: {
    version: joernVersion,
    // `java -version` prints to stderr, so read it through a shell.
    java: sh('sh', ['-c', 'java -version 2>&1 | head -1']) || null,
    xmx: xmx,
    parse: {
      exit: Number(jpExit),
      time: gnuTime('joern-parse.time'),
      mem: readJson('joern-parse.mem.json'),
    },
    export: {
      exit: Number(jeExit),
      time: gnuTime('joern-export.time'),
      mem: readJson('joern-export.mem.json'),
    },
    meta: readJson('joern-meta.json'),
  },
  compare: { exit: Number(cmpExit), time: gnuTime('compare.time') },
  machine: {
    cpus: cpus().length,
    cpuModel: cpus()[0]?.model ?? null,
    memGB: Math.round(totalmem() / 2 ** 30),
    kernel: sh('uname', ['-r']),
  },
  finishedAt: new Date().toISOString(),
};
writeFileSync(join(out, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
