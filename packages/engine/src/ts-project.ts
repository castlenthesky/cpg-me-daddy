// The engine's reading of TypeScript project configuration (U6c.1-ts-config part 1, sprint 87,
// controller decision 214 (a), (b), (c), (f); jsconfig.json since sprint 9J, decision 407): the
// tsconfig*.json, jsconfig*.json and package.json files the walk admitted, parsed here, in the
// composition root, and handed to the chain's links as data (`TsProjectConfig`, @cpg/resolve). No
// I/O: the walk and the watch hand over the bytes.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  JsonValue,
  PackageJsonFields,
  PackageLink,
  TsConfigSettings,
  TsConfigUnknown,
  TsPathsSetting,
  TsProjectConfig,
} from '@cpg/resolve';
import { parseDocument } from 'yaml';
import type { AdmissionVerdict } from './walker/admission';
import { globMatches, readPnpmSettings, type PnpmReading } from './pnpm-reading';
import { compileMatcher } from './walker/glob';

type JsonObject = { readonly [key: string]: JsonValue };
type JsonRead = { readonly kind: 'object'; readonly value: JsonObject } | TsConfigUnknown;
type MutablePackage = { -readonly [K in keyof PackageJsonFields]: PackageJsonFields[K] };
type PathEntry = { pattern: string; substitutions: readonly string[] };
type WorkspacePattern = { readonly negation: boolean; readonly body: string };
/** A directory option: resolved already, or a `${configDir}` template (its rest) kept to the end. */
type DirValue = string | { readonly rest: string };
const DIR_OPTIONS = ['outDir', 'rootDir', 'declarationDir'] as const;
interface Settings {
  baseUrl?: DirValue;
  paths?: { declaring: string; entries: readonly PathEntry[] };
  outDir?: DirValue;
  rootDir?: DirValue;
  declarationDir?: DirValue;
  composite?: boolean;
  jsx?: string;
  customConditions?: readonly string[];
  moduleResolution?: string;
  module?: string;
  files?: readonly JsonValue[];
  include?: readonly JsonValue[];
}
type ChainResult = { kind: 'settings'; settings: Settings } | TsConfigUnknown;
interface ChainContext {
  readonly rootPath: string;
  readonly files: ReadonlyMap<string, string | undefined>;
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
  readonly rawPackages: ReadonlyMap<string, JsonObject>;
  readonly workspace: ReadonlyMap<string, string> | TsConfigUnknown;
  readonly isolated: ReadonlySet<string> | undefined;
  readonly stack: Set<string>;
  readonly wanted?: Set<WorkspacePath>;
}
interface WorkspaceResolution {
  readonly workspace: ReadonlyMap<string, string> | TsConfigUnknown;
  readonly isolated?: ReadonlySet<string>;
  readonly pnpm: boolean;
  readonly reading?: PnpmReading;
}
type MembersResult =
  | {
      readonly kind: 'members';
      readonly named: Map<string, string>;
      readonly dirs: readonly string[];
    }
  | TsConfigUnknown;
type YamlRead =
  | { readonly kind: 'mapping'; readonly value: Readonly<Record<string, unknown>> }
  | TsConfigUnknown;
const LINKER_FILE_NAMES: readonly string[] = [
  'pnpm-workspace.yaml',
  '.npmrc',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'bun.lock',
  'bunfig.toml',
];
const LINKER_FILE_SET: ReadonlySet<string> = new Set(LINKER_FILE_NAMES);
const SEMVER_TRIPLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CONFIG_DIR = '${configDir}';
const WORKSPACES_BAD = 'package.json: workspaces is neither a list of strings nor { packages }';
const unk = (reason: string): TsConfigUnknown => ({ kind: 'unknown', reason });
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const dirOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function joinInside(dir: string, rel: string): string | undefined {
  const parts: string[] = [];
  for (const seg of `${dir}/${rel}`.split('/')) {
    if (seg === '..' && parts.pop() === undefined) return undefined;
    if (seg !== '..' && seg !== '' && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
function insideRoot(rootPath: string, absolute: string): string | undefined {
  const prefix = `${rootPath}/`;
  return absolute.startsWith(prefix) ? joinInside('', absolute.slice(prefix.length)) : undefined;
}
function strings(
  value: JsonValue | undefined,
  opts: { bare?: boolean; filled?: boolean; items?: boolean } = {},
): readonly string[] | undefined {
  if (opts.bare && typeof value === 'string') return value.length > 0 ? [value] : undefined;
  if (!Array.isArray(value) || (opts.filled && value.length === 0)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || (opts.items && item.length === 0)) return undefined;
    out.push(item);
  }
  return out;
}
function readObject(path: string, files: ReadonlyMap<string, string | undefined>): JsonRead {
  const text = files.get(path);
  if (text === undefined) return unk(`${path}: could not be read as UTF-8 text`);
  const parsed = parseJsonc(text);
  if (parsed === undefined) return unk(`${path}: not valid JSON`);
  if (!isObject(parsed)) return unk(`${path}: not a JSON object`);
  return { kind: 'object', value: parsed };
}
const DEPENDENCY_LISTS = 'dependencies devDependencies peerDependencies optionalDependencies'.split(
  ' ',
);
const LOCAL_SPEC = /^(?:file|link|portal|workspace):/;

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function unknownStrings(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    out.push(item);
  }
  return out;
}

function parseTriple(text: string): readonly [number, number, number] | undefined {
  const match = SEMVER_TRIPLE.exec(text);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return undefined;
  }
  return [major, minor, patch];
}

function packageEntry(obj: JsonObject): MutablePackage {
  const entry: MutablePackage = { kind: 'package' };
  for (const key of ['name', 'types', 'typings', 'main'] as const) {
    const value = obj[key];
    if (typeof value === 'string') entry[key] = value;
  }
  if (obj.exports !== undefined) entry.exports = obj.exports;
  if (obj.imports !== undefined) entry.imports = obj.imports;
  const local: string[] = [];
  for (const field of DEPENDENCY_LISTS) {
    const list = obj[field];
    if (!isObject(list)) continue;
    for (const [name, spec] of Object.entries(list)) {
      if (typeof spec === 'string' && LOCAL_SPEC.test(spec)) local.push(name);
    }
  }
  if (local.length > 0) entry.localDependencies = local;
  return entry;
}

function workspaceBody(pattern: string): WorkspacePattern | undefined {
  const negation = pattern.startsWith('!');
  let body = negation ? pattern.slice(1) : pattern;
  if (body.startsWith('./')) body = body.slice(2);
  if (body.endsWith('/')) body = body.slice(0, -1);
  if (body === '' || body.startsWith('/') || body.split('/').includes('..')) return undefined;
  for (const ch of body) if ('{}[]()!\\'.includes(ch)) return undefined;
  return { negation, body };
}

function workspacePatterns(declared: JsonValue | undefined): readonly string[] | undefined {
  if (Array.isArray(declared)) return strings(declared);
  if (isObject(declared)) return declared.packages === undefined ? [] : strings(declared.packages);
  return declared === undefined ? [] : undefined;
}

function readPnpmYaml(
  files: ReadonlyMap<string, string | undefined>,
  unread: ReadonlyMap<string, string>,
): YamlRead {
  const unreadReason = unread.get('pnpm-workspace.yaml');
  if (unreadReason !== undefined) return unk(unreadReason);
  const text = files.get('pnpm-workspace.yaml');
  if (text === undefined) return unk('pnpm-workspace.yaml: could not be read as UTF-8 text');
  const doc = parseDocument(text);
  if (doc.errors.length > 0 || doc.warnings.length > 0) {
    return unk('pnpm-workspace.yaml: not valid YAML');
  }
  let value: unknown;
  try {
    value = doc.toJS();
  } catch {
    return unk('pnpm-workspace.yaml: not valid YAML');
  }
  if (value === null || value === undefined) return { kind: 'mapping', value: {} };
  if (!isPlainRecord(value)) return unk('pnpm-workspace.yaml: not a YAML mapping');
  return { kind: 'mapping', value };
}

function checkNpmrc(
  files: ReadonlyMap<string, string | undefined>,
  unread: ReadonlyMap<string, string>,
): TsConfigUnknown | undefined {
  const unreadReason = unread.get('.npmrc');
  if (unreadReason !== undefined) return unk(unreadReason);
  if (!files.has('.npmrc')) return undefined;
  if (files.get('.npmrc') === undefined) return unk('.npmrc: could not be read as UTF-8 text');
  return undefined;
}

function matchMembers(
  patterns: readonly string[],
  prefix: string,
  files: ReadonlyMap<string, string | undefined>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
): MembersResult {
  const positive: string[] = [];
  const negative: string[] = [];
  for (const pattern of patterns) {
    const parsed = workspaceBody(pattern);
    if (parsed === undefined) return unk(`${prefix} pattern ${pattern} is not read`);
    (parsed.negation ? negative : positive).push(`/${parsed.body}/package.json`);
  }
  const includes = compileMatcher(positive);
  const excludes = compileMatcher(negative);
  const named = new Map<string, string>();
  const dirs: string[] = [];
  for (const path of files.keys()) {
    if (path === 'package.json' || baseName(path) !== 'package.json') continue;
    const dir = dirOf(path);
    if (dir.split('/').includes('node_modules')) continue;
    if (!includes.test(path, false) || excludes.test(path, false)) continue;
    const entry = packageJsons.get(dir);
    if (entry === undefined) continue;
    if (entry.kind === 'unknown') return entry;
    dirs.push(dir);
    if (entry.name === undefined) continue;
    const first = named.get(entry.name);
    if (first !== undefined) {
      return unk(`two workspace packages are named ${entry.name}: ${first}, ${dir}`);
    }
    named.set(entry.name, dir);
  }
  return { kind: 'members', named, dirs };
}

