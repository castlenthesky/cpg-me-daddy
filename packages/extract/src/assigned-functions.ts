// REAL (BMO-263 and BMO-250, controller decisions 514a to 514h; TypeScript, TSX and JavaScript): the
// functions code stores on a property of something the file names (`app.use = function () {}`,
// `X.prototype.m = ..`, `exports.p = ..`), read from the syntax tree alone.
//
// PLACES. An OWNER is a name that one declaration of the module's top level binds, which is no import and
// is never assigned again: a function, a class, or a variable given an object of its own there (an object
// or array literal, a function, a class, `new`, a call). A variable given the name of an owner is another
// name for it. A PLACE is an owner's SYMBOL and one of two member sets: the object's own (`static: true`)
// or its prototype's, with what its constructor gives each instance (`static: false`). In an expression,
// through parentheses and casts, where no nearer scope binds the name:
// - `O` is the owner O itself and `O.prototype` its prototype;
// - a class declaration's name is the class in its own body, whatever the file gives the name outside
//   (ECMA-262 15.7.14), and a class in a function is an owner there, unless that function writes its name
//   (BMO-269, decision 522);
// - `exports` and `module.exports` are the module itself (the MODULE's SYMBOL) in a file that has no
//   import or export statement and declares neither name. When one top-level statement or variable holds
//   the file's only `module.exports = V`, `module.exports` is the owner V names (or the variable that
//   `= V` initializes), else the module, and `exports` is that too only when the same chain assigns it;
//   with any other write of either, both are nothing;
// - `this` in a top-level function F whose `F.prototype` the file names is F's prototype. In any other
//   function stored on a place (`P[k] = V` too; a declared one by a statement of the top level) it is that
//   place, and nothing when the function is stored on two. A declared `this` parameter names another
//   object, so `this` is nothing there. An arrow function keeps the `this` around it; every other
//   function, an object's method and a class have their own. An ALIAS (this-aliases.ts) is the `this` it
//   stands for.
//
// WRITES. `P.m = V` and `P['m'] = V` on a place P, V the last value of a chain (`P.m = Q.n = V`):
// - V a function expression, a generator or an arrow: m may hold V's METHOD;
// - V the name of an owner that is a declared function (`const f = () => ..` is one): m may hold it;
// - V no call can run (an object or array literal, a number, a string, a boolean, `null`, `void 0`): not
//   a write;
// - UNKNOWN: any other V, a name that is no identifier (its function has no METHOD), and m written another
//   way: an operator assignment, an update, a destructuring or `for` target, `Object.defineProperty(P,
//   'm', ..)`, a key of `Object.defineProperties(P, {..})`, and a key of an object literal that a call
//   takes beside P, its first argument, unless OBJECTS reads it. The literal that `O.prototype` or
//   `module.exports` is given writes its entries as an OBJECT's does.
// `O.prototype = V` (V no literal and no `Object.create(..)`) and `Object.assign(P, V)` (V no literal) may
// take away or replace what P held: every name written earlier in the text is UNKNOWN as well, and every
// name at all when the statement is in a block or a function. `P[k] = V`, a spread and a computed key are
// not read (decision 514g; in JavaScript a told V is, by javascript-receivers.ts: loop 13 decision 580), nor
// is what any other call does with an object it is given. `Object.assign` on a class's prototype does not
// touch the methods the class only declares (a limit, as `Object.assign(this, ..)` is).
//
// OBJECTS (BMO-272, decision 528). The variable an object literal makes is a PLACE wherever it is declared:
// its declarator's value is the literal (object-shapes.ts, `literalOf`), it has no annotation and no cast
// but `as const` and `satisfies`, and nothing gives it another value. Its SYMBOL is the path the code spells:
// `o.`, `f().o.` local to a function, `~1` for a second there. An object literal stored under a name of one
// is one too (`o.p.`), and a variable given the name of one is another name for it. Writes on an OBJECT:
// - the entries of the expression that makes it, its literal and what each `Object.assign` around that
//   copies onto it: the last of each name, one no call can run too. A spread of an OBJECT adds what that one
//   holds, its later writes included, and replaces only what that one's own making writes; any other
//   spread, and a computed key, makes each name before it UNKNOWN;
// - `Object.assign(o, A, B)`: A's, then B's. One the file does not tell makes each name before it UNKNOWN;
// - `c(o, {..})`, c a name or `NS.c`: the entries of the literal, `by` c: they hold only if c is a COPY
//   HELPER (`isCopyHelper`), which another file may tell. `c(o, V)` for any other V lists the name `*` `by` c,
//   with what V is when the file tells: `type` an OBJECT (o too), or `module` the specifier of a module
//   whose whole exports V is, by `require(m)` or a name given only that (loop 13, decision 560).
// An object that had a source the file does not tell is OPEN: what that gave a name may be what a call runs.
// A name counts there only when its making, or a later statement of the statement list that declares it,
// writes it, and a call in the same function before that statement has no receiver. A name written on what
// may be any object of the file is UNKNOWN on every OBJECT: a property of another object, a variable of
// several values, a parameter, what a call gives, an undeclared name that is given an object with a name of its
// own. In JavaScript, not where the receivers pass lists each write of the name under every object it may be on
// (javascript-receivers.ts, REACH; loop 13, sprint 13Q).
// A value that is no function of the file is TOLD as TypeMember's `type`, `path` and `named`: `new X()`, an
// OBJECT, a name of the module or an import, and a property read from one of these; `E.bind(..)` is E. In
// JavaScript a variable is what javascript-receivers.ts finds in it. Any other value is UNKNOWN.
//
// SYMBOLS. A stored function's METHOD DEFINES a SYMBOL named by the path the code spells, the last target
// of a chain deciding it: `app.use().`, `View.prototype.render().`, `exports.parse().`; for a class C the
// class member `C#m().`. `this` is spelled as its place. A name already taken gets `m~1`: a call may run
// either function, so each has its own SYMBOL, where a repeated declaration shares one (I7). A function
// a CommonJS file exports with no SYMBOL yet gets one so too (commonjs-exports.ts). The kind is
// `function` on an object or the module, `method` on a prototype or a class.
//
// MEMBERS (`ExtractedFile.typeMembers`). Per place and name, in order of first write: one `method` entry
// per function m may hold, each with its `fqn`, and one `property` entry with `overwritten` per TOLD value;
// with an UNKNOWN write, one `property` entry with `overwritten` alone (left out when nothing else is told
// of m and the owner is no class). A COPY HELPER's SYMBOL has the entry `=`. An OBJECT that a told copy
// takes or fills, and the OBJECT or function `module.exports` names, tells which names it lacks (loop 13,
// decision 560): each name with only UNKNOWN writes is listed too, and the entry `*` `settled` says that it
// holds a function under no name without an entry. A CommonJS module's SYMBOL has it beside its export table
// (commonjs-exports.ts, CLOSED) and lists what the table lacks (`this.q = f` in a function it exports). It is
// left out where a name may come from what is not read: `o[k] = v`, an untold source, a callee no other file
// can name (a local, `this.c`). A class of the top level whose name the file gives another value has the entry
// `*`, for its importers.
//
// CLASSES (decision 516). A function V of a plain `this.m = V` in a this region of a class C that has a
// SYMBOL (class-this.ts: what `this` is there, and the writes) DEFINES C's member `C#m().`, kind
// `method`, with `m~1` for a name already taken; where C declares a field m of that placement and the
// field has a SYMBOL, it DEFINES that one, `C#m.`, beside the MEMBER instead (a field of a class in a
// function and a string-named one have none). Of a chain's targets the last that C writes names it; a
// chain that stores it on a place too has the place's SYMBOL alone. What each such name may hold is in
// C's own overwritten entries (typescript-receivers.ts, `emitOverwritten`), not in MEMBERS.
//
// ELSEWHERE (the same channel, typeFqn `*`, sorted). A function stored on P runs with another `this`
// when it is copied to another object, and that object's m is what its `this.m()` reads (decision
// 514d). Listed are the names such an object may hold:
// - the names of an OBJECT that holds a function read from another object, or a declared function that a
//   statement stores on another place too: such a function runs with the `this` of either. The entry has
//   `type`, that OBJECT, when it alone brings the name, no rule below lists it, and no function of that OBJECT
//   is HANDED ON (loop 13, sprint 13P; handed-functions.ts): one that is may run with a `this` of any kind;
// - m of a write `X.m = V` that a call could run, X no place: not a global, not `this` in a class, and
//   not a local variable that holds an object made there, unless something is copied onto it;
// - the keys of an object literal that spreads a SHARED object (a place, or what a `require` or an import
//   gives, Node's own modules aside), and of one that a call takes beside its first argument when it is
//   `Object.assign` or takes a shared object too;
// - the names the file writes on a place that a shared object is copied to;
// - for a GROUP of two shared objects or more that copies bring together, the names the file writes on
//   each of them that is a place; and, for each that stands beside one of another file or a package,
//   whose names are not known here, the path of its own module (`./lib/app`: relative to the workspace,
//   no extension), which stands for every name. No path is known for a module named by a bare specifier
//   (a package, an alias), so none is listed.
// A copy is a literal's spreads, or a call with a shared object after its first argument; its target is
// that argument, or the variable the literal (or a call whose first argument it is) initializes. A group
// is what all the copies to one variable bring, with the target itself when that is a place made before
// the copy; for `Object.assign` onto an object the file does not tell, that object counts as one of
// another file. `Object.setPrototypeOf` copies nothing, nor does a call whose first argument is a string
// or a number. Another call that takes one shared object beside an object the file does not tell is an
// ordinary call (`render(view, app)`), not read as a copy.
//
// SITES. `RefSite.receiverObject` (and `receiverStatic` on an object's own members) on a `call`:
// - `this.m()` where `this` is a place;
// - `C.m()` where C is a class declaration, stored functions or none (BMO-269, decision 522);
// - `P.m()`, `new O().m()` and `v.m()`, v a variable never assigned again that holds a `new O()`, where the
//   file stores a function under m there (v's own m first), or O is a class whose code writes m on its
//   instances. It replaces the variable's `receiverType`: an object's own property is read before any its
//   class declares;
// - `o.m()`, o an OBJECT the file writes m on; `o.p.m()` has `receiverType` `o.` and `receiverPath` p instead.
//   `new o.K()` reads K as a call does. `beforeCopies` (loop 13, decision 560) when `c(o, V)` calls exist
//   and this one, in the statement list that makes o, runs before each of them has copied: it stands above
//   them, or is the first of them itself (`o.c(o, V)`), and none is in a function that does not make o.
//
// Known limits: a write on an OBJECT in another file, through an import or a parameter there; `o[k] = v`
// (decision 514g); a function that a second object gets through a parameter, or in TypeScript through a
// variable, whose `this` is taken for the first object; and a method call after `delete o.m`, which throws.

