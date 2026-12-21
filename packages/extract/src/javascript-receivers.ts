// REAL (BMO-268, controller decision 520): the classes a JavaScript variable or field may hold, read from
// the values the file writes to it, for the calls made on it (`const x = new X(); x.m()`).
//
// VALUES. What an expression may hold, through parentheses, the last value of a chain (`a = b = v`), and
// each side of `c ? a : b`, `a || b` and `a ?? b`:
// - `new X(..)`: an X (ECMA-262 10.2.2). X is a name of the module, or the one class declaration a nearer
//   scope binds it to, one in a function only when it has no `extends` clause (its bases are not listed);
//   `new N.X(..)` with N a name of the module is the X of N. Not when the file gives that name another
//   value (`X = wrap(X)`);
// - a variable of the file: what it holds; `this` in a THIS REGION of a class (class-this.ts), or an ALIAS
//   of it (this-aliases.ts): one of that class; `this.f` and `v.f`: the field f of those;
// - an object literal that makes a variable: that OBJECT (assigned-functions.ts; BMO-272, decision 528), and
//   `Object.freeze(E)`, `Object.seal(E)`, `Object.assign(E, ..)` and `E.bind(..)` what E holds;
// - `null`, `undefined` and `void 0` add nothing: a call on one throws;
// - a literal of a built-in K (decision 532: an array, a regex, a string or template, a number or bigint,
//   `true` or `false`): no object of the workspace, but one of K;
// - anything else is UNKNOWN.
// A variable holds the values of all its WRITES, wherever they stand: its declarators, its assignments
// and `||=`, `??=` and `&&=`. Any other write (a destructuring, a loop's variable, `x += 1`, `x++`) is
// UNKNOWN, as is a parameter and a catch variable. No order is read: a call before the first write throws.
//
// SITES. A `call` site `e.m()` carries what e holds, when nothing in it is UNKNOWN: one class as
// `receiverType`, with the fields in between as `receiverPath`; several classes, with no field in
// between, as `receiverTypes`; and, for e a variable, literals of one built-in K alone, with no field in
// between, as `receiverBuiltin` K (decision 532, this branch's D7). `receiverOpen` beside a path read from `this`: the object may be of a class
// that extends it (decision 532). Not when the file writes m (or a name it does not tell) on the variable e
// names, or on another variable that holds the same object, and a part of what that holds is UNKNOWN; nor on
// a site that already has a `receiverObject` or a `thisMethod`, nor on `self.m()`, self an ALIAS: that is the
// call `this.m()`. What the file writes on the variable an OBJECT's own literal makes is in that OBJECT's
// entries instead.
//
// INSTANCES (decision 532c). Where the file writes a name on what one `new X()` made, through any variable,
// alias or literal that holds it, or gives the object to code no rule here follows, the object is an INSTANCE:
// an owner named by the first variable it is given (`f().x.=`, `new.=` for none, `~1` after a name taken).
// `type` and `receiverType` name it in the place of X where the name read next is one written on it (or `*`),
// or where it is GIVEN. typeMembers lists under it
// - the name '': `type` X as spelled, `settled` unless the object is GIVEN: an argument of a call, returned,
//   yielded, exported, an element of an array, or kept in two fields, properties or constructor arguments;
// - each name written on it, one entry per value, its `fqn`, `type` and `path` as an OBJECT's entry has them,
//   none of them for an UNKNOWN one; `*` for a name the file does not tell, always UNKNOWN (it may be any
//   name). A function written there DEFINES a SYMBOL named by the words (`f().x.m().`). `certain` when no
//   code can read the name on it first: in the statement list of the `new`, with nothing that may run other
//   code after the object was first handed on (kept, given, or made in a statement that keeps something),
//   no `delete` of the name in the file, and no `this` (nor an ALIAS of it) given to the constructor, which
//   may keep the object in a field of it and call back. A null, a number and the like are left out.
//
// WRITES THROUGH A FIELD. `E.f.m = v`, E an object of the class C or an OBJECT, and the same through a variable
// that holds E.f: the name `f.m` under the owner of E's fields (`C#=`, `o.`), with one entry per value as above,
// `certain` when the constructor always stores f and then the name, and stores f nowhere else. `f()` there:
// what f holds is GIVEN. When E is UNKNOWN (a parameter included), `f.m` under `*=`, and `m` under `*`.
//
// FIELD VALUES (`ExtractedFile.typeMembers`, after every other entry). For a class C with SYMBOL `C#` (or with
// a base and no name, `class~1#`, counted in the file), the owner `C#=` lists each instance field f that C declares or writes on `this` or an ALIAS of it: an entry per class its
// writes store, with `type` as `receiverType` spells it and `path`, the fields read from it; one with neither `type` nor `nullable` when a
// write is UNKNOWN; one with `nullable` when all it is given is null or undefined. `certain` and `settled`
// are TypeMember's, a field's own definition being a CERTAIN write. The name `*` is every name: `this[k] =
// v`, and `Object.assign(this, v)`. The owner `*=` lists the names the file gives a value other than null
// on anything but a class's `this`, a class or function itself, a variable that only holds an object or
// array literal or a function, the CommonJS exports, and a name the file does not declare.
// `Object.assign`, `Object.defineProperty`, `Object.defineProperties`, `Object.setPrototypeOf` and
// `Reflect.set` write the names they spell out on their first argument, else every name.
//
// A file whose tree is damaged, that calls `eval` by that name or that has a `with` has no SITES, and lists
// `*` alone for each class.
//
// Known limits: a constructor that returns another object; a property written through a name of the object
// the file does not connect with it; and a computed name written on an object the file does not tell.

