// REAL (BMO-267, controller decision 518; JavaScript): what a CommonJS file exports, the entries of its
// ModuleExports (C-EXTRACT's ModuleExport), read from the syntax tree alone. Node gives an importer what
// `module.exports` holds once the file has run (nodejs.org/api/modules.html, "module.exports").
//
// FILES. One with no import or export statement directly under the program, whose top level binds
// neither `module` nor `exports`. Where a nearer scope binds one of the two, it is another object.
//
// WRITES, in source order, through parentheses and chains (`exports = module.exports = V`):
// - `module.exports = V` writes `export=`, and each key of V when V is an object literal;
// - `exports.N = V`, `module.exports.N = V`, and N quoted, write N. A write through `exports` counts only
//   while `exports` is the object the module exports: not after a `module.exports = V` that always runs,
//   unless its chain assigns both;
// - `exports = V` alone gives the variable another object at a time not followed here: every name
//   written through `exports` is unknown.
// What `exports[k] = V` (as decision 514g), `Object.assign`, `Object.defineProperty` or any other call
// stores there is not read.
//
// WHICH COUNT. A write the file always runs replaces the earlier ones under its name, and one of
// `module.exports` those under every name, except a write in a function, which may run at any time. A
// write in a branch, after a statement that may return, or in a function is one more value the name may
// hold. A function called where it is written runs there (`(function () {..})()`, `.call(..)`; an async
// one may wait, and a generator's call runs nothing). A spread or a computed key of a literal may give
// any key before it another value.
//
// VALUES (the last of a chain): a function or method written there is its SYMBOL, given one named by the
// path the code spells (`module.exports().`, `exports.p().`) when it has none; a module-level name that
// nothing assigns again is that name; `require('m')`, `require('m').p` and `m.p`, m a whole-module
// binding, are what that module gives; a value no call can run is no entry, nor is `module.exports`
// itself under `default`, which an importer reads as `export=`; any other is unknown.
//
// CLOSED (loop 13, decision 560). The exports hold no function under a name no entry has when every mention
// of `exports` and `module` is a write above or the read of a property the code names, and no code outside a
// function reads `this`. Any other mention (`f(exports)`, `const e = module.exports`, `exports[k] = V`, a
// spread in the literal) may add names. A value no call can run is no function, so it is not counted.

import {
  finalValue,
  isFunctionValue,
  isNotCallable,
  propertyOf,
  stringText,
  unwrap,
} from './class-this';
import type { ModuleExport, SyntaxNode } from './contract';
import { requireModule } from './javascript';
import { declaredNames, FUNCTION, ScopePath, spanKey, writesIn } from './local-functions';

/** What an export holds, `{}` when the file does not tell; read only once the export is known to stay. */
type Value = () => Omit<ModuleExport, 'name'>;

/** `always`: whenever the file runs. `maybe`: in some branch. `later`: when a function is called. */
type When = 'always' | 'maybe' | 'later';

type Via = 'exports' | 'module.exports';

interface Write {
  /** Absent for a value no call can run. */
  readonly value: Value | undefined;
  readonly when: When;
  readonly via: Via;
}

export interface FileNames {
  /** The module each whole-module binding of the top level (`const m = require('m')`) names. */
  readonly wholeModules: ReadonlyMap<string, string>;
  /** The SYMBOL of the function at `node`, given one named by `path` when it has none. */
  readonly symbolOf: (node: SyntaxNode, path: readonly string[]) => string | undefined;
}

/** The name of the entry for `module.exports` itself. */
const WHOLE = 'export=';

const UNKNOWN: Value = () => ({});

const FREE_REQUIRE: ReadonlySet<string> = new Set(['require']);

const MEMBER = /^(?:member|subscript)_expression$/;
/** What may name the exports: `exports`, `{ exports }` or `module.exports`. */
const GIVES = /^(?:identifier|(?:member|subscript)_expression)$/;

