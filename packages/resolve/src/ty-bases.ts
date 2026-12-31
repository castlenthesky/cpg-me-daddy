// What ty is shown of a class with a base it knows nothing of (loop 15 decision 715, sprint 15C). ty takes
// such a base for one that may declare anything, so it names no member of the class, its own fields
// included. The SECOND LOOK is at a text without that base, and without every base after it.
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionSite, LookupPythonBase, LookupPythonClass, RefSite } from './contract';
import type { PythonFile, PythonFiles } from './python-scripts';
import { UNBOUND } from './ty-search';

type Position = DefinitionSite['position'];

/** What ty says of a base: nothing (`isUnknown`), or where it is defined; `undefined`, outside the workspace. */
export interface BaseAnswer {
  readonly isUnknown: boolean;
  readonly places: readonly (DefinitionSite | undefined)[];
}

/** What the second look leaves out of the class named at `position`. */
export interface Cut {
  readonly position: Position;
  /** Its bases, by their index. */
  readonly bases: ReadonlySet<number>;
  /** The names it declares that ty must not see (`isRestingOnNone`). */
  readonly names?: readonly string[];
}

interface Found {
  readonly filePath: WorkspacePath;
  readonly entry: LookupPythonClass;
}

/** Python's order of the classes a name is looked up in, as far as it is certain. */
interface Order {
  readonly list: readonly string[];
  /** Those of `list` with no class of the library before them, which the unknown base may lead to too. */
  readonly clear: ReadonlySet<string>;
  /** Whether something unknown comes next, and then what may stand after it. */
  readonly isOpen: boolean;
  readonly rest: ReadonlySet<string>;
  readonly hasOutside: boolean;
}

/** What a class is above: Python's order, and the order in the second look, whose bases start at `cut`. */
interface Known {
  readonly python: Order;
  readonly shown: Order;
  readonly cut: number;
}

const keyOf = (filePath: WorkspacePath, { row, column }: Position): string =>
  `${filePath}\0${String(row)}\0${String(column)}`;

/** Bases that declare nothing a program calls by name, and that the bases beside them need. */
const BARE: ReadonlySet<string> = new Set(['Generic', 'Protocol', 'ABC', 'object']);

/** `k.__radd__`, which `a + k` runs only when `a` has no `__add__`. */
const REFLECTED =
  /^__r(?:add|sub|mul|matmul|truediv|floordiv|mod|divmod|pow|lshift|rshift|and|xor|or)__$/;

/**
 * Whether Python runs the method `name` only because a name is nowhere above the class: `__getattr__` for a
 * name that is absent, `__getitem__` in a loop when there is no `__iter__`. An unknown base may have that
 * name, and ty, shown the class without the base, would take it for absent. `all`: every name the class has.
 */
const isRestingOnNone = (name: string, all: ReadonlySet<string>): boolean =>
  name === '__getattr__' ||
  name === '__getattribute__' ||
  (name === '__getitem__' && !all.has('__iter__'));

/** Stands for every class outside the workspace: ty does not say which of them two places are. */
const OUTSIDE = 'outside';
/** Stands for any class of the workspace: what a call gave is, or leads to, one that nothing names. */
const ANY = 'any';

const orderOf = (over: Partial<Order>): Order => ({
  list: [],
  clear: new Set(),
  isOpen: false,
  rest: new Set(),
  hasOutside: false,
  ...over,
});

/**
 * The order (C3) of the class `key` whose bases, one after another, are `bases`: `own`, the class itself,
 * undefined for one that is no class statement of the workspace. It ends where something unknown may come
 * next: at an open base whose known part is used up, and before a class that may stand after such a base.
 */
