// The JSDoc types of a JavaScript file, put where TypeScript writes them (issue 125). `jsdocViewOf` answers the tree of
// the file in the shapes of the TypeScript grammar, with each type as an annotation, so typescript-receivers.ts reads
// it as the same code in TypeScript. Only the passes that read declared types are given this tree.
//
// WHOSE A COMMENT IS, as TypeScript reads a JavaScript file (allowJs):
// - a comment belongs to the code right after it, and of several the last one. One that ends the line of other code
//   belongs to no statement, declaration or class member after it;
// - a function's are its own and those of what holds it: the declarator, field, property, assignment (each of a
//   chain), `return` or `export` whose value it is;
// - a statement's `@type` is its first declarator's.
//
// WHAT GETS A TYPE:
// - a parameter: its own `@type`, else the `@param` of its name. A pattern has no name: the `@param` in its place.
//   `@param {object} o` with `@param {T} o.p` is the type `{ p: T }`;
// - a variable: its `@type`, else the cast that is its value;
// - a parenthesis after a `@type` comment, a CAST: a `jsdoc_cast`, which no grammar has;
// - a field of a class: its own `@type`; else that of the statements `this.f = ..` and `this.f;` of the class's
//   methods, in arrow functions too; else that of each value the class gives it, a cast or a parameter. Two types
//   are none;
// - what a function returns: its `@returns`.
//
// WHAT A NAME IN A TYPE MEANS. A `@typedef` or an `@import` names a type for the block it stands in (the file, at its
// top level): the name reads as the type it is given, and an imported one as `requiredName`. A class or what a
// `require` or an `import` of the same block names comes first, as in TypeScript. Two typedefs of one name that differ, a
// `@callback` and a type parameter (`@template`) are no type a reader knows. Any other name is the code's. A `@typedef` of
// the top level that is an object reads as `requiredName` of the file itself, as an interface is read by its name: its
// properties are in the file's typeMembers, where other files find them too.
//
// A variable or a field with no type keeps its value only where that reads a declared type on (a name, a property, a
// call): what a `new` or a literal gives is javascript-receivers.ts's. A file with a `with` has no view.

import { requiredName } from '@cpg/model';
import { isStatic, isClassField, memberNameOf } from './class-this';
import type { RefSite, SyntaxNode } from './contract';
import { made } from './javascript-await';
import { JsdocComment, type NamedType, type Span, type Typedef, type TypeSpan } from './jsdoc-tags';
import { annotationOf, objectType, optionalType, readType, typeNode } from './jsdoc-types';
import { FUNCTION } from './local-functions';
import { textOfFile } from './typescript-views';
import { copyWith, writtenText } from './view-names';

/** The node kind of a CAST. Its `type` is an annotation. */
export const JSDOC_CAST = 'jsdoc_cast';

const TRIVIA = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\//y;
/** Functions that are no expression: a comment that ends a line is not theirs. */
const DECLARED = /^(?:(?:generator_)?function_declaration|method_definition)$/;
/** Where the code of each kind has the name it declares. */
const DECLARING: Readonly<Record<string, string>> = {
  variable_declarator: 'name',
  function_declaration: 'name',
  generator_function_declaration: 'name',
  class_declaration: 'name',
  catch_clause: 'parameter',
  for_in_statement: 'left',
};
/** A value that gives a variable a type with no comment. */
const TELLING = /^(?:new_expression|regex|string|template_string|number|array|true|false)$/;

type Meaning =
  /** What the code of the block declares under the name. */
  | { readonly kind: 'code' }
  | { readonly kind: 'name'; readonly name: string; readonly isCode: boolean }
  | {
      readonly kind: 'type';
      readonly text: string;
      /** `busy`: asked for by the type itself. */
      readonly read: () => SyntaxNode | 'busy' | undefined;
      /** What another file reads it as, when one can. */
      readonly shared?: string;
    }
  | { readonly kind: 'none' };

/** What the names of one block mean in a type. */
class Names {
  private readonly own = new Map<string, Meaning>();

  constructor(private readonly up?: Names) {}

  add(name: string, meaning: Meaning): void {
    const known = this.own.get(name);
    const isCode = (one: Meaning): boolean =>
      one.kind === 'code' || (one.kind === 'name' && one.isCode);
    if (known === undefined || (isCode(meaning) && !isCode(known))) this.own.set(name, meaning);
    else if (!isCode(known) && !isCode(meaning) && !isSame(known, meaning)) {
      this.own.set(name, { kind: 'none' });
    }
  }

