// REAL (U3.1.1 part 4, BMO-52): the one graph panel (controller decision 38). Plain node: a panel is a
// PanelSurface, which adapters/webview-transport.ts makes from VS Code's WebviewView (ND-14 part 2). P109
// (controller decision 202c): `adopt` takes a view VS Code resolved on its own.

import { join } from 'node:path';
import type { Disposable, GraphHost, WebviewTransport } from './contract';
import { PAGE_SCRIPT, panelHtml } from './panel-page';

/**
 * One graph view as GraphPanel uses it (ND-14: VS Code's cpg.graph WebviewView). Only VS Code closes it: an
 * extension cannot close a view.
 */
export interface PanelSurface {
  readonly transport: WebviewTransport;
  /** A local file's URI as this webview may load it. */
  asUri(path: string): string;
  /** Sets the graph page, under its own options: scripts on, the page bundle's directory its one local root. */
  setHtml(html: string): void;
  /**
   * Shows the idle page instead (controller decision 202a): script-free, loading nothing, its one action a
   * link that runs cpg.openGraph. setHtml puts the graph page back.
   */
  idle(): void;
  /** Brings the panel to the front. */
  reveal(): void;
  /** `listener` is called once, when VS Code disposes the view. */
  onDidDispose(listener: () => void): Disposable;
}

export interface GraphPanelOptions {
  readonly host: Pick<GraphHost, 'attach' | 'detach'>;
  /**
   * The view, or a promise of it: GraphViewSlot.create (graph-view.ts) answers with the view VS Code holds,
   * or waits for the one it resolves next. A rejection rejects show, and the next show asks again.
   */
  readonly create: () => PanelSurface | Promise<PanelSurface>;
  /** Where the page bundle is: pageDirectory(). */
  readonly directory: string;
}

/**
 * At most one panel at a time, attached to the host from before its HTML is set (its page's `ready`
 * comes after) until it is closed or replaced (adopt). A panel closed before its HTML is ready gets none.
 * Closing the current panel detaches the host and nothing else: the next `show` asks create again.
 */
export class GraphPanel {
  private readonly options: GraphPanelOptions;
  private current: PanelSurface | undefined;
  /** A show waiting for create's answer; a second show waits for the same one. */
  private creating: Promise<void> | undefined;

  constructor(options: GraphPanelOptions) {
    this.options = options;
  }

  /** Reveals the panel, or makes it. Resolves when a panel it made has its HTML (panelHtml). */
  async show(): Promise<void> {
    if (this.current !== undefined) {
      this.current.reveal();
      return;
    }
    if (this.creating !== undefined) {
      await this.creating;
      return;
    }
    const made = this.options.create();
    if (!(made instanceof Promise)) {
      await this.take(made);
      return;
    }
    this.creating = made.then(
      (surface) => {
        this.creating = undefined;
        return this.take(surface);
      },
      (error: unknown) => {
        this.creating = undefined;
        throw error;
      },
    );
    await this.creating;
  }

  /**
   * Takes a view VS Code resolved on its own as the one panel, as show takes the one create answers:
   * attached from before its HTML is set (controller decision 202c). With a panel current, the new view
   * replaces it: VS Code holds one graph view, so the view it resolved last is the view, and the host leaves
   * the old one for it (attach replaces). The old one's close then changes nothing. No view is left blank.
   */
  async adopt(surface: PanelSurface): Promise<void> {
    await this.take(surface);
  }

  private async take(surface: PanelSurface): Promise<void> {
    this.current = surface;
    surface.onDidDispose(() => {
      if (this.current !== surface) return;
      this.current = undefined;
      this.options.host.detach();
    });
    this.options.host.attach(surface.transport);
    const { directory } = this.options;
    // Asked for now: a panel closed during the await can't answer any more.
    const script = surface.asUri(join(directory, PAGE_SCRIPT));
    const { cspSource } = surface.transport;
    const html = await panelHtml({ directory, asUri: () => script, cspSource });
    if (this.current === surface) surface.setHtml(html);
  }
}
