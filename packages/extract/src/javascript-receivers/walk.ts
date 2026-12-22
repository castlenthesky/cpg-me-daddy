// What a JavaScript file writes, gives and calls, read in one walk (javascript-receivers.ts).

import type { SyntaxNode } from '../contract';
import {
  certainWrites,
  finalValue,
  isClassField,
  propertyOf,
  staticName,
  stringText,
  thisPartsOf,
  unwrap,
} from '../class-this';
import { spanKey } from '../local-functions';
import { chainOf, entriesOf, type Entry, literalOf, type Spelled } from '../object-shapes';
import { heldBy } from './held';
import {
  ANY,
  at,
  bindingKey,
  bindingsOf,
  type ClassEntry,
  type FieldWrite,
  type Held,
  memberKey,
  nameKey,
  objectKey,
  type Reading,
  type Self,
  selfOf,
  union,
  UNKNOWN,
  variableOf,
} from './reading';

type Reader = (ctx: Reading, node: SyntaxNode, self?: Self) => void;

const WRITER =
  /^(?:Object\.(?:assign|definePropert(?:y|ies)|setPrototypeOf)|Reflect\.(?:set|defineProperty|setPrototypeOf))$/;
/** Calls that keep nothing of what they are given. */
const KEEPS_NOTHING = /^(?:Object|Reflect|JSON|console)\./;
const LIST = /^(?:program|statement_block)$/;
/** What a statement of a list always runs: its own assignment, declaration or call. */
const STEP =
  /^(?:expression_statement|(?:lexical|variable)_declaration|variable_declarator|(?:assignment|call)_expression)$/;
/** Nodes that hand what stands right in them to code no rule here follows. */
const GIVES =
  /^(?:return_statement|yield_expression|array|jsx_expression|export_statement|export_specifier)$/;

/** The names a call of a WRITER spells out in what it is given after the object. */
const namesGiven = (args: readonly SyntaxNode[]): readonly Entry[] => {
  const name = stringText(args[0] ?? null);
  return name === undefined ? args.flatMap(entriesOf) : [{ name }];
};

function storeField(ctx: Reading, self: ClassEntry | null, name: string, stored: FieldWrite): void {
  if (self === null) return;
  const own = ctx.fields.get(self.fqn) ?? new Map<string, FieldWrite[]>();
  ctx.fields.set(self.fqn, own.set(name, [...(own.get(name) ?? []), stored]));
}

/** `stored` is written under `name` on what `object` holds. */
function store(
  ctx: Reading,
  object: SyntaxNode,
  name: string,
  stored: FieldWrite,
  self?: Self,
): void {
  const own = selfOf(ctx, object, self);
  if (own !== undefined) {
    storeField(ctx, own, name, stored);
    return;
  }
  if (stored.held.length === 0) return;
  ctx.outside.push({
    ...stored,
    name,
    node: object,
    object: heldBy(ctx, object, self),
    key: objectKey(ctx, object),
    step: ctx.step,
    spelled: spelledAs(ctx, object, self),
  });
}

function spelledAs(ctx: Reading, object: SyntaxNode, self?: Self): Spelled {
  const { head, path } = chainOf(object) ?? { head: object, path: [] };
  const own = selfOf(ctx, head, self);
  if (own) return { path, under: own.fqn };
  if (head.type !== 'identifier') return { path: ['new', ...path] };
  const near = bindingsOf(ctx, head.text)[0]?.nameNode;
  const isLocal = near !== undefined && ctx.scopes.binding(head.text)?.node !== ctx.root;
  return { path: [head.text, ...path], ...(isLocal && { near }) };
}

/** The variable or pattern name `target` is given `held`. */
function writeName(
  ctx: Reading,
  target: SyntaxNode,
  held: Held,
  isDeclared: boolean,
  self?: Self,
): void {
  const name = bindingKey(ctx, target.text);
  if (name !== undefined && (!isDeclared || bindingsOf(ctx, target.text).length > 1)) {
    ctx.rebound.add(name);
  }
  const key = nameKey(ctx, target.text);
  ctx.writes.set(key, union(ctx.writes.get(key) ?? [], held));
  for (const { made } of held) {
    if (made === undefined || ctx.madeAt.has(made)) continue;
    ctx.madeAt.set(made, { node: target, step: ctx.step, spelled: spelledAs(ctx, target, self) });
  }
}

