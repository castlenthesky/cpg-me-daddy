// What a change could break (`cpg impact`): which declarations a set of changed lines touches, which
// declarations it removed, and what uses them. A pure function of one graph, the graph of the changed
// files as they were, and the changed lines; it reads no disk and runs no git.
//
// Unlike path_between's impact view, a use is a call, an import or a subclass, never containment: a
// change to `f` does not reach everything that imports f's file. So:
// - U1. A declaration is never walked up to its container, except an inline function to the function
//   it is written in, which stands for it (`xs.map(() => f())` in `g` is `g` calling `f`).
// - U2. A module reached by an import, or by a call at its top level, is listed and not followed:
//   what imports it does not use the change. The resolver already follows re-exports to the definer.
// - U3. A constructor is stood for by its class: `new C()` and `C()` are linked to the class, so a
//   changed constructor is used wherever its class is constructed, and one that calls `f` is C using f.

import type { GraphPayload } from '@cpg/model';
import { stringList } from './frontier';
import { entryNotReady, indexOf } from './graph-index';
import type { FileEntry } from './graph-index';
import { groupImpact, impactRowsOf, LANGUAGE_FAMILY, reachOf } from './impact';
import type { ImpactRow, ReachQuery } from './impact';
import { cmp, cmpPos, parseRange, pathIndexOf, qualifiedName } from './path-index';
import type { PathIndex, PayloadNode, Rng } from './path-index';
import { DECLARATION, PATH_MAX_VISITED } from './steps';
import type { Step } from './steps';
import { str } from '../util';

/** One line of a changed file: 1-based, with its text (a diff carries it). */
export interface ChangedLine {
  readonly line: number;
  readonly text: string;
}

/** One changed file. `before` are lines of its old text, `after` of its new; 'all' is a new file. */
export interface FileChange {
  /** The workspace path. */
  readonly path: string;
  readonly before: readonly ChangedLine[];
  readonly after: readonly ChangedLine[] | 'all';
  /** The file is gone. */
  readonly deleted?: true;
}

