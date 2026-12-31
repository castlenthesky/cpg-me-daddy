// REAL (U3.1.1 part 4, BMO-52): the VS Code extension's composition root. Glue only: every flow lives
// in plain-node modules and adapters/. Driven with a vscode stand-in by tools/extension.test.mjs.

import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createParcelWatchBackend } from '@cpg/engine';
import type { WorkspacePath } from '@cpg/model';
import * as vscode from 'vscode';
import { workspaceFileSystem } from './adapters/filesystem-probe';
import { createSourceOpener } from './adapters/source-opener';
import { graphView, pageView } from './adapters/webview-transport';
import { analysisDiagnostics, type AnalysisDiagnostic } from './analysis-view';
import { GRAPH_VIEW, LOG_VIEW, RESERVED_VIEW, reservedViewHtml } from './cpg-views';
import { createWorkerEngine } from './engine-client';
import { GraphSession } from './graph-session';
import { GRAPH_VIEW_RESOLVE_MS, OPEN_GRAPH } from './graph-view';
import { LogBuffer, teeLogger } from './log-buffer';
import { showLog } from './log-view';
import { pageDirectory } from './panel-page';
import { panelTheme } from './theme';
import {
  statusBarView,
  verificationDiagnostics,
  type VerificationDiagnostic,
} from './verification-view';

function toDiagnostic({ message, checkId }: VerificationDiagnostic): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), message);
  diagnostic.source = 'cpg';
  diagnostic.code = checkId;
  return diagnostic;
}

function toAnalysisDiagnostic(entry: AnalysisDiagnostic): vscode.Diagnostic {
  const { range } = entry;
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(range.startRow, range.startColumn, range.endRow, range.endColumn),
    entry.message,
    vscode.DiagnosticSeverity[entry.severity],
  );
  diagnostic.source = 'cpg';
  diagnostic.code = entry.ruleId;
  return diagnostic;
}

/** The command that shows the log, and the button an error offers for it. */
const SHOW_LOG = 'cpg.showLog';

/** The clock of the verify scheduler and the graph view's bound: `callback` once after `ms`, or cancelled. */
function after(ms: number, callback: () => void): () => void {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
}

/** Where `bun run compile` copies the grammar .wasm files inside the extension install (controller decision 112). */
const GRAMMAR_DIR_PARTS = ['apps', 'vscode', 'dist', 'grammars'] as const;

export function activate(context: vscode.ExtensionContext): void {
  // Output > CPG. Timestamped; its level follows "Developer: Set Log Level..." (default info).
  const channel = vscode.window.createOutputChannel('CPG', { log: true });
  // ND-15 part 3: every line also goes to the buffer the Engine Log view streams.
  const lines = new LogBuffer();
  const log = teeLogger(channel, lines);
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const uriOf = (path: WorkspacePath): vscode.Uri => vscode.Uri.file(join(root ?? '', path));
  const version = String(context.extension.packageJSON.version);
  const directory = pageDirectory();
  const grammarDir = vscode.Uri.joinPath(context.extensionUri, ...GRAMMAR_DIR_PARTS).fsPath;
  log.info(
    `activated: cpg ${version} in VS Code ${vscode.version}; workspace ${root ?? '(none)'}; page bundle ${directory}; grammars ${grammarDir}`,
  );

  const statusBar = vscode.window.createStatusBarItem('cpg.verify', vscode.StatusBarAlignment.Left);
  statusBar.command = 'cpg.verify';
  const diagnostics = vscode.languages.createDiagnosticCollection('cpg');
  let verify: [vscode.Uri, vscode.Diagnostic[]][] = [];
  let analysis: [vscode.Uri, vscode.Diagnostic[]][] = [];
  const showDiagnostics = (): void => {
    diagnostics.clear();
    // VS Code merges the entries of one file.
    diagnostics.set([...verify, ...analysis]);
  };

  // BMO-155 (decisions 177b and 179): each engine runs in a worker with a capped young generation,
  // while one @parcel/watcher backend stays on the extension host's main thread.
  const backend = createParcelWatchBackend({ realpath });
  const ty: { failed?: string } = {};

  // Controller decision 202: a view VS Code resolves on its own starts nothing (GraphSession.viewResolved),
  // and a show waits for VS Code's resolve at most GRAPH_VIEW_RESOLVE_MS.
  const graph = graphView(directory, {
    onUnasked: (surface) => session.viewResolved(surface),
    resolveMs: GRAPH_VIEW_RESOLVE_MS,
    after,
    // R10: automatic verify pauses while the graph view is hidden.
    onVisibility: (visible) => session.setViewVisible(visible),
  });
  const session = new GraphSession({
    root,
    version,
    grammarDir,
    runtimeDir: grammarDir,
    createEngine: (config) =>
      createWorkerEngine(config, {
        Worker,
        entry: join(__dirname, 'engine-worker.js'),
        backend,
        say: (line) => log.info(line),
        ty,
      }),
    fileSystem: workspaceFileSystem(uriOf),
    opener: createSourceOpener(uriOf),
    theme: panelTheme(vscode.window.activeColorTheme.kind),
    createPanel: () => graph.create(),
    pageDirectory: directory,
    after,
    // R10: no view is resolved yet; the window's focus is VS Code's.
    focused: vscode.window.state.focused,
    viewVisible: false,
    onReport: (report) => {
      const { text, tooltip } = statusBarView(report);
      statusBar.text = text;
      statusBar.tooltip = tooltip;
      statusBar.show();
      verify = verificationDiagnostics(report).map((entry) => [
        uriOf(entry.filePath),
        [toDiagnostic(entry)],
      ]);
      showDiagnostics();
    },
    onAnalysis: (result) => {
      analysis =
        result === undefined
          ? []
          : analysisDiagnostics(result).map((entry) => [
              uriOf(entry.filePath),
              [toAnalysisDiagnostic(entry)],
            ]);
      showDiagnostics();
    },
    showWarning: (text) => {
      void vscode.window.showWarningMessage(text);
    },
    showError: (text) => {
      void vscode.window.showErrorMessage(text, 'Show Log').then((choice) => {
        if (choice !== undefined) channel.show(true);
      });
    },
    log,
  });

  // Never put the graph view itself in subscriptions: VS Code resolves it again after a reload.
  context.subscriptions.push(
    channel,
    vscode.commands.registerCommand(SHOW_LOG, () => channel.show(true)),
    statusBar,
    diagnostics,
    session,
    vscode.commands.registerCommand(OPEN_GRAPH, () => session.openGraph()),
    vscode.commands.registerCommand('cpg.verify', () => session.verify()),
    vscode.commands.registerCommand('cpg.rescan', () => session.rescan()),
    // ND-15: the CPG container in the bottom panel. Decision 31's retainContextWhenHidden, on the view.
    vscode.window.registerWebviewViewProvider(GRAPH_VIEW, graph.provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(
      LOG_VIEW,
      pageView({ scripts: true, show: (page) => showLog(page, lines) }),
    ),
    vscode.window.registerWebviewViewProvider(
      RESERVED_VIEW,
      pageView({ scripts: false, show: (page) => page.setHtml(reservedViewHtml()) }),
    ),
    // R10: automatic verify pauses while the window is unfocused.
    vscode.window.onDidChangeWindowState((state) => {
      session.setWindowFocused(state.focused);
    }),
    vscode.window.onDidChangeActiveColorTheme((theme) => {
      session.setTheme(panelTheme(theme.kind));
    }),
  );
}