/** `raw`, an assignment's target or (`isDeclared`) a declarator's name, is given `held`. */
function write(
  ctx: Reading,
  raw: SyntaxNode | null,
  held: Held,
  self?: Self,
  {
    isCertain = false,
    isDeclared = false,
    value,
  }: {
    readonly isCertain?: boolean;
    readonly isDeclared?: boolean;
    readonly value?: SyntaxNode;
  } = {},
): void {
  if (raw === null) return;
  const target = unwrap(raw);
  if (target.type === 'identifier' || target.type === 'shorthand_property_identifier_pattern') {
    writeName(ctx, target, held, isDeclared, self);
    return;
  }
  const property = propertyOf(target);
  if (property !== undefined) {
    store(ctx, property.object, property.name ?? ANY, { held, isCertain, value }, self);
    if (value !== undefined && selfOf(ctx, property.object, self) === undefined)
      ctx.keeps.push(held);
    return;
  }
  const { type } = target;
  const inner =
    type === 'pair_pattern' ? 'value' : type.endsWith('assignment_pattern') ? 'left' : '';
  const parts = inner === '' ? target.namedChildren : [target.childForFieldName(inner)];
  for (const part of parts) write(ctx, part, UNKNOWN, self, { isDeclared });
}

/** Notes in `into` what each of `nodes` may hold; a `new` there has no other name. */
function note(ctx: Reading, into: Held[], nodes: readonly SyntaxNode[], self?: Self): void {
  for (const node of nodes.map(unwrap)) {
    if (node.type !== 'new_expression') into.push(heldBy(ctx, node, self));
  }
}

function readCall(ctx: Reading, node: SyntaxNode, self?: Self): void {
  const callee = unwrap(node.childForFieldName('function') ?? node);
  if (callee.type === 'identifier' && callee.text === 'eval') ctx.isOpaque = true;
  const property = callee.childForFieldName('property');
  const object = callee.childForFieldName('object');
  if (property === null || object === null) return;
  const [first, ...args] = (node.childForFieldName('arguments')?.namedChildren ?? []).map(unwrap);
  if (first !== undefined && object.type === 'identifier' && WRITER.test(callee.text)) {
    const isAssign = callee.text === 'Object.assign';
    for (const { name, value: inner, fn } of namesGiven(args)) {
      const value = name !== undefined && isAssign ? (fn?.at ?? inner) : undefined;
      const held = value ? heldBy(ctx, value, self) : UNKNOWN;
      store(
        ctx,
        first,
        name ?? ANY,
        { held, isCertain: false, value: value && finalValue(value) },
        self,
      );
    }
  }
  const index = ctx.sites.get(at(property));
  const receiver = unwrap(object);
  // `this.m()` is class-this.ts's.
  if (index === undefined || receiver.type === 'this' || selfOf(ctx, receiver) !== undefined)
    return;
  ctx.receivers.push({
    index,
    held: heldBy(ctx, receiver, self),
    own: memberKey(ctx, receiver),
    isVariable: receiver.type === 'identifier',
  });
}

const readDeclarator: Reader = (ctx, node, self) => {
  const value = node.childForFieldName('value');
  const name = node.childForFieldName('name');
  write(ctx, name, value === null ? [] : heldBy(ctx, value, self), self, { isDeclared: true });
  const key = name === null ? undefined : variableOf(ctx, name.text);
  if (key !== undefined && ctx.file.objectAt.has(literalOf(node)?.startIndex ?? -1)) {
    ctx.objects.add(key);
  }
};

const readAssignment: Reader = (ctx, node, self) => {
  const isCertain = ctx.certain.has(node.startIndex);
  const right = node.childForFieldName('right');
  const value = right === null ? {} : { value: finalValue(right) };
  const held = heldBy(ctx, right, self);
  write(ctx, node.childForFieldName('left'), held, self, { isCertain, ...value });
};

const readAugmented: Reader = (ctx, node, self) => {
  const isLogical = /^(?:\|\||&&|\?\?)=$/.test(node.childForFieldName('operator')?.text ?? '');
  const right = node.childForFieldName('right');
  const held = isLogical ? heldBy(ctx, right, self) : UNKNOWN;
  const value = isLogical && right !== null && { value: finalValue(right) };
  write(ctx, node.childForFieldName('left'), held, self, { ...value });
};

const readDelete: Reader = (ctx, node) => {
  const operand = node.childForFieldName('argument');
  const property = operand === null ? undefined : propertyOf(unwrap(operand));
  const isDelete = node.childForFieldName('operator')?.text === 'delete';
  if (isDelete && property !== undefined) ctx.deleted.add(property.name ?? ANY);
};

