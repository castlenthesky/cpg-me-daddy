// C-RESOLVE, the names a module binds by import and gives by export. Types only; see ../contract.ts.

/** One bound name of an import statement. */
export interface ImportBindingRef {
  /** Dotted module path as written, leading dots stripped (empty for a bare relative import). */
  readonly module: string;
  /** Leading-dot count of a Python relative import; 0 for absolute and for TS/JS. */
  readonly relativeDepth: number;
  /** The name as the target module spells it; `*` for a wildcard; absent for a whole-module import. */
  readonly imported?: string;
  /** The name bound in the importing file. */
  readonly local: string;
  /**
   * Only on a binding of a TypeScript `export ... from` statement (controller decision 205): the
   * file exports it under `local` and binds no name in its own scope.
   */
  readonly reexport?: true;
}

/**
 * An import binding as `DefinitionLookup.importBindings` hands it on: the site's `importBinding`,
 * plus `aliased: true` copied from the site's own `aliased` when it is set (a whole-module binding
 * written with `as`, `import a.b as c`; controller decisions 278, 305 B). At a re-export hop an
 * unaliased `import a.b` binds `a`, an aliased one the module a.b. A site's `importBinding` itself
 * never carries it (it is the extractor's shape).
 */
export interface LookupImportBinding extends ImportBindingRef {
  readonly aliased?: true;
}

/**
 * One name a module exports by a statement of its own, not by `export ... from` (controller decision
 * 205; C-EXTRACT's ModuleExport): `name` is what an importer writes (`default` for a default export),
 * `local` the module-level name it exports (a class expression's as `typeNameIn` gives it, loop 13 decision
 * 617); absent for `export default <expression>`. `fqn`,
 * `module` and `imported` are a CommonJS file's (BMO-267), as C-EXTRACT gives them. `typeOnlyNamespace`: `local`
 * is a namespace of types alone, which has no node (loop 13 decision 642).
 */
export interface ModuleExport {
  readonly name: string;
  readonly local?: string;
  readonly fqn?: string;
  readonly module?: string;
  readonly imported?: string;
  readonly typeOnlyNamespace?: true;
}

/**
 * A module's own exports (controller decision 205; C-EXTRACT's ModuleExports): `entries` in source
 * order, `complete` false when a statement the extractor could not read may export a name it lacks;
 * `commonJs` when they are what a CommonJS file stores on `module.exports` (BMO-267).
 */
export interface ModuleExports {
  readonly entries: readonly ModuleExport[];
  readonly complete: boolean;
  readonly commonJs?: true;
}