  /** What the dotted name `written` means here (jsdoc-types.ts, TypeNames). */
  readonly read = (written: string): string | SyntaxNode | undefined => {
    const [head = '', ...rest] = written.split('.');
    const meaning = this.meaningOf(head);
    if (meaning === undefined || meaning.kind === 'code') return written;
    if (meaning.kind === 'name') return [meaning.name, ...rest].join('.');
    if (meaning.kind === 'none' || rest.length > 0) return undefined;
    const type = meaning.read();
    if (type === 'busy') return meaning.shared;
    return type?.type === 'object_type' ? (meaning.shared ?? type) : type;
  };

  /** The `@typedef`s of the block that other files read, by name. */
  shared(): ReadonlyMap<string, SyntaxNode> {
    const types = new Map<string, SyntaxNode>();
    for (const [name, meaning] of this.own) {
      const isShared = meaning.kind === 'type' && meaning.shared !== undefined;
      const type = isShared ? meaning.read() : undefined;
      if (type !== undefined && type !== 'busy') types.set(name, type);
    }
    return types;
  }

  private meaningOf(name: string): Meaning | undefined {
    return this.own.get(name) ?? this.up?.meaningOf(name);
  }
}

const isSame = (a: Meaning, b: Meaning): boolean =>
  (a.kind === 'name' && b.kind === 'name' && a.name === b.name) ||
  (a.kind === 'type' && b.kind === 'type' && a.text === b.text);

/** A type in a comment, and the names it is read with. */
interface Written {
  readonly doc: JsdocComment;
  readonly span: TypeSpan;
  readonly names: Names;
  /** Or `undefined`. */
  readonly isOptional?: boolean;
}

/** A function or a class: its comments, nearest first, and the names its types are read with. */
interface Owner {
  readonly docs: readonly JsdocComment[];
  readonly names: Names;
}

/** One `this.f = value` or `this.f;` of a class, and the type a comment gives it. */
interface FieldWrite {
  readonly at: number;
  readonly written?: Written;
  /** What types its value, a CAST or a parameter; or nothing: `null`, `undefined`, no value. Absent: any other value. */
  readonly value?: Written | 'nothing';
}

/** Where the walk is. */
interface Place {
  readonly names: Names;
  /** The names of the innermost function's body, where its `var`s are; none before its body. */
  readonly vars?: Names;
  /** The comments of what holds the node as its value. */
  readonly held: readonly JsdocComment[];
  /** What the comments type each parameter around the code, by name. */
  readonly params?: ReadonlyMap<string, () => Written | undefined>;
  /** The fields of the class whose `this` the code has, and whether it is the class itself. */
  readonly home?: { readonly fields: Map<string, FieldWrite[]>; readonly isStatic: boolean };
}

const fieldKey = (name: string, isOfClass: boolean): string =>
  `${isOfClass ? 'static ' : ''}${name}`;
const sameText = ({ doc, span, isOptional }: Written): string =>
  `${doc.text.slice(span.from, span.to).replaceAll(/\s+/g, '')}${isOptional === true ? '?' : ''}`;
const textIn = ({ text }: JsdocComment, span: Span): string => text.slice(span.from, span.to);

/** `value` without the parentheses around it that are no CAST. */
function unwrapped(value: SyntaxNode, isCast: (node: SyntaxNode) => boolean): SyntaxNode {
  let node = value;
  while (node.type === 'parenthesized_expression' && !isCast(node)) {
    const inner = node.namedChildren.find(({ type }) => type !== 'comment');
    if (inner === undefined) return node;
    node = inner;
  }
  return node;
}

/** The names a declarator's `name` binds, each with the node that says which property it is given. */
function boundBy(name: SyntaxNode): readonly (readonly [string, SyntaxNode])[] {
  if (/^(?:shorthand_property_)?identifier(?:_pattern)?$/.test(name.type)) {
    return [[writtenText(name), name]];
  }
  if (/^(?:object_)?assignment_pattern$/.test(name.type)) {
    const left = name.childForFieldName('left');
    return left === null ? [] : boundBy(left);
  }
  const value = name.type === 'pair_pattern' ? name.childForFieldName('value') : null;
  const key = name.childForFieldName('key');
  return value === null || key === null
    ? name.namedChildren.flatMap(boundBy)
    : boundBy(value).map(([written]) => [written, key]);
}

