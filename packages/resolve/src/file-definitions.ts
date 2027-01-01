// What a DefinitionLookup answers about one file from that file's extraction alone: its definers' points,
// its module-level names, its import bindings and its `__all__`. createDefinitionLookup's doc comment
// (lookup.ts) is the specification.
import type { ExtractedFile, NodeElement } from '@cpg/extract';
import { makeSymbolFqn, typeNameIn, type SourceRange } from '@cpg/model';
import type { LookupImportBinding } from './contract';

export interface FileDefinitions {
  /** Each definer's point, to its fqn; null when two fqns share it. */
  readonly points: ReadonlyMap<string, string | null>;
  readonly named: ReadonlyMap<string, { readonly fqn: string; readonly exported?: boolean }>;
  readonly namedSymbols: ReadonlyMap<string, readonly string[]>;
  readonly fallbackNamed: ReadonlyMap<string, string>;
  /** The SYMBOL of each def and class that stands in for an import that failed, to their statements. */
  readonly importFallbacks: ReadonlyMap<string, readonly SourceRange[]>;
  readonly importBindings: readonly LookupImportBinding[];
  readonly dunderAll: readonly string[] | null | undefined;
  readonly exactDunderAll: readonly string[] | undefined;
  /** The fqns of the fields whose value is a function written there. */
  readonly functionFields: ReadonlySet<string>;
}

export const pointKey = (row: number, column: number): string => `${String(row)}:${String(column)}`;

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/** What the file's edges say of its nodes, by node id. */
interface NodeRoles {
  /** The fqn each definer DEFINES. */
  readonly defined: ReadonlyMap<string, string>;
  /** The nodes a MODULE of the file DECLARES. */
  readonly declared: ReadonlySet<string>;
}

function nodeRoles(file: ExtractedFile): NodeRoles {
  const modules = new Set<string>();
  for (const node of file.nodes) if (node.label === 'MODULE') modules.add(node.id);
  const defined = new Map<string, string>();
  const declared = new Set<string>();
  for (const { type, from, to } of file.edges) {
    if (from.by !== 'id') continue;
    if (type === 'DEFINES' && to.by === 'fqn') defined.set(from.key, to.key);
    else if (type === 'DECLARES' && to.by === 'id' && modules.has(from.key)) declared.add(to.key);
  }
  return { defined, declared };
}

/** The point a definer answers at; undefined for one with no name token, a MODULE apart. */
function pointOf({ label, nameRange }: NodeElement): string | undefined {
  if (nameRange !== undefined) return pointKey(nameRange.startRow, nameRange.startColumn);
  return label === 'MODULE' ? pointKey(0, 0) : undefined;
}

function pointsOf(file: ExtractedFile, { defined }: NodeRoles): Map<string, string | null> {
  const points = new Map<string, string | null>();
  for (const node of file.nodes) {
    const fqn = defined.get(node.id);
    const point = fqn === undefined ? undefined : pointOf(node);
    if (fqn === undefined || point === undefined) continue;
    const seen = points.get(point);
    if (seen === undefined) points.set(point, fqn);
    else if (seen !== fqn) points.set(point, null);
  }
  return points;
}

/** The fields whose name token is that of an inline METHOD with no SYMBOL of its own. */
function functionFieldsOf(file: ExtractedFile, { defined }: NodeRoles): Set<string> {
  const fields: (readonly [point: string, fqn: string])[] = [];
  const inlineNames = new Set<string>();
  for (const { id, label, nameRange, properties } of file.nodes) {
    if (nameRange === undefined) continue;
    const fqn = defined.get(id);
    const point = pointKey(nameRange.startRow, nameRange.startColumn);
    if (label === 'MEMBER' && fqn !== undefined) fields.push([point, fqn]);
    else if (label === 'METHOD' && fqn === undefined && properties['inline'] === true) {
      inlineNames.add(point);
    }
  }
  return new Set(fields.flatMap(([point, fqn]) => (inlineNames.has(point) ? [fqn] : [])));
}

/**
 * Each SYMBOL whose def or class is marked `import_fallback`, to the statements of those marked, in node
 * order. One without the mark takes the place of those before it: it is bound whatever became of the import.
 */
function importFallbacksOf(
  file: ExtractedFile,
  { defined }: NodeRoles,
): ReadonlyMap<string, readonly SourceRange[]> {
  const fallbacks = new Map<string, readonly SourceRange[]>();
  for (const { id, label, range, properties } of file.nodes) {
    const fqn = defined.get(id);
    if (fqn === undefined || (label !== 'METHOD' && label !== 'TYPE_DECL')) continue;
    if (properties['import_fallback'] === true)
      fallbacks.set(fqn, [...(fallbacks.get(fqn) ?? []), range]);
    else fallbacks.delete(fqn);
  }
  return fallbacks;
}

