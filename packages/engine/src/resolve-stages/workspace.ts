// The files a resolve pass works over, kept from one pass of a watch to the next (loop 13 decision 606),
// so that a save's pass reads the files the save changed and not the workspace.

import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, type WorkspacePath } from '@cpg/model';
import { DefinitionIndex, type WorkspaceDefinitions } from '@cpg/resolve';
import { isHeldFile, lookupFile, type PassFile } from '../held-files';

/** The paths `files` names more than once, each once, in code-unit order. */
function duplicatePaths(files: readonly PassFile[]): WorkspacePath[] {
  const seen = new Set<WorkspacePath>();
  const twice = new Set<WorkspacePath>();
  for (const { path } of files) (seen.has(path) ? twice : seen).add(path);
  return [...twice].toSorted(compareCodeUnits);
}

/**
 * REAL. One pass at a time: `take` before anything is asked, `release` when the pass has ended. Every
 * answer is a function of the files and channels last taken, whatever a failed, stopped or refused batch
 * took before them: `take` compares each file with the one it holds of that path, and a file is the same
 * only when it is the same object. So a HeldFile is never changed in place (loop 13 decision 611): the
 * index would go on answering what it was.
 */
export class PassWorkspace {
  private readonly index = new DefinitionIndex();
  /** The files the index holds. */
  private readonly indexed = new Map<WorkspacePath, PassFile>();
  private taken: ReadonlyMap<WorkspacePath, PassFile> = new Map();
  private pathSet: ReadonlySet<WorkspacePath> = new Set();
  /** The held files read whole since `take`, as the extractions that stand for them. */
  private readonly whole = new Map<PassFile, ExtractedFile>();

  /** The files taken, in path order (UTF-16 code unit); none once released. */
  get files(): ReadonlyMap<WorkspacePath, PassFile> {
    return this.taken;
  }

  /** The paths last taken, in that order: the same object for as long as no path comes or goes. */
  get paths(): ReadonlySet<WorkspacePath> {
    return this.pathSet;
  }

  /** What `createDefinitionLookup` answers over the files' extractions and the ambient channels. */
  get definitions(): WorkspaceDefinitions {
    return this.index.lookup;
  }

  /** `file`, one of the files, as the extraction a pass reads: itself, or `lookupFile` of a HeldFile. */
  extraction(file: PassFile): ExtractedFile {
    if (!isHeldFile(file)) return file;
    const known = this.whole.get(file);
    if (known !== undefined) return known;
    const extraction = lookupFile(file);
    this.whole.set(file, extraction);
    return extraction;
  }

  /**
   * Takes exactly `files`, with `ambient`'s channels beside them (decision 428). Returns the paths two of
   * them have, each once, in code-unit order; when there is one, nothing is taken.
   */
  take(
    files: readonly PassFile[],
    ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>,
  ): readonly WorkspacePath[] {
    const given = new Map(files.map((file) => [file.path, file]));
    if (given.size !== files.length) return duplicatePaths(files);
    for (const path of this.indexed.keys()) {
      if (!given.has(path)) this.drop(path);
    }
    if (given.size !== this.pathSet.size || files.some(({ path }) => !this.pathSet.has(path))) {
      this.pathSet = new Set([...given.keys()].toSorted(compareCodeUnits));
    }
    this.index.setAmbient(ambient);
    const taken = new Map<WorkspacePath, PassFile>();
    for (const path of this.pathSet) {
      const file = given.get(path);
      if (file === undefined) continue;
      taken.set(path, file);
      if (this.indexed.get(path) === file) continue;
      this.drop(path);
      this.index.put(file, () => this.extraction(file));
      this.indexed.set(path, file);
    }
    this.taken = taken;
    return [];
  }

  /**
   * Lets go of what only this pass needed: what it read of held files, and the files given extracted,
   * nodes and all. The watch holds those compact from its next pass on, so they would be replaced then.
   * The held files stay in the definitions, for the next `take` to compare with.
   */
  release(): void {
    this.taken = new Map();
    this.whole.clear();
    this.index.forgetRead();
    for (const [path, file] of this.indexed) if (!isHeldFile(file)) this.drop(path);
  }

  private drop(path: WorkspacePath): void {
    this.index.remove(path);
    this.indexed.delete(path);
  }
}
