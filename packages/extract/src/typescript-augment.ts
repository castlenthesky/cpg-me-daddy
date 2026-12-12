// TypeScript augmentation blocks (BMO-237, controller decisions 423 and 427): what a file's
// `declare global`, `declare module '<string>'` and global-script declarations add to declarations
// outside the workspace. A pure syntax pass wired in extractor.ts for the `typescript` and `tsx`
// grammars only: no I/O, no cross-file knowledge. ts-path reads the result workspace-wide through
// DefinitionLookup.augmented, so an external-root or built-in answer refuses where tsc may name a
// workspace declaration.
//
// The classifier is an allowlist (decision 427): a form the inert lists do not name carries, an
// unrecognised node type and a parse error included. A form that could add a member no name lists
// (a heritage clause, a parse error, an unlisted statement or member) also merges.

import type { FileAugmentation, SyntaxNode } from './contract';

/**
 * REAL (BMO-237): `ExtractedFile.augmentation` for a TypeScript or TSX tree, as C-EXTRACT and
 * FileAugmentation state it: the file's blocks (`declare global { .. }`, `declare module '<string>'
 * { .. }` with a body, a script file taken whole), the sorted names they declare, and whether any of
 * them carries or merges. Returns `undefined` when the file holds no block. A root of type ERROR
 * returns `{ names: [], carries: true, merges: true }`. In a module file, a top-level
 * `ambient_declaration` with a parse error, or a top-level ERROR node whose text holds the word
 * `declare`, `global` or `module`, is a damaged block that carries and merges.
 */
export function augmentationOf(root: SyntaxNode): FileAugmentation | undefined {
  if (root.type === 'ERROR') return { names: [], carries: true, merges: true };
  const acc: Acc = { names: new Set(), carries: false, merges: false, found: false };
  const top = root.namedChildren;
  const isScript = !top.some((n) => n.type === 'import_statement' || n.type === 'export_statement');
  if (isScript) {
    readBlock(root, top, acc);
  } else {
    for (const node of top) readTopLevel(node, acc);
  }
  if (!acc.found) return undefined;
  return {
    names: [...acc.names].toSorted(),
    carries: acc.carries || acc.merges,
    merges: acc.merges,
  };
}

interface Acc {
  readonly names: Set<string>;
  carries: boolean;
  merges: boolean;
  found: boolean;
}

/** One block's working state: the names it declares, its type names and every declared name. */
interface Ctx {
  readonly names: Set<string>;
  carries: boolean;
  merges: boolean;
  readonly typeNames: Set<string>;
  readonly anyNames: Set<string>;
}

type Scope = ReadonlySet<string>;
const NO_SCOPE: Scope = new Set();

const DAMAGED = /\b(declare|global|module)\b/;

const field = (node: SyntaxNode, name: string): SyntaxNode | null => node.childForFieldName(name);
/** The node a field names, as a list of none or one. */
const fieldList = (node: SyntaxNode, name: string): readonly SyntaxNode[] => {
  const found = node.childForFieldName(name);
  return found === null ? [] : [found];
};
const childOf = (node: SyntaxNode, kind: string): SyntaxNode | undefined =>
  node.namedChildren.find((c) => c.type === kind);
const hasChild = (node: SyntaxNode, kind: string): boolean => childOf(node, kind) !== undefined;
const significant = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter((c) => c.type !== 'comment');

function damage(acc: Acc): void {
  acc.found = true;
  acc.carries = true;
  acc.merges = true;
}

/** A module file's top-level child: a damaged block, a block, or nothing. */
function readTopLevel(node: SyntaxNode, acc: Acc): void {
  if (node.type === 'ERROR') {
    if (DAMAGED.test(node.text)) damage(acc);
    return;
  }
  if (node.type !== 'ambient_declaration') return;
  if (node.hasError === true) {
    damage(acc);
    return;
  }
  for (const first of significant(node).slice(0, 1)) {
    if (first.type === 'statement_block') {
      readBlock(first, first.namedChildren, acc);
    } else if (first.type === 'module') {
      const name = field(first, 'name');
      const body = field(first, 'body');
      if (name?.type === 'string' && body !== null) readBlock(body, body.namedChildren, acc);
    }
  }
}

