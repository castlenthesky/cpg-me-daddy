// A type that a JSDoc comment writes, as the nodes the TypeScript grammar has for the same type, so the passes that
// read TypeScript's annotations read it too (issue 125). tree-sitter gives a comment no tree, so this reads the text:
// TypeScript's types, and JSDoc's own forms (`?T`, `!T`, `T=`, `...T`, `*`, `Array.<T>`, `function(T)`).
//
// What those passes read of a type gets its node: a name, dotted or with type arguments; `import('m').N`, a name
// that `requiredName` gives; an array, a tuple, `readonly` of one; a union; an object type's properties; a predefined
// type. Any other type is an OPAQUE node, which they read as no type they know. So is text that is no type.

import { requiredName } from '@cpg/model';
import type { SyntaxNode } from './contract';
import type { Span, TypeSpan } from './jsdoc-tags';

/** What a name means where the type is written: another name, the type it was given, or nothing known. */
export type TypeNames = (name: string) => string | SyntaxNode | undefined;

/** The text a type stands in, and where in the file that starts. */
export interface TypeSource {
  readonly text: string;
  readonly start: number;
}

const TOKEN =
  /\s*(?:([\p{ID_Start}$_][\p{ID_Continue}$]*)|("[^"\n]*"|'[^'\n]*'|`[^`]*`)|(-?\d[\w.]*)|(=>|\.\.\.|\.<|[^\s]))/uy;
const PREDEFINED: ReadonlySet<string> = new Set(
  'string number boolean symbol any unknown never void object undefined null'.split(' '),
);
/** Words that make a type of the one after them that no reader follows. */
const OPERATOR = /^(?:keyof|unique|infer|asserts|typeof)$/;
/** More types in one another than this are no type a person wrote. */
const MAX_DEPTH = 64;
const CLOSING: ReadonlyMap<string, string> = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
  ['.<', '>'],
]);

const NOWHERE = { row: 0, column: 0 };

/** A node for the part `from` to `to` of the file, whose text, where a reader asks for it, is `text`. */
export function typeNode(
  type: string,
  { from, to }: Span,
  text = '',
  children: readonly SyntaxNode[] = [],
  fields: Readonly<Record<string, SyntaxNode>> = {},
): SyntaxNode {
  return {
    type,
    startIndex: from,
    endIndex: to,
    startPosition: NOWHERE,
    endPosition: NOWHERE,
    text,
    namedChildren: children,
    childForFieldName: (name) => fields[name] ?? null,
  };
}

const opaque = (at: Span): SyntaxNode => typeNode('opaque_type', at);

/** `type` or `undefined`. */
export const optionalType = (type: SyntaxNode): SyntaxNode => {
  const at = { from: type.startIndex, to: type.endIndex };
  return typeNode('union_type', at, '', [type, typeNode('predefined_type', at, 'undefined')]);
};

/** `: type`, as a declaration has it. */
export const annotationOf = (type: SyntaxNode): SyntaxNode =>
  typeNode('type_annotation', { from: type.startIndex, to: type.endIndex }, '', [type]);

/** The object type with a property for each of `properties`. */
export function objectType(
  at: Span,
  properties: ReadonlyMap<string, SyntaxNode | undefined>,
): SyntaxNode {
  const members = [...properties].map(([name, type]) => {
    const key = typeNode('property_identifier', at, name);
    const fields = { name: key, ...(type === undefined ? {} : { type: annotationOf(type) }) };
    return typeNode('property_signature', at, '', [key], fields);
  });
  return typeNode('object_type', at, '', members);
}

interface Token {
  readonly kind: 'name' | 'string' | 'number' | 'mark' | 'end';
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/** The text is no type. */
class NoType extends Error {}

class TypeReader {
  private readonly end: number;
  private token: Token;
  private depth = 0;

  constructor(
    private readonly source: TypeSource,
    span: Span,
    private readonly names: TypeNames,
  ) {
    this.end = span.to;
    this.token = this.scan(span.from);
  }

  private scan(from: number): Token {
    TOKEN.lastIndex = from;
    const found = TOKEN.exec(this.source.text);
    const to = TOKEN.lastIndex;
    if (found === null || to > this.end) {
      return { kind: 'end', text: '', from: this.end, to: this.end };
    }
    const [, name, string, number, mark = ''] = found;
    const text = name ?? string ?? number ?? mark;
    const kind =
      name !== undefined
        ? 'name'
        : string !== undefined
          ? 'string'
          : number !== undefined
            ? 'number'
            : 'mark';
    return { kind, text, from: to - text.length, to };
  }

  private next(): Token {
    const { token } = this;
    this.token = this.scan(token.to);
    return token;
  }

  /** Whether the token is the mark or the word `text`; goes past it when it is. */
  private took(text: string): boolean {
    const isIt = this.is(text);
    if (isIt) this.next();
    return isIt;
  }

