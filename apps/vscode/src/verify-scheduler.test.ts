// When verify runs (C-EXT OQ-5 as amended by R10, controller decision 36). The clock is a fake: nothing
// here waits.

import type { GraphPayload, HostToWebview, VerificationReport, WebviewToHost } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { WebviewTransport } from './contract';
import { PanelGraphHost } from './graph-host';
import { VerifyScheduler, type VerifySchedulerOptions } from './verify-scheduler';

class FakeClock {
  time = 0;
  private readonly timers = new Map<symbol, { at: number; callback: () => void }>();

  readonly after = (ms: number, callback: () => void): (() => void) => {
    const key = Symbol('timer');
    this.timers.set(key, { at: this.time + ms, callback });
    return () => {
      this.timers.delete(key);
    };
  };
  get pending(): number {
    return this.timers.size;
  }
  /** Moves time on, firing what falls due in order. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, timer]) => timer.at <= end);
      const [next] = due.toSorted(([, a], [, b]) => a.at - b.at);
      if (next === undefined) break;
      this.timers.delete(next[0]);
      this.time = next[1].at;
      next[1].callback();
    }
    this.time = end;
  }
}

const noop = () => undefined;
const allMicrotasks = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

/** A scheduler whose runs end when the test says so; the run started n-th (from 1) reports seq n. */
function setUp(over: Partial<VerifySchedulerOptions> = {}) {
  const clock = new FakeClock();
  const starts: number[] = [];
  const reports: number[] = [];
  const errors: unknown[] = [];
  const going: { readonly seq: number; settle: (error?: Error) => void }[] = [];
  let overlaps = 0;
  const scheduler = new VerifyScheduler({
    verify: () =>
      new Promise<VerificationReport>((resolve, reject) => {
        starts.push(clock.time);
        if (going.length > 0) overlaps += 1;
        const seq = starts.length;
        const settle = (error?: Error) => {
          if (error !== undefined) reject(error);
          else resolve({ epoch: 1, seq, checks: [], state: 'pass' });
        };
        going.push({ seq, settle });
      }),
    onReport: (made) => reports.push(made.seq),
    onError: (thrown) => errors.push(thrown),
    after: clock.after,
    ...over,
  });
  /** Ends the run that is going, with `error` when given. */
  const end = async (error?: Error) => {
    const run = going.shift();
    if (run === undefined) throw new Error('no run is going');
    run.settle(error);
    await allMicrotasks();
  };
  return { clock, scheduler, starts, reports, errors, end, going, overlaps: () => overlaps };
}

type Step = 'changed' | 'now' | 'end' | number;

/** C-EXT OQ-5 as amended by R10 (2026-12-20): an automatic run waits 30 s after the last change. */
const IDLE = 30_000;

// Each script starts at time 0; a number moves time on; `end` ends the run that is going. Afterwards
// time moves on and every run is ended, so a run that should not happen shows up as one start too many.
describe('when a run starts', () => {
  it.each<[string, Step[], number[]]>([
    ['a change: IDLE after it, once', ['changed', IDLE - 1, 1, 'end'], [IDLE]],
    [
      'a burst: IDLE after its last change',
      ['changed', 300, 'changed', IDLE - 1, 'changed'],
      [300 + IDLE - 1 + IDLE],
    ],
    ['a change after a run: another', ['changed', IDLE, 'end', 'changed'], [IDLE, 2 * IDLE]],
    ['now: at once, in place of the pending one', ['changed', IDLE - 1, 'now', 'end'], [IDLE - 1]],
    ['now while idle, twice: two', ['now', 'end', 100, 'now'], [0, 100]],
    ['several now in a run: one more, when it ends', ['now', 'now', 'now', 70, 'end'], [0, 70]],
    ['a change in a run that ends first', ['now', 'changed', 200, 'end'], [0, IDLE]],
    [
      'changes in a run that outlasts them',
      ['now', 'changed', 'changed', IDLE + 5000, 'end'],
      [0, IDLE + 5000],
    ],
    [
      'a later change in such a run: IDLE after that one',
      ['now', 'changed', IDLE + 100, 'changed', 100, 'end'],
      [0, 2 * IDLE + 100],
    ],
    ['a change, then now, in a run', ['now', 'changed', 'now', 70, 'end'], [0, 70]],
    ['now, then a change, in a run', ['now', 'now', 'changed', 70, 'end'], [0, 70]],
    [
      'a change overdue, then now, in a run',
      ['now', 'changed', IDLE + 100, 'now', 'end'],
      [0, IDLE + 100],
    ],
    [
      'now, then a change overdue, in a run',
      ['now', 'now', 'changed', IDLE + 100, 'end'],
      [0, IDLE + 100],
    ],
    ['a change in the one more: another', ['now', 'now', 'end', 'changed', 'end'], [0, 0, IDLE]],
  ])('%s', async (_what, script, expected) => {
    const { clock, scheduler, starts, reports, end, going, overlaps } = setUp();
    /* oxlint-disable no-await-in-loop -- one step at a time */
    for (const step of script) {
      if (typeof step === 'number') clock.advance(step);
      else if (step === 'end') await end();
      else void scheduler[step]();
    }
    for (let i = 0; i < 4; i += 1) {
      clock.advance(IDLE);
      if (going.length > 0) await end();
    }
    /* oxlint-enable no-await-in-loop */
    expect(starts).toEqual(expected);
    expect(reports).toEqual(expected.map((_at, index) => index + 1));
    expect(overlaps()).toBe(0);
    expect(clock.pending).toBe(0);
  });
});

describe('a run that fails', () => {
  it('goes to onError; the run owed and later ones still happen', async () => {
    const { scheduler, end, starts, reports, errors } = setUp();
    const broken = new Error('no probe');
    void scheduler.now();
    void scheduler.now();
    await end(broken);
    expect(errors).toEqual([broken]);
    expect(starts).toHaveLength(2);
    await end();
    void scheduler.now();
    await end();
    expect(reports).toEqual([2, 3]);
    expect(errors).toHaveLength(1);
  });

  const broken = new Error('gone');
  const fail = () => {
    throw broken;
  };
  it.each([
    ['an onReport that throws', { onReport: fail }],
    ['a verify that throws before it returns', { verify: fail }],
  ])('so does %s', async (_what, over) => {
    const { scheduler, end, errors, going } = setUp(over);
    for (const expected of [1, 2]) {
      void scheduler.now();
      if (going.length > 0) await end(); // oxlint-disable-line no-await-in-loop -- one run at a time
      await allMicrotasks(); // oxlint-disable-line no-await-in-loop -- one run at a time
      expect(errors).toEqual(Array.from({ length: expected }, () => broken));
    }
  });
});

// Round two (review a7).
it('an onReport that throws does not drop the run owed', async () => {
  const { scheduler, end, starts, errors } = setUp({
    onReport: () => {
      throw new Error('gone');
    },
  });
  void scheduler.now();
  void scheduler.now();
  await end();
  expect(errors).toHaveLength(1);
  expect(starts).toHaveLength(2);
});

/** Where a request stands: 'waiting', then its report's seq, or undefined for no report. */
function watch(asked: Promise<VerificationReport | undefined>) {
  const seen: { at: unknown } = { at: 'waiting' };
  void asked.then((report) => {
    seen.at = report?.seq;
  });
  return seen;
}

// Controller decision 40 (U3.1.2): `cpg.verify` resolves with the report of the run it led to.
describe('what now resolves with', () => {
  it('the report of the run it starts, when that run ends', async () => {
    const { scheduler, end, reports } = setUp();
    const asked = watch(scheduler.now());
    await allMicrotasks();
    expect([asked.at, reports]).toEqual(['waiting', []]);
    await end();
    expect([asked.at, reports]).toEqual([1, [1]]);
  });

  it.each<[string, Step[]]>([
    ['one it started', ['now']],
    ['one a change started', ['changed', IDLE]],
    ['one a change started, with another owed to a change', ['changed', IDLE, 'changed', IDLE]],
  ])('in a run (%s): the one run it leads to, shared', async (_what, script) => {
    const { clock, scheduler, end, starts } = setUp();
    for (const step of script) {
      if (typeof step === 'number') clock.advance(step);
      else if (step !== 'end') void scheduler[step]();
    }
    const asked = [scheduler.now(), scheduler.now()].map(watch);
    scheduler.changed();
    await end();
    expect(asked.map(({ at }) => at)).toEqual(['waiting', 'waiting']);
    const late = watch(scheduler.now());
    await end();
    expect(asked.map(({ at }) => at)).toEqual([2, 2]);
    expect(late.at).toBe('waiting');
    await end();
    expect(late.at).toBe(3);
    expect(starts).toHaveLength(3);
  });

  it('in place of a pending run: the report of the run at once', async () => {
    const { clock, scheduler, end, starts } = setUp();
    scheduler.changed();
    clock.advance(IDLE - 1);
    const asked = watch(scheduler.now());
    await end();
    expect(asked.at).toBe(1);
    clock.advance(10 * IDLE);
    expect(starts).toEqual([IDLE - 1]);
  });

  it('undefined for a run that throws, whatever came before, and the report of the one owed', async () => {
    const { scheduler, end } = setUp();
    // Round two (review 1): an earlier run's report is not this one's.
    const before = watch(scheduler.now());
    await end();
    const asked = [scheduler.now(), scheduler.now()].map(watch);
    await end(new Error('no probe'));
    expect([before, ...asked].map(({ at }) => at)).toEqual([1, undefined, 'waiting']);
    await end();
    expect(asked.map(({ at }) => at)).toEqual([undefined, 3]);
  });

  it("undefined for a verify that throws before it returns, then the next one's report", async () => {
    let broken = true;
    const report: VerificationReport = { epoch: 1, seq: 7, checks: [], state: 'pass' };
    const { scheduler } = setUp({
      verify: () => {
        if (broken) throw new Error('gone');
        return Promise.resolve(report);
      },
    });
    await expect(scheduler.now()).resolves.toBeUndefined();
    broken = false;
    await expect(scheduler.now()).resolves.toBe(report);
  });

  // Post-implementation: closes sabotage survivor "a request whose owed run has no report never settles".
  it.each([
    ['throws', new Error('no probe')],
    ['is going at dispose', undefined],
  ])('undefined, not a wait without end, when the run owed %s', async (_what, error) => {
    const { scheduler, end } = setUp();
    const asked = [scheduler.now(), scheduler.now(), scheduler.now()].map(watch);
    await end();
    if (error === undefined) scheduler.dispose();
    await end(error);
    expect(asked.map(({ at }) => at)).toEqual([1, undefined, undefined]);
  });

  it('the finished report, whatever onReport throws', async () => {
    const { scheduler, end, errors } = setUp({
      onReport: () => {
        throw new Error('no status bar');
      },
    });
    const asked = watch(scheduler.now());
    await end();
    expect([asked.at, errors.length]).toEqual([1, 1]);
  });

  it.each([undefined, new Error('late')])(
    'undefined after dispose: for the run going (error: %s), for the one owed, and for a new request',
    async (error) => {
      const { scheduler, end, starts } = setUp();
      const before = watch(scheduler.now());
      await end();
      const asked = [scheduler.now(), scheduler.now()].map(watch);
      scheduler.dispose();
      const late = watch(scheduler.now());
      await end(error);
      const after = [...asked, late].map(({ at }) => at);
      expect([before.at, ...after]).toEqual([1, undefined, undefined, undefined]);
      expect(starts).toEqual([0, 0]);
    },
  );
});

describe('dispose', () => {
  it('cancels the timer, and nothing starts after it', () => {
    const { clock, scheduler, starts } = setUp();
    scheduler.changed();
    scheduler.dispose();
    expect(clock.pending).toBe(0);
    scheduler.changed();
    void scheduler.now();
    scheduler.dispose();
    clock.advance(10_000);
    expect(starts).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  // Post-implementation: closes sabotage survivor "changed after dispose sets a timer".
  it('a change after it sets no timer', () => {
    const { clock, scheduler, starts } = setUp();
    scheduler.dispose();
    scheduler.changed();
    expect(clock.pending).toBe(0);
    clock.advance(10_000);
    expect(starts).toEqual([]);
  });

  it.each([undefined, new Error('late')])(
    'a run that ends after it (error: %s) reports nothing, and the one owed never starts',
    async (error) => {
      const { scheduler, end, starts, reports, errors } = setUp();
      void scheduler.now();
      void scheduler.now();
      scheduler.dispose();
      await end(error);
      expect(starts).toEqual([0]);
      expect([reports, errors]).toEqual([[], []]);
    },
  );
});

// R10 (bet 2 of the 2026-12-13 performance research): setActive(false) pauses what changes ask for; a
// change made or pending meanwhile is owed, and setActive(true) asks for its run IDLE later. now() runs
// whatever the state.
describe('paused', () => {
  it('a change starts nothing, however long; resuming runs it IDLE later, once', async () => {
    const { clock, scheduler, starts, end } = setUp();
    scheduler.setActive(false);
    scheduler.changed();
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[], 0]);
    scheduler.setActive(true);
    clock.advance(IDLE - 1);
    expect(starts).toEqual([]);
    clock.advance(1);
    await end();
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[11 * IDLE], 0]);
  });

