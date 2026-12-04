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
 */
export interface TsConfigSettings {
  readonly kind: 'tsconfig';
  readonly baseUrl?: string;
  readonly paths?: TsPathsSetting;
}

/**
 * The fields of one package.json a resolver reads: `name`, `types`, `typings` and `main` when they
 * are strings (TypeScript ignores another type), `exports` and `imports` as written, when present.
 * `localDependencies` (sprint 87 part 2): the names its dependency lists install from a local
 * directory (`file:`, `link:`, `portal:`), when there is one; such a name is never external
 * (C-RESOLVE may_not: external for a definition inside an indexed file).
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
 *   be read whole (so a name the map lacks could still be a workspace package's).
 */
export interface TsProjectConfig {
  readonly tsconfigs: ReadonlyMap<string, TsConfigSettings | TsConfigUnknown>;
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
  readonly workspacePackages: ReadonlyMap<string, string> | TsConfigUnknown;
}

/**
 * ts-path's options (controller decision 214 (a)): part 1 (sprint 87) carries it to the links, and
 * part 2's TsPathResolver answers non-relative specifiers by it.
 */
export interface TsPathOptions {
  readonly tsProject?: TsProjectConfig;
}
