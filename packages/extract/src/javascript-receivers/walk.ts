// What a JavaScript file writes, gives and calls, read in one walk (javascript-receivers.ts).

import type { SyntaxNode } from '../contract';
import {
  certainWrites,
  finalValue,
  homeOf,
  isClassField,
  propertyOf,
  staticName,
  stringText,
  thisPartsOf,
  unwrap,
} from '../class-this';
import { spanKey } from '../local-functions';
import { chainOf, entriesOf, type Entry, literalOf, type Spelled } from '../object-shapes';
import { spelledText } from '../view-names';
import { fieldOf, heldBy, isCreate, ofFunction, ofSelf } from './held';
import {
  ANY,
  at,
  bindingKey,
  bindingsOf,
  type ClassEntry,
  type FieldWrite,
  functionOf,
  type Held,
  isNothing,
  memberKey,
  nameKey,
  objectKey,
  type Reading,
  type Self,
  selfOf,
  staticKey,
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
const GIVES = /^(?:yield_expression|array|jsx_expression|export_statement|export_specifier)$/;
/** The properties of a function that run it with the `this` they are given. */
const RUNS = /^(?:call|apply|bind)$/;
/** The methods of an array, a Map or a Set that run their first argument with the second as `this` (23.1.3). */
const EACH = /^(?:every|filter|find(?:Last)?(?:Index)?|flatMap|forEach|map|some)$/;

/** The names a call of a WRITER, one property's with `isOne`, spells out in what it is given after the object. */
const namesGiven = (args: readonly SyntaxNode[], isOne: boolean): readonly Entry[] => {
  const name = stringText(args[0] ?? null);
  if (name !== undefined) return [{ name }];
  return isOne ? [{}] : args.flatMap(entriesOf);
};

/** Notes that what `object` holds keeps `held` under `name`; `isSure` as in a Store. */
function keep(ctx: Reading, object: Held, name: string, held: Held, isSure = false): void {
  if (!held.every(isNothing)) ctx.stores.push({ object, name, held, isSure });
}

function storeField(ctx: Reading, self: ClassEntry | null, name: string, stored: FieldWrite): void {
  if (stored.isCopy !== true) keep(ctx, ofSelf(self), name, stored.held);
  if (self === null) return;
  const own = ctx.fields.get(self.fqn) ?? new Map<string, FieldWrite[]>();
  ctx.fields.set(self.fqn, own.set(name, [...(own.get(name) ?? []), stored]));
}

/** Whether the key `k` of `E[k]` is a number or a symbol, which no `E.m` reads. */
function isNoName(ctx: Reading, raw: SyntaxNode): boolean {
  const key = unwrap(raw);
  if (/^(?:number|update_expression|unary_expression)$/.test(key.type)) return key.text[0] !== 't';
  if (key.type === 'binary_expression') {
    return /^(?:[-*/%&|^]|<<|>>>?|\*\*)$/.test(key.childForFieldName('operator')?.text ?? '');
  }
  if (key.type !== 'identifier') return /^Symbol(?:\.\w+$|\()/.test(key.text);
  const [binding, more] = bindingsOf(ctx, key.text);
  const value = binding?.declarator?.childForFieldName('value');
  return (
    more === undefined && binding?.kind === 'const' && value?.text.startsWith('Symbol') === true
  );
}

/** `stored` is written under `name` on what `object` holds. */
function store(
  ctx: Reading,
  object: SyntaxNode,
  name: string,
  stored: FieldWrite,
  self?: Self,
): void {
  if (object.text === 'module' && (name === 'exports' || name === ANY)) ctx.isReplaced = true;
  const own = selfOf(ctx, object, self);
  if (own !== undefined) {
    storeField(ctx, own, name, stored);
    return;
  }
  if (stored.held.length === 0) return;
  const on = heldBy(ctx, object, self);
  if (stored.isCopy !== true) keep(ctx, on, name, stored.held, ctx.beside.has(object.startIndex));
  if (stored.index !== undefined && isNoName(ctx, stored.index)) return;
  ctx.outside.push({
    ...stored,
    name,
    node: object,
    object: on,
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
  const name = spelledText(head);
  const near = bindingsOf(ctx, name)[0]?.nameNode;
  const isLocal = near !== undefined && ctx.scopes.binding(name)?.node !== ctx.root;
  return { path: [name, ...path], ...(isLocal && { near }) };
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
    const index = property.name === undefined ? target.childForFieldName('index') : null;
    const stored = { held, isCertain, value, ...(index !== null && { index }) };
    store(ctx, property.object, property.name ?? ANY, stored, self);
    if (value !== undefined && selfOf(ctx, property.object, self) === undefined)
      ctx.keeps.push(held);
    return;
  }
  for (const { part, name } of partsOf(target)) {
    const from = name === undefined ? held : fieldOf(held, name);
    write(ctx, part, union(UNKNOWN, from), self, { isDeclared });
  }
}

/** The patterns in `pattern`, each with the name it reads; with none, what `pattern` itself is given. */
function partsOf(
  pattern: SyntaxNode,
): readonly { readonly part: SyntaxNode | null; readonly name?: string }[] {
  if (pattern.type === 'pair_pattern') {
    const key = pattern.childForFieldName('key');
    const name = stringText(key) ?? (key?.type === 'property_identifier' ? key.text : ANY);
    return [{ part: pattern.childForFieldName('value'), name }];
  }
  if (pattern.type.endsWith('assignment_pattern')) {
    return [{ part: pattern.childForFieldName('left') }];
  }
  return pattern.namedChildren.map((part) => {
    if (pattern.type === 'array_pattern') return { part, name: ANY };
    const target = part.childForFieldName('left') ?? part;
    const isNamed = target.type === 'shorthand_property_identifier_pattern';
    return { part, ...(isNamed && { name: target.text }) };
  });
}

/** What each of `nodes` may hold. */
const allHeld = (ctx: Reading, nodes: readonly SyntaxNode[], self?: Self): readonly Held[] =>
  nodes.map((node) => heldBy(ctx, node, self));

/** Notes what the file gives away; what a function returns, `by` it. */
function give(ctx: Reading, nodes: readonly SyntaxNode[], self?: Self, by?: number): void {
  for (const held of allHeld(ctx, nodes, self)) ctx.given.push({ held, by });
}

/** Notes that something keeps what `nodes` hold; a `new` there has no other name. */
function noteKept(ctx: Reading, nodes: readonly SyntaxNode[], self?: Self): void {
  const named = nodes.filter((node) => unwrap(node).type !== 'new_expression');
  for (const held of allHeld(ctx, named, self)) ctx.keeps.push(held);
}

/** Notes that `held` is the prototype of `object`: a call reads what it keeps as the object's own. */
function inherit(ctx: Reading, object: Held, held: Held): void {
  ctx.stores.push({ object, name: ANY, held, isCopy: true, isPrototype: true });
}

/** Notes that `object` is given all that each of `sources` keeps. */
function copyAll(
  ctx: Reading,
  object: SyntaxNode,
  sources: readonly SyntaxNode[],
  self?: Self,
): void {
  const on = heldBy(ctx, object, self);
  for (const held of allHeld(ctx, sources, self)) {
    ctx.stores.push({ object: on, name: ANY, held, isCopy: true });
  }
}

function readCall(ctx: Reading, node: SyntaxNode, self?: Self): void {
  const callee = unwrap(node.childForFieldName('function') ?? node);
  if (callee.type === 'identifier' && callee.text === 'eval') ctx.isOpaque = true;
  const property = callee.childForFieldName('property');
  const object = callee.childForFieldName('object');
  if (property === null || object === null) return;
  const [first, ...args] = (node.childForFieldName('arguments')?.namedChildren ?? []).map(unwrap);
  // `y.forEach(f)`: a method of an array hands on its elements.
  ctx.iterated.push({ held: heldBy(ctx, object, self) });
  if (/^Object\.(?:values|entries)$/.test(callee.text)) {
    ctx.iterated.push({ held: heldBy(ctx, first ?? null, self), isAll: true });
  }
  if (first !== undefined && object.type === 'identifier' && WRITER.test(callee.text)) {
    const isAssign = callee.text === 'Object.assign';
    // `copyAll` and `inherit` note what these give.
    const isCopy = isAssign || callee.text.endsWith('setPrototypeOf');
    const isOne = /\.(?:defineProperty|set)$/.test(callee.text);
    if (callee.text.endsWith('defineProperty')) ctx.descriptors.add(args[1]?.startIndex ?? -1);
    if (isAssign) copyAll(ctx, first, args, self);
    for (const { name, value: inner, fn } of namesGiven(args, isOne)) {
      const value = name !== undefined && isAssign ? (fn?.at ?? inner) : undefined;
      const held = value ? heldBy(ctx, value, self) : UNKNOWN;
      store(
        ctx,
        first,
        name ?? ANY,
        { held, isCertain: false, value: value && finalValue(value), isCopy },
        self,
      );
    }
  }
  if (isCreate(node)) {
    inherit(ctx, heldBy(ctx, node, self), heldBy(ctx, first ?? null, self));
    for (const { name = ANY } of args[0] === undefined ? [] : entriesOf(args[0])) {
      keep(ctx, heldBy(ctx, node, self), name, UNKNOWN);
    }
  } else if (callee.text === 'Object.setPrototypeOf' && first !== undefined) {
    inherit(ctx, heldBy(ctx, first, self), heldBy(ctx, args[0] ?? null, self));
  }
  const isEach = EACH.test(property.text) && args.length === 1;
  if (isEach || RUNS.test(property.text)) {
    const isFirst = isEach || /^Reflect\.apply$|\.(?:call|apply)\.call$/.test(callee.text);
    const [run, on] = isFirst ? [first, args[0]] : [object, first];
    // With none, `this` is undefined.
    const given = on === undefined ? [] : heldBy(ctx, on, self);
    ctx.runs.push({ held: heldBy(ctx, run ?? null, self), on: given });
  }
  const receiver = unwrap(object);
  const home = homeOf(ctx.aliases, receiver) ?? (receiver.type === 'this' ? ctx.home : undefined);
  const site = home === undefined ? undefined : ctx.calls.get(at(property));
  if (home !== undefined && site !== undefined) {
    const of = selfOf(ctx, receiver, self)?.fqn ?? ctx.staticAt.get(home) ?? home;
    // Of functions, the methods of an OBJECT alone.
    if (typeof of === 'string' || site.isOfObject)
      ctx.thisCalls.push({ name: property.text, of, index: site.index });
  }
  noteReceiver(ctx, property, receiver, self);
}

/** Notes what the object a member is read on holds, when the member has a site. */
function noteReceiver(ctx: Reading, property: SyntaxNode, receiver: SyntaxNode, self?: Self): void {
  const index = ctx.sites.get(at(property));
  // `this.m()` is class-this.ts's.
  if (index === undefined || receiver.type === 'this' || selfOf(ctx, receiver) !== undefined)
    return;
  ctx.receivers.push({
    index,
    held: heldBy(ctx, receiver, self),
    own: memberKey(ctx, receiver),
    isVariable: receiver.type === 'identifier',
    by: functionOf(ctx),
  });
}

/** A method read as a value is told its object as a call of it is (loop 13 decision 596). */
const readMember: Reader = (ctx, node, self) => {
  const property = node.childForFieldName('property');
  const object = node.childForFieldName('object');
  if (property === null || object === null || !ctx.uses.has(at(property))) return;
  noteReceiver(ctx, property, unwrap(object), self);
};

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
const readLoop: Reader = (ctx, node, self) => {
  write(ctx, node.childForFieldName('left'), UNKNOWN, self);
  if (node.childForFieldName('operator')?.text === 'of') {
    ctx.iterated.push({ held: heldBy(ctx, node.childForFieldName('right'), self) });
  }
};
/** `[...E]` and `f(...E)`. */
const readSpreads: Reader = (ctx, node, self) => {
  for (const one of node.namedChildren.filter(({ type }) => type === 'spread_element')) {
    ctx.iterated.push({ held: heldBy(ctx, one.namedChildren[0] ?? null, self) });
  }
};
/** What a pattern reads from a parameter: the file does not tell the object. */
const readParameters: Reader = (ctx, node, self) => {
  for (const one of node.namedChildren) {
    if (one.type.endsWith('_pattern')) write(ctx, one, UNKNOWN, self, { isDeclared: true });
  }
};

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

/** Notes each `o.N = v` that is a statement of the block that declares o. */
const readBlock: Reader = (ctx, node) => {
  const names = node.namedChildren
    .filter(({ type }) => /^(?:lexical|variable)_declaration$/.test(type))
    .flatMap((one) => one.namedChildren.map((each) => each.childForFieldName('name')?.text));
  for (const statement of node.namedChildren) {
    let step = statement.type === 'expression_statement' ? statement.namedChildren[0] : undefined;
    // `o.a = o.b = v`
    while (step?.type === 'assignment_expression') {
      const object = step.childForFieldName('left')?.childForFieldName('object');
      if (object && names.includes(object.text)) ctx.beside.add(object.startIndex);
      step = step.childForFieldName('right') ?? undefined;
    }
  }
};

/** What the walk reads at each kind of node, before `noteGiven`; at any other kind, nothing. */
const READERS: ReadonlyMap<string, Reader> = new Map(
  Object.entries<Reader>({
    program: readBlock,
    statement_block: readBlock,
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
    member_expression: readMember,
    formal_parameters: readParameters,
    array: readSpreads,
    arguments: readSpreads,
  }),
);

/** Notes what an object literal keeps. */
const keepEntries: Reader = (ctx, node, self) => {
  const object = heldBy(ctx, node, self);
  const entries = entriesOf(node);
  for (const [i, { name, value, fn }] of entries.entries()) {
    if (value === undefined && name === undefined) continue;
    // An accessor gives what the file does not tell.
    const method = fn === undefined ? UNKNOWN : ofFunction(ctx, fn.node);
    const held = value === undefined ? method : heldBy(ctx, value, self);
    if (fn !== undefined) ctx.functions.set(fn.node.startIndex, fn.at);
    if (name !== undefined) keep(ctx, object, name, held, true);
    if (name === undefined) {
      const after = new Set(entries.slice(i + 1).flatMap((one) => one.name ?? []));
      ctx.stores.push({ object, name: ANY, held, isCopy: true, after });
    }
    if (name === '__proto__') inherit(ctx, object, held);
  }
  for (const entry of node.namedChildren) {
    const key = entry.childForFieldName('key') ?? entry.childForFieldName('name');
    // No name the source reads is a symbol.
    if (key?.type !== 'computed_property_name' || key.text.startsWith('[Symbol.')) continue;
    keep(ctx, object, ANY, heldBy(ctx, entry.childForFieldName('value'), self));
  }
};

/** Notes what a constructor is given: `(i)` of the object it makes. */
function keepArguments(ctx: Reading, object: Held, args: readonly SyntaxNode[], self?: Self): void {
  for (const [i, held] of allHeld(ctx, args, self).entries()) {
    keep(ctx, object, `(${String(i)})`, held);
  }
}

/** Whether the file declares the class that `self` extends: its constructor is followed too. */
function extendsOwn(ctx: Reading, self: Self): boolean {
  const base = ctx.bases.get(self?.fqn ?? '')?.base;
  return base !== undefined && [...ctx.bases.values()].some(({ name }) => name === base);
}

/** Notes what `node` gives to code no rule here follows, and what it keeps in a property. */
function noteGiven(ctx: Reading, node: SyntaxNode, self?: Self): void {
  const { type } = node;
  const callee = node.childForFieldName('function')?.text ?? '';
  const args = (node.childForFieldName('arguments')?.namedChildren ?? []).filter(
    (one) => one.type !== 'comment',
  );
  const by = functionOf(ctx)?.node.startIndex;
  const body = type === 'arrow_function' ? node.childForFieldName('body') : null;
  if (type === 'call_expression' && !KEEPS_NOTHING.test(callee)) {
    if (callee === 'super') keepArguments(ctx, ofSelf(self), args, self);
    if (callee !== 'super' || !extendsOwn(ctx, self)) give(ctx, args, self);
  } else if (type === 'return_statement') give(ctx, node.namedChildren, self, by);
  else if (body !== null && body.type !== 'statement_block') give(ctx, [body], self);
  else if (GIVES.test(type)) give(ctx, node.namedChildren, self);
  // What a constructor keeps is followed, as an object's property is.
  else if (type === 'new_expression') {
    noteKept(ctx, args, self);
    keepArguments(ctx, heldBy(ctx, node, self), args, self);
  } else if (/^(?:object|pair)$/.test(type)) {
    noteKept(ctx, node.namedChildren, self);
    if (type === 'object') keepEntries(ctx, node, self);
  }
  if (type !== 'export_statement') return;
  const declared = node.childForFieldName('declaration')?.namedChildren ?? [];
  give(
    ctx,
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
  const { home } = ctx;
  if (isFunction) ctx.home = node.startIndex;
  const declared = node.type.endsWith('_declaration') ? node.childForFieldName('name') : null;
  if (isFunction && declared !== null) {
    ctx.nameOf.set(node.startIndex, nameKey(ctx, declared.text));
  }
  for (const child of node.namedChildren) {
    if (isList) ctx.step = { list: node, at: child };
    if (child.type !== 'class_body') walk(ctx, child, isFunction ? undefined : self);
    else for (const member of child.namedChildren) walkMember(ctx, member, type, self);
  }
  ctx.home = home;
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
  const { staticOf, home } = ctx;
  const ofOwn = own?.isStatic === true && type !== undefined ? staticKey(type.fqn) : undefined;
  if (ofOwn !== undefined && type !== undefined) {
    ctx.symbols.set(ofOwn, type.fqn);
    ctx.staticAt.set(member.startIndex, ofOwn);
  }
  for (const part of member.namedChildren) {
    const isOwn = ownParts.has(spanKey(part));
    ctx.staticOf = isOwn ? ofOwn : staticOf;
    ctx.home = isOwn ? member.startIndex : home;
    walk(ctx, part, isOwn ? self : outer);
  }
  ctx.staticOf = staticOf;
  ctx.home = home;
  ctx.scopes.path.length = depth;
}
