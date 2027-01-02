// What a JavaScript file's `require` calls import (issues 125 and 126; the forms are javascript.ts's doc's).
//
// OTHER REQUIRES. Every require call that is no part of a statement the doc gives a form is an IMPORT of its own, at
// the call, or at the statement that is no more than it: `module.exports = require('m')`, `f(require('m'))` and each
// that a function, a block or a class field holds. One a function or an instance's field holds is marked late
// (`ImportInfo.late`): it loads when that code runs, if it ever does. Any other loads with the file.
//
// THEIR NAMES. `const T = require('m')`, `const { A: T } = require('m')` and `const T = require('m').A` in a function or
// block bind T for that scope alone (ECMA-262 14.3, 8.2). Where T is surely that, each use of it reads as
// `requiredName` the module, a name of the file that no code spells, and so is linked as an import's name at the top of
// the file is. T is surely that when its scope binds it once and no code there may give it another value: no write, no
// direct `eval`, no `with` and no damage around a use, and no function of a block that is also a `var` (B.3.2).
// Any other T is a local name whose value nobody knows, and so is one the top of the file requires and some code
// writes: `let T = require('m'); if (x) T = y;`. A require call that is the object of a property or what `new`
// makes reads as that name too: `require('m').f()`.
import { requiredName } from '@cpg/model';
import type { ImportBindingInfo, ImportInfo, SyntaxNode } from './contract';
import { isClassField, isStatic } from './class-this';
import { eachWrite, FUNCTION, moduleScope, type Scope, ScopePath } from './local-functions';
import { localBindings, readStringLiteral, typeScriptAdapter } from './typescript';
import { isAnyIn, textOfFile, unwrapCallee } from './typescript-views';
import { copyWith, renamedAs, spelledAs, writtenText } from './view-names';

/** A node's identity: tree-sitter hands out a new object on every access. */
export function nodeKey(node: SyntaxNode): string {
  return `${node.type}:${node.startIndex}:${node.endIndex}`;
}

/** The named children that are not comments. */
function codeChildren(node: SyntaxNode): SyntaxNode[] {
  return node.namedChildren.filter((child) => child.type !== 'comment');
}

/** Every named node under `root` (root included), in no particular order, without recursion. */
export function* descendants(root: SyntaxNode): Generator<SyntaxNode> {
  const stack: SyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    yield node;
    for (const child of node.namedChildren) stack.push(child);
  }
}

const countOf = (counts: ReadonlyMap<string, number>, name: string): number =>
  counts.get(name) ?? 0;

/** The module a require call names, or `undefined` when `node` is no require call under `names`. */
export function requireModule(node: SyntaxNode, names: ReadonlySet<string>): string | undefined {
  if (node.type !== 'call_expression') return undefined;
  if (node.namedChildren.some((child) => child.type === 'optional_chain')) return undefined;
  const callee = node.childForFieldName('function');
  if (callee?.type !== 'identifier' || !names.has(callee.text)) return undefined;
  const args = node.childForFieldName('arguments');
  if (args?.type !== 'arguments') return undefined;
  const [only, ...rest] = codeChildren(args);
  if (only === undefined || rest.length > 0) return undefined;
  return readStringLiteral(only);
}

/** The string node of a require call whose module `requireModule` read. */
function requireString(node: SyntaxNode): SyntaxNode {
  const args = node.childForFieldName('arguments');
  const [only] = args === null ? [] : codeChildren(args);
  if (only === undefined) throw new Error('requireString: not a require call');
  return only;
}

function bindingOf(
  nameNode: SyntaxNode,
  module: string,
  imported: string | undefined,
  local: string,
): ImportBindingInfo {
  return {
    nameNode,
    nameParts: [imported ?? module],
    binding: {
      module,
      relativeDepth: 0,
      ...(imported !== undefined ? { imported } : {}),
      local,
    },
    exported: false,
  };
}

