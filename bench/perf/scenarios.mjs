// The five perf-bench scenarios. Each takes a corpus row and a scratch dir, runs one measured
// process, and returns { ok, metrics, extra }: `metrics` is a flat map of numbers that compare.mjs
// summarises; `extra` holds non-numeric facts (fingerprints, states) that must not change.
//
//   s1-index    cpg index <ws> --store memory
//   s2-analyze  bench/joern-diff/cpg-dump.mjs: index, a full graph read (inspect), analyze; plus the
//               graph fingerprint
//   s3-verify   cpg verify <ws>
//   s4-save     cpg watch <ws>; after ready, 10 appends of a comment line to the save file
//   s5-mcp      the MCP server over stdio: first ready, then a fixed query set over 4 generations
//               (each later generation made by one append to the save file)
//
// The save file is restored byte for byte after S4 and S5, once their process has exited.

import { createHash } from 'node:crypto';
import {
  createReadStream,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { psTable, round, runMeasured, treeOf, treeUsage } from './proc.mjs';

const SAVES = 10;

const sha16 = (arr) =>
  createHash('sha256').update(arr.toSorted().join('\n')).digest('hex').slice(0, 16);
const med = (xs) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
function q(xs, p) {
  const s = xs.toSorted((a, b) => a - b);
  return round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
}
const GENERATIONS = 4;
const QUIET_MS = 1000;
const STEP_TIMEOUT_MS = 120_000;

function base(res) {
  const t = res.time;
  return {
    wallS: round(res.wallMs / 1000),
    cpuS: t.cpuS,
    userS: t.userS,
    sysS: t.sysS,
    maxRssMb: t.maxRssMb,
    footprintMb: t.peakFootprintMb,
    treePeakRssMb: res.tree.treePeakRssMb,
    treeCpuS: res.tree.treeCpuS,
    instructionsG: t.instructions === null ? null : round(t.instructions / 1e9),
    cyclesG: t.cycles === null ? null : round(t.cycles / 1e9),
    pageReclaims: t.pageReclaims,
  };
}

function nodeArgs(ctx, script, args) {
  return [ctx.node, [script, ...args]];
}

/** The node process under /usr/bin/time (its only child). */
function measuredPid(timePid) {
  const table = psTable();
  for (const [pid, p] of table) if (p.ppid === timePid) return pid;
  return timePid;
}

function lines(stream, onLine) {
  createInterface({ input: stream }).on('line', onLine);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withSaveFileRestored(path, fn) {
  const original = readFileSync(path);
  return fn().finally(() => writeFileSync(path, original));
}

export async function s1Index(ctx, row, scratch) {
  const [cmd, args] = nodeArgs(ctx, ctx.cli, [
    'index',
    row.ws,
    '--store',
    'memory',
    '--format',
    'json',
    '--quiet',
  ]);
  const res = await runMeasured(cmd, args, { cwd: ctx.repo, timeFile: join(scratch, 'time.txt') });
  if (res.code !== 0)
    return { ok: false, error: `exit ${res.code}: ${res.stderr.toString().slice(-500)}` };
  const report = JSON.parse(res.stdout.toString()).body;
  let nodes = 0;
  let edges = 0;
  for (const f of report.files) {
    nodes += f.nodes;
    edges += f.edges;
  }
  return {
    ok: true,
    metrics: { ...base(res), filesIndexed: report.walk.filesIndexed, nodes, edges },
    extra: {},
  };
}

/** Keys whose values derive from content digests: left out of the structural fingerprint. */
const DIGEST_KEYS = new Set([
  'revision_id',
  'content_hash',
  'body_hash',
  'interface_hash',
  'extract_build',
]);

function stripDigests(value) {
  if (Array.isArray(value)) return value.map(stripDigests);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).toSorted())
      if (!DIGEST_KEYS.has(k)) out[k] = stripDigests(value[k]);
    return out;
  }
  return value;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).toSorted()) out[k] = sortKeys(value[k]);
    return out;
  }
  return value;
}

/** sha256 over the sorted canonical lines of a jsonl file: strict and digest-free. */
async function fingerprintJsonl(path) {
  const strict = [];
  const structural = [];
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (line === '') continue;
    const v = JSON.parse(line);
    strict.push(JSON.stringify(sortKeys(v)));
    structural.push(JSON.stringify(stripDigests(v)));
  }
  return { count: strict.length, strict: sha16(strict), structural: sha16(structural) };
}

