// REAL (BMO-244 part 2b, sprint 11A-2b): python-path's `self.m()` / `cls.m()` rule, stated below.
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonBase,
  LookupPythonClass,
  LookupPythonDecorator,
  LookupPythonMember,
  LookupPythonReach,
  RefSite,
  Resolution,
  ResolutionTarget,
} from './contract';
import { ambiguous, unresolved } from './resolution';

interface WorkspaceNode {
  readonly kind: 'workspace';
  readonly entry: LookupPythonClass;
  readonly filePath: WorkspacePath;
}
interface KnownNode {
  readonly kind: 'known';
  readonly members: ReadonlySet<string>;
  readonly lin: readonly ClassNode[];
}
interface OpaqueNode {
  readonly kind: 'opaque';
  readonly builtin: boolean;
  readonly last: string | undefined;
  /** The workspace class the base names, when only its subscript keeps it from being read. */
  readonly names?: WorkspaceNode;
}
interface TypeNode {
  readonly kind: 'type';
}
type ClassNode = WorkspaceNode | KnownNode | OpaqueNode | TypeNode;

interface Definer {
  readonly node: WorkspaceNode;
  readonly binding: LookupPythonMember;
  /** Some class of the linearization may put another binding of the name in the way (OPEN). */
  readonly open: boolean;
}

/** What the OVERRIDE CHECK finds: whether it has a reason, and the defs of the OVERRIDES. */
interface Overrides {
  readonly open: boolean;
  readonly overrides: readonly ResolutionTarget[];
}

/** One class of the workspace, as PythonReceiverRule holds it. */
export type ClassLookup = WorkspaceNode;

type MetaclassEffect = 'plain' | 'refusing' | 'open' | 'no-effect';

function known(members: string, parent: KnownNode | undefined): KnownNode {
  const lin: ClassNode[] = [];
  const node: KnownNode = { kind: 'known', members: new Set(members.split(' ')), lin };
  lin.push(node, ...(parent?.lin ?? []));
  return node;
}

/** `abc.ABCMeta`: no members of its own to read, and `type` after it. */
function abcMeta(): KnownNode {
  const lin: ClassNode[] = [];
  const node: KnownNode = { kind: 'known', members: new Set(), lin };
  lin.push(node, TYPE);
  return node;
}

const OBJECT = known(
  '__class__ __delattr__ __dir__ __doc__ __eq__ __format__ __ge__ __getattribute__ __getstate__ __gt__ __hash__ __init__ __init_subclass__ __le__ __lt__ __ne__ __new__ __reduce__ __reduce_ex__ __repr__ __setattr__ __sizeof__ __str__ __subclasshook__',
  undefined,
);
const ABC = known('__abstractmethods__ __slots__ _abc_impl', OBJECT);
const GENERIC = known('__class_getitem__ __init_subclass__', OBJECT);
const PROTOCOL_MEMBERS =
  '__abstractmethods__ __init_subclass__ __parameters__ __protocol_attrs__ __slots__ _abc_impl _is_protocol _is_runtime_protocol';
const PROTOCOL = known(PROTOCOL_MEMBERS, GENERIC);
const TE_PROTOCOL = known(PROTOCOL_MEMBERS, GENERIC);
const TYPE: TypeNode = { kind: 'type' };
const ABCMETA = abcMeta();

const KNOWN_BY_STDLIB_NAME: ReadonlyMap<string, KnownNode> = new Map([
  ['typing.Generic', GENERIC],
  ['typing_extensions.Generic', GENERIC],
  ['typing.Protocol', PROTOCOL],
  ['typing_extensions.Protocol', TE_PROTOCOL],
  ['abc.ABC', ABC],
  ['abc.ABCMeta', ABCMETA],
]);
const STDLIB_MODULES: ReadonlySet<string> = new Set([
  'abc',
  'contextlib',
  'dataclasses',
  'enum',
  'functools',
  'typing',
  'typing_extensions',
  'warnings',
]);
/** The standard library's class decorators that give back the class, unchanged but for a marker. */
const CLASS_MARKERS =
  /^(?:enum\.(?:unique|verify)|typing(?:_extensions)?\.(?:final|runtime_checkable|no_type_check|dataclass_transform))$/;
/** Those that give it special methods its body does not have, on the class or on a copy of it. */
const CLASS_FILLERS =
  /^(?:dataclasses\.dataclass|functools\.total_ordering|(?:warnings|typing_extensions)\.deprecated)$/;
const ALLOWED_BUILTIN_DECORATORS: ReadonlySet<string> = new Set(['staticmethod', 'classmethod']);
const ALLOWED_STDLIB_DECORATORS: ReadonlySet<string> = new Set([
  'abc.abstractmethod',
  'abc.abstractclassmethod',
  'typing.override',
  'typing_extensions.override',
  'typing.final',
  'typing_extensions.final',
  'contextlib.contextmanager',
  'contextlib.asynccontextmanager',
  'functools.cache',
  'functools.lru_cache',
]);

function opaque(builtin: boolean, parts: readonly string[] | undefined): OpaqueNode {
  return { kind: 'opaque', builtin, last: parts?.[parts.length - 1] };
}

function builtinTypeFqn(name: string): string {
  return makeSymbolFqn({
    form: 'external',
    scheme: 'site',
    package: 'python-stdlib',
    descriptors: [{ kind: 'type', name }],
  });
}

/** MANGLE(Y, n): CPython's private-name mangling of `n` inside the class named `className`. */
function mangle(className: string, n: string): string {
  if (!n.startsWith('__') || n.endsWith('__')) return n;
  const stripped = className.replace(/^_+/, '');
  return stripped === '' ? n : `_${stripped}${n}`;
}

const CLASS_OPENING_MEMBERS = ['__new__', '__init__', '__prepare__'];
const OPENING_MEMBERS = [...CLASS_OPENING_MEMBERS, '__call__'];

const hasMember = (z: WorkspaceNode, name: string): boolean =>
  z.entry.members.some((mem) => mem.name === name);

function linOf(node: Exclude<ClassNode, WorkspaceNode>): readonly ClassNode[] {
  return node.kind === 'known' ? node.lin : [node];
}

/** C3: the standard merge; undefined when no head is good. */
function c3(self: ClassNode, lists: readonly (readonly ClassNode[])[]): ClassNode[] | undefined {
  const result: ClassNode[] = [self];
  let rest = lists.filter((l) => l.length > 0);
  while (rest.length > 0) {
    let head: ClassNode | undefined;
    for (const l of rest) {
      const h = l[0];
      if (h !== undefined && rest.every((other) => !other.slice(1).includes(h))) {
        head = h;
        break;
      }
    }
    if (head === undefined) return undefined;
    result.push(head);
    rest = rest.map((l) => (l[0] === head ? l.slice(1) : l)).filter((l) => l.length > 0);
  }
  return result;
}

/**
 * What the rule asks python-path, which answers through its own rules over the same DefinitionLookup
 * (so every read is the lookup's, and the watch's ReadRecorder sees it: C-RESOLVE INV-27).
 */
