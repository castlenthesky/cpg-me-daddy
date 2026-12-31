// What ty is shown of a class with a base it knows nothing of (loop 15 decision 715, sprint 15C). SEAT: no
// base is left out and no class copied yet.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';

type Position = DefinitionSite['position'];

/** What ty says of a base: nothing (`isUnknown`), or where it is defined; `undefined`, outside the workspace. */
export interface BaseAnswer {
  readonly isUnknown: boolean;
  readonly places: readonly (DefinitionSite | undefined)[];
}

/** The bases of the class named at `position` that the second look leaves out, by their index. */
export interface Cut {
  readonly position: Position;
  readonly bases: ReadonlySet<number>;
}

/** SEAT. The bases of `files` that the second look leaves out, from what `answerOf` says of each base site. */
export function basesToCut(
  _files: PythonFiles,
  _answerOf: (filePath: WorkspacePath, site: string) => BaseAnswer | undefined,
): ReadonlyMap<WorkspacePath, readonly Cut[]> {
  return new Map();
}

/** SEAT. `text` with each of `cuts` left out: their characters are spaces, so no other token moves. */
export function withoutBases(text: string, _cuts: readonly Cut[]): string {
  return text;
}

/** Where ty is asked what a `super().m()` calls, in the copy of its class. */
export interface SuperAsk {
  /** `m` read of the copy, and of an object of it: a metaclass has the first alone, an object the second. */
  readonly names: readonly [Position, Position];
  /** Each base of the class and the same base of the copy: a name bound again since is another class. */
  readonly bases: readonly (readonly [Position, Position])[];
}

/** SEAT. `text` with, after its last line, a copy of each module-level class that calls `super().m()`. */
export function withSupers(
  text: string,
  _file: PythonFile,
): { readonly text: string; readonly asks: ReadonlyMap<string, SuperAsk> } {
  return { text, asks: new Map() };
}