import {
  makeSymbolFqn,
  readRequiredName,
  type SymbolDescriptorKind,
  typeNameIn,
  type WorkspacePath,
} from '@cpg/model';
import {
  classesIn,
  computedNamesIn,
  declaresField,
  finalValue,
  HOLDS_NOTHING,
  homeOf,
  isFunctionValue,
  isNotCallable,
  propertyOf,
  stringText,
  thisWritesOf,
  unwrap,
} from './class-this';
import { isUnnamed } from './class-expressions';
import type { BuiltElements } from './builder';
import { commonJsExportsOf } from './commonjs-exports';
import { requireModule } from './javascript-requires';
import { constructorUsesOf, type Use } from './constructor-uses';
import type {
  EdgeElement,
  ModuleExport,
  NodeElement,
  SymbolElement,
  SyntaxNode,
  ThisAliases,
  TypeMember,
} from './contract';
import {
  declaredNames,
  FUNCTION,
  type Scope,
  ScopePath,
  spanKey,
  writesIn,
} from './local-functions';
import {
  boundTo,
  chainOf,
  entriesOf,
  type FileObjects,
  type HeldAt,
  isCopyHelper,
  literalOf,
  makingOf,
  type Spelled,
  type Told,
} from './object-shapes';
import { handedOn } from './handed-functions';
import { declaresThisParam } from './typescript-receivers';
import { isCast } from './typescript-views';
import { isNamePath, spelledText } from './view-names';

/** What an expression stands for: the SYMBOL its members hang on, and how the code spells it. */
interface Place {
  readonly fqn: string;
  /** The object itself (`O`); false for its prototype (`X.prototype`, an instance's `this`). */
  readonly isStatic: boolean;
  readonly path: readonly string[];
  /** The SYMBOL of the function it is local to. */
  readonly under?: string;
}

/** `name` written on `place`. */
interface Write {
  readonly place: Place;
  readonly name: string;
  /** The function expression or arrow a plain assignment gives. */
  readonly fn?: SyntaxNode | undefined;
  /** The SYMBOL of the function declaration it names instead. */
  readonly declared?: string | undefined;
  /** Where in the text it stands. */
  readonly at: number;
  /** The node whose METHOD `fn` has, when it is not `fn`: an object literal's entry. */
  readonly methodAt?: SyntaxNode;
  /** A value that is no function of the file (TypeMember's `type`, `path` and `named`). */
  readonly told?: Told;
  /** Where the value stands, when the file tells what function it is. */
  readonly source?: number;
  /** A value only javascript-receivers.ts can read. */
  readonly wanted?: SyntaxNode;
  /** The function that must be a COPY HELPER for the write to happen. */
  readonly by?: string | undefined;
  /** The expression that makes the variable writes the name: it is there from the start. */
  readonly isOwn?: boolean;
  /** Nothing can read the object between its making and the write: a later statement of the same list. */
  readonly isSure?: boolean;
  /** A value no call can run: all it does is take the place of another. */
  readonly isNone?: boolean;
  /** Spread from another object, whose own write names the function's SYMBOL. */
  readonly isCopy?: true;
}

export interface AssignedFunctions extends FileObjects {
  /** The file's elements with the SYMBOLs, the DEFINES edges and the sites' `receiverObject` added. */
  readonly built: BuiltElements;
  /** MEMBERS and ELSEWHERE, given what `wanted` holds, and where each object written on is told. */
  readonly membersOf: (heldAt: HeldAt, told: Traced) => readonly TypeMember[];
  /** Each class declaration's SYMBOL, by the start of its name (`row:column`). */
  readonly typeFqnAt: ReadonlyMap<string, string>;
  /** The SYMBOL of the function each value stored on a class's `this` is or names, by its start. */
  readonly functionAt: ReadonlyMap<number, string>;
  /** What a CommonJS file exports (commonjs-exports.ts); none for any other. */
  readonly exports: readonly ModuleExport[];
}

/** Values an object literal or a call makes, so no other name of the file had them before. */
const IS_MADE = /^(?:object|array|new_expression|call_expression|class)$/;

const pointKey = (row: number, column: number): string => `${String(row)}:${String(column)}`;
const startOf = (node: SyntaxNode): string =>
  pointKey(node.startPosition.row, node.startPosition.column);

/** The keys an object literal gives a value some call could run, `*` for a spread or a computed key. */
const keysOf = (literal: SyntaxNode): readonly string[] =>
  literal.namedChildren.flatMap((entry) => {
    const value = entry.childForFieldName('value');
    if (entry.type === 'comment' || (value !== null && isNotCallable(finalValue(value)))) return [];
    const key = entry.childForFieldName('key') ?? entry.childForFieldName('name') ?? entry;
    const isOpen = /^(?:spread_element|computed_property_name)$/.test(key.type);
    return [isOpen ? '*' : (stringText(key) ?? key.text)];
  });

/** How many assignments under `node` give `exports` or `module.exports` itself a value. */
const exportWritesIn = (node: SyntaxNode): number =>
  (/^(?:module\.)?exports$/.test(node.childForFieldName('left')?.text ?? '') ? 1 : 0) +
  node.namedChildren.reduce((sum, child) => sum + exportWritesIn(child), 0);

/** A specifier of one of Node's own modules: the list of ts-path's FIND rule 7 (C-RESOLVE). */
const NODE_MODULE = new RegExp(
  `^(?:node:|(?:${`assert async_hooks buffer child_process cluster console constants crypto dgram
  diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks
  process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty
  url util v8 vm wasi worker_threads zlib`
    .split(/\s+/)
    .join('|')})(?:/|$))`,
);

/** The workspace path a relative specifier in `from` spells, less a code extension: `./lib/app`. */
function moduleKey(from: WorkspacePath, specifier: string): string {
  const parts = ['.', ...from.split('/').slice(0, -1)];
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/').replace(/\.[cm]?[jt]sx?$/, '');
}

/** Where a file's names lead, as its nodes and imports tell. */
interface FileNames {
  readonly moduleFqn: string | undefined;
  /** Each name one declaration of the module gives an object of its own, with its SYMBOL. */
  readonly owners: ReadonlyMap<string, string>;
  /** The names the file imports, declares twice or gives another value. */
  readonly unclear: ReadonlySet<string>;
  /** The SYMBOLs of those. */
  readonly rebound: readonly string[];
  readonly imports: ReadonlyMap<string, string>;
  /** The module each whole-module binding of the top level names. */
  readonly wholeModules: ReadonlyMap<string, string>;
  /** The value a variable statement of the module gives a name. */
  readonly values: ReadonlyMap<string, SyntaxNode>;
  /** The object literal that makes each variable of the module never given another value. */
  readonly literals: ReadonlyMap<string, SyntaxNode>;
}

function namesOf(
  root: SyntaxNode,
  { nodes, edges, refSites }: BuiltElements,
  fqnOf: ReadonlyMap<string, string>,
): FileNames {
  const moduleId = nodes.find((node) => node.label === 'MODULE')?.id ?? '';
  const children = new Set<string>();
  for (const { type, from, to } of edges) {
    if (type === 'DECLARES' && from.key === moduleId) children.add(to.key);
  }
  const imports = new Map<string, string>();
  const wholeModules = new Map<string, string>();
  for (const { importBinding, nodeId } of refSites) {
    if (importBinding === undefined) continue;
    const { local, module, imported } = importBinding;
    imports.set(local, module);
    const isOfModule = children.has(nodeId) || readRequiredName(local) !== undefined;
    if (imported === undefined && isOfModule) wholeModules.set(local, module);
  }
  const values = new Map<string, SyntaxNode>();
  const written = writesIn(root, new ScopePath());
  for (const name of written) wholeModules.delete(name);
  const unclear = new Set<string>([...imports.keys(), ...written]);
  const made = new Set<string>();
  const literals = new Map<string, SyntaxNode>();
  const given = new Map<string, string>();
  for (const child of root.namedChildren) {
    const statement = child.childForFieldName('declaration') ?? child;
    for (const declarator of statement.namedChildren) {
      const value = declarator.childForFieldName('value');
      const name = declarator.childForFieldName('name');
      if (name?.type !== 'identifier' || value === null) continue;
      if (values.has(name.text)) unclear.add(name.text);
      values.set(name.text, value);
      const literal = literalOf(declarator);
      if (literal !== undefined) literals.set(name.text, literal);
      const last = finalValue(value);
      if (IS_MADE.test(last.type) || isFunctionValue(last)) made.add(name.text);
      else if (last.type === 'identifier') given.set(name.text, last.text);
    }
  }
  const owners = new Map<string, string>();
  for (const node of nodes) {
    const fqn = children.has(node.id) ? fqnOf.get(node.id) : undefined;
    if (fqn === undefined) continue;
    const name = typeNameIn(fqnOf.get(moduleId) ?? '', fqn, String(node.properties['name']));
    if ((owners.get(name) ?? fqn) !== fqn) unclear.add(name);
    owners.set(name, fqn);
  }
  const rebound = [...unclear].flatMap((name) => owners.get(name) ?? []);
  for (const name of unclear) {
    owners.delete(name);
    literals.delete(name);
  }
  // `const a = b` names what b does, and `declare const a` nothing the file tells.
  for (const [name, fqn] of owners) {
    if (!fqn.endsWith('.') || fqn.endsWith('().') || made.has(name)) continue;
    const same = owners.get(given.get(name) ?? '');
    if (same === undefined) owners.delete(name);
    else owners.set(name, same);
  }
  const moduleFqn = fqnOf.get(moduleId);
  return { moduleFqn, owners, unclear, rebound, imports, wholeModules, values, literals };
}

