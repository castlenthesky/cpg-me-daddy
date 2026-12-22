#!/usr/bin/env node
// SCIP index (<raw>/index.scip) -> tool-bench normalized schema (SCHEMA.md).
//
// SCIP models symbols and occurrences (definition / reference), not call sites. Calls are derived
// from reference occurrences only: a reference to a callable symbol counts as a call when the source
// text right after the occurrence is `(` (after optional whitespace, TS generic args `<...>`, or
// `?.`), or, in TS/JS, when the reference follows `new`. The target is the symbol's own definition
// occurrence(s) as the compiler resolved it; no target is ever guessed.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [wsArg, raw, norm] = process.argv.slice(2);
const TOOLS =
  process.env.SCIP_TOOLS ?? join(process.env.HOME, 'projects/foss/_tool-bench/tools/scip');
const ws = spawnSync('pwd', ['-P'], { cwd: wsArg, encoding: 'utf8' }).stdout.trim();

// --- decode -----------------------------------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), 'scip-norm-'));
const jsonPath = join(tmp, 'index.json');
const r = spawnSync(
  'sh',
  [
    '-c',
    `"$0" print --json "$1" > "$2"`,
    join(TOOLS, 'bin/scip'),
    join(raw, 'index.scip'),
    jsonPath,
  ],
  {
    stdio: 'inherit',
  },
);
if (r.status !== 0) throw new Error(`scip print failed: ${r.status}`);
const index = JSON.parse(readFileSync(jsonPath, 'utf8'));
rmSync(tmp, { recursive: true, force: true });
const docs = index.documents ?? [];
const toolInfo = index.metadata?.tool_info ?? {};
const isPy = toolInfo.name === 'scip-python';

// SymbolInformation.Kind values (scip.proto).
const K = {
  Class: 7,
  Constant: 8,
  Constructor: 9,
  Function: 17,
  Interface: 21,
  Method: 26,
  Variable: 61,
  StaticMethod: 80,
  AbstractMethod: 66,
  TypeAlias: 55,
  File: 16,
};
const FN_KINDS = new Map([
  [K.Function, 'function'],
  [K.Method, 'method'],
  [K.Constructor, 'method'],
  [K.StaticMethod, 'method'],
  [K.AbstractMethod, 'method'],
]);

// --- per-document helpers ---------------------------------------------------------------------
const srcCache = new Map();
const source = (file) => {
  if (!srcCache.has(file)) {
    let text = '';
    try {
      text = readFileSync(join(ws, file), 'utf8');
    } catch {}
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    srcCache.set(file, { text, starts });
  }
  return srcCache.get(file);
};
const rng = (a) =>
  a.length === 3
    ? { sl: a[0], sc: a[1], el: a[0], ec: a[2] }
    : { sl: a[0], sc: a[1], el: a[2], ec: a[3] };
const off = (s, line, ch) => (s.starts[line] ?? s.text.length) + ch;
const slice = (file, range) => {
  const s = source(file);
  return s.text.slice(off(s, range.sl, range.sc), off(s, range.el, range.ec));
};
const symKey = (file, sym) => (sym.startsWith('local ') ? `${file}\0${sym}` : sym);
const lastDescriptorName = (sym) => {
  const m = /(?:`((?:[^`]|``)+)`|([^/#.:()`\s]+))(?:\([^)]*\)\.|#|\.|:|\/|!)$/.exec(sym);
  return m ? (m[1] ?? m[2]).replaceAll('``', '`') : sym;
};

// --- pass 1: symbol info, definitions -----------------------------------------------------------
const info = new Map();
for (const s of index.external_symbols ?? []) info.set(s.symbol, s);
for (const d of docs)
  for (const s of d.symbols ?? []) info.set(symKey(d.relative_path, s.symbol), s);

