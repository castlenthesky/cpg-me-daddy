// Loop 13, sprint 13S (loop 13 decisions 595 and 617), TypeScript, TSX and JavaScript: a file's tree with each class
// expression outside its functions read as a class declaration at the top level, so every later step of an
// extract walks and links it as it does a declared class. `treeFor` of both adapters ends here.
//
// ECMA-262 15.7.14 and 15.7.15: `class K {..}` is `let K = class K {..}`, so:
// - IS K: `const K = class {..}` (`let`, `var`, one of several, through parentheses and `satisfies`; whatever
//   the class's own name), with no type annotation, K declared once and, unless the class's own name is K,
//   never written again: the statement reads as `class K {..}`: SYMBOL `K#`, no MEMBER. An unnamed (or
//   parenthesised) `export default class` is the class `default`, as a function there is the METHOD `default`.
// - HAS A NAME OF ITS OWN: any other: `module.exports = class` is `module.exports#`, `X.prototype.Y = class`
//   `X.prototype.Y#`, and one that no property path names `class.N#` (sprint 13R's name for one in a function),
//   `~1` after a second. Its declaration stands before the statement, and in its place a name no code spells
//   (`typeNameIn`: `exports/K`).
//
// NAMES. A class's own name, inside it, reads as what the class is now called, and `this` around it, in a static
// member, as the class that is. Out of reach of the declaration, and read as `n~`, which nothing answers: a name
// that a scope around the class binds (a block, a catch, an unnamed function), any other `this` around it, and the
// own name of a class that IS K where a scope inside the class binds K. Each keeps the text the code has
// (`writtenText`). The computed names of the members run where the class stands (15.7.14), so they stay in its
// place, with the names and the `this` there. So does the whole of a class that holds such a name or `this`, for the
// steps that ask what the code does to a name: after `{ const o = { a() {} }; use(class { m() { o.a = q; } }) }`
// `o.a` may be q. No step finds a member, a call or a use there: those are the declaration's.
//
// In a statement that the grammar gave up on (an ERROR; FILE.syntax_error tells) only a class that IS K is read,
// as a declared class there is; `nestedDeclarations` gives nothing of such a statement. Not read: a class in a
// TypeScript `namespace` or in a class declared in a block, whose declarations no step walks.

import { makeSymbolFqn, type SymbolDescriptor, typeNameIn, type WorkspacePath } from '@cpg/model';
import { computedNamesIn, isClassField, isStatic, memberNameOf } from './class-this';
import type { LanguageAdapter, NestedDeclaration, SyntaxNode, TypeDeclInfo } from './contract';
import { copy, isSame, made } from './javascript-await';
import { moduleScope, type Scope, ScopePath, writesIn } from './local-functions';

/** What the adapter reads of a tree. */
export interface ClassReader {
  readonly classify: LanguageAdapter['classify'];
  readonly nestedDeclarations: NonNullable<LanguageAdapter['nestedDeclarations']>;
  /** The node type of a class declaration's name. */
  readonly nameType: 'type_identifier' | 'identifier';
}

/** What a class with a name of its own is called. */
export interface OwnSymbol {
  readonly name: string;
  readonly descriptors: readonly SymbolDescriptor[];
}

interface Lift {
  /** The class expression. */
  readonly node: SyntaxNode;
  /** The statement of the file that holds it. */
  readonly statement: SyntaxNode;
  /** What the view's code reads it as: `K`, `default` or `typeNameIn` its own SYMBOL. */
  readonly spelled: string;
  readonly nameNode: SyntaxNode;
  /** What its declaration takes the place of; undefined when it stands before the statement. */
  readonly whole?: SyntaxNode;
  /** The declarator it is the value of, when it IS K. */
  readonly declarator?: SyntaxNode;
  readonly symbol?: OwnSymbol;
}

