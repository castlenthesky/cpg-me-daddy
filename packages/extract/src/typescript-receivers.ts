// TypeScript typed identifier receivers and declared type members (BMO-229 R1a and R1-lib,
// controller decisions 378, 379 and 406). Pure syntax passes wired in extractor.ts for `typescript`
// and `tsx` grammars only: no I/O, no cross-file knowledge. R1-lib also sets `receiverBuiltin` and
// `receiverMemberTested` (C-EXTRACT). JavaScript and Python never call this pass.
//
// No scope rules for a computed method name, a parameter default, or a class expression's name: the
// extractor records no call site there (a class expression body is not walked for calls). A unit that
// adds call sites in any of those places must add their scope rules here. Import bindings are not
// recorded (module level only, and namespace bodies are never visited; module-scope types are never
// read). A class body is not a scope a `var` can be hoisted out of: field initializers, static blocks
// and methods all stop hoisting.

import type { SourceRange } from '@cpg/model';
import type {
  BuiltinReceiver,
  DeclaredReturn,
  EdgeElement,
  NodeElement,
  RefSite,
  SyntaxNode,
  TypeMember,
} from './contract';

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

function hasDirectDamage(node: SyntaxNode, skip: SyntaxNode): boolean {
  return node.namedChildren.some(
    (child) =>
      !sameSpan(child, skip) && (child.type === 'ERROR' || child.startIndex === child.endIndex),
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
    // `path` is filled by this walk, so both indexes exist.
    const pathNode = path[i]!;
    const parent = i === 0 ? scope : path[i - 1]!;
    const siblings = parent.namedChildren;
    const index = siblings.findIndex((sibling) => sameSpan(sibling, pathNode));
    // `pathNode` was taken from `siblings`, so `index` is never -1.
    const next = siblings[index + 1];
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
    cursor = Math.max(cursor, end);
  }
  return result + node.text.slice(cursor, limit);
}

const KEYWORD_STATIC = /\bstatic\b/;
const KEYWORD_GET = /\bget\b/;
const KEYWORD_SET = /\bset\b/;
const KEYWORD_READONLY = /\breadonly\b/;

const IDENT_TYPES: ReadonlySet<string> = new Set([
  'identifier',
  'type_identifier',
  'property_identifier',
  'private_property_identifier',
]);

/** Plain identifier text, or undefined when `node` is missing or not an identifier token. */
function identText(node: SyntaxNode | null | undefined): string | undefined {
  if (node == null || !IDENT_TYPES.has(node.type)) return undefined;
  return node.text;
}

/** Runs `fn` when `node` is present. One null check for every optional field. */
function whenNode<T>(
  node: SyntaxNode | null | undefined,
  fn: (node: SyntaxNode) => T,
): T | undefined {
  if (node == null) return undefined;
  return fn(node);
}

// ── Part 1: ExtractedFile.typeMembers ──

/** `name` is required on every member node this reads. */
function memberNameNode(node: SyntaxNode, allowPrivate: boolean): SyntaxNode | undefined {
  const nameNode = node.childForFieldName('name')!;
  if (nameNode.type === 'property_identifier') return nameNode;
  if (allowPrivate && nameNode.type === 'private_property_identifier') return nameNode;
  return undefined;
}

function withFqn(member: Omit<TypeMember, 'fqn'>, fqn: string | undefined): TypeMember {
  return fqn === undefined ? member : { ...member, fqn };
}

function collectConstructorParamProperties(
  ctor: SyntaxNode,
  typeFqn: string,
  out: TypeMember[],
): void {
  // `parameters` is required on a method definition.
  const paramsNode = ctor.childForFieldName('parameters')!;
  for (const param of paramsNode.namedChildren) {
    const pattern = param.childForFieldName('pattern');
    const name = identText(pattern);
    if (pattern === null || name === undefined) continue;
    const hasAccessibility = param.namedChildren.some(
      (child) => child.type === 'accessibility_modifier',
    );
    const hasReadonly = KEYWORD_READONLY.test(unnamedPrefix(param, pattern));
    if (!hasAccessibility && !hasReadonly) continue;
    out.push({ typeFqn, name, kind: 'property', static: false });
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
            out.push(
              withFqn(
                {
                  typeFqn,
                  name: nameNode.text,
                  kind: isAccessor ? 'accessor' : 'method',
                  static: isStatic,
                },
                memberFqnByRange.get(syntaxRangeKey(child)),
              ),
            );
          }
        }
        const methodBody = child.childForFieldName('body');
        if (methodBody !== null) visit(methodBody);
      } else if (child.type === 'public_field_definition' && !isInterface) {
        const nameNode = memberNameNode(child, true);
        if (nameNode !== undefined) {
          out.push(
            withFqn(
              {
                typeFqn,
                name: nameNode.text,
                kind: 'property',
                static: KEYWORD_STATIC.test(unnamedPrefix(child, nameNode)),
              },
              memberFqnByRange.get(syntaxRangeKey(child)),
            ),
          );
        }
        const value = child.childForFieldName('value');
        if (value !== null) visit(value);
      } else if (child.type === 'property_signature' && isInterface) {
        const nameNode = memberNameNode(child, false);
        if (nameNode !== undefined) {
          out.push(
            withFqn(
              { typeFqn, name: nameNode.text, kind: 'property', static: false },
              memberFqnByRange.get(syntaxRangeKey(child)),
            ),
          );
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
    // `body` is required on a class or interface declaration.
    const body = decl.childForFieldName('body')!;
    if (typeFqn !== undefined) emitBody(body, typeFqn, isInterface);
    else visit(body);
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

/** What a plain binding declares: a type name, a built-in key, or nothing. Never both names. */
interface ReceiverFact {
  readonly declaredType?: string;
  readonly builtin?: BuiltinReceiver;
  /** `declaredType` was read from `new T(..)`. Q3 (a type-only module T) reads it. */
  readonly fromNew?: true;
}

/** An unannotated declarator's call initializer C (BMO-229 R1c form (A)) and its declaration kind. */
interface CallInit {
  readonly call: SyntaxNode;
  readonly kind: 'const' | 'let' | 'var';
}

interface ValueBinding {
  count: number;
  declaredType?: string;
  builtin?: BuiltinReceiver;
  fromNew?: true;
  extraShadowNodes?: readonly SyntaxNode[];
  init?: CallInit;
}

interface GuardSets {
  readonly narrowed: ReadonlySet<string>;
  readonly memberTested: ReadonlySet<string>;
}

interface LexicalScope {
  readonly node: SyntaxNode;
  readonly isModule: boolean;
  readonly values: Map<string, ValueBinding>;
  readonly types: Set<string>;
  guards?: GuardSets;
  reassigned?: ReadonlySet<string>;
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
]);

const TEST_OPS: ReadonlySet<string> = new Set(['!', '&&', '||']);
const NON_NULL_KINDS: ReadonlySet<string> = new Set(['non_null_expression']);
const PAREN_KINDS: ReadonlySet<string> = new Set([
  'parenthesized_expression',
  'non_null_expression',
]);

function addValue(
  scope: LexicalScope,
  name: string | undefined,
  fact?: ReceiverFact,
  extraShadowNodes?: readonly SyntaxNode[],
  init?: CallInit,
): void {
  if (name === undefined) return;
  const existing = scope.values.get(name);
  if (existing === undefined) {
    scope.values.set(name, {
      count: 1,
      ...(fact?.declaredType !== undefined ? { declaredType: fact.declaredType } : {}),
      ...(fact?.builtin !== undefined ? { builtin: fact.builtin } : {}),
      ...(fact?.fromNew === true ? { fromNew: true } : {}),
      ...(extraShadowNodes !== undefined && extraShadowNodes.length > 0
        ? { extraShadowNodes }
        : {}),
      ...(init !== undefined ? { init } : {}),
    });
    return;
  }
  existing.count += 1;
  delete existing.declaredType;
  delete existing.builtin;
  delete existing.fromNew;
  delete existing.extraShadowNodes;
  delete existing.init;
}

function addType(scope: LexicalScope, name: string | undefined): void {
  if (name === undefined) return;
  scope.types.add(name);
}

function identifierWords(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) {
    names.push(match[0]);
  }
  return names;
}