export interface PythonSelfHost {
  /**
   * python-path's answer to a `base` site of scope `$root` with name parts `parts` in file `filePath`,
   * answered in a batch that holds, before it, one `import` site of scope `$root` per element of
   * `importBindings(filePath)` (in order, each carrying that binding) and nothing else. The base site
   * carries `builtin` only when `parts` has one element N that `filePath` binds nowhere at module level
   * (`symbolNamed(filePath, N)` is undefined and no non-wildcard element of `importBindings(filePath)`
   * has local N): `'wildcard'` when some element is a wildcard (`imported` `*`), else `'certain'`. It
   * carries `reaches` when given: what the first name can reach where the class stands.
   */
  baseAnswer(
    filePath: WorkspacePath,
    parts: readonly string[],
    reaches?: readonly LookupPythonReach[],
  ): Resolution;
  /** Whether python-path's FIND locates the absolute module `module` (dotted) from `filePath`. */
  moduleFound(filePath: WorkspacePath, module: string): boolean;
}

/**
 * python-path's rule for `self.m()` and `cls.m()` (BMO-244 part 2b; owner decision 432 option B;
 * controller decisions 432a-h, 437, 447, 457; BMO-256, controller decision 482). One instance serves
 * one `resolve()` call: whatever it memoizes lives only as long as that call (INV-27). It reads only
 * `definitions` and `host`.
 *
 * SITE. `answer(filePath, ref)` answers a site IN SCOPE and returns undefined for every other site
 * (python-path's own rules then answer it, unchanged). A site is in scope when all of these hold:
 * - `ref.kind` is `call`, `ref.nameParts` is exactly `[R, m]`, and `ref.computedReceiver` is not true;
 * - the lookup has all three members `pythonClasses`, `pythonSubclassCandidates` and `pythonAliases`;
 * - some class entry C of `pythonClasses(filePath)` that is not `damaged` has a member M of kind
 *   `def` whose `node` is `ref.scope` (F, the enclosing function, defined directly in C's body:
 *   compound statements of the body included) or whose `captures` hold `ref.scope` (a def nested in F
 *   whose R is F's parameter, read through its closure; decision 482, which revises 437 Q7), M's
 *   `receiver` is R, and no decorator of M has `parts` whose last element is `staticmethod` or
 *   `abstractstaticmethod`.
 * A site in scope gets exactly one of three answers, built from A = MANGLE(C, m):
 * - REFUSED: `unresolved(ref, 'python-path', 'receiver-unknown')` (decision 437 Q1: no new reason; a
 *   refused site reads as it did before this rule);
 * - RESOLVED: `{ refId: ref.id, status: 'resolved', target: { fqn, filePath: G }, resolvedBy:
 *   'python-path', confidence }`, where the definer D found below lives in file G and `fqn` is the
 *   `fqn` of D's deciding binding of A; confidence 0.9 when D is C and A differs from m (a name-mangled
 *   `__m`, which no subclass can override), else 0.8;
 * - AMBIGUOUS: the same object with `status: 'ambiguous'` and confidence 0.5, and with `candidates`
 *   (contract.ts; BMO-266, controller decision 510) when the OVERRIDE CHECK below finds OVERRIDES: the
 *   target and each of them. The target stays D's def, the one an object of class C itself reaches.
 * RESOLVED or AMBIGUOUS needs `fqn` defined and `definitions.hasSymbol(fqn)` (INV-13); else REFUSED.
 *
 * MANGLE(Y, n) for a class entry Y and a name n: when n starts with `__` and does not end with `__`,
 * and Y's name with every leading `_` removed is not empty, `_` + that stripped name + n; otherwise n
 * (CPython's _Py_Mangle: `class __K` mangles `__m` to `_K__m`).
 * A member, a write or a site name of class Y is always compared after MANGLE(Y, .).
 *
 * NAMES THROUGH A FILE'S IMPORTS. For a file G (all reads of G's module level):
 * - G is PLAIN when no element of `importBindings(G)` is a wildcard (`imported` `*`).
 * - `parts` names the BUILTIN N when `parts` is `[N]`, G is plain, `symbolNamed(G, N)` is undefined and
 *   no element of `importBindings(G)` has local N.
 * - `parts` names the STDLIB name `module.name` (module `abc`, `contextlib`, `dataclasses`, `enum`,
 *   `functools`, `typing`, `typing_extensions` or `warnings`) when G is plain,
 *   `host.moduleFound(G, module)` is false, and either
 *   `parts` is `[L]`, `symbolNamed(G, L)` is undefined and the LAST element of `importBindings(G)`
 *   with local L has `module` `module`, `imported` `name` and `relativeDepth` 0; or `parts` is
 *   `[L, name]`, `symbolNamed(G, L)` is undefined and the last element with local L has `module`
 *   `module`, no `imported` (a whole-module import, `import abc` or `import abc as L`) and
 *   `relativeDepth` 0.
 *
 * CLASS NODES. The rule reads a graph of nodes: a WORKSPACE node per class entry it reaches (the entry
 * object and the file whose channel holds it; two nodes are the same when their entry is the same
 * object), the KNOWN nodes below, OBJECT, TYPE, and OPAQUE nodes (a class whose members cannot be
 * read; every unreadable base occurrence is its own OPAQUE node, `builtin` when it came from a builtin
 * answer, and carries the last element of the base's `parts` when it has any, and the WORKSPACE node it
 * NAMES when BASES says so). The rule never reads an
 * entry's `position`.
 * KNOWN nodes and their linearizations and member sets (CPython 3.12, `vars(X)` without `__module__`,
 * `__doc__`, `__dict__` and `__weakref__`; OBJECT's set is `dir(object)`):
 * - OBJECT `[OBJECT]`: `__class__ __delattr__ __dir__ __doc__ __eq__ __format__ __ge__
 *   __getattribute__ __getstate__ __gt__ __hash__ __init__ __init_subclass__ __le__ __lt__ __ne__
 *   __new__ __reduce__ __reduce_ex__ __repr__ __setattr__ __sizeof__ __str__ __subclasshook__`;
 * - ABC (`abc.ABC`) `[ABC, OBJECT]`: `__abstractmethods__ __slots__ _abc_impl`;
 * - GENERIC (`typing.Generic`, `typing_extensions.Generic`: the same class) `[GENERIC, OBJECT]`:
 *   `__class_getitem__ __init_subclass__`;
 * - PROTOCOL (`typing.Protocol`) `[PROTOCOL, GENERIC, OBJECT]` and TE_PROTOCOL
 *   (`typing_extensions.Protocol`, another class) `[TE_PROTOCOL, GENERIC, OBJECT]`, each:
 *   `__abstractmethods__ __init_subclass__ __parameters__ __protocol_attrs__ __slots__ _abc_impl
 *   _is_protocol _is_runtime_protocol`.
 * - ABCMETA (`abc.ABCMeta`) `[ABCMETA, TYPE]`: no member set (TYPE refuses before any is read).
 * TYPE (the builtin `type`) and OPAQUE nodes linearize as `[themselves]`.
 *
 * BASES of a WORKSPACE node Y in file G, in order:
 * - Y has no base: `[OBJECT]`;
 * - Y's `container` is not `module`: one OPAQUE node per base (decision 458: a class in a class or a
 *   function has no readable bases);
 * - otherwise, for each base b: no `parts`, or `boundLocally`: OPAQUE. Else with X =
 *   `host.baseAnswer(G, b.parts)`:
 *   - X `resolved` with a target filePath H: when exactly one entry of `pythonClasses(H)` has `typeFqn`
 *     equal to the target fqn, that entry is not `damaged`, and b is not `subscript` or that entry's
 *     node TAKES SUBSCRIPTS: that entry's WORKSPACE node; otherwise OPAQUE, which NAMES that entry's
 *     node when only the subscript keeps it from being read;
 *   - X `external` with reason `builtin`: OBJECT when its target fqn is the builtin type SYMBOL of
 *     `object` (`makeSymbolFqn({ form: 'external', scheme: 'site', package: 'python-stdlib',
 *     descriptors: [{ kind: 'type', name: 'object' }] })`) and b is not `subscript`; TYPE when it is
 *     `type`'s and b is not `subscript`; otherwise a `builtin` OPAQUE;
 *   - otherwise: the KNOWN node when b's `parts` names the STDLIB name `typing.Generic`,
 *     `typing_extensions.Generic`, `typing.Protocol`, `typing_extensions.Protocol` (subscript or not),
 *     `abc.ABC` or `abc.ABCMeta` (neither subscript); else OPAQUE.
 * A base that reads as GENERIC with `subscript` true is left out when a later base of Y with `subscript`
 * true reads as a WORKSPACE node or a KNOWN node (decision 482): CPython's `Generic[T].__mro_entries__`
 * gives no class when a later base is a typing alias, whose own linearization holds Generic
 * (`class Y(Generic[T], Base[T])` has the one base Base); before `list[T]`, no typing alias, it stays.
 * A WORKSPACE node Y TAKES SUBSCRIPTS when `Y[T]` is typing.Generic's own alias of Y, whose
 * `__mro_entries__` puts Y itself among the bases (decision 482): Y's linearization holds GENERIC and no
 * OPAQUE node (its metaclass may define `__getitem__`, or it `__class_getitem__`), no WORKSPACE node
 * before GENERIC in it has a member named `__class_getitem__` (any kind), and no WORKSPACE node of it has
 * a METACLASS that is not PLAIN (it may define `__getitem__`). A node with no linearization does not.
 * The LINEARIZATION of a WORKSPACE node is C3 over its bases' linearizations and its bases list; a node
 * reached again while its own linearization is being computed (a cycle), or a merge with no good head,
 * has none.
 *
 * NAMES(Y) for a WORKSPACE node Y: the smallest set holding Y's `name` and, for each name n it holds,
 * every element of `pythonAliases(n)` (a renamed `from` import, decision 437 Q0).
 *
 * METACLASS of a WORKSPACE node Z in file G, for the name A (decision 482, which revises 457b's refusal
 * of every workspace metaclass; 457b's refusal of a class NAMED as a metaclass stays, below). It is
 * PLAIN when Z has no `metaclass`, or one without `boundLocally` whose `parts` name the BUILTIN `type`
 * or the STDLIB name `abc.ABCMeta`. Otherwise read it as BASES reads a base of Z with the same `parts`,
 * `subscript` and `boundLocally` (so OPAQUE when `boundLocally`, or when Z's `container` is not
 * `module`), giving a node N:
 * - REFUSING when N is not a WORKSPACE node, or N's linearization is undefined, holds an OPAQUE node or
 *   does not hold TYPE, or some WORKSPACE node K of it: has a `metaclass` of its own; has a member named
 *   `mro` or `__getattribute__`, or one whose MANGLE(K, name) is A; has a `writes` element w with
 *   MANGLE(K, w) equal to A; or has `dynamicBody`;
 * - else OPEN when some WORKSPACE node of that linearization has `dynamicWrites` or a member named
 *   `__new__`, `__init__`, `__prepare__` or `__call__` (it may put another A in the class, or on the
 *   instance it returns);
 * - else NO EFFECT: `type` alone builds the class and its instances, and looks its attributes up.
 *
 * LOOKUP(Y, A) of a WORKSPACE node Y gives a definer (a WORKSPACE node and its deciding binding), which
 * may be OPEN, or a refusal. With L = Y's linearization, it refuses when:
 * - L is undefined;
 * - some WORKSPACE node Z of L: has a METACLASS that is REFUSING for A; or has `dynamicBody`;
 *   or has a member named `__getattribute__` (any kind); or has a `writes` element w with MANGLE(Z, w)
 *   equal to A (an instance attribute hides the method, wherever in L it is written); or has a name n
 *   of NAMES(Z) for which some entry of `pythonSubclassCandidates(n)` that is not `damaged` has a
 *   `metaclass` whose `parts`' last element is n (decision 457b);
 * - TYPE is in L (decision 437: `cls.m()` in a metaclass looks in the instance class first);
 * Otherwise walk L in order:
 * - an OPAQUE node: refuse (unreadable before the definer);
 * - a KNOWN node or OBJECT whose member set holds A: refuse (an external member);
 * - a WORKSPACE node Z with a member whose MANGLE(Z, name) is A: Z's BINDINGS of A are those members
 *   in channel order; let K be the last one that is not `conditional`. Refuse when there is no K, or a
 *   `conditional` binding follows K, or K's kind is not `def`, or some decorator of K is not ALLOWED.
 *   Otherwise Z is the definer and K the deciding binding; stop the walk;
 * - none found by the end of L: refuse.
 * Then, when the definer is not Y and L holds an OPAQUE node (a `builtin` one too), refuse when some
 * node of L that is not AFTER the definer is an OPAQUE node, a WORKSPACE node with a member whose
 * MANGLE is A, or a KNOWN node (not OBJECT, the last of every order) whose member set holds A: owner
 * decision 432, "never a target when an unknown class could precede the definer" (decision 482
 * revises 432c's strict rule, which refused at any OPAQUE node). AFTER the definer D is the smallest
 * set of nodes that holds D and, for each node N it holds, N's BASES when N is a WORKSPACE node, and
 * every node that follows N in the BASES of some WORKSPACE node of L; but nothing follows GENERIC in
 * BASES that hold a later OPAQUE node that is not `builtin` (it may be a typing alias, and CPython then
 * leaves Generic out there). C3 keeps a class before its bases and keeps the order of every bases list,
 * so in CPython's own order D comes before each node AFTER it, and before every unknown ancestor of
 * such a node, whatever an OPAQUE class derives from. Elsewhere an unknown ancestor (object itself, for
 * every OPAQUE node) may come before D, or put another class of L before D.
 * The definer is OPEN when some WORKSPACE node of L has `dynamicWrites` (an attribute the source does not
 * name may hide the method; a NAMED write of A refuses, above) or a METACLASS that is OPEN.
 * A decorator d of K, written in Z's file G, is ALLOWED when `d.call` is false and its `parts` name the
 * BUILTIN `staticmethod` or `classmethod`, or the STDLIB name `abc.abstractmethod`,
 * `abc.abstractclassmethod`, `typing.override`, `typing_extensions.override`, `typing.final` or
 * `typing_extensions.final` (allowlist A, decision 437 Q3), or `contextlib.contextmanager`,
 * `contextlib.asynccontextmanager`, `functools.cache` or `functools.lru_cache` (allowlist B, decision
 * 482: each gives a function or descriptor that binds the receiver and calls the def); or when `d.call`
 * is true and its `parts` name the STDLIB name `functools.lru_cache` (`@lru_cache(maxsize=1)`). A class
 * of the workspace counts as the `staticmethod` or `classmethod` that is its only base (through such a
 * class too) when it has no metaclass, decorator, `dynamicBody` or member but a `superGet` one: its
 * `__get__` gives what that base's gives (BMO-271, controller decision 526). Any other decorator
 * (property, cached_property, a setter, any unknown one, any other call) refuses.
 *
 * ANSWER for a site in scope with class C (a WORKSPACE node, file `filePath`): LOOKUP(C, A) refuses:
 * REFUSED. Else, with D the definer, the answer is AMBIGUOUS when the definer is OPEN or the OVERRIDE
 * CHECK finds a reason, else RESOLVED.
 *
 * OVERRIDE CHECK (decision 432d, the name guard of decision 437 Q0). Walk down from C: a queue holding
 * C, and a visited set holding C. For each node Y taken from the queue, for each n of NAMES(Y), for
 * each entry E of `pythonSubclassCandidates(n)` (a WORKSPACE node X, in E's file):
 * - X is C or visited: skip it;
 * - E is `damaged`: a reason (it may derive from anything);
 * - X DERIVES from Y when one of X's BASES is Y's node;
 * - X MAY DERIVE from Y when a base of X whose `parts`' last element is in NAMES(Y) reads as an OPAQUE
 *   node that is not `builtin`;
 * - neither: skip it (it names n only as a metaclass, or another class of that name);
 * - otherwise mark X visited, add it to the queue, and check it:
 *   - X DERIVES from Y: a reason when LOOKUP(X, A) refuses, or its definer is OPEN or is not D;
 *   - else (X only MAY DERIVE): a reason when X has no linearization, or some node Z of X's
 *     linearization that is not in C's linearization is OPAQUE, other than the bases of X that make it
 *     MAY DERIVE, or is a WORKSPACE node that: has a member whose MANGLE(Z, name) is A, a `writes`
 *     element w with MANGLE(Z, w) equal to A, `dynamicWrites`, `dynamicBody`, a member named
 *     `__getattribute__`, or a METACLASS that is not PLAIN.
 * OVERRIDES (BMO-266, controller decision 510): the defs of those reasons. The walk goes on past a
 * reason and checks every class. The classes X NAMES are the smallest set that holds X and, for each
 * WORKSPACE node it holds, its BASES and the node that an OPAQUE one of them NAMES. When a checked X's
 * names hold C, and LOOKUP(X, A) gives a definer that is not in L(C), with a deciding binding whose `fqn`
 * has a SYMBOL (`hasSymbol`), that binding's `{ fqn, filePath }` is an OVERRIDE (each fqn once). A
 * definer in L(C) is D, or comes after it there: C3 keeps D first in every class derived from C, so
 * CPython makes no class that reaches the other. These reasons know no def, so they add none: a LOOKUP
 * that refuses (a property, an unlisted decorator, an instance attribute), a damaged class, and a class
 * that shares only the last name of a base nobody can read. An AMBIGUOUS answer with no OVERRIDE has no
 * `candidates`.
 *
 * ON THE CLASS (BMO-271, controller decision 526): what `C.m()` reaches when the receiver is the class C
 * itself (python-receivers.ts says when it is), or, not `exact`, C or a class derived from it. A is m; for
 * a private `__m`, MANGLE by the class whose def holds the call, not by C. With L = C's linearization and D
 * the first class of L that binds A, read as LOOKUP's walk and its OPAQUE test read it, except that a
 * nested class may be the deciding binding (the call makes an object of it), it refuses when:
 * - L is undefined, or no D is found;
 * - some WORKSPACE node Z of L may hold another A on the class than its body binds: its METACLASS is
 *   REFUSING; it has `dynamicBody`; a `classWrites` element is A; or Z's module writes A on Z's name
 *   (`variables`' `writes`). A write that only an object can receive (`writes` without `classWrites`), and
 *   a member named `__getattribute__`, do not matter: neither is asked on the class;
 * - some class of L up to and including D has a decorator that CLASS DECORATORS does not keep.
 * The METACLASS is read as above with two differences, both the data model's 3.3.2.3 and 3.3.6: a member of
 * it named A refuses only when it is no plain def (a property is a data descriptor and comes before the
 * class's own attribute; a function comes after it), and `__call__` makes nothing OPEN.
 * OPEN when some WORKSPACE node of L has `dynamicClassWrites` or an OPEN metaclass; when not `exact`, also
 * when C is itself a typing Protocol or the OVERRIDE CHECK finds a reason.
 *
 * CLASS DECORATORS. A decorator d of a class Z keeps it when d gives back Z, or a copy of it that holds the
 * same defs. The class may come back with more on it:
 * - `marks`, nothing that a call can reach: `typing.final`, `typing.runtime_checkable`,
 *   `typing.no_type_check`, `typing.dataclass_transform` (typing_extensions' too), `enum.unique`,
 *   `enum.verify`;
 * - `fills`, special methods that Z's own body lacks: `dataclasses.dataclass`, `functools.total_ordering`,
 *   `warnings.deprecated`, `typing_extensions.deprecated`;
 * - `writes`, anything: a function of the workspace in its file's `givesBack`, in the form d has (`bare`,
 *   `called`). Such a decorator adds methods; that it replaces one of the class's own is not seen.
 * For a special name (`__x__`) only `marks` will do, and `fills` on D itself, whose body has the name. Any
 * other decorator may give another class or no class: the call is refused ("class decorator not read yet",
 * controller's C3; the reason code stays `receiver-unknown`, decision 437 Q1). That holds for a function of
 * the workspace without such annotations and for every class or function from outside the standard library.
 *
 * Known limits (decision 437 Q4, named in C-RESOLVE): an external metaclass or an external
 * `__init_subclass__` that rewrites the class namespace or the class order (`mro`); a class decorator
 * outside allowlist A; `functools.lru_cache` called with a function (the channel has no arguments); a
 * subclass outside the indexed set (the walker's default TEST_EXCLUDES included); a class made by
 * `type(...)`; a class alias by assignment (`K = C; class D(K)`); a method called with a foreign first
 * argument (`C.f(other)`, method stealing).
 */
