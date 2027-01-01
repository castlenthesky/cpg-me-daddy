// A Python call by bare name to a def in an enclosing function (BMO-257, controller decision 491):
// `RefSite.localFunction` and `RefSite.localFunctionDecorators` (C-EXTRACT), read by python-path's
// `boundLocally` rule. A pure syntax pass wired in extractor.ts for the `python` grammar: no I/O, no
// cross-file knowledge. The Python twin of local-functions.ts.

import type { EdgeElement, NodeElement, PythonDecorator, RefSite, SyntaxNode } from './contract';
import { bindsAny, type Scope, scopeModel } from './python-dotted';
import { decoratorsOf, hasDynamicBody } from './python-classes';
import { collectScopeBindings, parameterNames, scopeReaders, typeParameterNames } from './python';

/** CANDIDATES. */
const isCandidate = (site: RefSite): boolean =>
  (site.kind === 'call' || site.kind === 'reference') &&
  site.boundLocally === true &&
  site.nameParts.length === 1 &&
  site.computedReceiver !== true;

const keyOf = (row: number, column: number): string => `${String(row)}:${String(column)}`;
const startsBy = (p: SyntaxNode['startPosition'], at: RefSite['position']): boolean =>
  p.row < at.row || (p.row === at.row && p.column <= at.column);
const within = (outer: SyntaxNode, node: SyntaxNode): boolean =>
  outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

/** DIRECTLY: only type-parameter scopes of generic classes are nearer than chain[index]. */
export const directly = (chain: readonly Scope[], index: number): boolean =>
  chain.slice(0, index).every((scope) => scope.kind === 'typeParams');

/** The named nodes of `root` that hold a position, outermost first. */
export function nodesAt(root: SyntaxNode, at: RefSite['position']): SyntaxNode[] {
  const path = [root];
  for (let node: SyntaxNode | undefined = root; node !== undefined;) {
    const children: readonly SyntaxNode[] = node.namedChildren;
    let lo = 0;
    let hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const child = children[mid];
      if (child !== undefined && startsBy(child.startPosition, at)) lo = mid + 1;
      else hi = mid;
    }
    // The last child that starts by the position, unless it ends by it too.
    node = children[lo - 1];
    if (node !== undefined && startsBy(node.endPosition, at)) node = undefined;
    if (node !== undefined) path.push(node);
  }
  return path;
}

/** SCOPES: the scope that decides `name` from the innermost scope of `chain` outward. */
export const scopeDeciding =
  (moduleScope: Scope) =>
  (chain: readonly Scope[], name: string): Scope => {
    for (const [index, scope] of chain.entries()) {
      if (scope.kind === 'class' && !directly(chain, index)) continue;
      if (scope.globals.has(name)) return moduleScope;
      if (!scope.nonlocals.has(name) && bindsAny(scope, name)) return scope;
    }
    return moduleScope;
  };

type RegionBinding = ReturnType<typeof collectScopeBindings>['bindings'][number];

interface ScopeNames {
  readonly bindings: ReadonlyMap<string, readonly RegionBinding[]>;
  readonly parameters: ReadonlySet<string>;
}

/** The bindings of a region under their names. */
function byNameOf(region: SyntaxNode | null): ReadonlyMap<string, readonly RegionBinding[]> {
  const byName = new Map<string, RegionBinding[]>();
  for (const binding of collectScopeBindings(region).bindings) {
    const known = byName.get(binding.name);
    if (known === undefined) byName.set(binding.name, [binding]);
    else known.push(binding);
  }
  return byName;
}

