// Loop 13 sprint 13O-b (decisions 596, 597 and 603): a function read as a value, and a function a field
// holds, in hub, centrality and community. Expected values: the design's rules (a use counts as one
// dependency, once per pair; a field stands for the function written in it), worked by hand from each
// table; a PageRank from its own equation, in a comment there. Nothing is captured from a run.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { centrality } from './centrality';
import { community } from './community';
import { allCallsCoverage, callsInFunctionsCoverage } from './coverage';
import { indexGraph } from './graph';
import { hubs } from './hub';
import { functionGraph, moduleGraph } from './projection';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type RuleOutcome } from './types';
import { functionDefiners, functionUses, referencesTally } from './uses';

const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';
const nameOfRef = (ref: string): string => ref.split('#')[1] ?? '';
const siteOf = (site: string): string => (site.includes('#') ? site : `M:${site}`);

/** `<ref>[@<status>]`, or `<ref>?`: resolved to a SYMBOL nothing DEFINES. */
function targetOf(spec: string): { readonly target: string; readonly status: string } {
  const [ref = '', status = 'resolved'] = spec.split('@');
  return { target: ref.endsWith('?') ? `gone:${ref}` : `S:${ref}`, status };
}

/**
 * One statement per line; `//` starts a comment.
 * - `module <file>`: its MODULE.
 * - `def|class|member <file>#<name> <row>:<col>`: a METHOD, TYPE_DECL or MEMBER whose name stands
 *   there, that DEFINES its SYMBOL.
 * - `field <file>#<name> <row>:<col>`: a MEMBER that DEFINES its SYMBOL, and the function it holds, the
 *   inline METHOD `<file>#<name>()` of the same name token, that DEFINES nothing.
 * - `inline <file>#<name> <row>:<col>`: an inline METHOD that DEFINES nothing.
 * - `defines <node> <ref>`: one more DEFINES edge.
 * - `call <site> <target>[,<target>]`: a CALL in scope of the site (`<file>` its MODULE), a CALLS edge
 *   to each target.
 * - `use <site> <line>:<col> <target>[,<target>]`: a REFERENCES edge from the site to each target.
 */
function graph(table: string): GraphPayload {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const declare = (id: string, type: string, at: string, data: Record<string, unknown> = {}) => {
    const [row = 0, col = 0] = at.split(':').map(Number);
    const name = nameOfRef(id).replace('()', '');
    const name_range = `${row}:${col}-${row}:${col + name.length}`;
    const range = `${row}:0-${row + 1}:0`;
    nodes.push({ id, type, name, data: { file: fileOfRef(id), range, name_range, ...data } });
  };
  const defines = (source: string, ref: string) =>
    edges.push({ source, target: `S:${ref}`, type: 'DEFINES' });
  const lines = table.split('\n').map((line) => line.replace(/\/\/.*$/, '').trim());
  for (const [serial, line] of lines.entries()) {
    if (line === '') continue;
    const [verb = '', first = '', second = '', third = ''] = line.split(/\s+/);
    if (verb === 'module') {
      nodes.push({ id: `M:${first}`, type: 'MODULE', data: { file: first, range: '1:0-99:0' } });
    } else if (verb === 'inline') {
      declare(first, 'METHOD', second, { inline: true });
    } else if (verb === 'defines') {
      defines(first, second);
    } else if (verb === 'call') {
      const id = `call${serial}`;
      const range = `${serial}:0-${serial}:9`;
      nodes.push({ id, type: 'CALL', data: { file: fileOfRef(first), range } });
      edges.push({ source: id, target: siteOf(first), type: 'IN_SCOPE' });
      for (const spec of second.split(',')) {
        const { target, status } = targetOf(spec);
        edges.push({ source: id, target, type: 'CALLS', data: { status } });
      }
    } else if (verb === 'use') {
      const [at = 0, column = 0] = second.split(':').map(Number);
      for (const spec of third.split(',')) {
        const { target, status } = targetOf(spec);
        const data = { status, line: at, column };
        edges.push({ source: siteOf(first), target, type: 'REFERENCES', data });
      }
    } else {
      const type = { def: 'METHOD', class: 'TYPE_DECL', member: 'MEMBER', field: 'MEMBER' }[verb];
      if (type === undefined) throw new Error(`unknown statement: ${line}`);
      declare(first, type, second);
      defines(first, first);
      if (verb === 'field') declare(`${first}()`, 'METHOD', second, { inline: true });
    }
  }
  return { seq: 0, nodes, edges };
}

