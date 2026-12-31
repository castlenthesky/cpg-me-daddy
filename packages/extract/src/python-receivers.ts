// REAL. Python's typed receivers (BMO-265, controller decision 506): `RefSite.pythonReceiver` and
// `PythonClasses.variables` (C-EXTRACT), the classes the source names for the value of `x` in `x.m()`. A
// pure syntax pass wired in extractor.ts for the `python` grammar: no I/O, no cross-file knowledge.
import type { PythonValueType, PythonVariable, RefSite, SyntaxNode } from './contract';
import { type Scope, scopeModel } from './python-dotted';
import { nodesAt, scopeDeciding } from './python-local-functions';
import {
  collectScopeBindings,
  dottedBase,
  importBindingsOf,
  scopeReaders,
  TARGET_CONTAINERS,
  typeParameterNames,
  unwrapParens,
  withoutImportFallbacks,
} from './python';

/** What one binding of a name says of its value; `{}`: it leaves none (`del`). */
interface Form {
  readonly value?: SyntaxNode;
  /** The annotation of a parameter, or the class an `except` catches: the value's own type. */
  readonly type?: SyntaxNode;
  /** The annotation of an assignment: it declares the variable. */
  readonly declared?: SyntaxNode;
  /** The binding is a class statement. */
  readonly isClass?: true;
}
/** A binding, or an annotation alone (`x: T`), which binds nothing. */
interface Binding {
  readonly node: SyntaxNode;
  readonly form: Form | undefined;
  /** A write of the module name in a function or class body that declares it `global`. */
  readonly foreign: boolean;
  /** An import's fallback (decision 166): no read counts it; another file learns of it. */
  readonly fallback?: boolean;
}

/** A value the source names no class for. */
const UNREAD: PythonValueType = {};
/** Bindings read for one receiver before its value counts as unread: alias chains can branch. */
const MAX_STEPS = 500;
const WRAPPERS = new Set(['Optional', 'Union', 'Annotated', 'Final', 'ClassVar']);

/**
 * The forms of the file's bindings, by the start of the identifier each one binds, and the `x` of
 * every `x.m = ...` under `x.m`.
 */
