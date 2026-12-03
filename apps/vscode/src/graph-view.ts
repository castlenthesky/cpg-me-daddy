// REAL (P109, controller decision 202; ND-14 amendment 2026-12-02): the cpg.graph view as VS Code resolves
// it, and the page it shows when no graph is open. Plain node: adapters/webview-transport.ts's graphView
// wraps GraphViewSlot around VS Code's WebviewView and its `cpg.graph.focus` command.

import { randomBytes } from 'node:crypto';
import { GRAPH_VIEW } from './cpg-views';
import type { PanelSurface } from './graph-panel';

/** The command that opens the graph: the idle page's one action runs it (decision 202a). */
export const OPEN_GRAPH = 'cpg.openGraph';

/**
 * How long a create waits for VS Code to resolve the graph view it focused (decision 202b). Measured in the
 * real-host suite (host-tests/graph.test.ts, VS Code 1.148.0 headless, an idle machine): the view was
 * resolved 77 ms after `cpg.log.focus`, activation included. 15 s is about 200 times that, so a slow or
 * loaded machine never sees the error, and a view that never comes still ends the wait.
 */
export const GRAPH_VIEW_RESOLVE_MS = 15_000;

export interface GraphViewSlotOptions {
  /**
   * Asks VS Code to show the view: `cpg.graph.focus`. VS Code resolves a view it has not resolved some time
   * after; one it has resolved already it only shows, and never resolves again.
   */
  readonly focus: () => PromiseLike<unknown>;
  /**
   * A view VS Code resolved while no create waited for one: the CPG container shown, a reload, the view
   * moved. Its answer is resolved's.
   */
  readonly onUnasked: (surface: PanelSurface) => Promise<void> | void;
  /** How long a create waits for the view it focused: GRAPH_VIEW_RESOLVE_MS in the extension. */
  readonly resolveMs: number;
  /** Calls `callback` once after `ms`; the function it returns cancels that. */
  readonly after: (ms: number, callback: () => void) => () => void;
}

interface PendingView {
  readonly promise: Promise<PanelSurface>;
  readonly resolve: (surface: PanelSurface) => void;
  readonly reject: (reason: unknown) => void;
  readonly cancel: () => void;
}

const IDLE_STYLE = `
body {
  margin: 0;
  padding: 16px;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
}
p {
  margin: 0 0 12px;
  color: var(--vscode-descriptionForeground);
}
.action {
  display: inline-block;
  padding: 4px 12px;
  border-radius: 2px;
  text-decoration: none;
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
.action:hover {
  background: var(--vscode-button-hoverBackground);
}
.action:focus-visible {
  outline: 1px solid var(--vscode-focusBorder);
  outline-offset: 2px;
}
`;

/**
 * The one graph view (decision 202b): it holds the view VS Code resolved last, idle or adopted, from its
 * resolve until VS Code disposes it.
 * - `resolved`: a create that waits is answered with the view, and the bound's timer is cancelled.
 *   With none waiting, `onUnasked` is given the view, and its answer is returned.
 * - `create` (GraphPanelOptions.create): a view held is revealed and answered at once; no focus is asked
 *   and nothing waits. With none held it asks `focus` once and waits for VS Code to resolve the view, at most
 *   `resolveMs`: then it rejects with an Error `VS Code did not resolve the cpg.graph view within <resolveMs>
 *   ms`. A rejection of `focus` rejects it with focus's error. A create while one waits shares its answer;
 *   after a rejection the next create asks again. A view VS Code resolves after the wait ended is unasked.
 */
export class GraphViewSlot {
  private readonly options: GraphViewSlotOptions;
  private view: PanelSurface | undefined;
  private wait: PendingView | undefined;

  constructor(options: GraphViewSlotOptions) {
    this.options = options;
  }

  /** VS Code resolved the view: WebviewViewProvider.resolveWebviewView. */
  resolved(surface: PanelSurface): Promise<void> | void {
    this.view = surface;
    surface.onDidDispose(() => {
      if (this.view === surface) this.view = undefined;
    });
    const { wait } = this;
    if (wait !== undefined) {
      this.wait = undefined;
      wait.cancel();
      wait.resolve(surface);
      return undefined;
    }
    return this.options.onUnasked(surface);
  }

  /** GraphPanelOptions.create: the view VS Code resolved, or the one it resolves next. */
  create(): Promise<PanelSurface> {
    if (this.view !== undefined) {
      this.view.reveal();
      return Promise.resolve(this.view);
    }
    if (this.wait !== undefined) return this.wait.promise;

    let resolve!: (surface: PanelSurface) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<PanelSurface>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Every path that ends the wait first cancels this, so when it fires the wait is still this one.
    const cancel = this.options.after(this.options.resolveMs, () => {
      this.wait = undefined;
      reject(
        new Error(
          `VS Code did not resolve the ${GRAPH_VIEW} view within ${String(this.options.resolveMs)} ms`,
        ),
      );
    });
    const wait: PendingView = { promise, resolve, reject, cancel };
    this.wait = wait;
    void this.options.focus().then(undefined, (error: unknown) => {
      if (this.wait !== wait) return;
      this.wait = undefined;
      wait.cancel();
      wait.reject(error);
    });
    return promise;
  }
}

/**
 * The idle page (decision 202a): what the graph view shows when VS Code resolved it and no graph is open.
 * Script-free under `default-src 'none'`: one inline style, run only by a fresh nonce per call, with no
 * literal colour (--vscode-* variables only), and one action: a `command:cpg.openGraph` link, "Open Graph".
 * It loads nothing.
 */
export function graphIdleHtml(): string {
  const nonce = randomBytes(16).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'" />
  <style nonce="${nonce}">${IDLE_STYLE}</style>
</head>
<body>
  <p>No graph is open; Open Graph indexes this workspace and keeps it current.</p>
  <a class="action" href="command:${OPEN_GRAPH}">Open Graph</a>
</body>
</html>`;
}
