// Python's reading of reaching-definition events (CPG layers phase 2 part L4a, U11.4.1; L4 design Q1-Q4,
// controller decisions 271, 274, 275 and 277): the FlowHook (cfg/types.ts) the dataflow pass (L4b) runs over the
// statement-level CFG. Nothing here writes to the graph.

import type { SyntaxNode } from './contract';
import type { DefinitionNames, FlowHook, FunctionNames, NodeFlow } from './cfg/types';
import {
  bindingNames,
  collectScopeBindings,
  parameterNames,
  withoutImportFallbacks,
  typeParameterNames,
} from './python';
import { statement } from './python-flow/statements';
import { flowWalk, kids } from './python-flow/walk';

/** The definitions of a region (a function or class body) that the region rule stops at. */
function nestedDefinitions(root: SyntaxNode | null): readonly SyntaxNode[] {
  const found: SyntaxNode[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR' || node.type === 'lambda') return;
    if (node.type === 'function_definition' || node.type === 'class_definition') {
      found.push(node);
      return;
    }
    for (const child of node.namedChildren) visit(child);
  };
  if (root !== null) visit(root);
  return found;
}

/** The names a region's own `nonlocal` statements declare. */
function nonlocalNames(root: SyntaxNode | null): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR' || node.type === 'lambda') return;
    if (node.type === 'function_definition' || node.type === 'class_definition') return;
    if (node.type === 'nonlocal_statement') {
      for (const child of node.namedChildren) {
        if (child.type === 'identifier' && child.text !== '') names.add(child.text);
      }
      return;
    }
    for (const child of node.namedChildren) visit(child);
  };
  if (root !== null) visit(root);
  return names;
}

/** The names of the enclosing function that a nested function or class body declares nonlocal and binds. */
function nonlocalDrops(body: SyntaxNode | null): ReadonlySet<string> {
  const drops = new Set<string>();
  const scan = (region: SyntaxNode | null, between: readonly ReadonlySet<string>[]): void => {
    for (const definition of nestedDefinitions(region)) {
      const inner = definition.childForFieldName('body');
      const own = collectScopeBindings(inner);
      const bound = new Set(own.bindings.map((binding) => binding.name));
      for (const name of nonlocalNames(inner)) {
        if (bound.has(name) && !between.some((scope) => scope.has(name))) drops.add(name);
      }
      if (definition.type === 'function_definition') {
        const mine = new Set([
          ...parameterNames(definition.childForFieldName('parameters')),
          ...withoutImportFallbacks(own.bindings, inner).map((binding) => binding.name),
        ]);
        for (const name of own.declared) mine.delete(name);
        scan(inner, [...between, mine]);
      } else {
        scan(inner, between);
      }
    }
  };
  scan(body, []);
  return drops;
}

/** The names a walrus binds inside a generator expression's lazy part (decision 277). */
function lazyWalrusNames(body: SyntaxNode | null): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: SyntaxNode, lazy: boolean): void => {
    if (node.type === 'ERROR' || node.type === 'lambda') return;
    if (node.type === 'function_definition' || node.type === 'class_definition') {
      for (const field of ['parameters', 'return_type', 'superclasses']) {
        const part = node.childForFieldName(field);
        if (part !== null) visit(part, lazy);
      }
      return;
    }
    if (lazy && node.type === 'named_expression') {
      const name = node.childForFieldName('name');
      if (name !== null) names.add(name.text);
    }
    if (node.type === 'generator_expression') {
      const first = node.namedChildren.find((child) => child.type === 'for_in_clause');
      const right = first?.childForFieldName('right') ?? null;
      for (const child of node.namedChildren) {
        if (child === first && right !== null) {
          for (const part of child.namedChildren)
            visit(part, part.startIndex === right.startIndex ? lazy : true);
        } else {
          visit(child, true);
        }
      }
      return;
    }
    for (const child of node.namedChildren) visit(child, lazy);
  };
  if (body !== null) visit(body, false);
  return names;
}

