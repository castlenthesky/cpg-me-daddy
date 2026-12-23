// The function graph's loner oracle (owner request 2026-12-22). A verification tool, never a gate:
// `bun run check` runs its fixture test (tools/loner-oracle.test.mjs), not this tool over a workspace.
//
// usage: node tools/loner-oracle.mjs <workspace> [--payload <graph.json>] [--list <n>] [--json <out.json>] [--no-python]
//
// It indexes <workspace> with the built engine (memory store; run `bun run build` first), or reads an
// engine inspect payload ({ nodes, edges }) with --payload, and projects the graph the analyze rules rank
// over (`functionGraph`, packages/engine/src/analyze/projection.ts). A LONER is a node of that graph with
// no edge in or out. The question for each loner is whether the code is dead or the graph is blind, and
// the answer comes from the TypeScript COMPILER, never from the graph: every reference the compiler binds
// to the loner's declaration, in every program of the workspace (each tsconfig*.json outside
// node_modules, then one inferred program, allowJs, of the .ts, .tsx, .mts, .cts, .js, .jsx, .mjs and .cjs
// files no tsconfig holds), test files included. What counts as a reference to a declaration:
// - its name bound to it (an import or export specifier is not a use);
// - a shorthand property `{ f }` (the value it reads, not the property);
// - for a constructor, a reference to its class;
// - for a class member, a reference to the member it implements or overrides (an `implements` or
//   `extends` type's property of the same name): a call through the interface or base runs it.
//
// Each loner gets one verdict, the first that holds:
//   not-a-function   a TYPE_DECL of kind interface, type_alias or enum: nothing calls one.
//   inline           a METHOD with `inline: true` (a callback, object member, IIFE, class field
//                    function): it has no name to reference; it is live when the node that DECLARES it
//                    is live (a MODULE always is, a loader runs it).
//   bodiless         a METHOD with no body (an interface, abstract or overload signature): no code runs
//                    there; a call through it runs an implementation.
//   python           a .py or .pyi node: the TypeScript compiler cannot judge it. Unless --no-python,
//                    tools/loner-oracle-python.mjs then asks basedpyright and replaces it with called,
//                    used, test-only, unreferenced, dunder or decorated (that file says how), or
//                    timeout/unmatched when basedpyright gave no answer.
//   unmatched        no declaration at the node's name position in any program.
//   called           a reference that calls or constructs it, in a file that is not a test.
//   used             any other reference in a file that is not a test (passed, stored, read).
//   test-only        references only in test files.
//   unreferenced     no reference anywhere (exported or not: the list says which).
// called, used, inline, dunder and decorated are GRAPH MISSES: live code the graph has no edge for. test-only and
// unreferenced are what a dead-code rule should report.
//
// Output: one line per verdict with its count, then up to --list (default 20) entries of the
// test-only, unreferenced, inline-in-dead, unmatched, called and used verdicts (the last two, the graph
// misses, are what a later unit must reach), each `<file>:<row> <name>`. Exit 0 when it ran, 2 on a
// usage or index error. --json also writes { nodes, edges, loners: [{ id, type, name, file, range,
// name_range, kind, verdict }] }, so a check the compiler cannot make (Python) can read the loners.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const NOT_FUNCTION_KINDS = new Set(['interface', 'type_alias', 'enum']);
const TS_LIKE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'coverage', '.cpg']);
const TEST_FILE =
  /(^|\/)(test|tests|e2e|__tests__|__mocks__|[^/]*-tests)\/|\.(test|spec)\.[cm]?[jt]sx?$|\.test-d\.ts$/;

/** Whether `file` (a workspace path) is a test file by the walker's own test excludes. */
export function isTestFile(file) {
  return TEST_FILE.test(file);
}

/** The loners of a Projection: node indexes with no edge in or out, in node order. */
export function lonersOf(projection) {
  const touched = new Set();
  for (const [i, out] of projection.out.entries()) {
    if (out.length > 0) touched.add(i);
    for (const j of out) touched.add(j);
  }
  return projection.nodes.filter((_, i) => !touched.has(i));
}

/** `<file>|<row0>:<col>` of a node's name position (name_range, else range; rows 1-based there). */
function positionKey(node) {
  const at = node.data?.name_range ?? node.data?.range;
  if (typeof at !== 'string' || typeof node.data?.file !== 'string') return undefined;
  const [row, column] = at.split('-')[0].split(':').map(Number);
  return `${node.data.file}|${row - 1}:${column}`;
}

