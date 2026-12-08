/**
 * Python target ranges (BMO-160 part 1a; decisions 308, 308b, 322, 322b): which CPython releases a
 * Python file is checked against, read from the nearest enclosing pyproject.toml with a `[project]`
 * table, or from the config key `python.requires_python`. Pure: the engine hands in the texts.
 */
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';

/**
 * The CPython releases cpg checks a Python project against, oldest first: 3.11 (decision 308b skips
 * 3.10) through the newest stable release (3.15, python.org 2026-12-06). The one list of them: CI's
 * version matrix (BMO-160 part 1b) is tested against it.
 */
export const PYTHON_RELEASES = ['3.11', '3.12', '3.13', '3.14', '3.15'] as const;
export type PythonRelease = (typeof PYTHON_RELEASES)[number];

/** What a pyproject.toml says about `requires-python`, as `readPyproject` reads it. */
type RequiresPython =
  | { readonly kind: 'absent' }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'unread'; readonly reason: string };

/** `none`: no `[project]` table (tool configuration only), so it governs no file. */
export type Pyproject =
  | { readonly kind: 'none' }
  | { readonly kind: 'project'; readonly requiresPython: RequiresPython };

/**
 * A narrow reader of one pyproject.toml (decision 322 Q3): it reads only `[project]`
 * `requires-python` as one basic or literal string, and never guesses.
 *
 * The text is scanned as TOML lexes it, enough to know where a line starts outside any value:
 * - `#` outside a string starts a comment to the end of the line;
 * - strings: basic `"..."` (a backslash escapes the next character), literal `'...'`, and the
 *   multi-line forms `"""..."""` and `'''...'''`, which may span lines;
 * - `[` and `{` outside strings and comments open a value nested one level, `]` and `}` close one.
 *
 * A TABLE HEADER is a line whose first non-blank character is `[` while no value is open (depth 0,
 * outside every string). The header `[project]` (blanks allowed inside the brackets, a comment after
 * it) opens the project table; any other header (`[project.urls]`, `[[tool.x]]`) closes it. With no
 * `[project]` header: `{ kind: 'none' }`.
 *
 * In the project table, a KEY LINE is a line at depth 0, outside strings, whose first non-blank text
 * is `requires-python` followed by blanks and `=`. Its value, the text after `=` with leading blanks
 * dropped, is read so, the first rule that applies giving the result:
 * - starts with `"""` or `'''`: unread `a multi-line string`;
 * - starts with `"`: the string runs to the next `"`. A backslash before it: unread `an escape in the
 *   string`; no `"` on the line: unread `an unterminated string`;
 * - starts with `'`: the string runs to the next `'`; none on the line: unread
 *   `an unterminated string`;
 * - else: unread `not a string`.
 * After the closing quote, only blanks and an optional comment: else unread `text after the string`.
 * The value is the text between the quotes, as written.
 *
 * PROJECT ELSEWHERE (decision 336e): TOML also declares the project table by dotted keys, an
 * inline table, a quoted header and a sub-table header, and the reader never reads those. The result
 * is unread `project declared outside a [project] header`, ahead of every other rule, when any line
 * that starts outside every value and string (depth 0) is:
 * - in the root table (before the first header), a key line whose key is `project`, `"project"` or
 *   `'project'`, followed by blanks and then `=` or `.` (so `projects`, `project-name` are not);
 * - a single-bracket header whose first key is `"project"` or `'project'` (blanks allowed inside the
 *   brackets), whatever follows it (`["project"]`, `[ 'project' ]`, `["project".urls]`);
 * - a single-bracket header `[project.<...>]` in a text with no `[project]` header.
 * A `project` key inside another table is that table's (`[tool.x]` `project = 1`), and `[[...]]`
 * headers are not the project table.
 *
 * Also unread: `[project]` twice (`[project] twice`), `requires-python` twice in it
 * (`requires-python twice`), and a key line whose key is quoted (`"requires-python"` or
 * `'requires-python'`: `a quoted key`). A `[project]` table with no key line: `absent`.
 */
