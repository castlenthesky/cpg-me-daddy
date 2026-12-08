// Python's dotted-site rule (controller decision 278; C-EXTRACT and RefSite.boundLocally): whether
// the FIRST name part of a dotted call or base site may be bound, at that site, by something other
// than the import python-path reads. REAL. The helpers come from python.ts (no import cycle).
import type { SyntaxNode } from '@cpg/parse';
import type { BuiltinReach } from './contract';

export interface DottedReaders {
  /**
   * The bindings of a region (python.ts's collectScopeBindings), imports flagged, and an annotated
   * assignment with no value flagged `annotationOnly` (decision 347f Q2; decision 278's rule counts it
   * as any other binding, builtinReach does not in a module or class body).
   */
  bindings(region: SyntaxNode): readonly {
    readonly name: string;
    readonly imported: boolean;
    readonly annotationOnly?: true;
  }[];
  parameterNames(params: SyntaxNode | null): readonly string[];
  typeParameterNames(node: SyntaxNode | null): readonly string[];
  targetNames(node: SyntaxNode | null): readonly string[];
}

type Kind = 'module' | 'function' | 'lambda' | 'comprehension' | 'class' | 'typeParams';

interface Scope {
  readonly kind: Kind;
  readonly nonImport: ReadonlySet<string>;
  readonly imported: ReadonlySet<string>;
  readonly globals: ReadonlySet<string>;
  readonly nonlocals: ReadonlySet<string>;
}

const COMPREHENSIONS: ReadonlySet<string> = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);

const EMPTY: ReadonlySet<string> = new Set();

