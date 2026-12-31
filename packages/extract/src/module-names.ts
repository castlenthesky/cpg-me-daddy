// The modules a file's text names where no ref site does (loop 15 decision 773). A type checker follows them, so
// a watch must know that the file leads there. A name too many costs a watch some work, a missing one a wrong link.

import type { GrammarId } from './contract/syntax';

/** `import_module('a.b')` and `__import__('a')`. */
const PYTHON_CALL = /\b(?:import_module|__import__)\s*\(\s*(['"])([\w.]+)\1/g;
/** An import statement: `from <module> import` with its names, in parentheses or not, or a plain `import`'s. */
const PYTHON_LINE =
  /(?:^|[:;])[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import\b[ \t]*(?:\(([^)]*)|([^;\n]*))|import[ \t]+([^;\n]+))/gm;
/** What a statement goes on over: a comment, and a line's end after a backslash. */
const PYTHON_GAP = /#.*$|\\\r?\n/gm;
/** `import('./x')`, a type's or an expression's. */
const SCRIPT_CALL = /\bimport\s*\(\s*(['"])([^'"\n]+)\1/g;
/** Every quoted name after `from`, `import` or `require`. */
const SCRIPT_ANY = /\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g;

/** `a as b, c` as its names, `a` and `c`. */
const namesIn = (list: string): string[] =>
  list.split(',').flatMap((part) => /^\s*([\w.]+)/.exec(part)?.[1] ?? []);

/** The modules the import statements of a Python text name; `from m import n` may name `m.n` too. */
function pythonLines(text: string): string[] {
  return [...text.replaceAll(PYTHON_GAP, ' ').matchAll(PYTHON_LINE)].flatMap(
    ([, from, held, line, plain]) => {
      if (from === undefined) return namesIn(plain ?? '');
      const below = from.endsWith('.') ? from : `${from}.`;
      return [from, ...namesIn(held ?? line ?? '').map((name) => `${below}${name}`)];
    },
  );
}

const quoted = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].flatMap(([, , name]) => name ?? []);

/**
 * REAL: the modules `text` names, distinct, in code-unit order; undefined when it names none. With `all`, for a
 * text no ref site is taken from (a damaged file, a declaration file), those of its import statements too.
 */
export function moduleNamesOf(
  text: string,
  grammarId: GrammarId,
  all: boolean,
): readonly string[] | undefined {
  let names: string[] = [];
  if (grammarId === 'python') {
    names = [...quoted(text, PYTHON_CALL), ...(all ? pythonLines(text) : [])];
  } else if (grammarId === 'typescript' || grammarId === 'tsx' || grammarId === 'javascript') {
    names = quoted(text, all ? SCRIPT_ANY : SCRIPT_CALL);
  }
  return names.length === 0 ? undefined : [...new Set(names)].toSorted();
}
