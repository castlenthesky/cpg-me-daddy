// What an expression of a JavaScript file may hold (javascript-receivers.ts, VALUES).

import type { SyntaxNode } from '../contract';
import { isFunctionValue, isNotCallable, isNullish, propertyOf, unwrap } from '../class-this';
import { boundTo } from '../object-shapes';
import { literalBuiltin } from '../typescript-receivers';
import { isNamePath } from '../view-names';
import {
  ANY,
  at,
  bindingKey,
  bindingsOf,
  functionOf,
  type Held,
  nameKey,
  PLAIN,
  type Reading,
  type Self,
  staticKey,
  union,
  UNKNOWN,
  variableOf,
} from './reading';

type Value = (ctx: Reading, node: SyntaxNode, self?: Self) => Held;

function classOf(ctx: Reading, node: SyntaxNode | null): Held {
  const name = node === null ? '' : unwrap(node).text;
  const [head = '', ...rest] = name.split('.');
  const scope = ctx.scopes.binding(head);
  const by = bindingKey(ctx, head);
  const named = by === undefined ? {} : { by };
  if (scope === undefined || scope.node === ctx.root) {
    // `/` and `~` are in the name of a class expression (class-expressions.ts).
    const isName = isNamePath(name) || /^[\w$/~]+(?:\.[\w$]+)?$/.test(name);
    return isName ? [{ type: name, ...named, path: [] }] : UNKNOWN;
  }
  const [binding, extra] = scope.bindings?.get(head) ?? [];
  const entry =
    binding !== undefined && extra === undefined && rest.length === 0
      ? ctx.classes.get(at(binding.nameNode))
      : undefined;
  return entry?.type === undefined ? UNKNOWN : [{ type: entry.type, ...named, path: [] }];
}

/** Bindings that give a name one class or function. */
const NAMED = /^(?:class|fnexpr|function|const-fn)$/;

/** What the binding of `name` gives it by itself. */
function boundAs(ctx: Reading, name: string): Held {
  const bindings = bindingsOf(ctx, name);
  const param = ctx.params.get(bindings[0]?.nameNode.startIndex ?? -1);
  const by = bindingKey(ctx, name);
  if (param !== undefined && by !== undefined) return [{ ...param, by }];
  const isPlain = bindings.every(({ kind }) => NAMED.test(kind));
  if (!isPlain || (bindings.length === 0 && ctx.file.imports.has(name))) return UNKNOWN;
  const key = nameKey(ctx, name);
  const [binding] = bindings;
  const start = binding === undefined ? '' : at(binding.nameNode);
  const isOfFile = ctx.scopes.binding(name)?.node === ctx.root;
  const cls = ctx.classNames.get(start);
  const symbol = cls ?? (isOfFile ? ctx.file.named.get(start) : '');
  // A class has a name of its own in its body, for the same object (ECMA-262 15.7.14).
  const is = cls === undefined ? key : staticKey(cls);
  if (symbol !== undefined) ctx.symbols.set(is, symbol);
  return [{ is, path: [] }];
}

function heldByName(ctx: Reading, name: string): Held {
  const key = nameKey(ctx, name);
  const own: Held = [{ key, path: [] }];
  if (bindingsOf(ctx, name).some(({ kind }) => kind === 'const-fn')) return boundAs(ctx, name);
  if (variableOf(ctx, name) !== undefined) return own;
  if (!ctx.writes.has(key)) ctx.writes.set(key, []);
  return union(boundAs(ctx, name), own);
}

/** The start of `node`, which makes an object in the function around it. */
function madeHere(ctx: Reading, { startIndex }: SyntaxNode): number {
  const by = functionOf(ctx)?.node.startIndex;
  if (by !== undefined) ctx.madeIn.set(startIndex, by);
  return startIndex;
}

const ofNew: Value = (ctx, node) => {
  const maker = node.childForFieldName('constructor');
  const [binding] = maker === null ? [] : bindingsOf(ctx, unwrap(maker).text);
  const cls = binding === undefined ? undefined : ctx.classNames.get(at(binding.nameNode));
  ctx.news.set(node.startIndex, cls ?? '');
  const held = classOf(ctx, maker).map((origin) => ({ ...origin, made: madeHere(ctx, node) }));
  for (const one of held) {
    if (one.type !== undefined) ctx.makers.set(node.startIndex, { ...one, type: one.type });
  }
  return held;
};

const ofAssignment: Value = (ctx, node, self) => heldBy(ctx, node.childForFieldName('right'), self);

/** `Object.create(E)`, which makes an object that has what E does. */
export const isCreate = (node: SyntaxNode): boolean =>
  node.childForFieldName('function')?.text === 'Object.create';

const ofCall: Value = (ctx, node, self) => {
  // Each gives back the object it is given.
  const isSame = /^Object\.(?:assign|freeze|seal)$/.test(
    node.childForFieldName('function')?.text ?? '',
  );
  const args = node.childForFieldName('arguments')?.namedChildren ?? [];
  if (isSame) return heldBy(ctx, args[0] ?? null, self);
  if (isCreate(node)) return [{ made: madeHere(ctx, node), path: [] }];
  const bound = boundTo(node);
  if (bound === undefined) return UNKNOWN;
  return heldBy(ctx, bound, self).map((origin) => ({ ...origin, isBound: true }));
};

