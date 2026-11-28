// SEAT (U6c.3a, BMO-58): the report the owner reads, as JSON and as Markdown.
import type { KindRow, SiteRow } from './compare';
import type { EngineDegradation } from './engine-run';
import type { GoldenResult } from './golden';
import type { OracleStats } from './oracle';

export interface HarnessReport {
  readonly corpus: string;
  readonly root: string;
  readonly sourceRoots: 'auto' | readonly string[];
  /** The binary, the server it named at initialize, and decision 141's pin. */
  readonly oracle: { readonly command: string; readonly server: string; readonly pinned: string };
  readonly files: number;
  /** Python's per-kind ceiling table (acceptance 3); TypeScript is `unmeasured until U9`. */
  readonly kinds: readonly KindRow[];
  readonly disagreements: readonly SiteRow[];
  readonly degradation: { readonly engine: EngineDegradation; readonly oracle: OracleStats };
  /** Present for a golden corpus. */
  readonly golden?: GoldenResult;
  /** 1 when there is a disagreement or a golden problem, else 0. */
  readonly exitCode: 0 | 1;
}

/** `(x * 100).toFixed(1)` followed by `%`; `n/a` for null. */
export function percent(_x: number | null): string {
  throw new Error('SEAT: percent (U6c.3a)');
}

/** `<file>:<row + 1>:<column>`. */
export function siteLabel(_row: SiteRow): string {
  throw new Error('SEAT: siteLabel (U6c.3a)');
}

/**
 * The Markdown, lines joined by `\n`: each heading is followed by one empty line and each section
 * (the header's lines after the title included) ends with one, so the text ends with `\n`. A table row is `| ` + its cells joined by ` | ` + ` |`, its header followed by a row of `---`
 * cells. In this order:
 * - `# Resolver harness: <corpus>`, then a line `**PASS**` or `**FAIL**` (exitCode) followed by
 *   `: <n> disagreements`, and lines `root <root>`, `source roots <auto | a, b>`, `oracle <server>
 *   (<command>; pinned basedpyright <pinned>)`, `<files> files indexed`.
 * - `## Ceiling and recall`: a table `| language | kind | sites | oracle in workspace | ceiling |
 *   resolved | agreeing | recall | disagreements |`, one `python` row per kind (percent() for ceiling
 *   and recall), then `| typescript | all | unmeasured until U9 |` padded with empty cells to nine.
 * - `## Disagreements`: `none` or one line per row `- <siteLabel> <kind> \`<name>\`: resolver
 *   <target>, oracle <uri or filePath:row+1 of each location, joined by ', '>`.
 * - `## Degradation`: a table `| row | value |` with, in order, `resolution-health`, `degradedBatches`,
 *   `timedOutSites`, `backend restarts`, `backend`, `oracle timeouts`, `oracle restarts`,
 *   `oracle errors`.
 * - With golden: `## Golden`, a line `<listed> listed, <matched> matched, <missed> missed, <problems>
 *   problems, <oracle mismatches> oracle mismatches`, then one line per problem (`- <problem> <file>:<line>:<column> <kind> expected <target>[, got <got>]`; an unlisted one uses its row's
 *   siteLabel and kind, `got <got>`), then one line per oracle mismatch (`- oracle <file>:<line>:<column> <kind> expected <target>`).
 */
export function renderMarkdown(_report: HarnessReport): string {
  throw new Error('SEAT: renderMarkdown (U6c.3a)');
}
