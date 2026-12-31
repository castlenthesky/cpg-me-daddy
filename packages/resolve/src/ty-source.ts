// A Python file as the rules of ty-text.ts read it: its logical lines, the classes and defs they start or
// stand in, and what its names are bound to; and the edits that keep every token where it is.
import type { LookupPythonClass, RefSite } from './contract';
import type { PythonFile } from './python-scripts';
import { startsOf } from './ty-bases';

export type Span = readonly [from: number, to: number];

/** `text` in the place of what stands from `from` to `to`. */
export interface Edit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** `text` for `span`, with spaces up to its length. */
export const put = ([from, to]: Span, text: string): Edit => ({
  from,
  to,
  text: text.padEnd(to - from),
});

export const blanked = (text: string, [from, to]: Span): Edit => ({
  from,
  to,
  text: text.slice(from, to).replace(/[^\r\n]/g, ' '),
});

/** `text` with `edits` made; of two that meet, the first. */
export function edited(text: string, edits: readonly Edit[]): string {
  let shown = '';
  let at = 0;
  for (const edit of edits.toSorted((a, b) => a.from - b.from)) {
    if (edit.from < at) continue;
    shown += text.slice(at, edit.from) + edit.text;
    at = edit.to;
  }
  return shown + text.slice(at);
}

const TOKEN =
  /"""(?:[^"\\]+|\\[\s\S]|"(?!""))*(?:"""|$)|'''(?:[^'\\]+|\\[\s\S]|'(?!''))*(?:'''|$)|"(?:[^"\\\n]+|\\[\s\S])*"?|'(?:[^'\\\n]+|\\[\s\S])*'?|#[^\n]*|[()[\]{}]|\\\r?\n|\r?\n/g;

/**
 * `text` with one line for each logical line of Python, every offset kept: a string is `"` all through,
 * a comment and a line break inside brackets or after a backslash are spaces.
 */
export function codeOf(text: string): string {
  let depth = 0;
  return text.replace(TOKEN, (token) => {
    const c = token.charAt(0);
    if (c === '"' || c === "'") return '"'.repeat(token.length);
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    else if (c === '#' || c === '\\' || depth > 0) return ' '.repeat(token.length);
    return token.replace('\r', ' ');
  });
}

/** The offset after the bracket that closes the one at `open`. */
export function pastBracket(code: string, open: number): number {
  const bracket = /[()[\]{}]/g;
  bracket.lastIndex = open;
  let depth = 0;
  for (let at = bracket.exec(code); at !== null; at = bracket.exec(code)) {
    depth += '([{'.includes(at[0]) ? 1 : -1;
    if (depth === 0) return at.index + 1;
  }
  return code.length;
}

/** The first of `chars` in `span` that stands outside brackets; the end of `span` without one. */
function outside(code: string, [from, to]: Span, chars: string): number {
  const stop = new RegExp(`[([{${chars}]`, 'g');
  stop.lastIndex = from;
  for (let at = stop.exec(code); at !== null && at.index < to; at = stop.exec(code)) {
    if (chars.includes(at[0])) return at.index;
    stop.lastIndex = pastBracket(code, at.index);
  }
  return to;
}

/** The parts of `span` that commas outside brackets divide. */
export function partsOf(code: string, [from, to]: Span): readonly Span[] {
  const parts: Span[] = [];
  let start = from;
  let end = outside(code, [start, to], ',');
  while (end < to) {
    parts.push([start, end]);
    start = end + 1;
    end = outside(code, [start, to], ',');
  }
  return [...parts, [start, to]];
}

interface Decorator {
  /** From its `@` on. */
  readonly span: Span;
  /** Where its last name starts. */
  readonly last: number;
  readonly parts: readonly string[];
}

/** A `class` or `def` statement. */
export interface Head {
  readonly isClass: boolean;
  readonly name: string;
  readonly indent: number;
  /** The innermost class or def it stands in. */
  readonly owner: Head | undefined;
  readonly decorators: readonly Decorator[];
  /** What stands in its round brackets: the bases, or the parameters. */
  readonly inside: Span;
  /** The return annotation of a def. */
  readonly returns: Span | undefined;
  readonly isGeneric: boolean;
  /** What the extraction says of the class. */
  readonly entry: LookupPythonClass | undefined;
}

/** One logical line, and the innermost class or def it stands in; `head`: the one it starts. */
interface Line {
  readonly span: Span;
  readonly owner: Head | undefined;
  readonly head: Head | undefined;
}

export interface Source {
  readonly text: string;
  readonly code: string;
  readonly lines: readonly Line[];
  readonly file: PythonFile;
  /** The imports that bind each name. */
  readonly imports: ReadonlyMap<string, readonly RefSite[]>;
}

export const NAME = String.raw`[\p{ID_Continue}]+`;
const START = /^[ \t]*(?:@|class\b|def\b|async\b)/;
const DECORATOR = new RegExp(String.raw`^[ \t]*@[ \t]*(${NAME}(?:\.${NAME})*)`, 'u');
const HEAD = new RegExp(
  String.raw`^[ \t]*((?:async[ \t]+)?def|class)[ \t]+(${NAME})[ \t]*(?=([[(:]))`,
  'u',
);

