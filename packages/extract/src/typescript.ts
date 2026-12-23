// The TypeScript and TSX adapter: declarations (U6b.1a, sprint 84; controller decision 201) and
// import statements (U6b.1b, sprint 85; controller decision 203; calls land in sprint 88, BMO-45).
// U6b.1c (sprint 86c; owner decisions 208, 209a; controller decision 211): interface, type alias and
// enum declarations with their members, and `exported` on every variable statement's MEMBER.
// U6b.1d (sprint 86d; owner decision 212, controller decision 215): a damaged declaration reports
// its syntax errors, each one UNKNOWN (`classify`). U6b.1e (sprint 86e; controller decision 218): a
// damaged type annotation's text is not written (`stripTypeAnnotation`). U6b.2a part 1 (sprint
// 88a; controller decision 224): call sites (CALL, IN_SCOPE, call, receiver and base ref sites;
// `classifyExpression`), no CALLS edge (`writesCallEdges: false`). U6b.2a part 2 (sprint 88a2;
// controller decisions 222, 224(c), 232, 234): sparse REACHING_DEF (`localBindings`), boundLocally by
// a site's first name part (`functionScope`), and annotations and type parameters the grammar ended
// early or damaged left out (`endsEarly`, `typeParametersText`).
// Ported from archive f18ee71:packages/engine/src/extract/typescript.ts (declarations). One table
// serves both `typescript` and `tsx` grammar ids with one SYMBOL language (`typescript`). Pure:
// reads only C-EXTRACT's `SyntaxNode` members, no I/O.

import type { WorkspacePath } from '@cpg/model';
import type {
  BaseInfo,
  CallInfo,
  CallKind,
  ConstructGap,
  ContainerKind,
  CoverageManifest,
  DeclarationInfo,
  ExpressionVerdict,
  FunctionScope,
  ImportBindingInfo,
  ImportInfo,
  LanguageAdapter,
  MemberInfo,
  MethodInfo,
  ModuleExport,
  ModuleExports,
  NestedDeclaration,
  ParameterList,
  ParameterProperty,
  ParamInfo,
  SyntaxNode,
  TypeDeclInfo,
  TypeDeclKind,
} from './contract';
import { bodyHash, declaresGenerator, type BodyFamily } from './body-hash';
import { firstMisread } from './typescript-misread';
import {
  computedNamesIn,
  isParameterProperty,
  makesNoMember,
  thisPartsOf,
  unwrap,
} from './class-this';
import {
  type ClassReader,
  isUnnamed,
  liftClasses,
  standsForClass,
  symbolOfClass,
} from './class-expressions';
import { writtenText } from './view-names';
import { declaredNotEmitted, emits, gap, notMine } from './coverage-helpers';
import { declaresThisParam } from './typescript-receivers';
import { unreadNamesOf } from './typescript-uses';
import {
  frameOf,
  isExportedMember,
  isNamespaceVariable,
  openScopes,
  typeNamespacesOf,
} from './opened-scopes';
import { declarationsOf, splitStatements, unwrapCallee, unwrapCallees } from './typescript-views';
import { EXTRACT_CONTRACT_VERSION } from './version';

const CLASS_NODE_TYPES = ['class_declaration', 'abstract_class_declaration'] as const;

const TYPE_LIKE_NODE_TYPES = [
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
] as const;

const TYPE_MEMBER_NODE_TYPES = [
  'property_signature',
  'property_identifier',
  'enum_assignment',
] as const;

const FUNCTION_LIKE_NODE_TYPES = [
  'function_declaration',
  'generator_function_declaration',
  'function_signature',
  'method_definition',
  'method_signature',
  'abstract_method_signature',
  'lexical_declaration',
  'export_statement',
] as const;

const DECLARED_NODE_TYPES = [
  ...CLASS_NODE_TYPES,
  ...TYPE_LIKE_NODE_TYPES,
  ...FUNCTION_LIKE_NODE_TYPES,
  'public_field_definition',
  ...TYPE_MEMBER_NODE_TYPES,
  'variable_declaration',
] as const;

/** The node types a CALL comes from (decision 224: kinds call, new, await and decorator). */
const CALL_NODE_TYPES = [
  'call_expression',
  'new_expression',
  'await_expression',
  'decorator',
] as const;

/** The node types a STATEMENT comes from (a classic for's init and update are read from the for_statement). */
const STATEMENT_NODE_TYPES = [
  'expression_statement',
  'lexical_declaration',
  'variable_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'enum_declaration',
  'debugger_statement',
  'for_statement',
] as const;

/** The node types a CONTROL_STRUCTURE comes from (no switch_default: a default clause has no node). */
export const CONTROL_NODE_TYPES = [
  'throw_statement',
  'break_statement',
  'continue_statement',
  'if_statement',
  'while_statement',
  'do_statement',
  'for_statement',
  'for_in_statement',
  'switch_statement',
  'switch_case',
  'try_statement',
  'catch_clause',
  'finally_clause',
] as const;

/** The node types a RETURN comes from (an arrow's expression body is a RETURN). */
export const RETURN_NODE_TYPES = ['return_statement', 'arrow_function'] as const;

/** The walked METHODs' node types: FUNCTION_LIKE_NODE_TYPES less the three signatures, which have no body. */
const TIERED_METHOD_NODE_TYPES = [
  'function_declaration',
  'generator_function_declaration',
  'method_definition',
  'lexical_declaration',
  'export_statement',
] as const;

/** The node types a HAS_CALL comes from: CALL_NODE_TYPES less 'decorator' (a class statement's, with no CALL). */
export const HAS_CALL_NODE_TYPES = [
  'call_expression',
  'new_expression',
  'await_expression',
] as const;

const TS_NODE_COVERAGE: CoverageManifest['nodes'] = Object.freeze({
  DIRECTORY: notMine('filesystem-tier'),
  FILE: notMine('filesystem-tier'),
  MODULE: emits('program'),
  TYPE_DECL: emits(...CLASS_NODE_TYPES, 'class', ...TYPE_LIKE_NODE_TYPES, 'export_statement'),
  METHOD: emits(...FUNCTION_LIKE_NODE_TYPES),
  PARAM: emits('identifier', 'optional_parameter', 'required_parameter'),
  MEMBER: emits(
    'export_statement',
    'lexical_declaration',
    'public_field_definition',
    ...TYPE_MEMBER_NODE_TYPES,
    'variable_declaration',
  ),
  CALL: emits(...CALL_NODE_TYPES),
  IMPORT: emits('import_statement', 'export_statement', 'call_expression'),
  SYMBOL: emits('program', ...DECLARED_NODE_TYPES),
  COMMUNITY: notMine('analysis-pass'),
  TAG: notMine('meta'),
  UNKNOWN: emits('ERROR'),
  META_DATA: notMine('meta'),
  MANIFEST: notMine('manifest-pass'),
  PACKAGE: notMine('manifest-pass'),
  STATEMENT: emits(...STATEMENT_NODE_TYPES),
  CONTROL_STRUCTURE: emits(...CONTROL_NODE_TYPES),
  RETURN: emits(...RETURN_NODE_TYPES),
  METHOD_RETURN: emits(...TIERED_METHOD_NODE_TYPES),
});

const TS_EDGE_COVERAGE: CoverageManifest['edges'] = Object.freeze({
  HAS_ENTRY: notMine('filesystem-tier'),
  DECLARES: emits(...DECLARED_NODE_TYPES, 'import_statement', 'call_expression'),
  HAS_PARAM: emits(...FUNCTION_LIKE_NODE_TYPES),
  DEFINES: emits('program', ...DECLARED_NODE_TYPES),
  REFERENCES: notMine('resolve-pass'),
  USES_TYPE: notMine('resolve-pass'),
  CALLS: declaredNotEmitted(
    "No CALLS edge from extract: TypeScript call sites are the resolver's, sprint 88b",
    'decision 224',
  ),
  IN_SCOPE: emits(...CALL_NODE_TYPES),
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
  REACHING_DEF: emits(...CALL_NODE_TYPES),
  SOURCE_FILE: notMine('filesystem-tier'),
  CFG: emits(...TIERED_METHOD_NODE_TYPES),
  CONTAINS: emits(...TIERED_METHOD_NODE_TYPES),
  HAS_CALL: emits(...HAS_CALL_NODE_TYPES),
  CDG: emits(...TIERED_METHOD_NODE_TYPES),
});

const TS_CONSTRUCT_GAPS: readonly ConstructGap[] = Object.freeze([
  gap(
    'type alias type',
    ['object_type'],
    'A type alias emits no members for its right-hand type',
    'decision 211',
  ),
  gap(
    'interface call or construct signature',
    ['call_signature', 'construct_signature'],
    'Unnamed call and construct signatures in an interface emit no members',
    'decision 211',
  ),
  gap(
    'namespace or module block',
    ['internal_module', 'module'],
    "What a namespace declares is read, named after it. One that holds types alone gives no node of its own: it is no value, and an import of it is unresolved `type-only-namespace`. One with a value beside an interface or a type of its name gives none either: an import names the type, and `A.f()` still links. Two functions of one name that two declarations of a namespace keep to themselves share a SYMBOL. A `declare module 'm'` is an ambient declaration",
    'loop 13 decision 642',
  ),
  gap(
    'ambient declaration',
    ['ambient_declaration'],
    "A `declare`d function, class, variable or enum, `declare global` and `declare module 'm'` give no declaration, and a `declare namespace` its interfaces and type aliases alone: a call of its function is unresolved",
    'loop 13 decision 642',
  ),
  gap(
    'anonymous default export',
    ['export_statement'],
    'A default function in parentheses emits no declaration (no name to emit); an anonymous default function, generator or arrow is METHOD `default` (BMO-248), and an anonymous default class TYPE_DECL `default` (loop 13 decision 617)',
  ),
  gap(
    'destructuring variable declarator',
    ['object_pattern', 'array_pattern'],
    'Not unpacked in U6b.1a',
  ),
  gap(
    'destructuring parameter',
    ['object_pattern', 'array_pattern'],
    'Keeps ordinal; emits no PARAM',
  ),
  gap(
    'computed or literal member name',
    ['computed_property_name', 'string', 'number'],
    'Non-identifier member name',
  ),
  gap('index signature', ['index_signature'], 'No member name; skipped'),
  gap(
    'declaration in a nested block',
    ['statement_block'],
    'Block-nested declarations not descended',
  ),
  gap(
    'nested declaration body',
    [
      'function_declaration',
      'generator_function_declaration',
      'class_declaration',
      'abstract_class_declaration',
      'lexical_declaration',
    ],
    "A function, generator, function-valued const or class declared in an inline function or block with no enclosing METHOD (at module level; an object-literal function member, a call or `new` argument function, an IIFE, a returned function, a class field's function, a JSX attribute's function and an assigned function are METHODs, decisions 415, 416 and 417), anything declared inside one, and a nested class's static blocks and field values but for the functions they hold, are not walked: their calls are no CALL (decisions 92, 399, 415, 416 and 417; loop 13 decision 591)",
    'decision 417',
  ),
  gap(
    'parameter default',
    ['required_parameter', 'optional_parameter'],
    "A call in a parameter default is the function's CALL, with no HAS_CALL: the statement tier has no node for a parameter list (loop 13 decision 622)",
    'loop 13 decision 622',
  ),
  gap(
    'parameter decorator',
    ['decorator'],
    "A parameter's decorator runs when its class is defined: its calls are no CALL and no function in it is a METHOD; the names it reads are the METHOD's `reference` ref sites (loop 13 decision 622)",
  ),
  gap('doc comment', ['comment'], 'Sibling outside declaration subtree', 'C-PARSE Q4'),
  gap(
    'class implements',
    ['implements_clause'],
    'No base ref site: RefSite has no relation and the resolver writes every base as extends',
    'decision 224',
  ),
  gap(
    'class heritage expression',
    ['extends_clause'],
    'An extends value that is no name chain, or any base of a damaged class header, gives no base site; heritage is not walked for calls',
  ),
  gap(
    'interface heritage',
    ['extends_type_clause'],
    'Interface extends clauses emit no base ref sites',
    'decision 211',
  ),
  gap(
    'member through a dotted type name',
    ['nested_type_identifier'],
    'A class or an interface written `A.Q` types a receiver when a namespace or an `import * as A` holds Q. With an A that is another value (an object, a class) it types none, and `new A.Q().m()` is unresolved `receiver-unknown`',
    'loop 13 decision 642',
  ),
  gap(
    'computed callee',
    ['call_expression', 'new_expression', 'decorator'],
    'A callee that is no name or property (a[0](), f()()), that chooses one ((c ? f : g)(), (f || g)()), the indirect (0, eval)(), or one read beside a syntax error (a.(), a..b()), gives no CALL; it is descended. Parentheses, casts and commas around a name are read through (loop 13 decision 628). A decorator that is no name and no call of one (@(a.b), @a[0]) gives no CALL: before a method it is descended, on a class or a field it is not walked',
  ),
  gap(
    'JSX element',
    ['jsx_element', 'jsx_self_closing_element'],
    'A JSX element is no CALL; calls in its expressions are',
    'decision 224',
  ),
  gap(
    'call site local binding scope',
    ['call_expression', 'new_expression', 'await_expression'],
    'A binding anywhere in an enclosing function, block, loop, catch or switch scope marks every call site of that scope whose first name part it names (boundLocally), before or after it; a precise scope rule would mark fewer',
    'decision 232',
  ),
  gap(
    'sparse reaching definition',
    ['call_expression', 'new_expression', 'await_expression', 'decorator'],
    "REACHING_DEF only from a bare identifier argument to its METHOD's PARAM or an earlier module const; a binding or write of the name anywhere in the region gives none; no local definition is a source",
    'decision 224',
  ),
  gap(
    'annotation ended early in a class or interface body',
    [
      'public_field_definition',
      'property_signature',
      'method_signature',
      'abstract_method_signature',
    ],
    'A class or interface member with no value whose annotation the grammar ended early puts the ERROR in the body, which the adapter is not given (SyntaxNode has no parent): its shortened type is kept',
    'decision 222',
  ),
  gap(
    'import in a namespace, module or ambient block',
    ['import_statement', 'export_statement', 'import_alias'],
    'An `import` or `export ... from` in a namespace, module or ambient block, which TypeScript allows in an ambient module alone, gives no IMPORT',
  ),
  gap(
    'import alias',
    ['import_alias'],
    'An `import a = N.b` gives no node. It reads as N.b in its file when N is a namespace of the file; where N is imported, and in another file that imports a, a call of a is unresolved',
    'loop 13 decision 642',
  ),
  gap(
    'dynamic import',
    ['call_expression'],
    'Dynamic `import()` whose specifier is an empty or U+0000 literal gives no IMPORT and no CALL, as an unreadable import statement',
  ),
  gap(
    'require call',
    ['call_expression'],
    'CommonJS `require()` is not an import statement: it is a CALL like any other',
  ),
  gap(
    'type-level import',
    ['call_expression'],
    "Type-level `import()` expression is not an import statement, nor is an `import()` that is an operand of `<` or `>` through member accesses or `typeof` (a generic call's import-type argument the pinned grammar misreads as comparisons: `f<import('./m').T>(x)`)",
  ),
  gap(
    're-export with import attributes',
    ['labeled_statement'],
    'Pinned grammar misreads `export ... from ... with {..}` as a labeled statement',
  ),
  gap(
    'unreadable import statement',
    ['import_statement', 'export_statement'],
    'Import statement with syntax error, missing name or alias, empty source or U+0000 is not invented',
  ),
  gap(
    'export type *',
    ['export_statement'],
    'Deferred per controller decision 105',
    'decision 105',
  ),
  gap(
    'export assignment',
    ['export_statement'],
    'An `export = X` gives the module no export entry, and an import of the module does not reach X',
    'loop 13 decision 642',
  ),
  gap(
    'function used as a value',
    ['identifier', 'member_expression'],
    "A name or member access read as a value is a `reference` ref site where a call there is a CALL, and in a parameter's decorator; none in a class's `extends`. A use has no REFERENCES where a call of it would have no CALLS: one that reaches its function through a parameter, a variable or a container, or a function declared in a block at module level (a loop's const arrow)",
    'loop 13 decision 596',
  ),
]);

function buildCoverage(grammarId: 'typescript' | 'tsx'): CoverageManifest {
  return Object.freeze({
    contractVersion: EXTRACT_CONTRACT_VERSION,
    grammarId,
    nodes: TS_NODE_COVERAGE,
    edges: TS_EDGE_COVERAGE,
    gaps: TS_CONSTRUCT_GAPS,
  });
}

/** Strips ONE TypeScript extension anchored at the end, case-insensitive (`.d.*` before plain). */
const TS_EXTENSION = /(?:\.d\.(?:ts|mts|cts)|\.(?:ts|tsx|mts|cts))$/i;

function moduleName(path: WorkspacePath): string {
  return path.replace(TS_EXTENSION, '');
}

/**
 * An annotation's type text without its leading `:`, or `undefined` when there is none. Also
 * `undefined` when the annotation holds an ERROR or a MISSING (zero-width named) node at any depth
 * (controller decision 218): its text is then the grammar's recovery, a guess, and is never written,
 * neither as a MEMBER's or PARAM's `type_text` nor in a METHOD's signature (that parameter's type, or
 * the return type). Also `undefined` when the grammar ended it early in `scope`, the statement part
 * it is read from (`endsEarly`, controller decision 222(3)): the same guess. The damage itself is
 * decision 215's UNKNOWN; damage outside the annotation (its value, another parameter) leaves its
 * text. An unnamed MISSING token (the `>` of `Map<string`) is no named node, so it is not seen (as in
 * `classify`).
 */
function stripTypeAnnotation(node: SyntaxNode | null, scope: SyntaxNode): string | undefined {
  if (node === null || collectSyntaxErrors(node, undefined).length > 0) return undefined;
  if (endsEarly(node, scope)) return undefined;
  return node.text.replace(/^:\s*/, '');
}

/**
 * REAL (controller decision 222(3)): whether the grammar ended `node` (a type
 * annotation, a type parameter's constraint or default) early. `scope` is the node read with it that
 * holds it: a variable statement (for its declarator's annotation), a parameter list, a function or
 * signature for its return type, a class field or property signature, a type parameter list. Descend
 * from `scope` to `node` (at each step the named child whose span holds `node`'s); of the nodes on
 * that path below `scope`, from `node` up, take the first that has a next named sibling (the named
 * child after it in the node above it): that sibling is an ERROR that starts at or after `node`'s
 * end with only whitespace between, and its text does not start with a `=` that is not `=>` (a lone
 * `=` there is a damaged default or initializer, `function f(a: number = )`, which leaves the
 * annotation as written, decision 218). None having one: false. `let x: Map<@@> = 1` reads `Map` with
 * the ERROR `<@@>` beside it in the declarator, `let x: Map<@@>;` puts it beside the declarator in
 * the statement, `let x: string | = 1` reads `string` with the ERROR `|`: each text is then a guess
 * (218). `function f(a: A, @@)` has a `,` between and keeps `A`. A class or interface body member
 * with no value (`y: Map<@@>;`, `m(): Map<@@>;`) puts the ERROR in the body, which the adapter is
 * not given (C-PARSE's SyntaxNode has no parent): not seen, a gap row.
 */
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

