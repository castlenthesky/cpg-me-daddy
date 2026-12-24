// `cpg analyze`'s outputs, from controller decision 157 (a: exit 3 on a warning or an error, never
// on info; c: SARIF 2.1.0, one run, the driver's rules, one result per finding, a 1-based region; d:
// one text line per finding, then counts per rule and the skipped tallies) and the stubs' doc
// comments. The model's ranges are zero-based rows and UTF-16 columns with an exclusive end
// (`@cpg/model` SourceRange), and SARIF's lines and columns are 1-based with an exclusive
// endColumn (SARIF 2.1.0 §3.30), so every region is the range plus one. Every expected value is
// written out here, never read back from the code.
// L5a (U11.6.1 part 1): three flow rules follow size in AnalyzeRuleId order, unreachable-code,
// constant-condition and always-raises (types.ts), each with the descriptor text analyze-report.ts's
// RULE_DESCRIPTIONS gives it; their `no-tier` tally is under the edge type `CFG` (types.ts
// SkippedTally), which prints between CALLS and IMPORTS in code-unit order (analyzeTextLines' doc).
// G1a (BMO-215): centrality follows always-raises in AnalyzeRuleId order, so its SARIF ruleIndex is 7
// and every earlier rule keeps its index; its descriptor is analyze-report.ts's RULE_DESCRIPTIONS text.
// G1b (BMO-216): community follows centrality, so its ruleIndex is 8, the same way.

import type { AnalyzeResult, AnalyzeRuleId, Finding, FindingSeverity } from '@cpg/engine';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  RULE_DESCRIPTIONS,
  RULE_IDS,
  analyzeSarif,
  analyzeTextLines,
  failsRun,
  type SarifResult,
} from './analyze-report';

const SCHEMA = 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json';

function workspacePath(file: string): WorkspacePath {
  if (!isWorkspacePath(file)) throw new Error(`not a workspace path: ${file}`);
  return file;
}

/** A finding at a zero-based range; `nodeIds` do not reach any output. */
function finding(
  ruleId: AnalyzeRuleId,
  severity: FindingSeverity,
  file: string,
  [startRow, startColumn, endRow, endColumn]: readonly [number, number, number, number],
  message: string,
): Finding {
  return {
    ruleId,
    severity,
    message,
    file: workspacePath(file),
    range: { startRow, startColumn, endRow, endColumn },
    nodeIds: [`${file}#n`],
  };
}

const sev = (...severities: FindingSeverity[]): AnalyzeResult => ({
  findings: severities.map((s, i) => finding('hub', s, `f${String(i)}.py`, [0, 0, 0, 1], 'm')),
  skipped: { hub: {} },
});

// Not in compareFindings order on purpose: the outputs keep the result's own order. The counts per
// rule differ (2, 3, 0, 1) and their first appearance (size, import-cycle, hub) is not RULE_IDS
// order. Tally keys are inserted out of code-unit order, and (round two, review 1) the rules'
// tallies out of RULE_IDS order.
const MIXED: AnalyzeResult = {
  findings: [
    finding('size', 'warning', 'a.py', [2, 4, 2, 5], 'long parameter list: f has 8 parameters'),
    finding('import-cycle', 'warning', 'a.py', [0, 0, 0, 15], 'import cycle: a.py -> b.py -> a.py'),
    finding('hub', 'info', 'b.py', [0, 0, 9, 0], 'module b.py: fan-in 6 (modules that import it)'),
    finding('hub', 'info', 'b.py', [0, 0, 9, 0], 'module b.py: fan-out 5 (modules it imports)'),
    finding('import-cycle', 'error', 'pkg/c d.py', [6, 10, 8, 30], 'import cycle: pkg/c d.py'),
    finding('hub', 'info', 'pkg/e.py', [3, 8, 3, 11], 'method run: fan-in 5 (distinct callers)'),
  ],
  skipped: {
    size: {},
    hub: { IMPORTS: { unknown: 1 }, CALLS: { external: 7, ambiguous: 4 } },
    'unresolved-import': {},
    'import-cycle': { IMPORTS: { 'no-edge': 3, external: 2 } },
  },
};