export class PythonSelfRule {
  private readonly nodes = new Map<LookupPythonClass, WorkspaceNode>();
  private readonly basesMemo = new Map<LookupPythonClass, readonly ClassNode[]>();
  private readonly linMemo = new Map<LookupPythonClass, readonly ClassNode[] | undefined>();
  private readonly lookupMemo = new Map<LookupPythonClass, Map<string, Definer | undefined>>();
  private readonly overridesMemo = new Map<LookupPythonClass, Map<string, Overrides>>();
  private readonly namesMemo = new Map<string, ReadonlySet<string>>();
  private readonly siteMemo = new Map<
    WorkspacePath,
    Map<string, { readonly node: WorkspaceNode; readonly member: LookupPythonMember }[]>
  >();

  constructor(
    private readonly definitions: DefinitionLookup,
    private readonly host: PythonSelfHost,
  ) {}

  /** The rule's answer for `ref` in `filePath`, or undefined when the site is not in scope. */
  answer(filePath: WorkspacePath, ref: RefSite): Resolution | undefined {
    const [receiver, m] = ref.nameParts;
    if (
      ref.kind !== 'call' ||
      ref.nameParts.length !== 2 ||
      m === undefined ||
      ref.computedReceiver === true ||
      this.definitions.pythonClasses === undefined ||
      this.definitions.pythonSubclassCandidates === undefined ||
      this.definitions.pythonAliases === undefined
    ) {
      return undefined;
    }
    const site = this.sitesOf(filePath)
      .get(ref.scope)
      ?.find(
        ({ member }) =>
          member.receiver === receiver &&
          !(member.decorators ?? []).some((d) => {
            const last = d.parts?.[d.parts.length - 1];
            return last === 'staticmethod' || last === 'abstractstaticmethod';
          }),
      );
    if (site === undefined) return undefined;
    const refused = unresolved(ref, 'python-path', 'receiver-unknown');
    const c = site.node;
    const a = mangle(c.entry.name, m);
    const definer = this.lookup(c, a);
    const fqn = definer?.binding.fqn;
    if (definer === undefined || fqn === undefined || !this.definitions.hasSymbol(fqn)) {
      return refused;
    }
    const target = { fqn, filePath: definer.node.filePath };
    const { open, overrides } = this.overrides(c, a, definer);
    if (definer.open || open) return ambiguous(ref, 'python-path', target, overrides);
    return {
      refId: ref.id,
      status: 'resolved',
      target,
      resolvedBy: 'python-path',
      confidence: definer.node.entry === c.entry && a !== m ? 0.9 : 0.8,
    };
  }

