// What the two readers of the whole workspace ask of its files: ts-constructors.ts, for what a constructor is
// given and which classes extend one, and copies.ts, for what calls copy. Each is made once for the file being
// resolved, and keeps its answers for that long.
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type { ModuleExport, RefSite } from '../contract';
import {
  classesBelow,
  type ClassRef,
  type ConstructorAsks,
  type Subclass,
} from '../ts-constructors';
import { exportsName, plainLocals, WHOLE_MODULE } from './bindings';
import type { Resolving } from './context';
import type { CopyAsks, Source } from './copies';
import { findModule } from './find-module';
import { resolveName } from './module-names';
import { findDeclared, namedAnswer, resolveOneName, resolveTwoNames } from './names';
import { isPackageEntry, truthy } from './packages';
import { kept } from './walk';

/**
 * `ref` is any call site: what a name means does not depend on it. The answers are kept for the file being
 * resolved alone, whose reads a watch records.
 */
export function constructorAsks(ctx: Resolving, ref: RefSite): ConstructorAsks {
  const { definitions, project } = ctx;
  return {
    given: new Map(),
    below: new Map(),
    entries: (owner, name) => definitions.typeMembers?.(owner, name) ?? [],
    basesOf: (fqn) =>
      (definitions.typeBases?.(fqn) ?? []).flatMap(({ bases, filePath, complete }) => [
        ...bases.map((b) => findDeclared(ctx, filePath, ref, b)?.fqn ?? '*'),
        ...(complete ? [] : ['*']),
      ]),
    exportsOf: (file) => definitions.moduleExports?.(file),
    moduleAt: kept((file, specifier) => {
      // A query makes a module of its own, of the same file.
      const found = findModule(file, specifier.replace(/\?.*$/, ''), definitions, project);
      if (found.kind === 'found') return found.file;
      for (const entry of project?.packageJsons.values() ?? []) {
        if (entry.kind !== 'package' || entry.name === undefined) continue;
        // What a package of the workspace gives is its entries (`isEntry`), or with no `exports` any file.
        if (specifier === entry.name) return undefined;
        if (specifier.startsWith(`${entry.name}/`))
          return truthy(entry.exports) ? undefined : 'unknown';
      }
      return found.kind === 'bare' || found.kind === 'not-found' ? 'unknown' : undefined;
    }),
    named: kept((file, name) => {
      const [head = '', member] = name.split('.');
      if (head === '' && member !== undefined) {
        return resolveName(ctx, file, member, ref, 0);
      }
      return member === undefined
        ? resolveOneName(ctx, file, head, ref)
        : resolveTwoNames(ctx, file, head, member, ref);
    }),
    exported: kept((file, name) => resolveName(ctx, file, name, ref, 0)),
    importedFrom: (file, local) =>
      plainLocals(file, local, definitions).map(({ module }) => module),
    isEntry: (file) => isPackageEntry(file, project, definitions),
  };
}

/** The classes of the workspace that extend `cls`. */
export function subclassesOf(ctx: Resolving, ref: RefSite, cls: ClassRef): readonly Subclass[] {
  ctx.asks ??= constructorAsks(ctx, ref);
  return classesBelow(ctx.asks, cls);
}

/** What copies.ts asks of the files. `ref` is any call site, as `constructorAsks` has it. */
export function copyAsks(ctx: Resolving, ref: RefSite): CopyAsks {
  const { definitions } = ctx;
  return {
    entries: (owner, name) => definitions.typeMembers?.(owner, name) ?? [],
    callee: (file, by) => namedAnswer(ctx, { ref }, file, by),
    sourceOf: ({ type, module, filePath }) => {
      if (module !== undefined) return moduleSource(ctx, filePath, module);
      return type === undefined ? 'untold' : { owner: type };
    },
    exported: (file, name) => exportedSources(ctx, file, name),
  };
}

function moduleSource(ctx: Resolving, file: WorkspacePath, specifier: string): Source {
  const found = findModule(file, specifier, ctx.definitions, ctx.project);
  return found.kind === 'found' ? { file: found.file } : 'untold';
}

/** What `module.exports` of `file` is, as one entry `export=` of its table says. */
function wholeSources(
  ctx: Resolving,
  file: WorkspacePath,
  { module, imported, local, fqn }: ModuleExport,
): readonly Source[] {
  if (module !== undefined) {
    return [imported === undefined ? moduleSource(ctx, file, module) : 'untold'];
  }
  // A function the statement holds has the names the table lists, and no other name leads to it.
  if (local === undefined) return fqn?.endsWith('().') === true ? [] : ['untold'];
  const [binding, other] = plainLocals(file, local, ctx.definitions);
  const owner = ctx.definitions.symbolNamed(file, local);
  // A class declares names of its own that no loop reads.
  if (binding === undefined) return [owner?.endsWith('.') === true ? { owner } : 'untold'];
  const isWhole = binding.imported === undefined && other === undefined && owner === undefined;
  return [isWhole ? moduleSource(ctx, file, binding.module) : 'untold'];
}

/** CopyAsks.exported: whether `file` exports `name` itself, else what its `module.exports` may be. */
function exportedSources(
  ctx: Resolving,
  file: WorkspacePath,
  name: string,
): 'held' | readonly Source[] {
  const { definitions } = ctx;
  const table = definitions.moduleExports?.(file);
  const module = makeSymbolFqn({ form: 'local', path: file, descriptors: [] });
  const isClosed =
    definitions.typeMembers?.(module, '*').some((entry) => entry.settled === true) === true;
  if (table?.commonJs !== true && !isClosed) {
    const answer = exportsName(file, name, definitions, ctx.project, new Set());
    // A table with no entry may be of a file whose `module.exports` it does not tell.
    const isKnown = answer === 'no' && (table?.entries.length ?? 0) > 0;
    return answer === 'yes' ? 'held' : isKnown ? [] : ['untold'];
  }
  const own = table?.entries ?? [];
  if (own.some((entry) => entry.name === name)) return 'held';
  // Code of the file writes it on the exports in a way the table does not read (`this.q = f`).
  if (definitions.typeMembers?.(module, name).some((entry) => entry.static) === true) {
    return ['untold'];
  }
  const wholes = own.filter((entry) => entry.name === WHOLE_MODULE);
  return isClosed ? wholes.flatMap((whole) => wholeSources(ctx, file, whole)) : ['untold'];
}
