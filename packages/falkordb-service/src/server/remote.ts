// remote mode: the user already runs FalkorDB; this package only connects and owns no lifecycle
// (stop() does nothing). 27361a3 services/server/remote.ts (its `probe: false` switch dropped: a
// remote that does not answer PING is reported here, not at the first query). REAL.

import type { FalkorConfig } from '../config';
import { ping } from './redis';
import { remoteUnreachableRemedy } from './remedies';
import { ServerError, type ServerHandle, type ServerManager } from './types';

export class RemoteServerManager implements ServerManager {
  readonly mode = 'remote' as const;

  constructor(private readonly config: FalkorConfig) {}

  /** Probes PING within connectTimeoutMs; unreachable -> ServerError('remote_unreachable'). */
  async start(): Promise<ServerHandle> {
    // REAL
    const { host, port, password } = this.config.connection;
    const timeoutMs = this.config.server.connectTimeoutMs;
    const reachable = await ping({
      host,
      port,
      timeoutMs,
      ...(password === undefined ? {} : { password }),
    });
    if (!reachable) {
      throw new ServerError(
        'remote_unreachable',
        `No FalkorDB answered PING at ${host}:${port} within ${timeoutMs} ms.`,
        { remedy: remoteUnreachableRemedy(this.config.branding) },
      );
    }
    return {
      mode: this.mode,
      endpoint: { host, port },
      stop: async (): Promise<void> => {
        // A remote server is not ours to stop.
      },
    };
  }
}
