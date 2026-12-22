// tools/check-sparsity.mjs (C-EXTRACT I15, Q6; U6a.3 "CI asserts structural nodes/LOC <= 1.5 over the
// fixture corpus"). Two cases run the built bin over the ladder and one (K1, BMO-179) over J1's
// js-layered fixture; the rest hand the tool a written cpg.index.report (--report), since the
// MODULE-only code tier can never put a file over the bar.
// Expected LOC is computed here with the rule the tool states, from the corpus bytes.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'tools', 'check-sparsity.mjs');
const LADDER = join(REPO, 'fixtures', 'ladder');
const JS_LAYERED = join(REPO, 'fixtures', 'resolver', 'js-layered');
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Round two (review 19): no CPG_GRAMMAR_DIR from the caller's shell, which moved the grammar until
// BMO-154 unit 2 compiled the grammars into the native addon.
const { CPG_GRAMMAR_DIR: _ambient, ...BASE_ENV } = process.env;
const run = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    env: { ...BASE_ENV, ...env },
    encoding: 'utf8',
  });
const loc = (text) => (text.length === 0 ? 0 : text.split('\n').length);
/**
 * Sprint 84 (U6b.1a): TypeScript and TSX files are adapter files too (C-PARSE I5's extensions).
 * K1 (BMO-179): and JavaScript's .js, .mjs, .cjs and .jsx, which extract since J1 (BMO-170 part 1).
 */
const ADAPTER_FILE = /\.(?:py|ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const adapterFiles = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && ADAPTER_FILE.test(d.name))
    .map((d) => join(d.parentPath, d.name));

/**
 * U6a.2-3, U6a.2-4a and BMO-134: the code tier's nodes in the ladder, from its hand-written answer: the
 * [structural] node lines of python files whose label Pass A or Pass B (calls and imports) emits.
 * Sprint 84 (U6b.1a, controller decision 201(a)): and of TypeScript and TSX files, declarations only.
 * Sprint 85 (U6b.1b, decision 203): and their IMPORT lines (their CALL lines are sprint 87's).
 * Sprint 88a (U6b.2a part 1, decision 224): and their CALL lines.
 * L2c (BMO-159, decisions 231 and 240): and the [cfg] node lines of python files, the statement tier
 * each walked METHOD now carries (the report's per-file nodes count them).
 * K1 (BMO-179): and of JavaScript files, read from one golden by goldenNodes (js-layered's).
 */
const EMITTED = new Set([
  'MODULE',
  'TYPE_DECL',
  'METHOD',
  'PARAM',
  'MEMBER',
  'UNKNOWN',
  'CALL',
  'IMPORT',
]);
const TIER = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN']);
function goldenNodes(expected) {
  let count = 0;
  let section = '';
  for (const raw of readFileSync(expected, 'utf8').split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) section = header[1];
    const [label = '', id = ''] = line.split(/\s+/);
    const counted =
      (section === 'structural' && EMITTED.has(label)) || (section === 'cfg' && TIER.has(label));
    if (header || !counted) continue;
    if (/\.(?:py|ts|tsx|mts|cts|js|mjs|cjs|jsx):/.test(id)) count += 1;
  }
  return count;
}
const codeNodes = (ladder) =>
  readdirSync(ladder)
    .filter((name) => /^\d\d-/.test(name))
    .reduce((sum, rung) => sum + goldenNodes(join(ladder, rung, 'expected.cpg')), 0);

