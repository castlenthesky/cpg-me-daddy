// G1b (BMO-216; controller decisions 355c, 355f): the community rule (community.ts).
// Expected values: community.ts's doc comment, applied to each table below by the reference
// `ref_community` in node_modules/.ctl/g1b-red-expect.py (check_rule; round two's tables in
// g1b-r2-expect.py), over its own reading of the table (`Table`, the same language as `graph` here) and
// its own Louvain (`ref_louvain`, from louvain.ts's doc comment). networkx 3.4.2's louvain_communities
// gives the same partitions for 10 of 10 seeds on every graph here but one: on round two's cohesion
// graph it gives two of equal modularity, ours among them, and there the reference's tie rule decides.
// Nothing is captured from running community.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { configFileLayer, parseConfigFile } from '../config/file';
import { ConfigError, resolveConfig } from '../config/resolve';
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

  /**
   * A MODULE that DEFINES S:<file>: at 1:0 when `located`, else with a file and no range. Also adds
   * a MEMBER `<file>#_own` (DECLARES from the MODULE, DEFINES S:<file>#_own) so it is not a barrel.
   */
  module(file: string, located = true): void {
    const data = located ? { file, range: '1:0-300:0' } : { file };
    if (this.node(MOD(file), 'MODULE', data, file)) {
      this.edge(MOD(file), 'DEFINES', SYM(file));
      const own = `${file}#_own`;
      this.node(own, 'MEMBER', { file, range: '2:0-2:4' }, '_own');
      this.edge(MOD(file), 'DECLARES', own);
      this.edge(own, 'DEFINES', SYM(own));
    }
  }

  /** A located MODULE without `_own`, so it DECLARES only what later statements give it. */
  barrel(file: string): void {
    if (this.node(MOD(file), 'MODULE', { file, range: '1:0-300:0' }, file)) {
      this.edge(MOD(file), 'DEFINES', SYM(file));
    }
  }

  declare(ref: string, type: string, data: Readonly<Record<string, unknown>>): void {
    const file = fileOfRef(ref);
    this.module(file);
    this.node(ref, type, data, ref.slice(file.length + 1));
    this.edge(MOD(file), 'DECLARES', ref);
    this.edge(ref, 'DEFINES', SYM(ref));
  }

  /**
   * A MODULE M:<file> named `name`, with no data: pushed even when the id is taken, and the id is left
   * free, so the file's own MODULE (made later) is a second node of the same id. The projection keeps
   * this first one; the file's IMPORTs still find the later one by its file.
   */
  bare(file: string, name: string): void {
    this.nodes.push({ id: MOD(file), type: 'MODULE', name });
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
    } else if (verb === 'barrel') {
      this.barrel(first);
    } else if (verb === 'bare') {
      this.bare(first, second);
    } else if (verb === 'manifest') {
      this.node(`F:${first}`, 'FILE', { path: first });
    } else if (verb === 'package') {
      // ND-17 (U6): a MANIFEST rooted at <first> that DECLARES a PACKAGE named <second> (none when `-`).
      const manifest = `MF:${first}:${second}`;
      this.node(manifest, 'MANIFEST', { root: first });
      if (second !== '-') {
        this.node(`P:${second}`, 'PACKAGE', { name: second });
        this.edge(manifest, 'DECLARES_PACKAGE', `P:${second}`);
      }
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
      const reason = second.startsWith('-') && second.length > 1 ? second.slice(1) : undefined;
      this.node(id, 'CALL', {
        file: fileOfRef(first),
        range: here,
        ...(reason === undefined ? {} : { resolution_reason: reason }),
      });
      this.edge(id, 'IN_SCOPE', first.includes('#') ? first : MOD(first));
      if (second.startsWith('-')) return;
      for (const spec of second.split(',')) {
        if (spec.endsWith('?')) {
          this.edge(id, 'CALLS', `S:gone:${spec.slice(0, -1)}`, 'resolved');
        } else {
          const at = spec.indexOf('@');
          if (at === -1) this.edge(id, 'CALLS', SYM(spec), 'resolved');
          else this.edge(id, 'CALLS', SYM(spec.slice(0, at)), spec.slice(at + 1));
        }
      }
    } else {
      throw new Error(`unknown statement: ${words.join(' ')}`);
    }
  }
}

