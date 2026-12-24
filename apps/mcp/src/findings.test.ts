// graph_status's findings (sprint 93c, controller decision 304 Q5 and Q6; C-MCP I-34), per
// findings.ts's doc, over hand-built payloads. Rows come from size's long-parameter-list rule, whose
// message, location and order its doc gives (size.ts; graph.ts compareFindings: file, then start row
// and column). The frontier comes from the flow rules' CFG no-tier tally (types.ts SkippedTally: a
// METHOD with no CFG edge out of it). Freshness is the injected ctx's. Only unused-function reads the disk.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANALYZE_DEFAULTS, analyze } from '@cpg/engine';
import type { AnalyzeConfig, AskGit } from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FINDINGS_NOTE, FINDING_RULES, findingsOf } from './findings';
import type { FindingsArgs, FindingsContext, FindingsOutcome } from './findings';
import type { Freshness } from './paths';

type Node = GraphPayload['nodes'][number];

const fileNode = (path: string): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', revision_id: 'R', status: 'ready', version: 1 },
});
const method = (id: string, name: string, file: string, range: string, params: number): Node => ({
  id,
  type: 'METHOD',
  // analyze names a node by its top-level name (graph.ts displayName), as a real payload writes it.
  name,
  data: { name, file, range, params_count: params, revision_id: 'R', status: 'ready' },
});
const range = (startRow: number, startColumn: number, endRow: number, endColumn: number) => ({
  startRow,
  startColumn,
  endRow,
  endColumn,
});

// a.py holds a0 (4 params, line 1) and a1 (3 params, line 5) and ok (2 params, no finding); b/c.py
// and b/d.py one each; bc.py one, which a path of 'b' must not match.
const GRAPH: GraphPayload = {
  seq: 1,
  nodes: [
    fileNode('a.py'),
    fileNode('b/c.py'),
    fileNode('b/d.py'),
    fileNode('bc.py'),
    method('m:a1', 'a1', 'a.py', '5:4-9:0', 3),
    method('m:ok', 'ok', 'a.py', '3:0-4:0', 2),
    method('m:a0', 'a0', 'a.py', '1:0-3:0', 4),
    method('m:c', 'c', 'b/c.py', '2:0-3:0', 5),
    method('m:d', 'd', 'b/d.py', '1:0-2:0', 3),
    method('m:bc', 'bc', 'bc.py', '1:0-2:0', 3),
  ],
  edges: [],
};

const off = { enabled: false, severity: 'info' } as const;
const SIZE_ONLY: AnalyzeConfig = {
  rules: {
    'import-cycle': off,
    hub: { ...ANALYZE_DEFAULTS.rules.hub, enabled: false },
    'unresolved-import': off,
    size: {
      enabled: true,
      severity: 'warning',
      maxParams: 2,
      maxClassMembers: 100,
      maxModuleDeclarations: 100,
    },
    'unreachable-code': off,
    'constant-condition': off,
    'always-raises': off,
    centrality: { ...ANALYZE_DEFAULTS.rules.centrality, enabled: false },
    // G1b (BMO-216): community off too, as every rule here but size.
    community: { ...ANALYZE_DEFAULTS.rules.community, enabled: false },
    // ND-17 (U7): the dependency rules off too.
    'undeclared-dependency': off,
    'unused-dependency': off,
    // BMO-226 (U-b): duplicate-definition off too.
    'duplicate-definition': off,
    // Loop 13 decision 625: unused-function off too.
    'unused-function': { ...ANALYZE_DEFAULTS.rules['unused-function'], enabled: false },
    // Loop 14 decision 647: complexity off too.
    complexity: { ...ANALYZE_DEFAULTS.rules.complexity, enabled: false },
    // Loop 14 decision 651: cd-depth off too.
    'cd-depth': { ...ANALYZE_DEFAULTS.rules['cd-depth'], enabled: false },
  },
};
const WITH_FLOW: AnalyzeConfig = {
  rules: {
    ...SIZE_ONLY.rules,
    'unreachable-code': { enabled: true, severity: 'warning' },
    'always-raises': { enabled: true, severity: 'info' },
  },
};

const message = (name: string, n: number): string =>
  `long parameter list: ${name} has ${n} parameters (more than 2)`;
const row = (
  id: string,
  name: string,
  n: number,
  file: string,
  r: ReturnType<typeof range>,
  freshness: Freshness,
) => ({
  id: `size@${id}`,
  rule: 'size',
  severity: 'warning',
  message: message(name, n),
  file,
  range: r,
  node_ids: [id],
  freshness,
});
const DISK: Record<string, Freshness> = {
  'a.py': 'fresh',
  'b/c.py': 'changed',
  'b/d.py': 'fresh',
  'bc.py': 'fresh',
};
const A0 = row('m:a0', 'a0', 4, 'a.py', range(0, 0, 2, 0), 'fresh');
const A1 = row('m:a1', 'a1', 3, 'a.py', range(4, 4, 8, 0), 'fresh');
const C = row('m:c', 'c', 5, 'b/c.py', range(1, 0, 2, 0), 'changed');
const D = row('m:d', 'd', 3, 'b/d.py', range(0, 0, 1, 0), 'fresh');
const BC = row('m:bc', 'bc', 3, 'bc.py', range(0, 0, 1, 0), 'fresh');

function ctxOf(over: Partial<FindingsContext> = {}): { ctx: FindingsContext; asked: string[] } {
  const asked: string[] = [];
  const ctx: FindingsContext = {
    root: '/ws',
    ready: true,
    notReadyFiles: 0,
    freshness: (file) => {
      asked.push(file);
      return Promise.resolve(DISK[file] ?? 'absent');
    },
    ...over,
  };
  return { ctx, asked };
}
function answerOf(outcome: FindingsOutcome) {
  if (outcome.kind !== 'answer') throw new Error(`refused: ${outcome.message}`);
  return outcome;
}
const run = async (
  args: FindingsArgs,
  config: AnalyzeConfig = SIZE_ONLY,
  over: Partial<FindingsContext> = {},
) => answerOf(await findingsOf(GRAPH, config, args, ctxOf(over).ctx));

describe('findings: rows (steps 2 to 4)', () => {
  it("every finding of the workspace, in analyze's order, with its file's freshness asked once per file", async () => {
    const { ctx, asked } = ctxOf();
    const out = answerOf(await findingsOf(GRAPH, SIZE_ONLY, {}, ctx));
    expect(out.answer).toStrictEqual({
      path: null,
      rules: [...FINDING_RULES],
      rules_run: ['size'],
      complete: false,
      total: 5,
      offset: 0,
      rows: [A0, A1, C, D, BC],
      frontier: { total: 0, kinds: [] },
      note: FINDINGS_NOTE,
    });
    expect(asked).toStrictEqual(['a.py', 'b/c.py', 'b/d.py', 'bc.py']);
    expect(out.stale).toStrictEqual(['m:c']);
    expect(out).toMatchObject({ truncated: false, cursor: null });
  });

  it('a directory path keeps its files only, never a sibling sharing its prefix', async () => {
    expect((await run({ path: 'b' })).answer.rows).toStrictEqual([C, D]);
    expect((await run({ path: '/ws/b' })).answer).toMatchObject({ path: 'b', rows: [C, D] });
    expect((await run({ path: './b/' })).answer.path).toBe('b');
  });

  it('a file path keeps that file, and complete holds when nothing else is wrong', async () => {
    const out = await run({ path: 'a.py' });
    expect(out.answer).toMatchObject({ path: 'a.py', rows: [A0, A1], total: 2, complete: true });
    expect(out.stale).toStrictEqual([]);
  });

  it('a path outside the workspace is invalid-path', async () => {
    expect(await findingsOf(GRAPH, SIZE_ONLY, { path: '../x' }, ctxOf().ctx)).toStrictEqual({
      kind: 'refused',
      code: 'invalid-path',
      message: 'not a path inside the workspace: ../x',
    });
  });

  it('rules filters findings: chosen once each in rule order, rules_run the enabled ones', async () => {
    const both = await run({ rules: ['size', 'import-cycle', 'size'] });
    expect(both.answer).toMatchObject({
      rules: ['import-cycle', 'size'],
      rules_run: ['size'],
      total: 5,
    });
    const hub = await run({ rules: ['hub'] });
    expect(hub.answer).toMatchObject({ rules: ['hub'], rules_run: [], rows: [], total: 0 });
  });
});