/** F2's bindings, in order, and whether each is a `key: value` pair. */
function objectPatternBindings(
  pattern: SyntaxNode,
  module: string,
): { readonly info: ImportBindingInfo; readonly pair: boolean }[] {
  const out: { info: ImportBindingInfo; pair: boolean }[] = [];
  for (const child of pattern.namedChildren) {
    if (child.type === 'shorthand_property_identifier_pattern' && child.text !== '') {
      out.push({ info: bindingOf(child, module, child.text, child.text), pair: false });
    } else if (child.type === 'object_assignment_pattern') {
      const left = child.childForFieldName('left');
      if (left?.type === 'shorthand_property_identifier_pattern' && left.text !== '') {
        out.push({ info: bindingOf(left, module, left.text, left.text), pair: false });
      }
    } else if (child.type === 'pair_pattern') {
      const key = child.childForFieldName('key');
      const value = child.childForFieldName('value');
      const imported =
        key?.type === 'property_identifier'
          ? key.text
          : key?.type === 'string'
            ? readStringLiteral(key)
            : undefined;
      const target = value?.type === 'assignment_pattern' ? value.childForFieldName('left') : value;
      if (
        key !== null &&
        imported !== undefined &&
        imported !== '' &&
        target?.type === 'identifier' &&
        target.text !== ''
      ) {
        out.push({ info: bindingOf(key, module, imported, target.text), pair: true });
      }
    }
  }
  return out;
}

/** The ImportInfo of a module-level `const|let|var` statement of one declarator (each of several is one) holding a require call. */
function requireStatementImport(
  statement: SyntaxNode,
  names: ReadonlySet<string>,
): ImportInfo | undefined {
  const children = codeChildren(statement);
  const declarators = children.filter((child) => child.type === 'variable_declarator');
  const [declarator] = declarators;
  if (declarator === undefined || declarators.length !== 1) return undefined;
  if (children.some((child) => child.type !== 'variable_declarator')) return undefined;
  return declaratorImport(declarator, names);
}

/** The ImportInfo of a declarator whose value is a require call, or a property of one. */
function declaratorImport(
  declarator: SyntaxNode,
  names: ReadonlySet<string>,
): ImportInfo | undefined {
  const value = declarator.childForFieldName('value');
  const name = declarator.childForFieldName('name');
  if (value === null || name === null) return undefined;
  const module = requireModule(value, names);
  if (module === undefined) return requireMemberImport(value, name, names);
  if (name.type === 'identifier') {
    if (name.text === '') return undefined;
    return {
      emits: 'IMPORT',
      sourceText: module,
      importedNames: [],
      typeOnly: false,
      bindings: [bindingOf(requireString(value), module, undefined, name.text)],
    };
  }
  if (name.type === 'object_pattern') {
    const found = objectPatternBindings(name, module);
    const [first] = found;
    if (first === undefined) return undefined;
    return {
      emits: 'IMPORT',
      sourceText: module,
      importedNames: found.map((b) => b.info.binding.imported ?? ''),
      ...(found.length === 1 && first.pair ? { alias: first.info.binding.local } : {}),
      typeOnly: false,
      bindings: found.map((b) => b.info),
    };
  }
  return undefined;
}

/** F4: `const x = require('m').p`. */
function requireMemberImport(
  value: SyntaxNode,
  name: SyntaxNode,
  names: ReadonlySet<string>,
): ImportInfo | undefined {
  const object = value.childForFieldName('object');
  const property = value.childForFieldName('property');
  if (value.type !== 'member_expression' || object === null || property === null) return undefined;
  if (value.namedChildren.some((child) => child.type === 'optional_chain')) return undefined;
  const module = requireModule(object, names);
  if (module === undefined || name.type !== 'identifier' || name.text === '') return undefined;
  return {
    emits: 'IMPORT',
    sourceText: module,
    importedNames: [property.text],
    ...(property.text === name.text ? {} : { alias: name.text }),
    typeOnly: false,
    bindings: [bindingOf(property, module, property.text, name.text)],
  };
}

/** What a file's `require` calls say. */
export interface RequireFacts {
  /** The names its `require` calls are read under. */
  readonly requireNames: ReadonlySet<string>;
  /** Each IMPORT of the module-level forms and of OTHER REQUIRES, by its node's key. */
  readonly forms: ReadonlyMap<string, ImportInfo>;
  /** What THEIR NAMES read as, by where each use starts. */
  readonly names: ReadonlyMap<number, string>;
  /** What a require call that is a receiver reads as, by its key. */
  readonly receivers: ReadonlyMap<string, string>;
}

export const NO_REQUIRES: RequireFacts = {
  requireNames: new Set(),
  forms: new Map(),
  names: new Map(),
  receivers: new Map(),
};

