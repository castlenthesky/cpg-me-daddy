// classify.cjs <repo> <workspace> <payload(off)>: where the target of each call cpg leaves unresolved lives, per tsc
const { join, dirname, relative } = require('node:path');
const { readFileSync, existsSync } = require('node:fs');
const [, , REPO, ROOT0, PAY] = process.argv;
const ts = require(join(REPO, 'node_modules/typescript'));
const ROOT = require('node:fs').realpathSync(ROOT0);
const p = JSON.parse(readFileSync(PAY, 'utf8'));
const svcs = new Map();
function svc(abs) {
  let cfg = '<inf>';
  for (let d = dirname(abs); d.startsWith(ROOT); d = dirname(d)) if (existsSync(join(d, 'tsconfig.json'))) { cfg = join(d, 'tsconfig.json'); break; }
  if (svcs.has(cfg)) return svcs.get(cfg);
  let options = { target: 9, module: 99, moduleResolution: 100, strict: true }, names = [];
  if (cfg !== '<inf>') { const c = ts.getParsedCommandLineOfConfigFile(cfg, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} }); options = c.options; names = c.fileNames; }
  const s = { options, names: new Set(names) }; svcs.set(cfg, s); return s;
}
const calls = p.nodes.filter((n) => n.type === 'CALL' && /\.(ts|tsx|mts|cts)$/.test(n.data.file));
const out = new Set(p.edges.filter((e) => e.type === 'CALLS').map((e) => e.source));
for (const n of calls) { const a = join(ROOT, n.data.file); svc(a).names.add(a); }
for (const s of svcs.values()) { s.prog = ts.createProgram([...s.names], s.options); s.ck = s.prog.getTypeChecker(); }
const T = {}, R = {}, ex = {};
const bump = (t, k, e) => { t[k] = (t[k] ?? 0) + 1; if (e && t === T) (ex[k] ??= []).push(e); };
const at = new Map();
const where = (d) => { const f = d.getSourceFile().fileName; if (/\/node_modules\/typescript\/lib\/lib\./.test(f)) return 'JS built-in (lib.*.d.ts)'; if (f.includes('/node_modules/')) return 'npm package'; return 'workspace'; };
let total = 0, open = 0;
for (const n of calls) {
  total++;
  const st = n.data.resolution_status;
  if (out.has(n.id) || st === 'external') continue;
  open++;
  const a = join(ROOT, n.data.file), s = svc(a), sf = s.prog.getSourceFile(a);
  if (!sf) { bump(T, 'no source'); continue; }
  if (!at.has(a)) { const m = new Map(); (function w(x) { if (ts.isCallExpression(x) || ts.isNewExpression(x)) { const b = sf.getLineAndCharacterOfPosition(x.getStart(sf)), e = sf.getLineAndCharacterOfPosition(x.end); m.set(`${b.line + 1}:${b.character}-${e.line + 1}:${e.character}`, x); } ts.forEachChild(x, w); })(sf); at.set(a, m); }
  const x = at.get(a).get(n.data.range);
  if (!x) { bump(T, 'other syntax (await/tag)'); continue; }
  let e = x.expression; while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  const nm = ts.isPropertyAccessExpression(e) ? e.name : e;
  let sym = s.ck.getSymbolAtLocation(nm); if (sym && sym.flags & ts.SymbolFlags.Alias) sym = s.ck.getAliasedSymbol(sym);
  const text = `${n.data.file}:${n.data.range.split(':')[0]} ${x.getText(sf).replace(/\s+/g, ' ').slice(0, 90)}`;
  const recv = ts.isPropertyAccessExpression(e);
  const d = sym?.declarations?.[0];
  if (!d) { const t = recv ? s.ck.getTypeAtLocation(e.expression) : s.ck.getTypeAtLocation(e); bump(T, t.flags & ts.TypeFlags.Any ? 'type is any' : 'no declaration', text); continue; }
  const w = where(d);
  if (w !== 'workspace') { bump(T, w, text); continue; }
  bump(T, 'workspace: ' + ts.SyntaxKind[d.kind] + (d.parent && ts.isTypeLiteralNode(d.parent) ? ' in type literal' : ''), text);
}
console.log('TS calls', total, 'unresolved by cpg', open);
for (const [k, v] of Object.entries(T).sort((a, b) => b[1] - a[1])) { console.log(String(v).padStart(6), (100 * v / open).toFixed(1).padStart(5) + '%', k); }
for (const k of Object.keys(ex).filter((k) => k.startsWith('workspace') || k.startsWith('type is') || k.startsWith('no decl'))) { console.log('\n#', k); for (let i = 0; i < Math.min(5, ex[k].length); i++) console.log('  ', ex[k][Math.floor(i * ex[k].length / 5)]); }