type PnpmMembers = Extract<MembersResult, { kind: 'members' }> & { readonly reading: PnpmReading };

function pnpmMembers(
  files: ReadonlyMap<string, string | undefined>,
  unread: ReadonlyMap<string, string>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawRoot: JsonObject,
): PnpmMembers | TsConfigUnknown {
  if (Object.hasOwn(rawRoot, 'workspaces')) return unk(BOTH_MANIFESTS);
  const yaml = readPnpmYaml(files, unread);
  if (yaml.kind === 'unknown') return yaml;
  const npmrcBad = checkNpmrc(files, unread);
  if (npmrcBad !== undefined) return npmrcBad;
  const rootSpec = (name: string): string | undefined => {
    for (const field of DEPENDENCY_LISTS) {
      const list = rawRoot[field];
      const spec = isObject(list) && Object.hasOwn(list, name) ? list[name] : undefined;
      if (typeof spec === 'string') return spec;
    }
    return undefined;
  };
  const reading = readPnpmSettings(yaml.value, files.get('.npmrc'), rootSpec);
  if ('kind' in reading) return reading;
  for (const file of ['.pnpmfile.cjs', '.pnpmfile.mjs'] as const) {
    if (files.has(file) || unread.has(file)) {
      return unk(`${file}: a pnpmfile, which the engine does not read`);
    }
  }
  const pnpmField = rawRoot.pnpm;
  if (isObject(pnpmField)) {
    for (const key of ['overrides', 'packageExtensions'] as const) {
      if (Object.hasOwn(pnpmField, key)) {
        return unk(`package.json: pnpm.${key} is set, which the engine does not read`);
      }
    }
  }
  if (Object.hasOwn(rawRoot, 'resolutions')) {
    return unk('package.json: resolutions is set, which the engine does not read');
  }
  const rawPatterns = Object.hasOwn(yaml.value, 'packages') ? yaml.value['packages'] : undefined;
  const patterns =
    rawPatterns === undefined || rawPatterns === null ? [] : unknownStrings(rawPatterns);
  if (patterns === undefined) return unk('pnpm-workspace.yaml: packages is not a list of strings');
  const members = matchMembers(patterns, 'pnpm-workspace.yaml: packages', files, packageJsons);
  return members.kind === 'unknown' ? members : { ...members, reading };
}

function readBunLinker(
  files: ReadonlyMap<string, string | undefined>,
  unread: ReadonlyMap<string, string>,
): { readonly kind: 'linker'; readonly isolated: boolean } | TsConfigUnknown {
  const bunfigUnread = unread.get('bunfig.toml');
  if (bunfigUnread !== undefined) return unk(bunfigUnread);
  if (files.has('bunfig.toml')) {
    const text = files.get('bunfig.toml');
    if (text === undefined) return unk('bunfig.toml: could not be read as UTF-8 text');
    for (const line of text.split('\n')) {
      const hash = line.indexOf('#');
      if ((hash === -1 ? line : line.slice(0, hash)).includes('linker')) {
        return unk('bunfig.toml: sets linker, which the engine does not read');
      }
    }
  }
  const lockUnread = unread.get('bun.lock');
  if (lockUnread !== undefined) return unk(lockUnread);
  if (!files.has('bun.lock')) return { kind: 'linker', isolated: false };
  const lockRead = readObject('bun.lock', files);
  if (lockRead.kind === 'unknown') return lockRead;
  const cv = lockRead.value.configVersion;
  if (cv === undefined || cv === 0) return { kind: 'linker', isolated: false };
  if (cv === 1) return { kind: 'linker', isolated: true };
  return unk(`bun.lock: configVersion ${JSON.stringify(cv)} is not read`);
}

function workspaceOf(
  files: ReadonlyMap<string, string | undefined>,
  unread: ReadonlyMap<string, string>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawRoot: JsonObject | undefined,
  rootUnknown: TsConfigUnknown | undefined,
): WorkspaceResolution {
  const pnpm = files.has('pnpm-workspace.yaml') || unread.has('pnpm-workspace.yaml');
  if (!files.has('package.json')) return { workspace: unk(NO_ROOT_PACKAGE_JSON), pnpm };
  if (rootUnknown !== undefined || rawRoot === undefined) {
    return { workspace: rootUnknown ?? unk(NO_ROOT_PACKAGE_JSON), pnpm };
  }
  if (pnpm) {
    const members = pnpmMembers(files, unread, packageJsons, rawRoot);
    return members.kind === 'unknown'
      ? { workspace: members, pnpm: true }
      : {
          workspace: members.named,
          isolated: new Set(['', ...members.dirs]),
          pnpm: true,
          reading: members.reading,
        };
  }
  const patterns = workspacePatterns(rawRoot.workspaces);
  if (patterns === undefined) return { workspace: unk(WORKSPACES_BAD), pnpm: false };
  if (patterns.length === 0) return { workspace: new Map(), pnpm: false };
  const bunLinker = readBunLinker(files, unread);
  if (bunLinker.kind === 'unknown') return { workspace: bunLinker, pnpm: false };
  const members = matchMembers(patterns, 'package.json: workspaces', files, packageJsons);
  if (members.kind === 'unknown') return { workspace: members, pnpm: false };
  return {
    workspace: members.named,
    ...(bunLinker.isolated ? { isolated: new Set(['', ...members.dirs]) } : {}),
    pnpm: false,
  };
}

function findWorkspaceTarget(
  name: string,
  workspace: ReadonlyMap<string, string>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
): string | undefined {
  const memberDir = workspace.get(name);
  if (memberDir !== undefined) return memberDir;
  const rootPkg = packageJsons.get('');
  return rootPkg?.kind === 'package' && rootPkg.name === name ? '' : undefined;
}

function evaluateRangeLink(
  file: string,
  depName: string,
  spec: string,
  name: string,
  range: string,
  target: string,
  rawPackages: ReadonlyMap<string, JsonObject>,
  onUnsatisfied: 'missing' | 'remote',
): PackageLink {
  const version = rawPackages.get(target)?.version;
  if (typeof version !== 'string') {
    return { kind: 'unread', reason: `${file}: ${depName} ${spec}: the range is not read` };
  }
  const satisfied = workspaceRangeSatisfied(version, range);
  if (satisfied === true) return { kind: 'workspace', dir: target };
  if (satisfied === false) {
    return onUnsatisfied === 'remote'
      ? { kind: 'remote' }
      : {
          kind: 'missing',
          reason: `${file}: ${depName} ${spec}: ${name} ${version} does not satisfy ${range}`,
        };
  }
  return { kind: 'unread', reason: `${file}: ${depName} ${spec}: the range is not read` };
}

function linkOf(
  dir: string,
  depName: string,
  spec: string,
  workspace: ReadonlyMap<string, string> | TsConfigUnknown,
  pnpm: boolean,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawPackages: ReadonlyMap<string, JsonObject>,
): PackageLink {
  const file = dir === '' ? 'package.json' : `${dir}/package.json`;
  if (spec.startsWith('file:') || spec.startsWith('link:') || spec.startsWith('portal:')) {
    return {
      kind: 'unread',
      reason: `${file}: ${depName} ${spec}: a local directory the engine does not link`,
    };
  }
  if (spec.startsWith('workspace:')) {
    if ('kind' in workspace) return { kind: 'unread', reason: workspace.reason };
    const rest = spec.slice('workspace:'.length);
    if (rest === '.' || rest === '..' || rest.startsWith('./') || rest.startsWith('../')) {
      const target = joinInside(dir, rest);
      if (target === undefined) {
        return {
          kind: 'unread',
          reason: `${file}: ${depName} ${spec}: a directory outside the workspace`,
        };
      }
      return packageJsons.has(target)
        ? { kind: 'workspace', dir: target }
        : {
            kind: 'missing',
            reason: `${file}: ${depName} ${spec} names no package.json the walk read`,
          };
    }
    const at = rest.indexOf('@', 1);
    const name = at === -1 ? depName : rest.slice(0, at);
    const range = at === -1 ? rest : rest.slice(at + 1);
    const target = findWorkspaceTarget(name, workspace, packageJsons);
    if (target === undefined) {
      return {
        kind: 'missing',
        reason: `${file}: ${depName} ${spec} names no workspace package the walk read`,
      };
    }
    if (range === '' || range === '*' || range === '^' || range === '~') {
      return { kind: 'workspace', dir: target };
    }
    return evaluateRangeLink(file, depName, spec, name, range, target, rawPackages, 'missing');
  }
  if (pnpm || 'kind' in workspace) return { kind: 'remote' };
  const target = findWorkspaceTarget(depName, workspace, packageJsons);
  if (target === undefined) return { kind: 'remote' };
  if (spec === '*' || spec === '') return { kind: 'workspace', dir: target };
  return evaluateRangeLink(file, depName, spec, depName, spec, target, rawPackages, 'remote');
}

function linksEqual(a: PackageLink, b: PackageLink): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'workspace' && b.kind === 'workspace') return a.dir === b.dir;
  if (a.kind === 'missing' && b.kind === 'missing') return a.reason === b.reason;
  if (a.kind === 'unread' && b.kind === 'unread') return a.reason === b.reason;
  return true;
}

