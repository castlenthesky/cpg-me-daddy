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
  if (typeof key === 'string') tests.push([key, [`.${to.childForFieldName('property')!.text}`]]);
  return tests;
};

/** The TESTS that hold at each member access of the tree, by `spanKey`; one with none is left out. */
export function narrowingOf(root: SyntaxNode): ReadonlyMap<string, Tests> {
  const found = new Map<string, Tests>();
  let frames: Frame[] = [];
  let returns: At;
  let bodyStart = 0;
  /** What a `catch` may start with: the start of its `try`, and each assignment in it. */
  let thrown: At;
  let tryStart = 0;
  let scope: Scope = { held: new Map() };
  /** The functions, each read last: a `const` declared after one is in its scope too. */
  const later = new Map<string, () => void>();

  const all = (nodes: readonly SyntaxNode[], at: At): At => {
    let after = at;
    for (const node of nodes) after = run(node, after);
    return after;
  };
  const scoped = (from: Scope, read: () => At): At => {
    const around = scope;
    scope = { up: from, held: new Map() };
    const after = read();
    scope = around;
    return after;
  };
  const part = (node: SyntaxNode, field: string, at: At): At => {
    const child = node.childForFieldName(field);
    return child === null ? at : run(child, at);
  };

  /** `target` is assigned: no test of it, or of what is read from it, holds any more. */
  const drop = (at: At, target: SyntaxNode): At => {
    const left = bare(target);
    if (PATTERN.test(left.type)) {
      const isDefaulted = left.type.includes('assignment');
      return left.namedChildren.slice(0, isDefaulted ? 1 : undefined).reduce<At>(drop, at);
    }
    const key = dottedKey(left);
    if (at === undefined || key === undefined) return at;
    const kept = [...at.tests].filter(([k]) => k !== key && !k.startsWith(`${key}.`));
    const after = { ...at, tests: new Map(kept) };
    thrown = join(thrown, after, tryStart);
    return after;
  };

  /** What `after` holds that `before` does not. */
  const gained = (before: At, after: At): [string, string[]][] =>
    [...(after?.tests ?? [])].flatMap(([key, held]) => {
      const more = [...held].filter((one) => before?.tests.get(key)?.has(one) !== true);
      return more.length === 0 ? [] : [[key, more]];
    });

  /** `node` as a condition. `applied`: the call whose callee the grammar reads as `node` (`!isS<T>(x)`). */
  const test = (node: SyntaxNode, at: At, applied?: SyntaxNode): Split => {
    const op = node.childForFieldName('operator')?.text;
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    const inner = bare(node);
    if (inner !== node) return test(inner, at, applied);
    if (node.type === 'unary_expression' && op === '!') {
      const { yes, no } = test(node.childForFieldName('argument')!, at, applied);
      return { yes: no, no: yes };
    }
    if (node.type === 'binary_expression' && left !== null && right !== null) {
      if (op === '&&' || op === '||') {
        const first = test(left, at);
        const second = test(right, op === '&&' ? first.yes : first.no, applied);
        return op === '&&'
          ? { yes: second.yes, no: join(first.no, second.no, node.startIndex) }
          : { yes: join(first.yes, second.yes, node.startIndex), no: second.no };
      }
      const key = op === 'instanceof' ? testedKey(left) : undefined;
      if (key !== undefined) {
        const no = all([left, right], at);
        const type = bare(right);
        const name = type.type === 'identifier' ? type.text : '';
        return { yes: add(no, [[key, [INSTANCE_OF + name]]]), no };
      }
      const isBoolean = (side: SyntaxNode): boolean => /^(?:true|false)$/.test(bare(side).type);
      const [value, other] = isBoolean(left) ? [left, right] : [right, left];
      if (op !== undefined && /^[!=]==?$/.test(op) && isBoolean(value)) {
        const { yes, no } = test(other, at);
        const isSameWay = (bare(value).type === 'true') === op.startsWith('=');
        return isSameWay ? { yes, no } : { yes: no, no: yes };
      }
    }
    const callee = node.type === 'call_expression' ? node.childForFieldName('function') : null;
    if (callee !== null && /^(?:unary|binary)_expression$/.test(callee.type)) {
      return test(callee, at, node);
    }
    if (applied !== undefined) {
      const no = part(applied, 'arguments', run(node, at));
      return { yes: add(no, callTests(node, applied)), no };
    }
    const after = run(node, at);
    if (callee !== null) return { yes: add(after, callTests(callee, node)), no: after };
    if (node.type === 'assignment_expression' && right !== null) {
      return { yes: add(after, gained(at, test(right, at).yes)), no: after };
    }
    if (node.type === 'sequence_expression') {
      const last = node.namedChildren.findLast((child) => child.type !== 'comment');
      return last === undefined ? { yes: after, no: after } : test(last, after);
    }
    if (node.type === 'true') return { yes: after, no: undefined };
    if (node.type === 'false') return { yes: undefined, no: after };
    let from: Scope | undefined = node.type === 'identifier' ? scope : undefined;
    while (from !== undefined && !from.held.has(node.text)) from = from.up;
    const held = from?.held.get(node.text);
    return { yes: add(after, held?.yes ?? []), no: add(after, held?.no ?? []) };
  };

  /** The code of a function: its jumps stay inside it. `isInline`: what it assigns, the code around it sees. */
  const body = (nodes: readonly SyntaxNode[], start: At, isInline = false): At => {
    const around = { frames, returns, thrown, bodyStart };
    frames = [];
    returns = undefined;
    bodyStart = nodes[0]?.startIndex ?? 0;
    if (!isInline) thrown = undefined;
    const end = join(
      scoped(scope, () => all(nodes, start)),
      returns,
      bodyStart,
    );
    ({ frames, returns, bodyStart } = around);
    if (!isInline) ({ thrown } = around);
    return end;
  };

  /** `node` as a statement, or as a part of a comma: a call to a dotted name may be an assertion. */
  const called = (node: SyntaxNode, at: At): At => {
    const callee = node.type === 'call_expression' ? node.childForFieldName('function') : null;
    const isDotted =
      callee !== null && (dottedKey(callee) !== undefined || callee.text.startsWith('super.'));
    if (!isDotted) return run(node, at);
    let after = run(callee, at);
    const held = argumentTests(node);
    for (const arg of node.childForFieldName('arguments')?.namedChildren ?? []) {
      const { yes, no } = test(arg, after);
      held.push(...gained(after, yes));
      after = join(yes, no, arg.startIndex);
    }
    after = add(after, held);
    return after && { ...after, last: node.startIndex };
  };

  const framed = (frame: Frame, inside: () => At): At => {
    frames.push(frame);
    const end = inside();
    frames.pop();
    return join(end, frame.out, frame.since);
  };

  /** `round` runs the loop once from `head`: what it goes round with, and what it ends with. */
  const loop = (
    entry: At,
    labels: readonly string[],
    since: number,
    round: (head: At, frame: Frame) => { readonly back: At; readonly out: At },
  ): At => {
    for (let head = entry; ;) {
      const frame: Frame = { kind: 'loop', labels, since };
      const start = head;
      let back: At;
      const end = framed(frame, () => {
        const ends = round(start, frame);
        ({ back } = ends);
        return ends.out;
      });
      head = join(start, back, since);
      if (isSame(start, head)) return end;
    }
  };

  /** What holds after `node`, given what holds before it. */
  const run = (node: SyntaxNode, at: At, labels: readonly string[] = []): At => {
    if (FUNCTION.has(node.type)) {
      const from = scope;
      later.set(spanKey(node), () => scoped(from, () => body(node.namedChildren, START)));
      return at;
    }
    switch (node.type) {
      case 'ERROR':
      case 'type_annotation':
        return at;
      case 'class_body':
        for (const member of node.namedChildren) body([member], START);
        return at;
      case 'member_expression':
        if (at !== undefined && at.tests.size > 0) found.set(spanKey(node), at.tests);
        else if (found.size > 0) found.delete(spanKey(node));
        return part(node, 'object', at);
      case 'call_expression': {
        const callee = bare(node.childForFieldName('function')!);
        const isInline = /^(?:arrow_function|function_expression)$/.test(callee.type);
        if (!isInline || /^async\b/.test(callee.text)) {
          return all(node.namedChildren, at);
        }
        return body(callee.namedChildren, part(node, 'arguments', at), true);
      }
      case 'lexical_declaration':
      case 'variable_declaration': {
        const isConst = node.childForFieldName('kind')?.text === 'const';
        return node.namedChildren.reduce<At>((before, declarator) => {
          const name = declarator.childForFieldName('name')?.text ?? '';
          const value = declarator.childForFieldName('value');
          const isHeld = isConst && declarator.childForFieldName('type') === null;
          const around = thrown;
          // What the value tests by itself, whatever holds here.
          const own = isHeld && value !== null ? test(value, START) : undefined;
          thrown = around;
          const hold = (after: At): More =>
            gained(START, after).map(([key, tests]) => [
              key,
              tests.map((one) => HELD + one.replace(HELD, '')),
            ]);
          scope.held.set(name, { yes: hold(own?.yes), no: hold(own?.no) });
          if (value === null) return before;
          const { yes, no } = test(value, before);
          return join(yes, no, declarator.startIndex);
        }, at);
      }
      case 'expression_statement':
      case 'sequence_expression':
        return node.namedChildren.reduce<At>((before, child) => called(child, before), at);
      case 'binary_expression': {
        const isLogical = /^(?:&&|\|\|)$/.test(node.childForFieldName('operator')?.text ?? '');
        if (!isLogical) return all(node.namedChildren, at);
        const { yes, no } = test(node, at);
        return join(yes, no, node.startIndex);
      }
      case 'ternary_expression': {
        const { yes, no } = test(node.childForFieldName('condition')!, at);
        return join(part(node, 'consequence', yes), part(node, 'alternative', no), node.startIndex);
      }
      case 'assignment_expression':
      case 'augmented_assignment_expression': {
        const after = all(node.namedChildren, at);
        // `+=` and the like (and `++`) keep the type.
        const isKept = /^[^?&|]+=$/.test(node.childForFieldName('operator')?.text ?? '');
        return isKept ? after : drop(after, node.childForFieldName('left')!);
      }
      case 'unary_expression': {
        const isDelete = node.childForFieldName('operator')?.text === 'delete';
        const after = all(node.namedChildren, at);
        return isDelete ? drop(after, node.childForFieldName('argument')!) : after;
      }
      case 'if_statement': {
        const { yes, no } = test(node.childForFieldName('condition')!, at);
        return join(part(node, 'consequence', yes), part(node, 'alternative', no), node.startIndex);
      }
      case 'while_statement':
        return loop(at, labels, node.startIndex, (head, frame) => {
          const { yes, no } = test(node.childForFieldName('condition')!, head);
          return { back: join(part(node, 'body', yes), frame.next, node.startIndex), out: no };
        });
      case 'do_statement':
        return loop(at, labels, node.startIndex, (head, frame) => {
          const end = part(node, 'body', head);
          const { yes, no } = test(
            node.childForFieldName('condition')!,
            join(end, frame.next, node.startIndex),
          );
          return { back: yes, out: no };
        });
      case 'statement_block':
        return scoped(scope, () => all(node.namedChildren, at));
      case 'for_statement':
        return scoped(scope, () =>
          loop(part(node, 'initializer', at), labels, node.startIndex, (head, frame) => {
            // The grammar wraps the condition, with its `;`, in a statement of its own.
            const condition = node.childForFieldName('condition');
            const only =
              condition?.type === 'expression_statement' ? firstOf(condition) : condition;
            const isEndless =
              only === null || only === undefined || only.type === 'empty_statement';
            const { yes, no } = isEndless ? { yes: head, no: undefined } : test(only, head);
            const end = join(part(node, 'body', yes), frame.next, node.startIndex);
            return { back: part(node, 'increment', end), out: no };
          }),
        );
      case 'for_in_statement':
        return loop(part(node, 'right', at), labels, node.startIndex, (head, frame) => {
          const end = part(node, 'body', drop(head, node.childForFieldName('left')!));
          return { back: join(end, frame.next, node.startIndex), out: head };
        });
      case 'switch_statement': {
        const value = node.childForFieldName('value')!;
        const isTrue = bare(value).type === 'true';
        const since = node.startIndex;
        const read = (): At => {
          let unmatched = run(value, at);
          const clauses = node
            .childForFieldName('body')!
            .namedChildren.filter((child) => child.type !== 'comment');
          const entries = clauses.map((clause): At => {
            const of = clause.childForFieldName('value');
            if (of === null) return undefined;
            if (!isTrue) return (unmatched = run(of, unmatched));
            const { yes, no } = test(of, unmatched);
            unmatched = no;
            return yes;
          });
          let end: At;
          let hasDefault = false;
          for (const [i, clause] of clauses.entries()) {
            const of = clause.childForFieldName('value');
            hasDefault ||= of === null;
            const statements = clause.namedChildren.filter((c) => c.startIndex !== of?.startIndex);
            end = all(statements, join(end, of === null ? unmatched : entries[i], since));
          }
          // The cases may be all there are: only the type of the value tells.
          return hasDefault ? end : join(end, unmatched && { ...unmatched, last: since }, since);
        };
        return scoped(scope, () => framed({ kind: 'switch', labels, since }, read));
      }
      case 'try_statement': {
        const handler = node.childForFieldName('handler');
        const finalizer = node.childForFieldName('finalizer');
        const around = { thrown, tryStart };
        thrown = at;
        tryStart = node.startIndex;
        let end = part(node, 'body', at);
        if (handler !== null) end = join(end, run(handler, thrown), tryStart);
        const raised = thrown;
        ({ tryStart } = around);
        thrown = join(around.thrown, raised, tryStart);
        if (finalizer === null) return end;
        const after = end && run(finalizer, end);
        run(finalizer, join(end, raised, node.startIndex));
        return after;
      }
      case 'labeled_statement': {
        const own = [...labels, node.childForFieldName('label')!.text];
        const inner = node.childForFieldName('body')!;
        if (JUMP_TARGET.test(inner.type)) return run(inner, at, own);
        return framed({ kind: 'block', labels: own, since: node.startIndex }, () =>
          run(inner, at, own),
        );
      }
      case 'break_statement':
      case 'continue_statement': {
        const label = node.childForFieldName('label')?.text;
        const isBreak = node.type === 'break_statement';
        const to = frames.findLast(({ kind, labels: own }) =>
          label === undefined
            ? kind === 'loop' || (isBreak && kind === 'switch')
            : own.includes(label),
        );
        if (to !== undefined && isBreak) to.out = join(to.out, at, to.since);
        else if (to !== undefined) to.next = join(to.next, at, to.since);
        return undefined;
      }
      case 'return_statement':
        returns = join(returns, all(node.namedChildren, at), bodyStart);
        return undefined;
      case 'throw_statement':
        all(node.namedChildren, at);
        return undefined;
      default:
        return all(node.namedChildren, at);
    }
  };
  run(root, START);
  for (const read of later.values()) read();
  return found;
}
