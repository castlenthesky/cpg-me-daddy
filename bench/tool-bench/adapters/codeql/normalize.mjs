#!/usr/bin/env node
// GitHub CodeQL raw output -> tool-bench normalized schema (SCHEMA.md).
//   raw/export/{defs,calls,imports,stats}.csv   adapter export queries (build.sh)
//   raw/findings.sarif                          <lang>-security-and-quality suite (findings.sh)
//   raw/cyclomatic.json                         shipped per-function cyclomatic metric (findings.sh)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const [ws, raw, norm] = process.argv.slice(2);
const exp = (f) => join(raw, 'export', f);
// Entity URLs are absolute; relativize against the source root the database was built from.
const dbYml = join(raw, 'db', 'codeql-database.yml');
const srcRoot =
  (existsSync(dbYml) &&
    /^sourceLocationPrefix: (.+)$/m.exec(readFileSync(dbYml, 'utf8'))?.[1]?.trim()) ||
  ws;
if (!existsSync(exp('defs.csv'))) {
  console.error(`no CodeQL export in ${raw} (build skipped or failed)`);
  process.exit(65);
}

// CodeQL `bqrs decode --format=csv`: header row, strings double-quoted with "" escapes, ints bare.
function csv(path) {
  const text = readFileSync(path, 'utf8');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const jsonl = (name, xs) =>
  writeFileSync(
    join(norm, name),
    xs.map((x) => JSON.stringify(x)).join('\n') + (xs.length ? '\n' : ''),
  );
const uniq = (xs) => {
  const seen = new Set();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    return seen.has(k) ? false : (seen.add(k), true);
  });
};
const inc = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);

const version = existsSync(join(raw, 'version.txt'))
  ? readFileSync(join(raw, 'version.txt'), 'utf8').trim()
  : 'unknown';

// defs
const defs = uniq(
  csv(exp('defs.csv')).map((r) => ({
    kind: r.kind,
    name: r.name,
    file: r.file,
    line: Number(r.line),
    endLine: Number(r.endLine),
  })),
);
jsonl('defs.jsonl', defs);

// calls: one row per call expression; targets are resolved callees that are named workspace defs.
let rawCallees = 0;
const calls = uniq(
  csv(exp('calls.csv')).map((r) => {
    if (r.rawCallees) rawCallees += Number(r.rawCallees);
    const c = { file: r.file, line: Number(r.line), name: r.name };
    if (r.caller) c.caller = r.caller;
    c.targets = r.targets ? [...new Set(r.targets.split(';'))] : [];
    return c;
  }),
);
jsonl('calls.jsonl', calls);

// imports (JS: imports + re-exports; Python: one row per ImportExpr)
const imports = uniq(
  csv(exp('imports.csv')).map((r) => {
    const i = { file: r.file, module: r.spec };
    if (r.resolved) i.target = r.resolved;
    return i;
  }),
);
jsonl('imports.jsonl', imports);

// native counts
const nodeKinds = {};
const edgeKinds = {};
for (const r of csv(exp('stats.csv'))) {
  const [k, name] = [r.kind.slice(0, 5), r.kind.slice(5)];
  if (k === 'node:') nodeKinds[name] = Number(r.n);
  else edgeKinds[name] = Number(r.n);
}
const edges = Object.values(edgeKinds).reduce((a, b) => a + b, 0);
writeFileSync(
  join(norm, 'graph.json'),
  JSON.stringify(
    {
      tool: 'codeql',
      version,
      nodes: nodeKinds.AstNode,
      edges,
      nodeKinds,
      edgeKinds,
      storage: 'codeql-database (on-disk relational dataset, Datalog/QL evaluator)',
      notes: [
        'CodeQL is not a single property graph: it is a relational database queried with QL. Counts come from the adapter query stats.ql.',
        '"nodes" = AstNode count; nodeKinds lists other overlapping entity counts (CFG nodes, DataFlow::Node, functions, classes, calls, files) that are NOT added to it.',
        '"edges" = sum of edgeKinds: CFG successor pairs, resolved call edges (JS DataFlow::InvokeNode.getACallee / Python DataFlowDispatch::resolveCall), local data-flow steps, and (JS) resolved imports.',
        'calls.targets only lists resolved callees that are named functions/methods in the workspace (anonymous callees dropped); for JS, rawCalleesAllFunctions counts every resolved callee.',
        ...(rawCallees ? [`rawCalleesAllFunctions=${rawCallees}`] : []),
      ],
    },
    null,
    2,
  ),
);

