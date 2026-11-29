// SEAT (U6c.3c, BMO-58; controller decisions 151d and 159): the stub-alias verdict. basedpyright
// follows typeshed: where the resolver names the runtime definition, the oracle may name only a
// `.pyi` stub outside the workspace that declares the same name. Such a site is neither agreement
// nor disagreement.
import type { SourceRange } from '@cpg/model';
import type { OracleAnswer, ResolverAnswer } from './compare';

/** The text an outside location names: its file's text at its range; undefined when unreadable. */
export type StubText = (uri: string, range: SourceRange) => string | undefined;

/**
 * The name of a local SYMBOL fqn's last descriptor, by symbols.ts's grammar (`` "`" esc(path) "`"
 * "/" descriptor* ``; a descriptor is a name then `/`, `#`, `.` or `().`; a name is
 * `[A-Za-z0-9_+$-]+` or `` "`" esc(name) "`" ``, esc doubling each backtick). `` `queue.py`/Empty# ``
 * is `Empty`, `` `m.py`/C#run(). `` is `run`, an escaped name is unescaped. undefined for an
 * external fqn, a module's own fqn (no descriptor), or text the grammar does not parse whole.
 */
export function lastDescriptorName(_fqn: string): string | undefined {
  throw new Error('SEAT: lastDescriptorName (U6c.3c)');
}

/**
 * The text of a one-row `range` in `text`. Rows split on `\r\n`, `\r` or `\n` (LSP's line ends);
 * columns count UTF-16 code units. undefined when the range spans rows, its start column is past its
 * end column, its row does not exist, or its end column is past the row's length (a column may equal
 * it).
 */
export function nameAtRange(_text: string, _range: SourceRange): string | undefined {
  throw new Error('SEAT: nameAtRange (U6c.3c)');
}

/**
 * A StubText over `readText` (absolute path to text): a `file:` uri is read at its path
 * (`fileURLToPath`, percent-decoded), at most once per uri, a failed read included; the answer is
 * nameAtRange of that text. A uri that is not a `file:` uri, or whose read throws, gives undefined.
 */
export function stubTextReader(_readText: (path: string) => string): StubText {
  throw new Error('SEAT: stubTextReader (U6c.3c)');
}

/**
 * Decision 151d, literal by decision 159. True iff `resolver` is `resolved` with a `definition`, N =
 * lastDescriptorName(its target) is defined, `oracle` is `answered` with at least one location, and
 * EVERY location has no filePath (not an indexed file), a uri ending `.pyi`, and `stubText(uri,
 * range) === N`. One location inside the workspace, or one that is not a `.pyi`, makes it false.
 */
export function isStubAlias(
  _resolver: ResolverAnswer,
  _oracle: OracleAnswer,
  _stubText: StubText,
): boolean {
  throw new Error('SEAT: isStubAlias (U6c.3c)');
}
