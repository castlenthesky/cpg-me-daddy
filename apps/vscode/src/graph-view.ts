// SEAT (P109, controller decision 202; ND-14 amendment 2026-12-02): the cpg.graph view as VS Code resolves
// it, and the page it shows when no graph is open. Plain node: adapters/webview-transport.ts's graphView
// wraps GraphViewSlot around VS Code's WebviewView and its `cpg.graph.focus` command.

import type { PanelSurface } from './graph-panel';

/** The command that opens the graph: the idle page's one action runs it (decision 202a). */
export const OPEN_GRAPH = 'cpg.openGraph';

/**
 * How long a create waits for VS Code to resolve the graph view it focused (decision 202b). VS Code resolves
 * a view well within a second of showing it; the bound is wide so that a slow or loaded machine never
 * sees the error, and a view that never comes still ends the wait.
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

  constructor(options: GraphViewSlotOptions) {
    this.options = options;
  }

  /** VS Code resolved the view: WebviewViewProvider.resolveWebviewView. */
  resolved(_surface: PanelSurface): Promise<void> | void {
    throw new Error(
      `SEAT: GraphViewSlot.resolved (decision 202b) ${String(this.options.resolveMs)}`,
    );
  }

  /** GraphPanelOptions.create: the view VS Code resolved, or the one it resolves next. */
  create(): Promise<PanelSurface> {
    throw new Error('SEAT: GraphViewSlot.create (decision 202b)');
  }
}

/**
 * The idle page (decision 202a): what the graph view shows when VS Code resolved it and no graph is open.
 * Script-free under `default-src 'none'`: one inline style, run only by a fresh nonce per call, with no
 * literal colour (--vscode-* variables only), and one action: a `command:cpg.openGraph` link, "Open Graph".
 * It loads nothing.
 */
export function graphIdleHtml(): string {
  throw new Error('SEAT: graphIdleHtml (decision 202a)');
}
