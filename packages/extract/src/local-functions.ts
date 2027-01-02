// A one-name call to a function declared in an enclosing function (BMO-245, controller decisions 464
// and 465): `RefSite.localFunction` (C-EXTRACT), read by ts-path rule 4. A pure syntax pass wired in
// extractor.ts for the `typescript`, `tsx` and `javascript` grammars: no I/O, no cross-file knowledge.

import type { EdgeElement, NodeElement, RefSite, SyntaxNode } from './contract';

/**
 * REAL (BMO-245): attaches
 * `RefSite.localFunction` to each qualifying site of one TypeScript, TSX or JavaScript file. `path` is
 * the file's workspace path, `root` its tree (the adapter's), `nodes` and `edges` the file's built
 * elements, `refSites` its ref sites. Returns `refSites` itself when no site changes; otherwise a new
 * array, same length and order, where each changed site is a copy with `localFunction` added and
 * every other site is the same object. Nothing else about a site changes.
 *
 * CANDIDATES. A site is a candidate when its `kind` is `call`, it carries `boundLocally`, its
 * `nameParts` is exactly one name N, and it does not carry `computedReceiver`. Its TOKEN is the node
 * of `root` that is an `identifier` whose text is N and whose start is the site's `position` (row and
 * column, 0-based, as `startPosition`). No other site is read or changed. A candidate whose TOKEN is
 * not found gets nothing.
 *
 * FILE REFUSALS. When `root.hasError` is true (the tree holds an ERROR or a MISSING node), no site gets
 * a carrier.
 *
 * STRICT. The file is strict when `path` ends `.mjs` or `.mts`; or a direct child of `root` is an
 * `import_statement` or an `export_statement`; or its directive prologue (the leading direct children
 * of `root` that are `expression_statement`s holding exactly one `string`, comments and a
 * `hash_bang_line` passed over) holds the text `'use strict'` or `"use strict"`. Otherwise the file is
 * non-strict (a classic script, a CommonJS file, or a TypeScript file whose `alwaysStrict` the
 * extractor cannot see): ECMA-262 Annex B and a direct `eval` may then change a binding.
 *
 * SCOPES on the path from `root` down to the TOKEN, innermost last (ECMA-262 9.1, 10.2.11, 14.2, 14.3):
 * - FUNCTION scope: a `function_declaration`, `generator_function_declaration`, `function_expression`,
 *   `generator_function`, `arrow_function`, `method_definition` or `class_static_block` node. It binds:
 *   - its parameters: the PATTERN NAMES of each named child of its `parameters` field (of a child's
 *     `pattern` field when it has one; a `pattern` that is `this` binds nothing), and of its
 *     `parameter` field (`x => ..`); kind PARAM;
 *   - when its `body` field is a `statement_block`, and the TOKEN is not in its `parameters` field (a default
 *     is evaluated in an environment without the body's declarations, 10.2.11; loop 13 decision 622, amending
 *     decision 465 Q2, which refused every such site): the DIRECT DECLARATIONS of that block's named
 *     children, and the HOISTED names below it: each `variable_declaration`'s declarators (kind VAR,
 *     a pattern's names too) and each `for_in_statement` whose `kind` field is `var` (its `left`
 *     field's pattern names, kind VAR), found at any depth without entering a FUNCTION scope node or
 *     a `class_body`. Also below it, the same way, each `function_declaration` or
 *     `generator_function_declaration` that is not a direct child of the body is an ANNEX B name of
 *     this scope (it binds nothing here).
 * - BLOCK scope: a `statement_block` that is no FUNCTION scope's `body`: the DIRECT DECLARATIONS of its
 *   named children; a `switch_body`: those of each named child's named children; a `for_statement`:
 *   the DIRECT DECLARATIONS of its `initializer` field when that is a `lexical_declaration`; a
 *   `for_in_statement` whose `kind` field is `let` or `const`: its `left` field's pattern names, kind
 *   LET; a `catch_clause`: its `parameter` field's pattern names, kind CATCH.
 * - NAME scope: a `class_declaration`, `abstract_class_declaration` or `class` node with a `name`
 *   field binds that name (kind CLASS) for everything inside the node; a `function_expression` or
 *   `generator_function` with a `name` field binds that name (kind FNEXPR) for everything inside it,
 *   outside its own FUNCTION scope.
 * - WITH: a `with_statement` node (everything inside it).
 * - BARRIER: an `internal_module` or `module` node (a TypeScript namespace).
 * - The MODULE: `root` itself.
 * DIRECT DECLARATIONS of a statement S:
 * - a `lexical_declaration`: each `variable_declarator`. Its `name` field an `identifier`: kind
 *   CONST-FN when the `kind` field's text is `const` and the `value` field, once
 *   `parenthesized_expression`, `as_expression` and `satisfies_expression` wrappers are removed, is
 *   an `arrow_function`, `function_expression` or `generator_function`; else CONST (`const`) or LET
 *   (`let`). Its `name` field a pattern: each pattern name, kind DESTRUCTURE;
 * - a `function_declaration` or `generator_function_declaration`: its `name`, kind FUNCTION, with a
 *   body (it has a `body` field); a `function_signature` (a TypeScript overload): its `name`, kind
 *   FUNCTION, with no body;
 * - a `class_declaration`, `abstract_class_declaration`, `enum_declaration`, `internal_module` or
 *   `module`: its `name`, kind CLASS;
 * - a `labeled_statement`: the DIRECT DECLARATIONS of its `body` field;
 * - a `using_declaration` (the javascript grammar's `using r = f()` and `await using r = f()`): each
 *   `variable_declarator`, its `name` field an `identifier`: kind LET; a pattern: each pattern name,
 *   kind DESTRUCTURE;
 * - an `expression_statement` whose expression is an `assignment_expression`, or an
 *   `await_expression` whose first named child is one, with the word `using` in the source text
 *   before that assignment's `left` field (the typescript and tsx grammars read `using r = f()` and
 *   `await using r = f()` so): its `left`'s pattern names, kind LET;
 * - anything else: none (a `variable_declaration` is HOISTED, above).
 * PATTERN NAMES of a node: an `identifier` is its own text; any other node, every `identifier` and
 * `shorthand_property_identifier_pattern` at any depth below it, but for a default value, which is read
 * and binds nothing (a computed key's names are over-included, as `functionScope`'s are: a site refused,
 * never a wrong one). A name that is `''` binds nothing.
 *
 * DECIDING. Walk the scopes from the TOKEN outward (innermost first). Refuse (no carrier) at once when:
 * - the walk meets a WITH (an object's property may answer N) or a BARRIER;
 * - the file is non-strict and a FUNCTION scope the walk meets (the deciding one included) holds a
 *   direct eval: a `call_expression` whose `function` field is the identifier `eval`, at any depth of
 *   that node, or of its `parameters` field alone when the TOKEN is in it, without entering another FUNCTION
 *   scope node (it may add a `var` N);
 * - the file is non-strict and a FUNCTION scope the walk meets (the deciding one included) has N
 *   among its ANNEX B names, none of which a TOKEN in its `parameters` field sees (ECMA-262 B.3.2.1:
 *   evaluating that block's declaration assigns the function's own `var` N).
 * A TOKEN in the decorator of a parameter is outside that function: neither its parameters nor its body
 * bind it, and the walk goes on from the class.
 * The first scope that binds N decides (D); a nearer binding is never skipped. Reaching the MODULE:
 * no carrier (the deciding binding is not nested). In D, with B the bindings of N there:
 * - LINK candidates: every element of B has kind FUNCTION and exactly one of them has a body (one
 *   declaration, or a TypeScript overload set); or B is exactly one element of kind CONST-FN.
 *   Anything else is refused: a PARAM, VAR, LET, CONST, DESTRUCTURE, CATCH, CLASS or FNEXPR binding,
 *   two or more bindings of another mix (a declaration beside a `var`, a parameter, another
 *   declaration with a body), and an overload set with no body;
 * - WRITES: refused when D's node, at any depth (nested functions included), writes N: an
 *   `assignment_expression` or `augmented_assignment_expression` whose `left` field, UNWRAPPED, is
 *   an `identifier`, `object_pattern` or `array_pattern` holding N among its pattern names; an
 *   `update_expression` whose `argument` field, UNWRAPPED, is the identifier N; a
 *   `for_in_statement` with no `kind` field whose `left` field's pattern names hold N. UNWRAPPED: any
 *   `parenthesized_expression`, `as_expression`, `satisfies_expression` and `non_null_expression`
 *   around it removed, each by its first named child that is no `comment` (`(r) = g`, `(u)++`,
 *   `(f as any) = g`, `f! = g` write the name);
 * - METHOD: for each element of B, the METHOD of `nodes` whose `nameRange` starts at that binding's
 *   name node's start, and that METHOD's DEFINES edge (`edges`, from its id to a SYMBOL fqn). Refused
 *   when an element has no such METHOD or the METHOD has no DEFINES (an inline METHOD has none),
 *   when they name more than one fqn, or when the fqn F has DEFINES edges from any node other than
 *   those METHODs (decision 399's ids pass through blocks and inline functions, so two declarations
 *   can share one SYMBOL, and an edge to it could not say which body runs; decision 465 Q3);
 * - otherwise the site's `localFunction` is F.
 */
