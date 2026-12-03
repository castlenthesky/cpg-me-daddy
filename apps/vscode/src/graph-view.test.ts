// P109 (controller decision 202): the cpg.graph view as VS Code resolves it, and its idle page. Views, the
// focus command and the clock are fakes. Expected values: decision 202a and 202b, C-EXT I-27 and I-28, and
// the doc comments of graph-view.ts. No test waits on real time: the bound fires when the fake clock does.

import { describe, expect, it } from 'vitest';
import type { WebviewTransport } from './contract';
import type { PanelSurface } from './graph-panel';
import { GraphViewSlot, graphIdleHtml, OPEN_GRAPH } from './graph-view';

/** A WebviewView VS Code resolved, as a PanelSurface. */
class View implements PanelSurface {
  readonly transport: WebviewTransport = {
    cspSource: 'https://csp.example',
    post: () => undefined,
    onMessage: () => ({ dispose: () => undefined }),
  };
  revealed = 0;
  private closed: (() => void)[] = [];
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  asUri(path: string): string {
    return path;
  }
  setHtml(): void {
    // The slot never sets a page: GraphPanel and the session do.
  }
  idle(): void {
    throw new Error(`the slot showed ${this.name} idle`);
  }
  reveal(): void {
    this.revealed += 1;
  }
  onDidDispose(listener: () => void) {
    this.closed.push(listener);
    return { dispose: () => undefined };
  }
  /** As VS Code: the view is gone, and its listeners are called once. */
  close(): void {
    for (const listener of this.closed.splice(0)) listener();
  }
}

const allMicrotasks = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

/** Whether a promise has settled by now. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  await allMicrotasks();
  return done;
}

interface Timer {
  readonly ms: number;
  readonly callback: () => void;
  done: boolean;
}

function setUp(resolveMs = 7777) {
  const unasked: PanelSurface[] = [];
  /** onUnasked's answer, which `resolved` returns. */
  const answer = Promise.resolve();
  const focuses: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const timers: Timer[] = [];
  const slot = new GraphViewSlot({
    focus: () =>
      new Promise<void>((resolve, reject) => {
        focuses.push({ resolve, reject });
      }),
    onUnasked: (surface) => {
      unasked.push(surface);
      return answer;
    },
    resolveMs,
    after: (ms, callback) => {
      const timer: Timer = { ms, callback, done: false };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
  });
  /** The ms of each timer neither fired nor cancelled. */
  const pending = () => timers.filter(({ done }) => !done).map(({ ms }) => ms);
  /** The clock reaches every pending timer. */
  const elapse = () => {
    for (const timer of timers.filter(({ done }) => !done)) {
      timer.done = true;
      timer.callback();
    }
  };
  return { slot, unasked, answer, focuses, pending, elapse };
}

describe('GraphViewSlot: a view VS Code resolves', () => {
  it('with no create waiting goes to onUnasked, whose answer resolved returns; nothing is focused', () => {
    const { slot, unasked, answer, focuses, pending } = setUp();
    const view = new View('1');
    expect(slot.resolved(view)).toBe(answer);
    expect([unasked, focuses.length, pending()]).toEqual([[view], 0, []]);
  });

  it('is held: the next create is answered with it at once, revealed, with no focus and no wait', async () => {
    const { slot, focuses, pending } = setUp();
    const view = new View('1');
    void slot.resolved(view);
    const created = slot.create();
    expect(await settled(created)).toBe(true);
    await expect(created).resolves.toBe(view);
    expect([view.revealed, focuses.length, pending()]).toEqual([1, 0, []]);
  });

  it('the one resolved last is held: an older one disposed changes nothing', async () => {
    const { slot, unasked, focuses } = setUp();
    const older = new View('1');
    const newer = new View('2');
    void slot.resolved(older);
    void slot.resolved(newer);
    older.close();
    await expect(slot.create()).resolves.toBe(newer);
    expect([unasked, focuses.length, newer.revealed, older.revealed]).toEqual([
      [older, newer],
      0,
      1,
      0,
    ]);
  });

  it('disposed, is let go; the next one VS Code resolves is unasked, and held', async () => {
    const { slot, unasked, focuses } = setUp();
    const first = new View('1');
    void slot.resolved(first);
    first.close();
    const second = new View('2');
    void slot.resolved(second);
    expect(unasked).toEqual([first, second]);
    await expect(slot.create()).resolves.toBe(second);
    expect(focuses).toHaveLength(0);
  });

  // Round two (review 1a): an unasked view's dispose is followed too, not only an asked one's.
  it('unasked and then disposed, is never handed out: the next create asks focus and waits', async () => {
    const { slot, focuses } = setUp();
    const gone = new View('gone');
    void slot.resolved(gone);
    gone.close();
    const created = slot.create();
    expect([focuses.length, await settled(created), gone.revealed]).toEqual([1, false, 0]);
    const next = new View('next');
    void slot.resolved(next);
    await expect(created).resolves.toBe(next);
  });
});

