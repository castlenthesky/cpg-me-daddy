// G1a (BMO-215; controller decisions 355c, 355d): the module and function graphs (projection.ts), PageRank,
// betweenness and the centrality rule (centrality.ts), and indexGraph's per-payload memo (graph.ts).
// Expected values: the doc comments of projection.ts and centrality.ts, worked by hand from each table
// below for the projections and the lists; PageRank and betweenness from networkx 3.4.2
// (`pagerank(G, alpha=0.85)` run to tol 1e-15 and checked against an exact linear solve;
// `betweenness_centrality(G, normalized=True)` checked against an exact Brandes over fractions), written
// as `String(Number(v.toPrecision(6)))` where a message shows them (node_modules/.ctl/red-expect.py; no
// value lies within 1e-4 of a 6-digit rounding boundary). P1's F2 (reports/P1-prove.md section 6) is the
// first fixture. Nothing is captured from running centrality.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  DAMPING,
  MAX_ITERATIONS,
  TOLERANCE,
  betweenness,
  centrality,
  pageRank,
  shown,
} from './centrality';
import { indexGraph } from './graph';
import { functionGraph, moduleGraph } from './projection';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding } from './types';

const MOD = (file: string): string => `M:${file}`;
const SYM = (ref: string): string => `S:${ref}`;
const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';

/** `<ref>` resolved; `<ref>?` resolved to a SYMBOL nothing defines; `<ref>@<status>`; `<ref>@` none. */
function target(spec: string): { readonly sym: string; readonly status: string | undefined } {
  if (spec.endsWith('?')) return { sym: `S:gone:${spec.slice(0, -1)}`, status: 'resolved' };
  const at = spec.indexOf('@');
  if (at === -1) return { sym: SYM(spec), status: 'resolved' };
  const status = spec.slice(at + 1);
  return { sym: SYM(spec.slice(0, at)), status: status === '' ? undefined : status };
}

class Graph {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();
  private serial = 0;

  node(id: string, type: string, data: Readonly<Record<string, unknown>>, name?: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    this.nodes.push(name === undefined ? { id, type, data } : { id, type, name, data });
    return true;
  }

  edge(source: string, type: string, to: string, status?: string): void {
    const data = status === undefined ? undefined : { status };
    this.edges.push(
      data === undefined ? { source, target: to, type } : { source, target: to, type, data },
    );
  }

  /** A MODULE at 1:0 that DEFINES S:<file>. */
  module(file: string): void {
    if (this.node(MOD(file), 'MODULE', { file, range: '1:0-300:0' }, file)) {
      this.edge(MOD(file), 'DEFINES', SYM(file));
    }
  }

  /** `<file>`: its MODULE; `<file>#<name>`: that declaration, declared before. */
  site(site: string): string {
    this.module(fileOfRef(site));
    return site.includes('#') ? site : MOD(site);
  }

  /** A declaration `ref` its file's MODULE DECLARES, that DEFINES S:<ref>. */
  declare(ref: string, type: string, data: Readonly<Record<string, unknown>>): void {
    const file = fileOfRef(ref);
    this.module(file);
    this.node(ref, type, data, ref.slice(file.length + 1));
    this.edge(MOD(file), 'DECLARES', ref);
    this.edge(ref, 'DEFINES', SYM(ref));
  }

  statement(text: string): void {
    const [verb = '', first = '', second = '', third = ''] = text.split(/\s+/);
    this.serial += 1;
    const id = `${verb}${String(this.serial)}`;
    const here = `${String(this.serial)}:0-${String(this.serial)}:20`;
    if (verb === 'module') {
      this.module(first);
    } else if (verb === 'def') {
      const [line = 0, col = 4] = second.split(':').map(Number);
      const name = first.slice(fileOfRef(first).length + 1);
      this.declare(first, 'METHOD', {
        file: fileOfRef(first),
        range: `${String(line)}:0-${String(line + 1)}:0`,
        name_range: `${String(line)}:${String(col)}-${String(line)}:${String(col + name.length)}`,
      });
    } else if (verb === 'class' || verb === 'member') {
      const line = Number(second);
      this.declare(first, verb === 'class' ? 'TYPE_DECL' : 'MEMBER', {
        file: fileOfRef(first),
        range: `${String(line)}:0-${String(line + 5)}:0`,
      });
    } else if (verb === 'lost') {
      // A METHOD with no location: nobody can open it.
      this.node(first, 'METHOD', {}, first.slice(fileOfRef(first).length + 1));
      this.edge(first, 'DEFINES', SYM(first));
    } else if (verb === 'import' || verb === 'whole' || verb === 'carrier') {
      const scope = this.site(first);
      const flags =
        third === 'type-only'
          ? { is_type_only: true }
          : third === 'main-only'
            ? { is_main_only: true }
            : {};
      const carrier =
        verb === 'whole'
          ? {
              resolution_status: ['unresolved'],
              resolution_reason: ['module-binding'],
              target_module: [second],
            }
          : verb === 'carrier'
            ? { resolution_status: ['unresolved'], resolution_reason: [second] }
            : {};
      this.node(id, 'IMPORT', { file: fileOfRef(first), range: here, ...flags, ...carrier });
      this.edge(scope, 'DECLARES', id);
      if (verb !== 'import' || second === '-') return;
      const { sym, status } = target(second);
      if (status === 'resolved' && !second.includes('#') && !second.endsWith('?')) {
        this.module(second);
      }
      this.edge(id, 'IMPORTS', sym, status);
    } else if (verb === 'call') {
      const file = first === '-' ? 'nowhere.py' : fileOfRef(first);
      const reason = second.startsWith('-') && second.length > 1 ? second.slice(1) : undefined;
      this.node(id, 'CALL', {
        file,
        range: here,
        ...(reason === undefined ? {} : { resolution_reason: reason }),
      });
      if (first !== '-') {
        for (const site of first.split('+')) this.edge(id, 'IN_SCOPE', this.site(site));
      }
      if (second.startsWith('-')) return;
      for (const spec of second.split(',')) {
        const { sym, status } = target(spec);
        this.edge(id, 'CALLS', sym, status);
      }
    } else {
      throw new Error(`unknown statement: ${text}`);
    }
  }
}

/**
 * One statement per line or per `;`; `# ` starts a comment. Lines are 1-based, as the schema's ranges.
 * - `module <file>`: a MODULE at 1:0 that DEFINES S:<file>.
 * - `def <file>#<name> <line>[:<col>]`: a METHOD its file's MODULE DECLARES, its name token at (line,
 *   col; col 4 by default), that DEFINES S:<file>#<name>.
 * - `class <file>#<name> <line>` and `member <file>#<name> <line>`: a TYPE_DECL or a MEMBER, at line:0
 *   with no name range, that DEFINES its SYMBOL.
 * - `lost <file>#<name>`: a METHOD with no location, that DEFINES its SYMBOL.
 * - `import <site> <to> [type-only|main-only]`: an IMPORT the site DECLARES (`<file>` its MODULE,
 *   `<file>#<name>` that declaration) with an IMPORTS edge to S:<to> (`target`; `-`: no edge). A
 *   resolved `<to>` naming a file is that file's MODULE's SYMBOL.
 * - `whole <site> <file>`: an IMPORT with no IMPORTS edge and one carrier name, `module-binding`,
 *   whose target_module is <file>.
 * - `carrier <site> <reason>`: an IMPORT with no IMPORTS edge and one carrier name with that reason.
 * - `call <site>[+<site>] <callee>[,<callee>]`: a CALL with an IN_SCOPE edge to each site in order
 *   (`-`: none) and a CALLS edge to each callee (`target`); `-`: no edge and no carrier; `-<reason>`:
 *   no edge, and that carrier reason.
 */
