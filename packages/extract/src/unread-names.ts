// Which functions of a file no code of it names (loop 13 decision 625), read from the file's own tokens:
// what `cpg analyze`'s unused-function asks beside CALLS and REFERENCES. Worked out from the one file, so
// a watch says what a fresh index says.
//
// METHOD.name_unread, true, on a METHOD that DEFINES a SYMBOL and is not `inline`, when no code of the file
// writes its name but where the file declares a function of that name (itself, its overloads, another one) or
// exports it. Absent on every other METHOD: absent says nothing. With `exported` it says only that the file
// itself does not use the function (loop 14 decision 665): whether another does is for who reads the graph.
//
// TypeScript, TSX and JavaScript, for a function declaration or a `const` function, and for a `#m()` method:
// - What exports a function at the top of the file does not read it: `export { f }`, `export { f as g }`,
//   `export default f`, `export = f`. Nor, for an exported f, does `export { f as g } from './b'`, whose f is
//   b's. All other code of an `export` does (`export default (f)`), as do `module.exports = f` and
//   `exports.g = f`. For an exported f so does `exports.f`: compiled to CommonJS, it is that property.
// - `export default function () {}` and `export default () => {}` have no name that code could write: marked.
// - A comment, a string, a regular expression, JSX text, a label and a property's own name (`o.f`, `{ f: 1 }`)
//   read no variable. All other code does: `{ f }`, `<F />`, `typeof f` as a type, a template's `${f}`. Only
//   `#m` itself reads a `#m`, `#m in o` too.
// - Two texts do wherever they stand, since a comment may hold them: `@jsx f` and `@jsxFrag f`, and
//   `typeof f` (a JSDoc type). In a file with JSX, a function named as a JSX transform calls one (`h`, `jsx`,
//   `jsxs`, `jsxDEV`, `createElement`, `Fragment`) is read.
// - None in a file with damage in its tree, or whose code names `eval`.
// - None at the top level of a script, whose functions are globals of the page. A module has `import.meta`, a
//   `#!` line, a `.mjs`, `.cjs`, `.mts` or `.cts` name, or, as a statement at the top of the file, an import,
//   an export or a write to `exports` or `module.exports`. One under an `if` says that the file runs as a
//   script too, and `require(..)` says nothing: pages have it (Electron, RequireJS). A function in a function
//   is no global, in a script too.
// - A `#m` with a decorator is not marked: the decorator is given the method. Nor is what a namespace exports:
//   who holds the namespace has the function (loop 13, sprint 13Y-a), and `A.f` in this file is a property.
//
// Python, for a function in a function or at the top of the file (under an `if` or a `try` too), and for a
// method whose name starts with `_`; never for `_` or a dunder:
// - A comment names nothing. A string names every word in it (`getattr(o, "_f")`, `df.query("@f(x)")`), so
//   `__all__ = ["f"]` does.
// - No public function at the top of a file that may hold its own module (`sys.modules`, or
//   `import_module(`, `__import__(`, `modules[` or `modules.get(` with `__name__`): it can read them by names it
//   works out (`getattr(sys.modules[__name__], "do_" + x)`). For a private name MODULE.private_names says so.
// - None in a file that may reach any: one that lists names (`dir(`, `vars(`, `globals(`, `locals(`,
//   `__dir__(`, `getmembers(`, `getmembers_static(`, `classify_class_attrs(`, `__dict__`, `__globals__`,
//   `f_globals`, `f_locals`), runs text (`eval(`, `exec(`), or gives a class a `metaclass=` but `type` or
//   `ABCMeta`, which is handed every method.
//
// MODULE.private_names, on a Python file's MODULE, when there is one, sorted by code unit:
// - `_f`: a name that starts with `_`, but `_` and dunders, that code of the file writes where it declares no
//   function.
// - `_f*`: such a name in a string: the function `_f`, or any whose name starts so, since the file may build
//   the name or look for it when it runs (`"_on" + x`, `"_on" in x`, `x[:3] == "_on"`).
// - `_*`, any name that starts with `_`: a string has a `_` that something follows (`"_%s"`, `f"_{x}"`,
//   `"_" + x`) and no value comes before (`f"{key}_{x}"`), at the end of a path (`"mod._" + x`), or in a file
//   that may reach any or reads by a name it works out (`getattr(`, `getattr_static(`, `attrgetter(`,
//   `methodcaller(`, `__getattribute__(`, `resolve_name(`, `import_string(`).
// - `*`: the file may reach any, so any method of a class related to one of its own.

