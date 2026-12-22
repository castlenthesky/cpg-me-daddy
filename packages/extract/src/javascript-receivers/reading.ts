// What javascript-receivers.ts reads of a file: the types, the state of its walk, and what a name stands for.

import type { BuiltinReceiver, RefSite, SyntaxNode, ThisAliases } from '../contract';
import {
  certainWrites,
  classesIn,
  extendsClauseOf,
  homeOf,
  isConstructor,
  isStatic,
  staticName,
} from '../class-this';
import { type Binding, moduleScope, type Scope, ScopePath, spanKey } from '../local-functions';
import type { FileObjects, Spelled } from '../object-shapes';

/**
 * Something an expression may hold: an object of a class, what the variable `key` holds, or (neither) a
 * value that is no instance; then a chain of fields read from it. `by` is the binding that names the class.
 */
export interface Origin {
  readonly type?: string;
  /** The built-in of a literal (decision 545); such an origin is no object of the workspace. */
  readonly builtin?: BuiltinReceiver;
  readonly by?: string;
  readonly key?: string;
  readonly path: readonly string[];
  /** The object is some `this` of the class, so it may be of a class that extends it. */
  readonly open?: true;
  /** The start of the `new` that makes the object. */
  readonly made?: number;
  /** A value the file does not tell. */
  readonly isUnknown?: true;
  /** `module.exports`. */
  readonly isModule?: true;
  /** That value is the `this` of a function that is no member of a class whose objects are told. */
  readonly isThis?: true;
  /** That function, by its start. */
  readonly home?: number | undefined;
  /** The object, by a name: the SYMBOL of the class whose `this` it is, or the key of what binds it. */
  readonly is?: string;
  /** What `E.bind(..)` gives: a function of its own, which runs what E holds with a `this` of its own. */
  readonly isBound?: true;
}

/** An object: a `new`, a literal or a function by its start, any other by its name. */
export type Id = number | string;

/** `held` is kept under `name` of what `object` holds; with `isCopy`, all that `held` keeps is. */
interface Store {
  readonly object: Held;
  readonly name: string;
  readonly held: Held;
  readonly isCopy?: true;
  /** As the object's prototype: what the object has of its own hides it. */
  readonly isPrototype?: true;
  /** A literal's entry, or a statement beside the variable's declaration: the object has it when a call runs. */
  readonly isSure?: boolean;
  /** The names a literal gives after the copy, in place of what it copied. */
  readonly after?: ReadonlySet<string>;
}

/** Each value an expression may hold: one UNKNOWN among them does not take the others away. */
export type Held = readonly Origin[];

/** A class declaration: its SYMBOL, and how a reader finds it: its name, or the SYMBOL of one in a function. */
export interface ClassEntry {
  readonly fqn: string;
  /** Absent for one whose bases no file lists: what its `this` holds is not told. */
  readonly type?: string;
}

/** What `this` is: an object of a class, null for a class's other `this`, undefined for any other. */
export type Self = ClassEntry | null | undefined;

export interface FieldWrite {
  readonly held: Held;
  readonly isCertain: boolean;
  /** What a plain assignment stores: the last value of a chain. */
  readonly value?: SyntaxNode | undefined;
  /** k of `E[k] = v`. */
  readonly index?: SyntaxNode;
  /** Each name of what a store with `isCopy` copies. */
  readonly isCopy?: boolean;
}

/** `name` written on what `object` holds, which is no class's own `this`. */
export interface OutsideWrite extends FieldWrite {
  readonly name: string;
  readonly node: SyntaxNode;
  readonly object: Held;
  readonly key: string | undefined;
  readonly step: Step | undefined;
  readonly spelled: Spelled;
}

/** A statement, and the list it is one of. */
interface Step {
  readonly list: SyntaxNode;
  readonly at: SyntaxNode;
}

/** A `call` site `e.m()`: what e holds, and how the code writes it. */
interface Receiver {
  readonly index: number;
  readonly held: Held;
  readonly own: string | undefined;
  readonly isVariable: boolean;
  /** The function the call stands in. */
  readonly by: Scope | undefined;
}

