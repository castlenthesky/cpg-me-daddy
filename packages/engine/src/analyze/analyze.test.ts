// U6d.1 (BMO-144; controller decisions e, 148, 149): the shared helpers, import-cycle and analyze.
// U6d.1c (sprint 53 letter d): analyze runs hub and size too; one cross-rule order; the engine fixture
// for hub and size, its expected findings read off its Python source with hub.ts's and size.ts's specs.
// U6d.1b (decisions 148, 152): the engine fixture sees whole-module cycles and leaves type-only out.
// U6d.1b part 2 (decision 161f): analyze runs unresolved-import too, so every run under the defaults
// has its tally: each IMPORTS edge of a module-level IMPORT by status, each IMPORT with neither edge
// nor carrier `no-edge` (unresolved-import.ts's doc comment); the engine fixture's `.nope` is a finding.
// Expected values: BMO-144 acceptance 1, 2, 6 and 7, the controller's decisions e (order, naming)
// and 148 (skipped by status plus no-edge; whole-module imports not yet seen), and the doc comments
// of analyze/*.ts. Each hand-built payload comes from a one-line-per-import table, and the engine
// fixture's cycles are read off its Python source. Nothing is captured from running a rule.
// L5a (U11.6.1 part 1): analyze runs the flow rules unreachable-code, constant-condition and
// always-raises after size, all on by default (unreachable-code.ts's, constant-condition.ts's and
// always-raises.ts's doc comments, types.ts ANALYZE_DEFAULTS). A hand-built payload has no CFG edge, so
// each rule counts every distinct METHOD id once as `CFG` `no-tier` (counted off each table: every
// module() adds its METHOD `f`, every `fn` line the METHOD `fn`). The engine fixtures' Python functions
// each have a statement tier (tiers.cfg is on by default), so the tallies are empty; none of their
// bodies has a statement after a jump, a literal `if`/`elif`/`while` condition, or only raises, so they
// give no flow finding.
// G1a (BMO-215; controller decisions 355c, 355d Q6): analyze runs centrality last, on by default, so
// mixed()'s run under the defaults gains its rows: lists of 5 over the module graph of mixed()'s 9
// MODULEs (c, d, e, f and g import b; y and z import each other; a imports nothing), its 13 METHODs
// with no CALL giving no function row. Values: networkx (`pagerank(G, alpha=0.85)`,
// `betweenness_centrality(G, normalized=True)`; node_modules/.ctl/red-expect.py), written as
// centrality.ts's doc comment says. The cases about other rules switch centrality off (NO_CENTRALITY);
// each is named in the RED commit with its old and new config.
// G1b (BMO-216; controller decision 355f): analyze runs community after centrality, on by default, so
// mixed()'s run gains its 2 rows: the module graph's communities {b, c, d, e, f, g} and {y, z} (a.py
// alone), its 13 METHODs each alone. Values: community.ts's doc comment by the reference in
// node_modules/.ctl/g1b-red-expect.py (check_hand_built; the engine fixture's: fixtures, hubsize). The
// cases about other rules switch both graph rules off (graphRulesOff, which replaces NO_CENTRALITY).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  isWorkspacePath,
  type GraphEdge,
  type GraphNode,
  type GraphPayload,
  type SourceRange,
  type WorkspacePath,
} from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from '../engine';
import type { StoreTarget } from '../port';
import { analyze } from './analyze';
import { centrality } from './centrality';
import { community } from './community';
import {
  compareFindings,
  findingAt,
  importsModuleEdges,
  indexGraph,
  usableDefiners,
  type ModuleEdge,
} from './graph';
import { components, importCycles } from './import-cycle';
import {
  ANALYZE_DEFAULTS,
  type AnalyzeConfig,
  type AnalyzeRuleId,
  type Finding,
  type FindingSeverity,
} from './types';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const MOD = (file: string): string => `file:${file}:MODULE:$root`;
const IMP = (file: string, line: number): string => `file:${file}:IMPORT:$root:${line}`;
/** The SYMBOL of the function `f` every table module defines (its METHOD is at line 90). */
const FN = (file: string): string => `\`${file}\`/f().`;
const GONE = (file: string): string => `\`${file}\`/gone().`;
const lineRange = (line: number): SourceRange => ({
  startRow: line - 1,
  startColumn: 0,
  endRow: line - 1,
  endColumn: 30,
});

class Builder {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();

  /** Adds the node unless its id is held; true when it was added. */
  node(id: string, type: string, data: Readonly<Record<string, unknown>>, name?: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    this.nodes.push(name === undefined ? { id, type, data } : { id, type, name, data });
    return true;
  }

  edge(source: string, type: string, target: string, data?: Readonly<Record<string, unknown>>) {
    this.edges.push(data === undefined ? { source, target, type } : { source, target, type, data });
  }

  /** A MODULE, and the METHOD `f` it DECLARES that DEFINES FN(file). */
  module(file: string): void {
    if (!this.node(MOD(file), 'MODULE', { name: file, file, range: '1:0-100:0' }, file)) return;
    const method = `file:${file}:METHOD:f`;
    this.node(method, 'METHOD', { file, range: '90:0-91:8', name_range: '90:4-90:5' }, 'f');
    this.edge(MOD(file), 'DECLARES', method);
    this.node(FN(file), 'SYMBOL', { fqn: FN(file) });
    this.edge(method, 'DEFINES', FN(file));
  }

  /** A container in `file` that the MODULE DECLARES: METHOD `fn` or TYPE_DECL `K`. */
  container(file: string, type: 'METHOD' | 'TYPE_DECL'): string {
    const id = type === 'METHOD' ? `file:${file}:METHOD:fn` : `file:${file}:TYPE_DECL:K`;
    if (this.node(id, type, { file, range: '80:0-85:0' })) this.edge(MOD(file), 'DECLARES', id);
    return id;
  }

  payload(): GraphPayload {
    return { seq: 0, nodes: this.nodes, edges: this.edges };
  }
}

/**
 * One import per line: `<file>:<line> <arrow> [<target file>]`, `#` starts a comment. Arrows:
 * `->` a module-level IMPORT with a resolved IMPORTS edge to FN(target); `->@<status>` an edge with
 * that status (`->@` none at all); `->?` a resolved edge to GONE(target), which nothing DEFINES;
 * `none` an IMPORT with no IMPORTS edge; a `fn` or `class` prefix (`fn->`, `class->?`, `fn-none`)
 * puts the IMPORT in a METHOD or a class body; `calls->` no import but a module-level CALL with a
 * resolved CALLS edge.
 * A line naming an IMPORT already added adds one more edge to it.
 */
