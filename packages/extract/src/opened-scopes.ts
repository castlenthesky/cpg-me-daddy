// Loop 13, sprint 13Y, TypeScript and TSX: a file's tree with what its namespaces declare as declarations of the
// file's top level, so every later step of an extract walks and links them as it does those. The adapter's `treeFor`
// asks for it before the steps that read top-level statements.
//
// `namespace A { export function f() {} }` compiles to a variable A, and a function whose f it holds. A's statements
// stand where A does, each declaration in a FRAME that names it after A: METHOD `A.f`, SYMBOL `A/f().` (a namespace
// gives no node, loop 13 decision 630). A itself, which code imports, passes on and calls through, is what it
// compiles to, a MEMBER `A` (decision 642): the first declaration of an A that holds a value. Beside a function, a
// class, an enum, an interface or a type alias A there is none: an importer's A is both, and a name with two
// definers answers nothing (decisions 193 and 643). `namespace A.B {}` is A with an exported B in it. Of a
// `declare namespace` only the interfaces and type aliases are read, which `declare` does not change.
//
// In the view a name that a namespace binds reads as one no code spells: `A/f`. What A keeps to itself is out of
// reach through A: `A.g()` reads as `A~.g()`, which names nothing.

import type { SymbolDescriptor } from '@cpg/model';
import type { NameFrame, SyntaxNode } from './contract';
import { made } from './javascript-await';
import { type Binding, directNames, moduleScope, ScopePath } from './local-functions';
import { declarationsOf, isAnyIn } from './typescript-views';
import { copyWith, declaresType, partsOfName, renamedAs, spelledAs } from './view-names';

/** What a statement of the view that stands for one of a namespace is. */
interface Mark {
  /** What it is named after, and itself without this. */
  readonly frame?: NameFrame;
  /** Set on a declaration its namespaces export, up to the file. */
  readonly isExported?: boolean;
  /** Set on one its own namespace does not export. */
  readonly isKept?: boolean;
  /** On a namespace: whether it is a variable, or holds types alone. */
  readonly holds?: 'variable' | 'types' | 'other';
}

/** Beside the nodes, not on them: every step of an extract reads nodes, and each shape more of them slows it. */
const marks = new WeakMap<SyntaxNode, Mark>();

function marked(node: SyntaxNode, mark: Mark): SyntaxNode {
  marks.set(node, mark);
  return node;
}

/** REAL: `LanguageAdapter.nameFrame` of a statement of the file. */
export const frameOf = (node: SyntaxNode): NameFrame | undefined => marks.get(node)?.frame;

/** Whether `node` is a declaration that its namespace does not export: outside it no code reads it. */
export const isKeptMember = (node: SyntaxNode): boolean => marks.get(node)?.isKept === true;

export const isExportedMember = (node: SyntaxNode): boolean => marks.get(node)?.isExported === true;

/** Whether `node` is a namespace that is a variable. */
export const isNamespaceVariable = (node: SyntaxNode): boolean =>
  marks.get(node)?.holds === 'variable';

/** The names of the namespaces that the statements of the view `root` stand in. */
export const namespacesOf = (root: SyntaxNode): ReadonlySet<string> =>
  new Set(
    root.namedChildren.map((child) =>
      (frameOf(child)?.descriptors ?? []).map(({ name }) => name).join('/'),
    ),
  );

/** The names of the namespaces of the view `root` that hold types alone, in each declaration. */
export function typeNamespacesOf(root: SyntaxNode): ReadonlySet<string> {
  const spaces = root.namedChildren.flatMap((child) => {
    const node = child.childForFieldName('declaration') ?? child;
    const holds = marks.get(node)?.holds;
    return holds === undefined ? [] : [{ holds, name: node.childForFieldName('name')?.text ?? '' }];
  });
  const others = new Set(spaces.filter(({ holds }) => holds !== 'types').map(({ name }) => name));
  return new Set(spaces.map(({ name }) => name).filter((name) => !others.has(name)));
}

/** `node` in the place of `statement`: named and exported as it is. */
export function inPlaceOf(statement: SyntaxNode, node: SyntaxNode): SyntaxNode {
  const mark = marks.get(statement);
  if (node === statement || mark === undefined) return node;
  const { frame, ...own } = mark;
  return frame === undefined ? marked(node, own) : framed(marked(node, own), frame.descriptors);
}