/** Classify one block's statements into `acc`; a block with a parse error adds no names. */
function readBlock(node: SyntaxNode, stmts: readonly SyntaxNode[], acc: Acc): void {
  acc.found = true;
  if (node.hasError === true) {
    acc.carries = true;
    acc.merges = true;
    return;
  }
  const ctx: Ctx = {
    names: new Set(),
    carries: false,
    merges: false,
    typeNames: new Set(),
    anyNames: new Set(),
  };
  for (const s of stmts) collectDeclared(s, ctx);
  for (const s of stmts) statement(s, ctx, NO_SCOPE);
  for (const n of ctx.names) acc.names.add(n);
  acc.carries ||= ctx.carries;
  acc.merges ||= ctx.merges;
}

/** The identifiers of a name node (an identifier or a dotted `nested_identifier`). */
function identifiersOf(node: SyntaxNode): string[] {
  if (node.type === 'nested_identifier') return node.namedChildren.flatMap(identifiersOf);
  if (['identifier', 'property_identifier', 'type_identifier'].includes(node.type))
    return [node.text];
  return [];
}

const TYPE_DECLS = new Set([
  'interface_declaration',
  'type_alias_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'enum_declaration',
  'internal_module',
  'module',
]);

/** The block's DECLARED TYPE NAMES and declared names, at any depth. */
function collectDeclared(node: SyntaxNode, ctx: Ctx): void {
  if (TYPE_DECLS.has(node.type)) {
    for (const n of fieldList(node, 'name').flatMap(identifiersOf)) {
      ctx.typeNames.add(n);
      ctx.anyNames.add(n);
    }
  } else if (node.type === 'function_signature' || node.type === 'function_declaration') {
    for (const n of fieldList(node, 'name').flatMap(identifiersOf)) ctx.anyNames.add(n);
  } else if (node.type === 'variable_declarator') {
    const name = field(node, 'name');
    if (name?.type === 'identifier') ctx.anyNames.add(name.text);
  }
  for (const c of node.namedChildren) collectDeclared(c, ctx);
}

function nameOf(node: SyntaxNode, ctx: Ctx): void {
  for (const name of fieldList(node, 'name')) {
    const id = memberName(name, ctx);
    if (id !== undefined) ctx.names.add(id);
  }
}

/** A member's name text, or `undefined` (a computed name carries). */
function memberName(name: SyntaxNode, ctx: Ctx): string | undefined {
  switch (name.type) {
    case 'property_identifier':
    case 'identifier':
    case 'private_property_identifier':
    case 'number':
    case 'type_identifier':
      return name.text;
    case 'string':
      return name.text.slice(1, -1);
    default:
      ctx.carries = true;
      return undefined;
  }
}

/** Type parameters: names join the returned scope; constraints and defaults are classified in it. */
function typeParams(node: SyntaxNode, ctx: Ctx, scope: Scope): Scope {
  const list = childOf(node, 'type_parameters');
  if (list === undefined) return scope;
  const next = new Set(scope);
  const params = list.namedChildren.filter((p) => p.type === 'type_parameter');
  for (const p of params) {
    for (const name of fieldList(p, 'name')) next.add(name.text);
  }
  for (const p of params) {
    const nameAt = p.childForFieldName('name')?.startIndex;
    for (const c of p.namedChildren) {
      if (c.startIndex !== nameAt) classifyType(c, ctx, next);
    }
  }
  return next;
}

function parameters(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  for (const list of fieldList(node, 'parameters')) {
    for (const p of list.namedChildren) {
      if (p.type !== 'required_parameter' && p.type !== 'optional_parameter') ctx.carries = true;
      for (const t of fieldList(p, 'type')) classifyType(t, ctx, scope);
      if (field(p, 'value') !== null) ctx.carries = true;
    }
  }
}