function graph(table: string): GraphPayload {
  const g = new Graph();
  for (const raw of table.split(/[\n;]/)) {
    const text = raw.replace(/#\s.*$/, '').trim();
    if (text !== '') g.statement(text);
  }
  return { seq: 0, nodes: g.nodes, edges: g.edges };
}

const withTop = (top: number, severity: Finding['severity'] = 'info'): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    centrality: { enabled: true, severity, top, minResolved: 0.8 },
  },
});

/** A finding as `<file>:<startRow>:<startColumn> <severity> <message> | <node ids>`. */
const line = (x: Finding): string =>
  `${x.file}:${String(x.range.startRow)}:${String(x.range.startColumn)} ${x.severity} ${x.message} | ${x.nodeIds.join(' ')}`;

/** A row up to its bracket: confidence.test.ts has what follows it (loop 14 decision 657). */
function stripCoverage(finding: Finding): Finding {
  const { coverage: _coverage, confidence: _confidence, ...rest } = finding;
  return { ...rest, message: rest.message.replace(/; .*$/, '') };
}

/** The largest gap between `got` and `want`, entry by entry; Infinity when their lengths differ. */
function gap(got: readonly number[], want: readonly number[]): number {
  if (got.length !== want.length) return Number.POSITIVE_INFINITY;
  return Math.max(0, ...want.map((w, i) => Math.abs((got[i] ?? Number.NaN) - w)));
}

// ── the projections (projection.ts) ──

describe('moduleGraph (decision 355c b, 355d Q3)', () => {
  // The payload holds c.py's MODULE first, then b.py's, a.py's and B.py's: the nodes come in code-unit
  // order of id (B.py first: localeCompare would put it after a.py). c.py and a.py each import the
  // larger index first, and out[i] still ascends (review r2).
  it('every MODULE once in id order; a distinct edge per importing pair, from an import at any depth', () => {
    const p = graph(`
      def c.py#h 4
      class c.py#K 10
      import c.py#h b.py             # in a function: c -> b
      import c.py a.py               # module level: c -> a
      import c.py#K a.py             # in a class body: c -> a again, one edge
      import b.py c.py#h             # a function's SYMBOL: the module of its definer's file, b -> c
      import a.py a.py               # a self-import: no edge, nothing counted
      import a.py c.py main-only     # a main-only import is an edge: a -> c
      import a.py b.py type-only     # so is a type-only one: a -> b
      import a.py b.py               # a -> b again, one edge
      module B.py
    `);
    const got = moduleGraph(indexGraph(p));
    // B.py 0, a.py 1, b.py 2, c.py 3.
    expect(got.nodes.map((n) => n.id)).toStrictEqual([
      MOD('B.py'),
      MOD('a.py'),
      MOD('b.py'),
      MOD('c.py'),
    ]);
    expect(got.out).toStrictEqual([[], [2, 3], [3], [1, 2]]);
    expect(got.skipped).toStrictEqual({ IMPORTS: {} });
  });

  it("whole-module names are edges; what gives none is counted under IMPORTS by importsModuleEdges' keys", () => {
    const p = graph(`
      module c.py
      import a.py b.py
      whole a.py b.py                # b again through the carrier: one edge
      whole a.py c.py                # c's MODULE: a -> c
      whole a.py nowhere.py          # no MODULE for that file: no-module
      import a.py x@external
      import a.py y@external
      import a.py z@                 # no status: unknown
      import a.py gone?              # resolved, but nothing DEFINES it: no-definer
      import a.py -                  # no edge and no carrier: no-edge
      carrier a.py no-resolver       # a carrier name with no target: its reason
    `);
    const got = moduleGraph(indexGraph(p));
    expect(got.nodes.map((n) => n.id)).toStrictEqual([MOD('a.py'), MOD('b.py'), MOD('c.py')]);
    expect(got.out).toStrictEqual([[1, 2], [], []]);
    expect(got.skipped).toStrictEqual({
      IMPORTS: {
        'no-module': 1,
        external: 2,
        unknown: 1,
        'no-definer': 1,
        'no-edge': 1,
        'no-resolver': 1,
      },
    });
  });

  it('the nodes are the MODULE nodes themselves; an empty payload is an empty graph', () => {
    const p = graph('module a.py');
    expect(moduleGraph(indexGraph(p)).nodes).toStrictEqual([p.nodes[0]]);
    expect(moduleGraph(indexGraph({ seq: 0, nodes: [], edges: [] }))).toStrictEqual({
      nodes: [],
      out: [],
      skipped: { IMPORTS: {} },
    });
  });
});

/**
 * main, run and helper in p.py, the class Box, load and save in q.py, the MEMBER cfg; p.py imports
 * q.py. The call edges: main -> run, helper; run -> load, save, Box; helper -> load, Box; save -> load.
 * p.py's module-level call is an edge from p.py's MODULE (2026-12-22). Left out: load's call to itself
 * (nothing counted), main's calls to the MEMBER and to q.py's MODULE (callee-not-function 2), to `len` (external) and the
 * call with no edge (no-edge). The module graph: p.py -> q.py, and numpy is external.
 */
const CALLS_TABLE = `
  def p.py#main 1
  def p.py#run 5
  def p.py#helper 9
  class p.py#Box 20
  def q.py#load 1
  def q.py#save 5
  member p.py#cfg 30
  import p.py q.py
  import p.py numpy@external
  call p.py#main p.py#run
  call p.py#main p.py#helper
  call p.py#main p.py#helper          # again: one edge
  call p.py#run q.py#load,q.py#save   # one CALL, two CALLS edges
  call p.py#run p.py#Box              # a class: a call to its constructor
  call p.py#helper q.py#load
  call p.py#helper p.py#Box
  call q.py#save q.py#load
  call q.py#load q.py#load            # recursion: no edge, nothing counted
  call p.py p.py#helper               # module level: p.py -> helper
  call p.py#main p.py#cfg             # a MEMBER: callee-not-function
  call p.py#main q.py                 # a MODULE: callee-not-function
  call p.py#main len@external
  call p.py#main -
`;

