// Loop 13, sprint 13V (loop 13 decision 601), TypeScript, TSX and JavaScript: two forms that the language reads as
// a plainer one, read as that one by every step of an extract. Both adapters' `treeFor` asks for both.
//
// CALLEES. `(f)(x)`, `new (f)(x)` and `` (f)`x` `` call what `f(x)`, `new f(x)` and `` f`x` `` call, with the same
// `this` (ECMA-262 13.2.9.2: parentheses give the reference itself, so `(o.m)()` is a method call on o). `!`,
// `satisfies T`, `as T`, `<T>f` and `f<T>` leave nothing at run time, and `(0, f)(x)`, which compiled code writes,
// calls the last of its values. So the callee of such a call reads as the name or the member access in the
// parentheses; the call keeps its range and its text, and the other values of a comma stay its children. Read as
// written: a callee that is anything else (a function, `a || b`, `c ? f : g`), damaged code, and `(0, eval)(x)`,
// which is no direct eval (19.2.1.1).
// A callee under a type other than `any` answers what that type says, not what f declares: such a call has a field
// `cast`, and a step that reads the type of what a call gives asks `isCast` first.
//
// DECLARATORS. `const a = 1, b = 2;` is `const a = 1; const b = 2;` (14.3.1.2, 14.3.2.1). At the top level each
// declarator is a statement of its own (`splitStatements`), exported when the statement is; its range is the
// declarator's. In a function Pass A asks for the same of a `const` that declares a function (`declarationsOf`).
// `var f;` beside a `function f` of the same script does nothing to f (14.3.2.1, 16.1.7): it is left out.

import { copy, isSame, made } from './javascript-await';
import type { SyntaxNode } from './contract';

/** The spaces and comments between two tokens. A comment matches in one way alone, or a row of them would never end. */
const GAP = String.raw`(?:\s|/\*[^*]*\*+(?:[^/*][^*]*\*+)*/|//.*(?!.))*`;
/** `(f)(`, `` (f)` ``, `(f)<`, `(f)!(` and `(f)?.(`. */
const CLOSED = new RegExp(String.raw`\)(?=${GAP}(?:!${GAP})*(?:\?\.${GAP})?[(\x60<])`, 'g');
/** `new (`. */
const NEWED = new RegExp(String.raw`\bnew${GAP}\(`, 'g');

const CALLEE_FIELD: ReadonlyMap<string, string> = new Map([
  ['call_expression', 'function'],
  ['new_expression', 'constructor'],
]);

const DECLARATION = /^(?:lexical|variable)_declaration$/;
const FUNCTION = /^(?:generator_)?function_declaration$/;

interface Callee {
  readonly node: SyntaxNode;
  /** What a comma in the parentheses runs before it. */
  readonly before: readonly SyntaxNode[];
  /** The type it is called under, when that is another than its own. */
  readonly cast?: SyntaxNode;
}

const codeOf = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter(({ type }) => type !== 'comment');

const isDamage = ({ type, startIndex, endIndex }: SyntaxNode): boolean =>
  type === 'ERROR' || startIndex === endIndex;

/** The value that a wrapper of each kind holds, among its parts. */
const VALUE_AT: ReadonlyMap<string, number> = new Map([
  ['parenthesized_expression', 0],
  ['non_null_expression', 0],
  ['satisfies_expression', 0],
  ['as_expression', 0],
  ['instantiation_expression', 0],
  // `<T>f`
  ['type_assertion', 1],
  ['sequence_expression', -1],
]);
/** The wrappers that give their value another type. */
const RETYPES = /^(?:as_expression|instantiation_expression|type_assertion)$/;
const ANY = /^<?\s*any\s*>?$/;

/** The name or member access that a call of `raw` calls, when `raw` holds it in parentheses. */
function calleeIn(raw: SyntaxNode): Callee | undefined {
  let node = raw;
  let cast: SyntaxNode | undefined;
  const before: SyntaxNode[] = [];
  const kinds = new Set<string>();
  while (node.type !== 'identifier' && node.type !== 'member_expression') {
    const at = VALUE_AT.get(node.type);
    const parts = codeOf(node);
    const value = at === undefined ? undefined : parts.at(at);
    if (value === undefined || node.namedChildren.some(isDamage)) return undefined;
    kinds.add(node.type);
    const others = parts.filter((part) => part !== value);
    if (node.type === 'sequence_expression') before.push(...others);
    else if (RETYPES.test(node.type)) cast ??= others.find(({ text }) => !ANY.test(text));
    node = value;
  }
  const isIndirect = kinds.has('sequence_expression') && node.text === 'eval';
  if (!kinds.has('parenthesized_expression') || isDamage(node) || isIndirect) return undefined;
  return { node, before, ...(cast === undefined ? {} : { cast }) };
}

/** The class a value is, through parentheses and `satisfies`. */
export function classIn(value: SyntaxNode | null): SyntaxNode | undefined {
  let node = value ?? undefined;
  while (node?.type === 'parenthesized_expression' || node?.type === 'satisfies_expression') {
    [node] = codeOf(node);
  }
  return node?.type === 'class' ? node : undefined;
}

/** The file's text with each character where the nodes say it is: a tree's `root` starts at its first token. */
export const textOfFile = (root: SyntaxNode): string => ' '.repeat(root.startIndex) + root.text;