/** Of a value `require('m')` or `require('m').A`, the node that says what is imported: the string, or `A`. */
function requiredIn(value: SyntaxNode | null): SyntaxNode | undefined {
  if (value?.type === 'member_expression') {
    const isCall = requiredIn(value.childForFieldName('object'))?.type === 'string';
    return (isCall ? value.childForFieldName('property') : null) ?? undefined;
  }
  const isRequire =
    value?.type === 'call_expression' && value.childForFieldName('function')?.text === 'require';
  const args = isRequire ? value.childForFieldName('arguments') : null;
  return args?.namedChildren.find(({ type }) => type === 'string');
}

const placeOf = ({ startPosition: { row, column } }: SyntaxNode): string =>
  `${String(row)}:${String(column)}`;

/** The comments of one file and what each belongs to. */
class Comments {
  readonly owners = new Map<number, Owner>();
  /** The type of each variable and each CAST, by where its declarator or its parenthesis starts. */
  readonly variables = new Map<number, Written>();
  readonly casts = new Map<number, Written>();
  /** What each class writes on its fields, by where its body starts. */
  readonly fields = new Map<number, Map<string, FieldWrite[]>>();
  hasWith = false;
  /** The names of the file's top level. */
  readonly names = new Names();
  /** Where the statements and comments of the top level start. */
  private readonly top: ReadonlySet<number>;
  /** The last comment before the code that starts at a place. */
  private readonly before = new Map<number, JsdocComment>();

  constructor(
    root: SyntaxNode,
    private readonly text: string,
    /** The name that the file's code calls each import by, by the place of what says what is imported. */
    private readonly imported: ReadonlyMap<string, string>,
  ) {
    const { names } = this;
    this.top = new Set(root.namedChildren.map(({ startIndex }) => startIndex));
    this.children(root, { names, vars: names, held: [] });
  }

  /** The comment of the code that starts at `node`. `isInline`: one that ends the line before it counts too. */
  private at(node: SyntaxNode, isInline: boolean): readonly JsdocComment[] {
    const doc = this.before.get(node.startIndex);
    return doc === undefined || (doc.isTrailing && !isInline) ? [] : [doc];
  }

  private typeOf(docs: readonly JsdocComment[], names: Names): Written | undefined {
    for (const doc of docs) {
      const span = doc.type;
      if (span !== undefined) return { doc, span, names };
    }
    return undefined;
  }

  private walk(node: SyntaxNode, place: Place): void {
    const { names, held } = place;
    switch (node.type) {
      case 'comment':
        this.comment(node, names);
        return;
      case 'with_statement':
        this.hasWith = true;
        return;
      case 'statement_block': {
        const own = new Names(names);
        this.children(node, { ...place, names: own, vars: place.vars ?? own, held: [] });
        return;
      }
      case 'class':
      case 'class_declaration':
        this.classOf(node, place);
        return;
      case 'export_statement':
      case 'return_statement':
      case 'pair':
        this.children(node, { ...place, held: [...this.at(node, false), ...held] });
        return;
      case 'import_statement':
        for (const name of importedNames(node)) names.add(name, { kind: 'code' });
        return;
      case 'lexical_declaration':
      case 'variable_declaration':
        this.declaration(node, place);
        return;
      case 'assignment_expression':
        this.assignment(node, place);
        return;
      case 'expression_statement':
        this.statement(node, place);
        return;
      case 'parenthesized_expression': {
        const written = this.typeOf(this.at(node, true), names);
        if (written !== undefined) this.casts.set(node.startIndex, written);
        break;
      }
      default:
        break;
    }
    if (FUNCTION.has(node.type)) this.functionOf(node, place);
    else this.children(node, { ...place, held: [] });
  }

  private children(node: SyntaxNode, place: Place): void {
    for (const child of node.namedChildren) this.walk(child, place);
  }

  private comment(node: SyntaxNode, names: Names): void {
    const { text, startIndex } = node;
    if (!text.startsWith('/**') || text === '/**/') return;
    let next = node.endIndex;
    for (;;) {
      TRIVIA.lastIndex = next;
      if (!TRIVIA.test(this.text)) break;
      next = TRIVIA.lastIndex;
    }
    let end = startIndex;
    while (/[ \t]/.test(this.text[end - 1] ?? '')) end -= 1;
    const isAfterCode = end > 0 && !/(?:\n|\*\/)$/.test(this.text.slice(Math.max(end - 2, 0), end));
    const isTrailing = isAfterCode && this.text.slice(node.endIndex, next).includes('\n');
    const doc = new JsdocComment(text, startIndex, isTrailing);
    this.before.set(next, doc);
    for (const { local, module, imported } of doc.imports) {
      const name = requiredName({ module, ...(imported === undefined ? {} : { imported }) });
      names.add(local, { kind: 'name', name, isCode: false });
    }
    const isShared = names === this.names && this.top.has(startIndex);
    for (const typedef of doc.typedefs) {
      const imported = typedef.name;
      const shared = isShared ? { shared: requiredName({ module: '', imported }) } : {};
      names.add(imported, { ...typedefMeaning(doc, typedef, names), ...shared });
    }
  }