/** Nodes whose children run whenever they do. */
const ALWAYS = new Set([
  'program',
  'statement_block',
  'expression_statement',
  'lexical_declaration',
  'variable_declaration',
  'variable_declarator',
  'parenthesized_expression',
  'sequence_expression',
  'unary_expression',
  'call_expression',
  'member_expression',
]);

/** What a call of `(function () {..})()` or `(function () {..}).call(..)` runs, when that is all it is. */
function calledAtOnce(call: SyntaxNode): SyntaxNode | undefined {
  const callee = call.childForFieldName('function');
  if (callee === null) return undefined;
  const member = propertyOf(callee);
  const fn = member?.name === 'call' ? member.object : unwrap(callee);
  const isPlain = /^(?:arrow_function|function_expression)$/.test(fn.type);
  return isPlain && !/^async\b/.test(fn.text) ? fn : undefined;
}

/** Whether `node` holds a `return` of the function it stands in. */
const mayReturn = (node: SyntaxNode): boolean =>
  node.type === 'return_statement' ||
  (!FUNCTION.has(node.type) && node.namedChildren.some(mayReturn));

/** A method that is no getter and no setter. */
const PLAIN_METHOD = /^(?:async\b|\*|\s)*$/;

/** Whether `exports` and `module` at the file's top level are CommonJS's. */
export function isCommonJs(root: SyntaxNode): boolean {
  const bound = declaredNames(root);
  return (
    !root.namedChildren.some((c) => /^(?:import|export)_statement$/.test(c.type)) &&
    !bound.has('module') &&
    !bound.has('exports')
  );
}

/** What a CommonJS file exports; `isClosed` (class comment, CLOSED): no function under another name. */
export interface CommonJsExports {
  readonly entries: readonly ModuleExport[];
  readonly isClosed: boolean;
}

export function commonJsExportsOf(root: SyntaxNode, names: FileNames): CommonJsExports {
  if (!/\bexports\b/.test(root.text) || !isCommonJs(root)) return { entries: [], isClosed: false };
  const reader = new Reader(
    declaredNames(root).has('require'),
    writesIn(root, new ScopePath()),
    names,
  );
  reader.walk(root, 'always');
  return { entries: reader.entries(), isClosed: reader.isClosed };
}

class Reader {
  private readonly scopes = new ScopePath();
  private readonly held = new Map<string, readonly Write[]>();
  /** Whether `exports` is still the object the module exports. */
  private isLinked = true;
  private isReplaced = false;
  isClosed = true;
  private readonly calledHere = new Set<string>();

  constructor(
    private readonly bindsRequire: boolean,
    private readonly reassigned: ReadonlySet<string>,
    private readonly names: FileNames,
  ) {}

  entries(): readonly ModuleExport[] {
    return [...this.held].flatMap(([name, writes]) =>
      writes.flatMap(({ value, via }) => {
        if (value === undefined || (via === 'exports' && !this.isLinked)) return [];
        return [{ name, ...(via === 'exports' && this.isReplaced ? {} : value()) }];
      }),
    );
  }

  /** `variable`: the name a top-level declaration gives the chain `node` is. */
  walk(node: SyntaxNode, when: When, variable?: string): void {
    if (this.isEscape(node, when)) this.isClosed = false;
    if (node.type === 'ERROR' || this.isRead(node)) return;
    if (node.type === 'assignment_expression') {
      const isRead = this.readChain(node, when, variable);
      // The targets are read; the value may hold functions and assignments of its own.
      if (!isRead) this.walk(finalValue(node), when);
      return;
    }
    const called = node.type === 'call_expression' ? calledAtOnce(node) : undefined;
    if (called !== undefined) this.calledHere.add(spanKey(called));
    let inner = when;
    if (FUNCTION.has(node.type)) inner = this.calledHere.has(spanKey(node)) ? when : 'later';
    else if (when === 'always' && !ALWAYS.has(node.type)) inner = 'maybe';
    const name = node.type === 'variable_declarator' ? node.childForFieldName('name') : null;
    const isOwn = when === 'always' && name?.type === 'identifier' && this.isFixed(name.text);
    const declared = isOwn ? name.text : undefined;
    const before = this.scopes.enter(node);
    for (const child of node.namedChildren) {
      this.walk(child, inner, declared);
      if (inner === 'always' && mayReturn(child)) inner = 'maybe';
    }
    this.scopes.path.length = before;
  }

