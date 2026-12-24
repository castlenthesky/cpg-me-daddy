/**
 * How far a graph number can be trusted (loop 14 decision 657): what the calls around one function or class
 * leave open. hub and centrality write it beside their numbers. It is a count of what might be missing, never
 * an edge: nothing here says that a call reaches a function.
 *
 * A CALL
 * - has an ANSWER when a CALLS edge of it is `resolved` or `external`, or its own `resolution_status` is
 *   `external` (the carrier of a call with no edge);
 * - else has SEVERAL POSSIBLE TARGETS when a CALLS edge of it is `ambiguous`;
 * - else is UNRESOLVED.
 * Its caller is the target of its first IN_SCOPE edge. It NAMES a node when the last part of its
 * `callee_name` (after the last `.`) is the node's name and both files are of one language family: Python
 * (`.py`, `.pyi`), TypeScript and JavaScript together, or any other extension by itself.
 *
 * An unresolved call that names a node is a CANDIDATE: it could reach the node. These could not:
 * - for a function declared in a function (not `inline`) that no code reads as a value: every call but one of
 *   the bare name in its own file. Its name means nothing elsewhere, and nobody handed it out.
 * - for a function (not `inline`) or class at the top level of a TypeScript file or a `.mjs` module whose
 *   `exported` is false and that no code reads as a value: a call in another file. (What a CommonJS file
 *   exports is not in `exported`, so another JavaScript file never rules a call out.)
 * - for a function: a call with more arguments than it has parameters, from Python or TypeScript (JavaScript
 *   drops the rest), unless its signature takes any number (a `...rest`, `*args` or `**kwargs` parameter, not
 *   the `...rest` inside one, as `{ a, ...rest }`). A decorator's call is not judged, nor any call where the
 *   graph lacks its count of arguments, the function's of parameters or the signature.
 * Read as a value: a REFERENCES edge goes to the SYMBOL it DEFINES, whatever the edge's status.
 * A callback, an IIFE or a returned function (kind `lambda`) has no name to call it by: no call names it.
 *
 * For what a function calls the question is asked the other way round, and by the name alone (decision 658): a
 * call with no answer, or with several possible targets, may be a callee left out when it names some METHOD,
 * TYPE_DECL or MEMBER (a field, a variable of a module) of the workspace. Calls of one name count once. The
 * others are mostly a Map's, an array's or the DOM's: they stay in the count of calls with no answer.
 *
 * Known limits.
 * - A function read as a value where the read could not be linked leaves nothing in the graph, and neither do
 *   `getattr` and the like. So the candidates are no maximum, and no text here says "at most".
 * - The graph does not show a spread. `f(*args)` counts as one argument and may pass none, so a call with
 *   too many arguments may still fit when what it spreads is empty; one with too few is never ruled out.
 * - A `...rest` in the type of a callback parameter or of what the function returns reads as its own, so a call
 *   with too many arguments stays a candidate there.
 * - A call linked to a base's method may run an override. It has an answer, so it is no candidate.
 * - A call that writes no name (`f()()`), or one only a parameter, a variable of a function, an alias or a field
 *   of a `type X = { .. }` has (the graph holds none of them by a name to call), may run a function of the
 *   workspace and is no callee left out here. Its row still counts it as unresolved.
 *
 * Reads only @cpg/model, through graph.ts.
 */
import type { GraphNode } from '@cpg/model';
import { fileOf, pushMap, uniqueOfType } from './graph';
import type { GraphIndex } from './graph';
import type {
  CalleeConfidence,
  CallerConfidence,
  CallsConfidence,
  FindingConfidence,
} from './types';
import { candidateDefiners, functionDefiners } from './uses';

/** What one graph says about the calls around its nodes. */
export interface Confidence {
  /**
   * The calls that name `node` or may reach it, beside a number that counts `known` callers. `counted` holds
   * the ids that number counts already, or never would: a caller among them adds nothing to `more`.
   * Undefined for a constructor (kind `constructor`): it is reached through its class, which the calls name.
   */
  readonly callers: (
    node: GraphNode,
    known: number,
    counted: ReadonlySet<string>,
  ) => CallerConfidence | undefined;
  /**
   * No fewer than `callers(node, ..).more`, without looking at each call. 0 for a constructor, and where no
   * unresolved call names the node and no call with several possible targets may reach it.
   */
  readonly atMost: (node: GraphNode) => number;
  /** The calls whose caller is `id`, beside a number that counts `known` callees. */
  readonly calls: (id: string, known: number) => CalleeConfidence;
  /** The calls written in `file`. */
  readonly file: (file: string) => CallsConfidence;
}

