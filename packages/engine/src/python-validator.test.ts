// BMO-191 (sprint PV1a; controller decision 348d Q1): the validator's workers, through a scripted
// ProcessHost and manual timers, so every path is pinned on any machine: a missing interpreter, a
// worker that crashes, hangs, answers garbage or is not the CPython asked for. Expected values (the
// spawn line, the request, every reason text, the budgets) come from createPythonValidator's doc
// comment and decision 348d, never from running the code.

import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import type { TimerApi } from '@cpg/watch';
import { describe, expect, it } from 'vitest';
import {
  CHECK_BUDGET_MS,
  createPythonValidator,
  MAX_FAILURES,
  START_BUDGET_MS,
  WORKER_SOURCE,
  type CheckOutcome,
  type LocatePython,
  type PythonLocation,
} from './python-validity';
import type { PythonRelease } from './python-versions';

const CWD = '/outside/the/workspace';
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

interface FakeProc {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  /** Everything written to stdin, decoded. */
  stdin: string;
  killed: boolean;
  exited: boolean;
  /** Writes `text` to stdout as one chunk. */
  out(text: string): void;
  /** Writes raw bytes to stdout as one chunk (round two: a character split across chunks). */
  outBytes(bytes: Uint8Array): void;
  exit(code: number | null): void;
  /** The requests written so far, parsed. */
  requests(): { id: unknown; src: unknown }[];
  /** Answers the newest request with `body` (its id added). */
  answer(body: Readonly<Record<string, unknown>>): void;
}

/** A host whose children do nothing until the test speaks for them. kill() exits with null, later. */
function fakeHost() {
  const procs: FakeProc[] = [];
  const host: ProcessHost = {
    spawn(command, args, options) {
      const stdoutListeners: ((chunk: Uint8Array) => void)[] = [];
      const exitListeners: ((code: number | null) => void)[] = [];
      const proc: FakeProc = {
        command,
        args,
        cwd: options?.cwd,
        stdin: '',
        killed: false,
        exited: false,
        out(text) {
          for (const l of stdoutListeners) l(enc(text));
        },
        outBytes(bytes) {
          for (const l of stdoutListeners) l(bytes);
        },
        exit(code) {
          if (proc.exited) return;
          proc.exited = true;
          for (const l of exitListeners) l(code);
        },
        requests() {
          return proc.stdin
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => {
              const parsed: unknown = JSON.parse(line);
              if (typeof parsed !== 'object' || parsed === null) throw new Error(line);
              return { id: Reflect.get(parsed, 'id'), src: Reflect.get(parsed, 'src') };
            });
        },
        answer(body) {
          const last = proc.requests().at(-1);
          if (last === undefined) throw new Error('no request to answer');
          proc.out(`${JSON.stringify({ id: last.id, ...body })}\n`);
        },
      };
      const handle: SubprocessHandle = {
        write(chunk) {
          proc.stdin += new TextDecoder().decode(chunk);
        },
        onStdout(listener) {
          stdoutListeners.push(listener);
        },
        onExit(listener) {
          exitListeners.push(listener);
        },
        kill() {
          proc.killed = true;
          queueMicrotask(() => proc.exit(null));
        },
      };
      procs.push(proc);
      return handle;
    },
  };
  return { host, procs };
}

/** Timers the test advances by hand. */
function manualTimers() {
  let now = 0;
  let next = 1;
  const timersDue = new Map<number, { at: number; fn: () => void }>();
  const timers: TimerApi = {
    setTimeout(fn, ms) {
      const id = next++;
      timersDue.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      if (typeof handle === 'number') timersDue.delete(handle);
    },
  };
  return {
    timers,
    async advance(ms: number): Promise<void> {
      now += ms;
      for (;;) {
        const due = [...timersDue.entries()]
          .filter(([, t]) => t.at <= now)
          .toSorted(([, a], [, b]) => a.at - b.at);
        const first = due[0];
        if (first === undefined) break;
        timersDue.delete(first[0]);
        first[1].fn();
        // oxlint-disable-next-line no-await-in-loop -- let each firing settle before the next
        await flush();
      }
    },
  };
}

