// TypeScript typed identifier receivers and declared type members (BMO-229 R1a and R1-lib,
// controller decisions 378, 379 and 406). Pure syntax passes wired in extractor.ts for `typescript`
// and `tsx` grammars only: no I/O, no cross-file knowledge. R1-lib also sets `receiverBuiltin` and
// `receiverMemberTested` (C-EXTRACT). Python never calls this pass. JavaScript calls it on the view that puts the types
// of its JSDoc comments where TypeScript writes them (jsdoc-facts.ts, issue 125).
//
// A parameter default is read in a scope of the function's own name, type parameters and parameters (ECMA-262
// 10.2.11; loop 13 decision 622). Import bindings are not
// recorded (module level only, and namespace bodies are never visited; module-scope types are never
// read). A class body is not a scope a `var` can be hoisted out of: field initializers, static blocks
// and methods all stop hoisting.

import type { SourceRange } from '@cpg/model';
import {
  computedNamesIn,
  extendsClauseOf,
  homeOf,
  isClassField,
  isNotCallable,
  isParameterProperty,
  memberNameOf,
  staticName,
  thisPartsOf,
  type ThisWrites,
  thisWritesOf,
  unnamedPrefix,
} from './class-this';
import type {
  BuiltinReceiver,
  DeclaredReturn,
  EdgeElement,
  JsdocReceiver,
  NodeElement,
  RefSite,
  SyntaxNode,
  ThisAliases,
  TypeArgument,
  TypeBases,
  TypeMember,
} from './contract';
import {
  moduleScope as scopeOfModule,
  type Scope,
  ScopePath,
  spanKey,
  writesIn,
} from './local-functions';
import { endsEarly } from './child-around';
import { bare, dottedKey, HELD, INSTANCE_OF, narrowingOf, type Tests } from './this-narrowing';
import { isKeptMember } from './opened-scopes';
import { isCast } from './typescript-views';
import { JSDOC_CAST } from './jsdoc-view';
import { partsOfName } from './view-names';

// ── Shared AST helpers ──

/**
 * REAL: `LanguageAdapter.declaresThisParam` (BMO-229 R1i, decision 420), read by Pass B and by the
 * receiver pass's `this` regions. TypeScript allows `this` only as the first parameter, so only the
 * first is read.
 */
export function declaresThisParam(node: SyntaxNode): boolean {
  const params = node.childForFieldName('parameters');
  const first = params?.namedChildren.find((child) => child.type !== 'comment');
  return first?.childForFieldName('pattern')?.type === 'this';
}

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

const KEYWORD_STATIC = /\bstatic\b/;
const KEYWORD_READONLY = /\breadonly\b/;
const KEYWORD_GET = /\bget\b/;
const KEYWORD_SET = /\bset\b/;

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

/** The name of a class or a type: plain, or `A.B.Q` of what a namespace or an `import * as A` holds. */
const typeNameText = (node: SyntaxNode | null): string | undefined =>
  identText(node) ??
  (partsOfName(node)
    .map(({ text }) => text)
    .join('.') ||
    undefined);

/** Whether `scope` gives the type name `name`, or the A of an `A.Q`, which is a value, another meaning. */
function rebinds({ values, types }: Pick<LexicalScope, 'values' | 'types'>, name: string): boolean {
  const [head = '', member] = name.split('.');
  return values.has(head) || (member === undefined && types.has(head));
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
  const nameNode = memberNameOf(node)!;
  if (nameNode.type === 'property_identifier') return nameNode;
  if (allowPrivate && nameNode.type === 'private_property_identifier') return nameNode;
  return undefined;
}

function withFqn(member: Omit<TypeMember, 'fqn'>, fqn: string | undefined): TypeMember {
  return fqn === undefined ? member : { ...member, fqn };
}

/** C-EXTRACT TypeMember.thisGuard: whether the type `member` declares says `this is S` (BMO-270). */
function guardField(member: SyntaxNode): Pick<TypeMember, 'thisGuard'> {
  const value = member.childForFieldName('value');
  const isGuard = [
    member.childForFieldName('return_type'),
    member.childForFieldName('type'),
    value?.childForFieldName('return_type'),
  ].some((type) => /\bthis\s+is\b/.test(type?.text ?? ''));
  return isGuard ? { thisGuard: true } : {};
}

/** What the type fields of one declaring type read (R1d): its type parameters and the module scope. */
interface MemberTypeEnv {
  readonly typeParams: ReadonlySet<string>;
  readonly bound: (name: string) => boolean;
  readonly typeOnly: (name: string) => boolean;
}

type TypeFields = Pick<
  TypeMember,
  'type' | 'typeBuiltin' | 'elementType' | 'elementBuiltin' | 'nullable'
>;

/**
 * The new type fields of a property entry (R1d, C-EXTRACT TypeMember): from its annotation under the
 * annotation rule, else, for a field, its `new T(..)` initializer or literal. `{}` when none holds.
 */
function memberTypeFields(
  env: MemberTypeEnv,
  member: SyntaxNode,
  nameNode: SyntaxNode,
  typeAnn: SyntaxNode | null,
  value: SyntaxNode | null,
): TypeFields {
  if (typeAnn === null) {
    if (value === null) return {};
    const typeName = declaredTypeFromNewInit(value);
    if (typeName !== undefined) {
      return env.typeOnly(typeName) || env.typeParams.has(typeName) ? {} : { type: typeName };
    }
    const builtin = initializerBuiltin(value);
    return builtin === undefined ? {} : { typeBuiltin: builtin };
  }
  const fact = declaredTypeFromAnnotation(typeAnn, member);
  const { ann, declaredType, builtin } = fact ?? {};
  if (ann === undefined || (declaredType === undefined && builtin === undefined)) return {};
  if (declaredType !== undefined && env.typeParams.has(declaredType)) return {};
  const elementNode = elementNodeOf(ann.node, env.bound);
  const element = elementNode === undefined ? undefined : annotatedOf(elementNode);
  const elementFact =
    element === undefined || element.nullable ? undefined : typeFact(element.node);
  const elementType = elementFact?.declaredType;
  return {
    ...(declaredType !== undefined ? { type: declaredType } : {}),
    ...(builtin !== undefined ? { typeBuiltin: builtin } : {}),
    ...(elementType !== undefined && !env.typeParams.has(elementType) ? { elementType } : {}),
    ...(elementFact?.builtin !== undefined ? { elementBuiltin: elementFact.builtin } : {}),
    ...(ann.nullable || isOptionalMember(member, nameNode, typeAnn)
      ? { nullable: true as const }
      : {}),
  };
}

/** REAL (issue 125): the type fields of the properties of an object type, its names being those of the file `root`. */
export function propertyTypesOf(
  root: SyntaxNode,
): (object: SyntaxNode) => readonly (readonly [SyntaxNode, TypeFields])[] {
  const { scope, imported } = moduleBindings(root);
  const bound = (name: string): boolean =>
    imported.has(name) || scope.values.has(name) || scope.types.has(name);
  // `typeOnly` is asked of what a field starts with, which no property of a type has.
  const env: MemberTypeEnv = { typeParams: new Set(), bound, typeOnly: bound };
  return (object) =>
    object.namedChildren.flatMap((property) => {
      const name = property.childForFieldName('name');
      const type = property.childForFieldName('type');
      if (property.type !== 'property_signature' || name === null || type === null) return [];
      return [[property, memberTypeFields(env, property, name, type, null)] as const];
    });
}

function collectConstructorParamProperties(
  ctor: SyntaxNode,
  typeFqn: string,
  out: TypeMember[],
  env: MemberTypeEnv | undefined,
  fqnOf: (param: SyntaxNode) => string | undefined,
): void {
  // `parameters` is required on a method definition.
  const paramsNode = ctor.childForFieldName('parameters')!;
  for (const param of paramsNode.namedChildren) {
    const pattern = param.childForFieldName('pattern');
    const name = identText(pattern);
    if (pattern === null || name === undefined || !isParameterProperty(param)) continue;
    const fields =
      env === undefined
        ? {}
        : memberTypeFields(env, param, pattern, param.childForFieldName('type'), null);
    out.push(withFqn({ typeFqn, name, kind: 'property', static: false, ...fields }, fqnOf(param)));
  }
}

/**
 * REAL (BMO-229 R1a; JavaScript, with no type field, and overwritten names: BMO-174, decisions 497
 * and 498): `ExtractedFile.typeMembers` for a TypeScript, TSX or JavaScript tree (C-EXTRACT).
 * Lists every own member declaration of each class and interface `TYPE_DECL` in source order,
 * reading `typeFqn` and each member's `fqn` from `nodes` and `edges` (matched by range). Returns
 * `undefined` when the file lists no entry.
 */
