// Rule 5e: a call of a name read from an object of the workspace, and the values it is followed through: an
// object's own entries, a field's, one `new`'s instance, and what a constructor is given.
import type { LookupTypeMember, RefSite, Resolution } from '../contract';
import { unresolved } from '../resolution';
import { type ClassRef, givenTo } from '../ts-constructors';
import { eachOf, memberAnswer, readAnswer, unlessReplaced } from './answers';
import { constructorAsks, copyAsks } from './asks';
import { classMemberAnswer, lacks } from './class-members';
import { type Resolving, RESOLVER_ID } from './context';
import { Copies, type Holder } from './copies';
import { isCertain, isObject, isOpen, untold } from './members';
import { resolveName } from './module-names';
import { namedAnswer } from './names';
import { type FieldValues, MAX_CALL_RESULT_HOPS, REPEATED, type Walk } from './walk';

/**
 * REAL (BMO-263): rule 5e, for a site whose last name part is read from `owner`.
 *
 * 5e. Checked first, before rules 5c and 1 (BMO-263, controller decision 514): a `call` site carrying
 *    `receiverObject` O (the extractor's: the object, function, class or module its last name part N is
 *    read from). The answer is final.
 *    - O ends `#` (a class): rule 5b's `this` form answers for the type O, its written names included;
 *      with `receiverStatic`, from its static members alone (`C.N()`: BMO-269, decision 522).
 *    - A `this.N()` is unresolved `receiver-unknown` when `typeMembers('*', N)` holds an entry whose `type`
 *      is not O (one that is O is O's own N: loop 13, sprint 13P), or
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
 *    An object whose prototype chain holds O and stores its own N is not followed, as an override of a
 *    class's method is not (rule 5b). An entry `*` that tells its value is one more answer beside O's own N
 *    (`O[k] = v`: loop 13 decision 580). Known limits: `O[k] = v` with v not told (decision 514g), a write to
 *    O.N through an import of another file (it refuses `this.N()` alone), and a copy of O that its file reaches
 *    by a bare specifier (an alias, a workspace package) or through another module's re-export.
 */
export function objectMember(ctx: Resolving, ref: RefSite, owner: string): Resolution {
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const name = ref.nameParts.at(-1);
  if (name === undefined) return refused;
  if (owner.endsWith('#')) return classMemberAnswer(ctx, ref, owner, name);
  if (ref.nameParts[0] === 'this' && isCopied(ctx, ref, owner, name)) return refused;
  const walk = { ref, isBefore: ref.beforeCopies === true };
  return objectAnswer(ctx, walk, owner, [name], ref.receiverStatic === true);
}

/**
 * Whether a function around the call `this.N()` may run with another `this` than the OBJECT `owner`; with none,
 * than those the file of the call tells.
 */
function isCopied(
  { definitions }: Resolving,
  ref: RefSite,
  owner: string | undefined,
  name: string,
): boolean {
  const own = `./${ref.filePath.replace(/\.[cm]?[jt]sx?$/, '')}`;
  const spelled = [name, own, ...(own.endsWith('/index') ? [own.slice(0, -'/index'.length)] : [])];
  const isOwn = ({ type, name: n, certain, filePath }: LookupTypeMember): boolean =>
    owner === undefined
      ? n === name && certain === true && filePath === ref.filePath
      : type === owner;
  return spelled.some((n) => definitions.typeMembers?.('*', n).some((m) => !isOwn(m)) === true);
}

/**
 * What a call of `names`, read one after the other from the object `owner` (its prototype unless
 * `isStatic`), runs: what each object the first name may be found on holds (copies.ts). An object that is
 * being read for this answer already adds nothing to it.
 *
 * - A T ending `.` in rule 5b is such an object O: each name of `receiverPath`, then N, is read from its
 *   own entries. Where O was read from a field or a parameter, `typeMembers('*', name)`, and for a name
 *   before N `typeMembers('*=', name)`, refuses as it does for a field, but for an entry that is `certain`:
 *   the objects that were given the name list it themselves (decision 530).
 */
