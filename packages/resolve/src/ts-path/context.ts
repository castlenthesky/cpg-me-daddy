// What every rule is given: the state of one `resolve` call, and the four answers a module asks of one that
// imports it.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup, LookupTypeMember, RefSite, Resolution } from '../contract';
import type { ConstructorAsks } from '../ts-constructors';
import type { TsProjectConfig } from '../ts-project';
import type { Copies } from './copies';
import type { HeldBy } from './members';
import type { BuiltinOrigin, Walk } from './walk';

/** What a name names: a SYMBOL, and the file that declares it. */
export interface Declared {
  readonly fqn: string;
  readonly filePath?: WorkspacePath;
}

/** `resolvedBy` of every answer. */
export const RESOLVER_ID = 'ts-path';

/**
 * One `resolve` call's state, for the one file it resolves. A new call starts a new one: a watch records what
 * each file's answers read, so an answer kept from another file's call would hide reads.
 */
export interface Resolving {
  readonly definitions: DefinitionLookup;
  readonly project: TsProjectConfig | undefined;
  readonly answers: Answers;
  /** Decision 529: each `external` builtin answer's table entry, read by rule 5d. */
  readonly builtinOrigins: WeakMap<Resolution, BuiltinOrigin>;
  /** The namespace that each `type-only-namespace` answer is about: it has no node, but its types have. */
  readonly typeNamespaces: WeakMap<Resolution, Declared>;
  /** What ts-constructors.ts asks, with the answers it keeps; made when first needed (asks.ts). */
  asks?: ConstructorAsks;
  /** What calls copy, made when first needed (objects.ts). */
  copies?: Copies;
}

/** How `inheritedMembers` (class-members.ts) looks a name up. */
export interface InheritedOptions {
  /** The base hops made so far: 0 where a lookup starts. */
  readonly depth: number;
  /** The types on the current chain: none where a lookup starts. */
  readonly visited: ReadonlySet<string>;
  /** Which of the entries a type has under the name it reads there. Default: `declaredOf`. */
  readonly heldBy?: HeldBy;
  /** Start at the type's bases (a `super.N()` site). Default false. */
  readonly skipOwn?: boolean;
}

/**
 * The rules call each other in a circle: a name may be an object's, an object's entry may be written as a
 * name. The modules import one another one way only, and a call the other way goes through here.
 */
export interface Answers {
  /** objects.ts, asked by module-names.ts and names.ts. */
  readonly objectAnswer: (
    ctx: Resolving,
    walk: Walk,
    owner: string,
    names: readonly string[],
    isStatic?: boolean,
  ) => Resolution;
  /** class-members.ts, asked by names.ts. */
  readonly classMemberAnswer: (
    ctx: Resolving,
    ref: RefSite,
    typeFqn: string,
    name: string,
    isStatic?: boolean,
  ) => Resolution;
  /** class-members.ts, asked by module-names.ts. */
  readonly inheritedMembers: (
    ctx: Resolving,
    ref: RefSite,
    typeFqn: string,
    name: string,
    options: InheritedOptions,
  ) => readonly LookupTypeMember[] | undefined;
  /** typed.ts, asked by objects.ts. */
  readonly typedAnswer: (
    ctx: Resolving,
    filePath: WorkspacePath,
    ref: RefSite,
    receiverType: string,
    memberName: string,
    path?: readonly string[],
    walk?: Walk,
  ) => Resolution;
}
