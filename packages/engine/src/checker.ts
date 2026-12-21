// The basedpyright checker's composition pieces (sprint 91a part 1, controller decision 301):
// where the server is found (decision 141), the production ProcessHost it is spawned through, and
// the default link factory. REAL.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { BasedpyrightResolver, TsCheckerResolver } from '@cpg/resolve';
import type { ProcessHost, Resolver } from '@cpg/resolve';
import { TS_CHECKER_SOURCE } from './ts-checker-server';

/** Where the checker's server is, or why it is not available. */
export type CheckerLocation =
  | { readonly kind: 'found'; readonly command: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** What the engine hands `EngineDeps.createChecker` for one index pass. */
export interface CheckerLinkOptions {
  /** The server's path, as `CheckerLocation.command` found it. */
  readonly command: string;
  readonly host: ProcessHost;
  /** `perSiteMs` and `perFileMs` from config (`resolve.perSiteMs`, `resolve.perFileMs`); `warmupMs` 4000. */
  readonly budget: {
    readonly perSiteMs: number;
    readonly perFileMs: number;
    readonly warmupMs: number;
  };
}

/** A checker link; `warm`, where it has one, starts its server for a root before it is opened. */
export type WarmResolver = Resolver & { readonly warm?: (rootPath: string) => void };

/**
 * Decision 141. With `env.CPG_BASEDPYRIGHT` set (non-empty): found at that path when `isFile` says
 * so, else unavailable with reason `CPG_BASEDPYRIGHT is <path>, which is not a file` (never PATH).
 * Otherwise the first `<dir>/basedpyright-langserver` that `isFile` accepts over `env.PATH` split on
 * `:` in order, empty entries skipped; none (PATH unset or empty included): unavailable, `no
 * basedpyright-langserver on PATH`.
 */
export function locateBasedpyright(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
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
  return { kind: 'unavailable', reason: 'no basedpyright-langserver on PATH' };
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

/** The default `EngineDeps.createChecker`: BasedpyrightResolver on `[command, '--stdio']`, its budget. */
export function createBasedpyright(options: CheckerLinkOptions): Resolver {
  // REAL
  return new BasedpyrightResolver({
    host: options.host,
    command: [options.command, '--stdio'],
    readText: (p) => readFile(p, 'utf8'),
    realpath: (p) => realpath(p),
    budget: options.budget,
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
  });
}
