/**
 * unused-function (loop 13 decisions 598 and 625): a function that nothing outside the tests calls or
 * uses. Test files are not in the graph, so one that only a test uses is a finding too.
 *
 * No CALLS or REFERENCES edge says little by itself: a call the extractor does not reach, or the resolver
 * cannot link, leaves none. So the rule also asks whether any code writes the function's name
 * (METHOD.name_unread, MODULE.private_names and MANIFEST.private_names), whatever the graph made of the
 * place that does. A name nobody writes cannot be called.
 *
 * One METHOD at a time, distinct by id. Not looked at, nor counted: a METHOD that DEFINES no SYMBOL (a
 * callback, an object literal's member), a `bodiless` one, and one with a CALLS or REFERENCES edge into a
 * SYMBOL it DEFINES. Each other one is a finding, unless the graph cannot know that it is unused: then it
 * is counted in `skipped.METHOD` under the first of these that holds.
 * - `unread-file`: its FILE's `unextracted` lists `calls`: no call of its language is in the graph yet (C#;
 *   loop 13 decision 630).
 * - `constructor`: kind constructor. Its use is a use of the class.
 * - `accessor`: kind getter or setter. A property read is no CALL.
 * - `python-dunder`: a Python name that starts and ends with `_` (`__call__`, `_repr_html_`): the runtime
 *   or a protocol calls it by that name. So do LLDB `__lldb_init_module` and Jupyter `_jupyter_*` and
 *   `_load_jupyter_*`.
 * - `public-member`: a TYPE_DECL DECLARES it, and its name does not start with `#` (in Python, `_`). Any
 *   code that holds the object reaches it, TypeScript's `private` too (`x['m']`).
 * - `exported`: METHOD.exported, when no TYPE_DECL DECLARES it. Code outside the workspace may import it.
 *   With `exported` on in the config, `./exported-function` says of each whether it is a finding, and why not.
 * - `object-member`: METHOD.inline: whoever holds the object calls it.
 * - `unread-file`: its FILE is missing, is not `ready` or has a `syntax_error`: a use may be lost there.
 * - `decorated`: a Python function whose declaration, or whose class's, starts on a line above its name:
 *   a decorator may register it.
 * - `name-read`: no METHOD.name_unread: some code of its own file names it, or may.
 * The rest is for a Python function that another file can name, one no METHOD DECLARES:
 * - `unread-file`: some Python FILE has no MODULE or status `error`, or some pypi MANIFEST has status
 *   `error`: that file may be the one that names it.
 * - `name-read-elsewhere`: some MODULE's or MANIFEST's private_names holds the name, or a start of it
 *   (`_on*` for `_on_save` and `_on`). So it does for the other spelling of a mangled name: `_C__m` for a
 *   method `__m` of class C, as Python calls it outside C, and `__m` for a method `_B__m`, as class B does.
 *   Or, for a method, the private_names of a file with a related class hold `*`.
 * - `decorated`: for a method, a related class has a decorator: it is handed what the class inherits, and
 *   what it returns may be another class.
 * - `outside-base`: for a method, a related class may have a base outside the workspace: code there may
 *   call the method as a hook.
 *
 * Related to a class are itself, every class below it, and every class above one of these: one object may
 * be of them all, so the code of each may call the method (a mixin's hook, by the base beside it).
 * A class may have a base outside when
 * - `bases_complete` is not true, or a base names no class of the workspace. `object` calls no hook, nor do
 *   `ABC` and `Generic` where the file imports them, or the module they are dotted on, from `abc`, `typing`
 *   or `typing_extensions`.
 * - its file also imports its name: which of the two a base means depends on what ran
 *   (`if new: from lib import Base`, `else: class Base`).
 * - another class has a base of its name, dotted or not, that names no class of the workspace: it may be
 *   this one, with others beside it.
 *
 * The finding: at the name, the METHOD its one node id,
 * `unused function: nothing outside the tests calls or uses <displayName>`.
 */
import type { GraphNode, GraphPayload } from '@cpg/model';
import { Exports, type ExportKept } from './exported-function';
import {
  compareFindings,
  displayName,
  fileOf,
  findingAt,
  indexGraph,
  isDecorated,
  pushMap,
  stringsOf,
  uniqueOfType,
  type GraphIndex,
} from './graph';
import type { AnalyzeConfig, Finding, OutsideNames, RuleOutcome } from './types';

/** Why a function with no caller and no use is no finding, in the order they are asked. */
type Kept =
  | 'constructor'
  | 'accessor'
  | 'python-dunder'
  | 'public-member'
  | 'exported'
  | 'object-member'
  | 'unread-file'
  | 'decorated'
  | 'name-read'
  | 'name-read-elsewhere'
  | 'outside-base';