describe('GraphViewSlot: create with no view held', () => {
  it('asks focus once and waits for the view VS Code resolves, whenever focus settles; the bound is cancelled', async () => {
    const { slot, unasked, focuses, pending } = setUp();
    const created = slot.create();
    expect([focuses.length, pending()]).toEqual([1, [7777]]);
    focuses[0]?.resolve();
    expect(await settled(created)).toBe(false);
    const view = new View('1');
    expect(slot.resolved(view)).toBeUndefined();
    await expect(created).resolves.toBe(view);
    expect([unasked, pending()]).toEqual([[], []]);
  });

  it('creates while one waits share it: one focus, one bound, one view', async () => {
    const { slot, focuses, pending } = setUp();
    const first = slot.create();
    const second = slot.create();
    expect([focuses.length, pending()]).toEqual([1, [7777]]);
    const view = new View('1');
    void slot.resolved(view);
    expect(await Promise.all([first, second])).toEqual([view, view]);
  });

  // Round two (review 2b): a shared wait that ends unanswered rejects every create that shares it.
  it('creates that share a wait share its rejection: the bound, or focus failing', async () => {
    const timedOut = setUp(4321);
    const waits = [timedOut.slot.create(), timedOut.slot.create()];
    timedOut.elapse();
    const lost = 'VS Code did not resolve the cpg.graph view within 4321 ms';
    await expect(Promise.allSettled(waits)).resolves.toEqual([
      { status: 'rejected', reason: new Error(lost) },
      { status: 'rejected', reason: new Error(lost) },
    ]);
    const refused = setUp();
    const asked = [refused.slot.create(), refused.slot.create()];
    refused.focuses[0]?.reject(new Error('refused'));
    await expect(Promise.allSettled(asked)).resolves.toEqual([
      { status: 'rejected', reason: new Error('refused') },
      { status: 'rejected', reason: new Error('refused') },
    ]);
    expect([timedOut.focuses.length, refused.focuses.length]).toEqual([1, 1]);
  });

  it('with no resolve by resolveMs: rejects with an Error naming the view and the bound; the next create asks again', async () => {
    const { slot, unasked, focuses, pending, elapse } = setUp(4321);
    const created = slot.create();
    expect(pending()).toEqual([4321]);
    expect(await settled(created)).toBe(false);
    elapse();
    await expect(created).rejects.toThrow(
      /^VS Code did not resolve the cpg\.graph view within 4321 ms$/,
    );
    await expect(created).rejects.toBeInstanceOf(Error);
    const again = slot.create();
    expect([focuses.length, pending()]).toEqual([2, [4321]]);
    const view = new View('1');
    void slot.resolved(view);
    await expect(again).resolves.toBe(view);
    expect(unasked).toEqual([]);
  });

  it('a view resolved after the bound is unasked, and the next create is answered with it at once', async () => {
    const { slot, unasked, focuses, elapse } = setUp();
    const created = slot.create();
    elapse();
    await expect(created).rejects.toThrow('cpg.graph');
    const late = new View('late');
    void slot.resolved(late);
    expect(unasked).toEqual([late]);
    await expect(slot.create()).resolves.toBe(late);
    expect([focuses.length, late.revealed]).toEqual([1, 1]);
  });

  it("a focus that rejects rejects the create with focus's error and ends the wait; the next create asks again", async () => {
    const { slot, focuses, pending } = setUp();
    const created = slot.create();
    focuses[0]?.reject(new Error('no view is registered as cpg.graph'));
    await expect(created).rejects.toThrow('no view is registered as cpg.graph');
    expect(pending()).toEqual([]);
    const again = slot.create();
    expect([focuses.length, pending()]).toEqual([2, [7777]]);
    const view = new View('1');
    void slot.resolved(view);
    await expect(again).resolves.toBe(view);
  });

  it('a focus that rejects after the view came changes nothing', async () => {
    const { slot, unasked, focuses } = setUp();
    const created = slot.create();
    const view = new View('1');
    void slot.resolved(view);
    await expect(created).resolves.toBe(view);
    focuses[0]?.reject(new Error('late'));
    await allMicrotasks();
    await expect(slot.create()).resolves.toBe(view);
    expect([focuses.length, unasked]).toEqual([1, []]);
  });

  // Round two (review 1b): a focus answers only the wait that asked it.
  it('an old focus that rejects while a later create waits leaves that wait to its own focus and bound', async () => {
    const { slot, focuses, pending } = setUp();
    const first = slot.create();
    const view = new View('1');
    void slot.resolved(view);
    await first;
    view.close();
    const second = slot.create();
    focuses[0]?.reject(new Error('stale'));
    expect([await settled(second), focuses.length, pending()]).toEqual([false, 2, [7777]]);
    const next = new View('2');
    void slot.resolved(next);
    await expect(second).resolves.toBe(next);
  });

  it('the view it was answered with stays held until disposed; then the next create asks again', async () => {
    const { slot, focuses, pending } = setUp();
    const created = slot.create();
    const view = new View('1');
    void slot.resolved(view);
    await created;
    await expect(slot.create()).resolves.toBe(view);
    expect([focuses.length, view.revealed]).toEqual([1, 1]);
    view.close();
    const after = slot.create();
    expect([focuses.length, pending()]).toEqual([2, [7777]]);
    const next = new View('2');
    void slot.resolved(next);
    await expect(after).resolves.toBe(next);
  });
});

