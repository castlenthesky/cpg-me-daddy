/**
 * Python validity (BMO-191, sprint PV1a; owner decision 348, controller decisions 348a and 348d): a
 * Python file CPython rejects is never presented as healthy. CPython itself is the oracle: one
 * long-lived worker per release runs `compile()` (parser, compiler and symtable checks; never
 * `exec`) on each file's bytes, and the file's FILE.syntax_error says what CPython said, where, and
 * at which release. A file CPython could not judge is `unchecked`, with the reason, never valid.
 *
 * Measured at checkpoint S1 (reports/PV1-checkpoint.md): tree-sitter reads 122 of 150 planted forms
 * CPython rejects with no damage, 63 of them caught only by compile() (ast.parse accepts them);
 * basedpyright is silent on 41 of the 150, so it is not used.
 */
import type { ExtractedFile } from '@cpg/extract';
import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import type { TimerApi } from '@cpg/watch';
import type { PythonValidityReport, ReleaseValidity } from './port';
import {
  PYTHON_RELEASES,
  type PythonRelease,
  type PythonTarget,
  type PythonTargets,
} from './python-versions';

/** A check's budget: from writing the request to its answer. S1 measured 106 ms at worst. */
export const CHECK_BUDGET_MS = 2000;
/** A worker's budget from its spawn to its `ready` line. */
export const START_BUDGET_MS = 10_000;
/** `uv python find`'s budget in `locateCpython`. */
export const UV_BUDGET_MS = 10_000;
/** A release's worker is restarted after a failure until it has failed this many times. */
export const MAX_FAILURES = 3;

/**
 * REAL (PV1a): the worker, run as `<command> -I -S -c WORKER_SOURCE` (isolated: no user site, no
 * script or current directory on sys.path, no PYTHON* variables; no site import). The program:
 * - ignores every warning (`warnings.simplefilter('ignore')`): a SyntaxWarning never becomes an error
 *   and is never written;
 * - first writes one line, `{"ready": "<major>.<minor>", "impl": "<sys.implementation.name>"}`;
 * - then, for each line it reads from stdin as bytes, a JSON object `{"id": <int>, "src": "<base64>"}`,
 *   decodes `src` to the file's bytes and runs `compile(<bytes>, "", "exec", dont_inherit=True)`,
 *   nothing else (the code is never executed). The file name `""` names no file, so CPython never
 *   reads a line of text from disk. It writes one line:
 *   - accepted: `{"id": <id>, "ok": true}`;
 *   - any Exception: `{"id": <id>, "ok": false, "type": <the exception's class name>, "msg": <e.msg
 *     for a SyntaxError or a subclass of it, else str(e)>, "line": L, "col": C}`, where:
 *     - L is `e.lineno` when it is an int >= 1, else 1 (and C is then 0);
 *     - for a SyntaxError whose `e.offset` is an int >= 1: when `e.text` is a non-empty str (a parser
 *       error, whose offset counts characters of `e.text`), C is the UTF-16 code units of
 *       `e.text[:offset - 1]`; else (a compiler or symtable error, whose offset counts UTF-8 bytes of
 *       the line, and whose `e.text` is empty), C is the UTF-16 code units of the first `offset - 1`
 *       bytes of the UTF-8 encoding of line L (1-based) of `importlib.util.decode_source(<bytes>)`
 *       split on `"\n"` (`""` past the last line), decoded as UTF-8 with errors `'replace'`; any
 *       failure to read that line gives C 0;
 *     - otherwise (no usable offset, or not a SyntaxError: RecursionError, MemoryError, ValueError) C
 *       is 0;
 * - writes every line as `json.dumps(...)` (ASCII) plus `"\n"`, and flushes it;
 * - ends when stdin closes.
 */
