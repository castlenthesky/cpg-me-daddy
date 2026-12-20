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
//   'm', ..)`, a key of `Object.defineProperties(P, {..})`, and a key of an object literal that P's
//   variable, `O.prototype` or `module.exports` is given, or that a call takes beside P, its first
//   argument.
// `O.prototype = V` (V no literal and no `Object.create(..)`) and `Object.assign(P, V)` (V no literal) may
// take away or replace what P held: every name written earlier in the text is UNKNOWN as well, and every
// name at all when the statement is in a block or a function. `P[k] = V`, a spread and a computed key are
// not read (decision 514g), nor is what any other call does with an object it is given. `Object.assign` on
// a class's prototype does not touch the methods the class only declares (a limit, as `Object.assign(this,
// ..)` is).
//
// SYMBOLS. A stored function's METHOD DEFINES a SYMBOL named by the path the code spells, the last target
// of a chain deciding it: `app.use().`, `View.prototype.render().`, `exports.parse().`; for a class C the
// class member `C#m().`. `this` is spelled as its place. A name already taken gets `m~1`: a call may run
// either function, so each has its own SYMBOL, where a repeated declaration shares one (I7). A function
// a CommonJS file exports with no SYMBOL yet gets one so too (commonjs-exports.ts). The kind is
// `function` on an object or the module, `method` on a prototype or a class.
//
// MEMBERS (`ExtractedFile.typeMembers`). Per place and name, in order of first write: one `method` entry
// per function m may hold, each with its `fqn`; with an UNKNOWN write, one `property` entry with
// `overwritten` and no `fqn` (left out when no function is stored under m and the owner is no class). A
// class of the top level whose name the file gives another value has the entry `*`, for its importers.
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
//   class declares.

import { makeSymbolFqn, type SymbolDescriptorKind, type WorkspacePath } from '@cpg/model';
import {
  classesIn,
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
import type { BuiltElements } from './builder';
import { commonJsExportsOf } from './commonjs-exports';
import type {
  EdgeElement,
  ModuleExport,
  NodeElement,
  SymbolElement,
  SyntaxNode,
  ThisAliases,
  TypeMember,
} from './contract';
import { FUNCTION, type Scope, ScopePath, spanKey, writesIn } from './local-functions';
import { declaresThisParam } from './typescript-receivers';

/** What an expression stands for: the SYMBOL its members hang on, and how the code spells it. */
interface Place {
  readonly fqn: string;
  /** The object itself (`O`); false for its prototype (`X.prototype`, an instance's `this`). */
  readonly isStatic: boolean;
  readonly path: readonly string[];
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
}

export interface AssignedFunctions {
  /** The file's elements with the SYMBOLs, the DEFINES edges and the sites' `receiverObject` added. */
  readonly built: BuiltElements;
  readonly members: readonly TypeMember[];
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
  /** The SYMBOLs of the names the file gives another value. */
  readonly rebound: readonly string[];
  readonly imports: ReadonlyMap<string, string>;
  /** The module each whole-module binding of the top level names. */
  readonly wholeModules: ReadonlyMap<string, string>;
  /** The value a variable statement of the module gives a name. */
  readonly values: ReadonlyMap<string, SyntaxNode>;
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
    if (imported === undefined && children.has(nodeId)) wholeModules.set(local, module);
  }
  const values = new Map<string, SyntaxNode>();
  const unclear = new Set<string>([...imports.keys(), ...writesIn(root, new ScopePath())]);
  const made = new Set<string>();
  const given = new Map<string, string>();
  for (const child of root.namedChildren) {
    const statement = child.childForFieldName('declaration') ?? child;
    for (const declarator of statement.namedChildren) {
      const value = declarator.childForFieldName('value');
      const name = declarator.childForFieldName('name');
      if (name?.type !== 'identifier' || value === null) continue;
      values.set(name.text, value);
      const last = finalValue(value);
      if (IS_MADE.test(last.type) || isFunctionValue(last)) made.add(name.text);
      else if (last.type === 'identifier') given.set(name.text, last.text);
    }
  }
  const owners = new Map<string, string>();
  for (const node of nodes) {
    const fqn = children.has(node.id) ? fqnOf.get(node.id) : undefined;
    if (fqn === undefined) continue;
    const name = String(node.properties['name']);
    if ((owners.get(name) ?? fqn) !== fqn) unclear.add(name);
    owners.set(name, fqn);
  }
  const rebound = [...unclear].flatMap((name) => owners.get(name) ?? []);
  for (const name of unclear) owners.delete(name);
  // `const a = b` names what b does, and `declare const a` nothing the file tells.
  for (const [name, fqn] of owners) {
    if (!fqn.endsWith('.') || fqn.endsWith('().') || made.has(name)) continue;
    const same = owners.get(given.get(name) ?? '');
    if (same === undefined) owners.delete(name);
    else owners.set(name, same);
  }
  return { moduleFqn: fqnOf.get(moduleId), owners, rebound, imports, wholeModules, values };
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
}

