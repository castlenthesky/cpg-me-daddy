// What ty is shown of a class with a base it knows nothing of (loop 15 decision 715, sprint 15C). ty takes
// such a base for one that may declare anything, so it names no member of the class, its own fields
// included. The SECOND LOOK is at a text without that base, and without every base after it.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionSite, LookupPythonClass, RefSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';
import { UNBOUND } from './ty-search';

type Position = DefinitionSite['position'];

/** What ty says of a base: nothing (`isUnknown`), or where it is defined; `undefined`, outside the workspace. */
export interface BaseAnswer {
  readonly isUnknown: boolean;
  readonly places: readonly (DefinitionSite | undefined)[];
}

/** The bases of the class named at `position` that the second look leaves out, by their index. */
export interface Cut {
  readonly position: Position;
  readonly bases: ReadonlySet<number>;
}

interface Found {
  readonly filePath: WorkspacePath;
  readonly entry: LookupPythonClass;
}

/** How far a class is known: `end`, its first base that is not, and the classes that stand after that one. */
interface Part {
  readonly end: number;
  readonly isWhole: boolean;
  readonly after: ReadonlySet<string>;
}

const keyOf = (filePath: WorkspacePath, { row, column }: Position): string =>
  `${filePath}\0${String(row)}\0${String(column)}`;

/** Bases that declare nothing a program calls by name, and that the bases beside them need. */
const BARE: ReadonlySet<string> = new Set(['Generic', 'Protocol', 'ABC', 'object']);

/** Stands for every class outside the workspace: ty does not say which of them two places are. */
const OUTSIDE = 'outside';

/**
 * The bases of `files` that the second look leaves out, from what `answerOf` says of each base with a `base`
 * site (undefined: ty did not say); none when ty knows every one.
 *
 * Python looks a name up in the bases from left to right, so an unknown base may hide whatever comes after
 * it. In each class the known part ends at the first base that is unknown, or that is not known to have none
 * above it (a call, a splat and a name that is no class statement are not). An unknown base is left out, and
 * so is every base after that place, but `Generic`, `Protocol`, `ABC` and `object` of the library.
 *
 * Python puts a class after every class that is listed before it anywhere (C3), so one that a base left out
 * leads to stands after the unknown one even when an earlier base leads to it too: `class A(Mixin, Unknown,
 * Late)`, `class Mixin(Late)`. The known part then ends before that earlier base. What such a base declares
 * itself is certain, and stays open: a text cannot show it without what is above it.
 */
