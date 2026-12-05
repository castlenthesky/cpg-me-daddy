// The tool bodies (U10.1.1, C-MCP). Each answers from what the source reads and returns one Envelope;
// server.ts registers them. graph_status lives here; each other tool has its own file.

import type { GraphPayload } from '@cpg/model';
import { answerEnvelope, errorEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

/** How often each key occurs, keyed in code-unit order (the default sort). */
function tally(keys: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const key of keys.toSorted()) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/**
 * The FILE nodes whose data.language is a string and whose data.status is not: code files no
 * code-tier write has reached (FILE.status brackets the per-file replace, 04-schema), as when the
 * parser addon is missing (sprint 90b stop-list item 3; controller decision 254).
 */
// REAL
function unparsedFiles(payload: GraphPayload): number {
  return payload.nodes.filter(
    (node) =>
      node.type === 'FILE' &&
      typeof node.data?.['language'] === 'string' &&
      typeof node.data['status'] !== 'string',
  ).length;
}

function countsOf(payload: GraphPayload) {
  const statuses = payload.nodes.flatMap((node) => {
    const status = node.data?.['status'];
    return typeof status === 'string' ? [status] : [];
  });
  return {
    nodes: payload.nodes.length,
    edges: payload.edges.length,
    node_labels: tally(payload.nodes.map((node) => node.type)),
    edge_types: tally(payload.edges.map((edge) => edge.type ?? '(none)')),
    node_status: tally(statuses),
    unparsed_files: unparsedFiles(payload),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * graph_status: `{ root, store, engine, config_file, warnings, error, generation, updated_at, counts }`
 * from source.status() (`updated_at` an ISO 8601 string, or null). `counts` is null when read()
 * gives null; else `{ nodes, edges, node_labels, edge_types, node_status, unparsed_files }`:
 * node_labels, edge_types and node_status keyed in code-unit order, nodes per `type`, edges per
 * `type` (an untyped edge under `(none)`), and nodes per `data.status` among the nodes whose
 * `data.status` is a string; unparsed_files the count of FILE nodes whose `data.language` is a
 * string and whose `data.status` is not (a code file the code tier never wrote). It names no node, so
 * `stale_nodes` is empty. A read that rejects is `read-failed` under the source's state, with the
 * error's message (String() of a thrown non-Error).
 */
// REAL
export async function graphStatus(source: GraphSource): Promise<Envelope> {
  const status = source.status();
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (error: unknown) {
    return errorEnvelope(status.state, 'read-failed', messageOf(error));
  }
  return answerEnvelope(
    status.state,
    {
      root: status.root,
      store: status.store,
      engine: status.engine,
      config_file: status.configFile,
      warnings: status.warnings,
      error: status.error,
      generation: status.generation,
      updated_at: status.updatedAt === null ? null : new Date(status.updatedAt).toISOString(),
      counts: payload === null ? null : countsOf(payload),
    },
    [],
  );
}