describe('failsRun (decision 157a)', () => {
  it.each([
    ['no finding', sev(), false],
    ['one info', sev('info'), false],
    ['three infos', sev('info', 'info', 'info'), false],
    ['one warning', sev('warning'), true],
    ['one error', sev('error'), true],
    ['a warning after infos', sev('info', 'info', 'warning'), true],
    ['an error before infos', sev('error', 'info', 'info'), true],
    ['a warning between infos', sev('info', 'warning', 'info'), true],
  ])('%s: %s', (_name, result, fails) => {
    expect(failsRun(result)).toBe(fails);
  });
});

describe('analyzeTextLines (decision 157d)', () => {
  it('one line per finding in the result order, 1-based, then the counts and the tallies', () => {
    expect(analyzeTextLines(MIXED)).toEqual([
      'a.py:3:5 warning size long parameter list: f has 8 parameters',
      'a.py:1:1 warning import-cycle import cycle: a.py -> b.py -> a.py',
      'b.py:1:1 info hub module b.py: fan-in 6 (modules that import it)',
      'b.py:1:1 info hub module b.py: fan-out 5 (modules it imports)',
      'pkg/c d.py:7:11 error import-cycle import cycle: pkg/c d.py',
      'pkg/e.py:4:9 info hub method run: fan-in 5 (distinct callers)',
      'findings: 6 (import-cycle 2, hub 3, unresolved-import 0, size 1)',
      'skipped import-cycle: IMPORTS external=2 no-edge=3',
      'skipped hub: CALLS ambiguous=4 external=7; IMPORTS unknown=1',
    ]);
  });

  it('no rule ran: the count line alone', () => {
    expect(analyzeTextLines({ findings: [], skipped: {} })).toEqual(['findings: 0']);
  });

  it('a rule that did not run has no count; an empty edge record and an empty tally no text', () => {
    const result: AnalyzeResult = {
      findings: [finding('size', 'warning', 'z.py', [11, 0, 11, 2], 'large module: z.py')],
      skipped: {
        size: {},
        'import-cycle': { IMPORTS: {} },
        hub: { CALLS: {}, IMPORTS: { 'no-definer': 2 } },
      },
    };
    expect(analyzeTextLines(result)).toEqual([
      'z.py:12:1 warning size large module: z.py',
      'findings: 1 (import-cycle 0, hub 0, size 1)',
      'skipped hub: IMPORTS no-definer=2',
    ]);
  });
});

describe('analyzeTextLines: the flow rules (L5a)', () => {
  // The flow rules' tallies inserted out of RULE_IDS order; one holds CFG beside IMPORTS, so CFG's
  // place in code-unit order (after CALLS, before IMPORTS) shows.
  it('their counts after size, in RULE_IDS order; a CFG no-tier tally its own line', () => {
    const result: AnalyzeResult = {
      findings: [
        finding(
          'always-raises',
          'info',
          'a.py',
          [0, 4, 0, 8],
          'always raises: every path through f ends in a raise',
        ),
        finding(
          'unreachable-code',
          'warning',
          'a.py',
          [6, 4, 6, 9],
          'unreachable code in g: no path from its entry reaches this expression',
        ),
        finding(
          'always-raises',
          'info',
          'b.py',
          [2, 4, 2, 5],
          'always raises: every path through h ends in a raise',
        ),
      ],
      skipped: {
        'always-raises': { CFG: { 'no-tier': 3 } },
        size: {},
        'constant-condition': { CFG: {} },
        'unreachable-code': { IMPORTS: { x: 1 }, CFG: { 'no-tier': 2 }, CALLS: { y: 4 } },
      },
    };
    expect(analyzeTextLines(result)).toEqual([
      'a.py:1:5 info always-raises always raises: every path through f ends in a raise',
      'a.py:7:5 warning unreachable-code unreachable code in g: no path from its entry reaches this expression',
      'b.py:3:5 info always-raises always raises: every path through h ends in a raise',
      'findings: 3 (size 0, unreachable-code 1, constant-condition 0, always-raises 2)',
      'skipped unreachable-code: CALLS y=4; CFG no-tier=2; IMPORTS x=1',
      'skipped always-raises: CFG no-tier=3',
    ]);
  });
});