export function localFunctionsOf(
  path: string,
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
  refSites: readonly RefSite[],
): readonly RefSite[] {
  const candidates = new Map<string, number>();
  refSites.forEach((site, index) => {
    if (
      (site.kind === 'call' || site.kind === 'reference') &&
      site.boundLocally === true &&
      site.nameParts.length === 1 &&
      site.computedReceiver !== true
    ) {
      candidates.set(`${site.position.row}:${site.position.column}`, index);
    }
  });
  if (candidates.size === 0 || root.hasError === true) return refSites;

  const fqnOf = new Map<string, string>();
  const definers = new Map<string, number>();
  for (const edge of edges) {
    if (edge.type !== 'DEFINES' || edge.to.by !== 'fqn') continue;
    definers.set(edge.to.key, (definers.get(edge.to.key) ?? 0) + 1);
    if (edge.from.by === 'id') fqnOf.set(edge.from.key, edge.to.key);
  }
  const methodAt = new Map<string, string>();
  for (const node of nodes) {
    if (node.label !== 'METHOD' || node.nameRange === undefined) continue;
    const fqn = fqnOf.get(node.id);
    if (fqn !== undefined)
      methodAt.set(`${node.nameRange.startRow}:${node.nameRange.startColumn}`, fqn);
  }

  const strict = isStrict(root, path);
  const scopes = new ScopePath([{ kind: 'barrier', node: root }]);
  const linked = new Map<number, string>();

  /** Whether code of a non-strict file may bind `name` in `scope` where it runs: an `eval`, ANNEX B. */
  const mayRebind = (scope: Scope, name: string): boolean => {
    if (strict || (scope.kind !== 'function' && scope.kind !== 'params')) return false;
    const { kind, node } = scope;
    scope.hasEval ??= hasOwnEval(kind === 'params' ? (parametersNode(node) ?? node) : node);
    return scope.hasEval || scope.annexB?.has(name) === true;
  };

  const decide = (name: string): string | undefined => {
    const decider = scopes.nearest((scope) => {
      if (scope.kind === 'with' || scope.kind === 'barrier') return true;
      if (scope.bindings === undefined) computeBindings(scope);
      return mayRebind(scope, name) || scope.bindings?.has(name) === true;
    });
    const found = decider?.bindings?.get(name);
    if (decider === undefined || found === undefined || mayRebind(decider, name)) return undefined;
    return linkOf(decider, name, found);
  };

  const linkOf = (scope: Scope, name: string, found: Binding[]): string | undefined => {
    const onlyFn = found.every((b) => b.kind === 'function');
    const withBody = found.filter((b) => b.hasBody === true).length;
    const shaped =
      (onlyFn && withBody === 1) || (found.length === 1 && found[0]?.kind === 'const-fn');
    if (!shaped) return undefined;
    scope.writes ??= writesIn(scope.node);
    if (scope.writes.has(name)) return undefined;
    let target: string | undefined;
    for (const binding of found) {
      const at = binding.nameNode.startPosition;
      const fqn = methodAt.get(`${at.row}:${at.column}`);
      if (fqn === undefined || (target !== undefined && target !== fqn)) return undefined;
      target = fqn;
    }
    if (target === undefined || definers.get(target) !== found.length) return undefined;
    return target;
  };

  const walk = (node: SyntaxNode): void => {
    if (node.type === 'identifier' || node.type === 'shorthand_property_identifier') {
      const key = `${node.startPosition.row}:${node.startPosition.column}`;
      const index = candidates.get(key);
      const site = index === undefined ? undefined : refSites[index];
      if (index !== undefined && site !== undefined && node.text === site.nameParts[0]) {
        candidates.delete(key);
        const fqn = decide(node.text);
        if (fqn !== undefined) linked.set(index, fqn);
      }
      return;
    }
    const before = scopes.enter(node);
    for (const child of node.namedChildren) walk(child);
    scopes.path.length = before;
  };
  for (const child of root.namedChildren) walk(child);

  if (linked.size === 0) return refSites;
  return refSites.map((site, index) => {
    const fqn = linked.get(index);
    return fqn === undefined ? site : { ...site, localFunction: fqn };
  });
}