const CLASS_DECLARATION = /^(?:abstract_)?class_declaration$/;
/** What the text of each node that holds a class matches. */
const CLASS = /\bclass\b/;
const NAME = /^(?:identifier|shorthand_property_identifier|type_identifier)$/;
const OWN_THIS =
  /^(?:method_definition|(?:public_)?field_definition|class_static_block|(?:generator_)?function\w*)$/;
/** The parts of a member that run around its class. */
const OUTSIDE = /^(?:computed_property_name|decorator)$/;
const TYPE_DECLARATION = /^(?:interface|type_alias|enum|(?:abstract_)?class)_declaration$/;

/** A node of the view, with what the tree does not have. */
interface ViewNode extends SyntaxNode {
  /** The text the code has here. */
  readonly written?: string;
  /** Set on what stands in the place of a class expression. */
  readonly isClass?: true;
  /** Set on a class declaration of the view with a SYMBOL of its own. */
  readonly symbol?: OwnSymbol;
  /** Set on the name of one that has none in the code. */
  readonly isUnnamed?: true;
  /** Set on the name of one that has another in the code, inside it: that name. */
  readonly inside?: string;
}

/** Whether `node` stands in the place of a class expression. */
export const standsForClass = (node: ViewNode): boolean => node.isClass === true;

/** The SYMBOL of its own a class declaration of this view has, if any. */
export const symbolOfClass = (node: ViewNode): OwnSymbol | undefined => node.symbol;

/** Whether `name` is the place of a name that the class does not have. */
export const isUnnamed = (name: ViewNode): boolean => name.isUnnamed === true;

/** What the class that `name` names is called inside it, when that is another name. */
export const nameInside = (name: ViewNode): string | undefined => name.inside;

/** `node`'s text as the code has it. */
export const writtenText = (node: ViewNode): string => node.written ?? node.text;

const holds = (node: SyntaxNode, inner: SyntaxNode): boolean =>
  node.startIndex <= inner.startIndex && inner.endIndex <= node.endIndex;

const codeOf = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter(({ type }) => type !== 'comment');

/** The class a value is, through parentheses and `satisfies`. */
function classIn(value: SyntaxNode | null): SyntaxNode | undefined {
  let node = value ?? undefined;
  while (node?.type === 'parenthesized_expression' || node?.type === 'satisfies_expression') {
    [node] = codeOf(node);
  }
  return node?.type === 'class' ? node : undefined;
}

/** The computed names of the class `node` that hold code. */
const computedNamesOf = (node: SyntaxNode): readonly SyntaxNode[] =>
  computedNamesIn(node.childForFieldName('body')).filter(
    (name) => !/^(?:string|number)$/.test(codeOf(name)[0]?.type ?? 'string'),
  );

/** The parts of an enum that hold code. */
const valuesOf = (decl: SyntaxNode): readonly SyntaxNode[] =>
  decl.childForFieldName('body')?.namedChildren ?? [];

/** The parts of a class that hold code outside its methods. */
function partsOf(decl: SyntaxNode): readonly SyntaxNode[] {
  const body = decl.childForFieldName('body');
  const members = (body?.namedChildren ?? []).flatMap((member) => {
    const name = memberNameOf(member);
    return [
      ...(isClassField(member) || /^(?:class_static_block|decorator)$/.test(member.type)
        ? [member]
        : []),
      ...(name?.type === 'computed_property_name' ? [name] : []),
      ...member.namedChildren.filter(({ type }) => type === 'decorator'),
    ];
  });
  return [...decl.namedChildren.filter(({ type }) => type !== 'class_body'), ...members];
}

/** Whether `scope` declares the type `name`: a type parameter, or a type of the block or the function's body. */
function declaresType({ kind, node }: Scope, name: string): boolean {
  const block = kind === 'function' ? node.childForFieldName('body') : node;
  const declared = [
    ...(node.childForFieldName('type_parameters')?.namedChildren ?? []),
    ...(block?.type === 'statement_block'
      ? block.namedChildren.filter(({ type }) => TYPE_DECLARATION.test(type))
      : []),
  ];
  return (
    declared.some((part) => part.childForFieldName('name')?.text === name) ||
    (/^(?:abstract_)?class/.test(node.type) && node.childForFieldName('name')?.text === name)
  );
}