  it('pausing cancels the pending timer, and the change stays owed', () => {
    const { clock, scheduler, starts } = setUp();
    scheduler.changed();
    clock.advance(IDLE - 1);
    scheduler.setActive(false);
    expect(clock.pending).toBe(0);
    clock.advance(IDLE);
    scheduler.setActive(true);
    clock.advance(IDLE);
    expect(starts).toEqual([3 * IDLE - 1]);
  });

  it.each<[string, Step[]]>([
    ['nothing happened', []],
    ['the change was run', ['changed', IDLE, 'end']],
    ['now ran meanwhile', ['changed', 100, 'now', 'end']],
  ])('resuming with nothing owed starts nothing: %s', async (_what, script) => {
    const { clock, scheduler, starts, end } = setUp();
    for (const step of script) {
      if (typeof step === 'number') clock.advance(step);
      else if (step === 'end') await end(); // oxlint-disable-line no-await-in-loop -- one step at a time
      else void scheduler[step]();
    }
    const before = starts.length;
    scheduler.setActive(false);
    scheduler.setActive(true);
    clock.advance(10 * IDLE);
    expect([starts.length - before, clock.pending]).toEqual([0, 0]);
  });

  it('now runs at once while paused, and judges the change owed', async () => {
    const { clock, scheduler, starts, end, reports } = setUp();
    scheduler.setActive(false);
    scheduler.changed();
    const answer = watch(scheduler.now());
    await end();
    scheduler.setActive(true);
    clock.advance(10 * IDLE);
    expect([answer.at, reports, starts, clock.pending]).toEqual([1, [1], [0], 0]);
  });

