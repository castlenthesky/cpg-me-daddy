// call-truth.spike.cjs <repo> <workspace>: every CALL of the workspace's graph against the declaration
// TypeScript gives its callee, with resolve.typescript.checker off and fill. CPG_TYPESCRIPT names the
// typescript fill uses. A CALL's range takes in its `await`. Replaces classify-unresolved.spike.cjs,
// which missed the awaited calls.
const { join, dirname } = require('node:path');
const fs = require('node:fs');
const REPO = fs.realpathSync(process.argv[2]);
const ROOT = fs.realpathSync(process.argv[3]);
const E = require(join(REPO, 'packages/engine/dist/index.js'));
const ts = require(join(REPO, 'node_modules/typescript'));
const CODE = /\.(ts|tsx|mts|cts)$/;

async function graph(checker) {
  const deps = { locateTypescript: (root) => E.locateTypescript(process.env, root, E.isFileSync) };
  const consumers = { inspect: false, store: 'memory', vscode: false };
  const engine = E.createEngine({ version: '0', consumers }, deps);
  const session = await engine.connect({ host: '127.0.0.1', port: 1, graph: 'x' }, { readOnly: false });
  const resolve = { perSiteMs: 250, perFileMs: 900, typescript: { checker } };
  const request = { config: { root: ROOT, resolve }, session, resumeFrom: null };
  await engine.index(request, () => {}, new AbortController().signal);
  const picture = await engine.inspect(session);
  await session.close();
  return picture.payload ?? picture;
}

const programs = new Map();
function programOf(abs) {
  let config = '';
  for (let d = dirname(abs); d.startsWith(ROOT); d = dirname(d))
    if (fs.existsSync(join(d, 'tsconfig.json'))) { config = join(d, 'tsconfig.json'); break; }
  if (!programs.has(config)) {
    let options = { target: 9, module: 99, moduleResolution: 100, strict: true };
    let names = [];
    if (config !== '') {
      const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} };
      const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, host);
      ({ options, fileNames: names } = parsed);
    }
    programs.set(config, { options, names: new Set(names) });
  }
  return programs.get(config);
}

// A copy of this repository links node_modules here, so its own packages are reached through REPO.
const ownPackage = (real) => /^\/(packages|apps)\//.test(real.slice(REPO.length)) && real.startsWith(REPO) && !real.includes('/node_modules/');
function placeOf(file) {
  if (/\/typescript\/lib\/lib\./.test(file)) return { where: 'built-in' };
  const real = fs.realpathSync(file);
  if (real.startsWith(ROOT + '/') && !real.includes('/node_modules/')) return { where: 'workspace', path: real.slice(ROOT.length + 1), built: false };
  if (ownPackage(real)) return { where: 'workspace', path: real.slice(REPO.length + 1).replace('/dist/', '/src/').replace(/\.d\.ts$/, '.ts'), built: real.endsWith('.d.ts') };
  return { where: 'npm' };
}

(async () => {
  const graphs = { off: await graph('off'), fill: await graph('fill') };
  const calls = (g) => g.nodes.filter((n) => n.type === 'CALL' && CODE.test(n.data.file));
  const files = [...new Set(calls(graphs.off).map((n) => n.data.file))];
  for (const f of files) programOf(join(ROOT, f)).names.add(join(ROOT, f));
  for (const p of programs.values()) { p.program = ts.createProgram([...p.names], p.options); p.checker = p.program.getTypeChecker(); }
  const truth = new Map();
  for (const f of files) {
    const { program, checker } = programOf(join(ROOT, f));
    const sf = program.getSourceFile(join(ROOT, f));
    const point = (o) => { const p = sf.getLineAndCharacterOfPosition(o); return `${p.line + 1}:${p.character}`; };
    (function visit(x) {
      if (ts.isCallExpression(x) || ts.isNewExpression(x) || ts.isTaggedTemplateExpression(x)) {
        let callee = x.expression ?? x.tag;
        while (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee)) callee = callee.expression;
        let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        let outer = x;
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
        const whole = ts.isAwaitExpression(outer.parent) ? outer.parent : x;
        const declarations = (symbol?.declarations ?? []).map((d) => {
          const g = d.getSourceFile();
          const line = (o) => g.getLineAndCharacterOfPosition(o).line + 1;
          return { ...placeOf(g.fileName), kind: ts.SyntaxKind[d.kind], name: d.name?.getText(g), first: line(d.getStart(g)), last: line(d.end) };
        });
        truth.set(`${f} ${point(whole.getStart(sf))}-${point(whole.end)}`, { declarations, text: x.getText(sf).replace(/\s+/g, ' ').slice(0, 100) });
      }
      ts.forEachChild(x, visit);
    })(sf);
  }
  for (const [mode, g] of Object.entries(graphs)) {
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const group = (type, key, value) => { const m = new Map(); for (const e of g.edges) if (e.type === type) m.set(e[key], [...(m.get(e[key]) ?? []), e[value]]); return m; };
    const definers = group('DEFINES', 'target', 'source');
    const targets = group('CALLS', 'source', 'target');
    const count = {};
    const shown = {};
    const seen = new Set();
    for (const n of calls(g)) {
      const key = `${n.data.file} ${n.data.range}`;
      const t = truth.get(key);
      seen.add(key);
      const linked = (targets.get(n.id) ?? []).flatMap((s) => definers.get(s) ?? []).map((id) => byId.get(id)).filter(Boolean);
      const own = t?.declarations.filter((d) => d.where === 'workspace') ?? [];
      const agrees = (d) => linked.some((q) => {
        const [first, last] = q.data.range.split('-').map((p) => Number(p.split(':')[0]));
        return q.data.file === d.path && (d.built ? q.data.name === d.name || q.data.name === 'constructor' : first <= d.last && d.first <= last);
      });
      let kind;
      if (t === undefined) kind = 'no call found at the range';
      else if (own.length > 0) kind = linked.length === 0 ? `workspace, missed: ${own[0].kind}` : own.some(agrees) ? 'workspace, linked right' : 'workspace, LINKED WRONG';
      else if (t.declarations.length === 0) kind = linked.length > 0 ? 'TypeScript has no answer, linked' : 'TypeScript has no answer, not linked';
      else if (linked.length > 0) kind = `${t.declarations[0].where}, LINKED WRONG`;
      else kind = `${t.declarations[0].where}, ${n.data.resolution_status === 'external' || targets.has(n.id) ? 'external' : 'left unresolved'}`;
      count[kind] = (count[kind] ?? 0) + 1;
      (shown[kind] ??= []).push(`${n.data.file}:${n.data.range.split(':')[0]} ${t?.text}`);
    }
    console.log(`\n== ${mode}`);
    for (const [kind, v] of Object.entries(count).toSorted((a, b) => b[1] - a[1])) console.log(String(v).padStart(6), kind);
    const total = Object.entries(count).reduce((a, [k, v]) => a + (k.startsWith('workspace') ? v : 0), 0);
    console.log(`workspace calls linked right: ${count['workspace, linked right']} of ${total}; calls with no CALL node: ${[...truth.keys()].filter((k) => !seen.has(k)).length}`);
    for (const [kind, lines] of Object.entries(shown)) if (/WRONG|no answer|no call/.test(kind)) console.log(`# ${kind}\n  ${lines.slice(0, 5).join('\n  ')}`);
  }
})();
