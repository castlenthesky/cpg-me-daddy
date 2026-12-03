// The one graph panel (controller decisions 31 and 38; BMO-52: a WebviewPanel with a serializer). Panels are
// fakes; what each did is one ordered log. Expected values: decision 38 and the doc comments.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebviewTransport } from './contract';
import { GraphPanel, type PanelSurface } from './graph-panel';
import { PAGE_SCRIPT } from './panel-page';

let directory = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'graph-panel-'));
  writeFileSync(join(directory, PAGE_SCRIPT), '');
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

class FakeSurface implements PanelSurface {
  html: string | undefined;
  readonly transport: WebviewTransport = {
    cspSource: 'https://csp.example',
    post: () => undefined,
    onMessage: () => ({ dispose: () => undefined }),
  };
  private closed: (() => void)[] = [];
  private gone = false;
  readonly name: string;
  private readonly log: string[];

  constructor(name: string, log: string[]) {
    this.name = name;
    this.log = log;
  }
  /** As VS Code: a closed panel's webview can't be used. */
  asUri(path: string): string {
    if (this.gone) throw new Error('Webview is disposed');
    return `webview:${path}`;
  }
  setHtml(html: string): void {
    this.log.push(`html ${this.name}`);
    this.html = html;
  }
  reveal(): void {
    this.log.push(`reveal ${this.name}`);
  }
  idle(): void {
    this.log.push(`idle ${this.name}`);
  }
  onDidDispose(listener: () => void) {
    this.closed.push(listener);
    return { dispose: () => undefined };
  }
  /** As VS Code (ND-14: only VS Code closes a view): the listeners are called once. */
  dispose(): void {
    this.gone = true;
    this.log.push(`close ${this.name}`);
    for (const listener of this.closed.splice(0)) listener();
  }
}

function setUp() {
  const log: string[] = [];
  const made: FakeSurface[] = [];
  const panel = new GraphPanel({
    host: {
      attach: (transport) => {
        const of = [...made, restored].find((surface) => surface.transport === transport);
        log.push(`attach ${of?.name ?? '?'}`);
      },
      detach: () => log.push('detach'),
    },
    create: () => {
      const surface = new FakeSurface(String(made.length + 1), log);
      log.push(`create ${surface.name}`);
      made.push(surface);
      return surface;
    },
    directory,
  });
  const restored = new FakeSurface('R', log);
  return { log, made, panel, restored };
}

describe('show', () => {
  it('makes the panel, attached before its HTML is set', async () => {
    const { log, made, panel } = setUp();
    await panel.show();
    expect(log).toEqual(['create 1', 'attach 1', 'html 1']);
    expect(made[0]?.html).toContain(`src="webview:${join(directory, PAGE_SCRIPT)}"`);
    expect(made[0]?.html).toContain('https://csp.example');
  });

  it('reveals the one panel from then on, without a second one, new HTML or a new page', async () => {
    const { log, panel } = setUp();
    await panel.show();
    await panel.show();
    expect(log).toEqual(['create 1', 'attach 1', 'html 1', 'reveal 1']);
  });

  it('while the first is still getting its HTML: one panel', async () => {
    const { log, panel } = setUp();
    await Promise.all([panel.show(), panel.show()]);
    expect(log.filter((entry) => entry.startsWith('create') || entry.startsWith('html'))).toEqual([
      'create 1',
      'html 1',
    ]);
  });

  it('a closed panel detaches the host, and the next show makes another', async () => {
    const { log, made, panel } = setUp();
    await panel.show();
    made[0]?.dispose();
    await panel.show();
    expect(log).toEqual([
      'create 1',
      'attach 1',
      'html 1',
      'close 1',
      'detach',
      'create 2',
      'attach 2',
      'html 2',
    ]);
  });

  it('a panel closed before its HTML is ready gets none', async () => {
    const { log, made, panel } = setUp();
    const shown = panel.show();
    made[0]?.dispose();
    await shown;
    expect(log).toEqual(['create 1', 'attach 1', 'close 1', 'detach']);
    expect(made[0]?.html).toBeUndefined();
  });

  // Post-implementation (review of the diff): VS Code throws for a closed panel's webview.
  it('a panel closed at once does not fail show', async () => {
    const { made, panel } = setUp();
    const shown = panel.show();
    made[0]?.dispose();
    await expect(shown).resolves.toBeUndefined();
  });

  it('a panel closed and replaced while its HTML was made leaves the new one its own', async () => {
    const { log, made, panel } = setUp();
    const first = panel.show();
    made[0]?.dispose();
    const second = panel.show();
    await Promise.all([first, second]);
    expect(log.filter((entry) => entry.startsWith('html'))).toEqual(['html 2']);
    expect(made[1]?.html).toBeDefined();
  });

  it('a missing bundle is a page that says so, not a failure', async () => {
    rmSync(join(directory, PAGE_SCRIPT));
    const { made, panel } = setUp();
    await panel.show();
    expect(made[0]?.html).toContain('bun run compile');
  });
});

