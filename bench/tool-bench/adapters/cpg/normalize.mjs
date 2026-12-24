#!/usr/bin/env node
// cpg dump (cpg-nodes/edges.jsonl, cpg-analyze.json) -> tool-bench normalized schema (SCHEMA.md).
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [, raw, norm] = process.argv.slice(2);
const rows = async function* (f) {
  for await (const l of createInterface({ input: createReadStream(join(raw, f)) }))
    if (l) yield JSON.parse(l);
};
const line = (r) => (r ? Number(/^(\d+):/.exec(r)?.[1]) : undefined);
const endLine = (r) => (r ? Number(/-(\d+):/.exec(r)?.[1]) : undefined);
const inc = (o, k) => (o[k] = (o[k] ?? 0) + 1);

const nodes = new Map();
const nodeKinds = {};
for await (const n of rows('cpg-nodes.jsonl')) {
  inc(nodeKinds, n.type);
  if (['METHOD', 'TYPE_DECL', 'MODULE', 'CALL', 'IMPORT'].includes(n.type)) nodes.set(n.id, n);
}
const edgeKinds = {};
const defOfSym = new Map();
const callTargets = new Map();
const scopeOf = new Map();
const importTargets = new Map();
for await (const e of rows('cpg-edges.jsonl')) {
  inc(edgeKinds, e.type);
  if (e.type === 'DEFINES') defOfSym.set(e.target, e.source);
  else if (e.type === 'CALLS')
    (callTargets.get(e.source) ?? callTargets.set(e.source, []).get(e.source)).push(e.target);
  else if (e.type === 'IN_SCOPE') scopeOf.set(e.source, e.target);
  else if (e.type === 'IMPORTS')
    (importTargets.get(e.source) ?? importTargets.set(e.source, []).get(e.source)).push(e.target);
}

const keyOf = (id) => {
  const n = nodes.get(id);
  if (!n || n.type === 'CALL' || n.type === 'IMPORT') return null;
  const d = n.data ?? {};
  return `${d.file}:${n.type === 'MODULE' ? 1 : (line(d.name_range) ?? line(d.range))}`;
};

