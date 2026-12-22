#!/usr/bin/env node
// tool-bench compare: like-for-like comparison of every tool's normalized graph for one run.
//
//   node compare.mjs --date <run> [--repos a,b] [--oracle scip] [--per-tool 15] [--seed 20261222]
//
// Per repo it writes $RUNS/<date>/<repo>/_compare/:
//   summary.json   coverage, def agreement, call-edge agreement vs the oracle and vs consensus
//   defs.jsonl     the canonical definition universe: which tools model each definition
//   samples.jsonl  call edges to grade: per tool, claims the oracle does not confirm ("unconfirmed")
//                  and oracle edges the tool misses ("missed"), with source excerpts
//
// Method
// - Definitions (function, method, class, interface) from every tool are clustered into canonical
//   definitions: same file, same short name, name lines within 2 (decorators, overload anchors).
// - Calls are compared as caller-def -> callee-def edges between canonical definitions, so tools
//   that keep call sites and tools that keep only def->def CALLS edges are measured the same way.
//   A call with no caller is attributed to the innermost canonical definition whose range holds
//   the call line (module level when none).
// - A constructor target is folded into its class (new Foo() -> Foo, whichever a tool links).
// - The oracle is SCIP (compiler-grade name resolution). Its misses are real too (no deps
//   installed), so "unconfirmed" claims are graded by agents against the source before anything is
//   called wrong; the oracle's own edges are sampled for grading as well.

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce(
      (acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc),
      [],
    ),
);
const ROOT = process.env.BENCH_ROOT ?? join(homedir(), 'projects/foss/_tool-bench');
const RUN = join(ROOT, 'runs', args.date);
const ORACLE = args.oracle ?? 'scip';
const PER_TOOL = Number(args['per-tool'] ?? 15);
const SEED = Number(args.seed ?? 20261222);
const repos = args.repos
  ? args.repos.split(',')
  : readdirSync(RUN).filter(
      (d) => !d.startsWith('_') && existsSync(join(RUN, d)) && !d.includes('.'),
    );

const CALLABLE = new Set(['function', 'method']);
const TYPE = new Set(['class', 'interface']);
const CTOR = new Set(['constructor', '__init__', '__new__']);

for (const repo of repos) await compareRepo(repo);

