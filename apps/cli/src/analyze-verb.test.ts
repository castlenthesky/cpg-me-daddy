// `cpg analyze`, from BMO-145 acceptance 1 and 2 and controller decision 157: it indexes in memory as
// verify does (157e), runs analyze(payload, config.analyze), and prints text, one cpg.analyze.report
// document, or one SARIF 2.1.0 log; exit 0 with no warning or error, 3 with one (157a; info never
// fails), 1 when the run fails, 2 on a usage error (03-architecture §10). The config key merges a
// partial override per rule onto the defaults, and a bad key is a ConfigError, exit 2 before any
// engine (157b). Machine output on stdout, diagnostics on stderr (157d).
//
// The fixture's findings come from BMO-144's rule specs (the U6d.1 doc comments), not from running
// them: a.py and b.py import each other at module level, so import-cycle names a.py -> b.py -> a.py
// at a.py's IMPORT (the statement's range: an IMPORT has no nameRange, pass-b.ts); g has 8
// parameters, above the default 7, so size reports it at its name token. Defaults (decision 149,
// with the owner's severity for size: decisions.tsv 2026-11-29, analyze severity option B):
// import-cycle warning, size info, hub info with minCount 5, which no module or method here reaches.
// So the cycle alone exits 3, and a size smell alone exits 0.
// unresolved-import runs under the defaults since U6d.1b part 2 (decision 161f): the config cases
// switch it off, and the default-config cases' count lines carry its `0` (no fixture import here is
// broken: `from os import path` is third-party, os being no workspace module). Its own case is the
// last describe: a broken import's finding reaches SARIF with its rule id.
// Round two (review 2, 3, 5): "the AnalyzeResult as-is" is checked against what @cpg/engine's own
// analyze() returns on the same fixture, read through the engine as the verb does; the text and
// SARIF of that result are the formatters' (pinned by analyze-report.test.ts).
// L5a (U11.6.1 part 1): the flow rules unreachable-code, constant-condition and always-raises run after
// size under the defaults (their doc comments; types.ts ANALYZE_DEFAULTS), so every count line ends with
// their counts. No fixture here gives one a finding: every Python function's body is one `return`
// (no statement after a jump, no literal condition, no raise), and each has its statement tier
// (tiers.cfg on), so their tallies are empty and print no skipped line. A TypeScript file here declares
// no METHOD, so nothing is no-tier either.
// G1a (BMO-215; controller decision 355d Q6): centrality runs last under the defaults, so every default
// count line ends with its count, and the cycle fixture gains its rows: a.py and b.py import each other
// and f and g call each other, so each module and each function has pagerank 0.5 (#1), betweenness 0
// (two nodes), in-degree 1 (#1) and out-degree 1 (#1) (networkx; centrality.ts's doc comment). At a
// place another rule shares, centrality sorts first (compareFindings: the rule id). `from os import
// path` is its IMPORTS module-not-found. The config cases switch it off with unresolved-import (OFF).
// G1b (BMO-216; controller decision 355f): community runs after centrality under the defaults, so every
// default count line ends with its count too, and the cycle fixture gains its two rows: {a.py, b.py}
// at a.py's MODULE and {f, g} at f, each cohesion 1 with both members at degree 1. A fixture of one
// module and one function lists no community and tallies each as `singleton`. Values: community.ts's
// doc comment by node_modules/.ctl/g1b-red-expect.py (fixtures: each workspace here, indexed by the
// built engine, projected by G1a's oracle). OFF switches it off too.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  AnalyzeResult,
  AskGit,
  CpgEngine,
  EngineConfig,
  EngineSession,
  StoreTarget,
} from '@cpg/engine';
import {
  ANALYZE_DEFAULTS,
  analyze,
  createEngine,
  resolveConfig,
  toCpgConfigInput,
} from '@cpg/engine';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeSarif, analyzeTextLines } from './analyze-report';
import { captureIo } from './io';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Factory = (config: EngineConfig) => CpgEngine;

async function cli(
  argv: string[],
  o: {
    engine?: Factory;
    isTty?: boolean;
    configs?: EngineConfig[];
    cwd?: string;
    trackedIgnored?: AskGit;
  } = {},
) {
  const io = captureIo({ isTty: o.isTty ?? false });
  const build = o.engine ?? createEngine;
  const code = await run(argv, io, {
    manifest,
    createEngine: (config) => {
      o.configs?.push(config);
      return build(config);
    },
    ...(o.cwd !== undefined && { cwd: o.cwd }),
    ...(o.trackedIgnored && { trackedIgnored: o.trackedIgnored }),
  });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

// The stdlib import at the end leaves the rules something to tally (round two, review 2).
const A_PY = 'from b import g\n\n\ndef f():\n    return g()\n\n\nfrom os import path\n';
const B_PY = 'from a import f\n\n\ndef g(p1, p2, p3, p4, p5, p6, p7, p8):\n    return f()\n';
const CYCLE = 'import cycle: a.py -> b.py -> a.py';
const LONG = 'long parameter list: g has 8 parameters (more than 7)';
/** G1a: centrality's rows on the cycle fixture, each at a.py's or b.py's MODULE or name token. */
const RANKED = 'pagerank 0.5 (#1), betweenness 0, in-degree 1 (#1), out-degree 1 (#1)';
/** Loop 14 decision 657: f and g each make one call, of the other. */
const SURE = '(2 functions and classes); no unresolved call names it; its only call is resolved';
/** G1b: community's rows on the cycle fixture: one community of each graph. */
const GROUPED = (kind: string, members: string) =>
  `community 1 of 1 (${kind}): 2 ${kind}, cohesion 1 (1 of 1 edges inside); packages . 2; top members by degree: ${members}`;
const MODULES = GROUPED('modules', 'a.py 1, b.py 1');
const FUNCTIONS = GROUPED('functions and classes', 'f 1, g 1');
const CYCLE_ROWS = [
  `a.py:1:1 info centrality module a.py: ${RANKED} (2 modules)`,
  `a.py:1:1 info community ${MODULES}`,
  `a.py:1:1 warning import-cycle ${CYCLE}`,
  `a.py:4:5 info centrality function f: ${RANKED} ${SURE}`,
  `a.py:4:5 info community ${FUNCTIONS}`,
  `b.py:1:1 info centrality module b.py: ${RANKED} (2 modules)`,
  `b.py:4:5 info centrality function g: ${RANKED} ${SURE}`,
  `b.py:4:5 info size ${LONG}`,
];
const OFF =
  '    unresolved-import: { enabled: false }\n    centrality: { enabled: false }\n    community: { enabled: false }';

/** A workspace bounded by .git; each entry is a file (its directories made) and its text. */
async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-analyze-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}
const cycle = (config?: string) =>
  workspace({
    'a.py': A_PY,
    'b.py': B_PY,
    ...(config !== undefined && { 'cpg.config.yaml': `version: 1\n${config}\n` }),
  });