/**
 * REAL (controller decision 222(4)): a `type_parameters` node's text
 * for a signature, each type parameter's damaged `constraint` or `value` (its default) cut out: one
 * that holds an ERROR or a zero-width named node at any depth, or that ends early with `node` as the
 * scope (`endsEarly(part, node)`). A cut runs from the end of the named part before it (the parameter's name, or its
 * constraint, kept or cut) to the end of the damaged part, so `<T extends Map<,>, U = X>` gives `<T,
 * U = X>` and `<T extends A = Map<,>>` gives `<T extends A>`. Every other character stays as written
 * (an ERROR among the parameters, `<T, @@>`, is neither and stays). `''` for null.
 */
function typeParametersText(node: SyntaxNode | null): string {
  if (node === null) return '';
  const cuts: Array<[number, number]> = [];
  for (const param of node.namedChildren) {
    if (param.type !== 'type_parameter') continue;
    let previous = param.childForFieldName('name');
    for (const field of ['constraint', 'value'] as const) {
      const part = param.childForFieldName(field);
      if (part === null) continue;
      const damaged = collectSyntaxErrors(part, undefined).length > 0 || endsEarly(part, node);
      if (damaged && previous !== null) {
        const from = previous.endIndex - node.startIndex;
        const to = part.endIndex - node.startIndex;
        if (to > from) cuts.push([from, to]);
      }
      previous = part;
    }
  }
  if (cuts.length === 0) return node.text;
  cuts.sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  let result = '';
  for (const [from, to] of cuts) {
    if (from > cursor) result += node.text.slice(cursor, from);
    if (to > cursor) cursor = to;
  }
  return result + node.text.slice(cursor);
}

/** A property value string, or `undefined` when absent or containing U+0000 (decision 115, I19). */
function cleanPropertyText(text: string | undefined): string | undefined {
  if (text === undefined || text.includes('\u0000')) return undefined;
  return text;
}

/**
 * The unnamed source text inside `node` before `before`, with every intervening named child
 * (comments, decorators, accessibility/override modifiers) cut out. Lets us read unnamed keywords
 * (`async`, `get`, `set`, `export =`) without ever matching text in a comment, decorator or body.
 */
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

type Keyword = 'async' | 'get' | 'set' | 'static';

const KEYWORD_PATTERN: Readonly<Record<Keyword, RegExp>> = {
  async: /\basync\b/,
  get: /\bget\b/,
  set: /\bset\b/,
  static: /\bstatic\b/,
};

function hasKeyword(prefix: string, keyword: Keyword): boolean {
  return KEYWORD_PATTERN[keyword].test(prefix);
}

function formatParamSig(
  patternText: string,
  optional: boolean,
  rawType: string | undefined,
  rawDefault: string | undefined,
): string {
  let result = patternText;
  if (optional) result += '?';
  if (rawType !== undefined) result += `: ${rawType}`;
  if (rawDefault !== undefined) result += ` = ${rawDefault}`;
  return result;
}

interface ReadParams {
  readonly params: readonly ParamInfo[];
  readonly sigParts: readonly string[];
  /** `params.length` plus one per destructuring pattern, which gives no PARAM (BMO-247). */
  readonly count: number;
}

/**
 * A parameter's name: an `identifier`, or the `undefined` node both grammars give a parameter named
 * `undefined` (BMO-247 follow-up, decision 439: a PARAM like any identifier parameter).
 */
function isParameterName(
  node: SyntaxNode | null | undefined,
): node is SyntaxNode & { readonly type: 'identifier' | 'undefined' } {
  return node?.type === 'identifier' || node?.type === 'undefined';
}

/** An object or array destructuring pattern (BMO-247: one parameter with no PARAM). */
function isDestructuringPattern(node: SyntaxNode | null | undefined): boolean {
  return node?.type === 'object_pattern' || node?.type === 'array_pattern';
}

/** A javascript parameter that is a destructuring pattern: bare, with a default, or behind `...`. */
function isJavaScriptPattern(child: SyntaxNode): boolean {
  if (child.type === 'assignment_pattern') {
    return isDestructuringPattern(child.childForFieldName('left'));
  }
  if (child.type === 'rest_pattern') {
    return isDestructuringPattern(child.namedChildren.find((c) => c.type !== 'comment'));
  }
  return isDestructuringPattern(child);
}

/** A default's text, as the code has it. */
const textOf = (value: SyntaxNode | null): string | undefined =>
  value === null ? undefined : writtenText(value);

function makeParam(
  node: SyntaxNode,
  name: string,
  ordinal: number,
  rawType: string | undefined,
  rawDefault: string | undefined,
): ParamInfo {
  const typeText = cleanPropertyText(rawType);
  const defaultText = cleanPropertyText(rawDefault);
  return {
    name,
    node,
    ordinal,
    ...(typeText !== undefined ? { typeText } : {}),
    ...(defaultText !== undefined ? { defaultText } : {}),
  };
}

/** The javascript grammar's direct `formal_parameters` children (a pattern is no wrapped parameter). */
const JS_PARAMETER_TYPES: ReadonlySet<string> = new Set([
  'identifier',
  'undefined',
  'assignment_pattern',
  'rest_pattern',
  'object_pattern',
  'array_pattern',
]);

/** Reads one javascript parameter into `params` and `sigParts`; returns the next position. */
function readJavaScriptParameter(
  child: SyntaxNode,
  position: number,
  params: ParamInfo[],
  sigParts: string[],
): number {
  if (isParameterName(child)) {
    if (child.text !== '') {
      params.push(makeParam(child, child.text, position, undefined, undefined));
      sigParts.push(child.text);
    }
    return position + 1;
  }
  if (child.type === 'assignment_pattern') {
    const left = child.childForFieldName('left');
    const right = child.childForFieldName('right');
    if (isParameterName(left) && left.text !== '') {
      params.push(makeParam(child, left.text, position, undefined, textOf(right)));
      sigParts.push(formatParamSig(left.text, false, undefined, textOf(right)));
    } else if (left?.type === 'object_pattern' || left?.type === 'array_pattern') {
      sigParts.push(formatParamSig(left.text, false, undefined, textOf(right)));
    }
    return position + 1;
  }
  if (child.type === 'rest_pattern') {
    const inner = child.namedChildren.find((c) => c.type !== 'comment');
    if (isParameterName(inner) && inner.text !== '') {
      params.push(makeParam(child, inner.text, position, undefined, undefined));
      sigParts.push(`...${inner.text}`);
    } else if (inner?.type === 'object_pattern' || inner?.type === 'array_pattern') {
      sigParts.push(child.text);
    }
    return position + 1;
  }
  sigParts.push(child.text);
  return position + 1;
}

function readParameters(paramsNode: SyntaxNode | null, singleParam: SyntaxNode | null): ReadParams {
  if (paramsNode === null) {
    if (singleParam?.type === 'identifier' && singleParam.text !== '') {
      return {
        params: [{ name: singleParam.text, node: singleParam, ordinal: 0 }],
        sigParts: [singleParam.text],
        count: 1,
      };
    }
    return { params: [], sigParts: [], count: 0 };
  }

  const params: ParamInfo[] = [];
  const sigParts: string[] = [];
  let position = 0;
  let patterns = 0;

  for (const child of paramsNode.namedChildren) {
    // javascript grammar: a formal_parameters child is the pattern itself; TypeScript wraps it in
    // required_parameter/optional_parameter.
    if (JS_PARAMETER_TYPES.has(child.type)) {
      if (isJavaScriptPattern(child)) patterns += 1;
      position = readJavaScriptParameter(child, position, params, sigParts);
      continue;
    }
    if (child.type !== 'required_parameter' && child.type !== 'optional_parameter') continue;
    const pattern = child.childForFieldName('pattern');
    if (pattern === null) continue;

    const rawType = stripTypeAnnotation(child.childForFieldName('type'), paramsNode);
    const rawDefault = textOf(child.childForFieldName('value'));
    const optional = child.type === 'optional_parameter';

    if (pattern.type === 'this') {
      sigParts.push(formatParamSig('this', false, rawType, undefined));
      continue;
    }

    if (isParameterName(pattern) || pattern.type === 'rest_pattern') {
      const target = isParameterName(pattern)
        ? pattern
        : pattern.namedChildren.find((c) => c.type !== 'comment');
      if (isParameterName(target)) {
        const ordinal = position;
        position += 1;
        if (target.text !== '') {
          const sigName = pattern.type === 'rest_pattern' ? `...${target.text}` : target.text;
          params.push(makeParam(child, target.text, ordinal, rawType, rawDefault));
          sigParts.push(formatParamSig(sigName, optional, rawType, rawDefault));
        }
        continue;
      }
      if (target?.type === 'object_pattern' || target?.type === 'array_pattern') {
        position += 1;
        patterns += 1;
        sigParts.push(formatParamSig(pattern.text, optional, rawType, rawDefault));
      }
      continue;
    }

    if (pattern.type === 'object_pattern' || pattern.type === 'array_pattern') {
      position += 1;
      patterns += 1;
      sigParts.push(formatParamSig(pattern.text, optional, rawType, rawDefault));
    }
  }

  return { params, sigParts, count: params.length + patterns };
}

function buildSignature(
  name: string,
  typeParamsNode: SyntaxNode | null,
  sigParts: readonly string[],
  returnTypeNode: SyntaxNode | null,
  fnNode: SyntaxNode,
): string {
  const typeParams = typeParametersText(typeParamsNode);
  const returnType = stripTypeAnnotation(returnTypeNode, fnNode);
  return `${name}${typeParams}(${sigParts.join(', ')})${returnType !== undefined ? `: ${returnType}` : ''}`.replaceAll(
    '\u0000',
    '',
  );
}

function classifyFunctionLike(
  fnNode: SyntaxNode,
  // A2a (decision 416): a string for an anonymous callback's or an IIFE's name, which has no token.
  nameNode: SyntaxNode | string,
  kind: MethodInfo['kind'],
  exported: boolean,
  isAsync: boolean,
): MethodInfo | undefined {
  const paramsNode = fnNode.childForFieldName('parameters');
  const singleParam = paramsNode === null ? fnNode.childForFieldName('parameter') : null;
  if (paramsNode === null && singleParam === null) return undefined;

  const { params, sigParts, count } = readParameters(paramsNode, singleParam);
  const name = typeof nameNode === 'string' ? nameNode : writtenText(nameNode);
  const signature = buildSignature(
    name,
    fnNode.childForFieldName('type_parameters'),
    sigParts,
    fnNode.childForFieldName('return_type'),
    fnNode,
  );
  const body = fnNode.childForFieldName('body') ?? undefined;
  const outside = outsideBodyBindings(fnNode);
  const hash =
    body !== undefined
      ? bodyHash({
          family: 'ts' satisfies BodyFamily,
          async: isAsync,
          generator: declaresGenerator(fnNode),
          params,
          body,
        })
      : undefined;

  return {
    declares: 'METHOD',
    name,
    ...(typeof nameNode === 'string' ? {} : { nameNode }),
    kind,
    signature,
    exported,
    async: isAsync,
    params,
    paramsCount: count,
    ...(body !== undefined ? { body } : {}),
    ...(body !== undefined && body.type !== 'statement_block' ? { expressionBody: true } : {}),
    ...(outside.length > 0 ? { bindsOutsideBody: outside } : {}),
    ...(hash !== undefined ? { bodyHash: hash } : {}),
    ...(body !== undefined && isSeatStub(body) ? { seatStub: true } : {}),
  };
}

/**
 * Whether a function's body is a labelled stub (loop 13 decision 587): its one statement,
 * comments aside, is a throw of `new X(m)` or `X(m)`, X a plain name that ends in `Error` and m a
 * string or template literal whose text starts exactly `SEAT:`.
 */
function isSeatStub(body: SyntaxNode): boolean {
  const [only, ...rest] = body.namedChildren.filter((child) => child.type !== 'comment');
  if (only?.type !== 'throw_statement' || rest.length > 0) return false;
  const thrown = firstExpression(only);
  if (thrown?.type !== 'new_expression' && thrown?.type !== 'call_expression') return false;
  const error = thrown.childForFieldName(
    thrown.type === 'new_expression' ? 'constructor' : 'function',
  );
  if (error?.type !== 'identifier' || !error.text.endsWith('Error')) return false;
  const args = thrown.childForFieldName('arguments');
  const message = args?.type === 'arguments' ? firstExpression(args) : undefined;
  return (
    (message?.type === 'string' || message?.type === 'template_string') &&
    message.text.startsWith('SEAT:', 1)
  );
}

/** The names a javascript parameter binds outside any PARAM: a destructuring pattern's (never a default's). */
function javaScriptOutsideNames(child: SyntaxNode): string[] {
  if (child.type === 'object_pattern' || child.type === 'array_pattern') return patternNames(child);
  if (child.type === 'assignment_pattern') {
    const left = child.childForFieldName('left');
    return left?.type === 'object_pattern' || left?.type === 'array_pattern'
      ? patternNames(left)
      : [];
  }
  if (child.type === 'rest_pattern') {
    const inner = child.namedChildren.find((c) => c.type !== 'comment');
    return inner?.type === 'object_pattern' || inner?.type === 'array_pattern'
      ? patternNames(child)
      : [];
  }
  return [];
}

/**
 * REAL (controller decision 224(c)): `MethodInfo.bindsOutsideBody` of a function
 * node: the pattern names (`localBindings`' rule) of each parameter in its `parameters` field whose
 * pattern is an `object_pattern` or an `array_pattern`, or a `rest_pattern` holding one (each gives
 * no PARAM), in order; then its own `name` when `fnNode` is a `function_expression` or
 * `generator_function` that has one (`const f = function g() {}` binds `g` in its body). A `this`
 * parameter and an identifier parameter bind none here (an identifier is a PARAM).
 */
function outsideBodyBindings(fnNode: SyntaxNode): readonly string[] {
  const names: string[] = [];
  const paramsNode = fnNode.childForFieldName('parameters');
  if (paramsNode !== null) {
    for (const child of paramsNode.namedChildren) {
      // javascript grammar: a formal_parameters child is the pattern itself.
      if (JS_PARAMETER_TYPES.has(child.type)) {
        names.push(...javaScriptOutsideNames(child));
        continue;
      }
      if (child.type !== 'required_parameter' && child.type !== 'optional_parameter') continue;
      const pattern = child.childForFieldName('pattern');
      if (pattern === null) continue;
      const inner =
        pattern.type === 'rest_pattern'
          ? pattern.namedChildren.find((nested) => nested.type !== 'comment')
          : pattern;
      if (inner?.type !== 'object_pattern' && inner?.type !== 'array_pattern') {
        continue;
      }
      names.push(...patternNames(pattern));
    }
  }
  if (fnNode.type === 'function_expression' || fnNode.type === 'generator_function') {
    const name = fnNode.childForFieldName('name');
    if (name !== null && name.text !== '') names.push(name.text);
  }
  return names;
}

function classifyFunctionDeclaration(node: SyntaxNode, exported: boolean): MethodInfo | undefined {
  const nameNode = node.childForFieldName('name');
  if (nameNode === null || nameNode.text === '') return undefined;
  const isAsync = hasKeyword(unnamedPrefix(node, nameNode), 'async');
  const info = classifyFunctionLike(node, nameNode, 'function', exported, isAsync);
  if (info === undefined) return undefined;
  // Decision 393: a signature with syntax error(s) is not bodiless (damaged return type can swallow `{}`).
  return node.type === 'function_signature' && collectSyntaxErrors(node, undefined).length === 0
    ? { ...info, bodiless: true }
    : info;
}

function memberNameNode(node: SyntaxNode, allowPrivate = true): SyntaxNode | undefined {
  const nameNode = node.childForFieldName('name');
  if (
    nameNode === null ||
    (nameNode.type !== 'property_identifier' &&
      (!allowPrivate || nameNode.type !== 'private_property_identifier')) ||
    nameNode.text === ''
  ) {
    return undefined;
  }
  return nameNode;
}

/**
 * Always `exported: false`: class members have no `export` of their own. In an interface a signature
 * named `constructor` is a method of that name (decision 211); in a class, a constructor.
 */
function classifyClassMethod(
  node: SyntaxNode,
  containerType?: TypeDeclKind,
): MethodInfo | undefined {
  const isInterface = containerType === 'interface';
  const nameNode = memberNameNode(node, !isInterface);
  if (nameNode === undefined) return undefined;
  const prefix = unnamedPrefix(node, nameNode);
  const kind: MethodInfo['kind'] = hasKeyword(prefix, 'get')
    ? 'getter'
    : hasKeyword(prefix, 'set')
      ? 'setter'
      : !isInterface && nameNode.text === 'constructor'
        ? 'constructor'
        : 'method';
  const isAsync = hasKeyword(prefix, 'async');
  const info = classifyFunctionLike(node, nameNode, kind, false, isAsync);
  if (info === undefined) return undefined;
  const isPrivate = node.namedChildren.some(
    (child) => child.type === 'accessibility_modifier' && child.text === 'private',
  );
  // Decision 393: a signature with syntax error(s) is not bodiless.
  const bodiless =
    (node.type === 'method_signature' || node.type === 'abstract_method_signature') &&
    collectSyntaxErrors(node, undefined).length === 0;
  const fields =
    kind === 'constructor' && node.type === 'method_definition' ? parameterProperties(node) : [];
  return {
    ...info,
    ...(hasKeyword(prefix, 'static') ? { static: true } : {}),
    ...(isPrivate ? { privateAccess: true } : {}),
    ...(bodiless ? { bodiless: true } : {}),
    ...(fields.length > 0 ? { parameterProperties: fields } : {}),
  };
}

/** REAL (BMO-263): the class fields a constructor's parameters declare, in order. */
function parameterProperties(ctor: SyntaxNode): readonly ParameterProperty[] {
  const out: ParameterProperty[] = [];
  for (const param of ctor.childForFieldName('parameters')?.namedChildren ?? []) {
    const nameNode = param.childForFieldName('pattern');
    if (nameNode?.type !== 'identifier' || !isParameterProperty(param)) continue;
    const typeText = stripTypeAnnotation(param.childForFieldName('type'), param);
    const access = param.namedChildren.find((child) => child.type === 'accessibility_modifier');
    out.push({
      node: param,
      info: {
        declares: 'MEMBER',
        name: nameNode.text,
        nameNode,
        ...(typeText !== undefined ? { typeText } : {}),
        ...(access !== undefined ? { visibility: access.text } : {}),
      },
    });
  }
  return out;
}

