// REAL (ND-14 parts 1 and 4): the CPG panel container's views and what a view's page is to plain node.
// Reserved is a SEAT: rendered, script-free, no behaviour; what lands there next replaces reservedViewHtml.

import type { Disposable } from './contract';

/** The `viewsContainers.panel` entry: the "CPG" tab in VS Code's bottom panel. */
export const CPG_CONTAINER = 'cpg';
/** Engine Log: the extension's log, streamed (log-view.ts). */
export const LOG_VIEW = 'cpg.log';
/** Graph: the one graph surface (controller decision 38, ND-14 part 2). */
export const GRAPH_VIEW = 'cpg.graph';
/** Reserved: SEAT. */
export const RESERVED_VIEW = 'cpg.reserved';

/** One WebviewView as a plain-node view uses it. */
export interface ViewPage {
  readonly cspSource: string;
  setHtml(html: string): void;
  /** LOSSY: nothing says the page got it. */
  post(message: unknown): void;
  /** Parsed JSON from the page, not yet validated. */
  onMessage(handler: (message: unknown) => void): Disposable;
  /** `listener` is called once, when VS Code disposes the view. */
  onDidDispose(listener: () => void): Disposable;
}

/** SEAT: the Reserved view's page. Script-free under `default-src 'none'`. */
export function reservedViewHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'" />
</head>
<body>
  <p>Reserved for a future CPG view.</p>
</body>
</html>`;
}
