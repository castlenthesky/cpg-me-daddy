// What a JSDoc comment of a JavaScript file says of types (issue 125): its tags, and the types, parameters, typedefs
// and imports they name, as TypeScript reads them in a JavaScript file. Text alone: jsdoc-types.ts reads a type, and
// jsdoc-view.ts says what code a comment belongs to.

/** A part of a comment's text, which JsdocComment.text has. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** The text of a type. With `isOpen` other words may follow the type in it. */
export interface TypeSpan extends Span {
  readonly isOpen?: true;
}

/** What `@param`, `@property` or `@typedef` names, with its type. */
export interface NamedType {
  /** The dotted name: `o.tool` is a property of the parameter `o`. */
  readonly path: readonly string[];
  readonly type?: Span;
  /** Its name stands in brackets: `[name]`, `[name=1]`. */
  readonly isOptional: boolean;
}

/** A name that `@typedef` or `@callback` gives a type. */
export interface Typedef {
  readonly name: string;
  readonly type?: Span;
  readonly properties: readonly NamedType[];
  /** The type is a function's. */
  readonly isCallback: boolean;
  readonly templates: readonly string[];
}

/** A name that `@import` binds: what the module exports as `imported`, or all of it. */
export interface JsdocImport {
  readonly local: string;
  readonly module: string;
  readonly imported?: string;
}

interface Tag extends Span {
  readonly name: string;
}

/** A tag starts a line or follows a space; text in backticks holds none. */
const TAG = /`[^`\n]*`|(?<![^\s])@([A-Za-z]+)/g;
const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$]*/u;
const NAME_PATH = new RegExp(
  `^\\s*(\\[?)\\s*(${NAME.source}(?:(?:\\[\\])?\\.${NAME.source})*)`,
  'u',
);
const TEMPLATE = new RegExp(
  `^\\s*(?:\\[\\s*(${NAME.source})[^\\]]*\\]|(${NAME.source}))\\s*(,?)`,
  'u',
);
const FROM = /\bfrom\s*(['"])([^'"\n]+)\1/;
const IMPORTED = new RegExp(
  `^(${NAME.source}|'[^'\\n]*'|"[^"\\n]*")(?:\\s+as\\s+(${NAME.source}))?$`,
  'u',
);

const blank = (text: string): string => text.replaceAll(/[^\n]/g, ' ');

/** The end of the braces that open at `from`, a string in them read whole; -1 when they do not close. */
function closeOf(text: string, from: number, to: number): number {
  let depth = 0;
  for (let at = from; at < to; at += 1) {
    const char = text[at];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return at;
    } else if (char === '"' || char === "'" || char === '`') {
      const end = text.indexOf(char, at + 1);
      if (end === -1 || end >= to) return -1;
      at = end;
    }
  }
  return -1;
}

/** One JSDoc comment. */
export class JsdocComment {
  /** The comment's text with its marks (`/**`, a line's `*`) blank, so every place is the code's. */
  readonly text: string;
  private readonly tags: readonly Tag[];
  private namedParams: readonly NamedType[] | undefined;

  constructor(
    written: string,
    /** Where the comment starts in the file. */
    readonly start: number,
    /** It ends the line of the code before it, so it is no comment of the statement after it. */
    readonly isTrailing: boolean,
  ) {
    this.text = written
      .replace(/^\/\*\*/, blank)
      .replace(/\*\/$/, blank)
      .replaceAll(/\n[ \t]*\*/g, blank);
    const found = [...this.text.matchAll(TAG)].filter(([, name]) => name !== undefined);
    this.tags = found.map(({ 0: whole, 1: name = '', index }, i) => ({
      name,
      from: index + whole.length,
      to: found[i + 1]?.index ?? this.text.length,
    }));
  }

  private tagged(...names: readonly string[]): readonly Tag[] {
    return this.tags.filter(({ name }) => names.includes(name));
  }

  /** The `{..}` that starts `tag`'s text, without its braces, and where the text goes on. */
  private braced({ from, to }: Span): { readonly type?: Span; readonly rest: Span } {
    const open = from + (/^\s*/.exec(this.text.slice(from, to))?.[0].length ?? 0);
    const close = this.text[open] === '{' ? closeOf(this.text, open, to) : -1;
    return close === -1
      ? { rest: { from, to } }
      : { type: { from: open + 1, to: close }, rest: { from: close + 1, to } };
  }

