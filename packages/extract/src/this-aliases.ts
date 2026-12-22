// REAL (BMO-269, controller decision 522c; TypeScript, TSX and JavaScript): the variables that are another
// name for `this` (`const self = this`), read from the syntax tree alone.
//
// HOMES. What gives code its `this` (ECMA-262 9.1.2): a function that is no arrow, an object literal's
// method, and the parts of a class member that run with the class's `this` (class-this.ts, `thisPartsOf`:
// parameters and body, a field's initializer, a static block). An arrow function has the `this` around
// it. Code in none of them, the module's own, has no HOME.
//
// ALIASES. A variable is an ALIAS of the HOME H when every value the file writes to it is the `this` of
// H, or another ALIAS of H, through parentheses, casts and the last value of a chain (`a = b = this`).
// `null`, `undefined` and `void 0` add nothing, and neither does a declaration without a value: a call on
// one throws. `||=`, `??=` and `&&=` store their right side or nothing. Any other write makes it none:
// another value, a destructuring, a loop's variable, `x += 1`, `x++`. So does being a parameter, a catch
// variable, a class or a function, and an annotation that names another type than H's class: the type a
// variable declares is what its calls are read by. Order is not read: a call before the write throws, and
// each time H runs, the variable holds what `this` is there. A read outside H is no ALIAS: what that code
// writes on the object, the rules for `this` in H do not see.
//
// MAY-ALIASES (loop 13, sprint 13P). A name that is given the `this` of H among other values, or that a parameter,
// a function or a caught error has too, is no ALIAS: its calls are not told. It may be that `this`, so what the
// file writes on it counts as a write on `this` that may not happen (class-this.ts).
//
// The names are ECMA-262's: the nearest scope that binds one decides, from nested functions too, whose own
// `this` is another. A direct `eval` and a `with` may write any variable in scope there: none of those is
// an ALIAS.
//
// DAMAGE. What an ERROR node holds is not read, so a variable its text names is no ALIAS. A HOME has none
// when it overlaps an ERROR whose text has a brace, `function` or `class`, or a node that lacks its closing
// brace: it may then begin or end elsewhere. Damage anywhere else in the file takes nothing away.

import { finalValue, isNullish, thisPartsOf, unwrap } from './class-this';
import type { SyntaxNode, ThisAliases } from './contract';
import { FUNCTION, moduleScope, patternNames, ScopePath, spanKey } from './local-functions';
import { annotatedType } from './typescript-receivers';

const NONE: ThisAliases = new Map();