  private is(text: string): boolean {
    return this.token.text === text && this.token.kind !== 'string';
  }

  private expect(text: string): void {
    if (!this.took(text)) throw new NoType();
  }

  /** The part of the file from `from`, a place in the text, to what was read last. */
  private since(from: number): Span {
    const { start, text } = this.source;
    const read = text.slice(from, this.token.from).trimEnd().length;
    return { from: start + from, to: start + from + Math.max(read, 1) };
  }

  /** Goes past the bracket the token opens and all that it holds. */
  private skip(): void {
    const close = CLOSING.get(this.token.text);
    if (close === undefined) throw new NoType();
    const open: string[] = [close];
    this.next();
    while (open.length > 0) {
      const { kind, text } = this.next();
      if (kind === 'end') throw new NoType();
      if (kind !== 'mark') continue;
      const inner = CLOSING.get(text);
      if (inner !== undefined) open.push(inner);
      else if (text === open.at(-1)) open.pop();
    }
  }

  /** The whole of the span, or the type it starts with. */
  read(isOpen: boolean): SyntaxNode {
    const type = this.type();
    if (!isOpen && this.token.kind !== 'end') throw new NoType();
    return type;
  }

  private type(): SyntaxNode {
    const { from } = this.token;
    this.took('|');
    const members = [this.member()];
    while (this.took('|')) members.push(this.member());
    const [only, second] = members;
    if (only === undefined) throw new NoType();
    if (this.is('extends')) return this.condition(from);
    return second === undefined ? only : typeNode('union_type', this.since(from), '', members);
  }

  /** `T extends U ? A : B`, from `extends` on. */
  private condition(from: number): SyntaxNode {
    this.next();
    this.member();
    this.expect('?');
    this.type();
    this.expect(':');
    this.type();
    return opaque(this.since(from));
  }

  /** One member of a union: a type, or several joined by `&`. */
  private member(): SyntaxNode {
    const { from } = this.token;
    this.took('&');
    const type = this.operand();
    if (!this.is('&')) return type;
    while (this.took('&')) this.operand();
    return opaque(this.since(from));
  }

  /** A type with what stands before and after it. */
  private operand(): SyntaxNode {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new NoType();
    const type = this.prefixed();
    this.depth -= 1;
    return type;
  }

