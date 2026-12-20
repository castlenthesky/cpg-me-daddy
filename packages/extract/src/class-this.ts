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

import type { RefSite, SyntaxNode, ThisParts } from './contract';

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

function isStatic(member: SyntaxNode): boolean {
  const name = memberNameOf(member);
  return name !== null && /\bstatic\b/.test(unnamedPrefix(member, name));
}

function isConstructor(member: SyntaxNode): boolean {
  return staticName(member) === 'constructor' && !isStatic(member);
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

/** Calls `at` for each node of the class `decl` that a this region holds. */
function walkThisRegions(decl: SyntaxNode, at: (node: SyntaxNode, place: ThisPlace) => void): void {
  const walk = (node: SyntaxNode, place: ThisPlace): void => {
    if (OWN_THIS.has(node.type)) return;
    at(node, place);
    let inner = place;
    if (node.type === 'arrow_function') {
      const { step: _step, loop: _loop, ...rest } = place;
      inner = rest;
    } else if (LOOPS.has(node.type) && place.step !== undefined && place.loop === undefined) {
      inner = { ...place, loop: node.startIndex };
    }
    for (const child of node.namedChildren) walk(child, inner);
  };
  for (const member of decl.childForFieldName('body')?.namedChildren ?? []) {
    const own = thisPartsOf(member);
    if (own === undefined) continue;
    const isMethod = member.type === 'method_definition';
    const thisType = isMethod ? thisParamType(member) : undefined;
    const other = thisType !== undefined && thisType !== decl.childForFieldName('name')?.text;
    const place: ThisPlace = {
      isStatic: own.isStatic,
      ...(isMethod ? (isConstructor(member) ? { step: 1 } : {}) : { step: 0 }),
      ...(other ? { otherThis: true as const } : {}),
    };
    for (const part of own.parts) walk(part, place);
  }
}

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

export function isFunctionValue(node: SyntaxNode): boolean {
  return /^(?:arrow_function|function_expression|generator_function)$/.test(node.type);
}

/** N of `this.N` or `this['N']`. */
function thisProperty(raw: SyntaxNode | null): string | undefined {
  if (raw === null) return undefined;
  const node = unwrap(raw);
  const object = node.childForFieldName('object');
  if (object === null || unwrap(object).type !== 'this') return undefined;
  if (node.type === 'member_expression') return node.childForFieldName('property')?.text;
  const index = node.childForFieldName('index');
  return index?.type === 'string' ? index.text.slice(1, -1) : undefined;
}

/** The names an assignment target writes on `this`, a destructuring pattern's included. */
function targetsOf(raw: SyntaxNode | null): readonly string[] {
  if (raw === null) return [];
  const node = unwrap(raw);
  const name = thisProperty(node);
  if (name !== undefined) return [name];
  switch (node.type) {
    case 'array_pattern':
    case 'object_pattern':
    case 'rest_pattern':
      return node.namedChildren.flatMap(targetsOf);
    case 'pair_pattern':
      return targetsOf(node.childForFieldName('value'));
    case 'assignment_pattern':
    case 'object_assignment_pattern':
      return targetsOf(node.childForFieldName('left'));
    default:
      return [];
  }
}

/** Whether `value` is `this.N.bind(this, ..)`, which runs the body of N. */
function bindsItself(value: SyntaxNode | null, name: string): boolean {
  const call = value === null ? null : unwrap(value);
  if (call?.type !== 'call_expression') return false;
  const callee = call.childForFieldName('function');
  const args = call.childForFieldName('arguments');
  return (
    callee?.type === 'member_expression' &&
    callee.childForFieldName('property')?.text === 'bind' &&
    thisProperty(callee.childForFieldName('object')) === name &&
    args !== null &&
    namedParts(args)[0]?.type === 'this'
  );
}

function writtenBy(node: SyntaxNode): readonly string[] {
  switch (node.type) {
    case 'assignment_expression': {
      const left = node.childForFieldName('left');
      const name = thisProperty(left);
      return name !== undefined && bindsItself(node.childForFieldName('right'), name)
        ? []
        : targetsOf(left);
    }
    case 'augmented_assignment_expression':
    case 'for_in_statement':
      return targetsOf(node.childForFieldName('left'));
    case 'update_expression':
      return targetsOf(node.childForFieldName('argument'));
    default:
      return [];
  }
}

/** One write of a name on `this`: the last offset of its step before it, or neither (any time). */
interface ThisWrite {
  readonly step?: number;
  readonly from?: number;
}

/** The names a class's this regions write, each with its writes, in source order. */
interface ThisWrites {
  readonly instance: ReadonlyMap<string, readonly ThisWrite[]>;
  readonly static: ReadonlyMap<string, readonly ThisWrite[]>;
}

export function thisWritesOf(decl: SyntaxNode): ThisWrites {
  const writes = {
    instance: new Map<string, ThisWrite[]>(),
    static: new Map<string, ThisWrite[]>(),
  };
  walkThisRegions(decl, (node, place) => {
    if (place.otherThis === true) return;
    const into = place.isStatic ? writes.static : writes.instance;
    for (const name of writtenBy(node)) {
      // A loop may run the write before the code in front of it.
      const loop = place.loop ?? (node.type === 'for_in_statement' ? node.startIndex : undefined);
      const write: ThisWrite =
        place.step === undefined ? {} : { step: place.step, from: loop ?? node.endIndex };
      const known = into.get(name);
      if (known === undefined) into.set(name, [write]);
      else known.push(write);
    }
  });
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
      const pattern = param.childForFieldName('pattern');
      const isProperty =
        pattern !== null &&
        (param.namedChildren.some((child) => child.type === 'accessibility_modifier') ||
          /\breadonly\b/.test(unnamedPrefix(param, pattern)));
      if (isProperty) all.add(pattern.text);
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
 * and `super.N()` carry receiverType C, as an open own instance method does beside `thisMethod`.
 */
export function classThisOf(root: SyntaxNode, refSites: readonly RefSite[]): readonly RefSite[] {
  const callAt = new Map<string, number>();
  for (const [index, site] of refSites.entries()) {
    const [head] = site.nameParts;
    if (site.kind !== 'call' || site.nameParts.length !== 2 || site.computedReceiver === true) {
      continue;
    }
    if (head === 'this' || head === 'super') callAt.set(keyAt(site.position), index);
  }
  if (callAt.size === 0) return refSites;
  const out = [...refSites];

  const readClass = (decl: SyntaxNode, isTopLevel: boolean): void => {
    const body = decl.childForFieldName('body');
    if (body === null) return;
    const inherits = isTopLevel && extendsClauseOf(decl) !== undefined;
    const className = inherits ? decl.childForFieldName('name')?.text : undefined;
    const writes = thisWritesOf(decl);
    const instanceNames = declaredNames(body, false);
    const staticNames = declaredNames(body, true);
    walkThisRegions(decl, (node, place) => {
      const property =
        node.type === 'member_expression' ? node.childForFieldName('property') : null;
      const index = property === null ? undefined : callAt.get(keyAt(property.startPosition));
      const site = index === undefined ? undefined : out[index];
      if (property === null || index === undefined || site === undefined) return;
      const isThis = site.nameParts[0] === 'this';
      if (isThis && place.otherThis === true) return;
      const name = property.text;
      const declared = place.isStatic ? staticNames : instanceNames;
      const { thisMethod, thisMethodOpen, receiverType: _type, ...bare } = site;
      const typed =
        className === undefined
          ? {}
          : {
              receiverType: className,
              ...(place.isStatic ? { receiverStatic: true as const } : {}),
            };
      if (!isThis || !declared.all.has(name)) {
        out[index] = { ...bare, ...typed };
      } else if (thisMethod === undefined || declared.strings.has(name)) {
        out[index] = bare;
      } else if (thisMethod.endsWith('().')) {
        // A field's SYMBOL fqn ends `.`, a method's `().`.
        const written = (place.isStatic ? writes.static : writes.instance).get(name) ?? [];
        if (written.length > 0 && !runsBefore(node, place, written)) out[index] = bare;
        else if (thisMethodOpen === true && !place.isStatic) out[index] = { ...site, ...typed };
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
