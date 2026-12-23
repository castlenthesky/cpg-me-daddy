// METHOD.body_hash (BMO-226 U-a, sprint 9D1; controller decisions 373 and 398,
// reports/9D1-checkpoint.md section 2, amendment A5): normalised body fingerprint for bodied,
// non-empty METHODs. Only `node:crypto` may be imported from Node builtins here.

import { createHash } from 'node:crypto';
import type { ParamInfo, SyntaxNode } from './contract';

/** `ts` for TypeScript, TSX and JavaScript (one family); `python` for Python; `csharp` for C#. */
export type BodyFamily = 'ts' | 'python' | 'csharp';

export interface BodyHashInput {
  readonly family: BodyFamily;
  /** MethodInfo.async. */
  readonly async: boolean;
  /** TS/JS: `declaresGenerator(fnNode)`. Python: always false (its `yield` is in the body). */
  readonly generator: boolean;
  /**
   * MethodInfo.params: each one's `name` is renamed to `["$param", ordinal]` in reference
   * positions.
   */
  readonly params: readonly ParamInfo[];
  /**
   * TS/JS: the function node's `body` field (a statement_block, or an arrow's expression).
   * Python: the block. C#: the block, the `arrow_expression_clause`, or a lambda's expression.
   */
  readonly body: SyntaxNode;
  /** C# only: whether `=> e` stands for `{ return e; }` (the default), not `{ e; }` (15.6.11). */
  readonly givesValue?: boolean;
  /**
   * Python only: CPython's docstring test (python.ts isDocstring) for the first statement's one
   * expression.
   */
  readonly isDocstring?: (expression: SyntaxNode) => boolean;
}

/** One JSON value in the hashed tree. A renamed parameter is `["$param", ordinal]`. */
type Serial = string | number | Serial[];

interface SerCtx {
  readonly family: BodyFamily;
  readonly rename: ReadonlyMap<string, number>;
  readonly drop?: SyntaxNode;
  /** The body's text, read once: every node below is sliced from it (`base` is its startIndex). */
  readonly source: string;
  readonly base: number;
}

/** Identifier characters that keep a single space between them. `$` is not ID_Continue. */
const WORD = /[\p{ID_Continue}$]/u;

const TS_COMMENT = new Set(['comment', 'html_comment']);
const TS_COMPOSITE = new Set([
  'statement_block',
  'formal_parameters',
  'arguments',
  'array',
  'object',
  'empty_statement',
  'return_statement',
  'break_statement',
  'continue_statement',
  'debugger_statement',
  'class_body',
  'object_pattern',
  'array_pattern',
]);
const JSX_ELEMENT = new Set([
  'jsx_opening_element',
  'jsx_closing_element',
  'jsx_self_closing_element',
]);
const PY_COMPOSITE = new Set([
  'parameters',
  'lambda_parameters',
  'argument_list',
  'list',
  'dictionary',
  'tuple',
  'set',
  'pass_statement',
  'return_statement',
  'break_statement',
  'continue_statement',
  'raise_statement',
]);
const CS_COMPOSITE = new Set([
  'accessor_list',
  'anonymous_object_creation_expression',
  'argument',
  'argument_list',
  'array_rank_specifier',
  'arrow_expression_clause',
  'block',
  'bracketed_argument_list',
  'break_statement',
  'collection_expression',
  'continue_statement',
  'goto_statement',
  'initializer_expression',
  'parameter_list',
  'property_pattern_clause',
  'return_statement',
  'switch_body',
  'throw_statement',
  'yield_statement',
]);
/** The directives that say something to a tool and nothing of what runs; an `#if` does. */
const CS_REMARK = new Set([
  'preproc_endregion',
  'preproc_line',
  'preproc_nullable',
  'preproc_pragma',
  'preproc_region',
]);
/** The fields of a C# node whose identifiers name a member, a type or a label, never a parameter's value. */
const CS_NAME_FIELDS = ['name', 'type', 'returns', 'label', 'alias', 'qualifier'];
/** C# nodes whose own identifiers are names, but for one after a `=` (`new { F = n }`). */
const CS_NAMING = new Set([
  'anonymous_object_creation_expression',
  'constant_pattern',
  'generic_name',
  'goto_statement',
  'labeled_statement',
  'subpattern',
  'type_argument_list',
  'type_parameter_constraints_clause',
  'with_initializer',
]);
/** Gaps inside these nodes are literal source, not whitespace-normalised. */
const PY_GAP_VERBATIM = new Set(['string_content', 'format_specifier', 'interpolation']);
/** Subtrees whose identifiers are never parameter references. */
const PY_KEEP_SUBTREE = new Set([
  'import_statement',
  'import_from_statement',
  'future_import_statement',
  'dotted_name',
  'keyword_pattern',
]);

function wordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD.test(ch);
}

/** TS deletes `;`, then one space between identifier characters, else nothing, then trim. */
function normGap(text: string, family: BodyFamily): string {
  const stripped = family === 'ts' ? text.replaceAll(';', '') : text;
  return stripped
    .replace(/\s+/g, (ws: string, at: number, all: string) =>
      at > 0 && wordChar(all[at - 1]) && wordChar(all[at + ws.length]) ? ' ' : '',
    )
    .trim();
}

/**
 * Source between two absolute offsets of a node's `text` read once (`base` its startIndex), as a JS
 * string. `startIndex` is a UTF-16 code-unit offset (a string index), never a UTF-8 byte offset.
 */
function gapText(text: string, base: number, from: number, to: number): string {
  return text.slice(from - base, to - base);
}

/** Native nodes are fresh objects on every read, so identity is span plus type. */
function sameNode(a: SyntaxNode | null, b: SyntaxNode | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.type === b.type
  );
}

function isComment(node: SyntaxNode, family: BodyFamily): boolean {
  if (family === 'ts') return TS_COMMENT.has(node.type);
  return node.type === 'comment' || CS_REMARK.has(node.type);
}

const COMPOSITE = { ts: TS_COMPOSITE, python: PY_COMPOSITE, csharp: CS_COMPOSITE } as const;

const isComposite = (type: string, family: BodyFamily): boolean => COMPOSITE[family].has(type);

/** Whether `child` of `node`, after the text `gap`, is a C# name or type and no value. */
function isCsName(node: SyntaxNode, child: SyntaxNode, gap: string): boolean {
  if (CS_NAME_FIELDS.some((field) => sameNode(node.childForFieldName(field), child))) return true;
  if (child.type === 'identifier' && CS_NAMING.has(node.type)) return !gap.trimEnd().endsWith('=');
  // `nameof(a)` is the text `a`.
  if (node.type === 'invocation_expression' && child.type === 'argument_list') {
    return node.childForFieldName('function')?.text === 'nameof';
  }
  return (
    /^(?:as|is)_expression$/.test(node.type) && sameNode(node.childForFieldName('right'), child)
  );
}

/**
 * Whether `child` of `node` belongs to a C# object initializer (12.8.17.3), given that `node` does or not:
 * `a` in `new O { a = 1, B = { a = 2 } }` is a member of O, in `new int[] { a = 1 }` a variable.
 */
function setsMembers(node: SyntaxNode, child: SyntaxNode, sets: boolean): boolean {
  if (child.type === 'initializer_expression') {
    return sets || node.type.endsWith('object_creation_expression');
  }
  return sets && node.type === 'initializer_expression' && child.type === 'assignment_expression';
}

/** The child whose own text is not a parameter reference, or null when this node has none. */
function heldName(node: SyntaxNode, family: BodyFamily): SyntaxNode | null {
  if (family === 'ts' && JSX_ELEMENT.has(node.type)) return node.childForFieldName('name');
  if (family === 'python' && node.type === 'attribute') return node.childForFieldName('attribute');
  if (family === 'python' && node.type === 'keyword_argument') {
    return node.childForFieldName('name');
  }
  return null;
}

function keepsSubtree(node: SyntaxNode, family: BodyFamily, keep: boolean): boolean {
  // `new T[n]`: the size in a C# array type is a value.
  if (node.type === 'array_rank_specifier') return false;
  return (
    keep ||
    (family === 'ts' && node.type === 'jsx_namespace_name') ||
    (family === 'python' && PY_KEEP_SUBTREE.has(node.type))
  );
}

/** A self-documenting interpolation (`f"{a=}"`) prints its own source: a `=` in its own gaps. */
function interpolationPrintsItself(node: SyntaxNode, ctx: SerCtx): boolean {
  let raw = '';
  let at = node.startIndex;
  for (const child of node.namedChildren) {
    raw += gapText(ctx.source, ctx.base, at, child.startIndex);
    at = child.endIndex;
  }
  raw += gapText(ctx.source, ctx.base, at, node.endIndex);
  return raw.includes('=');
}

