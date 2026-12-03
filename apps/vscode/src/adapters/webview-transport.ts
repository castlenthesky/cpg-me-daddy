// REAL (U3.1.1 part 4, BMO-52; ND-14): C-EXT's WebviewTransport adapter. VS Code's WebviewViews in the CPG
// panel container: the graph view as graph-panel.ts's PanelSurface (controller decision 27), and the other
// views as cpg-views.ts's ViewPage.

import * as vscode from 'vscode';
import type { ViewPage } from '../cpg-views';
import { GRAPH_VIEW } from '../cpg-views';
import type { PanelSurface } from '../graph-panel';

/**
 * A graph view as a PanelSurface, with scripts on and `directory` (the page bundle's) as its only
 * localResourceRoots entry (decision 31). An extension cannot close a view, so `dispose` does nothing.
 * @public Also loaded from dist by the render-leg spike and tools/extension.test.mjs, which knip cannot see.
 */
export function viewSurface(
  view: Pick<vscode.WebviewView, 'webview' | 'onDidDispose' | 'show'>,
  directory: string,
): PanelSurface {
  view.webview.options = {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.file(directory)],
  };
  return {
    transport: {
      post(message) {
        // LOSSY by contract: a dropped post shows up as a missing render-report.
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- VS Code's webview API takes one argument, not Window.postMessage's targetOrigin.
        void view.webview.postMessage(message).then(undefined, () => undefined);
      },
      onMessage(handler) {
        return view.webview.onDidReceiveMessage(handler);
      },
      cspSource: view.webview.cspSource,
    },
    asUri(path) {
      return view.webview.asWebviewUri(vscode.Uri.file(path)).toString();
    },
    setHtml(html) {
      view.webview.html = html;
    },
    reveal() {
      view.show(true);
    },
    onDidDispose(listener) {
      return view.onDidDispose(listener);
    },
    dispose() {
      // A WebviewView is closed by the user or VS Code, never by its extension.
    },
  };
}

export interface GraphView {
  /** Registered for GRAPH_VIEW, with `retainContextWhenHidden`. */
  readonly provider: vscode.WebviewViewProvider;
  /**
   * GraphPanelOptions.create: focuses the view and answers with the surface VS Code then resolves. Asked
   * again before that, it answers with the same promise; it rejects when the focus command does.
   */
  create(): Promise<PanelSurface>;
}

/**
 * The graph view. A view VS Code resolves while `create` waits is that answer; one it resolves on its own (the
 * user opened the panel, or a reload) goes to `onResolved`, the restored-panel path.
 */
export function graphView(
  directory: string,
  onResolved: (surface: PanelSurface) => Promise<void>,
): GraphView {
  let waiting: { resolve: (s: PanelSurface) => void; reject: (e: unknown) => void } | undefined;
  let asked: Promise<PanelSurface> | undefined;
  const settle = () => {
    const was = waiting;
    waiting = undefined;
    asked = undefined;
    return was;
  };
  return {
    provider: {
      resolveWebviewView(view) {
        const surface = viewSurface(view, directory);
        const asker = settle();
        if (asker === undefined) return onResolved(surface);
        asker.resolve(surface);
        return undefined;
      },
    },
    create() {
      if (asked !== undefined) return asked;
      asked = new Promise<PanelSurface>((resolve, reject) => {
        waiting = { resolve, reject };
      });
      const answer = asked;
      vscode.commands.executeCommand(`${GRAPH_VIEW}.focus`).then(undefined, (error: unknown) => {
        settle()?.reject(error);
      });
      return answer;
    },
  };
}

/**
 * A view whose page is plain node's: `show` is given it as a ViewPage each time VS Code resolves it. No local
 * resource root: such a page carries everything inline.
 */
export function pageView(options: {
  readonly scripts: boolean;
  readonly show: (page: ViewPage) => unknown;
}): vscode.WebviewViewProvider {
  return {
    resolveWebviewView(view) {
      view.webview.options = { enableScripts: options.scripts, localResourceRoots: [] };
      options.show({
        cspSource: view.webview.cspSource,
        setHtml: (html) => {
          view.webview.html = html;
        },
        post: (message) => {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- VS Code's webview API takes one argument, not Window.postMessage's targetOrigin.
          void view.webview.postMessage(message).then(undefined, () => undefined);
        },
        onMessage: (handler) => view.webview.onDidReceiveMessage(handler),
        onDidDispose: (listener) => view.onDidDispose(listener),
      });
    },
  };
}
