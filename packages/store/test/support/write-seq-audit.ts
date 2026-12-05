// The write_seq audit (sprint 89e, C-STORE INV-28, controller decision 285): a FalkorGraphClient
// wrapper that, around every GRAPH.QUERY a store sends, reads META_DATA.write_seq before and after
// and keeps the statement's own statistics. A test then checks INV-28 statement by statement, from
// what FalkorDB itself reports, never from the planner's text:
// - never misses: a statement whose statistics report a write besides the counter's own one
//   property moved write_seq by exactly 1;
// - never moves without one: a statement that moved it reported such a write, except where INV-28
//   allows the conservative advance (an identical re-merge, which FalkorDB reports as no write).
// The counter's own SET reports `Properties set: 1` (and `Properties removed: 1` when it
// overwrites a value): those are subtracted. Index and constraint statistics are not graph data.
import type { FalkorGraphClient } from '../../src/falkor/types';

export interface AuditedStatement {
  readonly cypher: string;
  /** The tag current when it was sent (the op kind a test wrapped store.write with), or ''. */
  readonly tag: string;
  /** write_seq after minus before; NaN when either read found no number. */
  readonly delta: number;
  /** The statistics report a node, edge, label or property written besides the counter's. */
  readonly wroteOther: boolean;
  /** The statement failed (its error is rethrown to the caller). */
  readonly failed: boolean;
}

const SEQ_QUERY = 'MATCH (m:META_DATA) RETURN m.write_seq AS s';

function stat(meta: readonly string[], name: string): number {
  for (const line of meta) {
    const match = new RegExp(`^${name}: (\\d+)`).exec(line);
    if (match?.[1] !== undefined) return Number(match[1]);
  }
  return 0;
}

/** True when the statistics name a write besides `delta` counter writes (0 or 1). */
export function wroteBesidesCounter(meta: readonly string[], delta: number): boolean {
  const counter = delta === 1 ? 1 : 0;
  return (
    stat(meta, 'Nodes created') > 0 ||
    stat(meta, 'Nodes deleted') > 0 ||
    stat(meta, 'Relationships created') > 0 ||
    stat(meta, 'Relationships deleted') > 0 ||
    stat(meta, 'Labels added') > 0 ||
    stat(meta, 'Labels removed') > 0 ||
    stat(meta, 'Properties set') - counter > 0 ||
    stat(meta, 'Properties removed') - counter > 0
  );
}

export interface WriteSeqAudit {
  readonly client: FalkorGraphClient;
  readonly log: AuditedStatement[];
  /** Sets the tag later statements carry, until the next call. */
  tag(value: string): void;
  /** The counter now, through the unwrapped client. */
  seq(): Promise<number | undefined>;
}

export function auditWriteSeq(inner: FalkorGraphClient): WriteSeqAudit {
  const log: AuditedStatement[] = [];
  let current = '';
  const seq = async (): Promise<number | undefined> => {
    const rows = (await inner.roQuery<{ s: unknown }>(SEQ_QUERY)).data;
    const value = rows[0]?.s;
    return typeof value === 'number' ? value : undefined;
  };
  const client: FalkorGraphClient = {
    graphName: inner.graphName,
    async query<T>(
      cypher: string,
      params?: Readonly<Record<string, unknown>>,
      opts?: Parameters<FalkorGraphClient['query']>[2],
    ) {
      const before = await seq();
      const tag = current;
      try {
        const reply = await inner.query<T>(cypher, params, opts);
        const after = await seq();
        const delta = before === undefined || after === undefined ? Number.NaN : after - before;
        log.push({
          cypher,
          tag,
          delta,
          wroteOther: wroteBesidesCounter(reply.meta, delta),
          failed: false,
        });
        return reply;
      } catch (error) {
        const after = await seq();
        const delta = before === undefined || after === undefined ? Number.NaN : after - before;
        log.push({ cypher, tag, delta, wroteOther: false, failed: true });
        throw error;
      }
    },
    roQuery: (cypher, params, opts) => inner.roQuery(cypher, params, opts),
    raw: (args) => inner.raw(args),
    listGraphs: () => inner.listGraphs(),
    dropGraph: () => inner.dropGraph(),
    close: () => inner.close(),
  };
  return {
    client,
    log,
    tag(value: string): void {
      current = value;
    },
    seq,
  };
}

/** The tags under which INV-28 allows an advance FalkorDB reports as no write (identical re-merge). */
export const CONSERVATIVE_TAGS: ReadonlySet<string> = new Set([
  'merge-filesystem',
  'merge-singleton',
]);

/**
 * The statements of `log` that break INV-28, each with why; [] when every statement keeps it. A
 * failed statement must move nothing; any other moves by 0 or 1, by 1 when it wrote, and by 1
 * without a reported write only under a conservative tag.
 */
export function inv28Breaches(log: readonly AuditedStatement[]): string[] {
  const breaches: string[] = [];
  for (const s of log) {
    const where = `[${s.tag}] ${s.cypher.slice(0, 80)}`;
    if (s.failed) {
      if (s.delta !== 0)
        breaches.push(`a failed statement moved write_seq by ${s.delta}: ${where}`);
      continue;
    }
    if (s.delta !== 0 && s.delta !== 1) {
      breaches.push(`moved write_seq by ${s.delta}: ${where}`);
    } else if (s.wroteOther && s.delta !== 1) {
      breaches.push(`wrote without advancing write_seq: ${where}`);
    } else if (!s.wroteOther && s.delta === 1 && !CONSERVATIVE_TAGS.has(s.tag)) {
      breaches.push(`advanced write_seq without a write: ${where}`);
    }
  }
  return breaches;
}