const rules = (...lines: string[]) => ['analyze:', '  rules:', ...lines].join('\n');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
/** The one JSON value on stdout. */
function only(stdout: readonly string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  const value: unknown = JSON.parse(stdout[0] ?? '');
  if (!isRecord(value)) throw new Error(`not one JSON object: ${stdout[0] ?? ''}`);
  return value;
}
const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x) => isRecord(x)) : [];

/** The real engine, but its index reports an interrupted run. */
const interrupted: Factory = (config) => {
  const real = createEngine(config);
  return {
    ...real,
    index: async (req, onProgress, signal) => ({
      ...(await real.index(req, onProgress, signal)),
      interrupted: true,
    }),
  };
};

/** A session the verb opened, and whether it closed it. */
interface Opened {
  readonly target: StoreTarget;
  readonly readOnly: boolean;
  readonly session: EngineSession;
  closed: boolean;
}
/** `real`, with every session it opens recorded in `opened` and its close observed. */
function tracked(real: CpgEngine, opened: Opened[]): CpgEngine {
  return {
    ...real,
    connect: async (target, options) => {
      const inner = await real.connect(target, options);
      const session: EngineSession = {
        target: inner.target,
        close: async () => {
          const entry = opened.find((o) => o.session === session);
          if (entry !== undefined) entry.closed = true;
          await inner.close();
        },
      };
      opened.push({ target, readOnly: options.readOnly, session, closed: false });
      return session;
    },
  };
}
const shown = (opened: readonly Opened[]) =>
  opened.map(({ readOnly, closed }) => ({ readOnly, closed }));

/** A payload analyze() cannot read: its MODULE's data throws. */
const UNREADABLE: GraphPayload = {
  seq: 0,
  nodes: [
    {
      id: 'm',
      type: 'MODULE',
      get data(): Readonly<Record<string, unknown>> {
        throw new Error('disk on fire');
      },
    },
  ],
  edges: [],
};
/** Round two (review 7): what fails, and how. */
const FAILS = {
  index: { index: () => Promise.reject(new Error('disk on fire')) },
  inspect: { inspectShared: () => Promise.reject(new Error('disk on fire')) },
  analyze: { inspectShared: () => Promise.resolve(UNREADABLE) },
} as const;

/** The flow rules' counts, none found here (L5a). */
const FLOW_ZERO = 'unreachable-code 0, constant-condition 0, always-raises 0';
/**
 * `findings: <n> (...)`, with unresolved-import's `0` before size (decision 161f), and the flow rules'
 * zeros after it (L5a).
 */
const countLine = (total: number, ...parts: string[]) =>
  new RegExp(
    `^findings: ${String(total)} \\(${parts
      .map((p) => (p.startsWith('size') ? `unresolved-import 0, ${p}, ${FLOW_ZERO}` : p))
      .join(', ')}\\)$`,
  );

