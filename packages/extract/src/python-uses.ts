// REAL (loop 13 decision 596). Which names of a Python file are read as a value, and which stand where
// nothing is read: what is assigned, declared, imported or called, a keyword, and an annotation's type.
import type { SyntaxNode } from './contract';

/** What a target is made of. Any other node in one (a subscript, a call that is called) is read. */
const PATTERNS = new Set([
  'dictionary_splat_pattern',
  'expression_list',
  'list',
  'list_pattern',
  'list_splat',
  'list_splat_pattern',
  'parenthesized_expression',
  'pattern_list',
  'tuple',
  'tuple_pattern',
]);

/** Adds the names that a target writes. */
function targets(node: SyntaxNode | null, out: SyntaxNode[]): void {
  if (node === null) return;
  switch (node.type) {
    case 'identifier':
      out.push(node);
      return;
    case 'attribute': {
      const name = node.childForFieldName('attribute');
      if (name !== null) out.push(name);
      return;
    }
    default:
      if (PATTERNS.has(node.type)) for (const child of node.namedChildren) targets(child, out);
  }
}

/** Adds every name below `node` that is in no call. */
function names(node: SyntaxNode, out: SyntaxNode[]): void {
  if (node.type === 'call') return;
  if (node.type === 'identifier') out.push(node);
  for (const child of node.namedChildren) names(child, out);
}

const TARGET_FIELD: ReadonlyMap<string, string> = new Map([
  ['assignment', 'left'],
  ['augmented_assignment', 'left'],
  ['named_expression', 'name'],
  ['for_statement', 'left'],
  ['keyword_argument', 'name'],
  ['default_parameter', 'name'],
  ['typed_default_parameter', 'name'],
  ['call', 'function'],
]);
/** Nodes each child of which is a target: what is declared or deleted there, not read. */
const DECLARES = new Set([
  'parameters',
  'lambda_parameters',
  'typed_parameter',
  'as_pattern_target',
  'delete_statement',
  'global_statement',
  'nonlocal_statement',
]);
/** The walk goes to what a `for` of these holds and not to the `for`. */
const COMPREHENSIONS = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);
/** Nodes no name below which is read, but for the arguments of a call. */
const NAMES_ONLY = new Set(['type', 'type_parameter', 'type_alias_statement']);

/**
 * Adds the names of a match pattern that it reads no value of: every name, but for the class of a
 * class pattern written as one name (`case Box():`), which Python evaluates for its isinstance test
 * (2026-12-22, owner request: a class read is a use). A dotted class (`case m.Box():`) stays unread: a
 * dotted name is no attribute node, so its parts would read as bare names (known limit).
 */
function patternNames(node: SyntaxNode, out: SyntaxNode[]): void {
  if (node.type === 'call') return;
  if (node.type === 'identifier') out.push(node);
  const cls = node.type === 'class_pattern' ? node.namedChildren[0] : undefined;
  const read = cls?.type === 'dotted_name' && cls.namedChildren.length === 1 ? cls : undefined;
  for (const child of node.namedChildren) {
    if (read === undefined || child.startIndex !== read.startIndex) patternNames(child, out);
  }
}

/**
 * The names a type expression writes: each identifier and each attribute (a dotted name, whole), but
 * none in a string (a forward reference: not read yet), a call (its arguments are values) or a literal.
 */
function typeNamesIn(node: SyntaxNode | null, out: SyntaxNode[]): void {
  if (node === null) return;
  if (node.type === 'identifier' || node.type === 'attribute') {
    out.push(node);
    return;
  }
  if (node.type === 'call' || node.type === 'string' || node.type === 'concatenated_string') return;
  for (const child of node.namedChildren) typeNamesIn(child, out);
}