/** A call `this.N()`: its site, and the class whose `this` it is, or the function by its start. */
interface ThisCall {
  readonly name: string;
  readonly of: Id;
  readonly index: number;
}

/** The walk of one file: what the file tells, and what the walk has read so far. */
export interface Reading {
  readonly root: SyntaxNode;
  readonly aliases: ThisAliases;
  readonly file: FileObjects;
  /** The sites a receiver may be told for, by the start of the name called. */
  readonly sites: ReadonlyMap<string, number>;
  /** Every `call` site, by the same. */
  readonly calls: ReadonlyMap<string, { readonly index: number; readonly isOfObject: boolean }>;
  /** Where a member is read as a value. */
  readonly uses: ReadonlySet<string>;
  /** The classes a name here can tell, by the start of their own; and every class, by its start. */
  readonly classes: Map<string, ClassEntry>;
  readonly classAt: Map<number, ClassEntry>;
  /** What each parameter of a class's constructor is, by the start of its name. */
  readonly params: Map<number, Origin>;
  readonly certain: Set<number>;
  /** Where o stands in each `o.N = v` that is a statement of the block that declares o. */
  readonly beside: Set<number>;
  readonly asked: ReadonlySet<number>;
  /** The variables an object literal makes: assigned-functions.ts lists what is written on those. */
  readonly objects: Set<string>;
  readonly answers: Map<string, Held>;
  readonly scopes: ScopePath;
  readonly writes: Map<string, Held>;
  /** The names given another value than their declaration's. */
  readonly rebound: Set<string>;
  /** Each class's fields, by its SYMBOL. */
  readonly fields: Map<string, Map<string, FieldWrite[]>>;
  readonly outside: OutsideWrite[];
  /** The names some `delete` takes from an object: its class's member is back. */
  readonly deleted: Set<string>;
  /** What the file gives to code that no rule here follows; `by` the function, by its start, that returns it. */
  readonly given: { readonly held: Held; readonly by?: number | undefined }[];
  /** What the file goes through: other code gets each element, or with `isAll` each property. */
  readonly iterated: { readonly held: Held; readonly isAll?: boolean }[];
  /** What it keeps in a property, and where. */
  readonly keeps: Held[];
  readonly stores: Store[];
  /** The class of each `new`, by its start, `''` for one the file does not declare; and each class's name and base. */
  readonly news: Map<number, string>;
  readonly bases: Map<
    string,
    {
      readonly name: string;
      readonly base: string | undefined;
      /** The names its body declares, `*` for one it works out. */
      readonly members: ReadonlySet<string>;
      /** Those of its static members, and of the others. */
      readonly statics: ReadonlySet<string>;
      readonly instance: ReadonlySet<string>;
    }
  >;
  /** Where the METHOD of each function that is a value or in a literal starts, by the function's start. */
  readonly functions: Map<number, SyntaxNode>;
  /** The key of the name each such function is declared with. */
  readonly nameOf: Map<number, string>;
  /** `E.call(w)` and the like: what E holds runs with a `this` that `on` holds. */
  readonly runs: { readonly held: Held; readonly on: Held }[];
  /** The literals that describe a property, by their starts: none is the `this` of a function it has. */
  readonly descriptors: Set<Id>;
  /** By an ALIAS of `this` too. */
  readonly thisCalls: ThisCall[];
  /** The object of each `new`, where the file spells its class. */
  readonly makers: Map<Id, Origin & { readonly type: string }>;
  /** The function each `new` and literal stands in, by their starts. */
  readonly madeIn: Map<Id, number>;
  /**
   * The SYMBOL of each class, by the start of its name; of each class and function a name binds, by its key,
   * `''` for a function in another, whose properties no call is looked up in.
   */
  readonly classNames: Map<string, string>;
  readonly symbols: Map<string, string>;
  /** Where each `new` makes a variable. */
  readonly madeAt: Map<
    number,
    { readonly node: SyntaxNode; readonly step: Step | undefined; readonly spelled: Spelled }
  >;
  readonly receivers: Receiver[];
  /** The `this` of each class member met, by its start: what its ALIASES name (BMO-269). */
  readonly selfAt: Map<number, Self>;
  /** The class, by its key, that is the `this` of each static member met, by its start. */
  readonly staticAt: Map<number, string>;
  step: Step | undefined;
  /** The function whose `this` the code read has, by its start; and the key of the class whose static code it is. */
  home: number | undefined;
  staticOf: string | undefined;
  isOpaque: boolean;
  /** It gives `module.exports` another object. */
  isReplaced: boolean;
}

