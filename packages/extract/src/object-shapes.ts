// REAL (BMO-272, controller decision 528): what the properties of an object literal hold, and the
// functions that copy one object's properties onto another, read from the syntax tree alone. Used by
// assigned-functions.ts, which knows the objects and the names.

import { isFunctionValue, propertyOf, unnamedPrefix, unwrap } from './class-this';
import type { SyntaxNode, TypeMember } from './contract';

/** TypeMember's reading of a value that is no function of the file. */
export type Told = Pick<TypeMember, 'type' | 'path' | 'named' | 'open'>;
/** What expressions may hold, by their span; none for one the file does not tell. */
export type HeldAt = ReadonlyMap<string, readonly Told[]>;

/** The OBJECTS of a file (assigned-functions.ts), for javascript-receivers.ts. */
export interface FileObjects {
  /** The SYMBOL of the object each literal that makes a variable is, by the literal's start. */
  readonly objectAt: ReadonlyMap<number, string>;
  /** The SYMBOL of the object each literal in a property of another is, by the literal's start. */
  readonly nestedAt: ReadonlyMap<number, string>;
  /** Calls, by the start of their name, that may run what an untold source gave a name written later. */
  readonly early: ReadonlySet<string>;
  /** The property values that pass alone can read. */
  readonly wanted: readonly SyntaxNode[];
  /** The owner of what a class with no SYMBOL but a base writes on its `this`, by the class's start. */
  readonly unnamed: ReadonlyMap<number, string>;
  /** The function or the name each value written on a property is, by its start. */
  readonly storedAt: ReadonlyMap<number, Partial<TypeMember>>;
  /** The SYMBOL of the object each expression is whose writes that pass lists, by its start. */
  readonly placed: ReadonlyMap<number, string>;
  /** The SYMBOL of each function declared with a name, by the start of the name (`row:column`). */
  readonly named: ReadonlyMap<string, string>;
  /** A call other than `Object.assign` may copy an object of the file, or of another, onto one. */
  readonly isMixed: boolean;
  /** The names an import binds. */
  readonly imports: ReadonlyMap<string, string>;
  /** The SYMBOL that the words name. */
  readonly spell: (words: Spelled) => string;
  /** The SYMBOL of the function `fn`, one named by the words when it has none yet. */
  readonly symbolOf: (fn: SyntaxNode, words: Spelled) => string | undefined;
}

/** How the code spells an object: the words, under a SYMBOL or that of the function around `near`. */
export interface Spelled {
  readonly path: readonly string[];
  readonly under?: string;
  readonly near?: SyntaxNode;
}

const named = (node: SyntaxNode | null): readonly SyntaxNode[] =>
  node?.namedChildren.filter((child) => child.type !== 'comment') ?? [];

/**
 * The object literal `declarator` makes its variable: its value through parentheses, `satisfies T`, `as
 * const`, the last value of a chain, `Object.freeze(..)`, `Object.seal(..)` and the first argument of
 * `Object.assign(..)`. None under an annotation or another `as T`: T then says what the object has.
 */
export const literalOf = (declarator: SyntaxNode): SyntaxNode | undefined =>
  makingOf(declarator)?.[0];

/** That literal, then what each `Object.assign` around it copies onto it, in order. */
export function makingOf(declarator: SyntaxNode): readonly SyntaxNode[] | undefined {
  if (declarator.childForFieldName('type') !== null) return undefined;
  let node = declarator.childForFieldName('value') ?? undefined;
  let copied: readonly SyntaxNode[] = [];
  while (node !== undefined && node.type !== 'object') {
    const isCall = /^Object\.(?:assign|freeze|seal)$/.test(
      node.type === 'call_expression' ? (node.childForFieldName('function')?.text ?? '') : '',
    );
    if (isCall) {
      const [first, ...rest] = named(node.childForFieldName('arguments'));
      copied = [...rest.map(unwrap), ...copied];
      node = first;
    } else if (node.type === 'assignment_expression')
      node = node.childForFieldName('right') ?? undefined;
    else if (/^(?:parenthesized|satisfies)_expression$/.test(node.type)) node = named(node)[0];
    else if (node.type === 'as_expression' && named(node).length === 1) node = named(node)[0];
    else return undefined;
  }
  return node && [node, ...copied];
}

/** `a[k] = b[k]`, for the loop variable `key`. */
function copiesKey(node: SyntaxNode | undefined, key: string, to: string, from: string): boolean {
  if (node?.type !== 'assignment_expression') return false;
  return [
    ['left', to],
    ['right', from],
  ].every(([field = '', object]) => {
    const side = node.childForFieldName(field);
    return (
      side?.type === 'subscript_expression' &&
      side.childForFieldName('object')?.text === object &&
      side.childForFieldName('index')?.text === key
    );
  });
}