/** The confidence of every node of `index`. Kept per index: the same index gives the same object. */
// REAL
export function confidenceOf(index: GraphIndex): Confidence {
  const kept = confidenceKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildConfidence(index);
  confidenceKept.set(index, built);
  return built;
}

const confidenceKept = new WeakMap<GraphIndex, Confidence>();

/** One CALL, read once. */
interface Call {
  readonly node: GraphNode;
  readonly file: string | undefined;
  readonly caller: string | undefined;
  readonly state: 'answered' | 'ambiguous' | 'unresolved';
  /** What it names, as `nameKey` gives it; undefined for a call that writes no name. */
  readonly key: string | undefined;
  /** What its edges reach: the `resolved` ones when it has an answer, else the `ambiguous` ones. */
  readonly reaches: ReadonlySet<string>;
}

/** The calls that write one name, in one language family. */
interface SameName {
  readonly unresolved: Call[];
  readonly answered: Call[];
  /** The distinct callers of `unresolved`. */
  readonly callers: Set<string>;
}

const PYTHON = /\.pyi?$/;
const TYPESCRIPT = /\.[cm]?tsx?$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;
/** The files whose `exported` is all that leaves them: a CommonJS file exports by assignment. */
const ES_MODULE = /\.(?:[cm]?tsx?|mjs)$/;
const REST_PARAMETER = /[(,]\s*(?:\.\.\.|\*\*?\w)/;
const BRACKETED = /\{[^{}]*\}|\[[^[\]]*\]/g;

/**
 * Whether a parameter takes any number of arguments: `...rest`, `*args`, `**kwargs`. Not a bare `*`, nor what
 * stands in brackets: the `...rest` of `{ a, ...rest }` takes properties, the one of `[a, ...rest]` items.
 */
function takesAny(signature: string): boolean {
  let outside = signature;
  for (let before = ''; before !== outside;) {
    before = outside;
    outside = before.replace(BRACKETED, '');
  }
  return REST_PARAMETER.test(outside);
}

function nameKey(name: string, file: string | undefined): string {
  if (file === undefined) return ` ${name}`;
  if (PYTHON.test(file)) return `python ${name}`;
  return `${SCRIPT.test(file) ? 'script' : file.slice(file.lastIndexOf('.'))} ${name}`;
}

/** What a call that names `node` has as its key; undefined for a node with no name to call it by. */
function keyOf(node: GraphNode): string | undefined {
  return node.name === undefined || node.data?.['kind'] === 'lambda'
    ? undefined
    : nameKey(node.name, fileOf(node));
}

function readCall(index: GraphIndex, node: GraphNode): Call {
  const sure = new Set<string>();
  const perhaps = new Set<string>();
  let answered = node.data?.['resolution_status'] === 'external';
  let ambiguous = false;
  for (const edge of index.out('CALLS', node.id)) {
    const status = edge.data?.['status'];
    if (status === 'ambiguous') {
      ambiguous = true;
      for (const { id } of candidateDefiners(index, edge)) perhaps.add(id);
    } else if (status === 'resolved' || status === 'external') {
      answered = true;
      for (const { id } of functionDefiners(index, edge, {})) sure.add(id);
    }
  }
  const file = fileOf(node);
  const callee = node.data?.['callee_name'];
  return {
    node,
    file,
    key:
      typeof callee === 'string'
        ? nameKey(callee.slice(callee.lastIndexOf('.') + 1), file)
        : undefined,
    caller: index.out('IN_SCOPE', node.id)[0]?.target,
    state: answered ? 'answered' : ambiguous ? 'ambiguous' : 'unresolved',
    reaches: answered ? sure : perhaps,
  };
}

function shareOf(calls: readonly Call[] = []): CallsConfidence {
  return {
    total: calls.length,
    unresolved: calls.filter((call) => call.state === 'unresolved').length,
    ambiguous: calls.filter((call) => call.state === 'ambiguous').length,
  };
}

/** Whether `call` passes more arguments than the function `node` takes, where the graph can tell. */
function passesTooMany(node: GraphNode, call: Call): boolean {
  const given = call.node.data?.['args_count'];
  const taken = node.data?.['params_count'];
  const signature = node.data?.['signature'];
  return (
    typeof given === 'number' &&
    typeof taken === 'number' &&
    typeof signature === 'string' &&
    given > taken &&
    !takesAny(signature) &&
    call.node.data?.['kind'] !== 'decorator' &&
    call.file !== undefined &&
    (PYTHON.test(call.file) || TYPESCRIPT.test(call.file))
  );
}

function buildConfidence(index: GraphIndex): Confidence {
  const byName = new Map<string, SameName>();
  const byCaller = new Map<string, Call[]>();
  const byFile = new Map<string, Call[]>();
  /** The ambiguous calls that may reach a node, by its id. */
  const mayReach = new Map<string, Call[]>();
  for (const node of uniqueOfType(index, 'CALL')) {
    const call = readCall(index, node);
    if (call.caller !== undefined) pushMap(byCaller, call.caller, call);
    if (call.file !== undefined) pushMap(byFile, call.file, call);
    if (call.state === 'ambiguous') for (const id of call.reaches) pushMap(mayReach, id, call);
    const { key } = call;
    if (key === undefined || call.state === 'ambiguous') continue;
    const same = byName.get(key) ?? { unresolved: [], answered: [], callers: new Set() };
    byName.set(key, same);
    same[call.state].push(call);
    if (call.state === 'unresolved' && call.caller !== undefined) same.callers.add(call.caller);
  }

  /** Every SYMBOL that code reads as a value. */
  const read = new Set<string>();
  for (const type of ['METHOD', 'TYPE_DECL', 'MODULE']) {
    for (const user of uniqueOfType(index, type)) {
      for (const edge of index.out('REFERENCES', user.id)) read.add(edge.target);
    }
  }

  const naming = (node: GraphNode): SameName | undefined => byName.get(keyOf(node) ?? '');

  /** Every name a call could mean something of the workspace by. */
  const names = new Set<string | undefined>();
  for (const type of ['METHOD', 'TYPE_DECL', 'MEMBER']) {
    for (const node of uniqueOfType(index, type)) names.add(keyOf(node));
  }
  names.delete(undefined);

  /** Whether an unresolved call that names `node` could reach it. */
  const reachableBy = (node: GraphNode): ((call: Call) => boolean) => {
    const file = fileOf(node);
    const owner = index.declaredBy(node.id)?.type;
    // Its name reaches as far as its scope does, unless it is written where it is used or handed out.
    const nameOnly =
      node.data?.['inline'] !== true &&
      !index.out('DEFINES', node.id).some((edge) => read.has(edge.target));
    const nested = nameOnly && node.type === 'METHOD' && owner === 'METHOD';
    const unexported =
      nameOnly &&
      owner === 'MODULE' &&
      node.data?.['exported'] === false &&
      file !== undefined &&
      ES_MODULE.test(file);
    return (call) => {
      const bare = call.node.data?.['receiver_text'] === undefined;
      if (nested && !(bare && call.file === file)) return false;
      if (unexported && call.file !== file) return false;
      return node.type !== 'METHOD' || !passesTooMany(node, call);
    };
  };

  return {
    callers: (node, known, counted) => {
      if (node.data?.['kind'] === 'constructor') return undefined;
      const { unresolved = [], answered = [] } = naming(node) ?? {};
      const candidates = unresolved.filter(reachableBy(node));
      const ambiguous = mayReach.get(node.id) ?? [];
      const more = new Set<string>();
      for (const { caller } of [...candidates, ...ambiguous]) {
        if (caller !== undefined && !counted.has(caller)) more.add(caller);
      }
      return {
        known,
        more: more.size,
        named: unresolved.length,
        candidates: candidates.length,
        ambiguous: ambiguous.length,
        resolved: answered.length,
        reach: answered.filter((call) => call.reaches.has(node.id)).length,
      };
    },
    atMost: (node) =>
      node.data?.['kind'] === 'constructor'
        ? 0
        : (naming(node)?.callers.size ?? 0) + (mayReach.get(node.id)?.length ?? 0),
    calls: (id, known) => {
      const own = byCaller.get(id) ?? [];
      const open = own.filter((call) => call.state !== 'answered' && names.has(call.key));
      return { ...shareOf(own), known, more: new Set(open.map((call) => call.key)).size };
    },
    file: (file) => shareOf(byFile.get(file)),
  };
}

/**
 * `confidence` with `low`: `callers` and `calls`, each when its `known / (known + more)` is under `minResolved`.
 * A number of nothing (nothing known and nothing more possible) is not low.
 */
// REAL
export function withLow(
  confidence: Omit<FindingConfidence, 'low'>,
  minResolved: number,
): FindingConfidence {
  const { callers, calls } = confidence;
  const under = ({ known, more } = { known: 0, more: 0 }): boolean =>
    known + more > 0 && known / (known + more) < minResolved;
  const low = [
    ...(under(callers) ? ['callers' as const] : []),
    ...(under(calls) ? ['calls' as const] : []),
  ];
  return { low, ...confidence };
}

/**
 * What to say of a number that counts callers, after the number.
 * - A constructor (undefined): `; calls that construct its class are not counted here`.
 * - The calls that name it: `; no unresolved call names it` (`named` 0), `; no unresolved call that names it
 *   could reach it` (no candidate), `; <n> unresolved calls name it` (every one is a candidate), or
 *   `; <c> of the <n> unresolved calls that name it could reach it`.
 * - Those with several possible targets, when there are any and `countsAmbiguous` is false: `<a> calls with
 *   several possible targets may reach it`, after ` and ` when there are candidates, else after `; `. When it
 *   is true (centrality) the number has their callers already, and nothing is said of them here.
 * - When either said a number: `, from <more> more callers`, or `, adding no caller` for 0.
 * - With a candidate: `; <reach> of <resolved> resolved calls of that name reach it`, or `; no call of that
 *   name is resolved` when `resolved` is 0.
 * One of a thing is written as one: `1 unresolved call names it`, `1 call with ..`, `1 more caller`. The two
 * `<x> of <y>` forms never change.
 */
// REAL
export function callersText(
  callers: CallerConfidence | undefined,
  countsAmbiguous: boolean,
): string {
  if (callers === undefined) return '; calls that construct its class are not counted here';
  const { named, candidates, more, reach, resolved } = callers;
  const ambiguous = countsAmbiguous ? 0 : callers.ambiguous;
  let text = `; ${namingText(named, candidates)}`;
  if (ambiguous > 0) {
    text += `${candidates > 0 ? ' and' : ';'} ${numbered(ambiguous, 'call')} with several possible targets may reach it`;
  }
  if (candidates > 0 || ambiguous > 0) {
    text += more === 0 ? ', adding no caller' : `, from ${numbered(more, 'more caller')}`;
  }
  if (candidates === 0) return text;
  return resolved === 0
    ? `${text}; no call of that name is resolved`
    : `${text}; ${String(reach)} of ${String(resolved)} resolved calls of that name reach it`;
}

function numbered(n: number, one: string): string {
  return `${String(n)} ${one}${n === 1 ? '' : 's'}`;
}

function namingText(named: number, candidates: number): string {
  if (named === 0) return 'no unresolved call names it';
  if (candidates === 0) return 'no unresolved call that names it could reach it';
  if (candidates < named) {
    return `${String(candidates)} of the ${String(named)} unresolved calls that name it could reach it`;
  }
  return `${numbered(named, 'unresolved call')} ${named === 1 ? 'names' : 'name'} it`;
}

/**
 * What to say of a number that counts callees, after the number: `; it makes no call` (total 0), `; all <n> of
 * its calls are resolved`, `; <u> of its <n> calls are unresolved`, `; <a> of its <n> calls have several
 * possible targets`, or both: `; <u> of its <n> calls are unresolved and <a> have several possible targets`.
 * With either, `, with <more> names the workspace has` (`no name` for 0, `1 name`) says how many of the names
 * those calls write could be a callee left out.
 * One is written as one: `1 of its <n> calls is unresolved`, `1 has several possible targets`; and for one
 * call in all: `; its only call is resolved`, `is unresolved` or `has several possible targets`.
 */
// REAL
export function callsText({ total, unresolved, ambiguous, more }: CalleeConfidence): string {
  if (total === 0) return '; it makes no call';
  const open = [
    ...(unresolved > 0 ? [`${unresolved === 1 ? 'is' : 'are'} unresolved`] : []),
    ...(ambiguous > 0 ? [`${ambiguous === 1 ? 'has' : 'have'} several possible targets`] : []),
  ];
  const [first, second] = open;
  if (first === undefined) {
    return total === 1
      ? '; its only call is resolved'
      : `; all ${String(total)} of its calls are resolved`;
  }
  const names = `, with ${more === 0 ? 'no name' : numbered(more, 'name')} the workspace has`;
  if (total === 1) return `; its only call ${first}${names}`;
  const text = `; ${String(unresolved > 0 ? unresolved : ambiguous)} of its ${String(total)} calls ${first}`;
  return `${text}${second === undefined ? '' : ` and ${String(ambiguous)} ${second}`}${names}`;
}
