// INV-3 at the type level: the all-empty delta is unrepresentable; each single arm is not, the
// orphan-SYMBOL arm included (BMO-147).

import type { WorkspacePath } from '@cpg/model';
import type { DeliverableDelta } from './contract';

declare const file: WorkspacePath;
const base = { seq: 0, file, revision_id: 'r', producer: 'code' } as const;

// @ts-expect-error the all-empty delta is not a DeliverableDelta
export const empty: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
};

export const edgeOnly: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [{ source: 'a', target: 'b' }],
  removedNodeIds: [],
};
export const removalOnly: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: ['a'],
};
export const symbolRemovalOnly: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  removedSymbolIds: ['a'],
};
// @ts-expect-error an empty removedSymbolIds does not make a delta deliverable
export const emptySymbols: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  removedSymbolIds: [],
};
// Schema version 15 (ND-17): a delta that only removes swept PACKAGEs is deliverable.
export const packageRemovalOnly: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  removedPackageIds: ['pkg:npm/yaml'],
};
// @ts-expect-error an empty removedPackageIds does not make a delta deliverable
export const emptyPackages: DeliverableDelta = {
  ...base,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  removedPackageIds: [],
};