export const WORKER_SOURCE = String.raw`
import warnings

warnings.simplefilter("ignore")

import base64
import importlib.util
import json
import sys


def units(s):
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def column(e, src, line):
    offset = e.offset
    if not isinstance(offset, int) or offset < 1:
        return 0
    if isinstance(e.text, str) and e.text:
        return units(e.text[: offset - 1])
    try:
        lines = importlib.util.decode_source(src).split("\n")
        text = lines[line - 1] if line <= len(lines) else ""
        return units(text.encode("utf-8")[: offset - 1].decode("utf-8", "replace"))
    except Exception:
        return 0


def verdict(ident, src):
    try:
        compile(src, "", "exec", dont_inherit=True)
    except Exception as e:
        syntax = isinstance(e, SyntaxError)
        line = getattr(e, "lineno", None)
        located = isinstance(line, int) and line >= 1
        if not located:
            line = 1
        return {
            "id": ident,
            "ok": False,
            "type": type(e).__name__,
            "msg": e.msg if syntax else str(e),
            "line": line,
            "col": column(e, src, line) if syntax and located else 0,
        }
    return {"id": ident, "ok": True}


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


version = f"{sys.version_info[0]}.{sys.version_info[1]}"
send({"ready": version, "impl": sys.implementation.name})
for raw in sys.stdin.buffer:
    request = json.loads(raw)
    send(verdict(request["id"], base64.b64decode(request["src"])))
`;

/** Where CPython X.Y is, or why it is not available. */
export type PythonLocation =
  | { readonly kind: 'found'; readonly command: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** `EngineDeps.locatePython`: where a release's interpreter is. Never rejects. */
export type LocatePython = (release: PythonRelease) => Promise<PythonLocation>;

/**
 * REAL (PV1a): the hosts' locator (decision 348d Q1); the engine reads no environment, so a host
 * builds this from its own. For release `3.Y`, in this order:
 * 1. `env.CPG_PYTHON_3_Y` (e.g. `CPG_PYTHON_3_11`), when set and non-empty: found at that path when
 *    `isFile` accepts it, else unavailable `CPG_PYTHON_3_Y is <value>, which is not a file`; PATH and
 *    uv are then never asked.
 * 2. The first `<dir>/python3.Y` that `isFile` accepts over `env.PATH` split on `:` in order, empty
 *    entries skipped.
 * 3. The first `<dir>/uv` that `isFile` accepts over the same PATH: `host.spawn(<that uv>, ['python',
 *    'find', '--no-python-downloads', 'cpython@3.Y'], { cwd })`. Exit 0 with a first stdout line that
 *    is non-empty after trimming: found at that trimmed line. Any other exit: unavailable `no CPython
 *    3.Y found`. No exit within UV_BUDGET_MS (timers' setTimeout): the process is killed, unavailable
 *    `uv python find 3.Y did not answer within 10000 ms`.
 * 4. No uv on PATH (PATH unset or empty included): unavailable `no CPython 3.Y found`.
 * A found interpreter is not yet known to be CPython 3.Y: the validator's handshake checks it.
 */
export function locateCpython(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
  host: ProcessHost,
  options: { readonly cwd: string; readonly timers?: TimerApi },
): LocatePython {
  const timers = options.timers ?? globalThis;
  const onPath = (name: string): string | undefined => {
    for (const dir of (env['PATH'] ?? '').split(':')) {
      if (dir === '') continue;
      const candidate = `${dir}/${name}`;
      if (isFile(candidate)) return candidate;
    }
    return undefined;
  };
  return async (release) => {
    const variable = overrideVariable(release);
    const override = env[variable];
    if (override !== undefined && override !== '') {
      return isFile(override)
        ? { kind: 'found', command: override }
        : unavailable(`${variable} is ${override}, which is not a file`);
    }
    const direct = onPath(`python${release}`);
    if (direct !== undefined) return { kind: 'found', command: direct };
    const uv = onPath('uv');
    if (uv === undefined) return unavailable(`no CPython ${release} found`);
    return findWithUv(uv, release, host, options.cwd, timers);
  };
}

/** `CPG_PYTHON_3_Y` for release 3.Y. */
function overrideVariable(release: PythonRelease): string {
  return `CPG_PYTHON_${release.replace('.', '_')}`;
}

function unavailable(reason: string): PythonLocation {
  return { kind: 'unavailable', reason };
}

/** `uv python find` for `release`, within UV_BUDGET_MS. Never rejects. */
function findWithUv(
  uv: string,
  release: PythonRelease,
  host: ProcessHost,
  cwd: string,
  timers: TimerApi,
): Promise<PythonLocation> {
  const none = unavailable(`no CPython ${release} found`);
  return new Promise((resolve) => {
    let child: SubprocessHandle;
    try {
      child = host.spawn(uv, ['python', 'find', '--no-python-downloads', `cpython@${release}`], {
        cwd,
      });
    } catch {
      resolve(none);
      return;
    }
    const decoder = new TextDecoder();
    let stdout = '';
    let settled = false;
    const timer = timers.setTimeout(() => {
      settled = true;
      child.kill();
      resolve(
        unavailable(`uv python find ${release} did not answer within ${String(UV_BUDGET_MS)} ms`),
      );
    }, UV_BUDGET_MS);
    child.onStdout((chunk) => {
      stdout += decoder.decode(chunk, { stream: true });
    });
    child.onExit((code) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timer);
      const first = (stdout.split('\n')[0] ?? '').trim();
      resolve(code === 0 && first !== '' ? { kind: 'found', command: first } : none);
    });
  });
}

