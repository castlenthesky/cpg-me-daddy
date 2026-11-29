// REAL (U6c.3a, U6c.3b and U6c.3c, BMO-58; controller decisions 141-145 and 151): `bun run
// harness:resolve`. Indexes each corpus through the engine, asks basedpyright about every site,
// times a per-save loop on the same warm server, and writes report.json and report.md per corpus.
import { spawn } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WorkspacePath } from '@cpg/model';
import type { ProcessHost } from '@cpg/resolve';
import { budgetReport } from './budget';
import {
  classify,
  placeAnswer,
  tabulate,
  type HarnessSite,
  type OracleAnswer,
  type PlaceContext,
  type SiteRow,
} from './compare';
import { runEngine, type EngineRun } from './engine-run';
import { checkGolden, parseGolden } from './golden';
import {
  DEFAULT_ROUNDS,
  readMachineLoad,
  runSaveLoop,
  SAVE_CONCURRENCY,
  summarizeLatency,
  type LatencyReport,
  type SavedFile,
} from './latency';
import {
  askAll,
  findOracle,
  openOracle,
  ORACLE_BINARY,
  PINNED_BASEDPYRIGHT,
  type Oracle,
  type OracleReply,
  type OracleStats,
} from './oracle';
import { renderMarkdown, type HarnessReport } from './report';
import { isStubAlias, stubTextReader } from './stub-alias';

export const USAGE =
  'usage: bun run harness:resolve [root] [--src-roots a,b] [--out dir] [--rounds n]';
/** Per oracle request (an out-of-band budget, not the resolver's perSiteMs). */
const ORACLE_TIMEOUT_MS = 10_000;
/** M-RESOLVE-warmup: 12 in flight. */
const ORACLE_CONCURRENCY = 12;
const ORACLE_MAX_RESTARTS = 3;

export interface HarnessArgs {
  /** Absent: every golden corpus under `fixtures/resolver/`. */
  readonly root?: string;
  readonly sourceRoots: 'auto' | readonly string[];
  readonly out?: string;
  /** U6c.3b: the latency loop's rounds; absent means DEFAULT_ROUNDS. */
  readonly rounds?: number;
}

interface Corpus {
  readonly name: string;
  readonly root: string;
  readonly goldenPath?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function distinctSiteFiles(run: EngineRun): readonly WorkspacePath[] {
  const seen = new Set<WorkspacePath>();
  const files: WorkspacePath[] = [];
  for (const entry of run.sites) {
    if (!seen.has(entry.site.file)) {
      seen.add(entry.site.file);
      files.push(entry.site.file);
    }
  }
  return files;
}

function savedFiles(
  run: EngineRun,
  root: string,
  readText: (path: string) => string,
): readonly SavedFile[] {
  const byFile = new Map<WorkspacePath, HarnessSite[]>();
  for (const entry of run.sites) {
    const existing = byFile.get(entry.site.file);
    if (existing !== undefined) {
      existing.push(entry.site);
    } else {
      byFile.set(entry.site.file, [entry.site]);
    }
  }
  const files: SavedFile[] = [];
  for (const [file, sites] of byFile) {
    files.push({
      file,
      text: readText(join(root, file)),
      sites,
    });
  }
  return files;
}

/**
 * At most one positional (the root); `--src-roots <v>` (`auto`, or a comma-separated list, empty
 * entries dropped; default `auto`); `--out <dir>`; `--rounds <n>`, n all digits and
 * at least 1 (present in the result only when given). An unknown flag, a flag without a value, a
 * bad `--rounds` value, or a second positional throws an Error whose message is USAGE.
 */
export function parseArgs(argv: readonly string[]): HarnessArgs {
  let root: string | undefined;
  let sourceRoots: 'auto' | readonly string[] = 'auto';
  let out: string | undefined;
  let rounds: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--src-roots') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(USAGE);
      i += 1;
      sourceRoots = value === 'auto' ? 'auto' : value.split(',').filter((entry) => entry !== '');
    } else if (arg === '--out') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(USAGE);
      i += 1;
      out = value;
    } else if (arg === '--rounds') {
      const value = argv[i + 1];
      if (value === undefined || !/^\d+$/.test(value)) throw new Error(USAGE);
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(USAGE);
      i += 1;
      rounds = parsed;
    } else if (arg.startsWith('-')) {
      throw new Error(USAGE);
    } else {
      if (root !== undefined) throw new Error(USAGE);
      root = arg;
    }
  }

  return {
    ...(root !== undefined ? { root } : {}),
    sourceRoots,
    ...(out !== undefined ? { out } : {}),
    ...(rounds !== undefined ? { rounds } : {}),
  };
}