  /** The one class entry of file `h` whose SYMBOL is `fqn`, when it is not damaged. */
  classAt(h: WorkspacePath, fqn: string): ClassLookup | undefined {
    const matches = (this.definitions.pythonClasses?.(h)?.classes ?? []).filter(
      (e) => e.typeFqn === fqn,
    );
    const only = matches.length === 1 ? matches[0] : undefined;
    return only === undefined || only.damaged === true ? undefined : this.nodeOf(only, h);
  }

  /**
   * Whether `parts` names something outside the project in file `g`, or through `binding`: an import of
   * a module that is not found, or a name that nothing in `g` binds (a builtin).
   */
  outside(g: WorkspacePath, parts: readonly string[], binding?: LookupImportBinding): boolean {
    const [name = ''] = parts;
    if (binding === undefined)
      if (!this.plain(g) || this.definitions.symbolNamed(g, name) !== undefined) return false;
    const found =
      binding === undefined
        ? this.definitions.importBindings(g).filter((b) => b.local === name)
        : [binding];
    return found.every((b) => b.relativeDepth === 0 && !this.host.moduleFound(g, b.module));
  }

  /**
   * The def that `x.m()` reaches, x an instance of `c` (`exact`: built by `c(...)`; else of `c` or of a
   * class derived from it); `open`: the object may have another def (python-receivers.ts, ANSWER).
   */
  member(c: ClassLookup, m: string, exact: boolean) {
    const definer = this.lookup(c, m);
    const fqn = definer?.binding.fqn;
    if (definer === undefined || fqn === undefined || !this.definitions.hasSymbol(fqn)) {
      return undefined;
    }
    const target = { fqn, filePath: definer.node.filePath };
    if (exact) {
      const l = this.linearization(c) ?? [];
      const remade = l.some((z) => z.kind === 'workspace' && hasMember(z, '__new__'));
      return { target, open: definer.open || remade, overrides: [] };
    }
    const { open, overrides } = this.overrides(c, m, definer);
    return { target, open: definer.open || this.isStructural(c) || open, overrides };
  }