const found = (command: string): PythonLocation => ({ kind: 'found', command });
const READY = (release: string, impl = 'cpython'): string =>
  `${JSON.stringify({ ready: release, impl })}\n`;

/** A validator whose locate answers `table` (a release it lacks is unavailable), counting calls. */
function setup(
  table: Partial<Record<PythonRelease, PythonLocation>> = { '3.12': found('/py312') },
) {
  const { host, procs } = fakeHost();
  const t = manualTimers();
  const located: PythonRelease[] = [];
  const locate: LocatePython = (release) => {
    located.push(release);
    return Promise.resolve(
      table[release] ?? { kind: 'unavailable', reason: `no CPython ${release} found` },
    );
  };
  const validator = createPythonValidator({ locate, host, cwd: CWD, timers: t.timers });
  return { validator, procs, located, ...t };
}

/** A check whose outcome the test reads later; `settled` says whether it has one. */
function pending(p: Promise<CheckOutcome>) {
  let outcome: CheckOutcome | undefined;
  void p.then((o) => (outcome = o));
  return {
    get settled(): boolean {
      return outcome !== undefined;
    },
    get outcome(): CheckOutcome | undefined {
      return outcome;
    },
  };
}

const unchecked = (reason: string): CheckOutcome => ({ kind: 'unchecked', reason });

describe('the budgets (decision 348d Q1)', () => {
  it('2000 ms a file, 10000 ms to start, 3 failures', () => {
    expect([CHECK_BUDGET_MS, START_BUDGET_MS, MAX_FAILURES]).toEqual([2000, 10_000, 3]);
  });
});

