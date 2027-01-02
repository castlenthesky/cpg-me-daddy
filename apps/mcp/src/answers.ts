// The tool bodies (U10.1.1, C-MCP). Each answers from what the source reads and returns one Envelope;
// server.ts registers them. graph_status lives here; each other tool has its own file.

import { packageStatusOf } from './packages';
import { errorMessage } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { answerEnvelope, errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { indexOf } from '@cpg/engine';
import { findingsOf } from './findings';
import { freshnessOf, readDisk } from './paths';
import type { FindingsArgs } from './findings';
import { unlinkedCallsOf } from './unlinked';

/** graph_status's arguments (sprint 93c). */
export interface GraphStatusArgs {
  readonly findings?: FindingsArgs | undefined;
}

/** Adds one occurrence of `key` to `counts`. */
function count(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/**
 * How often each key occurs, keyed in code-unit order (the default sort). Only the distinct keys are
 * sorted: graph_status counts every node and edge once per generation, and a sorted copy of every
 * label was a whole-graph array each time (R9).
 */
function tally(counts: ReadonlyMap<string, number>): Record<string, number> {
  const record: Record<string, number> = {};
  for (const key of [...counts.keys()].toSorted()) record[key] = counts.get(key) ?? 0;
  return record;
}

/**
 * The FILE nodes whose data.language is a string and whose data.status is not: code files no
 * code-tier write has reached (FILE.status brackets the per-file replace, 04-schema), as when the
 * parser addon is missing (sprint 90b stop-list item 3; controller decision 254).
 */
// REAL
function unparsedFiles(payload: GraphPayload): number {
  let unparsed = 0;
  // Index loops, not for-of, over the whole graph here: see graph-index.ts build (R9).
  const nodes = payload.nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined || node.type !== 'FILE') continue;
    if (typeof node.data?.['language'] === 'string' && typeof node.data['status'] !== 'string') {
      unparsed += 1;
    }
  }
  return unparsed;
}

/**
 * graph_status lists at most this many error FILEs, and as many stale FILEs (controller decision 265),
 * and as many damaged FILEs (L5f, decision 328c).
 */
const LISTED_FILES_LIMIT = 20;

/** One error FILE as graph_status lists it. */
interface ErrorFile {
  readonly path: string | null;
  readonly error_reason: string | null;
}

/** graph_status's error_files. */
interface ErrorFiles {
  readonly total: number;
  readonly truncated: boolean;
  readonly files: readonly ErrorFile[];
}

/**
 * graph_status's error_files (controller decisions 264, 265; 04-schema FILE.error_reason; C-STORE
 * INV-26): the FILE nodes whose data.status is exactly 'error', files the code tier wrote no code for.
 * Each is listed as `{ path, error_reason }`: its data.path and data.error_reason, each when a string,
 * else null. They are ordered by path in code-unit order, a null path after every string, then by
 * node id in code-unit order. The result is `{ total, truncated, files }`: total the number of such
 * nodes, files the first LISTED_FILES_LIMIT (20) of them in that order, and truncated true exactly
 * when total is above 20.
 */
// REAL
function errorFiles(payload: GraphPayload): ErrorFiles {
  const { total, truncated, files } = listedFiles(payload, 'error', 'error_reason');
  return {
    total,
    truncated,
    files: files.map(({ path, reason }) => ({ path, error_reason: reason })),
  };
}

/**
 * The FILE nodes whose data.status is `status`, as `{ total, truncated, files }` by errorFiles' order
 * and limit, each file `{ path, reason }`, the reason read from data[reasonKey].
 */
// REAL
function listedFiles(
  payload: GraphPayload,
  status: 'error' | 'stale',
  reasonKey: 'error_reason' | 'stale_reason',
): {
  total: number;
  truncated: boolean;
  files: { path: string | null; reason: string | null }[];
} {
  const found: { id: string; path: string | null; reason: string | null }[] = [];
  const nodes = payload.nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined || node.type !== 'FILE' || node.data?.['status'] !== status) continue;
    const path: unknown = node.data['path'];
    const reason: unknown = node.data[reasonKey];
    found.push({
      id: node.id,
      path: typeof path === 'string' ? path : null,
      reason: typeof reason === 'string' ? reason : null,
    });
  }
  return orderedListing(found);
}

/** `found` by errorFiles' order and limit, as `{ total, truncated, files }`. */
// REAL
function orderedListing(
  found: readonly { id: string; path: string | null; reason: string | null }[],
): {
  total: number;
  truncated: boolean;
  files: { path: string | null; reason: string | null }[];
} {
  const ordered = found.toSorted((a, b) => {
    if (a.path !== b.path) {
      if (a.path === null) return 1;
      if (b.path === null) return -1;
      return a.path < b.path ? -1 : 1;
    }
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  });
  return {
    total: ordered.length,
    truncated: ordered.length > LISTED_FILES_LIMIT,
    files: ordered.slice(0, LISTED_FILES_LIMIT).map(({ path, reason }) => ({ path, reason })),
  };
}

