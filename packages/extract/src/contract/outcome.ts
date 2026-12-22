// C-EXTRACT, the extractor's face: every failure is an outcome (I4, I25), and coverage is total over the
// schema's labels and edge types (I13, I14). Types only; see ../contract.ts.

import type { EdgeType, NodeLabel, SourceRange } from '@cpg/model';
import type { ExtractRequest } from './elements';
import type { ExtractedFile } from './extracted-file';
import type { GrammarId } from './syntax';

export type ExtractErrorCode =
  | 'root-type-mismatch'
  | 'grammar-unsupported'
  | 'tier-disabled'
  | 'budget-invalid'
  | 'path-not-relative'
  | 'adapter-missing'
  | 'internal';

/** Every failure is an outcome; extract never throws (I4) and never answers an unknown grammar empty (I25). */
export type ExtractOutcome =
  | { readonly kind: 'ok'; readonly file: ExtractedFile }
  | {
      readonly kind: 'truncated';
      readonly file: ExtractedFile;
      readonly truncation: {
        readonly limit: 'maxNodes' | 'maxDepth';
        readonly limitValue: number;
        readonly droppedAtNodeType: string;
        readonly droppedRange: SourceRange;
      };
    }
  | {
      readonly kind: 'failed';
      readonly error: {
        readonly code: ExtractErrorCode;
        readonly message: string;
        readonly path: string;
      };
    };

// ── Coverage (I13, I14) ──

export type Disposition =
  | { readonly state: 'emits'; readonly fromNodeTypes: readonly string[] }
  | {
      readonly state: 'not-mine';
      readonly owner:
        | 'filesystem-tier'
        | 'resolve-pass'
        | 'analysis-pass'
        | 'manifest-pass'
        | 'meta';
    }
  | {
      readonly state: 'declared-not-emitted';
      readonly reason: string;
      readonly trackingId: string;
    };

/**
 * One construct of the grammar that the adapter reads and does not emit, though a label it emits
 * might hold it (controller decision 201(b), an amendment of this type): declared-not-emitted at
 * the construct level, so a per-label `emits` does not hide it.
 */
export interface ConstructGap {
  /** Its name, unique within the manifest (`interface`, `multi-declarator variable statement`). */
  readonly construct: string;
  /** The grammar node types it is written as (`reason` says when only some of them are). */
  readonly nodeTypes: readonly string[];
  readonly reason: string;
  readonly trackingId: string;
}

/** Total over the 18 labels and 20 edge types: silence is unrepresentable (I13). */
export interface CoverageManifest {
  readonly contractVersion: string;
  readonly grammarId: GrammarId;
  readonly nodes: Readonly<Record<NodeLabel, Disposition>>;
  readonly edges: Readonly<Record<EdgeType, Disposition>>;
  /** The constructs read and not emitted, in a fixed order (decision 201(b)); absent: none declared. */
  readonly gaps?: readonly ConstructGap[];
}

export interface Extractor {
  readonly contractVersion: string;
  readonly grammars: readonly GrammarId[];
  coverage(grammarId: GrammarId): CoverageManifest;
  /** Synchronous and pure: no I/O (I2), deterministic (I3), never throws (I4). */
  extract(request: ExtractRequest): ExtractOutcome;
}