function build(table: string): Builder {
  const b = new Builder();
  for (const raw of table.split('\n')) {
    const text = raw.replace(/#.*$/, '').trim();
    if (text === '') continue;
    const [site = '', arrow = '', target] = text.split(/\s+/);
    const [file = '', lineText = ''] = site.split(':');
    const line = Number(lineText);
    b.module(file);
    if (target !== undefined) b.module(target);
    if (arrow === 'calls->') {
      const call = `file:${file}:CALL:$root:${line}`;
      b.node(call, 'CALL', { file, range: `${line}:0-${line}:30` });
      b.edge(call, 'IN_SCOPE', MOD(file));
      b.edge(call, 'CALLS', FN(target ?? ''), { status: 'resolved' });
      continue;
    }
    const scope = arrow.startsWith('fn')
      ? b.container(file, 'METHOD')
      : arrow.startsWith('class')
        ? b.container(file, 'TYPE_DECL')
        : MOD(file);
    if (b.node(IMP(file, line), 'IMPORT', { file, range: `${line}:0-${line}:30` })) {
      b.edge(scope, 'DECLARES', IMP(file, line));
    }
    const kind = arrow.replace(/^(fn|class)/, '').replace(/^-none$/, 'none');
    if (kind === 'none' || target === undefined) continue;
    if (kind === '->?') {
      b.node(GONE(target), 'SYMBOL', { fqn: GONE(target) });
      b.edge(IMP(file, line), 'IMPORTS', GONE(target), { status: 'resolved' });
    } else if (kind.startsWith('->@')) {
      const status = kind.slice(3);
      b.edge(IMP(file, line), 'IMPORTS', FN(target), status === '' ? undefined : { status });
    } else {
      b.edge(IMP(file, line), 'IMPORTS', FN(target), { status: 'resolved' });
    }
  }
  return b;
}

const cycleAt = (
  message: string,
  file: string,
  line: number,
  modules: readonly string[],
  severity: FindingSeverity = 'warning',
): Finding => ({
  ruleId: 'import-cycle',
  severity,
  message,
  file: wp(file),
  range: lineRange(line),
  nodeIds: [IMP(file, line), ...modules.map(MOD)],
});

/** A two-module cycle `file` <-> `other`, located at the IMPORT `id`. */
const hop = (file: string, id: string, range: SourceRange, other: string): Finding => ({
  ruleId: 'import-cycle',
  severity: 'warning',
  message: `import cycle: ${file} -> ${other} -> ${file}`,
  file: wp(file),
  range,
  nodeIds: [id, MOD(file), MOD(other)],
});

/**
 * G1a, G1b: `config` with the graph rules (centrality and community) off, for the other rules' cases;
 * ND-17 (U7): and the dependency rules, which read packages these payloads do not have;
 * BMO-226 (U-b): and duplicate-definition; loop 13 decision 625: and unused-function; loop 14 decision 647:
 * and complexity; loop 14 decision 651: and cd-depth.
 */
const graphRulesOff = (config: AnalyzeConfig): AnalyzeConfig => ({
  rules: {
    ...config.rules,
    centrality: { ...config.rules.centrality, enabled: false },
    community: { ...config.rules.community, enabled: false },
    'undeclared-dependency': { ...config.rules['undeclared-dependency'], enabled: false },
    'unused-dependency': { ...config.rules['unused-dependency'], enabled: false },
    'duplicate-definition': { ...config.rules['duplicate-definition'], enabled: false },
    'unused-function': { ...config.rules['unused-function'], enabled: false },
    complexity: { ...config.rules.complexity, enabled: false },
    'cd-depth': { ...config.rules['cd-depth'], enabled: false },
  },
});
// G1a: the graph rules off, as a case about import-cycle's severity reads no other rule.
const withCycleSeverity = (severity: FindingSeverity): AnalyzeConfig =>
  graphRulesOff({
    rules: { ...ANALYZE_DEFAULTS.rules, 'import-cycle': { enabled: true, severity } },
  });
/** G1a: the defaults with the graph rules off, for the cases about the other rules. */
const NO_GRAPH_RULES: AnalyzeConfig = graphRulesOff(ANALYZE_DEFAULTS);

// ── the planted near-misses: one cycle among them ──

const NEAR = `
  b.py:3 -> a.py
  a.py:10 -> b.py
  a.py:9 -> b.py            # a second import of b, on an earlier line: the finding's IMPORT
  a.py:1 -> s.py            # a's first import, to a module off the cycle
  c.py:1 -> c.py            # a self-import is no edge
  c.py:2 -> a.py            # c reaches the cycle and nothing comes back
  d.py:1 -> e.py
  e.py:4 fn-> d.py          # an import in a function is not module-level
  e.py:5 fn->@external d.py # nor is its tally
  f.py:1 -> g.py
  g.py:2 ->@external f.py   # not resolved
  g.py:3 ->@external f.py   # a second one: counts add up
  h.py:1 -> i.py
  i.py:3 ->? h.py           # resolved, but nothing DEFINES the target
  j.py:1 -> k.py
  k.py:2 class-> j.py       # an import in a class body is not module-level
  k.py:3 class->? j.py      # nor is its tally
  l.py:7 none               # module-level, no IMPORTS edge
  l.py:9 none               # a second one
  l.py:8 fn-none            # in a function, no IMPORTS edge
  m.py:1 -> n.py
  n.py:1 calls-> m.py       # a call is not an import
  o.py:1 -> p.py
  p.py:4 ->@ o.py           # an edge with no status
  q.py:1 -> r.py
  r.py:2 ->@ambiguous q.py
`;
const NEAR_SKIPPED = { external: 2, 'no-definer': 1, 'no-edge': 2, unknown: 1, ambiguous: 1 };
/** NEAR's IMPORTs at any level (hub reads them so): the function and class-level ones as well. */
const NEAR_ANY_SKIPPED = { external: 3, 'no-definer': 2, 'no-edge': 3, unknown: 1, ambiguous: 1 };
/**
 * NEAR's module-level IMPORTs as unresolved-import counts them: each edge by its status, so the 14
 * `->` and `->?` lines are `resolved` (it reads no definer), and `no-edge` for the two `none`.
 */
const NEAR_UNRESOLVED = { resolved: 14, external: 2, 'no-edge': 2, unknown: 1, ambiguous: 1 };

// ── naming: five components, out of file order in the payload ──

const NAMING = `
  p/e.py:1 -> p/a.py        # p/e.py is the payload's first module
  p/a.py:1 -> p/b.py
  p/b.py:1 -> p/c.py
  p/c.py:1 -> p/a.py        # a -> b -> c -> a: three hops
  p/a.py:2 -> p/e.py        # a -> e -> a: two hops
  p/a.py:3 -> p/d.py
  p/d.py:1 -> p/a.py        # a -> d -> a: two hops, and d comes before e
  q/a.py:1 -> q/b.py
  q/b.py:1 -> q/d.py
  q/b.py:2 -> q/c.py
  q/d.py:1 -> q/a.py
  q/c.py:1 -> q/a.py        # a -> b -> c -> a and a -> b -> d -> a: c comes before d
  r/c.py:1 -> r/a.py
  r/a.py:1 -> r/b.py
  r/b.py:1 -> r/c.py        # a ring: the cycle is the whole component
  u/y.py:1 -> u/x.py
  u/x.py:1 -> u/y.py
  t/b.py:1 -> t/c.py
  t/c.py:1 -> t/b.py
  t/a.py:1 -> t/b.py
  t/b.py:2 -> t/a.py        # two 2-cycles through b: one component, one finding
  v/a.py:1 -> v/b.py
  v/b.py:1 -> v/c.py
  v/c.py:1 -> v/b.py        # b -> c -> b is shorter, but it does not pass through a
  v/c.py:2 -> v/a.py
  w/a.py:1 -> w/c.py
  w/c.py:1 -> w/b.py
  w/b.py:1 -> w/a.py        # the cycle is a -> c -> b, not in file order
`;

const UNLOCATED = `
  a.py:9 -> b.py            # its range is unreadable
  a.py:10 -> b.py
  b.py:1 -> a.py
  x.py:1 -> y.py            # its range is unreadable, and it is x's only hop to y
  y.py:1 -> x.py
`;
const BROKEN = new Set([IMP('a.py', 9), IMP('x.py', 1)]);
const unlocated = (n: GraphNode): GraphNode => ({ ...n, data: { ...n.data, range: 'garbage' } });

describe('import-cycle (BMO-144 acceptance 2; decisions e, 148)', () => {
  it('one cycle among the planted near-misses, located at the first hop of least line', () => {
    const outcome = importCycles(build(NEAR).payload(), ANALYZE_DEFAULTS);
    expect(outcome.findings).toStrictEqual([
      cycleAt('import cycle: a.py -> b.py -> a.py', 'a.py', 9, ['a.py', 'b.py']),
    ]);
  });

  it('skipped: the module-level IMPORTs by status, no-definer and no-edge (decision 148)', () => {
    const outcome = importCycles(build(NEAR).payload(), ANALYZE_DEFAULTS);
    expect(outcome.skipped).toStrictEqual({ IMPORTS: NEAR_SKIPPED });
  });

  it('names each component from its least file, by its least shortest cycle (decision e)', () => {
    const outcome = importCycles(build(NAMING).payload(), ANALYZE_DEFAULTS);
    const P = ['p/a.py', 'p/d.py', 'p/b.py', 'p/c.py', 'p/e.py'];
    const Q = ['q/a.py', 'q/b.py', 'q/c.py', 'q/d.py'];
    const V = ['v/a.py', 'v/b.py', 'v/c.py'];
    const W = ['w/a.py', 'w/c.py', 'w/b.py'];
    expect(outcome.findings).toStrictEqual([
      cycleAt(
        "import cycle: p/a.py -> p/d.py -> p/a.py (5 modules in the cycle's component: p/a.py, p/b.py, p/c.py, p/d.py, p/e.py)",
        'p/a.py',
        3,
        P,
      ),
      cycleAt(
        "import cycle: q/a.py -> q/b.py -> q/c.py -> q/a.py (4 modules in the cycle's component: q/a.py, q/b.py, q/c.py, q/d.py)",
        'q/a.py',
        1,
        Q,
      ),
      cycleAt('import cycle: r/a.py -> r/b.py -> r/c.py -> r/a.py', 'r/a.py', 1, [
        'r/a.py',
        'r/b.py',
        'r/c.py',
      ]),
      cycleAt(
        "import cycle: t/a.py -> t/b.py -> t/a.py (3 modules in the cycle's component: t/a.py, t/b.py, t/c.py)",
        't/a.py',
        1,
        ['t/a.py', 't/b.py', 't/c.py'],
      ),
      cycleAt('import cycle: u/x.py -> u/y.py -> u/x.py', 'u/x.py', 1, ['u/x.py', 'u/y.py']),
      cycleAt('import cycle: v/a.py -> v/b.py -> v/c.py -> v/a.py', 'v/a.py', 1, V),
      cycleAt('import cycle: w/a.py -> w/c.py -> w/b.py -> w/a.py', 'w/a.py', 1, W),
    ]);
    expect(outcome.skipped).toStrictEqual({ IMPORTS: {} });
  });

  it("the config's severity; a target's module is its definer's file, not its id or parent", () => {
    // b's import reaches a SYMBOL whose id names no file, defined by a MEMBER of a class in a.py.
    const b = build('a.py:1 -> b.py');
    b.module('b.py');
    b.node('file:a.py:TYPE_DECL:K', 'TYPE_DECL', { file: 'a.py', range: '20:0-30:0' }, 'K');
    b.edge(MOD('a.py'), 'DECLARES', 'file:a.py:TYPE_DECL:K');
    b.node('file:a.py:MEMBER:K.x', 'MEMBER', { file: 'a.py', range: '21:4-21:9' }, 'x');
    b.edge('file:a.py:TYPE_DECL:K', 'DECLARES', 'file:a.py:MEMBER:K.x');
    b.node('opaque', 'SYMBOL', { fqn: 'opaque' });
    b.edge('file:a.py:MEMBER:K.x', 'DEFINES', 'opaque');
    b.node(IMP('b.py', 4), 'IMPORT', { file: 'b.py', range: '4:0-4:30' });
    b.edge(MOD('b.py'), 'DECLARES', IMP('b.py', 4));
    b.edge(IMP('b.py', 4), 'IMPORTS', 'opaque', { status: 'resolved' });
    const outcome = importCycles(b.payload(), withCycleSeverity('error'));
    expect(outcome.findings).toStrictEqual([
      cycleAt('import cycle: a.py -> b.py -> a.py', 'a.py', 1, ['a.py', 'b.py'], 'error'),
    ]);
  });

  it('a first hop whose IMPORT has no readable location: the next one, else no finding', () => {
    const b = build(UNLOCATED);
    const nodes = b.nodes.map((n) => (BROKEN.has(n.id) ? unlocated(n) : n));
    const outcome = importCycles({ seq: 0, nodes, edges: b.edges }, ANALYZE_DEFAULTS);
    expect(outcome.findings).toStrictEqual([
      cycleAt('import cycle: a.py -> b.py -> a.py', 'a.py', 10, ['a.py', 'b.py']),
    ]);
  });

  it('s is the least data.file in code-unit order, not the least id nor a locale order', () => {
    // Review r2: 'k/B.py' < 'k/a.py' in code units; the locale and the MODULE ids say the other.
    const b = build('k/a.py:1 -> k/B.py\nk/B.py:1 -> k/a.py');
    const renamed = new Map([
      [MOD('k/a.py'), 'm1'],
      [MOD('k/B.py'), 'm2'],
    ]);
    const id = (x: string): string => renamed.get(x) ?? x;
    const nodes = b.nodes.map((n) => ({ ...n, id: id(n.id) }));
    const edges = b.edges.map((x) => ({ ...x, source: id(x.source), target: id(x.target) }));
    const outcome = importCycles({ seq: 0, nodes, edges }, ANALYZE_DEFAULTS);
    const want = cycleAt('import cycle: k/B.py -> k/a.py -> k/B.py', 'k/B.py', 1, []);
    expect(outcome.findings).toStrictEqual([{ ...want, nodeIds: [IMP('k/B.py', 1), 'm2', 'm1'] }]);
  });

  it('the first hop of least location: by start column on one line, then by id', () => {
    // Review r2: c1/a.py has two imports of b on line 3 (column 20 first in the payload, then 5);
    // c2/a.py has two at the same place (ids w2 first in the payload, then w1).
    const b = build('c1/b.py:1 -> c1/a.py\nc2/b.py:1 -> c2/a.py');
    const via = (id: string, file: string, range: string, to: string): void => {
      b.node(id, 'IMPORT', { file, range });
      b.edge(MOD(file), 'DECLARES', id);
      b.edge(id, 'IMPORTS', FN(to), { status: 'resolved' });
    };
    via('v1', 'c1/a.py', '3:20-3:40', 'c1/b.py');
    via('v9', 'c1/a.py', '3:5-3:15', 'c1/b.py');
    via('w2', 'c2/a.py', '4:0-4:10', 'c2/b.py');
    via('w1', 'c2/a.py', '4:0-4:10', 'c2/b.py');
    expect(importCycles(b.payload(), ANALYZE_DEFAULTS).findings).toStrictEqual([
      hop('c1/a.py', 'v9', { startRow: 2, startColumn: 5, endRow: 2, endColumn: 15 }, 'c1/b.py'),
      hop('c2/a.py', 'w1', { startRow: 3, startColumn: 0, endRow: 3, endColumn: 10 }, 'c2/b.py'),
    ]);
  });

  it('no modules, no IMPORT: no finding, an empty tally', () => {
    expect(importCycles({ seq: -1, nodes: [], edges: [] }, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: {} },
    });
  });
});