function configOf(top: number, minCount = 1, functions = true): AnalyzeConfig {
  const { rules } = ANALYZE_DEFAULTS;
  return {
    ...ANALYZE_DEFAULTS,
    rules: {
      ...rules,
      hub: { ...rules.hub, top, minCount },
      centrality: { ...rules.centrality, top },
      community: { ...rules.community, top, functions },
    },
  };
}

/** The findings of a rule about functions whose message holds `about`, as `<message> | <nodeIds>`. */
const said = ({ findings }: RuleOutcome, about: string): string[] =>
  findings
    .filter((f) => f.message.includes(about) && !f.message.startsWith('module '))
    .map((f) => {
      // community says more of its groups after the first `;`, and of the workspace's calls last.
      const more = f.ruleId === 'community' ? /; calls.*$/ : /; .*$/;
      return `${f.message.replace(more, '')} | ${f.nodeIds.join(' ')}`;
    });

/** The function graph as `<from> -> <to>` lines. */
function arrows(payload: GraphPayload): string[] {
  const { nodes, out } = functionGraph(indexGraph(payload));
  return out.flatMap((to, i) => to.map((j) => `${nodes[i]?.id} -> ${nodes[j]?.id}`));
}

const usesOf = (payload: GraphPayload): string[] =>
  functionUses(indexGraph(payload)).uses.map(
    ({ user, functions }) => `${user.id} -> ${functions.map((f) => f.id).join(',')}`,
  );
const skippedOf = (payload: GraphPayload) => functionUses(indexGraph(payload)).skipped;

/** What the first CALLS edge of the table gives, and what it counts. */
function firstCall(table: string) {
  const payload = graph(table);
  const edge = payload.edges.find((e) => e.type === 'CALLS');
  if (edge === undefined) throw new Error('no CALLS edge');
  const skipped: Record<string, number> = {};
  const ids = functionDefiners(indexGraph(payload), edge, skipped).map((n) => n.id);
  return { ids, skipped };
}

/** A node at 5:2-7:0 of a.ts; its name token, if any, is in `data`. */
const at52 = (id: string, type: string, data: Record<string, unknown>): GraphNode => ({
  id,
  type,
  data: { file: 'a.ts', range: '5:2-7:0', ...data },
});

/** What a call to the MEMBER v gives beside a METHOD m, each with this data. */
const holds = (member: Record<string, unknown>, method: Record<string, unknown>) => {
  const nodes = [at52('v', 'MEMBER', member), at52('m', 'METHOD', method)];
  const edges = [
    { source: 'v', target: 's', type: 'DEFINES' },
    { source: 'c', target: 's', type: 'CALLS', data: { status: 'resolved' } },
  ];
  const edge = { source: 'c', target: 's', type: 'CALLS', data: { status: 'resolved' } };
  return functionDefiners(indexGraph({ seq: 0, nodes, edges }), edge, {}).map((n) => n.id);
};

/** A call of `spec` in a file whose field `go` holds a function. */
const callOf = (spec: string) => firstCall(`field a.ts#go 5:2\nmodule a.ts\ncall a.ts ${spec}`);

