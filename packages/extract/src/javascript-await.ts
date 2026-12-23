// BMO-255 (loop 13, sprint 13R; loop 13 decisions 590 and 591): JavaScript's tree as the language reads
// `await`. tree-sitter-javascript 0.25.0 reads `await (e).m()` as `(await(e)).m()`, a call of a function
// named `await`, wherever it stands, and with no ERROR. ECMA-262 decides by the place: in async code and at
// a module's top level `await` is a keyword, and `(e).m()` is what is awaited. The JavaScript adapter's
// `treeFor` is `repairAwaits`, so every later step of an extract reads the language's tree.

import { unnamedPrefix } from './class-this';
import type { WorkspacePath } from '@cpg/model';
import type { SyntaxNode, SyntaxPoint } from './contract';

/** Whether `await` is a keyword in some code; `'module'`: when the file is a module. */
type Keyword = boolean | 'module';

const FUNCTIONS: ReadonlySet<string> = new Set([
  'function_declaration',
  'function_expression',
  'generator_function_declaration',
  'generator_function',
  'arrow_function',
  'method_definition',
]);

/** The postfix kinds, each with the field of what it applies to. */
const LEFT_FIELD: ReadonlyMap<string, string> = new Map([
  ['member_expression', 'object'],
  ['subscript_expression', 'object'],
  ['call_expression', 'function'],
  ['update_expression', 'argument'],
]);

