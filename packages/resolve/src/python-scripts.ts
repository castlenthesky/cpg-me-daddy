// Which modules a script reads beside itself (loop 15 item 3, sprint 15C). Python puts the folder of the
// file it runs first on `sys.path`, whether or not that folder is a package; decision 163a searches a
// file's own folder only when it is none.
import type { WorkspacePath } from '@cpg/model';
import type { LookupPythonClasses, RefSite } from './contract';
import {
  dirOf,
  findUnder,
  PythonPathResolver,
  STARTED_MODULE,
  STDLIB_MODULE_NAMES,
  type PythonPathOptions,
} from './python-path';

/** What an extraction says of one Python file, as much as the rules over all of them read. */
export interface PythonFile {
  readonly pythonClasses?: LookupPythonClasses | undefined;
  readonly refSites: readonly RefSite[];
}
export type PythonFiles = ReadonlyMap<WorkspacePath, PythonFile>;

/** For each file that reads a module beside a script, those modules by the name it writes. */
export type ModulesBeside = ReadonlyMap<WorkspacePath, ReadonlyMap<string, WorkspacePath>>;

/** One name an import may load: `a.b` of `import a.b`; `a`, then `a.b`, of `from a import b`. */
interface Asked {
  readonly module: string;
  readonly depth: number;
}

/** What `file` imports, anywhere in it: the names each import may load, the module it is written with first. */
const importsOf = ({ refSites }: PythonFile): readonly (readonly Asked[])[] =>
  refSites.flatMap(({ importBinding }) => {
    if (importBinding === undefined) return [];
    const { imported, module, relativeDepth: depth } = importBinding;
    const whole = { module, depth };
    if (imported === undefined || imported === '*') return [[whole]];
    return [[whole, { module: module === '' ? imported : `${module}.${imported}`, depth }]];
  });
const firstOf = (module: string): string => module.split('.')[0] ?? '';

/**
 * Whether the file can run as a module alone (`python -m a.b`), which searches the folder it is started in
 * and not the file's own: it stops at a relative import when it is run by its path. One with a fallback for
 * the same name is written to run both ways, and one in a function may never run.
 */
const isModuleOnly = ({ refSites }: PythonFile): boolean => {
  const imports = refSites.filter(({ importBinding }) => importBinding !== undefined);
  const fallbacks = new Set(
    imports.flatMap(({ importBinding, importFallback }) =>
      importFallback === true ? [importBinding?.local] : [],
    ),
  );
  return imports.some(
    ({ importBinding, importFallback, scope }) =>
      scope === '$root' &&
      importFallback !== true &&
      (importBinding?.relativeDepth ?? 0) > 0 &&
      !fallbacks.has(importBinding?.local),
  );
};

/**
 * The modules that the SCRIPTS of `files` read beside themselves, where python-path finds none. A script
 * is a file with a script-only block (`PythonClasses.script`) that can be run by its path. What it imports
 * from its folder, at any depth, runs in the script's process, so it reads beside the script too, and not
 * beside itself. python-path searches a file's own folder only when that is no package.
 *
 * A name is left out when its first part is a module of the standard library or one python-path finds, or
 * when the file beside imports a module of that first part that is not beside: a script's `openai.py` that
 * imports `openai` shows that `openai` is the library, not that file. So is one that two scripts read as two
 * files: which of them runs is not known.
 */
export function modulesBesideScripts(
  rootPath: string,
  layout: PythonPathOptions,
  files: PythonFiles,
): ModulesBeside {
  const isIndexed = (path: WorkspacePath): boolean => files.has(path);
  const find = PythonPathResolver.finder(layout, rootPath, isIndexed);
  const under = (folder: string, module: string): WorkspacePath | undefined =>
    findUnder(folder, module, { isIndexed });
  const beside = new Map<WorkspacePath, Map<string, Set<WorkspacePath>>>();

  /** The file beside, in `folder`, that `module` of `path` is; undefined when it is something else. */
  const besideOf = (
    folder: string,
    path: WorkspacePath,
    module: string,
  ): WorkspacePath | undefined => {
    const first = firstOf(module);
    const place = under(folder, module);
    const file = place === undefined ? undefined : files.get(place);
    const isElsewhere = STDLIB_MODULE_NAMES.has(first) || first === STARTED_MODULE;
    if (file === undefined || isElsewhere || find(path, first, 0) !== undefined) return undefined;
    const isLibrary = importsOf(file).some(([whole]) => {
      if (whole === undefined || whole.depth > 0 || firstOf(whole.module) !== first) return false;
      const own = under(folder, whole.module);
      return own === undefined || own === place;
    });
    return isLibrary ? undefined : place;
  };

  const scripts = new Map<string, Set<WorkspacePath>>();
  for (const [path, file] of files) {
    if (file.pythonClasses?.script !== true || isModuleOnly(file)) continue;
    const folder = dirOf(path);
    scripts.set(folder, (scripts.get(folder) ?? new Set()).add(path));
  }
  // What a file reads beside a script rests on the script's folder alone: one walk for all of a folder.
  // A Set gives the files added while it is read.
  for (const [folder, reached] of scripts) {
    for (const path of reached) {
      const file = files.get(path);
      for (const names of file === undefined ? [] : importsOf(file)) {
        const known = names.map(({ depth, module }) => find(path, module, depth));
        const found = names.map(({ depth, module }) =>
          depth > 0 || known.some((place) => place !== undefined)
            ? undefined
            : besideOf(folder, path, module),
        );
        const nth = found.findIndex((place) => place !== undefined);
        const [place, module] = [found[nth], names[nth]?.module];
        if (place !== undefined && module !== undefined) {
          const modules = beside.get(path) ?? new Map<string, Set<WorkspacePath>>();
          beside.set(path, modules.set(module, (modules.get(module) ?? new Set()).add(place)));
        }
        for (const one of [...known, ...found])
          if (one !== undefined && one.startsWith(`${folder}/`)) reached.add(one);
      }
    }
  }

  const agreed = [...beside].map(([path, modules]) => {
    const one = [...modules].flatMap(([module, places]) => {
      const [place, ...others] = places;
      return place === undefined || others.length > 0 ? [] : [[module, place] as const];
    });
    return [path, new Map(one)] as const;
  });
  return new Map(agreed.filter(([, modules]) => modules.size > 0));
}
