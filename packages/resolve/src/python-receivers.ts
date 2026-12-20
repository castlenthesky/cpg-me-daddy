// REAL: python-path's rule for `x.m()` where the source names x's class (BMO-265, controller decision 506) or
// where x is the class itself (BMO-271, controller decision 526).
import type { WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonValueType,
  LookupPythonVariable,
  RefSite,
  Resolution,
} from './contract';
import type { ClassLookup, PythonSelfRule } from './python-self';
import { ambiguous } from './resolution';

const WRAPPER = /^typing(?:_extensions)?\.(?:Optional|Union|Annotated|Final|ClassVar)$/;

export interface PythonReceiverHost {
  nameAnswer(
    filePath: WorkspacePath,
    parts: readonly string[],
    binding?: LookupImportBinding,
  ): Resolution;
}

interface ClassReading {
  readonly node: ClassLookup;
  readonly exact: boolean;
  /** The value is the class itself, not an object of it. */
  readonly itself?: true;
  /** The attributes the files write on the names the value was read through. */
  readonly written?: readonly string[];
}
type Reading = ClassReading | 'external' | 'unknown';

/** The reading of a name that holds the class `node` itself. */
const classOf = (node: ClassLookup | undefined): readonly Reading[] | undefined =>
  node && [{ node, exact: true, itself: true }];

/** Whether a file writes the attribute `m` on a name that `r` was read through. */
const writes = (r: Reading, m: string): boolean =>
  typeof r === 'object' && r.written?.includes(m) === true;

/** Whether `type` is the import or class statement that binds `name` itself. */
const isOwn = (type: LookupPythonValueType, name: string | undefined): boolean =>
  type.named === true && type.parts?.length === 1 && type.parts[0] === name;

/**
 * `x.m()` where the source names x's class (C-EXTRACT's pythonReceiver and PythonClasses.variables). It
 * runs after PythonSelfRule refused the site, and shares its class model: the same linearization, member
 * lookup and override test.
 *
 * READING a value written in file G:
 * - `{}`: UNKNOWN. With `args`: the readings of `args` when `parts` names typing's (or
 *   typing_extensions') Optional, Union, Annotated, Final or ClassVar in G; for the builtin `type` and
 *   typing's `Type`, each object of a class as THE CLASS ITSELF, any other reading as OUTSIDE; else UNKNOWN.
 * - `named`: what the NAME holds, below; else the readings of `declared`, when given; else UNKNOWN.
 * - `parts` names one undamaged class C of the workspace (as a class base written in G would; through
 *   `binding` when given): C, EXACT for a call. Not when `variables` of G holds the first part (and no
 *   `binding` is given), or those of C's file hold C's name: the module assigns the name another value.
 * - else the readings of `declared`, when given.
 * - else, for an annotation, OUTSIDE when its first part is imported from a module that is not found, or
 *   G binds it nowhere (a builtin);
 * - else UNKNOWN: a call of anything but a class, whose result may be any object; a variable.
 * A value whose reading asks for itself (two names that each hold the other) is UNKNOWN.
 *
 * NAME (BMO-271, controller decision 526), `named` with `parts` P in G; a class found is THE CLASS ITSELF,
 * EXACT:
 * - one part with `classAt`: the class statement at that position;
 * - else P answers (as a class base written in G would; through `binding` when given) with a SYMBOL of file
 *   H: the readings in H of that name's `variables` entry, the attributes of its `writes` WRITTEN on
 *   them; without an entry, or when all it holds is the class statement itself, the undamaged class;
 * - else, P with two parts or more: the class that the body of THE CLASS ITSELF which P without its last
 *   part names binds to the last part, by one class statement and nothing else, when nothing may put
 *   another value there (python-self.ts, ON THE CLASS) and no file writes that attribute on it.
 *
 * ANSWER. Refused (the site keeps its reason) when some reading is UNKNOWN or has m WRITTEN on it, or
 * when no class of the readings gives m. THE CLASS ITSELF gives what python-self.ts finds ON THE CLASS,
 * OPEN as said there. For an object, a private name (`__m`) is never found: C holds it mangled with C's own
 * name, and a call mangles it with the class around the call. An object of a class C gives the def that
 * C's order finds for m, by PythonSelfRule's lookup, which refuses a member that is no plain def, one that
 * an assignment may hide, and any name an outside base may define first.
 * It is OPEN when that lookup is, or when the object may be of another class: for an EXACT value, a
 * workspace class of C's order defines `__new__`; for any other, a project class derived from C
 * overrides m (the self.m() rule), or C is itself a typing Protocol, which an object need not derive
 * from. The target is the first reading's that gives one: `resolved` at 0.8 when every reading gives
 * that same def and none is open, else `ambiguous` at 0.5, with `candidates` (contract.ts; BMO-266,
 * controller decision 510) when two or more defs are known: the def of each reading that gives one, and,
 * for each that is not EXACT, the OVERRIDES of m from its class (python-self.ts).
 *
 * A receiver that an import alone binds carries no pythonReceiver: python-path asks this rule for the NAME
 * its dotted parts are, with the import's `binding` when a function holds it.
 */
export class PythonReceiverRule {
  constructor(
    private readonly definitions: DefinitionLookup,
    private readonly host: PythonReceiverHost,
    private readonly classes: PythonSelfRule,
  ) {}

  private readonly readingMemo = new Map<string, readonly Reading[]>();