describe('functionGraph (decision 355c b, 355d Q1, Q2)', () => {
  it('METHODs and TYPE_DECLs in id order; an edge per distinct caller and callee; what gives none, counted', () => {
    const got = functionGraph(indexGraph(graph(CALLS_TABLE)));
    // M:p.py 0, Box 1, helper 2, main 3, run 4, load 5, save 6 (`M` before `p`, `B` before `h`).
    expect(got.nodes.map((n) => n.id)).toStrictEqual([
      'M:p.py',
      'p.py#Box',
      'p.py#helper',
      'p.py#main',
      'p.py#run',
      'q.py#load',
      'q.py#save',
    ]);
    expect(got.out).toStrictEqual([[2], [], [1, 5], [2, 4], [1, 5, 6], [], [5]]);
    expect(got.skipped).toStrictEqual({
      CALLS: {
        'callee-not-function': 2,
        external: 1,
        'no-edge': 1,
      },
    });
  });

  // Each CALL in turn: what it counts depends on the step it stops at.
  it('a CALL with no usable definer counts only why; outside a function or module only outside-function', () => {
    const p = graph(`
      def a.py#f 1
      def a.py#g 5
      def a.py#h 9
      class a.py#K 20
      member a.py#v 30
      member a.py#u 40
      call a.py x@external           # module level, nothing usable: external, not outside-function
      call a.py a.py#v               # module level, a MEMBER: callee-not-function
      call - a.py#f                  # no IN_SCOPE edge: outside-function
      call a.py#K a.py#f             # in a class body: outside-function
      call a.py#f a.py#f,a.py#v      # itself and a MEMBER: no edge, callee-not-function 1
      call a.py#f x@ambiguous,a.py#g # one unusable edge and one usable: ambiguous 1, and f -> g
      call a.py#h+a.py#f a.py#K      # the first IN_SCOPE edge names the caller: h -> K
      call a.py+a.py#g a.py#h        # the first IN_SCOPE edge is the MODULE: a.py -> h, no g -> h
      call a.py#h a.py#g,a.py#v,a.py # a METHOD, a MEMBER and a MODULE: h -> g, callee-not-function 2
      call a.py#h a.py#u             # the MEMBER u, then f, define it: callee-not-function 1, h -> f
      call a.py#f -no-definition     # no edge: the carrier's reason
      call a.py#f gone?              # resolved, nothing DEFINES it: no-definer
      call a.py#f z@                 # no status: unknown
    `);
    // u's SYMBOL gets a second definer, the METHOD f, after the MEMBER u (review r2: every definer counts).
    const twoDefiners: GraphPayload = {
      ...p,
      edges: [...p.edges, { source: 'a.py#f', target: SYM('a.py#u'), type: 'DEFINES' }],
    };
    const got = functionGraph(indexGraph(twoDefiners));
    // M:a.py 0, K 1, f 2, g 3, h 4.
    expect(got.nodes.map((n) => n.id)).toStrictEqual([
      'M:a.py',
      'a.py#K',
      'a.py#f',
      'a.py#g',
      'a.py#h',
    ]);
    expect(got.out).toStrictEqual([[4], [], [3], [], [1, 2, 3]]);
    expect(got.skipped).toStrictEqual({
      CALLS: {
        external: 1,
        'outside-function': 2,
        'callee-not-function': 5,
        ambiguous: 1,
        'no-definition': 1,
        'no-definer': 1,
        unknown: 1,
      },
    });
  });

  // BMO-266 (controller decision 510d): an ambiguous call has an edge per candidate and is one call.
  it('a CALL adds one per reason, however many of its edges give it; its resolved and ambiguous edges count', () => {
    const got = functionGraph(
      indexGraph(
        graph(`
      def a.py#f 1
      def a.py#g 5
      def a.py#h 9
      call a.py#f a.py#f@ambiguous,a.py#g@ambiguous,a.py#h@ambiguous
      call a.py#f a.py#g@ambiguous
      call a.py#f gone?,lost?,x@external,a.py#g
    `),
      ),
    );
    // 2026-12-22: an ambiguous call may reach each candidate (f itself: recursion, no edge), and still
    // counts as ambiguous.
    expect(got.out).toStrictEqual([[1, 2], [], []]);
    expect(got.skipped).toStrictEqual({ CALLS: { ambiguous: 2, 'no-definer': 1, external: 1 } });
  });

  // Spelled out by hand: the table builder keeps one node per id (review r2).
  it('a repeated id is one node: the first METHOD node, else TYPE_DECL; the first MODULE; a CALL read once', () => {
    const decl: GraphNode = {
      id: 'a.py#X',
      type: 'TYPE_DECL',
      data: { file: 'a.py', range: '2:0-3:0' },
    };
    const fn: GraphNode = {
      id: 'a.py#X',
      type: 'METHOD',
      data: { file: 'a.py', range: '5:0-6:0' },
    };
    const first: GraphNode = {
      id: 'M:a.py',
      type: 'MODULE',
      data: { file: 'a.py', range: '1:0-9:0' },
    };
    const again: GraphNode = {
      id: 'M:a.py',
      type: 'MODULE',
      data: { file: 'a.py', range: '1:0-9:0' },
    };
    const call: GraphNode = { id: 'c1', type: 'CALL', data: { file: 'a.py', range: '7:0-7:5' } };
    const index = indexGraph({
      seq: 0,
      nodes: [decl, first, fn, again, call, { ...call }],
      edges: [{ source: 'c1', target: 'S:len', type: 'CALLS', data: { status: 'external' } }],
    });
    const functions = functionGraph(index);
    expect(functions.nodes).toHaveLength(1);
    expect(functions.nodes[0]).toBe(fn);
    expect(functions.out).toStrictEqual([[]]);
    expect(functions.skipped).toStrictEqual({ CALLS: { external: 1 } });
    const modules = moduleGraph(index);
    expect(modules.nodes).toHaveLength(1);
    expect(modules.nodes[0]).toBe(first);
  });

  // A1 (decision 415): an inline METHOD (an object-literal member, `inline: true`) DEFINES no SYMBOL,
  // but it is a METHOD: it is a node of the function graph, and a call IN_SCOPE to it is its edge.
  it('an inline METHOD is a node and a caller, though it DEFINES nothing (decision 415)', () => {
    const p = graph(`
      def a.ts#helper 1
      call a.ts#t.run a.ts#helper     # IN_SCOPE to the inline METHOD below: t.run -> helper
    `);
    const inline: GraphNode = {
      id: 'a.ts#t.run',
      type: 'METHOD',
      name: 'run',
      data: { file: 'a.ts', range: '3:19-3:40', name_range: '3:19-3:22', inline: true },
    };
    const got = functionGraph(
      indexGraph({
        ...p,
        nodes: [...p.nodes, inline],
        edges: [...p.edges, { source: MOD('a.ts'), target: 'a.ts#t.run', type: 'DECLARES' }],
      }),
    );
    // M:a.ts 0, helper 1, t.run 2: the MODULE DECLARES t.run, so a.ts -> t.run (2026-12-22).
    expect(got.nodes.map((n) => n.id)).toStrictEqual(['M:a.ts', 'a.ts#helper', 'a.ts#t.run']);
    expect(got.out).toStrictEqual([[2], [], [1]]);
    expect(got.skipped).toStrictEqual({ CALLS: {} });
  });

  it('an empty payload is an empty graph', () => {
    expect(functionGraph(indexGraph({ seq: 0, nodes: [], edges: [] }))).toStrictEqual({
      nodes: [],
      out: [],
      skipped: { CALLS: {} },
      possible: { in: [], out: [] },
    });
  });
});

// ── PageRank and betweenness (networkx) ──

