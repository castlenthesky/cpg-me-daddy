// TypeScript typed identifier receivers and declared type members (BMO-229 R1a, controller
// decisions 378 and 379). Pure syntax passes wired in extractor.ts for `typescript` and `tsx`
// grammars only: no I/O, no cross-file knowledge.

import type { SourceRange } from '@cpg/model';
import type { EdgeElement, NodeElement, RefSite, SyntaxNode, TypeMember } from './contract';

// ── Shared AST helpers ──

function rangeKey(r: SourceRange): string {
  return `${String(r.startRow)}:${String(r.startColumn)}-${String(r.endRow)}:${String(r.endColumn)}`;
}

function syntaxRangeKey(node: SyntaxNode): string {
  return `${String(node.startPosition.row)}:${String(node.startPosition.column)}-${String(node.endPosition.row)}:${String(node.endPosition.column)}`;
}

function posKey(row: number, column: number): string {
  return `${String(row)}:${String(column)}`;
}

function sameSpan(a: SyntaxNode, b: SyntaxNode): boolean {
  return a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;
}

function firstNonComment(node: SyntaxNode): SyntaxNode | undefined {
  return node.namedChildren.find((child) => child.type !== 'comment');
}

function hasDamage(node: SyntaxNode): boolean {
  if (node.hasError === true || node.type === 'ERROR' || node.startIndex === node.endIndex) {
    return true;
  }
  for (const child of node.namedChildren) {
    if (hasDamage(child)) return true;
  }
  return false;
}

function hasDirectDamage(node: SyntaxNode, skip: SyntaxNode | null): boolean {
  return node.namedChildren.some(
    (child) =>
      (skip === null || !sameSpan(child, skip)) &&
      (child.type === 'ERROR' || child.startIndex === child.endIndex),
  );
}

/** Whether tree-sitter ended `node` early inside `scope` (decision 222(3), same test as typescript.ts). */
function endsEarly(node: SyntaxNode, scope: SyntaxNode): boolean {
  const path: SyntaxNode[] = [];
  let current = scope;
  while (!sameSpan(current, node)) {
    const child = current.namedChildren.find(
      (c) =>
        c.startIndex <= node.startIndex && node.endIndex <= c.endIndex && c.endIndex > c.startIndex,
    );
    if (child === undefined) return false;
    path.push(child);
    current = child;
  }
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const pathNode = path[i];
    const parent = i === 0 ? scope : path[i - 1];
    if (pathNode === undefined || parent === undefined) return false;
    const siblings = parent.namedChildren;
    const index = siblings.findIndex((sibling) => sameSpan(sibling, pathNode));
    const next = index < 0 ? undefined : siblings[index + 1];
    if (next === undefined) continue;
    if (next.type !== 'ERROR' || next.startIndex < node.endIndex) return false;
    const between = scope.text.slice(
      node.endIndex - scope.startIndex,
      next.startIndex - scope.startIndex,
    );
    if (!/^\s*$/.test(between)) return false;
    return !(next.text.startsWith('=') && !next.text.startsWith('=>'));
  }
  return false;
}

/** Unnamed source text inside `node` before `before`, with intervening named children cut out. */
function unnamedPrefix(node: SyntaxNode, before: SyntaxNode): string {
  const limit = before.startIndex - node.startIndex;
  if (limit <= 0) return '';
  let cursor = 0;
  let result = '';
  for (const child of node.namedChildren) {
    const start = child.startIndex - node.startIndex;
    if (start >= limit) break;
    const end = Math.min(child.endIndex - node.startIndex, limit);
    if (start > cursor) {
      result += `${node.text.slice(cursor, start)} `;
    }
    if (end > cursor) cursor = end;
  }
  if (limit > cursor) {
    result += node.text.slice(cursor, limit);
  }
  return result;
}

const KEYWORD_STATIC = /\bstatic\b/;
const KEYWORD_GET = /\bget\b/;
const KEYWORD_SET = /\bset\b/;
const KEYWORD_READONLY = /\breadonly\b/;
const IMPORT_TYPE_PREFIX = /^\s*import\s+type\s*$/;
const INLINE_TYPE_PREFIX = /^\s*type\b/;

// ── Part 1: ExtractedFile.typeMembers ──

function memberNameNode(node: SyntaxNode, allowPrivate: boolean): SyntaxNode | undefined {
  const nameNode = node.childForFieldName('name');
  if (
    nameNode === null ||
    (nameNode.type !== 'property_identifier' &&
      (!allowPrivate || nameNode.type !== 'private_property_identifier')) ||
    nameNode.text === '' ||
    nameNode.text.includes('\u0000')
  ) {
    return undefined;
  }
  return nameNode;
}

