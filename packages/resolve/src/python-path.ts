// REAL (U6c.1b): the headless Python resolver, ported from archive
// 21754b4:packages/cpg-generator/src/pythonPath.ts with C-RESOLVE's lifecycle (ResolveBatch, status(),
// cancellation) and no I/O: the archive's existsSync probe and pyproject.toml regex are gone (may_not:
// synchronous I/O, reading config except through injected seams), so a module is found only in the
// index, and extra source roots arrive as an option.
import { isWorkspacePath, makeSymbolFqn, MODULE_SCOPE, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupImportBinding,
  LookupPythonReach,
  ModuleQuestion,
  RefSite,
  Resolution,
  ResolutionTarget,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import { PythonReceiverRule } from './python-receivers';
import type { ModulesBeside } from './python-scripts';
import { PythonSelfRule, type PythonSelfHost } from './python-self';
import { ambiguous, oneTarget, unresolved } from './resolution';
import { answerOfUse, asCall } from './uses';

const MAX_REEXPORT_HOPS = 5;

/**
 * The name of the module that Python was started with. Which file that is, the source does not say: a script,
 * a tool of a library, or a package's `__main__.py` under `python -m` (loop 15 decision 736).
 */
export const STARTED_MODULE = '__main__';

/**
 * The public modules of CPython 3.12's standard library: `python3.12 -I -c "import sys;
 * print(' '.join(sorted(x for x in sys.stdlib_module_names if not x.startswith('_'))))"` (212 names).
 */
export const STDLIB_MODULE_NAMES: ReadonlySet<string> = new Set(
  [
    'abc aifc antigravity argparse array ast asyncio atexit audioop base64 bdb binascii bisect',
    'builtins bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections',
    'colorsys compileall concurrent configparser contextlib contextvars copy copyreg crypt csv',
    'ctypes curses dataclasses datetime dbm decimal difflib dis doctest email encodings ensurepip',
    'enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc',
    'genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib',
    'imaplib imghdr importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale',
    'logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt',
    'multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os',
    'ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix',
    'posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue',
    'quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors',
    'shelve shlex shutil signal site smtplib sndhdr socket socketserver spwd sqlite3 sre_compile',
    'sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable',
    'sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time',
    'timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types',
    'typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg',
    'winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo',
  ]
    .join(' ')
    .split(' '),
);

/** The fqn of a file's MODULE SYMBOL (controller decision 303). */
function moduleSymbolFqn(file: WorkspacePath): string {
  return makeSymbolFqn({ form: 'local', path: file, descriptors: [] });
}

/** Whether a target is a file's own MODULE SYMBOL (decision 303). */
export function isModuleTarget(target: Resolution['target']): boolean {
  return (
    target !== undefined &&
    target.filePath !== undefined &&
    target.fqn === moduleSymbolFqn(target.filePath)
  );
}

export function dirOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash === -1 ? '' : filePath.slice(0, slash);
}

function baseOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash === -1 ? filePath : filePath.slice(slash + 1);
}

function joinPath(dir: string, ...parts: readonly string[]): string {
  const prefix = dir === '' || dir === '.' ? '' : `${dir}/`;
  return `${prefix}${parts.join('/')}`;
}

function ascend(dir: string, levels: number): string | undefined {
  const segments = dir === '' ? [] : dir.split('/');
  if (levels > segments.length) return undefined;
  return segments.slice(0, segments.length - levels).join('/');
}

function isPackageInit(filePath: WorkspacePath): boolean {
  const base = baseOf(filePath);
  return base === '__init__.py' || base === '__init__.pyi';
}

/** The package file of directory `dir`: `dir/__init__.py`, else `dir/__init__.pyi`, if indexed. */
function packageInit(dir: string, definitions: IndexedFiles): WorkspacePath | undefined {
  return firstIndexed([joinPath(dir, '__init__.py'), joinPath(dir, '__init__.pyi')], definitions);
}

/** An unresolved answer at hop 0 names the module its own binding found (decisions 148, 155). */
function atHop0(hops: number, answer: Resolution, module: WorkspacePath): Resolution {
  if (hops === 0 && answer.status === 'unresolved') return { ...answer, module };
  return answer;
}

function nameVisible(file: WorkspacePath, name: string, definitions: DefinitionLookup): boolean {
  const listed = definitions.dunderAll(file);
  if (listed === null) return true;
  if (listed === undefined) return !name.startsWith('_');
  return listed.includes(name);
}

const rootNameOf = (rootPath: string): string | undefined =>
  rootPath.split(/[/\\]/).findLast((segment) => segment !== '');

function firstIndexed(
  candidates: readonly string[],
  definitions: IndexedFiles,
): WorkspacePath | undefined {
  for (const candidate of candidates) {
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) return candidate;
  }
  return undefined;
}

export function findUnder(
  dir: string,
  module: string,
  definitions: IndexedFiles,
): WorkspacePath | undefined {
  const segments = module.split('.');
  if (segments.some((s) => s === '')) return undefined;
  const base = joinPath(dir, ...segments);
  return firstIndexed(
    [`${base}/__init__.py`, `${base}.py`, `${base}/__init__.pyi`, `${base}.pyi`],
    definitions,
  );
}

/** The one question FIND asks: which files there are. */
type IndexedFiles = Pick<DefinitionLookup, 'isIndexed'>;

/** A module file and the directory it was found under, with the module's parts under that directory. */
interface FoundModule {
  readonly file: WorkspacePath;
  readonly dir: string;
  readonly parts: readonly string[];
}

/** The module `parts` whose file is `file`: found under the folder that many names above it. */
function besideAt(file: WorkspacePath, parts: readonly string[]): FoundModule {
  const segments = file.split('/');
  const own = parts.length + (isPackageInit(file) ? 1 : 0);
  return { file, dir: segments.slice(0, segments.length - own).join('/'), parts };
}

export interface PythonPathOptions {
  /**
   * Extra roots for absolute imports, searched after the built-in ones. The composition root reads
   * them from configuration (the archive's pyproject.toml `extraPaths`/`package-dir`/`packages`/
   * `include`); this resolver reads nothing.
   */
  readonly sourceRoots?: readonly WorkspacePath[];
  /**
   * The PROJECTS (BMO-258, controller decisions 488 and 489): each top-level import name that a Python
   * project of the workspace ships, with the source roots that hold it: the name's one regular
   * package, or every portion of its namespace package. Searched last (FIND), for that name alone. The
   * engine reads them from each project's packaging configuration; this resolver reads nothing.
   */
  readonly projectPackages?: ReadonlyMap<string, readonly WorkspacePath[]>;
  /** BESIDE A SCRIPT (loop 15 item 3): what `modulesBesideScripts` gives for the workspace's files. */
  readonly besideScripts?: ModulesBeside;
}

/** The import of the site `r`, as a reader of the name it binds needs it. */
const bindingOf = (r: RefSite): LookupImportBinding | undefined =>
  r.importBinding && { ...r.importBinding, ...(r.aliased === true ? { aliased: true } : {}) };

/** The `import` site at `site`'s place that binds what `binding` says. */
const importSite = (site: Omit<RefSite, 'nameParts'>, binding: LookupImportBinding): RefSite => {
  const { aliased, ...importBinding } = binding;
  const nameParts = [importBinding.imported ?? importBinding.local];
  return { ...site, nameParts, importBinding, ...(aliased === true ? { aliased } : {}) };
};