/** The walrus targets of a nested def's parameters and return annotation, or a class's superclass list. */
function headerWalrusNames(body: SyntaxNode | null): readonly string[] {
  const names: string[] = [];
  for (const definition of nestedDefinitions(body)) {
    const parts =
      definition.type === 'function_definition'
        ? [definition.childForFieldName('parameters'), definition.childForFieldName('return_type')]
        : [definition.childForFieldName('superclasses')];
    for (const part of parts) {
      for (const binding of collectScopeBindings(part).bindings) names.push(binding.name);
    }
  }
  return names;
}

/**
 * REAL (L4a): the names a function's REACHING_DEF analysis tracks: CPython's locals of the function.
 * For a `function_definition`, or a `decorated_definition` whose `definition` is one; `undefined` for
 * any other node.
 *
 * A name is a local when the function binds it: a parameter (each identifier, `typed_parameter`,
 * `default_parameter`, `typed_default_parameter`, `list_splat_pattern` and `dictionary_splat_pattern`
 * of its `parameters`), or a binding of its `body` by functionScope's region rule (python.ts: an
 * assignment (an annotated one too, with or without a value), augmented assignment, `for` target,
 * `with ... as` target,
 * `except ... as` name, walrus (also one inside a comprehension or a lambda's defaults), `del` target,
 * case capture, type alias, nested def or class name, import local name; never a comprehension's own
 * target, a lambda's parameter or a walrus inside a lambda's body, nor anything inside a nested def,
 * class or lambda body). A walrus in a nested def's decorators or parameter defaults, or in a nested
 * class's decorators or superclass list, binds in this function (those run in its scope). So does a
 * walrus in a nested def's parameter or return annotation: CPython up to 3.13 evaluates them in this
 * scope (decision 271's residual: the reader never reads annotations, but tracking such a name keeps
 * the sparse rule from giving it a module MEMBER's flow).
 * An annotated name with no value (`x: int`) is a local (PEP 526: CPython treats it as one), though its
 * statement gives no `def`. Type parameters are not locals (PEP 695 evaluates them in an annotation
 * scope).
 *
 * Then these are dropped:
 * - a name a `global` or `nonlocal` statement of the function declares;
 * - a name some nested function or class body (any depth) declares `nonlocal` and binds by any binding
 *   form (an assignment, augmented assignment, `del`, ...), when the declaration resolves to this
 *   function: no function between them has the name as its own local (a parameter, or a binding not
 *   declared `nonlocal` there). A class in between never intercepts (CPython skips class scopes). A
 *   nested `global` declaration drops nothing;
 * - a name a walrus binds inside a generator expression's lazy part (anything after its first
 *   iterable, at any depth, with no lambda in between) (decision 277): the generator writes it from
 *   its own scope at an unknown later time, the same class as the closure writes above. A walrus in an
 *   eager comprehension (list, set, dictionary) or in a generator's first iterable stays a local.
 */
function locals(definition: SyntaxNode): ReadonlySet<string> | undefined {
  // REAL
  const fn =
    definition.type === 'decorated_definition'
      ? definition.childForFieldName('definition')
      : definition;
  if (fn?.type !== 'function_definition') return undefined;
  const bodyNode = fn.childForFieldName('body');
  const body = collectScopeBindings(bodyNode);
  const bindings = withoutImportFallbacks(body.bindings, bodyNode);
  const names = new Set<string>([
    ...parameterNames(fn.childForFieldName('parameters')),
    ...bindingNames(bindings, false),
    ...bindingNames(bindings, true),
    ...headerWalrusNames(bodyNode),
  ]);
  for (const name of body.declared) names.delete(name);
  for (const name of nonlocalDrops(bodyNode)) names.delete(name);
  for (const name of lazyWalrusNames(bodyNode)) names.delete(name);
  return names;
}

