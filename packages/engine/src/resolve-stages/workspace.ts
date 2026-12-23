// The files a resolve pass works over, kept from one pass of a watch to the next (loop 13 decision 606),
// so that a save's pass reads the files the save changed and not the workspace.

import type { ExtractedFile, FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { WorkspaceDefinitions } from '@cpg/resolve';
import type { PassFile } from '../held-files';

const seat = (): never => {
  throw new Error('SEAT: PassWorkspace');
};

/**
 * SEAT. One pass at a time: `take` before anything is asked, `release` when the pass has ended. Every
 * answer is a function of the files and channels last taken, whatever a failed, stopped or refused batch
 * took before them: `take` compares each file with the one it holds of that path, and a file is the same
 * only when it is the same object. So a HeldFile is never changed in place (loop 13 decision 611): the
 * index would go on answering what it was.
 */
export class PassWorkspace {
  /** The files taken, in path order (UTF-16 code unit); none once released. */
  get files(): ReadonlyMap<WorkspacePath, PassFile> {
    return seat();
  }

  /** The paths last taken, in that order: the same object for as long as no path comes or goes. */
  get paths(): ReadonlySet<WorkspacePath> {
    return seat();
  }

  /** What `createDefinitionLookup` answers over the files' extractions and the ambient channels. */
  get definitions(): WorkspaceDefinitions {
    return seat();
  }

  /** `file`, one of the files, as the extraction a pass reads: itself, or `lookupFile` of a HeldFile. */
  extraction(_file: PassFile): ExtractedFile {
    return seat();
  }

  /**
   * Takes exactly `files`, with `ambient`'s channels beside them (decision 428). Returns the paths two of
   * them have, each once, in code-unit order; when there is one, nothing is taken.
   */
  take(
    _files: readonly PassFile[],
    _ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>,
  ): readonly WorkspacePath[] {
    return seat();
  }

  /**
   * Lets go of what only this pass needed: what it read of held files, and the files given extracted,
   * nodes and all. The watch holds those compact from its next pass on, so they would be replaced then.
   * The held files stay in the definitions, for the next `take` to compare with.
   */
  release(): void {
    seat();
  }
}
