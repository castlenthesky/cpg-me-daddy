// pnpm's root settings, read for what they do to the workspace map (sprint 11F, BMO-246 part 1,
// controller decision 467): the question the map answers is "an import of workspace package name N
// from a file of project I reaches directory D". Each setting is read for how it can change that
// answer (pnpm.io/settings, pnpm.io/workspaces, pnpm.io/package_json), never dropped. Pure.
import type { TsConfigUnknown } from '@cpg/resolve';

/**
 * One `overrides` entry of the root pnpm-workspace.yaml (pnpm.io/settings/dependency-resolution
 * "overrides": a selector `[PARENT>]TARGET`, "A selector can name only one parent"; without a
 * dependency-type suffix it rewrites dependencies, devDependencies, optionalDependencies and
 * peerDependencies; `-` removes the dependency).
 */
interface PnpmOverride {
  /** The selector as written, for reasons. */
  readonly selector: string;
  /** PARENT's name, `*` a run of any characters; absent: no parent. */
  readonly parent?: string;
  /** TARGET's name, `*` a run of any characters. */
  readonly target: string;
  /**
   * The spec it writes: `undefined` when the value is `-` (the declaration is removed); `null` when
   * the engine does not read it (a `$` reference to no root declaration).
   */
  readonly spec: string | undefined | null;
}

/** One `packageExtensions` entry: its key as written, the key's name, and the names it lists. */
interface PnpmExtension {
  readonly key: string;
  readonly name: string;
  /** The keys of its `dependencies`, `optionalDependencies`, `peerDependencies` and `peerDependenciesMeta`, in that order (a name in two fields appears twice). */
  readonly names: readonly string[];
}

/**
 * What pnpm may do, read from the root pnpm-workspace.yaml and .npmrc. A setting pnpm 9 reads in
 * .npmrc and pnpm 11 and later read only in pnpm-workspace.yaml (pnpm.io/settings: .npmrc holds
 * only authentication, registry, TLS, proxy and local-address settings) holds every value either may
 * use, so a link that differs between them is not settled.
 */
export interface PnpmReading {
  /** linkWorkspacePackages, `deep` counting as true (pnpm.io/workspaces; default false). */
  readonly linkWorkspacePackages: readonly boolean[];
  /** preferWorkspacePackages (pnpm.io/workspaces; default false). */
  readonly preferWorkspacePackages: readonly boolean[];
  /** autoInstallPeers (pnpm.io/settings/peer-dependencies; default true). */
  readonly autoInstallPeers: readonly boolean[];
  /** The kebab-case twin of each of the three above, in that order, that holds two values. */
  readonly unsettled: readonly string[];
  /** HOISTED: the `<file>: <key>` that may publicly hoist workspace package `name`, else undefined. */
  readonly hoisted: (name: string) => string | undefined;
  readonly overrides: readonly PnpmOverride[];
  readonly extensions: readonly PnpmExtension[];
}