describe('a worker: spawned isolated, outside the workspace, one file at a time', () => {
  it('spawns `<command> -I -S -c WORKER_SOURCE` in the given cwd, and asks locate once', async () => {
    const s = setup();
    const c = pending(s.validator.check('3.12', enc('x = 1\n')));
    await flush();
    expect(s.procs.map((p) => [p.command, p.args, p.cwd])).toEqual([
      ['/py312', ['-I', '-S', '-c', WORKER_SOURCE], CWD],
    ]);
    expect(s.located).toEqual(['3.12']);
    s.procs[0]?.out(READY('3.12'));
    await flush();
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(c.outcome).toEqual({ kind: 'accepted' });
  });

  it('a request is one line: a fresh integer id and the bytes in base64, any bytes', async () => {
    const s = setup();
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x0a, 0x78, 0xe9]);
    const c1 = pending(s.validator.check('3.12', bytes));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    expect(s.procs[0]?.stdin.endsWith('\n')).toBe(true);
    const [r1] = s.procs[0]?.requests() ?? [];
    expect(r1?.src).toBe(Buffer.from(bytes).toString('base64'));
    expect(Number.isInteger(r1?.id)).toBe(true);
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(c1.settled).toBe(true);
    const c2 = pending(s.validator.check('3.12', enc('y\n')));
    await flush();
    const requests = s.procs[0]?.requests() ?? [];
    expect(requests).toHaveLength(2);
    expect(requests[1]?.id).not.toBe(requests[0]?.id);
    expect(requests[1]?.src).toBe(Buffer.from('y\n').toString('base64'));
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(c2.outcome).toEqual({ kind: 'accepted' });
    // One worker served both.
    expect(s.procs).toHaveLength(1);
  });

  it("a rejection carries CPython's type, message, line and column", async () => {
    const s = setup();
    const c = pending(s.validator.check('3.12', enc('x\n    y\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    s.procs[0]?.answer({
      ok: false,
      type: 'IndentationError',
      msg: 'unexpected indent é',
      line: 2,
      col: 3,
    });
    await flush();
    expect(c.outcome).toEqual({
      kind: 'rejected',
      line: 2,
      column: 3,
      type: 'IndentationError',
      message: 'unexpected indent é',
    });
  });

  it('checks at one release go one at a time, in call order; locate is asked once', async () => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    const b = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    expect(s.procs[0]?.requests().map((r) => r.src)).toEqual([
      Buffer.from('a\n').toString('base64'),
    ]);
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect([a.outcome, b.settled]).toEqual([{ kind: 'accepted' }, false]);
    expect(s.procs[0]?.requests().map((r) => r.src)).toEqual([
      Buffer.from('a\n').toString('base64'),
      Buffer.from('b\n').toString('base64'),
    ]);
    s.procs[0]?.answer({ ok: false, type: 'SyntaxError', msg: 'm', line: 1, col: 0 });
    await flush();
    expect(b.outcome).toEqual({
      kind: 'rejected',
      line: 1,
      column: 0,
      type: 'SyntaxError',
      message: 'm',
    });
    expect(s.located).toEqual(['3.12']);
    expect(s.procs).toHaveLength(1);
  });

  it('releases run in parallel: one worker each, both started before either answers', async () => {
    const s = setup({ '3.11': found('/py311'), '3.12': found('/py312') });
    void s.validator.check('3.11', enc('a\n'));
    void s.validator.check('3.12', enc('a\n'));
    await flush();
    expect(s.procs.map((p) => p.command).toSorted()).toEqual(['/py311', '/py312']);
  });

  it('stdout is read as lines across chunks: a line split in three, the ready line split in two', async () => {
    const s = setup();
    const c = pending(s.validator.check('3.12', enc('x\n')));
    await flush();
    const ready = READY('3.12');
    s.procs[0]?.out(ready.slice(0, 5));
    await flush();
    s.procs[0]?.out(ready.slice(5));
    await flush();
    const id = s.procs[0]?.requests()[0]?.id;
    const line = `${JSON.stringify({ id, ok: false, type: 'SyntaxError', msg: 'xé', line: 3, col: 1 })}\n`;
    s.procs[0]?.out(line.slice(0, 7));
    await flush();
    expect(c.settled).toBe(false);
    s.procs[0]?.out(line.slice(7, 20));
    s.procs[0]?.out(line.slice(20));
    await flush();
    expect(c.outcome).toEqual({
      kind: 'rejected',
      line: 3,
      column: 1,
      type: 'SyntaxError',
      message: 'xé',
    });
  });

  it('locations() holds what locate answered for each release asked', async () => {
    const s = setup({ '3.12': found('/py312') });
    void s.validator.check('3.12', enc('a\n'));
    const missing = await s.validator.check('3.11', enc('a\n'));
    await flush();
    expect(missing).toEqual(unchecked('no CPython 3.11 found'));
    expect(new Map(s.validator.locations())).toEqual(
      new Map<PythonRelease, PythonLocation>([
        ['3.12', found('/py312')],
        ['3.11', { kind: 'unavailable', reason: 'no CPython 3.11 found' }],
      ]),
    );
  });
});

describe('a release with no interpreter (decision 348d Q2)', () => {
  it('every check is unchecked with the reason; nothing is spawned; locate is asked once', async () => {
    const s = setup({});
    const outcomes = await Promise.all([
      s.validator.check('3.13', enc('a\n')),
      s.validator.check('3.13', enc('b\n')),
    ]);
    const later = await s.validator.check('3.13', enc('c\n'));
    expect([...outcomes, later]).toEqual([
      unchecked('no CPython 3.13 found'),
      unchecked('no CPython 3.13 found'),
      unchecked('no CPython 3.13 found'),
    ]);
    expect(s.procs).toEqual([]);
    expect(s.located).toEqual(['3.13']);
  });

  it('a locate that rejects counts as unavailable, with its message', async () => {
    const { host, procs } = fakeHost();
    const validator = createPythonValidator({
      locate: () => Promise.reject(new Error('uv crashed')),
      host,
      cwd: CWD,
      timers: manualTimers().timers,
    });
    expect(await validator.check('3.12', enc('a\n'))).toEqual(unchecked('uv crashed'));
    expect(procs).toEqual([]);
  });
});