/** CPython's verdict on one file at one release. */
export type CheckOutcome =
  | { readonly kind: 'accepted' }
  | {
      readonly kind: 'rejected';
      /** 1-based. */
      readonly line: number;
      /** 0-based, in UTF-16 code units (FILE.syntax_error's unit). */
      readonly column: number;
      /** The exception's class name: SyntaxError, IndentationError, TabError, RecursionError, ... */
      readonly type: string;
      readonly message: string;
    }
  | { readonly kind: 'unchecked'; readonly reason: string };

export interface PythonValidator {
  /** CPython `release`'s verdict on `source`, the file's bytes. Never rejects. */
  check(release: PythonRelease, source: Uint8Array): Promise<CheckOutcome>;
  /** What `locate` answered for each release a check has asked about so far. */
  locations(): ReadonlyMap<PythonRelease, PythonLocation>;
  /** Kills every live worker; see createPythonValidator. */
  dispose(): void;
}

/**
 * REAL (PV1a): the validator (decision 348d Q1). `timers` defaults to `globalThis`.
 *
 * Location: a release's first check calls `locate(release)`; later checks at that release, concurrent
 * ones included, share its answer (one call per release per validator). `unavailable`: every check at
 * the release is `unchecked` with its reason, and nothing is spawned. A rejected locate counts as
 * unavailable with the rejection's message.
 *
 * Worker: `host.spawn(command, ['-I', '-S', '-c', WORKER_SOURCE], { cwd })`. Its first stdout line must
 * arrive within START_BUDGET_MS and be the JSON object `{"ready": <release>, "impl": "cpython"}`.
 * Otherwise the release is BROKEN for the validator's life (a missing or wrong interpreter does not
 * mend itself): every check at it, the queued ones included, is `unchecked` with the reason, and no
 * worker is spawned again:
 * - it exits first: `<command> did not start (exit <code>)`, or `(a signal)` when the code is null;
 * - no line in time: `<command> did not answer within 10000 ms`, and it is killed;
 * - another first line: `<command> is not CPython <release> (it reports <impl> <ready>)` when the line
 *   is a JSON object whose `ready` and `impl` are strings, else `<command> gave an unreadable first
 *   line`; it is killed.
 *
 * Checks at one release run one at a time, in call order (one file in flight per worker); different
 * releases run in parallel. A check writes `{"id":<n>,"src":"<base64 of source>"}` and `"\n"` (n a
 * fresh integer per request), arms a CHECK_BUDGET_MS timer, and settles on the answer line:
 * - `{"id": n, "ok": true}`: `accepted`;
 * - `{"id": n, "ok": false, "type": <string>, "msg": <string>, "line": <integer >= 1>, "col":
 *   <integer >= 0>}`: `rejected` with those values (`message` is `msg`);
 * - any other line (not JSON, another id, a field missing or of another type): a FAILURE with reason
 *   `the CPython <release> checker gave an unreadable answer`.
 * The timer firing first is a FAILURE `CPython <release> timed out after 2000 ms`; the worker exiting
 * first is a FAILURE `the CPython <release> checker exited (code <code>)`, or `(a signal)`.
 * A FAILURE kills the worker (unless it exited), makes this check `unchecked` with its reason, and
 * counts one failure for the release; the run goes on. The release's next check starts a new worker,
 * unless the release has failed MAX_FAILURES times: then that check and every later one at the release
 * is `unchecked` with reason `the CPython <release> checker failed 3 times`, and nothing is spawned.
 * Stdout is read as UTF-8 lines split on `"\n"` across chunks: a line may span chunks, and a chunk may
 * hold several lines.
 *
 * dispose(): kills every live worker. Every check not yet settled, and every later check, is
 * `unchecked` with reason `the CPython <release> checker was stopped`, and nothing is spawned.
 */
