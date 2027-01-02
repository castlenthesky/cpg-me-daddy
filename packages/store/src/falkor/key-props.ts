// REAL. CPG_SCHEMA alone says what a node label is keyed on (NodeLabelSpec.key). A statement that reaches a
// node before it knows the label asks for every property in this list, so a label with a new key needs no
// change here (issue 114: the edge reads named theirs by hand, and PACKAGE's purl was not among them).

import { NODE_LABELS } from '@cpg/model';

/** Every property some node label is keyed on, each once. */
export const KEY_PROPS: readonly string[] = [
  ...new Set(NODE_LABELS.flatMap((spec) => spec.key.slice(0, 1))),
];
