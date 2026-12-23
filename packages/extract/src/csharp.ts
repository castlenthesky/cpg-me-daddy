// The C# adapter (loop 13 decision 630, U12.2.1, sprints NET-2a and NET-2b): what a .cs file declares. Its
// namespaces name what they hold, its types are TYPE_DECLs, its methods, constructors, operators, written
// accessors, local functions, lambdas and anonymous methods METHODs (csharp-functions.ts finds the last three),
// its fields, properties, events and enum members MEMBERs. Calls, imports and bases are U12.2.2's:
// `unextracted` says so on every FILE. The rules are the C# specification's (ECMA-334, and the csharplang
// proposals since); its Annex D.4.2 gives the names overloads are told apart by.

import type { SymbolDescriptor, WorkspacePath } from '@cpg/model';
import type {
  ContainerKind,
  CoverageManifest,
  DeclarationInfo,
  HeldMethod,
  LanguageAdapter,
  MemberInfo,
  MethodInfo,
  NameFrame,
  NestedDeclaration,
  ParameterProperty,
  ParamInfo,
  SyntaxNode,
  SyntaxPoint,
  TypeDeclInfo,
  TypeDeclKind,
} from './contract';
import { declaredNotEmitted, emits, gap, notMine } from './coverage-helpers';
import { childOf, type FoundFunction, functionsIn, nameOf } from './csharp-functions';
import { bodyHash } from './body-hash';
import { damageOf } from './syntax-error';
import { EXTRACT_CONTRACT_VERSION } from './version';

const TYPE_KINDS: ReadonlyMap<string, TypeDeclKind> = new Map([
  ['class_declaration', 'class'],
  ['struct_declaration', 'struct'],
  ['interface_declaration', 'interface'],
  ['record_declaration', 'record'],
  ['enum_declaration', 'enum'],
  ['delegate_declaration', 'delegate'],
  ['union_declaration', 'union'],
]);

/** A declaration's names and accessibility, as each of its nodes takes them. */
interface Access {
  readonly visibility?: string;
  readonly exported: boolean;
}

const errorsIn = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter((child) => child.type === 'ERROR');

/** The modifiers of `node`, in source order. */
const modifiersOf = (node: SyntaxNode): readonly string[] =>
  node.namedChildren.filter((child) => child.type === 'modifier').map((child) => child.text);

