// FIND(F, S): the module a specifier names from a file. A relative one is specifier.ts's
// RELATIVE. Any other, unless it starts `/` or there is no `tsProject` (BARE), goes through rules 1-8
// here: the governing config, `paths`, `baseUrl`, `#` imports, the self name, workspace packages
// (isolated or hoisted), Node.js's own modules, npm names.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from '../contract';
import type { TsPathsSetting, TsProjectConfig } from '../ts-project';
import {
  isJsonObject,
  nearest,
  resolveEntry,
  resolvePackage,
  starCapture,
  truthy,
} from './packages';
import {
  at,
  BARE,
  findRelative,
  type FindResult,
  isJavaScriptFile,
  isRelativeSpecifier,
  NOT_FOUND,
  parentDir,
} from './specifier';

/**
 * The Node.js built-in modules a bare specifier names without `node:` (FIND rule 7): Node.js 24's
 * `module.builtinModules` by first segment (`fs/promises` is `fs`), leaving out the `_` internals and
 * the `node:`-only `sea`, `sqlite` and `test`.
 */
const NODE_BUILTINS: ReadonlySet<string> = new Set(
  `assert async_hooks buffer child_process cluster console constants crypto dgram
  diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks
  process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty
  url util v8 vm wasi worker_threads zlib`.split(/\s+/),
);

/**
 * FIND(F, S), the module a specifier S names from file F:
 * - S holds a `\`: not found (controller decision 204.3: never decoded).
 * - S is relative (`.`, `..`, or starting `./` or `../`): RELATIVE(F's directory, S), whatever
 *   language F is in (sprint 12I, controller decision 518, amending 407): an import without an
 *   extension either fails to load or loads the one file there is.
 * - Else BARE when there is no `tsProject` or S starts `/`. When F is JavaScript (sprint 9J): G is
 *   the nearest directory, F's own then each ancestor to `''`, holding a `tsconfigs` entry or a
 *   `jsconfigs` entry, `tsconfigs` checked before `jsconfigs` in one directory. G unknown with
 *   `governsNoFile` counts as absent. G unknown otherwise, or G known with `paths` or `baseUrl`: BARE,
 *   every non-relative specifier (whether that config covers F turns on `allowJs`, `include`, `files`
 *   and `exclude`, which the engine does not read). Else rules 2 and 3 are skipped and rules 4-8
 *   apply, except S starting `#` is BARE and every PACKAGE those rules would enter (a self name whose
 *   `exports` is truthy, a `workspacePackages` entry, an isolated `workspace` link) is BARE (Node
 *   picks `exports` and `imports` conditions by the site's mode). A TypeScript file never reads
 *   `jsconfigs`, and an unknown `tsconfigs` entry is BARE whatever its mark. Its order is TypeScript's
 *   bundler order (paths,
 *   baseUrl, imports, self name, node_modules; controller decision 214 (b)-(d)), G being the
 *   `tsconfigs` entry of F's directory, else of its nearest ancestor, and C the `packageJsons` entry
 *   found the same way (each absent when there is none):
 *   1. G unknown: BARE.
 *   2. G's `paths`: the entry whose pattern is S; else, of the patterns holding a `*` whose text
 *      before it starts S and whose text after it ends S, the two not overlapping, the one with the
 *      longest text before it, the first on a tie. Its substitutions in order (each `*` replaced by
 *      the text S has at the pattern's `*`; an exact pattern's as written): the first
 *      AT(`paths.base`, it) that is not "not found"; none: not found.
 *   3. G's `baseUrl` B: AT(B, S) when it finds a module.
 *   4. S starts `#`: C unknown: BARE; C absent, or its `imports` not a JSON object: not found; else
 *      ENTRY(C's directory, its `imports`, S, imports).
 *   5. S starts `node:`: EXTERNAL builtin.
 *   6. C or `workspacePackages` unknown: BARE. NAME is S up to its first `/` (its second when S
 *      starts `@`; all of S when it has no such `/`); SUB is `.` when S is NAME, else `./` and the
 *      rest of S. C's `name` NAME and its `exports` truthy (a self name): PACKAGE(C's directory,
 *      SUB). Else (sprint W1, BMO-190, controller decision 349a; pnpm.io/workspaces):
 *      - with `isolated` (pnpm, bun's isolated linker: a package is linked only into the
 *        node_modules of the projects that declare it, and Node.js looks in every directory's
 *        node_modules from F's up): walk the directories F's directory, its parent, ..., `''` that
 *        `isolated` holds, nearest first. One whose `packageJsons` entry is absent or unknown
 *        answers BARE; the first whose `links` hold NAME decides by that link: `workspace`,
 *        PACKAGE(its `dir`, SUB); `missing`, not found; `unread`, BARE; `remote`, rule 7. When the
 *        walk ends with none: not found when NAME is a `workspacePackages` key or the root
 *        package.json's `name` (the manager links it nowhere F can see); else rule 7.
 *      - without (npm, yarn, bun's hoisted linker: every workspace package is visible from every
 *        file): `workspacePackages`' entry D for NAME: PACKAGE(D, SUB). Else, when the `links` of
 *        the root's package.json or of a `workspacePackages` directory's hold NAME as `missing`
 *        (the manager refuses to install the workspace): not found. Else rule 7.
 *   7. NAME is a Node.js built-in module (`fs`, `path`, `stream`, ...: NODE_BUILTINS) and OUTSIDE
 *      holds (a package of that name would come first): EXTERNAL builtin.
 *   8. C's `name` is NAME: not found (a self name with no `exports` is no package). NAME is an npm
 *      package name (`[a-z0-9-][a-z0-9._-]*`, optionally after `@<same>/`) and OUTSIDE holds:
 *      EXTERNAL. Else BARE. OUTSIDE: no `packageJsons` directory has a `node_modules` segment (none
 *      of it is indexed), and no `packageJsons` entry's `localDependencies` holds NAME (a local
 *      directory it installs).
 */