export function createPythonValidator(options: {
  readonly locate: LocatePython;
  readonly host: ProcessHost;
  /** The workers' (and uv's) working directory: outside the workspace (decision 348d Q1). */
  readonly cwd: string;
  readonly timers?: TimerApi;
}): PythonValidator {
  const { locate, host, cwd } = options;
  const timers = options.timers ?? globalThis;
  const states = new Map<PythonRelease, ReleaseState>();
  const locations = new Map<PythonRelease, PythonLocation>();
  let nextId = 1;
  let disposed = false;

  function stateOf(release: PythonRelease): ReleaseState {
    const known = states.get(release);
    if (known !== undefined) return known;
    const state: ReleaseState = {
      release,
      queue: [],
      location: undefined,
      worker: undefined,
      inFlight: undefined,
      broken: undefined,
      failures: 0,
    };
    states.set(release, state);
    const answered = (location: PythonLocation): void => {
      state.location = location;
      locations.set(release, location);
      pump(state);
    };
    void new Promise<PythonLocation>((resolve) => {
      resolve(locate(release));
    }).then(answered, (error: unknown) => {
      answered(unavailable(error instanceof Error ? error.message : String(error)));
    });
    return state;
  }

  /** Settles every queued check of the release as unchecked. */
  function drain(state: ReleaseState, reason: string): void {
    for (const queued of state.queue.splice(0)) queued.settle({ kind: 'unchecked', reason });
  }

  /** Takes the release's next step: gives up its queue, starts a worker, or sends the next check. */
  function pump(state: ReleaseState): void {
    const { location } = state;
    if (disposed || location === undefined) return;
    if (state.inFlight !== undefined || state.queue.length === 0) return;
    if (location.kind === 'unavailable') {
      drain(state, location.reason);
    } else if (state.broken !== undefined) {
      drain(state, state.broken);
    } else if (state.failures >= MAX_FAILURES) {
      drain(state, `the CPython ${state.release} checker failed ${String(MAX_FAILURES)} times`);
    } else if (state.worker === undefined) {
      start(state, location.command);
    } else if (state.worker.ready) {
      send(state, state.worker);
    }
  }

  function start(state: ReleaseState, command: string): void {
    let handle: SubprocessHandle;
    try {
      handle = host.spawn(command, ['-I', '-S', '-c', WORKER_SOURCE], { cwd });
    } catch {
      state.broken = `${command} did not start (a signal)`;
      drain(state, state.broken);
      return;
    }
    const worker: Worker = { command, handle, ready: false, buffer: '', startTimer: undefined };
    state.worker = worker;
    worker.startTimer = timers.setTimeout(() => {
      breakRelease(state, `${command} did not answer within ${String(START_BUDGET_MS)} ms`);
    }, START_BUDGET_MS);
    const decoder = new TextDecoder();
    handle.onStdout((chunk) => {
      if (state.worker !== worker) return;
      worker.buffer += decoder.decode(chunk, { stream: true });
      for (;;) {
        const at = worker.buffer.indexOf('\n');
        if (at < 0 || state.worker !== worker) return;
        const line = worker.buffer.slice(0, at);
        worker.buffer = worker.buffer.slice(at + 1);
        if (worker.ready) answer(state, line);
        else handshake(state, worker, line);
      }
    });
    handle.onExit((code) => {
      if (state.worker !== worker) return;
      const how = code === null ? 'a signal' : undefined;
      if (!worker.ready) {
        state.worker = undefined;
        timers.clearTimeout(worker.startTimer);
        state.broken = `${command} did not start (${how ?? `exit ${String(code)}`})`;
        drain(state, state.broken);
        return;
      }
      state.worker = undefined;
      if (state.inFlight !== undefined) {
        fail(
          state,
          `the CPython ${state.release} checker exited (${how ?? `code ${String(code)}`})`,
        );
      }
    });
  }

  /** The release can never be checked by this validator: kills the worker and gives up its queue. */
  function breakRelease(state: ReleaseState, reason: string): void {
    const { worker } = state;
    if (worker === undefined) return;
    state.worker = undefined;
    timers.clearTimeout(worker.startTimer);
    worker.handle.kill();
    state.broken = reason;
    drain(state, reason);
  }

  function handshake(state: ReleaseState, worker: Worker, line: string): void {
    const hello = parseObject(line);
    const ready = hello?.['ready'];
    const impl = hello?.['impl'];
    if (typeof ready !== 'string' || typeof impl !== 'string') {
      breakRelease(state, `${worker.command} gave an unreadable first line`);
    } else if (impl !== 'cpython' || ready !== state.release) {
      breakRelease(
        state,
        `${worker.command} is not CPython ${state.release} (it reports ${impl} ${ready})`,
      );
    } else {
      timers.clearTimeout(worker.startTimer);
      worker.ready = true;
      pump(state);
    }
  }

  function send(state: ReleaseState, worker: Worker): void {
    const next = state.queue.shift();
    if (next === undefined) return;
    const id = nextId++;
    const timer = timers.setTimeout(() => {
      fail(state, `CPython ${state.release} timed out after ${String(CHECK_BUDGET_MS)} ms`);
    }, CHECK_BUDGET_MS);
    state.inFlight = { id, timer, settle: next.settle };
    const request = JSON.stringify({ id, src: Buffer.from(next.source).toString('base64') });
    worker.handle.write(new TextEncoder().encode(`${request}\n`));
  }

  function answer(state: ReleaseState, line: string): void {
    const { inFlight } = state;
    if (inFlight === undefined) return;
    const outcome = outcomeOf(line, inFlight.id);
    if (outcome === undefined) {
      fail(state, `the CPython ${state.release} checker gave an unreadable answer`);
      return;
    }
    timers.clearTimeout(inFlight.timer);
    state.inFlight = undefined;
    inFlight.settle(outcome);
    pump(state);
  }

  /** A FAILURE of the check in flight: its worker, if it has not exited, is killed. */
  function fail(state: ReleaseState, reason: string): void {
    const { inFlight, worker } = state;
    if (inFlight === undefined) return;
    timers.clearTimeout(inFlight.timer);
    state.inFlight = undefined;
    state.worker = undefined;
    worker?.handle.kill();
    state.failures += 1;
    inFlight.settle({ kind: 'unchecked', reason });
    pump(state);
  }

  return {
    check(release, source) {
      if (disposed) return Promise.resolve(stopped(release));
      return new Promise((settle) => {
        const state = stateOf(release);
        state.queue.push({ source, settle });
        pump(state);
      });
    },
    locations: () => new Map(locations),
    dispose() {
      disposed = true;
      for (const state of states.values()) {
        const { inFlight, worker } = state;
        state.inFlight = undefined;
        state.worker = undefined;
        if (worker !== undefined) {
          timers.clearTimeout(worker.startTimer);
          worker.handle.kill();
        }
        if (inFlight !== undefined) {
          timers.clearTimeout(inFlight.timer);
          inFlight.settle(stopped(state.release));
        }
        for (const queued of state.queue.splice(0)) queued.settle(stopped(state.release));
      }
    },
  };
}