/** Names a tool outside the graph calls, or a protocol does: dunders, `_repr_html_`, LLDB's and Jupyter's. */
const PROTOCOL_NAME = /^(?:_.*_|__lldb_init_module|_(?:load_)?jupyter_.+)$/;
/** Where `ABC` and `Generic`, which call no method of a class, come from. */
const TYPING_MODULES = new Set(['abc', 'typing', 'typing_extensions']);

/** What the Python files of the workspace write of names with a leading underscore. */
class PrivateNames {
  private readonly written = new Set<string>();
  private readonly starts = new Set<string>();
  /** The files that may reach any method of their classes, and of those related to them. */
  readonly reachingAny = new Set<string | undefined>();
  /** Whether a file that may name any function is not in the graph. */
  readonly isPartial: boolean;

  constructor(index: GraphIndex) {
    const files = uniqueOfType(index, 'FILE').filter((n) => n.data?.['language'] === 'python');
    const modules = files.map(({ data }) => index.moduleOf(String(data?.['path'])));
    const manifests = uniqueOfType(index, 'MANIFEST').filter(
      (n) => n.data?.['ecosystem'] === 'pypi',
    );
    this.isPartial =
      modules.includes(undefined) ||
      [...files, ...manifests].some((n) => n.data?.['status'] === 'error');
    for (const node of [...modules, ...manifests]) {
      if (node === undefined) continue;
      for (const name of stringsOf(node.data?.['private_names'])) {
        if (name === '*') this.reachingAny.add(fileOf(node));
        else if (name.endsWith('*')) this.starts.add(name.slice(0, -1));
        else this.written.add(name);
      }
    }
  }

  /** Whether a file writes `name`, or may build it when it runs. */
  has(name: string): boolean {
    return this.written.has(name) || [...this.starts].some((start) => name.startsWith(start));
  }
}

/** `start`, all that `next` gives of these, and so on. */
function closure(
  start: readonly GraphNode[],
  next: (node: GraphNode) => readonly GraphNode[],
): readonly GraphNode[] {
  const found = new Map(start.map((node) => [node.id, node]));
  // A Map's walk also visits what is added on the way.
  for (const node of found.values()) for (const more of next(node)) found.set(more.id, more);
  return [...found.values()];
}

/** The classes of the workspace's Python files, by what one object may be. */
class Classes {
  private readonly below = new Map<string, GraphNode[]>();
  /** The last words of the bases that name no class of the workspace. */
  private readonly unlinked = new Set<string>();
  /** The modules an IMPORT of a file takes a name from, by `<file> <name>`. */
  private readonly imported = new Map<string, string[]>();

  constructor(
    private readonly index: GraphIndex,
    files: ReadonlyMap<unknown, GraphNode>,
  ) {
    for (const node of uniqueOfType(index, 'IMPORT')) {
      const sources = String(node.data?.['source_text']).split(',');
      for (const [i, name] of stringsOf(node.data?.['bound_names']).entries()) {
        pushMap(this.imported, `${String(fileOf(node))} ${name}`, sources[i] ?? sources[0] ?? '');
      }
    }
    for (const type of uniqueOfType(index, 'TYPE_DECL')) {
      if (files.get(fileOf(type))?.data?.['language'] !== 'python') continue;
      for (const { id } of this.basesOf(type)) pushMap(this.below, id, type);
      for (const base of this.outsideBasesOf(type)) {
        this.unlinked.add(base.slice(base.lastIndexOf('.') + 1));
      }
    }
  }

  private linkedTo(type: GraphNode): readonly (readonly [string, readonly GraphNode[]])[] {
    const targets = stringsOf(type.data?.['base_target_symbol']);
    return stringsOf(type.data?.['base_names']).map((base, i) => [
      base,
      this.index.definers(targets[i] ?? '').filter((node) => node.type === 'TYPE_DECL'),
    ]);
  }

  private basesOf(type: GraphNode): readonly GraphNode[] {
    return this.linkedTo(type).flatMap(([, classes]) => classes);
  }

  /** The bases of `type` that name no class of the workspace and may call a hook. */
  private outsideBasesOf(type: GraphNode): readonly string[] {
    return this.linkedTo(type)
      .filter(([base, classes]) => classes.length === 0 && !this.callsNoHook(type, base))
      .map(([base]) => base);
  }

  private callsNoHook(type: GraphNode, base: string): boolean {
    if (base === 'object') return true;
    if (!/(?:^|\.)(?:ABC|Generic)$/.test(base)) return false;
    const sources = this.imported.get(`${String(fileOf(type))} ${base.replace(/\..*/, '')}`) ?? [];
    return sources.length > 0 && sources.every((source) => TYPING_MODULES.has(source));
  }

  /** `type`, every class below it, and every class above one of these. */
  relatedTo(type: GraphNode): readonly GraphNode[] {
    const below = closure([type], ({ id }) => this.below.get(id) ?? []);
    return closure(below, (node) => this.basesOf(node));
  }

