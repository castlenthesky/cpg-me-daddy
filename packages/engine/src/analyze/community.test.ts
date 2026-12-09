// G1b (BMO-216; controller decisions 355c, 355f): the community rule (community.ts).
// Expected values: community.ts's doc comment, applied to each table below by the reference
// `ref_community` in node_modules/.ctl/g1b-red-expect.py (check_rule), over its own reading of the table
// (`Table`, the same language as `graph` here) and its own Louvain (`ref_louvain`, from louvain.ts's doc
// comment). networkx 3.4.2's louvain_communities gives the same partitions for 10 of 10 seeds on every
// graph here. Nothing is captured from running community.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { centrality } from './centrality';
import { community } from './community';
import {
  ANALYZE_DEFAULTS,
  type AnalyzeConfig,
  type CommunitySettings,
  type Finding,
} from './types';

const MOD = (file: string): string => `M:${file}`;
const SYM = (ref: string): string => `S:${ref}`;
const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';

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
    this.edges.push(
      status === undefined
        ? { source, target: to, type }
        : { source, target: to, type, data: { status } },
    );
  }

  /** A MODULE that DEFINES S:<file>: at 1:0 when `located`, else with a file and no range. */
  module(file: string, located = true): void {
    const data = located ? { file, range: '1:0-300:0' } : { file };
    if (this.node(MOD(file), 'MODULE', data, file)) this.edge(MOD(file), 'DEFINES', SYM(file));
  }

  declare(ref: string, type: string, data: Readonly<Record<string, unknown>>): void {
    const file = fileOfRef(ref);
    this.module(file);
    this.node(ref, type, data, ref.slice(file.length + 1));
    this.edge(MOD(file), 'DECLARES', ref);
    this.edge(ref, 'DEFINES', SYM(ref));
  }

  /** `<to>` a file: resolved to its MODULE; `<x>@<status>`: an IMPORTS edge of that status. */
  imports(file: string, to: string): void {
    this.module(file);
    this.serial += 1;
    const id = `imp${String(this.serial)}`;
    this.node(id, 'IMPORT', { file, range: `${String(this.serial)}:0-${String(this.serial)}:9` });
    this.edge(MOD(file), 'DECLARES', id);
    const at = to.indexOf('@');
    if (at !== -1) {
      this.edge(id, 'IMPORTS', SYM(to.slice(0, at)), to.slice(at + 1));
      return;
    }
    this.module(to);
    this.edge(id, 'IMPORTS', SYM(to), 'resolved');
  }

  statement(words: readonly string[]): void {
    const [verb = '', first = '', second = ''] = words;
    if (verb === 'module' || verb === 'hidden') {
      this.module(first, verb === 'module');
    } else if (verb === 'manifest') {
      this.node(`F:${first}`, 'FILE', { path: first });
    } else if (verb === 'def') {
      const [line = 0, col = 4] = second.split(':').map(Number);
      const name = first.slice(fileOfRef(first).length + 1);
      this.declare(first, 'METHOD', {
        file: fileOfRef(first),
        range: `${String(line)}:0-${String(line + 1)}:0`,
        name_range: `${String(line)}:${String(col)}-${String(line)}:${String(col + name.length)}`,
      });
    } else if (verb === 'class') {
      const line = Number(second);
      this.declare(first, 'TYPE_DECL', {
        file: fileOfRef(first),
        range: `${String(line)}:0-${String(line + 5)}:0`,
      });
    } else if (verb === 'lost') {
      this.node(first, 'METHOD', {}, first.slice(fileOfRef(first).length + 1));
      this.edge(first, 'DEFINES', SYM(first));
    } else if (verb === 'import') {
      this.imports(first, second);
    } else if (verb === 'clique') {
      const files = words.slice(1);
      for (const [i, a] of files.entries()) for (const b of files.slice(i + 1)) this.imports(a, b);
    } else if (verb === 'call') {
      if (!first.includes('#')) this.module(first);
      this.serial += 1;
      const id = `call${String(this.serial)}`;
      const here = `${String(this.serial)}:0-${String(this.serial)}:20`;
      this.node(id, 'CALL', { file: fileOfRef(first), range: here });
      this.edge(id, 'IN_SCOPE', first.includes('#') ? first : MOD(first));
      for (const spec of second.split(',')) {
        const at = spec.indexOf('@');
        if (at === -1) this.edge(id, 'CALLS', SYM(spec), 'resolved');
        else this.edge(id, 'CALLS', SYM(spec.slice(0, at)), spec.slice(at + 1));
      }
    } else {
      throw new Error(`unknown statement: ${words.join(' ')}`);
    }
  }
}

