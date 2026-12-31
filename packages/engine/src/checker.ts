// The basedpyright checker's composition pieces (sprint 91a part 1, controller decision 301):
// where the server is found (decision 141), the production ProcessHost it is spawned through, and
// the default link factory. REAL.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readFile, realpath } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { BasedpyrightResolver, TsCheckerResolver, TyResolver } from '@cpg/resolve';
import type { ProcessHost, PythonFiles, Resolver, TySearch } from '@cpg/resolve';
import { TS_CHECKER_SOURCE } from './ts-checker-server';

/** Where the checker's server is, or why it is not available. */
export type CheckerLocation =
  | {
      readonly kind: 'found';
      readonly command: string;
      /** How it was found, for resolution-health. */
      readonly how?: string;
      /** A warning for the index's report. */
      readonly note?: string;
    }
  | { readonly kind: 'unavailable'; readonly reason: string };

/**
 * 2026-12-22: a checker's budget in an index pass when config gives none. A checker is never asked on
 * a save, so these caps only stop a hung server; config's `resolve.checker.*` overrides them.
 */
export const CHECKER_PER_FILE_MS = 600_000;
export const CHECKER_PER_SITE_MS = 30_000;

/** What the engine hands `EngineDeps.createChecker` for one index pass. */
export interface CheckerLinkOptions {
  /** The server's path, as `CheckerLocation.command` found it. */
  readonly command: string;
  readonly host: ProcessHost;
  /** `perSiteMs` and `perFileMs` from config (`resolve.checker.perSiteMs`, `.perFileMs`); `warmupMs` 4000. */
  readonly budget: {
    readonly perSiteMs: number;
    readonly perFileMs: number;
    readonly warmupMs: number;
  };
  /**
   * Owner request 2026-12-22: the link fills (it is asked last), so an answer in the standard
   * library or an installed library is `external` (`LspLinkOptions.outsideExternal`). Default false.
   */
  readonly outsideExternal?: boolean;
}

/** What the engine says when it asks `EngineDeps.locateTy`. */
export interface TyAsk {
  /** The run's own: it ends a download. */
  readonly signal: AbortSignal;
  /** Whether ty may be downloaded for this run (`IndexRequest.download`). */
  readonly download: boolean;
}

/** What the engine hands `EngineDeps.createTy` for one index pass (loop 15 decision 676). */
export interface TyLinkOptions extends CheckerLinkOptions {
  /** Where ty searches, and what it is not shown (loop 15 decisions 678 and 686). */
  readonly search: TySearch;
  /** The pass's Python files, whose classes ty is asked about first (loop 15 decision 715). */
  readonly files?: PythonFiles;
  /** Adds a warning to the index's report. */
  readonly onWarning: (message: string) => void;
}

/** A checker link; `warm`, where it has one, starts its server for a root before it is opened. */
export type WarmResolver = Resolver & { readonly warm?: (rootPath: string) => void };

/**
 * Decision 141. With `env.CPG_BASEDPYRIGHT` set (non-empty): found at that path when `isFile` says
 * so, else unavailable with reason `CPG_BASEDPYRIGHT is <path>, which is not a file` (never PATH).
 * Otherwise the first `<dir>/basedpyright-langserver` that `isFile` accepts over `env.PATH` split on
 * `:` in order, empty entries skipped. Then (owner decision 2026-12-22: basedpyright is on by
 * default) `bundled`, the server installed with cpg (`bundledBasedpyright()`), when `isFile` accepts
 * it. None: unavailable, `no basedpyright-langserver on PATH` (`..., and none installed with cpg`
 * when `bundled` was given).
 */
export function locateBasedpyright(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
  bundled?: string,
): CheckerLocation {
  // REAL
  const override = env['CPG_BASEDPYRIGHT'];
  if (override !== undefined && override !== '') {
    return isFile(override)
      ? { kind: 'found', command: override }
      : { kind: 'unavailable', reason: `CPG_BASEDPYRIGHT is ${override}, which is not a file` };
  }
  for (const dir of (env['PATH'] ?? '').split(':')) {
    if (dir === '') continue;
    const candidate = join(dir, 'basedpyright-langserver');
    if (isFile(candidate)) return { kind: 'found', command: candidate };
  }
  if (bundled === undefined)
    return { kind: 'unavailable', reason: 'no basedpyright-langserver on PATH' };
  if (isFile(bundled)) return { kind: 'found', command: bundled };
  return {
    kind: 'unavailable',
    reason: 'no basedpyright-langserver on PATH, and none installed with cpg',
  };
}

/**
 * The basedpyright language server installed with @cpg/engine (its dependency `basedpyright`):
 * `basedpyright/langserver.index.js` as this module resolves it, or undefined when it cannot.
 */
export function bundledBasedpyright(): string | undefined {
  // REAL (owner decision 2026-12-22)
  try {
    return createRequire(__filename).resolve('basedpyright/langserver.index.js');
  } catch {
    return undefined;
  }
}

