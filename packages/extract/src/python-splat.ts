// BMO-184 (sprint D1; owner decision 346, controller decision 346c): Python's tree as CPython reads it.
// tree-sitter-python 0.25.0 binds `*` to the first atom of a chain in some contexts, with no ERROR:
// `[*a.b]` reads as `(*a).b`, `[*f(a)]` as `(*f)(a)`, `[*a + b]` as `(*a) + b`. CPython never allows a
// Starred as an object, value, function or left operand, so the shape alone marks the misread. The
// Python adapter's `treeFor` is `repairSplats`: every later step of an extract reads its answer.

import type { SyntaxNode } from './contract';

const PATTERN_PARENTS: ReadonlySet<string> = new Set([
  'pattern_list',
  'list_pattern',
  'tuple_pattern',
]);

/** Chain kinds mapped to their left-slot field name, or `null` for first non-comment named child. */
const LEFT_FIELD: ReadonlyMap<string, string | null> = new Map([
  ['attribute', 'object'],
  ['subscript', 'value'],
  ['call', 'function'],
  ['binary_operator', 'left'],
  ['boolean_operator', 'left'],
  ['comparison_operator', null],
  ['conditional_expression', null],
]);

interface Replacement {
  readonly orig: SyntaxNode;
  readonly view: SyntaxNode;
}

interface ChainLink {
  readonly node: SyntaxNode;
  readonly children: readonly SyntaxNode[];
  readonly leftIdx: number;
}

interface Frame {
  readonly orig: SyntaxNode;
  readonly children: readonly SyntaxNode[];
  readonly leftIdx: number;
  next: number;
  newChildren: SyntaxNode[] | undefined;
  replaced: Replacement[] | undefined;
}

const noField = (): SyntaxNode | null => null;

const sameNode = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

const isChainOrSplat = (type: string): boolean => type === 'list_splat' || LEFT_FIELD.has(type);

/** Index of a chain-kind node's left-slot child when that child could continue or end a chain, else -1. */
function leftSlotIndex(
  node: SyntaxNode,
  children: readonly SyntaxNode[],
  field: string | null,
): number {
  if (field === null) {
    const idx = children.findIndex((c) => c.type !== 'comment');
    const child = idx === -1 ? undefined : children[idx];
    return child !== undefined && isChainOrSplat(child.type) ? idx : -1;
  }
  if (!children.some((c) => isChainOrSplat(c.type))) return -1;
  const left = node.childForFieldName(field);
  if (left === null || !isChainOrSplat(left.type)) return -1;
  return children.findIndex((c) => sameNode(c, left));
}

function mappedField(
  orig: SyntaxNode,
  replaced: readonly Replacement[],
  name: string,
): SyntaxNode | null {
  const child = orig.childForFieldName(name);
  if (child === null) return null;
  for (const entry of replaced) {
    if (sameNode(entry.orig, child)) return entry.view;
  }
  return child;
}

/** Lazy plain-object view of an ancestor on the path to a site; reads `text` only if asked. */
function pathViewNode(
  orig: SyntaxNode,
  namedChildren: readonly SyntaxNode[],
  replaced: readonly Replacement[],
): SyntaxNode {
  return {
    get type() {
      return orig.type;
    },
    get startPosition() {
      return orig.startPosition;
    },
    get endPosition() {
      return orig.endPosition;
    },
    get startIndex() {
      return orig.startIndex;
    },
    get endIndex() {
      return orig.endIndex;
    },
    get text() {
      return orig.text;
    },
    ...(orig.hasError !== undefined ? { hasError: orig.hasError } : {}),
    namedChildren,
    childForFieldName: (name) => mappedField(orig, replaced, name),
  };
}

/**
 * Single-pass iterative scan: visits each node once and reads `namedChildren` once.
 * `state`: 0 = outside a chain's left slot, 1 = inside a clean chain's left slot, 2 = damaged chain's.
 */