function collectConstructorParamProperties(
  ctor: SyntaxNode,
  typeFqn: string,
  out: TypeMember[],
): void {
  const paramsNode = ctor.childForFieldName('parameters');
  if (paramsNode === null) return;
  for (const param of paramsNode.namedChildren) {
    if (param.type !== 'required_parameter' && param.type !== 'optional_parameter') continue;
    const pattern = param.childForFieldName('pattern');
    if (pattern?.type !== 'identifier' || pattern.text === '' || pattern.text.includes('\u0000')) {
      continue;
    }
    const hasAccessibility = param.namedChildren.some(
      (child) => child.type === 'accessibility_modifier',
    );
    const hasReadonly = KEYWORD_READONLY.test(unnamedPrefix(param, pattern));
    if (!hasAccessibility && !hasReadonly) continue;
    out.push({ typeFqn, name: pattern.text, kind: 'property', static: false });
  }
}

/**
 * REAL (BMO-229 R1a): `ExtractedFile.typeMembers` for a TypeScript or TSX tree (C-EXTRACT).
 * Lists every own member declaration of each class and interface `TYPE_DECL` in source order,
 * reading `typeFqn` and each member's `fqn` from `nodes` and `edges` (matched by range). Returns
 * `undefined` when the file lists no entry.
 */
export function typeMembersOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
): readonly TypeMember[] | undefined {
  const definesById = new Map<string, string>();
  for (const edge of edges) {
    if (edge.type === 'DEFINES' && edge.from.by === 'id' && edge.to.by === 'fqn') {
      definesById.set(edge.from.key, edge.to.key);
    }
  }

  const typeDeclFqnByRange = new Map<string, string>();
  const memberFqnByRange = new Map<string, string>();
  for (const node of nodes) {
    const fqn = definesById.get(node.id);
    if (fqn === undefined) continue;
    if (
      node.label === 'TYPE_DECL' &&
      (node.properties['kind'] === 'class' || node.properties['kind'] === 'interface')
    ) {
      typeDeclFqnByRange.set(rangeKey(node.range), fqn);
    } else if (node.label === 'METHOD' || node.label === 'MEMBER') {
      memberFqnByRange.set(rangeKey(node.range), fqn);
    }
  }
  if (typeDeclFqnByRange.size === 0) return undefined;

  const out: TypeMember[] = [];

  const emitBody = (body: SyntaxNode, typeFqn: string, isInterface: boolean): void => {
    for (const child of body.namedChildren) {
      if (child.type === 'ERROR') continue;
      if (
        child.type === 'method_definition' ||
        child.type === 'method_signature' ||
        child.type === 'abstract_method_signature'
      ) {
        const nameNode = memberNameNode(child, !isInterface);
        if (nameNode !== undefined) {
          const prefix = unnamedPrefix(child, nameNode);
          const isStatic = !isInterface && KEYWORD_STATIC.test(prefix);
          const isAccessor = KEYWORD_GET.test(prefix) || KEYWORD_SET.test(prefix);
          if (!isInterface && !isStatic && !isAccessor && nameNode.text === 'constructor') {
            if (child.type === 'method_definition') {
              collectConstructorParamProperties(child, typeFqn, out);
            }
          } else {
            const fqn = memberFqnByRange.get(syntaxRangeKey(child));
            out.push({
              typeFqn,
              name: nameNode.text,
              kind: isAccessor ? 'accessor' : 'method',
              static: isStatic,
              ...(fqn !== undefined ? { fqn } : {}),
            });
          }
        }
        const methodBody = child.childForFieldName('body');
        if (methodBody !== null) visit(methodBody);
      } else if (child.type === 'public_field_definition' && !isInterface) {
        const nameNode = memberNameNode(child, true);
        if (nameNode !== undefined) {
          const isStatic = KEYWORD_STATIC.test(unnamedPrefix(child, nameNode));
          const fqn = memberFqnByRange.get(syntaxRangeKey(child));
          out.push({
            typeFqn,
            name: nameNode.text,
            kind: 'property',
            static: isStatic,
            ...(fqn !== undefined ? { fqn } : {}),
          });
        }
        const value = child.childForFieldName('value');
        if (value !== null) visit(value);
      } else if (child.type === 'property_signature' && isInterface) {
        const nameNode = memberNameNode(child, false);
        if (nameNode !== undefined) {
          const fqn = memberFqnByRange.get(syntaxRangeKey(child));
          out.push({
            typeFqn,
            name: nameNode.text,
            kind: 'property',
            static: false,
            ...(fqn !== undefined ? { fqn } : {}),
          });
        }
      } else if (child.type === 'class_static_block') {
        visit(child);
      }
    }
  };

  const handleTypeDecl = (decl: SyntaxNode, rangeOwner: SyntaxNode): boolean => {
    const isClass = decl.type === 'class_declaration' || decl.type === 'abstract_class_declaration';
    const isInterface = decl.type === 'interface_declaration';
    if (!isClass && !isInterface) return false;
    const typeFqn = typeDeclFqnByRange.get(syntaxRangeKey(rangeOwner));
    const body = decl.childForFieldName('body');
    if (typeFqn !== undefined && body !== null) {
      emitBody(body, typeFqn, isInterface);
    } else if (body !== null) {
      visit(body);
    }
    return true;
  };

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR') return;
    if (node.type === 'export_statement') {
      const decl = node.childForFieldName('declaration');
      if (decl !== null && handleTypeDecl(decl, node)) return;
    }
    if (handleTypeDecl(node, node)) return;
    for (const child of node.namedChildren) visit(child);
  };

  visit(root);
  return out.length === 0 ? undefined : out;
}