function merged(
  key: string,
  bases: readonly { readonly own: string | undefined; readonly order: Order }[],
): Order {
  const owns = bases.map(({ own }, i) => own ?? `?${String(i)}`);
  const orders = bases.map(({ order }) => order);
  // Each base's own order, and last the bases as they are listed.
  const left = [...orders.map(({ list }, i) => (list.length > 0 ? list : [owns[i] ?? ''])), owns];
  const open = orders.flatMap(({ isOpen }, i) => (isOpen ? [i] : []));
  const outside = orders.findIndex(({ hasOutside }) => hasOutside);
  const list = [key];
  const clear = new Set(list);
  const isClear = (one: string): boolean =>
    orders.every((order) => !order.list.includes(one) || order.clear.has(one));
  /** Whether what is unknown in another base may come before `one`, which base `i` leads to. */
  const isDoubtful = (one: string, i: number): boolean =>
    open.some((k) => {
      if (k === i) return false;
      const { rest } = orders[k] ?? orderOf({});
      // A base that is listed before another is never above it: Python refuses such a class.
      return (
        rest.has(one) || (rest.has(ANY) && !(owns.indexOf(one) !== -1 && owns.indexOf(one) < k))
      );
    }) ||
    (open.length > 0 && !isClear(one));
  for (;;) {
    let next: string | undefined;
    let isEnd = left.every((one) => one.length === 0);
    for (const [i, [first]] of left.entries()) {
      if (first === undefined) {
        if (orders[i]?.isOpen !== true) continue;
        isEnd = true;
        break;
      }
      if (left.some((one) => one.indexOf(first) > 0)) continue;
      const own = bases[owns.indexOf(first)];
      if (own?.own === undefined && owns.includes(first) && own?.order.isOpen === true)
        isEnd = true;
      else if (isDoubtful(first, i)) isEnd = true;
      else next = first;
      break;
    }
    if (next === undefined || isEnd) break;
    for (const [i, one] of left.entries()) if (one[0] === next) left[i] = one.slice(1);
    if (next.startsWith('?')) continue;
    list.push(next);
    const last = orders.findLastIndex((order) => order.list.includes(next));
    if (isClear(next) && (outside === -1 || last <= outside)) clear.add(next);
  }
  const rest = new Set([...left.flat(), ...orders.flatMap((order) => [...order.rest])]);
  const isOpen = open.length > 0 || left.some((one) => one.length > 0);
  if (isOpen && orders.some(({ hasOutside }, i) => hasOutside && i > (open[0] ?? -1)))
    rest.add(OUTSIDE);
  return { list, clear, isOpen, rest, hasOutside: outside !== -1 };
}

/** Whether the base is one of BARE, the library's own. */
const isBare = ({ parts }: LookupPythonBase, answer: BaseAnswer | undefined): boolean =>
  BARE.has(parts?.at(-1) ?? '') &&
  answer?.isUnknown === false &&
  answer.places.every((place) => place === undefined);