function returnType(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  const r = field(node, 'return_type') ?? field(node, 'type');
  if (r !== null) classifyType(r, ctx, scope);
}

/** Type parameters, parameters and return type of a signature-like node. */
function signature(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  const inner = typeParams(node, ctx, scope);
  parameters(node, ctx, inner);
  returnType(node, ctx, inner);
}

const INERT_LEAVES = new Set([
  'comment',
  'predefined_type',
  'literal_type',
  'this_type',
  'string_fragment',
]);
const INERT_CONTAINERS = new Set([
  'type_annotation',
  'asserts_annotation',
  'type_predicate_annotation',
  'array_type',
  'tuple_type',
  'union_type',
  'intersection_type',
  'parenthesized_type',
  'readonly_type',
  'index_type_query',
  'optional_type',
  'rest_type',
  'template_literal_type',
  'template_type',
  'asserts',
  'constraint',
  'default_type',
]);

function classifyType(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  const t = node.type;
  if (INERT_LEAVES.has(t)) return;
  if (INERT_CONTAINERS.has(t)) {
    for (const c of node.namedChildren) classifyType(c, ctx, scope);
    return;
  }
  switch (t) {
    case 'required_parameter':
    case 'optional_parameter':
    case 'type_predicate':
      for (const inner of fieldList(node, 'type')) classifyType(inner, ctx, scope);
      return;
    case 'function_type':
    case 'constructor_type':
      signature(node, ctx, scope);
      return;
    case 'object_type':
      members(node, ctx, scope);
      return;
    case 'type_identifier':
      if (!scope.has(node.text) && !ctx.typeNames.has(node.text)) ctx.carries = true;
      return;
    case 'generic_type': {
      const name = field(node, 'name');
      if (name?.type !== 'type_identifier') ctx.carries = true;
      else classifyType(name, ctx, scope);
      for (const args of fieldList(node, 'type_arguments')) {
        for (const a of args.namedChildren) classifyType(a, ctx, scope);
      }
      return;
    }
    default:
      ctx.carries = true;
  }
}

function isAccessor(member: SyntaxNode, name: SyntaxNode): boolean {
  return /\b(get|set)\b/.test(member.text.slice(0, name.startIndex - member.startIndex));
}

/** Members of an `interface_body`, `object_type` or `class_body`. */
function members(body: SyntaxNode, ctx: Ctx, scope: Scope): void {
  for (const m of body.namedChildren) {
    switch (m.type) {
      case 'comment':
        break;
      case 'property_signature':
      case 'public_field_definition': {
        nameOf(m, ctx);
        const t = field(m, 'type');
        if (t !== null) classifyType(t, ctx, scope);
        if (m.type === 'public_field_definition' && field(m, 'value') !== null) ctx.carries = true;
        break;
      }
      case 'method_signature':
      case 'abstract_method_signature':
      case 'method_definition': {
        const name = field(m, 'name');
        if (name !== null && isAccessor(m, name)) {
          ctx.merges = true;
          break;
        }
        nameOf(m, ctx);
        if (m.type === 'method_definition') ctx.carries = true;
        else signature(m, ctx, scope);
        break;
      }
      case 'call_signature':
      case 'construct_signature':
        signature(m, ctx, scope);
        break;
      case 'index_signature':
        if (hasChild(m, 'mapped_type_clause')) {
          ctx.carries = true;
        } else {
          for (const c of m.namedChildren) {
            if (c.type !== 'identifier' && c.type !== 'comment') classifyType(c, ctx, scope);
          }
        }
        break;
      default:
        ctx.merges = true;
    }
  }
}

function enumBody(body: SyntaxNode, ctx: Ctx): void {
  for (const m of body.namedChildren) {
    if (m.type === 'property_identifier') {
      ctx.names.add(m.text);
    } else if (m.type === 'enum_assignment') {
      nameOf(m, ctx);
      const v = field(m, 'value');
      if (v === null || (v.type !== 'number' && v.type !== 'string')) ctx.carries = true;
    }
  }
}

