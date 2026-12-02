// FalkorConfig: everything the package needs, fully resolved by the caller (U5.1.2). Ported from
// 27361a3 config.ts minus envNames/acquisition (spawned pipeline, ND-2) and minus every env read: a
// caller (cpg's store, which takes the CLI's resolved config) hands in plain values (C-STORE may_not:
// read config from the host).
// REAL: the types, the constants and defineFalkorConfig.

import { unsupportedModeRemedy } from './server/remedies';
import { ServerError, type ServerMode } from './server/types';

/** How failures name the caller's own settings in their remedies. */
export interface FalkorBranding {
  /** e.g. "cpg". */
  readonly productName: string;
  /** e.g. "`store.falkor.mode`": the setting a user edits to change mode. */
  readonly modeSetting: string;
  readonly hostSetting: string;
  readonly portSetting: string;
}

export const DEFAULT_BRANDING: FalkorBranding = {
  productName: 'falkordb-service',
  modeSetting: '`mode`',
  hostSetting: '`host`',
  portSetting: '`port`',
};

/** The image docker mode runs and the compose files pin (verified live in the archive). */
export const DEFAULT_DOCKER_IMAGE = 'falkordb/falkordb:v4.20.4';

/** Defaults for the two timeouts (03-architecture §12: 30000/60000, never 1000). */
export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;

/** Where to reach FalkorDB and how long one query may run. */
export interface FalkorConnectionConfig {
  readonly host: string;
  /** TCP port. docker mode may pass 0 to let the OS pick; the client connects to the bound endpoint. */
  readonly port: number;
  readonly password?: string;
  /** Graph key: every query the client issues is scoped to it. */
  readonly graph: string;
  /** Server-side `TIMEOUT <ms>` default for a statement that names none. */
  readonly queryTimeoutMs: number;
  /**
   * Client socket timeout for a write, ms. MUST be >= 2 * queryTimeoutMs (C-STORE INV-19: a timed-out
   * write overshoots ~1.7x on rollback). defineFalkorConfig defaults it to 2 * queryTimeoutMs and
   * refuses a smaller value.
   */
  readonly writeSocketTimeoutMs: number;
}

/** How a FalkorDB is obtained and how long to wait for it. */
export interface FalkorServerConfig {
  readonly mode: ServerMode;
  /** Ceiling on waiting for PING after docker starts the container. */
  readonly readyTimeoutMs: number;
  /** Ceiling on the remote reachability probe. */
  readonly connectTimeoutMs: number;
  /** docker only: the image to run. */
  readonly image: string;
  /** docker only: the docker executable. */
  readonly dockerPath: string;
  /** docker only: extra `docker run` arguments. */
  readonly runArgs: readonly string[];
}

export interface FalkorConfig {
  readonly branding: FalkorBranding;
  readonly connection: FalkorConnectionConfig;
  readonly server: FalkorServerConfig;
}

type Overrides<T> = { readonly [K in keyof T]?: T[K] | undefined };

/** What a caller may pass; anything omitted takes the package default. */
export interface FalkorConfigInput {
  readonly branding?: Overrides<FalkorBranding>;
  readonly connection?: Overrides<FalkorConnectionConfig>;
  /**
   * `mode` is typed `string` on input on purpose: an untyped caller asking for 'spawned' gets the
   * ServerError('unsupported_mode') whose remedy points at docker, not a type error it never sees.
   */
  readonly server?: Overrides<Omit<FalkorServerConfig, 'mode'>> & { readonly mode?: string };
}

const SERVER_MODES: readonly string[] = ['remote', 'docker'] satisfies readonly ServerMode[];

function isServerMode(value: string): value is ServerMode {
  return SERVER_MODES.includes(value);
}

/** A positive finite number, or a plain Error naming the setting. */
function positive(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number of milliseconds, got ${String(value)}.`);
  }
  return value;
}

/**
 * Resolves `input` over the defaults: host 127.0.0.1, port 6379 is NOT a default (remote mode with
 * no port is refused: the conventional port belongs to someone else), graph required, queryTimeoutMs
 * 30000, writeSocketTimeoutMs 2 * queryTimeoutMs, mode 'remote', readyTimeoutMs 30000,
 * connectTimeoutMs 2000, image DEFAULT_DOCKER_IMAGE, dockerPath 'docker', runArgs [].
 * Throws ServerError('unsupported_mode') for any mode but remote/docker (remedy names
 * branding.modeSetting and docker), and a plain Error when writeSocketTimeoutMs < 2 * queryTimeoutMs.
 */
export function defineFalkorConfig(input: FalkorConfigInput): FalkorConfig {
  // REAL
  const b = input.branding ?? {};
  const branding: FalkorBranding = {
    productName: b.productName ?? DEFAULT_BRANDING.productName,
    modeSetting: b.modeSetting ?? DEFAULT_BRANDING.modeSetting,
    hostSetting: b.hostSetting ?? DEFAULT_BRANDING.hostSetting,
    portSetting: b.portSetting ?? DEFAULT_BRANDING.portSetting,
  };

  const s = input.server ?? {};
  const mode = s.mode ?? 'remote';
  if (!isServerMode(mode)) {
    throw new ServerError('unsupported_mode', `Unsupported FalkorDB server mode '${mode}'.`, {
      remedy: unsupportedModeRemedy(branding, mode),
    });
  }

  const c = input.connection ?? {};
  const graph = c.graph;
  if (graph === undefined || graph === '') {
    throw new Error('connection.graph is required: every query is scoped to one graph key.');
  }

  let port = c.port;
  if (port === undefined) {
    if (mode === 'remote') {
      throw new Error(
        `remote mode needs an explicit ${branding.portSetting}: there is no default port ` +
          '(the conventional Redis port belongs to whoever already runs a server on it).',
      );
    }
    port = 0;
  }
  const minPort = mode === 'remote' ? 1 : 0;
  if (!Number.isInteger(port) || port < minPort || port > 65_535) {
    throw new Error(
      `${branding.portSetting} must be an integer in ${minPort}..65535, got ${port}.`,
    );
  }

  const queryTimeoutMs = positive(
    'connection.queryTimeoutMs',
    c.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS,
  );
  const writeSocketTimeoutMs = positive(
    'connection.writeSocketTimeoutMs',
    c.writeSocketTimeoutMs ?? 2 * queryTimeoutMs,
  );
  if (writeSocketTimeoutMs < 2 * queryTimeoutMs) {
    throw new Error(
      `connection.writeSocketTimeoutMs (${writeSocketTimeoutMs}) must be >= 2 * queryTimeoutMs ` +
        `(${2 * queryTimeoutMs}): a timed-out write overshoots ~1.7x while it rolls back (C-STORE INV-19).`,
    );
  }

  return {
    branding,
    connection: {
      host: c.host ?? '127.0.0.1',
      port,
      ...(c.password === undefined ? {} : { password: c.password }),
      graph,
      queryTimeoutMs,
      writeSocketTimeoutMs,
    },
    server: {
      mode,
      readyTimeoutMs: positive('server.readyTimeoutMs', s.readyTimeoutMs ?? 30_000),
      connectTimeoutMs: positive('server.connectTimeoutMs', s.connectTimeoutMs ?? 2_000),
      image: s.image ?? DEFAULT_DOCKER_IMAGE,
      dockerPath: s.dockerPath ?? 'docker',
      runArgs: [...(s.runArgs ?? [])],
    },
  };
}