/**
 * Resolves Python import, call and base sites through the DefinitionLookup alone: no type checker,
 * no subprocess, no file read. A wrong cross-file edge is worse than a missing one, so it attempts
 * no inference: a dotted call or base is `receiver-unknown`, never a guess by its last segment.
 *
 * id `python-path`, precision `syntactic`; capabilities: extensions `['.py']`, kinds `['call',
 * 'import', 'base']`, host `headless`, maxConcurrentFiles `Infinity`.
 *
 * Paths are WorkspacePaths. The directory of `a/b.py` is `a`; of `b.py`, the root (written `''`
 * here, so `''` joined with `x.py` is `x.py`). The module `a.b` UNDER a directory D is the first of
 * `D/a/b/__init__.py`, `D/a/b.py`, `D/a/b/__init__.pyi`, `D/a/b.pyi` that `definitions.isIndexed`
 * (a package beats a module file, as CPython's FileFinder; `.py` beats `.pyi`). A directory D is a
 * PACKAGE when `D/__init__.py` or `D/__init__.pyi` is indexed. A module is FOUND as that file:
 * - absolute (`relativeDepth` 0): the module under each root in order, the first found: the root
 *   `''`, `src`, `options.sourceRoots` in order, then the importing file's directory when it is
 *   not a package (controller decision 163a: Python 3 never searches a package's own directory
 *   for an absolute import; a plain directory, as a run script's, is searched last). The importing
 *   file's OWN PACKAGE, when the module's first segment names it, is searched before the roots, or,
 *   when its directory is itself one of the roots, after them (BMO-256, controller decision 482).
 *   When the file's directory is a PACKAGE, TOP is the outermost directory reached from it by going
 *   up while the parent directory (the root included) is a PACKAGE; its name is its last path
 *   segment, or, when TOP is the root, the last non-empty segment of `ResolverWorkspace.rootPath`
 *   (segments end at `/` or `\\`; with none, no name). TOP is the own package unless a directory
 *   between the file and TOP (the file's included, TOP not) has TOP's name too (`app/app/`: either may
 *   be the one imported), or the name is a public module of CPython 3.12's standard library
 *   (`sys.stdlib_module_names` without a leading `_`: in `google/cloud/logging`, with no `__init__`
 *   above it, `import logging` is the library's). A module of one segment is TOP's own `__init__.py`,
 *   else `__init__.pyi`; a longer one is the rest of the module UNDER TOP. CPython: the package is in
 *   `sys.modules` while the file's module runs, so its `__path__` is read and no search root is; and a
 *   package's import name is its directory's name, so for a workspace root that is itself a package
 *   the graph follows the name of the root's directory. Known limit: a package inside a PEP 420
 *   namespace directory (no `__init__`) is read as a top-level one;
 * - relative (`relativeDepth` n >= 1): the base is the importing file's directory with n - 1 trailing
 *   segments removed; when fewer than n - 1 remain (above the root), nothing is found. An empty
 *   module (`from . import x`) is the base's own package: `base/__init__.py`, else
 *   `base/__init__.pyi`. Otherwise the module under the base (never the absolute roots).
 *
 * IN THE PROJECTS (BMO-258, controller decisions 488 and 489): an absolute module that none of the above
 * finds, whose first segment S has an entry in `options.projectPackages`, is searched as CPython's
 * PathFinder searches it with that entry's roots after the directories above. It is so for every import,
 * re-export hop, wildcard hop, dotted call, `self` question and `loads` question. Never when S names the
 * file's own package (the package is in `sys.modules`, so no search path is read), nor when S is a public
 * module of CPython 3.12's standard library. One segment at a time, over two lists of directories: BEFORE,
 * the directories searched above (`''`, `src`, sourceRoots, the importing file's when it is no package),
 * and WITHIN, the entry's roots:
 * - the segment is found UNDER a directory of BEFORE: nothing is found (CPython takes that module or
 *   package first, and the search above says it does not hold the rest);
 * - else it is found UNDER two directories of WITHIN: nothing is found (decision 488 (c): no pick);
 * - else it is found UNDER one, as file M: the last segment is M; before the last, when M is a
 *   package's `__init__`, the next segment is searched in M's directory alone, and when M is a plain
 *   module nothing is found;
 * - else it is a namespace package or nothing (PEP 420): the next segment is searched in the directory
 *   of that name in every directory of both lists; after the last segment, nothing is found.
 *
 * BESIDE A SCRIPT (loop 15 item 3): an absolute module that none of the above finds is what
 * `options.besideScripts` gives for the importing file, when it gives something: python-scripts.ts.
 *
 * IN A FOLDER RUN BY NAME (loop 15 item 3): last, an absolute module of two parts or more, H.x, whose
 * first part H is the name of a folder the importing file lies in, at any height. That folder is what H
 * names when it holds a `__main__` module (`python -m H` runs it, from the folder above) and holds the
 * module x. Never when H is a public module of the standard library or one the searches above find, nor
 * when two such folders hold H.x. H alone is not searched for: `from H import N` in a folder named as a
 * library it wraps means the library. `from H import x` with x a module of the folder is `H.x`.
 * THE STARTED MODULE (loop 15 decision 736): an absolute module whose first part is `__main__` is never
 * found, by any search above. `P.__main__`, and a relative import of `__main__`, name a file as any module.
 *
 * An absolute `from P import N` (N not `*`) whose P is not found at all is answered by module `P.N` when
 * that is found IN THE PROJECTS: P, or a package in it, is a namespace package.
 *
 * An `import` site, by its `importBinding` (with re-exports, controller decisions 130, 134, 135,
 * 136):
 * - none: unresolved `no-definition`;
 * - otherwise, answer binding B read from file F with hop count h (0 for the site's own binding):
 *   - `imported` `*`: unresolved `wildcard`;
 *   - module not found from F: when `B.module` is empty, `B.relativeDepth` >= 1 and the module
 *     `imported` under B's base is found as file S (a PEP 420 namespace package's submodule, its
 *     base holding no `__init__`; decision 163b): unresolved `module-binding`; else, when the module
 *     `B.module`.`imported` is found IN THE PROJECTS as file S (BMO-258): `resolved`, S's own MODULE
 *     SYMBOL, confidence 0.6, as a submodule is answered; else unresolved `module-not-found`;
 *   - found as file M: no `imported` (a whole-module import, `import a.b`): unresolved
 *     `module-binding` (modules are not answered as symbols); else NAME N = `imported` IN M at h:
 *
 * Name N in module file M at hop count h:
 * - `symbolNamed(M, N)` is an fqn: `resolved`, target `{ fqn, filePath: M }`, confidence 0.6;
 * - else take the last element B' of `definitions.importBindings(M)` such that either:
 *   - B' is not a wildcard (`B'.imported !== '*'`), `B'.local === N`, and B' is not M's own
 *     unaliased submodule import (`B'.module === ''` and `B'.imported === B'.local` and
 *     `findModule(M, '', B'.relativeDepth) === M`): that one is passed over, so an earlier binding
 *     of N in M decides (decision 135); an aliased `from . import core as c` is a candidate; or
 *   - B' is a wildcard (`B'.imported === '*'`), W = `findModule(M, B'.module, B'.relativeDepth)` is
 *     found, W BINDS N, and N is VISIBLE in W (M's own `dunderAll` is never read; a wildcard whose
 *     module is not found, binds no N, or hides it is not a candidate).
 *   Then:
 *   - B' not a wildcard: unresolved `reexport-depth` when `h === 5`, else the answer of B' read
 *     from M with `h + 1` (for the original ref);
 *   - B' a wildcard: unresolved `name-not-exported` when `dunderAll(W)` is `null`; else unresolved
 *     `reexport-depth` when `h === 5`; else name N in W at `h + 1`;
 * - else (no such B') when M is a package's `__init__.py`/`__init__.pyi` and the module N under
 *   M's directory is found: unresolved `module-binding` (a submodule);
 * - else unresolved `name-not-exported`.
 *
 * N is VISIBLE in W when, with A = `definitions.dunderAll(W)`: A is `null`, or A is an array that
 * includes N, or A is `undefined` and N does not start with `_`. W BINDS N (decision 136: a
 * wildcard copies the names W binds by import too) when `symbolNamed(W, N)` is an fqn, or some
 * non-wildcard element of `importBindings(W)` has `local === N`, or some wildcard element's module
 * W2 (`findModule(W, ...)`) is found, N is visible in W2, and W2 binds N; no file is asked twice
 * in one such question, so a wildcard cycle binds nothing more.
 *
 * `module` (controller decisions 148, 155): an `unresolved` answer whose own binding (h = 0) found
 * its module M carries `module`: the submodule file found under M's directory when the answer is
 * the submodule `module-binding` at h = 0, else M (a whole-module import, `name-not-exported`,
 * `reexport-depth`, and every answer reached through a re-export or a wildcard, whatever its
 * reason). An answer whose own binding found no module carries the namespace submodule S when it
 * is that `module-binding` at h = 0 (decision 163b), else none. A `wildcard` answer, a
 * `module-not-found` at h = 0, a `resolved` answer and a site with no `importBinding` carry none.
 *
 * Import fallbacks (controller decisions 163c, 166: a name bound by an import in a `try:` body and
 * again in its `except ImportError:` handler answers the try body's binding): the DefinitionLookup
 * passes over a fallback definer and a fallback re-export binding (lookup.ts), so `symbolNamed` and
 * `importBindings` above already answer the try body's import at every hop; a fallback site's own
 * import answer is as for any site; and per scope, below.
 *
 * Per-scope import bindings (controller decisions 129, 133): each `import` site binds
 * `importBinding.local` (a wildcard binds nothing) in its own `ref.scope` (`$root`, a METHOD's id,
 * or a TYPE_DECL's id — a TYPE_DECL scope is handled by rule 1 like a METHOD's); the last such site
 * in ref order of a scope decides that scope's binding, storing the import answer's `target`
 * (`undefined` when unresolved: it unbinds), except that a site with `importFallback: true` binds
 * nothing when its scope already binds its local (decision 166: it does not shadow the try body's
 * binding).
 *
 * `self.m()` and `cls.m()` (BMO-244 part 2b, decisions 432 and 437): each `resolve()` call makes one
 * PythonSelfRule (python-self.ts) whose host answers `baseAnswer` and `moduleFound` by the rules of
 * this class (FIND, and the `call`/`base` rules below over the batch the host describes); a `call`
 * site the rule finds in scope gets the rule's answer, before every rule below (computedReceiver
 * included); every other site is answered as below, unchanged.
 *
 * `x.m()` (BMO-265, decision 506): a `call` site that rule left and that has a `pythonReceiver` gets
 * PythonReceiverRule's answer (python-receivers.ts) when it gives one, before every rule below; its host
 * answers a name as `baseAnswer` does, and through the `binding` of a function's import when given. A
 * `call` site H.P1...Pk.N without one, whose H an import binds, is answered by the same rule once the
 * dotted rule found that H.P1...Pk is no module: it asks what that name holds, a class or a variable of
 * another file (BMO-271, controller decision 526). H bound by several imports holds what any of them
 * gives, whatever their order.
 *
 * A `call` or `base` site (decisions 126, 132: a `base` uses the same rule with its own `scope`):
 * - `computedReceiver` (an attribute of an expression, decision 147a): unresolved
 *   `receiver-unknown`, before any rule below;
 * - no `nameParts`: unresolved `no-definition`; more than one: unresolved `receiver-unknown`;
 * - `boundLocally` (bound in an enclosing function scope, decision 147b), before rule 1 (the extractor
 *   sets it when the binding the site reads is not an import of the site's own scope or the module: an
 *   enclosing function's import is a closure local, decision 350):
 *   - a `call` site with `localFunction` L (BMO-257, controller decision 491: the one def that binds the
 *     name in the scope that decides it), when `definitions.hasSymbol(L)` and every element of its
 *     `localFunctionDecorators` (none when absent) CALLS THROUGH: `resolved`, target `{ fqn: L,
 *     filePath }`, confidence 0.9 (rule 2's). With no decorator it reads nothing but `hasSymbol(L)`;
 *   - otherwise unresolved `no-definition`.
 *   A decorator d CALLS THROUGH when PythonSelfRule's ALLOWED holds for d in this file (allowlists A
 *   and B and `lru_cache(..)`, python-self.ts, through this file's module-level imports and FIND) and d
 *   names neither the builtin `classmethod` nor `abc.abstractclassmethod`: those two give an object that
 *   cannot be called by its bare name (TypeError);
 * - `ref.builtin === 'certain'` (the extractor's word that CPython's lookup of N reaches the
 *   builtins, controller decisions 347e and 347f), before rules 1 to 3: the BUILTIN answer;
 * - the one name N in scope S:
 *   1. when `S !== '$root'` and S's bindings have N: its target -> `resolved`, that target,
 *      confidence 0.8; no target -> unresolved `no-definition`;
 *   2. else `symbolNamed(filePath, N)` is an fqn: `resolved`, target `{ fqn, filePath }`,
 *      confidence 0.9;
 *   3. else when `'$root'`'s bindings have N: as (1) (an import-bound name is never a builtin), or
 *      for a `call` site left unresolved whose root binding is not resolved,
 *      `fallbackNamed(filePath, N)`: `ambiguous`, confidence 0.5;
 *   4. else when `ref.builtin === 'wildcard'`: the BUILTIN answer only when the batch has at least one
 *      `import` site of scope `$root` whose `importBinding.imported` is `*` (fallbacks included), and
 *      for EACH of them its module is found as a file W, `definitions.exactDunderAll(W)` is a list,
 *      and that list does not include N; otherwise unresolved `wildcard`;
 *   5. else (no `ref.builtin`) unresolved `no-definition`: never builtin.
 *
 * The BUILTIN answer: when `definitions.hasSymbol(F)`, F = `makeSymbolFqn({ form: 'external', scheme:
 * 'site', package: 'python-stdlib', descriptors: [{ kind, name: N }] })`, with `kind` `'type'` (`N#`)
 * for a `base` site and `'method'` (`N().`) for a `call` site (the SYMBOL the extractor's builtin
 * table mints for that site, I11, decision 132; a base never asks for the call form, a call never for
 * the type form): `external`, reason `builtin`, target `{ fqn: F }`, confidence 1; else unresolved
 * `no-definition`.
 *
 * A `receiver` or `receiver-type` site: unresolved `receiver-unknown` (it looked and declined).
 *
 * `resolve(filePath, refs, ctx)`: before `open`, or after `close`, rejects `workspace-not-open`
 * (INV-6). An already-cancelled `ctx.token`: every site unresolved `cancelled` (INV-20). A `filePath`
 * not ending `.py`: every site unresolved `no-resolver` (it never looked, INV-14; controller decision
 * 205: so a later link's answer for another language stands). Otherwise one answer per ref, in ref
 * order (INV-1). Every unresolved answer is `unresolved(ref, 'python-path', reason)`. Diagnostics:
 * resolverId `python-path`, the file, siteCount refs.length, backend `ready`, not degraded, 0 ms, 0
 * timed-out sites. `status()`: `ready` while open, else `stopped`; 0 restarts, no lastError.
 * `fileChanged` does nothing: nothing is cached between calls.
 */