type Kind =
  | 'function'
  | 'const-fn'
  | 'const'
  | 'let'
  | 'var'
  | 'param'
  | 'catch'
  | 'class'
  | 'fnexpr'
  | 'destructure';

export interface Binding {
  readonly kind: Kind;
  readonly nameNode: SyntaxNode;
  readonly hasBody?: boolean;
  /** The declarator that binds the name alone, not through a pattern. */
  readonly declarator?: SyntaxNode;
}

export interface Scope {
  /**
   * `params`: a function's parameter list, on top of the `function` scope it hides the body of.
   * `decorator`: a parameter's, on top of both, which it is outside of.
   */
  readonly kind: 'function' | 'params' | 'decorator' | 'block' | 'name' | 'with' | 'barrier';
  readonly node: SyntaxNode;
  bindings?: Map<string, Binding[]>;
  annexB?: Set<string>;
  writes?: Set<string>;
  hasEval?: boolean;
}

export const FUNCTION = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'generator_function',
  'arrow_function',
  'method_definition',
  'class_static_block',
]);
const FN_VALUE = new Set(['arrow_function', 'function_expression', 'generator_function']);
const FN_DECL = new Set(['function_declaration', 'generator_function_declaration']);
const CLASS = new Set(['class_declaration', 'abstract_class_declaration', 'class']);
const WRAPPERS = new Set(['parenthesized_expression', 'as_expression', 'satisfies_expression']);
const UNWRAP_WRITE = new Set([...WRAPPERS, 'non_null_expression']);
const BARRIER = new Set(['internal_module', 'module']);
const BLOCKS = new Set(['switch_body', 'for_statement', 'for_in_statement', 'catch_clause']);

