// GraphService: queries against one graph key, over an injected client (U5.1.2; 27361a3 services/graph.ts).
// It owns no connection: the facade builds one and hands it in, so a fake client tests it. REAL.

import type { FalkorClient, QueryOptions, Timed } from '../client';

export class GraphService {
  constructor(private readonly client: FalkorClient) {}

  /** The graph key every query below is scoped to. */
  get name(): string {
    // REAL
    return this.client.graphName;
  }

  /** GRAPH.QUERY: the read/write path. */
  async write<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    return this.client.query<T>(cypher, params, opts);
  }

  /** GRAPH.RO_QUERY: the read path, write clauses refused server-side. */
  async read<T = unknown>(
    cypher: string,
    params?: Readonly<Record<string, unknown>>,
    opts?: QueryOptions,
  ): Promise<Timed<T>> {
    // REAL
    return this.client.roQuery<T>(cypher, params, opts);
  }

  /** First column of the first row as a number (0 when there is no row), read through RO_QUERY. */
  async scalar(cypher: string, params?: Readonly<Record<string, unknown>>): Promise<number> {
    // REAL
    const r = await this.read<Record<string, unknown>>(cypher, params);
    const row = r.data[0];
    if (row === undefined) return 0;
    const v = Object.values(row)[0];
    return typeof v === 'number' ? v : Number(v);
  }

  /** The query plan, params sent as the CYPHER k=v prefix. */
  async explain(cypher: string, params?: Readonly<Record<string, unknown>>): Promise<string[]> {
    // REAL
    return this.client.explain(cypher, params);
  }
}