const e = (from: string, to: string): ModuleEdge => ({ from, to, via: `${from}>${to}` });

describe('components', () => {
  it('a ring of 100,000 modules is one component (iterative: no stack overflow)', () => {
    const members = Array.from({ length: 100_000 }, (_, i) => `m${i}`);
    const edges = members.map((m, i) => e(m, members[(i + 1) % members.length] ?? ''));
    expect(components(members, edges)).toStrictEqual([members]);
  });

  it("each component's members in members order; a lone member, self-loop or not, is none", () => {
    const got = components(
      ['c', 'z', 'b', 'a', 'y', 'q', 'x'],
      [e('a', 'b'), e('b', 'c'), e('c', 'a'), e('x', 'y'), e('y', 'x'), e('q', 'q'), e('z', 'a')],
    );
    expect(got.toSorted((m, n) => (m[0] ?? '').localeCompare(n[0] ?? ''))).toStrictEqual([
      ['c', 'b', 'a'],
      ['y', 'x'],
    ]);
  });

  it('a cross edge into a finished component joins nothing (Tarjan needs its on-stack test)', () => {
    const got = components(
      ['a', 'b', 'c', 'd'],
      [e('a', 'b'), e('b', 'a'), e('c', 'd'), e('d', 'c'), e('d', 'a')],
    );
    expect(got.toSorted((m, n) => (m[0] ?? '').localeCompare(n[0] ?? ''))).toStrictEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('an edge with an end outside members is ignored', () => {
    expect(components(['a', 'b'], [e('a', 'b'), e('b', 'z'), e('z', 'a')])).toStrictEqual([]);
  });
});

const edge = (from: string, to: string, line: number): ModuleEdge => ({
  from: MOD(from),
  to: MOD(to),
  via: IMP(from, line),
});

describe('importsModuleEdges (R4)', () => {
  const MODULE_LEVEL = [
    edge('b.py', 'a.py', 3),
    edge('a.py', 'b.py', 10),
    edge('a.py', 'b.py', 9),
    edge('a.py', 's.py', 1),
    edge('c.py', 'a.py', 2),
    edge('d.py', 'e.py', 1),
    edge('f.py', 'g.py', 1),
    edge('h.py', 'i.py', 1),
    edge('j.py', 'k.py', 1),
    edge('m.py', 'n.py', 1),
    edge('o.py', 'p.py', 1),
    edge('q.py', 'r.py', 1),
  ];

  it("module-level: the MODULE-DECLARED IMPORTs' edges in payload order, and their tally", () => {
    const got = importsModuleEdges(indexGraph(build(NEAR).payload()), 'module-level');
    expect(got).toStrictEqual({ edges: MODULE_LEVEL, skipped: NEAR_SKIPPED });
  });

  it('any: function-level and class-level IMPORTs too, each in its payload place', () => {
    const got = importsModuleEdges(indexGraph(build(NEAR).payload()), 'any');
    const any = [
      ...MODULE_LEVEL.slice(0, 6),
      edge('e.py', 'd.py', 4),
      ...MODULE_LEVEL.slice(6, 9),
      edge('k.py', 'j.py', 2),
      ...MODULE_LEVEL.slice(9),
    ];
    const skipped = { external: 3, 'no-definer': 2, 'no-edge': 3, unknown: 1, ambiguous: 1 };
    expect(got).toStrictEqual({ edges: any, skipped });
  });
});

const f = (
  file: string,
  row: number,
  column: number,
  ruleId: Finding['ruleId'],
  message: string,
  end = 0,
): Finding => ({
  ruleId,
  severity: 'warning',
  message,
  file: wp(file),
  range: { startRow: row, startColumn: column, endRow: row + end, endColumn: 99 - end },
  nodeIds: [`${message}${end}`],
});

describe('importsModuleEdges: what it reads (review r2)', () => {
  it('every edge of an IMPORT and every definer, in order; IMPORTs it does not read count nothing', () => {
    // a.py:1 has two edges, to FN(s.py) then FN(t.py); FN(s.py) has three definers: s.py's f, a
    // MEMBER of u.py, and a MEMBER of nofile.py, whose file has no MODULE.
    const b = build('a.py:1 -> s.py\na.py:1 -> t.py');
    b.module('u.py');
    for (const file of ['u.py', 'nofile.py']) {
      b.node(`file:${file}:MEMBER:z`, 'MEMBER', { file, range: '1:0-1:5' });
      b.edge(`file:${file}:MEMBER:z`, 'DEFINES', FN('s.py'));
    }
    // Not read: an IMPORT with no data.file, one whose file has no MODULE (each with an edge the
    // tally would count); read by 'any' only: one that nothing DECLARES.
    b.node('imp-nofile', 'IMPORT', { range: '2:0-2:9' });
    b.edge(MOD('a.py'), 'DECLARES', 'imp-nofile');
    b.edge('imp-nofile', 'IMPORTS', 'nowhere', { status: 'external' });
    b.node('imp-orphan', 'IMPORT', { file: 'orphan.py', range: '2:0-2:9' });
    b.edge('imp-orphan', 'IMPORTS', 'nowhere', { status: 'external' });
    b.node('imp-undeclared', 'IMPORT', { file: 'a.py', range: '3:0-3:9' });
    b.edge('imp-undeclared', 'IMPORTS', FN('t.py'), { status: 'resolved' });
    const index = indexGraph(b.payload());
    const read = [edge('a.py', 's.py', 1), edge('a.py', 'u.py', 1), edge('a.py', 't.py', 1)];
    expect(importsModuleEdges(index, 'module-level')).toStrictEqual({ edges: read, skipped: {} });
    const undeclared: ModuleEdge = { from: MOD('a.py'), to: MOD('t.py'), via: 'imp-undeclared' };
    expect(importsModuleEdges(index, 'any')).toStrictEqual({
      edges: [...read, undeclared],
      skipped: {},
    });
  });
});

const bare = (id: string, type: string, file?: string): GraphNode => ({
  id,
  type,
  data: file === undefined ? {} : { file },
});

describe('indexGraph, findingAt, usableDefiners (review r2)', () => {
  it('indexGraph: the first node of an id, MODULE of a file and DECLARES; distinct definers', () => {
    const nodes = [
      bare('x', 'METHOD', 'f.py'),
      bare('x', 'TYPE_DECL', 'g.py'),
      bare('m1', 'MODULE', 'f.py'),
      bare('m2', 'MODULE', 'f.py'),
      bare('d1', 'MEMBER', 'f.py'),
      bare('d2', 'MEMBER', 'f.py'),
      bare('s', 'SYMBOL'),
    ];
    const edges: GraphEdge[] = [
      { source: 'm2', target: 'x', type: 'DECLARES' },
      { source: 'm1', target: 'x', type: 'DECLARES' },
      { source: 'd2', target: 's', type: 'DEFINES' },
      { source: 'd1', target: 's', type: 'DEFINES' },
      { source: 'd2', target: 's', type: 'DEFINES' },
      { source: 'ghost', target: 's', type: 'DEFINES' },
      { source: 'ghost', target: 's', type: 'IMPORTS' },
      { source: 'ghost', target: 'x', type: 'IMPORTS' },
    ];
    const index = indexGraph({ seq: 0, nodes, edges });
    expect(index.node('x')?.type).toBe('METHOD');
    expect(index.moduleOf('f.py')?.id).toBe('m1');
    expect(index.declaredBy('x')?.id).toBe('m2');
    expect(index.definers('s').map((n) => n.id)).toStrictEqual(['d2', 'd1']);
    expect(index.out('IMPORTS', 'ghost').map((x) => x.target)).toStrictEqual(['s', 'x']);
    expect(index.ofType('MEMBER').map((n) => n.id)).toStrictEqual(['d1', 'd2']);
    expect([index.out('DEFINES', 'nobody'), index.definers('none')]).toStrictEqual([[], []]);
    expect([index.node('none'), index.moduleOf('none.py'), index.declaredBy('m1')]).toStrictEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('findingAt: nameRange before range, nodeIds the node then the counted; no location, none', () => {
    const data = { file: 'f.py', range: '3:0-9:4', name_range: '3:4-3:7' };
    const method: GraphNode = { id: 'meth', type: 'METHOD', data };
    const rule = { ruleId: 'size', severity: 'info' } satisfies Pick<
      Finding,
      'ruleId' | 'severity'
    >;
    const base = { ruleId: 'size', severity: 'info', message: 'msg', file: 'f.py' };
    expect(findingAt(method, rule, 'msg', ['c1', 'c2'])).toStrictEqual({
      ...base,
      range: { startRow: 2, startColumn: 4, endRow: 2, endColumn: 7 },
      nodeIds: ['meth', 'c1', 'c2'],
    });
    const unnamed: GraphNode = { ...method, data: { file: 'f.py', range: '3:0-9:4' } };
    expect(findingAt(unnamed, rule, 'msg', [])).toStrictEqual({
      ...base,
      range: { startRow: 2, startColumn: 0, endRow: 8, endColumn: 4 },
      nodeIds: ['meth'],
    });
    expect(findingAt({ id: 'bare', type: 'METHOD' }, rule, 'msg', [])).toBeUndefined();
  });

  it("usableDefiners: '' and non-string statuses are unknown, counts add up, every definer", () => {
    const b = build('a.py:1 -> b.py');
    b.node('file:c.py:MEMBER:z', 'MEMBER', { file: 'c.py', range: '1:0-1:5' });
    b.edge('file:c.py:MEMBER:z', 'DEFINES', FN('b.py'));
    const index = indexGraph(b.payload());
    const skipped: Record<string, number> = {};
    const use = (target: string, data?: Readonly<Record<string, unknown>>): string[] => {
      const call: GraphEdge =
        data === undefined ? { source: 'c', target } : { source: 'c', target, data };
      return usableDefiners(index, { ...call, type: 'CALLS' }, skipped).map((n) => n.id);
    };
    expect(use(FN('b.py'), { status: 'resolved' })).toStrictEqual([
      'file:b.py:METHOD:f',
      'file:c.py:MEMBER:z',
    ]);
    const refused = [
      use(FN('b.py'), { status: '' }),
      use(FN('b.py'), { status: 7 }),
      use(FN('b.py')),
      use(FN('b.py'), { status: 'external' }),
      use(FN('b.py'), { status: 'external' }),
      use('nothing', { status: 'resolved' }),
    ];
    expect(refused).toStrictEqual([[], [], [], [], [], []]);
    expect(skipped).toStrictEqual({ unknown: 3, external: 2, 'no-definer': 1 });
  });
});

describe('compareFindings (decision e)', () => {
  // Each neighbour pair differs in one key, and a string or locale comparison would invert it.
  const F1 = f('B.py', 50, 0, 'size', 'z');
  const F2 = f('a.py', 9, 7, 'size', 'z');
  const F3 = f('a.py', 10, 9, 'size', 'z');
  const F4 = f('a.py', 10, 10, 'size', 'z');
  const F5 = f('a.py', 10, 30, 'hub', 'z');
  const F6 = f('a.py', 10, 30, 'import-cycle', 'a');
  const F7 = f('a.py', 10, 30, 'import-cycle', 'b');
  const ORDER = [F1, F2, F3, F4, F5, F6, F7];

  it('file in code-unit order, then start row, start column, rule id, message', () => {
    expect(ORDER.toReversed().toSorted(compareFindings)).toStrictEqual(ORDER);
    expect([F4, F2, F7, F1, F5, F3, F6].toSorted(compareFindings)).toStrictEqual(ORDER);
  });

  it('a later row with an earlier column still sorts after (sabotage #9)', () => {
    const early = f('a.py', 9, 50, 'size', 'z');
    const late = f('a.py', 10, 0, 'size', 'z');
    expect([late, early].toSorted(compareFindings)).toStrictEqual([early, late]);
  });

  it('the range end and the node ids play no part', () => {
    expect(compareFindings(f('a.py', 1, 1, 'hub', 'm'), f('a.py', 1, 1, 'hub', 'm', 5))).toBe(0);
  });
});

// Loop 14 decision 651: cd-depth is off by default, and on here, so that every rule runs.
const R: AnalyzeConfig['rules'] = {
  ...ANALYZE_DEFAULTS.rules,
  'cd-depth': { ...ANALYZE_DEFAULTS.rules['cd-depth'], enabled: true },
};
/** L5a: the flow rules' tallies over a payload with no CFG edge and `methods` distinct METHOD ids. */
const noTier = (methods: number) => {
  const tally = methods === 0 ? {} : { CFG: { 'no-tier': methods } };
  return { 'unreachable-code': tally, 'constant-condition': tally, 'always-raises': tally };
};
/** An engine fixture's flow tallies: every METHOD is Python with a tier, so nothing is no-tier. */
const FLOW_TIERED = noTier(0);
const EMPTY_SKIPPED = {
  'import-cycle': { IMPORTS: {} },
  hub: { CALLS: {}, IMPORTS: {} },
  size: {},
};
/**
 * EMPTY_SKIPPED, with unresolved-import's count of `n` resolved IMPORTS edges (and nothing else), and
 * the flow rules' `no-tier` count of the payload's `methods` METHODs (L5a).
 */
const resolvedOnly = (n: number, methods: number) => ({
  ...EMPTY_SKIPPED,
  'unresolved-import': { IMPORTS: { resolved: n } },
  ...noTier(methods),
});
/**
 * mixed()'s 7 IMPORTs each have one resolved edge. Its METHODs (L5a): `f` of each of the 9 modules
 * (b, c, d, e, f, g, y, z from the table, then a.py), and `wide`: 10, none with a CFG edge.
 */
const MIXED_SKIPPED = {
  ...resolvedOnly(7, 10),
  // G1a: every IMPORTS edge is resolved to a MODULE, and there is no CALL.
  centrality: { CALLS: {}, IMPORTS: {} },
  // G1b: the same tallies, plus a.py alone and each of the 13 METHODs alone.
  community: { CALLS: { singleton: 13 }, IMPORTS: { singleton: 1 } },
  // ND-17 (U7): no MANIFEST, no IMPORTS_PACKAGE: nothing to count.
  'undeclared-dependency': { IMPORTS_PACKAGE: {} },
  'unused-dependency': { REQUIRES: {} },
  // BMO-226 (U-b): no METHOD carries a body_hash, so nothing to compare or skip.
  'duplicate-definition': {},
  // Loop 13 decision 625: the `f` of the 9 modules DEFINES a SYMBOL no edge calls or reads, and has no
  // FILE row that says its file was read. `wide` DEFINES none.
  'unused-function': { METHOD: { 'unread-file': 9 } },
  // Loop 14 decision 647: no hand-built METHOD has a number: the 10, and dead, lit and stub.
  complexity: { CFG: { 'no-tier': 13 } },
  // Loop 14 decision 651: dead, lit and stub have a tier, and no line of theirs has a condition.
  'cd-depth': { CFG: { 'no-tier': 10 } },
};

/**
 * A METHOD `name` in `file` (no MODULE: the flow rules read METHODs) with a hand-built statement tier
 * (L5a): `tier` lists its STATEMENT, CONTROL_STRUCTURE and RETURN nodes as `[id suffix, label,
 * range, type]`, and `cfg` its CFG edges as `[from, to, kind]`, `M` the METHOD and `X` its
 * METHOD_RETURN. Each tier node and the METHOD_RETURN is a CONTAINS target of the METHOD.
 */
function tiered(
  b: Builder,
  file: string,
  name: string,
  range: string,
  tier: readonly (readonly [string, string, string, string])[],
  cfg: readonly (readonly [string, string, string])[],
): void {
  const method = `file:${file}:METHOD:${name}`;
  const ref = (key: string) =>
    key === 'M'
      ? method
      : key === 'X'
        ? `file:${file}:METHOD_RETURN:${name}`
        : `file:${file}:${key}`;
  // The name token follows `def ` on the METHOD's first line.
  const row = range.slice(0, range.indexOf(':'));
  const nameRange = `${row}:4-${row}:${String(4 + name.length)}`;
  b.node(method, 'METHOD', { file, range, name_range: nameRange }, name);
  b.node(ref('X'), 'METHOD_RETURN', { file, range });
  b.edge(method, 'CONTAINS', ref('X'));
  for (const [key, label, at, type] of tier) {
    const property =
      label === 'STATEMENT'
        ? { statement_type: type }
        : label === 'CONTROL_STRUCTURE'
          ? { control_structure_type: type }
          : {};
    b.node(ref(key), label, { file, range: at, ...property });
    b.edge(method, 'CONTAINS', ref(key));
  }
  for (const [from, to, kind] of cfg) b.edge(ref(from), 'CFG', ref(to), { kind });
}

/**
 * One finding of each rule under ANALYZE_DEFAULTS, their files in the reverse of the order analyze
 * runs the rules: a.py's METHOD `wide` has 8 parameters (above 7); b.py has 5 importers (minCount 5);
 * y.py and z.py import each other. L5a, before a.py in code-unit order: 2.py's `dead` has a statement
 * after its return (`def dead():` / `return 1` / `go()`); 1.py's `lit` tests a literal true
 * (`def lit():` / `if True:` / `pass`: no `false` edge); 0.py's `stub` only raises (`def stub():` /
 * `raise NotImplementedError`). Each of the three has its tier, so it is not no-tier.
 */
function mixed(): GraphPayload {
  const b = build(`
    c.py:1 -> b.py
    d.py:1 -> b.py
    e.py:1 -> b.py
    f.py:1 -> b.py
    g.py:1 -> b.py
    y.py:1 -> z.py
    z.py:1 -> y.py
  `);
  b.module('a.py');
  const data = { file: 'a.py', range: '5:0-6:0', name_range: '5:4-5:8', params_count: 8 };
  b.node('file:a.py:METHOD:wide', 'METHOD', data, 'wide');
  b.edge(MOD('a.py'), 'DECLARES', 'file:a.py:METHOD:wide');
  tiered(
    b,
    '2.py',
    'dead',
    '1:0-3:8',
    [
      ['RETURN:dead:0', 'RETURN', '2:4-2:12', ''],
      ['STATEMENT:dead:0', 'STATEMENT', '3:4-3:8', 'expression'],
    ],
    [
      ['M', 'RETURN:dead:0', 'next'],
      ['RETURN:dead:0', 'X', 'next'],
      ['STATEMENT:dead:0', 'X', 'next'],
    ],
  );
  tiered(
    b,
    '1.py',
    'lit',
    '1:0-3:12',
    [
      ['CONTROL_STRUCTURE:lit:0', 'CONTROL_STRUCTURE', '2:4-3:12', 'IF'],
      ['STATEMENT:lit:0', 'STATEMENT', '3:8-3:12', 'pass'],
    ],
    [
      ['M', 'CONTROL_STRUCTURE:lit:0', 'next'],
      ['CONTROL_STRUCTURE:lit:0', 'STATEMENT:lit:0', 'true'],
      ['STATEMENT:lit:0', 'X', 'next'],
    ],
  );
  tiered(
    b,
    '0.py',
    'stub',
    '1:0-2:29',
    [['CONTROL_STRUCTURE:stub:0', 'CONTROL_STRUCTURE', '2:4-2:29', 'THROW']],
    [
      ['M', 'CONTROL_STRUCTURE:stub:0', 'next'],
      ['CONTROL_STRUCTURE:stub:0', 'X', 'exception'],
    ],
  );
  return b.payload();
}

/** G1a: centrality's finding at the MODULE of `file` (range 1:0-100:0), one of mixed()'s 9. */
const ranked = (file: string, values: string): Finding => ({
  ruleId: 'centrality',
  severity: 'info',
  message: `module ${file}: ${values} (9 modules)`,
  file: wp(file),
  range: { startRow: 0, startColumn: 0, endRow: 99, endColumn: 0 },
  nodeIds: [MOD(file)],
});

/** G1b: community's finding at the MODULE of `members[0]` (range 1:0-100:0), over `members`' MODULEs. */
const grouped = (message: string, members: readonly string[]): Finding => ({
  ruleId: 'community',
  severity: 'info',
  message,
  file: wp(members[0] ?? ''),
  range: { startRow: 0, startColumn: 0, endRow: 99, endColumn: 0 },
  nodeIds: members.map(MOD),
});

const MIXED: readonly Finding[] = [
  // L5a: at stub's name token (`stub` after `def `); the METHOD, then the THROW, the one source of an
  // edge into its METHOD_RETURN.
  {
    ruleId: 'always-raises',
    severity: 'info',
    message: 'always raises: every path through stub ends in a raise',
    file: wp('0.py'),
    range: { startRow: 0, startColumn: 4, endRow: 0, endColumn: 8 },
    nodeIds: ['file:0.py:METHOD:stub', 'file:0.py:CONTROL_STRUCTURE:stub:0'],
  },
  // L5a: at the IF; the IF, then the METHOD.
  {
    ruleId: 'constant-condition',
    severity: 'warning',
    message: 'constant condition in lit: this if is always true',
    file: wp('1.py'),
    range: { startRow: 1, startColumn: 4, endRow: 2, endColumn: 12 },
    nodeIds: ['file:1.py:CONTROL_STRUCTURE:lit:0', 'file:1.py:METHOD:lit'],
  },
  // L5a: at the dead region's head, the expression statement; the head, then the METHOD.
  {
    ruleId: 'unreachable-code',
    severity: 'warning',
    message: 'unreachable code in dead: no path from its entry reaches this expression',
    file: wp('2.py'),
    range: { startRow: 2, startColumn: 4, endRow: 2, endColumn: 8 },
    nodeIds: ['file:2.py:STATEMENT:dead:0', 'file:2.py:METHOD:dead'],
  },
  {
    ruleId: 'size',
    severity: 'info',
    message: 'long parameter list: wide has 8 parameters (more than 7)',
    file: wp('a.py'),
    range: { startRow: 4, startColumn: 4, endRow: 4, endColumn: 8 },
    nodeIds: ['file:a.py:METHOD:wide'],
  },
  // G1a: lists of 5. pagerank y, z (0.271186, the 2-cycle keeps its rank), b (0.213559); in-degree
  // b 5, y and z 1; out-degree c, d, e, f, g (then y and z, already in). a.py is in no list. At a
  // module's 0:0 centrality sorts before hub and import-cycle.
  ranked('b.py', 'pagerank 0.213559 (#3), betweenness 0, in-degree 5 (#1), out-degree 0'),
  // G1b: b.py and its 5 importers, then y.py and z.py; b leads its members (degree 5), the others tie
  // at 1 in index order. community sorts after centrality and before hub and import-cycle.
  grouped(
    'community 1 of 2 (modules): 6 modules, cohesion 1 (5 of 5 edges inside); packages . 6; top members by degree: b.py 5, c.py 1, d.py 1, e.py 1, f.py 1',
    ['b.py', 'c.py', 'd.py', 'e.py', 'f.py'],
  ),
  {
    ruleId: 'hub',
    severity: 'info',
    message: 'module b.py: fan-in 5 (modules that import it)',
    file: wp('b.py'),
    range: { startRow: 0, startColumn: 0, endRow: 99, endColumn: 0 },
    nodeIds: ['b.py', 'c.py', 'd.py', 'e.py', 'f.py', 'g.py'].map(MOD),
  },
  ...['c.py', 'd.py', 'e.py', 'f.py', 'g.py'].map((file) =>
    ranked(file, 'pagerank 0.040678 (#4), betweenness 0, in-degree 0, out-degree 1 (#1)'),
  ),
  ranked('y.py', 'pagerank 0.271186 (#1), betweenness 0, in-degree 1 (#2), out-degree 1 (#1)'),
  grouped(
    'community 2 of 2 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: y.py 1, z.py 1',
    ['y.py', 'z.py'],
  ),
  cycleAt('import cycle: y.py -> z.py -> y.py', 'y.py', 1, ['y.py', 'z.py']),
  ranked('z.py', 'pagerank 0.271186 (#1), betweenness 0, in-degree 1 (#2), out-degree 1 (#1)'),
];

const OFF = {
  'import-cycle': { rules: { ...R, 'import-cycle': { ...R['import-cycle'], enabled: false } } },
  hub: { rules: { ...R, hub: { ...R.hub, enabled: false } } },
  'unresolved-import': {
    rules: { ...R, 'unresolved-import': { ...R['unresolved-import'], enabled: false } },
  },
  size: { rules: { ...R, size: { ...R.size, enabled: false } } },
  'unreachable-code': {
    rules: { ...R, 'unreachable-code': { ...R['unreachable-code'], enabled: false } },
  },
  'constant-condition': {
    rules: { ...R, 'constant-condition': { ...R['constant-condition'], enabled: false } },
  },
  'always-raises': {
    rules: { ...R, 'always-raises': { ...R['always-raises'], enabled: false } },
  },
  centrality: { rules: { ...R, centrality: { ...R.centrality, enabled: false } } },
  community: { rules: { ...R, community: { ...R.community, enabled: false } } },
  'undeclared-dependency': {
    rules: { ...R, 'undeclared-dependency': { ...R['undeclared-dependency'], enabled: false } },
  },
  'unused-dependency': {
    rules: { ...R, 'unused-dependency': { ...R['unused-dependency'], enabled: false } },
  },
  'duplicate-definition': {
    rules: { ...R, 'duplicate-definition': { ...R['duplicate-definition'], enabled: false } },
  },
  'unused-function': {
    rules: { ...R, 'unused-function': { ...R['unused-function'], enabled: false } },
  },
  complexity: { rules: { ...R, complexity: { ...R.complexity, enabled: false } } },
  'cd-depth': { rules: { ...R, 'cd-depth': { ...R['cd-depth'], enabled: false } } },
} satisfies Record<AnalyzeRuleId, AnalyzeConfig>;

describe('analyze (BMO-144 acceptance 1)', () => {
  it('one list in compareFindings order across the rules (sprint 50 mutant #33)', () => {
    const result = analyze(mixed(), { rules: R });
    expect({ ...result, findings: result.findings.map(stripCoverage) }).toStrictEqual({
      findings: MIXED,
      skipped: MIXED_SKIPPED,
    });
    // toStrictEqual ignores key order: the tallies come in RULES order, centrality then community last
    // (review r2).
    expect(Object.keys(result.skipped)).toStrictEqual([
      'import-cycle',
      'unresolved-import',
      'hub',
      'size',
      'unreachable-code',
      'constant-condition',
      'always-raises',
      'centrality',
      'community',
      'undeclared-dependency',
      'unused-dependency',
      'duplicate-definition',
      'unused-function',
      'complexity',
      'cd-depth',
    ]);
  });

  // Loop 14 decision 651: too few of its findings were worth reading to be on for everyone.
  it('the defaults leave out cd-depth, and only that', () => {
    const { skipped } = analyze(mixed(), ANALYZE_DEFAULTS);
    const { 'cd-depth': _off, ...rest } = MIXED_SKIPPED;
    expect(skipped).toStrictEqual(rest);
  });

  it.each([
    'import-cycle',
    'hub',
    'unresolved-import',
    'size',
    'unreachable-code',
    'constant-condition',
    'always-raises',
    'centrality',
    'community',
    'undeclared-dependency',
    'unused-dependency',
    'duplicate-definition',
    'unused-function',
    'complexity',
    'cd-depth',
  ] as const)('%s disabled: its findings and its skipped entry go, the other rules run', (rule) => {
    const got = analyze(mixed(), OFF[rule]);
    const skipped = Object.entries(MIXED_SKIPPED).filter(([id]) => id !== rule);
    expect({ ...got, findings: got.findings.map(stripCoverage) }).toStrictEqual({
      findings: MIXED.filter((x) => x.ruleId !== rule),
      skipped: Object.fromEntries(skipped),
    });
  });

  // L5a: and the three flow rules. NEAR's METHODs: `f` of each of its 19 modules (a to s), and `fn`
  // of e.py (line 4) and of l.py (line 8): 21, none with a CFG edge.
  it('runs import-cycle, hub, unresolved-import, size and the flow rules (decision 161f, L5a)', () => {
    const payload = build(NEAR).payload();
    expect(analyze(payload, NO_GRAPH_RULES)).toStrictEqual({
      findings: [cycleAt('import cycle: a.py -> b.py -> a.py', 'a.py', 9, ['a.py', 'b.py'])],
      skipped: {
        'import-cycle': { IMPORTS: NEAR_SKIPPED },
        hub: { CALLS: {}, IMPORTS: NEAR_ANY_SKIPPED },
        'unresolved-import': { IMPORTS: NEAR_UNRESOLVED },
        size: {},
        ...noTier(21),
      },
    });
  });

  it("the config's severity reaches the findings; an empty tally keeps its entry (review r2)", () => {
    const got = analyze(
      build('a.py:1 -> b.py\nb.py:1 -> a.py').payload(),
      withCycleSeverity('error'),
    );
    const want = cycleAt(
      'import cycle: a.py -> b.py -> a.py',
      'a.py',
      1,
      ['a.py', 'b.py'],
      'error',
    );
    // Two modules, each with its METHOD `f` (L5a: 2 no-tier).
    expect(got).toStrictEqual({ findings: [want], skipped: resolvedOnly(2, 2) });
  });

  it('a disabled rule is not run: no finding, no skipped entry', () => {
    const off: AnalyzeConfig = {
      rules: {
        ...R,
        'import-cycle': { enabled: false, severity: 'error' },
        hub: { ...R.hub, enabled: false },
        'unresolved-import': { enabled: false, severity: 'error' },
        size: { ...R.size, enabled: false },
        'unreachable-code': { enabled: false, severity: 'error' },
        'constant-condition': { enabled: false, severity: 'error' },
        'always-raises': { enabled: false, severity: 'error' },
        centrality: { enabled: false, severity: 'error', top: 5, minResolved: 0.8 },
        community: {
          enabled: false,
          severity: 'error',
          top: 5,
          members: 5,
          functions: true,
          foundation: 30,
        },
        'undeclared-dependency': { enabled: false, severity: 'error' },
        'unused-dependency': { enabled: false, severity: 'error' },
        'duplicate-definition': { enabled: false, severity: 'error' },
        'unused-function': { enabled: false, severity: 'error', exported: false },
        complexity: { enabled: false, severity: 'error', maxCognitive: 0, top: 0 },
        'cd-depth': { enabled: false, severity: 'error', minHidden: 0, minBuried: 0, top: 0 },
      },
    };
    expect(analyze(build(NAMING).payload(), off)).toStrictEqual({ findings: [], skipped: {} });
  });

  it('the findings in compareFindings order', () => {
    const got = analyze(build(NAMING).payload(), NO_GRAPH_RULES).findings.map((x) => x.file);
    expect(got).toStrictEqual([
      'p/a.py',
      'q/a.py',
      'r/a.py',
      't/a.py',
      'u/x.py',
      'v/a.py',
      'w/a.py',
    ]);
  });

  it("ANALYZE_DEFAULTS: decision c's proposed thresholds", () => {
    expect(ANALYZE_DEFAULTS).toStrictEqual({
      rules: {
        'import-cycle': { enabled: true, severity: 'warning' },
        hub: { enabled: true, severity: 'info', top: 10, minCount: 5, minResolved: 0.8 },
        'unresolved-import': { enabled: true, severity: 'warning' },
        size: {
          enabled: true,
          severity: 'info',
          maxParams: 7,
          maxClassMembers: 30,
          maxModuleDeclarations: 50,
        },
        // L5a (types.ts): the flow rules on; always-raises is info (a `raise NotImplementedError` stub).
        'unreachable-code': { enabled: true, severity: 'warning' },
        'constant-condition': { enabled: true, severity: 'warning' },
        'always-raises': { enabled: true, severity: 'info' },
        // G1a (decision 355d Q5, Q6): on, info, five per list.
        centrality: { enabled: true, severity: 'info', top: 5, minResolved: 0.8 },
        // G1b (decision 355f Q1, Q3): on, info, five communities of each graph, five members each.
        community: {
          enabled: true,
          severity: 'info',
          top: 5,
          members: 5,
          functions: true,
          foundation: 30,
        },
        // ND-17 (U7): undeclared is a defect to fix; unused may be a bin or a side-effect loader.
        'undeclared-dependency': { enabled: true, severity: 'warning' },
        'unused-dependency': { enabled: true, severity: 'info' },
        // BMO-226 (U-b): a copy is a fact to look at, not a CI failure.
        'duplicate-definition': { enabled: true, severity: 'info' },
        // Loop 13 decision 625: dead code is a fact to look at too; and loop 14 decision 655, an export that
        // nothing in the workspace uses.
        'unused-function': { enabled: true, severity: 'info', exported: true },
        // Loop 14 decision 647: and a function that is hard to understand.
        complexity: { enabled: true, severity: 'info', maxCognitive: 15, top: 25 },
        // Loop 14 decision 651: and a line that an exit above can skip, off: 7 of 20 graded as worth reading.
        'cd-depth': { enabled: false, severity: 'info', minHidden: 4, minBuried: 1, top: 25 },
      },
    });
  });
});

// ── the engine fixture: a Python workspace indexed in memory (acceptance 7) ──

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function indexedPayload(spec: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-analyze-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
  });
  const session = await engine.connect(TARGET, { readOnly: false });
  const never = new AbortController().signal;
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
  return engine.inspect(session, { root });
}

/** L5a's precondition: the METHODs of `payload` with no CFG edge out of them (no statement tier). */
function untiered(payload: GraphPayload): string[] {
  const withTier = new Set(payload.edges.filter((x) => x.type === 'CFG').map((x) => x.source));
  return payload.nodes.filter((n) => n.type === 'METHOD' && !withTier.has(n.id)).map((n) => n.id);
}

/**
 * Planted: app/a.py <-> app/b.py (one absolute, one relative import). Near-misses: c imports d at
 * module level and d imports c in a function; e imports itself; x's imports resolve to nothing.
 * Planted (review r2): m <-> n, each import in a module-level compound block (m's in a `try`, n's in
 * an `if`), which is still module-level. Planted (U6d.1b, decision 148): s imports t only as whole
 * modules (`import app.t`, `from . import t`: module-binding, no IMPORTS edge, target_module
 * app/t.py) while t imports a name from s, so s <-> t is seen through the carrier. Skipped: x's two
 * module-level IMPORTs, module-not-found with no target (numpy is not indexed, .nope not found).
 * unresolved-import (decision 161): x's `.nope` is relative, so a finding; numpy is third-party.
 */
const WORKSPACE = {
  'app/__init__.py': '',
  'app/a.py': 'from app.b import g\n\n\ndef f():\n    return g()\n',
  'app/b.py': 'from .a import f\n\n\ndef g():\n    return f()\n',
  'app/c.py': 'from app.d import h\n\n\ndef k():\n    return h()\n',
  'app/d.py': 'def h():\n    from app.c import k\n    return k()\n',
  'app/e.py': 'from app.e import own\n\n\ndef own():\n    pass\n',
  'app/s.py': 'import app.t\nfrom . import t\n\n\ndef u():\n    pass\n',
  'app/t.py': 'from app.s import u\n\n\ndef v():\n    pass\n',
  'app/x.py': 'import numpy\nfrom .nope import z\n',
  'app/m.py':
    'try:\n    from app.n import p\nexcept ImportError:\n    pass\n\n\ndef mm():\n    pass\n',
  'app/n.py': 'if True:\n    from app.m import mm\n\n\ndef p():\n    pass\n',
};

describe('the engine fixture (acceptance 7)', () => {
  it('a payload from index: the planted cycles, none of the near-misses, the skipped count by reason', async () => {
    const payload = await indexedPayload(WORKSPACE);
    // The precondition: the planted imports resolved, so the test is not vacuous.
    const imports = payload.edges.filter((x) => x.type === 'IMPORTS').map((x) => x.source);
    expect(imports).toEqual(
      expect.arrayContaining(['file:app/a.py:IMPORT:$root:0', 'file:app/b.py:IMPORT:$root:0']),
    );
    // L5a: every Python function has its tier, so the flow rules read them all.
    expect(payload.nodes.filter((n) => n.type === 'METHOD')).toHaveLength(9);
    expect(untiered(payload)).toEqual([]);
    expect(analyze(payload, NO_GRAPH_RULES)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: app/a.py -> app/b.py -> app/a.py',
          file: 'app/a.py',
          range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 19 },
          nodeIds: ['file:app/a.py:IMPORT:$root:0', MOD('app/a.py'), MOD('app/b.py')],
        },
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: app/m.py -> app/n.py -> app/m.py',
          file: 'app/m.py',
          range: { startRow: 1, startColumn: 4, endRow: 1, endColumn: 23 },
          nodeIds: ['file:app/m.py:IMPORT:$root:0', MOD('app/m.py'), MOD('app/n.py')],
        },
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: app/s.py -> app/t.py -> app/s.py',
          file: 'app/s.py',
          range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 12 },
          nodeIds: ['file:app/s.py:IMPORT:$root:0', MOD('app/s.py'), MOD('app/t.py')],
        },
        {
          ruleId: 'unresolved-import',
          severity: 'warning',
          message: 'unresolved import: z from .nope (module-not-found)',
          file: 'app/x.py',
          range: { startRow: 1, startColumn: 0, endRow: 1, endColumn: 19 },
          nodeIds: ['file:app/x.py:IMPORT:$root:1'],
        },
      ],
      skipped: {
        'import-cycle': { IMPORTS: { 'module-not-found': 2 } },
        // hub reads IMPORTs at any level, without the whole-module source; s's two names are resolved
        // IMPORTS edges since sprint 93a (decision 303), so they count no skip.
        hub: { CALLS: {}, IMPORTS: { 'module-not-found': 2 } },
        // The resolved edges of a, b, c, e (its self-import), m, n and t; s's two; x's numpy.
        'unresolved-import': {
          IMPORTS: { resolved: 9, 'module-not-found': 1 },
        },
        size: {},
        // L5a: f, g, k, h, own, u, v, mm and p each have a tier; n.py's `if True:` is at module level,
        // so it has none and is no constant-condition.
        ...FLOW_TIERED,
      },
    });
  });

  // U6d.1b (decisions 148, 152): tc/a.py and tc/b.py import each other, b only under
  // `if TYPE_CHECKING:`, so that is no cycle; wm/c.py and wm/d.py import each other only as whole
  // modules (`import wm.d`; `from wm import c`, the package's submodule), which is one.
  it('a payload from index: a TYPE_CHECKING-only cycle is none, a whole-module one is found', async () => {
    const payload = await indexedPayload({
      'tc/__init__.py': '',
      'tc/a.py':
        'from typing import TYPE_CHECKING\nfrom tc.b import g\n\n\ndef f():\n    return g()\n',
      'tc/b.py':
        'from typing import TYPE_CHECKING\n\nif TYPE_CHECKING:\n    from tc.a import f\n\n\ndef g():\n    pass\n',
      'wm/__init__.py': '',
      'wm/c.py': 'import wm.d\n',
      'wm/d.py': 'from wm import c\n',
    });
    // The precondition: b's guarded import is marked, and it did resolve (only the mark leaves it out).
    const guarded = payload.nodes.find((n) => n.id === 'file:tc/b.py:IMPORT:$root:1');
    expect(guarded?.data?.['is_type_only']).toBe(true);
    const imports = payload.edges.filter((x) => x.type === 'IMPORTS').map((x) => x.source);
    expect(imports).toContain('file:tc/b.py:IMPORT:$root:1');
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: wm/c.py -> wm/d.py -> wm/c.py',
          file: 'wm/c.py',
          range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 11 },
          nodeIds: ['file:wm/c.py:IMPORT:$root:0', MOD('wm/c.py'), MOD('wm/d.py')],
        },
      ],
      skipped: { IMPORTS: { 'module-not-found': 2, 'type-only': 1 } },
    });
  });
});

