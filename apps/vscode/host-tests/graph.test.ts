// The U2 gate's assertions inside VS Code (U3.1.2, BMO-56; the retirement battery's Q21). Run by
// @vscode/test-cli (`bun run test:vscode-host`) on a copy of ladder rung 07; the only things read of the
// extension are what `cpg.verify` resolves with (controller decision 40), what the editor shows, and (P109)
// the CPG log it writes. Expected values: 08-verification.md §3, C-EXT, controller decisions 35, 38, 42, 70,
// 72, 75 and 202, and the rung.
//
// A `pass` of render-reconciliation here proves that the bundle loaded in a real webview and that its page
// reported the graph. It does NOT prove that a picture was drawn: the report counts the page's own buffers,
// and a page with no WebGL at all reports the same (stop-list 124). So the suite says whether there is
// WebGL2, and no test here claims a drawing.

import { strict as assert } from 'node:assert';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createEngine } from '@cpg/engine';
import { parseWebviewMessage } from '@cpg/inspector';
import {
  isWorkspacePath,
  type GraphPayload,
  type VerificationReport,
  type WorkspacePath,
} from '@cpg/model';
import * as vscode from 'vscode';
import type { createSourceOpener } from '../src/adapters/source-opener';
import type { PanelGraphHost } from '../src/graph-host';
import { webglRenderer } from './webgl';

// fixtures/ladder/07-package/expected.cpg, [filesystem]: three FILEs, and two DIRECTORYs besides.
const FILES = 3;
// U6a.3-3 (decision 110 reversed): the watch runs the code tier. U6a.2-3: each python file brings the
// rung's Pass A lines ([structural] MODULE, METHOD, PARAM) and one SYMBOL per DEFINES target ([symbols]):
// main.py 2 + 2, shapes/__init__.py 1 + 1, shapes/square.py 3 + 2. U6a.2-4a: main.py's CALL main:0 too
// (`area(2)`, imported, so no CALLS and no SYMBOL, I11). BMO-134: main.py's IMPORT $root:0 (no SYMBOL:
// its IMPORTS edge is the resolver's). L2c (BMO-159): each walked METHOD's statement tier ([cfg]): main.py
// main's METHOD_RETURN and its expression STATEMENT, square.py area's METHOD_RETURN and RETURN.
const CODE_NODES = 8 + 2 + 7;
const NODES = 5 + CODE_NODES;
const STALE = 'shapes/square.py';
/** A file the tests add: one more FILE node in a directory that is already there. */
const ADDED = 'shapes/live.py';
/**
 * What ADDED brings to the graph (`side = 4`): its FILE, its MODULE and its module SYMBOL, and (U6a.2-3) the
 * MEMBER `side` and its SYMBOL. Deleted, it takes all five with it: nothing else reaches either SYMBOL, so its
 * delete-file sweeps them (BMO-147, superseding decision 104).
 */
const ADDED_NODES = 5;
/**
 * A python file only the code-tier suite writes. Since BMO-147 a deleted file's SYMBOLs leave the graph with
 * it, so a name another test used would bring 5 nodes too; the file is still its own (stop-list 193).
 */
const SAVED = 'shapes/saved.py';
/** One line and its newline: by the ladder (rung 07's two-line file is `1:0-3:0`) its MODULE spans `1:0-2:0`. */
const SAVED_TEXT = 'side = 4\n';
/** Where `bun run compile` copies the python grammar, in the extension's install (controller decision 112). */
const GRAMMARS = join('apps', 'vscode', 'dist', 'grammars');
const REPORT_MS = 20_000;
/** How long the watch may take to bring a change on disk into the graph (decision 75). */
const FOLLOW_MS = 10_000;
/**
 * P109 (controller decision 202a): how long the CPG panel is left shown before its log is read. A view that
 * started a watch on its resolve logged `watch 1: starting` at once, and its index within a second.
 */