/** A name that reads as `text`. */
const spelledAs = (node: SyntaxNode, type: string, text: string, written: string): ViewNode => ({
  type,
  startIndex: node.startIndex,
  endIndex: node.endIndex,
  startPosition: node.startPosition,
  endPosition: node.endPosition,
  text,
  namedChildren: [],
  childForFieldName: () => null,
  written,
});

/** The place of the name that the class `node` does not have. */
function placeOfName(node: SyntaxNode): SyntaxNode {
  const { startIndex, startPosition } = node;
  const { length } = 'class';
  const endPosition = { ...startPosition, column: startPosition.column + length };
  return {
    ...spelledAs(node, 'class', 'class', 'class'),
    endIndex: startIndex + length,
    endPosition,
  };
}

/** Whether one of the sorted `places` is in the code from `from` to `to`. */
function isAnyIn(places: readonly number[], from: number, to: number): boolean {
  let [low, high] = [0, places.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((places[middle] ?? 0) < from) low = middle + 1;
    else high = middle;
  }
  return (places[low] ?? Infinity) < to;
}

class Lifting {
  private readonly lifts: Lift[] = [];
  private readonly byStart = new Map<number, Lift>();
  /** By where the statement that holds them starts. */
  private readonly byStatement = new Map<number, Lift[]>();
  /** Where the declarators of classes that ARE K start. */
  private readonly declarators = new Set<number>();
  private readonly taken = new Set<string>();
  /** The names to read otherwise, by where they start. */
  private readonly renamed = new Map<number, string>();
  /** Where the computed names that stay in the place of their class start. */
  private readonly kept = new Set<number>();
  /** Where each name in a class that a scope around it binds stands, and each `this` around it. */
  private outers: number[] = [];
  private readonly names: Scope;
  private written: ReadonlySet<string> | undefined;
  /** Where the view differs from the tree, in order. */
  private changes: readonly number[] = [];

  constructor(
    private readonly root: SyntaxNode,
    private readonly path: WorkspacePath,
    private readonly reader: ClassReader,
  ) {
    this.names = moduleScope(root);
  }

  tree(): SyntaxNode {
    for (const statement of this.root.namedChildren) this.find(statement);
    if (this.lifts.length === 0) return this.root;
    for (const lift of this.lifts) this.readNames(lift);
    const places = this.lifts.map(({ node, declarator }) => (declarator ?? node).startIndex);
    this.outers = this.outers.toSorted((a, b) => a - b);
    this.changes = [...places, ...this.renamed.keys(), ...this.kept].toSorted((a, b) => a - b);
    const statements = this.root.namedChildren.flatMap((statement) => this.statementsOf(statement));
    const { root } = this;
    return made('program', root, [root.startIndex, root.endIndex], () => statements);
  }

  private find(statement: SyntaxNode): void {
    if (!CLASS.test(statement.text)) return;
    const declaration = statement.childForFieldName('declaration') ?? statement;
    if (CLASS_DECLARATION.test(declaration.type)) {
      // `@d export class X {}`: the decorators are the export's.
      const before = statement.namedChildren.filter(({ type }) => type === 'decorator');
      this.findIn([...before, ...partsOf(declaration)], statement);
      return;
    }
    if (declaration.type === 'enum_declaration') {
      this.findIn(valuesOf(declaration), statement);
      return;
    }
    const info = this.reader.classify(statement, 'MODULE');
    if (info?.declares === 'METHOD' || info?.declares === 'TYPE_DECL') return;
    if (info?.declares === 'MEMBER' && info.value === undefined) return;
    for (const lift of this.namedBy(statement, declaration)) this.add(lift);
    this.findIn([statement], statement);
  }