// x.py: a MODULE declaring two METHODs (1 parameter each) and two module-level IMPORTs, the first
// with an unresolved IMPORTS edge, the second with none; two CALLs with no CALLS edge, whose reasons
// come in the payload as zeta, then alpha. So analyze's tallies hold several edge types and keys
// whose insertion order is not code-unit order, and its `skipped` is in its own RULES order.
const X: GraphPayload = {
  seq: 1,
  nodes: [
    fileNode('x.py'),
    {
      id: 'mod:x',
      type: 'MODULE',
      data: { name: 'x', file: 'x.py', range: '1:0-20:0', revision_id: 'R', status: 'ready' },
    },
    method('m:x1', 'x1', 'x.py', '2:0-3:0', 1),
    method('m:x2', 'x2', 'x.py', '4:0-5:0', 1),
    { id: 'i1', type: 'IMPORT', data: { file: 'x.py', range: '1:0-1:8', revision_id: 'R' } },
    { id: 'i2', type: 'IMPORT', data: { file: 'x.py', range: '1:9-1:17', revision_id: 'R' } },
    { id: 's:y', type: 'SYMBOL', data: { fqn: 'y' } },
    {
      id: 'c:z',
      type: 'CALL',
      data: { file: 'x.py', range: '3:4-3:9', resolution_reason: 'zeta', revision_id: 'R' },
    },
    {
      id: 'c:a',
      type: 'CALL',
      data: { file: 'x.py', range: '5:4-5:9', resolution_reason: 'alpha', revision_id: 'R' },
    },
  ],
  edges: [
    { source: 'mod:x', target: 'i1', type: 'DECLARES' },
    { source: 'mod:x', target: 'i2', type: 'DECLARES' },
    { source: 'mod:x', target: 'm:x1', type: 'DECLARES' },
    { source: 'mod:x', target: 'm:x2', type: 'DECLARES' },
    { source: 'i1', target: 's:y', type: 'IMPORTS', data: { status: 'unresolved' } },
    { source: 'c:z', target: 'm:x1', type: 'IN_SCOPE' },
    { source: 'c:a', target: 'm:x2', type: 'IN_SCOPE' },
  ],
};
const on = <T extends { readonly enabled: boolean }>(rule: T): T => ({ ...rule, enabled: true });
const ALL_ON: AnalyzeConfig = {
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'import-cycle': on(ANALYZE_DEFAULTS.rules['import-cycle']),
    hub: on(ANALYZE_DEFAULTS.rules.hub),
    'unresolved-import': on(ANALYZE_DEFAULTS.rules['unresolved-import']),
  },
};

describe('findings: frontier and complete (steps 5 and 6)', () => {
  it("the frontier lists each chosen rule's skipped counts in rule order, counted over the whole graph", async () => {
    // Six METHODs, none with a CFG edge out: each flow rule enabled skips all six.
    const out = await run({ path: 'a.py' }, WITH_FLOW);
    expect(out.answer.frontier).toStrictEqual({
      total: 12,
      kinds: [
        { rule: 'unreachable-code', edge: 'CFG', key: 'no-tier', count: 6 },
        { rule: 'always-raises', edge: 'CFG', key: 'no-tier', count: 6 },
      ],
    });
    expect(out.answer).toMatchObject({
      rules_run: ['size', 'unreachable-code', 'always-raises'],
      complete: false,
      rows: [A0, A1],
    });
    const only = await run({ rules: ['always-raises'] }, WITH_FLOW);
    expect(only.answer.frontier).toStrictEqual({
      total: 6,
      kinds: [{ rule: 'always-raises', edge: 'CFG', key: 'no-tier', count: 6 }],
    });
    expect(only.answer.rows).toStrictEqual([]);
  });

  it("the frontier is analyze's skipped tally flattened, on a config with every default rule", async () => {
    const result = analyze(GRAPH, ANALYZE_DEFAULTS);
    const expected = FINDING_RULES.flatMap((rule) => {
      const tally = result.skipped[rule];
      if (tally === undefined) return [];
      return Object.keys(tally)
        .toSorted()
        .flatMap((edge) => {
          const keys: Readonly<Record<string, number>> =
            Object.entries(tally).find(([name]) => name === edge)?.[1] ?? {};
          return Object.keys(keys)
            .toSorted()
            .map((key) => ({ rule, edge, key, count: keys[key] ?? 0 }));
        });
    });
    expect(expected.length).toBeGreaterThan(0);
    const out = await run({}, ANALYZE_DEFAULTS);
    expect(out.answer.frontier.kinds).toStrictEqual(expected);
  });

  it("rules_run and the frontier follow FINDING_RULES and code-unit order, never analyze's insertion order", async () => {
    const result = analyze(X, ALL_ON);
    const enabled = FINDING_RULES.filter((rule) => result.skipped[rule] !== undefined);
    // The fixture discriminates: analyze's own orders differ from the ones step 3 and 5 ask for.
    expect(Object.keys(result.skipped)).not.toStrictEqual(enabled);
    expect(Object.keys(result.skipped['hub']?.['CALLS'] ?? {})).toStrictEqual(['zeta', 'alpha']);
    expect(Object.keys(result.skipped['hub']?.['IMPORTS'] ?? {})).toStrictEqual([
      'unresolved',
      'no-edge',
    ]);
    const out = answerOf(await findingsOf(X, ALL_ON, {}, ctxOf().ctx));
    expect(out.answer.rules_run).toStrictEqual(enabled);
    expect(out.answer.frontier.kinds.filter((kind) => kind.rule === 'hub')).toStrictEqual([
      { rule: 'hub', edge: 'CALLS', key: 'alpha', count: 1 },
      { rule: 'hub', edge: 'CALLS', key: 'zeta', count: 1 },
      { rule: 'hub', edge: 'IMPORTS', key: 'no-edge', count: 1 },
      { rule: 'hub', edge: 'IMPORTS', key: 'unresolved', count: 1 },
    ]);
    const rulesInOrder = [...new Set(out.answer.frontier.kinds.map((kind) => kind.rule))];
    expect(rulesInOrder).toStrictEqual(
      enabled.filter((rule) => out.answer.frontier.kinds.some((kind) => kind.rule === rule)),
    );
    expect(rulesInOrder.indexOf('hub')).toBeLessThan(rulesInOrder.indexOf('unresolved-import'));
  });

  it('complete needs a ready graph with no not-ready code file', async () => {
    expect((await run({ path: 'a.py' }, SIZE_ONLY, { ready: false })).answer.complete).toBe(false);
    expect((await run({ path: 'a.py' }, SIZE_ONLY, { notReadyFiles: 1 })).answer.complete).toBe(
      false,
    );
  });
});

describe('findings: a finding over several nodes (step 4)', () => {
  it('its id joins every node id, and its stale node is the first of them', async () => {
    const big: AnalyzeConfig = {
      rules: { ...SIZE_ONLY.rules, size: { ...SIZE_ONLY.rules.size, maxModuleDeclarations: 1 } },
    };
    const out = answerOf(
      await findingsOf(X, big, {}, ctxOf({ freshness: () => Promise.resolve('changed') }).ctx),
    );
    expect(out.answer.rows).toStrictEqual([
      {
        id: 'size@mod:x,m:x1,m:x2',
        rule: 'size',
        severity: 'warning',
        message: 'large module: x.py has 2 declarations (more than 1)',
        file: 'x.py',
        range: range(0, 0, 19, 0),
        node_ids: ['mod:x', 'm:x1', 'm:x2'],
        freshness: 'changed',
      },
    ]);
    expect(out.stale).toStrictEqual(['mod:x']);
  });
});

describe('findings: paging (step 7)', () => {
  it('pages keep the whole answer’s total and complete, and stale names only the page’s rows', async () => {
    const first = await run({ limit: 2 });
    expect(first.answer).toMatchObject({ rows: [A0, A1], total: 5, offset: 0, complete: false });
    expect(first.stale).toStrictEqual([]);
    expect(first.truncated).toBe(true);
    const cursor = first.cursor ?? '';
    const second = await run({ limit: 2, cursor });
    expect(second.answer).toMatchObject({ rows: [C, D], total: 5, offset: 2 });
    expect(second.stale).toStrictEqual(['m:c']);
    const other = await findingsOf(GRAPH, SIZE_ONLY, { path: 'b', limit: 2, cursor }, ctxOf().ctx);
    expect(other).toMatchObject({ kind: 'refused', code: 'cursor-invalid' });
    const fewer = await findingsOf(
      GRAPH,
      SIZE_ONLY,
      { rules: ['size'], limit: 2, cursor },
      ctxOf().ctx,
    );
    expect(fewer).toMatchObject({ kind: 'refused', code: 'cursor-invalid' });
  });

  it('the default limit is 50', async () => {
    const many: GraphPayload = {
      seq: 1,
      nodes: [
        fileNode('m.py'),
        ...Array.from({ length: 51 }, (_, i) =>
          method(`m:${i}`, `f${i}`, 'm.py', `${i + 1}:0-${i + 1}:9`, 3),
        ),
      ],
      edges: [],
    };
    const out = answerOf(await findingsOf(many, SIZE_ONLY, {}, ctxOf().ctx));
    expect(out.answer.rows).toHaveLength(50);
    expect(out.answer.total).toBe(51);
    expect(out.truncated).toBe(true);
  });
});