export function requiresOf(root: SyntaxNode): RequireFacts {
  const direct = root.namedChildren;
  const esm = direct.some((c) => c.type === 'import_statement' || c.type === 'export_statement');

  // Import bindings at any depth; `direct` ones remember where they stand.
  const importLocals = new Map<string, number>();
  const createRequireLocals = new Map<string, true>();
  const directKeys = new Set(direct.filter((c) => c.type === 'import_statement').map(nodeKey));
  for (const node of descendants(root)) {
    if (node.type !== 'import_statement') continue;
    const verdict = typeScriptAdapter.classifyExpression?.(node);
    if (verdict?.emits !== 'IMPORT') continue;
    for (const { binding } of verdict.bindings) {
      importLocals.set(binding.local, countOf(importLocals, binding.local) + 1);
      if (
        directKeys.has(nodeKey(node)) &&
        binding.imported === 'createRequire' &&
        (binding.module === 'node:module' || binding.module === 'module')
      ) {
        createRequireLocals.set(binding.local, true);
      }
    }
  }

  const bound = new Map<string, number>();
  for (const name of localBindings(root)) bound.set(name, countOf(bound, name) + 1);

  const requireNames = new Set<string>();
  if (!esm && countOf(bound, 'require') === 0 && countOf(importLocals, 'require') === 0) {
    requireNames.add('require');
  }
  for (const statement of direct) {
    if (statement.type !== 'lexical_declaration') continue;
    if (statement.childForFieldName('kind')?.text !== 'const') continue;
    const declarators = codeChildren(statement).filter((c) => c.type === 'variable_declarator');
    const [declarator] = declarators;
    if (declarator === undefined || declarators.length !== 1) continue;
    const name = declarator.childForFieldName('name');
    const value = declarator.childForFieldName('value');
    if (name?.type !== 'identifier' || value?.type !== 'call_expression') continue;
    if (value.namedChildren.some((c) => c.type === 'optional_chain')) continue;
    const maker = value.childForFieldName('function');
    if (maker?.type !== 'identifier') continue;
    if (
      createRequireLocals.has(maker.text) &&
      countOf(importLocals, maker.text) === 1 &&
      countOf(bound, maker.text) === 0 &&
      countOf(bound, name.text) === 1 &&
      countOf(importLocals, name.text) === 0
    ) {
      requireNames.add(name.text);
    }
  }
  if (requireNames.size === 0) return NO_REQUIRES;

  const forms = new Map<string, ImportInfo>();
  /** Those whose names some code may write. */
  const open = new Map<string, ImportInfo>();
  for (const statement of direct) {
    if (statement.type !== 'lexical_declaration' && statement.type !== 'variable_declaration') {
      continue;
    }
    const info = requireStatementImport(statement, requireNames);
    if (info === undefined) continue;
    forms.set(nodeKey(statement), info);
    if (statement.childForFieldName('kind')?.text !== 'const') open.set(nodeKey(statement), info);
  }
  const rewritten = rewrittenOf(root, open);
  for (const key of rewritten) forms.delete(key);
  const others = new OtherRequires(root, requireNames, new Set(forms.keys()));
  for (const [key, info] of others.forms) forms.set(key, info);
  return { requireNames, forms, names: others.names, receivers: others.receivers };
}

/** The keys of `statements`, all at the top of the file, that bind a name some code writes. */
function rewrittenOf(
  root: SyntaxNode,
  statements: ReadonlyMap<string, ImportInfo>,
): ReadonlySet<string> {
  const keys = new Map<string, string[]>();
  for (const [key, { bindings }] of statements) {
    for (const { binding } of bindings) {
      keys.set(binding.local, [...(keys.get(binding.local) ?? []), key]);
    }
  }
  const rewritten = new Set<string>();
  if (keys.size === 0) return rewritten;
  const scopes = new ScopePath();
  eachWrite(root, scopes, ({ text }) => {
    const kind = keys.has(text) ? scopes.binding(text)?.kind : undefined;
    // None binds it but the file, or nobody can say.
    if (kind !== undefined && kind !== 'with' && kind !== 'barrier') return;
    for (const key of keys.get(text) ?? []) rewritten.add(key);
  });
  return rewritten;
}

/** F3: an expression statement whose expression is the require call itself. */
export function requireStatementModule(
  node: SyntaxNode,
  names: ReadonlySet<string>,
): string | undefined {
  if (node.type !== 'expression_statement' || names.size === 0) return undefined;
  const [expression] = codeChildren(node);
  return expression === undefined ? undefined : requireModule(expression, names);
}

