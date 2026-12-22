#!/usr/bin/env node
// codebase-memory-mcp SQLite index (<raw>/cache/<project>.db) + findings.sh JSON -> SCHEMA.md files.
// Reads the tool's own tables directly (nodes, edges); emits only what the tool stored.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, raw, norm] = process.argv.slice(2);
const project = readFileSync(join(raw, 'project.txt'), 'utf8').trim();
const version = existsSync(join(raw, 'version.txt'))
  ? readFileSync(join(raw, 'version.txt'), 'utf8')
      .trim()
      .replace(/^codebase-memory-mcp\s+/, '')
  : 'unknown';
const db = new DatabaseSync(join(raw, 'cache', `${project}.db`), { readOnly: true });
const readJson = (f) =>
  existsSync(join(raw, f)) ? JSON.parse(readFileSync(join(raw, f), 'utf8')) : null;
const jsonl = (f, rows) =>
  writeFileSync(
    join(norm, f),
    rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''),
  );
const props = (s) => {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return {};
  }
};

// ---- nodes
const nodes = new Map();
const byQn = new Map();
const nodeKinds = {};
for (const n of db
  .prepare(
    'SELECT id, label, name, qualified_name AS qn, file_path AS file, start_line AS line, end_line AS endLine, properties FROM nodes WHERE project = ?',
  )
  .iterate(project)) {
  nodeKinds[n.label] = (nodeKinds[n.label] ?? 0) + 1;
  nodes.set(n.id, n);
  byQn.set(n.qn, n);
}
const edgeKinds = {};
for (const r of db
  .prepare('SELECT type, count(*) AS c FROM edges WHERE project = ? GROUP BY type')
  .all(project))
  edgeKinds[r.type] = r.c;
const edgeCount = Object.values(edgeKinds).reduce((a, b) => a + b, 0);

const KIND = {
  Function: 'function',
  Method: 'method',
  Class: 'class',
  Interface: 'interface',
  Module: 'module',
};
const DEF_LABELS = new Set(['Function', 'Method', 'Class', 'Interface', 'Type', 'Enum', 'Module']);
const CODE_EXT = /\.(?:[cm]?[jt]sx?|pyi?)$/;
const inWs = (n) => n && n.file && n.file !== '';
const key = (n) => `${n.file}:${n.line}`;

// ---- defs (builtin stubs such as builtins.len have no file and are skipped)
const defs = [];
for (const n of nodes.values()) {
  if (!DEF_LABELS.has(n.label) || !inWs(n)) continue;
  if (n.label === 'Module' && !CODE_EXT.test(n.file)) continue; // docs/config files also get Module nodes
  const d = {
    kind: KIND[n.label] ?? 'other',
    name: n.label === 'Module' ? n.file : n.name,
    file: n.file,
    line: n.line,
  };
  if (n.endLine && n.label !== 'Module') d.endLine = n.endLine;
  defs.push(d);
}

// ---- calls: one CALLS edge per (caller, callee) pair; `line` is the first call site the tool kept.
const calls = [];
let siteless = 0;
for (const e of db
  .prepare(
    "SELECT source_id AS s, target_id AS t, properties FROM edges WHERE project = ? AND type = 'CALLS'",
  )
  .iterate(project)) {
  const src = nodes.get(e.s);
  const tgt = nodes.get(e.t);
  if (!inWs(src)) continue;
  const p = props(e.properties);
  const isDef = src.label === 'Function' || src.label === 'Method';
  const c = { file: src.file };
  if (Number.isFinite(p.line) && p.line > 0) c.line = p.line;
  else {
    c.line = src.line;
    c.siteless = true;
    siteless++;
  }
  const callee = typeof p.callee === 'string' && p.callee ? p.callee : (tgt?.name ?? '');
  c.name = callee.split(/[.:]/).filter(Boolean).at(-1) ?? callee;
  if (isDef) c.caller = key(src);
  if (inWs(tgt)) c.targets = [key(tgt)];
  else {
    c.targets = [];
    c.external = true;
  }
  if (typeof p.confidence === 'number') c.confidence = p.confidence;
  if (p.strategy) c.strategy = p.strategy;
  calls.push(c);
}

// ---- imports: File -> Module/Function/Folder per imported local name. The specifier as written is
// not stored, and unresolved/external imports are not stored at all.
const imports = [];
const seenImp = new Set();
for (const e of db
  .prepare(
    "SELECT source_id AS s, target_id AS t FROM edges WHERE project = ? AND type = 'IMPORTS'",
  )
  .iterate(project)) {
  const src = nodes.get(e.s);
  const tgt = nodes.get(e.t);
  if (!inWs(src) || !inWs(tgt)) continue;
  const k = `${src.file}\0${tgt.file}`;
  if (seenImp.has(k)) continue;
  seenImp.add(k);
  const r = { file: src.file, module: tgt.file };
  if (tgt.label !== 'Folder') r.target = tgt.file; // a Folder target is a directory, not a file
  else r.targetDir = tgt.file;
  imports.push(r);
}

