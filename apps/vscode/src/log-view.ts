// REAL (ND-14 part 3): the Engine Log view. Plain node: adapters/webview-transport.ts gives it the WebviewView
// as a ViewPage. It shows the LogBuffer, a snapshot on each `ready` and then each line, and nothing else.

import { randomBytes } from 'node:crypto';
import type { Disposable } from './contract';
import type { ViewPage } from './cpg-views';
import type { LogBuffer, LogEntry } from './log-buffer';

/** Host to page. */
type LogViewMessage =
  | { readonly type: 'log-snapshot'; readonly entries: readonly LogEntry[] }
  | { readonly type: 'log-line'; readonly entry: LogEntry };

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error'] as const;

const STYLE = `
body { margin: 0; padding: 0; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); color: var(--vscode-foreground); background: var(--vscode-panel-background); display: flex; flex-direction: column; height: 100vh; }
.toolbar { display: flex; gap: 6px; align-items: center; padding: 4px 6px; border-bottom: 1px solid var(--vscode-panel-border); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
.toolbar input[type=search], .toolbar select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); }
.toolbar button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 2px 8px; cursor: pointer; }
#count { margin-left: auto; color: var(--vscode-descriptionForeground); }
#lines { flex: 1; overflow: auto; padding: 2px 6px; white-space: pre-wrap; word-break: break-word; }
.line { line-height: 1.4; }
.at { color: var(--vscode-descriptionForeground); }
.trace, .debug { color: var(--vscode-descriptionForeground); }
.warn .lvl { color: var(--vscode-editorWarning-foreground); }
.error .lvl, .error .text { color: var(--vscode-errorForeground); }
`;

// The page's own code, inline under the nonce. Lines are text nodes, never HTML.
const SCRIPT = `
(() => {
  const vscode = acquireVsCodeApi();
  const LEVELS = ${JSON.stringify(LEVELS)};
  const MAX = 5000;
  const linesEl = document.getElementById('lines');
  const filterEl = document.getElementById('filter');
  const levelEl = document.getElementById('level');
  const followEl = document.getElementById('follow');
  const countEl = document.getElementById('count');
  let entries = [];
  let lastSeq = 0;
  const shown = (e) =>
    LEVELS.indexOf(e.level) >= LEVELS.indexOf(levelEl.value) &&
    (filterEl.value === '' || e.text.toLowerCase().includes(filterEl.value.toLowerCase()));
  const pad = (n, w) => String(n).padStart(w, '0');
  const time = (ms) => { const d = new Date(ms); return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2) + '.' + pad(d.getMilliseconds(), 3); };
  const row = (e) => {
    const div = document.createElement('div');
    div.className = 'line ' + e.level;
    const at = document.createElement('span'); at.className = 'at'; at.textContent = time(e.atMs) + ' ';
    const lvl = document.createElement('span'); lvl.className = 'lvl'; lvl.textContent = '[' + e.level + '] ';
    const text = document.createElement('span'); text.className = 'text'; text.textContent = e.text;
    div.append(at, lvl, text);
    return div;
  };
  const count = () => { countEl.textContent = linesEl.childElementCount + ' / ' + entries.length + ' lines'; };
  const follow = () => { if (followEl.checked) linesEl.scrollTop = linesEl.scrollHeight; };
  const render = () => {
    linesEl.replaceChildren(...entries.filter(shown).map(row));
    count(); follow();
  };
  const add = (e) => {
    if (e.seq <= lastSeq) return;
    lastSeq = e.seq;
    entries.push(e);
    if (entries.length > MAX) entries.splice(0, entries.length - MAX);
    if (shown(e)) {
      linesEl.append(row(e));
      while (linesEl.childElementCount > MAX) linesEl.firstElementChild.remove();
    }
    count(); follow();
  };
  window.addEventListener('message', ({ data }) => {
    if (data && data.type === 'log-snapshot') {
      entries = data.entries.slice(-MAX);
      lastSeq = entries.length === 0 ? lastSeq : entries[entries.length - 1].seq;
      render();
    } else if (data && data.type === 'log-line') add(data.entry);
  });
  filterEl.addEventListener('input', render);
  levelEl.addEventListener('change', render);
  followEl.addEventListener('change', follow);
  document.getElementById('clear').addEventListener('click', () => { entries = []; render(); });
  vscode.postMessage({ type: 'ready' });
})();
`;

/**
 * The page: a toolbar (a text filter, a minimum level, info by default, follow, clear) over the lines. CSP
 * `default-src 'none'`; its one inline script and one inline style run only by `nonce`; no literal colour,
 * only --vscode-* variables.
 */
export function logViewHtml({
  nonce,
}: {
  readonly cspSource: string;
  readonly nonce: string;
}): string {
  const options = LEVELS.map(
    (level) =>
      `<option value="${level}"${level === 'info' ? ' selected' : ''}>${level === 'error' ? level : `${level}+`}</option>`,
  ).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style nonce="${nonce}">${STYLE}</style>
</head>
<body>
  <div class="toolbar">
    <input id="filter" type="search" placeholder="Filter" aria-label="Filter log lines" />
    <select id="level" aria-label="Minimum level">${options}</select>
    <label><input id="follow" type="checkbox" checked /> follow</label>
    <button id="clear" title="Clear this view; the CPG output channel keeps every line">Clear</button>
    <span id="count"></span>
  </div>
  <div id="lines" role="log" aria-live="polite"></div>
  <script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

/**
 * Sets the page's HTML, then: nothing is posted before the page's first `ready`; each `ready` is answered
 * with one `log-snapshot` of the buffer as it is then; after the first `ready` each appended line is posted
 * as a `log-line`. Any other message is ignored. When the page is disposed, or the returned Disposable is,
 * nothing more is posted and the buffer has no listener of this view's left.
 */
export function showLog(page: ViewPage, buffer: LogBuffer): Disposable {
  let ready = false;
  let ended = false;
  const post = (message: LogViewMessage): void => {
    if (!ended) page.post(message);
  };
  const lines = buffer.subscribe((entry) => {
    if (ready) post({ type: 'log-line', entry });
  });
  const messages = page.onMessage((message) => {
    if (typeof message !== 'object' || message === null) return;
    if (!('type' in message) || message.type !== 'ready') return;
    ready = true;
    post({ type: 'log-snapshot', entries: buffer.entries() });
  });
  const end = (): void => {
    if (ended) return;
    ended = true;
    lines.dispose();
    messages.dispose();
  };
  page.onDidDispose(end);
  page.setHtml(
    logViewHtml({ cspSource: page.cspSource, nonce: randomBytes(16).toString('base64') }),
  );
  return { dispose: end };
}
