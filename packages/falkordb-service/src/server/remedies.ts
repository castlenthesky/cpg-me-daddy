// Remedy strings: every failure names what an INSTALLED user can do (never "run bun run x").
// Ported from 27361a3 services/server/remedies.ts minus the spawned/download/cache remedies (ND-2).
// The setting names come from the caller's branding, so a remedy inside cpg says `store.falkor.mode`.
// REAL: every function.

import type { FalkorBranding } from '../config';

/** "set <the host's mode setting> to <modes>", in the host's own words. */
function switchMode(b: FalkorBranding, modes: string): string {
  return `set ${b.modeSetting} to ${modes}`;
}

/** Spawned (or any unknown) mode: absent in v1; points at docker and at remote. */
export function unsupportedModeRemedy(b: FalkorBranding, mode: string): string {
  // REAL
  return (
    `${b.productName} has no '${mode}' mode: FalkorDB ships only a Redis module, so this version ` +
    `does not start a local redis-server itself. ` +
    `${switchMode(b, '`docker` (runs the pinned falkordb/falkordb image; needs Docker)')}, or ` +
    `${switchMode(b, '`remote`')} and point ${b.hostSetting}/${b.portSetting} at a FalkorDB you ` +
    'already run.'
  );
}

export function dockerMissingRemedy(b: FalkorBranding): string {
  // REAL
  return (
    'Install Docker and make sure the daemon is running, or ' +
    `${switchMode(b, '`remote`')} and point ${b.hostSetting}/${b.portSetting} at a FalkorDB you ` +
    'already run.'
  );
}

export function dockerStartRemedy(b: FalkorBranding): string {
  // REAL
  return (
    'Check that the Docker daemon is running and that the image can be pulled, then retry. ' +
    `${switchMode(b, '`remote`')} avoids Docker entirely.`
  );
}

export function remoteUnreachableRemedy(b: FalkorBranding): string {
  // REAL
  return (
    `Check ${b.hostSetting} / ${b.portSetting} and that the server is running and reachable ` +
    `(firewall, container port mapping, VPN). To have ${b.productName} run FalkorDB itself, ` +
    `${switchMode(b, '`docker`')}.`
  );
}

export function notReadyRemedy(b: FalkorBranding): string {
  // REAL
  return (
    'Check the container log (`docker logs <id>`), then retry. If the port is already taken by ' +
    `another Redis, choose a different ${b.portSetting} or ${switchMode(b, '`remote`')}.`
  );
}
