// Where ty may look for a module, and which imports it would read as another module than python-path does
// (loop 15 decision 686). ty's search paths hold for every file; python-path's hold for one.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { ImportBindingRef } from './contract';
import { PythonPathResolver, STDLIB_MODULE_NAMES, type PythonPathOptions } from './python-path';

/** The Python files of a pass, each with what its import statements name. */
export type PythonImports = ReadonlyMap<WorkspacePath, readonly ImportBindingRef[]>;

export interface TySearch {
  /** The folders ty is told to search beside its own: python-path's source roots, then its projects'. */
  readonly extraPaths: readonly string[];
  readonly misread: ReadonlyMap<WorkspacePath, Misread>;
}

/** What ty must not be shown of one file. */
export interface Misread {
  /** The modules its imports name, as written with their leading dots (`..a.b`). */
  readonly modules: ReadonlySet<string>;
  /** The files a `from m import *` of them could mean: their names are bound here, unseen by ty. */
  readonly wildcards: readonly WorkspacePath[];
}

const IDENTIFIER = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const under = (dir: string, path: string): string => (dir === '' ? path : `${dir}/${path}`);
const dotted = (...parts: readonly string[]): string =>
  parts.filter((part) => part !== '').join('.');
const foldersOf = (path: string): string[] =>
  path.split('/').map((_, i, parts) => parts.slice(0, i).join('/'));

/** The dotted name of `file` below `root`, or undefined when a folder on the way is no Python name. */
function moduleName(root: string, file: string): string | undefined {
  const parts = file
    .slice(root === '' ? 0 : root.length + 1)
    .replace(/(?:(^|\/)__init__)?\.py$/, '$1')
    .replace(/\/$/, '')
    .split('/');
  return parts.every((part) => IDENTIFIER.test(part)) ? parts.join('.') : undefined;
}

/** Where a search with some extra folders reads another module than python-path. */
interface Reading {
  readonly misread: ReadonlyMap<WorkspacePath, Misread>;
  /** The folders python-path finds a module under and ty, with those extra folders, does not search. */
  readonly unsearched: ReadonlySet<string>;
  /** The imports of those modules, which ty finds nowhere: file, then module as in `Misread.modules`. */
  readonly unread: ReadonlySet<string>;
}
const pairOf = (file: WorkspacePath, module: string): string => `${file}\0${module}`;

/**
 * `extraPaths`, and every import that ty may read as a file python-path does not find for it. ty searches
 * `extraPaths`, then `src`, `python`, a folder X that holds an X, the root and the standard library; what
 * none of them has, it looks for in the importing file's folder and those above that are no package; a
 * relative import is first made absolute under one of them. `extraPaths` are in cpg's own order, so the
 * first that holds a module is the one ty reads. Past them the order is not relied on: an import is
 * misread when ANY place left holds its module as another file than python-path finds, or python-path
 * finds none.
 *
 * `extraPaths` are the source roots, the projects' folders, and then each other folder python-path finds a
 * module under (a script's own, the one above a folder run by its name, the one above a package that no
 * Python name leads to). Those last hold for every file, as the rest do, so one is left out when it holds
 * a module named as one of the standard library, or when with it ty would misread an import that it reads
 * right without it, a library's among them. An import that ty found nowhere loses nothing.
 */
export function tySearch(
  rootPath: string,
  layout: PythonPathOptions,
  imports: PythonImports,
): TySearch {
  const { sourceRoots = [], projectPackages = new Map<string, readonly WorkspacePath[]>() } =
    layout;
  let extraPaths: readonly string[] = [
    ...new Set([...sourceRoots, ...[...projectPackages.values()].flat()]),
  ];
  const readingWith = readerOf(rootPath, layout, imports);
  let now = readingWith(extraPaths);
  for (const folder of now.unsearched) {
    if (holdsStandardName(folder, imports)) continue;
    const wider = [...extraPaths, folder];
    const next = readingWith(wider);
    const { misread, unread } = now;
    const isNoWorse = [...next.misread].every(([file, { modules }]) =>
      [...modules].every(
        (module) =>
          misread.get(file)?.modules.has(module) === true || unread.has(pairOf(file, module)),
      ),
    );
    if (isNoWorse) [extraPaths, now] = [wider, next];
  }
  return { extraPaths, misread: now.misread };
}

/** Whether `folder` holds a module that every file would read in place of the standard library's. */
const holdsStandardName = (folder: string, imports: PythonImports): boolean =>
  [...imports.keys()].some((file) => {
    if (folder !== '' && !file.startsWith(`${folder}/`)) return false;
    return STDLIB_MODULE_NAMES.has(moduleName(folder, file) ?? '');
  });

