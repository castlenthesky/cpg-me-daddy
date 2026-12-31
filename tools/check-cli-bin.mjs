#!/usr/bin/env node
// The declared bin is EXECUTED (C-CLI I-6): the archived bin was never once run. Builds apps/cli,
// then spawns the built dist/main.js the way an installed `cpg` runs, and asserts what it does.

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const APP = `${ROOT}/apps/cli`;
const pkg = JSON.parse(readFileSync(`${APP}/package.json`, 'utf8'));
const [binName, binPath] = Object.entries(pkg.bin)[0];

const build = spawnSync('bun', ['run', '--silent', 'tsc', '-b', APP], {
  cwd: ROOT,
  encoding: 'utf8',
});
if (build.status !== 0) {
  console.error(`check-cli-bin: build failed\n${build.stdout}${build.stderr}`);
  process.exit(1);
}

// The bin reads CPG_WORKSPACE (the workspace root's fallback before cwd), CPG_HOST/PORT/GRAPH (the
// config's env layer, U2c.1) and CPG_GRAMMAR_DIR (the grammar directory, U6a.3-2): a value in the
// caller's shell would redirect the cases below.
const env = { ...process.env };
for (const name of ['CPG_WORKSPACE', 'CPG_HOST', 'CPG_PORT', 'CPG_GRAPH', 'CPG_GRAMMAR_DIR'])
  delete env[name];
// ty is the Python checker by default (loop 15 decision 696). No program is named, so no case downloads one or
// depends on the machine's, and every index of a Python file below must say so, once.
env.CPG_TY = '/nowhere/ty';
const TY_WARNING = 'ty unavailable: CPG_TY is /nowhere/ty, which is not a file';
const errors = [];
// BMO-191 (controller C2, PV1): the bin judges every Python file with a CPython 3.11-3.15 it finds
// (CPG_PYTHON_3_Y, else python3.Y on PATH, else uv); the cases below expect the files they index to
// be judged. Without one on PATH they would fail obscurely: say why instead.
const onPath = (name) =>
  (env.PATH ?? '').split(':').some((d) => {
    if (d === '') return false;
    try {
      return statSync(join(d, name)).isFile();
    } catch {
      return false;
    }
  });
if (!['3.11', '3.12', '3.13', '3.14', '3.15'].some((r) => onPath(`python${r}`)))
  errors.push(
    'no CPython 3.11 to 3.15 on PATH (python3.11 ... python3.15): the hosts judge every Python file with one, so these tests need one; install one (ubuntu-latest has python3.12)',
  );
