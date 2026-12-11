// METHOD.body_hash (BMO-226 U-a, sprint 9D1; controller decisions 373 and 398,
// reports/9D1-checkpoint.md section 2, amendment A5): normalised body fingerprint for bodied,
// non-empty METHODs. Only `node:crypto` may be imported from Node builtins here.

import { createHash } from 'node:crypto';
import type { ParamInfo, SyntaxNode } from './contract';

/** `ts` for TypeScript, TSX and JavaScript (one family); `python` for Python. */
export type BodyFamily = 'ts' | 'python';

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
   * Python: the block.
   */
  readonly body: SyntaxNode;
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
  return family === 'ts' ? TS_COMMENT.has(node.type) : node.type === 'comment';
}

function isComposite(type: string, family: BodyFamily): boolean {
  return (family === 'ts' ? TS_COMPOSITE : PY_COMPOSITE).has(type);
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

function treeOf(node: SyntaxNode, ctx: SerCtx, keep: boolean): Serial {
  const { family } = ctx;
  const text = (): string => gapText(ctx.source, ctx.base, node.startIndex, node.endIndex);
  if (node.type === 'identifier' && !keep) {
    const ordinal = ctx.rename.get(text());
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

  const held = heldName(node, family);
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
    gap += gapText(ctx.source, ctx.base, at, child.startIndex);
    at = child.endIndex;
    if (isComment(child, family) || (ctx.drop !== undefined && sameNode(child, ctx.drop))) continue;
    flush();
    items.push(treeOf(child, ctx, subtreeKeep || sameNode(held, child)));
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
 * - Damaged bodies ARE hashed (decision 398 Q3): an `ERROR` or `MISSING` node inside a non-empty
 *   body is serialised like any other node.
 *
 * Tree serialisation `tree(node)`:
 * - TS/JS arrow expression body (when `body.type !== 'statement_block'`): serialised as
 *   `["statement_block","{",["return_statement","return",tree(body)],"}"]` so `() => E` matches
 *   `function f() { return E; }`.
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
 * - Python verbatim regions (amendment A5):
 *   - An `interpolation` whose own gap text holds `=` (self-documenting `f"{a=}"`) is serialised as
 *     `[node.type, node.text]` verbatim, with nothing inside it renamed.
 *   - `string_content`, `format_specifier`, and `interpolation` gaps are kept verbatim (not gap-
 *     normalised; omitted only when empty).
 *
 * Gap normalisation:
 * - TS/JS only: delete every `;`.
 * - Both families: replace each whitespace run with one space `' '` when both of its neighbours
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
  const tree =
    input.family === 'ts' ? tsTree(input.body, ctx) : pyTree(input.body, ctx, input.isDocstring);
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