describe('a worker that does not start right: the release is given up (decision 348d Q1)', () => {
  it.each([
    [
      'exits before its ready line',
      (p: FakeProc) => p.exit(1),
      '/py312 did not start (exit 1)',
      null,
    ],
    [
      'is killed before its ready line',
      (p: FakeProc) => p.exit(null),
      '/py312 did not start (a signal)',
      null,
    ],
    [
      'reports another release',
      (p: FakeProc) => p.out(READY('3.11')),
      '/py312 is not CPython 3.12 (it reports cpython 3.11)',
      true,
    ],
    [
      'reports another implementation',
      (p: FakeProc) => p.out(READY('3.12', 'pypy')),
      '/py312 is not CPython 3.12 (it reports pypy 3.12)',
      true,
    ],
    [
      'prints something else first',
      (p: FakeProc) => p.out('Python 3.12.3\n'),
      '/py312 gave an unreadable first line',
      true,
    ],
    [
      'reports its release as a number',
      (p: FakeProc) => p.out('{"ready": 3.12, "impl": "cpython"}\n'),
      '/py312 gave an unreadable first line',
      true,
    ],
  ] as const)('a worker that %s', async (_label, act, reason, killed) => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    const b = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    const proc = s.procs[0];
    if (proc === undefined) throw new Error('no spawn');
    act(proc);
    await flush();
    expect([a.outcome, b.outcome]).toEqual([unchecked(reason), unchecked(reason)]);
    // A worker that answered wrongly is killed; one that exited needs no kill (null: not asserted).
    expect(killed === null ? null : proc.killed).toBe(killed);
    // Never spawned again, whatever comes later.
    expect(await s.validator.check('3.12', enc('c\n'))).toEqual(unchecked(reason));
    expect(s.procs).toHaveLength(1);
  });

  it('no ready line within 10000 ms: killed, and the release is given up', async () => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    await flush();
    await s.advance(START_BUDGET_MS - 1);
    expect(a.settled).toBe(false);
    await s.advance(1);
    expect(a.outcome).toEqual(unchecked('/py312 did not answer within 10000 ms'));
    expect(s.procs[0]?.killed).toBe(true);
    expect(await s.validator.check('3.12', enc('b\n'))).toEqual(
      unchecked('/py312 did not answer within 10000 ms'),
    );
    expect(s.procs).toHaveLength(1);
  });
});

/** A 3.12 worker that has started and holds one file. */
async function started() {
  const s = setup();
  const c = pending(s.validator.check('3.12', enc('a\n')));
  await flush();
  s.procs[0]?.out(READY('3.12'));
  await flush();
  return { s, c };
}