/** `node` named after `descriptors`. */
function framed(node: SyntaxNode, descriptors: readonly SymbolDescriptor[]): SyntaxNode {
  if (descriptors.length === 0) return node;
  const outer = made(
    node.type,
    node,
    [node.startIndex, node.endIndex],
    () => node.namedChildren,
    (name) => node.childForFieldName(name),
  );
  return marked(outer, { ...marks.get(node), frame: { descriptors, children: [node] } });
}

const NAMESPACE = /^(?:internal_module|module)$/;
const NAME = /^(?:identifier|shorthand_property_identifier|type_identifier)$/;
const FUNCTION_DECLARATION = /^(?:(?:generator_)?function_declaration|function_signature)$/;
const CLASS_DECLARATION = /^(?:abstract_)?class_declaration$/;
const TYPE_DECLARATION = /^(?:(?:abstract_)?class|interface|type_alias|enum)_declaration$/;
const ERASED = /^(?:interface_declaration|type_alias_declaration|comment)$/;
const VARIABLES = /^(?:lexical|variable)_declaration$/;
const MAY_NAMESPACE = /\b(?:namespace|module)\b/;

/** Whether a namespace merges with a declaration of its name of this type: one name, one declaration. */
const isMergeable = (type: string): boolean =>
  FUNCTION_DECLARATION.test(type) || TYPE_DECLARATION.test(type);

const codeOf = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter(({ type }) => type !== 'comment');

const declarationIn = (statement: SyntaxNode): SyntaxNode =>
  statement.childForFieldName('declaration') ?? statement;

/** What a namespace calls its names in the view, by what they mean: `f()`, `x: T`, and the A of `x: A.T`. */
interface Names {
  readonly values: Map<string, string>;
  readonly types: Map<string, string>;
  readonly spaces: Map<string, string>;
}

type Meaning = keyof Names;

const noNames = (): Names => ({ values: new Map(), types: new Map(), spaces: new Map() });

/** What the nearest of `names` calls `name`. */
const spelledIn = (names: readonly Names[], meaning: Meaning, name: string): string =>
  names.map((each) => each[meaning].get(name)).find((n) => n !== undefined) ?? name;

interface Namespace {
  readonly statement: SyntaxNode;
  /** The name's tokens, outermost first. */
  readonly names: readonly SyntaxNode[];
  readonly body: SyntaxNode;
  readonly isAmbient: boolean;
}

/** The namespace `statement` declares, if any; not a `declare module 'x'` or `declare global`. */
function namespaceIn(statement: SyntaxNode): Namespace | undefined {
  let node: SyntaxNode | undefined = declarationIn(statement);
  const isAmbient = node.type === 'ambient_declaration';
  if (isAmbient || node.type === 'expression_statement') [node] = codeOf(node);
  if (node === undefined || !NAMESPACE.test(node.type)) return undefined;
  const names = partsOfName(node.childForFieldName('name'));
  const body = node.childForFieldName('body');
  return names.length === 0 || body === null ? undefined : { statement, names, body, isAmbient };
}

/** Where statements stand. */
interface Place {
  /** The names in sight, innermost scope first. */
  readonly names: readonly Names[];
  /** The path of the namespace, `/` after each name. */
  readonly path: string;
  readonly descriptors: readonly SymbolDescriptor[];
  readonly isExported: boolean;
  readonly isAmbient: boolean;
}

/** `import name = A.B.f` in the namespace `path`. */
interface Alias {
  readonly names: Names;
  readonly path: string;
  readonly nameNode: SyntaxNode;
  readonly target: readonly string[];
}

class Opening {
  /** The names each namespace path exports, over all its declarations. */
  private readonly exported = new Map<string, Names>();
  private readonly namesOfBody = new Map<number, Names>();
  /** The names to read otherwise, by where they start. */
  private readonly renamed = new Map<number, string>();
  /** The paths that a function, a class, an enum or a type is declared at, which a namespace merges with. */
  private readonly merged = new Set<string>();
  /** The paths that have a MEMBER. */
  private readonly variables = new Set<string>();
  private readonly aliases: Alias[] = [];
  /** The paths of what a namespace declares and does not export, and of what one exports. */
  private readonly kept = new Set<string>();
  private readonly shown = new Set<string>();
  private changes: readonly number[] = [];