// G1a (BMO-215; controller decision 355d Q2, Q5, Q8): centrality through findings. p.py imports q.py;
// p.py's f calls q.py's g, and a call in p.py with no IN_SCOPE edge calls g too (outside-function, the
// frontier; a module-level call is an edge from its MODULE since 2026-12-22, so this one has no scope).
// Both graphs are one edge between two nodes: networkx gives 0.350877 and 0.649123 (centrality.test.ts),
// written as centrality.ts's doc comment says. A path keeps only its file's rows, and their ranks are
// the workspace's (decision 355d Q8: filtered workspace lists).
const RANKED: GraphPayload = {
  seq: 1,
  nodes: [
    fileNode('p.py'),
    fileNode('q.py'),
    {
      id: 'mod:p',
      type: 'MODULE',
      data: { name: 'p', file: 'p.py', range: '1:0-20:0', revision_id: 'R', status: 'ready' },
    },
    {
      id: 'mod:q',
      type: 'MODULE',
      data: { name: 'q', file: 'q.py', range: '1:0-20:0', revision_id: 'R', status: 'ready' },
    },
    method('m:f', 'f', 'p.py', '3:0-4:0', 0),
    method('m:g', 'g', 'q.py', '2:0-3:0', 0),
    { id: 'i:p', type: 'IMPORT', data: { file: 'p.py', range: '1:0-1:15', revision_id: 'R' } },
    { id: 's:g', type: 'SYMBOL', data: { fqn: 'q.g' } },
    { id: 'c:f', type: 'CALL', data: { file: 'p.py', range: '4:4-4:7', revision_id: 'R' } },
    { id: 'c:top', type: 'CALL', data: { file: 'p.py', range: '6:0-6:3', revision_id: 'R' } },
  ],
  edges: [
    { source: 'mod:p', target: 'i:p', type: 'DECLARES' },
    { source: 'mod:p', target: 'm:f', type: 'DECLARES' },
    { source: 'mod:q', target: 'm:g', type: 'DECLARES' },
    { source: 'm:g', target: 's:g', type: 'DEFINES' },
    { source: 'i:p', target: 's:g', type: 'IMPORTS', data: { status: 'resolved' } },
    { source: 'c:f', target: 'm:f', type: 'IN_SCOPE' },
    { source: 'c:f', target: 's:g', type: 'CALLS', data: { status: 'resolved' } },
    { source: 'c:top', target: 's:g', type: 'CALLS', data: { status: 'resolved' } },
  ],
};
const rankedRow = (id: string, file: string, r: ReturnType<typeof range>, text: string) => ({
  id: `centrality@${id}`,
  rule: 'centrality',
  severity: 'info',
  message: text,
  file,
  range: r,
  node_ids: [id],
  freshness: 'fresh',
});
const P_MODULE = rankedRow(
  'mod:p',
  'p.py',
  range(0, 0, 19, 0),
  'module p.py: pagerank 0.350877 (#2), betweenness 0, in-degree 0, out-degree 1 (#1) (2 modules)',
);
const F_ROW = rankedRow(
  'm:f',
  'p.py',
  range(2, 0, 3, 0),
  'function f: pagerank 0.350877 (#2), betweenness 0, in-degree 0, out-degree 1 (#1) (2 functions and classes); no unresolved call names it; its only call is resolved',
);
const Q_MODULE = rankedRow(
  'mod:q',
  'q.py',
  range(0, 0, 19, 0),
  'module q.py: pagerank 0.649123 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (2 modules)',
);
const G_ROW = rankedRow(
  'm:g',
  'q.py',
  range(1, 0, 2, 0),
  'function g: pagerank 0.649123 (#1), betweenness 0, in-degree 1 (#1), out-degree 0 (2 functions and classes); no unresolved call names it; it makes no call',
);

const COVERAGE_SUFFIX =
  /; (?:calls in functions|calls|functions): (?:none|\d+ of \d+ (?:resolved \([\d.]+\), \d+ external \([\d.]+\)|with a statement tier \([\d.]+\)))$/;

type Answer = Extract<FindingsOutcome, { readonly kind: 'answer' }>['answer'];
type Row = Answer['rows'][number];

function stripRowCoverage(
  entry: Row & { readonly coverage?: unknown; readonly confidence?: unknown },
): Omit<Row, 'coverage' | 'confidence'> {
  const { coverage: _coverage, confidence: _confidence, ...rest } = entry;
  return { ...rest, message: rest.message.replace(COVERAGE_SUFFIX, '') };
}

function readCoverage(entry: Row & { readonly coverage?: unknown }): unknown {
  return entry.coverage;
}

describe('findings: centrality (G1a)', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };

  it('rules ["centrality"] alone: its rows, and its frontier names the call outside any function', async () => {
    const out = answerOf(
      await findingsOf(RANKED, ANALYZE_DEFAULTS, { rules: ['centrality'] }, ctxOf(fresh).ctx),
    );
    expect({ ...out.answer, rows: out.answer.rows.map(stripRowCoverage) }).toStrictEqual({
      path: null,
      rules: ['centrality'],
      rules_run: ['centrality'],
      complete: false,
      total: 4,
      offset: 0,
      rows: [P_MODULE, F_ROW, Q_MODULE, G_ROW],
      frontier: {
        total: 1,
        kinds: [{ rule: 'centrality', edge: 'CALLS', key: 'outside-function', count: 1 }],
      },
      note: FINDINGS_NOTE,
    });
  });

  it("a path keeps its file's rows with the workspace's ranks, and the frontier of the whole graph", async () => {
    const out = answerOf(
      await findingsOf(
        RANKED,
        ANALYZE_DEFAULTS,
        { path: 'p.py', rules: ['centrality'] },
        ctxOf(fresh).ctx,
      ),
    );
    // p.py's rows keep #2: ranked within the path they would be #1 (review r2).
    expect({ ...out.answer, rows: out.answer.rows.map(stripRowCoverage) }).toMatchObject({
      path: 'p.py',
      total: 2,
      rows: [P_MODULE, F_ROW],
      frontier: { total: 1 },
      complete: false,
    });
  });
});

// Loop 13 decisions 596 and 603: g is also used as a value, by f (beside its call: still one edge) and by
// q.py's module (since 2026-12-22 the edge q.py -> g: q.py's MODULE moves the values, but is not listed),
// and one place may be either f or g (ambiguous: since 2026-12-22 an edge to each, so q.py -> f too; hub
// still counts it once). networkx's PageRank (0.85, 1e-12) over f -> g, q -> g, q -> f gives f 0.281551
// and g 0.520869.
const useEdge = (source: string, to: string, line: number, status: string) => ({
  source,
  target: to,
  type: 'REFERENCES',
  data: { status, line, column: 2 },
});

describe('findings: a function used as a value (sprint 13O-b)', () => {
  const USED: GraphPayload = {
    ...RANKED,
    nodes: [...RANKED.nodes, { id: 's:f', type: 'SYMBOL', data: { fqn: 'p.f' } }],
    edges: [
      ...RANKED.edges,
      { source: 'm:f', target: 's:f', type: 'DEFINES' },
      useEdge('m:f', 's:g', 4, 'resolved'),
      useEdge('mod:q', 's:g', 9, 'resolved'),
      useEdge('mod:q', 's:f', 11, 'ambiguous'),
      useEdge('mod:q', 's:g', 11, 'ambiguous'),
    ],
  };
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };

  it('the frontier names the uses a rule left out, each once', async () => {
    const out = answerOf(
      await findingsOf(USED, ANALYZE_DEFAULTS, { rules: ['centrality', 'hub'] }, ctxOf(fresh).ctx),
    );
    expect(out.answer.rows.map(stripRowCoverage)).toEqual([
      P_MODULE,
      {
        ...F_ROW,
        message:
          'function f: pagerank 0.281551 (#2), betweenness 0, in-degree 1 (#2), out-degree 1 (#1) (2 functions and classes); no unresolved call names it; its only call is resolved; 1 of its in-degree rest only on calls or uses with several possible targets',
      },
      Q_MODULE,
      {
        ...G_ROW,
        message:
          'function g: pagerank 0.520869 (#1), betweenness 0, in-degree 2 (#1), out-degree 0 (2 functions and classes); no unresolved call names it; it makes no call',
      },
    ]);
    expect(out.answer.complete).toBe(false);
    expect(out.answer.frontier).toStrictEqual({
      total: 3,
      kinds: [
        { rule: 'hub', edge: 'REFERENCES', key: 'ambiguous', count: 1 },
        { rule: 'centrality', edge: 'CALLS', key: 'outside-function', count: 1 },
        { rule: 'centrality', edge: 'REFERENCES', key: 'ambiguous', count: 1 },
      ],
    });
  });
});

