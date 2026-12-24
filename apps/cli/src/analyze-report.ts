// `cpg analyze`'s outputs (U6d.2, BMO-145; controller decision 157): text lines, the exit rule and a
// SARIF 2.1.0 log, each a pure function of one AnalyzeResult. run.ts writes them to stdout.

import type {
  AnalyzeResult,
  AnalyzeRuleId,
  Finding,
  FindingConfidence,
  FindingCoverage,
  FindingSeverity,
  SkippedTally,
} from '@cpg/engine';
import { compareCodeUnits } from '@cpg/model';

/**
 * Every rule id `cpg analyze` knows, in AnalyzeRuleId's order, with its one-line description: the
 * SARIF rule's `shortDescription.text`. Total over AnalyzeRuleId, so a new rule id does not compile
 * until it has one.
 */
// REAL
export const RULE_DESCRIPTIONS: Readonly<Record<AnalyzeRuleId, string>> = {
  'import-cycle': 'Modules that import each other in a cycle',
  hub: 'Modules and methods with the most importers, imports, callers or callees',
  'unresolved-import': 'An import the resolver could not follow to a definition',
  size: 'Long parameter lists, large classes and large modules',
  'unreachable-code': "A statement no path from its function's entry reaches",
  'constant-condition': 'An if, elif or while whose condition is a literal',
  'always-raises': 'A function whose every path raises',
  centrality:
    'Modules, functions and classes ranked by PageRank, betweenness and in- and out-degree',
  community:
    'Communities of modules and of functions and classes, with their cohesion, packages and top members. Re-export-only barrels and shared foundations (modules with more importers than analyze.rules.community.foundation, 30 by default) are left out of the module communities, and one finding lists the foundations.',
  'undeclared-dependency': 'An import of a package its manifest does not require',
  'unused-dependency': 'An npm runtime dependency that no import of its package uses',
  'duplicate-definition': 'Functions with the same name and the same body in more than one module',
  'unused-function': 'A function that nothing outside the tests calls or uses',
  complexity: 'The functions with the highest cognitive complexity: the hardest to understand',
  'cd-depth': 'Lines that conditions not around them decide: an exit above can skip them',
};

/** The rule ids in RULE_DESCRIPTIONS order. */
// REAL
export const RULE_IDS: readonly AnalyzeRuleId[] = Object.keys(RULE_DESCRIPTIONS).filter(
  (id): id is AnalyzeRuleId => Object.hasOwn(RULE_DESCRIPTIONS, id),
);

/**
 * Whether the run exits 3 (decision 157a): some finding's severity is `warning` or `error`. An `info`
 * finding never fails the run; no finding at all does not either.
 */
// REAL
export function failsRun(result: AnalyzeResult): boolean {
  return result.findings.some(
    (finding) => finding.severity === 'warning' || finding.severity === 'error',
  );
}

/**
 * The text format (decision 157d), one string per stdout line:
 *
 * 1. one line per finding, in the result's order: `<file>:<line>:<col> <severity> <rule> <message>`,
 *    where `<line>` and `<col>` are the range's start, 1-based (`startRow + 1`, `startColumn + 1`);
 * 2. `findings: <total> (<rule> <n>, ...)`: the total, then each rule that ran (has a `skipped`
 *    entry) in RULE_IDS order with its finding count, 0 included; `findings: 0` alone when no rule
 *    ran;
 * 3. one line per rule that ran and skipped something, in RULE_IDS order:
 *    `skipped <rule>: <edge> <key>=<n> ...`, the edge types in code-unit order, and each edge type's
 *    keys in code-unit order, `; ` between edge types. Every SkippedTally edge type is printed:
 *    CALLS, CFG, IMPORTS, IMPORTS_PACKAGE, METHOD, REFERENCES and REQUIRES; a rule whose tally holds none of
 *    them, or only empty ones, has no line.
 */
// REAL
export function analyzeTextLines(result: AnalyzeResult): readonly string[] {
  const lines = result.findings.map(
    (finding) =>
      `${finding.file}:${finding.range.startRow + 1}:${finding.range.startColumn + 1} ${finding.severity} ${finding.ruleId} ${finding.message}`,
  );
  const ran = RULE_IDS.filter((id) => result.skipped[id] !== undefined);
  if (ran.length === 0) {
    lines.push('findings: 0');
  } else {
    const parts = ran.map((id) => {
      let count = 0;
      for (const finding of result.findings) if (finding.ruleId === id) count += 1;
      return `${id} ${count}`;
    });
    lines.push(`findings: ${result.findings.length} (${parts.join(', ')})`);
  }
  for (const id of RULE_IDS) {
    const tally = result.skipped[id];
    if (tally === undefined) continue;
    const text = tallyText(tally);
    if (text !== undefined) lines.push(`skipped ${id}: ${text}`);
  }
  return lines;
}

/** SARIF's level for each severity (decision 157c). */
// REAL
const SARIF_LEVEL: Readonly<Record<FindingSeverity, 'error' | 'warning' | 'note'>> = {
  error: 'error',
  warning: 'warning',
  info: 'note',
};

/** The OASIS SARIF 2.1.0 schema, the log's `$schema`. */
// REAL
const SARIF_SCHEMA =
  'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json';

/** The SARIF 2.1.0 log `analyzeSarif` writes: the parts of the spec's log object it fills. */
export interface SarifLog {
  readonly $schema: string;
  readonly version: '2.1.0';
  readonly runs: readonly [SarifRun];
}