export function sourceOf(text: string, file: PythonFile): Source {
  const code = codeOf(text);
  const starts = startsOf(text);
  const entries = new Map(
    file.pythonClasses?.classes.map((entry) => [
      (starts[entry.position.row] ?? text.length) + entry.position.column,
      entry,
    ]),
  );
  const imports = new Map<string, RefSite[]>();
  for (const site of file.refSites) {
    const { local } = site.importBinding ?? {};
    if (local !== undefined) imports.set(local, [...(imports.get(local) ?? []), site]);
  }
  /** The end of what the brackets at `i` hold, when `open` is there, and what stands after them. */
  const past = (i: number, open: string): number => {
    const next = code.charAt(i) === open ? pastBracket(code, i) : i;
    return next + (/^[ \t]*/.exec(code.slice(next, next + 80))?.[0].length ?? 0);
  };
  const lines: Line[] = [];
  let owner: Head | undefined;
  let decorators: Decorator[] = [];
  let from = 0;
  for (const line of code.split('\n')) {
    const span: Span = [from, from + line.length];
    const start = from;
    from += line.length + 1;
    const indent = line.search(/\S/);
    if (indent === -1) continue;
    while (owner !== undefined && owner.indent >= indent) owner = owner.owner;
    const isStart = START.test(line);
    const [all = '', dotted] = (isStart && DECORATOR.exec(line)) || [];
    if (dotted !== undefined) {
      const parts = dotted.split('.');
      decorators.push({
        span: [start + indent, start + line.trimEnd().length],
        last: start + all.length - (parts.at(-1)?.length ?? 0),
        parts,
      });
      lines.push({ span, owner, head: undefined });
      continue;
    }
    const [before = '', keyword, name] = (isStart && HEAD.exec(line)) || [];
    let head: Head | undefined;
    if (name !== undefined) {
      const open = past(start + before.length, '[');
      const end = past(open, '(');
      const inside: Span = [open + 1, Math.max(open + 1, code.lastIndexOf(')', end))];
      const isClass = keyword === 'class';
      const arrow = code.startsWith('->', end) ? end + 2 : undefined;
      head = {
        isClass,
        name,
        indent,
        owner,
        decorators,
        inside,
        returns: arrow === undefined ? undefined : [arrow, outside(code, [arrow, span[1]], ':')],
        isGeneric: open > start + before.length || code.slice(...inside).includes('['),
        entry: isClass
          ? entries.get(start + line.indexOf(name, indent + 'class'.length))
          : undefined,
      };
    }
    lines.push({ span, owner, head });
    decorators = [];
    owner = head ?? owner;
  }
  return { text, code, lines, file, imports };
}

/** Whether `owner` is `head`, or stands in it. */
export const isIn = (owner: Head | undefined, head: Head): boolean =>
  owner !== undefined && (owner === head || isIn(owner.owner, head));

/** Of a parameter or a field, the annotation and the value: `x: T = v`. */
export function annotationIn(code: string, [from, to]: Span) {
  const [all = '', name = ''] =
    /^[\s*]*([\p{ID_Continue}]+)[ \t]*:/u.exec(code.slice(from, to)) ?? [];
  if (/^(?:|else|try|finally)$/.test(name)) return undefined;
  const type: Span = [from + all.length, outside(code, [from + all.length, to], '=')];
  return { name, type, value: code.slice(type[1] + 1, to).trim() };
}

/** Whether the statement `code` gives `name` a value: `n = v`, `a, n = v`, `n: T = v`, `for n in v`. */
export const isBinding = (code: string, name: string): boolean =>
  new RegExp(
    String.raw`^(?:[^()[\]{}]*[;:,*\s])?${name}\s*(?:[,:][^=()]*)?=(?!=)|(?<![\p{ID_Continue}.])(?:(?:for|with|except|global)\b.*\b${name}\b|${name}\s*:=)`,
    'u',
  ).test(code);

/**
 * Whether a statement other than an import binds `name` in a scope that `head` sees: the module's, that of a
 * class, or that of a def around it.
 */
export function isBoundAgain({ code, lines }: Source, name: string, head?: Head): boolean {
  const word = new RegExp(String.raw`(?<![\p{ID_Continue}.])${name}(?![\p{ID_Continue}])`, 'u');
  return lines.some(({ span, owner, head: own }) => {
    const isSeen = owner === undefined || owner.isClass || (head && isIn(head, owner)) === true;
    if (isSeen && (own?.name === name || isBinding(code.slice(...span), name))) return true;
    const isAround = own?.isClass === false && head !== undefined && isIn(head, own);
    return isAround && word.test(code.slice(...own.inside));
  });
}

/** What the dotted name `parts`, read at `head`, is in one of `modules`; undefined when it may be another. */
export function libraryName(
  source: Source,
  parts: readonly string[],
  modules: ReadonlySet<string>,
  head?: Head,
): string | undefined {
  const [first = '', ...rest] = parts;
  const names = (source.imports.get(first) ?? []).map(({ importBinding: binding }) => {
    if (binding === undefined || binding.relativeDepth > 0 || !modules.has(binding.module))
      return '';
    return binding.imported ?? rest.join('.');
  });
  const [name = ''] = names;
  if (name === '' || names.some((one) => one !== name)) return undefined;
  return isBoundAgain(source, first, head) ? undefined : name;
}