describe('a worker that fails on a file: that file is unchecked, the run goes on (decision 348d Q1)', () => {
  it('no answer within 2000 ms of the request: timed out, and the worker is killed', async () => {
    const { s, c } = await started();
    await s.advance(CHECK_BUDGET_MS - 1);
    expect(c.settled).toBe(false);
    await s.advance(1);
    expect(c.outcome).toEqual(unchecked('CPython 3.12 timed out after 2000 ms'));
    expect(s.procs[0]?.killed).toBe(true);
  });

  it.each([
    [1, 'the CPython 3.12 checker exited (code 1)'],
    [null, 'the CPython 3.12 checker exited (a signal)'],
  ] as const)('the worker exits (%s) while it holds the file', async (code, reason) => {
    const { s, c } = await started();
    s.procs[0]?.exit(code);
    await flush();
    expect(c.outcome).toEqual(unchecked(reason));
  });

  it.each([
    ['not JSON', 'Traceback (most recent call last):\n'],
    ['another id', '{"id": -7, "ok": true}\n'],
    ['no ok', '{"id": ID}\n'],
    ['ok not a boolean', '{"id": ID, "ok": "yes"}\n'],
    ['no type', '{"id": ID, "ok": false, "msg": "m", "line": 1, "col": 0}\n'],
    [
      'msg not a string',
      '{"id": ID, "ok": false, "type": "SyntaxError", "msg": 1, "line": 1, "col": 0}\n',
    ],
    ['line 0', '{"id": ID, "ok": false, "type": "SyntaxError", "msg": "m", "line": 0, "col": 0}\n'],
    [
      'line not an integer',
      '{"id": ID, "ok": false, "type": "SyntaxError", "msg": "m", "line": 1.5, "col": 0}\n',
    ],
    [
      'col below 0',
      '{"id": ID, "ok": false, "type": "SyntaxError", "msg": "m", "line": 1, "col": -1}\n',
    ],
    ['col missing', '{"id": ID, "ok": false, "type": "SyntaxError", "msg": "m", "line": 1}\n'],
  ])(
    'an unreadable answer (%s) is a failure: unchecked, and the worker is killed',
    async (_label, text) => {
      const { s, c } = await started();
      const id = String(s.procs[0]?.requests()[0]?.id);
      s.procs[0]?.out(text.replace('ID', id));
      await flush();
      expect(c.outcome).toEqual(unchecked('the CPython 3.12 checker gave an unreadable answer'));
      expect(s.procs[0]?.killed).toBe(true);
    },
  );

  it('the next check starts a new worker, the same way; locate is not asked again', async () => {
    const { s, c } = await started();
    s.procs[0]?.exit(1);
    await flush();
    expect(c.settled).toBe(true);
    const next = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    expect(s.procs).toHaveLength(2);
    expect([s.procs[1]?.command, s.procs[1]?.args, s.procs[1]?.cwd]).toEqual([
      '/py312',
      ['-I', '-S', '-c', WORKER_SOURCE],
      CWD,
    ]);
    s.procs[1]?.out(READY('3.12'));
    await flush();
    s.procs[1]?.answer({ ok: true });
    await flush();
    expect(next.outcome).toEqual({ kind: 'accepted' });
    expect(s.located).toEqual(['3.12']);
  });

  it('the queued check after a failure goes to the new worker', async () => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    const b = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    s.procs[0]?.exit(1);
    await flush();
    expect([a.outcome, b.settled]).toEqual([
      unchecked('the CPython 3.12 checker exited (code 1)'),
      false,
    ]);
    expect(s.procs).toHaveLength(2);
    s.procs[1]?.out(READY('3.12'));
    await flush();
    expect(s.procs[1]?.requests().map((r) => r.src)).toEqual([
      Buffer.from('b\n').toString('base64'),
    ]);
    s.procs[1]?.answer({ ok: true });
    await flush();
    expect(b.outcome).toEqual({ kind: 'accepted' });
  });

  it('after 3 failures, a success between them included, the release is given up: nothing more is spawned', async () => {
    const s = setup();
    const crash = async (n: number): Promise<CheckOutcome | undefined> => {
      const c = pending(s.validator.check('3.12', enc(`crash${n}\n`)));
      await flush();
      s.procs.at(-1)?.out(READY('3.12'));
      await flush();
      s.procs.at(-1)?.exit(1);
      await flush();
      return c.outcome;
    };
    expect(await crash(1)).toEqual(unchecked('the CPython 3.12 checker exited (code 1)'));
    // A success on the second worker does not reset the count.
    const ok = pending(s.validator.check('3.12', enc('fine\n')));
    await flush();
    s.procs.at(-1)?.out(READY('3.12'));
    await flush();
    s.procs.at(-1)?.answer({ ok: true });
    await flush();
    expect(ok.outcome).toEqual({ kind: 'accepted' });
    // The second worker crashes on the next file (it is already started).
    const second = pending(s.validator.check('3.12', enc('crash2\n')));
    await flush();
    s.procs.at(-1)?.exit(1);
    await flush();
    expect(second.outcome).toEqual(unchecked('the CPython 3.12 checker exited (code 1)'));
    expect(await crash(3)).toEqual(unchecked('the CPython 3.12 checker exited (code 1)'));
    expect(s.procs).toHaveLength(3);
    const gaveUp = unchecked('the CPython 3.12 checker failed 3 times');
    expect(await s.validator.check('3.12', enc('d\n'))).toEqual(gaveUp);
    expect(await s.validator.check('3.12', enc('e\n'))).toEqual(gaveUp);
    expect(s.procs).toHaveLength(3);
  });

  it('a failure at one release leaves another release alone', async () => {
    const s = setup({ '3.11': found('/py311'), '3.12': found('/py312') });
    const a = pending(s.validator.check('3.11', enc('a\n')));
    const b = pending(s.validator.check('3.12', enc('a\n')));
    await flush();
    const p311 = s.procs.find((p) => p.command === '/py311');
    const p312 = s.procs.find((p) => p.command === '/py312');
    p311?.out(READY('3.11'));
    p312?.out(READY('3.12'));
    await flush();
    p311?.exit(1);
    await flush();
    p312?.answer({ ok: true });
    await flush();
    expect([a.outcome, b.outcome]).toEqual([
      unchecked('the CPython 3.11 checker exited (code 1)'),
      { kind: 'accepted' },
    ]);
    expect(p312?.killed).toBe(false);
  });
});

