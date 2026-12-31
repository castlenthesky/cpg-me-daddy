// Which modules a script reads beside itself (loop 15 item 3, sprint 15C). SEAT: it finds none yet.
import type { WorkspacePath } from '@cpg/model';
import type { LookupPythonClasses, RefSite } from './contract';
import type { PythonPathOptions } from './python-path';

/** What an extraction says of one Python file, as much as the rules over all of them read. */
export interface PythonFile {
  readonly pythonClasses?: LookupPythonClasses | undefined;
  readonly refSites: readonly RefSite[];
}
export type PythonFiles = ReadonlyMap<WorkspacePath, PythonFile>;

/** For each file that reads a module beside a script, those modules by the name it writes. */
export type ModulesBeside = ReadonlyMap<WorkspacePath, ReadonlyMap<string, WorkspacePath>>;

/** SEAT. The modules that the scripts of `files` read beside themselves, where python-path finds none. */
export function modulesBesideScripts(
  _rootPath: string,
  _layout: PythonPathOptions,
  _files: PythonFiles,
): ModulesBeside {
  return new Map();
}