// ── Part 2: RefSite.receiverType ──

interface ValueBinding {
  count: number;
  declaredType?: string;
  extraShadowNodes?: readonly SyntaxNode[];
}

interface LexicalScope {
  readonly node: SyntaxNode;
  readonly isModule: boolean;
  readonly values: Map<string, ValueBinding>;
  readonly types: Set<string>;
  narrowed?: ReadonlySet<string>;
}

const FUNCTION_SCOPE_TYPES: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'generator_function',
  'arrow_function',
  'method_definition',
  'class_static_block',
]);

const VAR_HOIST_STOP_TYPES: ReadonlySet<string> = new Set([
  ...FUNCTION_SCOPE_TYPES,
  'public_field_definition',
  'ambient_declaration',
  'internal_module',
  'module',
  'interface_declaration',
  'type_alias_declaration',
]);

const INTERVENING_SCOPE_TYPES: ReadonlySet<string> = new Set([
  'statement_block',
  'switch_body',
  'for_statement',
  'for_in_statement',
  'catch_clause',
  'class_declaration',
  'abstract_class_declaration',
  'class',
]);

function addValue(
  scope: LexicalScope,
  name: string,
  declaredType?: string,
  extraShadowNodes?: readonly SyntaxNode[],
): void {
  if (name === '' || name.includes('\u0000')) return;
  const existing = scope.values.get(name);
  if (existing === undefined) {
    scope.values.set(name, {
      count: 1,
      ...(declaredType !== undefined ? { declaredType } : {}),
      ...(extraShadowNodes !== undefined && extraShadowNodes.length > 0
        ? { extraShadowNodes }
        : {}),
    });
  } else {
    existing.count += 1;
    delete existing.declaredType;
    delete existing.extraShadowNodes;
  }
}

function identifierWords(text: string): string[] {
  return text.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu) ?? [];
}

function patternNames(node: SyntaxNode): string[] {
  if (node.type === 'identifier') return node.text === '' ? [] : [node.text];
  if (node.type === 'ERROR' || hasDamage(node)) return identifierWords(node.text);
  const names: string[] = [];
  const walk = (current: SyntaxNode): void => {
    if (
      (current.type === 'identifier' || current.type === 'shorthand_property_identifier_pattern') &&
      current.text !== ''
    ) {
      names.push(current.text);
    }
    for (const child of current.namedChildren) walk(child);
  };
  walk(node);
  return names;
}

function isNullOrUndefinedType(node: SyntaxNode): boolean {
  if (node.type === 'literal_type') {
    const inner = firstNonComment(node);
    return inner !== undefined && (inner.type === 'null' || inner.type === 'undefined');
  }
  if (node.type === 'predefined_type') {
    return node.text === 'undefined' || node.text === 'null';
  }
  return false;
}

function collectUnionMembers(node: SyntaxNode, out: SyntaxNode[]): boolean {
  let current = node;
  while (current.type === 'parenthesized_type') {
    const inner = firstNonComment(current);
    if (inner === undefined) return false;
    current = inner;
  }
  if (current.type === 'union_type') {
    const children = current.namedChildren.filter((c) => c.type !== 'comment');
    if (children.length === 0) return false;
    for (const child of children) {
      if (!collectUnionMembers(child, out)) return false;
    }
    return true;
  }
  if (isNullOrUndefinedType(current)) return true;
  out.push(current);
  return true;
}

/** Reads plain type reference name T from a type_annotation, stripping parens and null/undefined union members. */
function declaredTypeFromAnnotation(
  typeAnn: SyntaxNode,
  enclosingScope: SyntaxNode,
): string | undefined {
  if (hasDamage(typeAnn) || endsEarly(typeAnn, enclosingScope)) return undefined;
  const nonComments = typeAnn.namedChildren.filter((c) => c.type !== 'comment');
  const [typeNode] = nonComments;
  if (nonComments.length !== 1 || typeNode === undefined) return undefined;
  const members: SyntaxNode[] = [];
  if (!collectUnionMembers(typeNode, members) || members.length !== 1) return undefined;
  const [only] = members;
  if (only === undefined) return undefined;
  if (only.type === 'type_identifier' && only.text !== '' && !only.text.includes('\u0000')) {
    return only.text;
  }
  if (only.type === 'generic_type') {
    const name = only.childForFieldName('name');
    if (name?.type === 'type_identifier' && name.text !== '' && !name.text.includes('\u0000')) {
      return name.text;
    }
  }
  return undefined;
}