  /** The names of `docs`' type parameters over `names`. */
  private within(docs: readonly JsdocComment[], names: Names): Names {
    const templates = docs.flatMap((doc) => (doc.typedefs.length === 0 ? doc.templates() : []));
    if (templates.length === 0) return names;
    const own = new Names(names);
    for (const name of templates) own.add(name, { kind: 'none' });
    return own;
  }

  private functionOf(node: SyntaxNode, place: Place): void {
    const docs = [...this.at(node, !DECLARED.test(node.type)), ...place.held];
    const names = this.within(docs, place.names);
    if (docs.length > 0) this.owners.set(node.startIndex, { docs, names });
    const isArrow = node.type === 'arrow_function';
    const home = isArrow && place.home !== undefined ? { home: place.home } : {};
    const params = this.typedParams(node, docs, names, place.params);
    this.children(node, { ...home, names, held: [], params });
    this.params(node, names);
  }

  /** What the comments type the parameters of `node`, and those `around` it that it does not hide. */
  private typedParams(
    node: SyntaxNode,
    docs: readonly JsdocComment[],
    names: Names,
    around: Place['params'] = new Map(),
  ): NonNullable<Place['params']> {
    const params = new Map(around);
    const only = node.childForFieldName('parameter');
    const listed = node.childForFieldName('parameters')?.namedChildren ?? [];
    for (const param of only === null ? listed : [only]) {
      const isDefault = param.type === 'assignment_pattern';
      for (const [name, at] of boundBy(param)) {
        params.set(name, () => {
          const isPart = at.startIndex !== param.startIndex;
          if (isPart || declaredIn(node).has(name)) return undefined;
          const own = this.typeOf(this.at(param, true), names);
          return own ?? namedParam(docs, name, isDefault, names);
        });
      }
    }
    return params;
  }

  /** The types that the parameters of `node` have of their own. */
  private params(node: SyntaxNode, names: Names): void {
    for (const param of node.childForFieldName('parameters')?.namedChildren ?? []) {
      const written =
        param.type === 'comment' ? undefined : this.typeOf(this.at(param, true), names);
      if (written !== undefined) this.variables.set(param.startIndex, written);
    }
  }

  private classOf(node: SyntaxNode, place: Place): void {
    const docs = [...this.at(node, node.type === 'class'), ...place.held];
    const name = node.childForFieldName('name');
    if (name !== null && node.type === 'class_declaration') {
      place.names.add(writtenText(name), meaningOfCode(writtenText(name), name.text));
    }
    const inner = { names: this.within(docs, place.names), held: [] };
    const body = node.childForFieldName('body');
    for (const child of node.namedChildren) {
      if (child.startIndex !== body?.startIndex) this.walk(child, inner);
    }
    if (body === null) return;
    const fields = new Map<string, FieldWrite[]>();
    this.fields.set(body.startIndex, fields);
    for (const member of body.namedChildren) this.member(member, { ...inner, fields });
  }

  private member(
    member: SyntaxNode,
    { fields, ...place }: Place & { readonly fields: Map<string, FieldWrite[]> },
  ): void {
    if (member.type === 'comment') {
      this.comment(member, place.names);
      return;
    }
    const isField = isClassField(member);
    const isOfClass = member.type === 'class_static_block' || isStatic(member);
    const home = { fields, isStatic: isOfClass };
    const docs = this.at(member, false);
    if (member.type === 'method_definition') {
      const names = this.within(docs, place.names);
      if (docs.length > 0) this.owners.set(member.startIndex, { docs, names });
      const params = this.typedParams(member, docs, names);
      this.children(member, { names, home, held: [], params });
      this.params(member, names);
      return;
    }
    const name = isField ? memberNameOf(member) : null;
    const written = isField ? this.typeOf(docs, place.names) : undefined;
    this.children(member, { ...place, home, held: docs });
    if (name === null) return;
    const value = member.childForFieldName('value');
    this.write(home, name.text, {
      at: member.startIndex,
      ...(written === undefined ? {} : { written }),
      ...this.valueOf(value),
    });
  }

  private write(
    { fields, isStatic: isOfClass }: NonNullable<Place['home']>,
    name: string,
    write: FieldWrite,
  ): void {
    const key = fieldKey(name, isOfClass);
    fields.set(key, [...(fields.get(key) ?? []), write]);
  }