/** What a misread `await` is followed by, or a comment. */
const MAY_MISREAD = /\bawait\s*[([`/]/;
/** The spaces and comments a text starts with. */
const SPACE = /^(?:\s|\/\*[^]*?\*\/|\/\/.*)*/;
/** `await x` or `for await` on one line: no script can hold it outside async code. */
const ONLY_AWAIT = /^(?:for\s+await\b|await[ \t]+[\p{ID_Start}$\d'"{!~])/u;

const isCode = (node: SyntaxNode): boolean => node.type !== 'comment';

export const isSame = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

/** What the postfix node `node` applies to. */
const leftOf = (node: SyntaxNode): SyntaxNode | null =>
  node.childForFieldName(LEFT_FIELD.get(node.type) ?? '');

/** The operand in `await(..)`, `` await`..` `` or `await[..]`, read as a postfix of a name. */
function operandOf(node: SyntaxNode): SyntaxNode | null {
  const name = leftOf(node);
  if (name?.type !== 'identifier' || name.text !== 'await') return null;
  const operand = node.childForFieldName('arguments') ?? node.childForFieldName('index');
  if (operand?.type !== 'arguments') return operand;
  const values = operand.namedChildren.filter(isCode);
  // `await ()` and `await (...x)` are no await.
  return values.length > 0 && values.every(({ type }) => type !== 'spread_element')
    ? operand
    : null;
}

/** Where in `node` other code starts, and whether `await` is a keyword there (ECMA-262 15.7, 15.8). */
function innerCode(node: SyntaxNode): readonly [number, boolean] | undefined {
  if (node.type === 'field_definition') {
    const value = node.childForFieldName('value');
    return value === null ? undefined : [value.startIndex, false];
  }
  if (!FUNCTIONS.has(node.type)) return undefined;
  const params = node.childForFieldName('parameters') ?? node.childForFieldName('parameter');
  return params === null
    ? undefined
    : [params.startIndex, /\basync\b/.test(unnamedPrefix(node, params))];
}

/** Whether only a module can hold `node`; `isTop`: outside every function. */
const isModuleOnly = (node: SyntaxNode, isTop: boolean): boolean =>
  /^(?:import|export)_statement$/.test(node.type) ||
  (node.type === 'meta_property' && node.text === 'import.meta') ||
  (isTop &&
    /^(?:await_expression|for_in_statement)$/.test(node.type) &&
    ONLY_AWAIT.test(node.text));

/** The starts of the awaits under `root` that the grammar reads as postfixes of a name. */
function misreadIn(root: SyntaxNode, path: WorkspacePath): readonly number[] {
  const found: (readonly [number, Keyword])[] = [];
  let isModule = /\.mjs$/i.test(path);
  const stack: (readonly [SyntaxNode, Keyword])[] = [[root, 'module']];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [node, keyword] = next;
    isModule ||= isModuleOnly(node, keyword === 'module');
    if (keyword !== false && operandOf(node) !== null) found.push([node.startIndex, keyword]);
    const [from, inner] = innerCode(node) ?? [Infinity, keyword];
    for (const child of node.namedChildren) {
      stack.push([child, child.startIndex >= from ? inner : keyword]);
    }
  }
  return found.filter(([, keyword]) => keyword === true || isModule).map(([start]) => start);
}

/** The position `offset` code units into `node`. */
function pointIn(node: SyntaxNode, offset: number): SyntaxPoint {
  const { row, column } = node.startPosition;
  const lines = node.text.slice(0, offset).split('\n');
  const last = lines.at(-1)?.length ?? 0;
  return { row: row + lines.length - 1, column: lines.length === 1 ? column + last : last };
}

/**
 * A node of a view. A class: V8 keeps the properties of an object literal with getters in a dictionary, and code that
 * has met a few such nodes reads every node the slow way.
 */
class ViewedNode implements SyntaxNode {
  private children: readonly SyntaxNode[] | undefined;

  constructor(
    readonly type: string,
    readonly startIndex: number,
    readonly endIndex: number,
    readonly childForFieldName: SyntaxNode['childForFieldName'],
    private readonly source: SyntaxNode,
    private readonly childrenOf: () => readonly SyntaxNode[],
  ) {}

  get startPosition(): SyntaxPoint {
    const start = this.startIndex - this.source.startIndex;
    return start === 0 ? this.source.startPosition : pointIn(this.source, start);
  }
  get endPosition(): SyntaxPoint {
    const { source, endIndex } = this;
    if (endIndex === source.endIndex) return source.endPosition;
    return pointIn(source, endIndex - source.startIndex);
  }
  get text(): string {
    const { startIndex } = this.source;
    return this.source.text.slice(this.startIndex - startIndex, this.endIndex - startIndex);
  }
  get namedChildren(): readonly SyntaxNode[] {
    return (this.children ??= this.childrenOf());
  }
  get hasError(): boolean {
    return this.source.hasError === true;
  }
}

/** A node the grammar does not give: `type` from `from` to `to`, a part of `source`. */
export const made = (
  type: string,
  source: SyntaxNode,
  [from, to]: readonly [number, number],
  childrenOf: () => readonly SyntaxNode[],
  childForFieldName: SyntaxNode['childForFieldName'] = () => null,
): SyntaxNode => new ViewedNode(type, from, to, childForFieldName, source, childrenOf);

/** `node` from `from` on, each child as `read` gives it. */
export const copy = (
  node: SyntaxNode,
  from: number,
  read: (child: SyntaxNode) => SyntaxNode,
): SyntaxNode =>
  made(
    node.type,
    node,
    [from, node.endIndex],
    () => node.namedChildren.map(read),
    (name) => {
      const child = node.childForFieldName(name);
      return child === null ? null : read(child);
    },
  );

/** The children of a call's `(a, b)` as those of parentheses: its values are one sequence_expression. */
function inParentheses(list: SyntaxNode): readonly SyntaxNode[] {
  const children = list.namedChildren;
  const [from, to] = [children.findIndex(isCode), children.findLastIndex(isCode)];
  const [first, last] = [children[from], children[to]];
  if (first === undefined || last === undefined || first === last) return children;
  const sequence = made('sequence_expression', list, [first.startIndex, last.endIndex], () =>
    children.slice(from, to + 1),
  );
  return [...children.slice(0, from), sequence, ...children.slice(to + 1)];
}

/**
 * REAL (BMO-255): the tree under `root`, the file `path`'s, as ECMA-262 reads its `await`s. `root` itself
 * when the grammar misread none.
 */
export function repairAwaits(root: SyntaxNode, path: WorkspacePath): SyntaxNode {
  const misread = MAY_MISREAD.test(root.text) ? misreadIn(root, path) : [];
  if (misread.length === 0) return root;

  /** What is awaited in `head`, the misread `await(..)`. */
  const awaitedIn = (head: SyntaxNode, operand: SyntaxNode): SyntaxNode => {
    const { startIndex, endIndex } = operand;
    if (operand.type === 'template_string') return view(operand);
    if (operand.type === 'arguments')
      return made('parenthesized_expression', operand, [startIndex, endIndex], () =>
        inParentheses(operand).map(view),
      );
    const from = head.endIndex - head.text.slice('await'.length).replace(SPACE, '').length;
    return made('array', head, [from, head.endIndex], () =>
      head.namedChildren
        .filter((child) => child.startIndex > from)
        .flatMap((child) => (child.type === 'sequence_expression' ? child.namedChildren : [child]))
        .map(view),
    );
  };

  /** The postfix chain `node`, with `awaited` in the place of its `head`. */
  const chainOn = (node: SyntaxNode, head: SyntaxNode, awaited: SyntaxNode): SyntaxNode => {
    const left = isSame(node, head) ? null : leftOf(node);
    if (left === null) return awaited;
    const below = chainOn(left, head, awaited);
    return copy(node, awaited.startIndex, (child) => (isSame(child, left) ? below : view(child)));
  };

  const view = (node: SyntaxNode): SyntaxNode => {
    const { startIndex, endIndex } = node;
    if (!misread.some((start) => startIndex <= start && start < endIndex)) return node;
    let head: SyntaxNode | null = misread.includes(startIndex) ? node : null;
    while (head !== null && operandOf(head) === null) head = leftOf(head);
    const operand = head === null ? null : operandOf(head);
    if (head === null || operand === null) return copy(node, startIndex, view);
    const awaited = awaitedIn(head, operand);
    const chain = chainOn(node, head, awaited);
    const comments = head.namedChildren.filter(
      (child) => !isCode(child) && child.endIndex <= awaited.startIndex,
    );
    return made('await_expression', node, [startIndex, endIndex], () => [...comments, chain]);
  };
  return view(root);
}