/** P1's F2: 0 app, 1 cfg, 2 cli, 3 svc, 4 types, 5 worker. */
const F2 = [[1, 3], [4], [3], [1, 4], [], [4]];
/** A 7-cycle 0..6 and a tail 8 -> 7 -> 0: the cycle's period keeps PageRank's change at 0.85^k. */
const CYCLE_TAIL = [[1], [2], [3], [4], [5], [6], [0], [0], [7]];
/** Two chains and an isolated node: three dangling nodes. */
const COMPONENTS = [[1], [], [3], [4], [], []];
const DIAMOND = [[1, 2], [3], [3], []];
const IN_STAR = [[], [0], [0], [0], [0]];
const OUT_STAR = [[1, 2, 3, 4], [], [], [], []];
/** 40 nodes, 110 edges from a fixed LCG (red-expect.py lcg_graph(40, 110, 20261209)). */
const LCG40 = [
  [32],
  [6, 12, 15, 19, 36],
  [13, 14, 21, 28, 30],
  [33],
  [22, 37],
  [],
  [17, 18, 39],
  [12],
  [9, 12, 13, 19, 23],
  [8, 11, 34],
  [25, 26],
  [24, 32, 34],
  [34, 35],
  [18, 34],
  [24],
  [25, 29, 37],
  [4, 9],
  [16],
  [6, 15, 31, 37, 38],
  [4, 9, 15, 22],
  [10, 13, 14, 16, 17, 25],
  [8, 11, 12, 18, 26, 37],
  [3, 23, 31],
  [9, 26, 29],
  [13, 21, 29, 31],
  [37],
  [6, 10],
  [13, 25],
  [5, 14, 24, 25, 27],
  [4, 33],
  [0, 16],
  [8, 17, 26, 29, 30],
  [0, 18, 35],
  [],
  [11, 27],
  [0, 30],
  [16, 25, 28],
  [17, 22, 35],
  [4],
  [7, 17, 20, 22],
];

describe('pageRank (damping 0.85, as networkx pagerank)', () => {
  it('the constants: damping 0.85, tolerance 1e-12, a guard of 1000 iterations', () => {
    expect([DAMPING, TOLERANCE, MAX_ITERATIONS]).toStrictEqual([0.85, 1e-12, 1000]);
  });

  it("P1's F2: types 0.387475, cfg 0.191093, svc 0.181755, app, cli and worker 0.0798923", () => {
    expect(
      gap(
        pageRank(F2),
        [
          0.07989234506502486, 0.19109250285240637, 0.07989234506502486, 0.18175508502293156,
          0.3874753769295873, 0.07989234506502486,
        ],
      ),
    ).toBeLessThan(1e-10);
  });

  // 161 iterations reach the tolerance here; after 100 the error is still 6.8e-9. Stopping when the change
  // is under 1e-12 leaves 3.3e-13; under n * 1e-12 (networkx's rule) 2.8e-12 (review r2).
  it('a cycle with a tail: iterated until the change is below the tolerance, not a fixed count', () => {
    expect(
      gap(
        pageRank(CYCLE_TAIL),
        [
          0.14968551430136204, 0.1438993538228244, 0.1389811174160674, 0.13480061647032396,
          0.13124719066644203, 0.1282267787331424, 0.1256594285898377, 0.030833333333333338,
          0.01666666666666667,
        ],
      ),
    ).toBeLessThan(1e-12);
  });

  it('dangling nodes spread their rank over every node', () => {
    expect(
      gap(
        pageRank(COMPONENTS),
        [
          0.10784578053383659, 0.19951469398759766, 0.1078457805338366, 0.1995146939875977,
          0.27743327042329463, 0.1078457805338366,
        ],
      ),
    ).toBeLessThan(1e-10);
    expect(
      gap(
        pageRank(DIAMOND),
        [0.13750429700928155, 0.1959436232382262, 0.1959436232382262, 0.4706084565142661],
      ),
    ).toBeLessThan(1e-10);
  });

  it('a star, inward and outward: a node with several out-edges splits its rank evenly', () => {
    expect(
      gap(
        pageRank(IN_STAR),
        [
          0.5238095238095241, 0.11904761904761907, 0.1190476190476191, 0.11904761904761907,
          0.11904761904761907,
        ],
      ),
    ).toBeLessThan(1e-10);
    expect(
      gap(
        pageRank(OUT_STAR),
        [
          0.17094017094017103, 0.20726495726495736, 0.2072649572649574, 0.20726495726495742,
          0.2072649572649574,
        ],
      ),
    ).toBeLessThan(1e-10);
  });

  it('one node is 1, two joined by one edge 0.350877 and 0.649123, none is []', () => {
    expect(gap(pageRank([[]]), [1])).toBeLessThan(1e-12);
    expect(gap(pageRank([[1], []]), [0.3508771929824562, 0.6491228070175439])).toBeLessThan(1e-10);
    expect(pageRank([])).toStrictEqual([]);
  });

  it('40 nodes and 110 edges', () => {
    expect(
      gap(
        pageRank(LCG40),
        [
          0.053138821676317956, 0.0044984480304968676, 0.0044984480304968676, 0.0175430575458305,
          0.04736163421478667, 0.005646699382521345, 0.021859407177609334, 0.006770486710796015,
          0.021371324025832673, 0.03732723848152719, 0.015372151599382287, 0.034324745141541976,
          0.016048205908889883, 0.024440817440035314, 0.007370587831735249, 0.01383532161476884,
          0.05013007348876949, 0.03607313117806114, 0.03930395115924715, 0.008896309280072888,
          0.006770486710796015, 0.009861055938637973, 0.04603979828941282, 0.021176182630222053,
          0.021637043496266533, 0.028537743542225477, 0.023328355964367026, 0.023499962665826702,
          0.0067544197177910464, 0.023916088143796983, 0.02945664976654472, 0.028822600985859155,
          0.05939179091213735, 0.02957438440556651, 0.04200767831365967, 0.0453967609488643,
          0.005263184195681335, 0.06088288699523641, 0.011180119727568884, 0.010691946730819515,
        ],
      ),
    ).toBeLessThan(1e-12);
  });
});