/**
 * The SYMBOL whose members `exports` and `module.exports` hold once the module has run: the module's
 * own, or that of the name one top-level `module.exports = X` gives; absent when the file does not say.
 */
function exportsOf(
  root: SyntaxNode,
  { moduleFqn, owners, imports, values }: FileNames,
): ReadonlyMap<string, string | undefined> {
  const isModule = root.namedChildren.some((c) => /^(?:import|export)_statement$/.test(c.type));
  const isBound = ['exports', 'module'].some((n) => values.has(n) || imports.has(n));
  if (isModule || isBound) return new Map();
  const writes = exportWritesIn(root);
  if (writes === 0) {
    return new Map([
      ['exports', moduleFqn],
      ['module.exports', moduleFqn],
    ]);
  }
  const statements = root.namedChildren.filter((c) => c.type === 'expression_statement');
  const tops: readonly (readonly [string | undefined, SyntaxNode])[] = [
    ...values,
    ...statements.flatMap((s) => s.namedChildren.map((c) => [undefined, c] as const)),
  ];
  for (const [name, top] of tops) {
    const targets: string[] = [];
    let node = unwrap(top);
    while (node.type === 'assignment_expression') {
      targets.push(node.childForFieldName('left')?.text ?? '');
      node = unwrap(node.childForFieldName('right') ?? node.namedChildren[0] ?? root);
    }
    if (!targets.includes('module.exports') || exportWritesIn(top) !== writes) continue;
    const named = name ?? (node.type === 'identifier' ? node.text : undefined);
    const fqn = named === undefined ? moduleFqn : owners.get(named);
    return new Map(targets.map((target) => [target, fqn]));
  }
  return new Map();
}

interface Receiver extends Place {
  readonly isThis: boolean;
  /** The properties read between the object and the call's own name. */
  readonly through?: readonly string[];
}

/** That the call `by` copies an object onto the OBJECT `typeFqn`: another one, `type`, or a module's exports. */
interface Opened extends Pick<TypeMember, 'type' | 'module'> {
  readonly typeFqn: string;
  readonly by: string;
}

/** Names, each with where the text has every object one is written on. */
type Starts = Map<string, number[]>;
/** Where the receivers pass lists a write under each object it may be on; true when each is an OBJECT or a global. */
type Traced = ReadonlyMap<number, boolean>;

const noteAt = (starts: Starts, name: string, at: Pick<SyntaxNode, 'startIndex'>): void => {
  starts.set(name, [...(starts.get(name) ?? []), at.startIndex]);
};

/** What one walk of the file finds. */
interface Found {
  readonly writes: readonly Write[];
  /** Up to where in the text what was written on a place (`placeKey`) may be replaced. */
  readonly unstable: ReadonlyMap<string, number>;
  /** Names an object the file does not tell may have; `*` for every name. */
  readonly elsewhere: ReadonlySet<string>;
  /** The OBJECTS that hold a declared function another place holds too. */
  readonly second: ReadonlySet<string>;
  /** Whether a function of the OBJECT `fqn` is HANDED ON (handed-functions.ts). */
  readonly isHanded: (fqn: string) => boolean;
  /** Names the file writes on an object that is none of its own by name, each with where. */
  readonly onUntold: Starts;
  /** The places each `this.m()`, `O.m()` and `new X().m()` looks `m` up in, by the start of `m`. */
  readonly receivers: ReadonlyMap<string, readonly Receiver[]>;
  /** The declared function each name stored on a class's `this` is, by the name's start. */
  readonly namedAt: ReadonlyMap<number, string>;
  readonly objectAt: ReadonlyMap<number, string>;
  readonly early: ReadonlySet<string>;
  /** The COPY HELPERS, by their start. */
  readonly helpers: readonly SyntaxNode[];
  /** The OBJECTS a call takes before one that is no literal: what `by` copies if it is a COPY HELPER. */
  readonly opened: ReadonlyMap<string, Opened>;
  /** The OBJECTS that may hold a name no write of the file gives them. */
  readonly loose: ReadonlySet<string>;
  /** The names written on what may be any OBJECT of the file, each with where the text has that object. */
  readonly vague: Starts;
  /** The calls that run before any other has copied names onto their OBJECT, by the start of their name. */
  readonly beforeCopies: ReadonlySet<string>;
  readonly objects: ReadonlySet<string>;
  /** Whether an untold source may have given the OBJECT `place` another value under `name`. */
  readonly isVague: (place: Place, name: string) => boolean;
  /** What the file does with the classes it names (constructor-uses.ts). */
  readonly uses: readonly Use[];
  readonly unnamed: ReadonlyMap<number, string>;
  readonly storedAt: ReadonlyMap<number, Partial<TypeMember>>;
  readonly placed: ReadonlyMap<number, string>;
  readonly isMixed: boolean;
  readonly nestedAt: ReadonlyMap<number, string>;
}

/** What `findWrites` asks of the file's METHODs. */
interface Methods {
  /** The SYMBOL of the function declared with the name that starts there. */
  readonly named: ReadonlyMap<string, string>;
  /** The SYMBOL of the innermost function around a node, or the file's own prefix. */
  readonly around: (node: SyntaxNode) => string;
  readonly segment: (kind: SymbolDescriptorKind, name: string) => string;
  /** The SYMBOL prefix its stored functions are named under: the words of the code. */
  readonly pathOf: (place: Pick<Place, 'path' | 'under'>) => string;
}

/** What `findWrites` reads beside the file's tree. */
interface FindWritesOptions {
  readonly walked: BuiltElements;
  readonly names: FileNames;
  /** The SYMBOL of each class, by where its name starts. */
  readonly classAt: ReadonlyMap<string, string>;
  readonly aliases: ThisAliases;
  readonly methods: Methods;
  readonly isJs: boolean;
}

const placeKey = ({ fqn, isStatic }: Omit<Place, 'path'>): string => `${fqn}\n${String(isStatic)}`;
const keyOf = (place: Omit<Place, 'path'>, name: string): string => `${placeKey(place)}\n${name}`;
const isTold = ({ fqn, type }: TypeMember): boolean => fqn !== undefined || type !== undefined;

