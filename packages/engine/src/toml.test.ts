// readToml (BMO-258). Expected values are TOML 1.0's (toml.io/en/v1.0.0) by hand, and toml.ts's doc for
// what the reader leaves out: an UNREAD text gives nothing, never a part (controller decision 489).
import { describe, expect, it } from 'vitest';
import { readToml, type TomlValue } from './toml';

/** Tables as objects, so a row reads as the document it stands for. */
const plain = (value: TomlValue | undefined): unknown =>
  value instanceof Map
    ? Object.fromEntries([...value].map(([key, inner]) => [key, plain(inner)]))
    : Array.isArray(value)
      ? value.map(plain)
      : value;

const READ: readonly (readonly [what: string, text: string, want: unknown])[] = [
  ['an empty text', '', {}],
  ['comments and blanks alone', '# one\n\n \t# two\n', {}],
  ['a basic and a literal string', 'a = "x"\nb = \'y\\n\'', { a: 'x', b: 'y\\n' }],
  ['an empty string of each kind', 'a = ""\nb = \'\'', { a: '', b: '' }],
  [
    'an escaped quote before two more, inside a multi-line string',
    String.raw`a = """x \""" y"""`,
    { a: 'x """ y' },
  ],
  ['the escapes', String.raw`a = "\b\t\n\f\r\"\\\u00e9"`, { a: '\b\t\n\f\r"\\é' }],
  ['a # inside a string is no comment', 'a = "x # y" # z', { a: 'x # y' }],
  ['\\r\\n line ends', 'a = "x"\r\nb = """\r\np\r\nq"""\r\n', { a: 'x', b: 'p\nq' }],
  ['a multi-line basic string: the first newline goes', 'a = """\nx\n  y"""', { a: 'x\n  y' }],
  [
    'a backslash at a line end drops the white space after it',
    'a = """x \\\n\n   y\\t"""',
    { a: 'x y\t' },
  ],
  ['a multi-line literal string', "a = '''\nx\\\n\"y'''", { a: 'x\\\n"y' }],
  [
    'quotes inside and right before the closing three',
    'a = """"x" ""y"""""\nb = \'\'\'\'z\'\'\'\'\'',
    { a: '"x" ""y""', b: "'z''" },
  ],
  [
    'a header line inside a multi-line string',
    'a = """\n[b]\n"""\nc = "d"',
    { a: '[b]\n', c: 'd' },
  ],
  ['booleans', 'a = true\nb = false', { a: true, b: false }],
  [
    'numbers are null',
    'a = [0, -17, +1_000, 0x1F, 0o17, 0b01, 1.5, -2e10, 6.02E+2_3, inf, -nan]',
    { a: [null, null, null, null, null, null, null, null, null, null, null] },
  ],
  [
    'an array over lines, with comments and a trailing comma',
    'a = [ # one\n  "x", # two\n\n  ["y", true],\n]\nb = []',
    { a: ['x', ['y', true]], b: [] },
  ],
  [
    'an inline table, empty, nested and dotted',
    'a = {}\nb = { c = "x", d.e = "y", d.f = { "g h" = [ "z" ] } }',
    { a: {}, b: { c: 'x', d: { e: 'y', f: { 'g h': ['z'] } } } },
  ],
  [
    'an array of inline tables, over lines',
    'a = [\n  { b = "x" },\n  { b = "y" }, # two\n]',
    { a: [{ b: 'x' }, { b: 'y' }] },
  ],
  [
    'keys: bare, quoted, dotted with blanks',
    'a-_1 = "w"\n"b c" = "x"\n\'d.e\' = "y"\nf . "g" . h = "z"\nf.i = "u"\n2 = "v"',
    { 'a-_1': 'w', 'b c': 'x', 'd.e': 'y', f: { g: { h: 'z' }, i: 'u' }, 2: 'v' },
  ],
  [
    'headers: dotted, quoted, blanks and a comment',
    '[a.b] # one\nc = "x"\n[ a . "b.c" ]\nd = "y"\n[a]\ne = "z"',
    { a: { b: { c: 'x' }, 'b.c': { d: 'y' }, e: 'z' } },
  ],
  ['an empty table', '[a]\n[b]', { a: {}, b: {} }],
  [
    'an array of tables, and a table of its last one',
    '[[a.b]]\nc = "x"\n[[a.b]]\nc = "y"\n[a.b.d]\ne = "z"\n[[a.b.f]]\n[a.g]',
    { a: { b: [{ c: 'x' }, { c: 'y', d: { e: 'z' }, f: [{}] }], g: {} } },
  ],
  ['one sub-table per element', '[[a]]\n[a.b]\n[[a]]\n[a.b]', { a: [{ b: {} }, { b: {} }] }],
  ['a key named __proto__', '[__proto__]\na = "x"', JSON.parse('{"__proto__":{"a":"x"}}')],
];