/**
 * Classifies a class, interface, type alias or enum declaration into a TypeDeclInfo. A class's
 * `bases` are `classBases`' (decision 224(a); absent when it gives none). `basesComplete: false`
 * (decision 272) is present only for a class or interface that has a base it does not read:
 * `typeDeclarationBasesComplete`'s rule. A type alias and an enum have no base site.
 */
function classifyTypeDeclaration(
  node: SyntaxNode,
  kind: 'class' | 'interface' | 'type_alias' | 'enum',
  exported: boolean,
  given = '',
): TypeDeclInfo | undefined {
  const nameNode = node.childForFieldName('name');
  const symbol = symbolOfClass(node);
  const isGiven = nameNode === null || isUnnamed(nameNode);
  const name = symbol?.name ?? (isGiven ? (nameNode?.text ?? given) : writtenText(nameNode));
  if (name === '') return undefined;
  const body = kind === 'type_alias' ? undefined : (node.childForFieldName('body') ?? undefined);
  const bases = kind === 'class' ? classBases(node) : undefined;
  return {
    declares: 'TYPE_DECL',
    name,
    ...(nameNode !== null && !isUnnamed(nameNode) ? { nameNode } : {}),
    ...(symbol !== undefined ? { descriptors: symbol.descriptors } : {}),
    kind,
    exported,
    structural: kind !== 'enum',
    body,
    ...(bases !== undefined ? { bases } : {}),
    ...(kind === 'class' || kind === 'interface'
      ? typeDeclarationBasesComplete(node, kind)
        ? {}
        : { basesComplete: false }
      : {}),
  };
}

/**
 * Whether every base of a class or interface is read (controller decision 272): false when its
 * header is damaged (`classBases`' check, so no base is read), when an interface has an
 * `extends_type_clause`, when a class's `class_heritage` has an `implements_clause`, or when its
 * `extends_clause` has a named child, other than `type_arguments` and `comment`, that is no name
 * chain; else true.
 */
function typeDeclarationBasesComplete(node: SyntaxNode, kind: 'class' | 'interface'): boolean {
  if (collectSyntaxErrors(node, node.childForFieldName('body') ?? undefined).length > 0) {
    return false;
  }
  if (kind === 'interface') {
    return !node.namedChildren.some((child) => child.type === 'extends_type_clause');
  }
  const heritage = node.namedChildren.find((child) => child.type === 'class_heritage');
  if (heritage === undefined) return true;
  if (heritage.namedChildren.some((child) => child.type === 'implements_clause')) return false;
  // javascript grammar: class_heritage holds the extended expression directly.
  if (!heritage.namedChildren.some((child) => child.type === 'extends_clause')) {
    return heritage.namedChildren.every(
      (child) => child.type === 'comment' || identifierChain(child) !== undefined,
    );
  }
  const extendsClause = heritage.namedChildren.find((child) => child.type === 'extends_clause');
  if (extendsClause === undefined) return true;
  return extendsClause.namedChildren.every(
    (child) =>
      child.type === 'type_arguments' ||
      child.type === 'comment' ||
      identifierChain(child) !== undefined,
  );
}

/** One dotted name: its segments, outermost first, and its last token. */
interface NameChain {
  readonly parts: readonly string[];
  readonly last: SyntaxNode;
}

/** An extends value of identifiers only: no `this`, `super`, `!`, call or parentheses. */
function identifierChain(node: SyntaxNode): NameChain | undefined {
  if (node.type === 'identifier' && node.text !== '') return { parts: [node.text], last: node };
  if (node.type !== 'member_expression') return undefined;
  const object = node.childForFieldName('object');
  const property = node.childForFieldName('property');
  if (object === null || property?.type !== 'property_identifier' || property.text === '') {
    return undefined;
  }
  const inner = identifierChain(object);
  return inner === undefined
    ? undefined
    : { parts: [...inner.parts, property.text], last: property };
}

/**
 * REAL (controller decision 224(a)): a class's `base` entries. For the `extends_clause` of its
 * `class_heritage` child: each named child that is neither `type_arguments` nor a `comment` (an
 * extended value; the grammar admits several), in order, when it is a name chain of identifiers (an
 * `identifier`, or a `member_expression` whose `object` is one and whose `property` is a
 * `property_identifier`; no `this`, `super`, call, parenthesis or `!`): `{ nameParts: its names,
 * nameNode: its last token }` (type arguments are not read: `G<T>` is G's). None at all when
 * the class's header (each of its named children but its `body`, the heritage included) is or holds
 * an ERROR or a zero-width named node at any depth: `class U extends A. {}` reads `extends A` with an
 * ERROR beside it, so A is the grammar's guess (decision 215's header damage). None for
 * `implements` (a gap row). Undefined when that leaves no entry.
 */
function classBases(node: SyntaxNode): readonly BaseInfo[] | undefined {
  if (collectSyntaxErrors(node, node.childForFieldName('body') ?? undefined).length > 0) {
    return undefined;
  }
  const heritage = node.namedChildren.find((child) => child.type === 'class_heritage');
  // javascript grammar: class_heritage holds the extended expression directly (no extends_clause).
  const extendsClause =
    heritage?.namedChildren.find((child) => child.type === 'extends_clause') ??
    (heritage?.namedChildren.some((child) => child.type === 'implements_clause')
      ? undefined
      : heritage);
  if (extendsClause === undefined) return undefined;
  const bases: BaseInfo[] = [];
  for (const child of extendsClause.namedChildren) {
    if (child.type === 'type_arguments' || child.type === 'comment') continue;
    const chain = identifierChain(child);
    if (chain === undefined) continue;
    const written = writtenText(child);
    bases.push({
      nameParts: chain.parts,
      nameNode: chain.last,
      ...(written === child.text ? {} : { written }),
    });
  }
  return bases.length === 0 ? undefined : bases;
}

/**
 * REAL (controller decision 224(a)): `TypeDeclInfo.decorators` for a class read through an
 * `export_statement`: the statement's own `decorator` children (`@d export class C {}`), then its
 * declaration's (`export @d class C {}`), in source order; undefined when there are none.
 */
function exportedClassDecorators(statement: SyntaxNode): readonly SyntaxNode[] | undefined {
  const declaration = statement.childForFieldName('declaration');
  const decorators = [
    ...statement.namedChildren.filter((child) => child.type === 'decorator'),
    ...(declaration === null
      ? []
      : declaration.namedChildren.filter((child) => child.type === 'decorator')),
  ];
  return decorators.length === 0 ? undefined : decorators;
}

function classifyFieldDefinition(node: SyntaxNode, allowPrivate = true): MemberInfo | undefined {
  const nameNode = memberNameNode(node, allowPrivate);
  if (nameNode === undefined) return undefined;
  const typeText = cleanPropertyText(stripTypeAnnotation(node.childForFieldName('type'), node));
  const value = node.childForFieldName('value') ?? undefined;
  const isStatic = hasKeyword(unnamedPrefix(node, nameNode), 'static');
  return {
    declares: 'MEMBER',
    name: nameNode.text,
    nameNode,
    ...(typeText !== undefined ? { typeText } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(isStatic ? { static: true as const } : {}),
  };
}

/** A javascript class field: a MEMBER named by a `property_identifier` or a `private_property_identifier`. */
function classifyPropertyField(node: SyntaxNode): MemberInfo | undefined {
  const nameNode = node.childForFieldName('property');
  if (
    nameNode === null ||
    (nameNode.type !== 'property_identifier' && nameNode.type !== 'private_property_identifier') ||
    nameNode.text === ''
  ) {
    return undefined;
  }
  const value = node.childForFieldName('value') ?? undefined;
  return {
    declares: 'MEMBER',
    name: nameNode.text,
    nameNode,
    ...(value !== undefined ? { value } : {}),
    ...(hasKeyword(unnamedPrefix(node, nameNode), 'static') ? { static: true as const } : {}),
  };
}

/** Classifies an enum body's bare identifier or enum_assignment into a MemberInfo. */
function classifyEnumMember(node: SyntaxNode): MemberInfo | undefined {
  if (node.type === 'property_identifier') {
    if (node.text === '') return undefined;
    return {
      declares: 'MEMBER',
      name: node.text,
      nameNode: node,
    };
  }
  const nameNode = node.childForFieldName('name');
  if (nameNode === null || nameNode.type !== 'property_identifier' || nameNode.text === '') {
    return undefined;
  }
  const value = node.childForFieldName('value') ?? undefined;
  return {
    declares: 'MEMBER',
    name: nameNode.text,
    nameNode,
    ...(value !== undefined ? { value } : {}),
  };
}

const FUNCTION_EXPRESSION_TYPES: ReadonlySet<string> = new Set([
  'arrow_function',
  'function_expression',
  'generator_function',
]);

function isAsyncFunctionExpression(fnNode: SyntaxNode): boolean {
  const before =
    fnNode.childForFieldName('name') ??
    fnNode.childForFieldName('type_parameters') ??
    fnNode.childForFieldName('parameters') ??
    fnNode.childForFieldName('parameter');
  return before !== null && hasKeyword(unnamedPrefix(fnNode, before), 'async');
}

/**
 * REAL (BMO-248): the anonymous function, generator or arrow function that `statement`
 * (`export default <value>`) exports, else undefined. A parenthesised function, a class and every
 * other value are not one. Both grammars give an `export_statement` a `value` field only after
 * `default` (`export = f` has none), so no prefix check is needed.
 */
function defaultFunctionValue(statement: SyntaxNode): SyntaxNode | undefined {
  if (statement.type !== 'export_statement') return undefined;
  const value = statement.childForFieldName('value');
  return value !== null && FUNCTION_EXPRESSION_TYPES.has(value.type) ? value : undefined;
}

/**
 * REAL (BMO-248, controller decision 444; decision 415 names the default export `default`):
 * `export default <anonymous function>` is METHOD `default`, exported, with no name range.
 */
function classifyDefaultFunction(statement: SyntaxNode): DeclarationInfo | undefined {
  const value = defaultFunctionValue(statement);
  if (value === undefined) return undefined;
  return classifyFunctionLike(
    value,
    'default',
    value.type === 'arrow_function' ? 'lambda_named' : 'function',
    true,
    isAsyncFunctionExpression(value),
  );
}

/**
 * A variable statement of one declarator, as each of several is (typescript-views.ts, DECLARATORS): a METHOD
 * (`lambda_named`) for a `const` bound to a function value, else a MEMBER. A MEMBER of a statement that is not
 * `const` (`let`, `var`) is `reassignable` (controller decision 224(c): no REACHING_DEF source); a `const` one is not.
 */
function classifyVariableStatement(
  node: SyntaxNode,
  exported: boolean,
): DeclarationInfo | undefined {
  const declarators = node.namedChildren.filter((child) => child.type === 'variable_declarator');
  if (declarators.length !== 1) return undefined;
  const [declarator] = declarators;
  if (declarator === undefined) return undefined;

  const nameNode = declarator.childForFieldName('name');
  if (nameNode === null || nameNode.type !== 'identifier' || nameNode.text === '') {
    return undefined;
  }

  const typeText = cleanPropertyText(
    stripTypeAnnotation(declarator.childForFieldName('type'), node),
  );
  const reassignable =
    node.type === 'variable_declaration' ||
    (node.type === 'lexical_declaration' && node.childForFieldName('kind')?.text === 'let');

  // Recovery guard (decision 95, sprint 84): a declarator holding an ERROR child (e.g.
  // `const broken = ;\nfunction after() {}`) is a MEMBER whose value is not read.
  if (declarator.namedChildren.some((child) => child.type === 'ERROR')) {
    return {
      declares: 'MEMBER',
      name: writtenText(nameNode),
      nameNode,
      exported,
      ...(typeText !== undefined ? { typeText } : {}),
      ...(reassignable ? { reassignable: true } : {}),
    };
  }

  const value = declarator.childForFieldName('value');
  const isConst =
    node.type === 'lexical_declaration' && node.childForFieldName('kind')?.text === 'const';
  if (isConst && value !== null && FUNCTION_EXPRESSION_TYPES.has(value.type)) {
    return classifyFunctionLike(
      value,
      nameNode,
      'lambda_named',
      exported,
      isAsyncFunctionExpression(value),
    );
  }

  return {
    declares: 'MEMBER',
    name: writtenText(nameNode),
    nameNode,
    exported,
    ...(typeText !== undefined ? { typeText } : {}),
    ...(value !== null ? { value } : {}),
    ...(reassignable ? { reassignable: true } : {}),
  };
}

/** Whether `node` is a variable statement of one declarator that is a METHOD: a `const`. */
const declaresFunction = (node: SyntaxNode): boolean =>
  node.type === 'lexical_declaration' &&
  classifyVariableStatement(node, false)?.declares === 'METHOD';

/**
 * REAL (loop 13, sprint 13V): `LanguageAdapter.compoundChildren`. The declarators of a statement in a function, each
 * as a statement of its own (typescript-views.ts), when one is a METHOD; undefined for any other node.
 */
export function declarationsWithFunction(node: SyntaxNode): readonly SyntaxNode[] | undefined {
  const parts = node.type === 'lexical_declaration' ? declarationsOf(node) : [];
  return parts.length > 1 && parts.some(declaresFunction) ? parts : undefined;
}

function classifyInner(
  node: SyntaxNode,
  container: ContainerKind,
  exported: boolean,
  containerType?: TypeDeclKind,
): DeclarationInfo | undefined {
  switch (node.type) {
    case 'class_declaration':
    case 'abstract_class_declaration':
      return container === 'TYPE_DECL'
        ? undefined
        : classifyTypeDeclaration(node, 'class', exported);
    case 'interface_declaration':
      return container === 'TYPE_DECL'
        ? undefined
        : classifyTypeDeclaration(node, 'interface', exported);
    case 'type_alias_declaration':
      return container === 'TYPE_DECL'
        ? undefined
        : classifyTypeDeclaration(node, 'type_alias', exported);
    case 'enum_declaration':
      return container === 'TYPE_DECL'
        ? undefined
        : classifyTypeDeclaration(node, 'enum', exported);
    case 'internal_module': {
      const nameNode = isNamespaceVariable(node) ? node.childForFieldName('name') : null;
      return nameNode === null
        ? undefined
        : { declares: 'MEMBER', name: writtenText(nameNode), nameNode, exported };
    }
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_signature':
      return container === 'TYPE_DECL' ? undefined : classifyFunctionDeclaration(node, exported);
    case 'method_definition':
      if (container !== 'TYPE_DECL') return classifyInlineMember(node);
      return containerType !== 'interface' && containerType !== 'enum'
        ? classifyClassMethod(node, containerType)
        : undefined;
    case 'abstract_method_signature':
      return container === 'TYPE_DECL' && containerType !== 'interface' && containerType !== 'enum'
        ? classifyClassMethod(node, containerType)
        : undefined;
    case 'pair':
      return container === 'TYPE_DECL' ? undefined : classifyInlineMember(node);
    case 'method_signature':
      return container === 'TYPE_DECL' && containerType !== 'enum'
        ? classifyClassMethod(node, containerType)
        : undefined;
    case 'public_field_definition':
      return container === 'TYPE_DECL' && containerType !== 'interface' && containerType !== 'enum'
        ? classifyFieldDefinition(node)
        : undefined;
    case 'field_definition':
      // javascript grammar: a class field, named by its `property` field; TypeScript's is
      // public_field_definition with `name`.
      return container === 'TYPE_DECL' && containerType !== 'interface' && containerType !== 'enum'
        ? classifyPropertyField(node)
        : undefined;
    case 'property_signature':
      return container === 'TYPE_DECL' && containerType === 'interface'
        ? classifyFieldDefinition(node, false)
        : undefined;
    case 'property_identifier':
    case 'enum_assignment':
      return container === 'TYPE_DECL' && containerType === 'enum'
        ? classifyEnumMember(node)
        : undefined;
    case 'lexical_declaration':
    case 'variable_declaration':
      return container === 'TYPE_DECL' ? undefined : classifyVariableStatement(node, exported);
    default:
      return undefined;
  }
}

/**
 * The declaration `node` makes, before its syntax errors are reported. `export default <anonymous
 * function>` is METHOD `default` (BMO-248, decision 444; decision 415 names the default export
 * `default`).
 */
function classifyDeclaration(
  node: SyntaxNode,
  container: ContainerKind,
  containerType?: TypeDeclKind,
): DeclarationInfo | undefined {
  if (node.type === 'export_statement') {
    if (container !== 'MODULE') return undefined;
    const declaration = node.childForFieldName('declaration');
    if (declaration === null) return classifyDefaultFunction(node);
    const info = classifyInner(declaration, container, true, containerType);
    if (info?.declares !== 'TYPE_DECL' || info.kind !== 'class') return info;
    const decorators = exportedClassDecorators(node);
    return decorators === undefined ? info : { ...info, decorators };
  }
  if (container === 'MODULE' && frameOf(node) !== undefined) return undefined;
  return classifyInner(node, container, isExportedMember(node), containerType);
}

/** True when `node` is `target` by type and span: tree-sitter wrappers are not ===. */
function sameSpan(node: SyntaxNode, target: SyntaxNode): boolean {
  return (
    node.type === target.type &&
    node.startIndex === target.startIndex &&
    node.endIndex === target.endIndex
  );
}

/** ERROR subtrees and zero-width named nodes under `node`, in source order, skipping `skip`. */
function collectSyntaxErrors(node: SyntaxNode, skip: SyntaxNode | undefined): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  const walk = (current: SyntaxNode): void => {
    for (const child of current.namedChildren) {
      if (skip !== undefined && sameSpan(child, skip)) continue;
      if (child.type === 'ERROR' || child.startIndex === child.endIndex) {
        found.push(child);
        continue;
      }
      walk(child);
    }
  };
  walk(node);
  return found;
}