/**
 * Planted (hub, top 2, minCount 2): util.py has 3 importers (a, b, c); a.py imports 2 modules (util,
 * big); `one` has 2 callers (fa, fb) and `two` 2 (fa, and c.py's MODULE for its module-level call);
 * `fa` has 3 callees (one, two, and the class Big). Near-misses: big.py has 1 importer, b.py and c.py
 * import 1 module each, fb has 1 usable callee (`len` is external, `missing` has no edge). Planted
 * (size, 3 / 3 / 6): `one` and Big's `m` (round two: `self` counts) have 4 parameters, Big 4 members
 * and methods, big.py 11 declarations.
 * Near-misses at the threshold: `two` has 3 parameters, Edge 3 (Nested is its own class). c.py's
 * `import os` has no IMPORTS edge.
 */
const HUB_SIZE_WORKSPACE = {
  'app/__init__.py': '',
  'app/util.py': 'def one(a, b, c, d):\n    return a\n\n\ndef two(a, b, c):\n    return a\n',
  'app/big.py':
    'class Big:\n    a = 1\n    b = 2\n\n    def m(self, a, b, c):\n        pass\n\n    def n(self):\n        pass\n\n\n' +
    'class Edge:\n    a = 1\n\n    def m(self):\n        pass\n\n    def n(self):\n        pass\n\n' +
    '    class Nested:\n        z = 1\n',
  'app/a.py':
    'from app.util import one, two\nfrom app.big import Big\n\n\n' +
    'def fa():\n    one(1, 2, 3, 4)\n    two(1, 2, 3)\n    return Big()\n',
  'app/b.py':
    'from app.util import one\n\n\ndef fb():\n    one(1, 2, 3, 4)\n    len([])\n    missing()\n',
  'app/c.py': 'import os\nfrom app.util import two\n\ntwo(1, 2, 3)\n',
};