export function findModule(
  fromFile: WorkspacePath,
  specifier: string,
  definitions: DefinitionLookup,
  project: TsProjectConfig | undefined,
): FindResult {
  if (specifier.includes('\\')) return { kind: 'not-found' };
  const js = isJavaScriptFile(fromFile);
  if (!isRelativeSpecifier(specifier)) {
    if (project === undefined || specifier.startsWith('/')) return { kind: 'bare' };
    return findBare(fromFile, specifier, project, definitions, js);
  }
  return findRelative(parentDir(fromFile), specifier, definitions, project);
}

const BUILTIN: FindResult = { kind: 'external', builtin: true };
const CONDITIONS: ReadonlySet<string> = new Set(['types', 'import', 'default']);
const NPM_NAME = /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/;

/** FIND rule 2: the answer of G's `paths`, or undefined when no pattern matches. */
function resolvePaths(
  paths: TsPathsSetting,
  specifier: string,
  definitions: DefinitionLookup,
): FindResult | undefined {
  let chosen = paths.entries.find((entry) => entry.pattern === specifier);
  let capture: string | undefined;
  if (chosen === undefined) {
    for (const entry of paths.entries) {
      const text = starCapture(entry.pattern, specifier);
      const longer =
        chosen === undefined || entry.pattern.indexOf('*') > chosen.pattern.indexOf('*');
      if (text !== undefined && longer) [chosen, capture] = [entry, text];
    }
  }
  if (chosen === undefined) return undefined;
  for (const sub of chosen.substitutions) {
    const found = at(
      paths.base,
      capture === undefined ? sub : sub.replaceAll('*', capture),
      definitions,
    );
    if (found.kind !== 'not-found') return found;
  }
  return NOT_FOUND;
}

/** OUTSIDE (FIND rules 7 and 8): no walked node_modules, and no package.json installs `name`. */
function isOutside(project: TsProjectConfig, name: string): boolean {
  return [...project.packageJsons].every(
    ([dir, entry]) =>
      !dir.split('/').includes('node_modules') &&
      (entry.kind !== 'package' || entry.localDependencies?.includes(name) !== true),
  );
}

/** What FIND rule 6 reads beside the name asked for. */
interface FindIsolatedOptions {
  readonly isolated: ReadonlySet<string>;
  readonly workspace: ReadonlyMap<string, string>;
  readonly project: TsProjectConfig;
  readonly definitions: DefinitionLookup;
  readonly conditions: ReadonlySet<string>;
  /** Default false. */
  readonly js?: boolean;
}

/**
 * FIND rule 6 (with `isolated`): walks F's directory up to `''` over directories `isolated` holds.
 * Returns a FindResult when rule 6 decides the answer, or `undefined` to continue to rule 7.
 */
function findIsolated(
  dir: string,
  name: string,
  sub: string,
  { isolated, workspace, project, definitions, conditions, js = false }: FindIsolatedOptions,
): FindResult | undefined {
  for (let current = dir; ; current = parentDir(current)) {
    if (isolated.has(current)) {
      const entry = project.packageJsons.get(current);
      if (entry === undefined || entry.kind !== 'package') return BARE;
      const link = entry.links?.get(name);
      if (link !== undefined) {
        if (link.kind === 'workspace') {
          return resolvePackage(link.dir, sub, project, definitions, conditions, js);
        }
        if (link.kind === 'missing') return NOT_FOUND;
        if (link.kind === 'unread') return BARE;
        return undefined;
      }
    }
    if (current === '') break;
  }
  const rootPkg = project.packageJsons.get('');
  if (workspace.has(name) || (rootPkg?.kind === 'package' && rootPkg.name === name)) {
    return NOT_FOUND;
  }
  return undefined;
}

