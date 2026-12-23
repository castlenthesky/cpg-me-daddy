// REAL (BMO-270, controller decision 524; TypeScript and TSX): where a type test on a property of `this`
// (`this.P`, or `self.P` of an ALIAS) narrows it, read from the syntax tree alone.
//
// TESTS. What may give `this.P` a subtype of its declared type, which may declare the called member again:
//   - `this.P instanceof S`, where it is true;
//   - a call given `this.P`, where it is true (`isS(this.P)`: a type predicate), and from the end of a
//     statement that is such a call to a dotted name (`assertS(this.P)`: an assertion function), which
//     makes the tests of its arguments hold too (`assert(this.P instanceof S)`);
//   - a call of its own member N, where it is true (`this.P.N()`: `this is S`). Only N's declaration tells
//     whether it is one, so the reader is given N.
// A test that is false, `typeof`, `in`, an equality and an assignment leave one declared type as it is. So
// does a union's `null` or `undefined` member taken away.
//
// WHERE a test holds is TypeScript's control flow for a property: on every path from the test to the read.
// `!`, `&&`, `||`, `? :`, a comparison with `true` or `false`, `switch (true)` and a `const` that holds the
// test carry it; where a path without it joins, or `this.P` (or what it is read from) is assigned, it ends. A
// function starts with none, whatever holds around it, but for one called where it is written.
//
// WHAT THE FILE DOES NOT TELL. A statement that calls a dotted name may end its path (`fail()`, of type
// `never`), and a `switch` without `default` may have no way past its cases. Where such a path meets
// another, what the other holds is kept: a call is refused, never answered by a guess.

import type { SyntaxNode } from './contract';
import { FUNCTION, spanKey } from './local-functions';
import { isCast } from './typescript-views';

/** The TEST of a type: `instanceof`, a type predicate or an assertion. One of a member N is `.N`. */
const TYPE_TEST = '';
/** The TEST `instanceof S`, before the name S. */
export const INSTANCE_OF = 'instanceof ';
/** Before a TEST that a `const` holds: TypeScript reads it for a `readonly` property only. */
export const HELD = '=';

/** The TESTS that hold, by the key of the reference they are on. */
export type Tests = ReadonlyMap<string, ReadonlySet<string>>;

/** TESTS to add, each key with its own. */
type More = readonly (readonly [string, readonly string[]])[];

interface Point {
  readonly tests: Tests;
  /** Where the last call statement of the path starts, which may have ended it. */
  readonly last: number;
}
/** Undefined where no path leads. */
type At = Point | undefined;
interface Split {
  readonly yes: At;
  readonly no: At;
}
/** What the names of one block hold where they are true, and where they are false. */
interface Scope {
  readonly up?: Scope;
  readonly held: Map<string, { readonly yes: More; readonly no: More }>;
}
/** What a loop, a `switch` or a labeled statement is left with (`out`) and goes round with (`next`). */
interface Frame {
  readonly kind: 'loop' | 'switch' | 'block';
  readonly labels: readonly string[];
  readonly since: number;
  out?: At;
  next?: At;
}

const START: Point = { tests: new Map(), last: -1 };
const PATTERN = /^(?:array|object|pair|assignment|rest|object_assignment)_pattern$/;
const JUMP_TARGET = /^(?:while|do|for|for_in|switch)_statement$/;

const firstOf = (node: SyntaxNode): SyntaxNode | undefined =>
  node.namedChildren.find((child) => child.type !== 'comment');

/** `node` without the parentheses and the `!` around it. */
export function bare(node: SyntaxNode): SyntaxNode {
  const isWrapped = node.type === 'parenthesized_expression' || node.type === 'non_null_expression';
  const inner = isWrapped ? firstOf(node) : undefined;
  return inner === undefined ? node : bare(inner);
}

/**
 * The reference key of an identifier or a dotted member chain rooted at an identifier or `this`
 * (`o`, `o.s`, `this.P`, `this.P.Q`; parentheses and `!` removed), else undefined. R1d records
 * dotted keys beside plain names, so a guard on `o.s` is seen from `o.s.put()`.
 */