// BMO-226 U-b (decision 400): duplicate-definition's count comes last, and its METHOD python-dunder
// tally prints as `skipped duplicate-definition: METHOD python-dunder=<n>` when n >= 1.
describe('analyzeTextLines: duplicate-definition (BMO-226)', () => {
  it('count comes last after unused-dependency, and METHOD python-dunder prints its tally line', () => {
    expect(
      analyzeTextLines({
        findings: [],
        skipped: {
          'duplicate-definition': { METHOD: { 'python-dunder': 2 } },
          'unused-dependency': {},
        },
      }),
    ).toEqual([
      'findings: 0 (unused-dependency 0, duplicate-definition 0)',
      'skipped duplicate-definition: METHOD python-dunder=2',
    ]);
    expect(analyzeTextLines({ findings: [], skipped: { 'duplicate-definition': {} } })).toEqual([
      'findings: 0 (duplicate-definition 0)',
    ]);
    expect(
      analyzeTextLines({
        findings: [],
        skipped: {
          'duplicate-definition': {
            METHOD: { 'python-dunder': 5 },
            CALLS: { external: 1 },
            CFG: { 'no-tier': 3 },
          },
        },
      }),
    ).toEqual([
      'findings: 0 (duplicate-definition 0)',
      'skipped duplicate-definition: CALLS external=1; CFG no-tier=3; METHOD python-dunder=5',
    ]);
  });
});

// Sprint 9D3 (9D2 stop-list): tallyText prints every SkippedTally edge type in code-unit order,
// IMPORTS_PACKAGE and REQUIRES included, and drops empty edge records.
describe('analyzeTextLines: IMPORTS_PACKAGE, REQUIRES and all six edge types', () => {
  it('prints IMPORTS_PACKAGE and REQUIRES tallies with keys in code-unit order', () => {
    expect(
      analyzeTextLines({
        findings: [],
        skipped: {
          'undeclared-dependency': {
            IMPORTS_PACKAGE: { 'no-manifest': 2, 'manifest-error': 1 },
          },
          'unused-dependency': { REQUIRES: { unlocated: 3 } },
        },
      }),
    ).toEqual([
      'findings: 0 (undeclared-dependency 0, unused-dependency 0)',
      'skipped undeclared-dependency: IMPORTS_PACKAGE manifest-error=1 no-manifest=2',
      'skipped unused-dependency: REQUIRES unlocated=3',
    ]);
  });

  it('prints no skipped line when IMPORTS_PACKAGE and REQUIRES records are empty', () => {
    expect(
      analyzeTextLines({
        findings: [],
        skipped: {
          'undeclared-dependency': { IMPORTS_PACKAGE: {} },
          'unused-dependency': { REQUIRES: {} },
        },
      }),
    ).toEqual(['findings: 0 (undeclared-dependency 0, unused-dependency 0)']);
  });

  it('prints all seven SkippedTally edge types in code-unit order regardless of input order', () => {
    expect(
      analyzeTextLines({
        findings: [],
        skipped: {
          'duplicate-definition': {
            REQUIRES: { a: 1 },
            REFERENCES: { g: 7 },
            METHOD: { b: 2 },
            IMPORTS_PACKAGE: { c: 3 },
            IMPORTS: { d: 4 },
            CFG: { e: 5 },
            CALLS: { f: 6 },
          },
        },
      }),
    ).toEqual([
      'findings: 0 (duplicate-definition 0)',
      'skipped duplicate-definition: CALLS f=6; CFG e=5; IMPORTS d=4; IMPORTS_PACKAGE c=3; METHOD b=2; REFERENCES g=7; REQUIRES a=1',
    ]);
  });
});

/** The one result's location, as decision 157c writes it. */
const located = (
  uri: string,
  [startLine, startColumn, endLine, endColumn]: readonly [number, number, number, number],
): SarifResult['locations'] => [
  {
    physicalLocation: {
      artifactLocation: { uri },
      region: { startLine, startColumn, endLine, endColumn },
    },
  },
];

