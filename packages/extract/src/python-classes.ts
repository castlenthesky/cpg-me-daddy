// REAL: BMO-244 part 1 (sprint 11A-1, controller decisions 432 and 437): ExtractedFile.pythonClasses,
// the class statements of a Python file read from the source alone, so a resolver can walk a class's
// MRO and find the classes that may derive from it (part 2). Checked against CPython's ast
// (test/fixtures/python-classes/cpython-truth.py).
import type {
  EdgeElement,
  NodeElement,
  PythonClass,
  PythonClassBase,
  PythonClasses,
  PythonClassMember,
  PythonDecorator,
  PythonRename,
  RefSite,
  SyntaxNode,
} from './contract';
import {
  COMPOUND_CLAUSES,
  COMPOUND_STATEMENTS,
  LITERAL_ALL_STRING,
  TARGET_CONTAINERS,
  collectScopeBindings,
  collectTargetNames,
  dottedBase,
  dottedFirstPartBoundOf,
  parameterNames,
  unwrapParens,
  withItemValue,
} from './python';
import { childAround } from './child-around';
import { givesBackOf, returnsSuperGet } from './python-decorators';

const CONDITIONAL = new Set([...COMPOUND_STATEMENTS, ...COMPOUND_CLAUSES]);

const startKey = (row: number, column: number): string => `${String(row)}:${String(column)}`;

const sameNode = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

const notComment = (node: SyntaxNode): boolean => node.type !== 'comment';

/** The nodes from `root` down to `target` (both included), or `[]` when `target` is not below `root`. */
function pathTo(root: SyntaxNode, target: SyntaxNode): readonly SyntaxNode[] {
  const path: SyntaxNode[] = [root];
  let current = root;
  while (!sameNode(current, target)) {
    const next = childAround(current, target);
    if (next === undefined) return [];
    path.push(next);
    current = next;
  }
  return path;
}

function dottedParts(node: SyntaxNode | null): readonly string[] | undefined {
  return dottedBase(node)?.nameParts;
}

function readBase(node: SyntaxNode | null): PythonClassBase {
  if (node === null) return { subscript: false };
  const subscript = node.type === 'subscript';
  const parts = dottedParts(subscript ? node.childForFieldName('value') : node);
  return { ...(parts !== undefined ? { parts } : {}), subscript };
}

function readDecorator(node: SyntaxNode): PythonDecorator {
  const expression = node.namedChildren.find(notComment) ?? null;
  const call = expression?.type === 'call';
  const parts = dottedParts(call ? expression.childForFieldName('function') : expression);
  return { ...(parts !== undefined ? { parts } : {}), call };
}

export function decoratorsOf(
  definition: SyntaxNode,
  parent: SyntaxNode | undefined,
): PythonDecorator[] {
  if (parent?.type !== 'decorated_definition') return [];
  const inner = parent.childForFieldName('definition');
  if (inner === null || !sameNode(inner, definition)) return [];
  return parent.namedChildren.filter((child) => child.type === 'decorator').map(readDecorator);
}

function firstParameter(fn: SyntaxNode): string | undefined {
  const first = fn.childForFieldName('parameters')?.namedChildren.find(notComment);
  if (first === undefined) return undefined;
  if (first.type === 'identifier') return first.text;
  if (first.type === 'default_parameter' || first.type === 'typed_default_parameter') {
    const name = first.childForFieldName('name');
    return name?.type === 'identifier' ? name.text : undefined;
  }
  if (first.type === 'typed_parameter') {
    const inner = first.namedChildren[0];
    return inner?.type === 'identifier' ? inner.text : undefined;
  }
  return undefined;
}

function holdsNonlocal(node: SyntaxNode, name: string): boolean {
  if (
    node.type === 'nonlocal_statement' &&
    node.namedChildren.some((child) => child.type === 'identifier' && child.text === name)
  ) {
    return true;
  }
  return node.namedChildren.some((child) => holdsNonlocal(child, name));
}

function receiverOf(fn: SyntaxNode, first: string | undefined): string | undefined {
  if (first === undefined) return undefined;
  const body = fn.childForFieldName('body');
  if (body === null) return first;
  const scope = collectScopeBindings(body);
  if (scope.bindings.some((binding) => bindsReceiver(body, binding, first))) return undefined;
  if (scope.declared.has(first)) return undefined;
  if (holdsNonlocal(body, first)) return undefined;
  return rebindsReceiver(body, first) ? undefined : first;
}

/** True when `binding` is a binding of `name` that is not a `del` target (`del P` gives P no value). */
const bindsReceiver = (
  body: SyntaxNode,
  binding: ReturnType<typeof collectScopeBindings>['bindings'][number],
  name: string,
): boolean => binding.name === name && !isDeleteTarget(pathTo(body, binding.node));

/** RECEIVER's last two clauses: `name` may be another binding at a call that has the scope of `node`. */
const rebindsReceiver = (node: SyntaxNode, name: string): boolean =>
  rebindsInScope(node, name) || classLambdaNames(node, name);