let encodingMisses = 0;
const defsOf = new Map(); // symKey -> [{file, line, range, enc}]
for (const d of docs) {
  const file = d.relative_path;
  for (const o of d.occurrences ?? []) {
    if (!((o.symbol_roles ?? 0) & 1)) continue;
    const k = symKey(file, o.symbol);
    const list = defsOf.get(k) ?? defsOf.set(k, []).get(k);
    list.push({
      file,
      range: rng(o.range),
      enc: o.enclosing_range ? rng(o.enclosing_range) : undefined,
    });
  }
}

// Callable classification of a symbol: 'function' | 'method' | 'class' | 'interface' | undefined.
function classify(k, sym, defs) {
  const si = info.get(k);
  const kind = si?.kind;
  if (kind !== undefined && kind !== 0) {
    if (FN_KINDS.has(kind)) return FN_KINDS.get(kind);
    if (kind === K.Class) return 'class';
    if (kind === K.Interface) return 'interface';
    // scip-typescript gives a `const f = () => ...` / `function` expression initializer an
    // enclosing_range on the variable's definition; plain values never get one.
    if ((kind === K.Constant || kind === K.Variable) && defs?.some((x) => x.enc)) return 'function';
    return undefined;
  }
  if (sym.startsWith('local ')) {
    const doc = si?.documentation?.[0] ?? '';
    if (/^```\w*\n(?:@[^\n]*\n)*(?:async\s+)?def\s/.test(doc)) return 'function';
    if (/^```\w*\n(?:@[^\n]*\n)*class\s/.test(doc)) return 'class';
    if (/^```ts\n(?:function)\s/.test(doc)) return 'function';
    if (/^```ts\n(?:class)\s/.test(doc)) return 'class';
    return undefined;
  }
  if (/\([^)]*\)\.$/.test(sym)) return /#[^#/]*\([^)]*\)\.$/.test(sym) ? 'method' : 'function';
  if (sym.endsWith('#')) return 'class';
  return undefined;
}

// --- defs ----------------------------------------------------------------------------------------
const defs = [];
const callableKind = new Map(); // symKey -> kind for symbols defined in the workspace
const fileDefs = new Map(); // file -> [{start, end, line, key}]
for (const [k, list] of defsOf) {
  const sym = k.includes('\0') ? k.split('\0')[1] : k;
  const kind = classify(k, sym, list);
  if (!kind) continue;
  callableKind.set(k, kind);
  for (const dd of list) {
    let name = slice(dd.file, dd.range);
    const expect = lastDescriptorName(sym);
    if (
      !sym.startsWith('local ') &&
      name !== expect &&
      !(expect === '<constructor>' && name === 'constructor')
    ) {
      encodingMisses++;
      name = expect;
    }
    const line = dd.range.sl + 1;
    const rec = { kind, name, file: dd.file, line };
    if (dd.enc) rec.endLine = dd.enc.el + 1;
    defs.push(rec);
    const fd = fileDefs.get(dd.file) ?? fileDefs.set(dd.file, []).get(dd.file);
    fd.push({
      start: dd.enc ? dd.enc.sl + 1 : line,
      end: dd.enc ? dd.enc.el + 1 : bodyEnd(dd.file, dd.range),
      line,
      kind,
    });
  }
}
// Last resort for a def with neither an enclosing range nor a parsable body: it spans to the line
// before the next def in the file.
for (const list of fileDefs.values()) {
  list.sort((a, b) => a.start - b.start || a.line - b.line);
  list.forEach((d, i) => {
    if (d.end === undefined)
      d.end = i + 1 < list.length ? Math.max(d.line, list[i + 1].start - 1) : Infinity;
  });
}
// End line (1-based) of the body of a def the indexer gave no enclosing range (scip-typescript local
// functions, interface method signatures). Used only to attribute `caller`. TS: match the braces of
// the body after the parameter list; a signature ending in `;` ends on its own line. Python: the
// last line indented deeper than the `def`/`class` line.
function bodyEnd(file, range) {
  const s = source(file);
  if (isPy) {
    // Skip the (possibly multi-line) header to the `:` at bracket depth 0, then take every following
    // line indented deeper than the header's first line.
    const t = s.text;
    let i = off(s, range.el, range.ec);
    for (let depth = 0; i < t.length; i++) {
      const c = t[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ':' && depth === 0) break;
    }
    let line = range.sl;
    while (line + 1 < s.starts.length && s.starts[line + 1] <= i) line++;
    const lineAt = (n) => t.slice(s.starts[n], (s.starts[n + 1] ?? t.length + 1) - 1);
    const base = ind(lineAt(range.sl));
    let last = line;
    for (let n = line + 1; n < s.starts.length; n++) {
      const l = lineAt(n);
      if (l.trim() === '' || l.trim().startsWith('#')) continue;
      if (ind(l) <= base) break;
      last = n;
    }
    return last + 1;
  }
  const t = s.text;
  let i = off(s, range.el, range.ec);
  let depth = 0;
  for (; i < t.length; i++) {
    const c = t[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && c === ';') return range.sl + 1;
    else if (depth === 0 && c === '{') break;
  }
  if (i >= t.length) return undefined;
  for (depth = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < t.length && t[i] !== c; i++) if (t[i] === '\\') i++;
    } else if (c === '/' && t[i + 1] === '/') i = t.indexOf('\n', i);
    else if (c === '/' && t[i + 1] === '*') i = t.indexOf('*/', i + 2) + 1;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) break;
    if (i < 0) return undefined;
  }
  let line = range.sl;
  while (line + 1 < s.starts.length && s.starts[line + 1] <= i) line++;
  return line + 1;
}
const callerOf = (file, line) => {
  let best;
  for (const d of fileDefs.get(file) ?? [])
    if (
      d.kind !== 'interface' &&
      d.start <= line &&
      line <= d.end &&
      (!best || d.end - d.start <= best.end - best.start)
    )
      best = d;
  return best ? `${file}:${best.line}` : undefined;
};
const targetsOf = (k) => [
  ...new Set((defsOf.get(k) ?? []).map((d) => `${d.file}:${d.range.sl + 1}`)),
];