/** The IMPORT of a require call that binds no name. */
export const requireAlone = (module: string): ImportInfo => ({
  emits: 'IMPORT',
  sourceText: module,
  importedNames: [],
  typeOnly: false,
  bindings: [],
});

const USE = /^(?:shorthand_property_)?identifier$/;

/** A require call and the names its declarator, if any, gives it. */
interface Found {
  readonly call: SyntaxNode;
  readonly info: ImportInfo;
  readonly isLate: boolean;
}

interface LocalName {
  readonly scope: Scope;
  /** Where its declarator names it. */
  readonly at: number;
  /** Where each use of it starts. */
  readonly uses: number[];
  isSure: boolean;
}

/** Where `text` has one of `names`, in order. */
function placesOf(text: string, names: ReadonlySet<string>): readonly number[] {
  const places: number[] = [];
  for (const name of names) {
    for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) places.push(at);
  }
  return places.toSorted((a, b) => a - b);
}

/** Whether `child` of `node` runs after the code around `node` has. */
function runsLater(child: SyntaxNode, node: SyntaxNode): boolean {
  // A computed name runs where its class or object stands.
  if (child.type === 'computed_property_name') return false;
  if (FUNCTION.has(node.type)) return node.type !== 'class_static_block';
  return isClassField(node) && !isStatic(node);
}