  constructor(
    private readonly root: SyntaxNode,
    /** The names that the file's `export { A }` and `export default A` give. */
    private readonly exports: ReadonlySet<string>,
  ) {}

  tree(): SyntaxNode {
    const { root } = this;
    this.declare(root, '', false);
    // Each has the names it exports.
    if (this.exported.size === 0) return root;
    for (const alias of this.aliases) this.readAlias(alias);
    const own = this.namesOfBody.get(root.startIndex) ?? noNames();
    const names = own.values.size > 0 || this.kept.size > 0 ? [own] : [];
    const top = { names, path: '', descriptors: [], isExported: true, isAmbient: false };
    const parts = root.namedChildren.map((statement) => this.open(statement, top));
    this.changes = [...this.renamed.keys()].toSorted((a, b) => a - b);
    const statements = parts.flatMap((part) => part());
    return made(root.type, root, [root.startIndex, root.endIndex], () => statements);
  }

  /** Lists the names of the namespace `path` that `body` declares, and of those in it. */
  private declare(body: SyntaxNode, path: string, isAmbient: boolean): void {
    const own = noNames();
    this.namesOfBody.set(body.startIndex, own);
    for (const statement of body.namedChildren) {
      const inner = namespaceIn(statement);
      const isExported = isAmbient || statement.type === 'export_statement';
      const lists = isExported ? [own, this.exportedOf(path)] : [own];
      let declaration = declarationIn(statement);
      if (declaration.type === 'ambient_declaration')
        declaration = codeOf(declaration)[0] ?? declaration;
      if (declaration.type === 'import_alias') {
        const [nameNode, target = null] = codeOf(declaration);
        const parts = partsOfName(target).map(({ text }) => text);
        if (nameNode !== undefined)
          this.aliases.push({ names: own, path, nameNode, target: parts });
        continue;
      }
      if (inner === undefined) {
        for (const [name, bindings] of path === '' ? [] : directNames(declaration)) {
          this.add(lists, 'values', path, name, bindings);
        }
        const nameNode = TYPE_DECLARATION.test(declaration.type)
          ? declaration.childForFieldName('name')
          : null;
        if (nameNode !== null && path !== '') {
          this.add(lists, 'types', path, nameNode.text, [{ nameNode }]);
        }
        const name = declaration.childForFieldName('name')?.text;
        if (name !== undefined && isMergeable(declaration.type)) this.merged.add(path + name);
        continue;
      }
      let at = path;
      let holders = lists;
      // One of types alone hides no value of its name.
      const meanings: readonly Meaning[] = holdsValue(inner.body)
        ? ['spaces', 'values']
        : ['spaces'];
      for (const name of inner.names) {
        if (at !== '') for (const meaning of meanings) this.add(holders, meaning, at, name.text);
        at = `${at}${name.text}/`;
        holders = [this.exportedOf(at)];
      }
      this.declare(inner.body, at, isAmbient || inner.isAmbient);
    }
    if (path === '') return;
    // A `var` in a block of the namespace is the namespace's.
    for (const [name, bindings] of moduleScope(body).bindings ?? []) {
      if (!own.values.has(name) && !own.spaces.has(name))
        this.add([own], 'values', path, name, bindings);
    }
  }

  /** Reads the name of an alias of what a namespace of the file holds as that. */
  private readAlias({ names, path, nameNode, target }: Alias): void {
    const [head = '', ...rest] = target;
    const around = path.split('/').map((_, k, all) =>
      all
        .slice(0, k)
        .map((n) => `${n}/`)
        .join(''),
    );
    const holder = around.findLast((each) => this.exported.has(`${each}${head}/`));
    const parts = [`${holder ?? ''}${head}`, ...rest];
    // Of another file's, and of what a namespace keeps, no name of this file is the one it gives.
    const isOpen = holder !== undefined && !this.isKept(parts);
    const spelled = isOpen ? parts.join('/') : `${nameNode.text}~`;
    if (!isOpen && path === '') return;
    for (const meaning of Object.values(names)) meaning.set(nameNode.text, spelled);
  }