/** A declaration as the report names it. */
export interface NamedDeclaration {
  readonly id: string;
  /**
   * METHOD and TYPE_DECL: data.kind; MODULE: 'module'; MEMBER: 'member'. A removed import that other
   * files import from (a re-export): 'import'.
   */
  readonly kind: string;
  /** Qualified below its module (`Class.method`); a module's is its data.name. */
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

/** What a change touched. */
export interface ChangeSeeds {
  /** Touched declarations the graph holds, by file, then line, then id. */
  readonly changed: readonly NamedDeclaration[];
  /** Declarations of the changed files' old text that the graph no longer holds, in the same order. */
  readonly removed: readonly NamedDeclaration[];
  /** Changed files the graph holds no code for (tests, by default; other languages; docs), by path. */
  readonly notIndexed: readonly string[];
  /** Changed files the graph could not read whole, so what they declare or removed is not known. */
  readonly damaged: readonly string[];
  /** Files where only imports changed and nothing those affect was found. */
  readonly importsOnly: readonly string[];
}

/** A place that uses, or could use, a changed or removed declaration. */
export interface UseSite {
  readonly file: string;
  readonly line: number;
  /** The name as written at the site. */
  readonly name: string;
  readonly kind: 'call' | 'import';
  /** The declaration the site is in, qualified, or null at module level. */
  readonly inside: string | null;
}

export interface ImpactRowView {
  readonly name: string;
  readonly kind: string;
  readonly line: number;
  /** Declarations on the way, this one included: 1 is a direct use. */
  readonly hops: number;
  readonly via: 'call' | 'import' | 'inherits';
  /** False when every way here takes a call with several possible targets. */
  readonly certain: boolean;
  /** Direct rows: the changed declarations it uses, in `changed` order. Empty further out. */
  readonly uses: readonly string[];
}

export interface ImpactReport {
  readonly changed: readonly (NamedDeclaration & { readonly direct: number })[];
  readonly removed: readonly (NamedDeclaration & { readonly sites: readonly UseSite[] })[];
  /** Dependents, not counting the changed declarations themselves. */
  readonly declarations: number;
  readonly direct: number;
  readonly files: readonly { readonly file: string; readonly rows: readonly ImpactRowView[] }[];
  /** Unlinked calls named like a changed declaration: each could be a use the graph does not know. */
  readonly unlinked: readonly UseSite[];
  /** How many unlinked calls are named like a dependent that is not itself a change. */
  readonly unlinkedFurther: number;
  /** Not-ready code files in the answer's languages. */
  readonly unreadable: number;
  /** True only when nothing above says a dependent could be missing. */
  readonly complete: boolean;
}

const DECLARATIONS: ReadonlySet<string> = new Set(DECLARATION);

/** A constructor in either language (04-schema method_kind). */
const isConstructor = (node: PayloadNode): boolean => node.data?.['kind'] === 'constructor';

/**
 * The declaration that stands for `node` when it does not stand for itself, or null: an inline
 * function's enclosing function (U1), a constructor's class (U3). Outside every function a callback
 * stands for its module, and a member of an object literal for itself.
 */
function standInOf(index: PathIndex, node: PayloadNode): PayloadNode | null {
  if (node.type !== 'METHOD') return null;
  const parent = index.nodes.get(index.declares.get(node.id) ?? '');
  if (parent === undefined) return null;
  if (node.data?.['inline'] === true) {
    const callback = node.data['kind'] === 'lambda' && parent.type === 'MODULE';
    return parent.type === 'METHOD' || callback ? parent : null;
  }
  return isConstructor(node) && parent.type === 'TYPE_DECL' ? parent : null;
}

/** The function an inline function is written in, however deep; any other node itself. */
function enclosing(index: PathIndex, node: PayloadNode): PayloadNode {
  let current = node;
  while (current.data?.['inline'] === true) {
    const next = standInOf(index, current);
    if (next === null) return current;
    current = next;
  }
  return current;
}

function named(index: PathIndex, node: PayloadNode): NamedDeclaration {
  const data = node.data ?? {};
  const kind =
    node.type === 'MODULE'
      ? 'module'
      : node.type === 'MEMBER'
        ? 'member'
        : (str(data['kind']) ?? node.type.toLowerCase());
  return {
    id: node.id,
    kind,
    name: qualifiedName(index, node) ?? str(data['name']) ?? node.id,
    file: str(data['file']) ?? '',
    line: parseRange(data['range'])?.sr ?? 0,
  };
}

const byPlace = (a: NamedDeclaration, b: NamedDeclaration): number =>
  cmp(a.file, b.file) ||
  a.line - b.line ||
  (a.kind === 'module' ? 0 : 1) - (b.kind === 'module' ? 0 : 1) ||
  cmp(a.id, b.id);

const spans = (r: Rng, line: number): boolean => r.sr <= line && line <= r.er;

/** The declarations of one file, innermost last, its imports, and the ranges of its calls. */
interface FileMap {
  readonly declarations: readonly { readonly node: PayloadNode; readonly r: Rng }[];
  readonly imports: readonly { readonly node: PayloadNode; readonly r: Rng }[];
  readonly calls: readonly Rng[];
}

function fileMapsOf(index: PathIndex, files: ReadonlySet<string>): Map<string, FileMap> {
  const maps = new Map<
    string,
    {
      declarations: { node: PayloadNode; r: Rng }[];
      imports: { node: PayloadNode; r: Rng }[];
      calls: Rng[];
    }
  >();
  for (const node of index.nodes.values()) {
    const declaration = DECLARATIONS.has(node.type);
    if (!declaration && node.type !== 'IMPORT' && node.type !== 'CALL') continue;
    const file = str(node.data?.['file']);
    const r = parseRange(node.data?.['range']);
    if (file === null || r === null || !files.has(file)) continue;
    const map = maps.get(file) ?? { declarations: [], imports: [], calls: [] };
    maps.set(file, map);
    if (declaration) map.declarations.push({ node, r });
    else if (node.type === 'IMPORT') map.imports.push({ node, r });
    else map.calls.push(r);
  }
  for (const map of maps.values()) {
    // A module and a declaration on the file's first line can start together: the wider is outer.
    map.declarations.sort(
      (a, b) =>
        (a.node.type === 'MODULE' ? 0 : 1) - (b.node.type === 'MODULE' ? 0 : 1) ||
        cmpPos(a.r.sr, a.r.sc, b.r.sr, b.r.sc) ||
        cmpPos(b.r.er, b.r.ec, a.r.er, a.r.ec) ||
        cmp(a.node.id, b.node.id),
    );
  }
  return maps;
}

/** The innermost declaration holding `line`, an inline function standing for its enclosing one. */
function nodeAt(index: PathIndex, map: FileMap | undefined, line: number): PayloadNode | null {
  const at = map?.declarations.findLast((d) => spans(d.r, line));
  return at === undefined ? null : enclosing(index, at.node);
}

/**
 * The declaration a line of `file` stands for: the innermost module, class, function or variable whose
 * range holds it, so a `def` or decorator line is the function itself. A line of a callback is the
 * function the callback is written in (U1). Null when the graph holds no declaration there.
 */
// REAL
export function declarationAt(
  payload: GraphPayload,
  file: string,
  line: number,
): NamedDeclaration | null {
  const index = pathIndexOf(payload);
  const node = nodeAt(index, fileMapsOf(index, new Set([file])).get(file), line);
  return node === null ? null : named(index, node);
}

/**
 * The declarations `name` stands for, by file, then line: those whose qualified name it is, else those
 * whose own name it is. Exact and case-sensitive. A callback's generated name names
 * nothing, and a module is named by its file's path, never here.
 */
// REAL
export function declarationsNamed(payload: GraphPayload, name: string): NamedDeclaration[] {
  const index = pathIndexOf(payload);
  const own: NamedDeclaration[] = [];
  const qualified: NamedDeclaration[] = [];
  for (const node of index.nodes.values()) {
    if (!DECLARATIONS.has(node.type) || node.type === 'MODULE') continue;
    if (enclosing(index, node) !== node) continue;
    const declaration = named(index, node);
    if (declaration.name === name) qualified.push(declaration);
    if (str(node.data?.['name']) === name) own.push(declaration);
  }
  return (qualified.length > 0 ? qualified : own).toSorted(byPlace);
}

const COMMENT = { python: /^\s*#/, script: /^\s*(?:\/\/|\/\*|\*)/ } as const;

/**
 * Whether a changed line can matter where it is: not when it is blank, and not when it is a comment
 * directly in a module or class. Inside a function or a call's arguments a line that looks like one may
 * be part of a string, so it counts.
 */
function matters(
  { line, text }: ChangedLine,
  node: PayloadNode,
  map: FileMap | undefined,
  file: string,
): boolean {
  if (text.trim() === '') return false;
  if (node.type !== 'MODULE' && node.type !== 'TYPE_DECL') return true;
  if (map?.calls.some((r) => r.sr < line && line <= r.er) === true) return true;
  return !(/\.pyi?$/.test(file) ? COMMENT.python : COMMENT.script).test(text);
}

/**
 * What else a change to `node` changes: the functions it is nested in, which may return it or pass it
 * on without calling it, and the module of an object literal's member, which holds the object.
 */
function outerOf(index: PathIndex, node: PayloadNode): PayloadNode[] {
  const outer: PayloadNode[] = [];
  let parent = index.nodes.get(index.declares.get(node.id) ?? '');
  if (node.data?.['inline'] === true && parent?.type === 'MODULE') return [parent];
  while (parent !== undefined && parent.type !== 'MODULE') {
    if (parent.type === 'METHOD') outer.push(enclosing(index, parent));
    parent = index.nodes.get(index.declares.get(parent.id) ?? '');
  }
  return outer;
}

/** The names a file's imports bind, each with its IMPORT and where that import takes it from. */
function boundNames(map: FileMap | undefined): Map<string, { node: PayloadNode; from: string }> {
  const names = new Map<string, { node: PayloadNode; from: string }>();
  for (const { node } of map?.imports ?? []) {
    const wanted = stringList(node.data?.['bound_imports']) ?? [];
    for (const [k, name] of (stringList(node.data?.['bound_names']) ?? []).entries()) {
      names.set(name, { node, from: `${str(node.data?.['source_text'])} ${wanted[k]}` });
    }
  }
  return names;
}

/** The declarations of `path` that call `name`, or something on it. */
function callersOfName(index: PathIndex, path: string, name: string): PayloadNode[] {
  const callers: PayloadNode[] = [];
  for (const node of index.nodes.values()) {
    if (node.type !== 'CALL' || str(node.data?.['file']) !== path) continue;
    const written = str(node.data?.['receiver_text']) ?? str(node.data?.['callee_name']) ?? '';
    const scope = index.nodes.get(index.scope.get(node.id) ?? '');
    if (scope !== undefined && written.split(/[^\w$]/u)[0] === name) {
      callers.push(enclosing(index, scope));
    }
  }
  return callers;
}

const isDamaged = (f: FileEntry): boolean => entryNotReady(f);

/**
 * What `changes` touched, where `payload` is the graph now and `before` the graph of the changed files'
 * old texts, indexed at the same workspace paths (an id is built from its path, so a declaration keeps
 * its id across the two).
 *
 * - A new line touches the declaration it stands for in `payload` (declarationAt's rule); an old line
 *   touches the one it stood for in `before`, when `payload` still holds that id. A line in a nested
 *   function touches the functions around it too (outerOf).
 * - Every declaration of a changed file in `before` whose id `payload` does not hold is removed,
 *   whether or not a changed line names it (renaming a class removes its members). A callback is
 *   never listed, and a module only when its file is gone.
 * - Lines that cannot matter (`matters`) are skipped. A module-level line inside an import touches
 *   nothing by itself. A name the file did not import from there before touches the declarations that
 *   call it. A name it no longer imports is removed (kind 'import') when another file's import still
 *   takes it from here. A file with changed import lines and nothing touched or removed is importsOnly.
 * - A new file ('all') touches every declaration in it.
 * - A file with no code in `payload` or `before` is notIndexed, and so is one that is still there and
 *   that `payload` leaves out (an ignored file git tracks). One `payload` could
 *   not read whole is damaged: what it still declares is touched, and nothing is said to be removed.
 */
// REAL
export function changeSeeds(
  payload: GraphPayload,
  before: GraphPayload,
  changes: readonly FileChange[],
): ChangeSeeds {
  const now = pathIndexOf(payload);
  const then = pathIndexOf(before);
  const { files } = indexOf(payload);
  const paths = new Set(changes.map((c) => c.path));
  const nowMaps = fileMapsOf(now, paths);
  const thenMaps = fileMapsOf(then, paths);
  const changed = new Map<string, NamedDeclaration>();
  const removed: NamedDeclaration[] = [];
  const notIndexed: string[] = [];
  const damaged: string[] = [];
  const importsOnly: string[] = [];
  for (const { path, before: old, after, deleted } of changes) {
    const entry = files.get(path);
    const nowMap = nowMaps.get(path);
    const thenMap = thenMaps.get(path);
    const isBroken = entry !== undefined && entry.language !== null && isDamaged(entry);
    if (isBroken) damaged.push(path);
    else if (
      (nowMap === undefined && thenMap === undefined) ||
      (entry === undefined && deleted !== true)
    ) {
      notIndexed.push(path);
      continue;
    }
    const touched = new Set<string>();
    let imports = false;
    const touch = (index: PathIndex, map: FileMap | undefined, lines: readonly ChangedLine[]) => {
      for (const changedLine of lines) {
        const { line } = changedLine;
        const node = nodeAt(index, map, line);
        if (node === null || !matters(changedLine, node, map, path)) continue;
        if (node.type === 'MODULE' && map?.imports.some(({ r }) => spans(r, line)) === true) {
          imports = true;
        } else for (const { id } of [node, ...outerOf(index, node)]) touched.add(id);
      }
    };
    touch(then, thenMap, old);
    if (after === 'all') {
      for (const { node } of nowMap?.declarations ?? []) touched.add(enclosing(now, node).id);
    } else touch(now, nowMap, after);
    const bound = boundNames(nowMap);
    const wasBound = boundNames(thenMap);
    for (const [name, { from }] of imports ? bound : []) {
      if (wasBound.get(name)?.from === from) continue;
      for (const { id } of callersOfName(now, path, name)) touched.add(id);
    }

    let any = false;
    for (const id of touched) {
      const node = now.nodes.get(id);
      if (node === undefined) continue;
      any = true;
      changed.set(id, named(now, node));
    }
    for (const { node } of isBroken ? [] : (thenMap?.declarations ?? [])) {
      if (now.nodes.has(node.id) || enclosing(then, node) !== node) continue;
      any = true;
      removed.push(named(then, node));
    }
    for (const [name, { node }] of imports && !isBroken ? wasBound : []) {
      const line = parseRange(node.data?.['range'])?.sr ?? 0;
      const lost = { id: `${node.id}#${name}`, kind: 'import', name, file: path, line };
      if (bound.has(name) || brokenImports(now, lost).length === 0) continue;
      any = true;
      removed.push(lost);
    }
    if (imports && !any) importsOnly.push(path);
  }
  return {
    changed: [...changed.values()].toSorted(byPlace),
    removed: removed.toSorted(byPlace),
    notIndexed: notIndexed.toSorted(cmp),
    damaged: damaged.toSorted(cmp),
    importsOnly: importsOnly.toSorted(cmp),
  };
}

const lastPart = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

function familyOf(files: ReadonlyMap<string, FileEntry>, file: string | null): string | null {
  const language = file === null ? null : (files.get(file)?.language ?? null);
  return language === null ? null : (LANGUAGE_FAMILY[language] ?? language);
}

/** The family of a file the graph no longer holds. */
const FAMILY_BY_EXTENSION = (file: string): string => {
  if (/\.pyi?$/.test(file)) return 'python';
  return /\.cs$/i.test(file) ? 'csharp' : 'script';
};

/** A CALL or an IMPORT as the report lists it, under the name written there. */
function siteOf(index: PathIndex, node: PayloadNode, kind: UseSite['kind'], name: string): UseSite {
  const holder = index.nodes.get(
    (kind === 'call' ? index.scope : index.declares).get(node.id) ?? '',
  );
  const inside = holder === undefined ? null : enclosing(index, holder);
  return {
    file: str(node.data?.['file']) ?? '',
    line: parseRange(node.data?.['range'])?.sr ?? 0,
    name,
    kind,
    inside: inside === null || inside.type === 'MODULE' ? null : qualifiedName(index, inside),
  };
}

const bySite = (a: UseSite, b: UseSite): number =>
  cmp(a.file, b.file) || a.line - b.line || cmp(b.kind, a.kind) || cmp(a.name, b.name);

/**
 * The CALLs no edge links, that the resolver did not place outside the workspace, by language family
 * and the last part of the name called.
 */
function unlinkedCalls(
  index: PathIndex,
  files: ReadonlyMap<string, FileEntry>,
): ReadonlyMap<string, readonly PayloadNode[]> {
  const byName = new Map<string, PayloadNode[]>();
  for (const node of index.nodes.values()) {
    if (node.type !== 'CALL') continue;
    const callee = str(node.data?.['callee_name']);
    if (callee === null || node.data?.['resolution_status'] === 'external') continue;
    if (index.out.get(node.id)?.some((e) => e.type === 'CALLS') === true) continue;
    const key = `${familyOf(files, str(node.data?.['file']))} ${lastPart(callee)}`;
    const list = byName.get(key);
    if (list === undefined) byName.set(key, [node]);
    else list.push(node);
  }
  return byName;
}

/** The name a call of `d` is written with: a constructor's is its class's. Null for a module. */
function calledAs(d: NamedDeclaration): string | null {
  if (d.kind === 'module') return null;
  return d.kind === 'constructor' ? (d.name.split('.').at(-2) ?? null) : lastPart(d.name);
}

/** Whether the module `source` names, as an import writes it, could be the file `file`. */
function couldName(source: string | null, file: string): boolean {
  const stem = file.replace(/\.[^./]+$/, '').replace(/\/(?:index|__init__)$/, '');
  const written = (source ?? '').replace(/\.[cm]?[jt]sx?$/, '').split(/[./]/);
  return written.findLast((part) => part !== '') === stem.slice(stem.lastIndexOf('/') + 1);
}

/**
 * The import sites a removed declaration left broken: a name imported from its file that the file no
 * longer exports, or, when the import's module was not found at all, the same name. A removed module's
 * are the imports of it whole, or of its default, by the name of its file.
 */
function brokenImports(index: PathIndex, d: NamedDeclaration): UseSite[] {
  const sites: UseSite[] = [];
  for (const node of index.nodes.values()) {
    if (node.type !== 'IMPORT') continue;
    const wanted = stringList(node.data?.['bound_imports']) ?? [];
    const status = stringList(node.data?.['resolution_status']) ?? [];
    const target = stringList(node.data?.['target_module']) ?? [];
    for (const [k, name] of wanted.entries()) {
      if (status[k] !== 'unresolved') continue;
      if (d.kind === 'module') {
        const lost = target[k] === '' && couldName(str(node.data?.['source_text']), d.file);
        const bound = stringList(node.data?.['bound_names'])?.[k] ?? name;
        if (lost && (name === '' || name === 'default')) {
          sites.push(siteOf(index, node, 'import', bound));
        }
        continue;
      }
      if (name !== d.name) continue;
      if (target[k] === d.file || target[k] === '') sites.push(siteOf(index, node, 'import', name));
    }
  }
  return sites;
}

/**
 * The calls linked to an interface's method named as a changed method is: `implements` is no edge, so
 * each could run the changed one.
 */
function interfaceCalls(index: PathIndex, d: NamedDeclaration): PayloadNode[] {
  const isMethodOf = (node: PayloadNode | undefined): string | null => {
    const parent = index.nodes.get(index.declares.get(node?.id ?? '') ?? '');
    return node?.type === 'METHOD' && parent?.type === 'TYPE_DECL' ? parent.id : null;
  };
  if (isMethodOf(index.nodes.get(d.id)) === null) return [];
  const calls: PayloadNode[] = [];
  for (const node of index.nodes.values()) {
    const owner = index.nodes.get(isMethodOf(node) ?? '');
    if (owner?.data?.['kind'] !== 'interface' || node.id === d.id) continue;
    if (str(node.data?.['name']) !== lastPart(d.name)) continue;
    for (const defined of index.out.get(node.id) ?? []) {
      if (defined.type !== 'DEFINES') continue;
      for (const call of index.inn.get(defined.target) ?? []) {
        const site = index.nodes.get(call.source);
        if (call.type === 'CALLS' && site !== undefined) calls.push(site);
      }
    }
  }
  return calls;
}

/** U1 to U3 as a step filter. `seeds` are the modules that are followed: those that changed. */
const followsUses =
  (seeds: ReadonlySet<string>): NonNullable<ReachQuery['follows']> =>
  (index: PathIndex, id: string, step: Step): boolean => {
    const node = index.nodes.get(id);
    if (node === undefined) return false;
    if (node.type === 'MODULE') return seeds.has(id);
    if (step.ed.type !== 'DECLARES' || !DECLARATIONS.has(node.type)) return true;
    return standInOf(index, node)?.id === step.next;
  };

/**
 * What uses the changed and removed declarations, by the header's rules U1 to U3.
 *
 * - Rows: every declaration a call, an import or a subclass leads to from a changed one, grouped by file
 *   as path_between's impact view groups them. A module that only imports a change is listed when
 *   no declaration in its file, a changed one included, uses the same changes: that import has no use
 *   the graph linked. One that imports a dependent further out is listed when nothing else in its file
 *   is listed or changed. Counts are of the rows listed.
 * - unlinked: calls with no edge, in a change's language, whose name is a change's: a possible use. So
 *   is a call of an interface's method with a changed method's name.
 *   A call the resolver placed outside the workspace is none.
 * - A removed declaration's sites: the imports of it that broke (brokenImports) and the unlinked calls
 *   of its name.
 * - complete: nothing unlinked here or further out, nothing removed, no unreadable file in the
 *   answer's languages, the search not cut short, no importsOnly file, and no changed variable (the
 *   graph records who imports one, not who reads it) or other declaration no use of which was found:
 *   a function passed as a value, a JSX component, a property or a type is used with no edge.
 */
// REAL
export function impactOf(
  payload: GraphPayload,
  seeds: Pick<ChangeSeeds, 'changed' | 'removed'> & Partial<Pick<ChangeSeeds, 'importsOnly'>>,
): ImpactReport {
  const index = pathIndexOf(payload);
  const { files } = indexOf(payload);
  const changedIds = new Set(seeds.changed.map((d) => d.id));
  // Each changed declaration's own start nodes: itself, and what stands for it.
  const startsOf = (d: NamedDeclaration): string[] => {
    const node = index.nodes.get(d.id);
    const stand = node === undefined ? null : standInOf(index, node);
    return stand === null ? [d.id] : [d.id, stand.id];
  };
  const starts = [...new Set(seeds.changed.flatMap(startsOf))];
  const passes = (id: string): boolean => {
    const node = index.nodes.get(id);
    return node !== undefined && standInOf(index, node) !== null;
  };
  const reach = reachOf(payload, starts, {
    layers: new Set(['calls', 'imports', 'inherits']),
    direction: 'backward',
    maxDepth: PATH_MAX_VISITED,
    follows: followsUses(changedIds),
  });
  const items = impactRowsOf(reach, starts, passes);

  // The changes each declaration uses directly, by id: the same steps, stopping at the first one.
  const uses = new Map<string, string[]>();
  for (const d of seeds.changed) {
    const queue = startsOf(d);
    const seen = new Set(queue);
    for (const id of queue) {
      for (const { next } of reach.stepsFrom(id)) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (DECLARATIONS.has(index.nodes.get(next)?.type ?? '') && !passes(next)) {
          const list = uses.get(next);
          if (list === undefined) uses.set(next, [d.id]);
          else list.push(d.id);
        } else queue.push(next);
      }
    }
  }

  // The changes some declaration of a file uses, a changed one included.
  const linked = new Map<string, Set<string>>();
  const users = [...items.filter((item) => !isImportOnly(item)), ...seeds.changed];
  for (const { id, file } of users) {
    const used = linked.get(file) ?? new Set<string>();
    for (const change of uses.get(id) ?? []) used.add(change);
    linked.set(file, used);
  }
  const listed = items.filter((item) => {
    if (!isImportOnly(item)) return true;
    const direct = uses.get(item.id);
    const there = linked.get(item.file);
    return direct === undefined
      ? there === undefined
      : !direct.every((id) => there?.has(id) === true);
  });

  const calls = unlinkedCalls(index, files);
  const candidates = (family: string | null, name: string | null): readonly PayloadNode[] =>
    name === null ? [] : (calls.get(`${family} ${name}`) ?? []);
  const near = new Set<PayloadNode>();
  for (const d of seeds.changed) {
    for (const node of candidates(familyOf(files, d.file), calledAs(d))) near.add(node);
    for (const node of interfaceCalls(index, d)) near.add(node);
  }
  const callSite = (node: PayloadNode): UseSite =>
    siteOf(index, node, 'call', str(node.data?.['callee_name']) ?? '');
  const removed = seeds.removed.map((d) => ({
    ...d,
    sites: [
      ...brokenImports(index, d),
      ...candidates(FAMILY_BY_EXTENSION(d.file), calledAs(d)).map(callSite),
    ].toSorted(bySite),
  }));
  const claimed = new Set(
    seeds.removed.flatMap((d) => [...candidates(FAMILY_BY_EXTENSION(d.file), calledAs(d))]),
  );
  const further = new Set<PayloadNode>();
  for (const item of listed) {
    const node = index.nodes.get(item.id);
    if (node === undefined) continue;
    for (const hit of candidates(familyOf(files, item.file), calledAs(named(index, node)))) {
      if (!near.has(hit) && !claimed.has(hit)) further.add(hit);
    }
  }

  const nameOf = new Map(seeds.changed.map((d) => [d.id, d.name]));
  const usedNames = (id: string): string[] =>
    (uses.get(id) ?? []).map((change) => nameOf.get(change) ?? change);
  const used = new Set([...uses.values()].flat());
  const groups = groupImpact(listed);
  return {
    changed: seeds.changed.map((d) => ({
      ...d,
      direct: listed.filter((item) => uses.get(item.id)?.includes(d.id) === true).length,
    })),
    removed,
    declarations: listed.length,
    direct: listed.filter((item) => item.tuple[0] === 1).length,
    files: groups.map((g) => ({
      file: g.file,
      rows: g.rows.map((item) => rowView(index, item, usedNames(item.id))),
    })),
    unlinked: [...near].map(callSite).toSorted(bySite),
    unlinkedFurther: further.size,
    unreadable: reach.unreadable,
    complete:
      near.size === 0 &&
      further.size === 0 &&
      removed.length === 0 &&
      reach.unreadable === 0 &&
      reach.searched.cut === 'none' &&
      (seeds.importsOnly ?? []).length === 0 &&
      !seeds.changed.some((d) => d.kind === 'member' || (d.kind !== 'module' && !used.has(d.id))),
  };
}

/** A module reached by importing a change. */
const isImportOnly = (item: ImpactRow): boolean =>
  item.tuple[1] === 'MODULE' && item.tuple[4] === 'import';

function rowView(index: PathIndex, item: ImpactRow, uses: readonly string[]): ImpactRowView {
  const [hops, , , line, via, certain] = item.tuple;
  const node = index.nodes.get(item.id);
  const { name, kind } = node === undefined ? { name: item.id, kind: '' } : named(index, node);
  return {
    name,
    kind,
    line,
    hops,
    via: via === 'import' || via === 'inherits' ? via : 'call',
    certain,
    uses,
  };
}