function findWrites(
  path: WorkspacePath,
  root: SyntaxNode,
  { walked, names, classAt, aliases, methods, isJs }: FindWritesOptions,
): Found {
  const scopes = new ScopePath();
  const ownKey = moduleKey(path, `./${path.split('/').at(-1) ?? ''}`);
  const exported = exportsOf(root, names);
  // Only at the start of a word: else a long word is read again from each of its letters.
  const prototypeNames = /(?<![\w$])[\w$]+(?=\.prototype\b)/g;
  const text = root.text;
  const prototypes = new Set(text.includes('.prototype') ? text.match(prototypeNames) : []);
  const writes: Write[] = [];
  const unstable = new Map<string, number>();
  const elsewhere = new Set<string>();
  const onUntold: Starts = new Map();
  const receivers = new Map<string, readonly Receiver[]>();
  /** Where a member is read as a value (loop 13 decision 596). */
  const usedAt = new Set(
    walked.refSites.flatMap(({ kind, position }) =>
      kind === 'reference' ? [pointKey(position.row, position.column)] : [],
    ),
  );
  /** The `this` of each function stored on a place, by its span or, when declared, its SYMBOL. */
  const selves = new Map<string, Place | undefined>();
  const localValues = new Map<number, SyntaxNode>();
  /** The variable each object literal is made for, by the literal's span. */
  const holders = new Map<string, SyntaxNode>();
  /** Names written on a local object the code makes. */
  const localWrites: { readonly name: string; readonly local: number }[] = [];
  /** The objects copied to each place (`placeKey`) and local variable (where it is declared). */
  const copiedTo = new Map<string | number, Set<string>>();
  /** The groups that a call other than `Object.assign` may bring together. */
  const mixed = new Set<ReadonlySet<string>>();
  /** The objects each copy brings together: a module's path (`moduleKey`) or a `placeKey`. */
  const groups = new Set<ReadonlySet<string>>();
  const namedAt = new Map<number, string>();
  /** The OBJECT each variable given another's name stands for, by its name or, in a function, where it is. */
  const sameAs = new Map<string | number, Place>();
  /** The OBJECTS local to a function, by their literal's start. */
  const locals = new Map<number, Place>();
  const objectAt = new Map(
    [...names.literals].map(([name, { startIndex }]) => [
      startIndex,
      names.owners.get(name) ?? methods.pathOf({ path: [name] }),
    ]),
  );
  const objects = new Set(objectAt.values());
  /** The objects an untold spread or computed key may have given any name. */
  const open = new Set<string>();
  const vague: Starts = new Map();
  /** The undeclared names the file gives an object that may have another name, and what it writes on any. */
  const globals = new Set<string>();
  const globalWrites: { readonly name: string; readonly object: SyntaxNode }[] = [];
  const isGlobal = (node: SyntaxNode): boolean =>
    /^(?:shorthand_property_)?identifier/.test(node.type) &&
    !isLocal(node.text) &&
    !names.imports.has(node.text) &&
    !names.values.has(node.text);
  const isUndeclared = (node: SyntaxNode): boolean =>
    isGlobal(node) && !(declaredHere ??= declaredNames(root)).has(node.text);
  /** Notes each undeclared name in `target`, given `value` or, by a loop or in a pattern, a part of it. */
  const noteGlobals = (target: SyntaxNode, value?: SyntaxNode): void => {
    if (isUndeclared(target)) {
      const isNew = value !== undefined && /^(?:new_expression|class)$/.test(value.type);
      const isOwn = value !== undefined && (isNotCallable(value) || isFunctionValue(value));
      if (!isNew && !isOwn) globals.add(target.text);
    } else if (target.type.endsWith('_pattern')) {
      for (const part of target.namedChildren) noteGlobals(part);
    }
  };
  let declaredHere: ReadonlySet<string> | undefined;
  /** The function and the statement list each OBJECT is made in. */
  const madeIn = new Map<
    string,
    { readonly list: string | undefined; readonly fn: Scope | undefined }
  >();
  /** The list the node being read is a statement of. */
  let list: string | undefined;
  const early = new Set<string>();
  const helpers: SyntaxNode[] = [];
  const opened = new Map<string, Opened>();
  const noteOpened = (one: Opened): void => {
    opened.set(JSON.stringify([one.typeFqn, one.by, one.type, one.module]), one);
  };
  const loose = new Set<string>();
  /** The calls that copy names onto each OBJECT. */
  const copiesOn = new Map<string, { readonly at: number; readonly isSure: boolean }[]>();
  /** The calls read from an OBJECT in the statement list that makes it. */
  const straight: { readonly call: string; readonly fqn: string; readonly at: number }[] = [];
  /** Spreads of an object whose later writes are not read yet. */
  const spreads: {
    readonly from: string;
    readonly place: Place;
    readonly since: number;
    readonly state: string;
  }[] = [];

  const isLocal = (name: string): boolean => scopes.binding(name) !== undefined;
  /** The one binding of a name a function or block binds, when nothing there writes the name again. */
  const boundOnce = (name: string) => {
    const scope = scopes.binding(name);
    const [binding, extra] = scope?.bindings?.get(name) ?? [];
    if (scope === undefined || extra !== undefined) return undefined;
    return (scope.writes ??= writesIn(scope.node)).has(name) ? undefined : binding;
  };
  /** The SYMBOL of the class that `name`, bound in `scope`, names; only its own body can not write it. */
  const classIn = (scope: Scope, name: string): string | undefined => {
    const [binding, extra] = scope.bindings?.get(name) ?? [];
    if (binding === undefined || extra !== undefined) return undefined;
    if (scope.kind !== 'name' && (scope.writes ??= writesIn(scope.node)).has(name))
      return undefined;
    return classAt.get(startOf(binding.nameNode));
  };
  const ownerOf = (node: SyntaxNode): string | undefined => {
    const [head = ''] = node.text.split('.');
    const scope = scopes.binding(head);
    if (scope !== undefined) return node.text === head ? classIn(scope, head) : undefined;
    return exported.get(node.text) ?? names.owners.get(node.text);
  };
  /** The `this` of each function and class member entered, by its start: what its ALIASES name. */
  const homes = new Map<number, { readonly self: Place | undefined; readonly inClass: boolean }>();
  const aliased = (node: SyntaxNode) => homes.get(homeOf(aliases, node) ?? -1);
  const placeOf = (node: SyntaxNode, self?: Place): Place | undefined => {
    if (node.type === 'this') return self;
    const home = aliased(node);
    if (home !== undefined) return home.self;
    const property = propertyOf(node);
    const isPrototype = property?.name === 'prototype';
    const owner = isPrototype ? property.object : node;
    const fqn = ownerOf(owner);
    if (fqn === undefined) return undefined;
    // What a function requires is the function's own name for it (javascript-requires.ts).
    const spelled = spelledText(owner);
    const words = spelled.split('.');
    const binding = spelled === owner.text ? undefined : boundOnce(words[0] ?? '');
    return {
      fqn,
      isStatic: !isPrototype,
      path: isPrototype ? [...words, 'prototype'] : words,
      ...(binding === undefined ? {} : { under: methods.around(binding.nameNode) }),
    };
  };
  /** The object under the property `name` of `place`. */
  const within = (place: Place, name: string): Place => ({
    ...place,
    fqn: place.fqn + methods.segment('term', name),
    path: [...place.path, name],
  });
  /** The OBJECT a variable never written again is made as, wherever it is declared. */
  const objectOf = (node: SyntaxNode): Place | undefined => {
    if (!NAME.test(node.type)) {
      const chain = /^(?:member|subscript)_expression$/.test(node.type) ? chainOf(node) : undefined;
      const outer = chain?.head.type === 'identifier' ? objectOf(chain.head) : undefined;
      if (chain === undefined || outer === undefined) return undefined;
      const place = chain.path.reduce(within, outer);
      return objects.has(place.fqn) ? place : undefined;
    }
    if (!isLocal(node.text)) {
      const fqn = objectAt.get(names.literals.get(node.text)?.startIndex ?? -1);
      if (fqn !== undefined) return { fqn, isStatic: true, path: [node.text] };
      return names.unclear.has(node.text) ? undefined : sameAs.get(node.text);
    }
    const binding = boundOnce(node.text);
    const literal = binding?.declarator && literalOf(binding.declarator);
    if (binding === undefined) return undefined;
    if (literal === undefined) return sameAs.get(binding.nameNode.startIndex);
    const known = locals.get(literal.startIndex);
    if (known !== undefined) return known;
    const under = methods.around(binding.nameNode);
    const named = (name: string): Place => ({
      fqn: methods.pathOf({ path: [name], under }),
      isStatic: true,
      path: [name],
      under,
    });
    let place = named(node.text);
    for (let k = 1; objects.has(place.fqn); k++) {
      place = named(`${node.text}~${String(k)}`);
    }
    locals.set(literal.startIndex, place);
    objectAt.set(literal.startIndex, place.fqn);
    objects.add(place.fqn);
    return place;
  };
  /** The value `raw` as a write stores it; `{}` when the file does not tell. */
  const valueOf = (raw: SyntaxNode): Partial<Write> => {
    const value = finalValue(raw);
    const made = value.type === 'new_expression' ? value.childForFieldName('constructor') : null;
    const bound = boundTo(value);
    const chain = chainOf(made ?? bound ?? value);
    if (chain === undefined || !NAME.test(chain.head.type)) {
      return isJs ? { wanted: value } : {};
    }
    const { head, path: steps } = chain;
    const through = steps.length > 0 && { path: steps };
    const source = value.startIndex;
    const object = made === null ? objectOf(head) : undefined;
    if (object !== undefined) return { told: { type: object.fqn, ...through }, source };
    const binding = boundOnce(head.text);
    const isFunction = /^(?:const-fn|function)$/.test(binding?.kind ?? '');
    const declared = isFunction
      ? methods.named.get(startOf(binding?.nameNode ?? head))
      : ownerOf(head);
    if (made === null && steps.length === 0 && declared?.endsWith('().') === true)
      return { declared, source };
    const isVariable = isLocal(head.text) || names.values.has(head.text);
    const isMade = made !== null && names.owners.has(head.text);
    if (isJs && (isVariable || isMade)) return { wanted: value };
    if (isLocal(head.text)) return {};
    // A Proxy may be a function, and may have any property. Under a cast it is what the cast says.
    if (made !== null) {
      const isUntold = steps.length > 1 || head.text === 'Proxy' || isCast(value);
      return isUntold ? {} : { told: { type: made.text } };
    }
    const isKnown = names.imports.has(head.text) || names.owners.has(head.text);
    return isKnown ? { told: { type: head.text, ...through, named: true } } : {};
  };
  /** The module a `require` call, an import or a property chain on one names. */
  const moduleOf = (node: SyntaxNode): string | undefined => {
    let head = node;
    for (let p = propertyOf(head); p !== undefined; p = propertyOf(head)) head = p.object;
    if (head.childForFieldName('function')?.text === 'require') {
      return stringText(head.childForFieldName('arguments')?.namedChildren[0] ?? null);
    }
    if (head.type !== 'identifier' || isLocal(head.text)) return undefined;
    const value = names.values.get(head.text);
    return names.imports.get(head.text) ?? (value === undefined ? undefined : moduleOf(value));
  };
  /** The module whose exports `node` is: a `require` call, or a name given the whole of one. */
  const wholeOf = (node: SyntaxNode): string | undefined => {
    if (node.type === 'identifier') {
      if (!isLocal(node.text)) return names.wholeModules.get(node.text);
      const value = localValues.get(boundOnce(node.text)?.nameNode.startIndex ?? -1);
      return value?.type === 'call_expression' ? wholeOf(value) : undefined;
    }
    const isNode = !isLocal('require') && !names.values.has('require');
    return isNode ? requireModule(node, FREE_REQUIRE) : undefined;
  };
  /** The object some file of the workspace may store functions on that `node` is: a member of a group. */
  const sharedOf = (node: SyntaxNode, self?: Place): string | undefined => {
    const module = moduleOf(node);
    if (module !== undefined) {
      if (module.startsWith('.')) return moduleKey(path, module);
      return NODE_MODULE.test(module) ? undefined : `package ${module}`;
    }
    const place = placeOf(node, self) ?? objectOf(node);
    return place === undefined ? undefined : placeKey(place);
  };
  const sharedIn = (nodes: readonly SyntaxNode[], self?: Place): readonly string[] =>
    nodes.map((node) => sharedOf(node, self)).filter((key) => key !== undefined);
  const bindingOf = (node: SyntaxNode): number | undefined =>
    scopes.binding(node.text)?.bindings?.get(node.text)?.[0]?.nameNode.startIndex;
  const unnamed = new Map<number, string>();
  const ownerOfUnnamed = ({ startIndex }: SyntaxNode): string | undefined => {
    if (isJs) unnamed.set(startIndex, `${methods.pathOf({ path: [] })}class~${unnamed.size + 1}#`);
    return unnamed.get(startIndex);
  };
  const storedAt = new Map<number, Partial<TypeMember>>();
  const placed = new Map<number, string>();
  const nestedAt = new Map<number, string>();
  /** A local variable that holds an object this code makes and is never written again. */
  const localOf = (node: SyntaxNode): number | undefined => {
    const binding = node.type === 'identifier' ? boundOnce(node.text) : undefined;
    const at = binding?.nameNode.startIndex;
    const value = at === undefined ? undefined : localValues.get(at);
    const isOwn =
      value !== undefined &&
      (value.type === 'call_expression'
        ? value.text === 'Object.create(null)'
        : IS_MADE.test(value.type) || isFunctionValue(value));
    return isOwn ? at : undefined;
  };

  /** Whether the node being read always runs after the OBJECT is made, in the same statement list. */
  const isSureOn = ({ fqn }: Place): boolean =>
    list !== undefined && madeIn.get(fqn)?.list === list;
  const functionAround = () => scopes.path.findLast(({ kind }) => kind === 'function');
  /** Changes when an untold source is written on the OBJECT `fqn`. */
  const stateOf = (fqn: string): string =>
    `${String(open.has(fqn))} ${String(unstable.get(placeKey({ fqn, isStatic: true })))}`;
  /** `write` as a copy of its object puts it on `place`. Two callees that must both copy tell nothing. */
  const copyOf = (write: Write, place: Place, by = write.by): Write =>
    write.by === undefined || write.by === by
      ? { ...write, place, by, isCopy: true }
      : { place, name: write.name, at: write.at, isCopy: true };
  /**
   * The properties `given`, one source after the other, gives `place`: an object literal's, each as its last
   * entry has it, or those of the OBJECT it names. An untold spread or computed key may replace what stands
   * before it.
   */
  const writeKeys = (
    place: Place,
    given: readonly SyntaxNode[],
    { by, isOwn = false }: { readonly by?: string | undefined; readonly isOwn?: boolean } = {},
  ): void => {
    const at = given[0]?.startIndex ?? 0;
    const isSure = isOwn || isSureOn(place);
    const keys = new Map<string, readonly Write[]>();
    for (const { name, value, fn } of given.flatMap(entriesOf)) {
      if (name !== undefined) {
        const base = { place, name, at, by, isOwn, isSure };
        if (fn !== undefined) {
          keys.set(name, [{ ...base, fn: fn.node, methodAt: fn.at }]);
          // Only a COPY HELPER is sure to put it there, so its `this` is not told.
          if (fn.node.type !== 'arrow_function' && by === undefined) {
            storeOn(spanKey(fn.node), place);
          }
        } else if (value?.type === 'object') {
          keys.set(name, [{ ...base, told: { type: writeWithin(place, name, value, isOwn) } }]);
        } else if (value !== undefined && isNotCallable(value)) {
          keys.set(name, [{ ...base, isNone: true }]);
        } else keys.set(name, [{ ...base, ...(value !== undefined && valueOf(value)) }]);
        continue;
      }
      if (value !== undefined && (HOLDS_NOTHING.test(value.type) || isFunctionValue(value)))
        continue;
      const from = value === undefined ? undefined : objectOf(value);
      if (from === undefined || open.has(from.fqn)) {
        for (const [key, before] of keys) keys.set(key, [...before, { place, name: key, at }]);
        open.add(place.fqn);
        if (!isOwn) lose(place, at);
      }
      if (from === undefined) continue;
      const state = stateOf(from.fqn);
      spreads.push({ from: from.fqn, place, since: writes.length, state });
      const lost = unstable.get(placeKey(from)) ?? 0;
      const copied = new Map<string, Write[]>();
      for (const write of writes) {
        if (write.place.fqn !== from.fqn) continue;
        const same = copied.get(write.name) ?? [];
        same.push({
          ...copyOf(write, place, by),
          at,
          isOwn: isOwn && write.isOwn === true,
          isSure: isSure && write.isSure === true,
        });
        if (write.at < lost) same.push({ place, name: write.name, at });
        copied.set(write.name, same);
        if (write.isOwn === true) keys.delete(write.name);
      }
      for (const [key, same] of copied) keys.set(key, [...(keys.get(key) ?? []), ...same]);
    }
    writes.push(...[...keys.values()].flat());
  };
  /** The object literal `value` is stored under `name` on `place`: its SYMBOL. */
  const writeWithin = (place: Place, name: string, value: SyntaxNode, isOwn = false): string => {
    const inner = within(place, name);
    objects.add(inner.fqn);
    nestedAt.set(value.startIndex, inner.fqn);
    writeKeys(inner, [value], { isOwn });
    return inner.fqn;
  };
  /** What was written on `place` before `start` may be gone; where the order is unclear, all of it. */
  const lose = (place: Place, start: number): void => {
    const at = scopes.path.length === 0 || isSureOn(place) ? start : Infinity;
    unstable.set(placeKey(place), Math.max(at, unstable.get(placeKey(place)) ?? 0));
    open.add(place.fqn);
  };
  const storeOn = (key: string, place: Place): void => {
    const before = selves.get(key) ?? place;
    const isSame =
      !selves.has(key) || (selves.get(key) !== undefined && placeKey(before) === placeKey(place));
    selves.set(key, isSame ? place : undefined);
  };

  let inClass = false;
  const noteStored = (value: SyntaxNode): void => {
    if (!isJs || isFunctionValue(value)) return;
    const { declared: fqn, told } = valueOf(value);
    const stored = fqn === undefined ? told : { fqn };
    if (stored !== undefined) storedAt.set(value.startIndex, stored);
  };
  const readTarget = (raw: SyntaxNode, self?: Place, assigned?: SyntaxNode | null): void => {
    const target = unwrap(raw);
    const property = propertyOf(target);
    if (property === undefined) {
      if (!target.type.endsWith('_pattern')) return;
      for (const c of target.namedChildren) readTarget(c.childForFieldName('value') ?? c, self);
      return;
    }
    const { object, name } = property;
    const isClassThis = object.type === 'this' ? inClass : aliased(object)?.inClass === true;
    const value = assigned === undefined || assigned === null ? undefined : finalValue(assigned);
    const place = placeOf(object, self) ?? objectOf(object);
    if (place !== undefined) placed.set(object.startIndex, place.fqn);
    const itself = placeOf(target);
    if (itself !== undefined && value?.type === 'object') writeKeys(itself, [value]);
    if (name === 'prototype' && itself !== undefined) {
      const isNew = value?.childForFieldName('function')?.text === 'Object.create';
      if (value?.type !== 'object' && !isNew) lose(itself, target.startIndex);
      return;
    }
    if (place !== undefined && value !== undefined && isFunctionValue(value)) {
      storeOn(spanKey(value), place);
    }
    if (name === undefined) {
      if (value !== undefined) noteStored(value);
      if (place !== undefined) loose.add(place.fqn);
      return;
    }
    if (value?.type === 'object' && place !== undefined && objects.has(place.fqn)) {
      const told = { type: writeWithin(place, name, value) };
      writes.push({ place, name, told, at: target.startIndex, isSure: isSureOn(place) });
    }
    if (value !== undefined && isNotCallable(value)) return;
    const named = value?.type === 'identifier' ? ownerOf(value) : undefined;
    const declared = named?.endsWith('().') === true ? named : undefined;
    const mayBeThis = isClassThis || aliases.may?.has(object.startIndex) === true;
    if (mayBeThis && value !== undefined && declared !== undefined) {
      namedAt.set(value.startIndex, declared);
    }
    const local = localOf(object);
    if (value !== undefined && !isClassThis) noteStored(value);
    if (place !== undefined) {
      const fn = value !== undefined && isFunctionValue(value) ? value : undefined;
      const isRead = fn === undefined && value !== undefined && objects.has(place.fqn);
      const held = isRead ? valueOf(value) : { declared };
      writes.push({ place, name, fn, ...held, at: target.startIndex, isSure: isSureOn(place) });
      if (local !== undefined) localWrites.push({ name, local });
      return;
    }
    if (local !== undefined) localWrites.push({ name, local });
    else if (!isGlobal(object) && !isClassThis) noteAt(onUntold, name, object);
    if (local !== undefined || isClassThis) return;
    if (isUndeclared(object)) globalWrites.push({ name, object });
    else noteAt(vague, name, object);
  };

  /** Notes that the objects `shared` are copied to `target` (a literal's own variable, if it has one). */
  const copy = (
    target: SyntaxNode,
    shared: readonly string[],
    self?: Place,
  ): ReadonlySet<string> => {
    const place = placeOf(target, self) ?? objectOf(target);
    const key = place === undefined ? bindingOf(target) : placeKey(place);
    const group = (key === undefined ? undefined : copiedTo.get(key)) ?? new Set();
    for (const one of shared) group.add(one);
    if (key !== undefined) copiedTo.set(key, group);
    groups.add(group);
    return group;
  };
  /**
   * A call that writes members of its first argument: `Object.assign` and `Object.defineProperty` as
   * ECMA-262 has them, and any other call that is also given an object functions are stored on, which
   * it may copy there (`mixin(app, proto)`).
   */
  const readCopy = (callee: string, args: readonly SyntaxNode[], self?: Place): void => {
    const [first, ...rest] = args;
    if (first === undefined || HOLDS_NOTHING.test(first.type)) return;
    const holder = holders.get(spanKey(first));
    const target = objectOf(first) === undefined && holder !== undefined ? holder : first;
    const place = placeOf(target, self) ?? objectOf(target);
    if (place !== undefined) placed.set(first.startIndex, place.fqn);
    const write = (name: string): void => {
      if (place !== undefined) writes.push({ place, name, at: first.startIndex });
      else {
        noteAt(onUntold, name, first);
        noteAt(vague, name, first);
      }
    };
    if (callee === 'Object.defineProperty' || callee === 'Object.defineProperties') {
      const name = stringText(rest[0] ?? null);
      const keys = rest[0]?.namedChildren.map((pair) => pair.childForFieldName('key')) ?? [];
      for (const key of [name, ...keys.map((k) => stringText(k) ?? k?.text)]) {
        if (key !== undefined) write(key);
      }
      return;
    }
    if (callee === 'Object.setPrototypeOf') return;
    const shared = sharedIn(rest, self);
    const isAssign = callee === 'Object.assign';
    const isRead = isAssign || shared.length > 0 || place !== undefined;
    const by = isAssign ? undefined : callee;
    const isNamed = isNamePath(callee) && !isLocal(callee.split('.')[0] ?? '');
    // A callee that no other file can read may copy too.
    if (!isAssign && (!isNamed || callee.startsWith('this.')) && place !== undefined) {
      loose.add(place.fqn);
    }
    if (isNamed && !isAssign && place !== undefined && rest.length > 0) {
      const copies = copiesOn.get(place.fqn) ?? [];
      // It runs where it stands, or later in a loop, unless a function that does not make the object holds it.
      const isSure = functionAround() === madeIn.get(place.fqn)?.fn;
      copies.push({ at: first.startIndex, isSure });
      copiesOn.set(place.fqn, copies);
    }
    // What makes an OBJECT is read with it.
    const isMaking = isAssign && target === holder && objects.has(place?.fqn ?? '');
    for (const pair of isAssign ? rest.flatMap((source) => source.namedChildren) : []) {
      noteStored(finalValue(pair.childForFieldName('value') ?? pair));
    }
    for (const source of isMaking ? [] : rest) {
      if (HOLDS_NOTHING.test(source.type) || isFunctionValue(source)) continue;
      if (
        place !== undefined &&
        (source.type === 'object'
          ? isAssign || (isNamed && rest.length === 1)
          : isAssign && objectOf(source) !== undefined)
      ) {
        writeKeys(place, [source], { by });
        continue;
      }
      if (isNamed && !isAssign && source === rest[0] && place && objects.has(place.fqn)) {
        const type = NAME.test(source.type) ? objectOf(source)?.fqn : undefined;
        const module = type === undefined ? wholeOf(source) : undefined;
        const told = {
          ...(type !== undefined && { type }),
          ...(module !== undefined && { module }),
        };
        noteOpened({ typeFqn: place.fqn, by: callee, ...told });
      } else if (source.type !== 'object' && place !== undefined && !objects.has(place.fqn)) {
        loose.add(place.fqn);
      }
      const keys = source.type === 'object' ? keysOf(source) : ['*'];
      if (isRead) keys.filter((key) => key !== '*').forEach(write);
      if (isAssign && place !== undefined && keys.includes('*')) lose(place, source.startIndex);
    }
    if (shared.length === 0) return;
    const isMade =
      first.type === 'object' || isFunctionValue(first) || localOf(target) !== undefined;
    // An object the file does not tell, which Object.assign is sure to copy to, may hold any name.
    const untold = isAssign && place === undefined && !isMade ? ['package'] : [];
    const before = holder === undefined ? sharedIn([target], self) : [];
    const group = copy(target, [...before, ...shared, ...untold], self);
    // One object alone, copied to what the file does not tell, stays as it is.
    if (!isAssign && !/^(?:Object|Reflect)\./.test(callee)) mixed.add(group);
  };
  const readCall = (node: SyntaxNode, self?: Place): void => {
    const callee = node.childForFieldName('function');
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    if (callee !== null) readCopy(callee.text, args.map(unwrap), self);
    readMember(
      callee ?? node.childForFieldName('constructor'),
      node.startIndex,
      callee === null,
      self,
    );
  };
  /** Notes what the object of the member access `read` is, read by the expression at `since`. */
  const readMember = (
    read: SyntaxNode | null,
    since: number,
    isNew: boolean,
    self?: Place,
  ): void => {
    const property = read?.childForFieldName('property') ?? null;
    const object = read?.childForFieldName('object') ?? null;
    if (property === null || object === null) return;
    const receiver = unwrap(object);
    const local = localOf(receiver);
    const given = local === undefined ? names.values.get(receiver.text) : localValues.get(local);
    const isHeld = local !== undefined || ownerOf(receiver) !== undefined;
    // `new X().m()`, and `v.m()` where v is a variable that holds one: v's own m comes first.
    const maker = receiver.type === 'identifier' && isHeld && given ? finalValue(given) : receiver;
    const made = isCast(maker) ? null : maker.childForFieldName('constructor');
    const type = made === null ? undefined : placeOf(unwrap(made));
    const places = isNew ? [] : [placeOf(receiver, self), type && { ...type, isStatic: false }];
    const isThis = receiver.type === 'this' || aliased(receiver) !== undefined;
    const chain = chainOf(receiver);
    const outer = chain?.head.type === 'identifier' ? objectOf(chain.head) : undefined;
    const first = chain?.path[0] ?? property.text;
    if (outer !== undefined && isSureOn(outer)) {
      straight.push({ call: startOf(property), fqn: outer.fqn, at: since });
    }
    const origin = outer && open.has(outer.fqn) ? madeIn.get(outer.fqn) : undefined;
    const isWritten = (write: Write): boolean =>
      write.isSure === true && write.place.fqn === outer?.fqn && write.name === first;
    if (origin !== undefined && origin.fn === functionAround() && !writes.some(isWritten)) {
      early.add(startOf(property));
      return;
    }
    receivers.set(startOf(property), [
      ...places.flatMap((place) => (place === undefined ? [] : [{ ...place, isThis }])),
      ...(outer === undefined ? [] : [{ ...outer, isThis: false, through: chain?.path ?? [] }]),
    ]);
  };
  /**
   * The `this` of the function `name` declares at the top level: what `new name()` makes when the file
   * names its prototype, else the place one statement of the top level stores it on.
   */
  const readDeclared = (fn: SyntaxNode, name: SyntaxNode | null): void => {
    const fqn = name === null ? undefined : ownerOf(name);
    if (name === null || fqn === undefined) return;
    const made = { fqn, isStatic: false, path: [name.text, 'prototype'] };
    const place = prototypes.has(name.text) ? made : selves.get(fqn);
    if (place !== undefined) selves.set(spanKey(fn), place);
  };
  for (const top of root.namedChildren.flatMap((statement) => statement.namedChildren)) {
    const fqn = ownerOf(finalValue(top));
    if (top.type !== 'assignment_expression' || fqn?.endsWith('().') !== true) continue;
    for (let node = top; node.type === 'assignment_expression';) {
      const object = propertyOf(unwrap(node.childForFieldName('left') ?? node))?.object;
      const place = object === undefined ? undefined : placeOf(object);
      if (place !== undefined) storeOn(fqn, place);
      node = unwrap(node.childForFieldName('right') ?? root);
    }
  }

  const read = (node: SyntaxNode, self?: Place): void => {
    switch (node.type) {
      case 'assignment_expression':
      case 'augmented_assignment_expression':
      case 'for_in_statement': {
        const left = node.childForFieldName('left');
        const isPlain = node.type === 'assignment_expression';
        const right = isPlain ? node.childForFieldName('right') : undefined;
        if (left !== null) readTarget(left, self, right);
        const given = node.childForFieldName('right');
        const isLoop = node.type === 'for_in_statement';
        if (left !== null)
          noteGlobals(unwrap(left), isLoop || given === null ? undefined : finalValue(given));
        const other = isPlain ? null : given;
        if (other !== null) noteStored(finalValue(other));
        break;
      }
      case 'update_expression':
        readTarget(node.childForFieldName('argument') ?? node, self);
        break;
      case 'variable_declarator': {
        const name = node.childForFieldName('name');
        const value = node.childForFieldName('value');
        if (name === null || value === null) break;
        const last = finalValue(value);
        if (isFunctionValue(last)) readDeclared(last, name);
        // `extend({}, app)` gives what it is given first; only for Object.assign is that certain.
        const given = last.childForFieldName('arguments')?.namedChildren[0] ?? last;
        const own = last.childForFieldName('function')?.text === 'Object.assign' ? given : last;
        holders.set(spanKey(given), name);
        localValues.set(name.startIndex, own);
        const literal = literalOf(node);
        if (literal !== undefined) holders.set(spanKey(literal), name);
        const same = node.childForFieldName('type') === null ? objectOf(last) : undefined;
        if (same !== undefined) sameAs.set(isLocal(name.text) ? name.startIndex : name.text, same);
        const isMade = own.type === 'object' || literal !== undefined;
        const place = isMade ? (placeOf(name) ?? objectOf(name)) : undefined;
        if (place === undefined) break;
        if (literal !== undefined) {
          madeIn.set(place.fqn, { list, fn: functionAround() });
          writeKeys(place, makingOf(node) ?? [], { isOwn: true });
        } else
          for (const key of keysOf(own))
            if (key !== '*') writes.push({ place, name: key, at: own.startIndex });
        break;
      }
      case 'object': {
        const spread = node.namedChildren.filter((child) => child.type === 'spread_element');
        const shared = sharedIn(
          spread.flatMap((child) => child.namedChildren),
          self,
        );
        if (shared.length === 0) break;
        for (const key of keysOf(node)) if (key !== '*') elsewhere.add(key);
        copy(holders.get(spanKey(node)) ?? node, shared, self);
        break;
      }
      case 'function_declaration':
        readDeclared(node, node.childForFieldName('name'));
        break;
      case 'call_expression':
      case 'new_expression':
        readCall(node, self);
        break;
      case 'member_expression':
        if (usedAt.has(startOf(node.childForFieldName('property') ?? node))) {
          readMember(node, node.startIndex, false, self);
        }
        break;
      default:
    }
  };
  const uses = constructorUsesOf(path, root, walked, {
    scopes,
    classAt,
    valueOf,
    ownerOfUnnamed,
  });
  /** The `this` around a class, by the start of each computed name in it: it runs there. */
  const around = new Map<number, { readonly self: Place | undefined; readonly inClass: boolean }>();
  const outsideOf = (node: SyntaxNode) =>
    node.type === 'computed_property_name' ? around.get(node.startIndex) : undefined;
  /** The `this` inside `node`, given the one around it. */
  const thisIn = (node: SyntaxNode, self?: Place): Place | undefined => {
    if (node.type === 'class_body') return undefined;
    if (FUNCTION.has(node.type) && node.type !== 'arrow_function') {
      return declaresThisParam(node) ? undefined : selves.get(spanKey(node));
    }
    const name = outsideOf(node);
    return name === undefined ? self : name.self;
  };
  const walk = (node: SyntaxNode, self?: Place): void => {
    if (node.type === 'ERROR') {
      uses.leave(uses.enter(node));
      return;
    }
    const outer = list;
    if (/^(?:program|statement_block)$/.test(node.type)) list = spanKey(node);
    else if (!STEP.test(node.type)) list = undefined;
    read(node, self);
    const wasInClass = inClass;
    inClass = outsideOf(node)?.inClass ?? inClass;
    const depth = scopes.enter(node);
    const used = uses.enter(node);
    if (FUNCTION.has(node.type) && isCopyHelper(node)) helpers.push(node);
    if (node.type === 'class_body') {
      for (const { startIndex } of computedNamesIn(node)) around.set(startIndex, { self, inClass });
      inClass = true;
    } else if (FUNCTION.has(node.type) && node.type !== 'arrow_function') {
      if (node.type !== 'method_definition' && node.type !== 'class_static_block') inClass = false;
    }
    const inner = thisIn(node, self);
    if (aliases.size > 0 && !homes.has(node.startIndex)) {
      homes.set(node.startIndex, { self: inner, inClass });
    }
    for (const child of node.namedChildren) walk(child, inner);
    uses.leave(used);
    scopes.path.length = depth;
    inClass = wasInClass;
    list = outer;
  };
  walk(root);
  const handedIn = () =>
    handedOn(root, onObjects, {
      scopes,
      objects,
      placeOf: (node, self?: Place) => placeOf(node, self) ?? objectOf(node),
      functionOf: (name) => valueOf(name).declared,
      thisIn,
      segment: (name) => methods.segment('term', name),
    });
  let isHanded: ((fqn: string) => boolean) | undefined;
  for (const { name, object } of globalWrites) {
    if (!globals.has(object.text)) continue;
    noteAt(vague, name, object);
    noteAt(onUntold, name, object);
  }
  for (const { from, place, since, state } of spreads) {
    for (const write of writes.slice(since)) {
      if (write.place.fqn !== from || write.isCopy !== undefined) continue;
      writes.push({ ...copyOf(write, place), isOwn: false, isSure: false });
    }
    for (const one of opened.values()) {
      if (one.typeFqn === from) noteOpened({ ...one, typeFqn: place.fqn });
    }
    if (stateOf(from) !== state) unstable.set(placeKey(place), Infinity);
    if (loose.has(from)) loose.add(place.fqn);
    // What was copied onto it came with the spread, before any copy of its own.
    if (copiesOn.has(from)) copiesOn.set(place.fqn, [{ at: 0, isSure: false }]);
  }
  const beforeCopies = straight.filter(({ fqn, at }) => {
    const copies = copiesOn.get(fqn) ?? [];
    return copies.length > 0 && copies.every((copied) => copied.isSure && at < copied.at);
  });
  const sure = new Set(
    writes.flatMap(({ place, name, isSure }) => (isSure === true ? [keyOf(place, name)] : [])),
  );
  const isVague = (place: Place, name: string): boolean =>
    objects.has(place.fqn) && open.has(place.fqn) && !sure.has(keyOf(place, name));
  for (const { name, local } of localWrites)
    if (copiedTo.has(local)) noteAt(onUntold, name, { startIndex: -1 });
  // A copy is the function its own object holds.
  const called = writes.filter(({ isNone }) => isNone !== true);
  const own = called.filter(({ isCopy }) => isCopy !== true);
  // A declared function another place holds too runs with the `this` of either.
  const second = new Set(
    own.flatMap(({ place, declared }) => {
      const self = objects.has(place.fqn) ? selves.get(declared ?? '') : undefined;
      return self === undefined || placeKey(self) === placeKey(place) ? [] : [place.fqn];
    }),
  );
  const onObjects = own.filter(({ place }) => objects.has(place.fqn));
  for (const { place, name } of own) if (copiedTo.has(placeKey(place))) elsewhere.add(name);
  for (const group of groups) {
    if (group.size < 2) continue;
    for (const key of group) {
      // What another file stores on its object is not known here, so it may hide any name of this one.
      if (key.startsWith('package')) continue;
      const isBesideModule = [...group].some(
        (other) => other !== key && /^(?:\.|package)/.test(other),
      );
      const isModule = key.startsWith('.');
      const isFilled = own.some(({ place }) => placeKey(place) === key);
      if (isBesideModule && (isModule || isFilled)) elsewhere.add(isModule ? key : ownKey);
    }
    for (const { place, name } of own) if (group.has(placeKey(place))) elsewhere.add(name);
  }
  return {
    writes: called,
    unstable,
    elsewhere,
    second,
    isHanded: (fqn) => (isHanded ??= handedIn())(fqn),
    onUntold,
    receivers,
    namedAt,
    objectAt,
    early,
    helpers,
    opened,
    loose: new Set([...open, ...loose]),
    vague,
    objects,
    beforeCopies: new Set(beforeCopies.map(({ call }) => call)),
    isVague,
    uses: uses.uses(),
    unnamed,
    storedAt,
    placed,
    isMixed: [...mixed].some(({ size }) => size > 1),
    nestedAt,
  };
}