// --- calls and imports ---------------------------------------------------------------------------
const calls = [];
const imports = [];
const moduleFile = new Map(); // module symbol -> file holding its definition
for (const [k, list] of defsOf)
  if (/(\/|\/__init__:)$/.test(k) && !k.includes('\0')) moduleFile.set(k, list[0].file);
// Python: dotted module name <-> file, from the module symbols scip-python defines
// (`pydantic_ai._cancel`/__init__: -> pydantic_ai._cancel).
const pyModName = (sym) => /(?:`([^`]+)`|([^\s`/]+))\/__init__:$/.exec(sym)?.slice(1).find(Boolean);
const fileByModName = new Map();
const modNameByFile = new Map();
if (isPy)
  for (const [k, file] of moduleFile) {
    const name = pyModName(k);
    if (!name || name.includes(' ')) continue;
    fileByModName.set(name, file);
    modNameByFile.set(file, name);
  }
// scip-python names the module symbol of a relative import by its bare text (`from ._cancel import`
// -> `_cancel/__init__:`), which matches no definition. Resolve it by Python's relative-import rule
// against the importing file's own module name (from its scip module symbol).
const resolveRelative = (file, spec) => {
  const own = modNameByFile.get(file);
  if (!own) return undefined;
  const dots = /^\.+/.exec(spec)[0].length;
  const parts = own.split('.');
  if (!/\/__init__\.pyi?$/.test(file)) parts.pop();
  for (let i = 1; i < dots; i++) parts.pop();
  const rest = spec.slice(dots);
  const name = [...parts, ...(rest ? [rest] : [])].join('.');
  return fileByModName.get(name);
};