  private add(lift: Lift): void {
    this.lifts.push(lift);
    this.byStart.set(lift.node.startIndex, lift);
    this.taken.add(lift.spelled);
    const { startIndex } = lift.statement;
    const beside = this.byStatement.get(startIndex);
    if (beside === undefined) this.byStatement.set(startIndex, [lift]);
    else beside.push(lift);
    if (lift.declarator !== undefined) this.declarators.add(lift.declarator.startIndex);
    if (lift.symbol !== undefined) {
      for (const name of computedNamesOf(lift.node)) this.kept.add(name.startIndex);
    }
    this.findIn(partsOf(lift.node), lift.statement);
  }

  /** The classes that ARE what `statement` declares. */
  private namedBy(statement: SyntaxNode, declaration: SyntaxNode): readonly Lift[] {
    const exported = classIn(statement.childForFieldName('value'));
    if (statement.type === 'export_statement' && exported !== undefined) {
      const nameNode = placeOfName(exported);
      return [{ node: exported, statement, spelled: 'default', nameNode, whole: exported }];
    }
    if (!/^(?:lexical|variable)_declaration$/.test(declaration.type)) return [];
    const declarators = declaration.namedChildren.filter((c) => c.type === 'variable_declarator');
    const isSole = declarators.length === 1;
    // The names an `export` of several gives are read from its declarators.
    if (!isSole && statement !== declaration) return [];
    return declarators.flatMap((declarator) => {
      const node = classIn(declarator.childForFieldName('value'));
      const nameNode = declarator.childForFieldName('name');
      if (node === undefined || nameNode?.type !== 'identifier') return [];
      if (declarator.childForFieldName('type') !== null || !this.isOnly(nameNode.text, node))
        return [];
      const spelled = nameNode.text;
      const whole = isSole ? { whole: declaration } : {};
      return [{ node, statement, spelled, nameNode, declarator, ...whole }];
    });
  }

  /** Whether the file's name K is the class `node` and nothing else. */
  private isOnly(name: string, node: SyntaxNode): boolean {
    const isDeclaredOnce =
      this.names.bindings?.get(name)?.length === 1 &&
      this.names.annexB?.has(name) !== true &&
      !this.root.namedChildren.some((statement) => {
        const declaration = statement.childForFieldName('declaration') ?? statement;
        return (
          /^(?:interface|type_alias)_declaration$/.test(declaration.type) &&
          declaration.childForFieldName('name')?.text === name
        );
      });
    if (!isDeclaredOnce) return false;
    if (node.childForFieldName('name')?.text === name) return true;
    this.written ??= writesIn(this.root, new ScopePath());
    return !this.written.has(name);
  }

  /** Adds each class expression that `parts` hold outside a function. */
  private findIn(parts: readonly SyntaxNode[], statement: SyntaxNode): void {
    for (const part of parts) {
      for (const { node, type, assigned } of this.reader.nestedDeclarations(part)) {
        if (type === undefined || this.liftAt(node) !== undefined) continue;
        const symbol = this.symbolOf(type, assigned);
        const spelled = this.nameOf(symbol.descriptors);
        const isPath = symbol.descriptors[0]?.name !== 'class';
        const nameNode =
          (isPath ? assigned?.name : undefined) ?? type.nameNode ?? placeOfName(node);
        this.add({ node, statement, spelled, nameNode, symbol });
      }
    }
  }

  private symbolOf(type: TypeDeclInfo, assigned: NestedDeclaration['assigned']): OwnSymbol {
    const place = assigned === undefined || assigned.path[0] === 'this' ? [] : assigned.path;
    const name = place.length > 0 && assigned !== undefined ? assigned.name.text : type.name;
    const terms = (place.length > 0 ? place : ['class']).map((term): SymbolDescriptor => ({
      kind: 'term',
      name: term,
    }));
    for (let k = 0; ; k++) {
      const own: SymbolDescriptor = { kind: 'type', name: k === 0 ? name : `${name}~${String(k)}` };
      const descriptors = [...terms, own];
      if (!this.taken.has(this.nameOf(descriptors))) return { name, descriptors };
    }
  }

