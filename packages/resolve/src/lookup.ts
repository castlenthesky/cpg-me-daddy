// REAL (U6c.1a): the DefinitionLookup over a sealed set, the symbol index a resolver is handed at
// open() and applyResolutions reads. Built only from a sealed set: every file is extracted first. The
// answers are DefinitionIndex's (definition-index.ts), which a watch keeps from pass to pass.
import type { ExtractedFileSet, FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { DefinitionIndex, type WorkspaceDefinitions } from './definition-index';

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
  const index = new DefinitionIndex();
  index.setAmbient(ambient);
  for (const file of set.files.values()) index.put(file, () => file);
  return index.lookup;
}
