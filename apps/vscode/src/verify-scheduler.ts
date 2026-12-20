// REAL (U3.1.1 part 2, BMO-52; U3.1.2, BMO-56; U4.2.2, BMO-132; R10): when verify runs (C-EXT OQ-5;
// controller decisions 36, 40 and 73). No clock of its own: the extension passes setTimeout, the tests a fake.

import type { VerificationReport } from '@cpg/model';

/**
 * C-EXT OQ-5 as amended by R10 (2026-12-20): an automatic run waits for this long a quiet spell after the
 * last change, not 500 ms. A verify lists and hashes every workspace file on the extension host's main
 * thread, and analyze follows each shown run, so on a save-heavy session the short debounce ran them on
 * almost every save (bet 2 of the 2026-12-13 performance research).
 */
const VERIFY_IDLE_MS = 30_000;

export interface VerifySchedulerOptions {
  /** One run: `() => host.verify(probe)`. */
  readonly verify: () => Promise<VerificationReport>;
  /** Each finished run's report, for the status bar and the diagnostics (the host posts the banner). */
  readonly onReport: (report: VerificationReport) => void;
  /** What a run, or `onReport`, threw. Later runs still happen. */
  readonly onError: (thrown: unknown) => void;
  /** Calls `callback` once after `ms`; the function it returns cancels that. */
  readonly after: (ms: number, callback: () => void) => () => void;
  /**
   * Whether a finished run's report still describes the graph held (controller decision 73): false when
   * the graph moved while it ran. Absent: every report is current.
   */
  readonly current?: (report: VerificationReport) => boolean;
}

/**
 * Runs verify one at a time:
 * - `changed` (the host's onChange) asks for a run VERIFY_IDLE_MS after the last `changed`;
 * - `now` (the `cpg.verify` command) runs at once and cancels the pending timer; the run it starts
 *   judges every change before it, so no change is owed after it;
 * - requests during a run lead to exactly one more: at the end of the run when `now` was called
 *   during it; otherwise VERIFY_IDLE_MS after the last `changed`, or at the end of the run when
 *   that is later;
 * - a run whose report is not `current` reports nothing (no onReport). When `now` requests waited on
 *   it, the next run is owed to `now` and starts when it ends (decision 73); otherwise the change that
 *   moved the graph has already asked for the next run;
 * - `setActive(false)` pauses what changes ask for (R10): the timer is cancelled and no timer is set, but
 *   a change made or pending while paused is owed. `setActive(true)` with a change owed asks for a run
 *   VERIFY_IDLE_MS later, as a change would. A run owed to a change that comes due while paused waits
 *   the same way. `now` runs whether active or not. A new scheduler is active;
 * - `dispose` cancels the timer. After it nothing starts, a run still going reports nothing, and every
 *   `now` still open resolves with undefined. The host's own dispose is what keeps that run from posting
 *   to the page.
 */
export class VerifyScheduler {
  private readonly options: VerifySchedulerOptions;
  private cancelTimer: () => void = () => undefined;
  private running = false;
  /** What asked for the one run to start when the run going ends. */
  private owedTo: 'changed' | 'now' | undefined;
  /** The `now` requests the owed run answers. */
  private readonly waiting: ((report: VerificationReport | undefined) => void)[] = [];
  private disposed = false;
  private active = true;
  /** A change asked for a run that has not started: its timer is set, or it waits for setActive(true). */
  private changeOwed = false;

  constructor(options: VerifySchedulerOptions) {
    this.options = options;
  }

  changed(): void {
    // A run owed to `now` judges this change too, and does not wait for it.
    if (this.disposed || this.owedTo === 'now') return;
    this.owedTo = undefined;
    this.changeOwed = true;
    this.cancelTimer();
    if (this.active) this.startTimer();
  }

  /** Pauses (false) or resumes (true) the runs changes ask for; see the class comment. */
  setActive(active: boolean): void {
    if (this.disposed || active === this.active) return;
    this.active = active;
    if (!active) this.cancelTimer();
    else if (this.changeOwed) this.startTimer();
  }

  private startTimer(): void {
    this.cancelTimer();
    this.cancelTimer = this.options.after(VERIFY_IDLE_MS, () => {
      this.cancelTimer = () => undefined;
      this.changeOwed = false;
      if (this.running) this.owedTo = 'changed';
      else void this.run();
    });
  }

  /**
   * Asks for a run at once. Resolves, when that run ends, with its report: the run started here or, during
   * a run, the one run this leads to, which every request made in the meantime shares (controller decision
   * 40). undefined when there is no report: the run threw, or dispose came first. Never rejects.
   */
  now(): Promise<VerificationReport | undefined> {
    if (this.disposed) return Promise.resolve(undefined);
    this.cancelTimer();
    this.changeOwed = false;
    const answer = new Promise<VerificationReport | undefined>((resolve) => {
      this.waiting.push(resolve);
    });
    if (!this.running) void this.run();
    else this.owedTo = 'now';
    return answer;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
    for (const resolve of this.waiting.splice(0)) resolve(undefined);
  }

  /** `owedTo` as it is now: `changed` and `now` set it while a run awaits, which narrowing cannot see. */
  private owed(): 'changed' | 'now' | undefined {
    return this.owedTo;
  }

  private async run(): Promise<void> {
    this.running = true;
    this.owedTo = undefined;
    const waiters = this.waiting.splice(0);
    let report: VerificationReport | undefined;
    let stale = false;
    try {
      const finished = await this.options.verify();
      if (!this.disposed) {
        if (this.options.current?.(finished) === false) {
          stale = true;
        } else {
          report = finished;
          this.options.onReport(finished);
        }
      }
    } catch (thrown) {
      if (!this.disposed) this.options.onError(thrown);
    } finally {
      this.running = false;
      if (stale && !this.disposed && waiters.length > 0) {
        this.waiting.unshift(...waiters);
        this.owedTo = 'now';
        this.changeOwed = false;
        this.cancelTimer();
      } else {
        for (const resolve of waiters) resolve(report);
      }
      if (this.owed() === 'changed' && !this.active && !this.disposed) {
        // Due while paused: it waits for setActive(true), as a change would.
        this.owedTo = undefined;
        this.changeOwed = true;
      }
      if (this.owedTo !== undefined && !this.disposed) void this.run();
    }
  }
}
