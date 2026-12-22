// REAL (loop 13, sprint 13P; TypeScript, TSX and JavaScript): the OBJECTS of a file (assigned-functions.ts) a
// function of which is HANDED ON, so that the `this` in it may be any object. Read from the syntax tree alone,
// and only in a file that asks (ELSEWHERE's `type`).
//
// A function is HANDED ON when the file reads it other than
// - to call it on what holds it (`o.run()`, `o.run.call(o)`), or to write there (`o.run = V`);
// - to store it, as it is, on another OBJECT: an entry of its literal, or a statement `w.run = o.run`. The `this`
//   of such a call is that OBJECT, and its own `*` entries tell of it;
// - where the value goes no further: a condition, an operand of an operator that gives none of its operands, the
//   left side of `&&`, a statement of its own, a type.
// So is every function of an OBJECT used as a value (`f(o)`, `Object.create(o)`, `return this`, `o[k]`), but for an
// export and another name the file reads as that OBJECT (`const p = o`, `const self = this`). A function read from
// another OBJECT is that one's: HANDED ON from where it is stored, it is one of the OBJECT it was read from. Which
// of an OBJECT's functions it is, is not told apart: `*` has one entry for a name.
//
// Another file may do the same with an OBJECT this one exports. That is not read, here or for any OBJECT.

import { finalValue, unwrap } from './class-this';
import type { SyntaxNode } from './contract';
import { type ScopePath, spanKey } from './local-functions';
import { chainOf, type Told } from './object-shapes';

interface Named {
  readonly fqn: string;
}

/** A write on an OBJECT. */
interface Stored {
  readonly place: Named;
  readonly name: string;
  readonly declared?: string | undefined;
  readonly told?: Told;
  /** Where the value stands. */
  readonly source?: number;
}

/** What assigned-functions.ts knows of the file. */
interface Reading<P extends Named> {
  readonly scopes: ScopePath;
  readonly objects: ReadonlySet<string>;
  /** The place an expression stands for, given the `this` around it. */
  readonly placeOf: (node: SyntaxNode, self?: P) => P | undefined;
  /** The SYMBOL of the function declaration a name stands for. */
  readonly functionOf: (name: SyntaxNode) => string | undefined;
  /** The `this` inside a node, given the one around it. */
  readonly thisIn: (node: SyntaxNode, self?: P) => P | undefined;
  /** What a property adds to the SYMBOL of what holds it. */
  readonly segment: (name: string) => string;
}

/** What may read a function off an object. */
const READ = /^(?:(?:shorthand_property_)?identifier|this|(?:member|subscript)_expression)$/;
const TYPES = /^(?:type_(?:annotation|alias_declaration|arguments|query)|interface_declaration)$/;
/** The fields of a node that hand no function on: what it calls, writes, declares, exports or only looks at. */
const USED: ReadonlyMap<string, readonly string[]> = new Map([
  ['call_expression', ['function']],
  ['new_expression', ['constructor']],
  ['assignment_expression', ['left']],
  ['augmented_assignment_expression', ['left']],
  ['for_in_statement', ['left']],
  ['update_expression', ['argument']],
  ['variable_declarator', ['name']],
  ['function_declaration', ['name']],
  ['generator_function_declaration', ['name']],
  ['export_specifier', ['name', 'alias']],
  ['if_statement', ['condition']],
  ['while_statement', ['condition']],
  ['do_statement', ['condition']],
  ['ternary_expression', ['condition']],
  ['unary_expression', ['argument']],
]);

/** The function an OBJECT has under a name. */
const keyOf = (fqn: string, name: string): string => `${fqn}\n${name}`;
/** The properties of a function that run it with another `this`. */
const CALLS = /^(?:call|apply|bind)$/;