  /** What a field's value tells with no comment of the field. */
  private valueOf(value: SyntaxNode | null, params?: Place['params']): Pick<FieldWrite, 'value'> {
    if (value === null) return { value: 'nothing' };
    const inner = unwrapped(value, ({ startIndex }) => this.casts.has(startIndex));
    const cast = this.casts.get(inner.startIndex);
    if (inner.type === 'parenthesized_expression' && cast !== undefined) return { value: cast };
    if (/^(?:null|undefined)$/.test(inner.text)) return { value: 'nothing' };
    const param = inner.type === 'identifier' ? params?.get(writtenText(inner))?.() : undefined;
    return param === undefined ? {} : { value: param };
  }

  private declaration(node: SyntaxNode, place: Place): void {
    const docs = [...this.at(node, false), ...place.held];
    const names = (node.type === 'variable_declaration' ? place.vars : undefined) ?? place.names;
    let held = docs;
    for (const child of node.namedChildren) {
      if (child.type !== 'variable_declarator') {
        this.walk(child, { ...place, held: [] });
        continue;
      }
      const own = [...this.at(child, true), ...held];
      held = [];
      this.children(child, { ...place, held: own });
      const name = child.childForFieldName('name');
      const value = child.childForFieldName('value');
      const required = requiredIn(value);
      if (required !== undefined && name !== null) {
        for (const [written, key] of boundBy(name)) {
          const at = name.type === 'identifier' ? required : key;
          names.add(written, meaningOfCode(written, this.imported.get(placeOf(at))));
        }
      }
      const given = value === null ? undefined : this.valueOf(value).value;
      const type = this.typeOf(own, place.names) ?? (given === 'nothing' ? undefined : given);
      if (type !== undefined) this.variables.set(child.startIndex, type);
    }
  }

  private assignment(node: SyntaxNode, place: Place): void {
    const held = [...this.at(node, false), ...place.held];
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    if (left !== null) this.walk(left, { ...place, held: [] });
    for (const child of node.namedChildren) {
      if (child.type === 'comment') this.comment(child, place.names);
    }
    if (right !== null) this.walk(right, { ...place, held });
    const name = fieldOf(left);
    if (name === undefined || place.home === undefined) return;
    const written = this.typeOf(held, place.names);
    let value = right;
    while (value?.type === 'assignment_expression') value = value.childForFieldName('right');
    this.write(place.home, name, {
      at: node.startIndex,
      ...(written === undefined ? {} : { written }),
      ...this.valueOf(value, place.params),
    });
  }

  private statement(node: SyntaxNode, place: Place): void {
    this.children(node, { ...place, held: [] });
    const [only] = node.namedChildren.filter(({ type }) => type !== 'comment');
    const name = fieldOf(only ?? null);
    const written = this.typeOf(this.at(node, false), place.names);
    if (name === undefined || written === undefined || place.home === undefined) return;
    this.write(place.home, name, { at: node.startIndex, written, value: 'nothing' });
  }
}

/** What the name `written` of the code means, which the code's names read as `text`, if that is known. */
const meaningOfCode = (written: string, text: string | undefined): Meaning =>
  text === undefined || text === '' || text === written
    ? { kind: 'code' }
    : { kind: 'name', name: text, isCode: true };

/** The `f` of `this.f`. */
function fieldOf(node: SyntaxNode | null): string | undefined {
  if (node?.type !== 'member_expression') return undefined;
  const object = node.childForFieldName('object');
  return object?.type === 'this' ? node.childForFieldName('property')?.text : undefined;
}

/** The names that the code inside the function `node` declares, its parameters and those of functions in it aside. */
function declaredIn(node: SyntaxNode): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (one: SyntaxNode): void => {
    const field = DECLARING[one.type];
    const name = field === undefined ? null : one.childForFieldName(field);
    for (const [written] of name === null ? [] : boundBy(name)) names.add(written);
    one.namedChildren.forEach(visit);
  };
  visit(node);
  return names;
}

/** The type that `docs` give the parameter `name`. One with a default is not `undefined`. */
function namedParam(
  docs: readonly JsdocComment[],
  name: string,
  isDefault: boolean,
  names: Names,
): Written | undefined {
  for (const doc of docs) {
    const param = doc.params.find(({ path }) => path.length === 1 && path[0] === name);
    if (param?.type === undefined) continue;
    const { type: span, isOptional } = param;
    if (!isDefault) return { doc, span, names, isOptional };
    const given = textIn(doc, span).replace(/\s*=\s*$/, '');
    return { doc, span: { ...span, to: span.from + given.length }, names };
  }
  return undefined;
}

