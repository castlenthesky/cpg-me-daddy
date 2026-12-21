// U9.1.1 spike: per TypeScript CALL site, tsc's go-to-definition at the callee name vs cpg's answer.
// usage: node ts-ceiling.cjs <repo> <workspace> <payload.json> [samples.json]
const ts = require(require('node:path').join(process.argv[2], 'node_modules/typescript'));
const { readFileSync, existsSync, writeFileSync } = require('node:fs');
const { join, dirname, relative } = require('node:path');
const [, , , ROOT, PAYLOAD, SAMPLES] = process.argv;
const p = JSON.parse(readFileSync(PAYLOAD, 'utf8'));

const isTs = (f) => /\.(ts|tsx|mts|cts)$/.test(f) && !f.endsWith('.d.ts');
// definer (file, name start) -> fqn
const fqnOf = new Map();
for (const e of p.edges) if (e.type === 'DEFINES') fqnOf.set(e.source, e.target);
const definerAt = new Map();
for (const n of p.nodes) {
  const nr = n.data?.name_range;
  if (!nr || !fqnOf.has(n.id)) continue;
  const [r, c] = nr.split('-')[0].split(':').map(Number);
  const key = `${n.data.file}:${r}:${c}`;
  const f = fqnOf.get(n.id);
  definerAt.set(key, definerAt.has(key) && definerAt.get(key) !== f ? null : f);
}
const callsOf = new Map();
for (const e of p.edges)
  if (e.type === 'CALLS') (callsOf.get(e.source) ?? callsOf.set(e.source, []).get(e.source)).push(e);

// one LanguageService per nearest tsconfig.json (tsserver's configured projects), else inferred
const services = new Map();
function configOf(abs) {
  for (let d = dirname(abs); d.startsWith(ROOT); d = dirname(d)) {
    if (existsSync(join(d, 'tsconfig.json'))) return join(d, 'tsconfig.json');
    if (d === ROOT) break;
  }
  return undefined;
}
function serviceFor(abs) {
  const cfg = configOf(abs) ?? '<inferred>';
  if (services.has(cfg)) return services.get(cfg);
  let options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: false, strict: true };
  let names = [];
  if (cfg !== '<inferred>') {
    const parsed = ts.getParsedCommandLineOfConfigFile(cfg, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
    if (parsed) { options = parsed.options; names = parsed.fileNames; }
  }
  const files = new Set(names);
  const host = {
    getScriptFileNames: () => [...files],
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) => (existsSync(f) ? ts.ScriptSnapshot.fromString(readFileSync(f, 'utf8')) : undefined),
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
  };
  const svc = { ls: ts.createLanguageService(host, ts.createDocumentRegistry()), files };
  services.set(cfg, svc);
  return svc;
}