function expectRun(args, status, stream, pattern, cwd = ROOT, extraEnv = {}) {
  // A bound, so a case that never exits (a watch that started) is a failure, not a hang.
  const r = spawnSync(process.execPath, [`${APP}/${binPath}`, ...args], {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const text = r[stream];
  if (r.status !== status || !pattern.test(text))
    errors.push(
      `cpg ${args.join(' ')}: expected exit ${status} and ${stream} ${pattern}, got exit ${r.status}: ${JSON.stringify(`${r.stdout}${r.stderr}`)}`,
    );
  return r;
}

const banner = `${binName} ${pkg.version}`.replace(/[.]/g, '\\.');
expectRun(['--version'], 0, 'stdout', new RegExp(`^${banner}\\n$`));
// Controller decision 177a (BMO-155, spike 68 Q3): the installed bin starts Node with a 4 MB
// semi-space, which caps V8's young generation (the index's peak). Its first line says so, and it
// runs as the Linux kernel runs it: the interpreter, the rest of the line as ONE argument, the file.
// A flag node does not know exits 9 ("bad option").
const SHEBANG = '#!/usr/bin/env -S node --max-semi-space-size=4';
const built = readFileSync(`${APP}/${binPath}`, 'utf8');
const firstLine = built.slice(0, built.indexOf('\n'));
if (firstLine !== SHEBANG)
  errors.push(`${binPath}: expected the first line ${SHEBANG}, got ${JSON.stringify(firstLine)}`);
const [interpreter, ...rest] = firstLine.slice(2).split(' ');
const direct = spawnSync(interpreter, [rest.join(' '), `${APP}/${binPath}`, '--version'], {
  env,
  encoding: 'utf8',
  timeout: 60_000,
});
if (direct.status !== 0 || !new RegExp(`^${banner}\\n$`).test(direct.stdout))
  errors.push(
    `${firstLine.slice(2)} ${binPath} --version: expected exit 0 and the banner, got exit ${direct.status}: ${JSON.stringify(`${direct.stdout}${direct.stderr}`)}`,
  );
expectRun(['frobnicate'], 2, 'stderr', /unknown command 'frobnicate'/);
expectRun(['mcp'], 2, 'stderr', /not built yet/);
// main.ts is the composition root: run() calls createEngine once the config has resolved, and the
// engine builds its own sinks from the consumer switches (owner decision 5a, U2c.2).
const ws = mkdtempSync(join(tmpdir(), 'cpg-cli-bin-'));
// Folders for the code-tier cases, outside the workspace the cases index.
const aside = mkdtempSync(join(tmpdir(), 'cpg-cli-bin-grammars-'));
try {
  // .git bounds the config search (U2c.1): a stray cpg.config.yaml above tmpdir is never read.
  mkdirSync(join(ws, '.git'));
  writeFileSync(join(ws, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(ws, 'b.py'), 'b = 2\n');
  expectRun(['index', '--dry-run', ws], 0, 'stdout', /^files seen=2 indexed=2 /m);
  // no root given: main.ts hands run() process.cwd(), the last workspace-root fallback
  expectRun(['index', '--dry-run'], 0, 'stdout', /^files seen=2 indexed=2 /m, ws);
  // cpg index without --dry-run writes the engine-built memory store (U2c.2): the root DIRECTORY
  // and two FILEs, two HAS_ENTRY; then b.py's replace-file (U6a.3-2): its MODULE, module SYMBOL and
  // FILE rows, DEFINES and SOURCE_FILE; and (U6a.2-3) Pass A's MEMBER `b`, its SYMBOL, DECLARES and
  // DEFINES. Sprint 84 (U6b.1a): a.ts's replace-file before it, the same rows for the MEMBER `a`.
  expectRun(['index', ws], 0, 'stdout', /^node writes=13 edge writes=10 dryRun=false$/m);
  // The code tier at runtime (U6a.3-2, controller decision 100; BMO-154 unit 2, decision 180): the
  // built bin parses with the native addon beside its own @cpg/parse (the package anchor), every grammar
  // compiled in. CPG_GRAMMAR_DIR feeds nothing since sprint 82: whatever it says, b.py parses. An
  // addon that will not load is one runtime-unavailable warning naming the file, and exit 0.
  const codeTier = (label, extraEnv, cwd = ROOT) => {
    const r = expectRun(
      ['index', '--dry-run', '--format', 'json', ws],
      0,
      'stdout',
      /^\{.*\}\n$/,
      cwd,
      extraEnv,
    );
    try {
      const body = JSON.parse(r.stdout).body;
      const counts = (path) => body.files.find((f) => f.path === path);
      const [a, b] = [counts('a.ts'), counts('b.py')];
      return {
        nodes: [a?.nodes, b?.nodes],
        edges: [a?.edges, b?.edges],
        warnings: body.warnings,
      };
    } catch (e) {
      errors.push(
        `cpg index (${label}): stdout is not one JSON document (${String(e)}): ${r.stdout}`,
      );
      return { nodes: [], edges: [], warnings: [] };
    }
  };
  // `missing`: the file each code-tier warning must name (round two, review 15: matched with
  // includes, so a temp path's own characters never act as a pattern). Sprint 84 (U6b.1a): a.ts is in
  // the code tier too, so an addon that will not load is one warning per language, a.ts's group first
  // (it fails first in walk order), and no language is left without an extractor.
  const unavailable = [
    'code tier: 1 typescript file at the FILE tier only (runtime-unavailable): a.ts: ',
    'code tier: 1 python file at the FILE tier only (runtime-unavailable): b.py: ',
  ];
  // b.py is Python, so ty is looked for; not when the addon does not load, as nothing was read from b.py.
  const expectCode = (label, got, nodes, edges, missing) => {
    const warned = got.warnings.filter((warning) => !warning.startsWith(TY_WARNING));
    const forTy = got.warnings.length - warned.length;
    const ok =
      got.nodes.length === 2 &&
      got.nodes.every((n) => n === nodes) &&
      got.edges.length === 2 &&
      got.edges.every((n) => n === edges) &&
      forTy === (missing === undefined ? 1 : 0) &&
      (missing === undefined
        ? warned.length === 0
        : warned.length === 2 &&
          warned.every((w, i) => w.startsWith(unavailable[i]) && w.includes(missing)));
    if (!ok)
      errors.push(
        `cpg index (${label}): expected a.ts and b.py nodes=${nodes} edges=${edges} and ${missing === undefined ? "ty's warning alone" : `a warning per language naming ${missing}`}, got ${JSON.stringify(got)}`,
      );
  };
  const requireHere = createRequire(import.meta.url);
  const addon = join(
    dirname(requireHere.resolve('@cpg/parse/package.json')),
    'native',
    'dist',
    requireHere('@cpg/parse').NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '',
  );
  const empty = join(aside, 'no-grammars');
  mkdirSync(empty);
  const home = join(aside, 'cwd');
  mkdirSync(join(home, 'grammars'), { recursive: true });
  mkdirSync(join(home, 'no-grammars'));
  // .git bounds the config search from this cwd too.
  mkdirSync(join(home, '.git'));
  // A preload that makes every cpg_parse addon fail to load in the spawned bin alone, as a missing
  // file would; the addon on disk, which other checks load, is never touched.
  const hide = join(aside, 'hide-addon.cjs');
  writeFileSync(
    hide,
    [
      'const real = process.dlopen;',
      'process.dlopen = function (module, file, ...rest) {',
      "  if (String(file).includes('cpg_parse.')) throw new Error(`Cannot find module '${file}'`);",
      '  return real.call(this, module, file, ...rest);',
      '};',
      '',
    ].join('\n'),
  );
  // U6a.2-3: b.py's code tier is its MODULE and MEMBER `b`; DEFINES, DECLARES, DEFINES, SOURCE_FILE;
  // sprint 84 (U6b.1a): a.ts's the same, for its MEMBER `a`
  expectCode('the package anchor', codeTier('the package anchor', {}), 2, 4);
  for (const [label, value, cwd] of [
    ['CPG_GRAMMAR_DIR empty', '', ROOT],
    ['CPG_GRAMMAR_DIR relative to the cwd', 'grammars', home],
    ['CPG_GRAMMAR_DIR without the grammar', empty, ROOT],
    ['CPG_GRAMMAR_DIR relative, without the grammar', 'no-grammars', home],
  ])
    expectCode(label, codeTier(label, { CPG_GRAMMAR_DIR: value }, cwd), 2, 4);
  const preload = `${env.NODE_OPTIONS ?? ''} --require ${hide}`.trim();
  expectCode(
    'the addon will not load',
    codeTier('the addon will not load', { NODE_OPTIONS: preload }),
    0,
    0,
    addon,
  );
  // Sprint 82 (controller decision 199c): `cpg doctor`'s sixth check is `parser`, the native addon
  // loaded as the code tier loads it (the package anchor), every builtin grammar asked; CPG_GRAMMAR_DIR
  // feeds nothing. At port 1 the store check fails too, so the exit is 3 whatever the parser says.
  const parserCheck = (label, extraEnv) => {
    const r = expectRun(['doctor', '--port', '1'], 3, 'stdout', /^parser /m, ws, extraEnv);
    const lines = r.stdout.split('\n');
    const at = lines.findIndex((l) => l.startsWith('parser '));
    return { label, line: lines[at] ?? '', next: lines[at + 1] ?? '' };
  };
  for (const got of [
    parserCheck('the package anchor', {}),
    parserCheck('CPG_GRAMMAR_DIR without the grammar', { CPG_GRAMMAR_DIR: empty }),
  ])
    if (got.line !== `parser pass ${addon} (python, typescript, tsx, javascript, csharp)`)
      errors.push(
        `cpg doctor (${got.label}): expected the parser to pass naming ${addon}, got ${JSON.stringify(got.line)}`,
      );
  const hidden = parserCheck('the addon will not load', { NODE_OPTIONS: preload });
  if (
    !hidden.line.startsWith('parser fail runtime-unavailable: ') ||
    // one reason for the four languages (the loader's message names the file, its cause may too)
    hidden.line.split('runtime-unavailable: ').length !== 2 ||
    !hidden.line.includes(addon) ||
    hidden.next !==
      '  remedy: reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only'
  )
    errors.push(
      `cpg doctor (the addon will not load): expected one runtime-unavailable naming ${addon}, then the reinstall remedy, got ${JSON.stringify([hidden.line, hidden.next])}`,
    );
  expectRun(['index', ws], 0, 'stderr', /consumers: memory$/m);
  // the falkor consumer is built (U5): with no FalkorDB at the target the bin exits 1 naming the
  // endpoint it dialled. Port 1 has no listener on any machine this runs on, so the gate never
  // reaches a real FalkorDB (6379 is the owner's, 6381 the harness's, 6382 the dev instance's).
  expectRun(
    ['index', '--store', 'falkor', '--port', '1', ws],
    1,
    'stderr',
    /cannot open FalkorDB at 127\.0\.0\.1:1\/cpg/,
  );
  // verify indexes first (owner decision 2A), so the bin passes on a workspace nothing indexed
  // before: exit 0, one cpg.verify.report document whose store checks pass. Headless, so
  // render-reconciliation is unavailable.
  const v = expectRun(['verify', '--format=json', ws], 0, 'stdout', /^\{.*\}\n$/);
  try {
    const doc = JSON.parse(v.stdout);
    const state = (id) => doc.body.checks.find((c) => c.id === id)?.state;
    const passing = ['filesystem-reconciliation', 'id-uniqueness', 'revision-reconciliation'];
    if (
      doc.kind !== 'cpg.verify.report' ||
      doc.body.checks.length !== 6 ||
      passing.some((id) => state(id) !== 'pass') ||
      state('render-reconciliation') !== 'unavailable' ||
      JSON.stringify(doc.body.consumers) !== '["memory"]'
    )
      errors.push(`cpg verify --format=json: unexpected document ${v.stdout}`);
  } catch (e) {
    errors.push(
      `cpg verify --format=json: stdout is not one JSON document (${String(e)}): ${v.stdout}`,
    );
  }
  // cpg schema (U2a.4): --print is CPG_SCHEMA as one cpg.schema document, and --check on this
  // repository gives check:schema's verdict (both decide drift with @cpg/model's checkSchemaDoc).
  const s = expectRun(['schema', '--print'], 0, 'stdout', /^\{.*\}\n$/);
  try {
    const doc = JSON.parse(s.stdout);
    // The model is built by the apps/cli build above (a project reference).
    const { CPG_SCHEMA } = createRequire(import.meta.url)(join(ROOT, 'packages/model'));
    if (doc.kind !== 'cpg.schema' || JSON.stringify(doc.body) !== JSON.stringify(CPG_SCHEMA))
      errors.push(`cpg schema --print: the document is not CPG_SCHEMA: ${s.stdout.slice(0, 200)}`);
  } catch (e) {
    errors.push(`cpg schema --print: stdout is not one JSON document (${String(e)})`);
  }
  // the ladder fixtures, a real multi-directory tree: verify exits 0 through the bin. A copy under a
  // .git-bounded dir, so a stray cpg.config.yaml at the repository root is never read.
  const ladder = join(ws, 'ladder');
  cpSync(join(ROOT, 'fixtures', 'ladder'), ladder, { recursive: true });
  mkdirSync(join(ladder, '.git'));
  expectRun(['verify', ladder], 0, 'stdout', /^verify unavailable$/m);
  expectRun(['schema', '--check'], 0, 'stderr', /up to date/);
  expectRun(['schema', '--check', '--workspace', ws], 1, 'stderr', /cannot read/);
  // cpg config (U2c.1): one cpg.config.resolved document. The workspace has a cpg.config.yaml, so
  // this also proves the built bin loads the engine's yaml and zod at runtime.
  const cws = join(ws, 'configured');
  mkdirSync(join(cws, '.git'), { recursive: true });
  writeFileSync(
    join(cws, 'cpg.config.yaml'),
    'version: 1\nstore: { falkor: { graph: bin-graph } }\n',
  );
  const c = expectRun(['config', '--format=json', cws], 0, 'stdout', /^\{.*\}\n$/);
  try {
    const doc = JSON.parse(c.stdout);
    const graph = doc.body.store.graph;
    // Owner decision 3B (2026-11-29): the built-in perFileMs is 900 ms.
    const perFile = doc.body.resolve.perFileMs;
    if (
      doc.kind !== 'cpg.config.resolved' ||
      doc.body.root.value !== cws ||
      graph.value !== 'bin-graph' ||
      graph.layer !== 'file' ||
      perFile.value !== 900 ||
      perFile.layer !== 'default'
    )
      errors.push(`cpg config --format=json: unexpected document ${c.stdout}`);
  } catch (e) {
    errors.push(`cpg config --format=json: stdout is not one JSON document (${String(e)})`);
  }
  // cpg analyze (U6d.2, controller decision 157): the built bin runs the rules. No finding here is
  // exit 0; an import cycle (a warning) with a long parameter list (info by the owner's default,
  // analyze severity option B) is exit 3 with one SARIF log; a missing root is exit 1.
  // unresolved-import runs under the defaults since U6d.1b part 2 (decision 161f).
  // L5a (U11.6.1 part 1): so do the flow rules, after size (their doc comments). ws holds the ladder
  // copy: its Python functions each have a statement tier (each rung's expected.cpg has a CFG edge out
  // of every Python METHOD, 09's `broken` included) and none has a statement after a jump, a literal
  // condition or only a raise, so no flow finding. Of its six TypeScript METHODs (rung 10's main and
  // helper, 11's Greeter.greet and main, 12's two View), five have a statement tier since L6.2b (their
  // [cfg] sections); misrouted.ts's View does not (JSX in a .ts file parses damaged, so it has no tier):
  // each flow rule counts it as CFG no-tier, the three lines in RULE_IDS order (decision 326g).
  // Loop 13 decision 630: C# has no statement tier yet, so the METHODs of rungs 15 to 17 count too. Five have
  // no body (IShape.Area, Size's constructor, Resized.Invoke, IMoney.Scale, Step.Invoke) and nineteen have one:
  // eight in Money (the getters of Cents and this[], the constructor, two Add, two operators, IMoney.Scale),
  // nine in Counter (once, Stepped, Twice, its $return, Count, Add, add, Inner, Count's Stepped) and two in
  // Main (Top, next): no-body=5, no-tier=1+19.
  // G1a (BMO-215, decision 355d Q6): centrality is on by default at info, so every finding here is
  // one of its rows (exit 0 still), and its tally line, when it has one, comes after the flow rules'.
  // G1b (BMO-216, decision 355f): so is community, after centrality: the count is the two rules' counts
  // together, and community's tally line, when it has one, comes after centrality's.
  // ND-17 (U7): then the dependency rules: no undeclared dependency here (a warning would exit 3), and
  // unused-dependency's info rows count with the graph rules'; their tally lines, when any, come last.
  // BMO-226 (U-b): then duplicate-definition (0 on the ladder workspace: no duplicate and no Python dunder);
  // it leaves out the one lambda without a name of its own, rung 17's $return (loop 13 decision 636).
  // Loop 13 decision 625: then unused-function, at info too: its findings count with the graph rules'.
  // Loop 14 decision 647: then complexity (0: nothing on the ladder is above 15), which counts the METHODs
  // with no number as the flow rules count those with no tier.
  // Loop 14 decision 651: cd-depth is off by default, so it has no count and no tally.
  const quiet = expectRun(
    ['analyze', ws],
    0,
    'stdout',
    /^findings: (\d+) \(import-cycle 0, hub 0, unresolved-import 0, size 0, unreachable-code 0, constant-condition 0, always-raises 0, centrality (\d+), community (\d+), undeclared-dependency 0, unused-dependency (\d+), duplicate-definition 0, unused-function (\d+), complexity 0\)$/m,
  );
  const counts =
    /^findings: (\d+) .* centrality (\d+), community (\d+), undeclared-dependency 0, unused-dependency (\d+), duplicate-definition 0, unused-function (\d+), complexity 0\)$/m.exec(
      quiet.stdout,
    );
  if (
    counts !== null &&
    Number(counts[1]) !==
      Number(counts[2]) + Number(counts[3]) + Number(counts[4]) + Number(counts[5])
  )
    errors.push(
      `cpg analyze: the count is not centrality's, community's, unused-dependency's and unused-function's together: ${counts[0]}`,
    );
  const flowTally =
    /\nskipped unreachable-code: CFG no-body=5 no-tier=20\nskipped constant-condition: CFG no-body=5 no-tier=20\nskipped always-raises: CFG no-body=5 no-tier=20\n(?:skipped centrality: [^\n]*\n)?(?:skipped community: [^\n]*\n)?(?:skipped undeclared-dependency: [^\n]*\n)?(?:skipped unused-dependency: [^\n]*\n)?skipped duplicate-definition: METHOD lambda=1\n(?:skipped unused-function: [^\n]*\n)?skipped complexity: CFG no-body=5 no-tier=20\n$/;
  if (!flowTally.test(quiet.stdout))
    errors.push(`cpg analyze: expected the flow rules' tallies ${flowTally}, got ${quiet.stdout}`);
  const cyc = join(ws, 'cycle');
  mkdirSync(join(cyc, '.git'), { recursive: true });
  writeFileSync(join(cyc, 'a.py'), 'from b import g\n\n\ndef f():\n    return g()\n');
  writeFileSync(
    join(cyc, 'b.py'),
    'from a import f\n\n\ndef g(p1, p2, p3, p4, p5, p6, p7, p8):\n    return f()\n',
  );
  const sarif = expectRun(['analyze', '--format=sarif', cyc], 3, 'stdout', /^\{.*\}\n$/);
  try {
    const log = JSON.parse(sarif.stdout);
    const ids = log.runs[0].results.map((r) => `${r.ruleId}/${r.level}`).join(',');
    // G1a: the 2-cycle a.py <-> b.py and f <-> g rank each node 0.5, so centrality notes all four, in
    // compareFindings order (apps/cli/src/analyze-verb.test.ts CYCLE_ROWS). G1b: community notes the
    // two communities {a.py, b.py} at a.py's module and {f, g} at f (g1b-red-expect.py, bin_cycle).
    const want =
      'centrality/note,community/note,import-cycle/warning,centrality/note,community/note,centrality/note,centrality/note,size/note';
    if (log.version !== '2.1.0' || ids !== want)
      errors.push(`cpg analyze --format=sarif: unexpected log ${sarif.stdout}`);
  } catch (e) {
    errors.push(`cpg analyze --format=sarif: stdout is not one JSON document (${String(e)})`);
  }
  // cpg impact: the built bin answers for a name, and reads real git when given none (f calls g).
  expectRun(
    ['impact', '--workspace', cyc, 'g'],
    0,
    'stdout',
    /\n {4}4 {2}f \(function\) calls g\n/,
  );
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x'],
  ])
    spawnSync('git', args, { cwd: cyc });
  expectRun(['impact', '--workspace', cyc], 0, 'stdout', /^no changes since HEAD\n$/);
  writeFileSync(join(cyc, 'b.py'), 'from a import f\n');
  expectRun(
    ['impact', '--workspace', cyc],
    0,
    'stdout',
    /a\.py:1 imports g\n {4}a\.py:5 calls g in f\n/,
  );
  expectRun(['analyze', join(ws, 'missing')], 1, 'stderr', /missing/);
  // Controller decision 161g: verify on a missing root fails as analyze does, exit 1, no document.
  expectRun(
    ['verify', '--format=json', join(ws, 'missing')],
    1,
    'stderr',
    /^cpg: workspace root is not a directory: .*missing$/m,
  );
  // Controller decision 165a: index (with and without --dry-run) and watch refuse a root that is not
  // a directory the same way, exit 1 with that one stderr line and nothing on stdout, before any
  // engine (watch once exited 1 only through the engine's root-missing event).
  for (const args of [['index'], ['index', '--dry-run'], ['watch']]) {
    for (const root of [join(ws, 'missing'), join(ws, 'a.ts')]) {
      const r = expectRun(
        [...args, root],
        1,
        'stderr',
        /^cpg: workspace root is not a directory: /,
      );
      const want = `cpg: workspace root is not a directory: ${root}\n`;
      if (r.stdout !== '' || r.stderr !== want)
        errors.push(
          `cpg ${[...args, root].join(' ')}: expected stdout '' and stderr ${JSON.stringify(want)}, got ${JSON.stringify(r.stdout)} and ${JSON.stringify(r.stderr)}`,
        );
    }
  }
} finally {
  rmSync(ws, { recursive: true, force: true });
  rmSync(aside, { recursive: true, force: true });
}

if (errors.length) {
  console.error(
    `check-cli-bin: ${errors.length} failure(s)\n${errors.map((e) => `  ${e}`).join('\n')}`,
  );
  process.exit(1);
}
console.log('check-cli-bin: ok');
