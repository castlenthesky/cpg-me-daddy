// C-RESOLVE, what a resolver may ask of the graph, and the records it is answered with; the Python ones are
// in python.ts. src/lookup.ts implements it. Types only; see ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { LookupImportBinding, ModuleExports } from './module-bindings';
import type { LookupPythonClassEntry, LookupPythonClasses } from './python';
import type { LookupTypeArgument, LookupTypeBuiltin } from './ref-site';

/**
 * "Is there a definition here, in a file we actually indexed?" Implemented on the graph side and
 * satisfied structurally. A resolver is handed a lookup, never the graph. It returns the symbol fqn,
 * not an AST node id: a node id is positional and changes on the defining file's next re-parse.
 */
export interface DefinitionLookup {
  /**
   * EXACT (controller decision 193): the fqn the definitions whose point is (row, column) name, when
   * they name exactly one; else undefined (none there, or two fqns: refused). A definition's point is
   * its name token's start; a MODULE's, having none, is 0:0. No enclosing range ever answers.
   */
  symbolAt(filePath: WorkspacePath, row: number, column: number): string | undefined;
  /**
   * A module-level symbol by simple name. The caller must ALREADY have picked the file. A definer
   * marked `import_fallback` is passed over when the file binds the name otherwise at module level
   * (controller decision 166: the try body's import answers). A MEMBER whose `annotation_only` is
   * `true` (`x: int`, no value) binds nothing at run time and is passed over always (controller
   * decision 347f Q2), and so by `definerExported`, `symbolsNamed` and `fallbackNamed` too. So is a
   * METHOD whose `inline` is `true`: a function stored on a property binds no name (BMO-263).
   */
  symbolNamed(filePath: WorkspacePath, name: string): string | undefined;
  /** Whether a symbol node exists for this fqn; an edge to an absent id would hide the bug. */
  hasSymbol(fqn: string): boolean;
  /** Whether this file was parsed into the graph at all: the difference between unresolved and external. */
  isIndexed(filePath: WorkspacePath): boolean;
  /**
   * The file's module-level import bindings, in source order: the `importBinding` of every import
   * site whose IMPORT the file's MODULE declares (compound blocks included); empty for a file not
   * indexed. A resolver follows re-exports through it (controller decision 130). A site marked
   * `importFallback` is left out when a module-level site without the mark binds the same local
   * (controller decision 166).
   */
  importBindings(filePath: WorkspacePath): readonly LookupImportBinding[];
  /**
   * The file's module-level `__all__` (controller decision 134): the names of the last module-level
   * `__all__` MEMBER's `all_names`; `null` when that MEMBER has none (its value is not a literal
   * list or tuple of names); `undefined` when the file has no module-level `__all__` or is not
   * indexed. A resolver reads it to follow a wildcard re-export.
   */
  dunderAll(filePath: WorkspacePath): readonly string[] | null | undefined;
  /**
   * The file's module-level `__all__` when it is exact (controller decision 347f Q3 B, BMO-187, an
   * additive member): `dunderAll(filePath)` when the last module-level `__all__` MEMBER, the one
   * `dunderAll` reads, carries `all_exact: true` and its `all_names` is an array of strings; else
   * `undefined` (no such MEMBER, one not exact, the set does not hold the file). An exact `__all__`
   * is the whole of what `from <file> import *` binds.
   */
  exactDunderAll?(filePath: WorkspacePath): readonly string[] | undefined;
  /**
   * The file's own export table (controller decision 205, an additive member): its extraction's
   * `exports`, the same object; `undefined` when the extraction has none (Python, an ERROR root) or
   * the set does not hold the file.
   */
  moduleExports?(filePath: WorkspacePath): ModuleExports | undefined;
  /**
   * Whether the definer `symbolNamed(filePath, name)` answers with is exported (controller decision
   * 205, an additive member): that node's `exported` property when it is a boolean; `undefined` when
   * it carries none (a MEMBER: stop-list d), when `symbolNamed` answers `undefined`, or when the set
   * does not hold the file. Never another definer of the name than the one `symbolNamed` picks.
   */
  definerExported?(filePath: WorkspacePath, name: string): boolean | undefined;
  /**
   * Whether `fqn` is the SYMBOL of a field of that file whose value is a function written there
   * (loop 13 decision 597, an additive member): some MEMBER of the file DEFINES it, and an inline
   * METHOD of the file with no SYMBOL of its own has that MEMBER's name token. A use of the field is
   * then a use of that function; `false` when the set does not hold the file.
   */
  holdsFunction?(filePath: WorkspacePath, fqn: string): boolean;
  /**
   * Every distinct fqn among the definers `symbolNamed(filePath, name)` chooses among (controller
   * decision 211, an additive member): the file's module-level definers of `name`, the
   * `import_fallback` rule applied (decision 166), in node order of first appearance; `[]` when there
   * are none or the set does not hold the file. Two fqns are two meanings of one name (a TypeScript
   * value and a type: `const X` beside `type X`), so a resolver that must pick one refuses
   * (decision 193's "two fqns: refused").
   */
  symbolsNamed?(filePath: WorkspacePath, name: string): readonly string[];
  /**
   * The import fallback `symbolNamed` passed over (controller decision 315, an additive member):
   * among the file's module-level definers of `name` whose `import_fallback` is `true`, the last
   * in node order, when `symbolNamed` passes it over because a module-level import site without
   * `importFallback` binds `name` (decision 166: the try body's import) and no module-level definer
   * without `import_fallback` does; its fqn when it is a METHOD or a TYPE_DECL (a def or a class),
   * else `undefined` (an assignment such as `a2b = None` is never answered). `undefined` too when
   * there is no such definer or the set does not hold the file.
   */
  fallbackNamed?(filePath: WorkspacePath, name: string): string | undefined;
  /**
   * The SYMBOLs of the file's IMPORT FALLBACKS (loop 15 decision 736, an additive member): that of each def
   * and class, at any depth, whose `import_fallback` is `true`, unless a def or class without the mark and
   * with the same SYMBOL stands after it; each once, in node order. Given `reader`, a place in that file,
   * without the SYMBOLs of those whose statement holds the place: what runs there runs because the import
   * failed. `[]` when the set does not hold the file.
   * A name that the arms of an `if`/`else` bind differently is not marked, so it is not here, certain or not.
   */
  importFallbacks?(
    filePath: WorkspacePath,
    reader?: { readonly row: number; readonly column: number },
  ): readonly string[];
  /**
   * The member declarations named `name` that the type whose SYMBOL is `typeFqn` declares itself
   * (BMO-229 R1a, controller decisions 378 and 379, an additive member): every entry of every
   * file's `typeMembers` channel (C-EXTRACT) whose `typeFqn` is `typeFqn` and whose `name` is
   * `name`, in (file path, channel) order, without its `typeFqn`. `[]` when there is none: a type
   * no file declares, a type alias or an enum (no channel entries), a member only a base declares.
   * `typeFqn` is also the SYMBOL of an object, a function or a MODULE whose members code writes, or
   * `*` for the names written on an object no file tells and the paths of copied modules (BMO-263), and
   * `C#=` and `*=` for what a JavaScript class's fields hold (BMO-268, decision 520): the name there is the
   * field's, or `*` for any. `C#:` and `typedefOwner(path, T)` (@cpg/model) hold what JSDoc comments type: a field of a
   * JavaScript class, and a property of a `@typedef` (issue 125). The owners of C-EXTRACT's CONSTRUCTOR USES (BMO-272, decision 530) are no
   * SYMBOL either.
   */
  typeMembers?(typeFqn: string, name: string): readonly LookupTypeMember[];
  /**
   * The declared return types of the declarations whose SYMBOL is `fqn` (BMO-229 R1c, controller
   * decision 411, an additive member): every entry of every file's `returnTypes` channel
   * (C-EXTRACT) whose `fqn` is `fqn`, in (file path, channel) order, each with that file's path and
   * without its `fqn`. `[]` when there is none: an fqn no file declares, an accessor, a property.
   */
  declaredReturns?(fqn: string): readonly LookupDeclaredReturn[];
  /**
   * The `extends` bases of the type whose SYMBOL is `typeFqn` (BMO-229 R1f, controller decision
   * 419, an additive member): every entry of every file's `typeBases` channel (C-EXTRACT) whose
   * `typeFqn` is `typeFqn`, in (file path, channel) order, each with that file's path (where its
   * base names are written, decision 394) and without its `typeFqn`. Several entries come from
   * declaration merging; a reader unions their bases. `[]` when there is none: a type no file
   * declares, a type with no `extends`, a type declared below the top level.
   */
  typeBases?(typeFqn: string): readonly LookupTypeBases[];
  /**
   * What the workspace's augmentation blocks claim about the member name `name` (BMO-237,
   * controller decisions 423 and 427, an additive member), read over every file of the set and
   * every AMBIENT declaration file createDefinitionLookup is given (decision 428: a source `.d.ts`
   * the walker excludes only by its default `.d.ts` exclude, read for its augmentation channel alone):
   * `named` when some file's `augmentation.names` (C-EXTRACT FileAugmentation) holds `name`;
   * `carried` when some file's augmentation `carries`, or some file is a JAVASCRIPT CLASSIC SCRIPT;
   * `merged` when some file's augmentation `merges`, or some file is a JavaScript classic script. A
   * JavaScript classic script here is a file tsc reads as one: its path ends `.js` or `.jsx` (never `.mjs`
   * or `.cjs`), `importBindings` holds no element for it, and its `moduleExports` is undefined or a
   * complete table with no entries (its top-level names are globals tsc reaches through
   * `document.defaultView`). All three false when no file holds an augmentation and none is such a
   * script. ts-path refuses an external-root answer when `named` or `carried`, and a built-in answer
   * when `named` or `merged`; a lookup without this member never refuses (decision 427 Q3), and
   * createDefinitionLookup and the watch's ReadRecorder always have it.
   */
  augmented?(name: string): LookupAugmentation;
  /**
   * The class statements of the Python file `filePath` (BMO-244 part 1, controller decisions 432 and
   * 437, an additive member): its extraction's `pythonClasses` channel (C-EXTRACT), the same object;
   * undefined when the set does not hold the file or its extraction has none (another grammar, an
   * ERROR root, no class statement and no rename). Path-keyed, so the watch's ReadRecorder records
   * it like `importBindings`.
   */
  pythonClasses?(filePath: WorkspacePath): LookupPythonClasses | undefined;
  /**
   * The class statements that may derive from a class named `name`, or take it as their metaclass
   * (BMO-244 part 2, controller decisions 437 and 457, an additive member): each class entry of the
   * `pythonClasses` channel of every file the set holds (at any depth: any `container`) that has a
   * base, or a metaclass, whose `parts` has `name` as its LAST element, and each entry that is
   * `damaged` (a reader trusts no field of a damaged entry, so it may name anything), whatever it
   * names; each entry once, as `{ filePath, pythonClass }` with the entry itself (the same object), in
   * (file path, channel) order. `[]` when there is none. A base or metaclass without `parts` names
   * nothing. Name-keyed: the watch's ReadRecorder records it under `[method, name]`, the file being
   * resolved's own answers included, and a link that reads it never reads a class's `position`.
   */
  pythonSubclassCandidates?(name: string): readonly LookupPythonClassEntry[];
  /**
   * The local names a renamed `from` import gives `name` (BMO-244 part 2, decision 437's name guard, an
   * additive member): the `local` of every `renames` entry, of the `pythonClasses` channel of every
   * file the set holds, whose `imported` is `name`; each distinct local once, in order of first
   * appearance in (file path, channel) order. `[]` when there is none. Name-keyed and recorded like
   * pythonSubclassCandidates.
   */
  pythonAliases?(name: string): readonly string[];
}

