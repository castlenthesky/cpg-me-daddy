/**
 * Python target ranges (BMO-160 part 1a; decisions 308, 308b, 322, 322b): which CPython releases a
 * Python file is checked against, read from the nearest enclosing pyproject.toml with a `[project]`
 * table, or from the config key `python.requires_python`. Pure: the engine hands in the texts.
 */
import type { WorkspacePath } from '@cpg/model';

/**
 * The CPython releases cpg checks a Python project against, oldest first: 3.11 (decision 308b skips
 * 3.10) through the newest stable release (3.15, python.org 2026-12-06). The one list of them: CI's
 * version matrix (BMO-160 part 1b) is tested against it.
 */
export const PYTHON_RELEASES = ['3.11', '3.12', '3.13', '3.14', '3.15'] as const;
export type PythonRelease = (typeof PYTHON_RELEASES)[number];

/** What a pyproject.toml says about `requires-python`, as `readPyproject` reads it. */
export type RequiresPython =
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
 * Also unread: `[project]` twice (`[project] twice`), `requires-python` twice in it
 * (`requires-python twice`), and a key line whose key is quoted (`"requires-python"` or
 * `'requires-python'`: `a quoted key`). A `[project]` table with no key line: `absent`.
 */
export function readPyproject(_text: string): Pyproject {
  throw new Error('SEAT: readPyproject (BMO-160 1a)');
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
export function releasesOf(_specifier: string): SpecifierRange {
  throw new Error('SEAT: releasesOf (BMO-160 1a)');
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
  _texts: ReadonlyMap<WorkspacePath, string | undefined>,
  _override: string | undefined,
): PythonTargets {
  throw new Error('SEAT: buildPythonTargets (BMO-160 1a)');
}

/** Whether the engine reads the walk's file at `path` as Python project configuration. */
export function isPyprojectFile(path: WorkspacePath): boolean {
  return path === 'pyproject.toml' || path.endsWith('/pyproject.toml');
}
