// REAL (BMO-272, controller decision 530): what the workspace gives a parameter of a class's constructor,
// from C-EXTRACT's CONSTRUCTOR USES (constructor-uses.ts there: the entries under `C#new`, `S#super` and
// `*new`, whose words are used below).
//
// GIVEN(C, i) is every value that `new C(..)` gives place i, and every value that a subclass S of C passes
// there: what its own `super(..)` gives, or GIVEN(S, i) when S writes no constructor. For an object known to
// be of the class SELF, which extends C, only what the classes from SELF to C pass counts.
//
// The PLACES of C are the names its own file exports it under, and each file and name that re-exports one
// of them. A use of an import is C's when its words name C; it may be C's when the resolver cannot tell what
// they name and they come from a file with a PLACE, or from a module it does not find (a built copy of C's file,
// say). `this` is C in C and in each class it extends, and in one that no SYMBOL names when a base of C is none
// the resolver finds.
//
// No answer, since the workspace does not show every construction:
// - C ESCAPES, or a use that may be C's does, gives place i a value or extends it;
// - a module with a PLACE is used as a value, or exported whole under a name (unless C is that module);
// - a spread stands at place i or before it;
// - some file uses the `constructor` of an object it does not tell;
// - a file with a PLACE is a package's entry (`isEntry`), so code outside constructs C too;
// - for SELF, when both it and C ESCAPE: `Reflect.construct(C, args, SELF)` makes a SELF of any `args`.

import type { WorkspacePath } from '@cpg/model';
import type { LookupTypeMember, ModuleExports, Resolution } from './contract';

/** What the resolver knows of names and modules. */
export interface ConstructorAsks {
  /** The answers given before, by class, place and SELF. */
  readonly given: Map<string, readonly Given[] | undefined>;
  readonly below: Map<string, readonly Subclass[]>;
  readonly entries: (owner: string, name: string) => readonly LookupTypeMember[];
  /** The classes a class extends; `*` for one that has no SYMBOL or is not found. */
  readonly basesOf: (typeFqn: string) => readonly string[];
  readonly exportsOf: (file: WorkspacePath) => ModuleExports | undefined;
  /** The file a specifier names; undefined when it is none of the workspace's. */
  readonly moduleAt: (
    file: WorkspacePath,
    specifier: string,
  ) => WorkspacePath | 'unknown' | undefined;
  /** What `D`, `NS.N` or `.N`, the file's own export, names in `file`; what `file` exports under a name. */
  readonly named: (file: WorkspacePath, name: string) => Resolution;
  readonly exported: (file: WorkspacePath, name: string) => Resolution;
  /** The specifiers that the import `local` of `file` is from. */
  readonly importedFrom: (file: WorkspacePath, local: string) => readonly string[];
  /** Whether a package's entry is `file`, or may be built from it. */
  readonly isEntry: (file: WorkspacePath) => boolean;
}

export interface ClassRef {
  readonly fqn: string;
  readonly file: WorkspacePath;
}

export interface Given {
  readonly entry: LookupTypeMember;
  /** A subclass's constructor passes it on, so the object is one of the subclass. */
  readonly isPassed: boolean;
}

/** A class that extends another; `isSure` when the resolver can tell that it does. */
export interface Subclass extends ClassRef {
  readonly isSure: boolean;
}

/** An owner of uses, and what their names begin with. */
type Owner = readonly [owner: string, name: string];

/** The owners under which the uses of the classes of `file` are: its specifiers end in a part of its path. */
const ownersOf = (file: WorkspacePath): readonly string[] => [
  '*new',
  '*new/',
  ...new Set(
    file.split('/').map((part) => `*new/${part.replace(/(?:\.d)?(?:\.[cm]?[jt]sx?)?$/, '')}`),
  ),
];

/** Whether `answer` is the class `fqn`; undefined when it may be. */
function isClass(answer: Resolution, fqn: string): boolean | undefined {
  if (answer.status === 'resolved') return answer.target?.fqn === fqn;
  return answer.status === 'external' ? false : undefined;
}

/** What the workspace does with one class. */
class Uses {
  private readonly places = new Map<WorkspacePath, Set<string>>();
  private isTold = true;
  readonly owners: readonly Owner[];