async function compareRepo(repo) {
  const rdir = join(RUN, repo);
  const ws = join(ROOT, 'ws', repo);
  const tools = readdirSync(rdir).filter((t) => existsSync(join(rdir, t, 'norm', 'defs.jsonl')));
  const data = {};
  for (const t of tools) {
    const n = join(rdir, t, 'norm');
    data[t] = {
      graph: readJson(join(n, 'graph.json')),
      defs: await readJsonl(join(n, 'defs.jsonl')),
      calls: await readJsonl(join(n, 'calls.jsonl')),
      imports: await readJsonl(join(n, 'imports.jsonl')),
      findings: await readJsonl(join(n, 'findings.jsonl')),
      flows: await readJsonl(join(n, 'flows.jsonl')),
      metrics: await readJsonl(join(n, 'metrics.jsonl')),
      analytics: readJson(join(n, 'analytics.json')),
      measure: readJson(join(rdir, t, 'measure.json')),
    };
  }

  // ---------------------------------------------------------- canonical definitions
  const canon = new Map(); // id -> {id,file,name,line,endLine,kind,tools:Set}
  const byFileName = new Map(); // file\0name -> [canon]
  const toolKey = {}; // tool -> Map(file:line -> canonId[])
  for (const t of tools) {
    toolKey[t] = new Map();
    for (const d of data[t].defs) {
      if (!CALLABLE.has(d.kind) && !TYPE.has(d.kind)) continue;
      if (!d.file || !d.line) continue;
      const name = shortName(d.name);
      const k = `${d.file}\0${name}`;
      const list = byFileName.get(k) ?? byFileName.set(k, []).get(k);
      let c = list.find((x) => Math.abs(x.line - d.line) <= 2);
      if (!c) {
        c = {
          id: `${d.file}:${d.line}:${name}`,
          file: d.file,
          name,
          line: d.line,
          endLine: d.endLine,
          kind: TYPE.has(d.kind) ? 'type' : 'callable',
          tools: new Set(),
        };
        list.push(c);
        canon.set(c.id, c);
      }
      if (d.endLine && (!c.endLine || d.endLine > c.endLine)) c.endLine = d.endLine;
      c.tools.add(t);
      const key = `${d.file}:${d.line}`;
      const ids = toolKey[t].get(key) ?? toolKey[t].set(key, []).get(key);
      if (!ids.includes(c.id)) ids.push(c.id);
    }
  }
  // Spatial index for "which canonical def holds this line" and for loose target lookup.
  const byFile = new Map();
  for (const c of canon.values())
    (byFile.get(c.file) ?? byFile.set(c.file, []).get(c.file)).push(c);
  for (const list of byFile.values()) list.sort((a, b) => a.line - b.line);
  const enclosing = (file, line, kind) => {
    let best = null;
    for (const c of byFile.get(file) ?? []) {
      if (c.line > line) break;
      if (kind && c.kind !== kind) continue;
      if (c.endLine && c.endLine >= line && (!best || c.line >= best.line)) best = c;
    }
    return best;
  };
  const foldCtor = (c) => {
    if (!c || !CTOR.has(c.name)) return c;
    const cls = enclosing(c.file, c.line, 'type');
    return cls ?? c;
  };
  const resolveKey = (t, key) => {
    const ids = toolKey[t].get(key);
    let c = ids ? canon.get(ids.find((i) => canon.get(i).kind === 'callable') ?? ids[0]) : null;
    if (!c) {
      const [file, l] = splitKey(key);
      c = (byFile.get(file) ?? []).find((x) => Math.abs(x.line - l) <= 2) ?? null;
    }
    return foldCtor(c);
  };

  // ---------------------------------------------------------- call edges
  const edges = {}; // tool -> Map(edgeKey -> {from,to,site})
  const siteStats = {};
  for (const t of tools) {
    const m = new Map();
    let sites = 0,
      resolvedSites = 0,
      external = 0,
      siteless = 0;
    for (const c of data[t].calls) {
      sites++;
      if (c.siteless) siteless++;
      if (c.external) external++;
      if (!c.targets?.length) continue;
      resolvedSites++;
      let from = c.caller ? resolveKey(t, c.caller) : null;
      if (!from && c.file && c.line)
        from = enclosing(c.file, c.line, 'callable') ?? { id: `${c.file}:<module>` };
      for (const tk of c.targets) {
        const to = resolveKey(t, tk);
        if (!from || !to) continue;
        const k = `${from.id} -> ${to.id}`;
        if (!m.has(k))
          m.set(k, {
            from: from.id,
            to: to.id,
            site: c.siteless ? null : `${c.file}:${c.line}`,
            name: c.name,
          });
      }
    }
    edges[t] = m;
    siteStats[t] = { sites, resolvedSites, external, siteless, edges: m.size };
  }

  // ---------------------------------------------------------- agreement
  const hasOracle = tools.includes(ORACLE);
  const O = hasOracle ? edges[ORACLE] : new Map();
  const oracleDefs = hasOracle
    ? new Set([...canon.values()].filter((c) => c.tools.has(ORACLE)).map((c) => c.id))
    : null;
  const allEdgeKeys = new Map();
  for (const t of tools)
    for (const k of edges[t].keys()) allEdgeKeys.set(k, (allEdgeKeys.get(k) ?? 0) + 1);
  const graphTools = tools.filter((t) => edges[t].size > 0);
  const quorum = Math.max(2, Math.ceil(graphTools.length / 2));
  const consensus = new Set([...allEdgeKeys].filter(([, n]) => n >= quorum).map(([k]) => k));

  const perTool = {};
  for (const t of tools) {
    const T = edges[t];
    const defsCallable = [...canon.values()].filter(
      (c) => c.tools.has(t) && c.kind === 'callable',
    ).length;
    const defsType = [...canon.values()].filter((c) => c.tools.has(t) && c.kind === 'type').length;
    const uniqueDefs = [...canon.values()].filter(
      (c) => c.tools.has(t) && c.tools.size === 1,
    ).length;
    const r = {
      nativeNodes: data[t].graph?.nodes ?? null,
      nativeEdges: data[t].graph?.edges ?? null,
      defsCallable,
      defsType,
      uniqueDefs,
      ...siteStats[t],
      imports: data[t].imports.length,
      resolvedImports: data[t].imports.filter((i) => i.target).length,
      findings: data[t].findings.length,
      flows: data[t].flows.length,
      metrics: data[t].metrics.length,
      consensusEdgesHeld: [...consensus].filter((k) => T.has(k)).length,
      uniqueEdges: [...T.keys()].filter((k) => allEdgeKeys.get(k) === 1).length,
    };
    if (hasOracle && t !== ORACLE) {
      // Only edges whose two ends the oracle models can be checked against it.
      const checkable = [...T.entries()].filter(
        ([, e]) => oracleDefs.has(e.from) && oracleDefs.has(e.to),
      );
      const confirmed = checkable.filter(([k]) => O.has(k)).length;
      const oracleDefsHeld = [...oracleDefs].filter((id) => canon.get(id).tools.has(t)).length;
      r.oracle = {
        defRecall: ratio(oracleDefsHeld, oracleDefs.size),
        edgesCheckable: checkable.length,
        edgesConfirmed: confirmed,
        edgePrecisionVsOracle: ratio(confirmed, checkable.length),
        edgeRecallVsOracle: ratio([...O.keys()].filter((k) => T.has(k)).length, O.size),
        unconfirmed: checkable.length - confirmed,
      };
    }
    perTool[t] = r;
  }

  // ---------------------------------------------------------- samples for grading
  const rng = mulberry32(SEED ^ hash(repo));
  const samples = [];
  const srcCache = new Map();
  const lines = (file) => {
    if (!srcCache.has(file)) {
      try {
        srcCache.set(file, readFileSync(join(ws, file), 'utf8').split('\n'));
      } catch {
        srcCache.set(file, null);
      }
    }
    return srcCache.get(file);
  };
  const excerpt = (file, line, before = 1, after = 4) => {
    const ls = lines(file);
    if (!ls || !line) return null;
    const out = [];
    for (let i = Math.max(1, line - before); i <= Math.min(ls.length, line + after); i++)
      out.push(`${i === line ? '>' : ' '}${String(i).padStart(5)} ${ls[i - 1].slice(0, 160)}`);
    return out.join('\n');
  };
  const describe = (e) => {
    const from = canon.get(e.from);
    const to = canon.get(e.to);
    return {
      from: from ? { file: from.file, line: from.line, name: from.name } : { id: e.from },
      to: to ? { file: to.file, line: to.line, name: to.name } : { id: e.to },
      site: e.site,
      calleeName: e.name,
      excerpts: {
        site: e.site ? excerpt(...splitKey(e.site), 2, 2) : null,
        caller: from ? excerpt(from.file, from.line, 0, 3) : null,
        callee: to ? excerpt(to.file, to.line, 1, 4) : null,
      },
    };
  };
  for (const t of tools) {
    if (t === ORACLE || !hasOracle) continue;
    const T = edges[t];
    const unconf = [...T.entries()].filter(
      ([k, e]) => oracleDefs.has(e.from) && oracleDefs.has(e.to) && !O.has(k),
    );
    const missed = [...O.entries()].filter(([k]) => !T.has(k));
    for (const [k, e] of pick(unconf, PER_TOOL, rng))
      samples.push({
        id: `${repo}:${t}:u:${samples.length}`,
        repo,
        tool: t,
        bucket: 'unconfirmed-claim',
        edge: k,
        claimedBy: toolsWith(k),
        ...describe(e),
      });
    for (const [k, e] of pick(missed, Math.ceil(PER_TOOL / 3), rng))
      samples.push({
        id: `${repo}:${t}:m:${samples.length}`,
        repo,
        tool: t,
        bucket: 'missed-oracle-edge',
        edge: k,
        claimedBy: toolsWith(k),
        ...describe(e),
      });
  }
  if (hasOracle)
    for (const [k, e] of pick([...O.entries()], PER_TOOL, rng))
      samples.push({
        id: `${repo}:${ORACLE}:o:${samples.length}`,
        repo,
        tool: ORACLE,
        bucket: 'oracle-claim',
        edge: k,
        claimedBy: toolsWith(k),
        ...describe(e),
      });
  function toolsWith(k) {
    return tools.filter((t) => edges[t].has(k));
  }

  // ---------------------------------------------------------- write
  const out = join(rdir, '_compare');
  mkdirSync(out, { recursive: true });
  const defAgreement = {};
  for (let n = 1; n <= tools.length; n++)
    defAgreement[n] = [...canon.values()].filter((c) => c.tools.size === n).length;
  writeFileSync(
    join(out, 'summary.json'),
    JSON.stringify(
      {
        repo,
        tools,
        oracle: hasOracle ? ORACLE : null,
        canonicalDefs: canon.size,
        defsHeldByNTools: defAgreement,
        consensusQuorum: quorum,
        consensusEdges: consensus.size,
        perTool,
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(out, 'defs.jsonl'),
    [...canon.values()].map((c) => JSON.stringify({ ...c, tools: [...c.tools] })).join('\n') + '\n',
  );
  writeFileSync(
    join(out, 'samples.jsonl'),
    samples.map((s) => JSON.stringify(s)).join('\n') + (samples.length ? '\n' : ''),
  );
  console.log(
    `${repo}: ${tools.length} tools, ${canon.size} canonical defs, ${consensus.size} consensus edges, ${samples.length} samples -> ${out}`,
  );
  for (const [t, r] of Object.entries(perTool))
    console.log(
      `  ${t.padEnd(22)} defs ${String(r.defsCallable + r.defsType).padStart(6)} edges ${String(r.edges).padStart(6)} consensus ${String(r.consensusEdgesHeld).padStart(6)}${r.oracle ? ` P=${r.oracle.edgePrecisionVsOracle} R=${r.oracle.edgeRecallVsOracle} defR=${r.oracle.defRecall}` : ''}`,
    );
}

function shortName(n) {
  const s = String(n ?? '');
  const parts = s.split(/[.#:/]/).filter(Boolean);
  return (parts.at(-1) ?? s).replace(/\(.*$/, '');
}
function splitKey(k) {
  const i = k.lastIndexOf(':');
  return [k.slice(0, i), Number(k.slice(i + 1))];
}
function ratio(a, b) {
  return b ? Math.round((a / b) * 1000) / 1000 : null;
}
function readJson(f) {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}
async function readJsonl(f) {
  const out = [];
  if (!existsSync(f)) return out;
  for await (const l of createInterface({ input: createReadStream(f) }))
    if (l.trim()) out.push(JSON.parse(l));
  return out;
}
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(s) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
function pick(xs, n, rng) {
  const a = xs.toSorted((x, y) => (x[0] < y[0] ? -1 : 1));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}