describe('dispose', () => {
  it('kills every live worker; the check in flight and every later one is stopped, and nothing is spawned', async () => {
    const s = setup({ '3.11': found('/py311'), '3.12': found('/py312') });
    const a = pending(s.validator.check('3.12', enc('a\n')));
    const queued = pending(s.validator.check('3.12', enc('b\n')));
    const other = pending(s.validator.check('3.11', enc('a\n')));
    await flush();
    for (const p of s.procs) p.out(READY(p.command === '/py311' ? '3.11' : '3.12'));
    await flush();
    s.validator.dispose();
    await flush();
    expect([a.outcome, queued.outcome, other.outcome]).toEqual([
      unchecked('the CPython 3.12 checker was stopped'),
      unchecked('the CPython 3.12 checker was stopped'),
      unchecked('the CPython 3.11 checker was stopped'),
    ]);
    expect(s.procs.map((p) => p.killed)).toEqual([true, true]);
    expect(await s.validator.check('3.12', enc('c\n'))).toEqual(
      unchecked('the CPython 3.12 checker was stopped'),
    );
    expect(await s.validator.check('3.13', enc('c\n'))).toEqual(
      unchecked('the CPython 3.13 checker was stopped'),
    );
    expect(s.procs).toHaveLength(2);
  });

  it('a check still waiting on locate is stopped, and its interpreter is never spawned', async () => {
    const { host, procs } = fakeHost();
    let answer: ((l: PythonLocation) => void) | undefined;
    const validator = createPythonValidator({
      locate: () => new Promise((resolve) => (answer = resolve)),
      host,
      cwd: CWD,
      timers: manualTimers().timers,
    });
    const c = pending(validator.check('3.12', enc('a\n')));
    await flush();
    validator.dispose();
    answer?.(found('/py312'));
    await flush();
    expect(c.outcome).toEqual(unchecked('the CPython 3.12 checker was stopped'));
    expect(procs).toEqual([]);
  });
});

// ── round two (test review of c51dad4) ──

