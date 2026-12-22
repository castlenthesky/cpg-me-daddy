// What a file's import bindings and export table say of a name: which bindings bind it, and whether a
// module exports it, its `export *` followed.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup, ImportBindingRef, ModuleExport } from '../contract';
import type { TsProjectConfig } from '../ts-project';
import { findModule } from './find-module';

export const MAX_REEXPORT_HOPS = 5;

/** The export-table entry for what `module.exports` itself is (C-EXTRACT's ModuleExport). */
export const WHOLE_MODULE = 'export=';

type ExportAnswer = 'yes' | 'no' | 'unknown';

/** Whether what a CommonJS file stores as `exports.default`, if anything, is its `module.exports`. */
export function isDefaultWhole(entries: readonly ModuleExport[]): boolean {
  const heldBy = (name: string): ReadonlySet<string> =>
    new Set(
      entries
        .filter((entry) => entry.name === name)
        .map(({ local, fqn, module, imported }) => fqn ?? [module ?? local, imported].join('#')),
    );
  const defaults = heldBy('default');
  const wholes = heldBy(WHOLE_MODULE);
  const isSame = wholes.size === 1 && new Set([...defaults, ...wholes]).size === 1;
  return defaults.size === 0 || (isSame && !wholes.has('#'));
}

export function isPlainBinding(binding: ImportBindingRef): boolean {
  return binding.reexport !== true && binding.imported !== '*';
}

/**
 * Rule 5b (ii): every `importBindings` element without a `reexport` mark whose `local` is `name`
 * binds it, a namespace `*` and a default included. PLAIN excludes `imported === '*'`; this does not.
 */
export function importBindsName(
  definitions: DefinitionLookup,
  filePath: WorkspacePath,
  name: string,
): boolean {
  return definitions
    .importBindings(filePath)
    .some((binding) => binding.reexport !== true && binding.local === name);
}

export function isReexportBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported !== '*';
}

export function isStarBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported === '*';
}

export function exportsName(
  file: WorkspacePath,
  name: string,
  definitions: DefinitionLookup,
  project: TsProjectConfig | undefined,
  asked: Set<WorkspacePath>,
): ExportAnswer {
  if (asked.has(file)) return 'no';
  asked.add(file);
  const table = definitions.moduleExports?.(file);
  if (table === undefined) return 'unknown';
  if (table.entries.some((entry) => entry.name === name)) return 'yes';
  const bindings = definitions.importBindings(file);
  if (bindings.some((binding) => isReexportBinding(binding) && binding.local === name)) {
    return 'yes';
  }
  let sawUnknown = false;
  for (const binding of bindings) {
    if (!isStarBinding(binding)) continue;
    const found = findModule(file, binding.module, definitions, project);
    if (found.kind !== 'found') {
      sawUnknown = true;
      continue;
    }
    const answer = exportsName(found.file, name, definitions, project, asked);
    if (answer === 'yes') return 'yes';
    if (answer === 'unknown') sawUnknown = true;
  }
  return !table.complete || sawUnknown ? 'unknown' : 'no';
}