function formsOf(root: SyntaxNode): {
  readonly forms: ReadonlyMap<number, Form>;
  readonly attributeWrites: ReadonlyMap<string, readonly SyntaxNode[]>;
} {
  const forms = new Map<number, Form>();
  const attributeWrites = new Map<string, SyntaxNode[]>();
  const put = (name: SyntaxNode | null | undefined, form: Form): void => {
    if (name?.type === 'identifier') forms.set(name.startIndex, form);
  };
  const walk = (node: SyntaxNode): void => {
    const type = node.childForFieldName('type');
    switch (node.type) {
      case 'assignment': {
        let value = node.childForFieldName('right');
        while (value?.type === 'assignment') value = value.childForFieldName('right');
        const left = node.childForFieldName('left');
        const object = left?.type === 'attribute' ? left.childForFieldName('object') : null;
        if (left !== null && object?.type === 'identifier') {
          const key = `${object.text}.${left.childForFieldName('attribute')?.text ?? ''}`;
          attributeWrites.set(key, [...(attributeWrites.get(key) ?? []), object]);
        }
        put(left, {
          ...(value !== null ? { value } : {}),
          ...(type !== null ? { declared: type } : {}),
        });
        break;
      }
      case 'named_expression': {
        const value = node.childForFieldName('value');
        if (value !== null) put(node.childForFieldName('name'), { value });
        break;
      }
      case 'typed_parameter':
        if (type !== null) put(node.namedChildren[0], { type });
        break;
      case 'typed_default_parameter':
        if (type !== null) put(node.childForFieldName('name'), { type });
        break;
      case 'except_clause': {
        const pattern = node.namedChildren.find((child) => child.type === 'as_pattern');
        const caught = pattern?.namedChildren[0];
        if (caught !== undefined && !/^except\s*\*/.test(node.text.slice(0, 16)))
          put(pattern?.childForFieldName('alias')?.namedChildren[0], { type: caught });
        break;
      }
      case 'delete_statement':
        for (const child of node.namedChildren) put(child, {});
        break;
      case 'class_definition':
        put(node.childForFieldName('name'), { isClass: true });
        break;
      default:
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
  return { forms, attributeWrites };
}

/** The identifiers a def's parameters bind. */
function parameterNodes(params: SyntaxNode | null): SyntaxNode[] {
  return (params?.namedChildren ?? []).flatMap((child) => {
    let name: SyntaxNode | null | undefined = child;
    while (name !== undefined && name !== null && name.type !== 'identifier')
      name = name.childForFieldName('name') ?? name.namedChildren[0];
    return name === undefined || name === null ? [] : [name];
  });
}

const binds = ({ form }: Binding): boolean =>
  form?.declared === undefined || form.value !== undefined;
/** `import a.b` and `import a.c` bind one `a`, the package: the name finds both. */
const isWhole = ({ type }: SyntaxNode): boolean => type === 'import_statement';
const within = (outer: SyntaxNode, node: SyntaxNode): boolean =>
  outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

/** The nodes that run whenever the block around them does: a binding in any other may not run. */
const SIMPLE = new Set([
  'identifier',
  'assignment',
  'augmented_assignment',
  'expression_statement',
  'delete_statement',
  'import_statement',
  'import_from_statement',
  'function_definition',
  'class_definition',
  'decorated_definition',
  'with_item',
  'with_clause',
  'with_statement',
  'as_pattern',
  ...TARGET_CONTAINERS,
]);
const LOOPS = new Set(['for_statement', 'while_statement']);

/** Where a binding takes effect, and the block whose later statements it always runs before. */
function placeOf(root: SyntaxNode, binding: Binding): { done: number; block?: SyntaxNode } {
  const path = nodesAt(root, binding.node.startPosition).filter((n) => within(n, binding.node));
  let done = binding.node.endIndex;
  for (let i = path.length - 1; i > 0; i -= 1) {
    const node = path[i];
    const parent = path[i - 1];
    if (node === undefined || parent === undefined) break;
    if (parent.type === 'for_statement') {
      const body = parent.childForFieldName('body');
      const right = parent.childForFieldName('right');
      return { done: right?.endIndex ?? done, ...(body !== null ? { block: body } : {}) };
    }
    if (parent.type === 'except_clause') {
      const body = parent.namedChildren.findLast((c) => c.type === 'block');
      return { done, ...(body !== undefined ? { block: body } : {}) };
    }
    if (!SIMPLE.has(node.type)) return { done };
    if (node.type !== 'with_statement') done = node.endIndex;
    if (parent.type === 'block' || parent.type === 'module') return { done, block: parent };
  }
  return { done };
}

/**
 * The bindings of one name that may reach the read at `at` (`path` the nodes that hold it) in `region`:
 * the last one that runs before it on every way there, those after that one, and those a loop brings back.
 */
function reachingOf(
  root: SyntaxNode,
  region: SyntaxNode,
  all: readonly Binding[],
  path: readonly SyntaxNode[],
  at: number,
): readonly Binding[] {
  const placed = all.map((binding) => {
    const param =
      region.type === 'function_definition' &&
      !within(region.childForFieldName('body') ?? region, binding.node);
    return { binding, ...(param ? { done: 0 } : placeOf(root, binding)) };
  });
  const holds = (node: SyntaxNode | undefined): boolean =>
    node !== undefined &&
    path.some(
      (n) =>
        n.type === node.type && n.startIndex === node.startIndex && n.endIndex === node.endIndex,
    );
  let last: (typeof placed)[number] | undefined;
  for (const p of placed)
    if (
      !p.binding.foreign &&
      p.done <= at &&
      holds(p.block) &&
      (last === undefined || p.done > last.done)
    )
      last = p;
  const loops = path.filter((n) => LOOPS.has(n.type) && within(region, n));
  return placed
    .filter(
      (p) =>
        p === last ||
        p.binding.foreign ||
        (p.done <= at && (last === undefined || p.done > last.done)) ||
        loops.some(
          (l) => within(l, p.binding.node) && (last === undefined || !within(l, last.binding.node)),
        ),
    )
    .map((p) => p.binding);
}

const TOKEN =
  /\s*(?:([\p{ID_Start}_][\p{ID_Continue}]*(?:\s*\.\s*[\p{ID_Start}_][\p{ID_Continue}]*)*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\S))/uy;

/** The class names an annotation's text gives: a union's members, `None` left out. */
function readAnnotation(text: string): PythonValueType[] {
  const tokens: { name?: string; quoted?: string; sign?: string }[] = [];
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m !== null; m = TOKEN.exec(text)) {
    tokens.push({
      ...(m[1] !== undefined ? { name: m[1].replaceAll(/\s/g, '') } : {}),
      ...(m[2] !== undefined ? { quoted: m[2].slice(1, -1) } : {}),
      ...(m[3] !== undefined ? { sign: m[3] } : {}),
    });
  }
  let at = 0;
  let closed = true;
  const sign = (): string | undefined => tokens[at]?.sign;
  /** Past the rest of a bracketed list, up to its closing sign. */
  const skipTo = (): void => {
    for (let depth = 0; at < tokens.length; at += 1) {
      const s = sign();
      if (s === '[' || s === '(' || s === '{') depth += 1;
      if (s === ']' || s === ')' || s === '}') {
        if (depth === 0) return;
        depth -= 1;
      }
      if (s === ',' && depth === 0) return;
    }
  };
  const union = (): PythonValueType[] => {
    const out = term();
    while (sign() === '|') {
      at += 1;
      out.push(...term());
    }
    if (at < tokens.length && sign() !== ',' && sign() !== ']' && sign() !== ')') {
      skipTo();
      return [UNREAD];
    }
    return out;
  };
  const list = (): PythonValueType[][] => {
    const items: PythonValueType[][] = [];
    for (at += 1; at < tokens.length && sign() !== ']' && sign() !== ')';) {
      items.push(union());
      if (sign() === ',') at += 1;
    }
    closed &&= at < tokens.length;
    at += 1;
    return items;
  };
  const term = (): PythonValueType[] => {
    const token = tokens[at];
    if (token?.sign === '(') return list().flat();
    if (token?.sign === '[') {
      list();
      return [UNREAD];
    }
    at += 1;
    if (token?.quoted !== undefined) return readAnnotation(token.quoted);
    if (token?.name === undefined) return [UNREAD];
    if (token.name === 'None') return [];
    const parts = token.name.split('.');
    if (sign() !== '[') return [{ parts }];
    const args = list();
    return WRAPPERS.has(parts.at(-1) ?? '') || /^(?:type|Type)$/.test(parts.at(-1) ?? '')
      ? [{ parts, args: (parts.at(-1) === 'Union' ? args : args.slice(0, 1)).flat() }]
      : [{ parts }];
  };
  const types = union();
  return closed && at >= tokens.length ? types : [UNREAD];
}

const unique = (types: readonly PythonValueType[]): PythonValueType[] => [
  ...new Map(types.map((type) => [JSON.stringify(type), type])).values(),
];
const readable = (types: readonly PythonValueType[]): boolean =>
  types.some((type) => type.parts !== undefined);

export interface PythonReceivers {
  readonly refSites: readonly RefSite[];
  readonly variables: readonly PythonVariable[];
}

/**
 * The rules. A file whose tree holds an error gets no carrier and no variable.
 *
 * VALUES(E), a list, in source order, duplicates removed:
 * - `(E)`: VALUES(E). `None`: nothing (a call on it raises). `(x := E)`: VALUES(E). `a or b`, `a and b`:
 *   both sides'. `a if c else b`: a's, then b's.
 * - A call whose callee is a dotted name N, or `N[...]`: `{ parts: N, exact: true }`, PLACED.
 * - A name x: the READ below. `E.a`, when VALUES(E) holds a `named` value: that value with `a` added to
 *   its `parts` (what `E.a` itself is, only a reader of other files can tell). Anything else: `{}`.
 *
 * READ(x) at a place. The deciding scope is the language reference's 4.2 (as python-local-functions.ts);
 * it must be a function's or the module's, and no function or class body inside it may write x through
 * `nonlocal`, else `{}`. The bindings of x there are its parameters and every binding of the body but an
 * import's fallback (decision 166: the `try` body's import answers); for the module also those of every
 * body that declares x `global`. `x: T` without a value is no binding: it declares x, as `x: T = E`
 * does. Each binding gives:
 * - a parameter with an annotation, and `except C as x` (a tuple of classes too): the ANNOTATION. It is
 *   that binding's alone: another binding of x does not take it. `*args`, `**kwargs` and `except*` give
 *   `{}`;
 * - `x = E` (chained too), `x: T = E` and `x := E`: VALUES(E); `del x`: nothing; any other binding (a
 *   loop, `with` or unpacking target, `+=`, a def, a match capture, a bare parameter): `{}`;
 * - a class statement and an import but for a wildcard (BMO-271, controller decision 526): the class or
 *   module itself, `{ parts: [x], named: true }`. In the module, when nothing else binds x there (two
 *   `import` statements count as one: `import a.b`, `import a.c`), that is all: the name alone finds it.
 *   Else it carries `classAt`, the class statement's place, or the import's `binding`.
 * Where x is declared (by this binding's own annotation, else by every one of the scope), a `{}` of these
 * is the declared ANNOTATION, and an `exact` or `named` value carries it as `declared`.
 * When the bindings that count give no value, or there is none: the declared ANNOTATION, else `{}`; when
 * they are all `del`: `{}`.
 *
 * REACHING. When x is read in the body that binds it (not in a nested function, lambda, class body or
 * generator expression, which run later), the bindings that count are the last one that comes before the
 * read in a block that holds the read, those that come between the two, and those a loop around the
 * read brings back unless the loop's body binds x first. Never fewer than may reach the read: a branch
 * that returns, a `try` body in its `else`, and a value before a match capture count too. This is a
 * reaching-definition analysis of one function by its blocks alone. The REACHING_DEF edges are not
 * read: they are absent when `tiers.cfg` is off, and an answer must not depend on that. Any other read
 * counts every binding.
 *
 * ANNOTATION: a dotted name gives `{ parts }`; a string is read as the annotation it holds; `A | B` gives
 * both; `None` nothing; `N[...]` gives `{ parts: N }`, with `args` for the wrappers, `type[...]` and
 * `Type[...]` (PythonValueType); anything else, and a string that is no annotation (a bracket that never
 * closes), `{}`.
 *
 * PLACED: a name whose first part is decided by the module stays as written; by a function where an import
 * is its only binding, it carries that `binding`; by anything else, a type parameter included, it is
 * `{}`.
 *
 * CARRIER: VALUES of the receiver, on a `call` site that calls an attribute of a computed receiver, or of a
 * dotted name whose first part x has, in its deciding scope, some binding other than an import, or is an
 * import of an enclosing function (`boundLocally`); only when some element has `parts`. A name that
 * imports alone bind needs none: the resolver reads it from the import sites. When `x.m = ...` is
 * written anywhere with x decided by the same scope, the carrier is `[{}]`, whatever x holds: an
 * attribute of the object hides a method (the language reference's 3.3.2).
 *
 * VARIABLES: READ(x) with every binding, an import's fallback too, for each name the module binds, when
 * some element has `parts`; `writes` holds the attributes m of every `x.m = ...` whose x the module
 * decides. A name that one import or class statement alone binds has no entry, but for a class the file
 * writes attributes on.
 *
 * A value that takes more than MAX_STEPS bindings to read is `{}`. Known limits: an attribute written
 * through another name of the object or by `setattr`, and a module name another file assigns.
 */
export function pythonReceiversOf(root: SyntaxNode, refSites: readonly RefSite[]): PythonReceivers {
  if (root.hasError) return { refSites, variables: [] };
  const { forms, attributeWrites } = formsOf(root);
  const { moduleScope, chainOf, scanWrites, nonlocalWrites } = scopeModel(root, scopeReaders);
  const deciding = scopeDeciding(moduleScope);
  // The `global` declarations' regions: a module name's bindings in function and class bodies.
  const globalRegions: { readonly body: SyntaxNode; readonly globals: ReadonlySet<string> }[] = [];
  const findGlobals = (node: SyntaxNode): void => {
    if (node.type === 'function_definition' || node.type === 'class_definition') {
      const body = node.childForFieldName('body');
      if (body !== null) {
        const { globals } = collectScopeBindings(body);
        if (globals.size > 0) globalRegions.push({ body, globals });
      }
    }
    for (const child of node.namedChildren) findGlobals(child);
  };
  const text = root.text;
  if (/\bglobal\b/.test(text)) findGlobals(root);
  if (/\bnonlocal\b/.test(text)) scanWrites();

  const memo = new Map<Scope, Map<string, readonly Binding[]>>();
  const bindingsIn = (scope: Scope): Map<string, readonly Binding[]> => {
    let byName = memo.get(scope);
    if (byName !== undefined) return byName;
    const all: (Pick<Binding, 'node' | 'fallback'> & { name: string; foreign?: boolean })[] = [];
    const region = scope.kind === 'module' ? scope.node : scope.node.childForFieldName('body');
    if (scope.kind === 'function')
      for (const node of parameterNodes(scope.node.childForFieldName('parameters')))
        all.push({ name: node.text, node });
    const own = collectScopeBindings(region).bindings;
    const kept = new Set(withoutImportFallbacks(own, region));
    all.push(...own.map((b) => ({ name: b.name, node: b.node, fallback: !kept.has(b) })));
    if (scope.kind === 'module')
      for (const { body, globals } of globalRegions)
        for (const { name, node } of collectScopeBindings(body).bindings)
          if (globals.has(name)) all.push({ name, node, foreign: true });
    const lists = new Map<string, Binding[]>();
    for (const { name, node, foreign = false, fallback = false } of all) {
      const binding = { node, form: forms.get(node.startIndex), foreign, fallback };
      const known = lists.get(name);
      if (known === undefined) lists.set(name, [binding]);
      else known.push(binding);
    }
    byName = lists;
    memo.set(scope, byName);
    return byName;
  };

  /** The bindings of `name` in `scope` that may give its value at `token`. */
  const reachingBindings = (
    token: SyntaxNode,
    scope: Scope,
    chain: readonly Scope[],
  ): readonly Binding[] => {
    const all = (bindingsIn(scope).get(token.text) ?? []).filter(
      (binding) => binds(binding) && binding.fallback !== true,
    );
    const own = chain.find((s) => s.kind !== 'comprehension' && s.kind !== 'typeParams');
    const path = nodesAt(root, token.startPosition);
    if (
      own !== scope ||
      path.some((n) => n.type === 'generator_expression' && within(scope.node, n))
    )
      return all;
    return reachingOf(root, scope.node, all, path, token.startIndex);
  };

  /** The binding of `name` that an import statement makes: each statement is read once. */
  const importsMade = new Map<SyntaxNode, ReturnType<typeof importBindingsOf>>();
  const importBindingOf = (statement: SyntaxNode, name: string) => {
    const made = importsMade.get(statement) ?? importBindingsOf(statement);
    importsMade.set(statement, made);
    return made.get(name);
  };

  /** `type`, its name written at `at`, as a reader at the file's module level can look it up. */
  const placed = (type: PythonValueType, at: SyntaxNode): PythonValueType => {
    if (type.args !== undefined) return { ...type, args: type.args.map((arg) => placed(arg, at)) };
    const head = type.parts?.[0];
    if (head === undefined) return type;
    const isTypeParameter = nodesAt(root, at.startPosition).some((holder) =>
      typeParameterNames(holder.childForFieldName('type_parameters')).includes(head),
    );
    if (isTypeParameter) return UNREAD;
    const scope = deciding(chainOf(at), head);
    if (scope === moduleScope) return type;
    const [only, ...more] = bindingsIn(scope).get(head) ?? [];
    const binding =
      scope.kind === 'function' && only !== undefined && more.length === 0
        ? importBindingOf(only.node, head)
        : undefined;
    return binding === undefined ? UNREAD : { ...type, binding };
  };
  const annotated = (node: SyntaxNode): PythonValueType[] =>
    readAnnotation(node.text).map((type) => placed(type, node));

  const active = new Set<Binding>();
  let steps = 0;
  const typesOfName = (token: SyntaxNode): PythonValueType[] => {
    const chain = chainOf(token);
    const scope = deciding(chain, token.text);
    if (scope.kind !== 'function' && scope.kind !== 'module') return [UNREAD];
    return typesOfBindings(reachingBindings(token, scope, chain), token.text, scope);
  };
  /** The types `name` of `scope` holds when the bindings of `reached` gave it its value. */
  const typesOfBindings = (
    reached: readonly Binding[],
    name: string,
    scope: Scope,
  ): PythonValueType[] => {
    if (nonlocalWrites.get(scope)?.has(name) === true) return [UNREAD];
    const all = (bindingsIn(scope).get(name) ?? []).flatMap(({ form }) => form?.declared ?? []);
    const live = reached.filter(
      ({ form }) => form === undefined || form.value || form.type || form.isClass,
    );
    if (live.length === 0)
      return reached.length > 0 || all.length === 0 ? [UNREAD] : all.flatMap(annotated);
    const found = live.flatMap((binding): PythonValueType[] => {
      const { form } = binding;
      if (form?.type !== undefined) return annotated(form.type);
      const declared = (form?.declared === undefined ? all : [form.declared]).flatMap(annotated);
      const types = namedBy(binding, name, scope) ?? typesOfBinding(binding);
      return types.flatMap((type) => {
        if (declared.length === 0) return [type];
        if (type.parts === undefined) return declared;
        return (type.exact ?? type.named) === true && type.declared === undefined
          ? [{ ...type, declared }]
          : [type];
      });
    });
    return found.length > 0 ? found : all.flatMap(annotated);
  };
  /** The class or the imported name that a class statement or an import binds `name` to. */
  const namedBy = (
    { node, form }: Binding,
    name: string,
    scope: Scope,
  ): PythonValueType[] | undefined => {
    const alone =
      scope === moduleScope &&
      (bindingsIn(scope).get(name) ?? []).every(
        (b) => b.node === node || (isWhole(node) && isWhole(b.node)),
      );
    const type = { parts: [name], named: true as const };
    if (form?.isClass === true) {
      const { row, column } = node.startPosition;
      return [alone ? type : { ...type, classAt: { row, column } }];
    }
    const binding = form === undefined ? importBindingOf(node, name) : undefined;
    return binding && [alone ? type : { ...type, binding }];
  };
  const typesOfBinding = (binding: Binding): PythonValueType[] => {
    const value = binding.form?.value;
    if (value === undefined) return [UNREAD];
    if (active.has(binding)) return [];
    steps += 1;
    if (steps > MAX_STEPS) return [UNREAD];
    active.add(binding);
    const types = typesOfValue(value);
    active.delete(binding);
    return types;
  };
  const typesOfEach = (parts: readonly (SyntaxNode | null | undefined)[]): PythonValueType[] =>
    parts.flatMap((part) => (part === null || part === undefined ? [UNREAD] : typesOfValue(part)));
  const typesOfValue = (value: SyntaxNode): PythonValueType[] => {
    const node = unwrapParens(value);
    switch (node.type) {
      case 'none':
        return [];
      case 'identifier':
        return typesOfName(node);
      case 'attribute': {
        const attribute = node.childForFieldName('attribute')?.text;
        const object = node.childForFieldName('object');
        if (object === null || attribute === undefined) return [UNREAD];
        return typesOfValue(object).map(({ parts, named, declared: _declared, ...at }) =>
          named === true && parts !== undefined
            ? { ...at, parts: [...parts, attribute], named }
            : UNREAD,
        );
      }
      case 'named_expression':
        return typesOfEach([node.childForFieldName('value')]);
      case 'boolean_operator':
        return typesOfEach([node.childForFieldName('left'), node.childForFieldName('right')]);
      case 'conditional_expression': {
        const parts = node.namedChildren.filter((child) => child.type !== 'comment');
        return typesOfEach([parts[0], parts[2]]);
      }
      case 'call': {
        const callee = node.childForFieldName('function');
        const name = callee?.type === 'subscript' ? callee.childForFieldName('value') : callee;
        const parts = dottedBase(name)?.nameParts;
        return name === null || parts === undefined
          ? [UNREAD]
          : [placed({ parts, exact: true }, name)];
      }
      default:
        return [UNREAD];
    }
  };

  const typed = refSites.map((site): RefSite => {
    const computed = site.computedReceiver === true;
    if (
      (site.kind !== 'call' && site.kind !== 'reference') ||
      (!computed && site.nameParts.length < 2)
    )
      return site;
    const attribute = nodesAt(root, site.position).at(-2);
    const object = attribute?.type === 'attribute' ? attribute.childForFieldName('object') : null;
    if (object === null) return site;
    if (!computed) {
      let head = object;
      while (head.type === 'attribute') head = head.childForFieldName('object') ?? root;
      if (head.type !== 'identifier') return site;
      const name = head.text;
      const scope = deciding(chainOf(head), name);
      const writes = attributeWrites.get(`${name}.${site.nameParts.at(-1) ?? ''}`);
      if (head === object && writes?.some((x) => deciding(chainOf(x), name) === scope) === true)
        return { ...site, pythonReceiver: [UNREAD] };
      const foreign = bindingsIn(scope)
        .get(name)
        ?.some((b) => b.foreign);
      if (!scope.nonImport.has(name) && foreign !== true && site.boundLocally !== true) return site;
    }
    steps = 0;
    const pythonReceiver = unique(typesOfValue(object));
    return readable(pythonReceiver) ? { ...site, pythonReceiver } : site;
  });

  const written = new Map<string, { attribute: string; objects: readonly SyntaxNode[] }[]>();
  for (const [key, objects] of attributeWrites) {
    const [x = '', attribute = ''] = key.split('.');
    const known = written.get(x) ?? [];
    known.push({ attribute, objects });
    written.set(x, known);
  }
  const writesOf = (name: string): string[] =>
    (written.get(name) ?? []).flatMap(({ attribute, objects }) =>
      objects.some((o) => deciding(chainOf(o), name) === moduleScope) ? [attribute] : [],
    );
  const variables: PythonVariable[] = [];
  for (const [name, all] of bindingsIn(moduleScope)) {
    steps = 0;
    const types = unique(typesOfBindings(all.filter(binds), name, moduleScope));
    if (!readable(types)) continue;
    const isClass = all.some(({ form }) => form?.isClass === true);
    // An import or a class statement that nothing else binds: the reader finds it by its name.
    const [only, ...more] = types;
    const itself =
      more.length === 0 &&
      only?.named === true &&
      only.parts?.length === 1 &&
      only.parts[0] === name &&
      only.binding === undefined &&
      only.classAt === undefined;
    const writes = !itself || isClass ? writesOf(name) : [];
    if (itself && writes.length === 0) continue;
    variables.push({ name, types, ...(writes.length > 0 ? { writes } : {}) });
  }
  return { refSites: typed, variables };
}