// G1b (BMO-216; controller decision 355f): community through findings, on RANKED. Each graph is one
// pair (p.py -> q.py, f -> g), so each is one community of 2, cohesion 1, both members at degree 1,
// anchored at its first member (mod:p, m:f), both in p.py; no manifest, so the package is `.`. The
// call outside any function is the frontier, as centrality's. Values: community.ts's doc comment by
// node_modules/.ctl/g1b-red-expect.py (check_hand_built, RANKED).
const groupedRow = (ids: readonly string[], r: ReturnType<typeof range>, text: string) => ({
  id: `community@${ids.join(',')}`,
  rule: 'community',
  severity: 'info',
  message: text,
  file: 'p.py',
  range: r,
  node_ids: ids,
  freshness: 'fresh',
});
const P_COMMUNITY = groupedRow(
  ['mod:p', 'mod:q'],
  range(0, 0, 19, 0),
  'community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: p.py 1, q.py 1',
);
const F_COMMUNITY = groupedRow(
  ['m:f', 'm:g'],
  range(2, 0, 3, 0),
  'community 1 of 1 (functions and classes): 2 functions and classes, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: f 1, g 1',
);

describe('findings: community (G1b)', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };

  it('is a finding rule, and the note says what cohesion is', () => {
    expect(FINDING_RULES).toContain('community');
    expect(FINDINGS_NOTE).toContain(
      "A community's cohesion is the share of the edges touching it that stay inside it.",
    );
  });

  it('rules ["community"] alone: a row per community, and the frontier names the call outside any function', async () => {
    const out = answerOf(
      await findingsOf(RANKED, ANALYZE_DEFAULTS, { rules: ['community'] }, ctxOf(fresh).ctx),
    );
    expect({ ...out.answer, rows: out.answer.rows.map(stripRowCoverage) }).toStrictEqual({
      path: null,
      rules: ['community'],
      rules_run: ['community'],
      complete: false,
      total: 2,
      offset: 0,
      rows: [P_COMMUNITY, F_COMMUNITY],
      frontier: {
        total: 1,
        kinds: [{ rule: 'community', edge: 'CALLS', key: 'outside-function', count: 1 }],
      },
      note: FINDINGS_NOTE,
    });
  });

  it('a path keeps the rows anchored in it, and the frontier of the whole graph', async () => {
    const out = answerOf(
      await findingsOf(
        RANKED,
        ANALYZE_DEFAULTS,
        { path: 'q.py', rules: ['community'] },
        ctxOf(fresh).ctx,
      ),
    );
    // Both communities hold a q.py member, but each row sits at its anchor, in p.py.
    expect(out.answer).toMatchObject({
      path: 'q.py',
      total: 0,
      rows: [],
      frontier: { total: 1 },
      complete: false,
    });
  });

  it('functions false: the module communities only, no CALLS tally, so nothing in the frontier', async () => {
    const modulesOnly: AnalyzeConfig = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        community: { ...ANALYZE_DEFAULTS.rules.community, functions: false },
      },
    };
    const out = answerOf(
      await findingsOf(RANKED, modulesOnly, { rules: ['community'] }, ctxOf(fresh).ctx),
    );
    expect(out.answer).toMatchObject({
      rules_run: ['community'],
      complete: true,
      total: 1,
      rows: [P_COMMUNITY],
      frontier: { total: 0, kinds: [] },
    });
  });
});

// BMO-224 (decisions 372, 376, 392): row coverage, bodiless omitted from frontier, and FINDINGS_NOTE.
const p1Node = (id: string, type: string, name: string, file: string, at: string): Node => ({
  id,
  type,
  name,
  data: { file, range: at, revision_id: 'R', status: 'ready' },
});
const p1Call = (id: string, line: number, reason?: string): Node => ({
  id,
  type: 'CALL',
  data: {
    file: 'a.py',
    range: `${String(line)}:0-${String(line)}:10`,
    revision_id: 'R',
    ...(reason === undefined ? {} : { resolution_reason: reason }),
  },
});
const p1Edge = (
  source: string,
  type: string,
  target: string,
  status?: string,
): GraphPayload['edges'][number] =>
  status === undefined ? { source, target, type } : { source, target, type, data: { status } };

const P1_PAYLOAD: GraphPayload = {
  seq: 1,
  nodes: [
    fileNode('a.py'),
    fileNode('b.py'),
    p1Node('M:a.py', 'MODULE', 'a.py', 'a.py', '1:0-300:0'),
    p1Node('M:b.py', 'MODULE', 'b.py', 'b.py', '1:0-300:0'),
    method('a.py#f', 'f', 'a.py', '1:0-2:0', 0),
    method('a.py#g', 'g', 'a.py', '3:0-4:0', 0),
    method('a.py#h', 'h', 'a.py', '5:0-6:0', 0),
    p1Node('a.py#K', 'TYPE_DECL', 'K', 'a.py', '7:0-12:0'),
    p1Node('a.py#v', 'MEMBER', 'v', 'a.py', '9:0-14:0'),
    { id: 'imp:b', type: 'IMPORT', data: { file: 'b.py', range: '1:0-1:15', revision_id: 'R' } },
    ...(['c1', 'c2', 'c3', 'c4', 'c6', 'c7', 'c8', 'c9'] as const).map((id, i) =>
      p1Call(id, 10 + i),
    ),
    p1Call('c5', 20, 'receiver-unknown'),
  ],
  edges: [
    p1Edge('M:a.py', 'DEFINES', 'S:a.py'),
    p1Edge('M:b.py', 'DEFINES', 'S:b.py'),
    p1Edge('M:b.py', 'DECLARES', 'imp:b'),
    p1Edge('imp:b', 'IMPORTS', 'S:a.py', 'resolved'),
    ...(['a.py#f', 'a.py#g', 'a.py#h', 'a.py#K', 'a.py#v'] as const).map((id) =>
      p1Edge(id, 'DEFINES', `S:${id}`),
    ),
    p1Edge('c1', 'IN_SCOPE', 'a.py#f'),
    p1Edge('c1', 'CALLS', 'S:a.py#g', 'resolved'),
    p1Edge('c2', 'IN_SCOPE', 'a.py#f'),
    p1Edge('c2', 'CALLS', 'S:a.py#h', 'resolved'),
    p1Edge('c2', 'CALLS', 'S:a.py#g', 'resolved'),
    p1Edge('c3', 'IN_SCOPE', 'a.py#g'),
    p1Edge('c3', 'CALLS', 'S:os', 'external'),
    p1Edge('c4', 'IN_SCOPE', 'a.py#g'),
    p1Edge('c4', 'CALLS', 'S:x', 'unresolved'),
    p1Edge('c5', 'IN_SCOPE', 'a.py#h'),
    p1Edge('c6', 'IN_SCOPE', 'M:a.py'),
    p1Edge('c6', 'CALLS', 'S:a.py#f', 'resolved'),
    p1Edge('c7', 'IN_SCOPE', 'a.py#h'),
    p1Edge('c7', 'CALLS', 'S:a.py#v', 'resolved'),
    p1Edge('c8', 'IN_SCOPE', 'a.py#h'),
    p1Edge('c8', 'CALLS', 'S:a.py#K', 'resolved'),
    p1Edge('c8', 'CALLS', 'S:y', 'external'),
    p1Edge('c9', 'IN_SCOPE', 'a.py#g'),
    p1Edge('c9', 'CALLS', 'S:gone:a.py#zz', 'resolved'),
  ],
};

const bodilessMethod = (id: string, name: string, line: number): Node => ({
  id,
  type: 'METHOD',
  name,
  data: {
    name,
    file: 't.ts',
    range: `${String(line)}:0-${String(line)}:20`,
    params_count: 0,
    revision_id: 'R',
    status: 'ready',
    bodiless: true,
  },
});

const BODILESS_ONLY: GraphPayload = {
  seq: 1,
  nodes: [
    {
      id: 'file:t.ts',
      type: 'FILE',
      data: { path: 't.ts', language: 'typescript', revision_id: 'R', status: 'ready', version: 1 },
    },
    bodilessMethod('file:t.ts:METHOD:I.m', 'm', 1),
    bodilessMethod('file:t.ts:METHOD:A.n', 'n', 2),
  ],
  edges: [],
};

const FLOW_RULES = ['unreachable-code', 'constant-condition', 'always-raises'] as const;