describe('betweenness (exact, directed, normalized, as networkx betweenness_centrality)', () => {
  it("P1's F2: svc 0.125, cfg 0.025 (app -> types has two shortest paths)", () => {
    expect(gap(betweenness(F2), [0, 0.025, 0, 0.125, 0, 0])).toBeLessThan(1e-12);
  });

  it('a cycle with a tail, two components, a diamond, the stars', () => {
    expect(
      gap(
        betweenness(CYCLE_TAIL),
        [
          0.48214285714285715, 0.44642857142857145, 0.4107142857142857, 0.375, 0.3392857142857143,
          0.30357142857142855, 0.26785714285714285, 0.125, 0,
        ],
      ),
    ).toBeLessThan(1e-12);
    expect(gap(betweenness(COMPONENTS), [0, 0, 0, 0.05, 0, 0])).toBeLessThan(1e-12);
    expect(
      gap(betweenness(DIAMOND), [0, 0.08333333333333333, 0.08333333333333333, 0]),
    ).toBeLessThan(1e-12);
    expect(gap(betweenness(IN_STAR), [0, 0, 0, 0, 0])).toBeLessThan(1e-12);
    expect(gap(betweenness(OUT_STAR), [0, 0, 0, 0, 0])).toBeLessThan(1e-12);
  });

  it('two nodes or fewer: every value 0; none is []', () => {
    expect(betweenness([[1], [0]])).toStrictEqual([0, 0]);
    expect(betweenness([[]])).toStrictEqual([0]);
    expect(betweenness([])).toStrictEqual([]);
  });

  // Each of the 100,000 searches reaches its source alone. A search that resets all n entries writes
  // 10^10 entries in all, tens of seconds; the bound is far above the touched-only cost (review r2).
  it('each search resets only what it touched: 100,000 nodes with no edge, all 0, in well under 2 s', () => {
    const start = performance.now();
    const got = betweenness(Array.from({ length: 100_000 }, () => []));
    const ms = performance.now() - start;
    expect(got).toHaveLength(100_000);
    expect(got.every((v) => v === 0)).toBe(true);
    expect(ms).toBeLessThan(2000);
  });

  it('40 nodes and 110 edges', () => {
    expect(
      gap(
        betweenness(LCG40),
        [
          0.03646134567187199, 0, 0, 0.00811965811965812, 0.07948235974551764, 0,
          0.1278805989332305, 0.005883297988561146, 0.10263157894736842, 0.1058784782468993,
          0.009424201529464687, 0.08364661654135339, 0.03902544823597455, 0.059269969796285585,
          0.011752136752136752, 0.016515648094595464, 0.08245774693143114, 0.027480560375297218,
          0.16251365593470857, 0.019823597455176402, 0.040228777070882335, 0.046941070625281155,
          0.14768009768009768, 0.06337317653107127, 0.10347503373819163, 0.035335132703553755,
          0.09497943576890945, 0.023931623931623933, 0.019163292847503375, 0.028767431399010345,
          0.03521785232311548, 0.13789602210654842, 0.07360548807917229, 0, 0.06004434162328899,
          0.05225563909774436, 0.004993252361673414, 0.11054559475612107, 0.004610886189833558,
          0.08580746738641476,
        ],
      ),
    ).toBeLessThan(1e-12);
  });
});

describe('shown (6 significant digits)', () => {
  it('rounds to 6 significant digits; equal shown values are a tie', () => {
    expect(shown(0.3874753769295873)).toBe(0.387475);
    expect(shown(0.19109250285240637)).toBe(0.191093);
    expect(shown(2 / 3)).toBe(0.666667);
    expect(shown(0.0000171506489)).toBe(0.0000171506);
    expect(shown(123456.7)).toBe(123457);
    expect(shown(0.5)).toBe(0.5);
    expect(shown(0)).toBe(0);
    // COMPONENTS' nodes 0 and 2 differ in their last bit and show the same.
    expect(0.10784578053383659).not.toBe(0.1078457805338366);
    expect(shown(0.10784578053383659)).toBe(shown(0.1078457805338366));
  });

  // 2^-10 is 0.0009765625 exactly: a tie at the sixth digit, which toPrecision takes upward.
  it('an exact tie at the sixth digit goes to the larger value, as toPrecision does', () => {
    expect(shown(2 ** -10)).toBe(0.000976563);
  });
});

// ── the rule ──

/** P1's F2 as modules: app and cli import svc; app, svc import cfg; svc, cfg and worker import types. */
const F2_MODULES = `
  import app.py svc.py
  import app.py cfg.py
  import cli.py svc.py
  import svc.py types.py
  import svc.py cfg.py
  import cfg.py types.py
  import worker.py types.py
`;
const F2_ROWS = {
  app: 'app.py:0:0 info module app.py: pagerank 0.0798923 (#4), betweenness 0, in-degree 0, out-degree 2 (#1) (6 modules) | M:app.py',
  cfg: 'cfg.py:0:0 info module cfg.py: pagerank 0.191093 (#2), betweenness 0.025 (#2), in-degree 2 (#2), out-degree 1 (#3) (6 modules) | M:cfg.py',
  cli: 'cli.py:0:0 info module cli.py: pagerank 0.0798923 (#4), betweenness 0, in-degree 0, out-degree 1 (#3) (6 modules) | M:cli.py',
  svc: 'svc.py:0:0 info module svc.py: pagerank 0.181755 (#3), betweenness 0.125 (#1), in-degree 2 (#2), out-degree 2 (#1) (6 modules) | M:svc.py',
  types:
    'types.py:0:0 info module types.py: pagerank 0.387475 (#1), betweenness 0, in-degree 3 (#1), out-degree 0 (6 modules) | M:types.py',
  worker:
    'worker.py:0:0 info module worker.py: pagerank 0.0798923 (#4), betweenness 0, in-degree 0, out-degree 1 (#3) (6 modules) | M:worker.py',
};

/** The twelve-module case's file `i`, and its row. */
const m = (i: number): string => `m${String(i).padStart(2, '0')}.py`;
/** A module's finding at 1:0 in a graph of `n` modules. */
const moduleLine = (n: number, file: string, text: string): string =>
  `${file}:0:0 info module ${file}: ${text} (${String(n)} modules) | M:${file}`;
const row = (file: string, text: string): string =>
  `${file}:0:0 info module ${file}: ${text} (12 modules) | M:${file}`;