// P109 (controller decision 202c): a view VS Code resolved on its own, taken as the one panel. VS Code holds one
// graph view, so the one it resolved last is the view; the panel never leaves it blank. Expected values:
// decision 202c and adopt's doc comment.
describe('adopt', () => {
  it("takes VS Code's view, which is then the one panel, attached before its HTML is set", async () => {
    const { log, panel, restored } = setUp();
    await panel.adopt(restored);
    await panel.show();
    expect(log).toEqual(['attach R', 'html R', 'reveal R']);
    expect(restored.html).toContain(`src="webview:${join(directory, PAGE_SCRIPT)}"`);
    restored.dispose();
    await panel.show();
    expect(log.slice(3)).toEqual(['close R', 'detach', 'create 1', 'attach 1', 'html 1']);
  });

  it('with a panel already, the new view replaces it: attached, given its page; the old one closing changes nothing', async () => {
    const { log, made, panel, restored } = setUp();
    await panel.show();
    await panel.adopt(restored);
    expect(log).toEqual(['create 1', 'attach 1', 'html 1', 'attach R', 'html R']);
    expect(restored.html).toContain(`src="webview:${join(directory, PAGE_SCRIPT)}"`);
    made[0]?.dispose();
    await panel.show();
    expect(log.slice(5)).toEqual(['close 1', 'reveal R']);
  });

  it('the old one closing while the new one waits for its HTML leaves the new one its page, still attached', async () => {
    const { log, made, panel, restored } = setUp();
    await panel.show();
    const adopted = panel.adopt(restored);
    made[0]?.dispose();
    await adopted;
    expect(log.slice(3)).toEqual(['attach R', 'close 1', 'html R']);
    restored.dispose();
    expect(log.slice(6)).toEqual(['close R', 'detach']);
  });
});

// ND-14 part 2: the one surface is a WebviewView, which VS Code resolves some time after the view is focused,
// so `create` may answer later. Expected values: GraphPanelOptions.create and show's doc comments.
function deferredSetUp() {
  const log: string[] = [];
  const made: FakeSurface[] = [];
  const pending: { resolve: (s: PanelSurface) => void; reject: (e: Error) => void }[] = [];
  const panel = new GraphPanel({
    host: {
      attach: (transport) => {
        const of = made.find((surface) => surface.transport === transport);
        log.push(`attach ${of?.name ?? '?'}`);
      },
      detach: () => log.push('detach'),
    },
    create: () => {
      log.push(`create ${String(pending.length + 1)}`);
      return new Promise<PanelSurface>((resolve, reject) => pending.push({ resolve, reject }));
    },
    directory,
  });
  /** VS Code resolves the view asked for by the `n`th create. */
  const resolveView = (n: number) => {
    const surface = new FakeSurface(String(n), log);
    made.push(surface);
    pending[n - 1]?.resolve(surface);
    return surface;
  };
  return { log, made, panel, pending, resolveView };
}

describe('show, with a create that answers later (a WebviewView)', () => {
  it('attaches the view it is given before its HTML is set', async () => {
    const { log, made, panel, resolveView } = deferredSetUp();
    const shown = panel.show();
    resolveView(1);
    await shown;
    expect(log).toEqual(['create 1', 'attach 1', 'html 1']);
    expect(made[0]?.html).toContain(`src="webview:${join(directory, PAGE_SCRIPT)}"`);
  });

  it('a second show while the first create has not answered asks for no second view', async () => {
    const { log, panel, resolveView } = deferredSetUp();
    const first = panel.show();
    const second = panel.show();
    resolveView(1);
    await Promise.all([first, second]);
    expect(log.filter((entry) => !entry.startsWith('reveal'))).toEqual([
      'create 1',
      'attach 1',
      'html 1',
    ]);
  });

  it('a create that rejects rejects show with its error, and the next show asks again', async () => {
    const { log, panel, pending, resolveView } = deferredSetUp();
    const failed = panel.show();
    pending[0]?.reject(new Error('cannot focus'));
    await expect(failed).rejects.toThrow('cannot focus');
    const shown = panel.show();
    resolveView(2);
    await shown;
    expect(log).toEqual(['create 1', 'create 2', 'attach 2', 'html 2']);
  });
});