describe('functionDefiners: a field stands for the function written in it (decisions 597, 603)', () => {
  it('gives the inline METHOD at the field`s own name token; any other definer as it is', () => {
    const call = 'module a.ts\ncall a.ts';
    expect(firstCall(`field a.ts#go 5:2\n${call} a.ts#go`)).toEqual({
      ids: ['a.ts#go()'],
      skipped: {},
    });
    expect(firstCall(`def a.ts#go 5:2\n${call} a.ts#go`).ids).toEqual(['a.ts#go']);
    expect(firstCall(`class a.ts#Go 5:2\n${call} a.ts#Go`).ids).toEqual(['a.ts#Go']);
    expect(firstCall(`member a.ts#go 5:2\n${call} a.ts#go`).ids).toEqual(['a.ts#go']);
    // Two definers, in the order of their DEFINES edges: the field gives its function, the other stays.
    const two = `def a.ts#g 9:2\nfield a.ts#go 5:2\ndefines a.ts#g a.ts#go\n${call} a.ts#go`;
    expect(firstCall(two).ids).toEqual(['a.ts#go()', 'a.ts#g']);
    // Only a MEMBER stands for another node: a METHOD at the same name token is itself.
    const same = `def a.ts#go 5:2\ninline a.ts#go() 5:2\n${call} a.ts#go`;
    expect(firstCall(same).ids).toEqual(['a.ts#go']);
  });

  it.each([
    ['another column', 'inline a.ts#go() 5:3'],
    ['another row', 'inline a.ts#go() 6:2'],
    ['another file', 'inline b.ts#go() 5:2'],
    ['a METHOD with a SYMBOL of its own', 'inline a.ts#go() 5:2\ndefines a.ts#go() a.ts#other'],
  ])(
    'a field whose name token is not that of a function without a SYMBOL holds none: %s',
    (_, row) => {
      const { ids } = firstCall(`member a.ts#go 5:2\n${row}\nmodule a.ts\ncall a.ts a.ts#go`);
      expect(ids).toEqual(['a.ts#go']);
    },
  );

  it('reads the name token alone, of an inline METHOD alone', () => {
    const token = { name_range: '5:2-5:4' };
    expect(holds(token, { ...token, inline: true })).toEqual(['m']);
    expect(holds(token, token)).toEqual(['v']); // not inline: a declared function
    expect(holds(token, { inline: true })).toEqual(['v']); // a callback has no name token
    expect(holds({}, { inline: true })).toEqual(['v']); // the same range is not the same name
  });

  it('refuses and counts as usableDefiners does', () => {
    expect(callOf('a.ts#go@ambiguous')).toEqual({ ids: [], skipped: { ambiguous: 1 } });
    expect(callOf('a.ts#go@external')).toEqual({ ids: [], skipped: { external: 1 } });
    expect(callOf('a.ts#go?')).toEqual({ ids: [], skipped: { 'no-definer': 1 } });
  });
});

describe('functionUses: the places a function is read as a value (decision 596)', () => {
  it('one use per user, line and column, a METHOD`s before a MODULE`s', () => {
    const payload = graph(`
      module a.ts
      def a.ts#f 1:9
      def a.ts#g 3:9
      field a.ts#go 5:2
      use a.ts 20:4 a.ts#f
      use a.ts#g 4:4 a.ts#f
      use a.ts#g 4:7 a.ts#f
      use a.ts#f 2:4 a.ts#go
    `);
    expect(usesOf(payload)).toEqual([
      'a.ts#f -> a.ts#go()',
      'a.ts#g -> a.ts#f',
      'a.ts#g -> a.ts#f',
      'M:a.ts -> a.ts#f',
    ]);
    expect(skippedOf(payload)).toEqual({});
  });

  it('an ambiguous place counts once whatever its candidates, and gives no use', () => {
    const payload = graph(`
      module a.ts
      def a.ts#f 1:9
      def a.ts#g 3:9
      def a.ts#h 5:9
      use a.ts#h 6:4 a.ts#f@ambiguous,a.ts#g@ambiguous,a.ts#h@ambiguous   // one place
      use a.ts#h 6:9 a.ts#f@ambiguous,a.ts#g@ambiguous                    // the same line
      use a.ts#h 7:4 a.ts#f@ambiguous,a.ts#g@ambiguous                    // the same column
      use a.ts 6:4 a.ts#f@ambiguous,a.ts#g@ambiguous                      // another user
    `);
    expect(usesOf(payload)).toEqual([]);
    expect(skippedOf(payload)).toEqual({ ambiguous: 4 });
  });

  it('every METHOD that DEFINES the SYMBOL is read; what is no function counts once per place', () => {
    const payload = graph(`
      module a.ts
      def a.ts#f 1:9
      def a.ts#f2 2:9
      defines a.ts#f2 a.ts#f         // an overload
      member a.ts#v 3:6
      member a.ts#w 4:6
      class a.ts#K 5:6
      use a.ts 10:0 a.ts#f
      use a.ts 11:0 a.ts#v,a.ts#w
      use a.ts 12:0 a.ts#K
      use a.ts 13:0 a.ts#f?
      use a.ts 14:0 a.ts#f,a.ts#v
      use a.ts 15:0 a.ts#f@external,a.ts#f2@   // two reasons at one place; no status is unknown
    `);
    expect(usesOf(payload)).toEqual(['M:a.ts -> a.ts#f,a.ts#f2', 'M:a.ts -> a.ts#f,a.ts#f2']);
    expect(skippedOf(payload)).toEqual({
      'callee-not-function': 3,
      'no-definer': 1,
      external: 1,
      unknown: 1,
    });
  });

  it('a user in the payload twice is read once; one index gives one object', () => {
    const payload = graph(
      'module a.ts\ndef a.ts#f 1:9\nuse a.ts 5:0 a.ts#f\nuse a.ts#f 2:0 a.ts#f',
    );
    const twice = { ...payload, nodes: [...payload.nodes, ...payload.nodes] };
    expect(usesOf(twice)).toEqual(['a.ts#f -> a.ts#f', 'M:a.ts -> a.ts#f']);
    const index = indexGraph(payload);
    expect(functionUses(index)).toBe(functionUses(index));
  });

  it('referencesTally has its key only for a tally that counts something', () => {
    expect(referencesTally({})).toStrictEqual({});
    expect(referencesTally({ ambiguous: 2 })).toStrictEqual({ REFERENCES: { ambiguous: 2 } });
  });
});