describe('centrality (G1a, BMO-215)', () => {
  // Lists of 5: pagerank types, cfg, svc (in-degree 1 or more); betweenness svc, cfg; in-degree types,
  // cfg, svc (2 and 2: cfg.py first); out-degree app, svc (2), cfg, cli, worker (1). Every module.
  it("P1's F2 under the defaults: one finding per module in a list, in compareFindings order", () => {
    const got = centrality(graph(F2_MODULES), ANALYZE_DEFAULTS);
    expect(got.findings.map(line)).toStrictEqual([
      F2_ROWS.app,
      F2_ROWS.cfg,
      F2_ROWS.cli,
      F2_ROWS.svc,
      F2_ROWS.types,
      F2_ROWS.worker,
    ]);
    expect(got.skipped).toStrictEqual({ CALLS: {}, IMPORTS: {} });
  });

  // top 1: pagerank types; betweenness svc; in-degree types; out-degree app and svc tie at 2, and
  // app.py comes first. top 2 adds cfg (pagerank, betweenness and in-degree second).
  it('top keeps that many per list; a tie goes to the earlier file', () => {
    expect(centrality(graph(F2_MODULES), withTop(1)).findings.map(line)).toStrictEqual([
      F2_ROWS.app,
      F2_ROWS.svc,
      F2_ROWS.types,
    ]);
    expect(centrality(graph(F2_MODULES), withTop(2)).findings.map(line)).toStrictEqual([
      F2_ROWS.app,
      F2_ROWS.cfg,
      F2_ROWS.svc,
      F2_ROWS.types,
    ]);
  });

  it('top 0 or less keeps nothing, and the tally is still given', () => {
    for (const top of [0, -1]) {
      expect(
        centrality(graph(`${F2_MODULES}\nimport app.py x@external`), withTop(top)),
      ).toStrictEqual({ findings: [], skipped: { CALLS: {}, IMPORTS: { external: 1 } } });
    }
  });

  it("the config's severity reaches every finding", () => {
    const got = centrality(graph(F2_MODULES), withTop(1, 'error')).findings;
    expect(got.map((x) => x.severity)).toStrictEqual(['error', 'error', 'error']);
  });

  // The function graph has p.py's MODULE too, for its module-level call (p.py -> helper; 2026-12-22): it
  // moves every value but is not listed, ranked or counted. Function lists of 5 (networkx 3.4.2): pagerank
  // load, Box, helper, run, save (main #6); betweenness helper (0.1), run (0.0666667); in-degree load 3,
  // Box and helper 2, run and save 1; out-degree run 3, main and helper 2, save 1. The module graph:
  // q.py (pagerank, in-degree) and p.py (out-degree).
  it('functions and classes, at their name token or range; both graphs; what each left out', () => {
    const got = centrality(graph(CALLS_TABLE), ANALYZE_DEFAULTS);
    const fn = '(6 functions and classes)';
    expect(got.findings.map((x) => line(stripCoverage(x)))).toStrictEqual([
      'p.py:0:0 info module p.py: pagerank 0.350877 (#2), betweenness 0, in-degree 0, out-degree 1 (#1) (2 modules) | M:p.py',
      `p.py:0:4 info function main: pagerank 0.0766978 (#6), betweenness 0, in-degree 0, out-degree 2 (#2) ${fn} | p.py#main`,
      `p.py:4:4 info function run: pagerank 0.109294 (#4), betweenness 0.0666667 (#2), in-degree 1 (#4), out-degree 3 (#1) ${fn} | p.py#run`,
      `p.py:8:4 info function helper: pagerank 0.174487 (#3), betweenness 0.1 (#1), in-degree 2 (#2), out-degree 2 (#2) ${fn} | p.py#helper`,
      `p.py:19:0 info class Box: pagerank 0.181822 (#2), betweenness 0, in-degree 2 (#2), out-degree 0 ${fn} | p.py#Box`,
      'q.py:0:0 info module q.py: pagerank 0.649123 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (2 modules) | M:q.py',
      `q.py:0:4 info function load: pagerank 0.273336 (#1), betweenness 0, in-degree 3 (#1), out-degree 0 ${fn} | q.py#load`,
      `q.py:4:4 info function save: pagerank 0.107665 (#5), betweenness 0, in-degree 1 (#4), out-degree 1 (#4) ${fn} | q.py#save`,
    ]);
    const box = got.findings[4];
    expect(box === undefined ? undefined : stripCoverage(box)).toStrictEqual({
      ruleId: 'centrality',
      severity: 'info',
      message: `class Box: pagerank 0.181822 (#2), betweenness 0, in-degree 2 (#2), out-degree 0 ${fn}`,
      file: 'p.py',
      range: { startRow: 19, startColumn: 0, endRow: 24, endColumn: 0 },
      nodeIds: ['p.py#Box'],
    });
    expect(got.findings[2]?.range).toStrictEqual({
      startRow: 4,
      startColumn: 4,
      endRow: 4,
      endColumn: 7,
    });
    expect(got.skipped).toStrictEqual({
      CALLS: { 'callee-not-function': 2, external: 1, 'no-edge': 1 },
      IMPORTS: { external: 1 },
    });
  });

  // 2026-12-22: a MODULE in the function graph is not listed, counted or ranked. a.py's top-level code
  // calls f and g (out-degree 2), more than any function; h's out-degree 1 is still #1 among the three.
  it('a MODULE moves the values but takes no rank: the best function is #1', () => {
    const got = centrality(
      graph(
        'def a.py#f 1; def a.py#g 3; def a.py#h 5; call a.py a.py#f; call a.py a.py#g; call a.py#h a.py#f',
      ),
      ANALYZE_DEFAULTS,
    );
    const h = got.findings.find((x) => x.nodeIds[0] === 'a.py#h');
    expect(h?.message).toContain('out-degree 1 (#1) (3 functions and classes)');
    expect(got.findings.map((x) => x.nodeIds[0])).toStrictEqual(['a.py#f', 'a.py#g', 'a.py#h']);
  });

  // b and a are both called once by main, at the same place (3:4): a tie of value, file, row and
  // column, which the id breaks. The payload holds b first.
  it('a tie of value and place goes to the smaller id', () => {
    const p = graph(
      'def p.py#main 1; def p.py#b 3; def p.py#a 3; call p.py#main p.py#b; call p.py#main p.py#a',
    );
    expect(centrality(p, withTop(1)).findings.map((x) => line(stripCoverage(x)))).toStrictEqual([
      'p.py:0:4 info function main: pagerank 0.25974 (#3), betweenness 0, in-degree 0, out-degree 2 (#1) (3 functions and classes) | p.py#main',
      'p.py:2:4 info function a: pagerank 0.37013 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (3 functions and classes) | p.py#a',
    ]);
  });

  // main calls two functions of equal value whose ids run opposite to their place, so the id never
  // decides: b by row (3 before 7), b by column (3:4 before 3:20), q.py's a by file though r.py's b is
  // on an earlier row (review r2).
  it.each([
    ['row', 'def p.py#a 7; def p.py#b 3', 'p.py#a', 'p.py#b', 'p.py:2:4 info function b', 'p.py#b'],
    [
      'column',
      'def p.py#a 3:20; def p.py#b 3:4',
      'p.py#a',
      'p.py#b',
      'p.py:2:4 info function b',
      'p.py#b',
    ],
    [
      'file',
      'def q.py#a 9; def r.py#b 2',
      'q.py#a',
      'r.py#b',
      'q.py:8:4 info function a',
      'q.py#a',
    ],
  ])('a tie of value goes to the earlier %s', (_by, defs, first, second, at, id) => {
    const p = graph(`def p.py#main 1; ${defs}; call p.py#main ${first}; call p.py#main ${second}`);
    expect(centrality(p, withTop(1)).findings.map((x) => line(stripCoverage(x)))).toStrictEqual([
      'p.py:0:4 info function main: pagerank 0.25974 (#3), betweenness 0, in-degree 0, out-degree 2 (#1) (3 functions and classes) | p.py#main',
      `${at}: pagerank 0.37013 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (3 functions and classes) | ${id}`,
    ]);
  });

  // b, c and d import g and h, and a imports h. Only g and h have callers, so the pagerank list holds
  // those two and no in-degree-0 module, though a, b, c and d tie at the base score; out-degree keeps b,
  // c and d (2 each), not a (review r2).
  it('the pagerank list holds only the nodes with in-degree 1 or more', () => {
    const p = graph(`
      import a.py h.py
      import b.py g.py
      import b.py h.py
      import c.py g.py
      import c.py h.py
      import d.py g.py
      import d.py h.py
    `);
    expect(centrality(p, withTop(3)).findings.map(line)).toStrictEqual([
      moduleLine(
        6,
        'b.py',
        'pagerank 0.106383 (#3), betweenness 0, in-degree 0, out-degree 2 (#1)',
      ),
      moduleLine(
        6,
        'c.py',
        'pagerank 0.106383 (#3), betweenness 0, in-degree 0, out-degree 2 (#1)',
      ),
      moduleLine(
        6,
        'd.py',
        'pagerank 0.106383 (#3), betweenness 0, in-degree 0, out-degree 2 (#1)',
      ),
      moduleLine(
        6,
        'g.py',
        'pagerank 0.242021 (#2), betweenness 0, in-degree 3 (#2), out-degree 0',
      ),
      moduleLine(
        6,
        'h.py',
        'pagerank 0.332447 (#1), betweenness 0, in-degree 4 (#1), out-degree 0',
      ),
    ]);
  });

  // m05 and m06 differ in PageRank (0.1834096337979002 and 0.18341002077490198, networkx) but both
  // show 0.18341, 1.3e-7 and 4.8e-7 from a rounding boundary: a tie, so they share #1 and m05.py comes
  // first, and top 1 leaves m06 out. Compared raw, m06 would come first and m05 would be #2. m01 leads
  // out-degree (3, with m02 and m05: m01.py first); m05 leads betweenness and in-degree (3, tied with
  // m06) (review r2).
  it('values compare as shown: equal to 6 digits is a tie, ranked together and ordered by file', () => {
    const out = [[4], [0, 2, 5], [3, 6, 7], [], [5, 6], [3, 6, 7], [2, 5], []];
    const table = out.flatMap((targets, i) => [
      `module ${m(i)}`,
      ...targets.map((j) => `import ${m(i)} ${m(j)}`),
    ]);
    expect(centrality(graph(table.join('\n')), withTop(1)).findings.map(line)).toStrictEqual([
      moduleLine(
        8,
        'm01.py',
        'pagerank 0.0485559 (#8), betweenness 0, in-degree 0, out-degree 3 (#1)',
      ),
      moduleLine(
        8,
        'm05.py',
        'pagerank 0.18341 (#1), betweenness 0.154762 (#1), in-degree 3 (#1), out-degree 3 (#1)',
      ),
    ]);
  });

  // ghost (no location) has the most callers: first in pagerank and in-degree, but it takes no place,
  // so x does, ranked #2 among all three nodes.
  it('a node with no location takes no place in a list, and still counts in every rank and in n', () => {
    const p = graph(`
      def p.py#main 1
      def p.py#x 5
      lost p.py#ghost
      call p.py#main p.py#ghost
      call p.py#x p.py#ghost
      call p.py#main p.py#x
    `);
    expect(centrality(p, withTop(1)).findings.map((x) => line(stripCoverage(x)))).toStrictEqual([
      'p.py:0:4 info function main: pagerank 0.19758 (#3), betweenness 0, in-degree 0, out-degree 2 (#1) (3 functions and classes) | p.py#main',
      'p.py:4:4 info function x: pagerank 0.281551 (#2), betweenness 0, in-degree 1 (#2), out-degree 1 (#2) (3 functions and classes) | p.py#x',
    ]);
  });

  // 12 modules, 26 edges (red-expect.py lcg_graph(12, 26, 355)); lists of 3: pagerank m07, m05, m08;
  // betweenness m05, m08, m07; in-degree m07 5, then m02 and m08 at 3; out-degree m10 6, m05 4, then
  // m01 and m09 at 3 (m01.py first). Ranks run over all 12.
  it('twelve modules, top 3: each list in value order, ranks over the whole graph', () => {
    const out = [
      [4, 8],
      [7, 9, 11],
      [7],
      [],
      [7],
      [0, 1, 9, 11],
      [8],
      [2, 6],
      [5],
      [5, 7, 8],
      [0, 1, 2, 4, 7, 9],
      [2, 3],
    ];
    const table = out.flatMap((targets, i) => [
      `module ${m(i)}`,
      ...targets.map((j) => `import ${m(i)} ${m(j)}`),
    ]);
    const got = centrality(graph(table.join('\n')), withTop(3));
    expect(got.findings.map(line)).toStrictEqual([
      row(
        'm01.py',
        'pagerank 0.048892 (#8), betweenness 0.0409091 (#9), in-degree 2 (#5), out-degree 3 (#3)',
      ),
      row(
        'm02.py',
        'pagerank 0.122307 (#4), betweenness 0.0727273 (#8), in-degree 3 (#2), out-degree 1 (#8)',
      ),
      row(
        'm05.py',
        'pagerank 0.147262 (#2), betweenness 0.445455 (#1), in-degree 2 (#5), out-degree 4 (#2)',
      ),
      row(
        'm07.py',
        'pagerank 0.185811 (#1), betweenness 0.304545 (#3), in-degree 5 (#1), out-degree 2 (#5)',
      ),
      row(
        'm08.py',
        'pagerank 0.134199 (#3), betweenness 0.354545 (#2), in-degree 3 (#2), out-degree 1 (#8)',
      ),
      row('m10.py', 'pagerank 0.015415 (#12), betweenness 0, in-degree 0, out-degree 6 (#1)'),
    ]);
  });

  // Node order is by id, so a store that returns the payload in another order gives the same answer
  // (the memory and falkor stores), every value and rank included.
  it('a payload in reverse order gives the same findings and tally', () => {
    for (const table of [F2_MODULES, CALLS_TABLE]) {
      const p = graph(table);
      const reversed: GraphPayload = {
        seq: 0,
        nodes: p.nodes.toReversed(),
        edges: p.edges.toReversed(),
      };
      expect(centrality(reversed, ANALYZE_DEFAULTS)).toStrictEqual(centrality(p, ANALYZE_DEFAULTS));
    }
    expect(centrality(graph(F2_MODULES), ANALYZE_DEFAULTS).findings).toHaveLength(6);
  });

  it('an empty payload: no finding, and an empty tally under each edge type', () => {
    expect(centrality({ seq: 0, nodes: [], edges: [] }, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { CALLS: {}, IMPORTS: {} },
    });
  });
});