/** analyze() under the defaults on the graph the engine indexes from `root` in memory. */
async function oracle(root: string): Promise<AnalyzeResult> {
  const config = toCpgConfigInput(
    resolveConfig([{ layer: 'default', source: 'cwd', values: { root } }]),
  );
  const engine = createEngine({ version: manifest.version, consumers: config.consumers });
  const target = { host: config.store.host, port: config.store.port, graph: config.store.graph };
  const write = await engine.connect(target, { readOnly: false });
  try {
    await engine.index(
      { config, session: write, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
  } finally {
    await write.close();
  }
  const read = await engine.connect(target, { readOnly: true });
  try {
    return analyze(await engine.inspect(read, config), ANALYZE_DEFAULTS);
  } finally {
    await read.close();
  }
}
/** As JSON carries it. */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

const COVERAGE_SUFFIX =
  /; (?:calls in functions|calls|functions): (?:none|\d+ of \d+ (?:resolved \([\d.]+\), \d+ external \([\d.]+\)|with a statement tier \([\d.]+\)))$/;

function stripCoverageText(text: string): string {
  return text.replace(COVERAGE_SUFFIX, '');
}

describe('cpg analyze: the default config on an import cycle with a long parameter list', () => {
  it('text: a line per finding at its 1-based place, then the count line; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(EXIT.FINDINGS).toBe(3);
    expect(r.stdout.slice(0, 8).map(stripCoverageText)).toEqual(CYCLE_ROWS);
    expect(r.stdout[8]).toMatch(
      countLine(
        8,
        'import-cycle 1',
        'hub 0',
        'size 1',
        'centrality 4',
        'community 2',
        'undeclared-dependency 0',
        'unused-dependency 0',
        'duplicate-definition 0',
        'unused-function 0',
        'complexity 0',
      ),
    );
    for (const line of r.stdout.slice(9)) expect(line).toMatch(/^skipped [a-z-]+: [A-Z]+ /);
    expect(r.stdout).toContain('skipped centrality: IMPORTS module-not-found=1');
    expect(r.stdout).toContain('skipped community: IMPORTS module-not-found=1');
    // Round two (review 2): the tallies are the engine's, none dropped or invented; the fixture
    // leaves at least one to print, so this is not vacuous.
    const expected = await oracle(ws);
    const tallied = Object.values(expected.skipped).flatMap((t) =>
      Object.values(t ?? {}).flatMap((keys) => Object.keys(keys ?? {})),
    );
    expect(tallied.length).toBeGreaterThan(0);
    expect(r.stdout).toEqual(analyzeTextLines(expected));
    expect(r.stderr).toContain('cpg: analyze: 8 findings (0 error, 1 warning, 7 info)');
    expect(r.stderr).toContain('cpg: analyze: 1 findings at warning or above');
    const explicit = await cli(['analyze', '--format=text', ws]);
    expect(explicit.stdout).toEqual(r.stdout);
  });

  it('json: one cpg.analyze.report document, the result plus root and version; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const doc = only(r.stdout);
    // Post-implementation (sabotage #26): one line, as the doc comment says.
    expect(r.stdout[0]).not.toContain('\n');
    // Round two (review 4): the envelope every verb writes, stamped with io.now().
    expect(doc).toMatchObject({
      v: 1,
      kind: 'cpg.analyze.report',
      tool: 'cpg@9.8.7',
      producedAt: '1970-01-01T00:00:00.000Z',
    });
    const body = doc['body'];
    if (!isRecord(body)) throw new Error('no body');
    expect(Object.keys(body)).toEqual(['root', 'version', 'findings', 'skipped']);
    expect([body['root'], body['version']]).toEqual([ws, '9.8.7']);
    expect(
      records(body['findings']).map((f) => [
        f['ruleId'],
        f['severity'],
        f['file'],
        typeof f['message'] === 'string' ? stripCoverageText(f['message']) : f['message'],
      ]),
    ).toEqual([
      ['centrality', 'info', 'a.py', `module a.py: ${RANKED} (2 modules)`],
      ['community', 'info', 'a.py', MODULES],
      ['import-cycle', 'warning', 'a.py', CYCLE],
      ['centrality', 'info', 'a.py', `function f: ${RANKED} ${SURE}`],
      ['community', 'info', 'a.py', FUNCTIONS],
      ['centrality', 'info', 'b.py', `module b.py: ${RANKED} (2 modules)`],
      ['centrality', 'info', 'b.py', `function g: ${RANKED} ${SURE}`],
      ['size', 'info', 'b.py', LONG],
    ]);
    const found = records(body['findings']);
    const imp = found.find((f) => f['ruleId'] === 'import-cycle');
    const method = found.find((f) => f['ruleId'] === 'size');
    expect(imp?.['range']).toMatchObject({ startRow: 0, startColumn: 0, endRow: 0 });
    expect(method?.['range']).toEqual({ startRow: 3, startColumn: 4, endRow: 3, endColumn: 5 });
    expect(Object.keys(isRecord(body['skipped']) ? body['skipped'] : {})).toEqual(
      expect.arrayContaining(['import-cycle', 'hub', 'size', 'centrality', 'community']),
    );
    // Round two (review 3): the result as-is, nodeIds and whole ranges included.
    expect(body).toStrictEqual(plain({ root: ws, version: '9.8.7', ...(await oracle(ws)) }));
    // Round two (review 6): stderr says the same whatever the format.
    expect(r.stderr).toContain('cpg: analyze: 8 findings (0 error, 1 warning, 7 info)');
    expect(r.stderr).toContain('cpg: analyze: 1 findings at warning or above');
  });

  it('sarif: one SARIF 2.1.0 log, a result per finding with a 1-based region; exit 3', async () => {
    const ws = await cycle();
    const r = await cli(['analyze', '--format=sarif', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const log = only(r.stdout);
    // Post-implementation (sabotage #26): one line, as the doc comment says.
    expect(r.stdout[0]).not.toContain('\n');
    expect(log['version']).toBe('2.1.0');
    const [run0] = records(log['runs']);
    expect(records(log['runs'])).toHaveLength(1);
    expect(run0?.['tool']).toMatchObject({ driver: { name: 'cpg', version: '9.8.7' } });
    const results = records(run0?.['results']);
    expect(results.map((x) => [x['ruleId'], x['level']])).toEqual([
      ['centrality', 'note'],
      ['community', 'note'],
      ['import-cycle', 'warning'],
      ['centrality', 'note'],
      ['community', 'note'],
      ['centrality', 'note'],
      ['centrality', 'note'],
      ['size', 'note'],
    ]);
    // G1a: f's row at its name token, as size's at g's (G1b: and f's community's).
    expect(results[3]?.['locations']).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: 'a.py' },
          region: { startLine: 4, startColumn: 5, endLine: 4, endColumn: 6 },
        },
      },
    ]);
    const others = results.filter(
      (x) => x['ruleId'] !== 'centrality' && x['ruleId'] !== 'community',
    );
    expect(results[4]?.['locations']).toEqual(results[3]?.['locations']);
    expect(others.map((x) => x['locations'])).toEqual([
      [
        {
          physicalLocation: {
            artifactLocation: { uri: 'a.py' },
            // `from b import g` is 15 code units: the exclusive end is column 16.
            region: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 16 },
          },
        },
      ],
      [
        {
          physicalLocation: {
            artifactLocation: { uri: 'b.py' },
            region: { startLine: 4, startColumn: 5, endLine: 4, endColumn: 6 },
          },
        },
      ],
    ]);
    // Round two (review 5): the whole log, rules, messages and tallies included.
    expect(log).toStrictEqual(plain(analyzeSarif(await oracle(ws), '9.8.7')));
    // Round two (review 6).
    expect(r.stderr).toContain('cpg: analyze: 8 findings (0 error, 1 warning, 7 info)');
    expect(r.stderr).toContain('cpg: analyze: 1 findings at warning or above');
  });

  // The owner's decision (analyze severity option B): a size smell alone does not fail the run.
  it('a long parameter list alone is info under the defaults: exit 0', async () => {
    const ws = await workspace({
      'x.py': 'def g(p1, p2, p3, p4, p5, p6, p7, p8):\n    return 1\n',
    });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout[0]).toBe(`x.py:1:5 info size ${LONG}`);
    expect(r.stdout[1]).toMatch(
      countLine(
        1,
        'import-cycle 0',
        'hub 0',
        'size 1',
        'centrality 0',
        'community 0',
        'undeclared-dependency 0',
        'unused-dependency 0',
        'duplicate-definition 0',
        'unused-function 0',
        'complexity 0',
      ),
    );
    expect(r.stderr).toContain('cpg: analyze: 1 findings (0 error, 0 warning, 1 info)');
  });

  it('stdout does not depend on isTty (C-CLI I-9), for each format', async () => {
    const ws = await cycle();
    const formats = ['text', 'json', 'sarif'];
    const runs = await Promise.all(
      formats.flatMap((f) =>
        [true, false].map((isTty) => cli(['analyze', `--format=${f}`, ws], { isTty })),
      ),
    );
    expect(runs.map((r) => r.code)).toEqual(runs.map(() => EXIT.FINDINGS));
    for (const [i] of formats.entries()) {
      expect(runs[2 * i]?.stdout).toEqual(runs[2 * i + 1]?.stdout);
    }
  });
});

