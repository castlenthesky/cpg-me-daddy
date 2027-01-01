// The Python adapter: the MODULE tier (U6a.2-2) and the declaration half (U6a.2-3), ported from archive
// f18ee71:packages/engine/src/extract/python.ts (classifyFunction, classifyClass, classifyAssignment,
// paramInfo, the docstring helpers), plus `decorated_definition` (decision 107). The expression half
// (Pass B calls, U6a.2-4a) from classifyExpressionPy, calleeShape, argInfos and localBindingsPy, with
// resolveCallee's attribution REMOVED: a call is syntax, plus the builtin table's answer. The import
// table (Pass B imports, BMO-134) classifies import_statement, import_from_statement and
// future_import_statement through node types and fields (archive 21754b4 imports.ts).

import type { WorkspacePath } from '@cpg/model';
import type {
  ArgInfo,
  BaseInfo,
  BuiltinTarget,
  CallInfo,
  CallKind,
  ClassScope,
  ContainerKind,
  CoverageManifest,
  DeclarationInfo,
  ExpressionVerdict,
  FunctionScope,
  ImportBindingInfo,
  ImportFallback,
  ImportInfo,
  LanguageAdapter,
  MemberInfo,
  MethodInfo,
  ParamInfo,
  ScopeBinding,
  SyntaxNode,
  TypeDeclInfo,
} from './contract';
import type {
  Branch,
  Case,
  Handler,
  Header,
  StatementHook,
  StatementShape,
  StatementType,
} from './cfg/types';
import { bodyHash } from './body-hash';
import { emits, gap, notMine } from './coverage-helpers';
import { builtinReach, type DottedReaders, dottedFirstPartBound } from './python-dotted';
import { repairSplats } from './python-splat';
import { pythonSignatureTypes, pythonTypeNames, unreadPythonNamesOf } from './python-uses';
import { EXTRACT_CONTRACT_VERSION } from './version';

// The statement tier (CPG layers phase 2, L2c): each label from the node types the statement reader
// (`readStatement`, below) reads as it, in its switch's order, with the elif, except, finally and case
// clauses after their statement; METHOD_RETURN, CFG and CONTAINS from each walked METHOD's definition;
// HAS_CALL from the `call` or `decorator` it ends at (a def or class statement's decorators: decision 350).
const STATEMENT_FROM = [
  'expression_statement',
  'pass_statement',
  'delete_statement',
  'assert_statement',
  'global_statement',
  'nonlocal_statement',
  'function_definition',
  'class_definition',
  'decorated_definition',
  'type_alias_statement',
  'print_statement',
  'exec_statement',
] as const;
const CONTROL_FROM = [
  'raise_statement',
  'break_statement',
  'continue_statement',
  'if_statement',
  'elif_clause',
  'while_statement',
  'for_statement',
  'with_statement',
  'try_statement',
  'except_clause',
  'finally_clause',
  'match_statement',
  'case_clause',
] as const;
const METHOD_FROM = ['function_definition', 'decorated_definition'] as const;

const PYTHON_COVERAGE: CoverageManifest = Object.freeze({
  contractVersion: EXTRACT_CONTRACT_VERSION,
  grammarId: 'python',
  nodes: Object.freeze({
    DIRECTORY: notMine('filesystem-tier'),
    FILE: notMine('filesystem-tier'),
    MODULE: emits('module'),
    TYPE_DECL: emits('class_definition', 'decorated_definition'),
    METHOD: emits('function_definition', 'decorated_definition'),
    PARAM: emits(
      'identifier',
      'typed_parameter',
      'default_parameter',
      'typed_default_parameter',
      'list_splat_pattern',
      'dictionary_splat_pattern',
    ),
    MEMBER: emits('expression_statement', 'type_alias_statement'),
    CALL: emits('call', 'decorator'),
    IMPORT: emits('import_statement', 'import_from_statement', 'future_import_statement'),
    SYMBOL: emits(
      'module',
      'class_definition',
      'function_definition',
      'expression_statement',
      'type_alias_statement',
      'decorated_definition',
      'call',
      'decorator',
    ),
    COMMUNITY: notMine('analysis-pass'),
    TAG: notMine('meta'),
    UNKNOWN: emits('ERROR'),
    META_DATA: notMine('meta'),
    MANIFEST: notMine('manifest-pass'),
    PACKAGE: notMine('manifest-pass'),
    STATEMENT: emits(...STATEMENT_FROM),
    CONTROL_STRUCTURE: emits(...CONTROL_FROM),
    RETURN: emits('return_statement'),
    METHOD_RETURN: emits(...METHOD_FROM),
  }),
  edges: Object.freeze({
    HAS_ENTRY: notMine('filesystem-tier'),
    DECLARES: emits(
      'class_definition',
      'function_definition',
      'expression_statement',
      'type_alias_statement',
      'decorated_definition',
      'import_statement',
      'import_from_statement',
      'future_import_statement',
    ),
    HAS_PARAM: emits('function_definition', 'decorated_definition'),
    DEFINES: emits(
      'module',
      'class_definition',
      'function_definition',
      'expression_statement',
      'type_alias_statement',
      'decorated_definition',
    ),
    REFERENCES: notMine('resolve-pass'),
    USES_TYPE: notMine('resolve-pass'),
    CALLS: emits('call', 'decorator'),
    IN_SCOPE: emits('call', 'decorator'),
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
    REACHING_DEF: emits('call', 'decorator'),
    SOURCE_FILE: notMine('filesystem-tier'),
    CFG: emits(...METHOD_FROM),
    CONTAINS: emits(...METHOD_FROM),
    HAS_CALL: emits('call', 'decorator'),
    CDG: emits(...METHOD_FROM),
  }),
  gaps: Object.freeze([
    gap(
      'function used as a value',
      ['identifier', 'attribute'],
      "A name or attribute read as a value is a `reference` ref site where a call there is a CALL; none in a type annotation, but for what a call in one is given (`Annotated[T, Depends(f)]`), or in a match pattern (`case o.f`), and a class's positional base has its `base` site alone. A use has no REFERENCES where a call of it would have no CALLS: one that reaches its function through a parameter, a variable or a container",
      'loop 13 decision 596',
    ),
  ]),
});

/**
 * The dotted module name from the workspace root (rung 07): the `.py` suffix is dropped from the last
 * segment, case-insensitively (C-PARSE routes `SCRIPT.PY` to python); a last segment of `__init__`
 * is dropped too, naming its package, except at the workspace root, where it stays `__init__`;
 * the segments are joined with `.`. `main.py` -> `main`, `shapes/square.py` -> `shapes.square`,
 * `shapes/__init__.py` -> `shapes`. Source roots (`src/`) are the resolver's concern (U6c), not this.
 */
function moduleName(path: WorkspacePath): string {
  const segments = path.split('/');
  const last = segments.at(-1);
  if (last === undefined) return path;
  const stem = last.replace(/\.py$/i, '');
  segments[segments.length - 1] = stem;
  if (segments.length > 1 && stem === '__init__') {
    segments.pop();
  }
  return segments.join('.');
}

/** First non-blank line of a docstring, trimmed. `undefined` when empty or whitespace-only. */
function docstringHead(text: string): string | undefined {
  const body = text.trim();
  if (body === '') return undefined;
  const newline = body.indexOf('\n');
  return (newline === -1 ? body : body.slice(0, newline)).trim();
}

/**
 * The docstring a class or function body opens with, by CPython's `__doc__` rule (L5e, decision 324b;
 * the rule `readMethodBody` drops it by): its first named child that is not a comment is an
 * `expression_statement` whose one named child, comments aside and parentheses removed, `isDocstring`
 * accepts. Its text is each `string` part's text between its quotes, prefix letters and matching
 * quotes dropped, joined in order (escapes are not decoded), read by `docstringHead`.
 */
function leadingDocstring(body: SyntaxNode | null): string | undefined {
  const first = body?.namedChildren.find((child) => child.type !== 'comment');
  if (first?.type !== 'expression_statement') return undefined;
  const named = first.namedChildren.filter((child) => child.type !== 'comment');
  const only = named.length === 1 ? named[0] : undefined;
  if (only === undefined) return undefined;
  const inner = unwrapParens(only);
  if (!isDocstring(inner)) return undefined;
  const parts =
    inner.type === 'string'
      ? [inner]
      : inner.namedChildren.filter((child) => child.type === 'string');
  return docstringHead(parts.map((part) => stringBody(part).body).join(''));
}

function isExported(name: string): boolean {
  return !name.startsWith('_');
}

/** A node's text as a property value, or `undefined` when absent or containing U+0000 (decision 115, I19). */
function propertyText(node: SyntaxNode | null): string | undefined {
  if (node === null || node.text.includes('\u0000')) return undefined;
  return node.text;
}

/** Extracts the parameter identifier name from an identifier or a splat pattern. */
function paramName(node: SyntaxNode | null | undefined): string | undefined {
  if (node?.type === 'identifier') return node.text;
  if (node?.type === 'list_splat_pattern' || node?.type === 'dictionary_splat_pattern') {
    return node.namedChildren.find((child) => child.type === 'identifier')?.text;
  }
  return undefined;
}

function buildParam(
  name: string | undefined,
  node: SyntaxNode,
  typeText?: string,
  defaultText?: string,
): Omit<ParamInfo, 'ordinal'> | undefined {
  if (name === undefined) return undefined;
  return {
    name,
    node,
    ...(typeText !== undefined ? { typeText } : {}),
    ...(defaultText !== undefined ? { defaultText } : {}),
  };
}

function paramInfo(node: SyntaxNode): Omit<ParamInfo, 'ordinal'> | undefined {
  switch (node.type) {
    case 'identifier':
      return buildParam(node.text, node);
    case 'typed_parameter':
      return buildParam(
        paramName(node.namedChildren[0]),
        node,
        propertyText(node.childForFieldName('type')),
      );
    case 'default_parameter':
      return buildParam(
        paramName(node.childForFieldName('name')),
        node,
        undefined,
        propertyText(node.childForFieldName('value')),
      );
    case 'typed_default_parameter':
      return buildParam(
        paramName(node.childForFieldName('name')),
        node,
        propertyText(node.childForFieldName('type')),
        propertyText(node.childForFieldName('value')),
      );
    case 'list_splat_pattern':
    case 'dictionary_splat_pattern':
      return buildParam(paramName(node), node);
    default:
      return undefined;
  }
}

function splatPrefix(node: SyntaxNode): '' | '*' | '**' {
  const holder =
    node.type === 'typed_parameter'
      ? node.namedChildren[0]
      : node.type === 'default_parameter' || node.type === 'typed_default_parameter'
        ? node.childForFieldName('name')
        : node;
  if (holder?.type === 'list_splat_pattern') return '*';
  if (holder?.type === 'dictionary_splat_pattern') return '**';
  return '';
}

function paramSignature(node: SyntaxNode, name: string): string {
  const type = node.childForFieldName('type')?.text;
  const value = node.childForFieldName('value')?.text;
  let result = `${splatPrefix(node)}${name}`;
  if (type !== undefined) result += `: ${type}`;
  if (value !== undefined) result += type !== undefined ? ` = ${value}` : `=${value}`;
  return result;
}

/**
 * A `function_definition` (`name`, `parameters`, `body`, optional `return_type` fields; undefined
 * without a name or a parameters field):
 * - params: each named child of `parameters` in order: `identifier` (its text); `typed_parameter`
 *   (the name of its first named child, an identifier or a splat, with typeText its `type`);
 *   `default_parameter` and `typed_default_parameter` (`name`, with typeText `type` and defaultText
 *   `value` when present); `list_splat_pattern` and `dictionary_splat_pattern` (the identifier inside,
 *   no stars). Anything else (`/`, `*`, a tuple pattern, an ERROR) is no param and takes no position.
 *   Every other child takes the next 0-based position; a param whose name is `''` (a MISSING
 *   identifier is zero-width) yields no ParamInfo while still consuming its position, and each kept
 *   param gets its position as `ordinal` (decision 114). A `typeText` or `defaultText` whose text
 *   contains U+0000 is omitted (decision 115, C-EXTRACT I19).
 * - signature (stop-list 197): `<name>(<p>, ...)` walking `parameters`'s named children in order,
 *   then ` -> <return_type text>` when there is one, with every U+0000 character removed (decision
 *   115, C-EXTRACT I19): a `keyword_separator` writes `*`; a `positional_separator` writes `/`; a
 *   kept param writes `*` for a `list_splat_pattern` or `**` for a `dictionary_splat_pattern` (the
 *   param itself, a `typed_parameter`'s first named child, or a default parameter's `name` field),
 *   then the name, then `: <type field text>` when the param has a `type` field, then ` = <value text>`
 *   when it has both `type` and `value` fields or `=<value text>` when it has only `value` (read from
 *   the raw fields, even when `typeText` or `defaultText` was omitted); anything else writes nothing.
 * - kind: in a TYPE_DECL `constructor` for `__init__`, else `method`; in the MODULE or a METHOD `function`.
 * - exported: the name has no leading `_`. async: the node's text starts with `async` and whitespace.
 * - docstringHead (archive; a class's too): `leadingDocstring` of the body (CPython's `__doc__` rule,
 *   L5e: a plain str only, parentheses removed, a concatenation joined; never f, b or t), trimmed,
 *   then its first line trimmed. None when absent or blank.
 * - nameNode: the `name` field; body: the `body` field.
 */
function classifyFunction(node: SyntaxNode, container: ContainerKind): MethodInfo | undefined {
  const nameNode = node.childForFieldName('name');
  const paramsNode = node.childForFieldName('parameters');
  if (nameNode === null || paramsNode === null) return undefined;

  const name = nameNode.text;
  const params: ParamInfo[] = [];
  const sigParts: string[] = [];
  let position = 0;
  for (const child of paramsNode.namedChildren) {
    if (child.type === 'keyword_separator') {
      sigParts.push('*');
      continue;
    }
    if (child.type === 'positional_separator') {
      sigParts.push('/');
      continue;
    }
    const info = paramInfo(child);
    if (info === undefined) continue;
    const ordinal = position;
    position += 1;
    if (info.name === '') continue;
    params.push({ ...info, ordinal });
    sigParts.push(paramSignature(child, info.name));
  }

  const returnType = node.childForFieldName('return_type')?.text;
  const signature =
    `${name}(${sigParts.join(', ')})${returnType !== undefined ? ` -> ${returnType}` : ''}`.replaceAll(
      '\u0000',
      '',
    );

  const isAsync = /^async\s/.test(node.text);
  const kind =
    container === 'TYPE_DECL' ? (name === '__init__' ? 'constructor' : 'method') : 'function';
  const body = node.childForFieldName('body');
  const head = leadingDocstring(body);
  const hash =
    body !== null
      ? bodyHash({ family: 'python', async: isAsync, generator: false, params, body, isDocstring })
      : undefined;

  return {
    declares: 'METHOD',
    name,
    nameNode,
    kind,
    signature,
    exported: isExported(name),
    async: isAsync,
    ...(head !== undefined ? { docstringHead: head } : {}),
    params,
    ...(body !== null ? { body } : {}),
    ...(hash !== undefined ? { bodyHash: hash } : {}),
  };
}

/** A dotted name whose every segment is non-empty (decision 118, decision 126). */
export function dottedBase(node: SyntaxNode | null): BaseInfo | undefined {
  if (node === null) return undefined;
  if (node.type === 'identifier') {
    return node.text === '' ? undefined : { nameParts: [node.text], nameNode: node };
  }
  if (node.type !== 'attribute') return undefined;
  const object = node.childForFieldName('object');
  const attribute = node.childForFieldName('attribute');
  if (object === null || attribute?.type !== 'identifier' || attribute.text === '') {
    return undefined;
  }
  const inner = dottedBase(object);
  return inner === undefined
    ? undefined
    : { nameParts: [...inner.nameParts, attribute.text], nameNode: attribute };
}

/**
 * The builtin TYPE table (controller decision 132): CPython 3.12's `builtins` classes, `__loader__`
 * left out (26 built-in types plus the BaseException and Warning hierarchy). Compiled in, never
 * configuration.
 */
