// The basedpyright checker's composition pieces (sprint 91a part 1, controller decision 301):
// where the server is found (decision 141), the production ProcessHost it is spawned through, and
// the default link factory. SEAT: every function throws until 91a's implementation.
import type { ProcessHost, Resolver } from '@cpg/resolve';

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

/**
 * Decision 141. With `env.CPG_BASEDPYRIGHT` set (non-empty): found at that path when `isFile` says
 * so, else unavailable with reason `CPG_BASEDPYRIGHT is <path>, which is not a file` (never PATH).
 * Otherwise the first `<dir>/basedpyright-langserver` that `isFile` accepts over `env.PATH` split on
 * `:` in order, empty entries skipped; none (PATH unset or empty included): unavailable, `no
 * basedpyright-langserver on PATH`.
 */
export function locateBasedpyright(
  _env: Readonly<Record<string, string | undefined>>,
  _isFile: (path: string) => boolean,
): CheckerLocation {
  // SEAT
  throw new Error('SEAT: locateBasedpyright (sprint 91a)');
}

/** `statSync(path).isFile()`, false when it throws. */
export function isFileSync(_path: string): boolean {
  // SEAT
  throw new Error('SEAT: isFileSync (sprint 91a)');
}

/**
 * The default `EngineDeps.locateChecker`: the engine reads no environment (no-env.test), so a host
 * that does not say where the server is gets `this host does not look for basedpyright-langserver`.
 */
export function hostDoesNotLook(): CheckerLocation {
  // SEAT
  throw new Error('SEAT: hostDoesNotLook (sprint 91a)');
}

/** The default `EngineDeps.createChecker`: BasedpyrightResolver on `[command, '--stdio']`, its budget. */
export function createBasedpyright(_options: CheckerLinkOptions): Resolver {
  // SEAT
  throw new Error('SEAT: createBasedpyright (sprint 91a)');
}

/**
 * A ProcessHost over node:child_process `spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })`
 * (plus `cwd` only when given): `write` writes stdin (nothing once the child exited), `onStdout`
 * hands each chunk on as a Uint8Array, `onExit` reports the exit code (null for a signal) once, on
 * the child's `close` (every stdout chunk first) or on a failed spawn (`error`), and at once to a
 * listener registered after it; `kill` sends SIGTERM to a child that has not exited.
 */
export function nodeProcessHost(): ProcessHost {
  // SEAT
  throw new Error('SEAT: nodeProcessHost (sprint 91a)');
}