export function typeMembersOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
  javascript = false,
  functionAt: ReadonlyMap<number, string> = new Map(),
  aliases: ThisAliases = new Map(),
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

  // R1d: the type fields are read for a class or interface at the file's top level only.
  const { scope: moduleScope, imported } = moduleBindings(root);
  const topLevel = new Set<number>();
  const markTop = (node: SyntaxNode): void => {
    topLevel.add(node.startIndex);
    if (node.type === 'export_statement') {
      const inner = node.childForFieldName('declaration');
      if (inner !== null) markTop(inner);
    } else if (node.type === 'ambient_declaration') {
      const inner = firstNonComment(node);
      if (inner !== undefined) markTop(inner);
    }
  };
  for (const stmt of root.namedChildren) markTop(stmt);
  const isBound = (name: string): boolean =>
    imported.has(name) || moduleScope.values.has(name) || moduleScope.types.has(name);
  const envOf = (owner: SyntaxNode, decl: SyntaxNode): MemberTypeEnv | undefined => {
    if (javascript || !topLevel.has(owner.startIndex)) return undefined;
    const typeParams = new Set<string>();
    for (const child of decl.childForFieldName('type_parameters')?.namedChildren ?? []) {
      const name = identText(child.childForFieldName('name'));
      if (name !== undefined) typeParams.add(name);
    }
    return {
      typeParams,
      bound: (name) => typeParams.has(name) || isBound(name),
      typeOnly: (name) => moduleScope.types.has(name) && !moduleScope.values.has(name),
    };
  };

  /** A member whose name is a string, `['N']` included: it has no node, so its entry has no fqn. */
  const emitStringNamed = (
    member: SyntaxNode,
    typeFqn: string,
    kind: 'method' | 'property',
  ): void => {
    const nameNode = memberNameOf(member)!;
    const name = staticName(member);
    const prefix = unnamedPrefix(member, nameNode);
    const isStatic = KEYWORD_STATIC.test(prefix);
    if (name === undefined || nameNode.text === name) return;
    if (name === 'constructor' && !isStatic) return;
    const isAccessor = KEYWORD_GET.test(prefix) || KEYWORD_SET.test(prefix);
    out.push({
      typeFqn,
      name,
      kind: isAccessor ? 'accessor' : kind,
      static: isStatic,
      ...guardField(member),
    });
  };

  const emitBody = (
    body: SyntaxNode,
    typeFqn: string,
    isInterface: boolean,
    env: MemberTypeEnv | undefined,
  ): void => {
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
              collectConstructorParamProperties(child, typeFqn, out, env, (param) =>
                memberFqnByRange.get(syntaxRangeKey(param)),
              );
            }
          } else {
            out.push(
              withFqn(
                {
                  typeFqn,
                  name: nameNode.text,
                  kind: isAccessor ? 'accessor' : 'method',
                  static: isStatic,
                  ...guardField(child),
                },
                memberFqnByRange.get(syntaxRangeKey(child)),
              ),
            );
          }
        } else {
          emitStringNamed(child, typeFqn, 'method');
        }
        const methodBody = child.childForFieldName('body');
        if (methodBody !== null) visit(methodBody);
      } else if (isClassField(child) && !isInterface) {
        const nameNode = memberNameNode(child, true);
        if (nameNode !== undefined) {
          const fields =
            env === undefined
              ? {}
              : memberTypeFields(
                  env,
                  child,
                  nameNode,
                  child.childForFieldName('type'),
                  child.childForFieldName('value'),
                );
          out.push(
            withFqn(
              {
                typeFqn,
                name: nameNode.text,
                kind: 'property',
                static: KEYWORD_STATIC.test(unnamedPrefix(child, nameNode)),
                ...fields,
                ...guardField(child),
              },
              memberFqnByRange.get(syntaxRangeKey(child)),
            ),
          );
        } else {
          emitStringNamed(child, typeFqn, 'property');
        }
        const value = child.childForFieldName('value');
        if (value !== null) visit(value);
      } else if (child.type === 'property_signature' && isInterface) {
        const nameNode = memberNameNode(child, false);
        if (nameNode !== undefined) {
          const fields =
            env === undefined
              ? {}
              : memberTypeFields(env, child, nameNode, child.childForFieldName('type'), null);
          out.push(
            withFqn(
              {
                typeFqn,
                name: nameNode.text,
                kind: 'property',
                static: false,
                ...fields,
                ...guardField(child),
              },
              memberFqnByRange.get(syntaxRangeKey(child)),
            ),
          );
        } else {
          emitStringNamed(child, typeFqn, 'property');
        }
      } else if (child.type === 'class_static_block') {
        visit(child);
      }
    }
  };

  /**
   * The SYMBOLs of the functions the writes of one name on `this` store, each with whether every write
   * that stores it is certain; undefined when one may store anything else, or when an accessor of the
   * name takes the write.
   */
  const storedBy = (
    writes: ThisWrites['instance'],
    name: string,
    own: readonly TypeMember[],
  ): ReadonlyMap<string, boolean> | undefined => {
    const fqns = new Map<string, boolean>();
    if (own.some((m) => m.name === name && m.kind === 'accessor')) return undefined;
    for (const { value, member, certain } of writes.get(name) ?? []) {
      if (value !== undefined && isNotCallable(value)) continue;
      const named = own.filter((m) => m.name === member);
      const isMethod = !writes.has(member ?? '') && named.every((m) => m.kind === 'method');
      const fqn =
        value === undefined
          ? undefined
          : (functionAt.get(value.startIndex) ?? (isMethod ? named[0]?.fqn : undefined));
      if (fqn === undefined) return undefined;
      fqns.set(fqn, (fqns.get(fqn) ?? true) && certain === true);
    }
    return fqns;
  };

  /** The names the class overwrites (BMO-174, decision 498), after its declarations, `out` from `from`. */
  const emitOverwritten = (decl: SyntaxNode, typeFqn: string, from: number): void => {
    const all = thisWritesOf(decl, aliases);
    const declared = out.slice(from).filter((member) => member.typeFqn === typeFqn);
    for (const isStatic of [false, true]) {
      const writes = isStatic ? all.static : all.instance;
      const own = declared.filter((member) => member.static === isStatic);
      for (const [name, list] of writes) {
        if (own.some((m) => m.name === name && m.kind === 'property')) continue;
        const entry = {
          typeFqn,
          name,
          kind: 'property',
          static: isStatic,
          overwritten: true,
        } as const;
        const fqns = storedBy(writes, name, own) ?? new Map<string, boolean>();
        const certain = list.some((write) => write.certain === true) && { certain: true as const };
        const settled = { settled: true as const };
        for (const [fqn, isSettled] of fqns) {
          out.push({ ...entry, fqn, ...certain, ...(isSettled && settled) });
        }
        const isSettled = list.every((write) => write.certain === true);
        if (fqns.size === 0) out.push({ ...entry, ...(isSettled && settled) });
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
    if (typeFqn !== undefined) {
      const from = out.length;
      emitBody(body, typeFqn, isInterface, envOf(rangeOwner, decl));
      if (!isInterface) emitOverwritten(decl, typeFqn, from);
    } else visit(body);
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
  // A namespace beside a class K adds what it declares to the class itself (`K.f()`).
  const classes = new Set(typeDeclFqnByRange.values());
  const kept = new Set(root.namedChildren.filter(isKeptMember).map(syntaxRangeKey));
  for (const { id, label, properties, range } of nodes) {
    const fqn = definesById.get(id) ?? '';
    const typeFqn = `${fqn.slice(0, fqn.lastIndexOf('/'))}#`;
    const name = properties['name'];
    if (!classes.has(typeFqn) || typeof name !== 'string' || label === 'TYPE_DECL') continue;
    if (kept.has(rangeKey(range))) continue;
    out.push({
      typeFqn,
      name,
      kind: label === 'METHOD' ? 'method' : 'property',
      static: true,
      fqn,
    });
  }
  return out.length === 0 ? undefined : out;
}

// ── Part 2: RefSite.receiverType ──

/** An annotation read once: its one union member (parentheses removed) and whether a `null` or `undefined` member was removed. */
interface Annotated {
  readonly node: SyntaxNode;
  readonly nullable: boolean;
}

/** What a plain binding declares: a type name, a built-in key, or nothing. Never both names. */
interface ReceiverFact {
  readonly declaredType?: string;
  readonly builtin?: BuiltinReceiver;
  /** `declaredType` was read from `new T(..)`. Q3 (a type-only module T) reads it. */
  readonly fromNew?: true;
  /** The annotation the fact was read from (R1d reads its members and elements). */
  readonly ann?: Annotated;
  /** Decision 533: the type arguments a `new Map<K, V>(..)`, `new Set<T>(..)` or `new Array<T>(..)` writes. */
  readonly typeArgs?: readonly SyntaxNode[];
}

/** One property key of an object pattern; `dflt` when the binding at it has a default. */
interface KeyStep {
  readonly name: string;
  readonly dflt: boolean;
}

/** What a derived binding is read from (R1d): its pattern owner's annotation or initializer. */
type DerivedOwner = { readonly ann: Annotated } | { readonly init: SyntaxNode };

/** A binding derived from another value (R1d): a destructured key chain, or a `for (const x of E)` variable. */
type Derived =
  | {
      readonly kind: 'key';
      readonly owner: DerivedOwner;
      readonly keys: readonly KeyStep[];
      readonly decl: 'const' | 'let' | 'var';
    }
  | { readonly kind: 'element'; readonly iterable: SyntaxNode; readonly decl: 'const' | 'let' };

/** An unannotated declarator's call initializer C (BMO-229 R1c form (A)) and its declaration kind. */
interface CallInit {
  readonly call: SyntaxNode;
  readonly kind: 'const' | 'let' | 'var';
  /** Decision 533: the initializer wraps C in `!`, so the variable holds C's non-null result. */
  readonly safe?: true;
}

interface ValueBinding {
  count: number;
  declaredType?: string;
  builtin?: BuiltinReceiver;
  fromNew?: true;
  typeArgs?: readonly SyntaxNode[];
  extraShadowNodes?: readonly SyntaxNode[];
  init?: CallInit;
  ann?: Annotated;
  derived?: Derived;
}

interface GuardSets {
  readonly narrowed: ReadonlySet<string>;
  /** The members each reference was tested by. */
  readonly memberTested: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Decision 531: the form (b) calls a reference is an argument of whose callee may be no predicate and no
   * assertion. Each refuses unless the receiver pass shows it is not one.
   */
  readonly guardCalls: ReadonlyMap<string, readonly GuardCall[]>;
}

/** A form (b) call whose callee is `Y.M` (Y an identifier) or a one-name `F` (decision 531). */
type GuardCall =
  | { readonly call: SyntaxNode; readonly object: SyntaxNode; readonly member: string }
  | { readonly call: SyntaxNode; readonly fn: string };

/** The shape of a form (b) call's callee that decision 531 may read: `Y.M`, `Y?.M`, `Y!.M`, or `F`. */
function guardCallee(call: SyntaxNode, callee: SyntaxNode): GuardCall | undefined {
  const bareCallee = unwrapKinds(callee, PAREN_KINDS);
  if (bareCallee.type === 'identifier') return { call, fn: bareCallee.text };
  if (bareCallee.type !== 'member_expression') return undefined;
  // An object that is no identifier never finds a binding in builtinMember, so it refuses there.
  const object = unwrapKinds(bareCallee.childForFieldName('object')!, PAREN_KINDS);
  return { call, object, member: bareCallee.childForFieldName('property')!.text };
}

interface LexicalScope {
  readonly node: SyntaxNode;
  readonly isModule: boolean;
  readonly values: Map<string, ValueBinding>;
  readonly types: Set<string>;
  guards?: GuardSets;
  reassigned?: ReadonlySet<string>;
  /** The `this` region the scope's code runs in (set by the receiver pass; R1d reads derived sources there). */
  region?: ThisRegion;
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

/** What an expression statement may wrap that declarationOf reads (a namespace). */
const UNWRAPPED_DECLARATIONS: ReadonlySet<string> = new Set(['internal_module', 'module']);

/** What a statement declares: an export's declaration, a namespace, or itself. */
function declarationOf(statement: SyntaxNode): SyntaxNode {
  const declaration = statement.childForFieldName('declaration');
  if (declaration !== null) return declaration;
  const wraps =
    statement.type === 'expression_statement' || statement.type === 'ambient_declaration';
  const inner = wraps ? firstNonComment(statement) : undefined;
  return inner !== undefined && UNWRAPPED_DECLARATIONS.has(inner.type) ? inner : statement;
}

/** The statements directly in a scope's node: a program's, a block's, or a function's body block. */
function statementsOf(node: SyntaxNode): readonly SyntaxNode[] {
  const body = node.childForFieldName('body') ?? node;
  return body.type === 'statement_block' || body.type === 'program' ? body.namedChildren : [];
}

/** The statements that declare a function or one of its overload signatures (decision 531). */
const FUNCTION_DECLARATIONS: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_signature',
]);

/** Declarations that bind no value but a function: they may share its name (decision 531). */
const TYPE_ONLY_DECLARATIONS: ReadonlySet<string> = new Set([
  ...FUNCTION_DECLARATIONS,
  'interface_declaration',
  'type_alias_declaration',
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
  derived?: Derived,
): void {
  if (name === undefined) return;
  const existing = scope.values.get(name);
  if (existing === undefined) {
    scope.values.set(name, {
      count: 1,
      ...(fact?.declaredType !== undefined ? { declaredType: fact.declaredType } : {}),
      ...(fact?.builtin !== undefined ? { builtin: fact.builtin } : {}),
      ...(fact?.fromNew === true ? { fromNew: true } : {}),
      ...(fact?.typeArgs !== undefined ? { typeArgs: fact.typeArgs } : {}),
      ...(extraShadowNodes !== undefined && extraShadowNodes.length > 0
        ? { extraShadowNodes }
        : {}),
      ...(init !== undefined ? { init } : {}),
      ...(fact?.ann !== undefined ? { ann: fact.ann } : {}),
      ...(derived !== undefined ? { derived } : {}),
    });
    return;
  }
  existing.count += 1;
  delete existing.declaredType;
  delete existing.builtin;
  delete existing.fromNew;
  delete existing.typeArgs;
  delete existing.extraShadowNodes;
  delete existing.init;
  delete existing.ann;
  delete existing.derived;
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

/**
 * A `readonly` type over a union, read as tsc reads it. tsc's `readonly` operator applies to the type
 * right after it, so `readonly T[] | undefined` is `(readonly T[]) | undefined`; the pinned grammar
 * (tree-sitter-typescript 0.23.2) reads `readonly (T[] | undefined)`. Such a node becomes a view of
 * the union with `readonly` over its leftmost member, through the left-nested unions the grammar
 * builds for three or more members. A parenthesised union under `readonly` (an error to tsc) and any
 * other node are returned as they are.
 */
function tscUnion(node: SyntaxNode): SyntaxNode {
  if (node.type !== 'readonly_type') return node;
  const union = firstNonComment(node);
  if (union?.type !== 'union_type') return node;
  const wrapLeftmost = (current: SyntaxNode): SyntaxNode => {
    const index = current.namedChildren.findIndex((child) => child.type !== 'comment');
    const first = current.namedChildren[index];
    if (first === undefined) return current;
    const wrapped: SyntaxNode =
      first.type === 'union_type'
        ? wrapLeftmost(first)
        : spanView(node, first, 'readonly_type', [first], node);
    const children = current.namedChildren.with(index, wrapped);
    return spanView(current === union ? node : current, current, current.type, children, current);
  };
  return wrapLeftmost(union);
}

/**
 * A view of type `type` and children `children` that runs from `from`'s start to `to`'s end; its
 * fields are those of `fields`, the node it stands for.
 */
function spanView(
  from: SyntaxNode,
  to: SyntaxNode,
  type: string,
  children: readonly SyntaxNode[],
  fields: SyntaxNode,
): SyntaxNode {
  const text = from.text.slice(0, to.endIndex - from.startIndex);
  return {
    type,
    startIndex: from.startIndex,
    startPosition: from.startPosition,
    endIndex: to.endIndex,
    endPosition: to.endPosition,
    namedChildren: children,
    childForFieldName: fields.childForFieldName.bind(fields),
    text,
    ...(from.hasError === undefined ? {} : { hasError: from.hasError }),
  };
}

/** Whether a `null` or `undefined` member sits in the union `node` (parentheses removed). */
function hasNullMember(node: SyntaxNode): boolean {
  let current = node;
  while (current.type === 'parenthesized_type') current = firstNonComment(current)!;
  current = tscUnion(current);
  if (current.type !== 'union_type') return isNullOrUndefinedType(current);
  return current.namedChildren.some((child) => child.type !== 'comment' && hasNullMember(child));
}

/** Union members of a clean type, parentheses stripped and `null` / `undefined` dropped. */
function unionMembers(node: SyntaxNode): SyntaxNode[] {
  let current = node;
  while (current.type === 'parenthesized_type') current = firstNonComment(current)!;
  current = tscUnion(current);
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
  if (current.type === 'nested_type_identifier') {
    const name = typeNameText(current);
    return name === undefined ? undefined : { declaredType: name };
  }
  if (current.type === 'generic_type') {
    const name = typeNameText(current.childForFieldName('name'));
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
export function literalBuiltin(node: SyntaxNode): BuiltinReceiver | undefined {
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

/**
 * Decision 543: the built-in of an initializer read as forms (A) and (C) read it, once parentheses and one outer
 * `as const` are removed. Under `as const` an array literal is ReadonlyArray (tsc: a readonly tuple) and a string,
 * template, number, bigint or boolean literal its own built-in; a regex, a nested `as const` and any other
 * operand are tsc errors and give nothing, as do `as T` and `satisfies`.
 */
function initializerBuiltin(value: SyntaxNode): BuiltinReceiver | undefined {
  const current = unwrapParens(value);
  const operand = constOperand(current);
  if (operand === undefined) return literalBuiltin(current);
  const builtin = literalBuiltin(operand);
  if (builtin === 'RegExp') return undefined;
  return builtin === 'Array' ? 'ReadonlyArray' : builtin;
}

/**
 * The operand of an `as const` expression, else undefined. `as T` has T for a second named child, so the text
 * after the operand, comments removed, decides. literalBuiltin unwraps the operand's parentheses and gives
 * nothing for a nested `as const`.
 */
function constOperand(node: SyntaxNode): SyntaxNode | undefined {
  if (node.type !== 'as_expression') return undefined;
  const operand = firstNonComment(node);
  if (operand === undefined) return undefined;
  const tail = node.text
    .slice(operand.endIndex - node.startIndex)
    .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  return /^\s*as\s+const\s*$/.test(tail) ? operand : undefined;
}

function literalFact(value: SyntaxNode): ReceiverFact | undefined {
  const builtin = initializerBuiltin(value);
  return builtin === undefined ? undefined : { builtin };
}

/** Annotation shape: a plain type name, or a built-in key. Parens and `null`/`undefined` are stripped. */
function declaredTypeFromAnnotation(
  typeAnn: SyntaxNode,
  enclosingScope: SyntaxNode,
): ReceiverFact | undefined {
  if (hasDamage(typeAnn) || endsEarly(typeAnn, enclosingScope)) return undefined;
  const written = firstNonComment(typeAnn)!;
  const members = unionMembers(written);
  if (members.length !== 1) return undefined;
  const node = members[0]!;
  return { ...typeFact(node), ann: { node, nullable: hasNullMember(written) } };
}

/** A type node under the annotation rule (R1d): one member left after removing parentheses and `null`/`undefined`. */
function annotatedOf(node: SyntaxNode): Annotated | undefined {
  if (hasDamage(node)) return undefined;
  const members = unionMembers(node);
  const [only] = members;
  return members.length === 1 && only !== undefined
    ? { node: only, nullable: hasNullMember(node) }
    : undefined;
}

/** The type an annotation names, by the annotation rule: a plain name, or the built-in it fixes. */
export function annotatedType(typeAnn: SyntaxNode): string | undefined {
  const written = firstNonComment(typeAnn);
  const annotated = written === undefined ? undefined : annotatedOf(written);
  const fact = annotated === undefined ? undefined : typeFact(annotated.node);
  return fact?.declaredType ?? fact?.builtin;
}

/** Decision 533: the built-ins whose type arguments a carrier keeps when the source writes them. */
const ARGUMENT_CARRIERS: ReadonlySet<string> = new Set([
  'Array',
  'ReadonlyArray',
  'Set',
  'ReadonlySet',
  'Map',
  'ReadonlyMap',
  'WeakMap',
  'WeakSet',
  'Promise',
]);

/** The type argument nodes of a generic type or `new` expression, comments skipped. */
function argumentNodes(list: SyntaxNode | null | undefined): readonly SyntaxNode[] | undefined {
  return list?.namedChildren.filter((child) => child.type !== 'comment');
}

/**
 * Decision 533: the type arguments a built-in annotation writes: `T[]` and `readonly T[]` one, and
 * `K<..>` for K in ARGUMENT_CARRIERS when `isBound(K)` is false. A tuple and anything else: none.
 */
function annotationArguments(
  node: SyntaxNode,
  isBound: (name: string) => boolean,
): readonly SyntaxNode[] | undefined {
  const current = unwrapTypeParens(node);
  if (current.type === 'readonly_type') {
    const inner = firstNonComment(current);
    return inner?.type === 'array_type' ? annotationArguments(inner, isBound) : undefined;
  }
  if (current.type === 'array_type') {
    const element = firstNonComment(current);
    return element === undefined ? undefined : [element];
  }
  if (current.type !== 'generic_type') return undefined;
  const name = identText(current.childForFieldName('name'));
  if (name === undefined || !ARGUMENT_CARRIERS.has(name) || isBound(name)) return undefined;
  return argumentNodes(current.namedChildren.find((child) => child.type === 'type_arguments'));
}

/** Decision 533: the type arguments of an initializer `new Map<K, V>(..)`, `new Set<T>(..)` or `new Array<T>(..)`. */
function newArguments(value: SyntaxNode): readonly SyntaxNode[] | undefined {
  const current = unwrapParens(value);
  const name = identText(current.childForFieldName('constructor'));
  if (name !== 'Map' && name !== 'Set' && name !== 'Array') return undefined;
  return argumentNodes(current.childForFieldName('type_arguments'));
}

/**
 * Decision 533: each argument read by the annotation rule with no removal (a union, even with
 * `undefined`, is none): a built-in key, or a type name `isVisible` keeps. Undefined when none is
 * readable. The callers read only undamaged annotations and `new` type arguments.
 */
function typeArguments(
  nodes: readonly SyntaxNode[] | undefined,
  isVisible: (name: string) => boolean,
): readonly TypeArgument[] | undefined {
  const args = (nodes ?? []).map((node): TypeArgument => {
    const fact = typeFact(node);
    if (fact?.builtin !== undefined) return { builtin: fact.builtin };
    const type = fact?.declaredType;
    return type !== undefined && isVisible(type) ? { type } : {};
  });
  return args.some((arg) => arg.type !== undefined || arg.builtin !== undefined) ? args : undefined;
}

const ITERABLE_NAMES: ReadonlySet<string> = new Set([
  'Array',
  'ReadonlyArray',
  'Set',
  'ReadonlySet',
]);

/**
 * The element type node of an iterable annotation (R1d): `T[]`, `readonly T[]`, or `Array<T>`,
 * `ReadonlyArray<T>`, `Set<T>`, `ReadonlySet<T>` when `isBound(name)` is false.
 */
function elementNodeOf(
  node: SyntaxNode,
  isBound: (name: string) => boolean,
): SyntaxNode | undefined {
  if (node.type === 'array_type') return firstNonComment(node);
  if (node.type === 'readonly_type') {
    const inner = firstNonComment(node);
    return inner?.type === 'array_type' ? firstNonComment(inner) : undefined;
  }
  if (node.type !== 'generic_type') return undefined;
  const name = identText(node.childForFieldName('name'));
  if (name === undefined || !ITERABLE_NAMES.has(name) || isBound(name)) return undefined;
  const args = node.namedChildren.find((child) => child.type === 'type_arguments');
  const [arg, extra] = args?.namedChildren.filter((child) => child.type !== 'comment') ?? [];
  return extra === undefined ? arg : undefined;
}

/** Whether `member` is declared optional: a `?` between its name and its annotation (or value). */
function isOptionalMember(
  member: SyntaxNode,
  nameNode: SyntaxNode,
  typeAnn: SyntaxNode | null,
): boolean {
  const end = (typeAnn ?? member.childForFieldName('value'))?.startIndex ?? member.endIndex;
  return member.text
    .slice(nameNode.endIndex - member.startIndex, end - member.startIndex)
    .includes('?');
}

/** The one property signature `name` of inline object type `literal`, by the annotation rule (R1d). */
function literalMember(literal: SyntaxNode, name: string): Annotated | undefined {
  if (hasDamage(literal)) return undefined;
  const matches = literal.namedChildren.filter(
    (child) =>
      child.type !== 'comment' && classMemberName(child.childForFieldName('name')) === name,
  );
  const [only, extra] = matches;
  if (only?.type !== 'property_signature' || extra !== undefined) return undefined;
  const typeAnn = only.childForFieldName('type');
  const ann = typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, literal)?.ann;
  if (typeAnn === null || ann === undefined) return undefined;
  const optional = isOptionalMember(only, only.childForFieldName('name')!, typeAnn);
  return optional ? { ...ann, nullable: true } : ann;
}

/** Reads T from an unannotated declarator's `new T(..)` / `new T<..>(..)` initializer (parens unwrapped). */
function declaredTypeFromNewInit(value: SyntaxNode): string | undefined {
  let current = value;
  while (current.type === 'parenthesized_expression') current = firstNonComment(current)!;
  if (current.type !== 'new_expression' || isCast(current)) return undefined;
  return whenNode(current.childForFieldName('arguments'), (args) => {
    if (hasDirectDamage(current, args)) return undefined;
    const typeArgs = current.childForFieldName('type_arguments');
    if (typeArgs !== null && hasDamage(typeArgs)) return undefined;
    return typeNameText(current.childForFieldName('constructor'));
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
    const typeArgs = typeName === undefined ? undefined : newArguments(value);
    if (typeName !== undefined) {
      return { declaredType: typeName, fromNew: true, ...(typeArgs ? { typeArgs } : {}) };
    }
    return literalFact(value);
  });
}

/** The key chain to every name an object pattern binds through property keys only (R1d). */
function collectKeys(
  pattern: SyntaxNode,
  prefix: readonly KeyStep[],
  out: Map<string, readonly KeyStep[]>,
): void {
  for (const child of pattern.namedChildren) {
    if (child.type === 'shorthand_property_identifier_pattern') {
      out.set(child.text, [...prefix, { name: child.text, dflt: false }]);
    } else if (child.type === 'object_assignment_pattern') {
      const left = child.childForFieldName('left');
      if (left !== null) out.set(left.text, [...prefix, { name: left.text, dflt: true }]);
    } else if (child.type === 'pair_pattern') {
      const key = child.childForFieldName('key');
      let value = child.childForFieldName('value');
      if (key?.type !== 'property_identifier' || value === null) continue;
      const dflt = value.type === 'assignment_pattern';
      if (dflt) value = value.childForFieldName('left');
      const next = [...prefix, { name: key.text, dflt }];
      if (value?.type === 'identifier') out.set(value.text, next);
      else if (value?.type === 'object_pattern') collectKeys(value, next, out);
    }
  }
}

/** Binds every name of `pattern`; a name reached through property keys only reads `owner` (R1d). */
function bindPattern(
  scope: LexicalScope,
  pattern: SyntaxNode | null,
  owner: DerivedOwner | undefined,
  decl: 'const' | 'let' | 'var',
): void {
  const keysOf = new Map<string, readonly KeyStep[]>();
  if (owner !== undefined && pattern?.type === 'object_pattern' && !hasDamage(pattern)) {
    collectKeys(pattern, [], keysOf);
  }
  for (const name of patternNames(pattern)) {
    const keys = keysOf.get(name);
    const derived: Derived | undefined =
      owner === undefined || keys === undefined ? undefined : { kind: 'key', owner, keys, decl };
    addValue(scope, name, undefined, undefined, undefined, derived);
  }
}

function addTypeParameters(scope: LexicalScope, owner: SyntaxNode): void {
  whenNode(owner.childForFieldName('type_parameters'), (typeParams) => {
    for (const child of typeParams.namedChildren) {
      addType(scope, identText(child.childForFieldName('name')));
    }
  });
}

/** A class expression's own name, bound in it alone, its computed names included (ECMA-262 15.7.14). */
function addOwnClassName(scope: LexicalScope, node: SyntaxNode): void {
  if (node.type === 'class') addValue(scope, identText(node.childForFieldName('name')));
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
    const typeAnn = child.childForFieldName('type');
    const ann = typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, paramsNode)?.ann;
    bindPattern(scope, pattern, ann === undefined ? undefined : { ann }, 'let');
  }
}

/** Whether `node` is a call expression that can be a receiver call C: no tagged template, `super(..)` or `import(..)`. */
function isPlainCall(node: SyntaxNode): boolean {
  if (node.type !== 'call_expression' || isCast(node)) return false;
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
  let safe = false;
  for (let node = value; !sameSpan(node, call); node = firstNonComment(node)!) {
    if (node.type === 'non_null_expression') safe = true;
  }
  return { call, kind, ...(safe ? { safe: true as const } : {}) };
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
      const typeAnn = child.childForFieldName('type');
      const value = child.childForFieldName('value');
      const ann =
        typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, statement)?.ann;
      let owner: DerivedOwner | undefined;
      if (ann !== undefined) owner = { ann };
      else if (typeAnn === null && value !== null) owner = { init: value };
      let kind: CallInit['kind'] = 'const';
      if (decl.type === 'variable_declaration') kind = 'var';
      else if (decl.childForFieldName('kind')?.text === 'let') kind = 'let';
      bindPattern(scope, nameNode, owner, kind);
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
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      const plain = identText(left);
      const between =
        left === null || right === null
          ? ''
          : node.text.slice(left.endIndex - node.startIndex, right.startIndex - node.startIndex);
      const awaited = left !== null && /\bawait\b/.test(unnamedPrefix(node, left));
      if (plain !== undefined && right !== null && !awaited && /\bof\b/.test(between)) {
        addValue(scope, plain, undefined, undefined, undefined, {
          kind: 'element',
          iterable: right,
          decl: kind,
        });
      } else {
        for (const name of patternNames(left)) addValue(scope, name);
      }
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

function recordIdent(node: SyntaxNode, into: Set<string>): void {
  const name = dottedKey(node);
  if (name !== undefined) into.add(name);
}

/**
 * Guard forms inside `scopeNode` (nested functions included). `narrowed` is forms (a) and (b), which
 * refuse receiverType and receiverBuiltin. `memberTested` is form (c), which refuses nothing.
 */
function computeNarrowedNames(scopeNode: SyntaxNode): GuardSets {
  const narrowed = new Set<string>();
  const memberTested = new Map<string, Set<string>>();
  const guardCalls = new Map<string, GuardCall[]>();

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
          const shape = isCast(node) ? undefined : guardCallee(node, unwrapped.callee);
          for (const arg of node.childForFieldName('arguments')!.namedChildren) {
            const key = shape === undefined ? undefined : dottedKey(arg);
            if (shape === undefined || key === undefined) recordIdent(arg, narrowed);
            else guardCalls.set(key, [...(guardCalls.get(key) ?? []), shape]);
          }
        }
        if (isTestCall) {
          const callee = unwrapKinds(unwrapped.callee, PAREN_KINDS);
          if (callee.type === 'member_expression') {
            const object = callee.childForFieldName('object')!;
            const key = dottedKey(object);
            if (isCast(node)) recordIdent(object, narrowed);
            const names = memberTested.get(key ?? '') ?? new Set();
            if (key !== undefined) memberTested.set(key, names);
            names.add(callee.childForFieldName('property')!.text);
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
  return { narrowed, memberTested, guardCalls };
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

/**
 * The `this` that a member of a class declaration runs with (`thisPartsOf`): the class's facts, and
 * whether it is the class itself (a static method or field, a static block) or an instance.
 */
interface ThisRegion {
  readonly info: ClassInfo;
  readonly isStatic: boolean;
}

/** One member declaration of a class body under a name (R1b). */
interface ClassDecl {
  readonly kind: 'field' | 'param' | 'other';
  readonly static: boolean;
  readonly isReadonly?: true;
  readonly fact?: ReceiverFact;
}

/** A class declaration's member facts (R1b). */
interface ClassInfo {
  readonly body: SyntaxNode;
  readonly decls: Map<string, ClassDecl[]>;
  /** The index of the scope the class is declared in (R1d reads field annotations from there). */
  readonly depth: number;
  /** Decision 533: the class's own type parameters, which a field's type argument may name. */
  readonly typeParams: ReadonlySet<string>;
  /**
   * R1i (decision 420): the class's name when it has a `typeBases` entry (a top-level class with an
   * `extends` clause): only then may an inherited `this` member be answered.
   */
  readonly inheritsAs?: string;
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
      const isReadonly = KEYWORD_READONLY.test(unnamedPrefix(child, nameNode!));
      add(name, {
        kind: 'field',
        static: isStatic,
        ...(isReadonly ? { isReadonly } : {}),
        ...(fact === undefined ? {} : { fact }),
      });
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
    if (pattern === null || name === undefined || !isParameterProperty(param)) continue;
    const typeAnn = param.childForFieldName('type');
    const fact = typeAnn === null ? undefined : declaredTypeFromAnnotation(typeAnn, paramsNode);
    const isReadonly = KEYWORD_READONLY.test(unnamedPrefix(param, pattern));
    add(name, {
      kind: 'param',
      static: false,
      ...(isReadonly ? { isReadonly } : {}),
      ...(fact === undefined ? {} : { fact }),
    });
  }
}

/** R1g: the leftmost identifier of a callee chain (`z` of `z.a().b`), an ALIAS of `this` apart, else undefined. */
function chainRoot(raw: SyntaxNode, aliases?: ThisAliases): string | undefined {
  let node = unwrapKinds(raw, PAREN_KINDS);
  for (;;) {
    if (node.type === 'call_expression') node = node.childForFieldName('function')!;
    else if (node.type === 'member_expression') node = node.childForFieldName('object')!;
    else break;
    node = unwrapKinds(node, PAREN_KINDS);
  }
  const isRoot = node.type === 'identifier' && aliases?.has(node.startIndex) !== true;
  return isRoot ? node.text : undefined;
}

/** R1g: closed leaves. Each has a literal or `string` type, so it cannot carry a workspace type. */
const CLOSED_LEAVES: ReadonlySet<string> = new Set([
  'string',
  'number',
  'true',
  'false',
  'null',
  'undefined',
  'template_string',
  'regex',
]);

/**
 * R1g: a closed value (C-EXTRACT `RefSite.receiverCallClosed`): no workspace type can reach the call
 * through it. Anything not listed (an identifier, `new`, a function literal, `as`, spread) is open.
 */
function closedValue(raw: SyntaxNode, root: string): boolean {
  const node = unwrapKinds(raw, PAREN_KINDS);
  if (CLOSED_LEAVES.has(node.type)) return true;
  switch (node.type) {
    case 'unary_expression':
      return closedValue(node.childForFieldName('argument')!, root);
    case 'array':
      return node.namedChildren.every((el) => el.type === 'comment' || closedValue(el, root));
    case 'object':
      return node.namedChildren.every((pair) => {
        if (pair.type === 'comment') return true;
        if (pair.type !== 'pair') return false;
        const key = pair.childForFieldName('key')!;
        return (
          key.type !== 'computed_property_name' &&
          closedValue(pair.childForFieldName('value')!, root)
        );
      });
    case 'call_expression':
      return chainRoot(node) === root && closedCall(node, root);
    default:
      return false;
  }
}

/**
 * R1g: call C is closed relative to root R: no type arguments (they can name a workspace type), every
 * argument closed, and C's callee object, when it is a call, closed too.
 */
function closedCall(call: SyntaxNode, root: string): boolean {
  if (call.childForFieldName('type_arguments') !== null) return false;
  const args = call.childForFieldName('arguments');
  if (args?.type !== 'arguments') return false;
  if (!args.namedChildren.every((arg) => arg.type === 'comment' || closedValue(arg, root))) {
    return false;
  }
  const callee = unwrapKinds(call.childForFieldName('function')!, PAREN_KINDS);
  if (callee.type !== 'member_expression') return true;
  const object = unwrapKinds(callee.childForFieldName('object')!, PAREN_KINDS);
  return object.type !== 'call_expression' || closedCall(object, root);
}

interface AttachedReceiver {
  readonly receiverType?: string;
  readonly receiverBuiltin?: BuiltinReceiver;
  readonly receiverMemberTested?: true;
  readonly receiverTestedBy?: readonly string[];
  readonly receiverCall?: string;
  readonly receiverCallClosed?: true;
  readonly receiverPath?: readonly string[];
  readonly receiverTypeArgs?: readonly TypeArgument[];
  readonly receiverCallNullSafe?: true;
  readonly narrowed?: true;
}

/** What a receiver expression's value is, as far as this file can tell (R1d). */
type Reading =
  | {
      readonly kind: 'ann';
      readonly ann: Annotated;
      /** The index of the scope the annotation is written in. */
      readonly depth: number;
      readonly shadows?: readonly SyntaxNode[];
      /** The access right after the value is null-safe (`?.`, `!` or a default). */
      readonly safe?: true;
    }
  | {
      readonly kind: 'named';
      readonly type?: string;
      readonly call?: string;
      readonly path: readonly string[];
      /** Decision 533: the type arguments of a built-in `type` with no path. */
      readonly args?: readonly TypeArgument[];
      /** Decision 533: a `call` with no path whose result is null-safe at its use. */
      readonly safe?: true;
    }
  | {
      readonly kind: 'builtin';
      readonly builtin: BuiltinReceiver;
      readonly args?: readonly TypeArgument[];
    };

/** Whether a reference is read as the final receiver or as a step before it (guard forms differ). */
type Role = 'final' | 'mid';

/** Marks the value null-safe at its use (`?.` after it, `!` on it, or a default). */
function markSafe(reading: Reading): Reading {
  if (reading.kind === 'ann') return { ...reading, safe: true };
  if (reading.kind === 'builtin') return reading;
  const last = reading.path[reading.path.length - 1];
  if (last === undefined) return { ...reading, safe: true };
  if (last === '[]' || last.endsWith('?')) return reading;
  return { ...reading, path: [...reading.path.slice(0, -1), `${last}?`] };
}

/** The module scope of a program, and the names its imports bind (R1d). */
function moduleBindings(root: SyntaxNode): {
  readonly scope: LexicalScope;
  readonly imported: ReadonlySet<string>;
} {
  const scope = makeScope(root, true);
  collectDirectStatements(scope, root.namedChildren);
  collectHoistedVars(root.namedChildren, scope, []);
  const imported = new Set<string>();
  const collect = (node: SyntaxNode): void => {
    if (node.type === 'identifier') imported.add(node.text);
    for (const child of node.namedChildren) collect(child);
  };
  for (const stmt of root.namedChildren) {
    if (stmt.type === 'import_statement' || stmt.type === 'import_alias') collect(stmt);
  }
  return { scope, imported };
}

/**
 * REAL (BMO-229 R1a, R1-lib, R1c, R1d, R1g): attaches `RefSite.receiverType`, `receiverBuiltin`,
 * `receiverMemberTested`, `receiverCall`, `receiverCallClosed` and `receiverPath` (C-EXTRACT) to qualifying `call` sites of
 * a TypeScript or TSX file. Returns `refSites` itself when no site changes.
 */
export function receiverTypesOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  aliases: ThisAliases = new Map(),
): readonly RefSite[] {
  const resolved = receiversIn(root, refSites, aliases, false);
  if (resolved.size === 0) return refSites;
  return refSites.map((site, index) => {
    const fields = resolved.get(index);
    return fields === undefined ? site : { ...site, ...fields };
  });
}

/**
 * REAL (issue 125): what the same rules read from the JSDoc types of a JavaScript file, by site id. `view` is the
 * file's tree as jsdocViewOf gives it. Only a receiver whose type a comment writes, here or where it is declared,
 * has an entry: what a `new`, a literal or the call of a name gives is javascript-receivers.ts's. One with no
 * receiver field is `narrowed` (C-EXTRACT).
 */
export function jsdocReceiversOf(
  view: SyntaxNode,
  refSites: readonly RefSite[],
  aliases: ThisAliases = new Map(),
): ReadonlyMap<string, JsdocReceiver> {
  const found = receiversIn(view, refSites, aliases, true);
  return new Map([...found].map(([index, fields]) => [refSites[index]!.id, fields]));
}

/** The receiver fields of each site, by its place in `refSites`. `isJsdoc`: of a view of JavaScript. */
function receiversIn(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  aliases: ThisAliases,
  isJsdoc: boolean,
): ReadonlyMap<number, AttachedReceiver> {
  const callSiteByPos = new Map<string, number>();
  for (const [i, site] of refSites.entries()) {
    if (site.kind === 'call' || site.kind === 'reference') {
      callSiteByPos.set(posKey(site.position.row, site.position.column), i);
    }
  }
  const resolved = new Map<number, AttachedReceiver>();
  if (callSiteByPos.size === 0) return resolved;

  const scopes: LexicalScope[] = [];
  let imported: ReadonlySet<string> = new Set();
  /** The members form (c) tests the final receiver by: set by its guard check, read once per site. */
  let finalTests: readonly string[] = [];
  const testedFields = () =>
    finalTests.length === 0
      ? {}
      : { receiverMemberTested: true as const, receiverTestedBy: finalTests.toSorted() };
  /** Whether a guard form refused a reference of the site read last. */
  let isNarrowed = false;
  /** Decision 531: the `K#M` built-in members whose form (b) calls a site's reading passed over. */
  let guardedBy = new Set<string>();
  const guardFields = () =>
    guardedBy.size === 0 ? {} : { receiverGuardCalls: [...guardedBy].toSorted() };
  /** Readings asked for by decision 531's check, in progress (a cycle refuses). */
  const guardActive = new Set<string>();
  /** A direct `eval` may bind any name: decision 531 then reads no callee. */
  const mayEval = /\beval\s*\(/.test(root.text);
  /** The TESTS that hold at each member access (BMO-270), read from the file once asked for. */
  let narrowing: ReadonlyMap<string, Tests> | undefined;
  /** The derived bindings whose reading is in progress (a cycle gives none). */
  const active = new Set<ValueBinding>();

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
    if (site.nameParts[site.nameParts.length - 1] !== token.text) return undefined;
    callNodeById.set(site.id, call);
    return site.id;
  };
  /** R1g: the call nodes `callSiteIdOf` named, by site id, for `receiverCallClosed`. */
  const callNodeById = new Map<string, SyntaxNode>();
  const isClosedCall = (id: string): boolean => {
    const node = callNodeById.get(id);
    const chain = node === undefined ? undefined : chainRoot(node, aliases);
    return node !== undefined && chain !== undefined && closedCall(node, chain);
  };

  const classInfos = new Map<number, ClassInfo>();
  let region: ThisRegion | undefined;
  /** The `this` region of each class member met, by its start: what an ALIAS of its `this` reads. */
  const regionOf = new Map<number, ThisRegion>();
  /** The region whose `this` the expression `raw` is; undefined when it is none. */
  const thisRegionOf = (raw: SyntaxNode): ThisRegion | undefined => {
    const node = unwrapKinds(raw, PAREN_KINDS);
    if (node.type === 'this') return region;
    return regionOf.get(homeOf(aliases, node) ?? -1);
  };

  /** A scope of this pass: it remembers the `this` region its code runs in. */
  const newScope = (node: SyntaxNode, isModule: boolean): LexicalScope => {
    const scope = makeScope(node, isModule);
    if (region !== undefined) scope.region = region;
    return scope;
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
          const { fact } = decl;
          // A class type parameter could be read inside an annotation: no annotation then.
          if (fact?.ann !== undefined && classScope.types.size > 0) {
            const { ann: _ann, ...rest } = fact;
            decl = { ...decl, fact: rest };
          }
          const typeName = decl.fact?.declaredType;
          if (typeName === undefined) return decl;
          const shadowed =
            classScope.types.has(typeName) ||
            outer.some((scope) => rebinds(scope, typeName)) ||
            (decl.fact?.fromNew === true && moduleDeclaresTypeOnly(typeName));
          return shadowed ? { kind: decl.kind, static: decl.static } : decl;
        }),
      );
    }
    const depth = scopes.length - 1;
    const name = node.childForFieldName('name')?.text;
    const inherits = depth === 0 && name !== undefined && extendsClauseOf(node) !== undefined;
    classInfos.set(body.startIndex, {
      body,
      decls,
      depth,
      typeParams: classScope.types,
      ...(inherits ? { inheritsAs: name } : {}),
    });
  };

  // ── The receiver evaluator (R1d) ──

  const lookup = (name: string, stack: readonly LexicalScope[]) => {
    for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
      const scope = stack[depth]!;
      const binding = scope.values.get(name);
      if (binding !== undefined) return { scope, binding, depth };
    }
    return undefined;
  };

  /** Whether a type name written in scope `depth` still means that name (no scope up to the module binds it). */
  const typeVisible = (
    type: string,
    depth: number,
    stack: readonly LexicalScope[],
    shadows?: readonly SyntaxNode[],
    fromNew?: true,
  ): boolean => {
    // Q3: `new T` reads the global value when the module declares T only as a type.
    if (fromNew === true && moduleDeclaresTypeOnly(type)) return false;
    for (let i = depth; i > 0; i -= 1) {
      if (rebinds(stack[i]!, type)) return false;
    }
    const [head = ''] = type.split('.');
    return shadows === undefined || !shadows.some((shadow) => nodeBindsName(shadow, head));
  };

  /** Whether any scope up to and including the module, or an import, binds `name`. */
  const nameBound = (name: string, depth: number, stack: readonly LexicalScope[]): boolean =>
    imported.has(name) ||
    stack.slice(0, depth + 1).some((scope) => scope.values.has(name) || scope.types.has(name));

  /** An annotation reading turned into the type name or built-in it fixes (no steps taken). */
  const settle = (reading: Reading, stack: readonly LexicalScope[]): Reading | undefined => {
    if (reading.kind !== 'ann') return reading;
    if (reading.ann.nullable && reading.safe !== true) return undefined;
    const { depth, shadows } = reading;
    const fact = typeFact(reading.ann.node);
    const args = typeArguments(
      annotationArguments(reading.ann.node, (name) => nameBound(name, depth, stack)),
      (name) => typeVisible(name, depth, stack, shadows),
    );
    const withArgs = args === undefined ? {} : { args };
    if (fact?.builtin !== undefined) return { kind: 'builtin', builtin: fact.builtin, ...withArgs };
    const type = fact?.declaredType;
    if (type === undefined || !typeVisible(type, depth, stack, shadows)) {
      return undefined;
    }
    return { kind: 'named', type, path: [], ...withArgs };
  };

  /** A member step P on `base`: followed in this file on an inline literal, else it becomes the path. */
  const stepInto = (
    base: Reading,
    name: string,
    stack: readonly LexicalScope[],
  ): Reading | undefined => {
    if (base.kind === 'builtin') return undefined;
    if (base.kind === 'named') return { ...base, path: [...base.path, name] };
    if (base.ann.nullable && base.safe !== true) return undefined;
    if (base.ann.node.type === 'object_type') {
      const ann = literalMember(base.ann.node, name);
      if (ann === undefined) return undefined;
      return {
        kind: 'ann',
        ann,
        depth: base.depth,
        ...(base.shadows !== undefined ? { shadows: base.shadows } : {}),
      };
    }
    const named = settle(base, stack);
    return named?.kind === 'named' ? { ...named, path: [name] } : undefined;
  };

  /** An element step on `base`: an array annotation's element, or `[]` after a member step. */
  const elementOf = (base: Reading, stack: readonly LexicalScope[]): Reading | undefined => {
    if (base.kind === 'builtin') return undefined;
    if (base.kind === 'named') {
      const last = base.path[base.path.length - 1];
      return last === undefined || last === '[]'
        ? undefined
        : { ...base, path: [...base.path, '[]'] };
    }
    if (base.ann.nullable && base.safe !== true) return undefined;
    const node = elementNodeOf(base.ann.node, (name) => nameBound(name, base.depth, stack));
    const ann = node === undefined ? undefined : annotatedOf(node);
    if (ann === undefined) return undefined;
    return {
      kind: 'ann',
      ann,
      depth: base.depth,
      ...(base.shadows !== undefined ? { shadows: base.shadows } : {}),
    };
  };

  let fileScope: Scope | undefined;
  /** The scopes around `target`, from the module in, as local-functions.ts reads them (decision 531). */
  const scopesAt = (target: SyntaxNode): ScopePath => {
    // One scope for the file, which keeps its bindings and its writes once they are read.
    fileScope ??= scopeOfModule(root);
    const path = new ScopePath([fileScope]);
    let node = root;
    for (;;) {
      const child = node.namedChildren.find(
        (c) => c.startIndex <= target.startIndex && target.endIndex <= c.endIndex,
      );
      if (child === undefined || spanKey(child) === spanKey(target)) return path;
      path.enter(child);
      node = child;
    }
  };

  /**
   * Decision 531 (b): the deciding binding of `name` at `call` (ECMA-262's nearest scope, as
   * local-functions.ts finds it) is a function declaration or overload set of that scope alone, every
   * signature with a return annotation that is no predicate, and nothing imports or writes the name.
   */
  const readPlainFunction = (name: string, call: SyntaxNode): boolean => {
    const path = scopesAt(call);
    const scope = path.binding(name);
    if (scope === undefined || scope.kind === 'with' || scope.kind === 'barrier') return false;
    // An import binds nothing in the module scope, so an imported callee finds no scope above.
    const found = scope.bindings?.get(name) ?? [];
    const named = statementsOf(scope.node)
      .map(declarationOf)
      .filter((decl) => identText(decl.childForFieldName('name')) === name);
    const signatures = named.filter((decl) => FUNCTION_DECLARATIONS.has(decl.type));
    // A namespace, class or enum of the name is another value binding (an interface or type is none).
    const others = named.filter((decl) => !TYPE_ONLY_DECLARATIONS.has(decl.type));
    if (signatures.length === 0 || signatures.length !== found.length) return false;
    if (others.length > 0) return false;
    const annotated = signatures.every(
      (decl) => decl.childForFieldName('return_type')?.type === 'type_annotation',
    );
    scope.writes ??= writesIn(scope.node);
    return annotated && !scope.writes.has(name);
  };
  /** `readPlainFunction`'s answers by call: each reference after a call asks about it again. */
  const plainFunctions = new Map<string, boolean>();
  const plainFunction = (name: string, call: SyntaxNode): boolean => {
    const key = spanKey(call);
    const known = plainFunctions.get(key) ?? readPlainFunction(name, call);
    plainFunctions.set(key, known);
    return known;
  };

  const boundSpans = new Map<string, string | undefined>();
  /** The span of the scope that binds `object` at `call`: many receivers ask of one call. */
  const boundAt = (object: SyntaxNode, call: SyntaxNode): string | undefined => {
    const at = spanKey(call);
    if (!boundSpans.has(at)) {
      const scope = scopesAt(call).binding(object.text);
      boundSpans.set(at, scope && spanKey(scope.node));
    }
    return boundSpans.get(at);
  };

  /**
   * Decision 531 (a): `object` at `call` is the binding the receiver pass finds from `stack`, and it reads
   * as a built-in K; `K#member` is noted for ts-path to check against its table and the augmentation.
   */
  const builtinMember = (
    object: SyntaxNode,
    member: string,
    call: SyntaxNode,
    stack: readonly LexicalScope[],
  ): boolean => {
    const bound = boundAt(object, call);
    const found = lookup(object.text, stack);
    if (bound === undefined || found === undefined) return false;
    if (bound !== spanKey(found.scope.node)) return false;
    const key = `${bound}:${object.text}`;
    if (guardActive.has(key)) return false;
    guardActive.add(key);
    const view = stack.slice(0, found.depth + 1);
    const outerTests = finalTests;
    const reading = evalExpr(object, 'final', view);
    const settled = reading === undefined ? undefined : settle(reading, view);
    finalTests = outerTests;
    guardActive.delete(key);
    let builtin: string | undefined;
    if (settled?.kind === 'builtin') builtin = settled.builtin;
    else if (settled?.kind === 'named' && settled.call === undefined && settled.path.length === 0) {
      builtin = settled.type;
    }
    if (builtin === undefined) return false;
    guardedBy.add(`${builtin}#${member}`);
    return true;
  };

  /** Decision 531: whether the form (b) call `guard` is known to be no predicate and no assertion. */
  const passedOver = (guard: GuardCall, stack: readonly LexicalScope[]): boolean => {
    if (mayEval) return false;
    return 'fn' in guard
      ? plainFunction(guard.fn, guard.call)
      : builtinMember(guard.object, guard.member, guard.call, stack);
  };

  /** Guard forms on reference `node`: false when one refuses it as `role`; form (c) on a final receiver is noted. */
  const guarded = (node: SyntaxNode, role: Role, stack: readonly LexicalScope[]): boolean => {
    const key = dottedKey(node);
    if (key === undefined) return true;
    let head = unwrapKinds(node, PAREN_KINDS);
    while (head.type === 'member_expression') {
      head = unwrapKinds(head.childForFieldName('object')!, PAREN_KINDS);
    }
    let names: ReadonlySet<string> | undefined;
    if (head.type === 'this' || homeOf(aliases, head) !== undefined) {
      const own = thisRegionOf(head);
      if (own === undefined) return false;
      narrowing ??= narrowingOf(root);
      const [, prop = '', ...deeper] = key.split('.');
      const [decl] = own.info.decls.get(prop) ?? [];
      const isWritable = decl !== undefined && decl.isReadonly !== true;
      // `instanceof T` gives a P declared T no other type.
      const type = deeper.length === 0 ? (decl?.fact?.declaredType ?? '') : '';
      const isOwnType = type !== '' && typeVisible(type, stack.length - 1, stack);
      const tests = [...(narrowing.get(spanKey(bare(node)))?.get(key) ?? [])]
        .filter((test) => !(isWritable && test.startsWith(HELD)))
        .map((test) => test.replace(HELD, ''))
        .filter((test) => !(isOwnType && test === INSTANCE_OF + type));
      if (tests.some((test) => !test.startsWith('.'))) return false;
      names = new Set(tests.map((test) => test.slice(1)));
    } else {
      const found = lookup(head.text, stack);
      const sets = found === undefined ? undefined : guardSets(found.scope);
      if (sets?.narrowed.has(key) === true) return false;
      for (const call of sets?.guardCalls.get(key) ?? []) {
        if (!passedOver(call, stack)) return false;
      }
      names = sets?.memberTested.get(key);
    }
    if (names === undefined || names.size === 0) return true;
    if (role === 'mid') return false;
    finalTests = [...names];
    return true;
  };

  /** `guarded`, with a refusal noted. */
  const passes = (node: SyntaxNode, role: Role, stack: readonly LexicalScope[]): boolean => {
    const isKept = guarded(node, role, stack);
    isNarrowed ||= !isKept;
    return isKept;
  };

  /** R1b: the reading of `this.P` in the region `of`, if P is one typed own property. */
  const thisReading = (propName: string, of: ThisRegion | undefined): Reading | undefined => {
    if (of === undefined) return undefined;
    const list = of.info.decls.get(propName);
    if (list?.length !== 1) return undefined;
    const decl = list[0]!;
    if (decl.kind === 'other' || decl.static !== of.isStatic || decl.fact === undefined) {
      return undefined;
    }
    const { ann, declaredType, builtin, typeArgs } = decl.fact;
    const { depth, typeParams } = of.info;
    if (ann !== undefined) {
      return { kind: 'ann', ann: { node: ann.node, nullable: false }, depth };
    }
    if (declaredType !== undefined) {
      const args = nameBound(declaredType, depth, scopes)
        ? undefined
        : typeArguments(
            typeArgs,
            (name) => !typeParams.has(name) && typeVisible(name, depth, scopes),
          );
      return { kind: 'named', type: declaredType, path: [], ...(args ? { args } : {}) };
    }
    return builtin === undefined ? undefined : { kind: 'builtin', builtin };
  };

  /** R1c Q1: T of `new T(..)` when no scope from here out to the module (exclusive) binds T. */
  const newReceiverType = (value: SyntaxNode): string | undefined => {
    const typeName = declaredTypeFromNewInit(value);
    if (typeName === undefined || moduleDeclaresTypeOnly(typeName)) return undefined;
    for (const scope of scopes.toReversed()) {
      if (scope.isModule) break;
      if (rebinds(scope, typeName)) return undefined;
    }
    return typeName;
  };

  /** The reading of a derived binding: its owner (or iterable) read in the binding's own scope. */
  const derivedReading = (
    name: string,
    binding: ValueBinding,
    derived: Derived,
    scope: LexicalScope,
    depth: number,
    stack: readonly LexicalScope[],
  ): Reading | undefined => {
    if (active.has(binding)) return undefined;
    const view = stack.slice(0, depth + 1);
    const reassigned = derived.decl !== 'const' && isReassignedIn(scope, name);
    const saved = region;
    region = scope.region;
    active.add(binding);
    let reading: Reading | undefined;
    if (derived.kind === 'element') {
      const source = reassigned ? undefined : evalExpr(derived.iterable, 'mid', view);
      reading = source === undefined ? undefined : elementOf(source, view);
    } else if ('ann' in derived.owner) {
      reading = {
        kind: 'ann',
        ann: { node: derived.owner.ann.node, nullable: false },
        depth,
      };
    } else if (!reassigned) {
      reading = evalExpr(derived.owner.init, 'mid', view);
    }
    if (derived.kind === 'key') {
      for (const key of derived.keys) {
        reading = reading === undefined ? undefined : stepInto(reading, key.name, view);
        if (reading !== undefined && key.dflt) reading = markSafe(reading);
      }
    }
    active.delete(binding);
    region = saved;
    return reading;
  };

  /** The reading of identifier `name` through its innermost binding. */
  const identReading = (name: string, stack: readonly LexicalScope[]): Reading | undefined => {
    const found = lookup(name, stack);
    if (found === undefined || found.binding.count !== 1) return undefined;
    const { scope, binding, depth } = found;
    const { derived, ann, declaredType, builtin, init, extraShadowNodes } = binding;
    if (derived !== undefined) return derivedReading(name, binding, derived, scope, depth, stack);
    if (ann !== undefined) {
      return {
        kind: 'ann',
        ann: { node: ann.node, nullable: false },
        depth,
        ...(extraShadowNodes !== undefined ? { shadows: extraShadowNodes } : {}),
      };
    }
    if (declaredType !== undefined) {
      if (!typeVisible(declaredType, depth, stack, extraShadowNodes, binding.fromNew)) {
        return undefined;
      }
      const args = nameBound(declaredType, depth, stack)
        ? undefined
        : typeArguments(binding.typeArgs, (arg) =>
            typeVisible(arg, depth, stack, extraShadowNodes),
          );
      return { kind: 'named', type: declaredType, path: [], ...(args ? { args } : {}) };
    }
    if (builtin !== undefined) return { kind: 'builtin', builtin };
    if (init === undefined) return undefined;
    // R1c form (A): X holds the result of call C; a `let` or `var` is never reassigned.
    if (init.kind !== 'const' && isReassignedIn(scope, name)) return undefined;
    const call = callSiteIdOf(init.call);
    if (call === undefined) return undefined;
    return { kind: 'named', call, path: [], ...(init.safe === true ? { safe: true } : {}) };
  };

  /** The reading of member access `E.P` (E a reference, a call, `new T` or `this`). */
  const memberReading = (
    node: SyntaxNode,
    role: Role,
    stack: readonly LexicalScope[],
  ): Reading | undefined => {
    const prop = node.childForFieldName('property')!;
    const object = node.childForFieldName('object')!;
    const own = thisRegionOf(object);
    const onThis = own !== undefined || unwrapKinds(object, PAREN_KINDS).type === 'this';
    // A private name is read on `this` only (`o.#s` on another object is no member step).
    if (
      prop.type !== 'property_identifier' &&
      !(onThis && prop.type === 'private_property_identifier')
    ) {
      return undefined;
    }
    if (!passes(node, role, stack)) return undefined;
    if (onThis) return thisReading(prop.text, own);
    let base = evalExpr(object, 'mid', stack);
    if (base !== undefined && node.childForFieldName('optional_chain') !== null) {
      base = markSafe(base);
    }
    return base === undefined ? undefined : stepInto(base, prop.text, stack);
  };

  /** The reading of receiver expression `raw`, parentheses and `!` removed (`!` makes it null-safe). */
  const evalExpr = (
    raw: SyntaxNode,
    role: Role,
    stack: readonly LexicalScope[],
  ): Reading | undefined => {
    let node = raw;
    let bang = false;
    while (PAREN_KINDS.has(node.type)) {
      if (node.type === 'non_null_expression') bang = true;
      node = firstNonComment(node)!;
    }
    let reading: Reading | undefined;
    // An ALIAS of a class's `this` is read as `this` is, whatever type it declares (BMO-269).
    if (role === 'final' && thisRegionOf(node) !== undefined) return undefined;
    if (node.type === 'identifier') {
      reading = passes(node, role, stack) ? identReading(node.text, stack) : undefined;
    } else if (node.type === 'member_expression') {
      reading = memberReading(node, role, stack);
    } else if (node.type === JSDOC_CAST) {
      const ann = declaredTypeFromAnnotation(node.childForFieldName('type')!, node)?.ann;
      reading =
        ann === undefined
          ? undefined
          : { kind: 'ann', ann: { node: ann.node, nullable: false }, depth: stack.length - 1 };
    } else if (node.type === 'call_expression') {
      const call = callSiteIdOf(node);
      reading = call === undefined ? undefined : { kind: 'named', call, path: [] };
    } else if (node.type === 'new_expression' && !isJsdoc) {
      const type = newReceiverType(node);
      reading = type === undefined ? undefined : { kind: 'named', type, path: [] };
    }
    return reading !== undefined && bang ? markSafe(reading) : reading;
  };

  /**
   * REAL (BMO-229 R1i, decision 420): the `this` forms of `RefSite.receiverType` for call callee
   * `callee` when R's own reading found nothing: inherited `this.N()` (receiverType C) and R1h's
   * inherited `this.P.N()` (receiverType C, receiverPath `[P]`, or `[P?]` under `?.`), in a non-static
   * region of a class C with a `typeBases` entry whose body declares nothing under N (or P). The
   * resolver's nearest-base walk (decision 419) answers both; a `!` asserts nothing a base declares, so
   * it adds no `?`.
   */
  const thisReceiverType = (callee: SyntaxNode, site: RefSite): AttachedReceiver | undefined => {
    if (site.computedReceiver === true) return undefined;
    const object = unwrapKinds(callee.childForFieldName('object')!, PAREN_KINDS);
    const isPath = site.nameParts.length === 3 && object.type === 'member_expression';
    const of = thisRegionOf(isPath ? object.childForFieldName('object')! : object);
    const typeName = of?.info.inheritsAs;
    if (of === undefined || typeName === undefined || of.isStatic) return undefined;
    const declared = (name: string): boolean => of.info.decls.has(name);
    const [head, first] = site.nameParts;
    if (head !== 'this' || first === undefined) return undefined;
    if (site.nameParts.length === 2) {
      return declared(first) ? undefined : { receiverType: typeName };
    }
    if (!isPath) return undefined;
    const prop = object.childForFieldName('property')!;
    if (prop.type !== 'property_identifier' || prop.text !== first) return undefined;
    if (declared(first)) return undefined;
    finalTests = [];
    if (!guarded(object, 'final', scopes)) return undefined;
    const safe = callee.childForFieldName('optional_chain') !== null;
    return {
      receiverType: typeName,
      receiverPath: [safe ? `${first}?` : first],
      ...testedFields(),
    };
  };

  /** The receiver fields of a call whose callee is member access `callee` (R's reading, settled). */
  const receiverOf = (callee: SyntaxNode): AttachedReceiver | undefined => {
    finalTests = [];
    isNarrowed = false;
    guardedBy = new Set();
    let reading = evalExpr(callee.childForFieldName('object')!, 'final', scopes);
    if (reading !== undefined && callee.childForFieldName('optional_chain') !== null) {
      reading = markSafe(reading);
    }
    const settled = reading === undefined ? undefined : settle(reading, scopes);
    if (settled === undefined) return undefined;
    if (settled.kind === 'ann') return undefined;
    const typeArgs = settled.args === undefined ? {} : { receiverTypeArgs: settled.args };
    if (settled.kind === 'builtin') {
      return { receiverBuiltin: settled.builtin, ...typeArgs, ...guardFields() };
    }
    const noPath = settled.path.length === 0;
    return {
      ...(noPath && settled.call === undefined ? typeArgs : {}),
      ...(noPath && settled.call !== undefined && settled.safe === true
        ? { receiverCallNullSafe: true as const }
        : {}),
      ...(settled.type !== undefined ? { receiverType: settled.type } : {}),
      ...(settled.call !== undefined ? { receiverCall: settled.call } : {}),
      ...(settled.call !== undefined && isClosedCall(settled.call)
        ? { receiverCallClosed: true as const }
        : {}),
      ...(settled.path.length > 0 ? { receiverPath: settled.path } : {}),
      ...testedFields(),
      ...guardFields(),
    };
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
      // Its value alone runs with the class's `this`. Its name and decorators run where the class
      // stands: `class` reads the names there, and a decorator is read with none.
      const value = node.childForFieldName('value');
      const own = region;
      region = undefined;
      visitChildren(node.namedChildren.filter((part) => part.startIndex !== value?.startIndex));
      region = own;
      if (value !== null) visit(value);
      return;
    }
    if (node.type === 'class_static_block') {
      const staticScope = newScope(node, false);
      const block = node.childForFieldName('body')!;
      collectDirectStatements(staticScope, block.namedChildren);
      collectHoistedVars(block.namedChildren, staticScope, []);
      pushVisit(staticScope, block.namedChildren);
      return;
    }
    const openScope = (): LexicalScope => {
      const scope = newScope(node, false);
      if (node.type === 'function_expression' || node.type === 'generator_function') {
        addValue(scope, identText(node.childForFieldName('name')));
      }
      addTypeParameters(scope, node);
      addFunctionParameters(scope, node);
      return scope;
    };
    // The parameters see one another, and nothing the body declares (ECMA-262 10.2.11). Their decorators
    // run outside the function.
    pushVisit(
      openScope(),
      (node.childForFieldName('parameters')?.namedChildren ?? []).flatMap((param) =>
        param.namedChildren.filter((part) => part.type !== 'decorator'),
      ),
    );
    const fnScope = openScope();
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
      const index = callSiteByPos.get(posKey(prop.startPosition.row, prop.startPosition.column));
      const site = index === undefined ? undefined : refSites[index];
      if (index !== undefined && site?.nameParts[site.nameParts.length - 1] === prop.text) {
        const object = node.childForFieldName('object')!;
        const isLiteral = !isJsdoc && site.computedReceiver === true;
        const literal = isLiteral ? literalBuiltin(object) : undefined;
        const inferred = (): AttachedReceiver | undefined => {
          if (!isJsdoc) return thisReceiverType(node, site);
          return isNarrowed ? { narrowed: true } : undefined;
        };
        const fields =
          literal === undefined ? (receiverOf(node) ?? inferred()) : { receiverBuiltin: literal };
        if (fields !== undefined) resolved.set(index, fields);
      }
      visitChildren(node.namedChildren);
      return;
    }

    switch (node.type) {
      case 'program': {
        const bindings = moduleBindings(node);
        imported = bindings.imported;
        pushVisit(bindings.scope, node.namedChildren);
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
        // A method, a field or a static block of a class declaration opens a `this` region (loop 13
        // decision 604). One elsewhere has none, nor has a method declaring a `this` parameter: its
        // `this` is that type (decision 420).
        const info = classInfos.get(node.startIndex);
        for (const child of node.namedChildren) {
          const own = declaresThisParam(child) ? undefined : thisPartsOf(child);
          if (info === undefined || own === undefined) {
            visit(child);
            continue;
          }
          const next = { info, isStatic: own.isStatic };
          regionOf.set(child.startIndex, next);
          withRegion(child, next);
        }
        return;
      }
      case 'statement_block':
      case 'switch_body':
      case 'for_statement':
      case 'for_in_statement': {
        const scope = newScope(node, false);
        bindScope(scope, node);
        pushVisit(scope, node.namedChildren);
        return;
      }
      case 'catch_clause': {
        const catchScope = newScope(node, false);
        bindScope(catchScope, node);
        pushVisit(catchScope, node.childForFieldName('body')!.namedChildren);
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const classScope = newScope(node, false);
        addTypeParameters(classScope, node);
        if (node.type !== 'class') registerClass(node, classScope);
        const saved = region;
        region = undefined;
        const named = newScope(node, false);
        addOwnClassName(named, node);
        scopes.push(named);
        const push = classScope.types.size > 0;
        if (push) scopes.push(classScope);
        visitChildren(node.namedChildren);
        if (push) scopes.pop();
        region = saved;
        visitChildren(computedNamesIn(node.childForFieldName('body')));
        scopes.pop();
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
  return resolved;
}

// ── Part 3: ExtractedFile.returnTypes ──

interface ReturnFact {
  readonly returnType?: string;
  readonly returnBuiltin?: BuiltinReceiver;
  readonly returnTypeArgs?: readonly TypeArgument[];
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
function returnFactOf(
  fn: SyntaxNode,
  scopes: readonly LexicalScope[],
  moduleBinds: (name: string) => boolean,
): ReturnFact {
  const annotation = fn.childForFieldName('return_type');
  if (annotation === null || annotation.type !== 'type_annotation') return {};
  const fact = declaredTypeFromAnnotation(annotation, fn);
  if (fact === undefined) return {};
  const own = makeScope(fn, false);
  addTypeParameters(own, fn);
  const bound = (name: string): boolean =>
    own.types.has(name) || scopes.some((scope) => scope.values.has(name) || scope.types.has(name));
  // Decision 533: the arguments of a built-in return, each read where the annotation is written.
  const args =
    fact.ann === undefined
      ? undefined
      : typeArguments(
          annotationArguments(fact.ann.node, (name) => bound(name) || moduleBinds(name)),
          (name) => !bound(name),
        );
  const withArgs = args === undefined ? {} : { returnTypeArgs: args };
  if (fact.builtin !== undefined) return { returnBuiltin: fact.builtin, ...withArgs };
  const typeName = fact.declaredType;
  if (typeName === undefined || bound(typeName)) return {};
  return { returnType: typeName, ...withArgs };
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
    // A function stored on a declared field has the field's SYMBOL, whose type the field declares.
    if (node.label === 'METHOD' && fqn?.endsWith('().') === true) {
      methodByRange.set(rangeKey(node.range), { id: node.id, fqn });
    }
  }
  if (methodByRange.size === 0) return undefined;

  const facts = new Map<string, ReturnFact>();
  const { scope: moduleScope, imported } = moduleBindings(root);
  const moduleBinds = (name: string): boolean =>
    imported.has(name) || moduleScope.values.has(name) || moduleScope.types.has(name);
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
      if (!facts.has(method.id)) facts.set(method.id, returnFactOf(fn, scopes, moduleBinds));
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
        addOwnClassName(scope, node);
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

// ── Part 4: ExtractedFile.typeBases (BMO-229 R1f) ──

/**
 * REAL (BMO-229 R1f, controller decision 419): `ExtractedFile.typeBases` for a TypeScript or TSX
 * tree (C-EXTRACT states the entries, `bases` and `complete`). Only the program's direct statements
 * are read (R1d's top-level rule): a base name is then written in module scope, where a
 * DefinitionLookup reader can find it in this file (decision 394). The TYPE_DECL is matched by range,
 * as `typeMembersOf` does (the export statement's range for an exported type). Returns `undefined`
 * when the file lists no entry.
 */
export function typeBasesOf(
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
): readonly TypeBases[] | undefined {
  const definesById = new Map<string, string>();
  for (const edge of edges) {
    if (edge.type === 'DEFINES' && edge.from.by === 'id' && edge.to.by === 'fqn') {
      definesById.set(edge.from.key, edge.to.key);
    }
  }
  const typeDeclFqnByRange = new Map<string, string>();
  for (const node of nodes) {
    const fqn = definesById.get(node.id);
    if (fqn !== undefined && node.label === 'TYPE_DECL') {
      typeDeclFqnByRange.set(rangeKey(node.range), fqn);
    }
  }

  const out: TypeBases[] = [];
  for (const stmt of root.namedChildren) {
    const decl = stmt.type === 'export_statement' ? stmt.childForFieldName('declaration') : stmt;
    if (decl === null) continue;
    const isInterface = decl.type === 'interface_declaration';
    if (
      !isInterface &&
      decl.type !== 'class_declaration' &&
      decl.type !== 'abstract_class_declaration'
    ) {
      continue;
    }
    const typeFqn = typeDeclFqnByRange.get(syntaxRangeKey(stmt));
    const heritage = extendsClauseOf(decl);
    if (typeFqn === undefined || heritage === undefined) continue;

    // A type parameter of the declaring type is no declaration a reader can find (`<T> extends T`).
    const typeParams = new Set<string>();
    for (const child of decl.childForFieldName('type_parameters')?.namedChildren ?? []) {
      const name = identText(child.childForFieldName('name'));
      if (name !== undefined) typeParams.add(name);
    }
    const bases: string[] = [];
    let complete = true;
    // A class base is a `value` expression whose type arguments are a sibling `type_arguments`
    // child; an interface base is a type, read through `generic_type`'s name. Anything else is not
    // a plain name.
    const written = heritage.namedChildren
      .filter((c) => c.type !== 'type_arguments' && c.type !== 'comment')
      .map((t) => (t.type === 'generic_type' ? t.childForFieldName('name') : t));
    for (const base of written) {
      const name = typeNameText(base);
      if (name === undefined || typeParams.has(name)) complete = false;
      else bases.push(name);
    }
    out.push({ typeFqn, bases, complete });
  }
  return out.length === 0 ? undefined : out;
}