/** A corpus on disk, and a cpg.index.report for it whose files carry `nodes`. */
function corpus(files, nodes) {
  const root = mkdtempSync(join(tmpdir(), 'cpg-sparsity-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const report = join(root, 'report.json');
  const body = {
    files: Object.entries(nodes).map(([path, n]) => ({
      path,
      revision_id: 'r',
      nodes: n,
      edges: 0,
    })),
  };
  writeFileSync(report, JSON.stringify({ v: 1, kind: 'cpg.index.report', body }));
  return { root, report };
}
const lines = (text) => text.split('\n').filter((line) => line !== '');

describe('check-sparsity on the ladder through the built bin', () => {
  it(
    'passes: one summary line of the code tier over every adapter file',
    { timeout: 120_000 },
    () => {
      const files = adapterFiles(LADDER);
      const total = files.reduce((sum, f) => sum + loc(readFileSync(f, 'utf8')), 0);
      const nodes = codeNodes(LADDER);
      const r = run([]);
      // L2c: two tiny files go over the per-file bar with their tier and only warn (the 1.5 bar and its
      // warning are the owner's, decision 240): 03-params/ws/main.py 6 nodes / 3 LOC (MODULE, METHOD,
      // 2 PARAMs, METHOD_RETURN, a pass) and 07-package/ws/shapes/square.py 5 / 3 (MODULE, METHOD,
      // PARAM, METHOD_RETURN, RETURN).
      expect([r.status, lines(r.stderr)]).toEqual([
        0,
        [
          'check-sparsity: warning: 03-params/ws/main.py 2.000 n/LOC',
          'check-sparsity: warning: 07-package/ws/shapes/square.py 1.667 n/LOC',
        ],
      ]);
      expect(lines(r.stdout)).toEqual([
        `check-sparsity: ${nodes} nodes / ${total} LOC = ${(nodes / total).toFixed(3)} n/LOC over ${files.length} files (bar 1.5)`,
      ]);
      // 33 Pass A lines, the 6 CALL lines of rungs 04 (2), 06 (1), 07 (1) and 08 (2), the IMPORT
      // lines of rungs 06 and 07 (BMO-134), and rung 13's 2 MODULE, 3 TYPE_DECL and 1 IMPORT. Sprint
      // 84: and 5 TS files' 12 declarations: rung 10's 2 MODULEs and 2 METHODs, rung 11's MODULE,
      // TYPE_DECL and 2 METHODs, rung 12's 2 MODULEs and 2 METHODs. Sprint 85: and rung 10's IMPORT.
      // Sprint 88a (decision 224): and the TS CALL lines, rung 10's one and rung 11's two. L2c: rung
      // 14's file (MODULE, 3 METHODs, 3 PARAMs, 6 CALLs) and the [cfg] nodes of rungs 02-09 and 14
      // (2 + 2 + 5 + 2 + 4 + 4 + 5 + 2 + 41): 63 + 13 + 67, over 137 LOC = 1.044, under the bar.
      // Decision 288: rung 06's load() adds its METHOD, IMPORT and CALL and its [cfg] METHOD_RETURN and RETURN.
      // L6.2b (decision 326d): and the TS [cfg] nodes: rung 10's 3 (main's METHOD_RETURN and STATEMENT,
      // helper's METHOD_RETURN), rung 11's 4 (Greeter.greet's METHOD_RETURN; main's and its two
      // STATEMENTs), rung 12's 2 (view.tsx's METHOD_RETURN and RETURN; misrouted.ts has no tier).
      expect([files.length, nodes]).toEqual([20, 157]);
    },
  );

  // BMO-154 unit 2: the bin parses with the native addon, so a preload that makes it fail to load, in
  // the spawned processes alone, is what keeps the code tier from running; the addon on disk, which
  // other tests load meanwhile, is never touched.
  it(
    'fails when the code tier never ran (the native addon will not load)',
    { timeout: 120_000 },
    () => {
      const aside = mkdtempSync(join(tmpdir(), 'cpg-sparsity-no-addon-'));
      roots.push(aside);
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
      const options = `${BASE_ENV.NODE_OPTIONS ?? ''} --require ${hide}`.trim();
      const r = run([], { NODE_OPTIONS: options });
      expect(r.status).toBe(1);
      const named = adapterFiles(LADDER).map(
        (f) => `check-sparsity: ${LADDER}/${relative(LADDER, f)}: no code-tier nodes`,
      );
      // round two (review 17): in the report's file order, which is path order (C-CLI IndexReport)
      expect(lines(r.stderr)).toEqual(named.toSorted());
    },
  );
});

// K1 (BMO-179, controller decision 344d): J1's hand-written js-layered corpus is the JavaScript the gate
// reads. Its golden is the files' whole code tier (packages/extract's ladder test checks precision and
// recall), so the nodes the report gives each file are its [structural] node lines and, since loop 13
// decision 589, its [cfg] ones: the statement tier.
describe('check-sparsity on the js-layered fixture through the built bin', () => {
  it(
    'passes: one summary line over its seven JavaScript files; two tiny ones over the bar only warn',
    { timeout: 120_000 },
    () => {
      const ws = join(JS_LAYERED, 'ws');
      const files = adapterFiles(ws);
      const total = files.reduce((sum, f) => sum + loc(readFileSync(f, 'utf8')), 0);
      const nodes = goldenNodes(join(JS_LAYERED, 'expected.cpg'));
      const r = run([ws]);
      expect([r.status, lines(r.stderr)]).toEqual([
        0,
        [
          'check-sparsity: warning: src/main.mjs 1.533 n/LOC',
          'check-sparsity: warning: src/view.jsx 1.800 n/LOC',
        ],
      ]);
      expect(lines(r.stdout)).toEqual([
        `check-sparsity: ${nodes} nodes / ${total} LOC = ${(nodes / total).toFixed(3)} n/LOC over ${files.length} files (bar 1.5)`,
      ]);
      // Counted by hand from the golden, nodes / LOC: db.js 13 / 25, item_service.cjs 23 / 27,
      // polyfill.cjs 1 / 2, routes.mjs 23 / 29, main.mjs 16 / 15, view.jsx 10 / 10, broken.js 8 / 7 (its
      // syntax error is one UNKNOWN), 94 / 115 = 0.817.
      // Decision 444 (sprint 11D) added item_service.cjs's METHOD ItemService.list.map() and its PARAM,
      // and view.jsx's METHODs Item.onClick and List.map() and its PARAM (was 21, 7: 89 / 115 = 0.774).
      // Loop 13 decision 589 (sprint 13N) added the [cfg] nodes, as L2c did for Python: db.js 9 (22 / 25),
      // item_service.cjs 12 (35 / 27), routes.mjs 9 (32 / 29), main.mjs 7 (23 / 15 = 1.533), view.jsx 8
      // (18 / 10 = 1.8), broken.js 2 (10 / 7 = 1.429): 141 / 115 = 1.226. Two tiny files go over the
      // per-file bar and only warn, as two of the ladder's do (decision 240).
      // package.json and src/defaults.json are no adapter files.
      expect([files.length, nodes, total]).toEqual([7, 141, 115]);
    },
  );
});

describe('check-sparsity on a written report (--report)', () => {
  it('over the bar: exit 1 naming the corpus density, and a warning for the dense file only', () => {
    // a.py: 4 nodes / 2 LOC; b.py: 1 node / 0 LOC; corpus 5 / 2 = 2.5
    const c = corpus({ 'a.py': 'a\n', 'pkg/b.py': '' }, { 'a.py': 4, 'pkg/b.py': 1 });
    const r = run([c.root, '--report', c.report]);
    expect([r.status, r.stdout]).toEqual([1, '']);
    expect(lines(r.stderr)).toEqual([
      'check-sparsity: warning: a.py 2.000 n/LOC',
      `check-sparsity: ${c.root}: structural density 2.500 n/LOC is over the bar 1.5`,
    ]);
  });

  it('at the bar passes, with no warning; nodes over 0 LOC is over it', () => {
    // a.py 6 / 4 and b.py 3 / 2: each file and the corpus (9 / 6) exactly at 1.5
    const at = corpus({ 'a.py': 'a\nb\nc\n', 'b.py': 'x\ny' }, { 'a.py': 6, 'b.py': 3 });
    const atBar = run([at.root, '--report', at.report]);
    const empty = corpus({ 'a.py': '', 'b.py': '' }, { 'a.py': 1, 'b.py': 1 });
    const zero = run([empty.root, '--report', empty.report]);
    expect([atBar.status, lines(atBar.stdout), lines(atBar.stderr)]).toEqual([
      0,
      ['check-sparsity: 9 nodes / 6 LOC = 1.500 n/LOC over 2 files (bar 1.5)'],
      [],
    ]);
    expect([zero.status, lines(zero.stderr)]).toEqual([
      1,
      [`check-sparsity: ${empty.root}: structural density Infinity n/LOC is over the bar 1.5`],
    ]);
  });

  // Sprint 84 (U6b.1a): web.js stood for the file with no adapter (was web.ts). K1 (BMO-179): a .js
  // file is an adapter file now, so web.json stands for it, a name that holds `.js` but does not end
  // with an adapter extension. Round two (K1 review W): and views/page.ejs, a name that ends with `js`
  // but not with `.js`, so a JavaScript entry without its dot counts it.
  it('a dense file only warns, and files without an adapter are ignored', () => {
    const long = 'x = 1\n'.repeat(39);
    const c = corpus(
      {
        'gen.py': 'a\nb\nc\n',
        'lib/big.py': long,
        'web.json': 't',
        'views/page.ejs': 'p',
        'notes.txt': 'n',
      },
      { 'gen.py': 8, 'lib/big.py': 2, 'web.json': 900, 'views/page.ejs': 700 },
    );
    const r = run([c.root, '--report', c.report]);
    // gen.py 8 / 4 = 2.000 warns; corpus (8 + 2) / (4 + 40) = 0.227; web.json and page.ejs are not
    // counted
    expect([r.status, lines(r.stdout), lines(r.stderr)]).toEqual([
      0,
      ['check-sparsity: 10 nodes / 44 LOC = 0.227 n/LOC over 2 files (bar 1.5)'],
      ['check-sparsity: warning: gen.py 2.000 n/LOC'],
    ]);
  });

  it('vacuity: an adapter file with no nodes fails, and so does a corpus with no adapter file', () => {
    const half = corpus({ 'a.py': 'a', 'b/c.py': 'c' }, { 'a.py': 0, 'b/c.py': 1 });
    // Sprint 84: x.js was the file with no adapter (was x.ts). K1 (BMO-179): x.json is, now that a .js
    // file is an adapter file.
    const none = corpus({ 'x.json': 'x' }, { 'x.json': 3 });
    const h = run([half.root, '--report', half.report]);
    const n = run([none.root, '--report', none.report]);
    expect([h.status, lines(h.stderr)]).toEqual([
      1,
      [`check-sparsity: ${half.root}/a.py: no code-tier nodes`],
    ]);
    expect([n.status, lines(n.stderr)]).toEqual([
      1,
      [`check-sparsity: ${none.root}: no adapter files`],
    ]);
  });

  // Sprint 84 (U6b.1a, C-EXTRACT I15): a TypeScript or TSX file is an adapter file, whichever of C-PARSE
  // I5's extensions it has.
  it('counts .ts, .tsx, .mts and .cts files', () => {
    const c = corpus(
      { 'a.ts': 'a\n', 'b.tsx': 'b\nc\n', 'c.mts': 'c', 'd.cts': 'd' },
      { 'a.ts': 1, 'b.tsx': 2, 'c.mts': 1, 'd.cts': 1 },
    );
    const r = run([c.root, '--report', c.report]);
    // LOC 2, 3, 1, 1: no file over the bar; the corpus is 5 / 7
    expect([r.status, lines(r.stdout), lines(r.stderr)]).toEqual([
      0,
      ['check-sparsity: 5 nodes / 7 LOC = 0.714 n/LOC over 4 files (bar 1.5)'],
      [],
    ]);
  });

  // K1 (BMO-179, C-EXTRACT I15): a JavaScript file is an adapter file, whichever of the javascript
  // grammar's four extensions it has (J1, BMO-170 part 1).
  it('counts .js, .mjs, .cjs and .jsx files', () => {
    const c = corpus(
      { 'a.js': 'a\n', 'b.mjs': 'b\nc\n', 'c.cjs': 'c', 'd.jsx': 'd\ne\nf' },
      { 'a.js': 1, 'b.mjs': 2, 'c.cjs': 1, 'd.jsx': 4 },
    );
    const r = run([c.root, '--report', c.report]);
    // LOC 2, 3, 1, 3: no file over the bar (d.jsx 4 / 3 = 1.333); the corpus is 8 / 9
    expect([r.status, lines(r.stdout), lines(r.stderr)]).toEqual([
      0,
      ['check-sparsity: 8 nodes / 9 LOC = 0.889 n/LOC over 4 files (bar 1.5)'],
      [],
    ]);
  });

  // K1 (BMO-179): the gate's other two rules hold for a JavaScript file as for a Python one.
  it('a dense JavaScript file warns and one with no nodes fails', () => {
    const c = corpus(
      { 'gen.cjs': 'a\nb\n', 'lib/view.jsx': 'v', 'main.mjs': 'm\n' },
      { 'gen.cjs': 6, 'lib/view.jsx': 0, 'main.mjs': 1 },
    );
    const r = run([c.root, '--report', c.report]);
    // gen.cjs 6 / 3 = 2.000 warns; view.jsx has no nodes; the corpus is 7 / 6, under the bar
    expect([r.status, r.stdout, lines(r.stderr)]).toEqual([
      1,
      '',
      [
        'check-sparsity: warning: gen.cjs 2.000 n/LOC',
        `check-sparsity: ${c.root}/lib/view.jsx: no code-tier nodes`,
      ],
    ]);
  });

  // Round two (review 17): every kind of line at once, in the stated order, the report unsorted
  it('stderr order: warnings in report order, then each empty file in report order, then the density', () => {
    const c = corpus(
      { 'z.py': 'z\n', 'm.py': 'm', 'a.py': 'a\n', 'k.py': 'k' },
      { 'z.py': 4, 'm.py': 0, 'a.py': 6, 'k.py': 0 },
    );
    const r = run([c.root, '--report', c.report]);
    // z.py 4 / 2 and a.py 6 / 2 warn; the corpus is 10 / 6
    expect([r.status, r.stdout, lines(r.stderr)]).toEqual([
      1,
      '',
      [
        'check-sparsity: warning: z.py 2.000 n/LOC',
        'check-sparsity: warning: a.py 3.000 n/LOC',
        `check-sparsity: ${c.root}/m.py: no code-tier nodes`,
        `check-sparsity: ${c.root}/k.py: no code-tier nodes`,
        `check-sparsity: ${c.root}: structural density 1.667 n/LOC is over the bar 1.5`,
      ],
    ]);
  });

  // Round two (review 18): a file that is not JSON at all is the same failure, not a stack trace
  it('a report that is not JSON fails as no cpg.index.report document', () => {
    const c = corpus({ 'a.py': 'a' }, { 'a.py': 1 });
    writeFileSync(c.report, '{');
    const r = run([c.root, '--report', c.report]);
    expect([r.status, lines(r.stderr)]).toEqual([
      1,
      ['check-sparsity: no cpg.index.report document'],
    ]);
  });

  it('a document that is not a cpg.index.report fails', () => {
    const c = corpus({ 'a.py': 'a' }, { 'a.py': 1 });
    writeFileSync(
      c.report,
      JSON.stringify({ v: 1, kind: 'cpg.verify.report', body: { files: [] } }),
    );
    const r = run([c.root, '--report', c.report]);
    expect([r.status, lines(r.stderr)]).toEqual([
      1,
      ['check-sparsity: no cpg.index.report document'],
    ]);
  });
});

// Round two (review 16): the bin's own failure is reported with its exit code and its stderr.
describe('check-sparsity when cpg index fails', () => {
  it('names the exit code and passes the bin stderr on', { timeout: 120_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'cpg-sparsity-badconfig-'));
    roots.push(root);
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'cpg.config.yaml'), 'version: 99\n');
    writeFileSync(join(root, 'a.py'), 'a = 1\n');
    const r = run([root]);
    expect(r.status).toBe(1);
    expect(r.stderr.startsWith('check-sparsity: cpg index failed (exit 2): ')).toBe(true);
    expect(r.stderr).toContain(join(root, 'cpg.config.yaml'));
  });
});