/**
 * REAL: the declaration `node` makes in `container` (decisions 201, 211), or `undefined`. One read in
 * a MODULE or TYPE_DECL also reports its syntax errors (controller decision 215, owner decision 212),
 * in source order: each ERROR subtree (never descended into, so an ERROR inside an ERROR is one) and
 * each MISSING node (a zero-width named node: the grammar's stand-in for required syntax) in the
 * classified statement, its `export_statement` included. A TYPE_DECL's skip its body (each body child
 * is a statement of its own; an ERROR directly there is decision 95's) and are its `headerErrors`,
 * UNKNOWNs in its own scope as decision 117's (a type alias's whole value is header). A METHOD's skip
 * its body (Pass A does not walk it); a MEMBER's cover its whole statement, its value included (a
 * function in a MEMBER's value is no METHOD body). Both are `syntaxErrors`, UNKNOWNs in the
 * container's scope. A declaration classified in a METHOD body reports none, and an intact one none.
 * Every other field stays as it is without them, but a damaged type annotation's text is not written
 * (decision 218, `stripTypeAnnotation`): nothing is read from the damage, and nothing it
 * swallowed is invented. Decision 95's ERROR (directly under a container) is inside no declaration,
 * and a class header's direct ERROR is one header error, so nothing counts twice. A MISSING token that
 * is not a named node (`)`, `;`) is not in `namedChildren`, so it is never found. For example:
 * - `const a = ;\nfunction b() {}`: the declarator holds the ERROR `;` and reads `function b() {}` as
 *   its value: MEMBER `a` with no value, one UNKNOWN in `$root` over the `;`, and no `b`;
 * - `export const a = ;\nfunction b() {}`: the same, `a` exported;
 * - `let x: = 1`: MEMBER `x` without type_text (decision 218) and one UNKNOWN over the `=`;
 * - `class C { x = [1, @@]; }`: MEMBER `C.x` and one UNKNOWN in `C` over the `@@`;
 * - `function f(a, @@, b) {}`: METHOD `f` with PARAMs `a` and `b`, then one UNKNOWN in `$root`;
 * - `const a = ;\nconst b = ;`: MEMBER `a`, `UNKNOWN:$root:0`, MEMBER `b`, `UNKNOWN:$root:1`;
 * - `class F extends G<,> {}`: TYPE_DECL `F` and one zero-width UNKNOWN in `F` (a MISSING type).
 */
function classify(
  node: SyntaxNode,
  container: ContainerKind,
  containerType?: TypeDeclKind,
): DeclarationInfo | undefined {
  const info = classifyDeclaration(node, container, containerType);
  if (info === undefined || (container !== 'MODULE' && container !== 'TYPE_DECL')) return info;
  const found = collectSyntaxErrors(node, info.declares === 'MEMBER' ? undefined : info.body);
  if (found.length === 0) return info;
  if (info.declares === 'TYPE_DECL') return { ...info, headerErrors: found };
  if (info.declares === 'METHOD' && info.bodiless === true) {
    const { bodiless: _bodiless, ...rest } = info;
    return { ...rest, syntaxErrors: found };
  }
  return { ...info, syntaxErrors: found };
}

/**
 * Local names exported by the root's direct non-declaring `export_statement`s, in source order:
 * `export { a, b as c }` (no `from`) yields the local names (`a`, `b`), and `export default <id>;`
 * and `export = <id>;` yield `<id>`. Re-exports (`from`), `export *`, `export as namespace`,
 * non-identifier defaults/assignments and exported declarations yield none.
 */
function exportedNames(root: SyntaxNode): readonly string[] {
  const names: string[] = [];
  for (const child of root.namedChildren) {
    if (child.type !== 'export_statement') continue;
    if (child.childForFieldName('source') !== null) continue;
    if (child.childForFieldName('declaration') !== null) continue;

    const value = child.childForFieldName('value');
    if (value !== null) {
      if (value.type === 'identifier' && value.text !== '') {
        names.push(value.text);
      }
      continue;
    }

    const clause = child.namedChildren.find((c) => c.type === 'export_clause');
    if (clause !== undefined) {
      for (const spec of clause.namedChildren) {
        if (spec.type !== 'export_specifier') continue;
        const nameNode = spec.childForFieldName('name');
        if (nameNode?.type === 'identifier' && nameNode.text !== '') {
          names.push(nameNode.text);
        }
      }
      continue;
    }

    const nonComments = child.namedChildren.filter((c) => c.type !== 'comment');
    const [target] = nonComments;
    if (
      nonComments.length === 1 &&
      target?.type === 'identifier' &&
      target.text !== '' &&
      /^\s*export\s*=\s*$/.test(unnamedPrefix(child, target))
    ) {
      names.push(target.text);
    }
  }
  return names;
}

const EXPORT_DEFAULT_PREFIX = /^\s*export\s+default\s*$/;
const EXPORT_AS_NAMESPACE_PREFIX = /^\s*export\s+as\s+namespace\s*$/;

function readDeclarationNames(node: SyntaxNode): readonly string[] | undefined {
  const decl =
    node.type === 'ambient_declaration'
      ? node.namedChildren.find((child) => child.type !== 'comment')
      : node;
  if (decl === undefined) return undefined;
  switch (decl.type) {
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_signature':
    case 'enum_declaration':
    case 'internal_module':
    case 'module': {
      const name = readIdentifier(decl.childForFieldName('name'));
      return name === undefined ? undefined : [name];
    }
    case 'class_declaration':
    case 'abstract_class_declaration':
    case 'interface_declaration':
    case 'type_alias_declaration': {
      const nameNode = decl.childForFieldName('name');
      // the javascript grammar names a class with an identifier
      return (nameNode?.type === 'type_identifier' ||
        (decl.type === 'class_declaration' && nameNode?.type === 'identifier')) &&
        nameNode.text !== ''
        ? [nameNode.text]
        : undefined;
    }
    case 'import_alias': {
      const name = readIdentifier(
        decl.namedChildren.find((child) => child.type !== 'comment') ?? null,
      );
      return name === undefined ? undefined : [name];
    }
    case 'lexical_declaration':
    case 'variable_declaration': {
      const names: string[] = [];
      for (const child of decl.namedChildren) {
        if (child.type === 'comment') continue;
        if (child.type !== 'variable_declarator') return undefined;
        const name = readIdentifier(child.childForFieldName('name'));
        if (name === undefined) return undefined;
        names.push(name);
      }
      return names.length > 0 ? names : undefined;
    }
    default:
      return undefined;
  }
}

/** `entry`, told apart when it is one of `typeNamespaces`: there is no value to link an import of it to. */
const tellNamespace = (entry: ModuleExport, typeNamespaces: ReadonlySet<string>): ModuleExport =>
  entry.local !== undefined && typeNamespaces.has(entry.local)
    ? { ...entry, typeOnlyNamespace: true }
    : entry;

function readModuleExportStatement(stmt: SyntaxNode): readonly ModuleExport[] | undefined {
  if (hasError(stmt)) return undefined;

  const declaration = stmt.childForFieldName('declaration');
  if (declaration !== null) {
    const names = readDeclarationNames(declaration);
    if (names === undefined) return undefined;
    if (EXPORT_DEFAULT_PREFIX.test(unnamedPrefix(stmt, declaration))) {
      return names.length === 1 && names[0] !== undefined
        ? [{ name: 'default', local: names[0] }]
        : undefined;
    }
    return names.map((name) => ({ name, local: name }));
  }

  const value = stmt.childForFieldName('value');
  if (value !== null) {
    if (value.text === '') return undefined;
    if (defaultFunctionValue(stmt) !== undefined) return [{ name: 'default', local: 'default' }];
    const local = readIdentifier(value);
    return [local !== undefined ? { name: 'default', local } : { name: 'default' }];
  }

  const clause = stmt.namedChildren.find((child) => child.type === 'export_clause');
  if (clause !== undefined) {
    const entries: ModuleExport[] = [];
    for (const spec of clause.namedChildren) {
      if (spec.type === 'comment') continue;
      if (spec.type !== 'export_specifier') return undefined;
      const local = readIdentifier(spec.childForFieldName('name'));
      if (local === undefined) return undefined;
      const aliasNode = spec.childForFieldName('alias');
      const name = aliasNode === null ? local : readImportName(aliasNode);
      if (name === undefined) return undefined;
      entries.push({ name, local });
    }
    return entries;
  }

  const nonComments = stmt.namedChildren.filter((child) => child.type !== 'comment');
  const [target] = nonComments;
  if (
    nonComments.length === 1 &&
    target !== undefined &&
    readIdentifier(target) !== undefined &&
    EXPORT_AS_NAMESPACE_PREFIX.test(unnamedPrefix(stmt, target))
  ) {
    return [];
  }

  return undefined;
}

/**
 * REAL (controller decision 205): the names a module exports by statements of its own,
 * `ExtractedFile.exports`. Reads only the root's direct `export_statement`s that have no `source`
 * (`export ... from` is a re-export binding, never an entry), in source order:
 * - `export <declaration>`: `{ name: n, local: n }` for each name `n` it declares, in order: a
 *   function (a generator, an `async` one, an overload signature), class, abstract class,
 *   interface, type alias, enum (a `const` one), namespace or module, `export import n = ...`, a
 *   `declare` form of any of these, and each declarator of a `const`, `let` or `var` whose name is
 *   an identifier. A declaration with a name it cannot read (a destructuring declarator, a string
 *   module name, `declare global`) makes the statement unreadable.
 * - `export default <declaration>` (decorators and comments before `default` aside):
 *   `{ name: 'default', local: n }`, `n` the one name it declares; `export default <identifier>;`:
 *   `{ name: 'default', local: <identifier> }`; an anonymous function, generator or arrow function:
 *   `{ name: 'default', local: 'default' }`, the METHOD `default` Pass A declares (BMO-248), unless
 *   the table holds another entry named `default` (then no `local`); any other default value (an
 *   anonymous class, a parenthesised function, a member expression, a literal): `{ name: 'default' }`,
 *   no `local`; a value the grammar left MISSING (`export default ;`) makes the statement unreadable.
 * - `export { a, b as c, d as default }` (`export type { ... }` and inline `type` alike):
 *   `{ name: alias ?? name, local: name }` per specifier, a string alias read as its content;
 *   `export {}` gives none. A specifier whose local name is not an identifier makes the statement
 *   unreadable.
 * - `export as namespace X;` gives none (a UMD global, no module export).
 * An entry whose `local` is a namespace of the file with no value at run time has `typeOnlyNamespace`
 * (loop 13 decision 642).
 * - `export = <anything>;` makes the statement unreadable (CommonJS: what it exports is its value's).
 * `complete` is false when the root has an ERROR child or some statement is unreadable: one that
 * holds an ERROR anywhere, or is unreadable by a rule above. An unreadable statement gives no entry.
 */
function moduleExports(root: SyntaxNode): ModuleExports {
  const entries: ModuleExport[] = [];
  const typeNamespaces = typeNamespacesOf(root);
  let complete = true;
  for (const child of root.namedChildren) {
    if (child.type === 'ERROR') {
      complete = false;
      continue;
    }
    if (child.type !== 'export_statement') continue;
    if (child.childForFieldName('source') !== null) continue;
    const stmtEntries = readModuleExportStatement(child);
    if (stmtEntries === undefined) {
      complete = false;
      continue;
    }
    entries.push(...stmtEntries.map((entry) => tellNamespace(entry, typeNamespaces)));
  }
  if (entries.filter((entry) => entry.name === 'default').length > 1) {
    // Two default exports are a language error (ECMA-262 duplicate export name, TS2528): no import
    // of the module resolves to its METHOD `default`.
    return {
      entries: entries.map((entry) =>
        entry.name === 'default' && entry.local === 'default' ? { name: 'default' } : entry,
      ),
      complete,
    };
  }
  return { entries, complete };
}

// ── Imports (U6b.1b, sprint 85, controller decision 203) ──

/** Namespace, module, ambient and type-position nodes: Pass B never descends one. */
const STOP_NODE_TYPES: ReadonlySet<string> = new Set([
  'internal_module',
  'module',
  'ambient_declaration',
  'type_annotation',
  'opting_type_annotation',
  'omitting_type_annotation',
  'type_predicate_annotation',
  'asserts_annotation',
  'type_arguments',
  'type_parameters',
  'type_query',
]);

const IMPORT_TYPE_PREFIX = /^\s*import\s+type\s*$/;
const EXPORT_TYPE_PREFIX = /^\s*export\s+type\s*$/;

function hasError(node: SyntaxNode): boolean {
  return node.type === 'ERROR' || node.namedChildren.some(hasError);
}

function readIdentifier(node: SyntaxNode | null): string | undefined {
  return node?.type === 'identifier' && node.text !== '' ? node.text : undefined;
}

/**
 * Reads a closed single- or double-quoted `string` node as the exact text between its quotes
 * (escapes and spaces kept, never trimmed or decoded). Returns `undefined` when empty, unclosed,
 * holding an ERROR subtree or holding U+0000.
 */
export function readStringLiteral(node: SyntaxNode | null): string | undefined {
  if (node?.type !== 'string' || hasError(node)) return undefined;
  const { text } = node;
  const quote = text[0];
  if (text.length < 2 || (quote !== "'" && quote !== '"') || text.at(-1) !== quote) {
    return undefined;
  }
  const content = text.slice(1, -1);
  return content === '' || content.includes('\u0000') ? undefined : content;
}

/**
 * Reads a closed `template_string` with no `template_substitution` child as the exact text between
 * its backticks (escapes and spaces kept, never trimmed or decoded). Returns `undefined` when it
 * holds a substitution, is empty, unclosed, holds an ERROR subtree or holds U+0000.
 */
function readNoSubTemplateLiteral(node: SyntaxNode): string | undefined {
  if (
    node.type !== 'template_string' ||
    hasError(node) ||
    node.namedChildren.some((child) => child.type === 'template_substitution')
  ) {
    return undefined;
  }
  const { text } = node;
  if (text.length < 2 || text[0] !== '`' || text.at(-1) !== '`') return undefined;
  const content = text.slice(1, -1);
  return content === '' || content.includes('\u0000') ? undefined : content;
}

function readImportName(node: SyntaxNode | null): string | undefined {
  if (node?.type === 'identifier') return readIdentifier(node);
  if (node?.type === 'string') return readStringLiteral(node);
  // The JavaScript grammar reads this word of a specifier as a keyword, TypeScript's as a name.
  return node?.type === 'default' ? 'default' : undefined;
}

interface ParsedBinding {
  readonly info: ImportBindingInfo;
  readonly aliased: boolean;
}

function namedBinding(
  nameNode: SyntaxNode,
  module: string,
  imported: string,
  local: string,
  exported: boolean,
  aliased: boolean,
): ParsedBinding {
  return {
    info: {
      nameNode,
      nameParts: [imported],
      binding: {
        module,
        relativeDepth: 0,
        imported,
        local,
        ...(exported ? { reexport: true } : {}),
      },
      exported,
    },
    aliased,
  };
}

function wholeModuleBinding(
  sourceNode: SyntaxNode,
  module: string,
  local: string,
  exported: boolean,
  aliased: boolean,
): ParsedBinding {
  return {
    info: {
      nameNode: sourceNode,
      nameParts: [module],
      binding: { module, relativeDepth: 0, local, ...(exported ? { reexport: true } : {}) },
      exported,
    },
    aliased,
  };
}

/** The `as` keyword as a whole first token (`asserts` and `async` are other tokens). */
const AS_KEYWORD_FIRST = /^as(?![\w$])/;

/** An ERROR whose first token is the `as` keyword: its text before its first named child starts with it. */
function isDanglingAsError(node: SyntaxNode | undefined): boolean {
  if (node?.type !== 'ERROR') return false;
  const first = node.namedChildren[0];
  const lead =
    first === undefined ? node.text : node.text.slice(0, first.startIndex - node.startIndex);
  return AS_KEYWORD_FIRST.test(lead);
}

function readSpecifiers(
  container: SyntaxNode,
  specifierType: 'import_specifier' | 'export_specifier',
  module: string,
  exported: boolean,
  out: ParsedBinding[],
): void {
  const children = container.namedChildren.filter((child) => child.type !== 'comment');
  for (let i = 0; i < children.length; i += 1) {
    const spec = children[i];
    if (spec === undefined || spec.type !== specifierType || hasError(spec)) continue;
    if (specifierType === 'export_specifier' && isDanglingAsError(children[i + 1])) continue;
    const nameNode = spec.childForFieldName('name');
    const imported = readImportName(nameNode);
    if (nameNode === null || imported === undefined) continue;
    const aliasNode = spec.childForFieldName('alias');
    const local = aliasNode === null ? imported : readImportName(aliasNode);
    if (local === undefined) continue;
    out.push(namedBinding(nameNode, module, imported, local, exported, aliasNode !== null));
  }
}

/**
 * Whether every specifier of `container`, whose braces are not empty, is written `type X` (loop 13
 * decision 587). `{ type }` and `{ type as D }` import a name `type`, so nothing precedes their name.
 */
function everySpecifierIsType(
  container: SyntaxNode,
  specifierType: 'import_specifier' | 'export_specifier',
): boolean {
  const specifiers = container.namedChildren.filter((child) => child.type !== 'comment');
  return specifiers.every((spec) => {
    const name = spec.type === specifierType ? spec.childForFieldName('name') : null;
    return name !== null && !hasError(spec) && /^\s*type\s*$/.test(unnamedPrefix(spec, name));
  });
}

function isEmptyBraces(node: SyntaxNode): boolean {
  return node.namedChildren.every((child) => child.type === 'comment');
}

/**
 * Classifies an `import_statement` or an `export_statement` with a `source` into an `ImportInfo`,
 * or `undefined` when unreadable or left with no binding outside a side-effect form (decision 203):
 * - the module is the `source` string's exact text between its quotes (escapes and spaces kept,
 *   never trimmed or normalised); `sourceText` is the module, each binding's `relativeDepth` is 0.
 *   A source that is not a closed quote literal, is empty, holds an ERROR or holds U+0000 gives no
 *   IMPORT, and so does an ERROR directly in the statement before its source. `import x =
 *   require('m')` reads its module from the `import_require_clause`'s `source`.
 * - bindings, in source order, each `{ nameNode, nameParts, binding, exported }`: a default import
 *   `a` is `{ imported: 'default', local: a }` at `a`, `nameParts: ['default']`; a named import or
 *   re-export specifier is `{ imported: name, local: alias ?? name }` at the name token (I20), a
 *   string name or alias read as its content, `nameParts: [imported]`; `* as ns`, `import x =
 *   require(..)` and `export * as ns` bind the whole module `{ local }` with no `imported`, at the
 *   module string, `nameParts: [module]`; `export * from` is `{ imported: '*', local: '*' }` at the
 *   module string, `nameParts: ['*']`. An ERROR in a clause is no binding; a specifier holding an
 *   ERROR, or whose name or alias is empty (MISSING) or unreadable, is no binding; sibling
 *   specifiers keep theirs. An `export_specifier` whose next non-comment sibling is an ERROR that
 *   begins with the `as` keyword (`export { a as } from 'm'`, `export { a as ; } from 'm'`: the
 *   grammar keeps `a` intact and leaves the `as` beside it, so the exported name is cut off) is no
 *   binding either (controller decision 204.2); an ERROR that begins with anything else (a name, a
 *   punctuation token) beside a specifier leaves that specifier its binding.
 * - `importedNames`: each binding's imported name, in order (a whole-module binding adds none).
 *   `alias`: only when there is exactly one binding and it was written with `as` (`b as c`, `* as
 *   ns`, `export * as ns`); a default import and `import x = require` have none.
 * - `typeOnly`: the statement's own keywords before its first non-comment named child read `import
 *   type` / `export type` (`unnamedPrefix`); an inline `{ type T }` and `import type from` are not.
 *   `typeSpecifiersOnly`: not so, and its braces hold only specifiers written `type X`, one or more,
 *   and nothing is bound beside them (loop 13 decision 587).
 * - `exported`: true for each binding of an `export ... from` (a re-export binds no local name: its
 *   `local` is the name this module exports, never a name in its scope; sprint 88's call binding
 *   must not read it as one); false for a plain import, whose export Pass B reads from the file's
 *   `exportedNames` (`PassBInput.exportedNames`). Each binding of an `export ... from` (named,
 *   `export *`, `export * as ns`) also carries `binding.reexport: true` (controller decision 205);
 *   a plain import's binding has no `reexport` key, exported or not.
 * - no binding left: an IMPORT with no name and no binding only for a side-effect form (`import
 *   'm'`, `import {} from 'm'`, `export {} from 'm'`, comments inside braces allowed); otherwise
 *   `undefined`.
 */
