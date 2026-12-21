// What a change could break (`cpg impact`): which declarations a set of changed lines touches, which
// declarations it removed, and what uses them. A pure function of one graph, the graph of the changed
// files as they were, and the changed lines; it reads no disk and runs no git.
//
// Unlike path_between's impact view, a use is a call, an import or a subclass, never containment: a
// change to `f` does not reach everything that imports f's file. So:
// - U1. A declaration is never walked up to its container, except an inline function to the function
//   it is written in, which stands for it (`xs.map(() => f())` in `g` is `g` calling `f`).
// - U2. A module reached by an import, or by a call at its top level, is listed and not followed:
//   what imports it does not use the change. The resolver already follows re-exports to the definer.
// - U3. A constructor is stood for by its class: `new C()` and `C()` are linked to the class, so a
//   changed constructor is used wherever its class is constructed, and one that calls `f` is C using f.

import type { GraphPayload } from '@cpg/model';

/** One line of a changed file: 1-based, with its text (a diff carries it). */
export interface ChangedLine {
  readonly line: number;
  readonly text: string;
}

/** One changed file. `before` are lines of its old text, `after` of its new; 'all' is a new file. */
export interface FileChange {
  /** The workspace path. */
  readonly path: string;
  readonly before: readonly ChangedLine[];
  readonly after: readonly ChangedLine[] | 'all';
}

/** A declaration as the report names it. */
export interface NamedDeclaration {
  readonly id: string;
  /** METHOD and TYPE_DECL: data.kind; MODULE: 'module'; MEMBER: 'member'. */
  readonly kind: string;
  /** Qualified below its module (`Class.method`); a module's is its data.name. */
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

/** What a change touched. */
export interface ChangeSeeds {
  /** Touched declarations the graph holds, by file, then line, then id. */
  readonly changed: readonly NamedDeclaration[];
  /** Declarations of the changed files' old text that the graph no longer holds, in the same order. */
  readonly removed: readonly NamedDeclaration[];
  /** Changed files the graph holds no code for (tests, by default; other languages; docs), by path. */
  readonly notIndexed: readonly string[];
  /** Changed files the graph could not read whole, so what they declare or removed is not known. */
  readonly damaged: readonly string[];
  /** Files where only imports changed at module level: nothing that uses the file is affected by them. */
  readonly importsOnly: readonly string[];
}

/** A place that uses, or could use, a changed or removed declaration. */
export interface UseSite {
  readonly file: string;
  readonly line: number;
  /** The name as written at the site. */
  readonly name: string;
  readonly kind: 'call' | 'import';
  /** The declaration the site is in, qualified, or null at module level. */
  readonly inside: string | null;
}

export interface ImpactRowView {
  readonly name: string;
  readonly kind: string;
  readonly line: number;
  /** Declarations on the way, this one included: 1 is a direct use. */
  readonly hops: number;
  readonly via: 'call' | 'import' | 'inherits';
  /** False when every way here takes a call with several possible targets. */
  readonly certain: boolean;
  /** Direct rows: the changed declarations it uses, in `changed` order. Empty further out. */
  readonly uses: readonly string[];
}

export interface ImpactReport {
  readonly changed: readonly (NamedDeclaration & { readonly direct: number })[];
  readonly removed: readonly (NamedDeclaration & { readonly sites: readonly UseSite[] })[];
  /** Dependents, not counting the changed declarations themselves. */
  readonly declarations: number;
  readonly direct: number;
  readonly files: readonly { readonly file: string; readonly rows: readonly ImpactRowView[] }[];
  /** Unlinked calls named like a changed declaration: each could be a use the graph does not know. */
  readonly unlinked: readonly UseSite[];
  /** How many unlinked calls are named like a dependent that is not itself a change. */
  readonly unlinkedFurther: number;
  /** Not-ready code files in the answer's languages. */
  readonly unreadable: number;
  /** True only when nothing above says a dependent could be missing. */
  readonly complete: boolean;
}

/** The declaration a line stands for, or null when the graph holds none there. */
// SEAT
export function declarationAt(
  _payload: GraphPayload,
  _file: string,
  _line: number,
): NamedDeclaration | null {
  throw new Error('SEAT');
}

/** The declarations a name stands for: see the implementation's doc comment. */
// SEAT
export function declarationsNamed(_payload: GraphPayload, _name: string): NamedDeclaration[] {
  throw new Error('SEAT');
}

/** What `changes` touched: see the implementation's doc comment. */
// SEAT
export function changeSeeds(
  _payload: GraphPayload,
  _before: GraphPayload,
  _changes: readonly FileChange[],
): ChangeSeeds {
  throw new Error('SEAT');
}

/** What uses `seeds`: see the implementation's doc comment. */
// SEAT
export function impactOf(
  _payload: GraphPayload,
  _seeds: Pick<ChangeSeeds, 'changed' | 'removed'>,
): ImpactReport {
  throw new Error('SEAT');
}