import type { EdgeElement, GrammarId, NodeElement, SyntaxNode } from './contract';

/** What a file says of the names of its functions. */
export interface UnreadNames {
  /** The ids of the METHODs with METHOD.name_unread. */
  readonly methods: ReadonlySet<string>;
  /** MODULE.private_names, empty for a file that is no Python. */
  readonly privateNames: readonly string[];
}

/** One METHOD that DEFINES a SYMBOL and binds its name. */
interface Declared {
  readonly method: NodeElement;
  readonly name: string;
  /** Whether a function DECLARES it: no code outside that function can name it. */
  readonly isLocal: boolean;
  /** Where the file writes its name to declare it; undefined for one with no name. */
  readonly place: string | undefined;
}

/** The functions a file declares, and where it writes their names to declare them: `row:column`. */
interface Declarations {
  readonly functions: readonly Declared[];
  readonly places: ReadonlySet<string>;
}

/** Tokens of TypeScript and JavaScript that read no variable. */
const NO_READ = new Set([
  'comment',
  'hash_bang_line',
  'html_comment',
  'jsx_text',
  'private_property_identifier',
  'property_identifier',
  'regex',
  'regex_flags',
  'regex_pattern',
  'statement_identifier',
  'string',
  'string_fragment',
  'template_string',
]);
/** The functions a JSX transform may call with no mention in the file. */
const JSX_FACTORIES = new Set(['Fragment', 'createElement', 'h', 'jsx', 'jsxDEV', 'jsxs']);
/** The name the extractor gives `export default function () {}`: a word no code can read. */
const NAMELESS = 'default';
/** What stands before a token of each type that reads what the file exports: `exports.f`, `exports['f']`. */
const OF_EXPORTS: ReadonlyMap<string, RegExp> = new Map([
  ['property_identifier', /\bexports\s*\??\.\s*$/],
  ['string_fragment', /\bexports\s*(?:\?\.\s*)?\[\s*["']$/],
]);
/** What reads a variable in a comment: the JSX pragma, and a JSDoc type. */
const COMMENT_READS = /(?:@jsx(?:Frag)?|\btypeof)\s+([\w$]+)/g;

const PYTHON_STRINGS = new Set(['string', 'string_content', 'string_start', 'string_end']);
/** Python that lists names, runs a text or gives a class a metaclass. */
const REACHES_ANY = new RegExp(
  [
    /\b(?:dir|vars|globals|locals|__dir__|getmembers(?:_static)?|classify_class_attrs)\s*\(/,
    /\b(?:eval|exec)\s*\(/,
    /__dict__|__globals__|\bf_(?:globals|locals)\b/,
    /\bmetaclass\s*=\s*(?!\s|(?:(?:abc\.)?ABCMeta|type)\b)/,
  ]
    .map(({ source }) => source)
    .join('|'),
);
/** Python that reads by a name it works out. */
const READS_BY_NAME =
  /\b(?:getattr(?:_static)?|attrgetter|methodcaller|__getattribute__|resolve_name|import_string)\s*\(/;
/** Python that may hold its own module. */
const HOLDS_ITSELF =
  /\bsys\s*\.\s*modules\b|\b(?:modules\s*(?:\[|\.\s*get\s*\()|(?:import_module|__import__)\s*\()\s*__name__\b/;
/** A word that starts with `_`, after an escape too (`"\n_f()"`). */
const PRIVATE_WORD = /(?:(?<!\p{ID_Continue})|(?<=\\[a-z]))_\p{ID_Continue}*/gu;
/** After a `_` in a string that a name goes on from: `"_%s"`, `f"_{x}"`, `"_*"`, `"_" + x`, `"_" "x"`. */
const GOES_ON = /^(?:[%{$*]|(?:"""|'''|["'])(?!["'])\s*(?:[+%]|\w{0,2}["']))/;
/** Before one that ends a path: `"mod._"`, `"mod:_"`. */
const PATH = /\b\p{ID_Start}\p{ID_Continue}*[.:]$/u;
/** How much of the text on either side those two, and OF_EXPORTS, read. */
const NEARBY = 80;

const isWordPart = (char: string | undefined): boolean =>
  char !== undefined && /[\p{ID_Continue}$\u200c\u200d]/u.test(char);
const placeOf = (row: number, column: number): string => `${String(row)}:${String(column)}`;
const startOf = ({ startPosition: { row, column } }: SyntaxNode): string => placeOf(row, column);

/** The named nodes that hold the character at `index`, outermost first: the last is the token's. */
function pathAt(root: SyntaxNode, index: number): readonly SyntaxNode[] {
  const path = [root];
  for (let node: SyntaxNode | undefined = root; node !== undefined;) {
    const { namedChildren }: SyntaxNode = node;
    let low = 0;
    let high = namedChildren.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((namedChildren[mid]?.endIndex ?? 0) <= index) low = mid + 1;
      else high = mid;
    }
    const child: SyntaxNode | undefined = namedChildren[low];
    node = child !== undefined && child.startIndex <= index ? child : undefined;
    if (node !== undefined) path.push(node);
  }
  return path;
}

/** The path of each place where the file writes the word `name`. */
function* pathsOf(root: SyntaxNode, text: string, name: string): Generator<readonly SyntaxNode[]> {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
    // The `n` of `"\nf()"` is no part of the word.
    if (isWordPart(text[at - 1]) && text[at - 2] !== '\\') continue;
    if (isWordPart(text[at + name.length])) continue;
    yield pathAt(root, root.startIndex + at);
  }
}

function declarationsOf(
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
): Declarations {
  const defining = new Set<string>();
  const local = new Set<string>();
  for (const { type, from, to } of edges) {
    if (from.label !== 'METHOD') continue;
    if (type === 'DEFINES') defining.add(from.key);
    if (type === 'DECLARES') local.add(to.key);
  }
  const functions: Declared[] = [];
  const places = new Set<string>();
  for (const method of nodes) {
    const { name, inline } = method.properties;
    if (method.label !== 'METHOD' || !defining.has(method.id) || inline === true) continue;
    if (typeof name !== 'string') continue;
    const { nameRange } = method;
    if (nameRange === undefined && name !== NAMELESS) continue;
    const place =
      nameRange === undefined ? undefined : placeOf(nameRange.startRow, nameRange.startColumn);
    functions.push({ method, name, isLocal: local.has(method.id), place });
    if (place !== undefined) places.add(place);
  }
  return { functions, places };
}

/** Whether a statement at the top of the file is one that only a module holds. */
function isOfModule(statement: SyntaxNode): boolean {
  switch (statement.type) {
    case 'hash_bang_line':
    case 'import_statement':
    case 'export_statement':
      return true;
    case 'expression_statement': {
      const [expression] = statement.namedChildren;
      if (expression?.type !== 'assignment_expression') return false;
      const left = expression.childForFieldName('left')?.text ?? '';
      return /^(?:module\s*\.\s*)?exports\b/.test(left);
    }
    default:
      return false;
  }
}

function hasJsx(node: SyntaxNode): boolean {
  return node.type.startsWith('jsx_') || node.namedChildren.some(hasJsx);
}

/** Whether a decorator stands before the class member that the path leads into. */
function isDecorated(path: readonly SyntaxNode[]): boolean {
  const body = path.findLastIndex((node) => node.type === 'class_body');
  const member = path[body + 1];
  const siblings = path[body]?.namedChildren.filter((node) => node.type !== 'comment') ?? [];
  const before = siblings[siblings.findIndex((node) => node.startIndex === member?.startIndex) - 1];
  return (
    before?.type === 'decorator' ||
    member?.namedChildren.some((node) => node.type === 'decorator') === true
  );
}

/** Whether `path` leads to the name of a function that an `export` declares: of the file, or of a namespace in it. */
const isExportedName = (path: readonly SyntaxNode[]): boolean =>
  path.slice(-4).some((node) => node.type === 'export_statement');

/** Whether `path` leads to a name in an export list, or to the f of `export default f` or `export = f`. */
const isExportOfName = (path: readonly SyntaxNode[]): boolean =>
  path.at(-2)?.type === 'export_specifier' ||
  (path.length === 3 && path[1]?.type === 'export_statement');

/** Whether `path` leads into what a namespace exports. */
const isOfNamespace = (path: readonly SyntaxNode[]): boolean =>
  path.findLastIndex((node) => node.type === 'export_statement') > 1;

const isCode = (path: readonly SyntaxNode[]): boolean => !NO_READ.has(path.at(-1)?.type ?? '');

/** TypeScript, TSX and JavaScript: the functions a scope holds, and the `#` methods. */
function unreadInScript(
  path: string,
  root: SyntaxNode,
  { functions, places }: Declarations,
): readonly Declared[] {
  const { text } = root;
  if (root.hasError === true || [...pathsOf(root, text, 'eval')].some(isCode)) return [];
  const isModule =
    /\.[cm][jt]s$/.test(path) ||
    root.namedChildren.some(isOfModule) ||
    [...text.matchAll(/\bimport\s*\.\s*meta\b/g)].some(({ index }) =>
      isCode(pathAt(root, root.startIndex + index)),
    );
  const commented = new Set([...text.matchAll(COMMENT_READS)].map((match) => match[1]));
  /** Whether what the file writes at `found` reads the exported function declared at `place`. */
  const readsExported = (
    found: readonly SyntaxNode[],
    token: SyntaxNode,
    place: string,
  ): boolean => {
    const at = token.startIndex - root.startIndex;
    if (!isCode(found)) {
      return OF_EXPORTS.get(token.type)?.test(text.slice(Math.max(0, at - NEARBY), at)) === true;
    }
    if (startOf(token) === place) return isOfNamespace(found);
    return !places.has(startOf(token)) && !isExportOfName(found);
  };

  return functions.filter(({ method: { properties }, name, isLocal, place }) => {
    if (name.startsWith('#')) {
      if (properties['kind'] !== 'method') return false;
      // `#` is no part of a word.
      return [...pathsOf(root, text, name.slice(1))].every((found) => {
        const token = found.at(-1);
        if (token?.type !== 'private_property_identifier') return true;
        return places.has(startOf(token)) && !isDecorated(found);
      });
    }
    if (properties['kind'] !== 'function' && properties['kind'] !== 'lambda_named') return false;
    if (!(isLocal || isModule)) return false;
    if (place === undefined) return true;
    if (commented.has(name) || (JSX_FACTORIES.has(name) && hasJsx(root))) return false;
    return [...pathsOf(root, text, name)].every((found) => {
      const token = found.at(-1);
      if (token === undefined) return true;
      if (properties['exported'] === true) return !readsExported(found, token, place);
      if (!isCode(found)) return true;
      return places.has(startOf(token)) && !isExportedName(found);
    });
  });
}

/** MODULE.private_names, before it is sorted. */
function privateNamesOf(root: SyntaxNode, places: ReadonlySet<string>): ReadonlySet<string> {
  const { text } = root;
  const reachesAny = REACHES_ANY.test(text);
  const names = new Set(reachesAny ? ['*'] : []);
  for (const { 0: name, index } of text.matchAll(PRIVATE_WORD)) {
    if (/^__.+__$/.test(name)) continue;
    const token = pathAt(root, root.startIndex + index).at(-1);
    if (token === undefined || token.type === 'comment' || places.has(startOf(token))) continue;
    const isInString = PYTHON_STRINGS.has(token.type);
    if (name !== '_') names.add(isInString ? `${name}*` : name);
    // `f"{key}_{n}"`: a name that starts there starts with `key`.
    else if (isInString && text[index - 1] !== '}') {
      if (!GOES_ON.test(text.slice(index + 1, index + NEARBY))) continue;
      const before = text.slice(Math.max(0, index - NEARBY), index);
      if (reachesAny || READS_BY_NAME.test(text) || PATH.test(before)) names.add('_*');
    }
  }
  return names;
}

function unreadInPython(
  root: SyntaxNode,
  { functions, places }: Declarations,
  privateNames: ReadonlySet<string>,
): readonly Declared[] {
  const { text } = root;
  if (privateNames.has('*')) return [];
  const holdsItself = HOLDS_ITSELF.test(text);
  return functions.filter(({ method: { properties }, name, isLocal }) => {
    if (name === '_' || /^__.+__$/.test(name)) return false;
    if (name.startsWith('_')) return !privateNames.has(name) && !privateNames.has(`${name}*`);
    if (!isLocal && (holdsItself || properties['kind'] !== 'function')) return false;
    return [...pathsOf(root, text, name)].every((found) => {
      const token = found.at(-1);
      return token === undefined || token.type === 'comment' || places.has(startOf(token));
    });
  });
}

// REAL
export function unreadNamesIn(
  path: string,
  grammarId: GrammarId,
  root: SyntaxNode,
  nodes: readonly NodeElement[],
  edges: readonly EdgeElement[],
): UnreadNames {
  const declarations = declarationsOf(nodes, edges);
  let unread: readonly Declared[] = [];
  let privateNames: ReadonlySet<string> = new Set();
  if (grammarId === 'python') {
    privateNames = privateNamesOf(root, declarations.places);
    unread = unreadInPython(root, declarations, privateNames);
  } else if (grammarId === 'typescript' || grammarId === 'tsx' || grammarId === 'javascript') {
    unread = unreadInScript(path, root, declarations);
  }
  return {
    methods: new Set(unread.map(({ method }) => method.id)),
    privateNames: [...privateNames].toSorted(),
  };
}