export function dottedKey(node: SyntaxNode): string | undefined {
  const inner = bare(node);
  if (inner.type === 'identifier') return inner.text;
  const isIndex = inner.type === 'subscript_expression';
  if (inner.type !== 'member_expression' && !isIndex) return undefined;
  const prop = inner.childForFieldName(isIndex ? 'index' : 'property')!;
  const name = isIndex ? /^(['"])([\w$]+)\1$/.exec(prop.text)?.[2] : prop.text;
  if (name === undefined) return undefined;
  const object = bare(inner.childForFieldName('object')!);
  const head = object.type === 'this' ? 'this' : dottedKey(object);
  return head === undefined ? undefined : `${head}.${name}`;
}

/** The key of what a test reads: of an assignment, what it assigns. */
const testedKey = (node: SyntaxNode): string | undefined => {
  const inner = bare(node);
  const isAssignment = inner.type === 'assignment_expression';
  return dottedKey(isAssignment ? inner.childForFieldName('left')! : inner);
};

const add = (at: At, more: More): At => {
  if (at === undefined || more.length === 0) return at;
  const tests = new Map(at.tests);
  for (const [key, held] of more) tests.set(key, new Set([...(tests.get(key) ?? []), ...held]));
  return { ...at, tests };
};

const isOfType = (held: ReadonlySet<string>): boolean =>
  [...held].some((one) => !/^=?\./.test(one));

/**
 * Where two paths of what starts at `since` meet, a test holds that both have, one that may have ended
 * since then aside. A type test on one and a member test on the other: the member's declaration tells.
 */
function join(a: At, b: At, since: number): At {
  if (a === undefined || b === undefined) return a ?? b;
  const tests = new Map<string, ReadonlySet<string>>();
  for (const key of new Set([...a.tests.keys(), ...b.tests.keys()])) {
    const inA = a.tests.get(key) ?? (a.last >= since ? b.tests.get(key) : undefined);
    const inB = b.tests.get(key) ?? (b.last >= since ? a.tests.get(key) : undefined);
    if (inA === undefined || inB === undefined) continue;
    const [typeA, typeB] = [isOfType(inA), isOfType(inB)];
    const both = new Set([...inA, ...inB]);
    tests.set(key, typeA === typeB ? both : typeA ? inB : inA);
  }
  return { tests, last: Math.min(a.last, b.last) };
}

const isSame = (a: At, b: At): boolean =>
  a?.tests.size === b?.tests.size &&
  [...(a?.tests ?? [])].every(([key, held]) => {
    const other = b?.tests.get(key);
    return other?.size === held.size && [...held].every((one) => other.has(one));
  });

/** A call tests what it is given. */
const argumentTests = (call: SyntaxNode): [string, string[]][] =>
  (call.childForFieldName('arguments')?.namedChildren ?? []).flatMap((arg) => {
    const key = testedKey(arg);
    return key === undefined ? [] : [[key, [TYPE_TEST]]];
  });
const callTests = (callee: SyntaxNode, call: SyntaxNode): [string, string[]][] => {
  const tests = argumentTests(call);
  const to = bare(callee);
  const key = to.type === 'member_expression' && testedKey(to.childForFieldName('object')!);
  const told = isCast(call) ? TYPE_TEST : `.${to.childForFieldName('property')?.text ?? ''}`;
  if (typeof key === 'string') tests.push([key, [told]]);
  return tests;
};

/** The walk of one tree: what it has found, and what holds around the node it reads. */
interface Walk {
  /** The TESTS that hold at each member access, by `spanKey`. */
  readonly found: Map<string, Tests>;
  /** The functions, each read last: a `const` declared after one is in its scope too. */
  readonly later: Map<string, () => void>;
  frames: Frame[];
  returns: At;
  bodyStart: number;
  /** What a `catch` may start with: the start of its `try`, and each assignment in it. */
  thrown: At;
  tryStart: number;
  scope: Scope;
}

/**
 * What holds after `node`, given what holds before it. Each caller asks `readerOf` and calls the reader itself,
 * with no helper in between: a stack frame more a level lowers how deep a file may nest.
 */
type Reader = (ctx: Walk, node: SyntaxNode, at: At, labels?: readonly string[]) => At;

/** Reads `node` for `test`, or gives undefined, having read nothing. */
type Operation = (ctx: Walk, node: SyntaxNode, at: At, applied?: SyntaxNode) => Split | undefined;

/** What `node`, read already, tells as a condition: `after` holds after it, `at` before it. */
type Condition = (ctx: Walk, node: SyntaxNode, after: At, at: At) => Split;

function all(ctx: Walk, nodes: readonly SyntaxNode[], at: At): At {
  let after = at;
  for (const node of nodes) after = readerOf(node)(ctx, node, after);
  return after;
}

/** A kind with no rule of its own: its parts, in order. */
function children(ctx: Walk, node: SyntaxNode, at: At): At {
  let after = at;
  for (const child of node.namedChildren) after = readerOf(child)(ctx, child, after);
  return after;
}

function scoped(ctx: Walk, from: Scope, read: () => At): At {
  const around = ctx.scope;
  ctx.scope = { up: from, held: new Map() };
  const after = read();
  ctx.scope = around;
  return after;
}

function part(ctx: Walk, node: SyntaxNode, field: string, at: At): At {
  const child = node.childForFieldName(field);
  return child === null ? at : readerOf(child)(ctx, child, at);
}

/** `target` is assigned: no test of it, or of what is read from it, holds any more. */
function drop(ctx: Walk, at: At, target: SyntaxNode): At {
  const left = bare(target);
  if (PATTERN.test(left.type)) {
    const isDefaulted = left.type.includes('assignment');
    let after = at;
    for (const child of left.namedChildren.slice(0, isDefaulted ? 1 : undefined)) {
      after = drop(ctx, after, child);
    }
    return after;
  }
  const key = dottedKey(left);
  if (at === undefined || key === undefined) return at;
  const kept = [...at.tests].filter(([k]) => k !== key && !k.startsWith(`${key}.`));
  const after = { ...at, tests: new Map(kept) };
  ctx.thrown = join(ctx.thrown, after, ctx.tryStart);
  return after;
}

/** What `after` holds that `before` does not. */
const gained = (before: At, after: At): [string, string[]][] =>
  [...(after?.tests ?? [])].flatMap(([key, held]) => {
    const more = [...held].filter((one) => before?.tests.get(key)?.has(one) !== true);
    return more.length === 0 ? [] : [[key, more]];
  });

const isBoolean = (side: SyntaxNode): boolean => /^(?:true|false)$/.test(bare(side).type);
const swapped = ({ yes, no }: Split): Split => ({ yes: no, no: yes });

function negated(ctx: Walk, node: SyntaxNode, at: At, applied?: SyntaxNode): Split {
  return swapped(test(ctx, node.childForFieldName('argument')!, at, applied));
}

function logical(ctx: Walk, node: SyntaxNode, at: At, applied?: SyntaxNode): Split | undefined {
  const left = node.childForFieldName('left');
  const right = node.childForFieldName('right');
  if (left === null || right === null) return undefined;
  const isAnd = node.childForFieldName('operator')!.text === '&&';
  const first = test(ctx, left, at);
  const second = test(ctx, right, isAnd ? first.yes : first.no, applied);
  return isAnd
    ? { yes: second.yes, no: join(first.no, second.no, node.startIndex) }
    : { yes: join(first.yes, second.yes, node.startIndex), no: second.no };
}

function instanceTest(ctx: Walk, node: SyntaxNode, at: At): Split | undefined {
  const left = node.childForFieldName('left');
  const right = node.childForFieldName('right');
  if (left === null || right === null) return undefined;
  const key = testedKey(left);
  if (key === undefined) return undefined;
  const no = all(ctx, [left, right], at);
  const type = bare(right);
  const name = type.type === 'identifier' ? type.text : '';
  return { yes: add(no, [[key, [INSTANCE_OF + name]]]), no };
}

/** A comparison with `true` or `false`. */
function comparison(ctx: Walk, node: SyntaxNode, at: At): Split | undefined {
  const left = node.childForFieldName('left');
  const right = node.childForFieldName('right');
  if (left === null || right === null) return undefined;
  const isLeft = isBoolean(left);
  if (!isLeft && !isBoolean(right)) return undefined;
  const isTrue = bare(isLeft ? left : right).type === 'true';
  const isEqual = node.childForFieldName('operator')!.text.startsWith('=');
  const split = test(ctx, isLeft ? right : left, at);
  return isTrue === isEqual ? split : swapped(split);
}

/** A call of what the grammar reads as an operation: the operation, of a call. */
function operationCalled(ctx: Walk, node: SyntaxNode, at: At): Split | undefined {
  const callee = node.childForFieldName('function');
  const isOperation = callee !== null && /^(?:unary|binary)_expression$/.test(callee.type);
  return isOperation ? test(ctx, callee, at, node) : undefined;
}

/** The conditions made of others, by their operator, or their kind where they have none. */
const OPERATIONS: ReadonlyMap<string, Operation> = new Map(
  Object.entries<Operation>({
    '!': negated,
    '&&': logical,
    '||': logical,
    instanceof: instanceTest,
    '==': comparison,
    '!=': comparison,
    '===': comparison,
    '!==': comparison,
    call_expression: operationCalled,
  }),
);

/** A condition that tells nothing. */
function tellsNothing(_ctx: Walk, _node: SyntaxNode, after: At): Split {
  return { yes: after, no: after };
}

function callTells(_ctx: Walk, node: SyntaxNode, after: At): Split {
  const callee = node.childForFieldName('function');
  return { yes: callee === null ? after : add(after, callTests(callee, node)), no: after };
}

function assignedTells(ctx: Walk, node: SyntaxNode, after: At, at: At): Split {
  const right = node.childForFieldName('right');
  return {
    yes: right === null ? after : add(after, gained(at, test(ctx, right, at).yes)),
    no: after,
  };
}

function lastTells(ctx: Walk, node: SyntaxNode, after: At): Split {
  const last = node.namedChildren.findLast((child) => child.type !== 'comment');
  return last === undefined ? { yes: after, no: after } : test(ctx, last, after);
}

function trueTells(_ctx: Walk, _node: SyntaxNode, after: At): Split {
  return { yes: after, no: undefined };
}

function falseTells(_ctx: Walk, _node: SyntaxNode, after: At): Split {
  return { yes: undefined, no: after };
}

function nameTells(ctx: Walk, node: SyntaxNode, after: At): Split {
  let from: Scope | undefined = ctx.scope;
  while (from !== undefined && !from.held.has(node.text)) from = from.up;
  const held = from?.held.get(node.text);
  return { yes: add(after, held?.yes ?? []), no: add(after, held?.no ?? []) };
}

/** What each kind of condition tells, once it is read; any other kind is `tellsNothing`'s. */
const CONDITIONS: ReadonlyMap<string, Condition> = new Map(
  Object.entries<Condition>({
    call_expression: callTells,
    assignment_expression: assignedTells,
    sequence_expression: lastTells,
    true: trueTells,
    false: falseTells,
    identifier: nameTells,
  }),
);

/** `node` as a condition. `applied`: the call whose callee the grammar reads as `node` (`!isS<T>(x)`). */
function test(ctx: Walk, node: SyntaxNode, at: At, applied?: SyntaxNode): Split {
  const operation = node.childForFieldName('operator')?.text ?? node.type;
  const inner = bare(node);
  if (inner !== node) return test(ctx, inner, at, applied);
  const split = OPERATIONS.get(operation)?.(ctx, node, at, applied);
  if (split !== undefined) return split;
  const after = readerOf(node)(ctx, node, at);
  if (applied !== undefined) {
    const no = part(ctx, applied, 'arguments', after);
    return { yes: add(no, callTests(node, applied)), no };
  }
  return (CONDITIONS.get(node.type) ?? tellsNothing)(ctx, node, after, at);
}

/** The code of a function: its jumps stay inside it. `isInline`: what it assigns, the code around it sees. */
function body(ctx: Walk, nodes: readonly SyntaxNode[], start: At, isInline = false): At {
  const { frames, returns, thrown, bodyStart } = ctx;
  ctx.frames = [];
  ctx.returns = undefined;
  ctx.bodyStart = nodes[0]?.startIndex ?? 0;
  if (!isInline) ctx.thrown = undefined;
  const last = scoped(ctx, ctx.scope, () => all(ctx, nodes, start));
  const end = join(last, ctx.returns, ctx.bodyStart);
  ctx.frames = frames;
  ctx.returns = returns;
  ctx.bodyStart = bodyStart;
  if (!isInline) ctx.thrown = thrown;
  return end;
}

/** `node` as a statement, or as a part of a comma: a call to a dotted name may be an assertion. */
function called(ctx: Walk, node: SyntaxNode, at: At): At {
  const callee = node.type === 'call_expression' ? node.childForFieldName('function') : null;
  const isDotted =
    callee !== null && (dottedKey(callee) !== undefined || callee.text.startsWith('super.'));
  if (!isDotted) return readerOf(node)(ctx, node, at);
  let after = readerOf(callee)(ctx, callee, at);
  const held = argumentTests(node);
  for (const arg of node.childForFieldName('arguments')?.namedChildren ?? []) {
    const { yes, no } = test(ctx, arg, after);
    held.push(...gained(after, yes));
    after = join(yes, no, arg.startIndex);
  }
  after = add(after, held);
  return after && { ...after, last: node.startIndex };
}

function framed(ctx: Walk, frame: Frame, inside: () => At): At {
  ctx.frames.push(frame);
  const end = inside();
  ctx.frames.pop();
  return join(end, frame.out, frame.since);
}

/** `round` runs the loop once from `head`: what it goes round with, and what it ends with. */
function loop(
  ctx: Walk,
  entry: At,
  { labels, since }: Pick<Frame, 'labels' | 'since'>,
  round: (head: At, frame: Frame) => { readonly back: At; readonly out: At },
): At {
  for (let head = entry; ;) {
    const frame: Frame = { kind: 'loop', labels, since };
    const start = head;
    let back: At;
    const end = framed(ctx, frame, () => {
      const ends = round(start, frame);
      ({ back } = ends);
      return ends.out;
    });
    head = join(start, back, since);
    if (isSame(start, head)) return end;
  }
}

/** Damage and types: no code. */
function skip(_ctx: Walk, _node: SyntaxNode, at: At): At {
  return at;
}

function classBody(ctx: Walk, node: SyntaxNode, at: At): At {
  for (const member of node.namedChildren) body(ctx, [member], START);
  return at;
}

function memberAccess(ctx: Walk, node: SyntaxNode, at: At): At {
  if (at !== undefined && at.tests.size > 0) ctx.found.set(spanKey(node), at.tests);
  else if (ctx.found.size > 0) ctx.found.delete(spanKey(node));
  return part(ctx, node, 'object', at);
}

function callExpression(ctx: Walk, node: SyntaxNode, at: At): At {
  const callee = bare(node.childForFieldName('function')!);
  const isInline = /^(?:arrow_function|function_expression)$/.test(callee.type);
  if (!isInline || /^async\b/.test(callee.text)) return children(ctx, node, at);
  return body(ctx, callee.namedChildren, part(ctx, node, 'arguments', at), true);
}

/** What a `const` of the value `value` holds: what the value tests by itself, whatever holds here. */
function heldBy(ctx: Walk, value: SyntaxNode): { readonly yes: More; readonly no: More } {
  const around = ctx.thrown;
  const own = test(ctx, value, START);
  ctx.thrown = around;
  const hold = (after: At): More =>
    gained(START, after).map(([key, tests]) => [
      key,
      tests.map((one) => HELD + one.replace(HELD, '')),
    ]);
  return { yes: hold(own.yes), no: hold(own.no) };
}

function declaration(ctx: Walk, node: SyntaxNode, at: At): At {
  const isConst = node.childForFieldName('kind')?.text === 'const';
  let after = at;
  for (const declarator of node.namedChildren) {
    const name = declarator.childForFieldName('name')?.text ?? '';
    const value = declarator.childForFieldName('value');
    const isHeld = isConst && value !== null && declarator.childForFieldName('type') === null;
    ctx.scope.held.set(name, isHeld ? heldBy(ctx, value) : { yes: [], no: [] });
    if (value === null) continue;
    const { yes, no } = test(ctx, value, after);
    after = join(yes, no, declarator.startIndex);
  }
  return after;
}

function commaParts(ctx: Walk, node: SyntaxNode, at: At): At {
  let after = at;
  for (const child of node.namedChildren) after = called(ctx, child, after);
  return after;
}

function binary(ctx: Walk, node: SyntaxNode, at: At): At {
  const isLogical = /^(?:&&|\|\|)$/.test(node.childForFieldName('operator')?.text ?? '');
  if (!isLogical) return children(ctx, node, at);
  const { yes, no } = test(ctx, node, at);
  return join(yes, no, node.startIndex);
}

/** `if` and `? :`. */
function branches(ctx: Walk, node: SyntaxNode, at: At): At {
  const { yes, no } = test(ctx, node.childForFieldName('condition')!, at);
  const consequence = part(ctx, node, 'consequence', yes);
  // Not by `part`: a chain of `? :` nests here.
  const other = node.childForFieldName('alternative');
  const alternative = other === null ? no : readerOf(other)(ctx, other, no);
  return join(consequence, alternative, node.startIndex);
}

function assignment(ctx: Walk, node: SyntaxNode, at: At): At {
  const after = children(ctx, node, at);
  // `+=` and the like (and `++`) keep the type.
  const isKept = /^[^?&|]+=$/.test(node.childForFieldName('operator')?.text ?? '');
  return isKept ? after : drop(ctx, after, node.childForFieldName('left')!);
}

function unary(ctx: Walk, node: SyntaxNode, at: At): At {
  const isDelete = node.childForFieldName('operator')?.text === 'delete';
  const after = children(ctx, node, at);
  return isDelete ? drop(ctx, after, node.childForFieldName('argument')!) : after;
}

function whileLoop(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const since = node.startIndex;
  return loop(ctx, at, { labels, since }, (head, frame) => {
    const { yes, no } = test(ctx, node.childForFieldName('condition')!, head);
    return { back: join(part(ctx, node, 'body', yes), frame.next, since), out: no };
  });
}

function doLoop(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const since = node.startIndex;
  return loop(ctx, at, { labels, since }, (head, frame) => {
    const end = part(ctx, node, 'body', head);
    const condition = node.childForFieldName('condition')!;
    const { yes, no } = test(ctx, condition, join(end, frame.next, since));
    return { back: yes, out: no };
  });
}

function forLoop(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const since = node.startIndex;
  // The grammar wraps the condition, with its `;`, in a statement of its own.
  const condition = node.childForFieldName('condition');
  const only = condition?.type === 'expression_statement' ? firstOf(condition) : condition;
  const isEndless = only === null || only === undefined || only.type === 'empty_statement';
  return scoped(ctx, ctx.scope, () =>
    loop(ctx, part(ctx, node, 'initializer', at), { labels, since }, (head, frame) => {
      const { yes, no } = isEndless ? { yes: head, no: undefined } : test(ctx, only, head);
      const end = join(part(ctx, node, 'body', yes), frame.next, since);
      return { back: part(ctx, node, 'increment', end), out: no };
    }),
  );
}

function forInLoop(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const since = node.startIndex;
  return loop(ctx, part(ctx, node, 'right', at), { labels, since }, (head, frame) => {
    const start = drop(ctx, head, node.childForFieldName('left')!);
    const end = part(ctx, node, 'body', start);
    return { back: join(end, frame.next, since), out: head };
  });
}

function block(ctx: Walk, node: SyntaxNode, at: At): At {
  const around = ctx.scope;
  ctx.scope = { up: around, held: new Map() };
  const after = children(ctx, node, at);
  ctx.scope = around;
  return after;
}

/** The clauses of a `switch`, what each starts with (undefined for `default`), and what no `case` takes. */
function casesOf(
  ctx: Walk,
  node: SyntaxNode,
  at: At,
): { readonly cases: readonly (readonly [SyntaxNode, At])[]; readonly unmatched: At } {
  const value = node.childForFieldName('value')!;
  const isTrue = bare(value).type === 'true';
  let unmatched = readerOf(value)(ctx, value, at);
  const clauses = node
    .childForFieldName('body')!
    .namedChildren.filter((child) => child.type !== 'comment');
  const cases = clauses.map((clause): readonly [SyntaxNode, At] => {
    const of = clause.childForFieldName('value');
    if (of === null) return [clause, undefined];
    if (!isTrue) return [clause, (unmatched = readerOf(of)(ctx, of, unmatched))];
    const { yes, no } = test(ctx, of, unmatched);
    unmatched = no;
    return [clause, yes];
  });
  return { cases, unmatched };
}

function switchBody(ctx: Walk, node: SyntaxNode, at: At): At {
  const since = node.startIndex;
  const { cases, unmatched } = casesOf(ctx, node, at);
  let end: At;
  let hasDefault = false;
  for (const [clause, entry] of cases) {
    const of = clause.childForFieldName('value');
    hasDefault ||= of === null;
    const statements = clause.namedChildren.filter((c) => c.startIndex !== of?.startIndex);
    end = all(ctx, statements, join(end, of === null ? unmatched : entry, since));
  }
  // The cases may be all there are: only the type of the value tells.
  return hasDefault ? end : join(end, unmatched && { ...unmatched, last: since }, since);
}

function switchStatement(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const frame: Frame = { kind: 'switch', labels, since: node.startIndex };
  const around = ctx.scope;
  ctx.scope = { up: around, held: new Map() };
  ctx.frames.push(frame);
  const end = switchBody(ctx, node, at);
  ctx.frames.pop();
  ctx.scope = around;
  return join(end, frame.out, frame.since);
}

function tryStatement(ctx: Walk, node: SyntaxNode, at: At): At {
  const handler = node.childForFieldName('handler');
  const finalizer = node.childForFieldName('finalizer');
  const { thrown, tryStart } = ctx;
  ctx.thrown = at;
  ctx.tryStart = node.startIndex;
  let end = part(ctx, node, 'body', at);
  if (handler !== null) end = join(end, readerOf(handler)(ctx, handler, ctx.thrown), ctx.tryStart);
  const raised = ctx.thrown;
  ctx.tryStart = tryStart;
  ctx.thrown = join(thrown, raised, tryStart);
  if (finalizer === null) return end;
  const after = end && readerOf(finalizer)(ctx, finalizer, end);
  readerOf(finalizer)(ctx, finalizer, join(end, raised, node.startIndex));
  return after;
}

function labeled(ctx: Walk, node: SyntaxNode, at: At, labels: readonly string[] = []): At {
  const own = [...labels, node.childForFieldName('label')!.text];
  const inner = node.childForFieldName('body')!;
  if (JUMP_TARGET.test(inner.type)) return readerOf(inner)(ctx, inner, at, own);
  const frame: Frame = { kind: 'block', labels: own, since: node.startIndex };
  return framed(ctx, frame, () => readerOf(inner)(ctx, inner, at, own));
}

function jump(ctx: Walk, node: SyntaxNode, at: At): At {
  const label = node.childForFieldName('label')?.text;
  const isBreak = node.type === 'break_statement';
  const to = ctx.frames.findLast(({ kind, labels: own }) =>
    label === undefined ? kind === 'loop' || (isBreak && kind === 'switch') : own.includes(label),
  );
  if (to !== undefined && isBreak) to.out = join(to.out, at, to.since);
  else if (to !== undefined) to.next = join(to.next, at, to.since);
  return undefined;
}

function returnStatement(ctx: Walk, node: SyntaxNode, at: At): At {
  const { returns } = ctx;
  ctx.returns = join(returns, children(ctx, node, at), ctx.bodyStart);
  return undefined;
}

function throwStatement(ctx: Walk, node: SyntaxNode, at: At): At {
  children(ctx, node, at);
  return undefined;
}

/** The reader of each kind of node but a function; any other kind is `children`'s. */
const READERS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    ERROR: skip,
    type_annotation: skip,
    class_body: classBody,
    member_expression: memberAccess,
    call_expression: callExpression,
    lexical_declaration: declaration,
    variable_declaration: declaration,
    expression_statement: commaParts,
    sequence_expression: commaParts,
    binary_expression: binary,
    ternary_expression: branches,
    if_statement: branches,
    assignment_expression: assignment,
    augmented_assignment_expression: assignment,
    unary_expression: unary,
    while_statement: whileLoop,
    do_statement: doLoop,
    for_statement: forLoop,
    for_in_statement: forInLoop,
    statement_block: block,
    switch_statement: switchStatement,
    try_statement: tryStatement,
    labeled_statement: labeled,
    break_statement: jump,
    continue_statement: jump,
    return_statement: returnStatement,
    throw_statement: throwStatement,
  }),
);

/** A function, for `narrowingOf` to read last. */
function readLater(ctx: Walk, node: SyntaxNode, at: At): At {
  const from = ctx.scope;
  ctx.later.set(spanKey(node), () => scoped(ctx, from, () => body(ctx, node.namedChildren, START)));
  return at;
}

const readerOf = (node: SyntaxNode): Reader =>
  FUNCTION.has(node.type) ? readLater : (READERS.get(node.type) ?? children);

/** The TESTS that hold at each member access of the tree, by `spanKey`; one with none is left out. */
export function narrowingOf(root: SyntaxNode): ReadonlyMap<string, Tests> {
  const ctx: Walk = {
    found: new Map(),
    later: new Map(),
    frames: [],
    returns: undefined,
    bodyStart: 0,
    thrown: undefined,
    tryStart: 0,
    scope: { held: new Map() },
  };
  readerOf(root)(ctx, root, START);
  for (const read of ctx.later.values()) read();
  return ctx.found;
}