function buildPackageLinks(
  dir: string,
  obj: JsonObject,
  workspace: ReadonlyMap<string, string> | TsConfigUnknown,
  pnpm: boolean,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawPackages: ReadonlyMap<string, JsonObject>,
): Map<string, PackageLink> | undefined {
  const file = dir === '' ? 'package.json' : `${dir}/package.json`;
  const links = new Map<string, PackageLink>();
  for (const field of DEPENDENCY_LISTS) {
    const list = obj[field];
    if (!isObject(list)) continue;
    for (const [name, spec] of Object.entries(list)) {
      if (typeof spec !== 'string') continue;
      const next = linkOf(dir, name, spec, workspace, pnpm, packageJsons, rawPackages);
      const prev = links.get(name);
      if (prev === undefined) {
        links.set(name, next);
      } else if (!linksEqual(prev, next)) {
        links.set(name, {
          kind: 'unread',
          reason: `${file}: ${name} is declared more than once with different links`,
        });
      }
    }
  }
  return links.size > 0 ? links : undefined;
}

type Declaration = { readonly list: string; readonly spec: string | undefined | null };

function oneLink(ctx: PlinkContext, key: string, spec: string | null): PackageLink {
  const { file, dir, workspace, packageJsons, rawPackages } = ctx;
  if (spec === null) {
    return {
      kind: 'unread',
      reason: `${file}: ${key}: an override writes a spec the engine does not read`,
    };
  }
  if (LOCAL_SPEC.test(spec)) {
    return linkOf(dir, key, spec, workspace, true, packageJsons, rawPackages);
  }
  return plainLink(ctx, key, spec);
}

function plainLink(ctx: PlinkContext, key: string, spec: string): PackageLink {
  const { file, workspace, packageJsons, rawPackages } = ctx;
  if (!ctx.linkWs) return { kind: 'remote' };
  let name = key;
  let range = spec;
  if (spec.startsWith('npm:')) {
    const rest = spec.slice('npm:'.length);
    const at = rest.indexOf('@', 1);
    name = at === -1 ? rest : rest.slice(0, at);
    range = at === -1 ? '' : rest.slice(at + 1);
  }
  const target = findWorkspaceTarget(name, workspace, packageJsons);
  if (target === undefined) return { kind: 'remote' };
  const version = rawPackages.get(target)?.version;
  const unreadRange: PackageLink = {
    kind: 'unread',
    reason: `${file}: ${key} ${spec}: the range is not read`,
  };
  if (typeof version !== 'string') return unreadRange;
  const satisfied =
    range === '' || range === '*'
      ? workspaceRangeSatisfied(version, version) === true
        ? true
        : undefined
      : workspaceRangeSatisfied(version, range);
  if (satisfied === false) return { kind: 'remote' };
  if (satisfied === undefined) return unreadRange;
  if (ctx.prefer) return { kind: 'workspace', dir: target };
  return {
    kind: 'unread',
    reason: `${file}: ${key} ${spec}: pnpm links ${name} only when the registry holds no newer version in range (preferWorkspacePackages is false)`,
  };
}

function combineLinks(
  ctx: PlinkContext,
  key: string,
  decls: readonly Declaration[],
): PackageLink | undefined {
  const { file } = ctx;
  const live = decls.filter((d) => d.spec !== undefined);
  const regular = live.filter((d) => d.list !== 'peerDependencies');
  if (regular.length > 0) {
    let first: PackageLink | undefined;
    for (const decl of regular) {
      const next = oneLink(ctx, key, decl.spec ?? null);
      if (first === undefined) first = next;
      else if (!linksEqual(first, next)) {
        return {
          kind: 'unread',
          reason: `${file}: ${key} is declared more than once with different links`,
        };
      }
    }
    return first;
  }
  const peer = live.find((d) => d.list === 'peerDependencies');
  if (peer === undefined) return undefined;
  const spec = peer.spec ?? null;
  if (!ctx.isWorkspaceName(key)) return oneLink(ctx, key, spec);
  if (!ctx.peers) return undefined;
  const meta = ctx.raw.peerDependenciesMeta;
  const entry = isObject(meta) && Object.hasOwn(meta, key) ? meta[key] : undefined;
  if (isObject(entry) && entry.optional === true) {
    return {
      kind: 'unread',
      reason: `${file}: ${key} ${spec}: an optional peer dependency, which pnpm installs only when a version in range is already there`,
    };
  }
  if (spec !== null && spec.startsWith('workspace:')) return oneLink(ctx, key, spec);
  return {
    kind: 'unread',
    reason: `${file}: ${key} ${spec}: a peer dependency pnpm installs itself, which the engine does not place`,
  };
}

interface PlinkContext {
  readonly file: string;
  readonly dir: string;
  readonly raw: JsonObject;
  readonly workspace: ReadonlyMap<string, string>;
  readonly packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>;
  readonly rawPackages: ReadonlyMap<string, JsonObject>;
  readonly isWorkspaceName: (name: string) => boolean;
  linkWs: boolean;
  prefer: boolean;
  peers: boolean;
}

function resolveKey(
  ctx: PlinkContext,
  reading: PnpmReading,
  key: string,
  decls: readonly Declaration[],
  ovr: readonly PnpmReading['overrides'][number][],
): PackageLink | undefined {
  const options = decls.map((decl) => {
    const specs: (string | undefined | null)[] = [decl.spec];
    for (const o of ovr) if (!specs.includes(o.spec)) specs.push(o.spec);
    return specs;
  });
  let seen = false;
  let result: PackageLink | undefined;
  let mixed = false;
  const record = (link: PackageLink | undefined): void => {
    if (!seen) {
      seen = true;
      result = link;
    } else if (result === undefined || link === undefined) {
      if (result !== link) mixed = true;
    } else if (!linksEqual(result, link)) mixed = true;
  };
  const walk = (index: number, chosen: readonly Declaration[]): void => {
    if (mixed) return;
    if (index === decls.length) {
      for (const linkWs of reading.linkWorkspacePackages) {
        for (const prefer of reading.preferWorkspacePackages) {
          for (const peers of reading.autoInstallPeers) {
            if (mixed) return;
            ctx.linkWs = linkWs;
            ctx.prefer = prefer;
            ctx.peers = peers;
            record(combineLinks(ctx, key, chosen));
          }
        }
      }
      return;
    }
    const decl = decls[index];
    if (decl === undefined) return;
    for (const spec of options[index] ?? []) {
      walk(index + 1, [...chosen, { list: decl.list, spec }]);
    }
  };
  walk(0, []);
  if (!mixed) return result;
  const sources = [
    ...ovr.map((o) => `pnpm-workspace.yaml overrides ${o.selector}`),
    ...reading.unsettled.map((k) => `.npmrc ${k}`),
  ];
  return {
    kind: 'unread',
    reason: `${ctx.file}: ${key}: the link depends on ${sources.join(', ')}`,
  };
}

function pnpmPackageLinks(
  dir: string,
  obj: JsonObject,
  workspace: ReadonlyMap<string, string>,
  reading: PnpmReading,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
  rawPackages: ReadonlyMap<string, JsonObject>,
): Map<string, PackageLink> | undefined {
  const file = dir === '' ? 'package.json' : `${dir}/package.json`;
  const rootEntry = packageJsons.get('');
  const rootName = rootEntry?.kind === 'package' ? rootEntry.name : undefined;
  const isWorkspaceName = (name: string): boolean => workspace.has(name) || rootName === name;
  const ctx: PlinkContext = {
    file,
    dir,
    raw: obj,
    workspace,
    packageJsons,
    rawPackages,
    isWorkspaceName,
    linkWs: false,
    prefer: false,
    peers: true,
  };
  const pkgName = typeof obj.name === 'string' ? obj.name : undefined;
  const declsOf = (key: string): Declaration[] => {
    const out: Declaration[] = [];
    for (const list of DEPENDENCY_LISTS) {
      const entries = obj[list];
      if (!isObject(entries) || !Object.hasOwn(entries, key)) continue;
      const spec = entries[key];
      if (typeof spec === 'string') out.push({ list, spec });
    }
    return out;
  };
  const keys: string[] = [];
  for (const list of DEPENDENCY_LISTS) {
    const entries = obj[list];
    if (!isObject(entries)) continue;
    for (const [key, spec] of Object.entries(entries)) {
      if (typeof spec === 'string' && !keys.includes(key)) keys.push(key);
    }
  }
  if (pkgName !== undefined) {
    for (const ext of reading.extensions) {
      if (ext.name !== pkgName) continue;
      for (const name of ext.names) {
        if (isWorkspaceName(name) && !keys.includes(name)) keys.push(name);
      }
    }
  }
  const links = new Map<string, PackageLink>();
  for (const key of keys) {
    const extender =
      pkgName === undefined || !isWorkspaceName(key)
        ? undefined
        : reading.extensions.find((e) => e.name === pkgName && e.names.includes(key));
    if (extender !== undefined) {
      links.set(key, {
        kind: 'unread',
        reason: `${file}: ${key}: pnpm-workspace.yaml packageExtensions ${extender.key} extends it`,
      });
      continue;
    }
    const ovr = reading.overrides.filter(
      (o) =>
        (o.parent === undefined || (pkgName !== undefined && globMatches(o.parent, pkgName))) &&
        globMatches(o.target, key),
    );
    const link = resolveKey(ctx, reading, key, declsOf(key), ovr);
    if (link !== undefined) links.set(key, link);
  }
  return links.size > 0 ? links : undefined;
}

function hoistRootLinks(
  entry: MutablePackage,
  workspace: ReadonlyMap<string, string>,
  reading: PnpmReading,
): void {
  const names = [...workspace.keys()];
  if (entry.name !== undefined && !names.includes(entry.name)) names.push(entry.name);
  const links = new Map(entry.links ?? []);
  for (const name of names) {
    const source = reading.hoisted(name);
    if (source === undefined || links.has(name)) continue;
    links.set(name, {
      kind: 'unread',
      reason: `${source} may hoist ${name} into the root node_modules`,
    });
  }
  if (links.size > 0) entry.links = links;
}