export function spanKey(node: SyntaxNode): string {
  return `${node.type}:${node.startIndex}:${node.endIndex}`;
}

/** The scopes a walk of the tree is inside, outermost first (SCOPES, above). */
export class ScopePath {
  private readonly bodies = new Set<string>();

  constructor(readonly path: Scope[] = []) {}

  /** Adds the scopes `node` opens; the length to set `path` back to after its children. */
  enter(node: SyntaxNode): number {
    const { path, bodies } = this;
    const { type } = node;
    const before = path.length;
    const top = path.at(-1);
    if (top?.kind === 'function' && type === 'formal_parameters') {
      path.push({ kind: 'params', node: top.node });
    } else if (top?.kind === 'params' && isParameterDecorator(node, top.node)) {
      path.push({ kind: 'decorator', node });
    } else if (BARRIER.has(type)) path.push({ kind: 'barrier', node });
    else if (type === 'with_statement') path.push({ kind: 'with', node });
    else if (CLASS.has(type) && node.childForFieldName('name') !== null) {
      path.push({ kind: 'name', node });
    } else if (FUNCTION.has(type)) {
      if (
        (type === 'function_expression' || type === 'generator_function') &&
        node.childForFieldName('name') !== null
      ) {
        path.push({ kind: 'name', node });
      }
      path.push({ kind: 'function', node });
      const body = node.childForFieldName('body');
      if (body !== null) bodies.add(spanKey(body));
    } else if ((type === 'statement_block' && !bodies.has(spanKey(node))) || BLOCKS.has(type)) {
      path.push({ kind: 'block', node });
    }
    return before;
  }