export function objectAnswer(
  ctx: Resolving,
  walk: Walk,
  owner: string,
  names: readonly string[],
  isStatic = true,
): Resolution {
  const { definitions } = ctx;
  const { ref, isBefore = false, ...rest } = walk;
  const [name = ''] = names;
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  if (walk.isReached === true && isOpen(definitions, name, names.length > 1)) return refused;
  const copies = (ctx.copies ??= new Copies(copyAsks(ctx, ref)));
  const answers = copies.reading([owner, String(isStatic), ...names].join('\n'), () =>
    copies
      .holdersOf(owner, name, { isStatic, isBefore, isCall: names.length === 1 })
      .flatMap((holder) =>
        holder === 'untold' ? [refused] : heldAnswers(ctx, { ...rest, ref }, holder, names),
      ),
  );
  if (answers === undefined) REPEATED.add(refused);
  return answers === undefined ? refused : eachOf(ref, answers);
}

/** What a call of `names`, read from what `holder` itself holds, runs. */
function heldAnswers(
  ctx: Resolving,
  walk: Walk,
  holder: Holder,
  names: readonly string[],
): readonly Resolution[] {
  const { ref } = walk;
  const [name = '', ...rest] = names;
  if ('file' in holder) {
    const answer = readAnswer(ref, resolveName(ctx, holder.file, name, ref, 0));
    return [
      answer.target === undefined ? unresolved(ref, RESOLVER_ID, 'receiver-unknown') : answer,
    ];
  }
  const { owner, entries } = holder;
  if (rest.length > 0) {
    const values = entries.map((entry) => ({ entry, owner }));
    return [fieldAnswer(ctx, walk, name, { values, owners: new Map([[owner, true]]) }, rest)];
  }
  return entries
    .filter((entry) => !isObject(entry))
    .map((entry) => valueAnswer(ctx, { ...walk, self: undefined }, entry, rest));
}

/**
 * What a call of `rest`, read from the value `entry` holds, runs; of the value itself when empty.
 *
 * - (BMO-272, decision 528) Each entry is answered by its VALUE, read in the file that lists it: an `fqn`
 *   as rule 5e answers it; `named`, what a call of the name `type`, with `path` read from it, written in that file
 *   gets; else N read from `type` through `path`, as rule 5b reads a `receiverPath`. An object or an
 *   instance itself is no function: an object beside a function is passed over, an instance refuses. Of
 *   several values each is answered, as of several classes (rule 5b). More than 5 values in turn refuse.
 */
function valueAnswer(
  ctx: Resolving,
  from: Walk,
  entry: LookupTypeMember,
  rest: readonly string[],
): Resolution {
  const { ref, hops = 0 } = from;
  const walk = { ...from, hops: hops + 1, isThis: entry.open === true };
  const { fqn, filePath, type, path = [], named } = entry;
  const steps = [...path, ...rest];
  const last = steps.at(-1);
  if (hops <= MAX_CALL_RESULT_HOPS) {
    if (fqn !== undefined && last === undefined) {
      return memberAnswer(ctx, ref, [entry], entry.static);
    }
    // A function is an object too.
    if (fqn?.endsWith('().') === true)
      return objectAnswer(ctx, { ...walk, isReached: true }, fqn, steps);
    if (type !== undefined && named === true) {
      return namedAnswer(ctx, walk, filePath, [type, ...steps].join('.'));
    }
    // An object, and an instance of a class, is no function.
    if (type !== undefined && last !== undefined) {
      const before = steps.slice(0, -1);
      return ctx.answers.typedAnswer(ctx, filePath, ref, type, last, before, walk);
    }
  }
  return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
}

