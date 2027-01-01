// REAL (U6c.1a): ChainResolver, ported from archive 21754b4:packages/cpg-generator/src/chain.ts with
// C-RESOLVE's capability parity (INV-4) and no-downgrade (INV-10) added.
import type { WorkspacePath } from '@cpg/model';
import type {
  BackendState,
  DefinitionLookup,
  ModuleQuestion,
  RefSite,
  Resolution,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import { statusRank, unresolved, weighFallback } from './resolution';

const STATE_RANK = { ready: 0, warming: 1, starting: 2, stopped: 3, degraded: 4 } as const;
const worse = (a: BackendState, b: BackendState) => (STATE_RANK[b] > STATE_RANK[a] ? b : a);
const isNoResolver = (answer: Resolution): boolean =>
  statusRank(answer.status) === 0 && answer.reason === 'no-resolver';

/**
 * Tries each link in order, so a precise link can sit in front of a cheap one without the cheap one
 * ever overruling it. Ranks are C-RESOLVE's status_rank (unresolved 0, dynamic 1, external 2,
 * ambiguous 3, resolved 4).
 *
 * Construction:
 * - INV-4, capability parity: for every link whose `capabilities.host` is `host-accelerator` and every
 *   kind in its `capabilities.kinds`, some `headless` link of this chain must declare that kind; else
 *   the constructor throws an Error whose message starts `capability-parity:`.
 * - `id` is `chain(<link ids joined by '>'>)`. `precision` is `checker` if any link's is, else the
 *   first link's, else `syntactic`.
 * - `capabilities`: extensions and kinds are the union of the links' (first-seen order, no repeats);
 *   host is `host-accelerator` if any link's is, else `headless`; maxConcurrentFiles is the links'
 *   minimum (`Infinity` with no links).
 *
 * `resolve(filePath, refs, ctx)`:
 * - Before `open`, or after `close`: rejects `workspace-not-open` (INV-6).
 * - An already-cancelled `ctx.token`: every site `unresolved` / `cancelled` from this chain's id, and
 *   no link is asked (INV-20).
 * - Otherwise each link in order is asked, with the same `ctx`, about the sites still OPEN: those with
 *   no answer yet or whose kept answer has rank <= 1. A site whose kept answer reaches rank >= 2 is
 *   never sent to a later link (INV-9). The loop ends early when no site is open, and before a link
 *   when `ctx.token` is cancelled by then (INV-20: no later link is asked).
 * - A link's answers are matched to sites by `refId`; an answer for a site not sent is ignored, a
 *   site missing from the link's answers stays as it was (it may be sent to the next link), and of
 *   several answers for one site the last counts.
 * - Keeping: a site's answer from this link replaces the kept one when there is none, or when its
 *   rank is greater, or when the ranks are equal EXCEPT that an answer whose rank is 0 and whose
 *   `reason` is `no-resolver` (any link's, not only NullResolver's) never replaces a kept answer
 *   (controller decision 127, INV-9 amended: the last inspecting open answer wins). A lower rank
 *   never replaces a kept answer (INV-10, including dynamic -> unresolved). The chain rewrites no
 *   reason (decision 122 stays in applyResolutions).
 * - Result: exactly one Resolution per ref, in ref order (INV-1): the kept answer, else
 *   `unresolved` from this chain's id with reason `cancelled` if the loop stopped on cancellation,
 *   else `no-resolver`. A kept `resolved` answer that names an import's fallback is `ambiguous`
 *   (`weighFallback`, loop 15 decision 736): this is the one place every link's answers pass.
 * - Diagnostics, over the batches of the links asked: resolverId this chain's id, the file,
 *   siteCount refs.length, degraded if any was, elapsedMs and timedOutSites summed, and backend the
 *   worst under ready < warming < starting < stopped < degraded (`ready` when no link was asked).
 *
 * `open`, `fileChanged` and `close` call every link in order, each awaited before the next.
 * `status()`: this chain's id; state the worst of the links' states under the same order (`ready`
 * with no links); restarts summed; lastError the first link's that has one.
 */
export class ChainResolver implements Resolver {
  readonly id: string;
  readonly precision: Resolver['precision'];
  readonly capabilities: ResolverCapabilities;
  private readonly links: readonly Resolver[];
  private definitions: DefinitionLookup | undefined;

  constructor(links: readonly Resolver[]) {
    this.links = [...links];
    const caps = this.links.map((l) => l.capabilities);
    const headless = new Set(caps.filter((c) => c.host === 'headless').flatMap((c) => c.kinds));
    for (const l of this.links) {
      if (l.capabilities.host !== 'host-accelerator') continue;
      const gap = l.capabilities.kinds.find((k) => !headless.has(k));
      if (gap) throw new Error(`capability-parity: ${l.id} has ${gap} without a headless link`);
    }
    this.id = `chain(${this.links.map((l) => l.id).join('>')})`;
    this.precision = this.links.some((l) => l.precision === 'checker')
      ? 'checker'
      : (this.links[0]?.precision ?? 'syntactic');
    this.capabilities = {
      extensions: [...new Set(caps.flatMap((c) => c.extensions))],
      kinds: [...new Set(caps.flatMap((c) => c.kinds))],
      host: caps.some((c) => c.host === 'host-accelerator') ? 'host-accelerator' : 'headless',
      maxConcurrentFiles: Math.min(...caps.map((c) => c.maxConcurrentFiles)),
    };
  }

  async open(workspace: ResolverWorkspace): Promise<void> {
    for (const link of this.links) await link.open(workspace);
    this.definitions = workspace.definitions;
  }

  async fileChanged(filePath: WorkspacePath, text: string | null): Promise<void> {
    for (const link of this.links) await link.fileChanged(filePath, text);
  }

  async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const { definitions } = this;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const kept = new Map<string, Resolution>();
    const diagnostics = {
      resolverId: this.id,
      filePath,
      siteCount: refs.length,
      backend: 'ready' as BackendState,
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    let pending: readonly RefSite[] = refs;
    let cancelled = ctx?.token?.isCancellationRequested === true;

    for (const link of this.links) {
      if (pending.length === 0) break;
      if (ctx?.token?.isCancellationRequested) {
        cancelled = true;
        break;
      }
      const { resolutions, diagnostics: d } = await link.resolve(filePath, pending, ctx);
      diagnostics.backend = worse(diagnostics.backend, d.backend);
      diagnostics.degraded ||= d.degraded;
      diagnostics.elapsedMs += d.elapsedMs;
      diagnostics.timedOutSites += d.timedOutSites;
      const byId = new Map(resolutions.map((r) => [r.refId, r]));
      pending = pending.filter((site) => {
        const answer = byId.get(site.id);
        let best = kept.get(site.id);
        if (
          answer &&
          (!best || (!isNoResolver(answer) && statusRank(answer.status) >= statusRank(best.status)))
        ) {
          best = answer;
          kept.set(site.id, answer);
        }
        return !best || statusRank(best.status) <= 1;
      });
    }

    const reason = cancelled ? 'cancelled' : 'no-resolver';
    return {
      resolutions: refs.map((ref) => {
        const answer = kept.get(ref.id);
        return answer === undefined
          ? unresolved(ref, this.id, reason)
          : weighFallback(ref, answer, definitions);
      }),
      diagnostics,
    };
  }

  /**
   * BMO-204 (C-RESOLVE Resolver.loads): the answer of the FIRST link, in chain order, that has `loads`
   * and whose `capabilities.extensions` include the extension of `filePath` (its text from the last
   * `.` of its last segment), asked with the same questions and `ctx`; that link's rejection is this
   * call's. No such link: an empty map. Which link answers the sites plays no part (a checker link in
   * front, with no `loads`, is passed over). Before `open` or after `close`: rejects
   * `workspace-not-open`, and no link is asked.
   */
  async loads(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>> {
    if (this.definitions === undefined) throw new Error('workspace-not-open');
    const slash = filePath.lastIndexOf('/');
    const dot = filePath.lastIndexOf('.');
    if (dot <= slash) return new Map();
    const extension = filePath.slice(dot);
    for (const link of this.links) {
      if (link.loads !== undefined && link.capabilities.extensions.includes(extension)) {
        return link.loads(filePath, questions, ctx);
      }
    }
    return new Map();
  }

  /** SEAT (sprint 15R RED): no link is told of a later round, and no batch has `again`. */
  async nextRound(): Promise<void> {}

  status(): ResolverStatus {
    const states = this.links.map((l) => l.status());
    const lastError = states.find((s) => s.lastError !== undefined)?.lastError;
    return {
      resolverId: this.id,
      state: states.reduce<BackendState>((w, s) => worse(w, s.state), 'ready'),
      restarts: states.reduce((n, s) => n + s.restarts, 0),
      ...(lastError !== undefined ? { lastError } : {}),
    };
  }

  async close(): Promise<void> {
    this.definitions = undefined;
    for (const link of this.links) await link.close();
  }
}