// ---- metrics: stored per-def complexity (cyclomatic) / cognitive; fan-in for architecture hotspots
const arch = readJson('architecture.json');
const hotFanIn = new Map((arch?.hotspots?.rows ?? []).map(([qn, f]) => [qn, f]));
const metrics = [];
let cxN = 0;
let cxSum = 0;
let cxMax = 0;
for (const n of nodes.values()) {
  if ((n.label !== 'Function' && n.label !== 'Method') || !inWs(n)) continue;
  const p = props(n.properties);
  const m = { file: n.file, line: n.line, name: n.name };
  if (typeof p.complexity === 'number') {
    m.cyclomatic = p.complexity;
    cxN++;
    cxSum += p.complexity;
    cxMax = Math.max(cxMax, p.complexity);
  }
  if (typeof p.cognitive === 'number') m.cognitive = p.cognitive;
  if (hotFanIn.has(n.qn)) m.fanIn = hotFanIn.get(n.qn);
  if (Object.keys(m).length > 3) metrics.push(m);
}

// ---- findings
const findings = [];
const rowsOf = (j) => j?.rows ?? [];
for (const L of ['Function', 'Method']) {
  for (const [name, file, line] of rowsOf(readJson(`dead-nocallers-${L}.json`))) {
    if (!file) continue;
    findings.push({
      rule: 'dead-code/no-calls-callers',
      severity: 'info',
      category: 'deadcode',
      file,
      line: Number(line),
      message: `${L} ${name} has no indexed CALLS callers`,
    });
  }
  const iso = readJson(`dead-isolated-${L}.json`);
  for (const g of iso?.groups ?? []) {
    for (const row of g.rows ?? []) {
      const [name, , lines] = row;
      findings.push({
        rule: 'dead-code/isolated',
        severity: 'info',
        category: 'deadcode',
        file: g.file,
        line: Number(String(lines).split('-')[0]),
        message: `${L} ${name} has degree 0 (not an entry point)`,
      });
    }
  }
}
for (const cyc of arch?.cycles ?? []) {
  const members = cyc.members.map((qn) => byQn.get(qn)).filter(inWs);
  for (const n of members)
    findings.push({
      rule: 'architecture/call-cycle',
      severity: 'warning',
      category: 'architecture',
      file: n.file,
      line: n.line,
      message: `call cycle of ${cyc.size}: ${members.map((m) => m.name).join(' -> ')}`,
    });
}

// ---- analytics + graph
const clusters = arch?.clusters?.rows ?? [];
const analytics = {
  community: {
    available: true,
    count: clusters.length,
    note: 'Louvain over CALLS (get_architecture clusters); only top_nodes per cluster are exposed, no per-def assignment',
    clusters: clusters.map(([id, label, members, cohesion]) => ({ id, label, members, cohesion })),
  },
  cyclomatic: { available: true, defs: cxN, mean: cxN ? +(cxSum / cxN).toFixed(3) : 0, max: cxMax },
  cohesion: {
    available: true,
    note: 'per-cluster cohesion only (get_architecture clusters), no class LCOM',
  },
  betweenness: { available: false },
  pagerank: {
    available: false,
    note: 'nodes carry an "importance" property in some modes; not a documented PageRank',
  },
  taint: { available: false },
  deadCode: {
    available: true,
    noCallers: findings.filter((f) => f.rule === 'dead-code/no-calls-callers').length,
    isolated: findings.filter((f) => f.rule === 'dead-code/isolated').length,
    note: 'README recipes: query_graph NOT EXISTS (<-[:CALLS]-), search_graph max_degree=0 exclude_entry_points=true',
  },
  cycles: {
    available: true,
    count: arch?.cycles_total ?? 0,
    partial: arch?.cycles_partial ?? null,
  },
  other: [
    { name: 'hotspots', count: hotFanIn.size, metric: 'fan_in (top 10)' },
    { name: 'layers', count: arch?.layers?.rows?.length ?? 0 },
    { name: 'boundaries', count: arch?.boundaries?.rows?.length ?? 0 },
    { name: 'entry_points', count: arch?.entry_points?.rows?.length ?? 0 },
    { name: 'routes', count: arch?.routes?.rows?.length ?? 0 },
  ],
};
const unresolved = db
  .prepare('SELECT count(*) AS c FROM index_unresolved_candidates WHERE project = ?')
  .get(project).c;
const graph = {
  tool: 'codebase-memory-mcp',
  version,
  nodes: nodes.size,
  edges: edgeCount,
  nodeKinds,
  edgeKinds,
  storage: 'sqlite',
  notes: [
    'CALLS is unique per (caller, callee): repeated call sites collapse to one edge carrying the first site line',
    `${siteless} CALLS edges had no line and are emitted siteless at the caller def line`,
    `unresolved calls are stored only as (name, file) candidates without a line (${String(unresolved)} rows); not emitted`,
    'IMPORTS store no specifier and no external/unresolved imports; module = resolved target path',
    'defs exclude builtin stub nodes (no file); the tool makes a Module node for every indexed file incl. docs/config, defs keep only .ts/.js/.py modules',
  ],
};
writeFileSync(join(norm, 'graph.json'), JSON.stringify(graph, null, 2));
writeFileSync(join(norm, 'analytics.json'), JSON.stringify(analytics, null, 2));
jsonl('defs.jsonl', defs);
jsonl('calls.jsonl', calls);
jsonl('imports.jsonl', imports);
jsonl('metrics.jsonl', metrics);
jsonl('findings.jsonl', findings);
jsonl('flows.jsonl', []);
console.log(
  JSON.stringify({
    defs: defs.length,
    calls: calls.length,
    resolvedCalls: calls.filter((c) => c.targets.length).length,
    imports: imports.length,
    metrics: metrics.length,
    findings: findings.length,
    flows: 0,
  }),
);