/**
 * One statement per line or per `;`; `# ` starts a comment. Lines are 1-based, as the schema's ranges.
 * - `module <file>`: a MODULE M:<file> at 1:0 (its finding at 0:0) that DEFINES S:<file>, plus a
 *   MEMBER `<file>#_own` (at 2:0-2:4, DECLARES from the MODULE, DEFINES S:<file>#_own).
 * - `hidden <file>`: that MODULE (with `<file>#_own`) with a `data.file` and no range: no location.
 * - `barrel <file>`: a located MODULE M:<file> at 1:0 that DEFINES S:<file>, without `_own` (so it
 *   DECLARES only what later statements give it).
 * - `bare <file> <name>`: a MODULE M:<file> named <name> with no data (no file, no location), written
 *   before <file>'s own MODULE, which the next statement on <file> makes with the same id.
 * - `manifest <path>`: a FILE node whose `data.path` is <path>.
 * - `package <dir> <name>`: a MANIFEST whose `data.root` is <dir>, DECLARES_PACKAGE to a PACKAGE whose
 *   `data.name` is <name> (`-`: the MANIFEST declares none).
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

const COVERAGE_SUFFIX =
  /; (?:calls in functions|calls|functions): (?:none|\d+ of \d+ (?:resolved \([\d.]+\), \d+ external \([\d.]+\)|with a statement tier \([\d.]+\)))$/;

function stripCoverage(finding: Finding): Finding {
  const { coverage: _coverage, ...rest } = finding;
  return { ...rest, message: rest.message.replace(COVERAGE_SUFFIX, '') };
}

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
// counted) and is a community of one. pkg/a.py's module-level call to run is the edge pkg/a.py -> run
// (2026-12-22): the MODULE's one neighbour is run, so it joins run's community (4 of 5 edges inside; run's
// degree 4; the MODULE is named by its file). Calls that give no edge: main -> x (external), save -> the
// module pkg/a.py (callee-not-function), load -> gone.py#nothing (no-definer). Modules: pkg/a.py imports
// pkg/b.py; solo.py is alone.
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
  'pkg/a.py:4:4 info community 1 of 2 (functions and classes): 4 functions and classes, cohesion 0.8 (4 of 5 edges inside); packages pkg 4; top members by degree: run 4, Box 2, main 2, pkg/a.py 1 | pkg/a.py#run pkg/a.py#Box pkg/a.py#main M:pkg/a.py',
  'pkg/b.py:0:4 info community 2 of 2 (functions and classes): 3 functions and classes, cohesion 0.75 (3 of 4 edges inside); packages pkg 2, . 1; top members by degree: load 3, ghost 2, save 2 | pkg/b.py#load pkg/b.py#ghost pkg/b.py#save',
];
const B_CALLS = {
  'callee-not-function': 1,
  external: 1,
  'no-definer': 1,
  singleton: 1,
};

describe('community: function communities', () => {
  // Box (a TYPE_DECL) and main tie at degree 2: index order puts Box first. ghost has no file, so its
  // package is `.`. Each graph has its own K and its own ranks.
  it('lists module and function communities, each graph ranked on its own', () => {
    const out = community(graph(B), ANALYZE_DEFAULTS);
    expect(out.findings.map((x) => line(stripCoverage(x)))).toStrictEqual(B_ROWS);
    expect(out.skipped).toStrictEqual({ CALLS: B_CALLS, IMPORTS: { singleton: 1 } });
  });

  it('functions false: the module graph only, no function row and no CALLS tally', () => {
    const out = community(graph(B), withCommunity({ functions: false }));
    expect(out.findings.map(line)).toStrictEqual([B_MODULE_ROW]);
    expect(out.skipped).toStrictEqual({ IMPORTS: { singleton: 1 } });
  });

  it("every finding carries the config's severity", () => {
    expect(
      community(graph(B), withCommunity({ severity: 'warning' })).findings.map((x) =>
        line(stripCoverage(x)),
      ),
    ).toStrictEqual(B_ROWS.map((r) => r.replace(' info community ', ' warning community ')));
  });

  it('top and members apply to each graph on its own', () => {
    expect(
      community(graph(B), withCommunity({ top: 1, members: 2 })).findings.map((x) =>
        line(stripCoverage(x)),
      ),
    ).toStrictEqual([
      B_MODULE_ROW,
      'pkg/a.py:4:4 info community 1 of 2 (functions and classes): 4 functions and classes, cohesion 0.8 (4 of 5 edges inside); packages pkg 4; top members by degree: run 4, Box 2 | pkg/a.py#run pkg/a.py#Box',
    ]);
  });
});

// ── Round two (reviews A and B of RED 3e1e4ba): one table per named defect ──

describe('community: packages (round two)', () => {
  // Review A2. lib/setup.py is the manifest of lib/a.py, of lib/sub/c.py one directory down and of
  // lib/sub/deep/b.py two down: all three are lib. Read from each file's own directory only, the two
  // deeper ones would be `.`: `packages . 2, lib 1`.
  it('a package is the longest manifest directory above the file, however deep the file is', () => {
    const table = 'manifest lib/setup.py; clique lib/a.py lib/sub/c.py lib/sub/deep/b.py';
    expect(rows(graph(table))).toStrictEqual([
      'lib/a.py:0:0 info community 1 of 1 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages lib 3; top members by degree: lib/a.py 2, lib/sub/c.py 2, lib/sub/deep/b.py 2 | M:lib/a.py M:lib/sub/c.py M:lib/sub/deep/b.py',
    ]);
  });

  // Review A3. Exactly 3 packages: all three are shown and nothing follows (`>= 3` would write
  // ` and 0 more`). c.py is under no manifest: `.`.
  it('exactly 3 packages: no " and 0 more"', () => {
    const table = 'manifest q1/setup.py; manifest q2/pyproject.toml; clique c.py q1/a.py q2/b.py';
    expect(rows(graph(table))).toStrictEqual([
      'c.py:0:0 info community 1 of 1 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 1, q1 1, q2 1; top members by degree: c.py 2, q1/a.py 2, q2/b.py 2 | M:c.py M:q1/a.py M:q2/b.py',
    ]);
  });

  // Review B5. A clique of 8 modules, two in each of four packages: one more package, holding 2
  // members. Counting the members would write ` and 2 more`.
  it('" and x more" counts the further packages, not their members', () => {
    const table = `
manifest p1/pyproject.toml
manifest p2/setup.py
manifest p3/package.json
manifest p4/pyproject.toml
clique p1/a.py p1/b.py p2/c.py p2/d.py p3/e.py p3/f.py p4/g.py p4/h.py
`;
    expect(rows(graph(table))).toStrictEqual([
      'p1/a.py:0:0 info community 1 of 1 (modules): 8 modules, cohesion 1 (28 of 28 edges inside); packages p1 2, p2 2, p3 2 and 1 more; top members by degree: p1/a.py 7, p1/b.py 7, p2/c.py 7, p2/d.py 7, p3/e.py 7 | M:p1/a.py M:p1/b.py M:p2/c.py M:p2/d.py M:p3/e.py',
    ]);
  });
});

// Reviews A4 and B6. b.py#alpha calls a.py#zeta: two members at degree 1, whose ids (a.py#zeta first)
// sort the other way from their names. c.py#bbb calls c.py#aaa: a community of the same size, after
// the first by its smallest member's index (2 against 0), before it by that member's name ('aaa'
// against 'zeta'), and by its least name ('aaa' against 'alpha').
const NAMES = `
def a.py#zeta 1
def b.py#alpha 1
def c.py#aaa 1
def c.py#bbb 5
call b.py#alpha a.py#zeta
call c.py#bbb c.py#aaa
`;
const ZETA_ROW =
  'a.py:0:4 info community 1 of 2 (functions and classes): 2 functions and classes, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: zeta 1, alpha 1 | a.py#zeta b.py#alpha';

describe('community: ties go by node index, never by name (round two)', () => {
  // By name, alpha would come first: the anchor b.py:0:4 and nodeIds b.py#alpha a.py#zeta.
  it('members tied on degree are in node index order: the message, the anchor and nodeIds', () => {
    expect(
      community(graph(NAMES), ANALYZE_DEFAULTS).findings.map((x) => line(stripCoverage(x))),
    ).toStrictEqual([
      ZETA_ROW,
      'c.py:0:4 info community 2 of 2 (functions and classes): 2 functions and classes, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: aaa 1, bbb 1 | c.py#aaa c.py#bbb',
    ]);
  });

  // Review A4's variant. Ranked by a member's name, aaa's community would be 1 of 2 and top 1's one row.
  it("communities of one size are ranked by their smallest member's index, not a name", () => {
    expect(
      community(graph(NAMES), withCommunity({ top: 1 })).findings.map((x) =>
        line(stripCoverage(x)),
      ),
    ).toStrictEqual([ZETA_ROW]);
  });
});

/** Review B's 13-node graph: module m<i> imports m<j> for each j in COHESION_OUT[i]. */
const COHESION_OUT = [
  [1, 4, 10, 11],
  [6, 10],
  [6, 7, 10],
  [12],
  [3, 9, 10],
  [2, 3, 9, 12],
  [],
  [0, 6],
  [6, 7],
  [2, 7, 8, 11],
  [0, 8, 9],
  [1, 3, 8, 9],
  [4, 8],
];
const m = (i: number): string => `m${String(i).padStart(2, '0')}.py`;

