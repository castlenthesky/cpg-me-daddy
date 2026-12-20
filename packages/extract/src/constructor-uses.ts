// REAL (BMO-272, controller decision 530; TypeScript, TSX and JavaScript): what a file does with each class
// it declares or imports, so that a reader of every file's entries knows all that a class's constructor is
// ever given (`constructor(p) { this.F = p; }`, `new C(x)`). Read from the syntax tree alone, in the walk of
// assigned-functions.ts.
//
// A NAMED CLASS is what an expression names, through parentheses and casts, where no nearer scope binds it:
// - a class declaration of the file, by its name: owner `C#new`, C# its SYMBOL, and name ``;
// - `this` in a static member of a class (class-this.ts) and `this.constructor` in any other: that class or
//   one that extends it: owner `C#new`, name `this`. Where no SYMBOL names the class (a class expression, and
//   `new this(..)` in a function of no class) the owner is `*new`;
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
//   can run. In a damaged part of the file, a `with` and a TypeScript namespace every name it spells ESCAPES, and
//   every class when the file calls `eval`.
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

import type { BuiltElements } from './builder';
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
/** Nodes that hold types, or names that only bind or export. */
const SKIPPED =
  /^(?:import_statement|export_clause|type_annotation|type_arguments|type_parameters|type_query|type_alias_declaration|interface_declaration|implements_clause|ambient_declaration)$/;
/** Nodes whose names may stand for something else than they do outside: damage, a namespace, `with`. */
const UNCLEAR = /^(?:ERROR|internal_module|module|with_statement)$/;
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
  /** The variable that holds the value, an instance, whose own names its class does not tell. */
  readonly holder?: string | undefined;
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
  /** What tells one variable from another, and those with a property the code writes. */
  readonly holderOf: (node: SyntaxNode) => string;
  readonly changed: ReadonlySet<string>;
}

export interface ConstructorUses {
  /** Reads `node`, whose scopes are entered; gives what `leave` takes after its children. */
  readonly enter: (node: SyntaxNode) => Place;
  readonly leave: (place: Place) => void;
  readonly uses: () => readonly Use[];
}

type Imports = ReadonlyMap<string, { readonly module: string; readonly imported?: string }>;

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

