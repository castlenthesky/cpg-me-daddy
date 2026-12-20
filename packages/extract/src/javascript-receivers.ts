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
// - anything else is UNKNOWN.
// A variable holds the values of all its WRITES, wherever they stand: its declarators, its assignments
// and `||=`, `??=` and `&&=`. Any other write (a destructuring, a loop's variable, `x += 1`, `x++`) is
// UNKNOWN, as is a parameter and a catch variable. No order is read: a call before the first write throws.
//
// SITES. A `call` site `e.m()` carries what e holds, when nothing in it is UNKNOWN: one class as
// `receiverType`, with the fields in between as `receiverPath`; several classes, with no field in
// between, as `receiverTypes`. Not when the file writes m (or a name it does not tell) on the variable e
// names or on another variable that holds the same object, nor on a site that already has a
// `receiverObject` or a `thisMethod`, nor on `self.m()`, self an ALIAS: that is the call `this.m()`. What
// the file writes on the variable an OBJECT's own literal makes is in that OBJECT's entries instead.
//
// FIELD VALUES (`ExtractedFile.typeMembers`, after every other entry). For a class C with SYMBOL `C#`, the
// owner `C#=` lists each instance field f that C declares or writes on `this` or an ALIAS of it: an entry per class its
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
// the file does not connect with it; a computed name written on an object the file does not tell; and a
// subclass that writes a base's field, which the base's own code then reads.