describe('analyzeSarif (decision 157c)', () => {
  it('one run: the driver with every rule, one result per finding, the tallies in properties', () => {
    const log = analyzeSarif(MIXED, '9.8.7');
    expect(log).toStrictEqual({
      $schema: SCHEMA,
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'cpg',
              version: '9.8.7',
              rules: [
                {
                  id: 'import-cycle',
                  shortDescription: { text: RULE_DESCRIPTIONS['import-cycle'] },
                },
                { id: 'hub', shortDescription: { text: RULE_DESCRIPTIONS.hub } },
                {
                  id: 'unresolved-import',
                  shortDescription: { text: RULE_DESCRIPTIONS['unresolved-import'] },
                },
                { id: 'size', shortDescription: { text: RULE_DESCRIPTIONS.size } },
                {
                  id: 'unreachable-code',
                  shortDescription: {
                    text: "A statement no path from its function's entry reaches",
                  },
                },
                {
                  id: 'constant-condition',
                  shortDescription: { text: 'An if, elif or while whose condition is a literal' },
                },
                {
                  id: 'always-raises',
                  shortDescription: { text: 'A function whose every path raises' },
                },
                {
                  id: 'centrality',
                  shortDescription: {
                    text: 'Modules, functions and classes ranked by PageRank, betweenness and in- and out-degree',
                  },
                },
                {
                  id: 'community',
                  shortDescription: {
                    text: 'Communities of modules and of functions and classes, with their cohesion, packages and top members. Re-export-only barrels and shared foundations (modules with more importers than analyze.rules.community.foundation, 30 by default) are left out of the module communities, and one finding lists the foundations.',
                  },
                },
                {
                  id: 'undeclared-dependency',
                  shortDescription: {
                    text: 'An import of a package its manifest does not require',
                  },
                },
                {
                  id: 'unused-dependency',
                  shortDescription: {
                    text: 'An npm runtime dependency that no import of its package uses',
                  },
                },
                {
                  id: 'duplicate-definition',
                  shortDescription: {
                    text: 'Functions with the same name and the same body in more than one module',
                  },
                },
                {
                  id: 'unused-function',
                  shortDescription: {
                    text: 'A function that nothing outside the tests calls or uses',
                  },
                },
                {
                  id: 'complexity',
                  shortDescription: {
                    text: 'The functions with the highest cognitive complexity: the hardest to understand',
                  },
                },
                {
                  id: 'cd-depth',
                  shortDescription: {
                    text: 'Lines that conditions not around them decide: an exit above can skip them',
                  },
                },
              ],
            },
          },
          columnKind: 'utf16CodeUnits',
          results: [
            {
              ruleId: 'size',
              ruleIndex: 3,
              level: 'warning',
              message: { text: 'long parameter list: f has 8 parameters' },
              locations: located('a.py', [3, 5, 3, 6]),
            },
            {
              ruleId: 'import-cycle',
              ruleIndex: 0,
              level: 'warning',
              message: { text: 'import cycle: a.py -> b.py -> a.py' },
              locations: located('a.py', [1, 1, 1, 16]),
            },
            {
              ruleId: 'hub',
              ruleIndex: 1,
              level: 'note',
              message: { text: 'module b.py: fan-in 6 (modules that import it)' },
              locations: located('b.py', [1, 1, 10, 1]),
            },
            {
              ruleId: 'hub',
              ruleIndex: 1,
              level: 'note',
              message: { text: 'module b.py: fan-out 5 (modules it imports)' },
              locations: located('b.py', [1, 1, 10, 1]),
            },
            {
              ruleId: 'import-cycle',
              ruleIndex: 0,
              level: 'error',
              message: { text: 'import cycle: pkg/c d.py' },
              locations: located('pkg/c%20d.py', [7, 11, 9, 31]),
            },
            {
              ruleId: 'hub',
              ruleIndex: 1,
              level: 'note',
              message: { text: 'method run: fan-in 5 (distinct callers)' },
              locations: located('pkg/e.py', [4, 9, 4, 12]),
            },
          ],
          properties: {
            skipped: {
              'import-cycle': { IMPORTS: { 'no-edge': 3, external: 2 } },
              hub: { IMPORTS: { unknown: 1 }, CALLS: { external: 7, ambiguous: 4 } },
              'unresolved-import': {},
              size: {},
            },
          },
        },
      ],
    });
  });

  it('no finding: an empty results list, and every rule still listed', () => {
    const log = analyzeSarif({ findings: [], skipped: {} }, '0.0.1');
    const [run] = log.runs;
    expect(run.results).toStrictEqual([]);
    expect(run.properties).toStrictEqual({ skipped: {} });
    expect(run.tool.driver.rules.map((r) => r.id)).toEqual([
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
    ]);
    expect(run.tool.driver.version).toBe('0.0.1');
  });

  // G1a: centrality is the eighth rule, so its result's ruleIndex is 7; info is a SARIF note.
  it('a centrality finding: ruleIndex 7, info as note', () => {
    const ranked = finding(
      'centrality',
      'info',
      'a.py',
      [0, 0, 8, 0],
      'module a.py: pagerank 0.5 (#1)',
    );
    const [run] = analyzeSarif({ findings: [ranked], skipped: {} }, '0.0.1').runs;
    expect(run.results.map((x) => [x.ruleId, x.ruleIndex, x.level])).toEqual([
      ['centrality', 7, 'note'],
    ]);
  });

  // G1b: community is the ninth rule, so its result's ruleIndex is 8; a warning stays a warning.
  it('a community finding: ruleIndex 8, its severity as the level', () => {
    const grouped = finding(
      'community',
      'warning',
      'a.py',
      [0, 0, 8, 0],
      'community 1 of 1 (modules): 2 modules, cohesion 1 (1 of 1 edges inside)',
    );
    const [run] = analyzeSarif({ findings: [grouped], skipped: {} }, '0.0.1').runs;
    expect(run.results.map((x) => [x.ruleId, x.ruleIndex, x.level])).toEqual([
      ['community', 8, 'warning'],
    ]);
  });

  // BMO-226 U-b: duplicate-definition is the twelfth rule, so its ruleIndex is 11.
  it('a duplicate-definition finding: ruleIndex 11, info as note and warning as warning', () => {
    const dupInfo = finding(
      'duplicate-definition',
      'info',
      'src/a.ts',
      [0, 16, 0, 21],
      'duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.ts:1',
    );
    const dupWarn = finding(
      'duplicate-definition',
      'warning',
      'src/a.ts',
      [0, 16, 0, 21],
      'duplicate definition: clamp has the same body in 2 places: src/a.ts:1, src/b.ts:1',
    );
    const [run] = analyzeSarif({ findings: [dupInfo, dupWarn], skipped: {} }, '0.0.1').runs;
    expect(run.results.map((x) => [x.ruleId, x.ruleIndex, x.level])).toEqual([
      ['duplicate-definition', 11, 'note'],
      ['duplicate-definition', 11, 'warning'],
    ]);
  });

  it.each([
    ['a/b.py', 'a/b.py'],
    ['dir with space/x.py', 'dir%20with%20space/x.py'],
    ['odd/#1%.py', 'odd/%231%25.py'],
    ['ü/ö.py', '%C3%BC/%C3%B6.py'],
    ['q?.py', 'q%3F.py'],
  ])('%s is the relative URI reference %s', (file, uri) => {
    const log = analyzeSarif(
      { findings: [finding('size', 'error', file, [0, 1, 2, 3], 'm')], skipped: { size: {} } },
      '1.0.0',
    );
    const [result] = log.runs[0].results;
    expect(result?.locations[0].physicalLocation.artifactLocation).toStrictEqual({ uri });
    expect(result?.locations[0].physicalLocation.region).toStrictEqual({
      startLine: 1,
      startColumn: 2,
      endLine: 3,
      endColumn: 4,
    });
  });

  it('survives JSON as it is: every value is plain data', () => {
    const log = analyzeSarif(MIXED, '9.8.7');
    expect(JSON.parse(JSON.stringify(log))).toStrictEqual(log);
  });

  // SARIF 2.1.0's required properties, checked by hand from the spec (no schema validator is
  // allowed in an app test): sarifLog.version and runs; run.tool; tool.driver; driver.name;
  // result.message with text; reportingDescriptor.id; a region's line and column numbers >= 1.
  it("has the spec's required properties, and 1-based regions", () => {
    const [run] = analyzeSarif(MIXED, '9.8.7').runs;
    const problems: string[] = [];
    for (const rule of run.tool.driver.rules) {
      if (!RULE_IDS.includes(rule.id)) problems.push(`rule ${rule.id} is not a rule id`);
      if (rule.shortDescription.text.length === 0) problems.push(`rule ${rule.id}: no text`);
    }
    for (const result of run.results) {
      if (run.tool.driver.rules[result.ruleIndex]?.id !== result.ruleId) {
        problems.push(`ruleIndex ${String(result.ruleIndex)} is not ${result.ruleId}`);
      }
      const { region, artifactLocation } = result.locations[0].physicalLocation;
      for (const [key, n] of Object.entries(region)) {
        if (!Number.isInteger(n) || n < 1) problems.push(`${key} ${String(n)} is not 1-based`);
      }
      if (artifactLocation.uri.startsWith('/')) problems.push(`${artifactLocation.uri} absolute`);
    }
    expect(problems).toEqual([]);
  });

  // catches: the SARIF writer dropping coverage
  it('SARIF carries coverage', () => {
    const withCoverage: Finding = {
      ...finding(
        'centrality',
        'info',
        'a.py',
        [0, 4, 0, 5],
        'function f: pagerank 0.5 (#1) (4 functions and classes); calls in functions: 3 of 8 resolved (0.375), 1 external (0.125)',
      ),
      coverage: { seen: 3, total: 8, unit: 'calls in functions' },
    };
    const withoutCoverage = finding(
      'centrality',
      'info',
      'a.py',
      [0, 0, 8, 0],
      'module a.py: pagerank 0.5 (#1) (2 modules)',
    );
    const [run] = analyzeSarif(
      { findings: [withCoverage, withoutCoverage], skipped: {} },
      '0.0.1',
    ).runs;
    expect(run.results).toStrictEqual([
      {
        ruleId: 'centrality',
        ruleIndex: 7,
        level: 'note',
        message: { text: withCoverage.message },
        locations: located('a.py', [1, 5, 1, 6]),
        properties: { coverage: { seen: 3, total: 8, unit: 'calls in functions' } },
      },
      {
        ruleId: 'centrality',
        ruleIndex: 7,
        level: 'note',
        message: { text: withoutCoverage.message },
        locations: located('a.py', [1, 1, 9, 1]),
      },
    ]);
    const second = run.results[1];
    expect(second !== undefined && 'properties' in second).toBe(false);
  });

  // Loop 14 decision 657. catches: the SARIF writer dropping confidence, or writing it only beside coverage
  it('SARIF carries confidence, beside coverage and alone', () => {
    const confidence = {
      low: ['callers' as const],
      callers: {
        known: 1,
        more: 3,
        named: 4,
        candidates: 4,
        ambiguous: 0,
        resolved: 2,
        reach: 2,
      },
      file: { total: 9, unresolved: 5, ambiguous: 0 },
    };
    const coverage = { seen: 4, total: 9, unit: 'calls' as const };
    const row = finding('hub', 'info', 'a.py', [0, 4, 0, 5], 'method f: fan-in at least 1');
    const [run] = analyzeSarif(
      {
        findings: [
          { ...row, coverage, confidence },
          { ...row, confidence },
        ],
        skipped: {},
      },
      '0.0.1',
    ).runs;
    expect(run.results.map((r) => r.properties)).toStrictEqual([
      { coverage, confidence },
      { confidence },
    ]);
  });
});