describe('community: cohesion and a module with no file (round two)', () => {
  // Review B4. {m09, m11} has 1 of its 11 edges inside: 0.0909 to 3 significant digits (toFixed(3)
  // would give 0.091). The other three agree either way. networkx also finds {m02, m06, m07} with
  // {m08, m09, m11}, of the same modularity: the partition here is the reference's.
  it('cohesion keeps 3 significant digits below 0.1', () => {
    const table = COHESION_OUT.flatMap((to, i) => to.map((j) => `import ${m(i)} ${m(j)}`)).join(
      '\n',
    );
    expect(rows(graph(table))).toStrictEqual([
      'm04.py:0:0 info community 2 of 4 (modules): 4 modules, cohesion 0.417 (5 of 12 edges inside); packages . 4; top members by degree: m04.py 5, m03.py 4, m05.py 4, m12.py 4 | M:m04.py M:m03.py M:m05.py M:m12.py',
      'm08.py:0:0 info community 1 of 4 (modules): 4 modules, cohesion 0.333 (5 of 15 edges inside); packages . 4; top members by degree: m08.py 6, m02.py 5, m07.py 5, m06.py 4 | M:m08.py M:m02.py M:m07.py M:m06.py',
      'm09.py:0:0 info community 4 of 4 (modules): 2 modules, cohesion 0.0909 (1 of 11 edges inside); packages . 2; top members by degree: m09.py 7, m11.py 5 | M:m09.py M:m11.py',
      'm10.py:0:0 info community 3 of 4 (modules): 3 modules, cohesion 0.25 (3 of 12 edges inside); packages . 3; top members by degree: m10.py 6, m00.py 5, m01.py 4 | M:m10.py M:m00.py M:m01.py',
    ]);
  });

  // Reviews A5 and B7. A MODULE with no data.file is never an import's end (the imports find a MODULE
  // by its file), so it joins a community only as the first node of an id whose later node has the
  // file: the projection keeps the first. x.py's first MODULE is bare, named xmod; x.py imports
  // lib/y.py. The bare member is named by displayName (not 'undefined' or its id), counted under `.`
  // (not left out of the packages), and has no location, so the anchor is lib/y.py.
  it('a module member with no file: named by displayName, its package `.`', () => {
    const table = 'manifest lib/setup.py; bare x.py xmod; import x.py lib/y.py';
    const out = community(graph(table), ANALYZE_DEFAULTS);
    expect(out.findings.map(line)).toStrictEqual([
      'lib/y.py:0:0 info community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 1, lib 1; top members by degree: lib/y.py 1, xmod 1 | M:lib/y.py M:x.py',
    ]);
    expect(out.skipped).toStrictEqual({ CALLS: {}, IMPORTS: {} });
  });

  // Sabotage #27 (post-implementation): members tied on degree ordered by file path (or name) instead
  // of node index. File order matches id order everywhere else, so the bare member is named amod,
  // which sorts before lib/y.py: node index (M:lib/y.py 0, M:x.py 1) shows lib/y.py first, a path or
  // name order shows amod first. Expected value from ref_community (g1b-post2-expect.py).
  it('a degree tie goes by node index even where the name sorts the other way', () => {
    const table = 'manifest lib/setup.py; bare x.py amod; import x.py lib/y.py';
    expect(rows(graph(table))).toStrictEqual([
      'lib/y.py:0:0 info community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 1, lib 1; top members by degree: lib/y.py 1, amod 1 | M:lib/y.py M:x.py',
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

// Schema version 15 (ND-17, U6): a package directory is written as the name its MANIFEST declares.
// Expected values from community.ts's doc comment, by hand.
const pkgRow = (packages: string, members: string, ids: string, n = 2): string =>
  `${ids.split(' ')[0]?.slice(2) ?? ''}:0:0 info community 1 of 1 (modules): ${String(n)} modules, cohesion 1 (${String((n * (n - 1)) / 2)} of ${String((n * (n - 1)) / 2)} edges inside); packages ${packages}; top members by degree: ${members} | ${ids}`;

describe('community: packages by their declared names (schema version 15)', () => {
  it('a directory whose MANIFEST declares a PACKAGE is written by that name; one that declares none by the directory', () => {
    const table = `
manifest p1/package.json; package p1 @x/one
manifest p2/pyproject.toml; package p2 -
clique p1/a.ts p2/b.py
`;
    expect(rows(graph(table))).toStrictEqual([
      pkgRow('@x/one 1, p2 1', 'p1/a.ts 1, p2/b.py 1', 'M:p1/a.ts M:p2/b.py'),
    ]);
  });

  it('several names at one directory: the least; ties in count go by the name written, not the directory', () => {
    const table = `
manifest a/package.json; package a zz
manifest b/package.json; manifest b/pyproject.toml; package b mm; package b kk; package b nn
clique a/x.ts b/y.ts
`;
    expect(rows(graph(table))).toStrictEqual([
      pkgRow('kk 1, zz 1', 'a/x.ts 1, b/y.ts 1', 'M:a/x.ts M:b/y.ts'),
    ]);
  });

  it('a MANIFEST at another directory than the member package names nothing; the root stays .', () => {
    const table = `
manifest q/package.json; package q/inner elsewhere; package . rootpkg
clique c.ts q/d.ts
`;
    expect(rows(graph(table))).toStrictEqual([
      pkgRow('. 1, q 1', 'c.ts 1, q/d.ts 1', 'M:c.ts M:q/d.ts'),
    ]);
  });

  // Round two (test review).
  it('members are counted per directory: two directories declaring one name stay two', () => {
    const table =
      'manifest a/package.json; package a dup; manifest b/package.json; package b dup; clique a/x.ts b/y.ts';
    expect(rows(graph(table))).toStrictEqual([
      pkgRow('dup 1, dup 1', 'a/x.ts 1, b/y.ts 1', 'M:a/x.ts M:b/y.ts'),
    ]);
  });

  it('the name is looked up by the package directory, not the member file directory', () => {
    const table = 'manifest p1/package.json; package p1 @x/one; clique p1/src/deep/a.ts p1/b.ts';
    expect(rows(graph(table))).toStrictEqual([
      pkgRow('@x/one 2', 'p1/b.ts 1, p1/src/deep/a.ts 1', 'M:p1/b.ts M:p1/src/deep/a.ts'),
    ]);
  });

  it('the first 3 are taken after ordering by the written name', () => {
    const table = `
manifest a/package.json; package a zz
manifest b/package.json; package b yy
manifest c/package.json; package c xx
manifest d/package.json; package d ww
clique a/x.ts b/x.ts c/x.ts d/x.ts
`;
    expect(rows(graph(table))).toStrictEqual([
      pkgRow(
        'ww 1, xx 1, yy 1 and 1 more',
        'a/x.ts 3, b/x.ts 3, c/x.ts 3, d/x.ts 3',
        'M:a/x.ts M:b/x.ts M:c/x.ts M:d/x.ts',
        4,
      ),
    ]);
  });
});

// BMO-224 (decisions 372, 392): call coverage beside function-graph community findings.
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

describe('community: call coverage (BMO-224)', () => {
  // catches: an unrounded share or a percent; external counted from edges
  it('community function finding carries coverage with 3-significant-digit shares', () => {
    const p = graph(
      'def a.py#f 1; def a.py#g 3; call a.py#f a.py#g; call a.py#g a.py#f; call a.py#f os@external',
    );
    const out = community(p, withCommunity({ functions: true }));
    expect(out.findings).toHaveLength(1);
    const [only] = out.findings;
    expect(only?.message).toBe(
      'community 1 of 1 (functions and classes): 2 functions and classes, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: f 1, g 1; calls in functions: 2 of 3 resolved (0.667), 1 external (0.333)',
    );
    expect(only?.coverage).toStrictEqual({ seen: 2, total: 3, unit: 'calls in functions' });
  });

  // catches: community with functions false still appending coverage
  it('community without functions is unchanged', () => {
    const out = community(graph(P1), withCommunity({ functions: false }));
    expect(out.findings).toHaveLength(1);
    expect(out.findings.map((x) => 'coverage' in x)).toStrictEqual([false]);
    expect(out.findings.some((x) => x.message.includes('calls in functions'))).toBe(false);
  });
});

// ── BMO-225 (decisions 374, 397): barrels left out, shared foundations listed apart ──

const bmo225 = (settings: Partial<CommunitySettings> = {}): AnalyzeConfig =>
  withCommunity({ severity: 'info', top: 5, members: 5, functions: false, ...settings });

function parseFoundationConfigError(text: string): ConfigError {
  try {
    parseConfigFile(text, '/r/cpg.config.yaml');
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error('expected a ConfigError, nothing was thrown');
}

const H = `
barrel bar.py
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py core.py; import a2.py core.py; import a3.py core.py; import b1.py core.py
import bar.py b2.py; import bar.py b3.py
import a1.py bar.py; import b1.py bar.py
`;

const H_BARREL_HELPER = `${H}
def bar.py#helper 20
`;

const H_BARREL_CALL = `${H}
call bar.py x@external
`;

const H_BARREL_CHAIN = `
barrel bar.py
barrel bar2.py
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py core.py; import a2.py core.py; import a3.py core.py; import b1.py core.py
import bar.py bar2.py
import bar2.py b2.py; import bar2.py b3.py
import a1.py bar.py; import b1.py bar.py
`;

const H_IMPORTERS = `
barrel bar.py
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py core.py; import a1.py core.py; import a2.py core.py; import b1.py core.py
import bar.py core.py
import bar.py b2.py; import bar.py b3.py
import a1.py bar.py; import b1.py bar.py
`;

const H_MULTI_FOUNDATIONS = `
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py core.py; import a2.py core.py; import a3.py core.py; import b1.py core.py
import a1.py core2.py; import a2.py core2.py; import b1.py core2.py; import b2.py core2.py; import b3.py core2.py
import a1.py core3.py; import a2.py core3.py; import a3.py core3.py; import b1.py core3.py
`;

const H_SOLO = `
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py core.py; import a2.py core.py; import a3.py core.py; import b1.py core.py
import solo.py core.py
`;

const H_WITH_FN = `${H}
def fn.py#f1 1; def fn.py#f2 5; def fn.py#f3 9; def fn.py#g1 13; def fn.py#util 17
call fn.py#f1 fn.py#f2; call fn.py#f1 fn.py#f3; call fn.py#f2 fn.py#f3
call fn.py#f1 fn.py#util; call fn.py#f2 fn.py#util; call fn.py#f3 fn.py#util; call fn.py#g1 fn.py#util
`;

const H_UNLOCATED_CORE = `hidden core.py\n${H}`;
const H_MULTI_FOUNDATIONS_UNLOCATED = `hidden core2.py\n${H_MULTI_FOUNDATIONS}`;

const S1_A_ROW =
  'a1.py:0:0 info community 1 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2, a2.py 2, a3.py 2 | M:a1.py M:a2.py M:a3.py';
const S1_B_ROW =
  'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2, b2.py 2, b3.py 2 | M:b1.py M:b2.py M:b3.py';
const S1_CORE_ROW =
  'core.py:0:0 info community shared foundations (modules): 1 module imported by more than 3 modules each, left out of the communities; top by importers: core.py 4 | M:core.py';
const S1_ROWS = [S1_A_ROW, S1_B_ROW, S1_CORE_ROW];
const S1_SKIPPED = { IMPORTS: { 're-export-only': 1 } };

// Expected values from reports/9M-gherkin-amendments.md (BMO-225 Gherkin as amended at S1, decision
// 397); nothing captured from running community.
describe('community: barrels and shared foundations (BMO-225)', () => {
  // catches: barrel or foundation kept in module communities, wrong foundations message/ruleId, or missing re-export-only skip
  it('1. a foundation and a barrel are left out; each clique keeps cohesion 1', () => {
    const out = community(graph(H), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual(S1_ROWS);
    expect(out.findings.map((x) => x.ruleId)).toStrictEqual([
      'community',
      'community',
      'community',
    ]);
    expect(out.skipped).toStrictEqual(S1_SKIPPED);
  });

  // catches: >= instead of > threshold comparison, or foundation <= 0 failing to turn foundation detection off
  it.each([4, 0])(
    '2. foundation %d keeps the hub as a member while leaving the barrel out',
    (threshold) => {
      const out = community(graph(H), bmo225({ foundation: threshold }));
      expect(out.findings.map(line)).toStrictEqual([
        'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 0.75 (3 of 4 edges inside); packages . 3; top members by degree: b1.py 3, b2.py 2, b3.py 2 | M:b1.py M:b2.py M:b3.py',
        'core.py:0:0 info community 1 of 2 (modules): 4 modules, cohesion 0.857 (6 of 7 edges inside); packages . 4; top members by degree: core.py 4, a1.py 3, a2.py 3, a3.py 3 | M:core.py M:a1.py M:a2.py M:a3.py',
      ]);
      expect(out.skipped).toStrictEqual(S1_SKIPPED);
    },
  );

  // catches: classifying a module as a barrel despite a non-IMPORT declaration or a module-level CALL IN_SCOPE
  it.each([
    ['declares def bar.py#helper (line 20)', H_BARREL_HELPER],
    ['has a module-level call (CALL IN_SCOPE bar.py, CALLS external)', H_BARREL_CALL],
  ])('3. a barrel that %s is a member', (_own, table) => {
    const out = community(graph(table), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 0.75 (3 of 4 edges inside); packages . 3; top members by degree: a1.py 3, a2.py 2, a3.py 2 | M:a1.py M:a2.py M:a3.py',
      'bar.py:0:0 info community 1 of 2 (modules): 4 modules, cohesion 0.857 (6 of 7 edges inside); packages . 4; top members by degree: bar.py 4, b1.py 3, b2.py 3, b3.py 3 | M:bar.py M:b1.py M:b2.py M:b3.py',
      S1_CORE_ROW,
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: failing to leave out a barrel that re-exports another barrel or undercounting re-export-only
  it('4. a barrel re-exporting a barrel: both are left out', () => {
    const out = community(graph(H_BARREL_CHAIN), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual(S1_ROWS);
    expect(out.skipped).toStrictEqual({ IMPORTS: { 're-export-only': 2 } });
  });

  // catches: counting duplicate imports from one module or imports from a barrel toward foundation importers
  it('5. importers are distinct non-barrel modules', () => {
    const out = community(graph(H_IMPORTERS), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 2 (modules): 4 modules, cohesion 0.833 (5 of 6 edges inside); packages . 4; top members by degree: a1.py 3, a2.py 3, core.py 3, a3.py 2 | M:a1.py M:a2.py M:core.py M:a3.py',
      'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 0.75 (3 of 4 edges inside); packages . 3; top members by degree: b1.py 3, b2.py 2, b3.py 2 | M:b1.py M:b2.py M:b3.py',
    ]);
    expect(out.skipped).toStrictEqual(S1_SKIPPED);
  });

  // catches: wrong foundation ordering (importers desc then node index), wrong members truncation, or wrong "and x more" count
  it('6. several foundations: by importers, then node index, the first members shown', () => {
    const out = community(graph(H_MULTI_FOUNDATIONS), bmo225({ foundation: 3, members: 2 }));
    expect(out.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2, a2.py 2 | M:a1.py M:a2.py',
      'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2, b2.py 2 | M:b1.py M:b2.py',
      'core2.py:0:0 info community shared foundations (modules): 3 modules imported by more than 3 modules each, left out of the communities; top by importers: core2.py 5, core.py 4 and 1 more | M:core2.py M:core.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: leaving foundation edges in Louvain, or counting foundations as singletons
  it('7. a module whose only edge was to a foundation becomes a singleton', () => {
    const out = community(graph(H_SOLO), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      S1_A_ROW,
      S1_B_ROW,
      'core.py:0:0 info community shared foundations (modules): 1 module imported by more than 3 modules each, left out of the communities; top by importers: core.py 5 | M:core.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: { singleton: 1 } });
  });

  // catches: applying foundation filtering to the function graph, dropping 9C coverage, or adding coverage to module findings
  it('8. the function graph keeps its hubs', () => {
    const out = community(graph(H_WITH_FN), bmo225({ foundation: 3, functions: true }));
    expect(out.findings.map(line)).toStrictEqual([
      ...S1_ROWS,
      'fn.py:0:4 info community 1 of 2 (functions and classes): 3 functions and classes, cohesion 0.5 (3 of 6 edges inside); packages . 3; top members by degree: f1 3, f2 3, f3 3; calls in functions: 7 of 7 resolved (1), 0 external (0) | fn.py#f1 fn.py#f2 fn.py#f3',
      'fn.py:16:4 info community 2 of 2 (functions and classes): 2 functions and classes, cohesion 0.25 (1 of 4 edges inside); packages . 2; top members by degree: util 4, g1 1; calls in functions: 7 of 7 resolved (1), 0 external (0) | fn.py#util fn.py#g1',
    ]);
    expect(out.findings.slice(0, 3).map((x) => 'coverage' in x)).toStrictEqual([
      false,
      false,
      false,
    ]);
    expect(out.findings.slice(3).map((x) => x.coverage)).toStrictEqual([
      { seen: 7, total: 7, unit: 'calls in functions' },
      { seen: 7, total: 7, unit: 'calls in functions' },
    ]);
    expect(out.skipped).toStrictEqual({
      CALLS: {},
      IMPORTS: { 're-export-only': 1, singleton: 1 },
    });
  });

  // catches: payload-order dependence in barrel detection, foundation selection, or output order
  it('9. one answer for any payload order', () => {
    const p = graph(H);
    const reversed: GraphPayload = {
      seq: 0,
      nodes: p.nodes.toReversed(),
      edges: p.edges.toReversed(),
    };
    const cfg = bmo225({ foundation: 3 });
    const forward = community(p, cfg);
    expect(community(reversed, cfg)).toStrictEqual(forward);
    expect(forward.findings.map(line)).toStrictEqual(S1_ROWS);
    expect(forward.skipped).toStrictEqual(S1_SKIPPED);
  });

  // catches: regressing existing community output with no barrel/foundation, or leaking barrel/foundation filtering into centrality
  it("10. with no barrel and no module above the threshold, the output is today's (guard)", () => {
    const outA = community(graph(A), ANALYZE_DEFAULTS);
    expect(outA.findings.map(line)).toStrictEqual(A_ROWS);
    expect(outA.skipped).toStrictEqual(A_SKIPPED);
    const outB = community(graph(B), ANALYZE_DEFAULTS);
    expect(outB.findings.map((x) => line(stripCoverage(x)))).toStrictEqual(B_ROWS);
    expect(outB.skipped).toStrictEqual({ CALLS: B_CALLS, IMPORTS: { singleton: 1 } });
    const cent = centrality(graph(H), ANALYZE_DEFAULTS);
    expect(cent.skipped['IMPORTS']).toStrictEqual({});
    const ids = new Set(cent.findings.flatMap((x) => x.nodeIds));
    expect(ids.has('M:bar.py')).toBe(true);
    expect(ids.has('M:core.py')).toBe(true);
  });

  // catches: wrong default foundation, missing file/resolve wiring, or invalid foundation values accepted (cpg config listing is in config-verb.test.ts)
  it('11. the threshold is a config key with default 30', () => {
    expect(ANALYZE_DEFAULTS.rules.community.foundation).toBe(30);
    const src = '/r/cpg.config.yaml';
    const cwd = { layer: 'default', source: 'cwd', values: { root: '/w' } } as const;
    const doc3 = parseConfigFile(
      'version: 1\nanalyze: { rules: { community: { foundation: 3 } } }\n',
      src,
    );
    const resolved3 = resolveConfig([cwd, configFileLayer(doc3, src, { vscodeHost: false }).layer]);
    expect(resolved3.analyze.rules.community).toStrictEqual({
      enabled: { value: true, layer: 'default', source: 'built-in' },
      severity: { value: 'info', layer: 'default', source: 'built-in' },
      top: { value: 5, layer: 'default', source: 'built-in' },
      members: { value: 5, layer: 'default', source: 'built-in' },
      functions: { value: true, layer: 'default', source: 'built-in' },
      foundation: { value: 3, layer: 'file', source: src },
    });
    const doc0 = parseConfigFile(
      'version: 1\nanalyze: { rules: { community: { foundation: 0 } } }\n',
      src,
    );
    const resolved0 = resolveConfig([cwd, configFileLayer(doc0, src, { vscodeHost: false }).layer]);
    expect(resolved0.analyze.rules.community.foundation).toStrictEqual({
      value: 0,
      layer: 'file',
      source: src,
    });
    expect(
      parseFoundationConfigError(
        'version: 1\nanalyze: { rules: { community: { foundation: -1 } } }\n',
      ).key,
    ).toBe('analyze.rules.community.foundation');
    expect(
      parseFoundationConfigError(
        'version: 1\nanalyze: { rules: { community: { foundation: 2.5 } } }\n',
      ).key,
    ).toBe('analyze.rules.community.foundation');
  });

  // catches: emitting an unlocated foundations finding, failing to remove an unlocated foundation, or missing unlocated +1
  it('12. no foundation has a location: no foundations finding, unlocated +1', () => {
    const out = community(graph(H_UNLOCATED_CORE), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([S1_A_ROW, S1_B_ROW]);
    expect(out.skipped).toStrictEqual({ IMPORTS: { 're-export-only': 1, unlocated: 1 } });
  });

  // catches: anchoring only over shown foundations instead of all foundations, or omitting the anchor from nodeIds
  it('13. the anchor is the first located foundation, over all foundations', () => {
    const payload = graph(H_MULTI_FOUNDATIONS_UNLOCATED);
    const out2 = community(payload, bmo225({ foundation: 3, members: 2 }));
    expect(out2.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2, a2.py 2 | M:a1.py M:a2.py',
      'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2, b2.py 2 | M:b1.py M:b2.py',
      'core.py:0:0 info community shared foundations (modules): 3 modules imported by more than 3 modules each, left out of the communities; top by importers: core2.py 5, core.py 4 and 1 more | M:core.py M:core2.py',
    ]);
    expect(out2.skipped).toStrictEqual({ IMPORTS: {} });
    const out1 = community(payload, bmo225({ foundation: 3, members: 1 }));
    expect(out1.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2 | M:a1.py',
      'b1.py:0:0 info community 2 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2 | M:b1.py',
      'core.py:0:0 info community shared foundations (modules): 3 modules imported by more than 3 modules each, left out of the communities; top by importers: core2.py 5 and 2 more | M:core.py M:core2.py',
    ]);
    expect(out1.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: counting barrels as importers (making b2.py a foundation) or pluralizing "1 modules" when t = 1
  it('14. a barrel never counts as an importer; t = 1 reads "module"', () => {
    const out = community(graph(H), bmo225({ foundation: 1 }));
    expect(out.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 2 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: a1.py 1, a2.py 1 | M:a1.py M:a2.py',
      'b1.py:0:0 info community 2 of 2 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: b1.py 1, b2.py 1 | M:b1.py M:b2.py',
      'core.py:0:0 info community shared foundations (modules): 3 modules imported by more than 1 module each, left out of the communities; top by importers: core.py 4, a3.py 2, b3.py 2 | M:core.py M:a3.py M:b3.py',
    ]);
    expect(out.skipped).toStrictEqual(S1_SKIPPED);
  });

  // catches: applying top to the foundations finding, or hardcoding info severity instead of the config's
  it("15. top does not limit the foundations finding; its severity is the config's", () => {
    const outTop0 = community(graph(H), bmo225({ foundation: 3, top: 0 }));
    expect(outTop0.findings.map(line)).toStrictEqual([S1_CORE_ROW]);
    expect(outTop0.skipped).toStrictEqual(S1_SKIPPED);
    const outWarn = community(graph(H), bmo225({ foundation: 3, severity: 'warning' }));
    expect(outWarn.findings.map(line)).toStrictEqual([
      'a1.py:0:0 warning community 1 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2, a2.py 2, a3.py 2 | M:a1.py M:a2.py M:a3.py',
      'b1.py:0:0 warning community 2 of 2 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2, b2.py 2, b3.py 2 | M:b1.py M:b2.py M:b3.py',
      'core.py:0:0 warning community shared foundations (modules): 1 module imported by more than 3 modules each, left out of the communities; top by importers: core.py 4 | M:core.py',
    ]);
    expect(outWarn.skipped).toStrictEqual(S1_SKIPPED);
  });
});

// ── BMO-225 round two: the test review of RED 7c07731 (grok-4.7), one case per named defect ──
// Expected values from reports/9M-gherkin-amendments.md's rule, worked by hand; nothing captured from
// running community.

// Review 1. Two foundations tied at 4 importers: M:p.py's MODULE has the file zmod.py, so node index
// (M:p.py before M:q.py) and name order (q.py before zmod.py) disagree.
const TIED_BY_INDEX = `
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py p.py; import a2.py p.py; import a3.py p.py; import b1.py p.py
import a1.py q.py; import a2.py q.py; import a3.py q.py; import b1.py q.py
`;
const zmod = (node: GraphNode): GraphNode =>
  node.id === 'M:p.py' && node.type === 'MODULE'
    ? { ...node, data: { file: 'zmod.py', range: '1:0-300:0' } }
    : node;

// Review 4. g.py imports f.py: f.py has 4 importers (a1, a2, b1, g.py), g.py 5. Decided once, both are
// foundations; removing g.py first and recounting would leave f.py 3, a member.
const FOUNDATION_IMPORTS_FOUNDATION = `
clique a1.py a2.py a3.py
clique b1.py b2.py b3.py
import a1.py f.py; import a2.py f.py; import b1.py f.py; import g.py f.py
import a1.py g.py; import a2.py g.py; import a3.py g.py; import b1.py g.py; import b2.py g.py
`;

// Review 5. Three foundations, none located, and one community ({c1, c2}) with no located member.
const ALL_FOUNDATIONS_UNLOCATED = `
hidden core.py; hidden core2.py; hidden core3.py
hidden c1.py; hidden c2.py; import c1.py c2.py
${H_MULTI_FOUNDATIONS}`;

describe('community: barrels and shared foundations, round two (BMO-225 review)', () => {
  // catches: tied foundations ordered by file or display name instead of node index
  it('foundations tied on importers go by node index, not by name', () => {
    const p = graph(TIED_BY_INDEX);
    const payload: GraphPayload = { seq: 0, nodes: p.nodes.map(zmod), edges: p.edges };
    const out = community(payload, bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      S1_A_ROW,
      S1_B_ROW,
      'zmod.py:0:0 info community shared foundations (modules): 2 modules imported by more than 3 modules each, left out of the communities; top by importers: zmod.py 4, q.py 4 | M:p.py M:q.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: a module that declares nothing (an empty __init__.py) taken for a barrel
  it('a module that declares nothing is not a barrel', () => {
    const out = community(graph('barrel e.py; import x.py e.py'), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      'e.py:0:0 info community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: e.py 1, x.py 1 | M:e.py M:x.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: any IN_SCOPE edge, or the CALL's data.file, taken as reaching the module
  it("only a CALL's first IN_SCOPE edge keeps a module from being a barrel", () => {
    const p = graph(H);
    const call: GraphNode = {
      id: 'call-x',
      type: 'CALL',
      data: { file: 'bar.py', range: '50:0-50:9' },
    };
    const payload: GraphPayload = {
      seq: 0,
      nodes: [...p.nodes, call],
      edges: [
        ...p.edges,
        { source: 'call-x', target: 'M:a1.py', type: 'IN_SCOPE' },
        { source: 'call-x', target: 'M:bar.py', type: 'IN_SCOPE' },
      ],
    };
    const out = community(payload, bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual(S1_ROWS);
    expect(out.skipped).toStrictEqual(S1_SKIPPED);
  });

  // catches: foundations decided iteratively, or a foundation not counted as an importer
  it('foundations are decided once: a foundation importing another counts as its importer', () => {
    const out = community(graph(FOUNDATION_IMPORTS_FOUNDATION), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      S1_A_ROW,
      S1_B_ROW,
      'g.py:0:0 info community shared foundations (modules): 2 modules imported by more than 3 modules each, left out of the communities; top by importers: g.py 5, f.py 4 | M:g.py M:f.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: {} });
  });

  // catches: unlocated raised once per foundation, or set to 1 over the communities' own count
  it('no located foundation adds exactly 1 to unlocated, on top of the communities', () => {
    const out = community(graph(ALL_FOUNDATIONS_UNLOCATED), bmo225({ foundation: 3 }));
    expect(out.findings.map(line)).toStrictEqual([
      'a1.py:0:0 info community 1 of 3 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: a1.py 2, a2.py 2, a3.py 2 | M:a1.py M:a2.py M:a3.py',
      'b1.py:0:0 info community 2 of 3 (modules): 3 modules, cohesion 1 (3 of 3 edges inside); packages . 3; top members by degree: b1.py 2, b2.py 2, b3.py 2 | M:b1.py M:b2.py M:b3.py',
    ]);
    expect(out.skipped).toStrictEqual({ IMPORTS: { unlocated: 2 } });
  });
});