  /** Whether `node` only reads a property the code names of the exports or of `module`, or compares them. */
  private isRead(node: SyntaxNode): boolean {
    if (node.type === 'unary_expression') return /^typeof\b/.test(node.text);
    if (node.type === 'binary_expression') {
      const isTest = /^[!=]==?$/.test(node.childForFieldName('operator')?.text ?? '');
      return isTest && node.namedChildren.some((side) => side.text === 'module');
    }
    const member = MEMBER.test(node.type) ? propertyOf(node) : undefined;
    if (member?.name === undefined) return false;
    const isModule = member.object.text === 'module' && member.name !== 'exports';
    return isModule || this.exportObject(member.object) !== undefined;
  }

  /** Whether code this file does not tell, or a write it does not read, may name a property at `node`. */
  private isEscape(node: SyntaxNode, when: When): boolean {
    if (/^(?:augmented_assignment_expression|for_in_statement)$/.test(node.type)) {
      return this.isMentioned(node.childForFieldName('left'));
    }
    if (node.type === 'this') return when !== 'later';
    if (node.type === 'identifier' && node.text === 'module') return this.isFree('module');
    return (
      node.type === 'ERROR' || (GIVES.test(node.type) && this.exportObject(node) !== undefined)
    );
  }

  private isMentioned(node: SyntaxNode | null): boolean {
    return /\bexports\b/.test(node?.text ?? '');
  }

  private store(name: string, write: Write): void {
    const others = this.held.get(name) ?? [];
    const kept = write.when === 'always' ? others.filter((w) => w.when === 'later') : others;
    this.held.set(name, [...kept, write]);
  }

  /** Whether the chain's value is the exports again, which gives them to no other name. */
  private readChain(chain: SyntaxNode, when: When, variable: string | undefined): boolean {
    const targets: SyntaxNode[] = [];
    let value = chain;
    while (value.type === 'assignment_expression') {
      const left = value.childForFieldName('left');
      const right = value.childForFieldName('right');
      if (left === null || right === null) return false;
      targets.push(unwrap(left));
      value = unwrap(right);
    }
    const wholes = new Set(targets.map((target) => this.exportObject(target)));
    const source = this.exportObject(value);
    if (wholes.has('module.exports') && source === undefined) {
      const isBoth = wholes.has('exports');
      if (when === 'always') {
        for (const name of this.held.keys()) this.keepLater(name);
        this.isLinked = isBoth;
      } else if (isBoth) this.isLinked = true;
      this.writeWhole(value, when, variable);
    } else if (wholes.has('exports')) {
      if (source === 'module.exports' && when === 'always') this.isLinked = true;
      else if (source === undefined) this.isReplaced = true;
    }
    for (const target of targets) {
      const member = propertyOf(target);
      const via = member === undefined ? undefined : this.exportObject(member.object);
      if (member?.name === undefined || via === undefined) {
        if (this.exportObject(target) !== undefined) continue;
        if (target.type.endsWith('_pattern') && this.isMentioned(target)) this.isClosed = false;
        this.walk(target, when);
        continue;
      }
      // A function writes on what `exports` is once the file has run (`entries`).
      if (via === 'exports' && !this.isLinked && when !== 'later') continue;
      // `default` reads `module.exports` itself when nothing is stored under it.
      const isSelf = member.name === 'default' && source !== undefined;
      const held = isSelf ? undefined : this.valueOf(value, [...via.split('.'), member.name]);
      this.store(member.name, { value: held, when, via });
    }
    return (
      source !== undefined &&
      variable === undefined &&
      targets.every((target) => this.exportObject(target) !== undefined || this.isRead(target))
    );
  }

  private keepLater(name: string): void {
    const later = (this.held.get(name) ?? []).filter((write) => write.when === 'later');
    if (later.length > 0) this.held.set(name, later);
    else this.held.delete(name);
  }