/** What a call of `names`, read from what the field `field` holds, runs. */
export function fieldAnswer(
  ctx: Resolving,
  walk: Walk,
  field: string,
  { values, owners }: FieldValues,
  names: readonly string[],
): Resolution {
  const { definitions } = ctx;
  const { ref } = walk;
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
    (lacks(ctx, ref, entry, names) ||
      (entry.settled === true &&
        own.some((one) => one.owner === owner && one.entry.certain === true)));
  const answer = eachOf(ref, [
    ...values
      .filter((value) => !isHidden(value))
      .map(({ entry, self }) => valueAnswer(ctx, { ...walk, self }, entry, names)),
    ...own.map(({ entry }) => valueAnswer(ctx, { ...walk, self: undefined }, entry, rest)),
  ]);
  const isGiven =
    [...owners.keys()].some((owner) => entriesOf(owner, '()').length > 0) &&
    isOpen(definitions, name, rest.length > 0);
  const isWritten = walk.isReached === true && entriesOf('*=', `.${name}`).length > 0;
  return unlessReplaced(ref, answer, isGiven || isWritten);
}

/**
 * What a call of `names`, read from the object of one `new` that the file writes names on, runs; or from what
 * `this` may be, where `owner` has several entries under '' (javascript-receivers.ts, THIS): what each gives, and
 * what is written there. One that refuses refuses all. An `open` one is an instance of its class or of one below.
 */
export function instanceAnswer(
  ctx: Resolving,
  walk: Walk,
  owner: string,
  names: readonly string[],
): Resolution {
  const { definitions } = ctx;
  const { ref } = walk;
  const [name = '', ...rest] = names;
  const entriesOf = (n: string): readonly LookupTypeMember[] =>
    definitions.typeMembers?.(owner, n) ?? [];
  const made = entriesOf('');
  if (made.length === 0) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const own = [...entriesOf(name), ...entriesOf('*')];
  const isReplaced = (one: LookupTypeMember): boolean =>
    isCertain(own) || (own.length > 0 && one.open !== true && lacks(ctx, ref, one, names));
  const ofMade = (one: LookupTypeMember): Resolution =>
    one.open === true && one.type !== undefined
      ? classMemberAnswer(ctx, ref, one.type, name, one.static)
      : valueAnswer(ctx, walk, one, names);
  const answer = eachOf(ref, [
    ...made.filter((one) => !isReplaced(one)).map(ofMade),
    ...own.map((entry) => valueAnswer(ctx, { ...walk, self: undefined }, entry, rest)),
  ]);
  const isGiven =
    made.some((one) => one.settled !== true) && isOpen(definitions, name, rest.length > 0);
  const isTaken = made.some(isObject) && isCopied(ctx, ref, undefined, name);
  return unlessReplaced(ref, answer, isGiven || isTaken);
}

/**
 * What a call of `names`, read from what `cls`'s constructor is given at place `index`, runs.
 *
 * - a first name `(i)` of `receiverPath` (BMO-272, decision 530): the parameter at place i of the
 *   constructor of T, a class of F. The names after it are read from each value of GIVEN(T, i)
 *   (ts-constructors.ts), as from a field's; a field value whose `path` begins so is read alike.
 *   Unresolved `receiver-unknown` when GIVEN has no answer, holds nothing, or one value has no target. A
 *   constructor that gives the parameter back to itself adds nothing.
 */
export function givenAnswer(
  ctx: Resolving,
  from: Walk,
  cls: ClassRef,
  index: number,
  names: readonly string[],
): Resolution {
  const { definitions } = ctx;
  const { ref, self, met = new Set() } = from;
  const refused = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const key = [self?.fqn, cls.fqn, index, ...names].join('\n');
  if (met.has(key)) {
    REPEATED.add(refused);
    return refused;
  }
  met.add(key);
  const [name] = names;
  if (name !== undefined && isOpen(definitions, name, names.length > 1)) return refused;
  ctx.asks ??= constructorAsks(ctx, ref);
  const given = givenTo(ctx.asks, cls, index, self, self?.field);
  if (given === undefined) return refused;
  if (given.length === 0) REPEATED.add(refused);
  return given.length === 0
    ? refused
    : eachOf(
        ref,
        given.map(({ entry: { by: _, ...entry }, isPassed }) =>
          valueAnswer(
            ctx,
            { ...from, isReached: true, met, self: isPassed ? self : undefined },
            entry,
            names,
          ),
        ),
      );
}