// G1a, G1b: the graph rules off here; their own cases below read this payload.
const LOW: AnalyzeConfig = graphRulesOff({
  rules: {
    ...R,
    hub: { enabled: true, severity: 'info', top: 2, minCount: 2, minResolved: 0.8 },
    size: {
      enabled: true,
      severity: 'warning',
      maxParams: 3,
      maxClassMembers: 3,
      maxModuleDeclarations: 6,
    },
  },
});

const at = (x: Finding): string =>
  `${x.ruleId}/${x.severity} ${x.file}:${x.range.startRow}:${x.range.startColumn} ${x.message} | ${x.nodeIds.join(' ')}`;

const COVERAGE_SUFFIX =
  /; (?:calls in functions|calls|functions): (?:none|\d+ of \d+ (?:resolved \([\d.]+\), \d+ external \([\d.]+\)|with a statement tier \([\d.]+\)))$/;

function stripCoverage(finding: Finding): Finding {
  const { coverage: _coverage, confidence: _confidence, ...rest } = finding;
  return { ...rest, message: rest.message.replace(COVERAGE_SUFFIX, '') };
}

const M = (file: string): string => MOD(`app/${file}`);
const F = (file: string, name: string): string => `file:app/${file}:METHOD:${name}`;
const BIG = (kind: string, name: string): string => `file:app/big.py:${kind}:${name}`;
// big.py's 11 declarations in code-unit order (MEMBER, METHOD, TYPE_DECL; `N` before `a`).
const BIG_DECLS =
  `MEMBER:Big.a MEMBER:Big.b MEMBER:Edge.Nested.z MEMBER:Edge.a METHOD:Big.m METHOD:Big.n
  METHOD:Edge.m METHOD:Edge.n TYPE_DECL:Big TYPE_DECL:Edge TYPE_DECL:Edge.Nested`
    .split(/\s+/)
    .map((id) => `file:app/big.py:${id}`)
    .join(' ');