function patternNames(node: SyntaxNode | null | undefined): string[] {
  if (node == null) return [];
  if (node.type === 'identifier') return [node.text];
  if (node.type === 'ERROR' || hasDamage(node)) return identifierWords(node.text);
  const names: string[] = [];
  const walk = (current: SyntaxNode): void => {
    if (current.type === 'identifier' || current.type === 'shorthand_property_identifier_pattern') {
      names.push(current.text);
    }
    for (const child of current.namedChildren) walk(child);
  };
  walk(node);
  return names;
}

function isNullOrUndefinedType(node: SyntaxNode): boolean {
  if (node.type === 'literal_type') {
    // A literal type's child is required.
    const inner = firstNonComment(node)!;
    return inner.type === 'null' || inner.type === 'undefined';
  }
  return node.type === 'predefined_type' && (node.text === 'undefined' || node.text === 'null');
}

/** Union members of a clean type, parentheses stripped and `null` / `undefined` dropped. */
function unionMembers(node: SyntaxNode): SyntaxNode[] {
  let current = node;
  while (current.type === 'parenthesized_type') current = firstNonComment(current)!;
  if (current.type !== 'union_type') return isNullOrUndefinedType(current) ? [] : [current];
  const out: SyntaxNode[] = [];
  for (const child of current.namedChildren) {
    if (child.type === 'comment') continue;
    out.push(...unionMembers(child));
  }
  return out;
}

const PREDEFINED_BUILTIN: ReadonlyMap<string, BuiltinReceiver> = new Map([
  ['string', 'String'],
  ['number', 'Number'],
  ['boolean', 'Boolean'],
  ['symbol', 'Symbol'],
]);

function unwrapTypeParens(node: SyntaxNode): SyntaxNode {
  let current = node;
  while (current.type === 'parenthesized_type') {
    const inner = firstNonComment(current);
    if (inner === undefined) break;
    current = inner;
  }
  return current;
}

function isArrayOrTupleType(node: SyntaxNode): boolean {
  const current = unwrapTypeParens(node);
  return current.type === 'array_type' || current.type === 'tuple_type';
}

/** A predefined type, `bigint`, an array or tuple, `readonly` of one, or a plain type name. */
function typeFact(node: SyntaxNode): ReceiverFact | undefined {
  const current = unwrapTypeParens(node);
  if (current.type === 'predefined_type') {
    const builtin = PREDEFINED_BUILTIN.get(current.text);
    return builtin === undefined ? undefined : { builtin };
  }
  if (current.type === 'type_identifier') {
    // The grammar reads the predefined type `bigint` as a type_identifier. It is BigInt, never a name.
    if (current.text === 'bigint') return { builtin: 'BigInt' };
    return { declaredType: current.text };
  }
  if (current.type === 'generic_type') {
    const name = identText(current.childForFieldName('name'));
    return name === undefined ? undefined : { declaredType: name };
  }
  if (current.type === 'array_type' || current.type === 'tuple_type') return { builtin: 'Array' };
  if (current.type === 'readonly_type') {
    const inner = firstNonComment(current);
    if (inner !== undefined && isArrayOrTupleType(inner)) return { builtin: 'ReadonlyArray' };
  }
  return undefined;
}

function unwrapParens(node: SyntaxNode): SyntaxNode {
  let current = node;
  while (current.type === 'parenthesized_expression') {
    const inner = firstNonComment(current);
    if (inner === undefined) break;
    current = inner;
  }
  return current;
}

/** Literal L (C-EXTRACT): object literals, calls and tagged templates are not L. */
function literalBuiltin(node: SyntaxNode): BuiltinReceiver | undefined {
  const current = unwrapParens(node);
  switch (current.type) {
    case 'regex':
      return 'RegExp';
    case 'string':
    case 'template_string':
      return 'String';
    case 'number':
      return current.text.endsWith('n') ? 'BigInt' : 'Number';
    case 'array':
      return 'Array';
    case 'true':
    case 'false':
      return 'Boolean';
    default:
      return undefined;
  }
}

function literalFact(value: SyntaxNode): ReceiverFact | undefined {
  const builtin = literalBuiltin(value);
  return builtin === undefined ? undefined : { builtin };
}

/** Annotation shape: a plain type name, or a built-in key. Parens and `null`/`undefined` are stripped. */
function declaredTypeFromAnnotation(
  typeAnn: SyntaxNode,
  enclosingScope: SyntaxNode,
): ReceiverFact | undefined {
  if (hasDamage(typeAnn) || endsEarly(typeAnn, enclosingScope)) return undefined;
  const members = unionMembers(firstNonComment(typeAnn)!);
  if (members.length !== 1) return undefined;
  return typeFact(members[0]!);
}