function treeOf(node: SyntaxNode, ctx: SerCtx, keep: boolean, sets = false): Serial[] {
  const { family } = ctx;
  const text = (): string => gapText(ctx.source, ctx.base, node.startIndex, node.endIndex);
  if (node.type === 'identifier' && !keep) {
    // C#'s `@event` is the name `event` (6.4.3); no other language has such an identifier.
    const ordinal = ctx.rename.get(text().replace(/^@/, ''));
    if (ordinal !== undefined) return ['$param', ordinal];
  }

  const children = node.namedChildren;
  if (children.length === 0) {
    return [node.type, isComposite(node.type, family) ? normGap(text(), family) : text()];
  }
  if (
    family === 'python' &&
    node.type === 'interpolation' &&
    interpolationPrintsItself(node, ctx)
  ) {
    return [node.type, text()];
  }

  const held =
    sets && node.type === 'assignment_expression'
      ? node.childForFieldName('left')
      : heldName(node, family);
  const subtreeKeep = keepsSubtree(node, family, keep);
  const verbatim = family === 'python' && PY_GAP_VERBATIM.has(node.type);
  const items: Serial[] = [node.type];
  let gap = '';
  let at = node.startIndex;
  const flush = (): void => {
    const normalised = verbatim ? gap : normGap(gap, family);
    if (normalised !== '') items.push(normalised);
    gap = '';
  };
  for (const child of children) {
    const before = gapText(ctx.source, ctx.base, at, child.startIndex);
    gap += before;
    at = child.endIndex;
    if (isComment(child, family) || (ctx.drop !== undefined && sameNode(child, ctx.drop))) {
      // The grammar leaves the `#` of `#endregion` and `#nullable` outside their nodes.
      if (family === 'csharp') gap = gap.replace(/#\s*$/, '');
      continue;
    }
    flush();
    const named = family === 'csharp' && isCsName(node, child, before);
    const isHeld = sameNode(held, child) && (!sets || child.type === 'identifier');
    items.push(
      treeOf(
        child,
        ctx,
        subtreeKeep || named || isHeld,
        family === 'csharp' && setsMembers(node, child, sets),
      ),
    );
  }
  gap += gapText(ctx.source, ctx.base, at, node.endIndex);
  flush();
  return items;
}

/**
 * The body's first statement when it is a docstring: an expression statement whose one expression
 * `isDocstring` accepts (comments aside), CPython's rule.
 */
function docstringStatement(
  body: SyntaxNode,
  isDocstring: (expression: SyntaxNode) => boolean,
): SyntaxNode | undefined {
  const first = body.namedChildren.find((child) => child.type !== 'comment');
  if (first === undefined || first.type !== 'expression_statement') return undefined;
  const named = first.namedChildren.filter((child) => child.type !== 'comment');
  const only = named.length === 1 ? named[0] : undefined;
  if (only === undefined || !isDocstring(only)) return undefined;
  return first;
}

function isStubStatement(node: SyntaxNode): boolean {
  if (node.type === 'pass_statement') return true;
  const only = node.namedChildren.length === 1 ? node.namedChildren[0] : undefined;
  return node.type === 'expression_statement' && only?.type === 'ellipsis';
}

function tsTree(body: SyntaxNode, ctx: SerCtx): Serial | undefined {
  if (body.type !== 'statement_block') {
    return ['statement_block', '{', ['return_statement', 'return', treeOf(body, ctx, false)], '}'];
  }
  const statements = body.namedChildren.filter(
    (child) => !isComment(child, 'ts') && child.type !== 'empty_statement',
  );
  if (statements.length === 0) return undefined;
  return treeOf(body, ctx, false);
}

const isDirective = (node: SyntaxNode): boolean => node.type.startsWith('preproc_');

const RETURN_THIS: Serial = ['return_statement', 'return this;'];

function csTree(body: SyntaxNode, ctx: SerCtx, givesValue: boolean): Serial | undefined {
  if (body.type === 'block') {
    return body.namedChildren.every(
      (child) => isComment(child, 'csharp') || child.type === 'empty_statement',
    )
      ? undefined
      : treeOf(body, ctx, false);
  }
  const parts = (body.type === 'arrow_expression_clause' ? body.namedChildren : [body]).filter(
    (child) => !isComment(child, 'csharp'),
  );
  const asStatement = (given: SyntaxNode): Serial => {
    if (given.type === 'this') return RETURN_THIS;
    const value = treeOf(given, ctx, false);
    // `=> throw e` gives no value either: it is `{ throw e; }` (12.16).
    if (given.type === 'throw_expression') return ['throw_statement', ...value.slice(1), ';'];
    return givesValue
      ? ['return_statement', 'return', value, ';']
      : ['expression_statement', value, ';'];
  };
  const inside = parts.map((part) =>
    isDirective(part) ? treeOf(part, ctx, false) : asStatement(part),
  );
  // `this` is no named node: `=> this` holds none, as `return this;` does.
  if (parts.every(isDirective)) inside.push(RETURN_THIS);
  return ['block', '{', ...inside, '}'];
}

function pyTree(
  body: SyntaxNode,
  ctx: SerCtx,
  isDocstring: ((expression: SyntaxNode) => boolean) | undefined,
): Serial | undefined {
  const drop = isDocstring === undefined ? undefined : docstringStatement(body, isDocstring);
  const withDrop: SerCtx = drop === undefined ? ctx : { ...ctx, drop };
  const meaningful = body.namedChildren.filter(
    (child) => child.type !== 'comment' && !sameNode(child, drop ?? null),
  );
  if (meaningful.every((statement) => isStubStatement(statement))) return undefined;
  return treeOf(body, withDrop, false);
}

/**
 * REAL (BMO-226 U-a): normalised body fingerprint for a METHOD, or `undefined` when empty/stub.
 *
 * Output: lowercase hex sha256 (`node:crypto`) of the UTF-8 string
 * `JSON.stringify([family, async, generator, params.length, tree])`.
 * The method's name, kind, decorators, export status, parameter types, parameter defaults, and
 * return type are NOT in the hash (so defaults `f(a = 1)` and `f(a = 2)` share a hash when their
 * bodies match; 9D2 groups by `(name, body_hash)`).
 *
 * No-hash cases (returns `undefined`):
 * - Callers omit `body_hash` when a METHOD has no body (9C's bodiless signatures, any `body` absent).
 * - TS/JS: a `statement_block` body whose named children, `comment` nodes aside, are none or only
 *   `empty_statement` (`{}`, `{ ; }`). An arrow expression body is never empty.
 * - Python: a `block` body that holds nothing after skipping `comment` nodes and its leading
 *   docstring statement (`isDocstring` on the first statement's sole expression, CPython's rule)
 *   except `pass_statement` and `...` (`ellipsis`) statements.
 * - C#: a `block` body whose named children, comments and `CS_REMARK` directives aside, are none or
 *   only `empty_statement`.
 * - Damaged bodies ARE hashed (decision 398 Q3): an `ERROR` or `MISSING` node inside a non-empty
 *   body is serialised like any other node.
 *
 * Tree serialisation `tree(node)`:
 * - TS/JS arrow expression body (when `body.type !== 'statement_block'`): serialised as
 *   `["statement_block","{",["return_statement","return",tree(body)],"}"]` so `() => E` matches
 *   `function f() { return E; }`.
 * - C# `=> E`, a lambda's too (loop 13 decision 636): serialised as the block it stands for (ECMA-334
 *   15.6.11): `["block","{",["return_statement","return",tree(E),";"],"}"]`; with `givesValue` false,
 *   `["expression_statement",tree(E),";"]` for the statement; and for `=> throw e`, which gives nothing
 *   either way, the `throw_statement`. An `#if` in `=> ..` stands before the statement, as in a block; of
 *   its branches the grammar reads the first (C-EXTRACT: FILE.syntax_error says so).
 * - Otherwise `tree(node) = [node.type, ...items]`. `items` are the node's named children
 *   (serialised recursively) and the gap texts between them, in source order, with empty gaps left
 *   out. A `comment` child is skipped and the raw gaps on either side of it are joined before
 *   normalisation. In a Python body `block`, the leading docstring statement is skipped like a
 *   comment.
 * - A leaf node (no named children) is `[node.type, node.text]` verbatim, EXCEPT:
 *   - An `identifier` in a parameter reference position (below) is `["$param", ordinal]`.
 *   - A "composite" type (made only of anonymous tokens) has its text normalised like a gap:
 *     - TS/JS: `statement_block`, `formal_parameters`, `arguments`, `array`, `object`,
 *       `empty_statement`, `return_statement`, `break_statement`, `continue_statement`,
 *       `debugger_statement`, `class_body`, `object_pattern`, `array_pattern`.
 *     - Python: `parameters`, `lambda_parameters`, `argument_list`, `list`, `dictionary`, `tuple`,
 *       `set`, `pass_statement`, `return_statement`, `break_statement`, `continue_statement`,
 *       `raise_statement`.
 *     - C#: the types of `CS_COMPOSITE`.
 * - Python verbatim regions (amendment A5):
 *   - An `interpolation` whose own gap text holds `=` (self-documenting `f"{a=}"`) is serialised as
 *     `[node.type, node.text]` verbatim, with nothing inside it renamed.
 *   - `string_content`, `format_specifier`, and `interpolation` gaps are kept verbatim (not gap-
 *     normalised; omitted only when empty).
 *
 * Gap normalisation:
 * - TS/JS only: delete every `;`.
 * - Every family: replace each whitespace run with one space `' '` when both of its neighbours
 *   are identifier characters (`[\p{ID_Continue}$]`), else with `''`; then trim.
 * - Examples: `" => "` -> `"=>"`, `"return "` -> `"return"`, `", "` -> `","`,
 *   `"async function* "` -> `"async function*"`, `"not  in"` -> `"not in"`.
 *
 * Parameter renaming (reference positions, amendment A5):
 * - Each entry of `params` maps `param.name` to `["$param", param.ordinal]`.
 * - TS/JS: rename an `identifier` whose text is a param name, EXCEPT a bare JSX element `name`
 *   (`jsx_opening_element`, `jsx_closing_element`, `jsx_self_closing_element`) and anything inside
 *   `jsx_namespace_name`. `property_identifier`, `shorthand_property_identifier`,
 *   `shorthand_property_identifier_pattern`, and `type_identifier` are other node types and are
 *   never renamed.
 * - Python: rename an `identifier` whose text is a param name, EXCEPT an `attribute` node's
 *   `attribute` field, a `keyword_argument`'s `name` field, anything inside `import_statement`,
 *   `import_from_statement`, `future_import_statement`, `dotted_name`, or `keyword_pattern`, and
 *   anything inside a self-documenting `interpolation` (`f"{a=}"`).
 * - C#: rename an `identifier` whose text, less a leading `@`, is a param name, EXCEPT one that names a
 *   member, a type, a label or an argument (`isCsName`, `setsMembers`).
 *
 * Worked pinned inputs (sha256 of JSON.stringify):
 * - `function f() { return 1; }` and `const f = () => 1;`:
 *   `["ts",false,false,0,["statement_block","{",["return_statement","return",["number","1"]],"}"]]`
 * - `async function* h(a, b) {\n  // c\n  yield a+b;\n}`:
 *   `["ts",true,true,2,["statement_block","{",["expression_statement",`
 *   `["yield_expression","yield",["binary_expression",["$param",0],"+",["$param",1]]]],"}"]]`
 * - `def f():\n    return 1`:
 *   `["python",false,false,0,["block",["return_statement","return",["integer","1"]]]]`
 */
export function bodyHash(input: BodyHashInput): string | undefined {
  const rename = new Map<string, number>();
  // A later parameter with the same name wins.
  for (const param of input.params) rename.set(param.name, param.ordinal);
  const ctx: SerCtx = {
    family: input.family,
    rename,
    source: input.body.text,
    base: input.body.startIndex,
  };
  const { family, body } = input;
  const tree =
    family === 'ts'
      ? tsTree(body, ctx)
      : family === 'csharp'
        ? csTree(body, ctx, input.givesValue !== false)
        : pyTree(body, ctx, input.isDocstring);
  if (tree === undefined) return undefined;
  const payload = [input.family, input.async, input.generator, input.params.length, tree];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * REAL: true when `*` appears in the function node's own text (gaps between its named children)
 * before its `parameters` child.
 */
export function declaresGenerator(fnNode: SyntaxNode): boolean {
  const parameters =
    fnNode.childForFieldName('parameters') ?? fnNode.childForFieldName('parameter');
  const text = fnNode.text;
  let at = fnNode.startIndex;
  let gaps = '';
  for (const child of fnNode.namedChildren) {
    gaps += gapText(text, fnNode.startIndex, at, child.startIndex);
    if (parameters !== null && sameNode(child, parameters)) break;
    at = child.endIndex;
  }
  return gaps.includes('*');
}
