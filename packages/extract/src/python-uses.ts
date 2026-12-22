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
const NAMES_ONLY = new Set(['type', 'case_pattern', 'type_parameter', 'type_alias_statement']);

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
  } else if (NAMES_ONLY.has(node.type)) names(node, out);
  else if (node.type === 'attribute') {
    // The attribute's own token is a name of the whole access, never a read of its own.
    const name = node.childForFieldName('attribute');
    if (name !== null) out.push(name);
  }
  return out;
}