/** The names a region's global and nonlocal statements declare, not entering nested scopes. */
function declarations(region: SyntaxNode): { globals: Set<string>; nonlocals: Set<string> } {
  const globals = new Set<string>();
  const nonlocals = new Set<string>();
  const walk = (node: SyntaxNode): void => {
    if (node.type === 'ERROR') return;
    if (
      node.type === 'function_definition' ||
      node.type === 'class_definition' ||
      node.type === 'lambda'
    ) {
      return;
    }
    if (node.type === 'global_statement' || node.type === 'nonlocal_statement') {
      const into = node.type === 'global_statement' ? globals : nonlocals;
      for (const child of node.namedChildren) {
        if (child.type === 'identifier' && child.text !== '') into.add(child.text);
      }
      return;
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(region);
  return { globals, nonlocals };
}

function hasWildcard(root: SyntaxNode): boolean {
  const walk = (node: SyntaxNode): boolean => {
    if (node.type === 'wildcard_import') return true;
    if (
      node.type === 'function_definition' ||
      node.type === 'class_definition' ||
      node.type === 'lambda'
    ) {
      return false;
    }
    return node.namedChildren.some(walk);
  };
  return walk(root);
}

const within = (outer: SyntaxNode, node: SyntaxNode): boolean =>
  outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

const sameNode = (a: SyntaxNode | null, b: SyntaxNode): boolean =>
  a !== null && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;

/** The named child of `node` whose range holds `target` (children are in source order). */
function childHolding(node: SyntaxNode, target: SyntaxNode): SyntaxNode | undefined {
  const children = node.namedChildren;
  let lo = 0;
  let hi = children.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const child = children[mid];
    if (child === undefined) return undefined;
    if (target.startIndex < child.startIndex) hi = mid - 1;
    else if (target.endIndex > child.endIndex) lo = mid + 1;
    else return within(child, target) ? child : undefined;
  }
  return undefined;
}

const keyOf = (kind: Kind, node: SyntaxNode): string =>
  `${kind}:${String(node.startIndex)}:${String(node.endIndex)}`;

export function dottedFirstPartBound(
  root: SyntaxNode,
  readers: DottedReaders,
): (node: SyntaxNode, name: string) => boolean {
  const scopes = new Map<string, Scope>();
  const cached = (key: string, make: () => Scope): Scope => {
    let scope = scopes.get(key);
    if (scope === undefined) {
      scope = make();
      scopes.set(key, scope);
    }
    return scope;
  };

  /** A scope whose names come from a region's own statements (plus given extras). */
  const regionScope = (
    kind: Kind,
    node: SyntaxNode,
    region: SyntaxNode | null,
    extras: readonly string[],
  ): Scope =>
    cached(keyOf(kind, node), () => {
      const nonImport = new Set<string>(extras);
      const imported = new Set<string>();
      let globals: ReadonlySet<string> = EMPTY;
      let nonlocals: ReadonlySet<string> = EMPTY;
      if (region !== null) {
        for (const binding of readers.bindings(region)) {
          (binding.imported ? imported : nonImport).add(binding.name);
        }
        const declared = declarations(region);
        globals = declared.globals;
        nonlocals = declared.nonlocals;
      }
      return { kind, nonImport, imported, globals, nonlocals };
    });

  const moduleScope = regionScope('module', root, root, []);
  const wildcard = hasWildcard(root);

  const functionScope = (node: SyntaxNode): Scope =>
    regionScope('function', node, node.childForFieldName('body'), [
      ...readers.typeParameterNames(node.childForFieldName('type_parameters')),
      ...readers.parameterNames(node.childForFieldName('parameters')),
    ]);
  const lambdaScope = (node: SyntaxNode): Scope =>
    regionScope('lambda', node, node.childForFieldName('body'), [
      ...readers.parameterNames(node.childForFieldName('parameters')),
    ]);
  const classScope = (node: SyntaxNode): Scope =>
    regionScope('class', node, node.childForFieldName('body'), []);
  const typeParamsScope = (node: SyntaxNode): Scope =>
    regionScope('typeParams', node, null, [
      ...readers.typeParameterNames(node.childForFieldName('type_parameters')),
    ]);
  const comprehensionScope = (node: SyntaxNode): Scope =>
    cached(keyOf('comprehension', node), () => {
      const nonImport = new Set<string>();
      for (const child of node.namedChildren) {
        if (child.type !== 'for_in_clause') continue;
        for (const name of readers.targetNames(child.childForFieldName('left'))) {
          nonImport.add(name);
        }
      }
      return {
        kind: 'comprehension',
        nonImport,
        imported: EMPTY,
        globals: EMPTY,
        nonlocals: EMPTY,
      };
    });

  /** The scopes containing `node`, innermost first, the module last. */
  function chainOf(node: SyntaxNode): Scope[] {
    const chain: Scope[] = [moduleScope];
    let current: SyntaxNode | undefined = root;
    while (current !== undefined) {
      const child = childHolding(current, node);
      if (child === undefined) break;
      switch (current.type) {
        case 'function_definition':
          if (sameNode(current.childForFieldName('body'), child))
            chain.push(functionScope(current));
          break;
        case 'lambda':
          if (sameNode(current.childForFieldName('body'), child)) chain.push(lambdaScope(current));
          break;
        case 'class_definition': {
          const hasTypeParams = current.childForFieldName('type_parameters') !== null;
          const isBody = sameNode(current.childForFieldName('body'), child);
          const isBases = sameNode(current.childForFieldName('superclasses'), child);
          if ((isBody || isBases) && hasTypeParams) chain.push(typeParamsScope(current));
          if (isBody) chain.push(classScope(current));
          break;
        }
        default:
          if (COMPREHENSIONS.has(current.type)) {
            const first = current.namedChildren.find((c) => c.type === 'for_in_clause');
            const iterable = first?.childForFieldName('right') ?? null;
            if (iterable === null || !within(iterable, node)) {
              chain.push(comprehensionScope(current));
            }
          }
      }
      current = child;
    }
    return chain.toReversed();
  }

  /**
   * Where CPython resolves `name` looking up from chain[from]: a class body counts only when the
   * lookup starts in it; `global` goes to the module, `nonlocal` outward; the module is the default.
   */
  function lookup(chain: readonly Scope[], from: number, name: string, direct: boolean): Scope {
    for (let i = from; i < chain.length; i++) {
      const scope = chain[i];
      if (scope === undefined) break;
      if (scope.kind === 'module') return scope;
      if (scope.kind === 'class' && !(direct && i === from)) continue;
      if (scope.globals.has(name)) return moduleScope;
      if (scope.nonlocals.has(name)) continue;
      if (scope.nonImport.has(name) || scope.imported.has(name)) return scope;
    }
    return moduleScope;
  }

  const bindsAny = (scope: Scope, name: string): boolean =>
    scope.nonImport.has(name) || scope.imported.has(name);

  // What function and class bodies write through `global` and `nonlocal`, found once on demand.
  let globalWrites: Set<string> | undefined;
  const nonlocalWrites = new Map<Scope, Set<string>>();
  function scanWrites(): Set<string> {
    if (globalWrites !== undefined) return globalWrites;
    const writes = new Set<string>();
    globalWrites = writes;
    const visit = (node: SyntaxNode, enclosing: readonly Scope[]): void => {
      let inner = enclosing;
      if (node.type === 'function_definition' || node.type === 'class_definition') {
        const scope = node.type === 'function_definition' ? functionScope(node) : classScope(node);
        for (const name of scope.globals) if (bindsAny(scope, name)) writes.add(name);
        for (const name of scope.nonlocals) {
          if (!bindsAny(scope, name)) continue;
          const target = nonlocalTarget(enclosing, name);
          if (target === undefined) continue;
          const set = nonlocalWrites.get(target) ?? new Set<string>();
          set.add(name);
          nonlocalWrites.set(target, set);
        }
        inner = [scope, ...enclosing];
      }
      for (const child of node.namedChildren) visit(child, inner);
    };
    visit(root, []);
    return writes;
  }
  /** The function a `nonlocal name` written in a scope inside `enclosing` (innermost first) reaches. */
  function nonlocalTarget(enclosing: readonly Scope[], name: string): Scope | undefined {
    for (const scope of enclosing) {
      if (scope.kind !== 'function') continue;
      if (scope.nonlocals.has(name)) continue;
      if (scope.globals.has(name)) return undefined;
      if (bindsAny(scope, name)) return scope;
    }
    return undefined;
  }

  return (node, name) => {
    const chain = chainOf(node);
    const target = lookup(chain, 0, name, true);

    // S: the site's own RefSite scope as Pass B gives it; R: S when it imports the name, else the module.
    const inner = chain.findIndex((scope) => scope.kind === 'function');
    let siteIndex = chain.length - 1;
    if (inner >= 0) {
      siteIndex = inner;
    } else {
      const classIndex = chain.findIndex((scope) => scope.kind === 'class');
      const detached = chain.slice(0, Math.max(classIndex, 0)).some((s) => s.kind === 'lambda');
      if (classIndex >= 0 && !detached) siteIndex = classIndex;
    }
    const site = chain[siteIndex];
    const readIndex = site?.imported.has(name) === true ? siteIndex : chain.length - 1;
    const read = chain[readIndex];

    if (target !== read) return true;
    if (target.nonImport.has(name)) return true;
    if (target.kind === 'module' && scanWrites().has(name)) return true;
    if (target.kind === 'function') {
      scanWrites();
      if (nonlocalWrites.get(target)?.has(name) === true) return true;
    }
    if (read?.kind === 'class') {
      const outer = lookup(chain, readIndex + 1, name, false);
      if (outer.kind !== 'module') return true;
      if (bindsAny(outer, name) || wildcard || scanWrites().has(name)) return true;
    }
    return false;
  };
}

/**
 * Python's builtin reach (controller decisions 347e and 347f, BMO-187): `LanguageAdapter.builtinReach`
 * (contract.ts states the answer). It reads the scope model `dottedFirstPartBound` reads: the chain
 * of scopes at the node, innermost first, the module last (a class body only for code directly in
 * it), the `global` and `nonlocal` declarations of each, the module's wildcard imports, and the
 * function and class bodies that write a name through `global`. In a module or class body a name
 * whose every binding there is an annotation with no value is not bound (decision 347f Q2).
 *
 * PASSTHROUGH (BMO-187 RED): answers `'builtin'` everywhere, I11's reading before decision 347e.
 */
export function builtinReach(
  _root: SyntaxNode,
  _readers: DottedReaders,
): (node: SyntaxNode, name: string) => BuiltinReach {
  return () => 'builtin';
}