/**
 * One statement per line or per `;`; `# ` starts a comment. Lines are 1-based, as the schema's ranges.
 * - `module <file>`: a MODULE M:<file> at 1:0 (its finding at 0:0) that DEFINES S:<file>.
 * - `hidden <file>`: that MODULE with a `data.file` and no range: no location.
 * - `manifest <path>`: a FILE node whose `data.path` is <path>.
 * - `def <file>#<name> <line>[:<col>]`: a METHOD its file's MODULE DECLARES, its name token at (line,
 *   col; col 4 by default), that DEFINES S:<file>#<name>.
 * - `class <file>#<name> <line>`: a TYPE_DECL at line:0, no name range, that DEFINES its SYMBOL.
 * - `lost <file>#<name>`: a METHOD with no data (no file, no location) that DEFINES its SYMBOL.
 * - `import <file> <to>`: an IMPORT of <file> with an IMPORTS edge: to S:<to> resolved (<to> a file,
 *   whose MODULE is made), or `<x>@<status>`: to S:<x> with that status.
 * - `clique <file> <file> ...`: `import a b` for every pair, a before b.
 * - `call <site> <callee>[,<callee>]`: a CALL with an IN_SCOPE edge to the site (`<file>#<name>`, or
 *   `<file>`: its MODULE) and a CALLS edge to S:<callee> resolved, or `<x>@<status>`.
 */
function graph(table: string): GraphPayload {
  const g = new Graph();
  for (const raw of table.split(/[\n;]/)) {
    const text = raw.replace(/#\s.*$/, '').trim();
    if (text !== '') g.statement(text.split(/\s+/));
  }
  return { seq: 0, nodes: g.nodes, edges: g.edges };
}

const withCommunity = (settings: Partial<CommunitySettings>): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    community: { ...ANALYZE_DEFAULTS.rules.community, ...settings },
  },
});

/** A finding as `<file>:<startRow>:<startColumn> <severity> <message> | <node ids>`. */
const line = (x: Finding): string =>
  `${x.file}:${String(x.range.startRow)}:${String(x.range.startColumn)} ${x.severity} ${x.message} | ${x.nodeIds.join(' ')}`;

const rows = (payload: GraphPayload, settings: Partial<CommunitySettings> = {}): string[] =>
  community(payload, withCommunity(settings)).findings.map(line);

// ── A: module communities ──
// Five communities of 2 or more and two of one (lone.py, ext.py). z.py's clique of 5 (rank 1); lib/'s
// 4 (rank 2), where m2 and m3 import each other and m1 has no location; then three of 3, ranked by their
// smallest member: b1.py's (rank 3), bz1.py's (rank 4: none of bz1..bz3 has a location, so it is not
// listed, takes no place among the top, and is counted `unlocated`) and c1.py's (rank 5).
// Manifests: the root's gives `.`; svc/ and svc/core/ nest (the longest wins); Web/ and lib/ by setup.py;
// tools/xpackage.json and svcx/notes.txt are no manifests, and svcx/ is not under svc/.
const A = `
manifest pyproject.toml
manifest svc/pyproject.toml
manifest svc/core/package.json
manifest Web/setup.py
manifest lib/setup.py
manifest tools/xpackage.json
manifest svcx/notes.txt
clique z.py Web/y.py svc/x.py svc/core/b.py svc/core/a.py
hidden lib/m1.py
import lib/m1.py lib/m2.py
import lib/m3.py lib/m1.py
import lib/m4.py lib/m1.py
import lib/m2.py lib/m3.py
import lib/m3.py lib/m2.py
import z.py lib/m2.py
import n0.py b1.py
import n5.py n0.py
hidden bz1.py; hidden bz2.py; hidden bz3.py
clique bz1.py bz2.py bz3.py
import c1.py svcx/c0.py
import c1.py tools/c2.py
module lone.py
import ext.py numpy@external
`;

const Z_ROW =
  'z.py:0:0 info community 1 of 5 (modules): 5 modules, cohesion 0.909 (10 of 11 edges inside); packages svc/core 2, . 1, Web 1 and 1 more; top members by degree: z.py 5, Web/y.py 4, svc/core/a.py 4, svc/core/b.py 4, svc/x.py 4 | M:z.py M:Web/y.py M:svc/core/a.py M:svc/core/b.py M:svc/x.py';
const A_ROWS = [
  'c1.py:0:0 info community 5 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: c1.py 2, svcx/c0.py 1, tools/c2.py 1 | M:c1.py M:svcx/c0.py M:tools/c2.py',
  'lib/m2.py:0:0 info community 2 of 5 (modules): 4 modules, cohesion 0.8 (4 of 5 edges inside); packages lib 4; top members by degree: lib/m1.py 3, lib/m2.py 3, lib/m3.py 2, lib/m4.py 1 | M:lib/m2.py M:lib/m1.py M:lib/m3.py M:lib/m4.py',
  'n0.py:0:0 info community 3 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: n0.py 2, b1.py 1, n5.py 1 | M:n0.py M:b1.py M:n5.py',
  Z_ROW,
];
const A_SKIPPED = { CALLS: {}, IMPORTS: { external: 1, singleton: 2, unlocated: 1 } };