describe('cpg analyze: the analyze config key (decision 157b)', () => {
  // Loop 14 decision 651: cd-depth is off by default; switched on it is run and counted.
  it('a partial override: import-cycle at info, size above 8, cd-depth on; info alone exits 0', async () => {
    const ws = await cycle(
      rules(
        '    import-cycle: { severity: info }',
        '    size: { max_params: 8 }',
        '    cd-depth: { enabled: true }',
        OFF,
      ),
    );
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout[0]).toBe(`a.py:1:1 info import-cycle ${CYCLE}`);
    expect(r.stdout[1]).toBe(
      `findings: 1 (import-cycle 1, hub 0, size 0, ${FLOW_ZERO}, undeclared-dependency 0, unused-dependency 0, duplicate-definition 0, unused-function 0, complexity 0, cd-depth 0)`,
    );
    expect(r.stderr).toContain('cpg: analyze: 1 findings (0 error, 0 warning, 1 info)');
    expect(r.stderr.join('\n')).not.toContain('at warning or above');
  });

  it('a rule switched off is not run; one at error exits 3', async () => {
    const ws = await cycle(
      rules('    import-cycle: { severity: error }', '    size: { enabled: false }', OFF),
    );
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(r.stdout[0]).toBe(`a.py:1:1 error import-cycle ${CYCLE}`);
    expect(r.stdout[1]).toBe(
      `findings: 1 (import-cycle 1, hub 0, ${FLOW_ZERO}, undeclared-dependency 0, unused-dependency 0, duplicate-definition 0, unused-function 0, complexity 0)`,
    );
    const json = await cli(['analyze', '--format=json', ws]);
    const body = only(json.stdout)['body'];
    const skipped = isRecord(body) && isRecord(body['skipped']) ? body['skipped'] : {};
    expect(Object.keys(skipped).toSorted()).toEqual([
      'always-raises',
      'complexity',
      'constant-condition',
      'duplicate-definition',
      'hub',
      'import-cycle',
      'undeclared-dependency',
      'unreachable-code',
      'unused-dependency',
      'unused-function',
    ]);
  });

  it('hub thresholds reach the rule: min_count 1 ranks these modules, and info exits 0', async () => {
    const ws = await cycle(
      rules(
        '    import-cycle: { enabled: false }',
        '    size: { enabled: false }',
        '    hub: { min_count: 1, top: 1 }',
        OFF,
      ),
    );
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.OK);
    const body = only(r.stdout)['body'];
    const found = records(isRecord(body) ? body['findings'] : undefined);
    expect(found.length).toBeGreaterThan(0);
    // Four rankings at most, one entry each (top 1).
    expect(found.length).toBeLessThanOrEqual(4);
    expect(found.every((f) => f['ruleId'] === 'hub' && f['severity'] === 'info')).toBe(true);
  });

  it.each([
    ['an unknown rule id', rules('    cycles: { enabled: false }'), 'analyze.rules.cycles'],
    ['a key another rule has', rules('    hub: { max_params: 3 }'), 'analyze.rules.hub.max_params'],
    ['a wrong type', rules('    hub: { top: "10" }'), 'analyze.rules.hub.top'],
    ['a zero threshold', rules('    size: { max_params: 0 }'), 'analyze.rules.size.max_params'],
    ['a negative top', rules('    hub: { top: -1 }'), 'analyze.rules.hub.top'],
    [
      'a severity outside the three',
      rules('    size: { severity: note }'),
      'analyze.rules.size.severity',
    ],
  ])('%s is a config error naming its key: exit 2 before any engine', async (_n, text, key) => {
    const ws = await cycle(text);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', ws], { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toHaveLength(1);
    expect(r.stderr[0]).toContain(key);
    expect(r.stderr[0]).toContain(join(ws, 'cpg.config.yaml'));
    expect(configs).toEqual([]);
  });

  it('cpg config shows each analyze key with its layer and source', async () => {
    const ws = await cycle(rules('    hub: { min_count: 2 }'));
    const r = await cli(['config', ws]);
    expect(r.code).toBe(EXIT.OK);
    const file = join(ws, 'cpg.config.yaml');
    expect(r.stdout).toContain(`analyze.rules.hub.minCount 2 file ${file}`);
    expect(r.stdout).toContain('analyze.rules.hub.top 10 default built-in');
    expect(r.stdout).toContain('analyze.rules.size.maxParams 7 default built-in');
  });
});