  mayHaveOutsideBase(type: GraphNode): boolean {
    const name = displayName(type);
    return (
      type.data?.['bases_complete'] !== true ||
      this.unlinked.has(name) ||
      this.imported.has(`${String(fileOf(type))} ${name}`) ||
      this.outsideBasesOf(type).length > 0
    );
  }
}

/** The Python workspace, read once, when the first function asks. */
interface Python {
  readonly names: PrivateNames;
  readonly classes: Classes;
}

/** `name`, and what Python calls it elsewhere when it is mangled. */
function spellingsOf(name: string, type: GraphNode | undefined): readonly string[] {
  const inClass = /^_[^_].*?(__.+)$/.exec(name)?.[1];
  if (inClass !== undefined) return [name, inClass];
  if (type === undefined || !name.startsWith('__')) return [name];
  return [name, `_${displayName(type).replace(/^_+/, '')}${name}`];
}

/** Why the graph cannot know that `method`, which nothing calls or uses, is unused. */
function reasonToKeep(
  index: GraphIndex,
  method: GraphNode,
  file: GraphNode | undefined,
  python: () => Python,
): Kept | undefined {
  const { kind, exported, inline, name_unread: isUnread } = method.data ?? {};
  const name = displayName(method);
  const isPython = file?.data?.['language'] === 'python';
  const parent = index.declaredBy(method.id);
  const isMember = parent?.type === 'TYPE_DECL';
  if (stringsOf(file?.data?.['unextracted']).includes('calls')) return 'unread-file';
  if (kind === 'constructor') return 'constructor';
  if (kind === 'getter' || kind === 'setter') return 'accessor';
  if (isPython && PROTOCOL_NAME.test(name)) return 'python-dunder';
  if (isMember && !name.startsWith(isPython ? '_' : '#')) return 'public-member';
  if (!isMember && exported === true) return 'exported';
  if (inline === true) return 'object-member';
  if (file?.data?.['status'] !== 'ready' || file.data['syntax_error'] !== undefined) {
    return 'unread-file';
  }
  if (isPython && (isDecorated(method) || (isMember && isDecorated(parent)))) return 'decorated';
  if (isUnread !== true) return 'name-read';

  // Only its own function can name a function in a function, and only its own class body a `#` method.
  if (!isPython || parent?.type === 'METHOD') return undefined;
  const { names, classes } = python();
  if (names.isPartial) return 'unread-file';
  if (spellingsOf(name, isMember ? parent : undefined).some((one) => names.has(one))) {
    return 'name-read-elsewhere';
  }
  if (!isMember) return undefined;
  const related = classes.relatedTo(parent);
  if (related.some((type) => names.reachingAny.has(fileOf(type)))) return 'name-read-elsewhere';
  if (related.some(isDecorated)) return 'decorated';
  return related.some((type) => classes.mayHaveOutsideBase(type)) ? 'outside-base' : undefined;
}

// REAL
export function unusedFunctions(
  payload: GraphPayload,
  config: AnalyzeConfig,
  outside?: OutsideNames,
): RuleOutcome {
  const { severity, exported } = config.rules['unused-function'];
  const index = indexGraph(payload);
  const used = new Set<string>();
  for (const { type, target } of payload.edges) {
    if (type === 'CALLS' || type === 'REFERENCES') used.add(target);
  }
  const files = new Map(uniqueOfType(index, 'FILE').map((node) => [node.data?.['path'], node]));
  let held: Python | undefined;
  const python = (): Python =>
    (held ??= { names: new PrivateNames(index), classes: new Classes(index, files) });

  let heldExports: Exports | undefined;
  const exports = (): Exports => (heldExports ??= new Exports(index, files, outside));

  // A Map: every plain object already has a `constructor`.
  const kept = new Map<Kept | ExportKept, number>();
  const findings: Finding[] = [];
  for (const method of uniqueOfType(index, 'METHOD')) {
    const symbols = index.out('DEFINES', method.id);
    if (symbols.length === 0 || method.data?.['bodiless'] === true) continue;
    if (symbols.some(({ target }) => used.has(target))) continue;
    let reason: Kept | ExportKept | undefined = reasonToKeep(
      index,
      method,
      files.get(fileOf(method)),
      python,
    );
    const isExport = reason === 'exported' && exported;
    if (isExport) reason = exports().reasonToKeep(method);
    if (reason !== undefined) {
      kept.set(reason, (kept.get(reason) ?? 0) + 1);
      continue;
    }
    const message = isExport
      ? exports().messageFor(method)
      : `unused function: nothing outside the tests calls or uses ${displayName(method)}`;
    const finding = findingAt(method, { ruleId: 'unused-function', severity }, message, []);
    if (finding !== undefined) findings.push(finding);
  }
  return {
    findings: findings.toSorted(compareFindings),
    skipped: kept.size > 0 ? { METHOD: Object.fromEntries(kept) } : {},
  };
}
