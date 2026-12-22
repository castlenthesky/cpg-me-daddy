// What an expression of a JavaScript file may hold (javascript-receivers.ts, VALUES).

import type { SyntaxNode } from '../contract';
import { isFunctionValue, isNotCallable, isNullish, propertyOf, unwrap } from '../class-this';
import { boundTo } from '../object-shapes';
import { literalBuiltin } from '../typescript-receivers';
import {
  at,
  bindingKey,
  bindingsOf,
  type Held,
  nameKey,
  PLAIN,
  type Reading,
  type Self,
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
    return /^[\w$]+(?:\.[\w$]+)?$/.test(name) ? [{ type: name, ...named, path: [] }] : UNKNOWN;
  }
  const [binding, extra] = scope.bindings?.get(head) ?? [];
  const entry =
    binding !== undefined && extra === undefined && rest.length === 0
      ? ctx.classes.get(at(binding.nameNode))
      : undefined;
  return entry?.type === undefined ? UNKNOWN : [{ type: entry.type, ...named, path: [] }];
}

/** What the binding of `name` gives it by itself. */
function boundAs(ctx: Reading, name: string): Held {
  const bindings = bindingsOf(ctx, name);
  const param = ctx.params.get(bindings[0]?.nameNode.startIndex ?? -1);
  const by = bindingKey(ctx, name);
  if (param !== undefined && by !== undefined) return [{ ...param, by }];
  const isPlain = bindings.every(({ kind }) => /^(?:class|fnexpr|function)$/.test(kind));
  return isPlain ? PLAIN : UNKNOWN;
}

function heldByName(ctx: Reading, name: string): Held {
  const key = nameKey(ctx, name);
  const own: Held = [{ key, path: [] }];
  if (variableOf(ctx, name) !== undefined) return own;
  if (!ctx.writes.has(key)) ctx.writes.set(key, []);
  return union(boundAs(ctx, name), own);
}

const ofNew: Value = (ctx, node) =>
  classOf(ctx, node.childForFieldName('constructor')).map((origin) => ({
    ...origin,
    made: node.startIndex,
  }));

const ofAssignment: Value = (ctx, node, self) => heldBy(ctx, node.childForFieldName('right'), self);

const ofCall: Value = (ctx, node, self) => {
  // Each gives back the object it is given.
  const isSame = /^Object\.(?:assign|freeze|seal)$/.test(
    node.childForFieldName('function')?.text ?? '',
  );
  const args = node.childForFieldName('arguments')?.namedChildren ?? [];
  return heldBy(ctx, (isSame ? args[0] : boundTo(node)) ?? null, self);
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

const ofThis: Value = (_ctx, _node, self) =>
  self?.type === undefined ? UNKNOWN : [{ type: self.type, path: [], open: true }];

const ofMember: Value = (ctx, node, self) => {
  const { object, name } = propertyOf(node) ?? { object: node, name: undefined };
  const isModule = object.type === 'identifier' && object.text === 'module';
  if (isModule && name === 'exports' && bindingsOf(ctx, 'module').length === 0) return PLAIN;
  return name === undefined
    ? UNKNOWN
    : heldBy(ctx, object, self).map((origin) => ({ ...origin, path: [...origin.path, name] }));
};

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
  }),
);

export function heldBy(ctx: Reading, raw: SyntaxNode | null, self?: Self): Held {
  if (raw === null) return UNKNOWN;
  const node = unwrap(raw);
  if (isNullish(node)) return [];
  const ofLiteral = node.type === 'object' ? ctx.file.objectAt.get(node.startIndex) : undefined;
  if (ofLiteral !== undefined) return [{ type: ofLiteral, path: [] }];
  const builtin = literalBuiltin(node);
  if (builtin !== undefined) return [{ builtin, path: [] }];
  if (isNotCallable(node) || isFunctionValue(node)) return PLAIN;
  return (VALUES.get(node.type) ?? unknown)(ctx, node, self);
}