describe('cpg analyze: what it reads and where it writes', () => {
  // Sprint 84 (U6b.1a): a.ts is extracted now (a MODULE and the MEMBER `a`, nothing a rule finds).
  // J1 (BMO-170 part 1, decision 338): b.mjs is extracted too, so no language lacks an extractor; the
  // index warning that goes to stderr is an unreadable tsconfig.json's (sprint 87's ts config rule).
  it('no python: no finding, exit 0; the index warnings go to stderr, never stdout', async () => {
    const ws = await workspace({
      'a.ts': 'export const a = 1;\n',
      'b.mjs': 'export const b = 2;\n',
      'tsconfig.json': '{',
    });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    // G1b: and community's tally of the two modules alone.
    expect(r.stdout).toHaveLength(2);
    expect(r.stdout[0]).toMatch(
      countLine(
        0,
        'import-cycle 0',
        'hub 0',
        'size 0',
        'centrality 0',
        'community 0',
        'undeclared-dependency 0',
        'unused-dependency 0',
        'duplicate-definition 0',
        'unused-function 0',
        'complexity 0',
      ),
    );
    expect(r.stdout[1]).toBe('skipped community: IMPORTS singleton=2');
    expect(r.stderr).toContain('cpg: warning: ts config: tsconfig.json: not valid JSON');
    expect(r.stderr.filter((line) => line.includes('no extractor'))).toEqual([]);
    expect(r.stderr).toContain('cpg: analyze: 0 findings (0 error, 0 warning, 0 info)');
  });

  it('builds one engine with the resolved switches, indexes through a write session, then reads', async () => {
    const ws = await cycle();
    const opened: Opened[] = [];
    const used: { index?: EngineSession | null; inspect?: EngineSession } = {};
    const configs: EngineConfig[] = [];
    const recording: Factory = (config) => {
      const real = createEngine(config);
      return tracked(
        {
          ...real,
          index: (req, onProgress, signal) => {
            used.index = req.session;
            return real.index(req, onProgress, signal);
          },
          // The store's own graph, never a copy of it (sprint 15L).
          inspectShared: async (session, cfg) => {
            used.inspect = session;
            return (await real.inspectShared?.(session, cfg)) ?? real.inspect(session, cfg);
          },
        },
        opened,
      );
    };
    const r = await cli(['analyze', ws], { engine: recording, configs });
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(configs).toEqual([
      {
        version: '9.8.7',
        consumers: { inspect: false, store: 'memory', vscode: false },
        tiers: { cfg: true },
      },
    ]);
    const target = { host: '127.0.0.1', port: 6382, graph: 'cpg' };
    expect(opened.map((o) => o.target)).toEqual([target, target]);
    expect(shown(opened)).toEqual([
      { readOnly: false, closed: true },
      { readOnly: true, closed: true },
    ]);
    // Round two (review 9): the index writes through the first session, the read is the second.
    expect(used.index).toBe(opened[0]?.session);
    expect(used.inspect).toBe(opened[1]?.session);
  });

  it.each(['index', 'inspect', 'analyze'] as const)(
    'a throwing %s: exit 1, the message on stderr, every session closed',
    async (what) => {
      const ws = await cycle();
      const opened: Opened[] = [];
      const failing: Factory = (config) =>
        tracked({ ...createEngine(config), ...FAILS[what] }, opened);
      const r = await cli(['analyze', ws], { engine: failing });
      expect(r.code).toBe(EXIT.FAILED);
      expect(r.stdout).toEqual([]);
      expect(r.stderr).toContain('cpg: analyze failed: disk on fire');
      expect(opened.length).toBe(what === 'index' ? 1 : 2);
      expect(opened.every((o) => o.closed)).toBe(true);
    },
  );

  it('an interrupted index exits 130, prints no finding and closes its session', async () => {
    const ws = await cycle();
    const opened: Opened[] = [];
    const r = await cli(['analyze', ws], {
      engine: (config) => tracked(interrupted(config), opened),
    });
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.stdout).toEqual([]);
    // Round two (review 8).
    expect(shown(opened).slice(0, 1)).toEqual([{ readOnly: false, closed: true }]);
    expect(opened.every((o) => o.closed)).toBe(true);
  });

  it.each([
    ['a missing directory', (ws: string) => join(ws, 'nowhere')],
    ['a file', (ws: string) => join(ws, 'a.py')],
  ])('a root that is %s exits 1 naming it, before any engine', async (_n, pick) => {
    const ws = await cycle();
    const root = pick(ws);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', root], { configs });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain(root);
    expect(configs).toEqual([]);
  });

  it('--workspace names the root, and the cwd is the last fallback', async () => {
    const ws = await cycle();
    const flagged = await cli(['analyze', '--workspace', ws]);
    const fromCwd = await cli(['analyze'], { cwd: ws });
    expect([flagged.code, fromCwd.code]).toEqual([EXIT.FINDINGS, EXIT.FINDINGS]);
    expect(fromCwd.stdout).toEqual(flagged.stdout);
    expect(flagged.stdout.slice(0, 3)).toEqual(CYCLE_ROWS.slice(0, 3));
  });
});