/** One PEP 695 type parameter's name identifier, or undefined when the child binds none. */
function typeParameterName(node: SyntaxNode): SyntaxNode | undefined {
  if (node.type !== 'type') return undefined;
  const first = node.namedChildren[0];
  if (first?.type === 'identifier') return first;
  if (first?.type === 'constrained_type') {
    const inner = first.namedChildren[0]?.namedChildren[0];
    return inner?.type === 'identifier' ? inner : undefined;
  }
  if (first?.type === 'splat_type') {
    return first.namedChildren.find((child) => child.type === 'identifier');
  }
  return undefined;
}

export function typeParameterNames(node: SyntaxNode | null): string[] {
  if (node === null) return [];
  const own: string[] = [];
  for (const child of node.namedChildren) {
    const nameNode = typeParameterName(child);
    if (nameNode !== undefined && nameNode.text !== '') own.push(nameNode.text);
  }
  return own;
}

/**
 * `written` without those that a statement's own type parameters bind (PEP 695: the `T` of
 * `def f[T](x: T)`, the `P` of `P.args`): they hide what the file or a scope around calls the same.
 */
function notOwn(written: readonly SyntaxNode[], parameters: SyntaxNode | null): SyntaxNode[] {
  const own = typeParameterNames(parameters);
  return written.filter((name) => !own.includes(name.text.split('.', 1)[0]?.trim() ?? ''));
}

/** The type parameters of `type A[T] = ..`: they stand beside the name in its `left` field. */
function aliasParameters(node: SyntaxNode): SyntaxNode | null {
  const form = node.childForFieldName('left')?.namedChildren[0];
  return form?.namedChildren.find((child) => child.type === 'type_parameter') ?? null;
}

/**
 * REAL (2026-12-22, owner request): the names an assignment's annotation (`x: T = v`, `x: T`) or a
 * type alias's value (`type A = T`) writes as types. Any other node writes none.
 */
export function pythonTypeNames(node: SyntaxNode): readonly SyntaxNode[] {
  const out: SyntaxNode[] = [];
  if (node.type === 'assignment') typeNamesIn(node.childForFieldName('type'), out);
  else if (node.type === 'type_alias_statement') {
    typeNamesIn(node.childForFieldName('right'), out);
    return notOwn(out, aliasParameters(node));
  }
  return out;
}

const TYPED_PARAMETERS = new Set(['typed_parameter', 'typed_default_parameter']);

/**
 * REAL (2026-12-22): the names a def's signature writes as types: each typed parameter's annotation,
 * then the return annotation. A decorated def is read through its definition.
 */
export function pythonSignatureTypes(node: SyntaxNode): readonly SyntaxNode[] {
  const def = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  if (def?.type !== 'function_definition') return [];
  const out: SyntaxNode[] = [];
  for (const param of def.childForFieldName('parameters')?.namedChildren ?? []) {
    if (TYPED_PARAMETERS.has(param.type)) typeNamesIn(param.childForFieldName('type'), out);
  }
  typeNamesIn(def.childForFieldName('return_type'), out);
  return notOwn(out, def.childForFieldName('type_parameters'));
}

/** The name tokens below `node` that `node` reads no value of. */
export function unreadPythonNamesOf(node: SyntaxNode): readonly SyntaxNode[] {
  const field = TARGET_FIELD.get(node.type);
  const out: SyntaxNode[] = [];
  if (field !== undefined) targets(node.childForFieldName(field), out);
  else if (DECLARES.has(node.type)) {
    for (const child of node.namedChildren) targets(child, out);
  } else if (COMPREHENSIONS.has(node.type)) {
    for (const child of node.namedChildren) {
      if (child.type === 'for_in_clause') targets(child.childForFieldName('left'), out);
    }
  } else if (node.type === 'case_pattern') patternNames(node, out);
  else if (NAMES_ONLY.has(node.type)) names(node, out);
  else if (node.type === 'attribute') {
    // The attribute's own token is a name of the whole access, never a read of its own.
    const name = node.childForFieldName('attribute');
    if (name !== null) out.push(name);
  }
  return out;
}