  private writeWhole(value: SyntaxNode, when: When, variable: string | undefined): void {
    const via = 'module.exports';
    const own = this.valueOf(value, ['module', 'exports']);
    const local = variable === undefined ? {} : { local: variable };
    const isKnown = own !== undefined || variable !== undefined;
    const whole = isKnown ? (): ReturnType<Value> => ({ ...local, ...own?.() }) : undefined;
    this.store(WHOLE, { value: whole, when, via });
    if (value.type !== 'object') return;
    const keys = new Set<string>();
    for (const entry of value.namedChildren) {
      if (entry.type === 'comment') continue;
      const key = entry.childForFieldName('key') ?? entry.childForFieldName('name') ?? entry;
      if (key.type === 'spread_element' || key.type === 'computed_property_name') {
        this.isClosed = false;
        for (const name of keys) this.store(name, { value: UNKNOWN, when: 'maybe', via });
        continue;
      }
      const name = stringText(key) ?? key.text;
      keys.add(name);
      this.store(name, { value: this.entryValue(entry, key, name), when, via });
    }
  }

  /** What the entry of an object literal at `key` holds. */
  private entryValue(entry: SyntaxNode, key: SyntaxNode, name: string): Value | undefined {
    const path = ['module', 'exports', name];
    if (entry.type === 'shorthand_property_identifier') return this.named(name);
    if (entry.type !== 'method_definition') {
      return this.valueOf(entry.childForFieldName('value') ?? entry, path, entry);
    }
    const modifiers = entry.text.slice(0, key.startIndex - entry.startIndex);
    return PLAIN_METHOD.test(modifiers) ? this.functionAt(entry, path) : UNKNOWN;
  }

  /** `exports` or `module.exports`, when `node` is the file's own. */
  private exportObject(node: SyntaxNode): Via | undefined {
    if (node.type === 'identifier') {
      return node.text === 'exports' && this.isFree('exports') ? 'exports' : undefined;
    }
    const member = propertyOf(node);
    return member?.name === 'exports' && member.object.text === 'module' && this.isFree('module')
      ? 'module.exports'
      : undefined;
  }

  /** `holder`: the pair whose value a function is, where its METHOD starts. */
  private valueOf(
    raw: SyntaxNode,
    path: readonly string[],
    holder?: SyntaxNode,
  ): Value | undefined {
    const value = finalValue(raw);
    if (isNotCallable(value)) return undefined;
    if (isFunctionValue(value)) return this.functionAt(holder ?? value, path);
    const module = this.moduleOf(value);
    if (module !== undefined && value.type !== 'identifier') return () => ({ module });
    if (value.type === 'identifier') return this.named(value.text);
    const member = propertyOf(value);
    const from = member === undefined ? undefined : this.moduleOf(member.object);
    if (member?.name === undefined || from === undefined) return UNKNOWN;
    const { name: imported } = member;
    return () => ({ module: from, imported });
  }

  private functionAt(node: SyntaxNode, path: readonly string[]): Value {
    return () => {
      const fqn = this.names.symbolOf(node, path);
      return fqn === undefined ? {} : { fqn };
    };
  }

  private named(name: string): Value | undefined {
    if (name === 'undefined') return undefined;
    return this.isFixed(name) ? () => ({ local: name }) : UNKNOWN;
  }

  /** The module `node` is the whole of: `require('m')`, or a name bound to it. */
  private moduleOf(node: SyntaxNode): string | undefined {
    if (node.type === 'identifier') {
      return this.isFixed(node.text) ? this.names.wholeModules.get(node.text) : undefined;
    }
    const isNode = !this.bindsRequire && this.isFree('require');
    return isNode ? requireModule(node, FREE_REQUIRE) : undefined;
  }

  private isFree(name: string): boolean {
    return this.scopes.binding(name) === undefined;
  }

  /** Whether `name` is here a name of the module that nothing assigns again. */
  private isFixed(name: string): boolean {
    return this.isFree(name) && !this.reassigned.has(name);
  }
}