  /** The type and the name of a `@param {T} name` or a `@param name {T}`. */
  private named(tag: Span): NamedType | undefined {
    const first = this.braced(tag);
    const { from, to } = first.rest;
    const [whole, bracket, name] = NAME_PATH.exec(this.text.slice(from, to)) ?? [];
    if (whole === undefined || name === undefined) return undefined;
    const type = first.type ?? this.braced({ from: from + whole.length, to }).type;
    return {
      path: name.replaceAll('[]', '').split('.'),
      ...(type === undefined ? {} : { type }),
      isOptional: bracket === '[',
    };
  }

  /** The type of the first `@type`, whose braces may be left out. */
  get type(): TypeSpan | undefined {
    const [tag] = this.tagged('type');
    if (tag === undefined) return undefined;
    return this.braced(tag).type ?? { from: tag.from, to: tag.to, isOpen: true };
  }

  /** What the `@param`s name. Those after an `@overload` are that signature's. */
  get params(): readonly NamedType[] {
    const limit = this.tagged('overload')[0]?.from ?? Infinity;
    this.namedParams ??= this.tagged('param', 'arg', 'argument')
      .filter(({ from }) => from < limit)
      .flatMap((tag) => this.named(tag) ?? []);
    return this.namedParams;
  }

  /** The type of the first `@returns`. */
  get returns(): Span | undefined {
    const [tag] = this.tagged('returns', 'return');
    return tag === undefined ? undefined : this.braced(tag).type;
  }

  get hasThis(): boolean {
    return this.tagged('this').length > 0;
  }

  /** The names of type parameters that the `@template`s from `after` to `before` give. */
  templates(after = 0, before = Infinity): readonly string[] {
    return this.tagged('template')
      .filter(({ from }) => from > after && from < before)
      .flatMap((tag) => {
        const names: string[] = [];
        let { from } = this.braced(tag).rest;
        for (let more = true; more;) {
          const [whole = '', quoted, plain, comma] =
            TEMPLATE.exec(this.text.slice(from, tag.to)) ?? [];
          const name = quoted ?? plain;
          if (name !== undefined) names.push(name);
          from += whole.length;
          more = name !== undefined && comma === ',';
        }
        return names;
      });
  }

  /** What the `@typedef`s and `@callback`s name, each with the tags up to the next one. */
  get typedefs(): readonly Typedef[] {
    const starts = this.tagged('typedef', 'callback');
    return starts.flatMap((tag, i) => {
      const named = this.named(tag);
      const [name, ...more] = named?.path ?? [];
      if (named === undefined || name === undefined || more.length > 0) return [];
      const end = starts[i + 1]?.from ?? Infinity;
      const own = this.tags.filter(({ from }) => from > tag.from && from < end);
      const [alone] = own.filter((part) => part.name === 'type');
      const type = named.type ?? (alone === undefined ? undefined : this.braced(alone).type);
      return {
        name,
        ...(type === undefined ? {} : { type }),
        properties: own
          .filter((part) => part.name === 'property' || part.name === 'prop')
          .flatMap((part) => this.named(part) ?? []),
        isCallback: tag.name === 'callback',
        // One before the first typedef is that one's.
        templates: this.templates(i === 0 ? 0 : tag.from, end),
      };
    });
  }

  /** The names the `@import`s bind. */
  get imports(): readonly JsdocImport[] {
    return this.tagged('import').flatMap(({ from, to }) => {
      const text = this.text.slice(from, to);
      const found = FROM.exec(text);
      const module = found?.[2];
      if (found === null || module === undefined) return [];
      const clause = text.slice(0, found.index);
      const open = clause.indexOf('{');
      const names = open === -1 ? '' : clause.slice(open + 1, clause.lastIndexOf('}'));
      const listed = names.split(',').flatMap((one) => {
        const [, imported, local = imported] = IMPORTED.exec(one.trim()) ?? [];
        if (imported === undefined || local === undefined) return [];
        return { local, module, imported: imported.replaceAll(/^['"]|['"]$/g, '') };
      });
      const outside = (open === -1 ? clause : clause.slice(0, open)).split(',');
      const whole = outside.flatMap((one) => {
        const [, star, local] =
          new RegExp(`^(\\*\\s*as\\s+)?(${NAME.source})$`, 'u').exec(one.trim()) ?? [];
        if (local === undefined) return [];
        return star === undefined ? { local, module, imported: 'default' } : { local, module };
      });
      return [...whole, ...listed];
    });
  }
}
