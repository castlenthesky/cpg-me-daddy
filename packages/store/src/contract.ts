// C-STORE (05-contracts.yaml): the store thin waist. One interface, two tiers (MemoryStore always;
// FalkorStore from U5). Types only (check-deps rule contract-types-only).
// toWriteOp is REAL in write-op.ts (U6a.3-1): it takes @cpg/extract's types, which rule 7 keeps out
// of this file. CypherStatement / WritePlan / WritePlanner / OverlayBatch are typed here (U5 skeleton);
// the Cypher planner (src/falkor/cypher.ts) implements WritePlanner; the overlay job is U10.

import type { EdgeType, NodeLabel, WorkspacePath } from '@cpg/model';

export type Properties = Readonly<Record<string, unknown>>;

/** `key` is the label's declared key: id for :CPG labels, path for DIRECTORY/FILE, fqn for SYMBOL. */
export interface NodeRow {
  readonly label: NodeLabel;
  readonly key: string;
  readonly properties: Properties;
}

export interface EdgeRow {
  readonly type: EdgeType;
  readonly fromLabel: NodeLabel;
  readonly fromKey: string;
  readonly toLabel: NodeLabel;
  readonly toKey: string;
  readonly properties: Properties;
}

/** L-02: the ONLY scoping vocabulary for a destructive write. */
export type DeleteScope =
  | { readonly kind: 'file'; readonly file: WorkspacePath }
  /** Segment-boundary match: `app` never matches `application`. */
  | { readonly kind: 'subtree'; readonly directory: WorkspacePath }
  | {
      readonly kind: 'whole-graph';
      readonly confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH';
      readonly reason: string;
    }
  /**
   * INV-25's orphan sweep (controller decision 176). A planner composes it into a replace-file's or
   * delete-file's one statement, after the file scope and the writes; it is never an audit scope
   * (the write's AuditEntry keeps the file scope). Its candidates are `symbols` (a replace-file's
   * SYMBOL row keys; none for a delete-file) and the SYMBOLs the file scope's edges reached, which
   * the composing statement collects before that scope runs.
   */
  | {
      readonly kind: 'orphan-symbols';
      readonly symbols: readonly string[];
      /**
       * Schema version 15 (ND-17): a replace-file's PACKAGE row keys. The same statement first
       * removes each of these and of the PACKAGEs the file scope's edges reached that has no
       * incoming edge (no edge leaves a PACKAGE, so no fixpoint). Absent: none.
       */
      readonly packages?: readonly string[];
    }
  /**
   * merge-filesystem's removals (controller decision 178). Each path, in order, on what the earlier
   * ones left: a DIRECTORY at the path takes it, the FILE at the path and every DIRECTORY and FILE
   * under it (segment boundary, as 'subtree'); else the FILE at the path. Entry nodes only, each
   * with its edges, never DETACH DELETE; the code tier stays. Never an audit scope: the store
   * appends one AuditEntry per path, 'subtree' when it took a DIRECTORY, else 'file'.
   */
  | { readonly kind: 'entries'; readonly paths: readonly WorkspacePath[] };

export interface FilesystemMove {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
  readonly kind: 'file' | 'directory';
}

export type WriteOp =
  | {
      readonly kind: 'replace-file';
      readonly file: WorkspacePath;
      readonly seq: number;
      readonly revision_id: string;
      /**
       * C-STORE INV-30 (BMO-186; decisions 347a, 347b): the extraction build that produced the op, a
       * non-empty string (the engine's `extractBuild`). Every applied replace-file sets
       * FILE.extract_build to it, and revision-unchanged also needs the stored one to equal it.
       */
      readonly build: string;
      readonly nodes: readonly NodeRow[];
      readonly edges: readonly EdgeRow[];
    }
  | { readonly kind: 'delete-file'; readonly file: WorkspacePath; readonly seq: number }
  | {
      readonly kind: 'merge-filesystem';
      readonly directories: readonly NodeRow[];
      readonly files: readonly NodeRow[];
      /** HAS_ENTRY. */
      readonly links: readonly EdgeRow[];
      readonly moves: readonly FilesystemMove[];
      /** Each a file or directory path; a directory removes its whole subtree. */
      readonly removals: readonly WorkspacePath[];
    }
  /**
   * With `createdAt` (sprint 15D) only the META_DATA that bears it is written, and none is created: on a
   * graph that was dropped or recreated meanwhile nothing changes, and the receipt is `other-graph`.
   */
  | {
      readonly kind: 'merge-singleton';
      readonly metadata: Properties;
      readonly createdAt?: string;
    }
  /**
   * C-STORE INV-27 (controller decision 264, U7.1.1 part 2): marks each named FILE stale, its
   * `stale_reason` the entry's, when its code tier record holds a revision below `seq` and its status
   * is 'ready' or 'stale'; any other FILE (an error FILE included) is left as it is. One statement;
   * no node, edge or other property changes. The watch writes it for the cascade files a save's
   * budget left unresolved.
   */
  | {
      readonly kind: 'mark-stale';
      readonly seq: number;
      readonly files: readonly { readonly file: WorkspacePath; readonly stale_reason: string }[];
    };

export type NotApplied =
  | { readonly reason: 'stale-seq'; readonly current: number }
  | { readonly reason: 'revision-unchanged'; readonly revision_id: string }
  | { readonly reason: 'other-graph' };