  it('resuming while active does not restart the wait', () => {
    const { clock, scheduler, starts } = setUp();
    scheduler.changed();
    clock.advance(IDLE - 100);
    scheduler.setActive(true);
    clock.advance(100);
    expect(starts).toEqual([IDLE]);
  });

  it('a run owed to a change that came due in a run waits, when paused, until resumed', async () => {
    const { clock, scheduler, starts, end } = setUp();
    void scheduler.now();
    scheduler.changed();
    clock.advance(IDLE);
    scheduler.setActive(false);
    await end();
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[0], 0]);
    scheduler.setActive(true);
    clock.advance(IDLE - 1);
    expect(starts).toEqual([0]);
    clock.advance(1);
    expect(starts).toEqual([0, 12 * IDLE]);
  });

  it("a stale run's now() still gets its run at once while paused", async () => {
    const { scheduler, starts, end } = setUp({ current: staleRuns });
    scheduler.setActive(false);
    const answer = watch(scheduler.now());
    scheduler.changed();
    await end();
    expect([answer.at, starts]).toEqual(['waiting', [0, 0]]);
    await end();
    expect(answer.at).toBe(2);
  });

  // Round two (review): the cases a run in flight makes.
  it('now() in a run takes the change made in that run: resuming owes nothing', async () => {
    const { clock, scheduler, starts, end } = setUp();
    void scheduler.now();
    scheduler.changed();
    void scheduler.now();
    scheduler.setActive(false);
    await end();
    await end();
    scheduler.setActive(true);
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[0, 0], 0]);
  });

  it('a change in a run while paused sets no timer; resuming in that run asks IDLE after the resume', async () => {
    const { clock, scheduler, starts, end } = setUp();
    scheduler.setActive(false);
    void scheduler.now();
    scheduler.changed();
    expect(clock.pending).toBe(0);
    clock.advance(100);
    scheduler.setActive(true);
    clock.advance(100);
    await end();
    expect(starts).toEqual([0]);
    clock.advance(IDLE - 101);
    expect(starts).toEqual([0]);
    clock.advance(1);
    expect(starts).toEqual([0, 100 + IDLE]);
  });

  it('a pause and a resume in a run leave the run owed to a change that came due: it starts at the end', async () => {
    const { clock, scheduler, starts, end } = setUp();
    void scheduler.now();
    scheduler.changed();
    clock.advance(IDLE);
    scheduler.setActive(false);
    scheduler.setActive(true);
    await end();
    expect(starts).toEqual([0, IDLE]);
  });

  it('a stale run with no now() waiting, while paused: the change owed waits for the resume', async () => {
    const { clock, scheduler, starts, end, reports } = setUp({ current: staleRuns });
    scheduler.changed();
    clock.advance(IDLE);
    scheduler.changed();
    scheduler.setActive(false);
    await end();
    clock.advance(10 * IDLE);
    expect([starts, reports, clock.pending]).toEqual([[IDLE], [], 0]);
    scheduler.setActive(true);
    clock.advance(IDLE);
    expect(starts).toEqual([IDLE, 12 * IDLE]);
  });

  it('resuming after dispose starts nothing', () => {
    const { clock, scheduler, starts } = setUp();
    scheduler.setActive(false);
    scheduler.changed();
    scheduler.dispose();
    scheduler.setActive(true);
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[], 0]);
  });
});

