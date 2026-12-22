// ── The sealed set: resolution is a pass over every file, after every file is extracted (L-20, L-44) ──
//
// C-EXTRACT; this package owns the ExtractedFileSet brand (controller decision 88). Types only; see
// ../contract.ts.

import type { WorkspacePath } from '@cpg/model';
import type { ExtractedFile } from './extracted-file';
import type { RefSite } from './ref-site';

/** Not exported: only `sealExtractedFiles` (U6a.2-2) can mint an ExtractedFileSet. */
declare const SEALED: unique symbol;

export interface ExtractedFileSet {
  readonly [SEALED]: true;
  readonly files: ReadonlyMap<WorkspacePath, ExtractedFile>;
  /** Every file's ref sites, in (path, site id) order. */
  readonly refSites: readonly RefSite[];
}

export type SealOutcome =
  | { readonly kind: 'ok'; readonly set: ExtractedFileSet }
  | { readonly kind: 'failed'; readonly duplicatePaths: readonly string[] };

/** `sealExtractedFiles`' signature, for its implementation to satisfy. */
export type SealExtractedFiles = (files: Iterable<ExtractedFile>) => SealOutcome;

/** A resolve pass takes only a sealed set: "resolve while still walking" does not typecheck. */
export type ResolvePassEntry = (set: ExtractedFileSet) => unknown;