/** Valid TOML that the reader leaves out: the doc's first UNREAD list. */
const LEFT_OUT: readonly (readonly [what: string, text: string])[] = [
  ['a date', 'a = 1979-05-27'],
  ['a date and time', 'a = 1979-05-27 07:32:00Z'],
  ['a time in an array', 'a = [07:32:00]'],
  ['the eight-digit escape', String.raw`a = "\U0001F600"`],
  ['a header into a table a dotted key made', '[t]\na.b = "x"\n[t.a.c]\nd = "y"'],
  ['an array-of-tables header into one', 'a.b = "x"\n[[a.c]]\nd = "y"'],
];

const NOT_TOML: readonly (readonly [what: string, text: string])[] = [
  ['a key twice', 'a = "x"\na = "y"'],
  ['a key twice, once quoted', 'a = "x"\n"a" = "y"'],
  ['a key twice in an inline table', 'a = { b = "x", b = "y" }'],
  ['a header twice', '[a]\n[b]\n[a]'],
  ['a header twice, after a longer one', '[a.b]\n[a]\n[a]'],
  ['a header that names a string', 'a = "x"\n[a]'],
  ['a header that names a table a dotted key made', '[t]\na.b = "x"\n[t.a]\nd = "y"'],
  ['a header that names a value inside a table', '[a]\nb = "x"\n[a.b]'],
  ['a header into an inline table', 'a = { b = "x" }\n[a.c]'],
  ['a header into a static array', 'a = [{ b = "x" }]\n[a.c]'],
  ['an array-of-tables header on a static array', 'a = []\n[[a]]'],
  ['an array-of-tables header on a table', '[a]\n[[a]]'],
  ['an array-of-tables header on a table made on the way', '[a.b]\n[[a]]'],
  ['a table header on an array of tables', '[[a]]\n[a]'],
  ['a dotted key through a string', 'a = "x"\na.b = "y"'],
  ['a dotted key through a table a header made', '[a.b]\nc = "x"\n[a]\nb.d = "y"'],
  ['a dotted key through an inline table', 'a = { b = "x" }\na.c = "y"'],
  ['a dotted key ending on a table', 'a.b = "x"\na = "y"'],
  ['a newline in an inline table', 'a = { b = "x",\n c = "y" }'],
  ['a trailing comma in an inline table', 'a = { b = "x", }'],
  ['two commas in an array', 'a = ["x",,"y"]'],
  ['a missing comma', 'a = ["x" "y"]'],
  ['an array that never closes', 'a = ["x",'],
  ['a string that never closes', 'a = "x'],
  ['a newline in a string', 'a = "x\ny"'],
  ['a multi-line string that never closes', 'a = """x"'],
  ['six quotes at the end of a multi-line string', 'a = """x""""""'],
  ['six at the end of a literal one', "a = '''x''''''"],
  ['an unknown escape', String.raw`a = "\q"`],
  ['an escape with a hex digit missing', String.raw`a = "\u00e"`],
  ['an escaped surrogate', String.raw`a = "\ud83d\ude00"`],
  ['a control character', 'a = "x\u0001"'],
  ['a control character in a comment', '# \u0001\na = "x"'],
  ['DEL in a string', 'a = "x\u007f"'],
  ['a bare carriage return in a comment', '# one\ra = "x"\n'],
  ['a bare carriage return', 'a = "x"\rb = "y"'],
  ['a byte order mark', '\uFEFFa = "x"'],
  ['no value', 'a ='],
  ['no equals sign', 'a'],
  ['an empty bare key', ' = "x"'],
  ['an empty part in a dotted key', 'a..b = "x"'],
  ['a multi-line string as a key', '"""a""" = "x"'],
  ['a bare word as a value', 'a = x'],
  ['a number with a leading zero', 'a = 01'],
  ['a number with two underscores', 'a = 1__0'],
  ['a float with no digit after the point', 'a = 1.'],
  ['True', 'a = True'],
  ['two values on a line', 'a = "x" b = "y"'],
  ['text after a header', '[a] b = "x"'],
  ['a header that never closes', '[a\nb = "x"'],
  ['an empty header', '[]'],
  ['an array-of-tables header closed once', '[[a]\n'],
  ['one bad line after good ones', '[project]\nname = "x"\n\noops'],
];

describe('readToml', () => {
  it.each(READ)('reads %s', (_what, text, want) => {
    expect(plain(readToml(text))).toEqual(want);
  });

  it('keys are in document order', () => {
    expect([...(readToml('b = "1"\na = "2"\n[c]\n') ?? [])].map(([key]) => key)).toEqual([
      'b',
      'a',
      'c',
    ]);
  });

  it.each(LEFT_OUT)('leaves the whole text unread: %s', (_what, text) => {
    expect(readToml(`[build-system]\nbuild-backend = "x"\n[z]\n`)).not.toBeUndefined();
    // Before and after the good lines: never the part that could be read.
    expect(readToml(text)).toBeUndefined();
    expect(readToml(`${text}\n[z]\ny = "w"\n`)).toBeUndefined();
  });

  it.each(NOT_TOML)('%s: unread', (_what, text) => {
    expect(readToml(text)).toBeUndefined();
  });
});
