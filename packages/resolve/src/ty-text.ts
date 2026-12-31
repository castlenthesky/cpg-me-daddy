// What ty is shown of code it misjudges though the source settles it (loop 15, sprint 15C2-1): the same text
// with the misjudged thing written another way.
// SEAT: every function gives its text back unchanged, or nothing. The rules arrive with the implementation.
import type { WorkspacePath } from '@cpg/model';
import type { RefSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';
import type { BaseAnswer, Cut } from './ty-bases';

/** What the rules read beside one file's text. */
export interface TextFacts extends Names {
  /** What ty says of the base with this site (`basesToCut`). */
  readonly answerOf: (filePath: WorkspacePath, site: string) => BaseAnswer | undefined;
  /** Whether ty knows nothing of what the import with this site binds. */
  readonly isUnknown: (filePath: WorkspacePath, site: string) => boolean;
}

/** Names that hold for every file, whatever file says them. */
export interface Names {
  /** What a type variable is bound to, by its last name. */
  readonly bounds: ReadonlySet<string>;
  /** The attributes given a value, or deleted, through another name than `self`. */
  readonly written: ReadonlySet<string>;
}

/** The two texts of a file. */
export interface Texts {
  /** What ty itself is shown. */
  readonly first: (filePath: WorkspacePath, text: string) => string;
  /** What the second look is shown, without the bases of `cuts` too. */
  readonly second: (filePath: WorkspacePath, text: string, cuts?: readonly Cut[]) => string;
}

export function textsOf(_files: PythonFiles, _facts: TextFacts): Texts {
  return { first: (_, text) => text, second: (_, text) => text };
}

/** The names of `Names` that `text` says. */
export function namesIn(_text: string): Names {
  return { bounds: new Set(), written: new Set() };
}

/** The imports of `file` that give a parameter of `Generic[..]` or `Protocol[..]`, from outside `typing`. */
export function parameterImports(_file: PythonFile, _text: string): readonly RefSite[] {
  return [];
}
