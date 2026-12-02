// docker mode: run the pinned falkordb/falkordb image on an OS-chosen port (27361a3
// services/server/docker.ts). The only mode that needs no local redis-server, which is why every
// unsupported-mode remedy points here. REAL: detectDocker, DockerServerManager.

import { execFile } from 'node:child_process';
import type { FalkorConfig } from '../config';
import { findFreePort, waitForReady } from './redis';
import { dockerMissingRemedy, dockerStartRemedy } from './remedies';
import { ServerError, type ServerHandle, type ServerManager } from './types';

/** What one docker invocation produced. `code` is 0 on success. */
export interface DockerRunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `bin args`; rejects ONLY when `bin` cannot be executed at all (ENOENT, EACCES). */
export type DockerRunner = (bin: string, args: readonly string[]) => Promise<DockerRunResult>;

export interface DockerServerDeps {
  readonly log?: (message: string) => void;
  /** Injected in tests. Default: node:child_process execFile. */
  readonly run?: DockerRunner;
}

const CANNOT_EXECUTE = new Set(['ENOENT', 'EACCES', 'ENOTDIR']);

const execRunner: DockerRunner = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, [...args], { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout, stderr });
        return;
      }
      if (typeof error.code === 'string' && CANNOT_EXECUTE.has(error.code)) {
        reject(error);
        return;
      }
      resolve({ code: typeof error.code === 'number' ? error.code : 1, stdout, stderr });
    });
  });

/**
 * `docker --version`'s first line, or undefined when docker is absent or fails (never throws). cpg
 * doctor's "docker present" check reads it.
 */
export async function detectDocker(
  dockerPath = 'docker',
  run: DockerRunner = execRunner,
): Promise<string | undefined> {
  // REAL
  try {
    const result = await run(dockerPath, ['--version']);
    if (result.code !== 0) return undefined;
    const line = result.stdout.split('\n')[0]?.trim() ?? '';
    return line === '' ? undefined : line;
  } catch {
    return undefined;
  }
}

export class DockerServerManager implements ServerManager {
  readonly mode = 'docker' as const;

  constructor(
    private readonly config: FalkorConfig,
    private readonly deps: DockerServerDeps = {},
  ) {}

  /**
   * `docker run --detach --rm --publish <host>:<port>:6379 <runArgs> <image>`, waitForReady, a
   * handle whose stop() removes the container (`docker rm --force`). docker absent ->
   * ServerError('docker_not_found'); run fails -> 'server_start_failed'; no PONG in time ->
   * 'server_not_ready' (the container is removed first).
   */
  async start(): Promise<ServerHandle> {
    // REAL
    const { image, dockerPath, runArgs, readyTimeoutMs, connectTimeoutMs } = this.config.server;
    const { host, password } = this.config.connection;
    const run = this.deps.run ?? execRunner;
    const configured = this.config.connection.port;
    const port = configured > 0 ? configured : await findFreePort(host);

    let result: DockerRunResult;
    try {
      result = await run(dockerPath, [
        'run',
        '--detach',
        '--rm',
        '--publish',
        `${host}:${port}:6379`,
        ...runArgs,
        image,
      ]);
    } catch (cause) {
      throw new ServerError('docker_not_found', `Could not execute '${dockerPath}'.`, {
        remedy: dockerMissingRemedy(this.config.branding),
        cause,
      });
    }
    if (result.code !== 0) {
      throw new ServerError('server_start_failed', `\`docker run ${image}\` failed.`, {
        remedy: dockerStartRemedy(this.config.branding),
        detail: (result.stderr === '' ? result.stdout : result.stderr).trim().slice(-2_000),
      });
    }

    const containerId = result.stdout.trim();
    const short = containerId.slice(0, 12);
    this.deps.log?.(`Started ${image} as ${short} on ${host}:${port}`);
    const remove = async (): Promise<void> => {
      await run(dockerPath, ['rm', '--force', containerId]).catch(() => undefined);
    };

    try {
      await waitForReady({
        host,
        port,
        timeoutMs: connectTimeoutMs,
        readyTimeoutMs,
        branding: this.config.branding,
        detail: `container ${short}`,
        ...(password === undefined ? {} : { password }),
      });
    } catch (error) {
      await remove();
      throw error;
    }

    let stopped = false;
    return {
      mode: this.mode,
      endpoint: { host, port },
      runtimeId: containerId,
      stop: async (): Promise<void> => {
        if (stopped) return;
        stopped = true;
        await remove();
      },
    };
  }
}