describe('community (decision 355f): module communities', () => {
  // lib/: m2-m3 is one pair (cohesion 4 of 5, not 5 of 6 = 0.833 by weight) and one neighbour (degrees
  // m1 3, m2 3, m3 2, m4 1; by weight m2 would lead with 4). m1 and m2 tie at 3: index order puts m1
  // first. m1 has no location, so the anchor is m2, the first located member; nodeIds start with it.
  // z.py's packages: svc/core 2, then `.`, Web, svc at 1 each in code-unit order (localeCompare would
  // put svc before Web), and svc is the one more. c1.py's rank 5 sorts before n0.py's rank 3: findings
  // go in compareFindings order, by file.
  it('lists the communities of 2 or more with a located member, under the defaults', () => {
    const out = community(graph(A), ANALYZE_DEFAULTS);
    expect(out.findings.map(line)).toStrictEqual(A_ROWS);
    expect(out.skipped).toStrictEqual(A_SKIPPED);
  });

  it('every finding is the rule id community', () => {
    expect(community(graph(A), ANALYZE_DEFAULTS).findings.map((f) => f.ruleId)).toStrictEqual(
      A_ROWS.map(() => 'community'),
    );
  });

  // bz1.py's community takes no place among the top: top 4 lists all four located ones.
  it('top counts the listed communities: 4 lists all four, 1 only the first, 0 none', () => {
    expect(rows(graph(A), { top: 4 })).toStrictEqual(A_ROWS);
    expect(rows(graph(A), { top: 1 })).toStrictEqual([Z_ROW]);
    const none = community(graph(A), withCommunity({ top: 0 }));
    expect(none.findings).toStrictEqual([]);
    expect(none.skipped).toStrictEqual(A_SKIPPED);
    expect(rows(graph(A), { top: -1 })).toStrictEqual([]);
  });

  it('members shows the first members in member order; the anchor comes first among them', () => {
    expect(rows(graph(A), { members: 2 })).toStrictEqual([
      'c1.py:0:0 info community 5 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: c1.py 2, svcx/c0.py 1 | M:c1.py M:svcx/c0.py',
      'lib/m2.py:0:0 info community 2 of 5 (modules): 4 modules, cohesion 0.8 (4 of 5 edges inside); packages lib 4; top members by degree: lib/m1.py 3, lib/m2.py 3 | M:lib/m2.py M:lib/m1.py',
      'n0.py:0:0 info community 3 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: n0.py 2, b1.py 1 | M:n0.py M:b1.py',
      'z.py:0:0 info community 1 of 5 (modules): 5 modules, cohesion 0.909 (10 of 11 edges inside); packages svc/core 2, . 1, Web 1 and 1 more; top members by degree: z.py 5, Web/y.py 4 | M:z.py M:Web/y.py',
    ]);
    // members 1: lib/'s one shown member is m1, which has no location; the anchor m2 still leads nodeIds.
    expect(rows(graph(A), { members: 1 })).toStrictEqual([
      'c1.py:0:0 info community 5 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: c1.py 2 | M:c1.py',
      'lib/m2.py:0:0 info community 2 of 5 (modules): 4 modules, cohesion 0.8 (4 of 5 edges inside); packages lib 4; top members by degree: lib/m1.py 3 | M:lib/m2.py M:lib/m1.py',
      'n0.py:0:0 info community 3 of 5 (modules): 3 modules, cohesion 1 (2 of 2 edges inside); packages . 3; top members by degree: n0.py 2 | M:n0.py',
      'z.py:0:0 info community 1 of 5 (modules): 5 modules, cohesion 0.909 (10 of 11 edges inside); packages svc/core 2, . 1, Web 1 and 1 more; top members by degree: z.py 5 | M:z.py',
    ]);
  });

  it('the payload order changes nothing', () => {
    const p = graph(A);
    const reversed: GraphPayload = {
      seq: 0,
      nodes: p.nodes.toReversed(),
      edges: p.edges.toReversed(),
    };
    expect(community(reversed, ANALYZE_DEFAULTS)).toStrictEqual(community(p, ANALYZE_DEFAULTS));
  });
});