/** The workspace's augmentation claims about one member name (DefinitionLookup.augmented, BMO-237). */
export interface LookupAugmentation {
  /** Some file's augmentation declares the name. */
  readonly named: boolean;
  /** Some file's augmentation carries, or some file is a JavaScript classic script. */
  readonly carried: boolean;
  /** Some file's augmentation merges, or some file is a JavaScript classic script. */
  readonly merged: boolean;
}

/** One type's `extends` bases, as DefinitionLookup.typeBases gives it (C-EXTRACT TypeBases). */
export interface LookupTypeBases {
  /** The file whose `typeBases` holds the entry: where its base names are written. */
  readonly filePath: WorkspacePath;
  readonly bases: readonly string[];
  readonly complete: boolean;
}

/** One declaration's declared return, as DefinitionLookup.declaredReturns gives it (C-EXTRACT DeclaredReturn). */
export interface LookupDeclaredReturn {
  /** The file whose `returnTypes` holds the entry: where its `returnType` is written. */
  readonly filePath: WorkspacePath;
  readonly returnType?: string;
  readonly returnBuiltin?: LookupTypeBuiltin;
  /** Controller decision 533: the type arguments of the built-in the return names (C-EXTRACT DeclaredReturn). */
  readonly returnTypeArgs?: readonly LookupTypeArgument[];
}

