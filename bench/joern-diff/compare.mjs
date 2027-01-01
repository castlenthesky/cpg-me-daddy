#!/usr/bin/env node
// Compare a cpg dump (cpg-dump.mjs) with a Joern export (joern-export.sc), site by site.
//
// Usage: node compare.mjs <run-dir> <workspace-root>
// Reads <run-dir>/cpg-*.jsonl and <run-dir>/joern-*.jsonl. Writes:
//   <run-dir>/cmp-summary.json   every count, bucket and histogram
//   <run-dir>/cmp-methods.jsonl  unmatched definitions (one side only), with a reason guess
//   <run-dir>/cmp-calls.jsonl    every matched call site whose resolution is not "agree", plus
//                                unmatched call sites, one bucket label each
// CMP_SUFFIX=.v2 writes cmp-summary.v2.json etc. instead, so a dated run's graded samples (drawn
// from the unsuffixed files) stay valid while a fixed comparator is checked against them.
//
// Scope: only files BOTH tools parsed are compared (the file sets differ by default excludes);
// the per-tool file coverage is reported separately.

import { createReadStream, createWriteStream, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [runDir, wsArg] = process.argv.slice(2);
if (wsArg === undefined) {
  process.stderr.write('usage: compare.mjs <run-dir> <workspace-root>\n');
  process.exit(2);
}
const WS = resolve(wsArg);
const LINE_TOLERANCE = 25;
const SUFFIX = process.env.CMP_SUFFIX ?? '';
const outName = (base, ext) => `${base}${SUFFIX}${ext}`;

async function* rows(name) {
  const path = join(runDir, name);
  if (!existsSync(path)) return;
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) if (line.length > 0) yield JSON.parse(line);
}

function relPath(p) {
  if (p === null || p === undefined) return '';
  let s = String(p);
  if (s.startsWith(WS)) s = s.slice(WS.length);
  return s.replace(/^[/\\]+/, '').replaceAll('\\', '/');
}

/** "60:0-96:9" -> { line: 60, col: 0, lineEnd: 96 } (cpg lines are 1-based, columns 0-based). */
function parseRange(r) {
  const m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(r ?? '');
  return m ? { line: +m[1], col: +m[2], lineEnd: +m[3], colEnd: +m[4] } : null;
}

const inc = (obj, key, by = 1) => {
  obj[key] = (obj[key] ?? 0) + by;
};
const hist = (obj, n) => inc(obj, n > 10 ? '>10' : n < -10 ? '<-10' : String(n));

