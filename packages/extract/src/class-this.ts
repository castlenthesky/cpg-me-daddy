// BMO-174 (controller decisions 496 to 503): what a class's own code says about the members its `this`
// and `super` reach, in TypeScript, TSX and JavaScript, read from the syntax tree alone.
// - A THIS REGION of a class body (C-EXTRACT, RefSite.thisMethod): a method, accessor or constructor, a
//   class field's initializer and a static block, through arrow functions only (ECMA-262 15.7.14: an
//   initializer runs with the instance, or for a static field the class, as `this`).
// - The names those regions OVERWRITE (`thisWritesOf`): `this.N = ..` makes an own property, which is
//   read before any prototype (10.1.8.1), so a method N of the class is not what `this.N()` runs. One
//   write keeps the method: `this.N = this.N.bind(this, ..)`; and a call that runs before every write
//   still reads it (`runsBefore`).
// - `classThisOf` puts both on the call sites Pass B and typescript-receivers.ts made.
// An ALIAS of such a `this` (this-aliases.ts) counts as `this` in both, in the functions and classes inside
// the region too; code in one of those runs at any time, so a write there is never a certain one.
// A MAY-ALIAS (loop 13, sprint 13P) counts for the names overwritten alone, as a write that may not happen.

import type { RefSite, SyntaxNode, ThisAliases, ThisParts } from './contract';

/** Nodes whose code has a `this` of its own, an object literal's `method_definition` included. */
const OWN_THIS: ReadonlySet<string> = new Set([
  'function_declaration',
  'function_expression',
  'generator_function_declaration',
  'generator_function',
  'method_definition',
  'class_body',
  // A decorator runs with the `this` outside the class.
  'decorator',
  'ERROR',
]);

/** Nodes that hold one expression and leave its value as it is (`type_assertion` holds it last). */
const WRAPPERS: ReadonlySet<string> = new Set([
  'parenthesized_expression',
  'non_null_expression',
  'as_expression',
  'satisfies_expression',
  'type_assertion',
]);

const namedParts = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter((child) => child.type !== 'comment');

/** Unnamed source text inside `node` before `before`, with intervening named children cut out. */
export function unnamedPrefix(node: SyntaxNode, before: SyntaxNode): string {
  const limit = before.startIndex - node.startIndex;
  if (limit <= 0) return '';
  let cursor = 0;
  let result = '';
  for (const child of node.namedChildren) {
    const start = child.startIndex - node.startIndex;
    if (start >= limit) break;
    const end = Math.min(child.endIndex - node.startIndex, limit);
    if (start > cursor) {
      result += `${node.text.slice(cursor, start)} `;
    }
    cursor = Math.max(cursor, end);
  }
  return result + node.text.slice(cursor, limit);
}

/** A member's name node: the typescript grammar's `name`, the javascript field's `property`. */
export function memberNameOf(member: SyntaxNode): SyntaxNode | null {
  return member.childForFieldName('name') ?? member.childForFieldName('property');
}

/** A member's static name: an identifier, a `#` name, or a string (computed or not). */
export function staticName(member: SyntaxNode): string | undefined {
  const node = memberNameOf(member);
  if (node === null) return undefined;
  const inner = node.type === 'computed_property_name' ? namedParts(node)[0] : node;
  if (inner?.type === 'string') return inner.text.slice(1, -1);
  return inner === node ? node.text : undefined;
}

export function isClassField(member: SyntaxNode): boolean {
  return member.type === 'public_field_definition' || member.type === 'field_definition';
}

/**
 * The computed names of the members a `class_body` makes, in order. They run once, where the class stands, with
 * the `this` around it (ECMA-262 15.7.14, 13.2.5.4). The name of one that `makesNoMember` never runs.
 */
export function computedNamesIn(body: SyntaxNode | null): readonly SyntaxNode[] {
  return (body?.namedChildren ?? [])
    .filter((member) => member.type === 'method_definition' || isClassField(member))
    .flatMap((member) => {
      const name = memberNameOf(member);
      const isMade = name !== null && !makesNoMember(member);
      return isMade && name.type === 'computed_property_name' ? [name] : [];
    });
}

