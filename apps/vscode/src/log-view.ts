// SEAT (ND-14 part 3): the Engine Log view. Plain node: adapters/webview-transport.ts gives it the WebviewView
// as a ViewPage. It shows the LogBuffer, a snapshot on each `ready` and then each line, and nothing else.

import type { Disposable } from './contract';
import type { ViewPage } from './cpg-views';
import type { LogBuffer, LogEntry } from './log-buffer';

/** Host to page. */
export type LogViewMessage =
  | { readonly type: 'log-snapshot'; readonly entries: readonly LogEntry[] }
  | { readonly type: 'log-line'; readonly entry: LogEntry };

/**
 * The page: a toolbar (a text filter, a minimum level, info by default, follow, clear) over the lines. CSP
 * `default-src 'none'`; its one inline script and one inline style run only by `nonce`; no literal colour,
 * only --vscode-* variables.
 */
export function logViewHtml(_options: {
  readonly cspSource: string;
  readonly nonce: string;
}): string {
  throw new Error('SEAT: logViewHtml (ND-14)');
}

/**
 * Sets the page's HTML, then: nothing is posted before the page's first `ready`; each `ready` is answered
 * with one `log-snapshot` of the buffer as it is then; after the first `ready` each appended line is posted
 * as a `log-line`. Any other message is ignored. When the page is disposed, or the returned Disposable is,
 * nothing more is posted and the buffer has no listener of this view's left.
 */
export function showLog(_page: ViewPage, _buffer: LogBuffer): Disposable {
  throw new Error('SEAT: showLog (ND-14)');
}
