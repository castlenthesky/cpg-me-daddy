// The server lifecycle sub-service: picks the manager for the configured mode, starts it, and
// remembers the handle so the facade can stop it (27361a3 services/server/index.ts, spawned removed).
// REAL: createServerManager, ServerService.

import type { FalkorConfig } from '../config';
import { DockerServerManager, type DockerServerDeps } from './docker';
import { RemoteServerManager } from './remote';
import { unsupportedModeRemedy } from './remedies';
import {
  ServerError,
  type ServerEndpoint,
  type ServerHandle,
  type ServerManager,
  type ServerMode,
} from './types';

export type ServerServiceDeps = DockerServerDeps;

/**
 * The manager for `config.server.mode`. Any mode but remote/docker (spawned included, typed or not)
 * throws ServerError('unsupported_mode') with unsupportedModeRemedy.
 */
export function createServerManager(config: FalkorConfig, deps?: ServerServiceDeps): ServerManager {
  // REAL
  const mode: string = config.server.mode;
  switch (mode) {
    case 'remote':
      return new RemoteServerManager(config);
    case 'docker':
      return new DockerServerManager(config, deps);
    default:
      throw new ServerError('unsupported_mode', `Unsupported FalkorDB server mode '${mode}'.`, {
        remedy: unsupportedModeRemedy(config.branding, mode),
      });
  }
}

export class ServerService {
  private readonly manager: ServerManager;
  private handle: ServerHandle | undefined;

  constructor(
    private readonly config: FalkorConfig,
    deps: ServerServiceDeps = {},
  ) {
    this.manager = createServerManager(config, deps);
  }

  get mode(): ServerMode {
    // REAL
    return this.config.server.mode;
  }

  /** Where the running server is reached; undefined before start(). Connect to THIS, not config. */
  get endpoint(): ServerEndpoint | undefined {
    // REAL
    return this.handle?.endpoint;
  }

  /** Starts the server, or returns the handle of a previous start. */
  async start(): Promise<ServerHandle> {
    // REAL
    this.handle ??= await this.manager.start();
    return this.handle;
  }

  /** Idempotent; a remote server is never stopped. */
  async stop(): Promise<void> {
    // REAL
    const running = this.handle;
    this.handle = undefined;
    await running?.stop();
  }
}
