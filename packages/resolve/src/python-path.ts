// SEAT (U6c.1b): the headless Python resolver, ported from archive
// 21754b4:packages/cpg-generator/src/pythonPath.ts with C-RESOLVE's lifecycle (ResolveBatch, status(),
// cancellation) and no I/O: the archive's existsSync probe and pyproject.toml regex are gone (may_not:
// synchronous I/O, reading config except through injected seams), so a module is found only in the
// index, and extra source roots arrive as an option.
import type { WorkspacePath } from '@cpg/model';
import type {
  RefSite,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';

export interface PythonPathOptions {
  /**
   * Extra roots for absolute imports, searched after the built-in ones. The composition root reads
   * them from configuration (the archive's pyproject.toml `extraPaths`/`package-dir`/`packages`/
   * `include`); this resolver reads nothing.
   */
  readonly sourceRoots?: readonly WorkspacePath[];
}

/**
 * Resolves Python import and call sites through the DefinitionLookup alone: no type checker, no
 * subprocess, no file read. A wrong cross-file edge is worse than a missing one, so it attempts no
 * inference: a dotted call is `receiver-unknown`, never a guess by its last segment.
 *
 * id `python-path`, precision `syntactic`; capabilities: extensions `['.py']`, kinds `['call',
 * 'import']`, host `headless`, maxConcurrentFiles `Infinity`.
 *
 * Paths are WorkspacePaths. The directory of `a/b.py` is `a`; of `b.py`, the root (written `''`
 * here, so `''` joined with `x.py` is `x.py`). The module `a.b` UNDER a directory D is the first of
 * `D/a/b/__init__.py`, `D/a/b.py`, `D/a/b/__init__.pyi`, `D/a/b.pyi` that `definitions.isIndexed`
 * (a package beats a module file, as CPython's FileFinder; `.py` beats `.pyi`). A module is FOUND as
 * that file:
 * - absolute (`relativeDepth` 0): the module under each root in order, the first found: the
 *   importing file's directory (the archive's rule for a flat `src/` a checker misses), the root
 *   `''`, `src`, then `options.sourceRoots` in order;
 * - relative (`relativeDepth` n >= 1): the base is the importing file's directory with n - 1 trailing
 *   segments removed; when fewer than n - 1 remain (above the root), nothing is found. An empty
 *   module (`from . import x`) is the base's own package: `base/__init__.py`, else
 *   `base/__init__.pyi`. Otherwise the module under the base (never the absolute roots).
 *
 * An `import` site, by its `importBinding`:
 * - none: unresolved `no-definition`;
 * - `imported` `*`: unresolved `wildcard`;
 * - no `imported` (a whole-module import, `import a.b`): unresolved `module-binding` when the module
 *   is found (modules are not answered as symbols), else unresolved `module-not-found`;
 * - otherwise, the module not found: unresolved `module-not-found`. Found as file M:
 *   `symbolNamed(M, imported)` is an fqn: `resolved`, target `{ fqn, filePath: M }`, confidence 0.6;
 *   else when M is a package's `__init__.py`/`__init__.pyi` and the module `imported` under M's
 *   directory is found: unresolved `module-binding` (a submodule); else unresolved
 *   `name-not-exported`.
 *
 * A `call` site:
 * - no `nameParts`: unresolved `no-definition`; more than one: unresolved `receiver-unknown`;
 * - the one name N: `symbolNamed(filePath, N)` is an fqn: `resolved`, target `{ fqn, filePath }`,
 *   confidence 0.9;
 * - else when an `import` site of this batch binds N (`importBinding.local`, a wildcard binds
 *   nothing): the LAST such site in ref order decides. Its answer resolved: `resolved`, its target,
 *   confidence 0.8; otherwise unresolved `no-definition` (an import-bound name is never a builtin);
 * - else when `definitions.hasSymbol(F)`, F = `makeSymbolFqn({ form: 'external', scheme: 'site',
 *   package: 'python-stdlib', descriptors: [{ kind: 'method', name: N }] })` (the SYMBOL the
 *   extractor's builtin table mints for a bare builtin call, I11): `external`, reason `builtin`,
 *   target `{ fqn: F }`, confidence 1;
 * - else unresolved `no-definition`.
 *
 * A `receiver` or `receiver-type` site: unresolved `receiver-unknown` (it looked and declined).
 *
 * `resolve(filePath, refs, ctx)`: before `open`, or after `close`, rejects `workspace-not-open`
 * (INV-6). An already-cancelled `ctx.token`: every site unresolved `cancelled` (INV-20). A `filePath`
 * not ending `.py`: every site unresolved `unsupported-language`. Otherwise one answer per ref, in ref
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
    kinds: ['call', 'import'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  constructor(private readonly options: PythonPathOptions = {}) {}

  open(_workspace: ResolverWorkspace): Promise<void> {
    throw new Error('SEAT: PythonPathResolver lands in U6c.1b');
  }

  fileChanged(_filePath: WorkspacePath, _text: string | null): Promise<void> {
    throw new Error('SEAT: PythonPathResolver lands in U6c.1b');
  }

  resolve(
    _filePath: WorkspacePath,
    _refs: readonly RefSite[],
    _ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    throw new Error('SEAT: PythonPathResolver lands in U6c.1b');
  }

  status(): ResolverStatus {
    throw new Error('SEAT: PythonPathResolver lands in U6c.1b');
  }

  close(): Promise<void> {
    throw new Error('SEAT: PythonPathResolver lands in U6c.1b');
  }
}