/** Whether a node declares a member that no code makes: a signature, or an abstract or `declare` field with no decorator. */
export function makesNoMember(member: SyntaxNode): boolean {
  if (/^(?:abstract_)?(?:method|property)_signature$/.test(member.type)) return true;
  const name = isClassField(member) ? memberNameOf(member) : null;
  // tsc's `experimentalDecorators` runs the name for a decorated one.
  const isDecorated = member.namedChildren.some(({ type }) => type === 'decorator');
  return (
    name !== null && !isDecorated && /\b(?:abstract|declare)\b/.test(unnamedPrefix(member, name))
  );
}

export function isStatic(member: SyntaxNode): boolean {
  const name = memberNameOf(member);
  return name !== null && /\bstatic\b/.test(unnamedPrefix(member, name));
}

/** Whether a class member is the constructor. */
export function isConstructor(member: SyntaxNode): boolean {
  const isComputed = memberNameOf(member)?.type === 'computed_property_name';
  return staticName(member) === 'constructor' && !isComputed && !isStatic(member);
}

/** Whether a constructor's parameter declares a property of the class too (TypeScript only). */
export function isParameterProperty(param: SyntaxNode): boolean {
  const pattern = param.childForFieldName('pattern');
  return (
    pattern !== null &&
    (param.namedChildren.some((c) => /^(?:accessibility|override)_modifier$/.test(c.type)) ||
      /\breadonly\b/.test(unnamedPrefix(param, pattern)))
  );
}

/**
 * The `extends` clause of a class or interface declaration, if any (decision 419); in the javascript
 * grammar, whose class_heritage holds the base directly, the class_heritage. `typeBasesOf` lists an
 * entry exactly for a top-level declaration that has one, and every inherited `this` and `super` form
 * is gated on the same test, so they cannot disagree.
 */
export function extendsClauseOf(decl: SyntaxNode): SyntaxNode | undefined {
  if (decl.type === 'interface_declaration') {
    return decl.namedChildren.find((child) => child.type === 'extends_type_clause');
  }
  const heritage = decl.namedChildren.find((child) => child.type === 'class_heritage');
  const clause = heritage?.namedChildren.find((child) => child.type === 'extends_clause');
  if (clause !== undefined) return clause;
  return heritage?.namedChildren.some((child) => child.type === 'implements_clause') === true
    ? undefined
    : heritage;
}

/** Whether a node is the class's `this`, by that word or by an ALIAS (this-aliases.ts). */
type IsThis = (node: SyntaxNode) => boolean;

/** Where code of a this region stands, and when it runs. */
interface ThisPlace {
  readonly isStatic: boolean;
  /**
   * For code that runs once, while the instance (or the class) is made: its step in that order, a field
   * initializer 0 and the constructor 1 (static fields and blocks 0). Absent for any other code, an
   * arrow function's included: it may run at any time.
   */
  readonly step?: number;
  /** The start of the outermost loop of that code around this node. */
  readonly loop?: number;
  /** A method whose `this: T` parameter makes `this` a T: only its `super` is the class's. */
  readonly otherThis?: true;
  /** In a function or class inside the member: its own `this` is another, and only an ALIAS is C's. */
  readonly isNested: boolean;
  readonly isThis: IsThis;
  /** `isThis`, or a variable that may hold that `this` among other values (`ThisAliases.may`). */
  readonly mayBeThis: IsThis;
}

const LOOPS: ReadonlySet<string> = new Set([
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
]);

/** T of a method's `this: T` parameter (decision 420), or undefined when it has none. */
function thisParamType(method: SyntaxNode): string | undefined {
  const params = method.childForFieldName('parameters');
  const first = params === null ? undefined : namedParts(params)[0];
  if (first?.childForFieldName('pattern')?.type !== 'this') return undefined;
  const annotation = first.childForFieldName('type');
  const type = annotation === null ? undefined : namedParts(annotation)[0];
  return (type?.type === 'generic_type' ? type.childForFieldName('name') : type)?.text ?? '';
}

/** REAL: `LanguageAdapter.thisPartsOf` (BMO-174), for any member. */
export function thisPartsOf(member: SyntaxNode): ThisParts | undefined {
  const at = (...fields: readonly string[]): readonly SyntaxNode[] =>
    fields.map((f) => member.childForFieldName(f)).filter((part) => part !== null);
  if (member.type === 'class_static_block') return { isStatic: true, parts: at('body') };
  if (isClassField(member)) return { isStatic: isStatic(member), parts: at('value') };
  return member.type === 'method_definition'
    ? { isStatic: isStatic(member), parts: at('parameters', 'body') }
    : undefined;
}