describe('cpg analyze: usage (exit 2, nothing built)', () => {
  it.each([
    ['--format=xml', ['analyze', '--format=xml']],
    ['a second positional', ['analyze', 'a', 'b']],
    ['a verify-only flag', ['analyze', '--strict']],
    ['an index-only flag', ['analyze', '--dry-run']],
  ])('%s', async (_n, argv) => {
    const configs: EngineConfig[] = [];
    const r = await cli(argv, { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(configs).toEqual([]);
  });

  // U5.2.1: consumers.store falkor is built: the engine opens FalkorDB on connect. Here no FalkorDB
  // answers (a fake open; nothing dials a port), so the run is engine-unavailable, exit 1.
  it('a file switching on consumers.store falkor: the engine opens FalkorDB with the store settings', async () => {
    const ws = await cycle('consumers: { store: falkor }');
    const configs: EngineConfig[] = [];
    const opened: string[] = [];
    const r = await cli(['analyze', ws], {
      configs,
      engine: (config) =>
        createEngine(config, {
          openFalkor: (store, options) => {
            opened.push(
              `${store.mode} ${store.host}:${store.port}/${store.graph} ${String(options.readOnly)}`,
            );
            return Promise.reject(new Error('nothing listens'));
          },
        }),
    });
    expect(r.code).toBe(EXIT.FAILED);
    expect(opened).toEqual(['remote 127.0.0.1:6382/cpg false']);
    expect(r.stderr.join('\n')).toContain(
      'cannot open FalkorDB at 127.0.0.1:6382/cpg: nothing listens',
    );
    expect(configs.map((c) => c.store)).toEqual([
      { mode: 'remote', queryTimeoutMs: 30000, maxRowsPerFile: 400000 },
    ]);
  });

  it.each([
    ['consumers.vscode true', 'consumers: { vscode: true }', 'consumers.vscode'],
    ['consumers.inspect true', 'consumers: { inspect: true }', 'consumers.inspect'],
  ])('a file switching on %s: exit 2 "not built yet", before any engine', async (_n, line, key) => {
    const ws = await cycle(line);
    const configs: EngineConfig[] = [];
    const r = await cli(['analyze', ws], { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr.join('\n')).toMatch(new RegExp(`not built yet.*${key}`));
    expect(configs).toEqual([]);
  });

  it('--help lists exactly the flag table: workspace, config, format, help', async () => {
    const r = await cli(['analyze', '--help']);
    expect(r.code).toBe(EXIT.OK);
    const usage = r.stdout.join('\n');
    expect(usage).toMatch(/^usage: cpg analyze \[root\] \[flags\]/);
    expect(usage).toContain('--format <text|json|sarif>');
    expect([...usage.matchAll(/^ {2}--([a-z-]+)/gm)].map((m) => m[1])).toEqual([
      'workspace',
      'config',
      'format',
      'help',
    ]);
  });
});

// U6d.1b part 2 (decision 161f): a finding of the fourth rule is a finding like any other. b.py makes
// `b` a top-level name of the workspace, so `import b.gone` is broken (module-not-found with no module
// found); numpy is no workspace module, so it is only counted (unresolved-import.ts's doc comment).
describe('cpg analyze: an unresolved import (decision 161f)', () => {
  it('reaches SARIF as an unresolved-import result at its IMPORT, a warning: exit 3', async () => {
    const ws = await workspace({ 'a.py': 'import b.gone\nimport numpy\n', 'b.py': 'x = 1\n' });
    const r = await cli(['analyze', '--format=sarif', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const [run0] = records(only(r.stdout)['runs']);
    expect(records(run0?.['results'])).toStrictEqual([
      {
        ruleId: 'unresolved-import',
        ruleIndex: 2,
        level: 'warning',
        message: { text: 'unresolved import: b.gone (module-not-found)' },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: 'a.py' },
              // `import b.gone` is 13 code units: the exclusive end is column 14.
              region: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 14 },
            },
          },
        ],
      },
    ]);
    const properties = run0?.['properties'];
    const skipped = isRecord(properties) ? properties['skipped'] : undefined;
    expect(isRecord(skipped) ? skipped['unresolved-import'] : undefined).toStrictEqual({
      IMPORTS: { 'module-not-found': 1 },
    });
    expect(r.stderr).toContain('cpg: analyze: 1 findings (0 error, 1 warning, 0 info)');
  });
});