/** The names an `import` statement binds. */
function importedNames(node: SyntaxNode): readonly string[] {
  if (node.type === 'identifier') return [node.text];
  if (node.type !== 'import_specifier') return node.namedChildren.flatMap(importedNames);
  const local = node.childForFieldName('alias') ?? node.childForFieldName('name');
  return local === null ? [] : [local.text];
}

/** The type `span` of `doc` writes. */
function typeIn({ doc, span, names, isOptional }: Written): SyntaxNode {
  const type = readType(doc, span, names.read);
  return isOptional === true ? optionalType(type) : type;
}

/** `object`, or a list of it: what `@param {T} o.p` and `@property` add to. */
const OBJECT = /^(?:object|Object)(\[\])?$/;

/** The type of the first name of `named`'s path after `depth` others, with what `all` says of its properties. */
function typeOfNamed(
  doc: JsdocComment,
  { type: span, path }: NamedType,
  all: readonly NamedType[],
  names: Names,
): SyntaxNode | undefined {
  if (span === undefined) return undefined;
  const [isObject, list] = OBJECT.exec(textIn(doc, span).trim()) ?? [];
  const inside = all.filter(
    (one) => one.path.length > path.length && path.every((name, i) => one.path[i] === name),
  );
  if (isObject === undefined || inside.length === 0) return typeIn({ doc, span, names });
  const at = { from: doc.start + span.from, to: doc.start + span.to };
  const type = objectType(at, propertiesOf(doc, inside, path.length, names));
  return list === undefined ? type : typeNode('array_type', at, '', [type]);
}

/** The properties that `named` gives with the names after `depth` others. */
function propertiesOf(
  doc: JsdocComment,
  named: readonly NamedType[],
  depth: number,
  names: Names,
): ReadonlyMap<string, SyntaxNode | undefined> {
  const properties = new Map<string, SyntaxNode | undefined>();
  for (const one of named) {
    const name = one.path[depth];
    if (one.path.length !== depth + 1 || name === undefined || properties.has(name)) continue;
    const type = typeOfNamed(doc, one, named, names);
    properties.set(name, type === undefined || !one.isOptional ? type : optionalType(type));
  }
  return properties;
}

/** What a typedef's name means. Its type is read once asked for: one may name another that stands after it. */
function typedefMeaning(doc: JsdocComment, typedef: Typedef, outer: Names): Meaning {
  const { type: span, properties, isCallback, templates } = typedef;
  if (isCallback) return { kind: 'none' };
  const names = new Names(outer);
  for (const name of templates) names.add(name, { kind: 'none' });
  let known: { readonly type: SyntaxNode | undefined } | undefined;
  let isBusy = false;
  const text = [span, ...properties.map(({ type }) => type)]
    .map((one) => (one === undefined ? '' : textIn(doc, one).replaceAll(/\s+/g, '')))
    .join(';');
  return {
    kind: 'type',
    text: `${text};${properties.map(({ path }) => path.join('.')).join(';')}`,
    read: () => {
      if (known !== undefined) return known.type;
      if (isBusy) return 'busy';
      isBusy = true;
      const isObject = span === undefined || OBJECT.test(textIn(doc, span).trim());
      const at = { from: doc.start, to: doc.start + doc.text.length };
      const type =
        isObject && properties.length > 0
          ? objectType(at, propertiesOf(doc, properties, 0, names))
          : span === undefined
            ? undefined
            : typeIn({ doc, span, names });
      isBusy = false;
      known = { type };
      return type;
    },
  };
}

/** The type of the field that `writes` write, when the comments give it one. */
function fieldType(writes: readonly FieldWrite[]): Written | undefined {
  const said = writes.flatMap(({ written }) => written ?? []);
  const values = writes.flatMap(({ value }) => (value === 'nothing' ? [] : [value]));
  const given = said.length > 0 ? said : values;
  const [first] = given;
  const isOne = given.every(
    (one) => one !== undefined && first && sameText(one) === sameText(first),
  );
  return isOne ? first : undefined;
}

/** The view, from what `comments` say. */
class JsdocView {
  /** Each node read, by where it starts: a node is asked for by its field and as a child, each time anew. */
  private readonly seen = new Map<number, [SyntaxNode, SyntaxNode][]>();

  constructor(private readonly comments: Comments) {}