function isolatedWorkspaceDir(
  startDir: string,
  name: string,
  isolated: ReadonlySet<string>,
  packageJsons: ReadonlyMap<string, PackageJsonFields | TsConfigUnknown>,
): string | undefined {
  for (let current = startDir; ; current = dirOf(current)) {
    if (isolated.has(current)) {
      const entry = packageJsons.get(current);
      if (entry === undefined || entry.kind !== 'package') return undefined;
      const link = entry.links?.get(name);
      if (link !== undefined) return link.kind === 'workspace' ? link.dir : undefined;
    }
    if (current === '') return undefined;
  }
}

const NOT_HELD = 'a package the workspace does not hold';

/** The workspace package directory a `node_modules` extends path reaches through its link, if any. */
function linkedTarget(path: string, ctx: ChainContext): string | undefined {
  const parts = path.split('/');
  const at = parts.indexOf('node_modules');
  const owner = parts.slice(0, at).join('/');
  const cut = parts[at + 1]?.startsWith('@') ? 2 : 1;
  const name = parts.slice(at + 1, at + 1 + cut).join('/');
  const rest = parts.slice(at + 1 + cut);
  if (rest.length === 0 || rest.includes('node_modules')) return undefined;
  let dir: string | undefined;
  if (ctx.isolated !== undefined) {
    const entry = ctx.isolated.has(owner) ? ctx.packageJsons.get(owner) : undefined;
    const link = entry?.kind === 'package' ? entry.links?.get(name) : undefined;
    dir = link?.kind === 'workspace' ? link.dir : undefined;
  } else if (owner === '' && !('kind' in ctx.workspace)) dir = ctx.workspace.get(name);
  return dir === undefined ? undefined : joinInside(dir, rest.join('/'));
}

function packageTarget(
  file: string,
  spec: string,
  ctx: ChainContext,
  bad: (tail: string) => TsConfigUnknown,
): string | TsConfigUnknown {
  const cut = spec.startsWith('@') ? 2 : 1;
  const name = spec.split('/').slice(0, cut).join('/');
  const sub = spec.split('/').slice(cut).join('/');
  const dir =
    ctx.isolated !== undefined
      ? isolatedWorkspaceDir(dirOf(file), name, ctx.isolated, ctx.packageJsons)
      : 'kind' in ctx.workspace
        ? undefined
        : ctx.workspace.get(name);
  if (dir === undefined) return bad(NOT_HELD);
  const pkg = ctx.packageJsons.get(dir);
  if (pkg?.kind === 'package' && pkg.exports !== undefined)
    return bad('through exports, which the engine does not read');
  const field = ctx.rawPackages.get(dir)?.tsconfig;
  const rel = sub !== '' ? sub : typeof field === 'string' ? field : 'tsconfig.json';
  return joinInside(dir, rel) ?? bad('which the engine does not read');
}

/** The extends target `path` as a path, or its unknown: the `node_modules` link rule (decision 470 (e)). */
function directTarget(
  file: string,
  spec: string,
  ctx: ChainContext,
  bad: (tail: string) => TsConfigUnknown,
): string | TsConfigUnknown {
  const joined = spec.startsWith('/')
    ? insideRoot(ctx.rootPath, spec)
    : joinInside(dirOf(file), spec);
  if (joined === undefined) return bad('outside the workspace');
  if (!joined.split('/').includes('node_modules')) return joined;
  return linkedTarget(joined, ctx) ?? bad(NOT_HELD);
}

function extendsTarget(file: string, spec: string, ctx: ChainContext): string | TsConfigUnknown {
  const bad = (tail: string): TsConfigUnknown => unk(`${file}: extends ${spec}, ${tail}`);
  const direct = spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/');
  const path = direct ? directTarget(file, spec, ctx, bad) : packageTarget(file, spec, ctx, bad);
  if (typeof path !== 'string') return path;
  if (isWorkspacePath(path)) ctx.wanted?.add(path);
  const json = `${path}.json`;
  if (!path.endsWith('.json') && isWorkspacePath(json)) ctx.wanted?.add(json);
  if (ctx.files.has(path)) return path;
  if (!path.endsWith('.json') && ctx.files.has(`${path}.json`)) return `${path}.json`;
  return bad('which the engine does not read');
}

/** Whether `text` holds `${configDir}` once, at its start (decision 470 (d)): a template to resolve late. */
const isTemplate = (text: string): boolean =>
  text.startsWith(CONFIG_DIR) && !text.includes(CONFIG_DIR, CONFIG_DIR.length);
const templateRest = (text: string): string => text.slice(CONFIG_DIR.length);

function substitutionProblem(sub: string): string | undefined {
  if (sub.includes(CONFIG_DIR) && !isTemplate(sub)) {
    return `uses ${CONFIG_DIR}, which the engine does not read`;
  }
  if (sub.startsWith('/')) return 'is absolute, which the engine does not read';
  return sub.split('*').length > 2 ? 'holds more than one *' : undefined;
}
/** The flags ts-path's SOURCE and TARGET read (composite, jsx, module resolution, customConditions). */
function readCompilerFlags(options: JsonObject, settings: Settings): string | undefined {
  if (typeof options.composite === 'boolean') settings.composite = options.composite;
  for (const key of ['jsx', 'moduleResolution', 'module'] as const) {
    const raw = options[key];
    if (typeof raw === 'string') settings[key] = raw.toLowerCase();
  }
  if (options.customConditions === undefined) return undefined;
  const conditions = strings(options.customConditions);
  if (conditions === undefined) return 'customConditions is not a list of strings';
  settings.customConditions = conditions;
  return undefined;
}

function ownSettings(
  file: string,
  obj: JsonObject,
  options: JsonObject,
  rootPath: string,
): ChainResult {
  const bad = (detail: string): TsConfigUnknown => unk(`${file}: ${detail}`);
  const dir = dirOf(file);
  const settings: Settings = {};
  const baseRaw = options.baseUrl;
  if (typeof baseRaw === 'string') {
    if (baseRaw.includes(CONFIG_DIR) && !isTemplate(baseRaw))
      return bad(`baseUrl uses ${CONFIG_DIR}, which the engine does not read`);
    if (isTemplate(baseRaw)) settings.baseUrl = { rest: templateRest(baseRaw) };
    else {
      const baseUrl = baseRaw.startsWith('/')
        ? insideRoot(rootPath, baseRaw)
        : joinInside(dir, baseRaw);
      if (baseUrl === undefined) return bad('baseUrl lies outside the workspace');
      settings.baseUrl = baseUrl;
    }
  } else if (baseRaw !== undefined) return bad('baseUrl is not a string');
  const pathsRaw = options.paths;
  if (pathsRaw !== undefined) {
    if (!isObject(pathsRaw)) return bad('paths is not an object');
    const entries: PathEntry[] = [];
    for (const pattern of Object.keys(pathsRaw)) {
      if (pattern.split('*').length > 2)
        return bad(`paths pattern ${pattern} holds more than one *`);
      const subs = strings(pathsRaw[pattern], { filled: true });
      if (subs === undefined) return bad(`paths ${pattern} is not a non-empty list of strings`);
      for (const sub of subs) {
        const problem = substitutionProblem(sub);
        if (problem !== undefined) return bad(`paths ${pattern} substitution ${sub} ${problem}`);
      }
      entries.push({ pattern, substitutions: subs });
    }
    settings.paths = { declaring: dir, entries };
  }
  // Read only for ts-path's output redirect: one the engine cannot read is left out, never unknown.
  for (const key of DIR_OPTIONS) {
    const raw = options[key];
    if (typeof raw !== 'string') continue;
    if (isTemplate(raw)) settings[key] = { rest: templateRest(raw) };
    else if (!raw.includes(CONFIG_DIR)) {
      const resolved = raw.startsWith('/') ? insideRoot(rootPath, raw) : joinInside(dir, raw);
      if (resolved !== undefined) settings[key] = resolved;
    }
  }
  const problem = readCompilerFlags(options, settings);
  if (problem !== undefined) return bad(problem);
  if (Array.isArray(obj.files)) settings.files = obj.files;
  if (Array.isArray(obj.include)) settings.include = obj.include;
  return { kind: 'settings', settings };
}

function chain(file: string, ctx: ChainContext): ChainResult {
  if (ctx.stack.has(file)) return unk(`${file}: extends cycle`);
  ctx.stack.add(file);
  try {
    const read = readObject(file, ctx.files);
    if (read.kind === 'unknown') return read;
    const obj = read.value;
    const compilerOptions = obj.compilerOptions === undefined ? {} : obj.compilerOptions;
    if (!isObject(compilerOptions)) return unk(`${file}: compilerOptions is not an object`);
    const layers: Settings[] = [];
    const extend = obj.extends;
    if (extend !== undefined) {
      const list = strings(extend, { bare: true, items: true });
      if (list === undefined) return unk(`${file}: extends is not a string or a list of strings`);
      for (const spec of list) {
        const target = extendsTarget(file, spec, ctx);
        if (typeof target !== 'string') return target;
        const base = chain(target, ctx);
        if (base.kind === 'unknown') return base;
        layers.push(base.settings);
      }
    }
    const own = ownSettings(file, obj, compilerOptions, ctx.rootPath);
    if (own.kind === 'unknown') return own;
    layers.push(own.settings);
    const settings: Settings = {};
    for (const layer of layers) Object.assign(settings, layer);
    return { kind: 'settings', settings };
  } finally {
    ctx.stack.delete(file);
  }
}