  private add(
    lists: readonly Names[],
    meaning: Meaning,
    path: string,
    name: string,
    bindings: readonly Pick<Binding, 'nameNode'>[] = [],
  ): void {
    for (const list of lists) list[meaning].set(name, path + name);
    const isShown = lists.includes(this.exportedOf(path));
    (isShown ? this.shown : this.kept).add(path + name);
    for (const { nameNode } of bindings) this.renamed.set(nameNode.startIndex, path + name);
  }

  private exportedOf(path: string): Names {
    const names = this.exported.get(path) ?? noNames();
    this.exported.set(path, names);
    return names;
  }

  /** What stands in the place of `statement`, once every name is read. */
  private open(statement: SyntaxNode, place: Place): () => readonly SyntaxNode[] {
    const inner = namespaceIn(statement);
    if (inner !== undefined) return this.openNamespace(inner, place);
    if (declarationIn(statement).type === 'import_alias')
      return () => (place.path === '' ? [statement] : []);
    if (place.names.length === 0) return () => [statement];
    this.read(statement, place.names, new ScopePath());
    return () => (place.path === '' ? [this.view(statement)] : this.memberOf(statement, place));
  }

  private openNamespace(
    { statement, names, body, isAmbient }: Namespace,
    place: Place,
  ): () => readonly SyntaxNode[] {
    const isExported =
      place.isExported &&
      (place.isAmbient ||
        statement.type === 'export_statement' ||
        (place.path === '' && this.exports.has(names[0]?.text ?? '')));
    const husks: SyntaxNode[] = [];
    let { path, descriptors, names: inSight } = place;
    const isValue = holdsValue(body);
    const isDeclared = isAmbient || place.isAmbient;
    for (const nameNode of names) {
      const spelled = path + nameNode.text;
      const isVariable =
        isValue && !isDeclared && !this.merged.has(spelled) && !this.variables.has(spelled);
      if (isVariable) this.variables.add(spelled);
      const holds = isVariable ? 'variable' : isValue ? 'other' : 'types';
      if (isVariable || path === '') {
        husks.push(framed(husk(statement, nameNode, spelled, { holds, isExported }), descriptors));
      }
      descriptors = [...descriptors, { kind: 'namespace', name: nameNode.text }];
      path = `${spelled}/`;
      inSight = [this.exportedOf(path), ...inSight];
    }
    const own = this.namesOfBody.get(body.startIndex) ?? noNames();
    const within: Place = {
      names: [own, ...inSight],
      path,
      descriptors,
      isExported,
      isAmbient: isDeclared,
    };
    const parts = body.namedChildren.map((each) => this.open(each, within));
    return () => [...husks, ...parts.flatMap((part) => part())];
  }

  /** The statement `statement` of a namespace, each of its declarators apart. */
  private memberOf(
    statement: SyntaxNode,
    { descriptors, isAmbient, isExported }: Place,
  ): readonly SyntaxNode[] {
    const declaration = declarationIn(statement);
    if (isAmbient && !ERASED.test(declaration.type)) return [];
    const isDeclaration = isMergeable(declaration.type) || VARIABLES.test(declaration.type);
    // An `import` or `export` of another module, which no namespace may hold, is not read.
    const isCode = !/^(?:im|ex)port_statement$/.test(statement.type);
    if (!isDeclaration) return isCode ? [framed(this.view(statement), descriptors)] : [];
    const isKept = !isAmbient && statement === declaration;
    const parts = declarationsOf(declaration);
    return parts.map((part) => {
      // The declaration of an `export` starts where that does, as a module's.
      const span = parts.length === 1 ? statement : part;
      const view = this.view(part);
      const decorators =
        span === part ? [] : statement.namedChildren.filter((c) => c.type === 'decorator');
      const node = made(
        part.type,
        span,
        [span.startIndex, span.endIndex],
        () => [...decorators, ...view.namedChildren],
        (name) => view.childForFieldName(name),
      );
      return framed(marked(node, { isExported: isExported && !isKept, isKept }), descriptors);
    });
  }