/**
 * Round two (review 1c): each declaration of the page's style that can carry a colour (color, background*,
 * border*, outline*, fill, stroke) whose value is anything but `var(--vscode-*)` (no fallback), lengths, and
 * the keywords solid, none and inherit, as `<property>: <value>`.
 */
function literalColours(html: string): string[] {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  return style
    .replaceAll(/[^{}]*\{|\}/g, ';')
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) =>
      /^(color|background[\w-]*|border[\w-]*|outline[\w-]*|fill|stroke)\s*:/.test(declaration),
    )
    .filter(
      (declaration) =>
        declaration
          .replace(/^[\w-]+\s*:/, '')
          .replaceAll(
            /var\(--vscode-[\w-]+\)|\b\d+(\.\d+)?(px|em|rem|%)?\b|\bsolid\b|\bnone\b|\binherit\b/g,
            '',
          )
          .trim() !== '',
    );
}

/** Made in each test, so the SEAT fails its tests one by one. */
function page() {
  const html = graphIdleHtml();
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
  const nonce = /<style nonce="([^"]+)">/.exec(html)?.[1] ?? '';
  return { html, csp, nonce };
}

describe('graphIdleHtml: the idle page (decision 202a)', () => {
  it("is under default-src 'none' and runs no script; its one style runs by a nonce fresh per page", () => {
    const { html, csp, nonce } = page();
    expect(nonce).not.toBe('');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    expect(csp).not.toMatch(/script-src|unsafe/);
    expect(html).not.toMatch(/<script|\son[a-z]+=/i);
    expect(html.match(/<style\b/g)).toHaveLength(1);
    expect(page().nonce).not.toBe(nonce);
  });

  it('loads nothing, and has no literal colour: only --vscode-* variables', () => {
    const { html } = page();
    expect(html).not.toMatch(/https?:|url\(|\bsrc=/);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(html).toContain('var(--vscode-');
    // Round two (review 1c): no named colour or colour function either, and no fallback inside var().
    expect(literalColours(html)).toEqual([]);
    expect(
      literalColours(
        '<style n="x">a { color: white; border: 1px solid var(--vscode-x, red) } p { margin: 0; color: var(--vscode-y) }</style>',
      ),
    ).toEqual(['color: white', 'border: 1px solid var(--vscode-x, red)']);
  });

  it('has one action, a link named Open Graph that runs cpg.openGraph', () => {
    const { html } = page();
    expect(OPEN_GRAPH).toBe('cpg.openGraph');
    expect(html.match(/\bhref="[^"]*"/g)).toEqual(['href="command:cpg.openGraph"']);
    expect(html).toMatch(/<a\b[^>]*href="command:cpg\.openGraph"[^>]*>Open Graph<\/a>/);
    expect(html).not.toMatch(/<(button|form|input|select)\b/);
  });
});