const tally = {};
const bump = (k) => (tally[k] = (tally[k] ?? 0) + 1);
const samples = [];
const t0 = Date.now();
let asked = 0, askMs = 0;
const byFile = new Map();
for (const n of p.nodes) if (n.type === 'CALL' && isTs(n.data.file)) (byFile.get(n.data.file) ?? byFile.set(n.data.file, []).get(n.data.file)).push(n);
for (const [file, calls] of byFile) {
  const abs = join(ROOT, file);
  const svc = serviceFor(abs);
  svc.files.add(abs);
  const prog = svc.ls.getProgram();
  const sf = prog.getSourceFile(abs);
  if (!sf) { for (const _ of calls) bump('no-source-file'); continue; }
  const callAt = new Map();
  (function walk(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isDecorator(node) || ts.isTaggedTemplateExpression(node)) {
      const s = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const e = sf.getLineAndCharacterOfPosition(node.getEnd());
      { const k = `${s.line + 1}:${s.character}-${e.line + 1}:${e.character}`; if (!callAt.has(k)) callAt.set(k, node); }
    }
    ts.forEachChild(node, walk);
  })(sf);
  for (const call of calls) {
    const node = callAt.get(call.data.range);
    const cpgEdges = callsOf.get(call.id) ?? [];
    const cpgTargets = cpgEdges.filter((e) => e.data.status === 'resolved' || e.data.status === 'ambiguous').map((e) => e.target).sort();
    const cpg = call.data.resolution_status ?? (cpgEdges[0]?.data.status) ?? 'none';
    const receiver = call.data.receiver_text !== undefined;
    const kindKey = receiver ? 'receiver-call' : 'plain-call';
    if (!node) { bump(`${kindKey}: no-ts-node`); continue; }
    let ex = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
    while (ts.isAwaitExpression(ex) || ts.isCallExpression(ex) && (ts.isAwaitExpression(node) || ts.isDecorator(node))) ex = ts.isAwaitExpression(ex) ? ex.expression : ex.expression;
    while (ts.isNonNullExpression(ex) || ts.isParenthesizedExpression(ex)) ex = ex.expression;
    const name = ts.isPropertyAccessExpression(ex) ? ex.name : ts.isIdentifier(ex) ? ex : undefined;
    if (!name) { bump(`${kindKey}: no-name-token`); continue; }
    const q0 = performance.now();
    const defs = svc.ls.getDefinitionAtPosition(abs, name.getStart(sf)) ?? [];
    askMs += performance.now() - q0; asked++;
    const mapped = [];
    let outside = 0, unplaced = 0;
    for (const d of defs) {
      const rel = relative(ROOT, d.fileName);
      if (rel.startsWith('..') || rel.includes('node_modules') || d.fileName.endsWith('.d.ts') && !existsSync(join(ROOT, rel))) { outside++; continue; }
      const dsf = svc.ls.getProgram().getSourceFile(d.fileName);
      const lc = dsf.getLineAndCharacterOfPosition(d.textSpan.start);
      const f = definerAt.get(`${rel}:${lc.line + 1}:${lc.character}`);
      if (f) mapped.push(f); else unplaced++;
    }
    const tsc = defs.length === 0 ? 'none' : mapped.length > 0 && unplaced === 0 && outside === 0 ? 'indexed' : outside > 0 && mapped.length === 0 && unplaced === 0 ? 'outside' : unplaced > 0 && mapped.length === 0 && outside === 0 ? 'unplaced' : 'mixed';
    const tscTargets = [...new Set(mapped)].sort();
    let verdict;
    if (cpgTargets.length > 0 && tsc === 'indexed') verdict = JSON.stringify(cpgTargets) === JSON.stringify(tscTargets) ? 'agree' : 'DISAGREE';
    else if (cpgTargets.length > 0) verdict = `cpg-only(tsc ${tsc})`;
    else if (tsc === 'indexed') verdict = `GAIN(cpg ${cpg})`;
    else verdict = `neither(cpg ${cpg}, tsc ${tsc})`;
    bump(`${kindKey}: ${verdict}`);
    if (receiver) {
      const at = sf.getPositionOfLineAndCharacter(...call.data.range.split('-')[0].split(':').map((x, i) => (i === 0 ? Number(x) - 1 : Number(x))));
      for (const [k, ask] of [['receiver', (a, q) => svc.ls.getDefinitionAtPosition(a, q)], ['receiver-type', (a, q) => svc.ls.getTypeDefinitionAtPosition(a, q)]]) {
        const ds = ask(abs, at) ?? [];
        const place = ds.map((d) => {
          const rel = relative(ROOT, d.fileName);
          if (rel.startsWith('..') || rel.includes('node_modules')) return 'outside';
          const dsf = svc.ls.getProgram().getSourceFile(d.fileName);
          const lc = dsf.getLineAndCharacterOfPosition(d.textSpan.start);
          return definerAt.get(`${rel}:${lc.line + 1}:${lc.character}`) ? 'indexed' : 'unplaced';
        });
        const v = ds.length === 0 ? 'none' : place.every((x) => x === 'indexed') ? 'indexed' : place.every((x) => x === 'outside') ? 'outside' : place.every((x) => x === 'unplaced') ? 'unplaced(local/param/no-definer)' : 'mixed';
        bump(`~${k} site: tsc ${v}`);
      }
    }
    if (verdict === 'DISAGREE' || verdict.startsWith('GAIN') || verdict.startsWith('cpg-only'))
      samples.push({ verdict, kindKey, file, range: call.data.range, text: node.getText(sf).slice(0, 80), cpgTargets, tscTargets });
  }
}
const ordered = Object.entries(tally).sort();
for (const [k, v] of ordered) console.log(`${String(v).padStart(6)}  ${k}`);
console.log(`files ${byFile.size}, projects ${services.size}, asked ${asked}, ask ms ${askMs.toFixed(0)} (${(askMs / asked).toFixed(2)}/site), wall ${Date.now() - t0} ms`);
if (SAMPLES) writeFileSync(SAMPLES, JSON.stringify(samples, null, 1));