/** Reads T from an unannotated declarator's `new T(..)` / `new T<..>(..)` initializer (parens unwrapped). */
function declaredTypeFromNewInit(value: SyntaxNode): string | undefined {
  let current = value;
  while (current.type === 'parenthesized_expression') current = firstNonComment(current)!;
  if (current.type !== 'new_expression') return undefined;
  return whenNode(current.childForFieldName('arguments'), (args) => {
    if (hasDirectDamage(current, args)) return undefined;
    const typeArgs = current.childForFieldName('type_arguments');
    if (typeArgs !== null && hasDamage(typeArgs)) return undefined;
    return identText(current.childForFieldName('constructor'));
  });
}

function declaredTypeOfDeclarator(
  declarator: SyntaxNode,
  declarationStmt: SyntaxNode,
): ReceiverFact | undefined {
  const typeAnn = declarator.childForFieldName('type');
  if (typeAnn !== null) return declaredTypeFromAnnotation(typeAnn, declarationStmt);
  return whenNode(declarator.childForFieldName('value'), (value) => {
    const typeName = declaredTypeFromNewInit(value);
    if (typeName !== undefined) return { declaredType: typeName, fromNew: true };
    return literalFact(value);
  });
}

function addTypeParameters(scope: LexicalScope, owner: SyntaxNode): void {
  whenNode(owner.childForFieldName('type_parameters'), (typeParams) => {
    for (const child of typeParams.namedChildren) {
      addType(scope, identText(child.childForFieldName('name')));
    }
  });
}

function addFunctionParameters(scope: LexicalScope, fnNode: SyntaxNode): void {
  const paramsNode = fnNode.childForFieldName('parameters');
  if (paramsNode === null) {
    addValue(scope, identText(fnNode.childForFieldName('parameter')));
    return;
  }
  for (const child of paramsNode.namedChildren) {
    const pattern = child.childForFieldName('pattern');
    const plain = identText(pattern);
    if (plain !== undefined) {
      const typeAnn = child.childForFieldName('type');
      addValue(
        scope,
        plain,
        typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, paramsNode),
      );
      continue;
    }
    for (const name of patternNames(pattern)) addValue(scope, name);
  }
}

/** Whether `node` is a call expression that can be a receiver call C: no tagged template, `super(..)` or `import(..)`. */
function isPlainCall(node: SyntaxNode): boolean {
  if (node.type !== 'call_expression') return false;
  const callee = node.childForFieldName('function');
  if (callee === null || callee.type === 'super' || callee.type === 'import') return false;
  return node.childForFieldName('arguments')?.type !== 'template_string';
}

/** The call C of an unannotated declarator's initializer, parentheses and `!` removed (R1c form (A)). */
function callInitOf(declarator: SyntaxNode, decl: SyntaxNode): CallInit | undefined {
  if (declarator.childForFieldName('type') !== null) return undefined;
  const value = declarator.childForFieldName('value');
  if (value === null) return undefined;
  const call = unwrapKinds(value, PAREN_KINDS);
  if (!isPlainCall(call)) return undefined;
  let kind: CallInit['kind'] = 'const';
  if (decl.type === 'variable_declaration') kind = 'var';
  else if (decl.childForFieldName('kind')?.text === 'let') kind = 'let';
  return { call, kind };
}

function bindDeclarators(
  decl: SyntaxNode,
  scope: LexicalScope,
  statement: SyntaxNode,
  extra: readonly SyntaxNode[] | undefined,
): void {
  for (const child of decl.namedChildren) {
    const nameNode = child.childForFieldName('name');
    const plain = identText(nameNode);
    if (plain !== undefined) {
      addValue(
        scope,
        plain,
        declaredTypeOfDeclarator(child, statement),
        extra,
        callInitOf(child, decl),
      );
    } else {
      for (const name of patternNames(nameNode)) addValue(scope, name);
    }
  }
}

function addDeclarationToScope(scope: LexicalScope, decl: SyntaxNode): void {
  switch (decl.type) {
    case 'lexical_declaration':
      bindDeclarators(decl, scope, decl, undefined);
      break;
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_signature':
      addValue(scope, identText(decl.childForFieldName('name')));
      break;
    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'enum_declaration': {
      const name = identText(decl.childForFieldName('name'));
      addValue(scope, name);
      addType(scope, name);
      break;
    }
    case 'interface_declaration':
    case 'type_alias_declaration':
      addType(scope, identText(decl.childForFieldName('name')));
      break;
    case 'internal_module':
    case 'module': {
      const name = identText(decl.childForFieldName('name'));
      addValue(scope, name);
      addType(scope, name);
      break;
    }
    case 'ambient_declaration':
      whenNode(firstNonComment(decl), (inner) => {
        addDeclarationToScope(scope, inner);
      });
      break;
    case 'export_statement':
    case 'labeled_statement':
      whenNode(decl.childForFieldName('declaration') ?? decl.childForFieldName('body'), (inner) => {
        addDeclarationToScope(scope, inner);
      });
      break;
    case 'expression_statement': {
      const expr = firstNonComment(decl)!;
      if (expr.type === 'assignment_expression') {
        const left = expr.childForFieldName('left')!;
        if (/\busing\b/.test(expr.text.slice(0, left.startIndex - expr.startIndex))) {
          for (const name of patternNames(left)) addValue(scope, name);
        }
      }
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
        const inner = firstNonComment(node)!;
        if (inner.type === 'variable_declaration') {
          bindDeclarators(inner, targetScope, inner, intervening);
        }
      }
      continue;
    }
    if (node.type === 'variable_declaration') {
      bindDeclarators(node, targetScope, node, intervening);
      continue;
    }
    if (node.type === 'for_in_statement' && node.childForFieldName('kind')?.text === 'var') {
      for (const name of patternNames(node.childForFieldName('left'))) addValue(targetScope, name);
    }
    const nextIntervening = INTERVENING_SCOPE_TYPES.has(node.type)
      ? [...intervening, node]
      : intervening;
    collectHoistedVars(node.namedChildren, targetScope, nextIntervening);
  }
}

