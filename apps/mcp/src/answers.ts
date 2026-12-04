// The tool bodies (U10.1.1, C-MCP). Each answers from what the source reads and returns one Envelope;
// server.ts registers them. Part 1a has graph_status alone.

import { answerEnvelope, errorEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

/**
 * graph_status: `{ root, store, engine, config_file, warnings, error, generation, updated_at, counts }`
 * from source.status() (`updated_at` an ISO 8601 string, or null). `counts` is null when read()
 * gives null; else `{ nodes, edges, node_labels, edge_types, node_status }`, the last three keyed in
 * code-unit order: nodes per `type`, edges per `type` (an untyped edge under `(none)`), and nodes
 * per `data.status` among the nodes whose `data.status` is a string. It names no node, so
 * `stale_nodes` is empty. A read that rejects is `read-failed` under the source's state, with the
 * error's message (String() of a thrown non-Error).
 */
// SEAT
export async function graphStatus(source: GraphSource): Promise<Envelope> {
  void [source, answerEnvelope, errorEnvelope];
  return Promise.reject(new Error('SEAT: graphStatus (U10.1.1)'));
}