/**
 * Calls `at` for each node of the class `decl` that a this region holds and, when the file has an ALIAS
 * (this-aliases.ts), for each node of the functions and classes inside one.
 */
function walkThisRegions(
  decl: SyntaxNode,
  aliases: ThisAliases,
  at: (node: SyntaxNode, place: ThisPlace) => void,
): void {
  for (const member of decl.childForFieldName('body')?.namedChildren ?? []) {
    const own = thisPartsOf(member);
    if (own === undefined) continue;
    const isAlias = (node: SyntaxNode): boolean => homeOf(aliases, node) === member.startIndex;
    const isMay = (node: SyntaxNode): boolean =>
      node.type === 'identifier' &&
      aliases.may?.get(node.startIndex)?.has(member.startIndex) === true;
    const mayBeAlias = (node: SyntaxNode): boolean => isAlias(node) || isMay(node);
    /** The computed names of the classes inside, read with the member's own `this`. */
    const read = new Set<number>();
    const walk = (node: SyntaxNode, place: ThisPlace): void => {
      if (node.type === 'computed_property_name' && read.has(node.startIndex)) return;
      const isOther = OWN_THIS.has(node.type);
      if (node.type === 'class_body') {
        const names = computedNamesIn(node);
        for (const name of names) walk(name, place);
        for (const { startIndex } of names) read.add(startIndex);
      }
      if (isOther && aliases.size === 0 && aliases.may === undefined) return;
      at(node, place);
      let inner = place;
      if (isOther || node.type === 'arrow_function') {
        const { step: _step, loop: _loop, ...rest } = place;
        inner = isOther
          ? { ...rest, isNested: true, isThis: isAlias, mayBeThis: mayBeAlias }
          : rest;
      } else if (LOOPS.has(node.type) && place.step !== undefined && place.loop === undefined) {
        inner = { ...place, loop: node.startIndex };
      }
      for (const child of node.namedChildren) walk(child, inner);
    };
    const isMethod = member.type === 'method_definition';
    const thisType = isMethod ? thisParamType(member) : undefined;
    const other = thisType !== undefined && thisType !== decl.childForFieldName('name')?.text;
    const place: ThisPlace = {
      isStatic: own.isStatic,
      isNested: false,
      isThis: (node) => node.type === 'this' || isAlias(node),
      mayBeThis: (node) => node.type === 'this' || mayBeAlias(node),
      ...(isMethod ? (isConstructor(member) ? { step: 1 } : {}) : { step: 0 }),
      ...(other ? { otherThis: true as const } : {}),
    };
    for (const part of own.parts) walk(part, place);
  }
}

/** The HOME (this-aliases.ts) whose `this` the variable `node` names, by its start. */
export const homeOf = (aliases: ThisAliases, node: SyntaxNode): number | undefined =>
  node.type === 'identifier' ? aliases.get(node.startIndex) : undefined;

export function unwrap(node: SyntaxNode): SyntaxNode {
  let current = node;
  while (WRAPPERS.has(current.type)) {
    const parts = namedParts(current);
    const inner = current.type === 'type_assertion' ? parts.at(-1) : parts[0];
    if (inner === undefined) return current;
    current = inner;
  }
  return current;
}

/** The value an assignment gives: the last right side of a chain (`a = b = v`), unwrapped. */
export function finalValue(raw: SyntaxNode): SyntaxNode {
  let value = unwrap(raw);
  while (value.type === 'assignment_expression') {
    const right = value.childForFieldName('right');
    if (right === null) return value;
    value = unwrap(right);
  }
  return value;
}

/** Values that hold no function and that no call can run. */
export const HOLDS_NOTHING =
  /^(?:number|string|template_string|true|false|null|undefined|regex|unary_expression)$/;

