// The graph's layers. Expected values come from the schema (docs/outline/04-schema.yaml): CFG is control
// flow; a program dependence graph is control dependence (CDG) plus data dependence (REACHING_DEF); an
// import statement (IMPORT) reaches what it names by IMPORTS, the module files it runs by LOADS and a
// package by IMPORTS_PACKAGE. What holds an IMPORT DECLARES it, whether or not it reaches anything indexed
// (`import os` has no other edge), and a MODULE DEFINES its own SYMBOL, so those two edges are what join
// "this module" to "that module"; no other edge of those types is about importing.

import { EDGE_TYPES, type GraphEdge } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { FULL_GRAPH_KEY, fullGraphRow, LAYERS, layerRows, layerView } from './layers';

const edge = (source: string, target: string, type?: string): GraphEdge =>
  type === undefined ? { source, target } : { source, target, type };

// Module a: `import b` and def f, whose body is an if guarding a return. Module b defines g.
const TYPES = new Map([
  ['a', 'MODULE'],
  ['b', 'MODULE'],
  ['imp', 'IMPORT'],
  ['os', 'IMPORT'],
  ['a.sym', 'SYMBOL'],
  ['b.sym', 'SYMBOL'],
  ['g.sym', 'SYMBOL'],
  ['pkg', 'PACKAGE'],
  ['f', 'METHOD'],
  ['g', 'METHOD'],
  ['p', 'PARAM'],
  ['if', 'CONTROL_STRUCTURE'],
  ['ret', 'RETURN'],
  ['exit', 'METHOD_RETURN'],
]);
const typeOf = (id: string): string | undefined => TYPES.get(id);

const CFG = [edge('f', 'if', 'CFG'), edge('if', 'ret', 'CFG'), edge('ret', 'exit', 'CFG')];
const PDG = [edge('if', 'ret', 'CDG'), edge('p', 'if', 'REACHING_DEF')];
const IMPORTED = [
  edge('imp', 'g.sym', 'IMPORTS'),
  edge('imp', 'b.sym', 'LOADS'),
  edge('imp', 'pkg', 'IMPORTS_PACKAGE'),
  edge('a', 'imp', 'DECLARES'),
  edge('a', 'os', 'DECLARES'),
];
const JOINS = [edge('b', 'b.sym', 'DEFINES')];
const OTHER = [
  edge('a', 'f', 'DECLARES'),
  edge('a', 'a.sym', 'DEFINES'),
  edge('g', 'g.sym', 'DEFINES'),
  edge('f', 'p', 'HAS_PARAM'),
  edge('f', 'if', 'CONTAINS'),
  edge('a', 'b'),
];
const ALL = [...OTHER, ...CFG, ...PDG, ...IMPORTED, ...JOINS];

const view = (...active: string[]) => layerView(new Set(active), ALL, typeOf);
const sorted = (values: Iterable<string>): string[] => [...values].toSorted();

describe('LAYERS', () => {
  it('are control flow, program dependence and imports, over edge types the schema admits', () => {
    expect(LAYERS.map(({ key, label }) => [key, label])).toEqual([
      ['control-flow', 'Control flow'],
      ['program-dependence', 'Program dependence'],
      ['imports', 'Imports'],
    ]);
    const admitted = new Set<string>(EDGE_TYPES.map(({ type }) => type));
    const used = LAYERS.flatMap(({ edgeTypes, joins }) => [
      ...edgeTypes.map(({ type }) => type),
      ...joins.map(({ type }) => type),
    ]);
    expect(used.filter((type) => !admitted.has(type))).toEqual([]);
  });
});

describe('layerView', () => {
  it('is undefined with no layer on: the whole graph', () => {
    expect(view()).toBeUndefined();
  });

  it('control flow is the CFG edges and exactly the nodes they touch, each with an arrow', () => {
    const shown = view('control-flow');
    expect(shown?.edges).toEqual(new Set(CFG));
    expect(sorted(shown?.nodeIds ?? [])).toEqual(['exit', 'f', 'if', 'ret']);
    expect(shown?.arrows).toEqual(new Set(CFG));
  });

  it('program dependence is control plus data dependence, without the CFG', () => {
    const shown = view('program-dependence');
    expect(shown?.edges).toEqual(new Set(PDG));
    expect(sorted(shown?.nodeIds ?? [])).toEqual(['if', 'p', 'ret']);
  });

  it('imports joins the importing module and the imported one, and nothing else they declare or define', () => {
    const shown = view('imports');
    expect(shown?.edges).toEqual(new Set([...IMPORTED, ...JOINS]));
    expect(sorted(shown?.nodeIds ?? [])).toEqual(['a', 'b', 'b.sym', 'g.sym', 'imp', 'os', 'pkg']);
    // A join runs from the imported module to its symbol, against the import: no arrow.
    expect(shown?.arrows).toEqual(new Set(IMPORTED));
  });

  it('several layers are their union', () => {
    const shown = view('control-flow', 'program-dependence');
    expect(shown?.edges).toEqual(new Set([...CFG, ...PDG]));
    expect(sorted(shown?.nodeIds ?? [])).toEqual(['exit', 'f', 'if', 'p', 'ret']);
  });

  it("a join follows its own layer's nodes only: a symbol only control flow touches joins no module", () => {
    const body = [edge('f', 'b.sym', 'CFG'), edge('b', 'b.sym', 'DEFINES')];
    const shown = layerView(new Set(['control-flow', 'imports']), body, typeOf);
    expect(shown?.edges).toEqual(new Set([body[0]]));
  });

  it('a layer with no edges draws nothing, and an unknown key is no layer', () => {
    const empty = layerView(new Set(['control-flow']), OTHER, typeOf);
    expect([empty?.nodeIds.size, empty?.edges.size]).toEqual([0, 0]);
    expect(view('constructor')).toBeUndefined();
  });
});

const rows = (active: string[], edges = ALL) => layerRows(new Set(active), edges, typeOf);

describe('layerRows', () => {
  it('lists each layer the graph has, in order, with its node count, off until pressed', () => {
    expect(rows([]).map(({ key, text, pressed }) => [key, text, pressed])).toEqual([
      ['control-flow', 'Control flow (4)', false],
      ['program-dependence', 'Program dependence (3)', false],
      ['imports', 'Imports (7)', false],
    ]);
  });

  it('says what a press does, on and off', () => {
    const [flow, dependence] = rows(['control-flow']);
    expect([flow?.pressed, flow?.title]).toEqual([true, 'Stop isolating control flow']);
    expect([dependence?.pressed, dependence?.title]).toEqual([
      false,
      'Show only program dependence, with any other layer that is on',
    ]);
  });

  it('leaves out a layer the graph has none of, unless it is on: it must stay possible to turn off', () => {
    expect(rows([], OTHER)).toEqual([]);
    expect(rows(['imports'], OTHER).map(({ text, pressed }) => [text, pressed])).toEqual([
      ['Imports (0)', true],
    ]);
  });
});

describe('fullGraphRow', () => {
  it('is named for what it shows, and says what a press does', () => {
    expect([fullGraphRow(false).text, fullGraphRow(false).pressed]).toEqual(['Full graph', false]);
    expect(fullGraphRow(false).title).toBe('Show the whole graph: no layers, no hidden types');
    expect([fullGraphRow(true).title, fullGraphRow(true).pressed]).toEqual([
      'The whole graph is shown',
      true,
    ]);
  });

  it("has a key that is no layer's", () => {
    expect(fullGraphRow(true).key).toBe(FULL_GRAPH_KEY);
    expect(LAYERS.map(({ key }) => key)).not.toContain(FULL_GRAPH_KEY);
  });
});