function statementList(nodes: readonly SyntaxNode[], ctx: Ctx, scope: Scope): void {
  for (const s of nodes) statement(s, ctx, scope);
}

function statement(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  switch (node.type) {
    case 'comment':
    case 'empty_statement':
      return;
    case 'interface_declaration': {
      nameOf(node, ctx);
      if (hasChild(node, 'extends_type_clause')) ctx.merges = true;
      const inner = typeParams(node, ctx, scope);
      for (const body of fieldList(node, 'body')) members(body, ctx, inner);
      return;
    }
    case 'type_alias_declaration': {
      nameOf(node, ctx);
      const inner = typeParams(node, ctx, scope);
      for (const v of fieldList(node, 'value')) classifyType(v, ctx, inner);
      return;
    }
    case 'enum_declaration': {
      nameOf(node, ctx);
      for (const body of fieldList(node, 'body')) enumBody(body, ctx);
      return;
    }
    case 'internal_module':
    case 'module': {
      const name = field(node, 'name');
      if (name !== null && name.type !== 'string') {
        for (const n of identifiersOf(name)) ctx.names.add(n);
      }
      const body = field(node, 'body');
      if (body !== null) statementList(body.namedChildren, ctx, scope);
      return;
    }
    case 'function_signature':
      nameOf(node, ctx);
      signature(node, ctx, scope);
      return;
    case 'function_declaration':
      nameOf(node, ctx);
      ctx.carries = true;
      return;
    case 'variable_declaration':
    case 'lexical_declaration':
      for (const d of node.namedChildren) {
        const name = field(d, 'name');
        if (name?.type === 'identifier') ctx.names.add(name.text);
        else ctx.carries = true;
        for (const t of fieldList(d, 'type')) classifyType(t, ctx, scope);
        if (field(d, 'value') !== null) ctx.carries = true;
      }
      return;
    case 'class_declaration':
    case 'abstract_class_declaration': {
      nameOf(node, ctx);
      if (hasChild(node, 'class_heritage')) ctx.merges = true;
      const inner = typeParams(node, ctx, scope);
      for (const body of fieldList(node, 'body')) members(body, ctx, inner);
      return;
    }
    case 'ambient_declaration':
      for (const c of node.namedChildren) {
        if (c.type === 'statement_block') statementList(c.namedChildren, ctx, scope);
        else statement(c, ctx, scope);
      }
      return;
    case 'export_statement':
      exportStatement(node, ctx, scope);
      return;
    case 'import_statement':
      ctx.carries = true;
      return;
    case 'expression_statement': {
      // The grammar reads `namespace N { .. }` as an expression statement around an internal_module.
      const only = significant(node);
      if (only.length === 1 && only[0]?.type === 'internal_module') {
        statement(only[0], ctx, scope);
        return;
      }
      ctx.merges = true;
      return;
    }
    default:
      ctx.merges = true;
  }
}

function exportStatement(node: SyntaxNode, ctx: Ctx, scope: Scope): void {
  const declaration = field(node, 'declaration');
  if (declaration !== null) {
    statement(declaration, ctx, scope);
    return;
  }
  const value = field(node, 'value');
  if (value !== null) {
    if (value.type !== 'identifier' || !ctx.anyNames.has(value.text)) ctx.carries = true;
    return;
  }
  if (field(node, 'source') !== null) {
    ctx.carries = true;
    return;
  }
  const clause = childOf(node, 'export_clause');
  if (clause !== undefined) {
    for (const spec of clause.namedChildren) {
      if (!ctx.anyNames.has(field(spec, 'name')?.text ?? '')) ctx.carries = true;
      for (const alias of fieldList(spec, 'alias')) ctx.names.add(alias.text);
    }
    return;
  }
  const kids = significant(node);
  const only = kids[0];
  if (kids.length === 1 && only?.type === 'identifier') {
    if (!ctx.anyNames.has(only.text)) ctx.carries = true;
    return;
  }
  ctx.carries = true;
}
