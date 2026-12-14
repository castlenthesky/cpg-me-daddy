// The TypeScript project configuration a resolver reads as data (U6c.1-ts-config part 1, sprint 87,
// controller decision 214 (a)): the composition root reads the workspace's tsconfig*.json and
// package.json files the walk admitted, and hands the result to the chain's links in their options,
// as python-path gets `sourceRoots`. Types only: no resolver reads a file.

/** A JSON value as `JSON.parse` gives it; an object keeps its keys in source order. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * A piece of configuration the composition root could not read whole: `reason` says which file and
 * why (it failed to parse, its `extends` names a file the workspace does not hold, ...). A resolver
 * makes no claim that rests on it (controller decision 214 (d): unknown configuration is never a
 * claim).
 */
export interface TsConfigUnknown {
  readonly kind: 'unknown';
  readonly reason: string;
  /**
   * Set on a tsconfig.json or jsconfig.json entry whose effective `files` and `include` are empty (a
   * solution-style config: its references govern their own files, so it governs none itself; sprint
   * 9J, controller decision 407). A TypeScript importer reads it as any unknown entry; a JavaScript
   * importer reads it as no config at all (the implicit project, ts-path FIND rule 1).
   */
  readonly governsNoFile?: true;
}

/**
 * One `compilerOptions.paths` setting, read through the extends chain (TypeScript handbook, Modules
 * reference, "paths": "Wildcard substitutions", "Fallbacks", "Relationship to baseUrl").
 * - `base`: the directory each substitution is resolved against: the chain's `baseUrl` when it has
 *   one, else the directory of the tsconfig that declares `paths`.
 * - `entries`: one per pattern, in the declaring object's key order; `pattern` holds at most one `*`,
 *   and so does each of its `substitutions`, which keep the declared order.
 */
export interface TsPathsSetting {
  readonly base: string;
  readonly entries: readonly {
    readonly pattern: string;
    readonly substitutions: readonly string[];
  }[];
}

/**
 * The module-resolution settings of one tsconfig.json through its whole `extends` chain (bases first,
 * each later one overriding, the file itself last; a child's `paths` replaces its base's whole).
 * `baseUrl` is a directory; either is absent when no config of the chain sets it.
 *
 * The output redirect (ts-path SOURCE, sprint 11G): `outDir`, `rootDir` and `declarationDir` are
 * workspace directories, each resolved against the config that sets it, absent when no config of
 * the chain sets one the engine reads. ts-path reads TypeScript's output names backwards: a target
 * that is build output (JavaScript under `outDir`, declarations under `declarationDir` else
 * `outDir`) answers with the one source file that produces it. `composite` (true only) makes the
 * config's directory the common source directory when `rootDir` is absent; `jsxPreserve` (true
 * only) says a `.tsx` source is emitted as `.jsx`, so `.js` output comes from `.ts` alone.
 * `customConditions` are the extra `exports` and `imports` conditions a TypeScript importer
 * matches, present only when the effective moduleResolution reads them.
 */
export interface TsConfigSettings {
  readonly kind: 'tsconfig';
  readonly baseUrl?: string;
  readonly paths?: TsPathsSetting;
  readonly outDir?: string;
  readonly rootDir?: string;
  /** A declaration output's directory, as `outDir` is a JavaScript output's. */
  readonly declarationDir?: string;
  /** `composite` true; its directory is the common source directory. */
  readonly composite?: true;
  /** `jsx` `preserve`, which emits a `.tsx` source as `.jsx`. */
  readonly jsxPreserve?: true;
  /** The conditions TARGET matches beside `types`, `import` and `default`. */
  readonly customConditions?: readonly string[];
}

/**
 * What one dependency a package.json declares links to, as the workspace's package manager links it
 * (sprint W1, BMO-190, controller decision 349; pnpm.io/workspaces "Workspace protocol"):
 * - `workspace`: a `workspace:` spec the engine placed; `dir` is the package directory it links
 *   (a workspace project, or the package.json directory a relative `workspace:` path names).
 * - `missing`: a `workspace:` spec no package the walk read can satisfy (no project of that name, no
 *   satisfying version, no package.json at that path): the manager refuses to install it. `reason`
 *   names the package.json, the dependency and why.
 * - `unread`: a local link the engine does not place (`file:`, `link:`, `portal:`, a `workspace:`
 *   range it does not evaluate, a path outside the workspace, two declarations that disagree, or an
 *   unknown workspace map). `reason` says which.
 * - `remote`: any other spec (a registry range, `catalog:`, `npm:`, git, a URL): not a link into
 *   the workspace.
 */