/** Whether no call can run `value`: one that reads it throws, so writing it adds no target. */
export const isNotCallable = (node: SyntaxNode): boolean => {
  const { type } = node;
  // Any other operator gives a string, a number, a bigint or a boolean (ECMA-262 13.10, 13.11, 13.15.3).
  return type === 'binary_expression'
    ? !/^(?:&&|\|\||\?\?)$/.test(node.childForFieldName('operator')?.text ?? '&&')
    : HOLDS_NOTHING.test(type) || type === 'object' || type === 'array';
};

/** `null`, `undefined` or `void 0`. The text of a large node is costly to read, so its type comes first. */
export const isNullish = (node: SyntaxNode): boolean =>
  /^(?:null|undefined)$/.test(node.type) ||
  (node.type === 'unary_expression' && node.text === 'void 0');

export function isFunctionValue(node: SyntaxNode): boolean {
  return /^(?:arrow_function|function_expression|generator_function)$/.test(node.type);
}

/** The text of a quoted string. */
export const stringText = (node: SyntaxNode | null): string | undefined =>
  node?.type === 'string' ? node.text.slice(1, -1) : undefined;

/** The object and the property name of `o.p` or `o['p']`; no `name` for `o[k]`. */
export function propertyOf(
  node: SyntaxNode,
): { readonly object: SyntaxNode; readonly name: string | undefined } | undefined {
  const object = node.childForFieldName('object');
  if (object === null) return undefined;
  const name =
    node.type === 'member_expression'
      ? node.childForFieldName('property')?.text
      : stringText(node.childForFieldName('index'));
  return { object: unwrap(object), name };
}

/** N of `this.N` or `this['N']`. */
function thisProperty(raw: SyntaxNode | null, isThis: IsThis): string | undefined {
  if (raw === null) return undefined;
  const node = unwrap(raw);
  const object = node.childForFieldName('object');
  if (object === null || !isThis(unwrap(object))) return undefined;
  if (node.type === 'member_expression') return node.childForFieldName('property')?.text;
  const index = node.childForFieldName('index');
  return index?.type === 'string' ? index.text.slice(1, -1) : undefined;
}

/** The names an assignment target writes on `this`, a destructuring pattern's included. */
function targetsOf(raw: SyntaxNode | null, isThis: IsThis): readonly string[] {
  if (raw === null) return [];
  const node = unwrap(raw);
  const name = thisProperty(node, isThis);
  if (name !== undefined) return [name];
  switch (node.type) {
    case 'array_pattern':
    case 'object_pattern':
    case 'rest_pattern':
      return node.namedChildren.flatMap((child) => targetsOf(child, isThis));
    case 'pair_pattern':
      return targetsOf(node.childForFieldName('value'), isThis);
    case 'assignment_pattern':
    case 'object_assignment_pattern':
      return targetsOf(node.childForFieldName('left'), isThis);
    default:
      return [];
  }
}

/** N of `this.N.bind(this, ..)`, which runs the body of N. */
function boundName(value: SyntaxNode | null, isThis: IsThis): string | undefined {
  const call = value === null ? null : unwrap(value);
  const callee = call?.type === 'call_expression' ? call.childForFieldName('function') : null;
  const args = call?.childForFieldName('arguments') ?? null;
  const first = args === null ? undefined : namedParts(args)[0];
  return callee?.type === 'member_expression' &&
    callee.childForFieldName('property')?.text === 'bind' &&
    first !== undefined &&
    isThis(first)
    ? thisProperty(callee.childForFieldName('object'), isThis)
    : undefined;
}

function writtenBy(node: SyntaxNode, isThis: IsThis): readonly string[] {
  switch (node.type) {
    case 'assignment_expression': {
      const left = node.childForFieldName('left');
      const name = thisProperty(left, isThis);
      return name !== undefined && boundName(node.childForFieldName('right'), isThis) === name
        ? []
        : targetsOf(left, isThis);
    }
    case 'augmented_assignment_expression':
    case 'for_in_statement':
      return targetsOf(node.childForFieldName('left'), isThis);
    case 'update_expression':
      return targetsOf(node.childForFieldName('argument'), isThis);
    default:
      return [];
  }
}

/** One write of a name on `this`: the last offset of its step before it, or neither (any time). */
interface ThisWrite {
  readonly step?: number;
  readonly from?: number;
  /** V of a plain `this.N = V`, a chain's last one; absent for any other write. */
  readonly value?: SyntaxNode;
  /** N when V is the member N of the same `this`, as it is or bound to it. */
  readonly member?: string | undefined;
  /** No code of the class can read N before it (`certainWrites`). */
  readonly certain?: true;
}