/** One member declaration, as DefinitionLookup.typeMembers gives it (C-EXTRACT TypeMember). */
export interface LookupTypeMember {
  readonly name: string;
  readonly kind: 'method' | 'property' | 'accessor';
  readonly static: boolean;
  readonly fqn?: string;
  /**
   * BMO-229 R1d: the file whose `typeMembers` holds the entry, where its `type` and `elementType` are
   * written (decision 394).
   */
  readonly filePath: WorkspacePath;
  /** C-EXTRACT TypeMember.type, when the entry has one. */
  readonly type?: string;
  /** C-EXTRACT TypeMember.typeBuiltin, when the entry has one. */
  readonly typeBuiltin?: LookupTypeBuiltin;
  /** C-EXTRACT TypeMember.elementType, when the entry has one. */
  readonly elementType?: string;
  /** C-EXTRACT TypeMember.elementBuiltin, when the entry has one. */
  readonly elementBuiltin?: LookupTypeBuiltin;
  /** C-EXTRACT TypeMember.nullable, when the entry has it. */
  readonly nullable?: true;
  /** C-EXTRACT TypeMember.overwritten, when the entry has it. */
  readonly overwritten?: true;
  /** C-EXTRACT TypeMember.thisGuard, when the entry has it. */
  readonly thisGuard?: true;
  /** C-EXTRACT TypeMember.certain, when the entry has it. */
  readonly certain?: true;
  /** C-EXTRACT TypeMember.settled, when the entry has it. */
  readonly settled?: true;
  /** C-EXTRACT TypeMember.path, when the entry has one. */
  readonly path?: readonly string[];
  /** C-EXTRACT TypeMember.named, when the entry has it. */
  readonly named?: true;
  /** C-EXTRACT TypeMember.by, when the entry has one. */
  readonly by?: string;
  /** C-EXTRACT TypeMember.module, when the entry has one. */
  readonly module?: string;
  /** C-EXTRACT TypeMember.open, when the entry has it. */
  readonly open?: true;
}
