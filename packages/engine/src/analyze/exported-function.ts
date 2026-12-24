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
 * 10. `exported-name-read-elsewhere`: an open import, or a CALL with no CALLS edge, writes its name. An import is
 *    open when nothing was linked to it and it is not `external`; so is a script's that is `external` but whose
 *    package no manifest requires, for an alias that only a bundler knows (`components/Row`) looks like that.
 * 11. `exported-module-taken`: another file takes the whole of its file, or of one that gives it:
 *    `import * as m`, `export * as m from`, `import('./m')`, `require('./m')`, Python's `import m`, or a default
 *    import that nothing was linked to. When no file was found for an open one, by the end of the path it writes.
 * 12. `exported-test-only`: a file that the walk leaves out names it (OutsideNames.imported).
 * In 7, 10 and 12 a function's names are its own and each it is re-exported under. In 7, 11 and 12 the module that
 * a default import or a whole one takes may be its file, a file that re-exports it as `default`, or, by the
 * package's name, a package whose entries give it.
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
 * `py.typed`, but those setuptools never ships (`tests`, `docs`, `scripts`: NOT_SHIPPED); such a folder at any
 * depth in one that is the first word of the project's name (a namespace package); and the module or folder of
 * the project's own name, a folder also when it is one down (`lib/tool`, `python/tool`). Nothing with a name on its path that starts with one `_`: by convention that is private.
 *
 * What it does not see, so a finding can be wrong: a name in a string, or put together at run time; a config
 * file or a page that is not in the graph; code outside the workspace's root, or that git ignores; a
 * built bundle; and `export { f as g }` in the function's own file, when only a test or a page imports g. Names are matched as text, whatever module
 * the other file means, so a function can also be counted that is a finding.
 */