/** The names a class OVERWRITES (C-EXTRACT, `RefSite.thisMethod`), each with its writes, in source order. */
export interface ThisWrites {
  readonly instance: ReadonlyMap<string, readonly ThisWrite[]>;
  readonly static: ReadonlyMap<string, readonly ThisWrite[]>;
}

/**
 * The starts of the assignments that every object of the class gets before a method of it can run:
 * statements of the constructor itself, up to the first that may return, that calls a method of `this`
 * or `super`, or that gives a call `this` (but for `f.bind(this, ..)`) or an arrow function that calls
 * one. A variable the constructor gives `this` counts as `this`.
 * Parameter defaults and field initializers run before them.
 */
export function certainWrites(decl: SyntaxNode): ReadonlySet<number> {
  // `this`, and each variable the constructor gives it (`const self = this`).
  const names = new Set(['this']);
  const isThis = (node: SyntaxNode | null): boolean =>
    node !== null && /^(?:this|identifier)$/.test(node.type) && names.has(node.text);
  /** Whether `node`, what a call is given, holds `this` itself: `this`, `{ owner: this }`, `[this]`. */
  const holdsThis = (node: SyntaxNode): boolean =>
    isThis(unwrap(node)) ||
    (/^(?:arguments|array|object|pair|spread_element)$/.test(node.type) &&
      namedParts(node).some(holdsThis));
  const runsOwnCode = (node: SyntaxNode, inArrow = false): boolean => {
    if (OWN_THIS.has(node.type)) return false;
    if (node.type === 'return_statement' && !inArrow) return true;
    const name = node.type === 'variable_declarator' ? node.childForFieldName('name') : null;
    const value = name?.type === 'identifier' ? node.childForFieldName('value') : null;
    if (name !== null && value !== null && isThis(unwrap(value))) names.add(name.text);
    const callee = node.type === 'call_expression' ? node.childForFieldName('function') : null;
    const target = callee === null ? null : unwrap(callee);
    const object = target?.childForFieldName('object') ?? null;
    if (object !== null && (object.type === 'super' || isThis(unwrap(object)))) return true;
    const args = node.childForFieldName('arguments');
    const isBind = target?.childForFieldName('property')?.text === 'bind';
    if (args !== null && !isBind && holdsThis(args)) return true;
    return node.namedChildren.some((child) => {
      const isGiven = node.type === 'arguments';
      // Any function a call is given may name `this` by another name.
      if (isGiven && names.size > 1 && child.type === 'function_expression') {
        return child.namedChildren.some((part) => runsOwnCode(part, true));
      }
      if (child.type !== 'arrow_function') return runsOwnCode(child, inArrow);
      return isGiven && runsOwnCode(child, true);
    });
  };
  const out = new Set<number>();
  const members = decl.childForFieldName('body')?.namedChildren ?? [];
  const ctor = members.find((m) => isConstructor(m) && m.childForFieldName('body') !== null);
  for (const step of [
    ...(ctor?.childForFieldName('parameters')?.namedChildren ?? []),
    ...members.filter((member) => isClassField(member) && !isStatic(member)),
    ...(ctor?.childForFieldName('body')?.namedChildren ?? []),
  ]) {
    if (runsOwnCode(step)) break;
    let node = step.type === 'expression_statement' ? namedParts(step)[0] : undefined;
    while (node?.type === 'assignment_expression') {
      out.add(node.startIndex);
      node = unwrap(node.childForFieldName('right') ?? step);
    }
  }
  return out;
}

/** Whether the class's body, or a constructor's parameter, declares a field `name` of the placement. */
export function declaresField(decl: SyntaxNode, name: string, inStatic: boolean): boolean {
  const members = decl.childForFieldName('body')?.namedChildren ?? [];
  return members.some((member) =>
    isConstructor(member)
      ? !inStatic &&
        member
          .childForFieldName('parameters')
          ?.namedChildren.some(
            (param) =>
              isParameterProperty(param) && param.childForFieldName('pattern')?.text === name,
          ) === true
      : isClassField(member) && isStatic(member) === inStatic && staticName(member) === name,
  );
}

