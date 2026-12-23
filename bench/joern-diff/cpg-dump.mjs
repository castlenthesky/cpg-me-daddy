#!/usr/bin/env node
// Dump the graph cpg builds for a workspace, through the real CLI code path.
//
// Usage: node cpg-dump.mjs <cpg-repo> <workspace> <out-dir> [-- extra cpg analyze args]
//
// Runs `cpg analyze --format=json <workspace>` in-process with the built CLI's run(), wrapping
// createEngine so the GraphPayload that engine.inspect returns is captured. Writes:
//   <out-dir>/cpg-nodes.jsonl   one GraphNode per line
//   <out-dir>/cpg-edges.jsonl   one GraphEdge per line
//   <out-dir>/cpg-analyze.json  the cpg.analyze.report document (findings)
//   <out-dir>/cpg-phases.json   wall-clock ms per phase (index, inspect, analyze+write) and warnings
// Whole-process wall clock and peak RSS come from the caller's /usr/bin/time -v.

import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';

const [cpgRepo, workspace, outDir, ...rest] = process.argv.slice(2);
if (outDir === undefined) {
  process.stderr.write('usage: cpg-dump.mjs <cpg-repo> <workspace> <out-dir> [-- args]\n');
  process.exit(2);
}
const extra = rest[0] === '--' ? rest.slice(1) : rest;
mkdirSync(outDir, { recursive: true });

const req = createRequire(join(resolve(cpgRepo), 'apps/cli/package.json'));
const { run } = req('./dist/run.js');
const engineMod = req('@cpg/engine');
const pkg = req('./package.json');

const phases = { startedAt: new Date().toISOString(), warnings: [] };
const t0 = performance.now();
let payload;

function wrap(engine) {
  return new Proxy(engine, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === 'index') {
        return async (...args) => {
          const s = performance.now();
          const r = await value.apply(target, args);
          phases.indexMs = Math.round(performance.now() - s);
          phases.indexReport = summarizeReport(r);
          return r;
        };
      }
      if (prop === 'inspect') {
        return async (...args) => {
          const s = performance.now();
          const r = await value.apply(target, args);
          phases.inspectMs = Math.round(performance.now() - s);
          payload = r;
          return r;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function summarizeReport(r) {
  if (r === null || typeof r !== 'object') return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    if (Array.isArray(v)) out[k] = v.length;
    else if (v === null || typeof v !== 'object') out[k] = v;
  }
  return out;
}

let stdout = '';
const io = {
  out: (line) => {
    stdout += `${line}\n`;
  },
  err: (line) => {
    if (phases.warnings.length < 2000) phases.warnings.push(line);
  },
  status: () => {},
  env: process.env,
  stdin: { isTty: false, readText: async () => '' },
  isTty: { out: false, err: false },
  now: () => Date.now(),
};

const code = await run(['analyze', '--format=json', ...extra, resolve(workspace)], io, {
  manifest: { bin: 'cpg', version: pkg.version },
  createEngine: (config) =>
    wrap(
      engineMod.createEngine(config, {
        // The CLI's own locators (apps/cli/src/main.ts): basedpyright from CPG_BASEDPYRIGHT, PATH,
        // then the bundled dependency; typescript from CPG_TYPESCRIPT or the workspace's node_modules.
        locateChecker: () =>
          engineMod.locateBasedpyright(
            process.env,
            engineMod.isFileSync,
            engineMod.bundledBasedpyright(),
          ),
        locateTypescript: (root) =>
          engineMod.locateTypescript(process.env, root, engineMod.isFileSync),
        locatePython: engineMod.locateCpython(
          process.env,
          engineMod.isFileSync,
          engineMod.nodeProcessHost(),
          { cwd: tmpdir() },
        ),
      }),
    ),
  cwd: process.cwd(),
  signal: new AbortController().signal,
});
phases.exitCode = code;
phases.analyzeMs =
  Math.round(performance.now() - t0) - (phases.indexMs ?? 0) - (phases.inspectMs ?? 0);

writeFileSync(join(outDir, 'cpg-analyze.json'), stdout);
if (payload !== undefined) {
  const w0 = performance.now();
  for (const [name, rows] of [
    ['cpg-nodes.jsonl', payload.nodes],
    ['cpg-edges.jsonl', payload.edges],
  ]) {
    const ws = createWriteStream(join(outDir, name));
    for (const row of rows) {
      if (!ws.write(`${JSON.stringify(row)}\n`)) await new Promise((r) => ws.once('drain', r));
    }
    ws.end();
    await finished(ws);
  }
  phases.writeMs = Math.round(performance.now() - w0);
  phases.nodes = payload.nodes.length;
  phases.edges = payload.edges.length;
}
phases.totalMs = Math.round(performance.now() - t0);
writeFileSync(join(outDir, 'cpg-phases.json'), `${JSON.stringify(phases, null, 2)}\n`);
// exit 3 means "findings at warning or above", which is a normal outcome for a dump.
process.exitCode = payload === undefined ? 1 : 0;
