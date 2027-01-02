// C-EXTRACT, the closed sets and small records a ref site is written with; a file's declared types
// (extracted-file.ts) use the last two as well. Types only; see ../contract.ts.

/**
 * `receiver` and `receiver-type` come from a CALL's receiver token and share its `nodeId`; `base` is
 * one positional superclass of a TYPE_DECL, its `nodeId` (controller decision 126). `reference` is a name or a
 * member access read as a value: a REFERENCES edge from its `nodeId`, the METHOD or the MODULE it is read
 * in, when it is a function (loop 13 decision 596).
 */
export type RefKind =
  | 'call'
  | 'import'
  | 'receiver'
  | 'receiver-type'
  | 'base'
  | 'reference'
  | 'type';

/** The closed enum the unresolved-rate metric groups by (05-contracts shared_vocabulary). */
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

/**
 * An ECMAScript built-in a TypeScript receiver's type syntax can fix (BMO-229 R1-lib, decision 406):
 * the predefined types, array and tuple syntax, and the literals `receiverBuiltin` names.
 */
export type BuiltinReceiver =
  | 'String'
  | 'Number'
  | 'Boolean'
  | 'BigInt'
  | 'Symbol'
  | 'Array'
  | 'ReadonlyArray'
  | 'RegExp';

/**
 * One type argument a built-in carrier keeps (controller decision 533): `builtin` when the argument
 * fixes a built-in by the annotation rule (`string`, `T[]`, ...), `type` when it is a plain type name
 * (with or without type arguments of its own), checked as receiverType's third bullet checks a name,
 * from where it is written. Neither when it is anything else: a union, `any`, `unknown`, `object`, a
 * literal, function or object type, or a name a scope of the file binds.
 */
export interface TypeArgument {
  readonly type?: string;
  readonly builtin?: BuiltinReceiver;
}