function hasSite(root: SyntaxNode): boolean {
  const nodes: SyntaxNode[] = [root];
  const states: number[] = [0];

  while (nodes.length > 0) {
    const node = nodes.pop();
    const state = states.pop();
    if (node === undefined || state === undefined) break;

    const children = node.namedChildren;
    if (node.type === 'list_splat' && state === 1 && children.length > 0) return true;

    const field = LEFT_FIELD.get(node.type);
    const leftIdx = field === undefined ? -1 : leftSlotIndex(node, children, field);
    const leftState = leftIdx === -1 ? 0 : state === 0 ? (node.hasError === true ? 2 : 1) : state;

    let i = 0;
    for (const child of children) {
      nodes.push(child);
      states.push(i === leftIdx ? leftState : 0);
      i += 1;
    }
  }

  return false;
}

/** Rebuilds a site rooted at `top` into its star node S′ over the rebuilt chain, or `undefined` if not a site. */
function rebuildSite(
  top: SyntaxNode,
  topChildren: readonly SyntaxNode[],
  topLeftIdx: number,
  parentType: string | undefined,
): SyntaxNode | undefined {
  const links: ChainLink[] = [{ node: top, children: topChildren, leftIdx: topLeftIdx }];
  let cur = topChildren[topLeftIdx];
  let splat: SyntaxNode | undefined;
  let splatChildren: readonly SyntaxNode[] = [];

  while (cur !== undefined) {
    if (cur.type === 'list_splat') {
      splat = cur;
      splatChildren = cur.namedChildren;
      break;
    }
    const field = LEFT_FIELD.get(cur.type);
    if (field === undefined) return undefined;
    const children = cur.namedChildren;
    const leftIdx = leftSlotIndex(cur, children, field);
    if (leftIdx === -1) return undefined;
    links.push({ node: cur, children, leftIdx });
    cur = children[leftIdx];
  }

  const operand = splatChildren.at(-1);
  if (splat === undefined || operand === undefined) return undefined;

  const drop = splat.text.length - operand.text.length;
  const { startPosition, startIndex } = operand;
  let below = repairSplats(operand);

  for (const link of links.toReversed()) {
    const newChildren: SyntaxNode[] = [];
    const replaced: Replacement[] = [];
    for (const [i, orig] of link.children.entries()) {
      const view = i === link.leftIdx ? below : repairSplats(orig);
      newChildren.push(view);
      if (i === link.leftIdx || view !== orig) replaced.push({ orig, view });
    }
    below = {
      type: link.node.type,
      startPosition,
      endPosition: link.node.endPosition,
      startIndex,
      endIndex: link.node.endIndex,
      text: link.node.text.slice(drop),
      hasError: false,
      namedChildren: newChildren,
      childForFieldName: (name) => mappedField(link.node, replaced, name),
    };
  }

  return {
    type:
      parentType !== undefined && PATTERN_PARENTS.has(parentType)
        ? 'list_splat_pattern'
        : 'list_splat',
    startPosition: splat.startPosition,
    endPosition: top.endPosition,
    startIndex: splat.startIndex,
    endIndex: top.endIndex,
    text: top.text,
    hasError: false,
    namedChildren: [...splatChildren.slice(0, -1), below],
    childForFieldName: noField,
  };
}

function replaceChild(frame: Frame, idx: number, view: SyntaxNode): void {
  const orig = frame.children[idx];
  if (orig === undefined || view === orig) return;
  if (frame.newChildren === undefined) {
    frame.newChildren = [...frame.children];
    frame.replaced = [];
  }
  frame.newChildren[idx] = view;
  frame.replaced?.push({ orig, view });
}

function openFrame(
  node: SyntaxNode,
  parentType: string | undefined,
  inParentLeftSlot: boolean,
): Frame | SyntaxNode {
  const children = node.namedChildren;
  const field = LEFT_FIELD.get(node.type);
  const leftIdx = field === undefined ? -1 : leftSlotIndex(node, children, field);
  if (!inParentLeftSlot && leftIdx !== -1 && node.hasError !== true) {
    const rebuilt = rebuildSite(node, children, leftIdx, parentType);
    if (rebuilt !== undefined) return rebuilt;
  }
  return { orig: node, children, leftIdx, next: 0, newChildren: undefined, replaced: undefined };
}