export function readPyproject(text: string): Pyproject {
  let projectTables = 0;
  let inProject = false;
  let inRoot = true;
  let elsewhere = false;
  let subHeaderSeen = false;
  let plainKeys = 0;
  let quotedKeys = 0;
  let value: string | undefined;
  const lexer = new TomlLexer();
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (lexer.atLineStart()) {
      const first = line.trimStart();
      if (first.startsWith('[')) {
        inRoot = false;
        if (!first.startsWith('[[')) {
          if (/^\[[ \t]*(?:"project"|'project')/.test(first)) elsewhere = true;
          else if (/^\[[ \t]*project[ \t]*\./.test(first)) subHeaderSeen = true;
        }
        inProject = /^\[[ \t]*project[ \t]*\][ \t]*(#.*)?$/.test(first);
        if (inProject) projectTables += 1;
      } else if (inRoot) {
        if (/^(?:project|"project"|'project')[ \t]*[=.]/.test(first)) elsewhere = true;
      } else if (inProject) {
        const plain = /^requires-python[ \t]*=[ \t]*/.exec(first);
        if (plain !== null) {
          plainKeys += 1;
          value = first.slice(plain[0].length);
        } else if (/^(?:"requires-python"|'requires-python')[ \t]*=/.test(first)) {
          quotedKeys += 1;
        }
      }
    }
    lexer.feed(line);
  }
  if (elsewhere || (subHeaderSeen && projectTables === 0)) return unreadProject(ELSEWHERE);
  if (projectTables === 0) return { kind: 'none' };
  if (projectTables > 1) return unreadProject('[project] twice');
  if (plainKeys > 1) return unreadProject('requires-python twice');
  if (quotedKeys > 0) return unreadProject('a quoted key');
  if (value === undefined) return { kind: 'project', requiresPython: { kind: 'absent' } };
  const read = readStringValue(value);
  return {
    kind: 'project',
    requiresPython:
      'reason' in read
        ? { kind: 'unread', reason: read.reason }
        : { kind: 'string', value: read.value },
  };
}

const ELSEWHERE = 'project declared outside a [project] header';

function unreadProject(reason: string): Pyproject {
  return { kind: 'project', requiresPython: { kind: 'unread', reason } };
}

/** The `requires-python` value text (after `=` and its blanks) read as one single-line string. */
function readStringValue(rest: string): { value: string } | { reason: string } {
  if (rest.startsWith('"""') || rest.startsWith("'''")) return { reason: 'a multi-line string' };
  const quote = rest[0];
  if (quote !== '"' && quote !== "'") return { reason: 'not a string' };
  const end = rest.indexOf(quote, 1);
  if (end < 0) return { reason: 'an unterminated string' };
  const inner = rest.slice(1, end);
  if (quote === '"' && inner.includes('\\')) return { reason: 'an escape in the string' };
  if (!/^[ \t]*(#.*)?$/.test(rest.slice(end + 1))) return { reason: 'text after the string' };
  return { value: inner };
}

/** Tracks what TOML's lexing leaves open between lines: a multi-line string, or a nested value. */
class TomlLexer {
  private depth = 0;
  private multi: string | undefined;

  /** Whether the next line starts outside every string and value. */
  atLineStart(): boolean {
    return this.depth === 0 && this.multi === undefined;
  }

  feed(line: string): void {
    let i = 0;
    while (i < line.length) {
      const ch = line.charAt(i);
      if (this.multi !== undefined) {
        if (this.multi === '"""' && ch === '\\') i += 2;
        else if (line.startsWith(this.multi, i)) {
          this.multi = undefined;
          i += 3;
        } else i += 1;
      } else if (ch === '#') {
        return;
      } else if (ch === '"' || ch === "'") {
        if (line.startsWith(ch.repeat(3), i)) {
          this.multi = ch.repeat(3);
          i += 3;
        } else {
          i += 1;
          while (i < line.length && line.charAt(i) !== ch)
            i += ch === '"' && line.charAt(i) === '\\' ? 2 : 1;
          i += 1;
        }
      } else {
        if (ch === '[' || ch === '{') this.depth += 1;
        else if ((ch === ']' || ch === '}') && this.depth > 0) this.depth -= 1;
        i += 1;
      }
    }
  }
}

/** A specifier read into releases. `below`: some release before 3.11 satisfies it too. */
export type SpecifierRange =
  | { readonly kind: 'range'; readonly releases: readonly PythonRelease[]; readonly below: boolean }
  | { readonly kind: 'unread'; readonly reason: string };

/**
 * The releases of PYTHON_RELEASES a `requires-python` specifier allows (decision 322 Q3; PEP 440 for
 * final releases only).
 *
 * The specifier is clauses joined by `,`, each one blank-trimmed. A clause is an operator, optional
 * blanks, and a version. A VERSION is 1 to 3 dot-separated non-negative decimal numbers (`3`, `3.12`,
 * `3.12.1`); missing parts count as 0. Operators and the versions they take:
 * - `>=`, `>`, `<=`, `<`: a version; compared part by part;
 * - `==`: `X.Y` (exactly X.Y.0) or `X.Y.*` (every X.Y.Z);
 * - `!=`: a version (all but that one) or `X.Y.*` (no X.Y.Z);
 * - `~=`: a version of 2 or 3 parts: at least it, and the same parts but the last (`~=3.11` is
 *   `>=3.11, ==3.*`; `~=3.11.2` is `>=3.11.2, ==3.11.*`).
 * Anything else, an empty clause and an empty specifier included, is unread
 * `specifier not read: <the clause, trimmed>` (the first such clause). Nothing is guessed: `===`,
 * `3.12a1`, `==3.*`, `== 3.12.1`, `v3.12` are all unread.
 *
 * A release X.Y is allowed when some X.Y.Z (Z >= 0) satisfies every clause. `below` is whether
 * some release before 3.11 (2.0 to 2.7, 3.0 to 3.10) is allowed.
 */
export function releasesOf(specifier: string): SpecifierRange {
  const clauses: Clause[] = [];
  for (const raw of specifier.split(',')) {
    const clause = raw.trim();
    const parsed = parseClause(clause);
    if (parsed === undefined) return { kind: 'unread', reason: `specifier not read: ${clause}` };
    clauses.push(parsed);
  }
  const releases = PYTHON_RELEASES.filter((r) => allowed(clauses, 3, Number(r.slice(2))));
  const below = BELOW_PYTHON_311.some(([major, minor]) => allowed(clauses, major, minor));
  return { kind: 'range', releases, below };
}

/** A clause as the Z values it allows in X.Y.Z, given X and Y: intervals of non-negative integers. */
type Clause = (major: number, minor: number) => ReadonlyArray<readonly [number, number]>;

/** Every X.Y before 3.11: 2.0 to 2.7 and 3.0 to 3.10. */
const BELOW_PYTHON_311: ReadonlyArray<readonly [number, number]> = [
  ...Array.from({ length: 8 }, (_, minor): [number, number] => [2, minor]),
  ...Array.from({ length: 11 }, (_, minor): [number, number] => [3, minor]),
];

const NONE: ReadonlyArray<readonly [number, number]> = [];
const ALL_Z: ReadonlyArray<readonly [number, number]> = [[0, Infinity]];

function parseClause(clause: string): Clause | undefined {
  const m = /^(>=|<=|==|!=|~=|>|<)[ \t]*(\d+(?:\.\d+){0,2}(?:\.\*)?)$/.exec(clause);
  if (m === null) return undefined;
  const op = m[1];
  const text = m[2];
  if (op === undefined || text === undefined) return undefined;
  const wildcard = text.endsWith('.*');
  const parts = (wildcard ? text.slice(0, -2) : text).split('.').map(Number);
  const [a = 0, b = 0, c = 0] = parts;
  // The sign of (X.Y) against (a.b): negative before, zero equal, positive after.
  const order = (major: number, minor: number): number => major - a || minor - b;
  if (wildcard) {
    if (parts.length !== 2 || (op !== '==' && op !== '!=')) return undefined;
    return (major, minor) => ((order(major, minor) === 0) === (op === '==') ? ALL_Z : NONE);
  }
  switch (op) {
    case '>=':
      return (major, minor) => compareAt(order(major, minor), [[c, Infinity]]);
    case '>':
      return (major, minor) => compareAt(order(major, minor), [[c + 1, Infinity]]);
    case '<=':
      return (major, minor) => compareAt(-order(major, minor), [[0, c]]);
    case '<':
      return (major, minor) => compareAt(-order(major, minor), [[0, c - 1]]);
    case '==':
      if (parts.length !== 2) return undefined;
      return (major, minor) => (order(major, minor) === 0 ? [[0, 0]] : NONE);
    case '!=':
      return (major, minor) =>
        order(major, minor) === 0
          ? [
              [0, c - 1],
              [c + 1, Infinity],
            ]
          : ALL_Z;
    default: {
      // ~=
      if (parts.length < 2) return undefined;
      const prefixMinor = parts.length === 3;
      return (major, minor) => {
        const near = major === a && (!prefixMinor || minor === b);
        return near ? compareAt(order(major, minor), [[c, Infinity]]) : NONE;
      };
    }
  }
}

/** `onEqual` when the release is the clause's own X.Y (sign 0), all Z when sign > 0, none when < 0. */
function compareAt(sign: number, onEqual: ReadonlyArray<readonly [number, number]>) {
  if (sign > 0) return ALL_Z;
  return sign === 0 ? onEqual : NONE;
}

function allowed(clauses: readonly Clause[], major: number, minor: number): boolean {
  let current: ReadonlyArray<readonly [number, number]> = ALL_Z;
  for (const clause of clauses) {
    const next: Array<readonly [number, number]> = [];
    for (const [lo1, hi1] of current) {
      for (const [lo2, hi2] of clause(major, minor)) {
        const lo = Math.max(lo1, lo2);
        const hi = Math.min(hi1, hi2);
        if (lo <= hi) next.push([lo, hi]);
      }
    }
    current = next;
  }
  return current.length > 0;
}

/**
 * The range a set of Python files is checked against. `source`: `'config'` (the key
 * `python.requires_python`), a pyproject.toml's workspace path, or `'default'` (no governing
 * pyproject). `note`: why the range is not simply what the source says, else null.
 */
export interface PythonTarget {
  readonly source: 'config' | 'default' | WorkspacePath;
  readonly releases: readonly PythonRelease[];
  readonly note: string | null;
  /**
   * BMO-191 (PV1a, decision 348d Q2): the source declares this range. True exactly when `releases`
   * are what a `requires-python` specifier (the config key's, or a governing pyproject's) allows, a
   * decision 308b clamp included; false for every DEFAULT range (no governing pyproject, text not
   * UTF-8, `absent`, `unread`, a specifier `releasesOf` reads unread, or one no release 3.11 to 3.15
   * satisfies). A declared range is judged at its oldest release; an undeclared one is valid when
   * any release accepts the file (python-validity.ts, judgePython).
   */
  readonly declared: boolean;
}

export interface PythonTargets {
  /** The target of a Python file at `path`. */
  targetOf(path: WorkspacePath): PythonTarget;
}

/**
 * Builds the targets of a workspace (decision 322b). `texts`: every walked path whose last segment is
 * `pyproject.toml`, mapped to its UTF-8 text (`undefined` when not valid UTF-8). `override`: the
 * config key `python.requires_python` (the config loader has already checked that `releasesOf` reads
 * it to a non-empty range), or undefined.
 *
 * With an override: every file takes `{ source: 'config', releases, note }`, its releases those
 * `releasesOf(override)` allows, `note` as for a clamp below, `config` in place of the path.
 *
 * Without: a file's GOVERNING pyproject is the nearest one up from the file's directory (its own
 * directory first, then each parent, the root last) whose text `readPyproject` reads as a `project`,
 * or whose text is undefined. A `none` one is passed over and the walk goes on. An inner project
 * never inherits an outer one's range. With P the governing path and DEFAULT = all PYTHON_RELEASES:
 * - no governing pyproject: `{ source: 'default', releases: DEFAULT, note: null }`;
 * - text undefined: DEFAULT, note `<P>: could not be read as UTF-8 text`;
 * - `absent`: DEFAULT, note `no requires-python in <P>`;
 * - `unread`: DEFAULT, note `<P>: requires-python not read: <reason>`;
 * - a string S that `releasesOf` reads unread: DEFAULT, note `<P>: requires-python not read:
 *   <reason>`;
 * - S allowing no release of PYTHON_RELEASES: DEFAULT, note `<P>: requires <S>; no release 3.11 to
 *   3.15 satisfies it`;
 * - S with `below`: its releases, note `<P>: requires <S>; checked from 3.11, decision 308b`;
 * - else its releases, note null.
 * The same governing pyproject gives one and the same PythonTarget object for all its files.
 */
export function buildPythonTargets(
  texts: ReadonlyMap<WorkspacePath, string | undefined>,
  override: string | undefined,
): PythonTargets {
  // SEAT (PV1a): `declared` as PythonTarget's doc says; false everywhere until then.
  const fallback: PythonTarget = {
    source: 'default',
    releases: PYTHON_RELEASES,
    note: null,
    declared: false,
  };
  if (override !== undefined) {
    const target = targetOfSpecifier('config', 'config', override) ?? fallback;
    return { targetOf: () => target };
  }
  const byPyproject = new Map<WorkspacePath, PythonTarget | null>();
  const governing = (pyproject: WorkspacePath): PythonTarget | null => {
    const known = byPyproject.get(pyproject);
    if (known !== undefined) return known;
    const target = targetOfPyproject(pyproject, texts.get(pyproject));
    byPyproject.set(pyproject, target);
    return target;
  };
  return {
    targetOf(path) {
      let dir: string = path;
      for (;;) {
        const slash = dir.lastIndexOf('/');
        dir = slash < 0 ? '' : dir.slice(0, slash);
        const candidate = dir === '' ? 'pyproject.toml' : `${dir}/pyproject.toml`;
        if (isWorkspacePath(candidate) && texts.has(candidate)) {
          const target = governing(candidate);
          if (target !== null) return target;
        }
        if (dir === '') return fallback;
      }
    },
  };
}

/** The target a pyproject gives its files, or null when it has no `[project]` table (passed over). */
function targetOfPyproject(path: WorkspacePath, text: string | undefined): PythonTarget | null {
  const all = (note: string): PythonTarget => ({
    source: path,
    releases: PYTHON_RELEASES,
    note,
    declared: false,
  });
  if (text === undefined) return all(`${path}: could not be read as UTF-8 text`);
  const read = readPyproject(text);
  if (read.kind === 'none') return null;
  const requires = read.requiresPython;
  if (requires.kind === 'absent') return all(`no requires-python in ${path}`);
  if (requires.kind === 'unread')
    return all(`${path}: requires-python not read: ${requires.reason}`);
  return (
    targetOfSpecifier(path, path, requires.value) ??
    all(`${path}: requires-python not read: ${unreadReason(requires.value)}`)
  );
}

function unreadReason(specifier: string): string {
  const range = releasesOf(specifier);
  return range.kind === 'unread' ? range.reason : '';
}

/** The target of a specifier, or undefined when `releasesOf` cannot read it. */
function targetOfSpecifier(
  source: PythonTarget['source'],
  label: string,
  specifier: string,
): PythonTarget | undefined {
  const range = releasesOf(specifier);
  if (range.kind === 'unread') return undefined;
  if (range.releases.length === 0) {
    return {
      source,
      releases: PYTHON_RELEASES,
      note: `${label}: requires ${specifier}; no release 3.11 to 3.15 satisfies it`,
      declared: false,
    };
  }
  return {
    source,
    releases: range.releases,
    note: range.below ? `${label}: requires ${specifier}; checked from 3.11, decision 308b` : null,
    // SEAT (PV1a): true for a declared range (PythonTarget.declared).
    declared: false,
  };
}

/** Whether the engine reads the walk's file at `path` as Python project configuration. */
export function isPyprojectFile(path: WorkspacePath): boolean {
  return path === 'pyproject.toml' || path.endsWith('/pyproject.toml');
}
