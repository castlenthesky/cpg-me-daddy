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
import type { ProcessHost } from '@cpg/resolve';
import type { TimerApi } from '@cpg/watch';
import type { PythonValidityReport, ReleaseValidity } from './port';
import type { PythonRelease, PythonTarget, PythonTargets } from './python-versions';

/** A check's budget: from writing the request to its answer. S1 measured 106 ms at worst. */
export const CHECK_BUDGET_MS = 2000;
/** A worker's budget from its spawn to its `ready` line. */
export const START_BUDGET_MS = 10_000;
/** `uv python find`'s budget in `locateCpython`. */
export const UV_BUDGET_MS = 10_000;
/** A release's worker is restarted after a failure until it has failed this many times. */
export const MAX_FAILURES = 3;

/**
 * SEAT (PV1a): the worker, run as `<command> -I -S -c WORKER_SOURCE` (isolated: no user site, no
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
export const WORKER_SOURCE = 'raise SystemExit("SEAT: PV1a worker")';

/** Where CPython X.Y is, or why it is not available. */
export type PythonLocation =
  | { readonly kind: 'found'; readonly command: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** `EngineDeps.locatePython`: where a release's interpreter is. Never rejects. */
export type LocatePython = (release: PythonRelease) => Promise<PythonLocation>;

/**
 * SEAT (PV1a): the hosts' locator (decision 348d Q1); the engine reads no environment, so a host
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
  _env: Readonly<Record<string, string | undefined>>,
  _isFile: (path: string) => boolean,
  _host: ProcessHost,
  _options: { readonly cwd: string; readonly timers?: TimerApi },
): LocatePython {
  throw new Error('SEAT: PV1a locateCpython');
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
 * SEAT (PV1a): the validator (decision 348d Q1). `timers` defaults to `globalThis`.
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
export function createPythonValidator(_options: {
  readonly locate: LocatePython;
  readonly host: ProcessHost;
  /** The workers' (and uv's) working directory: outside the workspace (decision 348d Q1). */
  readonly cwd: string;
  readonly timers?: TimerApi;
}): PythonValidator {
  throw new Error('SEAT: PV1a createPythonValidator');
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
 * SEAT (PV1a): one file's verdict over its target (decisions 348a b, 348d Q2). R is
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
export function judgePython(
  _target: PythonTarget,
  _check: (release: PythonRelease) => Promise<CheckOutcome>,
): Promise<FileJudgement> {
  throw new Error('SEAT: PV1a judgePython');
}

/**
 * SEAT (PV1a): the FILE's syntax_error (decision 348d Q3), from the tree's first damage
 * (`syntaxErrorOf`, ExtractedFile.syntaxError as the extractor gave it) and CPython's judgement:
 * 1. rejected: the judgement's text (CPython is the oracle: its message replaces the tree's kind);
 * 2. else the tree's damage, when there is one (a file CPython accepts that the tree misread stays
 *    damaged: its graph is partial);
 * 3. else unchecked: the judgement's text;
 * 4. else undefined.
 */
export function fileSyntaxError(
  _treeDamage: string | undefined,
  _judgement: Judgement,
): string | undefined {
  throw new Error('SEAT: PV1a fileSyntaxError');
}

/**
 * SEAT (PV1a): a run's rows and warnings (decision 348d Q4), over `files` in the order given and the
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
  _files: readonly FileJudgement[],
  _locations: ReadonlyMap<PythonRelease, PythonLocation>,
): { readonly releases: readonly ReleaseValidity[]; readonly warnings: readonly string[] } {
  throw new Error('SEAT: PV1a summarizeValidity');
}

/** What `validateFiles` gives back. */
export interface ValidatedFiles {
  /** The files in the order given, each with its FILE syntax_error. */
  readonly files: readonly ExtractedFile[];
  readonly report: PythonValidityReport;
  readonly warnings: readonly string[];
}

/**
 * SEAT (PV1a): judges `files` (the caller passes only files the walk gave
 * language `python`), all concurrently, each with `judgePython(targets.targetOf(file.path), (r) =>
 * validator.check(r, bytes))`. Each file comes back in the order given, its `syntaxError` set to
 * `fileSyntaxError(file.syntaxError, judgement)`, the key absent when that is undefined, every other
 * field as given. `report` is `{ state: 'on', releases }` and `warnings` the warnings, both from
 * `summarizeValidity(the judgements in the order given, validator.locations())`.
 */
export function validateFiles(
  _validator: PythonValidator,
  _targets: PythonTargets,
  _files: readonly { readonly file: ExtractedFile; readonly bytes: Uint8Array }[],
): Promise<ValidatedFiles> {
  throw new Error('SEAT: PV1a validateFiles');
}