import type { BuiltinReceiver, RefSite, SyntaxNode, ThisAliases, TypeMember } from './contract';
import {
  certainWrites,
  classesIn,
  extendsClauseOf,
  finalValue,
  homeOf,
  isClassField,
  isFunctionValue,
  isConstructor,
  isNotCallable,
  isNullish,
  propertyOf,
  staticName,
  stringText,
  thisPartsOf,
  unwrap,
} from './class-this';
import { moduleScope, ScopePath, spanKey } from './local-functions';
import {
  boundTo,
  chainOf,
  entriesOf,
  type Entry,
  type FileObjects,
  type HeldAt,
  literalOf,
  type Spelled,
  type Told,
} from './object-shapes';
import { literalBuiltin } from './typescript-receivers';

/**
 * Something an expression may hold: an object of a class, what the variable `key` holds, or (neither) a
 * value that is no instance; then a chain of fields read from it. `by` is the binding that names the class.
 */
interface Origin {
  readonly type?: string;
  /** The built-in of a literal (decision 532); such an origin is no object of the workspace. */
  readonly builtin?: BuiltinReceiver;
  readonly by?: string;
  readonly key?: string;
  readonly path: readonly string[];
  /** The object is some `this` of the class, so it may be of a class that extends it. */
  readonly open?: true;
  /** The start of the `new` that makes the object. */
  readonly made?: number;
}

/** `undefined`: UNKNOWN. */
type Held = readonly Origin[] | undefined;

/** A class declaration: its SYMBOL, and how a reader finds it: its name, or the SYMBOL of one in a function. */
interface ClassEntry {
  readonly fqn: string;
  /** Absent for one whose bases no file lists: what its `this` holds is not told. */
  readonly type?: string;
}

/** What `this` is: an object of a class, null for a class's other `this`, undefined for any other. */
type Self = ClassEntry | null | undefined;

interface FieldWrite {
  readonly held: Held;
  readonly isCertain: boolean;
  /** What a plain assignment stores: the last value of a chain. */
  readonly value?: SyntaxNode | undefined;
}

/** `name` written on what `object` holds, which is no class's own `this`. */
interface OutsideWrite extends FieldWrite {
  readonly name: string;
  readonly node: SyntaxNode;
  readonly object: Held;
  readonly key: string | undefined;
  readonly step: Step | undefined;
  readonly spelled: Spelled;
}

/** A statement, and the list it is one of. */
interface Step {
  readonly list: SyntaxNode;
  readonly at: SyntaxNode;
}

/** The writes on the object of one `new X()`. */
interface Instance {
  readonly type: string;
  readonly writes: OutsideWrite[];
  /** Code that no rule here follows holds the object too. */
  isGiven: boolean;
}

export interface JavaScriptReceivers {
  readonly refSites: readonly RefSite[];
  /** The FIELD VALUES. */
  readonly values: readonly TypeMember[];
  /** What the expressions it was asked for hold. */
  readonly heldAt: HeldAt;
}

const at = ({ startPosition }: SyntaxNode): string =>
  `${String(startPosition.row)}:${String(startPosition.column)}`;
const union = (a: Held, b: Held): Held =>
  a === undefined || b === undefined ? undefined : [...a, ...b];
/** Bindings that are no variable of the file's own writes. */
const FIXED = /^(?:param|catch|class|fnexpr|function)$/;
const WRITER =
  /^(?:Object\.(?:assign|definePropert(?:y|ies)|setPrototypeOf)|Reflect\.(?:set|defineProperty|setPrototypeOf))$/;
/** A value that is no instance of a class of the workspace. */
const PLAIN: Held = [{ path: [] }];
const ANY = '*';
/** Calls that keep nothing of what they are given. */
const KEEPS_NOTHING = /^(?:Object|Reflect|JSON|console)\./;
const LIST = /^(?:program|statement_block)$/;
/** What a statement of a list always runs: its own assignment, declaration or call. */
const STEP =
  /^(?:expression_statement|(?:lexical|variable)_declaration|variable_declarator|(?:assignment|call)_expression)$/;
/** Nodes that hand what stands right in them to code no rule here follows. */
const GIVES =
  /^(?:return_statement|yield_expression|array|jsx_expression|export_statement|export_specifier)$/;
