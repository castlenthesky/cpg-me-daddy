// What ty is shown of code it misjudges though the source settles it (loop 15, sprint 15C2-1): the same text
// with the misjudged thing written another way.
// SEAT: every function gives its text back unchanged, or nothing. The rules arrive with the implementation.
import type { WorkspacePath } from '@cpg/model';
import type { RefSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';
import type { BaseAnswer } from './ty-bases';

/** What the rules read beside one file's text. */
export interface TextFacts {
  /** What ty says of the base with this site (`basesToCut`). */
  readonly answerOf: (filePath: WorkspacePath, site: string) => BaseAnswer | undefined;
  /** Whether ty knows nothing of what the import with this site binds. */
  readonly isUnknown: (filePath: WorkspacePath, site: string) => boolean;
  /** The names some type variable of the workspace is bound to (`boundNames`). */
  readonly bounds: ReadonlySet<string>;
}

/** The two texts of a file. */
export interface Texts {
  /** What ty itself is shown. */
  readonly first: (filePath: WorkspacePath, text: string) => string;
  /** What the second look is shown, before the bases it leaves out. */
  readonly second: (filePath: WorkspacePath, text: string) => string;
}

export function textsOf(_files: PythonFiles, _facts: TextFacts): Texts {
  return { first: (_, text) => text, second: (_, text) => text };
}

/** The last name of each bound that a type variable of `text` is given. */
export function boundNames(_text: string): readonly string[] {
  return [];
}

/** The imports of `file` that give a parameter of `Generic[..]` or `Protocol[..]`, from outside `typing`. */
export function parameterImports(_file: PythonFile, _text: string): readonly RefSite[] {
  return [];
}