const holdsIdentifier = (node: SyntaxNode, name: string): boolean =>
  (node.type === 'identifier' && node.text === name) ||
  node.namedChildren.some((child) => holdsIdentifier(child, name));

/** True when a lambda anywhere below `node` (not in a def's body) holds an identifier `name`. */
function lambdaNames(node: SyntaxNode, name: string): boolean {
  if (node.type === 'lambda') return holdsIdentifier(node, name);
  const skipped = node.type === 'function_definition' ? node.childForFieldName('body') : null;
  return node.namedChildren.some(
    (child) => !(skipped !== null && sameNode(child, skipped)) && lambdaNames(child, name),
  );
}

/** True when the body of a class below `node` (not in a def's body) holds a lambda that names `name`. */
function classLambdaNames(node: SyntaxNode, name: string): boolean {
  const body = node.type === 'class_definition' ? node.childForFieldName('body') : null;
  if (body !== null && lambdaNames(body, name)) return true;
  const skipped =
    node.type === 'function_definition' || node.type === 'class_definition'
      ? node.childForFieldName('body')
      : null;
  return node.namedChildren.some(
    (child) => !(skipped !== null && sameNode(child, skipped)) && classLambdaNames(child, name),
  );
}

/** True when the def `g` makes `name` its own: a parameter, a binding, a declaration or a rebinding scope. */
function rebindsIn(g: SyntaxNode, name: string): boolean {
  if (parameterNames(g.childForFieldName('parameters')).includes(name)) return true;
  const body = g.childForFieldName('body');
  if (body === null) return false;
  const scope = collectScopeBindings(body);
  return (
    scope.bindings.some((binding) => binding.name === name) ||
    scope.declared.has(name) ||
    rebindsReceiver(body, name)
  );
}

/**
 * The ids of the METHOD nodes of the nested defs of a method body in whose scope the receiver `name` is
 * still the method's parameter (CAPTURES): a def that rebinds it, and every def inside that one, is left out.
 */
function capturesOf(body: SyntaxNode, name: string, lookups: Lookups): string[] {
  const ids: string[] = [];
  const visit = (node: SyntaxNode): void => {
    const own = node.type === 'class_definition' ? node.childForFieldName('body') : null;
    for (const child of node.namedChildren) {
      if (own !== null && sameNode(child, own)) continue;
      if (child.type !== 'function_definition') {
        visit(child);
      } else if (!rebindsIn(child, name)) {
        const at = child.childForFieldName('name');
        const method =
          at === null
            ? undefined
            : lookups.methodAt.get(startKey(at.startPosition.row, at.startPosition.column));
        if (method !== undefined) ids.push(method.id);
        visit(child);
      }
    }
  };
  visit(body);
  return ids;
}

/**
 * REAL: a lambda parameter, comprehension target or walrus naming `name`, searched through F's body
 * but not into the `body` field of a nested function or class (their own scopes).
 */
function rebindsInScope(node: SyntaxNode, name: string): boolean {
  if (
    node.type === 'lambda' &&
    parameterNames(node.childForFieldName('parameters')).includes(name)
  ) {
    return true;
  }
  if (node.type === 'for_in_clause') {
    const names: string[] = [];
    collectTargetNames(node.childForFieldName('left'), names);
    if (names.includes(name)) return true;
  }
  if (node.type === 'named_expression') {
    const target = node.childForFieldName('name');
    if (target?.type === 'identifier' && target.text === name) return true;
  }
  const skipped =
    node.type === 'function_definition' || node.type === 'class_definition'
      ? node.childForFieldName('body')
      : null;
  return node.namedChildren.some(
    (child) => !(skipped !== null && sameNode(child, skipped)) && rebindsInScope(child, name),
  );
}

const isName = (node: SyntaxNode | null, name: string): boolean =>
  node !== null && unwrapParens(node).type === 'identifier' && unwrapParens(node).text === name;

const argumentsOf = (call: SyntaxNode): readonly SyntaxNode[] => {
  const args = call.childForFieldName('arguments');
  return args?.type === 'argument_list' ? args.namedChildren.filter(notComment) : [];
};

/** The identifier an ARGUMENT spells as a string literal; undefined for anything else. */
function spelledName(arg: SyntaxNode | undefined): string | undefined {
  if (arg === undefined) return undefined;
  const inner = unwrapParens(arg);
  if (inner.type !== 'string') return undefined;
  return LITERAL_ALL_STRING.exec(inner.text)?.[2];
}

function isDict(node: SyntaxNode | null, w: string): boolean {
  if (node === null) return false;
  const inner = unwrapParens(node);
  if (inner.type === 'attribute') {
    return (
      isName(inner.childForFieldName('object'), w) &&
      inner.childForFieldName('attribute')?.text === '__dict__'
    );
  }
  if (inner.type !== 'call') return false;
  if (inner.childForFieldName('function')?.text !== 'vars') return false;
  if (inner.childForFieldName('function')?.type !== 'identifier') return false;
  const args = argumentsOf(inner);
  return args.length === 1 && isName(args[0] ?? null, w);
}