/** `planted` is reached by uses alone: three functions and the module of b.ts. `helper` has 3 callers. */
const PLANTED = `
  module a.ts
  module b.ts
  def a.ts#planted 1:9
  def a.ts#helper 3:9
  def b.ts#one 1:9
  def b.ts#two 3:9
  def b.ts#three 5:9
  use b.ts#one 2:4 a.ts#planted
  use b.ts#two 4:4 a.ts#planted
  use b.ts#three 6:4 a.ts#planted
  use b.ts 9:0 a.ts#planted
  call b.ts#one a.ts#helper
  call b.ts#two a.ts#helper
  call b.ts#three a.ts#helper
`;

describe('hub: method fan-in counts who uses the function too', () => {
  it('a function reached only by REFERENCES is ranked, over one with fewer callers', () => {
    const planted =
      'method planted: fan-in 4 (distinct callers: 0, others using it as a value: 4) | a.ts#planted M:b.ts b.ts#one b.ts#three b.ts#two';
    expect(said(hubs(graph(PLANTED), configOf(1)), 'fan-in')).toEqual([planted]);
    expect(said(hubs(graph(PLANTED), configOf(9, 4)), 'fan-in')).toEqual([planted]);
    expect(said(hubs(graph(PLANTED), configOf(9, 3)), 'fan-in')).toEqual([
      planted,
      'method helper: fan-in 3 (distinct callers) | a.ts#helper b.ts#one b.ts#three b.ts#two',
    ]);
  });

  it('one that calls and uses it counts once, as a caller; the message splits the others off', () => {
    const payload = graph(`
      module a.ts
      def a.ts#f 1:9
      def a.ts#g 3:9
      def a.ts#x 5:9
      def a.ts#y 7:9
      def a.ts#z 9:9
      call a.ts#x a.ts#f
      call a.ts#y a.ts#f
      use a.ts#y 8:0 a.ts#f
      use a.ts#z 10:0 a.ts#f
      use a.ts#z 10:5 a.ts#f
      use a.ts#f 2:0 a.ts#f            // itself, as a recursive call counts itself
      call a.ts#x a.ts#g
      use a.ts#x 6:0 a.ts#g
    `);
    expect(said(hubs(payload, configOf(9)), 'fan-in')).toEqual([
      'method f: fan-in 4 (distinct callers: 2, others using it as a value: 2) | a.ts#f a.ts#f a.ts#x a.ts#y a.ts#z',
      'method g: fan-in 1 (distinct callers) | a.ts#g a.ts#x',
    ]);
    // A use is no callee: z has no fan-out, and x keeps its two.
    expect(said(hubs(payload, configOf(9)), 'fan-out')).toEqual([
      'method x: fan-out 2 (distinct callees) | a.ts#x S:a.ts#f S:a.ts#g',
      'method y: fan-out 1 (distinct callees) | a.ts#y S:a.ts#f',
    ]);
  });

  it('a call through a field is a call of the function it holds, beside its uses', () => {
    const payload = graph(`
      module a.ts
      field a.ts#go 1:2
      member a.ts#off 2:2
      def a.ts#x 5:2
      def a.ts#y 7:2
      call a.ts#x a.ts#go
      call a.ts a.ts#go
      call a.ts#y a.ts#off
      use a.ts#y 8:0 a.ts#go
    `);
    expect(said(hubs(payload, configOf(9)), 'method')).toEqual([
      'method go: fan-in 3 (distinct callers: 2, others using it as a value: 1) | a.ts#go() M:a.ts a.ts#x a.ts#y',
      'method x: fan-out 1 (distinct callees) | a.ts#x S:a.ts#go',
      'method y: fan-out 1 (distinct callees) | a.ts#y S:a.ts#off',
    ]);
    // The call of a field that holds no function is nothing to hub, as before.
    expect(hubs(payload, configOf(9)).skipped).toStrictEqual({ CALLS: {}, IMPORTS: {} });
  });

  it('skipped names the places it left out, and only then', () => {
    const table = `${PLANTED}\nuse a.ts 20:0 a.ts#helper@ambiguous,a.ts#planted@ambiguous`;
    expect(hubs(graph(table), configOf(9)).skipped).toStrictEqual({
      CALLS: {},
      REFERENCES: { ambiguous: 1 },
      IMPORTS: {},
    });
    expect(hubs(graph(PLANTED), configOf(9)).skipped).toStrictEqual({ CALLS: {}, IMPORTS: {} });
  });
});