  /** The one class entry of `g` whose name starts at `position`, as `classAt` reads one by its SYMBOL. */
  classOn(g: WorkspacePath, position: LookupPythonClass['position']): ClassLookup | undefined {
    const entry = this.definitions
      .pythonClasses?.(g)
      ?.classes.find(
        (e) => e.position.row === position.row && e.position.column === position.column,
      );
    return entry?.typeFqn === undefined ? undefined : this.classAt(g, entry.typeFqn);
  }

  /** The class that a class statement of the body of `c` binds to `name` there, and nothing else does. */
  nested(c: ClassLookup, name: string): ClassLookup | undefined {
    const [only, ...others] = c.entry.members.filter((mem) => mem.name === name);
    return only?.kind !== 'class' ||
      others.length > 0 ||
      only.fqn === undefined ||
      this.hidesOnClass(c, name)
      ? undefined
      : this.classAt(c.filePath, only.fqn);
  }

  /**
   * The def that `c.m()` reaches at `ref`, c the class itself (`exact`: c; else c or a class derived from
   * it), as `member` answers for an object of it (ON THE CLASS).
   */
  memberOfClass(c: ClassLookup, m: string, exact: boolean, ref: RefSite) {
    const isPrivate = m.startsWith('__') && !m.endsWith('__');
    const around = isPrivate ? this.sitesOf(ref.filePath).get(ref.scope)?.[0]?.node : undefined;
    const a = around === undefined ? m : mangle(around.entry.name, m);
    const l = this.linearization(c);
    const order = (l ?? []).filter((z) => z.kind === 'workspace');
    if (l === undefined || order.some((z) => this.hidesOnClass(z, a))) return undefined;
    const definer = this.definerIn(l, c, a, true);
    const fqn = definer?.binding.fqn;
    if (definer === undefined || fqn === undefined || !this.definitions.hasSymbol(fqn)) {
      return undefined;
    }
    const isSpecial = a.startsWith('__') && a.endsWith('__');
    for (const z of order.slice(0, order.indexOf(definer.node) + 1))
      for (const d of z.entry.decorators) {
        const keeps = this.keepsClass(d, z.filePath);
        if (keeps === undefined) return undefined;
        if (isSpecial && keeps !== 'marks' && !(keeps === 'fills' && z === definer.node))
          return undefined;
      }
    const open = order.some(
      (z) => z.entry.dynamicClassWrites === true || this.metaclass(z, a, true) === 'open',
    );
    const target = { fqn, filePath: definer.node.filePath };
    if (exact) return { target, open, overrides: [] };
    const below = this.overrides(c, a, { ...definer, open });
    return { target, open: open || this.isStructural(c) || below.open, overrides: below.overrides };
  }

  /** Whether `z`, in the order of a class, may put another `a` on the class than its body binds. */
  private hidesOnClass(z: WorkspaceNode, a: string): boolean {
    const { name, container, classWrites, dynamicBody } = z.entry;
    const variable =
      container === 'module'
        ? this.definitions.pythonClasses?.(z.filePath)?.variables?.find((v) => v.name === name)
        : undefined;
    return (
      this.metaclass(z, a, true) === 'refusing' ||
      dynamicBody === true ||
      classWrites?.some((w) => mangle(name, w) === a) === true ||
      variable?.writes?.includes(a) === true
    );
  }

