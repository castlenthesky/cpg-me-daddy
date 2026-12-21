// The headless TypeScript resolver (U6c.1-ts part 2, controller decisions 205 and 206; non-relative
// specifiers U6c.1-ts-config part 2, sprint 87, decision 214; call and base sites U6c.2-ts, sprint
// 88b, decisions 233 and 234). Like python-path it reads only the DefinitionLookup and the
// configuration its options carry as data: no file.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeArgument,
  LookupTypeMember,
  ModuleExport,
  ModuleQuestion,
  RefSite,
  Resolution,
  ResolutionTarget,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import {
  ES_ELEMENT_RETURNS,
  ES_PROTOTYPE_MEMBERS,
  ES_PROTOTYPE_RETURNS,
  ES_STATIC_RETURNS,
} from './es-prototypes';
import { ambiguous, unresolved } from './resolution';
import {
  classesBelow,
  type ClassRef,
  type ConstructorAsks,
  givenTo,
  type Subclass,
} from './ts-constructors';
import type {
  JsonValue,
  TsConfigSettings,
  TsPathOptions,
  TsPathsSetting,
  TsProjectConfig,
} from './ts-project';

const MAX_REEXPORT_HOPS = 5;

/** The export-table entry for what `module.exports` itself is (C-EXTRACT's ModuleExport). */
const WHOLE_MODULE = 'export=';

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;

/** A JavaScript file (sprint 9J, controller decision 407): these four, after the TypeScript four. */
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const;

const KNOWN_EXTENSIONS = [
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.mjs',
  '.mts',
  '.cjs',
  '.cts',
  '.ts',
  '.js',
  '.tsx',
  '.jsx',
  '.json',
] as const;

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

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

/** The words of a space-separated list. */
function words(text: string): ReadonlySet<string> {
  return new Set(text.trim().split(/\s+/));
}

/**
 * The global object's function properties: ECMA-262 16th edition (ES2025) section 19.2, "The Global
 * Object".
 */
const ES_GLOBAL_FUNCTIONS: ReadonlySet<string> = words(
  `eval isFinite isNaN parseFloat parseInt decodeURI decodeURIComponent encodeURI
  encodeURIComponent`,
);

/** The global object's constructor properties: ECMA-262 16th edition (ES2025) section 19.3. */
const ES_GLOBAL_CONSTRUCTORS: ReadonlySet<string> = words(
  `AggregateError Array ArrayBuffer BigInt BigInt64Array BigUint64Array Boolean DataView Date Error
  EvalError FinalizationRegistry Float16Array Float32Array Float64Array Function Int8Array Int16Array
  Int32Array Iterator Map Number Object Promise Proxy RangeError ReferenceError RegExp Set
  SharedArrayBuffer String Symbol SyntaxError TypeError Uint8Array Uint8ClampedArray Uint16Array
  Uint32Array URIError WeakMap WeakRef WeakSet`,
);

const TYPED_ARRAYS = words(
  `BigInt64Array BigUint64Array Float16Array Float32Array Float64Array Int8Array Int16Array
  Int32Array Uint8Array Uint8ClampedArray Uint16Array Uint32Array`,
);

/** The constructors among Intl's members: ECMA-402 12th edition section 8, "The Intl Object". */
const INTL_CONSTRUCTORS: ReadonlySet<string> = words(
  `Collator DateTimeFormat DisplayNames DurationFormat ListFormat Locale NumberFormat PluralRules
  RelativeTimeFormat Segmenter`,
);

/**
 * Each object's own function-valued properties: ECMA-262 16th edition (ES2025) section 19 (the 19.3
 * constructors that have any, and 19.4's objects), and ECMA-402 12th edition section 8 for Intl.
 */
const ES_STATIC_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Array', words(`from isArray of`)],
  ['ArrayBuffer', words(`isView`)],
  ['BigInt', words(`asIntN asUintN`)],
  ['Date', words(`UTC now parse`)],
  ['Iterator', words(`from`)],
  ['Map', words(`groupBy`)],
  ['Number', words(`isFinite isInteger isNaN isSafeInteger parseFloat parseInt`)],
  [
    'Object',
    words(`assign create defineProperties defineProperty entries freeze fromEntries
    getOwnPropertyDescriptor getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols
    getPrototypeOf groupBy hasOwn is isExtensible isFrozen isSealed keys preventExtensions seal
    setPrototypeOf values`),
  ],
  ['Promise', words(`all allSettled any race reject resolve try withResolvers`)],
  ['Proxy', words(`revocable`)],
  ['RegExp', words(`escape`)],
  ['String', words(`fromCharCode fromCodePoint raw`)],
  ['Symbol', words(`for keyFor`)],
  ...[...TYPED_ARRAYS].map((name) => [name, words(`from of`)] as const),
  [
    'Atomics',
    words(
      `add and compareExchange exchange isLockFree load notify or store sub wait waitAsync xor`,
    ),
  ],
  ['JSON', words(`parse stringify`)],
  [
    'Math',
    words(`abs acos acosh asin asinh atan atanh atan2 cbrt ceil clz32 cos cosh exp expm1 floor fround
    f16round hypot imul log log1p log10 log2 max min pow random round sign sin sinh sqrt tan tanh
    trunc`),
  ],
  [
    'Reflect',
    words(`apply construct defineProperty deleteProperty get getOwnPropertyDescriptor getPrototypeOf
    has isExtensible ownKeys preventExtensions set setPrototypeOf`),
  ],
  ['Intl', new Set([...INTL_CONSTRUCTORS, 'getCanonicalLocales', 'supportedValuesOf'])],
]);

/**
 * REAL (BMO-229 R1g, controller decision 418): the host globals an external-root receiver chain may
 * be rooted at when nothing in the file binds the name. Not the global object itself (`globalThis`,
 * `window`, `self`, `global`): a workspace adds its own members there (`declare global`, a classic
 * script's top-level function), so a member of one is no host's.
 */
const HOST_GLOBAL_ROOTS: ReadonlySet<string> = words(`console process Bun Deno document navigator`);

type FindResult =
  | { readonly kind: 'found'; readonly file: WorkspacePath }
  | { readonly kind: 'external'; readonly builtin: boolean }
  | { readonly kind: 'bare' }
  | { readonly kind: 'non-code' }
  | { readonly kind: 'not-found' };

type ExportAnswer = 'yes' | 'no' | 'unknown';

