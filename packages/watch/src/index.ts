// @cpg/watch. REAL: the @parcel/watcher backend (layer A), coalesce/flushBatch (layer B's pure core,
// U4.1.2), ChangeBatcher, isExcludedPath/pairFileRenames, SerialQueue and withRetry (U4.1.1), and
// createWatchSession (U4.1.2: initial and rescan reconcile, live windows, subtree walk and errors).
// contract.ts stays types only (check-deps rule contract-types-only).
// Not `export type *`: the pinned grammar reads it as damaged (C-PARSE decision 345; self-index.test.ts).
export * from './contract';
export { coalesce, flushBatch, type CoalesceOp, type PendingChange } from './coalesce';
export { ChangeBatcher, type ChangeBatcherOptions } from './debounce';
export { isExcludedPath, pairFileRenames, type Admit, type KnownRevision } from './normalize';
export { createParcelWatchBackend } from './parcel-backend';
export type { ParcelBackendOptions, ParcelModule } from './parcel-backend';
export { SerialQueue, withRetry, type RetryOptions, type SerialQueueOptions } from './queue';
export { createWatchSession } from './session';
