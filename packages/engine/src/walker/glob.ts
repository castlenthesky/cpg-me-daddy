// The walker's glob dialect, ported from 27361a3:packages/engine/src/workspace/glob.ts. A small,
// hand-compiled subset, so an excluded directory is pruned BEFORE the walker descends into it.
//
//   **          zero or more path segments
//   *           any run of characters within one segment (never crosses `/`)
//   ?           exactly one character within one segment
//   leading /   anchors to the workspace root; otherwise the pattern matches at any depth
//   trailing /  directory-only
//   leading (?i)  its letters match in either case (loop 13 decision 637)
// No braces, extglobs or `!` negation.

/** One pattern: the text of an expression for what follows `deep`'s directories. */
interface ReadPattern {
  readonly source: string;
  /** Any directories may stand before what `source` matches. */
  readonly deep: boolean;
  readonly flags: '' | 'i';
  readonly dirOnly: boolean;
}

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/;

function escapeLiteral(char: string): string {
  return REGEX_SPECIAL.test(char) ? `\\${char}` : char;
}

/** Translates one already-anchored pattern body into a regex source string. */
function translate(body: string): string {
  let out = '';
  let i = 0;
  const n = body.length;
  while (i < n) {
    const c = body.charAt(i);
    if (c === '*') {
      if (body[i + 1] === '*') {
        const next = body[i + 2];
        if (next === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        if (next === undefined) {
          out += '.*';
          i += 2;
          continue;
        }
        // `**` not followed by `/` or end-of-pattern is outside the documented
        // subset; degrade to a single-segment wildcard rather than throw.
        out += '[^/]*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (c === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    out += escapeLiteral(c);
    i += 1;
  }
  return out;
}

const EITHER_CASE = '(?i)';

function readOne(raw: string): ReadPattern {
  const flags = raw.startsWith(EITHER_CASE) ? 'i' : '';
  let body = flags === '' ? raw : raw.slice(EITHER_CASE.length);
  let deep = !body.startsWith('/');
  if (!deep) body = body.slice(1);
  const dirOnly = body.endsWith('/');
  if (dirOnly) body = body.slice(0, -1);
  if (deep && body === '') body = '**';
  for (; body.startsWith('**/'); body = body.slice(3)) deep = true;
  return { source: translate(body), deep, flags, dirOnly };
}

/**
 * One expression for all of `patterns`: a path matches it when it matches any of them. Those at any depth share
 * the part that reads the directories, which each would otherwise try for itself at every `/`.
 */
function join(patterns: readonly ReadPattern[], flags: string): RegExp {
  const deep = patterns.filter((one) => one.deep).map((one) => one.source);
  const rest = patterns.filter((one) => !one.deep).map((one) => one.source);
  const ways = deep.length > 0 ? [`(?:.*/)?(?:${deep.join('|')})`, ...rest] : rest;
  return new RegExp(`^(?:${ways.join('|')})$`, flags);
}

/** Matches a workspace-relative POSIX path against a compiled pattern set. */
export interface PathMatcher {
  /** For a directory, both `path` and `path/` are tried, so `x/**` prunes `x` itself. */
  test(path: string, isDirectory: boolean): boolean;
}

/** Compiles `patterns` once: one expression for those that share their flags and whether they are directory-only. */
export function compileMatcher(patterns: readonly string[]): PathMatcher {
  // REAL
  const read = patterns.map(readOne);
  const groups = [false, true].flatMap((dirOnly) =>
    ['', 'i'].flatMap((flags) => {
      const own = read.filter((one) => one.dirOnly === dirOnly && one.flags === flags);
      return own.length === 0 ? [] : [{ dirOnly, regex: join(own, flags) }];
    }),
  );
  return {
    test: (path: string, isDirectory: boolean): boolean =>
      groups.some(
        ({ dirOnly, regex }) =>
          (isDirectory || !dirOnly) &&
          (regex.test(path) || (isDirectory && regex.test(`${path}/`))),
      ),
  };
}
