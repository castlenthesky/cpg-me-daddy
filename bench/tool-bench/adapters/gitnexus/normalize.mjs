#!/usr/bin/env node
// GitNexus export (gnx-*.jsonl from export.mjs, gnx-mcp-findings.json from findings.sh)
// -> tool-bench normalized schema (SCHEMA.md).
//
// GitNexus stores line numbers 0-based on symbol nodes (startLine 0 = line 1) and keeps one CALLS
// edge per caller->callee pair with no call-site location, so calls here are "siteless": line is
// the caller's definition line (1 for module-level code) and "siteless": true. IMPORTS edges are
// File->File only (the specifier text is not stored), so imports carry `target` but no `module`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.BENCH_PRIVATE !== '0' && process.env.BENCH_ALLOW_LICENSE !== '1') {
  console.error('skipped: PolyForm-Noncommercial license; private repo');
  process.exit(65);
}
const [, raw, norm] = process.argv.slice(2);
const jsonl = (f) =>
  existsSync(join(raw, f))
    ? readFileSync(join(raw, f), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const totals = JSON.parse(readFileSync(join(raw, 'gnx-totals.json'), 'utf8'));
const version = existsSync(join(raw, 'version.txt'))
  ? readFileSync(join(raw, 'version.txt'), 'utf8').trim()
  : 'unknown';

const KIND = {
  Function: 'function',
  Method: 'method',
  Constructor: 'method',
  Class: 'class',
  Struct: 'class',
  Record: 'class',
  Interface: 'interface',
  Trait: 'interface',
  Protocol: 'interface',
  Enum: 'other',
  TypeAlias: 'other',
  Typedef: 'other',
  Union: 'other',
  Namespace: 'other',
  Delegate: 'other',
  Impl: 'other',
  Module: 'module',
};

const nodes = new Map();
const defs = [];
const keyOf = new Map(); // node id -> "file:line" for defs (and File nodes as module defs)
for (const n of jsonl('gnx-nodes.jsonl')) {
  nodes.set(n.id, n);
  if (n.label === 'File') {
    if (/\.(md|mdx|txt|json|ya?ml|toml)$/i.test(n.filePath)) continue;
    keyOf.set(n.id, `${n.filePath}:1`);
    defs.push({ kind: 'module', name: n.filePath, file: n.filePath, line: 1 });
    continue;
  }
  const kind = KIND[n.label];
  if (!kind || n.startLine == null) continue;
  const line = Number(n.startLine) + 1;
  keyOf.set(n.id, `${n.filePath}:${line}`);
  const d = { kind, name: n.name, file: n.filePath, line };
  if (n.endLine != null) d.endLine = Number(n.endLine) + 1;
  defs.push(d);
}

const calls = [];
const seen = new Set();
const imports = [];
const memberOf = new Map();
for (const e of jsonl('gnx-edges.jsonl')) {
  if (e.type === 'CALLS') {
    const pair = `${e.s}|${e.t}`;
    if (seen.has(pair)) continue; // one native edge per pair+reason; keep the pair once
    seen.add(pair);
    const src = nodes.get(e.s);
    const dst = nodes.get(e.t);
    if (!src) continue;
    const caller = keyOf.get(e.s);
    const c = {
      file: src.filePath,
      line: src.label === 'File' ? 1 : Number(src.startLine ?? 0) + 1,
      name: dst?.name ?? e.t.split(':').at(-1),
      targets: keyOf.has(e.t) && dst?.label !== 'File' ? [keyOf.get(e.t)] : [],
      siteless: true,
      resolvedBy: e.reason ?? undefined,
      confidence: e.confidence ?? undefined,
    };
    if (caller) c.caller = caller;
    calls.push(c);
  } else if (e.type === 'IMPORTS') {
    if (e.reason === 'markdown-link') continue;
    const src = nodes.get(e.s);
    const dst = nodes.get(e.t);
    if (src && dst) imports.push({ file: src.filePath, target: dst.filePath });
  } else if (e.type === 'MEMBER_OF') {
    memberOf.set(e.s, e.t);
  }
}

const communities = new Map(jsonl('gnx-communities.jsonl').map((c) => [c.id, c]));
const metrics = [];
for (const [id, comm] of memberOf) {
  const n = nodes.get(id);
  if (!n || !keyOf.has(id)) continue;
  const m = { file: n.filePath, line: Number(n.startLine) + 1, name: n.name, community: comm };
  const c = communities.get(comm);
  if (c?.cohesion != null) m.cohesion = c.cohesion;
  metrics.push(m);
}

// Findings: `check` (circular imports) and taint (TAINTED / TAINT_PATH rows, decoded with the
// tool's own codec in export.mjs; the MCP `explain` tool caps its page at 200, the rows do not).
const findings = [];
const flows = [];
let cycles = null;
const mcpPath = join(raw, 'gnx-mcp-findings.json');
if (existsSync(mcpPath)) {
  const r = JSON.parse(readFileSync(mcpPath, 'utf8')).results ?? {};
  const chk = r.check?.value;
  if (chk && typeof chk === 'object') {
    cycles = chk;
    for (const cy of chk.cycles ?? [])
      findings.push({
        rule: 'import-cycle',
        severity: 'warning',
        category: 'architecture',
        file: cy.files[0],
        line: 1,
        message: `circular import: ${cy.files.join(' -> ')}`,
      });
  }
}
const taint = jsonl('gnx-taint.jsonl');
for (const t of taint) {
  const kind = t.decoded?.ok ? (t.decoded.kind ?? 'unknown') : 'unknown';
  const hops = t.decoded?.ok ? t.decoded.hops : [];
  const inter = t.type === 'TAINT_PATH';
  // TAINTED endpoints are BasicBlocks (1-based lines, per the tool's explain anchor window);
  // TAINT_PATH endpoints are Function/Method nodes (0-based startLine).
  const sLine = inter ? Number(t.sLine) + 1 : Number(t.sLine);
  const tLine = inter ? Number(t.tLine) + 1 : Number(t.tLine);
  findings.push({
    rule: `taint:${kind}`,
    severity: 'error',
    category: 'security',
    file: t.tFile,
    line: tLine,
    message: inter
      ? `cross-function ${kind} flow ${t.sName} -> ${t.tName} via ${hops.map((h) => h.variable).join(' -> ')}`
      : `${kind} flow ${hops.map((h) => `${h.variable}:${h.line}`).join(' -> ')}`,
  });
  flows.push({
    rule: `taint:${kind}`,
    source: { file: t.sFile, line: sLine },
    sink: { file: t.tFile, line: tLine },
    steps: hops.length,
  });
}

const w = (f, xs) => writeFileSync(join(norm, f), xs.map((x) => JSON.stringify(x) + '\n').join(''));
w('defs.jsonl', defs);
w('calls.jsonl', calls);
w('imports.jsonl', imports);
w('metrics.jsonl', metrics);
w('findings.jsonl', findings);
w('flows.jsonl', flows);

const processes = jsonl('gnx-processes.jsonl');
const byType = {};
for (const p of processes) byType[p.processType] = (byType[p.processType] ?? 0) + 1;
const cohs = [...communities.values()].map((c) => c.cohesion).filter((x) => x != null);
const nk = Object.fromEntries(Object.entries(totals.nodeKinds).filter(([, v]) => v));
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const pdg = (totals.edgeKinds.CFG ?? 0) > 0;
writeFileSync(
  join(norm, 'graph.json'),
  JSON.stringify(
    {
      tool: 'gitnexus',
      version,
      nodes: sum(nk),
      edges: sum(totals.edgeKinds),
      nodeKinds: nk,
      edgeKinds: totals.edgeKinds,
      storage: 'ladybugdb (embedded Kuzu fork)',
      notes: [
        'CALLS edges carry no call-site location: calls.jsonl is siteless (line = caller def line), one row per caller->callee pair',
        `native CALLS rows ${totals.edgeKinds.CALLS ?? 0}, distinct pairs ${calls.length}`,
        'IMPORTS edges are File->File (resolved only); the import specifier is not stored, so imports have no module field',
        pdg
          ? 'built with --pdg: BasicBlock nodes + CFG/CDG/REACHING_DEF edges and the taint layer are included in the totals'
          : 'built without --pdg: no CFG/PDG/taint layer',
        'default 512 KB file-size cap: larger source files are skipped (see analyze log)',
      ],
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
        count: communities.size,
        algorithm: 'leiden',
        membersAssigned: memberOf.size,
      },
      cohesion: {
        available: true,
        scope: 'per community',
        mean: cohs.length ? cohs.reduce((a, b) => a + b, 0) / cohs.length : null,
      },
      cyclomatic: { available: false },
      betweenness: { available: false },
      pagerank: { available: false },
      taint: {
        available: pdg,
        count: taint.length,
        intra: taint.filter((t) => t.type === 'TAINTED').length,
        interprocedural: taint.filter((t) => t.type === 'TAINT_PATH').length,
      },
      deadCode: { available: false },
      cycles: cycles
        ? {
            available: true,
            status: cycles.status,
            componentCount: cycles.componentCount,
            cycleCount: cycles.cycleCount,
            enumeration: cycles.enumeration,
          }
        : { available: true, note: 'findings.sh not run' },
      other: [
        {
          name: 'processes',
          description:
            'execution flows traced from scored entry points (Process nodes, STEP_IN_PROCESS)',
          count: processes.length,
          byType,
          steps: totals.edgeKinds.STEP_IN_PROCESS ?? 0,
        },
        { name: 'routes', count: totals.nodeKinds.Route ?? 0 },
        { name: 'methodOverrides', count: totals.edgeKinds.METHOD_OVERRIDES ?? 0 },
      ],
    },
    null,
    2,
  ),
);
console.log(
  `defs=${defs.length} calls=${calls.length} resolved=${calls.filter((c) => c.targets.length).length} imports=${imports.length} metrics=${metrics.length} findings=${findings.length} flows=${flows.length} processes=${processes.length}`,
);