/** FIND rule 6 (without `isolated`): whether the root or a workspace member holds `name` as `missing`. */
function hasMissingLink(
  project: TsProjectConfig,
  workspace: ReadonlyMap<string, string>,
  name: string,
): boolean {
  const rootPkg = project.packageJsons.get('');
  if (rootPkg?.kind === 'package' && rootPkg.links?.get(name)?.kind === 'missing') return true;
  for (const memberDir of workspace.values()) {
    const memberPkg = project.packageJsons.get(memberDir);
    if (memberPkg?.kind === 'package' && memberPkg.links?.get(name)?.kind === 'missing') {
      return true;
    }
  }
  return false;
}

/**
 * J4: the nearest directory, F's own then each ancestor, holding a `tsconfigs` entry, else a
 * `jsconfigs` entry. In one directory the tsconfig wins. A TypeScript file never calls this.
 */
function governingJs(project: TsProjectConfig, dir: string) {
  const jsconfigs = project.jsconfigs;
  for (let current = dir; ; current = parentDir(current)) {
    const ts = project.tsconfigs.get(current);
    if (ts !== undefined) return ts;
    const js = jsconfigs?.get(current);
    if (js !== undefined) return js;
    if (current === '') return undefined;
  }
}

/**
 * J4: unknown without `governsNoFile`, or known with `paths` or `baseUrl`, declines every
 * non-relative specifier. Absent, `governsNoFile`, or known with neither, does not.
 */
function declinesJs(governing: ReturnType<typeof governingJs>): boolean {
  if (governing === undefined) return false;
  if (governing.kind === 'unknown') return governing.governsNoFile !== true;
  return governing.paths !== undefined || governing.baseUrl !== undefined;
}

/** TARGET's matched keys for a TypeScript importer in `dir`: its tsconfig's `customConditions` beside the three. */
function conditionsOf(project: TsProjectConfig, dir: string): ReadonlySet<string> {
  const governing = nearest(project.tsconfigs, dir)?.value;
  const custom = governing?.kind === 'tsconfig' ? governing.customConditions : undefined;
  return custom === undefined ? CONDITIONS : new Set([...CONDITIONS, ...custom]);
}

/** FIND rules 1-8 for a non-relative specifier. `js`: the implicit project (J4, J5). */
function findBare(
  fromFile: WorkspacePath,
  specifier: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  js = false,
): FindResult {
  const dir = parentDir(fromFile);
  const conditions = js ? CONDITIONS : conditionsOf(project, dir);
  if (js) {
    if (declinesJs(governingJs(project, dir))) return BARE;
  } else {
    const governing = nearest(project.tsconfigs, dir)?.value;
    if (governing?.kind === 'unknown') return BARE;
    if (governing?.paths !== undefined) {
      const found = resolvePaths(governing.paths, specifier, definitions);
      if (found !== undefined) return found;
    }
    if (governing?.baseUrl !== undefined) {
      const found = at(governing.baseUrl, specifier, definitions);
      if (found.kind === 'found') return found;
    }
  }
  const scope = nearest(project.packageJsons, dir);
  if (specifier.startsWith('#')) {
    if (js) return BARE;
    if (scope?.value.kind === 'unknown') return BARE;
    if (scope === undefined || !isJsonObject(scope.value.imports)) return NOT_FOUND;
    return resolveEntry(
      scope.dir,
      scope.value.imports,
      specifier,
      true,
      project,
      definitions,
      conditions,
    );
  }
  if (specifier.startsWith('node:')) return BUILTIN;
  const workspace = project.workspacePackages;
  const scopeEntry = scope?.value;
  if (scopeEntry?.kind === 'unknown' || 'kind' in workspace) return BARE;
  const parts = specifier.split('/');
  const width = specifier.startsWith('@') && parts.length > 1 ? 2 : 1;
  const name = parts.slice(0, width).join('/');
  const sub = parts.length > width ? `./${parts.slice(width).join('/')}` : '.';
  const own = scopeEntry?.name === name;
  if (scope !== undefined && own && truthy(scopeEntry?.exports)) {
    return resolvePackage(scope.dir, sub, project, definitions, conditions, js);
  }
  if (project.isolated !== undefined) {
    const { isolated } = project;
    const options = { isolated, workspace, project, definitions, conditions, js };
    const isolatedResult = findIsolated(dir, name, sub, options);
    if (isolatedResult !== undefined) return isolatedResult;
  } else {
    const packageDir = workspace.get(name);
    if (packageDir !== undefined) {
      return resolvePackage(packageDir, sub, project, definitions, conditions, js);
    }
    if (hasMissingLink(project, workspace, name)) return NOT_FOUND;
  }
  const outside = isOutside(project, name);
  if (NODE_BUILTINS.has(name) && outside) return BUILTIN;
  if (own) return NOT_FOUND;
  return NPM_NAME.test(name) && outside ? { kind: 'external', builtin: false } : BARE;
}