/**
 * REAL (L4a): the events of one statement-tier node (cfg/types.ts NodeFlow), read from its Header.node
 * in CPython's evaluation order. Only names in `locals` give `use`, `def` and `kill`; a `raise` step is
 * left out when the step before it is a `raise` (each of `entry` and `steps` on its own).
 *
 * The steps that cannot raise (controller decisions 274 and 275), a closed list:
 * - a store to a plain local name (an assignment, walrus, `for`, `with` or `except` target, a case
 *   capture);
 * - a constant (a number, a string without interpolation, `None`, `True`, `False`, `...`);
 * - building a tuple, list or parenthesized display with no starred element;
 * - unpacking a display of the same length (the assignment-target rule below);
 * - the headers that evaluate nothing (`pass`, `global`, `nonlocal`, `break`, `continue`, a bare
 *   `return`, `try`, `finally`, a bare `except`).
 * Every other step raises, among them every name load (an unbound local or a missing global raises),
 * `del` of a name, creating a function, lambda, class or type alias, any call, attribute or subscript
 * access, operator, comparison, truth test, iteration, dict or set display, and formatting. The list
 * errs toward raising: a step wrongly listed as unable to raise would let the exception edge drop the
 * node's incoming defs of a name the node redefines before it (decision 274), losing a true flow.
 *
 * Which raises are tagged (decision 282, amending 274 and 275): the raise of a load that gives a `use`
 * (a function local outside any comprehension mask) and the raise of a `del` that gives a `kill` have
 * `unbound` set to that name, since loading or deleting a local raises only while it is unbound. Every
 * other raise has none: a load or `del` of a name that is not a local or is masked, and every other
 * step. When a raise would follow a raise, the two are one, keeping `unbound` only when both have the
 * same one (as cfg/types.ts FlowEvent says).
 *
 * By the header node's type:
 * - `expression_statement`: each named child, as an expression or an assignment, in order.
 * - `assignment` (`left`, `right`, `type`): the value first (`right`; a chained `a = b = v` nests an
 *   assignment there, whose own value is evaluated first), then each target outermost first (`a`, then
 *   `b`). An annotated assignment with no `right` stores nothing: only an attribute or subscript
 *   target's parts are read. The annotation (`type`) is never read.
 * - `augmented_assignment`: a name target is loaded (`use`, `raise`); an attribute or subscript
 *   target's parts are read,
 *   then `raise` (the load); the value; `raise` (the operator); then a name target's `def`, or `raise`
 *   (the store) for another target.
 * - `delete_statement`: each target in order: a name is `raise` then its `kill`; a tuple or list, each
 *   element; an attribute or subscript, its parts then `raise`.
 * - `assert_statement`: the test, `raise`, then the message (if any) and `raise`. A walrus inside the
 *   message gives no `def` (the message runs only when the assert fails).
 * - `return_statement`: its value. `raise_statement`: the exception, the cause, `raise`.
 * - `import_statement`: per name, `raise` then the `def` of its local name (`import a.b` binds `a`,
 *   `import a.b as c` binds `c`). `import_from_statement`: `raise` (the import), then per name
 *   `raise` and the `def` of its local name; a wildcard binds none.
 * - `function_definition`, `decorated_definition`: each decorator expression in order (below), then
 *   each parameter default in source order, then `raise` (creating the function), then the applied
 *   decorators (below), then the `def` of the function's name. Annotations and type parameters are not
 *   read; the body is the nested function's.
 * - `class_definition` (also decorated): each decorator expression, then `raise` (loading
 *   `__build_class__` and creating the body's function, which CPython does before the superclass list),
 *   then each argument of its superclass list (positional and `*` ones, then keyword and `**` ones, as
 *   a call's), then `raise` (the build call: the class body and the metaclass run and the class is
 *   created there, after every base and keyword), then the applied decorators, then the store of its
 *   name (a `def`; cannot raise). The class body is not read. A generic class's own type parameter
 *   names in the superclass list are not the function's (decision 350d): no `use` and no `call`
 *   argument.
 * - decorators (decision 350): the calls in a decorator, a default and a superclass list give their
 *   events as anywhere. A decorator CALL that is a call (`@d(a)`) is that call: its event is the
 *   decorator node's, where CPython makes it. A decorator CALL that is a name or an attribute (`@d`) is
 *   the application: after the function or class is made, the last decorator first, each a `call`
 *   event with no arguments, then `raise`. A decorator that is no CALL has no event of its own.
 * - `type_alias_statement`: `raise` (creating the alias; its value is lazy), then the `def` of its name.
 * - `pass`, `break`, `continue`, `global`, `nonlocal` statements, `try_statement`, `finally_clause`:
 *   nothing.
 * - `if_statement`, `elif_clause`, `while_statement`: the condition, then `raise` (its truth test).
 * - `for_statement`: `entry` is the iterable then `raise` (`iter()`); `steps` is `raise` (`next()`)
 *   then the target as an assignment target.
 * - `with_statement`: per item in order, its value, `raise` (`__enter__`), then its `as` target as an
 *   assignment target, if any. An item's value is python.ts withItemValue's (L5c: `with (a as x):` and
 *   `with (a as x,):` are the item `a as x`). `onward`: the position just after the first item's `__enter__` `raise`, one less when the
 *   next `raise` merges into that one (`with a as (x, y)`: the unpacking's raise).
 * - `except_clause`: its exception expression(s), then `raise` (matching) when it has one, then the
 *   `def` of its `as` name, if any. (CPython's implicit `del` of that name when the handler ends is
 *   L4b's edge rule, not an event here.)
 * - `match_statement`: its subject(s).
 * - `case_clause`: its pattern(s); then the `def` of each capture name (definite), each once, in order
 *   of first appearance; then the guard, if any, and `raise`. A pattern, by CPython's matching order:
 *   a value pattern (a literal, a dotted name of two or more parts) is its expression then `raise`
 *   (the comparison); `None`, `True`, `False` are `raise` (an identity comparison); a capture and `_`
 *   are nothing; a sequence pattern is
 *   `raise`, then its subpatterns; a mapping pattern is `raise` (its type and length checks), its
 *   keys, `raise`, then its value patterns; a
 *   class pattern is its class expression, `raise`, then its positional, then its keyword subpatterns;
 *   an `as` pattern, its inner pattern; a union, each alternative in order. Capture names are those
 *   python.ts's capture rule gives.
 *
 * A store to a name, here and in every other binding form (a walrus, a `for`, `with` or `except`
 * target, a case capture, an import, a def, class or type alias name): a `def` (definite unless the
 * rules above say otherwise) when the name is a local; otherwise `raise` (a store to a global or a
 * closure cell is not on the closed list).
 *
 * An assignment target: a name is a store (above); a tuple, list or pattern list is `raise`
 * (unpacking), then each element in order (a starred element, its inner target). The unpacking `raise`
 * is left out when the value the target receives is a tuple, list or bare comma-separated display
 * with no starred element and the target has as many elements and no starred one (unpacking a display
 * of the same length cannot fail); each element then receives the matching display element, so the
 * rule applies again to a nested target. The value the outermost targets receive is the assignment's
 * value (innermost `right`). A parenthesized
 * target, its inner target; an attribute is its object then `raise`; a subscript is its object, its
 * subscript expressions, then `raise`.
 *
 * An expression (a name read is a `use` when the name is a local, then `raise` whether it is or not;
 * a literal, `...`, `None`, `True`, `False` and a string with no interpolation, nothing):
 * - a call: its callee; its positional and `*` arguments in order (`*x`: x then `raise`); its keyword
 *   and `**` arguments in order (`**x`: x then `raise`); then the `call` event when classifyExpression
 *   emits a CALL for it; then `raise`. A generator expression as the only argument is that argument.
 * - an attribute: the object, `raise`. A subscript: the object, the subscript (and slice parts), `raise`.
 * - a binary operator: left, right, `raise`. `not` and a unary operator: the operand, `raise`.
 * - a comparison `a < b < c`: `a`, `b`, `raise`, then each later comparand and `raise`, the later
 *   comparands conditional (a `def` there is not definite).
 * - `and`/`or`: the first operand, `raise` (its truth test), then the rest conditional, a `raise`
 *   after each but the last (nested operators flatten to this order).
 * - a ternary `a if c else b`: `c`, `raise`, then `a` and `b`, both conditional.
 * - a walrus: its value, then the `def` of its name (not definite when conditional or inside a
 *   comprehension).
 * - a tuple, list or parenthesized expression: its elements in order (a starred element, its value
 *   then `raise`); a display with a starred element then `raise` (building it). A set: its elements, then `raise` (hashing). A dictionary, item by item: a pair is
 *   its key then its value; a `**x` is x then `raise`; a `raise` (building the pairs) comes right
 *   after each run of pairs, that is after a pair followed by a `**x` or by nothing; an empty
 *   dictionary is `raise`.
 * - `await`, `yield`, `yield from`: the operand (if any), then `raise`.
 * - a string with interpolations: per interpolation in order, its expression, its format spec's
 *   interpolations, then `raise`.
 * - a lambda: its parameters' defaults in order, then `raise` (creating it); its body runs later
 *   (`deferred`).
 * - a list, set or dictionary comprehension: the first `for` clause's iterable, `raise` (`iter()`),
 *   then conditionally, per `for` clause in order: (after the first) its iterable and `raise`,
 *   `raise` (`next()`), the attribute or subscript parts of its target (no store event), each `if`
 *   condition then `raise`; then the element (a dictionary's key then value, then `raise`; a set's
 *   element then `raise`); then `raise`. The names the comprehension's targets bind are not the
 *   function's anywhere in it but its first iterable (which runs in the enclosing scope): no `use`,
 *   and no `call` argument.
 * - a generator expression: its first iterable, `raise`; the rest runs later (`deferred`).
 *
 * `deferred`: every call in code that runs later (a lambda body, a generator expression's parts after
 * its first iterable), at any depth, that classifyExpression emits a CALL for and that has a bare-name
 * argument that is the function's: in `locals` and bound by no scope in between (a lambda's
 * parameters and the walrus targets of its body, a comprehension's targets outside its first
 * iterable). Its `args` are those arguments only, in order. Calls are listed in source pre-order (an
 * outer call before the calls in its arguments). A lambda or
 * generator in a nested def's or class's decorators, defaults or superclass list counts too.
 */
