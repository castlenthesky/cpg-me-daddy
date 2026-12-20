// REAL (U3.1.1 part 4, BMO-52; ND-15): C-EXT's WebviewTransport adapter. VS Code's WebviewViews in the CPG
// panel container: the graph view as graph-panel.ts's PanelSurface (controller decision 27), and the other
// views as cpg-views.ts's ViewPage.

import * as vscode from 'vscode';
import type { ViewPage } from '../cpg-views';
import { GRAPH_VIEW } from '../cpg-views';
import type { PanelSurface } from '../graph-panel';
import { graphIdleHtml, GraphViewSlot, OPEN_GRAPH, type GraphViewSlotOptions } from '../graph-view';

/**
 * A graph view as a PanelSurface. The graph page (setHtml) runs with scripts on and `directory` (the page
 * bundle's) as its only localResourceRoots entry (decision 31). The idle page (idle, controller
 * decision 202a) runs no script, may load nothing, and may run one command URI: cpg.openGraph.
 * @public Also loaded from dist by the render-leg spike and tools/extension.test.mjs, which knip cannot see.
 */
export function viewSurface(
  view: Pick<vscode.WebviewView, 'webview' | 'onDidDispose' | 'show'>,
  directory: string,
): PanelSurface {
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
      view.webview.options = {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.file(directory)],
      };
      view.webview.html = html;
    },
    idle() {
      view.webview.options = {
        enableScripts: false,
        enableCommandUris: [OPEN_GRAPH],
        localResourceRoots: [],
      };
      view.webview.html = graphIdleHtml();
    },
    reveal() {
      view.show(true);
    },
    onDidDispose(listener) {
      return view.onDidDispose(listener);
    },
  };
}

export interface GraphView {
  /** Registered for GRAPH_VIEW, with `retainContextWhenHidden`. */
  readonly provider: vscode.WebviewViewProvider;
  /** GraphPanelOptions.create: GraphViewSlot.create. */
  create(): Promise<PanelSurface>;
}

/**
 * The graph view (controller decision 202b): a GraphViewSlot whose `focus` is VS Code's `cpg.graph.focus`
 * command, given each view VS Code resolves as a viewSurface. `onVisibility` (R10) is told whether that view
 * is visible when it is resolved and each time that changes, and false when it is disposed.
 */
export function graphView(
  directory: string,
  options: Omit<GraphViewSlotOptions, 'focus'> & {
    readonly onVisibility?: (visible: boolean) => void;
  },
): GraphView {
  const { onVisibility, ...slotOptions } = options;
  const slot = new GraphViewSlot({
    ...slotOptions,
    focus: () => vscode.commands.executeCommand(`${GRAPH_VIEW}.focus`),
  });
  return {
    provider: {
      resolveWebviewView: (view) => {
        if (onVisibility !== undefined) {
          const visibility = view.onDidChangeVisibility(() => onVisibility(view.visible));
          view.onDidDispose(() => {
            visibility.dispose();
            onVisibility(false);
          });
          onVisibility(view.visible);
        }
        return slot.resolved(viewSurface(view, directory));
      },
    },
    create: () => slot.create(),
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
