// What TsPathResolver carries from one answer to the next: a batch's memo, a call chain's hops and built-in
// origins, and the walk of a receiver from value to value.
import type { WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  LookupTypeArgument,
  LookupTypeMember,
  RefSite,
  Resolution,
} from '../contract';
import type { ClassRef } from '../ts-constructors';

/** `ask`, whose answers are kept. */
export function kept<T>(
  ask: (file: WorkspacePath, name: string) => T,
): (file: WorkspacePath, name: string) => T {
  const answers = new Map<string, { readonly answer: T }>();
  return (file, name) => {
    const key = `${file}\n${name}`;
    const known = answers.get(key) ?? { answer: ask(file, name) };
    answers.set(key, known);
    return known.answer;
  };
}

/** One `resolve` call's state for rule 5d: the batch's sites by id and each site's memoized answer. */
export interface BatchContext {
  readonly sitesById: ReadonlyMap<string, RefSite>;
  readonly memo: Map<string, SiteAnswer>;
  readonly active: Set<string>;
}

/** A site's answer and, for rule 5d, how many `receiverCall` hops it took (0 for any other site). */
export interface SiteAnswer {
  readonly resolution: Resolution;
  readonly hops: number;
}

/**
 * Decision 529: the table entry a `builtin` answer came from. `key` is K for a prototype member
 * (rule 5c, rule 5b's built-in fallback and path step, rule 5d's returned built-in) and NS for a
 * static (rule 7's ES static members).
 */
export interface BuiltinOrigin {
  readonly key: string;
  readonly static: boolean;
  /** Decision 533: the type arguments the source writes for K, and the file they are written in. */
  readonly args?: readonly LookupTypeArgument[];
  readonly argsFile?: WorkspacePath;
}

/** Decision 533: whether two declared returns write the same type arguments (overloads must agree). */
export const sameArgs = (
  a: readonly LookupTypeArgument[] | undefined,
  b: readonly LookupTypeArgument[] | undefined,
): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Rule 5d: a chain of more than this many `receiverCall` hops is `receiver-unknown`. R1f's base walk
 * uses the same bound on its own count, per member lookup (decision 419).
 */
export const MAX_CALL_RESULT_HOPS = 5;

/** Answers of a value that a constructor gives back to its own parameter: they add nothing. */
export const REPEATED = new WeakSet<Resolution>();

/** What a field holds: each value, the owner that lists it, and the class of the object the field is of. */
export interface FieldValues {
  readonly values: readonly {
    readonly entry: LookupTypeMember;
    readonly owner: string;
    readonly self?: Walk['self'];
  }[];
  /** All that write the field, with whether the resolver can tell that they do. */
  readonly owners: ReadonlyMap<string, boolean>;
}

/** A call whose receiver is followed from value to value. */
export interface Walk {
  readonly ref: RefSite;
  readonly definitions: DefinitionLookup;
  readonly hops?: number;
  /** An object on the way was read from a field, so any file may hold it. */
  readonly isReached?: true;
  /** The class of the object whose field was read last, and the field when only constructors write it. */
  readonly self?: (ClassRef & { readonly field?: string | undefined }) | undefined;
  /** The object read next is some `this` of its class, so it may be of a class that extends it. */
  readonly isThis?: boolean;
  /** The parameters followed so far, with the names read from each. */
  readonly met?: Set<string>;
  /** No call has copied names onto the OBJECT read next (`RefSite.beforeCopies`). */
  readonly isBefore?: boolean;
}
