// Which definers a ty answer reaches (loop 15 decisions 679 and 682 to 684). ty's definition of a called name
// is the name's own declaration and what is behind it: the functions its value may be.
import { isRecord } from '@cpg/model';
import type {
  DefinitionLookup,
  DefinitionSite,
  RefSite,
  Resolution,
  ResolutionTarget,
} from './contract';
import {
  keptLocations,
  missOf,
  parseLocations,
  type PlaceContext,
  type PlaceSources,
} from './lsp/link';
import { isModuleTarget } from './python-path';
import { ambiguous, oneTarget, unresolved } from './resolution';
import { isSuperCall, type SuperAsk } from './ty-bases';
import type { Misread } from './ty-search';
import { answerOfUse } from './uses';

/** What a value that can be called is; `own class`: the class a method's `cls` holds (`type[Self@make]`). */
type Callable = 'function' | 'class' | 'own class' | 'object';

interface Definer {
  readonly target: ResolutionTarget;
  readonly definition: DefinitionSite;
}

const NAME = /^(?!(?:Unknown|Any|None|Never)$)[\w.]+(?:\[.*\])?$/s;

/** `text` cut at each ` | ` outside brackets. */
function membersOf(text: string): string[] {
  const members: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (depth === 0 && text.startsWith(' | ', i)) {
      members.push(text.slice(from, i));
      from = i + 3;
    }
  }
  return [...members, text.slice(from)].map((member) => member.trim());
}