interface WriteEvent {
  readonly row: number;
  readonly column: number;
  readonly name: string | undefined;
  /** The def that writes may hold the class in its first parameter. */
  readonly onClass?: boolean;
}

/** The defs that take the class without a decorator (the data model's 3.3.1, 3.3.3 and 3.3.5). */
const TAKES_CLASS = new Set(['__new__', '__init_subclass__', '__class_getitem__']);
/** The decorators that hand the def an object of the class, never the class. */
const TAKES_OBJECT = /^(?:property|cached_property|getter|setter|deleter)$/;

/** The name a `subscript` spells as its only key; undefined for any other key (dynamic). */
function subscriptKeyName(subscript: SyntaxNode, value: SyntaxNode | null): string | undefined {
  const keys = subscript.namedChildren.filter(
    (child) => notComment(child) && !(value !== null && sameNode(child, value)),
  );
  return keys.length === 1 ? spelledName(keys[0]) : undefined;
}

function targetEvents(target: SyntaxNode | null, w: string, out: WriteEvent[]): void {
  if (target === null) return;
  const at = { row: target.startPosition.row, column: target.startPosition.column };
  if (target.type === 'attribute') {
    if (isName(target.childForFieldName('object'), w)) {
      out.push({ ...at, name: target.childForFieldName('attribute')?.text });
    }
    return;
  }
  if (target.type === 'subscript') {
    const value = target.childForFieldName('value');
    if (isDict(value, w)) out.push({ ...at, name: subscriptKeyName(target, value) });
    return;
  }
  if (!TARGET_CONTAINERS.has(target.type)) return;
  for (const child of target.namedChildren) targetEvents(child, w, out);
}

function callEvent(call: SyntaxNode, w: string, out: WriteEvent[]): void {
  const at = { row: call.startPosition.row, column: call.startPosition.column };
  const fn = call.childForFieldName('function');
  if (fn === null) return;
  const args = argumentsOf(call);
  if (fn.type === 'identifier' && fn.text === 'setattr') {
    if (isName(args[0] ?? null, w)) out.push({ ...at, name: spelledName(args[1]) });
    return;
  }
  if (fn.type !== 'attribute') return;
  const attribute = fn.childForFieldName('attribute')?.text;
  const object = fn.childForFieldName('object');
  if (attribute === '__setattr__') {
    const inner = object === null ? null : unwrapParens(object);
    const viaSuper =
      inner?.type === 'call' &&
      inner.childForFieldName('function')?.type === 'identifier' &&
      inner.childForFieldName('function')?.text === 'super';
    if (isName(object, w) || viaSuper) out.push({ ...at, name: spelledName(args[0]) });
    else if (isName(args[0] ?? null, w)) out.push({ ...at, name: spelledName(args[1]) });
    return;
  }
  if (!isDict(object, w)) return;
  if (attribute === 'update') out.push({ ...at, name: undefined });
  if (attribute === 'setdefault' || attribute === '__setitem__') {
    out.push({ ...at, name: spelledName(args[0]) });
  }
}

function writeEvents(node: SyntaxNode, w: string, out: WriteEvent[]): void {
  switch (node.type) {
    case 'assignment':
      if (node.childForFieldName('right') !== null) {
        targetEvents(node.childForFieldName('left'), w, out);
      }
      break;
    case 'augmented_assignment':
    case 'for_statement':
    case 'for_in_clause':
      targetEvents(node.childForFieldName('left'), w, out);
      break;
    case 'with_item': {
      const value = withItemValue(node);
      if (value?.type === 'as_pattern') targetEvents(value.childForFieldName('alias'), w, out);
      break;
    }
    case 'delete_statement':
      for (const child of node.namedChildren) targetEvents(child, w, out);
      break;
    case 'call':
      callEvent(node, w, out);
      break;
    default:
      break;
  }
  for (const child of node.namedChildren) writeEvents(child, w, out);
}

const DYNAMIC_ARGLESS = new Set(['locals', 'vars']);
const DYNAMIC_ANY = new Set(['exec', 'eval']);
const OWN_SCOPE_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['function_definition', ['body', 'type_parameters']],
  ['class_definition', ['body', 'type_parameters']],
  ['lambda', ['body']],
]);

function isDynamicCall(node: SyntaxNode): boolean {
  if (node.type !== 'call') return false;
  const fn = node.childForFieldName('function');
  if (fn?.type !== 'identifier') return false;
  if (DYNAMIC_ANY.has(fn.text)) return true;
  if (!DYNAMIC_ARGLESS.has(fn.text)) return false;
  const args = node.childForFieldName('arguments');
  return args !== null && args.namedChildren.every((child) => child.type === 'comment');
}

export function hasDynamicBody(node: SyntaxNode): boolean {
  if (node.type === 'ERROR') return false;
  if (isDynamicCall(node)) return true;
  const ownScope = (OWN_SCOPE_FIELDS.get(node.type) ?? []).flatMap((field) => {
    const child = node.childForFieldName(field);
    return child === null ? [] : [child];
  });
  return node.namedChildren.some(
    (child) => !ownScope.some((own) => sameNode(own, child)) && hasDynamicBody(child),
  );
}