describe('indexGraph: one index per payload object (G1a, decision 355d Q9)', () => {
  it('the same payload object gives the same index; an equal payload in another object its own', () => {
    const p = graph(F2_MODULES);
    const index = indexGraph(p);
    expect(indexGraph(p)).toBe(index);
    const copy: GraphPayload = { seq: p.seq, nodes: [...p.nodes], edges: [...p.edges] };
    const other = indexGraph(copy);
    expect(other).not.toBe(index);
    expect(other.node(MOD('app.py'))).toBe(index.node(MOD('app.py')));
    expect(indexGraph(copy)).toBe(other);
    // Every payload keeps its own: the first is still remembered after the second (review r2).
    expect(indexGraph(p)).toBe(index);
  });
});

// BMO-224 (decisions 372, 392): call coverage beside function-graph findings.
const P1 = `
  def a.py#f 1; def a.py#g 3; def a.py#h 5; class a.py#K 7; member a.py#v 9
  import b.py a.py
  call a.py#f a.py#g
  call a.py#f a.py#h,a.py#g
  call a.py#g os@external
  call a.py#g x@unresolved
  call a.py#h -receiver-unknown
  call a.py a.py#f
  call a.py#h a.py#v
  call a.py#h a.py#K,y@external
  call a.py#g a.py#zz?
`;