  private prefixed(): SyntaxNode {
    const { from, kind, text } = this.token;
    if (kind === 'mark') {
      if (this.took('!')) return this.operand();
      if (this.took('...')) {
        const element = this.operand();
        return typeNode('array_type', this.since(from), '', [element]);
      }
      if (this.took('?')) {
        // `?` alone is any type.
        if (this.token.kind === 'end' || /^[,)|>}=\]]$/.test(this.token.text)) {
          return opaque(this.since(from));
        }
        return this.orNull(this.operand());
      }
    }
    if (kind === 'name' && text === 'readonly') {
      this.next();
      const type = this.operand();
      return typeNode('readonly_type', this.since(from), '', [type]);
    }
    if (kind === 'name' && OPERATOR.test(text)) {
      this.next();
      this.operand();
      return opaque(this.since(from));
    }
    return this.withSuffixes(from, this.primary());
  }

  private orNull(type: SyntaxNode): SyntaxNode {
    const at = { from: type.startIndex, to: type.endIndex };
    return typeNode('union_type', at, '', [type, typeNode('predefined_type', at, 'null')]);
  }

  private withSuffixes(from: number, first: SyntaxNode): SyntaxNode {
    let type = first;
    for (;;) {
      if (this.took('[')) {
        if (this.took(']')) type = typeNode('array_type', this.since(from), '', [type]);
        else {
          this.type();
          this.expect(']');
          type = opaque(this.since(from));
        }
      } else if (this.took('=')) type = optionalType(type);
      else if (this.is('?')) {
        // `T?` is JSDoc's; before another type, `?` is a condition's.
        const after = this.scan(this.token.to);
        if (after.kind !== 'end' && !/^[,)|>}=\]]$/.test(after.text)) return type;
        this.next();
        type = this.orNull(type);
      } else if (!this.took('!')) return type;
    }
  }

  private primary(): SyntaxNode {
    const { from, kind, text } = this.token;
    if (kind === 'string' || kind === 'number') {
      this.next();
      return opaque(this.since(from));
    }
    if (kind === 'name') return this.named();
    if (text === '*') {
      this.next();
      return opaque(this.since(from));
    }
    if (text === '[') {
      this.skip();
      return typeNode('tuple_type', this.since(from));
    }
    if (text === '{') return this.object();
    if (text === '<') {
      this.skip();
      return this.arrow(from);
    }
    if (text !== '(') throw new NoType();
    const open = this.token;
    this.skip();
    if (this.is('=>')) return this.arrow(from, true);
    this.token = open;
    this.next();
    const type = this.type();
    this.expect(')');
    return type;
  }

  /** `(..) => T`, from the parameters on, or from the arrow. */
  private arrow(from: number, isRead = false): SyntaxNode {
    if (!isRead) this.skip();
    this.expect('=>');
    this.type();
    return opaque(this.since(from));
  }

  private named(): SyntaxNode {
    const { from, text } = this.next();
    if (text === 'function' && this.is('(')) {
      this.skip();
      if (this.took(':')) this.operand();
      return opaque(this.since(from));
    }
    if (text === 'new' && (this.is('(') || this.is('<'))) {
      if (this.is('<')) this.skip();
      return this.arrow(from);
    }
    if (text === 'import' && this.is('(')) return this.imported(from);
    if (this.took('is')) {
      this.type();
      return opaque(this.since(from));
    }
    if (PREDEFINED.has(text)) return typeNode('predefined_type', this.since(from), text);
    if (text === 'this' || text === 'true' || text === 'false') return opaque(this.since(from));
    return this.withArguments(from, this.names([text, ...this.more()].join('.')));
  }

  /** The names after the first of a dotted one. */
  private more(): string[] {
    const names: string[] = [];
    while (this.took('.')) {
      const { kind, text } = this.next();
      if (kind !== 'name') throw new NoType();
      names.push(text);
    }
    return names;
  }

  /** `import('m')` and `import('m').N`, from the parenthesis on. */
  private imported(from: number): SyntaxNode {
    this.next();
    const { kind, text } = this.next();
    if (kind !== 'string') throw new NoType();
    if (this.took(',')) this.type();
    this.expect(')');
    const module = text.slice(1, -1);
    const [imported, ...more] = this.more();
    const name = requiredName({ module, ...(imported === undefined ? {} : { imported }) });
    return this.withArguments(from, [name, ...more].join('.'));
  }

  /** The type `meant`, a name's, with the type arguments after it. */
  private withArguments(from: number, meant: string | SyntaxNode | undefined): SyntaxNode {
    const { from: open } = this.token;
    const args: SyntaxNode[] = [];
    if (this.took('<') || this.took('.<')) {
      do args.push(this.type());
      while (this.took(','));
      this.expect('>');
    }
    const at = this.since(from);
    if (meant === undefined) return opaque(at);
    // What a typedef names stands for it here, whatever its arguments.
    if (typeof meant !== 'string') return meant;
    const name = typeNode('type_identifier', at, meant);
    if (args.length === 0) return name;
    const list = typeNode('type_arguments', this.since(open), '', args);
    return typeNode('generic_type', at, '', [name, list], { name });
  }

  private object(): SyntaxNode {
    const { from } = this.token;
    this.expect('{');
    const members: SyntaxNode[] = [];
    while (!this.took('}')) {
      const member = this.property();
      if (member !== undefined) members.push(member);
      if (!this.took(',')) this.took(';');
    }
    return typeNode('object_type', this.since(from), '', members);
  }

  /** One member of an object type; undefined for one with no name. */
  private property(): SyntaxNode | undefined {
    const { from } = this.token;
    let key = this.next();
    // A modifier, unless it is the name.
    while (/^(?:readonly|[+-])$/.test(key.text) && !/^[?:(,;}]$/.test(this.token.text)) {
      key = this.next();
    }
    if (key.kind === 'mark') {
      // An index, a mapped type, or a call's signature.
      if (key.text !== '[' && key.text !== '(') throw new NoType();
      this.token = key;
      this.skip();
      while (this.took('?') || this.took('+') || this.took('-'));
      if (this.is('(')) this.skip();
      if (this.took(':')) this.type();
      return undefined;
    }
    if (key.kind === 'end') throw new NoType();
    const isOptional = this.took('?');
    const isMethod = this.is('(') || this.is('<');
    if (this.is('<')) this.skip();
    if (isMethod) this.skip();
    const type = this.took(':') ? this.type() : undefined;
    const at = this.since(from);
    const name = typeNode(key.kind === 'name' ? 'property_identifier' : 'string', at, key.text);
    if (isMethod) return typeNode('method_signature', at, '', [name], { name });
    const given = type === undefined || !isOptional ? type : optionalType(type);
    const fields = { name, ...(given === undefined ? {} : { type: annotationOf(given) }) };
    return typeNode('property_signature', at, '', [name], fields);
  }
}

/** REAL: the type `span` of `source` writes, its names as `names` gives them; OPAQUE when it is none. */
export function readType(source: TypeSource, span: TypeSpan, names: TypeNames): SyntaxNode {
  try {
    return new TypeReader(source, span, names).read(span.isOpen === true);
  } catch (error: unknown) {
    if (!(error instanceof NoType)) throw error;
    const from = source.start + span.from;
    return opaque({ from, to: Math.max(source.start + span.to, from + 1) });
  }
}