function flow(header: SyntaxNode, tracked: ReadonlySet<string>): NodeFlow {
  // REAL
  const ctx = flowWalk(tracked);
  statement(ctx, header);
  const { entry, steps, deferred, onward } = ctx;
  return {
    entry,
    steps,
    deferred: deferred.toSorted(
      ({ call: a }, { call: b }) => a.startIndex - b.startIndex || b.endIndex - a.endIndex,
    ),
    ...(onward === undefined ? {} : { onward }),
  };
}

/** Python's FlowHook (cfg/types.ts). */
/**
 * REAL (L4b.1, controller decision 281): for an `except_clause` (an `except*` clause is the same node)
 * whose `value` is an `as_pattern` whose `alias` is an `as_pattern_target` holding one `identifier`:
 * that identifier's text. `undefined` for an `except_clause` without an `as` name, and for any other
 * node.
 */
function handlerName(clause: SyntaxNode): string | undefined {
  // REAL
  if (clause.type !== 'except_clause') return undefined;
  const value = clause.childForFieldName('value');
  if (value?.type !== 'as_pattern') return undefined;
  const alias = value.childForFieldName('alias');
  if (alias?.type !== 'as_pattern_target') return undefined;
  const [only, ...rest] = kids(alias);
  return only?.type === 'identifier' && rest.length === 0 ? only.text : undefined;
}

