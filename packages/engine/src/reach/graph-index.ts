// The per-payload index of the graph (U10.1 parts 1b.1 and 1b.2, C-MCP I-17; sprint 90's stop-list item 4). It
// is built once per payload object: a memory store's read() gives one payload per generation, so the
// tools of one generation share one index; a falkor read is fresh per call, and so is its index.
// Every value comes from the payload as it is: nothing is derived from an id or a name.

import type { GraphPayload } from '@cpg/model';
import { num, str } from '../util';

/** One declaration: a row of find_symbol before its match. Keys are as tools print them. */
export interface Declaration {
  readonly id: string;
  /** data.name. */
  readonly name: string;
  /** TYPE_DECL and METHOD: data.kind when a string, else null. MODULE: 'module'. MEMBER: 'member'. */
  readonly kind: string | null;
  /** data.fqn of the SYMBOL the node's first DEFINES edge to a SYMBOL with a string fqn reaches; else null. */
  readonly fqn: string | null;
  /** data.file: the workspace path of the file that declares it. */
  readonly file: string;
  /** data.range when a string, else null. */
  readonly range: string | null;
  /** data.name_range when a string, else null. */
  readonly name_range: string | null;
  /** data.signature when a string, else null. */
  readonly signature: string | null;
  /** data.exported when a boolean, else null. */
  readonly exported: boolean | null;
  /** data.status when a string, else null. */
  readonly status: string | null;
  /** data.version of the FILE whose data.path is `file`, when a number; else null. */
  readonly file_version: number | null;
  /**
   * 04-schema's reconciliation rule plus the node's status: true when `status` is a string other
   * than `ready`, or when no FILE has data.path `file`, or when the node's data.revision_id and that
   * FILE's data.revision_id are not both strings and equal.
   */
  readonly stale: boolean;
}

/**
 * One FILE node (part 1b.2). Keys as tools print them. L5f (decision 328b): it gains `syntax_error:
 * string | null`, data.syntax_error when a string, else null: 04-schema FILE.syntax_error, the first
 * damage in the file's parse tree, `<line>:<column> <kind>`. A FILE holding one is not ready
 * (fileNotReady's `damaged`), whatever its status.
 */
export interface FileEntry {
  /** The FILE node's id (sprint 90g: list_files rows carry it). */
  readonly id: string;
  /** data.path. */
  readonly path: string;
  /** data.language when a string, else null: no grammar claims the file. */
  readonly language: string | null;
  /** data.status when a string, else null: no code-tier write has reached the file. */
  readonly status: string | null;
  /**
   * data.error_reason when a string, else null. 04-schema: set with status error only, why the code
   * tier wrote no code for the file (decision 258; sprint 90e).
   */
  readonly error_reason: string | null;
  /**
   * data.stale_reason when a string, else null. 04-schema: set with status stale only, the FILE ids
   * whose saves left this file's answers possibly out of date (controller decision 264; sprint 90h), or
   * the resolve pass failure, or the file's own, that did (loop 13 decisions 559, 562).
   */
  readonly stale_reason: string | null;
  /** data.version when a number, else null. */
  readonly version: number | null;
  /** data.loc when a number, else null. */
  readonly loc: number | null;
  /** data.revision_id when a string, else null. */
  readonly revision_id: string | null;
  /** data.syntax_error when a string, else null (L5f). */
  readonly syntax_error: string | null;
  /**
   * data.unextracted when it is a list that holds something, else null: what the extractor does not read
   * of the file's language yet (04-schema FILE.unextracted, loop 13 decision 630). A FILE with one is not
   * ready, whatever its status.
   */
  readonly unextracted: readonly string[] | null;
}

export interface GraphIndex {
  /**
   * Every MODULE, TYPE_DECL, METHOD and MEMBER node whose data.name and data.file are strings, in
   * payload order. No other node type is a declaration.
   */
  readonly declarations: readonly Declaration[];
  /** `declarations[i].name.toLowerCase()` at i: find_symbol's case-folded names, folded once per payload. */
  readonly foldedNames: readonly string[];
  /**
   * Every FILE node whose data.path is a string, keyed by it; of two FILE nodes with one path, the
   * first in payload order. (A declaration's `stale` and `file_version` read the same entry.)
   */
  readonly files: ReadonlyMap<string, FileEntry>;
  /**
   * Each declaration's declaring declaration: the source of the first DECLARES edge, in payload
   * order, whose target is the declaration and whose source is another declaration (an id in
   * `declarations` other than the target's). A declaration no such edge reaches, as a MODULE, has
   * no entry.
   */
  readonly parents: ReadonlyMap<string, string>;
  /**
   * How many FILE nodes are not ready by fileNotReady, reading each one's data.status and
   * data.language (each when a string, else null), and as `damaged` whether its data.syntax_error is
   * a string (L5f, decision 328b) or it has an `unextracted` (entryNotReady). Every FILE node counts, one
   * with no string path included, and two at one path count twice. find_symbol, callers_of and callees_of name it in
   * not_ready; graph_status reports it as counts.not_ready_files (controller decision 266).
   */
  readonly notReadyFiles: number;
}