import type { RefSite, SyntaxNode, ThisAliases, TypeMember } from './contract';
import {
  certainWrites,
  classesIn,
  extendsClauseOf,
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
import { boundTo, type FileObjects, type HeldAt, literalOf, type Told } from './object-shapes';

/**
 * Something an expression may hold: an object of a class, what the variable `key` holds, or (neither) a
 * value that is no instance; then a chain of fields read from it. `by` is the binding that names the class.
 */
interface Origin {
  readonly type?: string;
  readonly by?: string;
  readonly key?: string;
  readonly path: readonly string[];
}

/** `undefined`: UNKNOWN. */
type Held = readonly Origin[] | undefined;

/** A class declaration: its SYMBOL, and how a reader finds it: its name, or the SYMBOL of one in a function. */
interface ClassEntry {
  readonly fqn: string;
  readonly type: string;
}

/** What `this` is: an object of a class, null for a class's other `this`, undefined for any other. */
type Self = ClassEntry | null | undefined;

interface FieldWrite {
  readonly held: Held;
  readonly isCertain: boolean;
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

/** `held` as entries spell it; undefined when a part of it names no class and no object. */
const toldOf = (held: Held): readonly Told[] | undefined =>
  held?.every(({ type }) => type !== undefined) === true
    ? held.map(({ type = '', path }) => ({ type, ...(path.length > 0 && { path }) }))
    : undefined;

const valueOf = (typeFqn: string, name: string): TypeMember => ({
  typeFqn: `${typeFqn}=`,
  name,
  kind: 'property',
  static: false,
  overwritten: true,
});

/** The names a call of a WRITER spells out in what it is given after the object. */
const namesGiven = (args: readonly SyntaxNode[]): readonly string[] => {
  const name = stringText(args[0] ?? null);
  if (name !== undefined) return [name];
  return args.flatMap((arg) =>
    arg.type === 'object'
      ? arg.namedChildren.map((entry) => {
          const key = entry.childForFieldName('key') ?? entry.childForFieldName('name') ?? entry;
          const isOpen = /^(?:spread_element|computed_property_name)$/.test(key.type);
          return isOpen ? ANY : (stringText(key) ?? key.text);
        })
      : [ANY],
  );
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
  { objectAt, wanted, early }: FileObjects = { objectAt: new Map(), wanted: [], early: new Set() },
): JavaScriptReceivers {
  // Code in a damaged part of the tree, or that `eval` runs, may write what the rest reads.
  const opaque = {
    refSites,
    values: [...typeFqnAt.values()].map((fqn) => valueOf(fqn, ANY)),
    heldAt: new Map(),
  };
  if (root.hasError === true) return opaque;
  const sites = new Map<string, number>();
  for (const [index, { kind, position, receiverObject, thisMethod }] of refSites.entries()) {
    if (kind !== 'call' || receiverObject !== undefined || thisMethod !== undefined) continue;
    const start = `${String(position.row)}:${String(position.column)}`;
    if (!early.has(start)) sites.set(start, index);
  }
  const classes = new Map<string, ClassEntry>();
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
    if (ofModule.has(spanKey(decl))) classes.set(at(name), { fqn, type: name.text });
    else if (extendsClauseOf(decl) === undefined) classes.set(at(name), { fqn, type: fqn });
    for (const start of certainWrites(decl)) certain.add(start);
    const ctor = decl.childForFieldName('body')?.namedChildren.find(isConstructor);
    const given = ctor?.childForFieldName('parameters')?.namedChildren ?? [];
    for (const [i, param] of given.filter(({ type }) => type !== 'comment').entries()) {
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
  /** The names written on each object of the file, by its `objectKey`. */
  const written = new Map<string, Set<string>>();
  const outside: { readonly name: string; readonly object: Held }[] = [];
  const receivers: {
    readonly index: number;
    readonly held: Held;
    readonly own: string | undefined;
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
    return entry && [{ type: entry.type, ...named, path: [] }];
  };
  const heldByName = (name: string): Held => {
    const key = variableOf(name);
    if (key !== undefined) return [{ key, path: [] }];
    const [only, other] = bindingsOf(name);
    const param = other === undefined ? params.get(only?.nameNode.startIndex ?? -1) : undefined;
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
    if (isNotCallable(node) || isFunctionValue(node)) return PLAIN;
    const part = (field: string): Held => heldBy(node.childForFieldName(field), self);
    switch (node.type) {
      case 'new_expression':
        return classOf(node.childForFieldName('constructor'));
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
        return self ? [{ type: self.type, path: [] }] : undefined;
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
    outside.push({ name, object: heldBy(object, self) });
    const key = objectKey(object);
    if (key !== undefined) written.set(key, (written.get(key) ?? new Set()).add(name));
  };
  /** `raw`, an assignment's target or (`isDeclared`) a declarator's name, is given `held`. */
  const write = (
    raw: SyntaxNode | null,
    held: Held,
    self?: Self,
    { isCertain = false, isDeclared = false } = {},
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
      return;
    }
    const property = propertyOf(target);
    if (property !== undefined) {
      store(property.object, property.name ?? ANY, { held, isCertain }, self);
      return;
    }
    const { type } = target;
    const inner =
      type === 'pair_pattern' ? 'value' : type.endsWith('assignment_pattern') ? 'left' : '';
    const parts = inner === '' ? target.namedChildren : [target.childForFieldName(inner)];
    for (const part of parts) write(part, undefined, self, { isDeclared });
  };

  const readCall = (node: SyntaxNode, self?: Self): void => {
    const callee = unwrap(node.childForFieldName('function') ?? node);
    if (callee.type === 'identifier' && callee.text === 'eval') isOpaque = true;
    const property = callee.childForFieldName('property');
    const object = callee.childForFieldName('object');
    if (property === null || object === null) return;
    const [given, ...args] = (node.childForFieldName('arguments')?.namedChildren ?? []).map(unwrap);
    if (given !== undefined && object.type === 'identifier' && WRITER.test(callee.text)) {
      const unknown = { held: undefined, isCertain: false };
      for (const name of namesGiven(args)) store(given, name, unknown, self);
    }
    const index = sites.get(at(property));
    const receiver = unwrap(object);
    // `this.m()` is class-this.ts's.
    if (index === undefined || receiver.type === 'this' || selfOf(receiver) !== undefined) return;
    receivers.push({ index, held: heldBy(receiver, self), own: memberKey(receiver) });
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
        const held = heldBy(node.childForFieldName('right'), self);
        write(node.childForFieldName('left'), held, self, { isCertain });
        break;
      }
      case 'augmented_assignment_expression': {
        const isLogical = /^(?:\|\||&&|\?\?)=$/.test(
          node.childForFieldName('operator')?.text ?? '',
        );
        const held = isLogical ? heldBy(node.childForFieldName('right'), self) : undefined;
        write(node.childForFieldName('left'), held, self);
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
  };
  const walk = (node: SyntaxNode, self?: Self): void => {
    const depth = scopes.enter(node);
    if (asked.has(node.startIndex)) answers.set(spanKey(node), heldBy(node, self));
    read(node, self);
    const name = node.type === 'class_declaration' ? node.childForFieldName('name') : null;
    const type = name === null ? undefined : classes.get(at(name));
    const isFunction = /^(?:function|generator_function)|^method_definition$/.test(node.type);
    for (const child of node.namedChildren) {
      if (child.type !== 'class_body') walk(child, isFunction ? undefined : self);
      else for (const member of child.namedChildren) walkMember(member, type, self);
    }
    scopes.path.length = depth;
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

  const out = [...refSites];
  for (const { index, held, own } of receivers) {
    const site = out[index];
    const name = site?.nameParts.at(-1) ?? '';
    if (site === undefined || (own !== undefined && isWritten(own, name))) continue;
    const settled = settle(held, name) ?? [];
    const distinct = new Map(settled.map((o) => [[o.type, ...o.path].join('\n'), o]));
    const types = [...distinct.values()].flatMap(({ type }) => type ?? []);
    const [first, ...others] = distinct.values();
    if (first?.type === undefined || types.length < distinct.size) continue;
    if (others.length === 0) {
      const path = first.path.length > 0 && { receiverPath: first.path };
      out[index] = { ...site, receiverType: first.type, ...path };
    } else if (settled.every(({ path }) => path.length === 0)) {
      out[index] = { ...site, receiverTypes: types };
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
      for (const { held: given, isCertain } of list) {
        const settled = settle(given);
        for (const told of toldOf(settled) ?? [{}]) {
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
  for (const name of [...elsewhere].toSorted()) {
    if (!name.startsWith('#')) values.push(valueOf(ANY, name));
  }
  const heldAt = new Map<string, readonly Told[]>();
  for (const [key, held] of answers) {
    const told = toldOf(settle(held));
    if (told !== undefined) heldAt.set(key, told);
  }
  return { refSites: out, values, heldAt };
}
