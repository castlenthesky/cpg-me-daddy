// SEAT (loop 13 decision 606): the definitions of a workspace whose files come and go. What it answers is
// createDefinitionLookup's over the files it holds, whatever came and went before them; lookup.ts's doc
// comment is the specification of every answer. Every member throws until the implementation lands.
import type { ExtractedFile, FileAugmentation, SymbolElement } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from './contract';

/**
 * The channels the index reads of a file as it enters. Its nodes and edges are read when an answer needs
 * them, but for a JavaScript file that exports nothing: whether it is a classic script (it imports nothing
 * either) is read as it enters, since `augmented` asks that of every file.
 */
export type DefinitionSource = Pick<ExtractedFile, 'path' | 'symbols'> & {
  readonly [
    Channel in
      | 'exports'
      | 'typeMembers'
      | 'returnTypes'
      | 'typeBases'
      | 'augmentation'
      | 'pythonClasses'
  ]?: ExtractedFile[Channel] | undefined;
};

/** A DefinitionLookup over whole files, with what the resolve pass itself asks of them. */
export interface WorkspaceDefinitions extends DefinitionLookup {
  /** The SymbolElement of `fqn` in the first file, in path order, whose `symbols` hold it. */
  definerOf(fqn: string): SymbolElement | undefined;
  /** Whether a file that `paths` does not name holds `fqn` in its `symbols`. */
  isHeldOutside(fqn: string, paths: { has(path: WorkspacePath): boolean }): boolean;
}

const seat = (): never => {
  throw new Error('SEAT: DefinitionIndex');
};

export class DefinitionIndex {
  /** The same object always, answering for the files held when it is asked. */
  get lookup(): WorkspaceDefinitions {
    return seat();
  }

  /** The ambient declaration files' channels (decision 428), in place of those before; no files of the index. */
  setAmbient(_ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>): void {
    seat();
  }

  /**
   * Holds `source`, in place of what it held for its path; when this throws, nothing. `source` must not
   * change while it is held: its keys say what `remove` takes out.
   */
  put(_source: DefinitionSource, _extraction: () => ExtractedFile): void {
    seat();
  }

  /** Forgets the file at `path`; a path it does not hold is a no-op. */
  remove(_path: WorkspacePath): void {
    seat();
  }

  /** Forgets what it read of the files' nodes and edges, but which are classic scripts: it reads them again when asked. */
  forgetRead(): void {
    seat();
  }
}