interface SarifRun {
  readonly tool: {
    readonly driver: {
      readonly name: 'cpg';
      readonly version: string;
      readonly rules: readonly {
        readonly id: AnalyzeRuleId;
        readonly shortDescription: { readonly text: string };
      }[];
    };
  };
  /** The model's columns are UTF-16 code units (`@cpg/model` SourceRange). */
  readonly columnKind: 'utf16CodeUnits';
  readonly results: readonly SarifResult[];
  readonly properties: { readonly skipped: AnalyzeResult['skipped'] };
}

export interface SarifResult {
  readonly ruleId: AnalyzeRuleId;
  /** The rule's index in `tool.driver.rules`. */
  readonly ruleIndex: number;
  readonly level: 'error' | 'warning' | 'note';
  readonly message: { readonly text: string };
  readonly locations: readonly [
    {
      readonly physicalLocation: {
        readonly artifactLocation: { readonly uri: string };
        readonly region: {
          readonly startLine: number;
          readonly startColumn: number;
          readonly endLine: number;
          readonly endColumn: number;
        };
      };
    },
  ];
  /** Present only when the finding carries coverage (BMO-224) or confidence (loop 14 decision 657). */
  readonly properties?: {
    readonly coverage?: FindingCoverage;
    readonly confidence?: FindingConfidence;
  };
}

function sarifProperties({ coverage, confidence }: Finding): Pick<SarifResult, 'properties'> {
  if (coverage === undefined && confidence === undefined) return {};
  return {
    properties: {
      ...(coverage === undefined ? {} : { coverage }),
      ...(confidence === undefined ? {} : { confidence }),
    },
  };
}

/**
 * The SARIF 2.1.0 log of one result (decision 157c): `$schema` SARIF_SCHEMA, `version`
 * `'2.1.0'`, and one run:
 * - `tool.driver`: name `cpg`, `version`, and `rules`, one per RULE_IDS entry in that order, with
 *   its RULE_DESCRIPTIONS text as `shortDescription.text`, whether it ran or not;
 * - `columnKind`: `utf16CodeUnits`;
 * - `results`: one per finding in the result's order: `ruleId`, `ruleIndex`, `level` (SARIF_LEVEL),
 *   `message.text` the finding's message, and one `physicalLocation`: `artifactLocation.uri` the
 *   finding's root-relative file with each `/`-separated segment percent-encoded
 *   (encodeURIComponent), so it is a relative URI reference; `region` the finding's range made
 *   1-based: `startLine` = startRow + 1, `startColumn` = startColumn + 1, `endLine` = endRow + 1,
 *   `endColumn` = endColumn + 1 (the model's end is exclusive, as SARIF's endColumn is); and
 *   `properties: { coverage, confidence }`, each only when the finding carries it (no `properties` key
 *   when it carries neither; BMO-224, loop 14 decision 657);
 * - `properties.skipped`: the result's `skipped` as it is.
 */
// REAL
export function analyzeSarif(result: AnalyzeResult, version: string): SarifLog {
  return {
    $schema: SARIF_SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'cpg',
            version,
            rules: RULE_IDS.map((id) => ({
              id,
              shortDescription: { text: RULE_DESCRIPTIONS[id] },
            })),
          },
        },
        columnKind: 'utf16CodeUnits',
        results: result.findings.map((finding) => ({
          ruleId: finding.ruleId,
          ruleIndex: RULE_IDS.indexOf(finding.ruleId),
          level: SARIF_LEVEL[finding.severity],
          message: { text: finding.message },
          locations: sarifLocation(finding),
          ...sarifProperties(finding),
        })),
        properties: { skipped: result.skipped },
      },
    ],
  };
}

/**
 * Every SkippedTally edge type. The assignment is total over that type, so a key added later fails
 * here until tallyText prints it.
 */
const SKIPPED_EDGE: Record<keyof SkippedTally, true> = {
  CALLS: true,
  CFG: true,
  IMPORTS: true,
  IMPORTS_PACKAGE: true,
  METHOD: true,
  REFERENCES: true,
  REQUIRES: true,
};

function isSkippedEdge(edge: string): edge is keyof SkippedTally {
  return Object.hasOwn(SKIPPED_EDGE, edge);
}

/** `CALLS ambiguous=4 external=7; IMPORTS unknown=1`, or undefined when nothing was skipped. */
function tallyText(tally: SkippedTally): string | undefined {
  const parts: string[] = [];
  for (const edge of Object.keys(tally).toSorted(compareCodeUnits)) {
    if (!isSkippedEdge(edge)) continue;
    const counts = tally[edge];
    if (counts === undefined) continue;
    const pairs: string[] = [];
    for (const key of Object.keys(counts).toSorted(compareCodeUnits)) {
      const n = counts[key];
      if (n === undefined) continue;
      pairs.push(`${key}=${n}`);
    }
    if (pairs.length === 0) continue;
    parts.push(`${edge} ${pairs.join(' ')}`);
  }
  return parts.length === 0 ? undefined : parts.join('; ');
}

/** A root-relative file as a relative URI reference: each segment percent-encoded, slashes kept. */
function sarifUri(file: string): string {
  return file
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function sarifLocation(finding: Finding): SarifResult['locations'] {
  return [
    {
      physicalLocation: {
        artifactLocation: { uri: sarifUri(finding.file) },
        region: {
          startLine: finding.range.startRow + 1,
          startColumn: finding.range.startColumn + 1,
          endLine: finding.range.endRow + 1,
          endColumn: finding.range.endColumn + 1,
        },
      },
    },
  ];
}