const PATH_READING_RESOLUTIONS: ReadonlySet<string> = new Set(['node16', 'nodenext', 'bundler']);
const PATH_READING_MODULES: ReadonlySet<string> = new Set([
  'node16',
  'node18',
  'node20',
  'nodenext',
  'preserve',
]);

/** TypeScript's getEmitModuleResolutionKind: whether the effective settings read `customConditions`. */
function readsConditions({ moduleResolution, module }: Settings): boolean {
  if (moduleResolution !== undefined) return PATH_READING_RESOLUTIONS.has(moduleResolution);
  return module !== undefined && PATH_READING_MODULES.has(module);
}

/** `to` as a path from directory `from`, `..` segments as needed (both workspace paths). */
function relativeTo(from: string, to: string): string {
  const a = from === '' ? [] : from.split('/');
  const b = to === '' ? [] : to.split('/');
  let shared = 0;
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
  const parts = [...a.slice(shared).map(() => '..'), ...b.slice(shared)];
  return parts.length === 0 ? '.' : parts.join('/');
}

/** A directory option against the leaf's directory (`${configDir}`, decision 470 (d)); undefined: outside. */
function leafDir(value: DirValue | undefined, dir: string): string | undefined {
  return typeof value === 'object' ? joinInside(dir, `./${value.rest}`) : value;
}

/** The `paths` setting with each leading-`${configDir}` substitution resolved against the leaf. */
function leafPaths(
  path: string,
  paths: NonNullable<Settings['paths']>,
  base: string,
): TsPathsSetting | TsConfigUnknown {
  const entries: PathEntry[] = [];
  for (const { pattern, substitutions } of paths.entries) {
    const resolved: string[] = [];
    for (const sub of substitutions) {
      if (!isTemplate(sub)) {
        resolved.push(sub);
        continue;
      }
      const inside = joinInside(dirOf(path), `./${templateRest(sub)}`);
      if (inside === undefined) {
        return unk(`${path}: paths ${pattern} substitution ${sub} lies outside the workspace`);
      }
      resolved.push(relativeTo(base, inside));
    }
    entries.push({ pattern, substitutions: resolved });
  }
  return { base, entries };
}

/** The effective settings' conditions, ts-path's output redirect and path settings, as one tsconfig. */
function tsconfigOf(path: string, settings: Settings): TsConfigSettings | TsConfigUnknown {
  const dir = dirOf(path);
  const baseUrl = leafDir(settings.baseUrl, dir);
  if (settings.baseUrl !== undefined && baseUrl === undefined) {
    return unk(`${path}: baseUrl lies outside the workspace`);
  }
  const paths =
    settings.paths === undefined
      ? undefined
      : leafPaths(path, settings.paths, baseUrl ?? settings.paths.declaring);
  if (paths !== undefined && 'kind' in paths) return paths;
  const [outDir, rootDir, declarationDir] = DIR_OPTIONS.map((key) => leafDir(settings[key], dir));
  const conditions = settings.customConditions;
  return {
    kind: 'tsconfig',
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(outDir !== undefined ? { outDir } : {}),
    ...(rootDir !== undefined ? { rootDir } : {}),
    ...(declarationDir !== undefined ? { declarationDir } : {}),
    ...(settings.composite === true ? { composite: true as const } : {}),
    ...(settings.jsx === 'preserve' ? { jsxPreserve: true as const } : {}),
    ...(conditions !== undefined && conditions.length > 0 && readsConditions(settings)
      ? { customConditions: conditions }
      : {}),
  };
}

/**
 * One `tsconfig.json` or `jsconfig.json` as `buildTsProject` stores it: CHAIN's unknown, else the
 * settings, and a config whose effective `files` and `include` are empty is unknown with
 * `governsNoFile` (sprint 9J, controller decision 407).
 */
function readConfig(path: string, ctx: ChainContext): TsConfigSettings | TsConfigUnknown {
  ctx.stack.clear();
  const result = chain(path, ctx);
  if (result.kind === 'unknown') return result;
  const { include, files: kept } = result.settings;
  const governsNone =
    (include?.length === 0 && (kept === undefined || kept.length === 0)) ||
    (include === undefined && kept?.length === 0);
  if (governsNone) {
    return {
      kind: 'unknown',
      reason: `${path}: governs no file (files and include empty)`,
      governsNoFile: true,
    };
  }
  return tsconfigOf(path, result.settings);
}

/**
 * Whether the walk's file at `path` is configuration the engine reads: its last segment is
 * `package.json`, or starts with `tsconfig` or `jsconfig` and ends with `.json` (`tsconfig.json`,
 * `jsconfig.json`, `tsconfig.base.json`, `jsconfig.base.json`, `tsconfig-build.json`; sprint 9J,
 * controller decision 407); or (sprint W1) `path` is exactly one of the
 * workspace root's `pnpm-workspace.yaml`, `.npmrc`, `.pnpmfile.cjs`, `.pnpmfile.mjs`, `bun.lock`
 * and `bunfig.toml` (the same name in a subdirectory is not read: the package managers read the
 * root's).
 */
export function isTsProjectFile(path: WorkspacePath): boolean {
  if (LINKER_FILE_SET.has(path)) return true;
  const name = baseName(path);
  return (
    name === 'package.json' ||
    (name.startsWith('tsconfig') && name.endsWith('.json')) ||
    (name.startsWith('jsconfig') && name.endsWith('.json'))
  );
}

/**
 * The file's bytes as UTF-8 text, a leading byte order mark dropped; `undefined` when they are not
 * valid UTF-8.
 */
export function decodeConfigText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * JSON as tsconfig files allow it (and TypeScript reads package.json the same way): `//` comments to
 * the end of the line and `/* *\/` comments, outside strings, count as whitespace, and a `,` that
 * only whitespace and comments separate from the next `}` or `]` is dropped; the rest is
 * `JSON.parse`d. `undefined` when that fails or a block comment is not closed. No other leniency.
 */
export function parseJsonc(text: string): JsonValue | undefined {
  let out = '';
  let commaAt: number | undefined;
  for (let i = 0; i < text.length;) {
    const c = text.charAt(i);
    const d = text.charAt(i + 1);
    if (c === '"') {
      commaAt = undefined;
      const start = i;
      i += 1;
      while (i < text.length && text.charAt(i) !== '"') i += text.charAt(i) === '\\' ? 2 : 1;
      if (i < text.length) i += 1;
      out += text.slice(start, i);
      continue;
    }
    if (c === '/' && (d === '/' || d === '*')) {
      if (d === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end === -1) return undefined;
        i = end + 2;
      } else {
        const nl = text.indexOf('\n', i + 2);
        i = nl === -1 ? text.length : nl;
      }
      out += ' ';
      continue;
    }
    if (c === ',') commaAt = out.length;
    else if (c === '}' || c === ']') {
      if (commaAt !== undefined) out = `${out.slice(0, commaAt)} ${out.slice(commaAt + 1)}`;
      commaAt = undefined;
    } else if (!' \t\n\r'.includes(c)) commaAt = undefined;
    out += c;
    i += 1;
  }
  try {
    const value: JsonValue = JSON.parse(out);
    return value;
  } catch {
    return undefined;
  }
}

/**
 * The reason a workspace with no root package.json gives for `workspacePackages`: not a warning, a
 * workspace need not have one.
 */
export const NO_ROOT_PACKAGE_JSON = 'no package.json at the workspace root was read';

/**
 * The root files that shape how a package manager links the workspace (sprint W1), in the order
 * `unreadLinkerFiles` looks at them; `isTsProjectFile` accepts each.
 */
export const LINKER_FILES: readonly WorkspacePath[] = LINKER_FILE_NAMES.filter(isWorkspacePath);

/** What is at a root path, by lstat: a symlink (never followed), a regular file, or nothing else. */
export type LinkerFileLook =
  | { readonly kind: 'symlink' }
  | { readonly kind: 'file'; readonly sizeBytes: number }
  | undefined;

/** The walk's rules for a root file, as the walk (or the watch) applied them. */
export interface LinkerWalk {
  /** `createAdmission(...).check(path, 'file', sizeBytes)` with the walk's options and .gitignore. */
  readonly check: (path: WorkspacePath, sizeBytes: number) => AdmissionVerdict;
  /** The walk's .gitignore rules' `ignores(path, false)`. */
  readonly ignored: (path: WorkspacePath) => boolean;
  /** The walk's size limit (`maxFileSizeBytes`, default DEFAULT_MAX_FILE_SIZE_BYTES). */
  readonly maxFileSizeBytes: number;
}

/**
 * The linker files present at the workspace root that `texts` lacks because the walk did not read
 * them (sprint W1, controller decision 349b (a): never read hoisted, or no setting, silently when
 * such a file exists). For each of LINKER_FILES in order, `look(path)` (awaited one at a time):
 * - `undefined` (absent, a directory, anything else): nothing;
 * - a symlink: `<path>: present but not read (a symlink, which the walk does not follow)`;
 * - a file of S bytes: `walk.ignored(path)`, `<path>: present but not read (ignored by .gitignore)`;
 *   else by `walk.check(path, S)`: `'excluded'`, `<path>: present but not read (excluded by the
 *   walk's include or exclude patterns)`; `'too-large'`, `<path>: present but not read (S bytes,
 *   over the walk's <walk.maxFileSizeBytes>-byte limit)`; `'admitted'`, nothing when `texts` holds
 *   `path`, else `<path>: present but not read (the walk could not read it)`.
 * A path in the result may be in `texts` (a watch keeps the text it last read of a file the session
 * then refused): `buildTsProject` reads the result first. Member-root copies are not looked at: pnpm reads only the root
 * pnpm-workspace.yaml and its root settings, and bun installs from the root bun.lock and bunfig.toml.
 */