function makeScope(node: SyntaxNode, isModule: boolean): LexicalScope {
  return { node, isModule, values: new Map(), types: new Set() };
}

/** Direct bindings of one block, switch, loop or catch (the scopes a `var` can be hoisted out of). */
function bindScope(scope: LexicalScope, node: SyntaxNode): void {
  if (node.type === 'statement_block') {
    collectDirectStatements(scope, node.namedChildren);
    return;
  }
  if (node.type === 'switch_body') {
    for (const clause of node.namedChildren) {
      collectDirectStatements(scope, clause.namedChildren);
    }
    return;
  }
  if (node.type === 'for_statement') {
    const init = node.childForFieldName('initializer')!;
    if (init.type === 'lexical_declaration') addDeclarationToScope(scope, init);
    return;
  }
  if (node.type === 'for_in_statement') {
    const kind = node.childForFieldName('kind')?.text;
    if (kind === 'const' || kind === 'let') {
      for (const name of patternNames(node.childForFieldName('left'))) addValue(scope, name);
    }
    return;
  }
  if (node.type === 'catch_clause') {
    for (const name of patternNames(node.childForFieldName('parameter'))) addValue(scope, name);
    collectDirectStatements(scope, node.childForFieldName('body')!.namedChildren);
  }
}

/** Whether one intervening scope a `var` was hoisted through binds `targetName` (Bullet 3). */
function nodeBindsName(scopeNode: SyntaxNode, targetName: string): boolean {
  const temp = makeScope(scopeNode, false);
  bindScope(temp, scopeNode);
  return temp.values.has(targetName) || temp.types.has(targetName);
}

// ── Narrowing guard scan (Bullet 4) ──

function unwrapKinds(node: SyntaxNode, kinds: ReadonlySet<string>): SyntaxNode {
  let current = node;
  while (kinds.has(current.type)) current = firstNonComment(current)!;
  return current;
}

/**
 * One step inward through a family-1 misbound generic call (`!isReady<T>(s)`, `a && s.isSub<T>()`).
 * `test` is true when this step is a `!`, `&&` or `||`.
 */
function stepMisbound(
  current: SyntaxNode,
): { readonly next: SyntaxNode; readonly test: boolean } | undefined {
  if (current.type === 'non_null_expression') {
    return { next: firstNonComment(current)!, test: false };
  }
  if (current.type !== 'unary_expression' && current.type !== 'binary_expression') return undefined;
  const field = current.type === 'unary_expression' ? 'argument' : 'right';
  return {
    next: current.childForFieldName(field)!,
    test: TEST_OPS.has(current.childForFieldName('operator')!.text),
  };
}

/** Unwraps a family-1 misbound generic call's `function` field. */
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
    const stepped = stepMisbound(current);
    if (stepped === undefined) break;
    if (stepped.test) testByOp = true;
    current = stepped.next;
  }
  return { callee: current, testByOp };
}

/** The `this.P` / `this.#p` key of a member expression on `this`, else undefined. */
function thisPropertyKey(node: SyntaxNode): string | undefined {
  if (node.type !== 'member_expression') return undefined;
  const object = node.childForFieldName('object')!;
  const prop = node.childForFieldName('property')!;
  if (object.type !== 'this') return undefined;
  if (prop.type !== 'property_identifier' && prop.type !== 'private_property_identifier') {
    return undefined;
  }
  return `this.${prop.text}`;
}

function recordIdent(node: SyntaxNode, into: Set<string>): void {
  const inner = unwrapKinds(node, PAREN_KINDS);
  const name = identText(inner) ?? thisPropertyKey(inner);
  if (name !== undefined) into.add(name);
}

/**
 * Guard forms inside `scopeNode` (nested functions included). `narrowed` is forms (a) and (b), which
 * refuse receiverType and receiverBuiltin. `memberTested` is form (c), which refuses nothing.
 */