/**
 * READING(YAML, NPMRC, ROOTSPEC): `YAML` the root pnpm-workspace.yaml's mapping, `NPMRC` the root
 * .npmrc's text (`undefined`: no .npmrc), `ROOTSPEC(x)` the root package.json's first string value
 * for `x` in dependencies, devDependencies, peerDependencies, optionalDependencies (undefined: none).
 *
 * SETTINGS, in order: each key of YAML in key order (its FILE `pnpm-workspace.yaml`, its KEY as
 * written), then each .npmrc line whose KEY is a twin below (its FILE `.npmrc`), in line order. An
 * .npmrc line is trimmed; empty lines and those starting `#` or `;` are passed over; KEY is the text
 * before the first `=` (all of it without one), trimmed, less a trailing `[]`; its VALUE is the text
 * after the `=`, trimmed, and `true` without one (an ini flag). The twins (camelCase <- kebab case):
 * nodeLinker node-linker, shamefullyHoist shamefully-hoist, publicHoistPattern public-hoist-pattern,
 * hoistWorkspacePackages hoist-workspace-packages, linkWorkspacePackages link-workspace-packages,
 * preferWorkspacePackages prefer-workspace-packages, injectWorkspacePackages
 * inject-workspace-packages, dedupeInjectedDeps dedupe-injected-deps, autoInstallPeers
 * auto-install-peers, modulesDir modules-dir, pnpmfile pnpmfile. Any other key: not a setting here.
 *
 * The first of these in SETTINGS order makes the reading unknown:
 * - modulesDir or pnpmfile, any value (pnpm.io/settings/node-modules: "The directory in which
 *   dependencies will be installed (instead of node_modules)"; pnpm.io/pnpmfile: a readPackage hook
 *   can rewrite any manifest): `<FILE>: <KEY> is set, which the engine does not read`.
 * - nodeLinker with a value other than the string `isolated` (pnpm's default; `hoisted`, `pnp` and
 *   the rest place packages elsewhere): the same reason.
 * - shamefullyHoist, hoistWorkspacePackages, preferWorkspacePackages, autoInstallPeers: a YAML value
 *   that is not a boolean, or an .npmrc VALUE that is not `true` or `false`; linkWorkspacePackages
 *   the same, `deep` also read: `<FILE>: <KEY> is neither true nor false, which the engine does not
 *   read`.
 * - publicHoistPattern: a YAML value neither a string nor a list of strings: `<FILE>: <KEY> is not a
 *   list of strings, which the engine does not read` (an .npmrc VALUE is one pattern).
 * - overrides (YAML only): not a mapping whose every value is a string: `pnpm-workspace.yaml:
 *   overrides is not a mapping of strings, which the engine does not read`. Each selector S, in key
 *   order: CUT is the first `>` in S whose preceding character is not `@` (pnpm's split: `foo@>=7.0.0
 *   <7.3.7` has no parent). NAME(X): X less a trailing `:prod`, `:dev`, `:optional` or `:peer`, then
 *   up to its first `@` after its first character. With CUT, parent NAME(S before CUT) and target
 *   NAME(S after CUT); without, target NAME(S). A target or parent that is not `name` or
 *   `@scope/name`, each segment one or more characters other than whitespace, `/`, `@` and `>` (so
 *   two parents fail): `pnpm-workspace.yaml: overrides <S>, a selector the engine does not read`. Its spec: value `-`, undefined; value `$X`, ROOTSPEC(X) (none: null); else the value.
 * - packageExtensions (YAML only): not a mapping whose every value is a mapping whose fields are
 *   among dependencies, optionalDependencies, peerDependencies and peerDependenciesMeta, each a
 *   mapping: `pnpm-workspace.yaml: packageExtensions is not a mapping of package manifests, which the
 *   engine does not read`. Each key K: name NAME(K), names the keys of those four fields in that order.
 * - injectWorkspacePackages and dedupeInjectedDeps, any value: no effect (pnpm.io/workspaces: a
 *   hard-linked copy of the workspace package instead of a symlink, so the same directory's source).
 *
 * Else the reading: linkWorkspacePackages, preferWorkspacePackages and autoInstallPeers each hold, in
 * this order, the YAML value (`deep` read as true) or, when YAML lacks the key, the default (false,
 * false, true), then each .npmrc value in line order, each value once. `unsettled`: the kebab twin
 * of each of the three, in that order, that holds two values. HOISTED(N) (pnpm.io/settings/node-
 * modules "publicHoistPattern": matching packages, workspace projects among them unless
 * hoistWorkspacePackages is false, are hoisted into the root node_modules; shamefullyHoist true is
 * publicHoistPattern `*`): undefined when no hoistWorkspacePackages value (YAML or default true,
 * then .npmrc) is true; else the first true shamefullyHoist value's `<FILE>: <KEY>` in SETTINGS
 * order; else the first publicHoistPattern pattern in SETTINGS order (a YAML list in list order)
 * that does not start with `!` and matches N, `*` a run of any characters and every other character
 * itself: its `<FILE>: <KEY>`; else undefined. A `!` pattern is not read, so HOISTED only
 * over-covers. overrides and extensions: in key order.
 */