/** `statSync(path).isFile()`, false when it throws. */
export function isFileSync(path: string): boolean {
  // REAL
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The default `EngineDeps.locateChecker`: the engine reads no environment (no-env.test), so a host
 * that does not say where the server is gets `this host does not look for basedpyright-langserver`.
 */
export function hostDoesNotLook(): CheckerLocation {
  // REAL
  return { kind: 'unavailable', reason: 'this host does not look for basedpyright-langserver' };
}

/**
 * The default `EngineDeps.createChecker`: BasedpyrightResolver on `[command, '--stdio']` (a `.js`
 * command `[process.execPath, command, '--stdio']`), its budget.
 */
export function createBasedpyright(options: CheckerLinkOptions): Resolver {
  // REAL
  return new BasedpyrightResolver({
    host: options.host,
    // A .js server (the one installed with cpg) is run by this process's node, as the TypeScript
    // checker's is: a host's PATH may have no node.
    command: options.command.endsWith('.js')
      ? [process.execPath, options.command, '--stdio']
      : [options.command, '--stdio'],
    readText: (p) => readFile(p, 'utf8'),
    realpath: (p) => realpath(p),
    budget: options.budget,
    ...(options.outsideExternal === true ? { outsideExternal: true } : {}),
  });
}

/** Every path `ty` may have on PATH, in its order, empty entries skipped. */
export const tysOnPath = (env: Readonly<Record<string, string | undefined>>): readonly string[] =>
  (env['PATH'] ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '')
    .map((dir) => join(dir, process.platform === 'win32' ? 'ty.exe' : 'ty'));

/**
 * The search without a download and without asking a file what it is (`tyFinder`, ./ty/find, is the hosts').
 * Loop 15 decision 677. With `env.CPG_TY` set (non-empty): found at that path when `isFile` says so, else
 * unavailable, `CPG_TY is <path>, which is not a file` (never PATH). Otherwise the first `<dir>/ty` that
 * `isFile` accepts over `env.PATH` split on `:`, empty entries skipped; then `bundled`, when `isFile`
 * accepts it. None: unavailable, `no ty on PATH`.
 */
export function locateTy(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
  bundled?: string,
): CheckerLocation {
  const override = env['CPG_TY'];
  if (override !== undefined && override !== '') {
    return isFile(override)
      ? { kind: 'found', command: override }
      : { kind: 'unavailable', reason: `CPG_TY is ${override}, which is not a file` };
  }
  const command = [...tysOnPath(env), ...(bundled === undefined ? [] : [bundled])].find(isFile);
  return command === undefined
    ? { kind: 'unavailable', reason: 'no ty on PATH' }
    : { kind: 'found', command };
}

/** The default `EngineDeps.locateTy`: `this host does not look for ty`. */
export function hostDoesNotLookForTy(): CheckerLocation {
  return { kind: 'unavailable', reason: 'this host does not look for ty' };
}

/** The default `EngineDeps.createTy`: TyResolver on `[command, 'server']`. */
export function createTy(options: TyLinkOptions): Resolver {
  return new TyResolver({
    host: options.host,
    command: [options.command, 'server'],
    readText: (p) => readFile(p, 'utf8'),
    realpath: (p) => realpath(p),
    budget: options.budget,
    search: options.search,
    ...(options.files !== undefined ? { files: options.files } : {}),
    onWarning: options.onWarning,
    ...(options.outsideExternal === true ? { outsideExternal: true } : {}),
  });
}

/**
 * A ProcessHost over node:child_process `spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })`
 * (plus `cwd` only when given): `write` writes stdin (nothing once the child exited), `onStdout`
 * hands each chunk on as a Uint8Array, `onExit` reports the exit code (null for a signal) once, on
 * the child's `close` (every stdout chunk first) or on a failed spawn (`error`), and at once to a
 * listener registered after it; `kill` sends SIGTERM to a child that has not exited.
 */
export function nodeProcessHost(): ProcessHost {
  // REAL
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

/**
 * U9.1.3 (controller decision 542): where the TypeScript checker's `typescript` is, for the
 * workspace at `root`. With `env.CPG_TYPESCRIPT` set (non-empty) to V: found at V when `isFile(V)`,
 * else at `<V>/lib/typescript.js` when that is a file, else unavailable, `CPG_TYPESCRIPT is <V>,
 * which is neither a file nor a typescript package` (the workspace is not searched). Otherwise
 * found at `<root>/node_modules/typescript/lib/typescript.js` when that is a file (the workspace's
 * own TypeScript, as tsserver uses), else unavailable, `no node_modules/typescript in the
 * workspace; set CPG_TYPESCRIPT`.
 */
export function locateTypescript(
  env: Readonly<Record<string, string | undefined>>,
  root: string,
  isFile: (path: string) => boolean,
): CheckerLocation {
  // REAL (U9.1.3)
  const override = env['CPG_TYPESCRIPT'];
  if (override !== undefined && override !== '') {
    if (isFile(override)) return { kind: 'found', command: override };
    const lib = join(override, 'lib', 'typescript.js');
    if (isFile(lib)) return { kind: 'found', command: lib };
    return {
      kind: 'unavailable',
      reason: `CPG_TYPESCRIPT is ${override}, which is neither a file nor a typescript package`,
    };
  }
  const own = join(root, 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (isFile(own)) return { kind: 'found', command: own };
  return {
    kind: 'unavailable',
    reason: 'no node_modules/typescript in the workspace; set CPG_TYPESCRIPT',
  };
}

/** The default `EngineDeps.locateTypescript`: `this host does not look for typescript`. */
export function hostDoesNotLookForTypescript(): CheckerLocation {
  // REAL
  return { kind: 'unavailable', reason: 'this host does not look for typescript' };
}

/**
 * The default `EngineDeps.createTsChecker`: TsCheckerResolver on `[process.execPath, '-e',
 * TS_CHECKER_SOURCE, command]` (the server is this package's own, run by the running Node.js; a host
 * whose `process.execPath` is no Node.js, such as VS Code's, must pass its own), through
 * `options.host`, with `options.budget`, reading files and realpaths from node:fs.
 */
export function createTsChecker(options: CheckerLinkOptions): WarmResolver {
  // REAL (U9.1.3)
  return new TsCheckerResolver({
    host: options.host,
    command: [process.execPath, '-e', TS_CHECKER_SOURCE, options.command],
    readText: (p) => readFile(p, 'utf8'),
    realpath: (p) => realpath(p),
    budget: options.budget,
    ...(options.outsideExternal === true ? { outsideExternal: true } : {}),
  });
}
