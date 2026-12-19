// A reader of TOML 1.0 documents for the engine's configuration reading (BMO-258). Pure, no I/O.

/** A value as `readToml` gives it. */
export type TomlValue = string | boolean | null | readonly TomlValue[] | TomlTable;
export type TomlTable = ReadonlyMap<string, TomlValue>;

type MutableTable = Map<string, TomlValue>;

/** Anything the reader does not read: the WHOLE text becomes UNREAD. */
class Unread extends Error {}

const BLANKS = /[ \t]*/y;
const LINE_END = /[ \t]*(?:#[^\n]*)?(?:\n|$)/y;
const GAP = /(?:[ \t\n]|#[^\n]*)*/y;
const BARE = /[A-Za-z0-9_-]+/y;
const LITERAL = /'([^'\n]*)'/y;
const BASIC = /"((?:[^"\\\n]|\\.)*)"/y;
const LITERAL_LINES = /'''\n?([\s\S]*?)'''(?!')/y;
const BASIC_LINES = /"""\n?((?:[^\\]|\\[\s\S])*?)"""(?!")/y;
const BOOLEAN = /(true|false)(?![\w.:+-])/y;
const NUMBER =
  /(?:0x[\dA-Fa-f](?:_?[\dA-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|[+-]?(?:inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?))(?![\w.:+-])/y;

/** The escapes TOML allows inside a basic string; anything else is UNREAD. */
const ESCAPES: ReadonlyMap<string, string> = new Map<string, string>([
  ['b', '\b'],
  ['t', '\t'],
  ['n', '\n'],
  ['f', '\f'],
  ['r', '\r'],
  ['"', '"'],
  ['\\', '\\'],
]);

/** `text` with its escapes read. */
function unescaped(text: string): string {
  return text.replaceAll(
    /\\(?:u([\dA-Fa-f]{4})|([btnfr"\\])|([ \t]*\n[ \t\n]*)|)/g,
    (whole: string, hex?: string, escape?: string, cut?: string): string => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        if (code >= 0xd800 && code <= 0xdfff) throw new Unread(`escape \\u${hex}`);
        return String.fromCharCode(code);
      }
      const read = cut === undefined ? ESCAPES.get(escape ?? '') : '';
      if (read === undefined) throw new Unread(`escape ${whole}`);
      return read;
    },
  );
}

/** Where the reader stands in the text: enough to read one document, no more. */
class Reader {
  constructor(private readonly text: string) {}

  private at = 0;

  /** `re` at the cursor; the cursor moves past the match when there is one. */
  take(re: RegExp): RegExpExecArray | undefined {
    re.lastIndex = this.at;
    const match = re.exec(this.text);
    if (match === null) return undefined;
    this.at = re.lastIndex;
    return match;
  }

  /** Nothing left to read. */
  get done(): boolean {
    return this.at >= this.text.length;
  }

  /** True when the cursor stands on `one`, without moving it. */
  on(one: string): boolean {
    return this.text.startsWith(one, this.at);
  }

  /** Past `one` when the cursor stands on it, moving nothing when it does not. */
  skip(one: string): boolean {
    if (!this.on(one)) return false;
    this.at += one.length;
    return true;
  }

  /** `re`, or UNREAD. */
  expect(re: RegExp): void {
    if (this.take(re) === undefined) throw new Unread(`expected ${re.source}`);
  }

  /** The exact `one`, or UNREAD. */
  eat(one: string): void {
    if (!this.skip(one)) throw new Unread(`expected ${one}`);
  }

  /** A string: the two multi-line forms first, else a single-line one. */
  string(): string | undefined {
    const literal = this.take(LITERAL_LINES);
    if (literal !== undefined) {
      const content = literal[1] ?? '';
      if (content.includes("'''")) throw new Unread('a multi-line literal string');
      return content;
    }
    const basic = this.take(BASIC_LINES);
    if (basic !== undefined) {
      const content = basic[1] ?? '';
      if (content.replaceAll(/\\[\s\S]/g, '').includes('"""')) {
        throw new Unread('a multi-line basic string');
      }
      return unescaped(content);
    }
    if (this.on("'''") || this.on('"""')) throw new Unread('a string that never closes');
    return this.line();
  }

  /** A single-line string, either quote, or undefined. */
  line(): string | undefined {
    const literal = this.take(LITERAL);
    if (literal !== undefined) return literal[1] ?? '';
    const basic = this.take(BASIC);
    if (basic !== undefined) return unescaped(basic[1] ?? '');
    return undefined;
  }

  /** The dotted parts of a key, and the blanks after it. */
  key(): string[] {
    const parts: string[] = [];
    for (;;) {
      if (this.on("'''") || this.on('"""')) throw new Unread('a multi-line string as a key');
      const part = this.take(BARE)?.[0] ?? this.line();
      if (part === undefined) throw new Unread('a key');
      parts.push(part);
      this.take(BLANKS);
      if (this.skip('.')) {
        this.take(BLANKS);
      } else {
        return parts;
      }
    }
  }

  /** The value on the cursor. */
  value(): TomlValue {
    const text = this.string();
    if (text !== undefined) return text;
    const boolean = this.take(BOOLEAN);
    if (boolean !== undefined) return boolean[1] === 'true';
    const number = this.take(NUMBER);
    if (number !== undefined) return null;
    if (this.skip('[')) return this.array();
    if (this.skip('{')) return this.inline();
    throw new Unread('a value');
  }

  /** An array, from just after the `[`. */
  array(): TomlValue {
    const items: TomlValue[] = [];
    this.take(GAP);
    for (;;) {
      if (this.skip(']')) break;
      items.push(this.value());
      this.take(GAP);
      if (this.skip(']')) break;
      if (!this.skip(',')) throw new Unread('an array');
      this.take(GAP);
    }
    return items;
  }

  /** An inline table, from just after the `{`. */
  inline(): MutableTable {
    const table: MutableTable = new Map();
    this.take(BLANKS);
    if (this.skip('}')) return table;
    const dotted = new Set<TomlValue>();
    for (;;) {
      this.pair(table, dotted);
      this.take(BLANKS);
      if (this.skip('}')) break;
      if (!this.skip(',')) throw new Unread('an inline table');
      this.take(BLANKS);
    }
    return table;
  }

  /** One `key = value` pair, put at `dotted`'s path in `table`. */
  pair(table: MutableTable, dotted: Set<TomlValue>): void {
    const parts = this.key();
    this.eat('=');
    this.take(BLANKS);
    const value = this.value();
    let where = table;
    for (const part of parts.slice(0, -1)) {
      const had = where.get(part);
      if (had === undefined) {
        const inner: MutableTable = new Map();
        where.set(part, inner);
        dotted.add(inner);
        where = inner;
      } else if (dotted.has(had) && had instanceof Map) {
        where = had;
      } else {
        throw new Unread(`a key through ${part}`);
      }
    }
    const last = parts.at(-1) ?? '';
    if (where.has(last)) throw new Unread(`a key twice: ${last}`);
    where.set(last, value);
  }
}

/** How the headers made the tables, and the arrays that `[[x]]` made. */
interface Heads {
  readonly root: MutableTable;
  /** Named by a header: never opened again. */
  readonly opened: Set<TomlValue>;
  /** Made on the way to one: a later header may open it. */
  readonly passed: Set<TomlValue>;
  readonly lists: Set<TomlValue>;
}

/** The table that the header `[parts]` (with `list`, `[[parts]]`) opens. */
function openTable(heads: Heads, parts: readonly string[], list: boolean): MutableTable {
  const { root, opened, passed, lists } = heads;
  const last = parts.at(-1) ?? '';
  let table = root;
  for (const part of parts.slice(0, -1)) {
    let next = table.get(part);
    if (next === undefined) {
      next = new Map<string, TomlValue>();
      table.set(part, next);
      passed.add(next);
    }
    if (Array.isArray(next) && lists.has(next)) next = next.at(-1);
    if (!(next instanceof Map && (passed.has(next) || opened.has(next)))) {
      throw new Unread(`a header through ${part}`);
    }
    table = next;
  }
  const had = table.get(last);
  if (!list && had instanceof Map && passed.delete(had)) {
    opened.add(had);
    return had;
  }
  const made: MutableTable = new Map();
  opened.add(made);
  if (had === undefined) {
    const held = list ? [made] : made;
    if (list) lists.add(held);
    table.set(last, held);
  } else if (list && Array.isArray(had) && lists.has(had)) {
    had.push(made);
  } else {
    throw new Unread(`a header on ${last}`);
  }
  return made;
}

/**
 * The root table of `text` read as a TOML 1.0 document, or undefined: UNREAD. One thing this reader
 * does not read makes the WHOLE text unread, so a caller never sees part of a file or a wrong
 * value (controller decision 489). What it reads:
 * - Newlines `\n` and `\r\n` (read as `\n`), comments, blanks (space and tab).
 * - Strings: basic `"..."` with the escapes `\b \t \n \f \r \" \\ \uXXXX`, literal `'...'`, and the
 *   multi-line forms `"""..."""` and `'''...'''` (a newline right after the opening quotes is dropped;
 *   in the basic form a backslash that ends a line drops the white space and newlines after it; one or
 *   two quotes may stand right before the closing three).
 * - `true`, `false`; an integer or a float as TOML writes it (`1_000`, `0x1f`, `-1.5e3`, `inf`) is
 *   `null`: no caller reads a number.
 * - Arrays, over any number of lines, with comments and a trailing comma. Inline tables on one line.
 * - Keys: bare (`A-Za-z0-9_-`), quoted (either single-line string), dotted, with blanks around dots.
 * - `[a.b]` opens the table at that path, making each missing table on the way; `[[a.b]]` appends a new
 *   table to the array there and opens it; a path through an array of tables goes into its last table.
 *
 * UNREAD, valid TOML it leaves out: dates and times; the escape `\UXXXXXXXX`; a header whose path goes
 * into a table that a dotted key made (`a.b = 1` then `[a.c]`). UNREAD, not TOML 1.0: a key written
 * twice, a header that names a table opened before or a value that is no table (an inline table and
 * an array written as a value included), `[[a]]` where `a` is anything but an array of tables, a
 * dotted key through a table that no dotted key made, a newline or a trailing comma in an inline table,
 * any other escape, `\uD800` to `\uDFFF`, a newline in a single-line string, a control character but
 * tab, a byte order mark, a missing value, and anything after a value or a header but a comment.
 */
export function readToml(text: string): TomlTable | undefined {
  // REAL
  const plain = text.replaceAll('\r\n', '\n');
  // oxlint-disable-next-line no-control-regex -- TOML forbids them
  if (/[\u0000-\u0008\u000B-\u001F\u007F]/.test(plain) || plain.startsWith('\uFEFF')) {
    return undefined;
  }
  try {
    const root: MutableTable = new Map();
    const reader = new Reader(plain);
    const dotted = new Set<TomlValue>();
    const heads: Heads = { root, opened: new Set(), passed: new Set(), lists: new Set() };
    let table: MutableTable = root;
    while (!reader.done) {
      reader.take(BLANKS);
      if (reader.take(LINE_END) !== undefined) continue;
      const list = reader.skip('[[');
      if (list || reader.skip('[')) {
        reader.take(BLANKS);
        const parts = reader.key();
        reader.take(BLANKS);
        reader.eat(list ? ']]' : ']');
        reader.expect(LINE_END);
        table = openTable(heads, parts, list);
        continue;
      }
      reader.pair(table, dotted);
      reader.expect(LINE_END);
    }
    return root;
  } catch (error) {
    if (error instanceof Unread) return undefined;
    throw error;
  }
}