export class PythonPathResolver implements Resolver {
  readonly id = 'python-path';
  readonly precision = 'syntactic';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.py'],
    kinds: ['call', 'import', 'base', 'reference', 'type'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  private readonly sourceRoots: readonly WorkspacePath[];
  private readonly projectPackages: ReadonlyMap<string, readonly WorkspacePath[]>;
  private readonly besideScripts: ModulesBeside;
  private definitions: DefinitionLookup | undefined;
  private rootName: string | undefined;

  constructor(options: PythonPathOptions = {}) {
    this.sourceRoots = [...(options.sourceRoots ?? [])];
    this.projectPackages = options.projectPackages ?? new Map();
    this.besideScripts = options.besideScripts ?? new Map();
  }

  /** FIND alone, over a set of files: the file a module named in `filePath` is, for the workspace at `rootPath`. */
  static finder(
    options: PythonPathOptions,
    rootPath: string,
    isIndexed: (filePath: WorkspacePath) => boolean,
  ): (filePath: WorkspacePath, module: string, relativeDepth: number) => WorkspacePath | undefined {
    const resolver = new PythonPathResolver(options);
    resolver.rootName = rootNameOf(rootPath);
    return (filePath, module, relativeDepth) =>
      resolver.findModule(filePath, module, relativeDepth, { isIndexed });
  }

  async open(workspace: ResolverWorkspace): Promise<void> {
    this.definitions = workspace.definitions;
    this.rootName = rootNameOf(workspace.rootPath);
  }

  async fileChanged(_filePath: WorkspacePath, _text: string | null): Promise<void> {}

  async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const diagnostics = {
      resolverId: this.id,
      filePath,
      siteCount: refs.length,
      backend: 'ready' as const,
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    if (ctx?.token?.isCancellationRequested) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'cancelled')),
        diagnostics,
      };
    }
    if (!filePath.endsWith('.py')) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'no-resolver')),
        diagnostics,
      };
    }

    const baseMemo = new Map<string, Resolution>();
    const host: PythonSelfHost = {
      baseAnswer: (g, parts, reaches) => {
        const key = JSON.stringify([g, parts, reaches]);
        let answer = baseMemo.get(key);
        if (answer === undefined) {
          answer = this.answerBase(g, parts, definitions, undefined, reaches);
          baseMemo.set(key, answer);
        }
        return answer;
      },
      moduleFound: (g, module) => this.findModule(g, module, 0, definitions) !== undefined,
    };
    const self = new PythonSelfRule(definitions, host);
    const typed = new PythonReceiverRule(
      definitions,
      {
        nameAnswer: (g, parts, binding) =>
          binding === undefined
            ? host.baseAnswer(g, parts)
            : this.answerBase(g, parts, definitions, binding),
      },
      self,
    );
    const resolutions = this.answerBatch(filePath, refs.map(asCall), definitions, self, typed).map(
      (answer, i): Resolution => {
        const ref = refs[i];
        if (ref === undefined) return answer;
        // Only a call mints its builtin's SYMBOL, so a use of a builtin nobody calls finds none.
        const isUnminted = ref.builtin !== undefined && answer.reason === 'no-definition';
        return (ref.kind === 'reference' || ref.kind === 'type') && isUnminted
          ? {
              refId: ref.id,
              status: 'external',
              resolvedBy: this.id,
              confidence: 1,
              reason: 'builtin',
            }
          : answerOfUse(ref, answer, definitions);
      },
    );

    return { resolutions, diagnostics };
  }

  /** One answer per ref of a batch, in order: the synchronous body of `resolve`. */
  private answerBatch(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    definitions: DefinitionLookup,
    rule?: PythonSelfRule,
    typed?: PythonReceiverRule,
  ): Resolution[] {
    const importAnswers = new Map<number, Resolution>();
    const bindingsByScope = new Map<string, Map<string, Resolution['target']>>();
    const rootStatus = new Map<string, string>();
    refs.forEach((ref, i) => {
      if (ref.kind !== 'import') return;
      const answer = this.resolveImport(filePath, ref, definitions);
      importAnswers.set(i, answer);
      const binding = ref.importBinding;
      if (binding !== undefined && binding.imported !== '*') {
        const bound = isModuleTarget(answer.target) ? undefined : answer.target;
        let scopeBindings = bindingsByScope.get(ref.scope);
        if (scopeBindings === undefined) {
          scopeBindings = new Map();
          bindingsByScope.set(ref.scope, scopeBindings);
        }
        // A fallback site binds nothing when its scope already binds its local (decision 166).
        if (ref.importFallback !== true || !scopeBindings.has(binding.local)) {
          scopeBindings.set(binding.local, bound);
          if (ref.scope === MODULE_SCOPE) rootStatus.set(binding.local, answer.status);
        }
      }
    });

    return refs.map((ref, i): Resolution => {
      const answered = importAnswers.get(i);
      if (answered !== undefined) return answered;
      if (ref.kind === 'call') {
        const own = rule?.answer(filePath, ref);
        if (own !== undefined) return own;
        if (ref.pythonReceiver !== undefined) {
          const answer = typed?.answer(ref, filePath, ref.pythonReceiver);
          if (answer !== undefined) return answer;
        }
      }
      if (
        (ref.kind === 'call' || ref.kind === 'base') &&
        ref.nameParts.length > 1 &&
        ref.computedReceiver !== true
      ) {
        return this.resolveDotted(filePath, ref, refs, definitions, typed);
      }
      if (ref.kind === 'call' || ref.kind === 'base') {
        return this.resolveCall(
          filePath,
          ref,
          refs,
          definitions,
          bindingsByScope,
          (n) => rootStatus.get(n) === 'resolved',
          rule,
        );
      }
      return unresolved(ref, this.id, 'receiver-unknown');
    });
  }

  /**
   * The answer to a `base` site of scope `$root` named `parts` in `filePath`, in the batch PythonSelfHost
   * describes (without the self rule); with `local`, `parts` is written in a function that binds it; with
   * `reaches`, where its first name can reach those alone.
   */
  private answerBase(
    filePath: WorkspacePath,
    parts: readonly string[],
    definitions: DefinitionLookup,
    local?: LookupImportBinding,
    reaches?: readonly LookupPythonReach[],
  ): Resolution {
    // Only a name of three parts or more reads an import of another name (the dotted rule's reach set).
    const bindings = definitions
      .importBindings(filePath)
      .filter((b) => parts.length > 2 || b.local === parts[0] || b.imported === '*');
    const site = (id: string, kind: RefSite['kind']) => ({
      id: `$self#${id}`,
      nodeId: '$self',
      filePath,
      kind,
      scope: MODULE_SCOPE,
      position: { row: 0, column: 0 },
    });
    const [only] = parts;
    const unbound =
      parts.length === 1 &&
      only !== undefined &&
      definitions.symbolNamed(filePath, only) === undefined &&
      bindings.every((b) => b.imported === '*' || b.local !== only);
    const builtin = bindings.some((b) => b.imported === '*')
      ? ('wildcard' as const)
      : ('certain' as const);
    const imports = bindings.map((b, i) => importSite(site(`i${i}`, 'import'), b));
    if (local !== undefined) {
      imports.push(importSite({ ...site('local', 'import'), scope: '$local' }, local));
    }
    const base: RefSite = {
      ...site('base', 'base'),
      ...(local !== undefined ? { scope: '$local' } : {}),
      nameParts: parts,
      ...(unbound && local === undefined ? { builtin } : {}),
      ...(reaches !== undefined ? { reaches } : {}),
    };
    return (
      this.answerBatch(filePath, [...imports, base], definitions)[imports.length] ??
      unresolved(base, this.id, 'no-definition')
    );
  }

  /**
   * The module files each question's import loads (BMO-204, controller decisions 354, 354a; C-RESOLVE
   * Resolver.loads): every module whose code the statement needs to have run, read through the
   * DefinitionLookup alone. Before `open` or after `close`: rejects `workspace-not-open`. A `filePath`
   * not ending `.py`: every question maps to `[]`. Otherwise each question Q (module `Q.module`, depth
   * `Q.relativeDepth`, from file F = `filePath`) maps to the list below, in this order, without repeats:
   * 1. M = `findModule(F, Q.module, Q.relativeDepth)` (the search `resolve` uses: decisions 163a,
   *    163b). When M is not found: `[]`, except decision 163b's PEP 420 sibling (`Q.module` empty,
   *    depth >= 1, `Q.imported` a name N, and N found under the base, which holds no `__init__`): then
   *    the sibling's file alone (step 4 still applies to it).
   *    And except an absolute from-import of a name N whose module P is not found while `P.N` is, IN THE
   *    PROJECTS (BMO-258): then as `import P.N`.
   * 2. The packages on the dotted path, outermost first: for each proper prefix P of `Q.module`'s
   *    dotted parts, the package file (`__init__.py`, else `__init__.pyi`, indexed) of the directory P
   *    names under the directory M was found from (absolute: the search root where M was found, or,
   *    for M found in F's OWN PACKAGE, TOP's parent, the first part naming TOP whatever its directory
   *    is called there; relative: the base, depth - 1 directories above F's). A prefix with no
   *    indexed package file (a PEP 420 namespace portion) names nothing. Then M itself. (For
   *    `Q.module` empty, M is the base's package file and there is no prefix.)
   * 3. The submodules a from-import loads, when M is a package's `__init__.py`/`__init__.pyi`: for
   *    `Q.imported` a name N (not `*`), the module N under M's directory (`findUnder`: package beats
   *    module, `.py` beats `.pyi`) when M binds no N; for `Q.imported` `*`, each name N of
   *    `definitions.exactDunderAll(M)` (a literal list; none when it is not one), in list order, by the
   *    same rule. M BINDS N, by decision 303 Q1 as resolve's hop-0 scan reads it, when
   *    `symbolNamed(M, N)` is an fqn, or some non-wildcard element of `importBindings(M)` has `local`
   *    N and is not M's own unaliased submodule import (decision 135), or some wildcard element's module
   *    W is found from M, N is visible in W and W binds N (the rule `resolve` uses, decision 136).
   * 4. Left out: F itself, and every package file whose directory contains F (F's directory or one of
   *    its ancestors): the packages that contain the importer are necessarily already initialised. A
   *    sibling package (a directory beside F's, or beside an ancestor of it) is not left out.
   * `ctx` is not read. Nothing is cached between calls.
   */
  async loads(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    _ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const answers = new Map<string, readonly WorkspacePath[]>();
    for (const q of questions) {
      answers.set(q.id, filePath.endsWith('.py') ? this.loadsOf(filePath, q, definitions) : []);
    }
    return answers;
  }

  status(): ResolverStatus {
    return {
      resolverId: this.id,
      state: this.definitions !== undefined ? 'ready' : 'stopped',
      restarts: 0,
    };
  }

  async close(): Promise<void> {
    this.definitions = undefined;
  }

  private resolveImport(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    const binding = ref.importBinding;
    if (binding === undefined) return unresolved(ref, this.id, 'no-definition');
    return this.resolveBinding(filePath, ref, binding, definitions, 0);
  }

  private isOwnSubmoduleImport(
    moduleFile: WorkspacePath,
    binding: ImportBindingRef,
    definitions: DefinitionLookup,
  ): boolean {
    return (
      binding.module === '' &&
      binding.imported === binding.local &&
      this.findModule(moduleFile, '', binding.relativeDepth, definitions) === moduleFile
    );
  }

  private resolveBinding(
    fromFile: WorkspacePath,
    ref: RefSite,
    binding: LookupImportBinding,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    if (binding.imported === '*') return unresolved(ref, this.id, 'wildcard');
    if (hops > 0 && binding.imported === undefined && binding.aliased !== true) {
      const [first] = binding.module.split('.');
      if (first !== undefined && binding.module.includes('.')) {
        const head = this.findModule(fromFile, first, binding.relativeDepth, definitions);
        if (head === undefined) return unresolved(ref, this.id, 'module-not-found');
        return this.moduleAnswer(ref, head);
      }
    }
    const moduleFile = this.findModule(
      fromFile,
      binding.module,
      binding.relativeDepth,
      definitions,
    );
    if (moduleFile === undefined) {
      return this.namespaceSubmodule(fromFile, ref, binding, definitions);
    }
    if (binding.imported === undefined) {
      return this.moduleAnswer(ref, moduleFile);
    }
    return this.resolveName(moduleFile, binding.imported, ref, definitions, hops);
  }

  private moduleAnswer(ref: RefSite, file: WorkspacePath): Resolution {
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn: moduleSymbolFqn(file), filePath: file },
      resolvedBy: this.id,
      confidence: 0.6,
    };
  }

  /** PEP 420: `from . import N` whose base holds no `__init__` is the sibling module (decision 163b). */
  private namespaceSubmodule(
    fromFile: WorkspacePath,
    ref: RefSite,
    binding: ImportBindingRef,
    definitions: DefinitionLookup,
  ): Resolution {
    const imported = binding.imported;
    if (binding.module === '' && binding.relativeDepth >= 1 && imported !== undefined) {
      const base = ascend(dirOf(fromFile), binding.relativeDepth - 1);
      if (base !== undefined) {
        const sibling = findUnder(base, imported, definitions);
        if (sibling !== undefined) {
          return this.moduleAnswer(ref, sibling);
        }
      }
    }
    if (binding.relativeDepth === 0 && imported !== undefined) {
      const parts = [...binding.module.split('.'), imported];
      const found = this.inNamespace(fromFile, parts, definitions);
      if (found !== undefined) return this.moduleAnswer(ref, found.file);
    }
    return unresolved(ref, this.id, 'module-not-found');
  }

  /** Name N in module file M at hop h (decisions 130, 134, 135, 136). */
  private resolveName(
    moduleFile: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const defined = definitions.symbolNamed(moduleFile, name);
    if (defined !== undefined) {
      return {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: defined, filePath: moduleFile },
        resolvedBy: this.id,
        confidence: 0.6,
      };
    }
    const bindings = definitions.importBindings(moduleFile);
    for (let i = bindings.length - 1; i >= 0; i -= 1) {
      const candidate = bindings[i];
      if (candidate === undefined) continue;
      if (candidate.imported !== '*') {
        if (candidate.local !== name) continue;
        // Decision 135: passed over, so an earlier binding of N decides; none: the submodule rule.
        if (this.isOwnSubmoduleImport(moduleFile, candidate, definitions)) continue;
        if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
        return atHop0(
          hops,
          this.resolveBinding(moduleFile, ref, candidate, definitions, hops + 1),
          moduleFile,
        );
      }
      const wildcardFile = this.findModule(
        moduleFile,
        candidate.module,
        candidate.relativeDepth,
        definitions,
      );
      if (wildcardFile === undefined || !nameVisible(wildcardFile, name, definitions)) continue;
      if (!this.moduleBinds(wildcardFile, name, definitions, new Set())) continue;
      if (definitions.dunderAll(wildcardFile) === null) {
        return atHop0(hops, unresolved(ref, this.id, 'name-not-exported'), moduleFile);
      }
      if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
      return atHop0(
        hops,
        this.resolveName(wildcardFile, name, ref, definitions, hops + 1),
        moduleFile,
      );
    }
    const submodule = isPackageInit(moduleFile)
      ? findUnder(dirOf(moduleFile), name, definitions)
      : undefined;
    if (submodule !== undefined) {
      return this.moduleAnswer(ref, submodule);
    }
    return atHop0(hops, unresolved(ref, this.id, 'name-not-exported'), moduleFile);
  }

  /**
   * Whether W binds N, counting names it binds by import (decision 136). A file is asked once per
   * question, so a wildcard cycle binds nothing more.
   */
  private moduleBinds(
    file: WorkspacePath,
    name: string,
    definitions: DefinitionLookup,
    visited: Set<WorkspacePath>,
  ): boolean {
    if (visited.has(file)) return false;
    visited.add(file);
    if (definitions.symbolNamed(file, name) !== undefined) return true;
    for (const binding of definitions.importBindings(file)) {
      if (binding.imported !== '*') {
        if (binding.local === name) return true;
        continue;
      }
      const next = this.findModule(file, binding.module, binding.relativeDepth, definitions);
      if (next === undefined || !nameVisible(next, name, definitions)) continue;
      if (this.moduleBinds(next, name, definitions, visited)) return true;
    }
    return false;
  }

  /**
   * A call or base site H.P1...Pk.N through a whole-module import of H (controller decision 278,
   * C-RESOLVE steps 1 to 5). Anything the rule does not state stays receiver-unknown.
   */
  private resolveDotted(
    filePath: WorkspacePath,
    ref: RefSite,
    refs: readonly RefSite[],
    definitions: DefinitionLookup,
    typed?: PythonReceiverRule,
  ): Resolution {
    const unknown = unresolved(ref, this.id, 'receiver-unknown');
    const [head, ...rest] = ref.nameParts;
    const last = rest.pop();
    if (head === undefined || last === undefined) return unknown;
    // The imports it can reach where the code runs, when order decides (RefSite.reaches): nothing else will do.
    const reached = ref.reaches?.map(({ binding }) => binding);
    if (reached?.length === 0 || reached?.some((b) => !b || b.imported === '*')) return unknown;
    // (1)
    if (
      reached === undefined &&
      (ref.boundLocally === true || definitions.symbolNamed(filePath, head) !== undefined)
    ) {
      return unknown;
    }
    // (2) the import sites binding H in the site's scope when it has any, else in $root.
    const importsIn = (scope: string): RefSite[] =>
      refs.filter((r) => r.kind === 'import' && r.scope === scope && r.importBinding !== undefined);
    const binders = (scope: string): RefSite[] =>
      importsIn(scope).filter((r) => {
        const b = r.importBinding;
        return b !== undefined && b.imported !== '*' && b.local === head;
      });
    let scope: string = ref.scope;
    let found =
      reached?.flatMap((b) =>
        b === undefined ? [] : [importSite({ ...ref, kind: 'import' }, b)],
      ) ?? binders(scope);
    if (found.length === 0) {
      scope = MODULE_SCOPE;
      found = binders(scope);
    }
    if (found.some((r) => r.importFallback !== true)) {
      found = found.filter((r) => r.importFallback !== true);
    }
    const first = found[0];
    if (first === undefined) return unknown;
    for (const r of reached === undefined ? importsIn(scope) : []) {
      const b = r.importBinding;
      if (b?.imported !== '*') continue;
      const wildcardFile = this.findModule(filePath, b.module, b.relativeDepth, definitions);
      if (wildcardFile === undefined) return unknown;
      if (
        nameVisible(wildcardFile, head, definitions) &&
        this.moduleBinds(wildcardFile, head, definitions, new Set())
      ) {
        return unknown;
      }
    }
    /** The last name is an attribute of no module: of a class or a variable, which `typed` answers. */
    const ofValue = (
      bindings = scope === MODULE_SCOPE ? [undefined] : [bindingOf(first)],
    ): Resolution => {
      if (ref.kind !== 'call' || ref.pythonReceiver !== undefined) return unknown;
      const parts = ref.nameParts.slice(0, -1);
      const types = bindings.map((b) => ({
        parts,
        named: true as const,
        ...(b && { binding: b }),
      }));
      return typed?.answer(ref, filePath, types) ?? unknown;
    };
    const wholeModule = (r: RefSite): boolean =>
      r.importBinding?.imported === undefined &&
      r.aliased !== true &&
      r.importBinding?.module.split('.')[0] === head;
    if (
      found.length > 1 &&
      !found.every(wholeModule) &&
      !this.sameTarget(filePath, found, head, definitions)
    ) {
      const value = ofValue(found.flatMap((r) => bindingOf(r) ?? []));
      if (ref.reaches === undefined || value.target !== undefined) return value;
      // Several modules, one by one (RefSite.reaches): what the name is through each.
      const through = (binding: LookupImportBinding): ResolutionTarget | undefined =>
        this.resolveDotted(filePath, { ...ref, reaches: [{ binding }] }, refs, definitions, typed)
          .target;
      const joined = this.resolveReached(filePath, ref, ref.reaches, definitions, through);
      return joined.target === undefined ? value : joined;
    }

    // (3) the module H denotes.
    const binding = first.importBinding;
    if (binding === undefined) return unknown;
    let moduleFile: WorkspacePath | undefined;
    if (binding.imported === undefined) {
      const dotted = first.aliased === true ? binding.module : head;
      moduleFile = this.findModule(filePath, dotted, binding.relativeDepth, definitions);
      if (moduleFile === undefined) return unresolved(ref, this.id, 'module-not-found');
    } else {
      const own = this.resolveBinding(filePath, first, binding, definitions, 0);
      if (own.status !== 'resolved') return unknown;
      if (!isModuleTarget(own.target)) return ofValue();
      moduleFile = own.target?.filePath;
      if (moduleFile === undefined) return unknown;
    }

    // (4) each middle part: a submodule step.
    let reach: Set<WorkspacePath> | undefined;
    for (const part of rest) {
      if (!isPackageInit(moduleFile)) return ofValue();
      const sub = findUnder(dirOf(moduleFile), part, definitions);
      if (sub === undefined) return ofValue();
      reach ??= this.reachSet(
        filePath,
        [...importsIn(scope), ...importsIn(MODULE_SCOPE)],
        definitions,
      );
      if (!reach.has(sub) && !this.initBinds(moduleFile, part, sub, definitions)) return unknown;
      moduleFile = sub;
    }

    // (5) N in the last module.
    const answer = this.resolveName(moduleFile, last, ref, definitions, 0);
    if (answer.status === 'resolved' && isModuleTarget(answer.target)) {
      return unresolved(ref, this.id, 'module-binding');
    }
    const { module: _module, ...bare } = answer;
    return answer.status === 'resolved' ? { ...bare, confidence: 0.8 } : bare;
  }

  /** True when every site binds the head to one and the same module or SYMBOL (decisions 278 step 2, 526). */
  private sameTarget(
    filePath: WorkspacePath,
    sites: readonly RefSite[],
    head: string,
    definitions: DefinitionLookup,
  ): boolean {
    const files = sites.map((r): string | undefined => {
      const b = r.importBinding;
      if (b === undefined) return undefined;
      if (b.imported === undefined) {
        const dotted = r.aliased === true ? b.module : head;
        return this.findModule(filePath, dotted, b.relativeDepth, definitions);
      }
      const own = this.resolveBinding(filePath, r, b, definitions, 0);
      if (own.status !== 'resolved') return undefined;
      return isModuleTarget(own.target) ? own.target?.filePath : own.target?.fqn;
    });
    return files[0] !== undefined && files.every((f) => f === files[0]);
  }

  /** The module files this file's imports of the scope and of $root load (decision 278 step 4). */
  private reachSet(
    filePath: WorkspacePath,
    imports: readonly RefSite[],
    definitions: DefinitionLookup,
  ): Set<WorkspacePath> {
    const reach = new Set<WorkspacePath>();
    const add = (module: string, depth: number): void => {
      const file = this.findModule(filePath, module, depth, definitions);
      if (file !== undefined) reach.add(file);
    };
    for (const r of imports) {
      const b = r.importBinding;
      if (b === undefined || b.imported === '*') continue;
      const segments = b.module === '' ? [] : b.module.split('.');
      for (let n = 1; n <= segments.length; n += 1)
        add(segments.slice(0, n).join('.'), b.relativeDepth);
      if (b.imported !== undefined) {
        add(b.module === '' ? b.imported : `${b.module}.${b.imported}`, b.relativeDepth);
      }
    }
    return reach;
  }

  /** M defines no P, and M's last non-wildcard import binding of P finds the submodule file. */
  private initBinds(
    moduleFile: WorkspacePath,
    part: string,
    sub: WorkspacePath,
    definitions: DefinitionLookup,
  ): boolean {
    if (definitions.symbolNamed(moduleFile, part) !== undefined) return false;
    const bindings = definitions.importBindings(moduleFile);
    for (let i = bindings.length - 1; i >= 0; i -= 1) {
      const b = bindings[i];
      if (b === undefined || b.imported === '*' || b.local !== part) continue;
      let dotted: string;
      if (b.imported !== undefined) {
        dotted = b.module === '' ? b.imported : `${b.module}.${b.imported}`;
      } else if (b.module.includes('.') && b.module.split('.')[0] === b.local) {
        return false; // `import a.b` or `import a.b as a`: the binding does not say which
      } else {
        dotted = b.module;
      }
      return this.findModule(moduleFile, dotted, b.relativeDepth, definitions) === sub;
    }
    return false;
  }

  private resolveCall(
    filePath: WorkspacePath,
    ref: RefSite,
    refs: readonly RefSite[],
    definitions: DefinitionLookup,
    bindingsByScope: ReadonlyMap<string, ReadonlyMap<string, Resolution['target']>>,
    rootResolved: (name: string) => boolean,
    rule?: PythonSelfRule,
  ): Resolution {
    if (ref.computedReceiver === true) return unresolved(ref, this.id, 'receiver-unknown');
    const name = ref.nameParts[0];
    if (name === undefined) return unresolved(ref, this.id, 'no-definition');
    if (ref.reaches !== undefined)
      return this.resolveReached(filePath, ref, ref.reaches, definitions);
    if (ref.boundLocally === true) {
      const fqn = ref.kind === 'call' ? ref.localFunction : undefined;
      if (fqn !== undefined && definitions.hasSymbol(fqn)) {
        const decorators = ref.localFunctionDecorators ?? [];
        if (decorators.every((d) => rule?.callsThrough(filePath, d) === true)) {
          return {
            refId: ref.id,
            status: 'resolved',
            target: { fqn, filePath },
            resolvedBy: this.id,
            confidence: 0.9,
          };
        }
      }
      return unresolved(ref, this.id, 'no-definition');
    }
    if (ref.builtin === 'certain') return this.builtinAnswer(ref, name, definitions);

    const answerFrom = (
      bindings: ReadonlyMap<string, Resolution['target']> | undefined,
    ): Resolution | undefined => {
      if (!bindings?.has(name)) return undefined;
      const target = bindings.get(name);
      return target !== undefined
        ? { refId: ref.id, status: 'resolved', target, resolvedBy: this.id, confidence: 0.8 }
        : unresolved(ref, this.id, 'no-definition');
    };

    if (ref.scope !== MODULE_SCOPE) {
      const local = answerFrom(bindingsByScope.get(ref.scope));
      if (local !== undefined) return local;
    }

    const sameFile = definitions.symbolNamed(filePath, name);
    if (sameFile !== undefined) {
      return {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: sameFile, filePath },
        resolvedBy: this.id,
        confidence: 0.9,
      };
    }

    const moduleBound = answerFrom(bindingsByScope.get(MODULE_SCOPE));
    if (moduleBound !== undefined) {
      if (ref.kind === 'call' && moduleBound.status !== 'resolved' && !rootResolved(name)) {
        const fqn = definitions.fallbackNamed?.(filePath, name);
        if (fqn !== undefined) {
          const answer = ambiguous(ref, this.id, { fqn, filePath });
          // In the fallback itself the name holds it (loop 15 decision 736).
          const elsewhere = definitions.importFallbacks?.(filePath, ref.position);
          return elsewhere?.includes(fqn) === false ? oneTarget(answer) : answer;
        }
      }
      return moduleBound;
    }

    if (ref.builtin !== 'wildcard') return unresolved(ref, this.id, 'no-definition');
    return this.wildcardsExclude(filePath, name, refs, definitions)
      ? this.builtinAnswer(ref, name, definitions)
      : unresolved(ref, this.id, 'wildcard');
  }

  /**
   * ORDER (RefSite.reaches): the one target of the workspace that the name can reach is `resolved`; one of
   * several, or beside something outside it (a builtin, a module that is not found), is `ambiguous`; a
   * builtin alone is `external`; beside a loop variable or the like it is unresolved, a type checker's to
   * tell. A wildcard counts when its module binds the name, and when that module is not found: it may.
   * `imported`: what an import gives, for a dotted name what the name is through it.
   */
  private resolveReached(
    filePath: WorkspacePath,
    ref: RefSite,
    reaches: readonly LookupPythonReach[],
    definitions: DefinitionLookup,
    imported = (binding: LookupImportBinding): ResolutionTarget | undefined =>
      this.resolveBinding(filePath, ref, binding, definitions, 0).target,
  ): Resolution {
    const [name = ''] = ref.nameParts;
    const tried = reaches.flatMap(({ binding, fallback }) =>
      fallback === true || binding === undefined || binding.imported === '*' ? [] : [binding],
    );
    const isFound = tried.length > 0 && tried.every((binding) => imported(binding) !== undefined);
    /** The files whose wildcard gives the name; undefined: a module that is not found. */
    const given = reaches.map(({ binding }): WorkspacePath | false | undefined => {
      if (binding?.imported !== '*') return false;
      const file = this.findModule(filePath, binding.module, binding.relativeDepth, definitions);
      if (file === undefined) return undefined;
      const isGiven =
        nameVisible(file, name, definitions) &&
        this.moduleBinds(file, name, definitions, new Set());
      return isGiven && file;
    });
    const isHidden = ({ unless = [] }: LookupPythonReach): boolean =>
      unless.some((at) =>
        reaches.some(
          ({ position }, i) =>
            given[i] && position?.row === at.row && position.column === at.column,
        ),
      );
    const counted = reaches.filter(
      (reach, i) =>
        !(reach.fallback === true && isFound) &&
        !isHidden(reach) &&
        !(reach.binding?.imported === '*' && given[i] === false),
    );
    const targets = counted.map((reach): ResolutionTarget | undefined => {
      const { fqn, binding } = reach;
      if (fqn !== undefined) return { fqn, filePath };
      if (binding?.imported !== '*') return binding && imported(binding);
      const file = given[reaches.indexOf(reach)];
      return file ? this.resolveName(file, name, ref, definitions, 0).target : undefined;
    });
    const [only] = targets;
    const said = { refId: ref.id, resolvedBy: this.id };
    if (only !== undefined && targets.every((target) => target?.fqn === only.fqn)) {
      const confidence = counted.every(({ fqn }) => fqn !== undefined) ? 0.9 : 0.8;
      return { ...said, status: 'resolved', target: only, confidence };
    }
    if (counted.length > 0 && counted.every(({ builtin }) => builtin === true)) {
      const minted = this.builtinAnswer(ref, name, definitions);
      const plain = { ...said, status: 'external', reason: 'builtin', confidence: 1 } as const;
      return minted.status === 'external' ? minted : plain;
    }
    const isUntold = counted.some((reach) => !reach.fqn && !reach.binding && !reach.builtin);
    const [first, ...others] = targets.flatMap((target) =>
      target === undefined || isModuleTarget(target) ? [] : [target],
    );
    return first === undefined || isUntold
      ? unresolved(ref, this.id, 'no-definition')
      : ambiguous(ref, this.id, first, others);
  }

  /** The builtin SYMBOL of the site's form, when some file minted it. */
  private builtinAnswer(ref: RefSite, name: string, definitions: DefinitionLookup): Resolution {
    if (name.length > 0 && !name.includes('\u0000')) {
      const builtinFqn = makeSymbolFqn({
        form: 'external',
        scheme: 'site',
        package: 'python-stdlib',
        descriptors: [{ kind: ref.kind === 'base' ? 'type' : 'method', name }],
      });
      if (definitions.hasSymbol(builtinFqn)) {
        return {
          refId: ref.id,
          status: 'external',
          target: { fqn: builtinFqn },
          resolvedBy: this.id,
          confidence: 1,
          reason: 'builtin',
        };
      }
    }
    return unresolved(ref, this.id, 'no-definition');
  }

  /**
   * Whether no module-level wildcard import of the file can bind `name` (controller decision 347f
   * Q3 B): there is one at least, and each one's module is found and has an exact `__all__` without it.
   */
  private wildcardsExclude(
    filePath: WorkspacePath,
    name: string,
    refs: readonly RefSite[],
    definitions: DefinitionLookup,
  ): boolean {
    // Every module is asked before any is judged.
    const exported = refs.flatMap((r) => {
      const binding = r.importBinding;
      if (r.kind !== 'import' || r.scope !== MODULE_SCOPE || binding?.imported !== '*') return [];
      const file = this.findModule(filePath, binding.module, binding.relativeDepth, definitions);
      return [file === undefined ? undefined : definitions.exactDunderAll?.(file)];
    });
    return (
      exported.length > 0 && exported.every((names) => names !== undefined && !names.includes(name))
    );
  }

  private findModule(
    filePath: WorkspacePath,
    module: string,
    relativeDepth: number,
    definitions: IndexedFiles,
  ): WorkspacePath | undefined {
    return this.findModuleFrom(filePath, module, relativeDepth, definitions)?.file;
  }

  /**
   * The directory TOP of the importing file's OWN PACKAGE when `first`, a module's first segment, names
   * it; else undefined. Names that cannot be TOP's are refused before any `isIndexed` question: the watch
   * records every question, so a short list of them keeps a later save's re-resolution small.
   */
  private ownPackage(
    filePath: WorkspacePath,
    first: string,
    definitions: IndexedFiles,
  ): string | undefined {
    const fileDir = dirOf(filePath);
    const segments = fileDir === '' ? [] : fileDir.split('/');
    if (first !== this.rootName && !segments.includes(first)) return undefined;
    if (STDLIB_MODULE_NAMES.has(first) || packageInit(fileDir, definitions) === undefined) {
      return undefined;
    }
    let top = fileDir;
    while (top !== '') {
      const parent = ascend(top, 1) ?? '';
      if (packageInit(parent, definitions) === undefined) break;
      top = parent;
    }
    const name = top === '' ? this.rootName : baseOf(top);
    if (name !== first) return undefined;
    const between = segments.slice(top === '' ? 0 : top.split('/').length);
    return between.includes(name) ? undefined : top;
  }

  /**
   * `findModule`, with the directory the file was found under (the search root, the base or TOP) and the
   * module's parts under that directory.
   */
  private findModuleFrom(
    filePath: WorkspacePath,
    module: string,
    relativeDepth: number,
    definitions: IndexedFiles,
  ): FoundModule | undefined {
    const parts = module === '' ? [] : module.split('.');
    const fileDir = dirOf(filePath);
    if (relativeDepth >= 1) {
      const base = ascend(fileDir, relativeDepth - 1);
      if (base === undefined) return undefined;
      const file =
        module === '' ? packageInit(base, definitions) : findUnder(base, module, definitions);
      return file === undefined ? undefined : { file, dir: base, parts };
    }
    if (parts[0] === STARTED_MODULE) return undefined;
    const { searchRoots, ownDirectory } = this.absoluteDirs(filePath, definitions);
    const underRoots = (): FoundModule | undefined => {
      for (const dir of [...searchRoots, ...ownDirectory]) {
        const file = findUnder(dir, module, definitions);
        if (file !== undefined) return { file, dir, parts };
      }
      return undefined;
    };
    const [first, ...rest] = parts;
    const top = first === undefined ? undefined : this.ownPackage(filePath, first, definitions);
    if (top === undefined) {
      return underRoots() ?? this.inNamespace(filePath, parts, definitions);
    }
    const inOwnPackage = (): FoundModule | undefined => {
      const file =
        rest.length === 0
          ? packageInit(top, definitions)
          : findUnder(top, rest.join('.'), definitions);
      return file === undefined ? undefined : { file, dir: top, parts: rest };
    };
    // A root's answer stays when TOP is a root itself.
    return searchRoots.includes(top)
      ? (underRoots() ?? inOwnPackage())
      : (inOwnPackage() ?? underRoots());
  }

  /** Decision 163a: the roots `''`, `src`, sourceRoots, then this file's directory unless it is a package. */
  private absoluteDirs(
    filePath: WorkspacePath,
    definitions: IndexedFiles,
  ): { searchRoots: string[]; ownDirectory: string[] } {
    const fileDir = dirOf(filePath);
    return {
      searchRoots: ['', 'src', ...this.sourceRoots],
      ownDirectory: packageInit(fileDir, definitions) === undefined ? [fileDir] : [],
    };
  }

  /**
   * IN THE PROJECTS (BMO-258): the absolute module `parts`, searched one part at a time in the roots of
   * its first part's `projectPackages` entry, after the directories `findModuleFrom` searched.
   */
  private inProjects(
    filePath: WorkspacePath,
    parts: readonly string[],
    definitions: IndexedFiles,
  ): FoundModule | undefined {
    const [first = ''] = parts;
    const roots = this.projectPackages.get(first);
    if (
      roots === undefined ||
      STDLIB_MODULE_NAMES.has(first) ||
      this.ownPackage(filePath, first, definitions) !== undefined
    ) {
      return undefined;
    }
    const { searchRoots, ownDirectory } = this.absoluteDirs(filePath, definitions);
    let before = [...searchRoots, ...ownDirectory];
    let within = roots.map((root): { root: string; dir: string } => ({ root, dir: root }));
    for (const [index, part] of parts.entries()) {
      if (before.some((dir) => findUnder(dir, part, definitions) !== undefined)) return undefined;
      const hits = within.flatMap(({ root, dir }) => {
        const file = findUnder(dir, part, definitions);
        return file === undefined ? [] : [{ root, dir, file }];
      });
      const [hit] = hits;
      if (hits.length > 1) return undefined;
      if (hit === undefined) {
        before = before.map((dir) => joinPath(dir, part));
        within = within.map(({ root, dir }) => ({ root, dir: joinPath(dir, part) }));
      } else if (index === parts.length - 1) {
        return { file: hit.file, dir: hit.root, parts };
      } else if (isPackageInit(hit.file)) {
        before = [];
        within = [{ root: hit.root, dir: joinPath(hit.dir, part) }];
      } else {
        return undefined;
      }
    }
    return undefined;
  }

  /** The searches that also find module `P.N` when P has no file: IN THE PROJECTS, then loop 15 item 3's two. */
  private inNamespace(
    filePath: WorkspacePath,
    parts: readonly string[],
    definitions: IndexedFiles,
  ): FoundModule | undefined {
    const beside = this.besideScripts.get(filePath)?.get(parts.join('.'));
    return (
      this.inProjects(filePath, parts, definitions) ??
      (beside === undefined ? undefined : besideAt(beside, parts)) ??
      this.inRunFolder(filePath, parts, definitions)
    );
  }

  /** IN A FOLDER RUN BY NAME (loop 15 item 3): the class doc states the rule. */
  private inRunFolder(
    filePath: WorkspacePath,
    parts: readonly string[],
    definitions: IndexedFiles,
  ): FoundModule | undefined {
    const [first = ''] = parts;
    const folders = dirOf(filePath).split('/');
    if (parts.length < 2 || !folders.includes(first) || STDLIB_MODULE_NAMES.has(first)) {
      return undefined;
    }
    const { searchRoots, ownDirectory } = this.absoluteDirs(filePath, definitions);
    const isElsewhere =
      this.projectPackages.has(first) ||
      [...searchRoots, ...ownDirectory].some((dir) => findUnder(dir, first, definitions));
    if (isElsewhere) return undefined;
    const found = folders.flatMap((folder, i) => {
      const dir = folders.slice(0, i).join('/');
      if (folder !== first || findUnder(dir, `${first}.__main__`, definitions) === undefined) {
        return [];
      }
      const file = findUnder(dir, parts.join('.'), definitions);
      return file === undefined ? [] : [{ file, dir, parts }];
    });
    return found.length === 1 ? found[0] : undefined;
  }

  /** Whether module file M binds name N (decision 303 Q1, as resolve's hop-0 scan reads it). */
  private mBinds(m: WorkspacePath, name: string, definitions: DefinitionLookup): boolean {
    if (definitions.symbolNamed(m, name) !== undefined) return true;
    for (const element of definitions.importBindings(m)) {
      if (element.imported !== '*') {
        if (element.local !== name) continue;
        if (this.isOwnSubmoduleImport(m, element, definitions)) continue;
        return true;
      }
      const w = this.findModule(m, element.module, element.relativeDepth, definitions);
      if (w === undefined || !nameVisible(w, name, definitions)) continue;
      if (this.moduleBinds(w, name, definitions, new Set())) return true;
    }
    return false;
  }

  private loadsOf(
    filePath: WorkspacePath,
    q: ModuleQuestion,
    definitions: DefinitionLookup,
  ): WorkspacePath[] {
    const out: WorkspacePath[] = [];
    const direct = this.findModuleFrom(filePath, q.module, q.relativeDepth, definitions);
    const submodule =
      direct === undefined && q.relativeDepth === 0 && q.imported !== undefined
        ? this.inNamespace(filePath, [...q.module.split('.'), q.imported], definitions)
        : undefined;
    const found = direct ?? submodule;
    if (found === undefined) {
      if (q.module === '' && q.relativeDepth >= 1 && q.imported !== undefined) {
        const base = ascend(dirOf(filePath), q.relativeDepth - 1);
        const sibling = base === undefined ? undefined : findUnder(base, q.imported, definitions);
        if (sibling !== undefined) out.push(sibling);
      }
    } else {
      const { parts } = found;
      for (let k = 1; k < parts.length; k += 1) {
        const pkg = packageInit(joinPath(found.dir, ...parts.slice(0, k)), definitions);
        if (pkg !== undefined) out.push(pkg);
      }
      const m = found.file;
      out.push(m);
      if (submodule === undefined && isPackageInit(m) && q.imported !== undefined) {
        const names = q.imported === '*' ? (definitions.exactDunderAll?.(m) ?? []) : [q.imported];
        for (const n of names) {
          if (this.mBinds(m, n, definitions)) continue;
          const sub = findUnder(dirOf(m), n, definitions);
          if (sub !== undefined) out.push(sub);
        }
      }
    }
    const fileDir = dirOf(filePath);
    const contains = (dir: string): boolean =>
      dir === '' || fileDir === dir || fileDir.startsWith(`${dir}/`);
    const seen = new Set<WorkspacePath>();
    const result: WorkspacePath[] = [];
    for (const file of out) {
      if (file === filePath || (isPackageInit(file) && contains(dirOf(file)))) continue;
      if (seen.has(file)) continue;
      seen.add(file);
      result.push(file);
    }
    return result;
  }
}
