// REAL (BMO-272, controller decision 530; TypeScript, TSX and JavaScript): what a file does with each class
// it declares or imports, so that a reader of every file's entries knows all that a class's constructor is
// ever given (`constructor(p) { this.F = p; }`, `new C(x)`). Read from the syntax tree alone, in the walk of
// assigned-functions.ts.
//
// A NAMED CLASS is what an expression names, through parentheses and casts, where no nearer scope binds it:
// - a class declaration of the file, by its name: owner `C#new`, C# its SYMBOL, and name ``;
// - `this` in a static member of a class (class-this.ts) and `this.constructor` in any other: that class or
//   one that extends it: owner `C#new`, name `this`. Where no SYMBOL names the class (a class expression in a
//   function, and `new this(..)` in a function of no class) the owner is `*new`;
// - an import X of the name N, and `NS.N`, NS a whole module or a default import, or the `default` of one: name
//   N (`default` for a whole module itself, which a CommonJS class may be), with `by` the words of the code.
//   The owner is the MODULE's: `*new/` and the last part of a relative specifier, less a query, a code file's
//   extension and a `.d` (`` for `.` and `..`), so that the file it names has that part in its path, less the
//   same; `*new` for any other specifier;
// - `exports.N` and `module.exports.N` in a CommonJS file: name N of the file's own MODULE, `by` `.N`.
//
// USES (`ExtractedFile.typeMembers`, under that owner; each name below follows the class's name):
// - `new C(a, b)`: `(0)` and `(1)`, each with the value TypeMember's `type`, `path`, `named` or `fqn` tells,
//   or with none of them when the file does not tell, as for a variable with a property the file writes;
//   `null` and `undefined` add nothing, since a call on one throws. A spread at place i is `(+)` with `path`
//   [i]: no argument from there on is told;
// - `class S extends C`: `()` with `type` S#. What S gives its base is S's own: owner `S#super`, the
//   arguments of each `super(..)` as above, and the name `super` when S writes a constructor (one that does
//   not passes on all it is given);
// - no more than a READ: a property of the class but `bind` and `valueOf`, a call, `instanceof`, `in`, the
//   equality operators and a `switch`, `typeof`, `!` and `void`, a statement of its own, an export the file's
//   table lists, and every type;
// - ESCAPES, the class's name alone: any other use (an argument, another variable, a default value, an element
//   of JSX, the base of a class with no SYMBOL, a decorator on it or on a static member), after which other code
//   may construct it with anything. So does `C.f = V`, and a static field, whose V may be a function that uses
//   its `this`: any V but an arrow function, a function that does not write `this`, a `new` and a value no call
//   can run. In a damaged part of the file and a `with` every name it spells ESCAPES, and every class when the
//   file calls `eval`.
// `x.constructor`, x no such `this` and no function, may be any class. With a use that is more than a READ, of
// its own or of a local variable given it (`const { constructor: K } = x` too): owner `*new`, name ``.
// `new.target` in a constructor is `this.constructor`.
//
// MODULES, under the MODULE's owner too:
// - `*`, `by` the module's specifier: every class the module exports ESCAPES (`import('m')`, a `require('m')`
//   that is no import, any call given a relative specifier, `f(NS)`, `NS.f = V`, the rest of a pattern), also the
//   file's own (`f(exports)`); with `type` N, when a CommonJS file exports the whole module as N: unless N is the
//   class itself (`exports.N = require('m')`). An ES namespace is no class, so exporting it is an ESCAPE;
// - `this.N` in a function of no class, N a class the file names: `this` may be the file's module, so its N
//   ESCAPES;
// - RE-EXPORTS, `by` the specifier too: `N=` with `type` M for what the file exports as M of the module's
//   name N, and `*=` for every name of it (`export * from 'm'`, `module.exports = require('m')`).

