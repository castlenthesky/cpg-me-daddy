// Which ty a host gives the engine: the user's own, or the pinned release cpg downloads once (sprint 15D;
// loop 15 decisions 696 and 731). REAL. locateTy (../checker) is the search without a download.
import { isRecord } from '@cpg/model';
import { TY_VERSION } from '@cpg/resolve';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { isFileSync, locateTy, tysOnPath, type CheckerLocation, type TyAsk } from '../checker';
import { installTy, sha256Of, whyOf, type TyLimits } from './install';
import { TY_PINS, TY_RELEASES, type TyBuild } from './release';

type Env = Readonly<Record<string, string | undefined>>;

/** The machine cpg runs on, as far as a build of ty depends on it. */
export interface TyMachine {
  readonly platform: string;
  readonly arch: string;
  /** Linux's C library is musl. */
  readonly musl: boolean;
  /** The user's home folder, where the environment does not say it; undefined: none is known. */
  readonly home: string | undefined;
}

export interface TyFinderOptions {
  /** The host's environment: CPG_TY, CPG_TY_DOWNLOAD, PATH, the cache folder's and the proxy's variables. */
  readonly env: Env;
  /** Tells the user one line, before a download starts. Never the MCP server's stdout. */
  readonly say: (line: string) => void;
  /** Why this process's one download failed already, for a host whose engines do not share a finder. */
  readonly failed?: string | undefined;
  readonly onFailed?: (why: string) => void;
  /** Default: this machine. */
  readonly machine?: TyMachine | undefined;
  /** Default: TY_PINS and TY_RELEASES. */
  readonly release?: { readonly from: string; readonly build: TyBuild } | undefined;
  readonly limits?: TyLimits;
  /** How long `ty --version` may take, in ms. Default 5000. */
  readonly versionMs?: number;
}

/** Whether the C library is musl, by Node's report of a Linux process: it names the glibc, and no musl. */
export function isMusl(report: unknown): boolean {
  const header = isRecord(report) ? report['header'] : undefined;
  return !(isRecord(header) && typeof header['glibcVersionRuntime'] === 'string');
}

/** Node's report of this process. */
function ownReport(): unknown {
  // oxlint-disable-next-line prefer-destructuring -- no-env.test.ts lets no engine source destructure process
  const report = process.report;
  // Else the report looks up the name of each peer the process is connected to. @types/node lacks the key.
  const before: unknown = Reflect.get(report, 'excludeNetwork');
  Reflect.set(report, 'excludeNetwork', true);
  try {
    return report.getReport();
  } finally {
    Reflect.set(report, 'excludeNetwork', before);
  }
}

/** This machine. */
function thisMachine(): TyMachine {
  let home: string | undefined;
  try {
    home = homedir();
  } catch {
    home = undefined;
  }
  return {
    platform: process.platform,
    arch: process.arch,
    musl: process.platform === 'linux' && isMusl(ownReport()),
    home,
  };
}

const absolute = (path: string | undefined): string | undefined =>
  path !== undefined && isAbsolute(path) ? path : undefined;

/**
 * The user's cache folder: XDG_CACHE_HOME when it is absolute (its specification ignores another), else the
 * platform's own under the home folder. undefined: neither is known.
 */
export function cacheFolder(env: Env, { platform, home }: TyMachine): string | undefined {
  const local = platform === 'win32' ? absolute(env['LOCALAPPDATA']) : undefined;
  const known = absolute(env['XDG_CACHE_HOME']) ?? local;
  if (known !== undefined) return known;
  const user = absolute(env['HOME']) ?? absolute(home);
  if (user === undefined) return undefined;
  const own: Partial<Record<string, readonly string[]>> = {
    darwin: ['Library', 'Caches'],
    win32: ['AppData', 'Local'],
  };
  return join(user, ...(own[platform] ?? ['.cache']));
}

/** What `path --version` says its version is, if it says it is ty; undefined too when it does not run. */
function versionOf(path: string, ms: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(path, ['--version'], { timeout: ms, killSignal: 'SIGKILL' }, (error, stdout) => {
        resolve(error === null ? /^ty (\d\S*)/.exec(stdout)?.[1] : undefined);
      });
    } catch {
      // Node throws some failed spawns, such as of a file that is no program.
      resolve(undefined);
    }
  });
}

/** Why a run that was stopped has no ty. */
const STOPPED = 'its download was interrupted';

/** `path` is `build`'s program, a file that is something else, or no file. */
async function keptState(path: string, build: TyBuild): Promise<'whole' | 'damaged' | 'absent'> {
  if (!isFileSync(path)) return 'absent';
  const bytes = await readFile(path).catch(() => undefined);
  return bytes !== undefined && sha256Of(bytes) === build.program ? 'whole' : 'damaged';
}

