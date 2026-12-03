// ND-14 part 3: the Engine Log view. The page is a fake; expected values: the doc comments of log-view.ts and
// cpg-views.ts, and C-EXT I-2's handshake (nothing posted before ready), which this view mirrors.

import { describe, expect, it } from 'vitest';
import type { ViewPage } from './cpg-views';
import { reservedViewHtml } from './cpg-views';
import { LogBuffer } from './log-buffer';
import { logViewHtml, showLog } from './log-view';

class FakePage implements ViewPage {
  readonly cspSource = 'https://csp.example';
  html: string | undefined;
  readonly posted: unknown[] = [];
  private handlers: ((message: unknown) => void)[] = [];
  private disposeListeners: (() => void)[] = [];

  setHtml(html: string): void {
    this.html = html;
  }
  post(message: unknown): void {
    this.posted.push(structuredClone(message));
  }
  onMessage(handler: (message: unknown) => void) {
    this.handlers.push(handler);
    return { dispose: () => (this.handlers = this.handlers.filter((h) => h !== handler)) };
  }
  onDidDispose(listener: () => void) {
    this.disposeListeners.push(listener);
    return { dispose: () => undefined };
  }
  send(message: unknown): void {
    for (const handler of this.handlers) handler(message);
  }
  /** As VS Code: the view is gone. */
  dispose(): void {
    for (const listener of this.disposeListeners.splice(0)) listener();
  }
}

const READY = { type: 'ready' };
const fixedClock = () => 5;
const types = (page: FakePage) =>
  page.posted.map((m) =>
    typeof m === 'object' && m !== null && 'type' in m ? String(m.type) : '?',
  );

describe('showLog', () => {
  it('sets the HTML at once, and posts nothing before the page is ready', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    buffer.append('info', 'before');
    showLog(page, buffer);
    buffer.append('info', 'still before');
    expect(page.html).toContain("default-src 'none'");
    expect(page.posted).toEqual([]);
  });

  it('answers ready with one snapshot of the buffer as it is then', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    buffer.append('info', 'a');
    buffer.append('warn', 'b');
    showLog(page, buffer);
    page.send(READY);
    expect(page.posted).toEqual([
      {
        type: 'log-snapshot',
        entries: [
          { seq: 1, atMs: 5, level: 'info', text: 'a' },
          { seq: 2, atMs: 5, level: 'warn', text: 'b' },
        ],
      },
    ]);
  });

  it('after ready, posts each appended line', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    showLog(page, buffer);
    page.send(READY);
    buffer.append('debug', 'c');
    expect(page.posted.at(-1)).toEqual({
      type: 'log-line',
      entry: { seq: 1, atMs: 5, level: 'debug', text: 'c' },
    });
    expect(types(page)).toEqual(['log-snapshot', 'log-line']);
  });

  it('a second ready (the page was rebuilt) gets a fresh snapshot, and lines still stream once each', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    showLog(page, buffer);
    page.send(READY);
    buffer.append('info', 'a');
    page.send(READY);
    buffer.append('info', 'b');
    expect(types(page)).toEqual(['log-snapshot', 'log-line', 'log-snapshot', 'log-line']);
    expect(page.posted[2]).toEqual({
      type: 'log-snapshot',
      entries: [{ seq: 1, atMs: 5, level: 'info', text: 'a' }],
    });
  });

  it('ignores any other message', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    buffer.append('info', 'a');
    showLog(page, buffer);
    for (const message of [{ type: 'graph' }, 'ready', null, 7, { kind: 'ready' }])
      page.send(message);
    expect(page.posted).toEqual([]);
  });

  it('once the page is disposed, nothing more is posted', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    showLog(page, buffer);
    page.send(READY);
    page.dispose();
    buffer.append('info', 'after');
    expect(types(page)).toEqual(['log-snapshot']);
  });

  it('once the returned Disposable is disposed, nothing more is posted, ready included', () => {
    const page = new FakePage();
    const buffer = new LogBuffer(10, fixedClock);
    const view = showLog(page, buffer);
    page.send(READY);
    view.dispose();
    buffer.append('info', 'after');
    page.send(READY);
    expect(types(page)).toEqual(['log-snapshot']);
  });
});

/** Made in each test, so a SEAT fails its tests one by one rather than the file. */
function rendered() {
  const html = logViewHtml({ cspSource: 'https://csp.example', nonce: 'N0nce+/=' });
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
  return { html, csp };
}

describe('logViewHtml', () => {
  it("is under default-src 'none', and scripts and styles run only by the nonce", () => {
    const { html, csp } = rendered();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-N0nce+/='");
    expect(csp).toContain("style-src 'nonce-N0nce+/='");
    expect(csp).not.toContain('unsafe');
    expect(html).toMatch(/<script nonce="N0nce\+\/=">/);
    expect(html).toMatch(/<style nonce="N0nce\+\/=">/);
    expect(html).not.toMatch(/<script(?![^>]*nonce=)/);
  });

  it('loads nothing over the network', () => {
    const { html } = rendered();
    expect(html).not.toMatch(/https?:\/\/(?!csp\.example)/);
  });

  it('uses no literal colour, only --vscode-* variables', () => {
    const { html } = rendered();
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(html).toContain('var(--vscode-');
  });

  it('has the toolbar: a filter, a level that starts at info, follow and clear', () => {
    const { html } = rendered();
    expect(html).toMatch(/<input[^>]*id="filter"/);
    expect(html).toMatch(/<option value="info" selected>/);
    expect(html).toMatch(/id="follow"/);
    expect(html).toMatch(/id="clear"/);
  });
});

describe('reservedViewHtml (SEAT)', () => {
  it('is a script-free page under default-src none', () => {
    const html = reservedViewHtml();
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('<script');
  });
});