export const PYTHON_BUILTIN_TYPES: ReadonlySet<string> = new Set(
  [
    'bool bytearray bytes classmethod complex dict enumerate filter float frozenset int list map',
    'memoryview object property range reversed set slice staticmethod str super tuple type zip',
    'ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup BlockingIOError',
    'BrokenPipeError BufferError BytesWarning ChildProcessError ConnectionAbortedError',
    'ConnectionError ConnectionRefusedError ConnectionResetError DeprecationWarning EOFError',
    'EncodingWarning EnvironmentError Exception ExceptionGroup FileExistsError FileNotFoundError',
    'FloatingPointError FutureWarning GeneratorExit IOError ImportError ImportWarning',
    'IndentationError IndexError InterruptedError IsADirectoryError KeyError KeyboardInterrupt',
    'LookupError MemoryError ModuleNotFoundError NameError NotADirectoryError NotImplementedError',
    'OSError OverflowError PendingDeprecationWarning PermissionError ProcessLookupError',
    'RecursionError ReferenceError ResourceWarning RuntimeError RuntimeWarning StopAsyncIteration',
    'StopIteration SyntaxError SyntaxWarning SystemError SystemExit TabError TimeoutError TypeError',
    'UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError UnicodeTranslateError',
    'UnicodeWarning UserWarning ValueError Warning ZeroDivisionError',
  ]
    .join(' ')
    .split(' '),
);

/** One positional superclass read as a BaseInfo: a dotted name, or a subscript whose value is one. */
function readBase(node: SyntaxNode): BaseInfo | undefined {
  const target = node.type === 'subscript' ? node.childForFieldName('value') : node;
  const base = dottedBase(target);
  if (base === undefined) return undefined;
  const [only] = base.nameParts;
  if (base.nameParts.length === 1 && only !== undefined && PYTHON_BUILTIN_TYPES.has(only)) {
    return {
      ...base,
      builtin: {
        scheme: 'site',
        package: 'python-stdlib',
        descriptors: [{ kind: 'type', name: only }],
      },
    };
  }
  return base;
}

/** Named children of a class's argument list that are no base site at all. */
const UNREAD_BASE_EXEMPT: ReadonlySet<string> = new Set([
  'keyword_argument',
  'dictionary_splat',
  'comment',
]);

/**
 * A `class_definition`: undefined without a `name`; else `{ declares: 'TYPE_DECL', name, nameNode:
 * the name field (decision 193), kind: 'class', exported (no leading `_`), structural: true,
 * docstringHead?, body: the body field, headerErrors?, bases? }`, where:
 * - `headerErrors` holds the ERROR-typed nodes among the class's own named children in source order
 *   and is present only when there is at least one (decision 117);
 * - `bases` holds one BaseInfo per named child of the `superclasses` field (`argument_list`) in
 *   order that is a dotted name (an `identifier`, or an `attribute` whose `object` is a dotted name
 *   and whose `attribute` is an `identifier`, every segment non-empty per decision 118) or a
 *   `subscript` whose `value` field is one, with `nameParts` outermost first and `nameNode` the last
 *   segment's identifier; `keyword_argument`, `list_splat`, `dictionary_splat` and anything else
 *   give none; present only when non-empty (decision 126). When `nameParts` has exactly one element
 *   and it is in `PYTHON_BUILTIN_TYPES`, `builtin` is `{ scheme: 'site', package: 'python-stdlib',
 *   descriptors: [{ kind: 'type', name }] }` (decision 132); a dotted base never gets `builtin`;
 * - `basesComplete: false` is present only when a named child of `superclasses` gave no base and is
 *   not a `keyword_argument`, a `dictionary_splat` or a `comment` (a positional splat, a call, a
 *   parenthesised or boolean expression: a base the extractor did not read; decision 272).
 */
function classifyClass(node: SyntaxNode): TypeDeclInfo | undefined {
  const nameNode = node.childForFieldName('name');
  if (nameNode === null) return undefined;

  const name = nameNode.text;
  const body = node.childForFieldName('body');
  const head = leadingDocstring(body);
  const headerErrors = node.namedChildren.filter((child) => child.type === 'ERROR');
  const bases: BaseInfo[] = [];
  let basesComplete = true;
  const superclasses = node.childForFieldName('superclasses');
  if (superclasses !== null) {
    for (const child of superclasses.namedChildren) {
      const base = readBase(child);
      if (base !== undefined) bases.push(base);
      else if (!UNREAD_BASE_EXEMPT.has(child.type)) basesComplete = false;
    }
  }

  return {
    declares: 'TYPE_DECL',
    name,
    nameNode,
    kind: 'class',
    exported: isExported(name),
    structural: true,
    ...(head !== undefined ? { docstringHead: head } : {}),
    body: body ?? undefined,
    ...(headerErrors.length > 0 ? { headerErrors } : {}),
    ...(bases.length > 0 ? { bases } : {}),
    ...(basesComplete ? {} : { basesComplete: false }),
  };
}