// findings + flows from SARIF
const findings = [];
const flows = [];
const ruleCounts = {};
const relUri = (u) => {
  if (!u) return u;
  if (u.startsWith('file:')) return relative(srcRoot, fileURLToPath(u));
  return decodeURIComponent(u);
};
const sarifPath = join(raw, 'findings.sarif');
let sarifRules = 0;
if (existsSync(sarifPath)) {
  const sarif = JSON.parse(readFileSync(sarifPath, 'utf8'));
  for (const run of sarif.runs ?? []) {
    const rules = new Map();
    for (const r of run.tool?.driver?.rules ?? []) rules.set(r.id, r);
    for (const ext of run.tool?.extensions ?? [])
      for (const r of ext.rules ?? []) rules.set(r.id, r);
    sarifRules += rules.size;
    for (const res of run.results ?? []) {
      const rule = rules.get(res.ruleId ?? res.rule?.id);
      const props = rule?.properties ?? {};
      const tags = props.tags ?? [];
      const category = tags.includes('security')
        ? 'security'
        : tags.some((t) => t === 'correctness' || t === 'reliability')
          ? 'bug'
          : 'quality';
      const severity =
        props['security-severity'] != null
          ? `${props['problem.severity'] ?? res.level ?? 'warning'} (cvss ${props['security-severity']})`
          : (props['problem.severity'] ??
            res.level ??
            rule?.defaultConfiguration?.level ??
            'warning');
      const loc = res.locations?.[0]?.physicalLocation;
      inc(ruleCounts, res.ruleId);
      findings.push({
        rule: res.ruleId,
        severity,
        category,
        file: relUri(loc?.artifactLocation?.uri),
        line: loc?.region?.startLine,
        message: res.message?.text,
      });
      for (const cf of res.codeFlows ?? []) {
        for (const tf of cf.threadFlows ?? []) {
          const locs = tf.locations ?? [];
          if (!locs.length) continue;
          const at = (l) => ({
            file: relUri(l.location?.physicalLocation?.artifactLocation?.uri),
            line: l.location?.physicalLocation?.region?.startLine,
          });
          flows.push({
            rule: res.ruleId,
            source: at(locs[0]),
            sink: at(locs.at(-1)),
            steps: locs.length,
          });
        }
      }
    }
  }
}
jsonl('findings.jsonl', findings);
jsonl('flows.jsonl', flows);

// metrics: shipped cyclomatic-complexity metric query
const metrics = [];
const ccPath = join(raw, 'cyclomatic.json');
const fnDefs = new Map();
const endCount = new Map();
for (const d of defs) {
  if (d.kind !== 'function' && d.kind !== 'method') continue;
  fnDefs.set(`${d.file}:${d.line}`, d);
  const k = `${d.file}#${d.endLine}`;
  endCount.set(k, endCount.has(k) ? null : d);
}
const fnDefsByEnd = new Map([...endCount].filter(([, d]) => d));
if (existsSync(ccPath)) {
  const j = JSON.parse(readFileSync(ccPath, 'utf8'));
  for (const [ent, n] of j['#select']?.tuples ?? []) {
    const url = ent?.url;
    if (!url?.uri) continue;
    const file = relative(srcRoot, fileURLToPath(url.uri));
    if (file.startsWith('..')) continue;
    // Attach the metric to the exported def for the same function: same start line (Python, and JS
    // declarations), else the only function def ending on the same line (JS labels are snippets).
    const label = String(ent.label ?? '').replace(/^Function /, '');
    const def =
      label === 'lambda'
        ? null
        : (fnDefs.get(`${file}:${url.startLine}`) ??
          fnDefsByEnd.get(`${file}#${url.endLine}`) ??
          null);
    const m = { file, line: def ? def.line : url.startLine };
    if (def) m.name = def.name;
    else if (/^[\w$]+$/.test(label)) m.name = label;
    m.cyclomatic = Number(n);
    metrics.push(m);
  }
}
jsonl('metrics.jsonl', metrics);

const cc = metrics.map((m) => m.cyclomatic);
const rulesMatching = (re) =>
  Object.entries(ruleCounts)
    .filter(([r]) => re.test(r))
    .reduce((a, [, n]) => a + n, 0);
writeFileSync(
  join(norm, 'analytics.json'),
  JSON.stringify(
    {
      community: { available: false },
      cyclomatic: cc.length
        ? {
            available: true,
            count: cc.length,
            max: Math.max(...cc),
            mean: Number((cc.reduce((a, b) => a + b, 0) / cc.length).toFixed(2)),
            source:
              'shipped Metrics query (py/cyclomatic-complexity-per-function | js/cyclomatic-complexity-per-function)',
          }
        : { available: existsSync(ccPath) },
      cohesion: {
        available: false,
        note: 'python-queries ships Metrics/LackofCohesionInMethods{CK,HM}.ql (not in the default suite, not run)',
      },
      betweenness: { available: false },
      pagerank: { available: false },
      taint: {
        available: true,
        pathProblems: flows.length,
        note: 'path-problem queries in the security-and-quality suite (global taint tracking)',
      },
      deadCode: {
        available: true,
        findings: rulesMatching(/unused|unreachable|dead|useless/i),
        note: 'quality rules (unused variables/imports/functions, unreachable code) in the default suite',
      },
      cycles: { available: true, findings: rulesMatching(/cycl/i) },
      other: [
        { name: 'sarifRulesInSuite', value: sarifRules },
        { name: 'findingsByRule', value: ruleCounts },
      ],
    },
    null,
    2,
  ),
);

console.log(
  JSON.stringify({
    defs: defs.length,
    calls: calls.length,
    resolvedCalls: calls.filter((c) => c.targets.length).length,
    imports: imports.length,
    resolvedImports: imports.filter((i) => i.target).length,
    findings: findings.length,
    flows: flows.length,
    metrics: metrics.length,
  }),
);