  /** Whether an object may be taken for one of `c` without deriving from it: `c` is a typing Protocol. */
  private isStructural(c: WorkspaceNode): boolean {
    return this.bases(c).some((b) => b === PROTOCOL || b === TE_PROTOCOL);
  }

  /** Whether `parts` names the builtin `type` or typing's `Type` in `g`. */
  namesType(g: WorkspacePath, parts: readonly string[]): boolean {
    const stdlib = this.stdlibName(g, parts);
    return (
      this.builtinName(g, parts) === 'type' ||
      stdlib === 'typing.Type' ||
      stdlib === 'typing_extensions.Type'
    );
  }

  /** The def members of the non-damaged classes of `filePath`, by the METHOD node each one is. */
  private sitesOf(filePath: WorkspacePath) {
    let index = this.siteMemo.get(filePath);
    if (index === undefined) {
      index = new Map();
      for (const entry of this.definitions.pythonClasses?.(filePath)?.classes ?? []) {
        if (entry.damaged === true) continue;
        const node = this.nodeOf(entry, filePath);
        for (const member of entry.members) {
          if (member.kind !== 'def' || member.node === undefined) continue;
          for (const scope of [member.node, ...(member.captures ?? [])]) {
            const list = index.get(scope) ?? [];
            list.push({ node, member });
            index.set(scope, list);
          }
        }
      }
      this.siteMemo.set(filePath, index);
    }
    return index;
  }

  private nodeOf(entry: LookupPythonClass, filePath: WorkspacePath): WorkspaceNode {
    let node = this.nodes.get(entry);
    if (node === undefined) {
      node = { kind: 'workspace', entry, filePath };
      this.nodes.set(entry, node);
    }
    return node;
  }

  /** G is PLAIN when no import binding of it is a wildcard. */
  private plain(g: WorkspacePath): boolean {
    return this.definitions.importBindings(g).every((b) => b.imported !== '*');
  }

  /** The BUILTIN name `parts` names in file `g`, if any. */
  private builtinName(g: WorkspacePath, parts: readonly string[] | undefined): string | undefined {
    const [name] = parts ?? [];
    if (parts?.length !== 1 || name === undefined || !this.plain(g)) return undefined;
    if (this.definitions.symbolNamed(g, name) !== undefined) return undefined;
    return this.definitions.importBindings(g).some((b) => b.local === name) ? undefined : name;
  }

  /**
   * The STDLIB name `module.name` (a module of STDLIB_MODULES) `parts` names in `g`; with `reaches`, when
   * each thing its first name can reach is an import of a `name` of one of them, the last one's.
   */
  stdlibName(
    g: WorkspacePath,
    parts: readonly string[] | undefined,
    reaches?: readonly LookupPythonReach[],
  ): string | undefined {
    const [local, attribute] = parts ?? [];
    if (local === undefined || (parts?.length !== 1 && parts?.length !== 2)) return undefined;
    if (reaches !== undefined) {
      const names = reaches.map(({ binding }) => this.stdlibOf(g, binding, attribute));
      const [last] =
        new Set(names.map((name) => name?.split('.').pop())).size === 1 ? names.slice(-1) : [];
      return last;
    }
    if (!this.plain(g) || this.definitions.symbolNamed(g, local) !== undefined) return undefined;
    const bindings = this.definitions.importBindings(g).filter((b) => b.local === local);
    return this.stdlibOf(g, bindings.pop(), attribute);
  }

  private stdlibOf(
    g: WorkspacePath,
    binding: LookupImportBinding | undefined,
    attribute: string | undefined,
  ): string | undefined {
    if (
      binding === undefined ||
      binding.relativeDepth !== 0 ||
      !STDLIB_MODULES.has(binding.module) ||
      this.host.moduleFound(g, binding.module)
    ) {
      return undefined;
    }
    const name =
      attribute === undefined
        ? binding.imported
        : binding.imported === undefined
          ? attribute
          : undefined;
    return name === undefined ? undefined : `${binding.module}.${name}`;
  }

  /**
   * Whether a decorator `d` of a def in `g` leaves the def callable by its bare name (BMO-257): ALLOWED
   * holds and `d` is neither the BUILTIN `classmethod` nor the STDLIB `abc.abstractclassmethod`, which
   * give an object that raises TypeError when called by its bare name.
   */
  callsThrough(g: WorkspacePath, d: LookupPythonDecorator): boolean {
    return (
      this.allowed(d, g) &&
      this.methodKind(g, d.parts) !== 'classmethod' &&
      this.stdlibName(g, d.parts) !== 'abc.abstractclassmethod'
    );
  }

  private allowed(d: LookupPythonDecorator, g: WorkspacePath): boolean {
    if (d.call) return this.stdlibName(g, d.parts) === 'functools.lru_cache';
    if (this.methodKind(g, d.parts) !== undefined) return true;
    const stdlib = this.stdlibName(g, d.parts);
    return stdlib !== undefined && ALLOWED_STDLIB_DECORATORS.has(stdlib);
  }

  /**
   * The builtin `classmethod` or `staticmethod` that `parts` names in `g`, itself or through a class that
   * derives from it alone and changes nothing but a `__get__` that gives what its base's gives.
   */
  private methodKind(
    g: WorkspacePath,
    parts: readonly string[] | undefined,
    hops = 0,
  ): string | undefined {
    const builtin = this.builtinName(g, parts);
    if (builtin !== undefined) return ALLOWED_BUILTIN_DECORATORS.has(builtin) ? builtin : undefined;
    if (parts === undefined || hops > 5) return undefined;
    const { target } = this.host.baseAnswer(g, parts);
    const k = target?.filePath && this.classAt(target.filePath, target.fqn);
    if (!k) return undefined;
    const { bases, metaclass, decorators, members, dynamicBody } = k.entry;
    const [only, ...others] = bases;
    return others.length > 0 ||
      metaclass !== undefined ||
      decorators.length > 0 ||
      dynamicBody === true ||
      members.some((mem) => mem.superGet !== true)
      ? undefined
      : this.methodKind(k.filePath, only?.parts, hops + 1);
  }

  /**
   * What the class decorator `d`, written in `g`, does to its class when it gives it back (CLASS
   * DECORATORS): `marks` it, `fills` in special methods its body lacks, or `writes` any attribute.
   * Undefined: it may give something else.
   */
  private keepsClass(
    d: LookupPythonDecorator,
    g: WorkspacePath,
  ): 'marks' | 'fills' | 'writes' | undefined {
    if (d.parts === undefined) return undefined;
    const stdlib = this.stdlibName(g, d.parts) ?? '';
    if (CLASS_MARKERS.test(stdlib)) return 'marks';
    if (CLASS_FILLERS.test(stdlib)) return 'fills';
    const { target } = this.host.baseAnswer(g, d.parts);
    const h = target?.filePath;
    const keeper =
      h &&
      this.definitions
        .pythonClasses?.(h)
        ?.givesBack?.find(({ name }) => this.definitions.symbolNamed(h, name) === target.fqn);
    if (!keeper) return undefined;
    return (d.call ? keeper.called : keeper.bare) === true ? 'writes' : undefined;
  }