const EVAL = /\beval\s*\(/;
const isSameScope = (a: Scope, b: Scope): boolean =>
  a.kind === b.kind && nodeKey(a.node) === nodeKey(b.node);

/** OTHER REQUIRES and THEIR NAMES, above. */
class OtherRequires {
  readonly forms = new Map<string, ImportInfo>();
  readonly names = new Map<number, string>();
  readonly receivers = new Map<string, string>();
  private readonly found: Found[] = [];
  private readonly module: Scope;
  /** Where the code may write a require, in order. */
  private readonly written: readonly number[];
  /** Each name a declarator of `found` gives that its scope binds once. */
  private readonly local = new Map<ImportBindingInfo, LocalName>();
  /** The require calls in the place of a name. */
  private readonly asName = new Set<string>();

  constructor(
    private readonly root: SyntaxNode,
    private readonly requireNames: ReadonlySet<string>,
    /** The statements at the top of the file that are forms. */
    private readonly own: ReadonlySet<string>,
  ) {
    this.module = moduleScope(root);
    this.written = placesOf(textOfFile(root), requireNames);
    if (root.type !== 'program') return;
    this.walk(root, false, new ScopePath());
    if (this.local.size > 0) this.readUses();
    for (const { call, info, isLate } of this.found) {
      const bindings = info.bindings.map((entry) => this.named(entry));
      const late = isLate ? { late: true as const } : {};
      const receiver = this.receivers.get(nodeKey(call));
      const at = receiver === undefined ? call.type : 'identifier';
      this.forms.set(`${at}:${call.startIndex}:${call.endIndex}`, { ...info, ...late, bindings });
    }
  }

  private walk(node: SyntaxNode, isLate: boolean, scopes: ScopePath): void {
    if (!isAnyIn(this.written, node.startIndex, node.endIndex)) return;
    const before = scopes.enter(node);
    // The defaults of a form's pattern are no part of the form.
    const parts = this.own.has(nodeKey(node))
      ? codeChildren(node).flatMap((each) => each.childForFieldName('name')?.namedChildren ?? [])
      : node.namedChildren;
    if (!this.take(node, isLate, scopes)) {
      for (const child of parts) this.walk(child, isLate || runsLater(child, node), scopes);
    }
    scopes.path.length = before;
  }

  /** Reads `node` if it is a require, or the declarator or statement of one: whether the walk ends there. */
  private take(node: SyntaxNode, isLate: boolean, scopes: ScopePath): boolean {
    const names = this.requireNames;
    const alone = requireStatementModule(node, names);
    if (alone !== undefined) {
      this.found.push({ call: node, info: requireAlone(alone), isLate });
      return true;
    }
    if (node.type === 'variable_declarator') {
      const info = declaratorImport(node, names);
      const value = node.childForFieldName('value');
      const name = node.childForFieldName('name');
      if (info === undefined || value === null || name === null) return false;
      this.found.push({ call: value.childForFieldName('object') ?? value, info, isLate });
      for (const entry of info.bindings) {
        const { local } = entry.binding;
        const scope = scopes.binding(local) ?? this.module;
        const [only, other] = scope.bindings?.get(local) ?? [];
        const isShared = other !== undefined || scope.annexB?.has(local) === true;
        if (only === undefined || isShared || EVAL.test(scope.node.text)) continue;
        this.local.set(entry, { scope, at: only.nameNode.startIndex, uses: [], isSure: true });
      }
      // A default of the pattern may hold another.
      for (const part of name.namedChildren) this.walk(part, isLate, scopes);
      return true;
    }
    const module = requireModule(node, names);
    if (module === undefined) {
      const made = node.childForFieldName('constructor');
      const held =
        made?.type === 'parenthesized_expression'
          ? codeChildren(made)[0]
          : node.childForFieldName('object');
      if (held !== null && held !== undefined) this.asName.add(nodeKey(held));
      return false;
    }
    const isName = this.asName.has(nodeKey(node));
    const local = isName ? requiredName({ module }) : '';
    if (isName) this.receivers.set(nodeKey(node), local);
    const entry = { ...bindingOf(requireString(node), module, undefined, local), written: '' };
    this.found.push({ call: node, info: { ...requireAlone(module), bindings: [entry] }, isLate });
    return true;
  }

  /** Finds the uses of each name of `local`, and the names that some code may give another value. */
  private readUses(): void {
    const byName = new Map<string, LocalName[]>();
    for (const [{ binding }, name] of this.local) {
      const names = byName.get(binding.local);
      if (names === undefined) byName.set(binding.local, [name]);
      else names.push(name);
    }
    /** The names of `local` that `node` may be a use of, and whether the code there tells. */
    const namesAt = (node: SyntaxNode, scopes: ScopePath): readonly LocalName[] => {
      const names = byName.get(node.text);
      if (names === undefined) return [];
      const scope = scopes.binding(node.text) ?? this.module;
      const isTold = scope.kind !== 'with' && scope.kind !== 'barrier';
      return isTold ? names.filter((name) => isSameScope(name.scope, scope)) : doubt(names);
    };
    const doubt = (names: readonly LocalName[]): readonly LocalName[] => {
      for (const name of names) name.isSure = false;
      return [];
    };
    const writes = new ScopePath();
    eachWrite(this.root, writes, (node) => doubt(namesAt(node, writes)));
    const scopes = new ScopePath();
    const visit = (node: SyntaxNode, isClear: boolean): void => {
      const before = scopes.enter(node);
      if (USE.test(node.type)) {
        for (const name of namesAt(node, scopes)) {
          if (!isClear) name.isSure = false;
          else if (node.startIndex !== name.at) name.uses.push(node.startIndex);
        }
      }
      // An export names the variable itself.
      const isRead = isClear && node.type !== 'ERROR' && node.type !== 'export_specifier';
      for (const child of node.namedChildren) visit(child, isRead);
      scopes.path.length = before;
    };
    visit(this.root, true);
  }

  /** `entry` under the name its uses read as, or under none. */
  private named(entry: ImportBindingInfo): ImportBindingInfo {
    if (entry.written !== undefined) return entry;
    const { binding } = entry;
    const name = this.local.get(entry);
    const local = name?.isSure === true ? requiredName(binding) : '';
    if (local !== '') for (const at of name?.uses ?? []) this.names.set(at, local);
    return { ...entry, binding: { ...binding, local }, written: binding.local };
  }
}

/** REAL: the tree under `root` with THEIR NAMES, as `facts` reads them; `root` itself when it holds none. */
export function withRequiredNames(
  root: SyntaxNode,
  { names, receivers }: RequireFacts,
): SyntaxNode {
  const places = [
    ...names.keys(),
    ...[...receivers.keys()].map((key) => Number(key.split(':')[1])),
  ];
  if (places.length === 0) return root;
  places.sort((a, b) => a - b);
  const view = (node: SyntaxNode): SyntaxNode => {
    const { startIndex, endIndex, type } = node;
    if (!isAnyIn(places, startIndex, endIndex)) return node;
    const name = USE.test(type) ? names.get(startIndex) : undefined;
    if (name !== undefined) return renamedAs(node, name);
    const receiver = receivers.get(nodeKey(node));
    if (receiver !== undefined) return spelledAs(node, 'identifier', receiver, writtenText(node));
    const seen = copyWith(node, view);
    return type === 'new_expression' ? unwrapCallee(seen) : seen;
  };
  return view(root);
}