/** One stale FILE as graph_status lists it. */
interface StaleFile {
  readonly path: string | null;
  readonly stale_reason: string | null;
}

/** graph_status's stale_files. */
interface StaleFiles {
  readonly total: number;
  readonly truncated: boolean;
  readonly files: readonly StaleFile[];
}

/**
 * graph_status's stale_files (controller decisions 264, 265; 04-schema FILE.stale_reason; C-STORE
 * INV-27; sprint 90h): the FILE nodes whose data.status is exactly 'stale', files whose code the graph
 * holds but has not recomputed since a save they depend on, or whose resolve pass failed (loop 13
 * decision 559). Each is listed as `{ path, stale_reason }`:
 * its data.path and data.stale_reason, each when a string, else null. Order, the limit and truncated
 * are error_files' exactly: by path in code-unit order, a null path after every string, then by node
 * id in code-unit order; total the number of such nodes, files the first LISTED_FILES_LIMIT (20),
 * truncated true exactly when total is above 20.
 */
// REAL
function staleFiles(payload: GraphPayload): StaleFiles {
  const { total, truncated, files } = listedFiles(payload, 'stale', 'stale_reason');
  return {
    total,
    truncated,
    files: files.map(({ path, reason }) => ({ path, stale_reason: reason })),
  };
}

/** One damaged FILE as graph_status lists it. */
interface DamagedFile {
  readonly path: string | null;
  readonly syntax_error: string;
}

/** graph_status's damaged_files (L5f, decisions 328b, 328c): the FILE nodes holding a syntax_error. */
// REAL
function damagedFiles(payload: GraphPayload): {
  readonly total: number;
  readonly truncated: boolean;
  readonly files: readonly DamagedFile[];
} {
  const found: { id: string; path: string | null; reason: string | null }[] = [];
  const nodes = payload.nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    const syntaxError: unknown = node.type === 'FILE' ? node.data?.['syntax_error'] : undefined;
    if (typeof syntaxError !== 'string') continue;
    const path: unknown = node.data?.['path'];
    found.push({
      id: node.id,
      path: typeof path === 'string' ? path : null,
      reason: syntaxError,
    });
  }
  const { total, truncated, files } = orderedListing(found);
  return {
    total,
    truncated,
    files: files.map(({ path, reason }) => ({ path, syntax_error: reason ?? '' })),
  };
}

/** What the graph lacks of every FILE of one language, as graph_status lists it. */
interface UnextractedLanguage {
  readonly language: string | null;
  readonly files: number;
  readonly unextracted: readonly string[];
}

/**
 * graph_status's `unextracted` (loop 13 decision 630): one row per language and list of the FILEs that have
 * a FILE.unextracted, with how many have it, by language in code-unit order (null last), then by the list.
 */
// REAL
function unextractedLanguages(payload: GraphPayload): readonly UnextractedLanguage[] {
  const rows = new Map<string, { language: string | null; files: number; unextracted: string[] }>();
  for (const { type, data } of payload.nodes) {
    const listed: unknown = type === 'FILE' ? data?.['unextracted'] : undefined;
    if (!Array.isArray(listed) || listed.length === 0) continue;
    const unextracted = listed.map(String);
    const language = typeof data?.['language'] === 'string' ? data['language'] : null;
    const key = JSON.stringify([language ?? '\uffff', unextracted]);
    const row = rows.get(key) ?? { language, files: 0, unextracted };
    row.files += 1;
    rows.set(key, row);
  }
  return [...rows].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}

function countsOf(payload: GraphPayload) {
  const nodes = payload.nodes;
  const edges = payload.edges;
  const labels = new Map<string, number>();
  const statuses = new Map<string, number>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    count(labels, node.type);
    const status = node.data?.['status'];
    if (typeof status === 'string') count(statuses, status);
  }
  const types = new Map<string, number>();
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (edge !== undefined) count(types, edge.type ?? '(none)');
  }
  return {
    nodes: nodes.length,
    edges: edges.length,
    node_labels: tally(labels),
    edge_types: tally(types),
    node_status: tally(statuses),
    unparsed_files: unparsedFiles(payload),
    not_ready_files: indexOf(payload).notReadyFiles,
    unlinked_calls: unlinkedCallsOf(payload),
  };
}

/** graph_status's fields besides findings, from the source's status and the payload it read. */
// REAL
function statusFields(status: SourceStatus, payload: GraphPayload | null) {
  return {
    root: status.root,
    store: status.store,
    engine: status.engine,
    config_file: status.configFile,
    warnings: status.warnings,
    error: status.error,
    generation: status.generation,
    updated_at: status.updatedAt === null ? null : new Date(status.updatedAt).toISOString(),
    counts: payload === null ? null : countsOf(payload),
    error_files: payload === null ? null : errorFiles(payload),
    stale_files: payload === null ? null : staleFiles(payload),
    damaged_files: payload === null ? null : damagedFiles(payload),
    unextracted: payload === null ? null : unextractedLanguages(payload),
    packages: payload === null ? null : packageStatusOf(payload),
  };
}

