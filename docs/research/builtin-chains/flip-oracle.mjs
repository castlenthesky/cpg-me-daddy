// Decision 529's gate (report only, not in `check`). Two modes, run after `bun run compile`:
//   node docs/research/builtin-chains/flip-oracle.mjs dump <out.json> [root]
//     index root (default: this repo, tests excluded as receiver-shapes.mjs does) and write every
//     CALL's answer and every CALLS edge;
//   node docs/research/builtin-chains/flip-oracle.mjs compare <before.json> <after.json> [root] [tsRoot]
//     list every changed CALL, require each to be receiver-unknown -> external builtin, require the
//     CALLS edges to be identical, and ask tsc's getSymbolAtLocation about each flipped callee: it
//     must name a symbol whose every declaration is in typescript/lib (the ES lib), never a
//     workspace file or another package's declarations. Prints a JSON summary; exits 1 on any
//     disagreement. Never commit its output.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const [mode, first, second, rootArg, tsRootArg] = process.argv.slice(2);

async function dump(out, root) {
  const { createEngine, DEFAULT_EXCLUDES } = await import(`${REPO}/packages/engine/dist/index.js`);
  const exclude = [...DEFAULT_EXCLUDES, 'fixtures/**', 'apps/vscode/host-tests/**'];
  const engine = createEngine({
    version: '0.0.0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect({ host: 'localhost', port: 0, graph: 'x' }, { readOnly: false });
  const config = { root, exclude };
  await engine.index({ config, session, resumeFrom: null }, () => {}, new AbortController().signal);
  const payload = await engine.inspect(session, config);
  const calls = {};
  for (const n of payload.nodes) {
    if (n.type !== 'CALL') continue;
    const d = n.data ?? {};
    calls[n.id] = {
      file: d.file,
      range: d.range,
      callee: d.callee_name,
      receiver: d.receiver_text ?? '',
      answer: `${d.resolution_status ?? '-'}/${d.resolution_reason ?? '-'}`,
    };
  }
  const edges = payload.edges
    .filter((e) => e.type === 'CALLS')
    .map((e) => `${e.source} -> ${e.target} ${e.data?.status ?? '-'} ${String(e.data?.confidence ?? '-')}`)
    .toSorted();
  writeFileSync(out, JSON.stringify({ root, calls, edges }));
  const unknown = Object.values(calls).filter((c) => c.answer === 'unresolved/receiver-unknown').length;
  console.log(JSON.stringify({ calls: Object.keys(calls).length, receiverUnknown: unknown, edges: edges.length }));
}

function compare(beforePath, afterPath, indexed, tsRoot) {
  const before = JSON.parse(readFileSync(beforePath, 'utf8'));
  const after = JSON.parse(readFileSync(afterPath, 'utf8'));
  const problems = [];
  const flips = [];
  for (const [id, b] of Object.entries(before.calls)) {
    const a = after.calls[id];
    if (a === undefined) problems.push(`gone: ${id}`);
    else if (a.answer !== b.answer) {
      if (b.answer === 'unresolved/receiver-unknown' && a.answer === 'external/builtin') flips.push({ id, ...a });
      else problems.push(`changed ${b.answer} -> ${a.answer}: ${id}`);
    }
  }
  for (const id of Object.keys(after.calls)) if (!(id in before.calls)) problems.push(`new: ${id}`);
  const edgesBefore = new Set(before.edges);
  const edgesAfter = new Set(after.edges);
  const added = after.edges.filter((e) => !edgesBefore.has(e));
  const removed = before.edges.filter((e) => !edgesAfter.has(e));
  for (const e of [...added, ...removed]) problems.push(`CALLS edge ${added.includes(e) ? 'added' : 'removed'}: ${e}`);

  const require = createRequire(join(REPO, 'package.json'));
  const ts = require('typescript');
  // tsc reads a flipped file under tsRoot when it is byte-identical there (a frozen corpus has no
  // node_modules, so pass the checkout), else the indexed copy.
  const at = (file) => {
    const copy = join(tsRoot, file);
    const same = ts.sys.fileExists(copy) && ts.sys.readFile(copy) === ts.sys.readFile(join(indexed, file));
    return same ? copy : join(indexed, file);
  };
  const libDir = dirname(require.resolve('typescript/lib/lib.d.ts')).replaceAll('\\', '/');
  const configPath = ts.findConfigFile(tsRoot, ts.sys.fileExists, 'tsconfig.base.json') ??
    ts.findConfigFile(tsRoot, ts.sys.fileExists, 'tsconfig.json');
  const options = configPath
    ? ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, dirname(configPath)).options
    : {};
  const files = [...new Set(flips.map((f) => at(f.file)))];
  const program = ts.createProgram(files, { ...options, noEmit: true, allowJs: true, composite: false });
  const checker = program.getTypeChecker();
  const owners = {};
  const disagreements = [];
  for (const flip of flips) {
    const source = program.getSourceFile(at(flip.file));
    const [start, end] = flip.range.split('-').map((p) => p.split(':').map(Number));
    if (source === undefined || start === undefined || end === undefined) {
      disagreements.push(`${flip.id}: no source`);
      continue;
    }
    // The range is `line:column-line:column`, lines 1-based and columns 0-based.
    const startPos = source.getPositionOfLineAndCharacter(start[0] - 1, start[1]);
    const endPos = source.getPositionOfLineAndCharacter(end[0] - 1, end[1]);
    let call;
    const visit = (node) => {
      if (node.getStart(source) <= startPos && node.getEnd() >= endPos) {
        if (ts.isCallExpression(node) && node.getEnd() === endPos) call = node;
        ts.forEachChild(node, visit);
      }
    };
    visit(source);
    let callee = call?.expression;
    while (callee && (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee))) callee = callee.expression;
    const name = callee && (ts.isPropertyAccessExpression(callee) ? callee.name : undefined);
    if (name === undefined || name.text !== flip.callee) {
      disagreements.push(`${flip.id}: callee ${flip.callee} not found at ${flip.range}`);
      continue;
    }
    const symbol = checker.getSymbolAtLocation(name);
    const decls = symbol?.declarations ?? [];
    const outside = decls.filter((d) => !d.getSourceFile().fileName.startsWith(libDir));
    if (decls.length === 0 || outside.length > 0) {
      disagreements.push(
        `${flip.file}:${flip.range} ${flip.receiver}.${flip.callee}: tsc names ${decls.length === 0 ? 'nothing' : outside.map((d) => d.getSourceFile().fileName).join(', ')}`,
      );
      continue;
    }
    const owner = decls[0].parent && ts.isInterfaceDeclaration(decls[0].parent) ? decls[0].parent.name.text : '?';
    owners[`${owner}#${flip.callee}`] = (owners[`${owner}#${flip.callee}`] ?? 0) + 1;
  }
  const top = Object.entries(owners).toSorted((x, y) => y[1] - x[1]).slice(0, 25);
  console.log(JSON.stringify({
    flips: flips.length,
    problems: problems.length,
    disagreements: disagreements.length,
    edgesAdded: added.length,
    edgesRemoved: removed.length,
    topOwners: Object.fromEntries(top),
    problemList: problems.slice(0, 40),
    disagreementList: disagreements.slice(0, 40),
  }, null, 1));
  if (problems.length > 0 || disagreements.length > 0) process.exitCode = 1;
}

if (mode === 'dump' && first) await dump(first, resolve(second ?? REPO));
else if (mode === 'compare' && first && second) {
  compare(first, second, resolve(rootArg ?? REPO), resolve(tsRootArg ?? rootArg ?? REPO));
}
else {
  console.error('usage: flip-oracle.mjs dump <out.json> [root] | compare <before.json> <after.json> [root] [tsRoot]');
  process.exitCode = 2;
}