  readonly read = (node: SyntaxNode): SyntaxNode => {
    // A name of another view has a text of its own, which a copy would cut.
    if (node.namedChildren.length === 0) return node;
    const { startIndex, endIndex, type } = node;
    const here = this.seen.get(startIndex);
    const known = here?.find(([of]) => of.endIndex === endIndex && of.type === type);
    if (known !== undefined) return known[1];
    const view = this.viewOf(node);
    if (here === undefined) this.seen.set(startIndex, [[node, view]]);
    else here.push([node, view]);
    return view;
  };

  private viewOf(node: SyntaxNode): SyntaxNode {
    if (FUNCTION.has(node.type)) return this.functionOf(node);
    if (node.type === 'variable_declarator') {
      return this.declared(node, node.type, this.comments.variables.get(node.startIndex));
    }
    if (node.type === 'class_body') return this.classBody(node);
    if (node.type === 'parenthesized_expression') {
      const cast = this.comments.casts.get(node.startIndex);
      if (cast !== undefined) return this.declared(node, JSDOC_CAST, cast);
    }
    return copyWith(node, this.read);
  }

  /** `node` read as a `type` node with the annotation `written`. */
  private declared(
    node: SyntaxNode,
    type: string,
    written: Written | undefined,
    name?: string,
  ): SyntaxNode {
    const annotation = written === undefined ? null : annotationOf(typeIn(written));
    const value = node.childForFieldName('value');
    const isHidden =
      annotation === null &&
      value !== null &&
      TELLING.test(unwrapped(value, ({ startIndex }) => this.comments.casts.has(startIndex)).type);
    const fieldAt = (field: string): SyntaxNode | null => {
      if (field === 'type') return annotation;
      if (field === 'value' && isHidden) return null;
      const child = node.childForFieldName(field === 'name' && name !== undefined ? name : field);
      return child === null ? null : this.read(child);
    };
    return made(
      type,
      node,
      [node.startIndex, node.endIndex],
      () => node.namedChildren.map(this.read),
      fieldAt,
    );
  }

  private classBody(node: SyntaxNode): SyntaxNode {
    const fields = this.comments.fields.get(node.startIndex) ?? new Map<string, FieldWrite[]>();
    const typeOf = (key: string): Written | undefined => fieldType(fields.get(key) ?? []);
    const declared = new Set<string>();
    const members = (): readonly SyntaxNode[] => {
      const own = node.namedChildren.map((member) => {
        const name = isClassField(member) ? memberNameOf(member) : null;
        if (name === null) return this.read(member);
        const key = fieldKey(name.text, isStatic(member));
        declared.add(key);
        return this.declared(member, 'public_field_definition', typeOf(key), 'property');
      });
      const added = [...fields].flatMap(([key, writes]) => {
        const written = declared.has(key) ? undefined : typeOf(key);
        return written === undefined ? [] : writtenField(key, writes[0]?.at ?? 0, written);
      });
      return [...own, ...added];
    };
    return made(node.type, node, [node.startIndex, node.endIndex], members);
  }

  private functionOf(node: SyntaxNode): SyntaxNode {
    const { docs, names } = this.comments.owners.get(node.startIndex) ?? {
      docs: [],
      names: undefined,
    };
    const listed = node.childForFieldName('parameters');
    const list = listed ?? node.childForFieldName('parameter');
    const hasThis = docs.some((doc) => doc.hasThis);
    const readParams = (): readonly SyntaxNode[] => {
      if (list === null) return [];
      if (listed === null) return [this.param(list, 0, docs, names, false)];
      let index = 0;
      return listed.namedChildren.map((child) =>
        child.type === 'comment' ? child : this.param(child, index++, docs, names, true),
      );
    };
    const params =
      list === null
        ? null
        : made('formal_parameters', list, [list.startIndex, list.endIndex], () => [
            ...(hasThis ? [thisParam(list)] : []),
            ...readParams(),
          ]);
    const [returns] = docs.flatMap((doc) => {
      const span = doc.returns;
      return span === undefined || names === undefined ? [] : { doc, span, names };
    });
    const read = (child: SyntaxNode): SyntaxNode =>
      params !== null && child.startIndex === list?.startIndex && child.type === list.type
        ? params
        : this.read(child);
    return made(
      node.type,
      node,
      [node.startIndex, node.endIndex],
      () => node.namedChildren.map(read),
      (field) => {
        if (field === 'parameters') return params;
        if (field === 'parameter') return null;
        if (field === 'return_type') return returns === undefined ? null : returnOf(returns);
        const child = node.childForFieldName(field);
        return child === null ? null : read(child);
      },
    );
  }