/** Text that may run other code, or leave the list. */
const RUNS = /\(|`|\b(?:return|throw|break|continue|await|yield|new)\b/;

/** Whether `node` has `name` as a value: not as the object of a property. */
const isValueIn = (node: SyntaxNode, name: string): boolean =>
  /^(?:shorthand_property_)?identifier$/.test(node.type)
    ? node.text === name
    : node.namedChildren.some(
        (child) =>
          (child.type !== 'identifier' ||
            propertyOf(node)?.object.startIndex !== child.startIndex) &&
          isValueIn(child, name),
      );

const valueOf = (typeFqn: string, name: string): TypeMember => ({
  typeFqn: `${typeFqn}=`,
  name,
  kind: 'property',
  static: false,
  overwritten: true,
});

/** The names a call of a WRITER spells out in what it is given after the object. */
const namesGiven = (args: readonly SyntaxNode[]): readonly Entry[] => {
  const name = stringText(args[0] ?? null);
  return name === undefined ? args.flatMap(entriesOf) : [{ name }];
};

/**
 * The receivers of the JavaScript file `root`. `typeFqnAt` holds each class declaration's SYMBOL by the
 * start of its name.
 */
export function javascriptReceiversOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  typeFqnAt: ReadonlyMap<string, string>,
  aliases: ThisAliases = new Map(),
  { objectAt, wanted, early, unnamed, storedAt, placed, spell, symbolOf }: FileObjects,
): JavaScriptReceivers {
  // Code in a damaged part of the tree, or that `eval` runs, may write what the rest reads.
  const opaque = {
    refSites,
    values: [...typeFqnAt.values(), ...unnamed.values()].map((fqn) => valueOf(fqn, ANY)),
    heldAt: new Map(),
  };
  if (root.hasError === true) return opaque;
  const sites = new Map<string, number>();
  for (const [index, { kind, position, receiverObject, thisMethod }] of refSites.entries()) {
    if (kind !== 'call' || receiverObject !== undefined || thisMethod !== undefined) continue;
    const start = `${String(position.row)}:${String(position.column)}`;
    if (!early.has(start)) sites.set(start, index);
  }
  /** The classes a name here can tell, by the start of their own; and every class, by its start. */
  const classes = new Map<string, ClassEntry>();
  const classAt = new Map<number, ClassEntry>([...unnamed].map(([start, fqn]) => [start, { fqn }]));
  /** What each parameter of a class's constructor is, by the start of its name. */
  const params = new Map<number, Origin>();
  const certain = new Set<number>();
  const asked = new Set(wanted.map(({ startIndex }) => startIndex));
  /** The variables an object literal makes: assigned-functions.ts lists what is written on those. */
  const objects = new Set<string>();
  const answers = new Map<string, Held>();
  const ofModule = new Set(
    root.namedChildren.map((s) => spanKey(s.childForFieldName('declaration') ?? s)),
  );
  for (const decl of classesIn(root)) {
    const name = decl.childForFieldName('name');
    const fqn = name === null ? undefined : typeFqnAt.get(at(name));
    if (name === null || fqn === undefined) continue;
    const isTold = ofModule.has(spanKey(decl)) || extendsClauseOf(decl) === undefined;
    const type = ofModule.has(spanKey(decl)) ? name.text : fqn;
    classAt.set(decl.startIndex, isTold ? { fqn, type } : { fqn });
    if (isTold) classes.set(at(name), { fqn, type });
    for (const start of certainWrites(decl)) certain.add(start);
    const ctor = decl.childForFieldName('body')?.namedChildren.find(isConstructor);
    const own = ctor?.childForFieldName('parameters')?.namedChildren ?? [];
    for (const [i, param] of own.filter((one) => one.type !== 'comment').entries()) {
      if (param.type === 'identifier') {
        params.set(param.startIndex, { type: fqn, path: [`(${String(i)})`] });
      }
    }
  }

  const scopes = new ScopePath([moduleScope(root)]);
  const writes = new Map<string, Held>();
  /** The names given another value than their declaration's. */
  const rebound = new Set<string>();
  /** Each class's fields, by its SYMBOL. */
  const fields = new Map<string, Map<string, FieldWrite[]>>();
  const outside: OutsideWrite[] = [];
  /** The names some `delete` takes from an object: its class's member is back. */
  const deleted = new Set<string>();
  /** What the file gives to code that no rule here follows, and what it keeps in a property. */
  const given: Held[] = [];
  const keeps: Held[] = [];
  /** Where each `new` makes a variable. */
  const madeAt = new Map<
    number,
    { readonly node: SyntaxNode; readonly step: Step | undefined; readonly spelled: Spelled }
  >();
  let step: Step | undefined;
  const receivers: {
    readonly index: number;
    readonly held: Held;
    readonly own: string | undefined;
    readonly isVariable: boolean;
  }[] = [];
  let isOpaque = false;
  /** The `this` of each class member met, by its start: what its ALIASES name (BMO-269). */
  const selfAt = new Map<number, Self>();
  const selfOf = (node: SyntaxNode, self?: Self): Self | undefined =>
    node.type === 'this' ? self : selfAt.get(homeOf(aliases, node) ?? -1);

  const bindingKey = (name: string): string | undefined => {
    const scope = scopes.binding(name);
    return scope === undefined ? undefined : `${spanKey(scope.node)}\n${name}`;
  };
  const bindingsOf = (name: string) => scopes.binding(name)?.bindings?.get(name) ?? [];
  /** The key of the variable `name` names here, if the file's writes tell all it holds. */
  const variableOf = (name: string): string | undefined => {
    const bindings = bindingsOf(name);
    const isOwn = bindings.length > 0 && !bindings.some(({ kind }) => FIXED.test(kind));
    return isOwn ? bindingKey(name) : undefined;
  };
  /** `this.f` as it is written, an ALIAS of `this` spelled `this`; undefined for what is no member. */
  const memberKey = (object: SyntaxNode): string | undefined => {
    if (object.type !== 'member_expression') return undefined;
    let head = object;
    while (head.type === 'member_expression') head = head.childForFieldName('object') ?? root;
    const isAlias = homeOf(aliases, head) !== undefined;
    return isAlias ? `this${object.text.slice(head.text.length)}` : object.text;
  };
  const objectKey = (object: SyntaxNode): string | undefined =>
    object.type === 'identifier' ? variableOf(object.text) : memberKey(object);
  const classOf = (node: SyntaxNode | null): Held => {
    const name = node === null ? '' : unwrap(node).text;
    const [head = '', ...rest] = name.split('.');
    const scope = scopes.binding(head);
    const by = bindingKey(head);
    const named = by === undefined ? {} : { by };
    if (scope === undefined || scope.node === root) {
      return /^[\w$]+(?:\.[\w$]+)?$/.test(name) ? [{ type: name, ...named, path: [] }] : undefined;
    }
    const [binding, extra] = scope.bindings?.get(head) ?? [];
    const entry =
      binding !== undefined && extra === undefined && rest.length === 0
        ? classes.get(at(binding.nameNode))
        : undefined;
    return entry?.type === undefined ? undefined : [{ type: entry.type, ...named, path: [] }];
  };
  const heldByName = (name: string): Held => {
    const key = variableOf(name);
    if (key !== undefined) return [{ key, path: [] }];
    const param = params.get(bindingsOf(name)[0]?.nameNode.startIndex ?? -1);
    const by = bindingKey(name);
    if (param !== undefined && by !== undefined) return [{ ...param, by }];
    const isPlain = bindingsOf(name).every(({ kind }) => /^(?:class|fnexpr|function)$/.test(kind));
    return isPlain ? PLAIN : undefined;
  };
  const heldBy = (raw: SyntaxNode | null, self?: Self): Held => {
    if (raw === null) return undefined;
    const node = unwrap(raw);
    if (isNullish(node)) return [];
    const ofLiteral = node.type === 'object' ? objectAt.get(node.startIndex) : undefined;
    if (ofLiteral !== undefined) return [{ type: ofLiteral, path: [] }];
    const builtin = literalBuiltin(node);
    if (builtin !== undefined) return [{ builtin, path: [] }];
    if (isNotCallable(node) || isFunctionValue(node)) return PLAIN;
    const part = (field: string): Held => heldBy(node.childForFieldName(field), self);
    switch (node.type) {
      case 'new_expression':
        return classOf(node.childForFieldName('constructor'))?.map((origin) => ({
          ...origin,
          made: node.startIndex,
        }));
      case 'assignment_expression':
        return part('right');
      case 'call_expression': {
        // Each gives back the object it is given.
        const isSame = /^Object\.(?:assign|freeze|seal)$/.test(
          node.childForFieldName('function')?.text ?? '',
        );
        const args = node.childForFieldName('arguments')?.namedChildren ?? [];
        return heldBy((isSame ? args[0] : boundTo(node)) ?? null, self);
      }
      case 'ternary_expression':
        return union(part('consequence'), part('alternative'));
      case 'binary_expression':
        return /^(?:\|\||\?\?)$/.test(node.childForFieldName('operator')?.text ?? '')
          ? union(part('left'), part('right'))
          : undefined;
      case 'identifier':
      case 'shorthand_property_identifier':
        return heldByName(node.text);
      case 'this':
        return self?.type === undefined ? undefined : [{ type: self.type, path: [], open: true }];
      case 'member_expression': {
        const { object, name } = propertyOf(node) ?? { object: node, name: undefined };
        const isModule = object.type === 'identifier' && object.text === 'module';
        if (isModule && name === 'exports' && bindingsOf('module').length === 0) return PLAIN;
        return name === undefined
          ? undefined
          : heldBy(object, self)?.map((origin) => ({ ...origin, path: [...origin.path, name] }));
      }
      default:
        return undefined;
    }
  };

  const storeField = (self: ClassEntry | null, name: string, stored: FieldWrite): void => {
    if (self === null) return;
    const own = fields.get(self.fqn) ?? new Map<string, FieldWrite[]>();
    fields.set(self.fqn, own.set(name, [...(own.get(name) ?? []), stored]));
  };
  /** `stored` is written under `name` on what `object` holds. */
  const store = (object: SyntaxNode, name: string, stored: FieldWrite, self?: Self): void => {
    const own = selfOf(object, self);
    if (own !== undefined) {
      storeField(own, name, stored);
      return;
    }
    if (stored.held?.length === 0) return;
    outside.push({
      ...stored,
      name,
      node: object,
      object: heldBy(object, self),
      key: objectKey(object),
      step,
      spelled: spelledAs(object, self),
    });
  };
  const spelledAs = (object: SyntaxNode, self?: Self): Spelled => {
    const { head, path } = chainOf(object) ?? { head: object, path: [] };
    const own = selfOf(head, self);
    if (own) return { path, under: own.fqn };
    if (head.type !== 'identifier') return { path: ['new', ...path] };
    const near = bindingsOf(head.text)[0]?.nameNode;
    const isLocal = near !== undefined && scopes.binding(head.text)?.node !== root;
    return { path: [head.text, ...path], ...(isLocal && { near }) };
  };
  /** `raw`, an assignment's target or (`isDeclared`) a declarator's name, is given `held`. */
  const write = (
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
  ): void => {
    if (raw === null) return;
    const target = unwrap(raw);
    if (target.type === 'identifier' || target.type === 'shorthand_property_identifier_pattern') {
      const name = bindingKey(target.text);
      if (name !== undefined && (!isDeclared || bindingsOf(target.text).length > 1)) {
        rebound.add(name);
      }
      const key = variableOf(target.text);
      if (key !== undefined) writes.set(key, union(writes.has(key) ? writes.get(key) : [], held));
      for (const { made } of held ?? []) {
        if (made === undefined || madeAt.has(made)) continue;
        madeAt.set(made, { node: target, step, spelled: spelledAs(target, self) });
      }
      return;
    }
    const property = propertyOf(target);
    if (property !== undefined) {
      store(property.object, property.name ?? ANY, { held, isCertain, value }, self);
      if (value !== undefined && selfOf(property.object, self) === undefined) keeps.push(held);
      return;
    }
    const { type } = target;
    const inner =
      type === 'pair_pattern' ? 'value' : type.endsWith('assignment_pattern') ? 'left' : '';
    const parts = inner === '' ? target.namedChildren : [target.childForFieldName(inner)];
    for (const part of parts) write(part, undefined, self, { isDeclared });
  };

  /** Notes in `into` what the names and fields among `nodes` hold; a `new` there has no other name. */
  const note = (into: Held[], nodes: readonly SyntaxNode[], self?: Self): void => {
    for (const node of nodes.map(unwrap)) {
      if (/^(?:shorthand_property_identifier|identifier|member_expression)$/.test(node.type)) {
        into.push(heldBy(node, self));
      }
    }
  };
  const readCall = (node: SyntaxNode, self?: Self): void => {
    const callee = unwrap(node.childForFieldName('function') ?? node);
    if (callee.type === 'identifier' && callee.text === 'eval') isOpaque = true;
    const property = callee.childForFieldName('property');
    const object = callee.childForFieldName('object');
    if (property === null || object === null) return;
    const [first, ...args] = (node.childForFieldName('arguments')?.namedChildren ?? []).map(unwrap);
    if (first !== undefined && object.type === 'identifier' && WRITER.test(callee.text)) {
      const isAssign = callee.text === 'Object.assign';
      for (const { name, value: inner, fn } of namesGiven(args)) {
        const value = name !== undefined && isAssign ? (fn?.at ?? inner) : undefined;
        const held = value && heldBy(value, self);
        store(
          first,
          name ?? ANY,
          { held, isCertain: false, value: value && finalValue(value) },
          self,
        );
      }
    }
    const index = sites.get(at(property));
    const receiver = unwrap(object);
    // `this.m()` is class-this.ts's.
    if (index === undefined || receiver.type === 'this' || selfOf(receiver) !== undefined) return;
    receivers.push({
      index,
      held: heldBy(receiver, self),
      own: memberKey(receiver),
      isVariable: receiver.type === 'identifier',
    });
  };
  const read = (node: SyntaxNode, self?: Self): void => {
    switch (node.type) {
      case 'variable_declarator': {
        const value = node.childForFieldName('value');
        const name = node.childForFieldName('name');
        write(name, value === null ? [] : heldBy(value, self), self, { isDeclared: true });
        const key = name === null ? undefined : variableOf(name.text);
        if (key !== undefined && objectAt.has(literalOf(node)?.startIndex ?? -1)) objects.add(key);
        break;
      }
      case 'assignment_expression': {
        const isCertain = certain.has(node.startIndex);
        const right = node.childForFieldName('right');
        const value = right === null ? {} : { value: finalValue(right) };
        write(node.childForFieldName('left'), heldBy(right, self), self, { isCertain, ...value });
        break;
      }
      case 'augmented_assignment_expression': {
        const isLogical = /^(?:\|\||&&|\?\?)=$/.test(
          node.childForFieldName('operator')?.text ?? '',
        );
        const right = node.childForFieldName('right');
        const held = isLogical ? heldBy(right, self) : undefined;
        const value = isLogical && right !== null && { value: finalValue(right) };
        write(node.childForFieldName('left'), held, self, { ...value });
        break;
      }
      case 'unary_expression': {
        const operand = node.childForFieldName('argument');
        const property = operand === null ? undefined : propertyOf(unwrap(operand));
        const isDelete = node.childForFieldName('operator')?.text === 'delete';
        if (isDelete && property !== undefined) deleted.add(property.name ?? ANY);
        break;
      }
      case 'update_expression':
        write(node.childForFieldName('argument'), undefined, self);
        break;
      case 'for_in_statement':
        write(node.childForFieldName('left'), undefined, self);
        break;
      case 'with_statement':
        isOpaque = true;
        break;
      case 'call_expression':
        readCall(node, self);
        break;
      default:
    }
    const callee = node.childForFieldName('function')?.text ?? '';
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    if (node.type === 'call_expression' && !KEEPS_NOTHING.test(callee)) note(given, args, self);
    else if (GIVES.test(node.type)) note(given, node.namedChildren, self);
    // What a constructor keeps is followed, as an object's property is.
    else if (node.type === 'new_expression') note(keeps, args, self);
    else if (/^(?:object|pair)$/.test(node.type)) note(keeps, node.namedChildren, self);
    if (node.type !== 'export_statement') return;
    const declared = node.childForFieldName('declaration')?.namedChildren ?? [];
    note(
      given,
      declared.flatMap((one) => one.childForFieldName('name') ?? []),
      self,
    );
  };
  const walk = (node: SyntaxNode, self?: Self): void => {
    const outer = step;
    const isList = LIST.test(node.type);
    if (!STEP.test(node.type)) step = undefined;
    const depth = scopes.enter(node);
    if (asked.has(node.startIndex)) answers.set(spanKey(node), heldBy(node, self));
    read(node, self);
    const type = /^class(?:_declaration)?$/.test(node.type)
      ? classAt.get(node.startIndex)
      : undefined;
    if (node.type === 'class' && type) for (const start of certainWrites(node)) certain.add(start);
    const isFunction = /^(?:function|generator_function)|^method_definition$/.test(node.type);
    for (const child of node.namedChildren) {
      if (isList) step = { list: node, at: child };
      if (child.type !== 'class_body') walk(child, isFunction ? undefined : self);
      else for (const member of child.namedChildren) walkMember(member, type, self);
    }
    scopes.path.length = depth;
    step = outer;
  };
  const walkMember = (member: SyntaxNode, type: ClassEntry | undefined, outer?: Self): void => {
    const own = thisPartsOf(member);
    const self = (own?.isStatic === false ? type : undefined) ?? null;
    selfAt.set(member.startIndex, self);
    const name = staticName(member);
    if (isClassField(member) && name !== undefined) {
      const value = member.childForFieldName('value');
      const held = value === null ? [] : heldBy(value, self);
      storeField(self, name, { held, isCertain: true });
    }
    const depth = scopes.enter(member);
    const ownParts = new Set(own?.parts.map(spanKey));
    for (const part of member.namedChildren) {
      walk(part, ownParts.has(spanKey(part)) ? self : outer);
    }
    scopes.path.length = depth;
  };
  walk(root);
  if (isOpaque) return opaque;

  /** The names written on each object no rule below lists them for, by its `objectKey`. */
  const written = new Map<string, Set<string>>();
  const isWritten = (key: string, name: string): boolean =>
    written.get(key)?.has(name) === true || written.get(key)?.has(ANY) === true;
  /**
   * `held` with every variable replaced by what it holds; a variable met again adds nothing. UNKNOWN when
   * the property read next, `next` after the last field, is one the file writes on that object.
   */
  const settle = (held: Held, next?: string, seen: ReadonlySet<string> = new Set()): Held =>
    held?.reduce<Held>((all, origin) => {
      const { by, key, path } = origin;
      if (by !== undefined && rebound.has(by)) return undefined;
      if (key === undefined) return union(all, [origin]);
      if (seen.has(key)) return all;
      const name = next === undefined ? undefined : (path[0] ?? next);
      if (name !== undefined && !objects.has(key) && isWritten(key, name)) return undefined;
      const inner = settle(writes.get(key), name, new Set(seen).add(key));
      return union(
        all,
        inner?.map((o) => ({ ...o, path: [...o.path, ...path] })),
      );
    }, []);

  // What the file writes on an object is listed under the INSTANCE, or under the field that holds it.
  const typeFqns = new Map([...classAt.values()].map(({ fqn, type }) => [type, `${fqn}=`]));
  /** The owner of the writes on what the one field of `origin` holds. */
  const holderOf = ({ type, path: [field = '(', extra] }: Origin): string | undefined => {
    if (type === undefined || extra !== undefined || field.startsWith('(')) return undefined;
    return type.endsWith('.') ? type : typeFqns.get(type);
  };
  const instances = new Map<number, Instance>();
  const instanceOf = ({ made, type, path }: Origin): Instance | undefined => {
    if (made === undefined || type === undefined || path.length > 0) return undefined;
    const known = instances.get(made) ?? { type, writes: [], isGiven: false };
    instances.set(made, known);
    return known;
  };
  const isDeleted = (name: string): boolean => deleted.has(name) || deleted.has(ANY);
  /** Whether `node` reads `this`, or an ALIAS of it. */
  const isSelfIn = (node: SyntaxNode): boolean =>
    selfOf(node) !== undefined || node.type === 'this' || node.namedChildren.some(isSelfIn);
  /** Whether every code that has the object has what `write` stores: nothing else ran since its `new`. */
  const isSure = ({ name, node: on, step: to }: OutsideWrite, { made }: Origin): boolean => {
    if (name === ANY || isDeleted(name)) return false;
    if (on.type === 'new_expression') return true;
    const { node, step: from } = madeAt.get(made ?? -1) ?? {};
    if (node === undefined || to === undefined || from?.list !== to.list) return false;
    // A constructor given `this` may keep its object in a field of it and call back at once.
    let maker: SyntaxNode | undefined = from.at;
    while (maker !== undefined && (maker.type !== 'new_expression' || maker.startIndex !== made)) {
      maker = maker.namedChildren.find(
        (c) => c.startIndex <= (made ?? -1) && (made ?? -1) < c.endIndex,
      );
    }
    if (maker?.childForFieldName('arguments')?.namedChildren.some(isSelfIn) === true) return false;
    // The statement that makes it may keep it too: `const x = (this.x = new X())`.
    let isOut = /\bthis\b|=.*=/s.test(from.at.text);
    return to.list.namedChildren
      .filter(({ startIndex: i }) => i > from.at.startIndex && i < to.at.startIndex)
      .every((statement) => {
        isOut ||= isValueIn(statement, node.text);
        return !isOut || !RUNS.test(statement.text);
      });
  };
  const onFields: (OutsideWrite & { readonly owner: string })[] = [];
  /** Whether `one`, in a constructor, is on what the same constructor always stored in `field` before. */
  const isAfter = (one: OutsideWrite, owner: string, field: string): boolean => {
    const stored = fields.get(owner.slice(0, -1))?.get(field) ?? [];
    const start = one.node.startIndex;
    return (
      one.isCertain &&
      !isDeleted(one.name) &&
      stored.length > 0 &&
      stored.every(({ isCertain, value }) => isCertain && (value?.startIndex ?? 0) < start)
    );
  };
  const loose = new Set<string>();
  for (const one of outside) {
    const { name, node, object, key, value } = one;
    // Nothing a call runs, nor a name is read from.
    const isIdle =
      value !== undefined && isNotCallable(value) && !/^(?:object|array)$/.test(value.type);
    const held = settle(object);
    let isListed = held !== undefined;
    for (const origin of held ?? []) {
      const instance = instanceOf(origin);
      const owner = holderOf(origin);
      if (isIdle && (instance ?? owner) !== undefined) continue;
      if (instance !== undefined) {
        const isCertain = held?.length === 1 && isSure(one, origin);
        instance.writes.push({ ...one, isCertain });
      } else if (owner !== undefined) {
        if (owner.endsWith('.') && placed.has(node.startIndex)) continue;
        const [field = ''] = origin.path;
        const isCertain = held?.length === 1 && isAfter(one, owner, field);
        onFields.push({ ...one, owner, name: `${field}.${name}`, isCertain });
      } else isListed = false;
    }
    if (isListed) continue;
    if (key !== undefined) written.set(key, (written.get(key) ?? new Set()).add(name));
    // A function or a literal is no instance.
    const isPlain = held?.every((o) => o.type === undefined && o.path.length === 0) === true;
    const field = propertyOf(node)?.name;
    if (field !== undefined && !isPlain) loose.add(`${field}.${name}`);
  }
  // What is written on an object through one variable is there under every other that holds it.
  const sameObject = (key: string, seen = new Set<string>()): ReadonlySet<string> => {
    if (seen.has(key)) return seen;
    seen.add(key);
    for (const origin of writes.get(key) ?? []) {
      if (origin.key !== undefined && origin.path.length === 0) sameObject(origin.key, seen);
    }
    return seen;
  };
  for (const [key, names] of [...written].map(([k, own]) => [k, [...own]] as const)) {
    for (const same of sameObject(key)) {
      written.set(same, new Set([...(written.get(same) ?? []), ...names]));
    }
  }
  /** The fields whose value the file gives away, by owner and name. */
  const givenFields = new Set<string>();
  for (const held of given) {
    for (const origin of settle(held) ?? []) {
      const instance = instanceOf(origin);
      const owner = holderOf(origin);
      if (instance !== undefined) instance.isGiven = true;
      else if (owner !== undefined) givenFields.add(`${owner}\n${origin.path[0] ?? ''}()`);
    }
  }
  const kept = new Map<number, number>();
  const ofFields = [...fields.values()].flatMap((byName) =>
    [...byName.values()].map((list) => list.flatMap(({ held }) => settle(held) ?? [])),
  );
  for (const held of [...ofFields, ...keeps.map((one) => settle(one) ?? [])]) {
    const makers = held.flatMap((origin) => (instanceOf(origin) && origin.made) ?? []);
    for (const made of new Set(makers)) kept.set(made, (kept.get(made) ?? 0) + 1);
  }
  for (const [made, count] of kept) {
    const instance = instances.get(made);
    if (instance !== undefined && count > 1) instance.isGiven = true;
  }
  /** The owner each INSTANCE some entry or site names is listed under. */
  const owners = new Map<number, string>();
  const taken = new Set<string>();
  /** The type of `origin`, or its INSTANCE when the file writes a name it is read by (any, with none asked). */
  const typeOf = (origin: Origin, next?: string): string | undefined => {
    const { made, type } = origin;
    const instance = made === undefined ? undefined : instances.get(made);
    if (made === undefined || instance === undefined) return type;
    const isRead = instance.writes.some(
      ({ name }) => next === undefined || name === next || name === ANY,
    );
    if (!isRead && !instance.isGiven) return type;
    const known = owners.get(made);
    if (known !== undefined) return known;
    const { path = [], ...under } = madeAt.get(made)?.spelled ?? {};
    let owner = '';
    for (let k = 0; owner === '' || taken.has(owner); k++) {
      const name = `${path[0] ?? 'new'}${k === 0 ? '' : `~${String(k)}`}`;
      owner = `${spell({ ...under, path: [name] })}=`;
    }
    owners.set(made, owner);
    taken.add(owner);
    return owner;
  };
  /** `held` as entries spell it; undefined when a part of it names no class and no object. */
  const toldOf = (held: Held): readonly Told[] | undefined =>
    held?.every(({ type }) => type !== undefined) === true
      ? held.map((origin) => ({
          type: typeOf(origin) ?? '',
          ...(origin.path.length > 0 && { path: origin.path }),
          ...(origin.open === true && { open: true as const }),
        }))
      : undefined;

  const out = [...refSites];
  for (const { index, held, own, isVariable } of receivers) {
    const site = out[index];
    const name = site?.nameParts.at(-1) ?? '';
    if (site === undefined || (own !== undefined && isWritten(own, name))) continue;
    const settled = (settle(held, name) ?? []).map((origin) => {
      const type = typeOf(origin, origin.path[0] ?? name);
      return { ...origin, ...(type !== undefined && { type }) };
    });
    const [builtin, ...more] = new Set(settled.map((origin) => origin.builtin));
    const isLiteral = settled.every(({ path }) => path.length === 0);
    if (isVariable && builtin !== undefined && more.length === 0 && isLiteral) {
      out[index] = { ...site, receiverBuiltin: builtin };
      continue;
    }
    const distinct = new Map(
      settled.map((o) => [[o.type, String(o.open), ...o.path].join('\n'), o]),
    );
    const types = new Set([...distinct.values()].flatMap(({ type }) => type ?? []));
    const [first, ...others] = distinct.values();
    if (first?.type === undefined || settled.some(({ type }) => type === undefined)) continue;
    if (others.length === 0) {
      const path = first.path.length > 0 && {
        receiverPath: first.path,
        ...(first.open === true && { receiverOpen: true as const }),
      };
      out[index] = { ...site, receiverType: first.type, ...path };
    } else if (settled.every(({ path }) => path.length === 0)) {
      const [type = '', ...more] = types;
      out[index] = {
        ...site,
        ...(more.length > 0 ? { receiverTypes: [...types] } : { receiverType: type }),
      };
    }
  }

  const values: TypeMember[] = [];
  const elsewhere = new Set<string>();
  for (const { name, object } of outside) {
    const isPlain = settle(object)?.every(
      ({ type, path }) => (type === undefined || type.endsWith('.')) && path.length === 0,
    );
    if (name !== ANY && isPlain !== true) elsewhere.add(name);
  }
  for (const [fqn, byName] of fields) {
    for (const [name, list] of byName) {
      // Each class the writes store, `''` for UNKNOWN, with whether every write that does is certain.
      const held = new Map<string, { readonly told: Told; readonly isSettled: boolean }>();
      for (const { held: stored, isCertain } of list) {
        for (const told of toldOf(settle(stored)) ?? [{}]) {
          const key = JSON.stringify(told);
          held.set(key, { told, isSettled: held.get(key)?.isSettled !== false && isCertain });
        }
      }
      // Only the class's own body can name `#f`.
      if (name.startsWith('#') && elsewhere.has(name))
        held.set('{}', { told: {}, isSettled: false });
      const isCertain = list.some((one) => one.isCertain) && { certain: true as const };
      const base = { ...valueOf(fqn, name), ...isCertain };
      const settled = { settled: true as const };
      if (held.size === 0) {
        values.push({ ...base, nullable: true, ...(list.every((w) => w.isCertain) && settled) });
      }
      for (const { told, isSettled } of held.values()) {
        values.push({ ...base, ...told, ...(isSettled && settled) });
      }
    }
  }
  const others = [...[...elsewhere].filter((name) => !name.startsWith('#')), ...loose];
  for (const name of others.toSorted()) values.push(valueOf(ANY, name));
  const heldAt = new Map<string, readonly Told[]>();
  for (const [key, held] of answers) {
    const told = toldOf(settle(held));
    if (told !== undefined) heldAt.set(key, told);
  }
  /** What a write stores, as entries spell it. */
  const storedBy = ({
    name,
    value,
    held,
    spelled,
  }: OutsideWrite): readonly Partial<TypeMember>[] => {
    if (value === undefined || name === ANY) return [{}];
    if (isFunctionValue(value) || /^(?:pair|method_definition)$/.test(value.type)) {
      const fqn = symbolOf(value, spelled);
      return [fqn === undefined ? {} : { fqn }];
    }
    const stored = storedAt.get(value.startIndex);
    return stored === undefined ? (toldOf(settle(held)) ?? [{}]) : [stored];
  };
  const entries = new Map<string, TypeMember>();
  const list = (
    typeFqn: string,
    name: string,
    more: Partial<TypeMember>,
    isCertain = false,
  ): void => {
    const entry: TypeMember = {
      typeFqn,
      name,
      kind: more.fqn === undefined ? 'property' : 'method',
      static: true,
      ...(more.fqn === undefined && { overwritten: true }),
      ...more,
      ...(isCertain && { certain: true }),
    };
    entries.set(JSON.stringify(entry), entry);
  };
  const listAll = (owner: string, on: readonly OutsideWrite[]): void => {
    for (const one of on) {
      for (const stored of storedBy(one)) list(owner, one.name, stored, one.isCertain);
    }
  };
  for (const one of onFields) listAll(one.owner, [one]);
  for (const key of givenFields) {
    const [owner = '', name = ''] = key.split('\n');
    list(owner, name, {});
  }
  // An INSTANCE may hold another, which is listed in its turn.
  for (const [made, owner] of owners) {
    const { type = '', isGiven = false, writes: on = [] } = instances.get(made) ?? {};
    list(owner, '', { type, ...(!isGiven && { settled: true }) });
    listAll(owner, on);
  }
  values.push(...entries.values());
  return { refSites: out, values, heldAt };
}