/** The outcome of every check a disposed validator has not settled. */
function stopped(release: PythonRelease): CheckOutcome {
  return { kind: 'unchecked', reason: `the CPython ${release} checker was stopped` };
}

interface QueuedCheck {
  readonly source: Uint8Array;
  readonly settle: (outcome: CheckOutcome) => void;
}

interface Worker {
  readonly command: string;
  readonly handle: SubprocessHandle;
  /** The handshake has been read. */
  ready: boolean;
  /** Stdout not yet split into lines. */
  buffer: string;
  /** The START_BUDGET_MS timer's handle. */
  startTimer: unknown;
}

/** One release's checks and worker inside a validator. */
interface ReleaseState {
  readonly release: PythonRelease;
  readonly queue: QueuedCheck[];
  location: PythonLocation | undefined;
  worker: Worker | undefined;
  inFlight:
    | {
        readonly id: number;
        readonly timer: unknown;
        readonly settle: (outcome: CheckOutcome) => void;
      }
    | undefined;
  /** Why the release is broken for the validator's life. */
  broken: string | undefined;
  failures: number;
}

/** The line as a JSON object, or undefined. */
function parseObject(line: string): Readonly<Record<string, unknown>> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  return isObject(value) ? value : undefined;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The outcome an answer line gives the request `id`, or undefined when it is unreadable. */
function outcomeOf(line: string, id: number): CheckOutcome | undefined {
  const answer = parseObject(line);
  if (answer === undefined || answer['id'] !== id) return undefined;
  if (answer['ok'] === true) return { kind: 'accepted' };
  const { type, msg, line: row, col } = answer;
  if (answer['ok'] !== false || typeof type !== 'string' || typeof msg !== 'string') {
    return undefined;
  }
  if (typeof row !== 'number' || !Number.isInteger(row) || row < 1) return undefined;
  if (typeof col !== 'number' || !Number.isInteger(col) || col < 0) return undefined;
  return { kind: 'rejected', line: row, column: col, type, message: msg };
}