export type PackageLink =
  | { readonly kind: 'workspace'; readonly dir: string }
  | { readonly kind: 'missing'; readonly reason: string }
  | { readonly kind: 'unread'; readonly reason: string }
  | { readonly kind: 'remote' };

/**
 * The fields of one package.json a resolver reads: `name`, `types`, `typings` and `main` when they
 * are strings (TypeScript ignores another type), `exports` and `imports` as written, when present.
 * `localDependencies` (sprint 87 part 2; `workspace:` since sprint W1): the names its dependency
 * lists install from a local directory (`file:`, `link:`, `portal:`, `workspace:`), when there is
 * one; such a name is never external (C-RESOLVE may_not: external for a definition inside an
 * indexed file). `links` (sprint W1): each name its four dependency lists declare, mapped to what it
 * links to, when it declares one.
 */
export interface PackageJsonFields {
  readonly kind: 'package';
  readonly name?: string;
  readonly types?: string;
  readonly typings?: string;
  readonly main?: string;
  readonly exports?: JsonValue;
  readonly imports?: JsonValue;
  readonly localDependencies?: readonly string[];
  readonly links?: ReadonlyMap<string, PackageLink>;
}

/**
 * The workspace's TypeScript project configuration (controller decision 214 (a)). Every directory is
 * a workspace-relative path with no trailing `/`, `''` for the root, and lies inside the workspace.
 * - `tsconfigs`: each directory that holds a `tsconfig.json` the walk admitted, mapped to its
 *   settings or unknown. A file's governing tsconfig is its own directory's entry, else its nearest
 *   ancestor's (decision 214 (b)); with none, no tsconfig governs it.
 * - `packageJsons`: each directory that holds a `package.json` the walk admitted, mapped to its
 *   fields or unknown. A file's package scope is its own directory's entry, else its nearest
 *   ancestor's.
 * - `workspacePackages`: each workspace package's `name`, mapped to its directory (decision 214
 *   (c)); unknown when the root package.json, its `workspaces` or a member's package.json could not
 *   be read whole (so a name the map lacks could still be a workspace package's). Since sprint W1
 *   also from the root pnpm-workspace.yaml, and unknown when a setting that changes how the
 *   manager links packages is set.
 * - `isolated` (sprint W1): present when the manager links each project's own declarations only
 *   (pnpm's default `nodeLinker: isolated`; bun's isolated linker, bun.lock `configVersion` 1): the
 *   project directories, `''` (the root) included. A bare specifier from a file then reaches only
 *   the links of the projects at or above the file's directory. Absent: every workspace package is
 *   visible from every file (npm, yarn and bun's hoisted linker).
 */
export interface TsProjectConfig {
  readonly tsconfigs: ReadonlyMap<string, TsConfigSettings | TsConfigUnknown>;
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
  readonly workspacePackages: ReadonlyMap<string, string> | TsConfigUnknown;
  readonly isolated?: ReadonlySet<string>;
  /**
   * Each directory that holds a `jsconfig.json` the walk admitted, mapped to its settings or unknown,
   * read as a tsconfig.json is (sprint 9J, controller decision 407); present only when at least one
   * was walked. Only a JavaScript importer reads it: its governing config is the nearest directory's
   * tsconfig.json entry, else its jsconfig.json entry.
   */
  readonly jsconfigs?: ReadonlyMap<string, TsConfigSettings | TsConfigUnknown>;
}

/**
 * ts-path's options (controller decision 214 (a)): part 1 (sprint 87) carries it to the links, and
 * part 2's TsPathResolver answers non-relative specifiers by it.
 */
export interface TsPathOptions {
  readonly tsProject?: TsProjectConfig;
}