/** Reads T from an unannotated declarator's `new T(..)` / `new T<..>(..)` initializer (parens unwrapped). */
function declaredTypeFromNewInit(value: SyntaxNode): string | undefined {
  let current = value;
  while (current.type === 'parenthesized_expression') {
    const inner = firstNonComment(current);
    if (inner === undefined) return undefined;
    current = inner;
  }
  if (current.type !== 'new_expression') return undefined;
  const args = current.childForFieldName('arguments');
  if (args === null) return undefined;
  if (hasDirectDamage(current, args)) return undefined;
  const typeArgs = current.childForFieldName('type_arguments');
  if (typeArgs !== null && hasDamage(typeArgs)) return undefined;
  const ctor = current.childForFieldName('constructor');
  if (ctor?.type !== 'identifier' || ctor.text === '' || ctor.text.includes('\u0000')) {
    return undefined;
  }
  return ctor.text;
}

function declaredTypeOfDeclarator(
  declarator: SyntaxNode,
  declarationStmt: SyntaxNode,
): string | undefined {
  const typeAnn = declarator.childForFieldName('type');
  if (typeAnn !== null) return declaredTypeFromAnnotation(typeAnn, declarationStmt);
  const value = declarator.childForFieldName('value');
  return value === null ? undefined : declaredTypeFromNewInit(value);
}

function addTypeParameters(scope: LexicalScope, owner: SyntaxNode): void {
  const typeParams = owner.childForFieldName('type_parameters');
  if (typeParams === null) return;
  for (const child of typeParams.namedChildren) {
    if (child.type !== 'type_parameter') continue;
    const name = child.childForFieldName('name');
    if (name !== null && name.text !== '') scope.types.add(name.text);
  }
}

function addFunctionParameters(scope: LexicalScope, fnNode: SyntaxNode): void {
  const paramsNode = fnNode.childForFieldName('parameters');
  if (paramsNode === null) {
    const single = fnNode.childForFieldName('parameter');
    if (single !== null && single.text !== '') addValue(scope, single.text);
    return;
  }
  for (const child of paramsNode.namedChildren) {
    if (child.type !== 'required_parameter' && child.type !== 'optional_parameter') continue;
    const pattern = child.childForFieldName('pattern');
    if (pattern === null || pattern.type === 'this') continue;
    if (pattern.type === 'identifier' && pattern.text !== '') {
      const typeAnn = child.childForFieldName('type');
      const declaredType =
        typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, paramsNode);
      addValue(scope, pattern.text, declaredType);
    } else {
      for (const name of patternNames(pattern)) addValue(scope, name);
    }
  }
}

function addImportBindings(scope: LexicalScope, stmt: SyntaxNode): void {
  const first = firstNonComment(stmt);
  const wholeTypeOnly = first !== undefined && IMPORT_TYPE_PREFIX.test(unnamedPrefix(stmt, first));
  const record = (name: string | undefined, typeOnly: boolean): void => {
    if (name === undefined || name === '') return;
    scope.types.add(name);
    if (!typeOnly) addValue(scope, name);
  };

  const req = stmt.namedChildren.find((c) => c.type === 'import_require_clause');
  if (req !== undefined) {
    const id = req.namedChildren.find((c) => c.type === 'identifier');
    record(id?.text, wholeTypeOnly);
    return;
  }
  const clause = stmt.namedChildren.find((c) => c.type === 'import_clause');
  if (clause === undefined) return;
  for (const part of clause.namedChildren) {
    if (part.type === 'identifier') {
      record(part.text, wholeTypeOnly);
    } else if (part.type === 'namespace_import') {
      const id = part.namedChildren.find((c) => c.type === 'identifier');
      record(id?.text, wholeTypeOnly);
    } else if (part.type === 'named_imports') {
      for (const spec of part.namedChildren) {
        if (spec.type !== 'import_specifier') continue;
        const nameNode = spec.childForFieldName('name');
        if (nameNode === null) continue;
        const aliasNode = spec.childForFieldName('alias');
        const localNode = aliasNode ?? nameNode;
        if (localNode.type !== 'identifier') continue;
        const inlineType = INLINE_TYPE_PREFIX.test(unnamedPrefix(spec, nameNode));
        record(localNode.text, wholeTypeOnly || inlineType);
      }
    }
  }
}