/** What one member of a printed type is, or undefined when it is nothing a definer can be named for. */
function callablesIn(member: string): readonly Callable[] | undefined {
  // A function stands in brackets inside a union, and alone without them: its own `-> A | B` is not one.
  if (/^\(?(?:def|bound method) /.test(member)) return ['function'];
  if (/^(?:<class '[^']+'>$|class [\w.]+[([])/.test(member)) return ['class'];
  const held = /^type\[(.*)\]$/s.exec(member)?.[1];
  if (held === undefined) return NAME.test(member) ? ['object'] : undefined;
  if (/^[\w.]+@[\w.]+$/.test(held)) return ['own class'];
  const classes = membersOf(held);
  return classes.every((name) => NAME.test(name)) ? classes.map(() => 'class') : undefined;
}

/** The members of the type a hover prints; none when it prints none. */
export function typesOf(hover: unknown): readonly string[] {
  const contents = isRecord(hover) ? hover['contents'] : undefined;
  const value = isRecord(contents) ? contents['value'] : undefined;
  if (typeof value !== 'string') return [];
  const type = value.split('\n---')[0]?.trim() ?? '';
  return /^(?:def|bound method) /.test(type) ? [type] : membersOf(type);
}

/**
 * Whether ty knows the thing at a hover in part only: `Unknown | (def go())`, one of several things it may
 * be, or `(def go()) & Unknown`, which a base ty knows nothing of may hide. What a function returns is not
 * looked at.
 */
const isKnownInPart = (types: readonly string[]): boolean =>
  (types.length > 1 && types.some((type) => type === 'Unknown' || type === 'Any')) ||
  types
    .map((type) => /^\((.*)\)$/s.exec(type)?.[1] ?? type)
    .some((type) => /& (?:Unknown|Any)$/.test(type) && !/^(?:def|bound method) /.test(type));

/** Whether these types leave open what the thing is. */
const isDoubtful = (types: readonly string[]): boolean =>
  types.join('') === '' || types.join() === 'Unknown' || isKnownInPart(types);

/**
 * The types that take in what stands beside them: `Unknown | Unknown` prints as `Unknown`, and `Unknown |
 * object` as `object`. A member of one of these says nothing of what it is read of.
 */
const COVERING: ReadonlySet<string> = new Set(['Unknown', 'Any', 'object']);

/** Where the name stands that the site's member is read of: `part` of `self.part.go`; undefined for none. */
function receiverOf(
  { computedReceiver, position }: RefSite,
  text: string | undefined,
): DefinitionSite['position'] | undefined {
  if (computedReceiver === true || text === undefined) return undefined;
  const lines = text.split('\n').slice(0, position.row + 1);
  lines.push((lines.pop() ?? '').slice(0, position.column));
  // The dot, or the name, may stand on a line above.
  for (let row = lines.length - 1, after = ''; row >= 0; row -= 1) {
    const line = `${lines[row] ?? ''}${after}`;
    const name = /([\p{ID_Continue}]+)\s*\.\s*$/u.exec(line);
    if (name !== null) return { row, column: name.index };
    if (!/^\s*\.?\s*$/.test(line)) return undefined;
    after = ` ${line.trim()}`;
  }
  return undefined;
}

/**
 * What the value at a hover is, one entry per member of its type, or undefined when any member is
 * something else: `Unknown`, `Any`, a bare signature, a lambda, None. ty's definition of a variable
 * leaves out the members it has no name for; its hover prints them all.
 */
function callablesOf(hover: unknown): readonly Callable[] | undefined {
  const kinds = typesOf(hover).map(callablesIn);
  return kinds.length > 0 && kinds.every((kind) => kind !== undefined) ? kinds.flat() : undefined;
}

const nameOf = ({ target }: Pick<Definer, 'target'>): string | undefined =>
  /([^/#.`()]+)(?:\(\)\.|#|\.)$/.exec(target.fqn)?.[1];
const isFunction = ({ target }: Definer): boolean => target.fqn.endsWith('().');
const isClass = ({ target }: Definer): boolean => target.fqn.endsWith('#');
const isCall = ({ target }: Definer): boolean => target.fqn.endsWith('#__call__().');
const isField = (definer: Definer): boolean => !isFunction(definer) && !isClass(definer);

/** The definers at the kept locations, each once, and whether a location has none (a variable). */
function definersAt(kept: readonly DefinitionSite[], ctx: PlaceContext) {
  const definers = new Map<string, Definer>();
  let isVariable = false;
  for (const definition of kept) {
    const { filePath, position } = definition;
    const fqn = ctx.symbolAt(filePath, position.row, position.column);
    if (fqn === undefined) isVariable = true;
    else if (!definers.has(fqn)) definers.set(fqn, { target: { fqn, filePath }, definition });
  }
  return { definers: [...definers.values()], isVariable };
}

/** The class whose method holds the site and calls its own receiver, `cls(...)`. */
function ownClass(
  { filePath, scope, nameParts }: RefSite,
  definitions: DefinitionLookup,
): Definer[] {
  const classes = definitions.pythonClasses?.(filePath)?.classes ?? [];
  return classes.flatMap(({ damaged, typeFqn, position, members }) =>
    damaged !== true &&
    typeFqn !== undefined &&
    members.some(
      ({ node, captures, receiver }) =>
        receiver === nameParts[0] && (node === scope || captures?.includes(scope) === true),
    )
      ? [{ target: { fqn: typeFqn, filePath }, definition: { filePath, position } }]
      : [],
  );
}

/**
 * What a called variable reaches: `behind`, or the classes it holds, when its type names every one of
 * them and nothing else; else nothing. A class is answered itself, as python-path answers a direct call
 * of it, not the `__init__` ty names, which a base may declare.
 */
async function ofVariable(
  ref: RefSite,
  behind: readonly Definer[],
  ctx: PlaceContext,
  { definitions, ask }: PlaceSources,
): Promise<readonly Definer[]> {
  const values = callablesOf(await ask('textDocument/hover'));
  if (values === undefined) return [];
  if (values.join() === 'own class') return ownClass(ref, definitions);
  if (values.every((value) => value === 'class')) {
    const placed = await keptLocations(ref, await ask('textDocument/typeDefinition'), ctx);
    const { definers, isVariable } = definersAt(placed.kept ?? [], ctx);
    const named = !isVariable && definers.every(isClass) && definers.length === values.length;
    return named ? definers : [];
  }
  const kinds = behind.map((definer) =>
    isCall(definer) ? 'object' : isFunction(definer) ? 'function' : 'class',
  );
  const same = !values.includes('class') && kinds.toSorted().join() === values.toSorted().join();
  return same ? behind : [];
}

/**
 * Of several definers of a called name, those that carry it: a decorated def over its wrapper, a class
 * over its `__init__`, a property's getter over the `__call__` of what it gives (both run; the getter is
 * the name written). A field that holds one object with a `__call__` is that `__call__`. Several left are
 * a union's members, and all stay.
 */
async function ofName(
  ref: RefSite,
  definers: readonly Definer[],
  { ask }: PlaceSources,
): Promise<readonly Definer[]> {
  const own = definers.filter((definer) => nameOf(definer) === ref.nameParts.at(-1));
  if (own.length === 0 || own.length === definers.length) return definers;
  const behind = definers.filter((definer) => !own.includes(definer));
  if (own.every(isField) && behind.length === 1 && behind.every(isCall)) {
    if (callablesOf(await ask('textDocument/hover'))?.join() === 'object') return behind;
  }
  return own;
}

/** The answer of an ok definition result of ty's. */
export async function placeTy(
  ref: RefSite,
  result: unknown,
  ctx: PlaceContext,
  sources: PlaceSources,
): Promise<Resolution> {
  const placed = await keptLocations(ref, result, ctx);
  if (placed.kept === undefined) return placed.answer;
  const { definers, isVariable } = definersAt(placed.kept, ctx);
  if (definers.some(({ target }) => isModuleTarget(target)))
    return ref.kind === 'import'
      ? unresolved(ref, ctx.resolvedBy, 'module-binding')
      : missOf(ref, ctx);
  if (isVariable && ref.kind !== 'call') return missOf(ref, ctx);
  const [first, ...others] = isVariable
    ? await ofVariable(ref, definers, ctx, sources)
    : ref.kind === 'call'
      ? await ofName(ref, definers, sources)
      : definers;
  if (first === undefined) return missOf(ref, ctx);
  const answer = ambiguous(
    ref,
    ctx.resolvedBy,
    first.target,
    others.map(({ target }) => target),
  );
  return answerOfUse(
    ref,
    oneTarget({ ...answer, definition: first.definition }),
    sources.definitions,
  );
}

/** The names of what an answer's locations define; undefined for a location that defines nothing. */
async function namesAt(ref: RefSite, result: unknown, ctx: PlaceContext) {
  const { kept = [] } = await keptLocations(ref, result, ctx);
  const { definers, isVariable } = definersAt(kept, ctx);
  return [...definers.map(nameOf), ...(isVariable ? [undefined] : [])];
}

/**
 * Whether ty answers a `super().m()` with things of the workspace that are all named something else: the
 * wrapper that a decorator puts in m's place, or what a field m was given. The answer is m, as it is for
 * every other call (`ofName`; decisions 684, 597 and 708), and ty names m on the copy of the class.
 */
export async function isBehindSuper(
  ref: RefSite,
  result: unknown,
  ctx: PlaceContext,
  { text }: PlaceSources,
): Promise<boolean> {
  if (ref.kind !== 'call' || ref.computedReceiver !== true || text === undefined) return false;
  const names = await namesAt(ref, result, ctx);
  return names.length > 0 && !names.includes(ref.nameParts[0]) && isSuperCall(ref, text);
}

/**
 * An `__init__` as a dataclass generates it, by its fields: `(x: int) -> None`. A def prints as one, `bound
 * method K.__init__(…)`, and one under a decorator with no types as `(...) -> Unknown`.
 */
const GENERATED = /^\((?!\.\.\.\)).*\) -> None$/s;

/**
 * The answer of a `super().m`, called or read, that ty names nothing for, from the copy of its class
 * (`withSupers`): what `m` is there, when it is the same thing on the copy and on an object of it, a
 * function, and the copy's bases are the class's own. ty prints `& Unknown` on a member that a base it knows
 * nothing of may hide, and `Unknown` alone when it cannot tell: neither is an answer. Nor is an `__init__`
 * that a class on the way generates: ty names the written one above it for that. `isBehind`: ty named what
 * stands behind m (`isBehindSuper`), so the copy has to name m, a def or a field, and is read as every call
 * is.
 */
export async function placeSuper(
  ref: RefSite,
  { bases, names }: SuperAsk,
  ctx: PlaceContext,
  sources: PlaceSources,
  isBehind = false,
): Promise<Resolution> {
  const lost = unresolved(ref, ctx.resolvedBy, 'provider-error');
  // A property prints as what it gives, which may be unknown; on the class it prints as the property.
  let hover = await sources.ask('textDocument/hover', names[ref.kind === 'reference' ? 0 : 1]);
  if (isBehind && hover !== undefined && isDoubtful(typesOf(hover)))
    hover = await sources.ask('textDocument/hover', names[0]);
  if (hover === undefined) return lost;
  const types = typesOf(hover);
  if (isDoubtful(types)) return missOf(ref, ctx);
  if (ref.nameParts[0] === '__init__' && types.every((type) => GENERATED.test(type)))
    return missOf(ref, ctx);
  const pairs = await Promise.all(
    [names, ...bases].map((pair) =>
      Promise.all(pair.map((position) => sources.ask('textDocument/definition', position))),
    ),
  );
  if (pairs.flat().includes(undefined)) return lost;
  const areSame = pairs.every((pair) => {
    const [one, other] = pair.map((result) => JSON.stringify(parseLocations(result)));
    return one !== '[]' && one === other;
  });
  if (!areSame) return missOf(ref, ctx);
  const answer = await placeTy(ref, pairs[0]?.[0], ctx, sources);
  if (answer.status === 'external') return answer;
  const targets = [answer.target, ...(answer.candidates ?? [])];
  const isMeant = isBehind
    ? (await namesAt(ref, pairs[0]?.[0], ctx)).includes(ref.nameParts[0])
    : targets.every((target) => target?.fqn.endsWith('().') === true);
  return isMeant ? answer : missOf(ref, ctx);
}

/**
 * `answer`, of the second look, when ty knows all of what the site's member is (loop 15 decision 715: strict
 * for a link that ty, shown the whole class, does not give). One known in part is no answer: in `self.x =
 * given`, then `self.x = Value()`, `self.x.go()` may be any `go`. So is one ty gives no type for; that it did
 * not answer is said. A type that would cover such a doubt (COVERING) is looked behind: at the name the
 * member is read of, and with none there (`f().go`) nothing is known.
 */
export async function placeKnown(
  ref: RefSite,
  answer: Resolution,
  ctx: PlaceContext,
  { ask, text }: PlaceSources,
): Promise<Resolution> {
  if (answer.status === 'unresolved') return answer;
  const lost = unresolved(ref, ctx.resolvedBy, 'provider-error');
  const hover = await ask('textDocument/hover');
  if (hover === undefined) return lost;
  const types = typesOf(hover);
  if (types.join('') === '' || isKnownInPart(types)) return missOf(ref, ctx);
  if (!types.some((type) => COVERING.has(type))) return answer;
  const receiver = receiverOf(ref, text);
  if (receiver === undefined) return missOf(ref, ctx);
  const behind = await ask('textDocument/hover', receiver);
  if (behind === undefined) return lost;
  const owner = typesOf(behind);
  const isKnown =
    owner.join('') !== '' && !owner.some((type) => COVERING.has(type)) && !isKnownInPart(owner);
  return isKnown ? answer : missOf(ref, ctx);
}

/**
 * `placeTy` in a file ty was not shown whole. A name one of `wildcards` declares is that wildcard's, so no
 * builtin or outer definition answers it.
 *
 * With `try: from m import C` hidden, `except ImportError: class C` is the only half of `C` ty still knows.
 * Which half runs depends on whether `m` can be imported, and cpg hid `m` because ty and python-path do not
 * agree on what it is: so neither half is linked. The visible one alone would look like the whole answer.
 */
export async function placeBlanked(
  ref: RefSite,
  result: unknown,
  ctx: PlaceContext,
  sources: PlaceSources,
  { modules, wildcards }: Misread,
): Promise<Resolution> {
  const { definitions } = sources;
  const [name = ''] = ref.nameParts;
  const isHidden =
    ref.computedReceiver !== true &&
    wildcards.some(
      (file) =>
        ['().', '#', '.'].some((end) => definitions.hasSymbol(`\`${file}\`/${name}${end}`)) ||
        (definitions.importBindings(file) ?? []).some(({ local }) => local === name),
    );
  if (isHidden) return missOf(ref, ctx);
  const answer = await placeTy(ref, result, ctx, sources);
  // That branch's definitions are this file's, under the name the hidden import binds.
  const outer = /`\/([^#.(]+)/.exec(answer.target?.fqn ?? '')?.[1];
  const isBranch =
    answer.target?.filePath === ref.filePath &&
    (definitions.importBindings(ref.filePath) ?? []).some(
      ({ module, relativeDepth, local }) =>
        local === outer && modules.has('.'.repeat(relativeDepth) + module),
    );
  if (!isBranch) return answer;
  const types = typesOf(await sources.ask('textDocument/hover'));
  return types.length > 1 && types.includes('Unknown') ? missOf(ref, ctx) : answer;
}

/**
 * `result` without the bindings of the site's name that no run has got to at the site, when order decides
 * (RefSite.reaches): ty names every binding of a scope, wherever it stands. With none left, what ty says of
 * the imports the name can reach. Where the name may also be a loop variable or the like, its type at the
 * site decides: nothing of the name itself stays. A name that can reach nothing, as after a `del`, is not
 * there: nothing stays, not even what an import gave it under another name.
 */
export async function withinReach(
  { filePath, nameParts, reaches }: RefSite,
  result: unknown,
  { canonical, symbolAt }: PlaceContext,
  { ask }: PlaceSources,
): Promise<unknown> {
  const locations =
    reaches === undefined || nameParts.length > 1 ? undefined : parseLocations(result);
  if (reaches === undefined || !locations?.length) return result;
  if (reaches.length === 0) return [];
  const isTold = reaches.every(({ fqn, binding, builtin }) => fqn ?? binding ?? builtin);
  const left: unknown[] = [];
  for (const [i, { uri, position }] of locations.entries()) {
    const { row, column } = position;
    const file = await canonical(uri);
    const fqn = file && symbolAt(file, row, column);
    const isReached =
      fqn === undefined ||
      nameOf({ target: { fqn } }) !== nameParts[0] ||
      (isTold &&
        (file !== filePath ||
          reaches.some(({ position: at }) => at?.row === row && at.column === column)));
    if (isReached) left.push(Array.isArray(result) ? result[i] : result);
  }
  if (left.length > 0 || !isTold) return left;
  for (const { binding, position } of reaches) {
    const behind = binding && (await ask('textDocument/definition', position));
    left.push(...(Array.isArray(behind) ? behind : [behind ?? []]).flat());
  }
  return left;
}