/** The class declarations in `node`, nested ones included, in source order. */
export function classesIn(node: SyntaxNode): readonly SyntaxNode[] {
  const isClass = /^(?:abstract_)?class_declaration$/.test(node.type);
  return [...(isClass ? [node] : []), ...node.namedChildren.flatMap(classesIn)];
}

export function thisWritesOf(decl: SyntaxNode, aliases: ThisAliases): ThisWrites {
  const certain = certainWrites(decl);
  const writes = {
    instance: new Map<string, ThisWrite[]>(),
    static: new Map<string, ThisWrite[]>(),
  };
  walkThisRegions(decl, aliases, (node, place) => {
    if (place.otherThis === true) return;
    const into = place.isStatic ? writes.static : writes.instance;
    const sure = new Set(writtenBy(node, place.isThis));
    for (const name of writtenBy(node, place.mayBeThis)) {
      const isSure = sure.has(name);
      const isThis = isSure ? place.isThis : place.mayBeThis;
      // A loop may run the write before the code in front of it.
      const loop = place.loop ?? (node.type === 'for_in_statement' ? node.startIndex : undefined);
      const isPlain =
        node.type === 'assignment_expression' &&
        thisProperty(node.childForFieldName('left'), isThis) === name;
      const right = isPlain ? node.childForFieldName('right') : null;
      const value = right === null ? undefined : finalValue(right);
      const write: ThisWrite = {
        ...(isSure &&
          place.step !== undefined && { step: place.step, from: loop ?? node.endIndex }),
        ...(value !== undefined && {
          value,
          member: thisProperty(value, isThis) ?? boundName(value, isThis),
        }),
        ...(isSure && isPlain && certain.has(node.startIndex) ? { certain: true as const } : {}),
      };
      const known = into.get(name);
      if (known === undefined) into.set(name, [write]);
      else known.push(write);
    }
  });
  // What only code that may never run replaces, by what no call can run, is all that a call can run.
  for (const names of [writes.instance, writes.static]) {
    for (const [name, list] of names) {
      const isHarmless = list.every(
        ({ step, value }) => step === undefined && value !== undefined && isNotCallable(value),
      );
      if (isHarmless) names.delete(name);
    }
  }
  return writes;
}

/** Whether `node` runs before every one of `writes`, so that it still reads the method. */
function runsBefore(node: SyntaxNode, place: ThisPlace, writes: readonly ThisWrite[]): boolean {
  const { step } = place;
  if (step === undefined) return false;
  return writes.every(
    (write) =>
      write.step !== undefined &&
      write.from !== undefined &&
      (step < write.step || (step === write.step && node.startIndex < write.from)),
  );
}

/** The names a class body declares in one placement, a constructor's parameter properties included. */
interface DeclaredNames {
  readonly all: ReadonlySet<string>;
  /** Those it spells as a string, `['N']` included: no node stands for them. */
  readonly strings: ReadonlySet<string>;
}

function declaredNames(body: SyntaxNode, inStatic: boolean): DeclaredNames {
  const all = new Set<string>();
  const strings = new Set<string>();
  for (const member of body.namedChildren) {
    const name = staticName(member);
    if (name === undefined || isStatic(member) !== inStatic) continue;
    all.add(name);
    if (memberNameOf(member)?.text !== name) strings.add(name);
    if (!isConstructor(member)) continue;
    for (const param of member.childForFieldName('parameters')?.namedChildren ?? []) {
      if (isParameterProperty(param)) all.add(param.childForFieldName('pattern')?.text ?? '');
    }
  }
  return { all, strings };
}

const keyAt = (at: { readonly row: number; readonly column: number }): string =>
  `${String(at.row)}:${String(at.column)}`;

/**
 * `refSites` with `thisMethod`, `receiverType` and `receiverStatic` as C-EXTRACT states them for the
 * `this.N()` and `super.N()` calls of the file's class declarations: a method the class overwrites
 * loses its `thisMethod`, and in a named top-level class C with an `extends` the inherited `this.N()`
 * and `super.N()` carry receiverType C, as an open own instance method does beside `thisMethod`. A C of
 * `namespaces`, the names of the file's namespaces, inherits from its own in the same way.
 */
