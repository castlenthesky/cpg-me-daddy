// Which ty a host gives the engine: the user's own, or the pinned release cpg downloads once (sprint 15D;
// loop 15 decisions 696 and 731). SEAT. locateTy (../checker) is the search without a download.
import type { CheckerLocation, TyAsk } from '../checker';
import type { TyLimits } from './install';
import type { TyBuild } from './release';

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

/** Whether the C library is musl, by Node's report of a Linux process: it names the glibc, and no musl. SEAT. */
export function isMusl(_report: unknown): boolean {
  throw new Error('SEAT: isMusl (sprint 15D)');
}

/**
 * The user's cache folder: XDG_CACHE_HOME when it is absolute (its specification ignores another), else the
 * platform's own under the home folder. undefined: neither is known.
 */
export function cacheFolder(_env: Env, _machine: TyMachine): string | undefined {
  throw new Error('SEAT: cacheFolder (sprint 15D)');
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
export function tyFinder(_options: TyFinderOptions): (ask: TyAsk) => Promise<CheckerLocation> {
  return () => Promise.reject(new Error('SEAT: tyFinder (sprint 15D)'));
}