/** A file's verdict, and the `syntax_error` text it gives (decision 348d Q3). */
export type Judgement =
  | { readonly kind: 'valid' }
  | { readonly kind: 'rejected'; readonly syntaxError: string }
  | {
      readonly kind: 'unchecked';
      readonly syntaxError: string;
      /** The release the text names. */
      readonly release: PythonRelease;
    };

export interface FileJudgement {
  readonly judgement: Judgement;
  /** Every release asked about this file, with its outcome. */
  readonly outcomes: ReadonlyMap<PythonRelease, CheckOutcome>;
}

/**
 * REAL (PV1a): one file's verdict over its target (decisions 348a b, 348d Q2). R is
 * `target.releases` (oldest first). TEXTS:
 * - rejected at release r with outcome o: `<o.line>:<o.column> rejected <r> <o.type>`, then
 *   `: <message>` when the message is non-empty, every run of `\r` and `\n` in it replaced by one
 *   space; then the SUFFIX, if any;
 * - unchecked at release r with reason s: `1:0 unchecked <r>: <s>`, then the suffix, if any.
 *
 * DECLARED range (`target.declared`):
 * 1. Ask R's first release (the oldest). `unchecked`: the judgement is unchecked at it, with its
 *    reason, and no other release is asked (a file is never judged on a newer release in place of the
 *    required one).
 * 2. Else ask every other release of R (concurrently).
 * 3. No outcome of R is `rejected`: `valid` (a later release of R that could not judge the file
 *    leaves it valid; the run's report counts it).
 * 4. Else r* is the oldest release of R that rejected it. Then each release after r* in
 *    PYTHON_RELEASES order (inside R or not) is taken in turn, its outcome the one already asked or
 *    else a new ask (one at a time), until one is `accepted`: then the suffix is `; accepted by <that
 *    release>` (the newer-syntax reason); none: no suffix. The judgement is rejected at r* with r*'s
 *    outcome.
 *
 * UNDECLARED (no usable `requires-python`: valid on any release cpg checks):
 * 1. Ask R's releases newest first, one at a time, stopping at the first `accepted`: `valid`.
 * 2. None accepted, and none was `unchecked`: rejected at R's newest release, no suffix.
 * 3. Else unchecked at the newest release of R whose outcome was `unchecked`, with its reason, and
 *    the suffix `; rejected by <the releases that rejected it, oldest first, joined by ', '>` when at
 *    least one did.
 *
 * `outcomes` holds every release asked, with its outcome.
 */
export async function judgePython(
  target: PythonTarget,
  check: (release: PythonRelease) => Promise<CheckOutcome>,
): Promise<FileJudgement> {
  const outcomes = new Map<PythonRelease, CheckOutcome>();
  const ask = async (release: PythonRelease): Promise<CheckOutcome> => {
    const known = outcomes.get(release);
    if (known !== undefined) return known;
    const outcome = await check(release);
    outcomes.set(release, outcome);
    return outcome;
  };
  const judgement = target.declared
    ? await judgeDeclared(target.releases, ask)
    : await judgeUndeclared(target.releases, ask);
  return { judgement, outcomes };
}