/** Code-unit order of two paths. */
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Every *.ts-like file and tsconfig*.json under root, outside SKIP_DIRS, as absolute paths. */
function walkFiles(root) {
  const files = [];
  const configs = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) visit(join(dir, entry.name));
      } else if (/^tsconfig.*\.json$/.test(entry.name)) configs.push(join(dir, entry.name));
      else if (TS_LIKE.test(entry.name) && !entry.name.endsWith('.d.ts'))
        files.push(join(dir, entry.name));
    }
  };
  visit(root);
  return { files: files.toSorted(byPath), configs: configs.toSorted(byPath) };
}

/**
 * The workspace's programs, one at a time (each is let go before the next is built: a large workspace's
 * programs do not fit in memory together): each tsconfig's, then an inferred one of the files none holds.
 */
function* programsOf(ts, root) {
  const { files, configs } = walkFiles(root);
  const held = new Set();
  const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} };
  for (const config of configs) {
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, host);
    if (parsed === undefined || parsed.fileNames.length === 0) continue;
    const program = ts.createProgram({
      rootNames: parsed.fileNames,
      options: { ...parsed.options, noEmit: true },
      projectReferences: parsed.projectReferences,
    });
    for (const sf of program.getSourceFiles()) held.add(resolve(sf.fileName));
    yield program;
  }
  const loose = files.filter((f) => !held.has(resolve(f)));
  if (loose.length > 0) {
    yield ts.createProgram({
      rootNames: loose,
      options: {
        allowJs: true,
        checkJs: false,
        noEmit: true,
        jsx: ts.JsxEmit.Preserve,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        target: ts.ScriptTarget.ES2022,
      },
    });
  }
}

/**
 * The compiler's references to each target, by node id: `{ file, call, test }` per distinct place.
 * `targets` maps a position key to the node(s) declared there.
 */