/**
 * A ProcessHost over node:child_process `spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })`
 * (plus `cwd` only when the caller passes one): `write` writes stdin, `onStdout` hands each data
 * chunk on as a Uint8Array, `onExit` reports the exit code (null for a signal) once, on the
 * child's `close` event (so every stdout chunk came first), and also fires with null when the spawn
 * itself fails (an `error` event; once in all), `kill` sends SIGTERM.
 */
export function nodeProcessHost(): ProcessHost {
  return {
    spawn(command, args, options) {
      const child =
        options?.cwd !== undefined
          ? spawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'], cwd: options.cwd })
          : spawn(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'] });

      const exitListeners: ((code: number | null) => void)[] = [];
      let exited = false;
      let exitCode: number | null = null;

      function fireExit(code: number | null): void {
        if (exited) return;
        exited = true;
        exitCode = code;
        for (const listener of exitListeners) {
          listener(code);
        }
      }

      child.on('close', (code) => {
        fireExit(code);
      });
      child.on('error', () => {
        fireExit(null);
      });
      child.stdin.on('error', () => {});

      return {
        write(chunk) {
          if (!exited && !child.stdin.destroyed) {
            child.stdin.write(chunk);
          }
        },
        onStdout(listener) {
          child.stdout.on('data', (chunk: unknown) => {
            if (chunk instanceof Uint8Array) {
              listener(new Uint8Array(chunk));
            } else if (typeof chunk === 'string') {
              listener(new TextEncoder().encode(chunk));
            }
          });
        },
        onExit(listener) {
          if (exited) {
            listener(exitCode);
          } else {
            exitListeners.push(listener);
          }
        },
        kill() {
          if (!exited) {
            child.kill('SIGTERM');
          }
        },
      };
    },
  };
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
  /** U6c.3b: the latency loop's clock, in ms. Default: `performance.now()`. */
  readonly now?: () => number;
  /** U6c.3c: the oracle binary's version text (main.ts: `oracleVersion`); never rejects. */
  readonly oracleVersion: (command: string) => Promise<string>;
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
 * Decision 151 (U6c.3b): after the asks and `stats()`, before `close`, the same warm oracle
 * runs the latency loop: `readMachineLoad(io.readText)`, then `runSaveLoop` over the sites' distinct
 * files in site order (each its `io.readText` text and its sites in site order; `args.rounds ??
 * DEFAULT_ROUNDS`, SAVE_CONCURRENCY, `io.now`), then `readMachineLoad` again. The report adds
 * `latency: summarizeLatency(...)` and `budget: budgetReport(latency, run.resolveMs)`; neither
 * changes exitCode, the log line or the oracle degradation row (read before the loop).
 *
 * U6c.3c (decisions 151d, 154(5), 159): once the oracle is found, before any corpus runs,
 * `io.oracleVersion(command)` is asked once; every report's `oracle.version` is its answer. A row's
 * verdict is `stub-alias` when `isStubAlias(resolver, oracle answer, stubText)` holds, else
 * classify's; stubText is one `stubTextReader(io.readText)` for the whole run. The report's
 * `stubAliases` are the stub-alias rows in site order. They are not disagreements, so they change
 * neither exitCode nor the log line.
 *
 * A corpus whose runEngine rejects logs `<name>: <message>`; an openOracle that rejects logs `oracle
 * unavailable: <message>`; either returns 2 at once. Otherwise the largest report exitCode.
 */
export async function runHarness(
  args: HarnessArgs,
  io: HarnessIo,
  repoRoot: string,
): Promise<0 | 1 | 2> {
  const corpora: Corpus[] = [];
  if (args.root !== undefined) {
    const absRoot = resolve(args.root);
    corpora.push({ name: basename(absRoot), root: absRoot });
  } else {
    const fixturesDir = join(repoRoot, 'fixtures/resolver');
    for (const name of io.listDirs(fixturesDir)) {
      const goldenPath = join(fixturesDir, name, 'expected.tsv');
      if (io.isFile(goldenPath)) {
        corpora.push({ name, root: join(fixturesDir, name, 'ws'), goldenPath });
      }
    }
  }

  if (corpora.length === 0) {
    io.log('no corpus');
    return 2;
  }

  const command = findOracle(io.env, io.isFile);
  if (command === undefined) {
    io.log(`oracle unavailable: ${ORACLE_BINARY} not found`);
    return 2;
  }

  const version = await io.oracleVersion(command);
  const stubText = stubTextReader(io.readText);

  const outBase = args.out ?? join(repoRoot, 'test/harness/resolver/out');
  let maxExitCode: 0 | 1 = 0;

  /* oxlint-disable no-await-in-loop */
  for (const corpus of corpora) {
    let run: EngineRun;
    try {
      run = await runEngine({ root: corpus.root, sourceRoots: args.sourceRoots });
    } catch (error: unknown) {
      io.log(`${corpus.name}: ${errorMessage(error)}`);
      return 2;
    }

    let oracle: Oracle;
    try {
      oracle = await openOracle({
        host: io.host,
        command,
        root: corpus.root,
        files: distinctSiteFiles(run),
        readText: io.readText,
        timeoutMs: ORACLE_TIMEOUT_MS,
        maxRestarts: ORACLE_MAX_RESTARTS,
      });
    } catch (error: unknown) {
      io.log(`oracle unavailable: ${errorMessage(error)}`);
      return 2;
    }

    let replies: readonly OracleReply[];
    let oracleStats: OracleStats;
    let latency: LatencyReport;
    try {
      replies = await askAll(
        oracle,
        run.sites.map((entry) => entry.site),
        ORACLE_CONCURRENCY,
      );
      oracleStats = oracle.stats();
      const loopFiles = savedFiles(run, corpus.root, io.readText);
      const before = readMachineLoad(io.readText);
      const loopResult = await runSaveLoop({
        oracle,
        files: loopFiles,
        rounds: args.rounds ?? DEFAULT_ROUNDS,
        concurrency: SAVE_CONCURRENCY,
        now: io.now ?? (() => performance.now()),
      });
      const after = readMachineLoad(io.readText);
      latency = summarizeLatency(loopResult, { before, after });
    } finally {
      await oracle.close();
    }

    const budget = budgetReport(latency, run.resolveMs);

    const placeCtx: PlaceContext = {
      rootUri: pathToFileURL(corpus.root).href,
      indexed: new Set<string>(run.files),
      importRanges: run.importRanges,
    };

    const rows: SiteRow[] = run.sites.map((entry, idx) => {
      const reply = replies[idx];
      const oracleAnswer: OracleAnswer =
        reply === undefined
          ? { kind: 'unanswered', reason: 'unavailable' }
          : reply.kind === 'failed'
            ? { kind: 'unanswered', reason: reply.reason }
            : placeAnswer(entry.site, reply.locations, placeCtx);
      return {
        site: entry.site,
        resolver: entry.resolver,
        oracle: oracleAnswer,
        verdict: isStubAlias(entry.resolver, oracleAnswer, stubText)
          ? 'stub-alias'
          : classify(entry.resolver, oracleAnswer),
      };
    });

    const kinds = tabulate(rows);
    const disagreements = rows.filter((row) => row.verdict === 'disagree');
    const stubAliases = rows.filter((row) => row.verdict === 'stub-alias');
    const golden =
      corpus.goldenPath !== undefined
        ? checkGolden(parseGolden(io.readText(corpus.goldenPath)), rows, run.definitions)
        : undefined;
    const exitCode: 0 | 1 =
      disagreements.length > 0 || (golden !== undefined && golden.problems.length > 0) ? 1 : 0;

    const report: HarnessReport = {
      corpus: corpus.name,
      root: corpus.root,
      sourceRoots: args.sourceRoots,
      oracle: {
        command,
        version,
        server: oracle.server,
        pinned: PINNED_BASEDPYRIGHT,
      },
      files: run.files.length,
      kinds,
      disagreements,
      stubAliases,
      degradation: {
        engine: run.degradation,
        oracle: oracleStats,
      },
      ...(golden !== undefined ? { golden } : {}),
      exitCode,
      latency,
      budget,
    };

    const corpusOut = join(outBase, corpus.name);
    const jsonPath = join(corpusOut, 'report.json');
    const mdPath = join(corpusOut, 'report.md');
    io.writeText(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    io.writeText(mdPath, renderMarkdown(report));
    io.log(
      `${corpus.name}: ${exitCode === 0 ? 'PASS' : 'FAIL'}, ${String(disagreements.length)} disagreements, ${mdPath}`,
    );

    if (exitCode > maxExitCode) {
      maxExitCode = exitCode;
    }
  }
  /* oxlint-enable no-await-in-loop */

  return maxExitCode;
}