/** An entry whose value no function of the file is. */
const UNTOLD = { kind: 'property', overwritten: true } as const;
/** A name read as a value, `{ name }` included. */
const NAME = /^(?:shorthand_property_)?identifier$/;
/** What a statement of a list always runs: its own assignment, declaration or call. */
const STEP =
  /^(?:(?:expression|export)_statement|(?:lexical|variable)_declaration|variable_declarator|(?:assignment|call|parenthesized)_expression)$/;
/** The name under which a COPY HELPER is listed. */
const COPIES = '=';
/** That an object holds no function under a name no other entry gives it. */
const CLOSED = { name: '*', static: true, ...UNTOLD, settled: true } as const;
const FREE_REQUIRE: ReadonlySet<string> = new Set(['require']);

export function assignedFunctionsOf(
  path: WorkspacePath,
  language: string,
  root: SyntaxNode,
  walked: BuiltElements,
  aliases: ThisAliases = new Map(),
): AssignedFunctions {
  const { nodes, symbols, edges, refSites } = walked;
  const fqnOf = new Map<string, string>();
  for (const { type, from, to } of edges) if (type === 'DEFINES') fqnOf.set(from.key, to.key);
  const methodAt = new Map<string, Pick<NodeElement, 'id' | 'properties'>>();
  const typeFqnAt = new Map<string, string>();
  const fields = new Set<string>();
  for (const { label, id, range, nameRange, properties } of nodes) {
    const fqn = fqnOf.get(id);
    if (label === 'METHOD' && properties['inline'] === true) {
      methodAt.set(pointKey(range.startRow, range.startColumn), { id, properties });
    } else if (label === 'TYPE_DECL' && fqn !== undefined && nameRange !== undefined) {
      typeFqnAt.set(pointKey(nameRange.startRow, nameRange.startColumn), fqn);
    } else if (label === 'MEMBER' && fqn !== undefined) fields.add(fqn);
  }
  const names = namesOf(root, walked, fqnOf);
  const classes = classesIn(root).flatMap((decl) => {
    const name = decl.childForFieldName('name');
    if (name === null) return [];
    const at = startOf(name);
    // A class with no name has no name range (class-expressions.ts).
    const typeFqn = isUnnamed(name) ? names.owners.get(name.text) : typeFqnAt.get(at);
    if (typeFqn === undefined) return [];
    typeFqnAt.set(at, typeFqn);
    return [{ decl, at, typeFqn }];
  });
  const classAt = new Map(classes.map(({ at, typeFqn }) => [at, typeFqn]));
  const classFqns = new Set(classAt.values());
  const prefix = makeSymbolFqn({ form: 'local', path, descriptors: [] });
  const segment = (kind: SymbolDescriptorKind, name: string): string =>
    makeSymbolFqn({ form: 'local', path, descriptors: [{ kind, name }] }).slice(prefix.length);
  /** The name `name` of the module, `A/v` that of a namespace (opened-scopes.ts). */
  const ownPath = (name: string): string => {
    const around = name.split('/');
    const own = around.pop() ?? '';
    return around.map((each) => segment('namespace', each)).join('') + segment('term', own);
  };
  const namedFunctions = () =>
    nodes.flatMap(({ label, id, range, nameRange }) => {
      const fqn = label === 'METHOD' ? fqnOf.get(id) : undefined;
      return fqn === undefined ? [] : [{ fqn, range, nameRange }];
    });
  const functions = namedFunctions();
  const around = (
    { startPosition: { row, column } }: SyntaxNode,
    within: typeof functions = functions,
  ): string => {
    const isBefore = (r: number, c: number): boolean => r < row || (r === row && c <= column);
    const inside = within.filter(
      ({ range: r }) => isBefore(r.startRow, r.startColumn) && !isBefore(r.endRow, r.endColumn),
    );
    return (
      inside.toSorted(
        (a, b) => b.range.startRow - a.range.startRow || b.range.startColumn - a.range.startColumn,
      )[0]?.fqn ?? prefix
    );
  };
  const methods: Methods = {
    named: new Map(
      functions.flatMap(({ fqn, nameRange: n }) =>
        n === undefined ? [] : [[pointKey(n.startRow, n.startColumn), fqn] as const],
      ),
    ),
    around,
    segment,
    pathOf: ({ path: [head, ...words], under }) => {
      const own =
        head === undefined ? '' : under === undefined ? ownPath(head) : segment('term', head);
      return (under ?? prefix) + own + words.map((name) => segment('term', name)).join('');
    },
  };
  const isJs = language === 'javascript';
  const found = findWrites(path, root, { walked, names, classAt, aliases, methods, isJs });
  const { writes, unstable, elsewhere, second, isHanded, onUntold, receivers, namedAt } = found;
  const taken = new Set(fqnOf.values());
  const named: SymbolElement[] = [...symbols];
  const defines: EdgeElement[] = [...edges];
  /** Gives `method` the SYMBOL `field`, or one of its own: `owner`'s member `name`. */
  const define = (
    method: Pick<NodeElement, 'id' | 'properties'> | undefined,
    owner: string,
    kind: 'function' | 'method',
    name = String(method?.properties['name']),
    field?: string,
  ): void => {
    if (method === undefined || fqnOf.has(method.id)) return;
    let fqn = field ?? owner + segment('method', name);
    if (field === undefined) {
      for (let k = 1; taken.has(fqn); k++) fqn = owner + segment('method', `${name}~${String(k)}`);
      taken.add(fqn);
      named.push({ fqn, origin: 'local', language, properties: { kind } });
    }
    fqnOf.set(method.id, fqn);
    defines.push({
      type: 'DEFINES',
      from: { by: 'id', label: 'METHOD', key: method.id },
      to: { by: 'fqn', label: 'SYMBOL', key: fqn },
      properties: {},
    });
  };
  // The last target of a chain (`a.p = b.q = function`) names the METHOD, and so the SYMBOL.
  const stored = new Map<string, Write & { readonly fn: SyntaxNode }>();
  for (const write of writes) {
    const { fn } = write;
    if (fn !== undefined && write.isCopy !== true) stored.set(spanKey(fn), { ...write, fn });
  }
  for (const { fn, place, methodAt: at } of stored.values()) {
    const isMember = place.fqn.endsWith('#');
    const owner = isMember ? place.fqn : methods.pathOf(place);
    const kind = isMember || !place.isStatic ? 'method' : 'function';
    define(methodAt.get(startOf(at ?? fn)), owner, kind);
  }
  const { entries: exported, isClosed } = isJs
    ? commonJsExportsOf(root, {
        wholeModules: names.wholeModules,
        symbolOf: (node, spelled) => {
          const method = methodAt.get(startOf(node));
          const owner = spelled.slice(0, -1).map((name) => segment('term', name));
          define(method, prefix + owner.join(''), 'function', spelled.at(-1));
          return fqnOf.get(method?.id ?? '');
        },
      })
    : { entries: [], isClosed: false };
  // What a class stores on `this`: a field the class declares keeps its one SYMBOL.
  const functionAt = new Map(namedAt);
  const classHeld = new Set<string>();
  for (const { decl, typeFqn } of classes) {
    const ownWrites = thisWritesOf(decl, aliases);
    for (const isStatic of [false, true]) {
      const under = isStatic ? ownWrites.static : ownWrites.instance;
      for (const [written, list] of under) {
        if (!isStatic) classHeld.add(`${placeKey({ fqn: typeFqn, isStatic })}\n${written}`);
        for (const { value } of list) {
          if (value === undefined || !isFunctionValue(value)) continue;
          const method = methodAt.get(startOf(value));
          const spelled = String(method?.properties['name']);
          const name = under.has(spelled) ? spelled : written;
          const field = typeFqn + segment('term', name);
          const isField = fields.has(field) && declaresField(decl, name, isStatic);
          define(method, typeFqn, 'method', name, isField ? field : undefined);
          const fqn = method === undefined ? undefined : fqnOf.get(method.id);
          if (fqn !== undefined) functionAt.set(value.startIndex, fqn);
        }
      }
    }
  }

  const spell = ({ path: words, under, near }: Spelled): string =>
    methods.pathOf({ path: words, under: under ?? (near === undefined ? prefix : around(near)) });
  /** What each name of a place may hold, and the node that tells it when only another pass can read it. */
  const held = new Map<
    string,
    Map<string, { member: TypeMember; node?: SyntaxNode; isVague?: boolean }>
  >();
  const used = new Set(writes.map(({ place }) => place.fqn));
  for (const { place, name, fn, declared, at, told, wanted: node, by, ...write } of writes) {
    // An object with no function to call says nothing.
    if (told?.type?.endsWith('.') === true && !used.has(told.type)) continue;
    const values = held.get(keyOf(place, name)) ?? new Map();
    held.set(keyOf(place, name), values);
    const base: TypeMember = { typeFqn: place.fqn, name, kind: 'method', static: place.isStatic };
    const method = fn === undefined ? undefined : methodAt.get(startOf(write.methodAt ?? fn));
    const fqn = fn === undefined ? declared : fqnOf.get(method?.id ?? '');
    const value = fqn === undefined ? { ...UNTOLD, ...told } : { fqn };
    const member = { ...base, ...value, ...(by !== undefined && { by }) };
    values.set(JSON.stringify([value, by, node?.startIndex]), { member, ...(node && { node }) });
    if (at < (unstable.get(placeKey(place)) ?? 0) || found.isVague(place, name))
      values.set('', { member: { ...base, ...UNTOLD } });
    if (found.objects.has(place.fqn) && found.vague.has(name))
      values.set('*', { member: { ...base, ...UNTOLD }, isVague: true });
  }
  /** The names of each object that only UNKNOWN writes give it. */
  const silent = new Map<string, Set<string>>();
  for (const [key, values] of held) {
    const isSilent = [...values.values()].every(({ member, node }) => !isTold(member) && !node);
    const [typeFqn = '', , name = ''] = key.split('\n');
    if (!isSilent || typeFqn.endsWith('#')) continue;
    held.delete(key);
    silent.set(typeFqn, (silent.get(typeFqn) ?? new Set()).add(name));
  }
  const members: TypeMember[] = [...found.opened.values()].map((opened) => ({
    ...opened,
    name: '*',
    static: true,
    ...UNTOLD,
  }));
  // What a copy may read must also say which names it does not have.
  const copied = [...found.opened.values()].flatMap(({ typeFqn, type, module }) =>
    type === undefined && module === undefined ? [] : [typeFqn, type ?? typeFqn],
  );
  const whole = exported.flatMap(({ name, local = '' }) => {
    const owner = name === 'export=' ? names.owners.get(local) : undefined;
    return names.literals.has(local) || owner?.endsWith('().') === true ? (owner ?? []) : [];
  });
  for (const typeFqn of new Set([...copied, ...whole, ...(isClosed ? [prefix] : [])])) {
    const listed = typeFqn === prefix ? exported.map(({ name }) => name) : [];
    const unknown = typeFqn === prefix ? [] : found.vague.keys();
    for (const name of new Set([...unknown, ...(silent.get(typeFqn) ?? [])])) {
      const isHeld = held.has(keyOf({ fqn: typeFqn, isStatic: true }, name));
      if (!isHeld && !listed.includes(name))
        members.push({ typeFqn, name, static: true, ...UNTOLD });
    }
    if (!found.loose.has(typeFqn)) members.push({ typeFqn, ...CLOSED });
  }
  const functionsNow = found.helpers.length === 0 ? [] : namedFunctions();
  for (const helper of found.helpers) {
    const typeFqn = around(helper.childForFieldName('body') ?? helper, functionsNow);
    if (typeFqn !== prefix) members.push({ typeFqn, name: COPIES, static: true, ...UNTOLD });
  }
  // A class whose name the file gives another value is not what an import of that name reads.
  for (const typeFqn of names.rebound) {
    if (classFqns.has(typeFqn)) {
      members.push({ typeFqn, name: '*', kind: 'property', static: true, overwritten: true });
    }
  }

  const sites = refSites.map((given) => {
    const at = pointKey(given.position.row, given.position.column);
    const isRead = given.kind === 'call' || given.kind === 'reference';
    const isBefore = isRead && found.beforeCopies.has(at);
    const site = isBefore ? { ...given, beforeCopies: true as const } : given;
    const name = site.nameParts.at(-1) ?? '';
    const { receiverType: _type, receiverPath: _path, ...untyped } = site;
    const place = (isRead ? receivers.get(at) : undefined)?.find(
      (p) =>
        (p.through !== undefined && held.has(keyOf(p, p.through[0] ?? name))) ||
        p.isThis ||
        // `C.m()` is read on the class itself, whatever it holds (BMO-269, decision 522).
        (p.isStatic && classFqns.has(p.fqn)) ||
        held.has(keyOf(p, name)) ||
        classHeld.has(keyOf(p, name)),
    );
    if (place === undefined) return site;
    if (place.through !== undefined && place.through.length > 0) {
      return { ...untyped, receiverType: place.fqn, receiverPath: place.through };
    }
    const isStatic = place.isStatic ? { receiverStatic: true as const } : {};
    return { ...untyped, receiverObject: place.fqn, ...isStatic };
  });
  const heldMembers = function* (heldAt: HeldAt, traced: Traced): Generator<TypeMember> {
    const isListed = (name: string): boolean =>
      found.vague.get(name)?.every((at) => traced.has(at)) === true;
    /** The objects that hold a function read from another, which runs with their `this` too. */
    const takers = new Set<string>();
    for (const values of held.values()) {
      const all = [...values.values()].flatMap(({ member, node, isVague }) => {
        if (isVague === true && isListed(member.name)) return [];
        const told = node === undefined ? [{}] : (heldAt.get(spanKey(node)) ?? [{}]);
        return told.map((value) => ({ ...member, ...value }));
      });
      for (const { typeFqn, path: read } of all) if (read !== undefined) takers.add(typeFqn);
      const unknown = all.find((member) => !isTold(member));
      if (unknown === undefined) yield* all;
      // A name no function of the file is stored under says something only beside a class's own member.
      else if (all.some(isTold) || unknown.typeFqn.endsWith('#')) {
        const { by: _by, ...member } = unknown;
        yield member;
      }
    }
    yield* members;
    for (const { member, node } of found.uses) {
      const told = node === undefined ? [{}] : (heldAt.get(spanKey(node)) ?? [{}]);
      for (const value of told) yield { ...member, ...value };
    }
    const beside = new Map<string, Set<string>>();
    for (const { place, name, isCopy } of writes) {
      const isSecond = isCopy !== true && second.has(place.fqn);
      if (!takers.has(place.fqn) && !isSecond) continue;
      beside.set(name, (beside.get(name) ?? new Set()).add(place.fqn));
    }
    // What is written on an object of a class, a function or an array is there for a `this` that no name reads.
    const untold = new Set(
      [...onUntold].flatMap(([name, starts]) =>
        starts.every((at) => traced.get(at) === true) ? [] : [name],
      ),
    );
    for (const name of [...new Set([...elsewhere, ...untold, ...beside.keys()])].toSorted()) {
      const member = { typeFqn: '*', name, static: false, ...UNTOLD } as const;
      const isElsewhere = elsewhere.has(name) || untold.has(name);
      const [type, other] = isElsewhere ? [] : (beside.get(name) ?? []);
      const isOne = type !== undefined && other === undefined && !isHanded(type);
      // Or for one that javascript-receivers.ts tells, where it lists each object the name is written on.
      const isTraced = !untold.has(name) || onUntold.get(name)?.every((at) => traced.has(at));
      yield isTraced !== true ? member : { ...member, certain: true, ...(isOne && { type }) };
    }
  };
  return {
    built: {
      ...walked,
      // `symbolOf` adds to both.
      symbols: named,
      edges: defines,
      refSites: sites,
    },
    membersOf: (heldAt, told) => [...heldMembers(heldAt, told)],
    typeFqnAt,
    functionAt,
    exports: exported,
    objectAt: found.objectAt,
    early: found.early,
    unnamed: found.unnamed,
    storedAt: found.storedAt,
    placed: found.placed,
    isMixed: found.isMixed,
    nestedAt: found.nestedAt,
    named: methods.named,
    imports: names.imports,
    spell,
    symbolOf: (fn, words) => {
      const method = methodAt.get(startOf(fn));
      define(method, spell(words), 'function');
      return method && fqnOf.get(method.id);
    },
    wanted: [
      ...[...held.values()].flatMap((values) => [...values.values()]),
      ...found.uses,
    ].flatMap(({ node }) => node ?? []),
  };
}