// Controller decision 73 (U4.2.2, BMO-85): a run whose graph moved while it ran. In each case the change
// that moved it is a `changed`, as the host's onChange makes one. The runs here report seq 1, 2, ...
/** Runs 1 and 3 are stale; the others are current. */
const staleRuns = (report: VerificationReport) => report.seq !== 1 && report.seq !== 3;
describe('a run that is no longer current', () => {
  // R10: the run the change asked for may be IDLE away or paused, so a now() does not wait for it.
  it('reports nothing, and its now() gets the next run, at once, which judges the change too', async () => {
    const asked: number[] = [];
    const { clock, scheduler, end, reports, starts } = setUp({
      current: (report) => {
        asked.push(report.seq);
        return staleRuns(report);
      },
    });
    const answer = watch(scheduler.now());
    scheduler.changed();
    await end();
    expect([answer.at, reports, asked, starts]).toEqual(['waiting', [], [1], [0, 0]]);
    await end();
    expect([answer.at, reports, asked, starts]).toEqual([2, [2], [1, 2], [0, 0]]);
    clock.advance(10 * IDLE);
    expect([starts, clock.pending]).toEqual([[0, 0], 0]);
  });

  it('shares the run owed to a now() asked during it, at once, and gets another at once if that one is stale too', async () => {
    const { clock, scheduler, end, reports, starts, errors } = setUp({ current: staleRuns });
    const first = watch(scheduler.now());
    scheduler.changed();
    const during = watch(scheduler.now());
    await end();
    expect([first.at, during.at, starts]).toEqual(['waiting', 'waiting', [0, 0]]);
    const late = watch(scheduler.now());
    await end();
    expect([first.at, during.at, late.at, reports]).toEqual([2, 2, 'waiting', [2]]);
    scheduler.changed();
    await end();
    expect([late.at, reports, starts]).toEqual(['waiting', [2], [0, 0, 0, 0]]);
    // The next run throws: what waited gets undefined, as from any run that throws.
    await end(new Error('no probe'));
    expect([late.at, errors.length, starts, clock.pending]).toEqual([
      undefined,
      1,
      [0, 0, 0, 0],
      0,
    ]);
  });

  // Round two (R11): a debounced run, with no now() waiting.
  it('a run a change started that turns stale reports nothing; the change during it starts the next', async () => {
    const { clock, scheduler, end, reports, starts } = setUp({ current: staleRuns });
    scheduler.changed();
    clock.advance(IDLE);
    scheduler.changed();
    await end();
    expect([reports, starts]).toEqual([[], [IDLE]]);
    clock.advance(IDLE);
    await end();
    expect([reports, starts]).toEqual([[2], [IDLE, 2 * IDLE]]);
  });

  it('dispose answers what waits on a stale run with undefined, when the run after it ends', async () => {
    const { scheduler, end, reports, starts } = setUp({ current: staleRuns });
    const answer = watch(scheduler.now());
    scheduler.changed();
    await end();
    expect(answer.at).toBe('waiting');
    scheduler.dispose();
    await end();
    expect([answer.at, reports, starts]).toEqual([undefined, [], [0, 0]]);
  });
});