export const pythonFlow: FlowHook = { locals, flow, handlerName };

/**
 * REAL (L4b.2): FunctionNames of a top-level `function_definition`, or of the function a
 * `decorated_definition` wraps; `undefined` for any other node. CPython's symtable rules:
 * - locals: the parameters (every form: positional, keyword-only, `*args`, `**kwargs`, defaults'
 *   names excluded) and every name the body binds in the function's own scope: an assignment,
 *   augmented or annotated assignment target (a bare name, or one inside a tuple, list or starred
 *   target),
 *   `del`, a `for`, `with`, `except ... as` or match capture target, an import's bound name, a
 *   `def` or `class` name, and a walrus anywhere in the body, a comprehension's walrus included
 *   (an import binds its alias, or a dotted import its first name);
 *   less every name the body declares `global`. A name only a lambda, a comprehension (its targets)
 *   or a nested def or class binds is not one.
 * - rebound: the parameters among the body's bindings above, and the parameters a nested function
 *   or class body (at any depth) declares `nonlocal` and binds, unless a function in between has the
 *   name as its own parameter or binding (that function's name, then, which the nonlocal refers to).
 *   A nested `nonlocal` that only reads the name does not rebind it.
 * - writtenGlobals: the names declared `global` in the body that the body binds (any form above).
 * The function's own name, its decorators, defaults and annotations are read in the enclosing scope:
 * none of them is a local.
 */