export function readPnpmSettings(
  yaml: Readonly<Record<string, unknown>>,
  npmrc: string | undefined,
  rootSpec: (name: string) => string | undefined,
): PnpmReading | TsConfigUnknown {
  const settings: Setting[] = [];
  for (const key of Object.keys(yaml)) {
    if (TWINS.has(key) || key === 'overrides' || key === 'packageExtensions') {
      settings.push({ file: 'pnpm-workspace.yaml', key, camel: key, yaml: true, value: yaml[key] });
    }
  }
  if (npmrc !== undefined) {
    for (const rawLine of npmrc.split('\n')) {
      const line = rawLine.trim();
      if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
      const eq = line.indexOf('=');
      const rawKey = (eq === -1 ? line : line.slice(0, eq)).trim();
      const key = rawKey.endsWith('[]') ? rawKey.slice(0, -2) : rawKey;
      const camel = KEBAB_TO_CAMEL.get(key);
      if (camel === undefined) continue;
      const value = eq === -1 ? 'true' : line.slice(eq + 1).trim();
      settings.push({ file: '.npmrc', key, camel, yaml: false, value });
    }
  }
  const overrides: PnpmOverride[] = [];
  const extensions: PnpmExtension[] = [];
  for (const setting of settings) {
    const bad = checkSetting(setting, rootSpec, overrides, extensions);
    if (bad !== undefined) return { kind: 'unknown', reason: bad };
  }
  const valueSet = (camel: string, fallback: boolean, deep: boolean): readonly boolean[] => {
    const out: boolean[] = [];
    const add = (value: unknown): void => {
      const bool =
        value === 'deep' && deep
          ? true
          : value === 'true'
            ? true
            : value === 'false'
              ? false
              : value;
      if (typeof bool === 'boolean' && !out.includes(bool)) out.push(bool);
    };
    const own = settings.find((s) => s.yaml && s.camel === camel);
    add(own === undefined ? fallback : own.value);
    for (const s of settings) if (!s.yaml && s.camel === camel) add(s.value);
    return out;
  };
  const linkWorkspacePackages = valueSet('linkWorkspacePackages', false, true);
  const preferWorkspacePackages = valueSet('preferWorkspacePackages', false, false);
  const autoInstallPeers = valueSet('autoInstallPeers', true, false);
  const hoistSet = valueSet('hoistWorkspacePackages', true, false);
  const unsettled: string[] = [];
  if (linkWorkspacePackages.length === 2) unsettled.push('link-workspace-packages');
  if (preferWorkspacePackages.length === 2) unsettled.push('prefer-workspace-packages');
  if (autoInstallPeers.length === 2) unsettled.push('auto-install-peers');
  const hoisted = (name: string): string | undefined => {
    if (!hoistSet.includes(true)) return undefined;
    for (const s of settings) {
      if (s.camel === 'shamefullyHoist' && (s.value === true || (!s.yaml && s.value === 'true'))) {
        return `${s.file}: ${s.key}`;
      }
    }
    for (const s of settings) {
      if (s.camel !== 'publicHoistPattern') continue;
      const patterns = Array.isArray(s.value) ? s.value : [s.value];
      for (const pattern of patterns) {
        if (typeof pattern !== 'string' || pattern.startsWith('!')) continue;
        if (globMatches(pattern, name)) return `${s.file}: ${s.key}`;
      }
    }
    return undefined;
  };
  return {
    linkWorkspacePackages,
    preferWorkspacePackages,
    autoInstallPeers,
    unsettled,
    hoisted,
    overrides,
    extensions,
  };
}

/**
 * Whether `pattern` (`*` a run of any characters, every other character itself) matches all of
 * `name`.
 */