/** Whether a function of the OBJECT `fqn` is HANDED ON. */
export function handedOn<P extends Named>(
  root: SyntaxNode,
  writes: readonly Stored[],
  { scopes, objects, placeOf, functionOf, thisIn, segment }: Reading<P>,
): (fqn: string) => boolean {
  /** The OBJECTS used as values. */
  const values = new Set<string>();
  /** The functions HANDED ON: a declared one by its SYMBOL, any other by its OBJECT and name. */
  const taken = new Set<string>();
  const sources = new Set(writes.map(({ source }) => source));
  /** The expressions that hand nothing on, and the objects of the property chains read. */
  const inUse = new Set<string>();
  /** `o.run.call` and the like, where the `this` it is given is o. */
  const kept = new Set<string>();
  const use = (node: SyntaxNode | null | undefined): void => {
    if (node !== null && node !== undefined) inUse.add(spanKey(unwrap(node)));
  };
  /** The innermost OBJECT that `steps` lead to from `outer`, and the steps after it. */
  const innermost = (outer: string, steps: readonly string[]) => {
    let fqn = outer;
    let at = 0;
    for (const step of steps) {
      if (!objects.has(fqn + segment(step))) break;
      fqn += segment(step);
      at++;
    }
    return { fqn, rest: steps.slice(at) };
  };

  const noteUsed = (node: SyntaxNode, self?: P): void => {
    for (const field of USED.get(node.type) ?? []) use(node.childForFieldName(field));
    switch (node.type) {
      case 'export_statement':
      case 'expression_statement':
        node.namedChildren.forEach(use);
        break;
      case 'call_expression': {
        const callee = node.childForFieldName('function');
        const chain = callee === null ? undefined : chainOf(callee);
        const holder = chain === undefined ? undefined : placeOf(chain.head, self);
        const [given] = node.childForFieldName('arguments')?.namedChildren ?? [];
        if (callee === null || chain === undefined || !holder || given === undefined) break;
        const { fqn, rest } = innermost(holder.fqn, chain.path);
        const [, step, more] = rest;
        const isRun = step !== undefined && more === undefined && CALLS.test(step);
        if (!isRun || placeOf(unwrap(given), self)?.fqn !== fqn) break;
        use(given);
        kept.add(spanKey(callee));
        break;
      }
      case 'binary_expression': {
        const operator = node.childForFieldName('operator')?.text ?? '';
        if (!/^(?:\|\||\?\?)$/.test(operator)) use(node.childForFieldName('left'));
        if (!/^(?:\|\||\?\?|&&)$/.test(operator)) use(node.childForFieldName('right'));
        break;
      }
      case 'variable_declarator': {
        const value = node.childForFieldName('value');
        const name = node.childForFieldName('name');
        const same = value === null ? undefined : placeOf(unwrap(value), self)?.fqn;
        if (name !== null && same !== undefined && placeOf(name, self)?.fqn === same) use(value);
        break;
      }
      case 'assignment_expression': {
        const left = node.childForFieldName('left');
        const right = node.childForFieldName('right');
        if (left === null || right === null) break;
        if (/^(?:module\.)?exports\b/.test(left.text)) {
          use(right);
          const value = unwrap(right);
          for (const child of value.type === 'object' ? value.namedChildren : []) {
            const given = child.childForFieldName('value') ?? child;
            if (given.type.endsWith('identifier')) use(given);
          }
        } else if (!inUse.has(spanKey(node))) {
          // What the assignment gives goes on from here.
          sources.delete(finalValue(right).startIndex);
          const place = placeOf(unwrap(left), self);
          if (place !== undefined) values.add(place.fqn);
        }
        break;
      }
      default:
    }
  };
  const noteRead = (node: SyntaxNode, self?: P): void => {
    const chain = READ.test(node.type) ? chainOf(node) : undefined;
    const isUsed = inUse.has(spanKey(node));
    if (chain === undefined) return;
    for (let part = node.childForFieldName('object'); part !== null;) {
      use(part);
      part = unwrap(part).childForFieldName('object');
    }
    const { head, path } = chain;
    const place = placeOf(head, self);
    const isStored = sources.has(node.startIndex);
    const isRun = (step: string): boolean => CALLS.test(step) && !kept.has(spanKey(node));
    if (place === undefined || !objects.has(place.fqn)) {
      const [step] = path;
      const declared = head.type.endsWith('identifier') ? functionOf(head) : undefined;
      const isTaken = step === undefined ? !isUsed && !isStored : isRun(step);
      if (declared !== undefined && isTaken) taken.add(declared);
      return;
    }
    const { fqn, rest } = innermost(place.fqn, path);
    const [name, step] = rest;
    if (name === undefined) {
      if (!isUsed) values.add(fqn);
    } else if (step === undefined ? !isUsed && !isStored : isRun(step)) {
      taken.add(keyOf(fqn, name));
    }
  };
  const walk = (node: SyntaxNode, self?: P): void => {
    if (TYPES.test(node.type)) return;
    noteUsed(node, self);
    noteRead(node, self);
    const depth = scopes.enter(node);
    const inner = thisIn(node, self);
    for (const child of node.namedChildren) walk(child, inner);
    scopes.path.length = depth;
  };
  walk(root);

  const isValue = (fqn: string): boolean => [...values].some((outer) => fqn.startsWith(outer));
  const stored = writes.map(({ place: { fqn }, name, declared, told }) => {
    const from = told?.type === undefined ? undefined : innermost(told.type, told.path ?? []);
    const [step, more] = from?.rest ?? [];
    const isRead = from !== undefined && step !== undefined && more === undefined;
    const read = isRead ? keyOf(from.fqn, step) : undefined;
    return { fqn, own: keyOf(fqn, name), read, declared, isOut: isValue(fqn) };
  });
  const handed = new Set<string>();
  for (let size = -1; size !== taken.size;) {
    size = taken.size;
    for (const { fqn, own, read, declared = own, isOut } of stored) {
      if (!isOut && !taken.has(own) && !taken.has(declared)) continue;
      // A function read from another OBJECT is that one's, and so is the `this` its sites are read with.
      if (read === undefined) handed.add(fqn);
      taken.add(read ?? declared);
    }
  }
  return (fqn) => handed.has(fqn);
}
