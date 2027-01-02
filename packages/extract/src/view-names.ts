// The names of a view (class-expressions.ts, opened-scopes.ts): a name reads as one that no code of the file spells,
// and keeps the text the code has.

import { readRequiredName } from '@cpg/model';
import type { SyntaxNode } from './contract';
import { copy, made } from './javascript-await';
import type { Scope } from './local-functions';

/** A node of a view, which may read otherwise than the code. */
export interface NamedNode extends SyntaxNode {
  /** The text the code has here. */
  readonly written?: string;
}

const TYPE_DECLARATION = /^(?:interface|type_alias|enum|(?:abstract_)?class)_declaration$/;

/** `node`'s text as the code has it. */
export const writtenText = (node: NamedNode): string => node.written ?? node.text;

/**
 * The text by which a path in the graph spells `node`: the code's own for a name that `requiredName` gave, or a
 * property of one.
 */
export const spelledText = (node: NamedNode): string =>
  readRequiredName(node.text.split('.')[0] ?? '') === undefined ? node.text : writtenText(node);

/** Whether `text` is one name, or a property of one: of the code, or given by `requiredName`. */
export function isNamePath(text: string): boolean {
  const [head = '', ...rest] = text.split('.');
  const isHead = /^[\w$]+$/.test(head) || readRequiredName(head) !== undefined;
  return isHead && (rest.length === 0 || (rest.length === 1 && /^[\w$]+$/.test(rest[0] ?? '')));
}

/** Whether `scope` declares the type `name`: a type parameter, or a type of the block or the function's body. */
export function declaresType({ kind, node }: Scope, name: string): boolean {
  const block = kind === 'function' ? node.childForFieldName('body') : node;
  const declared = [
    ...(node.childForFieldName('type_parameters')?.namedChildren ?? []),
    ...(block?.type === 'statement_block'
      ? block.namedChildren.filter(({ type }) => TYPE_DECLARATION.test(type))
      : []),
  ];
  return (
    declared.some((part) => part.childForFieldName('name')?.text === name) ||
    (/^(?:abstract_)?class/.test(node.type) && node.childForFieldName('name')?.text === name)
  );
}

/** A name that reads as `text`. */
export const spelledAs = (
  node: SyntaxNode,
  type: string,
  text: string,
  written: string,
): NamedNode => ({
  type,
  startIndex: node.startIndex,
  endIndex: node.endIndex,
  startPosition: node.startPosition,
  endPosition: node.endPosition,
  text,
  namedChildren: [],
  childForFieldName: () => null,
  written,
});

/** The name `node` read as `spelled`; the shorthand `{ N }` is `{ N: N }`, whose property keeps its name. */
export function renamedAs(node: NamedNode, spelled: string): NamedNode {
  const written = writtenText(node);
  if (node.type !== 'shorthand_property_identifier') {
    return spelledAs(node, node.type === 'this' ? 'identifier' : node.type, spelled, written);
  }
  const key = spelledAs(node, 'property_identifier', written, written);
  const value = spelledAs(node, 'identifier', spelled, written);
  return made(
    'pair',
    node,
    [node.startIndex, node.endIndex],
    () => [key, value],
    (name) => (name === 'key' ? key : name === 'value' ? value : null),
  );
}

/** The two parts of a dotted name; its text starts with the first. */
const DOTTED: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['member_expression', ['object', 'property']],
  ['nested_identifier', ['object', 'property']],
  ['nested_type_identifier', ['module', 'name']],
]);

/** The tokens of the name `name`, dotted or not; none of what is no name (`this.A`, a string). */
export function partsOfName(name: SyntaxNode | null): readonly SyntaxNode[] {
  const [head, last] = DOTTED.get(name?.type ?? '') ?? [];
  if (name === null || head === undefined || last === undefined) {
    return name !== null && /^(?:property_|type_)?identifier$/.test(name.type) ? [name] : [];
  }
  const before = partsOfName(name.childForFieldName(head));
  const [own] = partsOfName(name.childForFieldName(last));
  return before.length === 0 || own === undefined ? [] : [...before, own];
}

/** What class-expressions.ts says of a node beside its shape: a view of the node says it too. */
const SAID = ['symbol', 'isClass', 'isUnnamed', 'inside'] as const;

/** `node`, each child as `read` gives it. What a view says of the node, and a text it gives it, stay. */
export function copyWith(
  node: NamedNode & { readonly [K in (typeof SAID)[number]]?: unknown },
  read: (child: SyntaxNode) => NamedNode,
): NamedNode {
  const seen = copy(node, node.startIndex, read);
  for (const key of SAID) {
    if (node[key] !== undefined) Object.defineProperty(seen, key, { value: node[key] });
  }
  const [field] = DOTTED.get(node.type) ?? [];
  const head: NamedNode | null = field === undefined ? null : seen.childForFieldName(field);
  if (head?.written === undefined && node.written === undefined) return seen;
  // Several steps read `N.f` by its text.
  const written = writtenText(node);
  const text =
    head?.written === undefined
      ? node.text
      : head.text + written.slice(head.endIndex - node.startIndex);
  return Object.defineProperties(seen, { text: { value: text }, written: { value: written } });
}