export async function s2Analyze(ctx, row, scratch) {
  const out = join(scratch, 'dump');
  mkdirSync(out, { recursive: true });
  const [cmd, args] = nodeArgs(ctx, join(ctx.repo, 'bench/joern-diff/cpg-dump.mjs'), [
    ctx.repo,
    row.ws,
    out,
  ]);
  const res = await runMeasured(cmd, args, { cwd: ctx.repo, timeFile: join(scratch, 'time.txt') });
  if (res.code !== 0)
    return { ok: false, error: `exit ${res.code}: ${res.stderr.toString().slice(-500)}` };
  const phases = JSON.parse(readFileSync(join(out, 'cpg-phases.json'), 'utf8'));
  const nodes = await fingerprintJsonl(join(out, 'cpg-nodes.jsonl'));
  const edges = await fingerprintJsonl(join(out, 'cpg-edges.jsonl'));
  rmSync(out, { recursive: true, force: true });
  return {
    ok: true,
    metrics: {
      ...base(res),
      indexMs: phases.indexMs,
      inspectMs: phases.inspectMs,
      analyzeMs: phases.analyzeMs ?? phases.analyzeWriteMs ?? null,
      nodes: nodes.count,
      edges: edges.count,
    },
    extra: {
      fingerprintStrict: `${nodes.strict}:${edges.strict}`,
      fingerprintStructural: `${nodes.structural}:${edges.structural}`,
    },
  };
}

export async function s3Verify(ctx, row, scratch) {
  const [cmd, args] = nodeArgs(ctx, ctx.cli, ['verify', row.ws, '--format', 'json']);
  const res = await runMeasured(cmd, args, { cwd: ctx.repo, timeFile: join(scratch, 'time.txt') });
  let state = null;
  try {
    state = JSON.parse(res.stdout.toString()).body.state;
  } catch {
    // reported below
  }
  if (state === null)
    return { ok: false, error: `exit ${res.code}: ${res.stderr.toString().slice(-500)}` };
  return { ok: true, metrics: base(res), extra: { verifyState: state, verifyExit: res.code } };
}

/** Waits until `pred()` is true, polling every 20 ms; throws after `ms`. */
async function until(pred, ms, what) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

export async function s4Save(ctx, row, scratch) {
  const savePath = join(row.ws, row.saveFile);
  return withSaveFileRestored(savePath, async () => {
    const [cmd, args] = nodeArgs(ctx, ctx.cli, ['watch', row.ws, '--quiet']);
    const events = [];
    let lastEventAt = 0;
    const res = await runMeasured(cmd, args, {
      cwd: ctx.repo,
      timeFile: join(scratch, 'time.txt'),
      keepStdout: false,
      onStart(child) {
        lines(child.stdout, (l) => {
          try {
            events.push(JSON.parse(l));
            lastEventAt = Date.now();
          } catch {
            // not an event line
          }
        });
        const t0 = Date.now();
        const result = { saves: [] };
        result.done = (async () => {
          await until(() => events.some((e) => e.kind === 'ready'), STEP_TIMEOUT_MS, 'ready');
          result.readyS = (Date.now() - t0) / 1000;
          const pid = measuredPid(child.pid);
          await sleep(QUIET_MS);
          for (let i = 0; i < SAVES; i++) {
            const before = treeUsage(pid);
            const from = events.length;
            const at = Date.now();
            appendFileSync(
              savePath,
              row.lang === 'py'
                ? `\n# cpg perf bench save ${i}\n`
                : `\n// cpg perf bench save ${i}\n`,
            );
            await until(
              () =>
                events
                  .slice(from)
                  .some(
                    (e) =>
                      e.kind === 'batch' &&
                      e.changes.some((c) => String(c.path).endsWith(row.saveFile)),
                  ),
              STEP_TIMEOUT_MS,
              `batch for save ${i}`,
            );
            const batch = events
              .slice(from)
              .find(
                (e) =>
                  e.kind === 'batch' &&
                  e.changes.some((c) => String(c.path).endsWith(row.saveFile)),
              );
            await until(
              () => Date.now() - lastEventAt >= QUIET_MS,
              STEP_TIMEOUT_MS,
              'quiet after save',
            );
            const after = treeUsage(pid);
            result.saves.push({
              latencyMs: batch.at - at,
              totalMs: batch.latencyMs.total,
              cpuS: round(after.cpuS - before.cpuS),
              rssMb: round(after.rssMb),
              events: events.length - from,
            });
          }
          process.kill(pid, 'SIGINT');
        })().catch((error) => {
          result.error = error;
          child.kill('SIGKILL');
          try {
            process.kill(measuredPid(child.pid), 'SIGKILL');
          } catch {
            // already gone
          }
        });
        return result;
      },
    });
    await res.ctl.done;
    if (res.ctl.error) return { ok: false, error: String(res.ctl.error.message) };
    const s = res.ctl.saves;
    return {
      ok: true,
      metrics: {
        ...base(res),
        readyS: round(res.ctl.readyS),
        saveLatencyMs: med(s.map((x) => x.latencyMs)),
        saveTotalMs: med(s.map((x) => x.totalMs)),
        saveCpuS: med(s.map((x) => x.cpuS)),
        saveCpuSSum: round(s.reduce((a, x) => a + x.cpuS, 0)),
        rssAfterSavesMb: s.at(-1).rssMb,
      },
      extra: { saves: s },
    };
  });
}