  /**
   * The innermost scope in sight that `test` holds of: a parameter list sees no declaration of the body, and a
   * parameter's decorator nothing of the function.
   */
  nearest(test: (scope: Scope) => boolean): Scope | undefined {
    for (let i = this.path.length - 1; i >= 0; i -= 1) {
      const scope = this.path[i];
      if (scope !== undefined && test(scope)) return scope;
      if (scope?.kind === 'params') i -= 1;
      else if (scope?.kind === 'decorator') i -= 2;
    }
    return undefined;
  }

  /** The innermost scope that binds `name`, or one whose names the file does not tell. */
  binding(name: string): Scope | undefined {
    return this.nearest((scope) => {
      if (scope.kind === 'with' || scope.kind === 'barrier') return true;
      if (scope.bindings === undefined) computeBindings(scope);
      return scope.bindings?.has(name) === true || scope.annexB?.has(name) === true;
    });
  }
}

const parametersNode = (fn: SyntaxNode): SyntaxNode | null => fn.childForFieldName('parameters');

function isParameterDecorator(node: SyntaxNode, fn: SyntaxNode): boolean {
  if (node.type !== 'decorator') return false;
  const params = parametersNode(fn)?.namedChildren ?? [];
  return params.some((param) => param.namedChildren.some((c) => spanKey(c) === spanKey(node)));
}

function firstChild(node: SyntaxNode): SyntaxNode | undefined {
  return node.namedChildren.find((c) => c.type !== 'comment');
}

function strip(node: SyntaxNode, types: ReadonlySet<string>): SyntaxNode {
  let cur = node;
  while (types.has(cur.type)) {
    const next = firstChild(cur);
    if (next === undefined) break;
    cur = next;
  }
  return cur;
}

/** Adds each name a pattern, or an assignment's target, binds or writes. */
export function patternNames(node: SyntaxNode, out: SyntaxNode[]): void {
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier_pattern') {
    out.push(node);
    return;
  }
  // `[a.b] = v` writes a property, not `a`.
  if (node.type === 'member_expression' || node.type === 'subscript_expression') return;
  // A default value is read there, and binds nothing.
  const target = /^(?:object_)?assignment_pattern$/.test(node.type)
    ? node.childForFieldName('left')
    : null;
  for (const child of target === null ? node.namedChildren : [target]) patternNames(child, out);
}

function add(
  map: Map<string, Binding[]>,
  nameNode: SyntaxNode,
  kind: Kind,
  hasBody?: boolean,
  declarator?: SyntaxNode,
): void {
  const name = nameNode.text;
  if (name === '') return;
  const binding: Binding = {
    kind,
    nameNode,
    ...(hasBody !== undefined && { hasBody }),
    ...(declarator !== undefined && { declarator }),
  };
  const list = map.get(name);
  if (list === undefined) map.set(name, [binding]);
  else list.push(binding);
}

function addPattern(map: Map<string, Binding[]>, node: SyntaxNode | null, kind: Kind): void {
  if (node === null) return;
  const names: SyntaxNode[] = [];
  patternNames(node, names);
  for (const n of names) add(map, n, kind);
}

function declarators(
  decl: SyntaxNode,
  kind: 'const' | 'let' | 'var',
  map: Map<string, Binding[]>,
): void {
  for (const d of decl.namedChildren) {
    if (d.type !== 'variable_declarator') continue;
    const name = d.childForFieldName('name');
    if (name === null) continue;
    if (name.type === 'identifier') {
      const value = d.childForFieldName('value');
      const fnValue =
        kind === 'const' && value !== null && FN_VALUE.has(strip(value, WRAPPERS).type);
      add(map, name, fnValue ? 'const-fn' : kind, undefined, d);
    } else {
      addPattern(map, name, kind === 'var' ? 'var' : 'destructure');
    }
  }
}

