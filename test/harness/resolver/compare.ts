// SEAT (U6c.3a, BMO-58; controller decision 143): what an oracle answer means for a site, and the
// per-kind ceiling and recall table.
import type { NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import type { RefKind } from '@cpg/resolve';

/** C-RESOLVE's RefKinds in its vocabulary order: every table has one row per kind, in this order. */
export const REF_KINDS: readonly RefKind[] = [
  'call',
  'import',
  'receiver',
  'receiver-type',
  'base',
];

/** One ref site the engine's resolve pass handled: the token the oracle is asked about. */
export interface HarnessSite {
  readonly file: WorkspacePath;
  /** 0-based row and UTF-16 column (RefSite.position). */
  readonly row: number;
  readonly column: number;
  readonly kind: RefKind;
  /** RefSite.nameParts joined with `.`. */
  readonly name: string;
}

/** What shipped for a site: its edge in the payload, or none (`unresolved`). */
export type ResolverAnswer =
  | {
      readonly status: 'resolved' | 'ambiguous';
      readonly target: string;
      /** The target's DEFINES source node; absent when no node DEFINES it. */
      readonly definition?: NodeLocation;
    }
  | { readonly status: 'external'; readonly target: string }
  | { readonly status: 'unresolved' | 'dynamic' };

/** One location an oracle reply named (LSP Location, or a LocationLink's target). */
export interface RawLocation {
  readonly uri: string;
  /** 0-based, the LSP range: a LocationLink's `targetSelectionRange`, else its or a Location's `range`. */
  readonly range: SourceRange;
}

export interface PlacedLocation {
  readonly uri: string;
  /** Present iff the location is inside the indexed workspace: the indexed file it names. */
  readonly filePath?: WorkspacePath;
  readonly range: SourceRange;
}

/** An oracle reply placed against the workspace: at least one location, or why there is none. */
export type OracleAnswer =
  | { readonly kind: 'answered'; readonly locations: readonly PlacedLocation[] }
  | {
      readonly kind: 'unanswered';
      readonly reason: 'empty' | 'import-binding' | 'error' | 'timeout' | 'unavailable';
    };

export type Verdict = 'agree' | 'disagree' | 'miss' | 'unconfirmed' | 'neither';

export interface SiteRow {
  readonly site: HarnessSite;
  readonly resolver: ResolverAnswer;
  readonly oracle: OracleAnswer;
  readonly verdict: Verdict;
}

export interface KindRow {
  readonly kind: RefKind;
  readonly sites: number;
  /** Sites with at least one inside location. */
  readonly inside: number;
  /** Sites whose resolver answer is `resolved`. */
  readonly resolved: number;
  /** Sites resolved AND `agree`. */
  readonly agreeing: number;
  readonly disagreements: number;
  /** inside / sites; null when sites is 0. */
  readonly ceiling: number | null;
  /** agreeing / inside; null when inside is 0. */
  readonly recall: number | null;
}

/**
 * Closed-interval overlap of two 0-based ranges, positions ordered by (row, column): false only when
 * one range ends strictly before the other starts. Touching ranges overlap, and a zero-width range
 * overlaps a range that holds its point, ends included.
 */
export function overlaps(_a: SourceRange, _b: SourceRange): boolean {
  throw new Error('SEAT: overlaps (U6c.3a)');
}

export interface PlaceContext {
  /** The workspace root's `file:` URI, no trailing slash (`pathToFileURL(root).href`). */
  readonly rootUri: string;
  /** The files the engine indexed. */
  readonly indexed: ReadonlySet<string>;
  /** The IMPORT nodes' ranges of each file (0-based). */
  readonly importRanges: ReadonlyMap<string, readonly SourceRange[]>;
}

/**
 * Places a raw reply's locations for `site`, in reply order. A location's `filePath` is the URI's
 * path below `rootUri + '/'`, percent-decoded, when it is in `indexed`; else it has none. A location
 * whose filePath is the site's own file and whose range overlaps one of that file's IMPORT ranges is
 * the site's own import binding, not an answer, and is dropped (resolve AGENTS.md readiness note).
 * No locations given: unanswered `empty`; all dropped: unanswered `import-binding`.
 */
export function placeAnswer(
  _site: HarnessSite,
  _locations: readonly RawLocation[],
  _ctx: PlaceContext,
): OracleAnswer {
  throw new Error('SEAT: placeAnswer (U6c.3a)');
}

/**
 * Decision 143. `inside` is the answer's locations that have a filePath.
 * - resolved: unanswered -> unconfirmed; some inside location in the definition's file overlaps its
 *   `nameRange ?? range` -> agree; else (no definition, outside only, or no overlap) -> disagree.
 * - external: unanswered -> unconfirmed; inside non-empty -> miss; else agree.
 * - ambiguous, unresolved, dynamic: inside non-empty -> miss; else neither.
 */
export function classify(_resolver: ResolverAnswer, _oracle: OracleAnswer): Verdict {
  throw new Error('SEAT: classify (U6c.3a)');
}

/** One KindRow per REF_KINDS entry, in that order, counting `rows` by `site.kind`. */
export function tabulate(_rows: readonly SiteRow[]): readonly KindRow[] {
  throw new Error('SEAT: tabulate (U6c.3a)');
}
