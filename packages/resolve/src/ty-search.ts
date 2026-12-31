// SEAT (loop 15 decisions 686 and 694, sprint 15A): where ty may look for a module, and which imports it
// would read as another module than python-path does. Nothing here works yet.
import type { WorkspacePath } from '@cpg/model';
import type { ImportBindingRef } from './contract';
import type { PythonPathOptions } from './python-path';

/** The Python files of a pass, each with what its import statements name. */
export type PythonImports = ReadonlyMap<WorkspacePath, readonly ImportBindingRef[]>;

export interface TySearch {
  /** The folders ty is told to search beside its own: python-path's source roots, then its projects'. */
  readonly extraPaths: readonly string[];
  readonly misread: ReadonlyMap<WorkspacePath, Misread>;
}

/** What ty must not be shown of one file. */
export interface Misread {
  /** The modules its imports name, as written with their leading dots (`..a.b`). */
  readonly modules: ReadonlySet<string>;
  /** The files a `from m import *` of them could mean: their names are bound here, unseen by ty. */
  readonly wildcards: readonly WorkspacePath[];
}

/** SEAT: finds nothing misread. */
export function tySearch(
  _rootPath: string,
  _layout: PythonPathOptions,
  _imports: PythonImports,
): TySearch {
  return { extraPaths: [], misread: new Map() };
}

/** SEAT: gives nothing back. */
export function withoutModules(_text: string, _modules: ReadonlySet<string>): string {
  return '';
}