/** A minimal MCP client over newline-delimited JSON-RPC on stdio. */
function mcpClient(child) {
  let nextId = 1;
  const pending = new Map();
  lines(child.stdout, (l) => {
    let msg;
    try {
      msg = JSON.parse(l);
    } catch {
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  return {
    notify: (method, params) => send({ jsonrpc: '2.0', method, params }),
    request(method, params) {
      const id = nextId++;
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`mcp ${method} timed out`)), STEP_TIMEOUT_MS);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          if (msg.error) rej(new Error(`mcp ${method}: ${msg.error.message}`));
          else res(msg.result);
        });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },
  };
}

function toolJson(result) {
  const text = result?.content?.[0]?.text ?? '{}';
  try {
    const env = JSON.parse(text);
    return env.result ?? env;
  } catch {
    return { raw: text };
  }
}

export async function s5Mcp(ctx, row, scratch) {
  const savePath = join(row.ws, row.saveFile);
  return withSaveFileRestored(savePath, async () => {
    const [cmd, args] = nodeArgs(ctx, ctx.mcp, ['--workspace', row.ws]);
    const res = await runMeasured(cmd, args, {
      cwd: ctx.repo,
      timeFile: join(scratch, 'time.txt'),
      keepStdout: false,
      onStart(child) {
        const c = mcpClient(child);
        const result = { calls: [], updates: [] };
        const call = async (name, a) => {
          const s = performance.now();
          const r = await c.request('tools/call', { name, arguments: a });
          result.calls.push({ name, ms: performance.now() - s });
          return toolJson(r);
        };
        const t0 = Date.now();
        result.done = (async () => {
          await c.request('initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'cpg-perf-bench', version: '0' },
          });
          c.notify('notifications/initialized', {});
          for (;;) {
            const r = toolJson(
              await c.request('tools/call', {
                name: 'wait_for_ready',
                arguments: { timeout_ms: 30000 },
              }),
            );
            if (r.ready === true) break;
            if (Date.now() - t0 > 10 * 60_000) throw new Error('mcp never ready');
          }
          result.readyS = (Date.now() - t0) / 1000;
          const pid = measuredPid(child.pid);
          result.cpuAtReady = treeUsage(pid).cpuS;
          for (let g = 0; g < GENERATIONS; g++) {
            if (g > 0) {
              appendFileSync(
                savePath,
                row.lang === 'py'
                  ? `\n# cpg perf bench gen ${g}\n`
                  : `\n// cpg perf bench gen ${g}\n`,
              );
              const s = performance.now();
              const r = await c.request('tools/call', {
                name: 'wait_for_ready',
                arguments: { paths: [row.saveFile], timeout_ms: 30000 },
              });
              result.updates.push({ ms: performance.now() - s, ready: toolJson(r).ready });
            }
            await call('graph_status', {});
            for (const sym of row.symbols) {
              const found = await call('find_symbol', { query: sym, limit: 20 });
              const id = found.rows?.[0]?.id;
              if (id !== undefined) {
                await call('callers_of', { target: id, limit: 200 });
                await call('callees_of', { target: id, limit: 200 });
                await call('symbol_details', { target: id });
              }
            }
            await call('file_outline', { path: row.saveFile, limit: 500 });
            await call('imports', { path: row.saveFile, limit: 500 });
            await call('importers', { path: row.saveFile, limit: 500 });
          }
          const end = treeUsage(pid);
          result.cpuEnd = end.cpuS;
          result.rssEndMb = end.rssMb;
          child.stdin.end();
          process.kill(pid, 'SIGTERM');
        })().catch((error) => {
          result.error = error;
          child.kill('SIGKILL');
          try {
            process.kill(measuredPid(child.pid), 'SIGKILL');
          } catch {
            // already gone
          }
        });
        return result;
      },
    });
    await res.ctl.done;
    if (res.ctl.error) return { ok: false, error: String(res.ctl.error.message) };
    const r = res.ctl;
    const byTool = {};
    for (const x of r.calls) (byTool[x.name] ??= []).push(x.ms);
    const all = r.calls.map((x) => x.ms);
    const metrics = {
      ...base(res),
      readyS: round(r.readyS),
      cpuAfterReadyS: round(r.cpuEnd - r.cpuAtReady),
      rssEndMb: round(r.rssEndMb),
      queryP50Ms: q(all, 50),
      queryP95Ms: q(all, 95),
      querySumMs: round(all.reduce((a, b) => a + b, 0)),
      updateMs:
        r.updates.length > 0
          ? q(
              r.updates.map((u) => u.ms),
              50,
            )
          : null,
    };
    for (const [name, xs] of Object.entries(byTool)) metrics[`${name}P50Ms`] = q(xs, 50);
    return {
      ok: true,
      metrics,
      extra: { calls: r.calls.length, updatesReady: r.updates.map((u) => u.ready) },
    };
  });
}

export const SCENARIOS = {
  's1-index': s1Index,
  's2-analyze': s2Analyze,
  's3-verify': s3Verify,
  's4-save': s4Save,
  's5-mcp': s5Mcp,
};

export { treeOf };