const isCallAfter = (text, i) => {
  while (/\s/.test(text[i] ?? '')) i++;
  if (!isPy && text[i] === '<') {
    let depth = 0;
    for (; i < text.length; i++) {
      if (text[i] === '<') depth++;
      else if (text[i] === '>' && text[i - 1] !== '=') {
        if (--depth === 0) break;
      } else if (/[;{}]/.test(text[i])) return false;
    }
    i++;
    while (/\s/.test(text[i] ?? '')) i++;
  }
  if (text.startsWith('?.(', i)) return true;
  return text[i] === '(';
};
// scip-typescript records an object-literal method that implements an interface member
// (`{ get(path) { ... } }`) as a plain *reference* to the interface method, not a definition. It
// reads `name(` like a call, so it is excluded: the previous token is `{` or `,` (after modifiers
// and comment lines) and the matching `)` is followed by `{` or a `:` return type.
const isObjectMethodDef = (text, a, b) => {
  if (isPy) return false;
  let i = b;
  while (/\s/.test(text[i] ?? '')) i++;
  if (text[i] === '<') {
    for (let depth = 0; i < text.length; i++) {
      if (text[i] === '<') depth++;
      else if (text[i] === '>' && text[i - 1] !== '=' && --depth === 0) break;
    }
    i++;
    while (/\s/.test(text[i] ?? '')) i++;
  }
  if (text[i] !== '(') return false;
  for (let depth = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === '\\') i++;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) break;
  }
  i++;
  while (/\s/.test(text[i] ?? '')) i++;
  if (text[i] !== '{' && text[i] !== ':') return false;
  let before = text
    .slice(Math.max(0, a - 2000), a)
    .replace(/(?:\b(?:async|get|set|static)\s+|\*\s*)+$/, '');
  for (;;) {
    before = before.replace(/[ \t]+$/, '');
    const nl = before.lastIndexOf('\n');
    const lineText = before.slice(nl + 1).trim();
    if (lineText === '' || /^(\/\/|\/\*|\*)/.test(lineText)) {
      if (nl < 0) return false;
      before = before.slice(0, nl);
      continue;
    }
    return /[{,]$/.test(lineText);
  }
};
// Python sites that read `name(` but are not calls: a property setter/deleter `def x(self, v)`, which
// scip-python records as a reference to the property, and a class pattern `case Foo():`.
const isPyNonCall = (s, range, a) => {
  if (!isPy) return false;
  const lineStart = s.starts[range.sl];
  const before = s.text.slice(lineStart, a);
  if (/^\s*(async\s+)?(def|class)\s+$/.test(before)) return true;
  return /^\s*case\s/.test(before);
};
const isNewBefore = (text, i) =>
  !isPy && /\bnew\s+(?:[\w$]+\s*\.\s*)*$/.test(text.slice(Math.max(0, i - 200), i));