export function pythonFunctionNames(definition: SyntaxNode): FunctionNames | undefined {
  const fn =
    definition.type === 'decorated_definition'
      ? definition.childForFieldName('definition')
      : definition;
  if (fn?.type !== 'function_definition') return undefined;
  const bodyNode = fn.childForFieldName('body');
  const params = parameterNames(fn.childForFieldName('parameters'));
  const body = collectScopeBindings(bodyNode);
  const bindings = withoutImportFallbacks(body.bindings, bodyNode);
  // A walrus in a nested def's defaults or a nested class's bases binds here too (the contract's "a
  // walrus anywhere in the body"), so it rebinds a parameter or writes a declared global.
  const bound = new Set([
    ...bindingNames(bindings, false),
    ...bindingNames(bindings, true),
    ...headerWalrusNames(bodyNode),
  ]);
  const names = new Set<string>([...params, ...bound]);
  for (const name of body.declared) names.delete(name);
  const dropped = nonlocalDrops(bodyNode);
  return {
    locals: names,
    rebound: new Set(params.filter((name) => bound.has(name) || dropped.has(name))),
    writtenGlobals: new Set([...body.declared].filter((name) => bound.has(name))),
  };
}

/**
 * REAL (decision 350d): DefinitionNames of a `function_definition` or `class_definition`, or of the one
 * a `decorated_definition` wraps; `undefined` for any other node. A class's `classGlobals` are the
 * names of its body's own `global` statements (never a nested def's or class's), each with that body's
 * bindings of it that store at run time.
 */
export function pythonDefinitionNames(node: SyntaxNode): DefinitionNames | undefined {
  const definition =
    node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  const isClass = definition?.type === 'class_definition';
  if (!isClass && definition?.type !== 'function_definition') return undefined;
  const outside = kids(definition.childForFieldName('parameters') ?? definition).flatMap((param) =>
    param.type === 'default_parameter' || param.type === 'typed_default_parameter'
      ? (param.childForFieldName('value') ?? [])
      : [],
  );
  const body = isClass ? collectScopeBindings(definition.childForFieldName('body')) : undefined;
  const classGlobals = new Map(
    [...(body?.globals ?? [])].map((name) => [
      name,
      (body?.bindings ?? []).flatMap((binding) =>
        binding.name === name && binding.annotationOnly !== true ? [binding.node] : [],
      ),
    ]),
  );
  return {
    typeParams: typeParameterNames(definition.childForFieldName('type_parameters')),
    outside,
    classGlobals,
  };
}