describe('RULE_DESCRIPTIONS', () => {
  it('names every v1 rule (BMO-144), in AnalyzeRuleId order, each with a description', () => {
    expect(RULE_IDS).toEqual([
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
    ]);
    for (const id of RULE_IDS) expect(RULE_DESCRIPTIONS[id].length).toBeGreaterThan(0);
    // BMO-226 U-b: duplicate-definition's descriptor, as analyze-report.ts writes it.
    expect(RULE_DESCRIPTIONS['duplicate-definition']).toBe(
      'Functions with the same name and the same body in more than one module',
    );
    // Loop 13 decision 625: unused-function's descriptor.
    expect(RULE_DESCRIPTIONS['unused-function']).toBe(
      'A function that nothing outside the tests calls or uses',
    );
    // Loop 14 decision 647: complexity's descriptor.
    expect(RULE_DESCRIPTIONS.complexity).toBe(
      'The functions with the highest cognitive complexity: the hardest to understand',
    );
    // Loop 14 decision 651: cd-depth's descriptor.
    expect(RULE_DESCRIPTIONS['cd-depth']).toBe(
      'Lines that conditions not around them decide: an exit above can skip them',
    );
    // G1a: centrality's descriptor, as analyze-report.ts writes it.
    expect(RULE_DESCRIPTIONS.centrality).toBe(
      'Modules, functions and classes ranked by PageRank, betweenness and in- and out-degree',
    );
    // G1b / BMO-225: community's descriptor, as analyze-report.ts writes it.
    expect(RULE_DESCRIPTIONS.community).toBe(
      'Communities of modules and of functions and classes, with their cohesion, packages and top members. Re-export-only barrels and shared foundations (modules with more importers than analyze.rules.community.foundation, 30 by default) are left out of the module communities, and one finding lists the foundations.',
    );
    // L5a: the flow rules' descriptors, as analyze-report.ts writes them.
    expect([
      RULE_DESCRIPTIONS['unreachable-code'],
      RULE_DESCRIPTIONS['constant-condition'],
      RULE_DESCRIPTIONS['always-raises'],
    ]).toEqual([
      "A statement no path from its function's entry reaches",
      'An if, elif or while whose condition is a literal',
      'A function whose every path raises',
    ]);
  });
});