/**
 * Whether a FILE with this status and language is a code FILE that is not ready (controller decisions
 * 265, 266): its status is a string other than 'ready' (04-schema node_status: error, indexing,
 * stale), or it has no status while its language is a string (an unparsed FILE, C-MCP I-21). A FILE
 * with neither is no code FILE (no grammar claims it, no code-tier write): false. `status` and
 * `language` are the FILE's data.status and data.language, each when a string, else null.
 *
 * L5f (decisions 328b, 328c): the signature becomes `fileNotReady(status, language, damaged:
 * boolean)`, true when `damaged` is true (the FILE holds a syntax_error: the graph holds the code the
 * parser read, which may miss rows) or an `unextracted`, otherwise as above. entryNotReady asks it of a
 * FileEntry (list-files, imports, path, importers, symbol-details, outline, notReadyFiles), query_cypher's
 * count read of a row.
 */
// REAL
export function fileNotReady(
  status: string | null,
  language: string | null,
  damaged: boolean,
): boolean {
  if (damaged) return true;
  if (status !== null) return status !== 'ready';
  return language !== null;
}

/** fileNotReady of a FileEntry: a syntax_error or an `unextracted` is `damaged` (loop 13 decision 630). */
export const entryNotReady = (
  entry: Pick<FileEntry, 'status' | 'language' | 'syntax_error' | 'unextracted'>,
): boolean =>
  fileNotReady(
    entry.status,
    entry.language,
    entry.syntax_error !== null || entry.unextracted !== null,
  );

const INDEXES = new WeakMap<GraphPayload, GraphIndex>();

const DECLARATION_TYPES = new Set(['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER']);

/** `value` when it is a list that holds something, else null. */
const listOf = (value: unknown): readonly string[] | null =>
  Array.isArray(value) && value.length > 0 ? value.map(String) : null;

function kindOf(type: string, data: Readonly<Record<string, unknown>>): string | null {
  if (type === 'MODULE') return 'module';
  if (type === 'MEMBER') return 'member';
  return str(data['kind']);
}

function build(payload: GraphPayload): GraphIndex {
  // Whole-graph scans use index loops: a for-of over an array this size allocates per element in
  // code V8 has not optimized, and these run once per generation (R9).
  const nodes = payload.nodes;
  const edges = payload.edges;
  // The fqn of each id whose last node in payload order is a SYMBOL (the node a Map of every node by
  // id would hold), when a string; null when not. Only SYMBOL ids are kept.
  const symbolFqn = new Map<string, string | null>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined) continue;
    if (n.type === 'SYMBOL') symbolFqn.set(n.id, str(n.data?.['fqn']));
    else if (symbolFqn.has(n.id)) symbolFqn.delete(n.id);
  }
  const fqnOf = new Map<string, string>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'DEFINES' || fqnOf.has(e.source)) continue;
    const fqn = symbolFqn.get(e.target);
    if (fqn !== undefined && fqn !== null) fqnOf.set(e.source, fqn);
  }
  const files = new Map<string, FileEntry>();
  const declarations: Declaration[] = [];
  let notReadyFiles = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'FILE') continue;
    const data = n.data ?? {};
    const readiness = {
      language: str(data['language']),
      status: str(data['status']),
      syntax_error: str(data['syntax_error']),
      unextracted: listOf(data['unextracted']),
    };
    if (entryNotReady(readiness)) notReadyFiles += 1;
    const path = str(data['path']);
    if (path === null || files.has(path)) continue;
    files.set(path, {
      id: n.id,
      path,
      ...readiness,
      error_reason: str(data['error_reason']),
      stale_reason: str(data['stale_reason']),
      version: num(data['version']),
      loc: num(data['loc']),
      revision_id: str(data['revision_id']),
    });
  }
  const ids = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || !DECLARATION_TYPES.has(n.type)) continue;
    const data = n.data ?? {};
    const name = str(data['name']);
    const file = str(data['file']);
    if (name === null || file === null) continue;
    const status = str(data['status']);
    const fileEntry = files.get(file);
    const revision = str(data['revision_id']);
    const exported = data['exported'];
    ids.add(n.id);
    declarations.push({
      id: n.id,
      name,
      kind: kindOf(n.type, data),
      fqn: fqnOf.get(n.id) ?? null,
      file,
      range: str(data['range']),
      name_range: str(data['name_range']),
      signature: str(data['signature']),
      exported: typeof exported === 'boolean' ? exported : null,
      status,
      file_version: fileEntry?.version ?? null,
      stale:
        (status !== null && status !== 'ready') ||
        fileEntry === undefined ||
        revision === null ||
        fileEntry.revision_id === null ||
        revision !== fileEntry.revision_id,
    });
  }
  const parents = new Map<string, string>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'DECLARES' || e.source === e.target) continue;
    if (!ids.has(e.source) || !ids.has(e.target) || parents.has(e.target)) continue;
    parents.set(e.target, e.source);
  }
  const foldedNames = declarations.map((d) => d.name.toLowerCase());
  return { declarations, foldedNames, files, parents, notReadyFiles };
}

/**
 * The index of `payload`: the same object for the same payload object, built on its first call; a
 * different payload object gets its own.
 */
// REAL
export function indexOf(payload: GraphPayload): GraphIndex {
  const cached = INDEXES.get(payload);
  if (cached !== undefined) return cached;
  const built = build(payload);
  INDEXES.set(payload, built);
  return built;
}
