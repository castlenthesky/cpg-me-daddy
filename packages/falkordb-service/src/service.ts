// FalkorService: the facade (27361a3 service.ts). startFalkorService runs the only order that works:
// obtain a server, read the endpoint it bound, connect ONE client to it, inject it into every
// sub-service. The archive's static FalkorService.start became a function returning an interface.
// REAL.

import { FalkorClient } from './client';
import type { FalkorConfig } from './config';
import { AdminService } from './services/admin';
import { GraphService } from './services/graph';
import { ServerService, type ServerServiceDeps } from './server/index';
import type { ServerEndpoint } from './server/types';

export interface FalkorServiceDeps extends ServerServiceDeps {
  /** Injected in tests to run the services against a fake connection. */
  readonly connect?: (config: FalkorConfig, endpoint: ServerEndpoint) => Promise<FalkorClient>;
}

export interface FalkorService {
  readonly config: FalkorConfig;
  readonly client: FalkorClient;
  readonly graph: GraphService;
  readonly admin: AdminService;
  /** Where the client is actually connected. */
  readonly endpoint: ServerEndpoint;
  /** Closes the connection, then stops the server if this service started one (never a remote one). */
  close(): Promise<void>;
}

function defaultConnect(config: FalkorConfig, endpoint: ServerEndpoint): Promise<FalkorClient> {
  return FalkorClient.connect({ ...config.connection, host: endpoint.host, port: endpoint.port });
}

/**
 * Brings up a server for `config` (remote: probe; docker: run), connects one client to the bound
 * endpoint, wires GraphService/AdminService over it. A server it started and could not connect to
 * is stopped before the error propagates.
 */
export async function startFalkorService(
  config: FalkorConfig,
  deps: FalkorServiceDeps = {},
): Promise<FalkorService> {
  // REAL
  const server = new ServerService(config, deps);
  const handle = await server.start();
  let client: FalkorClient;
  try {
    client = await (deps.connect ?? defaultConnect)(config, handle.endpoint);
  } catch (error) {
    // A server we started and cannot connect to is a leak, not a result.
    await server.stop();
    throw error;
  }
  return {
    config,
    client,
    graph: new GraphService(client),
    admin: new AdminService(client),
    endpoint: handle.endpoint,
    close: async (): Promise<void> => {
      try {
        await client.close();
      } finally {
        await server.stop();
      }
    },
  };
}
