/**
 * unused-function's graded mode (loop 14 decisions 645, 655 and 665): an exported function that nothing in the
 * workspace uses, and that no code outside it is meant to use. With `analyze.rules.unused-function.exported`
 * on, the rule asks it of each function that it would count as `exported`, so of one with no CALLS or
 * REFERENCES edge. Off, that count stays as it was.
 *
 * Tests count as a use here, and nowhere else in the rule. One that is not exported and that only a test uses is
 * a finding (decision 625): the program does not need it. But an export is often made only so that a test can
 * import it, so one that a test names is counted (`exported-test-only`) and is no finding.
 *
 * The first of these that holds is counted. One with none of them is a finding.
 * 1. `exported-imported`: an import in another file binds it, and is no re-export.
 * 2. `exported-no-manifest`: no manifest says who may use it.
 *    - No package holds its file (below).
 *    - The file belongs to a package at the workspace's root that is not published, and a package.json
 *      requires a package of the workspace that was not found (REQUIRES.link `missing`): the file may be its.
 *    - Asked after 3: its npm package is published, and one of the package's entries names no file of it.
 * 3. `exported-package-api`: a published package offers it.
 *    - npm: an entry of any published package gives it (below).
 *    - Python: an install puts its file where others can import it (below), or some `__all__` of the
 *      workspace lists its name.
 * 4. `exported-package-entry`: something outside the workspace starts it.
 *    - npm: an entry of a private package gives it, and nothing in the workspace imports that package: no
 *      IMPORTS_PACKAGE to a PACKAGE it declares, and no module of another package loads an entry of it.
 *    - Python: an entry `module:name` of a pyproject.toml names it, by the end of its module's path or all.
 * 5. `exported-module-not-loaded`: no import that runs loads its file (a type-only one does not run). The file
 *    is run by hand or by its name, or all of it is dead, which is not for one function to say.
 * 6. `exported-framework-file`: its package requires a framework that loads the file by its name or its place:
 *    `next`, `@sveltejs/kit`, `@solidjs/start` or `@docusaurus/core` (FRAMEWORK_FILES).
 * 7. `exported-unread-file`: code that the graph does not hold may use it. Its own FILE is not `ready` or has a
 *    `syntax_error`; or a file the graph holds no code of, or damaged code, names it (OutsideNames.unread);
 *    or not every file outside the graph could be read.
 * 8. `exported-decorated`: a Python function with a decorator, which may register it.
 * 9. `exported-name-read`: it has no METHOD.name_unread: its own file names it, or may.
 * 10. `exported-name-read-elsewhere`: an import that nothing was linked to, and that is not `external`, or a
 *    CALL with no CALLS edge writes its name.
 * 11. `exported-module-taken`: another file takes the whole of its file, or of one that gives it:
 *    `import * as m`, `import('./m')`, `require('./m')`, Python's `import m`, or a default import that
 *    nothing was linked to.
 * 12. `exported-test-only`: a file that the walk leaves out names it (OutsideNames.imported).
 * In 7, 10 and 12 a function's names are its own and each it is re-exported under.
 *
 * The finding: at the name, the METHOD its one node id,
 * `exported but unused in this workspace: nothing imports <name>, and no package entry point re-exports it`;
 * or, when a private package offers it to the others,
 * `exported but unused in this workspace: nothing imports <name>, and the package that offers it, <package>, is
 * private`, with the package's name, or its package.json's path when it has none.
 *
 * **The package that holds a file.** For JavaScript and TypeScript the nearest package.json above it that has a
 * name or says `private: true`, and none when one with status `error` is nearer. For Python the nearest folder
 * above it with a setup.py, a setup.cfg or a pyproject.toml; none when that is a pyproject.toml with no
 * [project] name. It is published when it has a name and is not private; one with a setup.py or a setup.cfg
 * always is.
 *
 * **What an entry gives.** An entry of a package.json (MANIFEST.entries) names each file of its package that has
 * the entry's path but for the extension; else what follows its first folder, in the package's folder or one
 * below it (`./dist/cli.js`: `src/cli.ts`); else what follows its second, and so on. A folder stands for its
 * index, and `*` for any text. With `*` alone left (`./dist/*`) it names all of `src/` and each file directly in
 * the package's folder. Styles and data are no entries. When one names no file, `index` and `src/index` are entries too. A file gives all it exports, and what it
 * re-exports: with `export *` all that the other file gives, with `export { f }` that function.
 *
 * **What an install of a Python project ships.** All of its `src/`; each folder with an `__init__.py` or a
 * `py.typed`, but those setuptools never ships (`tests`, `docs`, `scripts`: NOT_SHIPPED); such a folder in one
 * that is the first word of the project's name (a namespace package); and the module of the project's own
 * name. Nothing with a name on its path that starts with one `_`: by convention that is private.
 *
 * What it does not see, so a finding can be wrong: a name in a string, or put together at run time; a config
 * file or a page that is not in the graph; code outside the workspace's root, or that git ignores; a
 * built bundle; and `export { f as g }`, when only a test imports g. Names are matched as text, whatever module
 * the other file means, so a function can also be counted that is a finding.
 */
import type { GraphNode } from '@cpg/model';
import type { GraphIndex } from './graph';
import type { OutsideNames } from './types';

/** Why an exported function that nothing calls or uses is no finding, in the order they are asked. */
export type ExportKept =
  | 'exported-imported'
  | 'exported-no-manifest'
  | 'exported-package-api'
  | 'exported-package-entry'
  | 'exported-module-not-loaded'
  | 'exported-framework-file'
  | 'exported-unread-file'
  | 'exported-decorated'
  | 'exported-name-read'
  | 'exported-name-read-elsewhere'
  | 'exported-module-taken'
  | 'exported-test-only';

/** The path an import may write for a module: with no extension, and a folder for its index. */
// SEAT
export const modulePathOf = (path: string): string => path;

/** Who may reach the exported functions of the workspace. */
// SEAT
export class Exports {
  constructor(
    readonly index: GraphIndex,
    readonly files: ReadonlyMap<unknown, GraphNode>,
    readonly outside: OutsideNames | undefined,
  ) {}

  reasonToKeep(_method: GraphNode): ExportKept | undefined {
    throw new Error('SEAT: unused-function exported');
  }

  messageFor(_method: GraphNode): string {
    throw new Error('SEAT: unused-function exported');
  }
}