function isDeleteTarget(path: readonly SyntaxNode[]): boolean {
  for (let i = path.length - 2; i >= 0; i--) {
    const type = path[i]?.type ?? '';
    if (type === 'delete_statement') return true;
    if (!TARGET_CONTAINERS.has(type)) return false;
  }
  return false;
}

function memberKind(
  binding: {
    readonly imported: boolean;
    readonly annotationOnly?: true;
    readonly node: SyntaxNode;
  },
  path: readonly SyntaxNode[],
): PythonClassMember['kind'] {
  if (binding.imported) return 'import';
  if (binding.annotationOnly === true) return 'annotation';
  const parent = path[path.length - 2];
  const nameField = parent?.childForFieldName('name');
  if (nameField !== null && nameField !== undefined && sameNode(nameField, binding.node)) {
    if (parent?.type === 'function_definition') return 'def';
    if (parent?.type === 'class_definition') return 'class';
  }
  return isDeleteTarget(path) ? 'del' : 'assign';
}

interface Lookups {
  /** Decision 278's dotted-site rule for this file, built on first use (it walks the tree). */
  readonly dottedBound: () => (node: SyntaxNode, name: string) => boolean;
  readonly typeAt: ReadonlyMap<string, { readonly id: string; readonly fqn: string | undefined }>;
  readonly methodAt: ReadonlyMap<string, { readonly id: string; readonly fqn: string | undefined }>;
  /** The first `base` site of each TYPE_DECL at each place, by `baseKey`. */
  readonly baseSites: ReadonlyMap<string, RefSite>;
}

const baseKey = (nodeId: string, row: number, column: number): string =>
  `${startKey(row, column)} ${nodeId}`;

function baseSitesOf(refSites: readonly RefSite[]): ReadonlyMap<string, RefSite> {
  const sites = new Map<string, RefSite>();
  for (const site of refSites) {
    if (site.kind !== 'base') continue;
    const key = baseKey(site.nodeId, site.position.row, site.position.column);
    if (!sites.has(key)) sites.set(key, site);
  }
  return sites;
}

function lookupsOf(nodes: readonly NodeElement[], edges: readonly EdgeElement[]) {
  const defines = new Map<string, string>();
  for (const edge of edges) {
    if (edge.type === 'DEFINES' && edge.from.by === 'id' && edge.to.by === 'fqn') {
      defines.set(edge.from.key, edge.to.key);
    }
  }
  const typeAt = new Map<string, { id: string; fqn: string | undefined }>();
  const methodAt = new Map<string, { id: string; fqn: string | undefined }>();
  for (const node of nodes) {
    const range = node.nameRange;
    if (range === undefined) continue;
    const key = startKey(range.startRow, range.startColumn);
    const target =
      node.label === 'TYPE_DECL' ? typeAt : node.label === 'METHOD' ? methodAt : undefined;
    if (target === undefined || target.has(key)) continue;
    target.set(key, { id: node.id, fqn: defines.get(node.id) });
  }
  return { typeAt, methodAt };
}

function readMember(
  body: SyntaxNode,
  binding: ReturnType<typeof collectScopeBindings>['bindings'][number],
  lookups: Lookups,
  writes: WriteEvent[],
): PythonClassMember {
  const path = pathTo(body, binding.node);
  const kind = memberKind(binding, path);
  const conditional = path.slice(1, -1).some((node) => CONDITIONAL.has(node.type));
  const member = { name: binding.name, kind, conditional };
  const nameStart = startKey(binding.node.startPosition.row, binding.node.startPosition.column);
  if (kind === 'class') {
    const fqn = lookups.typeAt.get(nameStart)?.fqn;
    return { ...member, ...(fqn !== undefined ? { fqn } : {}) };
  }
  if (kind !== 'def') return member;
  const fn = path[path.length - 2];
  if (fn === undefined) return member;
  const method = lookups.methodAt.get(nameStart);
  const first = firstParameter(fn);
  const receiver = receiverOf(fn, first);
  const fnBody = fn.childForFieldName('body');
  const captures =
    receiver !== undefined && fnBody !== null ? capturesOf(fnBody, receiver, lookups) : [];
  const decorators = decoratorsOf(fn, path[path.length - 3]);
  if (first !== undefined && fnBody !== null) {
    const events: WriteEvent[] = [];
    writeEvents(fnBody, first, events);
    const onClass =
      TAKES_CLASS.has(binding.name) ||
      decorators.some(({ parts }) => !TAKES_OBJECT.test(parts?.at(-1) ?? ''));
    writes.push(...events.map((event) => ({ ...event, onClass })));
  }
  return {
    ...member,
    decorators,
    ...(method?.fqn !== undefined ? { fqn: method.fqn } : {}),
    ...(method !== undefined ? { node: method.id } : {}),
    ...(receiver !== undefined ? { receiver } : {}),
    ...(captures.length > 0 ? { captures } : {}),
    ...(binding.name === '__get__' && fnBody !== null && returnsSuperGet(fnBody)
      ? { superGet: true as const }
      : {}),
  };
}