describe('findings: coverage, bodiless frontier and note (BMO-224)', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };

  // catches: the MCP row mapping dropping coverage
  it('MCP findings rows carry coverage', async () => {
    const out = answerOf(
      await findingsOf(P1_PAYLOAD, ANALYZE_DEFAULTS, { rules: ['centrality'] }, ctxOf(fresh).ctx),
    );
    const fnRows = out.answer.rows.filter((r) => r.message.includes('(4 functions and classes)'));
    const modRows = out.answer.rows.filter((r) => r.message.includes('(2 modules)'));
    expect(fnRows).toHaveLength(4);
    expect(modRows).toHaveLength(2);
    const cov = { seen: 3, total: 8, unit: 'calls in functions' };
    expect(fnRows.map(readCoverage)).toStrictEqual([cov, cov, cov, cov]);
    expect(modRows.map((r) => 'coverage' in r)).toStrictEqual([false, false]);
  });

  // Loop 14 decision 657. catches: the MCP row mapping dropping confidence, or giving a module row one.
  // f calls g and h (c1, c2); g's c4 and h's c5 have no answer, of three calls each; K is a class. Here c4 writes
  // the name g, which the workspace has; c5 writes none (decision 658).
  it('MCP findings rows carry confidence', async () => {
    const payload: GraphPayload = {
      ...P1_PAYLOAD,
      nodes: P1_PAYLOAD.nodes.map((n) =>
        n.id === 'c4' ? { ...n, data: { ...n.data, callee_name: 'x.g' } } : n,
      ),
    };
    const out = answerOf(
      await findingsOf(payload, ANALYZE_DEFAULTS, { rules: ['centrality'] }, ctxOf(fresh).ctx),
    );
    const fnRows = out.answer.rows.filter((r) => r.message.includes('(4 functions and classes)'));
    expect(fnRows.map((r) => [r.node_ids[0], r.confidence?.low])).toStrictEqual([
      ['a.py#f', []],
      ['a.py#g', ['calls']],
      ['a.py#h', []],
      ['a.py#K', []],
    ]);
    expect(fnRows[0]?.confidence).toStrictEqual({
      low: [],
      callers: {
        known: 1,
        more: 0,
        named: 0,
        candidates: 0,
        ambiguous: 0,
        resolved: 0,
        reach: 0,
      },
      calls: { total: 2, unresolved: 0, ambiguous: 0, known: 2, more: 0 },
      file: { total: 9, unresolved: 2, ambiguous: 0 },
      possible: { in: 0, out: 0 },
    });
    const modRows = out.answer.rows.filter((r) => r.message.includes('(2 modules)'));
    expect(modRows.map((r) => 'confidence' in r)).toStrictEqual([false, false]);
  });

  // Loop 14 decision 657. catches: the key left out of the frontier as a policy key is
  it('a function that its name could carry over the cut keeps the answer incomplete', async () => {
    const payload: GraphPayload = {
      seq: 1,
      nodes: [
        fileNode('a.py'),
        p1Node('M:a.py', 'MODULE', 'a.py', 'a.py', '1:0-300:0'),
        method('a.py#f', 'f', 'a.py', '1:0-2:0', 0),
        { ...p1Call('c1', 10), data: { ...p1Call('c1', 10).data, callee_name: 'x.f' } },
      ],
      edges: [p1Edge('M:a.py', 'DECLARES', 'a.py#f'), p1Edge('c1', 'IN_SCOPE', 'M:a.py')],
    };
    const config = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        hub: { ...ANALYZE_DEFAULTS.rules.hub, minCount: 1 },
      },
    };
    const { answer } = answerOf(
      await findingsOf(payload, config, { rules: ['hub'] }, ctxOf(fresh).ctx),
    );
    expect(answer.rows).toStrictEqual([]);
    expect(answer.frontier).toStrictEqual({
      total: 2,
      kinds: [
        { rule: 'hub', edge: 'CALLS', key: 'no-edge', count: 1 },
        { rule: 'hub', edge: 'METHOD', key: 'name-candidates-over-cut', count: 1 },
      ],
    });
    expect(answer.complete).toBe(false);
  });

  // catches: no-body in the frontier; no-tier dropped together with it
  it('a signature does not make an answer incomplete', async () => {
    const clean = answerOf(
      await findingsOf(BODILESS_ONLY, ANALYZE_DEFAULTS, { rules: FLOW_RULES }, ctxOf(fresh).ctx),
    );
    expect(clean.answer.frontier).toStrictEqual({ total: 0, kinds: [] });
    expect(clean.answer.complete).toBe(true);

    const withNoTier: GraphPayload = {
      ...BODILESS_ONLY,
      nodes: [
        ...BODILESS_ONLY.nodes,
        method('file:t.ts:METHOD:outer.inc', 'inc', 't.ts', '3:0-3:30', 0),
      ],
    };
    const incomplete = answerOf(
      await findingsOf(withNoTier, ANALYZE_DEFAULTS, { rules: FLOW_RULES }, ctxOf(fresh).ctx),
    );
    expect(incomplete.answer.frontier).toStrictEqual({
      total: 3,
      kinds: [
        { rule: 'unreachable-code', edge: 'CFG', key: 'no-tier', count: 1 },
        { rule: 'constant-condition', edge: 'CFG', key: 'no-tier', count: 1 },
        { rule: 'always-raises', edge: 'CFG', key: 'no-tier', count: 1 },
      ],
    });
    expect(incomplete.answer.complete).toBe(false);
  });

  // Loop 13 decision 587: always-raises leaves a labelled stub out by policy, as the two keys above.
  it('a labelled stub does not make an answer incomplete', async () => {
    const stub = method('file:t.ts:METHOD:seat', 'seat', 't.ts', '3:0-3:30', 0);
    const payload: GraphPayload = {
      seq: 1,
      nodes: [
        ...BODILESS_ONLY.nodes,
        { ...stub, data: { ...stub.data, seat_stub: true } },
        { id: 'throw', type: 'CONTROL_STRUCTURE', data: { file: 't.ts', range: '3:20-3:29' } },
        { id: 'exit', type: 'METHOD_RETURN', data: { file: 't.ts' } },
      ],
      edges: [
        { source: stub.id, target: 'throw', type: 'CONTAINS' },
        { source: stub.id, target: 'exit', type: 'CONTAINS' },
        { source: stub.id, target: 'throw', type: 'CFG', data: { kind: 'next' } },
        { source: 'throw', target: 'exit', type: 'CFG', data: { kind: 'exception' } },
      ],
    };
    expect(analyze(payload, ANALYZE_DEFAULTS).skipped['always-raises']).toStrictEqual({
      CFG: { 'no-body': 2, 'seat-stub': 1 },
    });
    const { answer } = answerOf(
      await findingsOf(payload, ANALYZE_DEFAULTS, { rules: FLOW_RULES }, ctxOf(fresh).ctx),
    );
    expect([answer.total, answer.frontier, answer.complete]).toStrictEqual([
      0,
      { total: 0, kinds: [] },
      true,
    ]);
  });

  // catches: the stale note (C1); the new keys unexplained
  // Decision 402 (BMO-202): was "such as a Python function nested in another function's body or any JavaScript function".
  // Decision 426 (BMO-236): amended to name METHOD lambda beside python-dunder (decision 425).
  // Loop 13 decision 587: amended to name CFG seat-stub.
  // Loop 13 decision 625: amended to say which METHOD keys of unused-function are in the frontier.
  // Loop 14 decision 647: amended to say which METHOD keys of complexity are out of it.
  // Loop 14 decision 651: and which keys of cd-depth.
  // Loop 14 decision 657: amended to name hub's METHOD key and to say what a row's confidence is.
  // Loop 14 decision 655: amended to say which `exported-` keys are in the frontier.
  // Loop 13 decision 589: was "such as any JavaScript function or a function whose body is damaged".
  it('the findings note', () => {
    expect(FINDINGS_NOTE).toBe(
      "These are cpg analyze's findings for the workspace's config, computed on the graph as it is. The frontier is what the rules skipped because the graph gave them no usable edge or no statement tier (CFG no-tier: a function with a body but no statement tier, such as one whose body is damaged or holds a using declaration) or could not say whether a function with no caller is used (METHOD name-read, name-read-elsewhere, outside-base and unread-file, and for an exported function exported-name-read, exported-name-read-elsewhere, exported-module-taken, exported-unread-file and exported-no-manifest: code writes its name or takes its whole module, code the graph does not hold may call it, or no manifest says who may import it) or what decides whether a line runs (CFG finally-label: a break or continue to a label goes to a finally; CFG unlocated: a line has no readable range) or whether hub leaves a function out of its fan-in rows that belongs there (METHOD name-candidates-over-cut: with every call that could reach it, an unresolved one that writes its name or one with several possible targets, it would pass the last row): it is counted over the whole graph, whatever path filters the rows. A signature with no body (CFG no-body: an overload, interface or abstract member) has nothing to analyse and is not in the frontier, and neither is a Python dunder method that duplicate-definition leaves out by design (METHOD python-dunder), nor a callback, IIFE or returned function it leaves out because its name says where it sits, not what it is (METHOD lambda), nor a stub that always-raises leaves out because its one statement throws an error labelled SEAT: (CFG seat-stub), nor a function that unused-function never judges because any code that holds it, or its object, may call it (METHOD exported, public-member, object-member, constructor, accessor and decorated), nor an exported function that it leaves out because an import, a test, a decorator or a framework takes it, a package offers it to others, or nothing loads its whole file (METHOD exported-imported, exported-test-only, exported-decorated, exported-framework-file, exported-package-api, exported-package-entry and exported-module-not-loaded), nor a function too complex for complexity's floor that it leaves out because it lists the highest first and stops at its top, or because it is in a bundle or in a directory of other people's code (METHOD below-top, bundled and vendored), nor a function with a line cd-depth would name that it leaves out for the same reasons or because it is above complexity's floor (METHOD complex), nor one with an endless loop, whose lines have no conditions to count (CFG endless-loop). complete is true only on a ready graph with no not-ready code file, an empty frontier and every listed file fresh on disk. A community's cohesion is the share of the edges touching it that stay inside it. Hub's method fan-in, centrality and community count a function read as a value (passed, stored, returned or rendered) as depended on by the code that reads it; a read the resolver could not link is in no row and not in the frontier. A row's coverage is how much of the code its rule could see, seen of total in its unit: calls in functions for centrality and community, calls for hub, functions with a statement tier for the flow rules. A row's confidence is what the calls around that one function or class leave open: callers, how many more could call it (more) by the unresolved calls that write its name (named) and could reach it (candidates), and how many of the resolved calls of that name do (reach of resolved); calls, how many of its own calls are unresolved or have several possible targets (ambiguous), how many callees it is known to have (known) and how many names those calls write that a function, class or field of the workspace has (more); file, the unresolved and ambiguous calls of its file. A number is listed in low, and a count written at least, when known is less than analyze.rules.hub.min_resolved or analyze.rules.centrality.min_resolved of known and more together. A candidate is a match of names, never an edge.",
    );
  });
});

