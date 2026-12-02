// @cpg/falkordb-service: the FalkorDB client, service facade and server lifecycle (U5.1.2).
// Remote and docker modes; spawned is absent (ND-2). No @cpg/* import: it knows nothing about cpg.
export { FalkorClient, now, queryParamsToString } from './client';
export type { QueryOptions, Timed } from './client';
export {
  DEFAULT_BRANDING,
  DEFAULT_DOCKER_IMAGE,
  DEFAULT_QUERY_TIMEOUT_MS,
  defineFalkorConfig,
} from './config';
export type {
  FalkorBranding,
  FalkorConfig,
  FalkorConfigInput,
  FalkorConnectionConfig,
  FalkorServerConfig,
} from './config';
export { startFalkorService } from './service';
export type { FalkorService, FalkorServiceDeps } from './service';
export { GraphService } from './services/graph';
export { AdminService } from './services/admin';
export { createServerManager, ServerService } from './server/index';
export type { ServerServiceDeps } from './server/index';
export { detectDocker, DockerServerManager } from './server/docker';
export type { DockerRunner, DockerRunResult, DockerServerDeps } from './server/docker';
export { RemoteServerManager } from './server/remote';
export { ping, sendCommand, waitForReady } from './server/redis';
export type { CommandOptions, ReadinessOptions } from './server/redis';
export { ServerError, isServerError } from './server/types';
export type {
  ServerEndpoint,
  ServerErrorCode,
  ServerErrorOptions,
  ServerHandle,
  ServerManager,
  ServerMode,
} from './server/types';
