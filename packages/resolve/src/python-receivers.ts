// REAL: python-path's rule for `x.m()` where the source names x's class (BMO-265, controller decision 506).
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
}
type Reading = ClassReading | 'external' | 'unknown';

/**
 * `x.m()` where the source names x's class (C-EXTRACT's pythonReceiver and PythonClasses.variables). It
 * runs after PythonSelfRule refused the site, and shares its class model: the same linearization, member
 * lookup and override test.
 *
 * READING a value written in file G:
 * - `{}`: UNKNOWN. With `args`: the readings of `args` when `parts` names typing's (or
 *   typing_extensions') Optional, Union, Annotated, Final or ClassVar in G, else UNKNOWN.
 * - `parts` names one undamaged class C of the workspace (as a class base written in G would; through
 *   `binding` when given): C, EXACT for a call. Not when `variables` of G holds the first part (and no
 *   `binding` is given), or those of C's file hold C's name: the module assigns the name another value.
 * - else the readings of `declared`, when given.
 * - else, for an annotation, OUTSIDE when its first part is imported from a module that is not found, or
 *   G binds it nowhere (a builtin);
 * - else UNKNOWN: a call of anything but a class, whose result may be any object; a variable.
 *
 * ANSWER. Refused (the site keeps its reason) when some reading is UNKNOWN, or when no class of the
 * readings gives m. A private name (`__m`) is never found: C holds it mangled with C's own name, and a
 * call mangles it with the class around the call. A class C gives the def that C's order finds for m, by PythonSelfRule's lookup, which refuses a member
 * that is no plain def, one that an assignment may hide, and any name an outside base may define first.
 * It is OPEN when that lookup is, or when the object may be of another class: for an EXACT value, a
 * workspace class of C's order defines `__new__`; for any other, a project class derived from C
 * overrides m (the self.m() rule), or C is itself a typing Protocol, which an object need not derive
 * from. The target is the first reading's that gives one: `resolved` at 0.8 when every reading gives
 * that same def and none is open, else `ambiguous` at 0.5, with `candidates` (contract.ts; BMO-266,
 * controller decision 510) when two or more defs are known: the def of each reading that gives one, and,
 * for each that is not EXACT, the OVERRIDES of m from its class (python-self.ts).
 *
 * An imported name that nothing else in the file binds, and whose SYMBOL is a module-level variable of
 * file G, is answered the same way from G's `variables`, unless the site carries a pythonReceiver or
 * the variable's `writes` hold m.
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
    if (m === undefined || readings.includes('unknown')) return undefined;
    const members = readings.map((r) =>
      typeof r === 'object' ? this.classes.member(r.node, m, r.exact) : undefined,
    );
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
    const readings = this.readingMemo.get(key) ?? this.readUncached(g, type);
    this.readingMemo.set(key, readings);
    return readings;
  }

  private readUncached(g: WorkspacePath, type: LookupPythonValueType): readonly Reading[] {
    const { parts, args, exact, binding, declared } = type;
    if (parts === undefined) return ['unknown'];
    if (args !== undefined) {
      return WRAPPER.test(this.classes.stdlibName(g, parts) ?? '')
        ? args.flatMap((arg) => this.read(g, arg))
        : ['unknown'];
    }
    const rebound = binding === undefined && this.variableOf(g, parts[0]) !== undefined;
    const x = this.host.nameAnswer(g, parts, binding);
    const h = x.target?.filePath;
    if (!rebound && x.status === 'resolved' && h !== undefined) {
      const node = this.classes.classAt(h, x.target?.fqn ?? '');
      if (node !== undefined && this.variableOf(h, node.entry.name) === undefined)
        return [{ node, exact: exact === true }];
    }
    if (declared !== undefined) return declared.flatMap((d) => this.read(g, d));
    const outside = exact !== true && this.classes.outside(g, parts, binding);
    return [outside ? 'external' : 'unknown'];
  }

  private variableOf(g: WorkspacePath, name: string | undefined): LookupPythonVariable | undefined {
    return this.definitions.pythonClasses?.(g)?.variables?.find((v) => v.name === name);
  }

  /** The answer for `x.m()` where x is the module variable whose SYMBOL is `target`. */
  variable(ref: RefSite, target: Resolution['target']): Resolution | undefined {
    const g = target?.filePath;
    if (g === undefined) return undefined;
    const found = this.definitions
      .pythonClasses?.(g)
      ?.variables?.find((v) => this.definitions.symbolNamed(g, v.name) === target?.fqn);
    return found === undefined || found.writes?.includes(ref.nameParts.at(-1) ?? '') === true
      ? undefined
      : this.answer(ref, g, found.types);
  }
}