  /** The answer for `x.m()` whose x holds one of `types`, names written in `g`; undefined: refused. */
  answer(
    ref: RefSite,
    g: WorkspacePath,
    types: readonly LookupPythonValueType[],
  ): Resolution | undefined {
    const m = ref.nameParts.at(-1);
    const readings = types.flatMap((type) => this.read(g, type));
    if (m === undefined || readings.some((r) => r === 'unknown' || writes(r, m))) return undefined;
    const members = readings.map((r) => {
      if (typeof r !== 'object') return undefined;
      return r.itself === true
        ? this.classes.memberOfClass(r.node, m, r.exact, ref)
        : this.classes.member(r.node, m, r.exact);
    });
    const first = members.find((member) => member !== undefined);
    if (first === undefined) return undefined;
    const { target } = first;
    if (members.some((mem) => mem === undefined || mem.open || mem.target.fqn !== target.fqn)) {
      const others = members.flatMap((mem) => (mem ? [mem.target, ...mem.overrides] : []));
      return ambiguous(ref, 'python-path', target, others);
    }
    return {
      refId: ref.id,
      status: 'resolved',
      target,
      resolvedBy: 'python-path',
      confidence: 0.8,
    };
  }

  private read(g: WorkspacePath, type: LookupPythonValueType): readonly Reading[] {
    const key = JSON.stringify([g, type]);
    const memo = this.readingMemo.get(key);
    if (memo !== undefined) return memo;
    this.readingMemo.set(key, ['unknown']); // two names that each hold the other name nothing
    const readings = this.readUncached(g, type);
    this.readingMemo.set(key, readings);
    return readings;
  }

  private readUncached(g: WorkspacePath, type: LookupPythonValueType): readonly Reading[] {
    const { parts, args, exact, named, binding, declared } = type;
    if (parts === undefined) return ['unknown'];
    if (args !== undefined) return this.readArguments(g, parts, args);
    const found = named === true ? this.readNamed(g, type, parts) : this.readClass(g, type, parts);
    if (found !== undefined) return found;
    if (declared !== undefined) return declared.flatMap((d) => this.read(g, d));
    const isAnnotation = exact !== true && named !== true;
    const outside = isAnnotation && this.classes.outside(g, parts, binding);
    return [outside ? 'external' : 'unknown'];
  }

  private readArguments(
    g: WorkspacePath,
    wrapper: readonly string[],
    args: readonly LookupPythonValueType[],
  ): readonly Reading[] {
    const readings = args.flatMap((arg) => this.read(g, arg));
    if (this.classes.namesType(g, wrapper))
      return readings.map((r) =>
        typeof r === 'object' && r.itself !== true ? { ...r, itself: true } : 'external',
      );
    return WRAPPER.test(this.classes.stdlibName(g, wrapper) ?? '') ? readings : ['unknown'];
  }

  /** An object of the class that `parts` names: built by it, or annotated with it. */
  private readClass(
    g: WorkspacePath,
    { exact, binding }: LookupPythonValueType,
    parts: readonly string[],
  ): readonly Reading[] | undefined {
    const { status, target } = this.host.nameAnswer(g, parts, binding);
    const h = target?.filePath;
    if (status !== 'resolved' || h === undefined) return undefined;
    const node = this.classes.classAt(h, target?.fqn ?? '');
    return node === undefined ||
      (binding === undefined && this.isRebound(g, parts[0])) ||
      this.isRebound(h, node.entry.name)
      ? undefined
      : [{ node, exact: exact === true }];
  }

  /** What the name `parts` itself holds: a class, what a variable of another file holds, a nested class. */
  private readNamed(
    g: WorkspacePath,
    type: LookupPythonValueType,
    parts: readonly string[],
  ): readonly Reading[] | undefined {
    const { classAt, binding } = type;
    const owner = parts.slice(0, -1);
    if (classAt !== undefined && owner.length === 0)
      return classOf(this.classes.classOn(g, classAt));
    const answer = classAt === undefined ? this.host.nameAnswer(g, parts, binding) : undefined;
    const h = answer?.target?.filePath;
    if (answer?.status === 'resolved' && h !== undefined) {
      const fqn = answer.target?.fqn ?? '';
      const variable = this.variablesOf(h).find(
        (v) => this.definitions.symbolNamed(h, v.name) === fqn,
      );
      const { name, types = [], writes: written = [] } = variable ?? {};
      if (types.every((t) => isOwn(t, name) && t.binding === undefined && t.classAt === undefined))
        return classOf(this.classes.classAt(h, fqn));
      return types
        .flatMap((t) => this.read(h, t))
        .map((r) =>
          typeof r === 'object' ? { ...r, written: [...(r.written ?? []), ...written] } : r,
        );
    }
    if (owner.length === 0) return undefined;
    const { declared: _declared, ...named } = type;
    const [outer, ...others] = this.read(g, { ...named, parts: owner });
    const name = parts.at(-1) ?? '';
    return typeof outer !== 'object' ||
      outer.itself !== true ||
      others.length > 0 ||
      writes(outer, name)
      ? undefined
      : classOf(this.classes.nested(outer.node, name));
  }

  private variablesOf(g: WorkspacePath): readonly LookupPythonVariable[] {
    return this.definitions.pythonClasses?.(g)?.variables ?? [];
  }

  /** Whether the module of `g` gives `name` another value than the import or class that binds it. */
  private isRebound(g: WorkspacePath, name: string | undefined): boolean {
    const variable = this.variablesOf(g).find((v) => v.name === name);
    return variable !== undefined && !variable.types.every((type) => isOwn(type, name));
  }
}