const P1_FN_COVERAGE = { seen: 3, total: 8, unit: 'calls in functions' } as const;
// P1's function graph lists K, f, g and h; a.py's MODULE (its module-level call a.py -> f) moves the
// values but is not listed. The in-function base leaves the module-level call out, as before.
// Loop 14 decision 657: a row speaks of its own calls. f's two are resolved. g's three are external, unresolved
// and resolved to nothing the graph holds; h's one with no edge, v and K. K is a class: none of its own. The
// calls here write no name, so none is a callee left out and no degree is low (decision 658).
const P1_FN_TAILS = [
  '; no unresolved call names it; all 2 of its calls are resolved',
  '; no unresolved call names it; 1 of its 3 calls is unresolved, with no name the workspace has',
  '; no unresolved call names it; 1 of its 3 calls is unresolved, with no name the workspace has',
  '; no unresolved call names it',
];
const tailOf = (x: Finding): string => x.message.replace(/^.*?functions and classes\)/, '');

describe('centrality: call coverage (BMO-224)', () => {
  // catches: counting CALLS edges instead of CALL nodes; c4/c9 as resolved; c6 in the denominator; c7 as resolved; c8 as external too
  it("centrality function findings carry P1's coverage", () => {
    const got = centrality(graph(P1), withTop(5));
    const fnFindings = got.findings.filter((x) => x.message.includes('(4 functions and classes)'));
    expect(fnFindings).toHaveLength(4);
    expect(fnFindings.map(tailOf)).toStrictEqual(P1_FN_TAILS);
    expect(fnFindings.map((x) => x.coverage)).toStrictEqual([
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
    ]);
  });

  // catches: the suffix appended to module findings too
  it('module-graph findings are unchanged', () => {
    const got = centrality(graph(P1), withTop(5));
    const modFindings = got.findings.filter((x) => x.message.includes('(2 modules)'));
    expect(modFindings).toHaveLength(2);
    expect(modFindings.map((x) => x.message.endsWith('(2 modules)'))).toStrictEqual([true, true]);
    expect(modFindings.map((x) => 'coverage' in x)).toStrictEqual([false, false]);
  });

  it('full coverage', () => {
    const got = centrality(
      graph('def a.py#f 1; def a.py#g 3; call a.py#f a.py#g'),
      ANALYZE_DEFAULTS,
    );
    const g = got.findings.find((x) => x.nodeIds[0] === 'a.py#g');
    expect(g?.message.endsWith('; no unresolved call names it; it makes no call')).toBe(true);
    expect(g?.coverage).toStrictEqual({ seen: 1, total: 1, unit: 'calls in functions' });
  });

  // catches: hub's base counting only CALLs with an IN_SCOPE edge (and centrality counting a CALL with no IN_SCOPE)
  it('a CALL with no IN_SCOPE edge does not count in the in-function base', () => {
    const got = centrality(graph(`${P1}\ncall - a.py#f`), withTop(5));
    const fnFindings = got.findings.filter((x) => x.message.includes('(4 functions and classes)'));
    expect(fnFindings).toHaveLength(4);
    expect(fnFindings.map(tailOf)).toStrictEqual(P1_FN_TAILS);
    expect(fnFindings.map((x) => x.coverage)).toStrictEqual([
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
      P1_FN_COVERAGE,
    ]);
  });

  // catches: coverage added as a skipped-tally key, which changes MCP frontier and complete
  it('skipped tallies are unchanged', () => {
    const got = centrality(graph(P1), ANALYZE_DEFAULTS);
    expect(got.skipped['CALLS']).toStrictEqual({
      unresolved: 1,
      'receiver-unknown': 1,
      external: 2,
      'no-definer': 1,
      'callee-not-function': 1,
    });
  });
});

// BMO-224 round two (grok's review of 1d506b7): R and E count CALL nodes, never edges or projected pairs.
// Q, by hand: q1 and q2 f->g (one pair), q3 g->g (recursive), q4 h->os,sys (two external edges),
// q5 IN_SCOPE [a.py, g] -> h (first scope a MODULE: out of the base), q6 IN_SCOPE [h, a.py] -> x unresolved
// (first scope a METHOD: in the base). In functions: C = {q1,q2,q3,q4,q6} = 5, R = {q1,q2,q3} = 3, E = {q4} = 1.
// Function graph: a.py's MODULE, f, g, h; edges a.py -> h (q5, 2026-12-22) and f -> g. Listed: f, g, h
// (the MODULE is not), each in a list: g and h by in-degree, f by out-degree.
const Q = `
  def a.py#f 1; def a.py#g 3; def a.py#h 5
  call a.py#f a.py#g
  call a.py#f a.py#g
  call a.py#g a.py#g
  call a.py#h os@external,sys@external
  call a.py+a.py#g a.py#h
  call a.py#h+a.py x@unresolved
`;

describe('centrality: call coverage counts CALL nodes (BMO-224 round two)', () => {
  // catches: E counted from external CALLS edges (2); seen as projected edges (1); a recursive or repeated
  // call left out of R (2); the base read from the last or any IN_SCOPE edge (4 of 5, 4 of 6)
  it('a repeated pair, a recursive call, two external edges and the first IN_SCOPE edge', () => {
    const got = centrality(graph(Q), withTop(5));
    expect(got.findings.map(tailOf)).toStrictEqual([
      '; no unresolved call names it; all 2 of its calls are resolved',
      '; no unresolved call names it; its only call is resolved',
      '; no unresolved call names it; 1 of its 2 calls is unresolved, with no name the workspace has',
    ]);
    expect(got.findings.map((x) => [x.nodeIds[0], x.coverage])).toStrictEqual([
      ['a.py#f', { seen: 3, total: 5, unit: 'calls in functions' }],
      ['a.py#g', { seen: 3, total: 5, unit: 'calls in functions' }],
      ['a.py#h', { seen: 3, total: 5, unit: 'calls in functions' }],
    ]);
  });
});

// BMO-224, after the implementation (sabotage of 997cf12: a survivor in coverage.ts). The in-function base
// is CALLs whose first IN_SCOPE target is a METHOD: a call in a class body (first IN_SCOPE a TYPE_DECL) is
// out of it. By hand: in functions C = {f->g} = 1, R = 1, E = 0; the class-body call K->f is not counted.
const CLASS_BODY = `
  def a.py#f 1; def a.py#g 3; class a.py#K 5
  call a.py#f a.py#g
  call a.py#K a.py#f
`;

describe('centrality: a class-body call is out of the in-function base (BMO-224, after the implementation)', () => {
  // catches: the base taken as "first IN_SCOPE is not the MODULE" (2 of 2)
  it('only the call whose first IN_SCOPE is a METHOD counts', () => {
    const got = centrality(graph(CLASS_BODY), withTop(5));
    expect(got.findings.map((x) => [x.nodeIds[0], tailOf(x)])).toStrictEqual([
      ['a.py#f', '; no unresolved call names it; its only call is resolved'],
      ['a.py#g', '; no unresolved call names it; it makes no call'],
    ]);
    expect(got.findings.map((x) => x.coverage)).toStrictEqual([
      { seen: 1, total: 1, unit: 'calls in functions' },
      { seen: 1, total: 1, unit: 'calls in functions' },
    ]);
  });
});