/** `this` as a value that may be a variable's, and not a property of it: most files have none, and are not walked. */
const GIVES_THIS = /(?<=[=?:|&,>]\s*|(?:^|[^\w$)\]\s])\s*\(\s*)\bthis\b(?!\s*(?:\??\.|\[))/;

/** The values `raw` may give, undefined for one the file does not tell. */
function operandsOf(raw: SyntaxNode): readonly (SyntaxNode | undefined)[] {
  const value = finalValue(raw);
  const { type } = value;
  const of = (field: string): readonly (SyntaxNode | undefined)[] => {
    const side = value.childForFieldName(field);
    return side === null ? [undefined] : operandsOf(side);
  };
  if (type === 'ternary_expression') return [...of('consequence'), ...of('alternative')];
  if (type === 'sequence_expression') return operandsOf(value.namedChildren.at(-1) ?? value);
  if (type === 'binary_expression' || type === 'augmented_assignment_expression') {
    const operator = value.childForFieldName('operator')?.text ?? '';
    if (/^(?:\|\||\?\?)=?$/.test(operator)) return [...of('left'), ...of('right')];
    // A call on a false `a` of `a && b` throws, and so does a write in a class.
    if (/^&&=?$/.test(operator)) return of('right');
  }
  return [value];
}

const isDamaged = ({ type, hasError }: SyntaxNode): boolean =>
  hasError === true || type === 'ERROR';

/** Whether `node` opens with a brace, and the tree had to make up the one that closes it. */
function lacksBrace(node: SyntaxNode): boolean {
  const { type, namedChildren, endIndex, text } = node;
  if (!isDamaged(node) || type === 'ERROR' || namedChildren.some(isDamaged)) return false;
  const isClosed = text.endsWith('}') && namedChildren.at(-1)?.endIndex !== endIndex;
  return text.startsWith('{') && !isClosed;
}

/** What the file writes to one variable. */
interface Given {
  /** The scope that binds it. */
  readonly scope: SyntaxNode;
  /** T of an annotation that names a type. */
  type?: string;
  /** The HOMES whose `this` it is given, by their start. */
  readonly homes: Set<number>;
  /** The variables whose value it is given. */
  readonly from: Set<string>;
  isOther: boolean;
}

export function thisAliasesOf(root: SyntaxNode): ThisAliases {
  if (!GIVES_THIS.test(root.text)) return NONE;
  const scopes = new ScopePath([moduleScope(root)]);
  const given = new Map<string, Given>();
  /** Where each HOME ends and the name of the class it is a member of, by its start. */
  const homeAt = new Map<
    number,
    { readonly end: number; readonly className: string | undefined }
  >();
  /** Each identifier that names a variable, with its start. */
  const reads: (readonly [number, string])[] = [];
  /** The names in the damaged parts of the tree. */
  const hidden = new Set<string>();
  /** The damaged parts that may hide where a function begins or ends. */
  const broken: SyntaxNode[] = [];
  /** Where a direct `eval` or a `with` stands. */
  const opaque: number[] = [];

  /** The key of what `name` names here; what is no `const`, `let` or `var` has another value of its own. */
  const variableOf = (name: string): string | undefined => {
    const scope = scopes.binding(name);
    const bindings = scope?.bindings?.get(name) ?? [];
    const isVariable =
      bindings.length > 0 && bindings.every(({ kind }) => /^(?:const|let|var)$/.test(kind));
    if (scope === undefined || bindings.length === 0) return undefined;
    const key = `${spanKey(scope.node)}\n${name}`;
    if (!given.has(key)) {
      const isOther = !isVariable;
      given.set(key, { scope: scope.node, homes: new Set(), from: new Set(), isOther });
    }
    return key;
  };
  /** Notes that `target` is given `raw`, or a value the file does not tell. */
  const write = (target: SyntaxNode, raw?: SyntaxNode | null, home?: number): void => {
    const to = given.get(variableOf(target.text) ?? '');
    if (to === undefined) return;
    for (const value of raw === undefined || raw === null ? [undefined] : operandsOf(raw)) {
      if (value !== undefined && isNullish(value)) continue;
      const source = value?.type === 'identifier' ? variableOf(value.text) : undefined;
      if (value?.type === 'this' && home !== undefined) to.homes.add(home);
      else if (source !== undefined) to.from.add(source);
      else to.isOther = true;
    }
  };
  const writeEach = (pattern: SyntaxNode | null): void => {
    const names: SyntaxNode[] = [];
    if (pattern !== null) patternNames(pattern, names);
    for (const name of names) write(name);
  };

  const read = (node: SyntaxNode, home: number | undefined): void => {
    switch (node.type) {
      case 'ERROR':
        for (const word of node.text.match(/[\w$]+/g) ?? []) hidden.add(word);
        if (/[{}]|\b(?:function|class)\b/.test(node.text)) broken.push(node);
        break;
      case 'variable_declarator': {
        const name = node.childForFieldName('name');
        const value = node.childForFieldName('value');
        if (name?.type !== 'identifier') writeEach(name);
        else if (value !== null) write(name, value, home);
        const annotation = node.childForFieldName('type');
        const type = annotation === null ? undefined : annotatedType(annotation);
        const declared = given.get(variableOf(name?.text ?? '') ?? '');
        if (type !== undefined && declared !== undefined) declared.type = type;
        break;
      }
      case 'assignment_expression': {
        const left = node.childForFieldName('left');
        const target = left === null ? null : unwrap(left);
        if (target?.type !== 'identifier') writeEach(target);
        else write(target, node.childForFieldName('right'), home);
        break;
      }
      case 'augmented_assignment_expression': {
        const left = node.childForFieldName('left');
        const isWhole = /^(?:\|\||&&|\?\?)=$/.test(node.childForFieldName('operator')?.text ?? '');
        if (left?.type === 'identifier' && isWhole) {
          write(left, node.childForFieldName('right'), home);
        } else writeEach(left);
        break;
      }
      case 'assignment_pattern':
      case 'object_assignment_pattern':
        write(node.childForFieldName('left') ?? node, node.childForFieldName('right'), home);
        break;
      case 'for_in_statement':
        writeEach(node.childForFieldName('left'));
        break;
      case 'update_expression':
        writeEach(node.childForFieldName('argument'));
        break;
      case 'call_expression': {
        const callee = node.childForFieldName('function');
        if (callee?.type === 'identifier' && callee.text === 'eval') opaque.push(node.startIndex);
        break;
      }
      case 'with_statement':
        opaque.push(node.startIndex);
        break;
      case 'identifier': {
        const key = variableOf(node.text);
        if (key !== undefined) reads.push([node.startIndex, key]);
        break;
      }
      default:
    }
  };
  /** `outer`: what `parent` is a child of, the class itself for a member of its body. */
  const walk = (node: SyntaxNode, home?: number, parent?: SyntaxNode, outer?: SyntaxNode): void => {
    const depth = scopes.enter(node);
    read(node, home);
    if (lacksBrace(node)) broken.push(node);
    const isFunction = FUNCTION.has(node.type) && node.type !== 'arrow_function';
    const owner = parent?.type === 'class_body' ? outer : undefined;
    const own = owner
      ? thisPartsOf(node)?.parts
      : isFunction
        ? ['parameters', 'body'].map((field) => node.childForFieldName(field))
        : undefined;
    const starts = new Set(own?.map((part) => part?.startIndex));
    const className = owner?.childForFieldName('name')?.text;
    if (own !== undefined) homeAt.set(node.startIndex, { end: node.endIndex, className });
    for (const child of node.namedChildren) {
      const isOwn = starts.has(child.startIndex);
      walk(child, isOwn ? node.startIndex : home, node, parent);
    }
    scopes.path.length = depth;
  };
  walk(root);

  /** The HOMES of what the variable may hold; undefined when the file does not tell. */
  const homesOf = (key: string, seen: Set<string>): ReadonlySet<number> | undefined => {
    const to = given.get(key);
    if (to === undefined || to.isOther || hidden.has(key.split('\n')[1] ?? '')) return undefined;
    const { startIndex, endIndex } = to.scope;
    if (opaque.some((at) => startIndex <= at && at < endIndex)) return undefined;
    const homes = new Set(to.homes);
    seen.add(key);
    for (const source of to.from) {
      if (seen.has(source)) continue;
      const more = homesOf(source, seen);
      if (more === undefined) return undefined;
      for (const home of more) homes.add(home);
    }
    // A type it declares, when that is not the class's own, is what its calls are read by.
    const isOwn = [...homes].every((home) => homeAt.get(home)?.className === to.type);
    return to.type === undefined || isOwn ? homes : undefined;
  };
  /** The HOME the variable is an ALIAS of, whole in the tree. */
  const homeOf = (key: string): number | undefined => {
    const [home, other] = homesOf(key, new Set()) ?? [];
    const at = homeAt.get(home ?? -1);
    if (home === undefined || at === undefined || other !== undefined) return undefined;
    const isBroken = broken.some((part) => part.startIndex <= at.end && home <= part.endIndex);
    return isBroken ? undefined : home;
  };
  /** Every HOME whose `this` the variable may hold, whatever else it does. */
  const mayHomesOf = (key: string, seen: Set<string>): ReadonlySet<number> => {
    seen.add(key);
    const { homes = [], from = [] } = given.get(key) ?? {};
    const more = [...from].filter((source) => !seen.has(source));
    return new Set([...homes, ...more.flatMap((source) => [...mayHomesOf(source, seen)])]);
  };
  const isInside = (home: number, start: number): boolean =>
    home <= start && start < (homeAt.get(home)?.end ?? home);
  const aliases = new Map<number, number>();
  const may = new Map<number, ReadonlySet<number>>();
  const known = new Map<string, { readonly home?: number; readonly may: ReadonlySet<number> }>();
  for (const [start, key] of reads) {
    if (!known.has(key)) {
      const home = homeOf(key);
      known.set(key, { ...(home !== undefined && { home }), may: mayHomesOf(key, new Set()) });
    }
    const { home, may: homes = new Set<number>() } = known.get(key) ?? {};
    if (home !== undefined && isInside(home, start)) aliases.set(start, home);
    else if (homes.size > 0) may.set(start, homes);
  }
  return may.size === 0 ? aliases : Object.assign(aliases, { may });
}