type Ask = (release: PythonRelease) => Promise<CheckOutcome>;
type Rejected = Extract<CheckOutcome, { kind: 'rejected' }>;

function rejectedText(release: PythonRelease, outcome: Rejected): string {
  const message = outcome.message.replace(/[\r\n]+/g, ' ');
  const tail = message === '' ? '' : `: ${message}`;
  return `${String(outcome.line)}:${String(outcome.column)} rejected ${release} ${outcome.type}${tail}`;
}

function uncheckedAt(release: PythonRelease, reason: string, suffix = ''): Judgement {
  return {
    kind: 'unchecked',
    syntaxError: `1:0 unchecked ${release}: ${reason}${suffix}`,
    release,
  };
}

/** judgePython's DECLARED rules. */
async function judgeDeclared(releases: readonly PythonRelease[], ask: Ask): Promise<Judgement> {
  const [oldest, ...rest] = releases;
  if (oldest === undefined) return { kind: 'valid' };
  const first = await ask(oldest);
  if (first.kind === 'unchecked') return uncheckedAt(oldest, first.reason);
  const others = await Promise.all(
    rest.map(async (release) => ({ release, outcome: await ask(release) })),
  );
  for (const { release, outcome } of [{ release: oldest, outcome: first }, ...others]) {
    if (outcome.kind !== 'rejected') continue;
    let suffix = '';
    for (const newer of PYTHON_RELEASES.slice(PYTHON_RELEASES.indexOf(release) + 1)) {
      // oxlint-disable-next-line no-await-in-loop -- one release at a time, until one accepts
      if ((await ask(newer)).kind === 'accepted') {
        suffix = `; accepted by ${newer}`;
        break;
      }
    }
    return { kind: 'rejected', syntaxError: `${rejectedText(release, outcome)}${suffix}` };
  }
  return { kind: 'valid' };
}

/** judgePython's UNDECLARED rules. */
async function judgeUndeclared(releases: readonly PythonRelease[], ask: Ask): Promise<Judgement> {
  const rejected: { readonly release: PythonRelease; readonly outcome: Rejected }[] = [];
  let unjudged: { readonly release: PythonRelease; readonly reason: string } | undefined;
  for (const release of releases.toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- newest first, stopping at the first accepted
    const outcome = await ask(release);
    if (outcome.kind === 'accepted') return { kind: 'valid' };
    if (outcome.kind === 'rejected') rejected.push({ release, outcome });
    else unjudged ??= { release, reason: outcome.reason };
  }
  if (unjudged === undefined) {
    const [newest] = rejected;
    if (newest === undefined) return { kind: 'valid' };
    return { kind: 'rejected', syntaxError: rejectedText(newest.release, newest.outcome) };
  }
  const by = rejected.map((r) => r.release).toReversed();
  const suffix = by.length > 0 ? `; rejected by ${by.join(', ')}` : '';
  return uncheckedAt(unjudged.release, unjudged.reason, suffix);
}

/**
 * REAL (PV1a): the FILE's syntax_error (decision 348d Q3), from the tree's first damage
 * (`syntaxErrorOf`, ExtractedFile.syntaxError as the extractor gave it) and CPython's judgement:
 * 1. rejected: the judgement's text (CPython is the oracle: its message replaces the tree's kind);
 * 2. else the tree's damage, when there is one (a file CPython accepts that the tree misread stays
 *    damaged: its graph is partial);
 * 3. else unchecked: the judgement's text;
 * 4. else undefined.
 */
export function fileSyntaxError(
  treeDamage: string | undefined,
  judgement: Judgement,
): string | undefined {
  if (judgement.kind === 'rejected') return judgement.syntaxError;
  if (treeDamage !== undefined) return treeDamage;
  return judgement.kind === 'unchecked' ? judgement.syntaxError : undefined;
}