describe('the function graph: a use is an edge, once per pair', () => {
  const TABLE = `
    module a.ts
    def a.ts#a 1:9
    def a.ts#b 3:9
    def a.ts#c 5:9
    field a.ts#go 7:2
    member a.ts#off 8:2
    use a.ts#a 2:0 a.ts#b
    use a.ts#a 2:5 a.ts#b
    call a.ts#a a.ts#b                       // called too: one edge
    call a.ts#b a.ts#a                       // and the other way round
    use a.ts#b 4:0 a.ts#b                    // itself: no edge, nothing counted
    use a.ts#c 6:0 a.ts#go
    call a.ts#b a.ts#go                      // through the field
    call a.ts#c a.ts#off                     // through a field that holds no function
    use a.ts 20:0 a.ts#c                     // at module level: a.ts -> c (2026-12-22)
    use a.ts 21:0 a.ts#c
    use a.ts 22:0 a.ts#c@ambiguous,a.ts#b@ambiguous  // either: an edge to each (2026-12-22)
  `;

  it('gives the edges of calls, uses and fields together, and counts what gives none', () => {
    const payload = graph(TABLE);
    expect(arrows(payload)).toEqual([
      'M:a.ts -> a.ts#b',
      'M:a.ts -> a.ts#c',
      'a.ts#a -> a.ts#b',
      'a.ts#b -> a.ts#a',
      'a.ts#b -> a.ts#go()',
      'a.ts#c -> a.ts#go()',
    ]);
    const index = indexGraph(payload);
    const skipped = {
      CALLS: { 'callee-not-function': 1 },
      REFERENCES: { ambiguous: 1 },
    };
    expect(functionGraph(index).skipped).toStrictEqual(skipped);
    // The projection's REFERENCES tally is the index's own since a MODULE is a user (2026-12-22).
    expect(functionUses(index).skipped).toStrictEqual({ ambiguous: 1 });
    expect(moduleGraph(index).skipped).toStrictEqual({ IMPORTS: {} });
    expect(centrality(payload, configOf(5)).skipped).toStrictEqual({ ...skipped, IMPORTS: {} });
    // community: the same tallies; no function stands alone, the module does.
    const grouped = { ...skipped, IMPORTS: { singleton: 1 } };
    expect(community(payload, configOf(5)).skipped).toStrictEqual(grouped);
    expect(community(payload, configOf(5, 1, false)).skipped).toStrictEqual({
      IMPORTS: { singleton: 1 },
    });
  });

  it('a use of an overloaded function reaches every METHOD that DEFINES it, in hub and here', () => {
    const payload = graph(`
      module a.ts
      def a.ts#f 1:9
      def a.ts#f2 2:9
      defines a.ts#f2 a.ts#f
      def a.ts#x 3:9
      use a.ts#x 4:0 a.ts#f
      use a.ts 5:0 a.ts#f              // one place at module level: a.ts -> f and a.ts -> f2
    `);
    expect(arrows(payload)).toEqual([
      'M:a.ts -> a.ts#f',
      'M:a.ts -> a.ts#f2',
      'a.ts#x -> a.ts#f',
      'a.ts#x -> a.ts#f2',
    ]);
    expect(functionGraph(indexGraph(payload)).skipped).toStrictEqual({ CALLS: {} });
    expect(said(hubs(payload, configOf(9)), 'fan-in')).toEqual([
      'method f: fan-in 2 (distinct callers: 0, others using it as a value: 2) | a.ts#f M:a.ts a.ts#x',
      'method f2: fan-in 2 (distinct callers: 0, others using it as a value: 2) | a.ts#f2 M:a.ts a.ts#x',
    ]);
  });

  it('centrality ranks a -> b -> c where a only uses b', () => {
    // PageRank with t = (0.15 + 0.85 c) / 3: a = t, b = 1.85 t, c = t (1 + 0.85 * 1.85) = 2.5725 t, and
    // a + b + c = 1, so t = 1 / 5.4225. b is on the one path of two steps: 1 / ((3 - 1)(3 - 2)).
    const payload = graph(`
      module a.ts
      def a.ts#a 1:9
      def a.ts#b 3:9
      def a.ts#c 5:9
      use a.ts#a 2:0 a.ts#b
      call a.ts#b a.ts#c
    `);
    expect(said(centrality(payload, configOf(5)), 'function')).toEqual([
      'function a: pagerank 0.184417 (#3), betweenness 0, in-degree 0, out-degree 1 (#1) (3 functions and classes) | a.ts#a',
      'function b: pagerank 0.341171 (#2), betweenness 0.5 (#1), in-degree 1 (#1), out-degree 1 (#1) (3 functions and classes) | a.ts#b',
      'function c: pagerank 0.474412 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (3 functions and classes) | a.ts#c',
    ]);
  });

  it('community groups a function with the one that uses it', () => {
    const table = 'module a.ts\ndef a.ts#a 1:9\ndef a.ts#b 3:9';
    const alone = community(graph(table), configOf(5));
    expect(said(alone, 'functions')).toEqual([]);
    expect(alone.skipped.CALLS).toStrictEqual({ singleton: 2 });
    const joined = community(graph(`${table}\nuse a.ts#a 2:0 a.ts#b`), configOf(5));
    expect(said(joined, 'functions')).toEqual([
      'community 1 of 1 (functions and classes): 2 functions and classes, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: a 1, b 1 | a.ts#a a.ts#b',
    ]);
    expect(joined.skipped).toStrictEqual({ CALLS: {}, IMPORTS: { singleton: 1 } });
  });
});