function classifyImport(node: SyntaxNode): ImportInfo | undefined {
  const isExport = node.type === 'export_statement';
  const requireClause = isExport
    ? undefined
    : node.namedChildren.find((child) => child.type === 'import_require_clause');
  const sourceNode =
    requireClause !== undefined
      ? requireClause.childForFieldName('source')
      : node.childForFieldName('source');
  if (sourceNode === null) return undefined;

  if (
    node.namedChildren.some(
      (child) => child.type === 'ERROR' && child.endIndex <= sourceNode.startIndex,
    )
  ) {
    return undefined;
  }

  const module = readStringLiteral(sourceNode);
  if (module === undefined) return undefined;

  const firstNonComment = node.namedChildren.find((child) => child.type !== 'comment');
  const prefix = firstNonComment !== undefined ? unnamedPrefix(node, firstNonComment) : '';
  const typeOnly = (isExport ? EXPORT_TYPE_PREFIX : IMPORT_TYPE_PREFIX).test(prefix);

  const parsed: ParsedBinding[] = [];
  let sideEffect = false;
  let typeSpecifiers = false;

  if (isExport) {
    const exportClause = node.namedChildren.find((child) => child.type === 'export_clause');
    const nsExport = node.namedChildren.find((child) => child.type === 'namespace_export');
    if (exportClause !== undefined) {
      if (isEmptyBraces(exportClause)) {
        sideEffect = true;
      } else {
        readSpecifiers(exportClause, 'export_specifier', module, true, parsed);
        typeSpecifiers = everySpecifierIsType(exportClause, 'export_specifier');
      }
    } else if (nsExport !== undefined) {
      if (!hasError(nsExport)) {
        const target = nsExport.namedChildren.find((child) => child.type !== 'comment') ?? null;
        const local = readImportName(target);
        if (local !== undefined) {
          parsed.push(wholeModuleBinding(sourceNode, module, local, true, true));
        }
      }
    } else {
      parsed.push(namedBinding(sourceNode, module, '*', '*', true, false));
    }
  } else if (requireClause !== undefined) {
    if (hasError(requireClause)) return undefined;
    const target = requireClause.namedChildren.find((child) => child.type === 'identifier') ?? null;
    const local = readIdentifier(target);
    if (local !== undefined) {
      parsed.push(wholeModuleBinding(sourceNode, module, local, false, false));
    }
  } else {
    const importClause = node.namedChildren.find((child) => child.type === 'import_clause');
    if (importClause === undefined) {
      sideEffect = true;
    } else {
      const clauseParts = importClause.namedChildren.filter((child) => child.type !== 'comment');
      if (
        clauseParts.length === 1 &&
        clauseParts[0]?.type === 'named_imports' &&
        isEmptyBraces(clauseParts[0])
      ) {
        sideEffect = true;
      } else {
        for (const part of clauseParts) {
          if (part.type === 'identifier') {
            const local = readIdentifier(part);
            if (local !== undefined) {
              parsed.push(namedBinding(part, module, 'default', local, false, false));
            }
          } else if (part.type === 'namespace_import') {
            if (hasError(part)) continue;
            const target = part.namedChildren.find((child) => child.type !== 'comment') ?? null;
            const local = readIdentifier(target);
            if (local !== undefined) {
              parsed.push(wholeModuleBinding(sourceNode, module, local, false, true));
            }
          } else if (part.type === 'named_imports') {
            readSpecifiers(part, 'import_specifier', module, false, parsed);
            typeSpecifiers =
              clauseParts.length === 1 && everySpecifierIsType(part, 'import_specifier');
          }
        }
      }
    }
  }

  if (parsed.length === 0 && !sideEffect) return undefined;

  const bindings = parsed.map((entry) => entry.info);
  const importedNames = bindings.flatMap((entry) =>
    entry.binding.imported !== undefined ? [entry.binding.imported] : [],
  );
  const only = parsed.length === 1 ? parsed[0] : undefined;
  const alias = only !== undefined && only.aliased ? only.info.binding.local : undefined;

  return {
    emits: 'IMPORT',
    sourceText: module,
    importedNames,
    ...(alias !== undefined ? { alias } : {}),
    typeOnly,
    ...(typeSpecifiers && !typeOnly ? { typeSpecifiersOnly: true } : {}),
    bindings,
  };
}

// ── Calls (U6b.2a, sprint 88a, controller decision 224) ──

/** Nested named declarations: never descended (decision 92), wherever Pass B meets one, but for a class's computed names. */
const NESTED_DECLARATION_TYPES: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'class',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
]);

/** Of those, the classes: Pass B reads the computed names of their members, and nothing else. */
const CLASS_TYPES: ReadonlySet<string> = new Set([...CLASS_NODE_TYPES, 'class']);

/** Inline function values: their calls are the enclosing region's (as Python's lambda). */
const INLINE_FUNCTION_TYPES: ReadonlySet<string> = new Set([
  'arrow_function',
  'function_expression',
  'generator_function',
  'method_definition',
]);

/** The operator token: its text, or its type when the text is empty (`<`, `typeof`). */
function operatorToken(node: SyntaxNode): string {
  return node.text !== '' ? node.text : node.type;
}

/**
 * REAL (owner decision 385): true when `node`, after any number of `member_expression` (its
 * `object`) and `unary_expression` whose operator is `typeof` (its `argument`), is a
 * `call_expression` whose `function` is the `import` keyword.
 */
function isImportCallOperand(node: SyntaxNode): boolean {
  let current = node;
  for (;;) {
    if (current.type === 'member_expression') {
      const object = current.childForFieldName('object');
      if (object === null) return false;
      current = object;
      continue;
    }
    if (current.type === 'unary_expression') {
      const operator = current.childForFieldName('operator');
      if (operator === null || operatorToken(operator) !== 'typeof') return false;
      const argument = current.childForFieldName('argument');
      if (argument === null) return false;
      current = argument;
      continue;
    }
    break;
  }
  return (
    current.type === 'call_expression' && current.childForFieldName('function')?.type === 'import'
  );
}

/**
 * REAL (owner decision 385), TypeScript and TSX only. A `binary_expression` whose operator is `<`
 * or `>` (never `<=`, `>=`, `<<`, `>>`): an operand that `isImportCallOperand` is not walked. The
 * pinned grammar misreads a generic call's import-type argument as comparisons
 * (`f<import('./m').T>(x)`); tsc reads no runtime import. Neither operand matches: undefined, so
 * `classifyExpression` answers exactly as before. A `call_expression` is not this shape, so a
 * misbound generic call (family 1; a `binary_expression` only on its spine) is unchanged.
 */
function angleImportSkip(node: SyntaxNode): ExpressionVerdict | undefined {
  if (node.type !== 'binary_expression') return undefined;
  const operator = node.childForFieldName('operator');
  if (operator === null) return undefined;
  const token = operatorToken(operator);
  if (token !== '<' && token !== '>') return undefined;
  const ordered = [node.childForFieldName('left'), node.childForFieldName('right')]
    .filter((side): side is SyntaxNode => side !== null)
    .toSorted((a, b) => a.startIndex - b.startIndex);
  let skipped = false;
  const walkInto: SyntaxNode[] = [];
  for (const side of ordered) {
    if (isImportCallOperand(side)) skipped = true;
    else walkInto.push(side);
  }
  if (!skipped) return undefined;
  return { emits: 'none', descend: 'into', walkInto };
}

/**
 * The TypeScript and TSX adapters' `classifyExpression`: decision 385's rule, then
 * `classifyExpression`. JavaScript calls `classifyExpression` and keeps the IMPORT.
 */
function classifyTypeScriptExpression(node: SyntaxNode): ExpressionVerdict | undefined {
  return angleImportSkip(node) ?? classifyExpression(node);
}

/**
 * REAL: Pass B's question for each node it walks (decisions 203, 224, 366-368, 376), in this order.
 * The TypeScript and TSX adapters apply the first bullet (`classifyTypeScriptExpression`), then this
 * function. JavaScript calls this function, so that bullet is not its rule.
 * - TypeScript and TSX only (owner decision 385): a `binary_expression` whose operator is `<` or `>`
 *   (the operator child's text, or its type when the text is empty; never `<=`, `>=`, `<<`, `>>`):
 *   an operand (`left` or `right`) that, after unwrapping any number of `member_expression` (its
 *   `object`) and `unary_expression` whose operator is `typeof` (its `argument`), is a
 *   `call_expression` whose `function` is the `import` keyword, is not walked (no IMPORT, no CALL,
 *   nothing below it). Answer `{ emits: 'none', descend: 'into', walkInto }` of the other operands,
 *   in source order. The pinned grammar misreads a generic call's import-type argument as
 *   comparisons (`f<import('./m').T>(x)`); tsc reads no runtime import. When neither operand
 *   matches, this function classifies the node by the rules below. A `call_expression` is not this
 *   rule, so a misbound generic call (family 1, a `binary_expression` on its spine) is unchanged.
 * - an import statement or an `export ... from`: classifyImport's (never descended);
 * - a namespace, module, ambient or type-position node (`type_annotation`, `type_arguments`,
 *   `type_parameters`, `type_query`, etc.): `stop` (a type-level `import()` gives nothing);
 * - an `as_expression` or `satisfies_expression`: `descend: 'into'` its expression child only
 *   (never its type);
 * - a nested named declaration (decision 92: never descended, its calls are no region's): a function
 *   or generator declaration, an interface, type alias or enum declaration, and a variable statement
 *   that classify reads as a METHOD (a `const` whose one declarator's value is a function): `stop`.
 *   Of several declarators Pass B stops at each that Pass A declared (loop 13 decision 628);
 * - a class (declaration, abstract declaration, or `class` expression; loop 13, sprint 13P):
 *   `descend: 'into'` the computed names of its methods, accessors and fields, which run where the
 *   class stands (ECMA-262 15.7.14), and nothing else of it (decision 92);
 * - a member no code makes, which Pass B meets in a class or interface of the module (a signature, or an
 *   `abstract` or `declare` field with no decorator; loop 13, sprint 13Q): `stop`, its computed name never runs;
 * - an inline function value: an arrow function, a function expression (named or not), a generator
 *   function expression, and a `method_definition` Pass B meets (an object literal's method, or a
 *   class method Pass A did not declare): `transparent` (its calls are the enclosing region's; a
 *   class field's arrow body is detached from the class as Python's lambda, decision 133);
 * - family 1 (D2, decision 346; BMO-175's await shape, decision 345, is one case): a misbound generic
 *   call, or the outermost node of a postfix chain on one, read through tsc's tree (misbound,
 *   misboundView), else descended ordinarily when it is damaged;
 * - a `call_expression`, `new_expression`, `await_expression` or `decorator`: classifyCall's answer
 *   (including dynamic `import(...)`, which returns an `ImportInfo`, a dynamic `CallInfo` or
 *   `undefined` for an empty/U+0000 literal);
 * - anything else: undefined (descended ordinarily).
 */
export function classifyExpression(node: SyntaxNode): ExpressionVerdict | undefined {
  if (node.type === 'import_statement') return classifyImport(node);
  if (node.type === 'export_statement') {
    return node.childForFieldName('source') === null ? undefined : classifyImport(node);
  }
  if (CLASS_TYPES.has(node.type)) {
    const walkInto = computedNamesIn(node.childForFieldName('body'));
    return { emits: 'none', descend: 'into', walkInto };
  }
  if (makesNoMember(node)) return { emits: 'none', descend: 'stop' };
  if (STOP_NODE_TYPES.has(node.type) || NESTED_DECLARATION_TYPES.has(node.type)) {
    return { emits: 'none', descend: 'stop' };
  }
  if (node.type === 'as_expression' || node.type === 'satisfies_expression') {
    const expr = firstExpression(node);
    return { emits: 'none', descend: 'into', walkInto: expr === undefined ? [] : [expr] };
  }
  if (declaresFunction(node)) return { emits: 'none', descend: 'stop' };
  if (INLINE_FUNCTION_TYPES.has(node.type)) return { emits: 'none', descend: 'transparent' };
  const bound = misboundBelow(node) ?? misbound(node);
  if (bound !== undefined) {
    return bound.damaged
      ? undefined
      : { emits: 'none', descend: 'into', walkInto: [misboundView(node, bound)] };
  }
  if (CALL_KIND_OF.has(node.type)) return classifyCall(node);
  return undefined;
}

const CALL_KIND_OF: ReadonlyMap<string, CallKind> = new Map([
  ['call_expression', 'call'],
  ['new_expression', 'new'],
  ['await_expression', 'await'],
  ['decorator', 'decorator'],
]);

/** The first named child that is not a comment: a node's expression. */
function firstExpression(node: SyntaxNode): SyntaxNode | undefined {
  return node.namedChildren.find((child) => child.type !== 'comment');
}

/** True when a direct named child is an ERROR or zero-width, `skip` (the arguments node) aside. */
function hasDirectDamage(node: SyntaxNode, skip: SyntaxNode | null): boolean {
  return node.namedChildren.some(
    (child) =>
      (skip === null || !sameSpan(child, skip)) &&
      (child.type === 'ERROR' || child.startIndex === child.endIndex),
  );
}

/** A `non_null_expression` read as its expression, at any depth. */
function unwrapNonNull(node: SyntaxNode): SyntaxNode {
  let current = node;
  while (current.type === 'non_null_expression') {
    const inner = firstExpression(current);
    if (inner === undefined) return current;
    current = inner;
  }
  return current;
}

/** A receiver's name chain: `this` or `super` only as its innermost segment, `!` read through. */
function callNameChain(node: SyntaxNode): NameChain | undefined {
  const current = unwrapNonNull(node);
  if (current.type === 'identifier' && current.text !== '') {
    return { parts: [current.text], last: current };
  }
  if ((current.type === 'this' || current.type === 'super') && current.text !== '') {
    return { parts: [current.text], last: current };
  }
  if (current.type !== 'member_expression') return undefined;
  const object = current.childForFieldName('object');
  const property = current.childForFieldName('property');
  if (object === null || property?.type !== 'property_identifier' || property.text === '') {
    return undefined;
  }
  const inner = callNameChain(object);
  return inner === undefined
    ? undefined
    : { parts: [...inner.parts, property.text], last: property };
}

/** One argument: a bare identifier carries its text; every other node stays a node only. */
function readArg(node: SyntaxNode): CallInfo['args'][number] {
  return node.type === 'identifier' && node.text !== ''
    ? { node, identifier: node.text }
    : { node };
}

/** The args: a tagged template, then its substitutions; else each non-comment child. */
function readArgs(argsNode: SyntaxNode | null): CallInfo['args'] {
  if (argsNode === null) return [];
  if (argsNode.type === 'template_string') {
    const args: Array<CallInfo['args'][number]> = [readArg(argsNode)];
    for (const child of argsNode.namedChildren) {
      if (child.type !== 'template_substitution') continue;
      const expr = firstExpression(child);
      if (expr !== undefined) args.push(readArg(expr));
    }
    return args;
  }
  return argsNode.namedChildren.filter((child) => child.type !== 'comment').map(readArg);
}

/** A callee read as a CALL, or undefined when it is not a name (`!` unwrapped; no `builtin`). */
function readCallee(
  callee: SyntaxNode,
  kind: CallKind,
  args: CallInfo['args'],
): CallInfo | undefined {
  const node = unwrapNonNull(callee);
  if ((node.type === 'identifier' || node.type === 'super') && node.text !== '') {
    return {
      emits: 'CALL',
      kind,
      calleeName: writtenText(node),
      nameParts: [node.text],
      nameNode: node,
      args,
    };
  }
  if (node.type !== 'member_expression' && node.type !== 'nested_identifier') return undefined;
  const object = node.childForFieldName('object');
  const property = node.childForFieldName('property');
  if (
    object === null ||
    property === null ||
    (property.type !== 'property_identifier' && property.type !== 'private_property_identifier') ||
    property.text === ''
  ) {
    return undefined;
  }
  const chain = callNameChain(object);
  return {
    emits: 'CALL',
    kind,
    calleeName: property.text,
    receiverText: writtenText(object).replaceAll('\u0000', ''),
    nameParts: chain === undefined ? [property.text] : [...chain.parts, property.text],
    nameNode: property,
    ...(chain === undefined ? {} : { receiverNode: chain.last }),
    args,
  };
}

/** REAL: `LanguageAdapter.readValue`: `node` read as the callee of `node()` (loop 13 decision 596). */
export function readValue(node: SyntaxNode): CallInfo | undefined {
  if (standsForClass(node)) return undefined;
  if (node.type === 'shorthand_property_identifier' && node.text !== '') {
    return {
      emits: 'CALL',
      kind: 'call',
      calleeName: node.text,
      nameParts: [node.text],
      nameNode: node,
      args: [],
    };
  }
  // `import r = o.f` is `var r = o.f` to JavaScript, and its `o.f` a nested_identifier here.
  return ['identifier', 'member_expression', 'nested_identifier'].includes(node.type)
    ? readCallee(node, 'call', [])
    : undefined;
}

/** True when the callee's path, before unwrapping `!`, holds an ERROR or a zero-width named child. */
function calleeDamaged(callee: SyntaxNode, argsNode: SyntaxNode | null): boolean {
  let current: SyntaxNode | null = callee;
  while (
    current !== null &&
    (current.type === 'member_expression' || current.type === 'non_null_expression')
  ) {
    if (hasDirectDamage(current, argsNode)) return true;
    current =
      current.type === 'member_expression'
        ? current.childForFieldName('object')
        : (firstExpression(current) ?? null);
  }
  return false;
}

/** A call or `new` read as one CALL, or undefined when it is damaged or nameless. */
function readInvoked(
  host: SyntaxNode,
  callee: SyntaxNode | null,
  argsNode: SyntaxNode | null,
  kind: CallKind,
): CallInfo | undefined {
  if (hasDirectDamage(host, argsNode) || callee === null || calleeDamaged(callee, argsNode)) {
    return undefined;
  }
  const info = readCallee(callee, kind, readArgs(argsNode));
  if (info === undefined || (kind !== 'call' && kind !== 'await')) return info;
  const module = resolvedModule(info);
  return module === undefined ? info : { ...info, resolvesModule: module };
}