const QUIET_MS = 2000;
/** What the graph view logs when VS Code resolves it with no graph open (GraphSession.viewResolved). */
const IDLE = 'the graph view is idle until CPG: Open Graph';
/** A CPG log line that says a watch or an index began. */
const ENGINE = /watch \d+: starting|indexed \d+ files/;
const VERIFY_STATES = {
  'filesystem-reconciliation': 'pass',
  'identity-invariants': 'pass', // U6d.2b (decision 162e): on the panel's payload
  'id-uniqueness': 'pass',
  'render-reconciliation': 'pass',
  'revision-reconciliation': 'pass',
  'resolution-health': 'unavailable', // the host holds no ResolveRecord
};

const extension = vscode.extensions.all.find(
  ({ packageJSON }) => packageJSON.name === 'cpg-me-daddy',
);
const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
const uri = (path: string) => vscode.Uri.file(join(root, path));
function workspacePath(text: string): WorkspacePath {
  assert.ok(isWorkspacePath(text));
  return text;
}
const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const openGraph = () => vscode.commands.executeCommand('cpg.openGraph');
async function verify(): Promise<VerificationReport> {
  const report = await vscode.commands.executeCommand<VerificationReport | undefined>('cpg.verify');
  assert.ok(report, 'cpg.verify resolved with no report');
  return report;
}
const statesOf = ({ checks }: VerificationReport) =>
  Object.fromEntries(checks.map(({ id, state }) => [id, state]));
const check = ({ checks }: VerificationReport, id: string) => {
  const found = checks.find((candidate) => candidate.id === id);
  assert.ok(found, `no ${id}`);
  return found;
};
/**
 * The verdict once the page has reported on the graph held, or the last one when it does not in time.
 * Round two (R5): under a live watch a new graph seq keeps the page's last report, which is `stale`
 * until the page draws it (sprint 26: a delta, not a catch-up graph).
 */
async function reported(): Promise<VerificationReport> {
  const deadline = Date.now() + REPORT_MS;
  for (;;) {
    const report = await verify();
    const { state } = check(report, 'render-reconciliation');
    if ((state !== 'unavailable' && state !== 'stale') || Date.now() > deadline) return report;
    await delay(100);
  }
}
/** The first verdict that `done` accepts, polling cpg.verify, or the last one when none does in time. */
async function verdict(
  done: (report: VerificationReport) => boolean,
  ms = FOLLOW_MS,
): Promise<VerificationReport> {
  const deadline = Date.now() + ms;
  for (;;) {
    const report = await verify();
    if (done(report) || Date.now() > deadline) return report;
    await delay(200);
  }
}
/**
 * Round two (review 3): a verdict once the graph has stopped moving, the same epoch and seq a second apart,
 * or the last one after FOLLOW_MS. A batch's deltas land one by one, so a count read between two of them is
 * not the graph's.
 */
async function quiet(): Promise<VerificationReport> {
  const deadline = Date.now() + FOLLOW_MS;
  let last = await verify();
  for (;;) {
    await delay(1000);
    const next = await verify();
    if ((next.seq === last.seq && next.epoch === last.epoch) || Date.now() > deadline) return next;
    last = next;
  }
}
/**
 * The graph's FILE nodes through filesystem-reconciliation (the U3.1.2 seam, decision 40): `observed`
 * counts them, and `pass` says they are the files on disk, directory by directory.
 */
const fileCount = (report: VerificationReport) => {
  const { state, observed, expected } = check(report, 'filesystem-reconciliation');
  return `${state} ${String(observed)}/${String(expected)}`;
};
/**
 * ND-15: editor tabs holding the graph. The graph is the cpg.graph view in the CPG panel, so there are never
 * any; VS Code has no API that lists views, and the verify reports here are what show the view's page is up.
 */
const graphTabs = () =>
  vscode.window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .filter(
      ({ input }) =>
        input instanceof vscode.TabInputWebview && input.viewType.endsWith('cpg.graph'),
    );
/**
 * P109: the CPG log channel's lines, read from the file VS Code writes a LogOutputChannel to,
 * `<logs>/<session>/<window>/exthost/<extension id>/CPG.log`, under the profile tools/vscode-host.mjs makes
 * (`u`, beside the workspace `w`).
 */
