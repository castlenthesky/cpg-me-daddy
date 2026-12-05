// cpg's FalkorDB configuration (U5.1.2, store module): ported from 27361a3
// packages/engine/src/store/falkordb.config.ts minus every env read (the CLI's config layers already
// resolved store.* and queryTimeoutMs), so the archive's CPG_ env names, envNames and the
// defineCpgDevFalkorConfig defaults layer have no counterpart here: the CLI defaults the endpoint to
// CPG_DEV_ENDPOINT before a CpgStoreConfig exists. REAL: the constants and defineCpgFalkorConfig.

import { defineFalkorConfig, type FalkorBranding, type FalkorConfig } from '@cpg/falkordb-service';
import type { CpgStoreConfig } from './types';

/** Remedies name the cpg.config.yaml keys a user actually has. */
export const CPG_BRANDING: FalkorBranding = {
  productName: 'cpg',
  modeSetting: '`store.falkor.mode`',
  hostSetting: '`store.falkor.host`',
  portSetting: '`store.falkor.port`',
};

/** The cpg-owned persistent instance (docker/falkordb.dev.yml, compose project cpg-dev). */
export const CPG_DEV_ENDPOINT = { host: '127.0.0.1', port: 6382 } as const;

/**
 * The integration harness's default port (docker/falkordb.yml, compose project cpg-test): CI's, and
 * the one a test run dials with CPG_TEST_FALKORDB_PORT unset. C-CLI's RESERVED_TEST_PORT.
 */
export const TEST_HARNESS_PORT = 6381;

/**
 * Every integration harness port, the default first (sprint 89h, owner decision 268: one FalkorDB
 * test server per lane; CPG_TEST_FALKORDB_PORT picks one, tools/lib/harness-ports.mjs). C-CLI's
 * RESERVED_TEST_PORTS: openCpgStore refuses each and doctor treats each as the harness. Never 6379
 * (the owner's FalkorDB) or 6382 (cpg-dev, CPG_DEV_ENDPOINT).
 * SEAT (sprint 89h): only the default until the implementation; the list is 6381, 6383, 6384, 6385.
 */
export const TEST_HARNESS_PORTS: readonly number[] = [TEST_HARNESS_PORT];

/** Graph keys reserved for the harness: openCpgStore refuses them. */
export const TEST_HARNESS_GRAPH_PREFIX = 'cpg_test_';

/**
 * CpgStoreConfig -> FalkorConfig with CPG_BRANDING; writeSocketTimeoutMs = 2 * queryTimeoutMs
 * (INV-19). Every value comes from `input`: no env, no default endpoint (the CLI resolved it). The
 * rest of the server block (readyTimeoutMs, image, ...) takes defineFalkorConfig's defaults, and
 * defineFalkorConfig is what refuses a mode other than remote/docker.
 */
export function defineCpgFalkorConfig(input: CpgStoreConfig): FalkorConfig {
  // REAL
  return defineFalkorConfig({
    branding: CPG_BRANDING,
    connection: {
      host: input.host,
      port: input.port,
      graph: input.graph,
      queryTimeoutMs: input.queryTimeoutMs,
      writeSocketTimeoutMs: 2 * input.queryTimeoutMs,
      ...(input.password !== undefined ? { password: input.password } : {}),
    },
    server: { mode: input.mode },
  });
}
