// `cpg analyze`'s outputs (U6d.2, BMO-145; controller decision 157): text lines, the exit rule and a
// SARIF 2.1.0 log, each a pure function of one AnalyzeResult. run.ts writes them to stdout.

import type { AnalyzeResult, AnalyzeRuleId, FindingSeverity } from '@cpg/engine';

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
// SEAT
export function failsRun(_result: AnalyzeResult): boolean {
  throw new Error('SEAT: failsRun (U6d.2)');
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
 *    keys in code-unit order, `; ` between edge types. A rule with an empty tally has no line.
 */
// SEAT
export function analyzeTextLines(_result: AnalyzeResult): readonly string[] {
  throw new Error('SEAT: analyzeTextLines (U6d.2)');
}

/** SARIF's level for each severity (decision 157c). */
// REAL
export const SARIF_LEVEL: Readonly<Record<FindingSeverity, 'error' | 'warning' | 'note'>> = {
  error: 'error',
  warning: 'warning',
  info: 'note',
};

/** The OASIS SARIF 2.1.0 schema, the log's `$schema`. */
// REAL
export const SARIF_SCHEMA =
  'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json';

/** The SARIF 2.1.0 log `analyzeSarif` writes: the parts of the spec's log object it fills. */
export interface SarifLog {
  readonly $schema: string;
  readonly version: '2.1.0';
  readonly runs: readonly [SarifRun];
}

export interface SarifRun {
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
 *   `endColumn` = endColumn + 1 (the model's end is exclusive, as SARIF's endColumn is);
 * - `properties.skipped`: the result's `skipped` as it is.
 */
// SEAT
export function analyzeSarif(_result: AnalyzeResult, _version: string): SarifLog {
  throw new Error('SEAT: analyzeSarif (U6d.2)');
}