  /** Whether the metaclass of `z` is PLAIN: none, `type` or `abc.ABCMeta`, read as written. */
  private metaclassPlain(z: WorkspaceNode): boolean {
    const meta = z.entry.metaclass;
    if (meta === undefined) return true;
    if (meta.parts === undefined || meta.boundLocally === true) return false;
    return (
      this.builtinName(z.filePath, meta.parts) === 'type' ||
      this.stdlibName(z.filePath, meta.parts) === 'abc.ABCMeta'
    );
  }

  /** What the metaclass of `z` does to a lookup of `a` (METACLASS; `onClass`: ON THE CLASS). */
  private metaclass(z: WorkspaceNode, a: string, onClass = false): MetaclassEffect {
    const meta = z.entry.metaclass;
    if (meta === undefined || this.metaclassPlain(z)) return 'plain';
    const n = this.baseNode(z, meta);
    const l = n.kind === 'workspace' ? this.linearization(n) : undefined;
    if (l === undefined || l.some((k) => k.kind === 'opaque') || !l.includes(TYPE))
      return 'refusing';
    const workspace = l.filter((k) => k.kind === 'workspace');
    if (workspace.some((k) => this.metaclassHides(k, a, onClass))) return 'refusing';
    const opening = onClass ? CLASS_OPENING_MEMBERS : OPENING_MEMBERS;
    return workspace.some(
      (k) => k.entry.dynamicWrites === true || opening.some((name) => hasMember(k, name)),
    )
      ? 'open'
      : 'no-effect';
  }

  /** Whether the class `k` of a metaclass's linearization may make the lookup of `a` differ. */
  private metaclassHides(k: WorkspaceNode, a: string, onClass: boolean): boolean {
    const e = k.entry;
    // The class's own attribute comes before a function of its metaclass (3.3.2.3, a non-data descriptor).
    const yields = (mem: LookupPythonMember): boolean =>
      onClass &&
      mem.kind === 'def' &&
      (mem.decorators ?? []).every((d) => this.allowed(d, k.filePath));
    return (
      e.metaclass !== undefined ||
      e.dynamicBody === true ||
      e.members.some(
        (mem) =>
          mem.name === 'mro' ||
          mem.name === '__getattribute__' ||
          (mangle(e.name, mem.name) === a && !yields(mem)),
      ) ||
      e.writes.some((w) => mangle(e.name, w) === a)
    );
  }

  private namesOf(name: string): ReadonlySet<string> {
    let names = this.namesMemo.get(name);
    if (names === undefined) {
      const set = new Set([name]);
      for (const n of set) {
        for (const alias of this.definitions.pythonAliases?.(n) ?? []) set.add(alias);
      }
      names = set;
      this.namesMemo.set(name, set);
    }
    return names;
  }

  /** The class node a base `b` of `y` reads as (BASES); also how a metaclass is read. */
  private baseNode(y: WorkspaceNode, b: LookupPythonBase): ClassNode {
    const g = y.filePath;
    if (y.entry.container !== 'module' || b.parts === undefined || b.boundLocally === true) {
      return opaque(false, b.parts);
    }
    const x = this.host.baseAnswer(g, b.parts, b.reaches);
    const fqn = x.target?.fqn;
    const h = x.target?.filePath;
    if (x.status === 'resolved' && h !== undefined) {
      const matches = (this.definitions.pythonClasses?.(h)?.classes ?? []).filter(
        (e) => e.typeFqn === fqn,
      );
      const only = matches.length === 1 ? matches[0] : undefined;
      if (only === undefined || only.damaged === true) return opaque(false, b.parts);
      const node = this.nodeOf(only, h);
      if (!b.subscript || this.takesSubscripts(node)) return node;
      return { ...opaque(false, b.parts), names: node };
    }
    if (x.status === 'external' && x.reason === 'builtin') {
      if (fqn === builtinTypeFqn('object') && !b.subscript) return OBJECT;
      if (fqn === builtinTypeFqn('type') && !b.subscript) return TYPE;
      return opaque(true, b.parts);
    }
    const stdlib = this.stdlibName(g, b.parts, b.reaches);
    const node = stdlib === undefined ? undefined : KNOWN_BY_STDLIB_NAME.get(stdlib);
    const plainOnly = stdlib === 'abc.ABC' || stdlib === 'abc.ABCMeta';
    return node !== undefined && (!b.subscript || !plainOnly) ? node : opaque(false, b.parts);
  }

  /** Whether `y[T]` is typing.Generic's alias of `y`, which puts `y` itself among the bases (TAKES SUBSCRIPTS). */
  private takesSubscripts(y: WorkspaceNode): boolean {
    const l = this.linearization(y);
    if (l === undefined || l.some((z) => z.kind === 'opaque')) return false;
    const generic = l.indexOf(GENERIC);
    if (generic === -1) return false;
    return !l.some(
      (z, i) =>
        z.kind === 'workspace' &&
        ((i < generic && hasMember(z, '__class_getitem__')) || !this.metaclassPlain(z)),
    );
  }

  private bases(y: WorkspaceNode): readonly ClassNode[] {
    const memo = this.basesMemo.get(y.entry);
    if (memo !== undefined) return memo;
    const read = y.entry.bases.map((b) => this.baseNode(y, b));
    const result = read.filter((node, i) => !this.yieldsToAlias(y, read, node, i));
    const bases = y.entry.bases.length === 0 ? [OBJECT] : result;
    this.basesMemo.set(y.entry, bases);
    return bases;
  }

  /** Whether the base `i` of `y`, read as `node`, is `Generic[T]` before a later subscripted alias. */
  private yieldsToAlias(
    y: WorkspaceNode,
    read: readonly ClassNode[],
    node: ClassNode,
    i: number,
  ): boolean {
    if (node !== GENERIC || y.entry.bases[i]?.subscript !== true) return false;
    return read.some(
      (later, j) =>
        j > i &&
        y.entry.bases[j]?.subscript === true &&
        (later.kind === 'workspace' || later.kind === 'known'),
    );
  }

  /** The nodes AFTER the definer `d` in the linearization `l`. */
  private after(l: readonly ClassNode[], d: WorkspaceNode): ReadonlySet<ClassNode> {
    const set = new Set<ClassNode>([d]);
    const lists = l.flatMap((z) => (z.kind === 'workspace' ? [this.bases(z)] : []));
    for (const node of set) {
      if (node.kind === 'workspace') for (const b of this.bases(node)) set.add(b);
      for (const list of lists) {
        const at = list.indexOf(node);
        if (at === -1) continue;
        const rest = list.slice(at + 1);
        const blocked = node === GENERIC && rest.some((b) => b.kind === 'opaque' && !b.builtin);
        if (!blocked) for (const b of rest) set.add(b);
      }
    }
    return set;
  }