/** Iterative post-order view builder: copies only nodes on paths to sites. */
function buildView(root: SyntaxNode): SyntaxNode {
  const first = openFrame(root, undefined, false);
  if (!('orig' in first)) return first;
  const stack: Frame[] = [first];

  for (;;) {
    const top = stack[stack.length - 1];
    if (top === undefined) return root;
    if (top.next < top.children.length) {
      const idx = top.next;
      top.next = idx + 1;
      const child = top.children[idx];
      if (child === undefined) continue;
      const opened = openFrame(child, top.orig.type, idx === top.leftIdx);
      if ('orig' in opened) stack.push(opened);
      else replaceChild(top, idx, opened);
      continue;
    }
    stack.pop();
    const view =
      top.newChildren === undefined
        ? top.orig
        : pathViewNode(top.orig, top.newChildren, top.replaced ?? []);
    const parent = stack[stack.length - 1];
    if (parent === undefined) return view;
    replaceChild(parent, parent.next - 1, view);
  }
}

/**
 * REAL (BMO-184): the tree under `root` as CPython reads it.
 *
 * A site is a node T for which all of these hold:
 * - T's type is a chain kind: `attribute` (left slot: field `object`), `subscript` (field `value`),
 *   `call` (field `function`), `binary_operator` (field `left`), `boolean_operator` (field `left`),
 *   `comparison_operator` or `conditional_expression` (left slot: the first named child whose type is
 *   not `comment`);
 * - following left slots from T through nodes of chain kinds ends at a node S of type `list_splat` (the
 *   chain is T, the chain-kind nodes below it on that path, and S);
 * - T's parent does not hold T in its left slot (T is the outermost such node);
 * - `T.hasError` is not `true`. A chain that holds a parse error stays as parsed: the FILE is already
 *   damaged (syntaxErrorOf), and there its facts are the grammar's guess.
 *
 * The answer:
 * - No site anywhere under `root`: `root` itself, the same object, so the extract reads the parse tree.
 * - Otherwise a view: plain objects of SyntaxNode's shape that present the tree as CPython's ast reads
 *   it. Only the nodes on a path from `root` to a site are new: each keeps its original's type,
 *   positions, indices, `text` and `hasError`, and its `namedChildren` are the original's in order with
 *   the child on that path replaced by its new node. Every other node is the parse tree's own object.
 * - At a site, with X the last named child of S (S's operand), the view puts in T's place:
 *   - a star node S′: type `list_splat_pattern` when T's parent's type is `pattern_list`,
 *     `list_pattern` or `tuple_pattern` (an assignment target, as the grammar reads `c, *a.b = y`), else
 *     `list_splat`; S's start (positions and index) and T's end; `namedChildren` S's own named
 *     children before X (its comments), then N′ for T; `childForFieldName` null for every name (the
 *     grammar's star nodes have no fields); `text` T's; `hasError` false;
 *   - for each chain-kind node N of the chain, a node N′: N's type; X's start and N's end; `text` N's
 *     with its first (S.text.length − X.text.length) code units removed (the `*` and what follows it
 *     before X); `hasError` false; `namedChildren` N's in order with N's left-slot child replaced by the
 *     N′ of the chain node below N, or by X when S is that child.
 * - A view node's `childForFieldName(name)` answers what its original answers, except that a child the
 *   view replaced (the same type, startIndex and endIndex) is answered by its replacement.
 * - Sites nested inside a chain (in its arguments, subscripts or right operands, or inside X) are
 *   repaired by the same rule.
 *
 * Invalid Python the grammar reads clean (`[*a < b]`, `*f(a), c = y`) is read by the same rule; CPython
 * rejects such a file, so there is no truth to match (decision 346c Q3). A star annotation
 * (`def g(*args: *a.b)`) is misread inside the grammar's type nodes (`splat_type`, `member_type`), not
 * by this shape, and is left as parsed: no fact reads inside an annotation (346c Q4).
 */
export function repairSplats(root: SyntaxNode): SyntaxNode {
  return hasSite(root) ? buildView(root) : root;
}
