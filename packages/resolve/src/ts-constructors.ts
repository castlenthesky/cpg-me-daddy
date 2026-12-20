// SEAT (BMO-272, controller decision 530): what the workspace gives a parameter of a class's constructor,
// from C-EXTRACT's CONSTRUCTOR USES (constructor-uses.ts there: the entries under `C#new`, `S#super` and
// `*new`, whose words are used below).
//
// GIVEN(C, i) is every value that `new C(..)` gives place i, and every value that a subclass S of C passes
// there: what its own `super(..)` gives, or GIVEN(S, i) when S writes no constructor. For an object known to
// be of the class SELF, which extends C, only what the classes from SELF to C pass counts.
//
// The PLACES of C are the names its own file exports it under, and each file and name that re-exports one
// of them. A use of an import is C's when its words name C; it may be C's when the resolver cannot tell what
// they name and they come from a file with a PLACE, or from a module it does not find.
//
// No answer, since the workspace does not show every construction:
// - C ESCAPES, or a use that may be C's does or gives place i a value;
// - a module with a PLACE is used as a value, or exported whole under a name (unless C is that module);
// - a spread stands at place i or before it;
// - some file uses the `constructor` of an object it does not tell;
// - a file with a PLACE is a package's entry (`isEntry`), so code outside constructs C too.

import type { WorkspacePath } from '@cpg/model';
import type { LookupTypeMember, ModuleExports, Resolution } from './contract';

/** What the resolver knows of names and modules. */
export interface ConstructorAsks {
  /** The answers given before, by class, place and SELF. */
  readonly given: Map<string, readonly Given[] | undefined>;
  readonly entries: (owner: string, name: string) => readonly LookupTypeMember[];
  readonly basesOf: (typeFqn: string) => readonly string[];
  readonly exportsOf: (file: WorkspacePath) => ModuleExports | undefined;
  /** The file a specifier names; undefined when it is none of the workspace's. */
  readonly moduleAt: (
    file: WorkspacePath,
    specifier: string,
  ) => WorkspacePath | 'unknown' | undefined;
  /** What `D` or `NS.N`, written in `file`, names, and what `file` exports under a name. */
  readonly named: (file: WorkspacePath, name: string) => Resolution;
  readonly exported: (file: WorkspacePath, name: string) => Resolution;
  /** The specifiers that the import `local` of `file` is from. */
  readonly importedFrom: (file: WorkspacePath, local: string) => readonly string[];
  /** Whether a package's entry is `file`, or may be built from it; `isUsed` when another file imports C there. */
  readonly isEntry: (file: WorkspacePath, isUsed: boolean) => boolean;
}

export interface ClassRef {
  readonly fqn: string;
  readonly file: WorkspacePath;
}

export interface Given {
  readonly entry: LookupTypeMember;
  /** A subclass's constructor passes it on, so the object is one of the subclass. */
  readonly isPassed: boolean;
}

/** SEAT: GIVEN(`cls`, `index`) for an object of the class `self`; undefined, as when a construction is hidden. */
export function givenTo(
  _asks: ConstructorAsks,
  _cls: ClassRef,
  _index: number,
  _self?: string,
): readonly Given[] | undefined {
  return undefined;
}