describe('timers and failures (round two)', () => {
  it('a settled start and a settled check leave no timer armed: the worker lives on past both budgets', async () => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(a.outcome).toEqual({ kind: 'accepted' });
    await s.advance(START_BUDGET_MS + CHECK_BUDGET_MS);
    expect(s.procs[0]?.killed).toBe(false);
    const b = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(b.outcome).toEqual({ kind: 'accepted' });
    expect(s.procs).toHaveLength(1);
  });

  it("a timeout, an unreadable answer and an exit are 3 failures (a kill's own exit is not one); the check queued meanwhile is given up", async () => {
    const s = setup();
    // 1: a timeout. The kill's exit(null) that follows must not count again.
    const first = pending(s.validator.check('3.12', enc('a\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    await s.advance(CHECK_BUDGET_MS);
    expect(first.outcome).toEqual(unchecked('CPython 3.12 timed out after 2000 ms'));
    // 2: an unreadable answer, on a new worker.
    const second = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    expect(s.procs).toHaveLength(2);
    s.procs[1]?.out(READY('3.12'));
    await flush();
    s.procs[1]?.out('garbage\n');
    await flush();
    expect(second.outcome).toEqual(unchecked('the CPython 3.12 checker gave an unreadable answer'));
    // 3: an exit, on a third worker, with a fourth check queued behind it.
    const third = pending(s.validator.check('3.12', enc('c\n')));
    const fourth = pending(s.validator.check('3.12', enc('d\n')));
    await flush();
    expect(s.procs).toHaveLength(3);
    s.procs[2]?.out(READY('3.12'));
    await flush();
    s.procs[2]?.exit(1);
    await flush();
    expect([third.outcome, fourth.outcome]).toEqual([
      unchecked('the CPython 3.12 checker exited (code 1)'),
      unchecked('the CPython 3.12 checker failed 3 times'),
    ]);
    expect(s.procs).toHaveLength(3);
  });

  it('dispose settles a check still waiting on locate at once, before locate answers', async () => {
    const { host, procs } = fakeHost();
    let answer: ((l: PythonLocation) => void) | undefined;
    const validator = createPythonValidator({
      locate: () => new Promise((resolve) => (answer = resolve)),
      host,
      cwd: CWD,
      timers: manualTimers().timers,
    });
    const c = pending(validator.check('3.12', enc('a\n')));
    await flush();
    validator.dispose();
    await flush();
    expect(c.outcome).toEqual(unchecked('the CPython 3.12 checker was stopped'));
    answer?.(found('/py312'));
    await flush();
    expect(procs).toEqual([]);
  });

  it('a UTF-8 character split across two stdout chunks is read whole', async () => {
    const s = setup();
    const c = pending(s.validator.check('3.12', enc('x\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    const id = JSON.stringify(s.procs[0]?.requests()[0]?.id);
    // The message's é raw (0xc3 0xa9), cut between its two bytes.
    const bytes = enc(
      `{"id": ${id}, "ok": false, "type": "SyntaxError", "msg": "caf\u00e9", "line": 1, "col": 0}\n`,
    );
    const cut = bytes.indexOf(0xa9);
    s.procs[0]?.outBytes(bytes.slice(0, cut));
    await flush();
    s.procs[0]?.outBytes(bytes.slice(cut));
    await flush();
    expect(c.outcome).toEqual({
      kind: 'rejected',
      line: 1,
      column: 0,
      type: 'SyntaxError',
      message: 'caf\u00e9',
    });
  });
});

// ── after the implementation: sabotage gap (PV1a mutant 13) ──

describe('a settled check leaves no timer for the next (sabotage gap)', () => {
  it('a check answered 1 ms inside its budget: the next check, sent at once, still has its whole budget', async () => {
    const s = setup();
    const a = pending(s.validator.check('3.12', enc('a\n')));
    await flush();
    s.procs[0]?.out(READY('3.12'));
    await flush();
    await s.advance(CHECK_BUDGET_MS - 1);
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(a.outcome).toEqual({ kind: 'accepted' });
    const b = pending(s.validator.check('3.12', enc('b\n')));
    await flush();
    // The moment a's budget would have run out: b has been in flight 1 ms.
    await s.advance(1);
    expect([b.settled, s.procs[0]?.killed]).toEqual([false, false]);
    s.procs[0]?.answer({ ok: true });
    await flush();
    expect(b.outcome).toEqual({ kind: 'accepted' });
  });
});