/** What ty reads of `imports` when it is given some extra folders, beside what python-path reads. */
function readerOf(
  rootPath: string,
  layout: PythonPathOptions,
  imports: PythonImports,
): (extraPaths: readonly string[]) => Reading {
  const doubled = [...imports.keys()].flatMap((file) => {
    const [first, second, third] = file.split('/');
    return first !== undefined && first === second && third !== undefined ? [first] : [];
  });
  function has(path: string): path is WorkspacePath {
    return isWorkspacePath(path) && imports.has(path);
  }
  const isPackage = (folder: string): boolean => has(under(folder, '__init__.py'));
  const find = PythonPathResolver.finder(layout, rootPath, has);
  const found = new Map<string, WorkspacePath | undefined>();
  const findPython = (file: WorkspacePath, name: string, relativeDepth: number) => {
    const key = `${file}\0${String(relativeDepth)}${name}`;
    if (!found.has(key)) found.set(key, find(file, name, relativeDepth));
    return found.get(key);
  };

  return (extraPaths) => {
    const searched = new Set<string>([...extraPaths, '', 'src', 'python', ...doubled]);
    const files = new Map<string, Set<WorkspacePath>>();
    const inExtra = new Map<string, { readonly at: number; readonly file: WorkspacePath }>();
    for (const file of imports.keys()) {
      for (const root of foldersOf(file)) {
        if (!searched.has(root)) continue;
        const name = moduleName(root, file);
        // A package hides the module file beside it.
        const hidden = !file.endsWith('/__init__.py') && has(file.replace(/\.py$/, '/__init__.py'));
        if (name === undefined || name === '' || hidden) continue;
        files.set(name, (files.get(name) ?? new Set()).add(file));
        const at = extraPaths.findIndex((path) => path === root);
        if (at !== -1 && at < (inExtra.get(name)?.at ?? Infinity)) inExtra.set(name, { at, file });
      }
    }

    const placesOf = (file: WorkspacePath, module: string): ReadonlySet<WorkspacePath> => {
      const first = inExtra.get(module);
      if (first !== undefined) return new Set([first.file]);
      const places = new Set<WorkspacePath>(files.get(module));
      if (STDLIB_MODULE_NAMES.has(module.split('.')[0] ?? '')) return places;
      for (const folder of foldersOf(file)) {
        if (searched.has(folder) || isPackage(folder)) continue;
        const base = under(folder, module.replaceAll('.', '/'));
        const place = [`${base}/__init__.py`, `${base}.py`].find(has);
        if (place !== undefined) places.add(place);
      }
      return places;
    };
    const unsearched = new Set<string>();
    const unread = new Set<string>();
    /** The files `binding` could mean, to ty or to python-path, when they are not one and the same. */
    const readings = (file: WorkspacePath, binding: ImportBindingRef): readonly WorkspacePath[] => {
      const pair = pairOf(file, '.'.repeat(binding.relativeDepth) + binding.module);
      const { module, relativeDepth, imported } = binding;
      const folders = file.split('/').slice(0, -1);
      const base = folders.slice(0, folders.length - Math.max(0, relativeDepth - 1)).join('/');
      const prefixes =
        relativeDepth === 0
          ? ['']
          : [...foldersOf(base), base]
              .filter((root) => searched.has(root))
              .map((root) => base.slice(root === '' ? 0 : root.length + 1))
              .filter((rest) =>
                rest.split('/').every((part) => part === '' || IDENTIFIER.test(part)),
              )
              .map((rest) => rest.replaceAll('/', '.'));
      if (prefixes.length === 0 && isPackage(base)) {
        unsearched.add(aboveTop(base, isPackage));
        unread.add(pair);
      }
      return prefixes.flatMap((prefix) => {
        const differing = (name: string): WorkspacePath[] => {
          const places = [...placesOf(file, dotted(prefix, name))];
          const own = findPython(file, name, relativeDepth);
          if (places.length === 0 && own !== undefined && relativeDepth === 0) {
            const folder = folderOf(own, name);
            if (folder !== undefined) unsearched.add(folder);
            unread.add(pair);
          }
          if (places.every((place) => place === own)) return [];
          return own === undefined ? places : [...places, own];
        };
        const isModule = placesOf(file, dotted(prefix, module)).size > 0;
        if (isModule || findPython(file, module, relativeDepth) !== undefined)
          return differing(module);
        // A folder with no `__init__.py`: what is imported from it is a module of its own.
        return imported === undefined || imported === '*'
          ? []
          : differing(dotted(module, imported));
      });
    };

    const misread = new Map<WorkspacePath, Misread>();
    for (const [file, bindings] of imports) {
      const modules = new Set<string>();
      const wildcards = new Set<WorkspacePath>();
      for (const binding of bindings) {
        const { module, relativeDepth, imported } = binding;
        // `import a.b` reads `a` too.
        const names = module.split('.');
        const written =
          imported === undefined ? names.map((_, i) => names.slice(0, i + 1).join('.')) : [module];
        for (const name of written) {
          const read = readings(file, { ...binding, module: name });
          if (read.length === 0) continue;
          modules.add('.'.repeat(relativeDepth) + name);
          if (imported === '*') for (const place of read) wildcards.add(place);
        }
      }
      if (modules.size > 0) misread.set(file, { modules, wildcards: [...wildcards] });
    }
    return { misread, unread, unsearched };
  };
}

