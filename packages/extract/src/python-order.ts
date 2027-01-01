// REAL (loop 15, sprint 15H, shapes F and G). Which bindings a Python name read can reach where the name is
// bound more than once, or only below the read: `RefSite.reaches` (C-EXTRACT). A pure syntax pass wired in
// extractor.ts for the `python` grammar: no I/O, no cross-file knowledge.

import { makeSymbolFqn } from '@cpg/model';
import type { BuiltElements } from './builder';
import { buildMethodCfg } from './cfg/build';
import { type Fact, type ReachingFacts, reachingFacts } from './cfg/reaching-facts';
import type { CfgEdge, FlowEvent, MethodCfg, NodeFlow } from './cfg/types';
import { childAround } from './child-around';
import type { PythonReach, RefSite, SymbolElement, SyntaxNode } from './contract';
import {
  collectScopeBindings,
  isTypeCheckingCondition,
  PYTHON_BUILTIN_TYPES,
  PYTHON_BUILTINS,
  pythonStatements,
  scopeReaders,
  withoutImportFallbacks,
} from './python';
import { bindsAny, type Scope, scopeModel } from './python-dotted';
import { pythonFlow } from './python-flow';
import { directly, nodesAt } from './python-local-functions';

/** One place in a module or class body that binds a name, or unbinds it (`del`). */
interface Bind {
  /** The token that binds: a def's name, a target, the import statement. */
  readonly node: SyntaxNode;
  readonly effect: 'binds' | 'may-bind' | 'unbinds';
  /** Where in its own statement the name holds it from; Infinity: only after the statement. */
  readonly from: number;
  readonly reach: PythonReach;
}

/**
 * What a name may hold at a place (`undefined`: nothing, no binding of the body has run), each with the
 * wildcards that ran after it on every way there: with one of them that gives the name, it is hidden.
 */
type State = ReadonlyMap<Bind | undefined, ReadonlySet<Bind>>;

/** A module or class body: statements that run in turn, once. */
interface Body {
  /** The names it binds or annotates, an import fallback left out. */
  readonly names: ReadonlyMap<string, readonly unknown[]>;
  /** What binds a name, in source order; in the module, each `from m import *` too. */
  readonly binds: (name: string) => readonly Bind[];
  /** What a name can hold there by its bindings alone, a wildcard left out. */
  readonly sum: (name: string) => {
    /** The targets, a fallback's left out. */
    readonly targets: ReadonlySet<string>;
    readonly isBound: boolean;
    /** Whether a class body writes it through `global`. */
    readonly isByClass: boolean;
  };
  /**
   * What a name holds at `token`; `isLater`: when the body has ended, for code that `token` defines.
   * Undefined: not known, or no run gets there.
   */
  readonly at: (
    name: string,
    token: SyntaxNode,
    isLater: boolean,
    forTypes: boolean,
  ) => State | undefined;
  /** What a name holds when the body has ended; empty: no run gets there. */
  readonly end: (name: string) => State;
}

/** What a read may be: with `undefined` in its state, it may find none. */
interface Read {
  readonly state: State;
  /** Whose bindings: `mixed` when a class body binds the name, or writes it, and the module may too. */
  readonly of: 'module' | 'class' | 'mixed';
  /** Whether a body looked at binds the name at all, and whether all that does has one target. */
  readonly isBound: boolean;
  readonly isOne: boolean;
}

/** `type X = …`: Python evaluates its value when it is asked for. */
const isAlias = ({ type }: SyntaxNode): boolean => type === 'type_alias_statement';
const reachesNone = ({ state }: Read): boolean => [...state.keys()].every((bind) => !bind);

/** An expression that may leave a part of itself out, or run it more than once. */
const PARTIAL = /^(?:boolean_operator|conditional_expression|comparison_operator)$|comprehension$/;
const STATEMENT = /_(?:statement|clause|definition)$/;