let modRefs = 0;
for (const d of docs) {
  const file = d.relative_path;
  const s = source(file);
  const seenImport = new Set();
  for (const o of d.occurrences ?? []) {
    if ((o.symbol_roles ?? 0) & 1) continue;
    const range = rng(o.range);
    const k = symKey(file, o.symbol);
    // imports
    if (moduleFile.has(k) || /(\/|\/__init__:)$/.test(o.symbol)) {
      const text = slice(file, range);
      const lineText = s.text.slice(s.starts[range.sl], s.starts[range.sl + 1] ?? s.text.length);
      const isImport = isPy ? /^\s*(from|import)\s/.test(lineText) : /^['"`]/.test(text);
      if (!isImport || o.symbol.startsWith('local ')) continue;
      modRefs++;
      const module = isPy ? text : text.slice(1, -1);
      const key = `${range.sl}:${module}`;
      if (seenImport.has(key)) continue;
      seenImport.add(key);
      const rec = { file, line: range.sl + 1, module };
      if (moduleFile.has(k)) rec.target = moduleFile.get(k);
      else if (isPy && module.startsWith('.')) {
        const t = resolveRelative(file, module);
        if (t) rec.target = t;
      }
      imports.push(rec);
      continue;
    }
    if (o.symbol.startsWith('local ') && !defsOf.has(k)) continue;
    const kind =
      callableKind.get(k) ?? (defsOf.has(k) ? undefined : classify(k, o.symbol, undefined));
    if (!kind || kind === 'interface') continue;
    const a = off(s, range.sl, range.sc);
    const b = off(s, range.el, range.ec);
    const isNew = isNewBefore(s.text, a);
    if (
      !isNew &&
      (!isCallAfter(s.text, b) || isObjectMethodDef(s.text, a, b) || isPyNonCall(s, range, a))
    )
      continue;
    if (kind === 'class' && !isPy && !isNew) continue;
    const rec = {
      file,
      line: range.sl + 1,
      name: s.text.slice(a, b) || lastDescriptorName(o.symbol),
    };
    const caller = callerOf(file, range.sl + 1);
    if (caller) rec.caller = caller;
    rec.targets = defsOf.has(k) ? targetsOf(k) : [];
    if (!defsOf.has(k)) rec.external = true;
    calls.push(rec);
  }
}

// --- graph.json ----------------------------------------------------------------------------------
const relKinds = {};
let occDef = 0;
let occRef = 0;
let localSyms = 0;
let wsSyms = 0;
for (const d of docs) {
  for (const o of d.occurrences ?? []) {
    if ((o.symbol_roles ?? 0) & 1) occDef++;
    else occRef++;
  }
  for (const si of d.symbols ?? []) {
    if (si.symbol.startsWith('local ')) localSyms++;
    else wsSyms++;
    for (const rel of si.relationships ?? [])
      for (const f of ['is_reference', 'is_implementation', 'is_type_definition', 'is_definition'])
        if (rel[f]) relKinds[f] = (relKinds[f] ?? 0) + 1;
  }
}
const extSyms = (index.external_symbols ?? []).length;
const nodeKinds = {
  document: docs.length,
  symbol: wsSyms,
  localSymbol: localSyms,
  externalSymbol: extSyms,
};
const edgeKinds = { definitionOccurrence: occDef, referenceOccurrence: occRef, ...relKinds };
const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
const resolved = calls.filter((c) => c.targets.length).length;
writeFileSync(
  join(norm, 'graph.json'),
  JSON.stringify(
    {
      tool: toolInfo.name,
      version: toolInfo.version,
      nodes: sum(nodeKinds),
      edges: sum(edgeKinds),
      nodeKinds,
      edgeKinds,
      storage: 'flatfile (SCIP protobuf index.scip)',
      notes: [
        'nodes = documents + SymbolInformation entries; edges = occurrences + symbol relationships',
        'calls derived from reference occurrences followed by `(` / `?.(` / generic args, or preceded by `new` (TS)',
        `calls=${calls.length} resolvedToWorkspace=${resolved} external=${calls.length - resolved}`,
        `defs whose name slice did not match the symbol descriptor (position-encoding mismatch): ${encodingMisses}`,
        `module references in import statements: ${modRefs}`,
      ],
    },
    null,
    2,
  ),
);
const jsonl = (f, rows) =>
  writeFileSync(
    join(norm, f),
    rows.map((x) => JSON.stringify(x)).join('\n') + (rows.length ? '\n' : ''),
  );
jsonl('defs.jsonl', defs);
jsonl('calls.jsonl', calls);
jsonl('imports.jsonl', imports);
jsonl('metrics.jsonl', []);
jsonl('findings.jsonl', []);
jsonl('flows.jsonl', []);
const na = { available: false };
writeFileSync(
  join(norm, 'analytics.json'),
  JSON.stringify(
    {
      community: na,
      cyclomatic: na,
      cohesion: na,
      betweenness: na,
      pagerank: na,
      taint: na,
      deadCode: na,
      cycles: na,
      other: [],
    },
    null,
    2,
  ),
);
console.log(
  `defs=${defs.length} calls=${calls.length} resolved=${resolved} imports=${imports.length} (with target ${imports.filter((i) => i.target).length}) encodingMisses=${encodingMisses}`,
);

function ind(l) {
  return /^[ \t]*/.exec(l)[0].length;
}