// REAL
async function graphStatusFindings(source: GraphSource, findings: FindingsArgs): Promise<Envelope> {
  const status = source.status();
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (error: unknown) {
    return errorEnvelope(status.state, 'read-failed', errorMessage(error));
  }
  const config = source.analyzeConfig();
  const base = statusFields(status, payload);
  if (payload === null || config === null) {
    return pagedEnvelope(status.state, { ...base, findings: null }, [], {
      truncated: false,
      cursor: null,
    });
  }
  const index = indexOf(payload);
  const outcome = await findingsOf(payload, config, findings, {
    root: status.root,
    ready: status.state === 'ready',
    notReadyFiles: index.notReadyFiles,
    askGit: source.askGit,
    freshness: async (file) =>
      freshnessOf(await readDisk(status.root, file), index.files.get(file)),
  });
  if (outcome.kind === 'refused') return errorEnvelope(status.state, outcome.code, outcome.message);
  return pagedEnvelope(status.state, { ...base, findings: outcome.answer }, outcome.stale, {
    truncated: outcome.truncated,
    cursor: outcome.cursor,
  });
}

/**
 * graph_status: `{ root, store, engine, config_file, warnings, error, generation, updated_at, counts,
 * error_files, stale_files, damaged_files, unextracted, packages }` from source.status() (`updated_at` an ISO 8601 string, or
 * null). `counts`, `error_files`, `stale_files`, `damaged_files`, `unextracted` (unextractedLanguages) and `packages` are null when read() gives null; packages (schema
 * version 15, ND-17, U8b) is packageStatusOf(payload) (packages.ts). Else counts is `{ nodes, edges, node_labels,
 * edge_types, node_status, unparsed_files, not_ready_files, unlinked_calls }`: node_labels, edge_types
 * and node_status keyed in code-unit order, nodes per `type`, edges per `type` (an untyped edge under `(none)`), and
 * nodes per `data.status` among the nodes whose `data.status` is a string; unparsed_files the count of
 * FILE nodes whose `data.language` is a string and whose `data.status` is not (a code file the code
 * tier never wrote); not_ready_files indexOf(payload).notReadyFiles, the count find_symbol, callers_of
 * and callees_of name in not_ready (decision 266); unlinked_calls unlinkedCallsOf(payload), the calls
 * with no CALLS edge (issue 127, I-37), which leave `partial` as it is. error_files is
 * errorFiles(payload), stale_files staleFiles(payload) (sprint 90h). damaged_files (L5f, decisions 328b, 328c) is `{ total,
 * truncated, files: [{ path, syntax_error }] }`: the FILE nodes whose data.syntax_error is a string,
 * whatever their status, each its data.path (when a string, else null) and data.syntax_error, in
 * error_files' order and limit (path in code-unit order, a null path last, then node id; the first
 * 20; truncated above 20). An error FILE and a stale FILE have a string status, so neither is ever
 * unparsed, and neither is ever in the other's list; a damaged FILE may also be stale and then is in
 * both lists; all three are not ready, and so is every damaged FILE. The answer names no node, so
 * `stale_nodes` is empty, and error and stale FILEs leave `partial` as the state makes it: this
 * answer lists them, it misses none. A read that rejects is `read-failed` under the source's state, with the
 * error's message (String() of a thrown non-Error).
 *
 * `args.findings` (sprint 93c, controller decision 304, C-MCP I-34): absent, the answer is exactly
 * the above. Given, the result gains `findings`: null when read() gives null or
 * source.analyzeConfig() is null; else findingsOf(payload, analyzeConfig, args.findings, { root
 * (status.root), ready (status.state is 'ready'), notReadyFiles (indexOf(payload).notReadyFiles),
 * freshness (file => freshnessOf(await readDisk(status.root, file), indexOf(payload).files.get(file)))
 * })'s answer. Its refusal is an errorEnvelope(state, code, message) for the whole call. The envelope
 * is then pagedEnvelope(state, result, the outcome's stale, its truncated and cursor), with no
 * not_ready key (graph_status counts the not-ready files itself); a null findings is truncated false.
 */
// REAL
export async function graphStatus(
  source: GraphSource,
  args: GraphStatusArgs = {},
): Promise<Envelope> {
  if (args.findings !== undefined) {
    return graphStatusFindings(source, args.findings);
  }
  const status = source.status();
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (error: unknown) {
    return errorEnvelope(status.state, 'read-failed', errorMessage(error));
  }
  return answerEnvelope(status.state, statusFields(status, payload), []);
}