export const at = ({ startPosition }: SyntaxNode): string =>
  `${String(startPosition.row)}:${String(startPosition.column)}`;
export const UNKNOWN: Held = [{ path: [], isUnknown: true }];
const isValue = ({ isUnknown }: Origin): boolean => isUnknown !== true;
/** Whether `held` may be an object the file does not tell: `module.exports` is its own until it is given another. */
export const isUntold = ({ isReplaced }: Reading, held: Held): boolean =>
  held.some(
    ({ isUnknown, isModule, key, path }) =>
      isUnknown === true ||
      (isModule === true && isReplaced) ||
      key !== undefined ||
      path.length > 0,
  );
/** Whether a value is a number, a function and the like: no name stands for an object there. */
export const isNothing = ({ key, type, made, is, isUnknown }: Origin): boolean =>
  key === undefined &&
  type === undefined &&
  made === undefined &&
  is === undefined &&
  isUnknown !== true;
export const union = (a: Held, b: Held): Held => [...a, ...b];
export const isWhole = (held: Held): boolean => held.every(isValue);
/** Bindings that are no variable of the file's own writes. */
const FIXED = /^(?:param|catch|class|fnexpr|function)$/;
/** A value that is no instance of a class of the workspace. */
export const PLAIN: Held = [{ path: [] }];
export const ANY = '*';
/** The key of the class with the SYMBOL `fqn`, as an object, and of its prototype. */
export const staticKey = (fqn: string): string => `static ${fqn}`;
export const prototypeKey = (fqn: string): string => `prototype ${fqn}`;

function sitesOf(
  refSites: readonly RefSite[],
  early: FileObjects['early'],
): Pick<Reading, 'sites' | 'calls' | 'uses'> {
  const sites = new Map<string, number>();
  const calls = new Map<string, { index: number; isOfObject: boolean }>();
  const uses = new Set<string>();
  for (const [index, site] of refSites.entries()) {
    const { kind, position, receiverObject, thisMethod } = site;
    if (kind !== 'call' && kind !== 'reference') continue;
    const isOfObject = site.receiverStatic === true && /[^)]\.$/.test(receiverObject ?? '');
    const start = `${String(position.row)}:${String(position.column)}`;
    if (kind === 'call') calls.set(start, { index, isOfObject });
    else uses.add(start);
    if (receiverObject === undefined && thisMethod === undefined && !early.has(start))
      sites.set(start, index);
  }
  return { sites, calls, uses };
}

/** Notes each class declaration of the file, and the parameters of its constructor. */
function readClasses(ctx: Reading, typeFqnAt: ReadonlyMap<string, string>): void {
  const ofModule = new Set(
    ctx.root.namedChildren.map((s) => spanKey(s.childForFieldName('declaration') ?? s)),
  );
  for (const decl of classesIn(ctx.root)) {
    const name = decl.childForFieldName('name');
    const fqn = name === null ? undefined : typeFqnAt.get(at(name));
    if (name === null || fqn === undefined) continue;
    ctx.classNames.set(at(name), fqn);
    const members = decl.childForFieldName('body')?.namedChildren ?? [];
    const ctor = members.find(isConstructor);
    const own = (ctor?.childForFieldName('parameters')?.namedChildren ?? []).filter(
      (one) => one.type !== 'comment',
    );
    ctx.bases.set(fqn, {
      name: name.text,
      base: extendsClauseOf(decl)?.namedChildren[0]?.text,
      members: new Set(members.map((one) => staticName(one) ?? ANY)),
      statics: new Set(members.filter(isStatic).map((one) => staticName(one) ?? ANY)),
      instance: new Set(
        members.filter((one) => !isStatic(one)).map((one) => staticName(one) ?? ANY),
      ),
    });
    const isTold = ofModule.has(spanKey(decl)) || extendsClauseOf(decl) === undefined;
    const type = ofModule.has(spanKey(decl)) ? name.text : fqn;
    ctx.classAt.set(decl.startIndex, isTold ? { fqn, type } : { fqn });
    if (isTold) ctx.classes.set(at(name), { fqn, type });
    for (const start of certainWrites(decl)) ctx.certain.add(start);
    for (const [i, param] of own.entries()) {
      if (param.type === 'identifier') {
        ctx.params.set(param.startIndex, { type: fqn, is: fqn, path: [`(${String(i)})`] });
      }
    }
  }
}

