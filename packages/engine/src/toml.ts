// A reader of TOML 1.0 documents for the engine's configuration reading (BMO-258). Pure, no I/O.

/** A value as `readToml` gives it. */
export type TomlValue = string | boolean | null | readonly TomlValue[] | TomlTable;
export type TomlTable = ReadonlyMap<string, TomlValue>;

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
export function readToml(_text: string): TomlTable | undefined {
  // SEAT (BMO-258): reads nothing yet.
  throw new Error('SEAT: readToml (BMO-258)');
}