/** `node`'s text from `from` on, comments and line breaks out, for a person to read. */
function written(node: SyntaxNode, from = node.startIndex): string {
  let text = '';
  let at = from;
  const cut = (within: SyntaxNode): void => {
    for (const child of within.namedChildren) {
      if (child.endIndex <= at) continue;
      if (child.type === 'comment') {
        text += `${node.text.slice(at - node.startIndex, child.startIndex - node.startIndex)} `;
        at = child.endIndex;
      } else cut(child);
    }
  };
  if (/\/[/*]/.test(node.text)) cut(node);
  text += node.text.slice(at - node.startIndex);
  return text.replaceAll('\u0000', '').replaceAll(/\s+/g, ' ').trim();
}

/** The text of `node` before `before` that no named child of it holds: its keywords and symbols. */
function keywordsBefore(node: SyntaxNode, before: SyntaxNode | null): readonly string[] {
  const end = before?.startIndex ?? node.endIndex;
  let text = '';
  let at = node.startIndex;
  for (const child of node.namedChildren) {
    if (child.startIndex >= end) break;
    text += `${node.text.slice(at - node.startIndex, child.startIndex - node.startIndex)} `;
    at = child.endIndex;
  }
  text += node.text.slice(at - node.startIndex, Math.max(at, end) - node.startIndex);
  return text.split(/\s+/).filter((word) => word !== '');
}

/**
 * A type as its name in an id: as written, with no whitespace, comment, `@` or tuple element name
 * (D.4.2). `T?` is `Nullable<T>` when `T` is one of `valued`, the method's type parameters that stand for
 * a value type: for any other `T` the `?` is an annotation, so a class can declare both (15.2.5).
 */
function typeName(node: SyntaxNode, valued: ReadonlySet<string>): string {
  if (!/[\s@/(?]/.test(node.text)) return node.text;
  if (node.type === 'tuple_element') {
    const type = node.childForFieldName('type');
    return type === null ? '' : typeName(type, valued);
  }
  const [inner] = node.namedChildren;
  if (node.type === 'nullable_type' && inner !== undefined && valued.has(inner.text)) {
    return `Nullable<${inner.text}>`;
  }
  let text = '';
  let at = node.startIndex;
  const textTo = (end: number): string =>
    node.text.slice(at - node.startIndex, end - node.startIndex);
  for (const child of node.namedChildren) {
    text += textTo(child.startIndex);
    if (child.type !== 'comment') text += typeName(child, valued);
    at = child.endIndex;
  }
  return (text + textTo(node.endIndex)).replaceAll(/[\s@]/g, '');
}

/** The `<,>` of a declaration with type parameters, as `typeof(Map<,>)` writes it; `''` with none. */
function arityOf(node: SyntaxNode): string {
  const count = typeParametersOf(node).length;
  return count === 0 ? '' : `<${','.repeat(count - 1)}>`;
}

const typeParametersOf = (node: SyntaxNode): readonly SyntaxNode[] =>
  childOf(node, 'type_parameter_list')?.namedChildren.filter(
    (child) => child.type === 'type_parameter',
  ) ?? [];

/**
 * The type parameters of `node` whose `T?` is `Nullable<T>`: those it constrains with `struct` or `unmanaged`
 * (15.2.5), and in an override or an explicit implementation, which inherits its constraints, those it says
 * nothing of (C# 9, unconstrained type parameter annotations).
 */
function valueTypesOf(node: SyntaxNode): ReadonlySet<string> {
  const isInherited =
    modifiersOf(node).includes('override') ||
    childOf(node, 'explicit_interface_specifier') !== undefined;
  const clauses = new Map(
    node.namedChildren
      .filter((child) => child.type === 'type_parameter_constraints_clause')
      .map(({ namedChildren: [name, ...parts] }) => [name?.text, parts.map((part) => part.text)]),
  );
  return new Set(
    typeParametersOf(node)
      .map((parameter) => parameter.childForFieldName('name')?.text ?? '')
      .filter((name) => {
        const parts = clauses.get(name);
        if (parts === undefined) return isInherited;
        return parts.includes('struct') || parts.includes('unmanaged');
      }),
  );
}

/** The point `offset` code units into `node`. */
function pointIn(node: SyntaxNode, offset: number): SyntaxPoint {
  const lines = node.text.slice(0, offset).split('\n');
  const column = lines.at(-1)?.length ?? 0;
  const { row, column: start } = node.startPosition;
  return lines.length === 1
    ? { row, column: start + column }
    : { row: row + lines.length - 1, column };
}

/**
 * The parameters of `list` in source order. The grammar gives a `params` array no node of its own, its
 * parts being the list's, so it stands here as a node from its attributes or `params` to its name.
 */
function parametersIn(list: SyntaxNode | null | undefined): readonly SyntaxNode[] {
  if (list === null || list === undefined) return [];
  const parameters = list.namedChildren.filter((child) => child.type === 'parameter');
  const type = list.childForFieldName('type');
  const name = list.childForFieldName('name');
  if (type === null || name === null) return parameters;
  const parts = list.namedChildren.filter(
    (child) =>
      child.type === 'attribute_list' ||
      (child.type === 'comment' && child.endIndex <= type.startIndex),
  );
  const before = list.text.slice(0, type.startIndex - list.startIndex);
  const first = parts.find((part) => part.type === 'attribute_list');
  const start = first?.startIndex ?? list.startIndex + before.lastIndexOf('params');
  const array: SyntaxNode = {
    type: 'parameter',
    startPosition: pointIn(list, start - list.startIndex),
    endPosition: name.endPosition,
    startIndex: start,
    endIndex: name.endIndex,
    namedChildren: [...parts.filter((part) => part.startIndex >= start), type, name],
    childForFieldName: (field) => (field === 'type' ? type : field === 'name' ? name : null),
    text: list.text.slice(start - list.startIndex, name.endIndex - list.startIndex),
  };
  return [...parameters, array].toSorted((a, b) => a.startIndex - b.startIndex);
}

/** A parameter's type; the grammar puts the `scoped` of `scoped Span<int> s` inside it, and a lambda's `ref`. */
function typeOf(parameter: SyntaxNode): SyntaxNode | null {
  const type = parameter.childForFieldName('type');
  if (type?.type === 'ref_type') return type.childForFieldName('type');
  return type?.type === 'scoped_type' ? (type.namedChildren[0] ?? null) : type;
}

/** A parameter list as a METHOD has it: its PARAMs, its part of an id, its part of a signature. */
interface Parameters {
  readonly params: readonly ParamInfo[];
  /** How many the list has, one with a MISSING name included. */
  readonly count: number;
  readonly names: string;
  readonly written: string;
}

/**
 * Whether a parameter of `list` has no type: C# has none outside a lambda but `__arglist`, so what the grammar
 * read as a declaration is no such one (`return (a, b);` as a constructor).
 */
const isUntyped = (list: SyntaxNode | null | undefined): boolean =>
  parametersIn(list).some((node) => typeOf(node) === null && node.text !== '__arglist');

function readParameters(
  list: SyntaxNode | null | undefined,
  valued: ReadonlySet<string> = new Set(),
): Parameters {
  const params: ParamInfo[] = [];
  const names: string[] = [];
  const texts: string[] = [];
  for (const [ordinal, node] of parametersIn(list).entries()) {
    const type = typeOf(node);
    const nameNode = node.childForFieldName('name');
    const isByReference = modifiersOf(node).some((word) => /^(?:ref|out|in)$/.test(word));
    names.push(`${type === null ? node.text : typeName(type, valued)}${isByReference ? '@' : ''}`);
    const attributes = node.namedChildren.findLast((child) => child.type === 'attribute_list');
    texts.push(written(node, attributes?.endIndex));
    const name = nameOf(nameNode);
    if (name === undefined) continue;
    const value = node.namedChildren.findLast(
      (child) => child.type !== 'comment' && child.startIndex >= (nameNode?.endIndex ?? 0),
    );
    params.push({
      name,
      node,
      ordinal,
      ...(type === null ? {} : { typeText: written(type) }),
      ...(value === undefined ? {} : { defaultText: written(value) }),
    });
  }
  return {
    params,
    count: names.length,
    names: names.length === 0 ? '' : `(${names.join(',')})`,
    written: `(${texts.join(', ')})`,
  };
}

/**
 * The accessibility `node` declares, or `standard` when it writes none (7.5.2): `private` in a class, struct,
 * record or union, `public` in an interface. An explicit interface implementation has none (18.6.2): the
 * interface decides who calls it. What is not private can be used from another file.
 */
function accessOf(node: SyntaxNode, standard: string): Access {
  if (childOf(node, 'explicit_interface_specifier') !== undefined) return { exported: true };
  const words = new Set(modifiersOf(node));
  const own = ['private', 'protected', 'internal', 'public'].filter((word) => words.has(word));
  const visibility = own.length === 0 ? standard : own.join(' ');
  return { visibility, exported: visibility !== 'private' && !words.has('file') };
}

/** A static constructor's or a finalizer's: neither takes a modifier, in an interface too (7.5.2). */
const PRIVATE: Access = { visibility: 'private', exported: false };

const standardIn = (container: TypeDeclKind | undefined): string =>
  container === 'interface' ? 'public' : 'private';

/**
 * Whether the function `node` gives a value, so that its `=> e` stands for `{ return e; }`, not `{ e; }` (15.6.11):
 * not a `void` one, nor an async one whose task has no result. A lambda that writes no type is read as giving one.
 */
function givesValue(node: SyntaxNode, kind: MethodInfo['kind'], isAsync: boolean): boolean {
  if (kind === 'getter') return true;
  const type = (node.childForFieldName('returns') ?? node.childForFieldName('type'))?.text;
  if (type === undefined) return kind === 'lambda' || kind === 'lambda_named';
  return type !== 'void' && !(isAsync && /(?:^|\.)(?:Value)?Task$/.test(type));
}

/** What a METHOD takes from its node, whatever declares it. */
function methodOf(
  node: SyntaxNode,
  parts: Pick<MethodInfo, 'name' | 'kind' | 'signature'> & {
    readonly nameNode?: SyntaxNode | null | undefined;
    readonly segment: string;
    readonly params: readonly ParamInfo[];
    readonly access: Access;
  },
  body = node.childForFieldName('body'),
): MethodInfo {
  const { nameNode, access, ...rest } = parts;
  const isAsync = modifiersOf(node).includes('async');
  const hash =
    body === null
      ? undefined
      : bodyHash({
          family: 'csharp',
          async: isAsync,
          generator: false,
          params: rest.params,
          body,
          givesValue: givesValue(node, rest.kind, isAsync),
        });
  return {
    declares: 'METHOD',
    ...rest,
    ...(nameNode === null || nameNode === undefined ? {} : { nameNode }),
    ...access,
    async: isAsync,
    ...(body === null ? { bodiless: true } : { body }),
    ...(body === null || body.type === 'block' ? {} : { expressionBody: true }),
    ...(hash === undefined ? {} : { bodyHash: hash }),
  };
}

/** The interface an explicit implementation names, with its dot (`IFoo<int>.`); `''` for no such one. */
function interfaceOf(node: SyntaxNode): string {
  const named = childOf(node, 'explicit_interface_specifier');
  return named === undefined ? '' : typeName(named, new Set());
}

const BINARY: ReadonlyMap<string, string> = new Map([
  ['+', 'Addition'],
  ['-', 'Subtraction'],
  ['*', 'Multiply'],
  ['/', 'Division'],
  ['%', 'Modulus'],
  ['&', 'BitwiseAnd'],
  ['|', 'BitwiseOr'],
  ['^', 'ExclusiveOr'],
  ['<<', 'LeftShift'],
  ['>>', 'RightShift'],
  ['>>>', 'UnsignedRightShift'],
  ['==', 'Equality'],
  ['!=', 'Inequality'],
  ['<', 'LessThan'],
  ['>', 'GreaterThan'],
  ['<=', 'LessThanOrEqual'],
  ['>=', 'GreaterThanOrEqual'],
]);
const UNARY: ReadonlyMap<string, string> = new Map([
  ['+', 'UnaryPlus'],
  ['-', 'UnaryNegation'],
  ['!', 'LogicalNot'],
  ['~', 'OnesComplement'],
  ['++', 'Increment'],
  ['--', 'Decrement'],
  ['true', 'True'],
  ['false', 'False'],
]);

/**
 * The name of the method an operator declares (ECMA-335 I.10.3, and the C# 11 and 14 proposals): `+` with
 * two parameters is `op_Addition`, with one `op_UnaryPlus`; `+=` and an instance `++` assign.
 */
function operatorName(symbol: string, count: number, isChecked: boolean): string | undefined {
  const step = count === 0 ? UNARY.get(symbol) : undefined;
  const compound = symbol === '*=' ? 'Multiplication' : BINARY.get(symbol.slice(0, -1));
  const name =
    step !== undefined
      ? `${step}Assignment`
      : ((count === 1 ? UNARY.get(symbol) : BINARY.get(symbol)) ??
        (compound === undefined ? undefined : `${compound}Assignment`));
  return name === undefined ? undefined : `op_${isChecked ? 'Checked' : ''}${name}`;
}

const METHOD_NODES: ReadonlySet<string> = new Set([
  'method_declaration',
  'constructor_declaration',
  'destructor_declaration',
  'operator_declaration',
  'conversion_operator_declaration',
]);

/** What declares a MEMBER of a type, an enum's own apart. */
const MEMBER_NODES: ReadonlySet<string> = new Set([
  'field_declaration',
  'property_declaration',
  'indexer_declaration',
  'event_declaration',
  'event_field_declaration',
]);

/** The METHOD one of METHOD_NODES declares. */
function classifyMethod(
  node: SyntaxNode,
  container: TypeDeclKind | undefined,
): MethodInfo | undefined {
  const nameNode = node.childForFieldName('name');
  const list = node.childForFieldName('parameters');
  if (isUntyped(list)) return undefined;
  const parameters = readParameters(list, valueTypesOf(node));
  const { params, names } = parameters;
  const access = accessOf(node, standardIn(container));
  const returns = node.childForFieldName('returns') ?? node.childForFieldName('type');
  const ofInterface = interfaceOf(node);
  const signed = (name: string, typeParameters = ''): string =>
    `${ofInterface}${name}${typeParameters}${parameters.written}${returns === null ? '' : `: ${written(returns)}`}`;
  const name = nameOf(nameNode);
  switch (node.type) {
    case 'method_declaration': {
      if (name === undefined) return undefined;
      const generic = childOf(node, 'type_parameter_list');
      return methodOf(node, {
        name,
        nameNode,
        kind: 'method',
        segment: `${ofInterface}${name}${arityOf(node)}${names}`,
        signature: signed(name, generic === undefined ? '' : written(generic)),
        params,
        access,
      });
    }
    case 'constructor_declaration': {
      if (name === undefined) return undefined;
      const isStatic = modifiersOf(node).includes('static');
      const initializer = childOf(node, 'constructor_initializer');
      const own = methodOf(node, {
        name,
        nameNode,
        kind: 'constructor',
        segment: isStatic ? '#cctor' : `#ctor${names}`,
        signature: signed(name),
        params,
        access: isStatic ? PRIVATE : access,
      });
      return initializer === undefined ? own : { ...own, initializer };
    }
    case 'destructor_declaration':
      if (name === undefined) return undefined;
      return methodOf(node, {
        name: `~${name}`,
        nameNode,
        kind: 'method',
        segment: 'Finalize',
        signature: `~${name}()`,
        params: [],
        access: PRIVATE,
      });
    case 'operator_declaration': {
      const symbol = node.childForFieldName('operator');
      const isChecked = keywordsBefore(node, symbol).includes('checked');
      const method = operatorName(symbol?.text ?? '', parameters.count, isChecked);
      if (method === undefined) return undefined;
      return methodOf(node, {
        name: method,
        nameNode: symbol,
        kind: 'method',
        segment: `${ofInterface}${method}${names}`,
        signature: signed(method),
        params,
        access,
      });
    }
    case 'conversion_operator_declaration': {
      if (returns === null) return undefined;
      const words = keywordsBefore(node, returns);
      const way = words.includes('implicit') ? 'Implicit' : 'Explicit';
      const method = `op_${words.includes('checked') ? 'Checked' : ''}${way}`;
      return methodOf(node, {
        name: method,
        kind: 'method',
        segment: `${ofInterface}${method}${names}~${typeName(returns, new Set())}`,
        signature: signed(method),
        params,
        access,
      });
    }
    default:
      return undefined;
  }
}

/** What an accessor's keyword names its method (15.3.10): `init` sets. */
const ACCESSORS: ReadonlyMap<string, readonly [string, MethodInfo['kind']]> = new Map([
  ['get', ['get', 'getter']],
  ['set', ['set', 'setter']],
  ['init', ['set', 'setter']],
  ['add', ['add', 'method']],
  ['remove', ['remove', 'method']],
]);

/**
 * The accessors of `node` that have a body, `=> e` being a getter's. `get;` runs no code of the file's, so
 * the property's MEMBER stands for it.
 */
function accessorsOf(
  node: SyntaxNode,
  name: string,
  access: Access,
  parameters: Parameters,
): readonly HeldMethod[] {
  const type = node.childForFieldName('type');
  const ofInterface = interfaceOf(node);
  const held = (at: SyntaxNode, keyword: SyntaxNode | null, body: SyntaxNode): HeldMethod[] => {
    const [prefix, kind] = ACCESSORS.get(keyword?.text ?? 'get') ?? [];
    if (prefix === undefined || kind === undefined) return [];
    const method = `${prefix}_${name}`;
    const returns = kind === 'getter' && type !== null ? written(type) : 'void';
    const parts = {
      name: method,
      nameNode: keyword,
      kind,
      segment: `${ofInterface}${method}${parameters.names}`,
      signature: `${ofInterface}${method}${parameters.written}: ${returns}`,
      params: parameters.params,
      // An accessor's own modifier narrows its property's accessibility (15.7.3).
      access: access.visibility === undefined ? access : accessOf(at, access.visibility),
    };
    return [{ node: at, info: methodOf(at, parts, body) }];
  };
  const value = node.childForFieldName('value');
  if (value?.type === 'arrow_expression_clause') return held(value, null, value);
  return (node.childForFieldName('accessors')?.namedChildren ?? []).flatMap((at) => {
    const body = at.type === 'accessor_declaration' ? at.childForFieldName('body') : null;
    return body === null ? [] : held(at, at.childForFieldName('name'), body);
  });
}

/** The MEMBER a property, indexer, event, field or enum member declares. */
function classifyMember(
  node: SyntaxNode,
  container: TypeDeclKind | undefined,
): MemberInfo | undefined {
  const access = accessOf(node, standardIn(container));
  switch (node.type) {
    case 'property_declaration':
    case 'event_declaration': {
      const nameNode = node.childForFieldName('name');
      const name = nameOf(nameNode);
      const type = node.childForFieldName('type');
      if (name === undefined || nameNode === null) return undefined;
      const accessors = accessorsOf(node, name, access, readParameters(null));
      return {
        declares: 'MEMBER',
        name,
        nameNode,
        segment: `${interfaceOf(node)}${name}`,
        ...(type === null ? {} : { typeText: written(type) }),
        ...access,
        ...(accessors.length > 0 ? { accessors } : {}),
      };
    }
    case 'indexer_declaration': {
      const parameters = readParameters(node.childForFieldName('parameters'));
      const type = node.childForFieldName('type');
      const accessors = accessorsOf(node, 'Item', access, parameters);
      return {
        declares: 'MEMBER',
        name: 'this[]',
        segment: `${interfaceOf(node)}this[${parameters.names.slice(1, -1)}]`,
        ...(type === null ? {} : { typeText: written(type) }),
        ...access,
        ...(accessors.length > 0 ? { accessors } : {}),
      };
    }
    case 'field_declaration':
    case 'event_field_declaration': {
      const declaration = childOf(node, 'variable_declaration');
      const type = declaration?.childForFieldName('type') ?? null;
      const [first, ...more] = (declaration?.namedChildren ?? []).flatMap((child) => {
        const nameNode = child.childForFieldName('name');
        const name = child.type === 'variable_declarator' ? nameOf(nameNode) : undefined;
        return name === undefined || nameNode === null ? [] : [{ name, nameNode }];
      });
      if (first === undefined) return undefined;
      return {
        declares: 'MEMBER',
        ...first,
        ...(type === null ? {} : { typeText: written(type) }),
        ...access,
        ...(more.length > 0
          ? {
              moreNames: more.map(({ name }) => name),
              moreNameNodes: more.map(({ nameNode }) => nameNode),
            }
          : {}),
      };
    }
    case 'enum_member_declaration': {
      const nameNode = node.childForFieldName('name');
      const name = nameOf(nameNode);
      if (name === undefined || nameNode === null) return undefined;
      return { declares: 'MEMBER', name, nameNode, visibility: 'public', exported: true };
    }
    default:
      return undefined;
  }
}

/** The names the body of a record declares as properties and fields of its own. */
function propertyNamesIn(body: SyntaxNode | null): ReadonlySet<string> {
  return new Set(
    (body?.namedChildren ?? []).flatMap((child) => {
      if (child.type !== 'property_declaration' && child.type !== 'field_declaration') return [];
      const member = classifyMember(child, 'record');
      if (member === undefined || interfaceOf(child) !== '') return [];
      return [member.name, ...(member.moreNames ?? [])];
    }),
  );
}

/** The property each parameter of a record declares, but for a name its body declares itself (C# 9). */
function recordProperties(
  params: readonly ParamInfo[],
  body: SyntaxNode | null,
): readonly ParameterProperty[] {
  const own = propertyNamesIn(body);
  return params
    .filter(({ name }) => !own.has(name))
    .map(({ name, node, typeText }) => {
      const nameNode = node.childForFieldName('name');
      return {
        node,
        info: {
          declares: 'MEMBER',
          name,
          ...(nameNode === null ? {} : { nameNode }),
          ...(typeText === undefined ? {} : { typeText }),
          visibility: 'public',
          exported: true,
        },
      };
    });
}

/** The METHOD a type's header declares: a primary constructor (C# 9 and 12), or a delegate's `Invoke` (20.1). */
function headerMethodOf(
  node: SyntaxNode,
  kind: TypeDeclKind,
  name: string,
): HeldMethod | undefined {
  const list = childOf(node, 'parameter_list');
  if (list === undefined || isUntyped(list)) return undefined;
  const { params, names, written: text } = readParameters(list);
  const access: Access = { visibility: 'public', exported: true };
  if (kind === 'delegate') {
    const type = node.childForFieldName('type');
    const signature = `Invoke${text}${type === null ? '' : `: ${written(type)}`}`;
    const segment = `Invoke${names}`;
    return {
      node,
      info: methodOf(node, { name: 'Invoke', kind: 'method', segment, signature, params, access }),
    };
  }
  const segment = `#ctor${names}`;
  const signature = `${name}${text}`;
  // The compiler makes an abstract type's protected, as only a derived type can call it.
  const visibility = modifiersOf(node).includes('abstract') ? 'protected' : 'public';
  const own = methodOf(list, {
    name,
    kind: 'constructor',
    segment,
    signature,
    params,
    access: { ...access, visibility },
  });
  const initializer = childOf(node, 'base_list');
  const properties =
    kind === 'record' ? recordProperties(params, node.childForFieldName('body')) : [];
  return {
    node: list,
    info: {
      ...own,
      ...(initializer === undefined ? {} : { initializer }),
      ...(properties.length > 0 ? { parameterProperties: properties } : {}),
    },
  };
}

function classifyType(
  node: SyntaxNode,
  kind: TypeDeclKind,
  standard: string,
): TypeDeclInfo | undefined {
  const nameNode = node.childForFieldName('name');
  const name = nameOf(nameNode);
  if (name === undefined || nameNode === null) return undefined;
  const errors = errorsIn(node);
  const header = headerMethodOf(node, kind, name);
  // `enum E : byte` names what its values are stored as, no base (19.3).
  const hasBases = kind !== 'enum' && childOf(node, 'base_list') !== undefined;
  return {
    declares: 'TYPE_DECL',
    name,
    nameNode,
    segment: `${name}${arityOf(node)}`,
    kind,
    exported: accessOf(node, standard).exported,
    structural: false,
    body: node.childForFieldName('body') ?? undefined,
    ...(hasBases || errors.length > 0 ? { basesComplete: false } : {}),
    ...(errors.length > 0 ? { headerErrors: errors } : {}),
    ...(header === undefined ? {} : { headerMethods: [header] }),
  };
}

/**
 * What a child of the compilation unit, of a namespace or of a type declares. The first two hold types alone
 * (14.6), so a method that damage left outside its class is declared nowhere: FILE.syntax_error names the file.
 */
function classify(
  node: SyntaxNode,
  container: ContainerKind,
  containerType?: TypeDeclKind,
): DeclarationInfo | undefined {
  if (container === 'METHOD') return undefined;
  const kind = TYPE_KINDS.get(node.type);
  if (kind !== undefined) {
    return classifyType(
      node,
      kind,
      container === 'MODULE' ? 'internal' : standardIn(containerType),
    );
  }
  if (container === 'MODULE') return undefined;
  const info = METHOD_NODES.has(node.type)
    ? classifyMethod(node, containerType)
    : classifyMember(node, containerType);
  const errors = errorsIn(node);
  return info === undefined || errors.length === 0 ? info : { ...info, syntaxErrors: errors };
}

/** What a function that stands in a body or an initial value can be used from: its own file alone. */
const LOCAL: Access = { exported: false };

/** Whether C# has such a local function (13.6.4). One that is `public` is a method, its class broken open. */
const isLocalFunction = (node: SyntaxNode): boolean =>
  !isUntyped(node.childForFieldName('parameters')) &&
  modifiersOf(node).every((word) => /^(?:async|extern|static|unsafe)$/.test(word));

/** The parameters of a lambda with no list of its own in the grammar: `x => x`, and C# 14's `(ref x, out y) => x`. */
function bareParameters(lambda: SyntaxNode): Pick<Parameters, 'params' | 'written'> {
  const params: ParamInfo[] = [];
  const texts: string[] = [];
  let modifiers = '';
  for (const node of lambda.namedChildren) {
    const name = node.type === 'implicit_parameter' ? nameOf(node) : undefined;
    if (name !== undefined) {
      params.push({ name, node, ordinal: params.length });
      texts.push(`${modifiers}${name}`);
      modifiers = '';
    } else if (node.type === 'modifier' && !/^(?:async|static)$/.test(node.text)) {
      modifiers += `${node.text} `;
    }
  }
  return { params, written: `(${texts.join(', ')})` };
}

/** The METHOD a function in a body or an initial value is; undefined for what C# has no such function of. */
function classifyFunction(found: FoundFunction): MethodInfo | undefined {
  const { node, kind, name, nameNode, segment = name } = found;
  const list = node.childForFieldName('parameters');
  if (kind === 'function') {
    if (!isLocalFunction(node) || errorsIn(node).length > 0) return undefined;
    const { params, names, written: text } = readParameters(list, valueTypesOf(node));
    const generic = childOf(node, 'type_parameter_list');
    const type = node.childForFieldName('type');
    return methodOf(node, {
      name,
      nameNode,
      kind,
      segment: `${name}${arityOf(node)}${names}`,
      signature: `${name}${generic === undefined ? '' : written(generic)}${text}${type === null ? '' : `: ${written(type)}`}`,
      params,
      access: LOCAL,
    });
  }
  const { params, written: text } =
    list?.type === 'parameter_list' ? readParameters(list) : bareParameters(node);
  const type = node.childForFieldName('type');
  // `delegate { }` takes whatever parameters its type has (12.19.1), so it says none.
  const signature = `${name}${list === null ? '' : text}${type === null ? '' : `: ${written(type)}`}`;
  const body = node.childForFieldName('body') ?? childOf(node, 'block') ?? null;
  return methodOf(node, { name, nameNode, kind, segment, signature, params, access: LOCAL }, body);
}

/** The functions under `root` as METHODs: `LanguageAdapter.nestedDeclarations`. */
const nestedDeclarations = (root: SyntaxNode): readonly NestedDeclaration[] =>
  functionsIn(root, interfaceOf(root)).flatMap((found) => {
    const { node, kind, anchor, returned, bindsName } = found;
    const info = classifyFunction(found);
    if (info === undefined) return [];
    const hasSymbol = kind === 'function' || bindsName === true;
    const method: MethodInfo = hasSymbol ? info : { ...info, inline: true };
    return [{ node, inline: { anchor, method, ...(returned === true ? { returned } : {}) } }];
  });

const FRAME_BODIES: ReadonlySet<string> = new Set(['declaration_list', 'extension_body']);

/** What `node`, a compilation unit, a namespace or an `extension` block, holds. */
const heldBy = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.flatMap((child) =>
    FRAME_BODIES.has(child.type) ? child.namedChildren : [child],
  );

const isNamespace = (node: SyntaxNode): boolean =>
  /^(?:file_scoped_)?namespace_declaration$/.test(node.type);

/**
 * Whether a type of the file lost its braces to an ERROR of the unit or of a namespace. What the type holds
 * then stands beside it, its nested types as types of the namespace. Up to the first damage every brace is
 * read, so a type that starts there stands where the tree has it; one after it is not declared (`forFile`).
 */
const isSpilled = (node: SyntaxNode): boolean =>
  heldBy(node).some(
    (child) =>
      (child.type === 'ERROR' && /[{}]/.test(child.text)) ||
      (isNamespace(child) && isSpilled(child)),
  );

/** The frame of what is declared nowhere: neither is what stands in it. */
const NOTHING: NameFrame = { descriptors: [], children: [] };

const isTypeOrMember = (node: SyntaxNode): boolean =>
  TYPE_KINDS.has(node.type) || METHOD_NODES.has(node.type) || MEMBER_NODES.has(node.type);

/** The namespace or `extension` block `node` is: what it holds is named after it (14.2; C# 14 extensions). */
function nameFrame(node: SyntaxNode, container: ContainerKind): NameFrame | undefined {
  let descriptors: readonly SymbolDescriptor[] = [];
  if (container === 'MODULE' && isTypeOrMember(node)) return NOTHING;
  if (container === 'MODULE' && isNamespace(node)) {
    const name = node.childForFieldName('name');
    const parts = name === null ? [] : typeName(name, new Set()).split('.');
    descriptors = parts
      .filter((part) => part !== '')
      .map((part) => ({ kind: 'namespace', name: part }));
  } else if (container === 'TYPE_DECL' && node.type === 'extension_declaration') {
    const receiver = childOf(node, 'receiver_parameter')?.childForFieldName('type') ?? null;
    const type = receiver === null ? '' : typeName(receiver, valueTypesOf(node));
    descriptors = [{ kind: 'type', name: `extension${arityOf(node)}(${type})` }];
  } else return undefined;
  return { descriptors, children: heldBy(node) };
}

/**
 * Where the first `#elif` or `#else` of `token` with code after it stands: the grammar keeps every branch after
 * the first as one token. A line that is no directive and no `//` comment is code.
 */
function unreadIn(token: SyntaxNode): SyntaxPoint | undefined {
  const lines = token.text.split('\n');
  const { row, column } = token.startPosition;
  let branch = 0;
  let depth = 0;
  for (const [i, line] of lines.entries()) {
    const directive = /^\s*#\s*(\w+)/.exec(line)?.[1];
    if (directive === 'if') depth += 1;
    else if (directive === 'endif') depth -= 1;
    else if (depth === 0 && (directive === 'elif' || directive === 'else')) branch = i;
    else if (directive === undefined && !/^\s*(?:\/\/|$)/.test(line)) {
      const start = lines[branch]?.indexOf('#') ?? 0;
      return branch === 0 ? { row, column } : { row: row + branch, column: start };
    }
  }
  return undefined;
}

/** The first branch of an `#if` that is not read: what it declares is missing, and no ERROR says so. */
function unreadBranchAt(root: SyntaxNode): SyntaxPoint | undefined {
  if (!/#[ \t]*el(?:if|se)/.test(root.text)) return undefined;
  const find = (node: SyntaxNode): SyntaxPoint | undefined => {
    if (node.type === 'preproc_else') return unreadIn(node);
    for (const child of node.namedChildren) {
      const found = find(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(root);
}

/**
 * The first declaration the grammar takes where C# has none, so `classify` leaves it out: a member of a
 * namespace (14.6), or one with a parameter that has no type.
 */
function impossibleAt(node: SyntaxNode, isType: boolean): SyntaxPoint | undefined {
  for (const child of heldBy(node)) {
    const isMethod = METHOD_NODES.has(child.type);
    if (isMethod || MEMBER_NODES.has(child.type)) {
      if (!isType || isUntyped(child.childForFieldName('parameters'))) return child.startPosition;
    } else if (TYPE_KINDS.has(child.type)) {
      if (isUntyped(childOf(child, 'parameter_list'))) return child.startPosition;
      const found = impossibleAt(child, true);
      if (found !== undefined) return found;
    } else if (isNamespace(child) || child.type === 'extension_declaration') {
      const found = impossibleAt(child, isType);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Whether damage under `node`, a member of a type, put another member there: no body has an access modifier in it. */
const holdsMember = (node: SyntaxNode): boolean =>
  node.type === 'ERROR'
    ? /\b(?:public|private|protected|internal)\b/.test(node.text)
    : (node.type === 'local_function_statement' && !isLocalFunction(node)) ||
      (node.hasError === true && node.namedChildren.some(holdsMember));

/**
 * The members of `node`'s types that damage broke open, each from its first damage on: what stands there may be
 * of another member.
 */
function brokenMembers(node: SyntaxNode): readonly { from: number; to: number }[] {
  if (METHOD_NODES.has(node.type) || MEMBER_NODES.has(node.type)) {
    const from = holdsMember(node) ? damageOf(node)?.n.startIndex : undefined;
    return from === undefined ? [] : [{ from, to: node.endIndex }];
  }
  return node.hasError === true ? node.namedChildren.flatMap(brokenMembers) : [];
}

/** The first local function under `node` that C# has no such one of, so it is left out. */
function notLocalAt(node: SyntaxNode): SyntaxPoint | undefined {
  if (node.type === 'local_function_statement' && !isLocalFunction(node)) return node.startPosition;
  for (const child of node.namedChildren) {
    const found = notLocalAt(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Where the tree first leaves something out with no ERROR to say so (decision 346c). */
function misreadAt(root: SyntaxNode): SyntaxPoint | undefined {
  const points = [unreadBranchAt(root), impossibleAt(root, false), notLocalAt(root)];
  return points
    .filter((point) => point !== undefined)
    .toSorted((a, b) => a.row - b.row || a.column - b.column)[0];
}

const TYPES_FROM = [...TYPE_KINDS.keys()];
const METHODS_FROM = [
  ...METHOD_NODES,
  'accessor_declaration',
  'arrow_expression_clause',
  'parameter_list',
  'delegate_declaration',
  'local_function_statement',
  'lambda_expression',
  'anonymous_method_expression',
];
const MEMBERS_FROM = [...MEMBER_NODES, 'enum_member_declaration', 'parameter'];
const DECLARED = 'loop 13 decision 630';
const U12_2_2 = 'U12.2.2';
const U12_5 = 'U12.5';
const noCalls = declaredNotEmitted('C# calls are not read yet: FILE.unextracted says so', U12_2_2);
const noTier = declaredNotEmitted('C# has no statement tier yet', U12_5);

const CSHARP_COVERAGE: CoverageManifest = Object.freeze({
  contractVersion: EXTRACT_CONTRACT_VERSION,
  grammarId: 'csharp',
  nodes: Object.freeze({
    DIRECTORY: notMine('filesystem-tier'),
    FILE: notMine('filesystem-tier'),
    MODULE: emits('compilation_unit'),
    TYPE_DECL: emits(...TYPES_FROM),
    METHOD: emits(...METHODS_FROM),
    PARAM: emits('parameter', 'parameter_list', 'bracketed_parameter_list', 'implicit_parameter'),
    MEMBER: emits(...MEMBERS_FROM),
    CALL: noCalls,
    IMPORT: declaredNotEmitted('C# usings are not read yet: FILE.unextracted says so', U12_2_2),
    SYMBOL: emits('compilation_unit', ...TYPES_FROM, ...METHODS_FROM, ...MEMBERS_FROM),
    COMMUNITY: notMine('analysis-pass'),
    TAG: notMine('meta'),
    UNKNOWN: emits('ERROR'),
    META_DATA: notMine('meta'),
    MANIFEST: notMine('manifest-pass'),
    PACKAGE: notMine('manifest-pass'),
    STATEMENT: noTier,
    CONTROL_STRUCTURE: noTier,
    RETURN: noTier,
    METHOD_RETURN: noTier,
  }),
  edges: Object.freeze({
    HAS_ENTRY: notMine('filesystem-tier'),
    DECLARES: emits(...TYPES_FROM, ...METHODS_FROM, ...MEMBERS_FROM),
    HAS_PARAM: emits(...METHODS_FROM),
    DEFINES: emits('compilation_unit', ...TYPES_FROM, ...METHODS_FROM, ...MEMBERS_FROM),
    REFERENCES: notMine('resolve-pass'),
    USES_TYPE: notMine('resolve-pass'),
    CALLS: noCalls,
    IN_SCOPE: noCalls,
    IMPORTS: notMine('resolve-pass'),
    LOADS: notMine('resolve-pass'),
    DECLARES_PACKAGE: notMine('manifest-pass'),
    REQUIRES: notMine('manifest-pass'),
    IMPORTS_PACKAGE: notMine('resolve-pass'),
    INHERITS_FROM: notMine('resolve-pass'),
    MEMBER_OF: notMine('analysis-pass'),
    ALIAS_OF: notMine('resolve-pass'),
    TAGGED_BY: notMine('meta'),
    TARGETS: notMine('analysis-pass'),
    DEPENDS_ON: notMine('analysis-pass'),
    REACHING_DEF: noCalls,
    SOURCE_FILE: notMine('filesystem-tier'),
    CFG: noTier,
    CONTAINS: noTier,
    HAS_CALL: noTier,
    CDG: noTier,
  }),
  gaps: Object.freeze([
    gap(
      'accessor without a body',
      ['accessor_declaration'],
      "`get;`, `set;` and `init;` run no code of the file's: the property's MEMBER stands for them",
      DECLARED,
    ),
    gap(
      'function in damaged source',
      ['local_function_statement', 'lambda_expression', 'anonymous_method_expression'],
      'no METHOD for a lambda in a damaged statement, nor for a function in a member that damage broke open: FILE.syntax_error names the file',
      DECLARED,
    ),
    gap(
      'base type',
      ['base_list'],
      'TYPE_DECL.bases_complete is false and FILE.unextracted lists `bases`',
      U12_2_2,
    ),
    gap(
      'branch of an #if',
      ['preproc_else', 'preproc_if'],
      'the grammar parses the first branch whatever its condition says, `#if false` included, and none of the others; FILE.syntax_error is `misread` at the first other branch that holds code',
      DECLARED,
    ),
    gap(
      'positional parameter of a derived record',
      ['parameter'],
      'a MEMBER even when its record inherits a property of that name, which C# then does not declare again',
      U12_2_2,
    ),
    gap(
      'receiver of an extension block',
      ['receiver_parameter'],
      "no PARAM: its type is in the names of the block's members",
      DECLARED,
    ),
    gap(
      'clause of a query expression',
      ['query_expression'],
      'no METHOD: a query is read as calls with a lambda for each clause (12.20.3), but the source writes none',
      DECLARED,
    ),
    gap(
      'documentation comment',
      ['comment'],
      'no docstring_head: it stands before its declaration, not in it',
      DECLARED,
    ),
  ]),
});

export const csharpAdapter: LanguageAdapter = {
  grammarId: 'csharp',
  language: 'csharp',
  moduleRootType: 'compilation_unit',
  moduleName: (path: WorkspacePath) => path.replace(/\.cs$/i, ''),
  classify,
  nameFrame,
  misreadAt,
  walksNestedBodies: true,
  nestedDeclarations,
  unextracted: Object.freeze(['bases', 'calls', 'imports']),
  forFile: (root) => {
    if (root.hasError !== true) return csharpAdapter;
    const broken = brokenMembers(root);
    const last = isSpilled(root) ? (damageOf(root)?.n.startIndex ?? 0) : Infinity;
    const isLost = (node: SyntaxNode, container: ContainerKind): boolean =>
      container === 'MODULE' && node.startIndex > last;
    return {
      ...csharpAdapter,
      classify: (node, container, type) =>
        isLost(node, container) ? undefined : classify(node, container, type),
      nestedDeclarations: (node) =>
        nestedDeclarations(node).filter(
          ({ node: { startIndex: at } }) => !broken.some(({ from, to }) => from <= at && at < to),
        ),
      // What looks like a statement of the file may be a method of the type that lost its braces.
      nameFrame: (node, container) =>
        isLost(node, container) && !isNamespace(node) ? NOTHING : nameFrame(node, container),
    };
  },
  coverage: () => CSHARP_COVERAGE,
};