  /** The parameter `node`, the one at `index`, as the TypeScript grammar has it. */
  private param(
    node: SyntaxNode,
    index: number,
    docs: readonly JsdocComment[],
    names: Names | undefined,
    isListed: boolean,
  ): SyntaxNode {
    const isDefault = node.type === 'assignment_pattern';
    const pattern = (isDefault ? node.childForFieldName('left') : node) ?? node;
    const value = isDefault ? node.childForFieldName('right') : null;
    const own = isListed ? this.comments.variables.get(node.startIndex) : undefined;
    const type = own !== undefined ? typeIn(own) : names && paramType(docs, pattern, index, names);
    const annotation = type === undefined ? null : annotationOf(type);
    const parts = [pattern, ...(value === null ? [] : [value])];
    return made(
      'required_parameter',
      node,
      [node.startIndex, node.endIndex],
      () => parts.map(this.read),
      (field) => {
        if (field === 'type') return annotation;
        if (field === 'pattern') return this.read(pattern);
        return field === 'value' && value !== null ? this.read(value) : null;
      },
    );
  }
}

/** The type that the `@param`s of `docs` give the parameter `pattern`, the one at `index`. */
function paramType(
  docs: readonly JsdocComment[],
  pattern: SyntaxNode,
  index: number,
  names: Names,
): SyntaxNode | undefined {
  for (const doc of docs) {
    const { params } = doc;
    const whole = params.filter(({ path }) => path.length === 1);
    const isNamed = pattern.type === 'identifier';
    const name = writtenText(pattern);
    const param = isNamed ? whole.find(({ path }) => path[0] === name) : whole[index];
    const type = param === undefined ? undefined : typeOfNamed(doc, param, params, names);
    if (type !== undefined) return type;
  }
  return undefined;
}

/** What a function returns. A type predicate and an assertion are no type of a value. */
function returnOf(returns: Written): SyntaxNode {
  const type = typeIn(returns);
  const isTest = /(?:^|\s)(?:asserts|is)\s/.test(textIn(returns.doc, returns.span));
  return isTest
    ? typeNode('type_predicate_annotation', spanOf(type), '', [type])
    : annotationOf(type);
}

const spanOf = (node: SyntaxNode): Span => ({ from: node.startIndex, to: node.endIndex });

/** `this: T` before the parameters `list`: the function's `this` is not its class's. */
function thisParam(list: SyntaxNode): SyntaxNode {
  const at = { from: list.startIndex, to: list.startIndex + 1 };
  const pattern = typeNode('this', at, 'this');
  return typeNode('required_parameter', at, 'this', [pattern], { pattern });
}

/** The field `key` as a class declares it, for one that only its methods write. */
function writtenField(key: string, at: number, written: Written): SyntaxNode {
  const name = key.replace('static ', '');
  const from = at + key.length - name.length;
  const kind = name.startsWith('#') ? 'private_property_identifier' : 'property_identifier';
  const nameNode = typeNode(kind, { from, to: at + key.length }, name);
  const fields = { name: nameNode, type: annotationOf(typeIn(written)) };
  return typeNode(
    'public_field_definition',
    { from: at, to: at + key.length },
    key,
    [nameNode],
    fields,
  );
}

export interface JsdocTypes {
  /** The tree with its JSDoc types as annotations. */
  readonly view: SyntaxNode;
  /** The types that the `@typedef`s of the file's top level give their names: what other files can read. */
  readonly typedefs: ReadonlyMap<string, SyntaxNode>;
  /** Whether some class writes a field, and whether some comment says what a function returns. */
  readonly hasFields: boolean;
  readonly hasReturns: boolean;
}

/**
 * REAL: what the comments of the file under `root` say of types; undefined when they say nothing. `refSites` are
 * the file's: an import's says what a `require` in a function is called by (javascript-requires.ts).
 */
export function jsdocViewOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
): JsdocTypes | undefined {
  const imported = refSites.flatMap(({ importBinding, position: { row, column } }) =>
    importBinding === undefined
      ? []
      : [[`${String(row)}:${String(column)}`, importBinding.local] as const],
  );
  const comments = new Comments(root, textOfFile(root), new Map(imported));
  if (comments.hasWith) return undefined;
  return {
    view: new JsdocView(comments).read(root),
    typedefs: comments.names.shared(),
    hasFields: [...comments.fields.values()].some(({ size }) => size > 0),
    hasReturns: [...comments.owners.values()].some(({ docs }) =>
      docs.some(({ returns }) => returns !== undefined),
    ),
  };
}
