// REAL (U6c.3c, BMO-58; controller decisions 151d and 159): the stub-alias verdict. basedpyright
// follows typeshed: where the resolver names the runtime definition, the oracle may name only a
// `.pyi` stub outside the workspace that declares the same name. Such a site is neither agreement
// nor disagreement.
import { fileURLToPath } from 'node:url';
import type { SourceRange } from '@cpg/model';
import type { OracleAnswer, ResolverAnswer } from './compare';

/** The text an outside location names: its file's text at its range; undefined when unreadable. */
export type StubText = (uri: string, range: SourceRange) => string | undefined;

/** One simple-identifier character (symbols.ts: `[A-Za-z0-9_+$-]`). */
function isSimpleChar(ch: string): boolean {
  return (
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= 'a' && ch <= 'z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '_' ||
    ch === '+' ||
    ch === '$' ||
    ch === '-'
  );
}

/**
 * A backticked part starting at `open` (the opening backtick). A doubled backtick is one literal
 * backtick; a single backtick closes. undefined when the closer is missing.
 */
function readBackticked(
  fqn: string,
  open: number,
): { readonly value: string; readonly next: number } | undefined {
  let i = open + 1;
  let value = '';
  while (i < fqn.length) {
    if (fqn[i] === '`') {
      if (fqn[i + 1] === '`') {
        value += '`';
        i += 2;
      } else {
        return { value, next: i + 1 };
      }
    } else {
      value += fqn[i] ?? '';
      i += 1;
    }
  }
  return undefined;
}

/** The index just after a local owner's `` "`" esc(path) "`" "/" ``; undefined when it is not one. */
function endOfLocalOwner(fqn: string): number | undefined {
  if (!fqn.startsWith('`')) return undefined;
  const path = readBackticked(fqn, 0);
  if (path === undefined || fqn[path.next] !== '/') return undefined;
  return path.next + 1;
}

/** A descriptor name at `i`: a non-empty simple identifier, or a non-empty backticked name. */
function readDescriptorName(
  fqn: string,
  i: number,
): { readonly value: string; readonly next: number } | undefined {
  if (fqn[i] === '`') {
    const escaped = readBackticked(fqn, i);
    if (escaped === undefined || escaped.value.length === 0) return undefined;
    return escaped;
  }
  let j = i;
  while (j < fqn.length && isSimpleChar(fqn[j] ?? '')) j += 1;
  if (j === i) return undefined;
  return { value: fqn.slice(i, j), next: j };
}

/** The index just after one suffix (`/`, `#`, `.` or `().`); undefined when the suffix is not there. */
function endOfSuffix(fqn: string, i: number): number | undefined {
  if (fqn.startsWith('().', i)) return i + 3;
  const ch = fqn[i];
  if (ch === '/' || ch === '#' || ch === '.') return i + 1;
  return undefined;
}

/**
 * The name of a local SYMBOL fqn's last descriptor, by symbols.ts's grammar (`` "`" esc(path) "`"
 * "/" descriptor* ``; a descriptor is a name then `/`, `#`, `.` or `().`; a name is
 * `[A-Za-z0-9_+$-]+` or `` "`" esc(name) "`" ``, esc doubling each backtick). `` `queue.py`/Empty# ``
 * is `Empty`, `` `m.py`/C#run(). `` is `run`, an escaped name is unescaped. undefined for an
 * external fqn, a module's own fqn (no descriptor), or text the grammar does not parse whole.
 */
export function lastDescriptorName(fqn: string): string | undefined {
  const start = endOfLocalOwner(fqn);
  if (start === undefined) return undefined;
  let i = start;
  let last: string | undefined;
  while (i < fqn.length) {
    const name = readDescriptorName(fqn, i);
    if (name === undefined) return undefined;
    const next = endOfSuffix(fqn, name.next);
    if (next === undefined) return undefined;
    last = name.value;
    i = next;
  }
  return last;
}

/**
 * The text of a one-row `range` in `text`. Rows split on `\r\n`, `\r` or `\n` (LSP's line ends);
 * columns count UTF-16 code units. undefined when the range spans rows, its start column is past its
 * end column, its row does not exist, or its end column is past the row's length (a column may equal
 * it).
 */
export function nameAtRange(text: string, range: SourceRange): string | undefined {
  if (range.startRow !== range.endRow || range.startColumn > range.endColumn) return undefined;
  const row = text.split(/\r\n|\r|\n/)[range.startRow];
  if (row === undefined || range.endColumn > row.length) return undefined;
  return row.slice(range.startColumn, range.endColumn);
}

/**
 * A StubText over `readText` (absolute path to text): a `file:` uri is read at its path
 * (`fileURLToPath`, percent-decoded), at most once per uri, a failed read included; the answer is
 * nameAtRange of that text. A uri that is not a `file:` uri, or whose read throws, gives undefined.
 */
export function stubTextReader(readText: (path: string) => string): StubText {
  const cache = new Map<string, string | undefined>();
  return (uri, range) => {
    if (!cache.has(uri)) {
      let text: string | undefined;
      if (!uri.startsWith('file:')) {
        text = undefined;
      } else {
        try {
          text = readText(fileURLToPath(uri));
        } catch {
          text = undefined;
        }
      }
      cache.set(uri, text);
    }
    const text = cache.get(uri);
    return text === undefined ? undefined : nameAtRange(text, range);
  };
}

/**
 * Decision 151d, literal by decision 159. True iff `resolver` is `resolved` with a `definition`, N =
 * lastDescriptorName(its target) is defined, `oracle` is `answered` with at least one location, and
 * EVERY location has no filePath (not an indexed file), a uri ending `.pyi`, and `stubText(uri,
 * range) === N`. One location inside the workspace, or one that is not a `.pyi`, makes it false.
 */
export function isStubAlias(
  resolver: ResolverAnswer,
  oracle: OracleAnswer,
  stubText: StubText,
): boolean {
  if (resolver.status !== 'resolved' || resolver.definition === undefined) return false;
  const n = lastDescriptorName(resolver.target);
  if (n === undefined || oracle.kind !== 'answered' || oracle.locations.length === 0) return false;
  return oracle.locations.every(
    (loc) =>
      loc.filePath === undefined && loc.uri.endsWith('.pyi') && stubText(loc.uri, loc.range) === n,
  );
}