  constructor(
    private readonly asks: ConstructorAsks,
    private readonly cls: ClassRef,
  ) {
    const { fqn, file } = cls;
    for (const { name } of asks.exportsOf(file)?.entries ?? []) {
      const asked = name === 'export=' ? 'default' : name;
      if (isClass(asks.exported(file, asked), fqn) !== false) this.addPlace(file, asked);
    }
    this.owners = [
      [`${fqn}new`, ''],
      ...[...this.places].flatMap(([at, names]) =>
        ownersOf(at).flatMap((owner) => [...names].map((name): Owner => [owner, name])),
      ),
    ];
  }

  private addPlace(at: WorkspacePath, name: string): void {
    const names = this.places.get(at) ?? new Set();
    if (names.has(name)) return;
    this.places.set(at, names.add(name));
    const passed = ownersOf(at).flatMap((owner) => [
      ...this.asks.entries(owner, `${name}=`),
      ...(name === 'default' ? [] : this.asks.entries(owner, '*=')),
    ]);
    for (const { filePath, by = '', type = name } of passed) {
      const from = this.asks.moduleAt(filePath, by);
      if (from === 'unknown') this.isTold = false;
      if (from === at) this.addPlace(filePath, type === 'export=' ? 'default' : type);
    }
  }

  /** Whether `use` is of the class; undefined when it may be. */
  isMine({ by, filePath }: LookupTypeMember): boolean | undefined {
    if (by === undefined) return true;
    const from = this.modulesOf(filePath, by);
    if (!from.some((at) => at === 'unknown' || this.places.has(at))) return false;
    const answer = this.asks.named(filePath, by);
    return answer.status === 'external' ? undefined : isClass(answer, this.cls.fqn);
  }

  private modulesOf(file: WorkspacePath, by: string): readonly (WorkspacePath | 'unknown')[] {
    if (by.startsWith('.')) return [file];
    const specifiers = this.asks.importedFrom(file, by.split('.')[0] ?? '');
    return specifiers.flatMap((specifier) => this.asks.moduleAt(file, specifier) ?? []);
  }

  /** The uses with `part` after the class's name that are, or may be, the class's. */
  of(part: string, owners: readonly Owner[] = this.owners): readonly LookupTypeMember[] {
    return owners.flatMap(([owner, name]) =>
      this.asks.entries(owner, name + part).filter((use) => this.isMine(use) !== false),
    );
  }

  /** Whether code that no `new` of a file shows may hold the class. */
  isAway(owners: readonly Owner[]): boolean {
    return !this.isTold || this.of('', owners).length > 0 || this.isInModuleUsed();
  }

  /** Whether every construction of the class is a `new` or a `super` that some file shows. */
  isShown(owners: readonly Owner[]): boolean {
    const { asks, places } = this;
    return (
      !this.isAway(owners) &&
      asks.entries('*new', '').length === 0 &&
      ![...places.keys()].some((at) => asks.isEntry(at))
    );
  }

  /** Whether some file uses a whole module with a PLACE as a value. */
  private isInModuleUsed(): boolean {
    const { asks, places } = this;
    const isCommonJs = (at: WorkspacePath): boolean => asks.exportsOf(at)?.commonJs === true;
    const isItself = (at: WorkspacePath): boolean =>
      isCommonJs(at) && places.get(at)?.has('default') === true;
    const owners = [...new Set([...places.keys()].flatMap(ownersOf))];
    const under = (name: string) => owners.flatMap((owner) => asks.entries(owner, name));
    const isPassed = under('*').some(({ filePath, by = '', type }) => {
      const at = asks.moduleAt(filePath, by);
      if (at === undefined || at === 'unknown') return at === 'unknown';
      return places.has(at) && (type === undefined || !isItself(at));
    });
    // The `default` of a CommonJS module is all it exports.
    const defaults = [
      ...under('default=').flatMap(({ filePath, by = '', type }) =>
        type === 'export=' ? [] : [asks.moduleAt(filePath, by)],
      ),
      ...under('default').flatMap((use) => this.modulesOf(use.filePath, use.by ?? '')),
    ];
    return (
      isPassed ||
      defaults.some(
        (at) =>
          at !== undefined && at !== 'unknown' && places.has(at) && isCommonJs(at) && !isItself(at),
      )
    );
  }
}

