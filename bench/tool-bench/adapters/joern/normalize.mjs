#!/usr/bin/env node
// Joern export (raw/joern-*.jsonl from export.sc and analyze.sc) -> tool-bench normalized schema.
// Usage: normalize.mjs <ws> <raw> <norm>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';

const [ws, raw, norm] = process.argv.slice(2);
const read = (f) =>
  existsSync(join(raw, f))
    ? readFileSync(join(raw, f), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const rel = (f) => (f && isAbsolute(f) ? relative(ws, f) : f)?.replaceAll('\\', '/');
const meta = JSON.parse(readFileSync(join(raw, 'joern-meta.json'), 'utf8'));
const counts = JSON.parse(readFileSync(join(raw, 'joern-counts.json'), 'utf8'));
const py = meta.language === 'PYTHONSRC';

const methods = read('joern-methods.jsonl');
const types = read('joern-types.jsonl');
const methodFull = new Set(methods.map((m) => m.fullName));

// Module-level pseudo methods: jssrc ':program', pysrc '<module>'.
const isModule = (m) => m.name === ':program' || m.name === '<module>';
// Frontend-synthesized callables with no source name: <lambda>N, <anon-class>N, pysrc's <body>,
// <fakeNew>, <metaClassCallHandler> and `name<metaClassAdapter>`. jssrc's constructor `<init>` stays.
const isAnon = (n) => n.includes('<') && n !== '<init>' && n !== ':program' && n !== '<module>';

// Types: drop TYPE_DECLs that only mirror a method (jssrc/pysrc emit one per function), alias
// mirrors (alias set: the right-hand side of `type X = ...`), anonymous object types and metaclasses.
const classFull = new Set();
const defs = [];
for (const t of types) {
  if (methodFull.has(t.fullName) || t.alias || isAnon(t.name)) continue;
  if (!t.file || t.file === 'N/A' || t.file === '<empty>') continue; // builtin stubs such as ANY
  if (t.astParentType === 'NAMESPACE_BLOCK' && /:program$|<module>$/.test(t.fullName)) continue;
  const code = (t.code ?? '').replace(/^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?/, '');
  const kind = /^interface\b/.test(code)
    ? 'interface'
    : /^class\b/.test(code) || py
      ? 'class'
      : 'other';
  if (kind === 'class') classFull.add(t.fullName);
  defs.push({ kind, name: t.name, file: rel(t.file), line: t.line ?? undefined });
}
const defKey = new Set(defs.map((d) => `${d.file}:${d.line}`));
const keyOfMethod = new Map();
for (const m of methods) {
  const file = rel(m.file);
  if (isModule(m)) {
    defs.push({ kind: 'module', name: file, file, line: 1 });
    keyOfMethod.set(m.fullName, `${file}:1`);
    continue;
  }
  if (isAnon(m.name) || m.line == null) continue;
  const parent = m.fullName.replace(/[:.][^:.]*$/, '');
  // jssrc gives interfaces and object types an `<init>` too; only a class's is a constructor.
  if (m.name === '<init>' && !classFull.has(parent)) continue;
  defs.push({
    kind: classFull.has(parent) ? 'method' : 'function',
    name: m.name,
    file,
    line: m.line,
    endLine: m.lineEnd ?? undefined,
  });
  keyOfMethod.set(m.fullName, `${file}:${m.line}`);
}
for (const d of defs) defKey.add(`${d.file}:${d.line}`);
// Enclosing def of a method: itself, or the nearest named ancestor (lambdas are not defs).
const enclosing = (full) => {
  for (let f = full; f;) {
    if (keyOfMethod.has(f)) return keyOfMethod.get(f);
    const p = f.replace(/[:.][^:.]*$/, '');
    if (p === f) break;
    f = p;
  }
  return undefined;
};

const SYNTHETIC = [
  /^_tmp_\d+\./, // jssrc array-literal lowering: _tmp_N.push(...)
  /^def <body>\(/, // pysrc class-body invocation
  /^class \S+<meta>\(/, // pysrc class-object construction
  /^__newInstance\.__init__\(/, // pysrc constructor lowering (the `X(...)` call is kept)
  /^enter_tmp\d+\(\)$/, // pysrc `with` lowering
  /^__exit__\(\)$/,
  /^[\w.]*__(iter|next)__\(\)$/, // pysrc `for` lowering
  /^tmp\d+\.(append|update|add)\(/, // pysrc list/dict/set literal and comprehension lowering
];
const calls = [];
for (const c of read('joern-calls.jsonl')) {
  // Synthetic calls the frontend lowers non-call syntax into (no such call in the source text).
  if (c.importCall || c.line == null || SYNTHETIC.some((re) => re.test(c.code))) continue;
  // ...and every call inside pysrc's synthetic class plumbing methods.
  if (/<(metaClassCallHandler|fakeNew|metaClassAdapter)>$/.test(c.method)) continue;
  if (c.name === '__ecma.Array.factory') continue;
  const targets = [
    ...new Set(
      c.callees
        .filter((t) => !t.isExternal && t.line != null)
        .map((t) => `${rel(t.file)}:${t.line}`)
        .filter((k) => defKey.has(k)),
    ),
  ];
  // pysrc leaves `name` empty when the callee is an expression (decorator factories, chained
  // calls); take the short name from the call's own code then.
  const name =
    c.name ||
    (/([A-Za-z_$][\w$]*)\s*(\[[^\]]*\])?\s*\($/.exec(c.code.split('(')[0] + '(')?.[1] ?? '');
  const o = { file: rel(c.file), line: c.line, name, targets };
  const caller = enclosing(c.method);
  if (caller) o.caller = caller;
  if (!targets.length && c.callees.length && c.callees.every((t) => t.isExternal))
    o.external = true;
  calls.push(o);
}

// One import record per import statement and module, like the other adapters.
const imports = [];
const seenImp = new Set();
for (const i of read('joern-imports.jsonl')) {
  // jssrc entity is `<specifier>:<binding>`; pysrc's is `<module>.<name>`, so take the module from
  // the statement's code (`from X import ...` / `import X`).
  const module = py
    ? (/^\s*from\s+(\S+)\s+import\b/.exec(i.code ?? '')?.[1] ??
      /^\s*import\s+([\w.]+)/.exec(i.code ?? '')?.[1] ??
      i.importedEntity)
    : i.importedEntity.replace(/:[^:/]*$/, '');
  const k = `${i.file}:${i.line}:${module}`;
  if (seenImp.has(k)) continue;
  seenImp.add(k);
  imports.push({ file: rel(i.file), module, ...(i.line != null ? { line: i.line } : {}) });
}

const sev = (s) => (s >= 8 ? 'high' : s >= 5 ? 'medium' : 'low');
const findings = read('joern-findings.jsonl').map((f) => ({
  rule: f.rule,
  severity: sev(f.score),
  category: f.tags.includes('metrics') ? 'quality' : 'security',
  file: rel(f.file),
  line: f.line ?? undefined,
  message: `${f.title}: ${f.code}`,
}));
const flows = read('joern-flows.jsonl').map((f) => ({
  rule: `custom:${f.rule}`,
  source: { file: rel(f.source.file), line: f.source.line },
  sink: { file: rel(f.sink.file), line: f.sink.line },
  steps: f.steps,
}));
const metrics = read('joern-metrics.jsonl')
  .filter((m) => !isAnon(m.name))
  .map((m) => ({
    file: rel(m.file),
    line: isModule(m) ? 1 : m.line,
    name: m.name,
    cyclomatic: m.cyclomatic,
  }));

const w = (f, xs) =>
  writeFileSync(
    join(norm, f),
    xs.map((x) => JSON.stringify(x)).join('\n') + (xs.length ? '\n' : ''),
  );
w('defs.jsonl', defs);
w('calls.jsonl', calls);
w('imports.jsonl', imports);
w('findings.jsonl', findings);
w('flows.jsonl', flows);
w('metrics.jsonl', metrics);

const version = existsSync(join(raw, 'joern-version.txt'))
  ? readFileSync(join(raw, 'joern-version.txt'), 'utf8')
      .trim()
      .replace(/^joern\s+/, '')
  : meta.version;
const am = existsSync(join(raw, 'joern-analyze-meta.json'))
  ? JSON.parse(readFileSync(join(raw, 'joern-analyze-meta.json'), 'utf8'))
  : null;
const anon = methods.filter((m) => isAnon(m.name)).length;
writeFileSync(
  join(norm, 'graph.json'),
  JSON.stringify(
    {
      tool: 'joern',
      version,
      nodes: counts.nodes,
      edges: counts.edges,
      nodeKinds: counts.nodeKinds,
      edgeKinds: counts.edgeKinds,
      storage: 'flatfile (flatgraph cpg.bin, loaded in-memory)',
      notes: [
        `frontend ${meta.language}, overlays ${meta.overlays.join(',')}`,
        `${anon} anonymous methods (<lambda>N etc.) are modelled but left out of defs.jsonl`,
        'imports: Joern does not resolve import specifiers to workspace files (no target)',
        'calls: synthetic frontend calls (require() for imports, array-literal builders) dropped',
      ],
    },
    null,
    2,
  ),
);
const cyc = metrics.map((m) => m.cyclomatic);
writeFileSync(
  join(norm, 'analytics.json'),
  JSON.stringify(
    {
      community: { available: false },
      cohesion: { available: false },
      betweenness: { available: false },
      pagerank: { available: false },
      cyclomatic: {
        available: true,
        custom: true,
        note: 'computed by adapters/joern/analyze.sc from Joern AST (McCabe decision points); Joern ships only a too-high-complexity threshold query (metrics tag, not in the default scan)',
        methods: cyc.length,
        max: cyc.length ? Math.max(...cyc) : null,
        mean: cyc.length ? +(cyc.reduce((a, b) => a + b, 0) / cyc.length).toFixed(2) : null,
      },
      taint: {
        available: true,
        custom: true,
        engine: 'Joern dataflowengineoss reachableByFlows, maxCallDepth 2',
        note: "source/sink sets are the adapter's (analyze.sc), not shipped by Joern",
        flows: flows.length,
        ...(am ? { sources: am.taint.sources, sinks: am.taint.sinks } : {}),
      },
      deadCode: { available: false },
      cycles: { available: false },
      other: [
        {
          name: 'joern-scan default bundle',
          queries: am?.scan.queriesDefaultTag,
          installed: am?.scan.queriesInstalled,
          findings: findings.length,
          note: 'default-tag queries target C/Java/PHP; none are written for JS/TS or Python',
        },
      ],
    },
    null,
    2,
  ),
);
console.log(
  `defs ${defs.length} calls ${calls.length} (resolved ${calls.filter((c) => c.targets.length).length}) imports ${imports.length} findings ${findings.length} flows ${flows.length} metrics ${metrics.length}`,
);