function addDeclarationToScope(scope: LexicalScope, decl: SyntaxNode): void {
  switch (decl.type) {
    case 'lexical_declaration':
      for (const child of decl.namedChildren) {
        if (child.type !== 'variable_declarator') continue;
        const nameNode = child.childForFieldName('name');
        if (nameNode === null) continue;
        if (nameNode.type === 'identifier' && nameNode.text !== '') {
          addValue(scope, nameNode.text, declaredTypeOfDeclarator(child, decl));
        } else {
          for (const name of patternNames(nameNode)) addValue(scope, name);
        }
      }
      break;
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_signature': {
      const nameNode = decl.childForFieldName('name');
      if (nameNode !== null && nameNode.text !== '') addValue(scope, nameNode.text);
      break;
    }
    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'enum_declaration': {
      const nameNode = decl.childForFieldName('name');
      if (nameNode !== null && nameNode.text !== '') {
        addValue(scope, nameNode.text);
        scope.types.add(nameNode.text);
      }
      break;
    }
    case 'interface_declaration':
    case 'type_alias_declaration': {
      const nameNode = decl.childForFieldName('name');
      if (nameNode !== null && nameNode.text !== '') scope.types.add(nameNode.text);
      break;
    }
    case 'internal_module':
    case 'module': {
      const nameNode = decl.childForFieldName('name');
      if (nameNode?.type === 'identifier' && nameNode.text !== '') {
        addValue(scope, nameNode.text);
        scope.types.add(nameNode.text);
      }
      break;
    }
    case 'import_statement':
      addImportBindings(scope, decl);
      break;
    case 'import_alias': {
      const id = decl.namedChildren.find((c) => c.type === 'identifier');
      if (id !== undefined && id.text !== '') {
        addValue(scope, id.text);
        scope.types.add(id.text);
      }
      break;
    }
    case 'ambient_declaration': {
      const inner = firstNonComment(decl);
      if (inner !== undefined) addDeclarationToScope(scope, inner);
      break;
    }
    case 'export_statement': {
      const inner = decl.childForFieldName('declaration');
      if (inner !== null) addDeclarationToScope(scope, inner);
      break;
    }
    case 'expression_statement': {
      const expr = firstNonComment(decl);
      if (expr?.type === 'assignment_expression') {
        const left = expr.childForFieldName('left');
        if (
          left !== null &&
          /\busing\b/.test(expr.text.slice(0, left.startIndex - expr.startIndex))
        ) {
          for (const name of patternNames(left)) addValue(scope, name);
        }
      }
      break;
    }
    case 'labeled_statement': {
      const body = decl.childForFieldName('body');
      if (body !== null) addDeclarationToScope(scope, body);
      break;
    }
    default:
      break;
  }
}

function collectDirectStatements(scope: LexicalScope, statements: readonly SyntaxNode[]): void {
  for (const stmt of statements) {
    if (stmt.type === 'ERROR') continue;
    addDeclarationToScope(scope, stmt);
  }
}

/** Collects `var` declarations and `for (var ...)` hoisted to `targetScope` (never crossing function boundaries). */
function collectHoistedVars(
  nodes: readonly SyntaxNode[],
  targetScope: LexicalScope,
  intervening: readonly SyntaxNode[],
): void {
  for (const node of nodes) {
    if (node.type === 'ERROR' || VAR_HOIST_STOP_TYPES.has(node.type)) {
      // Ambient `declare var x: T;` at module level is handled here too when direct in program/export.
      if (node.type === 'ambient_declaration' && targetScope.isModule) {
        const inner = firstNonComment(node);
        if (inner?.type === 'variable_declaration') {
          addVarDeclaration(inner, targetScope, intervening);
        }
      }
      continue;
    }
    if (node.type === 'variable_declaration') {
      addVarDeclaration(node, targetScope, intervening);
      continue;
    }
    if (node.type === 'for_in_statement' && node.childForFieldName('kind')?.text === 'var') {
      const left = node.childForFieldName('left');
      if (left !== null) {
        for (const name of patternNames(left)) addValue(targetScope, name);
      }
    }
    const nextIntervening = INTERVENING_SCOPE_TYPES.has(node.type)
      ? [...intervening, node]
      : intervening;
    collectHoistedVars(node.namedChildren, targetScope, nextIntervening);
  }
}

function addVarDeclaration(
  decl: SyntaxNode,
  targetScope: LexicalScope,
  intervening: readonly SyntaxNode[],
): void {
  for (const child of decl.namedChildren) {
    if (child.type !== 'variable_declarator') continue;
    const nameNode = child.childForFieldName('name');
    if (nameNode === null) continue;
    if (nameNode.type === 'identifier' && nameNode.text !== '') {
      addValue(targetScope, nameNode.text, declaredTypeOfDeclarator(child, decl), intervening);
    } else {
      for (const name of patternNames(nameNode)) addValue(targetScope, name);
    }
  }
}

function makeScope(node: SyntaxNode, isModule: boolean): LexicalScope {
  return { node, isModule, values: new Map(), types: new Set() };
}