export function basesToCut(
  files: PythonFiles,
  answerOf: (filePath: WorkspacePath, site: string) => BaseAnswer | undefined,
): ReadonlyMap<WorkspacePath, readonly Cut[]> {
  const classes = new Map(
    [...files].flatMap(([filePath, { pythonClasses }]) =>
      (pythonClasses?.classes ?? []).map(
        (entry) => [keyOf(filePath, entry.position), { filePath, entry }] as const,
      ),
    ),
  );
  const answers = ({ filePath, entry }: Found): readonly (BaseAnswer | undefined)[] =>
    entry.bases.map(({ site }) => (site === undefined ? undefined : answerOf(filePath, site)));
  const isAnyUnknown = [...classes.values()].some((found) =>
    answers(found).some((answer) => answer?.isUnknown === true),
  );
  if (!isAnyUnknown) return new Map();

  const whole = new Map<string, boolean>();
  /** Whether every class above the one at `key` is a class statement or outside, and none is unknown. */
  const isWhole = (key: string): boolean => {
    const known = whole.get(key);
    if (known !== undefined) return known;
    // What a class above itself is, until it is known.
    whole.set(key, false);
    const found = classes.get(key);
    const is = found !== undefined && found.entry.damaged !== true && answers(found).every(isKnown);
    whole.set(key, is);
    return is;
  };
  const isKnown = (answer: BaseAnswer | undefined): boolean =>
    answer !== undefined &&
    !answer.isUnknown &&
    answer.places.length > 0 &&
    answer.places.every(
      (place) => place === undefined || isWhole(keyOf(place.filePath, place.position)),
    );

  /** Whether base `i` of the class is one of BARE, the library's own. */
  const isBare = (found: Found, i: number): boolean => {
    const answer = answers(found)[i];
    return (
      BARE.has(found.entry.bases[i]?.parts?.at(-1) ?? '') &&
      answer?.isUnknown === false &&
      answer.places.every((place) => place === undefined)
    );
  };
  /** The classes that base `i` of the class is. */
  const classesAt = (found: Found, i: number): readonly string[] =>
    isBare(found, i)
      ? []
      : (answers(found)[i]?.places ?? []).map((place) =>
          place === undefined ? OUTSIDE : keyOf(place.filePath, place.position),
        );
  /** The classes base `i` of the class leads to, itself among them, as far as they are known. */
  const above = (found: Found, i: number): ReadonlySet<string> => {
    const reached = new Set(classesAt(found, i));
    for (const key of reached) {
      const next = classes.get(key);
      for (const k of next?.entry.bases.keys() ?? [])
        for (const one of next === undefined ? [] : classesAt(next, k)) reached.add(one);
    }
    return reached;
  };

  const parts = new Map<string, Part>();
  /** Where the known part of the class ends, and the classes that stand after an unknown one in it. */
  const partOf = (key: string, found: Found): Part => {
    const held = parts.get(key);
    if (held !== undefined) return held;
    const said = answers(found);
    const unknown = said.findIndex((answer) => !isKnown(answer));
    let end = unknown === -1 ? said.length : unknown;
    const after = new Set<string>();
    // What a class above itself has after it is nothing, until it is known.
    parts.set(key, { end, isWhole: unknown === -1, after });
    if (unknown === -1) return { end, isWhole: true, after };
    for (const one of classesAt(found, end)) {
      const open = classes.get(one);
      if (open !== undefined) for (const late of partOf(one, open).after) after.add(late);
    }
    const leaves = (i: number): void => above(found, i).forEach((one) => after.add(one));
    for (let i = end + 1; i < said.length; i += 1) leaves(i);
    for (let i = 0; i < end; i += 1) {
      if (![...above(found, i)].some((one) => after.has(one))) continue;
      // Each base from here on is left out, so that the ones before it are looked at again.
      for (let k = i; k < end; k += 1) leaves(k);
      end = i;
      i = -1;
    }
    const part = { end, isWhole: false, after };
    parts.set(key, part);
    return part;
  };

  const cuts = new Map<WorkspacePath, Cut[]>();
  for (const [key, found] of classes) {
    const { end, isWhole: isAllKnown } = partOf(key, found);
    if (isAllKnown) continue;
    const { filePath, entry } = found;
    const said = answers(found);
    const bases = new Set(
      [...said.keys()].filter((i) =>
        i === end ? said[i]?.isUnknown === true || isKnown(said[i]) : i > end && !isBare(found, i),
      ),
    );
    if (bases.size === 0) continue;
    cuts.set(filePath, [...(cuts.get(filePath) ?? []), { position: entry.position, bases }]);
  }
  return cuts;
}

interface Span {
  readonly from: number;
  readonly to: number;
}

const startsOf = (text: string): readonly number[] => {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return starts;
};