  private nameOf(descriptors: readonly SymbolDescriptor[]): string {
    const { path } = this;
    const moduleFqn = makeSymbolFqn({ form: 'local', path, descriptors: [] });
    return typeNameIn(moduleFqn, makeSymbolFqn({ form: 'local', path, descriptors }), '');
  }

  /** Whether `node` is a computed name that stays in the place of its class. */
  private isKept(node: SyntaxNode): boolean {
    return node.type === 'computed_property_name' && this.kept.has(node.startIndex);
  }

  private liftAt(node: SyntaxNode): Lift | undefined {
    return node.type === 'class' ? this.byStart.get(node.startIndex) : undefined;
  }

  /** The class of this view that `scope` binds `name` to and nothing else. */
  private classOf(scope: Scope, name: string): Lift | undefined {
    if (scope.kind === 'name') return this.liftAt(scope.node);
    const [only, other] = scope.bindings?.get(name) ?? [];
    const node = classIn(only?.declarator?.childForFieldName('value') ?? null);
    if (node === undefined || other !== undefined) return undefined;
    scope.writes ??= writesIn(scope.node);
    return scope.writes.has(name) ? undefined : this.liftAt(node);
  }

  /** Reads the names in the class `lift` that its declaration would read otherwise (NAMES, above). */
  private readNames(lift: Lift): void {
    const scopes = new ScopePath();
    /** What `this` is around the class, when that is not the module's, and the class around it. */
    let self: string | undefined;
    let holder: string | undefined;
    /** Whether the declaration of another of these classes holds it, and the one that was reached last. */
    let isHeld = false;
    let wasHeld = false;
    let at = lift.statement;
    while (!isSame(at, lift.node)) {
      const other = this.liftAt(at);
      if (other !== undefined) [wasHeld, isHeld] = [isHeld, true];
      else if (this.isKept(at)) isHeld = wasHeld;
      if (other !== undefined) holder = other.spelled;
      else if (CLASS_DECLARATION.test(at.type)) holder = at.childForFieldName('name')?.text;
      scopes.enter(at);
      const { type } = at;
      const isStaticPart = type === 'class_static_block' || (isClassField(at) && isStatic(at));
      const next = at.namedChildren.find((child) => holds(child, lift.node));
      if (next === undefined) return;
      if (OWN_THIS.test(type) && !OUTSIDE.test(next.type)) {
        self = isStaticPart ? (holder ?? 'this~') : 'this~';
      }
      at = next;
    }
    const around = scopes.path.length;
    const own = lift.node.childForFieldName('name');
    /** Whether a scope in the class binds `name`. Its own name is no such scope: the view reads another there. */
    const hides = (name: string): boolean => {
      const scope = scopes.binding(name);
      if (scope === undefined || isSame(scope.node, lift.node)) return false;
      return scopes.path.indexOf(scope) >= around;
    };

    const read = (node: SyntaxNode): void => {
      const { text } = node;
      const scope =
        node.type === 'type_identifier'
          ? scopes.path.findLast((each) => declaresType(each, text))
          : scopes.binding(text);
      if (scope === undefined) return;
      const spelled = this.classOf(scope, text)?.spelled;
      if (spelled === text) return;
      if (spelled !== undefined) {
        this.renamed.set(node.startIndex, hides(spelled) ? `${text}~` : spelled);
        return;
      }
      const index = scopes.path.indexOf(scope);
      if (index >= around || (index === 0 && CLASS_DECLARATION.test(scope.node.type))) return;
      this.renamed.set(node.startIndex, `${text}~`);
      this.outers.push(node.startIndex);
    };
    const visit = (node: SyntaxNode, isOuter: boolean): void => {
      if (own !== null && isSame(node, own)) return;
      const isLift = isSame(node, lift.node);
      // The names of its members run around it: they are read with the class that holds it, if any.
      if (isLift || !this.isKept(node)) {
        // A `with` in a class, which no engine runs, hides no name.
        const isWith = node.type === 'with_statement';
        const before = isWith ? scopes.path.length : scopes.enter(node);
        const other = isLift ? undefined : this.liftAt(node);
        if (other !== undefined) {
          for (const name of computedNamesOf(node)) visitChildren(name, isOuter);
        } else if (NAME.test(node.type)) read(node);
        else if (node.type === 'this' && isOuter && self !== undefined) {
          this.renamed.set(node.startIndex, hides(self) ? 'this~' : self);
          this.outers.push(node.startIndex);
        } else visitChildren(node, isOuter);
        scopes.path.length = before;
      }
    };
    const visitChildren = (node: SyntaxNode, isOuter: boolean): void => {
      const isInner = OWN_THIS.test(node.type);
      for (const child of node.namedChildren) {
        visit(child, isOuter && (!isInner || OUTSIDE.test(child.type)));
      }
    };
    visit(at, true);
    if (lift.symbol !== undefined && !isHeld) this.readOwn(lift, own);
  }