describe('the module side reads no use', () => {
  it('a use across modules is no import: no module edge and no module finding', () => {
    const payload = graph(PLANTED);
    expect(moduleGraph(indexGraph(payload)).out).toEqual([[], []]);
    const messages = hubs(payload, configOf(9)).findings.map((f) => f.message);
    expect(messages.filter((m) => m.startsWith('module '))).toEqual([]);
  });

  it('a module that only imports, and exports what it read as a value, is still a barrel', () => {
    const base = graph('module a.ts\nmodule b.ts\ndef a.ts#f 1:9\nuse b.ts 2:0 a.ts#f');
    const payload = {
      ...base,
      nodes: [...base.nodes, { id: 'i', type: 'IMPORT' }],
      edges: [...base.edges, { source: 'M:b.ts', target: 'i', type: 'DECLARES' }],
    };
    expect(community(payload, configOf(5)).skipped.IMPORTS).toStrictEqual({
      singleton: 1,
      're-export-only': 1,
    });
  });
});

describe('coverage: how many calls the rules could see', () => {
  it('a call through a field that holds a function is seen; a use is no call', () => {
    const index = indexGraph(
      graph(`
        module a.ts
        def a.ts#f 1:9
        field a.ts#go 3:2
        member a.ts#off 4:2
        call a.ts#f a.ts#go
        call a.ts#f a.ts#off
        call a.ts a.ts#go
        call a.ts a.ts#off
        call a.ts a.ts#off
        use a.ts#f 2:0 a.ts#go
      `),
    );
    expect(callsInFunctionsCoverage(index)).toMatchObject({ seen: 1, total: 2, external: 0 });
    expect(allCallsCoverage(index)).toMatchObject({ seen: 2, total: 5, external: 0 });
  });
});
