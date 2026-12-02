// AdminService: instance-level operations (U5.1.2; 27361a3 services/admin.ts). A different blast
// radius from GraphService, so a different object. REAL.

import type { FalkorClient } from '../client';

export class AdminService {
  constructor(private readonly client: FalkorClient) {}

  /** Graph keys on the whole instance. */
  async listGraphs(): Promise<string[]> {
    // REAL
    return this.client.listGraphs();
  }

  /**
   * GRAPH.CONFIG GET * flattened to strings. Accepts both reply shapes: [[k, v], ...] (v4.20.4) and
   * the flat [k, v, k, v, ...] of older servers, so a version bump never yields a silent empty record.
   */
  async configSnapshot(): Promise<Record<string, string>> {
    // REAL
    const out: Record<string, string> = {};
    const reply = await this.client.raw<readonly unknown[]>(['GRAPH.CONFIG', 'GET', '*']);
    if (reply.length > 0 && Array.isArray(reply[0])) {
      for (const pair of reply) {
        if (Array.isArray(pair) && pair.length === 2) out[String(pair[0])] = String(pair[1]);
      }
      return out;
    }
    for (let i = 0; i + 1 < reply.length; i += 2) out[String(reply[i])] = String(reply[i + 1]);
    return out;
  }

  /** Drops the client's graph key; tolerates its absence. */
  async dropGraph(): Promise<void> {
    // REAL
    await this.client.dropGraph();
  }

  async raw<T = unknown>(args: readonly string[]): Promise<T> {
    // REAL
    return this.client.raw<T>(args);
  }
}