/** Collects every direct binding of a single intervening block/loop/catch/class node (for hoisted `var` Bullet 3). */
function nodeBindsName(scopeNode: SyntaxNode, targetName: string): boolean {
  const temp = makeScope(scopeNode, false);
  switch (scopeNode.type) {
    case 'statement_block':
      collectDirectStatements(temp, scopeNode.namedChildren);
      break;
    case 'switch_body':
      for (const clause of scopeNode.namedChildren) {
        if (clause.type === 'switch_case' || clause.type === 'switch_default') {
          collectDirectStatements(temp, clause.namedChildren);
        }
      }
      break;
    case 'for_statement': {
      const init = scopeNode.childForFieldName('initializer');
      if (init?.type === 'lexical_declaration') addDeclarationToScope(temp, init);
      break;
    }
    case 'for_in_statement': {
      const kind = scopeNode.childForFieldName('kind')?.text;
      if (kind === 'const' || kind === 'let') {
        const left = scopeNode.childForFieldName('left');
        if (left !== null) {
          for (const name of patternNames(left)) addValue(temp, name);
        }
      }
      break;
    }
    case 'catch_clause': {
      const param = scopeNode.childForFieldName('parameter');
      if (param !== null) {
        for (const name of patternNames(param)) addValue(temp, name);
      }
      const body = scopeNode.childForFieldName('body');
      if (body !== null) collectDirectStatements(temp, body.namedChildren);
      break;
    }
    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'class': {
      addTypeParameters(temp, scopeNode);
      if (scopeNode.type === 'class') {
        const name = scopeNode.childForFieldName('name');
        if (name !== null && name.text !== '') {
          addValue(temp, name.text);
          temp.types.add(name.text);
        }
      }
      break;
    }
    default:
      break;
  }
  return temp.values.has(targetName) || temp.types.has(targetName);
}

// ── Narrowing guard scan (Bullet 4) ──

function unwrapNonNull(node: SyntaxNode | null): SyntaxNode | null {
  let current = node;
  while (current !== null && current.type === 'non_null_expression') {
    current = firstNonComment(current) ?? null;
  }
  return current;
}

function unwrapParensAndNonNull(node: SyntaxNode | null): SyntaxNode | null {
  let current = node;
  while (
    current !== null &&
    (current.type === 'parenthesized_expression' || current.type === 'non_null_expression')
  ) {
    current = firstNonComment(current) ?? null;
  }
  return current;
}

/**
 * Unwraps a family-1 misbound generic call's `function` field (`!isReady<T>(s)`, `a && s.isSub<T>()`).
 * Returns `{ callee, testByOp }`, where `testByOp` is true when a `!`, `&&` or `||` operator wrapped it.
 */
function unwrapMisboundCall(
  call: SyntaxNode,
  fnNode: SyntaxNode,
): { readonly callee: SyntaxNode; readonly testByOp: boolean } {
  if (call.childForFieldName('type_arguments') === null) {
    return { callee: fnNode, testByOp: false };
  }
  let current = fnNode;
  let testByOp = false;
  for (;;) {
    if (current.type === 'non_null_expression') {
      const inner = firstNonComment(current);
      if (inner === undefined) break;
      current = inner;
      continue;
    }
    if (current.type === 'unary_expression') {
      const op = current.childForFieldName('operator')?.text;
      const arg = current.childForFieldName('argument');
      if (arg === null) break;
      if (op === '!') testByOp = true;
      current = arg;
      continue;
    }
    if (current.type === 'binary_expression') {
      const op = current.childForFieldName('operator')?.text;
      const right = current.childForFieldName('right');
      if (right === null) break;
      if (op === '&&' || op === '||') testByOp = true;
      current = right;
      continue;
    }
    break;
  }
  return { callee: current, testByOp };
}