/**
 * The `EngineDeps.locateTy` of the shipped hosts. Make one per process. In order:
 * 1. CPG_TY, whatever its version; set and no file: unavailable, and nothing else is looked at.
 * 2. The first `ty` on PATH whose `--version` is TY_VERSION's.
 * 3. The copy cpg keeps, `<cache>/cpg/ty/<version>/<target>/ty`, when its sha256 is the pinned one.
 * 4. The download of it, unless `ask.download` is false, CPG_TY_DOWNLOAD forbids it (any value but `on`), or
 *    it failed before. A kept copy that is something else is downloaded again and replaced, never run.
 * 5. Another version of ty on PATH, with a note that says why the pinned one is not used.
 * Else unavailable, with why. It never rejects.
 *
 * CPG_TY_DOWNLOAD is the environment's, as CPG_TY is, and no key of cpg.config.yaml: whether a machine may
 * use the network is not for a file checked in with the code to say.
 */
export function tyFinder(options: TyFinderOptions): (ask: TyAsk) => Promise<CheckerLocation> {
  const { env, say, onFailed, versionMs = 5000 } = options;
  let { failed, machine } = options;
  let running: Promise<string | undefined> | undefined;

  /** The download, once at a time and never again after it failed: why it did, else undefined. */
  function download(
    url: string,
    build: TyBuild,
    to: string,
    because: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    running ??= (async () => {
      say(
        `downloading ty ${TY_VERSION} (${(build.bytes / 1e6).toFixed(1)} MB) from ${url} to ${to}${because}; CPG_TY_DOWNLOAD=off forbids it`,
      );
      try {
        const { limits } = options;
        const request = { url, env, signal, ...(limits === undefined ? {} : { limits }) };
        await installTy(build, to, request);
        return undefined;
      } catch (error: unknown) {
        if (signal.aborted) return STOPPED;
        failed = `its download failed: ${whyOf(error)}`;
        onFailed?.(failed);
        return failed;
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  /** The kept copy's path, downloaded if need be, or why it cannot be had. */
  async function pinned(
    ask: TyAsk,
    because: string,
  ): Promise<{ readonly path: string } | { readonly why: string }> {
    machine ??= thisMachine();
    const { platform, arch, musl } = machine;
    const target = `${platform}-${arch}${platform === 'linux' ? (musl ? '-musl' : '-gnu') : ''}`;
    const { from = TY_RELEASES, build = TY_PINS[TY_VERSION][target] } = options.release ?? {};
    if (build === undefined) return { why: `its release has no build for ${target}` };
    const cache = cacheFolder(env, machine);
    if (cache === undefined)
      return { why: 'there is no folder to keep a download in; XDG_CACHE_HOME can name one' };
    const program = platform === 'win32' ? 'ty.exe' : 'ty';
    const path = join(cache, 'cpg', 'ty', TY_VERSION, target, program);
    const state = await keptState(path, build);
    if (state !== 'whole') {
      const lack =
        state === 'damaged' ? `the copy at ${path} is damaged` : 'none is downloaded yet';
      const allowed = env['CPG_TY_DOWNLOAD'] ?? '';
      if (allowed !== '' && allowed !== 'on')
        return { why: `${lack}, and CPG_TY_DOWNLOAD is ${allowed}` };
      if (failed !== undefined) return { why: failed };
      if (!ask.download) return { why: `${lack}; cpg index downloads it` };
      const reason = state === 'damaged' ? `; ${lack}` : because;
      const url = `${from}/${TY_VERSION}/ty-${build.name}`;
      let why = await download(url, build, path, reason, ask.signal);
      // It was another run's download, and that run was stopped: this one is not.
      while (why === STOPPED && !ask.signal.aborted)
        // oxlint-disable-next-line no-await-in-loop -- one download at a time
        why = await download(url, build, path, reason, ask.signal);
      // Another cpg may have put it there while this one failed to.
      if (why !== undefined && (await keptState(path, build)) !== 'whole') return { why };
    }
    return (await versionOf(path, versionMs)) === TY_VERSION
      ? { path }
      : { why: `the copy at ${path} is right but does not run here` };
  }

  return async (ask) => {
    if ((env['CPG_TY'] ?? '') !== '') {
      const named = locateTy(env, isFileSync);
      return named.kind === 'found' ? { ...named, how: 'named by CPG_TY' } : named;
    }
    const passed: string[] = [];
    let other: { readonly command: string; readonly version: string } | undefined;
    for (const command of tysOnPath(env).filter(isFileSync)) {
      // oxlint-disable-next-line no-await-in-loop -- PATH's order: a later one is asked only when needed
      const version = await versionOf(command, versionMs);
      if (version === TY_VERSION) return { kind: 'found', command, how: `ty ${version} on PATH` };
      passed.push(`${command} is ${version === undefined ? 'not ty' : `ty ${version}`}`);
      if (version !== undefined) other ??= { command, version };
    }
    const on = passed.length === 0 ? '' : ` (${passed.join(', ')})`;
    const because = on === '' ? '' : `; cpg is tested with it and passes over the one on PATH${on}`;
    const found = await pinned(ask, because);
    if ('path' in found)
      return { kind: 'found', command: found.path, how: `ty ${TY_VERSION}, downloaded by cpg` };
    if (other !== undefined)
      return {
        kind: 'found',
        command: other.command,
        how: `ty ${other.version} on PATH`,
        note: `ty ${TY_VERSION} is not used: ${found.why}`,
      };
    return { kind: 'unavailable', reason: `no ty ${TY_VERSION} on PATH${on}, and ${found.why}` };
  };
}