export async function unreadLinkerFiles(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  look: (path: WorkspacePath) => Promise<LinkerFileLook>,
  walk: LinkerWalk,
): Promise<ReadonlyMap<WorkspacePath, string>> {
  // REAL (sprint W1, round two).
  const out = new Map<WorkspacePath, string>();
  const record = (path: WorkspacePath, detail: string): void => {
    out.set(path, `${path}: present but not read (${detail})`);
  };
  for (const path of LINKER_FILES) {
    // oxlint-disable-next-line no-await-in-loop -- spec awaits look(path) one at a time in LINKER_FILES order
    const found = await look(path);
    if (found === undefined) continue;
    if (found.kind === 'symlink') {
      record(path, 'a symlink, which the walk does not follow');
      continue;
    }
    if (walk.ignored(path)) {
      record(path, 'ignored by .gitignore');
      continue;
    }
    const verdict = walk.check(path, found.sizeBytes);
    if (verdict === 'excluded') {
      record(path, "excluded by the walk's include or exclude patterns");
    } else if (verdict === 'too-large') {
      record(
        path,
        `${String(found.sizeBytes)} bytes, over the walk's ${String(walk.maxFileSizeBytes)}-byte limit`,
      );
    } else if (verdict === 'admitted' && !texts.has(path)) {
      record(path, 'the walk could not read it');
    }
  }
  return out;
}

/**
 * The reason `workspacePackages` is unknown when the root holds both a pnpm-workspace.yaml and a
 * package.json `workspaces` (sprint W1, controller decision 349a Q4): pnpm reads only the first,
 * bun, npm and yarn only the second, and the engine cannot tell which manager installs.
 */
export const BOTH_MANIFESTS =
  'pnpm-workspace.yaml and package.json workspaces are both present: the engine cannot tell which manager links the workspace';

/**
 * Whether `version` satisfies the `workspace:` range `range`, read narrowly (sprint W1, controller
 * decision 349a Q3 A; node-semver's rules for these forms). `undefined` unless `version` is
 * `MAJOR.MINOR.PATCH` (each part `0` or digits not starting with `0`, at most
 * Number.MAX_SAFE_INTEGER) and `range` is one of:
 * - that form: `version` equal to it, part by part;
 * - `~` then that form: at least it, with the same MAJOR and MINOR;
 * - `^` then that form: at least it, with the same MAJOR when its MAJOR is not 0, else the same MAJOR
 *   and MINOR when its MINOR is not 0, else equal to it.
 * Anything else (a prerelease, build metadata, `x`, `*`, `>=`, `||`, a hyphen range, a space, a
 * leading `v` or `=`) is `undefined`: the engine does not evaluate it.
 */
export function workspaceRangeSatisfied(version: string, range: string): boolean | undefined {
  // REAL (sprint W1): the narrow evaluator.
  const v = parseTriple(version);
  if (v === undefined) return undefined;
  const op = range.startsWith('~') || range.startsWith('^') ? range[0] : '';
  const r = parseTriple(op === '' ? range : range.slice(1));
  if (r === undefined) return undefined;
  const [vMaj, vMin, vPat] = v;
  const [rMaj, rMin, rPat] = r;
  if (op === '') return vMaj === rMaj && vMin === rMin && vPat === rPat;
  if (op === '~') return vMaj === rMaj && vMin === rMin && vPat >= rPat;
  if (rMaj !== 0) return vMaj === rMaj && (vMin > rMin || (vMin === rMin && vPat >= rPat));
  if (rMin !== 0) return vMaj === 0 && vMin === rMin && vPat >= rPat;
  return vMaj === 0 && vMin === 0 && vPat === rPat;
}