// BMO-226 U-b (decisions 373, 400, 401): duplicate-definition through findings, and METHOD
// python-dunder left out of the frontier and complete.
const dupMethod = (
  id: string,
  name: string,
  file: string,
  at: string,
  bodyHash: string,
  params = 1,
): Node => ({
  id,
  type: 'METHOD',
  name,
  data: {
    name,
    file,
    range: at,
    body_hash: bodyHash,
    params_count: params,
    revision_id: 'R',
    status: 'ready',
  },
});

const DUP_AND_SIZE: GraphPayload = {
  seq: 1,
  nodes: [
    {
      id: 'file:a.ts',
      type: 'FILE',
      data: { path: 'a.ts', language: 'typescript', revision_id: 'R', status: 'ready', version: 1 },
    },
    {
      id: 'file:b.ts',
      type: 'FILE',
      data: { path: 'b.ts', language: 'typescript', revision_id: 'R', status: 'ready', version: 1 },
    },
    dupMethod('m:wide', 'wide', 'a.ts', '1:0-2:0', 'h:wide', 8),
    dupMethod('m:ca', 'clamp', 'a.ts', '3:0-5:1', 'h:clamp'),
    dupMethod('m:cb', 'clamp', 'b.ts', '1:0-3:1', 'h:clamp'),
  ],
  edges: [],
};

const DUNDER_ONLY: GraphPayload = {
  seq: 1,
  nodes: [
    fileNode('pkg/a.py'),
    fileNode('pkg/b.py'),
    dupMethod('m:da', '__aenter__', 'pkg/a.py', '2:4-3:19', 'h:aenter'),
    dupMethod('m:db', '__aenter__', 'pkg/b.py', '2:4-3:19', 'h:aenter'),
  ],
  edges: [],
};

// Two TypeScript callbacks `map()` (kind lambda, inline, as the extractor writes them) with one body.
const lambdaMethod = (id: string, file: string, at: string): Node => {
  const base = dupMethod(id, 'map()', file, at, 'h:map');
  return { ...base, data: { ...base.data, kind: 'lambda', inline: true } };
};
const tsFile = (path: string): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'typescript', revision_id: 'R', status: 'ready', version: 1 },
});
const LAMBDA_ONLY: GraphPayload = {
  seq: 1,
  nodes: [
    tsFile('src/a.ts'),
    tsFile('src/b.ts'),
    lambdaMethod('m:la', 'src/a.ts', '2:19-2:30'),
    lambdaMethod('m:lb', 'src/b.ts', '2:19-2:30'),
  ],
  edges: [],
};

describe('findings: duplicate-definition (BMO-226)', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };

  // Loop 13 decision 625, loop 14 decisions 647 and 651: was the last; unused-function, complexity and
  // cd-depth follow it.
  it('FINDING_RULES has duplicate-definition fourth from the end', () => {
    expect(FINDING_RULES.at(-4)).toBe('duplicate-definition');
  });

  it('rules ["duplicate-definition"] returns only its findings', async () => {
    const out = answerOf(
      await findingsOf(
        DUP_AND_SIZE,
        ANALYZE_DEFAULTS,
        { rules: ['duplicate-definition'] },
        ctxOf(fresh).ctx,
      ),
    );
    expect(out.answer).toStrictEqual({
      path: null,
      rules: ['duplicate-definition'],
      rules_run: ['duplicate-definition'],
      complete: true,
      total: 1,
      offset: 0,
      rows: [
        {
          id: 'duplicate-definition@m:ca,m:cb',
          rule: 'duplicate-definition',
          severity: 'info',
          message: 'duplicate definition: clamp has the same body in 2 places: a.ts:3, b.ts:1',
          file: 'a.ts',
          range: range(2, 0, 4, 1),
          node_ids: ['m:ca', 'm:cb'],
          freshness: 'fresh',
        },
      ],
      frontier: { total: 0, kinds: [] },
      note: FINDINGS_NOTE,
    });
  });

  // Decision 401: METHOD python-dunder is omitted from the frontier and never makes complete false,
  // while real skips (e.g. CFG no-tier) stay in the frontier.
  it('METHOD python-dunder is left out of the frontier and does not make complete false', async () => {
    expect(analyze(DUNDER_ONLY, ANALYZE_DEFAULTS).skipped['duplicate-definition']).toStrictEqual({
      METHOD: { 'python-dunder': 2 },
    });
    const clean = answerOf(
      await findingsOf(
        DUNDER_ONLY,
        ANALYZE_DEFAULTS,
        { rules: ['duplicate-definition'] },
        ctxOf(fresh).ctx,
      ),
    );
    expect(clean.answer).toStrictEqual({
      path: null,
      rules: ['duplicate-definition'],
      rules_run: ['duplicate-definition'],
      complete: true,
      total: 0,
      offset: 0,
      rows: [],
      frontier: { total: 0, kinds: [] },
      note: FINDINGS_NOTE,
    });

    const withFlow = answerOf(
      await findingsOf(
        DUNDER_ONLY,
        ANALYZE_DEFAULTS,
        { rules: ['unreachable-code', 'duplicate-definition'] },
        ctxOf(fresh).ctx,
      ),
    );
    expect(withFlow.answer.frontier).toStrictEqual({
      total: 2,
      kinds: [{ rule: 'unreachable-code', edge: 'CFG', key: 'no-tier', count: 2 }],
    });
    expect(withFlow.answer.complete).toBe(false);
  });

  // Decision 425 (C-MCP I-34 as amended): duplicate-definition's METHOD lambda (decision 422: a
  // callback, an IIFE or a returned function, left out by design) is not in the frontier and never
  // makes complete false; a non-exempt skip (CFG no-tier) still does.
  it('METHOD lambda is left out of the frontier and does not make complete false (decision 425)', async () => {
    expect(analyze(LAMBDA_ONLY, ANALYZE_DEFAULTS).skipped['duplicate-definition']).toStrictEqual({
      METHOD: { lambda: 2 },
    });
    const clean = answerOf(
      await findingsOf(
        LAMBDA_ONLY,
        ANALYZE_DEFAULTS,
        { rules: ['duplicate-definition'] },
        ctxOf(fresh).ctx,
      ),
    );
    expect(clean.answer).toStrictEqual({
      path: null,
      rules: ['duplicate-definition'],
      rules_run: ['duplicate-definition'],
      complete: true,
      total: 0,
      offset: 0,
      rows: [],
      frontier: { total: 0, kinds: [] },
      note: FINDINGS_NOTE,
    });

    const withFlow = answerOf(
      await findingsOf(
        LAMBDA_ONLY,
        ANALYZE_DEFAULTS,
        { rules: ['unreachable-code', 'duplicate-definition'] },
        ctxOf(fresh).ctx,
      ),
    );
    expect(withFlow.answer.frontier).toStrictEqual({
      total: 2,
      kinds: [{ rule: 'unreachable-code', edge: 'CFG', key: 'no-tier', count: 2 }],
    });
    expect(withFlow.answer.complete).toBe(false);
  });
});