  private linearization(y: WorkspaceNode): readonly ClassNode[] | undefined {
    if (this.linMemo.has(y.entry)) return this.linMemo.get(y.entry);
    this.linMemo.set(y.entry, undefined);
    const bases = this.bases(y);
    const lins: (readonly ClassNode[])[] = [];
    for (const b of bases) {
      const l = b.kind === 'workspace' ? this.linearization(b) : linOf(b);
      if (l === undefined) return undefined;
      lins.push(l);
    }
    const result = c3(y, [...lins, bases]);
    this.linMemo.set(y.entry, result);
    return result;
  }

  private lookup(y: WorkspaceNode, a: string): Definer | undefined {
    let byName = this.lookupMemo.get(y.entry);
    if (byName === undefined) {
      byName = new Map();
      this.lookupMemo.set(y.entry, byName);
    }
    if (!byName.has(a)) byName.set(a, this.lookupUncached(y, a));
    return byName.get(a);
  }

  private lookupUncached(y: WorkspaceNode, a: string): Definer | undefined {
    const l = this.linearization(y);
    if (l === undefined) return undefined;
    for (const z of l) {
      if (z.kind === 'type') return undefined;
      if (z.kind !== 'workspace') continue;
      const e = z.entry;
      if (
        this.metaclass(z, a) === 'refusing' ||
        e.dynamicBody === true ||
        e.members.some((mem) => mem.name === '__getattribute__') ||
        e.writes.some((w) => mangle(e.name, w) === a) ||
        [...this.namesOf(e.name)].some((n) =>
          (this.definitions.pythonSubclassCandidates?.(n) ?? []).some(
            (c) =>
              c.pythonClass.damaged !== true &&
              c.pythonClass.metaclass?.parts?.[c.pythonClass.metaclass.parts.length - 1] === n,
          ),
        )
      ) {
        return undefined;
      }
    }
    const definer = this.definerIn(l, y, a);
    return definer && { ...definer, open: this.isOpen(l, a) };
  }

  /** The first class of `l`, the order of `y`, that binds `a`, and its deciding binding. */
  private definerIn(
    l: readonly ClassNode[],
    y: WorkspaceNode,
    a: string,
    onClass = false,
  ): Omit<Definer, 'open'> | undefined {
    let definer: Omit<Definer, 'open'> | undefined;
    for (const z of l) {
      if (z.kind === 'opaque' || z.kind === 'type') return undefined;
      if (z.kind === 'known' && z.members.has(a)) return undefined;
      if (z.kind !== 'workspace') continue;
      const bindings = z.entry.members.filter((mem) => mangle(z.entry.name, mem.name) === a);
      if (bindings.length === 0) continue;
      const k = bindings.findLastIndex((mem) => !mem.conditional);
      const binding = bindings[k];
      if (
        binding === undefined ||
        k !== bindings.length - 1 ||
        !(binding.kind === 'def' || (onClass && binding.kind === 'class')) ||
        (binding.decorators ?? []).some((d) => !this.allowed(d, z.filePath))
      ) {
        return undefined;
      }
      definer = { node: z, binding };
      break;
    }
    if (definer === undefined) return undefined;
    if (definer.node !== y && l.some((z) => z.kind === 'opaque')) {
      const after = this.after(l, definer.node);
      if (l.some((z) => !after.has(z) && this.mayPrecede(z, a))) return undefined;
    }
    return definer;
  }

  /** Whether `z`, not AFTER the definer, may come before it and hold `a`. */
  private mayPrecede(z: ClassNode, a: string): boolean {
    if (z.kind === 'opaque') return true;
    if (z.kind === 'known') return z !== OBJECT && z.members.has(a);
    return (
      z.kind === 'workspace' && z.entry.members.some((mem) => mangle(z.entry.name, mem.name) === a)
    );
  }

  /** Whether some class of `l` may put another `a` in the way (the definer is OPEN). */
  private isOpen(l: readonly ClassNode[], a: string): boolean {
    return l.some(
      (z) =>
        z.kind === 'workspace' &&
        (z.entry.dynamicWrites === true || this.metaclass(z, a) === 'open'),
    );
  }

  /** The OVERRIDE CHECK of `a` from `c`, whose definer is `d`. */
  private overrides(c: WorkspaceNode, a: string, d: Definer): Overrides {
    let byName = this.overridesMemo.get(c.entry);
    if (byName === undefined) {
      byName = new Map();
      this.overridesMemo.set(c.entry, byName);
    }
    const memo = byName.get(a) ?? this.overridesUncached(c, a, d);
    byName.set(a, memo);
    return memo;
  }

  private overridesUncached(c: WorkspaceNode, a: string, d: Definer): Overrides {
    const queue: WorkspaceNode[] = [c];
    const visited = new Set<WorkspaceNode>([c]);
    const lc = this.linearization(c) ?? [];
    const overrides = new Map<string, ResolutionTarget>();
    let open = false;
    for (const y of queue) {
      const names = this.namesOf(y.entry.name);
      for (const n of names) {
        for (const e of this.definitions.pythonSubclassCandidates?.(n) ?? []) {
          const x = this.nodeOf(e.pythonClass, e.filePath);
          if (visited.has(x)) continue;
          if (e.pythonClass.damaged === true) {
            open = true;
            continue;
          }
          const bases = this.bases(x);
          const derives = bases.includes(y);
          const mayBases = new Set(
            bases.filter(
              (b) => b.kind === 'opaque' && !b.builtin && b.last !== undefined && names.has(b.last),
            ),
          );
          if (!derives && mayBases.size === 0) continue;
          visited.add(x);
          queue.push(x);
          const lk = this.lookup(x, a);
          if (derives) open ||= lk === undefined || lk.open || lk.node !== d.node;
          else open ||= this.mayOverride(x, a, lc, mayBases);
          if (lk === undefined || lc.includes(lk.node) || !this.named(x, c)) continue;
          const { fqn } = lk.binding;
          if (fqn === undefined || !this.definitions.hasSymbol(fqn)) continue;
          overrides.set(fqn, { fqn, filePath: lk.node.filePath });
        }
      }
    }
    return { open, overrides: [...overrides.values()] };
  }

  /** Whether the source NAMES `c` as an ancestor of `x`. */
  private named(x: WorkspaceNode, c: WorkspaceNode): boolean {
    const up = new Set<ClassNode>([x]);
    for (const z of up) {
      if (z.kind !== 'workspace') continue;
      for (const b of this.bases(z)) up.add(b.kind === 'opaque' ? (b.names ?? b) : b);
    }
    return up.has(c);
  }

  private mayOverride(
    x: WorkspaceNode,
    a: string,
    lc: readonly ClassNode[],
    exempt: ReadonlySet<ClassNode>,
  ): boolean {
    const lx = this.linearization(x);
    if (lx === undefined) return true;
    return lx.some((z) => {
      if (lc.includes(z)) return false;
      if (z.kind === 'opaque') return !exempt.has(z);
      if (z.kind !== 'workspace') return false;
      const e = z.entry;
      return (
        e.members.some(
          (mem) => mangle(e.name, mem.name) === a || mem.name === '__getattribute__',
        ) ||
        e.writes.some((w) => mangle(e.name, w) === a) ||
        e.dynamicWrites === true ||
        e.dynamicBody === true ||
        !this.metaclassPlain(z)
      );
    });
  }
}