describe('the engine fixture for hub and size (acceptance 7)', () => {
  it('a payload from index: the planted hubs and smells, none of the near-misses', async () => {
    const payload = await indexedPayload(HUB_SIZE_WORKSPACE);
    // The precondition: fa's calls resolved, the class's included, so the test is not vacuous.
    const calls = payload.edges.filter((x) => x.type === 'CALLS').map((x) => x.target);
    expect(calls).toEqual(
      expect.arrayContaining(['`app/util.py`/one().', '`app/util.py`/two().', '`app/big.py`/Big#']),
    );
    // L5a: every Python function and method has its tier, so the flow rules read them all.
    expect(payload.nodes.filter((n) => n.type === 'METHOD')).toHaveLength(8);
    expect(untiered(payload)).toEqual([]);
    const got = analyze(payload, LOW);
    // Loop 14 decision 657: a method row says who else could call it, or what its own calls leave open.
    expect(got.findings.map(at)).toStrictEqual([
      `hub/info app/a.py:0:0 module app/a.py: fan-out 2 (modules it imports) | ${M('a.py')} ${M('big.py')} ${M('util.py')}`,
      `hub/info app/a.py:4:4 method fa: fan-out 3 (distinct callees); all 3 of its calls are resolved | ${F('a.py', 'fa')} \`app/big.py\`/Big# \`app/util.py\`/one(). \`app/util.py\`/two().`,
      `size/warning app/big.py:0:0 large module: app/big.py has 11 declarations (more than 6) | ${M('big.py')} ${BIG_DECLS}`,
      // decision 193: the TYPE_DECL's name token (`Big` after `class `) is its finding's place, so it
      // sorts after the module's 0:0
      `size/warning app/big.py:0:6 large class: Big has 4 members and methods (more than 3) | ${BIG('TYPE_DECL', 'Big')} ${BIG('MEMBER', 'Big.a')} ${BIG('MEMBER', 'Big.b')} ${BIG('METHOD', 'Big.m')} ${BIG('METHOD', 'Big.n')}`,
      `size/warning app/big.py:4:8 long parameter list: m has 4 parameters (more than 3) | ${BIG('METHOD', 'Big.m')}`,
      `hub/info app/util.py:0:0 module app/util.py: fan-in 3 (modules that import it) | ${M('util.py')} ${M('a.py')} ${M('b.py')} ${M('c.py')}`,
      `hub/info app/util.py:0:4 method one: fan-in 2 (distinct callers); no unresolved call names it | ${F('util.py', 'one')} ${F('a.py', 'fa')} ${F('b.py', 'fb')}`,
      `size/warning app/util.py:0:4 long parameter list: one has 4 parameters (more than 3) | ${F('util.py', 'one')}`,
      `hub/info app/util.py:4:4 method two: fan-in 2 (distinct callers); no unresolved call names it | ${F('util.py', 'two')} ${F('a.py', 'fa')} ${M('c.py')}`,
    ]);
    expect(got.skipped).toStrictEqual({
      // c.py's `import os` is module-not-found with no module found (U6d.1b: counted by reason).
      'import-cycle': { IMPORTS: { 'module-not-found': 1 } },
      // b.py's `missing()` binds nothing: no-definition (hub's CALLS tally reads the carrier).
      hub: { CALLS: { external: 1, 'no-definition': 1 }, IMPORTS: { 'module-not-found': 1 } },
      // a's three names, b's and c's `two` resolve; c's `os` is third-party (decision 161).
      'unresolved-import': { IMPORTS: { resolved: 5, 'module-not-found': 1 } },
      size: {},
      // L5a: one, two, Big.m, Big.n, Edge.m, Edge.n, fa and fb each have a tier, and none only raises,
      // jumps before a statement, or tests a literal.
      ...FLOW_TIERED,
    });
  });

  // G1a (BMO-215): the projection by hand from the sources. Modules (6, __init__.py among them): a
  // imports util and big, b and c import util. Functions and classes (11 listed: one, two, Big.m, Big.n,
  // Edge.m, Edge.n, fa, fb, Big, Edge, Edge.Nested; c.py's MODULE is in the graph, not listed): fa calls
  // one, two and the class Big; fb calls one; c.py's module-level `two(1, 2, 3)` is the edge c.py -> two
  // (2026-12-22). Left out: fb's `len`
  // (external) and `missing()` (no-definition); c.py's `import os` (module-not-found). Values: networkx
  // 3.4.2 (pagerank one and two 0.146621, Big 0.0882016, every other node 0.0687285).
  it('a payload from index: centrality ranks both graphs and counts what it left out (G1a)', async () => {
    const payload = await indexedPayload(HUB_SIZE_WORKSPACE);
    const got = centrality(payload, ANALYZE_DEFAULTS);
    const fns = '(11 functions and classes); no unresolved call names it';
    // Loop 14 decision 657: fb's `len([])` is external, an answer; `missing()` has none, so 2 of its 3 calls do.
    // Decision 658: nothing in the workspace is called `missing`, so no callee is left out.
    expect(got.findings.map(at)).toStrictEqual([
      `centrality/info app/a.py:0:0 module app/a.py: pagerank 0.116959 (#3), betweenness 0, in-degree 0, out-degree 2 (#1) (6 modules) | ${M('a.py')}`,
      `centrality/info app/a.py:4:4 function fa: pagerank 0.0687285 (#4), betweenness 0, in-degree 0, out-degree 3 (#1) ${fns}; all 3 of its calls are resolved | ${F('a.py', 'fa')}`,
      `centrality/info app/b.py:0:0 module app/b.py: pagerank 0.116959 (#3), betweenness 0, in-degree 0, out-degree 1 (#2) (6 modules) | ${M('b.py')}`,
      `centrality/info app/b.py:3:4 function fb: pagerank 0.0687285 (#4), betweenness 0, in-degree 0, out-degree 1 (#2) ${fns}; 1 of its 3 calls is unresolved, with no name the workspace has | ${F('b.py', 'fb')}`,
      `centrality/info app/big.py:0:0 module app/big.py: pagerank 0.166667 (#2), betweenness 0, in-degree 1 (#2), out-degree 0 (6 modules) | ${M('big.py')}`,
      `centrality/info app/big.py:0:6 class Big: pagerank 0.0882016 (#3), betweenness 0, in-degree 1 (#3), out-degree 0 ${fns} | ${BIG('TYPE_DECL', 'Big')}`,
      `centrality/info app/c.py:0:0 module app/c.py: pagerank 0.116959 (#3), betweenness 0, in-degree 0, out-degree 1 (#2) (6 modules) | ${M('c.py')}`,
      `centrality/info app/util.py:0:0 module app/util.py: pagerank 0.365497 (#1), betweenness 0, in-degree 3 (#1), out-degree 0 (6 modules) | ${M('util.py')}`,
      `centrality/info app/util.py:0:4 function one: pagerank 0.146621 (#1), betweenness 0, in-degree 2 (#1), out-degree 0 ${fns}; it makes no call | ${F('util.py', 'one')}`,
      `centrality/info app/util.py:4:4 function two: pagerank 0.146621 (#1), betweenness 0, in-degree 2 (#1), out-degree 0 ${fns}; it makes no call | ${F('util.py', 'two')}`,
    ]);
    expect(got.skipped).toStrictEqual({
      CALLS: { external: 1, 'no-definition': 1 },
      IMPORTS: { 'module-not-found': 1 },
    });
  });

  // G1b (BMO-216): the same two projections. Modules: {util, b, c} and {a, big}, __init__ alone.
  // Functions and classes: {fa, Big}, {one, fb} and {two, c.py} (modularity 0.26, over 0.22 for
  // {fa, Big, two, c.py} {one, fb}, by hand, 2026-12-22); Big.m, Big.n, Edge.m, Edge.n, Edge and
  // Edge.Nested alone. Each graph ranks its own: the bigger first. Cohesion 2 of 3 is 0.667 (rounded
  // to 3 digits, half up), 1 of 3 is 0.333, 1 of 2 is 0.5; no manifest, so every package is `.`.
  it('a payload from index: community lists both graphs and counts what it left out (G1b)', async () => {
    const payload = await indexedPayload(HUB_SIZE_WORKSPACE);
    const got = community(payload, ANALYZE_DEFAULTS);
    expect(got.findings.map((x) => at(stripCoverage(x)))).toStrictEqual([
      `community/info app/a.py:0:0 community 2 of 2 (modules): 2 modules, cohesion 0.5 (1 of 2 edges inside); packages . 2; top members by degree: app/a.py 2, app/big.py 1 | ${M('a.py')} ${M('big.py')}`,
      `community/info app/a.py:4:4 community 1 of 3 (functions and classes): 2 functions and classes, cohesion 0.333 (1 of 3 edges inside); packages . 2; top members by degree: fa 3, Big 1 | ${F('a.py', 'fa')} ${BIG('TYPE_DECL', 'Big')}`,
      `community/info app/util.py:0:0 community 1 of 2 (modules): 3 modules, cohesion 0.667 (2 of 3 edges inside); packages . 3; top members by degree: app/util.py 3, app/b.py 1, app/c.py 1 | ${M('util.py')} ${M('b.py')} ${M('c.py')}`,
      `community/info app/util.py:0:4 community 2 of 3 (functions and classes): 2 functions and classes, cohesion 0.5 (1 of 2 edges inside); packages . 2; top members by degree: one 2, fb 1 | ${F('util.py', 'one')} ${F('b.py', 'fb')}`,
      `community/info app/util.py:4:4 community 3 of 3 (functions and classes): 2 functions and classes, cohesion 0.5 (1 of 2 edges inside); packages . 2; top members by degree: two 2, app/c.py 1 | ${F('util.py', 'two')} ${M('c.py')}`,
    ]);
    // centrality's tallies (the case above), plus the nodes alone.
    expect(got.skipped).toStrictEqual({
      CALLS: { external: 1, 'no-definition': 1, singleton: 6 },
      IMPORTS: { 'module-not-found': 1, singleton: 1 },
    });
  });
});