// L5a (U11.6.1 part 1): a flow finding is a finding like any other. Expected values from the rules'
// doc comments applied to each source by hand: `stub`'s every path is its `raise` (always-raises, info,
// at its name token); `if 0:` is a literal false, so the IF has no `true` edge (constant-condition at
// the `if`) and the `return 1` under it is reached by nothing (unreachable-code at that RETURN, the
// dead region's head); `return 2` is lit's normal exit.
describe('cpg analyze: the flow rules (L5a)', () => {
  it('a function that only raises is info under the defaults: exit 0', async () => {
    const ws = await workspace({ 'x.py': 'def stub():\n    raise NotImplementedError\n' });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout.map(stripCoverageText)).toEqual([
      'x.py:1:5 info always-raises always raises: every path through stub ends in a raise',
      'findings: 1 (import-cycle 0, hub 0, unresolved-import 0, size 0, unreachable-code 0, constant-condition 0, always-raises 1, centrality 0, community 0, undeclared-dependency 0, unused-dependency 0, duplicate-definition 0, unused-function 0, complexity 0)',
      // G1b: x.py and stub, each alone.
      'skipped community: CALLS singleton=1; IMPORTS singleton=1',
      // Loop 13 decision 625: a Python name with no `_` may be imported from outside.
      // No manifest is above the file, so who may import the function is not known (loop 14 decision 655).
      'skipped unused-function: METHOD exported-no-manifest=1',
    ]);
    expect(r.stderr).toContain('cpg: analyze: 1 findings (0 error, 0 warning, 1 info)');
  });

  it('a literal if and the statement it never runs are warnings: exit 3', async () => {
    const ws = await workspace({
      'y.py': 'def lit():\n    if 0:\n        return 1\n    return 2\n',
    });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    expect(r.stdout.map(stripCoverageText)).toEqual([
      'y.py:2:5 warning constant-condition constant condition in lit: this if is always false; its body never runs',
      'y.py:3:9 warning unreachable-code unreachable code in lit: no path from its entry reaches this return',
      'findings: 2 (import-cycle 0, hub 0, unresolved-import 0, size 0, unreachable-code 1, constant-condition 1, always-raises 0, centrality 0, community 0, undeclared-dependency 0, unused-dependency 0, duplicate-definition 0, unused-function 0, complexity 0)',
      // G1b: y.py and lit, each alone.
      'skipped community: CALLS singleton=1; IMPORTS singleton=1',
      // No manifest is above the file, so who may import the function is not known (loop 14 decision 655).
      'skipped unused-function: METHOD exported-no-manifest=1',
    ]);
    expect(r.stderr).toContain('cpg: analyze: 2 findings (0 error, 2 warning, 0 info)');
  });
});

describe('cpg analyze: a community package from an ancestor manifest (G1b round two)', () => {
  // Review A2. lib/pyproject.toml is two directories above lib/sub/deep/a.py and b.py, and a.py imports b
  // (`from . import b`): one community, whose package is lib, not `.` (the files' own directory holds
  // no manifest). Value: community.ts's doc comment by node_modules/.ctl/g1b-r2-expect.py (check_cli:
  // this workspace indexed by the built engine, projected by G1a's oracle).
  it('a package is read from a manifest two directories up', async () => {
    const ws = await workspace({
      'lib/pyproject.toml': '[project]\nname = "lib"\nversion = "0.1"\n',
      // BMO-225: a module holding only imports is a barrel, so a.py needs a statement of its own.
      'lib/sub/deep/a.py': 'from . import b\nY = b.X\n',
      'lib/sub/deep/b.py': 'X = 1\n',
    });
    const r = await cli(['analyze', ws]);
    expect(r.stdout).toContain(
      'lib/sub/deep/a.py:1:1 info community community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside); packages lib 2; top members by degree: lib/sub/deep/a.py 1, lib/sub/deep/b.py 1',
    );
  });
});

// Schema version 15 (ND-17, U6): the dogfood case. @x/b imports @x/a, a workspace package whose
// package.json points at a dist/ that was never built: module-not-found, which before U6 counted as
// third-party and passed. Now it is an unresolved-import warning, so analyze exits 3.
describe('cpg analyze: a first-party package that resolves to no file', () => {
  it('flags the import at warning and exits 3', async () => {
    const ws = await workspace({
      'package.json': '{"name":"root","private":true,"workspaces":["packages/*"]}',
      'packages/a/package.json': '{"name":"@x/a","main":"dist/index.js","types":"dist/index.d.ts"}',
      'packages/a/src/index.ts': 'export const v = 1;\n',
      'packages/b/package.json': '{"name":"@x/b","dependencies":{"@x/a":"workspace:*"}}',
      'packages/b/src/main.ts': "import { v } from '@x/a';\nexport const w = v;\n",
    });
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.FINDINGS);
    const body = only(r.stdout)['body'];
    if (!isRecord(body)) throw new Error('no body');
    expect(
      records(body['findings'])
        .filter((f) => f['ruleId'] === 'unresolved-import')
        .map((f) => [f['severity'], f['file'], f['message']]),
    ).toEqual([
      ['warning', 'packages/b/src/main.ts', 'unresolved import: v from @x/a (module-not-found)'],
    ]);
  });
});

// BMO-226 U-b (decisions 373, 400): duplicate-definition in cpg analyze (switch, severity, tally).
const CLAMP_FILES = {
  'src/a.ts': 'export function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
  'src/b.ts': 'function clamp(n: number): number {\n  return n < 0 ? 0 : n;\n}\n',
};

