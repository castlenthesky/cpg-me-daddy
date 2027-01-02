// The FalkorDB tier of @cpg/store (U5): planner, bootstrap, error mapping, FalkorStore, config, open.
export { bootstrapSchema, readSchemaVersion } from './bootstrap';
export { createCypherPlanner, DEFAULT_MAX_ROWS_PER_STATEMENT } from './cypher';
export { createFalkorStore } from './falkor-store';
export {
  CPG_BRANDING,
  CPG_DEV_ENDPOINT,
  defineCpgFalkorConfig,
  TEST_HARNESS_GRAPH_PREFIX,
  TEST_HARNESS_PORT,
  TEST_HARNESS_PORTS,
} from './falkordb.config';
export { assertNotTestHarness, openCpgStore } from './open';
export { toStoreError } from './timeout';
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './types';