export function classThisOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  typeFqnAt: ReadonlyMap<string, string> = new Map(),
  aliases: ThisAliases = new Map(),
  namespaces: ReadonlySet<string> = new Set(),
): readonly RefSite[] {
  const callAt = new Map<string, number>();
  for (const [index, site] of refSites.entries()) {
    const [head] = site.nameParts;
    const isRead = site.kind === 'call' || site.kind === 'reference';
    if (!isRead || site.nameParts.length !== 2 || site.computedReceiver === true) {
      continue;
    }
    if (head === 'this' || head === 'super') callAt.set(keyAt(site.position), index);
  }
  if (callAt.size === 0) return refSites;
  const out = [...refSites];

  const readClass = (decl: SyntaxNode, isTopLevel: boolean): void => {
    const body = decl.childForFieldName('body');
    if (body === null) return;
    const clause = extendsClauseOf(decl);
    const inherits = isTopLevel && clause !== undefined;
    const nameNode = decl.childForFieldName('name');
    // A namespace of its name adds to the class itself (13Y-a), as a base does.
    const isMerged = isTopLevel && namespaces.has(nameNode?.text ?? '');
    const className = inherits || isMerged ? nameNode?.text : undefined;
    const [base] = inherits ? namedParts(clause) : [];
    const ownFqn = nameNode === null ? undefined : typeFqnAt.get(keyAt(nameNode.startPosition));
    const writes = thisWritesOf(decl, aliases);
    const instanceNames = declaredNames(body, false);
    const staticNames = declaredNames(body, true);
    walkThisRegions(decl, aliases, (node, place) => {
      const object = node.childForFieldName('object');
      const property =
        node.type === 'member_expression' ? node.childForFieldName('property') : null;
      const index = property === null ? undefined : callAt.get(keyAt(property.startPosition));
      const site = index === undefined ? undefined : out[index];
      if (object === null || property === null || index === undefined || site === undefined) return;
      const isThis = site.nameParts[0] === 'this';
      // In a function inside the member, `super.N()` and `this.N()` are another object's.
      if (isThis ? !place.isThis(unwrap(object)) : place.isNested) return;
      if (isThis && place.otherThis === true) return;
      const name = property.text;
      const declared = place.isStatic ? staticNames : instanceNames;
      const { thisMethod, thisMethodOpen, receiverType: _type, ...bare } = site;
      const placement = place.isStatic ? { receiverStatic: true as const } : {};
      const typed = className === undefined ? {} : { receiverType: className, ...placement };
      // A field's SYMBOL fqn ends `.`, a method's `().`.
      const isField = thisMethod !== undefined && !thisMethod.endsWith('().');
      const written = (place.isStatic ? writes.static : writes.instance).get(name) ?? [];
      const isWritten = isThis && !isField && written.length > 0;
      const isFirst = isWritten && runsBefore(node, place, written);
      if (isWritten && !isFirst) {
        // What no call can run answers nothing, and a class in a function has bases not known here.
        const mayRun = written.some(({ value }) => value !== undefined && !isNotCallable(value));
        const isKnown = clause === undefined || written.some((write) => write.certain === true);
        const own = { receiverObject: ownFqn, ...placement };
        const reads = className !== undefined ? typed : ownFqn !== undefined && isKnown ? own : {};
        out[index] = { ...bare, ...(mayRun || !declared.all.has(name) ? reads : {}) };
      } else if (!isThis || !declared.all.has(name)) {
        const inherited =
          base?.type === 'identifier' ? { receiverType: base.text, ...placement } : {};
        out[index] = { ...bare, ...(isFirst ? inherited : typed) };
      } else if (thisMethod === undefined || declared.strings.has(name)) {
        out[index] = bare;
      } else if (!isField && thisMethodOpen === true && !place.isStatic) {
        out[index] = { ...site, ...typed };
      }
    });
  };

  const visit = (node: SyntaxNode, isTopLevel: boolean): void => {
    if (node.type === 'class_declaration' || node.type === 'abstract_class_declaration') {
      readClass(node, isTopLevel);
    }
    const keeps = node.type === 'program' || (isTopLevel && node.type === 'export_statement');
    for (const child of node.namedChildren) visit(child, keeps);
  };
  visit(root, true);
  return out;
}