/** Every walrus of the tree under its name. */
function walrusesOf(root: SyntaxNode): ReadonlyMap<string, readonly SyntaxNode[]> {
  const found = new Map<string, SyntaxNode[]>();
  const walk = (node: SyntaxNode): void => {
    const name =
      node.type === 'named_expression' ? node.childForFieldName('name')?.text : undefined;
    if (name !== undefined) found.set(name, [...(found.get(name) ?? []), node]);
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
  return found;
}

/** The two refusals of a name's spelling, for a name read inside `holders` (outermost first). */
function spellingRefuses(name: string, holders: readonly SyntaxNode[]): boolean {
  if (/^_[^_].*__./.test(name)) return true;
  if (!name.startsWith('__')) return false;
  return holders.some((node, i) => {
    if (node.type !== 'class_definition') return false;
    const bases = node.childForFieldName('superclasses');
    const inner = holders[i + 1];
    const inBases = bases !== null && inner !== undefined && within(bases, inner);
    return !inBases || node.childForFieldName('type_parameters') !== null;
  });
}

interface LocalDef {
  readonly fqn: string;
  /** Where the name is the def: from the start of its body on. Absent: everywhere (it has no other binding). */
  readonly from?: number;
  readonly decorators: readonly PythonDecorator[];
}

/**
 * REAL (BMO-257): attaches `localFunction`, and `localFunctionDecorators` for a decorated def, to each
 * qualifying site of one Python file. `root` is the file's tree (the adapter's `treeFor` view), `nodes`
 * and `edges` its built elements, `refSites` its ref sites. Returns `refSites` itself when no site
 * changes; otherwise a new array, same length and order, where each changed site is a copy with the
 * fields added and every other site is the same object.
 *
 * The rule is the language reference's 4.2 (Naming and binding), as CPython's compiler applies it: a
 * name's scope is fixed at compile time by the bindings in the source, wherever they stand in it. A
 * function has no other way to bind a local (`exec` and `eval` cannot add one), so only static bindings
 * count.
 *
 * CANDIDATES. A site is a candidate when its `kind` is `call`, it carries `boundLocally`, its
 * `nameParts` is exactly one name N, and it does not carry `computedReceiver`. No other site is read or
 * changed. Its TOKEN is the `identifier` of `root` whose text is N and whose start is the site's
 * `position`; without one, no carrier.
 *
 * FILE. When `root.hasError` is true (an ERROR or a MISSING node), no site gets a carrier.
 *
 * SCOPES. python-dotted.ts's scope model gives the chain of scopes that hold the TOKEN, innermost
 * first, the module last: a def's body, a lambda's body, a comprehension (all of it but its first
 * iterable), a class body, a generic class's type parameters. A decorator, a default and a base are
 * outside the def or class they belong to. The name is looked up from the innermost scope outward:
 * - a class body counts only when the call stands DIRECTLY in it: it is the innermost scope, or only the
 *   type parameters of generic classes are nearer (the bases of `class K[T](f())` see the names of the
 *   class body that holds K, PEP 695); from any other scope inside it, it is passed over;
 * - a scope that declares N `global` sends N to the module: no carrier;
 * - a scope that declares N `nonlocal`, or does not bind N, is passed over;
 * - the first scope left is the DECIDING scope D. A nearer binding is never skipped.
 * D must be a def's own scope. The module, a class body, a lambda, a comprehension or a class's type
 * parameters: no carrier.
 *
 * ONE DEF. Every binding of N in D is one `def` or `async def` statement, anywhere in D's own region
 * (inside an `if`, `for`, `while`, `with`, `try` or `match` too: the call may fail before the def runs,
 * but never reaches another function), before or after the call. The bindings are functionScope's forms
 * (python.ts), D's parameters and D's type parameters. So no carrier when D also binds N by a
 * parameter, an assignment (an annotation without a value included), an augmented assignment, a `for`,
 * `with`, `except` or `match` target, a walrus, an import, a `del`, a class, a `type` alias, or a
 * second def. One exception (loop 15 item 4): imports that all stand before the def, when the def is a
 * statement of D's body itself, in no other statement. The def then binds N last, whatever ran before, so a
 * site after it, or in its own body, has the carrier; one before it (a def between the two included, which
 * may run before or after) has none. No carrier either when:
 * - a def or a class body nested in D declares N `nonlocal`, reaches D by it, and binds N;
 * - any `named_expression` in D's definition, at any depth, names N (a walrus in a nested def's default,
 *   annotation, or a nested class's bases binds in D, and functionScope's forms do not hold it).
 *
 * METHOD. The def's METHOD is the METHOD of `nodes` whose `nameRange` starts at the def's name, and F is
 * the SYMBOL fqn of its DEFINES edge in `edges`. No carrier without a METHOD or a DEFINES, or when F has
 * a DEFINES edge from any other node (two definitions of the enclosing function: an edge to F could not
 * say which body runs, decision 465 Q3).
 *
 * Also no carrier when:
 * - the call stands DIRECTLY in a class body, and that class has any base or keyword (its metaclass's
 *   `__prepare__` may put N in the namespace, which Python reads first), or its body calls `exec`,
 *   `eval`, `locals()` or `vars()` (python-classes.ts's dynamicBody);
 * - N is spelled `_X__y`: one leading `_`, then a `__` that does not end it (in class X, `__y` is that
 *   name, and a `nonlocal __y` there rebinds it, PRIVATE NAMES, 6.2.1);
 * - N starts with `__` and the TOKEN is inside a class's definition, the bases of a class without type
 *   parameters left out (elsewhere in it `__y` is mangled, and `__class__` may be the class);
 * - some node holding the TOKEN has a `type_parameters` field that names N, or is a
 *   `type_alias_statement` (scopes of their own that the model does not hold).
 *
 * DECORATORS. A def whose parent is not a `decorated_definition` gives `localFunction: F` alone. A
 * decorated one also gives `localFunctionDecorators`: its decorators in source order, each read as
 * PythonClassMember.decorators reads one (`parts`, `call`). The resolver decides whether each one leaves
 * the def in place. No carrier at all when a decorator D1 has no `parts`, or its first name H may not be
 * the module's one import of it or a builtin:
 * - H, looked up as above from the decorated definition, is decided by a scope other than the module, or
 *   its spelling refuses there (the two rules of N's spelling above);
 * - any `named_expression` of the file names H (as for N, the walrus may bind it out of the model's sight);
 * - the module binds H by anything but one single import statement's name (two imports, a def, an
 *   assignment); a module that does not bind H at all is fine (a builtin, or a wildcard import's name,
 *   which the resolver reads);
 * - a def or class body writes H through a `global` declaration.
 *
 * Known limits: a closure cell or a running frame written from outside the source
 * (`f.__closure__[0].cell_contents = g`; from 3.13 `sys._getframe().f_locals['f'] = g`, PEP 667); and
 * CPython 3.12 to 3.14 compile `def mid(): [0 for f in xs]` beside a nested def that calls an outer
 * `f` so that the call raises NameError (PEP 709's inlining hides the name), where the language
 * reference, and CPython 3.11, reach the outer `f`: this rule follows the reference.
 */
export function pythonLocalFunctionsOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
  refSites: readonly RefSite[],
): readonly RefSite[] {
  if (root.hasError === true || !refSites.some(isCandidate)) return refSites;

  // METHOD: each one's SYMBOL fqn by the start of its name, when nothing else defines that fqn.
  const definers = new Map<string, Set<string>>();
  const fqnOf = new Map<string, string>();
  for (const { type, from, to } of edges) {
    if (type !== 'DEFINES' || to.by !== 'fqn') continue;
    definers.set(to.key, (definers.get(to.key) ?? new Set()).add(`${from.by}:${from.key}`));
    if (from.by === 'id') fqnOf.set(from.key, to.key);
  }
  const methodAt = new Map<string, string>();
  for (const { label, id, nameRange } of nodes) {
    const fqn = fqnOf.get(id);
    if (label !== 'METHOD' || nameRange === undefined || fqn === undefined) continue;
    if (definers.get(fqn)?.size === 1) {
      methodAt.set(keyOf(nameRange.startRow, nameRange.startColumn), fqn);
    }
  }

  const { moduleScope, chainOf, scanWrites, nonlocalWrites } = scopeModel(root, scopeReaders);
  const globalWrites = scanWrites(); // fills nonlocalWrites too
  const walruses = walrusesOf(root);
  const moduleBindings = byNameOf(root);

  const deciding = scopeDeciding(moduleScope);

  /** DECORATORS: whether the first name of `decorator`, on `definition`, may be trusted. */
  const readable = (decorator: PythonDecorator, definition: readonly SyntaxNode[]): boolean => {
    const [head] = decorator.parts ?? [];
    const decorated = definition.at(-1);
    if (head === undefined || decorated === undefined) return false;
    const bound = moduleBindings.get(head) ?? [];
    return (
      deciding(chainOf(decorated), head) === moduleScope &&
      !spellingRefuses(head, definition) &&
      !walruses.has(head) &&
      !globalWrites.has(head) &&
      bound.length <= 1 &&
      bound.every((b) => b.imported)
    );
  };

  /** What a def's own region and its parameters bind, read once for all the names asked of it. */
  const scopeNames = new Map<Scope, ScopeNames>();
  const namesIn = (scope: Scope): ScopeNames => {
    let names = scopeNames.get(scope);
    if (names === undefined) {
      names = {
        bindings: byNameOf(scope.node.childForFieldName('body')),
        parameters: new Set(parameterNames(scope.node.childForFieldName('parameters'))),
      };
      scopeNames.set(scope, names);
    }
    return names;
  };

  /** ONE DEF, METHOD and DECORATORS: what `name` is in the scope that decides it. */
  const readLocal = (scope: Scope, name: string): LocalDef | undefined => {
    if (scope.kind !== 'function') return undefined;
    const { node } = scope;
    const { bindings, parameters } = namesIn(scope);
    const bound = bindings.get(name) ?? [];
    const [only, ...others] = bound.filter((b) => !b.imported);
    const imports = bound.filter((b) => b.imported);
    if (only === undefined || others.length > 0) return undefined;
    if (parameters.has(name)) return undefined;
    if (nonlocalWrites.get(scope)?.has(name) === true) return undefined;
    if (walruses.get(name)?.some((walrus) => within(node, walrus)) === true) return undefined;
    const { row, column } = only.node.startPosition;
    const fqn = methodAt.get(keyOf(row, column));
    const definition = nodesAt(root, { row, column }).slice(0, -1);
    const def = definition.at(-1);
    if (fqn === undefined || def === undefined) return undefined;
    const decorators = decoratorsOf(def, definition.at(-2));
    if (!decorators.every((d) => readable(d, definition))) return undefined;
    if (imports.length === 0) return { fqn, decorators };
    const depth = definition.at(-2)?.type === 'decorated_definition' ? -3 : -2;
    const isLast =
      definition.at(depth)?.startIndex === node.childForFieldName('body')?.startIndex &&
      imports.every((b) => b.node.startIndex < def.startIndex);
    const from = def.childForFieldName('body')?.startIndex;
    return isLast && from !== undefined ? { fqn, decorators, from } : undefined;
  };
  const locals = new Map<Scope, Map<string, LocalDef | undefined>>();
  const localOf = (scope: Scope, name: string): LocalDef | undefined => {
    const known = locals.get(scope) ?? new Map<string, LocalDef | undefined>();
    locals.set(scope, known);
    if (!known.has(name)) known.set(name, readLocal(scope, name));
    return known.get(name);
  };

  const answer = (site: RefSite): LocalDef | undefined => {
    const [name] = site.nameParts;
    const holders = nodesAt(root, site.position);
    const token = holders.at(-1);
    if (name === undefined || token?.type !== 'identifier' || token.text !== name) return undefined;
    const { row, column } = token.startPosition;
    if (row !== site.position.row || column !== site.position.column) return undefined;
    if (spellingRefuses(name, holders)) return undefined;
    const scoped = holders.some(
      (node) =>
        node.type === 'type_alias_statement' ||
        typeParameterNames(node.childForFieldName('type_parameters')).includes(name),
    );
    if (scoped) return undefined;
    const chain = chainOf(token);
    const own = chain.find((scope) => scope.kind !== 'typeParams');
    if (own?.kind === 'class') {
      const bases = own.node.childForFieldName('superclasses')?.namedChildren ?? [];
      const body = own.node.childForFieldName('body');
      if (bases.some((child) => child.type !== 'comment')) return undefined;
      if (body !== null && hasDynamicBody(body)) return undefined;
    }
    const local = localOf(deciding(chain, name), name);
    return token.startIndex < (local?.from ?? 0) ? undefined : local;
  };

  let changed = false;
  const out = refSites.map((site) => {
    const local = isCandidate(site) ? answer(site) : undefined;
    if (local === undefined) return site;
    changed = true;
    const { fqn, decorators } = local;
    return {
      ...site,
      localFunction: fqn,
      ...(decorators.length > 0 ? { localFunctionDecorators: decorators } : {}),
    };
  });
  return changed ? out : refSites;
}
