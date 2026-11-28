// REAL (U6c.1b): the headless Python resolver, ported from archive
// 21754b4:packages/cpg-generator/src/pythonPath.ts with C-RESOLVE's lifecycle (ResolveBatch, status(),
// cancellation) and no I/O: the archive's existsSync probe and pyproject.toml regex are gone (may_not:
// synchronous I/O, reading config except through injected seams), so a module is found only in the
// index, and extra source roots arrive as an option.
import { isWorkspacePath, makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  RefSite,
  Resolution,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import { unresolved } from './resolution';

function dirOf(filePath: string): string {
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

function firstIndexed(
  candidates: readonly string[],
  definitions: DefinitionLookup,
): WorkspacePath | undefined {
  for (const candidate of candidates) {
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) return candidate;
  }
  return undefined;
}

function findUnder(
  dir: string,
  module: string,
  definitions: DefinitionLookup,
): WorkspacePath | undefined {
  const segments = module.split('.');
  if (segments.some((s) => s === '')) return undefined;
  const base = joinPath(dir, ...segments);
  return firstIndexed(
    [`${base}/__init__.py`, `${base}.py`, `${base}/__init__.pyi`, `${base}.pyi`],
    definitions,
  );
}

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

  private readonly sourceRoots: readonly WorkspacePath[];
  private definitions: DefinitionLookup | undefined;

  constructor(options: PythonPathOptions = {}) {
    this.sourceRoots = [...(options.sourceRoots ?? [])];
  }

  async open(workspace: ResolverWorkspace): Promise<void> {
    this.definitions = workspace.definitions;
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
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'unsupported-language')),
        diagnostics,
      };
    }

    const importAnswers = new Map<number, Resolution>();
    const importBindings = new Map<string, Resolution['target']>();
    refs.forEach((ref, i) => {
      if (ref.kind !== 'import') return;
      const answer = this.resolveImport(filePath, ref, definitions);
      importAnswers.set(i, answer);
      const binding = ref.importBinding;
      if (binding !== undefined && binding.imported !== '*') {
        importBindings.set(binding.local, answer.target);
      }
    });

    const resolutions = refs.map((ref, i): Resolution => {
      const answered = importAnswers.get(i);
      if (answered !== undefined) return answered;
      if (ref.kind === 'call') {
        return this.resolveCall(filePath, ref, definitions, importBindings);
      }
      return unresolved(ref, this.id, 'receiver-unknown');
    });

    return { resolutions, diagnostics };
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
    if (binding.imported === '*') return unresolved(ref, this.id, 'wildcard');
    const moduleFile = this.findModule(
      filePath,
      binding.module,
      binding.relativeDepth,
      definitions,
    );
    if (moduleFile === undefined) return unresolved(ref, this.id, 'module-not-found');
    if (binding.imported === undefined) return unresolved(ref, this.id, 'module-binding');
    const fqn = definitions.symbolNamed(moduleFile, binding.imported);
    if (fqn !== undefined) {
      return {
        refId: ref.id,
        status: 'resolved',
        target: { fqn, filePath: moduleFile },
        resolvedBy: this.id,
        confidence: 0.6,
      };
    }
    if (
      isPackageInit(moduleFile) &&
      findUnder(dirOf(moduleFile), binding.imported, definitions) !== undefined
    ) {
      return unresolved(ref, this.id, 'module-binding');
    }
    return unresolved(ref, this.id, 'name-not-exported');
  }

  private resolveCall(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    importBindings: ReadonlyMap<string, Resolution['target']>,
  ): Resolution {
    if (ref.nameParts.length > 1) return unresolved(ref, this.id, 'receiver-unknown');
    const name = ref.nameParts[0];
    if (name === undefined) return unresolved(ref, this.id, 'no-definition');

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

    if (importBindings.has(name)) {
      const target = importBindings.get(name);
      return target !== undefined
        ? { refId: ref.id, status: 'resolved', target, resolvedBy: this.id, confidence: 0.8 }
        : unresolved(ref, this.id, 'no-definition');
    }

    if (name.length > 0 && !name.includes('\u0000')) {
      const builtinFqn = makeSymbolFqn({
        form: 'external',
        scheme: 'site',
        package: 'python-stdlib',
        descriptors: [{ kind: 'method', name }],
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

  private findModule(
    filePath: WorkspacePath,
    module: string,
    relativeDepth: number,
    definitions: DefinitionLookup,
  ): WorkspacePath | undefined {
    const fileDir = dirOf(filePath);
    if (relativeDepth >= 1) {
      const base = ascend(fileDir, relativeDepth - 1);
      if (base === undefined) return undefined;
      if (module === '') {
        return firstIndexed(
          [joinPath(base, '__init__.py'), joinPath(base, '__init__.pyi')],
          definitions,
        );
      }
      return findUnder(base, module, definitions);
    }
    for (const root of [fileDir, '', 'src', ...this.sourceRoots]) {
      const found = findUnder(root, module, definitions);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}