/**
 * The module a `require.resolve(m)` or `import.meta.resolve(m)` call names (loop 13 decision 587), m
 * read as a dynamic import's specifier is (decision 376); undefined for any other call. `require` is
 * read by its name alone: a `createRequire` result of that name finds modules the same way.
 */
function resolvedModule(info: CallInfo): string | undefined {
  if (info.calleeName !== 'resolve') return undefined;
  if (info.receiverText !== 'require' && info.receiverText !== 'import.meta') return undefined;
  const first = info.args[0]?.node;
  return first === undefined
    ? undefined
    : (readStringLiteral(first) ?? readNoSubTemplateLiteral(first));
}

/** The child a postfix node is chained on, or null (parentheses end a chain). */
function chainedOn(node: SyntaxNode): SyntaxNode | null {
  switch (node.type) {
    case 'call_expression':
      return node.childForFieldName('function');
    case 'member_expression':
    case 'subscript_expression':
      return node.childForFieldName('object');
    case 'non_null_expression':
      return firstExpression(node) ?? null;
    default:
      return null;
  }
}

/** The operand tsc binds a call to under `node` (a prefix operator or a binary operator), or undefined. */
function boundOperand(node: SyntaxNode): SyntaxNode | undefined {
  switch (node.type) {
    case 'unary_expression':
      return node.childForFieldName('argument') ?? undefined;
    case 'await_expression':
      return firstExpression(node);
    case 'binary_expression':
      return node.childForFieldName('right') ?? undefined;
    case 'type_assertion':
      return node.namedChildren.findLast((child) => child.type !== 'comment');
    case 'update_expression': {
      const argument = node.childForFieldName('argument');
      return argument !== null && argument.startIndex > node.startIndex ? argument : undefined;
    }
    case 'new_expression':
      return node.childForFieldName('arguments') === null
        ? (node.childForFieldName('constructor') ?? undefined)
        : undefined;
    default:
      return undefined;
  }
}

/** Family 1's shape (D2): the call `call`, the nodes tsc binds it under, and whether any is damaged. */
interface Misbound {
  readonly call: SyntaxNode;
  readonly damaged: boolean;
  readonly bangs: readonly SyntaxNode[];
  /** Operator nodes, outermost first, the `new` with no arguments excluded. */
  readonly spine: readonly SyntaxNode[];
  readonly leaf: SyntaxNode;
  readonly newed: SyntaxNode | undefined;
}

/** `node`'s family 1 shape when it is a generic call_expression the grammar bound to an operator. */
function misbound(node: SyntaxNode): Misbound | undefined {
  if (node.type !== 'call_expression' || node.childForFieldName('type_arguments') === null) {
    return undefined;
  }
  const bangs: SyntaxNode[] = [];
  const spine: SyntaxNode[] = [];
  let current: SyntaxNode | undefined | null = node.childForFieldName('function');
  while (current !== null && current !== undefined) {
    if (current.type === 'non_null_expression') {
      bangs.push(current);
      current = firstExpression(current);
      continue;
    }
    const operand = boundOperand(current);
    if (operand === undefined) break;
    spine.push(current);
    current = operand;
  }
  if (current === null || current === undefined || spine.length === 0) return undefined;
  const damaged =
    [...bangs, ...spine].some((n) => hasDirectDamage(n, null)) ||
    ['unary_expression', 'await_expression', 'binary_expression', 'type_assertion'].includes(
      current.type,
    );
  const innermost = spine[spine.length - 1]!;
  const newed =
    innermost.type === 'new_expression' && innermost.childForFieldName('arguments') === null
      ? innermost
      : undefined;
  if (newed !== undefined) spine.pop();
  return { call: node, damaged, bangs, spine, leaf: current, newed };
}

/** The first misbound call that `node` is chained on (`node` itself excluded), if any. */
function misboundBelow(node: SyntaxNode): Misbound | undefined {
  for (let current = chainedOn(node); current !== null; current = chainedOn(current)) {
    const found = misbound(current);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The swap that gives `value` in place of the child spanning `key`, every other child as it is. */
function swapping(key: SyntaxNode, value: SyntaxNode): (child: SyntaxNode) => SyntaxNode {
  return (child) => (sameSpan(child, key) ? value : child);
}

/** tsc's tree under `top` (the call or the outermost node of its chain), as one view; see C-EXTRACT. */
function misboundView(top: SyntaxNode, { call, bangs, spine, leaf, newed }: Misbound): SyntaxNode {
  const slice = (from: number, to: number): string =>
    top.text.slice(from - top.startIndex, to - top.startIndex);
  const build = (
    node: SyntaxNode,
    start: SyntaxNode,
    end: SyntaxNode,
    swap: (child: SyntaxNode) => SyntaxNode,
  ): SyntaxNode => ({
    type: node.type,
    startIndex: start.startIndex,
    startPosition: start.startPosition,
    endIndex: end.endIndex,
    endPosition: end.endPosition,
    namedChildren: node.namedChildren.map(swap),
    childForFieldName: (name) => {
      const child = node.childForFieldName(name);
      return child === null ? null : swap(child);
    },
    text: slice(start.startIndex, end.endIndex),
    ...(node.hasError === undefined ? {} : { hasError: node.hasError }),
  });

  let callee = leaf;
  // The walk met the bangs outermost first, each holding the next: reversed, innermost first.
  for (const bang of bangs.toReversed()) {
    callee = build(bang, leaf, bang, swapping(firstExpression(bang)!, callee));
  }
  const fn = call.childForFieldName('function')!;
  let view: SyntaxNode;
  let base: SyntaxNode;
  if (newed === undefined) {
    base = callee;
    view = build(call, callee, call, swapping(fn, callee));
  } else {
    base = newed;
    const swap = swapping(newed.childForFieldName('constructor')!, callee);
    view = {
      type: newed.type,
      startIndex: newed.startIndex,
      startPosition: newed.startPosition,
      endIndex: call.endIndex,
      endPosition: call.endPosition,
      namedChildren: [
        ...newed.namedChildren.map(swap),
        ...call.namedChildren.filter((child) => !sameSpan(child, fn)),
      ],
      childForFieldName: (name) =>
        name === 'constructor' ? callee : name === 'function' ? null : call.childForFieldName(name),
      text: slice(newed.startIndex, call.endIndex),
      ...(call.hasError === undefined ? {} : { hasError: call.hasError }),
    };
  }
  view = unwrapCallee(view);
  const chain: SyntaxNode[] = [];
  for (let cur: SyntaxNode = top; !sameSpan(cur, call); cur = chainedOn(cur)!) chain.push(cur);
  for (let i = chain.length - 1; i >= 0; i--) {
    const node = chain[i]!;
    view = build(node, base, node, swapping(chainedOn(node)!, view));
  }
  for (let i = spine.length - 1; i >= 0; i--) {
    const op = spine[i]!;
    view = build(op, op, top, swapping(boundOperand(op)!, view));
  }
  return view;
}

/**
 * REAL (BMO-221; decisions 366, 367, 376): classifies a `call_expression` whose `function` is the
 * `import` keyword. First non-comment argument:
 * - a non-empty closed string or no-substitution template literal (no ERROR, no U+0000): for kind
 *   `'call'`, an `ImportInfo` with `dynamic: true`, one whole-module binding (`local: ''`), and
 *   `walkInto` the remaining arguments; for `'await'`, `undefined` so Pass B descends and ranges
 *   the IMPORT over the call only;
 * - an empty, U+0000, unclosed or ERROR-holding string or no-substitution template literal:
 *   `undefined` (the narrowed dynamic-import gap row: neither IMPORT nor CALL);
 * - anything else (no argument, spread, expression, template with substitution, parenthesised
 *   literal): a dynamic `CallInfo` (`calleeName: 'import'`, `nameParts: []`, no `nameNode`,
 *   `dynamic: true`).
 */
function classifyDynamicImport(
  callNode: SyntaxNode,
  argsNode: SyntaxNode | null,
  kind: 'call' | 'await',
): ImportInfo | CallInfo | undefined {
  if (argsNode === null || argsNode.type !== 'arguments' || hasDirectDamage(callNode, argsNode)) {
    return undefined;
  }
  const argNodes = argsNode.namedChildren.filter((child) => child.type !== 'comment');
  const first = argNodes[0];
  const isNoSubTemplate =
    first?.type === 'template_string' &&
    !first.namedChildren.some((child) => child.type === 'template_substitution');
  if (first !== undefined && (first.type === 'string' || isNoSubTemplate)) {
    const text =
      first.type === 'string' ? readStringLiteral(first) : readNoSubTemplateLiteral(first);
    if (text === undefined || kind === 'await') return undefined;
    const rest = argNodes.slice(1);
    return {
      emits: 'IMPORT',
      dynamic: true,
      sourceText: text,
      importedNames: [],
      typeOnly: false,
      bindings: [wholeModuleBinding(first, text, '', false, false).info],
      ...(rest.length > 0 ? { walkInto: rest } : {}),
    };
  }
  return {
    emits: 'CALL',
    kind,
    calleeName: 'import',
    nameParts: [],
    args: readArgs(argsNode),
    dynamic: true,
  };
}

/**
 * REAL (controller decisions 224 (a), (b), 366, 367, 376): one call or dynamic `import()` site as
 * syntax, or undefined when `node` gives no element (Pass B then descends it ordinarily). No
 * `builtin` (TypeScript has no builtin table, and Pass B writes no CALLS for it).
 * - `call_expression`: kind `call`; callee its `function` field, args its `arguments` field. A tagged
 *   template (`arguments` a `template_string`: tag`a${x}`) is a call, since it invokes the tag: args
 *   are the template node, then each of its `template_substitution`s' expression (its first named
 *   child that is not a `comment`), in order. An optional call (`a?.()`, `a.b?.()`) is read as the
 *   call without `?.`. `require(...)` is an ordinary call; a callee that is the `import` keyword
 *   (`import(...)`, never in a type position) is classified by `classifyDynamicImport`: a literal
 *   first argument gives a dynamic `ImportInfo` (walking any later arguments), an empty or U+0000
 *   literal gives `undefined` (the dynamic-import gap row), and anything else gives a dynamic
 *   `CallInfo` (`calleeName: 'import'`, `nameParts: []`, no `nameNode`, `dynamic: true`).
 * - `new_expression`: kind `new`; callee its `constructor` field, args its `arguments` field (`[]`
 *   when absent: `new Foo`); also when awaited (`await new P()`).
 * - `await_expression` whose operand (its first named child that is not a `comment`) is a
 *   `call_expression`: kind `await`, read as that call (callee and args), `walkInto` that call's own
 *   named children (so the awaited call is this one CALL, ranged over the whole await expression);
 *   for an `import(...)` operand, a literal or empty/U+0000 literal returns `undefined` (Pass B
 *   descends so a literal IMPORT ranges over the call only), while a non-literal one gives a dynamic
 *   `await` CALL over the await expression;
 *   undefined when that call gives none, and for any other operand (`await p`, `await new P()`, `await
 *   (f())`), which Pass B descends ordinarily. A `call_expression` operand whose `arguments` is a
 *   `template_string` is none too (decision 346b): tsc reads a tagged template, no CallExpression, so
 *   it is descended and read as a CALL of kind `call` over its own range.
 * - family 1 (D2, decision 346; classifyExpression reads it before this function, through views built
 *   by misboundView): a `call_expression` C with `type_arguments` that the grammar bound to a prefix
 *   or binary operator, `await f<T>(x)` (decision 345 (a)) being one case. Pass B reads C in tsc's
 *   tree, so `await f<T>(x)` is the `await` CALL over the await expression's range (callee A's
 *   operand, args C's); an await whose callee is no name (`await f()<T>(a)`) gives no element and
 *   its calls are read as themselves; a damaged operator gives none, and C is descended ordinarily.
 * - a postfix chain on such a C (decision 345 (b): a call's `function`, a member or subscript access's
 *   `object` or a `non_null_expression`'s expression, never through parentheses): its outermost node
 *   reads it as tsc does, through views: a call (not a tagged template) with a callee name under an
 *   await is the `await` CALL over its own range; otherwise each call in the chain is a CALL of kind
 *   `call` over the range tsc gives it.
 * - `decorator`: kind `decorator`, read from its expression (its first named child that is not a
 *   `comment`): a `call_expression` (`@Component({...})`) as that call (callee and args; Pass B then
 *   walks its args only); a name callee (`@Input`, `@dec.a`) with args `[]`; anything else
 *   (`@(a.b)`, `@a[0]`) none (the computed-callee gap row).
 * The callee (a `non_null_expression`, `f!`, is read as its expression, at any depth):
 * - an `identifier`, or `super` (`super(x)`): bare: calleeName and the one name part its text,
 *   nameNode the token, no receiver. An empty one (a MISSING token: `new ;`) gives no CALL.
 * - a `member_expression` whose `property` is a `property_identifier` or a
 *   `private_property_identifier` (`this.#m()`, its text with the `#`): calleeName the property's
 *   text, nameNode the property token, receiverText the `object` field's text as written (`a?.b` of
 *   `a?.b?.c()`, `a!` of `a!.b()`) with every U+0000 dropped (I19; decision 115's rule for display
 *   text: the grammar reads a U+0000 in a string or template as an ERROR, so it is never in a name;
 *   an empty property, a MISSING token, gives no CALL). When the object is a name chain: nameParts
 *   the chain's names then the property, receiverNode the chain's last token. Otherwise (`f().m()`,
 *   `a[0].m()`, `(a).m()`, `(a as T).m()`, `"".m()`): nameParts the property alone and no
 *   receiverNode (computedReceiver).
 * - anything else (`a[0]()`, `f()()`, `a['m']()`): no CALL (no callee name: the computed callee gap row,
 *   Python's rule). In a file `(a.b)()` is read as `a.b()` before this (typescript-views.ts, CALLEES).
 * A callee read beside syntax damage is the grammar's guess (as a damaged class header's bases are):
 * no CALL when a direct named child of the classified node (the call, the `new`, the `await`, the
 * `decorator`), of the call it reads, or of a `member_expression` or `non_null_expression` on the
 * callee's path (the callee, then each `object` while it is one of those two) is an `ERROR` or a
 * zero-width named node, an `arguments` node and a tagged template's `template_string` aside: `a.()`,
 * `a.b.()` and `a..b()` give none, `f(a b)` is f with two args, `f(a b).then()` is then on `f(a b)`.
 * A name chain is a non-empty `identifier` (its text); `this` or `super` as its first segment only
 * (the keyword's text); a `member_expression` whose `object` is a name chain and whose `property` is
 * a non-empty `property_identifier`; or a `non_null_expression` of a name chain (`a!.b`). `?.` is no
 * segment.
 * resolvesModule: for kinds `call` and `await`, `resolvedModule`'s answer (loop 13 decision 587).
 * args: each named child of the arguments node that is not a `comment` (an ERROR among them is one,
 * as Python's), in order. REAL (controller decision 224(c)): an arg whose node is an `identifier`
 * with text other than `''` carries that text as its `identifier` (REACHING_DEF's input; a tagged
 * template's substitution included, the template itself never); every other arg none.
 */
function classifyCall(node: SyntaxNode): ImportInfo | CallInfo | undefined {
  if (node.type === 'await_expression') {
    const call = firstExpression(node);
    if (call?.type !== 'call_expression') return undefined;
    const argsNode = call.childForFieldName('arguments');
    if (argsNode?.type === 'template_string') return undefined;
    if (hasDirectDamage(node, argsNode)) return undefined;
    const callee = call.childForFieldName('function');
    if (callee?.type === 'import') {
      const info = classifyDynamicImport(call, argsNode, 'await');
      return info?.emits === 'CALL' ? { ...info, walkInto: call.namedChildren } : undefined;
    }
    const info = readInvoked(call, callee, argsNode, 'await');
    return info === undefined ? undefined : { ...info, walkInto: call.namedChildren };
  }
  if (node.type === 'decorator') {
    const expr = firstExpression(node);
    if (expr === undefined || hasDirectDamage(node, null)) return undefined;
    if (expr.type === 'call_expression') {
      return readInvoked(
        expr,
        expr.childForFieldName('function'),
        expr.childForFieldName('arguments'),
        'decorator',
      );
    }
    if (calleeDamaged(expr, null)) return undefined;
    return readCallee(expr, 'decorator', []);
  }
  if (node.type === 'call_expression') {
    const callee = node.childForFieldName('function');
    const argsNode = node.childForFieldName('arguments');
    if (callee?.type === 'import') {
      return classifyDynamicImport(node, argsNode, 'call');
    }
    return readInvoked(node, callee, argsNode, 'call');
  }
  if (node.type === 'new_expression') {
    return readInvoked(
      node,
      node.childForFieldName('constructor'),
      node.childForFieldName('arguments'),
      'new',
    );
  }
  return undefined;
}

// ── Local bindings (U6b.2a part 2, sprint 88a2; controller decisions 224(c), 232, 234) ──

const DECLARATION_NAME_TYPES: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'enum_declaration',
  'function_expression',
  'generator_function',
  'class',
]);

const SCOPE_NODE_TYPES: ReadonlySet<string> = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'generator_function',
  'arrow_function',
  'method_definition',
  'statement_block',
  'for_statement',
  'for_in_statement',
  'catch_clause',
  'switch_body',
  'class_static_block',
]);

/** Every identifier-shaped word of `text` (`[\p{ID_Start}$_][\p{ID_Continue}$]*`). */
function identifierWords(text: string): string[] {
  return text.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu) ?? [];
}

/** The names a pattern binds: its own text, its words when damaged, else the names under it. */
function patternNames(node: SyntaxNode): string[] {
  if (node.type === 'identifier') return node.text === '' ? [] : [node.text];
  if (node.type === 'ERROR' || collectSyntaxErrors(node, undefined).length > 0) {
    return identifierWords(node.text);
  }
  const names: string[] = [];
  const walk = (current: SyntaxNode): void => {
    if (
      (current.type === 'identifier' || current.type === 'shorthand_property_identifier_pattern') &&
      current.text !== ''
    ) {
      names.push(current.text);
    }
    const field = PATTERN_BINDS.get(current.type);
    const bound = field === undefined ? null : current.childForFieldName(field);
    for (const child of bound === null ? current.namedChildren : [bound]) walk(child);
  };
  walk(node);
  return names;
}

/** What a part of a pattern binds: not its default value, nor its key. */
const PATTERN_BINDS: ReadonlyMap<string, string> = new Map([
  ['assignment_pattern', 'left'],
  ['object_assignment_pattern', 'left'],
  ['pair_pattern', 'value'],
]);