async function cpgLog(): Promise<string[]> {
  const logs = join(dirname(root), 'u', 'logs');
  const file = (await readdir(logs, { recursive: true })).find((name) =>
    name.endsWith(join(extension?.id ?? '(none)', 'CPG.log')),
  );
  assert.ok(file, `no CPG.log under ${logs}`);
  const text = await readFile(join(logs, file), 'utf8');
  return text.split('\n').filter((line) => line !== '');
}
/** Waits until a line of the CPG log has `text`; fails after `ms`. */
async function logged(text: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const lines = await cpgLog().catch((): string[] => []);
    if (lines.some((line) => line.includes(text))) return;
    assert.ok(Date.now() < deadline, `the CPG log never said: ${text}`);
    await delay(50);
  }
}
/**
 * Our diagnostics, as `<file> <check id>`: a message starts with its check's id. Centrality's rows are
 * left out (G1a, BMO-215: on by default, it ranks every module and function of the fixture), and so are
 * community's (G1b, BMO-216: on by default, it lists the fixture's communities), as
 * tools/extension.test.mjs leaves them out: these suites follow verify's checks. So are the dependency
 * rules' (ND-17, U7), which read the fixture's manifests.
 */
const cpgDiagnostics = () =>
  vscode.languages
    .getDiagnostics()
    .flatMap(([at, found]) =>
      found
        .filter(
          ({ source, code }) =>
            source === 'cpg' &&
            code !== 'centrality' &&
            code !== 'community' &&
            code !== 'undeclared-dependency' &&
            code !== 'unused-dependency' &&
            code !== 'duplicate-definition' &&
            code !== 'unused-function' &&
            code !== 'complexity' &&
            code !== 'cd-depth',
        )
        .map(
          ({ message }) =>
            `${vscode.workspace.asRelativePath(at, false)} ${message.split(':')[0] ?? ''}`,
        ),
    );

/**
 * U6d.2b: cpg's diagnostics of the two rules the analysis suite plants, as `<file> <code> <severity>
 * <range> <message>` (rows and columns from 0, as VS Code counts them), sorted.
 */
const analysisRows = () =>
  vscode.languages
    .getDiagnostics()
    .flatMap(([at, found]) =>
      found.flatMap(({ source, code, severity, range, message }) => {
        if (source !== 'cpg' || (code !== 'import-cycle' && code !== 'size')) return [];
        const { start, end } = range;
        const where = `${String(start.line)}:${String(start.character)}-${String(end.line)}:${String(end.character)}`;
        const file = vscode.workspace.asRelativePath(at, false);
        return [`${file} ${code} ${vscode.DiagnosticSeverity[severity]} ${where} ${message}`];
      }),
    )
    .toSorted();
/**
 * The analysis rows once `done` accepts them, polling, or the last ones after FOLLOW_MS.
 * Since R10 the automatic verify runs 30 s after the last change, and only while the window has
 * focus, so the rows would not come in time: ask for `cpg.verify` (on demand, at once) about once a
 * second until they do. The watch may not have indexed a write yet when one runs, so it asks again.
 */
async function analysed(done: (rows: readonly string[]) => boolean): Promise<readonly string[]> {
  const deadline = Date.now() + FOLLOW_MS;
  let asked = 0;
  for (;;) {
    const rows = analysisRows();
    if (done(rows) || Date.now() > deadline) return rows;
    if (Date.now() - asked >= 1000) {
      asked = Date.now();
      await verify();
    }
    await delay(50);
  }
}