// ---------------------------------------------------------------- cpg side
const cpg = {
  files: new Set(),
  methods: [], // {file,name,qual,line,col,lineEnd,params,id}
  types: [],
  calls: [], // {id,file,line,col,name,receiver,status,reason}
  symDef: new Map(), // SYMBOL id -> {kind,file,line,name,qual}
  callTarget: new Map(), // CALL id -> {sym,status,confidence,resolvedBy}
  nodeById: new Map(),
  inherits: [], // {typeId, sym}
};
for await (const n of rows('cpg-nodes.jsonl')) {
  const d = n.data ?? {};
  const r = parseRange(d.range);
  if (n.type === 'MODULE') cpg.files.add(d.file);
  else if (n.type === 'METHOD' && r) {
    const qual = n.id.split(':METHOD:')[1] ?? n.name;
    const m = {
      id: n.id,
      file: d.file,
      name: n.name,
      qual,
      line: r.line,
      col: r.col,
      lineEnd: r.lineEnd,
      // A decorated definition's range starts at its first decorator; the name is where Joern
      // anchors it (LEARNINGS M-012).
      nameLine: parseRange(d.name_range)?.line ?? r.line,
      params: d.params_count,
      kind: d.kind,
    };
    cpg.methods.push(m);
    cpg.nodeById.set(n.id, { kind: 'METHOD', ...m });
  } else if (n.type === 'TYPE_DECL' && r) {
    const qual = n.id.split(':TYPE_DECL:')[1] ?? n.name;
    const t = {
      id: n.id,
      file: d.file,
      name: n.name,
      qual,
      line: r.line,
      col: r.col,
      nameLine: parseRange(d.name_range)?.line ?? r.line,
      kind: d.kind,
    };
    cpg.types.push(t);
    cpg.nodeById.set(n.id, { kind: 'TYPE_DECL', ...t });
  } else if (n.type === 'CALL' && r) {
    cpg.calls.push({
      id: n.id,
      file: d.file,
      line: r.line,
      col: r.col,
      lineEnd: r.lineEnd,
      name: d.callee_name ?? '',
      receiver: d.receiver_text ?? null,
      kind: d.kind,
      status: d.resolution_status ?? null,
      reason: d.resolution_reason ?? null,
    });
  }
}
for await (const e of rows('cpg-edges.jsonl')) {
  if (e.type === 'DEFINES') {
    const def = cpg.nodeById.get(e.source);
    if (def) cpg.symDef.set(e.target, def);
  } else if (e.type === 'CALLS') {
    const prev = cpg.callTarget.get(e.source);
    const t = {
      sym: e.target,
      status: e.data?.status,
      confidence: e.data?.confidence,
      resolvedBy: e.data?.resolvedBy,
    };
    if (prev) (prev.more ??= []).push(t);
    else cpg.callTarget.set(e.source, t);
  } else if (e.type === 'INHERITS_FROM') {
    cpg.inherits.push({ typeId: e.source, sym: e.target });
  }
}

// ---------------------------------------------------------------- joern side
const joern = { files: new Set(), methods: [], types: [], calls: [], imports: 0 };
for await (const f of rows('joern-files.jsonl')) joern.files.add(relPath(f.name));
for await (const m of rows('joern-methods.jsonl'))
  joern.methods.push({ ...m, file: relPath(m.file) });
for await (const t of rows('joern-types.jsonl')) joern.types.push({ ...t, file: relPath(t.file) });
/**
 * Joern lowers class bodies and loops into calls that have no source call: class construction
 * (`<fakeNew>`, `__newInstance.__init__()`, `def <body>(...)()`), method binding (a call named by
 * the method's full name), and the iterator protocol of `for` loops (`__iter__`/`__next__`).
 */
const SYNTHETIC_CALL = (c) =>
  c.name === '' ||
  c.name.includes('<') ||
  c.name.includes(':<module>') ||
  c.code.startsWith('class ') ||
  c.code.startsWith('def <body>') ||
  c.code.startsWith('__newInstance') ||
  /^tmp\d+\./.test(c.code) ||
  /^_iterator_\d+\./.test(c.code) ||
  c.name.startsWith('__ecma.') ||
  c.name === 'require' ||
  c.name === 'import' ||
  ((c.name === '__iter__' || c.name === '__next__') && !c.code.includes(`.${c.name}(`));
/**
 * `x.m!()` is a call of `m`, and cpg names it so; Joern names it by its text, `x.m!`. A callee that has
 * no name keeps what Joern gives it: `waiters.shift()!()` calls a result, `releases[0]!()` an element.
 */