  /** Reads the class's own name in the computed names that stay in the place of `lift`. */
  private readOwn({ node, spelled }: Lift, own: SyntaxNode | null): void {
    const scopes = new ScopePath();
    scopes.enter(node);
    const visit = (part: SyntaxNode): void => {
      const before = scopes.enter(part);
      const isOwn = NAME.test(part.type) && part.text === own?.text;
      if (isOwn && scopes.binding(part.text)?.node === node) {
        this.renamed.set(part.startIndex, spelled);
      }
      for (const child of part.namedChildren) visit(child);
      scopes.path.length = before;
    };
    if (own !== null) for (const name of computedNamesOf(node)) visit(name);
  }

  /** The statements the view has in the place of `statement`. */
  private statementsOf(statement: SyntaxNode): readonly SyntaxNode[] {
    const lifts = this.byStatement.get(statement.startIndex);
    if (lifts === undefined) return [statement];
    const whole = lifts.find((lift) => lift.whole !== undefined);
    const before = lifts
      .filter((lift) => lift !== whole)
      .toSorted((a, b) => a.node.startIndex - b.node.startIndex)
      .map((lift) => this.declarationOf(lift));
    if (whole?.whole === undefined) return [...before, this.view(statement)];
    const declaration = this.declarationOf(whole);
    if (isSame(whole.whole, statement)) return [...before, declaration];
    const { startIndex, endIndex } = statement;
    const value = statement.childForFieldName('value');
    const place = value ?? whole.whole;
    const exported = made(
      statement.type,
      statement,
      [startIndex, endIndex],
      () =>
        statement.namedChildren.map((child) =>
          isSame(child, place) ? declaration : this.view(child),
        ),
      (name) => {
        if (name === 'declaration') return declaration;
        return name === 'value' ? null : statement.childForFieldName(name);
      },
    );
    return [...before, exported];
  }

  private declarationOf(lift: Lift): SyntaxNode {
    const { node, nameNode, symbol, declarator } = lift;
    const own = node.childForFieldName('name');
    const span = lift.whole ?? declarator ?? node;
    const name: ViewNode = {
      ...spelledAs(nameNode, this.reader.nameType, lift.spelled, nameNode.text),
      ...(nameNode.type === 'class' ? { isUnnamed: true } : {}),
      ...(own !== null && own.text !== lift.spelled ? { inside: own.text } : {}),
    };
    const declaration = made(
      'class_declaration',
      span,
      [span.startIndex, span.endIndex],
      () => [
        name,
        ...node.namedChildren
          .filter((child) => own === null || !isSame(child, own))
          .map((child) => this.view(child)),
      ],
      (field) => {
        if (field === 'name') return name;
        const child = node.childForFieldName(field);
        return child === null ? null : this.view(child);
      },
    );
    return symbol === undefined ? declaration : Object.assign(declaration, { symbol });
  }