/** Every name `root` binds; a declaration's own name only when `root` is above it. */
function subtreeBindings(root: SyntaxNode): string[] {
  const names: string[] = [];
  const visit = (node: SyntaxNode, isRoot: boolean): void => {
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      if (name !== null) names.push(...patternNames(name));
    } else if (node.type === 'required_parameter' || node.type === 'optional_parameter') {
      const pattern = node.childForFieldName('pattern');
      if (pattern !== null && pattern.type !== 'this') names.push(...patternNames(pattern));
    } else if (node.type === 'formal_parameters') {
      // javascript grammar: formal_parameters holds the patterns directly.
      for (const child of node.namedChildren) {
        if (child.type === 'identifier') {
          if (child.text !== '') names.push(child.text);
        } else if (child.type === 'assignment_pattern') {
          const left = child.childForFieldName('left');
          if (left !== null) names.push(...patternNames(left));
        } else if (JS_PARAMETER_TYPES.has(child.type)) {
          names.push(...patternNames(child));
        }
      }
    } else if (node.type === 'arrow_function') {
      const parameter = node.childForFieldName('parameter');
      if (parameter !== null && parameter.text !== '') names.push(parameter.text);
    } else if (node.type === 'catch_clause') {
      const parameter = node.childForFieldName('parameter');
      if (parameter !== null) names.push(...patternNames(parameter));
    } else if (node.type === 'for_in_statement') {
      if (node.childForFieldName('kind') !== null) {
        const left = node.childForFieldName('left');
        if (left !== null) names.push(...patternNames(left));
      }
    } else if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left');
      if (
        left !== null &&
        /\busing\b/.test(node.text.slice(0, left.startIndex - node.startIndex))
      ) {
        names.push(...patternNames(left));
      }
    } else if (node.type === 'ERROR') {
      names.push(...identifierWords(node.text));
    }
    if (!isRoot && DECLARATION_NAME_TYPES.has(node.type)) {
      const name = node.childForFieldName('name');
      if (name !== null && name.text !== '') names.push(name.text);
    }
    for (const child of node.namedChildren) visit(child, false);
  };
  visit(root, true);
  return names;
}

/**
 * REAL (controller decisions 232, 234): the scope a node opens, for Pass B's
 * boundLocally (`LanguageAdapter.functionScope`; `imported` and `outside` always `[]`: a TypeScript
 * import binds only at module level, and no part of a scope here is evaluated outside it).
 * Conservative: a name a binding anywhere in the scope's subtree may bind counts for every site in
 * that scope, so a site may be marked that a precise rule would not (sprint 88b refuses it: an edge
 * lost, never a wrong one); when unsure, a name is bound.
 * - an `export_statement` is read as its `declaration` field, else as its anonymous default function
 *   (`defaultFunctionValue`), else undefined; a `lexical_declaration` or `variable_declaration`
 *   with exactly one `variable_declarator` whose
 *   `value` is an arrow_function, function_expression or generator_function, as that value (Pass B
 *   asks a METHOD's container child: `export const f = (ns) => ns.g()`);
 * - a function_declaration, generator_function_declaration, function_expression, generator_function,
 *   arrow_function or method_definition: `bound` is its own `name` when it is a function_expression
 *   or generator_function (a declaration's own name binds in the enclosing scope, so its recursive
 *   call is not marked), then the bindings of its subtree (its parameters and its body);
 * - a statement_block, for_statement, for_in_statement, catch_clause, switch_body or
 *   class_static_block: `bound` is the bindings of its subtree;
 * - a class expression with a name: `bound` is that name, which its computed member names see too;
 * - anything else: undefined (so a module-level statement's own declarations, which bind at module
 *   level, are never bound here).
 *
 * The bindings of a subtree (localBindings' too), any order, repeats allowed, every named descendant
 * searched, the root included, never a name that is `''`:
 * - a variable_declarator's `name` field: its pattern names (below);
 * - a required_parameter's or optional_parameter's `pattern` field: its pattern names (a `this`
 *   parameter binds none);
 * - a formal_parameters node's direct children, in the javascript grammar (an identifier, an
 *   assignment_pattern's `left`, a rest, object or array pattern): their pattern names;
 * - an arrow_function's `parameter` field (`x => ...`): its text;
 * - a catch_clause's `parameter` field: its pattern names;
 * - a for_in_statement with a `kind` field (`for (const x of xs)`, `let`, `var`): its `left` field's
 *   pattern names (with none, `for (x of xs)` writes an outer `x` and binds nothing);
 * - an assignment_expression whose source text before its `left` field holds the word `using` (the
 *   pinned grammar reads `using r = f()` and `await using r = f()` so): its `left`'s pattern names;
 * - the `name` field's text of a function_declaration, generator_function_declaration,
 *   class_declaration, abstract_class_declaration, enum_declaration, function_expression,
 *   generator_function or class below the root, never the root's own (a class's name is a
 *   type_identifier; an interface or type alias binds no value and is not one);
 * - an ERROR, and a pattern the rules above read that holds an ERROR or a zero-width named node at
 *   any depth: every identifier-shaped word of its source text (`[\p{ID_Start}$_][\p{ID_Continue}$]*`;
 *   the grammar may have swallowed a declaration, `(const ns = o)` reading `ns` as an ERROR, or kept
 *   a name only as a key, `const { ns: } = o` with a zero-width value).
 * The pattern names of a node: an identifier is its own text; any other node, every identifier and
 * shorthand_property_identifier_pattern under it at any depth, but not in a default value or a
 * computed key, which bind nothing (loop 13 decision 596).
 */
function functionScope(node: SyntaxNode): FunctionScope | undefined {
  const current = scopeNode(node);
  if (current === undefined) return undefined;
  if (current.type === 'class') {
    const name = current.childForFieldName('name')?.text ?? '';
    return name === '' ? undefined : { bound: [name], imported: [], outside: [] };
  }
  if (!SCOPE_NODE_TYPES.has(current.type)) return undefined;
  return { bound: [...ownName(current), ...subtreeBindings(current)], imported: [], outside: [] };
}

/** The node whose scope `node` opens: the function that a statement, a declaration or a `pair` holds, or itself. */
function scopeNode(node: SyntaxNode): SyntaxNode | undefined {
  let current = node;
  if (current.type === 'export_statement') {
    const declaration = current.childForFieldName('declaration') ?? defaultFunctionValue(current);
    if (declaration === null || declaration === undefined) return undefined;
    current = declaration;
  }
  if (current.type === 'lexical_declaration' || current.type === 'variable_declaration') {
    const declarators = current.namedChildren.filter(
      (child) => child.type === 'variable_declarator',
    );
    if (declarators.length !== 1) return undefined;
    const value = declarators[0]?.childForFieldName('value') ?? null;
    if (value === null || !FUNCTION_EXPRESSION_TYPES.has(value.type)) return undefined;
    current = value;
  }
  // A1 (decision 415): an inline member's scope is its function value's.
  return current.type === 'pair' ? inlineFunction(current) : current;
}

/** The name that a function expression binds in itself alone; a declaration's is bound around it. */
function ownName(fn: SyntaxNode): readonly string[] {
  const isExpression = fn.type === 'function_expression' || fn.type === 'generator_function';
  const name = isExpression ? (fn.childForFieldName('name')?.text ?? '') : '';
  return name === '' ? [] : [name];
}

/**
 * REAL (loop 13 decision 622): `LanguageAdapter.parametersOf`. In a damaged list any word
 * of it may be a parameter's name.
 */
export function parametersOf(node: SyntaxNode): ParameterList | undefined {
  const fn = scopeNode(node);
  const list = fn?.childForFieldName('parameters') ?? null;
  if (fn === undefined || list === null) return undefined;
  const params = list.namedChildren;
  const words = list.hasError === true ? identifierWords(list.text) : undefined;
  const names =
    words ?? params.flatMap((one) => patternNames(one.childForFieldName('pattern') ?? one));
  const scopeOf = (bound: readonly string[]): FunctionScope => ({
    bound: [...ownName(fn), ...bound],
    imported: [],
    outside: [],
  });
  return {
    list,
    decorators: params.flatMap((one) => one.namedChildren.filter((c) => c.type === 'decorator')),
    scope: scopeOf(names),
    nested: scopeOf(words ?? subtreeBindings(list)),
  };
}

/**
 * REAL (controller decision 224(c)): the shadow set REACHING_DEF reads for a
 * region (Pass B: a METHOD body, a `$root` statement or initializer). Conservative and region-wide:
 * the bindings of the region's subtree (functionScope's rule, root included: nested functions,
 * classes and blocks too), and every name it writes:
 * - an assignment_expression's `left` field when it is an identifier, object_pattern or
 *   array_pattern: its pattern names (`x = 1`, `[a, b] = c`, `({ d } = e)`; `a.b = 1` writes none);
 * - an augmented_assignment_expression's `left` field when it is an identifier (`x += 1`);
 * - an update_expression's `argument` field when it is an identifier (`x++`, `--x`);
 * - a for_in_statement's `left` field's pattern names, whatever its kind.
 * So a binding in an inner block, or a write anywhere in the region, shadows the name for every call
 * of the region: an edge may be dropped, never invented.
 */