/** A METHOD with a cognitive complexity of `score`, or with no number. */
const scored = (id: string, file: string, line: number, score: number | null): Node => {
  const base = dupMethod(id, id, file, `${String(line)}:0-${String(line + 3)}:1`, `h:${id}`);
  if (score === null) return base;
  const numbers = {
    cognitive_complexity: score,
    cyclomatic_complexity: 12,
    max_nesting_depth: 3,
  };
  return { ...base, data: { ...base.data, ...numbers } };
};

// Loop 14 decision 647: complexity's METHOD keys are the functions it leaves out of its list by its settings
// or by their place: the graph has their numbers, so they are not in the frontier. A METHOD with no number is.
describe('findings: complexity', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };
  const ask = async (methods: readonly Node[], path?: string) => {
    const files = [...new Set(methods.map((m) => String(m.data?.['file'])))].map(tsFile);
    const config: AnalyzeConfig = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        complexity: { ...ANALYZE_DEFAULTS.rules.complexity, top: 1 },
      },
    };
    const payload = { seq: 1, nodes: [...files, ...methods], edges: [] };
    const args = { rules: ['complexity' as const], ...(path === undefined ? {} : { path }) };
    return answerOf(await findingsOf(payload, config, args, ctxOf(fresh).ctx)).answer;
  };
  const LEFT_OUT = [
    scored('hard', 'src/a.ts', 1, 30),
    scored('next', 'src/a.ts', 10, 20),
    scored('theirs', 'vendor/b.ts', 1, 40),
    ...Array.from({ length: 20 }, (_, k) => scored(`m${String(k)}`, 'c.ts', 1, k === 0 ? 50 : 0)),
  ];

  it('a finding, beside functions its settings and their place leave out: complete', async () => {
    expect(await ask(LEFT_OUT)).toMatchObject({
      rules_run: ['complexity'],
      complete: true,
      total: 1,
      rows: [
        {
          id: 'complexity@hard',
          rule: 'complexity',
          severity: 'info',
          message:
            'complex function: hard has cognitive complexity 30 (p100, rank 1 of 2), cyclomatic 12, nesting 3, lines 4',
          file: 'src/a.ts',
          node_ids: ['hard'],
        },
      ],
      frontier: { total: 0, kinds: [] },
    });
  });

  it('a path filters the rows: it does not rank again within it', async () => {
    const answer = await ask([...LEFT_OUT, scored('small', 'lib/d.ts', 1, 16)], 'lib');
    expect(answer).toMatchObject({ complete: true, total: 0, rows: [] });
  });

  it('a METHOD with no number is in the frontier', async () => {
    expect(await ask([...LEFT_OUT, scored('damaged', 'src/a.ts', 20, null)])).toMatchObject({
      complete: false,
      total: 1,
      frontier: {
        total: 1,
        kinds: [{ rule: 'complexity', edge: 'CFG', key: 'no-tier', count: 1 }],
      },
    });
  });
});

type Tier = readonly (readonly [string, string, string, Readonly<Record<string, string>>])[];
/** A METHOD `name` whose tier nodes are `[key, label, range, data]` and CFG edges `from>to`, M it, X its return. */
const withTier = (
  name: string,
  file: string,
  span: string,
  tier: Tier,
  flow: readonly string[],
  numbers: Readonly<Record<string, number>> = {},
): Pick<GraphPayload, 'edges' | 'nodes'> => {
  const id = (key: string) => (key === 'M' ? name : `${name}/${key}`);
  return {
    nodes: [
      { id: name, type: 'METHOD', name, data: { file, range: span, name_range: span, ...numbers } },
      { id: id('X'), type: 'METHOD_RETURN', data: { file, range: span } },
      ...tier.map(([key, type, at, data]) => ({
        id: id(key),
        type,
        data: { file, range: at, ...data },
      })),
    ],
    edges: [
      ...['X', ...tier.map(([key]) => key)].map((key) => ({
        source: name,
        target: id(key),
        type: 'CONTAINS',
      })),
      ...flow.map((edge) => {
        const [from = '', to = '', kind = 'next'] = edge.split('>');
        return { source: id(from), target: id(to), type: 'CFG', data: { kind } };
      }),
    ],
  };
};
/** Four guards on the lines from `line` + 1, then a call. */
const fourGuards = (name: string, file: string, line: number, score = 4) => {
  const keys = [1, 2, 3, 4];
  const onRow = (k: number) => String(line + k);
  return withTier(
    name,
    file,
    `${String(line)}:0-${onRow(6)}:1`,
    [
      ...keys.flatMap((k): Tier => [
        [
          `g${String(k)}`,
          'CONTROL_STRUCTURE',
          `${onRow(k)}:2-${onRow(k)}:20`,
          { control_structure_type: 'IF' },
        ],
        [`r${String(k)}`, 'RETURN', `${onRow(k)}:12-${onRow(k)}:19`, {}],
      ]),
      ['go', 'STATEMENT', `${onRow(5)}:2-${onRow(5)}:7`, { statement_type: 'expression' }],
    ],
    [
      'M>g1',
      ...keys.flatMap((k) => [
        `g${String(k)}>r${String(k)}>true`,
        `r${String(k)}>X`,
        `g${String(k)}>${k === 4 ? 'go' : `g${String(k + 1)}`}>false`,
      ]),
      'go>X',
    ],
    { cognitive_complexity: score, max_nesting_depth: 1 },
  );
};
const control = (type: string, more: Readonly<Record<string, string>> = {}) => ({
  control_structure_type: type,
  ...more,
});

// Loop 14 decision 651: what cd-depth leaves out by its settings, by place or because its lines have no count is
// not in the frontier; a METHOD the graph does not let it judge is.
describe('findings: cd-depth', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };
  const ask = async (parts: readonly Pick<GraphPayload, 'edges' | 'nodes'>[]) => {
    const nodes = parts.flatMap((part) => part.nodes);
    const files = [...new Set(nodes.map((n) => String(n.data?.['file'])))].map(tsFile);
    const payload = {
      seq: 1,
      nodes: [...files, ...nodes],
      edges: parts.flatMap((part) => part.edges),
    };
    const config: AnalyzeConfig = {
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        'cd-depth': { enabled: true, severity: 'info', minHidden: 4, minBuried: 0, top: 1 },
      },
    };
    const args = { rules: ['cd-depth' as const] };
    return answerOf(await findingsOf(payload, config, args, ctxOf(fresh).ctx)).answer;
  };
  const LEFT_OUT = [
    fourGuards('first', 'src/a.ts', 1),
    fourGuards('next', 'src/a.ts', 10),
    fourGuards('hard', 'src/a.ts', 20, 16),
    fourGuards('theirs', 'vendor/b.ts', 1),
    ...Array.from({ length: 20 }, (_, k) => fourGuards(`m${String(k)}`, 'c.ts', 1)),
    withTier(
      'worker',
      'src/a.ts',
      '30:0-34:1',
      [
        ['w', 'CONTROL_STRUCTURE', '31:2-33:3', control('WHILE')],
        ['tick', 'STATEMENT', '32:4-32:11', { statement_type: 'expression' }],
      ],
      ['M>w', 'w>tick>true', 'tick>w'],
    ),
  ];

  it('a finding, beside functions it leaves out: complete', async () => {
    expect(await ask(LEFT_OUT)).toMatchObject({
      rules_run: ['cd-depth'],
      complete: true,
      total: 1,
      rows: [
        {
          rule: 'cd-depth',
          severity: 'info',
          message:
            'hidden conditions: 4 conditions decide whether line 6 of first runs, none of them around it; exits at lines 2, 3, 4, 5 skip it; depth max 4, mean 2.2, nesting 1',
          file: 'src/a.ts',
        },
      ],
      frontier: { total: 0, kinds: [] },
    });
  });

  it('a jump to a label that goes to a finally is in the frontier', async () => {
    const labelled = withTier(
      'labelled',
      'src/a.ts',
      '40:0-48:1',
      [
        ['for', 'CONTROL_STRUCTURE', '41:9-47:3', control('FOR')],
        ['try', 'CONTROL_STRUCTURE', '42:4-46:5', control('TRY')],
        ['jump', 'CONTROL_STRUCTURE', '43:6-43:21', control('CONTINUE', { label: 'outer' })],
        ['last', 'CONTROL_STRUCTURE', '44:6-46:5', control('FINALLY')],
      ],
      ['M>for', 'for>try>true', 'try>jump', 'jump>last', 'last>for', 'for>X>false'],
    );
    expect(await ask([...LEFT_OUT, labelled])).toMatchObject({
      complete: false,
      total: 1,
      frontier: {
        total: 1,
        kinds: [{ rule: 'cd-depth', edge: 'CFG', key: 'finally-label', count: 1 }],
      },
    });
  });
});