/** A metaclass value read as a base, `boundLocally` when a dotted one's first name may not be the import. */
function readMetaclass(value: SyntaxNode | null, lookups: Lookups): PythonClassBase {
  const base = readBase(value);
  const [first, second] = base.parts ?? [];
  if (first === undefined || second === undefined || value === null) return base;
  const last = dottedBase(value.type === 'subscript' ? value.childForFieldName('value') : value);
  if (last === undefined || !lookups.dottedBound()(last.nameNode, first)) return base;
  return { ...base, boundLocally: true };
}

function readClass(
  node: SyntaxNode,
  ancestors: readonly SyntaxNode[],
  lookups: Lookups,
): PythonClass | undefined {
  const nameNode = node.childForFieldName('name');
  if (nameNode === null) return undefined;
  const position = { row: nameNode.startPosition.row, column: nameNode.startPosition.column };
  const parent = ancestors[ancestors.length - 1];
  const definition = parent?.childForFieldName('definition') ?? null;
  const decorated =
    parent?.type === 'decorated_definition' && definition !== null && sameNode(definition, node);
  const statement = decorated ? parent : node;
  const statementAncestors = decorated ? ancestors.slice(0, -1) : ancestors;
  const damaged = statement.hasError === true || statementAncestors.some((a) => a.type === 'ERROR');

  const scope = ancestors
    .toReversed()
    .find(
      (a) =>
        a.type === 'function_definition' || a.type === 'lambda' || a.type === 'class_definition',
    );
  const container =
    scope === undefined ? 'module' : scope.type === 'class_definition' ? 'class' : 'function';

  const decl = lookups.typeAt.get(startKey(position.row, position.column));
  const typeFqn = decl?.fqn;

  const supers = node.childForFieldName('superclasses');
  const bases: PythonClassBase[] = [];
  let metaclass: PythonClassBase | undefined;
  let splat = false;
  for (const child of supers?.namedChildren ?? []) {
    if (child.type === 'comment' || child.type === 'line_continuation') continue;
    if (child.type === 'dictionary_splat') {
      splat = true;
    } else if (child.type === 'keyword_argument') {
      if (metaclass === undefined && child.childForFieldName('name')?.text === 'metaclass') {
        metaclass = readMetaclass(child.childForFieldName('value'), lookups);
      }
    } else {
      const base = readBase(child);
      const last =
        base.parts === undefined
          ? undefined
          : dottedBase(child.type === 'subscript' ? child.childForFieldName('value') : child)
              ?.nameNode;
      const site =
        last !== undefined && decl !== undefined
          ? lookups.baseSites.get(
              baseKey(decl.id, last.startPosition.row, last.startPosition.column),
            )
          : undefined;
      bases.push({
        ...base,
        ...(site !== undefined ? { site: site.id } : {}),
        ...(site?.boundLocally === true ? { boundLocally: true as const } : {}),
        ...(site?.reaches !== undefined ? { reaches: site.reaches } : {}),
      });
    }
  }
  metaclass ??= splat ? { subscript: false } : undefined;

  const body = node.childForFieldName('body');
  const events: WriteEvent[] = [];
  const members: PythonClassMember[] = [];
  if (body !== null) {
    const scoped = collectScopeBindings(body);
    for (const binding of scoped.bindings) {
      if (scoped.declared.has(binding.name)) continue;
      members.push(readMember(body, binding, lookups, events));
    }
  }
  const ordered = events.toSorted((a, b) => a.row - b.row || a.column - b.column);
  const namesOf = (list: readonly WriteEvent[]): string[] => [
    ...new Set(list.flatMap((event) => event.name ?? [])),
  ];
  const onClass = ordered.filter((event) => event.onClass === true);
  const classWrites = namesOf(onClass);
  const isDynamic = (event: WriteEvent): boolean => event.name === undefined;

  return {
    name: nameNode.text,
    position,
    ...(typeFqn !== undefined ? { typeFqn } : {}),
    container,
    ...(damaged ? { damaged: true as const } : {}),
    decorators: decorated ? decoratorsOf(node, parent) : [],
    bases,
    ...(metaclass !== undefined ? { metaclass } : {}),
    members,
    writes: namesOf(ordered),
    ...(events.some(isDynamic) ? { dynamicWrites: true as const } : {}),
    ...(classWrites.length > 0 ? { classWrites } : {}),
    ...(onClass.some(isDynamic) ? { dynamicClassWrites: true as const } : {}),
    ...(body !== null && hasDynamicBody(body) ? { dynamicBody: true as const } : {}),
  };
}