export function localBindings(regionRoot: SyntaxNode): readonly string[] {
  const names = subtreeBindings(regionRoot);
  const visit = (node: SyntaxNode): void => {
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left');
      if (
        left !== null &&
        (left.type === 'identifier' ||
          left.type === 'object_pattern' ||
          left.type === 'array_pattern')
      ) {
        names.push(...patternNames(left));
      }
    } else if (node.type === 'augmented_assignment_expression') {
      const left = node.childForFieldName('left');
      if (left?.type === 'identifier' && left.text !== '') names.push(left.text);
    } else if (node.type === 'update_expression') {
      const argument = node.childForFieldName('argument');
      if (argument?.type === 'identifier' && argument.text !== '') names.push(argument.text);
    } else if (node.type === 'for_in_statement') {
      const left = node.childForFieldName('left');
      if (left !== null) names.push(...patternNames(left));
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(regionRoot);
  return names;
}

/** Wrappers that leave a pair's value the same function: parentheses, `as` and `satisfies`. */
const VALUE_WRAPPER_TYPES: ReadonlySet<string> = new Set([
  'parenthesized_expression',
  'as_expression',
  'satisfies_expression',
]);

/**
 * REAL (A1, controller decision 415): the static key token of a `pair` or object `method_definition`:
 * a property identifier, a number, or a string made of one fragment (no escape: its text is its
 * value). A computed key, a private name and an empty or escaped string are none.
 */
function inlineKeyNode(member: SyntaxNode): SyntaxNode | undefined {
  const key = member.childForFieldName(member.type === 'pair' ? 'key' : 'name');
  if (key === null || key.text === '') return undefined;
  if (key.type === 'property_identifier' || key.type === 'number') return key;
  if (key.type !== 'string' || key.namedChildren.length !== 1) return undefined;
  const [fragment] = key.namedChildren;
  return fragment?.type === 'string_fragment' ? fragment : undefined;
}

/**
 * REAL (A1, controller decision 415): the function an inline member defines: an object
 * `method_definition` itself, or a `pair`'s value once parentheses, `as` and `satisfies` are removed
 * when that is an arrow, a function expression or a generator. Undefined for anything else.
 */
function inlineFunction(member: SyntaxNode): SyntaxNode | undefined {
  if (member.type === 'method_definition') return member;
  if (member.type !== 'pair') return undefined;
  let value = member.childForFieldName('value');
  while (value !== null && VALUE_WRAPPER_TYPES.has(value.type)) {
    value = value.namedChildren.find((child) => child.type !== 'comment') ?? null;
  }
  return value !== null && FUNCTION_EXPRESSION_TYPES.has(value.type) ? value : undefined;
}

/**
 * REAL (A1, controller decision 415): true for an object-literal function member, `parent` being the
 * node holding it: a `pair` whose key is static (`inlineKeyNode`) and whose value is a function
 * (`inlineFunction`), or a `method_definition` whose parent is an `object` and whose name is static
 * (accessors included). A computed key, a shorthand property and a spread are none, and so is a class
 * method (its parent is a `class_body`).
 */
function isInlineMember(node: SyntaxNode, parent: SyntaxNode): boolean {
  if (node.type === 'method_definition' && parent.type !== 'object') return false;
  return inlineFunction(node) !== undefined && inlineKeyNode(node) !== undefined;
}

/**
 * REAL (A1, controller decision 415): the MethodInfo of an inline member (`isInlineMember`; the
 * caller has checked the parent), named by its key and read by `classifyFunctionLike` (signature,
 * PARAMs, body_hash), with `inline: true`. Kind `lambda_named` for a pair; `method`, `getter` or
 * `setter` for a method (a key named `constructor` is an ordinary `method` of the object). Undefined
 * for anything else. A member of a damaged statement is never found (`nestedDeclarations`).
 */
function classifyInlineMember(node: SyntaxNode): MethodInfo | undefined {
  const fn = inlineFunction(node);
  const keyNode = inlineKeyNode(node);
  if (fn === undefined || keyNode === undefined) return undefined;
  let kind: MethodInfo['kind'] = 'lambda_named';
  let isAsync: boolean;
  if (node.type === 'method_definition') {
    const prefix = unnamedPrefix(node, node.childForFieldName('name') ?? keyNode);
    kind = hasKeyword(prefix, 'get') ? 'getter' : hasKeyword(prefix, 'set') ? 'setter' : 'method';
    isAsync = hasKeyword(prefix, 'async');
  } else {
    isAsync = isAsyncFunctionExpression(fn);
  }
  const info = classifyFunctionLike(fn, keyNode, kind, false, isAsync);
  return info === undefined ? undefined : { ...info, inline: true };
}

/**
 * REAL (A1, controller decision 415): what the anchor search has seen on the way down from the
 * nested walk's root to a node, reset at every function boundary (an inline member's own body is
 * walked from a fresh state): the nearest variable declarator's name, the callee of the nearest call
 * or `new` whose argument list holds it (its last segment, as `name()`; A2a, decision 416: a call
 * met through its callee, `p.then(cb).catch(cb)`'s `catch`, holds none of `then`'s arguments),
 * whether an `export default` holds it, and for each of the three the static keys of the objects
 * entered below it.
 */
interface AnchorState {
  readonly declarator?: { readonly name: string | undefined; readonly keys: readonly string[] };
  readonly call?: { readonly name: string; readonly keys: readonly string[] };
  readonly keys: readonly string[];
  readonly exportDefault?: true;
}

const NO_ANCHOR: AnchorState = { keys: [] };

/** The last segment of a call's or `new`'s callee written `name()`, when it is a plain name. */
function calleeAnchor(call: SyntaxNode): string | undefined {
  const callee = call.childForFieldName(
    call.type === 'call_expression' ? 'function' : 'constructor',
  );
  const last = callee?.type === 'member_expression' ? callee.childForFieldName('property') : callee;
  return last !== null && last !== undefined && /^[\p{ID_Continue}$]+$/u.test(last.text)
    ? `${last.text}()`
    : undefined;
}

/**
 * A class field's name node: TypeScript's public_field_definition names it by the field `name`,
 * JavaScript's field_definition by `property` (decision 444).
 */
function fieldNameNode(node: SyntaxNode): SyntaxNode | null {
  return node.childForFieldName(node.type === 'field_definition' ? 'property' : 'name');
}

/** True for `export default <expression>`. */
function isExportDefault(node: SyntaxNode): boolean {
  return node.type === 'export_statement' && /^export\s+default\b/.test(node.text);
}

/** True for a call's or `new`'s argument list, `parent` being the node holding `node`. */
function isArgumentList(node: SyntaxNode, parent: SyntaxNode): boolean {
  return (
    node.type === 'arguments' &&
    (parent.type === 'call_expression' || parent.type === 'new_expression')
  );
}

/** The anchor state below `node`, entered from `state` (see AnchorState); `parent` holds `node`. */
function enterAnchor(state: AnchorState, node: SyntaxNode, parent?: SyntaxNode): AnchorState {
  if (INLINE_FUNCTION_TYPES.has(node.type)) return NO_ANCHOR;
  if (node.type === 'variable_declarator') {
    const name = node.childForFieldName('name');
    return {
      declarator: { name: name?.type === 'identifier' ? writtenText(name) : undefined, keys: [] },
      keys: [],
    };
  }
  // A2b (decision 417): a class field's name anchors the inline functions
  // in its value as a declarator's does (`C.all.db`, `C.memo.useMemo()`).
  // (A JavaScript field_definition too, decision 444.)
  if (node.type === 'public_field_definition' || node.type === 'field_definition') {
    const name = fieldNameNode(node);
    const plain =
      name?.type === 'property_identifier' || name?.type === 'private_property_identifier';
    return { declarator: { name: plain ? name.text : undefined, keys: [] }, keys: [] };
  }
  if (parent !== undefined && isArgumentList(node, parent)) {
    const name = calleeAnchor(parent);
    return name === undefined ? state : { ...state, call: { name, keys: [] } };
  }
  if (node.type === 'pair') {
    const key = inlineKeyNode(node)?.text;
    if (key === undefined) return state;
    return {
      ...state,
      ...(state.declarator !== undefined
        ? { declarator: { ...state.declarator, keys: [...state.declarator.keys, key] } }
        : {}),
      ...(state.call !== undefined
        ? { call: { ...state.call, keys: [...state.call.keys, key] } }
        : {}),
      keys: [...state.keys, key],
    };
  }
  if (isExportDefault(node)) return { ...state, exportDefault: true };
  return state;
}

/**
 * The id scope segments between the container's scope and an inline member's key: the anchor (the
 * nearest variable declarator's name; failing that the nearest enclosing call's callee as `name()`;
 * failing that `default` under `export default`; else none), then the keys of the objects that
 * enclose the member below it, outermost first.
 */
function inlineAnchor(state: AnchorState): readonly string[] {
  if (state.declarator !== undefined) {
    const { name, keys } = state.declarator;
    return name === undefined ? keys : [name, ...keys];
  }
  if (state.call !== undefined) return [state.call.name, ...state.call.keys];
  return state.exportDefault === true ? ['default', ...state.keys] : state.keys;
}

/**
 * REAL (A2a, controller decision 416): the slot a node fills that makes a function there an inline
 * callback: the argument list of a call or `new` whose callee has a plain last segment (`args`, with
 * that callee and the anchor state at the call), one argument of it (`arg`), or an IIFE's callee
 * (`iife`). Parentheses keep the slot they sit in.
 */
type CallbackSlot =
  | { readonly kind: 'args' | 'arg'; readonly callee: string; readonly before: AnchorState }
  | { readonly kind: 'iife' }
  | undefined;

/** The CallbackSlot of `child`, a named child of `parent` (whose own slot is `slot`; `anchor` its state). */
function callbackSlot(
  child: SyntaxNode,
  parent: SyntaxNode,
  slot: CallbackSlot,
  anchor: AnchorState,
): CallbackSlot {
  if (parent.type === 'call_expression') {
    const callee = parent.childForFieldName('function');
    if (
      callee !== null &&
      callee.type === child.type &&
      callee.startIndex === child.startIndex &&
      callee.endIndex === child.endIndex
    ) {
      return { kind: 'iife' };
    }
  }
  if (isArgumentList(child, parent)) {
    const callee = calleeAnchor(parent);
    return callee === undefined ? undefined : { kind: 'args', callee, before: anchor };
  }
  if (slot?.kind === 'args') return { ...slot, kind: 'arg' };
  return parent.type === 'parenthesized_expression' ? slot : undefined;
}

/**
 * REAL (A2a, controller decision 416): the METHOD of an inline callback `fn` in `slot`, and the id
 * segments before its name. A named function expression keeps its own name (with its name range),
 * anchored where it stands (`walk.map().visit`); an IIFE's is `$iife`, anchored where it stands
 * (`x.$iife`); an anonymous argument is named by its call's callee (`get()`), anchored where that
 * call stands (`v.useMemo()`, `f().g()`). Kind `lambda`, `inline: true`, never exported.
 */
function classifyInlineCallback(
  fn: SyntaxNode,
  slot: NonNullable<CallbackSlot>,
  anchor: AnchorState,
): { readonly method: MethodInfo; readonly anchor: readonly string[] } | undefined {
  const own = fn.childForFieldName('name');
  const name = own !== null && own.text !== '' ? own : slot.kind === 'iife' ? '$iife' : slot.callee;
  const info = classifyFunctionLike(fn, name, 'lambda', false, isAsyncFunctionExpression(fn));
  if (info === undefined) return undefined;
  const before = typeof name !== 'string' || slot.kind === 'iife' ? anchor : slot.before;
  return { method: { ...info, inline: true }, anchor: inlineAnchor(before) };
}

/**
 * REAL (A2b, controller decision 417): the slot a node fills that makes a function there an A2b
 * inline function: a returned value (`return`: a `return`'s value or an arrow's expression body, met
 * outside any inline function the walk entered), a class field's value (`field`, with the field's
 * name token), a TSX attribute's `{...}` (`jsx`, with the attribute's name token), or the right side
 * of `path = ...` (`assign`, with the path's last token and its other segments). Parentheses keep the
 * slot they sit in; `as` and `satisfies` keep a field's or an assignment's, a `?:` arm a return's.
 */
type ValueSlot =
  | { readonly kind: 'return' }
  | { readonly kind: 'field' | 'jsx'; readonly name: SyntaxNode }
  | { readonly kind: 'assign'; readonly name: SyntaxNode; readonly path: readonly string[] }
  | undefined;

/** True when `child` is `parent`'s `field` (by type and span). */
function isField(parent: SyntaxNode, field: string, child: SyntaxNode): boolean {
  const node = parent.childForFieldName(field);
  return node !== null && sameSpan(node, child);
}

/**
 * The tokens of an assignment target that is a name or a chain of property names on a name or `this`
 * (`w.onload`, `this.cb`, `this.#p`, `el.on.click`), each object through its parentheses, casts and `!`, a
 * property named by a string that spells a name too (`w['onload']`, BMO-263); undefined for anything
 * else (`el[k]`, `w['a b']`).
 */
function assignedPath(raw: SyntaxNode): readonly SyntaxNode[] | undefined {
  const left = unwrap(raw);
  if (left.type === 'identifier' || left.type === 'this')
    return left.text === '' ? undefined : [left];
  const object = left.childForFieldName('object');
  const index = left.type === 'subscript_expression' ? left.childForFieldName('index') : null;
  const property = index === null ? left.childForFieldName('property') : index.namedChildren[0];
  const isNamed =
    index === null
      ? left.type === 'member_expression' &&
        /^(?:private_)?property_identifier$/.test(property?.type ?? '')
      : index.type === 'string' &&
        /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(property?.text ?? '');
  if (object === null || !property || !isNamed || property.text === '') return undefined;
  const head = assignedPath(object);
  return head === undefined ? undefined : [...head, property];
}

/** The ValueSlot of `child`, a named child of `parent` (whose own slot is `slot`). */
function valueSlot(child: SyntaxNode, parent: SyntaxNode, slot: ValueSlot): ValueSlot {
  switch (parent.type) {
    case 'return_statement':
      return { kind: 'return' };
    case 'public_field_definition':
    case 'field_definition': {
      const name = fieldNameNode(parent);
      return isField(parent, 'value', child) &&
        (name?.type === 'property_identifier' || name?.type === 'private_property_identifier')
        ? { kind: 'field', name }
        : undefined;
    }
    case 'jsx_attribute': {
      const [name] = parent.namedChildren;
      return child.type === 'jsx_expression' && name?.type === 'property_identifier'
        ? { kind: 'jsx', name }
        : undefined;
    }
    case 'jsx_expression':
      return slot?.kind === 'jsx' ? slot : undefined;
    case 'assignment_expression': {
      const left = parent.childForFieldName('left');
      const path = left === null ? undefined : assignedPath(left);
      const name = path?.at(-1);
      if (!isField(parent, 'right', child) || path === undefined || name === undefined) {
        return undefined;
      }
      // Of `A/o`, a namespace's own name (opened-scopes.ts), the frame it stands in has the A.
      const before = path.slice(0, -1).map(({ text }) => text.split('/').at(-1) ?? text);
      return { kind: 'assign', name, path: before };
    }
    case 'parenthesized_expression':
      return slot;
    case 'as_expression':
    case 'satisfies_expression':
      return slot?.kind === 'field' || slot?.kind === 'assign' ? slot : undefined;
    case 'ternary_expression':
      return slot?.kind === 'return' && !isField(parent, 'condition', child) ? slot : undefined;
    default:
      return undefined;
  }
}

/**
 * REAL (A2b, controller decision 417): the METHOD of an inline function `fn` (an arrow, function
 * expression or generator) in `slot`, and the id segments before its name:
 * - a returned function is `$return`, kind `lambda`, with `returned` set: Pass A anchors it at its
 *   returner's own id path (a curried arrow nests, `add.$return.$return`; the arms of one `?:` take
 *   ordinals as repeats);
 * - a class field's function is named by the field (with its name token), kind `lambda_named`,
 *   beside the field's unchanged MEMBER (`C.handler`; amends decision 133's "detached to `$root`");
 * - a TSX attribute's function is named by the attribute (`onClick`), kind `lambda_named`, anchored
 *   where it stands;
 * - an assigned function is named by the path's last segment, kind `lambda_named`, its other
 *   segments after the anchor where it stands (`w.onload`, `setup.el.on.click`, `init().w.cb`).
 */
function inlineValueFunction(
  fn: SyntaxNode,
  slot: NonNullable<ValueSlot>,
  anchor: AnchorState,
):
  | { readonly method: MethodInfo; readonly anchor: readonly string[]; readonly returned?: true }
  | undefined {
  const isAsync = isAsyncFunctionExpression(fn);
  if (slot.kind === 'return') {
    const info = classifyFunctionLike(fn, '$return', 'lambda', false, isAsync);
    return info === undefined
      ? undefined
      : { method: { ...info, inline: true }, anchor: [], returned: true };
  }
  const info = classifyFunctionLike(fn, slot.name, 'lambda_named', false, isAsync);
  if (info === undefined) return undefined;
  if (slot.kind === 'field') return { method: { ...info, inline: true }, anchor: [] };
  const before =
    slot.kind === 'assign' ? [...inlineAnchor(anchor), ...slot.path] : inlineAnchor(anchor);
  return { method: { ...info, inline: true }, anchor: before };
}

/** True when `node` holds a syntax error `classify` would report (an ERROR or a MISSING node). */
function hasSyntaxErrors(node: SyntaxNode): boolean {
  return node.hasError === false ? false : collectSyntaxErrors(node, undefined).length > 0;
}

/**
 * The name that `parent` gives a class expression it holds as its value (ECMA-262 8.4, NamedEvaluation; an
 * assigned property's too), or `''`.
 */
function givenName(parent: SyntaxNode): string {
  let name: SyntaxNode | null | undefined;
  if (parent.type === 'variable_declarator') name = parent.childForFieldName('name');
  else if (parent.type === 'pair') name = inlineKeyNode(parent);
  else if (/^(?:public_)?field_definition$/.test(parent.type)) name = fieldNameNode(parent);
  else if (/^(?:augmented_)?assignment_expression$/.test(parent.type)) {
    const left = parent.childForFieldName('left');
    name = left === null ? undefined : assignedPath(left)?.at(-1);
  }
  return /(?:identifier|^number|^string_fragment)$/.test(name?.type ?? '')
    ? (name?.text ?? '')
    : '';
}

/** What the walk of `nestedDeclarations` holds at a node, the same for each of its named children. */
interface NestedWalk {
  readonly rebound: boolean;
  readonly anchor: AnchorState;
  readonly statement: SyntaxNode;
  readonly slot: CallbackSlot;
  /**
   * A2b (decision 417): an inline function the walk entered lies between, so a `return` there is its
   * own, not the returner's.
   */
  readonly inFunction: boolean;
  /** What the node's value is called (`givenName`), through parentheses, `as` and `satisfies`; or `''`. */
  readonly given: string;
}

/**
 * REAL (controller decision 399, BMO-181): the nested declarations below `node` that Pass B's region
 * walk stops at, in source order. When `node` itself is an ERROR or in `STOP_NODE_TYPES`, the answer
 * is `[]`. Otherwise walks `node`'s named children. An ERROR or a `STOP_NODE_TYPES` child is skipped.
 * A `NESTED_DECLARATION_TYPES` node, or a `lexical_declaration` or `variable_declaration` that
 * `classifyVariableStatement(child, false)` declares as a METHOD, is found and not entered. Any other
 * child is entered. `thisRebound` is true below an `INLINE_FUNCTION_TYPES` node that `rebindsThis`
 * (a function expression, a generator function expression or an object-literal method; an arrow does
 * not). An object-literal function member (`isInlineMember`; A1, decision 415) is found with its
 * `inline.anchor` (`inlineAnchor` of the state `enterAnchor` keeps on the way down) and not entered,
 * unless the statement holding it (a child of a `statement_block`, else the walk's root) has syntax
 * errors (decisions 95, 215): then it is skipped, and nothing in it is declared. A2a (decision 416)
 * finds a call or `new` argument function and an IIFE's the same way; A2b (decision 417) a function
 * in a `ValueSlot` (`inlineValueFunction`): a returned one (a root that is an arrow's expression body
 * is returned), a class field's (a root that is a class field is read for its value only), a TSX
 * attribute's and an assigned one. A class expression (a root that is an arrow's expression body too) is found
 * with its `type`, named by itself, by what it is the value of or `$class`, by the same rule for damage (loop 13
 * decision 591). JavaScript's adapter uses this function too (decision 444).
 */
export function nestedDeclarations(node: SyntaxNode): readonly NestedDeclaration[] {
  if (node.type === 'ERROR' || STOP_NODE_TYPES.has(node.type)) return [];
  const found: NestedDeclaration[] = [];
  // A1 (decision 415): the statement each node sits in, whose damage (decisions 95, 215) keeps its
  // inline members unscanned; the walk's root is one, or part of one already found intact.
  const damaged = new Map<SyntaxNode, boolean>();
  const isDamaged = (statement: SyntaxNode): boolean => {
    let answer = damaged.get(statement);
    if (answer === undefined) {
      answer = hasSyntaxErrors(statement);
      damaged.set(statement, answer);
    }
    return answer;
  };
  /** One named child `raw` of `current`, whose own ValueSlot is `value`. */
  const step = (
    raw: SyntaxNode,
    current: SyntaxNode,
    value: ValueSlot,
    { rebound, anchor, statement, slot, inFunction, given }: NestedWalk,
  ): void => {
    // A2a (decision 416): a generic call the grammar bound to an operator is read as tsc reads it
    // (D2's view, as Pass B walks it), so `await f<T>(cb)` holds `cb` as `f`'s argument.
    const bound = misboundBelow(raw) ?? misbound(raw);
    const child = bound !== undefined && !bound.damaged ? misboundView(raw, bound) : raw;
    if (child.type === 'ERROR' || STOP_NODE_TYPES.has(child.type)) return;
    // Of the walks' roots only a parameter list holds one: it runs outside the function (loop 13 decision 622).
    if (child.type === 'decorator') return;
    // A2b (decision 417): a class field (a walk's root) is read for its value only.
    // (A JavaScript field_definition too, decision 444.)
    if (
      (current.type === 'public_field_definition' || current.type === 'field_definition') &&
      !isField(current, 'value', child)
    ) {
      return;
    }
    const childStatement = current.type === 'statement_block' ? child : statement;
    const childSlot = callbackSlot(child, current, slot, anchor);
    if (isInlineMember(child, current)) {
      if (isDamaged(childStatement)) return;
      const inline = { anchor: inlineAnchor(anchor) };
      found.push(rebound ? { node: child, thisRebound: true, inline } : { node: child, inline });
      return;
    }
    // A2a (decision 416): a call or `new` argument function or an IIFE's function.
    if (
      FUNCTION_EXPRESSION_TYPES.has(child.type) &&
      (childSlot?.kind === 'arg' || childSlot?.kind === 'iife')
    ) {
      if (isDamaged(childStatement)) return;
      const inline = classifyInlineCallback(child, childSlot, anchor);
      if (inline !== undefined) {
        found.push(rebound ? { node: child, thisRebound: true, inline } : { node: child, inline });
        return;
      }
    }
    // A2b (decision 417): a returned function, a class field's, a TSX attribute's or an assigned one.
    if (
      FUNCTION_EXPRESSION_TYPES.has(child.type) &&
      value !== undefined &&
      (value.kind !== 'return' || !inFunction)
    ) {
      if (isDamaged(childStatement)) return;
      const inline = inlineValueFunction(child, value, anchor);
      if (inline !== undefined) {
        found.push(rebound ? { node: child, thisRebound: true, inline } : { node: child, inline });
        return;
      }
    }
    if (child.type === 'class') {
      const type = isDamaged(childStatement)
        ? undefined
        : classifyTypeDeclaration(child, 'class', false, given || '$class');
      const assigned = value?.kind === 'assign' ? { assigned: value } : {};
      if (type !== undefined)
        found.push({ node: child, ...(rebound ? { thisRebound: true } : {}), type, ...assigned });
      return;
    }
    const parts = declarationsWithFunction(child);
    if (parts !== undefined) {
      const around = { rebound, anchor, statement: childStatement, slot, inFunction, given };
      for (const part of parts) step(part, current, value, around);
      return;
    }
    if (NESTED_DECLARATION_TYPES.has(child.type) || declaresFunction(child)) {
      found.push(rebound ? { node: child, thisRebound: true } : { node: child });
      return;
    }
    const entersFunction = INLINE_FUNCTION_TYPES.has(child.type);
    const below: NestedWalk = {
      rebound: rebound || (entersFunction && rebindsThis(child)),
      anchor: enterAnchor(anchor, child, current),
      statement: childStatement,
      slot: childSlot,
      inFunction: inFunction || entersFunction,
      given: VALUE_WRAPPER_TYPES.has(child.type) ? given : givenName(child),
    };
    for (const grandchild of child.namedChildren) {
      step(grandchild, child, valueSlot(grandchild, child, value), below);
    }
  };
  // A2b (decision 417): a root that is an arrow's expression body (`MethodInfo.expressionBody`) is
  // returned; it is a function itself (a curried arrow) or a `?:` or parentheses around one. A root
  // that is a statement or a class field is none of these, and is entered.
  const top = {
    rebound: false,
    statement: node,
    slot: undefined,
    inFunction: false,
    given: givenName(node),
  };
  if (FUNCTION_EXPRESSION_TYPES.has(node.type) || node.type === 'class') {
    step(node, node, { kind: 'return' }, { ...top, anchor: NO_ANCHOR });
    return found;
  }
  const rootValue: ValueSlot =
    node.type === 'ternary_expression' || node.type === 'parenthesized_expression'
      ? { kind: 'return' }
      : undefined;
  const below: NestedWalk = { ...top, anchor: enterAnchor(NO_ANCHOR, node) };
  for (const child of node.namedChildren) {
    step(child, node, valueSlot(child, node, rootValue), below);
  }
  return found;
}

/** REAL: `LanguageAdapter.rebindsThis` (controller decision 334). */
export function rebindsThis(node: SyntaxNode): boolean {
  // A1 (decision 415): a pair rebinds as its function value does (an arrow does not).
  if (node.type === 'pair') {
    const value = inlineFunction(node);
    return value !== undefined && rebindsThis(value);
  }
  if (node.type === 'lexical_declaration') {
    const value = node.namedChildren
      .find((child) => child.type === 'variable_declarator')
      ?.childForFieldName('value');
    return value !== null && value !== undefined && rebindsThis(value);
  }
  return (
    node.type === 'function_expression' ||
    node.type === 'generator_function' ||
    node.type === 'function_declaration' ||
    node.type === 'generator_function_declaration' ||
    node.type === 'method_definition'
  );
}

const TYPESCRIPT_CLASSES: ClassReader = {
  classify,
  nestedDeclarations,
  nameType: 'type_identifier',
};

/**
 * The adapter for the `typescript` or the `tsx` grammar: one table, two grammar ids, one SYMBOL
 * language (`typescript`). C-PARSE I5 routes `.tsx` to `tsx` and `.ts`, `.mts`, `.cts` to
 * `typescript`; `.js`, `.jsx`, `.mjs`, `.cjs` go to the javascript grammar, read by javascript.ts's
 * adapter (which reuses these readers). `nestedDeclarations` (controller decision 399, BMO-181) is
 * set here and, since decision 444 (BMO-248 part 2), in javascript.ts's adapter too.
 */
export function makeTypeScriptAdapter(grammarId: 'typescript' | 'tsx'): LanguageAdapter {
  const manifest = buildCoverage(grammarId);
  return Object.freeze({
    grammarId,
    language: 'typescript',
    moduleRootType: 'program',
    moduleName,
    classify,
    classifyExpression: classifyTypeScriptExpression,
    localBindings,
    functionScope,
    exportedNames,
    moduleExports,
    writesCallEdges: false,
    walksNestedBodies: true,
    tiersNestedBodies: true,
    nestedDeclarations,
    compoundChildren: declarationsWithFunction,
    treeFor: (root: SyntaxNode, path: WorkspacePath) =>
      liftClasses(
        splitStatements(openScopes(unwrapCallees(root), () => exportedNames(root))),
        path,
        TYPESCRIPT_CLASSES,
      ),
    nameFrame: (node: SyntaxNode, container: ContainerKind) =>
      container === 'MODULE' ? frameOf(node) : undefined,
    boundLocallyByFirstPart: true,
    rebindsThis,
    declaresThisParam,
    thisPartsOf,
    readValue,
    unreadNames: unreadNamesOf,
    parametersOf,
    misreadAt: firstMisread,
    coverage: (): CoverageManifest => manifest,
  });
}

export const typeScriptAdapter: LanguageAdapter = makeTypeScriptAdapter('typescript');
export const tsxAdapter: LanguageAdapter = makeTypeScriptAdapter('tsx');