/** What one walk of the file finds. */
interface Found {
  readonly writes: readonly Write[];
  /** Up to where in the text what was written on a place (`placeKey`) may be replaced. */
  readonly unstable: ReadonlyMap<string, number>;
  /** Names written on an object the file does not tell; `*` for every name. */
  readonly elsewhere: ReadonlySet<string>;
  /** The places each `this.m()`, `O.m()` and `new X().m()` looks `m` up in, by the start of `m`. */
  readonly receivers: ReadonlyMap<string, readonly Receiver[]>;
  /** The declared function each name stored on a class's `this` is, by the name's start. */
  readonly namedAt: ReadonlyMap<number, string>;
}

const placeKey = ({ fqn, isStatic }: Omit<Place, 'path'>): string => `${fqn}\n${String(isStatic)}`;

function findWrites(
  path: WorkspacePath,
  root: SyntaxNode,
  names: FileNames,
  classAt: ReadonlyMap<string, string>,
  aliases: ThisAliases,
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
  const receivers = new Map<string, readonly Receiver[]>();
  /** The `this` of each function stored on a place, by its span or, when declared, its SYMBOL. */
  const selves = new Map<string, Place | undefined>();
  const localValues = new Map<number, SyntaxNode>();
  /** The variable each object literal is made for, by the literal's span. */
  const holders = new Map<string, SyntaxNode>();
  /** Names written on a local object the code makes. */
  const localWrites: { readonly name: string; readonly local: number }[] = [];
  /** The objects copied to each place (`placeKey`) and local variable (where it is declared). */
  const copiedTo = new Map<string | number, Set<string>>();
  /** The objects each copy brings together: a module's path (`moduleKey`) or a `placeKey`. */
  const groups = new Set<ReadonlySet<string>>();
  const namedAt = new Map<number, string>();

  const isLocal = (name: string): boolean => scopes.binding(name) !== undefined;
  /** The SYMBOL of the class that `name`, bound in `scope`, names; only its own body can not write it. */
  const classIn = (scope: Scope, name: string): string | undefined => {
    const [binding, extra] = scope.bindings?.get(name) ?? [];
    if (binding?.kind !== 'class' || extra !== undefined) return undefined;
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
    const fqn = ownerOf(isPrototype ? property.object : node);
    return fqn === undefined
      ? undefined
      : {
          fqn,
          isStatic: !isPrototype,
          path: isPrototype
            ? [...property.object.text.split('.'), 'prototype']
            : node.text.split('.'),
        };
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
  /** The object some file of the workspace may store functions on that `node` is: a member of a group. */
  const sharedOf = (node: SyntaxNode, self?: Place): string | undefined => {
    const module = moduleOf(node);
    if (module !== undefined) {
      if (module.startsWith('.')) return moduleKey(path, module);
      return NODE_MODULE.test(module) ? undefined : `package ${module}`;
    }
    const place = placeOf(node, self);
    return place === undefined ? undefined : placeKey(place);
  };
  const sharedIn = (nodes: readonly SyntaxNode[], self?: Place): readonly string[] =>
    nodes.map((node) => sharedOf(node, self)).filter((key) => key !== undefined);
  const bindingOf = (node: SyntaxNode): number | undefined =>
    scopes.binding(node.text)?.bindings?.get(node.text)?.[0]?.nameNode.startIndex;
  /** A local variable that holds an object this code makes and is never written again. */
  const localOf = (node: SyntaxNode): number | undefined => {
    const scope = node.type === 'identifier' ? scopes.binding(node.text) : undefined;
    const [binding, extra] = scope?.bindings?.get(node.text) ?? [];
    if (scope === undefined || binding === undefined || extra !== undefined) return undefined;
    scope.writes ??= writesIn(scope.node);
    const at = binding.nameNode.startIndex;
    const value = localValues.get(at);
    const isOwn =
      value !== undefined &&
      value.type !== 'call_expression' &&
      (IS_MADE.test(value.type) || isFunctionValue(value));
    return isOwn && !scope.writes.has(node.text) ? at : undefined;
  };

  const writeKeys = (place: Place, literal: SyntaxNode): void => {
    for (const name of keysOf(literal)) {
      if (name !== '*') writes.push({ place, name, at: literal.startIndex });
    }
  };
  /** What `place` held before `node` runs may be gone; where that is unclear, all it ever holds. */
  const lose = (place: Place, node: SyntaxNode): void => {
    const at = scopes.path.length === 0 ? node.startIndex : Infinity;
    unstable.set(placeKey(place), Math.max(at, unstable.get(placeKey(place)) ?? 0));
  };
  const storeOn = (key: string, place: Place): void => {
    const before = selves.get(key) ?? place;
    const isSame =
      !selves.has(key) || (selves.get(key) !== undefined && placeKey(before) === placeKey(place));
    selves.set(key, isSame ? place : undefined);
  };

  let inClass = false;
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
    const place = placeOf(object, self);
    const itself = placeOf(target);
    if (itself !== undefined && value?.type === 'object') writeKeys(itself, value);
    if (name === 'prototype' && itself !== undefined) {
      const isNew = value?.childForFieldName('function')?.text === 'Object.create';
      if (value?.type !== 'object' && !isNew) lose(itself, target);
      return;
    }
    if (place !== undefined && value !== undefined && isFunctionValue(value)) {
      storeOn(spanKey(value), place);
    }
    if (name === undefined || (value !== undefined && isNotCallable(value))) return;
    const named = value?.type === 'identifier' ? ownerOf(value) : undefined;
    const declared = named?.endsWith('().') === true ? named : undefined;
    if (isClassThis && value !== undefined && declared !== undefined) {
      namedAt.set(value.startIndex, declared);
    }
    if (place !== undefined) {
      const fn = value !== undefined && isFunctionValue(value) ? value : undefined;
      writes.push({ place, name, fn, declared, at: target.startIndex });
      return;
    }
    const local = localOf(object);
    const isGlobal =
      object.type === 'identifier' &&
      !isLocal(object.text) &&
      !names.imports.has(object.text) &&
      !names.values.has(object.text);
    if (local !== undefined) localWrites.push({ name, local });
    else if (!isGlobal && !isClassThis) elsewhere.add(name);
  };

  /** Notes that the objects `shared` are copied to `target` (a literal's own variable, if it has one). */
  const copy = (target: SyntaxNode, shared: readonly string[], self?: Place): void => {
    const place = placeOf(target, self);
    const key = place === undefined ? bindingOf(target) : placeKey(place);
    const group = (key === undefined ? undefined : copiedTo.get(key)) ?? new Set();
    for (const one of shared) group.add(one);
    if (key !== undefined) copiedTo.set(key, group);
    groups.add(group);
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
    const target = holder ?? first;
    const place = placeOf(target, self);
    const write = (name: string): void => {
      if (place !== undefined) writes.push({ place, name, at: first.startIndex });
      else elsewhere.add(name);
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
    for (const source of rest) {
      if (HOLDS_NOTHING.test(source.type) || isFunctionValue(source)) continue;
      const keys = source.type === 'object' ? keysOf(source) : ['*'];
      if (isRead) keys.filter((key) => key !== '*').forEach(write);
      if (isAssign && place !== undefined && keys.includes('*')) lose(place, first);
    }
    if (shared.length === 0) return;
    const isMade =
      first.type === 'object' || isFunctionValue(first) || localOf(target) !== undefined;
    // An object the file does not tell, which Object.assign is sure to copy to, may hold any name.
    const untold = isAssign && place === undefined && !isMade ? ['package'] : [];
    const before = holder === undefined ? sharedIn([target], self) : [];
    copy(target, [...before, ...shared, ...untold], self);
  };
  const readCall = (node: SyntaxNode, self?: Place): void => {
    const callee = node.childForFieldName('function');
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    readCopy(callee?.text ?? '', args.map(unwrap), self);
    const property = callee?.childForFieldName('property') ?? null;
    const object = callee?.childForFieldName('object') ?? null;
    if (property === null || object === null) return;
    const receiver = unwrap(object);
    const local = localOf(receiver);
    const given = local === undefined ? names.values.get(receiver.text) : localValues.get(local);
    const isHeld = local !== undefined || ownerOf(receiver) !== undefined;
    // `new X().m()`, and `v.m()` where v is a variable that holds one: v's own m comes first.
    const maker = receiver.type === 'identifier' && isHeld && given ? finalValue(given) : receiver;
    const made = maker.childForFieldName('constructor');
    const type = made === null ? undefined : placeOf(unwrap(made));
    const places = [placeOf(receiver, self), type && { ...type, isStatic: false }];
    const isThis = receiver.type === 'this' || aliased(receiver) !== undefined;
    receivers.set(
      startOf(property),
      places.flatMap((place) => (place === undefined ? [] : [{ ...place, isThis }])),
    );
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
        const place = own.type === 'object' ? placeOf(name) : undefined;
        if (place !== undefined) writeKeys(place, own);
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
        readCall(node, self);
        break;
      default:
    }
  };
  const walk = (node: SyntaxNode, self?: Place): void => {
    if (node.type === 'ERROR') return;
    read(node, self);
    const wasInClass = inClass;
    const depth = scopes.enter(node);
    let inner = self;
    if (node.type === 'class_body') {
      inner = undefined;
      inClass = true;
    } else if (FUNCTION.has(node.type) && node.type !== 'arrow_function') {
      inner = declaresThisParam(node) ? undefined : selves.get(spanKey(node));
      if (node.type !== 'method_definition' && node.type !== 'class_static_block') inClass = false;
    }
    if (aliases.size > 0 && !homes.has(node.startIndex)) {
      homes.set(node.startIndex, { self: inner, inClass });
    }
    for (const child of node.namedChildren) walk(child, inner);
    scopes.path.length = depth;
    inClass = wasInClass;
  };
  walk(root);
  for (const { name, local } of localWrites) if (copiedTo.has(local)) elsewhere.add(name);
  for (const { place, name } of writes) if (copiedTo.has(placeKey(place))) elsewhere.add(name);
  for (const group of groups) {
    if (group.size < 2) continue;
    for (const key of group) {
      // What another file stores on its object is not known here, so it may hide any name of this one.
      if (key.startsWith('package')) continue;
      const isBesideModule = [...group].some(
        (other) => other !== key && /^(?:\.|package)/.test(other),
      );
      if (isBesideModule) elsewhere.add(key.startsWith('.') ? key : ownKey);
    }
    for (const { place, name } of writes) if (group.has(placeKey(place))) elsewhere.add(name);
  }
  return { writes, unstable, elsewhere, receivers, namedAt };
}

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
    const typeFqn = name === null ? undefined : typeFqnAt.get(startOf(name));
    return name === null || typeFqn === undefined ? [] : [{ decl, at: startOf(name), typeFqn }];
  });
  const classAt = new Map(classes.map(({ at, typeFqn }) => [at, typeFqn]));
  const classFqns = new Set(classAt.values());
  const found = findWrites(path, root, names, classAt, aliases);
  const { writes, unstable, elsewhere, receivers, namedAt } = found;

  const prefix = makeSymbolFqn({ form: 'local', path, descriptors: [] });
  const segment = (kind: SymbolDescriptorKind, name: string): string =>
    makeSymbolFqn({ form: 'local', path, descriptors: [{ kind, name }] }).slice(prefix.length);
  const taken = new Set(fqnOf.values());
  const named: SymbolElement[] = [];
  const defines: EdgeElement[] = [];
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
  const stored = new Map<string, { readonly fn: SyntaxNode; readonly place: Place }>();
  for (const { place, fn } of writes) {
    if (fn !== undefined) stored.set(spanKey(fn), { fn, place });
  }
  for (const { fn, place } of stored.values()) {
    const isMember = place.fqn.endsWith('#');
    const owner = isMember
      ? place.fqn
      : prefix + place.path.map((name) => segment('term', name)).join('');
    define(methodAt.get(startOf(fn)), owner, isMember || !place.isStatic ? 'method' : 'function');
  }
  const exported =
    language === 'javascript'
      ? commonJsExportsOf(root, {
          wholeModules: names.wholeModules,
          symbolOf: (node, spelled) => {
            const method = methodAt.get(startOf(node));
            const owner = spelled.slice(0, -1).map((name) => segment('term', name));
            define(method, prefix + owner.join(''), 'function', spelled.at(-1));
            return fqnOf.get(method?.id ?? '');
          },
        })
      : [];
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

  const held = new Map<string, { base: TypeMember; fqns: Set<string | undefined> }>();
  const keyOf = (place: Omit<Place, 'path'>, name: string): string => `${placeKey(place)}\n${name}`;
  for (const { place, name, fn, declared, at } of writes) {
    const key = keyOf(place, name);
    const base: TypeMember = { typeFqn: place.fqn, name, kind: 'method', static: place.isStatic };
    const entry = held.get(key) ?? { base, fqns: new Set() };
    held.set(key, entry);
    const fqn = fn === undefined ? declared : fqnOf.get(methodAt.get(startOf(fn))?.id ?? '');
    entry.fqns.add(fqn);
    if (at < (unstable.get(placeKey(place)) ?? 0)) entry.fqns.add(undefined);
  }
  const members: TypeMember[] = [];
  for (const [key, { base, fqns }] of held) {
    const isUnknown = fqns.has(undefined);
    // A name no function of the file is stored under says something only beside a class's own member.
    if (isUnknown && fqns.size === 1) {
      held.delete(key);
      if (!base.typeFqn.endsWith('#')) continue;
    }
    if (isUnknown) members.push({ ...base, kind: 'property', overwritten: true });
    else for (const fqn of fqns) members.push({ ...base, ...(fqn !== undefined && { fqn }) });
  }
  // A class whose name the file gives another value is not what an import of that name reads.
  for (const typeFqn of names.rebound) {
    if (classFqns.has(typeFqn)) {
      members.push({ typeFqn, name: '*', kind: 'property', static: true, overwritten: true });
    }
  }
  for (const name of [...elsewhere].toSorted()) {
    members.push({ typeFqn: '*', name, kind: 'property', static: false, overwritten: true });
  }

  const sites = refSites.map((site) => {
    const at = pointKey(site.position.row, site.position.column);
    const name = site.nameParts.at(-1) ?? '';
    const { receiverType: _type, receiverPath: _path, ...untyped } = site;
    const place = (site.kind === 'call' ? receivers.get(at) : undefined)?.find(
      (p) =>
        p.isThis ||
        // `C.m()` is read on the class itself, whatever it holds (BMO-269, decision 522).
        (p.isStatic && classFqns.has(p.fqn)) ||
        held.has(keyOf(p, name)) ||
        classHeld.has(keyOf(p, name)),
    );
    if (place === undefined) return site;
    const isStatic = place.isStatic ? { receiverStatic: true as const } : {};
    return { ...untyped, receiverObject: place.fqn, ...isStatic };
  });
  return {
    built: {
      ...walked,
      symbols: [...symbols, ...named],
      edges: [...edges, ...defines],
      refSites: sites,
    },
    members,
    typeFqnAt,
    functionAt,
    exports: exported,
  };
}
