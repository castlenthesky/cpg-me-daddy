// Server lifecycle vocabulary (U5.1.2; ported from 27361a3 services/server/types.ts minus the spawned codes).
// REAL: types, ServerError, isServerError.

/** How failures name the caller's own settings in their remedies. */
export interface FalkorBranding {
  /** e.g. "cpg". */
  readonly productName: string;
  /** e.g. "`store.falkor.mode`": the setting a user edits to change mode. */
  readonly modeSetting: string;
  readonly hostSetting: string;
  readonly portSetting: string;
}

/** How a running FalkorDB is obtained. Spawned mode is absent (ND-2). */
export type ServerMode = 'remote' | 'docker';

/** Where a running FalkorDB can be reached. */
export interface ServerEndpoint {
  readonly host: string;
  readonly port: number;
}

/** A running server the client may talk to. `stop()` is idempotent. */
export interface ServerHandle {
  readonly mode: ServerMode;
  readonly endpoint: ServerEndpoint;
  /** Opaque handle for the underlying runtime (container id): diagnostics only. */
  readonly runtimeId?: string;
  stop(): Promise<void>;
}

/** Owns the lifecycle of one FalkorDB instance. Remote owns nothing; docker starts and stops a container. */
export interface ServerManager {
  readonly mode: ServerMode;
  start(): Promise<ServerHandle>;
}

/** Machine-readable failure reasons; every one carries a remedy an installed user can act on. */
export type ServerErrorCode =
  | 'unsupported_mode'
  | 'docker_not_found'
  | 'server_start_failed'
  | 'server_not_ready'
  | 'remote_unreachable';

export interface ServerErrorOptions {
  /** What the user should do about it. Always present. */
  readonly remedy: string;
  readonly cause?: unknown;
  /** Tail of the container log, when there is one. */
  readonly detail?: string;
}

/** A failure the user can act on. `message` is the headline; `remedy` is the fix. */
export class ServerError extends Error {
  readonly code: ServerErrorCode;
  readonly remedy: string;
  readonly detail: string | undefined;

  constructor(code: ServerErrorCode, message: string, options: ServerErrorOptions) {
    // REAL
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ServerError';
    this.code = code;
    this.remedy = options.remedy;
    this.detail = options.detail;
  }

  /** One block for a CLI stderr dump. */
  override toString(): string {
    // REAL
    const parts = [`${this.name} [${this.code}]: ${this.message}`, `  -> ${this.remedy}`];
    if (this.detail !== undefined && this.detail !== '') parts.push(`  detail: ${this.detail}`);
    return parts.join('\n');
  }
}

/** Narrowing helper for callers that catch broadly. */
export function isServerError(value: unknown): value is ServerError {
  // REAL
  return value instanceof ServerError;
}