function computeNarrowedNames(scopeNode: SyntaxNode): GuardSets {
  const narrowed = new Set<string>();
  const memberTested = new Set<string>();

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
        const condition = node.childForFieldName('condition')!;
        for (const child of node.namedChildren) visit(child, sameSpan(child, condition), false);
        return;
      }
      case 'unary_expression': {
        const isNot = node.childForFieldName('operator')!.text === '!';
        const arg = node.childForFieldName('argument')!;
        for (const child of node.namedChildren) {
          visit(child, isNot && sameSpan(child, arg), false);
        }
        return;
      }
      case 'binary_expression': {
        const op = node.childForFieldName('operator')!.text;
        if (op === 'instanceof') {
          recordIdent(node.childForFieldName('left')!, narrowed);
          for (const child of node.namedChildren) visit(child, false, false);
          return;
        }
        if (op === '&&' || op === '||') {
          const left = node.childForFieldName('left')!;
          const right = node.childForFieldName('right')!;
          for (const child of node.namedChildren) {
            visit(child, sameSpan(child, left) || sameSpan(child, right), false);
          }
          return;
        }
        for (const child of node.namedChildren) visit(child, false, false);
        return;
      }
      case 'call_expression': {
        const unwrapped = unwrapMisboundCall(node, node.childForFieldName('function')!);
        const isTestCall = inTest || unwrapped.testByOp;
        if (isTestCall || inExprStmt) {
          for (const arg of node.childForFieldName('arguments')!.namedChildren) {
            recordIdent(arg, narrowed);
          }
        }
        if (isTestCall) {
          const callee = unwrapKinds(unwrapped.callee, PAREN_KINDS);
          if (callee.type === 'member_expression') {
            recordIdent(callee.childForFieldName('object')!, memberTested);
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
  return { narrowed, memberTested };
}

function guardSets(scope: LexicalScope): GuardSets {
  scope.guards ??= computeNarrowedNames(scope.node);
  return scope.guards;
}

/** Adds the names an assignment target writes: a plain identifier, or the names in a destructuring pattern. */
function addAssignTargets(target: SyntaxNode | null, into: Set<string>): void {
  if (target === null) return;
  const inner = unwrapKinds(target, PAREN_KINDS);
  if (inner.type === 'identifier') into.add(inner.text);
  else if (inner.type === 'array_pattern' || inner.type === 'object_pattern') {
    for (const name of patternNames(inner)) into.add(name);
  }
}

/** Every name `scopeNode` (nested functions included) reassigns (R1c Q5). */
function computeReassignedNames(scopeNode: SyntaxNode): Set<string> {
  const names = new Set<string>();
  const walk = (node: SyntaxNode): void => {
    switch (node.type) {
      case 'assignment_expression':
      case 'augmented_assignment_expression':
        addAssignTargets(node.childForFieldName('left'), names);
        break;
      case 'update_expression':
        addAssignTargets(node.childForFieldName('argument'), names);
        break;
      case 'for_in_statement':
        if (node.childForFieldName('kind') === null) {
          addAssignTargets(node.childForFieldName('left'), names);
        }
        break;
      default:
        break;
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(scopeNode);
  return names;
}

function isReassignedIn(scope: LexicalScope, name: string): boolean {
  scope.reassigned ??= computeReassignedNames(scope.node);
  return scope.reassigned.has(name);
}

function isNarrowedIn(scope: LexicalScope, name: string): boolean {
  return guardSets(scope).narrowed.has(name);
}

function isMemberTestedIn(scope: LexicalScope, name: string): boolean {
  return guardSets(scope).memberTested.has(name);
}

/** One member declaration of a class body under a name (R1b). */
interface ClassDecl {
  readonly kind: 'field' | 'param' | 'other';
  readonly static: boolean;
  readonly fact?: ReceiverFact;
}

/** A class declaration's member facts and, once asked for, its whole-body guard sets (R1b). */
interface ClassInfo {
  readonly body: SyntaxNode;
  readonly decls: Map<string, ClassDecl[]>;
  guards?: GuardSets;
}

/** The member name a class body child declares (identifier, private name or string), if any. */
function classMemberName(nameNode: SyntaxNode | null): string | undefined {
  if (nameNode === null) return undefined;
  if (nameNode.type === 'string') return nameNode.text.slice(1, -1);
  return nameNode.type === 'property_identifier' || nameNode.type === 'private_property_identifier'
    ? nameNode.text
    : undefined;
}

/** Fields, constructor parameter properties and every other named member of a class body. */
function readClassDecls(body: SyntaxNode): Map<string, ClassDecl[]> {
  const decls = new Map<string, ClassDecl[]>();
  const add = (name: string, decl: ClassDecl): void => {
    const list = decls.get(name);
    if (list === undefined) decls.set(name, [decl]);
    else list.push(decl);
  };
  for (const child of body.namedChildren) {
    const nameNode = child.childForFieldName('name');
    const name = classMemberName(nameNode);
    if (name === undefined) continue;
    const isStatic = KEYWORD_STATIC.test(unnamedPrefix(child, nameNode!));
    if (child.type === 'public_field_definition') {
      const fact = declaredTypeOfDeclarator(child, child);
      add(name, { kind: 'field', static: isStatic, ...(fact === undefined ? {} : { fact }) });
    } else if (
      child.type === 'method_definition' ||
      child.type === 'method_signature' ||
      child.type === 'abstract_method_signature'
    ) {
      if (name === 'constructor' && !isStatic) {
        if (child.type === 'method_definition') readConstructorParams(child, add);
      } else {
        add(name, { kind: 'other', static: isStatic });
      }
    }
  }
  return decls;
}

/** Parameter properties of a constructor, as `param` declarations typed by their annotation only. */
function readConstructorParams(
  ctor: SyntaxNode,
  add: (name: string, decl: ClassDecl) => void,
): void {
  const paramsNode = ctor.childForFieldName('parameters')!;
  for (const param of paramsNode.namedChildren) {
    const pattern = param.childForFieldName('pattern');
    const name = identText(pattern);
    if (pattern === null || name === undefined) continue;
    const hasAccessibility = param.namedChildren.some(
      (child) => child.type === 'accessibility_modifier',
    );
    if (!hasAccessibility && !KEYWORD_READONLY.test(unnamedPrefix(param, pattern))) continue;
    const typeAnn = param.childForFieldName('type');
    const fact = typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, paramsNode);
    add(name, { kind: 'param', static: false, ...(fact === undefined ? {} : { fact }) });
  }
}

interface AttachedReceiver {
  readonly receiverType?: string;
  readonly receiverBuiltin?: BuiltinReceiver;
  readonly receiverMemberTested?: true;
  readonly receiverCall?: string;
}

/**
 * REAL (BMO-229 R1a, R1-lib, R1c): attaches `RefSite.receiverType`, `receiverBuiltin`,
 * `receiverMemberTested` and `receiverCall` (C-EXTRACT) to qualifying `call` sites of a TypeScript or TSX file.
 * Returns `refSites` itself when no site changes.
 */
export function receiverTypesOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
): readonly RefSite[] {
  const candidatesByPos = new Map<string, number>();
  const literalByPos = new Map<string, number>();
  const callSiteByPos = new Map<string, number>();
  for (const [i, site] of refSites.entries()) {
    if (site.kind !== 'call') continue;
    const key = posKey(site.position.row, site.position.column);
    callSiteByPos.set(key, i);
    if (site.computedReceiver === true) {
      // (B): a literal receiver is a computedReceiver site. Its position is the property token.
      literalByPos.set(key, i);
      continue;
    }
    const isThisProperty = site.nameParts.length === 3 && site.nameParts[0] === 'this';
    if (site.nameParts.length !== 2 && !isThisProperty) continue;
    // One call site per name-token position. A later site at the same position replaces it.
    candidatesByPos.set(key, i);
  }
  if (candidatesByPos.size === 0 && literalByPos.size === 0) return refSites;

  const resolved = new Map<number, AttachedReceiver>();
  const scopes: LexicalScope[] = [];

  const moduleDeclaresTypeOnly = (typeName: string): boolean => {
    const moduleScope = scopes[0];
    return (
      moduleScope !== undefined &&
      moduleScope.isModule &&
      moduleScope.types.has(typeName) &&
      !moduleScope.values.has(typeName)
    );
  };

  /** The `id` of call expression C's own call site: the site at C's callee's last name token. */
  const callSiteIdOf = (call: SyntaxNode): string | undefined => {
    if (!isPlainCall(call)) return undefined;
    const callee = call.childForFieldName('function')!;
    let token: SyntaxNode | null = null;
    if (callee.type === 'member_expression') token = callee.childForFieldName('property');
    else if (callee.type === 'identifier') token = callee;
    if (token === null) return undefined;
    const index = callSiteByPos.get(posKey(token.startPosition.row, token.startPosition.column));
    if (index === undefined) return undefined;
    const site = refSites[index]!;
    return site.nameParts[site.nameParts.length - 1] === token.text ? site.id : undefined;
  };

  const classInfos = new Map<number, ClassInfo>();
  let region: { readonly info: ClassInfo; readonly isStatic: boolean } | undefined;

  /** R1b: the receiver fields for `this.P.f()` in the current region, if P is one typed own property. */
  const thisProperty = (propName: string): AttachedReceiver | undefined => {
    if (region === undefined) return undefined;
    const list = region.info.decls.get(propName);
    if (list?.length !== 1) return undefined;
    const decl = list[0]!;
    if (decl.kind === 'other' || decl.static !== region.isStatic || decl.fact === undefined) {
      return undefined;
    }
    region.info.guards ??= computeNarrowedNames(region.info.body);
    const key = `this.${propName}`;
    const { narrowed, memberTested } = region.info.guards;
    if (narrowed.has(key)) return undefined;
    const { declaredType, builtin } = decl.fact;
    if (declaredType === undefined) {
      return builtin === undefined ? undefined : { receiverBuiltin: builtin };
    }
    return {
      receiverType: declaredType,
      ...(memberTested.has(key) ? { receiverMemberTested: true as const } : {}),
    };
  };

  /** Registers a class declaration's member facts, dropping facts whose type name is shadowed. */
  const registerClass = (node: SyntaxNode, classScope: LexicalScope): void => {
    const body = node.childForFieldName('body')!;
    const decls = readClassDecls(body);
    const outer = scopes.filter((scope) => !scope.isModule);
    for (const [name, list] of decls) {
      decls.set(
        name,
        list.map((decl) => {
          const typeName = decl.fact?.declaredType;
          if (typeName === undefined) return decl;
          const shadowed =
            classScope.types.has(typeName) ||
            outer.some((scope) => scope.values.has(typeName) || scope.types.has(typeName)) ||
            (decl.fact?.fromNew === true && moduleDeclaresTypeOnly(typeName));
          return shadowed ? { kind: decl.kind, static: decl.static } : decl;
        }),
      );
    }
    classInfos.set(body.startIndex, { body, decls });
  };

  /** R1c form (A): X holds the result of call C, never narrowed and, for `let` and `var`, never reassigned. */
  const callReceiver = (
    scope: LexicalScope,
    name: string,
    init: CallInit,
  ): AttachedReceiver | undefined => {
    if (isNarrowedIn(scope, name)) return undefined;
    if (init.kind !== 'const' && isReassignedIn(scope, name)) return undefined;
    const receiverCall = callSiteIdOf(init.call);
    if (receiverCall === undefined) return undefined;
    return {
      receiverCall,
      ...(isMemberTestedIn(scope, name) ? { receiverMemberTested: true as const } : {}),
    };
  };

  /** R1c Q1: T of `new T(..)` when no scope from here out to the module (exclusive) binds T. */
  const newReceiverType = (value: SyntaxNode): string | undefined => {
    const typeName = declaredTypeFromNewInit(value);
    if (typeName === undefined || moduleDeclaresTypeOnly(typeName)) return undefined;
    for (const scope of scopes.toReversed()) {
      if (scope.isModule) break;
      if (scope.values.has(typeName) || scope.types.has(typeName)) return undefined;
    }
    return typeName;
  };

  /** R1c forms (B) and Q1 for a computedReceiver site of one name part: the receiver is a call or `new T`. */
  const callOrNewReceiver = (object: SyntaxNode): AttachedReceiver | undefined => {
    const target = unwrapKinds(object, PAREN_KINDS);
    if (target.type === 'new_expression') {
      const receiverType = newReceiverType(target);
      return receiverType === undefined ? undefined : { receiverType };
    }
    const receiverCall = callSiteIdOf(target);
    return receiverCall === undefined ? undefined : { receiverCall };
  };

  const resolveReceiver = (receiverName: string): AttachedReceiver | undefined => {
    const fromInner = scopes.toReversed();
    let index = 0;
    for (const scope of fromInner) {
      const binding = scope.values.get(receiverName);
      if (binding !== undefined) {
        if (binding.count !== 1) return undefined;
        const typeName = binding.declaredType;
        if (typeName === undefined) {
          // A built-in key looks up no type name: no scope check and no extraShadowNodes check.
          const { builtin, init } = binding;
          if (builtin === undefined && init !== undefined) {
            return callReceiver(scope, receiverName, init);
          }
          if (builtin === undefined || isNarrowedIn(scope, receiverName)) return undefined;
          return { receiverBuiltin: builtin };
        }
        // Q3: `new T` reads the global value when the module declares T only as a type.
        if (binding.fromNew === true && moduleDeclaresTypeOnly(typeName)) return undefined;
        for (const outer of fromInner.slice(index)) {
          if (outer.isModule) break;
          if (outer.values.has(typeName) || outer.types.has(typeName)) return undefined;
        }
        if (
          binding.extraShadowNodes !== undefined &&
          binding.extraShadowNodes.some((shadow) => nodeBindsName(shadow, typeName))
        ) {
          return undefined;
        }
        if (isNarrowedIn(scope, receiverName)) return undefined;
        return {
          receiverType: typeName,
          ...(isMemberTestedIn(scope, receiverName) ? { receiverMemberTested: true as const } : {}),
        };
      }
      index += 1;
    }
    return undefined;
  };

  const visitChildren = (nodes: readonly SyntaxNode[]): void => {
    for (const child of nodes) visit(child);
  };

  const pushVisit = (scope: LexicalScope, nodes: readonly SyntaxNode[]): void => {
    scopes.push(scope);
    visitChildren(nodes);
    scopes.pop();
  };

  /** Visits `node` with `next` as the `this` region, restoring the previous one afterwards. */
  const withRegion = (node: SyntaxNode, next: typeof region): void => {
    const saved = region;
    region = next;
    visitScoped(node);
    region = saved;
  };

  /** Binds and visits one function-like scope, a static block or a class field. */
  const visitScoped = (node: SyntaxNode): void => {
    if (node.type === 'public_field_definition') {
      visitChildren(node.namedChildren);
      return;
    }
    if (node.type === 'class_static_block') {
      const staticScope = makeScope(node, false);
      const block = node.childForFieldName('body')!;
      collectDirectStatements(staticScope, block.namedChildren);
      collectHoistedVars(block.namedChildren, staticScope, []);
      pushVisit(staticScope, block.namedChildren);
      return;
    }
    const fnScope = makeScope(node, false);
    if (node.type === 'function_expression' || node.type === 'generator_function') {
      addValue(fnScope, identText(node.childForFieldName('name')));
    }
    addTypeParameters(fnScope, node);
    addFunctionParameters(fnScope, node);
    const body = node.childForFieldName('body')!;
    if (body.type === 'statement_block') {
      collectDirectStatements(fnScope, body.namedChildren);
      collectHoistedVars(body.namedChildren, fnScope, []);
      pushVisit(fnScope, body.namedChildren);
      return;
    }
    collectHoistedVars([body], fnScope, []);
    scopes.push(fnScope);
    visit(body);
    scopes.pop();
  };

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR') return;

    if (node.type === 'member_expression') {
      const prop = node.childForFieldName('property')!;
      const key = posKey(prop.startPosition.row, prop.startPosition.column);
      const literalIndex = literalByPos.get(key);
      if (literalIndex !== undefined) {
        const site = refSites[literalIndex]!;
        const last = site.nameParts[site.nameParts.length - 1];
        if (last === prop.text) {
          const builtin = literalBuiltin(node.childForFieldName('object')!);
          if (builtin !== undefined) resolved.set(literalIndex, { receiverBuiltin: builtin });
          const owner = unwrapKinds(node.childForFieldName('object')!, NON_NULL_KINDS);
          const privateKey = thisPropertyKey(owner);
          if (
            privateKey !== undefined &&
            site.nameParts.length === 1 &&
            owner.childForFieldName('property')!.type === 'private_property_identifier'
          ) {
            const fields = thisProperty(privateKey.slice('this.'.length));
            if (fields !== undefined) resolved.set(literalIndex, fields);
          }
          if (!resolved.has(literalIndex) && site.nameParts.length === 1) {
            const fields = callOrNewReceiver(node.childForFieldName('object')!);
            if (fields !== undefined) resolved.set(literalIndex, fields);
          }
        }
      }
      const index = candidatesByPos.get(key);
      if (index !== undefined) {
        const owner = unwrapKinds(node.childForFieldName('object')!, NON_NULL_KINDS);
        const objName = identText(owner);
        const site = refSites[index]!;
        const ownerKey = site.nameParts.length === 3 ? thisPropertyKey(owner) : undefined;
        if (ownerKey !== undefined) {
          const propName = owner.childForFieldName('property')!;
          if (
            propName.type === 'property_identifier' &&
            site.nameParts[1] === propName.text &&
            site.nameParts[2] === prop.text
          ) {
            const fields = thisProperty(propName.text);
            if (fields !== undefined) resolved.set(index, fields);
          }
        } else if (
          site.nameParts.length === 2 &&
          objName !== undefined &&
          site.nameParts[0] === objName &&
          site.nameParts[1] === prop.text
        ) {
          const fields = resolveReceiver(objName);
          if (fields !== undefined) resolved.set(index, fields);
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
        pushVisit(modScope, node.namedChildren);
        return;
      }
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_expression':
      case 'generator_function':
      case 'arrow_function':
      case 'method_definition':
      case 'class_static_block':
      case 'public_field_definition': {
        // An arrow keeps the enclosing `this` region; every other function-like has none.
        withRegion(node, node.type === 'arrow_function' ? region : undefined);
        return;
      }
      case 'class_body': {
        // A method of a class declaration opens a `this` region; a method elsewhere has none.
        const info = classInfos.get(node.startIndex);
        for (const child of node.namedChildren) {
          if (info !== undefined && child.type === 'method_definition') {
            const nameNode = child.childForFieldName('name')!;
            const isStatic = KEYWORD_STATIC.test(unnamedPrefix(child, nameNode));
            withRegion(child, { info, isStatic });
          } else {
            visit(child);
          }
        }
        return;
      }
      case 'statement_block':
      case 'switch_body':
      case 'for_statement':
      case 'for_in_statement': {
        const scope = makeScope(node, false);
        bindScope(scope, node);
        pushVisit(scope, node.namedChildren);
        return;
      }
      case 'catch_clause': {
        const catchScope = makeScope(node, false);
        bindScope(catchScope, node);
        pushVisit(catchScope, node.childForFieldName('body')!.namedChildren);
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const classScope = makeScope(node, false);
        addTypeParameters(classScope, node);
        if (node.type !== 'class') registerClass(node, classScope);
        const saved = region;
        region = undefined;
        const push = classScope.types.size > 0;
        if (push) scopes.push(classScope);
        visitChildren(node.namedChildren);
        if (push) scopes.pop();
        region = saved;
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
  if (resolved.size === 0) return refSites;
  return refSites.map((site, index) => {
    const fields = resolved.get(index);
    return fields === undefined ? site : { ...site, ...fields };
  });
}

// ── Part 3: ExtractedFile.returnTypes ──

interface ReturnFact {
  readonly returnType?: string;
  readonly returnBuiltin?: BuiltinReceiver;
}

/** One METHOD node of the extraction that DEFINES a SYMBOL: its id and the SYMBOL's fqn. */
interface DefinedMethod {
  readonly id: string;
  readonly fqn: string;
}

/**
 * True for a get or set accessor (abstract ones included) and a class's constructor (its overload
 * signatures included): the declarations `returnTypes` never lists. An interface's method named
 * `constructor` is a method.
 */
function isAccessorOrConstructor(node: SyntaxNode, inClassBody: boolean): boolean {
  if (
    node.type !== 'method_definition' &&
    node.type !== 'method_signature' &&
    node.type !== 'abstract_method_signature'
  ) {
    return false;
  }
  const nameNode = node.childForFieldName('name')!;
  const prefix = unnamedPrefix(node, nameNode);
  if (KEYWORD_GET.test(prefix) || KEYWORD_SET.test(prefix)) return true;
  return (
    inClassBody &&
    nameNode.type === 'property_identifier' &&
    nameNode.text === 'constructor' &&
    !KEYWORD_STATIC.test(prefix)
  );
}

/** The declared return of function-like `fn`: its annotation's fact, unless a scope binds T (decision 394). */
function returnFactOf(fn: SyntaxNode, scopes: readonly LexicalScope[]): ReturnFact {
  const annotation = fn.childForFieldName('return_type');
  if (annotation === null || annotation.type !== 'type_annotation') return {};
  const fact = declaredTypeFromAnnotation(annotation, fn);
  if (fact === undefined) return {};
  if (fact.builtin !== undefined) return { returnBuiltin: fact.builtin };
  const typeName = fact.declaredType;
  if (typeName === undefined) return {};
  const own = makeScope(fn, false);
  addTypeParameters(own, fn);
  if (own.types.has(typeName)) return {};
  if (scopes.some((scope) => scope.values.has(typeName) || scope.types.has(typeName))) return {};
  return { returnType: typeName };
}

/** The scope a function-like opens (its own name, type parameters, parameters, body declarations). */
function bindFunctionScope(fn: SyntaxNode): { scope: LexicalScope; body: readonly SyntaxNode[] } {
  const scope = makeScope(fn, false);
  if (fn.type === 'function_expression' || fn.type === 'generator_function') {
    addValue(scope, identText(fn.childForFieldName('name')));
  }
  addTypeParameters(scope, fn);
  addFunctionParameters(scope, fn);
  const body = fn.childForFieldName('body')!;
  if (body.type === 'statement_block') {
    collectDirectStatements(scope, body.namedChildren);
    collectHoistedVars(body.namedChildren, scope, []);
    return { scope, body: body.namedChildren };
  }
  collectHoistedVars([body], scope, []);
  return { scope, body: [body] };
}

const RETURN_EXPRESSION_TYPES: ReadonlySet<string> = new Set([
  'arrow_function',
  'function_expression',
  'generator_function',
]);

/**
 * REAL (BMO-229 R1c, controller decision 411): `ExtractedFile.returnTypes` for a TypeScript or TSX
 * tree (C-EXTRACT states the entries and the scope rule for `returnType`). `nodes` and `edges` are
 * the extraction's, read to find the METHOD nodes that DEFINE a SYMBOL and that SYMBOL's fqn.
 * Returns `undefined` when the file lists no entry.
 */
export function returnTypesOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
): readonly DeclaredReturn[] | undefined {
  const definesById = new Map<string, string>();
  for (const edge of edges) {
    if (edge.type === 'DEFINES' && edge.from.by === 'id' && edge.to.by === 'fqn') {
      definesById.set(edge.from.key, edge.to.key);
    }
  }
  const methodByRange = new Map<string, DefinedMethod>();
  for (const node of nodes) {
    const fqn = definesById.get(node.id);
    if (node.label === 'METHOD' && fqn !== undefined) {
      methodByRange.set(rangeKey(node.range), { id: node.id, fqn });
    }
  }
  if (methodByRange.size === 0) return undefined;

  const facts = new Map<string, ReturnFact>();
  // The nodes that wrap a declaration or a declarator's value, whose range the METHOD node may carry.
  const wrappers = new Map<string, readonly SyntaxNode[]>();
  const scopes: LexicalScope[] = [];
  // The start index of each member of a class body: a `constructor` there is the class's constructor.
  const classMembers = new Set<number>();
  const listed = (node: SyntaxNode): boolean =>
    !isAccessorOrConstructor(node, classMembers.has(node.startIndex));

  const record = (fn: SyntaxNode): void => {
    for (const candidate of [fn, ...(wrappers.get(syntaxRangeKey(fn)) ?? [])]) {
      const method = methodByRange.get(syntaxRangeKey(candidate));
      if (method === undefined) continue;
      if (!facts.has(method.id)) facts.set(method.id, returnFactOf(fn, scopes));
      return;
    }
  };

  const visitAll = (children: readonly SyntaxNode[]): void => {
    for (const child of children) visit(child);
  };

  const withScope = (scope: LexicalScope, children: readonly SyntaxNode[]): void => {
    scopes.push(scope);
    visitAll(children);
    scopes.pop();
  };

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'ERROR') return;
    switch (node.type) {
      case 'export_statement': {
        const decl = node.childForFieldName('declaration');
        if (decl !== null) wrappers.set(syntaxRangeKey(decl), [node]);
        visitAll(node.namedChildren);
        return;
      }
      case 'lexical_declaration':
      case 'variable_declaration': {
        const outer = wrappers.get(syntaxRangeKey(node)) ?? [];
        for (const declarator of node.namedChildren) {
          const value = declarator.childForFieldName('value');
          if (value !== null && RETURN_EXPRESSION_TYPES.has(value.type)) {
            wrappers.set(syntaxRangeKey(value), [declarator, node, ...outer]);
          }
        }
        visitAll(node.namedChildren);
        return;
      }
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_expression':
      case 'generator_function':
      case 'arrow_function':
      case 'method_definition': {
        if (listed(node)) record(node);
        const { scope, body } = bindFunctionScope(node);
        withScope(scope, body);
        return;
      }
      case 'function_signature':
      case 'method_signature':
      case 'abstract_method_signature':
        if (listed(node)) record(node);
        return;
      case 'class_static_block': {
        const block = node.childForFieldName('body')!;
        const scope = makeScope(node, false);
        collectDirectStatements(scope, block.namedChildren);
        collectHoistedVars(block.namedChildren, scope, []);
        withScope(scope, block.namedChildren);
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class':
      case 'interface_declaration': {
        const scope = makeScope(node, false);
        addTypeParameters(scope, node);
        withScope(scope, node.namedChildren);
        return;
      }
      case 'statement_block':
      case 'switch_body':
      case 'for_statement':
      case 'for_in_statement': {
        const scope = makeScope(node, false);
        bindScope(scope, node);
        withScope(scope, node.namedChildren);
        return;
      }
      case 'catch_clause': {
        const scope = makeScope(node, false);
        bindScope(scope, node);
        withScope(scope, node.childForFieldName('body')!.namedChildren);
        return;
      }
      case 'class_body':
        for (const member of node.namedChildren) classMembers.add(member.startIndex);
        visitAll(node.namedChildren);
        return;
      case 'type_alias_declaration':
        return;
      default:
        visitAll(node.namedChildren);
        return;
    }
  };

  visit(root);

  const out: DeclaredReturn[] = [];
  for (const node of nodes) {
    const fact = facts.get(node.id);
    const fqn = definesById.get(node.id);
    if (fact !== undefined && fqn !== undefined) out.push({ fqn, ...fact });
  }
  return out.length === 0 ? undefined : out;
}
