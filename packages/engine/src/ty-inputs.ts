// What ty reads of the disk itself and cannot be given (loop 15 decision 770): which modules a folder holds,
// and its configuration. An index is right only while these are what its walk found.
import type { IndexedFiles } from '@cpg/resolve';

export interface TyInputsOptions {
  readonly root: string;
  /** The folders the walk listed, with their names. */
  readonly directories: IndexedFiles['directories'];
  /** The sha256 of `pyproject.toml` and `ty.toml` in the root as the walk read them; absent: not there. */
  readonly revisions: ReadonlyMap<string, string>;
  /** Every part of every module and name that an import of the workspace says. */
  readonly names: ReadonlySet<string>;
  /** Files and folders outside the workspace that ty reads (`outsideOfTy`). */
  readonly outside: readonly string[];
}

export interface TyInputs {
  /**
   * What is not as the walk found it, as a path of the workspace, or, outside it, as the first call found it;
   * undefined when nothing is. The first call starts the watch that `moved` reads.
   */
  readonly differs: () => Promise<string | undefined>;
  /**
   * Whether anything ty may have read came, went or was replaced since the last call, though it be back by
   * now. A name no import says is not such a thing: an editor's or an agent's temporary files are none.
   */
  readonly moved: () => Promise<boolean>;
  readonly close: () => void;
}

export function createTyInputs(_options: TyInputsOptions): TyInputs {
  // SEAT (sprint 15G)
  return { differs: async () => undefined, moved: async () => false, close: () => {} };
}

/**
 * What ty reads outside the walk's folders, started in `env` on `root`: `pyproject.toml` and `ty.toml` in every
 * folder above, the user's `ty/ty.toml`, and the folders of installed packages, of the active environment, of
 * `.venv`, and of the first `python3` on PATH. Files that are not there are named all the same.
 */
export async function outsideOfTy(
  _root: string,
  _env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
  // SEAT (sprint 15G)
  return [];
}
