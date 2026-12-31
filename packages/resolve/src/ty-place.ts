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
import { keptLocations, missOf, type PlaceContext, type PlaceSources } from './lsp/link';
import { isModuleTarget } from './python-path';
import { ambiguous, oneTarget, unresolved } from './resolution';
import type { SuperAsk } from './ty-bases';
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
function typesOf(hover: unknown): readonly string[] {
  const contents = isRecord(hover) ? hover['contents'] : undefined;
  const value = isRecord(contents) ? contents['value'] : undefined;
  if (typeof value !== 'string') return [];
  const type = value.split('\n---')[0]?.trim() ?? '';
  return /^(?:def|bound method) /.test(type) ? [type] : membersOf(type);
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

const nameOf = ({ target }: Definer): string | undefined =>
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

/** SEAT. The answer of a `super().m()` that ty names nothing for, from the copy of its class (`withSupers`). */
export async function placeSuper(
  ref: RefSite,
  _ask: SuperAsk,
  ctx: PlaceContext,
  _sources: PlaceSources,
): Promise<Resolution> {
  return missOf(ref, ctx);
}

/** SEAT. `answer`, of the second look, when ty knows all of what the site's member is: never yet. */
export async function placeKnown(
  ref: RefSite,
  _answer: Resolution,
  ctx: PlaceContext,
  _sources: PlaceSources,
): Promise<Resolution> {
  return missOf(ref, ctx);
}