/** The classes of the workspace that extend `cls`, or one that does, by name. */
export function classesBelow(asks: ConstructorAsks, cls: ClassRef): readonly Subclass[] {
  const before = asks.below.get(cls.fqn);
  if (before !== undefined) return before;
  const found = new Map<string, Subclass>();
  const read = (one: ClassRef, isSure: boolean): void => {
    const uses = new Uses(asks, one);
    for (const use of uses.of('()')) {
      const { type: fqn = '', filePath: file } = use;
      const sub = { fqn, file, isSure: isSure && uses.isMine(use) === true };
      const known = found.get(fqn);
      if (fqn === cls.fqn || known?.isSure === true || (known && !sub.isSure)) continue;
      found.set(fqn, sub);
      read(sub, sub.isSure);
    }
  };
  read(cls, true);
  const below = [...found.values()].toSorted((a, b) => (a.fqn < b.fqn ? -1 : 1));
  asks.below.set(cls.fqn, below);
  return below;
}

/**
 * GIVEN(`cls`, `index`); undefined when the workspace does not show every construction. Less what a subclass
 * passes that always gives `field`, which alone keeps the value, another.
 */
export function givenTo(
  asks: ConstructorAsks,
  cls: ClassRef,
  index: number,
  self: ClassRef = cls,
  field?: string,
): readonly Given[] | undefined {
  /** The class and all it extends. */
  const lineOf = (fqn: string, line = new Set<string>()): ReadonlySet<string> => {
    if (line.has(fqn)) return line;
    line.add(fqn);
    for (const base of asks.basesOf(fqn)) lineOf(base, line);
    return line;
  };
  const toSelf = self.fqn === cls.fqn ? new Set<string>() : lineOf(self.fqn);
  /** The owners of the uses of `one`, and of `this` in it and the classes it extends. */
  const withThis = (uses: Uses, one: ClassRef): readonly Owner[] => [
    ...uses.owners,
    ...[...lineOf(one.fqn)].map((fqn): Owner => [`${fqn}new`, 'this']),
  ];
  const out: Given[] = [];
  const seen = new Set<string>();

  /** Adds what the uses under `owners` give the place; false when one does not tell it. */
  const take = (uses: Uses, owners: readonly Owner[], isPassed: boolean): boolean => {
    const given = uses.of(`(${String(index)})`, owners);
    out.push(...given.map((entry) => ({ entry, isPassed })));
    return (
      given.every((use) => uses.isMine(use) === true) &&
      uses.of('(+)', owners).every(({ path }) => Number(path?.[0]) > index)
    );
  };
  const read = (one: ClassRef): boolean => {
    if (seen.has(one.fqn)) return true;
    seen.add(one.fqn);
    const uses = new Uses(asks, one);
    const isOnWay = one.fqn !== self.fqn && toSelf.has(one.fqn);
    if (isOnWay) {
      // `Reflect.construct(one, args, self)` gives `one` the arguments, and makes an object of `self`.
      const ofSelf = new Uses(asks, self);
      if (uses.isAway(uses.owners) && ofSelf.isAway(withThis(ofSelf, self))) return false;
    } else {
      const owners = withThis(uses, one);
      if (!take(uses, owners, false) || !uses.isShown(owners)) return false;
    }
    return uses.of('()').every((use) => {
      const { type: sub = '', filePath } = use;
      const isReplaced =
        field !== undefined && asks.entries(`${sub}=`, field).some((m) => m.certain === true);
      if (isReplaced) return true;
      if (uses.isMine(use) !== true) return false;
      if (isOnWay && !toSelf.has(sub)) return true;
      return asks.entries(`${sub}super`, 'super').length === 0
        ? read({ fqn: sub, file: filePath })
        : take(uses, [[`${sub}super`, '']], true);
    });
  };
  const key = [cls.fqn, index, self.fqn, field].join('\n');
  if (!asks.given.has(key)) asks.given.set(key, read(cls) ? out : undefined);
  return asks.given.get(key);
}