export interface WriteReceipt {
  readonly applied: boolean;
  readonly notApplied?: NotApplied;
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly nodesDeleted: number;
  /** MUST be 1 for replace-file / delete-file (INV-3). */
  readonly statementCount: number;
  readonly durationMs: number;
  readonly degraded?: readonly string[];
  /**
   * replace-file and delete-file only (owner decision 2026-11-29, BMO-147; INV-25): every SYMBOL id
   * the write's orphan sweep removed, sorted by code unit, each once. Present only when it removed
   * one; `nodesDeleted` counts them.
   */
  readonly removedSymbolIds?: readonly string[];
  /**
   * replace-file and delete-file only (schema version 15, ND-17; INV-25 as amended): every PACKAGE
   * id (purl) the write's sweep removed because it left it with no incoming edge, sorted by code
   * unit, each once. Present only when it removed one; `nodesDeleted` counts them.
   */
  readonly removedPackageIds?: readonly string[];
}

/**
 * A path the graph holds (C-STORE INV-29, decision 291): a FILE, or a file that code nodes name with
 * no FILE (a merge-filesystem removal applied without the delete-file after it). Such a path's row
 * has seq -1 and revision_id '', and nodeCount counts those nodes.
 */
export interface FileState {
  readonly file: WorkspacePath;
  /** The last replace-file / delete-file seq; -1 when the code tier never wrote this file. */
  readonly seq: number;
  readonly revision_id: string;
  /** Nodes the file owns (its `file` property), not counting the FILE node itself. */
  readonly nodeCount: number;
}

export interface StaleNode {
  readonly id: string;
  readonly file: WorkspacePath;
  readonly node_revision: string;
  readonly file_revision: string;
}

export interface AuditEntry {
  readonly at: number;
  readonly scope: DeleteScope;
  readonly nodesDeleted: number;
  readonly calledBy: string;
}

/** U10's overlay batch: COMMUNITY nodes and MEMBER_OF | TARGETS | DEPENDS_ON edges. Typed now for planOverlay. */
export interface OverlayBatch {
  readonly job: string;
  readonly nodes: readonly NodeRow[];
  readonly edges: readonly EdgeRow[];
}

/** One parameterized statement (L-09: no row value in `cypher`; INV-9). */
export interface CypherStatement {
  readonly cypher: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Sent as the trailing `TIMEOUT <ms>` argument; never `CYPHER timeout=` (INV-18). */
  readonly timeoutMs: number;
  /** true: GRAPH.RO_QUERY (INV-17). */
  readonly readOnly: boolean;
}

export interface WritePlan {
  /** Exactly one for replace-file and delete-file (INV-3). */
  readonly statements: readonly CypherStatement[];
  /**
   * The scope the plan deletes, when it deletes (INV-8: the store appends one AuditEntry for it;
   * for 'entries', one per removal path, from the rows the statements return).
   */
  readonly destructive: DeleteScope | undefined;
}

export interface WritePlanner {
  plan(op: WriteOp): WritePlan;
  /** U10: the overlay is a separate plan, unreachable from plan() (INV-10). */
  planOverlay(batch: OverlayBatch): WritePlan;
  /** The ONLY emitter of the token DELETE (INV-6). */
  planScopeDelete(scope: DeleteScope): CypherStatement;
  readonly allowedLabels: readonly NodeLabel[];
  readonly allowedEdgeTypes: readonly EdgeType[];
}

export interface OverlayWriter {
  write(batch: unknown): Promise<WriteReceipt>;
  close(): Promise<void>;
}

export interface StoreCapabilities {
  readonly tier: 'memory' | 'falkordb';
  readonly dialect: 'none' | 'cypher';
  /** Default false. */
  readonly allowDropGraph: boolean;
  /** 500_000. */
  readonly softLimitNodes: number;
  readonly maxRowsPerStatement: number;
}

export interface GraphStore {
  open(): Promise<void>;
  close(): Promise<void>;
  write(op: WriteOp): Promise<WriteReceipt>;
  overlayWriter(job: string): OverlayWriter;
  /**
   * filesystem-reconciliation, revision-reconciliation, and index()'s removals: every path the graph
   * holds, code nodes with no FILE included (C-STORE INV-29). Sorted by file.
   */
  fileStates(): Promise<readonly FileState[]>;
  /** id-uniqueness: every node's key for one label, duplicates included. */
  nodeKeys(label: NodeLabel): Promise<readonly string[]>;
  stats(): Promise<{ nodeCount: number; edgeCount: number; beyondMeasuredScale: boolean }>;
  /** Golden diffing: the FILE row, the nodes it owns, and the edges leaving them. */
  readFile(file: WorkspacePath): Promise<{ nodes: readonly NodeRow[]; edges: readonly EdgeRow[] }>;
  /** P-B: nodes whose revision_id differs from their FILE's. */
  staleNodes(): Promise<readonly StaleNode[]>;
  auditLog(): readonly AuditEntry[];
  readonly capabilities: StoreCapabilities;
}

export type StoreErrorCode =
  | 'STORE_NOT_OPEN'
  | 'SCHEMA_INVALID'
  | 'OWNERSHIP_VIOLATION'
  | 'WRITE_SHAPE_VIOLATION'
  | 'UNSAFE_DELETE_REFUSED'
  | 'STRUCTURAL_TOKEN_REJECTED'
  | 'CAPACITY'
  | 'TIMEOUT'
  | 'CONNECTION_LOST'
  | 'BACKEND';

export type StoreError = Error & { readonly name: 'StoreError'; readonly code: StoreErrorCode };