// The page here answers as apps/inspector/src/graph-app.ts does: a render-report per graph it draws and
// nothing for a verification (pinned there by "writes the latest verify report into the banner and
// posts nothing").
describe('with a host and a page (decision 36)', () => {
  class Page implements WebviewTransport {
    readonly cspSource = 'vscode-webview:';
    readonly heard: string[] = [];
    private handler: (message: unknown) => void = noop;

    post(message: HostToWebview): void {
      this.heard.push(message.type);
      if (message.type !== 'graph') return;
      const { epoch, seq } = message;
      const nodes = message.payload.nodes.length;
      const counts = { payloadNodeCount: nodes, renderedNodeCount: nodes, renderedEdgeCount: 0 };
      const drawn = { ...counts, duplicateEdges: 0, droppedNodeIds: [], frameMs: 1 };
      this.handler({ type: 'render-report', epoch, seq, report: drawn });
    }
    onMessage(handler: (message: unknown) => void) {
      this.handler = handler;
      return { dispose: noop };
    }
    ready(): void {
      this.handler({ type: 'ready', protocol: 1 });
    }
  }

  const P: GraphPayload = { seq: -1, nodes: [{ id: 'dir:.', type: 'DIRECTORY' }], edges: [] };

  function wired() {
    const clock = new FakeClock();
    const verified: (string | undefined)[] = [];
    const probe = { listFiles: async () => [], digest: async () => undefined };
    const scheduler = new VerifyScheduler({
      verify: () => host.verify(probe),
      onReport: ({ checks }) =>
        verified.push(checks.find((check) => check.id === 'render-reconciliation')?.state),
      onError: (thrown) => {
        throw thrown;
      },
      after: clock.after,
    });
    const host = new PanelGraphHost({
      theme: { kind: 'dark', nodeColors: {}, defaultNodeColor: 'x' },
      parse: (message) => message as WebviewToHost, // oxlint-disable-line typescript/no-unsafe-type-assertion -- the fake page sends only WebviewToHost
      opener: { open: async () => undefined },
      onReveal: noop,
      onChange: () => scheduler.changed(),
    });
    const page = new Page();
    host.attach(page);
    const quiet = async (ms: number) => {
      clock.advance(ms);
      await allMicrotasks();
    };
    return { host, page, verified, quiet, clock };
  }

  it('a drawn graph is verified once, with its render-report, and that does not loop', async () => {
    const { host, page, verified, quiet, clock } = wired();
    page.ready();
    await host.onSnapshot(P, { seq: -1, cause: 'initial' });
    for (let i = 0; i < 20; i += 1) await quiet(IDLE / 10); // oxlint-disable-line no-await-in-loop -- one step at a time
    expect(verified).toEqual(['pass']);
    expect(page.heard).toEqual(['theme', 'graph', 'verification']);
    expect(clock.pending).toBe(0);
  });

  it('a page that draws late is verified again: without its report it was unavailable', async () => {
    const { host, page, verified, quiet } = wired();
    await host.onSnapshot(P, { seq: -1, cause: 'initial' });
    await quiet(IDLE);
    page.ready();
    await quiet(IDLE - 1);
    expect(verified).toEqual(['unavailable']);
    await quiet(1);
    expect(verified).toEqual(['unavailable', 'pass']);
    expect(page.heard).toEqual(['theme', 'graph', 'verification']);
  });
});