function readRename(node: SyntaxNode): PythonRename | undefined {
  const name = node.childForFieldName('name');
  const alias = node.childForFieldName('alias');
  if (name?.type !== 'dotted_name' || alias?.type !== 'identifier') return undefined;
  const idents = name.namedChildren.filter((child) => child.type === 'identifier');
  const only = idents[0];
  if (idents.length !== 1 || only === undefined || alias.text === only.text) return undefined;
  return { imported: only.text, local: alias.text };
}

/**
 * The class statements of the Python tree `root` (C-EXTRACT ExtractedFile.pythonClasses); `nodes`,
 * `edges` and `refSites` are the same extraction's. Undefined when `root` is an `ERROR` node, or when
 * the tree has no class statement and no rename.
 *
 * Classes: one PythonClass per `class_definition` node of the tree that has a `name` field, at any
 * depth (in a function, a class, a compound block, an ERROR node), in pre-order (a class before the
 * classes inside it; source order otherwise). Its STATEMENT is its parent when that is a
 * `decorated_definition` whose `definition` field it is, else the class node itself.
 * - `name`: the `name` field's text. `position`: that field's start (row, column).
 * - `typeFqn`: the `to.key` of the DEFINES edge (from `by: 'id'`, to `by: 'fqn'`) whose `from.key`
 *   is the id of a TYPE_DECL node of `nodes` whose `nameRange` starts at `position`; absent when
 *   there is no such node or edge.
 * - `container`: walking up from the class node's parent, the first `function_definition` or
 *   `lambda` met gives `function`, the first `class_definition` met gives `class`; neither (the
 *   module reached) gives `module`.
 * - `damaged: true` when the STATEMENT's `hasError` is true or some ancestor of it has type `ERROR`.
 * - `decorators`: when the STATEMENT is a `decorated_definition`, one PythonDecorator per
 *   `decorator` named child, in order; else `[]`. A decorator's EXPRESSION is its first named child
 *   that is not a `comment`. `call`: the EXPRESSION is a `call`. `parts`: the dotted name (below)
 *   the EXPRESSION is, or for a `call` its `function` field is; absent when it is none.
 * - `bases`: for each named child X of the `superclasses` field in order, except a
 *   `keyword_argument`, a `dictionary_splat` and a `comment`: `parts` the dotted name X is, or, when
 *   X is a `subscript`, the dotted name its `value` field is (absent when it is none); `subscript`
 *   true exactly when X is a `subscript`; `site` the `id` of the RefSite of `refSites` with `kind`
 *   `base`, `nodeId` the TYPE_DECL node's id (the one `typeFqn` comes from) and `position` the start
 *   of the last segment's identifier, when `parts` is present and there is one; `boundLocally:
 *   true` when that site carries it.
 * - `metaclass`: the first `keyword_argument` of `superclasses` whose `name` field's text is
 *   `metaclass`: its `value` field read as a base is (`parts`, `subscript`; never `site`, as it has
 *   no RefSite), with `boundLocally: true` when `parts` has two or more elements and decision 278's
 *   dotted-site rule (python.ts's `dottedFirstPartBound` of `root`) answers true for the first part
 *   at the last segment's identifier, as Pass B asks it of a base (BMO-256, controller decision 482);
 *   else, when `superclasses` has a `dictionary_splat` named child, `{ subscript: false }`; else
 *   absent.
 * - `members`: the bindings of the class's `body` field by collectScopeBindings' region rule
 *   (python.ts: the same forms, searched the same way, never inside an ERROR node, not into a nested
 *   def's or class's body, a lambda's parameters only, a comprehension's for-in targets not), in
 *   its order, with NO import-fallback removal (decision 166 is not applied) and annotation-only
 *   bindings KEPT; then each binding whose name a `global` or `nonlocal` statement of the body's own
 *   scope declares is dropped. Each binding gives a PythonClassMember:
 *   - `kind`: `import` for an import binding; `annotation` for an annotation-only one; `def` when the
 *     binding's identifier is the `name` field of a `function_definition`; `class` when it is the
 *     `name` field of a `class_definition`; `del` when the identifier is a target of a
 *     `delete_statement` (a named child of it, or reached from one through `TARGET_CONTAINERS`; a walrus
 *     inside a deleted subscript is no target); `assign` otherwise.
 *   - `conditional`: true when, walking up from the binding's node (its identifier, or the import
 *     statement) to the class's `body` block (exclusive), some node has a type among
 *     `if_statement`, `for_statement`, `while_statement`, `try_statement`, `with_statement`,
 *     `match_statement`, `elif_clause`, `else_clause`, `except_clause`, `finally_clause`,
 *     `case_clause`.
 *   - for `def` (its `function_definition` F): `decorators` as for a class, from F's parent when it is
 *     a `decorated_definition` whose `definition` is F (else `[]`); `fqn` and `node` from the METHOD
 *     node of `nodes` whose `nameRange` starts at F's `name` start and its DEFINES edge (`node` the
 *     METHOD's id, `fqn` the edge's `to.key`; each absent when missing); `receiver` per RECEIVER;
 *     `captures` per CAPTURES.
 *   - for `class` (its `class_definition`): `fqn` from the TYPE_DECL node whose `nameRange` starts at
 *     its `name` start and its DEFINES edge, absent when missing. Never `decorators`, `node`,
 *     `receiver`, `captures`.
 * - `writes`, `dynamicWrites`: per WRITES, over the `def` members' function_definitions.
 * - `dynamicBody: true` when the class's `body`, searched over every named child of a nested
 *   `function_definition` or `class_definition` but its `body` and `type_parameters` fields, and of a
 *   nested `lambda` but its `body` field (those run in their own scopes; the rest of a header runs in
 *   the class scope, decision 447), and not entering an `ERROR` node, holds a `call` whose `function`
 *   is an `identifier` with text `exec` or `eval` (any arguments), or `locals` or `vars` with an
 *   `arguments` field that has no named child other than a `comment`.
 *
 * FIRST PARAMETER of a function_definition F: the first named child of F's `parameters` field that is
 * not a `comment`, when it is an `identifier` (its text), a `default_parameter` or a
 * `typed_default_parameter` (its `name` field's text, when an `identifier`), or a `typed_parameter`
 * whose first named child is an `identifier` (that text). None otherwise (no parameter, a
 * `list_splat_pattern`, a `dictionary_splat_pattern`, a `keyword_separator`, a splat
 * `typed_parameter`).
 *
 * RECEIVER of F: its FIRST PARAMETER P, unless F's `body`:
 * - binds P by collectScopeBindings' rule (any form, imports and annotation-only bindings included,
 *   no import-fallback removal), other than as a `del` target (the `kind` rule's `del`; BMO-256,
 *   controller decision 482): `del P` gives P no other value, a later read raises UnboundLocalError;
 * - or declares P in a `global` or `nonlocal` statement of its own scope;
 * - or holds, at any depth (nested function, lambda and class bodies included), a
 *   `nonlocal_statement` with an `identifier` named child P;
 * - or (BMO-244 part 2, controller decision 457a: a call there has F's scope as its site's scope, yet
 *   P there is another binding) holds, searched through every named child except the `body` field of
 *   a `function_definition` or `class_definition` below F's body (their own scopes; their decorators,
 *   parameters with their defaults, return type, type parameters and superclasses run in F's scope
 *   and are searched), any of:
 *   - a `lambda` whose `parameters` field has a named child that is an `identifier` with text P, a
 *     `default_parameter` whose `name` field is one, or a `list_splat_pattern` or
 *     `dictionary_splat_pattern` whose named child is one;
 *   - a `for_in_clause` whose `left` field binds P by the target rule collectScopeBindings applies to
 *     a `for_statement`'s `left` (python.ts's collectTargetBindings);
 *   - a `named_expression` whose `name` field is an `identifier` with text P (one inside a lambda binds
 *     the lambda; one in a default of a nested function binds F);
 * - or (BMO-256, controller decision 482) holds, in the `body` of a `class_definition` below F's body (at
 *   any depth, but not in a `function_definition`'s `body`), a `lambda` with an `identifier` of text P
 *   anywhere in it: a call there has F's scope too, yet P may be the lambda's own or a comprehension's
 *   around it, and the class mangles a `__name` read through P.
 * Absent when F has no FIRST PARAMETER or one of these holds.
 *
 * CAPTURES of F (BMO-256, controller decision 482): the nested defs of F in whose own scope the name P is
 * F's parameter, read through its closure cell. Only when F has a RECEIVER P. Search F's `body`
 * through every named child, at any depth, but not into the `body` field of a `class_definition` (a def
 * there mangles a `__name` by that class, and a method there has a receiver of its own). At each
 * `function_definition` G met, G REBINDS P when:
 * - some parameter of G, of any kind, is named P (python.ts's parameterNames);
 * - or G's `body` binds P by collectScopeBindings' rule, in any form, a `del` target included (it makes P
 *   local to G);
 * - or G's `body` declares P in a `global` or `nonlocal` statement of its own scope;
 * - or G's `body` holds what one of RECEIVER's last two clauses names for P, searched as there.
 * When G REBINDS P, neither G nor any def inside G is listed. Otherwise G is listed, and the search goes
 * on into G's `body`, so a def in G is listed too when it does not REBIND P. `captures` holds the id of
 * the METHOD node of `nodes` whose `nameRange` starts at G's `name` start, per listed G in pre-order; a
 * G with no such node is left out. Absent when it would be empty. G is listed whether or not it reads
 * P.
 *
 * WRITES: for each `def` member's function_definition F with a FIRST PARAMETER W, every node of F's
 * `body` at any depth (nested function, lambda, class and comprehension bodies included) is read;
 * A node IS W when, its enclosing parentheses removed (python.ts's unwrapParens), it is an
 * `identifier` with text W (CPython reads `(self)` as `self`). W's writes are:
 * - (target) an `attribute` node whose `object` IS W, reached through
 *   `TARGET_CONTAINERS` (python.ts: pattern_list, tuple_pattern, list_pattern, list_splat_pattern,
 *   tuple, list, list_splat, expression_list, parenthesized_expression, as_pattern_target) from:
 *   the `left` field of an `assignment` that has a `right` field, or of an `augmented_assignment`;
 *   the `left` field of a `for_statement` or a `for_in_clause`; the `alias` field of an
 *   `as_pattern` that is a `with_item`'s value; a named child of a `delete_statement`. It writes the
 *   `attribute` field's text.
 * - (setattr) a `call` whose `function` is the `identifier` `setattr` and whose first ARGUMENT IS W:
 *   writes the NAME its second ARGUMENT spells, else is dynamic.
 * - (__setattr__) a `call` whose `function` is an `attribute` whose `attribute` text is
 *   `__setattr__`: when that `attribute`'s `object` IS W, or is a `call` whose `function` is the
 *   `identifier` `super`: writes the NAME its first ARGUMENT spells, else is dynamic; otherwise,
 *   when its first ARGUMENT IS W: writes the NAME its second ARGUMENT spells, else is dynamic;
 *   otherwise nothing.
 * - (dict) a `subscript` whose `value` is a DICT, reached as a target is in (target): writes the NAME
 *   its key spells when it has exactly one `subscript` field child and that child spells one (as an
 *   ARGUMENT does, below; BMO-256, controller decision 482), else is dynamic. A `call` whose `function`
 *   is an `attribute` with `object` a DICT and `attribute` text `setdefault` or `__setitem__`: writes
 *   the NAME its first ARGUMENT spells, else is dynamic; with `attribute` text `update`: dynamic,
 *   whatever its ARGUMENTS. A node is a DICT when, its enclosing parentheses removed, it is an
 *   `attribute` whose `object` IS W and whose `attribute` text is `__dict__`, or a `call` whose
 *   `function` is the `identifier` `vars` and whose only ARGUMENT IS W.
 * An ARGUMENT is a named child of the call's `arguments` field that is not a `comment`, in order.
 * The NAME an ARGUMENT spells: when, its enclosing parentheses removed, it is a `string` whose text
 * matches python.ts's LITERAL_ALL_STRING (`^[uUrR]?('''|"""|'|")` + an identifier + the same quote,
 * the `__all__` rule), that identifier; none for anything else (an f-string, a concatenation, a
 * name, a keyword argument, a missing argument), which makes the write dynamic.
 * A write's place is the start of the node that makes it: the target `attribute` or `subscript`, or
 * the `call`. `writes` lists each written name once, in the order of its first write's place over
 * all the class's `def` members; `dynamicWrites: true` when some write is dynamic.
 * `classWrites` and `dynamicClassWrites` are the same over the `def` members that MAY TAKE THE CLASS, so
 * that W may be the class itself (BMO-271, controller decision 526): one named `__new__`,
 * `__init_subclass__` or `__class_getitem__`, and one with a decorator, unless the last part of every
 * decorator's name is `property`, `cached_property`, `getter`, `setter` or `deleter`, which hand the def
 * an object. Each is absent when it would be empty or false. `superGet`: python-decorators.ts.
 *
 * Renames: every `aliased_import` named child of an `import_from_statement` anywhere in the tree
 * (ERROR nodes included), in source order, whose `name` field is a `dotted_name` with exactly one
 * `identifier` named child N and whose `alias` field is an `identifier` A with text other than N's:
 * `{ imported: N, local: A }`.
 *
 * DOTTED NAME of a node: an `identifier` with non-empty text gives `[text]`; an `attribute` whose
 * `object` gives a dotted name and whose `attribute` is an `identifier` with non-empty text gives
 * that name plus the text; anything else gives none (decision 118, as dottedBase reads a base).
 */