import { posix } from 'node:path';
import type { GraphNode } from '@cpg/model';
import { chainOf, manifestsOf } from './dependencies';
import { displayName, fileOf, isDecorated, pushMap, stringsOf, uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import type { FileNames, OutsideNames } from './types';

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

const SCRIPT = /\.[cm]?[jt]sx?$/;
const PYTHON = /\.pyi?$/;

/**
 * The files a framework loads by their name or place, below the root of a package that requires it: those the
 * benchmark projects have (docs/evals/analytics/unused-exports/).
 */
const FRAMEWORK_FILES: ReadonlyMap<string, RegExp> = new Map([
  [
    'next',
    /^(?:src\/)?(?:app\/(?:.*\/)?(?:page|layout|route|not-found|error|robots|sitemap)|pages\/.+)\.[cm]?[jt]sx?$/,
  ],
  ['@sveltejs/kit', /^src\/routes\/(?:.*\/)?\+(?:page|layout|server)(?:\.[^/]+)?\.[cm]?[jt]s$/],
  ['@solidjs/start', /^src\/(?:routes\/.+|app)\.[jt]sx?$/],
  ['@docusaurus/core', /^src\/pages\/.+\.[jt]sx?$/],
]);

/** The top folders setuptools never ships from a flat layout (FlatLayoutPackageFinder.DEFAULT_EXCLUDE). */
const NOT_SHIPPED =
  /^(?:ci|bin|debian|docs?|documentation|manpages|news|newsfragments|changelog|tests?|unit_tests?|examples?|scripts|tools|utils?|python|build|dist|venv|env|requirements|tasks|fabfile|site_scons|benchmarks?|exercises?|htmlcov|[._].*)$/;

/** The path of an entry or of a file one may name, with nothing after the first dot of its last name. */
const stemOf = (path: string): string => path.replace(/^\.\//, '').replace(/(?:\.[^./]+)+$/, '');

const EXTENSION = /(?:\.d)?\.(?:[cm]?[jt]sx?|pyi?|vue|svelte|astro|mdx|marko)$/;

/** The path an import may write for a module: with no extension, and a folder for its index. */
export const modulePathOf = (path: string): string =>
  path.replace(EXTENSION, '').replace(/(?:^|\/)index$/, '');

/** What FileNames.modules holds for the module that `file` writes as `specifier`. */
export function modulesOf(file: string, specifier: string): readonly string[] {
  if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
    const path = posix.join('/', posix.dirname(file), specifier);
    return [`/${modulePathOf(path.slice(1))}`];
  }
  const [name] = /^(?:@[\w.-]+\/)?\w[\w.-]*(?=\/|$)/.exec(specifier) ?? [];
  const path = modulePathOf(specifier.replace(/^[@~#$]\/?/, ''));
  return [...(name === undefined ? [] : [`npm:${name}`]), ...(path.includes('/') ? [path] : [])];
}

const escaped = (text: string): string => text.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`);

/** One package.json or pyproject.toml, or the setup.py or setup.cfg of a folder without one. */
interface Package {
  /** `''`, or a folder with a `/` at its end. */
  readonly root: string;
  /** Whether it is made to be installed by others. */
  readonly isPublished: boolean;
  readonly node: GraphNode | undefined;
}

/** What some files give to who imports them, with what they re-export. */
interface Given {
  /** The files it gives every export of. */
  readonly files: ReadonlySet<string>;
  /** The SYMBOLs it gives by name. */
  readonly symbols: ReadonlySet<string>;
}

/** What the entries of an npm package give. */
interface Offer extends Given {
  readonly owner: Package;
  readonly entries: ReadonlySet<string>;
  /** Whether each entry that names code is a file of the package. */
  readonly isWhole: boolean;
}

interface Reexport {
  readonly name: string;
  readonly target: string;
  readonly module: string | undefined;
}

const gives = ({ files, symbols }: Given, file: string, own: readonly string[]): boolean =>
  files.has(file) || own.some((one) => symbols.has(one));

/** What another file may write to take a function. */
interface Ways {
  readonly names: readonly string[];
  /** The files it is the default export of, or may be. */
  readonly files: readonly string[];
  /** The npm packages that give it. */
  readonly packages: readonly string[];
}

/** Whether `modules` (FileNames) has one that a function may be taken from. */
const isTakenFrom = (modules: ReadonlySet<string>, { files, packages }: Ways): boolean =>
  packages.some((name) => modules.has(`npm:${name}`)) ||
  files.some((file) => {
    const path = modulePathOf(file);
    const parts = path.split('/');
    return (
      modules.has(`/${path}`) || parts.some((_part, i) => modules.has(parts.slice(i).join('/')))
    );
  });

const isNamedIn = (outside: FileNames, ways: Ways): boolean =>
  ways.names.some((name) => outside.names.has(name)) || isTakenFrom(outside.modules, ways);

/** The module name that a Python project's own name stands for. */
const moduleOf = (project: GraphNode | undefined): string =>
  String(project?.data?.['name']).toLowerCase().replaceAll(/[-.]+/g, '_');

/** Who may reach the exported functions of the workspace. Read once, when the first one asks. */
export class Exports {
  /** The SYMBOLs that an import of another file names, by that file. */
  private readonly importers = new Map<string, string[]>();
  private readonly reexports = new Map<string, Reexport[]>();
  /** The names that a SYMBOL is re-exported under. */
  private readonly aliases = new Map<string, string[]>();
  /** The files that re-export a SYMBOL as `default`. */
  private readonly defaults = new Map<string, string[]>();
  /** The files that some module loads when it runs. */
  private readonly loaded = new Set<string>();
  /** The files that a module of another package loads. */
  private readonly loadedByOthers = new Set<string>();
  /** What another file takes whole: `import * as m`, `import('./m')`, `require('./m')`. */
  private readonly taken: Given;
  /** The names that an import or a call writes and that nothing was linked to. */
  private readonly openNames = new Set<string>();
  /** The modules whole or default imports take that no file was found for, as FileNames.modules has them. */
  private readonly openModules = new Set<string>();
  private readonly importedPackages = new Set<string>();
  private readonly allNames = new Set<string>();
  private readonly packages = new Map<string, Package | undefined>();
  private readonly offers: readonly Offer[];
  private readonly manifests: ReturnType<typeof manifestsOf>;
  private readonly hasLostPackage: boolean;

  constructor(
    private readonly index: GraphIndex,
    private readonly files: ReadonlyMap<unknown, GraphNode>,
    private readonly outside: OutsideNames | undefined,
  ) {
    this.manifests = manifestsOf(index);
    this.hasLostPackage = index
      .ofType('MANIFEST')
      .some(({ id }) => index.out('REQUIRES', id).some(({ data }) => data?.['link'] === 'missing'));
    for (const { data } of index.ofType('MEMBER')) {
      for (const name of stringsOf(data?.['all_names'])) this.allNames.add(name);
    }
    this.taken = this.givenBy(this.readImports());
    for (const { id, data } of uniqueOfType(index, 'CALL')) {
      if (index.out('CALLS', id).length > 0) continue;
      this.openNames.add(String(data?.['callee_name']));
    }
    /** The JavaScript and TypeScript files of each package, by its root. */
    const scripts = new Map<string, string[]>();
    for (const node of uniqueOfType(index, 'MODULE')) {
      const file = String(fileOf(node));
      const owner = SCRIPT.test(file) ? this.ownerOf(file) : undefined;
      if (owner !== undefined) pushMap(scripts, owner.root, file);
    }
    this.offers = [...(this.manifests.get('npm')?.values() ?? [])].map((node) => {
      const owner = this.packageOf(node);
      return this.offerOf(owner, scripts.get(owner.root) ?? []);
    });
  }

  /** Reads every import, and gives the files that another one takes whole. */
  private readImports(): ReadonlySet<string> {
    const { index } = this;
    const taken = new Set<string>();
    /** The file whose MODULE defines a SYMBOL. */
    const moduleFiles = new Map(
      uniqueOfType(index, 'MODULE').flatMap((node) =>
        index.out('DEFINES', node.id).map(({ target }) => [target, String(fileOf(node))] as const),
      ),
    );
    const required = new Set(
      index
        .ofType('MANIFEST')
        .flatMap(({ id }) => index.out('REQUIRES', id).map(({ target }) => target)),
    );
    for (const { id, data } of uniqueOfType(index, 'IMPORT')) {
      const file = String(data?.['file']);
      const isReexport = data?.['is_reexport'] === true;
      const isType = data?.['is_type_only'] === true || data?.['type_specifiers_only'] === true;
      const loads = index.out('LOADS', id).flatMap(({ target }) => moduleFiles.get(target) ?? []);
      for (const to of isType ? [] : loads) {
        this.loaded.add(to);
        if (this.ownerOf(to)?.root !== this.ownerOf(file)?.root) this.loadedByOthers.add(to);
      }
      const packages = index.out('IMPORTS_PACKAGE', id).map(({ target }) => target);
      for (const target of packages) this.importedPackages.add(target);
      const isUndeclared =
        SCRIPT.test(file) && packages.length > 0 && !packages.some((one) => required.has(one));
      const targets = stringsOf(data?.['target_symbol']);
      const modules = stringsOf(data?.['target_module']);
      const statuses = stringsOf(data?.['resolution_status']);
      const bound = stringsOf(data?.['bound_names']);
      for (const [k, name] of stringsOf(data?.['bound_imports']).entries()) {
        const target = targets[k] ?? '';
        const module = modules[k] || loads.at(-1);
        const whole = moduleFiles.get(target);
        if (isReexport) {
          pushMap(this.reexports, file, { name, target, module });
          const as = bound[k] ?? name;
          if (as === 'default') pushMap(this.defaults, target, file);
          else pushMap(this.aliases, target, as);
        } else if (target !== '' && whole === undefined) pushMap(this.importers, target, file);
        const isOpen = target === '' && (statuses[k] !== 'external' || isUndeclared);
        if (isOpen) this.openNames.add(name);
        // `import x from './m'` with no link: which function of m that is, is not known.
        const isWhole = name === '' || name === '*' || whole !== undefined;
        const isOpenDefault = name === 'default' && target === '';
        // `export *` hands on what `reexports` follows; `export * as m` gives it under a name of its own.
        if ((isReexport && name !== '') || !(isWhole || isOpenDefault)) continue;
        if (isOpen && module === undefined) {
          for (const one of modulesOf(file, String(data?.['source_text']))) {
            this.openModules.add(one);
          }
        }
        for (const one of [module, whole]) if (one !== undefined && one !== file) taken.add(one);
      }
    }
    return taken;
  }

  private givenBy(modules: Iterable<string>): Given {
    const files = new Set(modules);
    const symbols = new Set<string>();
    // A Set's walk also visits what is added on the way.
    for (const file of files) {
      for (const { name, target, module } of this.reexports.get(file) ?? []) {
        if (name !== '*' && name !== '') symbols.add(target);
        else if (module !== undefined) files.add(module);
      }
    }
    return { files, symbols };
  }

  private packageOf(node: GraphNode): Package {
    const { root, name, private: isPrivate } = node.data ?? {};
    return {
      root: root === '.' ? '' : `${String(root)}/`,
      isPublished: typeof name === 'string' && isPrivate !== true,
      node,
    };
  }

  /** The package a file belongs to; undefined when no manifest says. */
  private ownerOf(file: string): Package | undefined {
    if (!this.packages.has(file)) this.packages.set(file, this.findOwner(file));
    return this.packages.get(file);
  }

  private findOwner(file: string): Package | undefined {
    const chain = chainOf(file, this.manifests);
    if (!PYTHON.test(file)) {
      // One with neither a name nor `private` only sets how Node reads its folder.
      const node = chain.find(
        ({ data }) =>
          data?.['status'] !== 'ready' ||
          typeof data['name'] === 'string' ||
          data['private'] === true,
      );
      return node?.data?.['status'] === 'ready' ? this.packageOf(node) : undefined;
    }
    const [nearest] = chain;
    const manifest = nearest === undefined ? undefined : this.packageOf(nearest);
    for (let end = file.lastIndexOf('/'); ; end = file.lastIndexOf('/', end - 1)) {
      const root = file.slice(0, end + 1);
      const hasSetup = ['setup.py', 'setup.cfg'].some((name) => this.files.has(`${root}${name}`));
      if (hasSetup) return { root, isPublished: true, node: undefined };
      // One with no [project] name may be built by a tool whose table is not read.
      if (manifest?.root === root) return manifest.isPublished ? manifest : undefined;
      if (end < 0) return undefined;
    }
  }

  /** The files `owner`'s entries name, a built one by the source it is built from, and what they give. */
  private offerOf(owner: Package, scripts: readonly string[]): Offer {
    const own = scripts.map((file) => ({ file, stem: stemOf(file.slice(owner.root.length)) }));
    const entries = new Set<string>();
    let isWhole = true;
    for (const entry of stringsOf(owner.node?.data?.['entries'])) {
      // Styles and data are no code.
      if (/\.(?!(?:[cm]?[jt]sx?|\*)$)[^./]+$/.test(entry.replace(/^\.+\//, ''))) continue;
      const pattern = sourcePattern(entry, own);
      const found = own.filter(({ stem }) => pattern?.test(stem));
      for (const { file } of found) entries.add(file);
      isWhole &&= found.length > 0;
    }
    if (!isWhole) {
      for (const { file, stem } of own) if (/^(?:src\/)?index$/.test(stem)) entries.add(file);
    }
    return { owner, entries, isWhole, ...this.givenBy(entries) };
  }

  /** The packages whose entries give the function. */
  private offering(file: string, symbols: readonly string[]): readonly Offer[] {
    return this.offers.filter((offer) => gives(offer, file, symbols));
  }

  /** Whether some module of the workspace imports the package of `offer`. */
  private isImported({ owner, entries }: Offer): boolean {
    const names = this.index.out('DECLARES_PACKAGE', owner.node?.id ?? '');
    return (
      names.some(({ target }) => this.importedPackages.has(target)) ||
      [...entries].some((file) => this.loadedByOthers.has(file))
    );
  }

  /** Whether an install of a published project puts a Python file where others can import it. */
  private isShipped(file: string, { root, node }: Package): boolean {
    const path = file.slice(root.length);
    const folders = path.split('/').slice(0, -1);
    const own = moduleOf(node);
    if (path.split('/').some((part) => /^_(?!_)/.test(part))) return false;
    if (folders[0] === 'src') return true;
    if (folders.length === 0) return stemOf(path) === own;
    if (folders.slice(0, 2).some((folder) => folder.toLowerCase() === own)) return true;
    const regular = folders.findIndex((_name, i) => {
      const folder = `${root}${folders.slice(0, i + 1).join('/')}`;
      return this.files.has(`${folder}/__init__.py`) || this.files.has(`${folder}/py.typed`);
    });
    // The top folder of a namespace package holds no file of its own, and the project is named after it.
    const [top = ''] = folders;
    const isNamespace = regular > 0 && own.split('_')[0] === top;
    return (regular === 0 || isNamespace) && !NOT_SHIPPED.test(top);
  }

  /** Whether a console script or another entry point of a pyproject.toml names the function. */
  private isScript(file: string, name: string): boolean {
    const module = stemOf(file)
      .replace(/\/__init__$/, '')
      .replaceAll('/', '.');
    return [...(this.manifests.get('pypi')?.values() ?? [])].some(({ data }) =>
      stringsOf(data?.['entries']).some((entry) => {
        const [path = '', attribute = ''] = entry.split(':');
        return attribute === name && (module === path || module.endsWith(`.${path}`));
      }),
    );
  }

  private isFrameworkFile(file: string, owner: Package): boolean {
    return this.index.out('REQUIRES', owner.node?.id ?? '').some(({ target }) => {
      const framework = String(this.index.node(target)?.data?.['name']);
      return FRAMEWORK_FILES.get(framework)?.test(file.slice(owner.root.length)) === true;
    });
  }

  /** Why the exported `method`, which nothing calls or uses, is no finding. */
  reasonToKeep(method: GraphNode): ExportKept | undefined {
    const file = String(fileOf(method));
    const name = displayName(method);
    const node = this.files.get(file);
    const isPython = node?.data?.['language'] === 'python';
    const symbols = this.index.out('DEFINES', method.id).map(({ target }) => target);
    const isOther = (importer: string): boolean => importer !== file;
    if (symbols.some((one) => this.importers.get(one)?.some(isOther))) return 'exported-imported';

    const owner = this.ownerOf(file);
    if (owner === undefined) return 'exported-no-manifest';
    // The package that was not read may be the one the file belongs to.
    if (owner.root === '' && !owner.isPublished && this.hasLostPackage) {
      return 'exported-no-manifest';
    }
    if (isPython) {
      if (this.isShipped(file, owner) || this.allNames.has(name)) return 'exported-package-api';
      if (this.isScript(file, name)) return 'exported-package-entry';
    } else {
      const offers = this.offering(file, symbols);
      if (offers.some((offer) => offer.owner.isPublished)) return 'exported-package-api';
      const own = this.offers.find((offer) => offer.owner.root === owner.root);
      if (owner.isPublished && own?.isWhole !== true) return 'exported-no-manifest';
      if (offers.some((offer) => !this.isImported(offer))) return 'exported-package-entry';
    }
    if (!this.loaded.has(file)) return 'exported-module-not-loaded';
    if (this.isFrameworkFile(file, owner)) return 'exported-framework-file';

    const { outside } = this;
    if (node?.data?.['status'] !== 'ready' || node.data['syntax_error'] !== undefined) {
      return 'exported-unread-file';
    }
    const ways: Ways = {
      names: [name, ...symbols.flatMap((one) => this.aliases.get(one) ?? [])],
      files: [file, ...symbols.flatMap((one) => this.defaults.get(one) ?? [])],
      packages: this.offering(file, symbols).map((offer) =>
        String(offer.owner.node?.data?.['name']),
      ),
    };
    if (outside?.isComplete !== true || isNamedIn(outside.unread, ways)) {
      return 'exported-unread-file';
    }
    if (isPython && isDecorated(method)) return 'exported-decorated';
    if (method.data?.['name_unread'] !== true) return 'exported-name-read';
    if (ways.names.some((one) => this.openNames.has(one))) return 'exported-name-read-elsewhere';
    if (gives(this.taken, file, symbols) || isTakenFrom(this.openModules, ways)) {
      return 'exported-module-taken';
    }
    return isNamedIn(outside.imported, ways) ? 'exported-test-only' : undefined;
  }

  /** The finding's message: why it is one, and what the graph cannot know. */
  messageFor(method: GraphNode): string {
    const symbols = this.index.out('DEFINES', method.id).map(({ target }) => target);
    const [offer] = this.offering(String(fileOf(method)), symbols);
    const { name, file } = offer?.owner.node?.data ?? {};
    const why =
      offer === undefined
        ? 'no package entry point re-exports it'
        : `the package that offers it, ${String(name ?? file)}, is private`;
    return `exported but unused in this workspace: nothing imports ${displayName(method)}, and ${why}`;
  }
}

/** The stems that `entry` may name: as written, else what follows its first folder, its second, and so on. */
function sourcePattern(
  entry: string,
  own: readonly { readonly stem: string }[],
): RegExp | undefined {
  const parts = (stemOf(entry).replace(/^\.?\/?$/, '') || 'index').split('/');
  return parts
    .map((_part, i) => {
      const tail = parts.slice(i).join('/');
      if (i > 0 && tail === '*') return /^(?:src\/.*|[^/]+)$/;
      const body = tail.split('*').map(escaped).join('.*');
      return new RegExp(`^${i === 0 ? '' : '(?:[^/]+/)?'}${body}(?:/index)?$`);
    })
    .find((pattern) => own.some(({ stem }) => pattern.test(stem)));
}
