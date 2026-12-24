// What the files that the graph holds no code of say of its functions (loop 14 decisions 665 and 667). Read from
// disk when the workspace is analyzed, and kept nowhere: neither the graph nor a watch knows of them.
//
// Which files. Every JavaScript, TypeScript and Python file, and every file that may hold some beside other text
// (.vue, .svelte, .astro, .mdx, .marko, .html, .htm, .ipynb, .pyx, .pxd), below the root and of any size. Not those
// whose code the graph holds, whole; nor what git ignores; nor NEVER_SOURCE: other people's code, caches and
// built files. The config's `exclude` does not count: a file it leaves out may use a function.
//
// Two groups. `unread`: the graph has a FILE of it but no code, or damaged code. `imported`: the walk leaves it
// out. That is a test, or source in a folder with a name such as `build`.
//
// What is read of one, as text:
// - A JavaScript or TypeScript file of `imported`: each name in its `import .. from` and `export { .. } from`.
//   When it takes a module whole (`* as m`, `import(..)`, `require(..)`, `jest.requireActual(..)`,
//   `vi.importActual(..)`), every word of the file: any may be a member.
// - A Python file of `imported`: what its `from m import ..` binds, every name after a dot (`m.f`), and every
//   string that is a name or a path of names (`setattr(m, "f", ..)`, `patch("pkg.m.f")`). With
//   `from m import *`, every word.
// - Any other: every word.
// - `modules`: the module whose default export it takes, since that needs not the function's name:
//   `import run from './run'`, `{ default as run }`, and in a file that writes `default`, each that `import(..)`
//   or `require(..)` takes. A relative one is a path from the root, an alias (`@/lib/run`) what follows it. A
//   package's name (`react`) says nothing, nor does `import type`.
// A comment in an import list does not hide the rest of the list.

import type { GraphPayload } from '@cpg/model';
import type { AnalyzeConfig, AnalyzeResult, AnalyzeRuleId, OutsideNames } from './analyze/types';
import type { AskGit } from './walker/tracked';

/**
 * Reads every JavaScript, TypeScript and Python file below `root` whose code `payload` does not hold, and
 * every page or notebook that may hold some, but what git ignores and NEVER_SOURCE lists. One the graph has a
 * FILE of counts as unread, any other as left out. Never rejects: what cannot be read makes it not complete.
 */
// SEAT
export function readOutsideNames(
  _payload: GraphPayload,
  _root: string,
  _askGit?: AskGit,
): Promise<OutsideNames> {
  return Promise.reject(new Error('SEAT: the reader of the files outside the graph'));
}

export interface AnalyzeWorkspaceOptions {
  /** How to ask git which ignored files it tracks: the host's, with its own environment. */
  readonly askGit?: AskGit | undefined;
  /** The rules whose findings are asked for: a kept result does when none of them reads the files outside. */
  readonly rules?: ReadonlySet<AnalyzeRuleId>;
}

/**
 * `analyze` over a workspace on disk: what `cpg analyze` and graph_status both run, so that they say the same.
 * With unused-function's `exported` on it reads the files the graph holds no code of, each time, since no watch
 * hears of a change in them. The result is kept while `payload` and `config` live, until one of those files
 * changes.
 */
// SEAT
export function analyzeWorkspace(
  _payload: GraphPayload,
  _config: AnalyzeConfig,
  _root: string,
  _options: AnalyzeWorkspaceOptions = {},
): Promise<AnalyzeResult> {
  return Promise.reject(new Error('SEAT: analyzeWorkspace'));
}
