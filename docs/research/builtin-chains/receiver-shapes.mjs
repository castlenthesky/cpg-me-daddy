// Index the repo as cpg.config.yaml does (tests excluded) into memory and classify each receiver-unknown CALL
// by receiver shape. Run after `bun run compile`: node docs/research/builtin-chains/receiver-shapes.mjs
// Writes receiver-unknown.json beside the cwd (OUT=dir to change); prints the status tally.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const eng = await import(`${REPO}/packages/engine/dist/index.js`);
const { createEngine, DEFAULT_EXCLUDES } = eng;

const exclude = [
  ...DEFAULT_EXCLUDES,
  'fixtures/**',
  'apps/vscode/host-tests/**',
];
const engine = createEngine({
  version: '0.0.0',
  consumers: { inspect: false, store: 'memory', vscode: false },
});
const session = await engine.connect({ host: 'localhost', port: 0, graph: 'x' }, { readOnly: false });
const config = { root: REPO, exclude };
const t0 = Date.now();
const report = await engine.index({ config, session, resumeFrom: null }, () => {}, new AbortController().signal);
const payload = await engine.inspect(session, config);
console.error(`indexed ${report.files?.length ?? '?'} files in ${Date.now() - t0} ms; nodes ${payload.nodes.length}`);

const byId = new Map(payload.nodes.map((n) => [n.id, n]));
const scopeOf = new Map(); // CALL -> first IN_SCOPE target
const parentOf = new Map(); // decl -> declaring decl
const paramsOf = new Map(); // METHOD -> Set(param names)
const callsOut = new Map(); // CALL -> [edge status]
for (const e of payload.edges) {
  if (e.type === 'IN_SCOPE' && !scopeOf.has(e.source)) scopeOf.set(e.source, e.target);
  else if (e.type === 'DECLARES') parentOf.set(e.target, e.source);
  else if (e.type === 'HAS_PARAM') {
    const p = byId.get(e.target);
    if (!paramsOf.has(e.source)) paramsOf.set(e.source, new Set());
    paramsOf.get(e.source).add(p?.data?.name ?? p?.name);
  } else if (e.type === 'CALLS') {
    if (!callsOut.has(e.source)) callsOut.set(e.source, []);
    callsOut.get(e.source).push(e.data?.status);
  }
}
// per file: imported bindings and module-level names (MEMBER / METHOD / TYPE_DECL directly under the MODULE)
const imported = new Map();
const moduleNames = new Map();
const add = (m, f, v) => { if (!m.has(f)) m.set(f, new Set()); m.get(f).add(v); };
for (const n of payload.nodes) {
  const d = n.data ?? {};
  if (n.type === 'IMPORT') for (const b of d.bound_names ?? []) add(imported, d.file, b);
  if ((n.type === 'MEMBER' || n.type === 'METHOD' || n.type === 'TYPE_DECL') && byId.get(parentOf.get(n.id))?.type === 'MODULE')
    add(moduleNames, d.file, d.name ?? n.name);
}
const paramsInChain = (scope) => {
  const s = new Set();
  for (let x = scope; x; x = parentOf.get(x)) for (const p of paramsOf.get(x) ?? []) s.add(p);
  return s;
};
const isTest = (f) => /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\.|\.test-d\.ts$|(^|\/)test_.*\.py$|_test\.py$/.test(f);

function shape(d, file, scope) {
  const r = (d.receiver_text ?? '').trim();
  if (!r) return 'no receiver: bare f()';
  if (r === 'this') return 'this.m()';
  if (r === 'super') return 'super.m()';
  if (r.startsWith('this.')) return 'this.field.m()';
  if (/^["'`]/.test(r)) return 'string/template literal receiver';
  if (r.startsWith('[')) return 'array literal receiver';
  if (r.startsWith('{')) return 'object literal receiver';
  if (r.startsWith('/')) return 'regex literal receiver';
  if (r.startsWith('(')) return 'parenthesized expr receiver';
  if (r.startsWith('new ')) return 'new X().m()';
  if (r.startsWith('await ')) return '(await x).m()';
  if (/\)\s*$/.test(r) || /\)\s*[.?!]/.test(r)) return 'call result chain f().m()';
  if (/\]\s*$/.test(r) || r.includes('[')) return 'element access a[i].m()';
  const root = r.split(/[.?!]/)[0];
  const dotted = r.includes('.');
  let kind;
  if (paramsInChain(scope).has(root)) kind = 'parameter';
  else if (imported.get(file)?.has(root)) kind = 'imported binding';
  else if (moduleNames.get(file)?.has(root)) kind = 'module-level binding';
  else if (/^[A-Z]/.test(root) && !dotted) kind = 'capitalized global (Math/JSON/Object/…)';
  else kind = 'local variable';
  return `${kind}${dotted ? ' .member chain' : ''}`;
}

const tally = {};
const bump = (k, ...ks) => { let o = tally; for (const x of [k, ...ks.slice(0, -1)]) o = o[x] ??= {}; const last = ks.at(-1); o[last] = (o[last] ?? 0) + 1; };
const rows = [];
let totalCalls = 0;
for (const n of payload.nodes) {
  if (n.type !== 'CALL') continue;
  totalCalls++;
  const d = n.data ?? {};
  const out = callsOut.get(n.id);
  const status = out ? (out.includes('resolved') ? 'resolved' : out[0]) : d.resolution_status ?? 'none';
  const reason = out ? '(edge)' : d.resolution_reason ?? '-';
  const lang = /\.py[i]?$/.test(d.file) ? 'py' : 'ts/js';
  const test = isTest(d.file) ? 'test' : 'src';
  bump('status', `${status}/${reason}`, lang);
  if (reason !== 'receiver-unknown') continue;
  const sh = shape(d, d.file, scopeOf.get(n.id));
  rows.push({ file: d.file, callee: d.callee_name, receiver: d.receiver_text ?? '', kind: d.kind, shape: sh, lang, test });
}
writeFileSync(`${process.env.OUT ?? '.'}/receiver-unknown.json`, JSON.stringify(rows));
console.log(JSON.stringify({ totalCalls, receiverUnknown: rows.length, status: tally.status }, null, 1));