/** The last module-level `__all__`, and the same when it is exact. */
function dunderAllOf(
  file: ExtractedFile,
  { declared }: NodeRoles,
): Pick<FileDefinitions, 'dunderAll' | 'exactDunderAll'> {
  const last = file.nodes.findLast(
    ({ id, label, properties }) =>
      label === 'MEMBER' && properties['name'] === '__all__' && declared.has(id),
  );
  if (last === undefined) return { dunderAll: undefined, exactDunderAll: undefined };
  const names = last.properties['all_names'];
  if (!isStringArray(names)) return { dunderAll: null, exactDunderAll: undefined };
  return {
    dunderAll: names,
    exactDunderAll: last.properties['all_exact'] === true ? names : undefined,
  };
}

/** One module-level definer of a name. */
interface ModuleDefiner {
  readonly name: string;
  readonly fqn: string;
  readonly isFallback: boolean;
  readonly isCallable: boolean;
  readonly exported: boolean | undefined;
}

function moduleDefinersOf(
  file: ExtractedFile,
  { defined, declared }: NodeRoles,
): readonly ModuleDefiner[] {
  const definers: ModuleDefiner[] = [];
  const moduleFqn = makeSymbolFqn({ form: 'local', path: file.path, descriptors: [] });
  for (const { id, label, properties } of file.nodes) {
    const fqn = defined.get(id);
    const { name, exported } = properties;
    if (
      fqn === undefined ||
      !declared.has(id) ||
      typeof name !== 'string' ||
      properties['annotation_only'] === true ||
      // An assigned function's SYMBOL binds no name of the module (BMO-263).
      properties['inline'] === true
    ) {
      continue;
    }
    definers.push({
      name: typeNameIn(moduleFqn, fqn, name),
      fqn,
      isFallback: properties['import_fallback'] === true,
      isCallable: label === 'METHOD' || label === 'TYPE_DECL',
      exported: typeof exported === 'boolean' ? exported : undefined,
    });
  }
  return definers;
}

interface ModuleImport {
  readonly binding: LookupImportBinding;
  readonly isFallback: boolean;
}

function moduleImportsOf(file: ExtractedFile, { declared }: NodeRoles): readonly ModuleImport[] {
  const moduleImports = new Set<string>();
  for (const { id, label } of file.nodes) {
    if (label === 'IMPORT' && declared.has(id)) moduleImports.add(id);
  }
  const imports: ModuleImport[] = [];
  for (const { kind, importBinding, nodeId, aliased, importFallback } of file.refSites) {
    if (kind !== 'import' || importBinding === undefined || !moduleImports.has(nodeId)) continue;
    imports.push({
      binding: aliased === true ? { ...importBinding, aliased: true } : importBinding,
      isFallback: importFallback === true,
    });
  }
  return imports;
}

/** The names the module binds, a definer marked `import_fallback` passed over (decision 166). */
function namesOf(
  definers: readonly ModuleDefiner[],
  plainImports: ReadonlySet<string>,
): Pick<FileDefinitions, 'named' | 'namedSymbols' | 'fallbackNamed'> {
  const plainDefiners = new Set<string>();
  for (const { name, isFallback } of definers) if (!isFallback) plainDefiners.add(name);
  const named = new Map<string, { fqn: string; exported?: boolean }>();
  const namedSymbols = new Map<string, string[]>();
  const fallbackNamed = new Map<string, string>();
  for (const { name, fqn, isFallback, isCallable, exported } of definers) {
    if (isFallback && plainDefiners.has(name)) continue;
    if (isFallback && plainImports.has(name)) {
      if (isCallable) fallbackNamed.set(name, fqn);
      else fallbackNamed.delete(name);
      continue;
    }
    named.set(name, { fqn, ...(exported === undefined ? {} : { exported }) });
    const fqns = namedSymbols.get(name);
    if (fqns === undefined) namedSymbols.set(name, [fqn]);
    else if (!fqns.includes(fqn)) fqns.push(fqn);
  }
  return { named, namedSymbols, fallbackNamed };
}

export function fileDefinitions(file: ExtractedFile): FileDefinitions {
  const roles = nodeRoles(file);
  const imports = moduleImportsOf(file, roles);
  const plainImports = new Set<string>();
  for (const { binding, isFallback } of imports) if (!isFallback) plainImports.add(binding.local);
  return {
    points: pointsOf(file, roles),
    ...namesOf(moduleDefinersOf(file, roles), plainImports),
    importFallbacks: importFallbacksOf(file, roles),
    importBindings: imports
      .filter(({ binding, isFallback }) => !(isFallback && plainImports.has(binding.local)))
      .map(({ binding }) => binding),
    ...dunderAllOf(file, roles),
    functionFields: functionFieldsOf(file, roles),
  };
}