/** The folder above the outermost package that `folder`, a package, lies in. */
function aboveTop(folder: string, isPackage: (folder: string) => boolean): string {
  const above = folder.split('/').slice(0, -1).join('/');
  return above !== '' && isPackage(above) ? aboveTop(above, isPackage) : above;
}

/** The folder under which `file` is the module `name`; undefined when it is not under that name. */
function folderOf(file: WorkspacePath, name: string): string | undefined {
  const path = name.replaceAll('.', '/');
  const module = file.replace(/(?:\/__init__)?\.py$/, '');
  if (module === path) return '';
  return module.endsWith(`/${path}`) ? module.slice(0, -path.length - 1) : undefined;
}

const GAP = String.raw`(?:[ \t]|\\\r?\n)`;
const DOTTED = String.raw`[.\p{ID_Continue}]+`;
const FROM = new RegExp(
  String.raw`((?:^|[;:])${GAP}*from${GAP}*)(${DOTTED})(?=${GAP}*import\b)`,
  'gmu',
);
const ELEMENT = String.raw`${DOTTED}(?:${GAP}+as${GAP}+[\p{ID_Continue}]+)?`;
const IMPORT = new RegExp(
  String.raw`((?:^|[;:])${GAP}*)(import${GAP}+${ELEMENT}(?:${GAP}*,${GAP}*${ELEMENT})*)(?=([^\r\n]*))`,
  'gmu',
);
/** A name no source binds (a letter of its own, one UTF-16 unit): a value ty knows nothing of. */
export const UNBOUND = '\u01c3';

/** One `import` statement without `modules`; `rest` is what follows it on its line. */
function importWithout(statement: string, rest: string, modules: ReadonlySet<string>): string {
  const [first = '', ...continued] = statement.split(/\\\r?\n/);
  const elements = statement
    .replace(/\\\r?\n/g, ' ')
    .replace(/^import\s+/, '')
    .split(',')
    .map((element) => {
      const [module = '', , alias] = element.trim().split(/\s+/);
      const names = module.split('.');
      const at = names.findIndex((_, i) => modules.has(names.slice(0, i + 1).join('.')));
      return { module, alias, names, at };
    });
  if (elements.every(({ at }) => at === -1)) return statement;
  const unbound = elements.filter(({ at }) => at === 0);
  const kept = elements.filter((element) => !unbound.includes(element));
  const bind = (all: typeof elements): string =>
    all.map(({ alias, names }) => `${alias ?? names[0] ?? ''}=`).join('') + UNBOUND;
  // `import a.b` with only `a.b` misread still binds `a`.
  const written = kept.map(({ module, alias, names, at }) => {
    const shown = at === -1 ? module : [...names.slice(0, at), UNBOUND].join('.');
    return alias === undefined ? shown : `${shown} as ${alias}`;
  });
  const parts = [
    ...(kept.length > 0 ? [`import ${written.join(',')}`] : []),
    ...(unbound.length > 0 ? [bind(unbound)] : []),
  ];
  const shown = parts.join(';');
  const breaks = statement.match(/\\\r?\n/g) ?? [];
  if (breaks.length > 0)
    return shown + breaks.map((br, i) => br + ' '.repeat(continued[i]?.length ?? 0)).join('');
  // Only what follows on the line could move: then every name of the statement goes.
  const fits = shown.length <= first.length || /^\s*(?:#|$)/.test(rest);
  return (fits ? shown : bind(elements)).padEnd(first.length);
}

/**
 * `text` with no import statement naming one of `modules`: ty then knows nothing of what those imports
 * bind, the names stay bound, and no other token moves.
 */
export function withoutModules(text: string, modules: ReadonlySet<string>): string {
  return text
    .replace(
      FROM,
      (_, head: string, name: string) =>
        head + (modules.has(name) ? UNBOUND.repeat(name.length) : name),
    )
    .replace(
      IMPORT,
      (_, head: string, statement: string, rest: string) =>
        head + importWithout(statement, rest, modules),
    );
}