/** Every identifier name narrowed anywhere inside `scopeNode` (nested functions included; Bullet 4). */
function computeNarrowedNames(scopeNode: SyntaxNode): ReadonlySet<string> {
  const narrowed = new Set<string>();

  const recordIdent = (node: SyntaxNode | null): void => {
    const inner = unwrapParensAndNonNull(node);
    if (inner?.type === 'identifier' && inner.text !== '') narrowed.add(inner.text);
  };

  const visit = (node: SyntaxNode, inTest: boolean, inExprStmt: boolean): void => {
    if (node.type === 'ERROR') return;
    switch (node.type) {
      case 'parenthesized_expression': {
        for (const child of node.namedChildren) visit(child, inTest, inExprStmt);
        return;
      }
      case 'expression_statement': {
        // When `for`'s condition is wrapped in an expression_statement, preserve `inTest`.
        for (const child of node.namedChildren) visit(child, inTest, !inTest);
        return;
      }
      case 'if_statement':
      case 'while_statement':
      case 'do_statement':
      case 'for_statement':
      case 'ternary_expression': {
        const condition = node.childForFieldName('condition');
        for (const child of node.namedChildren) {
          const isCond = condition !== null && sameSpan(child, condition);
          visit(child, isCond, false);
        }
        return;
      }
      case 'unary_expression': {
        const isNot = node.childForFieldName('operator')?.text === '!';
        const arg = node.childForFieldName('argument');
        for (const child of node.namedChildren) {
          const isArg = isNot && arg !== null && sameSpan(child, arg);
          visit(child, isArg, false);
        }
        return;
      }
      case 'binary_expression': {
        const op = node.childForFieldName('operator')?.text;
        if (op === 'instanceof') {
          recordIdent(node.childForFieldName('left'));
          for (const child of node.namedChildren) visit(child, false, false);
          return;
        }
        if (op === '&&' || op === '||') {
          const left = node.childForFieldName('left');
          const right = node.childForFieldName('right');
          for (const child of node.namedChildren) {
            const isOperand =
              (left !== null && sameSpan(child, left)) ||
              (right !== null && sameSpan(child, right));
            visit(child, isOperand, false);
          }
          return;
        }
        for (const child of node.namedChildren) visit(child, false, false);
        return;
      }
      case 'call_expression': {
        const fn = node.childForFieldName('function');
        const unwrapped = fn === null ? undefined : unwrapMisboundCall(node, fn);
        const isTestCall = inTest || unwrapped?.testByOp === true;
        if (isTestCall || inExprStmt) {
          const args = node.childForFieldName('arguments');
          if (args !== null && args.type === 'arguments') {
            for (const arg of args.namedChildren) {
              if (arg.type !== 'comment') recordIdent(arg);
            }
          }
        }
        if (isTestCall && unwrapped !== undefined) {
          const callee = unwrapParensAndNonNull(unwrapped.callee);
          if (callee?.type === 'member_expression') {
            recordIdent(callee.childForFieldName('object'));
          }
        }
        for (const child of node.namedChildren) visit(child, false, false);
        return;
      }
      default:
        for (const child of node.namedChildren) visit(child, false, false);
        return;
    }
  };

  visit(scopeNode, false, false);
  return narrowed;
}

function isNarrowedIn(scope: LexicalScope, name: string): boolean {
  scope.narrowed ??= computeNarrowedNames(scope.node);
  return scope.narrowed.has(name);
}

/**
 * REAL (BMO-229 R1a): attaches `RefSite.receiverType` (C-EXTRACT) to qualifying `call` sites of a
 * TypeScript or TSX file. Returns `refSites` itself when no site changes.
 */
