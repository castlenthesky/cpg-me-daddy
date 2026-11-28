// SEAT (U6c.3a, BMO-58; controller decisions 141-145): `bun run harness:resolve`. Indexes each
// corpus through the engine, asks basedpyright about every site, and writes report.json and
// report.md per corpus.
import type { ProcessHost } from '@cpg/resolve';

export const USAGE = 'usage: bun run harness:resolve [root] [--src-roots a,b] [--out dir]';
/** Per oracle request (an out-of-band budget, not the resolver's perSiteMs). */
export const ORACLE_TIMEOUT_MS = 10_000;
/** M-RESOLVE-warmup: 12 in flight. */
export const ORACLE_CONCURRENCY = 12;
export const ORACLE_MAX_RESTARTS = 3;

export interface HarnessArgs {
  /** Absent: every golden corpus under `fixtures/resolver/`. */
  readonly root?: string;
  readonly sourceRoots: 'auto' | readonly string[];
  readonly out?: string;
}

/**
 * At most one positional (the root); `--src-roots <v>` (`auto`, or a comma-separated list, empty
 * entries dropped; default `auto`); `--out <dir>`. An unknown flag, a flag without a value, or a
 * second positional throws an Error whose message is USAGE.
 */
export function parseArgs(_argv: readonly string[]): HarnessArgs {
  throw new Error('SEAT: parseArgs (U6c.3a)');
}

/**
 * A ProcessHost over node:child_process `spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })`
 * (plus `cwd` only when the caller passes one): `write` writes stdin, `onStdout` hands each data
 * chunk on as a Uint8Array, `onExit` reports the exit code (null for a signal) once, and also fires
 * with null when the spawn itself fails (an `error` event), `kill` sends SIGTERM.
 */
export function nodeProcessHost(): ProcessHost {
  throw new Error('SEAT: nodeProcessHost (U6c.3a)');
}

export interface HarnessIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly host: ProcessHost;
  readonly isFile: (path: string) => boolean;
  readonly readText: (path: string) => string;
  /** Writes the file, creating its directories. */
  readonly writeText: (path: string, text: string) => void;
  /** The names of the directories directly in `path`, sorted; [] when it does not exist. */
  readonly listDirs: (path: string) => readonly string[];
  readonly log: (line: string) => void;
}

/**
 * Corpora: `args.root` (absolute after `path.resolve`) named by its basename; else each directory
 * `<repoRoot>/fixtures/resolver/<name>` that holds `expected.tsv`, in listDirs order, root its `ws`,
 * golden that file's text. No corpus: logs `no corpus` and returns 2.
 *
 * The oracle is `findOracle(io.env, io.isFile)`; when none, logs a line that starts `oracle
 * unavailable` and returns 2 before any corpus runs.
 *
 * Per corpus, one after the other: `runEngine({ root, sourceRoots })`; `openOracle` (files: the
 * sites' distinct files in site order; ORACLE_TIMEOUT_MS, ORACLE_MAX_RESTARTS); `askAll` at
 * ORACLE_CONCURRENCY; `close`. Each reply is placed (`placeAnswer`, context from the run; a failed
 * reply is unanswered with its reason) and classified; a golden corpus is checked. The report
 * (disagreements: the rows whose verdict is disagree, in site order) is written to `<out>/<name>/
 * report.json` (2-space JSON and a newline) and `report.md`, out being `args.out` or
 * `<repoRoot>/test/harness/resolver/out`; then a line `<name>: PASS|FAIL, <n> disagreements, <path
 * of report.md>` is logged.
 *
 * A corpus whose runEngine rejects logs `<name>: <message>`; an openOracle that rejects logs `oracle
 * unavailable: <message>`; either returns 2 at once. Otherwise the largest report exitCode.
 */
export function runHarness(
  _args: HarnessArgs,
  _io: HarnessIo,
  _repoRoot: string,
): Promise<0 | 1 | 2> {
  throw new Error('SEAT: runHarness (U6c.3a)');
}
