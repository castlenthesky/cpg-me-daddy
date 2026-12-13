#!/usr/bin/env node
// Draw a seeded random sample from each discrepancy bucket, with source excerpts for grading.
//
// Usage: node sample.mjs <run-dir> <workspace-root> [n=30] [seed=20261213]
// Reads cmp-calls.jsonl and cmp-methods.jsonl. Writes <run-dir>/samples/<bucket>.jsonl, one
// record per sampled item with an `id`, the comparator's row, and `excerpts`: the call site
// (+-4 lines) and each claimed target's first 3 lines. Also writes samples/index.json with the
// population size of every bucket, so a graded rate can be projected back onto it.

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [runDir, wsArg, nArg, seedArg] = process.argv.slice(2);
const WS = resolve(wsArg);
const N = Number(nArg ?? 30);
let seed = Number(seedArg ?? 20261213) >>> 0;
const rand = () => {
  // mulberry32: small, seeded, reproducible across runs
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const fileCache = new Map();
function lines(file) {
  if (!fileCache.has(file)) {
    const p = join(WS, file);
    fileCache.set(file, existsSync(p) ? readFileSync(p, 'utf8').split('\n') : null);
  }
  return fileCache.get(file);
}
function excerpt(file, line, before, after) {
  const ls = lines(file);
  if (!ls || !line) return null;
  const from = Math.max(1, line - before);
  const to = Math.min(ls.length, line + after);
  const out = [];
  for (let i = from; i <= to; i++)
    out.push(`${String(i).padStart(5)}${i === line ? '>' : ' '} ${ls[i - 1]}`);
  return `${file}:${line}\n${out.join('\n')}`;
}
const targetExcerpt = (key) => {
  const i = key.lastIndexOf(':');
  return excerpt(key.slice(0, i), Number(key.slice(i + 1)), 0, 3);
};

const buckets = new Map();
for (const name of ['cmp-calls.jsonl', 'cmp-methods.jsonl']) {
  const p = join(runDir, name);
  if (!existsSync(p)) continue;
  const rl = createInterface({ input: createReadStream(p), crlfDelay: Infinity });
  for await (const l of rl) {
    if (!l) continue;
    const row = JSON.parse(l);
    if (!buckets.has(row.bucket)) buckets.set(row.bucket, []);
    buckets.get(row.bucket).push(row);
  }
}

const dir = join(runDir, 'samples');
mkdirSync(dir, { recursive: true });
// A bucket file from an earlier draw would outlive a bucket that is now empty: clear them all.
for (const f of readdirSync(dir)) if (f.endsWith('.jsonl')) rmSync(join(dir, f));
const index = {};
for (const [bucket, rows] of [...buckets].toSorted((a, b) => (a[0] < b[0] ? -1 : 1))) {
  // Partial Fisher-Yates: the first N of a seeded shuffle.
  const pool = rows.slice();
  const take = Math.min(N, pool.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rand() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = pool.slice(0, take).map((row, i) => {
    const ex = { site: excerpt(row.file, row.line, 4, 4) };
    if (row.cpg) ex.cpgTargets = (row.cpg.targets ?? []).slice(0, 3).map(targetExcerpt);
    if (row.joern)
      ex.joernTargets = (row.joern.first?.length ? row.joern.first : (row.joern.targets ?? []))
        .slice(0, 3)
        .map(targetExcerpt);
    return {
      id: `${bucket.replaceAll(':', '_')}-${String(i + 1).padStart(2, '0')}`,
      ...row,
      excerpts: ex,
    };
  });
  const fname = `${bucket.replaceAll(':', '_')}.jsonl`;
  writeFileSync(join(dir, fname), picked.map((r) => JSON.stringify(r)).join('\n') + '\n');
  index[bucket] = { population: rows.length, sampled: take, file: fname };
}
writeFileSync(
  join(dir, 'index.json'),
  `${JSON.stringify({ n: N, seed: Number(seedArg ?? 20261213), buckets: index }, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(index)}\n`);