/**
 * Whether the function `fn` is a COPY HELPER: all its body does is copy every property of its second
 * parameter onto its first (`for (k in b) a[k] = b[k]`, or `Object.assign(a, b)`), and it may return the first.
 * With no `await` in it, an `async` one has copied by the time its call returns (ECMA-262 27.7.5.1).
 */
export function isCopyHelper(fn: SyntaxNode): boolean {
  // A default is for a missing argument, and a parameter after the second copies nothing.
  const [to, from] = named(fn.childForFieldName('parameters')).map(
    (param) => param.childForFieldName('pattern') ?? param.childForFieldName('left') ?? param,
  );
  const body = fn.childForFieldName('body');
  if (body === null || to === undefined || from === undefined) return false;
  if (to.type !== 'identifier' || from.type !== 'identifier' || to.text === from.text) return false;
  if (fn.type.startsWith('generator') || unnamedPrefix(fn, body).includes('*')) return false;
  const isAssign = (node: SyntaxNode | undefined): boolean =>
    node?.type === 'call_expression' &&
    node.childForFieldName('function')?.text === 'Object.assign' &&
    named(node.childForFieldName('arguments'))
      .map((arg) => arg.text)
      .join() === `${to.text},${from.text}`;
  if (body.type !== 'statement_block') return isAssign(unwrap(body));
  const [first, last, extra] = named(body);
  if (first === undefined || extra !== undefined) return false;
  const returned = last === undefined ? undefined : named(last)[0];
  if (last !== undefined && (last.type !== 'return_statement' || returned?.text !== to.text))
    return false;
  if (first.type !== 'for_in_statement') {
    const isLast = first.type === 'return_statement' && last === undefined;
    return (isLast || first.type === 'expression_statement') && isAssign(named(first)[0]);
  }
  const key = first.childForFieldName('left');
  const step = first.childForFieldName('body');
  const inner = step?.type === 'statement_block' ? named(step) : [step ?? first];
  return (
    key?.type === 'identifier' &&
    first.childForFieldName('operator')?.text === 'in' &&
    first.childForFieldName('right')?.text === from.text &&
    inner.length === 1 &&
    copiesKey(named(inner[0] ?? null)[0], key.text, to.text, from.text)
  );
}

/** One entry of an object literal: a property, or (`name` absent) a spread or a computed key. */
export interface Entry {
  readonly name?: string;
  /** The property's value, or what is spread; absent for an accessor and a computed key. */
  readonly value?: SyntaxNode;
  /** The function the entry holds: where its METHOD starts, and the function. */
  readonly fn?: { readonly at: SyntaxNode; readonly node: SyntaxNode };
}

/** The entries of an object literal; any other expression is one spread. */
export function entriesOf(literal: SyntaxNode): readonly Entry[] {
  if (literal.type !== 'object') return [{ value: literal }];
  return named(literal).map((entry): Entry => {
    if (entry.type === 'spread_element') return { value: unwrap(named(entry)[0] ?? entry) };
    const key = entry.childForFieldName('key') ?? entry.childForFieldName('name') ?? entry;
    const inner = key.type === 'computed_property_name' ? named(key)[0] : key;
    const text = inner?.text ?? '';
    const name = inner?.type === 'string' ? text.slice(1, -1) : inner === key ? text : undefined;
    if (name === undefined) return {};
    if (entry.type === 'method_definition') {
      const isAccessor = /\b(?:get|set)\b/.test(unnamedPrefix(entry, key));
      return isAccessor ? { name } : { name, fn: { at: entry, node: entry } };
    }
    const raw = entry.childForFieldName('value') ?? entry;
    const value = unwrap(raw);
    return isFunctionValue(value)
      ? { name, value, fn: { at: entry, node: value } }
      : { name, value };
  });
}

/** `head.a.b` as its first node and the names after it; none when a step is computed. */
export function chainOf(
  raw: SyntaxNode,
): { readonly head: SyntaxNode; readonly path: readonly string[] } | undefined {
  const path: string[] = [];
  let head = unwrap(raw);
  for (let step = propertyOf(head); step !== undefined; step = propertyOf(head)) {
    if (step.name === undefined) return undefined;
    path.unshift(step.name);
    head = step.object;
  }
  return { head, path };
}

/** E of `E.bind(..)`, whose call runs what a call of E runs (ECMA-262 10.4.1.1, 20.2.3.2). */
export function boundTo(value: SyntaxNode): SyntaxNode | undefined {
  const callee = value.type === 'call_expression' ? value.childForFieldName('function') : null;
  const property = callee === null ? undefined : propertyOf(unwrap(callee));
  return property?.name === 'bind' ? property.object : undefined;
}