function direct(stmt: SyntaxNode, map: Map<string, Binding[]>): void {
  const name = stmt.childForFieldName('name');
  switch (stmt.type) {
    case 'lexical_declaration':
      declarators(stmt, stmt.childForFieldName('kind')?.text === 'const' ? 'const' : 'let', map);
      return;
    case 'function_declaration':
    case 'generator_function_declaration':
      if (name !== null) add(map, name, 'function', stmt.childForFieldName('body') !== null);
      return;
    case 'function_signature':
      if (name !== null) add(map, name, 'function', false);
      return;
    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'enum_declaration':
    case 'internal_module':
    case 'module':
      if (name !== null) add(map, name, 'class');
      return;
    case 'labeled_statement': {
      const body = stmt.childForFieldName('body');
      if (body !== null) direct(body, map);
      return;
    }
    case 'using_declaration':
      declarators(stmt, 'let', map);
      return;
    case 'expression_statement': {
      const first = firstChild(stmt);
      const expr = first?.type === 'await_expression' ? firstChild(first) : first;
      if (expr?.type !== 'assignment_expression') return;
      const left = expr.childForFieldName('left');
      if (left === null) return;
      if (/\busing\b/.test(expr.text.slice(0, left.startIndex - expr.startIndex))) {
        addPattern(map, left, 'let');
      }
      return;
    }
    default:
  }
}

function hoisted(
  node: SyntaxNode,
  map: Map<string, Binding[]>,
  annexB: Set<string>,
  top: boolean,
): void {
  for (const child of node.namedChildren) {
    if (FUNCTION.has(child.type) || child.type === 'class_body') {
      const name = child.childForFieldName('name');
      if (FN_DECL.has(child.type) && !top && name !== null) annexB.add(name.text);
      continue;
    }
    if (child.type === 'variable_declaration') declarators(child, 'var', map);
    else if (child.type === 'for_in_statement' && child.childForFieldName('kind')?.text === 'var') {
      addPattern(map, child.childForFieldName('left'), 'var');
    }
    hoisted(child, map, annexB, false);
  }
}

/** What the statement `stmt` itself binds in the scope that holds it; a `var` too. */
export function directNames(stmt: SyntaxNode): ReadonlyMap<string, Binding[]> {
  const map = new Map<string, Binding[]>();
  if (stmt.type === 'variable_declaration') declarators(stmt, 'var', map);
  else direct(stmt, map);
  return map;
}

/** The scope of a file's own top-level declarations, direct or hoisted there; imports bind nothing in it. */
export function moduleScope(root: SyntaxNode): Scope {
  const bindings = new Map<string, Binding[]>();
  const annexB = new Set<string>();
  for (const statement of root.namedChildren) {
    direct(statement.childForFieldName('declaration') ?? statement, bindings);
  }
  hoisted(root, bindings, annexB, true);
  return { kind: 'block', node: root, bindings, annexB };
}

/** The names a file's own statements declare, imports aside: directly, or hoisted to its top level. */
export function declaredNames(root: SyntaxNode): ReadonlySet<string> {
  const { bindings, annexB } = moduleScope(root);
  return new Set([...(bindings?.keys() ?? []), ...(annexB ?? [])]);
}