export function constructorUsesOf(
  path: string,
  root: SyntaxNode,
  { nodes, refSites }: BuiltElements,
  { scopes, classAt, valueOf, holderOf, changed }: UseNames,
): ConstructorUses {
  const found = new Map<string, Use>();
  const add = (
    { owner, name, by }: Named,
    part = '',
    value: Partial<TypeMember> = {},
    node?: SyntaxNode,
  ): void => {
    const member = entryOf(owner, name + part, { ...value, ...(by !== undefined && { by }) });
    const holder = node?.type === 'identifier' ? holderOf(node) : undefined;
    found.set(`${JSON.stringify(member)}${String(node?.startIndex)}`, { member, node, holder });
  };
  const escapeModule = (by: string): void => add({ owner: ownerOf(by), name: '*', by });
  const imports = importsOf(refSites);
  /** The file's own module, as another file of its folder would name it. */
  const itself = `./${path.replace(/^.*\//, '')}`;
  let isScript: boolean | undefined;
  const isInScript = (): boolean => (isScript ??= isCommonJs(root));
  const isWhole = (node: SyntaxNode): boolean => {
    const { object: head = node, name } = propertyOf(node) ?? {};
    const isNamed = head.type === 'identifier' && isFree(head.text);
    return (
      isNamed && WHOLE.test(name === undefined ? node.text : `${head.text}.${name}`) && isInScript()
    );
  };
  const exported = (name: string): Named => ({
    owner: ownerOf(itself),
    name,
    by: `.${name}`,
  });
  for (const { importBinding: binding } of refSites) {
    if (binding?.local === '') escapeModule(binding.module);
  }
  /** The classes the module itself declares, by name. */
  const own = new Map<string, string>();
  for (const child of root.namedChildren) {
    const name = (child.childForFieldName('declaration') ?? child).childForFieldName('name');
    const fqn = name === null ? undefined : classAt.get(startOf(name));
    if (name !== null && fqn !== undefined) own.set(name.text, fqn);
  }
  const importsAt = new Set(
    nodes.flatMap(({ label, range: r }) =>
      label === 'IMPORT' ? [`${String(r.startRow)}:${String(r.startColumn)}`] : [],
    ),
  );
  /** The expressions that are only READ, the calls the export table lists, the classes a decorator is given. */
  const read = new Set<string>();
  const listed = new Set<string>();
  const decorated = new Set<number>();
  /** The local variables that hold some object's `constructor`, and all with a use that is no READ. */
  const holders = new Set<number>();
  const used = new Set<number>();
  let here: Place = {};

  const isFree = (name: string): boolean => scopes.binding(name) === undefined;
  const bindingOf = (name: string): SyntaxNode | undefined =>
    scopes.binding(name)?.bindings?.get(name)?.[0]?.nameNode;
  const namedBy = (raw: SyntaxNode): Named | undefined => {
    const node = unwrap(raw);
    const { object, name } = propertyOf(node) ?? {};
    const isThis = node.type === 'this';
    const isTarget = node.type === 'meta_property' && node.text === 'new.target';
    const isMade = isTarget || (name === 'constructor' && object?.type === 'this');
    if (isThis || (isMade && here.isStatic !== undefined)) {
      return here.isStatic === isThis ? (ownClass(here.fqn, 'this') ?? THIS_CLASS) : undefined;
    }
    if (object !== undefined) {
      if (name === undefined || name === 'constructor') return undefined;
      if (isWhole(object)) return name === 'exports' ? undefined : exported(name);
      // The `default` of a module's namespace may be all a CommonJS file exports.
      const inner = propertyOf(object);
      const { type, text } = inner?.name === 'default' ? inner.object : object;
      const from = type === 'identifier' && isFree(text) ? imports.get(text) : undefined;
      const isModule = from !== undefined && (from.imported ?? 'default') === 'default';
      return isModule ? { owner: ownerOf(from.module), name, by: `${text}.${name}` } : undefined;
    }
    if (!/^(?:shorthand_property_)?identifier$/.test(node.type)) return undefined;
    if (!isFree(node.text)) {
      const nameNode = bindingOf(node.text);
      return nameNode && ownClass(classAt.get(startOf(nameNode)));
    }
    const from = imports.get(node.text);
    return (
      ownClass(own.get(node.text)) ??
      (from && { owner: ownerOf(from.module), name: from.imported ?? 'default', by: node.text })
    );
  };
  /** Whether `node` is the `constructor` of an object the file does not tell. */
  const isAnyClass = (node: SyntaxNode): boolean => {
    const { object, name } = propertyOf(node) ?? {};
    const isOther = name === 'constructor' && object !== undefined && !isFunctionValue(object);
    return isOther && namedBy(node) === undefined;
  };
  const escape = (one: Named | undefined): void => {
    const from = one?.by === undefined ? undefined : imports.get(one.by);
    if (from !== undefined && from.imported === undefined) {
      escapeModule(from.module);
    } else if (one !== undefined) add(one);
  };
  /** Every class the file names ESCAPES; with `text`, every one it may spell. */
  const escapeAll = (text?: string): void => {
    const spelled = text === undefined ? undefined : new Set(text.match(/[\w$]+/g));
    for (const fqn of classAt.values()) {
      const name = /([\w$]+)(?:~\d+)?`?#$/.exec(fqn)?.[1];
      if (name === undefined || spelled?.has(name) !== false) escape(ownClass(fqn));
    }
    for (const [by, { module, imported: name = 'default' }] of imports) {
      if (spelled?.has(by) !== false) escape({ owner: ownerOf(module), name, by });
    }
  };
  const readAs = (raw: SyntaxNode | null | undefined): void => {
    if (raw !== null && raw !== undefined) read.add(spanKey(unwrap(raw)));
  };
  /** Notes that the variable `name` holds some object's `constructor`; one other files may read is used. */
  const hold = (name: SyntaxNode): void => {
    const at = bindingOf(name.text)?.startIndex;
    readAs(name);
    if (at === undefined) add(ANY_CLASS);
    else holders.add(at);
  };
  /** Notes that `one` has `value` as a property, whose `this` it is when it is called there. */
  const keep = (one: Named | undefined, value: SyntaxNode | null): void => {
    if (one !== undefined && value !== null && mayUseThis(unwrap(value))) escape(one);
  };
  const give = (one: Named, args: SyntaxNode | null): void => {
    for (const [index, arg] of partsOf(args).entries()) {
      if (arg.type === 'spread_element') {
        add(one, '(+)', { path: [String(index)] });
        return;
      }
      if (isNullish(unwrap(arg))) continue;
      const { told, declared: fqn, wanted } = valueOf(arg);
      add(one, `(${String(index)})`, { ...told, ...(fqn !== undefined && { fqn }) }, wanted);
    }
  };
  const readClass = (node: SyntaxNode): void => {
    const name = node.childForFieldName('name');
    const fqn = name === null ? undefined : classAt.get(startOf(name));
    readAs(name);
    const members = partsOf(node.childForFieldName('body'));
    // A static member's decorator is given the class too; TypeScript's stands before the member.
    const isGiven = members.some(
      (member, i) =>
        thisPartsOf(member)?.isStatic === true &&
        (isDecorated(member) || members[i - 1]?.type === 'decorator'),
    );
    if (isGiven || isDecorated(node) || decorated.has(node.startIndex)) escape(ownClass(fqn));
    const [clause] = partsOf(extendsClauseOf(node));
    const base = clause === undefined ? undefined : namedBy(clause);
    here = { ...here, next: fqn };
    if (base === undefined) return;
    readAs(clause);
    if (fqn === undefined) escape(base);
    else add(base, '()', { type: fqn });
    if (fqn !== undefined && members.some(isConstructor)) {
      add({ owner: `${fqn}super`, name: 'super' });
    }
  };
  const readCall = (node: SyntaxNode): void => {
    const callee = unwrap(node.childForFieldName('function') ?? node);
    const args = node.childForFieldName('arguments');
    const { fqn } = here;
    const called = callee.type === 'identifier' && isFree(callee.text) ? callee.text : undefined;
    const [first] = partsOf(args);
    const module = stringText(first ?? null);
    if (callee.type === 'super' && fqn !== undefined)
      give({ owner: `${fqn}super`, name: '' }, args);
    if (called === 'eval') escapeAll();
    // Any function given a file's specifier may load it (`module.require`, a variable given `require`).
    const isLoad =
      called === 'require' ? !listed.has(spanKey(node)) : /^\.\.?\//.test(module ?? '');
    if (module !== undefined && isLoad) escapeModule(module);
    if (first !== undefined && isWhole(first) && callee.text === 'Object.defineProperty') {
      readAs(first);
    }
    readAs(callee);
    // The grammar reads `new C!(a)` as a call of `(new C)!`.
    const isCut =
      callee.type === 'new_expression' && callee.childForFieldName('arguments') === null;
    const made = isCut ? namedBy(callee.childForFieldName('constructor') ?? callee) : undefined;
    if (made !== undefined) give(made, args);
  };
  /**
   * A statement's value is dropped, so `C;` and `require('m');` are no more than a READ; and in
   * `exports.N = V;` and `module.exports = V;` the file's export table has what V names.
   */
  const readStatement = (statement: SyntaxNode): void => {
    let [node] = partsOf(statement);
    readAs(node);
    if (node?.type === 'call_expression') listed.add(spanKey(node));
    if (node?.type !== 'assignment_expression') return;
    while (node?.type === 'assignment_expression') {
      if (!EXPORTS.test(node.childForFieldName('left')?.text ?? '')) return;
      node = unwrap(node.childForFieldName('right') ?? root);
    }
    if (node === undefined || !isFree('exports') || !isFree('module') || !isInScript()) return;
    const held = node.type === 'object' ? entriesOf(node) : [{ name: '', value: node }];
    for (const { name, value } of held) {
      if (name === undefined || value === undefined) continue;
      const object = propertyOf(value)?.object;
      const given = object?.type === 'call_expression' ? object : value;
      if (given.type === 'call_expression') listed.add(spanKey(given));
      else if (!given.type.endsWith('identifier') || isFree(given.text)) readAs(given);
    }
  };

  const visit = (node: SyntaxNode): void => {
    const { type } = node;
    const field = (name: string): SyntaxNode | null => node.childForFieldName(name);
    if (UNCLEAR.test(type)) escapeAll(node.text);
    // There the name may be read from the object, as `x.constructor` is.
    if (type === 'with_statement' && /\bconstructor\b/.test(node.text)) add(ANY_CLASS);
    if (UNCLEAR.test(type) || SKIPPED.test(type)) {
      here = { isOff: true };
      return;
    }
    switch (type) {
      case 'identifier':
      case 'shorthand_property_identifier':
      case 'this':
      case 'meta_property':
      case 'member_expression':
      case 'subscript_expression': {
        const { object, name } = propertyOf(node) ?? {};
        if (name !== undefined && !GIVES.test(name)) readAs(object);
        if (read.has(spanKey(node))) break;
        if (isAnyClass(node)) add(ANY_CLASS);
        else escape(namedBy(node));
        if (isWhole(node)) escapeModule(itself);
        // The `this` of a function of no class may be the module's object.
        const isOfThis = object?.type === 'this' && here.isStatic === undefined;
        if (isOfThis && name !== undefined && (own.has(name) || imports.has(name))) {
          escape(exported(name));
        }
        const at = object === undefined ? bindingOf(node.text)?.startIndex : undefined;
        if (at !== undefined) used.add(at);
        break;
      }
      case 'variable_declarator':
      case 'assignment_expression':
      case 'augmented_assignment_expression': {
        const name = field('name') ?? field('left');
        const value = field('value') ?? field('right');
        const object = name === null ? undefined : propertyOf(unwrap(name))?.object;
        if (object !== undefined && !isWhole(object)) keep(namedBy(object), value);
        const isExport = EXPORTS.test(name?.text ?? '');
        if (type === 'assignment_expression' && (object !== undefined || isExport)) readAs(name);
        if (name?.type !== 'identifier' || value === null || !isAnyClass(unwrap(value))) break;
        hold(name);
        readAs(value);
        break;
      }
      case 'pair_pattern':
      case 'shorthand_property_identifier_pattern': {
        const key = field('key') ?? node;
        const name = field('value') ?? node;
        if ((stringText(key) ?? key.text) === 'constructor') hold(name);
        break;
      }
      case 'new_expression': {
        const made = unwrap(field('constructor') ?? node);
        const one = namedBy(made) ?? (made.type === 'this' ? THIS_CLASS : undefined);
        if (one === undefined) break;
        readAs(made);
        give(one, field('arguments'));
        break;
      }
      case 'call_expression':
        readCall(node);
        break;
      case 'binary_expression':
      case 'unary_expression':
        if (type === 'binary_expression' && !READS.test(field('operator')?.text ?? '')) break;
        for (const name of ['left', 'right', 'argument']) readAs(field(name));
        break;
      case 'switch_statement':
      case 'switch_case':
        readAs(field('value'));
        break;
      case 'export_statement':
        if (isDecorated(node)) decorated.add(field('declaration')?.startIndex ?? -1);
        readAs(field('value'));
        if (field('source') !== null) here = { isOff: true };
        break;
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class':
        readClass(node);
        break;
      case 'class_body':
        here = { fqn: here.next, isBody: true };
        break;
      case 'lexical_declaration':
      case 'variable_declaration':
      case 'expression_statement':
        if (importsAt.has(startOf(node))) {
          here = { isOff: true };
          // A default may name any class, and the rest of a module holds all its others.
          if (/=|\.\.\./.test(partsOf(node)[0]?.childForFieldName('name')?.text ?? '')) {
            escapeAll(node.text);
            for (const [, by = ''] of node.text.matchAll(/require\(\s*['"]([^'"]+)/g))
              escapeModule(by);
          }
        } else if (type === 'expression_statement') readStatement(node);
        break;
      default:
        if (here.isBody === true) {
          here = { fqn: here.fqn, isStatic: thisPartsOf(node)?.isStatic };
          if (isClassField(node) && here.isStatic === true)
            keep(ownClass(here.fqn), field('value'));
        } else if (FUNCTION.has(type) && type !== 'arrow_function') here = {};
    }
  };
  return {
    enter: (node) => {
      const before = here;
      if (before.isOff !== true) visit(node);
      return before;
    },
    leave: (place) => {
      here = place;
    },
    uses: () => {
      if ([...holders].some((at) => used.has(at))) add(ANY_CLASS);
      const all = [...found.values()];
      const escaped = new Set(
        all.flatMap(({ member: m }) => (/\(|^super$/.test(m.name) ? [] : [classOf(m)])),
      );
      // After an ESCAPE nothing else the file gives the class matters.
      return all
        .filter(({ member: m }) => !/\([^)]/.test(m.name) || !escaped.has(classOf(m)))
        .map((use) => {
          const { typeFqn, name, by } = use.member;
          const isTold = !changed.has(use.holder ?? '');
          return isTold ? use : { member: entryOf(typeFqn, name, by === undefined ? {} : { by }) };
        });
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
    ...(table?.entries ?? []).flatMap(({ name: type, local = '', module, imported }) => {
      const from = module === undefined ? imports.get(local) : { module, imported };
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