/** Whether one of the sorted `places` is in the code from `from` to `to`. */
export function isAnyIn(places: readonly number[], from: number, to: number): boolean {
  let [low, high] = [0, places.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((places[middle] ?? 0) < from) low = middle + 1;
    else high = middle;
  }
  return (places[low] ?? Infinity) < to;
}

const calleeOf = (node: SyntaxNode): SyntaxNode | null =>
  node.childForFieldName(CALLEE_FIELD.get(node.type) ?? '');

/** The call or `new` `node` with its callee out of its parentheses, each part as `view` gives it; undefined for none. */
function outOfParentheses(
  node: SyntaxNode,
  view: (part: SyntaxNode) => SyntaxNode,
): SyntaxNode | undefined {
  const callee = calleeOf(node);
  const found = callee === null ? undefined : calleeIn(callee);
  if (callee === null || found === undefined) return undefined;
  const name = view(found.node);
  return made(
    node.type,
    node,
    [node.startIndex, node.endIndex],
    () =>
      node.namedChildren.flatMap((child) =>
        isSame(child, callee) ? [...found.before.map(view), name] : [view(child)],
      ),
    (field) => {
      if (field === CALLEE_FIELD.get(node.type)) return name;
      if (field === 'cast') return found.cast ?? null;
      const child = node.childForFieldName(field);
      return child === null ? null : view(child);
    },
  );
}

/** REAL: `node` with its callee out of its parentheses: a call that is in no tree (`await (f)<T>(x)`, as tsc reads it). */
export const unwrapCallee = (node: SyntaxNode): SyntaxNode =>
  outOfParentheses(node, (part) => part) ?? node;

/** REAL: whether the callee of the call or `new` `node` is under a type that says what it answers. */
export const isCast = (node: SyntaxNode): boolean => node.childForFieldName('cast') !== null;

/** REAL: the tree under `root` with each callee out of its parentheses (CALLEES, above); `root` itself when none is in any. */
export function unwrapCallees(root: SyntaxNode): SyntaxNode {
  const { text, startIndex: base } = root;
  // Where each match has its parenthesis.
  const candidates = [
    ...Array.from(text.matchAll(CLOSED), ({ index }) => base + index),
    ...Array.from(text.matchAll(NEWED), ({ index, 0: found }) => base + index + found.length - 1),
  ].toSorted((a, b) => a - b);
  if (candidates.length === 0) return root;

  const places: number[] = [];
  const find = (node: SyntaxNode): void => {
    if (!isAnyIn(candidates, node.startIndex, node.endIndex)) return;
    const callee = calleeOf(node);
    if (callee !== null && calleeIn(callee) !== undefined) places.push(callee.startIndex);
    for (const child of node.namedChildren) find(child);
  };
  find(root);
  if (places.length === 0) return root;
  places.sort((a, b) => a - b);

  const view = (node: SyntaxNode): SyntaxNode =>
    isAnyIn(places, node.startIndex, node.endIndex)
      ? (outOfParentheses(node, view) ?? copy(node, node.startIndex, view))
      : node;
  return view(root);
}

/** REAL: the declarators of the declaration `node`, each as a declaration of its own; `[node]` for one, or for damage between them. */
export function declarationsOf(node: SyntaxNode): readonly SyntaxNode[] {
  if (!DECLARATION.test(node.type)) return [node];
  const parts = codeOf(node);
  if (parts.length < 2 || parts.some(({ type }) => type !== 'variable_declarator')) return [node];
  return parts.map((part) =>
    made(
      node.type,
      part,
      [part.startIndex, part.endIndex],
      () => [part],
      (field) => node.childForFieldName(field),
    ),
  );
}

/** `statement`, or a statement for each of its declarators, exported as it is. */
function statementsOf(statement: SyntaxNode): readonly SyntaxNode[] {
  const parts = declarationsOf(statement.childForFieldName('declaration') ?? statement);
  if (parts.length === 1) return [statement];
  if (statement.type !== 'export_statement') return parts;
  return parts.map((part) =>
    made(
      statement.type,
      part,
      [part.startIndex, part.endIndex],
      () => [part],
      (field) => (field === 'declaration' ? part : null),
    ),
  );
}

const nameOf = (node: SyntaxNode): string | undefined => node.childForFieldName('name')?.text;

/** Whether `statement` is `var f;` alone, with no type either, and f is one of `functions`. */
function isIdle(statement: SyntaxNode, functions: ReadonlySet<string | undefined>): boolean {
  if (statement.type !== 'variable_declaration') return false;
  const [only, ...others] = codeOf(statement);
  if (only === undefined || others.length > 0) return false;
  const isBare = ['value', 'type'].every((field) => only.childForFieldName(field) === null);
  return isBare && functions.has(nameOf(only));
}

/** REAL: the tree under `root` with each declarator of its own statements a statement (DECLARATORS, above). */
export function splitStatements(root: SyntaxNode): SyntaxNode {
  const before = root.namedChildren;
  const functions = new Set(before.filter(({ type }) => FUNCTION.test(type)).map(nameOf));
  const statements = before.flatMap(statementsOf).filter((each) => !isIdle(each, functions));
  return statements.length === before.length && statements.every((each, k) => each === before[k])
    ? root
    : made(root.type, root, [root.startIndex, root.endIndex], () => statements);
}