export function globMatches(pattern: string, name: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^(?:${source})$`, 's').test(name);
}

interface Setting {
  readonly file: string;
  readonly key: string;
  readonly camel: string;
  readonly yaml: boolean;
  readonly value: unknown;
}

const TWIN_LIST: readonly (readonly [string, string])[] = [
  ['nodeLinker', 'node-linker'],
  ['shamefullyHoist', 'shamefully-hoist'],
  ['publicHoistPattern', 'public-hoist-pattern'],
  ['hoistWorkspacePackages', 'hoist-workspace-packages'],
  ['linkWorkspacePackages', 'link-workspace-packages'],
  ['preferWorkspacePackages', 'prefer-workspace-packages'],
  ['injectWorkspacePackages', 'inject-workspace-packages'],
  ['dedupeInjectedDeps', 'dedupe-injected-deps'],
  ['autoInstallPeers', 'auto-install-peers'],
  ['modulesDir', 'modules-dir'],
  ['pnpmfile', 'pnpmfile'],
];
const TWINS: ReadonlyMap<string, string> = new Map(TWIN_LIST);
const KEBAB_TO_CAMEL: ReadonlyMap<string, string> = new Map(
  TWIN_LIST.map(([camel, kebab]) => [kebab, camel]),
);
const BOOLEAN_KEYS: ReadonlySet<string> = new Set([
  'shamefullyHoist',
  'hoistWorkspacePackages',
  'linkWorkspacePackages',
  'preferWorkspacePackages',
  'autoInstallPeers',
]);
const EXTENSION_FIELDS: readonly string[] = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
];
const OVERRIDE_NAME = /^(?:@[^\s/@>]+\/)?[^\s/@>]+$/;
const DEP_TYPE_SUFFIXES: readonly string[] = [':prod', ':dev', ':optional', ':peer'];

const isMapping = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function nameOf(text: string): string {
  let out = text;
  for (const suffix of DEP_TYPE_SUFFIXES) {
    if (out.endsWith(suffix)) {
      out = out.slice(0, -suffix.length);
      break;
    }
  }
  const at = out.indexOf('@', 1);
  return at === -1 ? out : out.slice(0, at);
}

function readOverride(
  selector: string,
  value: string,
  rootSpec: (name: string) => string | undefined,
): PnpmOverride | undefined {
  let cut = -1;
  for (let i = 1; i < selector.length; i++) {
    if (selector[i] === '>' && selector[i - 1] !== '@') {
      cut = i;
      break;
    }
  }
  const target = nameOf(cut === -1 ? selector : selector.slice(cut + 1));
  const parent = cut === -1 ? undefined : nameOf(selector.slice(0, cut));
  if (!OVERRIDE_NAME.test(target) || (parent !== undefined && !OVERRIDE_NAME.test(parent))) {
    return undefined;
  }
  const spec =
    value === '-' ? undefined : value.startsWith('$') ? (rootSpec(value.slice(1)) ?? null) : value;
  return { selector, ...(parent !== undefined ? { parent } : {}), target, spec };
}

function checkSetting(
  setting: Setting,
  rootSpec: (name: string) => string | undefined,
  overrides: PnpmOverride[],
  extensions: PnpmExtension[],
): string | undefined {
  const { file, key, camel, value } = setting;
  const unread = `${file}: ${key} is set, which the engine does not read`;
  if (camel === 'modulesDir' || camel === 'pnpmfile') return unread;
  if (camel === 'nodeLinker') return value === 'isolated' ? undefined : unread;
  if (BOOLEAN_KEYS.has(camel)) {
    const ok = setting.yaml
      ? typeof value === 'boolean' || (camel === 'linkWorkspacePackages' && value === 'deep')
      : value === 'true' ||
        value === 'false' ||
        (camel === 'linkWorkspacePackages' && value === 'deep');
    return ok
      ? undefined
      : `${file}: ${key} is neither true nor false, which the engine does not read`;
  }
  if (camel === 'publicHoistPattern') {
    const ok =
      !setting.yaml ||
      typeof value === 'string' ||
      (Array.isArray(value) && value.every((item) => typeof item === 'string'));
    return ok
      ? undefined
      : `${file}: ${key} is not a list of strings, which the engine does not read`;
  }
  if (camel === 'overrides') {
    if (!isMapping(value) || !Object.values(value).every((v) => typeof v === 'string')) {
      return 'pnpm-workspace.yaml: overrides is not a mapping of strings, which the engine does not read';
    }
    for (const [selector, spec] of Object.entries(value)) {
      const read = readOverride(selector, String(spec), rootSpec);
      if (read === undefined) {
        return `pnpm-workspace.yaml: overrides ${selector}, a selector the engine does not read`;
      }
      overrides.push(read);
    }
    return undefined;
  }
  if (camel === 'packageExtensions') {
    const bad =
      'pnpm-workspace.yaml: packageExtensions is not a mapping of package manifests, which the engine does not read';
    if (!isMapping(value)) return bad;
    const read: PnpmExtension[] = [];
    for (const [extKey, manifest] of Object.entries(value)) {
      if (!isMapping(manifest)) return bad;
      const names: string[] = [];
      for (const field of Object.keys(manifest)) {
        if (!EXTENSION_FIELDS.includes(field) || !isMapping(manifest[field])) return bad;
      }
      for (const field of EXTENSION_FIELDS) {
        const fieldValue = manifest[field];
        if (isMapping(fieldValue)) names.push(...Object.keys(fieldValue));
      }
      read.push({ key: extKey, name: nameOf(extKey), names });
    }
    extensions.push(...read);
    return undefined;
  }
  return undefined;
}
