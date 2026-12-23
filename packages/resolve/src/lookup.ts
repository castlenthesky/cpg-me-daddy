// REAL (U6c.1a): the DefinitionLookup over a sealed set, the symbol index a resolver is handed at
// open() and applyResolutions reads. Built only from a sealed set: every file is extracted first.
import type { ExtractedFileSet, FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type {
  LookupDeclaredReturn,
  LookupImportBinding,
  LookupPythonClassEntry,
  LookupTypeBases,
  LookupTypeMember,
  ModuleExports,
} from './contract';
import type { WorkspaceDefinitions } from './definition-index';

const pointKey = (row: number, column: number): string => `${String(row)}:${String(column)}`;

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/**
 * Reads only the set: no file, no fqn parsing, no name rebuilt into an fqn.
 *
 * - `hasSymbol(fqn)`: some file's `symbols` channel holds that fqn.
 * - `isIndexed(path)`: the set has a file at that path.
 * - A file's DEFINERS are its nodes that are the `from` (by id) of one of its DEFINES edges; each
 *   names that edge's `to` fqn.
 * - `symbolAt(path, row, column)`: EXACT (controller decision 193). A definer's point is its
 *   `nameRange`'s start `(startRow, startColumn)`; a MODULE with no `nameRange` has `(0, 0)`; any
 *   other definer without a `nameRange` has no point. Collect the distinct fqns of the file's
 *   definers whose point equals `(row, column)`: when there is exactly one, return it; otherwise
 *   (none, or two or more distinct fqns — e.g. a first-line name token at `0:0` beside the MODULE)
 *   return `undefined`. No enclosing range ever answers.
 * - `symbolNamed(path, name)`: in that file, the fqn of the definer that a DECLARES edge from the
 *   file's MODULE points at and whose `name` property equals `name`; a node whose `annotation_only` property is
 *   `true` binds nothing, so it is never such a definer, here or in `definerExported`, `symbolsNamed`
 *   and `fallbackNamed` (controller decision 347f Q2), and neither is a METHOD whose `inline` is `true`
 *   (a function stored on a property binds no name, BMO-263); the last such in node order
 *   (a later module-level binding of a name replaces an earlier one); else undefined. A definer
 *   whose `import_fallback` property is `true` is passed over when the file has a module-level
 *   binding of `name` that is not a fallback: a definer as above without that property, or a site
 *   `importBindings` reads (below; before its own filter) whose `importBinding.local` is `name` and
 *   that has no `importFallback` (controller decision 166: the try body's import answers).
 * - `importBindings(path)`: the `importBinding` of every ref site of that file (in the file's own
 *   `refSites` order, not the set's id-sorted `refSites`) whose `kind` is `import`, which has an
 *   `importBinding`, and whose `nodeId` is an IMPORT that a DECLARES edge from the file's MODULE
 *   points at (controller decision 130); `[]` when there are none. Of those, a site with
 *   `importFallback: true` is left out when another of them without it has the same
 *   `importBinding.local` (controller decision 166).
 * - `dunderAll(path)`: for that file, the last node in node order whose label is MEMBER, whose
 *   `name` property is `__all__`, and that a DECLARES edge from the file's MODULE points at: its
 *   `all_names` property when that is an array of strings, else `null`; `undefined` when there is
 *   no such MEMBER (controller decision 134).
 * - `exactDunderAll(path)` (controller decision 347f Q3 B): the `all_names` of the very MEMBER
 *   `dunderAll` reads when its `all_exact` property is `true` and `all_names` is an array of strings
 *   (`[]` counts); else `undefined`.
 * - `moduleExports(path)` (controller decision 205): that file's `exports`, the same object;
 *   `undefined` when it has none.
 * - `definerExported(path, name)` (controller decision 205): the `exported` property of the very
 *   definer whose fqn `symbolNamed(path, name)` returns (the same last-in-node-order and
 *   `import_fallback` rules), when that property is a boolean; else `undefined` (no such definer, or
 *   one without a boolean `exported`, as a MEMBER).
 * - `typeMembers(typeFqn, name)` (BMO-229 R1a, decisions 378 and 379): the entries of every file's
 *   `typeMembers` channel with that `typeFqn` and `name`, in (file path, channel) order, each as
 *   `{ name, kind, static }` plus `fqn` when the entry has one; `[]` when there is none.
 * - `declaredReturns(fqn)` (BMO-229 R1c, decision 411): the entries of every file's `returnTypes`
 *   channel with that `fqn`, in (file path, channel) order, each as `{ filePath }` (the file whose
 *   channel holds it) plus `returnType`, `returnBuiltin` and `returnTypeArgs` when the entry has them; `[]` when there
 *   is none.
 * - `typeBases(typeFqn)` (BMO-229 R1f, decision 419): the entries of every file's `typeBases`
 *   channel with that `typeFqn`, in (file path, channel) order, each as `{ filePath, bases,
 *   complete }`; `[]` when there is none.
 * - `augmented(name)` (BMO-237, decisions 423 and 427): DefinitionLookup.augmented's three flags,
 *   read over every file of the set (each file's `augmentation` channel, and whether it is a
 *   JavaScript classic script) and over every entry of `ambient` (decision 428: the augmentation
 *   channel of each AMBIENT declaration file, a source `.d.ts` the walker excludes only by its
 *   default `.d.ts` exclude; never a file of the set, never indexed, resolved or written): its names
 *   join `named`, its `carries` and `merges` OR into `carried` and `merged`. Absent, nothing is added.
 * - `pythonClasses(path)` (BMO-244 part 1, decisions 432 and 437): the file's `pythonClasses`
 *   channel, the same object; `undefined` when the file has none.
 * - `pythonSubclassCandidates(name)` and `pythonAliases(name)` (BMO-244 part 2, decisions 437 and
 *   457): read over every file's `pythonClasses` channel, as contract.ts states each.
 * - A path the set does not hold answers undefined / false / [] everywhere.
 *
 * WorkspaceDefinitions' two members are the pass's own, not a link's: they are no recorded reads.
 */
export function createDefinitionLookup(
  set: ExtractedFileSet,
  ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>,
): WorkspaceDefinitions {
  const symbols = new Set<string>();
  const returnsByFqn = new Map<string, LookupDeclaredReturn[]>();
  const typeMembersByType = new Map<string, Map<string, LookupTypeMember[]>>();
  const basesByType = new Map<string, LookupTypeBases[]>();
  const byFile = new Map<
    WorkspacePath,
    {
      points: Map<string, string | null>;
      named: Map<string, { fqn: string; exported: boolean | undefined }>;
      namedSymbols: Map<string, readonly string[]>;
      fallbackNamed: Map<string, string>;
      importBindings: readonly LookupImportBinding[];
      dunderAll: readonly string[] | null | undefined;
      exactDunderAll: readonly string[] | undefined;
      moduleExports: ModuleExports | undefined;
      functionFields: ReadonlySet<string>;
    }
  >();

  const augmentedNames = new Set<string>();
  let anyCarries = false;
  let anyMerges = false;
  let anyScript = false;
  // REAL (BMO-237, decision 428): each ambient declaration file's channel joins the same three flags.
  for (const channel of ambient?.values() ?? []) {
    for (const n of channel.names) augmentedNames.add(n);
    anyCarries ||= channel.carries;
    anyMerges ||= channel.merges;
  }

  for (const [path, file] of set.files) {
    for (const sym of file.symbols) symbols.add(sym.fqn);
    if (file.augmentation !== undefined) {
      for (const n of file.augmentation.names) augmentedNames.add(n);
      anyCarries ||= file.augmentation.carries;
      anyMerges ||= file.augmentation.merges;
    }
    for (const member of file.typeMembers ?? []) {
      let byName = typeMembersByType.get(member.typeFqn);
      if (byName === undefined) {
        byName = new Map();
        typeMembersByType.set(member.typeFqn, byName);
      }
      let list = byName.get(member.name);
      if (list === undefined) {
        list = [];
        byName.set(member.name, list);
      }
      list.push({
        name: member.name,
        kind: member.kind,
        static: member.static,
        ...(member.fqn !== undefined ? { fqn: member.fqn } : {}),
        filePath: path,
        ...(member.type !== undefined ? { type: member.type } : {}),
        ...(member.typeBuiltin !== undefined ? { typeBuiltin: member.typeBuiltin } : {}),
        ...(member.elementType !== undefined ? { elementType: member.elementType } : {}),
        ...(member.elementBuiltin !== undefined ? { elementBuiltin: member.elementBuiltin } : {}),
        ...(member.nullable === true ? { nullable: true as const } : {}),
        ...(member.overwritten === true ? { overwritten: true as const } : {}),
        ...(member.thisGuard === true ? { thisGuard: true as const } : {}),
        ...(member.certain === true ? { certain: true as const } : {}),
        ...(member.settled === true ? { settled: true as const } : {}),
        ...(member.path !== undefined ? { path: member.path } : {}),
        ...(member.named === true ? { named: true as const } : {}),
        ...(member.by !== undefined ? { by: member.by } : {}),
        ...(member.module !== undefined ? { module: member.module } : {}),
        ...(member.open === true ? { open: true as const } : {}),
      });
    }
    for (const entry of file.typeBases ?? []) {
      const list = basesByType.get(entry.typeFqn) ?? [];
      list.push({ filePath: path, bases: entry.bases, complete: entry.complete });
      basesByType.set(entry.typeFqn, list);
    }
    for (const entry of file.returnTypes ?? []) {
      const list = returnsByFqn.get(entry.fqn) ?? [];
      list.push({
        filePath: path,
        ...(entry.returnType !== undefined ? { returnType: entry.returnType } : {}),
        ...(entry.returnBuiltin !== undefined ? { returnBuiltin: entry.returnBuiltin } : {}),
        ...(entry.returnTypeArgs !== undefined ? { returnTypeArgs: entry.returnTypeArgs } : {}),
      });
      returnsByFqn.set(entry.fqn, list);
    }
    const modules = new Set(file.nodes.filter((n) => n.label === 'MODULE').map((n) => n.id));
    const defined = new Map<string, string>();
    const declared = new Set<string>();
    for (const e of file.edges) {
      if (e.from.by !== 'id') continue;
      if (e.type === 'DEFINES' && e.to.by === 'fqn') defined.set(e.from.key, e.to.key);
      else if (e.type === 'DECLARES' && e.to.by === 'id' && modules.has(e.from.key))
        declared.add(e.to.key);
    }
    const points = new Map<string, string | null>();
    const moduleDefiners: {
      name: string;
      fqn: string;
      fallback: boolean;
      callable: boolean;
      exported: boolean | undefined;
    }[] = [];
    const moduleImports = new Set<string>();
    const fields: (readonly [point: string, fqn: string])[] = [];
    const inlineNames = new Set<string>();
    let dunderAll: readonly string[] | null | undefined;
    let exactDunderAll: readonly string[] | undefined;
    for (const node of file.nodes) {
      if (node.label === 'IMPORT' && declared.has(node.id)) moduleImports.add(node.id);
      if (
        node.label === 'MEMBER' &&
        declared.has(node.id) &&
        node.properties['name'] === '__all__'
      ) {
        const raw = node.properties['all_names'];
        dunderAll = isStringArray(raw) ? raw : null;
        exactDunderAll =
          node.properties['all_exact'] === true ? (dunderAll ?? undefined) : undefined;
      }
      const fqn = defined.get(node.id);
      if (node.nameRange !== undefined && (node.label === 'MEMBER' || fqn === undefined)) {
        const { startRow, startColumn } = node.nameRange;
        if (node.label === 'MEMBER' && fqn !== undefined) {
          fields.push([pointKey(startRow, startColumn), fqn]);
        } else if (node.label === 'METHOD' && node.properties['inline'] === true) {
          inlineNames.add(pointKey(startRow, startColumn));
        }
      }
      if (fqn === undefined) continue;
      const point =
        node.nameRange !== undefined
          ? pointKey(node.nameRange.startRow, node.nameRange.startColumn)
          : node.label === 'MODULE'
            ? pointKey(0, 0)
            : undefined;
      if (point !== undefined) {
        const seen = points.get(point);
        if (seen === undefined) points.set(point, fqn);
        else if (seen !== fqn) points.set(point, null);
      }
      const name = node.properties['name'];
      if (
        declared.has(node.id) &&
        typeof name === 'string' &&
        node.properties['annotation_only'] !== true &&
        // An assigned function's SYMBOL binds no name of the module (BMO-263).
        node.properties['inline'] !== true
      ) {
        const exportedProp = node.properties['exported'];
        moduleDefiners.push({
          name,
          fqn,
          fallback: node.properties['import_fallback'] === true,
          callable: node.label === 'METHOD' || node.label === 'TYPE_DECL',
          exported: typeof exportedProp === 'boolean' ? exportedProp : undefined,
        });
      }
    }
    const moduleImportSites: { binding: LookupImportBinding; fallback: boolean }[] = [];
    for (const site of file.refSites) {
      if (
        site.kind === 'import' &&
        site.importBinding !== undefined &&
        moduleImports.has(site.nodeId)
      ) {
        moduleImportSites.push({
          binding:
            site.aliased === true ? { ...site.importBinding, aliased: true } : site.importBinding,
          fallback: site.importFallback === true,
        });
      }
    }
    // A non-fallback module-level binding: an unmarked definer, or an unmarked import site
    // importBindings reads before its own filter (decision 166).
    const plainDefiners = new Set<string>();
    for (const definer of moduleDefiners) {
      if (!definer.fallback) plainDefiners.add(definer.name);
    }
    const plainImports = new Set<string>();
    for (const site of moduleImportSites) {
      if (!site.fallback) plainImports.add(site.binding.local);
    }
    const named = new Map<string, { fqn: string; exported: boolean | undefined }>();
    const namedSymbols = new Map<string, string[]>();
    const fallbackNamed = new Map<string, string>();
    for (const definer of moduleDefiners) {
      if (definer.fallback && (plainDefiners.has(definer.name) || plainImports.has(definer.name))) {
        if (!plainDefiners.has(definer.name)) {
          if (definer.callable) fallbackNamed.set(definer.name, definer.fqn);
          else fallbackNamed.delete(definer.name);
        }
        continue;
      }
      named.set(definer.name, { fqn: definer.fqn, exported: definer.exported });
      const list = namedSymbols.get(definer.name);
      if (list === undefined) {
        namedSymbols.set(definer.name, [definer.fqn]);
      } else if (!list.includes(definer.fqn)) {
        list.push(definer.fqn);
      }
    }
    const importBindings = moduleImportSites
      .filter((site) => !(site.fallback && plainImports.has(site.binding.local)))
      .map((site) => site.binding);
    // A JavaScript classic script, as tsc reads it: its top-level declarations are globals.
    if (
      (path.endsWith('.js') || path.endsWith('.jsx')) &&
      importBindings.length === 0 &&
      (file.exports === undefined || (file.exports.complete && file.exports.entries.length === 0))
    ) {
      anyScript = true;
    }
    byFile.set(path, {
      points,
      named,
      namedSymbols,
      fallbackNamed,
      importBindings,
      dunderAll,
      exactDunderAll,
      moduleExports: file.exports,
      functionFields: new Set(
        fields.flatMap(([point, fqn]) => (inlineNames.has(point) ? [fqn] : [])),
      ),
    });
  }

  // REAL (BMO-244 part 2): the reverse class indexes, built once over every file's channel.
  const classIndex = new Map<string, number[]>();
  const damagedOrdinals: number[] = [];
  const classEntries: LookupPythonClassEntry[] = [];
  const aliasesByImported = new Map<string, string[]>();
  for (const [path, file] of set.files) {
    for (const pythonClass of file.pythonClasses?.classes ?? []) {
      const ordinal = classEntries.length;
      classEntries.push({ filePath: path, pythonClass });
      if (pythonClass.damaged === true) damagedOrdinals.push(ordinal);
      const named = new Set<string>();
      for (const base of [...pythonClass.bases, pythonClass.metaclass]) {
        const last = base?.parts?.at(-1);
        if (last !== undefined) named.add(last);
      }
      for (const name of named) {
        const list = classIndex.get(name);
        if (list === undefined) classIndex.set(name, [ordinal]);
        else list.push(ordinal);
      }
    }
    for (const rename of file.pythonClasses?.renames ?? []) {
      const list = aliasesByImported.get(rename.imported);
      if (list === undefined) aliasesByImported.set(rename.imported, [rename.local]);
      else if (!list.includes(rename.local)) list.push(rename.local);
    }
  }
  const subclassCandidates = (name: string): readonly LookupPythonClassEntry[] => {
    const named = classIndex.get(name);
    if (named === undefined && damagedOrdinals.length === 0) return [];
    const ordinals = new Set([...(named ?? []), ...damagedOrdinals]);
    return [...ordinals]
      .toSorted((a, b) => a - b)
      .flatMap((ordinal) => classEntries[ordinal] ?? []);
  };

  return {
    symbolAt: (filePath, row, column) =>
      byFile.get(filePath)?.points.get(pointKey(row, column)) ?? undefined,
    symbolNamed: (filePath, name) => byFile.get(filePath)?.named.get(name)?.fqn,
    hasSymbol: (fqn) => symbols.has(fqn),
    isIndexed: (filePath) => byFile.has(filePath),
    importBindings: (filePath) => byFile.get(filePath)?.importBindings ?? [],
    dunderAll: (filePath) => byFile.get(filePath)?.dunderAll,
    exactDunderAll: (filePath) => byFile.get(filePath)?.exactDunderAll,
    moduleExports: (filePath) => byFile.get(filePath)?.moduleExports,
    pythonClasses: (filePath) => set.files.get(filePath)?.pythonClasses,
    definerExported: (filePath, name) => byFile.get(filePath)?.named.get(name)?.exported,
    holdsFunction: (filePath, fqn) => byFile.get(filePath)?.functionFields.has(fqn) === true,
    symbolsNamed: (filePath, name) => byFile.get(filePath)?.namedSymbols.get(name) ?? [],
    fallbackNamed: (filePath, name) => byFile.get(filePath)?.fallbackNamed.get(name),
    typeMembers: (typeFqn, name) => typeMembersByType.get(typeFqn)?.get(name) ?? [],
    declaredReturns: (fqn) => returnsByFqn.get(fqn) ?? [],
    typeBases: (typeFqn) => basesByType.get(typeFqn) ?? [],
    augmented: (name) => ({
      named: augmentedNames.has(name),
      carried: anyCarries || anyScript,
      merged: anyMerges || anyScript,
    }),
    pythonSubclassCandidates: subclassCandidates,
    pythonAliases: (name) => aliasesByImported.get(name) ?? [],
    // SEAT (loop 13 decision 606): both.
    definerOf: () => {
      throw new Error('SEAT: definerOf');
    },
    isHeldOutside: () => {
      throw new Error('SEAT: isHeldOutside');
    },
  };
}