/** A class above itself, or one whose statement is damaged: anything may stand above it. */
const openAt = (key: string): Known => {
  const order = orderOf({
    list: [key],
    clear: new Set([key]),
    isOpen: true,
    rest: new Set([ANY]),
  });
  return { python: order, shown: order, cut: Infinity };
};
/**
 * The bases of `files` that the second look leaves out, from what `answerOf` says of each base with a `base`
 * site (undefined: ty did not say); none when ty knows every one.
 *
 * Python looks a name up in one order of all the classes above (C3), and an unknown base may hide whatever
 * comes after it. So the second look is given as many bases of a class, from the first on, as leave an order
 * that Python's own starts with. An unknown base is always left out, and so is every base after the first
 * that is, but `Generic`, `Protocol`, `ABC` and `object` of the library.
 *
 * A base may lead to a class that stands after the unknown one, since another base after it leads there too:
 * `class A(Mixin, Unknown, Late)`, `class Mixin(Late)`. It is then left out itself. What it declares is
 * certain all the same, and stays open: a text cannot show it without what is above it.
 *
 * An unknown base leads to nothing of the workspace when an import of the library gives it. One that
 * something else gives, a call or one of two classes, may lead anywhere, or to what those classes do.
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

  const known = new Map<string, Known>();
  /** What a base is, in Python's order and in the second look. */
  const baseOf = (answer: BaseAnswer | undefined) => {
    const places = answer?.places ?? [undefined, undefined];
    const [place, ...others] = places;
    const keys = places.map((one) => one && keyOf(one.filePath, one.position));
    if (answer?.isUnknown === false && places.length > 0 && others.length === 0) {
      const outside = orderOf({ hasOutside: true });
      if (place === undefined) return { own: undefined, python: outside, shown: outside };
      const [own] = keys;
      const above = own !== undefined && classes.has(own) ? knownOf(own) : undefined;
      if (above !== undefined) return { own, python: above.python, shown: above.shown };
    }
    const rest = keys.flatMap((key) => {
      if (key === undefined) return [answer === undefined ? ANY : OUTSIDE];
      if (!classes.has(key)) return [ANY];
      const { python } = knownOf(key);
      return [...python.list, ...python.rest, ...(python.hasOutside ? [OUTSIDE] : [])];
    });
    if (answer?.isUnknown === false) rest.push(ANY);
    const order = orderOf({ isOpen: true, rest: new Set(rest) });
    return { own: undefined, python: order, shown: order };
  };
  const knownOf = (key: string): Known => {
    const held = known.get(key);
    if (held !== undefined) return held;
    known.set(key, openAt(key));
    const found = classes.get(key);
    if (found === undefined || found.entry.damaged === true) return openAt(key);
    const said = answers(found);
    const bases = found.entry.bases.flatMap((base, i) =>
      isBare(base, said[i]) ? [] : [{ i, answer: said[i], ...baseOf(said[i]) }],
    );
    const orderWith = (which: 'python' | 'shown', count: number): Order =>
      merged(
        key,
        bases.slice(0, count).map((base) => ({ own: base.own, order: base[which] })),
      );
    const python = orderWith('python', bases.length);
    const firstUnknown = bases.findIndex(({ answer }) => answer?.isUnknown === true);
    const firstOpen = bases.findIndex((base) => base.shown.isOpen);
    let count = Math.min(
      firstUnknown === -1 ? bases.length : firstUnknown,
      firstOpen === -1 ? bases.length : firstOpen + 1,
    );
    let shown = orderWith('shown', count);
    const isSure = (): boolean => {
      if (!shown.list.every((one, i) => python.list[i] === one)) return false;
      // ty may know what a call gives, though nothing here does. So every other base has to be known, those
      // before it with all they lead to, and at most one follows, which leads nowhere.
      if (shown.isOpen) {
        const before = bases.slice(0, count - 1).map((base) => base.python);
        const [next, ...others] = bases.slice(count);
        return (
          before.every(
            (base) => !base.isOpen && base.list.every((one) => shown.list.includes(one)),
          ) &&
          others.length === 0 &&
          (next === undefined ||
            (!next.python.isOpen &&
              !next.python.hasOutside &&
              next.python.list.length < 2 &&
              !shown.list.includes(next.own ?? '')))
        );
      }
      return !(shown.hasOutside && python.rest.has(OUTSIDE));
    };
    while (python.isOpen && count > 0 && !isSure()) {
      count -= 1;
      shown = orderWith('shown', count);
    }
    const is = { python, shown, cut: bases[count]?.i ?? Infinity };
    known.set(key, is);
    return is;
  };

  /** The names to hide, by the class that declares them. */
  const hidden = new Map<string, Set<string>>();
  const hide = (key: string, name: string): void => {
    hidden.set(key, (hidden.get(key) ?? new Set()).add(name));
  };
  const namesIn = (key: string): readonly string[] =>
    classes.get(key)?.entry.members.map(({ name }) => name) ?? [];
  for (const key of classes.keys()) {
    for (const name of namesIn(key)) if (REFLECTED.test(name)) hide(key, name);
    const { python, shown } = knownOf(key);
    if (!python.isOpen) continue;
    const all = new Set(shown.list.flatMap(namesIn));
    for (const one of shown.list)
      for (const name of namesIn(one)) if (isRestingOnNone(name, all)) hide(one, name);
  }

  const cuts = new Map<WorkspacePath, Cut[]>();
  for (const [key, found] of classes) {
    const { cut } = knownOf(key);
    const { filePath, entry } = found;
    const names = [...(hidden.get(key) ?? [])];
    const said = answers(found);
    const bases = new Set(
      [...entry.bases.entries()].flatMap(([i, base]) =>
        i >= cut && !isBare(base, said[i]) ? [i] : [],
      ),
    );
    if (bases.size === 0 && names.length === 0) continue;
    const own = { position: entry.position, bases, ...(names.length > 0 ? { names } : {}) };
    cuts.set(filePath, [...(cuts.get(filePath) ?? []), own]);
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

/**
 * `text` with each of `cuts` left out, so that no other token moves: the bases are spaces, and the names
 * are others of their length, in the whole file.
 */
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
  for (const name of new Set(cuts.flatMap(({ names = [] }) => names)))
    shown = shown.replace(new RegExp(String.raw`\b${name}\b`, 'g'), UNBOUND + name.slice(1));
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