  private view(node: ViewNode): ViewNode {
    const { startIndex, endIndex } = node;
    if (!isAnyIn(this.changes, startIndex, endIndex)) return node;
    const lift = this.liftAt(node);
    if (lift !== undefined) {
      const written = lift.symbol?.name ?? lift.spelled;
      const namedChildren = [
        ...computedNamesOf(node).map((name) =>
          copy(name, name.startIndex, (child) => this.view(child)),
        ),
        ...(isAnyIn(this.outers, startIndex, endIndex) ? [this.inPlace(node)] : []),
      ];
      const place = spelledAs(node, 'identifier', lift.spelled, written);
      return { ...place, namedChildren, isClass: true };
    }
    if (this.isKept(node)) return spelledAs(node, node.type, node.text, node.text);
    const renamed = this.renamed.get(startIndex);
    if (renamed !== undefined && node.type === 'shorthand_property_identifier') {
      // `{ N }` is `{ N: N }`: the property keeps its name.
      const key = spelledAs(node, 'property_identifier', node.text, node.text);
      const value = spelledAs(node, 'identifier', renamed, node.text);
      return made(
        'pair',
        node,
        [startIndex, endIndex],
        () => [key, value],
        (name) => (name === 'key' ? key : name === 'value' ? value : null),
      );
    }
    if (renamed !== undefined && (node.type === 'this' || NAME.test(node.type))) {
      return spelledAs(node, node.type === 'this' ? 'identifier' : node.type, renamed, node.text);
    }
    if (node.type === 'variable_declarator' && this.declarators.has(startIndex)) {
      // One of several: what the others declare is read as before.
      return made(node.type, node, [startIndex, endIndex], () => []);
    }
    return this.copyOf(node, (child) => this.view(child));
  }

  private copyOf(node: SyntaxNode, read: (child: SyntaxNode) => ViewNode): ViewNode {
    const seen = copy(node, node.startIndex, read);
    const object: ViewNode | null =
      node.type === 'member_expression' ? seen.childForFieldName('object') : null;
    if (object?.written === undefined) return seen;
    // Several steps read `N.f` by its text.
    const text = object.text + node.text.slice(object.endIndex - node.startIndex);
    return Object.defineProperties(seen, { text: { value: text }, written: { value: node.text } });
  }

  /**
   * The class `node` as the code there reads it: a name that a scope around it binds, and `this` around it, are
   * what they are there. So every step that asks what the code does to a name finds it where the name is bound.
   * It has no `body` for one that reads a class's members.
   */
  private inPlace(node: SyntaxNode): SyntaxNode {
    const { startIndex, endIndex, type } = node;
    if (!isAnyIn(this.changes, startIndex, endIndex)) return node;
    if (type === 'this' || NAME.test(type)) {
      return isAnyIn(this.outers, startIndex, endIndex) ? node : this.view(node);
    }
    const seen = this.copyOf(node, (child) => this.inPlace(child));
    if (type !== 'class') return seen;
    const childForFieldName: SyntaxNode['childForFieldName'] = (name) =>
      name === 'body' ? null : node.childForFieldName(name);
    return Object.assign(seen, { childForFieldName });
  }
}

/** REAL: the tree under `root`, the file `path`'s; `root` itself when it holds no such class. */
export function liftClasses(
  root: SyntaxNode,
  path: WorkspacePath,
  reader: ClassReader,
): SyntaxNode {
  return root.type === 'program' && CLASS.test(root.text)
    ? new Lifting(root, path, reader).tree()
    : root;
}