suite('the graph in VS Code', () => {
  let renderer: string | undefined;
  /** For what needs a page to report: skipped on the old pin when it has no WebGL2 (decision 42). */
  function needsWebGL(context: Mocha.Context): void {
    if (renderer === undefined && process.env['CPG_HOST_PIN'] === 'oldest') context.skip();
  }
  /** What the E4 tests start from, whatever the one before left: a fresh index, reported by the page. */
  async function fresh(): Promise<void> {
    await openGraph();
    if (renderer === undefined) return;
    assert.equal(check(await reported(), 'render-reconciliation').state, 'pass', 'no report');
  }

  suiteSetup(async () => {
    // These tests write into the workspace: only ever a copy in the temporary directory.
    assert.ok(root.startsWith(tmpdir()), `refusing to run on ${root}`);
    assert.ok(extension, 'the extension is not here');
  });

  test('runs the pinned VS Code', () => {
    assert.equal(vscode.version, process.env['CPG_HOST_VSCODE']);
  });

  // P109 (controller decision 202a): showing the CPG panel, here by focusing its Engine Log, resolves the
  // graph view beside it too. That view waits idle: no watch and no index start until CPG: Open Graph.
  test('is activated by the CPG panel and by nothing before it; the graph view there waits idle, starting nothing', async () => {
    await vscode.window.showTextDocument(uri('main.py'));
    await delay(2000); // time for an onStartupFinished to have activated it
    assert.equal(extension?.isActive, false);
    assert.deepEqual(graphTabs(), []);
    const shown = Date.now();
    await vscode.commands.executeCommand('cpg.log.focus');
    // Round two (review 4a): VS Code activates for onView inside an unawaited progress, so the focus can
    // resolve first; the idle line is logged by the activated extension.
    await logged(IDLE, REPORT_MS);
    assert.equal(extension?.isActive, true);
    // Decision 202b's bound (GRAPH_VIEW_RESOLVE_MS) is set from this, with a wide margin.
    console.log(
      `VS Code ${vscode.version}: the graph view was idle ${String(Date.now() - shown)} ms after cpg.log.focus`,
    );
    await delay(QUIET_MS);
    const log = await cpgLog();
    assert.deepEqual(
      log.filter((line) => ENGINE.test(line)),
      [],
      'the CPG panel started work',
    );
    assert.equal(log.filter((line) => line.includes(IDLE)).length, 1);
    assert.deepEqual(graphTabs(), []);
  });

  test('has WebGL2 in a webview', async function () {
    renderer = await webglRenderer();
    console.log(`VS Code ${vscode.version}: WebGL2 ${renderer ?? 'none'}`);
    needsWebGL(this);
    assert.ok(renderer);
  });

  // P109 (PR #109 defect 4): the positive check that the graph view VS Code resolved idle is the one the
  // graph is drawn in. Its page's render report is the proof; no second view was resolved for it.
  test('cpg.openGraph takes that idle view: its page reports every node (no proof of a drawing)', async function () {
    needsWebGL(this);
    await openGraph();
    const render = check(await reported(), 'render-reconciliation');
    assert.deepEqual([render.state, render.observed, render.expected], ['pass', NODES, NODES]);
    // Round two (review 4b): the log is read once its watch line is written.
    await logged('watch 1: starting', REPORT_MS);
    const log = await cpgLog();
    assert.deepEqual(
      [
        log.filter((line) => line.includes(IDLE)).length,
        log.filter((line) => /watch \d+: starting/.test(line)).length,
      ],
      [1, 1],
    );
    assert.deepEqual(graphTabs(), []);
  });

  test('passes every check of the U2 gate, on files and ids', async () => {
    await openGraph();
    const report = await verify();
    const { 'render-reconciliation': _render, ...expected } = VERIFY_STATES;
    const { 'render-reconciliation': _state, ...states } = statesOf(report);
    assert.deepEqual(states, expected);
    const files = check(report, 'filesystem-reconciliation');
    assert.deepEqual([files.observed, files.expected, files.localisedTo], [FILES, FILES, []]);
    assert.deepEqual(
      report.checks.map(({ id }) => id),
      Object.keys(VERIFY_STATES),
    );
    assert.deepEqual(cpgDiagnostics(), []);
  });

  test('the bundle loads in a real webview and its page reports every node (no proof of a drawing)', async function () {
    needsWebGL(this);
    await openGraph();
    const report = await reported();
    const render = check(report, 'render-reconciliation');
    assert.deepEqual([render.state, render.observed, render.expected], ['pass', NODES, NODES]);
    assert.equal(report.state, 'unavailable'); // the worst of the six, until U6c
  });

  // U4.2.2 (BMO-132; decisions 70, 72 and 75): one watch keeps the graph current, so a change on disk is in
  // the graph within its debounce window, and nothing here can wait for a stale verdict. E4 (one stale
  // revision fails revision-reconciliation alone) is proven in plain node, where the batch is scripted
  // (graph-session.test.ts) or held behind faked timers (tools/extension.test.mjs).
  suite('the graph follows the disk (U4.2.2)', () => {
    let original: Buffer;
    suiteSetup(async () => {
      original = await readFile(join(root, STALE));
    });
    setup(fresh);
    teardown(async () => {
      await rm(join(root, ADDED), { force: true });
      await writeFile(join(root, STALE), original);
      const settled = await verdict(
        (report) =>
          fileCount(report) === `pass ${String(FILES)}/${String(FILES)}` &&
          check(report, 'revision-reconciliation').state === 'pass',
      );
      assert.equal(
        fileCount(settled),
        `pass ${String(FILES)}/${String(FILES)}`,
        'the fixture is back',
      );
    });

    test('cpg.openGraph while the watch is live starts nothing: the epoch is kept', async () => {
      const before = await verify();
      await openGraph();
      const after = await verify();
      assert.equal(after.epoch, before.epoch); // no new initial snapshot (C-EXT I-13)
      assert.deepEqual(graphTabs(), []);
    });

    test('a file written on disk joins the graph, and leaves it when deleted, in one epoch', async () => {
      const before = await verify();
      await writeFile(join(root, ADDED), 'side = 4\n');
      const more = `pass ${String(FILES + 1)}/${String(FILES + 1)}`;
      const added = await verdict((report) => fileCount(report) === more);
      assert.equal(fileCount(added), more, 'the new file never joined the graph');
      assert.equal(added.epoch, before.epoch); // the file's delta keeps the epoch (C-EXT I-13)
      assert.ok(added.seq > before.seq, `seq ${String(added.seq)} after ${String(before.seq)}`);
      await rm(join(root, ADDED));
      const fewer = `pass ${String(FILES)}/${String(FILES)}`;
      // BMO-147: the file's SYMBOLs leave with it, so the panel's graph is back to its node count.
      const nodes = check(before, 'id-uniqueness').observed;
      const removed = await verdict(
        (report) =>
          fileCount(report) === fewer && check(report, 'id-uniqueness').observed === nodes,
      );
      assert.equal(fileCount(removed), fewer, 'the deleted file never left the graph');
      assert.equal(check(removed, 'id-uniqueness').observed, nodes, 'its SYMBOLs stayed behind');
      assert.equal(removed.epoch, before.epoch);
      assert.ok(removed.seq > added.seq, `seq ${String(removed.seq)} after ${String(added.seq)}`);
      assert.deepEqual(cpgDiagnostics(), []);
    });

    test('one bit of one file on disk: the graph follows it, in the one panel', async () => {
      const before = await verify();
      const changed = Buffer.from(original);
      changed[0] = (original[0] ?? 0) ^ 1; // one bit: the same names and sizes
      await writeFile(join(root, STALE), changed);
      const followed = await verdict(
        (report) =>
          report.seq > before.seq && check(report, 'revision-reconciliation').state === 'pass',
      );
      assert.ok(followed.seq > before.seq, 'the change never reached the graph');
      assert.equal(check(followed, 'revision-reconciliation').state, 'pass');
      assert.equal(followed.epoch, before.epoch);
      // Decision 164a (sprint 61, post-implementation): the flipped bit makes `def area` read `eef
      // area`, a syntax error, so square.py binds no `area` and main.py's `from shapes.square import
      // area` is name-not-exported, which unresolved-import flags again.
      assert.deepEqual(cpgDiagnostics(), ['main.py unresolved import']);
      assert.deepEqual(graphTabs(), []);
    });

    // A reloaded page draws the graph it is then sent. The file is written after the reload, so a
    // render-report of the graph that holds it can only come from the page that came back.
    test('a webview that is reloaded is kept in step with the graph', async function () {
      needsWebGL(this);
      await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
      await delay(1000);
      await writeFile(join(root, ADDED), 'side = 4\n');
      const report = await verdict((candidate) => {
        const render = check(candidate, 'render-reconciliation');
        return render.state === 'pass' && render.expected === NODES + ADDED_NODES;
      }, REPORT_MS);
      const render = check(report, 'render-reconciliation');
      assert.deepEqual(
        [render.state, render.observed, render.expected],
        ['pass', NODES + ADDED_NODES, NODES + ADDED_NODES],
      );
    });
  });

  // U6a.3-3 part 2. Controller decision 112: the code tier's grammar is the copy in the extension's install,
  // which the locator's explicit rule never trades for node_modules' (C-PARSE I11). Decision 108: a code node
  // carries `file` and the schema's `range`, and reveal opens it there. After the U4.2.2 suite (since BMO-147
  // a deleted file leaves no SYMBOL behind, so the order no longer moves a count).
  suite('the code tier (U6a.3-3)', () => {
    setup(fresh);
    teardown(async () => {
      await rm(join(root, SAVED), { force: true });
      const back = `pass ${String(FILES)}/${String(FILES)}`;
      const settled = await verdict((report) => fileCount(report) === back);
      assert.equal(fileCount(settled), back, 'the fixture is back');
    });

    // The payload's node count needs no WebGL, so this holds on both pins.
    test('a saved python file brings its FILE, MODULE, MEMBER and their SYMBOLs, the grammar read from the install', async () => {
      const before = check(await quiet(), 'id-uniqueness').observed;
      await writeFile(join(root, SAVED), SAVED_TEXT);
      const grown = await verdict(
        (report) => check(report, 'id-uniqueness').observed === before + ADDED_NODES,
      );
      assert.deepEqual(
        [check(grown, 'id-uniqueness').observed - before, fileCount(grown)],
        [ADDED_NODES, `pass ${String(FILES + 1)}/${String(FILES + 1)}`],
      );
    });

    // The panel's reveals come from a click in its page, which no test can make (decision 40: no test-only
    // hook), so the extension's own host and opener reveal the MODULE that an engine with the install's
    // grammar wrote for the saved file, in this VS Code.
    test("revealing a saved file's MODULE opens the file at the MODULE's range", async () => {
      await writeFile(join(root, SAVED), SAVED_TEXT);
      // Round two (review 5): the live graph holds it first, so the teardown's delete is a plain delete.
      const more = `pass ${String(FILES + 1)}/${String(FILES + 1)}`;
      assert.equal(fileCount(await verdict((report) => fileCount(report) === more)), more);
      const engine = createEngine({
        version: '0.0.0',
        consumers: { inspect: false, store: 'memory', vscode: false },
        grammarDir: join(extension?.extensionPath ?? '', GRAMMARS),
      });
      const session = await engine.connect(
        { host: '127.0.0.1', port: 6382, graph: 'cpg' },
        { readOnly: false },
      );
      const config = { root };
      let payload: GraphPayload;
      try {
        const { signal } = new AbortController();
        await engine.index({ config, session, resumeFrom: null }, () => undefined, signal);
        payload = await engine.inspect(session, config);
      } finally {
        await session.close();
      }
      const built: { PanelGraphHost: typeof PanelGraphHost } = await import(
        join(__dirname, '..', 'graph-host.js')
      );
      const adapter: { createSourceOpener: typeof createSourceOpener } = await import(
        join(__dirname, '..', 'adapters', 'source-opener.js')
      );
      const host = new built.PanelGraphHost({
        theme: { kind: 'dark', nodeColors: {}, defaultNodeColor: '#999999' },
        parse: parseWebviewMessage,
        opener: adapter.createSourceOpener(uri),
        onReveal: () => undefined,
        onChange: () => undefined,
      });
      await host.onSnapshot(payload, { seq: payload.seq, cause: 'initial' });
      const outcome = await host.reveal('file:shapes/saved.py:MODULE:$root');
      assert.deepEqual(outcome, { ok: true, filePath: SAVED, target: 'range' });
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.uri.fsPath, uri(SAVED).fsPath);
      assert.equal(editor?.document.getText(editor.selection), SAVED_TEXT);
    });
  });

  suite('the opener (click to source)', () => {
    let opener: ReturnType<typeof createSourceOpener>;
    suiteSetup(async () => {
      // The extension's own module: this file is built into apps/vscode/dist/host-tests.
      const adapter: { createSourceOpener: typeof createSourceOpener } = await import(
        join(__dirname, '..', 'adapters', 'source-opener.js')
      );
      opener = adapter.createSourceOpener(uri);
    });

    test('opens the file, as a preview, in the first column', async () => {
      await opener.open({ filePath: workspacePath(STALE) });
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.uri.fsPath, uri(STALE).fsPath);
      assert.equal(editor?.viewColumn, vscode.ViewColumn.One);
      assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview, true);
    });

    test('lands on the selection', async () => {
      await opener.open({
        filePath: workspacePath(STALE),
        selection: { startRow: 1, startColumn: 4, endRow: 1, endColumn: 10 },
        frame: { startRow: 0, startColumn: 0, endRow: 1, endColumn: 22 },
      });
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.uri.fsPath, uri(STALE).fsPath);
      assert.equal(editor?.document.getText(editor.selection), 'return');
    });

    test('rejects for a file that is not there', async () => {
      await assert.rejects(opener.open({ filePath: workspacePath('gone.py') }));
    });
  });

  // U6d.2b (BMO-145 acceptance 3; controller decision 162): `cpg analyze`'s findings are VS Code's
  // diagnostics, and follow the disk. Last: it writes two python files of its own, then removes them.
  // Expected values: the rules' doc comments; a finding is at its node's `nameRange ?? range`: an IMPORT
  // spans its statement (ladder rung 06), a METHOD has its name's (decision 113).
  suite('cpg analyze as diagnostics (U6d.2b)', () => {
    const P = 'cycle_p.py';
    const Q = 'cycle_q.py';
    const body = '\n\ndef wide(a, b, c, d, e, f, g, h):\n    return a\n';
    const SIZE_ROW = `${Q} size Information 3:4-3:8 long parameter list: wide has 8 parameters (more than 7)`;
    teardown(async () => {
      await Promise.all([rm(join(root, P), { force: true }), rm(join(root, Q), { force: true })]);
      const back = `pass ${String(FILES)}/${String(FILES)}`;
      const settled = await verdict((report) => fileCount(report) === back);
      assert.equal(fileCount(settled), back, 'the fixture is back');
      assert.deepEqual(await analysed((rows) => rows.length === 0), []);
    });

    test('a planted cycle and a long parameter list are shown; the fixed cycle leaves', async () => {
      await openGraph();
      const planted = Date.now();
      await writeFile(join(root, Q), `import cycle_p\n${body}`);
      await writeFile(join(root, P), 'import cycle_q\n');
      const shown = await analysed((rows) => rows.length === 2);
      const shownMs = Date.now() - planted;
      assert.deepEqual(shown, [
        `${P} import-cycle Warning 0:0-0:14 import cycle: ${P} -> ${Q} -> ${P}`,
        SIZE_ROW,
      ]);
      const fixed = Date.now();
      await writeFile(join(root, Q), `# no import\n${body}`);
      const left = await analysed((rows) => rows.length === 1);
      const leftMs = Date.now() - fixed;
      console.log(
        `VS Code ${vscode.version}: analysis diagnostics shown ${String(shownMs)} ms after the write, the fixed cycle's gone ${String(leftMs)} ms after its fix`,
      );
      assert.deepEqual(left, [SIZE_ROW]);
    });
  });
});