describe('cpg analyze: duplicate-definition (BMO-226)', () => {
  it('can be disabled in cpg.config.yaml: no finding and no skipped key', async () => {
    const ws = await workspace({
      ...CLAMP_FILES,
      'cpg.config.yaml':
        'version: 1\nanalyze:\n  rules:\n    duplicate-definition:\n      enabled: false\n',
    });
    const r = await cli(['analyze', '--format=json', ws]);
    expect(r.code).toBe(EXIT.OK);
    const body = only(r.stdout)['body'];
    if (!isRecord(body)) throw new Error('no body');
    const dupFindings = records(body['findings']).filter(
      (f) => f['ruleId'] === 'duplicate-definition',
    );
    expect(dupFindings).toEqual([]);
    const skipped = isRecord(body['skipped']) ? body['skipped'] : {};
    expect('duplicate-definition' in skipped).toBe(false);
  });

  it('severity overridden to warning reaches json and SARIF level warning, and exits 3', async () => {
    const ws = await workspace({
      ...CLAMP_FILES,
      'cpg.config.yaml':
        'version: 1\nanalyze:\n  rules:\n    duplicate-definition:\n      severity: warning\n',
    });
    const json = await cli(['analyze', '--format=json', ws]);
    expect(json.code).toBe(EXIT.FINDINGS);
    const body = only(json.stdout)['body'];
    if (!isRecord(body)) throw new Error('no body');
    expect(
      records(body['findings'])
        .filter((f) => f['ruleId'] === 'duplicate-definition')
        .map((f) => [f['severity'], f['file'], f['message']]),
    ).toEqual([
      [
        'warning',
        'src/a.ts',
        'duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.ts:1',
      ],
    ]);

    const sarif = await cli(['analyze', '--format=sarif', ws]);
    expect(sarif.code).toBe(EXIT.FINDINGS);
    const [run0] = records(only(sarif.stdout)['runs']);
    expect(
      records(run0?.['results']).filter((x) => x['ruleId'] === 'duplicate-definition'),
    ).toStrictEqual([
      {
        ruleId: 'duplicate-definition',
        ruleIndex: 11,
        level: 'warning',
        message: {
          text: 'duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.ts:1',
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: 'src/a.ts' },
              region: { startLine: 1, startColumn: 17, endLine: 1, endColumn: 22 },
            },
          },
        ],
      },
    ]);
  });

  it('prints the METHOD python-dunder tally line in text output when Python dunders are skipped', async () => {
    const ws = await workspace({
      'pkg/a.py': 'class A:\n    async def __aenter__(self):\n        return self\n',
      'pkg/b.py': 'class B:\n    async def __aenter__(self):\n        return self\n',
    });
    const r = await cli(['analyze', ws]);
    expect(r.code).toBe(EXIT.OK);
    // 2026-12-22: the runtime calls a dunder, so each class has an edge to its __aenter__ in the
    // function graph: 4 nodes, PageRank a = 0.0375 + 0.425 s with 2a + 2s = 1 (a 0.175439, s 0.324561),
    // every node in a top-5 list (centrality 4), and two 2-member communities.
    expect(r.stdout).toContain(
      'findings: 6 (import-cycle 0, hub 0, unresolved-import 0, size 0, unreachable-code 0, constant-condition 0, always-raises 0, centrality 4, community 2, undeclared-dependency 0, unused-dependency 0, duplicate-definition 0, unused-function 0, complexity 0)',
    );
    expect(r.stdout).toContain('skipped duplicate-definition: METHOD python-dunder=2');
  });
});

// Sprint 9D3 (9D2 stop-list): cpg analyze text output prints IMPORTS_PACKAGE skipped tallies.
describe('cpg analyze: IMPORTS_PACKAGE skipped tally in text output', () => {
  it('prints skipped undeclared-dependency: IMPORTS_PACKAGE manifest-error=1 when a manifest is not valid JSON', async () => {
    const ws = await workspace({
      'package.json': '{"name":"root","private":true,"workspaces":["a","b"]}',
      'a/package.json': '{"name":"a","version":"1.0.0","main":"index.ts"}',
      'a/index.ts': 'export const A = 1;\n',
      'b/package.json': '{"name":"b",\n',
      'b/x.ts': "import { A } from 'a';\nexport const B = A;\n",
    });
    const r = await cli(['analyze', ws]);
    expect(r.stdout).toContain('skipped undeclared-dependency: IMPORTS_PACKAGE manifest-error=1');
  });
});

/** The lines of unused-function: its findings and what it skipped. */
const about = (stdout: readonly string[]) =>
  stdout.filter((line) => / info unused-function |^skipped unused-function:/.test(line));

// Loop 14 decisions 655 and 665: unused-function reads the files the graph holds no code of, from the same root.
describe('cpg analyze: an exported function that nothing in the workspace uses', () => {
  const files = {
    'package.json': '{ "name": "app", "private": true, "main": "src/main.ts" }\n',
    'src/main.ts': "import { used } from './a';\nused();\n",
    'src/a.ts':
      'export function used() {}\nexport function lone() {}\nexport function tested() {}\n',
    'src/a.test.ts': "import { tested } from './a';\n",
  };
  const LONE =
    'src/a.ts:2:17 info unused-function exported but unused in this workspace: nothing imports lone, and no package entry point re-exports it';

  it('is a finding at info; one that only a test imports is counted', async () => {
    const r = await cli(['analyze', await workspace(files)]);
    expect(r.code).toBe(EXIT.OK);
    expect(about(r.stdout)).toEqual([LONE, 'skipped unused-function: METHOD exported-test-only=1']);
  });

  it('analyze.rules.unused-function.exported: false counts each as exported', async () => {
    const config = `version: 1\n${rules('    unused-function: { exported: false }')}\n`;
    const r = await cli(['analyze', await workspace({ ...files, 'cpg.config.yaml': config })]);
    expect(about(r.stdout)).toEqual(['skipped unused-function: METHOD exported=2']);
  });

  it('asks git as the host says, about the root', async () => {
    const asked: string[] = [];
    const failed: AskGit = (root) => {
      asked.push(root);
      return Promise.resolve({ paths: [], failure: 'git fell over' });
    };
    const ws = await workspace(files);
    const r = await cli(['analyze', ws], { trackedIgnored: failed });
    expect(asked).toEqual([ws]);
    expect(about(r.stdout)).toEqual(['skipped unused-function: METHOD exported-unread-file=2']);
  });
});
