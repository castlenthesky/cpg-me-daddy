// C-EXTRACT, what goes in and what is written: the request, and the nodes, SYMBOLs and edges a file gives.
// This package owns FileOwnedLabel, PropertyValue, EndpointRef and EdgeElement (controller decision 88).
// Types only; see ../contract.ts.

import type { EdgeType, NodeLabel, SourceRange, WorkspacePath } from '@cpg/model';
import type { GrammarId, SyntaxNode } from './syntax';

// ── The request ──

/** The labels a file-owned node may carry. Naming any other label does not compile (I8). */
// L2c (BMO-159, decision 231): decision 225's guard is lifted on purpose for exactly the statement
// tier's four labels (STATEMENT, CONTROL_STRUCTURE, RETURN, METHOD_RETURN), which the extractor writes.
export type FileOwnedLabel = Exclude<
  NodeLabel,
  'DIRECTORY' | 'FILE' | 'SYMBOL' | 'COMMUNITY' | 'TAG' | 'META_DATA' | 'MANIFEST' | 'PACKAGE'
>;

/**
 * Lets a future expression pass be additive (ND-10). `cfg` is the statement tier (ND-14): each walked
 * METHOD's statements, METHOD_RETURN, CONTAINS, CFG and HAS_CALL (L2c).
 */
export type Tier = 'structural' | 'cfg' | 'expression';

export interface ExtractRequest {
  readonly path: WorkspacePath;
  readonly grammarId: GrammarId;
  readonly root: SyntaxNode;
  /** The owning file's content hash. It travels onto every element and NEVER enters an id (I6). */
  readonly revision_id: string;
  readonly lineCount: number;
  /**
   * The expression tier is off unless asked for (I16). The statement tier (`cfg`) is on unless
   * `cfg: false` (L2c, decision 231; the config key that sets it is L2d's): off, the file is the graph
   * without it, byte for byte.
   */
  readonly tiers?: { readonly expression?: boolean; readonly cfg?: boolean };
  /** No hidden default: an absent limit is no limit (I17). */
  readonly budget?: { readonly maxNodes?: number; readonly maxDepth?: number };
}

// ── The elements ──

/** Mirrors model's PropertyType. */
export type PropertyValue = string | number | boolean | readonly string[];

export interface NodeElement {
  readonly label: FileOwnedLabel;
  /** `makeNodeId` form, so it starts `file:<path>:` (I6). */
  readonly id: string;
  /** Always the request's path (I5). */
  readonly file: WorkspacePath;
  readonly revision_id: string;
  readonly tier: Tier;
  /** 0-based; the store's write op formats the schema's `range` string with `formatRange`. */
  readonly range: SourceRange;
  readonly nameRange?: SourceRange;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}

/** A SYMBOL, in its own channel: a per-file replace never sweeps a symbol another file points at. */
export interface SymbolElement {
  /** `makeSymbolFqn` form; unique within the file (I7). */
  readonly fqn: string;
  readonly origin: 'local' | 'external' | 'builtin';
  readonly language: string;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}

/** An edge endpoint: a node of this file by id, or a SYMBOL by fqn (cross-file travels only so, I10). */
export type EndpointRef =
  | { readonly by: 'id'; readonly label: FileOwnedLabel; readonly key: string }
  | { readonly by: 'fqn'; readonly label: 'SYMBOL'; readonly key: string };

export interface EdgeElement {
  readonly type: EdgeType;
  readonly from: EndpointRef;
  readonly to: EndpointRef;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}