/**
 * Builds the TsProjectConfig of `texts` (every walked path `isTsProjectFile` accepts, mapped to
 * `decodeConfigText` of its bytes, `undefined` when unreadable), `rootPath` being the workspace root,
 * absolute, and `unread` (sprint W1, controller decision 349b (a); default empty) the root linker
 * files present on disk that the walk did not read, each mapped to its reason (`unreadLinkerFiles`'s
 * result). A path `unread` holds is read from it at each step below, whatever `texts` holds for it
 * (a watch keeps the text it last read of a file the session then refused). Pure. Directories as TsProjectConfig says (`''` the
 * root); `dir(P)` is P without its last segment. JOIN(D, R): D's segments then R's, split on `/`, `''` and `.` dropped, `..` popping one;
 * popping above the root is OUTSIDE. READ(P): `undefined` text, unknown `<P>: could not be read as
 * UTF-8 text`; `parseJsonc` undefined, unknown `<P>: not valid JSON`; not a JSON object (an array,
 * null, a primitive), unknown `<P>: not a JSON object`; else that object. Each map holds its entries
 * in `texts` order.
 *
 * packageJsons: per path P whose last segment is `package.json`, at `dir(P)`: READ(P)'s unknown, else
 * `{ kind: 'package' }` plus `name`, `types`, `typings`, `main` when strings, and `exports`,
 * `imports` as written when present (null included); when there is one, `localDependencies`: the
 * keys of its `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`
 * objects, in that order and each list's key order, whose value is a string starting `file:`,
 * `link:`, `portal:` or `workspace:` (sprint 87 part 2; `workspace:` since sprint W1); and, when
 * those lists declare one, `links` (sprint W1): each key K whose value V is a string, in the same
 * order, mapped to LINK(dir(P), K, V). A key a later list declares again keeps its first place; when
 * its LINK is not deep-equal to the one kept, the kept one becomes `unread` `<P>: <K> is declared
 * more than once with different links`. In PNPM mode with workspacePackages known, `links` is
 * PLINKS(P) instead, and the root's gains HOIST's entries (sprint 11F); either way `links` is
 * present only when it holds an entry.
 *
 * workspacePackages and isolated (decision 214 (c); sprint W1, controller decision 349a), the first
 * unknown found wins (an unknown map has no `isolated`; a hoisted one neither):
 * - no root `package.json` in `texts`: unknown NO_ROOT_PACKAGE_JSON; its entry unknown: that unknown.
 * - PNPM, when `texts` or `unread` holds `pnpm-workspace.yaml` (pnpm.io/workspaces: pnpm reads only that name,
 *   at the workspace root), in this order:
 *   1. the root package.json has `workspaces` (any value): unknown BOTH_MANIFESTS.
 *   2. In `unread`: unknown with its reason. Its text `undefined`: unknown `pnpm-workspace.yaml: could not be read as UTF-8 text`. `yaml`'s
 *      `parseDocument` reporting any error or warning (a duplicate key, two documents, ...), or its
 *      `toJS()` throwing: unknown `pnpm-workspace.yaml: not valid YAML`. An empty or null document
 *      reads as an empty mapping; any other value that is not a mapping: unknown
 *      `pnpm-workspace.yaml: not a YAML mapping`.
 *   3. `.npmrc` in `unread`: unknown with its reason; in `texts` with its text `undefined`: unknown
 *      `.npmrc: could not be read as UTF-8 text`. Then READING = `readPnpmSettings(the mapping, the
 *      .npmrc text (undefined without one), ROOTSPEC)` (sprint 11F, controller decision 467; every
 *      setting read for what it does to the map, pnpm-reading.ts), ROOTSPEC(X) the root
 *      package.json's first string value for X in `dependencies`, `devDependencies`,
 *      `peerDependencies` and `optionalDependencies`: its unknown.
 *   4. `.pnpmfile.cjs`, then `.pnpmfile.mjs`, in `texts` or `unread` (a readPackage hook can rewrite any
 *      dependency): unknown `<file>: a pnpmfile, which the engine does not read`.
 *   5. The root package.json's `pnpm`, when a JSON object, holding `overrides`, then
 *      `packageExtensions`: unknown `package.json: pnpm.<key> is set, which the engine does not
 *      read`; its `resolutions` present (pnpm reads it as overrides): unknown `package.json:
 *      resolutions is set, which the engine does not read`.
 *   6. `packages`: absent or null, no patterns; a list of strings, those; else unknown
 *      `pnpm-workspace.yaml: packages is not a list of strings`.
 *   7. PATTERNS(`pnpm-workspace.yaml: packages`), then MEMBERS.
 *   8. Else MEMBERS' map, and `isolated` (pnpm's default `nodeLinker: isolated`): `''` and every
 *      member directory, named or not, in `texts` order; and every package.json's `links` is
 *      PLINKS (below), then HOIST. A `dependenciesMeta.<N>.injected` (sprint 11F, decision 467 (b):
 *      pnpm.io/package_json, a hard-linked copy of the workspace package instead of a symlink) is
 *      read as the link it copies.
 * - Else the root package.json's `workspaces` (npm, yarn and bun): absent, no patterns; an array of
 *   strings, those; an object whose `packages` is absent, none; an array of strings, those;
 *   anything else, unknown `package.json: workspaces is neither a list of strings nor { packages }`.
 *   When there are patterns, BUN reads the linker (bun.com/docs/pm/isolated-installs), in order:
 *   1. `bunfig.toml` in `unread`: unknown with its reason. In `texts`: its text `undefined`, unknown `bunfig.toml: could not be read as
 *      UTF-8 text`; a line whose text before its first `#` holds `linker` (TOML is not parsed, so
 *      any such mention counts): unknown `bunfig.toml: sets linker, which the engine does
 *      not read`.
 *   2. `bun.lock` in `unread`: unknown with its reason. In `texts`: READ(`bun.lock`)'s unknown; its `configVersion` absent or 0, hoisted;
 *      1, isolated; any other value, unknown `bun.lock: configVersion <JSON.stringify of it> is not
 *      read`. No `bun.lock`: hoisted.
 *   Then PATTERNS(`package.json: workspaces`), then MEMBERS. The map is MEMBERS'; `isolated`, when
 *   bun.lock reads isolated, is `''` and every member directory, as for pnpm.
 * - PATTERNS(PREFIX): each pattern W: a leading `!` makes it a negation; then a leading `./` and a
 *   trailing `/` go. It is unknown `<PREFIX> pattern <W> is not read` when it is then empty, starts
 *   with `/`, holds a `..` segment, or holds `{ } [ ] ( ) !` or a backslash.
 * - MEMBERS: each other package.json path P, in `texts` order, whose directory has no `node_modules`
 *   segment and which matches a pattern and no negation, each pattern as `compileMatcher` of `/` +
 *   the pattern + `/package.json`, P tested as a file (sprint W1: so `packages/*` admits
 *   `packages/a` and not `packages`, and `packages/**` admits both, as pnpm and npm read them).
 *   A member's unknown entry makes the map that unknown; a member with no `name` is passed over; a
 *   second member with a name already taken, unknown `two workspace packages are named <name>:
 *   <first directory>, <second directory>`; else each member's name -> its directory.
 *
 * LINK(D, K, V) (sprint W1; pnpm.io/workspaces "Workspace protocol", where bun agrees), F being D's
 * package.json path (`package.json` at the root):
 * - V starts `file:`, `link:` or `portal:`: `unread` `<F>: <K> <V>: a local directory the engine
 *   does not link`.
 * - V starts `workspace:`, S being the rest. workspacePackages unknown: `unread` with its reason.
 *   Else:
 *   - S is `.` or `..`, or starts `./` or `../` (a relative path): X = JOIN(D, S); OUTSIDE, `unread`
 *     `<F>: <K> <V>: a directory outside the workspace`; X has a `packageJsons` entry, `workspace`
 *     X; else `missing` `<F>: <K> <V> names no package.json the walk read`.
 *   - Else NAME and RANGE: when S holds an `@` after its first character, NAME is S up to that `@`
 *     and RANGE the rest (an alias, `workspace:<name>@<range>`); else NAME is K and RANGE is S.
 *     TARGET is workspacePackages' directory for NAME, else `''` when the root package.json's `name`
 *     is NAME; none: `missing` `<F>: <K> <V> names no workspace package the walk read`.
 *   - RANGE `''`, `*`, `^` or `~`: `workspace` TARGET. Else VERSION is TARGET's package.json
 *     `version` when a string (else `unread` `<F>: <K> <V>: the range is not read`), and
 *     `workspaceRangeSatisfied(VERSION, RANGE)` is true: `workspace` TARGET; false: `missing` `<F>:
 *     <K> <V>: <NAME> <VERSION> does not satisfy <RANGE>`; undefined: `unread` `<F>: <K> <V>: the
 *     range is not read`.
 * - Any other V, in PNPM mode: `remote` (with workspacePackages unknown; with it known, PLINKS
 *   reads such a V through PLAIN).
 * - Any other V otherwise (package.json `workspaces`; sprint W1, controller decision 349b Q10: bun
 *   links a project for a plain spec its version satisfies, under either linker, as npm does), with
 *   TARGET found for NAME = K as above (none, or workspacePackages unknown: `remote`): V `*` or `''`,
 *   `workspace` TARGET; else VERSION is TARGET's package.json `version` when a string (else `unread`
 *   `<F>: <K> <V>: the range is not read`), and `workspaceRangeSatisfied(VERSION, V)` true:
 *   `workspace` TARGET; false: `remote` (the manager installs it from the registry); undefined:
 *   `unread` `<F>: <K> <V>: the range is not read` (`catalog:`, `npm:`, a dist-tag, `1.x`, ...).
 *
 * PLINKS(P) (sprint 11F, controller decision 467), PNPM with workspacePackages known, F P's
 * package.json path, D its directory, NAME_P its `name` when a string. A WORKSPACE NAME is a
 * workspacePackages key or the root package.json's `name`. Each K, the declared keys in `links`'
 * order (each list's string values, list then key order, each once) then each workspace name an
 * EXTENDING entry lists that P does not declare (in READING's order, each once), maps to:
 * - EXTENDED: READING.extensions' first entry E with `E.name` equal to NAME_P whose `names` hold K,
 *   K a workspace name (pnpm.io/settings/dependency-resolution "packageExtensions" adds fields to
 *   that package's manifest): `unread` `<F>: <K>: pnpm-workspace.yaml packageExtensions <E.key>
 *   extends it`. Any other extension changes no link (it adds a registry dependency, or extends a
 *   package that is no project).
 * - Else, OVR being READING.overrides' entries, in order, whose `parent` is absent or matches
 *   NAME_P (`globMatches`; NAME_P absent: only those without a parent) and whose `target` matches K:
 *   each COMBINATION gives COMBINE's link or none. A combination takes, for each list's declaration
 *   of K, its own spec or the spec of any one entry of OVR (pnpm.io: without a suffix an override
 *   rewrites all four lists; a spec `undefined` removes the declaration), and one value of each of
 *   READING's linkWorkspacePackages, preferWorkspacePackages and autoInstallPeers. Every combination
 *   giving none: K has no entry; every one giving deep-equal links: that link; else `unread`
 *   `<F>: <K>: the link depends on <SOURCES>`, SOURCES joined by `, `: `pnpm-workspace.yaml
 *   overrides <selector>` per entry of OVR, then `.npmrc <key>` per READING.unsettled key.
 * COMBINE(the declarations, LINKWS, PREFER, PEERS):
 * - Declarations in `dependencies`, `devDependencies` or `optionalDependencies`: each one's ONE; all
 *   deep-equal: that link; else `unread` `<F>: <K> is declared more than once with different
 *   links`. A `peerDependencies` declaration beside one plays no part (decision 467 (d): pnpm
 *   installs the regular declaration, which satisfies the peer).
 * - Else a `peerDependencies` declaration V: K no workspace name, ONE(V). Else
 *   (pnpm.io/settings/peer-dependencies "autoInstallPeers": "any missing non-optional peer
 *   dependencies are automatically installed"; an optional one only when a version in range is
 *   already there): PEERS false, none (nothing installed; the file's walk goes on); P's
 *   `peerDependenciesMeta` a JSON object whose K entry is a JSON object whose `optional` is `true`,
 *   `unread` `<F>: <K> <V>: an optional peer dependency, which pnpm installs only when a version in
 *   range is already there`; V starting `workspace:`, ONE(V); else `unread` `<F>: <K> <V>: a peer
 *   dependency pnpm installs itself, which the engine does not place`.
 * - No declaration: none.
 * ONE(V): V null, `unread` `<F>: <K>: an override writes a spec the engine does not read`; V
 * starting `file:`, `link:`, `portal:` or `workspace:`, LINK(D, K, V); else PLAIN(V):
 * - LINKWS false: `remote` (pnpm.io/workspaces "linkWorkspacePackages", default false: a plain
 *   range comes from the registry).
 * - NAME and RANGE: V starting `npm:` (an alias), REST its rest: NAME is REST up to its first `@`
 *   after its first character, RANGE the text after that `@` (`''` without one); else NAME K and
 *   RANGE V. TARGET as in LINK; none: `remote`. VERSION TARGET's package.json `version` when a
 *   string, else `unread` `<F>: <K> <V>: the range is not read`.
 * - SATISFIED: RANGE `''` or `*`, true when `workspaceRangeSatisfied(VERSION, VERSION)` is true (a
 *   MAJOR.MINOR.PATCH version), else undefined; any other RANGE, `workspaceRangeSatisfied(VERSION,
 *   RANGE)`. false: `remote`; undefined: `unread` `<F>: <K> <V>: the range is not read`; true:
 *   PREFER true, `workspace` TARGET; false, `unread` `<F>: <K> <V>: pnpm links <NAME> only when the
 *   registry holds no newer version in range (preferWorkspacePackages is false)` (pnpm.io/workspaces
 *   "preferWorkspacePackages": local packages win "even if there is a newer version of the package
 *   in the registry" only with it).
 * HOIST: when the root package.json's entry is a package, each WORKSPACE NAME N (workspacePackages'
 * keys in order, then the root's `name`, each once) for which READING.hoisted(N) is a source S and
 * the root's `links` hold no N: the root's `links` gain N -> `unread` `<S> may hoist <N> into the
 * root node_modules` (pnpm.io/settings/node-modules "hoistWorkspacePackages": a direct dependency of
 * the same name wins; every project's file reaches the root node_modules last).
 *
 * tsconfigs (decision 214 (b)): per path P whose last segment is exactly `tsconfig.json`, at
 * `dir(P)`. CHAIN(F), given the files already on the way (F among them: unknown `<F>: extends
 * cycle`), the first unknown found wins, in this order:
 * 1. READ(F).
 * 2. `compilerOptions`: absent counts as `{}`; not a JSON object: unknown `<F>: compilerOptions is
 *    not an object`.
 * 3. `extends`: absent, none; a non-empty string, one; an array of non-empty strings, those in order;
 *    else unknown `<F>: extends is not a string or a list of strings`. Each E names file X:
 *    - relative (starts `./` or `../`): X = JOIN(dir(F), E); absolute (starts `/`): JOIN('', the rest)
 *      when E starts with `rootPath/`, else OUTSIDE; OUTSIDE: unknown `<F>: extends <E>, outside the
 *      workspace`. When that path has a `node_modules` segment (sprint 11G, decision 470 (e)) it is
 *      read as `<owner>/node_modules/<name>/<rest>` (name one segment, two when it starts `@`): with
 *      `isolated`, OWNER must be an `isolated` directory whose package.json `links` hold name as a
 *      `workspace` link, X = that link's dir joined with rest; without, OWNER must be `''` and
 *      `workspacePackages` (known) hold name, X = its dir joined with rest; anything else (no such
 *      link, rest empty, another `node_modules` in rest): unknown `<F>: extends <E>, a package the
 *      workspace does not hold`;
 *    - any other E is a package N or N/S (N is E's first segment, or its first two when E starts
 *      with `@`): D is `workspacePackages`' directory for N; with `isolated` (sprint W1), the `dir`
 *      of the link the nearest project at or above dir(F) whose `links` hold N declares, when that
 *      link is `workspace`; else (the map unknown, no entry, no project declaring N, or a link of
 *      another kind) unknown `<F>: extends <E>, a package the workspace does not hold`; D's package.json with
 *      `exports`: unknown `<F>: extends <E>, through exports, which the engine does not read`;
 *      with S, X = JOIN(D, S); without, X = JOIN(D, the package.json's `tsconfig` when a string, else
 *      `tsconfig.json`);
 *    - when `wanted` is given, every X computed here (after the checks above pass, whether or not
 *      `texts` holds it) is added to it, and X + `.json` when X does not end `.json`;
 *    - X is X itself when `texts` holds it, else X + `.json` when X does not end `.json` and `texts`
 *      holds that, else unknown `<F>: extends <E>, which the engine does not read`. Then CHAIN(X).
 * 4. Its own settings: `baseUrl` not a string, unknown `<F>: baseUrl is not a string`; holding
 *    `${configDir}` anywhere but once at its start, unknown `<F>: baseUrl uses ${configDir}, which
 *    the engine does not read`; one at its start is kept as a template (below); the
 *    directory JOIN(dir(F), it) (absolute: as for extends), OUTSIDE unknown `<F>: baseUrl lies outside
 *    the workspace`. `paths` not a JSON object, unknown `<F>: paths is not an object`; each pattern K
 *    in key order: holding two `*`, unknown `<F>: paths pattern <K> holds more than one *`; its value
 *    not a non-empty array of strings, unknown `<F>: paths <K> is not a non-empty list of strings`;
 *    each substitution V in order: holding `${configDir}` anywhere but once at its start, unknown
 *    `<F>: paths <K> substitution <V> uses ${configDir}, which the engine does not read`; starting `/`, unknown `<F>: paths <K>
 *    substitution <V> is absolute, which the engine does not read`; holding two `*`, unknown `<F>:
 *    paths <K> substitution <V> holds more than one *`. Its paths' declaring directory is dir(F).
 *    `outDir`, `rootDir` and `declarationDir` (ts-path's output redirect): each, when a string
 *    without `${configDir}` (or with it once at its start: a template), the directory JOIN(dir(F),
 *    it) (absolute: inside the root only); any other value, or one outside the workspace, is left
 *    out and never makes the entry unknown. `composite` (a boolean), `jsx` (a string, lowercased),
 *    `moduleResolution` and `module` (strings, lowercased) are kept when of that type;
 *    `customConditions` not an array of strings: unknown `<F>: customConditions is not a list of
 *    strings`. `files` and `include`: kept when arrays.
 * 5. EFFECTIVE: the bases' effective settings in order, then F's own, each later `baseUrl`, `paths`
 *    (with its declaring directory), `outDir`, `rootDir`, `declarationDir`, `composite`, `jsx`,
 *    `customConditions`, `moduleResolution`, `module`, `files` and `include` replacing an earlier one
 *    whole. A template (`${configDir}` once, at the start of a `baseUrl`, `outDir`, `rootDir`,
 *    `declarationDir` or `paths` substitution; decision 470 (d)) survives the merge and is resolved
 *    against dir(the tsconfig being built), not the config that wrote it: the directory JOIN(that
 *    dir, `./` + the rest); a `baseUrl` outside the workspace is unknown `<leaf>: baseUrl lies
 *    outside the workspace`, a directory option outside is left out, and a paths substitution is
 *    stored relative to the paths base (with `..` as needed), outside it unknown `<leaf>: paths <K>
 *    substitution <V> lies outside the workspace`.
 * The entry for a `tsconfig.json` or `jsconfig.json` P (the same CHAIN, the same settings): CHAIN(P)'s
 * unknown; else, when its EFFECTIVE settings govern no file (`include` an empty array and `files`
 * absent or empty, or `include` absent and `files` an empty array: a solution-style config, whose
 * references govern its files), unknown `<P>: governs no file (files and include empty)` with
 * `governsNoFile: true` (sprint 9J, controller decision 407); else `{ kind: 'tsconfig' }` plus
 * `baseUrl` when set and, when `paths` is set, `paths: { base: baseUrl ?? the declaring directory,
 * entries: its patterns in key order, each with its substitutions as written }`, plus `outDir`,
 * `rootDir` and `declarationDir` when set, `composite: true` when the effective value is true,
 * `jsxPreserve: true` when the effective `jsx` is `preserve`, and `customConditions` when the
 * effective list is non-empty and TypeScript reads conditions (moduleResolution `node16`,
 * `nodenext` or `bundler`; or moduleResolution absent and module `node16`, `node18`, `node20`,
 * `nodenext` or `preserve`). `tsconfigs` holds each `tsconfig.json`. `jsconfigs` holds each `jsconfig.json`
 * the same way, in `texts` order, and is present only when at least one was walked.
 */