export function receiverTypesOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
): readonly RefSite[] {
  const candidatesByPos = new Map<string, number[]>();
  for (let i = 0; i < refSites.length; i += 1) {
    const site = refSites[i];
    if (
      site === undefined ||
      site.kind !== 'call' ||
      site.computedReceiver === true ||
      site.nameParts.length !== 2
    ) {
      continue;
    }
    const key = posKey(site.position.row, site.position.column);
    const list = candidatesByPos.get(key);
    if (list === undefined) candidatesByPos.set(key, [i]);
    else list.push(i);
  }
  if (candidatesByPos.size === 0) return refSites;

  const resolvedTypes = new Map<number, string>();
  const scopes: LexicalScope[] = [];

  const resolveReceiverType = (receiverName: string): string | undefined => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      const scope = scopes[i];
      if (scope === undefined) continue;
      const binding = scope.values.get(receiverName);
      if (binding === undefined) continue;
      // Innermost value binding of X found (Bullet 1).
      if (binding.count !== 1 || binding.declaredType === undefined) return undefined;
      const typeName = binding.declaredType;
      // Bullet 3: no scope from X's binding scope out to module (exclusive) binds T.
      for (let j = i; j >= 0; j -= 1) {
        const outer = scopes[j];
        if (outer === undefined || outer.isModule) break;
        if (outer.values.has(typeName) || outer.types.has(typeName)) return undefined;
      }
      if (
        binding.extraShadowNodes !== undefined &&
        binding.extraShadowNodes.some((n) => nodeBindsName(n, typeName))
      ) {
        return undefined;
      }
      // Bullet 4: X is not narrowed in its binding scope.
      if (isNarrowedIn(scope, receiverName)) return undefined;
      return typeName;
    }
    return undefined;
  };

  const visitChildren = (nodes: readonly SyntaxNode[]): void => {
    for (const child of nodes) visit(child);
  };

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR') return;

    if (node.type === 'member_expression') {
      const prop = node.childForFieldName('property');
      if (prop !== null) {
        const indices = candidatesByPos.get(
          posKey(prop.startPosition.row, prop.startPosition.column),
        );
        if (indices !== undefined) {
          const obj = unwrapNonNull(node.childForFieldName('object'));
          if (obj?.type === 'identifier' && obj.text !== '') {
            for (const index of indices) {
              const site = refSites[index];
              if (
                site !== undefined &&
                site.nameParts[0] === obj.text &&
                site.nameParts[1] === prop.text
              ) {
                const typeName = resolveReceiverType(obj.text);
                if (typeName !== undefined) resolvedTypes.set(index, typeName);
              }
            }
          }
        }
      }
      visitChildren(node.namedChildren);
      return;
    }

    switch (node.type) {
      case 'program': {
        const modScope = makeScope(node, true);
        collectDirectStatements(modScope, node.namedChildren);
        collectHoistedVars(node.namedChildren, modScope, []);
        scopes.push(modScope);
        visitChildren(node.namedChildren);
        scopes.pop();
        return;
      }
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_expression':
      case 'generator_function':
      case 'arrow_function':
      case 'method_definition': {
        if (node.type === 'method_definition') {
          const methodName = node.childForFieldName('name');
          if (methodName?.type === 'computed_property_name') visit(methodName);
        }
        const fnScope = makeScope(node, false);
        if (node.type === 'function_expression' || node.type === 'generator_function') {
          const nameNode = node.childForFieldName('name');
          if (nameNode !== null && nameNode.text !== '') addValue(fnScope, nameNode.text);
        }
        addTypeParameters(fnScope, node);
        addFunctionParameters(fnScope, node);
        const body = node.childForFieldName('body');
        if (body !== null) {
          if (body.type === 'statement_block') {
            collectDirectStatements(fnScope, body.namedChildren);
            collectHoistedVars(body.namedChildren, fnScope, []);
          } else {
            collectHoistedVars([body], fnScope, []);
          }
        }
        scopes.push(fnScope);
        const paramsNode = node.childForFieldName('parameters');
        if (paramsNode !== null) {
          for (const param of paramsNode.namedChildren) {
            const defVal = param.childForFieldName('value');
            if (defVal !== null) visit(defVal);
          }
        }
        if (body !== null) {
          if (body.type === 'statement_block') visitChildren(body.namedChildren);
          else visit(body);
        }
        scopes.pop();
        return;
      }
      case 'class_static_block': {
        const staticScope = makeScope(node, false);
        const block = node.namedChildren.find((c) => c.type === 'statement_block');
        if (block !== undefined) {
          collectDirectStatements(staticScope, block.namedChildren);
          collectHoistedVars(block.namedChildren, staticScope, []);
        }
        scopes.push(staticScope);
        if (block !== undefined) visitChildren(block.namedChildren);
        scopes.pop();
        return;
      }
      case 'statement_block': {
        const blockScope = makeScope(node, false);
        collectDirectStatements(blockScope, node.namedChildren);
        scopes.push(blockScope);
        visitChildren(node.namedChildren);
        scopes.pop();
        return;
      }
      case 'switch_body': {
        const switchScope = makeScope(node, false);
        for (const clause of node.namedChildren) {
          if (clause.type === 'switch_case' || clause.type === 'switch_default') {
            collectDirectStatements(switchScope, clause.namedChildren);
          }
        }
        scopes.push(switchScope);
        visitChildren(node.namedChildren);
        scopes.pop();
        return;
      }
      case 'for_statement': {
        const loopScope = makeScope(node, false);
        const init = node.childForFieldName('initializer');
        if (init?.type === 'lexical_declaration') addDeclarationToScope(loopScope, init);
        scopes.push(loopScope);
        visitChildren(node.namedChildren);
        scopes.pop();
        return;
      }
      case 'for_in_statement': {
        const loopScope = makeScope(node, false);
        const kind = node.childForFieldName('kind')?.text;
        if (kind === 'const' || kind === 'let') {
          const left = node.childForFieldName('left');
          if (left !== null) {
            for (const name of patternNames(left)) addValue(loopScope, name);
          }
        }
        scopes.push(loopScope);
        visitChildren(node.namedChildren);
        scopes.pop();
        return;
      }
      case 'catch_clause': {
        const catchScope = makeScope(node, false);
        const param = node.childForFieldName('parameter');
        if (param !== null) {
          for (const name of patternNames(param)) addValue(catchScope, name);
        }
        const body = node.childForFieldName('body');
        if (body !== null && body.type === 'statement_block') {
          collectDirectStatements(catchScope, body.namedChildren);
        }
        scopes.push(catchScope);
        if (body !== null) {
          if (body.type === 'statement_block') visitChildren(body.namedChildren);
          else visit(body);
        }
        scopes.pop();
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const classScope = makeScope(node, false);
        addTypeParameters(classScope, node);
        if (node.type === 'class') {
          const nameNode = node.childForFieldName('name');
          if (nameNode !== null && nameNode.text !== '') {
            addValue(classScope, nameNode.text);
            classScope.types.add(nameNode.text);
          }
        }
        const pushScope = classScope.types.size > 0 || classScope.values.size > 0;
        if (pushScope) scopes.push(classScope);
        visitChildren(node.namedChildren);
        if (pushScope) scopes.pop();
        return;
      }
      case 'ambient_declaration':
      case 'internal_module':
      case 'module':
      case 'interface_declaration':
      case 'type_alias_declaration':
        return;
      default:
        visitChildren(node.namedChildren);
        return;
    }
  };

  visit(root);
  if (resolvedTypes.size === 0) return refSites;
  return refSites.map((site, index) => {
    const receiverType = resolvedTypes.get(index);
    return receiverType === undefined ? site : { ...site, receiverType };
  });
}