// ── B: function communities ──
// pkg/a.py: main calls run and Box, run calls Box and load (pkg/b.py). pkg/b.py: save calls load and
// ghost (no location, no file: package `.`), load calls ghost. alone calls itself (no edge, nothing
// counted) and is a community of one. Calls that give no edge: main -> x (external), pkg/a.py's module
// level -> run (outside-function), save -> the module pkg/a.py (callee-not-function), load ->
// gone.py#nothing (no-definer). Modules: pkg/a.py imports pkg/b.py; solo.py is alone.
const B = `
manifest pkg/pyproject.toml
def pkg/a.py#main 1
def pkg/a.py#run 5
class pkg/a.py#Box 10
def pkg/b.py#load 1
def pkg/b.py#save 5
lost pkg/b.py#ghost
def solo.py#alone 1
call pkg/a.py#main pkg/a.py#run
call pkg/a.py#main pkg/a.py#Box
call pkg/a.py#run pkg/a.py#Box
call pkg/b.py#save pkg/b.py#load
call pkg/b.py#load pkg/b.py#ghost
call pkg/b.py#save pkg/b.py#ghost
call pkg/a.py#run pkg/b.py#load
call pkg/a.py#main x@external
call pkg/a.py pkg/a.py#run
call pkg/b.py#save pkg/a.py
call pkg/b.py#load gone.py#nothing
call solo.py#alone solo.py#alone
import pkg/a.py pkg/b.py
`;

const B_MODULE_ROW =
  'pkg/a.py:0:0 info community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages pkg 2; top members by degree: pkg/a.py 1, pkg/b.py 1 | M:pkg/a.py M:pkg/b.py';
const B_ROWS = [
  B_MODULE_ROW,
  'pkg/a.py:4:4 info community 1 of 2 (functions and classes): 3 functions and classes, cohesion 0.75 (3 of 4 edges inside); packages pkg 3; top members by degree: run 3, Box 2, main 2 | pkg/a.py#run pkg/a.py#Box pkg/a.py#main',
  'pkg/b.py:0:4 info community 2 of 2 (functions and classes): 3 functions and classes, cohesion 0.75 (3 of 4 edges inside); packages pkg 2, . 1; top members by degree: load 3, ghost 2, save 2 | pkg/b.py#load pkg/b.py#ghost pkg/b.py#save',
];
const B_CALLS = {
  'callee-not-function': 1,
  external: 1,
  'no-definer': 1,
  'outside-function': 1,
  singleton: 1,
};

describe('community: function communities', () => {
  // Box (a TYPE_DECL) and main tie at degree 2: index order puts Box first. ghost has no file, so its
  // package is `.`. Each graph has its own K and its own ranks.
  it('lists module and function communities, each graph ranked on its own', () => {
    const out = community(graph(B), ANALYZE_DEFAULTS);
    expect(out.findings.map(line)).toStrictEqual(B_ROWS);
    expect(out.skipped).toStrictEqual({ CALLS: B_CALLS, IMPORTS: { singleton: 1 } });
  });

  it('functions false: the module graph only, no function row and no CALLS tally', () => {
    const out = community(graph(B), withCommunity({ functions: false }));
    expect(out.findings.map(line)).toStrictEqual([B_MODULE_ROW]);
    expect(out.skipped).toStrictEqual({ IMPORTS: { singleton: 1 } });
  });

  it("every finding carries the config's severity", () => {
    expect(rows(graph(B), { severity: 'warning' })).toStrictEqual(
      B_ROWS.map((r) => r.replace(' info community ', ' warning community ')),
    );
  });

  it('top and members apply to each graph on its own', () => {
    expect(rows(graph(B), { top: 1, members: 2 })).toStrictEqual([
      B_MODULE_ROW,
      'pkg/a.py:4:4 info community 1 of 2 (functions and classes): 3 functions and classes, cohesion 0.75 (3 of 4 edges inside); packages pkg 3; top members by degree: run 3, Box 2 | pkg/a.py#run pkg/a.py#Box',
    ]);
  });
});

describe('community: skipped', () => {
  // The projection tallies are centrality's (the same projections of the same payload), plus singleton
  // and unlocated.
  it("is the projections' tallies, centrality's for the same payload, plus singleton and unlocated", () => {
    const a = centrality(graph(A), ANALYZE_DEFAULTS).skipped;
    expect(community(graph(A), ANALYZE_DEFAULTS).skipped).toStrictEqual({
      CALLS: { ...a['CALLS'] },
      IMPORTS: { ...a['IMPORTS'], singleton: 2, unlocated: 1 },
    });
    const b = centrality(graph(B), ANALYZE_DEFAULTS).skipped;
    expect(community(graph(B), ANALYZE_DEFAULTS).skipped).toStrictEqual({
      CALLS: { ...b['CALLS'], singleton: 1 },
      IMPORTS: { ...b['IMPORTS'], singleton: 1 },
    });
  });

  it('an empty payload: no finding, and both edge types with nothing counted', () => {
    expect(community({ seq: 0, nodes: [], edges: [] }, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { CALLS: {}, IMPORTS: {} },
    });
  });
});