/** The walk of the JavaScript file `root`, before its first step. */
export function readingOf(
  root: SyntaxNode,
  refSites: readonly RefSite[],
  typeFqnAt: ReadonlyMap<string, string>,
  aliases: ThisAliases,
  file: FileObjects,
): Reading {
  const ctx: Reading = {
    root,
    aliases,
    file,
    ...sitesOf(refSites, file.early),
    classes: new Map(),
    classAt: new Map([...file.unnamed].map(([start, fqn]) => [start, { fqn }])),
    params: new Map(),
    certain: new Set(),
    beside: new Set(),
    asked: new Set(file.wanted.map(({ startIndex }) => startIndex)),
    objects: new Set(),
    answers: new Map(),
    scopes: new ScopePath([moduleScope(root)]),
    writes: new Map(),
    rebound: new Set(),
    fields: new Map(),
    outside: [],
    deleted: new Set(),
    given: [],
    iterated: [],
    keeps: [],
    stores: [],
    news: new Map(),
    bases: new Map(),
    functions: new Map(),
    nameOf: new Map(),
    descriptors: new Set(),
    runs: [],
    thisCalls: [],
    makers: new Map(),
    madeIn: new Map(),
    classNames: new Map(),
    symbols: new Map(),
    madeAt: new Map(),
    receivers: [],
    selfAt: new Map(),
    staticAt: new Map(),
    step: undefined,
    home: undefined,
    staticOf: undefined,
    isOpaque: false,
    isReplaced: false,
  };
  readClasses(ctx, typeFqnAt);
  return ctx;
}

export const selfOf = (ctx: Reading, node: SyntaxNode, self?: Self): Self | undefined =>
  node.type === 'this' ? self : ctx.selfAt.get(homeOf(ctx.aliases, node) ?? -1);

export function bindingKey(ctx: Reading, name: string): string | undefined {
  const scope = ctx.scopes.binding(name);
  return scope === undefined ? undefined : `${spanKey(scope.node)}\n${name}`;
}

export const bindingsOf = (ctx: Reading, name: string): readonly Binding[] =>
  ctx.scopes.binding(name)?.bindings?.get(name) ?? [];

/** The function around what the walk reads. */
export const functionOf = (ctx: Reading): Scope | undefined =>
  ctx.scopes.path.findLast(({ kind }) => kind === 'function');

/** The key of the variable `name` names here, if the file's writes tell all it holds. */
export function variableOf(ctx: Reading, name: string): string | undefined {
  const bindings = bindingsOf(ctx, name);
  const isOwn = bindings.length > 0 && !bindings.some(({ kind }) => FIXED.test(kind));
  return isOwn ? bindingKey(ctx, name) : undefined;
}

/** The key of what the file assigns to `name`, whatever declares it: a parameter, a function, nothing. */
export const nameKey = (ctx: Reading, name: string): string => bindingKey(ctx, name) ?? `\n${name}`;

/** `this.f` as it is written, an ALIAS of `this` spelled `this`; undefined for what is no member. */
export function memberKey(ctx: Reading, object: SyntaxNode): string | undefined {
  if (object.type !== 'member_expression') return undefined;
  let head = object;
  while (head.type === 'member_expression') head = head.childForFieldName('object') ?? ctx.root;
  const isAlias = homeOf(ctx.aliases, head) !== undefined;
  return isAlias ? `this${object.text.slice(head.text.length)}` : object.text;
}

export const objectKey = (ctx: Reading, object: SyntaxNode): string | undefined =>
  object.type === 'identifier' ? nameKey(ctx, object.text) : memberKey(ctx, object);
