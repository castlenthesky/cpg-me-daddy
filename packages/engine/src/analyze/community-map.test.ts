// The community map the graph view draws. Expected values are worked out by hand from the drawings: with m the
// total link weight, a community adds L/m - (d/2m)^2 to the modularity (L its inner weight, d its degree sum).

import type { CommunityMap, GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { communityMap } from './community-map';

class Graph {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private serial = 0;

  private add(id: string, type: string, data: Record<string, unknown>): void {
    if (!this.nodes.some((node) => node.id === id)) this.nodes.push({ id, type, data });
  }
  private edge(source: string, type: string, target: string, status?: string): void {
    this.edges.push({
      source,
      target,
      type,
      ...(status === undefined ? {} : { data: { status } }),
    });
  }
  /** A module with something of its own, so it is no barrel. */
  module(file: string): this {
    this.barrel(file);
    this.declare(file, 'MEMBER', 'own');
    return this;
  }
  barrel(file: string): this {
    this.add(`M:${file}`, 'MODULE', { file, range: '1:0-9:0' });
    this.edge(`M:${file}`, 'DEFINES', `S:${file}`);
    return this;
  }
  declare(file: string, type: string, name: string): string {
    const id = `${file}#${name}`;
    if (this.nodes.some((node) => node.id === id)) return id;
    this.add(id, type, { file, range: '2:0-3:0' });
    this.edge(`M:${file}`, 'DECLARES', id);
    this.edge(id, 'DEFINES', `S:${id}`);
    return id;
  }
  /** `a>b c>d`: each imports the other's module. */
  imports(text: string): this {
    for (const pair of text.split(' ')) {
      const [from = '', to = ''] = pair.split('>');
      const id = `I${String(this.serial++)}`;
      this.add(id, 'IMPORT', { file: from, range: '1:0-1:9' });
      this.edge(`M:${from}`, 'DECLARES', id);
      this.edge(id, 'IMPORTS', `S:${to}`, 'resolved');
    }
    return this;
  }
  call(from: string, caller: string, to: string, callee: string): this {
    const id = `C${String(this.serial++)}`;
    this.add(id, 'CALL', { file: from, range: '2:1-2:2' });
    this.edge(id, 'IN_SCOPE', this.declare(from, 'METHOD', caller));
    this.edge(id, 'CALLS', `S:${this.declare(to, 'METHOD', callee)}`, 'resolved');
    return this;
  }
  inherits(from: string, to: string, name = 'K'): this {
    this.edge(
      this.declare(from, 'TYPE_DECL', name),
      'INHERITS_FROM',
      `S:${this.declare(to, 'TYPE_DECL', 'B')}`,
    );
    return this;
  }
  file(path: string): this {
    this.add(`F:${path}`, 'FILE', { path });
    return this;
  }
  payload(): GraphPayload {
    return { seq: 0, nodes: this.nodes, edges: this.edges };
  }
}

const graphOf = (files: string): Graph => {
  const graph = new Graph();
  for (const file of files.split(' ')) graph.module(file);
  return graph;
};
const mapOf = (graph: Graph, foundation = 30): CommunityMap =>
  communityMap(graph.payload(), { foundation });
const ids = (map: CommunityMap): string[] => map.modules.map(({ id }) => id.slice(2));

// Two triangles, a b c and d e f, joined by c-d.
const TRIANGLES = 'a>b b>c c>a d>e e>f f>d c>d';
const triangles = (): Graph => graphOf('a b c d e f').imports(TRIANGLES);

/** Two squares with their diagonals, 0-3 and 4-7, joined by 3-4, in package p; and `q/a`. */
const packages = (last = 7): Graph => {
  const files = Array.from({ length: last + 1 }, (_, i) => `p/src/${String(i)}`);
  const graph = graphOf([...files, 'q/a'].join(' '))
    .file('p/package.json')
    .file('q/package.json');
  for (const pair of '0>1 0>2 0>3 1>2 1>3 2>3 4>5 4>6 4>7 5>6 5>7 6>7 3>4'.split(' ')) {
    const [a = '', b = ''] = pair.split('>');
    if (Number(b) <= last) graph.imports(`p/src/${a}>p/src/${b}`);
  }
  return graph.imports('p/src/0>q/a');
};

describe('communityMap', () => {
  it('finds the two triangles, with their cohesion and best connected module', () => {
    const map = mapOf(triangles());
    expect(ids(map)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    // m = 7; each has L = 3, d = 7: 2 * (3/7 - 1/4). 3 of the 4 links touching each are inside.
    expect(map.partitions).toEqual([
      {
        scope: null,
        modularity: 0.357,
        communities: [
          { label: 'c', cohesion: 0.75, members: [0, 1, 2] },
          { label: 'd', cohesion: 0.75, members: [3, 4, 5] },
        ],
      },
    ]);
    expect(map.packages).toEqual(['(root)']);
  });

  it('is the same whatever order the payload lists things in', () => {
    const { seq, nodes, edges } = triangles().payload();
    const turned = { seq, nodes: nodes.toReversed(), edges: edges.toReversed() };
    expect(communityMap(turned, { foundation: 30 })).toEqual(mapOf(triangles()));
  });

  it('weighs a pair by its import directions, damped calls and damped bases', () => {
    expect(mapOf(graphOf('a b').imports('a>b')).links).toEqual([[0, 1, 1]]);
    expect(mapOf(graphOf('a b').imports('a>b b>a')).links).toEqual([[0, 1, 2]]);
    expect(mapOf(graphOf('a b').inherits('b', 'a')).links).toEqual([[0, 1, 1]]);
    // Four callers of one function: 4 is three bits long. A second call by one of them adds nothing.
    const calls = graphOf('a b').imports('a>b');
    for (const caller of ['f', 'g', 'h', 'i', 'i']) calls.call('a', caller, 'b', 'x');
    expect(mapOf(calls).links).toEqual([[0, 1, 4]]);
  });

  it('damps bases too: four classes on one base are three', () => {
    const graph = graphOf('a b');
    for (const name of ['K', 'L', 'M', 'N']) graph.inherits('b', 'a', name);
    expect(mapOf(graph).links).toEqual([[0, 1, 3]]);
  });

  it('lists links in module order, whichever kind of tie made them', () => {
    const links = mapOf(graphOf('a b c').imports('a>c').call('a', 'f', 'b', 'x')).links;
    expect(links).toEqual([
      [0, 1, 1],
      [0, 2, 1],
    ]);
  });

  it('groups by weight: a ring of four splits where it is thin', () => {
    // a-b and c-d weigh 5 (two directions, four calls), b-c and d-a 1. m = 12: 2 * (5/12 - 1/4).
    const graph = graphOf('a b c d').imports('a>b b>a c>d d>c b>c d>a');
    for (const caller of ['f', 'g', 'h', 'i']) {
      graph.call('a', caller, 'b', 'x').call('c', caller, 'd', 'x');
    }
    expect(mapOf(graph).partitions[0]).toEqual({
      scope: null,
      modularity: 0.333,
      communities: [
        { label: 'a', cohesion: 0.333, members: [0, 1] },
        { label: 'c', cohesion: 0.333, members: [2, 3] },
      ],
    });
  });

  it('lists the largest community first, each named for its first module when all tie', () => {
    // m = 4: (1/4 - 1/16) + (3/4 - 9/16).
    const map = mapOf(graphOf('a b c d e').imports('a>b c>d d>e e>c'));
    expect(map.partitions[0]).toEqual({
      scope: null,
      modularity: 0.375,
      communities: [
        { label: 'c', cohesion: 1, members: [2, 3, 4] },
        { label: 'a', cohesion: 1, members: [0, 1] },
      ],
    });
  });

  it('counts nothing inside one module', () => {
    const busy = triangles().call('a', 'f', 'a', 'g').call('a', 'g', 'a', 'h');
    expect(mapOf(busy)).toEqual(mapOf(triangles()));
    expect(mapOf(graphOf('a b').call('a', 'f', 'a', 'g')).links).toEqual([]);
  });

  it('leaves out a barrel, and unties a foundation without losing it', () => {
    const graph = triangles()
      .module('z')
      .imports('a>z b>z d>z z>e')
      .call('a', 'f', 'z', 'g')
      .barrel('i')
      .imports('i>a i>d');
    const map = mapOf(graph, 2);
    expect(ids(map)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'z']);
    expect(map.links.filter((link) => link.slice(0, 2).includes(6))).toEqual([]);
    expect(map.partitions).toEqual(mapOf(triangles()).partitions);
  });

  it('claims no communities where the links show none', () => {
    const map = mapOf(graphOf('a b c d').imports('a>b a>c a>d b>c b>d c>d'));
    expect(map.partitions).toEqual([{ scope: null, modularity: 0, communities: [] }]);
  });

  describe('packages', () => {
    it('says whose each module is, and splits a package of eight by its own links', () => {
      const map = mapOf(packages());
      expect(map.packages).toEqual(['p', 'q']);
      expect(map.modules.map((module) => module.package)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1]);
      expect(map.partitions.map(({ scope }) => scope)).toEqual([null, 0]);
      // m = 13; each has L = 6, d = 13: 2 * (6/13 - 1/4). The link to q is not counted.
      expect(map.partitions[1]).toEqual({
        scope: 0,
        modularity: 0.423,
        communities: [
          { label: 'p/3', cohesion: 0.857, members: [0, 1, 2, 3] },
          { label: 'p/4', cohesion: 0.857, members: [4, 5, 6, 7] },
        ],
      });
    });

    it('gives the only package none of its own: it is the whole graph', () => {
      const map = mapOf(graphOf('a b c d e f g h').imports(TRIANGLES));
      expect(map.partitions.map(({ scope }) => scope)).toEqual([null]);
    });

    it('gives a package of seven none of its own', () => {
      expect(mapOf(packages(6)).partitions.map(({ scope }) => scope)).toEqual([null]);
    });
  });
});