/** The end of the string or comment that starts at `at`, else `at`. */
function pastQuoted(text: string, at: number): number {
  const rest = text.slice(at, at + 3);
  if (rest.startsWith('#')) {
    const end = text.indexOf('\n', at);
    return end === -1 ? text.length : end;
  }
  const quote = rest === '"""' || rest === "'''" ? rest : /^["']/.exec(rest)?.[0];
  if (quote === undefined) return at;
  let i = at + quote.length;
  while (i < text.length && !text.startsWith(quote, i)) i += text.charAt(i) === '\\' ? 2 : 1;
  return Math.min(text.length, i + quote.length);
}

/**
 * The base expressions of the class whose name starts at `offset`, each with the comma after it: `from` its
 * first character, `to` past its last, `next` past its comma. Keyword arguments and `**` are left out.
 */
function basesAt(text: string, offset: number): readonly (Span & { readonly next: number })[] {
  const bases: (Span & { next: number })[] = [];
  let depth = 0;
  let isInBases = false;
  let from = -1;
  let to = -1;
  const end = (next: number): void => {
    const argument = from === -1 ? '' : text.slice(from, to);
    if (argument !== '' && !/^(?:\*\*|[\p{ID_Continue}]+\s*=(?!=))/u.test(argument))
      bases.push({ from, to, next });
    from = -1;
  };
  for (let i = offset; i < text.length;) {
    const c = text.charAt(i);
    const past = pastQuoted(text, i);
    if (c !== '#' && isInBases && !/\s/.test(c)) {
      if (depth === 1 && c === ',') end(i + 1);
      else if (depth === 1 && c === ')') {
        end(i);
        return bases;
      } else {
        if (from === -1) from = i;
        to = Math.max(past, i + 1);
      }
    }
    if (past > i) {
      i = past;
      continue;
    }
    if (depth === 0 && c === ':') return bases;
    if ('([{'.includes(c)) {
      isInBases ||= depth === 0 && c === '(';
      depth += 1;
    } else if (')]}'.includes(c)) depth -= 1;
    i += 1;
  }
  return bases;
}

/** `text` with each of `cuts` left out: their characters are spaces, so no other token moves. */
export function withoutBases(text: string, cuts: readonly Cut[]): string {
  const starts = startsOf(text);
  let shown = text;
  for (const { position, bases } of cuts) {
    const all = basesAt(text, (starts[position.row] ?? text.length) + position.column);
    for (const [i, { from, to, next }] of all.entries()) {
      if (!bases.has(i)) continue;
      const blank = (span: Span): void => {
        const hidden = text.slice(span.from, span.to).replace(/[^\r\n]/g, ' ');
        shown = shown.slice(0, span.from) + hidden + shown.slice(span.to);
      };
      blank({ from, to });
      if (next > to && text.charAt(next - 1) === ',') blank({ from: next - 1, to: next });
    }
  }
  return shown;
}

/** Whether the name at `offset` is read of `super()`, which may stand on the line above. */
const readsSuper = (text: string, offset: number): boolean =>
  /(?<![\p{ID_Continue}.])super\(\s*\)\s*\.\s*$/u.test(
    text.slice(Math.max(0, offset - 200), offset),
  );

/** Whether `site` calls `super().m()`, in the `text` of its file. */
export function isSuperCall(
  { computedReceiver, kind, nameParts, position }: RefSite,
  text: string,
): boolean {
  if (kind !== 'call' || computedReceiver !== true || nameParts.length !== 1) return false;
  return readsSuper(text, (startsOf(text)[position.row] ?? text.length) + position.column);
}

/** Where ty is asked what a `super().m()` calls, in the copy of its class. */
export interface SuperAsk {
  /** `m` read of the copy, and of an object of it: a metaclass has the first alone, an object the second. */
  readonly names: readonly [Position, Position];
  /** Each base of the class and the same base of the copy: a name bound again since is another class. */
  readonly bases: readonly (readonly [Position, Position])[];
}

/**
 * `text` with, after its last line, a copy of each module-level class that calls `super().m()`: a class with
 * the same bases and nothing of its own, and `m` read of it. ty gives no definition for `super().m` when `m`
 * is not a plain function (`@contextmanager`); it gives the one the copy inherits, which is what `super()`
 * reaches. Nothing above the copies changes, and no name of the file is bound again.
 */
export function withSupers(
  text: string,
  { pythonClasses, refSites }: PythonFile,
): { readonly text: string; readonly asks: ReadonlyMap<string, SuperAsk> } {
  const starts = startsOf(text);
  const offsetOf = ({ row, column }: Position): number => (starts[row] ?? text.length) + column;
  const calls = new Map<string, RefSite[]>();
  for (const site of refSites) {
    if (site.kind !== 'call' || site.computedReceiver !== true || site.nameParts.length !== 1)
      continue;
    if (readsSuper(text, offsetOf(site.position)))
      calls.set(site.scope, [...(calls.get(site.scope) ?? []), site]);
  }
  const asks = new Map<string, SuperAsk>();
  if (calls.size === 0) return { text, asks };

  let shown = text;
  let row = starts.length;
  /** Adds `line` and gives where it starts. */
  const add = (line: string): ((offset: number) => Position) => {
    const at = row;
    shown += `\n${line}`;
    row += line.split('\n').length;
    return (offset) => {
      const lines = line.slice(0, offset).split('\n');
      return { row: at + lines.length - 1, column: lines.at(-1)?.length ?? 0 };
    };
  };
  const sites = new Map(refSites.map((site) => [site.id, site.position]));
  for (const [n, { bases, container, members, position }] of (
    pythonClasses?.classes ?? []
  ).entries()) {
    const own = members.flatMap(({ node }) => (node === undefined ? [] : (calls.get(node) ?? [])));
    if (container !== 'module' || own.length === 0) continue;
    const name = `${UNBOUND}${String(n)}`;
    let header = `class ${name}(`;
    const read: { readonly from: Position; readonly at: number }[] = [];
    const known = bases.flatMap(({ site }) => sites.get(site ?? '') ?? []);
    for (const { from, to } of basesAt(text, offsetOf(position))) {
      const base = known.find((at) => offsetOf(at) >= from && offsetOf(at) < to);
      if (base !== undefined) read.push({ from: base, at: header.length + offsetOf(base) - from });
      header += `${text.slice(from, to)},`;
    }
    const inHeader = add(`${header}):pass`);
    const copied = read.map(({ from, at }) => [from, inHeader(at)] as const);
    for (const site of own) {
      const [called = ''] = site.nameParts;
      const inLine = add(`${name}.${called};${name}().${called}`);
      const second = name.length * 2 + called.length + 5;
      asks.set(site.id, {
        names: [inLine(name.length + 1), inLine(second)],
        bases: copied,
      });
    }
  }
  return { text: shown, asks };
}