const ofTernary: Value = (ctx, node, self) =>
  union(
    heldBy(ctx, node.childForFieldName('consequence'), self),
    heldBy(ctx, node.childForFieldName('alternative'), self),
  );

/** `a || b`, `a ?? b`, `a && b`, and what `a ||= b` and the like store. */
const ofBinary: Value = (ctx, node, self) => {
  const operator = node.childForFieldName('operator')?.text ?? '';
  if (!/^(?:\|\||&&|\?\?)=?$/.test(operator)) return UNKNOWN;
  // `a && b` may be an a that is null, false and the like.
  const left = operator.startsWith('&&')
    ? UNKNOWN
    : heldBy(ctx, node.childForFieldName('left'), self);
  return union(left, heldBy(ctx, node.childForFieldName('right'), self));
};

/** `a, b` is b. */
const ofSequence: Value = (ctx, node, self) =>
  heldBy(ctx, node.namedChildren.findLast(({ type }) => type !== 'comment') ?? null, self);

/** What it waits for, or what that gives when it is a promise. */
const ofAwait: Value = (ctx, node, self) =>
  union(
    UNKNOWN,
    heldBy(ctx, node.namedChildren.find(({ type }) => type !== 'comment') ?? null, self),
  );

const ofName: Value = (ctx, node) => heldByName(ctx, node.text);

/** `this`, where it is `self`. */
export function ofSelf(self: Self): Held {
  if (self?.type !== undefined) return [{ type: self.type, is: self.fqn, path: [], open: true }];
  return [{ path: [], isUnknown: true, ...(self ? { is: self.fqn } : { isThis: true }) }];
}

/** In a class's static code, that class, one that extends it, or what the function is called on. */
const ofThis: Value = ({ staticOf, home }, _node, self) => {
  if (self === undefined) return ofSelf(self).map((origin) => ({ ...origin, home }));
  return self !== null || staticOf === undefined
    ? ofSelf(self)
    : union(ofSelf(self), [{ is: staticOf, path: [], open: true }]);
};

/** What the objects of `held` have under `name`. */
export const fieldOf = (held: Held, name: string): Held =>
  held.map((origin) => ({ ...origin, path: [...origin.path, name] }));

const ofMember: Value = (ctx, node, self) => {
  const property = propertyOf(node);
  if (property === undefined) return UNKNOWN;
  const { object, name = ANY } = property;
  const isModule = object.type === 'identifier' && object.text === 'module';
  if (isModule && name === 'exports' && bindingsOf(ctx, 'module').length === 0) {
    return [{ path: [], isModule: true }];
  }
  return fieldOf(heldBy(ctx, object, self), name);
};

/** `o[k]` and `o['f']`: some property of o; no answer is given through one. */
const ofElement: Value = (ctx, node, self) => union(UNKNOWN, ofMember(ctx, node, self));

const unknown: Value = () => UNKNOWN;

/** What each kind of expression holds, one that is no literal or function; any other kind is `unknown`. */
const VALUES: ReadonlyMap<string, Value> = new Map(
  Object.entries<Value>({
    new_expression: ofNew,
    assignment_expression: ofAssignment,
    augmented_assignment_expression: ofBinary,
    sequence_expression: ofSequence,
    await_expression: ofAwait,
    call_expression: ofCall,
    ternary_expression: ofTernary,
    binary_expression: ofBinary,
    identifier: ofName,
    shorthand_property_identifier: ofName,
    this: ofThis,
    member_expression: ofMember,
    subscript_expression: ofElement,
  }),
);

export function ofFunction(ctx: Reading, node: SyntaxNode): Held {
  if (!ctx.functions.has(node.startIndex)) ctx.functions.set(node.startIndex, node);
  return [{ made: node.startIndex, path: [] }];
}

export function heldBy(ctx: Reading, raw: SyntaxNode | null, self?: Self): Held {
  if (raw === null) return UNKNOWN;
  const node = unwrap(raw);
  if (isNullish(node)) return [];
  const ofLiteral = node.type === 'object' ? ctx.file.objectAt.get(node.startIndex) : undefined;
  if (ofLiteral !== undefined) return [{ type: ofLiteral, path: [] }];
  const nested = ctx.file.nestedAt.get(node.startIndex);
  if (nested !== undefined) return [{ is: nested, path: [] }];
  if (node.type === 'object') return [{ made: madeHere(ctx, node), path: [] }];
  const builtin = literalBuiltin(node);
  if (builtin === 'Array') return [{ builtin, made: madeHere(ctx, node), path: [] }];
  if (builtin !== undefined) return [{ builtin, path: [] }];
  if (isFunctionValue(node)) return ofFunction(ctx, node);
  if (isNotCallable(node)) return PLAIN;
  return (VALUES.get(node.type) ?? unknown)(ctx, node, self);
}