export const LITERAL_ALL_STRING = /^[uUrR]?('''|"""|'|")([\p{ID_Start}_][\p{ID_Continue}]*)\1$/u;

function readLiteralAll(value: SyntaxNode | undefined): readonly string[] | undefined {
  const sequence =
    value?.type === 'list' || value?.type === 'tuple' || value?.type === 'expression_list';
  if (value === undefined || !sequence) return undefined;
  const names: string[] = [];
  for (const child of value.namedChildren) {
    if (child.type === 'comment') continue;
    if (child.type !== 'string') return undefined;
    const match = LITERAL_ALL_STRING.exec(child.text);
    const name = match?.[2];
    if (name === undefined) return undefined;
    names.push(name);
  }
  return names;
}

/**
 * An `expression_statement` whose first named child is an `assignment`:
 * - with an `identifier` `left` (`X = 1`, `X: int = 1`, `X: int`, the first name of `a = b = 1`): a
 *   MEMBER named by it (`nameNode: left`, decision 193), typeText its `type` field (omitted when
 *   absent or containing U+0000; decision 115, C-EXTRACT I19), value its `right` field when present.
 *   Only when `container` is `'MODULE'`, `left.text` is `'__all__'`, and `right` is a `list`, a
 *   `tuple` or an `expression_list` (an unparenthesized tuple, `'a', 'b'`) whose named children
 *   (ignoring `comment` nodes) are all `string` nodes matching `^[uUrR]?('''|"""|'|")(NAME)\1$` with
 *   `NAME` a Python identifier (`[\p{ID_Start}_][\p{ID_Continue}]*`), `allNames` holds those names
 *   in order (`[]` for an empty list or tuple; decision 134); in every other case there is no
 *   `allNames`. A `left` identifier whose text is `''` (a MISSING identifier is zero-width) gives
 *   undefined (decision 118). `annotationOnly` and `allExact` are `memberFacts`' to add.
 * - with a `pattern_list`, `tuple_pattern` or `list_pattern` `left` (controller decision 137: `A, B =
 *   ...`, `(A, B) = ...`, `[A, B] = ...`, nested, `A, *rest = ...`; the grammar reads `(A) = 1` as a
 *   tuple_pattern too): the target bindings of `left` (functionScope's rule), in source order. None
 *   (every target an attribute or a subscript): undefined. Else a MEMBER named by the first
 *   (`nameNode` its identifier, decision 193), `moreNames` and `moreNameNodes` (same order) the rest
 *   when there are any, value its `right` field when present; no typeText and no allNames.
 * Any other `left` (an attribute, a subscript), an augmented assignment, or any other statement, is
 * undefined.
 */
function classifyAssignment(node: SyntaxNode, container: ContainerKind): MemberInfo | undefined {
  const inner = node.namedChildren[0];
  if (inner?.type !== 'assignment') return undefined;
  const left = inner.childForFieldName('left');
  if (left === null) return undefined;
  const value = inner.childForFieldName('right') ?? undefined;

  if (left.type === 'identifier') {
    if (left.text === '') return undefined;
    const typeText = propertyText(inner.childForFieldName('type'));
    const allNames =
      container === 'MODULE' && left.text === '__all__' ? readLiteralAll(value) : undefined;
    return {
      declares: 'MEMBER',
      name: left.text,
      nameNode: left,
      ...(typeText !== undefined ? { typeText } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(allNames !== undefined ? { allNames } : {}),
    };
  }

  if (
    left.type !== 'pattern_list' &&
    left.type !== 'tuple_pattern' &&
    left.type !== 'list_pattern'
  ) {
    return undefined;
  }
  const targets: ScopeBinding[] = [];
  collectTargetBindings(left, targets);
  const first = targets[0];
  if (first === undefined) return undefined;
  const rest = targets.slice(1);
  return {
    declares: 'MEMBER',
    name: first.name,
    nameNode: first.node,
    ...(rest.length > 0
      ? {
          moreNames: rest.map((target) => target.name),
          moreNameNodes: rest.map((target) => target.node),
        }
      : {}),
    ...(value !== undefined ? { value } : {}),
  };
}

/** The name identifier of a PEP 695 alias, as classifyTypeAlias reads `left`. */
export function typeAliasNameNode(node: SyntaxNode): SyntaxNode | undefined {
  const left = node.childForFieldName('left');
  if (left?.type !== 'type') return undefined;
  const form = left.namedChildren[0];
  const name = form?.type === 'generic_type' ? form.namedChildren[0] : form;
  return name?.type === 'identifier' && name.text !== '' ? name : undefined;
}

/**
 * A `type_alias_statement` (PEP 695, controller decision 137): when its `left` field is a `type` whose
 * first named child is an `identifier` (`type X = int`), or a `generic_type` whose first named child
 * is one (`type Y[T] = list[T]`), and that identifier's text is not `''`: a MEMBER named by it
 * (`nameNode` that identifier, decision 193), value its `right` field when present, no typeText and no
 * allNames. Anything else is undefined.
 */
function classifyTypeAlias(node: SyntaxNode): MemberInfo | undefined {
  // REAL
  const nameNode = typeAliasNameNode(node);
  if (nameNode === undefined) return undefined;
  const value = node.childForFieldName('right') ?? undefined;
  return {
    declares: 'MEMBER',
    name: nameNode.text,
    nameNode,
    ...(value !== undefined ? { value } : {}),
  };
}

/**
 * The declaration table (sparse by design: anything else is undefined): `function_definition`,
 * `class_definition`, an assignment `expression_statement`, a `type_alias_statement` (decision 137),
 * and a `decorated_definition`, which is whatever its `definition` field (a function or a class)
 * classifies as in the same container, so the walker gives it the decorated range (decision 107).
 */
function classify(node: SyntaxNode, container: ContainerKind): DeclarationInfo | undefined {
  switch (node.type) {
    case 'function_definition':
      return classifyFunction(node, container);
    case 'class_definition':
      return classifyClass(node);
    case 'expression_statement':
      return classifyAssignment(node, container);
    case 'type_alias_statement':
      return classifyTypeAlias(node);
    case 'decorated_definition': {
      const definition = node.childForFieldName('definition');
      return definition === null ? undefined : classify(definition, container);
    }
    default:
      return undefined;
  }
}

/**
 * The builtin table: archive f18ee71 builtins/python-stdlib.ts and 21754b4 pythonPath.ts
 * PYTHON_BUILTINS reconciled as a union (11-salvage row 60). Compiled in, never configuration.
 */
export const PYTHON_BUILTINS: ReadonlySet<string> = new Set(
  [
    'abs all any bool bytes callable chr classmethod dict dir divmod enumerate filter float format',
    'frozenset getattr hasattr hash hex id input int isinstance issubclass iter len list map max min',
    'next object oct open ord pow print property range repr reversed round set setattr slice sorted',
    'staticmethod str sum super tuple type vars zip',
  ]
    .join(' ')
    .split(' '),
);

const TRANSPARENT = new Set(['lambda']);
const STOP = new Set(['function_definition', 'class_definition', 'decorated_definition']);

/** An identifier, or a chain of identifier attributes: its names outermost first and its last token. */
function nameChain(node: SyntaxNode): { parts: readonly string[]; last: SyntaxNode } | undefined {
  if (node.type === 'identifier') return { parts: [node.text], last: node };
  if (node.type !== 'attribute') return undefined;
  const object = node.childForFieldName('object');
  const attribute = node.childForFieldName('attribute');
  if (object === null || attribute?.type !== 'identifier') return undefined;
  const inner = nameChain(object);
  return inner === undefined
    ? undefined
    : { parts: [...inner.parts, attribute.text], last: attribute };
}

/** A `keyword_argument` is checked by its `value`; anything else as it is. */
function argInfo(node: SyntaxNode): ArgInfo {
  const value = node.type === 'keyword_argument' ? node.childForFieldName('value') : node;
  return value?.type === 'identifier' ? { node, identifier: value.text } : { node };
}

/** A callee read as a CallInfo, or undefined when it is not a name (a call, subscript or parens). */
function callInfo(
  callee: SyntaxNode,
  kind: CallKind,
  argList: SyntaxNode | null,
): CallInfo | undefined {
  // `f(x for x in y)`: the `arguments` field is the generator_expression itself, one argument and no
  // bare name (decision 286).
  const args =
    argList?.type === 'generator_expression'
      ? [{ node: argList }]
      : (argList?.namedChildren ?? []).map(argInfo);
  if (callee.type === 'identifier') {
    const name = callee.text;
    const builtin: BuiltinTarget | undefined = PYTHON_BUILTINS.has(name)
      ? { scheme: 'site', package: 'python-stdlib', descriptors: [{ kind: 'method', name }] }
      : undefined;
    return {
      emits: 'CALL',
      kind,
      calleeName: name,
      nameParts: [name],
      nameNode: callee,
      args,
      ...(builtin !== undefined ? { builtin } : {}),
    };
  }
  if (callee.type !== 'attribute') return undefined;
  const object = callee.childForFieldName('object');
  const attribute = callee.childForFieldName('attribute');
  if (object === null || attribute?.type !== 'identifier') return undefined;
  // The conservative receiver rule (subgraph.ts, kept by 11-salvage.yaml): a receiver token only for
  // a name chain, never for `f(x).g()` or `a[0].g()`, whose nameParts are the last segment alone.
  const receiver = nameChain(object);
  return {
    emits: 'CALL',
    kind,
    calleeName: attribute.text,
    receiverText: object.text,
    nameParts: [...(receiver?.parts ?? []), attribute.text],
    nameNode: attribute,
    ...(receiver !== undefined ? { receiverNode: receiver.last } : {}),
    args,
  };
}

const IMPORT_STATEMENTS: ReadonlySet<string> = new Set([
  'import_statement',
  'import_from_statement',
  'future_import_statement',
]);

function dottedSegments(node: SyntaxNode): readonly string[] {
  return node.namedChildren
    .filter((child) => child.type === 'identifier' && child.text !== '')
    .map((child) => child.text);
}

function countDots(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (ch === '.') count += 1;
  }
  return count;
}

function readNamedBinding(
  child: SyntaxNode,
): { nameNode: SyntaxNode; parts: readonly string[]; alias?: string } | undefined {
  if (child.type === 'dotted_name') {
    const parts = dottedSegments(child);
    return parts.length === 0 ? undefined : { nameNode: child, parts };
  }
  if (child.type === 'aliased_import') {
    const nameNode = child.childForFieldName('name');
    const aliasNode = child.childForFieldName('alias');
    if (nameNode?.type !== 'dotted_name' || aliasNode === null || aliasNode.text === '') {
      return undefined;
    }
    const parts = dottedSegments(nameNode);
    return parts.length === 0 ? undefined : { nameNode, parts, alias: aliasNode.text };
  }
  return undefined;
}

function classifyFromImport(
  node: SyntaxNode,
  module: string,
  relativeDepth: number,
  moduleNode: SyntaxNode | null,
): ImportInfo | undefined {
  const bindings: ImportBindingInfo[] = [];
  const importedNames: string[] = [];
  let lastAliased = false;

  for (const child of node.namedChildren) {
    if (
      moduleNode !== null &&
      child.type === moduleNode.type &&
      child.startIndex === moduleNode.startIndex
    ) {
      continue;
    }
    if (child.type === 'wildcard_import') {
      bindings.push({
        nameNode: child,
        nameParts: ['*'],
        binding: { module, relativeDepth, imported: '*', local: '*' },
        exported: isExported('*'),
      });
      importedNames.push('*');
      lastAliased = false;
      continue;
    }
    const entry = readNamedBinding(child);
    if (entry === undefined) continue;
    const imported = entry.parts.join('.');
    const local = entry.alias ?? imported;
    bindings.push({
      nameNode: entry.nameNode,
      nameParts: entry.parts,
      binding: { module, relativeDepth, imported, local },
      exported: isExported(local),
    });
    importedNames.push(imported);
    lastAliased = entry.alias !== undefined;
  }

  if (bindings.length === 0) return undefined;
  const alias = bindings.length === 1 && lastAliased ? bindings[0]?.binding.local : undefined;
  return {
    emits: 'IMPORT',
    sourceText: `${'.'.repeat(relativeDepth)}${module}`,
    importedNames,
    ...(alias !== undefined ? { alias } : {}),
    typeOnly: false,
    bindings,
  };
}

/**
 * The import table (archive 21754b4 imports.ts, read through node types instead of its keyword split),
 * for an `import_statement`, an `import_from_statement` or a `future_import_statement`; anything else
 * is undefined:
 * - A name's segments are the texts of its `dotted_name`'s `identifier` named children, so
 *   `a . b` reads `a.b`; the dotted form is the segments joined with `.`.
 * - `import_statement`: one binding per named child of type `dotted_name` or `aliased_import` (the
 *   module is the `aliased_import`'s `name` field), in source order; every other child (a comment, a
 *   line continuation, an ERROR) is none. Each binding: nameNode the module's `dotted_name`, nameParts
 *   its segments, binding `{ module: dotted, relativeDepth: 0, local }` with no `imported` (a
 *   whole-module import), local the `alias` field's text when aliased, else the first segment
 *   (`import os.path` binds `os`). sourceText is the bindings' modules joined with `,` (`os`,
 *   `os.path`, `a.b,d`); importedNames is `[]`.
 * - `import_from_statement`: the `module_name` field is a `dotted_name` (relativeDepth 0, module its
 *   dotted form) or a `relative_import` (relativeDepth the count of `.` in its `import_prefix` child's
 *   text, module the dotted form of its `dotted_name` child, `''` without one). sourceText is
 *   `.` repeated relativeDepth times, then module (`util`, `.`, `..pkg.sub`). One binding per named
 *   child of type `dotted_name` or `aliased_import` other than the `module_name` node (told apart by
 *   start index), in source order: nameNode the name's `dotted_name` (an `aliased_import`'s `name`
 *   field), nameParts its segments, binding `{ module, relativeDepth, imported: dotted, local: the
 *   alias field's text when aliased, else imported }`; a `wildcard_import` child is one binding in
 *   its place with nameNode the wildcard node, nameParts `['*']`, imported and local `*`.
 *   importedNames is each binding's `imported`, in order.
 * - `future_import_statement`: as an `import_from_statement` whose module is `__future__` at
 *   relativeDepth 0 (it has no `module_name` field), sourceText `__future__`.
 * - Every binding: `exported` is true unless local starts with `_` (archive isExported; decision 94).
 * - alias: present only when there is exactly one binding and it came from an `aliased_import`: that
 *   binding's local. typeOnly: always false (Python's import statement has no type-only form; Pass B
 *   marks one under `if TYPE_CHECKING:` through `typeCheckingBlocks`, decision 152).
 * - A MISSING identifier (zero-width, text `''`) is no segment. A name left with no segment, or an
 *   `aliased_import` whose alias is `''`, is no binding, and a statement left with no binding is
 *   undefined, so `from m import ()` (recovered as one MISSING name) is no IMPORT: the MISSING-name
 *   analogue of decisions 114 and 118 (sprint 42 reading S42-7).
 */
function classifyImport(node: SyntaxNode): ImportInfo | undefined {
  if (node.type === 'import_statement') {
    const bindings: ImportBindingInfo[] = [];
    let lastAliased = false;
    for (const child of node.namedChildren) {
      const entry = readNamedBinding(child);
      const first = entry?.parts[0];
      if (entry === undefined || first === undefined) continue;
      const dotted = entry.parts.join('.');
      const local = entry.alias ?? first;
      bindings.push({
        nameNode: entry.nameNode,
        nameParts: entry.parts,
        binding: { module: dotted, relativeDepth: 0, local },
        exported: isExported(local),
        ...(entry.alias !== undefined ? { aliased: true as const } : {}),
      });
      lastAliased = entry.alias !== undefined;
    }
    if (bindings.length === 0) return undefined;
    const alias = bindings.length === 1 && lastAliased ? bindings[0]?.binding.local : undefined;
    return {
      emits: 'IMPORT',
      sourceText: bindings.map((b) => b.binding.module).join(','),
      importedNames: [],
      ...(alias !== undefined ? { alias } : {}),
      typeOnly: false,
      bindings,
    };
  }

  if (node.type === 'import_from_statement') {
    const moduleNode = node.childForFieldName('module_name');
    let relativeDepth = 0;
    let module = '';
    if (moduleNode?.type === 'dotted_name') {
      module = dottedSegments(moduleNode).join('.');
    } else if (moduleNode?.type === 'relative_import') {
      const prefix = moduleNode.namedChildren.find((child) => child.type === 'import_prefix');
      if (prefix !== undefined) relativeDepth = countDots(prefix.text);
      const dottedChild = moduleNode.namedChildren.find((child) => child.type === 'dotted_name');
      if (dottedChild !== undefined) module = dottedSegments(dottedChild).join('.');
    }
    return classifyFromImport(node, module, relativeDepth, moduleNode);
  }

  if (node.type === 'future_import_statement') {
    return classifyFromImport(node, '__future__', 0, null);
  }

  return undefined;
}

type NamedImport = ImportBindingInfo['binding'] & { readonly aliased?: true };

/** The bindings that the import `statement` makes, by local name (the last, when it makes two). */
export function importBindingsOf(statement: SyntaxNode): ReadonlyMap<string, NamedImport> {
  const byLocal = new Map<string, NamedImport>();
  for (const { binding, aliased } of classifyImport(statement)?.bindings ?? []) {
    byLocal.set(binding.local, { ...binding, ...(aliased === true ? { aliased } : {}) });
  }
  return byLocal;
}

/**
 * The expression table (archive python.ts classifyExpressionPy, calleeShape, argInfos; subgraph.ts's
 * receiver rule), sparse by design:
 * - `import_statement`, `import_from_statement`, `future_import_statement`: the import table's ImportInfo
 *   (classifyImport, BMO-134), never descended.
 * - `call` with a `function` field that is an `identifier` (bare) or an `attribute` whose `attribute`
 *   is an identifier: a CallInfo of kind `call`. Any other callee (a call, subscript, parenthesized
 *   expression) is undefined, so the walker descends it ordinarily.
 *   - calleeName: the identifier's text, or the attribute's `attribute` text; nameNode: that token.
 *   - receiverText: the attribute's `object` text as written (`a.b`, `f(x)`, `a[0]`); absent when bare.
 *   - nameParts: the callee chain outermost first when every link is an identifier or an attribute of
 *     identifiers (`['g', 'greet']`, `['a', 'b', 'c']`); for a computed receiver the last segment alone.
 *   - receiverNode: only when the `object` is an identifier or a chain of identifier attributes: the
 *     chain's LAST identifier (`b` of `a.b.c()`, subgraph.ts receiverToken); absent for `f(x).g()`,
 *     `a[0].g()` (the conservative receiver rule, 11-salvage.yaml).
 *   - args: each named child of the `arguments` field in order; `identifier` is set for a bare
 *     identifier, and for a `keyword_argument` whose `value` is a bare identifier (that value's text).
 *   - builtin: for a bare callee whose name is in the builtin table, `{ scheme: 'site', package:
 *     'python-stdlib', descriptors: [{ kind: 'method', name }] }` (archive builtins/python-stdlib.ts);
 *     never for an attribute callee.
 * - `decorator`: a CallInfo of kind `decorator` for its expression (the decorator node's one named
 *   child): an identifier or an identifier attribute is read as a callee as above, with args `[]` (no
 *   argument list is written); a `call` expression (`@app.route("/")`) is read as that call (its
 *   callee and args), and the walker then descends only its arguments. Decision 350c: when the callee
 *   part (a call's `function`, else the whole expression) holds a call (`@h(x).g(a)`), the CallInfo's
 *   `walkInto` is that part, then the arguments. Any other decorator (`@d[i(0)]`) is `{ emits: 'none',
 *   descend: 'into', walkInto: [its expression] }`: its calls are CALLs, its application is not.
 * - `lambda`: `{ emits: 'none', descend: 'transparent' }` (an inline callback: its calls count in the
 *   enclosing region).
 * - `function_definition`, `class_definition`, `decorated_definition`: `{ emits: 'none', descend:
 *   'stop' }` (the walk does not descend it in place; Pass B walks its parts afterwards, decision 350).
 * - anything else: undefined (descend ordinarily).
 */
function classifyExpression(node: SyntaxNode): ExpressionVerdict | undefined {
  if (IMPORT_STATEMENTS.has(node.type)) return classifyImport(node);
  if (TRANSPARENT.has(node.type)) return { emits: 'none', descend: 'transparent' };
  if (STOP.has(node.type)) return { emits: 'none', descend: 'stop' };
  if (node.type === 'decorator') return classifyDecorator(node);
  return node.type === 'call' ? classifyCallee(node, 'call') : undefined;
}

/** A `call` node read as its callee and arguments; `undefined` for a computed callee. */
function classifyCallee(call: SyntaxNode, kind: CallKind): CallInfo | undefined {
  const callee = call.childForFieldName('function');
  return callee === null ? undefined : callInfo(callee, kind, call.childForFieldName('arguments'));
}

const holdsCall = (node: SyntaxNode): boolean =>
  node.type === 'call' || node.namedChildren.some(holdsCall);

function classifyDecorator(node: SyntaxNode): ExpressionVerdict | undefined {
  const expression = node.namedChildren[0];
  if (expression === undefined) return undefined;
  const isCall = expression.type === 'call';
  const info = isCall
    ? classifyCallee(expression, 'decorator')
    : callInfo(expression, 'decorator', null);
  if (info === undefined) return { emits: 'none', descend: 'into', walkInto: [expression] };
  const calleePart = isCall ? expression.childForFieldName('function') : expression;
  // Decision 350c. Without a call in the callee part, the arguments are the whole walk.
  return calleePart !== null && holdsCall(calleePart)
    ? { ...info, walkInto: [calleePart, ...info.args.map((arg) => arg.node)] }
    : info;
}

/**
 * Every name a region binds by a plain assignment whose `left` is an `identifier` (`x = 1`,
 * `x: int = 1`), in source order, anywhere in the region's tree except inside a `lambda`, a
 * `function_definition` or a `class_definition` (their own scopes); an assignment's right side is not
 * searched (archive localBindingsPy). A tuple, attribute or augmented assignment binds nothing here (a
 * documented gap, as are `for`, `with`, `except` and walrus binders). REACHING_DEF treats each as
 * shadowing an outer binding.
 */
function localBindings(regionRoot: SyntaxNode): readonly string[] {
  const names: string[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'assignment') {
      const left = node.childForFieldName('left');
      if (left?.type === 'identifier') names.push(left.text);
      return;
    }
    if (TRANSPARENT.has(node.type) || STOP.has(node.type)) return;
    for (const child of node.namedChildren) visit(child);
  };
  visit(regionRoot);
  return names;
}

const COMPREHENSIONS: ReadonlySet<string> = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);

export const TARGET_CONTAINERS: ReadonlySet<string> = new Set([
  'pattern_list',
  'tuple_pattern',
  'list_pattern',
  'list_splat_pattern',
  'tuple',
  'list',
  'list_splat',
  'expression_list',
  'parenthesized_expression',
  'as_pattern_target',
]);

export function collectTargetNames(node: SyntaxNode | null, out: string[]): void {
  if (node === null) return;
  if (node.type === 'identifier') {
    if (node.text !== '') out.push(node.text);
    return;
  }
  if (!TARGET_CONTAINERS.has(node.type)) return;
  for (const child of node.namedChildren) collectTargetNames(child, out);
}

export function parameterNames(paramsNode: SyntaxNode | null): string[] {
  if (paramsNode === null) return [];
  const names: string[] = [];
  for (const child of paramsNode.namedChildren) {
    const name = paramInfo(child)?.name;
    if (name !== undefined && name !== '') names.push(name);
  }
  return names;
}

function collectTargetBindings(node: SyntaxNode | null, out: ScopeBinding[]): void {
  if (node === null) return;
  if (node.type === 'identifier') {
    if (node.text !== '') out.push({ name: node.text, imported: false, node });
    return;
  }
  if (!TARGET_CONTAINERS.has(node.type)) return;
  for (const child of node.namedChildren) collectTargetBindings(child, out);
}

const CAPTURE_WALK: ReadonlySet<string> = new Set([
  'case_pattern',
  'list_pattern',
  'tuple_pattern',
  'union_pattern',
  'keyword_pattern',
]);

/** The capture names of a match pattern, each with the identifier that binds it. */
export function collectCaptureBindings(node: SyntaxNode, out: ScopeBinding[]): void {
  if (node.type === 'dotted_name') {
    const only = node.namedChildren.length === 1 ? node.namedChildren[0] : undefined;
    if (only?.type === 'identifier' && only.text !== '') {
      out.push({ name: only.text, imported: false, node: only });
    }
    return;
  }
  if (node.type === 'splat_pattern' || node.type === 'as_pattern') {
    for (const child of node.namedChildren) {
      if (child.type === 'identifier') {
        if (child.text !== '') out.push({ name: child.text, imported: false, node: child });
      } else {
        collectCaptureBindings(child, out);
      }
    }
    return;
  }
  if (node.type === 'class_pattern') {
    for (const child of node.namedChildren) {
      if (child.type !== 'dotted_name') collectCaptureBindings(child, out);
    }
    return;
  }
  if (node.type === 'dict_pattern') {
    for (const child of node.namedChildren) {
      if (child.type === 'case_pattern' || child.type === 'splat_pattern') {
        collectCaptureBindings(child, out);
      }
    }
    return;
  }
  if (!CAPTURE_WALK.has(node.type)) return;
  for (const child of node.namedChildren) collectCaptureBindings(child, out);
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
  const names: string[] = [];
  for (const child of node.namedChildren) {
    const nameNode = typeParameterName(child);
    if (nameNode !== undefined && nameNode.text !== '') names.push(nameNode.text);
  }
  return names;
}

export function bindingNames(bindings: readonly ScopeBinding[], imported: boolean): string[] {
  const names: string[] = [];
  for (const binding of bindings) {
    if (binding.imported === imported) names.push(binding.name);
  }
  return names;
}

/** A region's binding, flagged when it is an annotation with no value (decision 347f Q2). */
type PythonBinding = ScopeBinding & { readonly annotationOnly?: true };

/**
 * An annotated assignment with no value (`x: int`), which stores nothing (decision 347f Q2). One the
 * parser could not read whole is not taken for one. REAL.
 */
function isBareAnnotation(node: SyntaxNode): boolean {
  return (
    node.type === 'assignment' &&
    node.childForFieldName('type') !== null &&
    node.childForFieldName('right') === null &&
    !node.hasError
  );
}

/** What a region binds: its bindings and its DECLARED names (`functionScope`'s text has the rules). */
interface RegionBindings {
  readonly bindings: PythonBinding[];
  readonly declared: Set<string>;
  /** The names `global` statements alone declare. */
  readonly globals: Set<string>;
}

/** Notes what `node` binds in the region, and gives the nodes to search on. */
type RegionReader = (region: RegionBindings, node: SyntaxNode) => readonly SyntaxNode[];

/** A kind that binds nothing itself. */
const searchOn: RegionReader = (_region, node) => node.namedChildren;
const notSearched: RegionReader = () => [];

function bindImports(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  for (const { binding } of classifyImport(node)?.bindings ?? []) {
    if (binding.imported !== '*' && binding.local !== '') {
      region.bindings.push({ name: binding.local, imported: true, node });
    }
  }
  return [];
}

function bindLeft(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  const targets: ScopeBinding[] = [];
  collectTargetBindings(node.childForFieldName('left'), targets);
  const valueless = isBareAnnotation(node);
  for (const target of targets) {
    region.bindings.push(valueless ? { ...target, annotationOnly: true } : target);
  }
  return node.namedChildren;
}

function bindWithItem(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  const value = withItemValue(node);
  if (value?.type === 'as_pattern') {
    collectTargetBindings(value.childForFieldName('alias'), region.bindings);
  }
  return node.namedChildren;
}

function bindExceptAlias(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  for (const child of node.namedChildren) {
    if (child.type === 'as_pattern') {
      collectTargetBindings(child.childForFieldName('alias'), region.bindings);
    }
  }
  return node.namedChildren;
}

function bindName(region: RegionBindings, node: SyntaxNode): void {
  const nameNode = node.childForFieldName('name');
  if (nameNode?.type === 'identifier' && nameNode.text !== '') {
    region.bindings.push({ name: nameNode.text, imported: false, node: nameNode });
  }
}

function bindWalrus(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  bindName(region, node);
  return node.namedChildren;
}

function bindDefinition(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  bindName(region, node);
  return [];
}

function bindDeleted(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  for (const child of node.namedChildren) collectTargetBindings(child, region.bindings);
  return node.namedChildren;
}

function bindCaptures(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  for (const child of node.namedChildren) {
    if (child.type === 'case_pattern') collectCaptureBindings(child, region.bindings);
  }
  return node.namedChildren;
}

function bindTypeAlias(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  const nameNode = typeAliasNameNode(node);
  if (nameNode !== undefined) {
    region.bindings.push({ name: nameNode.text, imported: false, node: nameNode });
  }
  return [];
}

function lambdaDefaults(_region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  const params = node.childForFieldName('parameters');
  return params === null ? [] : [params];
}

function declareNames(region: RegionBindings, node: SyntaxNode): readonly SyntaxNode[] {
  for (const child of node.namedChildren) {
    if (child.type !== 'identifier' || child.text === '') continue;
    region.declared.add(child.text);
    if (node.type === 'global_statement') region.globals.add(child.text);
  }
  return [];
}

/** The reader of each kind of node in a region; any other kind is `searchOn`'s. */
const REGION_READERS: ReadonlyMap<string, RegionReader> = new Map(
  Object.entries<RegionReader>({
    ERROR: notSearched,
    import_statement: bindImports,
    import_from_statement: bindImports,
    future_import_statement: bindImports,
    assignment: bindLeft,
    augmented_assignment: bindLeft,
    for_statement: bindLeft,
    with_item: bindWithItem,
    except_clause: bindExceptAlias,
    named_expression: bindWalrus,
    delete_statement: bindDeleted,
    case_clause: bindCaptures,
    type_alias_statement: bindTypeAlias,
    function_definition: bindDefinition,
    class_definition: bindDefinition,
    lambda: lambdaDefaults,
    global_statement: declareNames,
    nonlocal_statement: declareNames,
  }),
);

function searchRegion(region: RegionBindings, node: SyntaxNode): void {
  const next = (REGION_READERS.get(node.type) ?? searchOn)(region, node);
  for (const child of next) searchRegion(region, child);
}

export function collectScopeBindings(root: SyntaxNode | null): {
  readonly bindings: readonly PythonBinding[];
  readonly declared: ReadonlySet<string>;
  /** The names `global` statements alone declare. */
  readonly globals: ReadonlySet<string>;
} {
  const region: RegionBindings = { bindings: [], declared: new Set(), globals: new Set() };
  if (root !== null) searchRegion(region, root);
  return region;
}

/**
 * The function scope a node opens (U6c.2c, controller decision 147b), read by Python's
 * local-scope rule (the language reference §4.2.2, "Resolution of names"). Pass B pushes one frame
 * per answer and asks it about bare-name calls. Undefined for any other node.
 *
 * Nodes that open one:
 * - `function_definition` (also reached through a `decorated_definition`'s `definition`; a decorated
 *   class is undefined): `bound` is the type parameter names of its `type_parameters` field (below,
 *   decision 154), plus the name of each parameter in its `parameters` field (an identifier,
 *   `typed_parameter`, `default_parameter`, `typed_default_parameter`, `list_splat_pattern` or
 *   `dictionary_splat_pattern`, as Pass A's PARAM reads it; separators bind nothing), plus every
 *   binding of its `body` (below) except the body's import fallbacks (decision 166, below).
 *   `imported` is the body's import names. `declaredGlobal` is the names of the body's `global`
 *   statements (not `nonlocal`), absent when none. `outside` is `[]` (the frame is the body's).
 * - `lambda`: `bound` is its `parameters`' names (as above) plus every binding of its `body`
 *   (below); `imported` is `[]`; `outside` is `[the parameters node]` when it has one (a default is
 *   evaluated in the enclosing scope), else `[]`.
 * - `list_comprehension`, `set_comprehension`, `dictionary_comprehension`, `generator_expression`:
 *   `bound` is the target names of each of its own `for_in_clause` children (their `left` field),
 *   nothing else (a walrus inside binds the enclosing function, PEP 572); `imported` is `[]`;
 *   `outside` is `[the first for_in_clause's right field]` (the first iterable is evaluated in the
 *   enclosing scope), else `[]`.
 *
 * The bindings of a region (a body), searched through every named child except where a rule below
 * stops, and never inside an `ERROR` node:
 * - `assignment` and `augmented_assignment`: the target names of `left`, then search on (a chained
 *   `a = b = 1` nests an assignment in `right`; a walrus in a subscript target counts);
 * - `for_statement` (also `async for`): the target names of `left`, then search on;
 * - `with_item`: when its item value (withItemValue) is an `as_pattern`, the target names of that
 *   pattern's `alias` field (an `as_pattern_target`), then search on;
 * - `except_clause` (also `except*`): for each named child that is an `as_pattern`, the target names
 *   of its `alias` field, then search on;
 * - `named_expression` (a walrus, also inside a comprehension): its `name` identifier, then search on;
 * - `delete_statement`: the target names of each named child;
 * - `case_clause` (decision 154): the capture names (below) of each of its `case_pattern` named
 *   children, then search on (its guard and body);
 * - `type_alias_statement` (decision 154): its name, as classifyTypeAlias reads it; not searched;
 * - `function_definition`, `class_definition`: its `name` identifier; not searched (its own scope;
 *   a `decorated_definition` is searched, so its decorators are, then its definition counts);
 * - `lambda`: not bound itself; only its `parameters` field is searched (defaults);
 * - `global_statement`, `nonlocal_statement`: each identifier child is DECLARED; not searched;
 * - an import statement (`import_statement`, `import_from_statement`, `future_import_statement`):
 *   each binding's `local` from classifyImport (a wildcard `*` binds none) goes to `imported`, not
 *   `bound`; not searched.
 * A comprehension inside the region is searched like anything else (its walrus targets count), but
 * its `for_in_clause` targets are not the region's. Then `bound` drops every DECLARED name; repeats
 * may stay.
 *
 * The capture names of a match pattern node (decision 154; the grammar gives `_` no node): a
 * `dotted_name` whose only named child is an `identifier` with text not `''` is that name (a
 * dotted_name of two or more segments is a value pattern, `Color.RED`); a `splat_pattern` (`*rest`,
 * `**rest`) or an `as_pattern` (`... as y`): each named child that is an `identifier` with text not
 * `''`, and the capture names of each other named child, in order; a `class_pattern`: those of each
 * named child that is not a `dotted_name` (the class); a `dict_pattern`: those of each named child
 * that is a `case_pattern` or a `splat_pattern` (never a key); a `case_pattern`, `list_pattern`,
 * `tuple_pattern`, `union_pattern` or `keyword_pattern` (whose keyword is an `identifier`, no
 * capture): those of each named child, in order; anything else (a literal, a string) none.
 *
 * The type parameter names of a `type_parameters` field node (PEP 695, decision 154), in order: for
 * each named child of type `type`, by its first named child F: F when F is an `identifier`; when F is
 * a `constrained_type` (`T: int`), the first named child of F's first named child, when that is an
 * `identifier`; when F is a `splat_type` (`*Ts`, `**P`), F's first `identifier` named child. A name
 * whose text is `''`, and any other child (an ERROR), give none.
 *
 * The import fallbacks of a body (controller decision 166): a binding is left out when its node (the
 * identifier that binds it, or the import statement) lies within (`startIndex` and `endIndex` both
 * inside) the `statement` of an entry importFallbacks' rule gives for a try statement of the body's
 * own scope, and its name is in that entry's `names`. The try statements of the body's own scope
 * are those importFallbacks' walk finds from the body without entering a `function_definition`,
 * `class_definition` or `decorated_definition`. So a name the try body imports and an `except
 * ImportError` handler binds again counts as bound by an import alone.
 *
 * The target names of a node: an `identifier` is its text; a `pattern_list`, `tuple_pattern`,
 * `list_pattern`, `list_splat_pattern`, `tuple`, `list`, `list_splat`, `expression_list`,
 * `parenthesized_expression` or `as_pattern_target` is the target names of each named child, in
 * order; anything else (an `attribute`, a `subscript`) binds nothing.
 */
function functionScope(node: SyntaxNode): FunctionScope | undefined {
  if (node.type === 'decorated_definition') {
    const definition = node.childForFieldName('definition');
    return definition?.type === 'function_definition' ? functionScope(definition) : undefined;
  }
  if (node.type === 'function_definition') {
    const typeParams = typeParameterNames(node.childForFieldName('type_parameters'));
    const params = parameterNames(node.childForFieldName('parameters'));
    const bodyNode = node.childForFieldName('body');
    const body = collectScopeBindings(bodyNode);
    const bindings = withoutImportFallbacks(body.bindings, bodyNode);
    return {
      bound: [...typeParams, ...params, ...bindingNames(bindings, false)].filter(
        (name) => !body.declared.has(name),
      ),
      imported: bindingNames(bindings, true),
      ...(body.globals.size > 0 ? { declaredGlobal: [...body.globals] } : {}),
      outside: [],
    };
  }
  if (node.type === 'lambda') {
    const paramsNode = node.childForFieldName('parameters');
    const params = parameterNames(paramsNode);
    const body = collectScopeBindings(node.childForFieldName('body'));
    return {
      bound: [...params, ...bindingNames(body.bindings, false)].filter(
        (name) => !body.declared.has(name),
      ),
      imported: [],
      outside: paramsNode !== null ? [paramsNode] : [],
    };
  }
  if (COMPREHENSIONS.has(node.type)) {
    const bound: string[] = [];
    let firstRight: SyntaxNode | null = null;
    let seenFor = false;
    for (const child of node.namedChildren) {
      if (child.type !== 'for_in_clause') continue;
      collectTargetNames(child.childForFieldName('left'), bound);
      if (!seenFor) {
        seenFor = true;
        firstRight = child.childForFieldName('right');
      }
    }
    return {
      bound,
      imported: [],
      outside: firstRight !== null ? [firstRight] : [],
    };
  }
  return undefined;
}

/**
 * The class scope a node opens (controller decision 154): a `class_definition`, also reached through
 * a `decorated_definition`'s `definition` (a decorated function is undefined); undefined for any other
 * node.
 * - `bindings`: every binding of its `body` field by functionScope's region rule (the same forms,
 *   searched the same way), in source order (pre-order, a node's own binding before those under it):
 *   an import statement's local names `{ name, imported: true, node: the import statement }`, and
 *   each other form's names `{ name, imported: false, node: the identifier that binds it }` (a
 *   target's identifier, a def's or class's `name`, a walrus's `name`, a capture's identifier, a type
 *   alias's name), minus the body's import fallbacks (decision 166, as functionScope's). Then each
 *   binding whose name a `global` or `nonlocal` statement of the body declares is dropped, and so is
 *   each `annotationOnly` binding (`x: int`): an annotation with no value stores nothing in a class
 *   body at run time, so another binding of the name counts from its own position (decisions 347f Q2
 *   and 347k).
 * - `typeParams`: the type parameter names of its `type_parameters` field (`[]` without one).
 */
function classScope(node: SyntaxNode): ClassScope | undefined {
  // REAL
  const definition =
    node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  if (definition?.type !== 'class_definition') return undefined;
  const bodyNode = definition.childForFieldName('body');
  const body = collectScopeBindings(bodyNode);
  return {
    bindings: withoutImportFallbacks(body.bindings, bodyNode).filter(
      (binding) => !body.declared.has(binding.name) && binding.annotationOnly !== true,
    ),
    typeParams: typeParameterNames(definition.childForFieldName('type_parameters')),
  };
}

export const COMPOUND_STATEMENTS: ReadonlySet<string> = new Set([
  'if_statement',
  'for_statement',
  'while_statement',
  'try_statement',
  'with_statement',
  'match_statement',
]);
export const COMPOUND_CLAUSES: ReadonlySet<string> = new Set([
  'elif_clause',
  'else_clause',
  'except_clause',
  'finally_clause',
  'case_clause',
]);

function expandCompound(node: SyntaxNode): readonly SyntaxNode[] {
  return node.namedChildren.flatMap((child) => {
    if (child.type === 'block' && node.type !== 'match_statement') return child.namedChildren;
    if (child.type === 'block' || COMPOUND_CLAUSES.has(child.type)) return expandCompound(child);
    return [child];
  });
}

/**
 * A compound statement (stop-list 196): `if_statement`, `for_statement`, `while_statement`,
 * `try_statement`, `with_statement` and `match_statement` (`async for` and `async with` are the same
 * types). Its named children in source order, where a `block` is replaced by its named children, and a
 * clause (`elif_clause`, `else_clause`, `except_clause`, `finally_clause`, `case_clause`) or a
 * `match_statement`'s own `block` (which holds its case clauses) by what this rule gives for it, in
 * place. So a condition, a `with_clause`, a `for` target and iterable, an `except` value, a match
 * subject, a case pattern and guard, a comment and an ERROR stay as they are. Anything else is
 * undefined.
 */
function compoundChildren(node: SyntaxNode): readonly SyntaxNode[] | undefined {
  return COMPOUND_STATEMENTS.has(node.type) ? expandCompound(node) : undefined;
}

/** The node types that hold statements; an expression never does (decision 152's walk). */
const STATEMENT_CONTAINERS: ReadonlySet<string> = new Set([
  'block',
  ...COMPOUND_STATEMENTS,
  ...COMPOUND_CLAUSES,
  'function_definition',
  'class_definition',
  'decorated_definition',
]);

/** `TYPE_CHECKING`, or `<identifier>.TYPE_CHECKING`, and nothing else. */
export function isTypeCheckingCondition(condition: SyntaxNode | null): boolean {
  if (condition === null) return false;
  if (condition.type === 'identifier') return condition.text === 'TYPE_CHECKING';
  if (condition.type !== 'attribute') return false;
  const object = condition.childForFieldName('object');
  const attribute = condition.childForFieldName('attribute');
  return (
    object?.type === 'identifier' &&
    attribute?.type === 'identifier' &&
    attribute.text === 'TYPE_CHECKING'
  );
}

/**
 * The type-checking blocks of a file (controller decision 152): the `consequence` block of every
 * `if_statement` whose `condition` is the identifier `TYPE_CHECKING`, or an `attribute` whose `object`
 * is an identifier and whose `attribute` is the identifier `TYPE_CHECKING` (`typing.TYPE_CHECKING`,
 * `t.TYPE_CHECKING`). Never an `elif_clause` or `else_clause` (an `elif TYPE_CHECKING:` included),
 * and no other condition (`(TYPE_CHECKING)`, `not TYPE_CHECKING`, `a.b.TYPE_CHECKING`). Found at any
 * depth: from `root`, the walk enters each named child whose type is a statement container (`block`,
 * the compound statements and their clauses, `function_definition`, `class_definition`,
 * `decorated_definition`), never an ERROR node (decision 95) and never an expression, which holds
 * no statement. In source order (pre-order), a block inside another included.
 */
function typeCheckingBlocks(root: SyntaxNode): readonly SyntaxNode[] {
  // REAL
  const blocks: SyntaxNode[] = [];
  const visit = (node: SyntaxNode): void => {
    if (
      node.type === 'if_statement' &&
      isTypeCheckingCondition(node.childForFieldName('condition'))
    ) {
      const consequence = node.childForFieldName('consequence');
      if (consequence !== null) blocks.push(consequence);
    }
    for (const child of node.namedChildren) {
      if (STATEMENT_CONTAINERS.has(child.type)) visit(child);
    }
  };
  visit(root);
  return blocks;
}

/**
 * The script-only blocks of a file (controller decision 164b): the `consequence` block of every
 * `if_statement` whose `condition` is a `comparison_operator` with exactly two named children and the
 * operator `==` (its `operators` field's text), one of them the identifier `__name__` and the other a
 * `string` whose text is `"__main__"` or `'__main__'`, in either order. Never an `elif_clause` or
 * `else_clause`, and no other form (`(__name__ == "__main__")`, `!=`, `is`, a chained `==`, a
 * prefixed or triple-quoted string). Found at any depth by typeCheckingBlocks' walk (statement
 * containers only, never an ERROR node or an expression). In source order (pre-order).
 */
function isMainCondition(condition: SyntaxNode | null): boolean {
  if (condition?.type !== 'comparison_operator') return false;
  if (condition.namedChildren.length !== 2) return false;
  if (condition.childForFieldName('operators')?.text !== '==') return false;
  const [left, right] = condition.namedChildren;
  if (left === undefined || right === undefined) return false;
  const nameLeft = left.type === 'identifier' && left.text === '__name__';
  const nameRight = right.type === 'identifier' && right.text === '__name__';
  const mainLeft =
    left.type === 'string' && (left.text === '"__main__"' || left.text === "'__main__'");
  const mainRight =
    right.type === 'string' && (right.text === '"__main__"' || right.text === "'__main__'");
  return (nameLeft && mainRight) || (mainLeft && nameRight);
}

function mainBlocks(root: SyntaxNode): readonly SyntaxNode[] {
  // REAL
  const blocks: SyntaxNode[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'if_statement' && isMainCondition(node.childForFieldName('condition'))) {
      const consequence = node.childForFieldName('consequence');
      if (consequence !== null) blocks.push(consequence);
    }
    for (const child of node.namedChildren) {
      if (STATEMENT_CONTAINERS.has(child.type)) visit(child);
    }
  };
  visit(root);
  return blocks;
}

const FALLBACK_ERRORS: ReadonlySet<string> = new Set(['ImportError', 'ModuleNotFoundError']);
const NESTED_SCOPE: ReadonlySet<string> = new Set([
  'function_definition',
  'class_definition',
  'decorated_definition',
]);

/** A binding node lies within a handler statement (both ends inside, the statement itself included). */
function nodeWithin(node: SyntaxNode, statement: SyntaxNode): boolean {
  return statement.startIndex <= node.startIndex && node.endIndex <= statement.endIndex;
}

/**
 * Bindings left out of a body's own scope: those whose node lies within an entry's statement for a
 * try statement importFallbacks finds from `body` without entering a nested def, class or decorated
 * definition, and whose name is in that entry's names (decision 166).
 */
export function withoutImportFallbacks<T extends ScopeBinding>(
  bindings: readonly T[],
  body: SyntaxNode | null,
): readonly T[] {
  if (body === null || bindings.length === 0) return bindings;
  const entries = collectImportFallbacks(body, false);
  if (entries.length === 0) return bindings;
  return bindings.filter(
    (binding) =>
      !entries.some(
        (entry) => nodeWithin(binding.node, entry.statement) && entry.names.includes(binding.name),
      ),
  );
}

/** Local names an import statement binds; a wildcard and an empty name give none. */
export function importLocalNames(statement: SyntaxNode): readonly string[] {
  const info = classifyImport(statement);
  if (info === undefined) return [];
  const names: string[] = [];
  for (const entry of info.bindings) {
    const { local, imported } = entry.binding;
    if (imported === '*' || local === '' || local === '*') continue;
    names.push(local);
  }
  return names;
}

/** The scope statements of a block: compound statements replaced in place, recursively. */
function scopeStatements(block: SyntaxNode | null): readonly SyntaxNode[] {
  if (block === null) return [];
  const statements: SyntaxNode[] = [];
  const add = (node: SyntaxNode): void => {
    const expanded = compoundChildren(node);
    if (expanded === undefined) {
      statements.push(node);
      return;
    }
    for (const inner of expanded) add(inner);
  };
  for (const child of block.namedChildren) add(child);
  return statements;
}

function importNamesIn(statements: readonly SyntaxNode[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of statements) {
    if (!IMPORT_STATEMENTS.has(statement.type)) continue;
    for (const name of importLocalNames(statement)) names.add(name);
  }
  return names;
}

/** The caught expression: an `as_pattern`'s first named child, otherwise the value itself. */
function caughtExpression(value: SyntaxNode): SyntaxNode | undefined {
  return value.type === 'as_pattern' ? value.namedChildren[0] : value;
}

function isImportErrorHandler(clause: SyntaxNode): boolean {
  const value = clause.childForFieldName('value');
  if (value === null) return false;
  const caught = caughtExpression(value);
  if (caught === undefined) return false;
  if (caught.type === 'identifier') return FALLBACK_ERRORS.has(caught.text);
  if (caught.type !== 'tuple') return false;
  return caught.namedChildren.some(
    (child) => child.type === 'identifier' && FALLBACK_ERRORS.has(child.text),
  );
}

function definitionName(node: SyntaxNode): readonly string[] {
  const name = node.childForFieldName('name');
  return name?.type === 'identifier' && name.text !== '' ? [name.text] : [];
}

/** Target names of an assignment, then of its `right` while that is an assignment too. */
function collectChainedTargets(assignment: SyntaxNode, out: string[]): void {
  collectTargetNames(assignment.childForFieldName('left'), out);
  const right = assignment.childForFieldName('right');
  if (right?.type === 'assignment') collectChainedTargets(right, out);
}

/** The names a scope statement binds, in source order. Anything else binds none. */
function boundNames(statement: SyntaxNode): readonly string[] {
  if (IMPORT_STATEMENTS.has(statement.type)) return importLocalNames(statement);
  if (statement.type === 'decorated_definition') {
    const definition = statement.childForFieldName('definition');
    return definition === null ? [] : boundNames(definition);
  }
  if (statement.type === 'function_definition' || statement.type === 'class_definition') {
    return definitionName(statement);
  }
  if (statement.type === 'type_alias_statement') {
    const name = typeAliasNameNode(statement);
    return name !== undefined && name.text !== '' ? [name.text] : [];
  }
  if (statement.type !== 'expression_statement') return [];
  const names: string[] = [];
  for (const child of statement.namedChildren) {
    if (child.type === 'assignment') collectChainedTargets(child, names);
  }
  return names;
}

function tryFallbackEntries(tryNode: SyntaxNode): readonly ImportFallback[] {
  const imported = importNamesIn(scopeStatements(tryNode.childForFieldName('body')));
  if (imported.size === 0) return [];
  const entries: ImportFallback[] = [];
  for (const clause of tryNode.namedChildren) {
    if (clause.type !== 'except_clause' || !isImportErrorHandler(clause)) continue;
    const block = clause.namedChildren.find((child) => child.type === 'block') ?? null;
    for (const statement of scopeStatements(block)) {
      const names = boundNames(statement).filter((name) => imported.has(name));
      if (names.length > 0) entries.push({ statement, names });
    }
  }
  return entries;
}

/**
 * Try statements found by typeCheckingBlocks' walk. `enterNested` false stops at a
 * `function_definition`, `class_definition` or `decorated_definition` (a body's own scope).
 * A try's entries are emitted before those of a try inside it.
 */
function collectImportFallbacks(root: SyntaxNode, enterNested: boolean): readonly ImportFallback[] {
  const entries: ImportFallback[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'try_statement') {
      for (const entry of tryFallbackEntries(node)) entries.push(entry);
    }
    for (const child of node.namedChildren) {
      if (!STATEMENT_CONTAINERS.has(child.type)) continue;
      if (!enterNested && NESTED_SCOPE.has(child.type)) continue;
      visit(child);
    }
  };
  visit(root);
  return entries;
}

/**
 * The import fallbacks of a file (controller decision 166): a `try:` whose body imports a name and
 * whose `except ImportError:` handler binds it again (argparse.py's gettext fallbacks, zoneinfo's
 * `_zoneinfo`, dbm's `ndbm = None`). On the normal path the handler never runs.
 *
 * Every `try_statement` found at any depth by typeCheckingBlocks' walk (from `root`, entering only
 * statement containers, never an ERROR node or an expression), in source order (pre-order: a try
 * statement's entries before those of a try statement inside it):
 * - its IMPORT NAMES: the local names (classifyImport's `binding.local`; a wildcard and an empty name
 *   give none) of each import statement among the SCOPE STATEMENTS of its `body` field;
 * - its HANDLERS: each of its `except_clause` children (an `except*` clause is the same node in the
 *   pinned grammar) whose CAUGHT expression (its `value` field, or that field's first named child
 *   when the field is an `as_pattern`, `except ImportError as e:`) is an `identifier` whose text is
 *   `ImportError` or `ModuleNotFoundError`, or a `tuple` with such an identifier among its named
 *   children. A bare `except:`, any other name (`Exception`), an `attribute` (`builtins.ImportError`),
 *   a `parenthesized_expression` (`(ImportError)`) and a tuple inside the tuple are not; an
 *   `else_clause` or `finally_clause` never is;
 * - for each handler in order, each of the SCOPE STATEMENTS of its `block` child whose BOUND NAMES
 *   include an import name: one entry `{ statement, names }`, `names` those bound names that are
 *   import names, in order.
 * No entry when the import names are empty. A statement may be in two entries (a try statement in a
 * handler of another).
 *
 * The SCOPE STATEMENTS of a block: its named children in order, each compound statement among them
 * replaced in place by what compoundChildren gives for it, recursively; so a statement inside an `if`
 * or a nested `try` counts, and a def's or class's body (its own scope) never does. The BOUND NAMES
 * of a statement:
 * - an import statement (`import_statement`, `import_from_statement`, `future_import_statement`): its
 *   local names as above;
 * - a `function_definition` or `class_definition`: its `name` identifier's text when not `''`; a
 *   `decorated_definition`: its `definition` field's;
 * - an `expression_statement`: for each named child that is an `assignment`, the target names
 *   (functionScope's rule) of its `left` field, then of its `right` field's `left` while that field is
 *   an `assignment` too (a chained `a = b = None` binds a, then b);
 * - a `type_alias_statement`: its name, as classifyTypeAlias reads it, when not `''`;
 * - anything else (an augmented assignment, a for target, a with item, a walrus, del, a case pattern,
 *   an ERROR): none.
 */
function importFallbacks(root: SyntaxNode): readonly ImportFallback[] {
  return collectImportFallbacks(root, true);
}

// ── The statement hook (CPG layers phase 2, BMO-159; ND-14, controller decisions 220 and 231) ──

/** Named children that are statements: a `comment` is never one. */
function statementsIn(block: SyntaxNode | null): readonly SyntaxNode[] {
  if (block === null) return [];
  return block.namedChildren.filter((child) => child.type !== 'comment');
}

function blockChild(node: SyntaxNode): SyntaxNode | null {
  return node.namedChildren.find((child) => child.type === 'block') ?? null;
}

function elseStatements(node: SyntaxNode): readonly SyntaxNode[] {
  const clause = node.namedChildren.find((child) => child.type === 'else_clause');
  return clause === undefined ? [] : statementsIn(clause.childForFieldName('body'));
}

/** `ERROR`, or a zero-width named node, at `node` or anywhere under it. */
function isDamaged(node: SyntaxNode): boolean {
  if (node.type === 'ERROR' || node.startIndex === node.endIndex) return true;
  return node.namedChildren.some((child) => isDamaged(child));
}

/** The `string_start` letters before the opening quote (`rf`, `b`, empty). */
function stringPrefix(node: SyntaxNode): string {
  const start = node.namedChildren.find((child) => child.type === 'string_start');
  const text = start?.text ?? '';
  const quote = text.search(/['"]/);
  return quote === -1 ? text : text.slice(0, quote);
}

/**
 * The value is empty: the text between the quotes is nothing, or (not raw) only line-continuation
 * escapes, `\` then a newline (`\r\n` too). Read from the text, not `string_content`: the grammar puts
 * a raw string's trailing backslash-newline in `string_end`, and a raw string's backslash is content.
 */
function stringIsEmpty(node: SyntaxNode): boolean {
  const { body, raw } = stringBody(node);
  return raw ? body === '' : /^(\\\r?\n)*$/.test(body);
}

/** The text between the quotes of one `string`, and whether it is raw (`r`/`R`: a backslash is content). */
function stringBody(part: SyntaxNode): { body: string; raw: boolean } {
  const prefix = stringPrefix(part);
  const quoted = part.text.slice(prefix.length);
  const quote = /^("""|'''|"|')/.exec(quoted)?.[0] ?? '';
  return {
    body: quoted.slice(quote.length, quoted.length - quote.length),
    raw: /[rR]/.test(prefix),
  };
}

/**
 * A `string` part CPython reads as a str or bytes constant: no `interpolation`, and no `f`/`F` nor
 * `t`/`T` letter in its prefix (L5e, decision 324: a template string is a Template object, not a
 * constant).
 */
function isStringLiteral(node: SyntaxNode): boolean {
  if (node.namedChildren.some((child) => child.type === 'interpolation')) return false;
  return !/[fFtT]/.test(stringPrefix(node));
}

/** `parenthesized_expression` wrappers only; a trailing comma is a tuple, not one of these. */
export function unwrapParens(node: SyntaxNode): SyntaxNode {
  let current = node;
  while (current.type === 'parenthesized_expression') {
    const inner = current.namedChildren.filter((child) => child.type !== 'comment');
    if (inner.length !== 1 || inner[0] === undefined) return current;
    current = inner[0];
  }
  return current;
}

/** CPython's `ast.Constant` after parentheses are removed. A tuple of literals is not one. */
function isLiteral(node: SyntaxNode): boolean {
  const inner = unwrapParens(node);
  switch (inner.type) {
    case 'integer':
    case 'float':
    case 'true':
    case 'false':
    case 'none':
    case 'ellipsis':
      return true;
    case 'string':
      return isStringLiteral(inner);
    case 'concatenated_string': {
      const parts = inner.namedChildren.filter((child) => child.type !== 'comment');
      return (
        parts.length > 0 && parts.every((part) => part.type === 'string' && isStringLiteral(part))
      );
    }
    default:
      return false;
  }
}

/** The number a literal's text denotes: `_` and a trailing `j`/`J`/`l`/`L` stripped, then `Number`. */
function numberValue(text: string): number {
  return Number(text.replaceAll('_', '').replace(/[jJlL]$/, ''));
}

/**
 * Truth of an `integer` or `float` literal: false when the number its text denotes is 0, `undefined`
 * when its text denotes no number.
 */
function numberTruth(node: SyntaxNode): boolean | undefined {
  const value = numberValue(node.text);
  return Number.isNaN(value) ? undefined : value !== 0;
}

/**
 * CPython's constant-folding limits (Python/ast_opt.c), one row per release. L5d (decisions 306, 311)
 * reads only `CPYTHON_312`; the per-version table of BMO-160 adds rows, nothing else is version-keyed.
 * - `maxIntBits`: MAX_INT_SIZE, 128 (bits, for `*`, `**` and `<<` on ints);
 * - `maxStrSize`: MAX_STR_SIZE, 4096 (characters or bytes, for repeating a str or bytes);
 * - `jumpFoldsFString`: the compiler folds the jump of an f-string with no interpolation and
 *   non-empty text (it compiles to one `LOAD_CONST`).
 */
export interface FoldRules {
  readonly release: string;
  readonly maxIntBits: number;
  readonly maxStrSize: number;
  readonly jumpFoldsFString: boolean;
}

export const CPYTHON_312: FoldRules = {
  release: '3.12',
  maxIntBits: 128,
  maxStrSize: 4096,
  jumpFoldsFString: true,
};

/**
 * What a condition's jump can do (L5d, decisions 306 and 311): `canTrue` / `canFalse`, the exits the
 * compiler keeps, and `evaluates`, the condition runs an instruction of its own (so it can raise).
 * An exit is lost only when CPython 3.12 loses it at optimize 0 AND at optimize 1 (`python -O`), with
 * warnings ignored and raised (`-W error`): the graph cannot know either mode, and keeping an exit only
 * over-approximates (decision 311, D1).
 *
 * STAGE A, `foldConstant` (Python/ast_opt.c): the constant a subtree folds to, or `undefined` when
 * CPython does not fold it or L5d does not reproduce the fold exactly ("when unsure, do not fold": an
 * `undefined` leaf keeps both exits, which never calls live code dead). Parentheses are removed. Kinds:
 * - an `integer` with no `j`/`J` is an int (`_` removed; `0x`, `0o`, `0b` in either case); with `j`/`J`
 *   a complex, a `float` a float (with `j`/`J` a complex), each by its truth only (`numberTruth`);
 *   `true`/`false` a bool, which is the int 1/0 in arithmetic; `none`; `ellipsis`;
 * - a `string` or `concatenated_string` `isLiteral` accepts: a str, or a bytes when every part has a
 *   `b`/`B` prefix (str and bytes mixed is `undefined`), empty by `stringIsEmpty` (every part empty).
 *   Its length is known only when no part's text between the quotes holds a backslash (or the part is
 *   raw, `r`/`R`): then it is the count of code points; otherwise only empty or not is known;
 * - a `tuple` whose elements all fold (no `*` element): a tuple. `()` is the empty tuple;
 * - `not_operator`: its argument folds: the bool `not truth`;
 * - `unary_operator` on a folded argument: `-` and `+` on an int or bool give the int `-v`, `v`; `~` on
 *   an int (not a bool) gives `-v - 1`; `-` and `+` on a float or complex keep its kind and truth;
 *   anything else `undefined` (`~1.0`, `-"a"`, `-None`: CPython's fold raises, so it keeps the node;
 *   `~True`: CPython 3.12 folds it with a DeprecationWarning, and under `-W error`, a mode the graph
 *   cannot know as it cannot know `-O`, it keeps the node: round two, reviewer A #10);
 * - `binary_operator`, both sides folded:
 *   - int (or bool) with int (or bool), `a op b`: `+`, `-`, `&`, `|`, `^` always; `*` unless both are
 *     non-zero and bits(a) + bits(b) > maxIntBits; `//` and `%` floored (Python: the remainder takes the
 *     divisor's sign) unless b is 0; `**` when b >= 0, unless a is non-zero, b > 0 and bits(a) >
 *     floor(maxIntBits / b); `<<` when b >= 0, unless both are non-zero and (b > maxIntBits or bits(a) >
 *     maxIntBits - b); `>>` (floored) when b >= 0. bits(v) is the bit length of |v| (0 for 0). `/` and
 *     `@` are `undefined` (a float result: a residual);
 *   - str + str, bytes + bytes: their concatenation (empty when both are; the length known when both
 *     are);
 *   - an int (or bool) n and a str or bytes s, either order (`*`): s empty and |n| < 2**63 give the
 *     empty value; s not empty with a known length L, 0 <= n and n * L <= maxStrSize give a value of
 *     length n * L; anything else `undefined`;
 *   - any other pair or operator `undefined` (floats, tuples, `%` on a str);
 * - anything else `undefined`: a name (`__debug__` too: stage B), a subscript (a residual), a call, a
 *   comparison, `and`/`or`, a conditional expression, a walrus, an f-string, a list, dict or set.
 * Truth of a constant: an int non-zero, a bool itself, a float or complex its truth, a str or bytes not
 * empty, a tuple not empty, `None` false, `...` true.
 *
 * STAGE B, `conditionOutcome` (compile.c `compiler_jump_if`, for if, elif, while, assert and a case
 * guard), on a node with parentheses removed:
 * - `not_operator`: its argument's outcome with `canTrue` and `canFalse` swapped;
 * - `boolean_operator` `and`: L the left's outcome; when L cannot be true, L itself; else with R the
 *   right's: canTrue R.canTrue, canFalse L.canFalse or R.canFalse, evaluates L's or R's. `or` the same
 *   with true and false exchanged (tree-sitter nests a chain; the outcome is the same);
 * - `conditional_expression` `b if t else o`: T the test's outcome; b's outcome counts when T can be
 *   true, o's when T can be false; the exits are the union of those counted, evaluates T's or a counted
 *   one's;
 * - a node that folds (stage A): only its truth's exit, evaluates nothing;
 * - the identifier `__debug__`: both exits, evaluates nothing (True at optimize 0, False at 1; D1);
 * - with `jumpFoldsFString`: a `string`, or a `concatenated_string` of `string`s, with an `f`/`F` part, no
 *   `interpolation`, no `b`/`B` part, and not empty by `stringIsEmpty` on some part: only the true exit,
 *   evaluates nothing (`f''` is not folded);
 * - anything else: both exits, evaluates.
 * `__debug__` as a both-exit leaf can keep an exit both modes lose (`__debug__ and not __debug__`): a
 * residual on the safe side.
 */
export interface Outcome {
  readonly canTrue: boolean;
  readonly canFalse: boolean;
  readonly evaluates: boolean;
}

type Const =
  | { readonly kind: 'int'; readonly value: bigint; readonly bool: boolean }
  | { readonly kind: 'float'; readonly truth: boolean } // a float or a complex: its truth only
  | {
      readonly kind: 'str' | 'bytes';
      readonly empty: boolean;
      readonly length: number | undefined;
    }
  | { readonly kind: 'tuple'; readonly items: readonly Const[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'ellipsis' };

const int = (value: bigint, bool = false): Const => ({ kind: 'int', value, bool });

/**
 * The bit length of |value|. It reads 1 for 0: `*`, `**` and `<<` never measure a 0, and `>>` uses it only
 * to cap the shift.
 */
function bitLength(value: bigint): bigint {
  return BigInt((value < 0n ? -value : value).toString(2).length);
}

// REAL
function constantTruth(value: Const): boolean {
  switch (value.kind) {
    case 'int':
      return value.value !== 0n;
    case 'float':
      return value.truth;
    case 'str':
    case 'bytes':
      return !value.empty;
    case 'tuple':
      return value.items.length > 0;
    case 'none':
      return false;
    default:
      return true;
  }
}

function foldNumber(node: SyntaxNode): Const | undefined {
  const text = node.text.replaceAll('_', ''); // a Python 2 `l`/`L` long is no BigInt text: undefined
  if (node.type === 'float' || /[jJ]$/.test(text)) {
    const truth = numberTruth(node);
    return truth === undefined ? undefined : { kind: 'float', truth };
  }
  try {
    return int(
      BigInt(text.replace(/^0([XOB])/, (_m, letter: string) => `0${letter.toLowerCase()}`)),
    );
  } catch {
    return undefined;
  }
}

function foldString(node: SyntaxNode): Const | undefined {
  if (!isLiteral(node)) return undefined;
  const parts =
    node.type === 'string' ? [node] : node.namedChildren.filter((child) => child.type === 'string');
  const prefixes = parts.map((part) => stringPrefix(part));
  const bytes = prefixes.every((prefix) => /[bB]/.test(prefix));
  if (!bytes && prefixes.some((prefix) => /[bB]/.test(prefix))) return undefined;
  let length: number | undefined = 0;
  for (const part of parts) {
    const { body, raw } = stringBody(part);
    const known = raw || !body.includes('\\');
    length = length === undefined || !known ? undefined : length + Array.from(body).length;
  }
  return {
    kind: bytes ? 'bytes' : 'str',
    empty: parts.every((part) => stringIsEmpty(part)),
    length,
  };
}

function foldUnary(node: SyntaxNode, rules: FoldRules): Const | undefined {
  const operator = node.childForFieldName('operator')?.type;
  const value = foldConstant(node.childForFieldName('argument'), rules);
  if (value === undefined) return undefined;
  if (value.kind === 'int') {
    if (operator === '-') return int(-value.value);
    if (operator === '+') return int(value.value);
    if (operator === '~' && !value.bool) return int(-value.value - 1n);
    return undefined;
  }
  if (value.kind === 'float' && (operator === '-' || operator === '+')) {
    return value;
  }
  return undefined;
}

function foldIntegers(a: bigint, operator: string, b: bigint, rules: FoldRules): Const | undefined {
  const maxBits = BigInt(rules.maxIntBits);
  switch (operator) {
    case '+':
      return int(a + b);
    case '-':
      return int(a - b);
    case '&':
      return int(a & b);
    case '|':
      return int(a | b);
    case '^':
      return int(a ^ b);
    case '*':
      if (a !== 0n && b !== 0n && bitLength(a) + bitLength(b) > maxBits) return undefined;
      return int(a * b);
    case '//':
    case '%': {
      if (b === 0n) return undefined;
      let quotient = a / b;
      if (a % b !== 0n && a < 0n !== b < 0n) quotient -= 1n;
      return int(operator === '//' ? quotient : a - b * quotient);
    }
    case '**':
      if (b < 0n) return undefined;
      if (a === 0n) return int(b === 0n ? 1n : 0n);
      if (b > 0n && bitLength(a) > maxBits / b) return undefined;
      return int(a ** b);
    case '<<':
      if (b < 0n) return undefined;
      if (a === 0n || b === 0n) return int(a);
      if (b > maxBits || bitLength(a) > maxBits - b) return undefined;
      return int(a << b);
    case '>>': {
      if (b < 0n) return undefined;
      const bits = bitLength(a);
      return int(a >> (b > bits ? bits + 1n : b));
    }
    default:
      return undefined;
  }
}

function foldRepeat(count: bigint, text: Const, rules: FoldRules): Const | undefined {
  if (text.kind !== 'str' && text.kind !== 'bytes') return undefined;
  if (text.empty) {
    const abs = count < 0n ? -count : count;
    return abs < 2n ** 63n ? { kind: text.kind, empty: true, length: 0 } : undefined;
  }
  if (text.length === undefined || count < 0n) return undefined;
  const total = count * BigInt(text.length);
  if (total > BigInt(rules.maxStrSize)) return undefined;
  return { kind: text.kind, empty: total === 0n, length: Number(total) };
}

function foldBinary(node: SyntaxNode, rules: FoldRules): Const | undefined {
  const operator = node.childForFieldName('operator')?.type;
  const left = foldConstant(node.childForFieldName('left'), rules);
  const right =
    left === undefined ? undefined : foldConstant(node.childForFieldName('right'), rules);
  if (operator === undefined || left === undefined || right === undefined) return undefined;
  if (left.kind === 'int' && right.kind === 'int') {
    return foldIntegers(left.value, operator, right.value, rules);
  }
  if ((left.kind === 'str' || left.kind === 'bytes') && right.kind === left.kind) {
    if (operator !== '+') return undefined;
    const length =
      left.length === undefined || right.length === undefined
        ? undefined
        : left.length + right.length;
    return { kind: left.kind, empty: left.empty && right.empty, length };
  }
  if (operator !== '*') return undefined;
  if (left.kind === 'int') return foldRepeat(left.value, right, rules);
  if (right.kind === 'int') return foldRepeat(right.value, left, rules);
  return undefined;
}

function foldTuple(node: SyntaxNode, rules: FoldRules): Const | undefined {
  const items: Const[] = [];
  for (const child of node.namedChildren) {
    if (child.type === 'comment') continue;
    const value = foldConstant(child, rules);
    if (value === undefined) return undefined;
    items.push(value);
  }
  return { kind: 'tuple', items };
}

/** STAGE A (see `Outcome`): the constant `node` folds to, or `undefined`. */
// REAL
function foldConstant(node: SyntaxNode | null, rules: FoldRules): Const | undefined {
  if (node === null) return undefined;
  const inner = unwrapParens(node);
  switch (inner.type) {
    case 'integer':
    case 'float':
      return foldNumber(inner);
    case 'true':
      return int(1n, true);
    case 'false':
      return int(0n, true);
    case 'none':
      return { kind: 'none' };
    case 'ellipsis':
      return { kind: 'ellipsis' };
    case 'string':
    case 'concatenated_string':
      return foldString(inner);
    case 'tuple':
      return foldTuple(inner, rules);
    case 'not_operator': {
      const value = foldConstant(inner.childForFieldName('argument'), rules);
      return value === undefined ? undefined : int(constantTruth(value) ? 0n : 1n, true);
    }
    case 'unary_operator':
      return foldUnary(inner, rules);
    case 'binary_operator':
      return foldBinary(inner, rules);
    default:
      return undefined;
  }
}

const BOTH: Outcome = { canTrue: true, canFalse: true, evaluates: true };

/**
 * An `f`-prefixed string, or concatenation of strings, that the compiler's jump folds to true. None of
 * its parts has a `t`/`T` prefix letter (L5e: a template string is never folded; CPython rejects a
 * t-string concatenated with an f-string).
 */
function isFoldedFString(node: SyntaxNode): boolean {
  const parts =
    node.type === 'string'
      ? [node]
      : node.type === 'concatenated_string'
        ? node.namedChildren.filter((child) => child.type !== 'comment')
        : [];
  if (parts.length === 0 || parts.some((part) => part.type !== 'string')) return false;
  const prefixes = parts.map((part) => stringPrefix(part));
  return (
    prefixes.some((prefix) => /[fF]/.test(prefix)) &&
    !prefixes.some((prefix) => /[bBtT]/.test(prefix)) &&
    !parts.some((part) => part.namedChildren.some((child) => child.type === 'interpolation')) &&
    parts.some((part) => !stringIsEmpty(part))
  );
}

// REAL
export function conditionOutcome(condition: SyntaxNode | null, rules: FoldRules): Outcome {
  if (condition === null) return BOTH;
  const node = unwrapParens(condition);
  if (node.type === 'not_operator') {
    const inner = conditionOutcome(node.childForFieldName('argument'), rules);
    return { canTrue: inner.canFalse, canFalse: inner.canTrue, evaluates: inner.evaluates };
  }
  if (node.type === 'boolean_operator') {
    // The grammar's only boolean operators are `and` and `or`.
    const and = node.childForFieldName('operator')?.type === 'and';
    const left = conditionOutcome(node.childForFieldName('left'), rules);
    // `and` reaches its right operand only when the left can be true, `or` only when it can be false.
    if (!(and ? left.canTrue : left.canFalse)) return left;
    const right = conditionOutcome(node.childForFieldName('right'), rules);
    const evaluates = left.evaluates || right.evaluates;
    return and
      ? { canTrue: right.canTrue, canFalse: left.canFalse || right.canFalse, evaluates }
      : { canTrue: left.canTrue || right.canTrue, canFalse: right.canFalse, evaluates };
  }
  if (node.type === 'conditional_expression') {
    const [body, test, alternative] = node.namedChildren.filter(
      (child) => child.type !== 'comment',
    );
    if (body === undefined || test === undefined || alternative === undefined) return BOTH;
    const tested = conditionOutcome(test, rules);
    const counted: Outcome[] = [];
    if (tested.canTrue) counted.push(conditionOutcome(body, rules));
    if (tested.canFalse) counted.push(conditionOutcome(alternative, rules));
    return {
      canTrue: counted.some((outcome) => outcome.canTrue),
      canFalse: counted.some((outcome) => outcome.canFalse),
      evaluates: tested.evaluates || counted.some((outcome) => outcome.evaluates),
    };
  }
  const folded = foldConstant(node, rules);
  if (folded !== undefined) {
    const truth = constantTruth(folded);
    return { canTrue: truth, canFalse: !truth, evaluates: false };
  }
  if (node.type === 'identifier' && node.text === '__debug__') {
    return { canTrue: true, canFalse: true, evaluates: false };
  }
  if (rules.jumpFoldsFString && isFoldedFString(node)) {
    return { canTrue: true, canFalse: false, evaluates: false };
  }
  return BOTH;
}

/** `truth` true when only the true exit is kept, false when only the false one, else `undefined`. */
function outcomeTruth(outcome: Outcome): boolean | undefined {
  if (outcome.canTrue && !outcome.canFalse) return true;
  if (outcome.canFalse && !outcome.canTrue) return false;
  return undefined;
}

/** An if's, elif's or while's facts: `truth` by `outcomeTruth`, `raises` when it evaluates. */
function conditionFacts(condition: SyntaxNode | null): {
  raises: boolean;
  truth: boolean | undefined;
} {
  const outcome = conditionOutcome(condition, CPYTHON_312);
  return { raises: outcome.evaluates, truth: outcomeTruth(outcome) };
}

/**
 * An assert raises unless its test, at optimize 0, only ever ends true and evaluates nothing
 * (`assert not False`, `assert (1,)`). `conditionOutcome` treats `__debug__` as both exits here too: a
 * safe over-approximation. Its `next` edge always stays: at optimize 1 the assert is dropped (D1).
 */
// REAL
function assertRaises(node: SyntaxNode): boolean {
  const test = node.namedChildren.find((child) => child.type !== 'comment') ?? null;
  const outcome = conditionOutcome(test, CPYTHON_312);
  return !(outcome.canTrue && !outcome.canFalse && !outcome.evaluates);
}

/**
 * A str literal by CPython's docstring rule (not `isLiteral`: a `b`/`B` prefix is a bytes constant,
 * which evaluates). Parentheses removed. A `t`/`T` part makes it no docstring (L5e: CPython 3.14
 * compiles a first statement `t'doc'` as BUILD_TEMPLATE, POP_TOP, and `__doc__` stays None).
 */
function isDocstring(node: SyntaxNode): boolean {
  const inner = unwrapParens(node);
  if (inner.type === 'string') return !/[bBfFtT]/.test(stringPrefix(inner));
  if (inner.type !== 'concatenated_string') return false;
  const parts = inner.namedChildren.filter((child) => child.type !== 'comment');
  return (
    parts.length > 0 &&
    parts.every((part) => part.type === 'string' && !/[bBfFtT]/.test(stringPrefix(part)))
  );
}

/** A comma, then only whitespace, before the closing `)`: `(a,)` is a tuple, `(a)` is not. */
function hasTrailingComma(node: SyntaxNode): boolean {
  return /,\s*\)\s*$/.test(node.text);
}

/** An identifier, or `(a)`: one pattern and no trailing comma. `(a,)` is a tuple. */
function isNameTarget(node: SyntaxNode): boolean {
  if (node.type === 'identifier') return true;
  if (node.type !== 'tuple_pattern' && node.type !== 'parenthesized_expression') return false;
  if (hasTrailingComma(node)) return false;
  const inner = node.namedChildren.filter((child) => child.type !== 'comment');
  return inner.length === 1 && inner[0] !== undefined && isNameTarget(inner[0]);
}

/** Every `left` of an assignment chain, and the last `right` (null when the chain has no value). */
function chainAssignment(assignment: SyntaxNode): {
  targets: SyntaxNode[];
  value: SyntaxNode | null;
} {
  const targets: SyntaxNode[] = [];
  let current: SyntaxNode | null = assignment;
  let value: SyntaxNode | null = null;
  while (current?.type === 'assignment') {
    const left = current.childForFieldName('left');
    if (left !== null) targets.push(left);
    value = current.childForFieldName('right');
    current = value;
  }
  return { targets, value };
}

function assignmentMayRaise(assignment: SyntaxNode): boolean {
  const { targets, value } = chainAssignment(assignment);
  if (targets.length === 0 || value === null || !targets.every(isNameTarget)) return true;
  return !isLiteral(value);
}

function annMayRaise(assignment: SyntaxNode): boolean {
  const left = assignment.childForFieldName('left');
  if (left?.type !== 'identifier') return true;
  const { value } = chainAssignment(assignment);
  return value !== null && !isLiteral(value);
}

function returnMayRaise(node: SyntaxNode): boolean {
  const values = node.namedChildren.filter((child) => child.type !== 'comment');
  if (values.length === 0) return false;
  return !(values.length === 1 && values[0] !== undefined && isLiteral(values[0]));
}

/** The clause's `value` (an `as_pattern` when it binds), and a Python 2 `except E, e` target. */
function exceptValues(clause: SyntaxNode): SyntaxNode[] {
  return clause.namedChildren.filter((child) => child.type !== 'block' && child.type !== 'comment');
}

/** Decision 235.1: any except value can raise, a literal included; a bare `except:` cannot. */
function exceptMayRaise(clause: SyntaxNode): boolean {
  return exceptValues(clause).length > 0;
}

/** `except *E` and `except* E`: the text after `except` and any whitespace starts with `*`. */
function isExceptStar(clause: SyntaxNode): boolean {
  const matched = /^except\s*/.exec(clause.text);
  return matched !== null && clause.text.startsWith('*', matched[0].length);
}

/** Nodes whose calls running the statement never evaluates: damage and a type alias. */
const NOT_RUN: ReadonlySet<string> = new Set(['ERROR', 'type_alias_statement']);

/**
 * Calls `classifyExpression` emits, in source pre-order, through the parts that run now.
 * A CALL's named children are walked too. A def statement runs its decorators and parameter defaults;
 * a class statement its decorators, superclass list and body statements (decision 350). Never an
 * annotation `type`, a return type, type parameters, a `lambda` body, a `generator_expression` past
 * its first iterable or a type alias statement (its value and type parameters are lazy). `ERROR` nodes
 * are skipped.
 */
function collectCalls(roots: readonly (SyntaxNode | null)[]): readonly SyntaxNode[] {
  const calls: SyntaxNode[] = [];
  const decorator = (node: SyntaxNode): void => {
    const verdict = classifyExpression(node);
    if (verdict?.emits === 'CALL') {
      calls.push(node);
      for (const part of verdict.walkInto ?? verdict.args.map((arg) => arg.node)) visit(part);
    } else if (verdict?.emits === 'none' && verdict.descend === 'into') {
      for (const part of verdict.walkInto) visit(part);
    }
  };
  const visit = (node: SyntaxNode | null): void => {
    if (node === null || NOT_RUN.has(node.type)) return;
    if (node.type === 'decorated_definition') {
      for (const child of node.namedChildren) {
        if (child.type === 'decorator') decorator(child);
      }
      visit(node.childForFieldName('definition'));
    } else if (node.type === 'function_definition') {
      for (const param of node.childForFieldName('parameters')?.namedChildren ?? []) {
        if (param.type === 'default_parameter' || param.type === 'typed_default_parameter') {
          visit(param.childForFieldName('value'));
        }
      }
    } else if (node.type === 'class_definition') {
      visit(node.childForFieldName('superclasses'));
      for (const child of node.childForFieldName('body')?.namedChildren ?? []) visit(child);
    } else if (node.type === 'lambda') {
      visit(node.childForFieldName('parameters'));
    } else if (node.type === 'generator_expression') {
      const first = node.namedChildren.find((child) => child.type === 'for_in_clause');
      visit(first?.childForFieldName('right') ?? null);
    } else if (node.type === 'assignment' && node.childForFieldName('type') !== null) {
      visit(node.childForFieldName('left'));
      visit(node.childForFieldName('right'));
    } else {
      if (classifyExpression(node)?.emits === 'CALL') calls.push(node);
      for (const child of node.namedChildren) visit(child);
    }
  };
  for (const root of roots) visit(root);
  return calls;
}

function makeHeader(
  node: SyntaxNode,
  raises: boolean,
  roots: readonly (SyntaxNode | null)[],
): Header {
  return { node, raises, calls: collectCalls(roots) };
}

/** `_` inside a `union_pattern` is an anonymous token, so it covers no named child. */
function unionHasWildcard(union: SyntaxNode): boolean {
  const text = union.text;
  const masked = text.split('');
  const start = union.startIndex;
  for (const child of union.namedChildren) {
    const from = Math.max(0, child.startIndex - start);
    const to = Math.min(masked.length, child.endIndex - start);
    for (let index = from; index < to; index += 1) masked[index] = ' ';
  }
  return masked
    .join('')
    .split('|')
    .some((arm) => arm.trim() === '_');
}

function unionIsIrrefutable(union: SyntaxNode): boolean {
  if (union.namedChildren.some((child) => isIrrefutablePattern(child))) return true;
  return unionHasWildcard(union);
}

/** `(p)` with one pattern and no trailing comma. `(p,)` always can fail to match. */
function parenGroupIrrefutable(tuple: SyntaxNode): boolean {
  if (hasTrailingComma(tuple)) return false;
  const inner = tuple.namedChildren.filter((child) => child.type !== 'comment');
  return inner.length === 1 && inner[0] !== undefined && isIrrefutablePattern(inner[0]);
}

/** The doc's irrefutable patterns only: a sequence, mapping, class, value or literal one can fail. */
function isIrrefutablePattern(node: SyntaxNode): boolean {
  const named = node.namedChildren.filter((child) => child.type !== 'comment');
  const only = named.length === 1 ? named[0] : undefined;
  switch (node.type) {
    case 'case_pattern':
      if (named.length === 0) return node.text.trim() === '_';
      return only !== undefined && isIrrefutablePattern(only);
    case 'dotted_name':
      return only?.type === 'identifier';
    case 'as_pattern': {
      const inner = named.find((child) => child.type === 'case_pattern');
      return inner !== undefined && isIrrefutablePattern(inner);
    }
    case 'union_pattern':
      return unionIsIrrefutable(node);
    case 'tuple_pattern':
      return parenGroupIrrefutable(node);
    default:
      return false;
  }
}

function isIrrefutableCase(clause: SyntaxNode, guardTruth: boolean | undefined): boolean {
  if (clause.childForFieldName('guard') !== null && guardTruth !== true) return false;
  const patterns = clause.namedChildren.filter((child) => child.type === 'case_pattern');
  const pattern = patterns.length === 1 ? patterns[0] : undefined;
  return pattern !== undefined && isIrrefutablePattern(pattern);
}

function readBranch(node: SyntaxNode): Branch {
  const condition = node.childForFieldName('condition');
  const facts = conditionFacts(condition);
  return {
    header: makeHeader(node, facts.raises, condition === null ? [] : [condition]),
    truth: facts.truth,
    body: statementsIn(node.childForFieldName('consequence')),
  };
}

function readHandler(clause: SyntaxNode): Handler {
  const values = exceptValues(clause);
  return {
    header: makeHeader(clause, exceptMayRaise(clause), values),
    catchAll: clause.childForFieldName('value') === null,
    body: statementsIn(blockChild(clause)),
  };
}

/**
 * A case (L5d, decision 311 D2): its guard is the `guard` field's `if_clause`, whose one named child
 * (comments aside) is the guard's expression. `truth` is that expression's `outcomeTruth` (undefined with
 * no guard). `irrefutable`: one irrefutable pattern and either no guard or a guard whose `truth` is true
 * (`case _ if True:` ends the chain). The header always raises.
 */
// REAL
function readCase(clause: SyntaxNode): Case {
  const guard = clause.childForFieldName('guard');
  const guardNodes = guard?.namedChildren.filter((child) => child.type !== 'comment') ?? [];
  const guardExpression = guardNodes.length === 1 ? guardNodes[0] : undefined;
  const truth =
    guardExpression === undefined
      ? undefined
      : outcomeTruth(conditionOutcome(guardExpression, CPYTHON_312));
  const patterns = clause.namedChildren.filter((child) => child.type === 'case_pattern');
  return {
    header: makeHeader(clause, true, guard === null ? patterns : [...patterns, guard]),
    irrefutable: isIrrefutableCase(clause, truth),
    truth,
    body: statementsIn(clause.childForFieldName('consequence')),
  };
}

function readExpressionStatement(node: SyntaxNode): StatementShape {
  const inner = node.namedChildren.filter((child) => child.type !== 'comment');
  const child = inner.length === 1 ? inner[0] : undefined;
  if (child?.type === 'assignment') {
    const annotated = child.childForFieldName('type') !== null;
    return {
      kind: 'statement',
      type: annotated ? 'ann_assignment' : 'assignment',
      header: makeHeader(node, annotated ? annMayRaise(child) : assignmentMayRaise(child), [node]),
    };
  }
  if (child?.type === 'augmented_assignment') {
    return { kind: 'statement', type: 'aug_assignment', header: makeHeader(node, true, [node]) };
  }
  const literal = child !== undefined && inner.length === 1 && isLiteral(child);
  return { kind: 'statement', type: 'expression', header: makeHeader(node, !literal, [node]) };
}

function readIf(node: SyntaxNode): StatementShape {
  const branches: [Branch, ...Branch[]] = [readBranch(node)];
  for (const child of node.namedChildren) {
    if (child.type === 'elif_clause') branches.push(readBranch(child));
  }
  return { kind: 'if', branches, orelse: elseStatements(node) };
}

function readWhile(node: SyntaxNode): StatementShape {
  const condition = node.childForFieldName('condition');
  const facts = conditionFacts(condition);
  return {
    kind: 'while',
    header: makeHeader(node, facts.raises, condition === null ? [] : [condition]),
    truth: facts.truth,
    body: statementsIn(node.childForFieldName('body')),
    orelse: elseStatements(node),
  };
}

function readFor(node: SyntaxNode): StatementShape {
  return {
    kind: 'for',
    header: makeHeader(node, true, [
      node.childForFieldName('left'),
      node.childForFieldName('right'),
    ]),
    body: statementsIn(node.childForFieldName('body')),
    orelse: elseStatements(node),
  };
}

function soleNamed(node: SyntaxNode, type: string): SyntaxNode | null {
  const only = node.type === type ? node.namedChildren : [];
  return only.length === 1 ? (only[0] ?? null) : null;
}

/**
 * REAL (L5c, decision 302): a `with_item`'s item value, as CPython 3.12 reads the item. Its `value`
 * field, except that a `parenthesized_expression` or a `tuple` whose only named child other than
 * `comment`s and `line_continuation`s is an `as_pattern` is that `as_pattern` (tree-sitter's shapes of
 * `with (a as x):` and `with (a as x,):`, a comment or a backslash continuation beside the item
 * included; CPython's ast gives one item `a` as `x`, and rejects any deeper nesting). `null` when the
 * item has no `value`.
 */
export function withItemValue(item: SyntaxNode): SyntaxNode | null {
  // REAL
  const value = item.childForFieldName('value');
  if (value === null) return null;
  if (value.type !== 'parenthesized_expression' && value.type !== 'tuple') return value;
  const named = value.namedChildren.filter(
    (child) => child.type !== 'comment' && child.type !== 'line_continuation',
  );
  const only = named.length === 1 ? (named[0] ?? null) : null;
  return only !== null && only.type === 'as_pattern' ? only : value;
}

function itemStoreRaises(item: SyntaxNode): boolean {
  const value = withItemValue(item);
  if (value === null) return false;
  if (value.type !== 'as_pattern') return false;
  let target = value.childForFieldName('alias');
  while (target !== null) {
    const inner =
      soleNamed(target, 'as_pattern_target') ?? soleNamed(target, 'parenthesized_expression');
    if (inner === null) break;
    target = inner;
  }
  return target !== null && target.type !== 'identifier';
}

function readWith(node: SyntaxNode): StatementShape {
  const clause = node.namedChildren.find((child) => child.type === 'with_clause') ?? null;
  return {
    kind: 'with',
    header: makeHeader(node, true, clause === null ? [] : [clause]),
    items: clause === null ? 1 : clause.namedChildren.filter((c) => c.type === 'with_item').length,
    storeRaises:
      clause !== null &&
      clause.namedChildren.some((c) => c.type === 'with_item' && itemStoreRaises(c)),
    body: statementsIn(node.childForFieldName('body')),
  };
}

function readTry(node: SyntaxNode): StatementShape {
  const clauses = node.namedChildren.filter((child) => child.type === 'except_clause');
  const final = node.namedChildren.find((child) => child.type === 'finally_clause');
  return {
    kind: 'try',
    header: makeHeader(node, false, []),
    star: clauses.some((clause) => isExceptStar(clause)),
    body: statementsIn(node.childForFieldName('body')),
    handlers: clauses.map(readHandler),
    orelse: elseStatements(node),
    ...(final !== undefined
      ? {
          final: {
            header: makeHeader(final, false, []),
            body: statementsIn(blockChild(final)),
          },
        }
      : {}),
  };
}

function readMatch(node: SyntaxNode): StatementShape {
  const body = node.childForFieldName('body');
  const subjects = node.namedChildren.filter(
    (child) => child.type !== 'comment' && child.type !== 'block',
  );
  const cases = (body?.namedChildren ?? [])
    .filter((child) => child.type === 'case_clause')
    .map(readCase);
  return { kind: 'match', header: makeHeader(node, true, subjects), cases };
}

function statementOf(node: SyntaxNode, type: StatementType, raises: boolean): StatementShape {
  return { kind: 'statement', type, header: makeHeader(node, raises, [node]) };
}

/**
 * REAL (CPG layers phase 2): a METHOD body's statements (cfg/types.ts StatementHook). `undefined` when
 * the `block`'s `hasError` is `true`, checked first: tree-sitter's flag, true when the subtree holds an
 * ERROR or a MISSING node, anonymous ones included (decision 327, L5f). One example is an anonymous
 * MISSING token with no ERROR and no zero-width named node: `for x in (a, b:` in a def body. With no
 * `hasError`, or `hasError` false, as before: `undefined` when the `block`, or any node under it, is
 * an `ERROR` or a zero-width named node (a MISSING token; an empty `block` where the grammar recovered
 * a missing body). Otherwise its named children in order,
 * without `comment` nodes and without the docstring: the first of them when it is an
 * `expression_statement` whose one named child is, parentheses removed, a str literal by CPython's
 * rule: a `string` whose prefix has no `b`/`B`/`f`/`F`/`t`/`T` letter, or a `concatenated_string` of
 * only such strings (L5e: a template string evaluates). An f-string, bytes or template first statement
 * evaluates (an f-string may hold a call), so it stays a statement. `docstring_head` reads the same rule
 * (`leadingDocstring`, L5e, decision 324b).
 */
function readMethodBody(body: SyntaxNode): readonly SyntaxNode[] | undefined {
  if (body.hasError === true || isDamaged(body)) return undefined;
  const statements = body.namedChildren.filter((child) => child.type !== 'comment');
  const first = statements[0];
  if (first?.type !== 'expression_statement') return statements;
  const inner = first.namedChildren.filter((child) => child.type !== 'comment');
  if (inner.length === 1 && inner[0] !== undefined && isDocstring(inner[0])) {
    return statements.slice(1);
  }
  return statements;
}

/**
 * REAL (CPG layers phase 2): one body statement as a StatementShape; `undefined` for a node of a type
 * not listed here (a comment, an expression, a block). Every statement list drops `comment` nodes.
 * `header.node` is the statement, or for an elif, an except, a finally and a case its clause node
 * (`elif_clause`, `except_clause`, `finally_clause`, `case_clause`).
 * - `expression_statement` whose one named child is an `assignment`: `ann_assignment` when that has a
 *   `type` field, else `assignment` (a chain `a = b = c` is one); an `augmented_assignment`:
 *   `aug_assignment`; anything else: `expression`. `pass_statement` pass, `delete_statement` delete,
 *   `assert_statement` assert, `global_statement` global, `nonlocal_statement` nonlocal,
 *   `function_definition` def, `class_definition` class, `decorated_definition` its `definition`'s,
 *   `type_alias_statement` type_alias when `typeAliasNameNode` reads its name (Pass A's rule), else
 *   `undefined`: the grammar reads an assignment starting `type(`, `type(x).y = z`, as a type alias,
 *   where CPython parses an assignment that calls `type`; `print_statement`, `exec_statement` (Python 2
 *   forms the grammar keeps) expression.
 * - `import_statement`, `import_from_statement`, `future_import_statement`: import.
 * - `return_statement` return, `raise_statement` throw, `break_statement` break, `continue_statement`
 *   continue.
 * - `if_statement`: a branch for itself and one per `elif_clause` (each `condition`, `consequence`);
 *   `orelse` the `else_clause` body. `while_statement` (`condition`) and `for_statement` (`async for`
 *   too): `body`, and `orelse` the body of the `alternative` `else_clause`. `with_statement` (`async
 *   with` too): `body`, and `items` the count of its `with_clause`'s `with_item` children (1 when it
 *   has no `with_clause`): `with (a, b):` has two and `with (a, b) as c:` one, as CPython reads them.
 *   `storeRaises` when an item's `as` target (the `alias` of its item value's `as_pattern`,
 *   withItemValue: `with (a as o.y):`, `with (a as o.y,):`), with `as_pattern_target` and parentheses
 *   removed, is not an `identifier`: `as o.y`, `as x[0]`, `as (p, q)` and `as [p]` can raise; `as x`
 *   and `as (x)` cannot.
 * - `try_statement`: `body`; one handler per `except_clause`, `catchAll` when it has no `value`;
 *   `star` when a clause's text after `except` and any whitespace starts with `*`; `orelse` the
 *   `else_clause` body; `final` from the `finally_clause`.
 * - `match_statement`: one case per `case_clause` of its `body` block, `irrefutable` when it has no
 *   `guard` and exactly one `case_pattern`, and that pattern is irrefutable: `_` (no named child), a
 *   capture (one `dotted_name` of one identifier), an `as_pattern` whose inner pattern is, a
 *   `union_pattern` one of whose alternatives is, or a parenthesised group (`(p)`: a `tuple_pattern`
 *   of one pattern, no trailing comma) whose pattern is. No other pattern is: a sequence, mapping,
 *   class, value or literal pattern can fail to match (`[x]`, `[_]`, `Point()`, `{**r}`).
 *
 * `raises` (L1 design §2) is false only for: pass, global, nonlocal; an `expression` that is a
 * LITERAL; an `assignment` whose targets (every `left` of a chain) are all identifiers and whose
 * value (the last `right`) is a LITERAL, a target in parentheses being its identifier (CPython: `(a)`
 * is a name target, a one-element `tuple_pattern` or `parenthesized_expression` with no trailing
 * comma; `(a,)` is a tuple); an `ann_assignment` to an identifier with no value or a LITERAL one;
 * a return with no value or a LITERAL; an if, elif or while whose condition evaluates nothing
 * (`conditionOutcome`, L5d: `not 0`, `False and x`, `__debug__`); an assert as `assertRaises`; an except
 * with no value (a bare `except:`); break, continue, try, finally. An except with a value always
 * raises, a LITERAL one too (controller decision 235.1): matching an exception against a value that
 * is no exception class raises TypeError, so every type test can raise.
 * LITERAL (CPython's `ast.Constant`, parentheses removed): `integer`, `float`, `true`, `false`, `none`,
 * `ellipsis`, a `string` with no `interpolation` and no `f`/`F`/`t`/`T` prefix letter, or a
 * `concatenated_string` of only those. A tuple of literals is not one. A template string (`t`/`T`,
 * PEP 750, Python 3.14+) is a `string.templatelib.Template`, never a constant: it evaluates
 * (BUILD_TEMPLATE) and is true by value, and CPython keeps both exits of a condition built from it
 * (L5e, decision 324).
 * `truth` of an if's, elif's or while's condition: `outcomeTruth` of its `conditionOutcome` (L5d). A
 * constant's truth (`constantTruth`; a number's by `numberTruth`): an `integer` or `float` (an imaginary `j` one and
 * a Python 2 long `l` one too) is false when the number its text denotes is 0 (`0x0`, `0_0`, `0.0e5`,
 * `0j`, `1e-400`), else true, and `undefined` when its text denotes no number; `true` and `ellipsis`
 * true; `false` and `none` false; a string true when its content holds anything but escaped newlines
 * (`\` then a newline; in a raw `r` string the backslash is content), a concatenation when any part is.
 *
 * `calls` (decision 231: running the node may evaluate them): in source pre-order, each node
 * `classifyExpression` emits a CALL for, walking named children (a CALL's too) through the parts the
 * node runs: a simple statement, return or raise whole, but never an `ann_assignment`'s `type` (a
 * local annotation is never evaluated) or a `type_alias_statement` (its value and its type parameters'
 * bounds and defaults are lazy, PEP 695); an if's, elif's
 * or while's `condition`; a for's `left` and `right`; a with's `with_clause`; an except's `value`;
 * every named child of a match but its `body`; a case's patterns and `guard`; nothing for a try or a
 * finally. A def or class statement runs what `collectCalls` states (decision 350): never a function's
 * body, an annotation or a type parameter. The walk does not enter a `lambda`'s `body`, and in a
 * `generator_expression` enters only its first `for_in_clause`'s `right`: those run later, if ever.
 */
function readStatement(node: SyntaxNode): StatementShape | undefined {
  switch (node.type) {
    case 'expression_statement':
      return readExpressionStatement(node);
    case 'pass_statement':
      return statementOf(node, 'pass', false);
    case 'delete_statement':
      return statementOf(node, 'delete', true);
    case 'assert_statement':
      return statementOf(node, 'assert', assertRaises(node));
    case 'global_statement':
      return statementOf(node, 'global', false);
    case 'nonlocal_statement':
      return statementOf(node, 'nonlocal', false);
    case 'function_definition':
      return statementOf(node, 'def', true);
    case 'class_definition':
      return statementOf(node, 'class', true);
    case 'decorated_definition': {
      const definition = node.childForFieldName('definition');
      if (definition?.type === 'function_definition') return statementOf(node, 'def', true);
      if (definition?.type === 'class_definition') return statementOf(node, 'class', true);
      return undefined;
    }
    case 'type_alias_statement':
      return typeAliasNameNode(node) === undefined
        ? undefined
        : statementOf(node, 'type_alias', true);
    case 'print_statement':
    case 'exec_statement':
      return statementOf(node, 'expression', true);
    case 'import_statement':
    case 'import_from_statement':
    case 'future_import_statement':
      return { kind: 'import', header: makeHeader(node, true, [node]) };
    case 'return_statement':
      return { kind: 'return', header: makeHeader(node, returnMayRaise(node), [node]) };
    case 'raise_statement':
      return { kind: 'throw', header: makeHeader(node, true, [node]) };
    case 'break_statement':
      return { kind: 'break', header: makeHeader(node, false, [node]) };
    case 'continue_statement':
      return { kind: 'continue', header: makeHeader(node, false, [node]) };
    case 'if_statement':
      return readIf(node);
    case 'while_statement':
      return readWhile(node);
    case 'for_statement':
      return readFor(node);
    case 'with_statement':
      return readWith(node);
    case 'try_statement':
      return readTry(node);
    case 'match_statement':
      return readMatch(node);
    default:
      return undefined;
  }
}

/** Python's StatementHook (cfg/types.ts). */
export const pythonStatements: StatementHook = {
  methodBody: readMethodBody,
  statement: readStatement,
};

/**
 * Total over the 18 labels and 20 edge types (I13), honest against the ladder both ways (I14). The
 * same frozen object on every call (the nodes and edges records frozen too): compiled in, never
 * configuration.
 */
function coverage(): CoverageManifest {
  return PYTHON_COVERAGE;
}

export const scopeReaders: DottedReaders = {
  bindings: (region) =>
    collectScopeBindings(region).bindings.map(({ name, imported, annotationOnly }) => ({
      name,
      imported,
      ...(annotationOnly === true ? { annotationOnly } : {}),
    })),
  parameterNames,
  typeParameterNames,
  targetNames: (node) => {
    const out: string[] = [];
    collectTargetNames(node, out);
    return out;
  },
};

/** Whether the file has more than one `identifier` node with the text `__all__`. */
function namesDunderAllTwice(root: SyntaxNode): boolean {
  let seen = 0;
  const stack: SyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'identifier' && node.text === '__all__') {
      seen += 1;
      if (seen > 1) return true;
    }
    for (const child of node.namedChildren) stack.push(child);
  }
  return false;
}

/**
 * Where the file's exact `__all__` assignment names `__all__`, if it has one (decision 347f Q3 B): the
 * target of an assignment statement directly in the module, in a file that names `__all__` nowhere
 * else. The tree is searched only when the module has such a statement. REAL.
 */
function exactDunderAllAt(root: SyntaxNode): number | undefined {
  for (const statement of root.namedChildren) {
    if (statement.type !== 'expression_statement') continue;
    const inner = statement.namedChildren[0];
    if (inner?.type !== 'assignment') continue;
    const left = inner.childForFieldName('left');
    if (left?.type !== 'identifier' || left.text !== '__all__') continue;
    return namesDunderAllTwice(root) ? undefined : left.startIndex;
  }
  return undefined;
}

/**
 * `LanguageAdapter.memberFacts` (controller decision 347f): `annotationOnly` for an annotated
 * assignment of one name with no value (`X: int`), and `allExact` for the file's exact `__all__`.
 * REAL.
 */
function memberFacts(root: SyntaxNode): (node: SyntaxNode, info: MemberInfo) => MemberInfo {
  const exactAt = exactDunderAllAt(root);
  return (node, info) => {
    const inner = node.type === 'expression_statement' ? node.namedChildren[0] : undefined;
    if (
      inner !== undefined &&
      inner.childForFieldName('left')?.type === 'identifier' &&
      isBareAnnotation(inner)
    ) {
      return { ...info, annotationOnly: true };
    }
    return info.allNames !== undefined && info.nameNode?.startIndex === exactAt
      ? { ...info, allExact: true }
      : info;
  };
}

/**
 * `LanguageAdapter.definitionParts` (controller decision 350; contract.ts states it): a def's type
 * parameters, parameters and return annotation; a class's type parameters and superclasses; an
 * annotated assignment statement's annotation. REAL.
 */
function definitionParts(node: SyntaxNode): readonly SyntaxNode[] {
  const inner = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  const fields = (...names: readonly string[]): readonly SyntaxNode[] =>
    names.flatMap((name) => inner?.childForFieldName(name) ?? []);
  if (inner?.type === 'function_definition') {
    return fields('type_parameters', 'parameters', 'return_type');
  }
  if (inner?.type === 'class_definition') return fields('type_parameters', 'superclasses');
  if (node.type !== 'expression_statement' || node.namedChildren.length !== 1) return [];
  const only = node.namedChildren[0];
  const type = only?.type === 'assignment' ? only.childForFieldName('type') : null;
  return type === null ? [] : [type];
}

/** The adapter's `dottedFirstPartBound` for the tree `root` (decision 278's dotted-site rule). */
export const dottedFirstPartBoundOf = (
  root: SyntaxNode,
): ((node: SyntaxNode, name: string) => boolean) => dottedFirstPartBound(root, scopeReaders);

export const pythonAdapter: LanguageAdapter = {
  grammarId: 'python',
  language: 'python',
  moduleRootType: 'module',
  moduleName,
  classify,
  classifyExpression,
  localBindings,
  compoundChildren,
  functionScope,
  typeCheckingBlocks,
  classScope,
  mainBlocks,
  importFallbacks,
  dottedFirstPartBound: dottedFirstPartBoundOf,
  builtinReach: (root) => builtinReach(root, scopeReaders),
  memberFacts,
  treeFor: repairSplats,
  readValue: (node) =>
    node.type === 'identifier' || node.type === 'attribute'
      ? callInfo(node, 'call', null)
      : undefined,
  unreadNames: unreadPythonNamesOf,
  typeNames: pythonTypeNames,
  signatureTypes: pythonSignatureTypes,
  coverage,
  walksNestedBodies: 'every-depth',
  tiersNestedBodies: true,
  definitionParts,
};