const keyOf = (row: number, column: number): string => `${String(row)}:${String(column)}`;
const spanOf = ({ startIndex, endIndex }: SyntaxNode): string => keyOf(startIndex, endIndex);
const holds = (outer: SyntaxNode, node: SyntaxNode): boolean =>
  outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

/** `read`, asked once per key. */
function memo<K, V>(read: (key: K) => V): (key: K) => V {
  const known = new Map<K, { readonly value: V }>();
  return (key) => {
    const answer = known.get(key) ?? { value: read(key) };
    known.set(key, answer);
    return answer.value;
  };
}

function grouped<K, V>(items: Iterable<V>, key: (item: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}

const unbound: State = new Map([[undefined, new Set()]]);

/** The innermost node of `cfg` whose source holds a place of `body`; -1: none does (a docstring). */
function holderIn(body: SyntaxNode, { nodes }: MethodCfg): (node: SyntaxNode) => number {
  const indexOf = new Map(
    nodes.flatMap((node, index) => ('header' in node ? [[spanOf(node.header.node), index]] : [])),
  );
  return (node) => {
    const path = nodesAt(body, node.startPosition).filter((around) => holds(around, node));
    return path.reduce((found, around) => indexOf.get(spanOf(around)) ?? found, -1);
  };
}

/** Whether no run takes `edge`: `TYPE_CHECKING` is true to a type checker, false when the code runs. */
function isNeverTaken({ nodes }: MethodCfg, edge: CfgEdge, forTypes: boolean): boolean {
  const node = nodes[edge.from];
  if (node?.label !== 'CONTROL_STRUCTURE' || node.type !== 'IF') return false;
  const condition = node.header.node.childForFieldName('condition');
  const isNot = condition?.type === 'not_operator';
  const tested = isNot ? condition.childForFieldName('argument') : condition;
  return isTypeCheckingCondition(tested) && edge.kind === String(forTypes === isNot);
}

/** Whether `edge` ends the body by raising: only its last statement ends it well, a `try` by a handler. */
function isRaised({ nodes }: MethodCfg, edge: CfgEdge, last: SyntaxNode | undefined): boolean {
  const node = nodes[edge.from];
  if (edge.to !== 1 || node === undefined || !('header' in node)) return false;
  const isUncaught = node.label === 'CONTROL_STRUCTURE' && node.type === 'CATCH';
  return (
    edge.kind === 'exception' ||
    (isUncaught && edge.kind === 'false') ||
    last === undefined ||
    !holds(last, node.header.node)
  );
}

const RAISE: FlowEvent = { kind: 'raise' };
/** Stands for every name that no statement of the body binds. */
const ANY = '*';
/** `name` as the wildcard number `star` left it: a name of its own, which that wildcard binds for certain. */
const since = (name: string, star: number): string => `${name}\0${String(star)}`;

/**
 * What the names of a body hold: the facts of cfg/reaching-facts.ts, where a node's fact is what it binds.
 * - `holder`: the innermost node whose source holds a place;
 * - `bindsAt`: what binds a name at a node, in order;
 * - `facts`: every name's, in one pass;
 * - `factsFrom`: one name's, by the ways on from the node `from` alone, once it has run well: `param` stands
 *   for all that the name held before it.
 */
function flowOf(
  body: SyntaxNode,
  names: ReadonlySet<string>,
  binds: (name: string) => readonly Bind[],
  stars: readonly Bind[],
) {
  const cfg = buildMethodCfg(body, pythonStatements);
  if (cfg === undefined) return undefined;
  const holder = holderIn(body, cfg);
  const localsOf = (name: string): readonly string[] => [
    name,
    ...stars.map((_, star) => since(name, star)),
  ];
  const bindsBy = memo((name: string) => grouped(binds(name), ({ node }) => holder(node)));
  const flowsOf = (of: Iterable<string>): NodeFlow[] => {
    const events = cfg.nodes.map((): FlowEvent[] => [RAISE]);
    for (const name of of) {
      const locals = localsOf(name);
      for (const [index, all] of bindsBy(name)) {
        for (const bind of all) {
          const own = stars.indexOf(bind) + 1;
          const kind = bind.effect === 'unbinds' ? 'kill' : 'def';
          for (const [i, local] of locals.entries()) {
            const definite = bind.effect === 'binds' || (i > 0 && i === own);
            events[index]?.push({ kind, name: local, definite });
          }
          // A class body may raise once it has written the name.
          if (bind.node.type === 'class_definition') events[index]?.push(RAISE);
        }
      }
    }
    return cfg.nodes.map((node, index) => {
      const type = node.label === 'CONTROL_STRUCTURE' ? node.type : undefined;
      // It raises before it binds; a `with` after that too, and a `case` when its guard does not hold.
      const isAfter = type === 'WITH' || type === 'CASE';
      return {
        entry: [],
        steps: [...(events[index] ?? []), ...(isAfter ? [RAISE] : [])],
        deferred: [],
      };
    });
  };
  const last = body.namedChildren.findLast((statement) =>
    cfg.nodes.some((n) => 'header' in n && holds(statement, n.header.node)),
  );
  const origin = cfg.nodes.map((_, index) => index);
  // A body that raises to its end gives no module and no class.
  const ending = cfg.edges.filter((edge) => !isRaised(cfg, edge, last));
  const taken = memo((forTypes: boolean) =>
    ending.filter((edge) => !isNeverTaken(cfg, edge, forTypes)),
  );
  return {
    cfg,
    holder,
    bindsAt: (name: string, index: number) => bindsBy(name).get(index) ?? [],
    facts: memo((forTypes: boolean) => {
      const locals = new Set([...names].flatMap(localsOf));
      const expanded = { origin, edges: taken(forTypes) };
      return reachingFacts(cfg, expanded, flowsOf(names), locals, [], (clause) =>
        pythonFlow.handlerName(clause),
      );
    }),
    factsFrom: (from: number, name: string, forTypes: boolean) => {
      // A copy of the node to start from, for this one time it runs, well: in a loop it may run again.
      const copy = origin.length;
      const edges: CfgEdge[] = [{ from: 0, to: copy, kind: 'next' }];
      for (const edge of taken(forTypes)) {
        if (edge.from !== 0) edges.push(edge);
        if (edge.from === from && edge.kind !== 'exception') edges.push({ ...edge, from: copy });
      }
      const expanded = { origin: [...origin, from], edges };
      const locals = localsOf(name);
      return reachingFacts(cfg, expanded, flowsOf([name]), new Set(locals), locals, (clause) =>
        pythonFlow.handlerName(clause),
      );
    },
  };
}

/** How `node`, the last of `path`, binds its name in its own statement. */
function effectOf(path: readonly SyntaxNode[], node: SyntaxNode): Pick<Bind, 'effect' | 'from'> {
  const above = path.filter((n) => holds(n, node)).toReversed();
  const depth = above.findIndex((n) => STATEMENT.test(n.type));
  const inside = above.slice(0, depth);
  const statement = above[depth]?.type;
  if (statement === 'delete_statement') return { effect: 'unbinds', from: Infinity };
  const walrus = inside.find((n) => n.type === 'named_expression');
  if (walrus !== undefined) {
    const isPartial = inside.some((n) => PARTIAL.test(n.type));
    return { effect: isPartial ? 'may-bind' : 'binds', from: walrus.endIndex };
  }
  const item = inside.find((n) => n.type === 'with_item');
  const from = item?.endIndex ?? (statement === 'case_clause' ? node.endIndex : Infinity);
  return { effect: 'binds', from };
}

/**
 * What tells one target of a read from another: its SYMBOL, what its import names, or its place. `import a.b`
 * and `import a.c` both bind the package `a`.
 */
function targetOf({ reach: { position, fqn, binding } }: Bind): string {
  const isPackage = binding !== undefined && !binding.imported && binding.aliased !== true;
  return fqn ?? (isPackage ? `import ${binding.local}` : JSON.stringify(binding ?? position));
}

/** What is left of `binds`, which run in turn: the last that binds for certain, and what may bind after it. */
const lasting = <B extends Bind | undefined>(binds: readonly B[]): readonly B[] =>
  binds.slice(
    Math.max(
      binds.findLastIndex((bind) => bind?.effect === 'binds'),
      0,
    ),
  );

const factKey = (fact: Fact): number | string => (fact.kind === 'node' ? fact.index : fact.kind);

/** Whether the node `index` is all of `statement`. */
function isWhole({ nodes }: MethodCfg, index: number, statement: SyntaxNode | undefined): boolean {
  const node = nodes[index];
  return (
    node !== undefined &&
    'header' in node &&
    statement !== undefined &&
    holds(node.header.node, statement)
  );
}

const isBuiltinName = (name: string): boolean =>
  PYTHON_BUILTINS.has(name) || PYTHON_BUILTIN_TYPES.has(name);

const READS: ReadonlySet<string> = new Set(['call', 'base', 'reference', 'type']);

const isFunction = ({ kind }: Scope): boolean => kind === 'function' || kind === 'lambda';
const isGenerator = ({ node }: Scope): boolean => node.type === 'generator_expression';

/** A name that a class body mangles. */
const isPrivate = (name: string): boolean => name.startsWith('__') && !name.endsWith('__');

/** The SYMBOL of the builtin that a `call` or `base` site of one name reaches, as Pass B mints it. */
function builtinOf({ kind: of, nameParts: [name = ''] }: RefSite): SymbolElement | undefined {
  const [kind, table] =
    of === 'base'
      ? (['type', PYTHON_BUILTIN_TYPES] as const)
      : (['method', PYTHON_BUILTINS] as const);
  if ((of !== 'base' && of !== 'call') || !table.has(name)) return undefined;
  const at = { scheme: 'site', package: 'python-stdlib' } as const;
  return {
    fqn: makeSymbolFqn({ form: 'external', ...at, descriptors: [{ kind, name }] }),
    origin: 'builtin',
    language: 'python',
    properties: { kind: of === 'base' ? 'class' : 'function', ...at },
  };
}

/**
 * REAL (loop 15, sprint 15H): `RefSite.reaches` (contract/ref-site.ts states the field) on each site of one
 * Python file whose first name has several bindings it may read, or only later ones, or that a class body
 * binds too (a base: that a class body binds).
 * `root` is the file's tree, `built` its elements. The I11 CALLS edge of such a call stays when it names the
 * one binding reached, and goes otherwise: the resolver writes the right one.
 *
 * WHICH BODY, by the language reference's 4.2.2. From the innermost scope that holds the name outward:
 * - a class body counts only for code that stands directly in it (a comprehension's first iterable does; the
 *   rest of it, a lambda and a def do not). When it binds the name, the read takes what the class holds at
 *   that moment; when that may be nothing, it takes the module's too, past every function between;
 * - a function, lambda or comprehension that binds the name: not this rule's, no field;
 * - else the module.
 *
 * WHEN. Code runs at once where it stands (a statement of the module or of a class body, a base, a
 * decorator, a default, a comprehension): it reads what the statements before it left. The
 * body of a def or a lambda runs later: it reads what the module ends with. An annotation is read late under
 * `from __future__ import annotations`, and the value of `type X = …` always is. Without the import it is read
 * at once up to Python 3.13 and late from 3.14 on (PEP 649), so it reaches what either of them reads. So does
 * what a generator expression does for each item: it runs when it is consumed, and its place does not say when.
 *
 * WHAT IS LEFT is read off the statement CFG (cfg/build.ts) of the module's or class's own statements: both
 * arms of an `if`, a loop's body or not, a `try` cut at any statement. A def, class, import or assignment
 * binds once its statement has run, so a base, a decorator and a default of `class T(T)` read the T before
 * it; a target of `with`, `case` and `:=` where it stands; `del` unbinds; an annotation with no value does
 * nothing; `from m import *` may bind any name. `TYPE_CHECKING` is false, and true for a `type` site and for
 * code that runs only then. What an `except ImportError` handler binds for the import that failed is marked
 * `fallback` (decision 166).
 *
 * What a class body of the module writes through `global` is there once the class statement has run. No
 * field for a name that a function writes so (it may run at any time), for a private name (`__x`), and for a
 * file with a syntax error.
 */
export function pythonOrderOf(root: SyntaxNode, built: BuiltElements): BuiltElements {
  if (root.hasError === true) return built;
  const { chainOf, scanWrites } = scopeModel(root, scopeReaders);
  const isLate = root.namedChildren.some(
    (n) => n.type === 'future_import_statement' && n.text.includes('annotations'),
  );

  const definedBy = new Map(
    built.edges.flatMap(({ type, from, to }) =>
      type === 'DEFINES' ? [[from.key, to.key] as const] : [],
    ),
  );
  const fqnAt = new Map(
    built.nodes.flatMap(({ id, nameRange: at }) => {
      const fqn = definedBy.get(id);
      return at === undefined || fqn === undefined
        ? []
        : [[keyOf(at.startRow, at.startColumn), fqn] as const];
    }),
  );
  const imports = built.refSites.filter((site) => site.kind === 'import');
  const stars = imports.flatMap(({ importBinding: binding, position }): Bind[] => {
    const node = nodesAt(root, position).at(-1);
    return binding?.imported === '*' && node !== undefined
      ? [{ node, effect: 'may-bind', from: Infinity, reach: { position, binding } }]
      : [];
  });

  /** What a function writes through `global`, at any time: where a read can reach it, order tells nothing. */
  const written: Bind = { node: root, effect: 'may-bind', from: Infinity, reach: {} };

  const isWrittenLate = (name: string): boolean =>
    (scanWrites().get(name) ?? []).some((by) => [by, ...chainOf(by.node)].some(isFunction));
  /**
   * What the class bodies that run with the module write through `global`: there once the body has run,
   * before the class has its name. After a `del` of it nothing is told.
   */
  const writtenByClasses = (name: string): Bind[] =>
    (scanWrites().get(name) ?? []).flatMap(({ kind, node }) => {
      const above = chainOf(node);
      const region = node.childForFieldName('body');
      if (kind === 'function' || above.some(isFunction) || region === null) return [];
      const body = bodyOf(region);
      const end = [...body.end(name)].map(([bind]) => bind);
      const effect = above.length === 1 && end.length === 1 ? 'binds' : 'may-bind';
      const isTold = body.binds(name).every((bind) => bind.effect !== 'unbinds');
      const left = isTold ? end.flatMap((bind) => bind ?? []) : [written];
      return left.map(({ reach }) => ({ node, effect, from: node.endIndex, reach }));
    });

  const readNames = new Set(
    built.refSites.flatMap(({ kind, nameParts: [name = ''] }) => (READS.has(kind) ? [name] : [])),
  );
  const importsOf = grouped(imports, ({ importBinding }) => importBinding?.local);
  const classNames = new Set<string>();

  /** One module or class body, by where it starts: no two start at one place. */
  const bodies = new Map<number, Body>();
  const bodyOf = (node: SyntaxNode): Body => {
    const made = bodies.get(node.startIndex);
    if (made !== undefined) return made;
    const { bindings } = collectScopeBindings(node);
    const plain = new Set(withoutImportFallbacks(bindings, node));
    const bound = grouped(
      bindings.filter((b) => b.annotationOnly !== true),
      (b) => b.name,
    );
    const wild = node === root ? stars : [];
    const binds = memo((name: string) =>
      [
        ...(bound.get(name) ?? []).map((b) =>
          bindOf(node, name, b.node, plain.has(b) ? {} : { fallback: true }),
        ),
        ...(node === root ? writtenByClasses(name) : []),
        ...wild,
      ].toSorted((a, b) => a.node.startIndex - b.node.startIndex),
    );
    const isBound = (name: string): boolean =>
      bound.has(name) || (node === root && scanWrites().has(name));
    const flow = memo(() => {
      const names = new Set([...readNames].filter(isBound));
      // A wildcard may give a name that no statement here binds: one stands for all of them.
      return flowOf(node, wild.length > 0 ? names.add(ANY) : names, binds, wild);
    });
    /** What `name` holds by `facts` where the node `index` starts; 1: at the end. `param`: what stood before. */
    const heldBy = (
      facts: ReachingFacts | undefined,
      name: string,
      index: number,
      param: State = unbound,
    ): State => {
      const factsOf = (of: string): readonly Fact[] => facts?.factsAt(index, 'steps', of) ?? [];
      const left = wild.map((_, star) => new Set(factsOf(since(name, star)).map(factKey)));
      const held = new Map<Bind | undefined, ReadonlySet<Bind>>();
      for (const fact of factsOf(name)) {
        const over = wild.filter((_, star) => left[star]?.has(factKey(fact)) !== true);
        const own =
          fact.kind === 'node' ? lasting(flow(true)?.bindsAt(name, fact.index) ?? []) : [undefined];
        const now = own.map((bind) => [bind, new Set<Bind>()] as const);
        for (const [bind, before] of fact.kind === 'param' ? param : now) {
          // On another way too, fewer wildcards may have run after it.
          const known = held.get(bind);
          held.set(bind, new Set([...before, ...over].filter((s) => known?.has(s) !== false)));
        }
      }
      return held.size === 0 && facts?.isReached(index) === true ? unbound : held;
    };
    const body: Body = {
      names: grouped(plain, (b) => b.name),
      binds,
      sum: memo((name) => {
        const own = binds(name).filter((bind) => !stars.includes(bind));
        return {
          targets: new Set(own.filter(({ reach }) => reach.fallback !== true).map(targetOf)),
          isBound: own.length > 0,
          isByClass: own.some((bind) => bind.node.type === 'class_definition'),
        };
      }),
      end: (name) => heldBy(flow(true)?.facts(false), name, 1),
      at: (read, token, isLater, forTypes) => {
        const way = flow(true);
        if (way === undefined) return undefined;
        const name = isBound(read) ? read : ANY;
        const index = way.holder(token);
        for (const types of [forTypes, !forTypes]) {
          const here = heldBy(way.facts(types), name, index);
          const end = heldBy(way.facts(types), name, 1);
          if (here.size === 0 || end.size === 0) continue;
          if (isLater) {
            // Which of several: what the ways hold on which the def was made. All pass a statement of the body.
            return end.size < 2 || isWhole(way.cfg, index, childAround(node, token))
              ? end
              : heldBy(way.factsFrom(index, name, types), name, 1, here);
          }
          const own = way.bindsAt(name, index).filter((b) => b.from <= token.startIndex);
          return new Map([
            ...(own.some((bind) => bind.effect === 'binds') ? [] : here),
            ...lasting(own).map((bind) => [bind, new Set<Bind>()] as const),
          ]);
        }
        return undefined;
      },
    };
    bodies.set(node.startIndex, body);
    return body;
  };
  function bindOf(
    body: SyntaxNode,
    name: string,
    node: SyntaxNode,
    of: Pick<PythonReach, 'fallback'>,
  ): Bind {
    const how = effectOf(nodesAt(body, node.startPosition), node);
    const site = importsOf.get(name)?.find(({ position }) => nodesAt(node, position).length > 1);
    if (site?.importBinding !== undefined) {
      const aliased = site.aliased === true ? { aliased: true as const } : {};
      const binding = { ...site.importBinding, ...aliased };
      return { node, ...how, reach: { position: site.position, binding, ...of } };
    }
    const { row, column } = node.startPosition;
    const fqn = fqnAt.get(keyOf(row, column));
    const reach = { position: { row, column }, ...(fqn !== undefined ? { fqn } : {}), ...of };
    return { node, ...how, reach };
  }

  /** What `name` at `token` may be; `late`: read when the module and its classes are done. */
  const read = (
    token: SyntaxNode,
    name: string,
    late: boolean,
    forTypes: boolean,
  ): Read | undefined => {
    const chain = chainOf(token);
    const runsLater = (scopes: readonly Scope[]): boolean => late || scopes.some(isFunction);
    const readIn = (node: SyntaxNode, isLater: boolean): Read | undefined => {
      const body = bodyOf(node);
      const state = body.at(name, token, isLater, forTypes);
      if (state === undefined || state.size === 0) return undefined;
      const { targets, isBound, isByClass } = body.sum(name);
      const wild = new Set(stars.filter((star) => state.has(star)).map(targetOf));
      return {
        state,
        of: node !== root ? 'class' : isByClass ? 'mixed' : 'module',
        isBound: isBound || wild.size > 0,
        isOne: targets.size + wild.size === 1,
      };
    };
    const index = chain.findIndex(
      (scope, i) =>
        (scope.kind !== 'class' ||
          directly(chain, i) ||
          (scope.globals.has(name) && !runsLater(chain.slice(0, i)))) &&
        (bindsAny(scope, name) || scope.globals.has(name) || scope.nonlocals.has(name)),
    );
    const scope = chain[index];
    // The rest of a comprehension in a class body that binds the name does not see it.
    const isPast = chain.some(
      (past, i) =>
        past.kind === 'class' &&
        i < (index === -1 ? chain.length : index) &&
        bindsAny(past, name) &&
        !runsLater(chain.slice(0, i)),
    );
    let own: Read = {
      state: unbound,
      of: isPast ? 'mixed' : 'module',
      isBound: false,
      isOne: false,
    };
    if (scope !== undefined && scope.kind !== 'module' && bindsAny(scope, name)) {
      const body = scope.kind === 'class' ? scope.node.childForFieldName('body') : null;
      const inClass = body === null ? undefined : readIn(body, late);
      if (inClass?.state.has(undefined) !== true) {
        // What it names `global` is the module's, so its site alone would be answered by the module's defs.
        return inClass && scope.globals.has(name) ? { ...inClass, of: 'mixed' } : inClass;
      }
      own = inClass;
    } else if (scope?.nonlocals.has(name) === true) return undefined;
    const outer = readIn(root, runsLater(chain));
    return (
      outer && {
        state: new Map([
          ...[...own.state].filter(([b]) => b !== undefined),
          ...outer.state,
          ...(isWrittenLate(name) ? [[written, new Set<Bind>()] as const] : []),
        ]),
        of: own.of === 'module' ? outer.of : 'mixed',
        isBound: own.isBound || outer.isBound,
        isOne: outer.isOne,
      }
    );
  };

  const findClasses = (node: SyntaxNode): void => {
    const body = node.type === 'class_definition' ? node.childForFieldName('body') : null;
    if (body !== null) for (const name of bodyOf(body).names.keys()) classNames.add(name);
    for (const child of node.namedChildren) findClasses(child);
  };
  findClasses(root);
  /** The first name of `site`, where it stands. */
  const headOf = (site: RefSite): SyntaxNode | undefined => {
    let node = nodesAt(root, site.position).at(site.nameParts.length > 1 ? -2 : -1);
    while (node?.type === 'attribute') node = node.childForFieldName('object') ?? undefined;
    return node?.type === 'identifier' && node.text === site.nameParts[0] ? node : undefined;
  };

  /** What order says of a site; undefined when it says no more than the name does. */
  const reachesOf = (site: RefSite): readonly PythonReach[] | undefined => {
    const [name = '', ...rest] = site.nameParts;
    if (!READS.has(site.kind) || site.computedReceiver === true || isPrivate(name)) {
      return undefined;
    }
    const isBuiltin = rest.length === 0 && isBuiltinName(name);
    const inModule = bodyOf(root).names.get(name)?.length ?? 0;
    const count = inModule + stars.length;
    const isPlain = isBuiltin ? count === 0 : inModule === 0 || count === 1;
    if (isPlain && !classNames.has(name)) return undefined;
    const token = headOf(site);
    if (token === undefined) return undefined;
    // Only a class around it that binds the name can add to one binding of the module, or a class that writes it.
    const isHidden = (scope: Scope): boolean => scope.kind === 'class' && bindsAny(scope, name);
    if (isPlain && !scanWrites().has(name) && !chainOf(token).some(isHidden)) return undefined;
    const isType = site.kind === 'type';
    const isAfter = isType && (isLate || nodesAt(root, site.position).some(isAlias));
    const now = read(token, name, isAfter, isType);
    // Where it stands does not say when it is read: a generator runs when it is consumed, and Python evaluates
    // an annotation at the def up to 3.13, and from 3.14 on when it is asked for (PEP 649).
    const isEither = chainOf(token).some(isGenerator) || (isType && !isAfter && !isBuiltin);
    const later = isEither ? read(token, name, true, isType) : undefined;
    const got = now && later ? { ...now, state: new Map([...later.state, ...now.state]) } : now;
    if (got === undefined || got.state.has(written)) return undefined;
    const isOpen = isBuiltin && got.state.has(undefined);
    if (reachesNone(got)) {
      if (isOpen ? site.builtin === 'certain' : !got.isBound) return undefined;
    } else if (got.of === 'module' || (got.of === 'class' && site.kind !== 'base')) {
      // A base in a class body is read by the module's names, so its class's own binding is told.
      // The builtin, and each wildcard of the module run on every way here: `builtin` says it.
      const isWild = inModule === 0 && got.state.get(undefined)?.size === stars.length;
      if (isOpen ? isWild : got.isOne) return undefined;
    }
    return [...got.state]
      .toSorted(([a], [b]) => (a?.node.startIndex ?? Infinity) - (b?.node.startIndex ?? Infinity))
      .flatMap(([bind, over]): PythonReach[] => {
        const reach = bind?.reach ?? (isOpen ? { builtin: true as const } : undefined);
        const unless = [...over].flatMap((star) => star.reach.position ?? []);
        return reach ? [{ ...reach, ...(unless.length > 0 ? { unless } : {}) }] : [];
      });
  };

  const reached = new Map<string, readonly PythonReach[]>();
  const symbols = new Map(built.symbols.map((symbol) => [symbol.fqn, symbol]));
  const refSites = built.refSites.map((site) => {
    const reaches = reachesOf(site);
    if (reaches === undefined) return site;
    if (site.kind === 'call') reached.set(site.nodeId, reaches);
    const isOnlyBuiltin = reaches.length === 1 && reaches[0]?.builtin === true;
    const symbol = isOnlyBuiltin ? builtinOf(site) : undefined;
    if (symbol !== undefined && !symbols.has(symbol.fqn)) symbols.set(symbol.fqn, symbol);
    return { ...site, reaches };
  });
  // The I11 CALLS edge stays when it names the one binding reached: the resolver writes the others.
  const edges = built.edges.filter(({ type, from, to }) => {
    const [only, ...others] = (type === 'CALLS' ? reached.get(from.key) : undefined) ?? [
      { fqn: to.key },
    ];
    return others.length === 0 && only?.fqn === to.key;
  });
  return { ...built, symbols: [...symbols.values()], edges, refSites };
}