import { readRequiredName } from '@cpg/model';
import type { BuiltElements } from './builder';
import { nameInside } from './class-expressions';
import {
  extendsClauseOf,
  isClassField,
  isConstructor,
  isFunctionValue,
  isNotCallable,
  isNullish,
  propertyOf,
  stringText,
  thisPartsOf,
  unwrap,
} from './class-this';
import { isCommonJs } from './commonjs-exports';
import type { ModuleExports, RefSite, SyntaxNode, TypeMember } from './contract';
import { FUNCTION, type ScopePath, spanKey } from './local-functions';
import { entriesOf, type Told } from './object-shapes';

/** The owner of what is said of the classes of the module `specifier`. */
const ownerOf = (specifier: string): string => {
  if (!/^\.\.?(?:\/|$)/.test(specifier)) return '*new';
  const last = specifier
    .replace(/[?#].*$/, '')
    .replace(/^.*\//, '')
    .replace(/^\.\.?$/, '');
  return `*new/${last.replace(/(?:\.d)?(?:\.[cm]?[jt]sx?)?$/, '')}`;
};
/** What `constructor`, read from an object the file does not tell, may be. */
const ANY_CLASS: Named = { owner: '*new', name: '' };
/** `this` as a class, where no SYMBOL names the class. */
const THIS_CLASS: Named = { owner: '*new', name: 'this' };
/** Operators that read a class and give another value. */
const READS = /^(?:instanceof|in|[=!]==?)$/;
const EXPORTS = /^(?:module\.)?exports(?:\.[\w$]+|\[(?:'[^']*'|"[^"]*")\])?$/;
/** The object of all a CommonJS file exports. */
const WHOLE = /^(?:module|(?:module\.)?exports)$/;
/** Properties of a class that are the class, or give it. */
const GIVES = /^(?:bind|valueOf)$/;

interface Named {
  readonly owner: string;
  readonly name: string;
  readonly by?: string;
}

/** Where the walk is: the class around a member, and what `this` is there. */
interface Place {
  /** The class whose member this is, and the one whose body comes next. */
  readonly fqn?: string | undefined;
  readonly next?: string | undefined;
  readonly isBody?: true;
  /** In a this region of the class: whether `this` is the class itself. */
  readonly isStatic?: boolean | undefined;
  readonly isOff?: true;
}

/** An entry, and the node whose value only javascript-receivers.ts can read. */
export interface Use {
  readonly member: TypeMember;
  readonly node?: SyntaxNode | undefined;
}

/** What the walk knows where it stands. */
export interface UseNames {
  readonly scopes: ScopePath;
  /** Each class declaration's SYMBOL, by the start of its name. */
  readonly classAt: ReadonlyMap<string, string>;
  readonly valueOf: (node: SyntaxNode) => {
    readonly told?: Told;
    readonly declared?: string | undefined;
    readonly wanted?: SyntaxNode;
  };
  /** The owner of what a class with a base but no SYMBOL writes on its `this`, where that is listed. */
  readonly ownerOfUnnamed: (node: SyntaxNode) => string | undefined;
}

export interface ConstructorUses {
  /** Reads `node`, whose scopes are entered; gives what `leave` takes after its children. */
  readonly enter: (node: SyntaxNode) => Place;
  readonly leave: (place: Place) => void;
  readonly uses: () => readonly Use[];
}

type Imports = ReadonlyMap<string, { readonly module: string; readonly imported?: string }>;

/** The walk of one file: what the file tells, and what the walk has noted so far. */
interface UseWalk extends UseNames {
  readonly root: SyntaxNode;
  /** The file's own module, as another file of its folder would name it. */
  readonly itself: string;
  readonly imports: Imports;
  /** The classes the module itself declares, by name. */
  readonly own: ReadonlyMap<string, string>;
  /** What such a class is called inside it, when that is another name, by its SYMBOL. */
  readonly inside: ReadonlyMap<string, string>;
  /** The places of the IMPORTs, and of the `require` calls in a function or block that name what they give. */
  readonly importsAt: ReadonlySet<string>;
  readonly requiredAt: ReadonlySet<string>;
  readonly found: Map<string, Use>;
  /** The expressions that are only READ, the calls the export table lists, the classes a decorator is given. */
  readonly read: Set<string>;
  readonly listed: Set<string>;
  /** The places of the `require` calls that were read. */
  readonly loaded: Set<string>;
  readonly decorated: Set<number>;
  /** The local variables that hold some object's `constructor`, and all with a use that is no READ. */
  readonly holders: Set<number>;
  readonly used: Set<number>;
  here: Place;
  /** Whether the file is CommonJS, once asked. */
  isScript?: boolean;
}

const entryOf = (typeFqn: string, name: string, value: Partial<TypeMember> = {}): TypeMember => ({
  typeFqn,
  name,
  kind: 'property',
  static: true,
  overwritten: true,
  ...value,
});
const startOf = ({ startPosition: { row, column } }: SyntaxNode): string =>
  `${String(row)}:${String(column)}`;
const partsOf = (node: SyntaxNode | null | undefined): readonly SyntaxNode[] =>
  node?.namedChildren.filter((child) => child.type !== 'comment') ?? [];
const isDecorated = (node: SyntaxNode): boolean =>
  node.namedChildren.some((child) => child.type === 'decorator');
/** Whether `value`, kept as a property of a class, may be a function that uses its `this`, then the class. */
const mayUseThis = (value: SyntaxNode): boolean =>
  !isNotCallable(value) &&
  !/^(?:arrow_function|new_expression)$/.test(value.type) &&
  (!isFunctionValue(value) || /\bthis\b/.test(value.text));
/** The place of `node`, as a node of the graph has it. */
const placeOf = ({ startPosition: from, endPosition: to }: SyntaxNode): string =>
  [from.row, from.column, to.row, to.column].join(':');
const importsOf = (refSites: readonly RefSite[]): Imports =>
  new Map(
    refSites.flatMap(({ importBinding: b }) =>
      b === undefined || b.reexport === true ? [] : [[b.local, b] as const],
    ),
  );

const ownClass = (fqn: string | undefined, name = ''): Named | undefined =>
  fqn === undefined ? undefined : { owner: `${fqn}new`, name };
/** The class an entry is about. */
const classOf = ({ typeFqn, name, by = '' }: TypeMember): string =>
  `${typeFqn}\n${name.replace(/\(.*$/, '')}\n${by}`;

function add(
  ctx: UseWalk,
  { owner, name, by }: Named,
  part = '',
  value: Partial<TypeMember> = {},
  node?: SyntaxNode,
): void {
  const member = entryOf(owner, name + part, { ...value, ...(by !== undefined && { by }) });
  ctx.found.set(`${JSON.stringify(member)}${String(node?.startIndex)}`, { member, node });
}

const escapeModule = (ctx: UseWalk, by: string): void =>
  add(ctx, { owner: ownerOf(by), name: '*', by });

const isInScript = (ctx: UseWalk): boolean => (ctx.isScript ??= isCommonJs(ctx.root));

function isWhole(ctx: UseWalk, node: SyntaxNode): boolean {
  const { object: head = node, name } = propertyOf(node) ?? {};
  const isNamed = head.type === 'identifier' && isFree(ctx, head.text);
  return (
    isNamed &&
    WHOLE.test(name === undefined ? node.text : `${head.text}.${name}`) &&
    isInScript(ctx)
  );
}

const exported = (ctx: UseWalk, name: string): Named => ({
  owner: ownerOf(ctx.itself),
  name,
  by: `.${name}`,
});

const isFree = (ctx: UseWalk, name: string): boolean => ctx.scopes.binding(name) === undefined;

const bindingOf = (ctx: UseWalk, name: string): SyntaxNode | undefined =>
  ctx.scopes.binding(name)?.bindings?.get(name)?.[0]?.nameNode;

function namedBy(ctx: UseWalk, raw: SyntaxNode): Named | undefined {
  const node = unwrap(raw);
  const { object, name } = propertyOf(node) ?? {};
  const isThis = node.type === 'this';
  const isTarget = node.type === 'meta_property' && node.text === 'new.target';
  const isMade = isTarget || (name === 'constructor' && object?.type === 'this');
  if (isThis || (isMade && ctx.here.isStatic !== undefined)) {
    return ctx.here.isStatic === isThis
      ? (ownClass(ctx.here.fqn, 'this') ?? THIS_CLASS)
      : undefined;
  }
  if (object !== undefined) {
    if (name === undefined || name === 'constructor') return undefined;
    if (isWhole(ctx, object)) return name === 'exports' ? undefined : exported(ctx, name);
    // The `default` of a module's namespace may be all a CommonJS file exports.
    const inner = propertyOf(object);
    const { type, text } = inner?.name === 'default' ? inner.object : object;
    const from = type === 'identifier' && isFree(ctx, text) ? ctx.imports.get(text) : undefined;
    const isModule = from !== undefined && (from.imported ?? 'default') === 'default';
    return isModule ? { owner: ownerOf(from.module), name, by: `${text}.${name}` } : undefined;
  }
  if (!/^(?:shorthand_property_)?identifier$/.test(node.type)) return undefined;
  if (!isFree(ctx, node.text)) {
    const nameNode = bindingOf(ctx, node.text);
    return nameNode && ownClass(ctx.classAt.get(startOf(nameNode)));
  }
  const from = ctx.imports.get(node.text);
  return (
    ownClass(ctx.own.get(node.text)) ??
    (from && { owner: ownerOf(from.module), name: from.imported ?? 'default', by: node.text })
  );
}

/** Whether `node` is the `constructor` of an object the file does not tell. */
function isAnyClass(ctx: UseWalk, node: SyntaxNode): boolean {
  const { object, name } = propertyOf(node) ?? {};
  const isOther = name === 'constructor' && object !== undefined && !isFunctionValue(object);
  return isOther && namedBy(ctx, node) === undefined;
}

function escape(ctx: UseWalk, one: Named | undefined): void {
  const from = one?.by === undefined ? undefined : ctx.imports.get(one.by);
  if (from !== undefined && from.imported === undefined) {
    escapeModule(ctx, from.module);
  } else if (one !== undefined) add(ctx, one);
}

/** Every class the file names ESCAPES; with `text`, every one it may spell. */
function escapeAll(ctx: UseWalk, text?: string): void {
  const spelled = text === undefined ? undefined : new Set(text.match(/[\w$]+/g));
  for (const fqn of ctx.classAt.values()) {
    const name = /([\w$]+)(?:~\d+)?`?#$/.exec(fqn)?.[1];
    const isSpelled = [name, ctx.inside.get(fqn)].some((n) => n !== undefined && spelled?.has(n));
    if (name === undefined || spelled === undefined || isSpelled) escape(ctx, ownClass(fqn));
  }
  for (const [by, { module, imported: name = 'default' }] of ctx.imports) {
    if (spelled?.has(by) !== false) escape(ctx, { owner: ownerOf(module), name, by });
  }
}

function readAs(ctx: UseWalk, raw: SyntaxNode | null | undefined): void {
  if (raw !== null && raw !== undefined) ctx.read.add(spanKey(unwrap(raw)));
}

/** Notes that the variable `name` holds some object's `constructor`; one other files may read is used. */
function hold(ctx: UseWalk, name: SyntaxNode): void {
  const at = bindingOf(ctx, name.text)?.startIndex;
  readAs(ctx, name);
  if (at === undefined) add(ctx, ANY_CLASS);
  else ctx.holders.add(at);
}

/** Notes that `one` has `value` as a property, whose `this` it is when it is called there. */
function keep(ctx: UseWalk, one: Named | undefined, value: SyntaxNode | null): void {
  if (one !== undefined && value !== null && mayUseThis(unwrap(value))) escape(ctx, one);
}

function give(ctx: UseWalk, one: Named, args: SyntaxNode | null): void {
  for (const [index, arg] of partsOf(args).entries()) {
    if (arg.type === 'spread_element') {
      add(ctx, one, '(+)', { path: [String(index)] });
      return;
    }
    if (isNullish(unwrap(arg))) continue;
    const { told, declared: fqn, wanted } = ctx.valueOf(arg);
    add(ctx, one, `(${String(index)})`, { ...told, ...(fqn !== undefined && { fqn }) }, wanted);
  }
}

function readClass(ctx: UseWalk, node: SyntaxNode): void {
  const name = node.childForFieldName('name');
  const fqn = name === null ? undefined : ctx.classAt.get(startOf(name));
  readAs(ctx, name);
  const members = partsOf(node.childForFieldName('body'));
  // A static member's decorator is given the class too; TypeScript's stands before the member.
  const isGiven = members.some(
    (member, i) =>
      thisPartsOf(member)?.isStatic === true &&
      (isDecorated(member) || members[i - 1]?.type === 'decorator'),
  );
  if (isGiven || isDecorated(node) || ctx.decorated.has(node.startIndex))
    escape(ctx, ownClass(fqn));
  const [clause] = partsOf(extendsClauseOf(node));
  const base = clause === undefined ? undefined : namedBy(ctx, clause);
  ctx.here = { ...ctx.here, next: fqn };
  if (base === undefined) return;
  readAs(ctx, clause);
  if (fqn === undefined) escape(ctx, base);
  const type = fqn ?? ctx.ownerOfUnnamed(node);
  if (type !== undefined) add(ctx, base, '()', { type });
  if (fqn !== undefined && members.some(isConstructor)) {
    add(ctx, { owner: `${fqn}super`, name: 'super' });
  }
}

function readCall(ctx: UseWalk, node: SyntaxNode): void {
  const callee = unwrap(node.childForFieldName('function') ?? node);
  const args = node.childForFieldName('arguments');
  const { fqn } = ctx.here;
  const called = callee.type === 'identifier' && isFree(ctx, callee.text) ? callee.text : undefined;
  const [first] = partsOf(args);
  const module = stringText(first ?? null);
  if (callee.type === 'super' && fqn !== undefined)
    give(ctx, { owner: `${fqn}super`, name: '' }, args);
  if (called === 'eval') escapeAll(ctx);
  // Any function given a file's specifier may load it (`module.require`, a variable given `require`).
  if (called === 'require') ctx.loaded.add(placeOf(node));
  const isLoad =
    called === 'require' ? !ctx.listed.has(spanKey(node)) : /^\.\.?\//.test(module ?? '');
  if (module !== undefined && isLoad) escapeModule(ctx, module);
  if (first !== undefined && isWhole(ctx, first) && callee.text === 'Object.defineProperty') {
    readAs(ctx, first);
  }
  readAs(ctx, callee);
  // The grammar reads `new C!(a)` as a call of `(new C)!`.
  const isCut = callee.type === 'new_expression' && callee.childForFieldName('arguments') === null;
  const made = isCut ? namedBy(ctx, callee.childForFieldName('constructor') ?? callee) : undefined;
  if (made !== undefined) give(ctx, made, args);
}

/**
 * A statement's value is dropped, so `C;` and `require('m');` are no more than a READ; and in
 * `exports.N = V;` and `module.exports = V;` the file's export table has what V names.
 */
function readStatement(ctx: UseWalk, statement: SyntaxNode): void {
  let [node] = partsOf(statement);
  readAs(ctx, node);
  if (node?.type === 'call_expression') ctx.listed.add(spanKey(node));
  if (node?.type !== 'assignment_expression') return;
  while (node?.type === 'assignment_expression') {
    if (!EXPORTS.test(node.childForFieldName('left')?.text ?? '')) return;
    node = unwrap(node.childForFieldName('right') ?? ctx.root);
  }
  if (node === undefined || !isFree(ctx, 'exports') || !isFree(ctx, 'module') || !isInScript(ctx))
    return;
  const held = node.type === 'object' ? entriesOf(node) : [{ name: '', value: node }];
  for (const { name, value } of held) {
    if (name === undefined || value === undefined) continue;
    const object = propertyOf(value)?.object;
    const given = object?.type === 'call_expression' ? object : value;
    if (given.type === 'call_expression') ctx.listed.add(spanKey(given));
    else if (!given.type.endsWith('identifier') || isFree(ctx, given.text)) readAs(ctx, given);
  }
}

/** Damage, or a `with`: names in it may stand for something else than they do outside. */
function readUnclear(ctx: UseWalk, node: SyntaxNode): void {
  escapeAll(ctx, node.text);
  // There the name may be read from the object, as `x.constructor` is.
  if (node.type === 'with_statement' && /\bconstructor\b/.test(node.text)) add(ctx, ANY_CLASS);
  ctx.here = { isOff: true };
}

/** Types, and names that only bind or export. */
function skip(ctx: UseWalk): void {
  ctx.here = { isOff: true };
}

/** An expression that may name a class. */
function readReference(ctx: UseWalk, node: SyntaxNode): void {
  const { object, name } = propertyOf(node) ?? {};
  if (name !== undefined && !GIVES.test(name)) readAs(ctx, object);
  if (ctx.read.has(spanKey(node))) return;
  if (isAnyClass(ctx, node)) add(ctx, ANY_CLASS);
  else escape(ctx, namedBy(ctx, node));
  if (isWhole(ctx, node)) escapeModule(ctx, ctx.itself);
  // The `this` of a function of no class may be the module's object.
  const isOfThis = object?.type === 'this' && ctx.here.isStatic === undefined;
  if (isOfThis && name !== undefined && (ctx.own.has(name) || ctx.imports.has(name))) {
    escape(ctx, exported(ctx, name));
  }
  const at = object === undefined ? bindingOf(ctx, node.text)?.startIndex : undefined;
  if (at !== undefined) ctx.used.add(at);
}

/** Whether `node` is a declarator of a function or block that names what a `require` gives (issue 125). */
function readRequired(ctx: UseWalk, node: SyntaxNode): boolean {
  const value = node.type === 'variable_declarator' ? node.childForFieldName('value') : null;
  const call = value?.type === 'member_expression' ? value.childForFieldName('object') : value;
  if (call === null || call === undefined || !ctx.requiredAt.has(placeOf(call))) return false;
  readBound(ctx, node);
  return true;
}

function readWrite(ctx: UseWalk, node: SyntaxNode): void {
  if (readRequired(ctx, node)) return;
  const name = node.childForFieldName('name') ?? node.childForFieldName('left');
  const value = node.childForFieldName('value') ?? node.childForFieldName('right');
  const object = name === null ? undefined : propertyOf(unwrap(name))?.object;
  if (object !== undefined && !isWhole(ctx, object)) keep(ctx, namedBy(ctx, object), value);
  const isExport = EXPORTS.test(name?.text ?? '');
  if (node.type === 'assignment_expression' && (object !== undefined || isExport)) {
    readAs(ctx, name);
  }
  if (name?.type !== 'identifier' || value === null || !isAnyClass(ctx, unwrap(value))) return;
  hold(ctx, name);
  readAs(ctx, value);
}

/** `{ constructor: K } = x` and `{ constructor } = x`. */
function readPatternKey(ctx: UseWalk, node: SyntaxNode): void {
  const key = node.childForFieldName('key') ?? node;
  const name = node.childForFieldName('value') ?? node;
  if ((stringText(key) ?? key.text) === 'constructor') hold(ctx, name);
}

function readNew(ctx: UseWalk, node: SyntaxNode): void {
  const made = unwrap(node.childForFieldName('constructor') ?? node);
  const one = namedBy(ctx, made) ?? (made.type === 'this' ? THIS_CLASS : undefined);
  if (one === undefined) return;
  readAs(ctx, made);
  give(ctx, one, node.childForFieldName('arguments'));
}

function readOperator(ctx: UseWalk, node: SyntaxNode): void {
  const operator = node.childForFieldName('operator')?.text ?? '';
  if (node.type === 'binary_expression' && !READS.test(operator)) return;
  for (const name of ['left', 'right', 'argument']) readAs(ctx, node.childForFieldName(name));
}

/** The value a `switch` or one of its cases compares. */
function readCompared(ctx: UseWalk, node: SyntaxNode): void {
  readAs(ctx, node.childForFieldName('value'));
}

function readExport(ctx: UseWalk, node: SyntaxNode): void {
  if (isDecorated(node)) {
    ctx.decorated.add(node.childForFieldName('declaration')?.startIndex ?? -1);
  }
  readAs(ctx, node.childForFieldName('value'));
  if (node.childForFieldName('source') !== null) ctx.here = { isOff: true };
}

function enterClassBody(ctx: UseWalk): void {
  ctx.here = { fqn: ctx.here.next, isBody: true };
}

/** Whether `node` is a statement with an IMPORT, whose names are no uses. */
function readImport(ctx: UseWalk, node: SyntaxNode): boolean {
  if (!ctx.importsAt.has(placeOf(node))) return false;
  readBound(ctx, partsOf(node)[0]);
  return true;
}

/** Reads the `declarator` of an IMPORT, if it has one: its names are no uses. */
function readBound(ctx: UseWalk, declarator: SyntaxNode | undefined): void {
  ctx.here = { isOff: true };
  // A default may name any class, and the rest of a module holds all its others.
  if (!/=|\.\.\./.test(declarator?.childForFieldName('name')?.text ?? '')) return;
  const text = declarator?.text ?? '';
  escapeAll(ctx, text);
  for (const [, by = ''] of text.matchAll(/require\(\s*['"]([^'"]+)/g)) escapeModule(ctx, by);
}

function readDeclaration(ctx: UseWalk, node: SyntaxNode): void {
  readImport(ctx, node);
}

function readExpressionStatement(ctx: UseWalk, node: SyntaxNode): void {
  if (!readImport(ctx, node)) readStatement(ctx, node);
}

/** Any other node: a member of a class, whatever its kind, or a function, whose `this` is its own. */
function enterOther(ctx: UseWalk, node: SyntaxNode): void {
  if (ctx.here.isBody === true) {
    ctx.here = { fqn: ctx.here.fqn, isStatic: thisPartsOf(node)?.isStatic };
    if (isClassField(node) && ctx.here.isStatic === true) {
      keep(ctx, ownClass(ctx.here.fqn), node.childForFieldName('value'));
    }
  } else if (FUNCTION.has(node.type) && node.type !== 'arrow_function') ctx.here = {};
}

/** What the walk does at a node, by its kind; at any kind not listed, `enterOther`. */
const READERS: ReadonlyMap<string, (ctx: UseWalk, node: SyntaxNode) => void> = new Map(
  Object.entries({
    ERROR: readUnclear,
    // Its statements stand beside it (opened-scopes.ts).
    internal_module: skip,
    module: readUnclear,
    with_statement: readUnclear,
    import_statement: skip,
    export_clause: skip,
    type_annotation: skip,
    type_arguments: skip,
    type_parameters: skip,
    type_query: skip,
    type_alias_declaration: skip,
    interface_declaration: skip,
    implements_clause: skip,
    ambient_declaration: skip,
    identifier: readReference,
    shorthand_property_identifier: readReference,
    this: readReference,
    meta_property: readReference,
    member_expression: readReference,
    subscript_expression: readReference,
    variable_declarator: readWrite,
    assignment_expression: readWrite,
    augmented_assignment_expression: readWrite,
    pair_pattern: readPatternKey,
    shorthand_property_identifier_pattern: readPatternKey,
    new_expression: readNew,
    call_expression: readCall,
    binary_expression: readOperator,
    unary_expression: readOperator,
    switch_statement: readCompared,
    switch_case: readCompared,
    export_statement: readExport,
    class_declaration: readClass,
    abstract_class_declaration: readClass,
    class: readClass,
    class_body: enterClassBody,
    lexical_declaration: readDeclaration,
    variable_declaration: readDeclaration,
    expression_statement: readExpressionStatement,
  }),
);

/** The classes the module `root` itself declares, by name, and what each is called inside it. */
function declaredIn(
  root: SyntaxNode,
  classAt: UseNames['classAt'],
): Pick<UseWalk, 'own' | 'inside'> {
  const own = new Map<string, string>();
  const inside = new Map<string, string>();
  for (const child of root.namedChildren) {
    const name = (child.childForFieldName('declaration') ?? child).childForFieldName('name');
    const fqn = name === null ? undefined : classAt.get(startOf(name));
    if (name === null || fqn === undefined) continue;
    own.set(name.text, fqn);
    const other = nameInside(name);
    if (other !== undefined) inside.set(fqn, other);
  }
  return { own, inside };
}

export function constructorUsesOf(
  path: string,
  root: SyntaxNode,
  { nodes, refSites }: BuiltElements,
  names: UseNames,
): ConstructorUses {
  const placeById = new Map(
    nodes.flatMap(({ id, label, range: r }) =>
      label === 'IMPORT'
        ? [[id, [r.startRow, r.startColumn, r.endRow, r.endColumn].join(':')]]
        : [],
    ),
  );
  const ctx: UseWalk = {
    ...names,
    root,
    itself: `./${path.replace(/^.*\//, '')}`,
    imports: importsOf(refSites),
    ...declaredIn(root, names.classAt),
    importsAt: new Set(placeById.values()),
    requiredAt: new Set(
      refSites.flatMap(({ importBinding: b, nodeId }) =>
        b !== undefined && readRequiredName(b.local) !== undefined
          ? [placeById.get(nodeId) ?? '']
          : [],
      ),
    ),
    found: new Map(),
    read: new Set(),
    listed: new Set(),
    loaded: new Set(),
    decorated: new Set(),
    holders: new Set(),
    used: new Set(),
    here: {},
  };
  // An IMPORT that names nothing may give its module to any code. A `require` is read where it stands, if it is read.
  const dynamic = new Set(
    nodes.flatMap(({ id, properties }) => (properties['is_dynamic'] === true ? [id] : [])),
  );
  const unnamed = refSites.flatMap(({ importBinding: b, nodeId }) =>
    b?.local === '' ? [{ by: b.module, nodeId }] : [],
  );
  for (const { by, nodeId } of unnamed) if (dynamic.has(nodeId)) escapeModule(ctx, by);
  return {
    enter: (node) => {
      const before = ctx.here;
      if (before.isOff !== true) (READERS.get(node.type) ?? enterOther)(ctx, node);
      return before;
    },
    leave: (place) => {
      ctx.here = place;
    },
    uses: () => {
      for (const { by, nodeId } of unnamed) {
        if (!ctx.loaded.has(placeById.get(nodeId) ?? '')) escapeModule(ctx, by);
      }
      if ([...ctx.holders].some((at) => ctx.used.has(at))) add(ctx, ANY_CLASS);
      const all = [...ctx.found.values()];
      const escaped = new Set(
        all.flatMap(({ member: m }) => (/\(|^super$/.test(m.name) ? [] : [classOf(m)])),
      );
      // After an ESCAPE nothing else the file gives the class matters.
      return all.filter(({ member: m }) => !/\([^)]/.test(m.name) || !escaped.has(classOf(m)));
    },
  };
}

/** The RE-EXPORTS of a file, and the whole modules it exports, from its export table and its imports. */
export function reexportsOf(
  table: ModuleExports | undefined,
  refSites: readonly RefSite[],
): readonly TypeMember[] {
  const imports = importsOf(refSites);
  const passed = [
    ...refSites.flatMap(({ importBinding: b }) =>
      b?.reexport === true ? [{ by: b.module, imported: b.imported, type: b.local }] : [],
    ),
    ...(table?.entries ?? []).flatMap(({ name: type, local, module, imported }) => {
      const named = local === undefined ? undefined : imports.get(local);
      const from = module === undefined ? named : { module, imported };
      return from === undefined ? [] : [{ by: from.module, imported: from.imported, type }];
    }),
  ];
  return passed.flatMap(({ by, imported, type }) => {
    const owner = ownerOf(by);
    if (imported === '*') return [entryOf(owner, '*=', { by })];
    const one = entryOf(owner, `${imported ?? 'default'}=`, { by, type });
    if (imported !== undefined) return [one];
    if (type === 'export=') return [entryOf(owner, '*=', { by }), one];
    // An ES module's namespace is no class; what `require` gives may be one.
    return table?.commonJs === true
      ? [entryOf(owner, '*', { by, type }), one]
      : [entryOf(owner, '*', { by })];
  });
}