/**
 * REAL (PV1a): a run's rows and warnings (decision 348d Q4), over `files` in the order given and the
 * validator's `locations`.
 *
 * ROWS: one per release that at least one file's `outcomes` holds, in PYTHON_RELEASES order:
 * - `interpreter`: the location's command when found, else null;
 * - `judged`: the files whose outcome at the release is accepted or rejected;
 * - `notJudged`: the files whose outcome at the release is unchecked;
 * - `unchecked`: the files whose judgement is unchecked at the release;
 * - `reason`: the reason in the outcome at the release of the first file (in order) whose judgement is
 *   unchecked at the release; else of the first file whose outcome there is unchecked; else null.
 *
 * WARNINGS: one per row whose `unchecked` count n is above 0, in row order, with N = `<n> file` when
 * n is 1, else `<n> files`, and `<reason>` the row's:
 * - interpreter null: `<reason>: <N> unchecked; set CPG_PYTHON_3_Y or install it`, where 3.Y is the
 *   release (`CPG_PYTHON_3_11` for 3.11);
 * - else: `CPython <release> at <interpreter>: <N> unchecked: <reason>`.
 */
export function summarizeValidity(
  files: readonly FileJudgement[],
  locations: ReadonlyMap<PythonRelease, PythonLocation>,
): { readonly releases: readonly ReleaseValidity[]; readonly warnings: readonly string[] } {
  const releases: ReleaseValidity[] = [];
  const warnings: string[] = [];
  for (const release of PYTHON_RELEASES) {
    let judged = 0;
    let notJudged = 0;
    let unchecked = 0;
    let ofJudgement: string | undefined;
    let ofOutcome: string | undefined;
    for (const file of files) {
      const outcome = file.outcomes.get(release);
      const here = file.judgement.kind === 'unchecked' && file.judgement.release === release;
      if (here) unchecked += 1;
      if (outcome === undefined) continue;
      if (outcome.kind !== 'unchecked') {
        judged += 1;
        continue;
      }
      notJudged += 1;
      ofOutcome ??= outcome.reason;
      if (here) ofJudgement ??= outcome.reason;
    }
    if (judged + notJudged === 0) continue;
    const location = locations.get(release);
    const interpreter = location?.kind === 'found' ? location.command : null;
    const reason = ofJudgement ?? ofOutcome ?? null;
    releases.push({ release, interpreter, reason, judged, notJudged, unchecked });
    if (unchecked === 0) continue;
    const count = `${String(unchecked)} ${unchecked === 1 ? 'file' : 'files'}`;
    warnings.push(
      interpreter === null
        ? `${String(reason)}: ${count} unchecked; set ${overrideVariable(release)} or install it`
        : `CPython ${release} at ${interpreter}: ${count} unchecked: ${String(reason)}`,
    );
  }
  return { releases, warnings };
}

/** What `validateFiles` gives back. */
export interface ValidatedFiles {
  /** The files in the order given, each with its FILE syntax_error. */
  readonly files: readonly ExtractedFile[];
  readonly report: PythonValidityReport;
  readonly warnings: readonly string[];
}

/**
 * REAL (PV1a): judges `files` (the caller passes only files the walk gave
 * language `python`), all concurrently, each with `judgePython(targets.targetOf(file.path), (r) =>
 * validator.check(r, bytes))`. Each file comes back in the order given, its `syntaxError` set to
 * `fileSyntaxError(file.syntaxError, judgement)`, the key absent when that is undefined, every other
 * field as given. `report` is `{ state: 'on', releases }` and `warnings` the warnings, both from
 * `summarizeValidity(the judgements in the order given, validator.locations())`.
 */
export async function validateFiles(
  validator: PythonValidator,
  targets: PythonTargets,
  files: readonly { readonly file: ExtractedFile; readonly bytes: Uint8Array }[],
): Promise<ValidatedFiles> {
  const judged = await Promise.all(
    files.map(async ({ file, bytes }) => ({
      file,
      judged: await judgePython(targets.targetOf(file.path), (release) =>
        validator.check(release, bytes),
      ),
    })),
  );
  const summary = summarizeValidity(
    judged.map((entry) => entry.judged),
    validator.locations(),
  );
  return {
    files: judged.map((entry) => {
      const { syntaxError: damage, ...rest } = entry.file;
      const syntaxError = fileSyntaxError(damage, entry.judged.judgement);
      return syntaxError === undefined ? rest : { ...rest, syntaxError };
    }),
    report: { state: 'on', releases: summary.releases },
    warnings: summary.warnings,
  };
}