  /** Reads each name in `node` that the view spells otherwise. */
  private read(node: SyntaxNode, names: readonly Names[], scopes: ScopePath): void {
    if (NAME.test(node.type)) {
      this.readName(node, this.spelledOf(node, names, scopes));
      return;
    }
    if (node.type === 'nested_type_identifier') {
      const parts = partsOfName(node);
      this.readPath(parts, spelledIn(names, 'spaces', parts[0]?.text ?? ''));
      return;
    }
    const before = scopes.enter(node);
    for (const child of node.namedChildren) this.read(child, names, scopes);
    scopes.path.length = before;
    if (node.type !== 'member_expression') return;
    const parts = partsOfName(node);
    if (parts[0] !== undefined) this.readPath(parts, this.spelledOf(parts[0], names, scopes));
  }

  /** Reads the A of `A.g` as `spelled`, or out of reach when A keeps its g: outside A there is none. */
  private readPath([head, ...rest]: readonly SyntaxNode[], spelled: string | undefined): void {
    if (head === undefined || spelled === undefined) return;
    const isKept = this.isKept([spelled, ...rest.map(({ text }) => text)]);
    if (isKept) this.renamed.set(head.startIndex, `${head.text}~`);
    else this.readName(head, spelled);
  }

  /** Whether a namespace on the way from `head` through `rest` keeps the next name to itself. */
  private isKept([head = '', ...rest]: readonly string[]): boolean {
    let path = head;
    return rest.some((name) => {
      const holder = path;
      path = `${path}/${name}`;
      return this.kept.has(path) && !this.shown.has(path) && !this.merged.has(holder);
    });
  }

  private readName(node: SyntaxNode, spelled: string | undefined): void {
    if (spelled === undefined || spelled === node.text || this.renamed.has(node.startIndex)) return;
    this.renamed.set(node.startIndex, spelled);
  }

  /** What the name `node` reads as; undefined when the code around it binds the name. */
  private spelledOf(
    node: SyntaxNode,
    names: readonly Names[],
    scopes: ScopePath,
  ): string | undefined {
    const { text } = node;
    const isType = node.type === 'type_identifier';
    const scope = isType
      ? scopes.nearest((each) => declaresType(each, text))
      : scopes.binding(text);
    return scope === undefined
      ? spelledIn(names, isType ? 'types' : 'values', text)
      : this.nameOfClass(scope.node, text);
  }

  /** What `name` reads as when it is the class declaration `node`'s own, which binds it in itself too. */
  private nameOfClass(node: SyntaxNode, name: string): string | undefined {
    const own = CLASS_DECLARATION.test(node.type) ? node.childForFieldName('name') : null;
    return own?.text === name ? this.renamed.get(own.startIndex) : undefined;
  }

  private view(node: SyntaxNode): SyntaxNode {
    if (!isAnyIn(this.changes, node.startIndex, node.endIndex)) return node;
    if (!NAME.test(node.type)) return copyWith(node, (child) => this.view(child));
    const spelled = this.renamed.get(node.startIndex);
    return spelled === undefined ? node : renamedAs(node, spelled);
  }
}

/** Whether TypeScript makes a variable of a namespace with this body. */
function holdsValue(body: SyntaxNode): boolean {
  return body.namedChildren.some((statement) => {
    const inner = namespaceIn(statement);
    if (inner !== undefined) return holdsValue(inner.body);
    const { type } = declarationIn(statement);
    // An alias is a value only when the namespace exports it.
    return !ERASED.test(type) && (type !== 'import_alias' || statement.type === 'export_statement');
  });
}

/** The namespace whose name is `nameNode`, without its body. */
function husk(
  statement: SyntaxNode,
  nameNode: SyntaxNode,
  spelled: string,
  mark: Mark,
): SyntaxNode {
  const span = [statement.startIndex, statement.endIndex] as const;
  const name = spelledAs(nameNode, 'identifier', spelled, nameNode.text);
  const node = made(
    'internal_module',
    statement,
    span,
    () => [name],
    (field) => (field === 'name' ? name : null),
  );
  marks.set(node, mark);
  if (statement.type !== 'export_statement') return node;
  // The file's own export table reads its `export` statements.
  return spelled.includes('/')
    ? node
    : made(
        'export_statement',
        statement,
        span,
        () => [node],
        (field) => (field === 'declaration' ? node : null),
      );
}

/** REAL: the tree under `root`, whose `export { A }` statements name `exports`; `root` when it has no namespace. */
export const openScopes = (root: SyntaxNode, exports: () => readonly string[]): SyntaxNode =>
  MAY_NAMESPACE.test(root.text) ? new Opening(root, new Set(exports())).tree() : root;