/** `x++`, and the variable of a loop: the value is not told. */
const readUpdate: Reader = (ctx, node, self) =>
  write(ctx, node.childForFieldName('argument'), UNKNOWN, self);
const readLoop: Reader = (ctx, node, self) =>
  write(ctx, node.childForFieldName('left'), UNKNOWN, self);

/** The default of a parameter or of a pattern's name, which holds it or what it is given. */
const readDefault: Reader = (ctx, node, self) => {
  // The pattern it stands in, or the parameter it is of, gives the other value.
  const held = heldBy(ctx, node.childForFieldName('right'), self);
  write(ctx, node.childForFieldName('left'), held, self, { isDeclared: true });
};

const readWith: Reader = (ctx) => {
  ctx.isOpaque = true;
};

const readNothing: Reader = () => {};

/** What the walk reads at each kind of node, before `noteGiven`; at any other kind, nothing. */
const READERS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    variable_declarator: readDeclarator,
    assignment_expression: readAssignment,
    augmented_assignment_expression: readAugmented,
    unary_expression: readDelete,
    update_expression: readUpdate,
    for_in_statement: readLoop,
    assignment_pattern: readDefault,
    object_assignment_pattern: readDefault,
    with_statement: readWith,
    call_expression: readCall,
  }),
);

/** Notes what `node` gives to code no rule here follows, and what it keeps in a property. */
function noteGiven(ctx: Reading, node: SyntaxNode, self?: Self): void {
  const callee = node.childForFieldName('function')?.text ?? '';
  const args = node.childForFieldName('arguments')?.namedChildren ?? [];
  if (node.type === 'call_expression' && !KEEPS_NOTHING.test(callee))
    note(ctx, ctx.given, args, self);
  else if (GIVES.test(node.type)) note(ctx, ctx.given, node.namedChildren, self);
  // What a constructor keeps is followed, as an object's property is.
  else if (node.type === 'new_expression') note(ctx, ctx.keeps, args, self);
  else if (/^(?:object|pair)$/.test(node.type)) note(ctx, ctx.keeps, node.namedChildren, self);
  if (node.type !== 'export_statement') return;
  const declared = node.childForFieldName('declaration')?.namedChildren ?? [];
  note(
    ctx,
    ctx.given,
    declared.flatMap((one) => one.childForFieldName('name') ?? []),
    self,
  );
}

export function walk(ctx: Reading, node: SyntaxNode, self?: Self): void {
  const outer = ctx.step;
  const isList = LIST.test(node.type);
  if (!STEP.test(node.type)) ctx.step = undefined;
  const depth = ctx.scopes.enter(node);
  if (ctx.asked.has(node.startIndex)) ctx.answers.set(spanKey(node), heldBy(ctx, node, self));
  (READERS.get(node.type) ?? readNothing)(ctx, node, self);
  noteGiven(ctx, node, self);
  const type = /^class(?:_declaration)?$/.test(node.type)
    ? ctx.classAt.get(node.startIndex)
    : undefined;
  if (node.type === 'class' && type)
    for (const start of certainWrites(node)) ctx.certain.add(start);
  const isFunction = /^(?:function|generator_function)|^method_definition$/.test(node.type);
  for (const child of node.namedChildren) {
    if (isList) ctx.step = { list: node, at: child };
    if (child.type !== 'class_body') walk(ctx, child, isFunction ? undefined : self);
    else for (const member of child.namedChildren) walkMember(ctx, member, type, self);
  }
  ctx.scopes.path.length = depth;
  ctx.step = outer;
}

function walkMember(
  ctx: Reading,
  member: SyntaxNode,
  type: ClassEntry | undefined,
  outer?: Self,
): void {
  const own = thisPartsOf(member);
  const self = (own?.isStatic === false ? type : undefined) ?? null;
  ctx.selfAt.set(member.startIndex, self);
  const name = staticName(member);
  if (isClassField(member) && name !== undefined) {
    const value = member.childForFieldName('value');
    const held = value === null ? [] : heldBy(ctx, value, self);
    storeField(ctx, self, name, { held, isCertain: true });
  }
  const depth = ctx.scopes.enter(member);
  const ownParts = new Set(own?.parts.map(spanKey));
  for (const part of member.namedChildren) {
    walk(ctx, part, ownParts.has(spanKey(part)) ? self : outer);
  }
  ctx.scopes.path.length = depth;
}