export function referencesOf(ts, root, targets) {
  const refs = new Map();
  const declared = new Set();
  for (const nodes of targets.values()) for (const n of nodes) refs.set(n.id, []);
  const extra = new Map(); // position key of an interface/base member or class name -> node(s)
  const keyAt = (nameNode) => {
    const sf = nameNode.getSourceFile();
    const p = sf.getLineAndCharacterOfPosition(nameNode.getStart(sf));
    return `${relative(root, sf.fileName).split('\\').join('/')}|${p.line}:${p.character}`;
  };
  const addExtra = (key, node) => {
    const list = extra.get(key) ?? [];
    if (!list.includes(node)) list.push(node);
    extra.set(key, list);
  };
  for (const program of programsOf(ts, root)) {
    const checker = program.getTypeChecker();
    const sources = program
      .getSourceFiles()
      .filter((sf) => !sf.isDeclarationFile && !sf.fileName.includes('node_modules'));
    // Pass 1: which targets the compiler declares (a name, or a constructor's keyword, at the node's
    // position); a class member stands for what it implements or overrides, a constructor for its class.
    for (const sf of sources) {
      const visit = (n) => {
        const declName = ts.isConstructorDeclaration(n)
          ? n.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.ConstructorKeyword)
          : n.name;
        if (
          declName !== undefined &&
          (ts.isIdentifier(declName) ||
            ts.isPrivateIdentifier(declName) ||
            declName.kind === ts.SyntaxKind.ConstructorKeyword ||
            ts.isStringLiteral(declName))
        ) {
          for (const node of targets.get(keyAt(declName)) ?? []) declared.add(node.id);
        }
        const isMember =
          ts.isMethodDeclaration(n) ||
          ts.isConstructorDeclaration(n) ||
          ts.isGetAccessorDeclaration(n) ||
          ts.isSetAccessorDeclaration(n) ||
          ts.isPropertyDeclaration(n);
        if (isMember && ts.isClassLike(n.parent)) {
          const nameNode = ts.isConstructorDeclaration(n)
            ? n.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.ConstructorKeyword)
            : n.name;
          const own = nameNode && targets.get(keyAt(nameNode));
          if (own !== undefined) {
            const stands = [];
            if (ts.isConstructorDeclaration(n)) {
              if (n.parent.name) stands.push(n.parent.name);
            } else if (n.name) {
              for (const clause of n.parent.heritageClauses ?? []) {
                for (const t of clause.types) {
                  const type = checker.getTypeAtLocation(t);
                  const prop = type && checker.getPropertyOfType(type, n.name.getText(sf));
                  for (const d of prop?.declarations ?? []) if (d.name) stands.push(d.name);
                }
              }
            }
            for (const s of stands) for (const node of own) addExtra(keyAt(s), node);
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    // Pass 2: every identifier the checker binds to a target, an interface member or a class name.
    for (const sf of sources) {
      const file = relative(root, sf.fileName).split('\\').join('/');
      const test = isTestFile(file);
      const visit = (n) => {
        if (ts.isIdentifier(n)) {
          const parent = n.parent;
          let symbol =
            ts.isShorthandPropertyAssignment(parent) && parent.name === n
              ? checker.getShorthandAssignmentValueSymbol(parent)
              : checker.getSymbolAtLocation(n);
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
            try {
              symbol = checker.getAliasedSymbol(symbol);
            } catch {
              symbol = undefined;
            }
          }
          const specifier =
            ts.isImportSpecifier(parent) ||
            ts.isExportSpecifier(parent) ||
            ts.isImportClause(parent);
          for (const d of symbol?.declarations ?? []) {
            if (!d.name || d.name === n || specifier) continue;
            const key = keyAt(d.name);
            const nodes = [...(targets.get(key) ?? []), ...(extra.get(key) ?? [])];
            if (nodes.length === 0) continue;
            const call =
              ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
                parent.expression === n) ||
              (ts.isPropertyAccessExpression(parent) &&
                parent.name === n &&
                ts.isCallExpression(parent.parent) &&
                parent.parent.expression === parent);
            const place = `${file}|${n.getStart(sf)}`;
            for (const node of nodes) {
              const list = refs.get(node.id);
              if (!list.some((r) => r.place === place)) list.push({ place, file, call, test });
            }
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  }
  return { refs, declared };
}

/** One verdict per loner (the file comment's list), and the nodes the compiler found nothing at. */
export function verdicts(payload, loners, refs, declared) {
  const declaredBy = new Map();
  for (const e of payload.edges) if (e.type === 'DECLARES') declaredBy.set(e.target, e.source);
  const byId = new Map(payload.nodes.map((n) => [n.id, n]));
  const lonerIds = new Set(loners.map((n) => n.id));
  const out = new Map();
  const judge = (node, depth = 0) => {
    if (out.has(node.id)) return out.get(node.id);
    let verdict;
    if (node.type === 'TYPE_DECL' && NOT_FUNCTION_KINDS.has(node.data?.kind))
      verdict = 'not-a-function';
    else if (node.data?.inline === true) {
      const parent = byId.get(declaredBy.get(node.id));
      const live =
        parent === undefined ||
        parent.type === 'MODULE' ||
        !lonerIds.has(parent.id) ||
        depth > 50 ||
        ['called', 'used', 'inline'].includes(judge(parent, depth + 1));
      verdict = live ? 'inline' : 'inline-in-dead';
    } else if (node.data?.bodiless === true) verdict = 'bodiless';
    else if (/\.pyi?$/.test(node.data?.file ?? '')) verdict = 'python';
    else if (!declared.has(node.id)) verdict = 'unmatched';
    else {
      const list = refs.get(node.id) ?? [];
      const product = list.filter((r) => !r.test);
      if (product.some((r) => r.call)) verdict = 'called';
      else if (product.length > 0) verdict = 'used';
      else if (list.length > 0) verdict = 'test-only';
      else verdict = 'unreferenced';
    }
    out.set(node.id, verdict);
    return verdict;
  };
  for (const node of loners) judge(node);
  return out;
}

/** The report's lines (the file comment's Output). */
export function summaryLines(total, loners, judged, list) {
  const order = [
    'called',
    'used',
    'inline',
    'dunder',
    'decorated',
    'not-a-function',
    'bodiless',
    'python',
    'timeout',
    'unmatched',
    'inline-in-dead',
    'test-only',
    'unreferenced',
  ];
  const counts = new Map(order.map((v) => [v, 0]));
  for (const v of judged.values()) counts.set(v, (counts.get(v) ?? 0) + 1);
  const misses = ['called', 'used', 'inline', 'dunder', 'decorated'].reduce(
    (sum, v) => sum + (counts.get(v) ?? 0),
    0,
  );
  const lines = [
    `function graph: ${String(total)} nodes, ${String(loners.length)} with no edge`,
    `graph misses (live code with no edge): ${String(misses)}`,
    ...order.map((v) => `  ${v} ${String(counts.get(v) ?? 0)}`),
  ];
  for (const v of [
    'test-only',
    'unreferenced',
    'inline-in-dead',
    'unmatched',
    'timeout',
    'called',
    'used',
    'dunder',
    'decorated',
  ]) {
    const named = loners.filter((n) => judged.get(n.id) === v);
    if (named.length === 0) continue;
    lines.push(`${v}:`);
    for (const n of named.slice(0, list)) {
      const row = String(n.data?.range ?? '').split(':')[0];
      const exported = n.data?.exported === true ? ' (exported)' : '';
      lines.push(`  ${String(n.data?.file)}:${row} ${n.name ?? n.data?.name ?? n.id}${exported}`);
    }
    if (named.length > list) lines.push(`  ... and ${String(named.length - list)} more`);
  }
  return lines;
}

/** The whole oracle over a payload: the report's lines. */
export function oracle(ts, root, payload, functionGraph, indexGraph, list = 20) {
  const projection = functionGraph(indexGraph(payload));
  const loners = lonersOf(projection);
  const targets = new Map();
  for (const n of loners) {
    if (n.type !== 'METHOD' && n.type !== 'TYPE_DECL') continue;
    const key = positionKey(n);
    if (key === undefined) continue;
    targets.set(key, [...(targets.get(key) ?? []), n]);
  }
  const { refs, declared } = referencesOf(ts, root, targets);
  const judged = verdicts(payload, loners, refs, declared);
  const lines = summaryLines(projection.nodes.length, loners, judged, list);
  const edges = projection.out.reduce((sum, out) => sum + out.length, 0);
  const rows = loners.map((n) => ({
    id: n.id,
    type: n.type,
    name: n.name ?? n.data?.name ?? null,
    file: n.data?.file ?? null,
    range: n.data?.range ?? null,
    name_range: n.data?.name_range ?? null,
    kind: n.data?.kind ?? null,
    verdict: judged.get(n.id),
  }));
  return {
    lines,
    json: { nodes: projection.nodes.length, edges, loners: rows },
    loners,
    judged,
    total: projection.nodes.length,
  };
}

async function indexPayload(root) {
  const engine = require(join(REPO, 'packages/engine/dist/index.js'));
  const file = await engine.discoverConfigFile(root);
  const layers = [{ layer: 'flag', source: '--workspace', values: { root } }];
  if (file !== null) {
    const text = readFileSync(file, 'utf8');
    layers.push(
      engine.configFileLayer(engine.parseConfigFile(text, file), file, { vscodeHost: false }).layer,
    );
  }
  const config = engine.toCpgConfigInput(engine.resolveConfig(layers));
  const built = engine.createEngine(
    {
      version: '0.0.0',
      consumers: { inspect: false, vscode: false, store: 'memory' },
      tiers: config.tiers,
    },
    {},
  );
  const target = { host: config.store.host, port: config.store.port, graph: config.store.graph };
  const write = await built.connect(target, { readOnly: false });
  try {
    await built.index(
      { config, session: write, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
  } finally {
    await write.close();
  }
  const read = await built.connect(target, { readOnly: true });
  try {
    return await built.inspect(read, config);
  } finally {
    await read.close();
  }
}

async function main(args) {
  const usage =
    'usage: node tools/loner-oracle.mjs <workspace> [--payload <graph.json>] [--list <n>] [--json <out.json>] [--no-python]\n';
  const flag = (name) => {
    const at = args.indexOf(name);
    if (at === -1) return undefined;
    const value = args[at + 1];
    args.splice(at, 2);
    return value;
  };
  const payloadPath = flag('--payload');
  const jsonPath = flag('--json');
  const noPythonAt = args.indexOf('--no-python');
  const noPython = noPythonAt !== -1;
  if (noPython) args.splice(noPythonAt, 1);
  const listText = flag('--list');
  const list = listText === undefined ? 20 : Number(listText);
  if (args.length !== 1 || !Number.isInteger(list) || list < 0) {
    process.stderr.write(usage);
    return 2;
  }
  const root = resolve(args[0]);
  let payload;
  try {
    payload =
      payloadPath === undefined
        ? await indexPayload(root)
        : JSON.parse(readFileSync(payloadPath, 'utf8'));
  } catch (e) {
    process.stderr.write(`loner-oracle: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const ts = require(require.resolve('typescript', { paths: [root, REPO] }));
  const { functionGraph } = require(join(REPO, 'packages/engine/dist/analyze/projection.js'));
  const { indexGraph } = require(join(REPO, 'packages/engine/dist/analyze/graph.js'));
  const result = oracle(ts, root, payload, functionGraph, indexGraph, list);
  let { lines, json } = result;
  const python = result.loners.filter((n) => result.judged.get(n.id) === 'python');
  if (python.length > 0 && !noPython) {
    const { pythonVerdicts } = await import('./loner-oracle-python.mjs');
    const judged = await pythonVerdicts(REPO, root, python, (done, total) => {
      if (done % 200 === 0)
        process.stderr.write(`basedpyright: ${String(done)} of ${String(total)}\n`);
    });
    for (const [id, verdict] of judged) result.judged.set(id, verdict);
    lines = summaryLines(result.total, result.loners, result.judged, list);
    json = {
      ...json,
      loners: json.loners.map((r) => ({ ...r, verdict: result.judged.get(r.id) })),
    };
  }
  if (jsonPath !== undefined) writeFileSync(jsonPath, `${JSON.stringify(json)}\n`);
  for (const line of lines) process.stdout.write(`${line}\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