const calleeName = (name) =>
  /(?:^|\.)(#?[\p{ID_Start}$_][\p{ID_Continue}$]*)!+$/u.exec(name)?.[1] ?? name;
joern.syntheticCalls = {};
for await (const c of rows('joern-calls.jsonl')) {
  if (SYNTHETIC_CALL(c)) {
    inc(
      joern.syntheticCalls,
      c.name === '' || c.name.includes(':<module>')
        ? '<class-or-binding>'
        : c.name === 'require' || c.name === 'import'
          ? '<module-load: cpg models as IMPORT>'
          : /^_iterator_\d+\./.test(c.code)
            ? '<for-of-iterator>'
            : c.name.startsWith('__ecma.')
              ? '<ecma-literal-lowering>'
              : /^tmp\d+\./.test(c.code)
                ? '<comprehension-temp>'
                : c.name,
    );
    continue;
  }
  joern.calls.push({ ...c, name: calleeName(c.name), file: relPath(c.file) });
}
for await (const _ of rows('joern-imports.jsonl')) joern.imports++;

// ---------------------------------------------------------------- file scope
const both = new Set([...cpg.files].filter((f) => joern.files.has(f)));
const summary = {
  workspace: WS,
  files: {
    cpg: cpg.files.size,
    joern: [...joern.files].filter((f) => f !== '' && !f.startsWith('<')).length,
    both: both.size,
    cpgOnly: [...cpg.files].filter((f) => !joern.files.has(f)).length,
    joernOnlySample: [...joern.files]
      .filter((f) => f && !f.startsWith('<') && !cpg.files.has(f))
      .slice(0, 25),
    cpgOnlySample: [...cpg.files].filter((f) => !joern.files.has(f)).slice(0, 25),
  },
};

// ---------------------------------------------------------------- definitions
/** Synthetic Joern methods that have no source counterpart. */
/** Joern lambdas (`<lambda>N`) are anonymous functions; matched by position, not by name. */
const isLambda = (m) => m.name.includes('<lambda>');
const isSynthetic = (m) =>
  (m.name.includes('<') && !isLambda(m) && m.name !== '<init>') || m.name === ':program';
/** Joern quotes string-keyed members and numbers duplicates: `"=== INVALID"1` is `=== INVALID`. */
const normName = (n) => (n === '<init>' ? 'constructor' : n.replace(/^"(.*)"\d*$/, '$1'));

/**
 * Pass 1 pairs definitions by (file, name), nearest line within LINE_TOLERANCE. Pass 2 pairs the
 * leftovers by exact (file, line) whatever their names: anonymous functions, which each tool names
 * differently (cpg from context, Joern `<lambda>N`). Pass-2 pairs are counted as `byPosition`.
 */
function matchDefs(cpgDefs, joernDefs) {
  const out = { matched: 0, byPosition: 0, cpgOnly: [], joernOnly: [], lineDelta: {}, pairs: [] };
  const byKey = new Map();
  const byLine = new Map();
  for (const d of cpgDefs) {
    if (!both.has(d.file)) continue;
    const slot = { d, used: false };
    const k = `${d.file}\0${d.name}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(slot);
    for (const line of new Set([d.line, d.nameLine ?? d.line])) {
      const kl = `${d.file}\0${line}`;
      if (!byLine.has(kl)) byLine.set(kl, []);
      byLine.get(kl).push(slot);
    }
  }
  const left = [];
  for (const j of joernDefs) {
    if (!both.has(j.file)) continue;
    const cands = isLambda(j) ? [] : (byKey.get(`${j.file}\0${normName(j.name)}`) ?? []);
    let best = null;
    for (const c of cands) {
      if (c.used) continue;
      const delta = Math.min(
        Math.abs((j.line ?? -999) - c.d.line),
        Math.abs((j.line ?? -999) - (c.d.nameLine ?? c.d.line)),
      );
      if (delta <= LINE_TOLERANCE && (best === null || delta < best.delta)) best = { c, delta };
    }
    if (best) {
      best.c.used = true;
      out.matched++;
      hist(out.lineDelta, (j.line ?? 0) - (best.c.d.nameLine ?? best.c.d.line));
      out.pairs.push([best.c.d, j]);
    } else left.push(j);
  }
  for (const j of left) {
    const slots = (byLine.get(`${j.file}\0${j.line}`) ?? []).filter((s) => !s.used);
    // Prefer the same column when several definitions start on one line.
    const slot = slots.find((s) => s.d.col + 1 === j.col || s.d.col === j.col) ?? slots[0];
    if (slot) {
      slot.used = true;
      out.matched++;
      out.byPosition++;
      hist(out.lineDelta, 0);
      out.pairs.push([slot.d, j]);
    } else out.joernOnly.push(j);
  }
  for (const list of byKey.values()) for (const c of list) if (!c.used) out.cpgOnly.push(c.d);
  return out;
}

const jMethodsReal = joern.methods.filter((m) => !isSynthetic(m));
const jSynthetic = {};
for (const m of joern.methods)
  if (isSynthetic(m) && both.has(m.file)) inc(jSynthetic, /<[^>]+>/.exec(m.name)?.[0] ?? m.name);
const mm = matchDefs(cpg.methods, jMethodsReal);
// An unmatched JS `<init>` is the implicit constructor of a class that declares none: synthetic.
mm.joernOnly = mm.joernOnly.filter((m) => {
  if (m.name !== '<init>') return true;
  inc(jSynthetic, '<init>-implicit');
  return false;
});
// pysrc2cpg also emits a TYPE_DECL per function (same fullName as the METHOD) and a `<meta>` type
// per class; only the class-like ones are compared.
const methodFullNames = new Set(joern.methods.map((m) => m.fullName));
const joernRealTypes = joern.types.filter(
  (t) => !t.name.includes('<') && !methodFullNames.has(t.fullName),
);
const tm = matchDefs(cpg.types, joernRealTypes);
// A Joern TYPE_DECL on the line where cpg has a METHOD is not a type cpg missed (LEARNINGS
// M-013). Graded examples: jssrc2cpg's TYPE_DECL for a function value (object-literal method,
// getter), and one named after a parameter's type annotation (astParentType METHOD).
const cpgMethodLines = new Set();
for (const m of cpg.methods)
  for (const l of [m.line, m.nameLine]) cpgMethodLines.add(`${m.file}\0${l}`);
const joernTypeDeclsOnMethodLine = {};
tm.joernOnly = tm.joernOnly.filter((t) => {
  if (!cpgMethodLines.has(`${t.file}\0${t.line}`)) return true;
  inc(joernTypeDeclsOnMethodLine, t.astParentType ?? '?');
  return false;
});

// Parameter-count agreement on matched methods. Joern lists `self`/`cls` and JS `this` as params.
const paramAgree = { equal: 0, joernPlusReceiver: 0, other: 0, otherSample: [] };
for (const [c, j] of mm.pairs) {
  const jp = j.params.length;
  const jpNoRecv = j.params.filter((p) => p !== 'self' && p !== 'cls' && p !== 'this').length;
  if (c.params === jp) paramAgree.equal++;
  else if (c.params === jpNoRecv) paramAgree.joernPlusReceiver++;
  else {
    paramAgree.other++;
    paramAgree.otherSample.push({
      file: c.file,
      line: c.line,
      name: c.name,
      cpg: c.params,
      joern: j.params,
    });
  }
}

summary.methods = {
  cpg: cpg.methods.filter((m) => both.has(m.file)).length,
  joernReal: jMethodsReal.filter((m) => both.has(m.file)).length,
  joernSynthetic: jSynthetic,
  matched: mm.matched,
  matchedByPosition: mm.byPosition,
  cpgOnlyByKind: Object.fromEntries(
    Object.entries(Object.groupBy(mm.cpgOnly, (d) => d.kind ?? '?')).map(([k, v]) => [k, v.length]),
  ),
  joernOnlyLambdas: mm.joernOnly.filter(isLambda).length,
  cpgOnly: mm.cpgOnly.length,
  joernOnly: mm.joernOnly.length,
  lineDelta: mm.lineDelta,
  params: { ...paramAgree, otherSample: undefined },
};
summary.types = {
  cpg: cpg.types.filter((t) => both.has(t.file)).length,
  joern: joernRealTypes.filter((t) => both.has(t.file)).length,
  matched: tm.matched,
  cpgOnly: tm.cpgOnly.length,
  joernOnly: tm.joernOnly.length,
  joernTypeDeclsOnMethodLine,
  lineDelta: tm.lineDelta,
};

const defOut = createWriteStream(join(runDir, outName('cmp-methods', '.jsonl')));
for (const d of mm.cpgOnly)
  defOut.write(`${JSON.stringify({ bucket: 'method:cpg-only', ...d })}\n`);
for (const d of mm.joernOnly)
  defOut.write(`${JSON.stringify({ bucket: 'method:joern-only', ...d })}\n`);
for (const d of tm.cpgOnly) defOut.write(`${JSON.stringify({ bucket: 'type:cpg-only', ...d })}\n`);
for (const d of tm.joernOnly)
  defOut.write(`${JSON.stringify({ bucket: 'type:joern-only', ...d })}\n`);
for (const s of paramAgree.otherSample)
  defOut.write(`${JSON.stringify({ bucket: 'method:param-mismatch', ...s })}\n`);
defOut.end();

// ---------------------------------------------------------------- definition locations
// A call target, on either side, is reduced to a canonical definition key "file:line". A
// constructor (Python __init__, JS constructor) also yields its class's key, so cpg's
// TYPE_DECL target and Joern's __init__ target count as the same answer.
const joernMethodByFull = new Map();
for (const m of joern.methods) joernMethodByFull.set(m.fullName, m);
const joernTypeByFull = new Map();
for (const t of joern.types) joernTypeByFull.set(t.fullName, t);
const jMethodToCpg = new Map(); // joern method fullName -> cpg def key (via matched pairs)
for (const [c, j] of mm.pairs) jMethodToCpg.set(j.fullName, `${c.file}:${c.line}`);
const jTypeToCpg = new Map();
for (const [c, j] of tm.pairs) jTypeToCpg.set(j.fullName, `${c.file}:${c.line}`);

const CTOR = new Set(['__init__', 'constructor', '<init>', '__new__']);
function joernTargetKeys(callee) {
  const keys = new Set();
  const m = joernMethodByFull.get(callee.fullName);
  if (m) {
    const k = jMethodToCpg.get(m.fullName) ?? `${relPath(m.file)}:${m.line}`;
    keys.add(k);
    if (CTOR.has(m.name)) {
      const t = joernTypeByFull.get(m.astParentFullName);
      if (t) keys.add(jTypeToCpg.get(t.fullName) ?? `${relPath(t.file)}:${t.line}`);
    }
  }
  const t = joernTypeByFull.get(callee.fullName);
  if (t) keys.add(jTypeToCpg.get(t.fullName) ?? `${relPath(t.file)}:${t.line}`);
  return keys;
}

const cpgCtorOf = new Map(); // class key -> __init__ key and back
for (const m of cpg.methods) {
  if (!CTOR.has(m.name)) continue;
  const owner = m.qual.includes('.') ? m.qual.slice(0, m.qual.lastIndexOf('.')) : null;
  const t = owner ? cpg.types.find((x) => x.file === m.file && x.qual === owner) : null;
  if (t) {
    cpgCtorOf.set(`${t.file}:${t.line}`, `${m.file}:${m.line}`);
    cpgCtorOf.set(`${m.file}:${m.line}`, `${t.file}:${t.line}`);
  }
}
function cpgTargetKeys(callId) {
  const t = cpg.callTarget.get(callId);
  const keys = new Set();
  if (!t) return { keys, status: null, edge: null };
  for (const x of [t, ...(t.more ?? [])]) {
    const def = cpg.symDef.get(x.sym);
    if (def) {
      const k = `${def.file}:${def.line}`;
      keys.add(k);
      const other = cpgCtorOf.get(k);
      if (other) keys.add(other);
    }
  }
  return { keys, status: t.status, edge: t };
}

// ---------------------------------------------------------------- call sites
const jByLine = new Map();
for (const c of joern.calls) {
  if (!both.has(c.file)) continue;
  const k = `${c.file}\0${c.line}\0${c.name}`;
  if (!jByLine.has(k)) jByLine.set(k, []);
  jByLine.get(k).push({ c, used: false });
}
for (const list of jByLine.values()) list.sort((a, b) => (a.c.col ?? 0) - (b.c.col ?? 0));

const calls = {
  cpg: 0,
  joern: 0,
  matched: 0,
  matchedByLineShift: 0,
  cpgUnmatched: 0,
  joernUnmatched: 0,
  joernUnmatchedByName: {},
  cpgUnmatchedByKind: {},
  cpgStatus: {},
  cpgResolvedBy: {},
  joernCalleeShape: {},
  buckets: {},
  joernMultiTargetSites: 0,
};
const callOut = createWriteStream(join(runDir, outName('cmp-calls', '.jsonl')));
const emit = (row) => callOut.write(`${JSON.stringify(row)}\n`);

function takeJoern(file, line, name) {
  const list = jByLine.get(`${file}\0${line}\0${name}`);
  const slot = list?.find((s) => !s.used);
  if (slot) slot.used = true;
  return slot?.c ?? null;
}

const cpgCallsInScope = cpg.calls.filter((c) => both.has(c.file));
cpgCallsInScope.sort((a, b) =>
  a.file === b.file ? a.line - b.line || a.col - b.col : a.file < b.file ? -1 : 1,
);
calls.cpg = cpgCallsInScope.length;
calls.joern = joern.calls.filter((c) => both.has(c.file)).length;

for (const c of cpgCallsInScope) {
  let j = takeJoern(c.file, c.line, c.name);
  let shifted = false;
  if (!j) {
    // Multi-line call expressions: Joern may anchor at a later line than the expression start.
    for (let l = c.line + 1; l <= Math.min(c.lineEnd ?? c.line, c.line + 5) && !j; l++)
      j = takeJoern(c.file, l, c.name);
    shifted = j !== null;
  }
  const ct = cpgTargetKeys(c.id);
  inc(calls.cpgStatus, ct.status ?? c.status ?? 'none');
  if (ct.edge?.resolvedBy) inc(calls.cpgResolvedBy, ct.edge.resolvedBy);
  if (!j) {
    calls.cpgUnmatched++;
    inc(calls.cpgUnmatchedByKind, c.kind ?? 'call');
    emit({
      bucket: 'site:cpg-only',
      file: c.file,
      line: c.line,
      col: c.col,
      name: c.name,
      receiver: c.receiver,
      kind: c.kind,
      cpg: { status: ct.status ?? c.status, reason: c.reason, targets: [...ct.keys] },
    });
    continue;
  }
  calls.matched++;
  if (shifted) calls.matchedByLineShift++;

  const internal = j.callees.filter((x) => !x.isExternal);
  const jKeys = new Set();
  for (const x of internal) for (const k of joernTargetKeys(x)) jKeys.add(k);
  // First candidate only: what a consumer that takes Joern's call edge at face value gets.
  const firstKeys = internal.length > 0 ? joernTargetKeys(internal[0]) : new Set();
  if (internal.length > 1) calls.joernMultiTargetSites++;
  inc(
    calls.joernCalleeShape,
    internal.length === 0
      ? j.callees.length === 0
        ? 'none'
        : 'external'
      : internal.length === 1
        ? 'one-internal'
        : 'many-internal',
  );

  let bucket;
  const cpgHas = ct.keys.size > 0;
  const jHas = jKeys.size > 0;
  if (cpgHas && jHas) {
    const agreeFirst = [...ct.keys].some((k) => firstKeys.has(k));
    const agreeAny = [...ct.keys].some((k) => jKeys.has(k));
    bucket = agreeFirst ? 'agree' : agreeAny ? 'agree-not-first' : 'disagree';
  } else if (cpgHas) bucket = 'cpg-only';
  else if (jHas) bucket = 'joern-only';
  else
    bucket = j.callees.length > 0 || ct.status === 'external' ? 'both-external-or-none' : 'neither';
  inc(calls.buckets, bucket);
  // 'agree' rows are emitted too: the agreement baseline is sampled, since both tools can be wrong together.
  if (bucket !== 'both-external-or-none' && bucket !== 'neither') {
    emit({
      bucket,
      file: c.file,
      line: c.line,
      col: c.col,
      name: c.name,
      receiver: c.receiver,
      code: j.code,
      cpg: {
        status: ct.status ?? c.status,
        reason: c.reason,
        resolvedBy: ct.edge?.resolvedBy,
        confidence: ct.edge?.confidence,
        targets: [...ct.keys],
      },
      joern: {
        dispatch: j.dispatch,
        methodFullName: j.methodFullName,
        candidates: internal.length,
        first: [...firstKeys],
        // cpg's own targets first, so a capped list still shows whether Joern has them (M-009).
        targets: [...jKeys]
          .toSorted((a, b) => Number(ct.keys.has(b)) - Number(ct.keys.has(a)))
          .slice(0, 50),
        firstFullName: internal[0]?.fullName ?? null,
      },
    });
  }
}
for (const list of jByLine.values())
  for (const s of list)
    if (!s.used) {
      if (s.c.name === '__iter__' || s.c.name === '__next__') {
        // `for x in y:` lowered to y.__iter__()/__next__(); no source call to match.
        inc(joern.syntheticCalls, '<for-loop-iterator>');
        continue;
      }
      calls.joernUnmatched++;
      inc(calls.joernUnmatchedByName, s.c.name);
      emit({
        bucket: 'site:joern-only',
        file: s.c.file,
        line: s.c.line,
        col: s.c.col,
        name: s.c.name,
        code: s.c.code,
        joern: {
          dispatch: s.c.dispatch,
          methodFullName: s.c.methodFullName,
          // Without these a grader inferred Joern's link from the name (LEARNINGS M-014).
          targets: [
            ...new Set(
              s.c.callees.filter((x) => !x.isExternal).flatMap((x) => [...joernTargetKeys(x)]),
            ),
          ].slice(0, 50),
        },
      });
    }
// Keep the top 40 unmatched Joern call names; the tail is noise.
calls.joernUnmatchedByName = Object.fromEntries(
  Object.entries(calls.joernUnmatchedByName)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 40),
);
callOut.end();
summary.calls = calls;
summary.calls.joernSyntheticDropped = joern.syntheticCalls;
summary.imports = { joern: joern.imports };

// ---------------------------------------------------------------- inheritance
const inh = {
  cpgEdgesToWorkspace: 0,
  joernEdgesToWorkspace: 0,
  agree: 0,
  cpgOnly: 0,
  joernOnly: 0,
};
const cpgInh = new Map(); // type key -> Set(target type key)
for (const { typeId, sym } of cpg.inherits) {
  const t = cpg.nodeById.get(typeId);
  const def = cpg.symDef.get(sym);
  if (!t || !def || !both.has(t.file)) continue;
  inh.cpgEdgesToWorkspace++;
  const k = `${t.file}:${t.line}`;
  if (!cpgInh.has(k)) cpgInh.set(k, new Set());
  cpgInh.get(k).add(`${def.file}:${def.line}`);
}
for (const [c, j] of tm.pairs) {
  const k = `${c.file}:${c.line}`;
  const jt = new Set();
  for (const base of j.inheritsFrom) {
    const t = joernTypeByFull.get(base);
    if (t && !t.name.startsWith('<'))
      jt.add(jTypeToCpg.get(t.fullName) ?? `${relPath(t.file)}:${t.line}`);
  }
  inh.joernEdgesToWorkspace += jt.size;
  const ct = cpgInh.get(k) ?? new Set();
  for (const x of jt)
    if (ct.has(x)) inh.agree++;
    else inh.joernOnly++;
  for (const x of ct) if (!jt.has(x)) inh.cpgOnly++;
}
summary.inheritance = inh;

writeFileSync(
  join(runDir, outName('cmp-summary', '.json')),
  `${JSON.stringify(summary, null, 2)}\n`,
);
process.stdout.write(
  `files both=${both.size} methods matched=${mm.matched} cpgOnly=${mm.cpgOnly.length} joernOnly=${mm.joernOnly.length} | calls matched=${calls.matched}/${calls.cpg} buckets=${JSON.stringify(calls.buckets)}\n`,
);
