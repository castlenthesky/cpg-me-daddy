// METHOD.body_hash (BMO-226 U-a, sprint 9D1; controller decisions 373 and 398,
// reports/9D1-checkpoint.md section 2, amendment A5): normalised body fingerprint for bodied,
// non-empty METHODs. Only `node:crypto` may be imported from Node builtins here.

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

/**
 * SEAT (BMO-226 U-a): normalised body fingerprint for a METHOD, or `undefined` when empty/stub.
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
export function bodyHash(_input: BodyHashInput): string | undefined {
  throw new Error('SEAT: bodyHash (BMO-226 U-a, sprint 9D1)');
}

/**
 * SEAT: true when `*` appears in the function node's own text (gaps between its named children)
 * before its `parameters` child.
 */
export function declaresGenerator(_fnNode: SyntaxNode): boolean {
  throw new Error('SEAT: declaresGenerator (BMO-226 U-a, sprint 9D1)');
}
