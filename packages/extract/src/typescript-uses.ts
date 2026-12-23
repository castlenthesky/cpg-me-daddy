// REAL (loop 13 decision 596). Which names of a TypeScript, TSX or JavaScript file are read as a value, and
// which stand where nothing is read: what is assigned, declared or called, and an export clause.
import { writtenText } from './class-expressions';
import type { SyntaxNode } from './contract';

const WRAPPERS = new Set([
  'parenthesized_expression',
  'non_null_expression',
  'as_expression',
  'satisfies_expression',
  'type_assertion',
]);

/** What may stand before the value a wrapper holds: a comment, and the T of `<T>value`. */
const BESIDE = new Set(['comment', 'type_arguments']);

/** The name token of a name or a member access: what a ref site points at. */
function tokenOf(node: SyntaxNode): SyntaxNode | null {
  if (node.type === 'identifier') return node;
  return node.type === 'member_expression' ? node.childForFieldName('property') : null;
}

function inner(node: SyntaxNode | null): SyntaxNode | null {
  let current = node;
  while (current !== null && WRAPPERS.has(current.type)) {
    current = current.namedChildren.find((child) => !BESIDE.has(child.type)) ?? null;
  }
  return current;
}

/** Adds the names that a target (an assignment's, a declarator's, a parameter's) writes. */
function targets(raw: SyntaxNode | null, out: SyntaxNode[]): void {
  const node = inner(raw);
  if (node === null) return;
  switch (node.type) {
    case 'array_pattern':
    case 'object_pattern':
    case 'rest_pattern':
      for (const child of node.namedChildren) targets(child, out);
      return;
    case 'pair_pattern':
      targets(node.childForFieldName('value'), out);
      return;
    case 'assignment_pattern':
      targets(node.childForFieldName('left'), out);
      return;
    default: {
      const token = tokenOf(node);
      if (token !== null) out.push(token);
    }
  }
}

const TARGET_FIELD: ReadonlyMap<string, string> = new Map([
  ['assignment_expression', 'left'],
  ['augmented_assignment_expression', 'left'],
  ['update_expression', 'argument'],
  ['variable_declarator', 'name'],
  ['required_parameter', 'pattern'],
  ['optional_parameter', 'pattern'],
  ['arrow_function', 'parameter'],
  ['catch_clause', 'parameter'],
  ['for_in_statement', 'left'],
  ['function_expression', 'name'],
  ['generator_function', 'name'],
  ['call_expression', 'function'],
  ['new_expression', 'constructor'],
]);

/** The name tokens below `node` that `node` reads no value of. */
export function unreadNamesOf(node: SyntaxNode): readonly SyntaxNode[] {
  const field = TARGET_FIELD.get(node.type);
  const out: SyntaxNode[] = [];
  if (field !== undefined) targets(node.childForFieldName(field), out);
  else if (node.type === 'formal_parameters') {
    for (const child of node.namedChildren) targets(child, out);
  } else if (node.type === 'export_specifier') {
    for (const child of node.namedChildren) if (child.type === 'identifier') out.push(child);
  } else if (node.type === 'import_alias') {
    const name = node.namedChildren.find((child) => child.type === 'identifier');
    if (name !== undefined) out.push(name);
  } else if (node.type === 'unary_expression') {
    if (node.childForFieldName('operator')?.type === 'delete') {
      targets(node.childForFieldName('argument'), out);
    }
  } else if (node.type === 'jsx_closing_element') {
    // `</o.a.B>` repeats its opening tag: no name of it is read again.
    for (let name = node.childForFieldName('name'); name !== null;) {
      out.push(tokenOf(name) ?? name);
      name = name.childForFieldName('object');
    }
  } else if (node.type === 'jsx_opening_element' || node.type === 'jsx_self_closing_element') {
    const name = node.childForFieldName('name');
    if (name?.type === 'identifier' && /^[a-z]/.test(writtenText(name))) out.push(name);
  }
  return out;
}

/** The parameters of the function that `node`, a declaration, a method or `const f = ...`, declares. */
export function parametersOf(node: SyntaxNode): readonly SyntaxNode[] {
  const isExport = node.type === 'export_statement';
  const declared = isExport
    ? (node.childForFieldName('declaration') ?? node.childForFieldName('value'))
    : node;
  const declarator = declared?.namedChildren.find((child) => child.type === 'variable_declarator');
  const holder = inner(declarator?.childForFieldName('value') ?? declared);
  const list = holder?.childForFieldName('parameters') ?? null;
  return list === null ? [] : [list];
}
