// .gitignore rules for the walk scope (03-architecture §9: `exclude` is merged with .gitignore), per
// gitignore(5). Pure: the caller finds and reads the files. Only .gitignore files at and below the
// workspace root are read: not .git/info/exclude, core.excludesFile or a parent repository's files.
// As in git, a tracked file is never ignored: the caller says which ones a pattern matches (./tracked).

import { WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';

export const GITIGNORE_FILE_NAME = '.gitignore';

export interface GitignoreRules {
  /** Adds the text of the .gitignore in `dir`. */
  add(dir: WorkspacePath, text: string): void;
  /**
   * Whether the entry at `path` is ignored: the deepest .gitignore above it with a matching pattern
   * decides, and within one file the last matching pattern. It judges that entry only. As in git,
   * nothing under an ignored directory can be re-included, so the caller never enters one (or asks
   * about each ancestor first). Add a directory's file before asking about anything under it.
   *
   * A tracked file is not ignored, nor is a directory above one, which the caller then enters. If a pattern
   * matches that directory, everything else under it is ignored, but for what lies in a tracked submodule.
   */
  ignores(path: WorkspacePath, isDirectory: boolean): boolean;
}

interface Rule {
  readonly regex: RegExp;
  readonly negated: boolean;
  readonly dirOnly: boolean;
}

const POSIX_CLASSES: Readonly<Record<string, string>> = {
  alnum: 'A-Za-z0-9',
  alpha: 'A-Za-z',
  digit: '0-9',
  lower: 'a-z',
  space: '\\s',
  upper: 'A-Z',
  xdigit: '0-9A-Fa-f',
};

const literal = (char: string): string => (/[\\^$.*+?()[\]{}|/]/.test(char) ? `\\${char}` : char);
const classLiteral = (char: string): string => (/[\\\]^-]/.test(char) ? `\\${char}` : char);

/** The bracket expression opening at `start`, or undefined when it never closes. */
function bracket(glob: string, start: number): { source: string; end: number } | undefined {
  let i = start + 1;
  const negated = glob[i] === '!' || glob[i] === '^';
  if (negated) i += 1;
  let members = '';
  // A `]` in first place is a member.
  for (let first = true; i < glob.length; first = false) {
    const char = glob.charAt(i);
    if (char === ']' && !first) {
      // No class matches a slash.
      return { source: negated ? `[^/${members}]` : `(?!/)[${members}]`, end: i + 1 };
    }
    const posix = /^\[:([a-z]+):\]/.exec(glob.slice(i));
    const named = posix === null ? undefined : POSIX_CLASSES[posix[1] ?? ''];
    if (posix !== null && named !== undefined) {
      members += named;
      i += posix[0].length;
    } else if (char === '\\') {
      members += classLiteral(glob.charAt(i + 1));
      i += 2;
    } else {
      // An unescaped `-` keeps its meaning, a range.
      members += char === '-' ? char : classLiteral(char);
      i += 1;
    }
  }
  return undefined;
}

/** A glob over one relative path as a regex source; undefined for a glob that can match nothing. */
function translate(glob: string): string | undefined {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const char = glob.charAt(i);
    if (char === '*') {
      let end = i + 1;
      while (glob[end] === '*') end += 1;
      // `**` crosses directories only as a whole segment; anywhere else it is a plain `*`.
      const segment =
        end - i > 1 &&
        (i === 0 || glob[i - 1] === '/') &&
        (end === glob.length || glob[end] === '/');
      if (!segment) out += '[^/]*';
      else if (end === glob.length) out += '.*';
      else {
        out += '(?:.*/)?';
        end += 1;
      }
      i = end;
    } else if (char === '?') {
      out += '[^/]';
      i += 1;
    } else if (char === '[') {
      const found = bracket(glob, i);
      if (found === undefined) return undefined;
      out += found.source;
      i = found.end;
    } else if (char === '\\') {
      if (i + 1 === glob.length) return undefined;
      out += literal(glob.charAt(i + 1));
      i += 2;
    } else {
      out += literal(char);
      i += 1;
    }
  }
  return out;
}

/** Trailing spaces go, unless a backslash escapes them. */
function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (line[end - 1] === ' ') {
    let slashes = 0;
    while (line[end - 2 - slashes] === '\\') slashes += 1;
    if (slashes % 2 === 1) break;
    end -= 1;
  }
  return line.slice(0, end);
}

function compileLine(line: string): Rule | undefined {
  let glob = trimTrailingSpaces(line.replace(/\r$/, ''));
  if (glob.startsWith('#')) return undefined;
  const negated = glob.startsWith('!');
  if (negated) glob = glob.slice(1);
  const dirOnly = glob.endsWith('/');
  if (dirOnly) glob = glob.slice(0, -1);
  // A slash at the start or in the middle ties the pattern to its file's directory.
  const anchored = glob.includes('/');
  if (glob.startsWith('/')) glob = glob.slice(1);
  if (glob === '') return undefined;
  const source = translate(glob);
  if (source === undefined) return undefined;
  try {
    return { regex: new RegExp(`^${anchored ? '' : '(?:.*/)?'}${source}$`, 's'), negated, dirOnly };
  } catch {
    // A reversed range such as [z-a]: git matches nothing with it.
    return undefined;
  }
}

/** `tracked`: the files that git tracks though a pattern matches them (trackedIgnored's `paths`). */
export function createGitignoreRules(tracked: readonly string[]): GitignoreRules {
  // REAL
  const files = new Map<string, readonly Rule[]>();
  const kept = new Set(tracked);
  /** The directories above a tracked file: the caller enters them, ignored or not. */
  const entered = new Set<string>();
  for (const path of kept) {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      entered.add(path.slice(0, at));
    }
  }

  /** Whether a pattern matches the entry, tracked or not. */
  function matches(path: string, isDirectory: boolean): boolean {
    let slash = path.lastIndexOf('/');
    // From the entry's own directory up to the root: the first file with a match decides.
    for (;;) {
      const dir = slash === -1 ? WORKSPACE_ROOT : path.slice(0, slash);
      const relative = path.slice(slash + 1);
      const match = files
        .get(dir)
        ?.findLast((rule) => (isDirectory || !rule.dirOnly) && rule.regex.test(relative));
      if (match !== undefined) return !match.negated;
      if (slash === -1) return false;
      slash = path.lastIndexOf('/', slash - 1);
    }
  }

  /** Whether the entry lies in an ignored directory that was entered for a tracked file. */
  function isInIgnored(path: string): boolean {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const dir = path.slice(0, at);
      // A tracked directory is a submodule: what lies in it is its own.
      if (kept.has(dir)) return false;
      if (entered.has(dir) && matches(dir, true)) return true;
    }
    return false;
  }

  return {
    add(dir, text) {
      const rules = text
        .replace(/^﻿/, '')
        .split('\n')
        .flatMap((line) => compileLine(line) ?? []);
      files.set(dir, rules);
    },
    ignores(path, isDirectory) {
      if (kept.has(path) || (isDirectory && entered.has(path))) return false;
      return isInIgnored(path) || matches(path, isDirectory);
    },
  };
}