function isTypeScriptFile(filePath: WorkspacePath): boolean {
  return TS_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

function isJavaScriptFile(filePath: WorkspacePath): boolean {
  return JS_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

/** ts-path looks at a TypeScript or JavaScript file; every other extension is no-resolver (J1). */
function isLookedAtFile(filePath: WorkspacePath): boolean {
  return isTypeScriptFile(filePath) || isJavaScriptFile(filePath);
}

/**
 * JS(E) (class doc, J2): tsc's JavaScript extensions after the TypeScript candidates, in order.
 * E is the extension `candidatesFor` reads.
 */
function jsExtensions(ext: string): readonly string[] {
  switch (ext) {
    case '.js':
    case '.ts':
    case '.d.ts':
      return ['.js', '.jsx'];
    case '.jsx':
    case '.tsx':
      return ['.jsx', '.js'];
    case '.mjs':
    case '.mts':
    case '.d.mts':
      return ['.mjs'];
    case '.cjs':
    case '.cts':
    case '.d.cts':
      return ['.cjs'];
    default:
      return [];
  }
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function subExtensions(ext: string): readonly string[] {
  switch (ext) {
    case '.mjs':
    case '.mts':
    case '.d.mts':
      return ['.mts', '.d.mts'];
    case '.cjs':
    case '.cts':
    case '.d.cts':
      return ['.cts', '.d.cts'];
    case '.json':
      return ['.d.json.ts'];
    case '.tsx':
    case '.jsx':
      return ['.tsx', '.ts', '.d.ts'];
    case '.ts':
    case '.d.ts':
    case '.js':
      return ['.ts', '.tsx', '.d.ts'];
    default:
      return [`.d${ext}.ts`];
  }
}

function joinRelative(dir: string, specifier: string): readonly string[] | undefined {
  const segments = dir === '' ? [] : dir.split('/');
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments;
}

function candidatesFor(
  dir: string,
  specifier: string,
  lastPart: string,
  namesDir: boolean,
): readonly string[] {
  const segments = joinRelative(dir, specifier);
  if (segments === undefined) return [];
  const base = segments.join('/');
  const candidates: string[] = [];
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1) {
      const ext = KNOWN_EXTENSIONS.find((known) => base.endsWith(known)) ?? lastPart.slice(dot);
      const stem = base.slice(0, base.length - ext.length);
      for (const sub of subExtensions(ext)) {
        candidates.push(`${stem}${sub}`);
      }
    }
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.d.ts`);
  }
  const indexPrefix = base === '' ? 'index' : `${base}/index`;
  candidates.push(`${indexPrefix}.ts`, `${indexPrefix}.tsx`, `${indexPrefix}.d.ts`);
  return candidates;
}

function findModule(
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

/** Whether what a CommonJS file stores as `exports.default`, if anything, is its `module.exports`. */
function isDefaultWhole(entries: readonly ModuleExport[]): boolean {
  const heldBy = (name: string): ReadonlySet<string> =>
    new Set(
      entries
        .filter((entry) => entry.name === name)
        .map(({ local, fqn, module, imported }) => fqn ?? [module ?? local, imported].join('#')),
    );
  const defaults = heldBy('default');
  const wholes = heldBy(WHOLE_MODULE);
  const isSame = wholes.size === 1 && new Set([...defaults, ...wholes]).size === 1;
  return defaults.size === 0 || (isSame && !wholes.has('#'));
}

/** The first of `candidates` that is indexed. */
function firstIndexed(
  candidates: readonly string[],
  definitions: DefinitionLookup,
): FindResult | undefined {
  const file = candidates.filter(isWorkspacePath).find((path) => definitions.isIndexed(path));
  return file === undefined ? undefined : { kind: 'found', file };
}

/**
 * RELATIVE(D, R) (class doc, BMO-267 and BMO-249): the file R names from directory D, a file before a
 * folder, TypeScript's extensions before JavaScript's. `inFolder`: R is what a folder's package.json
 * names, whose own folder's package.json is not read.
 */
function findRelative(
  dir: string,
  rel: string,
  definitions: DefinitionLookup,
  project: TsProjectConfig | undefined,
  inFolder = false,
): FindResult {
  const { lastPart, namesDir } = lastPartOf(rel);
  const dot = namesDir ? -1 : lastPart.lastIndexOf('.');
  const isCode = dot === -1 || CODE_EXTENSIONS.has(lastPart.slice(dot));
  const none: FindResult = isCode ? NOT_FOUND : { kind: 'non-code' };
  const path = joinRelative(dir, rel)?.join('/');
  if (path === undefined) return none;
  const typed = candidatesFor(dir, rel, lastPart, namesDir);
  const files = namesDir ? [] : typed.slice(0, -3);
  const file = firstIndexed(files, definitions);
  if (file !== undefined) return file;
  if (!namesDir) {
    const script =
      indexedJs(dir, rel, lastPart, definitions) ??
      firstIndexed([`${path}.js`, `${path}.jsx`], definitions);
    if (script !== undefined) return script;
  }
  const folder = inFolder ? undefined : project?.packageJsons.get(path);
  if (folder?.kind === 'package') {
    for (const main of [folder.typings, folder.types, folder.main]) {
      if (main === undefined) continue;
      const found = findRelative(path, main.replace(/\/+$/, ''), definitions, project, true);
      if (found.kind === 'found') return found;
    }
  }
  const prefix = path === '' ? 'index' : `${path}/index`;
  const index = firstIndexed([...typed.slice(-3), `${prefix}.js`, `${prefix}.jsx`], definitions);
  return index ?? none;
}

/**
 * The first indexed stem + JS(E), E and stem as `candidatesFor` computes them (J2). Undefined when
 * none is indexed, so AT's non-code tail still answers.
 */
function indexedJs(
  dir: string,
  rel: string,
  lastPart: string,
  definitions: DefinitionLookup,
): FindResult | undefined {
  const segments = joinRelative(dir, rel);
  if (segments === undefined) return undefined;
  const base = segments.join('/');
  const dot = lastPart.lastIndexOf('.');
  if (dot === -1) return undefined;
  const ext = KNOWN_EXTENSIONS.find((known) => base.endsWith(known)) ?? lastPart.slice(dot);
  const stem = base.slice(0, base.length - ext.length);
  for (const sub of jsExtensions(ext)) {
    const candidate = `${stem}${sub}`;
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) {
      return { kind: 'found', file: candidate };
    }
  }
  return undefined;
}

/** R's last `/`-separated part, and whether R names a directory (that part is empty, `.` or `..`). */
function lastPartOf(rel: string): { readonly lastPart: string; readonly namesDir: boolean } {
  const slash = rel.lastIndexOf('/');
  const lastPart = slash === -1 ? rel : rel.slice(slash + 1);
  return { lastPart, namesDir: lastPart === '' || lastPart === '.' || lastPart === '..' };
}

/** AT(D, R)'s candidates, in the order AT tries them (class doc). */
function atCandidates(dir: string, rel: string): readonly string[] {
  const { lastPart, namesDir } = lastPartOf(rel);
  return candidatesFor(dir, rel, lastPart, namesDir);
}

/** AT(D, R) (class doc): sprint 86's candidates, from directory D; a JavaScript importer then JS(E). */
function at(dir: string, rel: string, definitions: DefinitionLookup): FindResult {
  const { lastPart, namesDir } = lastPartOf(rel);
  for (const candidate of candidatesFor(dir, rel, lastPart, namesDir)) {
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) {
      return { kind: 'found', file: candidate };
    }
  }
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1 && !CODE_EXTENSIONS.has(lastPart.slice(dot))) {
      return { kind: 'non-code' };
    }
  }
  return { kind: 'not-found' };
}

type JsonObject = { readonly [key: string]: JsonValue };

interface Nearest<T> {
  readonly dir: string;
  readonly value: T;
}

const NOT_FOUND: FindResult = { kind: 'not-found' };
const BARE: FindResult = { kind: 'bare' };
const BUILTIN: FindResult = { kind: 'external', builtin: true };
const CONDITIONS: ReadonlySet<string> = new Set(['types', 'import', 'default']);
const LEAVES: ReadonlySet<string> = new Set(['.', '..', 'node_modules']);
const NPM_NAME = /^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/;

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `exports` counts when truthy: TypeScript passes over `null`, `false`, `0` and `''`. */
function truthy(value: JsonValue | undefined): boolean {
  return value !== undefined && value !== null && value !== false && value !== 0 && value !== '';
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** The map's entry for `dir`, else for its nearest ancestor (`''` the root). */
function nearest<T>(map: ReadonlyMap<string, T>, dir: string): Nearest<T> | undefined {
  for (let current = dir; ; current = parentDir(current)) {
    const value = map.get(current);
    if (value !== undefined) return { dir: current, value };
    if (current === '') return undefined;
  }
}

function indexed(path: string, definitions: DefinitionLookup): FindResult {
  return isWorkspacePath(path) && definitions.isIndexed(path)
    ? { kind: 'found', file: path }
    : NOT_FOUND;
}

/** FILE(P)'s candidates in order (class doc): P alone for a TypeScript extension, else stem + SUB(E). */
function fileCandidates(path: string): readonly string[] {
  if (TS_EXTENSIONS.some((ext) => path.endsWith(ext))) return [path];
  const last = path.slice(path.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  if (dot === -1) return [];
  const ext = KNOWN_EXTENSIONS.find((known) => path.endsWith(known)) ?? last.slice(dot);
  return subExtensions(ext).map((sub) => `${path.slice(0, path.length - ext.length)}${sub}`);
}

/** FILE(P) (class doc): the first indexed of its candidates; none: NON-CODE or not found. */
function fileOf(path: string, definitions: DefinitionLookup): FindResult {
  for (const candidate of fileCandidates(path)) {
    const found = indexed(candidate, definitions);
    if (found.kind === 'found') return found;
  }
  if (TS_EXTENSIONS.some((ext) => path.endsWith(ext))) return NOT_FOUND;
  const last = path.slice(path.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  if (dot === -1) return NOT_FOUND;
  const ext = KNOWN_EXTENSIONS.find((known) => path.endsWith(known)) ?? last.slice(dot);
  return CODE_EXTENSIONS.has(ext) ? NOT_FOUND : { kind: 'non-code' };
}

/** What a build writes for a file ending `suffix` (class doc, SOURCE): which directory, and from what. */
interface OutputKind {
  readonly suffix: string;
  readonly declaration: boolean;
  readonly sources: readonly string[];
}

const OUTPUT_KINDS: readonly OutputKind[] = [
  { suffix: '.d.ts', declaration: true, sources: ['.ts', '.tsx'] },
  { suffix: '.d.mts', declaration: true, sources: ['.mts'] },
  { suffix: '.d.cts', declaration: true, sources: ['.cts'] },
  { suffix: '.js', declaration: false, sources: ['.ts', '.tsx'] },
  { suffix: '.mjs', declaration: false, sources: ['.mts'] },
  { suffix: '.cjs', declaration: false, sources: ['.cts'] },
];

/** The source stem of output stem `bare` under G's output directory (class doc, SOURCE); undefined: no answer. */
function sourceStem(
  bare: string,
  declaration: boolean,
  config: TsConfigSettings,
  dir: string,
): string | undefined {
  const outDir = declaration ? (config.declarationDir ?? config.outDir) : config.outDir;
  if (outDir === undefined) return bare;
  const common = config.rootDir ?? (config.composite === true ? dir : undefined);
  if (common === undefined) return undefined;
  if (outDir !== '' && !bare.startsWith(`${outDir}/`)) return undefined;
  const rest = outDir === '' ? bare : bare.slice(outDir.length + 1);
  return common === '' ? rest : `${common}/${rest}`;
}

/** SOURCE(P) (class doc): the one indexed source file TypeScript's build would write P from. */
function sourceOf(
  path: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): WorkspacePath | undefined {
  const kind = OUTPUT_KINDS.find((output) => path.endsWith(output.suffix));
  const governing = nearest(project.tsconfigs, parentDir(path));
  if (kind === undefined || governing?.value.kind !== 'tsconfig') return undefined;
  const config = governing.value;
  const stem = sourceStem(
    path.slice(0, path.length - kind.suffix.length),
    kind.declaration,
    config,
    governing.dir,
  );
  if (stem === undefined) return undefined;
  const extensions = !kind.declaration && config.jsxPreserve === true ? ['.ts'] : kind.sources;
  const sources = extensions
    .map((ext) => `${stem}${ext}`)
    .filter(isWorkspacePath)
    .filter(
      (source) =>
        definitions.isIndexed(source) &&
        nearest(project.tsconfigs, parentDir(source))?.dir === governing.dir,
    );
  return sources.length === 1 ? sources[0] : undefined;
}

/** REDIRECT(CANDIDATES) (class doc): the first candidate with a SOURCE is the module. */
function redirect(
  candidates: readonly string[],
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): FindResult | undefined {
  for (const candidate of candidates) {
    const source = sourceOf(candidate, project, definitions);
    if (source !== undefined) return { kind: 'found', file: source };
  }
  return undefined;
}

/** The text `text` has at a one-`*` pattern's `*` (maybe empty); undefined when it does not match. */
function starCapture(pattern: string, text: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1 || pattern.includes('*', star + 1)) return undefined;
  const before = pattern.slice(0, star);
  const after = pattern.slice(star + 1);
  if (text.length < before.length + after.length) return undefined;
  if (!text.startsWith(before) || !text.endsWith(after)) return undefined;
  return text.slice(before.length, text.length - after.length);
}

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

function patternBase(key: string): number {
  return key.includes('*') ? key.indexOf('*') + 1 : key.length;
}

/** Node.js's key order: the longer text through the `*` (a `/` key whole), a `*` key, the longer. */
function outranks(next: string, current: string): boolean {
  if (patternBase(next) !== patternBase(current)) return patternBase(next) > patternBase(current);
  if (next.includes('*') !== current.includes('*')) return next.includes('*');
  return next.length > current.length;
}

/** TARGET's `./` string case (class doc): FILE(P), else REDIRECT over its candidates, then P itself. */
function fileTarget(
  path: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
): FindResult {
  const found = fileOf(path, definitions);
  if (found.kind === 'found') return found;
  const candidates = /\.(?:js|mjs|cjs)$/.test(path)
    ? [...fileCandidates(path), path]
    : fileCandidates(path);
  return redirect(candidates, project, definitions) ?? found;
}

/** TARGET(V, STAR) (class doc), in package directory `dir`, matching the keys in `conditions`. */
function targetOf(
  value: JsonValue | undefined,
  star: string,
  imports: boolean,
  dir: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
): FindResult {
  if (typeof value === 'string') {
    if (!value.startsWith('./')) {
      return imports && !value.startsWith('../') && !value.startsWith('/') ? BARE : NOT_FOUND;
    }
    const parts = [...value.split('/').slice(1), ...star.split('/')];
    if (parts.some((part) => LEAVES.has(part))) return NOT_FOUND;
    const joined = joinRelative(dir, value.replaceAll('*', star));
    if (joined === undefined) return NOT_FOUND;
    return fileTarget(joined.join('/'), project, definitions);
  }
  const options = Array.isArray(value)
    ? value
    : isJsonObject(value)
      ? Object.entries(value).flatMap(([key, option]) => (conditions.has(key) ? [option] : []))
      : [];
  for (const option of options) {
    const found = targetOf(option, star, imports, dir, project, definitions, conditions);
    if (found.kind !== 'not-found') return found;
  }
  return NOT_FOUND;
}

/** ENTRY(D, MAP, K, KIND) (class doc); `imports` when MAP is an `imports` field. */
function resolveEntry(
  dir: string,
  map: JsonObject,
  key: string,
  imports: boolean,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
): FindResult {
  if (!key.includes('*') && !key.endsWith('/') && Object.hasOwn(map, key)) {
    return targetOf(map[key], '', imports, dir, project, definitions, conditions);
  }
  let best: string | undefined;
  let capture = '';
  for (const pattern of Object.keys(map)) {
    const folder = !pattern.includes('*') && pattern.endsWith('/') && key.startsWith(pattern);
    const text = folder ? '' : starCapture(pattern, key);
    if (text === undefined || (best !== undefined && !outranks(pattern, best))) continue;
    [best, capture] = [pattern, text];
  }
  if (best === undefined) return NOT_FOUND;
  return best.endsWith('/')
    ? BARE
    : targetOf(map[best], capture, imports, dir, project, definitions, conditions);
}

/** An `exports` value as an ENTRY map (PACKAGE, class doc); undefined: BARE. */
function exportMap(value: JsonValue | undefined): JsonObject | undefined {
  if (typeof value === 'string' || Array.isArray(value)) return { '.': value };
  if (!isJsonObject(value)) return undefined;
  const dotted = Object.keys(value).filter((key) => key.startsWith('.')).length;
  if (dotted === 0) return { '.': value };
  return dotted === Object.keys(value).length ? value : undefined;
}

/** PACKAGE(D, SUB) (class doc). A JavaScript importer declines every one (J5): the site carries no mode. */
function resolvePackage(
  dir: string,
  sub: string,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
  js = false,
): FindResult {
  if (js) return BARE;
  const entry = project.packageJsons.get(dir);
  if (entry === undefined || entry.kind !== 'package') return BARE;
  if (truthy(entry.exports)) {
    const map = exportMap(entry.exports);
    return map === undefined
      ? BARE
      : resolveEntry(dir, map, sub, false, project, definitions, conditions);
  }
  if (sub !== '.') return at(dir, sub.slice(2), definitions);
  const declared = entry.typings ?? entry.types ?? entry.main;
  if (declared !== undefined) {
    const found = at(dir, declared, definitions);
    if (found.kind === 'found') return found;
    const joined = joinRelative(dir, declared)?.join('/');
    const candidates = [
      ...atCandidates(dir, declared),
      ...(joined !== undefined && /\.(?:js|mjs|cjs)$/.test(joined) ? [joined] : []),
    ];
    const redirected = redirect(candidates, project, definitions);
    if (redirected !== undefined) return redirected;
  }
  return at(dir, '.', definitions);
}

/** OUTSIDE (FIND rules 7 and 8): no walked node_modules, and no package.json installs `name`. */
function isOutside(project: TsProjectConfig, name: string): boolean {
  return [...project.packageJsons].every(
    ([dir, entry]) =>
      !dir.split('/').includes('node_modules') &&
      (entry.kind !== 'package' || entry.localDependencies?.includes(name) !== true),
  );
}

/**
 * FIND rule 6 (with `isolated`): walks F's directory up to `''` over directories `isolated` holds.
 * Returns a FindResult when rule 6 decides the answer, or `undefined` to continue to rule 7.
 */
function findIsolated(
  dir: string,
  name: string,
  sub: string,
  isolated: ReadonlySet<string>,
  workspace: ReadonlyMap<string, string>,
  project: TsProjectConfig,
  definitions: DefinitionLookup,
  conditions: ReadonlySet<string>,
  js = false,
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

/** FIND rules 1-8 for a non-relative specifier (class doc). `js`: the implicit project (J4, J5). */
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
    const isolatedResult = findIsolated(
      dir,
      name,
      sub,
      project.isolated,
      workspace,
      project,
      definitions,
      conditions,
      js,
    );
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

function isPlainBinding(binding: ImportBindingRef): boolean {
  return binding.reexport !== true && binding.imported !== '*';
}

/**
 * Rule 5b (ii): every `importBindings` element without a `reexport` mark whose `local` is `name`
 * binds it, a namespace `*` and a default included. PLAIN excludes `imported === '*'`; this does not.
 */
function importBindsName(
  definitions: DefinitionLookup,
  filePath: WorkspacePath,
  name: string,
): boolean {
  return definitions
    .importBindings(filePath)
    .some((binding) => binding.reexport !== true && binding.local === name);
}

/** `ask`, whose answers are kept. */
function kept<T>(
  ask: (file: WorkspacePath, name: string) => T,
): (file: WorkspacePath, name: string) => T {
  const answers = new Map<string, { readonly answer: T }>();
  return (file, name) => {
    const key = `${file}\n${name}`;
    const known = answers.get(key) ?? { answer: ask(file, name) };
    answers.set(key, known);
    return known.answer;
  };
}

/** A path with no extension; and the same below its first folder, where a build keeps what it has of it. */
const stemOf = (path: string): string => path.replace(/^\.\//, '').replace(/(?:\.[^./]+)+$/, '');
const belowOf = (stem: string): string => stem.replace(/^[^/]+\//, '');

/**
 * Whether a package.json names `file` as its package's entry, so that code outside the workspace may import
 * it; a pattern of `exports` names what it gives for the file's own path. An entry that is no indexed file is
 * built from one: the first that ends as the entry's path does, below its first folder or a later one
 * (`dist/esm/a/b.js`, `src/a/b.ts`), or an `index`. When no file does, it may be built from any.
 */
function isPackageEntry(
  file: WorkspacePath,
  project: TsProjectConfig | undefined,
  definitions: DefinitionLookup,
): boolean {
  if (project === undefined) return false;
  const own = nearest(project.packageJsons, parentDir(file))?.dir;
  return [...project.packageJsons].some(([dir, entry]) => {
    if (entry.kind !== 'package') return dir === own;
    const { exports: map, typings, types, main } = entry;
    const mapped = truthy(map) ? JSON.stringify(map).match(/(?<=")\.\/[^"]*(?="(?!:))/g) : ['.'];
    // A relative import of the package's folder goes by `main` whatever `exports` says.
    const named = [typings, types, main].flatMap((target) => target ?? []);
    const listed = main === undefined || truthy(map) ? [...(mapped ?? []), ...named] : named;
    const base = dir === '' ? '' : `${dir}/`;
    const stem = file.startsWith(base) ? stemOf(file.slice(base.length)) : '';
    const folder = /^[^/]+\//.exec(stem)?.[0] ?? '';
    const below = stem.slice(folder.length);
    const find = (target: string): FindResult => {
      const near = findRelative(dir, target, definitions, project, true);
      const path = joinRelative(dir, target)?.join('/') ?? '';
      return near.kind === 'not-found' ? fileTarget(path, project, definitions) : near;
    };
    return listed.some((pattern) => {
      const whole = stemOf(pattern);
      const end = whole.replace(/^.*\*/, '');
      // One with no extension may give styles, so it names code only where the paths agree.
      const isCode = /\.[cm]?[jt]sx?$/.test(pattern) && below.endsWith(end);
      const isBuilt = dir === own && (folder === '' || !whole.startsWith(folder));
      const alike = isCode
        ? below.slice(0, below.length - end.length)
        : starCapture(belowOf(whole), below);
      const star = starCapture(whole, stem) ?? (isBuilt ? alike : undefined);
      if (pattern.includes('*') && star === undefined) return false;
      const target = pattern.replaceAll('*', star ?? '');
      const found = find(target);
      if (found.kind === 'found') return found.file === file;
      if (found.kind !== 'not-found' || target === '.' || dir !== own) return false;
      const parts = stemOf(target).split('/');
      const source = parts
        .flatMap((_part, i) => {
          const tail = parts.slice(Math.min(i + 1, parts.length - 1)).join('/');
          return [find(`./${folder}${tail}`), find(`./${tail}`)];
        })
        .find((one) => one.kind === 'found');
      return source === undefined || source.file === file || /(?:^|\/)index$/.test(stem);
    });
  });
}

function isReexportBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported !== '*';
}

function isStarBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported === '*';
}

function exportsName(
  file: WorkspacePath,
  name: string,
  definitions: DefinitionLookup,
  project: TsProjectConfig | undefined,
  asked: Set<WorkspacePath>,
): ExportAnswer {
  if (asked.has(file)) return 'no';
  asked.add(file);
  const table = definitions.moduleExports?.(file);
  if (table === undefined) return 'unknown';
  if (table.entries.some((entry) => entry.name === name)) return 'yes';
  const bindings = definitions.importBindings(file);
  if (bindings.some((binding) => isReexportBinding(binding) && binding.local === name)) {
    return 'yes';
  }
  let sawUnknown = false;
  for (const binding of bindings) {
    if (!isStarBinding(binding)) continue;
    const found = findModule(file, binding.module, definitions, project);
    if (found.kind !== 'found') {
      sawUnknown = true;
      continue;
    }
    const answer = exportsName(found.file, name, definitions, project, asked);
    if (answer === 'yes') return 'yes';
    if (answer === 'unknown') sawUnknown = true;
  }
  return !table.complete || sawUnknown ? 'unknown' : 'no';
}

/** One `resolve` call's state for rule 5d: the batch's sites by id and each site's memoized answer. */
interface BatchContext {
  readonly sitesById: ReadonlyMap<string, RefSite>;
  readonly memo: Map<string, SiteAnswer>;
  readonly active: Set<string>;
}

/** A site's answer and, for rule 5d, how many `receiverCall` hops it took (0 for any other site). */
interface SiteAnswer {
  readonly resolution: Resolution;
  readonly hops: number;
}

/**
 * Decision 529: the table entry a `builtin` answer came from. `key` is K for a prototype member
 * (rule 5c, rule 5b's built-in fallback and path step, rule 5d's returned built-in) and NS for a
 * static (rule 7's ES static members).
 */
interface BuiltinOrigin {
  readonly key: string;
  readonly static: boolean;
  /** Decision 533: the type arguments the source writes for K, and the file they are written in. */
  readonly args?: readonly LookupTypeArgument[];
  readonly argsFile?: WorkspacePath;
}

/** Decision 533: whether two declared returns write the same type arguments (overloads must agree). */
const sameArgs = (
  a: readonly LookupTypeArgument[] | undefined,
  b: readonly LookupTypeArgument[] | undefined,
): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Rule 5d: a chain of more than this many `receiverCall` hops is `receiver-unknown`. R1f's base walk
 * uses the same bound on its own count, per member lookup (decision 419).
 */
const MAX_CALL_RESULT_HOPS = 5;

/** Of the entries one type has under a name, those a lookup reads there. */
type HeldBy = (entries: readonly LookupTypeMember[]) => readonly LookupTypeMember[];

/** A typed receiver's: every declaration. */
const declaredOf: HeldBy = (entries) => entries.filter((m) => m.overwritten !== true);

/** `chosen` and every declared entry that shares a SYMBOL with one of them (a static and an instance member). */
function withTwins(
  entries: readonly LookupTypeMember[],
  chosen: readonly LookupTypeMember[],
): readonly LookupTypeMember[] {
  return entries.filter(
    (m) =>
      chosen.includes(m) ||
      (m.fqn !== undefined && m.overwritten !== true && chosen.some((c) => c.fqn === m.fqn)),
  );
}

/** A prototype's: instance methods and accessors. A field is each instance's own property. */
const heldByPrototype: HeldBy = (entries) =>
  withTwins(
    entries,
    entries.filter((m) => !m.static && m.kind !== 'property'),
  );

/** A constructor's: the static field, which is defined after the methods, else every static entry. */
const heldByClass: HeldBy = (entries) => {
  const held = entries.filter((m) => m.static);
  const fields = held.filter((m) => m.kind === 'property' && m.overwritten !== true);
  return withTwins(entries, fields.length > 0 ? fields : held);
};

/**
 * Whether `entries`, what code writes under a name, are all that the name may hold: a SETTLED entry with
 * no `fqn` says every write of the name is CERTAIN.
 */
const isCertain = (entries: readonly LookupTypeMember[]): boolean =>
  entries.some((m) => m.certain === true);

/** Two bases' member answers name one declaration (a diamond): the same fqns, each present (R1f). */
function sameFqns(a: readonly LookupTypeMember[], b: readonly LookupTypeMember[]): boolean {
  return a.length === b.length && a.every((m, i) => m.fqn !== undefined && m.fqn === b[i]?.fqn);
}

/**
 * Whether some file writes `name` on an object it does not tell, which may be the one at hand; `isRead`
 * counts the writes of a value that no call could run but a name could be read from.
 */
const isOpen = (definitions: DefinitionLookup, name: string, isRead: boolean): boolean =>
  (isRead ? ['*', '*='] : ['*']).some((owner) =>
    definitions.typeMembers?.(owner, name).some((m) => m.certain !== true),
  );

/** Whether the value is an object, which no call can run. */
const isObject = ({ type, path }: LookupTypeMember): boolean =>
  type?.endsWith('.') === true && path === undefined;

/** `entry` with no word on what it holds. */
const untold = ({ type: _type, fqn: _fqn, ...rest }: LookupTypeMember): LookupTypeMember => rest;

/** Answers of a value that a constructor gives back to its own parameter: they add nothing. */
const REPEATED = new WeakSet<Resolution>();

/** What a field holds: each value, the owner that lists it, and the class of the object the field is of. */
interface FieldValues {
  readonly values: readonly {
    readonly entry: LookupTypeMember;
    readonly owner: string;
    readonly self?: Walk['self'];
  }[];
  /** All that write the field, with whether the resolver can tell that they do. */
  readonly owners: ReadonlyMap<string, boolean>;
}

/** A call whose receiver is followed from value to value. */
interface Walk {
  readonly ref: RefSite;
  readonly definitions: DefinitionLookup;
  readonly hops?: number;
  /** An object on the way was read from a field, so any file may hold it. */
  readonly isReached?: true;
  /** The class of the object whose field was read last, and the field when only constructors write it. */
  readonly self?: (ClassRef & { readonly field?: string | undefined }) | undefined;
  /** The object read next is some `this` of its class, so it may be of a class that extends it. */
  readonly isThis?: boolean;
  /** The parameters followed so far, with the names read from each. */
  readonly met?: Set<string>;
}

/**
 * `TsPathResolver` (`ts-path`): syntactic, headless, extensions `.ts .tsx .mts .cts .js .jsx .mjs
 * .cjs`, kinds `['call', 'import', 'base']`. A module file is found only when `definitions.isIndexed`
 * holds it (no I/O).
 *
 * `resolve(filePath, refs, ctx)`: before `open`, or after `close`, rejects `workspace-not-open`
 * (INV-6). An already-cancelled `ctx.token`: every site unresolved `cancelled` (INV-20). A `filePath`
 * ending none of those extensions (`.d.ts` ends `.ts`; a `.py`, a `.ts.bak` or a file with no
 * extension does not), and a `receiver` or `receiver-type` site: unresolved `no-resolver` (it never
 * looked, INV-14; a receiver's type is a checker's question, U9, never guessed syntactically:
 * controller decision 233 (a)). Otherwise one
 * answer per ref, in ref order; an `import` site with no `importBinding`: unresolved
 * `no-definition`; a `call` or `base` site: REFERENCE (below). Diagnostics:
 * `{ resolverId: 'ts-path', filePath, siteCount: refs.length, backend: 'ready', degraded: false,
 * elapsedMs: 0, timedOutSites: 0 }`.
 *
 * `new TsPathResolver(options)`: `options.tsProject` is the workspace's TypeScript configuration
 * (TsProjectConfig, controller decision 214), read as data; without it every non-relative specifier
 * is BARE.
 *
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
 * - PACKAGE(D, SUB), P being D's `packageJsons` entry (absent or unknown: BARE):
 *   - P's `exports` truthy (TypeScript passes over `null`, `false`, `0` and `''`): a string, an array
 *     or an object with no key starting `.` stands for `{ ".": it }`; an object whose keys all start
 *     `.` is the map itself; any other value: BARE. ENTRY(D, that map, SUB, exports).
 *   - else SUB `.`: AT(D, T) when it finds a module, T being the first of P's `typings`, `types` and
 *     `main` that it has; else REDIRECT over AT's candidates of T from D (the list AT tries, in order),
 *     then JOIN(D, T) when T ends `.js`, `.mjs` or `.cjs`; else AT(D, `.`). SUB `./R`: AT(D, R).
 * - ENTRY(D, MAP, K, KIND) (TypeScript handbook, Modules reference, "package.json "exports"" and
 *   ""imports""; Node.js's pattern rules): MAP's value for key K, when K holds no `*` and does not end
 *   `/`, is TARGET(it, ''). Else, of the keys holding one `*` whose text before it starts K and whose
 *   text after it ends K, the two not overlapping, and of the keys ending `/` that start K, the first
 *   by Node.js's order (the longer text up to and including the `*`, a `/` key counting whole; then
 *   a key with a `*` before one without; then the longer key): a `/` key (a folder mapping): BARE;
 *   else TARGET(its value, the text K has at its `*`). No key: not found.
 *   TARGET(V, STAR):
 *   - a string starting `./`: not found when a segment after its first, or a segment of STAR, is
 *     `.`, `..` or `node_modules` (no target leaves D); else FILE(JOIN(D, V with every `*` replaced
 *     by STAR));
 *   - another string: BARE for `imports` when it starts neither `../` nor `/` (a package), else not
 *     found;
 *   - an array: the first element's TARGET that is not "not found"; none: not found;
 *   - an object: its keys in order that are `types`, `import`, `default` or, for a TypeScript
 *     importer F, one of the `customConditions` of F's governing tsconfig (the nearest entry of F's
 *     directory, when it is known and has them; sprint 11G, decision 470 (c)), the first such
 *     value's TARGET that is not "not found". Every ENTRY and TARGET call FIND makes for F carries
 *     that set (the `#` imports map, a self name's PACKAGE, the isolated walk's and the hoisted
 *     workspace PACKAGE); none: not found;
 *   - anything else (`null`): not found.
 *   FILE(P): P ending `.ts`, `.tsx`, `.mts` or `.cts`: P when indexed, else not found. Else when P's
 *   last segment holds a `.`: the first indexed stem + SUB(E) (E and stem as AT reads them); none:
 *   NON-CODE when E is not a code extension (below), else not found. Else not found. TARGET reads
 *   FILE(P); when that finds no module, REDIRECT over FILE's candidates of P in FILE's order (P
 *   itself when it ends a TypeScript extension), then P itself when it ends `.js`, `.mjs` or `.cjs`
 *   (TypeScript's JavaScript pass); with no source, FILE(P)'s own answer (not found, or NON-CODE).
 * - REDIRECT(CANDIDATES): the first candidate whose SOURCE is defined; that source file is the module.
 * - SOURCE(P), the output redirect (sprint 11G, decision 470 (a): TypeScript's output name read
 *   backwards; a monorepo's packages point `types`, `main` and `exports` at build output the walk
 *   does not index). G is the `tsconfigs` entry of P's directory, else of its nearest ancestor, at
 *   directory GD; absent or unknown: undefined. P's kind is set by the first extension it ends with:
 *   `.d.ts` (declaration; sources `.ts`, `.tsx`), `.d.mts` (declaration; `.mts`), `.d.cts`
 *   (declaration; `.cts`), `.js` (JavaScript; `.ts`, `.tsx`, or `.ts` alone when G has `jsx`
 *   `preserve`), `.mjs` (`.mts`), `.cjs` (`.cts`); any other P: undefined. BARE is P less that
 *   extension. The output directory O is `declarationDir` else `outDir` for a declaration, `outDir`
 *   for JavaScript. O absent: the stem is BARE (the output sits beside its source). Else C, the
 *   common source directory, is G's `rootDir`, else GD when G is `composite`, else undefined (the
 *   engine does not read the program's files: no answer); C undefined, or BARE not under O (O is
 *   `''`, or BARE starts O + `/`): undefined; else the stem is C + `/` + BARE's rest after O (the
 *   rest alone when C is `''`). SOURCE(P) is the one stem + source extension that is a WorkspacePath,
 *   is indexed, and whose own governing tsconfig is the one at GD; none, or more than one: undefined.
 * - AT(D, R), the module relative path R names from directory D, TypeScript 5.9's `moduleResolution:
 *   bundler` restricted to TypeScript and declaration files: P is D joined with R, empty and `.`
 *   segments dropped and `..` popping one (popping above the workspace root: no candidate). Unless R
 *   names a directory (its last `/`-separated part is empty, `.` or `..`):
 *   - when P's last segment holds a `.`: its extension E is the first of `.d.ts .d.mts .d.cts .mjs
 *     .mts .cjs .cts .ts .js .tsx .jsx .json` that P ends with, else the text from its last `.`;
 *     stem + each of SUB(E), stem being P without E;
 *   - then P + `.ts`, P + `.tsx`, P + `.d.ts`.
 *   Then P + `/index.ts`, `/index.tsx`, `/index.d.ts` (`index.*` when P is the root). The first
 *   candidate that is a WorkspacePath and `isIndexed` holds is the module M.
 *   SUB: `.mjs .mts .d.mts` -> `.mts .d.mts`; `.cjs .cts .d.cts` -> `.cts .d.cts`; `.json` ->
 *   `.d.json.ts`; `.tsx .jsx` -> `.tsx .ts .d.ts`; `.ts .d.ts .js` -> `.ts .tsx .d.ts`; any other E
 *   -> `.d<E>.ts`.
 *   No candidate indexed: NON-CODE (controller decision 206.2) when R's last `/`-separated part is
 *   not empty, `.` or `..`, holds a `.`, and the text from its last `.` is not a code extension
 *   (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`; so `.json`, `.css`, `.svg`); else not found.
 * - RELATIVE(D, R): the first indexed file of, P, E and stem as in AT (Node.js's CommonJS algorithm,
 *   https://nodejs.org/api/modules.html#all-together, after TypeScript's own candidates):
 *   - unless R names a directory: AT's candidates of R as a file; then stem + each of JS(E); then
 *     P + `.js`, P + `.jsx`. JS(E): `.js .ts .d.ts` -> `.js .jsx`; `.jsx .tsx` -> `.jsx .js`; `.mjs
 *     .mts .d.mts` -> `.mjs`; `.cjs .cts .d.cts` -> `.cjs`. Node adds neither `.mjs` nor `.cjs`;
 *   - what RELATIVE(P, T) finds for each T of the `typings`, `types` and `main` that P's
 *     `packageJsons` entry has, in that order, less a trailing `/`, this step left out
 *     (LOAD_AS_DIRECTORY; `exports` is read for a package name alone);
 *   - P + `/index.ts`, `/index.tsx`, `/index.d.ts`, `/index.js`, `/index.jsx`.
 *   None indexed: NON-CODE or not found, as in AT.
 *
 * Binding B read from file F with hop count h (0 for the site's own binding):
 * - FIND(F, B.module) EXTERNAL, at any h (a name a package exports is the package's): `external`,
 *   no target, confidence 0.6, reason `builtin` when builtin and none otherwise (controller decision
 *   214 (d): outside the graph, so no edge and no module).
 * - BARE or NON-CODE: unresolved `no-resolver` when h is 0, else `no-definition`.
 *   Both lie outside ts-path's scope (controller decisions 205(b), 206.2): declining one is not
 *   looking (INV-14), so a later link's answer stands. Not found: unresolved `module-not-found`;
 * - found M: `B.imported` `*` (`export * from`): unresolved `wildcard`; no `imported` (`import * as
 *   ns`, `import x = require(..)`, `export * as ns from`): unresolved `module-binding` at an
 *   `import` site, else WHOLE M; else NAME N = `B.imported` IN M at h.
 *
 * FOLLOW binding B' read from M at h: unresolved `reexport-depth` when h is 5, else B' read from M
 * at h + 1 (for the original ref).
 *
 * NAME N IN M at h, with T = `definitions.moduleExports(M)` (undefined from a lookup without the
 * member, as `definerExported` is) and I = `definitions.importBindings(M)`;
 * a PLAIN binding is one with no `reexport` mark and `imported` not `*`, a RE-EXPORT one marked
 * `reexport` with `imported` not `*`, a STAR one marked `reexport` with `imported` `*`. T with
 * `commonJs`: COMMONJS N IN M (below). Else:
 * 1. T has entries named N: when their `local`s are all one present name L:
 *    - PLAIN elements of I with `local` L: exactly one and `symbolNamed(M, L)` undefined: FOLLOW it;
 *      more than one, or one beside a definer: unresolved `no-definition`;
 *    - none: `symbolNamed(M, L)` is an fqn, `definerExported(M, L)` is `true` and
 *      `symbolsNamed(M, L)` is that one fqn alone: `resolved`, target `{ fqn, filePath: M }`,
 *      confidence 0.6; else unresolved `no-definition`: a definer not exported, a name with two
 *      meanings (a value and a type, two fqns: decision 193's "two fqns: refused", controller
 *      decision 211), a declaration the graph does not emit (a namespace), or a lookup without
 *      `definerExported` or `symbolsNamed`. A function, class, interface, type alias, enum or
 *      module-level variable (MEMBER) is a definer (controller decision 211), at an `import type`
 *      site as at any other;
 *    two different locals, or an entry with none (`export default <expression>`): unresolved
 *    `no-definition`.
 * 2. Else the RE-EXPORT elements of I with `local` N: exactly one: FOLLOW it; more: `no-definition`.
 * 3. Else, N not `default` (`export *` never re-exports it), the STAR elements of I in order: when
 *    FIND(M, its module) finds no module, or EXPORTS(W, N) is unknown for the one it finds:
 *    unresolved `no-definition`. Exactly one STAR element whose W says yes: `reexport-depth` when h
 *    is 5, else NAME N IN W at h + 1; more than one (even naming one W twice): `no-definition`;
 *    none: rule 4.
 * 4. Else unresolved `name-not-exported` when T is defined and `complete`, else `no-definition`.
 *
 * COMMONJS N IN M (sprint 12I, controller decision 518), M's entries being C-EXTRACT's ModuleExport:
 * - an entry's answer: its `fqn`: `resolved`, target `{ fqn, filePath: M }`, confidence 0.6; else its
 *   `module`: FOLLOW the binding of that module with its `imported` (none: the whole of it); else its
 *   `local` L: FOLLOW the one PLAIN element of I with `local` L when `symbolNamed(M, L)` is
 *   undefined, or L's one definer, as in rule 1 (exported or not); else unresolved `no-definition`;
 * - ONE OF several answers: the target they share; `ambiguous` (INV-31) over every target when they
 *   differ; unresolved `no-definition` when one of them has none. Of a single answer: itself;
 * - N `default`: ONE OF the entries `export=` and `default`; another N that entries name: ONE OF them;
 * - else ONE OF, for each entry `export=`, N on what it holds: with a `module` (or an L that is an
 *   import's), NAME N IN that module when it is the whole of it, else `no-definition`; with L or
 *   `fqn`, the static member N of that SYMBOL (`typeMembers`; a class's inherited ones too).
 * WHOLE M: ONE OF the entries `export=` of a `commonJs` T; none: unresolved `module-binding`.
 *
 * EXPORTS(W, N), no file asked twice in one question (M itself counts as asked, so a cycle adds
 * nothing): T(W) undefined: unknown; an entry named N, or a RE-EXPORT binding with `local` N: yes;
 * else each STAR binding of W: FIND finds no module, or EXPORTS of the one it finds is unknown:
 * unknown, unless a later star says yes; yes: yes. No yes: unknown when T(W) is not `complete` or a
 * star was unknown, else no.
 *
 * `module` (controller decisions 148, 155, 205(d)): an `unresolved` answer whose own binding (h = 0)
 * found its module M carries `module: M`, whatever its reason, through every FOLLOW and star; a
 * `resolved` answer, an answer whose own binding found no module (BARE, NON-CODE, EXTERNAL, not
 * found), and a site with no `importBinding` carry none.
 *
 * REFERENCE, a `call` or `base` site R of file F (controller decisions 233 and 234, python-path's
 * precision rules: a dotted name is never resolved by its last segment); the first rule that applies.
 * Rule 5c is checked before rule 1, then rule 5b (BMO-229 R1b, decision 409: before rule 1, so a
 * `this.#P.N` computedReceiver site reaches it), then rule 5d (BMO-229 R1c, decision 411):
 * 1. R `computedReceiver` (`f().m()`, `a[0].m()`): unresolved `receiver-unknown`.
 * 2. No `nameParts`: unresolved `no-definition`.
 * 3. `nameParts` is `super` alone (`super(..)`): unresolved `receiver-unknown`. The constructor it
 *    runs needs the enclosing class's base and, when that class declares none, an inherited one: a
 *    guess (controller decision 233 (b)).
 * 4. R `boundLocally` (for TypeScript, a local binding may shadow its FIRST name part: controller
 *    decision 234): a `call` site with one name part carrying `localFunction` L (C-EXTRACT's: the
 *    SYMBOL fqn of the nested function the nearest enclosing binding of the name declares; BMO-245,
 *    controller decisions 464 and 465) is `resolved`, target `{ fqn: L, filePath: F }`, confidence
 *    0.9 (rule 6's own-file definer), when `hasSymbol(L)`. Otherwise unresolved `no-definition` with one name part,
 *    `receiver-unknown` with more. No module-level binding ever answers it.
 * 5. More than two name parts: a `call` site whose first name part is an EXTERNAL ROOT in F (below;
 *    BMO-229 R1g, controller decision 418): `external`, no target, confidence 0.6, reason
 *    `external-root` (`process.env.X.split`, `z.coerce.number`). Else unresolved `receiver-unknown`.
 *    X is an EXTERNAL ROOT in F when `symbolNamed(F, X)` is undefined and either the PLAIN elements
 *    of `importBindings(F)` with `local` X are exactly one binding B, of any form, and FIND(F,
 *    B.module) is EXTERNAL (an external package's declarations cannot name workspace types, unless
 *    the workspace augments them: AUGMENTATION below), or no element without a `reexport` mark has
 *    `local` X and X is in HOST_GLOBAL_ROOTS.
 * 5a. A `call` site whose name parts are `this` and one more (`this.m()`, `this.#m()`) and that
 *    carries `thisMethod` (the extractor's: the enclosing class's own method or class field;
 *    controller decision 334, citing 233: `this` is lexical, so this is not receiver typing). When it
 *    carries `receiverType` C too (BMO-174: an open instance method of a class C with an `extends`)
 *    and an instance property of C's bases HIDES N (below): what that property answers. Else `resolved`, target
 *    `{ fqn: thisMethod, filePath: F }`, confidence 0.9 for a final `#` or
 *    `private` method, 0.8 when the site carries `thisMethodOpen` (decision 420: an overridable
 *    method or a field, a declaration rather than a body certain to run), when
 *    `hasSymbol(thisMethod)`; else unresolved `receiver-unknown`. An inherited one carries
 *    `receiverType` alone (rule 5b). Without either (a `this` a function rebinds, a `this`
 *    parameter), and on any other site, rule 7 answers (`this` is receiver-unknown there). Sound for
 *    code that type-checks; RefSite.thisMethod lists the known limits.
 *    The INSTANCE PROPERTY N of a class (BMO-174, decisions 498 and 503) HIDES every method N of its
 *    chain, since an own property is read before any prototype (ECMA-262 10.1.8.1). It is the class
 *    field N of the nearest class that declares one, among the class and those its `extends` chain
 *    reaches (`typeBases`, each base read with find-D in its entry's file, with no hop limit), answered
 *    as rule 5b answers a field; failing that, what the code of those classes writes on `this` (C-EXTRACT's
 *    overwritten names), every class of the chain; but a class with a CERTAIN write replaces what its
 *    bases' SETTLED entries store, which are left out. A base that is not found, or an incomplete
 *    entry, adds nothing. A written name answers (BMO-263, controller decision 516) M, the functions the entries
 *    name, and, when no write is certain, the prototypes' N as well, since the call may run before the
 *    write: one function in M `resolved` at 0.8, several `ambiguous` at 0.5 with every one in
 *    `candidates` and the first as the target (the written ones, nearest class first, then the
 *    prototype's). Unresolved `receiver-unknown` when an entry has no `fqn` (a value the source does not
 *    tell), when the nearest N of a prototype is an accessor, which takes the write, and, with no certain
 *    write and no N on a nearer prototype, when a base is not found: it may hold an N.
 * 5b. Checked right after rule 5c, before rule 1 and before rule 4 (its receiver is a local binding by
 *    design): a `call` site carrying `receiverType` T (the extractor's: the plain type name the
 *    receiver's declaration declares; BMO-229 R1a, controller decisions 378 and 379) in one of three
 *    shapes, with N its last name part: two name parts X and N and no computedReceiver; three name
 *    parts `this`, P and N and no computedReceiver (R1b, decision 409: `this.P.N`, T the type the
 *    class's own property P declares); or computedReceiver with the one name part N (R1b:
 *    `this.#P.N`). A site of any other shape is left to the rules below, whatever it carries. D, the
 *    declared type:
 *    - `symbolNamed(F, T)` is an fqn ending `#` that `symbolsNamed(F, T)` holds alone, and no PLAIN
 *      element of `importBindings(F)` has `local` T: D is that fqn, declared in F;
 *    - else `symbolNamed(F, T)` is undefined, the PLAIN elements with `local` T are exactly one
 *      binding B, and B read from F with hop count 0 (an import site's answer for B, above) is
 *      `resolved` with a target whose fqn ends `#`: D is that fqn, declared in the target's file;
 *    - else D is not found (BMO-229 R1-lib). When `symbolNamed(F, T)` is undefined, no element of
 *      `importBindings(F)` without a `reexport` mark has `local` T (a plain, default, namespace `*`
 *      or type-only import of T all bind T: every such element, not the PLAIN filter, which excludes
 *      `imported === '*'`; a re-export binds nothing in F), and T is a key of ES_PROTOTYPE_MEMBERS:
 *      `external`, no target, confidence 0.6, reason `builtin` when N is in T's set, else unresolved
 *      `receiver-unknown`. `receiverMemberTested` does not refuse this built-in answer. Anything else
 *      stays unresolved `receiver-unknown` (T bound by an external package import, a T that is no key
 *      such as `Headers` or `Iterator`, two meanings, a value that is no type).
 *    When D is found and the site carries `receiverMemberTested`, the test MAY NARROW the receiver
 *    (BMO-270, controller decision 524) when the site has no `receiverTestedBy`, or when one of the
 *    names there, read on D as N is below (nearest `extends` base included), has no declaration, or one
 *    with `thisGuard`: unresolved `receiver-unknown`. Any other member returns a plain value, which
 *    narrows nothing, so N is answered as on a site with no test.
 *    Then M = `typeMembers(D, N)` or, when D declares no N, the nearest declaration of N among D's
 *    `extends` bases (BMO-229 R1f, controller decision 419: `typeBases`, each base name read in the
 *    file of the entry that lists it with find-D, at most 5 base hops per lookup; an incomplete
 *    entry, a base not found, a cycle, a deeper chain, or bases answering two fqns refuse; the
 *    `inheritedMembers` helper). Each receiverPath step reads its member the same way: `resolved`,
 *    target `{ fqn, filePath: D's file, or the declaring base's file when inherited }`, confidence 0.8,
 *    when M is not empty, `hasSymbol(fqn)`, and either every entry of M is a `method` with `static`
 *    false and the same defined `fqn` (overloads), or (R1e, decision 409) every entry of M is a
 *    `property` with `static` false and the same defined `fqn` (a property signature or a class
 *    field, a constructor parameter property included, whose MEMBER's SYMBOL is `D#N.`). Else unresolved
 *    `receiver-unknown`: an accessor (tsc answers the getter, but the call runs the value it returns), a
 *    property with no `fqn`, a method beside a property, a static member
 *    beside or instead of the instance one (they share one fqn), a type alias or an enum (no
 *    members), a lookup without `typeMembers`.
 *    When no class of D's chain declares N, or M is a method, and the code of one writes N, the INSTANCE
 *    PROPERTY N (rule 5a) answers instead (decisions 498 and 516).
 *    The `this` and `super` forms (BMO-174, controller decisions 496 to 503), T the enclosing class C,
 *    two name parts and no receiverPath, read what the object ECMA-262 names holds under N, and answer
 *    it as M above, nearest class first; entries of the other placement are passed over:
 *    - an inherited `this.N()`: C's INSTANCE PROPERTY N (rule 5a); failing that, the prototypes' own
 *      instance methods and accessors of C and its bases;
 *    - `super.N()` (13.3.7.3): the prototypes' from C's bases on, whatever C declares, with fields and
 *      written names passed over (no prototype holds them; decisions 501 and 503);
 *    - with `receiverStatic`, either form: the constructors' own static entries, `super` from C's
 *      bases on: a class's static field, which 15.7.14 defines after its methods, else its methods and
 *      accessors with what its code writes under N (the nearest class that declares N ends the walk,
 *      one that only writes it does not): one function `resolved`, several `ambiguous`, the first as
 *      the target (the nearest class's first, its method before what it writes).
 *    A declaration of the other placement with the same fqn refuses (the SYMBOL names both).
 *    The JavaScript forms (BMO-268, controller decision 520):
 *    - find-D also reads T ending `#` as that fqn, declared in F, and T `NS.X` as the class rule 7
 *      answers for NS and X;
 *    - when D is not found and T is a function's name by the same reading, its fqn O ending `().`
 *      (`new F()`): the functions the code stores on O's prototype under N, as rule 5e answers them;
 *    - a `receiverPath` step f on a class D of a JavaScript file, or on one with no declaration of f in a
 *      TypeScript file, reads the FIELD VALUES f of the classes K of D's chain, nearest first
 *      (`typeMembers('K=', f)`, and `'*'` there, which stands for every name but a `#f`), less the
 *      SETTLED ones of a K below which another class defines the field f or writes it with a CERTAIN
 *      write: a class's definitions and constructor run after its base's (ECMA-262 13.3.7.1, 15.7.14).
 *      Each is a class by its `type`, read in the file that lists it; one with `nullable` adds nothing.
 *      Unresolved `receiver-unknown` when none is left, when one has no `type`, when K declares an
 *      accessor or a method f and no class of the chain a field f (a setter takes the write), when a
 *      TypeScript K declares f, and, but for a `#f`, when `typeMembers('*', f)` or
 *      `typeMembers('*=', f)` holds an entry: some file writes f on an object it does not tell. What a
 *      base class not found writes is not seen. With no such value and a TypeScript declaration of f,
 *      the step reads that declaration as above;
 *    - several classes, from `receiverTypes` or from such a step: each is answered on its own.
 *      `external` `builtin` when every one is, unresolved `receiver-unknown` when one has no target; else
 *      `resolved` with the one target they share, or `ambiguous` at 0.5 with every one in `candidates`
 *      (decision 510).
 *    - a first name `(i)` of `receiverPath` (BMO-272, decision 530): the parameter at place i of the
 *      constructor of T, a class of F. The names after it are read from each value of GIVEN(T, i)
 *      (ts-constructors.ts), as from a field's; a field value whose `path` begins so is read alike.
 *      Unresolved `receiver-unknown` when GIVEN has no answer, holds nothing, or one value has no target. A
 *      constructor that gives the parameter back to itself adds nothing.
 *    The edge points at the member the receiver's declared type declares, tsc's answer, an
 *    interface's method signature or property signature included (decisions 378 and 409): dispatch
 *    to overrides and implementations is not followed, and neither is the function value a property
 *    holds. A site carrying `receiverType` that 5b does not resolve is never answered by a
 *    later rule.
 * 5c. Checked before rule 1 and before rule 4 (BMO-229 R1-lib, controller decisions 378, 379, 394
 *    and 406): a `call` site carrying `receiverBuiltin` K. With N its last name part: `external`, no
 *    target, confidence 0.6, reason `builtin` when N is in K's set of ES_PROTOTYPE_MEMBERS, else
 *    unresolved `receiver-unknown`. The answer is final: `computedReceiver` and `boundLocally` do
 *    not refuse it, and a later rule never answers the site (a two-part `JSON.parse` carrying
 *    `receiverBuiltin` String is `receiver-unknown`, not rule 7's builtin).
 * 5d. Checked right after rule 5b, before rule 1 and before rule 4 (BMO-229 R1c, controller decision
 *    411): a `call` site carrying `receiverCall` I (the extractor's: the id of the call site, in F,
 *    whose result the receiver is) in one of two shapes, with N its last name part: two name parts X
 *    and N and no computedReceiver, or computedReceiver with the one name part N. A site of another
 *    shape is left to the rules below. The answer is final: a later rule never answers the site.
 *    - S, the site of this batch (the `refs` of this `resolve` call) whose id is I; none:
 *      unresolved `receiver-unknown`.
 *    - A, this resolver's answer for S under these rules, the inner call first (the second phase).
 *      Answers are memoized per batch, so a site is answered once and A is the answer this batch
 *      returns for S. Following `receiverCall` from a site to S is one hop; a chain of hops longer
 *      than 5 (S's own answer would need a sixth) is unresolved `receiver-unknown`.
 *    - (R1g, decision 418) A `external` with a reason other than `builtin`, the site carrying
 *      `receiverCallClosed`, hops plus `receiverPath`'s length at most 5, and S not host-rooted (S
 *      has two or more name parts and its first is in HOST_GLOBAL_ROOTS with no definer and no
 *      binding in F): `external`, no target, confidence 0.6, reason `external-root`. A host call's
 *      literal key can select a workspace type (`HTMLElementTagNameMap`), so it never propagates.
 *    - (controller decision 529, amending 418) A `external` builtin for member M (S's last name
 *      part) of built-in K, K as the rule that answered S read it: rule 5c's receiverBuiltin, rule
 *      5b's built-in fallback or path step, this rule's returned or followed built-in, or for a
 *      static `NS.M` rule 7's ES static members (rule 6's global functions and constructors are
 *      not followed). K' = ES_PROTOTYPE_RETURNS(K, M), or ES_STATIC_RETURNS(NS, M) for a static:
 *      the key the lib's declared return names over every overload (`self`, a built-in B, or an
 *      iterator interface I). The site is answered as rule 5c answers receiverBuiltin K'. M absent
 *      from the table (`open`: a type parameter, `any`, a union, `void`, a type with no key, as in
 *      `m.get(k).run()`), a `receiverPath`, more than 5 hops and a host-rooted S are unresolved
 *      `receiver-unknown`. The augmentation refusal applies to M (S's own answer) and to N.
 *    - (controller decision 533) M absent there but in ES_ELEMENT_RETURNS(K, M), which names K's type
 *      parameter P and whether `| undefined` comes with it, and S's K carrying the type arguments the
 *      source writes (S's `receiverTypeArgs` beside its receiverBuiltin or built-in receiverType with
 *      no path, or the declared return's `returnTypeArgs` when every entry agrees, read in R's file):
 *      the site is answered from P's argument, a built-in key as rule 5c answers it, a type name T
 *      by rule 5b (found in the file the argument is written in, the member rule and its refusals
 *      included). A nullable P needs `receiverCallNullSafe`. No argument, an unreadable one, a static
 *      and a `self` or other result (which keep no argument) are unresolved `receiver-unknown`.
 *    - A not `resolved`, or with no target: unresolved `receiver-unknown`.
 *    - R = `declaredReturns(A.target.fqn)`. R empty, a lookup without `declaredReturns`, or entries
 *      that disagree (two entries with a different `returnType` or `returnBuiltin`, or one entry
 *      with neither: decision 411 Q3, overloads must agree because tsc picks one by its arguments):
 *      unresolved `receiver-unknown`.
 *    - R's `returnBuiltin` K: rule 5c's answer for K (`external` builtin when N is in K's set of
 *      ES_PROTOTYPE_MEMBERS, else unresolved `receiver-unknown`).
 *    - R's `returnType` T, written in G (R's `filePath`; decision 394: T is read where it is
 *      written): D, the declared type, is found by rule 5b's three bullets with G for F, the
 *      built-in fallback included (G's definers and import bindings, never F's). Then rule 5b's
 *      `receiverMemberTested` refusal (when D is found and the test may narrow it) and its member rule
 *      `typeMembers(D, N)` answer it, confidence 0.8, exactly as for a site carrying `receiverType`.
 *    The edge points at the member the callee's declared return type declares (decisions 378 and
 *    409). The return type is never inferred from a body; a callee with no declared return, an
 *    accessor, a property holding a function, and a `this`, alias, union or type-parameter return
 *    leave the site unresolved `receiver-unknown`.
 * 5e. Checked first, before rules 5c and 1 (BMO-263, controller decision 514): a `call` site carrying
 *    `receiverObject` O (the extractor's: the object, function, class or module its last name part N is
 *    read from). The answer is final.
 *    - O ends `#` (a class): rule 5b's `this` form answers for the type O, its written names included;
 *      with `receiverStatic`, from its static members alone (`C.N()`: BMO-269, decision 522).
 *    - A `this.N()` is unresolved `receiver-unknown` when `typeMembers('*', N)` holds an entry, or
 *      `typeMembers('*', P)` with P the path of F as C-EXTRACT spells a module (`./lib/app`, for an
 *      `index` file its directory too): the function around the call may run with another `this`, whose
 *      N some file of the workspace writes or does not know.
 *    - M = the entries of `typeMembers(O, N)` whose `static` is the site's `receiverStatic`, the
 *      functions the code stores under N there. One: `resolved`, confidence 0.8 (the source stores no
 *      other function, and the call may still run before the write). Several: `ambiguous`, confidence
 *      0.5, with every one in `candidates` (decision 510) and the first written as the target. Rule 5b
 *      answers alike when a class declares a method N and the code stores another under
 *      `C.prototype.N`. None, or an entry with no `fqn` (a write whose value the source does not tell)
 *      or whose `hasSymbol` is false: unresolved `receiver-unknown`.
 *    - (BMO-272, decision 528) Each entry is answered by its VALUE, read in the file that lists it: an `fqn`
 *      as above; `named`, what a call of the name `type`, with `path` read from it, written in that file
 *      gets; else N read from `type` through `path`, as rule 5b reads a `receiverPath`. An object or an
 *      instance itself is no function: an object beside a function is passed over, an instance refuses. Of
 *      several values each is answered, as of several classes (rule 5b). An entry with `by` counts only when
 *      that name is `resolved` to a COPY HELPER (`typeMembers(it, '=')` holds an entry), else it refuses;
 *      and every name of O refuses when its entry `*` is `by` one. More than 5 values in turn refuse.
 *    - A T ending `.` in rule 5b is such an object O: each name of `receiverPath`, then N, is read from its
 *      own entries. Where O was read from a field or a parameter, `typeMembers('*', name)`, and for a name
 *      before N `typeMembers('*=', name)`, refuses as it does for a field, but for an entry that is `certain`:
 *      the objects that were given the name list it themselves (decision 530).
 *    - Rule 7's `o.N()` and `NS.o.N()`, and the same with more names before N, o an object its file exports:
 *      O's own entries answer.
 *    An object whose prototype chain holds O and stores its own N is not followed, as an override of a
 *    class's method is not (rule 5b). Known limits: `O[k] = ..`, a write to O.N through an import of
 *    another file (it refuses `this.N()` alone), and a copy of O that its file reaches by a
 *    bare specifier (an alias, a workspace package) or through another module's re-export.
 * 6. One name part N (a call `f()`, a `new X()` alike, or a base `extends X`), with D =
 *    `symbolNamed(F, N)` and P the PLAIN elements of `importBindings(F)` whose `local` is N (a
 *    re-export binds no name in F):
 *    - D an fqn: when P is empty and `symbolsNamed(F, N)` is that one fqn alone: `resolved`, target
 *      `{ fqn: D, filePath: F }`, confidence 0.9 (exported or not: F's own scope). Else unresolved
 *      `no-definition` (an import beside a definer of N, two meanings, a lookup without
 *      `symbolsNamed`). A `.js` file with no import or export too (BMO-268, decision 520, amending 407's
 *      Q4): Node runs every file as a module of its own, CommonJS or ES by the nearest package.json's
 *      `type`, so no other file can change its names. Known limit: two classic `<script src>` of one
 *      HTML page share their top-level names, and the later declaration of one replaces the earlier.
 *    - D undefined and P exactly one binding B: A = B read from F with hop count 0 (an import site's
 *      answer for B, above; WHOLE M for a whole-module one). A `resolved`: `resolved`, A's target,
 *      confidence 0.8; A `external` (no target, confidence 0.6, reason `builtin` when builtin) or
 *      `ambiguous`: A itself; else unresolved `no-definition`.
 *    - D undefined and P empty (BMO-168, controller decision 334): a `call` site whose N is in
 *      ES_GLOBAL_FUNCTIONS or ES_GLOBAL_CONSTRUCTORS, or a `base` site whose N is in
 *      ES_GLOBAL_CONSTRUCTORS: `external`, no target, confidence 0.6, reason `builtin` (a `node:`
 *      import's answer shape: the language's own global, outside the graph); else unresolved
 *      `no-definition` (a host's global such as `console`, `process` or `setTimeout`, which the
 *      runtime and tsconfig `lib`/`types` decide; 19.1's values; a 19.4 namespace called bare; a name
 *      the graph does not emit).
 *    - Else (several bindings): unresolved `no-definition`.
 * 7. Two name parts NS and N: when `symbolNamed(F, NS)` is undefined and the PLAIN elements of
 *    `importBindings(F)` whose `local` is NS are exactly one binding B with no `imported` (`import *
 *    as NS from`, `import NS = require(..)`: a whole-module binding, so `NS.N` is N as B's module
 *    exports it; a module binding, never a receiver's type), or whose `imported` is `default` and
 *    whose module FIND finds is a `commonJs` one whose entries `default`, if any, hold what its
 *    entries `export=` do (Node binds its whole `module.exports`; decision 518), FIND(F, B.module):
 *    - EXTERNAL: `external`, no target, confidence 0.6, reason `builtin` when builtin (an import's);
 *    - BARE, NON-CODE or not found: unresolved `no-definition`;
 *    - found M: A = NAME N IN M at hop 0 (above), then as A in rule 6.
 *    When `symbolNamed(F, NS)` is undefined and no PLAIN element of `importBindings(F)` has `local`
 *    NS (BMO-168, controller decision 334): a `call` site whose NS is a key of ES_STATIC_MEMBERS
 *    and whose N is among NS's members there, or a `base` site whose NS is `Intl` and whose N is in
 *    INTL_CONSTRUCTORS (a base names a class; no other static member is one): `external`, no
 *    target, confidence 0.6, reason `builtin`. A member the table does not list (one a `declare global` augmentation
 *    adds, a host's such as `Error.captureStackTrace`, a value such as `Math.PI`, a prototype's)
 *    falls to the next sentence.
 *    Then (R1g, decision 418) a `call` site whose NS is an EXTERNAL ROOT in F (rule 5) through a
 *    named or default binding, or through no binding (a host root): `external`, no target,
 *    confidence 0.6, reason `external-root`. A base is never external-root.
 *    Then (BMO-269, controller decision 522) a `call` site whose NS is one named import, or one default
 *    import of a module that is no CommonJS one, and names a class C (found as rule 5b finds a type):
 *    rule 5e's answer for C's own members, confidence 0.8; unresolved `receiver-unknown` when
 *    `typeMembers(C, '*')` holds an entry (C's file gives the name another value). So for three name parts
 *    NS, C and N, with NS a whole-module binding. Known limit: a write to `C.N` in a third file.
 *    Otherwise (a definer named NS, an import that names no class, no binding or several, `this`,
 *    `super`, a global's unlisted member): unresolved `receiver-unknown`.
 * 8. A `base` site whose answer by rule 6 or 7 has a target or a candidate not ending `#` (a
 *    variable or a function, not a TYPE_DECL's SYMBOL; an fqn ends with its last descriptor's suffix,
 *    schema 04 SYMBOL.fqn): unresolved `receiver-unknown` (controller decision 233 (c)).
 * No `call` or `base` answer carries `module`.
 *
 * AUGMENTATION (BMO-237, controller decisions 423, 427 and 428, amending PR 110's decision 418): a
 * workspace `declare module 'x' { .. }`, `declare global { .. }` or global script (a source `.d.ts`
 * included) adds to an external module's, a host interface's or the ES lib's declarations, so tsc
 * can answer a call the rules above call external with a workspace declaration. For a `call` site
 * whose last name part is N, let A = `augmented(N)` (DefinitionLookup.augmented; a lookup without it
 * never refuses):
 * - an `external-root` answer (rules 5, 7 and 5d) is instead unresolved `receiver-unknown` when A is
 *   `named` (some block declares N) or `carried` (some block brings in a type a name list cannot see
 *   through: a reference to another type, an index signature of one, script code; or the set holds a
 *   JavaScript classic script);
 * - a `builtin` answer from rule 5c, rule 5b's built-in fallback, rule 5d's returned or followed
 *   built-in (decision 529), a receiverPath step's built-in, rule 7's ES static members and rule 6's
 *   ES global functions and constructors is instead unresolved `receiver-unknown` when A is `named` or `merged` (some block
 *   has a heritage clause, a parse error or a statement or member of an unlisted kind, so a member
 *   no name lists may reach a built-in type; or the set holds a JavaScript classic script).
 * A `base` site, a typed answer to a workspace member and a plain external import answer (`node:`
 * modules included) never change. The test is workspace-wide, not per tsconfig program.
 *
 * The ECMAScript globals (BMO-168, controller decision 334), ECMA-262 16th edition (ES2025) section
 * 19, "The Global Object", and ECMA-402 12th edition section 8, "The Intl Object"; `boundLocally`,
 * `symbolNamed` and the PLAIN import bindings above are the only test of "bound in scope":
 * - ES_GLOBAL_FUNCTIONS: 19.2's function properties (eval, isFinite, isNaN, parseFloat, parseInt,
 *   decodeURI, decodeURIComponent, encodeURI, encodeURIComponent).
 * - ES_GLOBAL_CONSTRUCTORS: 19.3's constructor properties (AggregateError, Array, ..., WeakSet).
 * - ES_STATIC_MEMBERS: for each 19.3 constructor and each 19.4 object (Atomics, JSON, Math,
 *   Reflect), and for Intl, the function-valued properties the edition gives that object itself (its
 *   "Properties of the X Constructor" or the object's own section), each typed-array constructor
 *   with %TypedArray%'s `from` and `of`; a constructor with none has an empty list.
 *   INTL_CONSTRUCTORS: the constructors among Intl's members (Collator, DateTimeFormat,
 *   DisplayNames, DurationFormat, ListFormat, Locale, NumberFormat, PluralRules,
 *   RelativeTimeFormat, Segmenter). 19.1's values
 *   (globalThis, Infinity, NaN, undefined) and every host global are in no table.
 * - ES_PROTOTYPE_MEMBERS (BMO-229 R1-lib, rules 5b and 5c): ECMA-262 16th edition (ES2025) sections
 *   20-27. Each built-in prototype's own function-valued string-keyed properties, unioned along the
 *   prototype chain (no `constructor`, no accessors, no Symbol keys, no Annex B, nothing after
 *   ES2025). The lists are in es-prototypes.ts. ReadonlyArray, ReadonlyMap and ReadonlySet keep only
 *   the methods whose algorithm never writes `this`.
 */
export class TsPathResolver implements Resolver {
  readonly id = 'ts-path';
  readonly precision = 'syntactic';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    kinds: ['call', 'import', 'base'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  private definitions: DefinitionLookup | undefined;
  private asks: ConstructorAsks | undefined;

  private readonly tsProject: TsProjectConfig | undefined;
  /** Decision 529: each `external` builtin answer's table entry, read by rule 5d. */
  private readonly builtinOrigins = new WeakMap<Resolution, BuiltinOrigin>();

  constructor(options: TsPathOptions = {}) {
    this.tsProject = options.tsProject;
  }

  async open(workspace: ResolverWorkspace): Promise<void> {
    this.definitions = workspace.definitions;
  }

  async fileChanged(_filePath: WorkspacePath, _text: string | null): Promise<void> {}

  async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const diagnostics = {
      resolverId: this.id,
      filePath,
      siteCount: refs.length,
      backend: 'ready' as const,
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    if (ctx?.token?.isCancellationRequested) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'cancelled')),
        diagnostics,
      };
    }
    if (!isLookedAtFile(filePath)) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'no-resolver')),
        diagnostics,
      };
    }
    this.asks = undefined;
    const batch: BatchContext = {
      sitesById: new Map(refs.map((ref) => [ref.id, ref])),
      memo: new Map(),
      active: new Set(),
    };
    const resolutions = refs.map(
      (ref) => this.answerSite(filePath, ref, definitions, batch).resolution,
    );
    return { resolutions, diagnostics };
  }

  /**
   * The module file each question's import loads (BMO-204, controller decisions 354, 354a; C-RESOLVE
   * Resolver.loads). Before `open` or after `close`: rejects `workspace-not-open`. A `filePath` that is
   * not a TypeScript or JavaScript file (the test `resolve` applies): every question maps to `[]`.
   * Otherwise each question maps to `[S]` when `findModule(filePath, Q.module, definitions,
   * options.tsProject)` (the hop-0 search every import answer of this link uses: relative candidates,
   * and for a JavaScript file the extension pass and the implicit project; for a TypeScript file
   * tsconfig `paths` and `baseUrl`, `#` imports, self names and workspace packages through `exports`,
   * wildcards included, else `typings`/`types`/`main`, then `index`) finds an indexed file S other
   * than `filePath`; else `[]` (a bare external name, not found, declined, or the file itself).
   * `Q.relativeDepth` and `Q.imported` are
   * not read: a statement loads its specifier's module whatever it binds, a type-only or side-effect
   * import included. `ctx` is not read. Nothing is cached between calls.
   */
  async loads(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    _ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const answers = new Map<string, readonly WorkspacePath[]>();
    for (const q of questions) {
      let files: readonly WorkspacePath[] = [];
      if (isLookedAtFile(filePath)) {
        const found = findModule(filePath, q.module, definitions, this.tsProject);
        if (found.kind === 'found' && found.file !== filePath) files = [found.file];
      }
      answers.set(q.id, files);
    }
    return answers;
  }

  status(): ResolverStatus {
    return {
      resolverId: this.id,
      state: this.definitions !== undefined ? 'ready' : 'stopped',
      restarts: 0,
    };
  }

  async close(): Promise<void> {
    this.definitions = undefined;
  }

  /**
   * REAL (BMO-229 R1c): this batch's answer for `ref`, memoized by site id so a site rule 5d reads
   * during another site's answer is answered once, with the same object. `hops` is 0 for a site 5d
   * does not answer. A site met again while its own answer is being computed is `receiver-unknown`.
   */
  private answerSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    const known = batch.memo.get(ref.id);
    if (known !== undefined) return known;
    if (batch.active.has(ref.id)) {
      return { resolution: unresolved(ref, this.id, 'receiver-unknown'), hops: 0 };
    }
    batch.active.add(ref.id);
    const answer = this.computeSite(filePath, ref, definitions, batch);
    batch.active.delete(ref.id);
    batch.memo.set(ref.id, answer);
    return answer;
  }

  private computeSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    if (
      ref.kind === 'call' &&
      ref.receiverBuiltin === undefined &&
      ref.receiverType === undefined
    ) {
      const { receiverCall, nameParts } = ref;
      const shaped =
        ref.receiverPath !== undefined
          ? nameParts.length >= 1
          : ref.computedReceiver === true
            ? nameParts.length === 1
            : nameParts.length === 2;
      if (receiverCall !== undefined && shaped) {
        return this.resolveCallResult(filePath, ref, receiverCall, definitions, batch);
      }
    }
    return { resolution: this.resolveSite(filePath, ref, definitions), hops: 0 };
  }

  /** REAL (BMO-229 R1c): REFERENCE rule 5d (class doc). The answer is final. */
  private resolveCallResult(
    filePath: WorkspacePath,
    ref: RefSite,
    innerId: string,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    const refused = (hops: number): SiteAnswer => ({
      resolution: unresolved(ref, this.id, 'receiver-unknown'),
      hops,
    });
    const innerSite = batch.sitesById.get(innerId);
    if (innerSite === undefined) return refused(0);
    const inner = this.answerSite(filePath, innerSite, definitions, batch);
    const hops = inner.hops + 1;
    const path = ref.receiverPath ?? [];
    // R1g: a closed call on an import-rooted external chain stays external. A builtin inner result
    // is often a type parameter the caller fills, and a host root's literal key can select a
    // workspace type (`HTMLElementTagNameMap`), so neither propagates.
    const [innerHead] = innerSite.nameParts;
    if (
      inner.resolution.status === 'external' &&
      inner.resolution.reason !== 'builtin' &&
      ref.receiverCallClosed === true &&
      hops + path.length <= MAX_CALL_RESULT_HOPS &&
      !(
        innerSite.nameParts.length >= 2 &&
        innerHead !== undefined &&
        this.hostRoot(filePath, innerHead, definitions)
      )
    ) {
      return { resolution: this.externalRootAnswer(ref, definitions), hops };
    }
    if (inner.resolution.status === 'external' && inner.resolution.reason === 'builtin') {
      return { resolution: this.builtinResult(filePath, ref, innerSite, inner, definitions), hops };
    }
    const target = inner.resolution.status === 'resolved' ? inner.resolution.target : undefined;
    if (hops + path.length > MAX_CALL_RESULT_HOPS || target === undefined) return refused(hops);
    const returns = definitions.declaredReturns?.(target.fqn);
    const [first] = returns ?? [];
    if (
      first === undefined ||
      (first.returnType === undefined && first.returnBuiltin === undefined) ||
      returns?.some(
        (entry) =>
          entry.returnType !== first.returnType || entry.returnBuiltin !== first.returnBuiltin,
      ) === true
    ) {
      return refused(hops);
    }
    const memberName = ref.nameParts[ref.nameParts.length - 1];
    if (memberName === undefined) return refused(hops);
    const agreed = returns?.every((entry) => sameArgs(entry.returnTypeArgs, first.returnTypeArgs));
    const args = agreed === true && path.length === 0 ? first.returnTypeArgs : undefined;
    if (first.returnBuiltin !== undefined) {
      if (path.length > 0) return refused(hops);
      const answer = this.prototypeAnswer(ref, first.returnBuiltin, definitions);
      return { resolution: this.withArgs(answer, args, first.filePath), hops };
    }
    if (first.returnType === undefined) return refused(hops);
    const answer = this.typedAnswer(first.filePath, ref, definitions, first.returnType, memberName);
    return { resolution: this.withArgs(answer, args, first.filePath), hops };
  }

  /**
   * REAL (controller decision 529): rule 5d where A, the inner site's answer, is `external` builtin
   * for member N on built-in K. K' is the key ES_PROTOTYPE_RETURNS (ES_STATIC_RETURNS for a static)
   * gives for (K, N), and the site is answered as rule 5c answers receiverBuiltin K'. An `open` N
   * (absent from the table), an answer with no recorded origin, a receiverPath, more than 5 hops and
   * a host-rooted inner site are receiver-unknown.
   */
  private builtinResult(
    filePath: WorkspacePath,
    ref: RefSite,
    innerSite: RefSite,
    inner: SiteAnswer,
    definitions: DefinitionLookup,
  ): Resolution {
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const origin = this.builtinOrigins.get(inner.resolution);
    const [head] = innerSite.nameParts;
    const innerName = innerSite.nameParts[innerSite.nameParts.length - 1];
    if (
      origin === undefined ||
      innerName === undefined ||
      (ref.receiverPath ?? []).length > 0 ||
      inner.hops + 1 > MAX_CALL_RESULT_HOPS ||
      (innerSite.nameParts.length >= 2 &&
        head !== undefined &&
        this.hostRoot(filePath, head, definitions))
    ) {
      return refused;
    }
    const table = origin.static ? ES_STATIC_RETURNS : ES_PROTOTYPE_RETURNS;
    const next = table.get(origin.key)?.get(innerName);
    if (next !== undefined) return this.prototypeAnswer(ref, next, definitions);
    // Decision 533: a member that returns one of K's type parameters answers from its argument.
    const element = ES_ELEMENT_RETURNS.get(origin.key)?.get(innerName);
    const arg = element === undefined ? undefined : origin.args?.[element.param];
    const memberName = ref.nameParts[ref.nameParts.length - 1];
    if (
      element === undefined ||
      arg === undefined ||
      memberName === undefined ||
      (element.nullable && ref.receiverCallNullSafe !== true)
    ) {
      return refused;
    }
    if (arg.builtin !== undefined) return this.prototypeAnswer(ref, arg.builtin, definitions);
    if (arg.type === undefined || origin.argsFile === undefined) return refused;
    return this.typedAnswer(origin.argsFile, ref, definitions, arg.type, memberName);
  }

  /**
   * Decision 533: a built-in answer keeps the type arguments the source writes for its key, read in
   * `file`. Callers pass them only for a receiver reached with no path, whose key is the one written.
   */
  private withArgs(
    answer: Resolution,
    args: readonly LookupTypeArgument[] | undefined,
    file: WorkspacePath,
  ): Resolution {
    const origin = this.builtinOrigins.get(answer);
    if (origin !== undefined && args !== undefined) {
      this.builtinOrigins.set(answer, { ...origin, args, argsFile: file });
    }
    return answer;
  }

  private resolveSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    if (ref.kind === 'call' || ref.kind === 'base') {
      return this.resolveReference(filePath, ref, definitions);
    }
    if (ref.kind !== 'import') return unresolved(ref, this.id, 'no-resolver');
    const binding = ref.importBinding;
    if (binding === undefined) return unresolved(ref, this.id, 'no-definition');
    return this.resolveBinding(filePath, ref, binding, definitions, 0);
  }

  /**
   * REAL: REFERENCE (class doc) for a `call` or `base` site. Rules 5e (a `call` carrying
   * `receiverObject`) and 5c (one carrying `receiverBuiltin`) answer before rule 1, in that order, and
   * their answers are final.
   */
  private resolveReference(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    if (!this.guardCallsHold(filePath, ref, definitions)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    if (ref.kind === 'call' && ref.receiverObject !== undefined) {
      return this.objectMember(ref, definitions, ref.receiverObject);
    }
    if (ref.kind === 'call' && ref.receiverBuiltin !== undefined) {
      const answer = this.prototypeAnswer(ref, ref.receiverBuiltin, definitions);
      return this.withArgs(answer, ref.receiverTypeArgs, filePath);
    }
    if (ref.thisMethod === undefined) {
      const typed = this.resolveTypedReceiver(filePath, ref, definitions);
      if (typed !== undefined) return typed;
    } else {
      const hidden = this.ownMethodHidden(ref, definitions);
      if (hidden !== undefined) return hidden;
    }
    if (ref.computedReceiver === true) return unresolved(ref, this.id, 'receiver-unknown');
    const parts = ref.nameParts;
    if (parts.length === 0) return unresolved(ref, this.id, 'no-definition');
    const head = parts[0];
    if (head === undefined) return unresolved(ref, this.id, 'no-definition');
    if (parts.length === 1 && head === 'super') return unresolved(ref, this.id, 'receiver-unknown');
    if (ref.boundLocally === true) {
      const local = ref.localFunction;
      if (
        ref.kind === 'call' &&
        parts.length === 1 &&
        local !== undefined &&
        definitions.hasSymbol(local)
      ) {
        return {
          refId: ref.id,
          status: 'resolved',
          target: { fqn: local, filePath },
          resolvedBy: this.id,
          confidence: 0.9,
        };
      }
      return unresolved(ref, this.id, parts.length === 1 ? 'no-definition' : 'receiver-unknown');
    }
    if (parts.length > 2) {
      if (ref.kind === 'call' && this.externalRoot(filePath, head, definitions)) {
        return this.externalRootAnswer(ref, definitions);
      }
      return this.namedAnswer({ ref, definitions }, filePath, parts.join('.'));
    }
    const { thisMethod } = ref;
    if (ref.kind === 'call' && parts.length === 2 && head === 'this' && thisMethod !== undefined) {
      if (!definitions.hasSymbol(thisMethod)) return unresolved(ref, this.id, 'receiver-unknown');
      return {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: thisMethod, filePath },
        resolvedBy: this.id,
        // Decision 420: an open answer is a declaration, as rule 5b's typed answers are.
        confidence: ref.thisMethodOpen === true ? 0.8 : 0.9,
      };
    }
    const member = parts[1];
    const answer =
      parts.length === 1
        ? this.resolveOneName(filePath, head, ref, definitions)
        : member === undefined
          ? unresolved(ref, this.id, 'receiver-unknown')
          : this.resolveTwoNames(filePath, head, member, ref, definitions);
    return this.typeDeclBase(ref, answer);
  }

  /**
   * Rule 5a on a site carrying `receiverType` C beside `thisMethod`: the answer when an instance
   * property of one of C's bases HIDES the method, else undefined. C's own code the extractor judged.
   */
  private ownMethodHidden(ref: RefSite, definitions: DefinitionLookup): Resolution | undefined {
    const { thisMethod, receiverType } = ref;
    const name = ref.nameParts[1];
    if (thisMethod === undefined || receiverType === undefined || name === undefined) {
      return undefined;
    }
    const typeFqn = thisMethod.slice(0, thisMethod.lastIndexOf('#') + 1);
    const hiding = this.instanceProperty(definitions, ref, typeFqn, name, new Set(), true);
    return hiding.length === 0
      ? undefined
      : this.propertyAnswer(ref, definitions, typeFqn, name, hiding);
  }

  /**
   * The instance property `name` that objects of the class `typeFqn` hold (class doc, rule 5a): the
   * class field of the nearest class on the `extends` chain that declares one; failing that, what the
   * code of its classes writes; `[]` for neither. A base that is not found, or an incomplete entry, adds
   * nothing. `skipOwn` starts at the class's bases.
   */
  private instanceProperty(
    definitions: DefinitionLookup,
    ref: RefSite,
    typeFqn: string,
    name: string,
    visited: ReadonlySet<string>,
    skipOwn = false,
  ): readonly LookupTypeMember[] {
    const own = skipOwn ? [] : (definitions.typeMembers?.(typeFqn, name) ?? []);
    const properties = own.filter((m) => !m.static && m.kind === 'property');
    const fields = properties.filter((m) => m.overwritten !== true);
    if (fields.length > 0) return withTwins(own, fields);
    if (visited.has(typeFqn)) return properties;
    const chain = new Set(visited).add(typeFqn);
    for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
      for (const base of entry.bases) {
        const found = this.findDeclared(entry.filePath, ref, definitions, base);
        if (found === undefined) continue;
        const got = this.instanceProperty(definitions, ref, found.fqn, name, chain);
        if (got.length === 0) continue;
        if (got[0]?.overwritten !== true) return got;
        // A constructor's statements run after its base's: a certain write replaces the settled ones.
        const isLast = isCertain(properties);
        return [...properties, ...got.filter((m) => !isLast || m.settled !== true)];
      }
    }
    return properties;
  }

  /**
   * REAL (BMO-263): the answer for N that the INSTANCE PROPERTY N (class doc, rule 5a) of an instance of
   * `typeFqn` decides: a class field, or the functions the code writes, with what the prototypes hold
   * when no write is certain.
   */
  private propertyAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    typeFqn: string,
    name: string,
    property: readonly LookupTypeMember[],
    below: readonly LookupTypeMember[] = [],
  ): Resolution {
    if (property[0]?.overwritten !== true) {
      return this.memberAnswer(ref, definitions, property, false);
    }
    const ofPrototype = this.inheritedMembers(
      definitions,
      ref,
      typeFqn,
      name,
      0,
      new Set(),
      heldByPrototype,
    );
    // A setter takes the write, and an unread base may hold any N.
    const isUnknown = isCertain(property)
      ? ofPrototype?.some((m) => m.kind === 'accessor') === true
      : ofPrototype === undefined;
    if (isUnknown) return unresolved(ref, this.id, 'receiver-unknown');
    const held = [...property, ...(isCertain(property) ? [] : (ofPrototype ?? [])), ...below];
    const members = held.filter(
      (m, i) => held.findIndex((x) => x.fqn === m.fqn && x.static === m.static) === i,
    );
    return (
      this.severalAnswer(ref, definitions, members) ??
      this.memberAnswer(ref, definitions, members, false)
    );
  }

  /**
   * Rule 5b's `this.N` and `super.N` forms on the enclosing class `typeFqn`: what the object ECMA-262
   * reads holds under N.
   */
  private classMemberAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    typeFqn: string,
    name: string,
    isStatic = ref.receiverStatic === true,
  ): Resolution {
    const isSuper = ref.nameParts[0] === 'super';
    const property =
      isSuper || isStatic ? [] : this.instanceProperty(definitions, ref, typeFqn, name, new Set());
    if (property.length > 0) {
      const isWritten = property[0]?.overwritten === true && isJavaScriptFile(ref.filePath);
      const below = isWritten
        ? this.below({ ref, definitions }, { fqn: typeFqn, file: ref.filePath })
        : [];
      const more = below.flatMap(({ fqn }) =>
        (definitions.typeMembers?.(fqn, name) ?? []).filter(
          (m) => !m.static && m.kind === 'property',
        ),
      );
      return this.propertyAnswer(ref, definitions, typeFqn, name, property, more);
    }
    const found =
      this.inheritedMembers(
        definitions,
        ref,
        typeFqn,
        name,
        0,
        new Set(),
        isStatic ? heldByClass : heldByPrototype,
        isSuper,
      ) ?? [];
    return (
      this.severalAnswer(ref, definitions, found) ??
      this.memberAnswer(ref, definitions, found, isStatic)
    );
  }

  /** REAL (BMO-263): rule 5e (class doc), for a site whose last name part is read from `owner`. */
  private objectMember(ref: RefSite, definitions: DefinitionLookup, owner: string): Resolution {
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const name = ref.nameParts.at(-1);
    if (name === undefined) return refused;
    if (owner.endsWith('#')) return this.classMemberAnswer(ref, definitions, owner, name);
    const entriesOf = (typeFqn: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(typeFqn, n) ?? [];
    if (ref.nameParts[0] === 'this') {
      const own = `./${ref.filePath.replace(/\.[cm]?[jt]sx?$/, '')}`;
      const spelled = [
        name,
        own,
        ...(own.endsWith('/index') ? [own.slice(0, -'/index'.length)] : []),
      ];
      if (spelled.some((n) => entriesOf('*', n).length > 0)) return refused;
    }
    return this.objectAnswer({ ref, definitions }, owner, [name], ref.receiverStatic === true);
  }

  /**
   * What a call of `names`, read one after the other from the object `owner` (its prototype unless
   * `isStatic`), runs.
   */
  private objectAnswer(
    walk: Walk,
    owner: string,
    [name = '', ...rest]: readonly string[],
    isStatic = true,
  ): Resolution {
    const { ref, definitions } = walk;
    const entriesOf = (typeFqn: string, n = name): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(typeFqn, n) ?? [];
    // A COPY HELPER copied an object no file tells onto it.
    const isLost = entriesOf(owner, '*').some((entry) => this.isCopied(walk, entry));
    if ((walk.isReached === true && isOpen(definitions, name, rest.length > 0)) || isLost) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    const held = entriesOf(owner).filter(
      (m) => m.static === isStatic && (rest.length > 0 || !isObject(m)),
    );
    if (rest.length > 0) {
      const values = held.map((entry) => ({ entry, owner }));
      return this.fieldAnswer(walk, name, { values, owners: new Map([[owner, true]]) }, rest);
    }
    return this.eachOf(
      ref,
      held.map((entry) => this.valueAnswer({ ...walk, self: undefined }, entry, rest)),
    );
  }

  /** What a call of `rest`, read from the value `entry` holds, runs; of the value itself when empty. */
  private valueAnswer(from: Walk, entry: LookupTypeMember, rest: readonly string[]): Resolution {
    const { ref, definitions, hops = 0 } = from;
    const walk = { ...from, hops: hops + 1, isThis: entry.open === true };
    const { fqn, filePath, type, path = [], named } = entry;
    const steps = [...path, ...rest];
    const last = steps.at(-1);
    if (hops <= MAX_CALL_RESULT_HOPS && (entry.by === undefined || this.isCopied(walk, entry))) {
      if (fqn !== undefined && last === undefined) {
        return this.memberAnswer(ref, definitions, [entry], entry.static);
      }
      if (type !== undefined && named === true) {
        return this.namedAnswer(walk, filePath, [type, ...steps].join('.'));
      }
      // An object, and an instance of a class, is no function.
      if (type !== undefined && last !== undefined) {
        const before = steps.slice(0, -1);
        return this.typedAnswer(filePath, ref, definitions, type, last, before, walk);
      }
    }
    return unresolved(ref, this.id, 'receiver-unknown');
  }

  /** What a call of `names`, read from what `cls`'s constructor is given at place `index`, runs. */
  private givenAnswer(
    from: Walk,
    cls: ClassRef,
    index: number,
    names: readonly string[],
  ): Resolution {
    const { ref, definitions, self, met = new Set() } = from;
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const key = [self?.fqn, cls.fqn, index, ...names].join('\n');
    if (met.has(key)) {
      REPEATED.add(refused);
      return refused;
    }
    met.add(key);
    const [name] = names;
    if (name !== undefined && isOpen(definitions, name, names.length > 1)) return refused;
    this.asks ??= this.constructorAsks(ref, definitions);
    const given = givenTo(this.asks, cls, index, self, self?.field);
    if (given === undefined) return refused;
    if (given.length === 0) REPEATED.add(refused);
    return given.length === 0
      ? refused
      : this.eachOf(
          ref,
          given.map(({ entry: { by: _, ...entry }, isPassed }) =>
            this.valueAnswer(
              { ...from, isReached: true, met, self: isPassed ? self : undefined },
              entry,
              names,
            ),
          ),
        );
  }

  /**
   * `ref` is any call site: what a name means does not depend on it. The answers are kept for the file being
   * resolved alone, whose reads a watch records.
   */
  private constructorAsks(ref: RefSite, definitions: DefinitionLookup): ConstructorAsks {
    const { tsProject } = this;
    return {
      given: new Map(),
      below: new Map(),
      entries: (owner, name) => definitions.typeMembers?.(owner, name) ?? [],
      basesOf: (fqn) =>
        (definitions.typeBases?.(fqn) ?? []).flatMap(({ bases, filePath, complete }) => [
          ...bases.map((b) => this.findDeclared(filePath, ref, definitions, b)?.fqn ?? '*'),
          ...(complete ? [] : ['*']),
        ]),
      exportsOf: (file) => definitions.moduleExports?.(file),
      moduleAt: kept((file, specifier) => {
        // A query makes a module of its own, of the same file.
        const found = findModule(file, specifier.replace(/\?.*$/, ''), definitions, tsProject);
        if (found.kind === 'found') return found.file;
        for (const entry of tsProject?.packageJsons.values() ?? []) {
          if (entry.kind !== 'package' || entry.name === undefined) continue;
          // What a package of the workspace gives is its entries (`isEntry`), or with no `exports` any file.
          if (specifier === entry.name) return undefined;
          if (specifier.startsWith(`${entry.name}/`))
            return truthy(entry.exports) ? undefined : 'unknown';
        }
        return found.kind === 'bare' || found.kind === 'not-found' ? 'unknown' : undefined;
      }),
      named: kept((file, name) => {
        const [head = '', member] = name.split('.');
        if (head === '' && member !== undefined) {
          return this.resolveName(file, member, ref, definitions, 0);
        }
        return member === undefined
          ? this.resolveOneName(file, head, ref, definitions)
          : this.resolveTwoNames(file, head, member, ref, definitions);
      }),
      exported: kept((file, name) => this.resolveName(file, name, ref, definitions, 0)),
      importedFrom: (file, local) =>
        this.plainLocals(file, local, definitions).map(({ module }) => module),
      isEntry: (file) => isPackageEntry(file, tsProject, definitions),
    };
  }

  /** Whether the function `entry` is written by is a COPY HELPER. */
  private isCopied(walk: Walk, { by, filePath }: LookupTypeMember): boolean {
    const copier =
      by === undefined ? undefined : this.namedAnswer({ ...walk, met: new Set() }, filePath, by);
    const marks = walk.definitions.typeMembers?.(copier?.target?.fqn ?? '', '=') ?? [];
    return copier?.status === 'resolved' && marks.length > 0;
  }

  /** What a call of `text`, names written in `filePath`, runs. */
  private namedAnswer(walk: Walk, filePath: WorkspacePath, text: string): Resolution {
    const { ref, definitions } = walk;
    const [head = '', name, ...more] = text.split('.');
    if (name === undefined) {
      return this.readAnswer(ref, this.resolveOneName(filePath, head, ref, definitions));
    }
    const [owner, member] = more.length === 1 ? [`${head}.${name}`, more[0] ?? ''] : [head, name];
    const held =
      more.length < 2 ? this.importedStatic(filePath, owner, member, ref, definitions) : undefined;
    if (held !== undefined) return held;
    return more.length === 0
      ? this.resolveTwoNames(filePath, head, name, ref, definitions)
      : (this.namedObject(walk, filePath, text) ?? unresolved(ref, this.id, 'receiver-unknown'));
  }

  /** The same when `o` or `NS.o`, which `text` begins with, is an OBJECT that tells the next name. */
  private namedObject(walk: Walk, filePath: WorkspacePath, text: string): Resolution | undefined {
    const { ref, definitions } = walk;
    const parts = text.split('.');
    for (let count = 1; count < Math.min(parts.length, 3); count++) {
      const name = parts.slice(0, count).join('.');
      const owner = this.findDeclared(filePath, ref, definitions, name, '.')?.fqn ?? '';
      const held = definitions.typeMembers?.(owner, parts[count] ?? '') ?? [];
      if (held.some((m) => m.static)) return this.objectAnswer(walk, owner, parts.slice(count));
    }
    return undefined;
  }

  /** REAL (BMO-263): `ambiguous` with each function when `members` are functions of two fqns or more. */
  private severalAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    members: readonly LookupTypeMember[],
  ): Resolution | undefined {
    const targets = new Map<string, ResolutionTarget>();
    for (const { fqn, kind, filePath, static: isStatic, overwritten } of members) {
      const isSame = isStatic === members[0]?.static;
      const isKnown = fqn !== undefined && definitions.hasSymbol(fqn);
      const isFunction = kind === 'method' || overwritten === true;
      if (!isKnown || !isFunction || !isSame) return undefined;
      if (!targets.has(fqn)) targets.set(fqn, { fqn, filePath });
    }
    const [target, ...others] = targets.values();
    return target === undefined || others.length === 0
      ? undefined
      : ambiguous(ref, this.id, target, others);
  }

  /** The answer when the lookup gave `members`: the one method or property they all declare. */
  private memberAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    members: readonly LookupTypeMember[],
    isStatic: boolean,
  ): Resolution {
    const [first] = members;
    const agreed =
      first?.fqn !== undefined &&
      first.kind !== 'accessor' &&
      members.every((m) => m.kind === first.kind && m.static === isStatic && m.fqn === first.fqn) &&
      definitions.hasSymbol(first.fqn);
    if (!agreed || first?.fqn === undefined) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn: first.fqn, filePath: first.filePath },
      resolvedBy: this.id,
      confidence: 0.8,
    };
  }

  /**
   * REAL (BMO-229 R1a, R1-lib, BMO-270): REFERENCE rule 5b (class doc), the `receiverMemberTested`
   * refusal when D is found, and the built-in fallback when D is not found. Its answer for a site 5b applies
   * to, else `undefined` so the later rules answer. A site carrying `receiverType` always gets an
   * answer here.
   */
  private resolveTypedReceiver(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution | undefined {
    const { receiverType, receiverTypes, nameParts } = ref;
    const types = receiverTypes ?? (receiverType === undefined ? [] : [receiverType]);
    if (ref.kind !== 'call' || types.length === 0) return undefined;
    const shaped =
      ref.receiverPath !== undefined
        ? nameParts.length >= 1
        : ref.computedReceiver === true
          ? nameParts.length === 1
          : nameParts.length >= 2;
    if (!shaped) return undefined;
    const memberName = nameParts[nameParts.length - 1];
    if (memberName === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    // Decision 533: a built-in reached with no path keeps the type arguments the site carries.
    const args = ref.receiverPath === undefined ? ref.receiverTypeArgs : undefined;
    return this.eachOf(
      ref,
      types.map((type) =>
        this.withArgs(
          this.typedAnswer(filePath, ref, definitions, type, memberName, ref.receiverPath, {
            ref,
            definitions,
            isThis: ref.receiverOpen === true,
          }),
          args,
          filePath,
        ),
      ),
    );
  }

  /** What a call answers when its receiver is one of several classes: what it answers for each. */
  private eachOf(ref: RefSite, all: readonly Resolution[]): Resolution {
    const answers = all.filter((answer) => !REPEATED.has(answer));
    if (answers.length === 0 && all[0] !== undefined) return all[0];
    const [first, ...rest] = answers;
    if (first === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const isBuiltin = answers.every((a) => a.status === 'external' && a.reason === first.reason);
    if (rest.length === 0 || isBuiltin) return first;
    const targets = new Map<string, ResolutionTarget>();
    for (const { target, candidates = [] } of answers) {
      if (target === undefined) return unresolved(ref, this.id, 'receiver-unknown');
      for (const one of [target, ...candidates]) {
        if (!targets.has(one.fqn)) targets.set(one.fqn, one);
      }
    }
    const [target, ...others] = targets.values();
    return target === undefined || others.length === 0
      ? first
      : ambiguous(ref, this.id, target, others);
  }

  /**
   * REAL (BMO-229 R1a, R1-lib, R1c, R1d): rule 5b's find-D (`findDeclared`), the `receiverPath` walk
   * and the member answer for type name `receiverType` written in `filePath` (the site's file for 5b,
   * the callee's file G for 5d). Each member step reads the next type name in that entry's file.
   */
  private typedAnswer(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    receiverType: string,
    memberName: string,
    path: readonly string[] = ref.receiverPath ?? [],
    walk: Walk = { ref, definitions },
  ): Resolution {
    if (path.length > MAX_CALL_RESULT_HOPS) return unresolved(ref, this.id, 'receiver-unknown');
    if (receiverType.endsWith('.')) {
      return this.objectAnswer(walk, receiverType, [...path, memberName]);
    }
    if (receiverType.endsWith('=')) {
      return this.instanceAnswer(walk, receiverType, [...path, memberName]);
    }
    let file = filePath;
    let name = receiverType;
    const [param, ...names] = [...path, memberName];
    if (param !== undefined && param.startsWith('(')) {
      const cls = { fqn: receiverType, file: filePath };
      return this.givenAnswer(walk, cls, Number(param.slice(1, -1)), names);
    }
    for (let i = 0; i < path.length; i++) {
      const step = path[i];
      if (step === undefined || step === '[]') return unresolved(ref, this.id, 'receiver-unknown');
      const nullSafe = step.endsWith('?');
      const field = nullSafe ? step.slice(0, -1) : step;
      const found = this.findDeclared(file, ref, definitions, name);
      const members =
        found === undefined
          ? []
          : (this.inheritedMembers(definitions, ref, found.fqn, field, 0, new Set()) ?? []);
      const self = found && { fqn: found.fqn, file: found.filePath ?? file };
      const below =
        self !== undefined && i === 0 && walk.isThis === true && !field.startsWith('#')
          ? this.below(walk, self)
          : [];
      const held = self && this.heldByField(definitions, ref, self, field, members, below);
      if (self !== undefined && held !== undefined) {
        const rest = [...path.slice(i + 1), memberName];
        return this.fieldAnswer({ ...walk, isReached: true }, field, held, rest);
      }
      const [entry, extra] = members;
      if (
        entry === undefined ||
        extra !== undefined ||
        entry.kind !== 'property' ||
        entry.static ||
        (entry.nullable === true && !nullSafe)
      ) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
      const element = path[i + 1] === '[]';
      const builtin = element ? entry.elementBuiltin : entry.typeBuiltin;
      const next = element ? entry.elementType : entry.type;
      if (element) i++;
      if (builtin !== undefined) {
        return i === path.length - 1
          ? this.prototypeAnswer(ref, builtin, definitions)
          : unresolved(ref, this.id, 'receiver-unknown');
      }
      if (next === undefined) return unresolved(ref, this.id, 'receiver-unknown');
      file = entry.filePath;
      name = next;
    }
    const declared = this.findDeclared(file, ref, definitions, name);
    if (declared === undefined) {
      if (
        definitions.symbolNamed(file, name) === undefined &&
        !importBindsName(definitions, file, name) &&
        ES_PROTOTYPE_MEMBERS.has(name)
      ) {
        return this.prototypeAnswer(ref, name, definitions);
      }
      const maker = isJavaScriptFile(file)
        ? this.findDeclared(file, ref, definitions, name, '().')
        : undefined;
      return maker === undefined
        ? unresolved(ref, this.id, 'receiver-unknown')
        : this.objectAnswer({ ref, definitions }, maker.fqn, [memberName], false);
    }
    const { fqn: typeFqn, filePath: declFile } = declared;
    if (ref.receiverMemberTested === true && this.mayBeNarrowed(ref, definitions, typeFqn)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }

    const [head] = ref.nameParts;
    if (path.length === 0 && ref.nameParts.length === 2 && (head === 'this' || head === 'super')) {
      return this.classMemberAnswer(ref, definitions, typeFqn, memberName);
    }
    const entries =
      this.inheritedMembers(definitions, ref, typeFqn, memberName, 0, new Set()) ?? [];
    // A static entry is not on the instance; one that shares an instance entry's fqn still refuses below.
    const members = withTwins(
      entries,
      entries.filter((m) => !m.static),
    );
    // A name the class's code writes is the instance's own, so no method of the chain is what it reads.
    const isField = members[0]?.kind === 'property';
    const property = isField
      ? []
      : this.instanceProperty(definitions, ref, typeFqn, memberName, new Set());
    if (property[0]?.overwritten === true) {
      return this.propertyAnswer(ref, definitions, typeFqn, memberName, property);
    }
    if (members.length === 0) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    // R1f: an inherited answer targets the declaring base's file (its member entry's); D's own
    // member keeps D's file, as before R1f.
    const own = declaredOf(definitions.typeMembers?.(typeFqn, memberName) ?? []).length > 0;
    const targetFile = own ? declFile : members[0]?.filePath;
    const firstFqn = members[0]?.fqn;
    if (firstFqn === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const memberKind = isField ? 'property' : 'method';
    const several =
      members[0]?.static === true ? undefined : this.severalAnswer(ref, definitions, members);
    if (several !== undefined) return several;
    for (const member of members) {
      if (member.kind !== memberKind || member.static || member.fqn !== firstFqn) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
    }
    if (!definitions.hasSymbol(firstFqn)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'resolved',
      target:
        targetFile === undefined ? { fqn: firstFqn } : { fqn: firstFqn, filePath: targetFile },
      resolvedBy: this.id,
      confidence: 0.8,
    };
  }

  /** The classes of the workspace that extend `cls`. */
  private below({ ref, definitions }: Walk, cls: ClassRef): readonly Subclass[] {
    this.asks ??= this.constructorAsks(ref, definitions);
    return classesBelow(this.asks, cls);
  }

  /** What a call of `names`, read from what the field `field` holds, runs. */
  private fieldAnswer(
    walk: Walk,
    field: string,
    { values, owners }: FieldValues,
    names: readonly string[],
  ): Resolution {
    const { ref, definitions } = walk;
    const [name = '', ...rest] = names;
    const entriesOf = (owner: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, `${field}${n}`) ?? [];
    // What the code writes under `name` on the object in the field.
    const own = [...owners].flatMap(([owner, isSure]) =>
      [...entriesOf(owner, `.${name}`), ...entriesOf(owner, '.*')].map((m) => ({
        owner,
        entry: isSure ? m : untold(m),
      })),
    );
    const isHidden = ({ owner, entry }: FieldValues['values'][number]): boolean =>
      own.length > 0 &&
      (this.lacks(walk, entry, names) ||
        (entry.settled === true &&
          own.some((one) => one.owner === owner && one.entry.certain === true)));
    const answer = this.eachOf(ref, [
      ...values
        .filter((value) => !isHidden(value))
        .map(({ entry, self }) => this.valueAnswer({ ...walk, self }, entry, names)),
      ...own.map(({ entry }) => this.valueAnswer({ ...walk, self: undefined }, entry, rest)),
    ]);
    const isGiven =
      [...owners.keys()].some((owner) => entriesOf(owner, '()').length > 0) &&
      isOpen(definitions, name, rest.length > 0);
    const isWritten = walk.isReached === true && entriesOf('*=', `.${name}`).length > 0;
    return this.unlessReplaced(ref, answer, isGiven || isWritten);
  }

  /** `answer`; none when it links, and code no rule follows `mayBe` writing the name on the object. */
  private unlessReplaced(ref: RefSite, answer: Resolution, mayBe: boolean): Resolution {
    return mayBe && answer.target !== undefined
      ? unresolved(ref, this.id, 'receiver-unknown')
      : answer;
  }

  /** What a call of `names`, read from the object of one `new` that the file writes names on, runs. */
  private instanceAnswer(walk: Walk, owner: string, names: readonly string[]): Resolution {
    const { ref, definitions } = walk;
    const [name = '', ...rest] = names;
    const entriesOf = (n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, n) ?? [];
    const made = entriesOf('')[0];
    if (made === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const own = [...entriesOf(name), ...entriesOf('*')];
    const isReplaced = isCertain(own) || (own.length > 0 && this.lacks(walk, made, names));
    const answer = this.eachOf(ref, [
      ...(isReplaced ? [] : [this.valueAnswer(walk, made, names)]),
      ...own.map((entry) => this.valueAnswer({ ...walk, self: undefined }, entry, rest)),
    ]);
    const isGiven = made.settled !== true && isOpen(definitions, name, rest.length > 0);
    return this.unlessReplaced(ref, answer, isGiven);
  }

  /** Whether `entry` is an instance of a class that has no member of the one name in `names`. */
  private lacks(
    { ref, definitions }: Walk,
    entry: LookupTypeMember,
    names: readonly string[],
  ): boolean {
    const [name = '', extra] = names;
    const { type, path, filePath } = entry;
    if (type === undefined || path !== undefined || extra !== undefined || /[.=]$/.test(type)) {
      return false;
    }
    const fqn = this.findDeclared(filePath, ref, definitions, type)?.fqn;
    return (
      fqn !== undefined &&
      this.inheritedMembers(definitions, ref, fqn, name, 0, new Set())?.length === 0 &&
      this.instanceProperty(definitions, ref, fqn, name, new Set()).length === 0
    );
  }

  /**
   * REAL (BMO-270, controller decision 524): rule 5b's MAY NARROW (class doc): whether a member that
   * tests the receiver, of the type `typeFqn`, declares `this is S` or is not found.
   */
  private mayBeNarrowed(ref: RefSite, definitions: DefinitionLookup, typeFqn: string): boolean {
    const names = ref.receiverTestedBy ?? [];
    const isGuard = (name: string): boolean => {
      const found = this.inheritedMembers(definitions, ref, typeFqn, name, 0, new Set()) ?? [];
      return found.length === 0 || found.some((member) => member.thisGuard === true);
    };
    return names.length === 0 || names.some(isGuard);
  }

  /**
   * REAL (BMO-268): the FIELD VALUES (class doc, rule 5b) that the field `name` of an object of the class
   * `found` holds; one with no `type` says the source does not tell. Undefined when no JavaScript class
   * has a say: `declared`, the nearest declarations of the name, are then read by their own type.
   */
  private heldByField(
    definitions: DefinitionLookup,
    ref: RefSite,
    found: ClassRef,
    name: string,
    declared: readonly LookupTypeMember[],
    below: readonly Subclass[] = [],
  ): FieldValues | undefined {
    const isTypeScript = !isJavaScriptFile(found.file);
    if (isTypeScript && declared.some((m) => !isJavaScriptFile(m.filePath))) return undefined;
    const isPrivate = name.startsWith('#');
    const entriesOf = (owner: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, n) ?? [];
    const values: { entry: LookupTypeMember; owner: string; self: ClassRef }[] = [];
    const owners = new Map<string, boolean>();
    let isField = false;
    let isTyped = false;
    let isOther = false;
    const visit = (typeFqn: string, isReplaced: boolean, visited: ReadonlySet<string>): void => {
      if (visited.has(typeFqn)) return;
      const own = entriesOf(typeFqn, name).filter((m) => !m.static);
      const fields = own.filter((m) => m.kind === 'property' && m.overwritten !== true);
      isField ||= fields.length > 0;
      isTyped ||= fields.some((m) => !isJavaScriptFile(m.filePath));
      isOther ||= own.some((m) => m.kind !== 'property');
      const given = [
        ...entriesOf(`${typeFqn}=`, name),
        ...(isPrivate ? [] : entriesOf(`${typeFqn}=`, '*')),
      ];
      // A base's constructor is done before the class's own field definitions and statements run.
      const owner = `${typeFqn}=`;
      owners.set(owner, true);
      for (const entry of given) {
        if (!isReplaced || entry.settled !== true) values.push({ entry, owner, self: found });
      }
      const isLast = isReplaced || isCertain(given);
      const chain = new Set(visited).add(typeFqn);
      for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
        for (const base of entry.bases) {
          const next = this.findDeclared(entry.filePath, ref, definitions, base);
          if (next !== undefined) visit(next.fqn, isLast, chain);
        }
      }
    };
    visit(found.fqn, false, new Set());
    for (const sub of below) {
      const { fqn, file, isSure } = sub;
      const own = entriesOf(fqn, name).filter((m) => !m.static);
      const given = [
        ...entriesOf(`${fqn}=`, name),
        ...(isPrivate ? [] : entriesOf(`${fqn}=`, '*')),
        ...(isJavaScriptFile(file) ? [] : own),
      ];
      const owner = `${fqn}=`;
      owners.set(owner, isSure);
      values.push(...given.map((m) => ({ entry: isSure ? m : untold(m), owner, self: sub })));
      // A getter there hides what this class writes, unless a field definition makes the property.
      isOther ||= own.some((m) => m.kind === 'accessor');
    }
    if (isTyped && values.length === 0) return undefined;
    const isWritten = !isPrivate && isOpen(definitions, name, true);
    // An accessor takes the write, unless a field definition made the property (ECMA-262 10.1.9.2).
    const isUntold = isTyped || isWritten || (isOther && !isField);
    const held = values
      .filter(({ entry }) => entry.nullable !== true || entry.overwritten !== true)
      .map(({ entry, owner, self }) => ({
        entry: isUntold ? untold(entry) : entry,
        owner,
        self: { ...self, field: entry.settled === true ? name : undefined },
      }));
    return { values: held, owners };
  }

  /**
   * REAL (BMO-229 R1f, controller decision 419): the member entries named `name` that the type
   * `typeFqn` declares itself or, when it declares none, that its nearest `extends` bases declare:
   * tsc's getSymbolAtLocation answer, since the nearest declaration shadows every farther one (so an
   * own accessor, static or override stops the walk, and the caller's member rule judges it).
   * Each base name is read in the file of the `typeBases` entry that lists it (decision 394), with
   * rule 5b's `findDeclared`, so imports, barrels and two-meaning names answer as they do for D.
   * Merged declarations union their bases. `undefined` refuses, and a refusal anywhere in the walk
   * refuses the whole lookup (a wrong edge is worse than none): an incomplete entry (its unread base
   * may declare `name`), a base not found (external, built-in, two meanings: its members are
   * unknown, even when another base answers), a cycle (`visited` holds the types on the current
   * chain only, so a diamond is not one), more than MAX_CALL_RESULT_HOPS base hops in this lookup
   * (a per-lookup budget, not shared with path steps or call-result hops), and bases answering more
   * than one distinct member fqn (a diamond with one fqn resolves). `[]` when nothing declares it.
   * `heldBy` picks, of the entries a type has under `name`, those the lookup reads there (BMO-174);
   * `skipOwn` (a `super.N()` site) starts at the type's bases.
   */
  private inheritedMembers(
    definitions: DefinitionLookup,
    ref: RefSite,
    typeFqn: string,
    name: string,
    depth: number,
    visited: ReadonlySet<string>,
    heldBy: HeldBy = declaredOf,
    skipOwn = false,
  ): readonly LookupTypeMember[] | undefined {
    const own = skipOwn ? [] : heldBy(definitions.typeMembers?.(typeFqn, name) ?? []);
    // A static name that only the class's code writes may still be its base's when the call runs.
    if (own.some((m) => m.overwritten !== true)) return own;
    const entries = definitions.typeBases?.(typeFqn) ?? [];
    if (entries.length === 0) return own;
    if (visited.has(typeFqn) || depth >= MAX_CALL_RESULT_HOPS) return undefined;
    const chain = new Set(visited).add(typeFqn);
    let answer: readonly LookupTypeMember[] = [];
    for (const entry of entries) {
      if (!entry.complete) return undefined;
      for (const base of entry.bases) {
        const found = this.findDeclared(entry.filePath, ref, definitions, base);
        if (found === undefined) return undefined;
        const got = this.inheritedMembers(
          definitions,
          ref,
          found.fqn,
          name,
          depth + 1,
          chain,
          heldBy,
        );
        if (got === undefined) return undefined;
        if (got.length === 0) continue;
        if (answer.length > 0 && !sameFqns(answer, got)) return undefined;
        answer = got;
      }
    }
    return [...own, ...answer];
  }

  /**
   * REAL (BMO-229 R1a, R1d): rule 5b's find-D for type name `name` written in `filePath`: the file's
   * one TYPE_DECL definer, or its one plain import binding resolved to one; else `undefined`.
   */
  private findDeclared(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    name: string,
    suffix: '#' | '().' | '.' = '#',
  ): { readonly fqn: string; readonly filePath?: WorkspacePath } | undefined {
    if (name.endsWith('#')) return suffix === '#' ? { fqn: name, filePath } : undefined;
    const [namespace = '', member] = name.split('.');
    if (member !== undefined) {
      const { target } = this.resolveTwoNames(filePath, namespace, member, ref, definitions);
      return target?.fqn.endsWith(suffix) === true ? target : undefined;
    }
    const defined = definitions.symbolNamed(filePath, name);
    const plain = this.plainLocals(filePath, name, definitions);
    if (defined !== undefined) {
      const named = definitions.symbolsNamed?.(filePath, name);
      const sole = named !== undefined && named.length === 1 && named[0] === defined;
      return defined.endsWith(suffix) && sole && plain.length === 0
        ? { fqn: defined, filePath }
        : undefined;
    }
    const [only, extra] = plain;
    if (only === undefined || extra !== undefined) return undefined;
    const imported = this.resolveBinding(filePath, ref, only, definitions, 0);
    if (
      imported.status === 'resolved' &&
      imported.target !== undefined &&
      imported.target.fqn.endsWith(suffix)
    ) {
      return {
        fqn: imported.target.fqn,
        ...(imported.target.filePath !== undefined ? { filePath: imported.target.filePath } : {}),
      };
    }
    return undefined;
  }

  /** REFERENCE rule 6: one name part, the file's own definer or its one plain binding. */
  private resolveOneName(
    filePath: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    const defined = definitions.symbolNamed(filePath, name);
    const plain = this.plainLocals(filePath, name, definitions);
    if (defined !== undefined) {
      const named = definitions.symbolsNamed?.(filePath, name);
      const sole = named !== undefined && named.length === 1 && named[0] === defined;
      if (plain.length === 0 && sole) {
        return {
          refId: ref.id,
          status: 'resolved',
          target: { fqn: defined, filePath },
          resolvedBy: this.id,
          confidence: 0.9,
        };
      }
      return unresolved(ref, this.id, 'no-definition');
    }
    const [only, extra] = plain;
    if (only !== undefined && extra === undefined) {
      return this.readAnswer(ref, this.resolveBinding(filePath, ref, only, definitions, 0));
    }
    const isGlobal =
      ES_GLOBAL_CONSTRUCTORS.has(name) || (ref.kind === 'call' && ES_GLOBAL_FUNCTIONS.has(name));
    if (only === undefined && isGlobal) return this.builtinAnswer(ref, definitions);
    return unresolved(ref, this.id, 'no-definition');
  }

  /** REFERENCE rule 7: `NS.N` through one whole-module binding of NS. */
  private resolveTwoNames(
    filePath: WorkspacePath,
    namespace: string,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    const plain = this.plainLocals(filePath, namespace, definitions);
    const [only, extra] = plain;
    const defined = definitions.symbolNamed(filePath, namespace) !== undefined;
    if (!defined && only === undefined) {
      const isGlobalMember =
        ref.kind === 'call'
          ? ES_STATIC_MEMBERS.get(namespace)?.has(name) === true
          : namespace === 'Intl' && INTL_CONSTRUCTORS.has(name);
      if (isGlobalMember && ref.kind === 'call') {
        return this.originOf(this.builtinAnswer(ref, definitions), namespace, true);
      }
      if (isGlobalMember) return this.builtinAnswer(ref, definitions);
    }
    if (
      ref.kind === 'call' &&
      (only === undefined || only.imported !== undefined) &&
      this.externalRoot(filePath, namespace, definitions)
    ) {
      return this.externalRootAnswer(ref, definitions);
    }
    const unknown = unresolved(ref, this.id, 'receiver-unknown');
    if (defined || only === undefined || extra !== undefined) return unknown;
    if (only.imported !== undefined && only.imported !== 'default') {
      return this.importedStatic(filePath, namespace, name, ref, definitions) ?? unknown;
    }
    const found = findModule(filePath, only.module, definitions, this.tsProject);
    if (only.imported === 'default') {
      // A default import is the whole module only when that is a CommonJS one.
      const table = found.kind === 'found' ? definitions.moduleExports?.(found.file) : undefined;
      if (table?.commonJs !== true || !isDefaultWhole(table.entries)) {
        return this.importedStatic(filePath, namespace, name, ref, definitions) ?? unknown;
      }
    }
    if (found.kind === 'external') return this.externalAnswer(ref, found.builtin);
    if (found.kind !== 'found') return unresolved(ref, this.id, 'no-definition');
    return this.readAnswer(ref, this.resolveName(found.file, name, ref, definitions, 0));
  }

  /**
   * REAL (BMO-269, controller decision 522): what `owner.name()` calls when the import `owner` (`C`, or
   * `NS.C`) is a class: its static member, as rule 5e answers it in the class's own file. Undefined when
   * it is none, or when that file gives the class's name another value.
   */
  private importedStatic(
    filePath: WorkspacePath,
    owner: string,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution | undefined {
    const found = this.findDeclared(filePath, ref, definitions, owner);
    if (found === undefined) {
      return this.namedObject({ ref, definitions }, filePath, `${owner}.${name}`);
    }
    const isRebound = (definitions.typeMembers?.(found.fqn, '*') ?? []).length > 0;
    return isRebound ? undefined : this.classMemberAnswer(ref, definitions, found.fqn, name, true);
  }

  /** A's reading in REFERENCE rule 6: resolved at 0.8, external as it is, else no-definition. */
  private readAnswer(ref: RefSite, answer: Resolution): Resolution {
    if (answer.status === 'external' || answer.status === 'ambiguous') return answer;
    if (answer.status === 'resolved') {
      return {
        refId: ref.id,
        status: 'resolved',
        ...(answer.target === undefined ? {} : { target: answer.target }),
        resolvedBy: this.id,
        confidence: 0.8,
      };
    }
    return unresolved(ref, this.id, 'no-definition');
  }

  /** REFERENCE rule 8: a base with a target or a candidate that does not end `#` is receiver-unknown. */
  private typeDeclBase(ref: RefSite, answer: Resolution): Resolution {
    const targets = answer.candidates ?? (answer.target === undefined ? [] : [answer.target]);
    return ref.kind === 'base' && targets.some(({ fqn }) => !fqn.endsWith('#'))
      ? unresolved(ref, this.id, 'receiver-unknown')
      : answer;
  }

  private plainLocals(
    filePath: WorkspacePath,
    name: string,
    definitions: DefinitionLookup,
  ): readonly ImportBindingRef[] {
    return definitions
      .importBindings(filePath)
      .filter((binding) => isPlainBinding(binding) && binding.local === name);
  }

  /**
   * Rules 5b (ii) and 5c: N is the site's last name part. `external` builtin when N is in `key`'s
   * set, else unresolved `receiver-unknown`. Always an answer, so a later rule never runs.
   */
  private prototypeAnswer(ref: RefSite, key: string, definitions: DefinitionLookup): Resolution {
    const name = ref.nameParts[ref.nameParts.length - 1];
    if (name !== undefined && ES_PROTOTYPE_MEMBERS.get(key)?.has(name) === true) {
      return this.originOf(this.builtinAnswer(ref, definitions), key, false);
    }
    return unresolved(ref, this.id, 'receiver-unknown');
  }

  /** Decision 529: remember which table entry an `external` builtin answer came from. */
  private originOf(answer: Resolution, key: string, isStatic: boolean): Resolution {
    if (answer.status === 'external') this.builtinOrigins.set(answer, { key, static: isStatic });
    return answer;
  }

  /**
   * REAL (BMO-229 R1g, controller decision 418): `name` is an EXTERNAL ROOT in `filePath`. No definer
   * of it, and either its one PLAIN binding (any form) finds an EXTERNAL module, whose declarations
   * cannot name workspace types, or nothing in the file binds it and it is a host global root.
   */
  private externalRoot(
    filePath: WorkspacePath,
    name: string,
    definitions: DefinitionLookup,
  ): boolean {
    if (definitions.symbolNamed(filePath, name) !== undefined) return false;
    const [only, extra] = this.plainLocals(filePath, name, definitions);
    if (only === undefined) return this.hostRoot(filePath, name, definitions);
    if (extra !== undefined) return false;
    return findModule(filePath, only.module, definitions, this.tsProject).kind === 'external';
  }

  /** R1g: `name` is in HOST_GLOBAL_ROOTS and nothing in `filePath` binds or defines it. */
  private hostRoot(filePath: WorkspacePath, name: string, definitions: DefinitionLookup): boolean {
    return (
      HOST_GLOBAL_ROOTS.has(name) &&
      !importBindsName(definitions, filePath, name) &&
      definitions.symbolNamed(filePath, name) === undefined
    );
  }

  /**
   * REAL (controller decision 531): whether every `K#M` of the site's `receiverGuardCalls` is a call
   * that cannot narrow: M in ES_PROTOTYPE_MEMBERS for K, no binding of K in the file, and no
   * augmentation block that names or may merge M.
   */
  private guardCallsHold(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): boolean {
    return (ref.receiverGuardCalls ?? []).every((entry) => {
      const [key = '', member = ''] = entry.split('#');
      if (ES_PROTOTYPE_MEMBERS.get(key)?.has(member) !== true) return false;
      if (definitions.symbolNamed(filePath, key) !== undefined) return false;
      if (importBindsName(definitions, filePath, key)) return false;
      const a = definitions.augmented?.(member);
      return a === undefined || !(a.named || a.merged);
    });
  }

  /** REAL (BMO-229 R1g): `external`, no target, confidence 0.6, reason `external-root`. */
  private externalRootAnswer(ref: RefSite, definitions: DefinitionLookup): Resolution {
    const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
    if (a !== undefined && (a.named || a.carried)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'external',
      resolvedBy: this.id,
      confidence: 0.6,
      reason: 'external-root',
    };
  }

  /**
   * BMO-237: an ES built-in answer (`external`, reason `builtin`). A `call` site whose member name N
   * the workspace's augmentation blocks name or merge (DefinitionLookup.augmented's `named` or
   * `merged`) answers `receiver-unknown` instead; `carried` alone never refuses. A `base` site is
   * unchanged.
   */
  private builtinAnswer(ref: RefSite, definitions: DefinitionLookup): Resolution {
    if (ref.kind === 'call') {
      const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
      if (a !== undefined && (a.named || a.merged)) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
    }
    return this.externalAnswer(ref, true);
  }

  /** An import's external answer: no target, confidence 0.6, reason `builtin` when builtin. */
  private externalAnswer(ref: RefSite, builtin: boolean): Resolution {
    return {
      refId: ref.id,
      status: 'external',
      resolvedBy: this.id,
      confidence: 0.6,
      ...(builtin ? { reason: 'builtin' as const } : {}),
    };
  }

  private resolveBinding(
    fromFile: WorkspacePath,
    ref: RefSite,
    binding: ImportBindingRef,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const found = findModule(fromFile, binding.module, definitions, this.tsProject);
    if (found.kind === 'external') return this.externalAnswer(ref, found.builtin);
    if (found.kind === 'bare' || found.kind === 'non-code') {
      return unresolved(ref, this.id, hops === 0 ? 'no-resolver' : 'no-definition');
    }
    if (found.kind === 'not-found') {
      return unresolved(ref, this.id, 'module-not-found');
    }
    const moduleFile = found.file;
    let answer: Resolution;
    if (binding.imported === '*') {
      answer = unresolved(ref, this.id, 'wildcard');
    } else if (binding.imported === undefined) {
      // An import names the module; a call or a base of the same name runs what the module is.
      answer =
        ref.kind === 'import'
          ? unresolved(ref, this.id, 'module-binding')
          : this.wholeModule(moduleFile, ref, definitions, hops);
    } else {
      answer = this.resolveName(moduleFile, binding.imported, ref, definitions, hops);
    }
    return hops === 0 && answer.status === 'unresolved'
      ? { ...answer, module: moduleFile }
      : answer;
  }

  private follow(
    moduleFile: WorkspacePath,
    binding: ImportBindingRef,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
    return this.resolveBinding(moduleFile, ref, binding, definitions, hops + 1);
  }

  /** What a call of the whole of M runs: its `module.exports`; an ES module is no function. */
  private wholeModule(
    moduleFile: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const wholes = (definitions.moduleExports?.(moduleFile)?.entries ?? []).filter(
      (entry) => entry.name === WHOLE_MODULE,
    );
    return wholes.length === 0
      ? unresolved(ref, this.id, 'module-binding')
      : this.oneOf(
          wholes.map((v) => this.exported(moduleFile, v, ref, definitions, hops)),
          ref,
        );
  }

  /** NAME N IN M for a CommonJS module M (class doc). */
  private resolveCommonJs(
    moduleFile: WorkspacePath,
    name: string,
    entries: readonly ModuleExport[],
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const wholes = entries.filter((entry) => entry.name === WHOLE_MODULE);
    // `default` is `module.exports`, and what a compiled ES module stores as `exports.default`.
    const named = entries.filter((entry) => entry.name === name);
    const values = name === 'default' ? [...wholes, ...named] : named;
    if (values.length > 0 || name === 'default') {
      return this.oneOf(
        values.map((v) => this.exported(moduleFile, v, ref, definitions, hops)),
        ref,
      );
    }
    return this.oneOf(
      wholes.map((whole) => this.memberOfWhole(moduleFile, whole, name, ref, definitions, hops)),
      ref,
    );
  }

  /** The one answer of several values an export may hold: a set when all are known and differ. */
  private oneOf(answers: readonly Resolution[], ref: RefSite): Resolution {
    const targets = new Map<string, ResolutionTarget>();
    for (const { candidates = [], target } of answers) {
      const known = target === undefined ? candidates : [target, ...candidates];
      if (known.length === 0 && answers.length > 1) {
        return unresolved(ref, this.id, 'no-definition');
      }
      for (const one of known) targets.set(one.fqn, one);
    }
    const [target, ...others] = targets.values();
    return target !== undefined && others.length > 0
      ? ambiguous(ref, this.id, target, others)
      : (answers[0] ?? unresolved(ref, this.id, 'no-definition'));
  }

  /** What `entry` of CommonJS module M holds (class doc). */
  private exported(
    moduleFile: WorkspacePath,
    { name, fqn, module, imported, local }: ModuleExport,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    if (fqn !== undefined) return this.definedIn(moduleFile, fqn, ref);
    if (module !== undefined) {
      const binding = { module, relativeDepth: 0, local: name };
      const passed = imported === undefined ? binding : { ...binding, imported };
      return this.follow(moduleFile, passed, ref, definitions, hops);
    }
    return local === undefined
      ? unresolved(ref, this.id, 'no-definition')
      : this.localAnswer(moduleFile, local, ref, definitions, hops);
  }

  /** N, which no entry names, on what `module.exports` holds (class doc). */
  private memberOfWhole(
    moduleFile: WorkspacePath,
    { module, imported, local, fqn }: ModuleExport,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const refused = unresolved(ref, this.id, 'no-definition');
    const passOn = (from: string): Resolution =>
      this.follow(
        moduleFile,
        { module: from, relativeDepth: 0, imported: name, local: name },
        ref,
        definitions,
        hops,
      );
    if (module !== undefined) return imported === undefined ? passOn(module) : refused;
    // Code stores N on the variable the statement declares, when it declares one.
    const owner = local === undefined ? fqn : definitions.symbolNamed(moduleFile, local);
    const [binding, other] =
      local === undefined ? [] : this.plainLocals(moduleFile, local, definitions);
    if (binding !== undefined) {
      const isWhole = binding.imported === undefined && other === undefined;
      return isWhole && owner === undefined ? passOn(binding.module) : refused;
    }
    if (owner === undefined) return refused;
    if (!owner.endsWith('#')) return this.objectAnswer({ ref, definitions }, owner, [name]);
    const held = this.inheritedMembers(definitions, ref, owner, name, 0, new Set(), heldByClass);
    return (
      this.severalAnswer(ref, definitions, held ?? []) ??
      this.memberAnswer(ref, definitions, held ?? [], true)
    );
  }

  private definedIn(filePath: WorkspacePath, fqn: string, ref: RefSite): Resolution {
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn, filePath },
      resolvedBy: this.id,
      confidence: 0.6,
    };
  }

  /** The module-level name `local` a module exports: its one import binding, else its one definer. */
  private localAnswer(
    moduleFile: WorkspacePath,
    local: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const [binding, other] = this.plainLocals(moduleFile, local, definitions);
    const fqn = definitions.symbolNamed(moduleFile, local);
    if (binding !== undefined && other === undefined && fqn === undefined) {
      return this.follow(moduleFile, binding, ref, definitions, hops);
    }
    const isSole = definitions.symbolsNamed?.(moduleFile, local).length === 1;
    return binding === undefined && fqn !== undefined && isSole
      ? this.definedIn(moduleFile, fqn, ref)
      : unresolved(ref, this.id, 'no-definition');
  }

  private resolveName(
    moduleFile: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const table = definitions.moduleExports?.(moduleFile);
    if (table?.commonJs === true) {
      return this.resolveCommonJs(moduleFile, name, table.entries, ref, definitions, hops);
    }
    const bindings = definitions.importBindings(moduleFile);

    const entries = table?.entries.filter((entry) => entry.name === name) ?? [];
    const [firstEntry] = entries;
    if (firstEntry !== undefined) {
      const local = firstEntry.local;
      if (local === undefined || entries.some((entry) => entry.local !== local)) {
        return unresolved(ref, this.id, 'no-definition');
      }
      const isImport = this.plainLocals(moduleFile, local, definitions).length > 0;
      return isImport || definitions.definerExported?.(moduleFile, local) === true
        ? this.localAnswer(moduleFile, local, ref, definitions, hops)
        : unresolved(ref, this.id, 'no-definition');
    }

    const reexports = bindings.filter(
      (binding) => isReexportBinding(binding) && binding.local === name,
    );
    const [firstReexport, secondReexport] = reexports;
    if (firstReexport !== undefined) {
      if (secondReexport === undefined) {
        return this.follow(moduleFile, firstReexport, ref, definitions, hops);
      }
      return unresolved(ref, this.id, 'no-definition');
    }

    if (name !== 'default') {
      const providers: WorkspacePath[] = [];
      for (const binding of bindings) {
        if (!isStarBinding(binding)) continue;
        const found = findModule(moduleFile, binding.module, definitions, this.tsProject);
        if (found.kind !== 'found') return unresolved(ref, this.id, 'no-definition');
        const answer = exportsName(
          found.file,
          name,
          definitions,
          this.tsProject,
          new Set([moduleFile]),
        );
        if (answer === 'unknown') return unresolved(ref, this.id, 'no-definition');
        if (answer === 'yes') providers.push(found.file);
      }
      const [firstProvider, secondProvider] = providers;
      if (firstProvider !== undefined) {
        if (secondProvider !== undefined) return unresolved(ref, this.id, 'no-definition');
        if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
        return this.resolveName(firstProvider, name, ref, definitions, hops + 1);
      }
    }

    return unresolved(
      ref,
      this.id,
      table !== undefined && table.complete ? 'name-not-exported' : 'no-definition',
    );
  }
}
