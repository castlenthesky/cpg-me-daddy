// REAL (U6c.3a, BMO-58; controller decision 143): what an oracle answer means for a site, and the
// per-kind ceiling and recall table.
import {
  isWorkspacePath,
  type NodeLocation,
  type SourceRange,
  type WorkspacePath,
} from '@cpg/model';
import type { RefKind } from '@cpg/resolve';

/** C-RESOLVE's RefKinds in its vocabulary order: every table has one row per kind, in this order. */
const REF_KINDS: readonly RefKind[] = ['call', 'import', 'receiver', 'receiver-type', 'base'];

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

/**
 * `classify`'s answers, plus `stub-alias` (U6c.3c, decision 151d), which the harness gives a
 * `disagree` site when `isStubAlias` holds (stub-alias.ts).
 */
export type Verdict = 'agree' | 'disagree' | 'miss' | 'unconfirmed' | 'neither' | 'stub-alias';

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
  /** U6c.3c: sites whose verdict is `stub-alias`; in no other count's numerator. */
  readonly stubAliases: number;
  /** inside / sites; null when sites is 0. */
  readonly ceiling: number | null;
  /** agreeing / inside; null when inside is 0. */
  readonly recall: number | null;
}

function posLess(r1: number, c1: number, r2: number, c2: number): boolean {
  return r1 < r2 || (r1 === r2 && c1 < c2);
}

function decodeWorkspacePath(
  uri: string,
  prefix: string,
  indexed: ReadonlySet<string>,
): WorkspacePath | undefined {
  if (!uri.startsWith(prefix)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(uri.slice(prefix.length));
  } catch {
    return undefined;
  }
  return indexed.has(decoded) && isWorkspacePath(decoded) ? decoded : undefined;
}

/**
 * Closed-interval overlap of two 0-based ranges, positions ordered by (row, column): false only when
 * one range ends strictly before the other starts. Touching ranges overlap, and a zero-width range
 * overlaps a range that holds its point, ends included.
 */
export function overlaps(a: SourceRange, b: SourceRange): boolean {
  return (
    !posLess(a.endRow, a.endColumn, b.startRow, b.startColumn) &&
    !posLess(b.endRow, b.endColumn, a.startRow, a.startColumn)
  );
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
  site: HarnessSite,
  locations: readonly RawLocation[],
  ctx: PlaceContext,
): OracleAnswer {
  if (locations.length === 0) {
    return { kind: 'unanswered', reason: 'empty' };
  }
  const prefix = `${ctx.rootUri}/`;
  const ownImports = ctx.importRanges.get(site.file) ?? [];
  const placed: PlacedLocation[] = [];

  for (const loc of locations) {
    const filePath = decodeWorkspacePath(loc.uri, prefix, ctx.indexed);
    if (filePath === site.file && ownImports.some((imp) => overlaps(loc.range, imp))) {
      continue;
    }
    placed.push(
      filePath === undefined
        ? { uri: loc.uri, range: loc.range }
        : { uri: loc.uri, filePath, range: loc.range },
    );
  }

  if (placed.length === 0) {
    return { kind: 'unanswered', reason: 'import-binding' };
  }
  return { kind: 'answered', locations: placed };
}

/**
 * Decision 143. `inside` is the answer's locations that have a filePath.
 * - resolved: unanswered -> unconfirmed; some inside location in the definition's file overlaps its
 *   `nameRange ?? range` -> agree; else (no definition, outside only, or no overlap) -> disagree.
 * - external: unanswered -> unconfirmed; inside non-empty -> miss; else agree.
 * - ambiguous, unresolved, dynamic: inside non-empty -> miss; else neither.
 */
export function classify(resolver: ResolverAnswer, oracle: OracleAnswer): Verdict {
  const inside =
    oracle.kind === 'answered' ? oracle.locations.filter((loc) => loc.filePath !== undefined) : [];

  if (resolver.status === 'resolved') {
    if (oracle.kind === 'unanswered') return 'unconfirmed';
    const def = resolver.definition;
    if (def === undefined) return 'disagree';
    const targetRange = def.nameRange ?? def.range;
    return inside.some((loc) => loc.filePath === def.filePath && overlaps(loc.range, targetRange))
      ? 'agree'
      : 'disagree';
  }

  if (resolver.status === 'external') {
    if (oracle.kind === 'unanswered') return 'unconfirmed';
    return inside.length > 0 ? 'miss' : 'agree';
  }

  return inside.length > 0 ? 'miss' : 'neither';
}

/** One KindRow per REF_KINDS entry, in that order, counting `rows` by `site.kind`. */
export function tabulate(rows: readonly SiteRow[]): readonly KindRow[] {
  return REF_KINDS.map((kind) => {
    let sites = 0;
    let inside = 0;
    let resolved = 0;
    let agreeing = 0;
    let disagreements = 0;
    let stubAliases = 0;

    for (const row of rows) {
      if (row.site.kind !== kind) continue;
      sites += 1;
      if (
        row.oracle.kind === 'answered' &&
        row.oracle.locations.some((loc) => loc.filePath !== undefined)
      ) {
        inside += 1;
      }
      if (row.resolver.status === 'resolved') {
        resolved += 1;
        if (row.verdict === 'agree') {
          agreeing += 1;
        }
      }
      if (row.verdict === 'disagree') {
        disagreements += 1;
      }
      if (row.verdict === 'stub-alias') {
        stubAliases += 1;
      }
    }

    return {
      kind,
      sites,
      inside,
      resolved,
      agreeing,
      disagreements,
      stubAliases,
      ceiling: sites === 0 ? null : inside / sites,
      recall: inside === 0 ? null : agreeing / inside,
    };
  });
}