export function pythonClassesOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
  refSites: readonly RefSite[],
): PythonClasses | undefined {
  if (root.type === 'ERROR') return undefined;
  let dottedBound: ReturnType<Lookups['dottedBound']> | undefined;
  const lookups: Lookups = {
    ...lookupsOf(nodes, edges),
    baseSites: baseSitesOf(refSites),
    dottedBound: () => (dottedBound ??= dottedFirstPartBoundOf(root)),
  };
  const classes: PythonClass[] = [];
  const renames: PythonRename[] = [];
  const ancestors: SyntaxNode[] = [];
  const walk = (node: SyntaxNode): void => {
    if (node.type === 'class_definition') {
      const read = readClass(node, ancestors, lookups);
      if (read !== undefined) classes.push(read);
    } else if (node.type === 'import_from_statement') {
      for (const child of node.namedChildren) {
        if (child.type !== 'aliased_import') continue;
        const rename = readRename(child);
        if (rename !== undefined) renames.push(rename);
      }
    }
    ancestors.push(node);
    for (const child of node.namedChildren) walk(child);
    ancestors.pop();
  };
  walk(root);
  const givesBack = givesBackOf(root);
  return classes.length === 0 && renames.length === 0 && givesBack.length === 0
    ? undefined
    : { classes, renames, ...(givesBack.length > 0 ? { givesBack } : {}) };
}