export function buildTsProject(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  rootPath: string,
  unread: ReadonlyMap<WorkspacePath, string> = new Map(),
  wanted?: Set<WorkspacePath>,
): TsProjectConfig {
  const files = new Map<string, string | undefined>();
  for (const [path, text] of texts) files.set(path, text);
  const unreadFiles = new Map<string, string>();
  for (const [path, reason] of unread) unreadFiles.set(path, reason);
  const packageJsons = new Map<string, PackageJsonFields | TsConfigUnknown>();
  const mutablePackages = new Map<string, MutablePackage>();
  const rawPackages = new Map<string, JsonObject>();
  for (const path of files.keys()) {
    if (baseName(path) !== 'package.json') continue;
    const dir = dirOf(path);
    const read = readObject(path, files);
    if (read.kind === 'unknown') packageJsons.set(dir, read);
    else {
      rawPackages.set(dir, read.value);
      const entry = packageEntry(read.value);
      mutablePackages.set(dir, entry);
      packageJsons.set(dir, entry);
    }
  }
  const root = packageJsons.get('');
  const { workspace, isolated, pnpm, reading } = workspaceOf(
    files,
    unreadFiles,
    packageJsons,
    rawPackages.get(''),
    root?.kind === 'unknown' ? root : undefined,
  );
  for (const [dir, raw] of rawPackages) {
    const entry = mutablePackages.get(dir);
    if (entry === undefined) continue;
    const links =
      pnpm && reading !== undefined && !('kind' in workspace)
        ? pnpmPackageLinks(dir, raw, workspace, reading, packageJsons, rawPackages)
        : buildPackageLinks(dir, raw, workspace, pnpm, packageJsons, rawPackages);
    if (links !== undefined) entry.links = links;
  }
  const rootEntry = mutablePackages.get('');
  if (pnpm && reading !== undefined && !('kind' in workspace) && rootEntry !== undefined) {
    hoistRootLinks(rootEntry, workspace, reading);
  }
  const ctx: ChainContext = {
    rootPath,
    files,
    packageJsons,
    rawPackages,
    workspace,
    isolated,
    stack: new Set(),
    ...(wanted !== undefined ? { wanted } : {}),
  };
  const tsconfigs = new Map<string, TsConfigSettings | TsConfigUnknown>();
  for (const path of files.keys()) {
    if (baseName(path) !== 'tsconfig.json') continue;
    tsconfigs.set(dirOf(path), readConfig(path, ctx));
  }
  const jsconfigs = new Map<string, TsConfigSettings | TsConfigUnknown>();
  for (const path of files.keys()) {
    if (baseName(path) !== 'jsconfig.json') continue;
    jsconfigs.set(dirOf(path), readConfig(path, ctx));
  }
  return {
    tsconfigs,
    packageJsons,
    workspacePackages: workspace,
    ...(isolated !== undefined ? { isolated } : {}),
    ...(jsconfigs.size > 0 ? { jsconfigs } : {}),
  };
}

/**
 * One warning per distinct reason, in this order: each unknown `packageJsons` entry; each `missing`
 * link's reason (sprint W1: the package manager refuses to install that dependency), by
 * `packageJsons` entry, then `links` order; the `workspacePackages` unknown unless it is
 * NO_ROOT_PACKAGE_JSON; each unknown `tsconfigs` entry; each unknown `jsconfigs` entry (sprint 9J).
 * A reason already said is not said again. Each is `ts config: <reason>`.
 */
export function tsProjectWarnings(project: TsProjectConfig): readonly string[] {
  const reasons: string[] = [];
  for (const entry of project.packageJsons.values()) {
    if (entry.kind === 'unknown') reasons.push(entry.reason);
  }
  for (const entry of project.packageJsons.values()) {
    if (entry.kind !== 'package' || entry.links === undefined) continue;
    for (const link of entry.links.values()) {
      if (link.kind === 'missing') reasons.push(link.reason);
    }
  }
  const workspace = project.workspacePackages;
  if ('reason' in workspace && workspace.reason !== NO_ROOT_PACKAGE_JSON) {
    reasons.push(workspace.reason);
  }
  for (const entry of project.tsconfigs.values()) {
    if (entry.kind === 'unknown') reasons.push(entry.reason);
  }
  for (const entry of project.jsconfigs?.values() ?? []) {
    if (entry.kind === 'unknown') reasons.push(entry.reason);
  }
  return [...new Set(reasons)].map((reason) => `ts config: ${reason}`);
}