const defs = [];
const calls = [];
const imports = [];
for (const n of nodes.values()) {
  const d = n.data ?? {};
  if (n.type === 'METHOD') {
    if (n.name?.startsWith('$')) continue;
    defs.push({
      kind:
        d.kind === 'method' ||
        d.kind === 'constructor' ||
        d.kind === 'getter' ||
        d.kind === 'setter'
          ? 'method'
          : 'function',
      name: n.name,
      file: d.file,
      line: line(d.name_range) ?? line(d.range),
      endLine: endLine(d.range),
    });
  } else if (n.type === 'TYPE_DECL') {
    defs.push({
      kind: d.kind === 'interface' ? 'interface' : d.kind === 'class' ? 'class' : 'other',
      name: n.name,
      file: d.file,
      line: line(d.name_range) ?? line(d.range),
      endLine: endLine(d.range),
    });
  } else if (n.type === 'MODULE') {
    defs.push({ kind: 'module', name: d.file, file: d.file, line: 1 });
  } else if (n.type === 'CALL') {
    const targets = [
      ...new Set((callTargets.get(n.id) ?? []).map((s) => keyOf(defOfSym.get(s))).filter(Boolean)),
    ];
    const scope = scopeOf.get(n.id);
    const c = { file: d.file, line: line(d.range), name: d.callee_name ?? '', targets };
    if (scope && nodes.get(scope)?.type === 'METHOD') c.caller = keyOf(scope);
    if (d.resolution_status === 'external') c.external = true;
    calls.push(c);
  } else if (n.type === 'IMPORT') {
    const t = (importTargets.get(n.id) ?? []).map((s) => /^`([^`]+)`/.exec(s)?.[1]).find(Boolean);
    imports.push({ file: d.file, module: d.source_text, ...(t ? { target: t } : {}) });
  }
}

const report = JSON.parse(readFileSync(join(raw, 'cpg-analyze.json'), 'utf8')).body;
const findings = [];
const metrics = [];
let communities = 0;
let cohesionSum = 0;
const CAT = {
  'unresolved-import': 'bug',
  'unused-dependency': 'quality',
  'import-cycle': 'architecture',
  'duplicate-definition': 'quality',
  'always-raises': 'bug',
  'unreachable-code': 'deadcode',
  'unused-function': 'deadcode',
  'constant-condition': 'bug',
  hub: 'architecture',
  centrality: 'architecture',
  community: 'architecture',
  size: 'quality',
  complexity: 'quality',
  'cd-depth': 'quality',
};
for (const f of report.findings) {
  findings.push({
    rule: f.ruleId,
    severity: f.severity,
    category: CAT[f.ruleId] ?? 'other',
    file: f.file,
    line: f.range ? f.range.startRow + 1 : undefined,
    message: f.message,
  });
  if (f.ruleId === 'community') {
    communities++;
    const m = /cohesion ([\d.]+)/.exec(f.message);
    if (m) cohesionSum += Number(m[1]);
  }
  if (f.ruleId === 'centrality') {
    const pr = /pagerank ([\d.e-]+)/.exec(f.message);
    const bt = /betweenness ([\d.e-]+)/.exec(f.message);
    metrics.push({
      file: f.file,
      line: f.range ? f.range.startRow + 1 : undefined,
      name: /^(?:module|function|method|class) (\S+?):/.exec(f.message)?.[1],
      pagerank: pr ? Number(pr[1]) : undefined,
      betweenness: bt ? Number(bt[1]) : undefined,
    });
  }
}

const w = (f, xs) =>
  writeFileSync(
    join(norm, f),
    xs.map((x) => JSON.stringify(x)).join('\n') + (xs.length ? '\n' : ''),
  );
w('defs.jsonl', defs);
w('calls.jsonl', calls);
w('imports.jsonl', imports);
w('findings.jsonl', findings);
w('metrics.jsonl', metrics);
w('flows.jsonl', []);
const pkg = JSON.parse(
  readFileSync(new URL('../../../../apps/cli/package.json', import.meta.url), 'utf8'),
);
const nodesTotal = Object.values(nodeKinds).reduce((a, b) => a + b, 0);
const edgesTotal = Object.values(edgeKinds).reduce((a, b) => a + b, 0);
writeFileSync(
  join(norm, 'graph.json'),
  JSON.stringify(
    {
      tool: 'cpg',
      version: pkg.version,
      nodes: nodesTotal,
      edges: edgesTotal,
      nodeKinds,
      edgeKinds,
      storage: 'in-memory (FalkorDB optional)',
    },
    null,
    2,
  ),
);
writeFileSync(
  join(norm, 'analytics.json'),
  JSON.stringify(
    {
      community: {
        available: true,
        algorithm: 'louvain',
        count: communities,
        meanCohesion: communities ? +(cohesionSum / communities).toFixed(3) : null,
        reported: 'top communities as findings',
      },
      cohesion: { available: true, note: 'per-community edge cohesion' },
      pagerank: { available: true, reported: metrics.length },
      betweenness: { available: true, reported: metrics.length },
      cyclomatic: {
        available: false,
        note: 'CFG/CDG stored; derivable by Cypher, no built-in metric',
      },
      taint: {
        available: false,
        note: 'REACHING_DEF/LOADS dataflow edges, no source/sink taint rules',
      },
      deadCode: {
        available: true,
        rules: ['unreachable-code', 'unused-dependency', 'unused-function'],
      },
      cycles: { available: true, rules: ['import-cycle'] },
      other: [
        'hub',
        'duplicate-definition',
        'always-raises',
        'constant-condition',
        'unresolved-import',
        'size',
      ],
    },
    null,
    2,
  ),
);
console.log(
  `defs ${defs.length} calls ${calls.length} (resolved ${calls.filter((c) => c.targets.length).length}) imports ${imports.length} findings ${findings.length}`,
);