// Loop 13 decision 625: unused-function's METHOD keys. Four say the rule could not see enough: they are in
// the frontier. The others are functions it never judges, whatever the graph holds, so they are not.
const pythonFile = (path: string, status = 'ready'): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'python', revision_id: 'R', status, version: 1 },
});
/** A Python function `name` that DEFINES a SYMBOL nothing calls, on line `line` of a.py. */
const lone = (name: string, line: number, data: Readonly<Record<string, unknown>>) => {
  const at = `${String(line)}:0-${String(line + 1)}:8`;
  const node = dupMethod(`m:${name}`, name, 'a.py', at, `h:${name}`);
  return {
    node: {
      ...node,
      data: {
        ...node.data,
        kind: 'function',
        name_range: `${String(line)}:4-${String(line)}:9`,
        ...data,
      },
    },
    edge: { source: `m:${name}`, target: `s:${name}`, type: 'DEFINES' },
  };
};
const payloadOf = (...functions: ReturnType<typeof lone>[]): GraphPayload => ({
  seq: 1,
  nodes: [
    pythonFile('a.py'),
    { id: 'mod:a.py', type: 'MODULE', name: 'a.py', data: { file: 'a.py', range: '1:0-99:0' } },
    ...functions.map(({ node }) => node),
  ],
  edges: functions.map(({ edge }) => edge),
});

describe('findings: unused-function', () => {
  const fresh = { freshness: () => Promise.resolve<Freshness>('fresh') };
  const RULE = 'unused-function';
  let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'cpg-findings-'));
  });
  afterAll(() => rm(root, { recursive: true }));
  const ask = async (payload: GraphPayload, over: Partial<FindingsContext> = {}) =>
    answerOf(
      await findingsOf(
        payload,
        ANALYZE_DEFAULTS,
        { rules: [RULE] },
        ctxOf({ ...fresh, root, ...over }).ctx,
      ),
    );

  it('FINDING_RULES has it before complexity and cd-depth, the last', () => {
    expect(FINDING_RULES.slice(-3)).toEqual([RULE, 'complexity', 'cd-depth']);
  });

  it('a finding, beside functions it never judges: complete, and nothing in the frontier', async () => {
    const { answer } = await ask(
      payloadOf(
        lone('_lone', 1, { name_unread: true }),
        lone('made', 20, { kind: 'constructor' }),
        lone('got', 30, { kind: 'getter' }),
        lone('held', 40, { inline: true }),
        lone('__call__', 50, {}),
        lone('_ruled', 60, { range: '59:0-61:8', name_range: '60:4-60:9' }),
      ),
    );
    expect(answer).toMatchObject({
      rules_run: [RULE],
      complete: true,
      total: 1,
      rows: [
        {
          id: `${RULE}@m:_lone`,
          rule: RULE,
          severity: 'info',
          message: 'unused function: nothing outside the tests calls or uses _lone',
          file: 'a.py',
          range: { startRow: 0, startColumn: 4, endRow: 0, endColumn: 9 },
          node_ids: ['m:_lone'],
        },
      ],
      frontier: { total: 0, kinds: [] },
    });
  });

  it('an exported function whose package is not known is in the frontier', async () => {
    const { answer } = await ask(payloadOf(lone('shown', 1, { exported: true })));
    expect(answer).toMatchObject({
      complete: false,
      total: 0,
      frontier: {
        total: 1,
        kinds: [{ rule: RULE, edge: 'METHOD', key: 'exported-no-manifest', count: 1 }],
      },
    });
  });

  // Loop 14 decision 665: the same files as `cpg analyze`, from the workspace's root, with the host's git.
  it('one that a test on disk imports is not, and the disk is read for this rule only', async () => {
    const { nodes, edges, seq } = payloadOf(
      lone('shown', 1, { exported: true, name_unread: true }),
    );
    const more: Node[] = [
      pythonFile('b.py'),
      { id: 'mod:b.py', type: 'MODULE', name: 'b.py', data: { file: 'b.py', range: '1:0-9:0' } },
      {
        id: 'imp',
        type: 'IMPORT',
        data: { file: 'b.py', bound_imports: ['x'], target_symbol: ['x'] },
      },
      {
        id: 'man',
        type: 'MANIFEST',
        data: { file: 'pyproject.toml', root: '.', ecosystem: 'pypi', status: 'ready', name: 'zz' },
      },
    ];
    const payload: GraphPayload = {
      seq,
      nodes: [...nodes, ...more],
      edges: [
        ...edges,
        { source: 'mod:a.py', target: 'a', type: 'DEFINES' },
        { source: 'imp', target: 'a', type: 'LOADS' },
      ],
    };
    const asked: string[] = [];
    const askGit: AskGit = (at) => {
      asked.push(at);
      return Promise.resolve({ paths: [] });
    };
    expect((await ask(payload, { askGit })).answer).toMatchObject({ complete: true, total: 1 });
    await writeFile(join(root, 'test_a.py'), 'from a import shown\n');
    expect((await ask(payload, { askGit })).answer).toMatchObject({
      complete: true,
      total: 0,
      frontier: { total: 0, kinds: [] },
    });
    expect(asked).toEqual([root, root]);
    const { ctx } = ctxOf({ ...fresh, root, askGit });
    await findingsOf(payload, ANALYZE_DEFAULTS, { rules: ['size'] }, ctx);
    expect(asked).toEqual([root, root]);
  });

  it('a public member is left out too', async () => {
    const { nodes, edges, seq } = payloadOf(lone('run', 2, { kind: 'method' }));
    const type: Node = { id: 't:C', type: 'TYPE_DECL', name: 'C', data: { file: 'a.py' } };
    const payload = {
      seq,
      nodes: [...nodes, type],
      edges: [...edges, { source: 't:C', target: 'm:run', type: 'DECLARES' }],
    };
    expect(analyze(payload, ANALYZE_DEFAULTS).skipped[RULE]).toEqual({
      METHOD: { 'public-member': 1 },
    });
    expect((await ask(payload)).answer).toMatchObject({
      complete: true,
      frontier: { total: 0, kinds: [] },
    });
  });

  it('a function whose name some code writes is in the frontier', async () => {
    const { answer } = await ask(payloadOf(lone('_f', 1, {}), lone('_g', 10, {})));
    expect(answer).toMatchObject({
      complete: false,
      total: 0,
      frontier: {
        total: 2,
        kinds: [{ rule: RULE, edge: 'METHOD', key: 'name-read', count: 2 }],
      },
    });
  });

  it('and so is one that a file not read may name', async () => {
    const { nodes, ...rest } = payloadOf(lone('_f', 1, { name_unread: true }));
    const { answer } = await ask({ ...rest, nodes: [...nodes, pythonFile('b.py', 'error')] });
    expect(answer).toMatchObject({
      complete: false,
      frontier: {
        total: 1,
        kinds: [{ rule: RULE, edge: 'METHOD', key: 'unread-file', count: 1 }],
      },
    });
  });

  it('name-read-elsewhere and outside-base are in it, by code unit', async () => {
    const { nodes, edges, seq } = payloadOf(
      lone('_f', 1, { name_unread: true }),
      lone('_m', 12, { kind: 'method', name_unread: true }),
    );
    const named = nodes.map((n) =>
      n.type === 'MODULE' ? { ...n, data: { ...n.data, private_names: ['_f'] } } : n,
    );
    const type: Node = {
      id: 't:C',
      type: 'TYPE_DECL',
      name: 'C',
      data: {
        file: 'a.py',
        range: '11:0-13:8',
        name_range: '11:6-11:7',
        base_names: ['Out'],
        base_target_symbol: [''],
        bases_complete: true,
      },
    };
    const { answer } = await ask({
      seq,
      nodes: [...named, type],
      edges: [...edges, { source: 't:C', target: 'm:_m', type: 'DECLARES' }],
    });
    expect(answer.frontier).toStrictEqual({
      total: 2,
      kinds: [
        { rule: RULE, edge: 'METHOD', key: 'name-read-elsewhere', count: 1 },
        { rule: RULE, edge: 'METHOD', key: 'outside-base', count: 1 },
      ],
    });
  });
});
