// @cpg/store. contract.ts is the C-STORE seam (types only); error.ts builds and reads StoreError;
// write-op.ts builds the code tier's replace-file (toWriteOp); falkor/ is the FalkorDB tier (U5:
// planner, bootstrap, FalkorStore, open, config; SEAT stubs in the skeleton, each labelled).
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './contract';
export { storeError, storeErrorCode } from './error';
export { toWriteOp } from './write-op';
export * from './falkor/index';
