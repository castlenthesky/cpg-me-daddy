// C-RESOLVE, what a ref site and its answer are both written with: a position, the kinds of reference and
// the reason codes. Types only; see ../contract.ts.

/** Zero-based rows, UTF-16 code-unit columns: identical to `vscode.Position`, no conversion at the host. */
export interface RefPosition {
  readonly row: number;
  readonly column: number;
}

/**
 * The reference kinds the extractor emits. `receiver` and `receiver-type` both come from a CALL
 * node's receiver token and share its `nodeId`: `receiver` asks where the receiver is bound (a
 * RECEIVER edge), `receiver-type` asks what its type is (a type-evaluation edge, DQ-09). `base` is
 * one positional superclass of a TYPE_DECL, its `nodeId` (an INHERITS_FROM edge; controller
 * decision 126). Widening is additive. `reference` is a name or a
 * member access read as a value: a REFERENCES edge from its `nodeId`, the METHOD or the MODULE it is read
 * in, when it is a function (loop 13 decision 596) or a class (2026-12-22). `type` is a name written as
 * a type (an annotation, a type alias's value): a USES_TYPE edge from its `nodeId` (the METHOD, TYPE_DECL
 * or MODULE whose text writes it, `RefSite.fromLabel`) when it binds a class (2026-12-22, owner request).
 */
export type RefKind =
  | 'call'
  | 'import'
  | 'receiver'
  | 'receiver-type'
  | 'base'
  | 'reference'
  | 'type';

/** Enumerable codes rather than free text: this is the dimension an unresolved-rate metric groups by. */
export type ResolutionReason =
  | 'no-definition'
  | 'receiver-unknown'
  | 'name-not-exported'
  | 'type-only-namespace'
  | 'module-not-found'
  | 'reexport-depth'
  | 'module-binding'
  | 'wildcard'
  | 'truncated-subgraph'
  | 'provider-error'
  | 'builtin'
  | 'self'
  | 'not-warm'
  | 'no-resolver'
  | 'timeout'
  | 'cancelled'
  | 'backend-unavailable'
  | 'unsupported-language'
  | 'unsupported-kind'
  | 'external-root'
  | 'too-many-rows';