function computeBindings(scope: Scope): void {
  const map = new Map<string, Binding[]>();
  const node = scope.node;
  if (scope.kind === 'function' || scope.kind === 'params') {
    const annexB = new Set<string>();
    for (const p of parametersNode(node)?.namedChildren ?? []) {
      if (p.type === 'comment') continue;
      const pattern = p.childForFieldName('pattern') ?? p;
      if (pattern.type !== 'this') addPattern(map, pattern, 'param');
    }
    addPattern(map, node.childForFieldName('parameter'), 'param');
    const body = scope.kind === 'params' ? null : node.childForFieldName('body');
    if (body?.type === 'statement_block') {
      for (const s of body.namedChildren) direct(s, map);
      hoisted(body, map, annexB, true);
    }
    scope.annexB = annexB;
  } else if (scope.kind === 'block') {
    if (node.type === 'statement_block') {
      for (const s of node.namedChildren) direct(s, map);
    } else if (node.type === 'switch_body') {
      for (const c of node.namedChildren) for (const s of c.namedChildren) direct(s, map);
    } else if (node.type === 'for_statement') {
      const init = node.childForFieldName('initializer');
      if (init?.type === 'lexical_declaration') direct(init, map);
    } else if (node.type === 'for_in_statement') {
      const kind = node.childForFieldName('kind')?.text;
      if (kind === 'let' || kind === 'const')
        addPattern(map, node.childForFieldName('left'), 'let');
    } else if (node.type === 'catch_clause') {
      addPattern(map, node.childForFieldName('parameter'), 'catch');
    }
  } else if (scope.kind === 'name') {
    const name = node.childForFieldName('name');
    if (name !== null) add(map, name, CLASS.has(node.type) ? 'class' : 'fnexpr');
  }
  scope.bindings = map;
}

function hasOwnEval(node: SyntaxNode): boolean {
  const visit = (n: SyntaxNode, own: boolean): boolean => {
    if (own && n.type === 'call_expression' && n.childForFieldName('function')?.text === 'eval')
      return true;
    const inner = own && !(n !== node && FUNCTION.has(n.type));
    return n.namedChildren.some((c) => visit(c, inner));
  };
  return visit(node, true);
}

/** Gives `found` each name assigned, updated or looped over under `node`; `scopes`, if any, is there at that time. */
export function eachWrite(
  node: SyntaxNode,
  scopes: ScopePath | undefined,
  found: (name: SyntaxNode) => void,
): void {
  const collect = (target: SyntaxNode | null): void => {
    if (target === null) return;
    const names: SyntaxNode[] = [];
    patternNames(target, names);
    for (const name of names) found(name);
  };
  const visit = (n: SyntaxNode): void => {
    const before = scopes?.enter(n);
    if (n.type === 'assignment_expression' || n.type === 'augmented_assignment_expression') {
      const left = n.childForFieldName('left');
      if (left !== null) {
        const l = strip(left, UNWRAP_WRITE);
        if (l.type === 'identifier' || l.type === 'object_pattern' || l.type === 'array_pattern')
          collect(l);
      }
    } else if (n.type === 'update_expression') {
      const arg = n.childForFieldName('argument');
      if (arg !== null) {
        const a = strip(arg, UNWRAP_WRITE);
        if (a.type === 'identifier') collect(a);
      }
    } else if (n.type === 'for_in_statement' && n.childForFieldName('kind') === null) {
      collect(n.childForFieldName('left'));
    }
    for (const c of n.namedChildren) visit(c);
    if (scopes !== undefined && before !== undefined) scopes.path.length = before;
  };
  visit(node);
}

/**
 * The names assigned, updated or looped over under `node`. With `scopes`, the module's own alone: less
 * the writes where a nearer scope binds the name.
 */
export function writesIn(node: SyntaxNode, scopes?: ScopePath): Set<string> {
  const writes = new Set<string>();
  eachWrite(node, scopes, ({ text }) => {
    if (scopes?.binding(text) === undefined) writes.add(text);
  });
  return writes;
}

function isStrict(root: SyntaxNode, path: string): boolean {
  if (path.endsWith('.mjs') || path.endsWith('.mts')) return true;
  let strict = false;
  let prologue = true;
  for (const child of root.namedChildren) {
    if (child.type === 'import_statement' || child.type === 'export_statement') return true;
    if (child.type === 'comment' || child.type === 'hash_bang_line' || !prologue) continue;
    const first = child.type === 'expression_statement' ? firstChild(child) : undefined;
    if (first?.type === 'string') {
      if (first.text === "'use strict'" || first.text === '"use strict"') strict = true;
    } else {
      prologue = false;
    }
  }
  return strict;
}
